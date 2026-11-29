/**
 * Shared Host Background Guardrail & Global Emergency Stop Controller (ADR-0006).
 *
 * Designed as a shared runtime seam reused by:
 *   - Ticket #50: `/loop-me` lightweight read-only periodic loops
 *   - Ticket #51: `/software-factory` local sandbox factory runs
 *
 * Enforces:
 *   - Independent shared background concurrency cap (default `<= 2`), leaving the
 *     foreground `dsh` subagent pool free for interactive work
 *   - Idempotency deduplication for active/queued background triggers
 *   - Per-source circuit breaker (2 consecutive failures or timeout/over-budget -> auto-pause
 *     + emit compact `decision-brief/1` alert to bottom-left Top Layer)
 *   - Always-visible global emergency stop ("暂停全部后台循环/工厂") immediately halting
 *     active background runs, pausing background subagents, and blocking new dispatches
 *
 * Mounts at `/thoughtdag/api/phytory-bg-guard/*`.
 */
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_BACKGROUND_CONCURRENCY_LIMIT,
  DEFAULT_CIRCUIT_BREAKER_FAILURES,
  createBackgroundAlertDecisionBrief,
  evaluateBackgroundRunGuard,
  phytoryBgGuardBasePath,
} from '../../packages/workbench-protocols/src/phytory-bg-guard-contract.mjs';
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs';
import { getOrCreateSharedSubagentCoordinator } from './subagents.mjs';

const MAX_JSON_BODY = 256 * 1024;
const MAX_ALERTS = 30;
const SHARED_GUARDS = new WeakMap();

async function readJsonBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    const buf = Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_JSON_BODY) fail(413, '请求体过大');
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail(400, '请求体不是合法的 JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail(400, '请求体必须是 JSON 对象');
  }
  return parsed;
}

export function createBackgroundGuardController(options = {}) {
  const concurrencyLimit = Math.max(
    1,
    Math.min(
      DEFAULT_BACKGROUND_CONCURRENCY_LIMIT,
      Number(options.concurrencyLimit ?? DEFAULT_BACKGROUND_CONCURRENCY_LIMIT) || DEFAULT_BACKGROUND_CONCURRENCY_LIMIT,
    ),
  );
  const failureThreshold = Math.max(
    1,
    Number(options.failureThreshold ?? DEFAULT_CIRCUIT_BREAKER_FAILURES) || DEFAULT_CIRCUIT_BREAKER_FAILURES,
  );
  const subagentCoordinator = options.subagentCoordinator ?? null;

  let emergencyStopped = false;
  let emergencyStoppedAt = null;
  let emergencyReason = null;

  const activeRuns = new Map();
  const queuedRuns = [];
  const idempotencyIndex = new Map();
  const circuitBreakers = new Map();
  const alerts = [];
  const stopHooks = new Set();
  const circuitBreakerHooks = new Set();
  const listeners = new Set();

  const ensureBreaker = (sourceId, kind = 'periodic-loop') => {
    let rec = circuitBreakers.get(sourceId);
    if (!rec) {
      rec = {
        sourceId,
        kind,
        consecutiveFailures: 0,
        tripped: false,
        trippedAt: null,
        lastError: null,
        lastBriefId: null,
      };
      circuitBreakers.set(sourceId, rec);
    }
    return rec;
  };

  const getState = () => ({
    emergencyStopped,
    emergencyStoppedAt,
    emergencyReason,
    concurrencyLimit,
    failureThreshold,
    activeCount: activeRuns.size,
    queuedCount: queuedRuns.length,
    activeRuns: [...activeRuns.values()].map((r) => ({
      runId: r.runId,
      kind: r.kind,
      sourceId: r.sourceId,
      workspaceId: r.workspaceId,
      label: r.label,
      startedAt: r.startedAt,
    })),
    circuitBreakers: Object.fromEntries(
      [...circuitBreakers.entries()].map(([k, v]) => [k, { ...v }]),
    ),
    alerts: alerts.map((a) => ({ ...a })),
  });

  const emitEvent = (type, payload = {}) => {
    const evt = {
      type,
      timestamp: new Date().toISOString(),
      state: getState(),
      ...payload,
    };
    for (const listener of listeners) {
      try {
        listener(evt);
      } catch {
        // Subscribers own their errors.
      }
    }
  };

  const pushAlert = ({ kind, source, sourceId, workspaceId, brief }) => {
    const alert = {
      id: `bgalert-${randomUUID().slice(0, 10)}`,
      kind,
      source,
      sourceId: sourceId ?? null,
      workspaceId: workspaceId ?? null,
      brief,
      dismissed: false,
      createdAt: new Date().toISOString(),
    };
    alerts.unshift(alert);
    if (alerts.length > MAX_ALERTS) alerts.length = MAX_ALERTS;
    emitEvent('bg-alert', { alert });
    return alert;
  };

  const tripCircuitBreaker = async ({
    sourceId,
    kind,
    workspaceId,
    label,
    reason,
    pointers = [],
  }) => {
    const breaker = ensureBreaker(sourceId, kind);
    breaker.tripped = true;
    breaker.trippedAt = new Date().toISOString();
    breaker.lastError = reason;

    const briefSource = kind === 'factory-run' ? 'factory-blueprint' : 'periodic-loop';
    const brief = createBackgroundAlertDecisionBrief({
      source: briefSource,
      sourceId,
      title: `${label || sourceId} 已自动熔断暂停`,
      reason,
      consecutiveFailures: breaker.consecutiveFailures,
      pointers,
    });
    breaker.lastBriefId = brief.id;

    for (const hook of circuitBreakerHooks) {
      try {
        await hook({
          sourceId,
          kind,
          workspaceId: workspaceId ?? null,
          consecutiveFailures: breaker.consecutiveFailures,
          reason,
          brief,
        });
      } catch {
        // Hook failures must not prevent circuit-breaker alert emission.
      }
    }

    const alert = pushAlert({
      kind: 'circuit-breaker',
      source: briefSource,
      sourceId,
      workspaceId,
      brief,
    });

    return { breaker: { ...breaker }, brief, alert };
  };

  const startEntry = (entry) => {
    entry.startedAt = new Date().toISOString();
    const abortController = new AbortController();
    entry.abortController = abortController;
    activeRuns.set(entry.runId, entry);
    emitEvent('run-started', {
      runId: entry.runId,
      sourceId: entry.sourceId,
      kind: entry.kind,
    });

    let timeoutTimer = null;
    let timedOut = false;
    if (Number.isFinite(entry.timeoutMs) && entry.timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        abortController.abort(new Error(`执行超过超时上限（${entry.timeoutMs}ms）`));
      }, entry.timeoutMs);
      timeoutTimer.unref?.();
    }

    Promise.resolve()
      .then(() => entry.execute({ runId: entry.runId, signal: abortController.signal }))
      .then(async (result) => {
        if (timeoutTimer) clearTimeout(timeoutTimer);
        activeRuns.delete(entry.runId);
        if (entry.idempotencyKey && idempotencyIndex.get(entry.idempotencyKey) === entry) {
          idempotencyIndex.delete(entry.idempotencyKey);
        }

        if (entry.abortedByEmergencyStop) {
          entry.resolve({
            runId: entry.runId,
            status: 'aborted',
            code: 'EMERGENCY_STOP_ACTIVE',
            circuitBreakerTripped: false,
          });
          emitEvent('run-finished', { runId: entry.runId, status: 'aborted' });
          drain();
          return;
        }

        if (result && typeof result === 'object' && result.overBudget === true) {
          const breaker = ensureBreaker(entry.sourceId, entry.kind);
          breaker.consecutiveFailures += 1;
          const reason = typeof result.error === 'string' && result.error.trim()
            ? result.error.trim()
            : '执行超出单次预算上限';
          const tripped = await tripCircuitBreaker({
            sourceId: entry.sourceId,
            kind: entry.kind,
            workspaceId: entry.workspaceId,
            label: entry.label,
            reason,
            pointers: entry.pointers,
          });
          entry.resolve({
            runId: entry.runId,
            status: 'failed',
            error: reason,
            circuitBreakerTripped: true,
            alertBrief: tripped.brief,
          });
          emitEvent('run-finished', { runId: entry.runId, status: 'failed', circuitBreakerTripped: true });
          drain();
          return;
        }

        const breaker = ensureBreaker(entry.sourceId, entry.kind);
        breaker.consecutiveFailures = 0;
        breaker.lastError = null;
        entry.resolve({
          runId: entry.runId,
          status: 'completed',
          result,
          circuitBreakerTripped: false,
        });
        emitEvent('run-finished', { runId: entry.runId, status: 'completed' });
        drain();
      })
      .catch(async (error) => {
        if (timeoutTimer) clearTimeout(timeoutTimer);
        activeRuns.delete(entry.runId);
        if (entry.idempotencyKey && idempotencyIndex.get(entry.idempotencyKey) === entry) {
          idempotencyIndex.delete(entry.idempotencyKey);
        }

        if (entry.abortedByEmergencyStop) {
          entry.resolve({
            runId: entry.runId,
            status: 'aborted',
            code: 'EMERGENCY_STOP_ACTIVE',
            circuitBreakerTripped: false,
          });
          emitEvent('run-finished', { runId: entry.runId, status: 'aborted' });
          drain();
          return;
        }

        const breaker = ensureBreaker(entry.sourceId, entry.kind);
        breaker.consecutiveFailures += 1;
        const message = error instanceof Error ? error.message : String(error);
        breaker.lastError = message;

        const isBudgetOrTimeout = timedOut || error?.code === 'BUDGET_EXCEEDED' || error?.code === 'LOOP_TIMEOUT';
        const shouldTrip = isBudgetOrTimeout || breaker.consecutiveFailures >= failureThreshold;

        let alertBrief = null;
        if (shouldTrip) {
          const reason = isBudgetOrTimeout
            ? `${timedOut ? '执行超时' : '超出预算'}：${message}`
            : `连续失败 ${breaker.consecutiveFailures} 次：${message}`;
          const tripped = await tripCircuitBreaker({
            sourceId: entry.sourceId,
            kind: entry.kind,
            workspaceId: entry.workspaceId,
            label: entry.label,
            reason,
            pointers: entry.pointers,
          });
          alertBrief = tripped.brief;
        }

        entry.resolve({
          runId: entry.runId,
          status: 'failed',
          error: message,
          code: error?.code ?? 'BACKGROUND_RUN_FAILED',
          consecutiveFailures: breaker.consecutiveFailures,
          circuitBreakerTripped: shouldTrip,
          ...(alertBrief ? { alertBrief } : {}),
        });
        emitEvent('run-finished', {
          runId: entry.runId,
          status: 'failed',
          circuitBreakerTripped: shouldTrip,
        });
        drain();
      });
  };

  const drain = () => {
    if (emergencyStopped) return;
    while (activeRuns.size < concurrencyLimit && queuedRuns.length > 0) {
      const next = queuedRuns.shift();
      if (!next) break;
      const breaker = circuitBreakers.get(next.sourceId);
      if (breaker?.tripped) {
        if (next.idempotencyKey && idempotencyIndex.get(next.idempotencyKey) === next) {
          idempotencyIndex.delete(next.idempotencyKey);
        }
        next.resolve({
          runId: next.runId,
          status: 'blocked',
          code: 'CIRCUIT_BREAKER_OPEN',
          error: '该任务已处于自动熔断暂停状态，等待人工恢复。',
          circuitBreakerTripped: true,
        });
        continue;
      }
      startEntry(next);
    }
  };

  const scheduleRun = ({
    kind = 'periodic-loop',
    sourceId,
    workspaceId = null,
    label = '',
    idempotencyKey = null,
    timeoutMs = null,
    pointers = [],
    execute,
  } = {}) => {
    if (typeof sourceId !== 'string' || !sourceId.trim()) {
      throw new Error('scheduleRun 需要非空的 sourceId');
    }
    if (typeof execute !== 'function') {
      throw new Error('scheduleRun 需要 execute 回调函数');
    }
    const cleanSourceId = sourceId.trim();
    const breaker = circuitBreakers.get(cleanSourceId);
    const guardCheck = evaluateBackgroundRunGuard({
      emergencyStopped,
      activeBackgroundCount: 0, // queuing handles saturation gracefully
      concurrencyLimit,
      consecutiveFailures: breaker?.tripped ? failureThreshold : (breaker?.consecutiveFailures ?? 0),
      failureThreshold,
    });
    if (!guardCheck.allowed) {
      return {
        accepted: false,
        deduplicated: false,
        code: guardCheck.code,
        message: guardCheck.message,
        completion: Promise.resolve({
          status: 'blocked',
          code: guardCheck.code,
          error: guardCheck.message,
        }),
      };
    }

    const cleanKey = typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : null;
    if (cleanKey && idempotencyIndex.has(cleanKey)) {
      const existing = idempotencyIndex.get(cleanKey);
      return {
        accepted: true,
        deduplicated: true,
        runId: existing.runId,
        completion: existing.completion,
      };
    }

    let resolveCompletion;
    const completion = new Promise((resolve) => {
      resolveCompletion = resolve;
    });

    const entry = {
      runId: `bgrun-${randomUUID().slice(0, 10)}`,
      kind: kind === 'factory-run' ? 'factory-run' : 'periodic-loop',
      sourceId: cleanSourceId,
      workspaceId: typeof workspaceId === 'string' && workspaceId.trim() ? workspaceId.trim() : null,
      label: typeof label === 'string' && label.trim() ? label.trim() : cleanSourceId,
      idempotencyKey: cleanKey,
      timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? Number(timeoutMs) : null,
      pointers: Array.isArray(pointers) ? pointers : [],
      execute,
      startedAt: null,
      abortController: null,
      abortedByEmergencyStop: false,
      resolve: resolveCompletion,
      completion,
    };

    if (cleanKey) idempotencyIndex.set(cleanKey, entry);
    queuedRuns.push(entry);
    emitEvent('run-queued', { runId: entry.runId, sourceId: entry.sourceId, kind: entry.kind });
    drain();

    return {
      accepted: true,
      deduplicated: false,
      runId: entry.runId,
      queued: !activeRuns.has(entry.runId),
      completion,
    };
  };

  const triggerEmergencyStop = async ({ reason = '人工触发全局急停：已暂停全部后台循环与工厂调度。', triggeredBy = 'user' } = {}) => {
    emergencyStopped = true;
    emergencyStoppedAt = new Date().toISOString();
    emergencyReason = typeof reason === 'string' && reason.trim()
      ? reason.trim()
      : '人工触发全局急停：已暂停全部后台循环与工厂调度。';

    if (subagentCoordinator && typeof subagentCoordinator.setBackgroundPaused === 'function') {
      subagentCoordinator.setBackgroundPaused(true);
    }

    // Abort all currently active background runs
    for (const entry of activeRuns.values()) {
      entry.abortedByEmergencyStop = true;
      entry.abortController?.abort(new Error(emergencyReason));
    }

    // Cancel all queued background runs
    while (queuedRuns.length > 0) {
      const queued = queuedRuns.shift();
      if (!queued) continue;
      if (queued.idempotencyKey && idempotencyIndex.get(queued.idempotencyKey) === queued) {
        idempotencyIndex.delete(queued.idempotencyKey);
      }
      queued.resolve({
        runId: queued.runId,
        status: 'aborted',
        code: 'EMERGENCY_STOP_ACTIVE',
        error: emergencyReason,
      });
    }

    // Notify loop scheduler & future factory runner to pause all active entries immediately
    const hookResults = [];
    for (const hook of stopHooks) {
      try {
        hookResults.push(await hook({ reason: emergencyReason, triggeredBy }));
      } catch {
        // Best-effort hook execution
      }
    }

    const brief = createBackgroundAlertDecisionBrief({
      source: 'periodic-loop',
      sourceId: 'global-emergency-stop',
      title: '已开启后台全局急停',
      reason: emergencyReason,
      findings: [
        '已阻断所有新的后台循环与工厂自动调度。',
        '正在运行的后台巡检已中止，原活跃循环已统一切回 paused 状态。',
      ],
      decisionsNeeded: [
        {
          id: 'resume-bg-guard',
          prompt: '确认环境安全后，可在顶栏手动解除全局急停并逐项恢复循环。',
          recommended: '排查后再手动恢复',
          options: ['保持暂停'],
          targetSkill: null,
          actionKind: 'bg-emergency-resume',
        },
      ],
    });

    pushAlert({
      kind: 'emergency-stop',
      source: 'periodic-loop',
      sourceId: 'global-emergency-stop',
      workspaceId: null,
      brief,
    });

    emitEvent('emergency-stop', { reason: emergencyReason, triggeredBy });
    return { state: getState(), hookResults, brief };
  };

  const resumeBackgroundGuard = ({ humanConfirmed = false } = {}) => {
    if (humanConfirmed !== true) {
      const err = new HostRouteError(403, '解除后台全局急停必须由人工明确确认（humanConfirmed: true）');
      err.code = 'HUMAN_APPROVAL_REQUIRED';
      throw err;
    }
    emergencyStopped = false;
    emergencyStoppedAt = null;
    emergencyReason = null;
    if (subagentCoordinator && typeof subagentCoordinator.setBackgroundPaused === 'function') {
      subagentCoordinator.setBackgroundPaused(false);
    }
    emitEvent('emergency-resumed', {});
    drain();
    return { state: getState() };
  };

  const resetCircuitBreaker = (sourceId, { humanConfirmed = false } = {}) => {
    if (humanConfirmed !== true) {
      const err = new HostRouteError(403, '恢复已熔断的后台任务必须由人工排查后显式确认（humanConfirmed: true）');
      err.code = 'HUMAN_APPROVAL_REQUIRED';
      throw err;
    }
    const breaker = circuitBreakers.get(sourceId);
    if (breaker) {
      breaker.consecutiveFailures = 0;
      breaker.tripped = false;
      breaker.trippedAt = null;
      breaker.lastError = null;
    }
    emitEvent('circuit-breaker-reset', { sourceId });
    return { sourceId, breaker: breaker ? { ...breaker } : null };
  };

  const dismissAlert = (alertId) => {
    const target = alerts.find((a) => a.id === alertId);
    if (!target) return false;
    target.dismissed = true;
    emitEvent('alert-dismissed', { alertId });
    return true;
  };

  const registerStopHook = (fn) => {
    if (typeof fn !== 'function') return () => {};
    stopHooks.add(fn);
    return () => stopHooks.delete(fn);
  };

  const registerCircuitBreakerHook = (fn) => {
    if (typeof fn !== 'function') return () => {};
    circuitBreakerHooks.add(fn);
    return () => circuitBreakerHooks.delete(fn);
  };

  const subscribe = (listener) => {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  const dispose = () => {
    for (const entry of activeRuns.values()) {
      entry.abortedByEmergencyStop = true;
      entry.abortController?.abort(new Error('宿主正在关闭'));
    }
    activeRuns.clear();
    queuedRuns.length = 0;
    idempotencyIndex.clear();
    listeners.clear();
  };

  return {
    getState,
    scheduleRun,
    triggerEmergencyStop,
    resumeBackgroundGuard,
    resetCircuitBreaker,
    dismissAlert,
    registerStopHook,
    registerCircuitBreakerHook,
    subscribe,
    dispose,
  };
}

export function getOrCreateSharedBackgroundGuard(ctx, config = {}) {
  if (config.guard) return config.guard;
  if (ctx && typeof ctx === 'object' && SHARED_GUARDS.has(ctx)) {
    return SHARED_GUARDS.get(ctx);
  }
  const subagentCoordinator = config.subagentCoordinator
    ?? (ctx ? getOrCreateSharedSubagentCoordinator(ctx, config) : null);
  const guard = createBackgroundGuardController({
    concurrencyLimit: config.backgroundConcurrencyLimit ?? DEFAULT_BACKGROUND_CONCURRENCY_LIMIT,
    failureThreshold: config.backgroundFailureThreshold ?? DEFAULT_CIRCUIT_BREAKER_FAILURES,
    subagentCoordinator,
  });
  if (ctx && typeof ctx === 'object') {
    SHARED_GUARDS.set(ctx, guard);
  }
  return guard;
}

export function createPhytoryBgGuardHandler(ctx, config = {}) {
  const prefix = phytoryBgGuardBasePath(config.mountPrefix);
  const trusted = trustedHostSet(config.trustedHosts);
  const guard = getOrCreateSharedBackgroundGuard(ctx, config);
  const sseClients = new Set();

  const handler = async function handlePhytoryBgGuard(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost');
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname;
      fence(req, trusted, { requireOriginForNonGet: true });

      if (req.method === 'GET' && (subpath === '/state' || subpath === '/')) {
        return send(res, 200, { state: guard.getState() });
      }

      if (req.method === 'GET' && subpath === '/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-content-type-options': 'nosniff',
        });
        const writeEvent = (evt) => {
          try {
            res.write(`event: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`);
          } catch {
            // Ignore closed stream writes
          }
        };
        writeEvent({ type: 'snapshot', timestamp: new Date().toISOString(), state: guard.getState() });
        const unsub = guard.subscribe(writeEvent);
        const keepalive = setInterval(() => {
          try { res.write(': keepalive\n\n'); } catch { /* ignore */ }
        }, 25_000);
        keepalive.unref?.();
        const cleanup = () => {
          clearInterval(keepalive);
          unsub();
          sseClients.delete(cleanup);
        };
        sseClients.add(cleanup);
        req.on('close', cleanup);
        return;
      }

      if (req.method === 'POST' && subpath === '/emergency-stop') {
        const body = await readJsonBody(req);
        const result = await guard.triggerEmergencyStop({
          reason: body.reason,
          triggeredBy: typeof body.triggeredBy === 'string' ? body.triggeredBy : 'user',
        });
        return send(res, 200, result);
      }

      if (req.method === 'POST' && subpath === '/resume') {
        const body = await readJsonBody(req);
        const result = guard.resumeBackgroundGuard({ humanConfirmed: body.humanConfirmed === true });
        return send(res, 200, result);
      }

      const dismissMatch = /^\/alerts\/([^/]+)\/dismiss$/.exec(subpath);
      if (req.method === 'POST' && dismissMatch) {
        const alertId = decodeURIComponent(dismissMatch[1]);
        const ok = guard.dismissAlert(alertId);
        if (!ok) fail(404, `未找到告警简报：${alertId}`);
        return send(res, 200, { ok: true, state: guard.getState() });
      }

      fail(404, '未找到后台安全护栏接口');
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(
          res,
          error.status,
          { error: error.message, ...(error.code ? { code: error.code } : {}) },
          error.headers,
        );
      }
      return send(res, 500, { error: error instanceof Error ? error.message : '后台护栏处理失败' });
    }
  };

  const dispose = () => {
    for (const cleanup of [...sseClients]) cleanup();
    sseClients.clear();
  };

  return { handler, guard, dispose };
}

export function registerPhytoryBgGuard(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer');
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {};
  }
  const prefix = phytoryBgGuardBasePath(config.mountPrefix);
  const { handler, guard, dispose } = createPhytoryBgGuardHandler(ctx, config);
  const mount = () => {
    const unregister = webServer.register({ kind: 'prefix', path: prefix, handler });
    return () => {
      dispose();
      guard.dispose();
      if (typeof unregister === 'function') unregister();
    };
  };
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory shared background guard & emergency stop');
  }
  return mount();
}
