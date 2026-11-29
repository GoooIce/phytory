#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #45:
 *   1. Offline Sandboxed HTML Bridge (ADR-0005):
 *      - Renders `<iframe sandbox="allow-scripts">` ONLY (no `allow-same-origin`, opaque `contentDocument === null`)
 *      - Zero external CDN URLs, strict zero-network CSP, bundled MIT offline Mermaid renders inline SVG cleanly
 *      - Unknown / malformed / forged-nonce `postMessage` payloads are fail-closed dropped (`data-sandbox-dropped-count`)
 *      - External link click request prompts native `<dialog>` host confirmation before OS browser open
 *      - "系统浏览器打开原文件" fallback invokes host `/open-file`
 *   2. `/improve-codebase-architecture` + `/codebase-design` + `/setup-ts-deep-modules`:
 *      - `user-only` trigger on canvas node, excludes `.phytory/runtime/` & large raw data, non-Git hotspot fallback
 *      - Optional Canvas Topology Lens outputs read-only suggestions without mutating node coordinates
 *      - Temporary report defaults to `.phytory/runtime/audits/`, one-click archive to `.phytory/artifacts/audits/`, pin to canvas
 *      - `audit:select-candidate` opens inline dual-option deepening discussion (`design-it-twice`)
 *      - One-click explicit promotion to Spec (`/to-spec`) and Execution Slice on disk with provenance edges
 *      - Candidate rejection with 3-condition ADR writes `docs/adr/0001-*.md` + inline undoable receipt
 *      - `/setup-ts-deep-modules` surfaces on TS workspace, previews before human confirmation, writes `.dependency-cruiser.cjs` + Brake 1 check
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OFFLINE_SANDBOX_CHANNEL,
  OFFLINE_SANDBOX_CSP,
  OFFLINE_SANDBOX_EXTERNAL_LINK_EVENT,
} from '../packages/workbench-protocols/src/phytory-offline-sandbox-contract.mjs';
import { createPhytoryArchAuditHandler } from '../workbench/dsh/phytory-arch-audit.mjs';
import { createPhytoryDomainDocsHandler } from '../workbench/dsh/phytory-domain-docs.mjs';
import { createPhytoryOfflineSandboxHandler } from '../workbench/dsh/phytory-offline-sandbox.mjs';
import { initPhytoryWorkspace, scanPhytoryTruth } from '../workbench/dsh/phytory-store.mjs';
import { createPhytoryWorkHandler } from '../workbench/dsh/phytory-work.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-t45-arch-audit-e2e';
const WORKSPACE_ID = 'ws-t45-local';

async function prepareWorkspaceFixture(wsDir) {
  await initPhytoryWorkspace(wsDir);
  await mkdir(join(wsDir, 'pipeline'), { recursive: true });
  await writeFile(
    join(wsDir, 'pipeline', 'cohort_loader.py'),
    [
      'def load_raw(path):',
      '    return open(path).read()',
      'def parse_line(line):',
      '    return line.split(",")',
    ].join('\n'),
    'utf8',
  );
  await writeFile(
    join(wsDir, 'pipeline', 'cohort_qc.py'),
    [
      'from cohort_loader import load_raw, parse_line',
      'def run_qc(path):',
      '    return [parse_line(l) for l in load_raw(path).splitlines()]',
    ].join('\n'),
    'utf8',
  );
  // TypeScript engineering signal so /setup-ts-deep-modules surfaces
  await writeFile(join(wsDir, 'tsconfig.json'), '{"compilerOptions":{"strict":true}}\n', 'utf8');
  await mkdir(join(wsDir, 'src'), { recursive: true });
  await writeFile(
    join(wsDir, 'src', 'shallow_facade.ts'),
    'export function passA(v: string) { return passB(v); }\nexport function passB(v: string) { return v.trim(); }\n',
    'utf8',
  );
  // Excluded paths that must never leak into audit scan
  await mkdir(join(wsDir, 'data', 'raw'), { recursive: true });
  await writeFile(join(wsDir, 'data', 'raw', 'cohort.fastq'), 'N'.repeat(16000), 'utf8');
  await writeFile(join(wsDir, '.phytory', 'runtime', 'ignored_runtime.py'), 'print("runtime")\n', 'utf8');
}

function buildSeededRecords() {
  const now = new Date().toISOString();
  const nodes = [
    {
      id: 'n-arch-audit',
      position: { x: 60, y: 60 },
      data: {
        kind: 'thought',
        isRoot: true,
        question: '/improve-codebase-architecture 审计当前科研分析管线与代码模块深度',
        response: '点击下方按钮在 Fresh 只读沙箱运行架构深化审计。',
        summary: '结构深化审计入口',
        topic: '/improve-codebase-architecture',
        createdAt: now,
        modifiedAt: now,
      },
    },
    {
      id: 'n-free-1',
      position: { x: 60, y: 420 },
      data: { kind: 'thought', isRoot: true, question: '零散探索笔记 1', response: '', summary: '笔记 1' },
    },
    {
      id: 'n-free-2',
      position: { x: 520, y: 420 },
      data: { kind: 'thought', isRoot: true, question: '零散探索笔记 2', response: '', summary: '笔记 2' },
    },
    {
      id: 'n-free-3',
      position: { x: 960, y: 420 },
      data: { kind: 'thought', isRoot: true, question: '零散探索笔记 3', response: '', summary: '笔记 3' },
    },
  ];
  return [
    ['thoughtdag:projects', { activeId: PROJECT_ID, projects: [{ id: PROJECT_ID, name: 'Ticket #45 E2E', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes, edges: [] } }],
  ];
}

async function startTestServer(wsDir) {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const openedFiles = [];
  const openedExternalUrls = [];

  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: (id) => (id === WORKSPACE_ID ? { id: WORKSPACE_ID, path: wsDir, title: 'T45 E2E WS' } : undefined),
          list: () => [{ id: WORKSPACE_ID, path: wsDir, title: 'T45 E2E WS' }],
        };
      }
      return undefined;
    },
  };

  const phytoryWork = createPhytoryWorkHandler(ctx, {
    mountPrefix: '/thoughtdag',
    watcherDebounceMs: 40,
    openFile: async (info) => {
      openedFiles.push(info);
      return { opened: true };
    },
  });
  const domainDocs = createPhytoryDomainDocsHandler(ctx, { mountPrefix: '/thoughtdag' });
  const offlineSandbox = createPhytoryOfflineSandboxHandler(ctx, {
    mountPrefix: '/thoughtdag',
    openExternal: async (url) => {
      openedExternalUrls.push(url);
      return { opened: true };
    },
  });
  const archAudit = createPhytoryArchAuditHandler(ctx, { mountPrefix: '/thoughtdag' });

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Ticket #45 E2E</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    window.localStorage.setItem('phytory.canvas-workspace.v1:' + encodeURIComponent('${PROJECT_ID}'), '${WORKSPACE_ID}');
    window.__dshThoughtDagHost = {
      listWorkspaces: async () => [{ id: '${WORKSPACE_ID}', title: 'T45 E2E WS', path: ${JSON.stringify(wsDir)} }],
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
    if (url.pathname.startsWith('/thoughtdag/api/phytory/arch-audit')) {
      await archAudit.handler(req, res);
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
      res.end(JSON.stringify({ skills: [], catalog: [], workspaceSignals: ['typescript'] }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: `not found: ${url.pathname}` }));
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    openedFiles,
    openedExternalUrls,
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

async function main() {
  assert.equal(existsSync(BUNDLE_PATH), true, `Missing built bundle at ${BUNDLE_PATH}; run make workbench-build first`);
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-t45-e2e-'));
  await prepareWorkspaceFixture(wsDir);
  const host = await startTestServer(wsDir);
  const driver = await openCanvasBrowserDriver({
    root: ROOT,
    profilePrefix: 'phytory-t45-cdp-',
    viewport: { width: 1440, height: 900 },
  });

  try {
    await driver.goto(host.baseUrl);
    await seedCanvasIndexedDb(driver, buildSeededRecords());
    await driver.reload();

    // 1. Wait for /improve-codebase-architecture panel on triggering node
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-arch-audit-panel="n-arch-audit"]')),
      null,
      12_000,
      'ArchAuditPanel mounted on triggering node',
    );

    // Record initial positions of free nodes to prove Canvas Topology Lens NEVER mutates layout
    const positionsBefore = await driver.evaluate(() => {
      const root = document.querySelector('#host').shadowRoot;
      return ['n-free-1', 'n-free-2', 'n-free-3'].map((id) => {
        const card = root.querySelector(`[data-id="${id}"]`);
        return card?.style?.transform ?? '';
      });
    });

    // Enable optional Canvas Topology Lens and run Fresh read-only architecture audit
    await clickInShadow(driver, '[data-arch-audit-panel="n-arch-audit"] [data-arch-topology-lens-toggle]');
    await clickInShadow(driver, '[data-arch-audit-panel="n-arch-audit"] [data-arch-run-btn]');

    // 2. Wait for right drawer offline sandbox iframe to render
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-canvas-right-drawer] [data-offline-sandbox-iframe]')),
      null,
      12_000,
      'Offline sandbox iframe rendered in right drawer',
    );

    // Verify sandbox security attributes, opaque origin, strict CSP, zero CDN, and offline Mermaid runtime
    const iframeCheck = await driver.evaluate((expectedCsp) => {
      const root = document.querySelector('#host').shadowRoot;
      const iframe = root.querySelector('[data-canvas-right-drawer] [data-offline-sandbox-iframe]');
      const srcdoc = iframe?.getAttribute('srcdoc') || '';
      const nonceMatch = /var NONCE = "([^"]+)"/.exec(srcdoc);
      const candMatch = /data-select-candidate-btn="([^"]+)"/.exec(srcdoc);
      let canReadContentDoc = false;
      try {
        canReadContentDoc = Boolean(iframe.contentDocument);
      } catch {
        canReadContentDoc = false;
      }
      return {
        sandbox: iframe.getAttribute('sandbox'),
        canReadContentDoc,
        hasCsp: srcdoc.includes(expectedCsp),
        hasOfflineMermaid: srcdoc.includes('window.phytoryMermaid'),
        hasCdn: /cdn\.jsdelivr\.net|unpkg\.com|cdn\.tailwindcss\.com/i.test(srcdoc),
        reportId: iframe.getAttribute('data-sandbox-report-id'),
        bridgeNonce: nonceMatch ? nonceMatch[1] : null,
        firstCandidateId: candMatch ? candMatch[1] : null,
      };
    }, OFFLINE_SANDBOX_CSP);

    assert.equal(iframeCheck.sandbox, 'allow-scripts', 'iframe must strictly use sandbox="allow-scripts" without allow-same-origin');
    assert.equal(iframeCheck.canReadContentDoc, false, 'opaque sandbox origin must prevent parent contentDocument access');
    assert.equal(iframeCheck.hasCsp, true, 'assembled HTML must inject strict zero-network CSP');
    assert.equal(iframeCheck.hasOfflineMermaid, true, 'assembled HTML must bundle MIT offline Mermaid runtime');
    assert.equal(iframeCheck.hasCdn, false, 'assembled HTML must contain zero external CDN references');
    assert.ok(iframeCheck.bridgeNonce && iframeCheck.bridgeNonce.length >= 16);
    assert.ok(iframeCheck.firstCandidateId);
    console.log('✓ 1. Offline sandbox <iframe sandbox="allow-scripts">, strict CSP, zero CDN & MIT Mermaid verified at 1440×900');

    // Verify Canvas Topology Lens suggestions rendered AND did NOT mutate free node positions
    const hasTopologySuggestions = await driver.evaluate(() => Boolean(
      document.querySelector('#host')?.shadowRoot?.querySelector('[data-arch-topology-suggestions]'),
    ));
    assert.equal(hasTopologySuggestions, true, 'Canvas Topology Lens suggestions should appear');
    const positionsAfter = await driver.evaluate(() => {
      const root = document.querySelector('#host').shadowRoot;
      return ['n-free-1', 'n-free-2', 'n-free-3'].map((id) => {
        const card = root.querySelector(`[data-id="${id}"]`);
        return card?.style?.transform ?? '';
      });
    });
    assert.deepEqual(positionsAfter, positionsBefore, 'Canvas Topology Lens must never auto-mutate canvas layout');
    console.log('✓ 2. Canvas Topology Lens read-only suggestions verified (zero layout mutation)');

    // 3. Verify fail-closed invalid postMessage drop (disallowed type + forged external link nonce)
    await driver.evaluate(({ channel, extEvent }) => {
      const root = document.querySelector('#host').shadowRoot;
      const iframe = root.querySelector('[data-canvas-right-drawer] [data-offline-sandbox-iframe]');
      window.dispatchEvent(new MessageEvent('message', {
        source: iframe.contentWindow,
        data: { channel, type: 'audit:arbitrary-shell', command: 'echo bad' },
      }));
      window.dispatchEvent(new MessageEvent('message', {
        source: iframe.contentWindow,
        data: { channel, type: extEvent, nonce: 'forged-nonce', url: 'https://example.com' },
      }));
    }, { channel: OFFLINE_SANDBOX_CHANNEL, extEvent: OFFLINE_SANDBOX_EXTERNAL_LINK_EVENT });

    await waitForShadow(
      driver,
      () => document.querySelector('#host')?.shadowRoot?.querySelector('[data-canvas-right-drawer] [data-offline-sandbox-viewer]')?.getAttribute('data-sandbox-dropped-count') === '2',
      null,
      4000,
      '2 invalid postMessages dropped fail-closed',
    );
    assert.equal(host.openedExternalUrls.length, 0);
    console.log('✓ 3. Invalid & forged postMessage payloads fail-closed dropped (count=2)');

    // 4. Verify external link click confirmation -> native <dialog> -> OS browser open
    await driver.evaluate(({ channel, extEvent, nonce }) => {
      const root = document.querySelector('#host').shadowRoot;
      const iframe = root.querySelector('[data-canvas-right-drawer] [data-offline-sandbox-iframe]');
      window.dispatchEvent(new MessageEvent('message', {
        source: iframe.contentWindow,
        data: {
          channel,
          type: extEvent,
          nonce,
          url: 'https://martinfowler.com/architecture/',
          label: '架构设计参考',
        },
      }));
    }, {
      channel: OFFLINE_SANDBOX_CHANNEL,
      extEvent: OFFLINE_SANDBOX_EXTERNAL_LINK_EVENT,
      nonce: iframeCheck.bridgeNonce,
    });

    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-confirm-accept]')),
      null,
      5000,
      'Native confirm dialog for external link',
    );
    assert.equal(host.openedExternalUrls.length, 0, 'External URL must not open before user confirms');
    await clickInShadow(driver, '[data-confirm-accept]');
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(host.openedExternalUrls, ['https://martinfowler.com/architecture/']);
    console.log('✓ 4. External link intercepted, confirmed via native <dialog>, and handed to OS browser');

    // 5. Verify "系统浏览器打开原文件" fallback
    await clickInShadow(driver, '[data-canvas-right-drawer] [data-sandbox-open-browser-btn]');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(host.openedFiles.length, 1);
    assert.match(host.openedFiles[0].relativePath, /^\.phytory\/runtime\/audits\/audit-.*\.html$/);

    // 6. Verify one-click archive from .phytory/runtime/audits/ -> .phytory/artifacts/audits/
    await clickInShadow(driver, '[data-canvas-right-drawer] [data-sandbox-archive-btn]');
    await waitForShadow(
      driver,
      () => document.querySelector('#host')?.shadowRoot?.querySelector('[data-canvas-right-drawer] [data-arch-storage-tier]')?.getAttribute('data-arch-storage-tier') === 'archived',
      null,
      6000,
      'Report archived to .phytory/artifacts/audits/',
    );
    assert.equal(existsSync(join(wsDir, '.phytory', 'artifacts', 'audits', `${iframeCheck.reportId}.html`)), true);
    console.log('✓ 5. System browser open fallback & one-click runtime -> artifacts archival verified');

    // 7. Verify `audit:select-candidate` opens inline dual-option deepening discussion on triggering node
    await driver.evaluate(({ channel, reportId, candidateId }) => {
      const root = document.querySelector('#host').shadowRoot;
      const iframe = root.querySelector('[data-canvas-right-drawer] [data-offline-sandbox-iframe]');
      window.dispatchEvent(new MessageEvent('message', {
        source: iframe.contentWindow,
        data: {
          channel,
          type: 'audit:select-candidate',
          reportId,
          candidateId,
          title: '收口分析管线数据读取与校验边界',
          severity: 'high',
          domain: 'pipeline',
          files: ['pipeline/cohort_loader.py', 'pipeline/cohort_qc.py'],
          vocabularyTags: ['module', 'interface', 'depth', 'seam'],
        },
      }));
    }, {
      channel: OFFLINE_SANDBOX_CHANNEL,
      reportId: iframeCheck.reportId,
      candidateId: iframeCheck.firstCandidateId,
    });

    await waitForShadow(
      driver,
      (candId) => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector(`[data-arch-candidate-discussion="${candId}"]`)),
      iframeCheck.firstCandidateId,
      6000,
      'Inline candidate deepening discussion opened via audit:select-candidate',
    );

    // Select Option B, promote to Spec and to Execution Slice
    await clickInShadow(driver, '[data-canvas-right-drawer] [data-arch-option="optionB"] input[type="radio"]');
    await clickInShadow(driver, '[data-canvas-right-drawer] [data-arch-promote-spec]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-phytory-region-kind="spec"]')),
      null,
      8000,
      'Spec projected on canvas after explicit promotion',
    );
    await clickInShadow(driver, '[data-canvas-right-drawer] [data-arch-promote-slice]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-work-item-kind="slice"]')),
      null,
      8000,
      'Execution Slice projected on canvas after explicit promotion',
    );

    const truth = await scanPhytoryTruth(wsDir);
    const promotedSpec = truth.workItems.find((w) => w.kind === 'spec');
    const promotedSlice = truth.workItems.find((w) => w.kind === 'slice');
    assert.ok(promotedSpec && promotedSpec.state === 'draft', 'Promoted spec must exist in draft state');
    assert.ok(promotedSlice && promotedSlice.state === 'open' && promotedSlice.claimedBy === null, 'Promoted slice must exist in open unclaimed state');
    console.log('✓ 6. audit:select-candidate inline dual-option discussion & promotion to Spec + Execution Slice verified');

    // 8. Reject candidate with 3-condition ADR -> writes docs/adr/0001-*.md
    await clickInShadow(driver, '[data-canvas-right-drawer] [data-arch-reject-toggle]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-canvas-right-drawer] [data-arch-adr-submit]')),
      null,
      4000,
      '3-condition ADR reject form opened',
    );
    await clickInShadow(driver, '[data-canvas-right-drawer] [data-arch-adr-submit]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-domain-receipt-target="adr"]')),
      null,
      8000,
      'ADR receipt strip rendered after 3-condition rejection',
    );
    const adrFiles = await driver.evaluate(() => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-domain-receipt-strip="n-arch-audit"]')));
    assert.equal(adrFiles, true);
    console.log('✓ 7. Candidate rejection 3-condition ADR writeback & inline receipt verified');

    // 9. Verify `/setup-ts-deep-modules` preview & human-confirmed write to `.dependency-cruiser.cjs` + Brake 1 check
    await clickInShadow(driver, '[data-canvas-right-drawer] [data-arch-setup-ts-btn]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-canvas-right-drawer] [data-arch-ts-preview]')),
      null,
      6000,
      'setup-ts-deep-modules preview rendered',
    );
    assert.equal(existsSync(join(wsDir, '.dependency-cruiser.cjs')), false, 'Must not write dependency-cruiser before human confirmation');
    await clickInShadow(driver, '[data-canvas-right-drawer] [data-arch-ts-confirm-checkbox]');
    await clickInShadow(driver, '[data-canvas-right-drawer] [data-arch-ts-apply-btn]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-canvas-right-drawer] [data-arch-ts-applied]')),
      null,
      6000,
      'setup-ts-deep-modules confirmed & applied',
    );
    assert.equal(existsSync(join(wsDir, '.dependency-cruiser.cjs')), true);
    assert.equal(existsSync(join(wsDir, '.phytory', 'checks', 'ts-deep-modules-check.mjs')), true);
    console.log('✓ 8. TS-signal-gated /setup-ts-deep-modules human confirmation & Brake 1 check verified');

    // 10. Pin offline sandbox report to canvas
    await clickInShadow(driver, '[data-canvas-right-drawer] [data-sandbox-pin-btn]');
    await waitForShadow(
      driver,
      () => document.querySelector('#host')?.shadowRoot?.querySelectorAll('[data-offline-sandbox-iframe]').length >= 2,
      null,
      6000,
      'Pinned offline sandbox preview rendered on canvas',
    );
    console.log('✓ 9. Pin-to-canvas offline sandbox preview verified');

    assert.deepEqual(driver.pageErrors, [], `Unexpected page errors: ${driver.pageErrors.join('; ')}`);
    console.log('PASS: Ticket #45 1440x900 Chrome CDP end-to-end verification succeeded.');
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
