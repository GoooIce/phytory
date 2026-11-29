import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_BACKGROUND_SUBAGENT_LIMIT,
  DEFAULT_FOREGROUND_SUBAGENT_LIMIT,
  DSH_MAX_ACTIVE_SUBAGENTS,
  createSubagentQueueCoordinator,
  createSubagentsHandler,
} from './subagents.mjs';

function makeRes() {
  return {
    status: 0,
    headers: {},
    body: null,
    writeHead(status, hdrs) {
      this.status = status;
      this.headers = hdrs;
    },
    end(raw) {
      this.body = raw ? JSON.parse(raw) : null;
    },
  };
}

function makeReq(method, url, body) {
  const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
  return {
    method,
    url,
    headers: {
      host: 'localhost:3080',
      ...(method !== 'GET' ? { origin: 'http://localhost:3080' } : {}),
    },
    async *[Symbol.asyncIterator]() {
      if (payload) yield payload;
    },
  };
}

function createDeferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function waitForCoordinatorState(coordinator, predicate, timeoutMs = 4000) {
  if (predicate()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error('waitForCoordinatorState timeout'));
    }, timeoutMs);
    const unsubscribe = coordinator.subscribe(() => {
      if (predicate()) {
        clearTimeout(timer);
        unsubscribe();
        resolve();
      }
    });
  });
}

test('subagent queue coordinator queues dispatches beyond maxActiveSubagents=8 and foreground/background caps instead of failing with ACTIVATION_LIMIT_REACHED', async () => {
  assert.equal(DSH_MAX_ACTIVE_SUBAGENTS, 8);
  assert.equal(DEFAULT_FOREGROUND_SUBAGENT_LIMIT, 3);
  assert.equal(DEFAULT_BACKGROUND_SUBAGENT_LIMIT, 2);

  let active = 0;
  let peakActive = 0;
  const resolvers = new Map();
  let onRunnerEntered = () => {};

  const coordinator = createSubagentQueueCoordinator({
    maxActive: 8,
    foregroundLimit: 3,
    backgroundLimit: 2,
    runner: async (job) => {
      active += 1;
      peakActive = Math.max(peakActive, active);
      return await new Promise((resolve, reject) => {
        resolvers.set(job.id, {
          finish: (val) => { active -= 1; resolve(val); },
          fail: (err) => { active -= 1; reject(err); },
        });
        onRunnerEntered();
      });
    },
  });

  const waitForResolversCount = (expected) => {
    if (resolvers.size >= expected) return Promise.resolve();
    const d = createDeferred();
    onRunnerEntered = () => {
      if (resolvers.size >= expected) {
        onRunnerEntered = () => {};
        d.resolve();
      }
    };
    return d.promise;
  };

  // Enqueue 10 foreground jobs (> foregroundLimit 3 and > dsh max 8)
  const fgReady = waitForResolversCount(3);
  const jobs = [];
  for (let i = 0; i < 10; i += 1) {
    jobs.push(coordinator.enqueue({
      lane: 'foreground',
      prompt: `Slice task ${i}`,
      cwd: `/tmp/worktree-${i}`,
    }));
  }

  await fgReady;
  const stats1 = coordinator.stats();
  assert.equal(stats1.activeTotal, 3);
  assert.equal(stats1.activeForeground, 3);
  assert.equal(stats1.queuedTotal, 7);
  assert.equal(peakActive, 3);

  // Also enqueue 3 background jobs: only 2 start concurrently
  const bgReady = waitForResolversCount(5);
  const bgJobs = [];
  for (let i = 0; i < 3; i += 1) {
    bgJobs.push(coordinator.enqueue({ lane: 'background', prompt: `Loop ${i}` }));
  }
  await bgReady;
  const stats2 = coordinator.stats();
  assert.equal(stats2.activeBackground, 2);
  assert.equal(stats2.activeTotal, 5);
  assert.ok(stats2.activeTotal <= DSH_MAX_ACTIVE_SUBAGENTS);

  // Cancel one queued job
  const cancelRes = await coordinator.cancel(jobs[9].id);
  assert.equal(cancelRes.ok, true);
  assert.equal(coordinator.get(jobs[9].id)?.status, 'cancelled');

  // Drain all running jobs cleanly without wall-clock sleeps
  const allDrained = waitForCoordinatorState(
    coordinator,
    () => coordinator.stats().activeTotal === 0 && coordinator.stats().queuedTotal === 0,
  );
  const drainNext = () => {
    const entries = [...resolvers.entries()];
    resolvers.clear();
    for (const [id, ctrl] of entries) {
      ctrl.finish({ ok: true, id });
    }
  };
  onRunnerEntered = () => {
    queueMicrotask(drainNext);
  };
  drainNext();
  await allDrained;

  assert.equal(coordinator.stats().activeTotal, 0);
  assert.equal(coordinator.stats().queuedTotal, 0);
  assert.equal(coordinator.get(jobs[0].id)?.status, 'completed');
  assert.equal(coordinator.get(bgJobs[2].id)?.status, 'completed');
});

test('subagent coordinator requeues cleanly when upstream dsh reports ACTIVATION_LIMIT_REACHED', async () => {
  let attempts = 0;
  const coordinator = createSubagentQueueCoordinator({
    maxActive: 8,
    foregroundLimit: 3,
    retryDelayMs: 5,
    runner: async () => {
      attempts += 1;
      if (attempts === 1) {
        const err = new Error('ACTIVATION_LIMIT_REACHED: max 8 active subagents');
        err.code = 'ACTIVATION_LIMIT_REACHED';
        throw err;
      }
      return { sessionId: 'sub-session-ok' };
    },
  });

  const job = coordinator.enqueue({ lane: 'foreground', prompt: 'run slice', cwd: '/tmp/ws' });
  await waitForCoordinatorState(coordinator, () => coordinator.get(job.id)?.status === 'completed');
  const settled = coordinator.get(job.id);
  assert.equal(settled?.status, 'completed');
  assert.equal(attempts, 2);
});

test('HTTP /thoughtdag/api/subagents enforces user-only skill guard and exposes dispatch/status/cancel', async () => {
  const { handler, coordinator } = createSubagentsHandler({}, {
    runner: async (job) => ({ sessionId: `sess-${job.id}`, cwd: job.cwd }),
  });

  // Attempting to dispatch a user-only skill via subagent is blocked (403)
  const blockedRes = makeRes();
  await handler(
    makeReq('POST', '/thoughtdag/api/subagents/dispatch', {
      lane: 'foreground',
      skill: 'paper-draft',
      callerSkill: 'implement-spec',
      prompt: 'draft manuscript',
    }),
    blockedRes,
  );
  assert.equal(blockedRes.status, 403);
  assert.equal(blockedRes.body.code, 'USER_ONLY_SKILL_FORBIDDEN');

  // Dispatching a composable skill succeeds
  const okRes = makeRes();
  await handler(
    makeReq('POST', '/thoughtdag/api/subagents/dispatch', {
      lane: 'foreground',
      skill: 'flint-charts',
      callerSkill: 'implement-spec',
      cwd: '/tmp/run-1',
      prompt: 'generate summary chart',
    }),
    okRes,
  );
  assert.equal(okRes.status, 202);
  assert.ok(okRes.body.job.id);
  assert.equal(okRes.body.job.cwd, '/tmp/run-1');

  await waitForCoordinatorState(coordinator, () => coordinator.get(okRes.body.job.id)?.status === 'completed');
  const listRes = makeRes();
  await handler(makeReq('GET', '/thoughtdag/api/subagents'), listRes);
  assert.equal(listRes.status, 200);
  assert.equal(listRes.body.stats.maxActive, 8);
  assert.equal(coordinator.get(okRes.body.job.id)?.status, 'completed');
});
