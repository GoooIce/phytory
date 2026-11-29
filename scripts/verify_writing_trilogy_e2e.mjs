#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #49:
 * - Pure Markdown disk persistence in user content directory (forbidding `.phytory/work/`),
 *   sidecar state isolated in `.phytory/runtime/writing/`, and one-click nearby Thought Node gathering
 *   with live fragment count & `leading word` badge.
 * - Pre-write disk re-read + `etag` protection: external editor manual edit triggers non-silent
 *   conflict UI without silent overwrite and preserves manual edits on re-append.
 * - `writing-beats` inline Concept Grounding bar + 2-3 reachable candidate beat branch cards ->
 *   selecting one appends to disk, grounds new concept, converges mainline, and dims/collapses unselected sibling.
 * - Strict hard isolation from `/paper-draft`: one-way `fan-in` from writing trilogy stays background-only
 *   and never bypasses authoritative evidence, Non-Claims Table, redline header, or 6-layer humanizer gates.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPhytoryWritingHandler } from '../workbench/dsh/phytory-writing.mjs';
import { initWritingProject, proposeCandidateBeatRound } from '../workbench/dsh/phytory-writing-store.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-writing-trilogy-e2e';
const WORKSPACE_ID = 'ws-writing-e2e';
const SLUG = 'field-notes';

async function startLiveWritingServer(workspacePath) {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const registry = new Map([[WORKSPACE_ID, { id: WORKSPACE_ID, path: workspacePath }]]);
  const writingHandler = createPhytoryWritingHandler(
    { workspaceRegistry: { get: (id) => registry.get(id) } },
    {},
  );

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Writing Trilogy E2E Verification</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    (() => {
      localStorage.setItem('phytory.canvas-workspace.v1:${PROJECT_ID}', '${WORKSPACE_ID}');
      window.__dshThoughtDagHost = {
        canvasExecution: {
          listPresets: async () => [{ id: 'standard', name: 'dsh 通用模式', description: '通用模式', isDefault: true }],
          listModels: async () => [{ id: 'test-model', name: 'Test Model', provider: 'dsh' }],
          listSkills: async () => [],
        },
        researchMaterials: {
          listWorkspaces: () => [{ id: '${WORKSPACE_ID}', name: 'Writing E2E Workspace', path: ${JSON.stringify(workspacePath)} }],
        },
      };
    })();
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
    if (url.pathname === '/api/workbench/canvases') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ enabled: false, revision: 0, values: {} }));
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/workbench/extensions')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify([]));
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory/writing')) {
      void writingHandler(req, res);
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory/')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        workspaceId: WORKSPACE_ID,
        initialized: false,
        items: [],
        parseErrors: [],
        artifacts: [],
        leases: [],
        revision: 1,
      }));
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        ok: true,
        schemaVersion: 1,
        items: [],
        skills: [],
        associations: [],
        projects: [],
        bindings: { [PROJECT_ID]: WORKSPACE_ID },
        custom: [],
        hidden: [],
      }));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

function buildSeedRecords({ fragEtag, draftEtag, draftParagraphs }) {
  const nodes = [
    {
      id: 'n-nearby-thought',
      position: { x: 40, y: 40 },
      width: 408,
      height: 160,
      data: {
        kind: 'thought',
        question: '现场观察记录',
        response: '温室夜间降温 2℃ 后，对照组基线先发生漂移。',
        summary: '夜间降温引发基线漂移',
      },
    },
    {
      id: 'n-fragments',
      position: { x: 40, y: 240 },
      width: 408,
      data: {
        kind: 'thought',
        question: '/writing-fragments 长文素材池',
        summary: '田间实验叙事素材池',
        writingTrilogy: {
          skill: 'writing-fragments',
          slug: SLUG,
          title: '田间实验长文',
          documentPath: `docs/writing/${SLUG}/fragments.md`,
          fragmentsPath: `docs/writing/${SLUG}/fragments.md`,
          pathEditable: true,
          etag: fragEtag,
          fragmentCount: 1,
          leadingWord: '起点',
          gatheredSourceNodeIds: [],
        },
      },
    },
    {
      id: 'n-beats',
      position: { x: 490, y: 40 },
      width: 408,
      data: {
        kind: 'thought',
        question: '/writing-beats 概念接地节拍主线',
        summary: '节拍编排主线',
        writingTrilogy: {
          skill: 'writing-beats',
          slug: SLUG,
          title: '田间实验长文',
          documentPath: `docs/writing/${SLUG}/draft.md`,
          fragmentsPath: `docs/writing/${SLUG}/fragments.md`,
          pathEditable: false,
          etag: draftEtag,
          paragraphs: draftParagraphs,
          conceptGrounding: {
            prerequisites: ['对照组', '基线漂移'],
            introduced: [],
          },
        },
      },
    },
    {
      id: 'n-shape',
      position: { x: 490, y: 380 },
      width: 408,
      data: {
        kind: 'thought',
        question: '/writing-shape 纯净 Markdown 成稿',
        summary: '段落级成稿保护',
        writingTrilogy: {
          skill: 'writing-shape',
          slug: SLUG,
          title: '田间实验长文',
          documentPath: `docs/writing/${SLUG}/draft.md`,
          fragmentsPath: `docs/writing/${SLUG}/fragments.md`,
          pathEditable: false,
          etag: draftEtag,
          paragraphs: draftParagraphs,
          conceptGrounding: {
            prerequisites: ['对照组', '基线漂移'],
            introduced: [],
          },
        },
      },
    },
    {
      id: 'n-paper-draft',
      position: { x: 940, y: 380 },
      width: 408,
      data: {
        kind: 'thought',
        question: '/paper-draft 起草 Results 章节',
        summary: '学术论文草稿（受硬门禁保护）',
        draftSkill: 'paper-draft',
      },
    },
  ];

  const edges = [
    {
      id: 'writing-pool-ref:n-fragments->n-beats',
      source: 'n-fragments',
      target: 'n-beats',
      data: { isCrossLink: true, edgeRole: 'provenance', writingEdgeKind: 'pool-reference' },
    },
    {
      id: 'writing-pool-ref:n-fragments->n-shape',
      source: 'n-fragments',
      target: 'n-shape',
      data: { isCrossLink: true, edgeRole: 'provenance', writingEdgeKind: 'pool-reference' },
    },
    {
      id: 'writing-fanin:n-shape->n-paper-draft',
      source: 'n-shape',
      target: 'n-paper-draft',
      data: { isCrossLink: true, edgeRole: 'provenance', writingEdgeKind: 'paper-draft-background' },
    },
  ];

  return [
    ['thoughtdag:projects', { activeId: PROJECT_ID, projects: [{ id: PROJECT_ID, name: 'Writing Trilogy E2E', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes, edges } }],
  ];
}

async function run() {
  const wsDir = mkdtempSync(join(tmpdir(), 'phytory-writing-e2e-'));
  let server;
  let driver;
  try {
    // Prepare initial pure Markdown files and a reachable 2-candidate beat round on disk
    const init = await initWritingProject(wsDir, {
      slug: SLUG,
      title: '田间实验长文',
      prerequisites: ['对照组', '基线漂移'],
      initialFragment: '起点：先讲清楚为什么读者会在实验背景里跟丢。',
      initialDraft: '第一段：对照组用来确立整篇文章的基线参照。',
    });
    await proposeCandidateBeatRound(wsDir, {
      slug: SLUG,
      roundId: 'round-e2e-1',
      candidates: [
        {
          id: 'beat-a',
          title: '先解释基线漂移再引出校正窗',
          summary: '沿已知概念推进，建立校正窗概念。',
          requiredConcepts: ['对照组', '基线漂移'],
          introducesConcepts: ['校正窗'],
          unlocksDirections: ['进入校正窗口对比'],
          markdownAppend: '当对照组出现基线漂移时，必须先定义校正窗再比较样本差异。',
        },
        {
          id: 'beat-b',
          title: '用异常样本做反例引入误差归因',
          summary: '用反例引出误差归因概念。',
          requiredConcepts: ['对照组'],
          introducesConcepts: ['误差归因'],
          unlocksDirections: ['展开排查清单'],
          markdownAppend: '如果跳过对照组直接做差值，误差归因就会指向错误的因素。',
        },
      ],
    });

    server = await startLiveWritingServer(wsDir);
    driver = await openCanvasBrowserDriver({
      root: ROOT,
      profilePrefix: 'phytory-writing-e2e-',
      viewport: { width: 1440, height: 900 },
    });

    await driver.goto(server.url);
    await seedCanvasIndexedDb(
      driver,
      buildSeedRecords({
        fragEtag: init.fragments.etag,
        draftEtag: init.draft.etag,
        draftParagraphs: init.draft.paragraphs,
      }),
    );
    await driver.reload();

    // Wait for writing-fragments panel and /paper-draft isolation banner in Shadow DOM
    await driver.waitForShadowSelector('[data-writing-panel="writing-fragments"]');
    await driver.waitForShadowSelector('[data-writing-panel="writing-beats"]');
    await driver.waitForShadowSelector('[data-writing-panel="writing-shape"]');
    await driver.waitForShadowSelector('[data-paper-draft-isolation-gate="blocked"]');

    // 1. Verify .phytory/work/ path is rejected in first-round path input
    await driver.evaluate(() => {
      const root = document.getElementById('host')?.shadowRoot;
      const input = root?.querySelector('[data-writing-path-input]');
      if (!input) throw new Error('missing path input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, '.phytory/work/forbidden.md');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await driver.clickShadowSelector('[data-writing-path-save]');
    await driver.waitForShadowSelector('[data-writing-path-error]');
    assert.equal(existsSync(join(wsDir, '.phytory', 'work')), false, '.phytory/work/ must never be created');

    // Restore valid default path and click one-click gather nearby Thought Nodes
    await driver.evaluate((defaultPath) => {
      const root = document.getElementById('host')?.shadowRoot;
      const input = root?.querySelector('[data-writing-path-input]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, defaultPath);
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    }, `docs/writing/${SLUG}/fragments.md`);
    await driver.clickShadowSelector('[data-writing-gather-nearby]');

    await driver.waitForCondition(
      () => {
        const root = document.getElementById('host')?.shadowRoot;
        const pill = root?.querySelector('[data-writing-fragment-count]');
        return pill?.getAttribute('data-writing-fragment-count') === '2';
      },
      null,
      'writing-fragments count updated to 2 after gathering nearby thought node',
    );
    const leadingWordAttr = await driver.evaluate(() => {
      const root = document.getElementById('host')?.shadowRoot;
      return root?.querySelector('[data-writing-leading-word]')?.getAttribute('data-writing-leading-word') ?? '';
    });
    assert.equal(leadingWordAttr, '起点');

    const fragDisk = readFileSync(join(wsDir, `docs/writing/${SLUG}/fragments.md`), 'utf8');
    assert.doesNotMatch(fragDisk, /^---\r?\n/, 'fragments.md must have zero YAML Frontmatter');
    assert.match(fragDisk, /温室夜间降温/);
    assert.equal(existsSync(join(wsDir, '.phytory', 'runtime', 'writing', `${SLUG}.json`)), true);

    // 2. Simulate external editor manual edit on draft.md -> verify non-silent etag conflict & manual edit preservation
    const draftPath = join(wsDir, `docs/writing/${SLUG}/draft.md`);
    const manualEditText = '第一段：对照组用来确立整篇文章的基线参照。\n\n第二段：作者在外部编辑器亲手润色的新段落。\n';
    writeFileSync(draftPath, manualEditText, 'utf8');

    await driver.evaluate(() => {
      const root = document.getElementById('host')?.shadowRoot;
      const shapePanel = root?.querySelector('[data-writing-panel="writing-shape"]');
      const textarea = shapePanel?.querySelector('[data-writing-append-input]');
      if (!textarea) throw new Error('missing shape append textarea');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(textarea, '第三段：画布侧准备追加的段落。');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await driver.evaluate(() => {
      const root = document.getElementById('host')?.shadowRoot;
      const shapePanel = root?.querySelector('[data-writing-panel="writing-shape"]');
      const btn = shapePanel?.querySelector('[data-writing-append-submit]');
      btn?.click();
    });

    await driver.waitForShadowSelector('[data-writing-conflict-banner]');
    // Disk MUST still match external manual edit byte-for-byte
    assert.equal(readFileSync(draftPath, 'utf8'), manualEditText, 'external manual edit must never be silently overwritten');

    // Click re-append onto latest disk -> preserves external manual edit AND appends new paragraph
    await driver.clickShadowSelector('[data-writing-conflict-reappend]');
    await driver.waitForCondition(
      () => {
        const root = document.getElementById('host')?.shadowRoot;
        return !root?.querySelector('[data-writing-conflict-banner]');
      },
      null,
      'conflict banner cleared after safe re-append',
    );
    const afterReappend = readFileSync(draftPath, 'utf8');
    assert.match(afterReappend, /作者在外部编辑器亲手润色的新段落/);
    assert.match(afterReappend, /画布侧准备追加的段落/);
    assert.doesNotMatch(afterReappend, /^---\r?\n/);

    // 3. Project 2 reachable candidate beats from writing-beats -> select beat-a -> converge & dim/collapse beat-b
    await driver.clickShadowSelector('[data-writing-propose-beats]');
    await driver.waitForShadowSelector('[data-writing-candidate-card="beat-a"]');
    await driver.waitForShadowSelector('[data-writing-candidate-card="beat-b"]');

    await driver.clickShadowSelector('[data-writing-select-beat="beat-a"]');
    await driver.waitForCondition(
      () => {
        const root = document.getElementById('host')?.shadowRoot;
        const beatsPanel = root?.querySelector('[data-writing-panel="writing-beats"]');
        const introduced = beatsPanel?.querySelector('[data-writing-introduced-chip="校正窗"]');
        const beatA = root?.querySelector('[data-writing-candidate-card="beat-a"]');
        return Boolean(introduced) && !beatA;
      },
      null,
      'beat-a converged into mainline and introduced concept 校正窗',
    );

    const draftAfterBeat = readFileSync(draftPath, 'utf8');
    assert.match(draftAfterBeat, /必须先定义校正窗/);
    assert.match(draftAfterBeat, /作者在外部编辑器亲手润色的新段落/);

    // Verify unselected sibling beat-b is dimmed & collapsed (no canvas explosion)
    const beatBState = await driver.evaluate(() => {
      const root = document.getElementById('host')?.shadowRoot;
      const card = root?.querySelector('[data-workbench-node-id="writing-beat:n-beats:round-e2e-1:beat-b"]');
      return {
        collapsed: card?.getAttribute('data-node-collapsed') === 'true',
        dimmed: card?.getAttribute('data-writing-beat-dimmed') === 'true',
      };
    });
    assert.equal(beatBState.collapsed, true, 'unselected sibling candidate beat-b must be collapsed');
    assert.equal(beatBState.dimmed, true, 'unselected sibling candidate beat-b must be dimmed');

    // 4. Verify /paper-draft academic gate stays strictly BLOCKED with all 4 gates enforced
    const gateCheck = await driver.evaluate(() => {
      const root = document.getElementById('host')?.shadowRoot;
      const banner = root?.querySelector('[data-paper-draft-isolation-gate]');
      const gateItems = [...(banner?.querySelectorAll('[data-paper-draft-gate-item]') ?? [])]
        .map((el) => el.getAttribute('data-paper-draft-gate-item'));
      return {
        status: banner?.getAttribute('data-paper-draft-isolation-gate'),
        code: banner?.getAttribute('data-paper-draft-gate-code'),
        hasBgRef: Boolean(banner?.querySelector('[data-paper-draft-bg-ref="n-shape"]')),
        gateItems,
      };
    });
    assert.equal(gateCheck.status, 'blocked');
    assert.equal(gateCheck.code, 'MISSING_AUTHORITATIVE_EVIDENCE');
    assert.equal(gateCheck.hasBgRef, true);
    assert.deepEqual(gateCheck.gateItems, [
      'authoritative_evidence',
      'non_claims_table',
      'internal_draft_redline_header',
      'six_layer_academic_humanizer',
    ]);
    assert.deepEqual(driver.pageErrors, [], `unexpected page errors: ${driver.pageErrors.join('; ')}`);

    console.log(JSON.stringify({
      ok: true,
      mode: driver.mode,
      viewport: '1440x900',
      verified: [
        'pure-markdown-user-dir-and-forbid-phytory-work',
        'writing-fragments-gather-count-leading-word',
        'external-edit-etag-conflict-and-manual-edit-preservation',
        'writing-beats-concept-grounding-2-3-candidate-convergence-and-dim-collapse',
        'paper-draft-academic-gate-hard-isolation',
      ],
    }, null, 2));
  } finally {
    if (driver) await driver.close();
    if (server) await server.close();
    rmSync(wsDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
