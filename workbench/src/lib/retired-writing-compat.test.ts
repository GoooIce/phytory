import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeGraph, encodeGraph } from './model.ts';

for (const id of ['legacy-writing', 'writing-beat:parent:round:beat-2']) {
  for (const payload of [{ candidateBeat: { status: 'dimmed' } }, null, 'damaged legacy state']) {
    test(`retired writing node ${id} becomes a thought node and round-trips content (${JSON.stringify(payload)})`, () => {
      const snapshot = {
        version: 7,
        customEnvelope: 'keep',
        state: {
          nodes: [{
            id, position: { x: 12, y: 34 }, customNode: { keep: true },
            data: {
              kind: 'frame', stepKind: 'frame', writingTrilogy: payload,
              question: '既有问题', response: '既有正文', summary: '既有摘要',
              unknownExtension: { keep: [1, 2] },
            },
          }, { id: 'peer', position: { x: 0, y: 0 }, data: { stepKind: 'thought' } }],
          edges: [{ id: 'link', source: id, target: 'peer', customEdge: true, data: { edgeRole: 'provenance' } }],
        },
      };
      const before = structuredClone(snapshot);
      const decoded = decodeGraph(JSON.stringify(snapshot));
      assert.ok(decoded);
      const node = decoded.nodes[0]!;
      assert.equal(node.data.kind, 'thought');
      assert.equal(node.data.question, '既有问题');
      assert.equal(node.data.response, '既有正文');
      assert.equal(node.data.summary, '既有摘要');
      assert.equal(Object.hasOwn(node.data, 'writingTrilogy'), false);
      node.position.x = 99;
      const saved = encodeGraph(decoded, decoded);
      const stored = (saved.state as typeof snapshot.state).nodes[0]!;
      assert.equal(Object.hasOwn(stored.data, 'writingTrilogy'), false);
      assert.equal(stored.position.x, 99);
      assert.equal(stored.data.question, '既有问题');
      assert.equal(stored.data.response, '既有正文');
      assert.equal(stored.data.summary, '既有摘要');
      assert.deepEqual(stored.data.unknownExtension, { keep: [1, 2] });
      assert.deepEqual(stored.customNode, { keep: true });
      assert.equal((saved.state as typeof snapshot.state).edges[0].customEdge, true);
      assert.equal(saved.customEnvelope, 'keep');
      assert.equal(decodeGraph(saved)!.nodes[0]!.data.kind, 'thought');
      assert.deepEqual(snapshot, before);
    });
  }
}
