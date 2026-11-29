#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #50:
 *   - `/loop-me` persists spec to `.phytory/artifacts/loops/<slug>.md` as `draft`,
 *     absorbs environment/channels profile into `.phytory/wiki/loop-context.md` (no root `NOTES.md`),
 *     projects non-blocking Periodic Loop card outside work-item DAG linked to Chief via provenance edge
 *   - Write/batch intent is intercepted and guided to `/software-factory`
 *   - Activation requires explicit `<dialog>` Boundary Confirmation before transitioning `draft -> active`
 *   - Read-only Fresh session emits compact `decision-brief/1` only and leaves source/data untouched
 *   - Missed schedule cycles while closed coalesce into ONE single digest prompt (zero avalanche)
 *   - Shared background concurrency cap `<= 2`
 *   - 2 consecutive failures auto-pause loop on disk & pop bottom-left Top Layer alert Decision Brief
 *   - Always-visible topbar global emergency stop ("暂停全部后台循环/工厂") immediately halts & pauses active loops
 *   - Domain-pack loop templates instantiate as `draft` with lossless `extensions.<packId>`, zero silent activation,
 *     and cannot bypass `user-only` skill gate
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMarkdownFrontmatter } from '../packages/workbench-protocols/src/frontmatter.mjs';
import { createPhytoryBgGuardHandler } from '../workbench/dsh/phytory-bg-guard.mjs';
import { createPhytoryChiefHandler } from '../workbench/dsh/phytory-chief.mjs';
import { createPhytoryLoopsHandler } from '../workbench/dsh/phytory-loops.mjs';
import { initPhytoryWorkspace } from '../workbench/dsh/phytory-store.mjs';
import { createPhytoryWorkHandler } from '../workbench/dsh/phytory-work.mjs';
import { createSkillsHandler } from '../workbench/dsh/skills.mjs';
import { createSubagentsHandler } from '../workbench/dsh/subagents.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-t50-e2e';
const WORKSPACE_ID = 'ws-t50-local';

function defer() {
  let resolveFn;
  const promise = new Promise((r) => { resolveFn = r; });
  return { promise, resolve: resolveFn };
}

function buildSeededRecords(missedLoopState) {
  const now = new Date().toISOString();
  const nodes = [
    {
      id: `chief-of-staff:workspace:${WORKSPACE_ID}`,
      position: { x: 40, y: 40 },
      data: {
        kind: 'thought',
        isRoot: true,
        question: '工作区主控台',
        response: '工作区长程主控台已就绪。',
        summary: '工作区主控台',
        tokenCount: 12_000,
        dshTurnState: 'completed',
        chiefOfStaff: {
          chiefId: 'chief-workspace',
          nodeId: `chief-of-staff:workspace:${WORKSPACE_ID}`,
          scope: 'workspace',
          workspaceId: WORKSPACE_ID,
          effortSlug: null,
          title: '工作区主控台',
          sessionId: 'chief-e2e-1',
          tokenCount: 12_000,
          wikiIndexPath: '.phytory/wiki/index.md',
          wikiIndexReadAt: now,
          wikiPageCount: 1,
          staleWikiCount: 0,
          completedSubagentCount: 0,
          briefs: [],
          proposals: [],
          sessionHistory: [],
          updatedAt: now,
        },
      },
    },
    {
      id: missedLoopState.nodeId,
      position: { x: 520, y: 40 },
      data: {
        kind: 'thought',
        isRoot: true,
        question: missedLoopState.spec.title,
        response: '等待处理错过周期单次合并提示。',
        summary: missedLoopState.spec.title,
        topic: 'periodic-loop',
        dshTurnState: 'completed',
        periodicLoop: missedLoopState,
      },
    },
  ];
  return [
    ['thoughtdag:projects', { activeId: PROJECT_ID, projects: [{ id: PROJECT_ID, name: 'Ticket 50 E2E', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes, edges: [] } }],
  ];
}

async function startServer(wsDir) {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: (id) => (id === WORKSPACE_ID ? { id: WORKSPACE_ID, path: wsDir, title: 'T50 Workspace' } : undefined),
          list: () => [{ id: WORKSPACE_ID, path: wsDir, title: 'T50 Workspace' }],
        };
      }
      return undefined;
    },
  };

  const subagents = createSubagentsHandler(ctx, {
    runner: async (job) => ({ sessionId: `sub-${job.id}` }),
  });
  const bgGuard = createPhytoryBgGuardHandler(ctx, {
    mountPrefix: '/thoughtdag',
    subagentCoordinator: subagents.coordinator,
  });
  const phytory = createPhytoryWorkHandler(ctx, { mountPrefix: '/thoughtdag', watcherDebounceMs: 40 });
  const chief = createPhytoryChiefHandler(ctx, {
    mountPrefix: '/thoughtdag',
    subagentCoordinator: subagents.coordinator,
  });
  const loops = createPhytoryLoopsHandler(ctx, {
    mountPrefix: '/thoughtdag',
    guard: bgGuard.guard,
  });
  const skillsHandler = createSkillsHandler(ctx, {
    defaultCwd: wsDir,
    skillRegistry: {
      async list() {
        return [
          { name: 'loop-me', description: '只读周期循环巡检', source: 'project-dsh', invocation: { modelInvocable: false, userInvocable: true } },
          { name: 'software-factory', description: '自动化工厂蓝图', source: 'project-dsh', invocation: { modelInvocable: false, userInvocable: true } },
        ];
      },
    },
  });

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Ticket #50 E2E</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    window.localStorage.setItem('phytory.canvas-workspace.v1:' + encodeURIComponent('${PROJECT_ID}'), '${WORKSPACE_ID}');
    window.__dshThoughtDagHost = {
      researchMaterials: {
        listWorkspaces: () => [{ workspaceId: '${WORKSPACE_ID}', title: 'T50 Workspace', path: ${JSON.stringify(wsDir)}, sessionIds: [] }],
      },
    };
  </script>
  <script type="module">
    import { mountWorkbench } from '/thoughtdag/workbench.mjs';
    mountWorkbench(document.getElementById('host'));
  </script>
</body>
</html>`;

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/' || url.pathname === '/thoughtdag') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (url.pathname === '/thoughtdag/workbench.mjs') {
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      res.end(bundleJs);
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory-bg-guard')) {
      return void bgGuard.handler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory-loops')) {
      return void loops.handler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory-chief')) {
      return void chief.handler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory')) {
      return void phytory.handler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/skills')) {
      return void skillsHandler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/subagents')) {
      return void subagents.handler(req, res);
    }
    if (url.pathname === '/api/workbench/canvases') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ enabled: false, revision: 0, values: {} }));
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/workbench/state/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ values: {}, updatedAt: new Date().toISOString() }));
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    bgGuard,
    loops,
    close: async () => {
      loops.dispose();
      bgGuard.dispose();
      bgGuard.guard.dispose();
      phytory.dispose?.();
      subagents.coordinator.dispose();
      await new Promise((r) => server.close(r));
    },
  };
}

async function waitForShadow(driver, fn, arg = undefined, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await driver.evaluate(
      ([fnStr, a]) => {
        const root = document.getElementById('host')?.shadowRoot;
        if (!root) return null;
        return new Function('root', 'arg', `return (${fnStr})(root, arg);`)(root, a);
      },
      [fn.toString(), arg],
    );
    if (val) return val;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for Shadow DOM condition: ${fn.toString()}`);
}

async function evalShadow(driver, fn, arg = undefined) {
  return driver.evaluate(
    ([fnStr, a]) => {
      const root = document.getElementById('host')?.shadowRoot;
      if (!root) return null;
      return new Function('root', 'arg', `return (${fnStr})(root, arg);`)(root, a);
    },
    [fn.toString(), arg],
  );
}

async function main() {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-t50-e2e-'));
  await initPhytoryWorkspace(wsDir);
  await writeFile(join(wsDir, 'source-immutable.py'), 'print("do not mutate")\n', 'utf8');

  const srv = await startServer(wsDir);
  const headers = { origin: srv.baseUrl, 'content-type': 'application/json' };

  let driver = null;
  try {
    // Pre-create one active schedule loop and reconcile 6 hours of missed downtime (single digest, 0 auto catch-up)
    const createSched = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/create`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspaceId: WORKSPACE_ID,
        slug: 'hourly-lit-digest',
        title: '每小时文献摘要巡检',
        trigger_type: 'schedule',
        interval_minutes: 60,
      }),
    });
    assert.equal(createSched.status, 201);
    const schedLoop = (await createSched.json()).loop;

    const actSched = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/${encodeURIComponent(schedLoop.id)}/activate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceId: WORKSPACE_ID, boundaryConfirmed: true }),
    });
    assert.equal(actSched.status, 200);

    const reconcile = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/reconcile-missed`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspaceId: WORKSPACE_ID,
        appClosedAtMs: Date.parse('2026-11-29T00:00:00.000Z'),
        nowMs: Date.parse('2026-11-29T06:30:00.000Z'),
      }),
    });
    assert.equal(reconcile.status, 200);
    const reconciled = await reconcile.json();
    assert.equal(reconciled.autoCatchUpTriggered, 0);
    assert.equal(reconciled.digests.length, 1);
    assert.equal(reconciled.digests[0].missedCount, 6);
    const missedLoopState = reconciled.loops.find((l) => l.id === schedLoop.id);

    // Launch real 1440x900 Chrome CDP driver
    driver = await openCanvasBrowserDriver({ width: 1440, height: 900 });
    await driver.goto(`${srv.baseUrl}/thoughtdag`);
    await seedCanvasIndexedDb(driver, buildSeededRecords(missedLoopState));
    await driver.goto(`${srv.baseUrl}/thoughtdag`);

    // 1. Verify topbar always-visible global emergency stop button & concurrency badge
    const topbarState = await waitForShadow(driver, (root) => {
      const stopBtn = root.querySelector('[data-bg-emergency-stop]');
      const badge = root.querySelector('[data-bg-concurrency-badge]');
      if (!stopBtn || !badge) return null;
      return { stopText: stopBtn.textContent.trim(), badgeText: badge.textContent.trim() };
    });
    assert.match(topbarState.stopText, /暂停全部后台循环\/工厂/);
    assert.match(topbarState.badgeText, /0\/2/);

    // 2. Verify missed-schedule single digest banner & click "合并补跑 1 次"
    const missedText = await waitForShadow(
      driver,
      (root, id) => root.querySelector(`[data-loop-missed-digest="${id}"]`)?.textContent?.trim() || null,
      schedLoop.id,
    );
    assert.match(missedText, /6 次/);
    await evalShadow(
      driver,
      (root, id) => { root.querySelector(`[data-loop-missed-run-once="${id}"]`).click(); },
      schedLoop.id,
    );
    await waitForShadow(
      driver,
      (root, id) => !root.querySelector(`[data-loop-missed-digest="${id}"]`)
        && Boolean(root.querySelector(`[data-loop-node="${id}"] [data-loop-brief-card]`)),
      schedLoop.id,
    );

    // 3. Click "新建对话" & submit write/batch `/loop-me` command -> blocked & guided to `/software-factory`
    await evalShadow(driver, (root) => {
      root.querySelector('[data-canvas-new-question]').click();
    });
    await waitForShadow(driver, (root) => Boolean(root.querySelector('[data-draft-queued] textarea')));
    await evalShadow(driver, (root) => {
      const ta = root.querySelector('[data-draft-queued] textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '/loop-me 自动修改源码并批量重跑 50 个样本');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    const promoToast = await waitForShadow(driver, (root) => {
      const text = root.querySelector('.wb-toasts')?.textContent || '';
      return text.includes('software-factory') ? text : null;
    });
    assert.match(promoToast, /software-factory/);

    // 4. Submit read-only `/loop-me` command -> persists `.phytory/artifacts/loops/<slug>.md` as `draft`
    await evalShadow(driver, (root) => {
      const ta = root.querySelector('[data-draft-queued] textarea');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '/loop-me wiki-health-watch');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    const newLoopId = await waitForShadow(driver, (root) => {
      const el = root.querySelector('[data-loop-slug="wiki-health-watch"]');
      return el ? el.getAttribute('data-loop-node') : null;
    });
    assert.equal(newLoopId, 'loop-wiki-health-watch');

    const newLoopStatusDraft = await evalShadow(
      driver,
      (root, id) => root.querySelector(`[data-loop-node="${id}"]`)?.getAttribute('data-loop-status'),
      newLoopId,
    );
    assert.equal(newLoopStatusDraft, 'draft');
    assert.equal(existsSync(join(wsDir, '.phytory/artifacts/loops/wiki-health-watch.md')), true);

    // 5. Save loop context profile -> `.phytory/wiki/loop-context.md` exists, root `NOTES.md` absent
    await evalShadow(
      driver,
      (root, id) => { root.querySelector(`[data-loop-context-toggle="${id}"]`).click(); },
      newLoopId,
    );
    await waitForShadow(
      driver,
      (root, id) => Boolean(root.querySelector(`[data-loop-context-editor="${id}"]`)),
      newLoopId,
    );
    await evalShadow(
      driver,
      (root, id) => {
        const input = root.querySelector(`[data-loop-context-editor="${id}"] [data-loop-context-env]`);
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'macOS + Python 3.13');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        root.querySelector(`[data-loop-context-editor="${id}"] [data-loop-context-save]`).click();
      },
      newLoopId,
    );
    await waitForShadow(
      driver,
      (root, id) => !root.querySelector(`[data-loop-context-editor="${id}"]`),
      newLoopId,
    );
    assert.equal(existsSync(join(wsDir, '.phytory/wiki/loop-context.md')), true);
    assert.equal(existsSync(join(wsDir, 'NOTES.md')), false);

    // 6. Click "启用触发" -> verify explicit <dialog> Boundary Confirmation -> accept -> active
    await evalShadow(
      driver,
      (root, id) => { root.querySelector(`[data-loop-activate="${id}"]`).click(); },
      newLoopId,
    );
    const confirmDialogText = await waitForShadow(driver, (root) => {
      const dlg = root.querySelector('dialog[data-confirm-dialog][open]');
      return dlg ? dlg.textContent : null;
    });
    assert.match(confirmDialogText, /边界确认/);
    assert.match(confirmDialogText, /只读/);
    assert.match(confirmDialogText, /≤ 2/);
    await evalShadow(driver, (root) => {
      root.querySelector('dialog[data-confirm-dialog][open] [data-confirm-accept]').click();
    });
    await waitForShadow(
      driver,
      (root, id) => root.querySelector(`[data-loop-node="${id}"]`)?.getAttribute('data-loop-status') === 'active',
      newLoopId,
    );

    // 7. Verify shared background concurrency <= 2 on live host guard
    const g1 = defer();
    const g2 = defer();
    const g3 = defer();
    let maxActive = 0;
    const j1 = srv.bgGuard.guard.scheduleRun({
      kind: 'periodic-loop',
      sourceId: 'e2e-slot-1',
      execute: async () => { maxActive = Math.max(maxActive, srv.bgGuard.guard.getState().activeCount); await g1.promise; return { ok: true }; },
    });
    const j2 = srv.bgGuard.guard.scheduleRun({
      kind: 'factory-run',
      sourceId: 'e2e-slot-2',
      execute: async () => { maxActive = Math.max(maxActive, srv.bgGuard.guard.getState().activeCount); await g2.promise; return { ok: true }; },
    });
    const j3 = srv.bgGuard.guard.scheduleRun({
      kind: 'periodic-loop',
      sourceId: 'e2e-slot-3',
      execute: async () => { maxActive = Math.max(maxActive, srv.bgGuard.guard.getState().activeCount); await g3.promise; return { ok: true }; },
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(srv.bgGuard.guard.getState().activeCount, 2);
    assert.equal(srv.bgGuard.guard.getState().queuedCount, 1);
    g1.resolve(); g2.resolve(); g3.resolve();
    await Promise.all([j1.completion, j2.completion, j3.completion]);
    assert.equal(maxActive, 2);

    // 8. Trigger 2 consecutive failures on newLoopId -> auto-pause on disk + bottom-left Top Layer alert Decision Brief
    await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/${encodeURIComponent(newLoopId)}/trigger`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceId: WORKSPACE_ID, simulateFailure: '上游只读探针超时 #1' }),
    });
    const fail2 = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/${encodeURIComponent(newLoopId)}/trigger`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceId: WORKSPACE_ID, simulateFailure: '上游只读探针超时 #2' }),
    });
    const fail2Json = await fail2.json();
    assert.equal(fail2Json.circuitBreakerTripped, true);
    assert.equal(fail2Json.loop.spec.status, 'paused');

    const alertRect = await waitForShadow(driver, (root) => {
      const card = root.querySelector('[data-bg-alert-kind="circuit-breaker"]');
      if (!card) return null;
      const r = card.getBoundingClientRect();
      return { left: Math.round(r.left), top: Math.round(r.top), bottom: Math.round(r.bottom), text: card.textContent.trim() };
    });
    assert.match(alertRect.text, /自动熔断/);
    assert.ok(alertRect.left < 100, `Expected bottom-left alert card, got left=${alertRect.left}`);
    assert.ok(alertRect.top > 400, `Expected alert card in lower viewport (not covering topbar), got top=${alertRect.top}`);

    // 9. Click always-visible topbar global emergency stop ("暂停全部后台循环/工厂")
    await evalShadow(driver, (root) => {
      root.querySelector('[data-bg-emergency-stop]').click();
    });
    await waitForShadow(driver, (root) => root.querySelector('[data-bg-guard-control]')?.getAttribute('data-bg-emergency-stopped') === 'true');

    // Remaining active schedule loop on disk MUST now be paused!
    const schedDisk = parseMarkdownFrontmatter(
      await readFile(join(wsDir, '.phytory/artifacts/loops/hourly-lit-digest.md'), 'utf8'),
    );
    assert.equal(schedDisk.frontmatter.status, 'paused');

    // 10. Domain-pack loop template instantiation: zero silent activation, lossless extensions.<packId>, user-only blocked
    const packInst = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/templates/instantiate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspaceId: WORKSPACE_ID,
        packId: 'bio-watch',
        template: {
          id: 'open-preprint-watch',
          title: '开放预印本巡检',
          trigger_type: 'event',
          event_source: 'materials-imported',
          extensions: { 'bio-watch': { topic: 'botany', topK: 5 } },
        },
      }),
    });
    assert.equal(packInst.status, 201);
    const packPayload = await packInst.json();
    assert.equal(packPayload.autoActivated, false);
    assert.equal(packPayload.loop.spec.status, 'draft');
    assert.deepEqual(packPayload.loop.spec.extensions['bio-watch'], { topic: 'botany', topK: 5 });

    const userOnlyPack = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-loops/templates/instantiate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspaceId: WORKSPACE_ID,
        packId: 'bio-watch',
        template: {
          id: 'illegal-paper-draft',
          title: '绕过门禁自动起草论文',
          target_skills: ['paper-draft'],
        },
      }),
    });
    assert.equal(userOnlyPack.status, 409);

    // Verify source file untouched throughout entire E2E
    assert.equal(await readFile(join(wsDir, 'source-immutable.py'), 'utf8'), 'print("do not mutate")\n');
    console.log('PASS verify_canvas_phytory_loops (1440x900 Chrome CDP E2E)');
  } finally {
    await driver?.close().catch(() => {});
    await srv.close();
    await rm(wsDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
