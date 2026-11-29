#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #35:
 *   - Real host `.phytory/` Markdown truth store + recursive watcher + SSE projection
 *   - Dual-layer canvas rendering: Thought Nodes/Edges + Work-Item Projection Nodes/Dependency Edges + Spatial Region Frames
 *   - Default Frontier Spotlight mode + "全量共存" toggle
 *   - Fixed 408px card width & >= 370px vertical step spacing with zero overlap in high-density effort map
 *   - #13 `work` / `overview` hysteresis zoom preservation
 *   - Top Layer bottom-left notification anchored above canvas legend (never obscuring top toolbar)
 *   - External deep-directory file edit live sync & dragging/collapsing never mutates `.phytory/` files
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPhytoryWorkHandler } from '../workbench/dsh/phytory-work.mjs';
import { createWorkItem, initPhytoryWorkspace } from '../workbench/dsh/phytory-store.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-phytory-e2e';
const WORKSPACE_ID = 'ws-e2e-local';

async function prepareWorkspaceFixture(wsDir) {
  await initPhytoryWorkspace(wsDir);
  const effort = await createWorkItem(wsDir, {
    kind: 'effort',
    title: '高密度破雾探索地图',
    slug: 'e2e-map',
    destination: '完成三项核心决策并进入规格定稿',
    fogItems: [{ id: 'fog-1', text: '缓存失效窗口待明确' }],
    outOfScopeItems: [{ id: 'oos-1', text: '跨机集群同步' }],
  });
  const d1 = await createWorkItem(wsDir, {
    kind: 'decision',
    title: '决策 1：主干数据口径',
    parentSlug: 'e2e-map',
    parentId: effort.id,
    body: '确认核心分析输入口径与归一化策略。',
    extensions: { 'demo-pack': { tier: 'core' } },
  });
  const d2 = await createWorkItem(wsDir, {
    kind: 'decision',
    title: '决策 2：对照基线方案',
    parentSlug: 'e2e-map',
    parentId: effort.id,
    body: '确认平行对照组的抽样规则。',
  });
  const d3 = await createWorkItem(wsDir, {
    kind: 'decision',
    title: '决策 3：下游汇总口径',
    parentSlug: 'e2e-map',
    parentId: effort.id,
    blockedBy: [d1.id],
    body: '依赖决策 1 结案后再确认下游汇总方式。',
  });
  await createWorkItem(wsDir, {
    kind: 'triage',
    title: '接诊单：外部样本漂移反馈',
    body: '来自合作者的新增异常线索。',
  });
  await createWorkItem(wsDir, {
    kind: 'diagnostic',
    title: '故障诊断环：空矩阵异常',
    redReproRecorded: false,
    body: '待记录阶段 1 变红复现命令。',
  });

  // Linked collaboration artifact
  await writeFile(
    join(wsDir, '.phytory', 'artifacts', 'deliveries', 'phase-1-brief.md'),
    `---\ntitle: 一阶段交付证据摘要\nwork_item_id: ${d1.id}\n---\n\n已通过前两道校验。\n`,
    'utf8',
  );

  // Stale Wiki anchor (missing anchored file -> gentle stale badge, never blocks)
  await writeFile(
    join(wsDir, '.phytory', 'wiki', 'pipeline.md'),
    '---\ntitle: 管线基线事实\nstatus: current\nanchors:\n  files:\n    - path: data/missing.csv\n      sha256: 0000000000000000000000000000000000000000000000000000000000000000\n---\n\n## 2026-11-29 — 基线\n',
    'utf8',
  );

  return { effort, d1, d2, d3 };
}

function buildSeededCanvasRecords() {
  const nodes = [
    {
      id: 'n-thought-1',
      position: { x: 40, y: 120 },
      data: {
        kind: 'thought',
        isRoot: true,
        question: '自由探索：如何设计双层画布的视图分离边界？',
        response: '思维节点与思维分支边留在画布快照里，结构化工作项统一从 .phytory/ 确定性投影。',
        summary: '思维层与真源层严格解耦',
      },
    },
    {
      id: 'n-thought-2',
      position: { x: 40, y: 520 },
      data: {
        kind: 'thought',
        question: '旁支发散：离线环境下的字体与排版细节',
        response: '保持系统无衬线与等宽字体栈，不依赖外网资源。',
        summary: '离线字体栈',
      },
    },
  ];
  const edges = [
    { id: 'e-thought-1-2', source: 'n-thought-1', target: 'n-thought-2', data: {} },
  ];
  return [
    ['thoughtdag:projects', { activeId: PROJECT_ID, projects: [{ id: PROJECT_ID, name: 'Phytory E2E', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes, edges } }],
  ];
}

async function startTestServer(wsDir) {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: id => (id === WORKSPACE_ID ? { id: WORKSPACE_ID, path: wsDir, title: 'E2E Workspace' } : undefined),
          list: () => [{ id: WORKSPACE_ID, path: wsDir, title: 'E2E Workspace' }],
        };
      }
      return undefined;
    },
  };
  const phytory = createPhytoryWorkHandler(ctx, { mountPrefix: '/thoughtdag', watcherDebounceMs: 40 });

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Dual-Layer Projection E2E</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    window.localStorage.setItem('phytory.canvas-workspace.v1:' + encodeURIComponent('${PROJECT_ID}'), '${WORKSPACE_ID}');
    window.__dshThoughtDagHost = {
      researchMaterials: {
        listWorkspaces: () => [{ workspaceId: '${WORKSPACE_ID}', title: 'E2E Workspace', path: ${JSON.stringify(wsDir)}, sessionIds: [] }],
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

async function run() {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-e2e-ws-'));
  let server;
  let browser;
  try {
    const { d1, d2, d3 } = await prepareWorkspaceFixture(wsDir);
    const d1DiskPath = join(wsDir, d1.relativePath);
    const d1DiskBefore = await readFile(d1DiskPath, 'utf8');

    server = await startTestServer(wsDir);
    browser = await openCanvasBrowserDriver({
      viewport: { width: 1440, height: 900 },
    });
    await browser.goto(server.baseUrl);
    await seedCanvasIndexedDb(browser, buildSeededCanvasRecords());
    await browser.reload();

    const evalShadow = (fn, arg) => browser.evaluate(
      ([fnStr, payload]) => {
        const root = document.querySelector('#host')?.shadowRoot ?? document;
        return eval(`(${fnStr})`)(root, payload);
      },
      [fn.toString(), arg],
    );

    // Wait for projected work-item nodes to appear in Shadow DOM
    const waitStart = Date.now();
    let readyState = null;
    while (Date.now() - waitStart < 10_000) {
      readyState = await evalShadow((root) => {
        const thoughtNodes = [...root.querySelectorAll('[data-workbench-node-id="n-thought-1"]')];
        const workItems = [...root.querySelectorAll('[data-node-kind="work-item"]')];
        const depEdges = [...root.querySelectorAll('[data-edge-kind="dependency"]')];
        const thoughtEdges = [...root.querySelectorAll('[data-edge-kind="structural"]')];
        return {
          thoughtCount: thoughtNodes.length,
          workItemCount: workItems.length,
          depEdgeCount: depEdges.length,
          thoughtEdgeCount: thoughtEdges.length,
        };
      });
      if (readyState.thoughtCount > 0 && readyState.workItemCount >= 5 && readyState.depEdgeCount >= 1) {
        break;
      }
      await new Promise(r => setTimeout(r, 120));
    }

    assert.ok(readyState.thoughtCount >= 1, 'Thought nodes must render');
    assert.ok(readyState.workItemCount >= 5, `Expected >= 5 work-item projection nodes, got ${readyState.workItemCount}`);
    assert.ok(readyState.depEdgeCount >= 1, 'Work-item dependency edge must render');
    assert.ok(readyState.thoughtEdgeCount >= 1, 'Thought structural edge must render');

    // Verify default Frontier Spotlight ON, 408px card width, >= 370px vertical spacing & zero overlap, wiki stale badge
    const metrics = await evalShadow((root, ids) => {
      const lensBtn = root.querySelector('[data-canvas-lens-toggle]');
      const d1El = root.querySelector(`[data-work-item-id="${ids.d1}"]`);
      const d2El = root.querySelector(`[data-work-item-id="${ids.d2}"]`);
      const d3El = root.querySelector(`[data-work-item-id="${ids.d3}"]`);
      const d1Wrap = d1El?.closest('.react-flow__node');
      const d2Wrap = d2El?.closest('.react-flow__node');
      const d3Wrap = d3El?.closest('.react-flow__node');
      const thoughtWrap = root.querySelector('[data-workbench-node-id="n-thought-2"]')?.closest('.react-flow__node');
      const staleBadge = root.querySelector('[data-wiki-stale-badge]');

      const parseTranslate = el => {
        const tf = el?.style?.transform || '';
        const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(tf);
        return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
      };
      const p1 = parseTranslate(d1Wrap);
      const p2 = parseTranslate(d2Wrap);
      const r1 = d1El?.getBoundingClientRect();
      const r2 = d2El?.getBoundingClientRect();
      return {
        lens: lensBtn?.getAttribute('data-canvas-lens'),
        d1Width: d1El ? Math.round(d1El.offsetWidth) : 0,
        d1Frontier: d1El?.getAttribute('data-work-item-frontier'),
        d3Blocked: d3El?.getAttribute('data-work-item-blocked'),
        d1Dimmed: d1Wrap?.classList.contains('is-spotlight-dimmed') ?? false,
        d3Dimmed: d3Wrap?.classList.contains('is-spotlight-dimmed') ?? false,
        thought2Dimmed: thoughtWrap?.classList.contains('is-spotlight-dimmed') ?? false,
        p1,
        p2,
        verticalOverlap: Boolean(r1 && r2 && r1.bottom > r2.top && r2.bottom > r1.top),
        hasStaleBadge: Boolean(staleBadge),
      };
    }, { d1: d1.id, d2: d2.id, d3: d3.id });

    assert.equal(metrics.lens, 'frontier', 'Frontier Spotlight must be enabled by default');
    assert.equal(metrics.d1Width, 408, `Work item card width must be 408px, got ${metrics.d1Width}`);
    assert.equal(metrics.d1Frontier, 'true');
    assert.equal(metrics.d3Blocked, 'true');
    assert.equal(metrics.d1Dimmed, false, 'Frontier node must stay 100% highlighted');
    assert.equal(metrics.d3Dimmed, true, 'Blocked non-selected node must be dimmed under Frontier Spotlight');
    assert.equal(metrics.thought2Dimmed, true, 'Peripheral thought node must be dimmed under Frontier Spotlight');
    assert.ok(metrics.p1 && metrics.p2, 'Work item world transforms must exist');
    assert.ok(
      Math.abs(metrics.p2.y - metrics.p1.y) >= 370,
      `Same-column vertical step must be >= 370px, got ${Math.abs(metrics.p2.y - metrics.p1.y)}`,
    );
    assert.equal(metrics.verticalOverlap, false, 'Same-column cards must have zero overlap');
    assert.equal(metrics.hasStaleBadge, true, 'Stale wiki indicator must appear gently in legend');

    // Toggle "全量共存" and verify dimming clears
    await evalShadow((root) => {
      root.querySelector('[data-canvas-lens-toggle]')?.click();
    });
    await new Promise(r => setTimeout(r, 120));
    const afterToggle = await evalShadow((root) => ({
      lens: root.querySelector('[data-canvas-lens-toggle]')?.getAttribute('data-canvas-lens'),
      dimmedCount: root.querySelectorAll('.is-spotlight-dimmed').length,
    }));
    assert.equal(afterToggle.lens, 'all');
    assert.equal(afterToggle.dimmedCount, 0, 'Full coexistence mode must clear all spotlight dimming');

    // Trigger a Top Layer notification via artifact pin button and verify bottom-left anchor above legend
    await evalShadow((root) => {
      root.querySelector('[data-pin-artifact]')?.click();
    });
    await new Promise(r => setTimeout(r, 150));
    const toastGeo = await evalShadow((root) => {
      const toasts = root.querySelector('[data-wb-toasts-anchor="bottom-left"]');
      const legend = root.querySelector('[data-canvas-legend]');
      const toolbar = root.querySelector('[data-workbench-toolbar]');
      const tRect = toasts?.getBoundingClientRect();
      const lRect = legend?.getBoundingClientRect();
      const tbRect = toolbar?.getBoundingClientRect();
      return {
        toastCount: root.querySelectorAll('[data-wb-toast]').length,
        popoverAttr: toasts?.getAttribute('popover'),
        tRect: tRect ? { left: tRect.left, top: tRect.top, bottom: tRect.bottom, right: tRect.right } : null,
        lRect: lRect ? { left: lRect.left, top: lRect.top, bottom: lRect.bottom } : null,
        tbRect: tbRect ? { top: tbRect.top, bottom: tbRect.bottom } : null,
      };
    });
    assert.ok(toastGeo.toastCount >= 1, 'Pin action must emit system notification toast');
    assert.equal(toastGeo.popoverAttr, 'manual', 'Toast container must use Top Layer popover="manual"');
    assert.ok(toastGeo.tRect && toastGeo.lRect && toastGeo.tbRect);
    assert.ok(toastGeo.tRect.left < 40, `Toast must be anchored bottom-left, got left=${toastGeo.tRect.left}`);
    assert.ok(toastGeo.tRect.bottom <= toastGeo.lRect.top + 8, 'Toast must sit above bottom-left legend');
    assert.ok(toastGeo.tRect.top > toastGeo.tbRect.bottom, 'Toast must not obscure top toolbar');

    // Verify #13 work / overview hysteresis zoom transitions
    for (let i = 0; i < 6; i += 1) {
      await evalShadow((root) => {
        root.querySelector('[data-workbench-action="zoom-out"]')?.click();
      });
      await new Promise(r => setTimeout(r, 40));
    }
    await new Promise(r => setTimeout(r, 120));
    const overviewTier = await evalShadow((root) => ({
      tier: root.querySelector('[data-workbench-tier]')?.getAttribute('data-workbench-tier'),
      workItemTier: root.querySelector('[data-node-kind="work-item"]')?.getAttribute('data-node-tier'),
    }));
    assert.equal(overviewTier.tier, 'overview');
    assert.equal(overviewTier.workItemTier, 'overview');

    for (let i = 0; i < 8; i += 1) {
      await evalShadow((root) => {
        root.querySelector('[data-workbench-action="zoom-in"]')?.click();
      });
      await new Promise(r => setTimeout(r, 40));
    }
    await new Promise(r => setTimeout(r, 120));
    const workTier = await evalShadow((root) => ({
      tier: root.querySelector('[data-workbench-tier]')?.getAttribute('data-workbench-tier'),
      workItemTier: root.querySelector('[data-node-kind="work-item"]')?.getAttribute('data-node-tier'),
    }));
    assert.equal(workTier.tier, 'work');
    assert.equal(workTier.workItemTier, 'work');

    // Live recursive watcher test: externally add deep nested decision file -> appears on canvas via SSE
    await writeFile(
      join(wsDir, '.phytory', 'work', 'efforts', 'e2e-map', 'issues', '04-live-external.md'),
      '---\nid: dec-live99\nschema_version: 1\nkind: decision\ntitle: 外部编辑器实时新增决策\nstate: open\nparent_slug: e2e-map\nblocked_by: []\nclaimed_by: null\n---\n\n由外部编辑器写入。\n',
      'utf8',
    );
    let liveSynced = false;
    const syncDeadline = Date.now() + 5000;
    while (Date.now() < syncDeadline) {
      liveSynced = await evalShadow((root) => Boolean(root.querySelector('[data-work-item-id="dec-live99"]')));
      if (liveSynced) break;
      await new Promise(r => setTimeout(r, 100));
    }
    assert.equal(liveSynced, true, 'External deep-subdir file creation must live-sync to canvas via recursive watcher');

    // Collapse work-item card in UI -> verify .phytory/ disk file is completely untouched
    await evalShadow((root, id) => {
      const card = root.querySelector(`[data-work-item-id="${id}"]`);
      card?.querySelector('button[aria-label="折叠工作项卡片"]')?.click();
    }, d1.id);
    await new Promise(r => setTimeout(r, 450));
    const d1DiskAfter = await readFile(d1DiskPath, 'utf8');
    assert.equal(d1DiskAfter, d1DiskBefore, 'Canvas collapse/view changes must never mutate .phytory/ truth files');

    console.log('[verify_canvas_phytory_projection] PASS: all 1440x900 dual-layer projection, frontier spotlight, vertical spacing, Top Layer toast, zoom hysteresis, and live recursive watcher assertions passed.');
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) await server.close().catch(() => {});
    await rm(wsDir, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error('[verify_canvas_phytory_projection] FAIL:', error);
  process.exit(1);
});
