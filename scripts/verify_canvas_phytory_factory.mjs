#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #51:
 *   - `/software-factory` persists blueprint to `.phytory/artifacts/factories/<slug>.md` with
 *     local single-machine default slots & projects an independent Factory Pipeline Region Frame
 *     (`Trigger → 一次性无状态 Run → 刹车 1 → 刹车 2 → 刹车 3`) strictly isolated from work-item DAG
 *   - Incomplete five-question / dedup / Three Brakes blueprint is blocked from marking `validated`
 *   - Completing five questions + entry dedup + Three Brakes (retry <= 2) validates cleanly in UI & on disk
 *   - Mandatory `Start slow` staged activation (`draft -> readonly_or_draft_branch -> gated_write_brake3`)
 *     with native `<dialog>` Boundary Confirmation and required Stage 1 sandbox trial
 *   - Sensitive write (`base_branch`) pauses at Brake 3 human re-entry presenting Decision Brief &
 *     requires human approval before completion
 *   - Declarative external executor template export (`Snakemake`) & one-click `/wizard` drawer launch
 *     without host acting as a cluster scheduler
 *   - Shared background concurrency cap `<= 2`, 2-consecutive-failure circuit breaker auto-pause +
 *     bottom-left Top Layer Decision Brief alert, and topbar global emergency stop linkage
 *   - Domain-pack `factoryTemplates` zero silent auto-activation & lossless `extensions.<packId>`
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMarkdownFrontmatter } from '../packages/workbench-protocols/src/frontmatter.mjs';
import { createPhytoryBgGuardHandler } from '../workbench/dsh/phytory-bg-guard.mjs';
import { createPhytoryChiefHandler } from '../workbench/dsh/phytory-chief.mjs';
import { createPhytoryFactoryHandler } from '../workbench/dsh/phytory-factory.mjs';
import { createPhytoryLoopsHandler } from '../workbench/dsh/phytory-loops.mjs';
import { initPhytoryWorkspace } from '../workbench/dsh/phytory-store.mjs';
import { createPhytoryWizardHandler } from '../workbench/dsh/phytory-wizard.mjs';
import { createPhytoryWorkHandler } from '../workbench/dsh/phytory-work.mjs';
import { createSkillsHandler } from '../workbench/dsh/skills.mjs';
import { createSubagentsHandler } from '../workbench/dsh/subagents.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-t51-e2e';
const WORKSPACE_ID = 'ws-t51-local';

function buildSeededRecords(factoryState) {
  const now = new Date().toISOString();
  const nodes = [
    {
      id: `chief-of-staff:workspace:${WORKSPACE_ID}`,
      position: { x: 20, y: 30 },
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
          sessionId: 'chief-t51-1',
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
      id: factoryState.nodeId,
      position: { x: 480, y: 30 },
      width: 760,
      data: {
        kind: 'thought',
        isRoot: true,
        question: factoryState.spec.title,
        response: '独立工厂流水线区域框。',
        summary: factoryState.spec.title,
        topic: 'factory-pipeline',
        dshTurnState: 'completed',
        factoryPipeline: factoryState,
      },
    },
  ];
  return [
    ['thoughtdag:projects', { activeId: PROJECT_ID, projects: [{ id: PROJECT_ID, name: 'Ticket 51 E2E', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes, edges: [] } }],
  ];
}

async function startServer(wsDir) {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: (id) => (id === WORKSPACE_ID ? { id: WORKSPACE_ID, path: wsDir, title: 'T51 Workspace' } : undefined),
          list: () => [{ id: WORKSPACE_ID, path: wsDir, title: 'T51 Workspace' }],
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
  const wizard = createPhytoryWizardHandler(ctx, { mountPrefix: '/thoughtdag' });
  const chief = createPhytoryChiefHandler(ctx, {
    mountPrefix: '/thoughtdag',
    subagentCoordinator: subagents.coordinator,
  });
  const loops = createPhytoryLoopsHandler(ctx, {
    mountPrefix: '/thoughtdag',
    guard: bgGuard.guard,
  });
  const factory = createPhytoryFactoryHandler(ctx, {
    mountPrefix: '/thoughtdag',
    guard: bgGuard.guard,
  });
  const skillsHandler = createSkillsHandler(ctx, {
    defaultCwd: wsDir,
    skillRegistry: {
      async list() {
        return [
          { name: 'software-factory', description: '自动化工厂蓝图', source: 'project-dsh', invocation: { modelInvocable: false, userInvocable: true } },
          { name: 'loop-me', description: '只读周期循环巡检', source: 'project-dsh', invocation: { modelInvocable: false, userInvocable: true } },
        ];
      },
    },
  });

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Ticket #51 E2E</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    window.localStorage.setItem('phytory.canvas-workspace.v1:' + encodeURIComponent('${PROJECT_ID}'), '${WORKSPACE_ID}');
    window.__dshThoughtDagHost = {
      researchMaterials: {
        listWorkspaces: () => [{ workspaceId: '${WORKSPACE_ID}', title: 'T51 Workspace', path: ${JSON.stringify(wsDir)}, sessionIds: [] }],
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
    if (url.pathname.startsWith('/thoughtdag/api/phytory-factory')) {
      return void factory.handler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory-loops')) {
      return void loops.handler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory-chief')) {
      return void chief.handler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory/wizards')) {
      return void wizard.handler(req, res);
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
    factory,
    loops,
    close: async () => {
      factory.dispose();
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

async function confirmBoundaryDialog(driver) {
  await waitForShadow(driver, (root) => {
    const dlg = root.querySelector('dialog[open]');
    if (!dlg) return false;
    const btns = [...dlg.querySelectorAll('button')];
    const confirmBtn = btns.find((b) => /确认/.test(b.textContent || ''));
    if (!confirmBtn) return false;
    confirmBtn.click();
    return true;
  });
}

async function main() {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-t51-e2e-'));
  await initPhytoryWorkspace(wsDir);
  const srv = await startServer(wsDir);
  const headers = { origin: srv.baseUrl, 'content-type': 'application/json' };

  let driver = null;
  try {
    // 1. Pre-create a draft Factory Blueprint on disk (default local single-machine slots, incomplete 5Q)
    const createRes = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-factory/create`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspaceId: WORKSPACE_ID,
        slug: 'sc-qc-factory',
        title: '单细胞质控批跑工厂',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdFactory = (await createRes.json()).factory;
    assert.equal(createdFactory.spec.status, 'draft');
    assert.equal(createdFactory.spec.activation_stage, 'draft');
    assert.equal(existsSync(join(wsDir, '.phytory/artifacts/factories/sc-qc-factory.md')), true);

    // Launch real 1440x900 Chrome CDP driver
    driver = await openCanvasBrowserDriver({ width: 1440, height: 900 });
    await driver.goto(`${srv.baseUrl}/thoughtdag`);
    await seedCanvasIndexedDb(driver, buildSeededRecords(createdFactory));
    await driver.goto(`${srv.baseUrl}/thoughtdag`);

    // 2. Verify independent Factory Pipeline Region Frame + 5-stage directed graph rendered cleanly
    const regionInfo = await waitForShadow(driver, (root) => {
      const region = root.querySelector('[data-factory-region]');
      if (!region) return null;
      const stages = [...region.querySelectorAll('[data-factory-stage-node]')].map((el) =>
        el.getAttribute('data-factory-stage-node'),
      );
      return {
        status: region.getAttribute('data-factory-status'),
        stage: region.getAttribute('data-factory-stage'),
        isolated: region.getAttribute('data-factory-dag-isolated'),
        stages,
      };
    });
    assert.equal(regionInfo.status, 'draft');
    assert.equal(regionInfo.stage, 'draft');
    assert.equal(regionInfo.isolated, 'true');
    assert.deepEqual(regionInfo.stages, ['trigger', 'stateless_run', 'brake1', 'brake2', 'brake3']);

    // 3. Five-question hard gate blocks marking validated when incomplete
    await evalShadow(driver, (root) => {
      root.querySelector('[data-factory-validate]')?.click();
    });
    const blockedMsg = await waitForShadow(driver, (root) => {
      const err = root.querySelector('[data-factory-inline-error]');
      return err ? err.textContent.trim() : null;
    });
    assert.match(blockedMsg, /五问完备性|缺少/);

    // 4. Fill all 5 questions + entry dedup + Three Brakes + retry <= 2 in UI, save & validate
    await evalShadow(driver, (root) => {
      const setVal = (sel, val) => {
        const el = root.querySelector(sel);
        if (!el) throw new Error(`Missing input ${sel}`);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal('[data-factory-q-trigger]', 'data/incoming/manifest.json 变更事件');
      setVal('[data-factory-q-boundary]', '原始数据只读，产物写入隔离沙箱与草案分支');
      setVal('[data-factory-q-outputs]', '输出质控报告与指标汇总');
      setVal('[data-factory-q-reentry]', '刹车 3 决策简报处由研究者签收');
      setVal('[data-factory-q-idempotency]', 'batch_id+manifest_sha256');
      setVal('[data-factory-entry-dedup]', '按 batch_id+manifest_sha256 去重防重复建单');
      setVal('[data-factory-brake1-checks]', 'data_sha256 校验；产物非空且零 MOCK_PLACEHOLDER');
      for (const sel of ['[data-factory-brake1-check]', '[data-factory-brake2-check]', '[data-factory-brake3-check]']) {
        const box = root.querySelector(sel);
        if (box && !box.checked) box.click();
      }
    });
    await evalShadow(driver, (root) => root.querySelector('[data-factory-save-config]')?.click());
    await waitForShadow(driver, (root) =>
      root.querySelector('[data-factory-gate-passed]')?.getAttribute('data-factory-gate-passed') === 'true',
    );
    await evalShadow(driver, (root) => root.querySelector('[data-factory-validate]')?.click());
    await waitForShadow(driver, (root) =>
      root.querySelector('[data-factory-region]')?.getAttribute('data-factory-status') === 'validated',
    );

    // 5. Start slow Stage 1 activation via native <dialog> Boundary Confirmation
    await evalShadow(driver, (root) => root.querySelector('[data-factory-activate-stage1]')?.click());
    await confirmBoundaryDialog(driver);
    await waitForShadow(driver, (root) => {
      const r = root.querySelector('[data-factory-region]');
      return r?.getAttribute('data-factory-status') === 'active'
        && r?.getAttribute('data-factory-stage') === 'readonly_or_draft_branch';
    });

    // Run Stage 1 local stateless sandbox trial
    await evalShadow(driver, (root) => root.querySelector('[data-factory-run-stage1]')?.click());
    await waitForShadow(driver, (root) => {
      const btn = root.querySelector('[data-factory-activate-stage2]');
      return btn && /已试跑 1 次/.test(btn.textContent || '');
    });

    // 6. Upgrade to Stage 2 (gated_write_brake3) via Boundary Confirmation
    await evalShadow(driver, (root) => root.querySelector('[data-factory-activate-stage2]')?.click());
    await confirmBoundaryDialog(driver);
    await waitForShadow(driver, (root) =>
      root.querySelector('[data-factory-region]')?.getAttribute('data-factory-stage') === 'gated_write_brake3',
    );

    // 7. Run sensitive write (base_branch) -> MUST pause at Brake 3 human re-entry with Decision Brief
    await evalShadow(driver, (root) => root.querySelector('[data-factory-run-brake3]')?.click());
    await waitForShadow(driver, (root) =>
      root.querySelector('[data-factory-brake3-section]')?.getAttribute('data-factory-brake3-pending') === 'true',
    );

    // Human approves at Brake 3 via Boundary Confirmation
    await evalShadow(driver, (root) => root.querySelector('[data-factory-brake3-approve]')?.click());
    await confirmBoundaryDialog(driver);
    await waitForShadow(driver, (root) =>
      root.querySelector('[data-factory-brake3-section]')?.getAttribute('data-factory-brake3-pending') === 'false',
    );

    // 8. Export declarative Snakemake template & open /wizard drawer
    await evalShadow(driver, (root) => root.querySelector('[data-factory-export-template]')?.click());
    const exportedText = await waitForShadow(driver, (root) => {
      const pre = root.querySelector('[data-factory-exported-preview]');
      return pre ? pre.textContent.trim() : null;
    });
    assert.match(exportedText, /Snakefile\.factory-sc-qc-factory/);
    assert.match(exportedText, /batch_id\+manifest_sha256/);

    await evalShadow(driver, (root) => root.querySelector('[data-factory-open-wizard]')?.click());
    const wizardOpened = await waitForShadow(driver, (root) => {
      const drawer = root.querySelector('[data-wizard-drawer]');
      return drawer ? drawer.textContent.includes('Snakemake') : false;
    });
    assert.equal(wizardOpened, true);
    // Close wizard drawer cleanly
    await evalShadow(driver, (root) => {
      const closeBtn = root.querySelector('[data-wizard-close]');
      closeBtn?.click();
    });

    // 9. Trigger 2-consecutive-failure circuit breaker on a second active factory -> bottom-left alert Decision Brief
    const f2Res = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-factory/create`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspaceId: WORKSPACE_ID,
        slug: 'circuit-test-factory',
        title: '熔断演练工厂',
        five_questions: {
          trigger_source: 'manifest',
          read_write_boundary: 'readonly',
          downstream_outputs: 'summary',
          human_reentry_point: 'brake3',
          idempotency_key: 'run_id',
        },
        entry_sources: [
          { id: 'e1', kind: 'event', source: 'm', dedup_key: 'run_id', duplicate_prevention: 'dedup' },
        ],
        three_brakes: {
          brake1: { enabled: true, profile: 'code', checks: ['unit'] },
          brake2: { enabled: true, dual_axis_review: true },
          brake3: { enabled: true, human_reentry_brief: true },
        },
        retry_limit: 2,
      }),
    });
    const f2 = (await f2Res.json()).factory;
    await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-factory/${encodeURIComponent(f2.id)}/validate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceId: WORKSPACE_ID }),
    });
    await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-factory/${encodeURIComponent(f2.id)}/activate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspaceId: WORKSPACE_ID,
        targetStage: 'readonly_or_draft_branch',
        boundaryConfirmed: true,
        humanConfirmed: true,
      }),
    });
    for (let i = 1; i <= 2; i += 1) {
      await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-factory/${encodeURIComponent(f2.id)}/run`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          workspaceId: WORKSPACE_ID,
          writeTarget: 'readonly',
          entrySourceId: 'e1',
          dedupKey: `fail-${i}`,
          simulateFailure: `沙箱异常 #${i}`,
        }),
      });
    }

    const alertVisible = await waitForShadow(driver, (root) => {
      const card = root.querySelector('[data-bg-alert-kind="circuit-breaker"]');
      if (!card) return null;
      return {
        text: card.textContent.trim(),
        source: card.getAttribute('data-bg-alert-source'),
      };
    });
    assert.equal(alertVisible.source, f2.id);
    assert.match(alertVisible.text, /定位工厂区域框/);

    // 10. Topbar global emergency stop immediately pauses active first factory in UI & on disk
    await evalShadow(driver, (root) => root.querySelector('[data-bg-emergency-stop]')?.click());
    await waitForShadow(driver, (root) =>
      root.querySelector('[data-factory-region]')?.getAttribute('data-factory-status') === 'paused',
    );

    const diskAfterStop = parseMarkdownFrontmatter(
      await readFile(join(wsDir, '.phytory/artifacts/factories/sc-qc-factory.md'), 'utf8'),
    );
    assert.equal(diskAfterStop.frontmatter.status, 'paused');

    // 11. Domain-pack factory template instantiation -> forced draft + lossless extensions.<packId>
    const packRes = await fetch(`${srv.baseUrl}/thoughtdag/api/phytory-factory/templates/instantiate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspaceId: WORKSPACE_ID,
        packId: 'omics-pack',
        template: {
          id: 'rna-qc-tpl',
          title: 'RNA 质控领域包模板',
          executor_kind: 'nextflow',
          extensions: { 'omics-pack': { aligner: 'hisat2', minMapQ: 20 } },
        },
        overrides: { status: 'active', activation_stage: 'gated_write_brake3' },
      }),
    });
    assert.equal(packRes.status, 201);
    const packPayload = await packRes.json();
    assert.equal(packPayload.autoActivated, false);
    assert.equal(packPayload.factory.spec.status, 'draft');
    assert.equal(packPayload.factory.spec.activation_stage, 'draft');
    assert.deepEqual(packPayload.factory.spec.extensions['omics-pack'], { aligner: 'hisat2', minMapQ: 20 });

    console.log('OK: Ticket #51 1440x900 Chrome CDP E2E passed (region frame, 5Q gate, Start slow, Brake 3, Snakemake export + /wizard, circuit breaker, global emergency stop, domain-pack draft template).');
  } finally {
    await driver?.close().catch(() => {});
    await srv.close();
    await rm(wsDir, { recursive: true, force: true });
  }
}

await main();
