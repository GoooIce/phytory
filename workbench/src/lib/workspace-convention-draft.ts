type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const key = (projectId: string, workspaceId: string) => `genieyumi.convention-draft.v1:${JSON.stringify([projectId, workspaceId])}`;

export function readConventionDraft(storage: DraftStorage, projectId: string, workspaceId: string): string | null {
  return storage.getItem(key(projectId, workspaceId));
}
export function writeConventionDraft(storage: DraftStorage, projectId: string, workspaceId: string, text: string): void {
  storage.setItem(key(projectId, workspaceId), text);
}
export function clearConventionDraft(storage: DraftStorage, projectId: string, workspaceId: string): void {
  storage.removeItem(key(projectId, workspaceId));
}
