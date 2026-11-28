// Ticket 02: the hypothesis ledger's pair-first facts.
//
// One row is one `(src,dst)` pair; duplicate pairs fold into a single row and
// expand to their own floors/statuses/conditions. Nothing here picks a
// canonical child, merges two statuses into one word, or writes state: these
// are read-only projections of the ledger list response.

import type {
  HypothesisDetail,
  HypothesisListItem,
  HypothesisPair,
  HypothesisPairEndpoint,
  HypothesisStatus,
  QStatus,
} from './ledger.ts';
import { HYPOTHESIS_STATUS_TEXT, conditionShape, hypothesisStatus } from './ledger.ts';
import type { ConditionKind, ConditionShape } from './ledger.ts';
import { fmtValue } from '../evidence/record.ts';
import type { LocalIdentity } from './identity.ts';
import { holdoutFacts } from './holdout.ts';

// The condition vocabulary lives beside the status words in `ledger.ts`; it is
// re-exported here because this module is where the pair rows shape it.
export { conditionShape };
export type { ConditionKind, ConditionShape };

function endpointKey(endpoint: HypothesisPair['src'] | null | undefined): string | null {
  if (endpoint === null || endpoint === undefined) return null;
  const type = typeof endpoint.type === 'string' ? endpoint.type.trim() : '';
  const id = typeof endpoint.id === 'string' ? endpoint.id.trim() : '';
  if (type === '' || id === '') return null;
  return `${type}:${id}`;
}

/**
 * `'<srctype>:<srcid>><dsttype>:<dstid>'` in the order the API returned it.
 * Direction is never normalized: `gene:X>metabolite:Y` and
 * `metabolite:Y>gene:X` are different pairs.
 */
export function pairKeyOf(pair: HypothesisPair | null | undefined): string | null {
  if (pair === null || pair === undefined) return null;
  const src = endpointKey(pair.src);
  const dst = endpointKey(pair.dst);
  if (src === null || dst === null) return null;
  return `${src}>${dst}`;
}

/** The CSS shape token for a condition chip: solid, hatched or hollow. */
export function shapeToken(shape: ConditionShape): 'solid' | 'hatched' | 'hollow' {
  if (shape.hatched) return 'hatched';
  return shape.kind === 'not_recorded' ? 'hollow' : 'solid';
}

export interface PairRow {
  /** `pairKeyOf(pair)`, or `hypothesis:<id>` when the pair is incomplete. */
  key: string;
  src: HypothesisPairEndpoint | null;
  dst: HypothesisPairEndpoint | null;
  /** Every child hypothesis in API order; the fold never hides one. */
  hypotheses: HypothesisListItem[];
  /** Recorded floors only: unique, ascending. Missing floors are absent here. */
  floors: number[];
  /** One status per child, in child order. Never collapsed into one word. */
  statuses: HypothesisStatus[];
  /** One shape per distinct child condition, in child order. */
  shapes: ConditionShape[];
  /** The condition every child agrees on; null when they differ or none is recorded. */
  condition: string | null;
  /** The newest child `updated_at`; null when no child records one. */
  updatedAt: string | null;
}

function recordedFloor(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function timestamp(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function newest(first: string | null, second: string | null): string | null {
  if (first === null) return second;
  if (second === null) return first;
  // ISO-8601 strings from the registry compare lexicographically.
  return second > first ? second : first;
}

function sharedCondition(children: HypothesisListItem[]): string | null {
  const first = children[0]?.condition;
  if (typeof first !== 'string' || first === '') return null;
  return children.every((child) => child.condition === first) ? first : null;
}

/**
 * Fold the list response into pair rows. Order is the API's own order (which
 * is `updated_at DESC`); sorting is a separate, explicit choice.
 */
export function foldPairs(items: HypothesisListItem[]): PairRow[] {
  const rows: PairRow[] = [];
  const byKey = new Map<string, PairRow>();
  for (const item of items) {
    const key = pairKeyOf(item.pair) ?? `hypothesis:${item.hypothesis_id}`;
    const existing = byKey.get(key);
    if (existing !== undefined) {
      existing.hypotheses.push(item);
      continue;
    }
    const row: PairRow = {
      key,
      src: item.pair?.src ?? null,
      dst: item.pair?.dst ?? null,
      hypotheses: [item],
      floors: [],
      statuses: [],
      shapes: [],
      condition: null,
      updatedAt: null,
    };
    byKey.set(key, row);
    rows.push(row);
  }
  for (const row of rows) {
    const floors = row.hypotheses
      .map((child) => recordedFloor(child.floor))
      .filter((floor): floor is number => floor !== null)
      .sort((left, right) => left - right);
    row.floors = [...new Set(floors)];
    row.statuses = row.hypotheses.map((child) => hypothesisStatus(child));
    const shapes: ConditionShape[] = [];
    for (const child of row.hypotheses) {
      const shape = conditionShape(child.condition);
      if (!shapes.some((known) => known.kind === shape.kind)) shapes.push(shape);
    }
    row.shapes = shapes;
    row.condition = sharedCondition(row.hypotheses);
    row.updatedAt = row.hypotheses
      .map((child) => timestamp(child.updated_at))
      .reduce<string | null>((newestSoFar, next) => newest(newestSoFar, next), null);
  }
  return rows;
}

/**
 * `×2 · floor 0.2 / 0.25`. The multiplier is the child count and the floors
 * are unique ascending; a child without a floor adds `not_recorded` rather
 * than being omitted or rendered as 0. `null` when nothing is folded.
 */
export function pairBadge(row: PairRow): string | null {
  const count = row.hypotheses.length;
  if (count < 2) return null;
  const parts = row.floors.map((floor) => String(floor));
  if (row.hypotheses.some((child) => recordedFloor(child.floor) === null)) parts.push('not_recorded');
  return `×${count} · floor ${parts.join(' / ')}`;
}

/** The highest recorded floor of a row, or null when none is recorded. */
export function rowMaxFloor(row: PairRow): number | null {
  return row.floors.length === 0 ? null : row.floors[row.floors.length - 1];
}

/**
 * The one visible sort key. There is no composite rank: a row is ordered by
 * one recorded number, and every underlying number stays visible.
 */
export type PairSortKey = 'updated_desc' | 'floor_desc';

export const PAIR_SORT_TEXT: Record<PairSortKey, string> = {
  updated_desc: '最近更新',
  floor_desc: 'floor 高→低',
};

/** Descending, with a missing value last so an absent number never ranks. */
function compareDescending(left: number | null, right: number | null): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return right - left;
}

function compareUpdated(left: string | null, right: string | null): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  if (left === right) return 0;
  return right > left ? 1 : -1;
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function compareFacts(
  left: { updatedAt: string | null; floor: number | null; id: string },
  right: { updatedAt: string | null; floor: number | null; id: string },
  key: PairSortKey,
): number {
  if (key === 'floor_desc') {
    return compareDescending(left.floor, right.floor)
      || compareUpdated(left.updatedAt, right.updatedAt)
      || compareText(left.id, right.id);
  }
  return compareUpdated(left.updatedAt, right.updatedAt) || compareText(left.id, right.id);
}

function orderedId(row: PairRow): string {
  return row.hypotheses
    .map((child) => child.hypothesis_id)
    .reduce((smallest, next) => (next < smallest ? next : smallest));
}

/** Sort folded rows by one key; the fold itself is never modified. */
export function sortPairRows(rows: PairRow[], key: PairSortKey): PairRow[] {
  return rows
    .map((row, index) => ({ row, index, facts: {
      updatedAt: row.updatedAt,
      floor: rowMaxFloor(row),
      id: orderedId(row),
    } }))
    .sort((left, right) => compareFacts(left.facts, right.facts, key) || left.index - right.index)
    .map((entry) => entry.row);
}

/** The same one visible key, applied to the row-per-hypothesis unit. */
export function sortHypothesisItems(items: HypothesisListItem[], key: PairSortKey): HypothesisListItem[] {
  return items
    .map((item, index) => ({ item, index, facts: {
      updatedAt: timestamp(item.updated_at),
      floor: recordedFloor(item.floor),
      id: item.hypothesis_id,
    } }))
    .sort((left, right) => compareFacts(left.facts, right.facts, key) || left.index - right.index)
    .map((entry) => entry.item);
}

/**
 * A row stays under the status filter when any child matches. An empty set is
 * "no filter", not "nothing matches".
 */
export function rowMatchesStatuses(row: PairRow, statuses: Set<HypothesisStatus>): boolean {
  if (statuses.size === 0) return true;
  return row.statuses.some((status) => statuses.has(status));
}

/** True when the child falls outside the active status filter (and so is marked). */
export function childHiddenByFilter(
  child: HypothesisListItem,
  statuses: Set<HypothesisStatus>,
): boolean {
  if (statuses.size === 0) return false;
  return !statuses.has(hypothesisStatus(child));
}

// ── Ticket 03: the evidence status strip ─────────────────────────────────
//
// A read-only projection of one detail payload: raw p next to `q
// not_recorded`, analysis n before n_eff, the n drop, the CI lower bound,
// marginal/partial each with its own n, the negative-control K/mean/max and
// the p_emp resolution floor, and the fixed candidate-mediator caveat. Nothing
// here recomputes a verdict or invents a composite: every absent value stays
// `not_recorded` and every label is derived from a recorded key.

/** The strip's own two-state q token (`data-q-status`). */
export type StripQStatus = 'recorded' | 'not_recorded';

/** The recorded task states; `missing` is "no readable verdict", never a zero. */
export type StripTaskState =
  | 'supported'
  | 'refuted'
  | 'inconclusive'
  | 'not_estimable'
  | 'not_run'
  | 'missing';

/** Season-local labels. They never change the registry status. */
export type SeasonLabel = 'screening' | 'cancel' | 'none';

export type ShapeToken = 'solid' | 'hatched' | 'hollow';

export interface StripTask {
  taskType: string;
  primary: boolean;
  state: StripTaskState;
  /** `<task_type> · <state text>`. */
  text: string;
  shape: ShapeToken;
  /** `unknown_entity` is hatched and hollow at once. */
  hollow: boolean;
}

export interface StripCompareRow {
  label: string;
  value: number | null;
  n: number | null;
  text: string;
}

export interface StripStatus {
  value: HypothesisStatus;
  /** The status word plus its limit, e.g. `支持 (raw p, q not_recorded)`. */
  text: string;
  limited: boolean;
  qStatus: QStatus;
}

export interface EvidenceStrip {
  n: {
    analysisN: number | null;
    nEff: number | null;
    /** `n_eff / analysis n > 2`; never omitted when it applies. */
    drop: boolean;
    text: string;
    dropText: string | null;
  };
  q: {
    status: StripQStatus;
    p: number | null;
    q: number | null;
    family: number | null;
    batch: string | null;
    text: string;
  };
  ci: { low: number | null; text: string };
  status: StripStatus;
  screening: { label: SeasonLabel; text: string; note: string };
  compare: { rows: StripCompareRow[]; text: string; note: string | null };
  negative: {
    recorded: boolean;
    k: number | null;
    meanAbs: number | null;
    maxAbs: number | null;
    pEmp: number | null;
    floor: number | null;
    text: string;
    floorText: string;
  };
  /** The fixed `候选中介` caveat, or null when no third modality was controlled. */
  mediator: string | null;
  tasks: StripTask[];
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function recordOf(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

/**
 * Display formatting is the evidence layer's own `fmtValue`, so a number reads
 * the same here, on the ledger and on an evidence card; the structured fields
 * keep the raw value.
 */
function numberText(value: number | null): string {
  return fmtValue(value);
}

function investigationsOf(detail: HypothesisDetail): Array<Record<string, any>> {
  const list = Array.isArray(detail.investigations) ? detail.investigations : [];
  return list.filter((entry) => entry !== null && typeof entry === 'object');
}

function currentRevisionOf(detail: HypothesisDetail): number | null {
  return finite(detail.current_revision?.revision) ?? finite(detail.hypothesis?.current_revision);
}

function latestRunOf(investigation: Record<string, any> | null): Record<string, any> | null {
  if (investigation === null) return null;
  const latest = recordOf(investigation.latest_run);
  if (Object.keys(latest).length > 0) return latest;
  const runs = Array.isArray(investigation.runs) ? investigation.runs : [];
  const first = runs.find((run: unknown) => run !== null && typeof run === 'object');
  return first === undefined ? null : first as Record<string, any>;
}

/**
 * The primary investigation of the current revision. An investigation from an
 * older revision is never mixed in: when the current revision has no recorded
 * investigation the answer is null (`not_recorded`), the same rule as the
 * server's list projection. Only a payload without a current revision falls
 * back to the newest investigation.
 */
export function primaryInvestigationOf(detail: HypothesisDetail): Record<string, any> | null {
  const list = investigationsOf(detail);
  if (list.length === 0) return null;
  const current = currentRevisionOf(detail);
  const pool = current === null
    ? list
    : list.filter((investigation) => finite(investigation.revision) === current);
  const primary = pool.filter((investigation) => investigation.primary === true);
  const candidates = primary.length > 0 ? primary : pool;
  return candidates[0] ?? null;
}

function taskInvestigationOf(
  detail: HypothesisDetail,
  taskType: string,
): Record<string, any> | null {
  const list = investigationsOf(detail).filter((entry) => entry.task_type === taskType);
  if (list.length === 0) return null;
  const current = currentRevisionOf(detail);
  if (current !== null) {
    const exact = list.filter((entry) => finite(entry.revision) === current);
    const primary = exact.find((entry) => entry.primary === true);
    return primary ?? exact[0] ?? null;
  }
  const primary = list.find((entry) => entry.primary === true);
  return primary ?? list[0];
}

/**
 * Whether a run records a family-corrected q, a raw p only, or nothing
 * readable. The same rule as the server list projection.
 */
export function qStatusOfRun(run: Record<string, any> | null): QStatus {
  if (run === null) return 'not_recorded';
  if (finite(run.q_value) !== null) return 'family_corrected';
  const metrics = recordOf(run.metrics);
  if (finite(metrics.p) !== null || finite(metrics.p_emp) !== null) return 'raw_p_only';
  // The server's run-level `p` is `metrics.p ?? metrics.p_emp`.
  if (finite(run.p) !== null) return 'raw_p_only';
  return 'not_recorded';
}

/**
 * The status word plus its q limit. `supported`/`refuted` without a recorded
 * q never renders as an unqualified status. `null`/`undefined` means "no q
 * context" (a revision's derived status, not a current verdict); the list and
 * the strip always pass a value, and `itemQStatus` fails closed on absence.
 */
export function statusLimit(
  status: HypothesisStatus,
  qStatus: QStatus | null | undefined,
): StripStatus {
  const word = HYPOTHESIS_STATUS_TEXT[status];
  if (qStatus === null || qStatus === undefined) {
    return { value: status, text: word, limited: false, qStatus: 'not_recorded' };
  }
  if (status !== 'supported' && status !== 'refuted') {
    return { value: status, text: word, limited: false, qStatus };
  }
  if (qStatus === 'family_corrected') {
    return { value: status, text: word, limited: false, qStatus };
  }
  if (qStatus === 'raw_p_only') {
    return { value: status, text: `${word} (raw p, q not_recorded)`, limited: true, qStatus };
  }
  return { value: status, text: `${word} (raw p not_recorded, q not_recorded)`, limited: true, qStatus };
}

const FAILURE_STATES: Record<string, { state: StripTaskState; text: string; shape: ShapeToken; hollow: boolean }> = {
  unknown_entity: { state: 'not_estimable', text: '不可估计 · 实体缺失', shape: 'hatched', hollow: true },
  unsupported_entity: { state: 'not_estimable', text: '不可估计 · 实体不支持', shape: 'hatched', hollow: true },
  missing_samples: { state: 'not_estimable', text: '不可估计 · 样本缺失', shape: 'hollow', hollow: true },
  n_below_min: { state: 'not_run', text: '未执行 · preflight 跳过', shape: 'hollow', hollow: true },
  confounder_n_below_min: { state: 'not_run', text: '未执行 · preflight 跳过', shape: 'hollow', hollow: true },
  condition_not_contrast: { state: 'not_run', text: '未执行 · 条件不可对比', shape: 'hollow', hollow: true },
  unsupported_confounder_scope: { state: 'not_run', text: '未执行 · 混杂范围不支持', shape: 'hollow', hollow: true },
};

function taskRow(
  taskType: string,
  primary: boolean,
  state: StripTaskState,
  stateText: string,
  shape: ShapeToken,
  hollow = shape === 'hollow',
): StripTask {
  return { taskType, primary, state, text: `${taskType} · ${stateText}`, shape, hollow };
}

function taskStateOf(
  detail: HypothesisDetail,
  taskType: string,
  primary: boolean,
): StripTask {
  const investigation = taskInvestigationOf(detail, taskType);
  if (investigation === null) return taskRow(taskType, primary, 'missing', '未记录', 'hollow');
  const run = latestRunOf(investigation);
  if (run === null) return taskRow(taskType, primary, 'not_run', '未运行', 'hollow');

  const failureMode = typeof run.failure_mode === 'string' ? run.failure_mode : '';
  const failure = FAILURE_STATES[failureMode];
  if (failure !== undefined) {
    return taskRow(taskType, primary, failure.state, failure.text, failure.shape, failure.hollow);
  }
  if (investigation.execution_status === 'error' || run.outcome === 'error') {
    return taskRow(taskType, primary, 'missing', '运行失败 · 无统计量', 'hollow');
  }
  const outcome = hypothesisStatus({ status: run.outcome, status_error: null });
  if (outcome === 'supported') return taskRow(taskType, primary, 'supported', '支持', 'solid');
  if (outcome === 'refuted') return taskRow(taskType, primary, 'refuted', '反驳', 'solid');
  if (outcome === 'inconclusive') return taskRow(taskType, primary, 'inconclusive', '证据不足', 'solid');
  // A run without a readable verdict is not a "no change" and not "not run".
  const raw = typeof run.outcome === 'string' && run.outcome !== '' ? run.outcome : 'not_recorded';
  return taskRow(taskType, primary, 'missing', `未记录 · outcome ${raw}`, 'hollow');
}

/** One row per declared task type, in spec order, then any recorded extra. */
export function stripTasks(detail: HypothesisDetail): StripTask[] {
  const spec = recordOf(detail.current_revision?.decision_spec);
  const primarySpec = recordOf(spec.primary);
  const declared: Array<{ taskType: string; primary: boolean }> = [];
  if (typeof primarySpec.task_type === 'string' && primarySpec.task_type !== '') {
    declared.push({ taskType: primarySpec.task_type, primary: true });
  }
  for (const task of Array.isArray(spec.secondary) ? spec.secondary : []) {
    const taskType = recordOf(task).task_type;
    if (typeof taskType === 'string' && taskType !== ''
      && !declared.some((entry) => entry.taskType === taskType)) {
      declared.push({ taskType, primary: false });
    }
  }
  for (const investigation of investigationsOf(detail)) {
    const taskType = typeof investigation.task_type === 'string' && investigation.task_type !== ''
      ? investigation.task_type
      : 'not_recorded';
    if (!declared.some((entry) => entry.taskType === taskType)) {
      declared.push({ taskType, primary: investigation.primary === true });
    }
  }
  return declared.map((entry) => taskStateOf(detail, entry.taskType, entry.primary));
}

/**
 * `1/(K+1)`, rounded to three decimals for display. It is a resolution floor,
 * never a p-value and never a 0.
 */
export function resolutionFloor(k: number | null): number | null {
  if (k === null || k < 0) return null;
  return Math.round((1 / (k + 1)) * 1000) / 1000;
}

function compareRows(detail: HypothesisDetail): { rows: StripCompareRow[]; note: string | null } {
  const investigation = taskInvestigationOf(detail, 'partial_correlation');
  const run = latestRunOf(investigation);
  if (run === null) return { rows: [], note: null };
  const metrics = recordOf(run.metrics);
  const partial = finite(metrics.rho) ?? finite(recordOf(run.primary_metric).value);
  const marginal = finite(metrics.marginal_rho);
  const analysisN = finite(metrics.n) ?? finite(run.n);
  // `marginal_rho` is computed on the partial run's own frame, so its n is the
  // run's n unless the registry records a separate `marginal_n`.
  const marginalN = finite(metrics.marginal_n) ?? analysisN;
  const rows: StripCompareRow[] = [
    { label: 'partial ρ', value: partial, n: analysisN, text: `partial ρ ${numberText(partial)} (n ${numberText(analysisN)})` },
    { label: 'marginal ρ', value: marginal, n: marginalN, text: `marginal ρ ${numberText(marginal)} (n ${numberText(marginalN)})` },
  ];
  let note: string | null = null;
  if (partial !== null && marginal !== null && analysisN !== null && marginalN !== null) {
    if (analysisN !== marginalN) {
      // Two different n never become one comparison.
      note = 'n 不同 · 不做跨 n 比较';
    } else if (Math.abs(partial) < Math.abs(marginal)) {
      note = 'after confounder attenuation';
    }
  }
  return { rows, note };
}

function negativeBlock(detail: HypothesisDetail): EvidenceStrip['negative'] {
  const run = latestRunOf(taskInvestigationOf(detail, 'negative_control'));
  const metrics = recordOf(run?.metrics);
  const k = finite(metrics.k_controls);
  const meanAbs = finite(metrics.control_mean_abs);
  const maxAbs = finite(metrics.control_max_abs);
  const pEmp = finite(metrics.p_emp) ?? finite(run?.p);
  const floor = resolutionFloor(k);
  const text = [
    `负对照 K ${numberText(k)}`,
    `control mean |ρ| ${numberText(meanAbs)}`,
    `control max |ρ| ${numberText(maxAbs)}`,
    `p_emp ${numberText(pEmp)}`,
  ].join(' · ');
  const floorText = floor === null
    ? '分辨率下限 1/(K+1) = not_recorded（K 缺失，不补算）'
    : `分辨率下限 1/(K+1) = ${String(floor)}（floor，不是 p 值）`;
  return { recorded: run !== null, k, meanAbs, maxAbs, pEmp, floor, text, floorText };
}

/** The third-modality confounder types the roundtable called candidate mediators. */
const MEDIATOR_TYPES = ['root_trait', 'microbe'];

export interface MediatorRecord {
  /** The recorded confounder type, or null when nothing recorded one. */
  type: string | null;
  scope: string | null;
  id: string | null;
  /** A `root_trait` / `microbe` confounder, or a `third_modality` scope. */
  thirdModality: boolean;
}

function firstText(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value !== '') return value;
  }
  return null;
}

/**
 * The confounder one detail's primary task controlled, read from the primary
 * decision spec and falling back to the primary run's own metrics. The evidence
 * strip and the export claim check both call this, so the caveat and the check
 * can never disagree about whether a third modality was controlled.
 */
export function mediatorRecordOf(detail: HypothesisDetail): MediatorRecord {
  const spec = recordOf(recordOf(detail.current_revision?.decision_spec).primary);
  const metrics = recordOf(latestRunOf(primaryInvestigationOf(detail))?.metrics);
  const type = firstText(spec.confounder_type, metrics.confounder_type);
  const scope = firstText(spec.confounder_scope, metrics.confounder_scope);
  const id = firstText(spec.confounder_id, metrics.confounder_id);
  return {
    type,
    scope,
    id,
    thirdModality: (type !== null && MEDIATOR_TYPES.includes(type)) || scope === 'third_modality',
  };
}

function mediatorCaveat(detail: HypothesisDetail): string | null {
  const mediator = mediatorRecordOf(detail);
  if (!mediator.thirdModality) return null;
  const modality = mediator.type ?? mediator.scope ?? 'not_recorded';
  return `候选中介：控制了 ${modality} ${mediator.id ?? 'not_recorded'}；不能读作非中介`;
}

function seasonBlock(analysisN: number | null): EvidenceStrip['screening'] {
  const label: SeasonLabel = analysisN === null
    ? 'none'
    : analysisN < 30
      ? 'cancel'
      : analysisN < 60
        ? 'screening'
        : 'none';
  const note = '本季标签只影响本季名额；registry status 未改变。';
  if (label === 'cancel') {
    return { label, text: `本季标签 cancel（analysis n ${String(analysisN)} < 30）`, note };
  }
  if (label === 'screening') {
    return { label, text: `本季标签 screening（analysis n ${String(analysisN)} < 60）`, note };
  }
  const text = analysisN === null
    ? '本季标签 not_recorded（analysis n not_recorded；无法判定 screening/cancel）'
    : `本季标签 none（analysis n ${String(analysisN)} ≥ 60）`;
  return { label, text, note };
}

/** Recorded run statistics shared by both reading formats, with run-level
 * fallbacks only when the corresponding metrics fields were trimmed. */
function runStatFacts(run: Record<string, any> | null) {
  const metrics = recordOf(run?.metrics);
  return {
    analysisN: finite(metrics.n) ?? finite(run?.n),
    ciLow: finite(metrics.ci_low) ?? finite(run?.ci_low),
    ciHigh: finite(metrics.ci_high) ?? finite(run?.ci_high),
    p: finite(metrics.p) ?? finite(metrics.p_emp) ?? finite(run?.p),
    empirical: finite(metrics.p) === null && finite(metrics.p_emp) !== null,
    q: finite(run?.q_value),
    family: finite(run?.family_size),
    batch: firstText(run?.q_batch),
  };
}

/** Analysis n leads; raw p and q keep their context; marginal and partial
 * each retain their own n. Formatting stays local to this compact strip. */
export function evidenceStrip(detail: HypothesisDetail): EvidenceStrip {
  const primaryRun = latestRunOf(primaryInvestigationOf(detail));
  const stats = runStatFacts(primaryRun);

  // The server's run-level n/ci_low/p are the metrics values; the fallback only
  // covers a payload whose `metrics` object was trimmed.
  const { analysisN, p, q, family, batch, ciLow } = stats;
  const primarySpec = recordOf(recordOf(detail.current_revision?.decision_spec).primary);
  // The pipeline writes `n_eff_hint = int(edge.get("n_eff") or 0)`, so a 0 is
  // "the registry did not record n_eff", not a value: it never becomes a 0 or a
  // drop marker.
  const nEffHint = finite(recordOf(primarySpec.decision).n_eff_hint);
  const nEff = nEffHint !== null && nEffHint > 0 ? nEffHint : null;
  const drop = analysisN !== null && nEff !== null && analysisN > 0 && nEff / analysisN > 2;
  const n = {
    analysisN,
    nEff,
    drop,
    text: `analysis n ${numberText(analysisN)} · n_eff_hint ${numberText(nEff)}（提示值）`,
    dropText: drop
      ? `n_eff_hint ${String(nEff)} → analysis n ${String(analysisN)} · 提示值/analysis n > 2×`
      : null,
  };

  const qBlock = {
    status: (q === null ? 'not_recorded' : 'recorded') as StripQStatus,
    p,
    q,
    family,
    batch,
    text: [
      `p=${numberText(p)}`,
      q === null ? 'q not_recorded' : `q=${numberText(q)}`,
      `family ${numberText(family)}`,
      `batch ${batch ?? 'not_recorded'}`,
    ].join(' · '),
  };

  const ci = { low: ciLow, text: `CI 下界 ${numberText(ciLow)}` };

  const compare = compareRows(detail);

  return {
    n,
    q: qBlock,
    ci,
    status: statusLimit(hypothesisStatus(detail.hypothesis), qStatusOfRun(primaryRun)),
    screening: seasonBlock(analysisN),
    compare: { ...compare, text: compare.rows.length === 0 ? 'not_recorded' : compare.rows.map((row) => row.text).join(' · ') },
    negative: negativeBlock(detail),
    mediator: mediatorCaveat(detail),
    tasks: stripTasks(detail),
  };
}

/** Read context, not scientific payload fields. Completeness must be established
 * by the caller for this hypothesis's investigation collection, never a list page. */
export interface ScientificReadingOptions {
  revision?: number | null;
  investigationsComplete?: boolean;
  localIdentity?: LocalIdentity | null;
}

export interface ConditionCoverage {
  kind: 'ln' | 'nn' | 'condition_contrast' | 'paired_response';
  /** Coverage vocabulary only; these are not new hypothesis outcomes. */
  state: 'recorded' | 'not_run' | 'unknown';
  text: string;
}

export interface ScientificReadingFacts {
  revision: number | null;
  revisionRecorded: boolean;
  scopeText: string;
  coverage: ConditionCoverage[];
  tasks: ScientificTaskReading[];
  statusText: string;
  /** Plain text shared by product copy, frozen reading and print. */
  text: string;
  limitations: string[];
  identityText: string;
  /** Selected metabolite, shared with the local-record reader. */
  identityEntityId: string | null;
  /** Existing strip projected on exactly the same selected revision. */
  strip: EvidenceStrip;
}

export interface ScientificTaskReading {
  key: string;
  taskType: string;
  primary: boolean;
  correctionText: string;
  text: string;
}

function readingTask(
  investigation: Record<string, any> | null,
  spec: Record<string, any>,
  complete: boolean,
  index: number,
): ScientificTaskReading {
  const run = latestRunOf(investigation);
  const metrics = recordOf(run?.metrics);
  const stats = runStatFacts(run);
  const taskType = firstText(investigation?.task_type, spec.task_type) ?? 'not_recorded';
  const condition = firstText(recordOf(investigation?.spec_summary).condition, spec.condition);
  const conditionText = taskType === 'condition_specificity'
    ? `condition contrast · ${firstText(metrics.condition_a) ?? 'not_recorded'} vs ${firstText(metrics.condition_b) ?? 'not_recorded'}`
    : conditionShape(condition).label;
  const correctionText = [
    `raw ${stats.empirical ? 'p_emp' : 'p'} ${numberText(stats.p)}`,
    `q ${numberText(stats.q)}`,
    `校正家族（BH）size ${numberText(stats.family)}`,
    `q snapshot ${stats.batch ?? 'not_recorded'}`,
    'family membership not_recorded（此接口未提供成员清单）',
  ].join(' · ');
  const runCoverage = run === null
    ? complete && investigation?.truncated !== true && (finite(investigation?.run_count) ?? 0) === 0 ? 'not_run' : 'unknown（运行覆盖未知）'
    : 'recorded';
  const hint = finite(recordOf(spec.decision).n_eff_hint);
  const decision = recordOf(spec.decision);
  const summary = recordOf(investigation?.spec_summary);
  const parts = [
    `${taskType} · ${conditionText}`,
    `investigation ${firstText(investigation?.investigation_id) ?? 'not_recorded'} · run ${firstText(run?.run_id) ?? 'not_recorded'}`,
    `outcome ${firstText(run?.outcome) ?? 'not_recorded'} · q_outcome ${firstText(run?.q_outcome) ?? 'not_recorded'} · 运行覆盖 ${runCoverage}`,
    `${firstText(recordOf(run?.primary_metric).label) ?? 'estimate'} ${numberText(finite(metrics.rho) ?? finite(recordOf(run?.primary_metric).value))}`,
    `analysis n ${numberText(stats.analysisN)}`,
    `CI [${numberText(stats.ciLow)}, ${numberText(stats.ciHigh)}]`,
    correctionText,
    `n_eff_hint ${numberText(hint !== null && hint > 0 ? hint : null)}（提示值）`,
    `threshold min_effect ${numberText(finite(decision.min_effect) ?? finite(summary.min_effect))}`
      + ` · min_n ${numberText(finite(decision.min_n) ?? finite(summary.min_n))}`
      + ` · alpha ${numberText(finite(decision.alpha) ?? finite(summary.alpha))}`,
  ];
  if (firstText(run?.failure_mode) !== null) parts.push(`failure_mode ${run!.failure_mode}`);
  if (taskType === 'condition_specificity') {
    parts.push(`rho_a ${numberText(finite(metrics.rho_a))} · rho_b ${numberText(finite(metrics.rho_b))}（各条件相关与 Δρ 分开）`);
  }
  return {
    key: firstText(investigation?.investigation_id) ?? `declared-${index}`,
    taskType,
    primary: typeof investigation?.primary === 'boolean' ? investigation.primary : spec.primary === true,
    correctionText,
    text: parts.join(' · '),
  };
}

function hasContrast(metrics: Record<string, any>): boolean {
  return ['ln', 'nn'].includes(metrics.condition_a) && ['ln', 'nn'].includes(metrics.condition_b)
    && metrics.condition_a !== metrics.condition_b
    && finite(metrics.rho_a) !== null && finite(metrics.rho_b) !== null && finite(metrics.rho) !== null;
}

/** One selected revision, with no fallback to a newer revision's observations. */
export function scientificReading(
  detail: HypothesisDetail,
  options: ScientificReadingOptions = {},
): ScientificReadingFacts {
  const revision = options.revision === undefined ? currentRevisionOf(detail) : finite(options.revision);
  const selected = revision === null ? null
    : detail.current_revision?.revision === revision ? detail.current_revision
      : detail.revisions?.find((entry) => entry.revision === revision) ?? null;
  const primary = recordOf(recordOf(selected?.decision_spec).primary);
  const condition = firstText(primary.condition);
  const investigations = selected === null ? [] : investigationsOf(detail)
    .filter((entry) => finite(entry.revision) === revision);
  const complete = selected !== null && options.investigationsComplete === true && Array.isArray(detail.investigations);
  const coverage = (['ln', 'nn', 'condition_contrast', 'paired_response'] as const).map((kind): ConditionCoverage => {
    const recorded = investigations.some((entry) => {
      const run = latestRunOf(entry);
      if (run === null) return false;
      const metrics = recordOf(run.metrics);
      if (entry.task_type === 'condition_specificity') {
        return hasContrast(metrics) && kind !== 'paired_response';
      }
      return recordOf(entry.spec_summary).condition === kind
        && (finite(metrics.rho) !== null || finite(recordOf(run.primary_metric).value) !== null);
    });
    const unresolved = investigations.some((entry) => {
      const run = latestRunOf(entry);
      // No usable latest run is not proof of an unrun task when history is
      // truncated or the server recorded a run that was not included.
      if (run === null) return entry.truncated === true || (finite(entry.run_count) ?? 0) > 0;
      const metrics = recordOf(run.metrics);
      if (entry.task_type === 'condition_specificity') return kind !== 'paired_response' && !hasContrast(metrics);
      const condition = recordOf(entry.spec_summary).condition;
      return !['ln', 'nn', 'paired_response'].includes(condition)
        || (condition === kind && finite(metrics.rho) === null && finite(recordOf(run.primary_metric).value) === null);
    });
    const state = recorded ? 'recorded' : complete && !unresolved ? 'not_run' : 'unknown';
    const label = kind === 'condition_contrast' ? 'condition contrast（ln vs nn）' : conditionShape(kind).label;
    const note = state === 'unknown' ? '覆盖未知' : state === 'not_run' ? '完整调查记录内未运行' : '已记录结果';
    return { kind, state, text: `${label} · ${state}（${note}）` };
  });
  const spec = recordOf(selected?.decision_spec);
  const declared = [
    ...(Object.keys(primary).length > 0 ? [{ ...primary, primary: true }] : []),
    ...(Array.isArray(spec.secondary) ? spec.secondary.map(recordOf) : []),
  ];
  const matches = (entry: Record<string, any>, task: Record<string, any>) => (
    entry.task_type === task.task_type
    && (typeof entry.primary !== 'boolean' || entry.primary === (task.primary === true))
    && firstText(entry.variant) === firstText(task.variant, task.salt)
    && (!firstText(recordOf(entry.spec_summary).condition) || !firstText(task.condition)
      || recordOf(entry.spec_summary).condition === task.condition)
  );
  const tasks = investigations.map((entry, index) => readingTask(
    entry, declared.find((task) => matches(entry, task)) ?? {}, complete, index,
  ));
  for (const task of declared) {
    if (!investigations.some((entry) => matches(entry, task))) {
      tasks.push(readingTask(null, task, complete, tasks.length));
    }
  }
  const primaryCorrection = tasks.find((task) => task.primary)?.correctionText
    ?? readingTask(null, {}, false, 0).correctionText;
  const status = selected === null ? null : revision === detail.hypothesis.current_revision
    ? firstText(detail.hypothesis.status) : firstText(selected.derived_status);
  const statusText = `selected revision status ${status ?? 'not_recorded'} · primary ${primaryCorrection}`;
  const limitations = [
    'outcome 是记录的统计判定；不是因果结论，也不证明独立材料验证。缺失 raw p / q / 校正家族信息不补算。',
    'ln level、nn level、condition contrast 与 ln→nn response difference 是不同量；单条件结果不建立条件特异性。',
    '名称不是 identity 确认；classified 是 registry 分类，本地 MS2 / 标准品记录只是本地声明；package identity 门仍按原规则检查。',
    'threshold provenance not_recorded：不能推断预注册；阈值等于默认值、revision 或文字说明均不能补足来源（ADR 0017 尚未实施）。',
  ];
  if (selected === null) limitations.unshift('所选 revision 内容不可用；未用当前 revision 替代。');
  const pair = revision === detail.current_revision?.revision ? detail.pair : null;
  const metaboliteId = primary.src_type === 'metabolite' ? firstText(primary.src_id)
    : primary.dst_type === 'metabolite' ? firstText(primary.dst_id)
      : pair?.src?.type === 'metabolite' ? firstText(pair.src.id)
        : pair?.dst?.type === 'metabolite' ? firstText(pair.dst.id) : null;
  const identity = metaboliteId !== null && detail.identity?.entity_id === metaboliteId
    ? detail.identity : null;
  const local = metaboliteId !== null && options.localIdentity?.entityId === metaboliteId
    ? options.localIdentity : null;
  const identityText = `identity · metabolite ${metaboliteId ?? 'not_recorded'} · ${firstText(identity?.label) ?? '名称 not_recorded'}`
    + ` · classified ${identity?.classified === true ? 'true' : identity?.classified === false ? 'false' : 'not_recorded'}（registry）`
    + ` · MS2 ${local?.ms2 ?? 'not_recorded'}（本地记录） · 标准品 ${local?.standard ?? 'not_recorded'}（本地记录）`;
  const holdout = holdoutFacts({ ...detail, current_revision: selected, investigations });
  limitations.push(`holdout · ${holdout.policyText} · ${holdout.note}${holdout.warning ? ` ${holdout.warning}` : ''}`);
  if (holdout.runRecorded) limitations.push(holdout.estimatesText);
  limitations.push('same-panel split 不构成 independent-line evidence；没有记录分半策略时也不能假定同批分半或独立验证。');
  const scopeText = `${detail.hypothesis.hypothesis_id} · selected r${revision ?? 'not_recorded'} · dataset ${firstText(detail.hypothesis.dataset_version) ?? 'not_recorded'} · ${conditionShape(condition).label}`;
  return {
    revision,
    revisionRecorded: selected !== null,
    // The detail envelope version is the current dataset; the object's own
    // version is the only source for the selected hypothesis's statistics.
    scopeText,
    coverage,
    tasks,
    statusText,
    limitations,
    identityText,
    identityEntityId: metaboliteId,
    strip: evidenceStrip({
      ...detail,
      hypothesis: { ...detail.hypothesis, current_revision: revision, status, status_error: revision === detail.hypothesis.current_revision ? detail.hypothesis.status_error : null },
      current_revision: selected,
      investigations,
    }),
    text: [scopeText, statusText, ...coverage.map((row) => row.text), identityText, ...tasks.map((row) => row.text), ...limitations].join('\n'),
  };
}


