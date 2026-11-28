import assert from 'node:assert/strict';
import test from 'node:test';
import { corpusGraph } from './corpus.ts';
import { encodeReadOnlyHash, readOnlyGraphFromHash } from './readonly-link.ts';

const graph = corpusGraph('three-node');

test('a read-only hash round-trips nodes, edges and highlights', () => {
  const hash = encodeReadOnlyHash(graph.nodes, graph.edges);
  assert.match(hash, /^#td-view=/);
  const decoded = readOnlyGraphFromHash(hash);
  assert.ok(decoded);
  assert.deepEqual(decoded.nodes.map((node) => node.id), graph.nodes.map((node) => node.id));
  assert.deepEqual(decoded.edges.map((edge) => edge.id), graph.edges.map((edge) => edge.id));
  assert.equal(decoded.nodes[0].data.highlightCount, graph.nodes[0].data.highlightCount);
});

test('missing, malformed and non-share hashes are rejected', () => {
  assert.equal(readOnlyGraphFromHash(''), null);
  assert.equal(readOnlyGraphFromHash('#view=abc'), null);
  assert.equal(readOnlyGraphFromHash('#td-view=not-base64!'), null);
});
