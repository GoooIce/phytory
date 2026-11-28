/** L1 attestations are human statements, never scientific threshold provenance. */
import type { HypothesisDetail } from './ledger.ts';

export interface ClaimArtifactRef { object_id: string; event_id: string; receipt: string }
export interface ClaimContext {
  entity_id: string; hypothesis_id: string; revision: number; task_address: string;
  task_type: string; condition: string | null;
  holdout: 'recorded' | 'absent' | 'not_recorded';
  threshold_provenance: 'pre_registered' | 'post_hoc' | 'not_recorded';
  independent_units: number | null; candidate_count: number | null; notes: string | null;
  artifact_refs: ClaimArtifactRef[];
}
export type ClaimTaskBinding = Pick<ClaimContext, 'entity_id' | 'hypothesis_id' | 'revision' | 'task_address' | 'task_type' | 'condition'> & { dataset_version: string };
const keys = ['entity_id', 'hypothesis_id', 'revision', 'task_address', 'task_type', 'condition', 'holdout', 'threshold_provenance', 'independent_units', 'candidate_count', 'notes', 'artifact_refs'];
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const exact = (v: unknown, fields: string[]) => object(v) && Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v, k));
const safeText = (v: unknown): v is string => typeof v === 'string' && !/(?:[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff])/u.test(v) && v === v.trim() && v.length > 0 && v.length <= 4096
  && !/[\u0000-\u001f\u007f-\u009f\ufeff]/u.test(v) && !/(?:^|\s)(?:\/[^\s]+|~\/|\.\.?\/|[a-zA-Z]:[\\/]|\\\\)|[a-z]+:\/\/|[^\s/\\]+[/\\][^\s/\\]+/u.test(v);
const uuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const count = (v: unknown) => v === null || (Number.isSafeInteger(v) && (v as number) >= 0);

export function validateClaimContext(value: unknown): value is ClaimContext {
  if (!exact(value, keys) || !object(value)) return false;
  if (!safeText(value.entity_id) || value.entity_id.length < 2 || !safeText(value.hypothesis_id) || !safeText(value.task_type)
    || !Number.isSafeInteger(value.revision) || (value.revision as number) < 1
    || typeof value.task_address !== 'string' || !/^(?:primary|secondary\[(?:0|[1-9][0-9]*)\])$/.test(value.task_address)
    || !(value.condition === null || safeText(value.condition))
    || !['recorded', 'absent', 'not_recorded'].includes(value.holdout as string)
    || !['pre_registered', 'post_hoc', 'not_recorded'].includes(value.threshold_provenance as string)
    || !count(value.independent_units) || !count(value.candidate_count)
    || !(value.notes === null || safeText(value.notes)) || !Array.isArray(value.artifact_refs) || value.artifact_refs.length > 8) return false;
  const seen = new Set<string>();
  return value.artifact_refs.every(ref => {
    if (!exact(ref, ['object_id', 'event_id', 'receipt']) || !object(ref) || !uuid(ref.object_id) || !uuid(ref.event_id)
      || typeof ref.receipt !== 'string' || !/^[a-f0-9]{64}$/.test(ref.receipt) || seen.has(ref.object_id as string)) return false;
    seen.add(ref.object_id as string); return true;
  });
}

/** Only tasks from the bound current revision and current dataset can be used. */
export function claimTaskBindings(detail: HypothesisDetail, selectedRevision: number | null): ClaimTaskBinding[] {
  const h = detail.hypothesis; const revision = detail.current_revision;
  const dataset = h.dataset_version; const entity = detail.identity;
  if (!safeText(dataset) || dataset !== detail.dataset_version || !safeText(h.hypothesis_id) || !safeText(entity?.entity_id) || entity?.entity_type !== 'metabolite'
    || !revision || !Number.isSafeInteger(selectedRevision) || (selectedRevision as number) < 1
    || selectedRevision !== h.current_revision || selectedRevision !== revision.revision) return [];
  const spec = revision.decision_spec;
  if (!object(spec) || !object(spec.primary) || (spec.secondary !== undefined && !Array.isArray(spec.secondary))) return [];
  const matches = detail.revisions?.filter(item => item.revision === selectedRevision) ?? [];
  const canonical = (value: unknown) => JSON.stringify(value, (_key, item) => object(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
  if (matches.length !== 1 || canonical(matches[0].decision_spec) !== canonical(spec)) return [];
  const tasks: Array<[string, unknown]> = [['primary', spec.primary], ...(Array.isArray(spec.secondary) ? spec.secondary.map((task, i) => [`secondary[${i}]`, task] as [string, unknown]) : [])];
  return tasks.flatMap(([address, task]) => {
    if (!object(task) || !safeText(task.task_type) || !(task.condition == null || safeText(task.condition))) return [];
    const endpoint = (task.src_type === 'metabolite' && task.src_id === entity.entity_id) || (task.dst_type === 'metabolite' && task.dst_id === entity.entity_id);
    if (!endpoint) return [];
    return [{ entity_id: entity.entity_id!, dataset_version: dataset, hypothesis_id: h.hypothesis_id, revision: revision.revision,
      task_address: address, task_type: task.task_type, condition: (task.condition ?? null) as string | null }];
  });
}
