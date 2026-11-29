import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs';
import { createBackgroundGuardController } from './phytory-bg-guard.mjs';
import { createPhytoryLoopsHandler } from './phytory-loops.mjs';
import { createWorkItem, initPhytoryWorkspace } from './phytory-store.mjs';

function defer() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

async function createTempWorkspace() {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-loops-test-'));
  await initPhytoryWorkspace(dir);
  await writeFile(join(dir, 'src-sample.txt'), 'original source content\n', 'utf8');
  await writeFile(join(dir, 'data-sample.csv'), 'gene,expr\nG1,12.5\n', 'utf8');
  return dir;
}

async function startServer(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

describe('phytory-loops host store & lightweight read-only scheduler (#50)', () => {
  it('persists loops to .phytory/artifacts/loops/<slug>.md as draft, absorbs profile into .phytory/wiki/loop-context.md without root NOTES.md, and blocks write/batch intent', async () => {
    const wsDir = await createTempWorkspace();
    const guard = createBackgroundGuardController({ concurrencyLimit: 2 });
    const ctx = {
      get(name) {
        if (name === 'workspaceRegistry') {
          return { get: (id) => (id === 'ws-loop' ? { id, path: wsDir } : null) };
        }
        return null;
      },
    };
    const { handler, dispose } = createPhytoryLoopsHandler(ctx, { guard });
    const srv = await startServer(handler);
    const headers = { origin: srv.baseUrl, 'content-type': 'application/json' };

    try {
      // 1. Write/batch intent is blocked and guided to /software-factory
      const writeRes = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/create`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          workspaceId: 'ws-loop',
          title: '每晚自动修改源码并批量重跑',
          writesCode: true,
          batchRun: true,
        }),
      });
      assert.equal(writeRes.status, 409);
      const writePayload = await writeRes.json();
      assert.equal(writePayload.code, 'WRITE_OR_BATCH_REQUIRES_FACTORY');
      assert.equal(writePayload.routeSuggestion.targetSkill, 'software-factory');

      // 2. Read-only loop persists to .phytory/artifacts/loops/<slug>.md and starts as draft
      const createRes = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/create`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          workspaceId: 'ws-loop',
          slug: 'wiki-lint-watch',
          title: '工作区百科只读巡检',
          trigger_type: 'event',
          event_source: 'wiki-updated',
          checkpoint_policy: 'push-right-brief',
          status: 'active', // host MUST ignore and force draft
          pre_steps: ['读取 .phytory/wiki/index.md', '检查锚点漂移'],
          custom_unknown_note: 'keep-me-losslessly',
        }),
      });
      assert.equal(createRes.status, 201);
      const created = await createRes.json();
      assert.equal(created.loop.spec.status, 'draft');
      assert.equal(created.loop.relativePath, '.phytory/artifacts/loops/wiki-lint-watch.md');

      const rawFile = await readFile(join(wsDir, '.phytory/artifacts/loops/wiki-lint-watch.md'), 'utf8');
      const parsed = parseMarkdownFrontmatter(rawFile);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.frontmatter.status, 'draft');
      assert.equal(parsed.frontmatter.custom_unknown_note, 'keep-me-losslessly');

      // 3. Environment & channel profile goes into .phytory/wiki/loop-context.md, NEVER root NOTES.md
      const ctxRes = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/context`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          workspaceId: 'ws-loop',
          environment: 'macOS 本地工作站 + Python 3.13',
          tools: ['dsh', 'git', 'pytest'],
          channels: ['画布决策简报'],
          notes: '只在工作日巡检，不打扰深夜。',
        }),
      });
      assert.equal(ctxRes.status, 200);
      assert.equal(existsSync(join(wsDir, 'NOTES.md')), false);
      assert.equal(existsSync(join(wsDir, '.phytory/wiki/loop-context.md')), true);
      const contextMd = await readFile(join(wsDir, '.phytory/wiki/loop-context.md'), 'utf8');
      assert.match(contextMd, /Python 3\.13/);
      const indexMd = await readFile(join(wsDir, '.phytory/wiki/index.md'), 'utf8');
      assert.match(indexMd, /loop-context\.md/);
    } finally {
      dispose();
      guard.dispose();
      await srv.close();
      await rm(wsDir, { recursive: true, force: true });
    }
  });

  it('requires explicit boundary confirmation to activate, enforces lock anti-reentrancy, blocks readonly write attempts, and leaves source/data/work-items untouched', async () => {
    const wsDir = await createTempWorkspace();
    const createdItem = await createWorkItem(wsDir, {
      kind: 'triage',
      title: '测试接诊单',
      body: '保持原状态不变',
    });
    const workItemPath = join(wsDir, createdItem.relativePath);
    const workItemBefore = await readFile(workItemPath, 'utf8');

    const hold = defer();
    const enteredRun = defer();
    let lockExistedDuringRun = false;
    const guard = createBackgroundGuardController({ concurrencyLimit: 2 });
    const ctx = {
      get(name) {
        if (name === 'workspaceRegistry') {
          return { get: (id) => (id === 'ws-lock' ? { id, path: wsDir } : null) };
        }
        return null;
      },
    };
    const { handler, dispose } = createPhytoryLoopsHandler(ctx, {
      guard,
      readOnlyRunner: async ({ loop, lockAbsolutePath, sandbox }) => {
        lockExistedDuringRun = existsSync(lockAbsolutePath);
        if (loop.slug === 'slow-lock-loop') {
          enteredRun.resolve();
          await hold.promise;
        }
        return sandbox.emitDecisionBrief({
          title: `${loop.title} 检查点简报`,
          headline: '只读巡检完成，未修改源码、数据或工作项。',
          findings: ['所有文件保持只读状态。'],
        });
      },
    });
    const srv = await startServer(handler);
    const headers = { origin: srv.baseUrl, 'content-type': 'application/json' };

    try {
      const createRes = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/create`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          workspaceId: 'ws-lock',
          slug: 'slow-lock-loop',
          title: '防重入锁巡检',
          trigger_type: 'event',
          event_source: 'materials-imported',
        }),
      });
      const { loop } = await createRes.json();

      // Activate without boundaryConfirmed -> 412 with boundarySummary
      const noConfirm = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/${encodeURIComponent(loop.id)}/activate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspaceId: 'ws-lock', boundaryConfirmed: false }),
      });
      assert.equal(noConfirm.status, 412);
      const noConfirmBody = await noConfirm.json();
      assert.equal(noConfirmBody.code, 'BOUNDARY_CONFIRMATION_REQUIRED');
      assert.ok(noConfirmBody.boundarySummary.items.length >= 4);

      // Activate with boundaryConfirmed: true -> active
      const confirmed = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/${encodeURIComponent(loop.id)}/activate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspaceId: 'ws-lock', boundaryConfirmed: true }),
      });
      assert.equal(confirmed.status, 200);
      assert.equal((await confirmed.json()).loop.spec.status, 'active');

      // Start first run (blocks on `hold`), then immediately trigger a second concurrent run -> 409 LOCK_HELD
      const firstRunPromise = fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/${encodeURIComponent(loop.id)}/trigger`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspaceId: 'ws-lock', triggerKind: 'manual' }),
      });
      await enteredRun.promise;

      const secondRunRes = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/${encodeURIComponent(loop.id)}/trigger`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspaceId: 'ws-lock', triggerKind: 'manual' }),
      });
      assert.equal(secondRunRes.status, 409);
      const secondPayload = await secondRunRes.json();
      assert.equal(secondPayload.code, 'LOCK_HELD');

      hold.resolve();
      const firstRunRes = await firstRunPromise;
      assert.equal(firstRunRes.status, 200);
      const firstPayload = await firstRunRes.json();
      assert.equal(lockExistedDuringRun, true);
      assert.equal(firstPayload.brief.schemaVersion, 'decision-brief/1');
      // Lock file must be released after completion
      assert.equal(existsSync(join(wsDir, loop.lockPath)), false);

      // Simulated write attempt inside read-only session is hard-blocked
      const writeAttempt = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/${encodeURIComponent(loop.id)}/trigger`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          workspaceId: 'ws-lock',
          triggerKind: 'manual',
          simulatedAction: 'write_source',
        }),
      });
      assert.equal(writeAttempt.status, 403);
      const blockedPayload = await writeAttempt.json();
      assert.equal(blockedPayload.code, 'READONLY_LOOP_WRITE_BLOCKED');
      assert.equal(blockedPayload.routeSuggestion.targetSkill, 'software-factory');

      // Source, data, and work item remain untouched
      assert.equal(await readFile(join(wsDir, 'src-sample.txt'), 'utf8'), 'original source content\n');
      assert.equal(await readFile(join(wsDir, 'data-sample.csv'), 'utf8'), 'gene,expr\nG1,12.5\n');
      assert.equal(await readFile(workItemPath, 'utf8'), workItemBefore);
    } finally {
      dispose();
      guard.dispose();
      await srv.close();
      await rm(wsDir, { recursive: true, force: true });
    }
  });

  it('handles missed-schedule single digest without avalanche, debounces events, auto-pauses on 2 consecutive failures, responds to global emergency stop, and instantiates domain-pack templates as draft', async () => {
    const wsDir = await createTempWorkspace();
    let runCount = 0;
    const eventWatchSettled = defer();
    const guard = createBackgroundGuardController({ concurrencyLimit: 2, failureThreshold: 2 });
    const ctx = {
      get(name) {
        if (name === 'workspaceRegistry') {
          return { get: (id) => (id === 'ws-full' ? { id, path: wsDir } : null) };
        }
        return null;
      },
    };
    const { handler, dispose } = createPhytoryLoopsHandler(ctx, {
      guard,
      readOnlyRunner: async ({ loop, sandbox, triggerInput }) => {
        runCount += 1;
        if (loop.slug === 'event-watch' && !triggerInput?.simulateFailure) {
          eventWatchSettled.resolve();
        }
        if (triggerInput?.simulateFailure) {
          throw new Error(`模拟故障：${triggerInput.simulateFailure}`);
        }
        return sandbox.emitDecisionBrief({
          title: `${loop.title} 决策简报`,
          headline: `第 ${runCount} 次只读巡检完成。`,
          findings: ['工作区状态正常。'],
        });
      },
    });
    const srv = await startServer(handler);
    const headers = { origin: srv.baseUrl, 'content-type': 'application/json' };

    try {
      // 1. Schedule loop: activate, then reconcile 6 hours of downtime -> 1 single digest, 0 auto runs
      const schedCreate = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/create`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          workspaceId: 'ws-full',
          slug: 'hourly-digest',
          title: '每小时文献摘要巡检',
          trigger_type: 'schedule',
          interval_minutes: 60,
        }),
      });
      const schedLoop = (await schedCreate.json()).loop;
      await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/${encodeURIComponent(schedLoop.id)}/activate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspaceId: 'ws-full', boundaryConfirmed: true }),
      });

      const runsBeforeReconcile = runCount;
      const closedAtMs = Date.parse('2026-11-29T00:00:00.000Z');
      const reopenAtMs = Date.parse('2026-11-29T06:30:00.000Z');
      const reconcileRes = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/reconcile-missed`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          workspaceId: 'ws-full',
          appClosedAtMs: closedAtMs,
          nowMs: reopenAtMs,
        }),
      });
      assert.equal(reconcileRes.status, 200);
      const reconciled = await reconcileRes.json();
      assert.equal(reconciled.digests.length, 1);
      assert.equal(reconciled.digests[0].missedCount, 6);
      assert.equal(reconciled.digests[0].singleDigest, true);
      assert.equal(reconciled.digests[0].autoCatchUpCount, 0);
      assert.equal(runCount, runsBeforeReconcile); // Zero avalanche catch-up!

      // User approves 1 consolidated catch-up run
      const catchupRes = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/${encodeURIComponent(schedLoop.id)}/missed/resolve`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspaceId: 'ws-full', action: 'run-once' }),
      });
      assert.equal(catchupRes.status, 200);
      const catchupPayload = await catchupRes.json();
      assert.equal(catchupPayload.loop.missedDigest, null);
      assert.equal(runCount, runsBeforeReconcile + 1);

      // 2. Event-first debounce: 3 rapid bursts coalesce into 1 run
      const evtCreate = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/create`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          workspaceId: 'ws-full',
          slug: 'event-watch',
          title: '材料变更防抖巡检',
          trigger_type: 'event',
          event_source: 'materials-imported',
          debounce_ms: 40,
        }),
      });
      const evtLoop = (await evtCreate.json()).loop;
      await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/${encodeURIComponent(evtLoop.id)}/activate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspaceId: 'ws-full', boundaryConfirmed: true }),
      });
      const runsBeforeBurst = runCount;
      await Promise.all([
        fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/events/emit`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ workspaceId: 'ws-full', eventSource: 'materials-imported' }),
        }),
        fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/events/emit`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ workspaceId: 'ws-full', eventSource: 'materials-imported' }),
        }),
        fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/events/emit`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ workspaceId: 'ws-full', eventSource: 'materials-imported' }),
        }),
      ]);
      await eventWatchSettled.promise;
      await Promise.resolve();
      assert.equal(runCount, runsBeforeBurst + 1);

      // 3. Two consecutive failures auto-pause evtLoop on disk & emit alert brief
      const fail1 = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/${encodeURIComponent(evtLoop.id)}/trigger`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspaceId: 'ws-full', triggerKind: 'manual', simulateFailure: '上游响应超时 #1' }),
      });
      assert.equal(fail1.status, 200);
      assert.equal((await fail1.json()).loop.spec.status, 'active');

      const fail2 = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/${encodeURIComponent(evtLoop.id)}/trigger`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspaceId: 'ws-full', triggerKind: 'manual', simulateFailure: '上游响应超时 #2' }),
      });
      assert.equal(fail2.status, 200);
      const fail2Payload = await fail2.json();
      assert.equal(fail2Payload.circuitBreakerTripped, true);
      assert.equal(fail2Payload.loop.spec.status, 'paused');
      assert.equal(fail2Payload.alertBrief.status, 'alert');

      const persistedEvt = parseMarkdownFrontmatter(
        await readFile(join(wsDir, '.phytory/artifacts/loops/event-watch.md'), 'utf8'),
      );
      assert.equal(persistedEvt.frontmatter.status, 'paused');

      // 4. Global emergency stop pauses remaining active schedLoop on disk
      await guard.triggerEmergencyStop({ reason: '测试全局急停' });
      const persistedSched = parseMarkdownFrontmatter(
        await readFile(join(wsDir, '.phytory/artifacts/loops/hourly-digest.md'), 'utf8'),
      );
      assert.equal(persistedSched.frontmatter.status, 'paused');

      // 5. Domain-pack loop template instantiation: always draft, lossless extensions.<packId>, zero silent activation
      const instRes = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/templates/instantiate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          workspaceId: 'ws-full',
          packId: 'omics-watch',
          template: {
            id: 'geo-series-watch',
            title: '开放测序数据新入库巡检',
            trigger_type: 'event',
            event_source: 'materials-imported',
            extensions: {
              'omics-watch': { repository: 'open-archive', taxonFilter: 'plant' },
            },
          },
        }),
      });
      assert.equal(instRes.status, 201);
      const instPayload = await instRes.json();
      assert.equal(instPayload.loop.spec.status, 'draft');
      assert.deepEqual(instPayload.loop.spec.extensions['omics-watch'], {
        repository: 'open-archive',
        taxonFilter: 'plant',
      });
    } finally {
      dispose();
      guard.dispose();
      await srv.close();
      await rm(wsDir, { recursive: true, force: true });
    }
  });
});
