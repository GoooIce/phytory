import { mapMaterialStorageError } from './local-material-storage.ts';
import type { TablePreview } from './materials/delimited-parser.ts';
import { defaultMaterialRegistry } from './materials/registry.ts';
import type {
  DatabaseSummaryMeta,
  MaterialEntry,
  MaterialKind,
  MaterialOutlineItem,
  Model3dSummaryMeta,
  TableSheetProfile,
} from './materials/types.ts';

export {
  parseDelimitedPreview,
  parseDelimitedProfile,
  type DelimitedParseOptions,
  type TablePreview,
} from './materials/delimited-parser.ts';

export type ImportedMaterialKind = MaterialKind;

/** VCS / dependency / OS noise directories & files always skipped during external folder import. */
export const IGNORED_IMPORT_NAMES = new Set(['.git', 'node_modules', '.venv', '.DS_Store']);

/** Single-file or single-batch external import byte threshold triggering boundary confirmation (50 MB). */
export const IMPORT_MAX_BYTES_THRESHOLD = 50 * 1024 * 1024;

/** External folder / batch file-count threshold triggering boundary confirmation. */
export const IMPORT_MAX_FILE_COUNT_THRESHOLD = 100;

export function isIgnoredImportPath(rawPath: string): boolean {
  if (!rawPath) return false;
  const segments = rawPath.replaceAll('\\', '/').split('/').filter(Boolean);
  return segments.some(seg => IGNORED_IMPORT_NAMES.has(seg));
}

export interface CanvasMaterialPreview {
  kind: Exclude<ImportedMaterialKind, 'pdf'>;
  title: string;
  size?: number;
  mimeType?: string;
  table?: TablePreview;
  profile?: TableSheetProfile;
  sheets?: TableSheetProfile[];
  legacyFormat?: 'xls' | 'doc' | 'ppt';
  parseError?: string;
  model3d?: Model3dSummaryMeta;
  database?: DatabaseSummaryMeta;
  text?: string;
  imageDataUrl?: string;
  fileVersion?: string;
  encoding?: string;
  companionCachePath?: string;
  outline?: MaterialOutlineItem[];
  lineCount?: number;
  pageCount?: number;
  slideCount?: number;
  wordCount?: number;
  tableCount?: number;
  entries?: Array<Partial<MaterialEntry> & { path: string; size: number }>;
}

export function classifyImportedFile(name: string, mime = ''): Exclude<ImportedMaterialKind, 'folder'> {
  return defaultMaterialRegistry.classify({ name, mimeType: mime }) as Exclude<ImportedMaterialKind, 'folder'>;
}

export interface GroupedImportBatch<T extends { name: string; relativePath?: string }> {
  kind: 'folder' | 'single';
  title: string;
  items: T[];
}

export interface DropBatchFileItem {
  file: File;
  name: string;
  relativePath: string;
  kind: Exclude<MaterialKind, 'folder'>;
}

export interface DropMaterialBatch {
  kind: 'folder' | 'single';
  title: string;
  items: DropBatchFileItem[];
  /** Optional native File handle for the dropped directory itself (used by Electron webUtils.getPathForFile). */
  sourceFile?: File;
}

export interface DropFileSystemEntryLike {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (success: (entries: DropFileSystemEntryLike[]) => void, error?: (err: unknown) => void) => void;
  };
}

export interface CapturedDropData {
  items: Array<{ entry: DropFileSystemEntryLike | null; file: File | null }>;
  files: File[];
}

/** Capture DataTransfer items & entries synchronously inside onDrop before browser clears DataTransferItemList. */
export function captureDataTransferDrop(dataTransfer: DataTransfer | null | undefined): CapturedDropData {
  if (!dataTransfer) return { items: [], files: [] };
  const items = Array.from(dataTransfer.items ?? [])
    .filter(item => item.kind === 'file')
    .map(item => ({
      entry: (typeof (item as unknown as { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry === 'function'
        ? (item as unknown as { webkitGetAsEntry: () => DropFileSystemEntryLike | null }).webkitGetAsEntry()
        : null),
      file: typeof item.getAsFile === 'function' ? item.getAsFile() : null,
    }));
  const files = Array.from(dataTransfer.files ?? []);
  return { items, files };
}

async function readEntryFile(entry: DropFileSystemEntryLike): Promise<File> {
  if (typeof entry.file !== 'function') {
    throw new Error(mapMaterialStorageError(new DOMException('Unreadable entry', 'NotReadableError')));
  }
  return new Promise<File>((resolve, reject) => {
    entry.file!(resolve, err => {
      const cause = err ?? new DOMException('Unreadable entry', 'NotReadableError');
      reject(new Error(mapMaterialStorageError(cause), { cause }));
    });
  });
}

async function readDirectoryBatch(
  reader: NonNullable<DropFileSystemEntryLike['createReader']> extends () => infer R ? R : never,
): Promise<DropFileSystemEntryLike[]> {
  return new Promise<DropFileSystemEntryLike[]>((resolve, reject) => {
    reader.readEntries(resolve, err => {
      const cause = err ?? new DOMException('Directory read failed', 'NotReadableError');
      reject(new Error(mapMaterialStorageError(cause), { cause }));
    });
  });
}

async function traverseFileSystemEntry(
  entry: DropFileSystemEntryLike,
  currentPath: string,
  out: DropBatchFileItem[],
): Promise<void> {
  if (IGNORED_IMPORT_NAMES.has(entry.name)) {
    return;
  }
  if (entry.isFile) {
    const file = await readEntryFile(entry);
    if (IGNORED_IMPORT_NAMES.has(file.name)) return;
    out.push({
      file,
      name: file.name || entry.name,
      relativePath: currentPath,
      kind: classifyImportedFile(file.name || entry.name, file.type),
    });
    return;
  }
  if (entry.isDirectory && typeof entry.createReader === 'function') {
    const reader = entry.createReader();
    for (;;) {
      const batch = await readDirectoryBatch(reader);
      if (batch.length === 0) break;
      for (const child of batch) {
        if (IGNORED_IMPORT_NAMES.has(child.name)) continue;
        const childPath = `${currentPath}/${child.name}`;
        await traverseFileSystemEntry(child, childPath, out);
      }
    }
  }
}

export async function extractDropMaterialBatches(captured: CapturedDropData): Promise<DropMaterialBatch[]> {
  if (captured.items.length > 0) {
    const batches: DropMaterialBatch[] = [];
    for (const item of captured.items) {
      if (item.entry) {
        if (IGNORED_IMPORT_NAMES.has(item.entry.name)) continue;
        if (item.entry.isDirectory) {
          const out: DropBatchFileItem[] = [];
          await traverseFileSystemEntry(item.entry, item.entry.name, out);
          batches.push({
            kind: 'folder',
            title: item.entry.name || '文件夹',
            items: out,
            ...(item.file ? { sourceFile: item.file } : {}),
          });
          continue;
        }
        if (item.entry.isFile) {
          const out: DropBatchFileItem[] = [];
          await traverseFileSystemEntry(item.entry, item.entry.name, out);
          if (out.length > 0) {
            batches.push({
              kind: 'single',
              title: out[0].name,
              items: out,
              ...(item.file ? { sourceFile: item.file } : {}),
            });
          }
          continue;
        }
      }
      if (item.file) {
        const file = item.file;
        const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        if (isIgnoredImportPath(rel) || IGNORED_IMPORT_NAMES.has(file.name)) continue;
        batches.push({
          kind: 'single',
          title: file.name,
          items: [{
            file,
            name: file.name,
            relativePath: rel,
            kind: classifyImportedFile(file.name, file.type),
          }],
          sourceFile: file,
        });
      }
    }
    return batches;
  }
  const grouped = groupImportedEntries(captured.files.map(file => ({
    file,
    name: file.name,
    relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || undefined,
  })));
  return grouped.map(batch => ({
    kind: batch.kind,
    title: batch.title,
    items: batch.items.map(entry => ({
      file: entry.file,
      name: entry.name,
      relativePath: entry.relativePath || entry.name,
      kind: classifyImportedFile(entry.file.name, entry.file.type),
    })),
  }));
}

/** Group webkitRelativePath entries into folder bundles while keeping flat selections as individual items. */
export function groupImportedEntries<T extends { name: string; relativePath?: string }>(files: T[]): GroupedImportBatch<T>[] {
  const folders = new Map<string, GroupedImportBatch<T>>();
  const singles: GroupedImportBatch<T>[] = [];
  for (const file of files) {
    const rel = file.relativePath?.trim();
    if (isIgnoredImportPath(rel || file.name)) continue;
    if (rel && rel.includes('/')) {
      const root = rel.split('/')[0] || '文件夹';
      const existing = folders.get(root);
      if (existing) existing.items.push(file);
      else folders.set(root, { kind: 'folder', title: root, items: [file] });
    } else {
      singles.push({ kind: 'single', title: file.name, items: [file] });
    }
  }
  return [...folders.values(), ...singles];
}

export function readMaterialPreview(value: unknown): CanvasMaterialPreview | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<CanvasMaterialPreview>;
  if (typeof candidate.kind !== 'string' || typeof candidate.title !== 'string') return null;
  return candidate as CanvasMaterialPreview;
}
