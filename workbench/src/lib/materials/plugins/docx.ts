import type { CanvasMaterialPreview } from '../../canvas-material-import.ts';
import type { WorkbenchNode } from '../../model.ts';
import { readResearchFileReference } from '../../research-file.ts';
import { parseDocx, renderDocxToMarkdown } from '../docx-parser.ts';
import { formatDshFileMention } from '../mention.ts';
import { syncCompanionMarkdownCache } from '../ooxml-cache.ts';
import { classifyOoxmlError } from '../ooxml-zip.ts';
import type {
  MaterialCandidate,
  MaterialFormattedReference,
  MaterialPlugin,
  MaterialPreviewProps,
  MaterialReferenceContext,
  MaterialSummaryResult,
} from '../types.ts';
import { renderRegisteredMaterialPreview } from '../view-registry.ts';
import { formatByteSize, resolveNodeWorkspacePath } from '../workspace-match.ts';
import { sha256Hex } from '../workspace-reference.ts';

export function isLegacyDocFile(name: string, mime = ''): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith('.docx')) return false;
  return lower.endsWith('.doc') || mime === 'application/msword';
}

export function isDocxFile(name: string, mime = ''): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith('.docx')
    || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
}

export const docxMaterialPlugin: MaterialPlugin = {
  id: 'docx',
  kind: 'docx',
  priority: 64,
  label: 'Word',

  match(candidate: MaterialCandidate): boolean {
    if (candidate.kindHint === 'docx') return true;
    const preview = candidate.node?.data.materialPreview as { kind?: unknown } | undefined;
    if (preview?.kind === 'docx') return true;
    if (candidate.entry?.kind === 'docx') return true;
    return isDocxFile(candidate.name, candidate.mimeType) || isLegacyDocFile(candidate.name, candidate.mimeType);
  },

  async extractSummary(source, context): Promise<MaterialSummaryResult> {
    const file = source.file;
    if (!file) {
      const name = source.entry?.name ?? 'Word 文档';
      return {
        kind: 'docx',
        title: name,
        ...(isLegacyDocFile(name, source.entry?.mimeType) ? { legacyFormat: 'doc' as const } : {}),
      };
    }

    if (isLegacyDocFile(file.name, file.type)) {
      return {
        kind: 'docx',
        title: file.name,
        ...(file.type ? { mimeType: file.type } : {}),
        size: file.size,
        legacyFormat: 'doc',
      };
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const fileVersion = context?.fileVersion ?? sha256Hex(bytes);

    try {
      const parsed = await parseDocx(bytes);
      const cacheSync = context?.workspaceId
        ? await syncCompanionMarkdownCache({
            workspaceId: context.workspaceId,
            sourceSha256: fileVersion,
            sourcePath: context.sourcePath,
            format: 'docx',
            markdown: renderDocxToMarkdown(parsed, file.name),
            ...(context.host ? { host: context.host } : {}),
          })
        : null;
      return {
        kind: 'docx',
        title: file.name,
        ...(file.type ? { mimeType: file.type } : {}),
        size: file.size,
        fileVersion,
        ...(cacheSync?.synced && cacheSync.relativePath ? { companionCachePath: cacheSync.relativePath } : {}),
        ...(parsed.outline.length > 0 ? { outline: parsed.outline } : {}),
        wordCount: parsed.wordCount,
        tableCount: parsed.tableCount,
        ...(parsed.warnings.length > 0 ? { warnings: parsed.warnings } : {}),
      };
    } catch (caught) {
      const { message } = classifyOoxmlError(caught);
      return {
        kind: 'docx',
        title: file.name,
        ...(file.type ? { mimeType: file.type } : {}),
        size: file.size,
        fileVersion,
        parseError: message,
      };
    }
  },

  renderPreview(props: MaterialPreviewProps) {
    return renderRegisteredMaterialPreview('docx', props);
  },

  formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference {
    const rf = readResearchFileReference(node.data.researchFile);
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    const entry = context.activeEntry;
    const name = entry?.name ?? rf?.name ?? preview?.title ?? node.data.attachmentNames[0] ?? 'document.docx';
    const mime = entry?.mimeType ?? rf?.mimeType ?? preview?.mimeType ?? '';
    const size = entry?.size ?? rf?.size ?? preview?.size;
    const { resolvedPath, status } = resolveNodeWorkspacePath(node, name, entry);
    const legacy = entry?.legacyFormat === 'doc'
      || (!entry && (preview?.legacyFormat === 'doc' || isLegacyDocFile(name, mime)));

    if (legacy) {
      const sizePart = typeof size === 'number' ? `，${formatByteSize(size)}` : '';
      return {
        mention: formatDshFileMention(resolvedPath, false),
        summary: `[Word 文档 ${name}${sizePart}（旧版二进制格式，无内置可读文本缓存）]`,
        isDirectory: false,
        resolvedPath,
        status,
      };
    }

    const outline = entry?.outline ?? (!entry ? (node.data.outline ?? preview?.outline) : undefined);
    const wordCount = entry?.wordCount ?? (!entry ? preview?.wordCount : undefined);
    const tableCount = entry?.tableCount ?? (!entry ? preview?.tableCount : undefined);
    const companionCachePath = entry?.companionCachePath
      ?? (!entry ? (node.data.companionCachePath ?? preview?.companionCachePath) : undefined);
    const parseError = entry?.parseError ?? (!entry ? preview?.parseError : undefined);

    const outlineTitles = Array.isArray(outline) && outline.length > 0
      ? outline.slice(0, 6).map((item) => item.title).join(' / ')
      : '';

    const parts = [
      `Word 文档 ${name}`,
      ...(typeof size === 'number' ? [formatByteSize(size)] : []),
      ...(typeof wordCount === 'number' && wordCount > 0 ? [`约 ${wordCount} 字`] : []),
      ...(typeof tableCount === 'number' && tableCount > 0 ? [`${tableCount} 张表格`] : []),
      ...(outlineTitles ? [`大纲：${outlineTitles}${outline && outline.length > 6 ? ` 等 ${outline.length} 节` : ''}`] : []),
      ...(companionCachePath ? [`伴生文本缓存：${formatDshFileMention(companionCachePath, false)}`] : []),
      ...(parseError && !companionCachePath ? [`无法在线解析（${parseError}），无内置可读文本缓存`] : []),
    ];

    return {
      mention: formatDshFileMention(resolvedPath, false),
      summary: `[${parts.join('；')}]`,
      isDirectory: false,
      resolvedPath,
      status,
    };
  },
};
