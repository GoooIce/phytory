/**
 * Domain pack Python sidecar supervisor:
 * - Dynamic 127.0.0.1 free port allocation (preferring previous port on restart)
 * - /health readiness polling
 * - Exponential backoff restarts (max 3 in 60s -> circuit_open, never blocking canvas)
 * - hostSupervisor.updateSidecarEndpoint notifications
 * - macOS stdin EOF pipe kept open + Windows Job Object (KILL_ON_JOB_CLOSE)
 */
import { EventEmitter } from 'node:events';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { spawnManagedPython } from '../python-runtime.mjs';
import { createWindowsJobObject } from './win-job-object.mjs';

const DEFAULT_MAX_RESTARTS = 3;
const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_BASE_BACKOFF_MS = 250;
const DEFAULT_HEALTH_POLL_INTERVAL_MS = 50;
const DEFAULT_STARTUP_TIMEOUT_MS = 10_000;

function bindLoopbackPort(port = 0) {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();
    server.once('error', (err) => rejectPort(err));
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : 0;
      server.close((closeErr) => {
        if (closeErr) rejectPort(closeErr);
        else resolvePort(boundPort);
      });
    });
  });
}

export async function allocateLoopbackPort(preferredPort = 0) {
  if (Number.isInteger(preferredPort) && preferredPort > 0) {
    try {
      return await bindLoopbackPort(preferredPort);
    } catch {
      /* fallback to ephemeral port */
    }
  }
  return bindLoopbackPort(0);
}

function delay(ms) {
  return new Promise((resolveTimer) => {
    const timer = setTimeout(resolveTimer, ms);
    timer.unref?.();
  });
}

export function createSidecarSupervisor({
  maxRestarts = DEFAULT_MAX_RESTARTS,
  windowMs = DEFAULT_WINDOW_MS,
  baseBackoffMs = DEFAULT_BASE_BACKOFF_MS,
  healthPollIntervalMs = DEFAULT_HEALTH_POLL_INTERVAL_MS,
  shutdownTimeoutMs = 1500,
  jobObject = createWindowsJobObject(),
  fetchFn = globalThis.fetch,
  spawnPythonFn = spawnManagedPython,
  allocatePortFn = allocateLoopbackPort,
} = {}) {
  const emitter = new EventEmitter();
  const entries = new Map();

  async function notifyHost(hostSupervisor, payload) {
    if (!hostSupervisor || typeof hostSupervisor.updateSidecarEndpoint !== 'function') {
      return;
    }
    try {
      await hostSupervisor.updateSidecarEndpoint(payload);
    } catch {
      /* host may be shutting down or detached */
    }
  }

  async function waitForHealth({ child, baseUrl, healthPath, timeoutMs, isCancelled }) {
    const deadline = Date.now() + timeoutMs;
    let earlyExitInfo =
      child.exitCode !== null || child.signalCode !== null
        ? { code: child.exitCode, signal: child.signalCode }
        : null;
    const onExit = (code, signal) => {
      earlyExitInfo = { code, signal };
    };
    if (!earlyExitInfo) {
      child.once('exit', onExit);
    }

    try {
      while (!isCancelled() && Date.now() < deadline) {
        if (earlyExitInfo) {
          throw new Error(
            `Sidecar exited before becoming healthy (code=${String(earlyExitInfo.code)}, signal=${String(earlyExitInfo.signal)})`,
          );
        }
        try {
          const res = await fetchFn(`${baseUrl}${healthPath}`);
          if (res.ok) {
            await res.body?.cancel?.().catch(() => {});
            return;
          }
          await res.body?.cancel?.().catch(() => {});
        } catch {
          /* retry until deadline */
        }
        await delay(healthPollIntervalMs);
      }
      if (earlyExitInfo) {
        throw new Error(
          `Sidecar exited before becoming healthy (code=${String(earlyExitInfo.code)}, signal=${String(earlyExitInfo.signal)})`,
        );
      }
      throw new Error(`Sidecar health check timed out after ${timeoutMs}ms at ${baseUrl}${healthPath}`);
    } finally {
      child.removeListener('exit', onExit);
    }
  }

  async function killChildGracefully(child, timeoutMs = shutdownTimeoutMs) {
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((resolveExit) => {
      child.once('exit', () => resolveExit(true));
    });
    try {
      child.stdin?.end?.();
    } catch {}
    try {
      child.kill('SIGTERM');
    } catch {}
    let termTimer;
    let winner;
    try {
      winner = await Promise.race([
        exited,
        new Promise((resolveTimer) => {
          termTimer = setTimeout(() => resolveTimer(false), timeoutMs);
          termTimer.unref?.();
        }),
      ]);
    } finally {
      clearTimeout(termTimer);
    }
    if (!winner && child.exitCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {}
      let killTimer;
      try {
        await Promise.race([
          exited,
          new Promise((resolveTimer) => {
            killTimer = setTimeout(() => resolveTimer(true), Math.min(500, timeoutMs));
            killTimer.unref?.();
          }),
        ]);
      } finally {
        clearTimeout(killTimer);
      }
    }
  }

  async function launchAttempt(entry) {
    if (entry.stopping) return false;
    const port = await allocatePortFn(entry.port || 0);
    const baseUrl = `http://127.0.0.1:${port}`;
    const healthPath = entry.spec.sidecar.healthPath || '/health';
    const startupTimeoutMs = entry.spec.sidecar.startupTimeoutMs || DEFAULT_STARTUP_TIMEOUT_MS;

    const args = entry.spec.sidecar.entry
      ? [join(entry.spec.versionDir, entry.spec.sidecar.entry), '--host', '127.0.0.1', '--port', String(port)]
      : ['-m', 'uvicorn', entry.spec.sidecar.module, '--host', '127.0.0.1', '--port', String(port)];

    const child = spawnPythonFn({
      pythonBin: entry.pythonRuntime.executable,
      flags: entry.pythonRuntime.flags,
      args,
      cwd: resolve(entry.spec.versionDir),
      extraEnv: {
        PHYTORY_PACK_ID: entry.packId,
        PHYTORY_PACK_DIR: entry.spec.versionDir,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    entry.child = child;
    entry.port = port;
    entry.baseUrl = baseUrl;
    entry.pid = child.pid ?? null;

    child.stderr?.on('data', (chunk) => {
      entry.stderrTail = (entry.stderrTail + chunk.toString('utf8')).slice(-4096);
    });

    if (jobObject?.supported && child.pid) {
      await jobObject.assignProcess(child.pid).catch(() => {});
    }

    let unexpectedHandled = false;
    const handleUnexpectedExit = () => {
      if (unexpectedHandled || entry.stopping || entry.child !== child) return;
      unexpectedHandled = true;
      entry.child = null;
      entry.pid = null;
      void scheduleRestartOrTripCircuit(entry);
    };

    try {
      await waitForHealth({
        child,
        baseUrl,
        healthPath,
        timeoutMs: startupTimeoutMs,
        isCancelled: () => entry.stopping,
      });
    } catch (err) {
      await killChildGracefully(child, Math.min(500, shutdownTimeoutMs));
      if (entry.stopping) return false;
      handleUnexpectedExit();
      throw err;
    }

    if (entry.stopping) {
      await killChildGracefully(child, Math.min(500, shutdownTimeoutMs));
      return false;
    }

    entry.status = 'ready';
    entry.lastError = null;
    child.once('exit', handleUnexpectedExit);
    await notifyHost(entry.hostSupervisor, {
      packId: entry.packId,
      baseUrl,
      status: 'ready',
    });
    emitter.emit('status-changed', { packId: entry.packId, status: 'ready', baseUrl });
    return true;
  }

  async function scheduleRestartOrTripCircuit(entry) {
    if (entry.stopping) return;
    const now = Date.now();
    entry.restartTimestamps = entry.restartTimestamps.filter((ts) => now - ts < windowMs);

    if (entry.restartTimestamps.length >= maxRestarts) {
      entry.status = 'circuit_open';
      entry.baseUrl = null;
      await notifyHost(entry.hostSupervisor, {
        packId: entry.packId,
        baseUrl: null,
        status: 'degraded',
      });
      emitter.emit('circuit-open', { packId: entry.packId, restartsInWindow: entry.restartTimestamps.length });
      emitter.emit('status-changed', { packId: entry.packId, status: 'circuit_open', baseUrl: null });
      return;
    }

    entry.restartTimestamps.push(now);
    const attemptIdx = entry.restartTimestamps.length - 1;
    const backoffMs = baseBackoffMs * (2 ** attemptIdx);
    entry.status = 'restarting';

    await new Promise((resolveWait) => {
      entry.restartCancel = resolveWait;
      entry.restartTimer = setTimeout(resolveWait, backoffMs);
      entry.restartTimer.unref?.();
    });
    entry.restartTimer = null;
    entry.restartCancel = null;
    if (entry.stopping) return;

    try {
      await launchAttempt(entry);
    } catch (err) {
      entry.lastError = err.message;
    }
  }

  async function startAll({ specs = [], pythonRuntime, hostSupervisor = null, skipped = [] } = {}) {
    await stopAll();
    const started = [];
    const failed = [];

    const tasks = specs.map(async (spec) => {
      const entry = {
        packId: spec.packId,
        spec,
        pythonRuntime,
        hostSupervisor,
        child: null,
        pid: null,
        port: 0,
        baseUrl: null,
        status: 'starting',
        stopping: false,
        restartTimestamps: [],
        restartTimer: null,
        lastError: null,
        stderrTail: '',
      };
      entries.set(spec.packId, entry);
      try {
        const ok = await launchAttempt(entry);
        if (ok) started.push(spec.packId);
      } catch (err) {
        entry.lastError = err.message;
        failed.push(spec.packId);
      }
    });

    await Promise.allSettled(tasks);
    return { started, skipped: [...skipped], failed };
  }

  async function stopAll() {
    const active = [...entries.values()];
    await Promise.all(
      active.map(async (entry) => {
        entry.stopping = true;
        if (entry.restartTimer) {
          clearTimeout(entry.restartTimer);
          entry.restartTimer = null;
        }
        entry.restartCancel?.();
        entry.restartCancel = null;
        const child = entry.child;
        entry.child = null;
        if (child) {
          await killChildGracefully(child);
        }
        const wasPublished = Boolean(entry.baseUrl);
        entry.status = 'stopped';
        entry.baseUrl = null;
        entry.pid = null;
        if (wasPublished) {
          await notifyHost(entry.hostSupervisor, {
            packId: entry.packId,
            baseUrl: null,
            status: 'stopped',
          });
        }
      }),
    );
    entries.clear();
    await jobObject.close().catch(() => {});
  }

  function getStatus(packId) {
    return entries.get(packId)?.status || null;
  }

  function getEndpoint(packId) {
    const e = entries.get(packId);
    if (!e) return null;
    return {
      packId: e.packId,
      status: e.status,
      baseUrl: e.baseUrl,
      port: e.port,
      pid: e.pid,
      lastError: e.lastError,
    };
  }

  return {
    startAll,
    stopAll,
    getStatus,
    getEndpoint,
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
  };
}
