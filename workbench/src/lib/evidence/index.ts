// Ported from vendor/thoughtdag/src/lib/evidence/index.ts at ThoughtDAG 0.5.22
// (MIT). Keep this the single evidence projection: the canvas, index,
// inspector and compare views all read it.

import type {
  EvidenceKind,
  EvidenceQueryDirection,
  EvidenceRecord,
  EvidenceStats,
  EvidenceValidation,
  EvidenceValidationState,
} from './types.ts';
import { evidenceAnatomy } from './anatomy.ts';
import {
  confidenceReasons,
  findingKeyFor,
  isCitable,
  normalizeEvidenceRecord,
} from './record.ts';

/** Projection-only row for the Phase 2 evidence index. A row points at one
 *  node's primary record; it never copies the payload, attempts, narration or
 *  raw JSON, and it never becomes a second evidence store. */
export interface EvidenceIndexMeta {
  projectId?: string | null;
  projectName?: string | null;
  nodeId: string;
  /** Node-level time fallback when the record has no capturedAt. */
  at?: string | null;
  /** A validated replay node supersedes this node. */
  superseded?: boolean;
  /** The new replay node, when it already carries a record. */
  supersededBy?: EvidenceRecord | null;
  supersededByNodeId?: string | null;
  /** Old node id when this node is itself a replay request. */
  replayOf?: string | null;
}

export interface EvidenceIndexRow {
  projectId: string | null;
  projectName: string | null;
  nodeId: string;
  recordId: string;
  kind: EvidenceKind;
  finding: string;
  subject: string;
  /** Pair endpoints for the flat export; the subject is the fallback source. */
  srcType: string | null;
  srcId: string | null;
  srcLabel: string | null;
  dstType: string | null;
  dstId: string | null;
  dstLabel: string | null;
  condition: string;
  datasetVersion: string;
  statName: string;
  statLabel: string;
  estimate: number | null;
  /** Phase 1 formatted strings — the index never formats numbers itself. */
  estimateText: string;
  ciText: string;
  nEffText: string;
  pAdjText: string;
  qText: string;
  familyText: string;
  confidenceText: string;
  validationText: string;
  direction: '+' | '-' | null;
  queryDirection: EvidenceQueryDirection | null;
  ciLow: number | null;
  ciHigh: number | null;
  nEff: number | null;
  nDenominator: number | null;
  pRaw: number | null;
  pAdj: number | null;
  q: number | null;
  familyUnit: string | null;
  familySize: number | null;
  familyBatch: string | null;
  method: string | null;
  analysisId: string | null;
  validationState: EvidenceValidationState | null;
  attemptCount: number;
  failedAttemptCount: number;
  /** Stable content identity shared by every turn that answered this finding. */
  findingKey: string;
  /** 1-based turn index in the source session, when known. */
  turn: number | null;
  branch: string | null;
  confidenceLevel: EvidenceStats['confidence']['level'];
  confidenceReasons: string[];
  confidenceReasonCodes: string[];
  staleness: string;
  fixture: boolean;
  citable: boolean;
  /** The answer's own scan-coverage declaration (`scan_summary`, …) or null.
   *  A cross-condition comparison needs it on both sides; nothing infers it. */
  scanCoverage: string | null;
  hypothesis: EvidenceRecord['hypothesis'];
  capturedAt: string | null;
  collectionSize: number | null;
  relationCount: number | null;
}

export interface EvidenceIndexEntry {
  record: EvidenceRecord;
  meta: EvidenceIndexMeta;
}

function collectionSizeOf(record: EvidenceRecord): number | null {
  if (record.kind === 'entity_relations' || record.kind === 'entity_neighborhood') {
    const relations = Array.isArray(record.payload.relations) ? record.payload.relations : [];
    return relations.length;
  }
  if (record.kind === 'module_stability' && record.payload.scope === 'module') {
    return Array.isArray(record.payload.pairs) ? record.payload.pairs.length : null;
  }
  return null;
}

function endpointsOf(record: EvidenceRecord): { src?: Record<string, any>; dst?: Record<string, any> } {
  const pair = record.provenance?.pair ?? record.payload?.pair;
  if (pair?.src !== undefined || pair?.dst !== undefined) {
    return { src: pair?.src as Record<string, any> | undefined, dst: pair?.dst as Record<string, any> | undefined };
  }
  return { src: record.subject as Record<string, any> | undefined };
}

export function evidenceIndexRow(
  recordInput: EvidenceRecord,
  meta: EvidenceIndexMeta,
): EvidenceIndexRow {
  const record = normalizeEvidenceRecord(recordInput);
  const anatomy = evidenceAnatomy(record);
  const stats = record.stats;
  const relations = anatomy.relations.length;
  const endpoints = endpointsOf(record);
  return {
    projectId: meta.projectId ?? null,
    projectName: meta.projectName ?? null,
    nodeId: meta.nodeId,
    recordId: record.id,
    kind: record.kind,
    finding: anatomy.finding.sentence,
    subject: anatomy.header.pairText,
    srcType: typeof endpoints.src?.type === 'string' ? endpoints.src.type : null,
    srcId: typeof endpoints.src?.id === 'string' ? endpoints.src.id : null,
    srcLabel: record.labels?.src ?? (typeof endpoints.src?.label === 'string' ? endpoints.src.label : null),
    dstType: typeof endpoints.dst?.type === 'string' ? endpoints.dst.type : null,
    dstId: typeof endpoints.dst?.id === 'string' ? endpoints.dst.id : null,
    dstLabel: record.labels?.dst ?? (typeof endpoints.dst?.label === 'string' ? endpoints.dst.label : null),
    condition: anatomy.header.condition,
    datasetVersion: anatomy.header.datasetVersion,
    statName: stats?.statName ?? 'not_recorded',
    statLabel: anatomy.primary.statText,
    estimate: stats?.estimate ?? null,
    estimateText: anatomy.primary.estimateText,
    ciText: anatomy.primary.ciText,
    nEffText: anatomy.primary.nEffText,
    pAdjText: anatomy.primary.pAdjText,
    qText: anatomy.primary.qText,
    familyText: anatomy.primary.familyText,
    confidenceText: anatomy.primary.confidenceText,
    validationText: anatomy.header.validationText,
    direction: stats?.direction ?? null,
    queryDirection: record.queryDirection ?? null,
    ciLow: stats?.ci?.low ?? null,
    ciHigh: stats?.ci?.high ?? null,
    nEff: stats?.nEff ?? null,
    nDenominator: stats?.nDenominator ?? null,
    pRaw: stats?.pRaw ?? null,
    pAdj: stats?.pAdj ?? null,
    q: stats?.q ?? null,
    familyUnit: stats?.family?.unit ?? null,
    familySize: stats?.family?.size ?? null,
    familyBatch: stats?.family?.batch ?? null,
    method: stats?.method ?? null,
    analysisId: record.provenance?.analysisId ?? null,
    validationState: record.validation?.state ?? null,
    attemptCount: record.validation?.attempts?.length ?? 0,
    failedAttemptCount: record.validation?.attempts?.filter((attempt) => !attempt.ok).length ?? 0,
    findingKey: record.findingKey ?? findingKeyFor(record),
    turn: record.turn ?? record.provenance?.turn ?? null,
    branch: record.branch ?? record.provenance?.branch ?? null,
    confidenceLevel: stats?.confidence.level ?? 'unknown',
    confidenceReasons: confidenceReasons(stats),
    confidenceReasonCodes: stats?.confidence.reasons ?? [],
    staleness: anatomy.header.staleness,
    fixture: anatomy.header.fixture,
    citable: isCitable(record),
    scanCoverage: typeof record.payload?.coverage === 'string' && record.payload.coverage !== ''
      ? record.payload.coverage
      : null,
    hypothesis: record.hypothesis ?? null,
    capturedAt: record.capturedAt ?? meta.at ?? null,
    collectionSize: collectionSizeOf(record),
    relationCount: relations > 0 ? relations : null,
  };
}

function compareTimeDesc(a: string | null, b: string | null): number {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a < b ? 1 : a > b ? -1 : 0;
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Stable projection order: newest first, missing time last, record id as the
 *  tie-break. Filtering and paging are not part of this layer yet. */
export function evidenceIndex(entries: EvidenceIndexEntry[]): EvidenceIndexRow[] {
  return entries
    .map((entry) => evidenceIndexRow(entry.record, entry.meta))
    .sort((a, b) => compareTimeDesc(a.capturedAt, b.capturedAt) || compareIds(a.recordId, b.recordId));
}

/** One finding and every turn that produced it. Turns are never merged: the
 *  group keeps each projected row (with its own attempts/validation) and only
 *  aggregates counts for the collapsed row. */
export interface EvidenceFindingGroup {
  /** Project-scoped group key. Two canvases that store the same finding stay
   *  separate rows; `findingKey` is the content identity shared by turns. */
  key: string;
  findingKey: string;
  entries: EvidenceIndexEntry[];
  /** Same order as `entries` (oldest turn first). */
  rows: EvidenceIndexRow[];
  records: EvidenceRecord[];
  /** The newest turn in scan order; its validation is "current". */
  row: EvidenceIndexRow;
  record: EvidenceRecord;
  meta: EvidenceIndexMeta;
  turns: number;
  attempts: number;
  failures: number;
  /** True when a validated/repaired replay record supersedes this finding. */
  superseded?: boolean;
  /** The replay record, when the new turn already produced one. */
  supersededBy?: EvidenceRecord | null;
  supersededByNodeId?: string | null;
  currentValidation?: EvidenceValidation;
  currentState: EvidenceValidationState | 'unrecorded';
}

function compareTimeAsc(a: string | null, b: string | null): number {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Group records by `findingKey` (one finding = one subject/condition/
 *  dataset/analysis, regardless of how many turns answered it). Rows inside a
 *  group stay oldest-first so the last entry is the current answer; group
 *  order follows the newest answer, like `evidenceIndex`. */
export function evidenceFindingGroups(entries: EvidenceIndexEntry[]): EvidenceFindingGroup[] {
  const buckets = new Map<string, Array<{ entry: EvidenceIndexEntry; row: EvidenceIndexRow }>>();
  for (const entry of entries) {
    if (!entry?.record) continue;
    const row = evidenceIndexRow(entry.record, entry.meta);
    // Group inside one canvas: the index scans every project, and merging two
    // canvases would hide which project owns the answer. Turns of the same
    // finding in one canvas still share `findingKey`.
    const key = `${row.projectId ?? 'current'}::${row.findingKey}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push({ entry, row });
    else buckets.set(key, [{ entry, row }]);
  }
  const groups = [...buckets.entries()].map(([key, turns]) => {
    turns.sort((a, b) => compareTimeAsc(a.row.capturedAt, b.row.capturedAt) || compareIds(a.row.recordId, b.row.recordId));
    const latest = turns[turns.length - 1];
    const withValidation = [...turns].reverse().find((turn) => turn.entry.record.validation !== undefined);
    const currentValidation = withValidation?.entry.record.validation;
    const supersededTurn = [...turns].reverse().find((turn) => turn.entry.meta.superseded === true);
    return {
      key,
      findingKey: latest.row.findingKey,
      entries: turns.map((turn) => turn.entry),
      rows: turns.map((turn) => turn.row),
      records: turns.map((turn) => turn.entry.record),
      row: latest.row,
      record: latest.entry.record,
      meta: latest.entry.meta,
      turns: turns.length,
      attempts: turns.reduce((sum, turn) => sum + turn.row.attemptCount, 0),
      failures: turns.reduce((sum, turn) => sum + turn.row.failedAttemptCount, 0),
      superseded: supersededTurn !== undefined,
      supersededBy: supersededTurn?.entry.meta.supersededBy ?? null,
      supersededByNodeId: supersededTurn?.entry.meta.supersededByNodeId ?? null,
      currentValidation,
      currentState: (currentValidation?.state ?? 'unrecorded') as EvidenceValidationState | 'unrecorded',
    };
  });
  return groups.sort((a, b) => compareTimeDesc(a.row.capturedAt, b.row.capturedAt) || compareIds(a.key, b.key));
}

export interface EvidenceIndexSummary {
  total: number;
  citable: number;
  fixture: number;
  stale: number;
  current: number;
  unchecked: number;
  repaired: number;
  failed: number;
  byKind: Record<string, number>;
}export function indexSummary(rows: EvidenceIndexRow[]): EvidenceIndexSummary {
  const byKind: Record<string, number> = {};
  const summary: EvidenceIndexSummary = {
    total: rows.length,
    citable: 0,
    fixture: 0,
    stale: 0,
    current: 0,
    unchecked: 0,
    repaired: 0,
    failed: 0,
    byKind,
  };
  for (const row of rows) {
    byKind[row.kind] = (byKind[row.kind] ?? 0) + 1;
    if (row.citable) summary.citable += 1;
    if (row.fixture) summary.fixture += 1;
    if (row.staleness === 'stale') summary.stale += 1;
    else if (row.staleness === 'current') summary.current += 1;
    else summary.unchecked += 1;
    if (row.validationState === 'repaired') summary.repaired += 1;
    if (row.validationState === 'failed') summary.failed += 1;
  }
  return summary;
}
