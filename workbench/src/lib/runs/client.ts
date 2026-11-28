// Read-only search-run client. It reaches only the narrow GET bridge and never
// receives a filesystem path: runs are addressed by opaque tokens and roots by
// their configured labels.

import { getDomainApiBase } from '../domain-extensions.ts';

async function getJson<T>(path: string): Promise<T> {
  const apiBase = getDomainApiBase();
  if (!apiBase) throw new Error('未加载领域数据服务');
  const response = await fetch(apiBase + path, { credentials: 'same-origin' });
  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    let code: string | undefined;
    let diagnostic: RunReadDiagnostic | undefined;
    try {
      const payload = await response.json() as { error?: unknown; code?: unknown; read_diagnostic?: unknown };
      code = typeof payload.code === 'string' ? payload.code : undefined;
      diagnostic = normalizeReadDiagnostic(payload.read_diagnostic);
      detail = [payload.code, payload.error]
        .filter((value) => typeof value === 'string' && value !== '')
        .join(': ') || detail;
    } catch { /* keep HTTP */ }
    throw Object.assign(new Error(detail), { status: response.status, code, read_diagnostic: diagnostic });
  }
  return response.json() as Promise<T>;
}

function record(value: unknown): Record<string, any> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function number(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Read transport only; never a scientific outcome or an export field. */
export interface RunReadDiagnostic {
  cause: 'api_error' | 'recorded_empty' | 'truncated' | 'unconfigured' | 'disabled' | null;
  reason: string | null;
}

function normalizeReadDiagnostic(value: unknown): RunReadDiagnostic | undefined {
  const item = record(value);
  const cause = item?.cause;
  if (cause !== null && cause !== 'api_error' && cause !== 'recorded_empty' && cause !== 'truncated'
    && cause !== 'unconfigured' && cause !== 'disabled') return undefined;
  return { cause, reason: text(item?.reason) };
}

export interface RunRoot {
  id: string;
  label: string;
  kind: 'default' | 'added';
  available: boolean;
  reason: string | null;
  run_count: number;
  truncated?: boolean;
  read_diagnostic?: RunReadDiagnostic;
}

export interface RunSelectionRef {
  hypothesis_id: string;
  revision: number | null;
}

export interface RunRow {
  token: string;
  run_id: string;
  created_at: string | null;
  finished_at: string | null;
  terminal_state: string | null;
  truncation: string | null;
  reason_code: string | null;
  record_state: string;
  fidelity: string;
  claimable: boolean;
  selection_origin: string | null;
  provenance_status: string;
  selection_outcome: string | null;
  selected: RunSelectionRef | null;
  candidates_total: number | null;
  selected_count: number | null;
  never_selected: number | null;
  decision_support_tie: boolean;
  wall_clock_ms: number | null;
  llm_calls: number | null;
  llm_calls_max: number | null;
  credit_rows: number | null;
  dataset_version: string | null;
  legacy: boolean;
  invalid: boolean;
  error_code: string | null;
  missing_fields: string[];
}

export interface RunCounts {
  terminal_states: Record<string, number>;
  rater_unresolved: number;
  decision_support_tie: number;
  empty_candidates: number;
  legacy: number;
  invalid: number;
}

export interface RunCatalog {
  roots: RunRoot[];
  counts: RunCounts;
  runs: RunRow[];
  truncated?: boolean;
  max_runs_per_root?: number;
  read_diagnostic?: RunReadDiagnostic;
}

export interface RunCandidate {
  candidate_id: string | null;
  hypothesis_id: string | null;
  revision: number | null;
  operation: string | null;
  candidate_disposition: string;
  decision_support_tie: boolean;
  compiled: boolean | null;
}

export interface RunPhase {
  phase: string;
  status: string;
  reason: string | null;
  wall_ms: number | null;
  candidate_id: string | null;
  outcome: string | null;
}

export interface RunVerdict {
  dimensions: Record<string, { choice: string }>;
  overall: string | null;
  hard_flags: string[];
}

export interface RunCritique {
  critique_id: string | null;
  rater_slot: number | null;
  rater_model: string | null;
  model_family: string | null;
  blind_order: number | null;
  agreement: string | null;
  valid: boolean | null;
  verdict_unblinded: string | null;
  verdict: RunVerdict | null;
}

export interface RunConsequence {
  outcome: string | null;
  branch: string | null;
  action: string | null;
  consequence_status: string | null;
  used_in_selection: boolean | null;
  source: string | null;
}

export interface RunRecord {
  run_id: string | null;
  dataset_version: string | null;
  condition: string | null;
  terminal_state: string | null;
  truncation: string | null;
  reason_code: string | null;
  fidelity: string;
  record_state: string;
  selection_outcome: string | null;
  selection_origin: string | null;
  provenance_status: string;
  claimable: boolean;
  budget: Record<string, any>;
  provenance: Record<string, any>;
  derived_from: Record<string, any>;
  record_sha256: string | null;
  missing_fields: string[];
  critiques: RunCritique[];
  selection: Record<string, any> | null;
  selection_reason: string[] | null;
  unresolved_reason: string | null;
  decision_support_tie: boolean;
  candidates: RunCandidate[];
  candidates_total: number | null;
  selected: number | null;
  never_selected: number | null;
  credit_rows: number | null;
  phases: RunPhase[];
  consequence: RunConsequence | null;
  cause_counts: { call_timeout: number | null; provider_error: number | null };
  source_registry_sha: string | null;
}

export interface RunArtifact {
  name: string;
  bytes: number;
}

export interface RunDetail {
  run: RunRow;
  legacy: boolean;
  invalid: boolean;
  error_code: string | null;
  record: RunRecord | null;
  artifacts: RunArtifact[];
}

function normalizeRoot(value: unknown): RunRoot | null {
  const item = record(value);
  const id = text(item?.id);
  if (id === null) return null;
  return {
    id,
    label: text(item?.label) ?? id,
    kind: item?.kind === 'added' ? 'added' : 'default',
    available: item?.available === true,
    reason: text(item?.reason),
    run_count: number(item?.run_count) ?? 0,
    ...(typeof item?.truncated === 'boolean' ? { truncated: item.truncated } : {}),
    ...(normalizeReadDiagnostic(item?.read_diagnostic) === undefined ? {} : { read_diagnostic: normalizeReadDiagnostic(item?.read_diagnostic) }),
  };
}

function normalizeSelection(value: unknown): RunSelectionRef | null {
  const item = record(value);
  const hypothesisId = text(item?.hypothesis_id);
  if (hypothesisId === null) return null;
  return { hypothesis_id: hypothesisId, revision: number(item?.revision) };
}

export function normalizeRow(value: unknown): RunRow | null {
  const item = record(value);
  const token = text(item?.token);
  if (token === null) return null;
  return {
    token,
    run_id: text(item?.run_id) ?? `run-${token.slice(0, 8)}`,
    created_at: text(item?.created_at),
    finished_at: text(item?.finished_at),
    terminal_state: text(item?.terminal_state),
    truncation: text(item?.truncation),
    reason_code: text(item?.reason_code),
    record_state: text(item?.record_state) ?? 'partial',
    fidelity: text(item?.fidelity) ?? 'unknown',
    claimable: item?.claimable === true,
    selection_origin: text(item?.selection_origin),
    provenance_status: text(item?.provenance_status) ?? 'partial',
    selection_outcome: text(item?.selection_outcome),
    selected: normalizeSelection(item?.selected),
    candidates_total: number(item?.candidates_total),
    selected_count: number(item?.selected_count),
    never_selected: number(item?.never_selected),
    decision_support_tie: item?.decision_support_tie === true,
    wall_clock_ms: number(item?.wall_clock_ms),
    llm_calls: number(item?.llm_calls),
    llm_calls_max: number(item?.llm_calls_max),
    credit_rows: number(item?.credit_rows),
    dataset_version: text(item?.dataset_version),
    legacy: item?.legacy === true,
    invalid: item?.invalid === true,
    error_code: text(item?.error_code),
    missing_fields: Array.isArray(item?.missing_fields)
      ? item.missing_fields.filter((entry: unknown): entry is string => typeof entry === 'string')
      : [],
  };
}

function normalizePhase(value: unknown): RunPhase | null {
  const item = record(value);
  const phase = text(item?.phase);
  if (phase === null) return null;
  return {
    phase,
    status: text(item?.status) ?? 'not_started',
    reason: text(item?.reason),
    wall_ms: number(item?.wall_ms),
    candidate_id: text(item?.candidate_id),
    outcome: text(item?.outcome),
  };
}

function normalizeCritique(value: unknown): RunCritique | null {
  const item = record(value);
  if (item === null) return null;
  const verdict = record(item.verdict);
  const dimensions: Record<string, { choice: string }> = {};
  const rawDimensions = record(verdict?.dimensions);
  if (rawDimensions !== null) {
    for (const [name, entry] of Object.entries(rawDimensions)) {
      const choice = text(record(entry)?.choice);
      if (choice !== null) dimensions[name] = { choice };
    }
  }
  return {
    critique_id: text(item.critique_id),
    rater_slot: number(item.rater_slot),
    rater_model: text(item.rater_model),
    model_family: text(item.model_family),
    blind_order: number(item.blind_order),
    agreement: text(item.agreement),
    valid: typeof item.valid === 'boolean' ? item.valid : null,
    verdict_unblinded: text(item.verdict_unblinded),
    verdict: verdict === null ? null : {
      dimensions,
      overall: text(verdict.overall),
      hard_flags: Array.isArray(verdict.hard_flags)
        ? verdict.hard_flags.filter((flag: unknown): flag is string => typeof flag === 'string')
        : [],
    },
  };
}

function normalizeCandidate(value: unknown): RunCandidate | null {
  const item = record(value);
  if (item === null) return null;
  return {
    candidate_id: text(item.candidate_id),
    hypothesis_id: text(item.hypothesis_id),
    revision: number(item.revision),
    operation: text(item.operation),
    candidate_disposition: text(item.candidate_disposition) ?? 'never_selected',
    decision_support_tie: item.decision_support_tie === true,
    compiled: typeof item.compiled === 'boolean' ? item.compiled : null,
  };
}

function normalizeConsequence(value: unknown): RunConsequence | null {
  const item = record(value);
  if (item === null) return null;
  return {
    outcome: text(item.outcome),
    branch: text(item.branch),
    action: text(item.action),
    consequence_status: text(item.consequence_status),
    used_in_selection: typeof item.used_in_selection === 'boolean' ? item.used_in_selection : null,
    source: text(item.source),
  };
}

export function normalizeRecord(value: unknown): RunRecord | null {
  const item = record(value);
  if (item === null) return null;
  return {
    run_id: text(item.run_id),
    dataset_version: text(item.dataset_version),
    condition: text(item.condition),
    terminal_state: text(item.terminal_state),
    truncation: text(item.truncation),
    reason_code: text(item.reason_code),
    fidelity: text(item.fidelity) ?? 'unknown',
    record_state: text(item.record_state) ?? 'partial',
    selection_outcome: text(item.selection_outcome),
    selection_origin: text(item.selection_origin),
    provenance_status: text(item.provenance_status) ?? 'partial',
    claimable: item.claimable === true,
    budget: record(item.budget) ?? {},
    provenance: record(item.provenance) ?? {},
    derived_from: record(item.derived_from) ?? {},
    record_sha256: text(item.record_sha256),
    missing_fields: Array.isArray(item.missing_fields)
      ? item.missing_fields.filter((entry: unknown): entry is string => typeof entry === 'string')
      : [],
    critiques: Array.isArray(item.critiques)
      ? item.critiques.flatMap((entry: unknown): RunCritique[] => {
        const critique = normalizeCritique(entry);
        return critique === null ? [] : [critique];
      })
      : [],
    selection: record(item.selection),
    selection_reason: Array.isArray(item.selection_reason)
      ? item.selection_reason.filter((entry: unknown): entry is string => typeof entry === 'string')
      : null,
    unresolved_reason: text(item.unresolved_reason),
    decision_support_tie: item.decision_support_tie === true,
    candidates: Array.isArray(item.candidates)
      ? item.candidates.flatMap((entry: unknown): RunCandidate[] => {
        const candidate = normalizeCandidate(entry);
        return candidate === null ? [] : [candidate];
      })
      : [],
    candidates_total: number(item.candidates_total),
    selected: number(item.selected),
    never_selected: number(item.never_selected),
    credit_rows: number(item.credit_rows),
    phases: Array.isArray(item.phases)
      ? item.phases.flatMap((entry: unknown): RunPhase[] => {
        const phase = normalizePhase(entry);
        return phase === null ? [] : [phase];
      })
      : [],
    consequence: normalizeConsequence(item.consequence),
    cause_counts: {
      call_timeout: number(record(item.cause_counts)?.call_timeout),
      provider_error: number(record(item.cause_counts)?.provider_error),
    },
    source_registry_sha: text(item.source_registry_sha),
  };
}

export async function listRunRoots(): Promise<RunRoot[]> {
  const payload = await getJson<{ roots?: unknown }>('/runs/roots');
  return Array.isArray(payload.roots)
    ? payload.roots.flatMap((entry): RunRoot[] => {
      const root = normalizeRoot(entry);
      return root === null ? [] : [root];
    })
    : [];
}

export async function listRuns(root?: string): Promise<RunCatalog> {
  const query = root === undefined || root === '' ? '' : `?root=${encodeURIComponent(root)}`;
  const payload = await getJson<{
    roots?: unknown; counts?: unknown; runs?: unknown;
    truncated?: unknown; max_runs_per_root?: unknown; read_diagnostic?: unknown;
  }>(`/runs${query}`);
  const counts = record(payload.counts) ?? {};
  return {
    ...(typeof payload.truncated === 'boolean' ? { truncated: payload.truncated } : {}),
    ...(typeof payload.max_runs_per_root === 'number' ? { max_runs_per_root: payload.max_runs_per_root } : {}),
    ...(normalizeReadDiagnostic(payload.read_diagnostic) === undefined ? {} : { read_diagnostic: normalizeReadDiagnostic(payload.read_diagnostic) }),
    roots: Array.isArray(payload.roots)
      ? payload.roots.flatMap((entry): RunRoot[] => {
        const item = normalizeRoot(entry);
        return item === null ? [] : [item];
      })
      : [],
    counts: {
      terminal_states: record(counts.terminal_states) !== null
        ? Object.fromEntries(
          Object.entries(record(counts.terminal_states) as Record<string, unknown>)
            .map(([key, value]) => [key, number(value) ?? 0]),
        )
        : {},
      rater_unresolved: number(counts.rater_unresolved) ?? 0,
      decision_support_tie: number(counts.decision_support_tie) ?? 0,
      empty_candidates: number(counts.empty_candidates) ?? 0,
      legacy: number(counts.legacy) ?? 0,
      invalid: number(counts.invalid) ?? 0,
    },
    runs: Array.isArray(payload.runs)
      ? payload.runs.flatMap((entry): RunRow[] => {
        const row = normalizeRow(entry);
        return row === null ? [] : [row];
      })
      : [],
  };
}

export async function getRun(token: string): Promise<RunDetail> {
  const payload = await getJson<{
    run?: unknown;
    legacy?: unknown;
    invalid?: unknown;
    error_code?: unknown;
    record?: unknown;
    artifacts?: unknown;
  }>(`/runs/${encodeURIComponent(token)}`);
  const row = normalizeRow(payload.run);
  if (row === null) throw new Error('RUN_PAYLOAD_INVALID: missing run row');
  return {
    run: row,
    legacy: payload.legacy === true,
    invalid: payload.invalid === true,
    error_code: text(payload.error_code),
    record: normalizeRecord(payload.record),
    artifacts: Array.isArray(payload.artifacts)
      ? payload.artifacts.flatMap((entry): RunArtifact[] => {
        const item = record(entry);
        const name = text(item?.name);
        if (name === null) return [];
        return [{ name, bytes: number(item?.bytes) ?? 0 }];
      })
      : [],
  };
}

export async function fetchRunRecord(token: string): Promise<unknown> {
  return getJson<unknown>(`/runs/${encodeURIComponent(token)}/record`);
}
