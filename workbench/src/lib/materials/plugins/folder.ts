import type { CanvasMaterialPreview } from '../../canvas-material-import.ts';
import type { WorkbenchNode } from '../../model.ts';
import { formatDshFileMention } from '../mention.ts';
import { formatEncodingDisplayLabel } from '../text-encoding.ts';
import type {
  FrozenTableCitation,
  MaterialCandidate,
  MaterialEntry,
  MaterialFormattedReference,
  MaterialPlugin,
  MaterialPreviewProps,
  MaterialReferenceContext,
  MaterialSummaryResult,
  TableSheetProfile,
} from '../types.ts';
import { renderRegisteredMaterialPreview } from '../view-registry.ts';
import { formatByteSize, resolveNodeWorkspacePath } from '../workspace-match.ts';
import { detectDatabaseFormat, formatDatabaseReferenceSummary } from './database.ts';
import { formatModel3dReferenceSummary } from './model3d.ts';
import { formatPageRangesSummary } from '../page-ranges.ts';
import { formatPageRangesCompact } from '../pptx-parser.ts';
import {
  formatFrozenColumnLabels,
  formatStaleColumnsSummary,
  freezeTableCitation,
  resolveSelectedIndices,
} from './table.ts';

export function readFolderEntries(node: WorkbenchNode): MaterialEntry[] {
  if (Array.isArray(node.data.entries)) {
    return node.data.entries as MaterialEntry[];
  }
  const rf = node.data.researchFile as { kind?: string; entries?: unknown } | undefined;
  if (rf?.kind === 'local-folder' && Array.isArray(rf.entries)) {
    return rf.entries as MaterialEntry[];
  }
  const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
  if (preview?.kind === 'folder' && Array.isArray(preview.entries)) {
    return preview.entries.map((item, idx) => ({
      id: typeof item.id === 'string' && item.id ? item.id : `entry-${idx}`,
      name: typeof item.name === 'string' && item.name ? item.name : (item.path.split('/').pop() ?? item.path),
      path: item.path,
      kind: (typeof item.kind === 'string' ? item.kind : 'file') as MaterialEntry['kind'],
      size: typeof item.size === 'number' ? item.size : 0,
      ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
      ...(typeof item.handleId === 'string' ? { handleId: item.handleId } : {}),
    }));
  }
  return [];
}

export function folderTitle(node: WorkbenchNode): string {
  const preview = node.data.materialPreview as { title?: unknown } | undefined;
  if (typeof preview?.title === 'string' && preview.title) return preview.title;
  const rf = node.data.researchFile as { name?: unknown } | undefined;
  if (typeof rf?.name === 'string' && rf.name) return rf.name;
  return node.data.attachmentNames[0] || node.data.question.split('\n')[0] || '文件夹';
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

function formatFrozenTableMeta(baseChildMeta: string, frozen: FrozenTableCitation, encoding?: string): string {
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

function formatFolderTableSelectionsMeta(
  nodeId: string,
  entry: MaterialEntry,
  explicitFrozen?: FrozenTableCitation,
  excludeSheetName?: string,
): string[] {
  const baseChildMeta = `${entry.kind}，${formatByteSize(entry.size)}`;
  const encodingLabel = formatEncodingDisplayLabel(entry.encoding);
  if (explicitFrozen) {
    return [formatFrozenTableMeta(baseChildMeta, explicitFrozen, entry.encoding)];
  }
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
        out.push(formatFrozenTableMeta(baseChildMeta, computed, entry.encoding));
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

function collectSelectedFolderEntryLines(
  node: WorkbenchNode,
  entries: MaterialEntry[],
  excludeEntryId?: string,
): string[] {
  const lines: string[] = [];
  for (const entry of entries) {
    if (excludeEntryId && entry.id === excludeEntryId) continue;
    if ((entry.kind === 'table' || entry.kind === 'excel') && entry.legacyFormat !== 'xls') {
      const metas = formatFolderTableSelectionsMeta(node.id, entry);
      if (metas.length === 0) continue;
      const childPath = resolveNodeWorkspacePath(node, entry.path, entry);
      const childMention = formatDshFileMention(childPath.resolvedPath, false);
      for (const meta of metas) {
        lines.push(`已选子文件引用：${childMention}（${meta}）`);
      }
    } else if (entry.kind === 'database') {
      const hasDbSelection = Array.isArray(entry.dbSelections)
        && entry.dbSelections.some(sel => typeof sel?.table === 'string' && sel.table.trim() !== '');
      if (!hasDbSelection) continue;
      const childPath = resolveNodeWorkspacePath(node, entry.path, entry);
      const childMention = formatDshFileMention(childPath.resolvedPath, false);
      const dbMeta = formatDatabaseReferenceSummary(
        entry.name,
        entry.size,
        entry.database,
        entry.dbSelections,
        detectDatabaseFormat(entry.name, entry.mimeType),
      );
      lines.push(`已选子文件引用：${childMention}（${dbMeta}）`);
    } else if (entry.kind === 'pdf' && entry.structuralRange?.pageRanges?.length) {
      const rangeLabel = formatPageRangesSummary(entry.structuralRange.pageRanges);
      if (!rangeLabel) continue;
      const childPath = resolveNodeWorkspacePath(node, entry.path, entry);
      const childMention = formatDshFileMention(childPath.resolvedPath, false);
      const pdfParts = [
        `PDF，${formatByteSize(entry.size)}`,
        ...(typeof entry.pageCount === 'number' && entry.pageCount > 0 ? [`共 ${entry.pageCount} 页`] : []),
        `已选页范围：${rangeLabel}`,
      ];
      lines.push(`已选子文件引用：${childMention}（${pdfParts.join('，')}）`);
    } else if (entry.kind === 'pptx' && entry.legacyFormat !== 'ppt' && entry.structuralRange?.pageRanges?.length) {
      const rangeCompact = formatPageRangesCompact(entry.structuralRange.pageRanges);
      if (!rangeCompact) continue;
      const childPath = resolveNodeWorkspacePath(node, entry.path, entry);
      const childMention = formatDshFileMention(childPath.resolvedPath, false);
      const pptParts = [
        `PPT，${formatByteSize(entry.size)}`,
        ...(typeof entry.slideCount === 'number' && entry.slideCount > 0 ? [`共 ${entry.slideCount} 页幻灯片`] : []),
        `已选幻灯片：第 ${rangeCompact} 页`,
        ...(entry.companionCachePath ? [`伴生文本缓存：${formatDshFileMention(entry.companionCachePath, false)}`] : []),
      ];
      lines.push(`已选子文件引用：${childMention}（${pptParts.join('；')}）`);
    }
  }
  return lines;
}

export const folderMaterialPlugin: MaterialPlugin = {
  id: 'folder',
  kind: 'folder',
  priority: 100,
  label: '文件夹',

  match(candidate: MaterialCandidate): boolean {
    if (candidate.isDirectory === true || candidate.kindHint === 'folder') return true;
    const node = candidate.node;
    if (!node) return false;
    const preview = node.data.materialPreview as { kind?: unknown } | undefined;
    const rf = node.data.researchFile as { kind?: unknown } | undefined;
    return preview?.kind === 'folder' || rf?.kind === 'local-folder' || Array.isArray(node.data.entries);
  },

  extractSummary(source): MaterialSummaryResult {
    const entries: MaterialEntry[] = (source.files ?? []).map(item => ({
      id: crypto.randomUUID(),
      name: item.file.name,
      path: item.path,
      kind: 'file',
      size: item.file.size,
      ...(item.file.type ? { mimeType: item.file.type } : {}),
      handleId: item.handleId,
    }));
    const firstRoot = entries[0]?.path.split('/')[0] || '文件夹';
    return {
      kind: 'folder',
      title: firstRoot,
      entries,
    };
  },

  renderPreview(props: MaterialPreviewProps) {
    return renderRegisteredMaterialPreview('folder', props);
  },

  formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference {
    const title = folderTitle(node);
    const entries = readFolderEntries(node);
    const { resolvedPath, status } = resolveNodeWorkspacePath(node, title);
    const mention = formatDshFileMention(resolvedPath, true);
    const sampleLimit = 20;
    const samplePaths = entries.slice(0, sampleLimit).map(item => item.path).join('、');
    const overflow = entries.length > sampleLimit ? ` 等共 ${entries.length} 个文件` : '';
    const statusHint = status === 'unmatched' ? '（未匹配工作区路径，使用目录名）' : status === 'ambiguous' ? '（工作区存在同名目录，使用目录名）' : '';
    const baseSummary = entries.length === 0
      ? `[文件夹 ${title}，共 0 个文件（空文件夹）${statusHint}]`
      : `[文件夹 ${title}，共 ${entries.length} 个文件；清单：${samplePaths}${overflow}${statusHint}]`;
    const selectedEntryLines = collectSelectedFolderEntryLines(node, entries, context.activeEntry?.id);
    if (context.activeEntry) {
      const childPath = resolveNodeWorkspacePath(node, context.activeEntry.path, context.activeEntry);
      const childMention = formatDshFileMention(childPath.resolvedPath, false);
      const frozen = context.frozenTable && (!context.frozenTable.entryId || context.frozenTable.entryId === context.activeEntry.id)
        ? context.frozenTable
        : undefined;
      const baseChildMeta = `${context.activeEntry.kind}，${formatByteSize(context.activeEntry.size)}`;
      let childMeta = baseChildMeta;
      const activeExtraLines: string[] = [];
      if (context.activeEntry.kind === 'model3d') {
        childMeta = formatModel3dReferenceSummary(
          context.activeEntry.name,
          context.activeEntry.size,
          context.activeEntry.model3d,
        );
      } else if (context.activeEntry.kind === 'database') {
        childMeta = formatDatabaseReferenceSummary(
          context.activeEntry.name,
          context.activeEntry.size,
          context.activeEntry.database,
          context.activeEntry.dbSelections,
          detectDatabaseFormat(context.activeEntry.name, context.activeEntry.mimeType),
        );
      } else if (context.activeEntry.kind === 'pdf') {
        const rangeLabel = formatPageRangesSummary(context.activeEntry.structuralRange?.pageRanges);
        const pdfParts = [
          baseChildMeta,
          ...(typeof context.activeEntry.pageCount === 'number' && context.activeEntry.pageCount > 0 ? [`共 ${context.activeEntry.pageCount} 页`] : []),
          ...(rangeLabel ? [`已选页范围：${rangeLabel}`] : []),
        ];
        childMeta = pdfParts.join('，');
      } else if ((context.activeEntry.kind === 'table' || context.activeEntry.kind === 'excel') && context.activeEntry.legacyFormat === 'xls') {
        childMeta = `${baseChildMeta}（旧版二进制 .xls，未在线解析，无内置可读文本缓存）`;
      } else if ((context.activeEntry.kind === 'table' || context.activeEntry.kind === 'excel') && context.activeEntry.legacyFormat !== 'xls') {
        const encodingLabel = formatEncodingDisplayLabel(context.activeEntry.encoding);
        const staleSummary = formatStaleColumnsSummary(context.activeEntry.staleColumns);
        const fallbackMeta = [
          baseChildMeta,
          ...(encodingLabel ? [`编码：${encodingLabel}`] : []),
          ...(staleSummary ? [staleSummary] : []),
        ].join('；');
        if (frozen) {
          const baseMeta = formatFolderTableSelectionsMeta(node.id, context.activeEntry, frozen)[0] ?? fallbackMeta;
          childMeta = staleSummary && !baseMeta.includes(staleSummary) ? `${baseMeta}；${staleSummary}` : baseMeta;
          for (const extraMeta of formatFolderTableSelectionsMeta(node.id, context.activeEntry, undefined, frozen.sheetName ?? '')) {
            activeExtraLines.push(`已选子文件引用：${childMention}（${extraMeta}）`);
          }
        } else {
          const activeMetas = formatFolderTableSelectionsMeta(node.id, context.activeEntry);
          const baseMeta = activeMetas[0] ?? fallbackMeta;
          childMeta = staleSummary && !baseMeta.includes(staleSummary) ? `${baseMeta}；${staleSummary}` : baseMeta;
          for (const extraMeta of activeMetas.slice(1)) {
            activeExtraLines.push(`已选子文件引用：${childMention}（${extraMeta}）`);
          }
        }
      } else if (context.activeEntry.kind === 'docx' || context.activeEntry.kind === 'pptx') {
        const ae = context.activeEntry;
        if (ae.legacyFormat === 'doc' || ae.legacyFormat === 'ppt') {
          childMeta = `${baseChildMeta}；旧版二进制格式，无内置可读文本缓存`;
        } else {
          const rangeCompact = ae.kind === 'pptx' ? formatPageRangesCompact(ae.structuralRange?.pageRanges) : '';
          const outlineTitles = Array.isArray(ae.outline) && ae.outline.length > 0
            ? ae.outline.slice(0, 6).map(item => item.title).join(' / ')
            : '';
          const officeParts = [
            baseChildMeta,
            ...(typeof ae.slideCount === 'number' && ae.slideCount > 0 ? [`共 ${ae.slideCount} 页幻灯片`] : []),
            ...(rangeCompact ? [`已选幻灯片：第 ${rangeCompact} 页`] : []),
            ...(typeof ae.wordCount === 'number' && ae.wordCount > 0 ? [`约 ${ae.wordCount} 字`] : []),
            ...(outlineTitles ? [`${ae.kind === 'pptx' ? '幻灯片标题' : '大纲'}：${outlineTitles}`] : []),
            ...(ae.companionCachePath ? [`伴生文本缓存：${formatDshFileMention(ae.companionCachePath, false)}`] : []),
          ];
          childMeta = officeParts.join('；');
        }
      } else if (context.activeEntry.kind === 'html' || context.activeEntry.kind === 'markdown' || context.activeEntry.kind === 'text') {
        const ae = context.activeEntry;
        const encodingLabel = formatEncodingDisplayLabel(ae.encoding);
        const outlineTitles = Array.isArray(ae.outline) && ae.outline.length > 0
          ? ae.outline.filter(item => item.id !== 'html-title' && item.level !== 0).slice(0, 6).map(item => item.title).join(' / ')
          : '';
        const textParts = [
          baseChildMeta,
          ...(typeof ae.lineCount === 'number' && ae.lineCount > 0 ? [`约 ${ae.lineCount} 行`] : []),
          ...(encodingLabel ? [`编码：${encodingLabel}`] : []),
          ...(outlineTitles ? [`大纲：${outlineTitles}`] : []),
        ];
        childMeta = textParts.join('，');
      } else if (frozen) {
        childMeta = formatFolderTableSelectionsMeta(node.id, context.activeEntry, frozen)[0] ?? baseChildMeta;
      }
      return {
        mention,
        summary: [baseSummary, `当前展开子文件：${childMention}（${childMeta}）`, ...activeExtraLines, ...selectedEntryLines].join('\n'),
        isDirectory: true,
        resolvedPath,
        status,
      };
    }
    return {
      mention,
      summary: selectedEntryLines.length > 0 ? [baseSummary, ...selectedEntryLines].join('\n') : baseSummary,
      isDirectory: true,
      resolvedPath,
      status,
    };
  },
};
