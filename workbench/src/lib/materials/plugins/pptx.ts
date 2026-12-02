import type { CanvasMaterialPreview } from '../../canvas-material-import.ts';
import type { WorkbenchNode } from '../../model.ts';
import { readResearchFileReference } from '../../research-file.ts';
import { formatDshFileMention } from '../mention.ts';
import { syncCompanionMarkdownCache } from '../ooxml-cache.ts';
import { classifyOoxmlError } from '../ooxml-zip.ts';
import { formatPageRangesCompact } from '../page-ranges.ts';
import { parsePptx, renderPptxToMarkdown } from '../pptx-parser.ts';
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

export function isLegacyPptFile(name: string, mime = ''): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith('.pptx')) return false;
  return lower.endsWith('.ppt') || mime === 'application/vnd.ms-powerpoint';
}

export function isPptxFile(name: string, mime = ''): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith('.pptx')
    || mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
}

export const pptxMaterialPlugin: MaterialPlugin = {
  id: 'pptx',
  kind: 'pptx',
  priority: 63,
  label: 'PPT',

  match(candidate: MaterialCandidate): boolean {
    if (candidate.kindHint === 'pptx') return true;
    const preview = candidate.node?.data.materialPreview as { kind?: unknown } | undefined;
    if (preview?.kind === 'pptx') return true;
    if (candidate.entry?.kind === 'pptx') return true;
    return isPptxFile(candidate.name, candidate.mimeType) || isLegacyPptFile(candidate.name, candidate.mimeType);
  },

  async extractSummary(source, context): Promise<MaterialSummaryResult> {
    const file = source.file;
    if (!file) {
      const name = source.entry?.name ?? 'PPT 演示文稿';
      return {
        kind: 'pptx',
        title: name,
        ...(isLegacyPptFile(name, source.entry?.mimeType) ? { legacyFormat: 'ppt' as const } : {}),
      };
    }

    if (isLegacyPptFile(file.name, file.type)) {
      return {
        kind: 'pptx',
        title: file.name,
        ...(file.type ? { mimeType: file.type } : {}),
        size: file.size,
        legacyFormat: 'ppt',
      };
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const fileVersion = context?.fileVersion ?? sha256Hex(bytes);

    try {
      const parsed = await parsePptx(bytes);
      const cacheSync = context?.workspaceId
        ? await syncCompanionMarkdownCache({
            workspaceId: context.workspaceId,
            sourceSha256: fileVersion,
            sourcePath: context.sourcePath,
            format: 'pptx',
            markdown: renderPptxToMarkdown(parsed, file.name),
            ...(context.host ? { host: context.host } : {}),
          })
        : null;
      return {
        kind: 'pptx',
        title: file.name,
        ...(file.type ? { mimeType: file.type } : {}),
        size: file.size,
        fileVersion,
        ...(cacheSync?.synced && cacheSync.relativePath ? { companionCachePath: cacheSync.relativePath } : {}),
        slideCount: parsed.slideCount,
        ...(parsed.outline.length > 0 ? { outline: parsed.outline } : {}),
        ...(parsed.warnings.length > 0 ? { warnings: parsed.warnings } : {}),
      };
    } catch (caught) {
      const { message } = classifyOoxmlError(caught);
      return {
        kind: 'pptx',
        title: file.name,
        ...(file.type ? { mimeType: file.type } : {}),
        size: file.size,
        fileVersion,
        parseError: message,
      };
    }
  },

  renderPreview(props: MaterialPreviewProps) {
    return renderRegisteredMaterialPreview('pptx', props);
  },

  formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference {
    const rf = readResearchFileReference(node.data.researchFile);
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    const entry = context.activeEntry;
    const name = entry?.name ?? rf?.name ?? preview?.title ?? node.data.attachmentNames[0] ?? 'slides.pptx';
    const mime = entry?.mimeType ?? rf?.mimeType ?? preview?.mimeType ?? '';
    const size = entry?.size ?? rf?.size ?? preview?.size;
    const { resolvedPath, status } = resolveNodeWorkspacePath(node, name, entry);
    const legacy = entry?.legacyFormat === 'ppt'
      || (!entry && (preview?.legacyFormat === 'ppt' || isLegacyPptFile(name, mime)));

    if (legacy) {
      const sizePart = typeof size === 'number' ? `，${formatByteSize(size)}` : '';
      return {
        mention: formatDshFileMention(resolvedPath, false),
        summary: `[PPT 演示文稿 ${name}${sizePart}（旧版二进制格式，无内置可读文本缓存）]`,
        isDirectory: false,
        resolvedPath,
        status,
      };
    }

    const slideCount = entry?.slideCount ?? (!entry ? (node.data.slideCount ?? preview?.slideCount) : undefined);
    const outline = entry?.outline ?? (!entry ? (node.data.outline ?? preview?.outline) : undefined);
    const pageRanges = entry ? entry.structuralRange?.pageRanges : node.data.structuralRange?.pageRanges;
    const rangeCompact = formatPageRangesCompact(pageRanges);
    const companionCachePath = entry?.companionCachePath
      ?? (!entry ? (node.data.companionCachePath ?? preview?.companionCachePath) : undefined);
    const parseError = entry?.parseError ?? (!entry ? preview?.parseError : undefined);

    const slideTitles = Array.isArray(outline) && outline.length > 0
      ? outline.slice(0, 8).map((item) => item.title).join(' / ')
      : '';

    const parts = [
      `PPT 演示文稿 ${name}`,
      ...(typeof size === 'number' ? [formatByteSize(size)] : []),
      ...(typeof slideCount === 'number' && slideCount > 0 ? [`共 ${slideCount} 页幻灯片`] : []),
      ...(rangeCompact ? [`已选幻灯片：第 ${rangeCompact} 页`] : []),
      ...(slideTitles ? [`幻灯片标题：${slideTitles}${outline && outline.length > 8 ? ` 等 ${outline.length} 页` : ''}`] : []),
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
