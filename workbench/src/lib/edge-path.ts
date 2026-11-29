// Deterministic edge routing and zoom-invariant stroke/arrow metrics.
// Horizontal left-to-right flow connects a card's right boundary midpoint to
// the target card's left boundary midpoint. When the target sits to the left of
// the source (mirror wrap-around), routing uses real measured bounding rects:
//   1) Prefer the horizontal inter-row gap corridor when vertical gap > 24px.
//   2) Otherwise bypass outside the measured top/bottom outer bounds.
// No global obstacle scan: constant-time route per edge during drag.
//
// Positions are the string values React Flow uses, kept local so this module
// has no runtime dependency on the React package (the pure tests import it).

import { nodeRect } from './graph.ts';
import type { WorkbenchNode } from './model.ts';
import { clampZoom } from './zoom.ts';

export type EdgePosition = 'left' | 'right' | 'top' | 'bottom';

export interface MeasuredRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  height: number;
}

export interface ComputedEdgePath {
  d: string;
  isMirror: boolean;
  labelX: number;
  labelY: number;
  corridorY?: number;
}

export interface RoutedPath {
  path: string;
  labelX: number;
  labelY: number;
  mirrored: boolean;
  corridorY?: number;
}

interface Point { x: number; y: number }

const MIRROR_THRESHOLD_PX = 24;
const ROW_GAP_THRESHOLD_PX = 24;
const MIRROR_PAD_X = 42;
const MIRROR_PAD_Y = 30;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Continuous screen-pixel edge stroke compensation across zoom ∈ [0.25, 2.0].
 * Maintains ~1.7–1.8px visual screen thickness without tier-step jumps.
 */
export function computeEdgeStrokeWidth(zoom: number): number {
  const z = Number.isFinite(zoom) && zoom > 0 ? clampZoom(zoom) : 1;
  return clamp(1.7 / z, 0.9, 6.8);
}

/**
 * Bounded inverse-zoom sizing for SVG <marker markerUnits="userSpaceOnUse">.
 * Keeps arrows legible at zoom=0.25 (~5.5px screen) without strokeWidth bloat.
 */
export function computeArrowMarkerSize(zoom: number, selected = false): number {
  const z = Number.isFinite(zoom) && zoom > 0 ? clampZoom(zoom) : 1;
  const base = Number(clamp(10 / z, 10, 22).toFixed(1));
  return selected ? base + 2 : base;
}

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

function toMeasuredRect(node: WorkbenchNode): MeasuredRect {
  const rect = nodeRect(node);
  return {
    left: rect.x,
    right: rect.x + rect.width,
    top: rect.y,
    bottom: rect.y + rect.height,
    height: rect.height,
  };
}

function mirrorWrapAround(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  sourceRect: MeasuredRect,
  targetRect: MeasuredRect,
): ComputedEdgePath {
  let corridorY: number;
  if (targetRect.top > sourceRect.bottom + ROW_GAP_THRESHOLD_PX) {
    corridorY = (sourceRect.bottom + targetRect.top) / 2;
  } else if (sourceRect.top > targetRect.bottom + ROW_GAP_THRESHOLD_PX) {
    corridorY = (targetRect.bottom + sourceRect.top) / 2;
  } else {
    corridorY = ty <= sy
      ? Math.min(sourceRect.top, targetRect.top) - MIRROR_PAD_Y
      : Math.max(sourceRect.bottom, targetRect.bottom) + MIRROR_PAD_Y;
  }

  const c1x = sx + MIRROR_PAD_X;
  const c2x = tx - MIRROR_PAD_X;
  const midX = (c1x + c2x) / 2;
  return {
    d: [
      `M ${sx} ${sy}`,
      `C ${sx + MIRROR_PAD_X * 1.25} ${sy}, ${c1x} ${corridorY}, ${midX} ${corridorY}`,
      `C ${c2x} ${corridorY}, ${tx - MIRROR_PAD_X * 1.25} ${ty}, ${tx} ${ty}`,
    ].join(' '),
    isMirror: true,
    labelX: midX,
    labelY: corridorY,
    corridorY,
  };
}

export function computeEdgePath(sourceRect: MeasuredRect, targetRect: MeasuredRect): ComputedEdgePath {
  const sx = sourceRect.right;
  const sy = sourceRect.top + sourceRect.height / 2;
  const tx = targetRect.left;
  const ty = targetRect.top + targetRect.height / 2;

  if (tx < sx - MIRROR_THRESHOLD_PX) {
    return mirrorWrapAround(sx, sy, tx, ty, sourceRect, targetRect);
  }

  const offset = clamp(Math.abs(tx - sx) * 0.5, 32, 220);
  return {
    d: `M ${sx} ${sy} C ${sx + offset} ${sy}, ${tx - offset} ${ty}, ${tx} ${ty}`,
    isMirror: false,
    labelX: (sx + tx) / 2,
    labelY: (sy + ty) / 2,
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
  sourceRect?: MeasuredRect;
  targetRect?: MeasuredRect;
}

export function routeEdge(input: RouteInput): RoutedPath {
  const { sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition } = input;
  const vertical = sourcePosition === 'bottom' || targetPosition === 'top';

  if (!vertical && (sourcePosition ?? 'right') === 'right' && (targetPosition ?? 'left') === 'left') {
    if (targetX < sourceX - MIRROR_THRESHOLD_PX) {
      const sRect = input.sourceRect
        ?? (input.source ? toMeasuredRect(input.source) : { left: sourceX, right: sourceX, top: sourceY, bottom: sourceY, height: 0 });
      const tRect = input.targetRect
        ?? (input.target ? toMeasuredRect(input.target) : { left: targetX, right: targetX, top: targetY, bottom: targetY, height: 0 });
      const wrapped = mirrorWrapAround(sourceX, sourceY, targetX, targetY, sRect, tRect);
      return {
        path: wrapped.d,
        labelX: wrapped.labelX,
        labelY: wrapped.labelY,
        mirrored: true,
        corridorY: wrapped.corridorY,
      };
    }

    const offset = clamp(Math.abs(targetX - sourceX) * 0.5, 32, 220);
    return {
      path: `M ${sourceX} ${sourceY} C ${sourceX + offset} ${sourceY}, ${targetX - offset} ${targetY}, ${targetX} ${targetY}`,
      labelX: (sourceX + targetX) / 2,
      labelY: (sourceY + targetY) / 2,
      mirrored: false,
    };
  }

  const distance = Math.hypot(targetX - sourceX, targetY - sourceY);
  const offset = clamp(distance * (vertical ? 0.45 : 0.5), 32, 220);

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
    mirrored: false,
  };
}
