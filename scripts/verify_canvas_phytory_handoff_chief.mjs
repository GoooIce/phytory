#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #48:
 *   - `/wait-what`: zero disk writes, zero new canvas nodes, aligns with GLOSSARY.md & Learning Track local glossary diff
 *   - `/handoff`: host deterministic redaction, default `.phytory/runtime/handoffs/`, one-click archive to
 *     `.phytory/artifacts/handoffs/`, Exit 1 (in-app Fresh top-level session + non-blocking provenance edge),
 *     Exit 2 (`$TMPDIR` portable export)
 *   - `/chief-of-staff`: pinned workspace singleton + optional per-map topic chief sharing `.phytory/wiki/`
 *     (outside blocking DAG), mandatory `wiki/index.md` read, read-only AFK Wiki Lint returning Decision Brief,
 *     hard interception of write / `user-only` (`/to-spec`) / recurring schedule proposals (`/loop-me`) behind
 *     human click approval, and Smart Zone >= 150k one-click "Wiki digest + `/handoff` rolling continuation"
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createPhytoryWorkHandler } from '../workbench/dsh/phytory-work.mjs';
import { createPhytoryHandoffHandler } from '../workbench/dsh/phytory-handoff.mjs';
import { createPhytoryChiefHandler } from '../workbench/dsh/phytory-chief.mjs';
import { createWorkItem, initPhytoryWorkspace } from '../workbench/dsh/phytory-store.mjs';
import { createSkillsHandler } from '../workbench/dsh/skills.mjs';
import { createSubagentsHandler } from '../workbench/dsh/subagents.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const execFileAsync = promisify(execFile);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-t48-e2e';
const WORKSPACE_ID = 'ws-t48-local';

async function initRealGitRepo(dir) {
  await execFileAsync('git', ['init'], { cwd: dir });
  await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  await execFileAsync('git', ['config', 'user.name', 'Phytory E2E'], { cwd: dir });
  await writeFile(join(dir, 'README.md'), '# Ticket 48 E2E\n', 'utf8');
  await execFileAsync('git', ['add', 'README.md'], { cwd: dir });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir });
}

async function snapshotDirTree(dir) {
  const out = [];
  async function walk(current, prefix = '') {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const full = join(current, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        out.push(`D:${rel}`);
        await walk(full, rel);
      } else {
        const st = await stat(full);
        out.push(`F:${rel}:${st.size}:${Math.floor(st.mtimeMs)}`);
      }
    }
  }
  await walk(dir);
  return out;
}

function buildSeededRecords() {
  const now = new Date().toISOString();
  const nodes = [
    // 1. Learning-track active node to verify zero-disk /wait-what & glossary diff
    {
      id: 'n-learning-reply',
      position: { x: 40, y: 40 },
      data: {
        kind: 'thought',
        isRoot: true,
        question: '当前前沿（Frontier）该怎么判断？',
        response: '这一步讨论如何识别当前前沿（Frontier），并确认阶段边界（Phase Boundary）。',
        summary: '学习工作区讨论前沿',
        tokenCount: 18_000,
        dshSessionId: 'sess-learn-1',
        dshTurnState: 'completed',
        learningTrackSlug: 'stats-101',
      },
    },
    // 2. Active node containing sensitive values to verify /handoff redaction + dual exits + archive
    {
      id: 'n-handoff-src',
      position: { x: 40, y: 380 },
      data: {
        kind: 'thought',
        isRoot: true,
        question: '整理实验环境并准备换窗交接',
        response: '已完成基线整理，请移除 /Users/alice/dev/.env 中的 sk-live-secret9988776655443322 与 http://10.0.2.15:9000 测试地址后再交接。',
        summary: '环境整理完成',
        tokenCount: 128_000,
        dshSessionId: 'sess-handoff-src',
        dshTurnState: 'completed',
        phaseBoundaryReady: true,
        phaseBoundaryDismissed: false,
      },
    },
    // 3. Over-threshold (>= 150k) Chief of Staff node seeded for one-click rollover test
    {
      id: `chief-of-staff:workspace:${WORKSPACE_ID}`,
      position: { x: 480, y: 40 },
      data: {
        kind: 'thought',
        isRoot: true,
        question: '工作区主控台',
        response: '主控上下文已接近超区，请先巡检并体验一键滚动接续。',
        summary: '工作区主控台',
        tokenCount: 158_000,
        dshSessionId: 'chief-old-158k',
        dshTurnState: 'completed',
        chiefOfStaff: {
          chiefId: 'chief-workspace',
          nodeId: `chief-of-staff:workspace:${WORKSPACE_ID}`,
          scope: 'workspace',
          workspaceId: WORKSPACE_ID,
          effortSlug: null,
          title: '工作区主控台',
          sessionId: 'chief-old-158k',
          tokenCount: 158_000,
          wikiIndexPath: '.phytory/wiki/index.md',
          wikiIndexReadAt: null,
          wikiPageCount: 2,
          staleWikiCount: 1,
          completedSubagentCount: 0,
          briefs: [],
          proposals: [],
          sessionHistory: [],
          updatedAt: now,
        },
      },
    },
  ];
  return [
    ['thoughtdag:projects', { activeId: PROJECT_ID, projects: [{ id: PROJECT_ID, name: 'Ticket 48 E2E', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes, edges: [] } }],
  ];
}

async function startServer(wsDir, exportTmpDir) {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  let freshCount = 0;
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: (id) => (id === WORKSPACE_ID ? { id: WORKSPACE_ID, path: wsDir, title: 'T48 Workspace' } : undefined),
          list: () => [{ id: WORKSPACE_ID, path: wsDir, title: 'T48 Workspace' }],
        };
      }
      if (name === 'sessionController') {
        return {
          async create() {
            freshCount += 1;
            return { sessionId: `fresh-e2e-${freshCount}` };
          },
          async prompt() {
            return { accepted: true };
          },
        };
      }
      return undefined;
    },
  };

  const phytory = createPhytoryWorkHandler(ctx, { mountPrefix: '/thoughtdag', watcherDebounceMs: 40 });
  const handoff = createPhytoryHandoffHandler(ctx, { mountPrefix: '/thoughtdag', exportTmpDir });
  const subagents = createSubagentsHandler(ctx, {
    runner: async (job) => ({ sessionId: `sub-${job.id}` }),
  });
  const chief = createPhytoryChiefHandler(ctx, {
    mountPrefix: '/thoughtdag',
    subagentCoordinator: subagents.coordinator,
  });
  const skillsHandler = createSkillsHandler(ctx, {
    defaultCwd: wsDir,
    skillRegistry: {
      async list() {
        return [
          { name: 'wait-what', description: '原地白话解释', source: 'project-dsh', invocation: { modelInvocable: false, userInvocable: true } },
          { name: 'handoff', description: '便携交接包', source: 'project-dsh', invocation: { modelInvocable: false, userInvocable: true } },
          { name: 'chief-of-staff', description: '长程主控台', source: 'project-dsh', invocation: { modelInvocable: false, userInvocable: true } },
        ];
      },
    },
  });

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Ticket #48 E2E</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    window.localStorage.setItem('phytory.canvas-workspace.v1:' + encodeURIComponent('${PROJECT_ID}'), '${WORKSPACE_ID}');
    window.__dshThoughtDagHost = {
      researchMaterials: {
        listWorkspaces: () => [{ workspaceId: '${WORKSPACE_ID}', title: 'T48 Workspace', path: ${JSON.stringify(wsDir)}, sessionIds: [] }],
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
    if (url.pathname.startsWith('/thoughtdag/api/phytory-handoff')) {
      return void handoff.handler(req, res);
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory-chief')) {
      return void chief.handler(req, res);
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
      if (req.method === 'PUT') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ schemaVersion: 1, bindings: { [PROJECT_ID]: WORKSPACE_ID } }));
      return;
    }
    if (url.pathname === '/thoughtdag/api/workbench/extensions') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ extensions: [] }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ sessions: [], models: [], extensions: [] }));
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      subagents.coordinator.dispose();
      await phytory.dispose();
      await new Promise((resolveClose) => server.close(resolveClose));
    },
  };
}

async function run() {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-t48-ws-'));
  const exportTmpDir = await mkdtemp(join(tmpdir(), 'phytory-t48-export-'));
  let server;
  let browser;
  try {
    await initRealGitRepo(wsDir);
    await initPhytoryWorkspace(wsDir);
    await writeFile(join(wsDir, 'GLOSSARY.md'), [
      '# Phytory',
      '',
      '**前沿（Frontier）**:',
      '前置条件已全部结案、尚未认领且当前可直接推进的开放项集合。',
      '_Avoid_: 待办列表',
      '',
      '**阶段边界（Phase Boundary）**:',
      '会话内连续工作阶段之间的切换节点，是决定换窗、交接或压缩的唯一时机。',
    ].join('\n'), 'utf8');
    await mkdir(join(wsDir, '.phytory', 'artifacts', 'learning', 'stats-101'), { recursive: true });
    await writeFile(join(wsDir, '.phytory', 'artifacts', 'learning', 'stats-101', 'glossary.md'), [
      '# Stats 101 Glossary',
      '',
      '**前沿（Frontier）**:',
      '本课程里特指已经清洗完毕、等待显著性检验的数据批次。',
    ].join('\n'), 'utf8');
    await writeFile(join(wsDir, '.phytory', 'wiki', 'pipeline-notes.md'), [
      '---',
      'title: 管线锚点备忘',
      'status: stale',
      'anchors:',
      '  work_item_ids: [dec-missing]',
      '---',
      '',
      '## 2026-03-01 — 初始记录',
      '',
      '- 需要巡检的旧锚点。',
    ].join('\n'), 'utf8');
    await createWorkItem(wsDir, {
      kind: 'effort',
      slug: 'batch-drift',
      title: '批次漂移治理探索地图',
      destination: '明确批次漂移校正口径',
    });

    server = await startServer(wsDir, exportTmpDir);
    browser = await openCanvasBrowserDriver({ viewport: { width: 1440, height: 900 } });
    await browser.goto(server.baseUrl);
    await seedCanvasIndexedDb(browser, buildSeededRecords());
    await browser.reload();

    const evalShadow = (fn, arg) => browser.evaluate(
      ([fnSrc, argVal]) => {
        const host = document.getElementById('host');
        const root = host?.shadowRoot;
        if (!root) return null;
        return eval(`(${fnSrc})`)(root, argVal);
      },
      [fn.toString(), arg],
    );

    const waitFor = async (predicate, label, timeoutMs = 8000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const val = await predicate();
        if (val) return val;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`Timed out waiting for: ${label}`);
    };

    // Ensure canvas mounts and switch to work tier if initial fitView entered overview
    await waitFor(
      () => evalShadow((root) => Boolean(root.querySelector('[data-workbench-node-id="n-learning-reply"]'))),
      'seeded learning reply node mounted',
    );
    const initialTier = await evalShadow((root) => root.querySelector('[data-workbench-zoom-tier]')?.getAttribute('data-workbench-zoom-tier') ?? null);
    if (initialTier === 'overview') {
      await evalShadow((root) => {
        const node = root.querySelector('[data-workbench-node-id="n-learning-reply"]');
        node?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      });
    }
    await waitFor(
      () => evalShadow((root) => Boolean(root.querySelector('[data-wait-what-trigger="n-learning-reply"]'))),
      'seeded learning reply card in work tier',
    );

    // ── 1. /wait-what: ZERO disk writes, ZERO new nodes, aligns with local glossary + flags diff ──
    const beforeWaitWhatTree = await snapshotDirTree(wsDir);
    const beforeNodeCount = await evalShadow((root) => root.querySelectorAll('[data-workbench-node-id]').length);

    await evalShadow((root) => {
      root.querySelector('[data-wait-what-trigger="n-learning-reply"]')?.click();
    });
    const waitWhatState = await waitFor(
      () => evalShadow((root) => {
        const box = root.querySelector('[data-wait-what-box="n-learning-reply"]');
        if (!box) return null;
        return {
          zeroDisk: box.getAttribute('data-wait-what-zero-disk'),
          explanation: box.querySelector('[data-wait-what-explanation]')?.textContent ?? '',
          hasDiffs: Boolean(box.querySelector('[data-wait-what-diffs]')),
          nodeCount: root.querySelectorAll('[data-workbench-node-id]').length,
        };
      }),
      '/wait-what inline explanation rendered',
    );
    assert.equal(waitWhatState.zeroDisk, 'true');
    assert.equal(waitWhatState.hasDiffs, true, 'Learning Track /wait-what must flag local vs root GLOSSARY.md diff');
    assert.match(waitWhatState.explanation, /局部学习词表/);
    assert.equal(waitWhatState.nodeCount, beforeNodeCount, '/wait-what must create ZERO new canvas nodes');
    const afterWaitWhatTree = await snapshotDirTree(wsDir);
    assert.deepEqual(afterWaitWhatTree, beforeWaitWhatTree, '/wait-what must write ZERO files to .phytory/ or workspace');

    // ── 2. /handoff: deterministic redaction, runtime default, archive, $TMPDIR export, Fresh session ──
    await evalShadow((root) => {
      root.querySelector('[data-handoff-trigger="n-handoff-src"]')?.click();
    });
    const handoffInitial = await waitFor(
      () => evalShadow((root) => {
        const panel = root.querySelector('[data-handoff-panel="n-handoff-src"]');
        if (!panel) return null;
        return {
          tier: panel.getAttribute('data-handoff-storage-tier'),
          redactedCount: Number(panel.querySelector('[data-handoff-redacted-count]')?.getAttribute('data-handoff-redacted-count') ?? 0),
          summary: panel.querySelector('[data-handoff-summary]')?.textContent ?? '',
          path: panel.querySelector('[data-handoff-path]')?.getAttribute('data-handoff-path') ?? '',
          hasSuggestedSkills: Boolean(panel.querySelector('[data-handoff-suggested-skills]')),
        };
      }),
      '/handoff panel rendered',
    );
    assert.equal(handoffInitial.tier, 'runtime');
    assert.match(handoffInitial.path, /^\.phytory\/runtime\/handoffs\/.+\.md$/);
    assert.ok(handoffInitial.redactedCount >= 3, `Expected >= 3 redactions, got ${handoffInitial.redactedCount}`);
    assert.doesNotMatch(handoffInitial.summary, /sk-live-secret/);
    assert.doesNotMatch(handoffInitial.summary, /10\.0\.2\.15/);
    assert.doesNotMatch(handoffInitial.summary, /\/Users\/alice\//);
    assert.equal(handoffInitial.hasSuggestedSkills, true);
    assert.equal(existsSync(join(wsDir, handoffInitial.path)), true);

    // Exit 2: Export redacted Markdown to $TMPDIR
    await evalShadow((root) => {
      root.querySelector('[data-handoff-export-btn="n-handoff-src"]')?.click();
    });
    const exportPath = await waitFor(
      () => evalShadow((root) => root.querySelector('[data-handoff-panel="n-handoff-src"] [data-handoff-export-path]')?.getAttribute('data-handoff-export-path') ?? null),
      '/handoff exported to $TMPDIR',
    );
    assert.ok(exportPath.startsWith(exportTmpDir));
    assert.equal(existsSync(exportPath), true);
    const exportedMd = await readFile(exportPath, 'utf8');
    assert.doesNotMatch(exportedMd, /sk-live-secret/);

    // One-click archive from .phytory/runtime/handoffs/ -> .phytory/artifacts/handoffs/
    await evalShadow((root) => {
      root.querySelector('[data-handoff-archive-btn="n-handoff-src"]')?.click();
    });
    const archivedState = await waitFor(
      () => evalShadow((root) => {
        const panel = root.querySelector('[data-handoff-panel="n-handoff-src"]');
        if (panel?.getAttribute('data-handoff-storage-tier') !== 'artifact') return null;
        return panel.querySelector('[data-handoff-path]')?.getAttribute('data-handoff-path') ?? null;
      }),
      '/handoff archived to artifacts/handoffs/',
    );
    assert.match(archivedState, /^\.phytory\/artifacts\/handoffs\/.+\.md$/);
    assert.equal(existsSync(join(wsDir, archivedState)), true);

    // Exit 1: In-app Fresh top-level session launch with non-blocking provenance edge
    await evalShadow((root) => {
      root.querySelector('[data-handoff-continue-btn="n-handoff-src"]')?.click();
    });
    const freshContinue = await waitFor(
      () => evalShadow((root) => {
        const provEdges = root.querySelectorAll('[data-edge-kind="provenance"]').length;
        const freshNodes = [...root.querySelectorAll('[data-workbench-node-id]')]
          .filter((el) => (el.getAttribute('data-workbench-node-id') ?? '').startsWith('handoff-'));
        if (provEdges < 1 || freshNodes.length < 1) return null;
        return { provEdges, freshCount: freshNodes.length };
      }),
      '/handoff launched Fresh top-level session with provenance edge',
    );
    assert.ok(freshContinue.provEdges >= 1);
    assert.ok(freshContinue.freshCount >= 1);

    // ── 3. /chief-of-staff: wiki read, read-only delegation, permission gating, map derivation, rollover ──
    const chiefNodeId = `chief-of-staff:workspace:${WORKSPACE_ID}`;
    await waitFor(
      () => evalShadow((root, cid) => Boolean(root.querySelector(`[data-chief-node="${cid}"]`)), chiefNodeId),
      'pinned workspace Chief of Staff card mounted',
    );

    // Read .phytory/wiki/index.md
    await evalShadow((root, cid) => {
      root.querySelector(`[data-chief-read-wiki="${cid}"]`)?.click();
    }, chiefNodeId);
    await waitFor(
      () => evalShadow((root, cid) => root.querySelector(`[data-chief-node="${cid}"] [data-chief-wiki-status]`)?.getAttribute('data-chief-wiki-status') === 'read', chiefNodeId),
      'Chief wiki/index.md read status stamped',
    );

    // Auto-delegate read-only Wiki Lint -> compact Decision Brief
    await evalShadow((root, cid) => {
      root.querySelector(`[data-chief-delegate-lint="${cid}"]`)?.click();
    }, chiefNodeId);
    const lintBriefText = await waitFor(
      () => evalShadow((root, cid) => {
        const card = root.querySelector(`[data-chief-node="${cid}"] [data-chief-brief-card]`);
        return card?.textContent?.includes('pipeline-notes.md') ? card.textContent : null;
      }, chiefNodeId),
      'Chief Wiki Lint Decision Brief rendered',
    );
    assert.match(lintBriefText, /pipeline-notes\.md/);

    // Permission interception: user-only `/to-spec` & recurring schedule -> Approval Proposal Cards (NO silent run!)
    await evalShadow((root, cid) => {
      root.querySelector(`[data-chief-propose-tospec="${cid}"]`)?.click();
    }, chiefNodeId);
    const toSpecPropId = await waitFor(
      () => evalShadow((root, cid) => {
        const card = root.querySelector(`[data-chief-node="${cid}"] [data-chief-proposal-card]`);
        return card?.getAttribute('data-chief-proposal-card') ?? null;
      }, chiefNodeId),
      'user-only /to-spec intercepted into Approval Proposal Card',
    );

    await evalShadow((root, cid) => {
      root.querySelector(`[data-chief-propose-loop="${cid}"]`)?.click();
    }, chiefNodeId);
    const hasLoopRoute = await waitFor(
      () => evalShadow((root, cid) => {
        const list = root.querySelector(`[data-chief-proposals-list="${cid}"]`);
        return list?.textContent?.includes('/loop-me') ? true : null;
      }, chiefNodeId),
      'recurring schedule proposal routed to /loop-me',
    );
    assert.equal(hasLoopRoute, true);

    // Explicit human click approval resolves the proposal
    await evalShadow((root, pid) => {
      root.querySelector(`[data-chief-proposal-approve="${pid}"]`)?.click();
    }, toSpecPropId);
    await waitFor(
      () => evalShadow((root, pid) => !root.querySelector(`[data-chief-proposal-card="${pid}"]`), toSpecPropId),
      'human-approved proposal resolved cleanly',
    );

    // Derive optional per-map topic chief sharing `.phytory/wiki/`
    await waitFor(
      () => evalShadow((root) => Boolean(root.querySelector('[data-chief-derive-map="batch-drift"]'))),
      'effort map chief derivation button visible',
    );
    await evalShadow((root) => {
      root.querySelector('[data-chief-derive-map="batch-drift"]')?.click();
    });
    const mapChiefNodeId = `chief-of-staff:map:${WORKSPACE_ID}:batch-drift`;
    await waitFor(
      () => evalShadow((root, mid) => Boolean(root.querySelector(`[data-chief-node="${mid}"]`)), mapChiefNodeId),
      'per-map topic chief node created outside blocking DAG',
    );

    // Smart Zone over-threshold (>= 150k) one-click "Wiki digest + /handoff rolling continuation"
    await evalShadow((root, cid) => {
      root.querySelector(`[data-chief-rollover-btn="${cid}"]`)?.click();
    }, chiefNodeId);
    const rolloverState = await waitFor(
      () => evalShadow((root, cid) => {
        const node = root.querySelector(`[data-chief-node="${cid}"]`);
        if (!node) return null;
        const tokens = Number(node.getAttribute('data-chief-tokens') ?? -1);
        const hasHistory = Boolean(node.querySelector(`[data-chief-history-list="${cid}"]`));
        return tokens === 0 && hasHistory ? { tokens, hasHistory } : null;
      }, chiefNodeId),
      'Chief rolled over cleanly into Fresh session with tokenCount=0 and archived history pointer',
    );
    assert.equal(rolloverState.tokens, 0);
    assert.equal(rolloverState.hasHistory, true);

    const wikiIndexAfter = await readFile(join(wsDir, '.phytory', 'wiki', 'index.md'), 'utf8');
    assert.match(wikiIndexAfter, /chief-consensus\.md/, 'Rollover must write durable Wiki digest & update wiki/index.md');

    console.log('[verify_canvas_phytory_handoff_chief] PASS: 1440x900 /wait-what zero-disk/zero-node & glossary diff, /handoff redaction + archive + dual exits, /chief-of-staff wiki-read + AFK Decision Brief + human approval gate + map chief + >=150k rolling continuation all verified.');
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) await server.close().catch(() => {});
    await rm(wsDir, { recursive: true, force: true });
    await rm(exportTmpDir, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error('[verify_canvas_phytory_handoff_chief] FAIL:', error);
  process.exit(1);
});
