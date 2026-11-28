// Pure projections for the read-only runs route. Everything here is display
// logic: terminal words, phase completion, the five-dimension comparison, and
// the ban on composite/score surfaces. It never invents a selection reason.

import type { RunCritique, RunPhase, RunRow } from './client.ts';

export const TERMINAL_STATES = [
  'completed_with_selection',
  'completed_no_selection',
  'no_pair_no_run',
  'aborted_by_user',
  'failed',
] as const;

export const RUBRIC_DIMENSIONS = [
  'falsifiability',
  'evidence_support',
  'decision_consequence',
  'specificity',
  'alternatives',
] as const;

const DIMENSION_LABELS: Record<string, string> = {
  falsifiability: '可证伪性',
  evidence_support: '证据支持',
  decision_consequence: '决策后果',
  specificity: '具体性',
  alternatives: '备择方案',
};

const PHASE_ORDER = [
  'seed',
  'generate',
  'evolve',
  'dry_run',
  'commit_candidates',
  'critique_pair',
  'select',
  'compile',
  'run',
];

const PHASE_LABELS: Record<string, string> = {
  seed: '种子',
  generate: '生成',
  evolve: '演化',
  dry_run: '试运行',
  commit_candidates: '提交候选',
  critique_pair: '盲评',
  select: '选择',
  compile: '编译',
  run: '运行',
};

const COMPOSITE_KEYS = new Set([
  'composite',
  'total_score',
  'quality_score',
  'weighted_total',
  'average_score',
  'win_rate',
  'confidence_percentage',
  'radar',
]);

export const NOTES = {
  noScore: 'no single preference score; ties and uncertainty become unresolved',
  selectedScope: 'the only selected item of this run; not ranked against the side branch',
  sideBranch: 'side branch, not selected; not compiled; no credit',
  noPair: 'this run formed no evaluable candidate pair',
  zeroCandidates: 'this run has no candidates',
  missingReason: 'reason not recorded (the selection record has no reason)',
  verdictIsNotReason: 'this is verdict data, not a selection reason',
  familyWarning: 'same model with swapped order is a position check, not two independent raters',
  qualityCaveat: 'form quality, not scientific truth, and not a rater preference score',
} as const;

export function terminalShape(state: string | null): string {
  switch (state) {
    case 'completed_with_selection': return '◆';
    case 'completed_no_selection': return '◇';
    case 'no_pair_no_run': return '≡';
    case 'aborted_by_user': return '⊘';
    case 'failed': return '✕';
    default: return '⌁';
  }
}

export function terminalLabel(state: string | null): string {
  switch (state) {
    case 'completed_with_selection': return '已完成 · 有选中';
    case 'completed_no_selection': return '已完成 · 无选中';
    case 'no_pair_no_run': return '无可评估候选对';
    case 'aborted_by_user': return '用户中止';
    case 'failed': return '失败';
    default: return '未记录';
  }
}

export function truncationLabel(value: string | null): string {
  switch (value) {
    case 'none': return '无截断';
    case 'wall_clock': return 'wall clock 截断';
    case 'retry_budget': return '重试预算截断';
    case 'start_budget': return '启动预算截断';
    default: return 'not_recorded';
  }
}

export function fidelityLabel(value: string | null): string {
  if (value === 'stub') return 'stub（模拟评分）';
  if (value === 'live') return 'live（真实模型）';
  if (value === 'unknown') return 'unknown（未知）';
  return 'not_recorded';
}

export function claimableLabel(value: boolean): string {
  return value ? 'claimable=true' : 'claimable=false';
}

export function originLabel(value: string | null): string {
  if (value === 'demo') return 'demo（非 search 选中）';
  if (value === 'stub') return 'stub';
  if (value === 'live') return 'live';
  return 'not_recorded';
}

export function provenanceLabel(value: string | null): string {
  if (value === 'complete') return 'complete';
  if (value === 'partial') return 'partial';
  if (value === 'legacy') return 'legacy';
  return 'not_recorded';
}

export function selectionOutcomeLabel(value: string | null): string {
  if (value === 'selected') return 'selected';
  if (value === 'unresolved') return 'unresolved';
  if (value === 'not_attempted') return 'not_attempted';
  return 'not_recorded';
}

export function formatWallClock(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return 'not_recorded';
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

export function formatCalls(calls: number | null, max: number | null): string {
  const left = calls === null ? 'not_recorded' : String(calls);
  const right = max === null ? 'not_recorded' : String(max);
  return `${left}/${right}`;
}

export function formatCount(value: number | null): string {
  return value === null || !Number.isFinite(value) ? 'not_recorded' : String(value);
}

export function formatBytes(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return 'not_recorded';
  return value < 1024 ? `${value} B` : `${(value / 1024).toFixed(1)} KiB`;
}

export function shortRevision(
  selected: { hypothesis_id: string; revision: number | null } | null,
): string {
  if (selected === null) return 'not_recorded';
  const revision = selected.revision === null ? 'not_recorded' : `r${selected.revision}`;
  return `${selected.hypothesis_id} ${revision}`;
}

export function phaseLabel(phase: string): string {
  return PHASE_LABELS[phase] ?? phase;
}

/** Show every expected phase. A phase that never started is `not_started`;
 *  `running` is never a display state because a record is terminal. */
export function phasesForDisplay(
  phases: RunPhase[],
  candidatesTotal: number | null,
): RunPhase[] {
  const byPhase = new Map<string, RunPhase>();
  for (const phase of phases) {
    if (!byPhase.has(phase.phase)) byPhase.set(phase.phase, phase);
  }
  const rows: RunPhase[] = [];
  for (const name of PHASE_ORDER) {
    const found = byPhase.get(name);
    if (found === undefined) {
      const skipped = name === 'evolve' && candidatesTotal === 0;
      rows.push({
        phase: name,
        status: skipped ? 'skipped' : 'not_started',
        reason: skipped ? 'no parent' : null,
        wall_ms: null,
        candidate_id: null,
        outcome: null,
      });
      continue;
    }
    rows.push({
      ...found,
      status: found.status === 'running' ? 'not_started' : found.status,
    });
  }
  return rows;
}

export interface DimensionRow {
  dimension: string;
  label: string;
  a: string;
  b: string;
  agreement: 'agree' | 'differ' | 'not_recorded';
}

function orderedCritiques(critiques: RunCritique[]): RunCritique[] {
  return [...critiques].sort((left, right) =>
    (left.rater_slot ?? 99) - (right.rater_slot ?? 99));
}

export function dimensionRows(critiques: RunCritique[]): DimensionRow[] {
  const ordered = orderedCritiques(critiques);
  const first = ordered[0] ?? null;
  const second = ordered[1] ?? null;
  return RUBRIC_DIMENSIONS.map((dimension) => {
    const a = first?.verdict?.dimensions[dimension]?.choice ?? 'not_recorded';
    const b = second?.verdict?.dimensions[dimension]?.choice ?? 'not_recorded';
    return {
      dimension,
      label: DIMENSION_LABELS[dimension] ?? dimension,
      a,
      b,
      agreement: dimensionAgreement(a, b, first?.blind_order ?? null, second?.blind_order ?? null),
    };
  });
}

/** Both raters saw the same pair with swapped order labels, so an A from one
 *  rater means the same candidate as a B from the other. Compare unblinded
 *  choices without needing candidate identities. */
function dimensionAgreement(
  a: string,
  b: string,
  orderA: number | null,
  orderB: number | null,
): 'agree' | 'differ' | 'not_recorded' {
  if (a === 'not_recorded' || b === 'not_recorded') return 'not_recorded';
  if (orderA === null || orderB === null) return 'not_recorded';
  const normalizedB = orderA === orderB
    ? b
    : b === 'A' ? 'B' : b === 'B' ? 'A' : b;
  return a === normalizedB ? 'agree' : 'differ';
}

export function raterFamilyWarning(critiques: RunCritique[]): boolean {
  const families = critiques
    .map((critique) => critique.model_family)
    .filter((value): value is string => value !== null && value !== 'unknown');
  return families.length >= 2 && new Set(families).size === 1;
}

export function blindOrderLabel(order: number | null): string {
  if (order === 0) return 'A → B';
  if (order === 1) return 'B → A';
  return 'not_recorded';
}

export function conclusionFor(row: RunRow): string {
  if (row.invalid) return '记录不可读；不显示推断值。';
  if (row.legacy) return 'legacy run：record.json 缺失，字段不补造。';
  switch (row.terminal_state) {
    case 'completed_with_selection':
      return '本次 run 选中了 1 个候选；是否可用于主张由 claimable 单独决定。';
    case 'completed_no_selection':
      return '本次 run 已完成但没有选中候选；这是一个结果，不是错误。';
    case 'no_pair_no_run':
      return '本次 run 没有形成可评估的候选对；这是一个结果，不是失败。';
    case 'aborted_by_user':
      return '本次 run 由用户中止；已完成阶段保留在 L1。';
    case 'failed':
      return '本次 run 失败；原因与预算见 L1，不把它当作空结果。';
    default:
      return '终态未记录；不根据其他字段反推。';
  }
}

export function emptyStateFor(catalog: {
  roots: Array<{ available: boolean; run_count: number }>;
  runs: unknown[];
}): 'no_roots' | 'no_runs' | null {
  if (catalog.roots.every((root) => !root.available)) return 'no_roots';
  if (catalog.runs.length === 0) return 'no_runs';
  return null;
}

/** Remove composite/score keys before any render or download. */
export function stripComposite(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripComposite);
  if (value === null || typeof value !== 'object') return value;
  const output: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (COMPOSITE_KEYS.has(key)) continue;
    output[key] = stripComposite(child);
  }
  return output;
}

export function forbiddenScoreKeys(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((child, index) => forbiddenScoreKeys(child, `${path}[${index}]`));
  }
  if (value === null || typeof value !== 'object') return [];
  const found: string[] = [];
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const childPath = path === '' ? key : `${path}.${key}`;
    if (COMPOSITE_KEYS.has(key)) found.push(childPath);
    found.push(...forbiddenScoreKeys(child, childPath));
  }
  return found;
}

export function selectionReasonLines(record: {
  selection_reason: string[] | null;
  unresolved_reason: string | null;
  selection_outcome: string | null;
  selection: Record<string, any> | null;
}): string[] {
  const reasons = record.selection_reason ?? [];
  if (record.selection_outcome === 'selected') {
    return reasons.length > 0 ? reasons : [NOTES.missingReason];
  }
  if (record.unresolved_reason !== null) return [record.unresolved_reason];
  if (record.selection === null) return ['not_recorded'];
  return reasons.length > 0 ? reasons : ['not_recorded'];
}

export function countLabel(counts: {
  rater_unresolved: number;
  decision_support_tie: number;
}): string {
  return `rater unresolved ${counts.rater_unresolved} · decision-support tie ${counts.decision_support_tie}`;
}
