/**
 * ADR 0039 OS-backed Credential Vault (`safeStorage` + atomic 0o600 secrets.enc).
 * Fail-closed when OS encryption is unavailable; never falls back to plaintext files.
 * Precedence: Credential Vault > startup envFallback (read-only).
 */
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { toSafeCredentialInfo } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';

const REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const KEY_SEGMENT_PATTERN = /^[a-z][a-z0-9-]*$/;

export class CredentialVaultUnavailableError extends Error {
  constructor(message = 'OS safeStorage encryption is unavailable; refusing plaintext credential fallback') {
    super(message);
    this.name = 'CredentialVaultUnavailableError';
    this.code = 'ERR_CREDENTIAL_VAULT_UNAVAILABLE';
  }
}

export function assertValidCredentialRef(ref) {
  if (typeof ref !== 'string' || !REF_PATTERN.test(ref)) {
    throw new TypeError(`Invalid credential ref "${String(ref)}"`);
  }
  return ref;
}

export function assertValidCredentialKey(key) {
  if (typeof key !== 'string') throw new TypeError(`Invalid credential key "${String(key)}"`);
  const parts = key.split('/');
  if (parts.length !== 2 || !KEY_SEGMENT_PATTERN.test(parts[0]) || !KEY_SEGMENT_PATTERN.test(parts[1])) {
    throw new TypeError(`Credential key "${key}" must be "<scope>/<id>"`);
  }
  return key;
}

async function atomicWriteFile0600(filePath, bytes) {
  const parent = dirname(filePath);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const temp = join(parent, `.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(temp, 'wx', 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temp, filePath);
  } finally {
    if (handle) await handle.close().catch(() => {});
    await unlink(temp).catch(() => {});
  }
}

export class CredentialVault {
  #filePath;
  #crypto;
  #envFallback;
  #loaded = false;
  #refs = new Map();
  #records = new Map();
  #writeQueue = Promise.resolve();

  /**
   * @param {{ filePath: string, cryptoAdapter: { isEncryptionAvailable(): boolean, encryptString(s: string): Buffer, decryptString(b: Buffer): string }, envFallback?: Record<string, string | undefined> }} options
   */
  constructor({ filePath, cryptoAdapter, envFallback = {} }) {
    if (!filePath || typeof filePath !== 'string') {
      throw new TypeError('CredentialVault requires filePath');
    }
    if (
      !cryptoAdapter ||
      typeof cryptoAdapter.isEncryptionAvailable !== 'function' ||
      typeof cryptoAdapter.encryptString !== 'function' ||
      typeof cryptoAdapter.decryptString !== 'function'
    ) {
      throw new TypeError('CredentialVault requires a valid safeStorage cryptoAdapter');
    }
    this.#filePath = filePath;
    this.#crypto = cryptoAdapter;
    this.#envFallback = Object.freeze(
      Object.fromEntries(
        Object.entries(envFallback).filter(
          ([k, v]) => REF_PATTERN.test(k) && typeof v === 'string' && v.length > 0,
        ),
      ),
    );
  }

  #assertAvailable() {
    if (!this.#crypto.isEncryptionAvailable()) {
      throw new CredentialVaultUnavailableError();
    }
  }

  async initialize() {
    if (this.#loaded) return;
    this.#assertAvailable();
    let cipher;
    try {
      const st = await lstat(this.#filePath);
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new Error(`secrets store must be a regular non-symlink file: ${this.#filePath}`);
      }
      cipher = await readFile(this.#filePath);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        this.#refs.clear();
        this.#records.clear();
        this.#loaded = true;
        return;
      }
      throw error;
    }

    let plain;
    try {
      plain = this.#crypto.decryptString(cipher);
    } catch (error) {
      throw new CredentialVaultUnavailableError(
        `Unable to decrypt credential vault (${error instanceof Error ? error.message : String(error)})`,
      );
    }
    const parsed = JSON.parse(plain);
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
      throw new Error('Corrupt or unsupported credential vault version');
    }
    this.#refs = new Map(
      Object.entries(parsed.refs ?? {}).filter(
        ([k, v]) => REF_PATTERN.test(k) && typeof v === 'string' && v.length > 0,
      ),
    );
    this.#records = new Map(
      Object.entries(parsed.records ?? {}).filter(([k, v]) => {
        try {
          assertValidCredentialKey(k);
          return v && typeof v === 'object' && (v.kind === 'api-key' || v.kind === 'grant');
        } catch {
          return false;
        }
      }),
    );
    this.#loaded = true;
  }

  async #persistLocked() {
    this.#assertAvailable();
    const payload = JSON.stringify({
      version: 1,
      refs: Object.fromEntries(this.#refs),
      records: Object.fromEntries(this.#records),
    });
    const encrypted = this.#crypto.encryptString(payload);
    await atomicWriteFile0600(this.#filePath, encrypted);
  }

  #serialize(fn) {
    const run = this.#writeQueue.then(() => fn());
    this.#writeQueue = run.catch(() => {});
    return run;
  }

  async resolve(rawRef) {
    await this.initialize();
    const ref = assertValidCredentialRef(rawRef);
    const stored = this.#refs.get(ref);
    if (typeof stored === 'string' && stored.length > 0) {
      return { value: stored, source: 'vault' };
    }
    const fromEnv = this.#envFallback[ref];
    if (typeof fromEnv === 'string' && fromEnv.length > 0) {
      return { value: fromEnv, source: 'env' };
    }
    return undefined;
  }

  async describe(rawRef) {
    await this.initialize();
    const ref = assertValidCredentialRef(rawRef);
    const resolved = await this.resolve(ref);
    return toSafeCredentialInfo({
      configured: resolved !== undefined,
      source: resolved?.source,
      writable: this.#crypto.isEncryptionAvailable(),
    });
  }

  async set(rawRef, value) {
    const ref = assertValidCredentialRef(rawRef);
    if (typeof value !== 'string' || value.length === 0) {
      throw new TypeError(`Credential value for "${ref}" must be a non-empty string`);
    }
    return this.#serialize(async () => {
      await this.initialize();
      this.#refs.set(ref, value);
      await this.#persistLocked();
    });
  }

  async unset(rawRef) {
    const ref = assertValidCredentialRef(rawRef);
    return this.#serialize(async () => {
      await this.initialize();
      if (!this.#refs.delete(ref)) return;
      await this.#persistLocked();
    });
  }

  async readRecord(rawKey) {
    await this.initialize();
    const key = assertValidCredentialKey(rawKey);
    const record = this.#records.get(key);
    return record === undefined ? undefined : structuredClone(record);
  }

  async describeRecord(rawKey) {
    await this.initialize();
    const key = assertValidCredentialKey(rawKey);
    const record = this.#records.get(key);
    return record === undefined
      ? { configured: false, writable: this.#crypto.isEncryptionAvailable() }
      : { configured: true, kind: record.kind, writable: this.#crypto.isEncryptionAvailable() };
  }

  async listRecords() {
    await this.initialize();
    return [...this.#records.entries()].map(([key, record]) => ({ key, kind: record.kind }));
  }

  async writeRecord(rawKey, record) {
    const key = assertValidCredentialKey(rawKey);
    if (!record || typeof record !== 'object' || (record.kind !== 'api-key' && record.kind !== 'grant')) {
      throw new TypeError(`Invalid credential record for "${key}"`);
    }
    return this.#serialize(async () => {
      await this.initialize();
      this.#records.set(key, structuredClone(record));
      await this.#persistLocked();
      return structuredClone(record);
    });
  }

  async deleteRecord(rawKey) {
    const key = assertValidCredentialKey(rawKey);
    return this.#serialize(async () => {
      await this.initialize();
      if (!this.#records.delete(key)) return;
      await this.#persistLocked();
    });
  }
}
