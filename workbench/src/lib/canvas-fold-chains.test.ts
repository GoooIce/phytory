import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeGraph } from './model.ts';
import { collectFoldableChains } from './canvas-fold-chains.ts';

test('collectFoldableChains collapses linear interior answered chain of length >= 2 and respects selection/expansion/excerpts', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'r1', data: { question: 'Q1', response: 'A1' } },
      { id: 'r2', data: { question: 'Q2', response: 'A2' } },
      { id: 'r3', data: { question: 'Q3', response: 'A3' } },
      { id: 'r4', data: { question: 'Q4', response: 'A4' } },
    ],
    edges: [
      { id: 'e1', source: 'r1', target: 'r2', data: {} },
      { id: 'e2', source: 'r2', target: 'r3', data: {} },
      { id: 'e3', source: 'r3', target: 'r4', data: {} },
    ],
  })!;

  assert.deepEqual(collectFoldableChains(graph.nodes, graph.edges, new Set(), null), [['r2', 'r3']]);
  assert.deepEqual(collectFoldableChains(graph.nodes, graph.edges, new Set(), 'r2'), []);
  assert.deepEqual(collectFoldableChains(graph.nodes, graph.edges, new Set(['r2', 'r3']), null), []);
});
