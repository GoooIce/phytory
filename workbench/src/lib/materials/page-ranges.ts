import { useWorkbench } from '../../store.ts';
import type { MaterialEntry, MaterialPageRange, MaterialStructuralRange } from './types.ts';

/**
 * Normalize, clamp, sort, and merge overlapping or adjacent 1-based page/slide ranges.
 */
export function normalizePageRanges(
  ranges: readonly MaterialPageRange[] | undefined,
  maxPage?: number,
): MaterialPageRange[] {
  if (!Array.isArray(ranges) || ranges.length === 0) return [];
  const cap = typeof maxPage === 'number' && Number.isFinite(maxPage) && maxPage >= 1
    ? Math.floor(maxPage)
    : undefined;

  const cleaned: MaterialPageRange[] = [];
  for (const raw of ranges) {
    if (!raw || !Number.isFinite(raw.start) || !Number.isFinite(raw.end)) continue;
    let start = Math.floor(raw.start);
    let end = Math.floor(raw.end);
    if (start > end) {
      const tmp = start;
      start = end;
      end = tmp;
    }
    if (end < 1) continue;
    start = Math.max(1, start);
    if (cap !== undefined) {
      if (start > cap) continue;
      end = Math.min(cap, end);
    }
    if (start <= end) {
      cleaned.push({ start, end });
    }
  }

  if (cleaned.length === 0) return [];
  cleaned.sort((a, b) => (a.start - b.start) || (a.end - b.end));

  const merged: MaterialPageRange[] = [{ ...cleaned[0] }];
  for (let i = 1; i < cleaned.length; i += 1) {
    const prev = merged[merged.length - 1];
    const cur = cleaned[i];
    if (cur.start <= prev.end + 1) {
      prev.end = Math.max(prev.end, cur.end);
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

export type ParsePageRangesResult =
  | { ok: true; ranges: MaterialPageRange[] }
  | { ok: false; error: string };

/**
 * Parse a user-entered page/slide range string such as `"1, 3-5, 8"` or `"第 3–5 页"`.
 */
export function parsePageRangesInput(input: string, maxPage?: number): ParsePageRangesResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: true, ranges: [] };
  }

  const cap = typeof maxPage === 'number' && Number.isFinite(maxPage) && maxPage >= 1
    ? Math.floor(maxPage)
    : undefined;

  const tokens = trimmed
    .split(/[,，、;；]+/)
    .map(part => part.trim())
    .filter(Boolean);

  if (tokens.length === 0) {
    return { ok: true, ranges: [] };
  }

  const parsed: MaterialPageRange[] = [];
  for (const rawToken of tokens) {
    const cleaned = rawToken
      .replace(/^第\s*/u, '')
      .replace(/\s*[页张]$/u, '')
      .trim();
    if (!cleaned) {
      return { ok: false, error: '页码格式无效，例如：3-5, 8' };
    }

    const rangeMatch = /^(\d+)\s*(?:-|–|—|~|to|\.\.)\s*(\d+)$/i.exec(cleaned);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < 1) {
        return { ok: false, error: '页码必须为大于等于 1 的整数' };
      }
      if (start > end) {
        return { ok: false, error: `起始页 ${start} 不能大于结束页 ${end}` };
      }
      if (cap !== undefined && end > cap) {
        return { ok: false, error: `页码范围不能超过总页数 ${cap}` };
      }
      parsed.push({ start, end });
      continue;
    }

    if (/^\d+$/.test(cleaned)) {
      const page = Number(cleaned);
      if (!Number.isSafeInteger(page) || page < 1) {
        return { ok: false, error: '页码必须为大于等于 1 的整数' };
      }
      if (cap !== undefined && page > cap) {
        return { ok: false, error: `第 ${page} 页超出总页数 ${cap}` };
      }
      parsed.push({ start: page, end: page });
      continue;
    }

    return { ok: false, error: `无法识别的页码格式「${rawToken}」，例如：1, 3-5` };
  }

  return { ok: true, ranges: normalizePageRanges(parsed, cap) };
}

/**
 * Format ranges for editable text inputs (e.g. `"1, 3-5, 8"`).
 */
export function formatPageRangesText(ranges: readonly MaterialPageRange[] | undefined): string {
  const normalized = normalizePageRanges(ranges);
  if (normalized.length === 0) return '';
  return normalized
    .map(r => (r.end > r.start ? `${r.start}-${r.end}` : `${r.start}`))
    .join(', ');
}

/**
 * Format ranges compactly with Chinese list punctuation (e.g. `"1、3–5、8"`).
 */
export function formatPageRangesCompact(ranges: readonly MaterialPageRange[] | undefined): string {
  const normalized = normalizePageRanges(ranges);
  if (normalized.length === 0) return '';
  return normalized.map(r => (r.end > r.start ? `${r.start}–${r.end}` : `${r.start}`)).join('、');
}

/**
 * Format ranges as a human-readable Chinese label (e.g. `"第 1、3–5 页"`).
 */
export function formatPageRangesSummary(ranges: readonly MaterialPageRange[] | undefined): string | null {
  const compact = formatPageRangesCompact(ranges);
  return compact ? `第 ${compact} 页` : null;
}

export function isPageInRanges(
  page: number,
  ranges: readonly MaterialPageRange[] | undefined,
): boolean {
  if (!Number.isFinite(page) || page < 1 || !Array.isArray(ranges)) return false;
  const target = Math.floor(page);
  return ranges.some(r => r && target >= r.start && target <= r.end);
}

/**
 * Toggle a single 1-based page inside a normalized range list, splitting intervals when deselected.
 */
export function togglePageInRanges(
  page: number,
  ranges: readonly MaterialPageRange[] | undefined,
  maxPage?: number,
): MaterialPageRange[] {
  const target = Math.floor(page);
  if (!Number.isFinite(target) || target < 1) {
    return normalizePageRanges(ranges, maxPage);
  }
  const normalized = normalizePageRanges(ranges, maxPage);
  if (!isPageInRanges(target, normalized)) {
    return normalizePageRanges([...normalized, { start: target, end: target }], maxPage);
  }

  const next: MaterialPageRange[] = [];
  for (const r of normalized) {
    if (target < r.start || target > r.end) {
      next.push(r);
      continue;
    }
    if (r.start < target) {
      next.push({ start: r.start, end: target - 1 });
    }
    if (target < r.end) {
      next.push({ start: target + 1, end: r.end });
    }
  }
  return normalizePageRanges(next, maxPage);
}

export function countPagesInRanges(ranges: readonly MaterialPageRange[] | undefined): number {
  const normalized = normalizePageRanges(ranges);
  return normalized.reduce((sum, r) => sum + (r.end - r.start + 1), 0);
}

/**
 * Persist normalized page ranges into `node.data.structuralRange` (or a folder child's `entry.structuralRange`).
 */
export function updateNodePageRanges(
  nodeId: string,
  nextRanges: readonly MaterialPageRange[],
  options: { entryId?: string; maxPage?: number } = {},
): MaterialPageRange[] {
  const state = useWorkbench.getState();
  if (state.readOnly || state.presentation || state.switchingProject) return [];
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
