import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readCanvasViewReceipts, attachCanvasViews, canvasViewNodeId, savedCanvasView, canvasViewOrder, editCanvasView } from './canvas-composed-view.ts';
import { decodeGraph, encodeGraph, type WorkbenchGraph } from './model.ts';
import { observeExecution } from './structured-research/index.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';

const execution: CanvasExecution = { version: 1, projectId: 'canvas', nodeId: 'request', attemptId: 'attempt',
  startedAt: '2026-11-24', delivery: 'accepted', observation: 'running', sessionId: 'session', requestId: 'rpc',
  userMessageId: 'user', turn: 1, turnSeq: 2 };
const quote = { id: 'quote', kind: 'quote', source: { type: 'request' } };
const reading = { id: 'reading', kind: 'reading', source: { type: 'verification' } };
function nativeLog(order: unknown[] = [quote, reading], requestId = 'rpc', callId = 'view-call', seq = 4) {
  const declaration = { view_id: 'prediction', layout: 'row', components: order };
  return [
    { type: 'session', seq: 1, id: 'session' },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: 'user', source: { kind: 'user', rpcId: 'rpc' }, content: '核验' } },
    { type: 'tool/call', seq, data: { name: 'declare_canvas_view', callId, arguments: declaration } },
    { type: 'tool/result', seq: seq + 1, data: { message: { source: { kind: 'tool', callId }, toolCallId: callId,
      content: JSON.stringify({ ok: true, protocol: 'canvas-view.v1', session_id: 'session', request_id: requestId,
        user_message_id: 'user', turn: 1, turn_seq: 2, call_id: callId, call_seq: seq, declaration }) } } },
  ].map(event => JSON.stringify(event)).join('\n');
}
function graph() {
  const decoded = decodeGraph({ state: { other: 42, nodes: [{ id: 'request', position: { x: 20, y: 40 },
    data: { canvasExecution: execution, opaque: 'preserve' } }], edges: [] } })!;
  const result: WorkbenchGraph = { ...decoded, source: 'project', projectId: 'canvas' };
  result.nodes[0].data.questionDraft = {
    version: 1, requestId: 'request', projectId: 'canvas', question: '核验', intent: 'root', sourceNodeIds: [], sourceSnapshots: [],
    contextText: '核验', createdAt: '2026-11-24', updatedAt: '2026-11-24',
    composition: { mode: 'pair', condition: 'nn', direction: 'out', datasetVersion: 'ds20261017.0' },
  };
  return { result, decoded };
}
const read = (log: string) => readCanvasViewReceipts(log, execution, observeExecution(log, 'rpc'));

test('同一组材料按原生声明排序，重复、迟到和跨请求的回执不能改写视图', () => {
  const { result, decoded } = graph();
  const first = read(nativeLog());
  const second = read(nativeLog([reading, quote], 'rpc', 'next-call', 8));
  const id = canvasViewNodeId('request', 'prediction');
  const view = (g: WorkbenchGraph) => savedCanvasView(g.nodes.find(node => node.id === id)?.data.canvasResearchView);
  const initial = attachCanvasViews(result, execution, first);
  assert.deepEqual(view(initial)?.declarations.at(-1)?.declaration.components.map(c => c.id), ['quote', 'reading']);
  const updated = attachCanvasViews(initial, execution, second);
  assert.deepEqual(view(updated)?.declarations.at(-1)?.declaration.components.map(c => c.id), ['reading', 'quote']);
  assert.equal(attachCanvasViews(updated, execution, first), updated);
  assert.equal(attachCanvasViews(updated, { ...execution, attemptId: 'other' }, second), updated);
  assert.deepEqual(read(nativeLog([reading, quote], 'other-rpc')), []);
  const saved = encodeGraph(updated, decoded);
  assert.equal((saved.state as Record<string, unknown>).other, 42);
  assert.equal(view({ ...updated, nodes: decodeGraph(saved)!.nodes })?.declarations.at(-1)?.callId, 'next-call');
});

test('同一个原生调用 ID 的冲突结果不能创建视图，旧画布原样保留', () => {
  const { result } = graph();
  const log = nativeLog();
  const duplicate = log + '\n' + JSON.stringify({ ...JSON.parse(log.split('\n').at(-1)!), seq: 6 });
  assert.deepEqual(read(duplicate), []);
  assert.equal(attachCanvasViews(result, execution, read(duplicate)), result);
});

test('展示控制只接受原生工具来源、匹配回合和可用来源序号', () => {
  const native = nativeLog().split('\n').map(line => JSON.parse(line));
  native[3].data.turn = 1;
  native[3].data.step = 1;
  native[4].data.turn = 1;
  native[4].data.step = 1;
  native[4].data.message.role = 'tool';
  native[4].data.message.content = [{ type: 'text', text: native[4].data.message.content }];
  native[4].sourceEventSeqs = [4];
  const serialize = (events: typeof native) => events.map(event => JSON.stringify(event)).join('\n');
  assert.equal(read(serialize(native)).length, 1, '真实 native event wrapper 仍可接收');
  for (const mutate of [
    (events: typeof native) => { events[4].data.message.source.kind = 'user'; },
    (events: typeof native) => { events[4].data.message.toolCallId = 'another-call'; },
    (events: typeof native) => { events[3].data.turn = 2; },
    (events: typeof native) => { events[4].data.turn = 2; },
    (events: typeof native) => { events[4].data.step = 2; },
    (events: typeof native) => { events[4].sourceEventSeqs = [99]; },
  ]) {
    const events = structuredClone(native); mutate(events);
    assert.deepEqual(read(serialize(events)), []);
  }
});

test('保存后按人工顺序更新，撤下的视图只响应明确恢复', () => {
  const { result, decoded } = graph();
  const id = canvasViewNodeId('request', 'prediction');
  const initial = attachCanvasViews(result, execution, read(nativeLog()));
  const arranged = editCanvasView(initial, id, { order: ['reading', 'quote'], hidden: true });
  assert.ok(arranged);
  const status = { id: 'status', kind: 'status' };
  const received = attachCanvasViews(arranged, execution, read(nativeLog([status, quote, reading], 'rpc', 'later', 8)));
  const reloaded = decodeGraph(encodeGraph(received, decoded))!;
  const view = savedCanvasView(reloaded.nodes.find(node => node.id === id)?.data.canvasResearchView)!;
  assert.equal(view.hidden, true);
  assert.deepEqual(canvasViewOrder(view).map(item => item.id), ['reading', 'quote', 'status']);
  const restored = editCanvasView({ ...received, nodes: reloaded.nodes }, id, { hidden: false });
  assert.equal(savedCanvasView(restored?.nodes.find(node => node.id === id)?.data.canvasResearchView)?.hidden, false);
  assert.deepEqual(restored?.nodes.find(node => node.id === id)?.position, initial.nodes.find(node => node.id === id)?.position);
});

test('排队的排序绑定当次声明，撤下跨同视图更新但不能作用于替换尝试', () => {
  const { result } = graph();
  const id = canvasViewNodeId('request', 'prediction');
  const initial = attachCanvasViews(result, execution, read(nativeLog()));
  const expected = savedCanvasView(initial.nodes.find(node => node.id === id)?.data.canvasResearchView)!;
  const updated = attachCanvasViews(initial, execution, read(nativeLog([reading, quote], 'rpc', 'new-call', 8)));
  assert.equal(editCanvasView(updated, id, { order: ['reading', 'quote'] }, expected), null);
  assert.ok(editCanvasView(updated, id, { hidden: true }, expected), '同一视图追加声明不能撤销用户主动撤下意图');
  const reordered = editCanvasView(initial, id, { order: ['reading', 'quote'] })!;
  assert.equal(editCanvasView(reordered, id, { order: ['quote', 'reading'] }, expected), null);
  const replaced = structuredClone(updated);
  const other = savedCanvasView(replaced.nodes.find(node => node.id === id)?.data.canvasResearchView)!;
  other.declarations = other.declarations.map(receipt => ({ ...receipt, attemptId: 'replacement-attempt' }));
  assert.equal(editCanvasView(replaced, id, { hidden: true }, expected), null);
});
