// Ticket 14: same-panel holdout vs independent lines.
//
// The `holdout_replication` task splits the discovery panel's *own* materials
// (`holdout_policy` = `kinship_within`, or the hash/parity fallbacks), so no
// holdout run is independent validation: it is a same-panel split. Only the
// Stage 1 72-line design is `independent lines`, and its wet lab has not run
// (`not_run`). The two groups are projected separately and never merged; a
// missing value stays `not_recorded` rather than `0`. Nothing here writes
// state: these are read-only projections of one detail payload.

import type { HypothesisDetail } from './ledger.ts';
import { fmtValue } from '../evidence/record.ts';

/** `same_panel` covers every split of the discovery panel's own materials. */
export type HoldoutKind = 'same_panel' | 'not_recorded';

/** The recorded split token; `parity` is the even/odd fallback. */
export type HoldoutPolicy = 'kinship_within' | 'hash' | 'parity' | 'not_recorded';

/** Solid-muted for kinship, hatched where material structure is not guaranteed. */
export type HoldoutShape = 'solid' | 'hatched' | 'hollow';

/** The one English label a same-panel split is allowed to carry. */
export const SAME_PANEL_LABEL = 'same-panel split';

/** The one caveat every same-panel split carries, in every surface. */
export const SAME_PANEL_NOTE =
  '同批材料分半：材料仍来自发现面板的同一批 239 系；不增加新的自交系材料。';

export interface HoldoutText {
  kind: HoldoutKind;
  /** The English label this group is allowed to carry. */
  label: string;
  /** The Chinese label beside it. */
  labelZh: string;
  shape: HoldoutShape;
  note: string;
  /** The extra warning the hash/parity fallbacks need, or null. */
  warning: string | null;
}

/**
 * The fixed vocabulary. No label here reads as independent validation, and the
 * hash fallback says out loud that material structure is not guaranteed.
 */
export const HOLDOUT_TEXT: Record<HoldoutPolicy, HoldoutText> = {
  kinship_within: {
    kind: 'same_panel',
    label: SAME_PANEL_LABEL,
    labelZh: '同批材料分半',
    shape: 'solid',
    note: SAME_PANEL_NOTE,
    warning: null,
  },
  hash: {
    kind: 'same_panel',
    label: 'random split, material structure not guaranteed',
    labelZh: '随机分半，材料结构不保证',
    shape: 'hatched',
    note: SAME_PANEL_NOTE,
    warning: 'hash 分半按哈希值随机切分，不保证家系/亚群结构；仍来自同一批材料。',
  },
  parity: {
    kind: 'same_panel',
    label: 'parity fallback (same-panel)',
    labelZh: '奇偶回退分半（同批材料）',
    shape: 'hatched',
    note: SAME_PANEL_NOTE,
    warning: '奇偶回退按材料顺序交替切分，不是独立材料；仍来自同一批材料。',
  },
  not_recorded: {
    kind: 'not_recorded',
    label: 'not_recorded',
    labelZh: '未记录',
    shape: 'hollow',
    note: '没有记录分半策略：不补造同批材料分半，也不补造独立材料。',
    warning: null,
  },
};

/**
 * The Stage 1 independent-line design, exactly as pre-registered in
 * `research/stage1/preregistration.md` (2026-10-24):
 * 72 inbred lines not in the 239-line discovery panel (line 23), minimum 60
 * analyzable lines after QC (line 79), analytic Fisher-z power 0.797 for
 * partial rho 0.30 with five genotype PCs (lines 62, 102-104), and
 * 72 × 2 × 3 = 432 plants (lines 34-35). Status is `not_run`: `research/stage1/
 * README.md` says the wet-lab experiment has not run and there is no samples
 * table yet. This block is a design fact, not evidence and not a number in the
 * hypothesis chain.
 */
export interface Stage1Facts {
  label: 'independent lines';
  labelZh: '独立自交系';
  /** `not_run` (never executed) is not `no_change`. */
  status: 'not_run';
  statusText: string;
  lines: number;
  /** Minimum analyzable lines after QC. */
  minLines: number;
  /** Analytic Fisher-z power at `powerPartialRho` with `genotypePcs` controls. */
  power: number;
  powerPartialRho: number;
  genotypePcs: number;
  treatments: number;
  replicates: number;
  plants: number;
  discoveryPanelLines: number;
  /** The pre-registration's own date; no filesystem path is rendered. */
  source: string;
  note: string;
  cycleNote: string;
  isEvidence: false;
}

export const STAGE1_FACTS: Stage1Facts = {
  label: 'independent lines',
  labelZh: '独立自交系',
  status: 'not_run',
  statusText: 'not_run · 湿实验未执行，还没有 samples 表',
  lines: 72,
  minLines: 60,
  power: 0.797,
  powerPartialRho: 0.3,
  genotypePcs: 5,
  treatments: 2,
  replicates: 3,
  plants: 432,
  discoveryPanelLines: 239,
  source: 'preregistration 2026-10-24',
  note: '72 系不在 239 系发现面板内；QC 后最少 60 系；功效 0.797（partial ρ 0.30，5 个基因型 PC）；72×2×3 = 432 株。',
  cycleNote: '五个温室包（B+C）不验证独立自交系；这里只有设计事实，不进证据，也不进假设链的任何数字。',
  isEvidence: false,
};

export interface HoldoutEstimateRow {
  key: 'discovery' | 'holdout';
  label: string;
  rho: number | null;
  n: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  text: string;
}

export interface HoldoutFacts {
  taskType: 'holdout_replication';
  /** A `holdout_replication` investigation exists. */
  taskRecorded: boolean;
  /** That investigation carries a run. */
  runRecorded: boolean;
  failureMode: string | null;
  kind: HoldoutKind;
  policy: HoldoutPolicy;
  /** The English label; `holdoutLabel()` is what ticket 06 prints. */
  label: string;
  labelZh: string;
  shape: HoldoutShape;
  hatched: boolean;
  /** Solid but muted: recorded, yet never a pass. */
  muted: boolean;
  note: string;
  warning: string | null;
  discoveryN: number | null;
  holdoutN: number | null;
  /** `discovery n <n> · holdout n <n>`; both always present. */
  nText: string;
  discoveryNText: string;
  holdoutNText: string;
  /** `split_policy` verbatim, or `not_recorded`. */
  splitPolicy: string;
  /** `holdout_policy` verbatim, or `not_recorded`. */
  holdoutPolicyRaw: string;
  policyText: string;
  estimates: HoldoutEstimateRow[];
  estimatesText: string;
  /** `n 不同 · 不做跨 n 比较` when the two n differ; else null. */
  compareNote: string | null;
  /** Why no split policy is shown (missing task, no run, preflight skip). */
  runNote: string | null;
  stage1: Stage1Facts;
}

function recordOf(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function policyString(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * Display formatting is the evidence layer's own `fmtValue`; the structured
 * fields keep the raw value.
 */
function numberText(value: number | null): string {
  return fmtValue(value);
}

function investigationsOf(detail: HypothesisDetail | null | undefined): Array<Record<string, any>> {
  const list = Array.isArray(detail?.investigations) ? detail?.investigations ?? [] : [];
  return list.filter((entry) => entry !== null && typeof entry === 'object');
}

function currentRevisionOf(detail: HypothesisDetail | null | undefined): number | null {
  return finite(detail?.current_revision?.revision) ?? finite(detail?.hypothesis?.current_revision);
}

/**
 * The holdout investigation of the current revision, primary first — the same
 * "current revision's primary-then-latest run" rule the evidence strip and the
 * package gene tasks use, so the three surfaces cannot pick different runs. An
 * older revision's holdout run is never mixed in: when the current revision
 * records none, the answer is null (`not_recorded`).
 */
function holdoutInvestigationOf(detail: HypothesisDetail | null | undefined): Record<string, any> | null {
  const list = investigationsOf(detail).filter((entry) => entry.task_type === 'holdout_replication');
  if (list.length === 0) return null;
  const current = currentRevisionOf(detail);
  if (current === null) return list.find((entry) => entry.primary === true) ?? list[0];
  const exact = list.filter((entry) => finite(entry.revision) === current);
  return exact.find((entry) => entry.primary === true) ?? exact[0] ?? null;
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
 * Only a recorded `holdout_policy` names the split kind. A policy string that
 * says `parity` is the even/odd fallback; anything else is `not_recorded`,
 * never a guess and never a silent `kinship_within`.
 */
function policyOf(metrics: Record<string, any>, run: Record<string, any> | null): HoldoutPolicy {
  const holdout = policyString(metrics.holdout_policy) || policyString(run?.holdout_policy);
  if (holdout === 'kinship_within') return 'kinship_within';
  if (holdout === 'hash') return 'hash';
  if (holdout.includes('parity')) return 'parity';
  const split = policyString(metrics.split_policy) || policyString(run?.split_policy);
  if (split.includes('parity')) return 'parity';
  return 'not_recorded';
}

function ciText(low: number | null, high: number | null): string {
  if (low === null && high === null) return '95% CI not_recorded';
  return `95% CI ${numberText(low)}–${numberText(high)}`;
}

/**
 * Discovery and holdout each keep their own n and CI. They are never ranked:
 * two different n are two different estimates, not a stronger/weaker pair.
 */
function estimateRows(
  metrics: Record<string, any>,
  discoveryN: number | null,
  holdoutN: number | null,
): HoldoutEstimateRow[] {
  const discoveryRho = finite(metrics.discovery_rho);
  const holdoutRho = finite(metrics.rho);
  const rows: HoldoutEstimateRow[] = [
    {
      key: 'discovery',
      label: 'discovery',
      rho: discoveryRho,
      n: discoveryN,
      ciLow: finite(metrics.discovery_ci_low),
      ciHigh: finite(metrics.discovery_ci_high),
      text: '',
    },
    {
      key: 'holdout',
      label: 'holdout',
      rho: holdoutRho,
      n: holdoutN,
      ciLow: finite(metrics.ci_low),
      ciHigh: finite(metrics.ci_high),
      text: '',
    },
  ];
  for (const row of rows) {
    row.text = `${row.label} ρ ${numberText(row.rho)}（n ${numberText(row.n)}，${ciText(row.ciLow, row.ciHigh)}）`;
  }
  return rows;
}

/**
 * The same-panel holdout group of one detail payload. Both n and the split
 * policy are always present; an absent value is `not_recorded`, never `0`.
 */
export function holdoutFacts(detail: HypothesisDetail | null | undefined): HoldoutFacts {
  const investigation = holdoutInvestigationOf(detail);
  const run = latestRunOf(investigation);
  const metrics = recordOf(run?.metrics);
  const policy = policyOf(metrics, run);
  const text = HOLDOUT_TEXT[policy];
  const discoveryN = finite(metrics.n_discovery);
  const holdoutN = finite(metrics.n_holdout);
  const splitPolicy = typeof metrics.split_policy === 'string' && metrics.split_policy !== ''
    ? metrics.split_policy
    : 'not_recorded';
  const holdoutPolicyRaw = typeof metrics.holdout_policy === 'string' && metrics.holdout_policy !== ''
    ? metrics.holdout_policy
    : 'not_recorded';
  const failureMode = typeof run?.failure_mode === 'string' && run.failure_mode !== ''
    ? run.failure_mode
    : null;
  const estimates = estimateRows(metrics, discoveryN, holdoutN);
  const runNote = investigation === null
    ? '没有记录 holdout_replication 任务'
    : run === null
      ? 'holdout 任务没有 run（未运行）'
      : failureMode === null
        ? null
        : `holdout run 未执行 · ${failureMode}`;
  return {
    taskType: 'holdout_replication',
    taskRecorded: investigation !== null,
    runRecorded: run !== null,
    failureMode,
    kind: text.kind,
    policy,
    label: text.label,
    labelZh: text.labelZh,
    shape: text.shape,
    hatched: text.shape === 'hatched',
    muted: text.shape === 'solid',
    note: text.note,
    warning: text.warning,
    discoveryN,
    holdoutN,
    nText: `discovery n ${numberText(discoveryN)} · holdout n ${numberText(holdoutN)}`,
    discoveryNText: numberText(discoveryN),
    holdoutNText: numberText(holdoutN),
    splitPolicy,
    holdoutPolicyRaw,
    policyText: `holdout_policy ${holdoutPolicyRaw} · split_policy ${splitPolicy}`,
    estimates,
    estimatesText: estimates.map((row) => row.text).join(' · '),
    compareNote: discoveryN !== null && holdoutN !== null && discoveryN !== holdoutN
      ? 'n 不同 · 不做跨 n 比较'
      : null,
    runNote,
    stage1: STAGE1_FACTS,
  };
}

/**
 * The single string ticket 06 prints in the package sheet, so the label is the
 * same in the workbench and on paper. `not_recorded` stays `not_recorded`.
 */
export function holdoutLabel(facts: HoldoutFacts | null | undefined): string {
  if (facts === null || facts === undefined) return 'not_recorded';
  if (facts.policy === 'not_recorded') return 'not_recorded';
  return `${facts.label}（${facts.labelZh}）`;
}
