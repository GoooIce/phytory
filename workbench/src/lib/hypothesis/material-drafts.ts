import type { RecordStorage } from './human-records.ts';

export type MaterialFamily = 'artifact' | 'identity';
export interface MaterialBinding { dataset_version: string; entity_id: string }
export interface MaterialDraftStorage extends RecordStorage { readonly length: number; key(index: number): string | null }
export interface SavedMaterialDraft<D> { key: string; binding: MaterialBinding; draft: D; legacy: boolean }
export interface MaterialDraftSelection<D> {
  status: 'ready' | 'choose' | 'unavailable';
  draft: D | null;
  candidates: SavedMaterialDraft<D>[];
}
const prefix = (family: MaterialFamily) => family === 'artifact' ? 'genieyumi.artifact.draft.' : 'genieyumi.hostedIdentity.draft.';
const draftKey = (family: MaterialFamily, binding: MaterialBinding) => `${prefix(family)}v2:${JSON.stringify([binding.dataset_version, binding.entity_id])}`;
const sameBinding = (a: MaterialBinding, b: MaterialBinding) => a.dataset_version === b.dataset_version && a.entity_id === b.entity_id;

/** Read-only discovery. A legacy key carries its original binding, never a current detail projection. */
export function listMaterialDrafts<D>(storage: MaterialDraftStorage | null, family: MaterialFamily,
  valid: (value: unknown) => value is D, binding?: MaterialBinding): SavedMaterialDraft<D>[] {
  if (!storage) throw new Error('STORAGE_UNAVAILABLE');
  const result: SavedMaterialDraft<D>[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key === null) throw new Error('STORAGE_ENUMERATION_UNAVAILABLE');
    if (!key.startsWith(prefix(family))) continue;
    const legacy = key.startsWith(`${prefix(family)}v1:`);
    if (!legacy && !key.startsWith(`${prefix(family)}v2:`)) continue;
    const scope: unknown = JSON.parse(key.slice(`${prefix(family)}v1:`.length));
    if (!Array.isArray(scope) || scope.length !== (legacy ? 4 : 2)) throw new Error('INVALID_DRAFT_BINDING');
    const [dataset, entity] = legacy ? scope.slice(2) : scope;
    // Old historical keys with null/unknown binding cannot establish material ownership.
    if (typeof dataset !== 'string' || !dataset.trim() || typeof entity !== 'string' || !entity.trim()) continue;
    const originalBinding = { dataset_version: dataset, entity_id: entity };
    if (binding && !sameBinding(originalBinding, binding)) continue;
    const raw = storage.getItem(key);
    if (raw === null) throw new Error('DRAFT_DISAPPEARED');
    const draft: unknown = JSON.parse(raw);
    if (!valid(draft)) throw new Error('INVALID_DRAFT');
    result.push({ key, binding: originalBinding, draft, legacy });
  }
  return result;
}

/** Revision is intentionally absent. Ambiguous old selections require an explicit choice. */
export function loadMaterialDraft<D>(storage: MaterialDraftStorage | null, family: MaterialFamily, binding: MaterialBinding,
  valid: (value: unknown) => value is D, fresh: () => D): MaterialDraftSelection<D> {
  try {
    const candidates = listMaterialDrafts(storage, family, valid, binding);
    const selected = candidates.find(item => item.key === draftKey(family, binding));
    return { status: !selected && candidates.length > 1 ? 'choose' : 'ready',
      draft: selected?.draft ?? (candidates.length === 1 ? candidates[0].draft : candidates.length === 0 ? fresh() : null), candidates };
  } catch { return { status: 'unavailable', draft: null, candidates: [] }; }
}

/** Explicit copy/save only. Never delete or rewrite legacy drafts or any pending request. */
export function saveMaterialDraft<D>(storage: MaterialDraftStorage | null, family: MaterialFamily, binding: MaterialBinding, draft: D): void {
  if (!storage) throw new Error('STORAGE_UNAVAILABLE');
  const key = draftKey(family, binding);
  storage.getItem(key); // A failed read must not be treated as an empty selection.
  const raw = JSON.stringify(draft);
  storage.setItem(key, raw);
  if (storage.getItem(key) !== raw) throw new Error('STORAGE_UNAVAILABLE');
}
