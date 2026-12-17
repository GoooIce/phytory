import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorkbenchStore } from '../store.ts';
import { emptyHistory } from './history.ts';
import {
  applyCanvasDraftCommand,
  classifySourceStatus,
  hasWaitingBranchSource,
  isBranchReferenceEdge,
  prepareCanvasDraft,
  revertQueuedDraftsForDeletedSources,
  supportsBranchFollowUp,
  wireReferenceToFollowUpInGraph,
} from './canvas-drafts.ts';
import { decodeGraph, encodeGraph, isContextEdge } from './model.ts';

test('Slice 1: classifySourceStatus & hasWaitingBranchSource handle running, ended, reading, and deleted sources', () => {
  const projectId = 'slice-1-project';
  const graph = decodeGraph({
    nodes: [
      {
        id: 'parent-running',
        data: {
          question: '运行中问题',
          canvasExecution: {
            version: 1,
            projectId,
            nodeId: 'parent-running',
            attemptId: 'att-run',
            startedAt: '2026-12-03T00:00:00Z',
            delivery: 'accepted',
            observation: 'running',
            sessionId: 'sess-1',
            requestId: 'rpc-1',
            userMessageId: 'msg-1',
          },
        },
      },
      {
        id: 'parent-failed',
        data: {
          question: '失败问题',
          canvasExecution: {
            version: 1,
            projectId,
            nodeId: 'parent-failed',
            attemptId: 'att-fail',
            startedAt: '2026-12-03T00:00:00Z',
            delivery: 'accepted',
            observation: 'ended',
            endReason: 'error',
            sessionId: 'sess-2',
            requestId: 'rpc-2',
            userMessageId: 'msg-2',
          },
        },
      },
      {
        id: 'parent-cancelled',
        data: {
          question: '取消问题',
          canvasExecution: {
            version: 1,
            projectId,
            nodeId: 'parent-cancelled',
            attemptId: 'att-cancel',
            startedAt: '2026-12-03T00:00:00Z',
            delivery: 'accepted',
            observation: 'ended',
            endReason: 'cancelled',
            sessionId: 'sess-3',
            requestId: 'rpc-3',
            userMessageId: 'msg-3',
          },
        },
      },
      {
        id: 'parent-completed',
        data: {
          question: '完成问题',
          response: '最终回答',
          canvasExecution: {
            version: 1,
            projectId,
            nodeId: 'parent-completed',
            attemptId: 'att-done',
            startedAt: '2026-12-03T00:00:00Z',
            delivery: 'accepted',
            observation: 'completed',
            sessionId: 'sess-4',
            requestId: 'rpc-4',
            userMessageId: 'msg-4',
          },
        },
      },
      {
        id: 'parent-archived',
        data: { question: '已归档', archived: true },
      },
    ],
    edges: [],
  })!;

  assert.equal(classifySourceStatus('parent-running', graph.nodes), 'waiting');
  assert.equal(classifySourceStatus('parent-failed', graph.nodes), 'failed');
  assert.equal(classifySourceStatus('parent-cancelled', graph.nodes), 'cancelled');
  assert.equal(classifySourceStatus('parent-completed', graph.nodes), 'ready');
  assert.equal(
    classifySourceStatus('parent-completed', graph.nodes, {
      isExecutionReading: (pid, nid) => pid === projectId && nid === 'parent-completed',
    }),
    'waiting',
  );
  assert.equal(classifySourceStatus('parent-archived', graph.nodes), 'deleted');
  assert.equal(classifySourceStatus('does-not-exist', graph.nodes), 'deleted');

  const baseComp = { mode: 'entity' as const, condition: 'ln' as const, direction: 'both' as const, datasetVersion: null };
  const branchOnEnded = prepareCanvasDraft({
    projectId,
    requestId: 'child-ended',
    intent: 'branch',
    sourceNodeIds: ['parent-failed', 'parent-cancelled'],
    branchParentNodeId: 'parent-failed',
    branchQuestionText: '继续追问',
    nodes: graph.nodes,
    edges: [],
    now: '2026-12-03T00:00:00Z',
    composition: baseComp,
  });
  assert.equal(hasWaitingBranchSource(branchOnEnded, graph.nodes), false);

  const fanInWithRunning = prepareCanvasDraft({
    projectId,
    requestId: 'fanin-running',
    intent: 'fan-in',
    sourceNodeIds: ['parent-completed', 'parent-running'],
    branchQuestionText: '综合分析',
    nodes: graph.nodes,
    edges: [],
    now: '2026-12-03T00:00:00Z',
    composition: baseComp,
  });
  assert.equal(hasWaitingBranchSource(fanInWithRunning, graph.nodes), true);
  assert.equal(supportsBranchFollowUp(fanInWithRunning), true);

  const branchOnReading = prepareCanvasDraft({
    projectId,
    requestId: 'child-reading',
    intent: 'branch',
    sourceNodeIds: ['parent-completed'],
    branchParentNodeId: 'parent-completed',
    branchQuestionText: '读取中追问',
    nodes: graph.nodes,
    edges: [],
    now: '2026-12-03T00:00:00Z',
    composition: baseComp,
  });
  assert.equal(hasWaitingBranchSource(branchOnReading, graph.nodes), false);
  assert.equal(
    hasWaitingBranchSource(branchOnReading, graph.nodes, {
      isExecutionReading: (pid, nid) => pid === projectId && nid === 'parent-completed',
    }),
    true,
  );
});

test('Slice 2: applyCanvasDraftCommand creates thought, branch, panel-revision, fan-in, and save-draft with semantic draftOrigin', () => {
  const projectId = 'slice-2-project';
  const baseGraph = decodeGraph({
    nodes: [
      {
        id: 't-answer',
        position: { x: 100, y: 100 },
        data: { kind: 'thought', question: '基础问题', response: '基础回答', dshSessionId: 'sess-t-answer' },
      },
      {
        id: 'mat-1',
        position: { x: 100, y: 400 },
        data: { kind: 'file', question: 'paper.pdf', workspacePath: 'docs/paper.pdf', workspacePathStatus: 'matched' },
      },
    ],
    edges: [],
  })!;

  const graphState = { projectId, nodes: baseGraph.nodes, edges: baseGraph.edges };

  // 1) create-thought with custom non-prefixed draftId & empty initial text
  const thoughtRes = applyCanvasDraftCommand(
    graphState,
    { type: 'create-thought', draftId: 'custom-node-1', initialText: '' },
    { now: '2026-12-03T01:00:00Z' },
  );
  assert.equal(thoughtRes.draftId, 'custom-node-1');
  const thoughtNode = thoughtRes.graph.nodes.find((n) => n.id === 'custom-node-1')!;
  assert.equal(thoughtNode.data.questionDraft?.draftOrigin, 'thought');
  assert.equal(thoughtNode.data.questionDraft?.intent, 'root');
  assert.equal(thoughtNode.data.questionDraft?.branchDraftText, '');
  assert.equal(thoughtNode.data.questionDraft?.question, '请继续说明');

  // 2) create-branch from carryable thought parent -> session-carry default & single context edge
  const branchRes = applyCanvasDraftCommand(
    thoughtRes.graph,
    { type: 'create-branch', sourceId: 't-answer', draftId: 'custom-node-2', initialGoal: '追问细节' },
    { now: '2026-12-03T01:01:00Z' },
  );
  const branchNode = branchRes.graph.nodes.find((n) => n.id === 'custom-node-2')!;
  assert.equal(branchNode.data.questionDraft?.draftOrigin, 'branch');
  assert.equal(branchNode.data.questionDraft?.intent, 'branch');
  assert.equal(branchNode.data.questionDraft?.branchParentNodeId, 't-answer');
  assert.equal(branchNode.data.questionDraft?.contextPassMode, 'session-carry');
  assert.equal(branchNode.data.questionDraft?.branchDraftText, '追问细节');
  const branchEdge = branchRes.graph.edges.find((e) => e.target === 'custom-node-2' && isContextEdge(e))!;
  assert.equal(branchEdge.source, 't-answer');
  assert.equal(branchEdge.data.contextPassMode, 'session-carry');

  // 3) create-branch from content node -> output-citation default
  const matBranchRes = applyCanvasDraftCommand(
    branchRes.graph,
    { type: 'create-branch', sourceId: 'mat-1', draftId: 'custom-node-3', initialGoal: '读论文' },
    { now: '2026-12-03T01:02:00Z' },
  );
  const matBranchNode = matBranchRes.graph.nodes.find((n) => n.id === 'custom-node-3')!;
  assert.equal(matBranchNode.data.questionDraft?.contextPassMode, 'output-citation');

  // 4) create-panel-revision -> draftOrigin === 'panel-revision'
  const revRes = applyCanvasDraftCommand(
    matBranchRes.graph,
    {
      type: 'create-panel-revision',
      sourceId: 't-answer',
      draftId: 'custom-node-4',
      researchRevision: {
        version: 1,
        projectId,
        nodeId: 't-answer',
        taskId: 'task-1',
        attemptId: 'att-1',
        sessionId: 'sess-1',
        requestId: 'rpc-1',
        at: '2026-12-03T01:00:00Z',
      },
    },
    { now: '2026-12-03T01:03:00Z' },
  );
  const revNode = revRes.graph.nodes.find((n) => n.id === 'custom-node-4')!;
  assert.equal(revNode.data.questionDraft?.draftOrigin, 'panel-revision');
  assert.equal(revNode.data.questionDraft?.researchRevision?.nodeId, 't-answer');

  // 5) create-fan-in -> draftOrigin === 'fan-in', output-citation on all incoming edges
  const fanInRes = applyCanvasDraftCommand(
    revRes.graph,
    { type: 'create-fan-in', sourceIds: ['t-answer', 'mat-1'], draftId: 'custom-node-5', initialGoal: '综合' },
    { now: '2026-12-03T01:04:00Z' },
  );
  const fanInNode = fanInRes.graph.nodes.find((n) => n.id === 'custom-node-5')!;
  assert.equal(fanInNode.data.questionDraft?.draftOrigin, 'fan-in');
  assert.equal(fanInNode.data.questionDraft?.intent, 'fan-in');
  assert.equal(fanInNode.data.questionDraft?.branchParentNodeId, undefined);
  assert.equal(fanInNode.data.questionDraft?.contextPassMode, 'output-citation');
  const fanInEdges = fanInRes.graph.edges.filter((e) => e.target === 'custom-node-5' && isContextEdge(e));
  assert.equal(fanInEdges.length, 2);
  assert.ok(fanInEdges.every((e) => e.data.contextPassMode === 'output-citation'));

  // 6) draftOrigin survives encodeGraph/decodeGraph round-trip
  const encoded = encodeGraph({ nodes: [...fanInRes.graph.nodes], edges: [...fanInRes.graph.edges] }, baseGraph);
  const roundTripped = decodeGraph(encoded)!;
  assert.equal(roundTripped.nodes.find((n) => n.id === 'custom-node-5')?.data.questionDraft?.draftOrigin, 'fan-in');
});

test('Slice 3: canonical reconcile-sources, set-pass-mode, and prefix-free isBranchReferenceEdge preserve unknown fields & edge IDs', () => {
  const projectId = 'slice-3-project';
  const rawEnvelope = {
    version: 1,
    state: {
      nodes: [
        { id: 'alpha-turn', position: { x: 0, y: 0 }, data: { kind: 'thought', question: '主线问题', response: '主线回答内容', dshSessionId: 'sess-alpha-turn' } },
        { id: 'beta-doc', position: { x: 0, y: 260 }, data: { kind: 'file', question: 'data.csv', workspacePath: 'data.csv', workspacePathStatus: 'matched' } },
        { id: 'gamma-note', position: { x: 0, y: 520 }, data: { kind: 'note', question: '实验记录', response: '' } },
      ],
      edges: [],
    },
  };
  const decoded = decodeGraph(rawEnvelope)!;
  const baseState = { projectId, nodes: decoded.nodes, edges: decoded.edges };

  // 1) Create a thought draft with non-prefixed ID, wire alpha-turn, then wire beta-doc, then unwire all -> root
  const t1 = applyCanvasDraftCommand(
    baseState,
    { type: 'create-thought', draftId: 'unprefixed-thought', initialText: '探索问题' },
    { now: '2026-12-03T02:00:00Z' },
  );
  const t2 = applyCanvasDraftCommand(
    t1.graph,
    { type: 'reconcile-sources', nodeId: 'unprefixed-thought', sourceNodeIds: ['alpha-turn'], allowRemovePinnedParent: false },
    { now: '2026-12-03T02:01:00Z' },
  );
  const t2Draft = t2.graph.nodes.find((n) => n.id === 'unprefixed-thought')!.data.questionDraft!;
  assert.equal(t2Draft.intent, 'branch');
  assert.equal(t2Draft.contextPassMode, 'output-citation');
  const t2Edge = t2.graph.edges.find((e) => e.target === 'unprefixed-thought' && e.source === 'alpha-turn')!;
  assert.equal(isBranchReferenceEdge(t2Edge, t2.graph.nodes), true);

  // Removing all sources from thought draft succeeds even with allowRemovePinnedParent: false
  const t3 = applyCanvasDraftCommand(
    t2.graph,
    { type: 'reconcile-sources', nodeId: 'unprefixed-thought', sourceNodeIds: [], allowRemovePinnedParent: false },
    { now: '2026-12-03T02:02:00Z' },
  );
  assert.equal(t3.graph.nodes.find((n) => n.id === 'unprefixed-thought')!.data.questionDraft!.intent, 'root');
  assert.equal(t3.graph.edges.filter((e) => e.target === 'unprefixed-thought').length, 0);

  // 2) Branch draft with non-prefixed ID & non-canonical legacy edge with unknown fields
  const b1 = applyCanvasDraftCommand(
    t3.graph,
    { type: 'create-branch', sourceId: 'alpha-turn', draftId: 'unprefixed-branch', initialGoal: '深入追问' },
    { now: '2026-12-03T02:03:00Z' },
  );
  const b1WithCustomEdge = {
    ...b1.graph,
    edges: b1.graph.edges.map((e) =>
      e.target === 'unprefixed-branch' && e.source === 'alpha-turn'
        ? { ...e, id: 'custom-wire-99', customEdgeTag: 'preserve-me', data: { ...e.data, customMeta: { keep: 42 } } }
        : e,
    ),
  };

  // Pin protection: allowRemovePinnedParent: false refuses removing primary parent
  assert.throws(
    () =>
      applyCanvasDraftCommand(b1WithCustomEdge, {
        type: 'reconcile-sources',
        nodeId: 'unprefixed-branch',
        sourceNodeIds: ['beta-doc'],
        allowRemovePinnedParent: false,
      }),
    /不能移除追问的主来源/,
  );

  // Add second reference -> upgrades to fan-in while preserving session-carry & legacy edge ID/unknown fields
  const b2 = applyCanvasDraftCommand(
    b1WithCustomEdge,
    {
      type: 'reconcile-sources',
      nodeId: 'unprefixed-branch',
      sourceNodeIds: ['alpha-turn', 'beta-doc'],
      allowRemovePinnedParent: false,
    },
    { now: '2026-12-03T02:04:00Z' },
  );
  const b2Draft = b2.graph.nodes.find((n) => n.id === 'unprefixed-branch')!.data.questionDraft!;
  assert.equal(b2Draft.intent, 'fan-in');
  assert.equal(b2Draft.branchParentNodeId, 'alpha-turn');
  assert.equal(b2Draft.contextPassMode, 'session-carry');
  const survivingPrimaryEdge = b2.graph.edges.find((e) => e.target === 'unprefixed-branch' && e.source === 'alpha-turn')!;
  const extraEdge = b2.graph.edges.find((e) => e.target === 'unprefixed-branch' && e.source === 'beta-doc')!;
  assert.equal(survivingPrimaryEdge.id, 'custom-wire-99');
  assert.equal((survivingPrimaryEdge as unknown as Record<string, unknown>).customEdgeTag, 'preserve-me');
  assert.deepEqual((survivingPrimaryEdge.data as unknown as Record<string, unknown>).customMeta, { keep: 42 });
  assert.equal(survivingPrimaryEdge.data.contextPassMode, 'session-carry');
  assert.equal(extraEdge.data.contextPassMode, 'output-citation');
  assert.equal(isBranchReferenceEdge(survivingPrimaryEdge, b2.graph.nodes), false);
  assert.equal(isBranchReferenceEdge(extraEdge, b2.graph.nodes), true);

  // 3) set-pass-mode toggles to output-citation and back while preserving custom edge ID & fields
  const b3 = applyCanvasDraftCommand(
    b2.graph,
    { type: 'set-pass-mode', nodeId: 'unprefixed-branch', mode: 'output-citation' },
    { now: '2026-12-03T02:05:00Z' },
  );
  const b3Draft = b3.graph.nodes.find((n) => n.id === 'unprefixed-branch')!.data.questionDraft!;
  assert.equal(b3Draft.contextPassMode, 'output-citation');
  const b3Primary = b3.graph.edges.find((e) => e.id === 'custom-wire-99')!;
  assert.equal(b3Primary.data.contextPassMode, 'output-citation');
  assert.equal((b3Primary as unknown as Record<string, unknown>).customEdgeTag, 'preserve-me');

  // 4) allowRemovePinnedParent: true (wire deleteEdges path) removes alpha-turn and degrades cleanly
  const b4 = applyCanvasDraftCommand(
    b3.graph,
    {
      type: 'reconcile-sources',
      nodeId: 'unprefixed-branch',
      sourceNodeIds: ['beta-doc'],
      allowRemovePinnedParent: true,
    },
    { now: '2026-12-03T02:06:00Z' },
  );
  const b4Draft = b4.graph.nodes.find((n) => n.id === 'unprefixed-branch')!.data.questionDraft!;
  assert.equal(b4Draft.intent, 'branch');
  assert.equal(b4Draft.branchParentNodeId, undefined);
  assert.equal(b4Draft.contextPassMode, 'output-citation');
  assert.match(b4Draft.contextText, /data\.csv/);

  // 5) wireReferenceToFollowUpInGraph attaches cleanly without prefix heuristics
  const wired = wireReferenceToFollowUpInGraph(b4.graph, 'alpha-turn', 'gamma-note', { now: '2026-12-03T02:07:00Z' });
  assert.equal(wired.status, 'attached');
  assert.ok(wired.draftId);
});

test('Slice 3: fresh isolated WorkbenchStore instance reconciles branchParentNodeId, passModes, and unknown fields without importing draft-store', () => {
  const { store, dispose } = createWorkbenchStore();
  try {
    const decoded = decodeGraph({
      version: 1,
      state: {
        nodes: [
          { id: 'p-turn', position: { x: 0, y: 0 }, data: { kind: 'thought', question: '父问题', response: '父回答' } },
          { id: 'extra-doc', position: { x: 0, y: 300 }, data: { kind: 'note', question: '附注材料' } },
          {
            id: 'd-branch',
            position: { x: 400, y: 0 },
            data: {
              kind: 'thought',
              question: '子追问',
              isBranch: true,
              questionDraft: {
                version: 1,
                requestId: 'd-branch',
                projectId: 'iso-p',
                draftOrigin: 'branch',
                composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
                question: '子追问',
                branchDraftText: '子追问',
                intent: 'branch',
                sourceNodeIds: ['p-turn'],
                branchParentNodeId: 'p-turn',
                contextPassMode: 'session-carry',
                sourceSnapshots: [],
                contextText: 'initial',
                createdAt: '2026-12-03T00:00:00Z',
                updatedAt: '2026-12-03T00:00:00Z',
              },
            },
          },
        ],
        edges: [
          {
            id: 'legacy-carry-edge',
            source: 'p-turn',
            target: 'd-branch',
            customEdgeField: 'still-here',
            data: { contextOrder: 0, contextPassMode: 'session-carry', createdAt: '2025-01-01T00:00:00Z' },
          },
        ],
      },
    });
    assert.ok(decoded);

    store.setState({
      ready: true,
      source: 'project',
      projectId: 'iso-p',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      projectRecovery: null,
      nodes: decoded.nodes,
      edges: decoded.edges,
      history: emptyHistory(),
      revision: 0,
    });

    assert.equal(store.getState().connect({ source: 'extra-doc', target: 'd-branch' }), true);
    const afterConnect = store.getState();
    const draftAfterConnect = afterConnect.nodes.find((n) => n.id === 'd-branch')?.data.questionDraft;
    assert.equal(draftAfterConnect?.branchParentNodeId, 'p-turn');
    assert.equal(draftAfterConnect?.contextPassMode, 'session-carry');
    assert.equal(draftAfterConnect?.branchDraftText, '子追问');
    const encodedConnect = encodeGraph({ nodes: afterConnect.nodes, edges: afterConnect.edges }, decoded) as {
      state: { edges: Array<Record<string, unknown>> };
    };
    const rawCarryEdge = encodedConnect.state.edges.find((e) => e.id === 'legacy-carry-edge');
    assert.equal(rawCarryEdge?.customEdgeField, 'still-here');
    assert.equal((rawCarryEdge?.data as Record<string, unknown> | undefined)?.contextPassMode, 'session-carry');
    const rawExtraEdge = encodedConnect.state.edges.find((e) => e.source === 'extra-doc' && e.target === 'd-branch');
    assert.equal((rawExtraEdge?.data as Record<string, unknown> | undefined)?.contextPassMode, 'output-citation');

    store.getState().deleteEdges(['legacy-carry-edge']);
    const afterDel = store.getState();
    const draftAfterDel = afterDel.nodes.find((n) => n.id === 'd-branch')?.data.questionDraft;
    assert.equal(draftAfterDel?.branchParentNodeId, undefined);
    assert.equal(draftAfterDel?.contextPassMode, 'output-citation');
    assert.deepEqual(draftAfterDel?.sourceNodeIds, ['extra-doc']);
  } finally {
    dispose();
  }
});

test('Slice 4: revert-queued-draft and revertQueuedDraftsForDeletedSources recompile context, degrade passMode, and reconcile edges losslessly', () => {
  const projectId = 'slice-4-project';
  const raw = {
    version: 1,
    state: {
      nodes: [
        {
          id: 'p-running',
          position: { x: 0, y: 0 },
          data: {
            kind: 'thought',
            question: '运行中父问题',
            response: '旧父回答文本',
            dshTurnState: 'running',
          },
        },
        {
          id: 'doc-keep',
          position: { x: 0, y: 300 },
          data: { kind: 'note', question: '保留便签说明' },
        },
      ],
      edges: [],
    },
  };
  const decoded = decodeGraph(raw)!;
  const created = applyCanvasDraftCommand(
    { projectId, nodes: decoded.nodes, edges: decoded.edges },
    { type: 'create-branch', sourceId: 'p-running', draftId: 'q-child', initialGoal: '待排队追问正文' },
    { now: '2026-12-03T03:00:00Z' },
  );
  const wired = applyCanvasDraftCommand(
    created.graph,
    { type: 'reconcile-sources', nodeId: 'q-child', sourceNodeIds: ['p-running', 'doc-keep'], allowRemovePinnedParent: false },
    { now: '2026-12-03T03:01:00Z' },
  );
  // Attach branchSendIntent & custom edge field on doc-keep edge
  const queuedNodes = wired.graph.nodes.map((n) =>
    n.id === 'q-child'
      ? {
          ...n,
          data: {
            ...n.data,
            questionDraft: {
              ...n.data.questionDraft!,
              branchSendIntent: { version: 1 as const, id: 'intent-42', state: 'waiting' as const, basis: 'b' },
            },
          },
        }
      : n,
  );
  const queuedEdges = wired.graph.edges.map((e) =>
    e.source === 'doc-keep' && e.target === 'q-child'
      ? { ...e, id: 'keep-edge-custom', customKeepTag: 'survives' }
      : e,
  );

  // 1) Pure revert-queued-draft deleting primary parent p-running
  const reverted = applyCanvasDraftCommand(
    { projectId, nodes: queuedNodes, edges: queuedEdges },
    {
      type: 'revert-queued-draft',
      nodeId: 'q-child',
      revertReason: '父节点已被删除',
      deletedSourceIds: ['p-running'],
      expectedIntentId: 'intent-42',
    },
    { now: '2026-12-03T03:02:00Z' },
  );
  const revDraft = reverted.graph.nodes.find((n) => n.id === 'q-child')!.data.questionDraft!;
  assert.equal(revDraft.branchSendIntent, undefined);
  assert.equal(revDraft.queueRevertReason, '父节点已被删除');
  assert.equal(revDraft.branchDraftText, '待排队追问正文');
  assert.deepEqual(revDraft.sourceNodeIds, ['doc-keep']);
  assert.equal(revDraft.branchParentNodeId, undefined);
  assert.equal(revDraft.contextPassMode, 'output-citation');
  assert.equal(revDraft.intent, 'branch');
  assert.doesNotMatch(revDraft.contextText, /旧父回答文本/);
  assert.match(revDraft.contextText, /保留便签说明/);
  const survivingEdge = reverted.graph.edges.find((e) => e.id === 'keep-edge-custom')!;
  assert.ok(survivingEdge);
  assert.equal(survivingEdge.data.contextOrder, 0);
  assert.equal(survivingEdge.data.contextPassMode, 'output-citation');
  assert.equal((survivingEdge as unknown as Record<string, unknown>).customKeepTag, 'survives');

  // 2) revertQueuedDraftsForDeletedSources handles deleting all sources -> degrades to root
  const deletedIds = new Set(['p-running', 'doc-keep']);
  const remainingNodes = queuedNodes.filter((n) => !deletedIds.has(n.id));
  const remainingEdges = queuedEdges.filter((e) => !deletedIds.has(e.source) && !deletedIds.has(e.target));
  const batchReverted = revertQueuedDraftsForDeletedSources(
    { projectId, nodes: remainingNodes, edges: remainingEdges },
    queuedNodes,
    deletedIds,
    { now: '2026-12-03T03:03:00Z' },
  );
  const batchDraft = batchReverted.nodes.find((n) => n.id === 'q-child')!.data.questionDraft!;
  assert.equal(batchDraft.intent, 'root');
  assert.deepEqual(batchDraft.sourceNodeIds, []);
  assert.equal(batchDraft.branchParentNodeId, undefined);
  assert.equal(batchDraft.contextPassMode, undefined);
  assert.equal(batchDraft.branchDraftText, '待排队追问正文');
  assert.match(batchDraft.queueRevertReason ?? '', /父节点已被删除/);
});

test('Slice 5: create-comparative-replay derives immutable replayOf sibling with provenance edge and upstream remapping', () => {
  const projectId = 'slice-5-project';
  const graph = decodeGraph({
    nodes: [
      { id: 'up-v1', position: { x: 0, y: 0 }, data: { kind: 'thought', question: '旧前提', response: '旧结论', archived: true } },
      { id: 'up-v2', position: { x: 0, y: 260 }, data: { kind: 'thought', question: '新前提', response: '新结论', replayOf: 'up-v1', modifiedAt: '2026-12-03T01:00:00Z' } },
      {
        id: 'orig-turn',
        position: { x: 420, y: 100 },
        data: {
          kind: 'thought',
          question: '原分析问题',
          response: '原分析结论',
          dshTurnState: 'completed',
          dshPreset: 'custom-preset',
          dshModel: 'deepseek-reasoner',
          dshReasoningEffort: 'high',
          forceFork: true,
          questionDraft: {
            version: 1,
            requestId: 'orig-turn',
            projectId,
            draftOrigin: 'branch',
            composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
            question: '原分析问题',
            intent: 'branch',
            sourceNodeIds: ['up-v1'],
            branchParentNodeId: 'up-v1',
            contextPassMode: 'session-carry',
            sourceSnapshots: [],
            contextText: 'old',
            createdAt: '2026-12-03T00:00:00Z',
            updatedAt: '2026-12-03T00:00:00Z',
          },
        },
      },
      {
        id: 'downstream-turn',
        position: { x: 840, y: 100 },
        data: { kind: 'thought', question: '下游问题', response: '下游回答' },
      },
    ],
    edges: [
      { id: 'orig-carry', source: 'up-v1', target: 'orig-turn', data: { contextOrder: 0, contextPassMode: 'session-carry' } },
      { id: 'down-edge', source: 'orig-turn', target: 'downstream-turn', data: { contextOrder: 0 } },
    ],
  })!;

  const res = applyCanvasDraftCommand(
    { projectId, nodes: graph.nodes, edges: graph.edges },
    {
      type: 'create-comparative-replay',
      sourceNodeId: 'orig-turn',
      draftId: 'custom-replay-id',
      questionOverride: '修订后分析问题',
      openChannelOverride: true,
      useLatestPremises: true,
    },
    { now: '2026-12-03T04:00:00Z' },
  );

  assert.equal(res.draftId, 'custom-replay-id');
  const originalAfter = res.graph.nodes.find((n) => n.id === 'orig-turn')!;
  assert.equal(originalAfter.data.question, '原分析问题');
  assert.equal(originalAfter.data.response, '原分析结论');
  // Downstream edge from orig-turn untouched
  assert.ok(res.graph.edges.some((e) => e.id === 'down-edge' && e.source === 'orig-turn' && e.target === 'downstream-turn'));

  const replayNode = res.graph.nodes.find((n) => n.id === 'custom-replay-id')!;
  assert.equal(replayNode.data.replayOf, 'orig-turn');
  assert.equal(replayNode.data.dshTurnState, 'draft');
  assert.equal(replayNode.data.dshPreset, 'custom-preset');
  assert.equal(replayNode.data.dshModel, 'deepseek-reasoner');
  assert.equal(replayNode.data.dshReasoningEffort, 'high');
  assert.equal(replayNode.data.forceFork, true);
  assert.equal(replayNode.data.dshOverridePrompt, true);
  assert.equal(replayNode.data.questionDraft?.draftOrigin, 'replay');
  assert.equal(replayNode.data.questionDraft?.question, '修订后分析问题');
  assert.deepEqual(replayNode.data.questionDraft?.sourceNodeIds, ['up-v2']);
  assert.equal(replayNode.data.questionDraft?.branchParentNodeId, 'up-v2');
  assert.equal(replayNode.data.questionDraft?.contextPassMode, 'session-carry');
  assert.match(replayNode.data.questionDraft?.contextText ?? '', /新结论/);

  const provEdge = res.graph.edges.find((e) => e.source === 'orig-turn' && e.target === 'custom-replay-id')!;
  assert.ok(provEdge);
  assert.equal(isContextEdge(provEdge), false);
  assert.equal(provEdge.data.edgeRole, 'provenance');
  assert.equal(provEdge.data.isEvidenceLineage, true);
  assert.equal(provEdge.data.supersedesNodeId, 'orig-turn');
});

test('#281: static missing-session parent defaults to output-citation, running parent keeps session-carry, and citedEntities commands/codec dedupe & round-trip', async () => {
  const {
    isUnsentCanvasDraftNode,
    isParentStaticallyMissingHostSession,
  } = await import('./canvas-drafts.ts');
  const { encodeGraph } = await import('./model.ts');
  const projectId = 'proj-281-drafts';
  const baseGraph = decodeGraph({
    nodes: [
      {
        id: 'p-no-session',
        position: { x: 100, y: 100 },
        data: { kind: 'thought', question: '导入节点', response: '无宿主会话的回答' },
      },
      {
        id: 'p-running',
        position: { x: 100, y: 340 },
        data: { kind: 'thought', question: '运行中父节点', response: '', dshTurnState: 'running' },
      },
      {
        id: 'p-with-session',
        position: { x: 100, y: 580 },
        data: { kind: 'thought', question: '有会话节点', response: '完成回答', dshSessionId: 'sess-real-1' },
      },
    ],
    edges: [],
  })!;

  const noSessParent = baseGraph.nodes.find((n) => n.id === 'p-no-session')!;
  const runningParent = baseGraph.nodes.find((n) => n.id === 'p-running')!;
  const liveParent = baseGraph.nodes.find((n) => n.id === 'p-with-session')!;
  assert.equal(isParentStaticallyMissingHostSession(noSessParent), true);
  assert.equal(isParentStaticallyMissingHostSession(runningParent), false);
  assert.equal(isParentStaticallyMissingHostSession(liveParent), false);

  // 1) Branch from static missing-session parent defaults to output-citation & blocks switching to session-carry
  const staticBranch = applyCanvasDraftCommand(
    { projectId, nodes: baseGraph.nodes, edges: baseGraph.edges },
    {
      type: 'create-branch',
      sourceId: 'p-no-session',
      draftId: 'draft-no-sess',
      initialGoal: '',
      citedEntities: [{ key: 'view', value: 'drug-cohort', label: '药物队列核心指标', viewId: 'drug-cohort' }],
    },
    { now: '2026-12-17T00:00:00Z' },
  );
  const draftNode = staticBranch.graph.nodes.find((n) => n.id === 'draft-no-sess')!;
  assert.equal(isUnsentCanvasDraftNode(draftNode), true);
  assert.equal(draftNode.data.questionDraft?.contextPassMode, 'output-citation');
  assert.equal(draftNode.data.questionDraft?.branchDraftText, '');
  assert.deepEqual(draftNode.data.questionDraft?.citedEntities, [
    { key: 'view', value: 'drug-cohort', label: '药物队列核心指标', viewId: 'drug-cohort' },
  ]);
  const draftEdge = staticBranch.graph.edges.find((e) => e.target === 'draft-no-sess' && isContextEdge(e))!;
  assert.equal(draftEdge.data.contextPassMode, 'output-citation');
  assert.throws(
    () => applyCanvasDraftCommand(staticBranch.graph, { type: 'set-pass-mode', nodeId: 'draft-no-sess', mode: 'session-carry' }),
    /无宿主会话/,
  );

  // 2) Dedupe add-cited-entity by key+value, append distinct entity, then remove one
  const dupRes = applyCanvasDraftCommand(
    staticBranch.graph,
    {
      type: 'add-cited-entity',
      nodeId: 'draft-no-sess',
      entity: { key: 'view', value: 'drug-cohort', label: '药物队列核心指标', viewId: 'drug-cohort' },
    },
    { now: '2026-12-17T00:01:00Z' },
  );
  assert.equal(dupRes.noOp, true);
  assert.equal(dupRes.focusDraftInput, true);

  const appended = applyCanvasDraftCommand(
    staticBranch.graph,
    {
      type: 'add-cited-entity',
      nodeId: 'draft-no-sess',
      entity: { key: 'sample', value: 'S-101', label: '样本 S-101' },
    },
    { now: '2026-12-17T00:02:00Z' },
  );
  assert.equal(appended.noOp, undefined);
  const appendedNode = appended.graph.nodes.find((n) => n.id === 'draft-no-sess')!;
  assert.equal(appendedNode.data.questionDraft?.citedEntities?.length, 2);
  assert.equal(appendedNode.data.questionDraft?.branchDraftText, '');

  // Round-trip citedEntities through encodeGraph / decodeGraph & fail-closed on malformed entry
  const encoded = encodeGraph({ nodes: [...appended.graph.nodes], edges: [...appended.graph.edges] }, baseGraph);
  const decoded = decodeGraph(encoded)!;
  const decodedDraft = decoded.nodes.find((n) => n.id === 'draft-no-sess')?.data.questionDraft;
  assert.equal(decodedDraft?.citedEntities?.length, 2);
  assert.equal(decodedDraft?.citedEntities?.[0]?.viewId, 'drug-cohort');

  const malformed = structuredClone(encoded) as Record<string, unknown>;
  const malformedNodes = (malformed.nodes ?? (malformed.state as { nodes?: unknown[] })?.nodes) as Array<{ id: string; data: Record<string, unknown> }>;
  const targetRaw = malformedNodes.find((n) => n.id === 'draft-no-sess')!;
  (targetRaw.data.questionDraft as Record<string, unknown>).citedEntities = [{ key: '', value: 'bad', label: '' }];
  const decodedMalformed = decodeGraph(malformed)!;
  assert.equal(decodedMalformed.nodes.find((n) => n.id === 'draft-no-sess')?.data.questionDraft, undefined);

  const removed = applyCanvasDraftCommand(
    appended.graph,
    { type: 'remove-cited-entity', nodeId: 'draft-no-sess', key: 'view', value: 'drug-cohort' },
    { now: '2026-12-17T00:03:00Z' },
  );
  const afterRemove = removed.graph.nodes.find((n) => n.id === 'draft-no-sess')!;
  assert.deepEqual(afterRemove.data.questionDraft?.citedEntities, [
    { key: 'sample', value: 'S-101', label: '样本 S-101' },
  ]);

  // 3) Branch from running parent (no dshSessionId yet) stays session-carry for queued continuation
  const runningBranch = applyCanvasDraftCommand(
    { projectId, nodes: baseGraph.nodes, edges: baseGraph.edges },
    { type: 'create-branch', sourceId: 'p-running', draftId: 'draft-running-child', initialGoal: '等父节点完成后继续' },
    { now: '2026-12-17T00:04:00Z' },
  );
  const runningChild = runningBranch.graph.nodes.find((n) => n.id === 'draft-running-child')!;
  assert.equal(runningChild.data.questionDraft?.contextPassMode, 'session-carry');
});
