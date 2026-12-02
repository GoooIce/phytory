import { mapMaterialStorageError } from './local-material-storage.ts';
import { isModel3dFile } from './materials/model3d-parser.ts';
import { isDatabaseFile } from './materials/plugins/database.ts';
import { isHtmlFile } from './materials/plugins/html.ts';
import type {
  DatabaseSummaryMeta,
  MaterialEntry,
  MaterialKind,
  MaterialOutlineItem,
  Model3dSummaryMeta,
  TableSheetProfile,
} from './materials/types.ts';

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

export interface TablePreview {
  headers: string[];
  rows: string[][];
  totalRows: number;
  truncated: boolean;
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
  const lower = name.toLowerCase();
  if (lower.endsWith('.pdf') || mime === 'application/pdf') return 'pdf';
  if (
    lower.endsWith('.docx')
    || lower.endsWith('.doc')
    || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    || mime === 'application/msword'
  ) {
    return 'docx';
  }
  if (
    lower.endsWith('.pptx')
    || lower.endsWith('.ppt')
    || mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    || mime === 'application/vnd.ms-powerpoint'
  ) {
    return 'pptx';
  }
  if (
    lower.endsWith('.xlsx')
    || lower.endsWith('.xls')
    || mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    || mime === 'application/vnd.ms-excel'
  ) {
    return 'excel';
  }
  if (lower.endsWith('.csv') || lower.endsWith('.tsv') || mime === 'text/csv' || mime === 'text/tab-separated-values') return 'table';
  if (isHtmlFile(name, mime)) return 'html';
  if (lower.endsWith('.md') || lower.endsWith('.markdown') || mime === 'text/markdown') return 'markdown';
  if (/\.(png|jpe?g|webp|gif|svg|bmp|tiff?)$/i.test(lower) || mime.startsWith('image/')) return 'image';
  if (/\.(mp3|wav|ogg|flac|m4a|aac|opus)$/i.test(lower) || mime.startsWith('audio/')) return 'audio';
  if (/\.(mp4|webm|mov|m4v|ogv)$/i.test(lower) || mime.startsWith('video/')) return 'video';
  if (isModel3dFile(name, mime)) return 'model3d';
  if (isDatabaseFile(name, mime)) return 'database';
  if (/\.(txt|xml|bib|tex|json|yaml|yml|log|py|ts|tsx|js|mjs|r|sh|sql)$/i.test(lower) || mime.startsWith('text/')) return 'text';
  return 'file';
}

function parseDelimitedRows(
  text: string,
  delimiter: ',' | '\t',
  options?: { truncated?: boolean },
): { rows: string[][]; warnings: number } {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let warnings = 0;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"' && cell === '') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(cell.trim());
      cell = '';
      if (row.some(item => item !== '')) {
        rows.push(row);
      }
      row = [];
    } else {
      cell += ch;
    }
  }

  // When reading a bounded prefix of a larger file, drop any trailing incomplete line/quote after the last complete row.
  const hasTrailingPartial = inQuotes || row.length > 0 || cell !== '';
  if (options?.truncated && hasTrailingPartial && rows.length >= 1) {
    return { rows, warnings };
  }

  if (inQuotes) warnings += 1;
  row.push(cell.trim());
  if (row.some(item => item !== '')) {
    rows.push(row);
  }
  return { rows, warnings };
}

function detectDelimiter(text: string, filename = ''): ',' | '\t' {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.tsv')) return '\t';
  if (lower.endsWith('.csv')) return ',';
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  return firstLine.includes('\t') ? '\t' : ',';
}

export interface DelimitedParseOptions {
  sourceTruncated?: boolean;
  totalBytes?: number;
  bytesDecoded?: number;
}

export function parseDelimitedProfile(
  text: string,
  filename = '',
  options?: DelimitedParseOptions,
): TableSheetProfile {
  const delimiter = detectDelimiter(text, filename);
  const { rows, warnings: parseWarnings } = parseDelimitedRows(text, delimiter, {
    truncated: options?.sourceTruncated,
  });
  if (rows.length === 0) {
    return {
      headerVersion: 1,
      header: [],
      columns: 0,
      rows: [],
      rowCount: 0,
      warnings: parseWarnings,
      ...(options?.sourceTruncated ? { sampled: true } : {}),
    };
  }
  const truncateCell = (value: string) => (value.length > 300 ? `${value.slice(0, 300)}…` : value);
  const rawHeader = rows[0];
  let columns = rawHeader.length;
  const header = rawHeader.map(cell => truncateCell(cell));
  let warnings = parseWarnings;
  const body = rows.slice(1);
  for (const r of body) {
    if (r.length !== rawHeader.length) warnings += 1;
    if (r.length > columns) columns = r.length;
  }
  while (header.length < columns) header.push('');
  const sampleWidth = Math.min(24, columns);
  const sampleRows = body.slice(0, 5).map(r =>
    Array.from({ length: sampleWidth }, (_v, idx) => truncateCell(r[idx] ?? '')),
  );
  const sampled = options?.sourceTruncated === true;
  const estimatedRowCount = sampled
    && typeof options?.totalBytes === 'number'
    && typeof options?.bytesDecoded === 'number'
    && options.bytesDecoded > 0
    && options.totalBytes > options.bytesDecoded
    && body.length > 0
    ? Math.max(body.length, Math.round((body.length * options.totalBytes) / options.bytesDecoded))
    : undefined;
  return {
    headerVersion: 1,
    header,
    columns,
    rows: sampleRows,
    rowCount: body.length,
    warnings,
    ...(sampled ? { sampled: true } : {}),
    ...(typeof estimatedRowCount === 'number' ? { estimatedRowCount } : {}),
  };
}

export function parseDelimitedPreview(
  text: string,
  filename = '',
  maxRows = 10,
  options?: Pick<DelimitedParseOptions, 'sourceTruncated'>,
): TablePreview {
  const delimiter = detectDelimiter(text, filename);
  const { rows: parsedRows } = parseDelimitedRows(text, delimiter, {
    truncated: options?.sourceTruncated,
  });
  if (parsedRows.length === 0) {
    return { headers: [], rows: [], totalRows: 0, truncated: Boolean(options?.sourceTruncated) };
  }
  const headers = parsedRows[0];
  const bodyRows = parsedRows.slice(1);
  return {
    headers,
    rows: bodyRows.slice(0, maxRows),
    totalRows: bodyRows.length,
    truncated: Boolean(options?.sourceTruncated || bodyRows.length > maxRows),
  };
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
