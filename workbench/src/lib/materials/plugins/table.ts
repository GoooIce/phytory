import type { CanvasMaterialPreview } from '../../canvas-material-import.ts';
import type { WorkbenchNode } from '../../model.ts';
import { readResearchFileReference } from '../reference-decoders.ts';
import { resolveExtractByteSource, resolveExtractSourceMetadata } from '../byte-source.ts';
import { parseDelimitedPreview, parseDelimitedProfile } from '../delimited-parser.ts';
import { formatDshFileMention } from '../mention.ts';
import type {
  FrozenTableCitation,
  MaterialCandidate,
  MaterialEntry,
  MaterialFormattedReference,
  MaterialPlugin,
  MaterialReferenceContext,
  MaterialStaleColumnNotice,
  MaterialSummaryResult,
  SourceReaderDegradationReport,
  TableColumnSelection,
  TableSheetProfile,
} from '../types.ts';
import { decodeTextBytes, formatEncodingDisplayLabel, isProbablyBinaryBytes } from '../text-encoding.ts';
import { formatByteSize, resolveNodeWorkspacePath } from '../workspace-match.ts';
import { parseXlsxSummary } from '../xlsx-parser.ts';

export const MAX_TABLE_SAMPLE_BYTES = 256 * 1024;
export const MAX_XLSX_SKELETON_BYTES = 16 * 1024 * 1024;

export function classifyTableError(message: string): SourceReaderDegradationReport['code'] {
  if (/加密|密码|encrypted|password/i.test(message)) return 'encrypted';
  if (/旧版|\.xls/i.test(message)) return 'legacy-binary';
  return 'corrupted';
}

export function isLegacyXlsFile(name: string, mime = ''): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith('.xlsx')) return false;
  return lower.endsWith('.xls') || mime === 'application/vnd.ms-excel';
}

export function isXlsxFile(name: string, mime = ''): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith('.xlsx')
    || mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
}

/** Guards table preview hydration so committed profiles/errors do not re-trigger parsing, while explicit retries run once. */
export function shouldLoadTablePreview({
  handleId,
  isLegacy,
  retryNonce,
  handledRetryNonce,
  hasProfile,
  hasParseError,
}: {
  handleId: string | undefined;
  isLegacy: boolean;
  retryNonce: number;
  handledRetryNonce: number;
  hasProfile: boolean;
  hasParseError: boolean;
}): boolean {
  if (!handleId || isLegacy) return false;
  if (retryNonce !== handledRetryNonce) return true;
  return !hasProfile && !hasParseError;
}

export function columnLabel(profile: Pick<TableSheetProfile, 'header'>, index: number): string {
  return profile.header[index] || `列 ${index + 1}`;
}

export function selectedIndicesForSheet(
  columnSelections: TableColumnSelection[] | undefined,
  sheetName: string | undefined,
): number[] {
  const sheet = sheetName ?? '';
  const match = columnSelections?.find(item => item.sheet === sheet);
  return match ? [...match.indices] : [];
}

export function upsertSheetColumnSelection(
  columnSelections: TableColumnSelection[] | undefined,
  sheetName: string | undefined,
  indices: number[],
  header?: readonly string[],
): TableColumnSelection[] {
  const sheet = sheetName ?? '';
  const clean = [...new Set(indices.filter(i => Number.isInteger(i) && i >= 0))].sort((a, b) => a - b);
  const rest = (columnSelections ?? []).filter(item => item.sheet !== sheet);
  if (clean.length === 0) return rest;
  const headers = Array.isArray(header) ? clean.map(i => header[i] ?? '') : undefined;
  return [...rest, { sheet, indices: clean, ...(headers ? { headers } : {}) }];
}

export function resolveSelectedIndices(
  profile: TableSheetProfile,
  columnSelections: TableColumnSelection[] | undefined,
  legacySelectedColumns: string[] | undefined,
): number[] {
  const maxCols = Math.max(profile.columns, profile.header.length);
  if (columnSelections && columnSelections.length > 0) {
    const sheet = profile.sheetName ?? '';
    const match = columnSelections.find(item => item.sheet === sheet);
    if (!match) return [];
    const out: number[] = [];
    for (let pos = 0; pos < match.indices.length; pos += 1) {
      const idx = match.indices[pos];
      if (!Number.isInteger(idx) || idx < 0 || idx >= maxCols) continue;
      if (Array.isArray(match.headers) && pos < match.headers.length) {
        if ((profile.header[idx] ?? '') !== match.headers[pos]) continue;
      }
      out.push(idx);
    }
    return [...new Set(out)].sort((a, b) => a - b);
  }
  if (legacySelectedColumns && legacySelectedColumns.length > 0) {
    const out: number[] = [];
    for (const colName of legacySelectedColumns) {
      const idx = profile.header.findIndex(h => h === colName);
      if (idx >= 0) out.push(idx);
    }
    return [...new Set(out)].sort((a, b) => a - b);
  }
  return [];
}

export interface TableHeaderDriftInput {
  previousSheets: readonly TableSheetProfile[];
  nextSheets: readonly TableSheetProfile[];
  columnSelections?: readonly TableColumnSelection[];
  legacySelectedColumns?: readonly string[];
  now?: string;
}

export interface TableHeaderDriftResult {
  drifted: boolean;
  staleColumns: MaterialStaleColumnNotice[];
  cleanedSelections: TableColumnSelection[];
  cleanedLegacyColumns?: string[];
}

function findMatchingSheetProfile(
  sheets: readonly TableSheetProfile[],
  sheetKey: string,
  otherSheets: readonly TableSheetProfile[],
): TableSheetProfile | undefined {
  const exact = sheets.find(item => (item.sheetName ?? '') === sheetKey);
  if (exact) return exact;
  if (sheetKey === '' && sheets.length === 1 && otherSheets.length <= 1) {
    return sheets[0];
  }
  return undefined;
}

/**
 * Detect renamed, removed, or reordered columns (and removed sheets) on live reload so
 * previously selected columns never silently bind to shifted positions.
 */
export function detectTableHeaderDrift(input: TableHeaderDriftInput): TableHeaderDriftResult {
  const now = input.now ?? new Date().toISOString();
  const staleColumns: MaterialStaleColumnNotice[] = [];
  const cleanedSelections: TableColumnSelection[] = [];

  if (Array.isArray(input.columnSelections) && input.columnSelections.length > 0) {
    for (const sel of input.columnSelections) {
      if (!Array.isArray(sel?.indices) || sel.indices.length === 0) continue;
      const prevProfile = findMatchingSheetProfile(input.previousSheets, sel.sheet, input.nextSheets);
      const nextProfile = findMatchingSheetProfile(input.nextSheets, sel.sheet, input.previousSheets);

      const validIndices: number[] = [];
      const validHeaders: string[] = [];
      const missingColumns: string[] = [];
      let trackHeaders = false;

      for (let pos = 0; pos < sel.indices.length; pos += 1) {
        const idx = sel.indices[pos];
        if (!Number.isInteger(idx) || idx < 0) continue;
        const expectedHeader = Array.isArray(sel.headers) && pos < sel.headers.length
          ? sel.headers[pos]
          : (prevProfile && idx < Math.max(prevProfile.columns, prevProfile.header.length)
              ? (prevProfile.header[idx] ?? '')
              : undefined);
        const label = expectedHeader && expectedHeader.trim() ? expectedHeader : `列 ${idx + 1}`;

        if (!nextProfile) {
          missingColumns.push(label);
          continue;
        }
        const nextMaxCols = Math.max(nextProfile.columns, nextProfile.header.length);
        if (idx >= nextMaxCols) {
          missingColumns.push(label);
          continue;
        }
        if (expectedHeader !== undefined) {
          trackHeaders = true;
          const actualHeader = nextProfile.header[idx] ?? '';
          if (actualHeader !== expectedHeader) {
            missingColumns.push(label);
            continue;
          }
          validHeaders.push(actualHeader);
        }
        validIndices.push(idx);
      }

      if (missingColumns.length > 0) {
        staleColumns.push({
          sheet: sel.sheet,
          missingColumns: [...new Set(missingColumns)],
          detectedAt: now,
        });
      }
      if (validIndices.length > 0) {
        cleanedSelections.push({
          sheet: sel.sheet,
          indices: validIndices,
          ...(trackHeaders && validHeaders.length === validIndices.length ? { headers: validHeaders } : {}),
        });
      }
    }

    return {
      drifted: staleColumns.length > 0,
      staleColumns,
      cleanedSelections,
    };
  }

  if (Array.isArray(input.legacySelectedColumns) && input.legacySelectedColumns.length > 0) {
    const nextPrimary = input.nextSheets[0];
    const missing: string[] = [];
    const validLegacy: string[] = [];
    for (const colName of input.legacySelectedColumns) {
      if (!nextPrimary || !nextPrimary.header.includes(colName)) {
        missing.push(colName);
      } else {
        validLegacy.push(colName);
      }
    }
    if (missing.length > 0) {
      staleColumns.push({
        sheet: nextPrimary?.sheetName ?? input.previousSheets[0]?.sheetName ?? '',
        missingColumns: [...new Set(missing)],
        detectedAt: now,
      });
    }
    return {
      drifted: staleColumns.length > 0,
      staleColumns,
      cleanedSelections,
      cleanedLegacyColumns: validLegacy,
    };
  }

  return {
    drifted: false,
    staleColumns: [],
    cleanedSelections,
  };
}

export function mergeStaleColumnNotices(
  existing: readonly MaterialStaleColumnNotice[] | undefined,
  incoming: readonly MaterialStaleColumnNotice[],
): MaterialStaleColumnNotice[] {
  if (incoming.length === 0) return existing ? [...existing] : [];
  const bySheet = new Map<string, MaterialStaleColumnNotice>();
  for (const item of existing ?? []) {
    bySheet.set(item.sheet, item);
  }
  for (const item of incoming) {
    const prev = bySheet.get(item.sheet);
    if (!prev) {
      bySheet.set(item.sheet, item);
    } else {
      bySheet.set(item.sheet, {
        sheet: item.sheet,
        missingColumns: [...new Set([...prev.missingColumns, ...item.missingColumns])],
        detectedAt: item.detectedAt,
      });
    }
  }
  return [...bySheet.values()];
}

export function clearSheetStaleColumnNotices(
  existing: readonly MaterialStaleColumnNotice[] | undefined,
  sheetName: string | undefined,
): MaterialStaleColumnNotice[] {
  if (!Array.isArray(existing) || existing.length === 0) return [];
  const key = sheetName ?? '';
  return existing.filter(item => item.sheet !== key);
}

export function formatStaleColumnsSummary(staleColumns: readonly MaterialStaleColumnNotice[] | undefined): string | undefined {
  if (!Array.isArray(staleColumns) || staleColumns.length === 0) return undefined;
  const segments = staleColumns
    .filter(item => Array.isArray(item.missingColumns) && item.missingColumns.length > 0)
    .map(item => `${item.sheet ? `工作表「${item.sheet}」` : ''}原选列「${item.missingColumns.join('、')}」已失效`);
  if (segments.length === 0) return undefined;
  return `表头漂移警示：${segments.join('；')}，请重选引用列`;
}

export function freezeTableCitation(
  nodeId: string,
  name: string,
  profile: TableSheetProfile,
  indices: number[],
  entryId?: string,
): FrozenTableCitation {
  const clean = [...new Set(indices.filter(i => Number.isInteger(i) && i >= 0 && i < Math.max(profile.columns, profile.header.length)))]
    .sort((a, b) => a - b);
  return {
    nodeId,
    ...(entryId ? { entryId } : {}),
    name,
    ...(profile.sheetName ? { sheetName: profile.sheetName } : {}),
    fieldPositions: clean.map(i => i + 1),
    header: clean.map(i => columnLabel(profile, i)),
    rowCount: profile.rowCount,
  };
}

export function formatFrozenColumnLabels(
  citation: Pick<FrozenTableCitation, 'header' | 'fieldPositions'>,
  locale: 'zh' | 'en' = 'zh',
): string[] {
  return citation.header.map((col, idx) => (
    locale === 'en'
      ? `${col} (col ${citation.fieldPositions[idx]})`
      : `${col}（第 ${citation.fieldPositions[idx]} 列）`
  ));
}

export function resolvePreviewSheetProfile(
  preview: CanvasMaterialPreview | undefined,
  sheetKey: string,
): TableSheetProfile | undefined {
  if (Array.isArray(preview?.sheets)) {
    const matched = preview.sheets.find(s => (s.sheetName ?? '') === sheetKey);
    if (matched) return matched;
  }
  if (preview?.profile && ((preview.profile.sheetName ?? '') === sheetKey || !Array.isArray(preview?.sheets) || preview.sheets.length === 0)) {
    return preview.profile;
  }
  return undefined;
}

function resolveEntrySheetProfile(entry: MaterialEntry, sheetKey: string): TableSheetProfile | undefined {
  if (Array.isArray(entry.sheets)) {
    const matched = entry.sheets.find(s => (s.sheetName ?? '') === sheetKey);
    if (matched) return matched;
  }
  if (entry.profile && ((entry.profile.sheetName ?? '') === sheetKey || !Array.isArray(entry.sheets) || entry.sheets.length === 0)) {
    return entry.profile;
  }
  return undefined;
}

function collectEntryFrozenTables(
  nodeId: string,
  entry: MaterialEntry,
): FrozenTableCitation[] {
  if (!Array.isArray(entry.columnSelections) || entry.columnSelections.length === 0) return [];
  const out: FrozenTableCitation[] = [];
  for (const sel of entry.columnSelections) {
    if (!Array.isArray(sel?.indices) || sel.indices.length === 0) continue;
    const sheetProfile = resolveEntrySheetProfile(entry, sel.sheet);
    if (!sheetProfile) continue;
    const validIndices = resolveSelectedIndices(sheetProfile, [sel], undefined);
    if (validIndices.length === 0) continue;
    const computed = freezeTableCitation(nodeId, entry.name, sheetProfile, validIndices, entry.id);
    if (computed.header.length > 0) {
      out.push(computed);
    }
  }
  return out;
}

function formatEntryFrozenMeta(baseChildMeta: string, frozen: FrozenTableCitation, encoding?: string): string {
  const citationLabels = formatFrozenColumnLabels(frozen);
  const encodingLabel = formatEncodingDisplayLabel(encoding);
  const tableParts = [
    ...(encodingLabel ? [`编码：${encodingLabel}`] : []),
    ...(frozen.sheetName ? [`工作表：${frozen.sheetName}`] : []),
    ...(typeof frozen.rowCount === 'number' ? [`共 ${frozen.rowCount} 行`] : []),
    `引用列名：${citationLabels.join('、') || '未选择'}`,
    `选列：${frozen.header.join('、') || '未指定'}`,
  ];
  return `${baseChildMeta}；${tableParts.join('；')}`;
}

function formatEntrySelectionMetas(
  nodeId: string,
  entry: MaterialEntry,
  excludeSheetName?: string,
): string[] {
  const baseChildMeta = `${entry.kind}，${formatByteSize(entry.size)}`;
  const encodingLabel = formatEncodingDisplayLabel(entry.encoding);
  const nonEmpty = (entry.columnSelections ?? []).filter(
    sel => Array.isArray(sel?.indices)
      && sel.indices.length > 0
      && (excludeSheetName === undefined || (sel.sheet ?? '') !== excludeSheetName),
  );
  if (nonEmpty.length === 0) return [];
  const out: string[] = [];
  for (const sel of nonEmpty) {
    const profile = resolveEntrySheetProfile(entry, sel.sheet);
    if (profile) {
      const validIndices = resolveSelectedIndices(profile, [sel], undefined);
      if (validIndices.length === 0) continue;
      const computed = freezeTableCitation(nodeId, entry.name, profile, validIndices, entry.id);
      if (computed.header.length > 0) {
        out.push(formatEntryFrozenMeta(baseChildMeta, computed, entry.encoding));
      }
    } else {
      const cleanIndices = [...new Set(sel.indices.filter(i => Number.isInteger(i) && i >= 0))].sort((a, b) => a - b);
      if (cleanIndices.length === 0) continue;
      const encPart = encodingLabel ? `编码：${encodingLabel}；` : '';
      const sheetPart = sel.sheet ? `工作表：${sel.sheet}；` : '';
      const posLabels = cleanIndices.map(i => `第 ${i + 1} 列`).join('、');
      out.push(`${baseChildMeta}；${encPart}${sheetPart}引用列：${posLabels}`);
    }
  }
  return out;
}

export function collectStandaloneFrozenTables(
  nodeId: string,
  name: string,
  preview: CanvasMaterialPreview | undefined,
  columnSelections: TableColumnSelection[] | undefined,
): FrozenTableCitation[] {
  if (!Array.isArray(columnSelections) || columnSelections.length === 0) return [];
  const out: FrozenTableCitation[] = [];
  for (const sel of columnSelections) {
    if (!Array.isArray(sel?.indices) || sel.indices.length === 0) continue;
    const sheetProfile = resolvePreviewSheetProfile(preview, sel.sheet);
    if (!sheetProfile) continue;
    const validIndices = resolveSelectedIndices(sheetProfile, [sel], undefined);
    if (validIndices.length === 0) continue;
    const computed = freezeTableCitation(nodeId, name, sheetProfile, validIndices);
    if (computed.header.length > 0) {
      out.push(computed);
    }
  }
  return out;
}

export const tableMaterialPlugin: MaterialPlugin = {
  id: 'table',
  kind: 'table',
  priority: 65,
  label: '表格',

  match(candidate: MaterialCandidate): boolean {
    if (candidate.kindHint === 'table' || candidate.kindHint === 'excel') return true;
    const preview = candidate.node?.data.materialPreview as { kind?: unknown } | undefined;
    if (preview?.kind === 'table' || preview?.kind === 'excel') return true;
    const lower = candidate.name.toLowerCase();
    return lower.endsWith('.csv')
      || lower.endsWith('.tsv')
      || lower.endsWith('.xlsx')
      || lower.endsWith('.xls')
      || candidate.mimeType === 'text/csv'
      || candidate.mimeType === 'text/tab-separated-values'
      || candidate.mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      || candidate.mimeType === 'application/vnd.ms-excel';
  },

  classifyKind(candidate: MaterialCandidate) {
    if (
      candidate.kindHint === 'excel'
      || candidate.entry?.kind === 'excel'
      || (candidate.node?.data.materialPreview as { kind?: unknown } | undefined)?.kind === 'excel'
      || isXlsxFile(candidate.name, candidate.mimeType)
      || isLegacyXlsFile(candidate.name, candidate.mimeType)
    ) {
      return 'excel';
    }
    return 'table';
  },

  detectLegacyFormat(candidate) {
    return isLegacyXlsFile(candidate.name, candidate.mimeType) ? 'xls' : undefined;
  },

  getSkeletonReadSpec(candidate) {
    if (isLegacyXlsFile(candidate.name, candidate.mimeType)) {
      return { supportsSkeleton: false, maxBytes: 0 };
    }
    if (
      isXlsxFile(candidate.name, candidate.mimeType)
      || candidate.kindHint === 'excel'
      || candidate.entry?.kind === 'excel'
    ) {
      return { supportsSkeleton: true, maxBytes: MAX_XLSX_SKELETON_BYTES, requiresCompleteBytes: true };
    }
    return { supportsSkeleton: true, maxBytes: MAX_TABLE_SAMPLE_BYTES };
  },

  isSkeletonComplete(node: WorkbenchNode): boolean {
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    if (preview?.parseError) return true;
    return Boolean(preview?.profile);
  },

  async extractSummary(source, context): Promise<MaterialSummaryResult> {
    const meta = resolveExtractSourceMetadata(source, '表格');
    const mime = meta.mimeType ?? '';
    if (isLegacyXlsFile(meta.name, mime)) {
      return {
        kind: 'excel',
        title: meta.name,
        ...(mime ? { mimeType: mime } : {}),
        ...(typeof meta.size === 'number' ? { size: meta.size } : {}),
        legacyFormat: 'xls',
      };
    }
    if (isXlsxFile(meta.name, mime)) {
      const maxBytes = context?.maxPreviewBytes ?? MAX_XLSX_SKELETON_BYTES;
      const byteSource = await resolveExtractByteSource(source, maxBytes);
      if (!byteSource) {
        return { kind: 'excel', title: meta.name, ...(mime ? { mimeType: mime } : {}) };
      }
      if (byteSource.truncated) {
        return {
          kind: 'excel',
          title: byteSource.name,
          ...(byteSource.mimeType ? { mimeType: byteSource.mimeType } : {}),
          size: byteSource.size,
        };
      }
      try {
        const copy = new Uint8Array(byteSource.bytes.byteLength);
        copy.set(byteSource.bytes);
        const { sheets, profile } = await parseXlsxSummary(copy.buffer);
        return {
          kind: 'excel',
          title: byteSource.name,
          ...(byteSource.mimeType ? { mimeType: byteSource.mimeType } : {}),
          size: byteSource.size,
          profile: { ...profile, rows: profile.rows.slice(0, 5) },
          sheets: sheets.map(s => ({ ...s, rows: s.rows.slice(0, 5) })),
          clearedParseError: true,
        };
      } catch (caught) {
        const message = caught instanceof Error && caught.message ? caught.message : '未能解析这份表格，请检查文件格式或密码。';
        return {
          kind: 'excel',
          title: byteSource.name,
          ...(byteSource.mimeType ? { mimeType: byteSource.mimeType } : {}),
          size: byteSource.size,
          parseError: message,
        };
      }
    }
    const maxBytes = typeof context?.maxPreviewBytes === 'number' && Number.isFinite(context.maxPreviewBytes) && context.maxPreviewBytes > 0
      ? Math.floor(context.maxPreviewBytes)
      : MAX_TABLE_SAMPLE_BYTES;
    const byteSource = await resolveExtractByteSource(source, maxBytes);
    if (!byteSource) {
      return { kind: 'table', title: source.entry?.name ?? '表格' };
    }
    const decoded = decodeTextBytes(byteSource.bytes, { sourceTruncated: byteSource.truncated });
    if (isProbablyBinaryBytes(byteSource.bytes, decoded)) {
      return {
        kind: 'table',
        title: byteSource.name,
        ...(byteSource.mimeType ? { mimeType: byteSource.mimeType } : {}),
        size: byteSource.size,
        parseError: '文件内容包含二进制字节，无法作为分隔符表格安全解析，请使用系统默认应用打开。',
      };
    }
    const parseOptions = {
      sourceTruncated: decoded.truncated,
      totalBytes: byteSource.size,
      bytesDecoded: decoded.bytesDecoded,
    };
    const rawProfile = parseDelimitedProfile(decoded.text, byteSource.name, parseOptions);
    const profile = { ...rawProfile, rows: rawProfile.rows.slice(0, 5) };
    const rawTable = parseDelimitedPreview(decoded.text, byteSource.name, 5, { sourceTruncated: decoded.truncated });
    const table = { ...rawTable, rows: rawTable.rows.slice(0, 5) };
    return {
      kind: 'table',
      title: byteSource.name,
      ...(byteSource.mimeType ? { mimeType: byteSource.mimeType } : {}),
      size: byteSource.size,
      ...(!decoded.isUtf8 ? { encoding: decoded.encoding } : {}),
      encodingResolved: true,
      table,
      profile,
      sheets: [profile],
      clearedParseError: true,
    };
  },

  formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference {
    const rf = readResearchFileReference(node.data.researchFile);
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    const entry = context.activeEntry;
    const name = entry?.name ?? rf?.name ?? preview?.title ?? node.data.attachmentNames[0] ?? 'table.csv';
    const mime = entry?.mimeType ?? rf?.mimeType ?? preview?.mimeType ?? '';
    const size = entry?.size ?? rf?.size ?? preview?.size;
    const { resolvedPath, status } = resolveNodeWorkspacePath(node, name, entry);
    const legacy = entry?.legacyFormat === 'xls' || (!entry && (preview?.legacyFormat === 'xls' || isLegacyXlsFile(name, mime)));

    if (legacy) {
      const sizePart = typeof size === 'number' ? `，${formatByteSize(size)}` : '';
      return {
        mention: formatDshFileMention(resolvedPath, false),
        summary: `[Excel 工作簿 ${name}${sizePart}（旧版二进制 .xls，未在线解析，无内置可读文本缓存）]`,
        isDirectory: false,
        resolvedPath,
        status,
      };
    }

    const frozen = context.frozenTable;
    const profile = entry?.profile ?? (!entry ? preview?.profile : undefined);
    const columnSelections = entry?.columnSelections ?? (!entry ? node.data.columnSelections : undefined);
    const hasPerSheetSelections = columnSelections !== undefined;
    const legacyCols = context.frozenColumns ?? (!entry && !hasPerSheetSelections ? (rf?.selectedColumns ?? []) : []);

    let primaryFrozen = frozen;
    let extraFrozenTables: FrozenTableCitation[] = [];

    if (!entry) {
      const providedList = context.frozenTables && context.frozenTables.length > 0 ? context.frozenTables : undefined;
      if (providedList) {
        primaryFrozen = frozen ?? providedList[0];
        extraFrozenTables = providedList.filter(
          ft => (ft.sheetName ?? '') !== (primaryFrozen?.sheetName ?? ''),
        );
      } else if (!frozen) {
        const activeComputed = profile
          ? freezeTableCitation(node.id, name, profile, resolveSelectedIndices(profile, columnSelections, legacyCols))
          : undefined;
        const allSelected = collectStandaloneFrozenTables(node.id, name, preview, columnSelections);
        if (activeComputed && (activeComputed.header.length > 0 || allSelected.length === 0)) {
          primaryFrozen = activeComputed;
          extraFrozenTables = allSelected.filter(
            ft => (ft.sheetName ?? '') !== (activeComputed.sheetName ?? ''),
          );
        } else if (allSelected.length > 0) {
          primaryFrozen = allSelected[0];
          extraFrozenTables = allSelected.slice(1);
        }
      }
    } else if (frozen) {
      const allSelected = collectEntryFrozenTables(node.id, entry);
      extraFrozenTables = allSelected.filter(
        ft => (ft.sheetName ?? '') !== (frozen.sheetName ?? ''),
      );
    } else {
      const activeComputed = profile
        ? freezeTableCitation(node.id, name, profile, resolveSelectedIndices(profile, columnSelections, legacyCols), entry.id)
        : undefined;
      const allSelected = collectEntryFrozenTables(node.id, entry);
      if (activeComputed && (activeComputed.header.length > 0 || allSelected.length === 0)) {
        primaryFrozen = activeComputed;
        extraFrozenTables = allSelected.filter(
          ft => (ft.sheetName ?? '') !== (activeComputed.sheetName ?? ''),
        );
      } else if (allSelected.length > 0) {
        primaryFrozen = allSelected[0];
        extraFrozenTables = allSelected.slice(1);
      }
    }

    const activeSheetName = primaryFrozen?.sheetName ?? profile?.sheetName;
    const matchedProfile = activeSheetName !== undefined
      ? (entry ? resolveEntrySheetProfile(entry, activeSheetName) : resolvePreviewSheetProfile(preview, activeSheetName))
      : undefined;
    const effectiveProfile = matchedProfile ?? profile;
    const firstNonEmptyProfilelessSelection = (
      !primaryFrozen
      && !effectiveProfile
      && legacyCols.length === 0
      && entry
      && Array.isArray(entry.columnSelections)
    )
      ? entry.columnSelections.find(sel => Array.isArray(sel?.indices) && sel.indices.some(i => Number.isInteger(i) && i >= 0))
      : undefined;
    const profilelessSheet = firstNonEmptyProfilelessSelection?.sheet;
    const sheetName = activeSheetName ?? (profilelessSheet || undefined);
    const headers = effectiveProfile?.header ?? (!entry ? (preview?.table?.headers ?? []) : []);
    const totalRows = primaryFrozen?.rowCount ?? effectiveProfile?.rowCount ?? (!entry ? preview?.table?.totalRows : undefined);
    let citationLabels: string[] = [];
    let selectedNames: string[] = [];
    let profilelessPosLabels: string[] = [];

    if (primaryFrozen) {
      citationLabels = formatFrozenColumnLabels(primaryFrozen);
      selectedNames = [...primaryFrozen.header];
      if (context.frozenColumns) {
        for (const col of context.frozenColumns) {
          if (!selectedNames.includes(col)) selectedNames.push(col);
        }
      }
    } else if (effectiveProfile) {
      const indices = resolveSelectedIndices(effectiveProfile, columnSelections, legacyCols);
      const computed = freezeTableCitation(node.id, name, effectiveProfile, indices, entry?.id);
      citationLabels = formatFrozenColumnLabels(computed);
      selectedNames = [...computed.header];
    } else if (legacyCols.length > 0) {
      selectedNames = [...legacyCols];
      citationLabels = legacyCols.map(col => {
        const idx = headers.indexOf(col);
        return idx >= 0 ? `${col}（第 ${idx + 1} 列）` : col;
      });
    } else if (firstNonEmptyProfilelessSelection) {
      const cleanIndices = [...new Set(firstNonEmptyProfilelessSelection.indices.filter(i => Number.isInteger(i) && i >= 0))].sort((a, b) => a - b);
      profilelessPosLabels = cleanIndices.map(i => `第 ${i + 1} 列`);
    }

    const headerPreview = headers.filter(Boolean);
    const isExcel = isXlsxFile(name, mime) || preview?.kind === 'excel' || entry?.kind === 'excel';
    const titlePrefix = isExcel
      ? `Excel 工作簿 ${name}${sheetName ? ` · ${sheetName}` : ''}`
      : `表格 ${name}`;

    const rowCountLabel = typeof totalRows === 'number'
      ? (effectiveProfile?.sampled
          ? `已抽样 ${totalRows} 行${effectiveProfile.estimatedRowCount ? `（估算约 ${effectiveProfile.estimatedRowCount} 行）` : ''}`
          : `共 ${totalRows} 行`)
      : undefined;

    const encoding = entry?.encoding ?? (!entry ? (node.data.encoding ?? preview?.encoding) : undefined);
    const encodingLabel = formatEncodingDisplayLabel(encoding);
    const staleColumns = entry?.staleColumns ?? (!entry ? node.data.staleColumns : undefined);
    const staleSummary = formatStaleColumnsSummary(staleColumns);

    const parts = [
      titlePrefix,
      ...(typeof size === 'number' ? [formatByteSize(size)] : []),
      ...(encodingLabel ? [`编码：${encodingLabel}`] : []),
      ...(entry && sheetName ? [`工作表：${sheetName}`] : []),
      ...(headerPreview.length > 0 ? [`表头：${headerPreview.slice(0, 24).join('、')}`] : []),
      ...(rowCountLabel ? [rowCountLabel] : []),
      ...(profilelessPosLabels.length > 0
        ? [`引用列：${profilelessPosLabels.join('、')}`]
        : [
            `引用列名：${citationLabels.join('、') || '未选择'}`,
            `选列：${selectedNames.join('、') || '未指定'}`,
          ]),
      ...(staleSummary ? [staleSummary] : []),
    ];

    const extraLines = extraFrozenTables.map(extra => {
      if (entry) {
        return `[${formatEntryFrozenMeta(`${entry.kind}，${formatByteSize(entry.size)}`, extra, entry.encoding)}]`;
      }
      const extraLabels = formatFrozenColumnLabels(extra);
      const extraProfile = resolvePreviewSheetProfile(preview, extra.sheetName ?? '');
      const extraHeaderPreview = (extraProfile?.header ?? []).filter(Boolean);
      const extraParts = [
        isExcel ? `Excel 工作簿 ${name}${extra.sheetName ? ` · ${extra.sheetName}` : ''}` : `表格 ${name}`,
        ...(extraHeaderPreview.length > 0 ? [`表头：${extraHeaderPreview.slice(0, 24).join('、')}`] : []),
        ...(typeof extra.rowCount === 'number' ? [`共 ${extra.rowCount} 行`] : []),
        `引用列名：${extraLabels.join('、') || '未选择'}`,
        `选列：${extra.header.join('、') || '未指定'}`,
      ];
      return `[${extraParts.join('；')}]`;
    });

    if (entry && !effectiveProfile && Array.isArray(entry.columnSelections)) {
      const extraNoProfMetas = formatEntrySelectionMetas(node.id, entry, profilelessSheet ?? sheetName ?? '');
      for (const meta of extraNoProfMetas) {
        extraLines.push(`[${meta}]`);
      }
    }

    return {
      mention: formatDshFileMention(resolvedPath, false),
      summary: [`[${parts.join('；')}]`, ...extraLines].join('\n'),
      isDirectory: false,
      resolvedPath,
      status,
    };
  },

  formatSelectedEntryLines(node: WorkbenchNode, entry: MaterialEntry): string[] {
    if (entry.legacyFormat === 'xls' || isLegacyXlsFile(entry.name, entry.mimeType ?? '')) {
      return [];
    }
    const metas = formatEntrySelectionMetas(node.id, entry);
    if (metas.length === 0) return [];
    const childPath = resolveNodeWorkspacePath(node, entry.path, entry);
    const childMention = formatDshFileMention(childPath.resolvedPath, false);
    return metas.map(meta => `已选子文件引用：${childMention}（${meta}）`);
  },
};
