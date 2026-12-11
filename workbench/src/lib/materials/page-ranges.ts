import { canWriteGraph, useWorkbench } from '../../store.ts';
import { normalizePageRanges } from './page-ranges-format.ts';
import type { MaterialEntry, MaterialPageRange, MaterialStructuralRange } from './types.ts';

export {
  countPagesInRanges,
  formatPageRangesCompact,
  formatPageRangesSummary,
  formatPageRangesText,
  isPageInRanges,
  normalizePageRanges,
  parsePageRangesInput,
  togglePageInRanges,
  type ParsePageRangesResult,
} from './page-ranges-format.ts';

/**
 * Persist normalized page ranges into `node.data.structuralRange` (or a folder child's `entry.structuralRange`).
 */
export function updateNodePageRanges(
  nodeId: string,
  nextRanges: readonly MaterialPageRange[],
  options: { entryId?: string; maxPage?: number } = {},
): MaterialPageRange[] {
  const state = useWorkbench.getState();
  if (!canWriteGraph(state, 'graph-edit', { targetNodeIds: [nodeId] }).ok) return [];
  const node = state.nodes.find(item => item.id === nodeId);
  if (!node || node.data.archived) return [];

  const clean = normalizePageRanges(nextRanges, options.maxPage);
  const mergeRange = (prev: MaterialStructuralRange | undefined): MaterialStructuralRange | undefined => {
    if (clean.length > 0) {
      return { ...(prev ?? {}), pageRanges: clean };
    }
    if (!prev) return undefined;
    const { pageRanges: _omitted, ...rest } = prev as MaterialStructuralRange & Record<string, unknown>;
    return Object.keys(rest).length > 0 ? (rest as MaterialStructuralRange) : undefined;
  };

  if (options.entryId && Array.isArray(node.data.entries)) {
    const nextEntries = (node.data.entries as MaterialEntry[]).map((item) => {
      if (item.id !== options.entryId) return item;
      const nextStructuralRange = mergeRange(item.structuralRange);
      const copy: MaterialEntry = { ...item };
      if (nextStructuralRange) copy.structuralRange = nextStructuralRange;
      else delete copy.structuralRange;
      return copy;
    });
    state.updateNodeData(nodeId, { entries: nextEntries });
    return clean;
  }

  const nextStructuralRange = mergeRange(node.data.structuralRange);
  state.updateNodeData(nodeId, { structuralRange: nextStructuralRange });
  return clean;
}
