import { edgeKind, type WorkbenchEdge, type WorkbenchNode } from './model.ts';

/** Prototype MtA rule: at map/glyph zoom, collapse linear non-branching answered chains (len >= 2)
 *  into a single expandable fold pill. Excludes selected, manually expanded, excerpt-sourced,
 *  draft, or cross-referenced nodes. */
export function collectFoldableChains(
  nodes: WorkbenchNode[],
  edges: WorkbenchEdge[],
  expandedIds: ReadonlySet<string>,
  selectedId: string | null,
): string[][] {
  const thoughtIds = new Set(
    nodes
      .filter(node => node.data.kind === 'thought' && !node.data.archived && !node.data.questionDraft
        && Boolean(node.data.response.trim() || node.data.researchConsultation))
      .map(node => node.id),
  );
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  const pinned = new Set<string>();

  for (const edge of edges) {
    const kind = edgeKind(edge);
    if (!thoughtIds.has(edge.source) || !thoughtIds.has(edge.target) || kind !== 'structural') {
      pinned.add(edge.source);
      pinned.add(edge.target);
      continue;
    }
    const out = outgoing.get(edge.source) ?? [];
    out.push(edge.target);
    outgoing.set(edge.source, out);
    const inc = incoming.get(edge.target) ?? [];
    inc.push(edge.source);
    incoming.set(edge.target, inc);
  }

  for (const node of nodes) {
    const excerpt = node.data.researchExcerpt as { sourceNodeId?: unknown } | undefined;
    if (typeof excerpt?.sourceNodeId === 'string') pinned.add(excerpt.sourceNodeId);
    if (node.data.questionDraft) {
      pinned.add(node.id);
      for (const src of node.data.questionDraft.sourceNodeIds) pinned.add(src);
    }
  }

  const foldable = new Set<string>();
  for (const id of thoughtIds) {
    if (id === selectedId || expandedIds.has(id) || pinned.has(id)) continue;
    if ((incoming.get(id)?.length ?? 0) === 1 && (outgoing.get(id)?.length ?? 0) === 1) {
      foldable.add(id);
    }
  }

  const chains: string[][] = [];
  const visited = new Set<string>();
  for (const id of foldable) {
    const prev = incoming.get(id)?.[0];
    if (prev && foldable.has(prev)) continue;
    const run: string[] = [];
    let cursor: string | undefined = id;
    while (cursor && foldable.has(cursor) && !visited.has(cursor)) {
      visited.add(cursor);
      run.push(cursor);
      cursor = outgoing.get(cursor)?.[0];
    }
    if (run.length >= 2) chains.push(run);
  }
  return chains;
}
