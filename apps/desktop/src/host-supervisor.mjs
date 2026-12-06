/**
 * Host process supervisor for Electron main (`ELECTRON_RUN_AS_NODE=1 --expose-internals`).
 * Owns single child lifecycle, correlated Node IPC RPC, credentials-rpc dispatch to
 * CredentialVault, active-task event notifications, and graceful teardown.
 */
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { inspect } from 'node:util';
import {
  isValidHostToMainMessage,
  toSafeCredentialInfo,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';

const DEFAULT_READY_TIMEOUT_MS = 30_000;
const DEFAULT_CONTROL_TIMEOUT_MS = 5_000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 8_000;

export class HostFatalError extends Error {
  constructor(message, diagnostic = undefined) {
    super(message);
    this.name = 'HostFatalError';
    this.diagnostic = diagnostic;
  }
}

export class DesktopHostSupervisor extends EventEmitter {
  #electronBin;
  #hostEntryPath;
  #dshNodeModulesDir;
  #profileDir;
  #overlayFile;
  #dshHomeDir;
  #dataDir;
  #credentialVault;
  #readyTimeoutMs;
  #spawnFn;
  #existsSyncFn;
  #formaBin;
  #env;
  #child = null;
  #nextRequestId = 1;
  #pendingRequests = new Map();
  #stopping = null;
  #readyInfo = null;
  #stderrTail = '';

  constructor({
    electronBin = process.execPath,
    hostEntryPath,
    dshNodeModulesDir,
    profileDir,
    overlayFile,
    dshHomeDir,
    dataDir,
    credentialVault = null,
    readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS,
    spawnFn = spawn,
    existsSyncFn = existsSync,
    formaBin = null,
    env = null,
  }) {
    super();
    this.#electronBin = electronBin;
    this.#hostEntryPath = resolve(hostEntryPath);
    this.#dshNodeModulesDir = dshNodeModulesDir;
    this.#profileDir = profileDir;
    this.#overlayFile = overlayFile;
    this.#dshHomeDir = dshHomeDir;
    this.#dataDir = dataDir;
    this.#credentialVault = credentialVault;
    this.#readyTimeoutMs = readyTimeoutMs;
    this.#spawnFn = spawnFn;
    this.#existsSyncFn = existsSyncFn;
    this.#formaBin = typeof formaBin === 'string' && formaBin.trim() ? formaBin.trim() : null;
    this.#env = env;
  }

  get readyInfo() {
    return this.#readyInfo;
  }

  get isRunning() {
    return Boolean(this.#child && this.#child.exitCode === null && !this.#stopping);
  }

  get stderrTail() {
    return this.#stderrTail;
  }

  async start() {
    if (this.#child && this.#child.exitCode === null) {
      return this.#readyInfo;
    }
    this.#stopping = null;
    this.#readyInfo = null;
    this.#stderrTail = '';

    if (!this.#existsSyncFn(this.#electronBin)) {
      throw new Error(`Electron executable not found: ${this.#electronBin}`);
    }

    const childEnv = {
      ...(this.#env ?? process.env),
      ELECTRON_RUN_AS_NODE: '1',
      DSH_HOME: this.#dshHomeDir,
      PHYTORY_DSH_HOME: this.#dshHomeDir,
      PHYTORY_DATA_DIR: this.#dataDir,
      DSH_TELEMETRY_DISABLED: '1',
    };
    if (this.#formaBin) {
      childEnv.PHYTORY_FORMA_BIN = this.#formaBin;
    } else {
      delete childEnv.PHYTORY_FORMA_BIN;
    }
    // Prevent ambient model key leak into spawned host env; host reads via credentials-rpc.
    // Startup env fallback remains captured cleanly in CredentialVault inside main process.
    delete childEnv.DEEPSEEK_API_KEY;
    delete childEnv.OPENAI_API_KEY;
    delete childEnv.ANTHROPIC_API_KEY;
    delete childEnv.MAGPIE_API_KEY;
    delete childEnv.MAGPIE_GATEWAY_KEY;

    const child = this.#spawnFn(
      this.#electronBin,
      [
        '--expose-internals',
        this.#hostEntryPath,
        this.#dshNodeModulesDir,
        this.#profileDir,
        this.#overlayFile,
      ],
      {
        cwd: this.#profileDir,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
      },
    );
    this.#child = child;

    child.stdout?.on('data', (chunk) => {
      this.emit('stdout', chunk.toString('utf8'));
    });
    child.stderr?.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      this.#stderrTail = (this.#stderrTail + text).slice(-8192);
      this.emit('stderr', text);
    });

    return new Promise((resolveReady, rejectReady) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill('SIGKILL');
        rejectReady(
          new Error(
            `phytory-desktop-host did not emit ready within ${this.#readyTimeoutMs}ms\n${this.#stderrTail}`,
          ),
        );
      }, this.#readyTimeoutMs);

      const cleanupPending = (err) => {
        for (const [id, entry] of this.#pendingRequests.entries()) {
          clearTimeout(entry.timer);
          entry.reject(err);
          this.#pendingRequests.delete(id);
        }
      };

      child.on('message', (msg) => {
        if (!isValidHostToMainMessage(msg)) return;
        if (msg.type === 'ready') {
          this.#readyInfo = {
            url: msg.url,
            baseUrl: msg.baseUrl,
            port: msg.port,
            hmrLoaded: Boolean(msg.hmrLoaded),
            loaderHasInternal: Boolean(msg.loaderHasInternal),
            injections: msg.injections ?? [],
            runtimeProbe: msg.runtimeProbe ?? null,
          };
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            this.emit('ready', this.#readyInfo);
            resolveReady(this.#readyInfo);
          }
          return;
        }
        if (msg.type === 'fatal') {
          const err = new HostFatalError(msg.message, msg.diagnostic);
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            rejectReady(err);
          } else {
            this.emit('fatal', err);
          }
          return;
        }
        if (msg.type === 'shutdown-complete') {
          this.emit('shutdown-complete');
          return;
        }
        if (msg.type === 'credentials-rpc') {
          void this.#handleCredentialsRpc(child, msg);
          return;
        }
        if (typeof msg.requestId === 'number' && this.#pendingRequests.has(msg.requestId)) {
          const entry = this.#pendingRequests.get(msg.requestId);
          this.#pendingRequests.delete(msg.requestId);
          clearTimeout(entry.timer);
          entry.resolve(msg);
        }
      });

      child.once('error', (error) => {
        clearTimeout(timer);
        cleanupPending(error);
        if (!settled) {
          settled = true;
          rejectReady(error);
        } else if (!this.#stopping) {
          this.emit('fatal', error);
        }
      });

      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        const exitErr = new Error(
          `phytory-desktop-host exited (code=${String(code)}, signal=${String(signal)})`,
        );
        cleanupPending(exitErr);
        if (this.#child === child) {
          this.#child = null;
        }
        if (!settled) {
          settled = true;
          rejectReady(
            new Error(`${exitErr.message}\n${this.#stderrTail}`),
          );
        } else if (!this.#stopping) {
          this.emit('fatal', exitErr);
        }
        this.emit('exit', { code, signal });
      });
    });
  }

  async #handleCredentialsRpc(child, msg) {
    const reply = (payload) => {
      if (!child.connected) return;
      try {
        child.send({ type: 'credentials-rpc-result', requestId: msg.requestId, ...payload });
      } catch {
        /* ignore disconnected child */
      }
    };
    if (!this.#credentialVault) {
      reply({ ok: false, error: 'CredentialVault unavailable' });
      return;
    }
    try {
      let result;
      switch (msg.op) {
        case 'resolve':
          result = (await this.#credentialVault.resolve(msg.ref)) ?? null;
          break;
        case 'describe':
          result = toSafeCredentialInfo(await this.#credentialVault.describe(msg.ref));
          break;
        case 'set':
          await this.#credentialVault.set(msg.ref, msg.value);
          result = toSafeCredentialInfo(await this.#credentialVault.describe(msg.ref));
          break;
        case 'unset':
          await this.#credentialVault.unset(msg.ref);
          result = toSafeCredentialInfo(await this.#credentialVault.describe(msg.ref));
          break;
        case 'readRecord':
          result = (await this.#credentialVault.readRecord(msg.key)) ?? null;
          break;
        case 'describeRecord':
          result = await this.#credentialVault.describeRecord(msg.key);
          break;
        case 'listRecords':
          result = await this.#credentialVault.listRecords();
          break;
        case 'writeRecord':
          result = await this.#credentialVault.writeRecord(msg.key, msg.record);
          break;
        case 'deleteRecord':
          await this.#credentialVault.deleteRecord(msg.key);
          result = true;
          break;
        default:
          throw new Error(`Unsupported credentials RPC op: ${String(msg.op)}`);
      }
      reply({ ok: true, result });
    } catch (error) {
      reply({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  #sendRequest(payload, timeoutMs = DEFAULT_CONTROL_TIMEOUT_MS) {
    const child = this.#child;
    if (!child || !child.connected || this.#stopping) {
      return Promise.reject(new Error('phytory-desktop-host is unavailable'));
    }
    const requestId = this.#nextRequestId++;
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        this.#pendingRequests.delete(requestId);
        rejectReq(new Error(`Host IPC timeout for ${payload.type}`));
      }, timeoutMs);
      this.#pendingRequests.set(requestId, { resolve: resolveReq, reject: rejectReq, timer });
      try {
        child.send({ ...payload, requestId });
      } catch (error) {
        this.#pendingRequests.delete(requestId);
        clearTimeout(timer);
        rejectReq(error);
      }
    });
  }

  async quitInspection(timeoutMs = 2_000) {
    return this.#sendRequest({ type: 'quit-inspection' }, timeoutMs);
  }

  async updateSidecarEndpoint({ packId, baseUrl, status = 'ready' }, timeoutMs = DEFAULT_CONTROL_TIMEOUT_MS) {
    return this.#sendRequest(
      { type: 'sidecar-endpoint-update', packId, baseUrl, status },
      timeoutMs,
    );
  }

  async stop({ timeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS, killGraceMs = 1500 } = {}) {
    if (this.#stopping) return this.#stopping;
    const child = this.#child;
    if (!child || child.exitCode !== null) {
      this.#child = null;
      return;
    }
    this.#stopping = (async () => {
      const exitPromise = new Promise((resolveExit) => {
        child.once('exit', (code, signal) => resolveExit({ code, signal }));
      });
      try {
        if (child.connected) {
          child.send({ type: 'shutdown' });
        }
      } catch {
        /* fallback below */
      }
      let shutdownTimer;
      let winner;
      try {
        winner = await Promise.race([
          exitPromise.then((info) => ({ exited: true, info })),
          new Promise((r) => {
            shutdownTimer = setTimeout(() => r({ exited: false }), timeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(shutdownTimer);
      }
      if (!winner.exited && child.exitCode === null) {
        try {
          child.kill('SIGTERM');
        } catch {}
        let termTimer;
        let secondWait;
        try {
          secondWait = await Promise.race([
            exitPromise.then(() => true),
            new Promise((r) => {
              termTimer = setTimeout(() => r(false), killGraceMs);
            }),
          ]);
        } finally {
          clearTimeout(termTimer);
        }
        if (!secondWait && child.exitCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {}
          await exitPromise.catch(() => {});
        }
      }
      this.#child = null;
      this.#readyInfo = null;
    })();
    return this.#stopping;
  }

  describeDiagnostic(error) {
    if (error instanceof HostFatalError && error.diagnostic) {
      return error.diagnostic;
    }
    return inspect(error, { depth: 3 });
  }
}

export function locateDshNodeModules({
  resourcesPath,
  homeDir = homedir(),
  isPackaged = false,
  env = process.env,
  existsSyncFn = existsSync,
  readdirSyncFn = readdirSync,
} = {}) {
  if (isPackaged && resourcesPath) {
    const packaged = join(resolve(resourcesPath), 'dsh', 'node_modules');
    if (existsSyncFn(join(packaged, '@deepseek-ai', 'dsh', 'package.json'))) {
      return packaged;
    }
  }
  if (typeof env?.PHYTORY_DSH_NODE_MODULES === 'string' && env.PHYTORY_DSH_NODE_MODULES.trim()) {
    const explicit = resolve(env.PHYTORY_DSH_NODE_MODULES.trim());
    if (existsSyncFn(join(explicit, '@deepseek-ai', 'dsh', 'package.json'))) {
      return explicit;
    }
  }
  if (homeDir) {
    const npxRoot = join(resolve(homeDir), '.npm', '_npx');
    if (existsSyncFn(npxRoot)) {
      for (const hashDir of readdirSyncFn(npxRoot)) {
        const candidate = join(npxRoot, hashDir, 'node_modules');
        if (existsSyncFn(join(candidate, '@deepseek-ai', 'dsh', 'lib', 'profile-boot.js'))) {
          return candidate;
        }
      }
    }
  }
  return null;
}
