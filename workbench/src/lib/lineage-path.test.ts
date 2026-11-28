import assert from 'node:assert/strict';
import test from 'node:test';
import { collectLineagePath, isDerivationEdge } from './lineage-path.ts';

test('collectLineagePath collects both ancestors and descendants while excluding unrelated branches', () => {
  const edges = [
    { id: 'e1', source: 'pdf', target: 'excerpt' },
    { id: 'e2', source: 'excerpt', target: 'q1' },
    { id: 'e3', source: 'q1', target: 'q2' },
    { id: 'e4', source: 'other-root', target: 'other-leaf' },
    { id: 'e5', source: 'pdf', target: 'sibling-excerpt' },
  ];
  const lineage = collectLineagePath('q1', edges);
  assert.deepEqual([...lineage.nodeIds].sort(), ['excerpt', 'pdf', 'q1', 'q2']);
  assert.deepEqual([...lineage.edgeIds].sort(), ['e1', 'e2', 'e3']);
});

test('collectLineagePath returns empty sets when no node is selected', () => {
  const lineage = collectLineagePath(null, [{ id: 'e1', source: 'a', target: 'b' }]);
  assert.equal(lineage.nodeIds.size, 0);
  assert.equal(lineage.edgeIds.size, 0);
});

test('isDerivationEdge detects excerpt source links and explicit derivation kind', () => {
  const nodes = [
    { id: 'pdf', data: {} as never },
    { id: 'clip', data: { researchExcerpt: { sourceNodeId: 'pdf' } } as never },
    { id: 'q1', data: {} as never },
  ];
  assert.equal(isDerivationEdge({ source: 'pdf', target: 'clip', data: {} }, nodes), true);
  assert.equal(isDerivationEdge({ source: 'clip', target: 'q1', data: {} }, nodes), false);
  assert.equal(isDerivationEdge({ source: 'pdf', target: 'q1', data: { kind: 'derivation' } }, nodes), true);
});
