import {
  buildCanvasContextTopology,
  type DraftContextHighlight,
  type SemanticLineagePath,
  type SemanticLineageRole,
} from './canvas-context-topology.ts';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';

export type { DraftContextHighlight, SemanticLineagePath, SemanticLineageRole };

/** True when an edge represents a material/excerpt derivation from a source document or answer. */
export function isDerivationEdge(
  edge: Pick<WorkbenchEdge, 'source' | 'target' | 'data'>,
  nodes: ReadonlyArray<Pick<WorkbenchNode, 'id' | 'data'>>,
): boolean {
  if (edge.data?.kind === 'derivation') return true;
  const target = nodes.find(node => node.id === edge.target);
  const excerpt = target?.data.researchExcerpt as { sourceNodeId?: unknown } | undefined;
  return typeof excerpt?.sourceNodeId === 'string' && excerpt.sourceNodeId === edge.source;
}

/**
 * Semantic 3-layer lineage traversal replacing indiscriminate transitive closure (ADR-0012):
 * 1. `sessionCarry*`: active uninterrupted `'session-carry'` ancestor chain (stops at `'output-citation'` cuts).
 * 2. `citedInput*`: direct `'output-citation'` nodes, Reference Sources, and Source Excerpts consumed by focal node
 *    (plus 1-hop derivation source of a consumed excerpt, never bleeding past an output-citation node's ancestors).
 * 3. `driftImpact*`: downstream nodes & edges reachable along directed outgoing context edges (drift blast radius).
 */
export function collectSemanticLineagePath(
  focalNodeId: string | null,
  nodes: readonly WorkbenchNode[],
  edges: readonly WorkbenchEdge[],
): SemanticLineagePath {
  return buildCanvasContextTopology(nodes, edges).getSemanticLineagePath(focalNodeId);
}

/**
 * Highlight the exact upstream context of a selected unsent draft node,
 * strictly enforcing Output Citation single-node cuts (ADR-0012).
 */
export function collectDraftContextHighlight(
  draftNode: WorkbenchNode | undefined,
  nodes: readonly WorkbenchNode[],
  edges: readonly WorkbenchEdge[],
): DraftContextHighlight | null {
  return buildCanvasContextTopology(nodes, edges).getDraftContextHighlight(draftNode);
}

/**
 * Convert an unsent draft's context highlight into a `SemanticLineagePath`
 * so nodes and edges visibly distinguish active Session Carry chains vs direct Output Citations.
 */
export function draftContextHighlightToSemanticLineage(
  highlight: DraftContextHighlight,
): SemanticLineagePath {
  return {
    focalNodeId: highlight.focalNodeId,
    sessionCarryNodeIds: highlight.sessionCarryNodeIds,
    sessionCarryEdgeIds: highlight.sessionCarryEdgeIds,
    citedInputNodeIds: highlight.citedInputNodeIds,
    citedInputEdgeIds: highlight.citedInputEdgeIds,
    driftImpactNodeIds: new Set<string>(),
    driftImpactEdgeIds: new Set<string>(),
    nodeIds: highlight.nodeIds,
    edgeIds: highlight.edgeIds,
  };
}

export function resolveSemanticNodeRole(
  lineage: SemanticLineagePath | null,
  nodeId: string,
): SemanticLineageRole | null {
  if (!lineage || lineage.focalNodeId === nodeId) return null;
  if (lineage.sessionCarryNodeIds.has(nodeId)) return 'session-carry';
  if (lineage.citedInputNodeIds.has(nodeId)) return 'cited-input';
  if (lineage.driftImpactNodeIds.has(nodeId)) return 'drift-impact';
  return null;
}

export function resolveSemanticEdgeRole(
  lineage: SemanticLineagePath | null,
  edgeId: string,
): SemanticLineageRole | null {
  if (!lineage) return null;
  if (lineage.sessionCarryEdgeIds.has(edgeId)) return 'session-carry';
  if (lineage.citedInputEdgeIds.has(edgeId)) return 'cited-input';
  if (lineage.driftImpactEdgeIds.has(edgeId)) return 'drift-impact';
  return null;
}

export type LineageHudMode = 'inactive' | 'no-selection' | 'no-links' | 'linked';

export interface LineageHudState {
  mode: LineageHudMode;
  shouldDimGraph: boolean;
  visibleLinkedCount: number;
}

/**
 * Determine whether active lineage inspection should dim unrelated nodes or surface a
 * lightweight empty-link notice instead of blanketing the viewport in dim opacity (ADR-0030 F9).
 */
export function resolveLineageHudState(input: {
  lineageActive: boolean;
  selectedId: string | null;
  lineage: SemanticLineagePath | null;
  nodes: readonly WorkbenchNode[];
}): LineageHudState {
  if (!input.lineageActive) {
    return { mode: 'inactive', shouldDimGraph: false, visibleLinkedCount: 0 };
  }
  if (!input.selectedId || !input.lineage) {
    return { mode: 'no-selection', shouldDimGraph: false, visibleLinkedCount: 0 };
  }
  const visibleNodeIds = new Set<string>();
  for (const node of input.nodes) {
    if (node.data.archived || node.data.sessionCopyRemoved === true) continue;
    const view = node.data.canvasResearchView as { hidden?: boolean } | undefined;
    if (view?.hidden === true) continue;
    visibleNodeIds.add(node.id);
  }
  let visibleLinkedCount = 0;
  for (const nodeId of input.lineage.nodeIds) {
    if (nodeId === input.lineage.focalNodeId) continue;
    if (visibleNodeIds.has(nodeId)) visibleLinkedCount += 1;
  }
  if (visibleLinkedCount === 0) {
    return { mode: 'no-links', shouldDimGraph: false, visibleLinkedCount: 0 };
  }
  return { mode: 'linked', shouldDimGraph: true, visibleLinkedCount };
}
