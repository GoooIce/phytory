import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { buildIntegrityManifest } from '../src/domain-packs/manifest-validator.mjs';
import { createZipArchive } from '../src/domain-packs/zip-archive.mjs';

const PRELOAD_PATH = new URL('../src/preload.cjs', import.meta.url);

/**
 * Deterministic in-memory AES-256-GCM adapter matching Electron safeStorage.
 */
export function makeAesCryptoAdapter({
  available = true,
  passphrase = 'test-passphrase',
  salt = 'phytory-salt',
} = {}) {
  const key = scryptSync(passphrase, salt, 32);
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, encrypted]);
    },
    decryptString: (buf) => {
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(12, 28);
      const data = buf.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    },
  };
}

/**
 * Build verified domain-pack entry list (`manifest.json`, optional stubs, `extraFiles`,
 * and computed `integrity.sha256`).
 */
export function buildDomainPackEntries(
  manifestObj,
  {
    extraFiles = {},
    includeDefaultPlugin = true,
    includeDefaultPanel = false,
  } = {},
) {
  const rawFiles = {
    'manifest.json': Buffer.from(`${JSON.stringify(manifestObj, null, 2)}\n`, 'utf8'),
  };
  if (includeDefaultPlugin) {
    rawFiles['dsh/plugin.mjs'] = Buffer.from(
      `export const name = ${JSON.stringify(manifestObj.packId || 'demo')};\nexport function apply() {}\n`,
      'utf8',
    );
  }
  if (includeDefaultPanel) {
    rawFiles['panel/index.html'] = Buffer.from(
      `<!doctype html><html><body><h1>${manifestObj.packId}@${manifestObj.version}</h1></body></html>`,
      'utf8',
    );
  }
  for (const [path, content] of Object.entries(extraFiles)) {
    rawFiles[path] = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  }
  const fileEntries = Object.entries(rawFiles).map(([path, content]) => ({ path, content }));
  const integrity = buildIntegrityManifest(fileEntries);
  return [
    ...fileEntries,
    { path: 'integrity.sha256', content: Buffer.from(integrity, 'utf8') },
  ];
}

/**
 * Build a verified `.phytorypack` ZIP Buffer with `integrity.sha256`.
 */
export function buildDomainPackArchive(manifestObj, options = {}) {
  return createZipArchive(buildDomainPackEntries(manifestObj, options));
}

export function makeTestPackDirs(root) {
  return {
    packagesDir: join(root, 'packages'),
    cacheDir: join(root, 'cache'),
    dataDir: join(root, 'data'),
    logsDir: join(root, 'logs'),
  };
}

/**
 * Execute `apps/desktop/src/preload.cjs` inside a stubbed VM context and return
 * the exposed `phytoryDesktop` bridge along with recorded `ipcRenderer.invoke` calls.
 */
export async function loadPreloadBridge({
  invoke,
  on = () => {},
  removeListener = () => {},
  webUtils,
} = {}) {
  const source = await readFile(PRELOAD_PATH, 'utf8');
  const calls = [];
  let bridge;
  runInNewContext(source, {
    require(name) {
      assert.equal(name, 'electron');
      const electronStub = {
        contextBridge: {
          exposeInMainWorld(key, api) {
            assert.equal(key, 'phytoryDesktop');
            bridge = api;
          },
        },
        ipcRenderer: {
          async invoke(channel, ...args) {
            calls.push({ channel, args });
            return typeof invoke === 'function' ? invoke(channel, ...args) : undefined;
          },
          on,
          removeListener,
        },
      };
      if (webUtils !== undefined) {
        electronStub.webUtils = webUtils;
      }
      return electronStub;
    },
  });
  return { bridge, calls };
}

/**
 * In-memory fake ChildProcess supporting IPC (`send`/`message`), stdio streams,
 * and controllable `kill()` / `emitExit()` lifecycle transitions.
 */
export function createFakeChildProcess({
  pid = 42424,
  connected = true,
  onSend = null,
  onKill = null,
} = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  child.connected = connected;
  child.exitCode = null;
  child.signalCode = null;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = {
    ended: false,
    end() {
      this.ended = true;
    },
  };
  child.sentMessages = [];
  child.signals = [];

  child.emitExit = (code = 0, signal = null) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.exitCode = code;
    child.signalCode = signal;
    child.connected = false;
    child.emit('exit', code, signal);
  };

  child.emitMessage = (msg) => {
    child.emit('message', msg);
  };

  child.send = (msg) => {
    child.sentMessages.push(msg);
    if (typeof onSend === 'function') {
      return onSend(msg, child);
    }
    return true;
  };

  child.kill = (signal = 'SIGTERM') => {
    child.signals.push(signal);
    if (typeof onKill === 'function') {
      return onKill(signal, child);
    }
    child.emitExit(null, signal);
    return true;
  };

  return child;
}
