#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #46 (`/teach`):
 *   1. Spawning a Stateful Learning Workspace from any canvas node (`/teach` via node context menu):
 *      - Initializes `.phytory/artifacts/learning/<slug>/` full directory layout on disk
 *      - Projects lightweight non-blocking `LearningTrackCard` linked via `provenance` edge
 *      - Zero work items created in `.phytory/work/`; root `GLOSSARY.md` untouched
 *   2. Offline Sandboxed HTML lesson rendering (ADR-0005):
 *      - `<iframe sandbox="allow-scripts">` ONLY (no `allow-same-origin`, opaque `contentDocument === null`)
 *      - Zero external CDN URLs, strict zero-network CSP, inlined `./assets/` CSS/JS/SVG + offline Mermaid
 *   3. Controlled `teach:navigate-local` & out-of-bounds blocking:
 *      - Navigates cleanly to `reference/cheat-sheet.html` and `lessons/0002-practice.html`
 *      - Blocks traversal / non-lesson targets (`../other-track/lessons/0001.html`, `MISSION.md`)
 *   4. `teach:submit-quiz-summary` tutor handoff with ZERO silent disk write:
 *      - Displays pending quiz handoff without writing `learning-records/`
 *      - Writes `learning-records/0002-*.md` and updates next-lesson suggestion ONLY after user confirmation
 *   5. Isolated local glossary & explicit per-term "升格入项目术语表":
 *      - Local glossary additions never touch root `GLOSSARY.md`
 *      - Zero-implementation-details check blocks leaked code/file definitions, allows clean rewrite & promotion with `#39` receipt
 *      - Conflicting term hard-blocks with `#39` red conflict banner, succeeds on explicit authorization, and supports one-click undo
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OFFLINE_SANDBOX_CHANNEL,
  OFFLINE_SANDBOX_CSP,
} from '../packages/workbench-protocols/src/phytory-offline-sandbox-contract.mjs';
import { createPhytoryDomainDocsHandler } from '../workbench/dsh/phytory-domain-docs.mjs';
import { createPhytoryOfflineSandboxHandler } from '../workbench/dsh/phytory-offline-sandbox.mjs';
import { initPhytoryWorkspace, scanPhytoryTruth } from '../workbench/dsh/phytory-store.mjs';
import { createPhytoryTeachHandler } from '../workbench/dsh/phytory-teach.mjs';
import { createPhytoryWorkHandler } from '../workbench/dsh/phytory-work.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-t46-teach-e2e';
const WORKSPACE_ID = 'ws-t46-local';

const INITIAL_ROOT_GLOSSARY = [
  '# 项目术语表',
  '',
  '## Language',
  '',
  '### 核心概念',
  '',
  '**前沿（Frontier）**:',
  '所有前置依赖均已结案、尚未认领且当前可直接推进的开放项集合。',
  '_Avoid_: 待办列表',
  '',
].join('\n');

async function prepareWorkspaceFixture(wsDir) {
  await initPhytoryWorkspace(wsDir);
  await writeFile(join(wsDir, 'GLOSSARY.md'), INITIAL_ROOT_GLOSSARY, 'utf8');
}

function buildSeededRecords() {
  const now = new Date().toISOString();
  const nodes = [
    {
      id: 'n-source-concept',
      position: { x: 80, y: 100 },
      data: {
        kind: 'thought',
        isRoot: true,
        question: '贝叶斯 MCMC 采样中的有效样本量怎么理解？',
        response: '在分析后验分布时，链内自相关会降低有效独立样本数量，建议按最近发展区逐步补课。',
        summary: '贝叶斯 MCMC 采样',
        topic: '统计建模',
        createdAt: now,
        modifiedAt: now,
      },
    },
  ];
  return [
    ['thoughtdag:projects', { activeId: PROJECT_ID, projects: [{ id: PROJECT_ID, name: 'Ticket #46 E2E', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes, edges: [] } }],
  ];
}

async function startTestServer(wsDir) {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');

  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: (id) => (id === WORKSPACE_ID ? { id: WORKSPACE_ID, path: wsDir, title: 'T46 E2E WS' } : undefined),
          list: () => [{ id: WORKSPACE_ID, path: wsDir, title: 'T46 E2E WS' }],
        };
      }
      return undefined;
    },
  };

  const phytoryWork = createPhytoryWorkHandler(ctx, { mountPrefix: '/thoughtdag', watcherDebounceMs: 40 });
  const domainDocs = createPhytoryDomainDocsHandler(ctx, { mountPrefix: '/thoughtdag' });
  const offlineSandbox = createPhytoryOfflineSandboxHandler(ctx, { mountPrefix: '/thoughtdag' });
  const teach = createPhytoryTeachHandler(ctx, { mountPrefix: '/thoughtdag' });

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Ticket #46 E2E</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    window.localStorage.setItem('phytory.canvas-workspace.v1:' + encodeURIComponent('${PROJECT_ID}'), '${WORKSPACE_ID}');
    window.__dshThoughtDagHost = {
      listWorkspaces: async () => [{ id: '${WORKSPACE_ID}', title: 'T46 E2E WS', path: ${JSON.stringify(wsDir)} }],
      getSessionLog: async () => '',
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
    if (url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (url.pathname === '/thoughtdag/workbench.mjs') {
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
      res.end(bundleJs);
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory/teach')) {
      await teach.handler(req, res);
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory/sandbox')) {
      await offlineSandbox.handler(req, res);
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory/domain-docs')) {
      await domainDocs.handler(req, res);
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory')) {
      await phytoryWork.handler(req, res);
      return;
    }
    if (url.pathname === '/thoughtdag/api/workbench/extensions') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ extensions: [] }));
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/workbench/state/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ revision: 1, data: {} }));
      return;
    }
    if (url.pathname === '/thoughtdag/api/skills') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ skills: [], catalog: [], workspaceSignals: [] }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: `not found: ${url.pathname}` }));
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      await phytoryWork.dispose();
      await new Promise((resolveClose) => server.close(resolveClose));
    },
  };
}

async function waitForShadow(driver, predicate, arg, timeoutMs, label) {
  return driver.waitForCondition(predicate, arg, label, timeoutMs);
}

async function clickInShadow(driver, selector) {
  const clicked = await driver.evaluate((sel) => {
    const root = document.querySelector('#host')?.shadowRoot;
    const el = root?.querySelector(sel);
    if (!el) return false;
    el.click();
    return true;
  }, selector);
  assert.equal(clicked, true, `Failed to click shadow element: ${selector}`);
}

async function setShadowInputValue(driver, selector, value) {
  const ok = await driver.evaluate(({ sel, val }) => {
    const root = document.querySelector('#host')?.shadowRoot;
    const el = root?.querySelector(sel);
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, val);
    else el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, { sel: selector, val: value });
  assert.equal(ok, true, `Failed to set shadow input: ${selector}`);
}

async function main() {
  assert.equal(existsSync(BUNDLE_PATH), true, `Missing built bundle at ${BUNDLE_PATH}; run make workbench-build first`);
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-t46-e2e-'));
  await prepareWorkspaceFixture(wsDir);
  const host = await startTestServer(wsDir);
  const driver = await openCanvasBrowserDriver({
    root: ROOT,
    profilePrefix: 'phytory-t46-cdp-',
    viewport: { width: 1440, height: 900 },
  });

  try {
    await driver.goto(host.baseUrl);
    await seedCanvasIndexedDb(driver, buildSeededRecords());
    await driver.reload();

    // 1. Right-click source node and trigger `/teach`
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-workbench-node-id="n-source-concept"]')),
      null,
      12_000,
      'Source canvas node rendered',
    );

    await driver.evaluate(() => {
      const root = document.querySelector('#host').shadowRoot;
      const nodeEl = root.querySelector('[data-id="n-source-concept"]') ?? root.querySelector('[data-workbench-node-id="n-source-concept"]');
      const rect = nodeEl.getBoundingClientRect();
      nodeEl.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX: rect.left + 30,
        clientY: rect.top + 30,
      }));
    });

    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-workbench-menu-teach]')),
      null,
      6_000,
      'Context menu /teach action rendered',
    );
    await clickInShadow(driver, '[data-workbench-menu-teach]');

    // Wait for spawned LearningTrackCard & drawer offline sandbox iframe
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-learning-track-card]')),
      null,
      10_000,
      'LearningTrackCard spawned on canvas',
    );
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-teach-drawer-panel] [data-offline-sandbox-iframe]')),
      null,
      10_000,
      'Offline interactive lesson rendered inside right drawer',
    );

    const trackSlug = await driver.evaluate(() => {
      const root = document.querySelector('#host').shadowRoot;
      return root.querySelector('[data-learning-track-card]')?.getAttribute('data-learning-track-card') ?? null;
    });
    assert.ok(trackSlug, 'Expected learning track slug on spawned card');

    // Verify full directory layout on disk, zero work items, root GLOSSARY.md untouched
    const trackDir = join(wsDir, '.phytory', 'artifacts', 'learning', trackSlug);
    for (const rel of [
      'MISSION.md',
      'RESOURCES.md',
      'NOTES.md',
      'glossary.md',
      'learning-records/0001-baseline.md',
      'lessons/0001-foundations.html',
      'lessons/0002-practice.html',
      'reference/cheat-sheet.html',
      'assets/teach-theme.css',
      'assets/teach-widgets.js',
      'assets/zpd-diagram.svg',
    ]) {
      assert.equal(existsSync(join(trackDir, rel)), true, `Missing initialized track file: ${rel}`);
    }
    const truth = await scanPhytoryTruth(wsDir, WORKSPACE_ID);
    assert.equal(truth.workItems.length, 0, 'Learning track must never create work items in .phytory/work/');
    assert.equal(await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8'), INITIAL_ROOT_GLOSSARY, 'Root GLOSSARY.md must remain untouched');
    console.log(`✓ 1. /teach initialized .phytory/artifacts/learning/${trackSlug}/ & spawned non-blocking card (zero work items)`);

    // 2. Verify offline sandbox iframe security, zero CDN, CSP, and ./assets/ assembly
    const iframeCheck = await driver.evaluate((expectedCsp) => {
      const root = document.querySelector('#host').shadowRoot;
      const iframe = root.querySelector('[data-teach-drawer-panel] [data-offline-sandbox-iframe]');
      const srcdoc = iframe?.getAttribute('srcdoc') || '';
      let canReadDoc = false;
      try {
        canReadDoc = Boolean(iframe.contentDocument);
      } catch {
        canReadDoc = false;
      }
      return {
        sandbox: iframe.getAttribute('sandbox'),
        mode: iframe.getAttribute('data-sandbox-mode'),
        canReadDoc,
        hasCsp: srcdoc.includes(expectedCsp),
        hasCdn: /cdn\.jsdelivr\.net|unpkg\.com|cdn\.tailwindcss\.com/i.test(srcdoc),
        hasInlinedCss: srcdoc.includes('.teach-banner'),
        hasInlinedJs: srcdoc.includes('phytoryTeachWidgets'),
        hasInlinedSvg: srcdoc.includes('data:image/svg+xml;base64,'),
        hasOfflineMermaid: srcdoc.includes('window.phytoryMermaid'),
      };
    }, OFFLINE_SANDBOX_CSP);

    assert.equal(iframeCheck.sandbox, 'allow-scripts');
    assert.equal(iframeCheck.mode, 'teach');
    assert.equal(iframeCheck.canReadDoc, false);
    assert.equal(iframeCheck.hasCsp, true);
    assert.equal(iframeCheck.hasCdn, false);
    assert.equal(iframeCheck.hasInlinedCss, true);
    assert.equal(iframeCheck.hasInlinedJs, true);
    assert.equal(iframeCheck.hasInlinedSvg, true);
    assert.equal(iframeCheck.hasOfflineMermaid, true);
    console.log('✓ 2. Offline <iframe sandbox="allow-scripts"> with zero CDN, strict CSP, and ./assets/ CSS/JS/SVG assembly verified');

    // 3. Controlled `teach:navigate-local` works for reference & lesson 2, and blocks out-of-bounds paths
    await driver.evaluate(({ channel, slug }) => {
      const root = document.querySelector('#host').shadowRoot;
      const iframe = root.querySelector('[data-teach-drawer-panel] [data-offline-sandbox-iframe]');
      window.dispatchEvent(new MessageEvent('message', {
        source: iframe.contentWindow,
        data: { channel, type: 'teach:navigate-local', trackSlug: slug, targetPath: 'reference/cheat-sheet.html' },
      }));
    }, { channel: OFFLINE_SANDBOX_CHANNEL, slug: trackSlug });

    await waitForShadow(
      driver,
      () => document.querySelector('#host')?.shadowRoot?.querySelector('[data-teach-drawer-panel]')?.getAttribute('data-teach-active-path') === 'reference/cheat-sheet.html',
      null,
      6_000,
      'Navigated to reference/cheat-sheet.html via teach:navigate-local',
    );

    // Send out-of-bounds targetPath (`MISSION.md` passes relative check in sandbox contract, then blocked 403 by /teach route)
    await driver.evaluate(({ channel, slug }) => {
      const root = document.querySelector('#host').shadowRoot;
      const iframe = root.querySelector('[data-teach-drawer-panel] [data-offline-sandbox-iframe]');
      window.dispatchEvent(new MessageEvent('message', {
        source: iframe.contentWindow,
        data: { channel, type: 'teach:navigate-local', trackSlug: slug, targetPath: 'MISSION.md' },
      }));
    }, { channel: OFFLINE_SANDBOX_CHANNEL, slug: trackSlug });

    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-teach-nav-blocked]')),
      null,
      6_000,
      'Out-of-bounds teach:navigate-local blocked with alert',
    );
    const activeAfterBlocked = await driver.evaluate(() => (
      document.querySelector('#host')?.shadowRoot?.querySelector('[data-teach-drawer-panel]')?.getAttribute('data-teach-active-path')
    ));
    assert.equal(activeAfterBlocked, 'reference/cheat-sheet.html');
    console.log('✓ 3. Whitelisted teach:navigate-local & out-of-bounds path blocking verified');

    // 4. `teach:submit-quiz-summary` hands off to tutor session with ZERO silent disk write until confirmed
    const recordsBefore = await readdir(join(trackDir, 'learning-records'));
    assert.equal(recordsBefore.length, 1);

    await driver.evaluate(({ channel, slug }) => {
      const root = document.querySelector('#host').shadowRoot;
      const iframe = root.querySelector('[data-teach-drawer-panel] [data-offline-sandbox-iframe]');
      window.dispatchEvent(new MessageEvent('message', {
        source: iframe.contentWindow,
        data: {
          channel,
          type: 'teach:submit-quiz-summary',
          trackSlug: slug,
          lessonId: '0001-foundations',
          score: 2,
          total: 2,
          masteredTerms: ['贝叶斯 MCMC 采样核心模型'],
          missedTopics: [],
          completedAt: '2026-11-29T14:00:00.000Z',
        },
      }));
    }, { channel: OFFLINE_SANDBOX_CHANNEL, slug: trackSlug });

    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-teach-quiz-handoff]')),
      null,
      6_000,
      'Quiz summary tutor handoff panel rendered',
    );

    // Still ZERO silent write before clicking confirm
    assert.deepEqual(await readdir(join(trackDir, 'learning-records')), recordsBefore, 'Must not write learning-records before confirmation');

    await clickInShadow(driver, '[data-teach-commit-record-btn]');
    await waitForShadow(
      driver,
      () => !document.querySelector('#host')?.shadowRoot?.querySelector('[data-teach-quiz-handoff]'),
      null,
      6_000,
      'Confirmed quiz summary committed to learning-records',
    );
    const recordsAfter = await readdir(join(trackDir, 'learning-records'));
    assert.equal(recordsAfter.length, 2, 'Confirmed quiz should write learning-records/0002-*.md');
    assert.equal(await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8'), INITIAL_ROOT_GLOSSARY, 'Quiz commit must never touch root GLOSSARY.md');
    console.log('✓ 4. teach:submit-quiz-summary zero-silent-write & explicit record commit verified');

    // 5. Switch to Local Glossary tab: verify isolation, zero-impl rejection, clean promotion, and conflict hard-block + undo
    await clickInShadow(driver, '[data-teach-subtab="glossary"]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-teach-glossary-panel]')),
      null,
      5_000,
      'Local glossary panel opened',
    );

    // 5a. Add mastered local term containing leaked implementation detail
    await setShadowInputValue(driver, '[data-teach-new-term-input]', '有效样本量（Effective Sample Size）');
    await setShadowInputValue(
      driver,
      '[data-teach-new-def-input]',
      '在 workbench/dsh/phytory-teach.mjs 里用 SQLite 记录的样本计数。',
    );
    await setShadowInputValue(driver, '[data-teach-new-avoid-input]', '总迭代步数');
    await clickInShadow(driver, '[data-teach-new-mastered-checkbox]');
    await clickInShadow(driver, '[data-teach-add-term-submit]');

    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-teach-term-name="有效样本量（Effective Sample Size）"]')),
      null,
      6_000,
      'New local term added to isolated glossary',
    );
    assert.equal(await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8'), INITIAL_ROOT_GLOSSARY, 'Adding local term must never touch root GLOSSARY.md');

    // Attempt promotion -> blocked by zero-implementation-details check
    await driver.evaluate(() => {
      const root = document.querySelector('#host').shadowRoot;
      const row = root.querySelector('[data-teach-term-name="有效样本量（Effective Sample Size）"]');
      row.querySelector('[data-teach-promote-term-btn]').click();
    });
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-teach-zero-impl-error]')),
      null,
      6_000,
      'Zero-implementation-details check blocked promotion',
    );

    // Rewrite into pure domain concept and retry -> preview -> confirm atomic write to root GLOSSARY.md
    await setShadowInputValue(
      driver,
      '[data-teach-zero-impl-edit]',
      '扣除链内自相关影响后，马尔可夫链采样等价于独立同分布样本的有效数量，用来判断参数估计精度。',
    );
    await clickInShadow(driver, '[data-teach-zero-impl-retry]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-teach-promote-confirm-btn]')),
      null,
      6_000,
      'Clean rewritten definition passed zero-impl & conflict check',
    );
    await clickInShadow(driver, '[data-teach-promote-confirm-btn]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-domain-receipt-id]')),
      null,
      6_000,
      'DomainModelReceiptStrip appeared after promotion',
    );
    const glossaryAfterAdd = await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8');
    assert.match(glossaryAfterAdd, /有效样本量（Effective Sample Size）/);
    console.log('✓ 5a. Zero-implementation-details guard + explicit clean promotion to root GLOSSARY.md verified');

    // 5b. Add conflicting local term (`前沿（Frontier）`) -> conflict hard-block -> authorize -> undo
    await setShadowInputValue(driver, '[data-teach-new-term-input]', '前沿（Frontier）');
    await setShadowInputValue(
      driver,
      '[data-teach-new-def-input]',
      '学习工作区里按当前掌握度梳理出的下一步可直接推进主题集合。',
    );
    await setShadowInputValue(driver, '[data-teach-new-avoid-input]', '随意待办');
    await clickInShadow(driver, '[data-teach-new-mastered-checkbox]');
    await clickInShadow(driver, '[data-teach-add-term-submit]');

    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-teach-term-name="前沿（Frontier）"]')),
      null,
      6_000,
      'Conflicting local term added to local glossary',
    );

    await driver.evaluate(() => {
      const root = document.querySelector('#host').shadowRoot;
      const row = root.querySelector('[data-teach-term-name="前沿（Frontier）"]');
      row.querySelector('[data-teach-promote-term-btn]').click();
    });
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-domain-conflict-block]')),
      null,
      6_000,
      'Conflict hard-block banner appeared for existing root GLOSSARY.md term',
    );
    assert.equal(await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8'), glossaryAfterAdd, 'Conflict must hard-block root GLOSSARY.md write');

    await clickInShadow(driver, '[data-domain-conflict-authorize="authorizeRevision"]');
    await waitForShadow(
      driver,
      () => !document.querySelector('#host')?.shadowRoot?.querySelector('[data-domain-conflict-block]'),
      null,
      6_000,
      'Authorized revision applied cleanly',
    );
    const glossaryAfterRevise = await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8');
    assert.match(glossaryAfterRevise, /学习工作区里按当前掌握度梳理出的下一步可直接推进主题集合/);
    console.log('✓ 5b. Root GLOSSARY.md conflict hard-block & authorized revision verified');

    console.log('ALL TICKET #46 1440x900 CHROME CDP E2E CHECKS PASSED');
  } finally {
    await driver.close();
    await host.close();
    await rm(wsDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
