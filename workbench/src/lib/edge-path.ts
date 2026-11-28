// Deterministic edge routing. The canvas grammar is horizontal flow with
// vertical chains: structural edges leave a card's bottom and enter the next
// card's top; reference edges leave/enter the sides. When a hand-placed card
// sits to the left of its parent, the side anchors mirror so the line does not
// loop around the source. No obstacle scan: W1 measures the 50-node drag with
// a constant-time route per edge.
//
// Positions are the string values React Flow uses, kept local so this module
// has no runtime dependency on the React package (the pure tests import it).

import { nodeCenter, nodeRect } from './graph.ts';
import type { WorkbenchNode } from './model.ts';

export type EdgePosition = 'left' | 'right' | 'top' | 'bottom';

export interface RoutedPath {
  path: string;
  labelX: number;
  labelY: number;
  mirrored: boolean;
}

interface Point { x: number; y: number }

function cubicAt(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

export interface RouteInput {
  sourceX: number;
  sourceY: number;
  sourcePosition?: EdgePosition;
  targetX: number;
  targetY: number;
  targetPosition?: EdgePosition;
  source?: WorkbenchNode;
  target?: WorkbenchNode;
}

export function routeEdge(input: RouteInput): RoutedPath {
  let { sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition } = input;
  let mirrored = false;

  if (sourcePosition === 'right' && targetPosition === 'left' && input.source && input.target) {
    const sourceCenter = nodeCenter(input.source);
    const targetCenter = nodeCenter(input.target);
    if (targetCenter.x < sourceCenter.x) {
      const sourceRect = nodeRect(input.source);
      const targetRect = nodeRect(input.target);
      sourceX = sourceRect.x;
      targetX = targetRect.x + targetRect.width;
      sourcePosition = 'left';
      targetPosition = 'right';
      mirrored = true;
    }
  }

  const distance = Math.hypot(targetX - sourceX, targetY - sourceY);
  const vertical = sourcePosition === 'bottom' || targetPosition === 'top';
  const offset = Math.min(Math.max(distance * (vertical ? 0.45 : 0.5), 32), 220);

  let c1: Point;
  let c2: Point;
  if (vertical) {
    c1 = { x: sourceX, y: sourceY + offset };
    c2 = { x: targetX, y: targetY - offset };
  } else {
    const sourceSign = sourcePosition === 'left' ? -1 : 1;
    const targetSign = targetPosition === 'right' ? 1 : -1;
    c1 = { x: sourceX + sourceSign * offset, y: sourceY };
    c2 = { x: targetX + targetSign * offset, y: targetY };
  }

  const mid = cubicAt(
    { x: sourceX, y: sourceY },
    c1,
    c2,
    { x: targetX, y: targetY },
    0.5,
  );
  return {
    path: `M ${sourceX} ${sourceY} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${targetX} ${targetY}`,
    labelX: mid.x,
    labelY: mid.y,
    mirrored,
  };
}
