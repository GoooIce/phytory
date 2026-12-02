import { isContentKind, resolveEdgeContextPassMode, type WorkbenchEdge, type WorkbenchNode } from './model.ts';

export interface LineagePath {
  nodeIds: Set<string>;
  edgeIds: Set<string>;
}

export type SemanticLineageRole = 'session-carry' | 'cited-input' | 'drift-impact';

export interface SemanticLineagePath {
  focalNodeId: string | null;
  /** Active uninterrupted session-carry ancestor chain (stops at output-citation cuts). */
  sessionCarryNodeIds: Set<string>;
  sessionCarryEdgeIds: Set<string>;
  /** Direct output citations, reference sources, and excerpts consumed by focal node. */
  citedInputNodeIds: Set<string>;
  citedInputEdgeIds: Set<string>;
  /** Downstream nodes & edges reachable along directed outgoing context edges (drift blast radius). */
  driftImpactNodeIds: Set<string>;
  driftImpactEdgeIds: Set<string>;
  /** Union for backwards compatibility with callers expecting nodeIds/edgeIds. */
  nodeIds: Set<string>;
  edgeIds: Set<string>;
}

export interface DraftContextHighlight {
  focalNodeId: string;
  nodeIds: Set<string>;
  edgeIds: Set<string>;
  sessionCarryNodeIds: Set<string>;
  sessionCarryEdgeIds: Set<string>;
  citedInputNodeIds: Set<string>;
  citedInputEdgeIds: Set<string>;
}

/** Collect all upstream ancestors and downstream descendants of a focal node. */
export function collectLineagePath(
  focalNodeId: string | null,
  edges: ReadonlyArray<Pick<WorkbenchEdge, 'id' | 'source' | 'target'>>,
): LineagePath {
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  if (!focalNodeId) return { nodeIds, edgeIds };
  nodeIds.add(focalNodeId);

  // Upstream walk (sources feeding focalNodeId)
  const upQueue = [focalNodeId];
  const upVisited = new Set<string>([focalNodeId]);
  while (upQueue.length > 0) {
    const current = upQueue.shift()!;
    for (const edge of edges) {
      if (edge.target === current) {
        edgeIds.add(edge.id);
        nodeIds.add(edge.source);
        if (!upVisited.has(edge.source)) {
          upVisited.add(edge.source);
          upQueue.push(edge.source);
        }
      }
    }
  }

  // Downstream walk (targets derived from focalNodeId)
  const downQueue = [focalNodeId];
  const downVisited = new Set<string>([focalNodeId]);
  while (downQueue.length > 0) {
    const current = downQueue.shift()!;
    for (const edge of edges) {
      if (edge.source === current) {
        edgeIds.add(edge.id);
        nodeIds.add(edge.target);
        if (!downVisited.has(edge.target)) {
          downVisited.add(edge.target);
          downQueue.push(edge.target);
        }
      }
    }
  }

  return { nodeIds, edgeIds };
}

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
 * Walk uninterrupted `session-carry` ancestors from initial seed nodes,
 * strictly stopping at any `output-citation` boundary.
 */
function walkSessionCarryChain(
  focalNodeId: string,
  initialCarryNodeIds: readonly string[],
  nodes: readonly WorkbenchNode[],
  edges: readonly WorkbenchEdge[],
  outNodeIds: Set<string>,
  outEdgeIds?: Set<string>,
): void {
  const queue = [...initialCarryNodeIds];
  const visited = new Set<string>([focalNodeId, ...initialCarryNodeIds]);
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of edges) {
      if (edge.target !== current) continue;
      const mode = resolveEdgeContextPassMode(edge, nodes, edges);
      if (mode !== 'session-carry') continue;
      outEdgeIds?.add(edge.id);
      if (edge.source !== focalNodeId) {
        outNodeIds.add(edge.source);
      }
      if (!visited.has(edge.source)) {
        visited.add(edge.source);
        queue.push(edge.source);
      }
    }
  }
}

/** Include 1-hop derivation source of a consumed excerpt node without walking past thought ancestors. */
function collectExcerptDerivationInput(
  excerptNodeId: string,
  focalNodeId: string,
  nodes: readonly WorkbenchNode[],
  edges: readonly WorkbenchEdge[],
  citedInputNodeIds: Set<string>,
  citedInputEdgeIds?: Set<string>,
): void {
  const excerptNode = nodes.find(n => n.id === excerptNodeId);
  if (!excerptNode?.data.researchExcerpt) return;
  for (const edge of edges) {
    if (edge.target !== excerptNodeId) continue;
    if (!isDerivationEdge(edge, nodes)) continue;
    if (resolveEdgeContextPassMode(edge, nodes, edges) === null) continue;
    citedInputEdgeIds?.add(edge.id);
    if (edge.source !== focalNodeId) {
      citedInputNodeIds.add(edge.source);
    }
  }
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
  const sessionCarryNodeIds = new Set<string>();
  const sessionCarryEdgeIds = new Set<string>();
  const citedInputNodeIds = new Set<string>();
  const citedInputEdgeIds = new Set<string>();
  const driftImpactNodeIds = new Set<string>();
  const driftImpactEdgeIds = new Set<string>();
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();

  if (!focalNodeId) {
    return {
      focalNodeId: null,
      sessionCarryNodeIds,
      sessionCarryEdgeIds,
      citedInputNodeIds,
      citedInputEdgeIds,
      driftImpactNodeIds,
      driftImpactEdgeIds,
      nodeIds,
      edgeIds,
    };
  }

  nodeIds.add(focalNodeId);
  const carrySeeds: string[] = [];

  for (const edge of edges) {
    if (edge.target !== focalNodeId) continue;
    const mode = resolveEdgeContextPassMode(edge, nodes, edges);
    if (mode === null) continue;

    if (mode === 'session-carry') {
      sessionCarryEdgeIds.add(edge.id);
      if (edge.source !== focalNodeId) {
        sessionCarryNodeIds.add(edge.source);
        carrySeeds.push(edge.source);
      }
    } else {
      citedInputEdgeIds.add(edge.id);
      if (edge.source !== focalNodeId) {
        citedInputNodeIds.add(edge.source);
        collectExcerptDerivationInput(
          edge.source,
          focalNodeId,
          nodes,
          edges,
          citedInputNodeIds,
          citedInputEdgeIds,
        );
      }
    }
  }

  walkSessionCarryChain(
    focalNodeId,
    carrySeeds,
    nodes,
    edges,
    sessionCarryNodeIds,
    sessionCarryEdgeIds,
  );

  // Downstream drift blast radius across all directed outgoing context edges (session-carry + output-citation).
  const downQueue = [focalNodeId];
  const downVisited = new Set<string>([focalNodeId]);
  while (downQueue.length > 0) {
    const current = downQueue.shift()!;
    for (const edge of edges) {
      if (edge.source !== current) continue;
      if (resolveEdgeContextPassMode(edge, nodes, edges) === null) continue;
      driftImpactEdgeIds.add(edge.id);
      if (edge.target !== focalNodeId) {
        driftImpactNodeIds.add(edge.target);
      }
      if (!downVisited.has(edge.target)) {
        downVisited.add(edge.target);
        downQueue.push(edge.target);
      }
    }
  }

  for (const id of sessionCarryNodeIds) nodeIds.add(id);
  for (const id of citedInputNodeIds) nodeIds.add(id);
  for (const id of driftImpactNodeIds) nodeIds.add(id);

  for (const id of sessionCarryEdgeIds) edgeIds.add(id);
  for (const id of citedInputEdgeIds) edgeIds.add(id);
  for (const id of driftImpactEdgeIds) edgeIds.add(id);

  return {
    focalNodeId,
    sessionCarryNodeIds,
    sessionCarryEdgeIds,
    citedInputNodeIds,
    citedInputEdgeIds,
    driftImpactNodeIds,
    driftImpactEdgeIds,
    nodeIds,
    edgeIds,
  };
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
  if (
    !draftNode
    || !draftNode.data.questionDraft
    || draftNode.data.canvasExecution
    || (draftNode.data.dshTurnState && draftNode.data.dshTurnState !== 'draft')
  ) {
    return null;
  }
  const draft = draftNode.data.questionDraft;
  if (draft.sourceNodeIds.length === 0) return null;

  const sessionCarryNodeIds = new Set<string>();
  const sessionCarryEdgeIds = new Set<string>();
  const citedInputNodeIds = new Set<string>();
  const citedInputEdgeIds = new Set<string>();
  const nodeIds = new Set<string>([draftNode.id]);
  const edgeIds = new Set<string>();
  const carrySeeds: string[] = [];

  for (const sourceId of draft.sourceNodeIds) {
    if (!sourceId || sourceId === draftNode.id) continue;
    const directEdge = edges.find(
      edge => edge.source === sourceId && edge.target === draftNode.id && resolveEdgeContextPassMode(edge, nodes, edges) !== null,
    );
    const sourceNode = nodes.find(node => node.id === sourceId);
    const fallbackCarry = !directEdge
      && sourceNode
      && !isContentKind(sourceNode.data.kind)
      && !sourceNode.data.researchExcerpt
      && (draft.branchParentNodeId === sourceId || (draft.sourceNodeIds.length === 1 && draft.intent !== 'fan-in'))
      && draft.contextPassMode !== 'output-citation';
    const mode = directEdge
      ? resolveEdgeContextPassMode(directEdge, nodes, edges)
      : (fallbackCarry ? 'session-carry' : 'output-citation');

    if (mode === 'session-carry') {
      sessionCarryNodeIds.add(sourceId);
      if (directEdge) sessionCarryEdgeIds.add(directEdge.id);
      carrySeeds.push(sourceId);
    } else {
      citedInputNodeIds.add(sourceId);
      if (directEdge) citedInputEdgeIds.add(directEdge.id);
      collectExcerptDerivationInput(sourceId, draftNode.id, nodes, edges, citedInputNodeIds, citedInputEdgeIds);
    }
  }

  walkSessionCarryChain(draftNode.id, carrySeeds, nodes, edges, sessionCarryNodeIds, sessionCarryEdgeIds);

  for (const id of sessionCarryNodeIds) nodeIds.add(id);
  for (const id of citedInputNodeIds) nodeIds.add(id);
  for (const id of sessionCarryEdgeIds) edgeIds.add(id);
  for (const id of citedInputEdgeIds) edgeIds.add(id);

  return {
    focalNodeId: draftNode.id,
    nodeIds,
    edgeIds,
    sessionCarryNodeIds,
    sessionCarryEdgeIds,
    citedInputNodeIds,
    citedInputEdgeIds,
  };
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
