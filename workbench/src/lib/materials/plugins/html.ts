import type { CanvasMaterialPreview } from '../../canvas-material-import.ts';
import type { WorkbenchNode } from '../../model.ts';
import { readResearchFileReference } from '../reference-decoders.ts';
import { resolveExtractByteSource } from '../byte-source.ts';
import { extractHtmlSkeleton } from '../html-sanitizer.ts';
import { formatDshFileMention } from '../mention.ts';
import {
  decodeTextBytes,
  detectTextEncoding,
  formatEncodingDisplayLabel,
  isProbablyBinaryBytes,
  type DetectedTextEncoding,
} from '../text-encoding.ts';
import type {
  MaterialCandidate,
  MaterialFormattedReference,
  MaterialOutlineItem,
  MaterialPlugin,
  MaterialReferenceContext,
  MaterialSummaryResult,
} from '../types.ts';
import { formatByteSize, resolveNodeWorkspacePath } from '../workspace-match.ts';

export const MAX_HTML_SKELETON_BYTES = 256 * 1024;

export function isHtmlFile(name: string, mime = ''): boolean {
  const lower = name.trim().toLowerCase();
  const normalizedMime = mime.trim().toLowerCase().split(';')[0].trim();
  return /\.html?$/i.test(lower)
    || normalizedMime === 'text/html'
    || normalizedMime === 'application/xhtml+xml';
}

export function detectHtmlCharsetHint(bytes: Uint8Array): DetectedTextEncoding | undefined {
  const headLen = Math.min(bytes.length, 2048);
  if (headLen === 0) return undefined;
  let ascii = '';
  for (let i = 0; i < headLen; i += 1) {
    const b = bytes[i];
    if (b === 0) continue;
    ascii += b < 0x80 ? String.fromCharCode(b) : ' ';
  }
  const match = /<meta\b[^>]*\bcharset\s*=\s*["']?\s*([A-Za-z0-9_-]+)/i.exec(ascii);
  if (!match) return undefined;
  const raw = match[1].toLowerCase();
  if (raw === 'gbk' || raw === 'gb2312' || raw === 'cp936' || raw === 'x-gbk') return 'gbk';
  if (raw === 'gb18030') return 'gb18030';
  if (raw === 'utf-16le' || raw === 'utf16le') return 'utf-16le';
  if (raw === 'utf-16be' || raw === 'utf16be') return 'utf-16be';
  return undefined;
}

export function decodeHtmlBytesWithHint(
  bytes: Uint8Array,
  options: { maxBytes?: number; sourceTruncated?: boolean } = {},
) {
  const detected = detectTextEncoding(bytes, { truncated: options.sourceTruncated });
  let hint: DetectedTextEncoding | undefined;
  if (!detected.hasBom) {
    const metaHint = detectHtmlCharsetHint(bytes);
    if (metaHint && (detected.encoding === 'utf-8' || metaHint === 'gb18030')) {
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        hint = metaHint;
      }
    }
  }
  return decodeTextBytes(bytes, { ...options, ...(hint ? { hint } : {}) });
}

export function splitHtmlOutline(outline: readonly MaterialOutlineItem[] | undefined): {
  documentTitle?: string;
  headings: MaterialOutlineItem[];
} {
  if (!Array.isArray(outline) || outline.length === 0) {
    return { headings: [] };
  }
  let documentTitle: string | undefined;
  const headings: MaterialOutlineItem[] = [];
  for (const item of outline) {
    if (item.id === 'html-title' || item.level === 0) {
      if (!documentTitle && item.title) documentTitle = item.title;
      continue;
    }
    headings.push(item);
  }
  return { ...(documentTitle ? { documentTitle } : {}), headings };
}

export const htmlMaterialPlugin: MaterialPlugin = {
  id: 'html',
  kind: 'html',
  priority: 58,
  label: '网页',

  match(candidate: MaterialCandidate): boolean {
    if (candidate.isDirectory) return false;
    if (candidate.kindHint === 'html') return true;
    const preview = candidate.node?.data.materialPreview as { kind?: unknown } | undefined;
    if (preview?.kind === 'html') return true;
    if (candidate.entry?.kind === 'html') return true;
    return isHtmlFile(candidate.name, candidate.mimeType);
  },

  getSkeletonReadSpec() {
    return { supportsSkeleton: true, maxBytes: MAX_HTML_SKELETON_BYTES };
  },

  isSkeletonComplete(node: WorkbenchNode): boolean {
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    const hasLineCount = typeof (node.data.lineCount ?? preview?.lineCount) === 'number';
    const hasOutline = (Array.isArray(node.data.outline) && node.data.outline.length > 0)
      || (Array.isArray(preview?.outline) && preview.outline.length > 0);
    return hasLineCount || hasOutline;
  },

  async extractSummary(source, context): Promise<MaterialSummaryResult> {
    const maxBytes = context?.maxPreviewBytes ?? MAX_HTML_SKELETON_BYTES;
    const byteSource = await resolveExtractByteSource(source, maxBytes);
    if (!byteSource) {
      return { kind: 'html', title: source.entry?.name ?? '网页' };
    }
    const decoded = decodeHtmlBytesWithHint(byteSource.bytes, { sourceTruncated: byteSource.truncated });
    if (isProbablyBinaryBytes(byteSource.bytes, decoded)) {
      return {
        kind: 'html',
        title: byteSource.name,
        mimeType: byteSource.mimeType || 'text/html',
        size: byteSource.size,
        encodingResolved: false,
      };
    }
    const skeleton = extractHtmlSkeleton(decoded.text);
    return {
      kind: 'html',
      title: byteSource.name,
      mimeType: byteSource.mimeType || 'text/html',
      size: byteSource.size,
      ...(!decoded.isUtf8 ? { encoding: decoded.encoding } : {}),
      encodingResolved: true,
      ...(skeleton.outline.length > 0 ? { outline: skeleton.outline } : {}),
      lineCount: skeleton.lineCount,
    };
  },

  formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference {
    const rf = readResearchFileReference(node.data.researchFile);
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    const name = context.activeEntry?.name ?? rf?.name ?? preview?.title ?? node.data.attachmentNames[0] ?? 'report.html';
    const size = context.activeEntry?.size ?? rf?.size ?? preview?.size;
    const { resolvedPath, status } = resolveNodeWorkspacePath(node, name, context.activeEntry);
    const outline = context.activeEntry?.outline
      ?? (!context.activeEntry ? (node.data.outline ?? preview?.outline) : undefined);
    const { documentTitle, headings } = splitHtmlOutline(outline);
    const lineCount = context.activeEntry?.lineCount
      ?? (!context.activeEntry ? (node.data.lineCount ?? preview?.lineCount) : undefined);
    const encoding = context.activeEntry?.encoding
      ?? (!context.activeEntry ? (node.data.encoding ?? preview?.encoding) : undefined);
    const encodingLabel = formatEncodingDisplayLabel(encoding);
    const headingTitles = headings.length > 0
      ? headings.slice(0, 6).map(item => item.title).join(' / ')
      : '';
    const parts = [
      `HTML 网页 ${name}`,
      ...(typeof size === 'number' ? [formatByteSize(size)] : []),
      ...(typeof lineCount === 'number' ? [`约 ${lineCount} 行`] : []),
      ...(encodingLabel ? [`编码：${encodingLabel}`] : []),
      ...(documentTitle ? [`标题：${documentTitle}`] : []),
      ...(headingTitles ? [`大纲：${headingTitles}${headings.length > 6 ? ` 等 ${headings.length} 节` : ''}`] : []),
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
