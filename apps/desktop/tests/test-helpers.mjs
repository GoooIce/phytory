import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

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
