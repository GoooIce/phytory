import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useWorkbench } from '../store.ts';
import { emptyHistory } from './history.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';
import { decodeGraph, encodeGraph, isContextEdge } from './model.ts';
import { reopenFailedDshDraft } from './canvas-turn/index.ts';
import { retryThoughtNodeRequest } from './canvas-turn/index.ts';
import { isCompletedThoughtNode, openComparativeReplayDraft, setNodeRejectedExploration } from './canvas-draft-store.ts';
import { compileExecutionContext } from './execution-context.ts';
import { supersedingNodeIds } from './graph.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));

test('model round-trip preserves replayOf beyond initial raw creation and persists/clears rejectedExploration', () => {
  const initialRaw = {
    version: 1,
    state: {
      nodes: [
        {
          id: 'orig-1',
          position: { x: 100, y: 100 },
          data: {
            kind: 'thought',
            question: '初始研究问题',
            response: '初始完整回答',
            dshTurnState: 'completed',
          },
        },
        {
          id: 'replay-1',
          position: { x: 100, y: 380 },
          data: {
            kind: 'thought',
            question: '初始研究问题（对照重跑）',
            response: '新回答',
            dshTurnState: 'completed',
          },
        },
      ],
      edges: [],
    },
  };

  // Decode an already-persisted graph, mutate replayOf & rejectedExploration in memory,
  // encode it, decode again, mutate again, and re-encode to ensure unconditional persistence.
  const decoded1 = decodeGraph(initialRaw)!;
  assert.ok(decoded1);
  decoded1.nodes[1].data.replayOf = 'orig-1';
  decoded1.nodes[0].data.rejectedExploration = {
    rejectedAt: '2026-12-02T08:00:00.000Z',
    reason: '对照组批次污染，路径不可行',
  };

  const encoded1 = encodeGraph({ nodes: decoded1.nodes, edges: decoded1.edges }, decoded1);
  const decoded2 = decodeGraph(encoded1)!;
  assert.equal(decoded2.nodes[1].data.replayOf, 'orig-1', 'replayOf must persist when raw !== undefined');
  assert.deepEqual(decoded2.nodes[0].data.rejectedExploration, {
    rejectedAt: '2026-12-02T08:00:00.000Z',
    reason: '对照组批次污染，路径不可行',
  });

  // Subsequent move/save round-trip keeps replayOf intact, and unmarking rejectedExploration deletes it cleanly.
  decoded2.nodes[1].position.y = 420;
  decoded2.nodes[0].data.rejectedExploration = undefined;
  const encoded2 = encodeGraph({ nodes: decoded2.nodes, edges: decoded2.edges }, decoded2);
  const decoded3 = decodeGraph(encoded2)!;
  assert.equal(decoded3.nodes[1].data.replayOf, 'orig-1', 'replayOf must survive subsequent save round-trips');
  assert.equal(decoded3.nodes[0].data.rejectedExploration, undefined, 'cleared rejectedExploration must not resurrect');
});

function mountTestGraph(rawGraph: { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> }) {
  const graph = decodeGraph(rawGraph)!;
  assert.ok(graph);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'proj-ticket-113',
    projectName: '对照重跑与探索否定测试',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    revision: 0,
    dirty: false,
    selectedId: null,
    selectedIds: [],
    selectedEdgeId: null,
  });
  return graph;
}

test('completed thought nodes cannot be mutated in place by reopenFailedDshDraft or retryThoughtNodeRequest, while errored and cancelled nodes still reopen in place', async () => {
  mountTestGraph({
    nodes: [
      {
        id: 'parent-1',
        position: { x: 80, y: 120 },
        data: {
          kind: 'thought',
          question: '上游前提问题',
          response: '上游回答',
          dshTurnState: 'completed',
          dshSessionId: 'sess-parent',
        },
      },
      {
        id: 'completed-1',
        position: { x: 560, y: 120 },
        data: {
          kind: 'thought',
          question: '对比两种催化条件下的产率',
          response: '条件 A 产率 84%，条件 B 产率 71%。',
          summary: '条件 A 更优',
          dshTurnState: 'completed',
          dshSessionId: 'sess-completed-1',
          dshPreset: 'research',
          dshModel: 'deepseek-reasoner',
          dshReasoningEffort: 'high',
        },
      },
      {
        id: 'child-1',
        position: { x: 1040, y: 120 },
        data: {
          kind: 'thought',
          question: '基于已完成结论的下游追问',
          response: '下游结论',
          dshTurnState: 'completed',
        },
      },
      {
        id: 'failed-1',
        position: { x: 560, y: 420 },
        data: {
          kind: 'thought',
          question: '失败待重试的问题',
          response: '',
          dshTurnState: 'error',
          dshTurnError: 'HTTP 502',
          dshSessionId: 'sess-failed-1',
        },
      },
      {
        id: 'cancelled-1',
        position: { x: 560, y: 680 },
        data: {
          kind: 'thought',
          question: '手动停止的问题',
          response: '部分输出',
          dshTurnState: 'cancelled',
          dshSessionId: 'sess-cancelled-1',
        },
      },
    ],
    edges: [
      {
        id: 'e-parent-completed',
        source: 'parent-1',
        target: 'completed-1',
        data: { contextPassMode: 'session-carry' },
      },
      {
        id: 'e-completed-child',
        source: 'completed-1',
        target: 'child-1',
        data: { contextPassMode: 'session-carry' },
      },
    ],
  });

  const completedBefore = useWorkbench.getState().nodes.find(n => n.id === 'completed-1')!;
  const failedBefore = useWorkbench.getState().nodes.find(n => n.id === 'failed-1')!;
  const cancelledBefore = useWorkbench.getState().nodes.find(n => n.id === 'cancelled-1')!;

  assert.equal(isCompletedThoughtNode(completedBefore), true);
  assert.equal(isCompletedThoughtNode(failedBefore), false);
  assert.equal(isCompletedThoughtNode(cancelledBefore), false);

  // Attempting in-place retry on a completed node must reject cleanly without mutating it.
  await assert.rejects(
    retryThoughtNodeRequest('completed-1'),
    /已完成|对照重跑/,
  );

  // Attempting reopenFailedDshDraft on a completed node must route to a new replay sibling,
  // leaving completed-1 and its downstream edge completely untouched.
  const redirectedId = reopenFailedDshDraft('completed-1', { openChannelOverride: true });
  assert.ok(redirectedId && redirectedId !== 'completed-1', 'completed node reopen must derive a sibling replay node');

  const stateAfterCompletedReopen = useWorkbench.getState();
  const completedAfter = stateAfterCompletedReopen.nodes.find(n => n.id === 'completed-1')!;
  assert.equal(completedAfter.data.question, '对比两种催化条件下的产率');
  assert.equal(completedAfter.data.response, '条件 A 产率 84%，条件 B 产率 71%。');
  assert.equal(completedAfter.data.dshTurnState, 'completed');
  assert.equal(completedAfter.data.dshSessionId, 'sess-completed-1');
  assert.equal(completedAfter.data.questionDraft, undefined);

  // Downstream edge from completed-1 to child-1 stays attached to completed-1!
  const downstreamEdge = stateAfterCompletedReopen.edges.find(e => e.id === 'e-completed-child');
  assert.ok(downstreamEdge);
  assert.equal(downstreamEdge.source, 'completed-1');
  assert.equal(downstreamEdge.target, 'child-1');

  const replaySibling = stateAfterCompletedReopen.nodes.find(n => n.id === redirectedId)!;
  assert.ok(replaySibling);
  assert.equal(replaySibling.data.replayOf, 'completed-1');
  assert.equal(replaySibling.data.dshOverridePrompt, true);

  // Incomplete error and cancelled nodes continue reopening in place cleanly.
  const reopenedFailedId = reopenFailedDshDraft('failed-1', { openChannelOverride: true });
  assert.equal(reopenedFailedId, 'failed-1');
  const failedAfter = useWorkbench.getState().nodes.find(n => n.id === 'failed-1')!;
  assert.equal(failedAfter.data.dshTurnState, 'draft');
  assert.equal(failedAfter.data.dshOverridePrompt, true);
  assert.equal(failedAfter.data.questionDraft?.branchDraftText, '失败待重试的问题');

  const reopenedCancelledId = reopenFailedDshDraft('cancelled-1', { openChannelOverride: false });
  assert.equal(reopenedCancelledId, 'cancelled-1');
  const cancelledAfter = useWorkbench.getState().nodes.find(n => n.id === 'cancelled-1')!;
  assert.equal(cancelledAfter.data.dshTurnState, 'draft');
  assert.equal(cancelledAfter.data.questionDraft?.branchDraftText, '手动停止的问题');
});

test('openComparativeReplayDraft inherits question, dual-track upstream sources, and channel overrides while excluding provenance edge from context compilation', () => {
  mountTestGraph({
    nodes: [
      {
        id: 'p-thought',
        position: { x: 80, y: 80 },
        data: {
          kind: 'thought',
          question: '父阶段背景问题',
          response: '父阶段详细推导',
          dshTurnState: 'completed',
          dshSessionId: 'sess-p-thought',
        },
      },
      {
        id: 'ref-file',
        position: { x: 80, y: 360 },
        data: {
          kind: 'file',
          question: '实验数据表.csv',
          attachmentNames: ['实验数据表.csv'],
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/exp.csv',
          workspacePathStatus: 'matched',
        },
      },
      {
        id: 'orig-completed',
        position: { x: 560, y: 80 },
        data: {
          kind: 'thought',
          question: '结合父结论与实验数据比较两组差异',
          response: '旧基线结论：差异不显著 (p=0.14)',
          dshTurnState: 'completed',
          dshSessionId: 'sess-orig-completed',
          dshPreset: 'research',
          dshModel: 'deepseek-reasoner',
          dshReasoningEffort: 'high',
          forceFork: true,
        },
      },
      {
        id: 'root-completed',
        position: { x: 80, y: 640 },
        data: {
          kind: 'thought',
          question: '独立根问题',
          response: '根问题旧回答',
          dshTurnState: 'completed',
        },
      },
    ],
    edges: [
      {
        id: 'e-carry',
        source: 'p-thought',
        target: 'orig-completed',
        data: { contextOrder: 0, contextPassMode: 'session-carry' },
      },
      {
        id: 'e-cite',
        source: 'ref-file',
        target: 'orig-completed',
        data: { contextOrder: 1, contextPassMode: 'output-citation', isCrossLink: true },
      },
    ],
  });

  const replayId = openComparativeReplayDraft('orig-completed');
  assert.ok(replayId.startsWith('replay-'));

  const state = useWorkbench.getState();
  const orig = state.nodes.find(n => n.id === 'orig-completed')!;
  const replay = state.nodes.find(n => n.id === replayId)!;

  // Original completed node stays immutable.
  assert.equal(orig.data.response, '旧基线结论：差异不显著 (p=0.14)');
  assert.equal(orig.data.dshTurnState, 'completed');

  // Replay sibling inherits question, channel overrides, and upstream dual-track wiring.
  assert.equal(replay.data.replayOf, 'orig-completed');
  assert.equal(replay.data.dshTurnState, 'draft');
  assert.equal(replay.data.question, '结合父结论与实验数据比较两组差异');
  assert.equal(replay.data.questionDraft?.branchDraftText, '结合父结论与实验数据比较两组差异');
  assert.equal(replay.data.questionDraft?.branchParentNodeId, 'p-thought');
  assert.equal(replay.data.questionDraft?.contextPassMode, 'session-carry');
  assert.deepEqual(replay.data.questionDraft?.sourceNodeIds, ['p-thought', 'ref-file']);
  assert.equal(replay.data.dshPreset, 'research');
  assert.equal(replay.data.dshModel, 'deepseek-reasoner');
  assert.equal(replay.data.dshReasoningEffort, 'high');
  assert.equal(replay.data.forceFork, true);

  // Incoming context edges to replay sibling preserve session-carry vs output-citation modes.
  const carryEdgeToReplay = state.edges.find(e => e.source === 'p-thought' && e.target === replayId && isContextEdge(e));
  const citeEdgeToReplay = state.edges.find(e => e.source === 'ref-file' && e.target === replayId && isContextEdge(e));
  assert.equal(carryEdgeToReplay?.data.contextPassMode, 'session-carry');
  assert.equal(citeEdgeToReplay?.data.contextPassMode, 'output-citation');

  // Provenance edge links orig-completed -> replayId and is strictly excluded from execution context!
  const provEdge = state.edges.find(e => e.source === 'orig-completed' && e.target === replayId);
  assert.ok(provEdge, 'provenance edge must link original -> replay sibling');
  assert.equal(provEdge.data.isEvidenceLineage, true);
  assert.equal(provEdge.data.edgeRole, 'provenance');
  assert.equal(provEdge.data.supersedesNodeId, 'orig-completed');
  assert.equal(isContextEdge(provEdge), false, 'provenance edge must never be an execution context edge');

  // Context compilation for replay sibling must NOT inject orig-completed's old answer!
  const compiled = compileExecutionContext({
    requestId: replayId,
    projectId: 'proj-ticket-113',
    nodes: state.nodes,
    edges: state.edges,
    intent: replay.data.questionDraft!.intent,
    sourceNodeIds: replay.data.questionDraft!.sourceNodeIds,
    question: replay.data.question,
    datasetVersion: null,
  });
  assert.equal(compiled.sources.some(s => s.nodeId === 'orig-completed'), false);
  assert.equal(compiled.text.includes('旧基线结论：差异不显著'), false);

  // supersedingNodeIds maps orig-completed -> replayId (even when edge direction is orig -> replay).
  const supersededMap = supersedingNodeIds(state.nodes, state.edges);
  assert.equal(supersededMap.get('orig-completed'), replayId);

  // Root comparative replay sits cleanly adjacent (below) the original root node for comparison.
  const rootReplayId = openComparativeReplayDraft('root-completed');
  const afterRoot = useWorkbench.getState();
  const rootOrig = afterRoot.nodes.find(n => n.id === 'root-completed')!;
  const rootReplay = afterRoot.nodes.find(n => n.id === rootReplayId)!;
  assert.equal(rootReplay.position.x, rootOrig.position.x);
  assert.ok(rootReplay.position.y > rootOrig.position.y);
  assert.equal(rootReplay.data.questionDraft?.intent, 'root');
  assert.deepEqual(rootReplay.data.questionDraft?.sourceNodeIds, []);
});

test('setNodeRejectedExploration toggles canvas-only negative result state with zero ledger or work-item writes', async t => {
  const fetchCalls: Array<{ url: string; method: string }> = [];
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    fetchCalls.push({ url, method });
    throw new Error(`Unexpected network call during Rejected Exploration toggle: ${method} ${url}`);
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = oldFetch;
  });

  let hostWriteCalls = 0;
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        phytoryWork: {
          mutate: () => {
            hostWriteCalls += 1;
            throw new Error('Forbidden work-item write');
          },
        },
      },
    },
  });
  t.after(() => {
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  mountTestGraph({
    nodes: [
      {
        id: 'dead-end-1',
        position: { x: 160, y: 120 },
        data: {
          kind: 'thought',
          question: '尝试直接用线性回归拟合非线性拐点',
          response: '残差呈系统性 U 型偏差，模型设定不成立。',
          dshTurnState: 'completed',
        },
      },
    ],
    edges: [],
  });

  const marked = setNodeRejectedExploration('dead-end-1', true, '残差呈系统性 U 型偏差');
  assert.ok(marked?.rejectedAt);
  assert.equal(marked?.reason, '残差呈系统性 U 型偏差');
  assert.equal(useWorkbench.getState().dirty, true);

  // Reason can be updated cleanly without losing rejectedAt.
  const updated = setNodeRejectedExploration('dead-end-1', true, '改用分段回归');
  assert.equal(updated?.rejectedAt, marked?.rejectedAt);
  assert.equal(updated?.reason, '改用分段回归');

  // Unmarking clears rejectedExploration cleanly.
  const cleared = setNodeRejectedExploration('dead-end-1', false);
  assert.equal(cleared, undefined);
  assert.equal(useWorkbench.getState().nodes[0].data.rejectedExploration, undefined);

  assert.deepEqual(fetchCalls, [], 'Rejected Exploration toggle must trigger zero HTTP / ledger calls');
  assert.equal(hostWriteCalls, 0, 'Rejected Exploration toggle must trigger zero .phytory/ host writes');
});

test('ThoughtNodeCard, CanvasDraftNodeCard, NodeContextMenu, and CanvasRightDrawer expose Comparative Replay & Rejected Exploration UI', async () => {
  const harness = await loadTsxHarness({
    resolveDir: LIB_DIR,
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from './model.ts';
      import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';
      import { OverviewCardShell } from '../canvas/nodes/OverviewCardShell.tsx';
      import { CanvasDraftNodeCard } from '../canvas/CanvasDraftNodeCard.tsx';
      import { NodeContextMenu } from '../canvas/NodeContextMenu.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import { openComparativeReplayDraft } from './canvas-draft-store.ts';

      export function runUiTests() {
        const graph = decodeGraph({
          nodes: [
            {
              id: 'ui-completed',
              position: { x: 100, y: 100 },
              data: {
                kind: 'thought',
                question: '已完成基线问题',
                response: '基线回答正文',
                dshTurnState: 'completed',
              },
            },
            {
              id: 'ui-rejected',
              position: { x: 100, y: 380 },
              data: {
                kind: 'thought',
                question: '已被否定路径',
                response: '存在混杂偏倚，放弃该假设方向',
                dshTurnState: 'completed',
                rejectedExploration: {
                  rejectedAt: '2026-12-02T09:00:00.000Z',
                  reason: '未控制批次变量',
                },
              },
            },
            {
              id: 'ui-cancelled',
              position: { x: 100, y: 660 },
              data: {
                kind: 'thought',
                question: '手动停止的问题',
                response: '',
                dshTurnState: 'cancelled',
              },
            },
          ],
          edges: [],
        })!;

        useWorkbench.setState({
          ready: true,
          source: 'project',
          projectId: 'proj-ui-113',
          readOnly: false,
          recordPresentation: false,
          switchingProject: false,
          nodes: graph.nodes,
          edges: graph.edges,
          viewport: { x: 0, y: 0, zoom: 1 },
        });

        const replayId = openComparativeReplayDraft('ui-completed');
        const replayNode = useWorkbench.getState().nodes.find(n => n.id === replayId)!;

        const wrap = (el: React.ReactElement) => renderToString(React.createElement(ReactFlowProvider, null, el));
        const completedNode = useWorkbench.getState().nodes.find(n => n.id === 'ui-completed')!;
        const rejectedNode = useWorkbench.getState().nodes.find(n => n.id === 'ui-rejected')!;
        const cancelledNode = useWorkbench.getState().nodes.find(n => n.id === 'ui-cancelled')!;

        const init = useWorkbench.getInitialState();
        const prevInitNodes = init.nodes;
        const prevInitEdges = init.edges;
        const prevInitMenu = init.menu;
        const prevInitReadOnly = init.readOnly;
        const prevInitViewport = init.viewport;
        let htmlCompletedCard = '';
        let htmlCancelledCard = '';
        let htmlRejectedWorkCard = '';
        let htmlReplayDraftCard = '';
        let htmlRejectedOverviewCard = '';
        let htmlMenuCompleted = '';
        let htmlMenuRejected = '';
        let htmlDrawerCompleted = '';
        let htmlDrawerRejected = '';
        try {
          init.nodes = useWorkbench.getState().nodes;
          init.edges = useWorkbench.getState().edges;
          init.readOnly = false;
          init.viewport = { x: 0, y: 0, zoom: 1 };

          htmlCompletedCard = wrap(React.createElement(ThoughtNodeCard, { id: completedNode.id, data: completedNode.data, selected: false }));
          htmlCancelledCard = wrap(React.createElement(ThoughtNodeCard, { id: cancelledNode.id, data: cancelledNode.data, selected: false }));
          htmlRejectedWorkCard = wrap(React.createElement(ThoughtNodeCard, { id: rejectedNode.id, data: rejectedNode.data, selected: false }));
          htmlReplayDraftCard = wrap(React.createElement(CanvasDraftNodeCard, { id: replayNode.id, data: replayNode.data, selected: false }));

          htmlRejectedOverviewCard = wrap(
            React.createElement(
              'div',
              { className: 'wb-node wb-node--thought wb-node--overview is-rejected-exploration', 'data-node-tier': 'overview', 'data-node-rejected': 'true' },
              React.createElement(OverviewCardShell, {
                icon: 'thought',
                tone: 'thought',
                title: rejectedNode.data.question,
                summary: rejectedNode.data.response,
                status: 'done',
                trailing: React.createElement('span', { className: 'wb-pill wb-pill--rejected', 'data-rejected-exploration-badge': '' }, '已排除'),
              }),
            ),
          );

          init.viewport = { x: 0, y: 0, zoom: 1 };
          init.menu = { kind: 'node', x: 100, y: 100, nodeId: 'ui-completed' };
          htmlMenuCompleted = wrap(React.createElement(NodeContextMenu, { onOpenDrawer: () => {} }));

          init.menu = { kind: 'node', x: 100, y: 100, nodeId: 'ui-rejected' };
          htmlMenuRejected = wrap(React.createElement(NodeContextMenu, { onOpenDrawer: () => {} }));

          htmlDrawerCompleted = wrap(React.createElement(CanvasRightDrawer, { node: completedNode, onClose: () => {} }));
          htmlDrawerRejected = wrap(React.createElement(CanvasRightDrawer, { node: rejectedNode, onClose: () => {} }));
        } finally {
          init.nodes = prevInitNodes;
          init.edges = prevInitEdges;
          init.menu = prevInitMenu;
          init.readOnly = prevInitReadOnly;
          init.viewport = prevInitViewport;
        }

        return {
          htmlCompletedCard,
          htmlCancelledCard,
          htmlRejectedWorkCard,
          htmlRejectedOverviewCard,
          htmlReplayDraftCard,
          htmlMenuCompleted,
          htmlMenuRejected,
          htmlDrawerCompleted,
          htmlDrawerRejected,
        };
      }
    `,
  });

  try {
    const out = (harness.exports.runUiTests as () => Record<string, string>)();

    assert.equal(out.htmlCompletedCard.includes('data-comparative-replay-btn="ui-completed"'), true);
    assert.equal(out.htmlCompletedCard.includes('对照重跑'), true);
    assert.equal(out.htmlCancelledCard.includes('data-dsh-edit-retry-btn'), true);

    assert.equal(out.htmlRejectedWorkCard.includes('data-node-tier="work"'), true);
    assert.equal(out.htmlRejectedWorkCard.includes('is-rejected-exploration'), true);
    assert.equal(out.htmlRejectedWorkCard.includes('data-node-rejected="true"'), true);
    assert.equal(out.htmlRejectedWorkCard.includes('data-rejected-exploration-reason'), true);
    assert.equal(out.htmlRejectedWorkCard.includes('data-rejected-exploration-badge'), false, 'expanded work tier must not duplicate rejected pill above inline reason banner');
    assert.equal(out.htmlRejectedWorkCard.includes('已排除'), true);
    assert.equal(out.htmlRejectedWorkCard.includes('探索否定'), false);
    assert.equal(out.htmlRejectedWorkCard.includes('未控制批次变量'), true);

    assert.equal(out.htmlRejectedOverviewCard.includes('data-node-tier="overview"'), true);
    assert.equal(out.htmlRejectedOverviewCard.includes('is-rejected-exploration'), true);
    assert.equal(out.htmlRejectedOverviewCard.includes('data-node-rejected="true"'), true);
    assert.equal(out.htmlRejectedOverviewCard.includes('data-rejected-exploration-badge'), true);

    assert.equal(out.htmlReplayDraftCard.includes('data-replay-of="ui-completed"'), true);
    assert.equal(out.htmlReplayDraftCard.includes('data-comparative-replay-badge="ui-completed"'), true);
    assert.equal(out.htmlReplayDraftCard.includes('对照重跑'), true);

    assert.equal(out.htmlMenuCompleted.includes('data-workbench-menu-comparative-replay'), true);
    assert.equal(out.htmlMenuCompleted.includes('对照重跑'), true);
    assert.equal(out.htmlMenuCompleted.includes('data-workbench-menu-promote'), true);
    assert.equal(out.htmlMenuCompleted.includes('转为工作项…'), true);
    assert.equal(out.htmlMenuCompleted.includes('显式升格'), false);
    assert.equal(out.htmlMenuCompleted.includes('data-workbench-menu-reject-exploration'), true);
    assert.equal(out.htmlMenuCompleted.includes('排除此分支'), true);
    assert.equal(out.htmlMenuCompleted.includes('标记为探索否定'), false);

    assert.equal(out.htmlMenuRejected.includes('恢复此分支'), true);
    assert.equal(out.htmlMenuRejected.includes('取消探索否定'), false);

    assert.equal(out.htmlDrawerCompleted.includes('data-drawer-comparative-replay'), false);
    assert.equal(out.htmlDrawerCompleted.includes('data-drawer-reject-toggle'), false);
    assert.equal(out.htmlDrawerCompleted.includes('data-drawer-wait-what'), false);
    assert.equal(out.htmlDrawerCompleted.includes('data-drawer-handoff'), false);
    assert.equal(out.htmlDrawerCompleted.includes('data-session-to-spec-open'), false);
    assert.equal(out.htmlDrawerCompleted.includes('排除此分支'), false);
    assert.equal(out.htmlDrawerCompleted.includes('标记为探索否定'), false);
    assert.equal(out.htmlDrawerCompleted.includes('转为工作项'), false);

    assert.equal(out.htmlDrawerRejected.includes('data-drawer-rejected-section'), true);
    assert.equal(out.htmlDrawerRejected.includes('data-drawer-markdown-response'), true);
    assert.ok(
      out.htmlDrawerRejected.indexOf('data-drawer-rejected-section')
        < out.htmlDrawerRejected.indexOf('data-drawer-markdown-response'),
      'RejectedExplorationDrawerSection must appear at the top of the Thought Node detail drawer BEFORE the answer body',
    );
    assert.equal(out.htmlDrawerRejected.includes('已排除分支'), true);
    assert.equal(out.htmlDrawerRejected.includes('data-drawer-rejected-reason-input'), true);
    assert.equal(out.htmlDrawerRejected.includes('data-drawer-rejected-reason-save'), true);
    assert.equal(out.htmlDrawerRejected.includes('data-drawer-reject-toggle'), true);
    assert.equal(out.htmlDrawerRejected.includes('恢复此分支'), true);
    assert.equal(out.htmlDrawerRejected.includes('取消探索否定'), false);

    // F11: rejected-exploration CSS must keep badges/buttons at full opacity (no whole-card opacity dimming)
    const css = readFileSync(resolve(LIB_DIR, '../styles/workbench.css'), 'utf8');
    const rejectedCardRule = css.match(/\.wb-node\.is-rejected-exploration\s*\{[^}]*\}/);
    assert.ok(rejectedCardRule, '.wb-node.is-rejected-exploration rule must exist');
    assert.match(rejectedCardRule[0], /border-style:\s*dashed/);
    assert.doesNotMatch(rejectedCardRule[0], /\bopacity\s*:/, 'whole-card rejected rule must not apply opacity dimming to badges and buttons');

    const rejectedOverviewRule = css.match(/\.wb-node--overview\.is-rejected-exploration\s+\.wb-overview-card\s*\{[^}]*\}/);
    assert.ok(rejectedOverviewRule, '.wb-node--overview.is-rejected-exploration .wb-overview-card rule must exist');
    assert.match(rejectedOverviewRule[0], /border-style:\s*dashed/);
    assert.doesNotMatch(rejectedOverviewRule[0], /\bopacity\s*:/, 'overview rejected card must not apply whole-card opacity dimming');

    assert.match(css, /\.wb-node\.is-rejected-exploration\s+\.wb-question/, 'rejected exploration should dim question prose via semantic color token');
    assert.match(css, /\.wb-node\.is-rejected-exploration\s+\.wb-response/, 'rejected exploration should dim response prose via semantic color token');
  } finally {
    await harness.dispose();
  }
});

test('archived thought nodes enforce read-only gating across store, NodeContextMenu, and CanvasRightDrawer rejected-exploration controls', async () => {
  const graph = decodeGraph({
    nodes: [
      {
        id: 'arch-plain',
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question: '已归档普通节点',
          response: '已完成回答',
          dshTurnState: 'completed',
          archived: true,
        },
      },
      {
        id: 'arch-rejected',
        position: { x: 400, y: 0 },
        data: {
          kind: 'thought',
          question: '已归档排雷节点',
          response: '已被否定结论',
          dshTurnState: 'completed',
          archived: true,
          rejectedExploration: {
            rejectedAt: '2026-12-01T10:00:00.000Z',
            reason: '归档排雷原因',
          },
        },
      },
    ],
    edges: [],
  })!;

  useWorkbench.setState({
    ready: true,
    projectId: 'proj-arch-ro',
    source: 'project',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    dirty: false,
    revision: 5,
  });

  // 1) Store guard: archived nodes cannot be marked, edited, or unmarked
  const plainRes = setNodeRejectedExploration('arch-plain', true, '试图写入归档节点');
  assert.equal(plainRes, undefined);
  assert.equal(useWorkbench.getState().revision, 5);
  assert.equal(useWorkbench.getState().dirty, false);

  const editRes = setNodeRejectedExploration('arch-rejected', true, '试图篡改归档原因');
  assert.equal(editRes?.reason, '归档排雷原因');
  assert.equal(useWorkbench.getState().revision, 5);

  const clearRes = setNodeRejectedExploration('arch-rejected', false);
  assert.equal(clearRes?.reason, '归档排雷原因');
  assert.equal(useWorkbench.getState().revision, 5);

  // 2) UI SSR: NodeContextMenu & CanvasRightDrawer enforce read-only state for archived nodes
  const harness = await loadTsxHarness({
    resolveDir: LIB_DIR,
    sourcefile: 'archived-rejected-ro-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from './model.ts';
      import { NodeContextMenu } from '../canvas/NodeContextMenu.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';

      export function runArchivedUiChecks() {
        const graph = decodeGraph({
          nodes: [
            {
              id: 'arch-plain',
              position: { x: 0, y: 0 },
              data: { kind: 'thought', question: '已归档普通节点', response: '回答', dshTurnState: 'completed', archived: true },
            },
            {
              id: 'arch-rejected',
              position: { x: 300, y: 0 },
              data: {
                kind: 'thought',
                question: '已归档排雷节点',
                response: '回答',
                dshTurnState: 'completed',
                archived: true,
                rejectedExploration: { rejectedAt: '2026-12-01T10:00:00.000Z', reason: '归档排雷原因' },
              },
            },
          ],
          edges: [],
        })!;
        const init = useWorkbench.getInitialState();
        const prevNodes = init.nodes;
        const prevEdges = init.edges;
        const prevMenu = init.menu;
        const prevReadOnly = init.readOnly;
        try {
          init.nodes = graph.nodes;
          init.edges = graph.edges;
          init.readOnly = false;
          useWorkbench.setState({ nodes: graph.nodes, edges: graph.edges, readOnly: false });

          init.menu = { kind: 'node', x: 80, y: 80, nodeId: 'arch-plain' };
          const htmlMenuArchivedPlain = renderToStaticMarkup(
            React.createElement(ReactFlowProvider, null, React.createElement(NodeContextMenu, { onOpenDrawer: () => {} })),
          );

          init.menu = { kind: 'node', x: 80, y: 80, nodeId: 'arch-rejected' };
          const htmlMenuArchivedRejected = renderToStaticMarkup(
            React.createElement(ReactFlowProvider, null, React.createElement(NodeContextMenu, { onOpenDrawer: () => {} })),
          );

          const archivedRejectedNode = graph.nodes.find(n => n.id === 'arch-rejected')!;
          const htmlDrawerArchivedRejected = renderToStaticMarkup(
            React.createElement(ReactFlowProvider, null, React.createElement(CanvasRightDrawer, { node: archivedRejectedNode, onClose: () => {} })),
          );

          return { htmlMenuArchivedPlain, htmlMenuArchivedRejected, htmlDrawerArchivedRejected };
        } finally {
          init.nodes = prevNodes;
          init.edges = prevEdges;
          init.menu = prevMenu;
          init.readOnly = prevReadOnly;
        }
      }
    `,
  });

  try {
    const out = (harness.exports.runArchivedUiChecks as () => Record<string, string>)();
    assert.equal(out.htmlMenuArchivedPlain.includes('data-workbench-menu-reject-exploration'), false);
    assert.equal(out.htmlMenuArchivedRejected.includes('data-workbench-menu-reject-exploration'), false);
    assert.equal(out.htmlDrawerArchivedRejected.includes('data-drawer-rejected-section'), true);
    assert.equal(out.htmlDrawerArchivedRejected.includes('归档排雷原因'), true);
    assert.equal(out.htmlDrawerArchivedRejected.includes('data-drawer-rejected-reason-input'), false);
    assert.equal(out.htmlDrawerArchivedRejected.includes('data-drawer-rejected-reason-save'), false);
    assert.equal(out.htmlDrawerArchivedRejected.includes('data-drawer-reject-toggle'), false);
  } finally {
    await harness.dispose();
  }
});

test('context-menu branch exclusion emits one-click undo toast that clears rejectedExploration and propagated Premise Drift, and emits zero toasts when blocked', async () => {
  const { computePremiseDriftMap } = await import('./premise-drift.ts');
  const { toggleNodeRejectedExplorationWithUndo } = await import('../canvas/NodeContextMenu.tsx');
  const { FeedbackLayer } = await import('../FeedbackLayer.tsx');
  const { renderTsxToStaticMarkup } = await import('./test-tsx-ssr.ts');
  const React = await import('react');

  mountTestGraph({
    nodes: [
      {
        id: 'undo-root',
        position: { x: 0, y: 0 },
        data: { kind: 'thought', question: '待排除上游节点', response: '上游回答', dshTurnState: 'completed' },
      },
      {
        id: 'undo-child',
        position: { x: 420, y: 0 },
        data: { kind: 'thought', question: '直接下游节点', response: '下游回答', dshTurnState: 'completed' },
      },
      {
        id: 'undo-grandchild',
        position: { x: 840, y: 0 },
        data: { kind: 'thought', question: '二级下游节点', response: '二级回答', dshTurnState: 'completed' },
      },
      {
        id: 'undo-archived',
        position: { x: 0, y: 320 },
        data: { kind: 'thought', question: '已归档节点', response: '归档回答', dshTurnState: 'completed', archived: true },
      },
    ],
    edges: [
      { id: 'e-rc', source: 'undo-root', target: 'undo-child', data: { edgeRole: 'context', contextPassMode: 'output-citation' } },
      { id: 'e-cg', source: 'undo-child', target: 'undo-grandchild', data: { edgeRole: 'context', contextPassMode: 'output-citation' } },
    ],
  });
  useWorkbench.setState({ locale: 'zh', toasts: [], tutorialActive: false });

  // 1) Exclude from context menu -> marks rejected, propagates Premise Drift, emits undoable toast
  const resExclude = toggleNodeRejectedExplorationWithUndo('undo-root', 'zh');
  assert.deepEqual(resExclude, { changed: true, rejected: true });
  const afterExclude = useWorkbench.getState();
  assert.ok(afterExclude.nodes.find((n) => n.id === 'undo-root')?.data.rejectedExploration);

  const driftAfterExclude = computePremiseDriftMap(afterExclude.nodes, afterExclude.edges);
  assert.equal(driftAfterExclude.get('undo-child')?.drifted, true);
  assert.equal(driftAfterExclude.get('undo-child')?.sources[0]?.reasonCode, 'upstream-rejected');
  assert.equal(driftAfterExclude.get('undo-child')?.sources[0]?.hopDistance, 1);
  assert.equal(driftAfterExclude.get('undo-grandchild')?.drifted, true);
  assert.equal(driftAfterExclude.get('undo-grandchild')?.sources[0]?.reasonCode, 'upstream-rejected');
  assert.equal(driftAfterExclude.get('undo-grandchild')?.sources[0]?.hopDistance, 2);

  assert.equal(afterExclude.toasts.length, 1);
  const undoToast = afterExclude.toasts[0]!;
  assert.equal(undoToast.kind, 'info');
  assert.equal(undoToast.undoable, true);
  assert.equal(undoToast.text, '已排除此分支');
  assert.equal(undoToast.actionLabel, '撤销');

  // Verify FeedbackLayer renders the undo action button
  const prevInitToasts = useWorkbench.getInitialState().toasts;
  useWorkbench.getInitialState().toasts = afterExclude.toasts;
  try {
    const toastHtml = await renderTsxToStaticMarkup(React.createElement(FeedbackLayer));
    assert.equal(toastHtml.includes('data-toast-undo=""'), true);
    assert.equal(toastHtml.includes('已排除此分支'), true);
    assert.equal(toastHtml.includes('撤销'), true);
  } finally {
    useWorkbench.getInitialState().toasts = prevInitToasts;
  }

  // 2) Even if another node changes before Undo, clicking Undo clears rejectedExploration & downstream Premise Drift without reverting unrelated edits
  useWorkbench.getState().setNodeDisplayTitle('undo-child', '下游自定义标题', { record: true });
  useWorkbench.getState().triggerToastUndo(undoToast.id);
  const afterUndo = useWorkbench.getState();
  assert.equal(afterUndo.toasts.length, 0);
  assert.equal(afterUndo.nodes.find((n) => n.id === 'undo-root')?.data.rejectedExploration, undefined);
  assert.equal(afterUndo.nodes.find((n) => n.id === 'undo-child')?.data.displayTitle, '下游自定义标题');
  const driftAfterUndo = computePremiseDriftMap(afterUndo.nodes, afterUndo.edges);
  assert.equal(driftAfterUndo.get('undo-child')?.drifted, false);
  assert.deepEqual(driftAfterUndo.get('undo-child')?.sources, []);
  assert.equal(driftAfterUndo.get('undo-grandchild')?.drifted, false);
  assert.deepEqual(driftAfterUndo.get('undo-grandchild')?.sources, []);

  // 3) Bilingual EN parity: exclude emits EN undoable toast; restore emits EN info toast
  useWorkbench.setState({ locale: 'en', toasts: [] });
  const enExclude = toggleNodeRejectedExplorationWithUndo('undo-root', 'en');
  assert.deepEqual(enExclude, { changed: true, rejected: true });
  assert.equal(useWorkbench.getState().toasts[0]?.text, 'Excluded branch');
  assert.equal(useWorkbench.getState().toasts[0]?.actionLabel, 'Undo');
  assert.equal(useWorkbench.getState().toasts[0]?.undoable, true);

  const enRestore = toggleNodeRejectedExplorationWithUndo('undo-root', 'en');
  assert.deepEqual(enRestore, { changed: true, rejected: false });
  assert.equal(useWorkbench.getState().toasts[0]?.text, 'Restored branch');
  assert.equal(useWorkbench.getState().toasts[0]?.undoable, false);

  // 4) Guarded read-only / archived / recordPresentation / tutorialActive states emit ZERO toasts
  for (const [label, nodeId, patch] of [
    ['archived', 'undo-archived', { readOnly: false, recordPresentation: false, tutorialActive: false }],
    ['readOnly', 'undo-root', { readOnly: true, recordPresentation: false, tutorialActive: false }],
    ['recordPresentation', 'undo-root', { readOnly: false, recordPresentation: true, tutorialActive: false }],
    ['tutorialActive', 'undo-root', { readOnly: false, recordPresentation: false, tutorialActive: true }],
  ] as const) {
    useWorkbench.setState({ ...patch, toasts: [] });
    const blocked = toggleNodeRejectedExplorationWithUndo(nodeId, 'zh');
    assert.deepEqual(blocked, { changed: false, rejected: false }, `expected no change under ${label}`);
    assert.equal(useWorkbench.getState().toasts.length, 0, `expected zero toasts under ${label}`);
  }
  useWorkbench.setState({ readOnly: false, recordPresentation: false, tutorialActive: false, toasts: [], locale: 'zh' });
});

test('RejectedExplorationDrawerSection auto-saves exclusion reason on blur, Enter, node switch, and drawer close; skips flush on restore; enforces read-only/archived/presentation/tutorial gates', async () => {
  const {
    CanvasRightDrawer,
    createRejectedReasonAutoSaveSession,
    getRejectedExplorationSectionKey,
  } = await import('../canvas/CanvasRightDrawer.tsx');
  const { renderTsxToStaticMarkup } = await import('./test-tsx-ssr.ts');
  const { ReactFlowProvider } = await import('@xyflow/react');
  const React = await import('react');

  mountTestGraph({
    nodes: [
      {
        id: 'rej-a',
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question: '分支 A',
          response: '回答 A',
          dshTurnState: 'completed',
          rejectedExploration: { rejectedAt: '2026-12-10T08:00:00.000Z', reason: '初始说明 A' },
        },
      },
      {
        id: 'rej-b',
        position: { x: 400, y: 0 },
        data: {
          kind: 'thought',
          question: '分支 B',
          response: '回答 B',
          dshTurnState: 'completed',
          rejectedExploration: { rejectedAt: '2026-12-10T09:00:00.000Z', reason: '初始说明 B' },
        },
      },
      {
        id: 'rej-archived',
        position: { x: 800, y: 0 },
        data: {
          kind: 'thought',
          question: '归档排除节点',
          response: '归档回答',
          dshTurnState: 'completed',
          archived: true,
          rejectedExploration: { rejectedAt: '2026-12-10T10:00:00.000Z', reason: '归档原说明' },
        },
      },
    ],
    edges: [],
  });
  useWorkbench.setState({ locale: 'zh', tutorialActive: false, toasts: [] });

  // 1) Mount key depends only on nodeId + rejectedAt (saving reason does NOT remount; switching node DOES)
  const keyBeforeSave = getRejectedExplorationSectionKey('rej-a', {
    rejectedAt: '2026-12-10T08:00:00.000Z',
    reason: '初始说明 A',
  });
  const keyAfterSave = getRejectedExplorationSectionKey('rej-a', {
    rejectedAt: '2026-12-10T08:00:00.000Z',
    reason: '失焦自动保存的新说明',
  });
  const keyOtherNode = getRejectedExplorationSectionKey('rej-b', {
    rejectedAt: '2026-12-10T09:00:00.000Z',
    reason: '初始说明 B',
  });
  assert.equal(keyBeforeSave, keyAfterSave, 'updating reason must not remount drawer section');
  assert.notEqual(keyBeforeSave, keyOtherNode, 'switching selected node must remount drawer section');

  // 2) Auto-save on blur without clicking Save, plus no-op when trimmed text unchanged
  const sessionA = createRejectedReasonAutoSaveSession({
    nodeId: 'rej-a',
    initialReason: '初始说明 A',
    readOnly: false,
  });
  sessionA.setDraft('  失焦自动保存的新说明  ');
  assert.equal(sessionA.handleBlur(), true);
  assert.equal(
    useWorkbench.getState().nodes.find((n) => n.id === 'rej-a')?.data.rejectedExploration?.reason,
    '失焦自动保存的新说明',
  );
  const revAfterBlur = useWorkbench.getState().revision;
  assert.equal(sessionA.handleBlur(), false, 'unchanged blur must not bump revision');
  assert.equal(useWorkbench.getState().revision, revAfterBlur);

  // 3) Auto-save on Enter (respecting IME composition guard)
  sessionA.setDraft('中文输入法候选确认中');
  let preventedIme = false;
  assert.equal(
    sessionA.handleKeyDown({ key: 'Enter', isComposing: true, preventDefault: () => { preventedIme = true; } }),
    false,
    'IME composing Enter must not commit prematurely',
  );
  assert.equal(preventedIme, false);
  assert.equal(
    useWorkbench.getState().nodes.find((n) => n.id === 'rej-a')?.data.rejectedExploration?.reason,
    '失焦自动保存的新说明',
  );
  assert.equal(
    sessionA.handleKeyDown({ key: 'Enter', keyCode: 229 }),
    false,
    'Safari keyCode 229 IME Enter must not commit prematurely',
  );
  let preventedReal = false;
  sessionA.setDraft('回车自动保存说明');
  assert.equal(
    sessionA.handleKeyDown({ key: 'Enter', preventDefault: () => { preventedReal = true; } }),
    true,
  );
  assert.equal(preventedReal, true);
  assert.equal(
    useWorkbench.getState().nodes.find((n) => n.id === 'rej-a')?.data.rejectedExploration?.reason,
    '回车自动保存说明',
  );

  // 4) Auto-save on node switch & drawer close (unmount cleanup without clicking Save or blurring)
  sessionA.setDraft('切换节点前未点保存的草稿');
  assert.equal(sessionA.unmount(), true);
  assert.equal(
    useWorkbench.getState().nodes.find((n) => n.id === 'rej-a')?.data.rejectedExploration?.reason,
    '切换节点前未点保存的草稿',
  );

  // Reopen drawer on rej-a, clear draft, close drawer -> clears stored reason cleanly
  const sessionAReopen = createRejectedReasonAutoSaveSession({
    nodeId: 'rej-a',
    initialReason: '切换节点前未点保存的草稿',
    readOnly: false,
  });
  sessionAReopen.setDraft('   ');
  assert.equal(sessionAReopen.unmount(), true);
  assert.equal(
    useWorkbench.getState().nodes.find((n) => n.id === 'rej-a')?.data.rejectedExploration?.reason,
    undefined,
  );

  // External reason sync (e.g. undo/redo while open) updates draft
  const sessionB = createRejectedReasonAutoSaveSession({
    nodeId: 'rej-b',
    initialReason: '初始说明 B',
    readOnly: false,
  });
  assert.equal(sessionB.syncExternalReason('外部同步说明 B'), '外部同步说明 B');
  assert.equal(sessionB.getDraft(), '外部同步说明 B');

  // 5) Clicking Restore Branch skips blur-to-restore AND skips unmount flush so node is NEVER re-marked excluded
  sessionB.setDraft('半截未保存输入');
  assert.equal(sessionB.handleBlur({ movingToRestoreButton: true }), false);
  assert.equal(sessionB.restoreBranch(), true);
  assert.equal(useWorkbench.getState().nodes.find((n) => n.id === 'rej-b')?.data.rejectedExploration, undefined);
  assert.equal(sessionB.unmount(), false, 'unmount after Restore must NOT re-mark node excluded');
  assert.equal(useWorkbench.getState().nodes.find((n) => n.id === 'rej-b')?.data.rejectedExploration, undefined);

  // External restore while drawer is open (e.g. Undo toast) -> unmount also does NOT re-mark excluded
  setNodeRejectedExploration('rej-b', true, '再次排除');
  const sessionB2 = createRejectedReasonAutoSaveSession({
    nodeId: 'rej-b',
    initialReason: '再次排除',
    readOnly: false,
  });
  sessionB2.setDraft('未保存文字');
  setNodeRejectedExploration('rej-b', false);
  assert.equal(sessionB2.unmount(), false);
  assert.equal(useWorkbench.getState().nodes.find((n) => n.id === 'rej-b')?.data.rejectedExploration, undefined);

  // 6) Strict zero write-back under readOnly, archived, recordPresentation, and tutorialActive
  setNodeRejectedExploration('rej-a', true, '门禁基线说明');
  for (const [label, nodeId, propReadOnly, storePatch] of [
    ['readOnly-prop', 'rej-a', true, { readOnly: false, recordPresentation: false, tutorialActive: false }],
    ['readOnly-store', 'rej-a', false, { readOnly: true, recordPresentation: false, tutorialActive: false }],
    ['recordPresentation', 'rej-a', false, { readOnly: false, recordPresentation: true, tutorialActive: false }],
    ['tutorialActive', 'rej-a', false, { readOnly: false, recordPresentation: false, tutorialActive: true }],
    ['archived-node', 'rej-archived', false, { readOnly: false, recordPresentation: false, tutorialActive: false }],
  ] as const) {
    useWorkbench.setState({ ...storePatch, dirty: false });
    const revBefore = useWorkbench.getState().revision;
    const expectedReason = useWorkbench.getState().nodes.find((n) => n.id === nodeId)?.data.rejectedExploration?.reason;
    const lockedSession = createRejectedReasonAutoSaveSession({
      nodeId,
      initialReason: expectedReason,
      readOnly: propReadOnly,
    });
    lockedSession.setDraft(`不得写回-${label}`);
    assert.equal(lockedSession.handleBlur(), false, `blur must not write back under ${label}`);
    assert.equal(lockedSession.handleKeyDown({ key: 'Enter' }), false, `Enter must not write back under ${label}`);
    assert.equal(lockedSession.unmount(), false, `unmount must not write back under ${label}`);
    assert.equal(useWorkbench.getState().revision, revBefore, `revision must stay unchanged under ${label}`);
    assert.equal(useWorkbench.getState().dirty, false, `dirty must stay false under ${label}`);
    assert.equal(
      useWorkbench.getState().nodes.find((n) => n.id === nodeId)?.data.rejectedExploration?.reason,
      expectedReason,
      `stored reason must stay unchanged under ${label}`,
    );
  }

  // 7) Bilingual zh/en SSR rendering of drawer auto-save hint (and zero Chinese leak in EN)
  useWorkbench.setState({ readOnly: false, recordPresentation: false, tutorialActive: false });
  const nodeA = useWorkbench.getState().nodes.find((n) => n.id === 'rej-a')!;
  const init = useWorkbench.getInitialState();
  const prevInitLocale = init.locale;
  const prevInitNodes = init.nodes;
  const prevInitReadOnly = init.readOnly;
  try {
    init.nodes = useWorkbench.getState().nodes;
    init.readOnly = false;
    init.locale = 'zh';
    useWorkbench.setState({ locale: 'zh' });
    const zhDrawerHtml = await renderTsxToStaticMarkup(
      React.createElement(ReactFlowProvider, null, React.createElement(CanvasRightDrawer, { node: nodeA, onClose: () => {} })),
    );
    assert.equal(zhDrawerHtml.includes('data-drawer-rejected-reason-autosave=""'), true);
    assert.equal(zhDrawerHtml.includes('失焦或切换节点时自动保存'), true);

    init.locale = 'en';
    useWorkbench.setState({ locale: 'en' });
    const enDrawerHtml = await renderTsxToStaticMarkup(
      React.createElement(ReactFlowProvider, null, React.createElement(CanvasRightDrawer, { node: nodeA, onClose: () => {} })),
    );
    assert.equal(enDrawerHtml.includes('data-drawer-rejected-reason-autosave=""'), true);
    assert.equal(enDrawerHtml.includes('Auto-saves on blur or switch'), true);
    assert.equal(enDrawerHtml.includes('失焦或切换节点时自动保存'), false);
  } finally {
    init.locale = prevInitLocale;
    init.nodes = prevInitNodes;
    init.readOnly = prevInitReadOnly;
    useWorkbench.setState({ locale: 'zh', readOnly: false, recordPresentation: false, tutorialActive: false, toasts: [] });
  }
});

test('store updateNodeRejectedExplorationReason & setNodeRejectedExploration return accurate boolean change flags and honor write guards', () => {
  mountTestGraph({
    nodes: [
      {
        id: 'seam-plain',
        position: { x: 0, y: 0 },
        data: { kind: 'thought', question: '普通分支', response: '回答', dshTurnState: 'completed' },
      },
      {
        id: 'seam-archived',
        position: { x: 400, y: 0 },
        data: {
          kind: 'thought',
          question: '归档分支',
          response: '回答',
          dshTurnState: 'completed',
          archived: true,
          rejectedExploration: { rejectedAt: '2026-12-10T08:00:00.000Z', reason: '归档原说明' },
        },
      },
    ],
    edges: [],
  });

  const store = useWorkbench.getState();

  // updateNodeRejectedExplorationReason on a non-rejected node MUST return false and NOT mark it rejected
  assert.equal(store.updateNodeRejectedExplorationReason('seam-plain', '不应误标'), false);
  assert.equal(useWorkbench.getState().nodes.find((n) => n.id === 'seam-plain')?.data.rejectedExploration, undefined);

  // setNodeRejectedExploration returns true on actual change, false on no-op
  assert.equal(store.setNodeRejectedExploration('seam-plain', true, '初版原因'), true);
  assert.equal(store.setNodeRejectedExploration('seam-plain', true, '  初版原因  '), false);

  // updateNodeRejectedExplorationReason updates trimmed reason and returns true only when changed
  assert.equal(store.updateNodeRejectedExplorationReason('seam-plain', '  修订原因  '), true);
  assert.equal(useWorkbench.getState().nodes.find((n) => n.id === 'seam-plain')?.data.rejectedExploration?.reason, '修订原因');
  assert.equal(store.updateNodeRejectedExplorationReason('seam-plain', '修订原因'), false);

  // Blocked states return false without mutating
  assert.equal(store.updateNodeRejectedExplorationReason('seam-archived', '不得修改归档'), false);
  useWorkbench.setState({ readOnly: true });
  assert.equal(store.updateNodeRejectedExplorationReason('seam-plain', '只读不得修改'), false);
  assert.equal(store.setNodeRejectedExploration('seam-plain', false), false);
  useWorkbench.setState({ readOnly: false });

  // Clearing returns true once, false on repeat
  assert.equal(store.setNodeRejectedExploration('seam-plain', false), true);
  assert.equal(store.setNodeRejectedExploration('seam-plain', false), false);
});

test('toggleNodeRejectedExplorationWithUndo scopes undo toast to captured projectId and bindingEpoch', async () => {
  const { toggleNodeRejectedExplorationWithUndo } = await import('../canvas/NodeContextMenu.tsx');

  mountTestGraph({
    nodes: [
      {
        id: 'shared-node-id',
        position: { x: 0, y: 0 },
        data: { kind: 'thought', question: '项目 A 节点', response: '回答 A', dshTurnState: 'completed' },
      },
    ],
    edges: [],
  });
  useWorkbench.setState({
    projectId: 'proj-alpha',
    bindingEpoch: 10,
    locale: 'zh',
    toasts: [],
    tutorialActive: false,
    readOnly: false,
    recordPresentation: false,
  });

  // 1) Switching projectId invalidates stale undo toast so it never mutates the new project's node
  const excludeA = toggleNodeRejectedExplorationWithUndo('shared-node-id', 'zh');
  assert.deepEqual(excludeA, { changed: true, rejected: true });
  const toastA = useWorkbench.getState().toasts[0]!;
  assert.equal(toastA.undoable, true);

  // Simulate switching to proj-beta that happens to contain a rejected node with the same id
  useWorkbench.setState({
    projectId: 'proj-beta',
    bindingEpoch: 10,
    nodes: useWorkbench.getState().nodes.map((n) => ({
      ...n,
      data: {
        ...n.data,
        rejectedExploration: { rejectedAt: '2026-12-12T10:00:00.000Z', reason: '项目 B 真实排雷记录' },
      },
    })),
  });
  useWorkbench.getState().triggerToastUndo(toastA.id);
  assert.equal(
    useWorkbench.getState().nodes.find((n) => n.id === 'shared-node-id')?.data.rejectedExploration?.reason,
    '项目 B 真实排雷记录',
    'stale undo toast from proj-alpha must NOT unmark a node after switching to proj-beta',
  );

  // 2) Incrementing bindingEpoch also invalidates stale undo toast on the same projectId
  useWorkbench.setState({
    projectId: 'proj-alpha',
    bindingEpoch: 20,
    toasts: [],
    nodes: useWorkbench.getState().nodes.map((n) => {
      const nextData = { ...n.data };
      delete nextData.rejectedExploration;
      return { ...n, data: nextData };
    }),
  });
  const excludeEpoch20 = toggleNodeRejectedExplorationWithUndo('shared-node-id', 'zh');
  assert.deepEqual(excludeEpoch20, { changed: true, rejected: true });
  const toastEpoch20 = useWorkbench.getState().toasts[0]!;

  useWorkbench.setState({ bindingEpoch: 21 });
  useWorkbench.getState().triggerToastUndo(toastEpoch20.id);
  assert.ok(
    useWorkbench.getState().nodes.find((n) => n.id === 'shared-node-id')?.data.rejectedExploration,
    'stale undo toast from bindingEpoch 20 must NOT mutate after bindingEpoch advances to 21',
  );
  useWorkbench.setState({ toasts: [] });
});
