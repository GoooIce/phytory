import assert from 'node:assert/strict';
import test from 'node:test';
import { attachCanvasAnswer } from './canvas-answer.ts';
import { prepareCanvasDraft } from './canvas-drafts.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import { observeExecution } from './execution-observation.ts';
import { isCitable } from './evidence/record.ts';
import { evidenceForTurn } from './session-turns.ts';
import { decodeGraph, encodeGraph, type WorkbenchGraph } from './model.ts';
import { placeNewNodes } from './layout.ts';

const at = '2026-11-01T00:00:00Z';
const answer = { answer_type: 'tool_result', tool: 'dataset_overview', dataset_version: 'dataset-frozen',
  data: { dataset_version: 'dataset-frozen', entity_types: 6 },
  provenance: { fixture: true } };

function request(nodeId = 'question-a', sessionId = 'session-a') {
  const draft = prepareCanvasDraft({ requestId: nodeId, projectId: 'project-a',
    composition: { mode: 'entity', src: { type: 'gene', id: 'GENE-A' }, condition: 'ln',
      direction: 'both', datasetVersion: 'dataset-frozen' },
    intent: 'root', sourceNodeIds: [], nodes: [], edges: [], now: at,
    source: { hypothesisId: 'hyp-a', revision: 4, condition: 'ln', datasetVersion: 'dataset-frozen' } });
  const execution: CanvasExecution = { version: 1, projectId: 'project-a', nodeId,
    attemptId: `attempt-${nodeId}`, startedAt: at, delivery: 'accepted', observation: 'completed',
    sessionId, requestId: `rpc-${nodeId}`, userMessageId: `user-${nodeId}`, turn: 1, turnSeq: 1 };
  const node = decodeGraph({ nodes: [{ id: nodeId, position: { x: 20, y: 30 },
    data: { question: draft.question, questionDraft: draft, canvasExecution: execution } }] })!.nodes[0];
  const graph: WorkbenchGraph = { source: 'project', projectId: 'project-a', nodes: [node], edges: [] };
  return { graph, execution };
}

function observation(execution: CanvasExecution, payload = answer) {
  const events = [
    { type: 'session', id: execution.sessionId },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: execution.userMessageId,
      source: { kind: 'user', rpcId: execution.requestId }, content: 'Identical question' } },
    { type: 'assistant/message', seq: 3, data: { message: { id: 'assistant-a', content: 'Answer text' } } },
    { type: 'tool/call', seq: 4, data: { callId: 'submit-a', name: 'submit_answer', arguments: { answer: payload } } },
    { type: 'tool/result', seq: 5, data: { message: { source: { callId: 'submit-a' },
      content: JSON.stringify({ ok: true, answer: payload }) } } },
    { type: 'turn/end', seq: 6, data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  return observeExecution(events.map(event => JSON.stringify(event)).join('\n'), execution.requestId!);
}

test('native clarification answers and model prose cannot supply a scientific evidence record', () => {
  const { graph, execution } = request();
  const observed = observation(execution);
  observed.turn!.tools = [{ name: 'ask_user_question', call: JSON.stringify({ questions: [{ id: 'scope', question: '继续？' }] }),
    result: JSON.stringify({ answers: [{ id: 'scope', selected: [], custom: JSON.stringify({ ok: true, answer }) }] }) }];
  observed.turn!.response = JSON.stringify({ ok: true, answer });
  const result = attachCanvasAnswer(graph, execution, observed)!;
  assert.ok(result);
  assert.equal(result.nodes.find(node => node.id !== execution.nodeId)?.data.record, null);
  assert.equal(result.nodes.find(node => node.id !== execution.nodeId)?.data.validationRecord, null);
});

test('an exactly admitted answer stays beside its original draft and preserves its scientific source', () => {
  const { graph, execution } = request();
  const before = structuredClone(graph);
  const result = attachCanvasAnswer(graph, execution, observation(execution));
  assert.ok(result);
  assert.equal(result.nodes.length, 2);
  const anchor = result.nodes.find(node => node.id === 'question-a')!;
  const attached = result.nodes.find(node => node.id === anchor.data.answeredByNodeId)!;
  assert.ok(attached);
  assert.equal(attached.data.response, 'Answer text');
  assert.equal(attached.data.record?.validation?.state, 'validated');
  assert.equal(attached.data.record?.datasetVersion, 'dataset-frozen');
  assert.equal(attached.data.record?.provenance.sessionId, 'session-a');
  assert.deepEqual(anchor.data.questionDraft, before.nodes[0].data.questionDraft);
  assert.equal(anchor.data.record, null);
  assert.equal(attached.data.canvasAnswer?.requestNodeId, anchor.id);
  assert.ok(result.edges.some(edge => edge.source === anchor.id && edge.target === attached.id));
  assert.deepEqual(graph, before);
});

test('missing or conflicting ownership never attaches a plausible answer or the session tail', () => {
  const { graph, execution } = request();
  const observed = observation(execution);
  for (const [field, value] of Object.entries({ projectId: 'other', nodeId: 'deleted',
    attemptId: 'other', requestId: 'other', sessionId: 'other', userMessageId: 'other', turn: 2, turnSeq: 9 })) {
    assert.equal(attachCanvasAnswer(graph, { ...execution, [field]: value }, observed), null, field);
  }
  for (const field of ['sessionId', 'requestId', 'userMessageId'] as const) {
    assert.equal(attachCanvasAnswer(graph, { ...execution, [field]: undefined }, observed), null, field);
  }
  for (const patch of [{ sessionId: undefined }, { sessionId: 'other' }, { userMessageId: undefined },
    { userMessageId: 'other' }, { status: 'ambiguous' as const }, { status: 'unobserved' as const }]) {
    assert.equal(attachCanvasAnswer(graph, execution, { ...observed, ...patch }), null, JSON.stringify(patch));
  }
  for (const patch of [{ requestId: undefined }, { requestId: 'other' }, { userMessageId: undefined }, { userMessageId: 'other' }]) {
    assert.equal(attachCanvasAnswer(graph, execution, { ...observed, turn: { ...observed.turn!, ...patch } }), null);
  }
  for (const patch of [{ source: 'share' as const }, { projectId: undefined }, { projectId: 'other' }, { nodes: [] }]) {
    assert.equal(attachCanvasAnswer({ ...graph, ...patch }, execution, observed), null);
  }
  for (const patch of [{ requestId: 'copied-draft' }, { projectId: 'other' }]) {
    const wrongDraft = structuredClone(graph);
    Object.assign(wrongDraft.nodes[0].data.questionDraft!, patch);
    assert.equal(attachCanvasAnswer(wrongDraft, execution, observed), null);
  }
});

test('identical questions completed in reverse order retain separate immutable answers across repeated reads', () => {
  const a = request();
  const b = request('question-b', 'session-b');
  const graph = { ...a.graph, nodes: [...a.graph.nodes, ...b.graph.nodes].reverse() };
  const first = attachCanvasAnswer(graph, b.execution, observation(b.execution,
    { ...answer, data: { ...answer.data, entity_types: 9 } }))!;
  const result = attachCanvasAnswer(first, a.execution, observation(a.execution))!;
  assert.equal(result.nodes.length, 4);
  const aNode = result.nodes.find(node => node.id === result.nodes.find(n => n.id === 'question-a')!.data.answeredByNodeId)!;
  const bNode = result.nodes.find(node => node.id === result.nodes.find(n => n.id === 'question-b')!.data.answeredByNodeId)!;
  assert.notEqual(aNode.id, bNode.id);
  assert.equal(aNode.data.record?.payload.data.entity_types, 6);
  assert.equal(bNode.data.record?.payload.data.entity_types, 9);
  const before = structuredClone(result);
  const repeated = observation(a.execution, { ...answer, data: { ...answer.data, entity_types: 100 } });
  repeated.turn!.index = 8; // A partial/history read may enumerate the same admission differently.
  repeated.turn!.response = 'Later text cannot rewrite accepted evidence';
  const again = attachCanvasAnswer(result, a.execution, repeated)!;
  assert.deepEqual(again, before);
  assert.strictEqual(again.nodes.find(node => node.id === aNode.id)!.data.record, aNode.data.record);
  assert.equal(again.nodes.find(node => node.id === aNode.id)!.data.importTurnIndex, 0);
  assert.equal(again.nodes.find(node => node.id === aNode.id)!.data.importTurn, 1);
});

test('text and failed submissions stay non-citable until that exact turn has an accepted validator result', () => {
  const { graph, execution } = request();
  const raw = observation(execution);
  raw.turn!.tools = [];
  raw.turn!.response = JSON.stringify(answer); // An answer-shaped reply is still only text.
  let result = attachCanvasAnswer(graph, execution, raw)!;
  const id = result.nodes[0].data.answeredByNodeId!;
  let attached = result.nodes.find(node => node.id === id)!;
  assert.equal(attached.data.record, null);
  assert.equal(attached.data.validationRecord, null);
  assert.equal(isCitable(attached.data.record ?? undefined), false);
  assert.deepEqual(attachCanvasAnswer(result, execution, raw), result);
  const failed = observation(execution);
  failed.turn!.tools[0].result = JSON.stringify({ ok: false, errors: [{ code: 'GROUNDING', message: 'Not grounded' }] });
  result = attachCanvasAnswer(result, execution, failed)!;
  assert.equal(result.nodes.length, 2);
  attached = result.nodes.find(node => node.id === id)!;
  assert.equal(attached.data.validationRecord?.state, 'failed');
  assert.equal(attached.data.record, null);
  assert.equal(isCitable(attached.data.record ?? undefined), false);
  const repaired = observation(execution);
  repaired.turn!.tools.unshift(failed.turn!.tools[0]);
  result = attachCanvasAnswer(result, execution, repaired)!;
  assert.equal(result.nodes.length, 2);
  attached = result.nodes.find(node => node.id === id)!;
  assert.equal(attached.data.validationRecord?.state, 'repaired');
  assert.equal(attached.data.record?.validation?.attempts.length, 2);
  assert.equal(result.nodes[0].data.answeredByNodeId, id);
});

test('reload retains the exact answer, failed validation and draft identity without rewriting unknown saved fields', () => {
  const { graph, execution } = request();
  const raw = { version: 8, unknown: ['keep'], state: { eventLog: [{ seq: 12 }],
    nodes: [{ ...graph.nodes[0], futureNode: true, data: { ...graph.nodes[0].data, futureData: { keep: 7 } } }], edges: [] } };
  const decoded = decodeGraph(raw)!;
  const observed = observation(execution);
  observed.turn!.tools[0].result = JSON.stringify({ ok: false, errors: [{ code: 'GROUNDING', message: 'Failed' }] });
  const failed = attachCanvasAnswer({ ...graph, nodes: decoded.nodes }, execution, observed)!;
  const saved = encodeGraph(failed, decoded);
  let restored = decodeGraph(saved)!;
  const id = failed.nodes[0].data.answeredByNodeId!;
  assert.deepEqual(restored.nodes.find(node => node.id === id)!.data.canvasAnswer, failed.nodes[1].data.canvasAnswer);
  assert.equal(restored.nodes.find(node => node.id === id)!.data.validationRecord?.state, 'failed');
  const accepted = attachCanvasAnswer({ ...graph, nodes: restored.nodes, edges: restored.edges }, execution, observation(execution))!;
  const savedAnswer = encodeGraph(accepted, restored);
  restored = decodeGraph(savedAnswer)!;
  assert.deepEqual(restored.nodes.find(node => node.id === id)!.data.record, accepted.nodes.find(node => node.id === id)!.data.record);
  assert.equal(restored.nodes.find(node => node.id === id)!.data.importTurnIndex, 0);
  assert.equal(restored.nodes.find(node => node.id === id)!.data.importTurn, 1);
  const reloaded = { ...graph, nodes: restored.nodes, edges: restored.edges };
  assert.deepEqual(attachCanvasAnswer(reloaded, execution, observation(execution)), reloaded);
  assert.deepEqual(savedAnswer.unknown, ['keep']);
  assert.deepEqual(restored.graphRecord.eventLog, [{ seq: 12 }]);
  assert.equal(restored.rawNodes.get('question-a')!.futureNode, true);
  assert.deepEqual((restored.rawNodes.get('question-a')!.data as Record<string, unknown>).futureData, { keep: 7 });
});

test('deleting an attached answer never resurrects it and an occupied identity is never overwritten', () => {
  const { graph, execution } = request();
  const observed = observation(execution);
  const result = attachCanvasAnswer(graph, execution, observed)!;
  const id = result.nodes[0].data.answeredByNodeId!;
  const deleted = { ...result, nodes: result.nodes.filter(node => node.id !== id), edges: [] };
  assert.equal(attachCanvasAnswer(deleted, execution, observed), null);
  const collision = { ...graph, nodes: [...graph.nodes,
    { ...result.nodes[1], data: { ...result.nodes[1].data, canvasAnswer: undefined, importIdentity: undefined } }] };
  assert.equal(attachCanvasAnswer(collision, execution, observed), null);
  const copied = structuredClone(result);
  copied.nodes[1].data.canvasAnswer!.requestNodeId = 'another-question';
  assert.equal(attachCanvasAnswer(copied, execution, observed), null);
});

test('admission without output waits, and a stale history read cannot erase a recorded validation failure', () => {
  const { graph, execution } = request();
  const empty = observation(execution);
  empty.status = 'running';
  empty.turn!.tools = [];
  empty.turn!.response = '';
  assert.equal(attachCanvasAnswer(graph, execution, empty), null);
  const failed = observation(execution);
  failed.turn!.tools[0].result = JSON.stringify({ ok: false, errors: [{ code: 'SCHEMA', message: 'Missing data' }] });
  const result = attachCanvasAnswer(graph, execution, failed)!;
  assert.deepEqual(attachCanvasAnswer(result, execution, empty), result);
  const unvalidated = observation(execution);
  unvalidated.turn!.tools[0].result = JSON.stringify({ answer });
  assert.equal(attachCanvasAnswer(graph, execution, unvalidated)!.nodes[1].data.record, null);
});

test('已归属的原生活动回答首段进入同一回答卡，定稿只取原生日志', () => {
  const { graph, execution: completed } = request();
  const execution = { ...completed, observation: 'running' as const };
  graph.nodes[0].data.canvasExecution = execution;
  const observed = observation(execution);
  observed.status = 'running';
  observed.turn!.finished = false;
  observed.turn!.endSeq = undefined;
  observed.turn!.tools = [];
  observed.turn!.response = '';
  const live = { sessionId: execution.sessionId!, turn: 1, step: 1, attemptId: 'attempt-1', text: '首段原文' };
  const partial = attachCanvasAnswer(graph, execution, observed, [live]);
  assert.ok(partial);
  const id = partial.nodes[0].data.answeredByNodeId!;
  const card = partial.nodes.find(node => node.id === id)!;
  assert.equal(card.data.response, '首段原文');
  assert.equal(card.data.canvasAnswer?.requestId, execution.requestId);
  assert.equal(card.data.record, null);
  assert.equal(attachCanvasAnswer(graph, execution, observed, [{ ...live, sessionId: 'other' }]), null);
  assert.equal(attachCanvasAnswer(graph, execution, observed, [{ ...live, turn: 2 }]), null);
  assert.equal(attachCanvasAnswer(graph, execution, observed, [live, { ...live, attemptId: 'conflicting-attempt', text: '别的内容' }]), null);
  const ended = observation(completed);
  ended.turn!.tools = [];
  ended.turn!.response = '首段原文\n最终原文';
  const finishedGraph = { ...partial, nodes: partial.nodes.map(node => node.id === execution.nodeId
    ? { ...node, data: { ...node.data, canvasExecution: completed } } : node) };
  const finished = attachCanvasAnswer(finishedGraph, completed, ended, [live])!;
  assert.equal(finished.nodes.find(node => node.id === id)!.data.response, '首段原文\n最终原文');
  assert.equal(finished.nodes.filter(node => node.data.canvasAnswer).length, 1);
});

test('首次投影的回答避让实测草稿，后续增量和定稿不改变卡片位置', () => {
  const { graph, execution: completed } = request();
  const execution = { ...completed, observation: 'running' as const };
  graph.nodes[0].data.canvasExecution = execution;
  const blocker = decodeGraph({ nodes: [{ id: 'draft-b', position: { x: 480, y: 0 },
    data: { question: '另一条草稿，正在编辑' } }] })!.nodes[0];
  const original = { ...graph, nodes: [...graph.nodes, blocker] };
  const measurements = new WeakMap([[blocker.data, { width: 408, height: 480 }]]);
  let placements = 0;
  const placement = (nodes: typeof original.nodes, edges: typeof original.edges, ids: string[]) => {
    placements += 1;
    return placeNewNodes(nodes, edges, ids, measurements);
  };
  const observed = observation(execution);
  observed.status = 'running'; observed.turn!.response = ''; observed.turn!.tools = [];
  const live = { sessionId: 'session-a', turn: 1, step: 1, attemptId: 'live', text: '第一段' };
  const first = attachCanvasAnswer(original, execution, observed, [live], placement)!;
  const answerId = first.nodes[0].data.answeredByNodeId!;
  const position = first.nodes.find(node => node.id === answerId)!.position;
  assert.ok(position.x >= blocker.position.x + 408 || position.x + 408 <= blocker.position.x
    || position.y >= blocker.position.y + 480 || position.y + 220 <= blocker.position.y, '回答不能遮住实测草稿的输入区域');
  assert.deepEqual(first.nodes.find(node => node.id === 'draft-b')!.position, blocker.position);
  const next = attachCanvasAnswer(first, execution, observed, [{ ...live, text: '第一段和第二段' }], placement)!;
  assert.deepEqual(next.nodes.find(node => node.id === answerId)!.position, position);
  const final = observation(completed); final.turn!.tools = []; final.turn!.response = '第一段和第二段';
  const ready = { ...next, nodes: next.nodes.map(node => node.id === execution.nodeId
    ? { ...node, data: { ...node.data, canvasExecution: completed } } : node) };
  const finished = attachCanvasAnswer(ready, completed, final, [], placement)!;
  assert.deepEqual(finished.nodes.find(node => node.id === answerId)!.position, position);
  assert.deepEqual(finished.nodes.find(node => node.id === 'draft-b')!.position, blocker.position);
  assert.equal(placements, 1, '流更新和定稿不能重新落位');
});

test('运行中已核验的证据保持不变，回答正文仍随最终日志定稿', () => {
  const { graph, execution: completed } = request();
  const execution = { ...completed, observation: 'running' as const };
  graph.nodes[0].data.canvasExecution = execution;
  const observed = observation(execution);
  observed.status = 'running';
  observed.turn!.response = '';
  const partial = attachCanvasAnswer(graph, execution, observed,
    [{ sessionId: 'session-a', turn: 1, step: 2, attemptId: 'running', text: '未完成回答' }])!;
  const id = partial.nodes[0].data.answeredByNodeId!;
  const record = partial.nodes.find(node => node.id === id)!.data.record;
  assert.ok(record);
  const before = decodeGraph({ nodes: graph.nodes, edges: graph.edges })!;
  const restored = decodeGraph(encodeGraph(partial, before))!;
  assert.equal(restored.nodes.find(node => node.id === id)!.data.canvasAnswerLive, true);
  const final = observation(completed);
  final.turn!.response = '完整的最终回答';
  const ready = { ...partial, nodes: restored.nodes.map(node => node.id === execution.nodeId
    ? { ...node, data: { ...node.data, canvasExecution: completed } } : node) };
  const done = attachCanvasAnswer(ready, completed, final)!;
  assert.equal(done.nodes.find(node => node.id === id)!.data.response, '完整的最终回答');
  assert.deepEqual(done.nodes.find(node => node.id === id)!.data.record, record);
  const persisted = decodeGraph(encodeGraph(done, restored))!;
  assert.equal(persisted.nodes.find(node => node.id === id)!.data.response, '完整的最终回答');
  assert.deepEqual(persisted.nodes.find(node => node.id === id)!.data.record, record);
});

test('an earlier session import is reused only by exact message provenance, never by its index or question', () => {
  const { graph, execution } = request();
  const observed = observation(execution);
  const record = evidenceForTurn(observed.turn!, execution.sessionId!).record!;
  const imported = decodeGraph({ nodes: [{ id: 'imported-first', position: { x: 500, y: 600 },
    data: { question: graph.nodes[0].data.question, response: 'Saved imported answer', evidence: record,
      importSessionId: execution.sessionId, importTurnIndex: 9, importTurn: 1 } }] })!.nodes[0];
  const unrelated = structuredClone(imported);
  unrelated.id = 'same-index-wrong-message';
  unrelated.data.importTurnIndex = 0;
  unrelated.data.record!.provenance.itemIds = ['another-user'];
  const result = attachCanvasAnswer({ ...graph, nodes: [...graph.nodes, unrelated, imported] }, execution, observed)!;
  assert.equal(result.nodes.length, 3);
  assert.equal(result.nodes[0].data.answeredByNodeId, 'imported-first');
  const attached = result.nodes.find(node => node.id === 'imported-first')!;
  assert.strictEqual(attached.data.record, record);
  assert.equal(attached.data.response, 'Saved imported answer');
  assert.deepEqual(attached.position, { x: 500, y: 600 });
  assert.equal(attached.data.importTurnIndex, 9);
  assert.equal(attached.data.canvasAnswer?.userMessageId, execution.userMessageId);
  assert.deepEqual(attachCanvasAnswer(result, execution, observed), result);
});

test('a new explicit branch receives fresh evidence without changing its parent answer or source draft', () => {
  const original = request();
  const first = attachCanvasAnswer(original.graph, original.execution, observation(original.execution))!;
  const originalAnswer = first.nodes.find(node => node.id === first.nodes[0].data.answeredByNodeId)!;
  const before = structuredClone(first);
  const branch = request('branch-request', 'branch-session');
  const draft = prepareCanvasDraft({ requestId: branch.execution.nodeId, projectId: 'project-a',
    composition: branch.graph.nodes[0].data.questionDraft!.composition,
    intent: 'branch', sourceNodeIds: ['question-a'], nodes: first.nodes, edges: first.edges, now: at });
  branch.graph.nodes[0].data.questionDraft = draft;
  const result = attachCanvasAnswer({ ...first, nodes: [...first.nodes, ...branch.graph.nodes] },
    branch.execution, observation(branch.execution, { ...answer, dataset_version: 'fresh-result-dataset' }))!;
  assert.deepEqual(result.nodes.slice(0, 2), before.nodes);
  assert.strictEqual(result.nodes.find(node => node.id === originalAnswer.id)!.data.record, originalAnswer.data.record);
  assert.strictEqual(result.nodes.find(node => node.id === originalAnswer.id)!.data.canvasAnswer, originalAnswer.data.canvasAnswer);
  const anchor = result.nodes.find(node => node.id === 'branch-request')!;
  const fresh = result.nodes.find(node => node.id === anchor.data.answeredByNodeId)!;
  assert.notEqual(fresh.data.record?.id, originalAnswer.data.record?.id);
  assert.equal(fresh.data.record?.datasetVersion, 'fresh-result-dataset');
  assert.deepEqual(anchor.data.questionDraft?.source,
    { nodeId: 'question-a', hypothesisId: 'hyp-a', revision: 4, condition: 'ln', datasetVersion: 'dataset-frozen' });
  assert.equal(anchor.data.questionDraft?.composition.datasetVersion, 'dataset-frozen');
});
