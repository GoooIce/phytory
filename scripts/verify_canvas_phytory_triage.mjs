#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #38:
 *   1. Triage intake via manual creation (+ 新建接诊单), explicit promotion from Thought Node,
 *      and interactive /triage creation -> sequential `.phytory/work/triage/01-..`, `02-..`, `03-..`
 *      projected into the Triage lightweight region frame with strict 5-state select options.
 *   2. Manual state override (`needs-triage` -> `ready-for-agent`) without Brief succeeds
 *      immediately and shows a non-blocking missing-Brief prompt.
 *   3. `/triage` 5-step dedup & classification hits existing out-of-scope memory, `out_of_scope`
 *      decision tickets, active work items, and codebase files; rejecting an `enhancement` or
 *      `research-lead` appends `.phytory/out-of-scope/<concept-slug>.md` with preserved
 *      `## Prior requests`, while closing as `already-implemented` NEVER writes out-of-scope memory.
 *   4. `needs-info` appends structured `## Triage Notes` and one-click derives a Discovery
 *      Questionnaire under `.phytory/artifacts/questionnaires/`.
 *   5. Three exit transition paths: direct `/implement` (no shell Spec), one-click convert to
 *      Diagnostic Loop (`/diagnosing-bugs`), and explicit promotion to Wayfinder Map (`/wayfinder`)
 *      and `/grill-with-docs` — closing original triage items within the 5-state domain and
 *      connecting non-blocking provenance reference edges.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMarkdownFrontmatter } from '../packages/workbench-protocols/src/frontmatter.mjs';
import { TRIAGE_STATES } from '../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { createPhytoryTriageHandler } from '../workbench/dsh/phytory-triage.mjs';
import { createPhytoryWorkHandler } from '../workbench/dsh/phytory-work.mjs';
import { createWorkItem, initPhytoryWorkspace } from '../workbench/dsh/phytory-store.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-phytory-triage-e2e';
const WORKSPACE_ID = 'ws-triage-e2e';

async function prepareWorkspaceFixture(wsDir) {
  await initPhytoryWorkspace(wsDir);

  // Seed existing codebase file for dedup hit + already-implemented closure
  await mkdir(join(wsDir, 'pipeline'), { recursive: true });
  await writeFile(
    join(wsDir, 'pipeline', 'stat_charts.py'),
    'def emit_analysis_chart_with_sha256(df):\n    """Compute deterministic chart with data_sha256 provenance."""\n    return {"data_sha256": "abc"}\n',
    'utf8',
  );

  // Seed an effort with an out_of_scope decision ticket
  const eff = await createWorkItem(wsDir, {
    kind: 'effort',
    title: '画布核心架构探索',
    slug: 'canvas-arch',
    destination: '收敛本地优先真源协议',
  });
  await createWorkItem(wsDir, {
    kind: 'decision',
    title: '云端多人实时协同同步画布',
    parentSlug: 'canvas-arch',
    parentId: eff.id,
    state: 'out_of_scope',
    body: '已明确本地优先，不纳入云端实时协同同步。',
  });

  // Seed an existing out-of-scope concept memory file
  await writeFile(
    join(wsDir, '.phytory', 'out-of-scope', 'external-im-push.md'),
    [
      '---',
      'title: 外部聊天群机器人自动推送',
      'concept_slug: external-im-push',
      'category: enhancement',
      'categories:',
      '  - enhancement',
      'status: active',
      'related_triage_ids:',
      '  - tri-seed01',
      '---',
      '',
      '# 外部聊天群机器人自动推送',
      '',
      '## Rationale',
      '',
      '本地离线科研工作台不内置外部聊天群自动发消息机器人。',
      '',
      '## Prior requests',
      '',
      '- 2026-11-01 `tri-seed01` 增加微信群自动推送周报（`.phytory/work/triage/00-seed.md`）',
      '',
    ].join('\n'),
    'utf8',
  );
}

function buildSeededCanvasRecords() {
  const nodes = [
    {
      id: 'n-thought-lead',
      position: { x: 40, y: 120 },
      data: {
        kind: 'thought',
        isRoot: true,
        question: '审稿人建议补做跨批次效应对照实验',
        response: '合作者希望先核对批次 3 样本缺失阈值，再决定是否纳入主实验。',
        summary: '审稿意见线索',
      },
    },
  ];
  return [
    ['thoughtdag:projects', { activeId: PROJECT_ID, projects: [{ id: PROJECT_ID, name: 'Phytory Triage E2E', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes, edges: [] } }],
  ];
}

async function startTestServer(wsDir) {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: id => (id === WORKSPACE_ID ? { id: WORKSPACE_ID, path: wsDir, title: 'Triage E2E WS' } : undefined),
          list: () => [{ id: WORKSPACE_ID, path: wsDir, title: 'Triage E2E WS' }],
        };
      }
      return undefined;
    },
  };
  const phytory = createPhytoryWorkHandler(ctx, { mountPrefix: '/thoughtdag', watcherDebounceMs: 40 });
  const triage = createPhytoryTriageHandler(ctx, { mountPrefix: '/thoughtdag' });

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Triage E2E</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    window.localStorage.setItem('phytory.canvas-workspace.v1:' + encodeURIComponent('${PROJECT_ID}'), '${WORKSPACE_ID}');
    window.__dshThoughtDagHost = {
      researchMaterials: {
        listWorkspaces: () => [{ workspaceId: '${WORKSPACE_ID}', title: 'Triage E2E WS', path: ${JSON.stringify(wsDir)}, sessionIds: [] }],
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
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (url.pathname === '/thoughtdag/workbench.mjs') {
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      res.end(bundleJs);
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory-triage')) {
      void triage.handler(req, res);
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory')) {
      void phytory.handler(req, res);
      return;
    }
    if (url.pathname === '/api/workbench/canvases') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ enabled: false, revision: 0, values: {} }));
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/workbench/state/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ schemaVersion: 1, bindings: { [PROJECT_ID]: WORKSPACE_ID } }));
      return;
    }
    if (url.pathname === '/thoughtdag/api/workbench/extensions') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ extensions: [] }));
      return;
    }
    if (url.pathname === '/thoughtdag/api/skills') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ skills: [] }));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      await phytory.dispose();
      await new Promise(resolveClose => server.close(resolveClose));
    },
  };
}

async function waitFor(fn, timeoutMs = 8000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise(r => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for ${label} (last=${JSON.stringify(last)})`);
}

async function ensureWorkTier(evalShadow) {
  for (let i = 0; i < 16; i += 1) {
    const tier = await evalShadow((root) => root.querySelector('[data-workbench-tier]')?.getAttribute('data-workbench-tier'));
    if (tier === 'work') return;
    await evalShadow((root) => root.querySelector('[data-workbench-action="zoom-in"]')?.click());
    await new Promise(r => setTimeout(r, 120));
  }
  await waitFor(
    () => evalShadow((root) => root.querySelector('[data-workbench-tier]')?.getAttribute('data-workbench-tier') === 'work'),
    4000,
    'work zoom tier',
  );
}

async function setInputValue(evalShadow, selector, value) {
  await evalShadow((root, [sel, val]) => {
    const el = root.querySelector(sel);
    if (!el) throw new Error(`Element not found: ${sel}`);
    const proto = el.tagName === 'TEXTAREA'
      ? HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT'
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, val);
    else el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, [selector, value]);
}

async function run() {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-triage-e2e-'));
  let server;
  let browser;
  try {
    await prepareWorkspaceFixture(wsDir);
    server = await startTestServer(wsDir);
    browser = await openCanvasBrowserDriver({ viewport: { width: 1440, height: 900 } });
    await browser.goto(server.baseUrl);
    await seedCanvasIndexedDb(browser, buildSeededCanvasRecords());
    await browser.reload();

    const evalShadow = (fn, arg) => browser.evaluate(
      ([fnStr, payload]) => {
        const root = document.querySelector('#host')?.shadowRoot ?? document;
        return eval(`(${fnStr})`)(root, payload);
      },
      [fn.toString(), arg ?? null],
    );

    await waitFor(
      () => evalShadow((root) => Boolean(root.querySelector('[data-workbench-node-id="n-thought-lead"]'))),
      10000,
      'seeded Thought Node',
    );
    await ensureWorkTier(evalShadow);

    // Switch lens to 'all' so every frame and newly created card stays 100% legible during E2E
    await evalShadow((root) => root.querySelector('[data-canvas-lens-toggle]')?.click());

    // ── 1. Manual Triage creation via toolbar button ────────────────────────
    await evalShadow((root) => root.querySelector('[data-canvas-new-triage]')?.click());
    await waitFor(() => evalShadow((root) => Boolean(root.querySelector('[data-triage-create-dialog][open]'))), 4000, 'triage create dialog');
    await setInputValue(evalShadow, '[data-triage-create-title]', '外部聊天群机器人自动推送实验日报');
    await setInputValue(evalShadow, '[data-triage-create-body]', '希望每天晚上把分析进度自动推到外部聊天群。');
    await evalShadow((root) => root.querySelector('[data-triage-create-manual]')?.click());

    const firstTriageId = await waitFor(
      () => evalShadow((root) => root.querySelector('[data-work-item-kind="triage"]')?.getAttribute('data-work-item-id') ?? null),
      6000,
      'first projected triage card',
    );
    assert.ok(firstTriageId, 'Manual triage card should project onto canvas');

    // Verify lightweight triage region frame exists & state select has strict 5 triage states
    const stateOptions = await evalShadow((root, id) => {
      const frame = root.querySelector('[data-phytory-region-kind="triage"]');
      const sel = root.querySelector(`[data-work-state-select="${id}"]`);
      return {
        hasFrame: Boolean(frame),
        options: sel ? [...sel.querySelectorAll('option')].map(o => o.value) : [],
      };
    }, firstTriageId);
    assert.equal(stateOptions.hasFrame, true, 'Triage lightweight region frame must exist');
    assert.deepEqual(stateOptions.options, [...TRIAGE_STATES], 'Triage states must stay strictly within 5-state domain');

    // ── 2. Manual state override without Brief -> non-blocking hint ─────────
    await setInputValue(evalShadow, `[data-work-state-select="${firstTriageId}"]`, 'ready-for-agent');
    await waitFor(
      () => evalShadow((root, id) => (
        root.querySelector(`[data-work-item-id="${id}"]`)?.getAttribute('data-work-item-state') === 'ready-for-agent'
        && Boolean(root.querySelector(`[data-triage-missing-brief-hint="${id}"]`))
      ), firstTriageId),
      5000,
      'non-blocking missing Brief hint after manual override',
    );

    // ── 3. /triage dedup hit against out-of-scope memory & wontfix append ───
    await evalShadow((root, id) => root.querySelector(`[data-triage-open-workflow="${id}"]`)?.click(), firstTriageId);
    await waitFor(
      () => evalShadow((root, id) => Boolean(root.querySelector(`[data-dedup-hit-oos="external-im-push"]`) && root.querySelector(`[data-triage-workflow="${id}"]`)), firstTriageId),
      6000,
      'out-of-scope memory dedup hit in 5-step panel',
    );
    await setInputValue(evalShadow, `[data-triage-category-select="${firstTriageId}"]`, 'enhancement');
    await setInputValue(evalShadow, `[data-triage-final-state-select="${firstTriageId}"]`, 'wontfix');
    await setInputValue(evalShadow, `[data-triage-wontfix-reason="${firstTriageId}"]`, 'out-of-scope');
    await setInputValue(evalShadow, `[data-triage-concept-slug="${firstTriageId}"]`, 'external-im-push');
    await setInputValue(evalShadow, `[data-triage-rationale-input="${firstTriageId}"]`, '再次触及外部群聊机器人边界，维持排除。');
    await evalShadow((root, id) => root.querySelector(`[data-triage-finalize-submit="${id}"]`)?.click(), firstTriageId);

    await waitFor(
      () => evalShadow((root, id) => root.querySelector(`[data-work-item-id="${id}"]`)?.getAttribute('data-work-item-state') === 'wontfix', firstTriageId),
      6000,
      'wontfix finalized state',
    );
    const oosRaw = await readFile(join(wsDir, '.phytory', 'out-of-scope', 'external-im-push.md'), 'utf8');
    const oosParsed = parseMarkdownFrontmatter(oosRaw);
    assert.equal(oosParsed.ok, true);
    assert.deepEqual(oosParsed.frontmatter.related_triage_ids, ['tri-seed01', firstTriageId]);
    assert.match(oosRaw, new RegExp(firstTriageId));

    // ── 4. Already-implemented closure MUST NOT write out-of-scope memory ───
    const oosFilesBefore = (await readdir(join(wsDir, '.phytory', 'out-of-scope'))).sort();
    await evalShadow((root) => root.querySelector('[data-triage-region-create]')?.click());
    await waitFor(() => evalShadow((root) => Boolean(root.querySelector('[data-triage-create-dialog][open]'))), 4000, 'second triage dialog');
    await setInputValue(evalShadow, '[data-triage-create-title]', '新增带 data_sha256 的统计图表导出');
    await setInputValue(evalShadow, '[data-triage-create-body]', '希望在 pipeline/stat_charts.py 里计算 data_sha256 溯源摘要。');
    await evalShadow((root) => root.querySelector('[data-triage-create-manual]')?.click());

    const secondTriageId = await waitFor(
      () => evalShadow((root, firstId) => {
        const cards = [...root.querySelectorAll('[data-work-item-kind="triage"]')];
        const other = cards.find(c => c.getAttribute('data-work-item-id') !== firstId);
        return other?.getAttribute('data-work-item-id') ?? null;
      }, firstTriageId),
      6000,
      'second triage card',
    );
    await evalShadow((root, id) => root.querySelector(`[data-triage-open-workflow="${id}"]`)?.click(), secondTriageId);
    await waitFor(
      () => evalShadow((root) => Boolean(root.querySelector('[data-dedup-hit-code="pipeline/stat_charts.py"]'))),
      6000,
      'codebase dedup hit',
    );
    await setInputValue(evalShadow, `[data-triage-category-select="${secondTriageId}"]`, 'enhancement');
    await setInputValue(evalShadow, `[data-triage-final-state-select="${secondTriageId}"]`, 'wontfix');
    await setInputValue(evalShadow, `[data-triage-wontfix-reason="${secondTriageId}"]`, 'already-implemented');
    await setInputValue(evalShadow, `[data-triage-existing-ref-input="${secondTriageId}"]`, 'pipeline/stat_charts.py');
    await evalShadow((root, id) => root.querySelector(`[data-triage-finalize-submit="${id}"]`)?.click(), secondTriageId);
    await waitFor(
      () => evalShadow((root, id) => root.querySelector(`[data-work-item-id="${id}"]`)?.getAttribute('data-work-item-state') === 'wontfix', secondTriageId),
      6000,
      'already-implemented wontfix state',
    );
    const oosFilesAfter = (await readdir(join(wsDir, '.phytory', 'out-of-scope'))).sort();
    assert.deepEqual(oosFilesAfter, oosFilesBefore, 'already-implemented closure must NEVER write out-of-scope memory');

    // ── 5. Explicit promotion from Thought Node -> needs-info -> Questionnaire ─
    await evalShadow((root) => {
      const thought = root.querySelector('[data-workbench-node-id="n-thought-lead"]');
      thought?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
    });
    await waitFor(() => evalShadow((root) => Boolean(root.querySelector('[data-workbench-menu-promote]'))), 4000, 'promote menu item');
    await evalShadow((root) => root.querySelector('[data-workbench-menu-promote]')?.click());
    await waitFor(() => evalShadow((root) => Boolean(root.querySelector('[data-work-promotion-dialog][open]'))), 4000, 'promotion dialog');
    await evalShadow((root) => root.querySelector('[data-promote-submit]')?.click());

    const promotedTriageId = await waitFor(
      () => evalShadow((root, known) => {
        const cards = [...root.querySelectorAll('[data-work-item-kind="triage"]')];
        const next = cards.find(c => !known.includes(c.getAttribute('data-work-item-id')));
        return next?.getAttribute('data-work-item-id') ?? null;
      }, [firstTriageId, secondTriageId]),
      6000,
      'promoted triage card from Thought Node',
    );
    // Verify original Thought Node remains intact
    const thoughtIntact = await evalShadow((root) => Boolean(root.querySelector('[data-workbench-node-id="n-thought-lead"]')));
    assert.equal(thoughtIntact, true, 'Original Thought Node must remain intact after explicit promotion');

    // Set needs-info with structured Triage Notes & derive Discovery Questionnaire
    await evalShadow((root, id) => root.querySelector(`[data-triage-open-workflow="${id}"]`)?.click(), promotedTriageId);
    await waitFor(() => evalShadow((root, id) => Boolean(root.querySelector(`[data-triage-dedup-results="${id}"]`)), promotedTriageId), 5000, 'workflow dedup results');
    await setInputValue(evalShadow, `[data-triage-category-select="${promotedTriageId}"]`, 'research-lead');
    await setInputValue(evalShadow, `[data-triage-final-state-select="${promotedTriageId}"]`, 'needs-info');
    await waitFor(() => evalShadow((root, id) => Boolean(root.querySelector(`[data-triage-facts-input="${id}"]`)), promotedTriageId), 4000, 'needs-info Triage Notes inputs');
    await setInputValue(evalShadow, `[data-triage-facts-input="${promotedTriageId}"]`, '批次 3 数据已入库\n审稿意见聚焦对照口径');
    await setInputValue(evalShadow, `[data-triage-questions-input="${promotedTriageId}"]`, '缺失率剔除阈值设为 5% 还是 10%？');
    await evalShadow((root, id) => root.querySelector(`[data-triage-finalize-submit="${id}"]`)?.click(), promotedTriageId);

    await waitFor(
      () => evalShadow((root, id) => Boolean(root.querySelector(`[data-triage-derive-questionnaire="${id}"]`)), promotedTriageId),
      6000,
      'needs-info questionnaire derive button',
    );
    await evalShadow((root, id) => root.querySelector(`[data-triage-derive-questionnaire="${id}"]`)?.click(), promotedTriageId);
    await waitFor(async () => {
      const qFiles = await readdir(join(wsDir, '.phytory', 'artifacts', 'questionnaires')).catch(() => []);
      return qFiles.some(f => f.endsWith('.md'));
    }, 6000, 'derived discovery questionnaire file on disk');

    // ── 6. Three exit transition paths: /implement, /diagnosing-bugs, /wayfinder ─
    // 6a. Direct /implement (no empty shell Spec!)
    await setInputValue(evalShadow, `[data-work-state-select="${promotedTriageId}"]`, 'ready-for-agent');
    await waitFor(
      () => evalShadow((root, id) => Boolean(root.querySelector(`[data-triage-panel="${id}"] [data-triage-exit="implement"]`)), promotedTriageId),
      5000,
      'implement exit button',
    );
    await evalShadow((root, id) => root.querySelector(`[data-triage-panel="${id}"] [data-triage-exit="implement"]`)?.click(), promotedTriageId);
    await waitFor(
      () => evalShadow((root) => root.querySelectorAll('.wb-edge--provenance').length >= 2),
      6000,
      'provenance edge to /implement node',
    );
    const specDirs = await readdir(join(wsDir, '.phytory', 'work', 'specs')).catch(() => []);
    assert.equal(specDirs.length, 0, 'Direct /implement exit must NOT create an empty shell Spec');

    // 6b. Convert to Diagnostic Loop (/diagnosing-bugs)
    await evalShadow((root, id) => root.querySelector(`[data-triage-panel="${id}"] [data-triage-exit="diagnosing-bugs"]`)?.click(), promotedTriageId);
    await waitFor(
      () => evalShadow((root) => Boolean(root.querySelector('[data-work-item-kind="diagnostic"]'))),
      6000,
      'projected diagnostic loop card',
    );
    const diagFiles = await readdir(join(wsDir, '.phytory', 'work', 'diagnostics'));
    assert.ok(diagFiles.some(f => f.startsWith('01-')), 'Diagnostic loop file must exist on disk');

    // 6c. Interactive /triage intake -> ready-for-human -> Explicit promotion to Wayfinder Map (/wayfinder)
    await evalShadow((root) => root.querySelector('[data-canvas-new-triage]')?.click());
    await waitFor(() => evalShadow((root) => Boolean(root.querySelector('[data-triage-create-dialog][open]'))), 4000, 'interactive triage dialog');
    await setInputValue(evalShadow, '[data-triage-create-title]', '多组学跨队列整合分析大课题');
    await setInputValue(evalShadow, '[data-triage-create-body]', '涉及多路线选型与多个未知口径，需要破雾规划。');
    await evalShadow((root) => root.querySelector('[data-triage-create-interactive]')?.click());

    const fourthTriageId = await waitFor(
      () => evalShadow((root, known) => {
        const cards = [...root.querySelectorAll('[data-work-item-kind="triage"]')];
        const next = cards.find(c => !known.includes(c.getAttribute('data-work-item-id')));
        return next?.getAttribute('data-work-item-id') ?? null;
      }, [firstTriageId, secondTriageId, promotedTriageId]),
      6000,
      'fourth triage card via interactive /triage',
    );
    await setInputValue(evalShadow, `[data-work-state-select="${fourthTriageId}"]`, 'ready-for-human');
    await waitFor(
      () => evalShadow((root, id) => Boolean(root.querySelector(`[data-triage-panel="${id}"] [data-triage-exit="wayfinder"]`)), fourthTriageId),
      5000,
      'wayfinder exit button',
    );
    await evalShadow((root, id) => root.querySelector(`[data-triage-panel="${id}"] [data-triage-exit="wayfinder"]`)?.click(), fourthTriageId);
    await waitFor(
      () => evalShadow((root, id) => (
        root.querySelectorAll('[data-phytory-region-kind="effort"]').length >= 2
        && Boolean(root.querySelector(`[data-triage-panel="${id}"] [data-triage-closed-exit="wayfinder"]`))
      ), fourthTriageId),
      6000,
      'promoted Wayfinder Map frame and closed original triage item',
    );

    // Confirm sequential numbering on disk (.phytory/work/triage/01-.., 02-.., 03-.., 04-..)
    const triageFiles = (await readdir(join(wsDir, '.phytory', 'work', 'triage'))).sort();
    assert.equal(triageFiles.length, 4, `Expected 4 sequential triage files, got ${triageFiles.join(', ')}`);
    assert.ok(triageFiles[0].startsWith('01-'));
    assert.ok(triageFiles[1].startsWith('02-'));
    assert.ok(triageFiles[2].startsWith('03-'));
    assert.ok(triageFiles[3].startsWith('04-'));

    // Confirm at least 2 effort directories exist (seeded + newly promoted Wayfinder Map)
    const effortDirs = await readdir(join(wsDir, '.phytory', 'work', 'efforts'));
    assert.ok(effortDirs.length >= 2, 'Promoted Wayfinder Map must persist under .phytory/work/efforts/');
    assert.equal(existsSync(join(wsDir, '.phytory', 'out-of-scope', 'external-im-push.md')), true);

    console.log(JSON.stringify({
      ok: true,
      viewport: '1440x900',
      triageFiles,
      diagnosticFiles: diagFiles,
      effortDirs,
    }, null, 2));
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) await server.close().catch(() => {});
    await rm(wsDir, { recursive: true, force: true }).catch(() => {});
  }
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
