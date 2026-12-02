import {
  parseDelimitedPreview,
  parseDelimitedProfile,
  type CanvasMaterialPreview,
} from '../../canvas-material-import.ts';
import type { WorkbenchNode } from '../../model.ts';
import { readResearchFileReference } from '../../research-file.ts';
import { formatDshFileMention } from '../mention.ts';
import type {
  FrozenTableCitation,
  MaterialCandidate,
  MaterialFormattedReference,
  MaterialPlugin,
  MaterialPreviewProps,
  MaterialReferenceContext,
  MaterialSummaryResult,
  TableColumnSelection,
  TableSheetProfile,
} from '../types.ts';
import { renderRegisteredMaterialPreview } from '../view-registry.ts';
import { decodeTextBytes } from '../text-encoding.ts';
import { formatByteSize, resolveNodeWorkspacePath } from '../workspace-match.ts';
import { parseXlsxSummary } from '../xlsx-parser.ts';

const MAX_TABLE_SAMPLE_BYTES = 256 * 1024;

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
): TableColumnSelection[] {
  const sheet = sheetName ?? '';
  const clean = [...new Set(indices.filter(i => Number.isInteger(i) && i >= 0))].sort((a, b) => a - b);
  const rest = (columnSelections ?? []).filter(item => item.sheet !== sheet);
  return clean.length > 0 ? [...rest, { sheet, indices: clean }] : rest;
}

export function resolveSelectedIndices(
  profile: TableSheetProfile,
  columnSelections: TableColumnSelection[] | undefined,
  legacySelectedColumns: string[] | undefined,
): number[] {
  if (columnSelections && columnSelections.length > 0) {
    return selectedIndicesForSheet(columnSelections, profile.sheetName);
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

export function formatFrozenColumnLabels(citation: Pick<FrozenTableCitation, 'header' | 'fieldPositions'>): string[] {
  return citation.header.map((col, idx) => `${col}（第 ${citation.fieldPositions[idx]} 列）`);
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
    const computed = freezeTableCitation(nodeId, name, sheetProfile, sel.indices);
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

  async extractSummary(source): Promise<MaterialSummaryResult> {
    const file = source.file;
    if (!file) {
      return { kind: 'table', title: source.entry?.name ?? '表格' };
    }
    if (isLegacyXlsFile(file.name, file.type)) {
      return {
        kind: 'excel',
        title: file.name,
        ...(file.type ? { mimeType: file.type } : {}),
        size: file.size,
        legacyFormat: 'xls',
      };
    }
    if (isXlsxFile(file.name, file.type)) {
      try {
        const { sheets, profile } = await parseXlsxSummary(await file.arrayBuffer());
        return {
          kind: 'excel',
          title: file.name,
          ...(file.type ? { mimeType: file.type } : {}),
          size: file.size,
          profile,
          sheets,
        };
      } catch (caught) {
        const message = caught instanceof Error && caught.message ? caught.message : '未能解析这份表格，请检查文件格式或密码。';
        return {
          kind: 'excel',
          title: file.name,
          ...(file.type ? { mimeType: file.type } : {}),
          size: file.size,
          parseError: message,
        };
      }
    }
    const maxBytes = MAX_TABLE_SAMPLE_BYTES;
    const slice = file.size > maxBytes ? file.slice(0, maxBytes) : file;
    const bytes = new Uint8Array(await slice.arrayBuffer());
    const decoded = decodeTextBytes(bytes, { sourceTruncated: file.size > maxBytes });
    const profile = parseDelimitedProfile(decoded.text, file.name);
    const table = parseDelimitedPreview(decoded.text, file.name, 5);
    return {
      kind: 'table',
      title: file.name,
      ...(file.type ? { mimeType: file.type } : {}),
      size: file.size,
      ...(!decoded.isUtf8 ? { encoding: decoded.encoding } : {}),
      table,
      profile,
      sheets: [profile],
    };
  },

  renderPreview(props: MaterialPreviewProps) {
    return renderRegisteredMaterialPreview(props.node.data.materialPreview && (props.node.data.materialPreview as { kind?: unknown }).kind === 'excel' ? 'excel' : 'table', props);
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
        summary: `[Excel 工作簿 ${name}${sizePart}（旧版二进制 .xls，未在线解析）]`,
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
    }

    const activeSheetName = primaryFrozen?.sheetName ?? profile?.sheetName;
    const matchedProfile = !entry && activeSheetName !== undefined
      ? resolvePreviewSheetProfile(preview, activeSheetName)
      : undefined;
    const effectiveProfile = matchedProfile ?? profile;
    const sheetName = activeSheetName;
    const headers = effectiveProfile?.header ?? (!entry ? (preview?.table?.headers ?? []) : []);
    const totalRows = primaryFrozen?.rowCount ?? effectiveProfile?.rowCount ?? (!entry ? preview?.table?.totalRows : undefined);
    let citationLabels: string[] = [];
    let selectedNames: string[] = [];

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
    }

    const headerPreview = headers.filter(Boolean);
    const isExcel = isXlsxFile(name, mime) || preview?.kind === 'excel' || entry?.kind === 'excel';
    const titlePrefix = isExcel
      ? `Excel 工作簿 ${name}${sheetName ? ` · ${sheetName}` : ''}`
      : `表格 ${name}`;

    const parts = [
      titlePrefix,
      ...(typeof size === 'number' ? [formatByteSize(size)] : []),
      ...(headerPreview.length > 0 ? [`表头：${headerPreview.slice(0, 24).join('、')}`] : []),
      ...(typeof totalRows === 'number' ? [`共 ${totalRows} 行`] : []),
      `引用列名：${citationLabels.join('、') || '未选择'}`,
      `选列：${selectedNames.join('、') || '未指定'}`,
    ];

    const extraLines = extraFrozenTables.map(extra => {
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

    return {
      mention: formatDshFileMention(resolvedPath, false),
      summary: [`[${parts.join('；')}]`, ...extraLines].join('\n'),
      isDirectory: false,
      resolvedPath,
      status,
    };
  },
};

export const legacyTableMaterialPlugin = tableMaterialPlugin;
