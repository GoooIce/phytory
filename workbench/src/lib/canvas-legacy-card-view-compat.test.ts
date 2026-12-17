import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeGraph, encodeGraph } from './model.ts';
import { encodeProjectMutation } from './graph-storage.ts';

test('legacy canvas snapshots containing data.cardInteractiveView deserialize safely without crashing and strip retired field on re-encode', () => {
  const legacyRaw = {
    state: {
      nodes: [
        {
          id: 'thought-legacy-valid',
          position: { x: 100, y: 120 },
          data: {
            kind: 'thought',
            question: '对比方法 A 和 B',
            response: '方法 A 准确率 0.92，方法 B 准确率 0.88。',
            displayTitle: '对比：方法 A 与 B 指标',
            dshTurnState: 'completed',
            cardInteractiveView: {
              version: 1,
              mode: 'interactive',
              responseFingerprint: 'v1:42:deadbeef12345678',
              selectedBlocks: [{ blockId: 'B0', widgetKind: 'option_matrix' }],
              driver: 'decisions',
              decidedAt: '2026-11-01T10:00:00Z',
              localState: { selectedOptionByBlock: { B0: 'A' } },
            },
          },
        },
        {
          id: 'thought-legacy-malformed',
          position: { x: 560, y: 120 },
          data: {
            kind: 'thought',
            question: '异常快照测试',
            response: '正常回答文本',
            cardInteractiveView: {
              version: 99,
              selectedBlocks: 'corrupted-not-array',
              nested: { evil: true },
            },
          },
        },
      ],
      edges: [],
    },
  };

  const decoded = decodeGraph(legacyRaw);
  assert.ok(decoded !== null, 'legacy snapshot with cardInteractiveView must decode safely');
  assert.equal(decoded.nodes.length, 2);

  const n1 = decoded.nodes.find((n) => n.id === 'thought-legacy-valid')!;
  const n2 = decoded.nodes.find((n) => n.id === 'thought-legacy-malformed')!;
  assert.equal(n1.data.question, '对比方法 A 和 B');
  assert.equal(n1.data.response, '方法 A 准确率 0.92，方法 B 准确率 0.88。');
  assert.equal(n1.data.displayTitle, '对比：方法 A 与 B 指标');
  assert.equal('cardInteractiveView' in n1.data, false);
  assert.equal(n2.data.response, '正常回答文本');
  assert.equal('cardInteractiveView' in n2.data, false);

  const reencoded = encodeGraph({ nodes: decoded.nodes, edges: decoded.edges }, decoded) as {
    state: { nodes: Array<{ id: string; data: Record<string, unknown> }> };
  };
  for (const row of reencoded.state.nodes) {
    assert.equal('cardInteractiveView' in row.data, false);
  }

  // Mutating an unrelated field via encodeProjectMutation preserves snapshot integrity without throwing
  const updated = decoded.nodes.map((node) => (
    node.id === 'thought-legacy-valid'
      ? { ...node, data: { ...node.data, displayTitle: '更新：方法 A 与 B 指标' } }
      : node
  ));
  const mutated = encodeProjectMutation({ source: 'project', nodes: updated, edges: decoded.edges }, decoded) as {
    state: { nodes: Array<{ id: string; data: Record<string, unknown> }> };
  };
  const mutatedValid = mutated.state.nodes.find((row) => row.id === 'thought-legacy-valid')!;
  assert.equal(mutatedValid.data.displayTitle, '更新：方法 A 与 B 指标');
});
