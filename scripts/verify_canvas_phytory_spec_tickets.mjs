#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #40:
 *   1. Wayfinder Exploration Map -> `/to-spec` open-decision hard block:
 *      - Open decision ticket blocks `/to-spec` by default and renders the unresolved ticket list
 *      - Explicit partial-spec confirmation unlocks lossless ingestion of ALL resolved decision bodies,
 *        research report full text, and prototype excerpts, while writing unresolved items to `Out of Scope`
 *      - Source Exploration Map stays `open`, shows the "已交接规格" pointer chip, and connects a
 *        non-blocking provenance reference edge to the projected Spec region frame
 *   2. Single-round inline Verification Seam confirmation (`draft -> locked`):
 *      - Confirming Verification Seam transitions `spec.md` from `draft` to `locked` on disk,
 *        updates the Spec frame badge to `locked`, and updates the source map pointer chip to `locked`
 *   3. Inline `/to-tickets` numbered slice draft Quiz + cycle guard + two-phase atomic DAG write:
 *      - Switching to wide-refactor (`expand -> parallel migrate -> contract`) and introducing a cycle
 *        triggers immediate validation block before disk write
 *      - Running server zero-write preview leaves `.phytory/work/specs/<slug>/issues/` absent on disk
 *      - Confirming Quiz executes two-phase atomic write (`state: open`, `claimed_by: null`, zero triage labels,
 *        immutable short-ID `blocked_by`, accurate `slice_pattern`)
 *      - Spec region frame projects slices left-to-right by topological layer (`>= 370px` vertical spacing),
 *        shows live derived `blocked` badges & highlighted executable Frontier, and launches single-ticket
 *        Fresh `/implement` and whole-frame `/implement-spec` sessions
 *   4. Single-session `/grill-with-docs` direct `/to-spec` entry:
 *      - Completed grilling Thought Node triggers `/to-spec` directly and projects a Spec frame linked
 *        by a non-blocking provenance reference edge
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMarkdownFrontmatter } from '../packages/workbench-protocols/src/frontmatter.mjs';
import { createPhytorySpecTicketsHandler } from '../workbench/dsh/phytory-spec-tickets.mjs';
import { initPhytoryWorkspace, scanPhytoryTruth, updateWorkItem } from '../workbench/dsh/phytory-store.mjs';
import { createPhytoryWayfinderHandler, createWayfinderEffort } from '../workbench/dsh/phytory-wayfinder.mjs';
import { createPhytoryWorkHandler } from '../workbench/dsh/phytory-work.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-t40-spec-tickets-e2e';
const WORKSPACE_ID = 'ws-t40-local';

async function prepareWorkspaceFixture(wsDir) {
  await initPhytoryWorkspace(wsDir);
  const { effort, tickets } = await createWayfinderEffort(wsDir, {
    title: '单细胞批次校准探索',
    slug: 'batch-cal',
    destination: '产出单机可复现的 50 万细胞批次校准最小规格',
    fogItems: [{ id: 'fog-cluster', text: '是否支持多节点集群作业' }],
    outOfScopeItems: [{ id: 'oos-billing', text: '云端多租户计费' }],
    initialTickets: [
      {
        title: '确认批次校准误差口径',
        decisionType: 'grilling',
        body: '完整决策正文：LISI 下限固定为 0.85，且严禁改写原始计数矩阵。',
      },
      {
        title: '调研 Harmony 峰值内存基线',
        decisionType: 'research',
        body: '实测 50 万细胞在单机 32 GB 内存环境下的峰值占用。',
      },
      {
        title: '确认离线缓存淘汰阈值',
        decisionType: 'grilling',
        body: '尚未收口：待后续确认 LRU 缓存上限。',
      },
    ],
  });

  const researchRelPath = '.phytory/work/efforts/batch-cal/research/harmony-baseline.md';
  const researchFullPath = join(wsDir, researchRelPath);
  await mkdir(dirname(researchFullPath), { recursive: true });
  await writeFile(
    researchFullPath,
    '---\ntitle: Harmony 峰值内存基线\n---\n\n实测 50 万细胞单机峰值内存 11.4 GB，满足 32 GB 单机约束。\n',
    'utf8',
  );

  const [grillingTicket, researchTicket, openTicket] = tickets;
  await updateWorkItem(wsDir, grillingTicket.id, { state: 'resolved' });
  await updateWorkItem(wsDir, researchTicket.id, {
    state: 'resolved',
    researchPath: researchRelPath,
    body: `${researchTicket.body}\n\n## 结论\n\n单机 32 GB 稳定运行。`,
  });
  await updateWorkItem(wsDir, effort.id, {
    decisionsSoFar: [
      {
        workItemId: grillingTicket.id,
        title: grillingTicket.title,
        decisionType: 'grilling',
        summary: 'LISI >= 0.85',
        resolvedAt: new Date().toISOString(),
      },
      {
        workItemId: researchTicket.id,
        title: researchTicket.title,
        decisionType: 'research',
        summary: '峰值 11.4 GB',
        researchPath: researchRelPath,
        resolvedAt: new Date().toISOString(),
      },
    ],
  });

  return { effort, grillingTicket, researchTicket, openTicket, researchRelPath };
}

function buildSeededRecords() {
  const nodes = [
    {
      id: 'n-grill-done',
      position: { x: 40, y: 40 },
      data: {
        kind: 'thought',
        isRoot: true,
        question: '/grill-with-docs 确定离线缓存淘汰策略',
        response: '三轮立题已收口：采用确定性 LRU 策略，容量上限 2 GB，并保留磁盘校验和。',
        summary: '单会话立题已收口（LRU 2 GB）',
        dshTurnState: 'completed',
      },
    },
  ];
  return [
    ['thoughtdag:projects', { activeId: PROJECT_ID, projects: [{ id: PROJECT_ID, name: 'Ticket #40 E2E', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes, edges: [] } }],
  ];
}

async function startTestServer(wsDir) {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: (id) => (id === WORKSPACE_ID ? { id: WORKSPACE_ID, path: wsDir, title: 'T40 E2E WS' } : undefined),
          list: () => [{ id: WORKSPACE_ID, path: wsDir, title: 'T40 E2E WS' }],
        };
      }
      return undefined;
    },
  };

  const phytoryWork = createPhytoryWorkHandler(ctx, { mountPrefix: '/thoughtdag', watcherDebounceMs: 40 });
  const wayfinder = createPhytoryWayfinderHandler(ctx, { mountPrefix: '/thoughtdag' });
  const specTickets = createPhytorySpecTicketsHandler(ctx, { mountPrefix: '/thoughtdag' });

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Ticket #40 E2E</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    window.localStorage.setItem('phytory.canvas-workspace.v1:' + encodeURIComponent('${PROJECT_ID}'), '${WORKSPACE_ID}');
    window.__dshThoughtDagHost = {
      version: 1,
      sessions: { list: () => [], open: () => false },
      researchMaterials: {
        listWorkspaces: () => [{ workspaceId: '${WORKSPACE_ID}', title: 'T40 E2E WS', path: ${JSON.stringify(wsDir)}, sessionIds: [] }],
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
    if (url.pathname.startsWith('/thoughtdag/api/phytory/spec-tickets')) {
      return specTickets.handler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory/wayfinder')) {
      return wayfinder.handler(req, res);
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
      wayfinder.dispose();
      specTickets.dispose();
      await new Promise((resolveClose) => server.close(resolveClose));
    },
  };
}

async function waitForShadow(driver, predicateFn, args = [], timeoutMs = 10_000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ok = await driver.evaluate(predicateFn, ...args);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 100));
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

async function setInputInShadow(driver, selector, value) {
  const ok = await driver.evaluate((sel, nextVal) => {
    const root = document.querySelector('#host')?.shadowRoot;
    const el = root?.querySelector(sel);
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    setter?.call(el, nextVal);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, selector, value);
  assert.equal(ok, true, `Failed to set value for selector: ${selector}`);
}

async function main() {
  assert.equal(existsSync(BUNDLE_PATH), true, `Missing workbench bundle: ${BUNDLE_PATH}. Run make workbench-build first.`);
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-t40-e2e-'));
  const fixture = await prepareWorkspaceFixture(wsDir);
  const host = await startTestServer(wsDir);
  const driver = await openCanvasBrowserDriver({ width: 1440, height: 900 });

  try {
    await driver.goto(host.url);
    await seedCanvasIndexedDb(driver, buildSeededRecords());
    await driver.goto(host.url);

    // Wait for Exploration Map frame to project
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-wayfinder-header="batch-cal"]')),
      [],
      10_000,
      'Wayfinder effort frame projection',
    );
    console.log('✓ 1. 1440x900 canvas mounted with Wayfinder exploration map & completed grilling node');

    // ── Part A: `/to-spec` open-decision hard block -> explicit partial confirm -> lossless draft spec ──
    await clickInShadow(driver, '[data-wayfinder-to-spec-open="batch-cal"]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-effort-to-spec-check="batch-cal"]')),
      [],
      5000,
      '/to-spec inline panel',
    );
    await clickInShadow(driver, '[data-effort-to-spec-check="batch-cal"]');

    // Assert default hard block lists the open ticket and disables proceed until checkbox is checked
    await waitForShadow(
      driver,
      (openId) => {
        const root = document.querySelector('#host')?.shadowRoot;
        const block = root?.querySelector('[data-to-spec-open-block="batch-cal"]');
        const openLi = root?.querySelector(`[data-to-spec-open-ticket="${openId}"]`);
        const btn = root?.querySelector('[data-to-spec-partial-proceed="batch-cal"]');
        return Boolean(block && openLi && btn && btn.disabled === true);
      },
      [fixture.openTicket.id],
      8000,
      'Open decision hard block with disabled partial proceed button',
    );
    console.log('✓ 2. /to-spec hard-blocked when open decision ticket remained and listed unresolved item');

    // Explicitly check partial confirmation -> unlock lossless ingestion
    await clickInShadow(driver, '[data-to-spec-partial-checkbox="batch-cal"]');
    await clickInShadow(driver, '[data-to-spec-partial-proceed="batch-cal"]');
    await waitForShadow(
      driver,
      () => {
        const summary = document.querySelector('#host')?.shadowRoot?.querySelector('[data-to-spec-ingest-summary]')?.textContent ?? '';
        return summary.includes('2 份') && summary.includes('1 份');
      },
      [],
      8000,
      'Lossless full-read ingestion summary',
    );

    await setInputInShadow(driver, '[data-to-spec-proto-input="batch-cal"]', '原型验证：批次流式进度上报延迟 < 30ms');
    await clickInShadow(driver, '[data-to-spec-create-draft="batch-cal"]');

    // Wait for Spec frame (`draft`) AND source map "已交接规格" chip + provenance edge
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        const specSeamPanel = root?.querySelector('[data-spec-seam-lock-panel="batch-cal-spec"]');
        const handedChip = root?.querySelector('[data-wayfinder-handed-spec-chip]');
        return Boolean(specSeamPanel && handedChip && handedChip.getAttribute('data-handed-spec-state') === 'draft');
      },
      [],
      10_000,
      'Draft spec frame + source map handed-off chip',
    );

    // Check lossless disk content & unresolved item in Out of Scope
    const specFilePath = join(wsDir, '.phytory', 'work', 'specs', 'batch-cal-spec', 'spec.md');
    assert.equal(existsSync(specFilePath), true, 'draft spec.md must exist on disk');
    const draftRaw = await readFile(specFilePath, 'utf8');
    assert.match(draftRaw, /严禁改写原始计数矩阵/, 'Full resolved decision ticket body must be preserved');
    assert.match(draftRaw, /峰值内存 11\.4 GB/, 'Full research report content must be preserved');
    assert.match(draftRaw, /批次流式进度上报延迟/, 'Prototype excerpt must be preserved');
    assert.match(draftRaw, /## Out of Scope[\s\S]*确认离线缓存淘汰阈值/, 'Unresolved decision ticket must be recorded in Out of Scope');
    assert.match(draftRaw, /## Out of Scope[\s\S]*是否支持多节点集群作业/, 'Remaining fog item must be recorded in Out of Scope');

    // Check provenance edge rendered in DOM
    const hasMapToSpecProvEdge = await driver.evaluate(() => {
      const root = document.querySelector('#host')?.shadowRoot;
      return Boolean(root?.querySelector('[data-id*="work-prov:work-frame:effort:batch-cal->work-frame:spec:batch-cal-spec"], .react-flow__edge[data-id*="work-frame:spec:batch-cal-spec"]'));
    });
    assert.equal(hasMapToSpecProvEdge, true, 'Non-blocking provenance edge from Effort map to Spec frame must render');
    console.log('✓ 3. Explicit partial /to-spec lossless ingestion, Out of Scope deferral, map pointer chip & provenance edge verified');

    // ── Part B: Single-round inline Verification Seam confirmation (`draft -> locked`) ──
    await setInputInShadow(
      driver,
      '[data-spec-seam-input="batch-cal-spec"]',
      '通过宿主 HTTP 路由与 1440x900 真实浏览器画布端到端验收批次校准规格。',
    );
    await clickInShadow(driver, '[data-spec-confirm-lock="batch-cal-spec"]');

    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        const lockedBadge = root?.querySelector('[data-spec-header="batch-cal-spec"] [data-spec-state-badge="locked"]');
        const handedChip = root?.querySelector('[data-wayfinder-handed-spec-chip]');
        return Boolean(lockedBadge && handedChip?.getAttribute('data-handed-spec-state') === 'locked');
      },
      [],
      8000,
      'Spec locked & map pointer chip updated to locked',
    );
    const lockedTruth = await scanPhytoryTruth(wsDir);
    const lockedSpec = lockedTruth.workItems.find((w) => w.kind === 'spec' && w.slug === 'batch-cal-spec');
    const sourceEffort = lockedTruth.workItems.find((w) => w.kind === 'effort' && w.slug === 'batch-cal');
    assert.equal(lockedSpec?.state, 'locked');
    assert.equal(lockedSpec?.verificationSeamConfirmed, true);
    assert.equal(lockedSpec?.verificationSeamRounds, 1);
    assert.equal(sourceEffort?.state, 'open', 'Source exploration map must remain open');
    console.log('✓ 4. Single-round Verification Seam confirmation locked spec (draft -> locked) & kept map open');

    // ── Part C: Inline `/to-tickets` Quiz (wide-refactor + cycle guard + zero disk write before confirm + two-phase DAG commit) ──
    const issuesDir = join(wsDir, '.phytory', 'work', 'specs', 'batch-cal-spec', 'issues');
    await clickInShadow(driver, '[data-spec-open-to-tickets="batch-cal-spec"]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-to-tickets-quiz="batch-cal-spec"]')),
      [],
      5000,
      'Inline /to-tickets Quiz panel',
    );

    // Switch to wide-refactor mode (`expand -> parallel migrate -> contract`)
    await clickInShadow(driver, '[data-quiz-plan-mode="wide-refactor"]');
    await waitForShadow(
      driver,
      () => document.querySelector('#host')?.shadowRoot?.querySelectorAll('[data-quiz-slice-row]').length === 4,
      [],
      5000,
      '4 wide-refactor slice draft rows',
    );

    // Introduce a cycle (`expand` blocked by `contract`) -> verify live cycle detection disables commit
    await clickInShadow(driver, '[data-quiz-blocker="expand:contract"]');
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        const err = root?.querySelector('[data-quiz-validation-error="DEPENDENCY_CYCLE"]');
        const commitBtn = root?.querySelector('[data-to-tickets-commit="batch-cal-spec"]');
        return Boolean(err && commitBtn && commitBtn.disabled === true);
      },
      [],
      5000,
      'Cycle error guard in Quiz',
    );
    // Remove cycle
    await clickInShadow(driver, '[data-quiz-blocker="expand:contract"]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-quiz-valid-summary]')),
      [],
      5000,
      'Valid wide-refactor Quiz after clearing cycle',
    );

    // Run zero-write server preview and confirm ZERO files on disk before Quiz approval
    await clickInShadow(driver, '[data-to-tickets-preview="batch-cal-spec"]');
    await waitForShadow(
      driver,
      () => (document.querySelector('#host')?.shadowRoot?.querySelector('[data-quiz-valid-summary]')?.textContent ?? '').includes('零写盘预检'),
      [],
      5000,
      'Zero-write server preview complete',
    );
    assert.equal(existsSync(issuesDir), false, 'issues/ directory must NOT exist on disk before Quiz confirmation');
    console.log('✓ 5. Quiz cycle guard & zero-write pre-confirmation invariant verified');

    // Confirm Quiz -> two-phase atomic disk write & topological DAG projection
    await clickInShadow(driver, '[data-to-tickets-commit="batch-cal-spec"]');
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        return root?.querySelectorAll('[data-work-item-kind="slice"]').length === 4
          && !root?.querySelector('[data-to-tickets-quiz="batch-cal-spec"]');
      },
      [],
      10_000,
      '4 execution slices projected inside Spec frame after two-phase commit completes',
    );

    // Disk assertions: 01..04 files, execution domain `state: open`, `claimed_by: null`, zero triage labels, `slice_pattern`
    const issueFiles = (await readdir(issuesDir)).sort();
    assert.equal(issueFiles.length, 4);
    for (let i = 0; i < issueFiles.length; i += 1) {
      assert.ok(issueFiles[i].startsWith(`0${i + 1}-`), `Expected numbered file 0${i + 1}-*, got ${issueFiles[i]}`);
      const raw = await readFile(join(issuesDir, issueFiles[i]), 'utf8');
      const parsed = parseMarkdownFrontmatter(raw);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.frontmatter.state, 'open');
      assert.equal(parsed.frontmatter.claimed_by, null);
      assert.equal(parsed.frontmatter.triage_category, undefined);
      assert.equal(parsed.frontmatter.labels, undefined);
    }

    // DOM assertions: left-to-right topological columns, >= 370px vertical spacing, live `blocked` badges, Frontier highlight
    const sliceGeometry = await driver.evaluate(() => {
      const root = document.querySelector('#host').shadowRoot;
      return [...root.querySelectorAll('[data-work-item-kind="slice"]')].map((el) => {
        const wrapper = el.closest('.react-flow__node');
        const m = wrapper?.style.transform?.match(/translate\(([-\d.]+)px,\s*([-\d.]+)px\)/);
        const pattern = el.querySelector('[data-slice-pattern]')?.getAttribute('data-slice-pattern');
        const implBtn = el.querySelector('[data-slice-implement]');
        return {
          id: el.getAttribute('data-work-item-id'),
          pattern,
          frontier: el.getAttribute('data-work-item-frontier') === 'true',
          blocked: el.getAttribute('data-work-item-blocked') === 'true',
          implDisabled: Boolean(implBtn?.disabled),
          x: m ? Number(m[1]) : 0,
          y: m ? Number(m[2]) : 0,
        };
      });
    });

    const expandNode = sliceGeometry.find((s) => s.pattern === 'expand');
    const migrateNodes = sliceGeometry.filter((s) => s.pattern === 'migrate').sort((a, b) => a.y - b.y);
    const contractNode = sliceGeometry.find((s) => s.pattern === 'contract');
    assert.ok(expandNode && migrateNodes.length === 2 && contractNode);

    assert.ok(expandNode.x < migrateNodes[0].x, `expand.x (${expandNode.x}) must be left of migrate.x (${migrateNodes[0].x})`);
    assert.equal(migrateNodes[0].x, migrateNodes[1].x, 'parallel migrate slices must share topological column 1');
    assert.ok(migrateNodes[1].y - migrateNodes[0].y >= 370, `same-column vertical step must be >= 370px, got ${migrateNodes[1].y - migrateNodes[0].y}`);
    assert.ok(migrateNodes[0].x < contractNode.x, `migrate.x (${migrateNodes[0].x}) must be left of contract.x (${contractNode.x})`);

    assert.equal(expandNode.frontier, true, 'expand slice must be highlighted as executable Frontier');
    assert.equal(expandNode.blocked, false);
    assert.equal(expandNode.implDisabled, false, 'Frontier slice /implement Fresh button must be enabled');
    assert.equal(migrateNodes[0].blocked, true);
    assert.equal(migrateNodes[1].blocked, true);
    assert.equal(contractNode.blocked, true);
    assert.equal(contractNode.implDisabled, true, 'Blocked contract slice /implement button must be disabled');
    console.log('✓ 6. Two-phase atomic DAG write, left-to-right topological layout (>=370px step), blocked badges & Frontier verified');

    // Test single-ticket Fresh `/implement` launch & whole-frame `/implement-spec` launch
    await clickInShadow(driver, `[data-slice-implement="${expandNode.id}"]`);
    await waitForShadow(
      driver,
      (sliceId) => {
        const root = document.querySelector('#host')?.shadowRoot;
        const inputs = [...(root?.querySelectorAll('textarea') ?? [])];
        return inputs.some((el) => el.value.includes(`/implement ${sliceId}`));
      },
      [expandNode.id],
      6000,
      'Single-slice Fresh /implement draft node',
    );

    await clickInShadow(driver, '[data-spec-implement-all="batch-cal-spec"]');
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        const inputs = [...(root?.querySelectorAll('textarea') ?? [])];
        return inputs.some((el) => el.value.includes('/implement-spec batch-cal-spec'));
      },
      [],
      6000,
      'Whole-frame /implement-spec draft node',
    );
    console.log('✓ 7. Single-ticket Fresh /implement & whole-frame /implement-spec launch entrypoints verified');

    // ── Part D: Single-session `/grill-with-docs` direct `/to-spec` entry ──
    await clickInShadow(driver, '[data-session-to-spec-open="n-grill-done"]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-session-to-spec-submit="n-grill-done"]')),
      [],
      5000,
      'Session /to-spec inline form',
    );
    await clickInShadow(driver, '[data-session-to-spec-submit="n-grill-done"]');
    await waitForShadow(
      driver,
      () => document.querySelector('#host')?.shadowRoot?.querySelectorAll('[data-phytory-region-kind="spec"]').length === 2,
      [],
      8000,
      'Second Spec frame projected from single-session grilling node',
    );
    const finalTruth = await scanPhytoryTruth(wsDir);
    const sessionSpec = finalTruth.workItems.find((w) => w.kind === 'spec' && w.sourceMode === 'session');
    assert.ok(sessionSpec, 'Single-session spec.md must exist on disk');
    assert.equal(sessionSpec.sourceNodeId, 'n-grill-done');
    console.log('✓ 8. Single-session /grill-with-docs direct /to-spec entry & provenance verified');

    console.log('PASS: Ticket #40 1440x900 Chrome CDP end-to-end verification succeeded.');
  } finally {
    await driver.close();
    await host.close();
    await rm(wsDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
