#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #43:
 *   1. Triage one-click transition -> single `.phytory/work/diagnostics/01-<slug>.md` truth file
 *      projected as a SINGLE 408px inline 6-phase Diagnostic Loop node (never auto-splits into 6 child nodes)
 *   2. Phase 1 hard gate blocks Phase 2/3 in UI + host before >= 1 real failing red repro is recorded
 *   3. Dual-layer deterministic redaction scrubs API keys, auth headers, private IPs, and local paths
 *      before writing `.phytory/work/diagnostics/` AND before rendering the Shadow DOM card
 *   4. Phase 2 minimization -> Phase 3 draggable/reorderable/excludable falsifiable hypotheses
 *   5. Phase 4 single-variable `[DEBUG-<tag>]` probe validation & recording
 *   6. Phase 5 missing-verification-seam architecture finding + one-click jump to `/improve-codebase-architecture`
 *   7. Manual side Thought Node pull-out to the right (outside work-item dependency DAG)
 *   8. Phase 6 mandatory cleanup checklist gate blocking completion until all required items are checked
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPhytoryWorkHandler } from '../workbench/dsh/phytory-work.mjs';
import { createWorkItem, initPhytoryWorkspace } from '../workbench/dsh/phytory-store.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-phytory-diagnostics-e2e';
const WORKSPACE_ID = 'ws-diag-e2e';

async function prepareWorkspaceFixture(wsDir) {
  await initPhytoryWorkspace(wsDir);
  const triage = await createWorkItem(wsDir, {
    kind: 'triage',
    title: '低深度样本 log2FC 归一化出现 NaN 漂移',
    state: 'ready-for-agent',
    body: '样本 S04 在批次均值归零后产出 NaN，需排查根因。',
  });
  return { triage };
}

function buildSeededCanvasRecords() {
  return [
    ['thoughtdag:projects', { activeId: PROJECT_ID, projects: [{ id: PROJECT_ID, name: 'Diagnostics Loop E2E', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes: [], edges: [] } }],
  ];
}

async function startTestServer(wsDir) {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: id => (id === WORKSPACE_ID ? { id: WORKSPACE_ID, path: wsDir, title: 'Diag E2E WS' } : undefined),
          list: () => [{ id: WORKSPACE_ID, path: wsDir, title: 'Diag E2E WS' }],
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
  <title>Phytory Diagnostic Loop E2E</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    window.localStorage.setItem('phytory.canvas-workspace.v1:' + encodeURIComponent('${PROJECT_ID}'), '${WORKSPACE_ID}');
    window.__dshThoughtDagHost = {
      researchMaterials: {
        listWorkspaces: () => [{ workspaceId: '${WORKSPACE_ID}', title: 'Diag E2E WS', path: ${JSON.stringify(wsDir)}, sessionIds: [] }],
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
  const ok = await evalShadow((root, args) => {
    const el = root.querySelector(args.selector);
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT'
        ? window.HTMLSelectElement.prototype
        : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, args.value);
    else el.value = args.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, { selector, value });
  assert.equal(ok, true, `Element ${selector} must exist to set value`);
}

async function run() {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-diag-e2e-'));
  let server;
  let browser;
  try {
    const { triage } = await prepareWorkspaceFixture(wsDir);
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

    // Wait for triage card in work tier
    await waitFor(
      () => evalShadow((root, id) => Boolean(root.querySelector(`[data-work-item-id="${id}"]`)), triage.id),
      10_000,
      'initial triage work-item projection',
    );
    await ensureWorkTier(evalShadow);

    // 1. One-click convert Triage -> Diagnostic Loop
    await evalShadow((root, id) => root.querySelector(`[data-triage-to-diagnostic="${id}"]`)?.click(), triage.id);

    const diagId = await waitFor(
      () => evalShadow((root) => root.querySelector('[data-diagnostic-loop]')?.getAttribute('data-diagnostic-loop') || null),
      8000,
      'diagnostic loop node mounted',
    );

    // Verify single diagnostic node (no 6 auto-split child nodes) & fixed 408px width
    const layoutMetrics = await evalShadow((root, id) => {
      const diagCards = root.querySelectorAll('[data-work-item-kind="diagnostic"]');
      const card = root.querySelector(`[data-work-item-id="${id}"]`);
      const flowWrapper = card?.closest('.react-flow__node');
      return {
        diagCardCount: diagCards.length,
        cardOffsetWidth: card ? Math.round(card.offsetWidth) : 0,
        flowStyleWidth: flowWrapper ? flowWrapper.style.width : '',
        stepCount: root.querySelectorAll(`[data-diagnostic-loop="${id}"] [data-diag-phase-step]`).length,
      };
    }, diagId);
    assert.equal(layoutMetrics.diagCardCount, 1, 'Diagnostic loop must project as a single card, never auto-split into 6 child nodes');
    assert.equal(layoutMetrics.cardOffsetWidth, 408, `Diagnostic card must keep fixed 408px width (got ${layoutMetrics.cardOffsetWidth})`);
    assert.equal(layoutMetrics.stepCount, 6, 'Top stepper must display all 6 phases');

    const diagDir = join(wsDir, '.phytory', 'work', 'diagnostics');
    const diagFiles = await readdir(diagDir);
    assert.equal(diagFiles.length, 1, 'Must create exactly 1 truth file in .phytory/work/diagnostics/');
    const diagFilePath = join(diagDir, diagFiles[0]);

    // 2. Phase 1 hard gate blocks clicking Phase 2 or Phase 3 before red repro is recorded
    await evalShadow((root, id) => root.querySelector(`[data-diagnostic-loop="${id}"] [data-diag-phase-step="3"]`)?.click(), diagId);
    const gateAlertText = await waitFor(
      () => evalShadow((root, id) => root.querySelector(`[data-diagnostic-loop="${id}"] [data-diag-gate-alert]`)?.textContent?.trim() || null, diagId),
      5000,
      'Phase 1 hard gate alert',
    );
    assert.match(gateAlertText, /Phase 1 硬门禁阻断/);
    const stillPhase1 = await evalShadow((root, id) => root.querySelector(`[data-diagnostic-loop="${id}"]`)?.getAttribute('data-diagnostic-phase'), diagId);
    assert.equal(stillPhase1, '1');

    // 3. Record real failing red repro with secrets, auth header, private IP, and local path -> dual redaction + unlock
    await setInputValue(evalShadow, '[data-diag-repro-kind]', 'numeric-drift');
    await setInputValue(evalShadow, '[data-diag-repro-exit]', '1');
    await setInputValue(
      evalShadow,
      '[data-diag-repro-cmd]',
      'OPENAI_API_KEY=sk-proj-e2esecret1234567890abcd python /Users/alice/private-lab/diff_norm.py --host 192.168.55.9',
    );
    await setInputValue(
      evalShadow,
      '[data-diag-repro-output]',
      'FAILED sample S04 log2FC=NaN (Authorization: Bearer e2e-secret-bearer-token-42)',
    );
    await evalShadow((root) => root.querySelector('[data-diag-record-red]')?.click());

    await waitFor(
      () => evalShadow((root, id) => root.querySelector(`[data-diagnostic-loop="${id}"]`)?.getAttribute('data-diagnostic-phase') === '2', diagId),
      6000,
      'Phase 2 unlocked after red repro',
    );

    // Check dual-layer redaction: zero raw secrets on disk AND zero raw secrets in Shadow DOM
    const diskAfterP1 = await readFile(diagFilePath, 'utf8');
    const domTextAfterP1 = await evalShadow((root, id) => root.querySelector(`[data-work-item-id="${id}"]`)?.textContent || '', diagId);
    for (const leaked of ['sk-proj-e2esecret1234567890abcd', '192.168.55.9', '/Users/alice/private-lab', 'e2e-secret-bearer-token-42']) {
      assert.equal(diskAfterP1.includes(leaked), false, `Disk file must NOT contain raw secret: ${leaked}`);
      assert.equal(domTextAfterP1.includes(leaked), false, `Shadow DOM must NOT contain raw secret: ${leaked}`);
    }
    assert.match(diskAfterP1, /<REDACTED>/);

    // 4. Phase 2 -> Phase 3: add 3 falsifiable hypotheses, reorder, and exclude
    await setInputValue(evalShadow, '[data-diag-min-cmd]', 'pytest tests/test_norm.py::test_single_zero_row');
    await evalShadow((root) => root.querySelector('[data-diag-save-min]')?.click());
    await new Promise(r => setTimeout(r, 200));
    await evalShadow((root) => root.querySelector('[data-diag-advance-next]')?.click());
    await waitFor(
      () => evalShadow((root, id) => root.querySelector(`[data-diagnostic-loop="${id}"]`)?.getAttribute('data-diagnostic-phase') === '3', diagId),
      5000,
      'Phase 3 active',
    );

    const hyps = [
      ['H1：零计数伪计数归零触发 log(0)', '断言 log 输入最小值 > 0'],
      ['H2：样本权重向量含未过滤 NA', '检查 weights.isna().sum()'],
      ['H3：多线程归约舍入顺序差异', '固定单线程运行对比'],
    ];
    for (let i = 0; i < hyps.length; i += 1) {
      await setInputValue(evalShadow, '[data-diag-new-hyp-statement]', hyps[i][0]);
      await setInputValue(evalShadow, '[data-diag-new-hyp-test]', hyps[i][1]);
      await evalShadow((root) => root.querySelector('[data-diag-add-hyp]')?.click());
      await waitFor(
        () => evalShadow((root, expected) => root.querySelectorAll('[data-diag-hypothesis-id]').length === expected, i + 1),
        5000,
        `hypothesis ${i + 1} added`,
      );
    }

    // Reorder #2 up to #1 and verify persisted rank order
    const hypIdsBefore = await evalShadow((root) =>
      Array.from(root.querySelectorAll('[data-diag-hypothesis-id]')).map(el => el.getAttribute('data-diag-hypothesis-id')),
    );
    assert.equal(hypIdsBefore.length, 3);
    await evalShadow((root, hid) => root.querySelector(`[data-diag-hyp-move-up="${hid}"]`)?.click(), hypIdsBefore[1]);
    await waitFor(
      () => evalShadow((root, expectedFirst) =>
        root.querySelector('[data-diag-hypothesis-id]')?.getAttribute('data-diag-hypothesis-id') === expectedFirst,
        hypIdsBefore[1],
      ),
      5000,
      'hypothesis reordered to rank 1',
    );

    // Exclude hypothesis #3
    await evalShadow((root, hid) => root.querySelector(`[data-diag-hyp-toggle-exclude="${hid}"]`)?.click(), hypIdsBefore[2]);
    await waitFor(
      () => evalShadow((root, hid) =>
        root.querySelector(`[data-diag-hypothesis-id="${hid}"]`)?.getAttribute('data-diag-hypothesis-excluded') === 'true',
        hypIdsBefore[2],
      ),
      5000,
      'hypothesis excluded',
    );

    // 5. Phase 4: invalid tag rejected, valid [DEBUG-<tag>] accepted
    await evalShadow((root) => root.querySelector('[data-diag-advance-next]')?.click());
    await waitFor(
      () => evalShadow((root, id) => root.querySelector(`[data-diagnostic-loop="${id}"]`)?.getAttribute('data-diagnostic-phase') === '4', diagId),
      5000,
      'Phase 4 active',
    );

    await setInputValue(evalShadow, '[data-diag-probe-tag-input]', 'bad-tag');
    await setInputValue(evalShadow, '[data-diag-probe-var-input]', 'pseudo_count');
    await setInputValue(evalShadow, '[data-diag-probe-obs-input]', 'check');
    await evalShadow((root) => root.querySelector('[data-diag-record-probe]')?.click());
    const badTagAlert = await waitFor(
      () => evalShadow((root) => root.querySelector('[data-diag-gate-alert]')?.textContent?.trim() || null),
      4000,
      'invalid probe tag alert',
    );
    assert.match(badTagAlert, /\[DEBUG-<tag>\]/);

    await setInputValue(evalShadow, '[data-diag-probe-tag-input]', '[DEBUG-log2fc-zero]');
    await setInputValue(evalShadow, '[data-diag-probe-var-input]', '仅固定 pseudo_count=1e-6');
    await setInputValue(evalShadow, '[data-diag-probe-obs-input]', 'NaN 消失，证实 H1 为根因');
    await setInputValue(evalShadow, '[data-diag-probe-verdict]', 'supported');
    await evalShadow((root) => root.querySelector('[data-diag-record-probe]')?.click());
    await waitFor(
      () => evalShadow((root) => Boolean(root.querySelector('[data-diag-probe-tag="[DEBUG-log2fc-zero]"]'))),
      5000,
      'valid [DEBUG-log2fc-zero] probe rendered',
    );

    // 6. Phase 5: record missing-verification-seam finding & one-click jump to /improve-codebase-architecture
    await evalShadow((root) => root.querySelector('[data-diag-advance-next]')?.click());
    await waitFor(
      () => evalShadow((root, id) => root.querySelector(`[data-diagnostic-loop="${id}"]`)?.getAttribute('data-diagnostic-phase') === '5', diagId),
      5000,
      'Phase 5 active',
    );

    await evalShadow((root) => root.querySelector('[data-diag-p5-mode="missing-seam"]')?.click());
    await setInputValue(evalShadow, '[data-diag-seam-path]', 'pipeline/norm.py');
    await setInputValue(evalShadow, '[data-diag-seam-summary]', '归一化脚本把文件读写与核心统计绑在一起，缺少独立验证接缝。');
    await evalShadow((root) => root.querySelector('[data-diag-record-seam]')?.click());
    await waitFor(
      () => evalShadow((root) => Boolean(root.querySelector('[data-diag-seam-recorded]'))),
      5000,
      'missing seam finding recorded',
    );

    // One-click jump to /improve-codebase-architecture spawns a right Thought Node with prefilled command
    await evalShadow((root, id) => root.querySelector(`[data-diag-jump-arch-audit="${id}"]`)?.click(), diagId);
    const archAuditSpawned = await waitFor(
      () => evalShadow((root) => {
        const textareas = Array.from(root.querySelectorAll('textarea'));
        const hasAuditDraft = textareas.some(t => t.value.includes('/improve-codebase-architecture'));
        const hasAuditText = (root.textContent || '').includes('/improve-codebase-architecture');
        return hasAuditDraft || hasAuditText;
      }),
      5000,
      '/improve-codebase-architecture right node spawned',
    );
    assert.equal(archAuditSpawned, true);

    // 7. Manual side Thought Node pull-out to the right
    const nodeCountBeforeSide = await evalShadow((root) => root.querySelectorAll('[data-workbench-node-id]').length);
    await evalShadow((root, id) => root.querySelector(`[data-diag-pull-side-thought="${id}"]`)?.click(), diagId);
    await waitFor(
      () => evalShadow((root, before) => root.querySelectorAll('[data-workbench-node-id]').length > before, nodeCountBeforeSide),
      5000,
      'side thought node pulled out',
    );

    // 8. Phase 6: cleanup checklist blocks completion until all 4 required items are checked
    await evalShadow((root, id) => root.querySelector(`[data-diagnostic-loop="${id}"] [data-diag-phase-step="6"]`)?.click(), diagId);
    await waitFor(
      () => evalShadow((root, id) => root.querySelector(`[data-diagnostic-loop="${id}"]`)?.getAttribute('data-diagnostic-phase') === '6', diagId),
      5000,
      'Phase 6 active',
    );

    await evalShadow((root) => root.querySelector('[data-diag-complete-loop]')?.click());
    const cleanupAlert = await waitFor(
      () => evalShadow((root) => root.querySelector('[data-diag-gate-alert]')?.textContent?.trim() || null),
      5000,
      'Phase 6 cleanup incomplete alert',
    );
    assert.match(cleanupAlert, /清理单还有/);

    const checkIds = await evalShadow((root) =>
      Array.from(root.querySelectorAll('[data-diag-cleanup-checkbox]')).map(el => el.getAttribute('data-diag-cleanup-checkbox')),
    );
    assert.equal(checkIds.length, 4);
    for (const cid of checkIds) {
      await evalShadow((root, id) => root.querySelector(`[data-diag-cleanup-checkbox="${id}"]`)?.click(), cid);
      await waitFor(
        () => evalShadow((root, id) => Boolean(root.querySelector(`[data-diag-cleanup-checkbox="${id}"]`)?.checked), cid),
        4000,
        `cleanup item ${cid} checked`,
      );
    }

    await evalShadow((root) => root.querySelector('[data-diag-complete-loop]')?.click());
    await waitFor(
      () => evalShadow((root, id) => root.querySelector(`[data-work-item-id="${id}"]`)?.getAttribute('data-work-item-state') === 'done', diagId),
      5000,
      'diagnostic loop completed (done)',
    );

    const finalDiskFiles = await readdir(diagDir);
    assert.equal(finalDiskFiles.length, 1, 'Still exactly 1 diagnostic truth file on disk after full 6-phase completion');
    const finalDiskRaw = await readFile(diagFilePath, 'utf8');
    assert.match(finalDiskRaw, /state:\s*done/);
    assert.match(finalDiskRaw, /\[DEBUG-log2fc-zero\]/);
    assert.match(finalDiskRaw, /接缝缺失架构发现/);

    console.log('[verify_canvas_phytory_diagnostics] PASS: 1440x900 CDP E2E verified single-node 408px 6-phase diagnostic loop, Phase 1 hard gate, dual redaction, hypothesis reorder/exclude, [DEBUG-<tag>] probe, missing-seam jump, side Thought Node, and Phase 6 cleanup gate.');
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) await server.close().catch(() => {});
    await rm(wsDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('[verify_canvas_phytory_diagnostics] FAIL:', err);
  process.exit(1);
});
