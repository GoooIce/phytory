import { get, update } from 'idb-keyval';
import { createAdaptiveIdbStore } from './local-material-storage.ts';

/** Workbench-authored workspace guidance, separate from scientific evidence. */
export interface WorkspaceConvention { version: number; workspaceId: string; text: string }
const conventions = createAdaptiveIdbStore('genieyumi-workspace-conventions', 'workspace-conventions');

export async function readWorkspaceConvention(workspaceId: string): Promise<WorkspaceConvention | null> {
  if (!workspaceId) throw new Error('缺少工作区身份');
  if (typeof globalThis.indexedDB === 'undefined') return null;
  const value = await get<WorkspaceConvention>(workspaceId, conventions);
  if (value === undefined) return null;
  if (!value || value.workspaceId !== workspaceId || !Number.isSafeInteger(value.version) || value.version < 1 || typeof value.text !== 'string') {
    throw new Error('工作区约定无法读取');
  }
  return { ...value };
}

/** The saved revision is immutable when copied into a submitted turn. */
export async function saveWorkspaceConvention(workspaceId: string, text: string): Promise<WorkspaceConvention> {
  if (!workspaceId) throw new Error('缺少工作区身份');
  let saved: WorkspaceConvention | undefined;
  await update<WorkspaceConvention>(workspaceId, current => {
    if (current && (current.workspaceId !== workspaceId || !Number.isSafeInteger(current.version) || current.version < 1 || typeof current.text !== 'string')) {
      throw new Error('工作区约定无法读取');
    }
    saved = current?.text === text ? current : { workspaceId, version: (current?.version ?? 0) + 1, text };
    return saved;
  }, conventions);
  if (!saved) throw new Error('未保存工作区约定');
  return saved;
}

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const draftKey = (projectId: string, workspaceId: string) =>
  `genieyumi.convention-draft.v1:${JSON.stringify([projectId, workspaceId])}`;

export function readConventionDraft(storage: DraftStorage, projectId: string, workspaceId: string): string | null {
  return storage.getItem(draftKey(projectId, workspaceId));
}
export function writeConventionDraft(storage: DraftStorage, projectId: string, workspaceId: string, text: string): void {
  storage.setItem(draftKey(projectId, workspaceId), text);
}
export function clearConventionDraft(storage: DraftStorage, projectId: string, workspaceId: string): void {
  storage.removeItem(draftKey(projectId, workspaceId));
}
