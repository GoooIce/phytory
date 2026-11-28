// Ticket 05: the metabolite identity gate and the local identity record.
//
// A package may only be assembled once the axis metabolite's identity is
// confirmed: the registry `classified` flag AND a locally recorded MS2 AND a
// locally recorded standard. Everything here is a read-only projection plus
// one local record (`genieyumi.identity.v1:<entityId>`): no registry, server,
// policy or answer-envelope write exists in this module. An absent value is
// `not_recorded` and blocks the gate; it is never confirmed and never zero.
//
// External annotations (`super_class` / `class` / `sub_class`) come from the
// metabolite table. They are context for one collapsed note: they are not
// evidence, not a sort key and not an export field.

import type { HypothesisDetail } from './ledger.ts';
import { stripTasks, type StripTask } from './facts.ts';

/** The three states of one identity check; the words live in `IDENTITY_STATE_TEXT`. */
export type IdentityCheck = 'confirmed' | 'failed' | 'not_recorded';

/** What a local record may say about MS2 or the standard. */
export type IdentityRecordState = 'recorded' | 'absent' | 'not_recorded';

/** What a human recorded locally about one metabolite's identity. */
export interface LocalIdentity {
  entityId: string;
  ms2: IdentityRecordState;
  standard: IdentityRecordState;
  note: string | null;
  operator: string | null;
  recordedAt: string;
}

export interface LocalIdentityInput {
  entityId: string;
  ms2: IdentityRecordState;
  standard: IdentityRecordState;
  operator?: string | null;
  note?: string | null;
  recordedAt?: string;
}

export interface IdentityFacts {
  entityType: string | null;
  entityId: string | null;
  label: string | null;
  classified: IdentityCheck;
  ms2: IdentityCheck;
  standard: IdentityCheck;
  /** The named reasons the gate is blocked, in classified/MS2/standard order. */
  missing: string[];
  /** `missing.length > 0`: an unresolved check blocks the package. */
  blocked: boolean;
  /** Non-null `super_class` / `class` / `sub_class` as `key: value`, note only. */
  annotations: string[];
}

export const IDENTITY_KEY_PREFIX = 'genieyumi.identity.v1:';
export const IDENTITY_CHANGED_EVENT = 'genieyumi:identity-changed';

/** The gate's words. `未记录` is never a pass and never a zero. */
export const IDENTITY_STATE_TEXT: Record<IdentityCheck, string> = {
  confirmed: '已确认',
  failed: '未确认',
  not_recorded: '未记录',
};

/** The three gate rows, in their fixed order. */
export const IDENTITY_ROWS: Array<{ key: 'classified' | 'ms2' | 'standard'; label: string }> = [
  { key: 'classified', label: 'classified（registry）' },
  { key: 'ms2', label: 'MS2' },
  { key: 'standard', label: '标准品' },
];

export type IdentityStorage = Pick<Storage, 'getItem' | 'setItem'>;

function recordOf(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function recordState(value: unknown): IdentityRecordState {
  if (value === 'recorded' || value === 'absent') return value;
  return 'not_recorded';
}

export function identityStorageKey(entityId: string): string {
  const id = typeof entityId === 'string' ? entityId.trim() : '';
  return `${IDENTITY_KEY_PREFIX}${id === '' ? 'not_recorded' : id}`;
}

/** A form submission as the record it would persist. */
export function localIdentityRecord(input: LocalIdentityInput): LocalIdentity {
  return {
    entityId: input.entityId,
    ms2: recordState(input.ms2),
    standard: recordState(input.standard),
    note: text(input.note),
    operator: text(input.operator),
    recordedAt: text(input.recordedAt) ?? new Date().toISOString(),
  };
}

function classifiedCheck(identity: Record<string, any>): { state: IdentityCheck; missing: string | null } {
  if (identity.classified === true) return { state: 'confirmed', missing: null };
  if (identity.classified === false) return { state: 'failed', missing: 'classified=false' };
  return { state: 'not_recorded', missing: 'classified not_recorded' };
}

/**
 * The gate row's missing-item text follows the ticket's words exactly:
 * `MS2 未记录` / `标准品未记录`, and `<row>=absent` when the local record says
 * the item does not exist.
 */
function localCheck(
  state: IdentityRecordState,
  label: { notRecorded: string; absent: string },
): { state: IdentityCheck; missing: string | null } {
  if (state === 'recorded') return { state: 'confirmed', missing: null };
  if (state === 'absent') return { state: 'failed', missing: label.absent };
  return { state: 'not_recorded', missing: label.notRecorded };
}

/**
 * The gate of one metabolite axis. `detail` is the axis's detail payload (null
 * when it was never fetched or the fetch failed); `local` is the local record
 * for the axis. A missing detail is `classified not_recorded`, so the gate is
 * blocked — a failed fetch is never assumed confirmed.
 */
export function identityFacts(
  detail: HypothesisDetail | null,
  local: LocalIdentity | null,
): IdentityFacts {
  const identity = recordOf(recordOf(detail).identity);
  const annotations = recordOf(identity.annotations);
  const classified = classifiedCheck(identity);
  const ms2 = localCheck(
    local === null ? 'not_recorded' : recordState(local.ms2),
    { notRecorded: 'MS2 未记录', absent: 'MS2=absent' },
  );
  const standard = localCheck(
    local === null ? 'not_recorded' : recordState(local.standard),
    { notRecorded: '标准品未记录', absent: '标准品=absent' },
  );
  const missing = [classified.missing, ms2.missing, standard.missing]
    .filter((item): item is string => item !== null);
  const annotationLines: string[] = [];
  for (const key of ['super_class', 'class', 'sub_class'] as const) {
    const value = text(annotations[key]);
    if (value !== null) annotationLines.push(`${key}: ${value}`);
  }
  return {
    entityType: text(identity.entity_type),
    entityId: text(identity.entity_id),
    label: text(identity.label),
    classified: classified.state,
    ms2: ms2.state,
    standard: standard.state,
    missing,
    blocked: missing.length > 0,
    annotations: annotationLines,
  };
}

/**
 * The axis's local record, or null when nothing was recorded, the key is
 * absent, the JSON is corrupt, or the storage denies reads. A corrupt local
 * value (`ms2: 'garbage'`) reads `not_recorded` for that item only.
 */
export function readLocalIdentity(
  storage: IdentityStorage | null | undefined,
  entityId: string,
): LocalIdentity | null {
  if (storage === null || storage === undefined) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(identityStorageKey(entityId));
  } catch {
    return null;
  }
  if (typeof raw !== 'string' || raw === '') return null;
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  const source = recordOf(parsed);
  const storedId = text(source.entityId);
  const recordedAt = text(source.recordedAt);
  if (storedId === null || recordedAt === null) return null;
  return {
    entityId: storedId,
    ms2: recordState(source.ms2),
    standard: recordState(source.standard),
    note: text(source.note),
    operator: text(source.operator),
    recordedAt,
  };
}

/** Persist one axis's local identity record. Writes only the documented key. */
export function writeLocalIdentity(
  storage: IdentityStorage | null | undefined,
  identity: LocalIdentity,
): void {
  if (storage === null || storage === undefined) return;
  try {
    storage.setItem(identityStorageKey(identity.entityId), JSON.stringify({
      entityId: identity.entityId,
      ms2: recordState(identity.ms2),
      standard: recordState(identity.standard),
      note: text(identity.note),
      operator: text(identity.operator),
      recordedAt: identity.recordedAt,
    }));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(IDENTITY_CHANGED_EVENT, { detail: { entityId: identity.entityId } }));
    }
  } catch {
    // A denied or full storage must not break a render path; the gate stays
    // blocked because no local record was persisted.
  }
}

export type IdentityStorageState = 'ok' | 'unavailable';

/**
 * Whether the identity record can be written at all. It re-writes the axis's
 * current value unchanged (idempotent, so repeating it is safe), which is the
 * only honest probe: a private-mode browser exposes `localStorage` and throws
 * on write.
 */
export function identityStorageState(
  storage: IdentityStorage | null | undefined,
  entityId: string,
): IdentityStorageState {
  if (storage === null || storage === undefined) return 'unavailable';
  try {
    const key = identityStorageKey(entityId);
    const raw = storage.getItem(key);
    if (raw === null) return 'ok';
    storage.setItem(key, raw);
    return 'ok';
  } catch {
    return 'unavailable';
  }
}

/**
 * One task chip for a package gene row. The words and shape are the evidence
 * strip's own (`stripTasks`), so the two surfaces cannot drift; `state` is the
 * recorded failure mode when there is one, otherwise the run's outcome.
 */
export interface PackageGeneTask {
  taskType: string;
  /** `unknown_entity`, `n_below_min`, `inconclusive`, `supported`, ... */
  state: string;
  text: string;
  shape: StripTask['shape'];
  hollow: boolean;
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function latestRunOf(investigation: Record<string, any> | null): Record<string, any> | null {
  if (investigation === null) return null;
  const latest = recordOf(investigation.latest_run);
  if (Object.keys(latest).length > 0) return latest;
  const runs = Array.isArray(investigation.runs) ? investigation.runs : [];
  const first = runs.find((run: unknown): run is Record<string, any> => (
    run !== null && typeof run === 'object' && !Array.isArray(run)
  ));
  return first ?? null;
}

/** The same revision rule as `facts.stripTasks`: current revision, primary first. */
function latestTaskRun(detail: HypothesisDetail, taskType: string): Record<string, any> | null {
  const list = (Array.isArray(detail.investigations) ? detail.investigations : [])
    .filter((entry): entry is Record<string, any> => (
      entry !== null && typeof entry === 'object' && !Array.isArray(entry)
    ));
  const current = finite(detail.current_revision?.revision) ?? finite(detail.hypothesis?.current_revision);
  const pool = current === null
    ? list
    : list.filter((entry) => finite(entry.revision) === current);
  const matches = pool.filter((entry) => entry.task_type === taskType);
  const chosen = matches.find((entry) => entry.primary === true) ?? matches[0];
  return latestRunOf(chosen ?? null);
}

function recordedState(detail: HypothesisDetail, task: StripTask): string {
  const run = latestTaskRun(detail, task.taskType);
  const failure = typeof run?.failure_mode === 'string' ? run.failure_mode.trim() : '';
  if (failure !== '') return failure;
  const outcome = typeof run?.outcome === 'string' ? run.outcome.trim() : '';
  return outcome !== '' ? outcome : task.state;
}

/**
 * The task chips of one gene row, from that gene's own detail payload. No
 * payload claims no task state (an empty list), never a fabricated one.
 */
export function packageGeneTasks(detail: HypothesisDetail | null): PackageGeneTask[] {
  if (detail === null) return [];
  return stripTasks(detail).map((task) => ({
    taskType: task.taskType,
    state: recordedState(detail, task),
    text: task.text,
    shape: task.shape,
    hollow: task.hollow,
  }));
}
