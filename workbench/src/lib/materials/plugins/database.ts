import type { CanvasMaterialPreview } from '../../canvas-material-import.ts';
import type { WorkbenchNode } from '../../model.ts';
import { readResearchFileReference } from '../reference-decoders.ts';
import { resolveExtractSourceMetadata } from '../byte-source.ts';
import { formatDshFileMention } from '../mention.ts';
import type {
  DatabaseEngine,
  DatabaseFormat,
  DatabaseSummaryMeta,
  DatabaseTableSelection,
  MaterialCandidate,
  MaterialEntry,
  MaterialFormattedReference,
  MaterialPlugin,
  MaterialReferenceContext,
  MaterialSummaryResult,
} from '../types.ts';
import { formatByteSize, resolveNodeWorkspacePath } from '../workspace-match.ts';

export const DATABASE_ISOLATION_NOTICE = '本地只读预览（与冻结科学证据库隔离）';

const ENGINE_LABELS: Record<DatabaseEngine, string> = {
  sqlite: 'SQLite',
  duckdb: 'DuckDB',
  parquet: 'Parquet',
};

export function detectDatabaseFormat(name: string, mime = ''): DatabaseFormat | null {
  const lower = name.trim().toLowerCase();
  const normalizedMime = mime.trim().toLowerCase();
  if (lower.endsWith('.sqlite') || lower.endsWith('.sqlite3')) return 'sqlite';
  if (lower.endsWith('.db')) return 'db';
  if (lower.endsWith('.duckdb')) return 'duckdb';
  if (lower.endsWith('.parquet')) return 'parquet';
  if (normalizedMime === 'application/x-sqlite3' || normalizedMime === 'application/vnd.sqlite3') return 'sqlite';
  if (normalizedMime === 'application/x-duckdb') return 'duckdb';
  if (normalizedMime === 'application/vnd.apache.parquet' || normalizedMime === 'application/parquet') return 'parquet';
  return null;
}

export function isDatabaseFile(name: string, mime = ''): boolean {
  return detectDatabaseFormat(name, mime) !== null;
}

export function engineForDatabaseFormat(format: DatabaseFormat): DatabaseEngine {
  if (format === 'duckdb') return 'duckdb';
  if (format === 'parquet') return 'parquet';
  return 'sqlite';
}

export function formatDatabaseReferenceSummary(
  name: string,
  size: number | undefined,
  meta: DatabaseSummaryMeta | undefined,
  selections: DatabaseTableSelection[] | undefined,
  fallbackFormat = detectDatabaseFormat(name),
): string {
  const engine: DatabaseEngine = meta?.engine ?? (fallbackFormat ? engineForDatabaseFormat(fallbackFormat) : 'sqlite');
  const engineLabel = ENGINE_LABELS[engine];
  const sizePart = formatByteSize(size);
  const header = `本地数据库 ${name}（${engineLabel}，${sizePart}）`;

  const activeSelections = Array.isArray(selections)
    ? selections.filter(sel => typeof sel?.table === 'string' && sel.table.trim() !== '')
    : [];

  let body: string;
  if (activeSelections.length > 0) {
    const selectedParts = activeSelections.map(sel => {
      const tableMeta = meta?.tables?.find(item => item.name === sel.table);
      const rowText = typeof tableMeta?.rowCount === 'number' ? `${tableMeta.rowCount} 行` : null;
      let colText = '';
      if (Array.isArray(sel.columns) && sel.columns.length > 0) {
        const formattedCols = sel.columns.slice(0, 24).map(colName => {
          const colMeta = tableMeta?.columns.find(item => item.name === colName);
          return colMeta ? `${colName} (${colMeta.type})` : colName;
        });
        const extra = sel.columns.length > 24 ? ` 等 ${sel.columns.length} 列` : '';
        colText = `字段：${formattedCols.join('、')}${extra}`;
      } else if (tableMeta && tableMeta.columns.length > 0) {
        const formattedCols = tableMeta.columns.slice(0, 24).map(col => `${col.name} (${col.type})`);
        const extra = tableMeta.columns.length > 24 ? ` 等 ${tableMeta.columns.length} 列` : '';
        colText = `字段：${formattedCols.join('、')}${extra}`;
      }
      const details = [rowText, colText].filter(Boolean).join('；');
      return details ? `${sel.table}（${details}）` : sel.table;
    });
    body = `已选表与字段：${selectedParts.join('；')}`;
  } else if (meta && Array.isArray(meta.tables) && meta.tables.length > 0) {
    const tableParts = meta.tables.slice(0, 12).map(tbl => {
      const rowText = typeof tbl.rowCount === 'number' ? `${tbl.rowCount} 行` : '行数未统计';
      const colPreview = tbl.columns.slice(0, 8).map(col => `${col.name}:${col.type}`).join(', ');
      const colOverflow = tbl.columns.length > 8 ? '…' : '';
      const colText = tbl.columns.length > 0
        ? `${tbl.columns.length} 列：${colPreview}${colOverflow}`
        : '0 列';
      return `${tbl.name}（${rowText}，${colText}）`;
    });
    const moreText = meta.tables.length > 12 ? ` 等共 ${meta.tables.length} 张表` : '';
    body = `表结构概览（共 ${meta.tables.length} 张表${meta.truncated ? '，已截断' : ''}）：${tableParts.join('；')}${moreText}`;
  } else if (meta?.probeError) {
    body = `结构探测未完成（${meta.probeError}）；可由 dsh 本地工具只读查询`;
  } else {
    body = '未探测表结构；可由 dsh 本地工具只读查询';
  }

  return `[${header}；${body}；${DATABASE_ISOLATION_NOTICE}]`;
}

export const databaseMaterialPlugin: MaterialPlugin = {
  id: 'database',
  kind: 'database',
  priority: 68,
  label: '数据库',

  match(candidate: MaterialCandidate): boolean {
    if (candidate.kindHint === 'database') return true;
    const preview = candidate.node?.data.materialPreview as { kind?: unknown } | undefined;
    if (preview?.kind === 'database') return true;
    if (candidate.entry?.kind === 'database') return true;
    return isDatabaseFile(candidate.name, candidate.mimeType);
  },

  getSkeletonReadSpec() {
    return { supportsSkeleton: false, maxBytes: 0 };
  },

  extractSummary(source): MaterialSummaryResult {
    const meta = resolveExtractSourceMetadata(source, 'database.sqlite');
    const format = source.entry?.database?.format ?? detectDatabaseFormat(meta.name, meta.mimeType) ?? 'sqlite';
    const engine = source.entry?.database?.engine ?? engineForDatabaseFormat(format);
    const database: DatabaseSummaryMeta = source.entry?.database ?? {
      format,
      engine,
      tables: [],
    };
    return {
      kind: 'database',
      title: meta.name,
      ...(meta.mimeType ? { mimeType: meta.mimeType } : {}),
      ...(typeof meta.size === 'number' ? { size: meta.size } : {}),
      database,
    };
  },

  formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference {
    const rf = readResearchFileReference(node.data.researchFile);
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    const entry = context.activeEntry;
    const name = entry?.name ?? rf?.name ?? preview?.title ?? node.data.attachmentNames[0] ?? 'database.sqlite';
    const mime = entry?.mimeType ?? rf?.mimeType ?? preview?.mimeType;
    const size = entry?.size ?? rf?.size ?? preview?.size;
    const meta = entry ? entry.database : preview?.database;
    const selections = entry ? entry.dbSelections : node.data.dbSelections;
    const { resolvedPath, status } = resolveNodeWorkspacePath(node, name, entry);
    return {
      mention: formatDshFileMention(resolvedPath, false),
      summary: formatDatabaseReferenceSummary(name, size, meta, selections, detectDatabaseFormat(name, mime)),
      isDirectory: false,
      resolvedPath,
      status,
    };
  },

  formatSelectedEntryLines(node: WorkbenchNode, entry: MaterialEntry): string[] {
    const hasDbSelection = Array.isArray(entry.dbSelections)
      && entry.dbSelections.some(sel => typeof sel?.table === 'string' && sel.table.trim() !== '');
    if (!hasDbSelection) return [];
    const childPath = resolveNodeWorkspacePath(node, entry.path, entry);
    const childMention = formatDshFileMention(childPath.resolvedPath, false);
    const dbMeta = formatDatabaseReferenceSummary(
      entry.name,
      entry.size,
      entry.database,
      entry.dbSelections,
      detectDatabaseFormat(entry.name, entry.mimeType),
    );
    return [`已选子文件引用：${childMention}（${dbMeta}）`];
  },
};
