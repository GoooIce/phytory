/**
 * First-party Cordis plugin overriding @deepseek-ai/dsh-credentials-local in Desktop mode.
 * Proxies ctx.credentials operations over private Node IPC (`credentials-rpc`) to
 * Electron main's CredentialVault (OS safeStorage), blocking plaintext .credentials.yaml.
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const name = 'phytory-credentials';

let nextRpcId = 1;
const pendingRpc = new Map();
let ipcInstalled = false;

function ensureIpcListener(ipcTransport) {
  if (ipcInstalled) return;
  ipcInstalled = true;
  ipcTransport.on('message', (msg) => {
    if (!msg || typeof msg !== 'object' || msg.type !== 'credentials-rpc-result') return;
    const entry = pendingRpc.get(msg.requestId);
    if (!entry) return;
    pendingRpc.delete(msg.requestId);
    clearTimeout(entry.timer);
    if (msg.ok) {
      entry.resolve(msg.result);
    } else {
      entry.reject(new Error(msg.error || 'Credentials RPC failed'));
    }
  });
}

export function createProcessCredentialRpc({ sendFn, transport = process, timeoutMs = 10_000 } = {}) {
  const sender = sendFn || ((payload) => {
    if (!process.connected || typeof process.send !== 'function') {
      throw new Error('Desktop host IPC channel is disconnected');
    }
    process.send(payload);
  });
  ensureIpcListener(transport);

  return function rpc(payload) {
    const requestId = nextRpcId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRpc.delete(requestId);
        reject(new Error(`Credentials RPC timeout (${payload.op})`));
      }, timeoutMs);
      timer.unref();
      pendingRpc.set(requestId, { resolve, reject, timer });
      try {
        sender({ type: 'credentials-rpc', requestId, ...payload });
      } catch (error) {
        pendingRpc.delete(requestId);
        clearTimeout(timer);
        reject(error);
      }
    });
  };
}

export async function apply(ctx, config = {}) {
  const rpc = typeof config.rpc === 'function' ? config.rpc : createProcessCredentialRpc();
  let BaseClass = config.CredentialProviderBase;
  let helpers = config.helpers;

  if (!BaseClass && config.dshNodeModulesDir) {
    const modUrl = pathToFileURL(
      join(config.dshNodeModulesDir, '@deepseek-ai', 'dsh-credentials', 'lib', 'index.js'),
    ).href;
    const credMod = await import(modUrl);
    BaseClass = credMod.CredentialProvider || credMod.default;
    helpers = credMod;
  }

  if (!BaseClass) {
    throw new Error('phytory-credentials: CredentialProvider base class unavailable');
  }

  const modifyQueues = new Map();

  class DesktopVaultCredentialProvider extends BaseClass {
    async resolve(ref) {
      const res = await rpc({ op: 'resolve', ref: String(ref) });
      return res ?? undefined;
    }

    async describe(ref) {
      const info = await rpc({ op: 'describe', ref: String(ref) });
      return info ?? { configured: false, writable: false };
    }

    async set(ref, value) {
      if (typeof helpers?.credentialRef === 'function') {
        helpers.credentialRef(String(ref));
      }
      await rpc({ op: 'set', ref: String(ref), value });
      this.notifyUpdated?.(ref);
    }

    async unset(ref) {
      await rpc({ op: 'unset', ref: String(ref) });
      this.notifyUpdated?.(ref);
    }

    async readRecord(key) {
      const rec = await rpc({ op: 'readRecord', key: String(key) });
      return rec ?? undefined;
    }

    async describeRecord(key) {
      const info = await rpc({ op: 'describeRecord', key: String(key) });
      return info ?? { configured: false, writable: false };
    }

    async listRecords() {
      const rows = await rpc({ op: 'listRecords' });
      return Array.isArray(rows) ? rows : [];
    }

    async modifyRecord(key, mutate) {
      const k = String(key);
      if (typeof helpers?.parseCredentialKey === 'function') {
        helpers.parseCredentialKey(k);
      }
      const prev = modifyQueues.get(k) ?? Promise.resolve();
      const op = prev.then(async () => {
        const current = await this.readRecord(key);
        const replacement = await mutate(current);
        if (replacement === undefined) {
          return current;
        }
        const saved = await rpc({ op: 'writeRecord', key: k, record: replacement });
        this.notifyRecordUpdated?.(key);
        return saved;
      });
      modifyQueues.set(k, op.catch(() => {}));
      return op;
    }

    async deleteRecord(key) {
      await rpc({ op: 'deleteRecord', key: String(key) });
      this.notifyRecordUpdated?.(key);
    }
  }

  ctx.plugin(DesktopVaultCredentialProvider);
}
