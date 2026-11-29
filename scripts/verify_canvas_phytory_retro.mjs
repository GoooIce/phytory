#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #44:
 *   1. Fresh read-only `/retro` over redacted logs persists `.phytory/artifacts/retros/<date>-<slug>.md`
 *      and renders severity-sorted checkable diff proposal card in the real browser Shadow DOM.
 *   2. Checking selected proposals (`.phytory/checks/` guardrail, `AGENTS.md` no-op cleanup, `GLOSSARY.md` term)
 *      while leaving `CODING_STANDARDS.md` unchecked and `.git/hooks/pre-commit` without secondary confirmation:
 *      - Only checked, authorized proposals are atomically written to disk
 *      - Unchecked target remains untouched; `.git/hooks/pre-commit` is hard-blocked
 *   3. Clicking `在刹车 1 只读沙箱试跑门禁` executes both `.phytory/checks/` and domain-pack `brake1Validators`
 *      (declarative + managed sidecar) and renders `pass | fail | not_run` + evidence summary in DOM.
 *   4. Checking the explicit secondary confirmation checkbox on `.git/hooks/pre-commit` in the Git repo
 *      unlocks and atomically writes `.git/hooks/pre-commit`.
 *   5. Verifies domain-pack `workflowHooks`:
 *      - `triageMatchers` wired into `/thoughtdag/api/phytory-triage/analyze`
 *      - `diagnosticProbes` rendered inside `DiagnosticLoopCard` Phase 1 and clickable to fill command input.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { getSharedSidecarEndpoints } from '../workbench/dsh/active-tasks-registry.mjs';
import { createDomainExtensionsHandlers } from '../workbench/dsh/domain-extensions.mjs';
import { createDiagnosticLoop } from '../workbench/dsh/phytory-diagnostics.mjs';
import { createPhytoryRetroHandler, runFreshReadOnlyRetro } from '../workbench/dsh/phytory-retro.mjs';
import { initPhytoryWorkspace } from '../workbench/dsh/phytory-store.mjs';
import { createPhytoryTriageHandler } from '../workbench/dsh/phytory-triage.mjs';
import { createPhytoryWorkHandler } from '../workbench/dsh/phytory-work.mjs';
import { clearSharedWorkflowHooks, registerDomainPackWorkflowHooks } from '../workbench/dsh/workflow-hooks.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const execFileAsync = promisify(execFile);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');

async function git(cwd, args) {
  return execFileAsync('git', args, { cwd, timeout: 10_000 });
}

function buildSeededRecords(projectId) {
  return [
    ['thoughtdag:projects', { activeId: projectId, projects: [{ id: projectId, name: 'Ticket #44 E2E', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${projectId}`, { version: 1, state: { nodes: [], edges: [] } }],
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

async function main() {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-t44-e2e-'));
  const projectId = 'proj-t44-e2e';
  const workspaceId = 'ws-t44-e2e';

  // Spin up a local read-only managed sidecar for the domain pack's `brake1Validators`
  const sidecarServer = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      status: 'pass',
      summary: '领域包 Sidecar 光谱质控通过',
      evidence: 'CV=1.4%, SNR=38.2',
    }));
  });
  await new Promise((r) => sidecarServer.listen(0, '127.0.0.1', r));
  const sidecarPort = sidecarServer.address().port;

  let server;
  let phytoryWork;
  let driver;

  try {
    // 1. Setup real Git workspace
    await git(wsDir, ['init', '-b', 'main']);
    await git(wsDir, ['config', 'user.email', 'e2e@example.com']);
    await git(wsDir, ['config', 'user.name', 'Phytory E2E']);
    await initPhytoryWorkspace(wsDir);

    await writeFile(
      join(wsDir, 'AGENTS.md'),
      '# Agents\n\n- 请尽量注意代码质量，不要犯错。\n- 运行测试前先核对验证接缝。\n',
      'utf8',
    );
    await writeFile(
      join(wsDir, 'CODING_STANDARDS.md'),
      '# Coding Standards\n\n- Keep base modules MIT-compatible.\n',
      'utf8',
    );
    await writeFile(
      join(wsDir, 'GLOSSARY.md'),
      '# Glossary\n\n## Language\n\n### 核心术语\n\n**确定性门禁（Guardrail）**:\n只读校验防线。\n',
      'utf8',
    );
    await mkdir(join(wsDir, 'results'), { recursive: true });
    await writeFile(join(wsDir, 'results', 'summary.csv'), 'metric,value\naccuracy,0.96\n', 'utf8');
    await writeFile(join(wsDir, 'results', 'qc.csv'), 'sample,cv\ns1,1.4\n', 'utf8');
    await git(wsDir, ['add', '-A']);
    await git(wsDir, ['commit', '-m', 'init workspace']);

    // 2. Register a declarative domain pack with all 3 workflowHooks slots
    const domainExtension = {
      id: 'spectro-qc-pack',
      name: 'Spectro QC Pack',
      workflowHooks: {
        triageMatchers: [
          {
            id: 'baseline-drift',
            category: 'research-lead',
            keywords: ['spectral baseline', 'calibration drift'],
            hint: '光谱基线漂移线索，建议归入科研线索。',
          },
        ],
        brake1Validators: [
          {
            id: 'qc-no-unverified',
            name: '禁止光谱结果残留 UNVERIFIED_QC',
            mode: 'declarative-check',
            kind: 'file-no-pattern',
            pattern: 'UNVERIFIED_QC',
            targets: ['results/qc.csv'],
            readOnly: true,
          },
          {
            id: 'sidecar-qc',
            name: 'Sidecar 质控只读核验',
            mode: 'sidecar',
            endpoint: '/validate/qc',
            method: 'POST',
            readOnly: true,
          },
        ],
        diagnosticProbes: [
          {
            id: 'repro-baseline',
            title: '光谱基线漂移复现模板',
            phase: 1,
            kind: 'numeric-drift',
            commandTemplate: 'python3 scripts/repro_baseline.py --input $SPECTRUM_FILE',
            description: '只读复现光谱基线漂移。',
          },
          {
            id: 'probe-snr',
            title: '信噪比单变量只读探针',
            phase: 4,
            probeTag: '[DEBUG-snr-window]',
            commandTemplate: 'python3 scripts/probe_snr.py --readonly --input $SPECTRUM_FILE',
            description: '只读输出信噪比。',
          },
        ],
      },
    };
    clearSharedWorkflowHooks();
    registerDomainPackWorkflowHooks([domainExtension]);
    getSharedSidecarEndpoints().set('spectro-qc-pack', {
      baseUrl: `http://127.0.0.1:${sidecarPort}`,
      status: 'ready',
    });

    // 3. Create 1 Fresh read-only /retro report + 1 Diagnostic Loop item on disk
    const retroRun = await runFreshReadOnlyRetro(wsDir, {
      slug: 'e2e-retro',
      title: '阶段复盘与刹车 1 门禁沉淀',
      sessionLogs: [
        `Path ${wsDir}/results/summary.csv failed with Authorization: Bearer sk-live-11223344556677889900`,
        'Detected MOCK_PLACEHOLDER in results/summary.csv during prior run.',
      ],
      customProposals: [
        {
          id: 'add-glossary-retro-term',
          severity: 'medium',
          kind: 'glossary',
          targetKind: 'glossary',
          targetPath: 'GLOSSARY.md',
          title: '补充术语：复盘原子回写',
          rationale: '仅对用户逐条勾选批准的提案执行落盘。',
          glossaryProposal: {
            term: '复盘原子回写',
            section: '核心术语',
            definition: '复盘阶段仅把用户显式勾选的提案原子写回工作区文件。',
          },
        },
        {
          id: 'unchecked-standards-item',
          severity: 'low',
          kind: 'rule-add',
          targetKind: 'coding-standards',
          targetPath: 'CODING_STANDARDS.md',
          title: '未勾选项：不应写盘的规范补充',
          rationale: '验证未勾选时不会改动 CODING_STANDARDS.md。',
          beforeContent: '# Coding Standards\n\n- Keep base modules MIT-compatible.\n',
          afterContent: '# Coding Standards\n\n- Keep base modules MIT-compatible.\n- UNCHECKED_MUST_NOT_APPEAR\n',
        },
        {
          id: 'optional-pre-commit-hook',
          severity: 'low',
          kind: 'git-hook',
          targetKind: 'git-hook',
          targetPath: '.git/hooks/pre-commit',
          title: '可选：更新本地 Git pre-commit 钩子',
          rationale: '仅在用户二次显式勾选确认后允许写入本地 .git/hooks/pre-commit。',
          beforeContent: '',
          afterContent: '#!/usr/bin/env sh\n# phytory-e2e-pre-commit\nexit 0\n',
        },
      ],
    });
    assert.equal(existsSync(join(wsDir, retroRun.artifactPath)), true);

    await createDiagnosticLoop(wsDir, {
      title: '光谱基线异常漂移诊断',
      symptom: '运行后基线均值偏移超过 5%。',
    });

    // 4. Start fixture HTTP server serving built workbench bundle + real host routes
    const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
    const ctx = {
      get(name) {
        if (name === 'workspaceRegistry') {
          return {
            get: (id) => (id === workspaceId ? { id: workspaceId, path: wsDir, title: 'T44 E2E WS' } : undefined),
            list: () => [{ id: workspaceId, path: wsDir, title: 'T44 E2E WS' }],
          };
        }
        return undefined;
      },
    };

    phytoryWork = createPhytoryWorkHandler(ctx, { mountPrefix: '/thoughtdag', watcherDebounceMs: 40 });
    const phytoryRetro = createPhytoryRetroHandler(ctx, { mountPrefix: '/thoughtdag' });
    const phytoryTriage = createPhytoryTriageHandler(ctx, { mountPrefix: '/thoughtdag' });
    const domainExtHandlers = createDomainExtensionsHandlers({
      mountPrefix: '/thoughtdag',
      domainExtensions: [domainExtension],
    });

    const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Ticket #44 E2E</title>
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
        listWorkspaces: () => [{ workspaceId: '${workspaceId}', title: 'T44 E2E WS', path: ${JSON.stringify(wsDir)}, sessionIds: [] }],
      },
    };
  </script>
  <script type="module">
    import { mountWorkbench } from '/thoughtdag/workbench.mjs';
    mountWorkbench(document.getElementById('host'));
  </script>
</body>
</html>`;

    server = createServer(async (req, res) => {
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
      if (url.pathname === '/thoughtdag/api/workbench/extensions') {
        return domainExtHandlers.metadataHandler(req, res);
      }
      if (url.pathname.startsWith('/thoughtdag/api/phytory-retro')) {
        return phytoryRetro.handler(req, res);
      }
      if (url.pathname.startsWith('/thoughtdag/api/phytory-triage')) {
        return phytoryTriage.handler(req, res);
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
      res.writeHead(404);
      res.end('not found');
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const url = `http://127.0.0.1:${port}/`;

    // Verify triageMatchers via live HTTP route first
    const triageRes = await fetch(`${url}thoughtdag/api/phytory-triage/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({
        workspaceId,
        title: 'Spectral baseline calibration drift check',
        body: 'Repro command: python3 scripts/check.py --input data/run1.csv; expected CV < 2%.',
      }),
    });
    const triageJson = await triageRes.json();
    assert.equal(triageRes.status, 200);
    assert.equal(triageJson.classification.category, 'research-lead');

    // 5. Launch real headless Chrome at 1440x900
    driver = await openCanvasBrowserDriver({ width: 1440, height: 900 });
    await driver.goto(url);
    await seedCanvasIndexedDb(driver, buildSeededRecords(projectId));
    await driver.goto(url);

    // Wait for toolbar & DiagnosticLoopCard domain probes (Phase 1)
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-canvas-open-retro]')),
      [],
      15_000,
      'toolbar retro button',
    );
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-diag-domain-probes="1"]')),
      [],
      15_000,
      'DiagnosticLoopCard Phase 1 domain probe template',
    );

    // Click domain probe fill button inside DiagnosticLoopCard & verify input filled
    await clickInShadow(driver, '[data-diag-apply-probe="repro-baseline"]');
    const filledCmd = await driver.evaluate(() => {
      const root = document.querySelector('#host')?.shadowRoot;
      const input = root?.querySelector('[data-diag-repro-cmd]');
      return input ? input.value : '';
    });
    assert.equal(filledCmd, 'python3 scripts/repro_baseline.py --input $SPECTRUM_FILE');

    // Click toolbar `复盘提案` to project the Fresh read-only RetroProposalCard
    await clickInShadow(driver, '[data-canvas-open-retro]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-retro-card]')),
      [],
      10_000,
      'RetroProposalCard rendered',
    );

    // Verify severity order and default unchecked state in DOM
    const domOrder = await driver.evaluate(() => {
      const root = document.querySelector('#host')?.shadowRoot;
      const items = [...(root?.querySelectorAll('[data-retro-proposal-id]') ?? [])];
      return items.map((el) => ({
        id: el.getAttribute('data-retro-proposal-id'),
        severity: el.getAttribute('data-retro-severity'),
        checked: Boolean(el.querySelector('input[type="checkbox"]')?.checked),
      }));
    });
    assert.ok(domOrder.length >= 4);
    assert.equal(domOrder[0].id, 'guardrail-no-mock-placeholder');
    assert.equal(domOrder[0].severity, 'critical');
    assert.ok(domOrder.every((item) => item.checked === false), 'All retro proposals must start unchecked');

    // Expand diff on first proposal and verify diff view renders
    await clickInShadow(driver, '[data-retro-diff-toggle="guardrail-no-mock-placeholder"]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-retro-diff-view="guardrail-no-mock-placeholder"]')),
      [],
      5_000,
      'inline diff view',
    );

    // Check selected proposals + pre-commit (WITHOUT secondary confirm), leaving `unchecked-standards-item` unchecked
    await clickInShadow(driver, '[data-retro-proposal-check="guardrail-no-mock-placeholder"]');
    await clickInShadow(driver, '[data-retro-proposal-check="cleanup-noop-agents"]');
    await clickInShadow(driver, '[data-retro-proposal-check="add-glossary-retro-term"]');
    await clickInShadow(driver, '[data-retro-proposal-check="optional-pre-commit-hook"]');
    await clickInShadow(driver, '[data-retro-apply-btn]');

    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        const applied = root?.querySelector('[data-retro-proposal-id="guardrail-no-mock-placeholder"]')?.getAttribute('data-retro-applied');
        const blocked = Boolean(root?.querySelector('[data-retro-blocked="optional-pre-commit-hook"]'));
        return applied === 'true' && blocked;
      },
      [],
      10_000,
      'selective apply & git hook block',
    );

    // Assert real disk results: checked written, unchecked & unconfirmed hook untouched
    assert.equal(existsSync(join(wsDir, '.phytory', 'checks', 'retro-no-mock-placeholder.json')), true);
    assert.equal(existsSync(join(wsDir, '.git', 'hooks', 'pre-commit')), false);
    assert.doesNotMatch(await readFile(join(wsDir, 'AGENTS.md'), 'utf8'), /不要犯错/);
    assert.match(await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8'), /复盘原子回写/);
    assert.doesNotMatch(await readFile(join(wsDir, 'CODING_STANDARDS.md'), 'utf8'), /UNCHECKED_MUST_NOT_APPEAR/);

    // Click Brake 1 read-only sandbox dry-run button & verify .phytory/checks/ + domain-pack brake1Validators
    await clickInShadow(driver, '[data-retro-verify-brake1-btn]');
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        const panel = root?.querySelector('[data-retro-brake1-result]');
        return panel?.getAttribute('data-brake1-passed') === 'true';
      },
      [],
      10_000,
      'Brake 1 read-only verification pass',
    );

    const brake1Rows = await driver.evaluate(() => {
      const root = document.querySelector('#host')?.shadowRoot;
      return [...(root?.querySelectorAll('[data-brake1-check-id]') ?? [])].map((el) => ({
        id: el.getAttribute('data-brake1-check-id'),
        status: el.getAttribute('data-brake1-check-status'),
        text: el.textContent ?? '',
      }));
    });
    assert.ok(brake1Rows.some((r) => r.id === 'retro-no-mock-placeholder' && r.status === 'pass'));
    assert.ok(brake1Rows.some((r) => r.id === 'spectro-qc-pack:qc-no-unverified' && r.status === 'pass'));
    assert.ok(brake1Rows.some((r) => r.id === 'spectro-qc-pack:sidecar-qc' && r.status === 'pass' && r.text.includes('SNR=38.2')));

    // Now explicitly check secondary confirmation for `.git/hooks/pre-commit` and apply
    await clickInShadow(driver, '[data-retro-secondary-confirm="optional-pre-commit-hook"]');
    await clickInShadow(driver, '[data-retro-apply-btn]');
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        return root?.querySelector('[data-retro-proposal-id="optional-pre-commit-hook"]')?.getAttribute('data-retro-applied') === 'true';
      },
      [],
      10_000,
      'secondary-confirmed git hook written',
    );
    assert.equal(existsSync(join(wsDir, '.git', 'hooks', 'pre-commit')), true);
    assert.match(await readFile(join(wsDir, '.git', 'hooks', 'pre-commit'), 'utf8'), /phytory-e2e-pre-commit/);

    console.log('[verify_canvas_phytory_retro] PASS (1440x900 CDP E2E: /retro selective writeback, Brake 1 .phytory/checks/, secondary-confirmed git hook, and domain-pack workflowHooks)');
  } finally {
    clearSharedWorkflowHooks();
    getSharedSidecarEndpoints().delete('spectro-qc-pack');
    await driver?.close().catch(() => {});
    await phytoryWork?.dispose?.().catch(() => {});
    if (server) await new Promise((r) => server.close(r));
    await new Promise((r) => sidecarServer.close(r));
    await rm(wsDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[verify_canvas_phytory_retro] FAIL:', err);
  process.exit(1);
});
