// Pure graph semantics for the workbench canvas. These are the rules the
// renderer, the layout and the tests share: what feeds context, which edges
// are structure, which nodes a frame owns. No React, no store.

import { detectDependencyCycle } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import {
  isContentKind,
  isContextEdge,
  type WorkbenchEdge,
  type WorkbenchNode,
} from './model.ts';

export const NODE_WIDTH = 408;
export const CONTENT_WIDTH = 408;
export const PARADIGM_WIDTH = 408;
export const FRAME_DEFAULT_WIDTH = 480;
export const FRAME_DEFAULT_HEIGHT = 320;
export const FRAME_ENCLOSE_PAD_X = 28;
export const FRAME_ENCLOSE_PAD_TOP = 64;
export const FRAME_ENCLOSE_PAD_BOTTOM = 28;
export const FRAME_MIN_WIDTH = 280;
export const FRAME_MIN_HEIGHT = 180;
export const COLLAPSED_HEIGHT = 64;
export const DEFAULT_NODE_HEIGHT = 220;

export function isFrameNode(node: WorkbenchNode): boolean {
  return node.data.kind === 'frame';
}

export function structuralEdges(edges: WorkbenchEdge[]): WorkbenchEdge[] {
  return edges.filter((edge) => (
    edge.data.isCrossLink !== true
    && edge.data.isWatch !== true
    && edge.data.edgeRole !== 'dependency'
    && edge.data.edgeRole !== 'provenance'
  ));
}

/**
 * Old node id → new replay node id. The lineage edge is the primary source;
 * the new node's `replayOf` provenance is the fallback so a graph whose edge
 * was lost still reports the lineage.
 *
 * Evidence lineage is a review pointer, never context. It must not appear in
 * `partitionContext` references or it would be compiled into the next prompt.
 */
export function supersedingNodeIds(
  nodes: WorkbenchNode[],
  edges: WorkbenchEdge[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (const edge of edges) {
    if (edge.data.isEvidenceLineage !== true) continue;
    const oldId = edge.data.supersedesNodeId;
    if (typeof oldId === 'string' && oldId !== '') {
      const replacementId = edge.source === oldId ? edge.target : edge.source;
      map.set(oldId, replacementId);
    }
  }
  for (const node of nodes) {
    const replayOf = node.data.replayOf;
    if (typeof replayOf === 'string' && replayOf !== '' && !map.has(replayOf)) {
      map.set(replayOf, node.id);
    }
  }
  return map;
}

export function supersededNodeIds(nodes: WorkbenchNode[], edges: WorkbenchEdge[]): Set<string> {
  return new Set(supersedingNodeIds(nodes, edges).keys());
}

export function parentMap(edges: WorkbenchEdge[]): Map<string, string[]> {
  const parents = new Map<string, string[]>();
  for (const edge of edges) {
    const list = parents.get(edge.target) ?? [];
    list.push(edge.source);
    parents.set(edge.target, list);
  }
  return parents;
}

export function childrenMap(edges: WorkbenchEdge[]): Map<string, string[]> {
  const children = new Map<string, string[]>();
  for (const edge of edges) {
    const list = children.get(edge.source) ?? [];
    list.push(edge.target);
    children.set(edge.source, list);
  }
  return children;
}

export function rootIds(nodes: WorkbenchNode[], edges: WorkbenchEdge[]): string[] {
  const targeted = new Set(structuralEdges(edges).map((edge) => edge.target));
  return nodes
    .filter((node) => !isFrameNode(node) && !isContentKind(node.data.kind) && !targeted.has(node.id))
    .map((node) => node.id);
}

/** Structural descendants, breadth first. Cross-links and watch edges never
 *  carry the chain forward. */
export function descendantIds(nodeId: string, edges: WorkbenchEdge[]): string[] {
  const structural = structuralEdges(edges);
  const children = childrenMap(structural);
  const seen = new Set<string>();
  const queue = [nodeId];
  const out: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const child of children.get(current) ?? []) {
      if (seen.has(child) || child === nodeId) continue;
      seen.add(child);
      out.push(child);
      queue.push(child);
    }
  }
  return out;
}

/** Ancestors in topological order (roots first, start node last). */
export function ancestors(nodeId: string, nodes: WorkbenchNode[], edges: WorkbenchEdge[]): WorkbenchNode[] {
  const structural = structuralEdges(edges);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const ordered: WorkbenchNode[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const node = byId.get(id);
    if (node === undefined) return;
    const incoming = structural.filter((edge) => edge.target === id);
    incoming.sort((a, b) =>
      (a.data.contextOrder ?? Number.MAX_SAFE_INTEGER) - (b.data.contextOrder ?? Number.MAX_SAFE_INTEGER));
    for (const edge of incoming) visit(edge.source);
    ordered.push(node);
  };
  visit(nodeId);
  return ordered;
}

export interface ContextPartition {
  materials: WorkbenchNode[];
  references: { source: WorkbenchNode; edge: WorkbenchEdge }[];
  mainline: WorkbenchNode[];
}

/**
 * The visible context of a node, layered by how content enters:
 * materials (content nodes), references (dashed), mainline (solid chain).
 * This mirrors the canvas's One Rule and is display-only in W1.
 */
export function partitionContext(nodeId: string, nodes: WorkbenchNode[], edges: WorkbenchEdge[]): ContextPartition {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const structural = structuralEdges(edges);
  const cross = edges.filter((edge) => edge.data.isCrossLink === true && isContextEdge(edge));
  const ordered = ancestors(nodeId, nodes, structural);
  const materials: WorkbenchNode[] = [];
  const mainline: WorkbenchNode[] = [];
  for (const node of ordered) {
    (isContentKind(node.data.kind) ? materials : mainline).push(node);
  }
  const mainlineIds = new Set(ordered.map((node) => node.id));
  const references: { source: WorkbenchNode; edge: WorkbenchEdge }[] = [];
  const seen = new Set<string>();
  for (const edge of cross) {
    if (!mainlineIds.has(edge.target)) continue;
    if (mainlineIds.has(edge.source) || seen.has(edge.source)) continue;
    const source = byId.get(edge.source);
    if (source === undefined) continue;
    seen.add(edge.source);
    if (isContentKind(source.data.kind)) {
      materials.push(source);
    } else {
      references.push({ source, edge });
    }
  }
  return { materials, references, mainline };
}

/** Keep only selected nodes with no selected structural descendant: the
 *  minimal set that still carries every selected ancestor's context. */
export function selectionSinks(nodeIds: string[], edges: WorkbenchEdge[]): string[] {
  const selected = new Set(nodeIds);
  return nodeIds.filter((id) => !descendantIds(id, edges).some((descendant) => selected.has(descendant)));
}

/** Incoming structural order at a merge, or -1 when the edge is not one of
 *  several structural parents. */
export function mergeOrder(edgeId: string, edges: WorkbenchEdge[]): number {
  const edge = edges.find((candidate) => candidate.id === edgeId);
  if (edge === undefined || edge.data.isCrossLink === true) return -1;
  const siblings = edges
    .filter((candidate) => candidate.target === edge.target && candidate.data.isCrossLink !== true && candidate.data.isWatch !== true)
    .sort((a, b) => (a.data.contextOrder ?? Number.MAX_SAFE_INTEGER) - (b.data.contextOrder ?? Number.MAX_SAFE_INTEGER));
  if (siblings.length < 2) return -1;
  const index = siblings.findIndex((candidate) => candidate.id === edgeId);
  return index < 0 ? -1 : index + 1;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type CardSize = Pick<Rect, 'width' | 'height'>;
export type CardSizeLookup = Pick<WeakMap<WorkbenchNode['data'], CardSize>, 'get'>;

export function nodeWidth(node: WorkbenchNode): number {
  if (node.width !== undefined && node.width > 0) return node.width;
  if (isFrameNode(node)) return FRAME_DEFAULT_WIDTH;
  return NODE_WIDTH;
}

export function nodeHeight(node: WorkbenchNode): number {
  if (node.height !== undefined && node.height > 0) return node.height;
  if (isFrameNode(node)) return FRAME_DEFAULT_HEIGHT;
  if (node.data.isCollapsed) return COLLAPSED_HEIGHT;
  return DEFAULT_NODE_HEIGHT;
}

export function nodeRect(node: WorkbenchNode): Rect {
  return { x: node.position.x, y: node.position.y, width: nodeWidth(node), height: nodeHeight(node) };
}

export function measuredNodeRect(node: WorkbenchNode, cardSizes?: CardSizeLookup): Rect {
  const measured = isFrameNode(node) ? undefined : cardSizes?.get(node.data);
  const width = measured !== undefined && measured.width > 0 ? measured.width : nodeWidth(node);
  const height = measured !== undefined && measured.height > 0 ? measured.height : nodeHeight(node);
  return { x: node.position.x, y: node.position.y, width, height };
}

/**
 * Compute the enclosing free-frame bounds around `nodes` with standard header/side/bottom
 * padding and minimum frame dimensions, respecting measured `cardSizes` when available.
 */
export function computeEnclosingFrameBounds(
  nodes: readonly WorkbenchNode[],
  cardSizes?: CardSizeLookup,
  resolveRect?: (node: WorkbenchNode) => Rect,
): Rect | null {
  if (nodes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;
  for (const node of nodes) {
    const rect = resolveRect ? resolveRect(node) : measuredNodeRect(node, cardSizes);
    if (rect.x < minX) minX = rect.x;
    if (rect.y < minY) minY = rect.y;
    if (rect.x + rect.width > maxRight) maxRight = rect.x + rect.width;
    if (rect.y + rect.height > maxBottom) maxBottom = rect.y + rect.height;
  }
  return {
    x: Math.round(minX - FRAME_ENCLOSE_PAD_X),
    y: Math.round(minY - FRAME_ENCLOSE_PAD_TOP),
    width: Math.max(FRAME_MIN_WIDTH, Math.round(maxRight - minX + FRAME_ENCLOSE_PAD_X * 2)),
    height: Math.max(
      FRAME_MIN_HEIGHT,
      Math.round(maxBottom - minY + FRAME_ENCLOSE_PAD_TOP + FRAME_ENCLOSE_PAD_BOTTOM),
    ),
  };
}

export function nodeCenter(node: WorkbenchNode): { x: number; y: number } {
  const rect = nodeRect(node);
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x
    && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height;
}

/** A frame owns ordinary nodes whose centre is inside it, and smaller frames
 *  fully inside it. Overlapping frames never own each other. */
export function frameMembers(frame: WorkbenchNode, nodes: WorkbenchNode[]): WorkbenchNode[] {
  const rect = nodeRect(frame);
  return nodes.filter((node) => {
    if (node.id === frame.id) return false;
    if (isFrameNode(node)) {
      const inner = nodeRect(node);
      const strictlySmaller = inner.width * inner.height < rect.width * rect.height;
      return strictlySmaller && contains(rect, inner);
    }
    const centre = nodeCenter(node);
    return centre.x >= rect.x && centre.x <= rect.x + rect.width
      && centre.y >= rect.y && centre.y <= rect.y + rect.height;
  });
}

export function canConnect(
  connection: { source: string | null; target: string | null },
  nodes: WorkbenchNode[],
  edges: WorkbenchEdge[],
): boolean {
  return connectionProblem(connection, nodes, edges) === null;
}

export function canReconnectEdge(edge: WorkbenchEdge): boolean {
  return edge.data.isCrossLink !== true
    && edge.data.isWatch !== true
    && edge.data.isEvidenceLineage !== true
    && edge.data.edgeRole !== 'dependency'
    && edge.data.edgeRole !== 'provenance';
}

/** Rewiring keeps the edge identity, ordering, metadata and unknown envelope fields. */
export function reconnectedEdge(
  edge: WorkbenchEdge,
  connection: { source: string | null; target: string | null },
  nodes: WorkbenchNode[],
  edges: WorkbenchEdge[],
): WorkbenchEdge | null {
  if (!canReconnectEdge(edge) || !canConnect(connection, nodes, edges.filter(candidate => candidate.id !== edge.id))) return null;
  if (edge.source === connection.source && edge.target === connection.target) return edge;
  return { ...edge, source: connection.source!, target: connection.target! };
}

/** One wiring grammar for mutation, target highlighting and user feedback. */
export function connectionProblem(
  connection: { source: string | null; target: string | null },
  nodes: WorkbenchNode[],
  edges: WorkbenchEdge[],
): string | null {
  const { source, target } = connection;
  if (source === null || target === null) return '请连接两个节点的上下文连接点';
  if (source === target) return '不能连接节点自身';
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const sourceNode = byId.get(source);
  const targetNode = byId.get(target);
  if (sourceNode === undefined || targetNode === undefined) return '连接节点已不存在';
  if (isFrameNode(sourceNode) || isFrameNode(targetNode)) return '分组框不能连接上下文';
  if (sourceNode.data.workItemParseError || targetNode.data.workItemParseError) {
    return '解析异常卡片处于只读状态，请先在外部编辑器修复 YAML Frontmatter';
  }
  const sourceIsWorkItem = Boolean(sourceNode.data.workItemId || sourceNode.data.workItemProjection);
  const targetIsWorkItem = Boolean(targetNode.data.workItemId || targetNode.data.workItemProjection);
  if (sourceIsWorkItem !== targetIsWorkItem) {
    return '思维分支边不能跨层接入工作项依赖图，请改用「转为工作项」或溯源引用';
  }
  if (sourceIsWorkItem && targetIsWorkItem) {
    const srcItem = sourceNode.data.workItemProjection?.item;
    const dstItem = targetNode.data.workItemProjection?.item;
    if (srcItem && dstItem) {
      if (dstItem.blockedBy.includes(srcItem.id)) return '这两个工作项之间已存在依赖边';
      const allItems = nodes
        .map((node) => node.data.workItemProjection?.item)
        .filter((item): item is NonNullable<typeof item> => Boolean(item));
      if (detectDependencyCycle(allItems, srcItem.id, dstItem.id)) {
        return `依赖边 ${srcItem.id} → ${dstItem.id} 会形成循环依赖，已拒绝连线`;
      }
    }
  }
  // Material feeds context; nothing flows into it.
  if (isContentKind(targetNode.data.kind)) return '引用资料只能提供上下文，不能作为接入目标';
  if (edges.some((edge) => edge.source === source && edge.target === target && edge.data.isCrossLink !== true)) return '这两个节点已经连接';
  // A structural edge may not create a cycle.
  if (descendantIds(target, edges).includes(source)) return '这条连线会形成循环';
  return null;
}
