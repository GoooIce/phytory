import type { CanvasMaterialPreview } from '../../canvas-material-import.ts';
import type { WorkbenchNode } from '../../model.ts';
import { readResearchFileReference } from '../reference-decoders.ts';
import { resolveExtractByteSource } from '../byte-source.ts';
import { formatDshFileMention } from '../mention.ts';
import { countLinesInText, decodeTextBytes, formatEncodingDisplayLabel, isProbablyBinaryBytes } from '../text-encoding.ts';
import type {
  MaterialCandidate,
  MaterialFormattedReference,
  MaterialOutlineItem,
  MaterialPlugin,
  MaterialReferenceContext,
  MaterialSummaryResult,
} from '../types.ts';
import { formatByteSize, resolveNodeWorkspacePath } from '../workspace-match.ts';

export const MAX_MARKDOWN_SKELETON_BYTES = 256 * 1024;
const MAX_OUTLINE_ITEMS = 120;

export function slugifyHeadingText(title: string, index: number): string {
  const base = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]+/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 48);
  return base ? `h-${base}-${index}` : `h-sec-${index}`;
}

/** Extract lightweight heading outline + line count from Markdown text without keeping document body. */
export function extractMarkdownOutline(raw: string, maxItems = MAX_OUTLINE_ITEMS): MaterialOutlineItem[] {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const outline: MaterialOutlineItem[] = [];
  let inFence = false;
  let fenceChar = '';

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
      } else if (marker === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
      continue;
    }
    if (inFence) continue;

    const atx = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (atx) {
      const level = atx[1].length;
      const title = atx[2].replace(/[`*_~]/g, '').trim();
      if (title) {
        outline.push({
          id: slugifyHeadingText(title, outline.length + 1),
          title: title.slice(0, 120),
          level,
          line: i + 1,
        });
        if (outline.length >= maxItems) break;
      }
      continue;
    }

    if (i + 1 < lines.length && line.trim().length > 0 && !/^\s*[-*+>|\d]/.test(line)) {
      const next = lines[i + 1];
      if (/^\s{0,3}={2,}\s*$/.test(next)) {
        const title = line.trim().slice(0, 120);
        outline.push({ id: slugifyHeadingText(title, outline.length + 1), title, level: 1, line: i + 1 });
        i += 1;
        if (outline.length >= maxItems) break;
      } else if (/^\s{0,3}-{2,}\s*$/.test(next)) {
        const title = line.trim().slice(0, 120);
        outline.push({ id: slugifyHeadingText(title, outline.length + 1), title, level: 2, line: i + 1 });
        i += 1;
        if (outline.length >= maxItems) break;
      }
    }
  }
  return outline;
}

export const markdownMaterialPlugin: MaterialPlugin = {
  id: 'markdown',
  kind: 'markdown',
  priority: 55,
  label: '文档',

  match(candidate: MaterialCandidate): boolean {
    if (candidate.kindHint === 'markdown') return true;
    const preview = candidate.node?.data.materialPreview as { kind?: unknown } | undefined;
    if (preview?.kind === 'markdown') return true;
    const lower = candidate.name.toLowerCase();
    return /\.(md|markdown)$/i.test(lower) || candidate.mimeType === 'text/markdown';
  },

  getSkeletonReadSpec() {
    return { supportsSkeleton: true, maxBytes: MAX_MARKDOWN_SKELETON_BYTES };
  },

  isSkeletonComplete(node: WorkbenchNode): boolean {
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    const hasLineCount = typeof (node.data.lineCount ?? preview?.lineCount) === 'number';
    const hasOutline = (Array.isArray(node.data.outline) && node.data.outline.length > 0)
      || (Array.isArray(preview?.outline) && preview.outline.length > 0);
    return hasLineCount || hasOutline;
  },

  async extractSummary(source, context): Promise<MaterialSummaryResult> {
    const maxBytes = context?.maxPreviewBytes ?? MAX_MARKDOWN_SKELETON_BYTES;
    const byteSource = await resolveExtractByteSource(source, maxBytes);
    if (!byteSource) {
      return { kind: 'markdown', title: source.entry?.name ?? '文档' };
    }
    const decoded = decodeTextBytes(byteSource.bytes, { sourceTruncated: byteSource.truncated });
    if (isProbablyBinaryBytes(byteSource.bytes, decoded)) {
      return {
        kind: 'markdown',
        title: byteSource.name,
        ...(byteSource.mimeType ? { mimeType: byteSource.mimeType } : {}),
        size: byteSource.size,
        encodingResolved: false,
      };
    }
    const outline = extractMarkdownOutline(decoded.text);
    const lineCount = countLinesInText(decoded.text);
    return {
      kind: 'markdown',
      title: byteSource.name,
      ...(byteSource.mimeType ? { mimeType: byteSource.mimeType } : {}),
      size: byteSource.size,
      ...(!decoded.isUtf8 ? { encoding: decoded.encoding } : {}),
      encodingResolved: true,
      ...(outline.length > 0 ? { outline } : {}),
      lineCount,
    };
  },

  formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference {
    const rf = readResearchFileReference(node.data.researchFile);
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    const name = context.activeEntry?.name ?? rf?.name ?? preview?.title ?? node.data.attachmentNames[0] ?? 'README.md';
    const size = context.activeEntry?.size ?? rf?.size ?? preview?.size;
    const { resolvedPath, status } = resolveNodeWorkspacePath(node, name, context.activeEntry);
    const textSample = context.activeEntry ? undefined : preview?.text;
    const lineCount = context.activeEntry?.lineCount
      ?? (!context.activeEntry ? (node.data.lineCount ?? preview?.lineCount) : undefined)
      ?? (typeof textSample === 'string' && textSample.length > 0
        ? countLinesInText(textSample)
        : undefined);
    const outline = context.activeEntry?.outline
      ?? (!context.activeEntry ? (node.data.outline ?? preview?.outline) : undefined);
    const encoding = context.activeEntry?.encoding
      ?? (!context.activeEntry ? (node.data.encoding ?? preview?.encoding) : undefined);
    const encodingLabel = formatEncodingDisplayLabel(encoding);
    const outlineTitles = Array.isArray(outline) && outline.length > 0
      ? outline.slice(0, 6).map(item => item.title).join(' / ')
      : '';
    const parts = [
      `文档 ${name}`,
      ...(typeof size === 'number' ? [formatByteSize(size)] : []),
      ...(typeof lineCount === 'number' ? [`约 ${lineCount} 行`] : []),
      ...(encodingLabel ? [`编码：${encodingLabel}`] : []),
      ...(outlineTitles ? [`大纲：${outlineTitles}${outline && outline.length > 6 ? ` 等 ${outline.length} 节` : ''}`] : []),
    ];
    return {
      mention: formatDshFileMention(resolvedPath, false),
      summary: `[${parts.join('，')}]`,
      isDirectory: false,
      resolvedPath,
      status,
    };
  },
};
