import { writeClipboardText } from '../browser-compat.ts';
import { BRAND } from '../brand.ts';
import { methodsCitation } from './record.ts';
import type { EvidenceFindingGroup } from './index.ts';
import { stalenessOf, type EvidenceIndexFilter, type EvidenceSortDirection, type EvidenceSortKey } from './query.ts';
import type { EvidenceRecord } from './types.ts';

/** The filtered/sorted view a CSV or JSON export was taken from. */
export interface ExportQuery {
  filter: EvidenceIndexFilter;
  sortKey: EvidenceSortKey;
  sortDirection: EvidenceSortDirection;
  currentVersion?: string | null;
  scope?: 'view' | 'selected';
}

// Client-side export only: no server write path, no evidence mutation. One
// row per finding, with the turns that answered it kept inspectable in
// `turns_detail`. The audit bundle lives in audit.ts because it is hash-gated.

export function downloadText(filename: string, text: string, type: string): void {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function timestampSlug(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  // Spreadsheet formula injection: prefix untrusted text, but leave numeric
  // fields (including negative estimates) numeric.
  const numeric = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(text);
  const safe = !numeric && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** Flat export columns. The names are the stable contract; UI labels stay
 *  separate. Missing values use explicit tokens instead of empty cells. */
const CSV_COLUMNS: Array<[string, (group: EvidenceFindingGroup) => string | number | null]> = [
  ['finding_key', (group) => group.key],
  ['project_id', (group) => group.row.projectId ?? 'current'],
  ['project_name', (group) => group.row.projectName ?? 'not_recorded'],
  ['node_id', (group) => group.row.nodeId],
  ['record_id', (group) => group.row.recordId],
  ['record_ids', (group) => group.rows.map((row) => row.recordId).join('|')],
  ['turn', (group) => group.row.turn ?? 'not_recorded'],
  ['branch', (group) => group.row.branch ?? 'none'],
  ['attempt_count', (group) => group.attempts],
  ['kind', (group) => group.row.kind],
  ['finding', (group) => group.row.finding],
  ['src_type', (group) => group.row.srcType ?? 'not_recorded'],
  ['src_label', (group) => group.row.srcLabel ?? 'label_missing'],
  ['src_id', (group) => group.row.srcId ?? 'not_recorded'],
  ['dst_type', (group) => group.row.dstType ?? 'not_recorded'],
  ['dst_label', (group) => group.row.dstLabel ?? 'label_missing'],
  ['dst_id', (group) => group.row.dstId ?? 'not_recorded'],
  ['condition', (group) => group.row.condition],
  ['dataset_version', (group) => group.row.datasetVersion],
  ['stat_name', (group) => group.row.statName],
  ['stat_label', (group) => group.row.statLabel],
  ['estimate', (group) => group.row.estimate ?? 'not_recorded'],
  ['direction', (group) => group.row.direction ?? 'not_recorded'],
  ['ci_low', (group) => group.row.ciLow ?? 'not_computed'],
  ['ci_high', (group) => group.row.ciHigh ?? 'not_computed'],
  ['n_eff', (group) => group.row.nEff ?? 'not_recorded'],
  ['n_denominator', (group) => group.row.nDenominator ?? 'not_recorded'],
  ['p_raw', (group) => group.row.pRaw ?? 'not_recorded'],
  ['p_adj', (group) => group.row.pAdj ?? 'not_recorded'],
  ['q', (group) => group.row.q ?? 'not_recorded'],
  ['family_unit', (group) => group.row.familyUnit ?? 'not_recorded'],
  ['family_size', (group) => group.row.familySize ?? 'not_recorded'],
  ['family_batch', (group) => group.row.familyBatch ?? 'not_recorded'],
  ['method', (group) => group.row.method ?? 'not_recorded'],
  ['analysis_id', (group) => group.row.analysisId ?? 'not_recorded'],
  ['hypothesis_id', (group) => group.row.hypothesis?.id ?? 'not_linked'],
  ['hypothesis_revision', (group) => group.row.hypothesis?.revision ?? 'not_linked'],
  ['hypothesis_status', (group) => group.row.hypothesis?.status ?? 'not_linked'],
  ['validation_state', (group) => group.currentState],
  ['confidence_level', (group) => group.row.confidenceLevel],
  ['confidence_reasons', (group) => group.row.confidenceReasons.join('; ') || 'none'],
  ['staleness', (group) => stalenessOf(group)],
  ['fixture', (group) => (group.row.fixture ? 'true' : 'false')],
  // Claimability travels with the artifact: a reader holding only this file
  // must be able to tell whether the row may be cited and why not.
  ['citable', (group) => (group.row.citable ? 'true' : 'false')],
  ['missing_reason', (group) => missingReasonOf(group)],
  ['scan_coverage', (group) => group.row.scanCoverage ?? 'not_recorded'],
  ['relation_count', (group) => group.row.collectionSize ?? group.row.relationCount ?? 0],
  ['replay_of', (group) => group.meta.replayOf ?? 'none'],
  ['superseded_by', (group) => group.supersededByNodeId ?? 'none'],
];

/** Why a single row may not be cited on its own. The comparison gate adds its
 *  own causes (scan coverage, cross-version); this is the row's own answer. */
export function missingReasonOf(group: EvidenceFindingGroup): string {
  const reasons: string[] = [];
  if (group.row.fixture) reasons.push('fixture');
  if (stalenessOf(group) === 'stale') reasons.push('stale');
  if (!group.row.citable && !group.row.fixture) reasons.push('not_citable');
  return reasons.length === 0 ? 'none' : reasons.join(';');
}

function selectedGroups(groups: EvidenceFindingGroup[], includeFixtures: boolean): EvidenceFindingGroup[] {
  return groups.filter((group) => includeFixtures || !group.row.fixture);
}

function excludedFixtureCount(groups: EvidenceFindingGroup[], includeFixtures: boolean): number {
  return includeFixtures ? 0 : groups.filter((group) => group.row.fixture).length;
}

function scopeOf(query: ExportQuery | undefined): 'view' | 'selected' {
  return query?.scope ?? 'view';
}

export function evidenceCsvText(
  groups: EvidenceFindingGroup[],
  includeFixtures: boolean,
): { selected: EvidenceFindingGroup[]; text: string } {
  const selected = selectedGroups(groups, includeFixtures);
  const lines = [
    CSV_COLUMNS.map(([name]) => csvCell(name)).join(','),
    ...selected.map((group) => CSV_COLUMNS.map(([, get]) => csvCell(get(group))).join(',')),
  ];
  return { selected, text: `\uFEFF${lines.join('\r\n')}\r\n` };
}

export function evidenceJsonEnvelope(
  groups: EvidenceFindingGroup[],
  includeFixtures: boolean,
  scope: string,
  query?: ExportQuery,
): { selected: EvidenceFindingGroup[]; envelope: Record<string, unknown> } {
  const selected = selectedGroups(groups, includeFixtures);
  return {
    selected,
    envelope: {
      export_schema_version: 2,
      schema_version: 2,
      exported_at: new Date().toISOString(),
      scope: scopeOf(query),
      scan_scope: scope,
      unit: 'finding',
      include_fixtures: includeFixtures,
      excluded_fixture_count: excludedFixtureCount(groups, includeFixtures),
      filters: query?.filter ?? null,
      sort: query === undefined ? null : { key: query.sortKey, direction: query.sortDirection },
      current_dataset_version: query?.currentVersion ?? null,
      findings: selected.length,
      records: selected.map((group) => ({
        ...group.row,
        finding_key: group.key,
        missing_reason: missingReasonOf(group),
        turns: group.turns,
        branches: group.rows.map((row) => row.branch ?? 'none'),
        submit_answers: group.records.filter(record => !record.provenance.research)
          .reduce((sum, record) => sum + (record.validation?.attempts.length ?? 0), 0),
        ...(group.records.some(record => record.provenance.research) ? { research_publications: group.records.filter(record => record.provenance.research)
          .reduce((sum, record) => sum + (record.validation?.attempts.length ?? 0), 0) } : {}),
        repairs: group.failures,
        attempt_count: group.attempts,
        record_ids: group.rows.map((row) => row.recordId),
        turns_detail: group.rows.map((row) => ({
          record_id: row.recordId,
          turn: row.turn,
          branch: row.branch,
          validation: row.validationState,
          submit_answers: group.records.find(record => record.id === row.recordId)?.provenance.research ? 0 : row.attemptCount,
          ...(group.records.find(record => record.id === row.recordId)?.provenance.research ? { research_publications: row.attemptCount } : {}),
          repairs: row.failedAttemptCount,
          captured_at: row.capturedAt,
        })),
        citation: methodsCitation(group.record, 'provenance'),
        lineage: {
          replay_of: group.meta.replayOf ?? null,
          superseded: group.superseded === true,
          superseded_by: group.supersededByNodeId ?? null,
        },
        fixture: group.row.fixture,
        citable: group.row.citable,
      })),
    },
  };
}

export function exportEvidenceCsv(
  groups: EvidenceFindingGroup[],
  includeFixtures: boolean,
): number {
  const { selected, text } = evidenceCsvText(groups, includeFixtures);
  if (selected.length === 0) return 0;
  downloadText(
    `${BRAND.filePrefix}-evidence-${timestampSlug()}${includeFixtures ? '-fixtures' : ''}.csv`,
    text,
    'text/csv;charset=utf-8',
  );
  return selected.length;
}

export function exportEvidenceJson(
  groups: EvidenceFindingGroup[],
  includeFixtures: boolean,
  scope: string,
  query?: ExportQuery,
): number {
  const { selected, envelope } = evidenceJsonEnvelope(groups, includeFixtures, scope, query);
  if (selected.length === 0) return 0;
  downloadText(
    `${BRAND.filePrefix}-evidence-${timestampSlug()}${includeFixtures ? '-fixtures' : ''}.json`,
    JSON.stringify(envelope, null, 2),
    'application/json',
  );
  return selected.length;
}

export async function copyCitation(record: EvidenceRecord): Promise<boolean> {
  try {
    await writeClipboardText(methodsCitation(record, 'methods'));
    return true;
  } catch {
    return false;
  }
}
