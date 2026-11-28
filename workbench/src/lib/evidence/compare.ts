// Phase 2 comparison is a temporary, read-only view over two existing
// `EvidenceFindingGroup`s. It never computes a difference, never re-renders a
// second specimen, and never persists a selection.

import type { EvidenceFindingGroup } from './index.ts';

export const MAX_COMPARE = 2;

export interface CompareToggle {
  selected: string[];
  rejected: boolean;
}

/** Adding a third finding is rejected; removing or deselecting always works. */
export function toggleCompareSelection(selected: string[], key: string): CompareToggle {
  if (selected.includes(key)) {
    return { selected: selected.filter((candidate) => candidate !== key), rejected: false };
  }
  if (selected.length >= MAX_COMPARE) return { selected, rejected: true };
  return { selected: [...selected, key], rejected: false };
}

export interface CompareTrayItem {
  key: string;
  group: EvidenceFindingGroup | null;
  /** The current filter hides this selection; the tray keeps it visible. */
  hidden: boolean;
}

export function compareTray(
  groups: EvidenceFindingGroup[],
  selected: string[],
  visibleKeys: Set<string>,
): CompareTrayItem[] {
  const byKey = new Map(groups.map((group) => [group.key, group]));
  return selected.map((key) => ({
    key,
    group: byKey.get(key) ?? null,
    hidden: !visibleKeys.has(key),
  }));
}

export function compareGroups(
  groups: EvidenceFindingGroup[],
  selected: string[],
): EvidenceFindingGroup[] {
  const byKey = new Map(groups.map((group) => [group.key, group]));
  return selected
    .map((key) => byKey.get(key))
    .filter((group): group is EvidenceFindingGroup => group !== undefined)
    .slice(0, MAX_COMPARE);
}

export type CompareAxis = 'kind' | 'condition' | 'dataset' | 'revision';

/** What one side of the comparison declares, without inferring anything. */
export interface CompareSideView {
  key: string;
  kind: string;
  condition: string | null;
  datasetVersion: string | null;
  revision: number | null;
  /** The answer's own coverage declaration; null means it declared none. */
  scanCoverage: string | null;
  citable: boolean;
}

/**
 * The claimability gate over a side-by-side read.
 *
 * Only a dataset-version mismatch blocks the comparison: a reviewer asking
 * "does this hold under the other condition" needs that comparison to exist.
 * What is refused is *default alignment* — a cross-condition read without a
 * scan on both sides is a side-by-side of incomparable things, so it may not be
 * cited even though it may be read.
 */
export interface CompareGate {
  /** Set when the two sides come from different dataset versions. */
  blocked: 'dataset' | null;
  axes: CompareAxis[];
  /** Both sides may be cited in this comparison. */
  citable: boolean;
  /** Machine reasons, `side:cause`; empty when citable. */
  reasons: string[];
  sides: CompareSideView[];
}

export function compareSideView(group: EvidenceFindingGroup): CompareSideView {
  return {
    key: group.key,
    kind: group.row.kind,
    condition: group.row.condition ?? null,
    datasetVersion: group.row.datasetVersion ?? null,
    revision: group.row.hypothesis?.revision ?? null,
    scanCoverage: group.row.scanCoverage ?? null,
    citable: group.row.citable === true,
  };
}

export function compareGate(groups: EvidenceFindingGroup[]): CompareGate {
  const sides = groups.map(compareSideView);
  const [left, right] = sides;
  if (left === undefined || right === undefined) {
    return { blocked: null, axes: [], citable: false, reasons: ['fewer_than_two_sides'], sides };
  }
  const axes: CompareAxis[] = [];
  if (left.kind !== right.kind) axes.push('kind');
  if (left.condition !== right.condition) axes.push('condition');
  if (left.datasetVersion !== right.datasetVersion) axes.push('dataset');
  if (left.revision !== right.revision) axes.push('revision');
  const reasons: string[] = [];
  const needsScan = axes.includes('condition') || axes.includes('dataset');
  for (const side of sides) {
    if (!side.citable) reasons.push(`${side.key}:not_citable`);
    // A side that never declared coverage cannot support a cross-condition or
    // cross-version reading, even when its own finding is valid.
    if (needsScan && side.scanCoverage === null) reasons.push(`${side.key}:scan_not_recorded`);
  }
  const blocked: CompareGate['blocked'] = axes.includes('dataset') ? 'dataset' : null;
  return { blocked, axes, citable: blocked === null && reasons.length === 0, reasons, sides };
}

/** Cross-kind / cross-dataset / cross-condition is allowed, but the UI must
 *  say that it is only a side-by-side read, never a delta. */
export function compareBanners(groups: EvidenceFindingGroup[]): string[] {
  const gate = compareGate(groups);
  const labels: Record<CompareAxis, string> = {
    kind: 'kind',
    condition: 'condition',
    dataset: 'dataset 版本',
    revision: 'revision',
  };
  return gate.axes.map((axis) => `跨 ${labels[axis]}：只并列，不计算差值、不做显著性判断、不排序优劣。`);
}
