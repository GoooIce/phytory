import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  createBackgroundGuardController,
  createPhytoryBgGuardHandler,
  getOrCreateSharedBackgroundGuard,
} from './phytory-bg-guard.mjs';
import { createSubagentQueueCoordinator } from './subagents.mjs';

function defer() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function startTestServer(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

describe('phytory-bg-guard host controller & routes (shared #50 & #51)', () => {
  it('enforces shared background concurrency <= 2 across mixed periodic-loop and factory-run jobs with FIFO queuing and idempotency', async () => {
    const guard = createBackgroundGuardController({ concurrencyLimit: 2 });
    const d1 = defer();
    const d2 = defer();
    const d3 = defer();
    let maxObservedActive = 0;
    const startedOrder = [];

    const run1 = guard.scheduleRun({
      kind: 'periodic-loop',
      sourceId: 'loop-a',
      label: '巡检 A',
      idempotencyKey: 'loop-a:v1',
      execute: async () => {
        startedOrder.push('loop-a');
        maxObservedActive = Math.max(maxObservedActive, guard.getState().activeCount);
        await d1.promise;
        return { ok: true };
      },
    });

    // Duplicate idempotencyKey while loop-a is active is deduplicated cleanly
    const dupRun = guard.scheduleRun({
      kind: 'periodic-loop',
      sourceId: 'loop-a',
      label: '巡检 A（重复触发）',
      idempotencyKey: 'loop-a:v1',
      execute: async () => ({ shouldNotRun: true }),
    });
    assert.equal(dupRun.deduplicated, true);

    const twoStarted = defer();
    const thirdStarted = defer();

    const run2 = guard.scheduleRun({
      kind: 'factory-run',
      sourceId: 'factory-b',
      label: '工厂沙箱 B',
      execute: async () => {
        startedOrder.push('factory-b');
        maxObservedActive = Math.max(maxObservedActive, guard.getState().activeCount);
        twoStarted.resolve();
        await d2.promise;
        return { ok: true };
      },
    });

    const run3 = guard.scheduleRun({
      kind: 'periodic-loop',
      sourceId: 'loop-c',
      label: '巡检 C',
      execute: async () => {
        startedOrder.push('loop-c');
        maxObservedActive = Math.max(maxObservedActive, guard.getState().activeCount);
        thirdStarted.resolve();
        await d3.promise;
        return { ok: true };
      },
    });

    await twoStarted.promise;
    const midState = guard.getState();
    assert.equal(midState.activeCount, 2);
    assert.equal(midState.queuedCount, 1);
    assert.deepEqual(startedOrder, ['loop-a', 'factory-b']);

    d1.resolve();
    await run1.completion;
    await thirdStarted.promise;
    assert.deepEqual(startedOrder, ['loop-a', 'factory-b', 'loop-c']);
    assert.equal(maxObservedActive, 2);

    d2.resolve();
    d3.resolve();
    await Promise.all([run2.completion, run3.completion]);
    assert.equal(guard.getState().activeCount, 0);
    assert.equal(guard.getState().queuedCount, 0);
    guard.dispose();
  });

  it('auto-trips circuit breaker after 2 consecutive failures, calls pause hook, emits alert decision-brief/1, and requires human reset', async () => {
    const trippedCalls = [];
    const guard = createBackgroundGuardController({ failureThreshold: 2 });
    guard.registerCircuitBreakerHook((info) => {
      trippedCalls.push(info);
    });

    const f1 = guard.scheduleRun({
      kind: 'periodic-loop',
      sourceId: 'loop-flaky',
      workspaceId: 'ws-1',
      label: '百科巡检',
      pointers: [{ label: '循环规格', ref: '.phytory/artifacts/loops/flaky.md', kind: 'artifact' }],
      execute: async () => {
        throw new Error('网络超时 #1');
      },
    });
    const r1 = await f1.completion;
    assert.equal(r1.status, 'failed');
    assert.equal(guard.getState().circuitBreakers['loop-flaky'].consecutiveFailures, 1);
    assert.equal(guard.getState().circuitBreakers['loop-flaky'].tripped, false);
    assert.equal(trippedCalls.length, 0);

    const f2 = guard.scheduleRun({
      kind: 'periodic-loop',
      sourceId: 'loop-flaky',
      workspaceId: 'ws-1',
      label: '百科巡检',
      pointers: [{ label: '循环规格', ref: '.phytory/artifacts/loops/flaky.md', kind: 'artifact' }],
      execute: async () => {
        throw new Error('网络超时 #2');
      },
    });
    const r2 = await f2.completion;
    assert.equal(r2.status, 'failed');
    assert.equal(r2.circuitBreakerTripped, true);
    assert.equal(trippedCalls.length, 1);
    assert.equal(trippedCalls[0].sourceId, 'loop-flaky');

    const state = guard.getState();
    assert.equal(state.circuitBreakers['loop-flaky'].tripped, true);
    assert.equal(state.alerts.length, 1);
    assert.equal(state.alerts[0].brief.schemaVersion, 'decision-brief/1');
    assert.equal(state.alerts[0].brief.status, 'alert');

    // Third attempt is blocked until human resets circuit breaker
    const blocked = guard.scheduleRun({
      kind: 'periodic-loop',
      sourceId: 'loop-flaky',
      label: '百科巡检',
      execute: async () => ({ ok: true }),
    });
    assert.equal(blocked.accepted, false);
    assert.equal(blocked.code, 'CIRCUIT_BREAKER_OPEN');

    // Reset requires humanConfirmed: true
    assert.throws(() => guard.resetCircuitBreaker('loop-flaky', { humanConfirmed: false }), /人工/);
    guard.resetCircuitBreaker('loop-flaky', { humanConfirmed: true });
    assert.equal(guard.getState().circuitBreakers['loop-flaky'].tripped, false);
    guard.dispose();
  });

  it('triggers global emergency stop over HTTP, aborts active runs, pauses subagent background lane, and requires human confirmation to resume', async () => {
    const subagentCoord = createSubagentQueueCoordinator({ backgroundLimit: 2 });
    const ctx = {};
    const sharedGuard = getOrCreateSharedBackgroundGuard(ctx, { subagentCoordinator: subagentCoord });
    assert.equal(getOrCreateSharedBackgroundGuard(ctx), sharedGuard);

    let stopHookCount = 0;
    sharedGuard.registerStopHook(() => {
      stopHookCount += 1;
    });

    let aborted = false;
    const running = sharedGuard.scheduleRun({
      kind: 'periodic-loop',
      sourceId: 'loop-long',
      label: '长时巡检',
      execute: async ({ signal }) => new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          aborted = true;
          resolve({ aborted: true });
        });
      }),
    });

    const { handler } = createPhytoryBgGuardHandler(ctx, { guard: sharedGuard });
    const srv = await startTestServer(handler);
    try {
      const originHeader = { origin: srv.baseUrl, 'content-type': 'application/json' };
      const stopRes = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-bg-guard/emergency-stop`, {
        method: 'POST',
        headers: originHeader,
        body: JSON.stringify({ reason: '人工点击全局急停' }),
      });
      assert.equal(stopRes.status, 200);
      const stopPayload = await stopRes.json();
      assert.equal(stopPayload.state.emergencyStopped, true);
      assert.equal(aborted, true);
      assert.equal(stopHookCount, 1);
      assert.equal(subagentCoord.stats().backgroundPaused, true);
      await running.completion;

      // New background schedule is rejected while emergency stop is active
      const rejected = sharedGuard.scheduleRun({
        kind: 'factory-run',
        sourceId: 'factory-x',
        label: '工厂任务',
        execute: async () => ({ ok: true }),
      });
      assert.equal(rejected.accepted, false);
      assert.equal(rejected.code, 'EMERGENCY_STOP_ACTIVE');

      // Resume without humanConfirmed fails with 403
      const badResume = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-bg-guard/resume`, {
        method: 'POST',
        headers: originHeader,
        body: JSON.stringify({ humanConfirmed: false }),
      });
      assert.equal(badResume.status, 403);

      // Resume with humanConfirmed: true lifts emergency stop
      const okResume = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-bg-guard/resume`, {
        method: 'POST',
        headers: originHeader,
        body: JSON.stringify({ humanConfirmed: true }),
      });
      assert.equal(okResume.status, 200);
      const resumedPayload = await okResume.json();
      assert.equal(resumedPayload.state.emergencyStopped, false);
      assert.equal(subagentCoord.stats().backgroundPaused, false);
    } finally {
      await srv.close();
      sharedGuard.dispose();
      subagentCoord.dispose();
    }
  });
});
