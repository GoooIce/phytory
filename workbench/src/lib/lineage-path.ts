import type { WorkbenchEdge, WorkbenchNode } from './model.ts';

export interface LineagePath {
  nodeIds: Set<string>;
  edgeIds: Set<string>;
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
