// Phase 2 evidence-index query layer. Filtering, sorting and paging are pure
// projections over `EvidenceFindingGroup`; they never read the raw record for
// display and never call the dataset or the model.

import type { EvidenceFindingGroup } from './index.ts';
import type { EvidenceRecord } from './types.ts';

export interface EvidenceIndexFilter {
  search: string;
  /** Project identity (`projectId` or `current` for the unsaved canvas). */
  project: string[];
  dataset: string[];
  condition: string[];
  entityType: string[];
  /** `validated` / `repaired` / `failed` / `unrecorded`. */
  validation: string[];
  /** `normal` / `degraded` / `unknown`. */
  confidence: string[];
  /** `supported` / `refuted` / `inconclusive` / `not_run` / `not_linked` / `unknown`. */
  hypothesis: string[];
  /** `live` / `fixture`. */
  fixture: string[];
  /** `current` / `stale` / `unknown` / `superseded`. */
  staleness: string[];
  /** Display-only comparison of the record pin with the current dataset:
   *  `match` / `mismatch` / `unknown`. */
  version: string[];
  /** Query direction `both` / `out` / `in` / `not_recorded`. */
  direction: string[];
  kind: string[];
}

export const EMPTY_INDEX_FILTER: EvidenceIndexFilter = {
  search: '',
  project: [],
  dataset: [],
  condition: [],
  entityType: [],
  validation: [],
  confidence: [],
  hypothesis: [],
  fixture: [],
  staleness: [],
  version: [],
  direction: [],
  kind: [],
};

export const INDEX_PAGE_SIZE = 100;

export type EvidenceSortKey = 'time' | 'q' | 'pAdj' | 'absEstimate' | 'nEff' | 'label';
export type EvidenceSortDirection = 'asc' | 'desc';

export const SORT_LABELS: Record<EvidenceSortKey, string> = {
  time: '时间（最新在前）',
  q: 'q（假设家族 BH）',
  pAdj: 'p_adj（边级 BH）',
  absEstimate: '|estimate|（降序）',
  nEff: 'n_eff（降序）',
  label: '实体 label',
};

export interface IndexFilterOptions {
  projects: Array<{ value: string; label: string }>;
  dataset: string[];
  condition: string[];
  entityType: string[];
  validation: string[];
  confidence: string[];
  hypothesis: string[];
  fixture: string[];
  staleness: string[];
  version: string[];
  direction: string[];
  kind: string[];
}

const MISSING_DATASET = 'not_recorded';
const MISSING_CONDITION = 'not_recorded';
const MISSING_VALIDATION = 'unrecorded';
const MISSING_HYPOTHESIS = 'not_linked';

const HYPOTHESIS_STATUS_ORDER = ['supported', 'refuted', 'inconclusive', 'not_run', MISSING_HYPOTHESIS, 'unknown'];
const VALIDATION_ORDER = ['validated', 'repaired', 'failed', MISSING_VALIDATION];
const CONFIDENCE_ORDER = ['normal', 'degraded', 'unknown'];
const STALENESS_ORDER = ['current', 'stale', 'unknown', 'superseded'];
const VERSION_ORDER = ['match', 'mismatch', 'unknown'];
const FIXTURE_ORDER = ['live', 'fixture'];

const HYPOTHESIS_STATUSES = new Set(['supported', 'refuted', 'inconclusive', 'not_run']);

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function addType(set: Set<string>, value: unknown): void {
  const type = text(value);
  if (type !== '') set.add(type);
}

function addSubjectType(set: Set<string>, subject: Record<string, any> | undefined | null): void {
  addType(set, subject?.type);
}

function addPairTypes(set: Set<string>, pair: Record<string, any> | undefined | null): void {
  addSubjectType(set, pair?.src);
  addSubjectType(set, pair?.dst);
}

/**
 * Entity types a finding touches: the subject, the pair endpoints, any
 * relation endpoint (inbound or outbound) and bundle direct edges. This is a
 * filter input only; it never splits a collection into rows.
 */
export function evidenceEntityTypes(record: EvidenceRecord): string[] {
  const types = new Set<string>();
  addSubjectType(types, record.subject as Record<string, any> | undefined);
  addPairTypes(types, record.provenance?.pair as Record<string, any> | undefined);
  addPairTypes(types, record.payload?.pair as Record<string, any> | undefined);
  addSubjectType(types, record.payload?.root as Record<string, any> | undefined);
  addSubjectType(types, record.payload?.entity as Record<string, any> | undefined);
  if (record.kind === 'module_stability') types.add('module');

  const relations = Array.isArray(record.payload?.relations) ? record.payload.relations : [];
  for (const relation of relations) {
    const edge = relation?.edge ?? relation;
    addPairTypes(types, edge);
    addPairTypes(types, relation);
  }

  const directEdges = Array.isArray(record.payload?.direct?.edges) ? record.payload.direct.edges : [];
  for (const edge of directEdges) addPairTypes(types, edge);

  return [...types];
}

export function projectKeyOf(group: EvidenceFindingGroup): string {
  return group.row.projectId ?? 'current';
}

export function hypothesisStatusOf(group: EvidenceFindingGroup): string {
  const status = group.row.hypothesis?.status;
  if (status === undefined || status === null) return MISSING_HYPOTHESIS;
  return HYPOTHESIS_STATUSES.has(status) ? status : 'unknown';
}

export function stalenessOf(group: EvidenceFindingGroup): string {
  if (group.superseded === true) return 'superseded';
  return group.row.staleness === 'stale' || group.row.staleness === 'current' ? group.row.staleness : 'unknown';
}

export type EvidenceVersionStatus = 'match' | 'mismatch' | 'unknown';

/**
 * The version pin is the record's own dataset identity; the current dataset
 * version is read once when the index opens. This comparison is display-only:
 * it never writes back to the record or triggers a bundle check.
 */
export function versionStatusOf(
  group: EvidenceFindingGroup,
  currentVersion: string | null | undefined,
): EvidenceVersionStatus {
  if (currentVersion === null || currentVersion === undefined || currentVersion === '') return 'unknown';
  const pin = group.row.datasetVersion;
  if (pin === '' || pin === MISSING_DATASET) return 'unknown';
  return pin === currentVersion ? 'match' : 'mismatch';
}

function searchTextOf(group: EvidenceFindingGroup): string {
  const values: string[] = [
    group.row.finding,
    group.row.subject,
    group.row.recordId,
    group.row.nodeId,
    group.row.projectName ?? '',
    group.row.projectId ?? '',
    group.row.kind,
    group.row.condition,
    group.row.datasetVersion,
  ];
  for (const record of group.records) {
    values.push(
      text(record.labels?.src),
      text(record.labels?.dst),
      text(record.subject?.id),
      text(record.subject?.label),
      text(record.payload?.pair_id),
      text(record.payload?.module_label),
    );
    const pair = record.provenance?.pair ?? record.payload?.pair;
    for (const endpoint of [pair?.src, pair?.dst, record.payload?.root, record.payload?.entity]) {
      values.push(text(endpoint?.id), text(endpoint?.label));
    }
    const relations = Array.isArray(record.payload?.relations) ? record.payload.relations : [];
    for (const relation of relations) {
      const edge = relation?.edge ?? relation;
      for (const endpoint of [edge?.src, edge?.dst, relation?.src, relation?.dst]) {
        values.push(text(endpoint?.id), text(endpoint?.label));
      }
    }
    for (const edge of Array.isArray(record.payload?.direct?.edges) ? record.payload.direct.edges : []) {
      values.push(text(edge?.src?.id), text(edge?.dst?.id));
    }
  }
  return values.filter((value) => value !== '').join('\n').toLocaleLowerCase();
}

function matchesFacet(values: string[], selected: string[]): boolean {
  if (selected.length === 0) return true;
  return values.some((value) => selected.includes(value));
}

export function matchesIndexFilter(
  group: EvidenceFindingGroup,
  filter: EvidenceIndexFilter,
  currentVersion?: string | null,
): boolean {
  const search = filter.search.trim().toLocaleLowerCase();
  if (search !== '' && !searchTextOf(group).includes(search)) return false;

  if (!matchesFacet([projectKeyOf(group)], filter.project)) return false;
  if (!matchesFacet([group.row.datasetVersion || MISSING_DATASET], filter.dataset)) return false;
  if (!matchesFacet([group.row.condition || MISSING_CONDITION], filter.condition)) return false;
  if (!matchesFacet(evidenceEntityTypes(group.record), filter.entityType)) return false;
  if (!matchesFacet([group.currentState || MISSING_VALIDATION], filter.validation)) return false;
  if (!matchesFacet([group.row.confidenceLevel], filter.confidence)) return false;
  if (!matchesFacet([hypothesisStatusOf(group)], filter.hypothesis)) return false;
  if (!matchesFacet([group.row.fixture ? 'fixture' : 'live'], filter.fixture)) return false;
  if (!matchesFacet([stalenessOf(group)], filter.staleness)) return false;
  if (!matchesFacet([versionStatusOf(group, currentVersion)], filter.version)) return false;
  if (!matchesFacet([group.row.queryDirection ?? 'not_recorded'], filter.direction)) return false;
  if (!matchesFacet([group.row.kind], filter.kind)) return false;
  return true;
}

export function filterEvidenceGroups(
  groups: EvidenceFindingGroup[],
  filter: EvidenceIndexFilter,
  currentVersion?: string | null,
): EvidenceFindingGroup[] {
  return groups.filter((group) => matchesIndexFilter(group, filter, currentVersion));
}

function isMissing(value: string | number | null | undefined): boolean {
  return value === null || value === undefined || value === '';
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePrimitive(a: string | number, b: string | number): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const left = String(a);
  const right = String(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

type SortValue = string | number | null;

function sortValueOf(group: EvidenceFindingGroup, key: EvidenceSortKey): SortValue {
  switch (key) {
    case 'time':
      return group.row.capturedAt;
    case 'q':
      return group.row.q;
    case 'pAdj':
      return group.row.pAdj;
    case 'absEstimate':
      return group.row.estimate === null ? null : Math.abs(group.row.estimate);
    case 'nEff':
      return group.row.nEff;
    case 'label':
      return group.row.subject.toLocaleLowerCase();
  }
}

function compareSortValues(a: SortValue, b: SortValue, direction: EvidenceSortDirection): number {
  const aMissing = isMissing(a);
  const bMissing = isMissing(b);
  // Missing values never move: they stay last in both sort directions.
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;
  const value = comparePrimitive(a as string | number, b as string | number);
  return direction === 'asc' ? value : -value;
}

export function sortEvidenceGroups(
  groups: EvidenceFindingGroup[],
  key: EvidenceSortKey = 'time',
  direction: EvidenceSortDirection = key === 'time' || key === 'absEstimate' || key === 'nEff' ? 'desc' : 'asc',
): EvidenceFindingGroup[] {
  return [...groups].sort((a, b) => {
    const primary = compareSortValues(sortValueOf(a, key), sortValueOf(b, key), direction);
    if (primary !== 0) return primary;
    return compareIds(a.row.recordId, b.row.recordId) || compareIds(a.key, b.key);
  });
}

export interface EvidencePage {
  rows: EvidenceFindingGroup[];
  page: number;
  pageSize: number;
  total: number;
  pageCount: number;
}

export function paginateGroups(
  groups: EvidenceFindingGroup[],
  page: number,
  pageSize: number = INDEX_PAGE_SIZE,
): EvidencePage {
  const total = groups.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const clamped = Math.min(Math.max(1, Math.trunc(page) || 1), pageCount);
  const start = (clamped - 1) * pageSize;
  return {
    rows: groups.slice(start, start + pageSize),
    page: clamped,
    pageSize,
    total,
    pageCount,
  };
}

function uniqueWithMissing(values: Array<string | null | undefined>, missing: string): string[] {
  const present = [...new Set(values.filter((value): value is string => typeof value === 'string' && value !== ''))];
  present.sort((a, b) => compareIds(a, b));
  // The missing bucket is always offered, even when the current scan has no
  // such row: a later scan must not silently lose the ability to filter it.
  if (!present.includes(missing)) present.push(missing);
  return present;
}

function uniqueValues(values: string[]): string[] {
  return [...new Set(values.filter((value) => value !== ''))].sort((a, b) => compareIds(a, b));
}

/** Filter options are derived from the loaded set plus the fixed missing
 *  buckets, so a missing value is selectable instead of disappearing. */
export function indexFilterOptions(groups: EvidenceFindingGroup[]): IndexFilterOptions {
  const projects = new Map<string, string>();
  for (const group of groups) {
    const value = projectKeyOf(group);
    const label = value === 'current' ? '当前画布' : group.row.projectName ?? group.row.projectId ?? value;
    projects.set(value, label);
  }
  return {
    projects: [...projects.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => compareIds(a.label, b.label) || compareIds(a.value, b.value)),
    dataset: uniqueWithMissing(groups.map((group) => group.row.datasetVersion), MISSING_DATASET),
    condition: uniqueWithMissing(groups.map((group) => group.row.condition), MISSING_CONDITION),
    entityType: uniqueValues(groups.flatMap((group) => evidenceEntityTypes(group.record))),
    validation: VALIDATION_ORDER,
    confidence: CONFIDENCE_ORDER,
    hypothesis: HYPOTHESIS_STATUS_ORDER,
    fixture: FIXTURE_ORDER,
    staleness: STALENESS_ORDER,
    version: VERSION_ORDER,
    direction: ['both', 'out', 'in', 'not_recorded'],
    kind: uniqueValues(groups.map((group) => group.row.kind)),
  };
}

export interface EvidenceStaleSummary {
  /** Findings in the loaded scan; the summary never claims to cover more. */
  scope: number;
  superseded: number;
  stale: number;
  versionMismatch: number;
  current: number;
  unknown: number;
}

/**
 * Stale/version summary over finding groups, not node or turn rows. Categories
 * may overlap (a current row can also be a version mismatch); superseded rows
 * are kept out of the other buckets so "已过期" and "已被替代" stay distinct.
 */
export function staleSummary(
  groups: EvidenceFindingGroup[],
  currentVersion?: string | null,
): EvidenceStaleSummary {
  const summary: EvidenceStaleSummary = {
    scope: groups.length,
    superseded: 0,
    stale: 0,
    versionMismatch: 0,
    current: 0,
    unknown: 0,
  };
  for (const group of groups) {
    const staleness = group.row.staleness === 'stale' || group.row.staleness === 'current'
      ? group.row.staleness
      : 'unknown';
    if (group.superseded === true) summary.superseded += 1;
    if (staleness === 'stale') summary.stale += 1;
    else if (staleness === 'current') summary.current += 1;
    else summary.unknown += 1;
    if (staleness !== 'stale' && versionStatusOf(group, currentVersion) === 'mismatch') {
      summary.versionMismatch += 1;
    }
  }
  return summary;
}

export function filterCount(filter: EvidenceIndexFilter): number {
  return Object.entries(filter).reduce(
    (sum, [key, value]) => (key === 'search' ? sum + (value === '' ? 0 : 1) : sum + (value as string[]).length),
    0,
  );
}
