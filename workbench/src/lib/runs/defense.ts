// Phase 2A F6 defense card and local decision projections.
//
// The card is built from the ledger's read-only detail: the four typed
// investigations, the alternatives, the claim labels, and rediscovery. It
// never edits a status, writes the registry, or invents a missing number. The
// last human decision lives in local storage, keyed by (hypothesis_id, revision).

import { thresholdProvenance, type ThresholdProvenance, type HypothesisDetail } from '../hypothesis/ledger.ts';

export const DEFENSE_TASKS = [
  { taskType: 'partial_correlation', label: 'partial_correlation' },
  { taskType: 'condition_specificity', label: 'condition_specificity' },
  { taskType: 'holdout_replication', label: 'holdout' },
  { taskType: 'negative_control', label: 'negative_control' },
] as const;

export type DefenseDecisionChoice = 'selected' | 'deferred' | 'rejected';

export const DECISION_CHOICES: DefenseDecisionChoice[] = ['selected', 'deferred', 'rejected'];

export const DECISION_LABELS: Record<DefenseDecisionChoice, string> = {
  selected: '采纳',
  deferred: '推迟',
  rejected: '拒绝',
};

export interface DefenseTaskRow {
  taskType: string;
  label: string;
  status: 'run' | 'not_run';
  n: number | null;
  condition: string | null;
  q: number | null;
  outcome: string | null;
  failureMode: string | null;
  runId: string | null;
  thresholdProvenance: ThresholdProvenance;
}

export interface DefenseAlternativeRow {
  alternative: string;
  discriminatingTest: string | null;
  status: string;
  outcome: string | null;
}

export interface DefenseRediscovery {
  rediscovered: number | null;
  vanished: number | null;
  reversed: number | null;
  selected: number | null;
}

export interface DefenseSupersededBy {
  runId: string | null;
  revision: number | null;
}

export interface DefenseCard {
  hypothesisId: string;
  revision: number | null;
  claimLevel: string | null;
  claimScope: string | null;
  evidenceLevel: string | null;
  crossConditionStatus: string | null;
  status: string;
  tasks: DefenseTaskRow[];
  alternatives: DefenseAlternativeRow[];
  alternativeStatus: 'closed' | 'open';
  vanished: boolean | null;
  rediscovery: DefenseRediscovery | null;
  advanceable: boolean | null;
  overrideReason: string | null;
  stale: boolean;
  staleReason: string | null;
  supersededBy: DefenseSupersededBy | null;
}

export interface DefenseLabels {
  claim_level?: string | null;
  claim_scope?: string | null;
  evidence_level?: string | null;
  cross_condition_status?: string | null;
}

export interface DefenseCardOptions {
  labels?: DefenseLabels | null;
  rediscovery?: DefenseRediscovery | null;
  currentRediscovery?: DefenseRediscovery | null;
  currentDatasetVersion?: string | null;
  supersededBy?: DefenseSupersededBy | null;
  overrideReason?: string | null;
}

export interface DefenseDecision {
  hypothesisId: string;
  revision: number;
  decision: DefenseDecisionChoice;
  decisionSource: 'human';
  reason: string;
  operator: string;
  budget: number;
  decidedAt: string;
}

export type DefenseStorage = Pick<Storage, 'getItem' | 'setItem'>;

const RUN_STATES = new Set(['run', 'ran', 'done', 'completed', 'complete', 'ok', 'supported', 'refuted', 'inconclusive', 'failed', 'error']);
const DECISION_KEY_PREFIX = 'genieyumi.defense.lastDecision.v1';

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function integer(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function record(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

function list(value: unknown): any[] {
  return Array.isArray(value) ? value : [];
}

export function canonicalTaskType(value: unknown): string | null {
  const name = text(value);
  if (name === 'holdout') return 'holdout_replication';
  return DEFENSE_TASKS.some((task) => task.taskType === name) ? name : null;
}

function investigationStatus(investigation: Record<string, any>): 'run' | 'not_run' {
  const execution = text(investigation.execution_status);
  if (execution !== null && RUN_STATES.has(execution.toLowerCase())) return 'run';
  if (Object.keys(record(investigation.latest_run)).length > 0) return 'run';
  return 'not_run';
}

function sameJson(left: unknown, right: unknown): boolean {
  if (left === null || right === null) return left === right;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((item, index) => sameJson(item, right[index]));
  }
  if (typeof left !== typeof right) return false;
  if (typeof left === 'object') {
    const a = record(left);
    const b = record(right);
    const aKeys = Object.keys(a).sort();
    const bKeys = Object.keys(b).sort();
    return aKeys.length === bKeys.length
      && aKeys.every((key, index) => key === bKeys[index] && sameJson(a[key], b[key]));
  }
  return typeof left !== 'undefined' && (typeof left !== 'number' || Number.isFinite(left)) && left === right;
}

function taskShape(value: unknown): Record<string, unknown> {
  const task = record(value);
  const decision = { ...record(task.decision) };
  delete decision.threshold_provenance;
  return { ...task, decision };
}

function boundThresholdProvenance(investigation: Record<string, any>, revisionTasks: Record<string, any>[]): ThresholdProvenance {
  const fullTask = record(investigation.task_spec);
  const summary = record(investigation.spec_summary);
  const condition = text(summary.condition);
  if (!Object.keys(fullTask).length || condition === null || text(fullTask.condition) !== condition) return 'not_recorded';
  const candidates = revisionTasks.filter((task) => {
    if (text(task.condition) !== condition || canonicalTaskType(task.task_type) !== canonicalTaskType(investigation.task_type)) return false;
    if (!sameJson(taskShape(fullTask), taskShape(task))) return false;
    const variant = text(investigation.variant);
    if (variant !== null && variant !== (text(task.variant) ?? text(task.salt))) return false;
    const decision = record(task.decision);
    if (['direction', 'alpha', 'min_effect', 'min_n'].some((key) => summary[key] != null && !sameJson(summary[key], decision[key]))) return false;
    const resultLabel = record(fullTask.decision).threshold_provenance;
    return resultLabel == null || resultLabel === decision.threshold_provenance;
  });
  return candidates.length === 1 ? thresholdProvenance(record(candidates[0].decision).threshold_provenance) : 'not_recorded';
}

export function defenseTasksFromInvestigations(investigations: unknown, decisionSpec?: unknown): DefenseTaskRow[] {
  const rows = list(investigations).map(record);
  const spec = record(decisionSpec);
  const revisionTasks = [spec.primary, ...list(spec.secondary)].map(record);
  return DEFENSE_TASKS.map((task) => {
    const matches = rows.filter((row) => canonicalTaskType(row.task_type) === task.taskType);
    const investigation = matches.find((row) => row.primary === true) ?? matches[0] ?? {};
    const spec = record(investigation.spec_summary);
    const latest = record(investigation.latest_run);
    const execution = text(investigation.execution_status);
    const status = investigationStatus(investigation);
    return {
      taskType: task.taskType,
      label: task.label,
      status,
      n: integer(latest.n),
      condition: text(spec.condition),
      q: number(latest.q_value),
      outcome: text(latest.outcome),
      failureMode: text(latest.failure_mode)
        ?? (execution !== null && ['error', 'failed'].includes(execution.toLowerCase()) ? 'execution_error' : null),
      runId: text(latest.run_id),
      thresholdProvenance: boundThresholdProvenance(investigation, revisionTasks),
    };
  });
}

export function defenseAlternatives(alternatives: unknown): {
  rows: DefenseAlternativeRow[];
  status: 'closed' | 'open';
} {
  const rows = list(alternatives).flatMap((item) => {
    const source = record(item);
    const alternative = text(source.alternative) ?? text(source.text);
    if (alternative === null) return [];
    const test = text(source.discriminating_test) ?? text(source.test);
    const status = text(source.status) ?? (text(source.test_status) === 'ran' ? 'run' : 'not_run');
    return [{
      alternative,
      discriminatingTest: test,
      status,
      outcome: text(source.outcome),
    }];
  });
  return {
    rows,
    status: rows.some((row) => row.discriminatingTest !== null) ? 'closed' : 'open',
  };
}

function rediscoveryState(rowsInput: unknown): {
  vanished: boolean | null;
  record: DefenseRediscovery | null;
} {
  const rows = list(rowsInput).map(record);
  // No record is not "did not vanish"; the card says not_recorded.
  if (rows.length === 0) return { vanished: null, record: null };
  const latest = rows[0];
  const outcome = text(latest.result);
  const contradictory = outcome !== 'vanished' && [text(latest.new_status), text(latest.status)].includes('vanished');
  const vanished = contradictory ? null : outcome === 'vanished' ? true : ['rediscovered', 'no_change', 'reversed'].includes(outcome ?? '') ? false : null;
  const metrics = record(latest.metrics);
  return {
    vanished,
    record: {
      rediscovered: integer(metrics.rediscovered),
      vanished: integer(metrics.vanished),
      reversed: integer(metrics.reversed),
      selected: integer(metrics.selected),
    },
  };
}

function countsText(value: DefenseRediscovery): string {
  const part = (count: number | null) => count === null ? 'not_recorded' : String(count);
  return `${part(value.rediscovered)}/${part(value.vanished)}/${part(value.reversed)}`;
}

function completeRediscovery(
  value: DefenseRediscovery | null,
): value is DefenseRediscovery {
  return value !== null
    && value.rediscovered !== null
    && value.vanished !== null
    && value.reversed !== null;
}

export function staleReasonFor(
  detail: HypothesisDetail | null,
  options: DefenseCardOptions = {},
): string | null {
  if (detail === null) return null;
  const superseded = options.supersededBy;
  if (superseded !== null && superseded !== undefined && superseded.runId !== null) {
    const revision = superseded.revision === null ? 'not_recorded' : `r${superseded.revision}`;
    return `superseded_by: ${superseded.runId} selected ${revision}`;
  }
  const hypothesisVersion = text(detail.hypothesis.dataset_version);
  const freshnessUnchecked = Object.hasOwn(options, 'currentDatasetVersion') && options.currentDatasetVersion === null;
  const currentVersion = freshnessUnchecked ? null : text(options.currentDatasetVersion)
    ?? text(detail.dataset_version);
  if (
    hypothesisVersion !== null
    && currentVersion !== null
    && hypothesisVersion !== currentVersion
  ) {
    return `dataset_version_changed: ${hypothesisVersion} -> ${currentVersion}`;
  }
  const currentRediscovery = options.currentRediscovery
    ?? rediscoveryState(detail.rediscovery).record;
  const recordedRediscovery = options.rediscovery ?? currentRediscovery;
  if (
    completeRediscovery(recordedRediscovery)
    && completeRediscovery(currentRediscovery)
    && (
      recordedRediscovery.rediscovered !== currentRediscovery.rediscovered
      || recordedRediscovery.vanished !== currentRediscovery.vanished
      || recordedRediscovery.reversed !== currentRediscovery.reversed
    )
  ) {
    return `rediscovery_changed: ${countsText(recordedRediscovery)} -> ${countsText(currentRediscovery)}`;
  }
  if (!freshnessUnchecked && detail.dataset_relation === 'older') {
    return `dataset_version_not_current: ${hypothesisVersion ?? 'not_recorded'} (dataset_relation=older)`;
  }
  return null;
}

function cardLabel(
  payload: Record<string, any>,
  key: string,
  fallback: Record<string, any>,
): string | null {
  const recorded = text(payload[key]);
  if (recorded !== null && recorded !== 'not_recorded') return recorded;
  return text(fallback[key]);
}

export function defenseCardFor(
  detail: HypothesisDetail | null,
  options: DefenseCardOptions = {},
): DefenseCard | null {
  if (detail === null) return null;
  const revision = detail.current_revision ?? null;
  const revisionNumber = integer(revision?.revision)
    ?? integer(detail.hypothesis.current_revision);
  const rediscovery = rediscoveryState(detail.rediscovery);
  const alternatives = defenseAlternatives(detail.alternatives);
  const staleReason = staleReasonFor(detail, options);
  const overrideReason = text(options.overrideReason);
  const labels = options.labels ?? {};
  const revisionLabels = record(revision);
  return {
    hypothesisId: detail.hypothesis.hypothesis_id,
    revision: revisionNumber,
    claimLevel: cardLabel(labels, 'claim_level', revisionLabels),
    claimScope: cardLabel(labels, 'claim_scope', revisionLabels),
    evidenceLevel: cardLabel(labels, 'evidence_level', revisionLabels),
    crossConditionStatus: cardLabel(labels, 'cross_condition_status', revisionLabels),
    status: rediscovery.vanished === true
      ? 'vanished'
      : (text(detail.hypothesis.status) ?? 'not_recorded'),
    tasks: defenseTasksFromInvestigations(detail.investigations?.filter(entry => entry.revision === revisionNumber), revision?.decision_spec),
    alternatives: alternatives.rows,
    alternativeStatus: alternatives.status,
    vanished: rediscovery.vanished,
    rediscovery: rediscovery.record,
    advanceable: rediscovery.vanished === null
      ? null
      : (!rediscovery.vanished || overrideReason !== null),
    overrideReason,
    stale: staleReason !== null,
    staleReason,
    supersededBy: options.supersededBy ?? null,
  };
}

export function defenseDecisionKey(hypothesisId: string, revision: number): string {
  return `${DECISION_KEY_PREFIX}:${hypothesisId}:${revision}`;
}

function isDecisionChoice(value: unknown): value is DefenseDecisionChoice {
  return value === 'selected' || value === 'deferred' || value === 'rejected';
}

export function readLastDecision(
  storage: DefenseStorage | null | undefined,
  hypothesisId: string,
  revision: number,
): DefenseDecision | null {
  if (storage === null || storage === undefined) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(defenseDecisionKey(hypothesisId, revision));
  } catch {
    return null;
  }
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const source = record(parsed);
  if (
    source.hypothesisId !== hypothesisId
    || source.revision !== revision
    || source.decisionSource !== 'human'
    || !isDecisionChoice(source.decision)
    || text(source.reason) === null
    || text(source.operator) === null
    || text(source.decidedAt) === null
    || integer(source.budget) === null
  ) {
    return null;
  }
  return {
    hypothesisId,
    revision,
    decision: source.decision,
    decisionSource: 'human',
    reason: source.reason,
    operator: source.operator,
    budget: source.budget,
    decidedAt: source.decidedAt,
  };
}

export function writeLastDecision(
  storage: DefenseStorage | null | undefined,
  decision: DefenseDecision,
): void {
  if (storage === null || storage === undefined) return;
  storage.setItem(defenseDecisionKey(decision.hypothesisId, decision.revision), JSON.stringify(decision));
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'not_recorded';
  const textValue = String(value);
  return /[",\n]/.test(textValue) ? `"${textValue.replaceAll('"', '""')}"` : textValue;
}

export function decisionCsv(decisions: DefenseDecision[]): string {
  const header = [
    'hypothesis_id',
    'revision',
    'decision',
    'decision_source',
    'reason',
    'operator',
    'budget',
    'decided_at',
  ];
  const rows = decisions.map((decision) => [
    decision.hypothesisId,
    decision.revision,
    decision.decision,
    decision.decisionSource,
    decision.reason,
    decision.operator,
    decision.budget,
    decision.decidedAt,
  ]);
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}

export function decisionFileName(hypothesisId: string, revision: number): string {
  // Browser drafts have no pipeline receipt. Pipeline portable packs retain
  // their own decision_record contract and are not produced here.
  return `${hypothesisId}.r${revision}.browser-local-decision-draft`;
}
