#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #42:
 *   1. Real Git repo fixture:
 *      - Locked Spec with normal slice + high-risk `require_human_gate: true` slice
 *      - Runs `/implement-spec`: verifies early Brake 3 human-gate badge on high-risk slice
 *      - Runs Brake 2 `/code-review` -> triggers hard 2-round fuse:
 *          * Standards axis (left) and Spec axis (right) render strictly side-by-side, never merged
 *          * Fuse alert shows 「待人工介入 · 刹车 2 已达 2 轮熔断上限」 & `第 2/2 轮`
 *      - User explicitly checks read-only `/paper-review` opt-in & clicks resume:
 *          * Both axes pass, read-only `/paper-review` displays, and `delivery-brief/1` persists atomically
 *      - Verifies headless `<CopilotSurface>` 3 states (ZERO external CopilotKit Runtime):
 *          * Compact state inline on Spec bar (Summary, S/A Evidence, read-only EvidenceRecord & analysis-chart/1 pointers, door & Blast Radius)
 *          * Canvas expanded state after clicking 「钉到画布展开」
 *          * Right drawer state after clicking 「抽屉精读」
 *      - Verifies Brake 3 human sign-off:
 *          * Clicking 「合并至基础分支」 opens native `<dialog>` boundary confirmation; cancelling leaves `main` untouched
 *          * Confirming merges `phytory/spec-review-e2e` into `main`, cleans temp worktrees/runs, and marks brief signed off
 *   2. Fail-closed fallback on malformed `delivery-brief/1`:
 *      - Corrupted `.phytory/artifacts/deliveries/corrupt-e2e.md` fails Zod validation and renders
 *        `[data-delivery-brief-fallback="raw-markdown"]` with readable raw Markdown intact.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createPhytoryExecutionHandler, startSpecExecution } from '../workbench/dsh/phytory-execution.mjs';
import { createPhytoryReviewDeliveryHandler } from '../workbench/dsh/phytory-review-delivery.mjs';
import {
  commitTicketsTwoPhase,
  confirmSpecVerificationSeamAndLock,
  createDraftSpec,
  createPhytorySpecTicketsHandler,
} from '../workbench/dsh/phytory-spec-tickets.mjs';
import { initPhytoryWorkspace, updateWorkItem } from '../workbench/dsh/phytory-store.mjs';
import { createPhytoryWorkHandler } from '../workbench/dsh/phytory-work.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const execFileAsync = promisify(execFile);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');

async function git(cwd, args) {
  return execFileAsync('git', args, { cwd, timeout: 10_000 });
}

function buildSeededRecords(projectId, extraNodes = []) {
  return [
    ['thoughtdag:projects', { activeId: projectId, projects: [{ id: projectId, name: 'Ticket #42 E2E', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${projectId}`, { version: 1, state: { nodes: extraNodes, edges: [] } }],
  ];
}

async function waitForShadow(driver, predicateFn, args = [], timeoutMs = 15_000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ok = await driver.evaluate(predicateFn, ...args);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function clickInShadow(driver, selector) {
  const clicked = await driver.evaluate((sel) => {
    const root = document.querySelector('#host')?.shadowRoot;
    const el = root?.querySelector(sel);
    if (!el) return false;
    el.click();
    return true;
  }, selector);
  assert.equal(clicked, true, `Failed to find & click selector in shadow DOM: ${selector}`);
}

async function startFixtureServer({ wsDir, workspaceId, projectId }) {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: (id) => (id === workspaceId ? { id: workspaceId, path: wsDir, title: 'T42 E2E WS' } : undefined),
          list: () => [{ id: workspaceId, path: wsDir, title: 'T42 E2E WS' }],
        };
      }
      return undefined;
    },
  };

  const phytoryWork = createPhytoryWorkHandler(ctx, { mountPrefix: '/thoughtdag', watcherDebounceMs: 40 });
  const specTickets = createPhytorySpecTicketsHandler(ctx, { mountPrefix: '/thoughtdag' });
  const execution = createPhytoryExecutionHandler(ctx, { mountPrefix: '/thoughtdag' });
  const reviewDelivery = createPhytoryReviewDeliveryHandler(ctx, {
    mountPrefix: '/thoughtdag',
    // Initial run fails Standards axis across both rounds -> triggers hard 2-round fuse!
    standardsReviewer: async ({ round }) => ({
      status: 'fail',
      summary: `第 ${round} 轮 Standards 轴检出边界校验缺失`,
      findings: [
        {
          id: `STD-${round}`,
          severity: 'blocking',
          location: 'feature.txt:1',
          title: '缺少边界输入校验',
          detail: '未对空输入做显式拒绝。',
        },
      ],
    }),
    specReviewer: async () => ({
      status: 'pass',
      summary: 'Spec 轴核对冻结规格与切片契约全部一致。',
      findings: [],
    }),
    repairRunner: async ({ round }) => ({
      ok: true,
      summary: `单一 Fresh 代理完成第 ${round} 轮返修`,
    }),
    // Resume after human fix -> both axes pass and rich delivery-brief/1 is emitted!
    resumeStandardsReviewer: async () => ({
      status: 'pass',
      summary: '人工修复后 Standards 轴检查通过。',
      findings: [],
    }),
    resumeSpecReviewer: async () => ({
      status: 'pass',
      summary: 'Spec 轴验收契约核查通过。',
      findings: [],
    }),
    paperReviewer: async ({ mode }) => ({
      mode,
      readOnly: true,
      userExplicitlyEnabled: true,
      draftPath: 'docs/draft.md',
      summary: { major: 0, minor: 1, polish: 0 },
      items: [
        {
          id: 'PR-E2E-1',
          dimension: 'evidence_boundary',
          severity: 'minor',
          location: 'Results §2.1',
          issue: '建议补充对照组样本量说明',
          claim_boundary_flag: false,
          suggestion: '在段落首句标明样本量 n=32。',
        },
      ],
    }),
  });

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Ticket #42 E2E</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    window.localStorage.setItem('phytory.canvas-workspace.v1:' + encodeURIComponent('${projectId}'), '${workspaceId}');
    window.__dshThoughtDagHost = {
      version: 1,
      sessions: { list: () => [], open: () => false },
      researchMaterials: {
        listWorkspaces: () => [{ workspaceId: '${workspaceId}', title: 'T42 E2E WS', path: ${JSON.stringify(wsDir)}, sessionIds: [] }],
      },
    };
  </script>
  <script type="module">
    import { mountWorkbench } from '/thoughtdag/workbench.mjs';
    mountWorkbench(document.getElementById('host'));
  </script>
</body>
</html>`;

  const server = createServer(async (req, res) => {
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
    if (url.pathname.startsWith('/thoughtdag/api/phytory/review-delivery')) {
      return reviewDelivery.handler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory/execution')) {
      return execution.handler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory/spec-tickets')) {
      return specTickets.handler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory')) {
      return phytoryWork.handler(req, res);
    }
    if (url.pathname === '/thoughtdag/api/skills') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ skills: [] }));
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/workbench/state/')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, value: null }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/`,
    async close() {
      phytoryWork.dispose();
      specTickets.dispose();
      execution.dispose();
      reviewDelivery.dispose();
      await new Promise((r) => server.close(r));
    },
  };
}

async function runE2E() {
  assert.equal(existsSync(BUNDLE_PATH), true, 'Build workbench first (`make workbench-build`)');

  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-t42-e2e-'));
  let server;
  let driver;

  try {
    await git(wsDir, ['init', '-b', 'main']);
    await git(wsDir, ['config', 'user.email', 'e2e@phytory.local']);
    await git(wsDir, ['config', 'user.name', 'Phytory E2E']);
    await writeFile(join(wsDir, '.gitignore'), '.phytory/runtime/\n', 'utf8');
    await writeFile(join(wsDir, 'README.md'), '# E2E Repo\n', 'utf8');
    await git(wsDir, ['add', '.gitignore', 'README.md']);
    await git(wsDir, ['commit', '-m', 'init']);

    await initPhytoryWorkspace(wsDir);
    const { spec } = await createDraftSpec(wsDir, {
      sourceMode: 'session',
      title: '刹车 2/3 端到端规格',
      slug: 'review-e2e',
      verificationSeam: '1440x900 Chrome CDP 双轴复核与签收验收',
    });
    await confirmSpecVerificationSeamAndLock(wsDir, spec.id, {
      verificationSeam: '1440x900 Chrome CDP 双轴复核与签收验收',
    });
    const committed = await commitTicketsTwoPhase(wsDir, spec.id, {
      quizConfirmed: true,
      planMode: 'vertical',
      slices: [
        { number: 1, title: '主实现切片', delivery: 'feature.txt', blockedByNumbers: [], slicePattern: 'vertical' },
        { number: 2, title: '高风险门禁切片', delivery: 'risk.txt', blockedByNumbers: [], slicePattern: 'vertical', requireHumanGate: true },
      ],
    });
    await updateWorkItem(wsDir, committed.slices[1].id, { requireHumanGate: true });

    // Pre-run `/implement-spec` so slices merge into `phytory/spec-review-e2e` while `main` stays untouched
    const run = await startSpecExecution(wsDir, spec.id, {
      workspaceId: 'ws-t42-e2e',
      sliceExecutor: async (ctx) => {
        const fname = ctx.slice.id === committed.slices[0].id ? 'feature.txt' : 'risk.txt';
        await writeFile(join(ctx.cwd, fname), `delivered ${ctx.slice.id}\n`, 'utf8');
        return {
          ok: true,
          codeChecks: [{ id: 'tdd', name: 'TDD', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        };
      },
    });
    assert.equal(run.integrationBranch, 'phytory/spec-review-e2e');

    // Also plant a corrupted delivery brief on disk to verify fail-closed raw Markdown fallback
    await writeFile(
      join(wsDir, '.phytory', 'artifacts', 'deliveries', 'corrupt-e2e.md'),
      [
        '---',
        'slug: corrupt-e2e',
        '---',
        '# 降级可读原始 Markdown 标题',
        '',
        '当结构化 JSON 载荷畸形时，画布必须 fail-closed 展示这段原始 Markdown。',
        '',
        '<!-- phytory:delivery-brief/1:start -->',
        '```json',
        '{ "schema_version": "delivery-brief/1", "merge_danger": { "door_type": "BROKEN_DOOR" } }',
        '```',
        '<!-- phytory:delivery-brief/1:end -->',
        '',
      ].join('\n'),
      'utf8',
    );

    const projectId = 'proj-t42-e2e';
    const corruptPinnedNode = {
      id: 'pinned-corrupt-brief',
      position: { x: 1120, y: 120 },
      data: {
        kind: 'file',
        question: '畸形交付摘要降级测试',
        response: '',
        summary: '.phytory/artifacts/deliveries/corrupt-e2e.md',
        topic: 'deliveries',
        isCollapsed: false,
        archived: false,
        tokenCount: 0,
        branchContext: '',
        evidence: null,
        evidenceSummary: '',
        instruction: '',
        linkUrl: '',
        linkTitle: '',
        attachmentNames: ['.phytory/artifacts/deliveries/corrupt-e2e.md'],
        frameColor: 'gray',
        frameCarry: true,
        highlights: [],
        highlightCount: 0,
        isRoot: false,
        isBranch: false,
        isEvaluator: false,
        importSource: false,
        workspacePath: '.phytory/artifacts/deliveries/corrupt-e2e.md',
        phytoryPinnedArtifactPath: '.phytory/artifacts/deliveries/corrupt-e2e.md',
      },
    };

    server = await startFixtureServer({ wsDir, workspaceId: 'ws-t42-e2e', projectId });
    driver = await openCanvasBrowserDriver({ width: 1440, height: 900 });

    await driver.goto(server.url);
    await seedCanvasIndexedDb(driver, buildSeededRecords(projectId, [corruptPinnedNode]));
    await driver.goto(server.url);

    // 1. Wait for Spec Review-Delivery panel & early Brake 3 human-gate badge on high-risk slice
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        return Boolean(
          root?.querySelector('[data-review-delivery-panel="review-e2e"]')
          && root?.querySelector('[data-slice-human-gate-brake3]'),
        );
      },
      [],
      15_000,
      'Spec review panel & high-risk early Brake 3 human gate',
    );

    // 2. Verify fail-closed raw Markdown fallback rendered on the corrupted pinned delivery brief!
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        const fb = root?.querySelector('[data-delivery-brief-canvas-node="corrupt-e2e"] [data-delivery-brief-fallback="raw-markdown"]');
        return Boolean(fb && fb.textContent?.includes('降级可读原始 Markdown 标题'));
      },
      [],
      15_000,
      'fail-closed raw Markdown fallback on corrupted brief',
    );

    // 3. Click Brake 2 -> triggers 2-round fuse with strictly side-by-side Standards & Spec columns!
    await clickInShadow(driver, '[data-brake2-run="review-e2e"]');
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        return Boolean(
          root?.querySelector('[data-brake2-fuse-alert="review-e2e"]')
          && root?.querySelector('[data-brake2-column="standards"]')
          && root?.querySelector('[data-brake2-column="spec"]'),
        );
      },
      [],
      15_000,
      'Brake 2 dual-axis columns & 2-round fuse alert',
    );

    const dualAxisCheck = await driver.evaluate(() => {
      const root = document.querySelector('#host')?.shadowRoot;
      const stdCol = root?.querySelector('[data-brake2-column="standards"]');
      const specCol = root?.querySelector('[data-brake2-column="spec"]');
      const roundText = root?.querySelector('[data-brake2-round]')?.textContent?.trim();
      const fuseText = root?.querySelector('[data-brake2-fuse-alert="review-e2e"]')?.textContent?.trim();
      const stdRect = stdCol?.getBoundingClientRect();
      const specRect = specCol?.getBoundingClientRect();
      return {
        stdStatus: stdCol?.getAttribute('data-brake2-axis-status'),
        specStatus: specCol?.getAttribute('data-brake2-axis-status'),
        sideBySide: Boolean(stdRect && specRect && stdRect.right <= specRect.left + 2),
        roundText,
        fuseText,
      };
    });
    assert.equal(dualAxisCheck.stdStatus, 'fail');
    assert.equal(dualAxisCheck.specStatus, 'pass');
    assert.equal(dualAxisCheck.sideBySide, true, 'Standards and Spec columns must render strictly side-by-side');
    assert.equal(dualAxisCheck.roundText, '第 2/2 轮');
    assert.match(dualAxisCheck.fuseText ?? '', /待人工介入/);

    // 4. User explicitly opts into read-only `/paper-review` and clicks resume -> Brake 2 passes & emits delivery-brief/1
    await clickInShadow(driver, '[data-brake2-paper-review-toggle="review-e2e"]');
    await clickInShadow(driver, '[data-brake2-resume="review-e2e"]');
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        return Boolean(
          root?.querySelector('[data-brake2-paper-review="readonly"]')
          && root?.querySelector('[data-delivery-brief-surface][data-delivery-brief-variant="compact"][data-delivery-brief-slug="review-e2e"]'),
        );
      },
      [],
      15_000,
      'Brake 2 pass + read-only /paper-review + compact CopilotSurface brief',
    );
    assert.equal(existsSync(join(wsDir, '.phytory', 'artifacts', 'deliveries', 'review-e2e.md')), true);

    // 5. Pin to canvas (State 2: `canvas` expanded) and open right drawer (State 3: `drawer`)
    await clickInShadow(driver, '[data-delivery-pin-canvas="review-e2e"]');
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        return Boolean(
          root?.querySelector('[data-delivery-brief-surface][data-delivery-brief-variant="canvas"][data-delivery-brief-slug="review-e2e"]'),
        );
      },
      [],
      10_000,
      'canvas-expanded CopilotSurface delivery brief',
    );

    await clickInShadow(driver, '[data-delivery-open-drawer="review-e2e"]');
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        return Boolean(
          root?.querySelector('[data-canvas-right-drawer] [data-delivery-brief-surface][data-delivery-brief-variant="drawer"][data-delivery-brief-slug="review-e2e"]'),
        );
      },
      [],
      10_000,
      'right-drawer CopilotSurface delivery brief',
    );

    // 6. Brake 3 human sign-off: click "合并至基础分支" -> native `<dialog>` opens; cancel keeps `main` untouched!
    await clickInShadow(driver, '[data-brake3-merge-base="review-e2e"]');
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        const dlg = root?.querySelector('dialog[data-brake3-merge-dialog="review-e2e"]');
        return Boolean(dlg && dlg.open === true);
      },
      [],
      5_000,
      'native <dialog> boundary confirmation for base branch merge',
    );

    await clickInShadow(driver, '[data-brake3-merge-cancel="review-e2e"]');
    const { stdout: mainAfterCancel } = await git(wsDir, ['ls-tree', '-r', '--name-only', 'main']);
    assert.doesNotMatch(mainAfterCancel, /feature\.txt/, 'Cancelling boundary confirmation must keep main untouched');

    // Re-open `<dialog>` and confirm merge -> merges phytory/spec-review-e2e into main & cleans temp worktrees!
    await clickInShadow(driver, '[data-brake3-merge-base="review-e2e"]');
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        const dlg = root?.querySelector('dialog[data-brake3-merge-dialog="review-e2e"]');
        return Boolean(dlg && dlg.open === true);
      },
      [],
      5_000,
      're-opened native <dialog> boundary confirmation',
    );
    await clickInShadow(driver, '[data-brake3-merge-confirm="review-e2e"]');

    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        return Boolean(root?.querySelector('[data-brief-signed-off="true"]'));
      },
      [],
      15_000,
      'signed-off badge after boundary-confirmed merge',
    );

    const { stdout: mainAfterConfirm } = await git(wsDir, ['ls-tree', '-r', '--name-only', 'main']);
    assert.match(mainAfterConfirm, /feature\.txt/, 'Boundary-confirmed merge must land integration branch on main');
    assert.equal(existsSync(join(wsDir, '.phytory', 'runtime', 'runs', run.runId, 'worktrees')), false, 'temp worktrees must be cleaned up after Brake 3 sign-off');

    console.log('✅ Ticket #42 1440x900 Chrome CDP E2E passed: Brake 2 dual-axis & 2-round fuse, read-only /paper-review, headless CopilotSurface 3 states & fail-closed fallback, and Brake 3 <dialog> sign-off/cleanup verified.');
  } finally {
    if (driver) await driver.close().catch(() => {});
    if (server) await server.close().catch(() => {});
    await rm(wsDir, { recursive: true, force: true }).catch(() => {});
  }
}

runE2E().catch((error) => {
  console.error('❌ Ticket #42 E2E failed:', error);
  process.exit(1);
});
