#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #36:
 *   1. Bidirectional writeback: dependency edge add/delete, cycle rejection, state/claim/inline edit writeback,
 *      legal frame drag-in reparenting & cross-type frame drop rejection
 *   2. Non-destructive repeatable explicit promotion (Thought Node -> triage, decision, context-pointer)
 *      with non-blocking provenance edges
 *   3. 3-tier delete boundary confirmation (default close/cancel keeping .md, hide view only,
 *      double-confirmed physical delete showing affected dependency edges)
 *   4. `etag` conflict pending state UI (view diff, overwrite with local, adopt disk latest)
 *   5. YAML corruption read-only fallback card with error line + external editor open route
 *      while sibling healthy cards stay fully interactive
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPhytoryWorkHandler } from '../workbench/dsh/phytory-work.mjs';
import { createWorkItem, initPhytoryWorkspace } from '../workbench/dsh/phytory-store.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-phytory-writeback-e2e';
const WORKSPACE_ID = 'ws-wb-e2e';

async function prepareWorkspaceFixture(wsDir) {
  await initPhytoryWorkspace(wsDir);
  const effA = await createWorkItem(wsDir, {
    kind: 'effort',
    title: '探索地图 A',
    slug: 'map-alpha',
    destination: '收口核心协议',
  });
  const effB = await createWorkItem(wsDir, {
    kind: 'effort',
    title: '探索地图 B',
    slug: 'map-beta',
    destination: '独立子课题',
  });
  const spec1 = await createWorkItem(wsDir, {
    kind: 'spec',
    title: '执行规格 1',
    slug: 'spec-one',
    state: 'locked',
  });
  const d1 = await createWorkItem(wsDir, {
    kind: 'decision',
    title: '决策 1：主干口径',
    parentSlug: 'map-alpha',
    parentId: effA.id,
    body: '第一条决策初始正文。',
  });
  const d2 = await createWorkItem(wsDir, {
    kind: 'decision',
    title: '决策 2：对照实验',
    parentSlug: 'map-alpha',
    parentId: effA.id,
    body: '第二条决策初始正文。',
  });
  const d3 = await createWorkItem(wsDir, {
    kind: 'decision',
    title: '决策 3：汇总方案',
    parentSlug: 'map-alpha',
    parentId: effA.id,
    blockedBy: [d1.id],
    body: '依赖决策 1 的下游正文。',
  });
  return { effA, effB, spec1, d1, d2, d3 };
}

function buildSeededCanvasRecords() {
  const nodes = [
    {
      id: 'n-thought-1',
      position: { x: 40, y: 120 },
      data: {
        kind: 'thought',
        isRoot: true,
        question: '自由探索：异常样本归因与多路线验证',
        response: '可以先建接诊单跟踪线索，同时派生一条独立决策票评估归一化口径。',
        summary: '自由发散讨论',
      },
    },
  ];
  return [
    ['thoughtdag:projects', { activeId: PROJECT_ID, projects: [{ id: PROJECT_ID, name: 'Phytory Writeback E2E', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes, edges: [] } }],
  ];
}

async function startTestServer(wsDir) {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const openedFiles = [];
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: id => (id === WORKSPACE_ID ? { id: WORKSPACE_ID, path: wsDir, title: 'Writeback E2E WS' } : undefined),
          list: () => [{ id: WORKSPACE_ID, path: wsDir, title: 'Writeback E2E WS' }],
        };
      }
      return undefined;
    },
  };
  const phytory = createPhytoryWorkHandler(ctx, {
    mountPrefix: '/thoughtdag',
    watcherDebounceMs: 40,
    openFile: async (info) => {
      openedFiles.push(info);
      return { opened: true };
    },
  });

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Bidirectional Writeback E2E</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    window.localStorage.setItem('phytory.canvas-workspace.v1:' + encodeURIComponent('${PROJECT_ID}'), '${WORKSPACE_ID}');
    window.__dshThoughtDagHost = {
      researchMaterials: {
        listWorkspaces: () => [{ workspaceId: '${WORKSPACE_ID}', title: 'Writeback E2E WS', path: ${JSON.stringify(wsDir)}, sessionIds: [] }],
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
    openedFiles,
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

async function dragBetween(browser, from, to, steps = 12) {
  await browser.mouseDrag(from.x, from.y, to.x, to.y, steps);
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

async function run() {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-wb-e2e-'));
  let server;
  let browser;
  try {
    const { d1, d2, d3 } = await prepareWorkspaceFixture(wsDir);
    const d1Path = join(wsDir, d1.relativePath);
    const d2Path = join(wsDir, d2.relativePath);
    const d3Path = join(wsDir, d3.relativePath);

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
      [fn.toString(), arg],
    );

    // Wait for canvas projection ready
    await waitFor(
      () => evalShadow(
        (root, ids) => Boolean(
          root.querySelector('[data-workbench-node-id="n-thought-1"]')
          && root.querySelector(`[data-work-item-id="${ids.d1}"]`)
          && root.querySelector(`[data-work-item-id="${ids.d2}"]`)
          && root.querySelector(`[data-work-item-id="${ids.d3}"]`),
        ),
        { d1: d1.id, d2: d2.id, d3: d3.id },
      ),
      10_000,
      'initial work-item projection',
    );

    // Switch to full coexistence lens & fit canvas so all nodes/handles are cleanly inside 1440x900 viewport
    await evalShadow((root) => {
      root.querySelector('[data-canvas-lens-toggle]')?.click();
      root.querySelector('[data-workbench-action="fit"]')?.click();
    });
    await new Promise(r => setTimeout(r, 250));

    // ------------------------------------------------------------------
    // 1. Dependency Edge Add, Cycle Rejection, and Delete Writeback
    // ------------------------------------------------------------------
    const d2OutD3In = await evalShadow((root, ids) => {
      const src = root.querySelector(`[data-work-item-id="${ids.d2}"] [data-handleid="out"]`);
      const dst = root.querySelector(`[data-work-item-id="${ids.d3}"] [data-handleid="in"]`);
      const r1 = src?.getBoundingClientRect();
      const r2 = dst?.getBoundingClientRect();
      return r1 && r2
        ? {
            from: { x: r1.left + r1.width / 2, y: r1.top + r1.height / 2 },
            to: { x: r2.left + r2.width / 2, y: r2.top + r2.height / 2 },
          }
        : null;
    }, { d2: d2.id, d3: d3.id });
    assert.ok(d2OutD3In, 'd2 out handle and d3 in handle must be visible');

    // Draw dependency edge d2 -> d3
    await dragBetween(browser, d2OutD3In.from, d2OutD3In.to);
    await waitFor(
      async () => {
        const text = await readFile(d3Path, 'utf8');
        return text.includes(d2.id);
      },
      5000,
      'd2 -> d3 dependency writeback to disk',
    );
    const depEdgeCountAfterAdd = await evalShadow(
      (root) => root.querySelectorAll('[data-edge-kind="dependency"]').length,
    );
    assert.ok(depEdgeCountAfterAdd >= 2, `Expected >= 2 dependency edges after adding d2->d3, got ${depEdgeCountAfterAdd}`);

    // Attempt cycle edge d3 -> d1 -> must be rejected with error toast and d1 disk untouched
    const d1BeforeCycle = await readFile(d1Path, 'utf8');
    const d3OutD1In = await evalShadow((root, ids) => {
      const src = root.querySelector(`[data-work-item-id="${ids.d3}"] [data-handleid="out"]`);
      const dst = root.querySelector(`[data-work-item-id="${ids.d1}"] [data-handleid="in"]`);
      const r1 = src?.getBoundingClientRect();
      const r2 = dst?.getBoundingClientRect();
      return r1 && r2
        ? {
            from: { x: r1.left + r1.width / 2, y: r1.top + r1.height / 2 },
            to: { x: r2.left + r2.width / 2, y: r2.top + r2.height / 2 },
          }
        : null;
    }, { d1: d1.id, d3: d3.id });
    assert.ok(d3OutD1In);
    await dragBetween(browser, d3OutD1In.from, d3OutD1In.to);
    await waitFor(
      () => evalShadow((root) => [...root.querySelectorAll('[data-wb-toast="error"]')].some((el) => /循环/.test(el.textContent ?? ''))),
      4000,
      'cycle rejection toast',
    );
    assert.equal(await readFile(d1Path, 'utf8'), d1BeforeCycle, 'Cycle attempt must never mutate disk file');

    // Delete dependency edge d2 -> d3 by clicking its SVG edge and pressing Delete
    await evalShadow((root, edgeId) => {
      const g = root.querySelector(`[data-workbench-edge-id="${edgeId}"]`);
      const path = g?.querySelector('path.react-flow__edge-interaction') ?? g?.querySelector('path');
      path?.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    }, `work-dep:${d2.id}->${d3.id}`);
    await new Promise(r => setTimeout(r, 120));
    await browser.pressDelete();
    await waitFor(
      async () => {
        const text = await readFile(d3Path, 'utf8');
        return !text.includes(d2.id);
      },
      5000,
      'd2 -> d3 dependency removal writeback to disk',
    );

    // Zoom to work tier for inline state/claim/title/body editing controls
    await ensureWorkTier(evalShadow);

    // ------------------------------------------------------------------
    // 2. State Switch, Claim/Unclaim, and Inline Title/Body Edit Writeback
    // ------------------------------------------------------------------
    // Switch d1 state to resolved -> unblocks d3 automatically
    await evalShadow((root, id) => {
      const select = root.querySelector(`[data-work-state-select="${id}"]`);
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
      setter?.call(select, 'resolved');
      select?.dispatchEvent(new Event('change', { bubbles: true }));
    }, d1.id);
    await waitFor(
      async () => {
        const text = await readFile(d1Path, 'utf8');
        const d3Blocked = await evalShadow((root, id) => root.querySelector(`[data-work-item-id="${id}"]`)?.getAttribute('data-work-item-blocked'), d3.id);
        return text.includes('state: resolved') && d3Blocked === 'false';
      },
      5000,
      'd1 state resolved writeback & d3 unblocked',
    );

    // Claim & unclaim d2
    await evalShadow((root, id) => {
      root.querySelector(`[data-work-claim-btn="${id}"]`)?.click();
    }, d2.id);
    await waitFor(
      async () => (await readFile(d2Path, 'utf8')).includes('claimed_by: local-user'),
      5000,
      'd2 claim writeback',
    );
    await evalShadow((root, id) => {
      root.querySelector(`[data-work-claim-btn="${id}"]`)?.click();
    }, d2.id);
    await waitFor(
      async () => (await readFile(d2Path, 'utf8')).includes('claimed_by: null'),
      5000,
      'd2 unclaim writeback',
    );

    // Inline edit title & body of d2
    await evalShadow((root, id) => {
      root.querySelector(`[data-work-edit-btn="${id}"]`)?.click();
    }, d2.id);
    await waitFor(() => evalShadow((root, id) => Boolean(root.querySelector(`[data-work-editor="${id}"]`)), d2.id), 3000, 'd2 inline editor');
    await evalShadow((root) => {
      const titleEl = root.querySelector('[data-work-edit-title]');
      const bodyEl = root.querySelector('[data-work-edit-body]');
      const inputSet = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      const taSet = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      inputSet?.call(titleEl, '决策 2：内联更新后的标题');
      titleEl?.dispatchEvent(new Event('input', { bubbles: true }));
      taSet?.call(bodyEl, '通过画布内联编辑原子写回的正文。');
      bodyEl?.dispatchEvent(new Event('input', { bubbles: true }));
      root.querySelector('[data-work-edit-save]')?.click();
    });
    await waitFor(
      async () => {
        const text = await readFile(d2Path, 'utf8');
        return text.includes('决策 2：内联更新后的标题') && text.includes('通过画布内联编辑原子写回的正文');
      },
      5000,
      'd2 inline edit writeback preserving filename',
    );

    // ------------------------------------------------------------------
    // 3. Cross-Type Frame Drop Rejection & Legal Frame Drag-In Reparenting
    // ------------------------------------------------------------------
    // Fit entire canvas so all frames (map-alpha, map-beta, spec-one) are in viewport
    await evalShadow((root) => root.querySelector('[data-workbench-action="fit"]')?.click());
    await new Promise(r => setTimeout(r, 250));

    // Attempt dragging d2 into spec-one frame (cross-type -> rejected!)
    const d2BeforeCross = await readFile(d2Path, 'utf8');
    const dragToSpec = await evalShadow((root, id) => {
      const card = root.querySelector(`[data-work-item-id="${id}"] .wb-work-card-head`) ?? root.querySelector(`[data-work-item-id="${id}"]`);
      const specFrame = root.querySelector('[data-phytory-region-kind="spec"]');
      const r1 = card?.getBoundingClientRect();
      const r2 = specFrame?.getBoundingClientRect();
      return r1 && r2
        ? {
            from: { x: r1.left + r1.width / 2, y: r1.top + Math.min(20, r1.height / 2) },
            to: { x: r2.left + r2.width / 2, y: r2.top + r2.height / 2 },
          }
        : null;
    }, d2.id);
    assert.ok(dragToSpec, 'd2 and spec frame must be in viewport');
    await dragBetween(browser, dragToSpec.from, dragToSpec.to);
    await waitFor(
      () => evalShadow((root) => [...root.querySelectorAll('[data-wb-toast="error"]')].some((el) => /不能跨类拖入|升格|立案/.test(el.textContent ?? ''))),
      4000,
      'cross-type frame drop rejection toast',
    );
    assert.equal(await readFile(d2Path, 'utf8'), d2BeforeCross, 'Rejected cross-type drop must not mutate disk');

    // Drag d2 into map-beta frame (legal decision -> effort reparent!)
    const dragToEffB = await evalShadow((root, id) => {
      const card = root.querySelector(`[data-work-item-id="${id}"] .wb-work-card-head`) ?? root.querySelector(`[data-work-item-id="${id}"]`);
      const effB = root.querySelector('[data-phytory-region-slug="map-beta"]');
      const r1 = card?.getBoundingClientRect();
      const r2 = effB?.getBoundingClientRect();
      return r1 && r2
        ? {
            from: { x: r1.left + r1.width / 2, y: r1.top + Math.min(20, r1.height / 2) },
            to: { x: r2.left + r2.width / 2, y: r2.top + r2.height / 2 },
          }
        : null;
    }, d2.id);
    assert.ok(dragToEffB);
    await dragBetween(browser, dragToEffB.from, dragToEffB.to);
    await waitFor(
      async () => {
        const files = await readdir(join(wsDir, '.phytory', 'work', 'efforts', 'map-beta', 'issues')).catch(() => []);
        return files.length >= 1 && !existsSync(d2Path);
      },
      5000,
      'legal d2 reparent move to map-beta/issues/',
    );

    // ------------------------------------------------------------------
    // 4. Non-Destructive Repeatable Explicit Promotion
    // ------------------------------------------------------------------
    // Ensure work tier so Thought Node header "升格" button is visible
    await ensureWorkTier(evalShadow);

    // Promotion #1: Thought Node -> Triage
    await evalShadow((root) => {
      root.querySelector('[data-thought-promote-btn="n-thought-1"]')?.click();
    });
    await waitFor(() => evalShadow((root) => Boolean(root.querySelector('[data-work-promotion-dialog][open]'))), 3000, 'promotion dialog open #1');
    await evalShadow((root) => {
      const titleEl = root.querySelector('[data-promote-title]');
      const inputSet = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      inputSet?.call(titleEl, '升格接诊单：异常样本归因');
      titleEl?.dispatchEvent(new Event('input', { bubbles: true }));
      root.querySelector('[data-promote-submit]')?.click();
    });
    const triageFilesAfter1 = await waitFor(
      async () => {
        const files = await readdir(join(wsDir, '.phytory', 'work', 'triage')).catch(() => []);
        return files.length >= 1 ? files : null;
      },
      5000,
      'promoted triage file on disk',
    );
    assert.equal(triageFilesAfter1.length, 1);

    // Promotion #2 (REPEATED on the SAME Thought Node!): Thought Node -> Decision
    await evalShadow((root) => {
      root.querySelector('[data-thought-promote-btn="n-thought-1"]')?.click();
    });
    await waitFor(() => evalShadow((root) => Boolean(root.querySelector('[data-work-promotion-dialog][open]'))), 3000, 'promotion dialog open #2');
    await evalShadow((root) => {
      root.querySelector('[data-promote-kind="decision"]')?.click();
      const titleEl = root.querySelector('[data-promote-title]');
      const inputSet = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      inputSet?.call(titleEl, '升格决策票：归一化口径对比');
      titleEl?.dispatchEvent(new Event('input', { bubbles: true }));
      root.querySelector('[data-promote-submit]')?.click();
    });
    await waitFor(
      () => evalShadow((root) => ({
        thoughtIntact: Boolean(root.querySelector('[data-workbench-node-id="n-thought-1"]')),
        provenanceCount: root.querySelectorAll('[data-edge-kind="provenance"]').length,
        hasPromotedDecision: [...root.querySelectorAll('[data-work-item-title]')].some((el) => (el.textContent ?? '').includes('升格决策票：归一化口径对比')),
      })).then(r => (r.thoughtIntact && r.provenanceCount >= 2 && r.hasPromotedDecision ? r : null)),
      5000,
      'second repeated promotion + 2 non-blocking provenance edges + intact source thought node',
    );

    // Promotion #3: Thought Node -> Context Pointer
    await evalShadow((root) => {
      root.querySelector('[data-thought-promote-btn="n-thought-1"]')?.click();
    });
    await waitFor(() => evalShadow((root) => Boolean(root.querySelector('[data-work-promotion-dialog][open]'))), 3000, 'promotion dialog open #3');
    await evalShadow((root) => {
      root.querySelector('[data-promote-kind="context-pointer"]')?.click();
      const titleEl = root.querySelector('[data-promote-title]');
      const inputSet = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      inputSet?.call(titleEl, '上下文指针：归因探索摘录');
      titleEl?.dispatchEvent(new Event('input', { bubbles: true }));
      root.querySelector('[data-promote-submit]')?.click();
    });
    await waitFor(
      async () => {
        const files = await readdir(join(wsDir, '.phytory', 'artifacts', 'handoffs')).catch(() => []);
        return files.length >= 1 ? files : null;
      },
      5000,
      'promoted context pointer artifact on disk',
    );

    // ------------------------------------------------------------------
    // 5. 3-Tier Delete Boundary Confirmation
    // ------------------------------------------------------------------
    const triageNodeInfo = await evalShadow((root) => {
      const card = root.querySelector('[data-work-item-kind="triage"]');
      return card ? { id: card.getAttribute('data-work-item-id') } : null;
    });
    assert.ok(triageNodeInfo?.id, 'Promoted triage card must exist');
    const triageDiskPath = join(wsDir, '.phytory', 'work', 'triage', triageFilesAfter1[0]);
    const triageBeforeHide = await readFile(triageDiskPath, 'utf8');

    // Trigger Delete on triage card -> Tier 2: Hide view only
    await evalShadow((root, id) => {
      const card = root.querySelector(`[data-work-item-id="${id}"]`);
      card?.focus();
      card?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, composed: true }));
    }, triageNodeInfo.id);
    await waitFor(() => evalShadow((root) => Boolean(root.querySelector('[data-work-item-delete-dialog][open]'))), 3000, '3-tier delete dialog (hide)');

    // Default tier must be 'close'
    const defaultTierChecked = await evalShadow((root) => Boolean(root.querySelector('[data-work-delete-tier="close"]')?.checked));
    assert.equal(defaultTierChecked, true, 'Default delete boundary tier must be close/cancel');

    // Choose 'hide' and confirm
    await evalShadow((root) => {
      root.querySelector('[data-work-delete-tier="hide"]')?.click();
      root.querySelector('[data-work-delete-confirm]')?.click();
    });
    await waitFor(
      () => evalShadow((root, id) => !root.querySelector(`[data-work-item-id="${id}"]`), triageNodeInfo.id),
      4000,
      'triage card hidden from view',
    );
    assert.equal(await readFile(triageDiskPath, 'utf8'), triageBeforeHide, 'Hide view must never modify disk .md');

    // Restore hidden view from top toolbar
    await evalShadow((root) => root.querySelector('[data-restore-hidden-work-items]')?.click());
    await waitFor(
      () => evalShadow((root, id) => Boolean(root.querySelector(`[data-work-item-id="${id}"]`)), triageNodeInfo.id),
      4000,
      'triage card restored',
    );

    // Trigger Delete on triage card again -> Tier 1 (default): Close/cancel keeping .md
    await evalShadow((root, id) => {
      const card = root.querySelector(`[data-work-item-id="${id}"]`);
      card?.focus();
      card?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, composed: true }));
    }, triageNodeInfo.id);
    await waitFor(() => evalShadow((root) => Boolean(root.querySelector('[data-work-item-delete-dialog][open]'))), 3000, '3-tier delete dialog (close)');
    await evalShadow((root) => root.querySelector('[data-work-delete-confirm]')?.click());
    await waitFor(
      async () => {
        const text = await readFile(triageDiskPath, 'utf8');
        const hiddenNow = await evalShadow((root, id) => !root.querySelector(`[data-work-item-id="${id}"]`), triageNodeInfo.id);
        return text.includes('state: wontfix') && hiddenNow;
      },
      5000,
      'default close tier keeps .md with state wontfix and removes from active canvas',
    );
    assert.equal(existsSync(triageDiskPath), true, 'Default close tier must preserve .md history file on disk');

    // Trigger Delete on d1 (has dependency edge d1 -> d3!) -> Tier 3: Physical delete with double confirm
    await evalShadow((root, id) => {
      const card = root.querySelector(`[data-work-item-id="${id}"]`);
      card?.focus();
      card?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, composed: true }));
    }, d1.id);
    await waitFor(() => evalShadow((root) => Boolean(root.querySelector('[data-work-item-delete-dialog][open]'))), 3000, '3-tier delete dialog (physical)');
    await evalShadow((root) => {
      root.querySelector('[data-work-delete-tier="physical"]')?.click();
    });
    const physicalGate = await waitFor(
      () => evalShadow((root) => {
        const deps = root.querySelector('[data-delete-affected-deps]')?.textContent ?? '';
        const btn = root.querySelector('[data-work-delete-confirm]');
        return deps ? { deps, disabledBeforeCheck: Boolean(btn?.disabled) } : null;
      }),
      3000,
      'physical delete danger panel & affected dependency list',
    );
    assert.equal(physicalGate.disabledBeforeCheck, true, 'Physical delete button must stay disabled before explicit checkbox confirmation');
    assert.ok(physicalGate.deps.includes(d1.id) && physicalGate.deps.includes(d3.id), `Affected dependency list must show ${d1.id} -> ${d3.id}, got: ${physicalGate.deps}`);

    // Explicitly tick checkbox & confirm physical deletion
    await evalShadow((root) => {
      root.querySelector('[data-delete-physical-checkbox]')?.click();
      root.querySelector('[data-work-delete-confirm]')?.click();
    });
    await waitFor(() => !existsSync(d1Path), 5000, 'physical deletion of d1 .md file');

    // ------------------------------------------------------------------
    // 6. `etag` Conflict Pending State UI (View Diff / Overwrite / Adopt Disk)
    // ------------------------------------------------------------------
    // Start editing d3 inline (captures baseEtag)
    await evalShadow((root, id) => {
      root.querySelector(`[data-work-edit-btn="${id}"]`)?.click();
    }, d3.id);
    await waitFor(() => evalShadow((root, id) => Boolean(root.querySelector(`[data-work-editor="${id}"]`)), d3.id), 3000, 'd3 inline editor');

    // Externally edit d3 on disk while user is typing in canvas
    const d3DiskBeforeConflict = await readFile(d3Path, 'utf8');
    await writeFile(
      d3Path,
      d3DiskBeforeConflict.replace('决策 3：汇总方案', '决策 3：外部编辑器修改版') + '\n外部新增的一行正文。\n',
      'utf8',
    );
    await new Promise(r => setTimeout(r, 150));

    // User saves their canvas edit -> host MUST reject with 409 ETAG_CONFLICT -> conflict pending UI appears!
    await evalShadow((root) => {
      const titleEl = root.querySelector('[data-work-edit-title]');
      const bodyEl = root.querySelector('[data-work-edit-body]');
      const inputSet = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      const taSet = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      inputSet?.call(titleEl, '决策 3：画布本地修改版');
      titleEl?.dispatchEvent(new Event('input', { bubbles: true }));
      taSet?.call(bodyEl, '画布本地新增的正文内容。');
      bodyEl?.dispatchEvent(new Event('input', { bubbles: true }));
      root.querySelector('[data-work-edit-save]')?.click();
    });
    await waitFor(
      () => evalShadow((root, id) => root.querySelector(`[data-work-item-id="${id}"]`)?.getAttribute('data-work-item-conflict') === 'true', d3.id),
      5000,
      'd3 conflict pending state',
    );
    // Disk still preserves external edit (never silently overwritten)
    assert.match(await readFile(d3Path, 'utf8'), /决策 3：外部编辑器修改版/);

    // Click "查看差异" -> diff view shows both disk (-) and local (+) lines
    await evalShadow((root, id) => {
      root.querySelector(`[data-work-conflict-panel="${id}"] [data-conflict-action="toggle-diff"]`)?.click();
    }, d3.id);
    const diffText = await waitFor(
      () => evalShadow((root, id) => root.querySelector(`[data-work-conflict-panel="${id}"] [data-conflict-diff]`)?.textContent ?? '', d3.id),
      3000,
      'conflict diff view',
    );
    assert.match(diffText, /外部编辑器修改版/);
    assert.match(diffText, /画布本地修改版/);

    // Click "保留当前编辑覆盖" -> disk updated with local edit and conflict clears
    await evalShadow((root, id) => {
      root.querySelector(`[data-work-conflict-panel="${id}"] [data-conflict-action="overwrite-local"]`)?.click();
    }, d3.id);
    await waitFor(
      async () => {
        const text = await readFile(d3Path, 'utf8');
        const cleared = await evalShadow((root, id) => root.querySelector(`[data-work-item-id="${id}"]`)?.getAttribute('data-work-item-conflict') === 'false', d3.id);
        return text.includes('决策 3：画布本地修改版') && cleared;
      },
      5000,
      'conflict resolution: overwrite with local',
    );

    // Trigger a second conflict and resolve via "采用磁盘最新"
    await evalShadow((root, id) => {
      root.querySelector(`[data-work-edit-btn="${id}"]`)?.click();
    }, d3.id);
    await waitFor(() => evalShadow((root, id) => Boolean(root.querySelector(`[data-work-editor="${id}"]`)), d3.id), 3000, 'd3 editor #2');
    const d3Now = await readFile(d3Path, 'utf8');
    await writeFile(d3Path, d3Now.replace('决策 3：画布本地修改版', '决策 3：磁盘最终权威版'), 'utf8');
    await new Promise(r => setTimeout(r, 150));
    await evalShadow((root) => {
      const titleEl = root.querySelector('[data-work-edit-title]');
      const inputSet = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      inputSet?.call(titleEl, '决策 3：将被放弃的草稿');
      titleEl?.dispatchEvent(new Event('input', { bubbles: true }));
      root.querySelector('[data-work-edit-save]')?.click();
    });
    await waitFor(
      () => evalShadow((root, id) => root.querySelector(`[data-work-item-id="${id}"]`)?.getAttribute('data-work-item-conflict') === 'true', d3.id),
      5000,
      'd3 second conflict pending state',
    );
    await evalShadow((root, id) => {
      root.querySelector(`[data-work-conflict-panel="${id}"] [data-conflict-action="adopt-disk"]`)?.click();
    }, d3.id);
    await waitFor(
      () => evalShadow((root, id) => {
        const card = root.querySelector(`[data-work-item-id="${id}"]`);
        return card?.getAttribute('data-work-item-conflict') === 'false'
          && (card?.querySelector('[data-work-item-title]')?.textContent ?? '').includes('决策 3：磁盘最终权威版');
      }, d3.id),
      5000,
      'conflict resolution: adopt disk latest',
    );

    // ------------------------------------------------------------------
    // 7. YAML Corruption Read-Only Fallback Card + External Open Action
    // ------------------------------------------------------------------
    const brokenRelPath = '.phytory/work/triage/99-broken-yaml.md';
    const brokenFullPath = join(wsDir, brokenRelPath);
    const brokenContent = '---\nid: tri-broken\ntitle: "unclosed yaml string\nstate: needs-triage\n---\n\n原始内容必须保留。\n';
    await writeFile(brokenFullPath, brokenContent, 'utf8');

    const parseCard = await waitFor(
      () => evalShadow((root, rel) => {
        const card = root.querySelector(`[data-parse-error-path="${rel}"]`);
        if (!card) return null;
        return {
          line: card.getAttribute('data-parse-error-line'),
          locText: card.querySelector('[data-parse-error-location]')?.textContent ?? '',
          hasOpenBtn: Boolean(card.querySelector(`[data-work-parse-error-open="${rel}"]`)),
          hasEditBtn: Boolean(card.querySelector('[data-work-edit-btn]')),
        };
      }, brokenRelPath),
      5000,
      'YAML parse error read-only card',
    );
    assert.equal(parseCard.line, '3', 'Parse error card must report exact line 3');
    assert.equal(parseCard.hasOpenBtn, true, 'Parse error card must offer external editor open button');
    assert.equal(parseCard.hasEditBtn, false, 'Parse error card must be strictly read-only');
    assert.equal(await readFile(brokenFullPath, 'utf8'), brokenContent, 'Broken YAML file must remain untouched on disk');

    // Click "在外部编辑器打开" -> invokes host /open-file route
    await evalShadow((root, rel) => {
      root.querySelector(`[data-work-parse-error-open="${rel}"]`)?.click();
    }, brokenRelPath);
    await waitFor(() => server.openedFiles.some((f) => f.relativePath === brokenRelPath), 4000, 'external open-file invocation');

    // Verify sibling healthy card d3 still works normally while broken YAML exists
    await evalShadow((root, id) => {
      root.querySelector(`[data-work-claim-btn="${id}"]`)?.click();
    }, d3.id);
    await waitFor(
      async () => (await readFile(d3Path, 'utf8')).includes('claimed_by: local-user'),
      5000,
      'sibling healthy card stays interactive alongside broken YAML file',
    );

    console.log('[verify_canvas_phytory_writeback] PASS: all 1440x900 bidirectional writeback, cycle rejection, frame drag legality, repeatable non-destructive promotion, 3-tier delete boundary, etag conflict resolution, and YAML corruption fallback assertions passed.');
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) await server.close().catch(() => {});
    await rm(wsDir, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error('[verify_canvas_phytory_writeback] FAIL:', error);
  process.exit(1);
});
