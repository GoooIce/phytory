import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeGraph, encodeGraph } from './model.ts';

for (const payload of [{ title: '旧工作区', assembledHtml: '<p>旧报告</p>' }, null, 'damaged state']) {
  test(`retired workspace metadata stays inert and round-trips with canvas edits (${JSON.stringify(payload)})`, () => {
    const legacy = {
      archAudit: payload,
      sandboxPin: payload,
      learningTrack: payload,
      learningTrackSlug: 'legacy-track',
      teachActiveTargetPath: 'lesson.html',
      teachPendingQuiz: payload,
    };
    const snapshot = {
      version: 7,
      customEnvelope: 'keep',
      state: {
        nodes: [{
          id: 'legacy-workspace', position: { x: 12, y: 34 }, customNode: { keep: true },
          data: {
            stepKind: 'legacy-workspace', ...legacy,
            question: '既有问题', response: '既有正文', summary: '既有摘要',
            unknownExtension: { keep: [1, 2] },
          },
        }, { id: 'peer', position: { x: 0, y: 0 }, data: { stepKind: 'thought' } }],
        edges: [{ id: 'link', source: 'legacy-workspace', target: 'peer', customEdge: true, data: { edgeRole: 'provenance' } }],
      },
    };
    const original = structuredClone(snapshot);
    const decoded = decodeGraph(JSON.stringify(snapshot));
    assert.ok(decoded);
    const node = decoded.nodes[0]!;
    assert.equal(node.data.kind, 'thought');
    assert.equal(node.data.question, '既有问题');
    assert.equal(node.data.response, '既有正文');
    assert.equal(node.data.summary, '既有摘要');
    for (const key of Object.keys(legacy)) assert.equal(Object.hasOwn(node.data, key), false);
    node.position.x = 99;
    node.data.isCollapsed = true;
    const saved = encodeGraph(decoded, decoded);
    const stored = (saved.state as typeof snapshot.state).nodes[0]!;
    assert.equal(stored.position.x, 99);
    assert.equal((stored.data as Record<string, unknown>).isCollapsed, true);
    for (const [key, value] of Object.entries(legacy)) {
      assert.deepEqual((stored.data as Record<string, unknown>)[key], value);
    }
    assert.deepEqual((stored.data as Record<string, unknown>).unknownExtension, { keep: [1, 2] });
    assert.deepEqual(stored.customNode, { keep: true });
    assert.equal((saved.state as typeof snapshot.state).edges[0]!.customEdge, true);
    assert.equal(saved.customEnvelope, 'keep');
    assert.equal(decodeGraph(saved)!.nodes[0]!.data.kind, 'thought');
    assert.deepEqual(snapshot, original);
  });
}
