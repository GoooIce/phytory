#!/usr/bin/env node
/**
 * Desktop 1440x900 real-browser Chrome CDP end-to-end verification for Ticket #37:
 *   - Metadata-driven `/` slash menu (methodology vs research-action groups, workspace signals, invocation badges)
 *   - `/ask-phytory` pure router action card (1-3 entries + context pointers + <= 1 disambiguation note)
 *     - Work-item entry creates/opens Work-Item Projection Node + non-blocking provenance edge
 *     - Research-action entry spawns prefilled Thought Node on the right
 *   - Unlimited multi-turn inline `ask_user_question` Q&A on a single continuous session
 *     - Q1/Q2 numbering, recommendation & rationale, top "按推荐采纳本轮", custom note, cancel
 *     - Collapsed decided-points strip + Right Drawer full read
 *   - Smart Zone 3-tier header indicator (<70% clean, >=70%/120k warn, >=150k over)
 *   - Zero mid-phase auto-compact & 5-option fixed-priority Phase Boundary bar
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPhytoryWorkHandler } from '../workbench/dsh/phytory-work.mjs';
import { initPhytoryWorkspace } from '../workbench/dsh/phytory-store.mjs';
import { createSkillsHandler } from '../workbench/dsh/skills.mjs';
import { createSubagentsHandler } from '../workbench/dsh/subagents.mjs';
import { openCanvasBrowserDriver, seedCanvasIndexedDb } from './lib/canvas-cdp-driver.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_PATH = join(ROOT, 'workbench/dist/workbench.mjs');
const PROJECT_ID = 'proj-t37-e2e';
const WORKSPACE_ID = 'ws-t37-local';

function buildSeededRecords() {
  const now = new Date().toISOString();
  const nodes = [
    // 1. Draft node to test metadata-driven `/` slash menu
    {
      id: 'n-slash-draft',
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
          requestId: 'n-slash-draft',
          projectId: PROJECT_ID,
          composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
          question: '',
          branchDraftText: '',
          intent: 'root',
          sourceNodeIds: [],
          sourceSnapshots: [],
          contextText: '',
          workspaceId: WORKSPACE_ID,
          createdAt: now,
          updatedAt: now,
        },
      },
    },
    // 2. /ask-phytory node with structured phytory-route/1 action card (zero regex!)
    {
      id: 'n-router',
      position: { x: 40, y: 360 },
      data: {
        kind: 'thought',
        question: '/ask-phytory 合作者发来一组批次漂移异常，想先核查是否重复，同时也想查一下最新文献基线',
        response: '已对照全量禾络技能目录完成路由，给出接诊与文献审计两个直达入口。',
        summary: '/ask-phytory 路由完成',
        tokenCount: 52_000, // < 70% -> normal (clean header!)
        dshTurnState: 'completed',
        phaseBoundaryReady: false,
        phytoryRouteCards: [
          {
            schema_version: 'phytory-route/1',
            summary: '建议先用 /triage 立接诊单做五步查重，并行用 /lit-review 补充开放文献对照。',
            entries: [
              {
                skill: 'triage',
                label: '新建接诊单并查重',
                role: 'methodology',
                actionKind: 'work-item',
                workItemKind: 'triage',
                suggestedTitle: '合作者批次漂移异常接诊',
                prefillPrompt: '按三分类查重与五态分诊规则评估批次漂移异常线索。',
                contextPointers: [
                  { label: '来源思维节点', ref: 'n-router', kind: 'node' },
                ],
                rationale: '外部线索尚未确认是否已覆盖或需进排除记忆，先接诊最轻。',
              },
              {
                skill: 'lit-review',
                label: '派生文献审计思维卡',
                role: 'research-action',
                actionKind: 'research-thought',
                prefillPrompt: '检索近五年批次效应校正基线文献并核验撤稿状态。',
                contextPointers: [
                  { label: '工作区百科', ref: '.phytory/wiki/index.md', kind: 'wiki' },
                ],
                rationale: '文献调研留在自由思维层，不污染本地工作项依赖图。',
              },
            ],
            disambiguation: {
              comparedSkills: ['triage', 'diagnosing-bugs'],
              note: '线索还没稳定复现变红前先走 /triage；确认可复现报错后再进 /diagnosing-bugs。',
            },
          },
        ],
      },
    },
    // 3. Multi-turn Q&A draft node that runs live 3-round ask_user_question session
    {
      id: 'n-multi-qa',
      position: { x: 520, y: 40 },
      data: {
        kind: 'thought',
        question: '',
        response: '',
        summary: '',
        dshTurnState: 'draft',
        questionDraft: {
          version: 1,
          requestId: 'n-multi-qa',
          projectId: PROJECT_ID,
          composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
          question: '/grill-with-docs 讨论多轮立题问答与术语沉淀边界',
          branchDraftText: '/grill-with-docs 讨论多轮立题问答与术语沉淀边界',
          intent: 'root',
          sourceNodeIds: [],
          sourceSnapshots: [],
          contextText: '/grill-with-docs 讨论多轮立题问答与术语沉淀边界',
          workspaceId: WORKSPACE_ID,
          createdAt: now,
          updatedAt: now,
        },
      },
    },
    // 4. Smart Zone WARN node (>= 70% / 124k) at Phase Boundary
    {
      id: 'n-sz-warn',
      position: { x: 1000, y: 40 },
      data: {
        kind: 'thought',
        question: '阶段收口：探索地图已定稿，准备切入规格',
        response: '三张核心决策票已结案，可以进入下一阶段。',
        summary: '探索地图已收口',
        tokenCount: 124_000,
        dshSessionId: 'sess-warn-1',
        dshTurnState: 'completed',
        phaseBoundaryReady: true,
        phaseBoundaryDismissed: false,
      },
    },
    // 5. Smart Zone OVER node (>= 150k) running mid-phase -> MUST NOT show Phase Boundary or auto-compact
    {
      id: 'n-sz-over-running',
      position: { x: 1000, y: 380 },
      data: {
        kind: 'thought',
        question: '阶段中途高占用运行中会话',
        response: '正在分析长上下文数据，尚未到达阶段边界。',
        summary: '第 4 步 · 正在执行工具 read_file',
        tokenCount: 156_000,
        dshSessionId: 'sess-over-mid',
        dshTurnState: 'running',
        phaseBoundaryReady: false,
      },
    },
  ];
  return [
    ['thoughtdag:projects', { activeId: PROJECT_ID, projects: [{ id: PROJECT_ID, name: 'Ticket 37 E2E', updatedAt: Date.now() }] }],
    [`thoughtdag:project:${PROJECT_ID}`, { version: 1, state: { nodes, edges: [] } }],
  ];
}

async function startServer(wsDir) {
  const bundleJs = await readFile(BUNDLE_PATH, 'utf8');
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: (id) => (id === WORKSPACE_ID ? { id: WORKSPACE_ID, path: wsDir, title: 'T37 Workspace' } : undefined),
          list: () => [{ id: WORKSPACE_ID, path: wsDir, title: 'T37 Workspace' }],
        };
      }
      return undefined;
    },
  };
  const phytory = createPhytoryWorkHandler(ctx, { mountPrefix: '/thoughtdag', watcherDebounceMs: 40 });
  const skillsHandler = createSkillsHandler(ctx, {
    defaultCwd: wsDir,
    skillRegistry: {
      async list() {
        return [
          { name: 'ask-phytory', description: '禾络技能纯路由', source: 'project-dsh', invocation: { modelInvocable: false, userInvocable: true } },
          { name: 'setup-ts-deep-modules', description: 'TS 深模块边界校验', source: 'project-dsh', invocation: { modelInvocable: false, userInvocable: true } },
          { name: 'lit-review', description: '开放文献检索与审计', source: 'project-dsh', invocation: { modelInvocable: false, userInvocable: true } },
          { name: 'flint-charts', description: '探索与统计图表', source: 'project-dsh', invocation: { modelInvocable: true, userInvocable: true } },
        ];
      },
    },
  });
  const subagents = createSubagentsHandler(ctx, {
    runner: async (job) => ({ sessionId: `sub-${job.id}` }),
  });

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Phytory Ticket #37 E2E</title>
  <style>html, body, #host { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }</style>
</head>
<body>
  <div id="host"></div>
  <script>
    window.localStorage.setItem('phytory.canvas-workspace.v1:' + encodeURIComponent('${PROJECT_ID}'), '${WORKSPACE_ID}');

    // Deterministic live multi-turn ask_user_question dsh host stub
    const qaRoundsSpec = [
      {
        callId: 'qa-call-1',
        questions: [
          {
            id: 'q-truth',
            question: '本地真源首选什么格式？',
            options: [
              { label: '纯 Markdown + YAML Frontmatter', description: '推荐：兼容外部编辑器与 Git diff', recommended: true },
              { label: '专有二进制库', description: '不利于审阅' },
            ],
          },
          {
            id: 'q-gates',
            question: '默认开启哪些校验？',
            multiSelect: true,
            options: [
              { label: 'Frontmatter 校验', description: '推荐：防止手改破坏结构', recommended: true },
              { label: '依赖成环检测', description: '推荐：保持 DAG 无环', recommended: true },
            ],
          },
        ],
      },
      {
        callId: 'qa-call-2',
        questions: [
          {
            id: 'q-zoom',
            question: '概览档切换是否保持现有滞回倍率？',
            options: [
              { label: '保持 0.75/0.85 滞回', description: '推荐：避免缩放边界抖动', recommended: true },
              { label: '改用单阈值', description: '容易闪烁' },
            ],
          },
        ],
      },
      {
        callId: 'qa-call-3',
        questions: [
          {
            id: 'q-extra',
            question: '第 3 轮可选补充：需要额外导出模板吗？',
            options: [
              { label: '需要', description: '附带模板' },
              { label: '暂不需要', description: '先保持精简' },
            ],
          },
        ],
      },
    ];

    window.__e2eQaState = {
      sessionId: 'sess-live-multi-qa',
      requestId: 'req-live-qa',
      roundIdx: 0,
      events: [],
      listeners: [],
      completed: false,
      cancelledCalls: [],
      answeredCalls: [],
    };

    function emitLiveSnapshot(running, interaction) {
      const snap = {
        openState: 'ready',
        running,
        removed: false,
        error: null,
        liveAnswers: running ? [{ sessionId: window.__e2eQaState.sessionId, turn: 1, step: 1, attemptId: 'a1', text: '正在通过多轮问答收敛方案…' }] : [],
        tokenCount: 126000,
        interaction,
      };
      for (const fn of window.__e2eQaState.listeners) fn(snap);
    }

    function openRound(idx) {
      const st = window.__e2eQaState;
      if (idx >= qaRoundsSpec.length) {
        st.completed = true;
        st.events.push({
          seq: st.events.length + 1,
          type: 'assistant/message',
          data: {
            turn: 1,
            step: 4,
            usage: { total_tokens: 132000 },
            message: { role: 'assistant', content: [{ type: 'text', text: '三轮连续问答已完成，结论已收敛。' }] },
          },
        });
        st.events.push({
          seq: st.events.length + 1,
          type: 'turn/end',
          data: { turn: 1, reason: 'completed' },
        });
        emitLiveSnapshot(false, null);
        return;
      }
      const spec = qaRoundsSpec[idx];
      st.events.push({
        seq: st.events.length + 1,
        type: 'tool/call',
        data: { callId: spec.callId, name: 'ask_user_question', arguments: JSON.stringify({ questions: spec.questions }) },
      });
      emitLiveSnapshot(true, {
        key: 'question:' + st.sessionId + ':' + spec.callId,
        kind: 'question',
        sessionId: st.sessionId,
        toolName: 'ask_user_question',
        callId: spec.callId,
        reason: null,
        answerable: true,
        questionState: 'open',
        questions: spec.questions,
      });
    }

    window.__dshThoughtDagHost = {
      researchMaterials: {
        listWorkspaces: () => [{ workspaceId: '${WORKSPACE_ID}', title: 'T37 Workspace', path: ${JSON.stringify(wsDir)}, sessionIds: [] }],
      },
      canvasExecution: {
        listPresets: async () => [{ id: 'standard', name: 'dsh 通用模式', isDefault: true }],
        listModels: async () => [{ id: 'harness/agent', name: '宿主默认模型', provider: 'dsh' }],
        create: async () => window.__e2eQaState.sessionId,
        streamEvents: async (sid, opts) => {
          const st = window.__e2eQaState;
          const since = opts?.since ?? 0;
          const evs = st.events.filter(e => e.seq > since);
          const nextSeq = evs.length ? evs[evs.length - 1].seq : since;
          return {
            ok: true,
            sessionId: sid,
            header: since === 0 ? { type: 'session', version: 0, id: sid } : undefined,
            events: evs,
            nextSeq,
            totalTokens: st.completed ? 132000 : 126000,
            smartZone: 'warn',
            live: true,
          };
        },
        observe: async (sid, listener) => {
          const st = window.__e2eQaState;
          st.listeners.push(listener);
          return {
            release: () => {
              const i = st.listeners.indexOf(listener);
              if (i >= 0) st.listeners.splice(i, 1);
            },
            cancel: async () => ({ ok: true }),
            submit: async (text, beforePrompt) => {
              await beforePrompt(st.requestId);
              st.events.push({ seq: 1, type: 'user/message', data: { requestId: st.requestId, id: 'u1', message: { id: 'u1', role: 'user', content: [{ type: 'text', text }] } } });
              st.events.push({ seq: 2, type: 'turn/start', data: { turn: 1, requestId: st.requestId, userMessageId: 'u1' } });
              setTimeout(() => openRound(0), 60);
              return { accepted: true };
            },
            answerApproval: async () => {},
            answerQuestion: async (key, callId, answers) => {
              st.answeredCalls.push({ key, callId, answers });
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
              setTimeout(() => openRound(st.roundIdx), 60);
            },
            cancelQuestion: async (key, callId) => {
              st.cancelledCalls.push({ key, callId });
              st.events.push({
                seq: st.events.length + 1,
                type: 'tool/result',
                data: {
                  callId,
                  message: {
                    toolCallId: callId,
                    source: { kind: 'tool', callId },
                    isError: false,
                    content: [{ type: 'text', text: JSON.stringify({ answers: [], cancelled: true }) }],
                  },
                },
              });
              st.roundIdx += 1;
              setTimeout(() => openRound(st.roundIdx), 60);
            },
          };
        },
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
    if (url.pathname === '/thoughtdag/api/skills' || url.pathname === '/thoughtdag/api/skills/check-invocation') {
      void skillsHandler(req, res);
      return;
    }
    if (url.pathname.startsWith('/thoughtdag/api/subagents')) {
      void subagents.handler(req, res);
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
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      await phytory.dispose();
      subagents.coordinator.dispose();
      await new Promise((r) => server.close(r));
    },
  };
}

async function run() {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-t37-e2e-'));
  let server;
  let browser;
  try {
    await initPhytoryWorkspace(wsDir);
    // Add tsconfig.json so TypeScript signal is detected and setup-ts-deep-modules becomes visible
    await writeFile(join(wsDir, 'tsconfig.json'), '{"compilerOptions":{}}\n', 'utf8');

    server = await startServer(wsDir);
    browser = await openCanvasBrowserDriver({ viewport: { width: 1440, height: 900 } });
    await browser.goto(server.baseUrl);
    await seedCanvasIndexedDb(browser, buildSeededRecords());
    await browser.reload();

    const evalShadow = (fn, arg) => browser.evaluate(
      ([fnStr, payload]) => {
        const root = document.querySelector('#host')?.shadowRoot ?? document;
        return eval(`(${fnStr})`)(root, payload);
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

    await waitFor(
      () => evalShadow((root) => Boolean(root.querySelector('[data-phytory-route-card="n-router"]'))),
      'router action card mounted',
    );

    // 1. Verify Smart Zone 3-tier indicators & Phase Boundary bar rules
    const smartZoneCheck = await evalShadow((root) => {
      const normalCard = root.querySelector('[data-workbench-node-id="n-router"]');
      const warnCard = root.querySelector('[data-workbench-node-id="n-sz-warn"]');
      const overCard = root.querySelector('[data-workbench-node-id="n-sz-over-running"]');
      const boundaryOptions = [...(warnCard?.querySelectorAll('[data-phase-option]') ?? [])]
        .map((el) => el.getAttribute('data-phase-option'));
      return {
        normalHasBadge: Boolean(normalCard?.querySelector('[data-smart-zone]')),
        warnBadge: warnCard?.querySelector('[data-smart-zone]')?.getAttribute('data-smart-zone') ?? null,
        overBadge: overCard?.querySelector('[data-smart-zone]')?.getAttribute('data-smart-zone') ?? null,
        overRunningHasPhaseBar: Boolean(overCard?.querySelector('[data-phase-boundary-bar]')),
        warnHasPhaseBar: Boolean(warnCard?.querySelector('[data-phase-boundary-bar]')),
        boundaryOptions,
      };
    });
    assert.equal(smartZoneCheck.normalHasBadge, false, '< 70% normal node must show clean header with zero Smart Zone badge');
    assert.equal(smartZoneCheck.warnBadge, 'warn', '>= 120k node must show warn Smart Zone badge');
    assert.equal(smartZoneCheck.overBadge, 'over', '>= 150k node must show over Smart Zone badge');
    assert.equal(smartZoneCheck.overRunningHasPhaseBar, false, 'Mid-phase running node must NEVER show Phase Boundary bar');
    assert.equal(smartZoneCheck.warnHasPhaseBar, true, 'Phase boundary node must show Phase Boundary bar');
    assert.deepEqual(
      smartZoneCheck.boundaryOptions,
      ['continue', 'fresh', 'handoff', 'subagent', 'compact'],
      'Phase Boundary 5 options must appear in exact fixed priority order',
    );

    // 2. Verify metadata-driven `/` slash menu (methodology & research-action groups + TS signal)
    await evalShadow((root) => {
      const textarea = root.querySelector('[data-research-canvas-draft-input="n-slash-draft"]');
      if (!textarea) return;
      textarea.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(textarea, '/');
      textarea.setSelectionRange(1, 1);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const slashMenuState = await waitFor(
      () => evalShadow((root) => {
        const menu = root.querySelector('[data-slash-skill-menu="n-slash-draft"]');
        if (!menu) return null;
        const methCount = menu.querySelectorAll('[data-slash-group="methodology"] [data-slash-option]').length;
        const resCount = menu.querySelectorAll('[data-slash-group="research-action"] [data-slash-option]').length;
        const hasTsSkill = Boolean(menu.querySelector('[data-slash-option="setup-ts-deep-modules"]'));
        const hasAskPhytory = Boolean(menu.querySelector('[data-slash-option="ask-phytory"]'));
        return methCount > 0 && resCount > 0 ? { methCount, resCount, hasTsSkill, hasAskPhytory } : null;
      }),
      'metadata slash menu rendered',
    );
    assert.ok(slashMenuState.methCount >= 30, `Expected >= 30 methodology skills, got ${slashMenuState.methCount}`);
    assert.ok(slashMenuState.resCount >= 5, `Expected >= 5 research-action skills, got ${slashMenuState.resCount}`);
    assert.equal(slashMenuState.hasAskPhytory, true);
    assert.equal(slashMenuState.hasTsSkill, true, 'TS workspace must reveal setup-ts-deep-modules');

    // 3. Verify /ask-phytory action card: disambiguation note + work-item click + research-action click
    const routeCardInfo = await evalShadow((root) => {
      const card = root.querySelector('[data-phytory-route-card="n-router"]');
      return {
        entries: card?.querySelectorAll('[data-route-entry]').length ?? 0,
        pointers: card?.querySelectorAll('[data-route-context-pointer]').length ?? 0,
        hasDisambiguation: Boolean(card?.querySelector('[data-route-disambiguation]')),
      };
    });
    assert.equal(routeCardInfo.entries, 2);
    assert.equal(routeCardInfo.pointers, 2);
    assert.equal(routeCardInfo.hasDisambiguation, true);

    // Click work-item entry (/triage) -> creates Work-Item Projection Node + non-blocking provenance edge
    await evalShadow((root) => {
      root.querySelector('[data-phytory-route-card="n-router"] [data-route-trigger="triage"]')?.click();
    });
    await waitFor(
      () => evalShadow((root) => {
        const workItems = root.querySelectorAll('[data-node-kind="work-item"]').length;
        const provEdges = root.querySelectorAll('[data-edge-kind="provenance"]').length;
        return workItems >= 1 && provEdges >= 1;
      }),
      'work-item projection node & provenance edge created from router card',
    );

    // Click research-action entry (/lit-review) -> spawns prefilled Thought Node on the right
    await evalShadow((root) => {
      root.querySelector('[data-phytory-route-card="n-router"] [data-route-trigger="lit-review"]')?.click();
    });
    const spawnedDraft = await waitFor(
      () => evalShadow((root) => {
        const inputs = [...root.querySelectorAll('[data-research-canvas-draft-input]')];
        const match = inputs.find((el) => el.value.startsWith('/lit-review '));
        return match ? match.value : null;
      }),
      'prefilled right-side thought node spawned for /lit-review',
    );
    assert.match(spawnedDraft, /^\/lit-review /);

    // 4. Verify unlimited multi-turn inline ask_user_question (3 consecutive rounds + Right Drawer full read)
    await evalShadow((root) => {
      root.querySelector('[data-branch-send="n-multi-qa"]')?.click();
    });

    // Round 1 opens -> verify Q1, Q2, recommendation, and click top "按推荐采纳本轮"
    const round1Info = await waitFor(
      () => evalShadow((root) => {
        const active = root.querySelector('[data-inline-session-qa="n-multi-qa"] [data-qa-active-round="1"]');
        if (!active) return null;
        return {
          qNums: [...active.querySelectorAll('[data-qa-question-number]')].map((el) => el.getAttribute('data-qa-question-number')),
          recs: active.querySelectorAll('[data-qa-recommendation]').length,
          hasAcceptRec: Boolean(active.querySelector('[data-qa-accept-recommended="n-multi-qa"]')),
        };
      }),
      'Round 1 inline Q&A opened',
    );
    assert.deepEqual(round1Info.qNums, ['Q1', 'Q2']);
    assert.equal(round1Info.recs, 2);
    assert.equal(round1Info.hasAcceptRec, true);

    await evalShadow((root) => {
      root.querySelector('[data-qa-accept-recommended="n-multi-qa"]')?.click();
    });

    // Round 2 opens on the SAME continuous session + Round 1 collapsed into decided-points strip!
    const round2Info = await waitFor(
      () => evalShadow((root) => {
        const active = root.querySelector('[data-inline-session-qa="n-multi-qa"] [data-qa-active-round="2"]');
        const strip = root.querySelector('[data-qa-decided-strip="n-multi-qa"]');
        if (!active || !strip) return null;
        return { stripText: strip.textContent ?? '' };
      }),
      'Round 2 inline Q&A opened with Round 1 decided strip',
    );
    assert.match(round2Info.stripText, /已决要点（1 轮）/);

    // Select option + enter freeform custom note + submit Round 2
    await evalShadow((root) => {
      const active = root.querySelector('[data-inline-session-qa="n-multi-qa"] [data-qa-active-round="2"]');
      active?.querySelector('input[type="radio"]')?.click();
      const ta = active?.querySelector('[data-qa-custom-input="q-zoom"]');
      if (ta) {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, '保留既有滞回参数并加单测');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await new Promise((r) => setTimeout(r, 80));
    await evalShadow((root) => {
      root.querySelector('[data-qa-submit-round="n-multi-qa"]')?.click();
    });

    // Round 3 opens -> cancel Round 3 cleanly!
    await waitFor(
      () => evalShadow((root) => Boolean(root.querySelector('[data-inline-session-qa="n-multi-qa"] [data-qa-active-round="3"]'))),
      'Round 3 inline Q&A opened',
    );
    await evalShadow((root) => {
      root.querySelector('[data-qa-cancel-round="n-multi-qa"]')?.click();
    });

    // Turn settles with all 3 rounds recorded/cancelled + collapsed decided strip + open Right Drawer full read
    await waitFor(
      () => evalShadow((root) => {
        const strip = root.querySelector('[data-qa-decided-strip="n-multi-qa"]');
        return strip && /已决要点（3 轮）/.test(strip.textContent ?? '');
      }),
      '3 rounds collapsed into decided-points strip',
    );

    await evalShadow((root) => {
      root.querySelector('[data-qa-open-drawer="n-multi-qa"]')?.click();
    });
    const drawerRounds = await waitFor(
      () => evalShadow((root) => {
        const hist = root.querySelector('[data-drawer-qa-history]');
        if (!hist) return null;
        return hist.querySelectorAll('[data-drawer-qa-round]').length;
      }),
      'Right Drawer Q&A full history rendered',
    );
    assert.equal(drawerRounds, 3, 'Right Drawer must display all 3 Q&A rounds');

    console.log('[verify_canvas_phytory_skills_router_qa] PASS: 1440x900 metadata slash menu, /ask-phytory router card, 3-round continuous Q&A + cancel + Right Drawer, Smart Zone 3-tier indicators, and 5-option Phase Boundary bar all verified.');
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) await server.close().catch(() => {});
    await rm(wsDir, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error('[verify_canvas_phytory_skills_router_qa] FAIL:', error);
  process.exit(1);
});
