import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeGraph, encodeGraph } from './model.ts';

const retiredFields = ['chiefOfStaff', 'periodicLoop', 'factoryPipeline'];

for (const field of retiredFields) {
  for (const payload of [{ status: 'running' }, null, 'damaged legacy state']) {
    test(`stored ${field} node becomes a thought node without losing text or unknown data (${JSON.stringify(payload)})`, () => {
      const snapshot = {
        version: 7,
        customEnvelope: 'keep',
        state: {
          nodes: [{
            id: 'legacy-node',
            type: 'thought',
            position: { x: 12, y: 34 },
            customNode: { keep: true },
            data: {
              stepKind: 'frame',
              [field]: payload,
              title: '既有标题',
              responses: ['既有正文'],
              summaries: ['既有摘要'],
              unknownExtension: { keep: [1, 2] },
            },
          }],
          edges: [],
        },
      };
      const before = structuredClone(snapshot);
      const decoded = decodeGraph(JSON.stringify(snapshot));
      assert.ok(decoded);
      const node = decoded.nodes[0]!;
      assert.equal(node.data.kind, 'thought');
      assert.equal(node.data.question, '既有标题');
      assert.equal(node.data.response, '既有正文');
      assert.equal(node.data.summary, '既有摘要');
      for (const key of retiredFields) assert.equal(Object.hasOwn(node.data, key), false);
      node.position.x = 99;
      const saved = encodeGraph(decoded, decoded);
      const stored = (saved.state as typeof snapshot.state).nodes[0]!;
      for (const key of retiredFields) assert.equal(Object.hasOwn(stored.data, key), false);
      assert.equal(stored.data.title, '既有标题');
      assert.deepEqual(stored.data.responses, ['既有正文']);
      assert.deepEqual(stored.data.unknownExtension, { keep: [1, 2] });
      assert.deepEqual(stored.customNode, { keep: true });
      assert.equal(saved.customEnvelope, 'keep');
      assert.equal(decodeGraph(saved)!.nodes[0]!.data.kind, 'thought');
      assert.deepEqual(snapshot, before);
    });
  }
}
