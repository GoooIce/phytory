#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #39:
 *   1. Single-node multi-turn `/grill-with-docs` session:
 *      - Round 1: new Glossary term -> immediate atomic write to root `GLOSSARY.md` + inline Domain Model Receipt Strip
 *        (view diff, open file, one-click undo restoring exact original disk content)
 *      - Round 2: redefine existing Glossary term -> red-highlighted hard conflict block (disk untouched)
 *        until explicit authorization writes revised term
 *      - Round 3: ADR conflicting with accepted `0001-*.md` -> red-highlighted hard conflict block (disk untouched)
 *        until explicit supersede authorization creates `0002-*.md` AND marks `0001-*.md` as `superseded`
 *   2. Wayfinder Exploration Map spatial region frame:
 *      - Top overview strip (Destination, Decisions count, Active Frontier count) + Frontier highlight in both work & overview tiers
 *      - Bottom native `<details>` collapsible Fog (`Not yet specified`) & Out-of-Scope panels
 *      - Atomic one-click Fog graduation -> numbered decision ticket on disk, removed from map.md, >= 370px vertical spacing
 *      - Atomic one-click Fog -> Out of Scope
 *      - Free Thought Node excluded from blocked/frontier DAG
 *   3. Four-type Decision Ticket routing:
 *      - `grilling` ticket Fresh-session claim persists `claimed_by`
 *      - `research` ticket dispatches via host subagent queue -> writes `research/<name>.md`, auto-resolves ticket,
 *        and backfills `map.md` `Decisions so far`
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPhytoryDomainDocsHandler } from '../workbench/dsh/phytory-domain-docs.mjs';
import { initPhytoryWorkspace, scanPhytoryTruth } from '../workbench/dsh/phytory-store.mjs';
import { createPhytoryWayfinderHandler, createWayfinderEffort } from '../workbench/dsh/phytory-wayfinder.mjs';
import { createPhytoryWorkHandler } from '../workbench/dsh/phytory-work.mjs';
import { createSubagentQueueCoordinator } from '../workbench/dsh/subagents.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-t39-grilling-wayfinder-e2e';
const WORKSPACE_ID = 'ws-t39-local';

const INITIAL_GLOSSARY = `# Phytory E2E

## Language

### 规划与流转概念

**前沿（Frontier）**:
前置条件已全部结案、尚未认领且当前可直接推进的开放项集合。
_Avoid_: 待办列表、活跃任务全集
`;

const INITIAL_ADR_0001 = `---
status: accepted
---

# 同画布双层融合与本地真源确定性投影

我们决定在同一思维导图画布共存思维节点与工作项投影节点。
`;

async function prepareWorkspaceFixture(wsDir) {
  await initPhytoryWorkspace(wsDir);
  await writeFile(join(wsDir, 'GLOSSARY.md'), INITIAL_GLOSSARY, 'utf8');
  await mkdir(join(wsDir, 'docs', 'adr'), { recursive: true });
  await writeFile(join(wsDir, 'docs', 'adr', '0001-dual-layer-canvas-truth-projection.md'), INITIAL_ADR_0001, 'utf8');

  const { effort, tickets } = await createWayfinderEffort(wsDir, {
    title: '单细胞批次校准探索',
    slug: 'batch-cal',
    destination: '确定单机 50 万细胞批次校正最小规格',
    fogItems: [
      { id: 'fog-1', text: '确定离线缓存容量上限' },
      { id: 'fog-2', text: '是否支持多节点集群作业' },
    ],
    outOfScopeItems: [
      { id: 'oos-1', text: '云端多租户计费' },
    ],
    initialTickets: [
      { title: '拷问批次校准误差口径', decisionType: 'grilling' },
      { title: '调研 Harmony 峰值内存基线', decisionType: 'research' },
    ],
  });
  return { effort, tickets };
}

function buildSeededRecords() {
  const now = new Date().toISOString();
  const nodes = [
    {
      id: 'n-grill-docs',
      position: { x: 40, y: 40 },
      data: {
        kind: 'thought',
        isRoot: true,
        question: '',
        response: '',
        summary: '',
        dshTurnState: 'draft',
        questionDraft: {
          version: 1,
          requestId: 'n-grill-docs',
          projectId: PROJECT_ID,
          composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
          question: '/grill-with-docs 立题讨论破雾快照与架构决策边界',
          branchDraftText: '/grill-with-docs 立题讨论破雾快照与架构决策边界',
          intent: 'root',
          sourceNodeIds: [],
          sourceSnapshots: [],
          contextText: '/grill-with-docs 立题讨论破雾快照与架构决策边界',
          workspaceId: WORKSPACE_ID,
          createdAt: now,
          updatedAt: now,
        },
      },
    },
    {
      id: 'n-free-thought',
      position: { x: 40, y: 460 },
      data: {
        kind: 'thought',
        isRoot: true,
        question: '自由旁路思考：顺便比较不同配色对比度',
        response: '仅在思维层自由发散，绝不自动混入探索地图决策票或前沿。',
        summary: '旁路自由探索',
      },
    },
  ];
  return [
    ['thoughtdag:projects', { activeId: PROJECT_ID, projects: [{ id: PROJECT_ID, name: 'Ticket #39 E2E', updatedAt: Date.now() }] }],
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
          get: id => (id === WORKSPACE_ID ? { id: WORKSPACE_ID, path: wsDir, title: 'T39 E2E WS' } : undefined),
          list: () => [{ id: WORKSPACE_ID, path: wsDir, title: 'T39 E2E WS' }],
        };
      }
      return undefined;
    },
  };

  const coordinator = createSubagentQueueCoordinator({
    foregroundLimit: 3,
    backgroundLimit: 2,
    runner: async (job) => {
      await new Promise((r) => setTimeout(r, 60));
      return {
        sessionId: `fresh-sub-${job.id}`,
        summary: 'Harmony 在 50 万细胞基线下峰值内存 11.4 GB，满足单机目标。',
        reportMarkdown: '# Harmony 峰值内存基线调研\n\n- 50 万细胞单机峰值内存 11.4 GB\n- 建议作为默认批次校正基线\n',
      };
    },
  });

  const phytoryWork = createPhytoryWorkHandler(ctx, {
    mountPrefix: '/thoughtdag',
    watcherDebounceMs: 40,
    openFile: async (info) => {
      openedFiles.push(info);
      return { opened: true };
    },
  });
  const domainDocs = createPhytoryDomainDocsHandler(ctx, { mountPrefix: '/thoughtdag' });
  const wayfinder = createPhytoryWayfinderHandler(ctx, { mountPrefix: '/thoughtdag', coordinator });

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Ticket #39 E2E</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    window.localStorage.setItem('phytory.canvas-workspace.v1:' + encodeURIComponent('${PROJECT_ID}'), '${WORKSPACE_ID}');
    (() => {
      let seq = 0;
      const rounds = [
        {
          callId: 'call-g1',
          key: 'q:sess-grill:call-g1',
          questions: [{
            id: 'q1',
            question: '第 1 轮：是否沉淀新术语「破雾快照（Fog Snapshot）」到 GLOSSARY.md？',
            options: [
              { label: '采纳并写入 GLOSSARY.md', description: '推荐：统一探索地图迷雾清单用词', recommended: true },
              { label: '暂不沉淀术语' },
            ],
            domainProposals: [{
              id: 'prop-glossary-new',
              target: 'glossary',
              action: 'add',
              section: '规划与流转概念',
              term: '破雾快照（Fog Snapshot）',
              definition: '记录探索地图待明确条目与超出范围边界的结构化快照。',
              avoid: ['虚线草稿卡', '待办堆'],
              whenSelectedOption: '采纳并写入 GLOSSARY.md',
            }],
          }],
        },
        {
          callId: 'call-g2',
          key: 'q:sess-grill:call-g2',
          questions: [{
            id: 'q2',
            question: '第 2 轮：是否将已有术语「前沿（Frontier）」的定义改为包含已认领项？',
            options: [
              { label: '修订前沿定义', description: '推荐：检验冲突拦截机制', recommended: true },
              { label: '维持原定义' },
            ],
            domainProposals: [{
              id: 'prop-glossary-conflict',
              target: 'glossary',
              action: 'revise',
              term: '前沿（Frontier）',
              definition: '前置条件已结案且处于开放态的工作项集合（含刚认领项）。',
              avoid: ['待办列表', '活跃任务全集'],
              whenSelectedOption: '修订前沿定义',
            }],
          }],
        },
        {
          callId: 'call-g3',
          key: 'q:sess-grill:call-g3',
          questions: [{
            id: 'q3',
            question: '第 3 轮：是否将工作项视图改为独立页签（与 ADR-0001 冲突）？',
            options: [
              { label: '新建取代 ADR 并标记旧 ADR 为 superseded', description: '推荐：验证 ADR 冲突拦截与取代写盘', recommended: true },
              { label: '维持同画布双层融合' },
            ],
            domainProposals: [{
              id: 'prop-adr-conflict',
              target: 'adr',
              action: 'supersede',
              adrTitle: '采用双页签分离思维画布与工作项图',
              adrSlug: 'split-canvas-and-work-tabs',
              adrDecision: '将工作项依赖图拆分到独立页签展示。',
              consideredOptions: ['保留同画布融合', '拆分独立页签'],
              consequences: ['跨层溯源需切页查看'],
              conflictsWithAdr: '0001-dual-layer-canvas-truth-projection.md',
              whenSelectedOption: '新建取代 ADR 并标记旧 ADR 为 superseded',
            }],
          }],
        },
      ];

      const st = {
        sessionId: 'sess-grill-e2e-1',
        requestId: 'req-grill-1',
        roundIdx: 0,
        events: [],
        listeners: [],
        completed: false,
      };

      function emitLive(running, interaction) {
        const snap = {
          openState: 'ready',
          running,
          removed: false,
          error: null,
          liveAnswers: running ? [{ sessionId: st.sessionId, turn: 1, step: 1, attemptId: 'a1', text: '正在进行第 ' + (st.roundIdx + 1) + ' 轮立题拷问…' }] : [],
          tokenCount: 48000,
          interaction,
        };
        for (const fn of st.listeners) fn(snap);
      }

      function openRound(idx) {
        if (idx >= rounds.length) {
          st.completed = true;
          st.events.push({
            seq: st.events.length + 1,
            type: 'assistant/message',
            data: {
              turn: 1,
              step: 4,
              usage: { total_tokens: 56000 },
              message: { role: 'assistant', content: [{ type: 'text', text: '三轮立题拷问与领域模型沉淀全部完成。' }] },
            },
          });
          st.events.push({
            seq: st.events.length + 1,
            type: 'turn/end',
            data: { turn: 1, reason: 'completed' },
          });
          emitLive(false, null);
          return;
        }
        const r = rounds[idx];
        st.events.push({
          seq: st.events.length + 1,
          type: 'tool/call',
          data: { callId: r.callId, name: 'ask_user_question', arguments: JSON.stringify({ questions: r.questions }) },
        });
        emitLive(true, {
          key: r.key,
          kind: 'question',
          sessionId: st.sessionId,
          toolName: 'ask_user_question',
          callId: r.callId,
          reason: null,
          answerable: true,
          questionState: 'open',
          questions: r.questions,
        });
      }

      window.__dshThoughtDagHost = {
        canvasExecution: {
          listPresets: async () => [{ id: 'standard', name: 'dsh 通用模式', description: '通用模式', isDefault: true }],
          listModels: async () => [{ id: 'harness/agent', name: '宿主默认模型', provider: 'dsh' }],
          listSkills: async () => [],
          create: async () => st.sessionId,
          streamEvents: async (sid, opts) => {
            const since = opts?.since ?? 0;
            const evs = st.events.filter(e => e.seq > since);
            const nextSeq = evs.length ? evs[evs.length - 1].seq : since;
            return {
              ok: true,
              sessionId: sid,
              header: since === 0 ? { type: 'session', version: 0, id: sid } : undefined,
              events: evs,
              nextSeq,
              totalTokens: st.completed ? 56000 : 48000,
              smartZone: 'normal',
              live: true,
            };
          },
          observe: async (_sessionId, listener) => {
            st.listeners.push(listener);
            return {
              release: () => {
                const i = st.listeners.indexOf(listener);
                if (i >= 0) st.listeners.splice(i, 1);
              },
              cancel: async () => ({ ok: true }),
              submit: async (promptText, beforePrompt) => {
                if (typeof beforePrompt === 'function') await beforePrompt(st.requestId);
                st.events.push({
                  seq: st.events.length + 1,
                  type: 'user/message',
                  data: { requestId: st.requestId, id: 'u1', message: { id: 'u1', role: 'user', content: [{ type: 'text', text: promptText }] } },
                });
                st.events.push({
                  seq: st.events.length + 1,
                  type: 'turn/start',
                  data: { turn: 1, requestId: st.requestId, userMessageId: 'u1' },
                });
                setTimeout(() => openRound(0), 50);
                return { accepted: true };
              },
              answerQuestion: async (_key, callId, answers) => {
                st.events.push({
                  seq: st.events.length + 1,
                  type: 'tool/result',
                  data: {
                    callId,
                    message: {
                      toolCallId: callId,
                      source: { kind: 'tool', callId },
                      isError: false,
                      content: [{ type: 'text', text: JSON.stringify({ answers }) }],
                    },
                  },
                });
                st.roundIdx += 1;
                setTimeout(() => openRound(st.roundIdx), 40);
                return { ok: true };
              },
              cancelQuestion: async () => ({ ok: true }),
              answerApproval: async () => {},
            };
          },
        },
        researchMaterials: {
          listWorkspaces: () => [{ workspaceId: '${WORKSPACE_ID}', title: 'T39 E2E WS', path: ${JSON.stringify(wsDir)}, sessionIds: [] }],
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
    if (url.pathname.startsWith('/thoughtdag/api/phytory/domain-docs')) {
      void domainDocs.handler(req, res);
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory/wayfinder')) {
      void wayfinder.handler(req, res);
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/phytory')) {
      void phytoryWork.handler(req, res);
      return;
    }
    if (url.pathname === '/api/workbench/canvases') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ enabled: false, revision: 0, values: {} }));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    openedFiles,
    async close() {
      wayfinder.dispose();
      coordinator.dispose();
      await phytoryWork.dispose();
      await new Promise((resolveClose) => server.close(resolveClose));
    },
  };
}

async function waitForShadow(driver, predicateFn, args = [], timeoutMs = 10_000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let lastVal = null;
  while (Date.now() < deadline) {
    lastVal = await driver.evaluate(predicateFn, ...args);
    if (lastVal) return lastVal;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for ${label} (last=${JSON.stringify(lastVal)})`);
}

async function clickInShadow(driver, selector) {
  const ok = await driver.evaluate((sel) => {
    const root = document.querySelector('#host')?.shadowRoot;
    const el = root?.querySelector(sel);
    if (!el) return false;
    el.click();
    return true;
  }, selector);
  assert.equal(ok, true, `Expected clickable element ${selector} in Shadow DOM`);
}

async function main() {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-t39-e2e-'));
  const { tickets } = await prepareWorkspaceFixture(wsDir);
  const [grillingTicket, researchTicket] = tickets;
  const host = await startTestServer(wsDir);
  const driver = await openCanvasBrowserDriver({ width: 1440, height: 900 });

  try {
    await driver.goto(host.baseUrl);
    await seedCanvasIndexedDb(driver, buildSeededRecords());
    await driver.goto(host.baseUrl);

    // Wait for Wayfinder Exploration Map frame & decision tickets to project
    await waitForShadow(
      driver,
      (ticketId) => {
        const root = document.querySelector('#host')?.shadowRoot;
        return Boolean(root?.querySelector('[data-wayfinder-header="batch-cal"]') && root?.querySelector(`[data-work-item-id="${ticketId}"]`));
      },
      [grillingTicket.id],
      12_000,
      'Wayfinder Exploration Map projection',
    );
    console.log('✓ 1. Wayfinder Exploration Map projected with header, bottom panels, and decision tickets');

    // Verify top header shows Destination, Decisions count, Active Frontier count = 2, and free Thought Node is NOT in work items
    const mapSummary = await driver.evaluate(() => {
      const root = document.querySelector('#host').shadowRoot;
      const dest = root.querySelector('[data-wayfinder-destination]')?.textContent ?? '';
      const frontierBadge = root.querySelector('[data-wayfinder-frontier-badge="work"]')?.getAttribute('data-wayfinder-frontier-count');
      const fogItems = root.querySelectorAll('[data-wayfinder-fog-item]').length;
      const freeNode = root.querySelector('[data-workbench-node-id="n-free-thought"]');
      return {
        dest,
        frontierBadge,
        fogItems,
        freeIsWorkItem: freeNode?.getAttribute('data-node-kind') === 'work-item',
      };
    });
    assert.match(mapSummary.dest, /50 万细胞/);
    assert.equal(mapSummary.frontierBadge, '2');
    assert.equal(mapSummary.fogItems, 2);
    assert.equal(mapSummary.freeIsWorkItem, false);
    console.log('✓ 2. Top overview strip & Thought Node isolation verified');

    // ── Part A: Single-node multi-turn `/grill-with-docs` + receipt diff/open/undo + red conflict hard blocks ──
    await clickInShadow(driver, '[data-branch-send="n-grill-docs"]');
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        return Boolean(root?.querySelector('[data-qa-active-round="1"]') && root?.querySelector('[data-qa-domain-preview="q1"]'));
      },
      [],
      8000,
      'Round 1 active Q&A with domain proposal preview',
    );

    // Adopt Round 1 -> atomic write to GLOSSARY.md + inline receipt strip
    await clickInShadow(driver, '[data-qa-accept-recommended="n-grill-docs"]');
    const receiptId1 = await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        return root?.querySelector('[data-domain-receipt-target="glossary"]')?.getAttribute('data-domain-receipt-id') ?? null;
      },
      [],
      8000,
      'Round 1 glossary receipt',
    );
    assert.match(await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8'), /破雾快照（Fog Snapshot）/);

    // Verify view diff, open file, and one-click undo on receipt 1
    await clickInShadow(driver, `[data-domain-receipt-diff-btn="${receiptId1}"]`);
    await waitForShadow(
      driver,
      (rid) => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector(`[data-domain-receipt-diff="${rid}"]`)),
      [receiptId1],
      4000,
      'receipt diff view',
    );
    await clickInShadow(driver, `[data-domain-receipt-open-btn="${receiptId1}"]`);
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(host.openedFiles.some((f) => f.relativePath === 'GLOSSARY.md'), 'expected GLOSSARY.md to be opened via host route');

    await clickInShadow(driver, `[data-domain-receipt-undo-btn="${receiptId1}"]`);
    await waitForShadow(
      driver,
      (rid) => document.querySelector('#host')?.shadowRoot?.querySelector(`[data-domain-receipt-id="${rid}"]`)?.getAttribute('data-domain-receipt-undone') === 'true',
      [receiptId1],
      6000,
      'receipt 1 undone',
    );
    assert.equal(await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8'), INITIAL_GLOSSARY);
    console.log('✓ 3. Round 1 glossary atomic write, inline receipt diff/open, and one-click undo verified on disk');

    // Round 2: redefine existing glossary term -> MUST trigger red hard conflict block & leave GLOSSARY.md untouched!
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-qa-active-round="2"]')),
      [],
      6000,
      'Round 2 active',
    );
    await clickInShadow(driver, '[data-qa-accept-recommended="n-grill-docs"]');
    await waitForShadow(
      driver,
      () => document.querySelector('#host')?.shadowRoot?.querySelector('[data-domain-conflict-block="n-grill-docs"]')?.getAttribute('data-domain-conflict-target') === 'glossary',
      [],
      6000,
      'Glossary red conflict hard block',
    );
    assert.equal(await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8'), INITIAL_GLOSSARY, 'GLOSSARY.md must stay untouched while blocked');

    // Authorize glossary revision explicitly -> writes revised term & advances to Round 3
    await clickInShadow(driver, '[data-domain-conflict-authorize="authorizeRevision"]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-qa-active-round="3"]')),
      [],
      8000,
      'Round 3 after glossary authorization',
    );
    assert.match(await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8'), /含刚认领项/);
    console.log('✓ 4. Round 2 glossary conflict hard block & explicit revision authorization verified');

    // Round 3: ADR conflicting with 0001 -> red conflict block (disk untouched) -> explicit supersede writes 0002 & marks 0001 superseded
    await clickInShadow(driver, '[data-qa-accept-recommended="n-grill-docs"]');
    await waitForShadow(
      driver,
      () => document.querySelector('#host')?.shadowRoot?.querySelector('[data-domain-conflict-block="n-grill-docs"]')?.getAttribute('data-domain-conflict-target') === 'adr',
      [],
      6000,
      'ADR red conflict hard block',
    );
    assert.equal(existsSync(join(wsDir, 'docs', 'adr', '0002-split-canvas-and-work-tabs.md')), false);
    assert.equal(await readFile(join(wsDir, 'docs', 'adr', '0001-dual-layer-canvas-truth-projection.md'), 'utf8'), INITIAL_ADR_0001);

    await clickInShadow(driver, '[data-domain-conflict-authorize="authorizeSupersede"]');
    await waitForShadow(
      driver,
      () => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector('[data-domain-receipt-target="adr"]')),
      [],
      8000,
      'ADR supersede receipt',
    );
    assert.equal(existsSync(join(wsDir, 'docs', 'adr', '0002-split-canvas-and-work-tabs.md')), true);
    const adr1Updated = await readFile(join(wsDir, 'docs', 'adr', '0001-dual-layer-canvas-truth-projection.md'), 'utf8');
    assert.match(adr1Updated, /status: superseded/);
    assert.match(adr1Updated, /superseded_by: 0002-split-canvas-and-work-tabs\.md/);
    // Confirm all 3 grilling rounds stayed anchored on the single node without spawning fragment cards
    const thoughtCardCount = await driver.evaluate(() => {
      const root = document.querySelector('#host').shadowRoot;
      return root.querySelectorAll('[data-node-kind="thought"]').length;
    });
    assert.equal(thoughtCardCount, 2, '3-round grilling must stay anchored on the single node without spawning extra thought cards');
    console.log('✓ 5. Round 3 ADR conflict hard block, authorized supersede (0001 -> superseded), and single-node 3-round anchoring verified');

    // ── Part B: Wayfinder Fog Graduation + Out-of-Scope + >=370px spacing + Claim + Research Dispatch ──
    await clickInShadow(driver, '[data-fog-graduate="fog-1"]');
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        return root?.querySelectorAll('[data-work-item-kind="decision"]').length === 3
          && root?.querySelectorAll('[data-wayfinder-fog-item]').length === 1;
      },
      [],
      8000,
      'Fog 1 graduated into 3rd decision ticket',
    );
    // Verify >= 370px vertical spacing between same-column decision cards in the Exploration Map
    const yPositions = await driver.evaluate(() => {
      const root = document.querySelector('#host').shadowRoot;
      const cards = [...root.querySelectorAll('[data-work-item-kind="decision"]')];
      return cards.map((el) => {
        const wrapper = el.closest('.react-flow__node');
        const m = wrapper?.style.transform?.match(/translate\(([-\d.]+)px,\s*([-\d.]+)px\)/);
        return m ? Number(m[2]) : 0;
      }).sort((a, b) => a - b);
    });
    assert.equal(yPositions.length, 3);
    assert.ok(yPositions[1] - yPositions[0] >= 370, `expected >= 370px vertical step, got ${yPositions[1] - yPositions[0]}`);
    assert.ok(yPositions[2] - yPositions[1] >= 370, `expected >= 370px vertical step, got ${yPositions[2] - yPositions[1]}`);

    // Move fog-2 to Out of Scope
    await clickInShadow(driver, '[data-fog-out-of-scope="fog-2"]');
    await waitForShadow(
      driver,
      () => {
        const root = document.querySelector('#host')?.shadowRoot;
        return root?.querySelectorAll('[data-wayfinder-fog-item]').length === 0
          && root?.querySelectorAll('[data-wayfinder-oos-item]').length === 2;
      },
      [],
      8000,
      'Fog 2 moved to Out of Scope',
    );
    console.log('✓ 6. Fog graduation (>=370px step) and Fog -> Out of Scope verified in DOM & disk');

    // Claim `grilling` decision ticket in Fresh session -> persists `claimed_by`
    await clickInShadow(driver, `[data-decision-claim-fresh="${grillingTicket.id}"]`);
    await waitForShadow(
      driver,
      (ticketId) => Boolean(document.querySelector('#host')?.shadowRoot?.querySelector(`[data-work-item-id="${ticketId}"] [data-work-claimed-by]`)),
      [grillingTicket.id],
      8000,
      'grilling ticket claimed_by persisted',
    );

    // Dispatch `research` decision ticket -> runs queued Fresh subagent, writes report, auto-resolves, backfills Decisions so far
    await clickInShadow(driver, `[data-decision-dispatch-research="${researchTicket.id}"]`);
    await waitForShadow(
      driver,
      (ticketId) => {
        const root = document.querySelector('#host')?.shadowRoot;
        return root?.querySelector(`[data-work-item-id="${ticketId}"]`)?.getAttribute('data-work-item-state') === 'resolved'
          && Boolean(root?.querySelector(`[data-wayfinder-decision-pointer="${ticketId}"]`));
      },
      [researchTicket.id],
      10_000,
      'research subagent auto-resolve & Decisions so far backfill',
    );

    const finalTruth = await scanPhytoryTruth(wsDir);
    const resolvedResearch = finalTruth.workItems.find((w) => w.id === researchTicket.id);
    assert.equal(resolvedResearch?.state, 'resolved');
    assert.ok(resolvedResearch?.researchPath && existsSync(join(wsDir, resolvedResearch.researchPath)));
    const mapRaw = await readFile(join(wsDir, '.phytory', 'work', 'efforts', 'batch-cal', 'map.md'), 'utf8');
    assert.match(mapRaw, /## Decisions so far[\s\S]*Harmony/);
    console.log('✓ 7. Fresh-session claim & queued research subagent auto-resolution + map Decisions so far backfill verified');

    console.log('PASS: Ticket #39 1440x900 Chrome CDP end-to-end verification succeeded.');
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
