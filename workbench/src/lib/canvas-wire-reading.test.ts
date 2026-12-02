import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeGraph } from './model.ts';
import { describeCanvasWire } from './canvas-wire-reading.ts';

test('describeCanvasWire classifies derivation, session-carry, output-citation, watch, and pending/used edges cleanly', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'pdf', data: { kind: 'file', question: '样本计数记录.pdf', attachmentNames: ['样本计数记录.pdf'] } },
      { id: 'clip', data: { kind: 'note', question: '每组内重复编号只计一次', researchExcerpt: { version: 1, kind: 'pdf-text', sourceNodeId: 'pdf', page: 1 } } },
      { id: 'qa', data: { question: '两组各有多少条记录？', response: '甲组 12，乙组 18' } },
      { id: 'qa-next', data: { question: '追问细节', response: '乙组偏高' } },
      { id: 'qa-cite', data: { question: '冷眼复核', response: '复核完毕' } },
    ],
    edges: [
      { id: 'e-deriv', source: 'pdf', target: 'clip', data: {} },
      { id: 'e-ref', source: 'clip', target: 'qa', data: { isCrossLink: true } },
      { id: 'e-watch', source: 'pdf', target: 'qa', data: { isWatch: true } },
      { id: 'e-carry', source: 'qa', target: 'qa-next', data: { contextPassMode: 'session-carry' } },
      { id: 'e-cite', source: 'qa', target: 'qa-cite', data: { contextPassMode: 'output-citation' } },
    ],
  })!;

  const deriv = describeCanvasWire(graph.edges[0], graph.nodes, graph.edges);
  assert.equal(deriv.kindLabel, '摘自');
  assert.equal(deriv.sourceLabel, '样本计数记录.pdf');
  assert.equal(deriv.targetLabel, '每组内重复编号只计一次');
  assert.equal(deriv.disconnectable, false);

  const ref = describeCanvasWire(graph.edges[1], graph.nodes, graph.edges);
  assert.equal(ref.kindLabel, '输出引用');
  assert.equal(ref.contextPassMode, 'output-citation');
  assert.equal(ref.disconnectable, true);
  assert.equal(ref.disconnectLabel, '断开连线');

  const watch = describeCanvasWire(graph.edges[2], graph.nodes, graph.edges);
  assert.equal(watch.kindLabel, '观察');
  assert.equal(watch.contextPassMode, null);
  assert.equal(watch.disconnectable, true);

  const carry = describeCanvasWire(graph.edges[3], graph.nodes, graph.edges);
  assert.equal(carry.kindLabel, '会话延续');
  assert.equal(carry.contextPassMode, 'session-carry');

  const cite = describeCanvasWire(graph.edges[4], graph.nodes, graph.edges);
  assert.equal(cite.kindLabel, '输出引用');
  assert.equal(cite.contextPassMode, 'output-citation');
});
