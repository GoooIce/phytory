import assert from 'node:assert/strict';
import test from 'node:test';
import type { PhytoryWorkspaceSnapshot, WorkItemRecord } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { createWorkbenchStore } from '../store.ts';
import {
  bindCanvasVoiceToOrchestrator,
  buildCanvasVoiceCatalog,
  executeCanvasVoiceAction,
  inspectCanvasPendingApprovals,
  resolveComposedViewSourceNodeId,
  routeCanvasVoiceUtterance,
} from './canvas-voice-router.ts';
import { drainQueuedCanvasTurn } from './canvas-turn/index.ts';
import { emptyHistory } from './history.ts';
import { decodeGraph, type WorkbenchNode } from './model.ts';
import { workItemNodeId } from './phytory-projection.ts';
import { computePremiseDriftMap } from './premise-drift.ts';
import { createTestCanvasTurnEnv } from './test-adapters.ts';
import { createVoiceOrchestrator } from './voice-orchestrator-store.ts';

function makeSeedGraph(nodes: Array<Record<string, unknown>>, edges: Array<Record<string, unknown>> = []) {
  return decodeGraph({ nodes, edges })!;
}

function mountIsolatedCanvas(
  wb: ReturnType<typeof createWorkbenchStore>,
  {
    projectId = 'proj-voice-1',
    workspaceId = 'ws-voice-1',
    nodes,
    edges = [],
    readOnly = false,
    ungroupedReadOnly = false,
    projectRecovery = null as 'missing' | 'unreadable' | null,
    selectedId = null as string | null,
    selectedIds = [] as string[],
    bindingEpoch = 1,
    phytorySnapshot = null as PhytoryWorkspaceSnapshot | null,
  }: {
    projectId?: string;
    workspaceId?: string | null;
    nodes: Array<Record<string, unknown>>;
    edges?: Array<Record<string, unknown>>;
    readOnly?: boolean;
    ungroupedReadOnly?: boolean;
    projectRecovery?: 'missing' | 'unreadable' | null;
    selectedId?: string | null;
    selectedIds?: string[];
    bindingEpoch?: number;
    phytorySnapshot?: PhytoryWorkspaceSnapshot | null;
  },
) {
  const graph = makeSeedGraph(nodes, edges);
  wb.store.setState({
    ready: true,
    source: 'project',
    projectId,
    phytoryWorkspaceId: workspaceId,
    readOnly,
    ungroupedReadOnly,
    projectRecovery,
    switchingProject: false,
    bindingEpoch,
    nodes: graph.nodes,
    edges: graph.edges,
    selectedId,
    selectedIds,
    history: emptyHistory(),
    toasts: [],
    deleteBoundaryConfirm: null,
    phytorySnapshot,
  });
}

test('Slice 3: store.createNoteNode creates undoable Note via transactGraph with zero model turns and honors write locks & async expectations', () => {
  const wb = createWorkbenchStore();
  try {
    mountIsolatedCanvas(wb, {
      nodes: [
        {
          id: 'n-anchor',
          position: { x: 100, y: 120 },
          data: { kind: 'thought', question: '锚点思考', displayTitle: '基线：样本清洗' },
        },
      ],
      selectedId: 'n-anchor',
      selectedIds: ['n-anchor'],
    });

    const noteId = wb.store.getState().createNoteNode('核对单位换算系数', {
      nearNodeId: 'n-anchor',
      expect: { projectId: 'proj-voice-1', workspaceId: 'ws-voice-1', bindingEpoch: 1 },
    });
    assert.ok(noteId, 'createNoteNode should return created note ID');
    const created = wb.store.getState().nodes.find((n) => n.id === noteId);
    assert.ok(created);
    assert.equal(created.data.kind, 'note');
    assert.equal(created.data.question, '核对单位换算系数');
    assert.equal(created.data.dshSessionId, undefined);
    assert.equal(created.data.dshTurnState, undefined);
    // Placed adjacent to anchor node
    assert.ok(created.position.x > 100);

    // Undo (Cmd+Z) cleanly removes the created Note
    wb.store.getState().undo();
    assert.equal(wb.store.getState().nodes.some((n) => n.id === noteId), false);
    assert.equal(wb.store.getState().nodes.length, 1);

    // Stale expectation is rejected cleanly
    const staleNote = wb.store.getState().createNoteNode('过期画布便签', {
      expect: { projectId: 'proj-other', workspaceId: 'ws-voice-1', bindingEpoch: 1 },
    });
    assert.equal(staleNote, null);
    assert.equal(wb.store.getState().nodes.length, 1);

    // Read-only canvas blocks Note creation
    wb.store.setState({ readOnly: true });
    assert.equal(wb.store.getState().createNoteNode('只读便签'), null);
    assert.equal(wb.store.getState().nodes.length, 1);
  } finally {
    wb.dispose();
  }
});

test('Slice 3: store.deleteNodesFromVoice stops running turn without modal Boundary Confirmation and restores node+edges on undo, while non-voice deleteNodes keeps Boundary Confirmation', async () => {
  const wb = createWorkbenchStore();
  try {
    mountIsolatedCanvas(wb, {
      nodes: [
        {
          id: 'n-parent',
          position: { x: 0, y: 0 },
          data: { kind: 'thought', question: '上游节点', response: '已完成', dshTurnState: 'completed' },
        },
        {
          id: 'n-running',
          position: { x: 480, y: 0 },
          data: {
            kind: 'thought',
            question: '运行中节点',
            displayTitle: '敏感性检验',
            dshSessionId: 'sess-run-1',
            dshTurnState: 'running',
          },
        },
      ],
      edges: [
        { id: 'e-parent-run', source: 'n-parent', target: 'n-running', data: { edgeRole: 'thought', contextPassMode: 'session-carry' } },
      ],
    });

    // 1) Non-voice UI click deleteNodes MUST STILL open deleteBoundaryConfirm modal for running node
    wb.store.getState().deleteNodes(['n-running']);
    assert.notEqual(wb.store.getState().deleteBoundaryConfirm, null);
    assert.deepEqual(wb.store.getState().deleteBoundaryConfirm?.runningIds, ['n-running']);
    assert.equal(wb.store.getState().nodes.some((n) => n.id === 'n-running'), true);
    wb.store.getState().cancelDeleteBoundary();
    assert.equal(wb.store.getState().deleteBoundaryConfirm, null);

    // 2) Voice-confirmed deleteNodesFromVoice skips modal, stops running turn first, removes node+edges undoably
    const stoppedCalls: Array<{ nodeId: string; track: string }> = [];
    const res = await wb.store.getState().deleteNodesFromVoice(['n-running'], {
      expect: { projectId: 'proj-voice-1', workspaceId: 'ws-voice-1', bindingEpoch: 1 },
      stopTurn: async (input) => {
        stoppedCalls.push({ nodeId: input.nodeId, track: input.track });
        return { ok: true };
      },
    });
    assert.equal(res.ok, true);
    assert.deepEqual(res.deletedIds, ['n-running']);
    assert.deepEqual(res.stoppedIds, ['n-running']);
    assert.equal(stoppedCalls.length, 1);
    assert.equal(stoppedCalls[0]?.nodeId, 'n-running');
    assert.equal(wb.store.getState().deleteBoundaryConfirm, null);
    assert.equal(wb.store.getState().nodes.some((n) => n.id === 'n-running'), false);
    assert.equal(wb.store.getState().edges.some((e) => e.id === 'e-parent-run'), false);

    // 3) Cmd+Z undo restores node AND incident edge with safe 'cancelled' state (never restarts turn!)
    wb.store.getState().undo();
    const restored = wb.store.getState().nodes.find((n) => n.id === 'n-running') as WorkbenchNode | undefined;
    assert.ok(restored, 'undo must restore voice-deleted node');
    assert.equal(restored.data.dshTurnState, 'cancelled');
    assert.equal(wb.store.getState().edges.some((e) => e.id === 'e-parent-run'), true);
  } finally {
    wb.dispose();
  }
});

test('Slice 3: promoteThoughtNode writes provenance edge into undo history so Cmd+Z can revert the canvas edge', async () => {
  const createdItem: WorkItemRecord = {
    id: 'tri-voice-1',
    schemaVersion: 1,
    kind: 'triage',
    domain: 'triage',
    title: '升格检验任务',
    state: 'needs-triage',
    relativePath: '.phytory/work/triage/01-voice.md',
    slug: '01-voice',
    parentSlug: null,
    parentId: null,
    blockedBy: [],
    claimedBy: null,
    claimedAt: null,
    extensions: {},
    body: '探索要点',
    etag: 'etag-1',
    mtimeMs: 1,
  };
  const baseSnapshot: PhytoryWorkspaceSnapshot = {
    schemaVersion: 1,
    workspaceId: 'ws-voice-1',
    workspacePath: '/tmp/ws-voice-1',
    initialized: true,
    isGitRepo: true,
    gitHead: 'abc123',
    hasGlossary: true,
    hasAdrDir: true,
    revision: 1,
    workItems: [],
    dependencyEdges: [],
    blockedMap: {},
    parseErrors: [],
    wikiPages: [],
    artifacts: [],
    outOfScope: [],
    activeLeases: {},
    recoverableIds: [],
    frontierIds: [],
    attentionIds: [],
  };
  const nextSnapshot: PhytoryWorkspaceSnapshot = {
    ...baseSnapshot,
    workItems: [createdItem],
  };

  const wb = createWorkbenchStore({
    workItemWriteback: {
      createPhytoryWorkItem: async () => ({ item: createdItem, snapshot: nextSnapshot }),
    },
  });
  try {
    mountIsolatedCanvas(wb, {
      nodes: [
        {
          id: 'n-promote',
          position: { x: 80, y: 80 },
          data: { kind: 'thought', question: '需要核验样本偏倚', response: '初步发现批次偏倚。', dshTurnState: 'completed' },
        },
      ],
      phytorySnapshot: baseSnapshot,
    });

    const outcome = await wb.store.getState().promoteThoughtNode({
      sourceNodeId: 'n-promote',
      targetKind: 'triage',
      title: '升格检验任务',
      body: '探索要点',
    });
    assert.equal(outcome.ok, true, `promoteThoughtNode failed: ${outcome.error ?? 'unknown'}`);
    const expectedTargetId = workItemNodeId('tri-voice-1');
    assert.equal(outcome.targetNodeId, expectedTargetId);
    assert.equal(
      wb.store.getState().edges.some((e) => e.source === 'n-promote' && e.target === expectedTargetId && e.data?.edgeRole === 'provenance'),
      true,
    );
    // Original Thought Node preserved intact (non-destructive)
    assert.equal(wb.store.getState().nodes.some((n) => n.id === 'n-promote'), true);

    // Undo removes the recorded provenance edge cleanly
    wb.store.getState().undo();
    assert.equal(
      wb.store.getState().edges.some((e) => e.source === 'n-promote' && e.target === expectedTargetId),
      false,
    );
  } finally {
    wb.dispose();
  }
});

function makeFakeClock(initialNow = 20_000) {
  let current = initialNow;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();

  return {
    now: () => current,
    setTimeout(fn: () => void, ms: number): number {
      const id = nextId++;
      timers.set(id, { at: current + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout(id: number): void {
      timers.delete(id);
    },
    async advance(ms: number): Promise<void> {
      const target = current + ms;
      for (;;) {
        let earliestId: number | null = null;
        let earliestAt = Infinity;
        for (const [id, entry] of timers.entries()) {
          if (entry.at <= target && entry.at < earliestAt) {
            earliestAt = entry.at;
            earliestId = id;
          }
        }
        if (earliestId === null) break;
        const entry = timers.get(earliestId)!;
        timers.delete(earliestId);
        current = entry.at;
        entry.fn();
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      current = target;
    },
  };
}

function buildCompletedLog(sessionId: string, requestId: string, answerText: string): string {
  return [
    { type: 'session', seq: 1, id: sessionId, cwd: '/ws' },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: `u-${sessionId}`, source: { kind: 'user', rpcId: requestId }, content: [{ type: 'text', text: 'q' }] } },
    { type: 'assistant/message', seq: 4, data: { message: { id: `a-${sessionId}`, role: 'assistant', content: [{ type: 'text', text: answerText }] } } },
    { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map((ev) => JSON.stringify(ev)).join('\n');
}

function makeMockRouteFetch(decision: Record<string, unknown>, tier = 'fast_decision', driver = 'decisions') {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    requests.push({ url: String(url), body });
    return new Response(
      JSON.stringify({
        ok: true,
        tier,
        driver,
        decision,
        reasonCode: 'ok',
        durationMs: 12,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;
  return { fetchImpl, requests };
}

test('Slice 4: Command 1 (followup_node) supports ordinary Thought Node and Composed View Node traceback to underlying source node with Session Carry', async (t) => {
  const decoded = makeSeedGraph([
    {
      id: 'n-origin',
      position: { x: 40, y: 80 },
      data: {
        kind: 'thought',
        question: '基线特征分布分析',
        response: '已完成三组队列的特征均值与标准差统计。',
        displayTitle: '基线：特征分布',
        dshSessionId: 'sess-origin',
        dshTurnState: 'completed',
      },
    },
    {
      id: 'n-origin::view::cohort-kpi',
      position: { x: 520, y: 80 },
      data: {
        kind: 'note',
        summary: '组合视图',
        displayTitle: '看板：队列指标对比',
        canvasResearchView: {
          version: 1,
          projectId: 'proj-voice-1',
          ownerNodeId: 'n-origin',
          viewId: 'cohort-kpi',
          declarations: [],
        },
      },
    },
  ]);
  let sessionSeq = 0;
  const env = createTestCanvasTurnEnv({
    graph: {
      projectId: 'proj-voice-1',
      phytoryWorkspaceId: 'ws-voice-1',
      nodes: decoded.nodes,
      edges: decoded.edges,
    },
    host: {
      sessionLogs: {
        'sess-origin': buildCompletedLog('sess-origin', 'rpc-sess-origin', '已完成基线特征分布分析。'),
      },
      onCreateSession: async () => {
        const sid = `sess-voice-follow-${++sessionSeq}`;
        env.host.setSessionLog(sid, buildCompletedLog(sid, `rpc-${sid}`, `回答 ${sid}`));
        return sid;
      },
      onForkSession: async () => {
        const sid = `sess-voice-fork-${++sessionSeq}`;
        env.host.setSessionLog(sid, buildCompletedLog(sid, `rpc-${sid}`, `分叉回答 ${sid}`));
        return sid;
      },
      resolveRpcId: (sessionId) => `rpc-${sessionId}`,
    },
  });
  t.after(() => env.dispose());

  assert.equal(
    resolveComposedViewSourceNodeId('n-origin::view::cohort-kpi', env.store.store.getState().nodes, env.store.store.getState().edges),
    'n-origin',
  );

  const catalog = buildCanvasVoiceCatalog(env.store.store.getState());
  const composedEntry = catalog.find((item) => item.nodeId === 'n-origin::view::cohort-kpi');
  assert.equal(composedEntry?.isComposedView, true);
  assert.equal(composedEntry?.sourceNodeId, 'n-origin');

  // Follow up targeting the Composed View Node traces back to `n-origin` via Session Carry
  let capturedBody: Record<string, unknown> | null = null;
  const { fetchImpl } = makeMockRouteFetch({
    command: 'followup_node',
    targetNodeId: 'n-origin::view::cohort-kpi',
    highImpact: false,
    reasonCode: 'matched_composed_view',
  });
  const recordingFetch: typeof fetch = async (input, init) => {
    capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    return fetchImpl(input, init);
  };
  const routed = await routeCanvasVoiceUtterance(
    { utterance: '按年龄分层再看一次方差检验' },
    { store: env.store, fetchImpl: recordingFetch },
  );
  assert.ok(capturedBody);
  const body = capturedBody as Record<string, unknown>;
  assert.equal('strategy' in body, false);
  assert.equal('decisionModel' in body, false);
  assert.equal('customEndpoint' in body, false);
  assert.equal('fallbackModelOverride' in body, false);
  assert.equal(routed.decision.command, 'followup_node');
  assert.equal(routed.pendingAction.targetLabel, '看板：队列指标对比');

  const result = await executeCanvasVoiceAction(routed.pendingAction, {
    ...env.deps,
  });
  assert.equal(result.ok, true, result.error);
  assert.ok(result.createdNodeId);
  assert.equal(env.host.submittedPrompts.length, 1);

  // Verify new child branch connects from underlying source `n-origin` (NOT the composed view card) with session-carry
  const childEdge = env.store.store.getState().edges.find(
    (e) => e.source === 'n-origin' && e.target === result.createdNodeId,
  );
  assert.ok(childEdge, 'Composed View follow-up must branch from underlying source node');
  assert.equal(childEdge.data?.contextPassMode, 'session-carry');
});

test('Slice 4: Command 2 (queue_followup) queues follow-up on running parent and reverts to editable draft on parent failure', async (t) => {
  const decoded = makeSeedGraph([
    {
      id: 'n-parent-run',
      position: { x: 40, y: 80 },
      data: {
        kind: 'thought',
        question: '正在跑混合效应模型',
        displayTitle: '回归：混合效应模型',
        dshSessionId: 'sess-run',
        dshTurnState: 'running',
      },
    },
  ]);
  const env = createTestCanvasTurnEnv({
    graph: {
      projectId: 'proj-voice-1',
      phytoryWorkspaceId: 'ws-voice-1',
      nodes: decoded.nodes,
      edges: decoded.edges,
    },
  });
  t.after(() => env.dispose());
  env.store.store.getState().select('n-parent-run');

  const { fetchImpl } = makeMockRouteFetch({
    command: 'queue_followup',
    targetNodeId: 'n-parent-run',
    highImpact: false,
    reasonCode: 'parent_running',
  });
  const routed = await routeCanvasVoiceUtterance(
    { utterance: '模型跑完后顺便输出残差 QQ 图' },
    { store: env.store, fetchImpl },
  );
  assert.equal(routed.decision.command, 'queue_followup');
  assert.equal(routed.pendingAction.highImpact, false);

  const execRes = await executeCanvasVoiceAction(routed.pendingAction, {
    ...env.deps,
  });
  assert.equal(execRes.ok, true, execRes.error);
  const queuedId = execRes.createdNodeId!;
  assert.ok(queuedId);

  const queuedNode = env.store.store.getState().nodes.find((n) => n.id === queuedId);
  assert.equal(queuedNode?.data.questionDraft?.branchSendIntent?.state, 'waiting');
  // Must NOT have dispatched to model yet while parent is running
  assert.equal(env.host.submittedPrompts.length, 0);

  // Simulate parent failure -> drain queue -> child reverts cleanly to editable draft with revert reason
  env.store.store.getState().transactGraph('graph-edit', undefined, (state) => ({
    nodes: state.nodes.map((n) => (
      n.id === 'n-parent-run'
        ? { ...n, data: { ...n.data, dshTurnState: 'error', dshTurnError: '上游模型超时' } }
        : n
    )),
  }));
  await drainQueuedCanvasTurn('proj-voice-1', queuedId, {
    ...env.deps,
  });

  const revertedNode = env.store.store.getState().nodes.find((n) => n.id === queuedId);
  assert.equal(revertedNode?.data.questionDraft?.branchSendIntent, undefined);
  assert.ok(revertedNode?.data.questionDraft?.queueRevertReason, 'queued child must record revert reason when parent fails');
  assert.equal(revertedNode?.data.questionDraft?.branchDraftText, '模型跑完后顺便输出残差 QQ 图');

  // Verify the normal completion path: when a running parent finishes, queued follow-up auto-dispatches
  const decodedOk = makeSeedGraph([
    {
      id: 'n-parent-ok',
      position: { x: 40, y: 80 },
      data: {
        kind: 'thought',
        question: '正在跑基线回归',
        displayTitle: '回归：基线模型',
        dshSessionId: 'sess-parent-ok',
        dshTurnState: 'running',
      },
    },
  ]);
  let okSeq = 0;
  const envOk = createTestCanvasTurnEnv({
    graph: {
      projectId: 'proj-voice-ok',
      phytoryWorkspaceId: 'ws-voice-1',
      nodes: decodedOk.nodes,
      edges: decodedOk.edges,
    },
    host: {
      sessionLogs: {
        'sess-parent-ok': buildCompletedLog('sess-parent-ok', 'rpc-sess-parent-ok', '基线回归已完成。'),
      },
      onCreateSession: async () => {
        const sid = `sess-q-auto-${++okSeq}`;
        envOk.host.setSessionLog(sid, buildCompletedLog(sid, `rpc-${sid}`, `自动续发回答 ${sid}`));
        return sid;
      },
      onForkSession: async () => {
        const sid = `sess-q-fork-${++okSeq}`;
        envOk.host.setSessionLog(sid, buildCompletedLog(sid, `rpc-${sid}`, `自动分叉回答 ${sid}`));
        return sid;
      },
      resolveRpcId: (sessionId) => `rpc-${sessionId}`,
    },
  });
  t.after(() => envOk.dispose());

  const routedOk = await routeCanvasVoiceUtterance(
    { utterance: '完成后顺便计算 AIC 和 BIC' },
    {
      store: envOk.store,
      fetchImpl: makeMockRouteFetch({
        command: 'queue_followup',
        targetNodeId: 'n-parent-ok',
        highImpact: false,
        reasonCode: 'parent_running',
      }).fetchImpl,
    },
  );
  const execOk = await executeCanvasVoiceAction(routedOk.pendingAction, { ...envOk.deps });
  assert.equal(execOk.ok, true, execOk.error);
  const autoQueuedId = execOk.createdNodeId!;
  assert.equal(envOk.host.submittedPrompts.length, 0);

  // Mark parent completed -> drain queue -> queued child automatically dispatches
  envOk.store.store.getState().transactGraph('graph-edit', undefined, (state) => ({
    nodes: state.nodes.map((n) => (
      n.id === 'n-parent-ok'
        ? { ...n, data: { ...n.data, dshTurnState: 'completed', response: '基线回归已完成。' } }
        : n
    )),
  }));
  await drainQueuedCanvasTurn('proj-voice-ok', autoQueuedId, { ...envOk.deps });
  assert.equal(envOk.host.submittedPrompts.length, 1, 'queued follow-up must auto-dispatch once parent completes');
});

test('Slice 4: Command 3 (interrupt_node) executes two-stage safe interrupt (soft-pause + noise recovery + confirmed cancel with no-rollback notice)', async (t) => {
  const decoded = makeSeedGraph([
    {
      id: 'n-running-stop',
      position: { x: 40, y: 80 },
      data: {
        kind: 'thought',
        question: '长耗时仿真任务',
        displayTitle: '仿真：参数扫描',
        dshSessionId: 'sess-stop-1',
        dshTurnState: 'running',
      },
    },
  ]);
  const env = createTestCanvasTurnEnv({
    graph: {
      projectId: 'proj-voice-1',
      phytoryWorkspaceId: 'ws-voice-1',
      nodes: decoded.nodes,
      edges: decoded.edges,
    },
  });
  t.after(() => env.dispose());
  const clock = makeFakeClock();

  const { fetchImpl } = makeMockRouteFetch({
    command: 'interrupt_node',
    targetNodeId: 'n-running-stop',
    highImpact: true,
    reasonCode: 'explicit_abort',
  });
  const orchestrator = createVoiceOrchestrator({ clock });
  bindCanvasVoiceToOrchestrator(orchestrator, {
    ...env.deps,
    fetchImpl,
  });
  orchestrator.startListening({ mode: 'canvas', sessionId: null, workspaceId: 'ws-voice-1' });

  // Stage 1: short cough (<300ms) -> ignored, zero soft pause, zero cancel
  orchestrator.handleVadEvent({ type: 'speech_onset', durationMs: 120 });
  assert.equal(orchestrator.getSnapshot().softPaused, false);
  assert.equal(env.host.cancelCalls.length, 0);

  // Stage 1: sustained speech (>=300ms) -> enters soft pause without cancelling running turn
  orchestrator.handleVadEvent({ type: 'speech_sustained', durationMs: 360 });
  assert.equal(orchestrator.getSnapshot().softPaused, true);
  assert.equal(env.host.cancelCalls.length, 0);

  // False alarm silence recovery restores soft pause seamlessly with zero cancel
  orchestrator.handleVadEvent({ type: 'noise_ignored' });
  assert.equal(orchestrator.getSnapshot().softPaused, false);
  assert.equal(env.host.cancelCalls.length, 0);

  // Confirmed final abort command -> enters high-impact 1.2s countdown -> executes cancel + no-rollback notice
  orchestrator.handleVadEvent({ type: 'speech_sustained', durationMs: 400 });
  const outcome = await orchestrator.handleFinalTranscript('停掉参数扫描那个运行中的节点');
  assert.equal(outcome.outcome, 'scheduled_countdown');
  assert.equal(orchestrator.getSnapshot().countdownAction?.kind, 'interrupt_node');
  assert.equal(orchestrator.getSnapshot().countdownAction?.highImpact, true);
  assert.equal(orchestrator.getSnapshot().countdownAction?.targetLabel, '仿真：参数扫描');
  assert.equal(env.host.cancelCalls.length, 0);

  await clock.advance(1200);
  assert.deepEqual(env.host.cancelCalls, ['sess-stop-1']);
  assert.equal(orchestrator.getSnapshot().interruptNotice?.kind, 'external-no-rollback');
});

test('Slice 4: Commands 4, 5, 6 (create_thought, create_note, navigate_or_cite focus & cite) work end-to-end with undo and zero model calls for Note', async (t) => {
  const decoded = makeSeedGraph([
    {
      id: 'n-ref',
      position: { x: 100, y: 100 },
      data: {
        kind: 'thought',
        question: '文献对比结论',
        response: '队列 B 的显著性优于队列 A。',
        displayTitle: '结论：队列对比',
        dshTurnState: 'completed',
      },
    },
  ]);
  let sessionSeq = 0;
  const env = createTestCanvasTurnEnv({
    graph: {
      projectId: 'proj-voice-1',
      phytoryWorkspaceId: 'ws-voice-1',
      nodes: decoded.nodes,
      edges: decoded.edges,
    },
    host: {
      onCreateSession: async () => {
        const sid = `sess-voice-thought-${++sessionSeq}`;
        env.host.setSessionLog(sid, buildCompletedLog(sid, `rpc-${sid}`, `回答 ${sid}`));
        return sid;
      },
      resolveRpcId: (sessionId) => `rpc-${sessionId}`,
    },
  });
  t.after(() => env.dispose());

  // Command 4: create_thought
  const thoughtFetch = makeMockRouteFetch({
    command: 'create_thought',
    targetNodeId: null,
    highImpact: false,
    reasonCode: 'new_topic',
  });
  const thoughtRoute = await routeCanvasVoiceUtterance(
    { utterance: '探索新的贝叶斯先验敏感性分析' },
    { store: env.store, fetchImpl: thoughtFetch.fetchImpl },
  );
  const thoughtRes = await executeCanvasVoiceAction(thoughtRoute.pendingAction, {
    ...env.deps,
    resolveViewportAnchor: () => ({ x: 640, y: 320 }),
  });
  assert.equal(thoughtRes.ok, true, thoughtRes.error);
  const createdThought = env.store.store.getState().nodes.find((n) => n.id === thoughtRes.createdNodeId);
  assert.ok(createdThought);
  assert.equal(createdThought.data.kind, 'thought');
  assert.deepEqual(createdThought.position, { x: 640, y: 320 });
  const submittedCountBeforeNote = env.host.submittedPrompts.length;
  assert.equal(submittedCountBeforeNote, 1);

  // Command 5: create_note (ZERO model calls!)
  const noteFetch = makeMockRouteFetch({
    command: 'create_note',
    targetNodeId: 'n-ref',
    noteText: '核对队列 B 样本排除标准',
    highImpact: false,
    reasonCode: 'memo_note',
  });
  const noteRoute = await routeCanvasVoiceUtterance(
    { utterance: '记一条便签：核对队列 B 样本排除标准' },
    { store: env.store, fetchImpl: noteFetch.fetchImpl },
  );
  const noteRes = await executeCanvasVoiceAction(noteRoute.pendingAction, {
    ...env.deps,
  });
  assert.equal(noteRes.ok, true, noteRes.error);
  assert.equal(env.host.submittedPrompts.length, submittedCountBeforeNote, 'create_note must trigger ZERO model turns');
  const createdNote = env.store.store.getState().nodes.find((n) => n.id === noteRes.createdNodeId);
  assert.equal(createdNote?.data.kind, 'note');
  assert.equal(createdNote?.data.question, '核对队列 B 样本排除标准');
  env.store.store.getState().undo();
  assert.equal(env.store.store.getState().nodes.some((n) => n.id === noteRes.createdNodeId), false);

  // Command 6a: navigate_or_cite (focus)
  const focusFetch = makeMockRouteFetch({
    command: 'navigate_or_cite',
    targetNodeId: 'n-ref',
    citeMode: 'focus',
    highImpact: false,
    reasonCode: 'focus_node',
  });
  const focusRoute = await routeCanvasVoiceUtterance(
    { utterance: '定位到结论队列对比那张卡' },
    { store: env.store, fetchImpl: focusFetch.fetchImpl },
  );
  const focusRes = await executeCanvasVoiceAction(focusRoute.pendingAction, {
    ...env.deps,
  });
  assert.equal(focusRes.ok, true, focusRes.error);
  assert.equal(env.store.store.getState().focusRequest?.id, 'n-ref');

  // Command 6b: navigate_or_cite (cite -> attaches Output Citation into draft Citation Items)
  const citeFetch = makeMockRouteFetch({
    command: 'navigate_or_cite',
    targetNodeId: 'n-ref',
    citeMode: 'cite',
    highImpact: false,
    reasonCode: 'cite_output',
  });
  const citeRoute = await routeCanvasVoiceUtterance(
    { utterance: '把结论队列对比作为输出引用加入草稿' },
    { store: env.store, fetchImpl: citeFetch.fetchImpl },
  );
  const citeRes = await executeCanvasVoiceAction(citeRoute.pendingAction, {
    ...env.deps,
  });
  assert.equal(citeRes.ok, true, citeRes.error);
  assert.ok(citeRes.createdNodeId);
  const draftWithCitation = env.store.store.getState().nodes.find((n) => n.id === citeRes.createdNodeId);
  const citedItems = draftWithCitation?.data.questionDraft?.citedEntities ?? [];
  assert.equal(
    citedItems.some((item) => item.sourceNodeId === 'n-ref' && item.label === '结论：队列对比'),
    true,
    'cite mode must write Output Citation into draft Citation Items (citedEntities)',
  );
  assert.equal(draftWithCitation?.data.questionDraft?.contextPassMode, 'output-citation');
});

test('Slice 4: Commands 7, 8, 9 (delete_node, toggle_rejection with Premise Drift, promote_node) all mark highImpact, execute via transactGraph, and undo cleanly', async () => {
  const createdItem: WorkItemRecord = {
    id: 'tri-voice-9',
    schemaVersion: 1,
    kind: 'triage',
    domain: 'triage',
    title: '实验主线：方案确认',
    state: 'needs-triage',
    relativePath: '.phytory/work/triage/09-plan.md',
    slug: '09-plan',
    parentSlug: null,
    parentId: null,
    blockedBy: [],
    claimedBy: null,
    claimedAt: null,
    extensions: {},
    body: '探索正文',
    etag: 'etag-9',
    mtimeMs: 9,
  };
  const baseSnapshot: PhytoryWorkspaceSnapshot = {
    schemaVersion: 1,
    workspaceId: 'ws-voice-1',
    workspacePath: '/tmp/ws-voice-1',
    initialized: true,
    isGitRepo: true,
    gitHead: 'abc123',
    hasGlossary: true,
    hasAdrDir: true,
    revision: 1,
    workItems: [],
    dependencyEdges: [],
    blockedMap: {},
    parseErrors: [],
    wikiPages: [],
    artifacts: [],
    outOfScope: [],
    activeLeases: {},
    recoverableIds: [],
    frontierIds: [],
    attentionIds: [],
  };
  const wb = createWorkbenchStore({
    workItemWriteback: {
      createPhytoryWorkItem: async () => ({
        item: createdItem,
        snapshot: { ...baseSnapshot, workItems: [createdItem] },
      }),
    },
  });
  try {
    mountIsolatedCanvas(wb, {
      nodes: [
        {
          id: 'n-up',
          position: { x: 0, y: 0 },
          data: {
            kind: 'thought',
            question: '假设 A：线性关系',
            response: '初步支持线性假设。',
            displayTitle: '实验主线：方案确认',
            dshTurnState: 'completed',
          },
        },
        {
          id: 'n-down',
          position: { x: 480, y: 0 },
          data: {
            kind: 'thought',
            question: '基于假设 A 的外推',
            response: '外推结论依赖假设 A。',
            displayTitle: '下游：外推结论',
            dshTurnState: 'completed',
          },
        },
        {
          id: 'n-del',
          position: { x: 0, y: 320 },
          data: {
            kind: 'thought',
            question: '冗余探索',
            displayTitle: '草稿：待清理',
            dshTurnState: 'completed',
          },
        },
      ],
      edges: [
        { id: 'e-up-down', source: 'n-up', target: 'n-down', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
        { id: 'e-up-del', source: 'n-up', target: 'n-del', data: { edgeRole: 'thought', contextPassMode: 'session-carry' } },
      ],
      phytorySnapshot: baseSnapshot,
    });

    // Command 8: toggle_rejection -> marks rejectedExploration + propagates downstream Premise Drift -> undo clears both
    const rejRoute = await routeCanvasVoiceUtterance(
      { utterance: '把实验主线方案确认这个分支排除掉' },
      {
        store: wb,
        fetchImpl: makeMockRouteFetch({
          command: 'toggle_rejection',
          targetNodeId: 'n-up',
          highImpact: true,
          reasonCode: 'exclude_branch',
        }).fetchImpl,
      },
    );
    assert.equal(rejRoute.pendingAction.highImpact, true);
    const rejRes = await executeCanvasVoiceAction(rejRoute.pendingAction, { store: wb });
    assert.equal(rejRes.ok, true, rejRes.error);
    assert.ok(wb.store.getState().nodes.find((n) => n.id === 'n-up')?.data.rejectedExploration);
    const drift = computePremiseDriftMap(wb.store.getState().nodes, wb.store.getState().edges);
    assert.equal(drift.get('n-down')?.drifted, true);
    assert.equal(drift.get('n-down')?.sources[0]?.reasonCode, 'upstream-rejected');

    wb.store.getState().undo();
    assert.equal(wb.store.getState().nodes.find((n) => n.id === 'n-up')?.data.rejectedExploration, undefined);
    assert.equal(computePremiseDriftMap(wb.store.getState().nodes, wb.store.getState().edges).get('n-down')?.drifted, false);

    // Command 9: promote_node -> non-destructively creates triage work item + provenance edge
    const promRoute = await routeCanvasVoiceUtterance(
      { utterance: '把实验主线方案确认转为工作项' },
      {
        store: wb,
        fetchImpl: makeMockRouteFetch({
          command: 'promote_node',
          targetNodeId: 'n-up',
          promotionTargetKind: 'triage',
          highImpact: true,
          reasonCode: 'promote_work_item',
        }).fetchImpl,
      },
    );
    assert.equal(promRoute.pendingAction.highImpact, true);
    const promRes = await executeCanvasVoiceAction(promRoute.pendingAction, { store: wb });
    assert.equal(promRes.ok, true, promRes.error);
    const workNodeId = workItemNodeId('tri-voice-9');
    assert.equal(wb.store.getState().nodes.some((n) => n.id === 'n-up'), true, 'original Thought Node must stay intact');
    assert.equal(
      wb.store.getState().edges.some((e) => e.source === 'n-up' && e.target === workNodeId && e.data?.edgeRole === 'provenance'),
      true,
    );

    // Command 7: delete_node -> removes node + edge without modal Boundary Confirmation -> undo restores both
    const delRoute = await routeCanvasVoiceUtterance(
      { utterance: '删除待清理那个草稿节点' },
      {
        store: wb,
        fetchImpl: makeMockRouteFetch({
          command: 'delete_node',
          targetNodeId: 'n-del',
          highImpact: true,
          reasonCode: 'delete_node',
        }).fetchImpl,
      },
    );
    assert.equal(delRoute.pendingAction.highImpact, true);
    const delRes = await executeCanvasVoiceAction(delRoute.pendingAction, { store: wb });
    assert.equal(delRes.ok, true, delRes.error);
    assert.equal(wb.store.getState().deleteBoundaryConfirm, null);
    assert.equal(wb.store.getState().nodes.some((n) => n.id === 'n-del'), false);
    assert.equal(wb.store.getState().edges.some((e) => e.id === 'e-up-del'), false);

    wb.store.getState().undo();
    assert.equal(wb.store.getState().nodes.some((n) => n.id === 'n-del'), true);
    assert.equal(wb.store.getState().edges.some((e) => e.id === 'e-up-del'), true);
  } finally {
    wb.dispose();
  }
});

test('Slice 4: 1.2s countdown supports override (resetting timer), cancel, zero partial-transcript triggers, and rejects stale cross-canvas commits', async () => {
  const wb = createWorkbenchStore();
  const clock = makeFakeClock();
  try {
    mountIsolatedCanvas(wb, {
      nodes: [
        { id: 'n-1', position: { x: 0, y: 0 }, data: { kind: 'thought', question: '节点 1', displayTitle: '分支一：原始方案', dshTurnState: 'completed' } },
        { id: 'n-2', position: { x: 450, y: 0 }, data: { kind: 'thought', question: '节点 2', displayTitle: '分支二：对照方案', dshTurnState: 'completed' } },
      ],
    });

    const routeMock = makeMockRouteFetch({
      command: 'delete_node',
      targetNodeId: 'n-1',
      highImpact: true,
      reasonCode: 'delete_n1',
    });
    const orchestrator = createVoiceOrchestrator({ clock });
    bindCanvasVoiceToOrchestrator(orchestrator, {
      store: wb,
      fetchImpl: routeMock.fetchImpl,
    });
    orchestrator.startListening({ mode: 'canvas', sessionId: null, workspaceId: 'ws-voice-1' });

    // Partial transcript MUST trigger ZERO router calls and ZERO graph writes
    orchestrator.handlePartialTranscript('删除分支一');
    assert.equal(routeMock.requests.length, 0);
    assert.equal(wb.store.getState().nodes.length, 2);

    // Final transcript enters 1.2s countdown -> user overrides to create_note at 700ms -> resets timer!
    await orchestrator.handleFinalTranscript('删除分支一');
    assert.equal(orchestrator.getSnapshot().phase, 'countdown_pending');
    assert.equal(orchestrator.getSnapshot().countdownAction?.kind, 'delete_node');
    await clock.advance(700);
    assert.equal(wb.store.getState().nodes.some((n) => n.id === 'n-1'), true);

    orchestrator.overrideCountdownAction({
      kind: 'create_note',
      label: '新建便签',
      targetLabel: '分支二：对照方案',
      targetNodeId: 'n-2',
      highImpact: false,
      payload: {
        ...(orchestrator.getSnapshot().countdownAction?.payload ?? {}),
        decision: { command: 'create_note', targetNodeId: 'n-2', highImpact: false, reasonCode: 'user_override' },
      },
    });
    // Advance 700ms (1400ms total since original, only 700ms since reset) -> still NOT executed!
    await clock.advance(700);
    assert.equal(wb.store.getState().nodes.length, 2);
    // Advance remaining 500ms -> executes overridden create_note, n-1 NEVER deleted!
    await clock.advance(500);
    assert.equal(wb.store.getState().nodes.some((n) => n.id === 'n-1'), true);
    assert.equal(wb.store.getState().nodes.some((n) => n.data.kind === 'note'), true);

    // Cancel inside countdown executes nothing
    await orchestrator.handleFinalTranscript('删除分支一');
    await clock.advance(500);
    orchestrator.cancelCountdown();
    await clock.advance(2000);
    assert.equal(wb.store.getState().nodes.some((n) => n.id === 'n-1'), true);

    // Cross-canvas switch during 1.2s countdown rejects stale commit
    await orchestrator.handleFinalTranscript('删除分支一');
    wb.store.setState({ projectId: 'proj-other-canvas', bindingEpoch: 99 });
    await clock.advance(1200);
    assert.equal(wb.store.getState().nodes.some((n) => n.id === 'n-1'), true, 'stale cross-canvas commit must be rejected');
  } finally {
    wb.dispose();
  }
});

test('Slice 4: read-only, ungroupedReadOnly, and projectRecovery canvases block all write commands (including cite) while allowing read-only focus', async () => {
  for (const [label, lockPatch] of [
    ['readOnly', { readOnly: true }],
    ['ungroupedReadOnly', { ungroupedReadOnly: true }],
    ['projectRecovery', { projectRecovery: 'unreadable' as const }],
  ] as const) {
    const wb = createWorkbenchStore();
    try {
      mountIsolatedCanvas(wb, {
        nodes: [
          { id: 'n-ro', position: { x: 0, y: 0 }, data: { kind: 'thought', question: '历史节点', displayTitle: '归档：基准结果', dshTurnState: 'completed' } },
        ],
        ...lockPatch,
      });

      // Write commands (create_note, delete_node, cite) are ALL blocked and emit read-only toast
      for (const decision of [
        { command: 'create_note', targetNodeId: null, highImpact: false, reasonCode: 'note' },
        { command: 'delete_node', targetNodeId: 'n-ro', highImpact: true, reasonCode: 'delete' },
        { command: 'navigate_or_cite', targetNodeId: 'n-ro', citeMode: 'cite', highImpact: false, reasonCode: 'cite' },
      ]) {
        const routed = await routeCanvasVoiceUtterance(
          { utterance: '测试写操作' },
          { store: wb, fetchImpl: makeMockRouteFetch(decision).fetchImpl },
        );
        const res = await executeCanvasVoiceAction(routed.pendingAction, { store: wb });
        assert.equal(res.ok, false, `${label} must block ${decision.command}`);
        assert.equal(wb.store.getState().nodes.length, 1);
        assert.ok(wb.store.getState().toasts.length > 0, `${label} must surface read-only toast`);
      }

      // Read-only focus IS allowed
      const focusRoute = await routeCanvasVoiceUtterance(
        { utterance: '聚焦到基准结果' },
        {
          store: wb,
          fetchImpl: makeMockRouteFetch({
            command: 'navigate_or_cite',
            targetNodeId: 'n-ro',
            citeMode: 'focus',
            highImpact: false,
            reasonCode: 'focus',
          }).fetchImpl,
        },
      );
      const focusRes = await executeCanvasVoiceAction(focusRoute.pendingAction, { store: wb });
      assert.equal(focusRes.ok, true, `${label} must allow read-only focus`);
      assert.equal(wb.store.getState().focusRequest?.id, 'n-ro');
    } finally {
      wb.dispose();
    }
  }
});

test('Slice 4: Canvas Mode strictly blocks verbal approval for BOTH standard approval AND question (cua-app-access) Runtime Host Approvals', async () => {
  const wb = createWorkbenchStore();
  const clock = makeFakeClock();
  try {
    mountIsolatedCanvas(wb, {
      nodes: [
        {
          id: 'n-approval',
          position: { x: 0, y: 0 },
          data: { kind: 'thought', question: '运行外部工具', dshSessionId: 'sess-app-1', dshTurnState: 'running' },
        },
      ],
    });

    const routeMock = makeMockRouteFetch({
      command: 'followup_node',
      targetNodeId: 'n-approval',
      highImpact: false,
      reasonCode: 'test',
    });

    // Case A: standard canvas execution Runtime Host Approval (`kind: 'approval'`)
    const checkStandard = inspectCanvasPendingApprovals(wb.store.getState(), {
      executionViews: {
        'proj-voice-1:n-approval': {
          execution: { projectId: 'proj-voice-1', nodeId: 'n-approval', attemptId: 'a1', delivery: 'accepted', observation: 'running' },
          host: {
            openState: 'open',
            running: true,
            removed: false,
            error: null,
            interaction: { key: 'k1', kind: 'approval', sessionId: 'sess-app-1', toolName: 'run_python', answerable: true },
          },
        } as never,
      },
      cuaPendingApprovals: [],
    });
    assert.equal(checkStandard.pending, true);
    assert.equal(checkStandard.includesCuaAppAccess, false);

    // Case B: CUA per-app consent question (`kind: 'question'` / `cua-app-access`)
    const checkCua = inspectCanvasPendingApprovals(wb.store.getState(), {
      executionViews: {},
      cuaPendingApprovals: [
        {
          key: 'cua-1',
          kind: 'question',
          sessionId: 'sess-app-1',
          callId: 'call-cua-1',
          appName: 'Excel',
          approvalType: 'cua-app-access',
          toolName: 'cua-app-access',
          reason: 'Allow Excel access for this session',
          createdAt: 1000,
        },
      ],
    });
    assert.equal(checkCua.pending, true);
    assert.equal(checkCua.includesCuaAppAccess, true);

    const orchestrator = createVoiceOrchestrator({ clock });
    bindCanvasVoiceToOrchestrator(orchestrator, {
      store: wb,
      fetchImpl: routeMock.fetchImpl,
      approvalInspector: () => checkCua,
    });
    orchestrator.startListening({ mode: 'canvas', sessionId: null, workspaceId: 'ws-voice-1' });

    const blocked = await orchestrator.handleFinalTranscript('允许本次');
    assert.equal(blocked.outcome, 'blocked_pending_approval');
    assert.equal(routeMock.requests.length, 0, 'blocked verbal approval must not even call router');
    assert.equal(orchestrator.getSnapshot().approvalBlockedNotice?.includesCuaAppAccess, true);
    assert.equal(orchestrator.getSnapshot().approvalBlockedNotice?.verbalApprovalAttempt, true);
    assert.equal(orchestrator.getSnapshot().countdownAction, null);

    // Even non-approval-keyword utterances remain fail-closed while approval is pending
    const blockedOther = await orchestrator.handleFinalTranscript('继续下一步计算');
    assert.equal(blockedOther.outcome, 'blocked_pending_approval');
    assert.equal(routeMock.requests.length, 0);
  } finally {
    wb.dispose();
  }
});

test('deleteNodesFromVoice avoids partial-failure dirty state when mixing Work-Item Projection Node and failing running Thought Node', async () => {
  const workItem: WorkItemRecord = {
    id: 'tri-mix-1',
    schemaVersion: 1,
    kind: 'triage',
    domain: 'triage',
    title: '混删工作项',
    state: 'needs-triage',
    relativePath: '.phytory/work/triage/01-mix.md',
    slug: '01-mix',
    parentSlug: null,
    parentId: null,
    blockedBy: [],
    claimedBy: null,
    claimedAt: null,
    extensions: {},
    body: '工作项正文',
    etag: 'etag-mix',
    mtimeMs: 1,
  };
  const snap: PhytoryWorkspaceSnapshot = {
    schemaVersion: 1,
    workspaceId: 'ws-voice-mix',
    workspacePath: '/tmp/ws-voice-mix',
    initialized: true,
    isGitRepo: true,
    gitHead: 'abc123',
    hasGlossary: true,
    hasAdrDir: true,
    revision: 1,
    workItems: [workItem],
    dependencyEdges: [],
    blockedMap: {},
    parseErrors: [],
    wikiPages: [],
    artifacts: [],
    outOfScope: [],
    activeLeases: {},
    recoverableIds: [],
    frontierIds: [],
    attentionIds: [],
  };
  const wb = createWorkbenchStore();
  try {
    mountIsolatedCanvas(wb, {
      nodes: [
        {
          id: 'n-mix-running',
          position: { x: 320, y: 0 },
          data: {
            kind: 'thought',
            question: '运行中节点',
            dshSessionId: 'sess-mix-run',
            dshTurnState: 'running',
          },
        },
      ],
      phytorySnapshot: snap,
    });
    const wiNodeId = workItemNodeId('tri-mix-1');
    const baseWiNode = makeSeedGraph([
      {
        id: wiNodeId,
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question: '混删工作项',
          displayTitle: '混删工作项',
        },
      },
    ]).nodes[0];
    wb.store.setState({
      nodes: [
        {
          ...baseWiNode,
          data: {
            ...baseWiNode.data,
            workItemId: 'tri-mix-1',
            workItemProjection: {
              item: workItem,
              blockers: [],
              isBlocked: false,
              isFrontier: false,
              isAttention: false,
              activeLease: null,
              isRecoverable: false,
              linkedArtifacts: [],
            },
          },
        },
        ...wb.store.getState().nodes,
      ],
    });

    // 1. Failing stopTurn on running Thought Node MUST NOT hide the Work-Item Projection Node
    const failedRes = await wb.store.getState().deleteNodesFromVoice(
      [wiNodeId, 'n-mix-running'],
      {
        stopTurn: async () => ({ ok: false, error: 'host unreachable' }),
      },
    );
    assert.equal(failedRes.ok, false);
    assert.deepEqual(
      wb.store.getState().hiddenWorkItemIds,
      [],
      'work item must NOT be hidden when sibling thought-node deletion fails',
    );
    assert.equal(wb.store.getState().nodes.some((n) => n.id === 'n-mix-running'), true);
    assert.equal(wb.store.getState().nodes.some((n) => n.id === wiNodeId), true);

    // 2. When stopTurn succeeds, both thought node is deleted AND work item is hidden, and deletedIds reports both
    const okRes = await wb.store.getState().deleteNodesFromVoice(
      [wiNodeId, 'n-mix-running'],
      {
        stopTurn: async () => ({ ok: true }),
      },
    );
    assert.equal(okRes.ok, true);
    assert.deepEqual(wb.store.getState().hiddenWorkItemIds, ['tri-mix-1']);
    assert.equal(okRes.deletedIds.includes(wiNodeId), true);
    assert.equal(okRes.deletedIds.includes('n-mix-running'), true);
    assert.equal(wb.store.getState().nodes.some((n) => n.id === 'n-mix-running'), false);
    assert.equal(wb.store.getState().nodes.some((n) => n.id === wiNodeId), false);
  } finally {
    wb.dispose();
  }
});
