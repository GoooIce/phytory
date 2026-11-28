import assert from 'node:assert/strict';
import test from 'node:test';
import { notifyOffscreenAnswer, type BranchAnswerNotice } from './branch-notification.ts';

test('two offscreen completions each open their own answer only when clicked', () => {
  const notices: { question: string; open: () => void }[] = [];
  const opened: string[] = [];
  const deliver = (answer: BranchAnswerNotice, visible: boolean) => notifyOffscreenAnswer(answer, {
    visible: () => visible,
    show: (question, open) => notices.push({ question, open }),
    open: target => { opened.push(target.answerId); },
  });
  const first = { projectId: 'canvas', requestNodeId: 'question-a', answerId: 'answer-a', question: '关联有多强？' };
  const second = { ...first, requestNodeId: 'question-b', answerId: 'answer-b', question: '原始记录在哪？' };
  deliver(first, true);
  deliver(first, false);
  deliver(second, false);
  assert.deepEqual(notices.map(item => item.question), ['关联有多强？', '原始记录在哪？']);
  assert.deepEqual(opened, []);
  notices[1].open();
  notices[0].open();
  assert.deepEqual(opened, ['answer-b', 'answer-a']);
});

test('a stale answer link from another admitted request cannot become a notification target', async () => {
  const { completedBranchAnswer } = await import('./branch-notification.ts');
  const { decodeGraph } = await import('./model.ts');
  const { prepareCanvasDraft } = await import('./canvas-drafts.ts');
  const base = decodeGraph({ nodes: [{ id: 'parent', data: { question: '来源', response: '回答' } },
    { id: 'child', data: { question: '请核对该记录' } }, { id: 'elsewhere', data: { question: '另一问' } }] })!;
  const run = { version: 1 as const, attemptId: 'attempt', projectId: 'p', nodeId: 'child',
    startedAt: '2026-11-25T00:00:00Z', delivery: 'accepted' as const, observation: 'completed' as const,
    sessionId: 's', requestId: 'rpc', userMessageId: 'user' };
  const graph = { source: 'project' as const, projectId: 'p', nodes: base.nodes, edges: base.edges };
  graph.nodes[1].data.questionDraft = prepareCanvasDraft({ projectId: graph.projectId, nodes: graph.nodes, edges: graph.edges, requestId: 'child',
    intent: 'branch', sourceNodeIds: ['parent'], now: run.startedAt,
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
    researchGoal: { text: '请核对该记录', maxCalls: 3, deadlineMs: 90000 } });
  graph.nodes[1].data.canvasExecution = run;
  graph.nodes[1].data.answeredByNodeId = 'elsewhere';
  graph.nodes[2].data.canvasAnswer = { sessionId: 's', requestId: 'older', userMessageId: 'other-user',
    requestNodeId: 'child', sourceId: 'elsewhere' };
  assert.equal(completedBranchAnswer(graph, run), null);
  graph.nodes[2].data.canvasAnswer = { sessionId: 's', requestId: 'rpc', userMessageId: 'user',
    requestNodeId: 'child', sourceId: 'elsewhere' };
  assert.equal(completedBranchAnswer(graph, run)?.answerId, 'elsewhere');
});
