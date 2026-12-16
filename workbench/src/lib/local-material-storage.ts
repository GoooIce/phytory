import { createStore, del, get, set, type UseStore } from 'idb-keyval';

export interface LocalFileHandle {
  name?: string;
  getFile(): Promise<File>;
}

export type MaterialStorageItem = File | LocalFileHandle;

export function createAdaptiveIdbStore(dbName: string, storeName: string): UseStore {
  let boundIdb: IDBFactory | undefined;
  let inner: UseStore | null = null;
  return (txMode, callback) => {
    const currentIdb = globalThis.indexedDB;
    if (inner === null || boundIdb !== currentIdb) {
      boundIdb = currentIdb;
      inner = createStore(dbName, storeName);
    }
    return inner(txMode, callback);
  };
}

export const defaultKeyvalStore: UseStore = createAdaptiveIdbStore('keyval-store', 'keyval');
export const handlesStore: UseStore = createAdaptiveIdbStore('genieyumi-research-materials', 'file-handles');
export const pendingExcerptsStore: UseStore = createAdaptiveIdbStore('genieyumi-research-pending-excerpts', 'pending-excerpts');

const ERROR_SUFFIX = ' 可以重新选择，或把文件拖到这里。';

export function mapMaterialStorageError(error: unknown): string {
  const name = typeof error === 'object' && error !== null && 'name' in error
    ? String((error as { name?: unknown }).name ?? '')
    : '';
  if (name === 'NotReadableError') {
    return `浏览器未能读取原文件，请确认文件已下载到本机。${ERROR_SUFFIX}`;
  }
  if (name === 'NotFoundError') {
    return `原文件已移动或尚未下载。${ERROR_SUFFIX}`;
  }
  if (name === 'QuotaExceededError') {
    return `浏览器本地存储空间不足。${ERROR_SUFFIX}`;
  }
  if (name === 'SecurityError') {
    return `浏览器没有获得读取或保存文件的权限。${ERROR_SUFFIX}`;
  }
  return `未能将所选文件保存到浏览器。${ERROR_SUFFIX}`;
}

export async function verifyAndCloneFile(file: File): Promise<File> {
  const buffer = await file.arrayBuffer();
  if (buffer.byteLength !== file.size) {
    throw new DOMException('Incomplete read', 'NotReadableError');
  }
  return new File([buffer], file.name, { type: file.type, lastModified: file.lastModified });
}

export async function storeMaterialBatch(
  items: Array<File | { file: File; handle?: LocalFileHandle }>,
  store: UseStore = handlesStore,
): Promise<string[]> {
  const writtenIds: string[] = [];
  try {
    for (const item of items) {
      const isDirectFile = item instanceof File || (typeof (item as { arrayBuffer?: unknown }).arrayBuffer === 'function' && !('file' in item));
      const file = isDirectFile ? (item as File) : (item as { file: File }).file;
      const handle = isDirectFile ? undefined : (item as { handle?: LocalFileHandle }).handle;
      const cloned = await verifyAndCloneFile(file);
      const handleId = crypto.randomUUID();
      await set(handleId, handle ?? cloned, store);
      writtenIds.push(handleId);
    }
    return writtenIds;
  } catch (error) {
    if (writtenIds.length > 0) {
      await Promise.allSettled(writtenIds.map(id => del(id, store)));
    }
    throw new Error(mapMaterialStorageError(error), { cause: error });
  }
}

export async function storeLocalMaterialFile(file: File, store: UseStore = handlesStore): Promise<string> {
  const [handleId] = await storeMaterialBatch([file], store);
  return handleId;
}

export async function deleteStoredMaterialHandles(handleIds: string[], store: UseStore = handlesStore): Promise<void> {
  if (handleIds.length === 0) return;
  await Promise.allSettled(handleIds.map(id => del(id, store)));
}

export async function readStoredMaterialFile(handleId: string, store: UseStore = handlesStore): Promise<File | null> {
  if (store === handlesStore && typeof globalThis.indexedDB === 'undefined') return null;
  const stored = await get<MaterialStorageItem>(handleId, store);
  if (!stored) return null;
  if (typeof (stored as LocalFileHandle).getFile === 'function') {
    return (stored as LocalFileHandle).getFile();
  }
  return stored as File;
}

export async function retrieveOriginalFile(
  handleId: string,
  filename: string,
  store: UseStore = handlesStore,
): Promise<void> {
  const file = await readStoredMaterialFile(handleId, store);
  if (!file) {
    throw new Error('未能取回原文件。');
  }
  const url = URL.createObjectURL(file);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename || file.name || 'material';
  anchor.style.display = 'none';
  document.body?.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
