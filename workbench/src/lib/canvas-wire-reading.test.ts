import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeGraph } from './model.ts';
import { describeCanvasWire } from './canvas-wire-reading.ts';

test('describeCanvasWire classifies derivation, reference, watch, and follow-up edges cleanly', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'pdf', data: { kind: 'file', question: '样本计数记录.pdf', attachmentNames: ['样本计数记录.pdf'] } },
      { id: 'clip', data: { kind: 'note', question: '每组内重复编号只计一次', researchExcerpt: { version: 1, kind: 'pdf-text', sourceNodeId: 'pdf', page: 1 } } },
      { id: 'qa', data: { question: '两组各有多少条记录？', response: '甲组 12，乙组 18' } },
    ],
    edges: [
      { id: 'e-deriv', source: 'pdf', target: 'clip', data: {} },
      { id: 'e-ref', source: 'clip', target: 'qa', data: { isCrossLink: true } },
      { id: 'e-watch', source: 'pdf', target: 'qa', data: { isWatch: true } },
    ],
  })!;

  const deriv = describeCanvasWire(graph.edges[0], graph.nodes);
  assert.equal(deriv.kindLabel, '摘自');
  assert.equal(deriv.sourceLabel, '样本计数记录.pdf');
  assert.equal(deriv.targetLabel, '每组内重复编号只计一次');
  assert.equal(deriv.disconnectable, false);

  const ref = describeCanvasWire(graph.edges[1], graph.nodes);
  assert.equal(ref.kindLabel, '引用');
  assert.equal(ref.disconnectable, true);
  assert.equal(ref.disconnectLabel, '断开连线');

  const watch = describeCanvasWire(graph.edges[2], graph.nodes);
  assert.equal(watch.kindLabel, '观察');
  assert.equal(watch.disconnectable, true);
});
