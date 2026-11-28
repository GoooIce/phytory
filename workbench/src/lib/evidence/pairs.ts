// Phase 2 module-pair table: one projection of the module-stability record's
// `pairs` collection, shared by the index detail and the CSV export. The table
// never re-runs the stability audit and never creates a second pair model.

import type { EvidenceRecord } from './types.ts';
import { csvCell } from './export.ts';

export type PairSortKey = 'q' | 'status' | 'selection';
export type PairSortDirection = 'asc' | 'desc';

export interface ModulePairRow {
  pairId: string;
  srcId: string;
  dstId: string;
  selection: string;
  status: string;
  discoveryRho: number | null;
  holdoutRho: number | null;
  q: number | null;
  reason: string | null;
  moduleLabel: string;
  condition: string;
  datasetVersion: string;
  familyUnit: string;
  familySize: number | null;
  fixture: boolean;
}

const STATUS_ORDER = ['stable', 'inconclusive', 'unstable', 'not_run'];
const SELECTION_ORDER = ['core', 'random'];

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Only a module-scope record hosts the pair table; a single pair record is
 *  already the specimen's primary band and has no collection to expand. */
export function modulePairs(record: EvidenceRecord): ModulePairRow[] {
  if (record.kind !== 'module_stability' || record.payload?.scope !== 'module') return [];
  const raw = Array.isArray(record.payload.pairs) ? record.payload.pairs : [];
  const fixture = record.fixture === true || record.provenance?.fixture === true;
  return raw.map((pair: Record<string, any>, index: number) => ({
    pairId: text(pair.pair_id, `${text(pair.src_id, 'src')}-${text(pair.dst_id, 'dst')}-${index + 1}`),
    srcId: text(pair.src_id, 'not_recorded'),
    dstId: text(pair.dst_id, 'not_recorded'),
    selection: text(pair.selection, 'not_recorded'),
    status: text(pair.status, 'not_run'),
    discoveryRho: num(pair.discovery_rho),
    holdoutRho: num(pair.holdout_rho),
    q: num(pair.q_value),
    reason: typeof pair.reason === 'string' && pair.reason !== '' ? pair.reason : null,
    moduleLabel: text(record.payload.module_label, 'not_recorded'),
    condition: text(record.condition ?? record.provenance?.condition, 'not_recorded'),
    datasetVersion: text(
      record.datasetVersion ?? record.provenance?.datasetVersion ?? record.payload.dataset_version,
      'not_recorded',
    ),
    familyUnit: text(record.payload.family_unit, 'condition × module'),
    familySize: num(record.payload.family_size),
    fixture,
  }));
}

function rank(value: string, order: string[]): number {
  const index = order.indexOf(value);
  return index < 0 ? order.length : index;
}

function compareNullable(
  a: number | null,
  b: number | null,
  direction: PairSortDirection,
): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const value = a - b;
  return direction === 'asc' ? value : -value;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortPairs(
  rows: ModulePairRow[],
  key: PairSortKey = 'q',
  direction: PairSortDirection = 'asc',
): ModulePairRow[] {
  return [...rows].sort((left, right) => {
    let primary = 0;
    if (key === 'q') {
      primary = compareNullable(left.q, right.q, direction);
    } else if (key === 'status') {
      primary = compareNullable(
        rank(left.status, STATUS_ORDER),
        rank(right.status, STATUS_ORDER),
        direction,
      );
      if (left.status === right.status) primary = 0;
    } else {
      primary = compareNullable(
        left.selection === 'not_recorded' ? null : rank(left.selection, SELECTION_ORDER),
        right.selection === 'not_recorded' ? null : rank(right.selection, SELECTION_ORDER),
        direction,
      );
    }
    if (primary !== 0) return primary;
    return compareText(left.pairId, right.pairId);
  });
}

const PAIR_COLUMNS: Array<[string, (row: ModulePairRow) => string | number | null]> = [
  ['module_label', (row) => row.moduleLabel],
  ['condition', (row) => row.condition],
  ['dataset_version', (row) => row.datasetVersion],
  ['family_unit', (row) => row.familyUnit],
  ['family_size', (row) => row.familySize ?? 'not_recorded'],
  ['fixture', (row) => (row.fixture ? 'true' : 'false')],
  ['pair_id', (row) => row.pairId],
  ['src_id', (row) => row.srcId],
  ['dst_id', (row) => row.dstId],
  ['selection', (row) => row.selection],
  ['status', (row) => row.status],
  ['discovery_rho', (row) => row.discoveryRho ?? 'not_run'],
  ['holdout_rho', (row) => row.holdoutRho ?? 'not_run'],
  ['q', (row) => row.q ?? 'not_run'],
  ['reason', (row) => row.reason ?? 'not_recorded'],
];

/** CSV of exactly the rows (and order) the table is showing. */
export function pairCsv(rows: ModulePairRow[], record: EvidenceRecord): string {
  const fixture = record.fixture === true || record.provenance?.fixture === true;
  const lines = [
    PAIR_COLUMNS.map(([name]) => csvCell(name)).join(','),
    ...rows.map((row) => PAIR_COLUMNS.map(([, get]) => csvCell(get(row))).join(',')),
  ];
  return `${fixture ? '# 离线样例（内部使用）\r\n' : ''}${lines.join('\r\n')}\r\n`;
}
