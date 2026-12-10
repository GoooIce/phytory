// Horizontal left-to-right tree layout for the workbench canvas (ADR 0035).
// Matches the Left (target) / Right (source) handles on every card so edges
// flow smoothly left -> right without S-bend spaghetti routing:
//   - content nodes and frames are user-arranged material; autoLayout never
//     moves them and their edges do not pull them;
//   - depth grows along X (left -> right); the first non-explore child
//     continues horizontally on its parent's row;
//   - sibling branches and explore branches stack vertically downward in the
//     next depth column;
//   - a merge sits to the right of its rightmost structural parent;
//   - collisions inside a depth column push the lower node (and its
//     descendants) downward along Y until clear.

import {
  COLLAPSED_HEIGHT,
  CONTENT_WIDTH,
  NODE_WIDTH,
  frameMembers,
  isFrameNode,
  nodeHeight,
  nodeRect,
  nodeWidth,
  type Rect,
} from './graph.ts';
import {
  isContentKind as isContent,
  isContextEdge,
  isStructuralEdge,
  type WorkbenchEdge,
  type WorkbenchNode,
} from './model.ts';

const H_GAP = 96;
const V_GAP = 48;
const V_PAD = 28;
const COLUMN_STEP = NODE_WIDTH + H_GAP;
const PENDING_ANSWER_HEIGHT = 280;
// The scrollable 300 px material body plus its header and outer padding.
const UNMEASURED_MATERIAL_HEIGHT = 360;
const FRAME_REFIT_PAD_X = 28;
const FRAME_REFIT_PAD_TOP = 64;
const FRAME_REFIT_PAD_BOTTOM = 28;
const FRAME_MIN_WIDTH = 280;
const FRAME_MIN_HEIGHT = 180;

function isRefittableFreeFrame(node: WorkbenchNode): boolean {
  return isFrameNode(node)
    && node.data.frameCarry === true
    && !node.data.phytoryRegion
    && !node.data.phytoryRegionId;
}

/** Refit `frameCarry` free frames (never truth-projected regions) around their moved members. */
function refitCarryFreeFrames(
  preLayoutNodes: WorkbenchNode[],
  postLayoutNodes: WorkbenchNode[],
  measurements?: CardMeasurements,
): WorkbenchNode[] {
  const freeFrames = preLayoutNodes.filter(isRefittableFreeFrame);
  if (freeFrames.length === 0) return postLayoutNodes;

  const preById = new Map(preLayoutNodes.map((node) => [node.id, node]));
  const postById = new Map(postLayoutNodes.map((node) => [node.id, node]));
  const preMembers = new Map<string, string[]>(
    freeFrames.map((frame) => [frame.id, frameMembers(frame, preLayoutNodes).map((member) => member.id)]),
  );

  // Refit smaller (inner) frames before larger (outer) frames so nested free frames stay enclosed.
  const orderedFrames = [...freeFrames].sort((a, b) => {
    const rectA = nodeRect(a);
    const rectB = nodeRect(b);
    return (rectA.width * rectA.height) - (rectB.width * rectB.height);
  });

  let changed = false;
  for (const frame of orderedFrames) {
    const memberIds = preMembers.get(frame.id) ?? [];
    if (memberIds.length === 0) continue;
    const frameRect = nodeRect(frame);
    const anyMemberChangedOrSpills = memberIds.some((memberId) => {
      const before = preById.get(memberId);
      const after = postById.get(memberId);
      if (before === undefined || after === undefined) return false;
      if (
        before.position.x !== after.position.x
        || before.position.y !== after.position.y
        || before.width !== after.width
        || before.height !== after.height
      ) {
        return true;
      }
      if (isFrameNode(after) || isContent(after.data.kind)) return false;
      const w = effectiveWidth(after, measurements);
      const h = effectiveHeight(after, measurements);
      return (
        after.position.x < frameRect.x
        || after.position.y < frameRect.y + 40
        || after.position.x + w > frameRect.x + frameRect.width
        || after.position.y + h > frameRect.y + frameRect.height
      );
    });
    if (!anyMemberChangedOrSpills) continue;

    const memberRects: Rect[] = [];
    for (const memberId of memberIds) {
      const after = postById.get(memberId);
      if (after === undefined) continue;
      memberRects.push({
        x: after.position.x,
        y: after.position.y,
        width: effectiveWidth(after, measurements),
        height: effectiveHeight(after, measurements),
      });
    }
    if (memberRects.length === 0) continue;

    const minX = Math.min(...memberRects.map((rect) => rect.x));
    const minY = Math.min(...memberRects.map((rect) => rect.y));
    const maxRight = Math.max(...memberRects.map((rect) => rect.x + rect.width));
    const maxBottom = Math.max(...memberRects.map((rect) => rect.y + rect.height));
    const nextX = Math.round(minX - FRAME_REFIT_PAD_X);
    const nextY = Math.round(minY - FRAME_REFIT_PAD_TOP);
    const nextWidth = Math.max(FRAME_MIN_WIDTH, Math.round(maxRight - minX + FRAME_REFIT_PAD_X * 2));
    const nextHeight = Math.max(FRAME_MIN_HEIGHT, Math.round(maxBottom - minY + FRAME_REFIT_PAD_TOP + FRAME_REFIT_PAD_BOTTOM));

    const current = postById.get(frame.id)!;
    if (
      current.position.x !== nextX
      || current.position.y !== nextY
      || current.width !== nextWidth
      || current.height !== nextHeight
    ) {
      postById.set(frame.id, {
        ...current,
        position: { x: nextX, y: nextY },
        width: nextWidth,
        height: nextHeight,
      });
      changed = true;
    }
  }

  return changed ? postLayoutNodes.map((node) => postById.get(node.id) ?? node) : postLayoutNodes;
}

export type CardSize = Pick<Rect, 'width' | 'height'>;
type CardMeasurements = Pick<WeakMap<WorkbenchNode['data'], CardSize>, 'get'>;

function effectiveWidth(node: WorkbenchNode, measurements?: CardMeasurements): number {
  const measured = measurements?.get(node.data)?.width;
  if (measured !== undefined && measured > 0) return measured;
  return nodeWidth(node);
}

function effectiveHeight(node: WorkbenchNode, measurements?: CardMeasurements): number {
  if (isFrameNode(node)) return nodeHeight(node);
  const measured = measurements?.get(node.data)?.height;
  if (measured !== undefined && measured > 0) return measured;
  if (isContent(node.data.kind)) {
    return node.height !== undefined && node.height > 0 ? node.height : UNMEASURED_MATERIAL_HEIGHT;
  }
  if (node.height !== undefined && node.height > 0) return node.height;
  if (node.data.isCollapsed) return COLLAPSED_HEIGHT;
  return Math.max(nodeHeight(node), estimateHeight(node));
}

function estimateHeight(node: WorkbenchNode): number {
  if (node.height !== undefined && node.height > 0) return node.height;
  if (node.data.isCollapsed) return COLLAPSED_HEIGHT;
  const question = Math.min(120, 30 + node.data.question.length / 1.4);
  const response = node.data.response.length === 0
    ? 0
    : Math.min(280, 40 + node.data.response.length / 1.6);
  const materials = Math.min(120, node.data.attachmentNames.length * 28);
  return Math.max(180, Math.min(520, 118 + question + response + materials));
}

const edgeKey = (source: string, target: string) => `${source}\u0000${target}`;

function rectsOverlapStrict(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

/** Untangle only genuinely overlapping non-frame content cards with minimum downward shift. */
function untangleOverlappingContent(
  nodes: WorkbenchNode[],
  measurements?: CardMeasurements,
): Map<string, { x: number; y: number }> {
  const moved = new Map<string, { x: number; y: number }>();
  const contentNodes = nodes.filter((node) => !isFrameNode(node) && isContent(node.data.kind));
  if (contentNodes.length < 2) return moved;

  const boxOf = (node: WorkbenchNode): Rect => ({
    x: node.position.x,
    y: node.position.y,
    width: effectiveWidth(node, measurements),
    height: effectiveHeight(node, measurements),
  });

  // Identify nodes involved in at least one strict overlap; untouched cards stay fixed.
  const boxes = new Map(contentNodes.map((node) => [node.id, boxOf(node)]));
  const overlapping = new Set<string>();
  for (let i = 0; i < contentNodes.length; i += 1) {
    for (let j = i + 1; j < contentNodes.length; j += 1) {
      const a = boxes.get(contentNodes[i].id)!;
      const b = boxes.get(contentNodes[j].id)!;
      if (rectsOverlapStrict(a, b)) {
        overlapping.add(contentNodes[i].id);
        overlapping.add(contentNodes[j].id);
      }
    }
  }
  if (overlapping.size === 0) return moved;

  // Preserve visual reading order (top-to-bottom, left-to-right), shifting colliding cards downward.
  const ordered = contentNodes
    .filter((node) => overlapping.has(node.id))
    .sort((a, b) => (a.position.y - b.position.y) || (a.position.x - b.position.x));
  const placed: Rect[] = contentNodes
    .filter((node) => !overlapping.has(node.id))
    .map((node) => boxes.get(node.id)!);

  for (const node of ordered) {
    const rect = { ...boxes.get(node.id)! };
    let guard = 0;
    while (guard < ordered.length + placed.length + 4) {
      guard += 1;
      const collider = placed.find((other) => rectsOverlapStrict(rect, other));
      if (!collider) break;
      rect.y = Math.round(collider.y + collider.height + V_GAP);
    }
    placed.push(rect);
    if (rect.x !== node.position.x || rect.y !== node.position.y) {
      moved.set(node.id, { x: rect.x, y: rect.y });
    }
  }
  return moved;
}

/** Content and frames keep their position unless non-frame content cards strictly overlap. */
export function autoLayout(
  nodes: WorkbenchNode[],
  edges: WorkbenchEdge[],
  measurements?: CardMeasurements,
): WorkbenchNode[] {
  if (nodes.length === 0) return nodes;
  const untangledContent = untangleOverlappingContent(nodes, measurements);
  const effectiveNodes = untangledContent.size === 0
    ? nodes
    : nodes.map((node) => {
      const pos = untangledContent.get(node.id);
      return pos === undefined ? node : { ...node, position: pos };
    });
  const frozenIds = new Set(effectiveNodes.filter((node) => isFrameNode(node) || isContent(node.data.kind)).map((node) => node.id));
  const movable = effectiveNodes.filter((node) => !frozenIds.has(node.id));
  if (movable.length === 0) return refitCarryFreeFrames(nodes, effectiveNodes, measurements);

  const byId = new Map(effectiveNodes.map((node) => [node.id, node]));
  const liveEdges = edges.filter((edge) => !frozenIds.has(edge.source) && !frozenIds.has(edge.target));
  const structural = liveEdges.filter((edge) => edge.data.isCrossLink !== true && edge.data.isWatch !== true);
  const hasStructuralParent = new Set(structural.map((edge) => edge.target));
  for (const edge of liveEdges) {
    if (edge.data.isCrossLink === true && edge.data.isWatch !== true && !hasStructuralParent.has(edge.target)) {
      structural.push(edge);
      hasStructuralParent.add(edge.target);
    }
  }

  const targeted = new Set(structural.map((edge) => edge.target));
  const roots = movable.filter((node) => !targeted.has(node.id));
  const parents = new Map<string, string[]>();
  for (const edge of structural) {
    const list = parents.get(edge.target) ?? [];
    list.push(edge.source);
    parents.set(edge.target, list);
  }
  const children = new Map<string, string[]>();
  for (const edge of structural) {
    const list = children.get(edge.source) ?? [];
    list.push(edge.target);
    children.set(edge.source, list);
  }

  const explore = new Set(
    liveEdges
      .filter((edge) => edge.data.isBranchFromSelection === true)
      .map((edge) => edgeKey(edge.source, edge.target)),
  );
  const claimant = new Map<string, string>();
  for (const [child, list] of parents) {
    if (list.length < 2) continue;
    const continued = list.filter((parent) => !explore.has(edgeKey(parent, child)));
    claimant.set(child, (continued.length > 0 ? continued : list)[0]);
  }

  const classify = (nodeId: string) => {
    const list = (children.get(nodeId) ?? []).filter((child) => (claimant.get(child) ?? nodeId) === nodeId);
    const nonExplore = list.filter((child) => !explore.has(edgeKey(nodeId, child)));
    return {
      continuation: nonExplore[0] ?? null,
      branches: [...nonExplore.slice(1), ...list.filter((child) => explore.has(edgeKey(nodeId, child)))],
    };
  };

  // Assign horizontal depth (column along X): every child is strictly to the
  // right of all its structural parents.
  const depth = new Map<string, number>();
  for (const root of roots) depth.set(root.id, 0);
  for (let pass = 0; pass < movable.length + 2; pass += 1) {
    let changed = false;
    for (const node of movable) {
      const incoming = parents.get(node.id) ?? [];
      if (incoming.length === 0) {
        if (!depth.has(node.id)) {
          depth.set(node.id, 0);
          changed = true;
        }
        continue;
      }
      const parentDepths = incoming
        .map((parentId) => depth.get(parentId))
        .filter((value): value is number => value !== undefined);
      if (parentDepths.length === 0) continue;
      const targetDepth = Math.max(...parentDepths) + 1;
      const current = depth.get(node.id);
      if (current === undefined || current < targetDepth) {
        depth.set(node.id, targetDepth);
        changed = true;
      }
    }
    if (!changed) break;
  }
  for (const node of movable) {
    if (!depth.has(node.id)) depth.set(node.id, 0);
  }

  const widths = new Map(movable.map((node) => [node.id, effectiveWidth(node, measurements)]));
  const heights = new Map(movable.map((node) => [node.id, effectiveHeight(node, measurements)]));

  // Compute column X offsets using the widest card in each depth column so
  // even wider cards never overlap the next column.
  const maxDepth = Math.max(0, ...depth.values());
  const colMaxWidth = new Map<number, number>();
  for (const node of movable) {
    const col = depth.get(node.id) ?? 0;
    colMaxWidth.set(col, Math.max(colMaxWidth.get(col) ?? NODE_WIDTH, widths.get(node.id) ?? NODE_WIDTH));
  }
  const colX = new Map<number, number>();
  let cursorX = 0;
  for (let col = 0; col <= maxDepth; col += 1) {
    colX.set(col, cursorX);
    cursorX += (colMaxWidth.get(col) ?? NODE_WIDTH) + H_GAP;
  }

  // Anchor roots that have incoming frozen materials just to the right of them.
  const materialAnchors = new Map<string, { x: number; y: number }>();
  for (const root of roots) {
    const materials = edges
      .filter((edge) => edge.target === root.id && isContextEdge(edge) && frozenIds.has(edge.source))
      .map((edge) => byId.get(edge.source))
      .filter((node): node is WorkbenchNode => node !== undefined && node.data.kind !== 'frame');
    if (materials.length === 0) continue;
    const rightmost = Math.max(...materials.map((item) => item.position.x + effectiveWidth(item, measurements)));
    const topY = Math.min(...materials.map((item) => item.position.y));
    materialAnchors.set(root.id, { x: rightmost + H_GAP, y: topY });
  }
  const contentBoxes: Rect[] = effectiveNodes
    .filter((node) => !isFrameNode(node) && isContent(node.data.kind))
    .map((node) => ({
      x: node.position.x,
      y: node.position.y,
      width: effectiveWidth(node, measurements),
      height: effectiveHeight(node, measurements),
    }));

  // Assign vertical rows (Y) via subtree layout: continuation keeps parent's Y,
  // sibling branches stack cleanly downward without crossing.
  const positioned = new Map<string, { x: number; y: number }>();
  const subtreeBottom = new Map<string, number>();

  const placeTree = (nodeId: string, originY: number, baseXOffset: number): number => {
    if (positioned.has(nodeId)) {
      const existing = positioned.get(nodeId)!;
      return subtreeBottom.get(nodeId) ?? (existing.y + (heights.get(nodeId) ?? 180));
    }
    const col = depth.get(nodeId) ?? 0;
    const x = baseXOffset + (colX.get(col) ?? col * COLUMN_STEP);
    const h = heights.get(nodeId) ?? 180;
    positioned.set(nodeId, { x, y: originY });

    const { continuation, branches } = classify(nodeId);
    let bottom = originY + h;
    if (continuation !== null) {
      bottom = Math.max(bottom, placeTree(continuation, originY, baseXOffset));
    }
    let nextBranchY = bottom + V_GAP;
    for (const branch of branches) {
      const branchBottom = placeTree(branch, nextBranchY, baseXOffset);
      bottom = Math.max(bottom, branchBottom);
      nextBranchY = bottom + V_GAP;
    }
    subtreeBottom.set(nodeId, bottom);
    return bottom;
  };

  let rootCursorY = 0;
  for (const root of roots) {
    const anchor = materialAnchors.get(root.id);
    const startY = anchor ? Math.max(rootCursorY, anchor.y) : rootCursorY;
    let baseX = anchor ? anchor.x : 0;
    if (!anchor && contentBoxes.length > 0) {
      const rootW = widths.get(root.id) ?? NODE_WIDTH;
      const rootH = heights.get(root.id) ?? 180;
      for (let guard = 0; guard < contentBoxes.length + 1; guard += 1) {
        const overlappingContent = contentBoxes.filter((box) =>
          rectsOverlapStrict({ x: baseX, y: startY, width: rootW, height: rootH }, box));
        if (overlappingContent.length === 0) break;
        baseX = Math.max(...overlappingContent.map((box) => box.x + box.width)) + H_GAP;
      }
    }
    const bottom = placeTree(root.id, startY, baseX);
    rootCursorY = bottom + V_GAP + V_PAD;
  }

  // Place any unvisited merge/cycle nodes to the right of their parents.
  for (let guard = 0; guard < movable.length; guard += 1) {
    let progressed = false;
    for (const node of movable) {
      if (positioned.has(node.id)) continue;
      const placedParents = (parents.get(node.id) ?? []).filter((parent) => positioned.has(parent));
      if (placedParents.length === 0) continue;
      const rightEdge = Math.max(...placedParents.map((parent) => {
        const pos = positioned.get(parent)!;
        return pos.x + (widths.get(parent) ?? NODE_WIDTH);
      }));
      const avgY = placedParents.reduce((sum, parent) => sum + (positioned.get(parent)?.y ?? 0), 0) / placedParents.length;
      const col = depth.get(node.id) ?? 0;
      positioned.set(node.id, { x: Math.max(colX.get(col) ?? 0, rightEdge + H_GAP), y: Math.round(avgY) });
      progressed = true;
    }
    if (!progressed) break;
  }
  for (const node of movable) {
    if (!positioned.has(node.id)) {
      const col = depth.get(node.id) ?? 0;
      positioned.set(node.id, { x: colX.get(col) ?? col * COLUMN_STEP, y: rootCursorY });
      rootCursorY += (heights.get(node.id) ?? 180) + V_GAP;
    }
  }

  const descendants = new Map<string, string[]>();
  const collect = (nodeId: string, seen = new Set<string>()): string[] => {
    const cached = descendants.get(nodeId);
    if (cached !== undefined) return cached;
    const out: string[] = [];
    for (const child of children.get(nodeId) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      out.push(child, ...collect(child, seen));
    }
    descendants.set(nodeId, out);
    return out;
  };

  const claimedDescendantsCache = new Map<string, string[]>();
  const collectClaimed = (nodeId: string, seen = new Set<string>()): string[] => {
    const cached = claimedDescendantsCache.get(nodeId);
    if (cached !== undefined) return cached;
    const out: string[] = [];
    for (const child of children.get(nodeId) ?? []) {
      if ((claimant.get(child) ?? nodeId) !== nodeId) continue;
      if (seen.has(child)) continue;
      seen.add(child);
      out.push(child, ...collectClaimed(child, seen));
    }
    claimedDescendantsCache.set(nodeId, out);
    return out;
  };

  const shiftSubtreeY = (nodeId: string, deltaY: number) => {
    if (deltaY <= 0) return;
    const pos = positioned.get(nodeId);
    if (pos === undefined) return;
    pos.y += deltaY;
    for (const child of collectClaimed(nodeId)) {
      const childPos = positioned.get(child);
      if (childPos !== undefined) childPos.y += deltaY;
    }
  };

  const placementOrder = new Map<string, number>();
  [...positioned.keys()].forEach((id, index) => placementOrder.set(id, index));
  const movableIds = movable.map((node) => node.id).filter((id) => positioned.has(id));
  const maxPasses = Math.max(12, (movableIds.length + contentBoxes.length) * 3);

  // Iteratively enforce left-to-right parent ordering, clear ALL movable nodes
  // against fixed content cards, and resolve pairwise collisions across movable cards.
  for (let pass = 0; pass < maxPasses; pass += 1) {
    let moved = false;

    // 1. Ensure every node (especially merges) sits strictly to the right of all structural parents.
    for (const node of movable) {
      const pos = positioned.get(node.id);
      if (pos === undefined) continue;
      const incoming = (parents.get(node.id) ?? []).filter((parent) => positioned.has(parent));
      if (incoming.length === 0) continue;
      const minX = Math.max(...incoming.map((parent) => {
        const parentPos = positioned.get(parent)!;
        return parentPos.x + (widths.get(parent) ?? NODE_WIDTH) + H_GAP;
      }));
      if (pos.x < minX) {
        const deltaX = minX - pos.x;
        pos.x = minX;
        for (const child of collect(node.id)) {
          const childPos = positioned.get(child);
          if (childPos !== undefined) childPos.x += deltaX;
        }
        moved = true;
      }
    }

    // 2. Ensure ALL movable nodes (roots, continuations, branches, descendants, merges) clear fixed content cards.
    if (contentBoxes.length > 0) {
      const byReadingOrder = [...movableIds].sort((a, b) => {
        const posA = positioned.get(a)!;
        const posB = positioned.get(b)!;
        return (posA.x - posB.x) || (posA.y - posB.y) || ((placementOrder.get(a) ?? 0) - (placementOrder.get(b) ?? 0));
      });
      for (const id of byReadingOrder) {
        const pos = positioned.get(id)!;
        const w = widths.get(id) ?? NODE_WIDTH;
        const h = heights.get(id) ?? 180;
        let guard = 0;
        while (guard < contentBoxes.length + 2) {
          guard += 1;
          const rect: Rect = { x: pos.x, y: pos.y, width: w, height: h };
          const colliding = contentBoxes.filter((box) => rectsOverlapStrict(rect, box));
          if (colliding.length === 0) break;
          const minY = Math.round(Math.max(...colliding.map((box) => box.y + box.height)) + V_PAD);
          if (minY <= pos.y) break;
          shiftSubtreeY(id, minY - pos.y);
          moved = true;
        }
      }
    }

    // 3. Resolve pairwise vertical collisions across ALL horizontally overlapping movable cards.
    const byVerticalOrder = [...movableIds].sort((a, b) => {
      const posA = positioned.get(a)!;
      const posB = positioned.get(b)!;
      return (posA.y - posB.y) || (posA.x - posB.x) || ((placementOrder.get(a) ?? 0) - (placementOrder.get(b) ?? 0));
    });
    for (let i = 0; i < byVerticalOrder.length; i += 1) {
      const prevId = byVerticalOrder[i];
      const prevPos = positioned.get(prevId)!;
      const prevWidth = widths.get(prevId) ?? NODE_WIDTH;
      const prevHeight = heights.get(prevId) ?? 180;
      for (let j = i + 1; j < byVerticalOrder.length; j += 1) {
        const currId = byVerticalOrder[j];
        const currPos = positioned.get(currId)!;
        const currWidth = widths.get(currId) ?? NODE_WIDTH;
        const xOverlaps = currPos.x < prevPos.x + prevWidth + V_PAD && currPos.x + currWidth + V_PAD > prevPos.x;
        if (!xOverlaps) continue;
        const minY = prevPos.y + prevHeight + V_PAD;
        if (currPos.y >= minY) continue;
        shiftSubtreeY(currId, minY - currPos.y);
        moved = true;
      }
    }

    if (!moved) break;
  }

  const laidOut = effectiveNodes.map((node) => {
    const pos = positioned.get(node.id);
    return pos === undefined ? node : { ...node, position: pos };
  });
  return refitCarryFreeFrames(nodes, laidOut, measurements);
}

function placementRect(node: WorkbenchNode, measurements?: CardMeasurements): Rect {
  const bounds = nodeRect(node);
  const size = measurements?.get(node.data);
  const rect = size === undefined ? bounds : { ...bounds, ...size };
  if (size === undefined && isContent(node.data.kind) && (node.height ?? 0) <= 0) {
    return { ...rect, height: UNMEASURED_MATERIAL_HEIGHT };
  }
  if (node.data.kind !== 'thought') return rect;
  // A folded card can still carry its last expanded measurement.
  if (node.data.isCollapsed) return { ...rect, height: size?.height ?? COLLAPSED_HEIGHT };
  const extraLines = Math.max(0, Math.ceil(node.data.summary.length / 24) - 2);
  const estimate = extraLines === 0 ? estimateHeight(node) : estimateHeight({ ...node, height: undefined }) + extraLines * 27;
  const height = size?.height ?? Math.max(rect.height, estimate);
  const pending = node.data.researchPending === true && node.data.response === '';
  return { ...rect, height: height + (pending ? PENDING_ANSWER_HEIGHT : 0) };
}

function rightOfCanvas(occupied: Iterable<Rect>): WorkbenchNode['position'] {
  let right = -Infinity;
  let top = Infinity;
  for (const { x, y, width } of occupied) {
    right = Math.max(right, x + width);
    top = Math.min(top, y);
  }
  return right === -Infinity ? { x: 0, y: 0 } : { x: right + H_GAP, y: top };
}

/** Find a collision-free seat in the same horizontal column by shifting downward along Y. */
function unoccupiedPosition(rect: Rect, neighbors: Rect[]): WorkbenchNode['position'] {
  const { width, height, x } = rect;
  const colNeighbors = neighbors
    .filter((other) => x < other.x + other.width + V_PAD && x + width + V_PAD > other.x)
    .sort((a, b) => a.y - b.y);
  let { y } = rect;
  for (const other of colNeighbors) {
    if (y + height + V_PAD <= other.y) break;
    const bottom = other.y + other.height + V_PAD;
    if (y < bottom) y = bottom;
  }
  return { x, y };
}

function placementParents(byId: Map<string, WorkbenchNode>, edges: WorkbenchEdge[]): Map<string, WorkbenchEdge[]> {
  const incoming = new Map<string, WorkbenchEdge[]>();
  for (const edge of edges) {
    if (edge.source === edge.target || !byId.has(edge.source) || !byId.has(edge.target)) continue;
    if (!isContextEdge(edge)) continue;
    const parents = incoming.get(edge.target);
    if (isStructuralEdge(edge)) {
      if (parents !== undefined && isStructuralEdge(parents[0])) parents.push(edge);
      else incoming.set(edge.target, [edge]);
    } else if (parents === undefined) {
      incoming.set(edge.target, [edge]);
    }
  }
  return incoming;
}

/** Seat only the supplied nodes, placing children to the right of their parents. */
export function placeNewNodes(
  nodes: WorkbenchNode[],
  edges: WorkbenchEdge[],
  newIds: string[],
  measurements?: CardMeasurements,
): WorkbenchNode[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const pending = new Set(newIds.filter((id) => byId.has(id)));
  if (pending.size === 0) return nodes;

  const occupied = new Map(nodes.filter((node) => !pending.has(node.id))
    .map((node) => [node.id, placementRect(node, measurements)]));
  const incoming = placementParents(byId, edges);
  const material = (id: string) => {
    const node = byId.get(id)!;
    return isFrameNode(node) || isContent(node.data.kind);
  };
  const claims = new Map<string, WorkbenchEdge>();
  for (const [id, parents] of incoming) {
    const thoughts = parents.filter((edge) => !material(edge.source));
    const claim = thoughts.find((edge) => !edge.data.isBranchFromSelection) ?? thoughts[0];
    if (claim !== undefined) claims.set(id, claim);
  }

  const positions = new Map<string, WorkbenchNode['position']>();
  while (pending.size > 0) {
    const order = [...pending];
    const id = order.find((candidate) => !(incoming.get(candidate) ?? []).some((edge) => pending.has(edge.source))) ?? order[0];
    pending.delete(id);
    const node = byId.get(id)!;
    const rect = placementRect(node, measurements);
    const neighbors = [...occupied].filter(([otherId]) => isFrameNode(node) || !isFrameNode(byId.get(otherId)!))
      .map(([, box]) => box);
    const parents = (incoming.get(id) ?? []).flatMap((edge) => {
      const box = occupied.get(edge.source);
      return box === undefined ? [] : [{ edge, box }];
    });
    const claim = claims.get(id);
    const owner = parents.find(({ edge }) => edge === claim) ?? parents.find(({ edge }) => !material(edge.source));
    let seed: WorkbenchNode['position'];
    if (owner !== undefined) {
      // Place strictly to the right of all parents (handles single parent and merges uniformly).
      const rightEdge = Math.max(...parents.map(({ box }) => box.x + box.width));
      const explores = owner.edge.data.isBranchFromSelection === true;
      const existingSiblings = [...occupied]
        .filter(([otherId]) => (incoming.get(otherId) ?? []).some((e) => e.source === owner.edge.source))
        .map(([, box]) => box);
      const baseY = parents.length > 1
        ? Math.round(parents.reduce((sum, p) => sum + p.box.y, 0) / parents.length)
        : existingSiblings.length > 0
          ? Math.max(...existingSiblings.map((box) => box.y + box.height)) + V_GAP
          : owner.box.y + (explores ? Math.round(owner.box.height * 0.25) : 0);
      seed = { x: rightEdge + H_GAP, y: baseY };
    } else if (parents.length > 0) {
      const rightEdge = Math.max(...parents.map(({ box }) => box.x + box.width));
      const topY = Math.min(...parents.map(({ box }) => box.y));
      seed = { x: rightEdge + H_GAP, y: topY };
    } else {
      seed = rightOfCanvas(occupied.values());
    }
    const position = unoccupiedPosition({ ...rect, ...seed }, neighbors);
    positions.set(id, position);
    occupied.set(id, { ...rect, ...position });
  }

  return nodes.map((node) => {
    const position = positions.get(node.id);
    return position === undefined ? node : { ...node, position };
  });
}

/** A selection with a populated frame retains its arrangement and connections. */
export function placeNodeCopies(
  nodes: WorkbenchNode[],
  edges: WorkbenchEdge[],
  copies: WorkbenchNode[],
  measurements?: CardMeasurements,
): WorkbenchNode[] {
  const hasSelectedMembers = copies.some((node) => isFrameNode(node) && frameMembers(node, copies).length > 0);
  if (!hasSelectedMembers) {
    return placeNewNodes([...nodes, ...copies], edges, copies.map((copy) => copy.id), measurements);
  }

  const seat = rightOfCanvas(nodes.map((node) => placementRect(node, measurements)));
  const dx = seat.x - Math.min(...copies.map((copy) => copy.position.x));
  const dy = seat.y - Math.min(...copies.map((copy) => copy.position.y));
  return [...nodes, ...copies.map((copy) => ({
    ...copy,
    position: { x: copy.position.x + dx, y: copy.position.y + dy },
  }))];
}

/** Fit bounds with a floor for a single node, used by fit/focus actions. */
export function graphBounds(nodes: WorkbenchNode[]): { x: number; y: number; width: number; height: number } | null {
  const visible = nodes.filter((node) => node.data.kind !== 'frame');
  if (visible.length === 0) return null;
  const xs = visible.map((node) => node.position.x);
  const ys = visible.map((node) => node.position.y);
  const right = Math.max(...visible.map((node) => node.position.x + (node.width ?? (isContent(node.data.kind) ? CONTENT_WIDTH : NODE_WIDTH))));
  const bottom = Math.max(...visible.map((node) => node.position.y + nodeHeight(node)));
  return {
    x: Math.min(...xs),
    y: Math.min(...ys),
    width: Math.max(1, right - Math.min(...xs)),
    height: Math.max(1, bottom - Math.min(...ys)),
  };
}
