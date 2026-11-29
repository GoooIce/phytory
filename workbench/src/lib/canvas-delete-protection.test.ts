import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeGraph } from './model.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import {
  buildSafeStoppedSnapshot,
  formatBoundaryDeleteDialogContent,
  formatOrdinaryDeleteToastText,
  planCanvasNodeDeletion,
} from './canvas-delete-protection.ts';

test('planCanvasNodeDeletion classifies ordinary nodes (including completed & error turns) as zero-modal ordinary delete', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'n-done', data: { question: 'Done', response: 'Answer', dshTurnState: 'completed' } },
      { id: 'n-err', data: { question: 'Err', dshTurnState: 'error', dshTurnError: 'timeout' } },
      { id: 'n-draft', data: { question: 'Draft', dshTurnState: 'draft' } },
      { id: 'n-file', data: { kind: 'file', question: 'data.csv' } },
    ],
    edges: [],
  })!;

  const plan = planCanvasNodeDeletion({
    projectId: 'proj-1',
    nodes: graph.nodes,
    targetIds: ['n-done', 'n-err', 'n-draft', 'n-file'],
    receipts: [],
    hasLiveOpportunityForNode: () => false,
  });

  assert.deepEqual(plan, {
    kind: 'ordinary',
    nodeIds: ['n-done', 'n-err', 'n-draft', 'n-file'],
  });
});

test('planCanvasNodeDeletion merges mixed ordinary + native dsh running + managed opportunity nodes into a single boundary confirmation', () => {
  const activeOpportunity: CanvasExecution = {
    version: 1,
    projectId: 'proj-1',
    nodeId: 'n-opp',
    attemptId: 'att-1',
    startedAt: '2026-11-29T00:00:00Z',
    delivery: 'accepted',
    observation: 'running',
    sessionId: 'sess-opp',
    requestId: 'rpc-opp',
    task: { taskId: 'att-1', protocol: 'research-opportunity.v1', maxCalls: 12, deadlineMs: 180000 },
    taskStatus: { taskId: 'att-1', sessionId: 'sess-opp', requestId: 'rpc-opp', status: 'active' },
  };
  const finishedOpportunity: CanvasExecution = {
    ...activeOpportunity,
    nodeId: 'n-opp-done',
    attemptId: 'att-2',
    endSeq: 9,
    observation: 'completed',
    task: { taskId: 'att-2', protocol: 'research-opportunity.v1', maxCalls: 12, deadlineMs: 180000 },
    taskStatus: { taskId: 'att-2', sessionId: 'sess-opp', requestId: 'rpc-opp', status: 'finished' },
  };
  const graph = decodeGraph({
    nodes: [
      { id: 'n-normal', data: { question: 'Normal', response: 'Done', dshTurnState: 'completed' } },
      { id: 'n-dsh-run', data: { question: 'Dsh running', dshTurnState: 'running', dshSessionId: 'sess-dsh-1' } },
      { id: 'n-dsh-wait', data: { question: 'Dsh waiting', dshTurnState: 'waiting', dshSessionId: 'sess-dsh-2' } },
      { id: 'n-opp', data: { question: 'Opp active', canvasExecution: activeOpportunity } },
      { id: 'n-opp-done', data: { question: 'Opp done', canvasExecution: finishedOpportunity } },
      { id: 'n-hidden-opp', data: { question: 'Hidden receipt owner' } },
    ],
    edges: [],
  })!;

  const hiddenReceipt: CanvasExecution = {
    version: 1,
    projectId: 'proj-1',
    nodeId: 'n-hidden-opp',
    attemptId: 'att-hidden',
    startedAt: '2026-11-29T00:00:00Z',
    delivery: 'accepted',
    observation: 'running',
    sessionId: 'sess-hidden',
    requestId: 'rpc-hidden',
    task: { taskId: 'att-hidden', protocol: 'research-consultation.v1', maxCalls: 12, deadlineMs: 180000 },
  };

  const plan = planCanvasNodeDeletion({
    projectId: 'proj-1',
    nodes: graph.nodes,
    targetIds: ['n-normal', 'n-dsh-run', 'n-dsh-wait', 'n-opp', 'n-opp-done', 'n-hidden-opp'],
    receipts: [hiddenReceipt],
    hasLiveOpportunityForNode: () => false,
  });

  assert.equal(plan?.kind, 'boundary');
  if (plan?.kind !== 'boundary') return;
  assert.equal(plan.confirm.totalCount, 6);
  assert.equal(plan.confirm.runningCount, 4);
  assert.deepEqual(plan.confirm.runningIds, ['n-dsh-run', 'n-dsh-wait', 'n-opp', 'n-hidden-opp']);
  assert.deepEqual(plan.confirm.dshRunningIds, ['n-dsh-run', 'n-dsh-wait']);
  assert.deepEqual(plan.confirm.managedRunningIds, ['n-opp', 'n-hidden-opp']);
  assert.equal(plan.confirm.stopping, false);
});

test('buildSafeStoppedSnapshot forces stopped running tasks to static cancelled state while preserving ordinary nodes and edges', () => {
  const activeExecution: CanvasExecution = {
    version: 1,
    projectId: 'proj-1',
    nodeId: 'n-exec',
    attemptId: 'att-exec',
    startedAt: '2026-11-29T00:00:00Z',
    delivery: 'accepted',
    observation: 'running',
    sessionId: 'sess-exec',
    requestId: 'rpc-exec',
    task: { taskId: 'att-exec', protocol: 'investigation.v1', maxCalls: 12, deadlineMs: 180000 },
    taskStatus: { taskId: 'att-exec', sessionId: 'sess-exec', requestId: 'rpc-exec', status: 'active' },
  };
  const graph = decodeGraph({
    nodes: [
      { id: 'n-keep', data: { question: 'Keep', response: 'Static answer', dshTurnState: 'completed' } },
      { id: 'n-run', data: { question: 'Run', dshTurnState: 'running', dshSessionId: 'sess-1', canvasAnswerLive: true } },
      { id: 'n-exec', data: { question: 'Exec', canvasExecution: activeExecution, canvasAnswerLive: true } },
    ],
    edges: [{ id: 'e-1', source: 'n-keep', target: 'n-run' }],
  })!;

  const snapshot = buildSafeStoppedSnapshot(graph.nodes, graph.edges, new Set(['n-run', 'n-exec']));
  const kept = snapshot.nodes.find((n) => n.id === 'n-keep')!;
  const stoppedRun = snapshot.nodes.find((n) => n.id === 'n-run')!;
  const stoppedExec = snapshot.nodes.find((n) => n.id === 'n-exec')!;

  assert.equal(kept.data.dshTurnState, 'completed');
  assert.equal(kept.data.response, 'Static answer');
  assert.equal(stoppedRun.data.dshTurnState, 'cancelled');
  assert.equal(stoppedRun.data.canvasAnswerLive, false);
  assert.equal(stoppedExec.data.canvasAnswerLive, false);
  assert.equal(stoppedExec.data.canvasExecution?.observation, 'ended');
  assert.equal(stoppedExec.data.canvasExecution?.endReason, 'cancelled');
  assert.equal(stoppedExec.data.canvasExecution?.taskStatus?.status, 'cancelled');
  assert.equal(stoppedExec.data.canvasExecution?.endSeq, undefined, 'never fabricate an uncomputed endSeq');
  assert.equal(snapshot.edges.length, 1);
  assert.equal(snapshot.edges[0].id, 'e-1');
});

test('format helpers produce clear counts for ordinary delete toast and merged boundary confirmation dialog', () => {
  assert.equal(formatOrdinaryDeleteToastText({ nodeCount: 1, edgeCount: 0 }), '已删除 1 个节点');
  assert.equal(formatOrdinaryDeleteToastText({ nodeCount: 3, edgeCount: 0 }), '已删除 3 个节点');
  assert.equal(formatOrdinaryDeleteToastText({ nodeCount: 0, edgeCount: 1 }), '已删除 1 条连线');

  const content = formatBoundaryDeleteDialogContent({
    projectId: 'proj-1',
    nodeIds: ['a', 'b', 'c'],
    runningIds: ['a', 'b'],
    dshRunningIds: ['a'],
    managedRunningIds: ['b'],
    otherExecutionRunningIds: [],
    runningCount: 2,
    totalCount: 3,
    affectedQueuedCount: 1,
    stopping: false,
  });
  assert.match(content.title, /边界确认/);
  assert.match(content.summary, /2 个运行中任务/);
  assert.match(content.summary, /3 个节点/);
  assert.equal(content.cancelLabel, '取消');
  assert.match(content.confirmLabel, /停止.*删除/);
  assert.ok(content.impacts.some((line) => line.includes('cancelled') || line.includes('已取消')));
  assert.ok(content.impacts.some((line) => line.includes('1 张下游排队追问卡')));
});
