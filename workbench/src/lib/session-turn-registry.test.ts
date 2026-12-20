import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractGenerativeArtifactRefFromCard } from '../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import type { ReportStageCard } from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type { CanvasHostSnapshot, HostSession } from './host-bridge.ts';
import { createInMemoryHostTurnPort } from './host-turn-runtime.ts';
import { createSessionStageStore } from './session-stage-store.ts';
import {
  createSessionTurnRegistry,
  NEW_SESSION_KEY,
  resolveSessionDisplayTitle,
} from './session-turn-registry.ts';
import {
  getSessionComposerDraft,
  resetSessionComposerDrafts,
  setSessionComposerDraft,
} from './session-draft-store.ts';
import { createHttpWorkspaceReportsTransport } from './workspace-reports-client.ts';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

function makeSavedViewCard(id: string, title: string): ReportStageCard {
  return {
    id,
    kind: 'saved_view',
    title,
    badge: '已保存视图',
    source: 'workspace_view',
    status: 'ready',
    stale: true,
    pinned: false,
    blocks: [{ id: `b-${id}`, kind: 'summary', markdown: '旧缓存摘要' }],
  };
}

function makeCompletedLog(sessionId: string, cwd: string, question: string, answer: string): string {
  return [
    JSON.stringify({ type: 'session', id: sessionId, cwd }),
    JSON.stringify({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
    JSON.stringify({ type: 'user/message', seq: 2, data: { id: `u-${sessionId}`, content: question } }),
    JSON.stringify({ type: 'assistant/message', seq: 3, data: { message: { id: `a-${sessionId}`, content: answer } } }),
    JSON.stringify({ type: 'turn/end', seq: 4, data: { turn: 1, reason: 'completed' } }),
  ].join('\n');
}

function makeHostMeta(id: string, title: string | null, cwd: string | null): HostSession {
  return { id, title, cwd, createdAt: null, mtime: null, seq: null, live: true };
}

function liveSnapshot(partial: Partial<CanvasHostSnapshot>): CanvasHostSnapshot {
  return {
    openState: 'open',
    running: true,
    removed: false,
    error: null,
    interaction: null,
    ...partial,
  };
}

test('Q6=A & Q7=A: headless turn survives route unmount (Cmd+1), keeps approvals alive, and never cancels implicitly', async () => {
  const host = createInMemoryHostTurnPort({
    sessionMeta: {
      'sess-a': makeHostMeta('sess-a', '初始会话 A', '/tmp/w1'),
    },
  });
  const stageStore = createSessionStageStore();
  let route: 'session' | 'canvas' = 'session';
  const registry = createSessionTurnRegistry({
    host,
    stageStore,
    isStageVisible: (ws) => route === 'session' && ws === 'ws-1',
    getActiveSelectedSessionId: () => 'sess-a',
  });

  const turnPromise = registry.sendTurn({
    sessionId: 'sess-a',
    workspaceId: 'ws-1',
    displayPrompt: '分析实验指标',
    outgoingPrompt: '分析实验指标',
    agentPreset: 'standard',
    model: 'harness/agent',
    cwd: '/tmp/w1',
    pollDelayMs: () => 25,
  });

  await flushMicrotasks();
  assert.equal(host.hasActiveObserver('sess-a'), true);
  assert.equal(registry.getSessionSnapshot('sess-a').sending, true);

  // Stream partial text while in Session Mode
  host.emitSnapshot('sess-a', liveSnapshot({
    running: true,
    liveAnswers: [{ sessionId: 'sess-a', turn: 1, step: 1, attemptId: 'att-1', text: '正在读取样本…' }],
  }));
  assert.equal(registry.getSessionSnapshot('sess-a').streamText, '正在读取样本…');

  // User presses Cmd+1 -> switches to Canvas Mode (SessionChatPane unmounts)
  route = 'canvas';
  assert.deepEqual(host.cancelCalls, [], 'route switch must never call host cancel');
  assert.equal(host.hasActiveObserver('sess-a'), true);

  // While user is on Canvas Mode, host emits more stream text + a Runtime Host Approval
  host.emitSnapshot('sess-a', liveSnapshot({
    running: true,
    liveAnswers: [{ sessionId: 'sess-a', turn: 1, step: 1, attemptId: 'att-1', text: '准备运行只读检验脚本' }],
    interaction: {
      key: 'appr-key-1',
      kind: 'approval',
      sessionId: 'sess-a',
      toolName: 'run_python',
      callId: 'call-py-1',
      reason: '执行只读校验',
      answerable: true,
    },
  }));

  const snapDuringCanvas = registry.getSessionSnapshot('sess-a');
  assert.equal(snapDuringCanvas.sending, true);
  assert.equal(snapDuringCanvas.streamText, '准备运行只读检验脚本');
  assert.equal(snapDuringCanvas.approvals.length, 1);
  assert.equal(snapDuringCanvas.approvals[0].id, 'appr-key-1');
  assert.equal(registry.getSidebarSessionStatuses()['sess-a'], 'approval');
  assert.equal(registry.getActiveActivities()[0]?.status, 'attention');

  // Answer approval after returning to Session Mode, then finish turn
  route = 'session';
  await registry.answerApproval('sess-a', snapDuringCanvas.approvals[0], 'allowed-once');
  assert.equal(host.approvalCalls.length, 1);
  assert.equal(host.approvalCalls[0].outcome, 'allowed-once');

  host.setSessionLog('sess-a', makeCompletedLog('sess-a', '/tmp/w1', '分析实验指标', '检验通过：p < 0.01。'));
  host.setSessionMeta('sess-a', makeHostMeta('sess-a', '宿主自动生成的最终标题', '/tmp/w1'));
  host.emitSnapshot('sess-a', liveSnapshot({ running: false, interaction: null }));

  const outcome = await turnPromise;
  assert.equal(outcome.ok, true);
  assert.equal(outcome.cancelled, false);
  const doneSnap = registry.getSessionSnapshot('sess-a');
  assert.equal(doneSnap.sending, false);
  assert.equal(doneSnap.approvals.length, 0);
  assert.equal(doneSnap.sessionData.parsed.turns.length, 1);
  assert.equal(doneSnap.sessionData.parsed.turns[0].response, '检验通过：p < 0.01。');
  assert.equal(resolveSessionDisplayTitle(doneSnap, 'sess-a', 'zh'), '宿主自动生成的最终标题');
  assert.deepEqual(registry.getActiveActivities(), []);
  assert.deepEqual(registry.getSidebarSessionStatuses(), {});
});

test('Q6=A & Q7=A: session A -> session B switch isolates stream/approvals/errors, enforces 1 turn per session, and imposes zero global cap', async () => {
  resetSessionComposerDrafts();
  let failSessionB = false;
  const host = createInMemoryHostTurnPort({
    onSubmitPrompt: async ({ sessionId }) => {
      if (sessionId === 'sess-b' && failSessionB) {
        return { accepted: false, error: 'host concurrency rejected B' };
      }
      return { accepted: true };
    },
  });
  const stageStore = createSessionStageStore();
  const registry = createSessionTurnRegistry({
    host,
    stageStore,
    isStageVisible: () => true,
  });

  // Start turn on sess-a
  const turnA = registry.sendTurn({
    sessionId: 'sess-a',
    workspaceId: 'ws-1',
    displayPrompt: '任务 A',
    outgoingPrompt: '任务 A',
    agentPreset: 'standard',
    model: 'harness/agent',
    pollDelayMs: () => 50,
  });
  await flushMicrotasks();

  host.emitSnapshot('sess-a', liveSnapshot({
    running: true,
    liveAnswers: [{ sessionId: 'sess-a', turn: 1, step: 1, attemptId: 'a1', text: 'A 的流式内容' }],
    interaction: {
      key: 'appr-a',
      kind: 'approval',
      sessionId: 'sess-a',
      toolName: 'bash',
      callId: 'c-a',
      reason: 'A 需要审批',
      answerable: true,
    },
  }));

  // Duplicate turn on same session A is blocked cleanly by per-session 1-turn invariant
  const dupA = await registry.sendTurn({
    sessionId: 'sess-a',
    workspaceId: 'ws-1',
    displayPrompt: '重复任务 A',
    outgoingPrompt: '重复任务 A',
    agentPreset: 'standard',
    model: 'harness/agent',
  });
  assert.equal(dupA.ok, false);
  assert.equal(dupA.reason, 'session_busy');

  // Switch to session B: zero leak from session A
  const snapBBefore = registry.getSessionSnapshot('sess-b');
  assert.equal(snapBBefore.sending, false);
  assert.equal(snapBBefore.streamText, '');
  assert.equal(snapBBefore.approvals.length, 0);
  assert.equal(snapBBefore.sendError, null);

  // Concurrent send on session B is allowed (zero workbench global cap!)
  const turnB = registry.sendTurn({
    sessionId: 'sess-b',
    workspaceId: 'ws-2',
    displayPrompt: '并发任务 B',
    outgoingPrompt: '并发任务 B',
    agentPreset: 'standard',
    model: 'harness/agent',
    pollDelayMs: () => 50,
  });
  await flushMicrotasks();

  host.emitSnapshot('sess-b', liveSnapshot({
    running: true,
    liveAnswers: [{ sessionId: 'sess-b', turn: 1, step: 1, attemptId: 'b1', text: 'B 的独立流式输出' }],
  }));

  assert.equal(registry.getSessionSnapshot('sess-a').streamText, 'A 的流式内容');
  assert.equal(registry.getSessionSnapshot('sess-a').approvals.length, 1);
  assert.equal(registry.getSessionSnapshot('sess-b').streamText, 'B 的独立流式输出');
  assert.equal(registry.getSessionSnapshot('sess-b').approvals.length, 0);

  const sidebarStatuses = registry.getSidebarSessionStatuses();
  assert.equal(sidebarStatuses['sess-a'], 'approval');
  assert.equal(sidebarStatuses['sess-b'], 'running');

  // Finish B, then send a failing turn on B -> error routes ONLY to B and restores ONLY B's draft
  host.setSessionLog('sess-b', makeCompletedLog('sess-b', '/tmp/w2', '并发任务 B', 'B 完成'));
  host.emitSnapshot('sess-b', liveSnapshot({ running: false }));
  assert.equal((await turnB).ok, true);

  failSessionB = true;
  setSessionComposerDraft('ws-2', 'sess-b', '失败待恢复的 B 草稿');
  const failedB = await registry.sendTurn({
    sessionId: 'sess-b',
    workspaceId: 'ws-2',
    displayPrompt: '失败待恢复的 B 草稿',
    outgoingPrompt: '失败待恢复的 B 草稿',
    agentPreset: 'standard',
    model: 'harness/agent',
    restoreDraftOnError: '失败待恢复的 B 草稿',
  });
  assert.equal(failedB.ok, false);
  assert.match(registry.getSessionSnapshot('sess-b').sendError ?? '', /host concurrency rejected B/);
  assert.equal(getSessionComposerDraft('ws-2', 'sess-b'), '失败待恢复的 B 草稿');
  assert.equal(registry.getSessionSnapshot('sess-a').sendError, null);
  assert.equal(registry.getSessionSnapshot('sess-a').approvals.length, 1);

  // Cleanly finish A
  host.setSessionLog('sess-a', makeCompletedLog('sess-a', '/tmp/w1', '任务 A', 'A 完成'));
  host.emitSnapshot('sess-a', liveSnapshot({ running: false, interaction: null }));
  assert.equal((await turnA).ok, true);
  resetSessionComposerDrafts();
});

test('Q9=A: background W1 Stage Actions update W1 immediately with 0 stage loads while viewing W2, then flush once on return to W1', async () => {
  const stageLoads: Array<string | null> = [];

  const transport = createHttpWorkspaceReportsTransport({
    fetchImpl: async (input) => {
      const parsed = new URL(String(input), 'http://127.0.0.1:3080');
      if (parsed.pathname.endsWith('/list')) {
        const workspaceId = parsed.searchParams.get('workspaceId');
        stageLoads.push(workspaceId);
        return new Response(
          JSON.stringify({
            ok: true,
            cards: workspaceId === 'ws-1'
              ? [makeSavedViewCard('rpt-metrics', '批次吞吐指标')]
              : [makeSavedViewCard('rpt-w2', 'W2 独立报表')],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    },
  });

  const stageStore = createSessionStageStore(transport);
  stageStore.getState().seedCards('ws-1', [makeSavedViewCard('rpt-metrics', '批次吞吐指标')]);
  stageStore.getState().seedStageState('ws-1', {
    sharedFilterDefs: [
      {
        key: 'window',
        label: '时间窗口',
        type: 'select',
        required: false,
        options: [
          { value: '7d', label: '近 7 天' },
          { value: '30d', label: '近 30 天' },
        ],
      },
    ],
  });
  stageStore.getState().seedCards('ws-2', [makeSavedViewCard('rpt-w2', 'W2 独立报表')]);

  const host = createInMemoryHostTurnPort({
    sessionEvents: {
      'sess-w1': [
        { seq: 1, type: 'turn/start', data: { turn: 1 } },
        { seq: 2, type: 'user/message', data: { id: 'u1', content: '切换 W1 指标并生成新卡片' } },
      ],
    },
    sessionHeaders: {
      'sess-w1': { id: 'sess-w1', cwd: '/tmp/ws-1' },
    },
  });

  let visibleWorkspace: string | null = 'ws-1';
  const registry = createSessionTurnRegistry({
    host,
    stageStore,
    isStageVisible: (ws) => ws === visibleWorkspace,
    resolveSessionWorkspaceId: (sid) => (sid === 'sess-w1' ? 'ws-1' : null),
    resolveWorkspacePath: (ws) => (ws === 'ws-1' ? '/tmp/ws-1' : ws === 'ws-2' ? '/tmp/ws-2' : null),
  });

  // Start turn on W1 while foreground is W1
  const turnPromise = registry.sendTurn({
    sessionId: 'sess-w1',
    workspaceId: 'ws-1',
    displayPrompt: '切换 W1 指标并生成新卡片',
    outgoingPrompt: '切换 W1 指标并生成新卡片',
    agentPreset: 'standard',
    model: 'harness/agent',
    cwd: '/tmp/ws-1',
    pollDelayMs: () => 15,
  });
  await flushMicrotasks();

  // User switches Workspace Scope to W2 while W1's turn is running in background!
  visibleWorkspace = 'ws-2';

  // Background W1 turn emits focus_report + set_shared_filters + emit_composed_report + pin_report
  host.appendSessionEvents('sess-w1', [
    {
      seq: 3,
      type: 'tool/result',
      data: {
        name: 'emit_stage_action',
        output: {
          schema_version: 'stage-action/1',
          action: 'focus_report',
          reportId: 'rpt-metrics',
          read_only: true,
        },
      },
    },
    {
      seq: 4,
      type: 'tool/result',
      data: {
        name: 'emit_stage_action',
        output: {
          schema_version: 'stage-action/1',
          action: 'set_shared_filters',
          filters: { window: '30d' },
          read_only: true,
        },
      },
    },
    {
      seq: 5,
      type: 'tool/result',
      data: {
        name: 'emit_stage_action',
        output: {
          schema_version: 'stage-action/1',
          action: 'emit_composed_report',
          read_only: true,
          report: {
            id: 'artifact:rpt-live-w1',
            title: '后台实时对比图',
            blocks: [{ id: 'b-live', kind: 'summary', markdown: 'W1 后台生成卡片' }],
          },
        },
      },
    },
    {
      seq: 6,
      type: 'tool/result',
      data: {
        name: 'emit_stage_action',
        output: {
          schema_version: 'stage-action/1',
          action: 'pin_report',
          reportId: 'artifact:rpt-live-w1',
          pinned: true,
          read_only: true,
        },
      },
    },
    { seq: 7, type: 'assistant/message', data: { message: { id: 'a1', content: '已完成 W1 舞台联动。' } } },
    { seq: 8, type: 'turn/end', data: { turn: 1, reason: 'completed' } },
  ]);

  host.emitSnapshot('sess-w1', liveSnapshot({ running: true }));
  await new Promise((r) => setTimeout(r, 40));
  host.emitSnapshot('sess-w1', liveSnapshot({ running: false }));
  assert.equal((await turnPromise).ok, true);

  // Verify: W1 state updated immediately, W2 completely untouched, ZERO stage loads fired off-screen!
  const w1Slice = stageStore.getState().getWorkspaceSlice('ws-1');
  const w2Slice = stageStore.getState().getWorkspaceSlice('ws-2');
  assert.equal(w1Slice.focusedReportId, 'rpt-metrics');
  assert.equal(w1Slice.sharedFilters.window, '30d');
  assert.ok(w1Slice.cards.some((c) => c.id === 'artifact:rpt-live-w1' && c.pinned === true));
  assert.equal(w1Slice.pendingRefresh, true);
  assert.equal(w1Slice.pendingStageReload, true);

  assert.equal(w2Slice.focusedReportId, null);
  assert.equal(w2Slice.cards.some((c) => c.id === 'artifact:rpt-live-w1'), false);
  assert.equal(stageLoads.length, 0, 'off-screen W1 turn must defer workspace stage reload');

  // Now user returns to W1 -> WorkspaceReportStage calls flushPendingRefresh('ws-1')
  visibleWorkspace = 'ws-1';
  await stageStore.getState().flushPendingRefresh('ws-1');

  assert.equal(stageLoads.length, 1);
  assert.equal(stageLoads[0], 'ws-1');

  const w1Flushed = stageStore.getState().getWorkspaceSlice('ws-1');
  assert.equal(w1Flushed.pendingRefresh, false);
  assert.equal(w1Flushed.pendingStageReload, false);

  // Re-flushing when clean is a no-op (zero extra loads)
  await stageStore.getState().flushPendingRefresh('ws-1');
  assert.equal(stageLoads.length, 1);
});

test('Q9=A: refreshSessionLog routes Stage Action replay to session originWorkspaceId and refuses foreign-cwd misattribution', async () => {
  const stageStore = createSessionStageStore();
  stageStore.getState().seedCards('ws-1', [makeSavedViewCard('rpt-w1', 'W1 指标')]);
  stageStore.getState().seedCards('ws-2', [makeSavedViewCard('rpt-w2', 'W2 指标')]);

  const w1Log = [
    JSON.stringify({ type: 'session', id: 'sess-w1', cwd: '/tmp/ws-1' }),
    JSON.stringify({
      type: 'tool/result',
      seq: 2,
      data: {
        name: 'emit_stage_action',
        output: { schema_version: 'stage-action/1', action: 'focus_report', reportId: 'rpt-w1', read_only: true },
      },
    }),
  ].join('\n');

  const foreignLog = [
    JSON.stringify({ type: 'session', id: 'sess-foreign', cwd: '/tmp/other-project' }),
    JSON.stringify({
      type: 'tool/result',
      seq: 2,
      data: {
        name: 'emit_stage_action',
        output: { schema_version: 'stage-action/1', action: 'focus_report', reportId: 'rpt-w2', read_only: true },
      },
    }),
  ].join('\n');

  const host = createInMemoryHostTurnPort({
    sessionLogs: {
      'sess-w1': w1Log,
      'sess-foreign': foreignLog,
    },
    sessionMeta: {
      'sess-w1': makeHostMeta('sess-w1', 'W1 旧会话', '/tmp/ws-1'),
      'sess-foreign': makeHostMeta('sess-foreign', '外部目录会话', '/tmp/other-project'),
    },
  });

  const registry = createSessionTurnRegistry({
    host,
    stageStore,
    isStageVisible: (ws) => ws === 'ws-2',
    resolveSessionWorkspaceId: (sid) => (sid === 'sess-w1' ? 'ws-1' : null),
    resolveWorkspacePath: (ws) => (ws === 'ws-1' ? '/tmp/ws-1' : ws === 'ws-2' ? '/tmp/ws-2' : null),
  });

  // Viewing W2 while refreshing W1's session log -> must ingest into W1, NEVER W2!
  await registry.refreshSessionLog('sess-w1', { fallbackWorkspaceId: 'ws-2' });
  assert.equal(stageStore.getState().getWorkspaceSlice('ws-1').focusedReportId, 'rpt-w1');
  assert.equal(stageStore.getState().getWorkspaceSlice('ws-2').focusedReportId, null);

  // Viewing W2 while refreshing a session from an unrelated directory -> must NOT pollute W2!
  await registry.refreshSessionLog('sess-foreign', { fallbackWorkspaceId: 'ws-2' });
  assert.equal(stageStore.getState().getWorkspaceSlice('ws-2').focusedReportId, null);
});

test('Q6=A & Q10=A: __new__ migrates atomically to real sessionId, persists pending title, and never hijacks switched selection', async () => {
  const host = createInMemoryHostTurnPort();
  const stageStore = createSessionStageStore();
  let selectedSessionId: string | null = null;
  const selectEvents: Array<string | null> = [];

  const registry = createSessionTurnRegistry({
    host,
    stageStore,
    isStageVisible: () => true,
    getActiveSelectedSessionId: () => selectedSessionId,
    selectSession: (sid) => {
      selectedSessionId = sid;
      selectEvents.push(sid);
    },
  });

  // Pre-rename while on blank session ('__new__') -> held locally until real sessionId is assigned
  const preRename = await registry.renameSessionTitle(null, '预命名队列分析');
  assert.equal(preRename.ok, true);
  assert.equal(preRename.synced, false);
  assert.equal(resolveSessionDisplayTitle(registry.getSessionSnapshot(null), null, 'zh'), '预命名队列分析');

  // Case A: User stays on null -> host assigns mem-session-1, title syncs, selection follows
  const turn1 = registry.sendTurn({
    sessionId: null,
    workspaceId: 'ws-1',
    displayPrompt: '第一句',
    outgoingPrompt: '第一句',
    agentPreset: 'standard',
    model: 'harness/agent',
    pollDelayMs: () => 50,
  });
  await flushMicrotasks();

  assert.equal(selectedSessionId, 'mem-session-1');
  assert.deepEqual(selectEvents, ['mem-session-1']);
  assert.equal(registry.getSessionSnapshot(NEW_SESSION_KEY).sending, false);
  assert.equal(registry.getSessionSnapshot('mem-session-1').sending, true);
  assert.equal(host.renameCalls.some((c) => c.sessionId === 'mem-session-1' && c.title === '预命名队列分析'), true);

  host.emitSnapshot('mem-session-1', liveSnapshot({ running: true }));
  host.setSessionLog('mem-session-1', makeCompletedLog('mem-session-1', '/tmp/w1', '第一句', '回复一'));
  host.emitSnapshot('mem-session-1', liveSnapshot({ running: false }));
  assert.equal((await turn1).ok, true);

  // Case B: User starts another blank turn, then switches to 'sess-other' before createSession resolves -> no hijack!
  let resolveSlowCreate!: (id: string) => void;
  let markCreateCalled!: () => void;
  const createCalledPromise = new Promise<void>((resolve) => {
    markCreateCalled = resolve;
  });
  const slowHost = createInMemoryHostTurnPort({
    onCreateSession: () => new Promise<string>((resolve) => {
      resolveSlowCreate = resolve;
      markCreateCalled();
    }),
  });
  let activeSidB: string | null = null;
  const selectedB: Array<string | null> = [];
  const registryB = createSessionTurnRegistry({
    host: slowHost,
    stageStore,
    isStageVisible: () => true,
    getActiveSelectedSessionId: () => activeSidB,
    selectSession: (sid) => {
      activeSidB = sid;
      selectedB.push(sid);
    },
  });

  const turn2 = registryB.sendTurn({
    sessionId: null,
    workspaceId: 'ws-1',
    displayPrompt: '后台新建',
    outgoingPrompt: '后台新建',
    agentPreset: 'standard',
    model: 'harness/agent',
    pollDelayMs: () => 50,
  });
  await createCalledPromise;
  // User switches to another existing session before host returns new ID
  activeSidB = 'sess-other';
  resolveSlowCreate('mem-session-bg');
  await flushMicrotasks();

  assert.equal(activeSidB, 'sess-other', 'background __new__ migration must never hijack user selection');
  assert.deepEqual(selectedB, []);
  assert.equal(registryB.getSessionSnapshot('mem-session-bg').sending, true);

  slowHost.emitSnapshot('mem-session-bg', liveSnapshot({ running: true }));
  slowHost.setSessionLog('mem-session-bg', makeCompletedLog('mem-session-bg', '/tmp/w1', '后台新建', '后台完成'));
  slowHost.emitSnapshot('mem-session-bg', liveSnapshot({ running: false }));
  assert.equal((await turn2).ok, true);
  assert.equal(registryB.getSessionSnapshot('mem-session-bg').sessionData.parsed.turns.length, 1);
});

test('Q10=A: host-truth rename surfaces local-only/error status explicitly and syncs on sidebar rename', async () => {
  // 1. Unsupported host rename -> explicit 'local-only'
  const unsupportedHost = createInMemoryHostTurnPort({ supportsRename: false });
  const regUnsupported = createSessionTurnRegistry({ host: unsupportedHost });
  const res1 = await regUnsupported.renameSessionTitle('sess-1', '临时本地名');
  assert.equal(res1.ok, false);
  assert.equal(res1.synced, false);
  assert.equal(res1.unsupported, true);
  const snap1 = regUnsupported.getSessionSnapshot('sess-1');
  assert.equal(snap1.titleSyncStatus, 'local-only');
  assert.equal(resolveSessionDisplayTitle(snap1, 'sess-1', 'zh'), '临时本地名');

  // 2. Cross-realm error with code='HOST_SESSION_RENAME_UNSUPPORTED' (e.g. from host-bridge.mjs) -> 'local-only'
  const codeUnsupportedHost = createInMemoryHostTurnPort({
    onRenameSession: async () => {
      const err = new Error('宿主没有会话重命名接口') as Error & { code?: string };
      err.code = 'HOST_SESSION_RENAME_UNSUPPORTED';
      throw err;
    },
  });
  const regCodeUnsupported = createSessionTurnRegistry({ host: codeUnsupportedHost });
  const resCode = await regCodeUnsupported.renameSessionTitle('sess-code', '跨上下文本地名');
  assert.equal(resCode.ok, false);
  assert.equal(resCode.synced, false);
  assert.equal(resCode.unsupported, true);
  assert.equal(regCodeUnsupported.getSessionSnapshot('sess-code').titleSyncStatus, 'local-only');

  // 3. Host rename throwing error -> explicit 'error' with raw detail in outcome.error (no duplicated prefix)
  const failingHost = createInMemoryHostTurnPort({
    onRenameSession: async () => {
      throw new Error('disk full');
    },
  });
  const regFail = createSessionTurnRegistry({ host: failingHost });
  const res2 = await regFail.renameSessionTitle('sess-2', '保存失败标题');
  assert.equal(res2.ok, false);
  assert.equal(res2.synced, false);
  assert.equal(res2.error, 'disk full');
  const snap2 = regFail.getSessionSnapshot('sess-2');
  assert.equal(snap2.titleSyncStatus, 'error');
  assert.equal(snap2.titleSyncError, '仅本机显示 · 未同步（disk full）');

  // 4. Sidebar rename notification restores host truth & clears unsynced status
  await regFail.handleHostSessionRenamed('sess-2', '侧边栏持久化新标题');
  const snap2Synced = regFail.getSessionSnapshot('sess-2');
  assert.equal(snap2Synced.titleSyncStatus, 'synced');
  assert.equal(snap2Synced.titleSyncError, null);
  assert.equal(resolveSessionDisplayTitle(snap2Synced, 'sess-2', 'zh'), '侧边栏持久化新标题');
});

test('Q6=A early cancelTurn race: cancelling during async createSession prevents late selection/stream/snapshot leaks and preserves subsequent turns', async () => {
  let createCallIdx = 0;
  let resolveFirstCreate!: (id: string) => void;
  let markFirstCreateCalled!: () => void;
  const firstCreateCalled = new Promise<void>((resolve) => {
    markFirstCreateCalled = resolve;
  });

  const host = createInMemoryHostTurnPort({
    onCreateSession: async () => {
      createCallIdx += 1;
      if (createCallIdx === 1) {
        return new Promise<string>((resolve) => {
          resolveFirstCreate = resolve;
          markFirstCreateCalled();
        });
      }
      return 'sess-fresh-2';
    },
  });
  const stageStore = createSessionStageStore();
  const selectedIds: Array<string | null> = [];
  let activeSelected: string | null = null;

  const registry = createSessionTurnRegistry({
    host,
    stageStore,
    isStageVisible: () => true,
    getActiveSelectedSessionId: () => activeSelected,
    selectSession: (sid) => {
      activeSelected = sid;
      selectedIds.push(sid);
    },
  });

  // Start turn 1 on '__new__', then cancel BEFORE createSession resolves
  const turn1Promise = registry.sendTurn({
    sessionId: null,
    workspaceId: 'ws-1',
    displayPrompt: '将被提前取消的回合',
    outgoingPrompt: '将被提前取消的回合',
    agentPreset: 'standard',
    model: 'harness/agent',
    pollDelayMs: () => 50,
  });
  await firstCreateCalled;
  await registry.cancelTurn(null);

  assert.equal(registry.getSessionSnapshot(null).sending, false);

  // Immediately start turn 2 on '__new__' before turn 1's stale createSession resolves
  const turn2Promise = registry.sendTurn({
    sessionId: null,
    workspaceId: 'ws-1',
    displayPrompt: '新回合二',
    outgoingPrompt: '新回合二',
    agentPreset: 'standard',
    model: 'harness/agent',
    pollDelayMs: () => 50,
  });
  await flushMicrotasks();

  // Now turn 1's stale createSession resolves late -> must NOT hijack selection or clobber turn 2!
  resolveFirstCreate('sess-stale-1');
  const turn1Outcome = await turn1Promise;
  assert.equal(turn1Outcome.cancelled, true);
  assert.equal(host.hasActiveObserver('sess-stale-1'), false, 'cancelled turn must not keep observer alive');
  assert.equal(activeSelected, 'sess-fresh-2');
  assert.deepEqual(selectedIds, ['sess-fresh-2']);
  assert.equal(registry.getSessionSnapshot('sess-fresh-2').sending, true);

  // Complete turn 2 cleanly
  host.emitSnapshot('sess-fresh-2', liveSnapshot({ running: true }));
  host.setSessionLog('sess-fresh-2', makeCompletedLog('sess-fresh-2', '/tmp/ws-1', '新回合二', '回合二完成'));
  host.emitSnapshot('sess-fresh-2', liveSnapshot({ running: false }));
  const turn2Outcome = await turn2Promise;
  assert.equal(turn2Outcome.ok, true);
  assert.equal(turn2Outcome.cancelled, false);
  assert.equal(registry.getSessionSnapshot('sess-fresh-2').sessionData.parsed.turns.length, 1);
});

test('React 19 useSyncExternalStore invariant: snapshot getters are referentially stable and per-session subscriptions are isolated', () => {
  const registry = createSessionTurnRegistry({ host: createInMemoryHostTurnPort() });

  // Unseeded snapshots return identical cached reference
  const emptyA1 = registry.getSessionSnapshot('sess-a');
  const emptyA2 = registry.getSessionSnapshot('sess-a');
  assert.equal(Object.is(emptyA1, emptyA2), true);
  assert.equal(Object.is(registry.getActiveActivities(), registry.getActiveActivities()), true);
  assert.equal(Object.is(registry.getSidebarSessionStatuses(), registry.getSidebarSessionStatuses()), true);

  registry.seedSessionSnapshot('sess-a', { workspaceId: 'ws-1', sending: true, streamText: 'hello' });
  const snapA1 = registry.getSessionSnapshot('sess-a');
  const snapA2 = registry.getSessionSnapshot('sess-a');
  const act1 = registry.getActiveActivities();
  const act2 = registry.getActiveActivities();
  const side1 = registry.getSidebarSessionStatuses();
  const side2 = registry.getSidebarSessionStatuses();

  assert.equal(Object.is(snapA1, snapA2), true);
  assert.equal(Object.is(act1, act2), true);
  assert.equal(Object.is(side1, side2), true);

  let aNotifications = 0;
  let bNotifications = 0;
  const offA = registry.subscribeSession('sess-a', () => { aNotifications += 1; });
  const offB = registry.subscribeSession('sess-b', () => { bNotifications += 1; });

  // Mutating sess-b does NOT trigger sess-a listeners or replace sess-a snapshot reference
  registry.seedSessionSnapshot('sess-b', { workspaceId: 'ws-2', sending: true, streamText: 'world' });
  assert.equal(aNotifications, 0);
  assert.equal(bNotifications, 1);
  assert.equal(Object.is(registry.getSessionSnapshot('sess-a'), snapA1), true);

  // Updating streamText on already-running sess-b keeps sidebar status map referentially stable
  const sideBeforeStream = registry.getSidebarSessionStatuses();
  registry.seedSessionSnapshot('sess-b', { workspaceId: 'ws-2', sending: true, streamText: 'world + delta' });
  assert.equal(Object.is(registry.getSidebarSessionStatuses(), sideBeforeStream), true);

  offA();
  offB();
  registry.reset();
});

test('SessionTurnRegistry drives incremental readSessionEventsSince polling without full-JSONL readSessionLog fallback, forwards reasoningEffort/canonical model ID, and answers observer approvals + forms', async () => {
  const host = createInMemoryHostTurnPort({
    available: true,
    onCreateSession: async () => 'sess-obs-1',
    onMountDynamicDomainSkills: async (req) => ({
      ok: true,
      phase: 'mounted',
      routeKind: 'two_stage',
      agentPreset: req.agentPreset,
      mountedSkills: [{ id: 'cohort-audit', subdomain: '队列', source: 'workspace', summary: '队列质控' }],
      decisionDurationMs: 14,
      reasonCode: 'ok',
      driver: 'decisions',
    }),
    onSubmitPrompt: async ({ sessionId, requestId }) => {
      host.setSessionEvents(
        sessionId,
        [
          { type: 'turn/start', seq: 1, data: { turn: 1 } },
          { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: requestId }, content: '检查异常值' } },
        ],
        { type: 'session', id: sessionId, cwd: '/repo', agentPreset: 'standard' },
      );
      return { accepted: true };
    },
  });

  const stageStore = createSessionStageStore();
  const registry = createSessionTurnRegistry({
    host,
    stageStore,
    isStageVisible: () => true,
  });

  const turnPromise = registry.sendTurn({
    sessionId: null,
    workspaceId: 'ws-obs',
    displayPrompt: '检查异常值',
    outgoingPrompt: '检查异常值',
    agentPreset: 'standard',
    model: 'harness/agent/deepseek/deepseek-reasoner',
    reasoningEffort: 'high',
    cwd: '/repo',
    pollDelayMs: () => 12,
  });

  await flushMicrotasks();
  assert.equal(host.hasActiveObserver('sess-obs-1'), true);

  // Live stream chunk + confirm approval via observer
  host.emitSnapshot('sess-obs-1', liveSnapshot({
    running: true,
    liveAnswers: [{ sessionId: 'sess-obs-1', turn: 1, step: 1, attemptId: 'a1', text: '正在检查' }],
    interaction: {
      key: 'appr-live-1',
      kind: 'approval',
      sessionId: 'sess-obs-1',
      toolName: 'bash',
      callId: 'call-1',
      reason: 'Run readonly query',
      answerable: true,
    },
  }));
  const midSnap = registry.getSessionSnapshot('sess-obs-1');
  assert.equal(midSnap.streamText, '正在检查');
  assert.equal(midSnap.approvals.length, 1);
  await registry.answerApproval('sess-obs-1', midSnap.approvals[0], 'allowed-once');

  // Form question via observer
  host.emitSnapshot('sess-obs-1', liveSnapshot({
    running: true,
    interaction: {
      key: 'question-live-2',
      kind: 'question',
      sessionId: 'sess-obs-1',
      toolName: 'ask_user_question',
      callId: 'call-2',
      reason: 'Pick threshold',
      answerable: true,
      questions: [{ id: 'q-thresh', question: '阈值？', options: [{ label: '0.05' }] }],
    },
  }));
  const formSnap = registry.getSessionSnapshot('sess-obs-1');
  assert.equal(formSnap.approvals[0]?.kind, 'form');
  await registry.answerApprovalForm('sess-obs-1', formSnap.approvals[0]!, [{ id: 'q-thresh', selected: ['0.05'] }]);

  // Finish turn via incremental events
  host.appendSessionEvents('sess-obs-1', [
    { type: 'assistant/message', seq: 3, data: { message: { id: 'm1', content: [{ type: 'text', text: '检查完成，共 2 条异常。' }] } } },
    { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
  ]);
  host.emitSnapshot('sess-obs-1', liveSnapshot({ running: false, interaction: null }));

  const outcome = await turnPromise;
  assert.equal(outcome.ok, true);
  assert.equal(outcome.transport, 'observer');
  assert.equal(outcome.cancelled, false);
  assert.equal(outcome.sessionId, 'sess-obs-1');
  assert.equal(outcome.resolvedMount?.phase, 'mounted');
  assert.equal(host.submittedPrompts.length, 1);
  assert.equal(host.submittedPrompts[0]?.options?.model, 'deepseek::deepseek-reasoner');
  assert.equal(host.submittedPrompts[0]?.options?.reasoningEffort, 'high');
  assert.equal(host.submittedPrompts[0]?.options?.agentPreset, 'standard');
  assert.ok(host.eventsSinceCalls.length >= 1, 'must poll incrementally via readSessionEventsSince');
  assert.equal(host.logReads.length, 0, 'must NOT fall back to full-JSONL readSessionLog when incremental completes the turn');

  const finalSnap = registry.getSessionSnapshot('sess-obs-1');
  assert.equal(finalSnap.sessionData.parsed.turns.length, 1);
  assert.equal(finalSnap.sessionData.lastSeq, 4);
  assert.equal(finalSnap.turnMountsByIndex[0]?.mountedSkills[0]?.id, 'cohort-audit');
  assert.equal(host.approvalCalls.length, 2);
  assert.equal(host.approvalCalls[0]?.via, 'observer');
  assert.equal(host.approvalCalls[0]?.outcome, 'allowed-once');
  assert.equal(host.approvalCalls[1]?.via, 'observer');
  assert.deepEqual(host.approvalCalls[1]?.answers, [{ id: 'q-thresh', selected: ['0.05'] }]);
});

test('SessionTurnRegistry supports mid-flight cancelTurn during dynamic skill mount and during active observer streaming', async () => {
  // 1) Cancel while async dynamic skill mount is in flight
  {
    let notifyMountStarted!: () => void;
    const mountStarted = new Promise<void>((r) => { notifyMountStarted = r; });
    let releaseMount!: () => void;
    const mountGate = new Promise<void>((r) => { releaseMount = r; });

    const host = createInMemoryHostTurnPort({
      available: true,
      onCreateSession: async () => 'sess-cancel-mount',
      onMountDynamicDomainSkills: async (req) => {
        notifyMountStarted();
        await mountGate;
        return {
          ok: true,
          phase: 'mounted',
          routeKind: 'two_stage',
          agentPreset: req.agentPreset,
          mountedSkills: [],
          decisionDurationMs: 5,
          reasonCode: 'ok',
          driver: 'decisions',
        };
      },
    });
    const registry = createSessionTurnRegistry({
      host,
      stageStore: createSessionStageStore(),
    });

    const turnPromise = registry.sendTurn({
      sessionId: null,
      workspaceId: 'ws-1',
      displayPrompt: '长时间任务',
      outgoingPrompt: '长时间任务',
      agentPreset: 'ptc',
      model: 'harness/agent',
    });
    await mountStarted;
    await registry.cancelTurn('sess-cancel-mount');
    releaseMount();

    const res = await turnPromise;
    assert.equal(res.cancelled, true);
    assert.equal(host.submittedPrompts.length, 0, 'cancelled turn must not submit prompt');
  }

  // 2) Cancel while observer is running
  {
    const host = createInMemoryHostTurnPort({
      available: true,
      onCreateSession: async () => 'sess-cancel-stream',
    });
    const registry = createSessionTurnRegistry({
      host,
      stageStore: createSessionStageStore(),
    });

    const turnPromise = registry.sendTurn({
      sessionId: null,
      workspaceId: 'ws-1',
      displayPrompt: '运行中取消',
      outgoingPrompt: '运行中取消',
      agentPreset: 'standard',
      model: 'harness/agent',
      pollDelayMs: () => 50,
    });
    await flushMicrotasks();
    host.emitSnapshot('sess-cancel-stream', liveSnapshot({ running: true }));
    await registry.cancelTurn('sess-cancel-stream');

    const res = await turnPromise;
    assert.equal(res.cancelled, true);
    assert.deepEqual(host.cancelCalls, ['sess-cancel-stream']);
  }
});

test('SessionTurnRegistry /stream fallback forwards ADR-0010 reasoningEffort, canonical model ID, agentPreset, activeToolHint, and HTTP approvals', async () => {
  const completedLog = [
    { type: 'session', id: 'sess-stream-fb', cwd: '/repo', agentPreset: 'ptc' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'u-fb', source: { kind: 'user', rpcId: 'rpc-fb' }, content: '执行回归检验' } },
    { type: 'assistant/message', seq: 3, data: { message: { id: 'a-fb', content: [{ type: 'text', text: '回归检验已完成。' }] } } },
    { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map((line) => JSON.stringify(line)).join('\n');

  let notifyApprovalEmitted!: () => void;
  const approvalEmitted = new Promise<void>((r) => { notifyApprovalEmitted = r; });
  let releaseStreamFinish!: () => void;
  const streamFinishGate = new Promise<void>((r) => { releaseStreamFinish = r; });

  const host = createInMemoryHostTurnPort({
    available: false,
    sessionLogs: { 'sess-stream-fb': completedLog },
    onStreamTurnFallback: async (req) => {
      req.handlers?.onSession?.('sess-stream-fb', false);
      req.handlers?.onTool?.({ name: 'bash', query: 'python3 check.py' });
      req.handlers?.onApproval?.({
        id: 'appr-http-1',
        kind: 'confirm',
        toolName: 'bash',
        callId: 'c-http',
        reason: 'Run script',
        name: 'bash',
        query: 'python3 check.py',
        arguments: null,
      });
      notifyApprovalEmitted();
      await streamFinishGate;
      req.handlers?.onText?.('回归检验已完成。', '回归检验已完成。');
      return { text: '回归检验已完成。', sessionId: 'sess-stream-fb', turn: null };
    },
  });

  const registry = createSessionTurnRegistry({
    host,
    stageStore: createSessionStageStore(),
    isStageVisible: () => true,
  });

  const turnPromise = registry.sendTurn({
    sessionId: null,
    workspaceId: 'ws-fb',
    displayPrompt: '执行回归检验',
    outgoingPrompt: '执行回归检验',
    agentPreset: 'ptc',
    model: 'deepseek::deepseek-reasoner',
    reasoningEffort: 'xhigh',
    cwd: '/repo',
  });

  await approvalEmitted;
  const midSnap = registry.getSessionSnapshot('sess-stream-fb');
  assert.equal(midSnap.activeToolHint, 'bash: python3 check.py');
  assert.equal(midSnap.approvals.length, 1);

  await registry.answerApproval('sess-stream-fb', midSnap.approvals[0], 'allowed-once');
  assert.equal(registry.getSessionSnapshot('sess-stream-fb').approvals.length, 0);
  assert.equal(host.approvalCalls.length, 1);
  assert.equal(host.approvalCalls[0]?.via, 'fallback');
  assert.equal(host.approvalCalls[0]?.id, 'appr-http-1');
  assert.equal(host.approvalCalls[0]?.outcome, 'allowed-once');

  releaseStreamFinish();
  const res = await turnPromise;

  assert.equal(res.ok, true);
  assert.equal(res.transport, 'stream');
  assert.equal(res.sessionId, 'sess-stream-fb');
  assert.equal(host.streamFallbackCalls.length, 1);
  assert.equal(host.streamFallbackCalls[0]?.model, 'harness/agent/deepseek/deepseek-reasoner');
  assert.equal(host.streamFallbackCalls[0]?.agentPreset, 'ptc');
  assert.equal(host.streamFallbackCalls[0]?.reasoningEffort, 'xhigh');
  assert.equal(host.logReads.length, 1, 'stream fallback reads completed session log once');
  assert.equal(registry.getSessionSnapshot('sess-stream-fb').sessionData.parsed.turns[0]?.response, '回归检验已完成。');
});

test('SessionTurnRegistry synchronizes blank-session preset before Turn 1 (in-place selectPreset or fresh recreation) and guards locked sessions', async () => {
  // 1) Blank session switches preset in-place when selectSessionPreset succeeds
  {
    const host = createInMemoryHostTurnPort({
      onSubmitPrompt: async ({ sessionId }) => {
        setTimeout(() => {
          host.setSessionLog(sessionId, makeCompletedLog(sessionId, '/repo', 'Q', 'A'));
          host.emitSnapshot(sessionId, liveSnapshot({ running: true }));
          host.emitSnapshot(sessionId, liveSnapshot({ running: false }));
        }, 5);
        return { accepted: true };
      },
    });
    const registry = createSessionTurnRegistry({
      host,
      stageStore: createSessionStageStore(),
    });
    registry.seedSessionSnapshot('sess-blank-1', {
      workspaceId: 'ws-1',
      logText: JSON.stringify({ type: 'session', id: 'sess-blank-1', cwd: '/repo', agentPreset: 'standard' }),
    });

    const out = await registry.sendTurn({
      sessionId: 'sess-blank-1',
      workspaceId: 'ws-1',
      displayPrompt: 'Q',
      outgoingPrompt: 'Q',
      agentPreset: 'ptc',
      model: 'harness/agent',
      cwd: '/repo',
      pollDelayMs: () => 20,
    });
    assert.equal(out.ok, true);
    assert.equal(out.sessionId, 'sess-blank-1');
    assert.deepEqual(host.selectPresetCalls, [{ sessionId: 'sess-blank-1', agentPreset: 'ptc' }]);
    assert.equal(host.createCalls.length, 0);
  }

  // 2) Blank session recreates a fresh session and migrates selection when selectSessionPreset fails
  {
    const selected: Array<string | null> = [];
    let currentSelected: string | null = 'sess-blank-2';
    const host = createInMemoryHostTurnPort({
      onSelectSessionPreset: async () => ({ ok: false, error: 'unsupported' }),
      onCreateSession: async () => 'sess-fresh-2',
      onSubmitPrompt: async ({ sessionId }) => {
        setTimeout(() => {
          host.setSessionLog(sessionId, makeCompletedLog(sessionId, '/repo', 'Q2', 'A2'));
          host.emitSnapshot(sessionId, liveSnapshot({ running: true }));
          host.emitSnapshot(sessionId, liveSnapshot({ running: false }));
        }, 5);
        return { accepted: true };
      },
    });
    const registry = createSessionTurnRegistry({
      host,
      stageStore: createSessionStageStore(),
      getActiveSelectedSessionId: () => currentSelected,
      selectSession: (sid) => {
        currentSelected = sid;
        selected.push(sid);
      },
    });
    registry.seedSessionSnapshot('sess-blank-2', {
      workspaceId: 'ws-1',
      logText: JSON.stringify({ type: 'session', id: 'sess-blank-2', cwd: '/repo', agentPreset: 'standard' }),
    });

    const out = await registry.sendTurn({
      sessionId: 'sess-blank-2',
      workspaceId: 'ws-1',
      displayPrompt: 'Q2',
      outgoingPrompt: 'Q2',
      agentPreset: 'ptc',
      model: 'harness/agent',
      cwd: '/repo',
      pollDelayMs: () => 20,
    });
    assert.equal(out.ok, true);
    assert.equal(out.sessionId, 'sess-fresh-2');
    assert.equal(host.createCalls[0]?.agentPreset, 'ptc');
    assert.deepEqual(selected, ['sess-fresh-2']);
  }

  // 3) Locked session (turns.length > 0) NEVER calls selectSessionPreset or createSession
  {
    const host = createInMemoryHostTurnPort({
      onSubmitPrompt: async ({ sessionId }) => {
        setTimeout(() => {
          host.emitSnapshot(sessionId, liveSnapshot({ running: true }));
          host.emitSnapshot(sessionId, liveSnapshot({ running: false }));
        }, 5);
        return { accepted: true };
      },
    });
    const registry = createSessionTurnRegistry({
      host,
      stageStore: createSessionStageStore(),
    });
    registry.seedSessionSnapshot('sess-locked-3', {
      workspaceId: 'ws-1',
      logText: makeCompletedLog('sess-locked-3', '/repo', 'First Q', 'First A'),
    });

    const out = await registry.sendTurn({
      sessionId: 'sess-locked-3',
      workspaceId: 'ws-1',
      displayPrompt: 'Second Q',
      outgoingPrompt: 'Second Q',
      agentPreset: 'ptc',
      model: 'harness/agent',
      cwd: '/repo',
      pollDelayMs: () => 20,
    });
    assert.equal(out.ok, true);
    assert.equal(out.sessionId, 'sess-locked-3');
    assert.equal(host.selectPresetCalls.length, 0);
    assert.equal(host.createCalls.length, 0);
  }
});

test('SessionTurnRegistry coordinates forkSession (native + fallback), openNativeSession, and ADR-0034 Clause 2 verbatim @ reference dispatch', async () => {
  const rawText = '机构：北辰中心\n姓名：张明，手机号：13812345678，请查看 @scans/raw-01.png 与表格 @data/metrics.csv';
  const host = createInMemoryHostTurnPort({
    supportsFork: false,
    onOpenNativeSession: (sid) => sid === 'sess-open-ok',
    onSubmitPrompt: async ({ sessionId }) => {
      host.setSessionEvents(
        sessionId,
        [
          { type: 'turn/start', seq: 1, data: { turn: 1 } },
          { type: 'user/message', seq: 2, data: { id: 'u-dir', content: rawText } },
          { type: 'assistant/message', seq: 3, data: { message: { id: 'a-dir', content: [{ type: 'text', text: '已直接收到原始输入。' }] } } },
          { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
        ],
        { type: 'session', id: sessionId, cwd: '/ws', agentPreset: 'standard' },
      );
      setTimeout(() => {
        host.emitSnapshot(sessionId, liveSnapshot({ running: true }));
        host.emitSnapshot(sessionId, liveSnapshot({ running: false }));
      }, 5);
      return { accepted: true };
    },
  });

  const registry = createSessionTurnRegistry({
    host,
    stageStore: createSessionStageStore(),
  });

  const forked = await registry.forkSession('sess-meta');
  assert.equal(forked, 'mem-http-fork-1');
  assert.equal(host.forkFallbackCalls.length, 1);

  assert.equal(registry.openNativeSession('sess-open-ok'), true);
  assert.equal(registry.openNativeSession('sess-other'), false);

  const res = await registry.sendTurn({
    sessionId: null,
    workspaceId: 'ws-1',
    displayPrompt: rawText,
    outgoingPrompt: rawText,
    agentPreset: 'standard',
    model: 'harness/agent',
    pollDelayMs: () => 10,
  });
  assert.equal(res.ok, true);
  assert.equal(res.cancelled, false);
  assert.equal(host.mountSkillCalls[0]?.prompt, rawText);
  assert.equal(host.submittedPrompts[0]?.prompt, rawText);
});

test('Ticket #260: headless background Session Mode turn projects phytory-ui viewId fences and .phytory/artifacts/ touches onto originWorkspaceId with zero React chat UI mounted', async () => {
  const stageStore = createSessionStageStore();
  let visibleWorkspaceId: string | null = 'ws-other';
  const eventsBySession = new Map<string, Array<Record<string, unknown>>>();

  const fenceTurn0 = [
    '后台首轮分析结果：',
    '```phytory-ui viewId=cohort-bg title="后台队列对比" span=wide',
    'm1 = Metric("样本量", 128, "例", "+12%", "ok")',
    'root = Stack([m1])',
    '```',
  ].join('\n');

  const fenceTurn1 = [
    '后台二轮更新视图：',
    '```phytory-ui viewId=cohort-bg title="后台队列对比 v2" span=full',
    'm1 = Metric("样本量", 256, "例", "+24%", "ok")',
    'root = Stack([m1])',
    '```',
  ].join('\n');

  let submitCount = 0;
  const host = createInMemoryHostTurnPort({
    onSubmitPrompt: async ({ sessionId }) => {
      submitCount += 1;
      const existing = eventsBySession.get(sessionId) ?? [];
      if (submitCount === 1) {
        // Mid-turn partial events emitted while running: must NOT prematurely project
        const midTurnEvents: Array<Record<string, unknown>> = [
          { type: 'turn/start', seq: 1, data: { turn: 1 } },
          { type: 'user/message', seq: 2, data: { id: 'u-bg-1', content: '生成后台队列对比和微应用' } },
          {
            type: 'tool/call',
            seq: 3,
            data: {
              callId: 'call-art-1',
              name: 'write_file',
              arguments: JSON.stringify({ path: '.phytory/artifacts/sim-bg/index.html' }),
            },
          },
          {
            type: 'tool/result',
            seq: 4,
            data: { callId: 'call-art-1', name: 'write_file', content: 'ok' },
          },
        ];
        host.setSessionEvents(sessionId, midTurnEvents, {
          type: 'session',
          id: sessionId,
          cwd: '/ws-bg',
          agentPreset: 'standard',
        });

        setTimeout(() => {
          host.emitSnapshot(sessionId, liveSnapshot({ running: true }));
        }, 5);

        setTimeout(() => {
          const settledEvents: Array<Record<string, unknown>> = [
            ...midTurnEvents,
            {
              type: 'assistant/message',
              seq: 5,
              data: { message: { id: 'a-bg-1', content: [{ type: 'text', text: fenceTurn0 }] } },
            },
            { type: 'turn/end', seq: 6, data: { turn: 1, reason: { kind: 'completed' } } },
          ];
          eventsBySession.set(sessionId, settledEvents);
          host.setSessionEvents(sessionId, settledEvents, {
            type: 'session',
            id: sessionId,
            cwd: '/ws-bg',
            agentPreset: 'standard',
          });
          host.emitSnapshot(sessionId, liveSnapshot({ running: false }));
        }, 25);
      } else {
        const turn1Events: Array<Record<string, unknown>> = [
          ...existing,
          { type: 'turn/start', seq: 7, data: { turn: 2 } },
          { type: 'user/message', seq: 8, data: { id: 'u-bg-2', content: '更新队列对比并修改微应用脚本' } },
          {
            type: 'tool/call',
            seq: 9,
            data: {
              callId: 'call-art-2',
              name: 'edit_file',
              arguments: JSON.stringify({ file_path: '.phytory/artifacts/sim-bg/app.js' }),
            },
          },
          {
            type: 'tool/result',
            seq: 10,
            data: { callId: 'call-art-2', name: 'edit_file', content: 'ok' },
          },
          {
            type: 'assistant/message',
            seq: 11,
            data: { message: { id: 'a-bg-2', content: [{ type: 'text', text: fenceTurn1 }] } },
          },
          { type: 'turn/end', seq: 12, data: { turn: 2, reason: { kind: 'completed' } } },
        ];
        eventsBySession.set(sessionId, turn1Events);
        host.setSessionEvents(sessionId, turn1Events, {
          type: 'session',
          id: sessionId,
          cwd: '/ws-bg',
          agentPreset: 'standard',
        });
        setTimeout(() => {
          host.emitSnapshot(sessionId, liveSnapshot({ running: true }));
          host.emitSnapshot(sessionId, liveSnapshot({ running: false }));
        }, 8);
      }
      return { accepted: true };
    },
  });

  const registry = createSessionTurnRegistry({
    host,
    stageStore,
    isStageVisible: (wsId) => wsId === visibleWorkspaceId,
  });

  // Start Turn 0 in background while viewing a completely different workspace ('ws-other')
  const turn0Promise = registry.sendTurn({
    sessionId: null,
    workspaceId: 'ws-bg-1',
    displayPrompt: '生成后台队列对比和微应用',
    outgoingPrompt: '生成后台队列对比和微应用',
    agentPreset: 'standard',
    model: 'harness/agent',
    cwd: '/ws-bg',
    pollDelayMs: () => 5,
  });

  // Mid-turn check: after first incremental poll (~12ms), neither fence nor artifact should prematurely project
  await new Promise((resolve) => setTimeout(resolve, 14));
  const midSlice = stageStore.getState().getWorkspaceSlice('ws-bg-1');
  assert.equal(midSlice.cards.length, 0);

  const turn0 = await turn0Promise;
  assert.equal(turn0.ok, true);
  assert.ok(turn0.sessionId);

  // Immediately after background turn settles (with zero React chat UI mounted):
  // both `phytory-ui viewId=cohort-bg` AND `.phytory/artifacts/sim-bg/index.html` are projected onto `ws-bg-1`!
  const afterTurn0 = stageStore.getState().getWorkspaceSlice('ws-bg-1');
  const otherSlice = stageStore.getState().getWorkspaceSlice('ws-other');
  assert.equal(otherSlice.cards.length, 0);

  const uiCard0 = afterTurn0.cards.find((c) => c.viewId === 'cohort-bg' || c.id === 'cohort-bg');
  assert.ok(uiCard0, 'phytory-ui viewId fence must project headlessly onto originWorkspaceId');
  assert.equal(uiCard0.title, '后台队列对比');
  assert.equal(uiCard0.span, 'wide');
  assert.equal(stageStore.getState().getStageViewVersionMeta('ws-bg-1', 'cohort-bg')?.totalVersions, 1);

  const artCard0 = afterTurn0.cards.find((c) => extractGenerativeArtifactRefFromCard(c)?.artifactId === 'sim-bg');
  assert.ok(artCard0, '.phytory/artifacts/ touch must project headlessly onto originWorkspaceId');
  const revAfterTurn0 = stageStore.getState().getArtifactRevision('ws-bg-1', 'sim-bg');
  assert.ok(typeof revAfterTurn0 === 'number' && revAfterTurn0 > 1000);
  assert.equal(extractGenerativeArtifactRefFromCard(artCard0)?.revision, revAfterTurn0);

  // Re-loading the same session log must be 100% idempotent (zero duplicate revision bumps or view history pushes)
  visibleWorkspaceId = 'ws-bg-1';
  await registry.refreshSessionLog(turn0.sessionId, { fallbackWorkspaceId: 'ws-bg-1' });
  assert.equal(stageStore.getState().getArtifactRevision('ws-bg-1', 'sim-bg'), revAfterTurn0);
  assert.equal(stageStore.getState().getStageViewVersionMeta('ws-bg-1', 'cohort-bg')?.totalVersions, 1);

  // Turn 1 on the same session evolves `cohort-bg` in place (revision 2, undoable) and bumps `sim-bg` revision cleanly
  visibleWorkspaceId = 'ws-other';
  const turn1 = await registry.sendTurn({
    sessionId: turn0.sessionId,
    workspaceId: 'ws-bg-1',
    displayPrompt: '更新队列对比并修改微应用脚本',
    outgoingPrompt: '更新队列对比并修改微应用脚本',
    agentPreset: 'standard',
    model: 'harness/agent',
    cwd: '/ws-bg',
    pollDelayMs: () => 5,
  });
  assert.equal(turn1.ok, true);

  const afterTurn1 = stageStore.getState().getWorkspaceSlice('ws-bg-1');
  const uiCard1 = afterTurn1.cards.find((c) => c.viewId === 'cohort-bg' || c.id === 'cohort-bg');
  assert.equal(uiCard1?.title, '后台队列对比 v2');
  assert.equal(uiCard1?.span, 'full');
  const versionMeta1 = stageStore.getState().getStageViewVersionMeta('ws-bg-1', 'cohort-bg');
  assert.equal(versionMeta1?.totalVersions, 2);
  assert.equal(versionMeta1?.canUndo, true);

  const revAfterTurn1 = stageStore.getState().getArtifactRevision('ws-bg-1', 'sim-bg');
  assert.equal(revAfterTurn1, revAfterTurn0 + 1);

  // Shared headless entrypoint dedupe: calling syncArtifactTouchPaths with the same turn eventIdPrefix does not double-bump
  const duplicateSynced = stageStore.getState().syncArtifactTouchPaths(
    'ws-bg-1',
    ['.phytory/artifacts/sim-bg/app.js'],
    { sessionId: turn0.sessionId, eventIdPrefix: `artifact-touch:${turn0.sessionId}:t1` },
  );
  assert.deepEqual(duplicateSynced, []);
  assert.equal(stageStore.getState().getArtifactRevision('ws-bg-1', 'sim-bg'), revAfterTurn1);

  // Structural guarantee: SessionChatPane.tsx retains ZERO React useEffect turn-end projections
  const chatPanePath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../session/SessionChatPane.tsx',
  );
  const chatPaneSrc = fs.readFileSync(chatPanePath, 'utf8');
  assert.doesNotMatch(chatPaneSrc, /upsertGenerativeStageView/);
  assert.doesNotMatch(chatPaneSrc, /syncTurnArtifactTouchesToStage/);
  assert.doesNotMatch(chatPaneSrc, /extractArtifactTouchPathsFromSessionEvents/);
});

test('ADR-0037 T1 (#273): Session Mode sendTurn forwards Fast Decision Engine settings and activeStageViews/citedStageViewId on both free-form and explicit /stat-analysis turns', async () => {
  const { resetWorkbenchStore, useWorkbench } = await import('../store.ts');
  const prevState = useWorkbench.getState();
  resetWorkbenchStore({
    cardViewDecisionStrategy: 'custom_systemone',
    cardViewDecisionModel: 'session-decider-v1',
    cardViewCustomEndpoint: 'http://192.168.1.44:8090',
    cardViewFallbackModel: 'harness/agent/deepseek-account/deepseek-chat',
    autoTitleModel: 'harness/agent/openai/gpt-4o-mini',
  });

  try {
    const stageStore = createSessionStageStore();
    stageStore.getState().upsertGenerativeStageView('ws-fast-dec', {
      viewId: 'cohort-box',
      title: '队列箱线图',
      code: 'root = Stack([])',
      badge: '生成式探索块',
      sessionId: 'sess-fast-1',
    });
    const sliceBefore = stageStore.getState().getWorkspaceSlice('ws-fast-dec');
    const card = sliceBefore.cards.find((c) => c.viewId === 'cohort-box');
    assert.ok(card);
    stageStore.getState().citeReport('ws-fast-dec', {
      reportId: card.id,
      title: card.title,
    });

    const host = createInMemoryHostTurnPort({
      onCreateSession: async () => 'sess-fast-1',
      onSubmitPrompt: async ({ sessionId, prompt }) => {
        host.setSessionEvents(
          sessionId,
          [
            { type: 'turn/start', seq: 1, data: { turn: 1 } },
            { type: 'user/message', seq: 2, data: { id: 'u-fast-1', content: prompt } },
            {
              type: 'assistant/message',
              seq: 3,
              data: { message: { id: 'a-fast-1', content: [{ type: 'text', text: '完成分析。' }] } },
            },
            { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
          ],
          { type: 'session', id: sessionId, cwd: '/ws-fast-dec', agentPreset: 'standard' },
        );
        setTimeout(() => {
          host.emitSnapshot(sessionId, liveSnapshot({ running: true }));
          host.emitSnapshot(sessionId, liveSnapshot({ running: false }));
        }, 5);
        return { accepted: true };
      },
    });
    const registry = createSessionTurnRegistry({ host, stageStore });

    const res = await registry.sendTurn({
      sessionId: null,
      workspaceId: 'ws-fast-dec',
      displayPrompt: '/stat-analysis 对引用箱线图补做方差齐性检验并更新视图',
      outgoingPrompt: '/stat-analysis 对引用箱线图补做方差齐性检验并更新视图',
      agentPreset: 'standard',
      model: 'harness/agent',
      cwd: '/ws-fast-dec',
      pollDelayMs: () => 5,
    });
    assert.equal(res.ok, true);
    assert.equal(host.mountSkillCalls.length, 1);
    const call = host.mountSkillCalls[0]!;
    assert.equal(call.strategy, 'custom_systemone');
    assert.equal(call.decisionModel, 'session-decider-v1');
    assert.equal(call.customEndpoint, 'http://192.168.1.44:8090');
    assert.deepEqual(call.fallbackModelOverride, {
      provider: 'deepseek-account',
      model: 'deepseek-chat',
    });
    assert.equal(call.citedStageViewId, 'cohort-box');
    assert.equal(call.activeStageViews?.length, 1);
    assert.equal(call.activeStageViews?.[0]?.viewId, 'cohort-box');
    assert.equal(call.activeStageViews?.[0]?.cited, true);
  } finally {
    resetWorkbenchStore({
      cardViewDecisionStrategy: prevState.cardViewDecisionStrategy,
      cardViewDecisionModel: prevState.cardViewDecisionModel,
      cardViewCustomEndpoint: prevState.cardViewCustomEndpoint,
      cardViewFallbackModel: prevState.cardViewFallbackModel,
      autoTitleModel: prevState.autoTitleModel,
    });
  }
});

test('ADR-0037 T1 (#276): pre-turn turnUiHint drives on-demand Exploration Stage routing status and stays silent on prose', async () => {
  const stageStore = createSessionStageStore();
  const wsId = 'ws-routing-276';
  stageStore.getState().upsertGenerativeStageView(wsId, {
    viewId: 'cohort-box',
    title: '队列箱线图',
    code: 'm = Metric("N", 80)\nroot = Stack([m])',
    badge: '生成式探索块',
    sessionId: 'sess-r-276',
  });

  let nextTurnUiHint: any = null;
  const releaseRef: { fn: (() => void) | null } = { fn: null };
  const host = createInMemoryHostTurnPort({
    sessionMeta: { 'sess-r-276': makeHostMeta('sess-r-276', '路由测试会话', '/ws-r') },
    onMountDynamicDomainSkills: async (req) => ({
      ok: true,
      phase: 'none',
      routeKind: 'two_stage',
      agentPreset: req.agentPreset,
      mountedSkills: [],
      decisionDurationMs: 18,
      reasonCode: 'no_skill_match',
      driver: 'decisions',
      ...(nextTurnUiHint ? { turnUiHint: nextTurnUiHint } : {}),
    }),
    onSubmitPrompt: async ({ sessionId, prompt }) => {
      host.setSessionEvents(
        sessionId,
        [
          { type: 'turn/start', seq: 1, data: { turn: 1 } },
          { type: 'user/message', seq: 2, data: { id: 'u1', content: prompt } },
          { type: 'assistant/message', seq: 3, data: { message: { id: 'a1', content: [{ type: 'text', text: '完成。' }] } } },
          { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
        ],
        { type: 'session', id: sessionId, cwd: '/ws-r', agentPreset: 'standard' },
      );
      setTimeout(() => {
        host.emitSnapshot(sessionId, liveSnapshot({ running: true }));
      }, 2);
      releaseRef.fn = () => {
        host.emitSnapshot(sessionId, liveSnapshot({ running: false }));
      };
      return { accepted: true };
    },
  });

  const registry = createSessionTurnRegistry({ host, stageStore });

  // 1. Edit hit on existing stage view -> exposes turnUiHint on streamingMount & activeRouting with resolved title
  nextTurnUiHint = {
    modality: 'phytory_ui',
    placement: 'stage',
    target: { mode: 'edit', viewId: 'cohort-box' },
    reasonCode: 'ok',
  };
  const editPromise = registry.sendTurn({
    sessionId: 'sess-r-276',
    workspaceId: wsId,
    displayPrompt: '给箱线图增加 p 值标注',
    outgoingPrompt: '给箱线图增加 p 值标注',
    agentPreset: 'standard',
    model: 'harness/agent',
    cwd: '/ws-r',
    pollDelayMs: () => 50,
  });
  try {
    await flushMicrotasks();

    const editSnap = registry.getSessionSnapshot('sess-r-276');
    assert.deepEqual(editSnap.streamingMount?.turnUiHint, nextTurnUiHint);
    const editRouting = stageStore.getState().getWorkspaceSlice(wsId).activeRouting;
    assert.ok(editRouting, 'edit turnUiHint must expose activeRouting on Exploration Stage');
    assert.equal(editRouting.modality, 'phytory_ui');
    assert.equal(editRouting.targetMode, 'edit');
    assert.equal(editRouting.targetViewId, 'cohort-box');
    assert.equal(editRouting.targetTitle, '队列箱线图');
  } finally {
    releaseRef.fn?.();
    await editPromise;
  }
  assert.equal(stageStore.getState().getWorkspaceSlice(wsId).activeRouting, null, 'activeRouting clears after settle');

  // 2. Prose hit -> completely silent on Exploration Stage (activeRouting stays null)
  nextTurnUiHint = {
    modality: 'prose',
    placement: 'inline',
    target: { mode: 'new' },
    reasonCode: 'ok',
  };
  const prosePromise = registry.sendTurn({
    sessionId: 'sess-r-276',
    workspaceId: wsId,
    displayPrompt: '解释一下什么是 Mann-Whitney U 检验',
    outgoingPrompt: '解释一下什么是 Mann-Whitney U 检验',
    agentPreset: 'standard',
    model: 'harness/agent',
    cwd: '/ws-r',
    pollDelayMs: () => 50,
  });
  try {
    await flushMicrotasks();
    assert.equal(stageStore.getState().getWorkspaceSlice(wsId).activeRouting, null, 'prose modality must stay silent on Exploration Stage');
  } finally {
    releaseRef.fn?.();
    await prosePromise;
  }
});

test('ADR-0037 T1 (#276): Route A streaming projection incrementally updates Exploration Stage with stable viewId across observer and /stream transports', async () => {
  const stageStore = createSessionStageStore();
  const wsId = 'ws-stream-proj-276';
  const releaseRef: { fn: (() => void) | null } = { fn: null };

  const settledFence = [
    '正在构建对比视图：',
    '```phytory-ui viewId=cohort-live title="流式队列对比" span=wide',
    'm1 = Metric("样本量", 128, "例")',
    'note = Callout("tip", "分层一致", "主效应稳健")',
    'root = Stack([m1, note])',
    '```',
  ].join('\n');

  const host = createInMemoryHostTurnPort({
    sessionMeta: { 'sess-stream-a': makeHostMeta('sess-stream-a', '流式投影会话', '/ws-sa') },
    onSubmitPrompt: async ({ sessionId, prompt }) => {
      host.setSessionEvents(
        sessionId,
        [
          { type: 'turn/start', seq: 1, data: { turn: 1 } },
          { type: 'user/message', seq: 2, data: { id: 'u-sa-1', content: prompt } },
          { type: 'assistant/message', seq: 3, data: { message: { id: 'a-sa-1', content: [{ type: 'text', text: settledFence }] } } },
          { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
        ],
        { type: 'session', id: sessionId, cwd: '/ws-sa', agentPreset: 'standard' },
      );
      releaseRef.fn = () => {
        host.emitSnapshot(sessionId, liveSnapshot({ running: false }));
      };
      return { accepted: true };
    },
  });

  const registry = createSessionTurnRegistry({ host, stageStore });
  const turnPromise = registry.sendTurn({
    sessionId: 'sess-stream-a',
    workspaceId: wsId,
    displayPrompt: '生成队列对比探索视图',
    outgoingPrompt: '生成队列对比探索视图',
    agentPreset: 'standard',
    model: 'harness/agent',
    cwd: '/ws-sa',
    pollDelayMs: () => 50,
  });

  try {
    await flushMicrotasks();

    // Chunk 1: incomplete opening fence header (no newline yet) must NOT mint partial slug 'co'
    host.emitSnapshot('sess-stream-a', liveSnapshot({
      running: true,
      liveAnswers: [{ sessionId: 'sess-stream-a', turn: 1, step: 1, attemptId: 'att-1', text: '正在构建：\n```phytory-ui viewId=co' }],
    }));
    assert.equal(stageStore.getState().getWorkspaceSlice(wsId).cards.length, 0);

    // Chunk 2: complete fence header + partial body with unclosed trailing line -> projects immediately
    host.emitSnapshot('sess-stream-a', liveSnapshot({
      running: true,
      liveAnswers: [{
        sessionId: 'sess-stream-a',
        turn: 1,
        step: 1,
        attemptId: 'att-1',
        text: '正在构建对比视图：\n```phytory-ui viewId=cohort-live title="流式队列对比" span=wide\nm1 = Metric("样本量", 128, "例")\nroot = Stack([m1, note])\nnote = Callout("tip", "分层',
      }],
    }));
    const midSlice = stageStore.getState().getWorkspaceSlice(wsId);
    assert.equal(midSlice.cards.length, 1);
    assert.equal(midSlice.cards[0]?.id, 'cohort-live');
    assert.equal(midSlice.cards[0]?.viewId, 'cohort-live');
    assert.equal(midSlice.cards[0]?.title, '流式队列对比');
    assert.ok(midSlice.streamingCardsById['cohort-live'], 'card must be flagged streaming during incremental projection');
  } finally {
    releaseRef.fn?.();
    await turnPromise;
  }

  // After settle: exact same single card, streaming flag cleared, exactly v1/1
  const settledSlice = stageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(settledSlice.cards.length, 1);
  assert.equal(settledSlice.cards[0]?.id, 'cohort-live');
  assert.equal(settledSlice.streamingCardsById['cohort-live'], undefined);
  assert.equal(stageStore.getState().getStageViewVersionMeta(wsId, 'cohort-live')?.totalVersions, 1);
});

test('ADR-0037 T1 (#276): Route B renders lightweight skeleton on artifact hint/tool-touch without premature iframe and hydrates smoothly into a single artifact card on settle', async () => {
  const stageStore = createSessionStageStore();
  const wsId = 'ws-stream-b-276';
  const releaseRef: { fn: (() => void) | null } = { fn: null };

  const settledReply = [
    '已生成离线二维涡旋流场微应用：',
    '```phytory-artifact',
    JSON.stringify({
      artifactId: 'vortex-sim',
      viewId: 'view-vortex-sim',
      title: '二维涡旋流场',
      entry: 'index.html',
    }),
    '```',
  ].join('\n');

  const host = createInMemoryHostTurnPort({
    sessionMeta: { 'sess-stream-b': makeHostMeta('sess-stream-b', '微应用骨架测试', '/ws-sb') },
    onMountDynamicDomainSkills: async (req) => ({
      ok: true,
      phase: 'none',
      routeKind: 'two_stage',
      agentPreset: req.agentPreset,
      mountedSkills: [],
      decisionDurationMs: 14,
      reasonCode: 'no_skill_match',
      driver: 'decisions',
      turnUiHint: {
        modality: 'artifact',
        placement: 'stage',
        target: { mode: 'new' },
        reasonCode: 'ok',
      },
    }),
    onSubmitPrompt: async ({ sessionId, prompt }) => {
      const midEvents = [
        { type: 'turn/start', seq: 1, data: { turn: 1 } },
        { type: 'user/message', seq: 2, data: { id: 'u-sb-1', content: prompt } },
        {
          type: 'tool/call',
          seq: 3,
          data: {
            callId: 'call-vortex-1',
            name: 'write_file',
            arguments: JSON.stringify({ path: '.phytory/artifacts/vortex-sim/index.html' }),
          },
        },
        { type: 'tool/result', seq: 4, data: { callId: 'call-vortex-1', name: 'write_file', content: 'ok' } },
      ];
      host.setSessionEvents(
        sessionId,
        midEvents,
        { type: 'session', id: sessionId, cwd: '/ws-sb', agentPreset: 'standard' },
      );
      setTimeout(() => {
        host.emitSnapshot(sessionId, liveSnapshot({ running: true }));
      }, 2);
      releaseRef.fn = () => {
        host.setSessionEvents(
          sessionId,
          [
            ...midEvents,
            { type: 'assistant/message', seq: 5, data: { message: { id: 'a-sb-1', content: [{ type: 'text', text: settledReply }] } } },
            { type: 'turn/end', seq: 6, data: { turn: 1, reason: { kind: 'completed' } } },
          ],
          { type: 'session', id: sessionId, cwd: '/ws-sb', agentPreset: 'standard' },
        );
        host.emitSnapshot(sessionId, liveSnapshot({ running: false }));
      };
      return { accepted: true };
    },
  });

  const registry = createSessionTurnRegistry({ host, stageStore });
  const turnPromise = registry.sendTurn({
    sessionId: 'sess-stream-b',
    workspaceId: wsId,
    displayPrompt: '做一个二维涡旋流场离线仿真微应用',
    outgoingPrompt: '做一个二维涡旋流场离线仿真微应用',
    agentPreset: 'standard',
    model: 'harness/agent',
    cwd: '/ws-sb',
    pollDelayMs: () => 5,
  });

  try {
    await new Promise((resolve) => setTimeout(resolve, 20));
    const midSlice = stageStore.getState().getWorkspaceSlice(wsId);
    assert.equal(midSlice.cards.length, 0, 'Route B must NOT mount a premature live iframe card before settle');
    assert.equal(midSlice.streamingArtifactSkeletons.length, 1, 'Route B must display a single lightweight skeleton placeholder during streaming');
    assert.equal(midSlice.streamingArtifactSkeletons[0]?.artifactId, 'vortex-sim', 'mid-turn file touch enriches existing turn skeleton in-place');
    assert.equal(midSlice.activeRouting?.modality, 'artifact');
  } finally {
    releaseRef.fn?.();
    await turnPromise;
  }

  // On settle: skeleton clears and hydrates smoothly into 1 live artifact card with rich descriptor title/viewId
  const settledSlice = stageStore.getState().getWorkspaceSlice(wsId);
  assert.equal(settledSlice.streamingArtifactSkeletons.length, 0);
  assert.equal(settledSlice.activeRouting, null);
  const artifactCards = settledSlice.cards.filter((c) => extractGenerativeArtifactRefFromCard(c)?.artifactId === 'vortex-sim');
  assert.equal(artifactCards.length, 1, 'tool touch + settled descriptor must hydrate into a single deduplicated card');
  assert.equal(artifactCards[0]?.title, '二维涡旋流场');
  assert.equal(artifactCards[0]?.viewId, 'view-vortex-sim');
});

test('ADR-0037 T2 (#277): sendTurn forwards explicit citedStageViewId to Fast Decision Engine and stops sending it after chip removal', async () => {
  const stageStore = createSessionStageStore();
  const wsId = 'ws-cite-forward-277';
  stageStore.getState().upsertGenerativeStageView(wsId, {
    viewId: 'view-alpha',
    title: 'Alpha 队列',
    code: 'm = Metric("N", 40)\nroot = Stack([m])',
    badge: '生成式探索块',
    sessionId: 'sess-cite-277',
  });
  stageStore.getState().upsertGenerativeStageView(wsId, {
    viewId: 'view-beta',
    title: 'Beta 队列',
    code: 'm = Metric("N", 60)\nroot = Stack([m])',
    badge: '生成式探索块',
    sessionId: 'sess-cite-277',
  });
  stageStore.getState().focusReport(wsId, 'view-beta');

  let turnCounter = 0;
  const host = createInMemoryHostTurnPort({
    sessionMeta: { 'sess-cite-277': makeHostMeta('sess-cite-277', '引用转发会话', '/ws-cite-277') },
    onSubmitPrompt: async ({ sessionId, prompt }) => {
      turnCounter += 1;
      const t = turnCounter;
      host.setSessionEvents(
        sessionId,
        [
          { type: 'turn/start', seq: t * 10 + 1, data: { turn: t } },
          { type: 'user/message', seq: t * 10 + 2, data: { id: `u-${t}`, content: prompt } },
          {
            type: 'assistant/message',
            seq: t * 10 + 3,
            data: { message: { id: `a-${t}`, content: [{ type: 'text', text: `完成第 ${t} 轮。` }] } },
          },
          { type: 'turn/end', seq: t * 10 + 4, data: { turn: t, reason: { kind: 'completed' } } },
        ],
        { type: 'session', id: sessionId, cwd: '/ws-cite-277', agentPreset: 'standard' },
      );
      setTimeout(() => {
        host.emitSnapshot(sessionId, liveSnapshot({ running: true }));
        host.emitSnapshot(sessionId, liveSnapshot({ running: false }));
      }, 4);
      return { accepted: true };
    },
  });

  const registry = createSessionTurnRegistry({ host, stageStore });

  // Turn 1: explicit citedStageViewId ranks view-alpha above focused view-beta
  const r1 = await registry.sendTurn({
    sessionId: 'sess-cite-277',
    workspaceId: wsId,
    displayPrompt: '请按效应量降序排列',
    outgoingPrompt: '请按效应量降序排列',
    agentPreset: 'standard',
    model: 'harness/agent',
    cwd: '/ws-cite-277',
    citedStageViewId: 'view-alpha',
    focusedStageViewId: 'view-beta',
    pollDelayMs: () => 5,
  });
  assert.equal(r1.ok, true);
  assert.equal(host.mountSkillCalls.length, 1);
  assert.equal(host.mountSkillCalls[0]?.citedStageViewId, 'view-alpha');
  assert.equal(host.mountSkillCalls[0]?.activeStageViews?.[0]?.viewId, 'view-alpha');
  assert.equal(host.mountSkillCalls[0]?.activeStageViews?.[0]?.cited, true);

  // Turn 2: without citedStageViewId (after chip removed), mount call omits citedStageViewId
  const r2 = await registry.sendTurn({
    sessionId: 'sess-cite-277',
    workspaceId: wsId,
    displayPrompt: '总结今天的主要发现',
    outgoingPrompt: '总结今天的主要发现',
    agentPreset: 'standard',
    model: 'harness/agent',
    cwd: '/ws-cite-277',
    citedStageViewId: null,
    focusedStageViewId: 'view-beta',
    pollDelayMs: () => 5,
  });
  assert.equal(r2.ok, true);
  assert.equal(host.mountSkillCalls.length, 2);
  assert.equal(host.mountSkillCalls[1]?.citedStageViewId, undefined);
  assert.equal(host.mountSkillCalls[1]?.activeStageViews?.some((v) => v.cited === true), false);
});

test('Ticket #328: sendTurn leaves Stage Context disabled after user turns it off instead of silently re-attaching', async () => {
  const stageStore = createSessionStageStore();
  const wsId = 'ws-stage-persist-off-328';
  stageStore.getState().seedCards(wsId, [{
    id: 'card-328',
    viewId: 'card-328',
    kind: 'artifact',
    title: '队列概览',
    badge: '生成式探索块',
    source: 'session_artifact',
    status: 'ready',
    pinned: false,
    stale: false,
    blocks: [{ id: 'b1', kind: 'summary', markdown: '测试摘要' }],
  }]);
  stageStore.getState().setStageContextEnabled(wsId, false);

  const host = createInMemoryHostTurnPort({
    sessionMeta: { 'sess-328': makeHostMeta('sess-328', '持久关闭测试', '/ws-328') },
    onSubmitPrompt: async ({ sessionId, prompt }) => {
      host.setSessionEvents(
        sessionId,
        [
          { type: 'turn/start', seq: 11, data: { turn: 1 } },
          { type: 'user/message', seq: 12, data: { id: 'u-1', content: prompt } },
          {
            type: 'assistant/message',
            seq: 13,
            data: { message: { id: 'a-1', content: [{ type: 'text', text: '收到。' }] } },
          },
          { type: 'turn/end', seq: 14, data: { turn: 1, reason: { kind: 'completed' } } },
        ],
        { type: 'session', id: sessionId, cwd: '/ws-328', agentPreset: 'standard' },
      );
      setTimeout(() => {
        host.emitSnapshot(sessionId, liveSnapshot({ running: true }));
        host.emitSnapshot(sessionId, liveSnapshot({ running: false }));
      }, 4);
      return { accepted: true };
    },
  });

  const registry = createSessionTurnRegistry({ host, stageStore });
  const r1 = await registry.sendTurn({
    sessionId: 'sess-328',
    workspaceId: wsId,
    displayPrompt: '第一轮消息',
    outgoingPrompt: '第一轮消息',
    agentPreset: 'standard',
    model: 'harness/agent',
    cwd: '/ws-328',
    pollDelayMs: () => 5,
  });
  assert.equal(r1.ok, true);
  assert.equal(stageStore.getState().getWorkspaceSlice(wsId).stageContextEnabled, false);
  assert.equal('stageContextDismissedForTurn' in stageStore.getState().getWorkspaceSlice(wsId), false);
});
