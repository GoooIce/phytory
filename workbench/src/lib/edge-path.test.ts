import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeArrowMarkerSize,
  computeEdgePath,
  computeEdgeStrokeWidth,
  routeEdge,
  type MeasuredRect,
} from './edge-path.ts';
import { corpusGraph } from './corpus.ts';

function rect(left: number, top: number, width: number, height: number): MeasuredRect {
  return { left, right: left + width, top, bottom: top + height, height };
}

test('continuous screen-pixel edge stroke stays near 1.7-1.8px across 0.25-2.0 without tier jumps', () => {
  assert.equal(computeEdgeStrokeWidth(0.25), 6.8);
  assert.equal(computeEdgeStrokeWidth(0.1), 6.8);
  assert.ok(Math.abs(computeEdgeStrokeWidth(0.5) - 3.4) < 1e-6);
  assert.ok(Math.abs(computeEdgeStrokeWidth(0.75) - 1.7 / 0.75) < 1e-6);
  assert.ok(Math.abs(computeEdgeStrokeWidth(0.85) - 1.7 / 0.85) < 1e-6);
  assert.equal(computeEdgeStrokeWidth(1.0), 1.7);
  assert.equal(computeEdgeStrokeWidth(2.0), 0.9);
  assert.equal(computeEdgeStrokeWidth(4.0), 0.9);

  // Screen-space visual thickness stays within 1.5-2.0px across entire [0.25, 2.0] range
  for (const z of [0.25, 0.35, 0.5, 0.74, 0.75, 0.8, 0.85, 0.86, 1.0, 1.5, 2.0]) {
    const screenPx = computeEdgeStrokeWidth(z) * z;
    assert.ok(screenPx >= 1.5 && screenPx <= 2.0, `Expected screen stroke in [1.5, 2.0] at z=${z}, got ${screenPx}`);
  }

  // No tier-step jump across 0.75 or 0.85 boundaries
  assert.ok(Math.abs(computeEdgeStrokeWidth(0.74) - computeEdgeStrokeWidth(0.76)) < 0.08);
  assert.ok(Math.abs(computeEdgeStrokeWidth(0.84) - computeEdgeStrokeWidth(0.86)) < 0.06);
});

test('userSpaceOnUse arrow marker size applies bounded inverse-zoom compensation in [10, 22]', () => {
  assert.equal(computeArrowMarkerSize(2.0), 10);
  assert.equal(computeArrowMarkerSize(1.5), 10);
  assert.equal(computeArrowMarkerSize(1.0), 10);
  assert.equal(computeArrowMarkerSize(0.5), 20);
  assert.equal(computeArrowMarkerSize(0.4), 22);
  assert.equal(computeArrowMarkerSize(0.25), 22);
  assert.equal(computeArrowMarkerSize(0.1), 22);

  // Selected arrow stays modestly larger (+2) while remaining bounded
  assert.equal(computeArrowMarkerSize(1.0, true), 12);
  assert.equal(computeArrowMarkerSize(0.25, true), 24);
});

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

test('forward horizontal edge uses single cubic bezier from right midpoint to left midpoint', () => {
  const sourceRect = rect(100, 100, 408, 120); // right=508, midY=160
  const targetRect = rect(640, 140, 408, 100); // left=640, midY=190
  const routed = computeEdgePath(sourceRect, targetRect);
  assert.equal(routed.isMirror, false);
  assert.equal(routed.d, 'M 508 160 C 574 160, 574 190, 640 190');
  assert.equal(routed.labelX, 574);
  assert.equal(routed.labelY, 175);
});

test('diagonal mirror wrap-around prefers horizontal inter-row gap corridor when vertical gap > 24px (target below source)', () => {
  const sourceRect = rect(600, 100, 408, 100); // bottom=200, right=1008, midY=150
  const targetRect = rect(100, 280, 408, 100); // top=280 (gap=80 > 24), left=100, midY=330
  const routed = routeEdge({
    sourceX: sourceRect.right,
    sourceY: sourceRect.top + sourceRect.height / 2,
    sourcePosition: 'right',
    targetX: targetRect.left,
    targetY: targetRect.top + targetRect.height / 2,
    targetPosition: 'left',
    sourceRect,
    targetRect,
  });
  assert.equal(routed.mirrored, true);
  // Corridor must sit strictly inside the inter-row gap (200..280), centered at 240
  assert.equal(routed.labelY, 240);
  assert.ok(routed.labelY > sourceRect.bottom && routed.labelY < targetRect.top);
  // Path starts at source right midpoint and ends at target left midpoint (never flips handles)
  assert.match(routed.path, /^M 1008 150 C /);
  assert.match(routed.path, / 100 330$/);
  // Uses two cubic segments through corridorY=240
  assert.equal((routed.path.match(/\bC\b/g) ?? []).length, 2);
});

test('diagonal mirror wrap-around prefers horizontal inter-row gap corridor when source sits below target (gap > 24px)', () => {
  const sourceRect = rect(600, 320, 408, 100); // top=320, right=1008, midY=370
  const targetRect = rect(100, 100, 408, 120); // bottom=220 (gap=100 > 24), left=100, midY=160
  const routed = routeEdge({
    sourceX: sourceRect.right,
    sourceY: sourceRect.top + sourceRect.height / 2,
    sourcePosition: 'right',
    targetX: targetRect.left,
    targetY: targetRect.top + targetRect.height / 2,
    targetPosition: 'left',
    sourceRect,
    targetRect,
  });
  assert.equal(routed.mirrored, true);
  assert.equal(routed.labelY, 270); // (220 + 320) / 2
  assert.ok(routed.labelY > targetRect.bottom && routed.labelY < sourceRect.top);
  assert.match(routed.path, /^M 1008 370 C /);
  assert.match(routed.path, / 100 160$/);
});

test('same-row or vertically overlapping mirror wrap-around routes outside outer measured top/bottom bounds', () => {
  // Overlapping vertically with ty <= sy -> routes above min(top) - 30
  const sourceA = rect(600, 200, 408, 140); // top=200, bottom=340, midY=270
  const targetA = rect(100, 180, 408, 140); // top=180, bottom=320, midY=250 (ty <= sy)
  const routedAbove = computeEdgePath(sourceA, targetA);
  assert.equal(routedAbove.isMirror, true);
  assert.equal(routedAbove.labelY, 150); // min(200, 180) - 30
  assert.ok(routedAbove.labelY < Math.min(sourceA.top, targetA.top));

  // Overlapping vertically (gap <= 24px) with ty > sy -> routes below max(bottom) + 30
  const sourceB = rect(600, 100, 408, 140); // top=100, bottom=240, midY=170
  const targetB = rect(100, 260, 408, 140); // top=260 (gap=20 <= 24), bottom=400, midY=330 (ty > sy)
  const routedBelow = computeEdgePath(sourceB, targetB);
  assert.equal(routedBelow.isMirror, true);
  assert.equal(routedBelow.labelY, 430); // max(240, 400) + 30
  assert.ok(routedBelow.labelY > Math.max(sourceB.bottom, targetB.bottom));
});

test('measured rects govern corridor routing even when node fallback heights differ (work vs overview)', () => {
  const graph = corpusGraph('three-node');
  const source = { ...graph.nodes[0], position: { x: 600, y: 100 } };
  const target = { ...graph.nodes[1], position: { x: 100, y: 240 } };
  // In work tier default height is 260 (overlapping), but in overview measured height is 90 (gap = 50 > 24)
  const sourceOverviewRect = rect(600, 100, 408, 90); // bottom=190
  const targetOverviewRect = rect(100, 240, 408, 90); // top=240
  const routed = routeEdge({
    sourceX: sourceOverviewRect.right,
    sourceY: 145,
    sourcePosition: 'right',
    targetX: targetOverviewRect.left,
    targetY: 285,
    targetPosition: 'left',
    source,
    target,
    sourceRect: sourceOverviewRect,
    targetRect: targetOverviewRect,
  });
  assert.equal(routed.mirrored, true);
  assert.equal(routed.labelY, 215); // (190 + 240) / 2 -> cleanly threads overview inter-row gap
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
