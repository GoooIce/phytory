import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeEdge } from './edge-path.ts';
import { corpusGraph } from './corpus.ts';

test('a vertical structural edge starts and ends on its anchors', () => {
  const routed = routeEdge({
    sourceX: 100,
    sourceY: 200,
    sourcePosition: 'bottom' as const,
    targetX: 140,
    targetY: 500,
    targetPosition: 'top' as const,
    source: corpusGraph('three-node').nodes[0],
    target: corpusGraph('three-node').nodes[1],
  });
  assert.match(routed.path, /^M 100 200 C /);
  assert.match(routed.path, / 140 500$/);
  assert.equal(routed.mirrored, false);
  assert.ok(routed.labelX > 0 && routed.labelY > 200);
});

test('a horizontal reference edge mirrors when the target sits left', () => {
  const graph = corpusGraph('three-node');
  const source = graph.nodes[0];
  const target = { ...graph.nodes[1], position: { x: -600, y: 0 } };
  const routed = routeEdge({
    sourceX: 520,
    sourceY: 100,
    sourcePosition: 'right' as const,
    targetX: 0,
    targetY: 100,
    targetPosition: 'left' as const,
    source,
    target,
  });
  assert.equal(routed.mirrored, true);
  assert.match(routed.path, /^M 0 100 C /);
});

test('routing is deterministic for the same input', () => {
  const graph = corpusGraph('three-node');
  const input = {
    sourceX: 1,
    sourceY: 2,
    sourcePosition: 'bottom' as const,
    targetX: 3,
    targetY: 4,
    targetPosition: 'top' as const,
    source: graph.nodes[0],
    target: graph.nodes[1],
  };
  assert.deepEqual(routeEdge(input), routeEdge(input));
});
