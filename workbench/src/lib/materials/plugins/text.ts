import type { CanvasMaterialPreview } from '../../canvas-material-import.ts';
import type { WorkbenchNode } from '../../model.ts';
import { readResearchFileReference } from '../../research-file.ts';
import { formatDshFileMention } from '../mention.ts';
import { countLinesInText, decodeTextBytes, formatEncodingDisplayLabel } from '../text-encoding.ts';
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

const TEXT_EXT_RE = /\.(txt|html?|xml|bib|tex|json|yaml|yml|log|py|ts|tsx|js|mjs|r|sh|sql)$/i;
const HTML_EXT_RE = /\.html?$/i;
const MAX_TEXT_PREVIEW_CHARS = 120_000;
const MAX_SKELETON_BYTES = 256 * 1024;

export function extractReadableHtmlPreview(raw: string, maxChars = MAX_TEXT_PREVIEW_CHARS): string {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';
  const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(raw);
  const fragment = bodyMatch ? bodyMatch[1] : raw;
  const stripped = fragment
    .replace(/<(script|style|noscript|template)[^>]*>[\s\S]*?<\/\1>/gi, '\n')
    .replace(/<\/(h[1-6]|p|div|section|header|footer|li|tr|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .split('\n')
    .map(line => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  const combined = title && !stripped.startsWith(title)
    ? `${title}\n\n${stripped}`
    : stripped || title || raw;
  return combined.length > maxChars
    ? `${combined.slice(0, maxChars)}\n…（已截断，完整内容由 @path 直接读取）`
    : combined;
}

export function formatTextPreviewContent(
  raw: string,
  filename = '',
  mimeType = '',
  maxChars = MAX_TEXT_PREVIEW_CHARS,
): string {
  const isHtml = HTML_EXT_RE.test(filename) || mimeType === 'text/html';
  if (isHtml) return extractReadableHtmlPreview(raw, maxChars);
  return raw.length > maxChars
    ? `${raw.slice(0, maxChars)}\n…（已截断，完整内容由 @path 直接读取）`
    : raw;
}

export const textMaterialPlugin: MaterialPlugin = {
  id: 'text',
  kind: 'text',
  priority: 50,
  label: '文本',

  match(candidate: MaterialCandidate): boolean {
    if (candidate.kindHint === 'text') return true;
    const preview = candidate.node?.data.materialPreview as { kind?: unknown } | undefined;
    if (preview?.kind === 'text') return true;
    const lower = candidate.name.toLowerCase();
    return TEXT_EXT_RE.test(lower) || Boolean(candidate.mimeType?.startsWith('text/'));
  },

  async extractSummary(source, context): Promise<MaterialSummaryResult> {
    const file = source.file;
    if (!file) {
      return { kind: 'text', title: source.entry?.name ?? '文本' };
    }
    const maxBytes = context?.maxPreviewBytes ?? MAX_SKELETON_BYTES;
    const slice = file.size > maxBytes ? file.slice(0, maxBytes) : file;
    const bytes = new Uint8Array(await slice.arrayBuffer());
    const decoded = decodeTextBytes(bytes, { sourceTruncated: file.size > maxBytes });
    const lineCount = countLinesInText(decoded.text);
    return {
      kind: 'text',
      title: file.name,
      ...(file.type ? { mimeType: file.type } : {}),
      size: file.size,
      ...(!decoded.isUtf8 ? { encoding: decoded.encoding } : {}),
      lineCount,
    };
  },

  renderPreview(props: MaterialPreviewProps) {
    return renderRegisteredMaterialPreview('text', props);
  },

  formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference {
    const rf = readResearchFileReference(node.data.researchFile);
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    const name = context.activeEntry?.name ?? rf?.name ?? preview?.title ?? node.data.attachmentNames[0] ?? 'notes.txt';
    const size = context.activeEntry?.size ?? rf?.size ?? preview?.size;
    const { resolvedPath, status } = resolveNodeWorkspacePath(node, name, context.activeEntry);
    const textSample = context.activeEntry ? undefined : preview?.text;
    const lineCount = context.activeEntry?.lineCount
      ?? (!context.activeEntry ? (node.data.lineCount ?? preview?.lineCount) : undefined)
      ?? (typeof textSample === 'string' && textSample.length > 0
        ? countLinesInText(textSample)
        : undefined);
    const encoding = context.activeEntry?.encoding
      ?? (!context.activeEntry ? (node.data.encoding ?? preview?.encoding) : undefined);
    const encodingLabel = formatEncodingDisplayLabel(encoding);
    const parts = [
      `文本 ${name}`,
      ...(typeof size === 'number' ? [formatByteSize(size)] : []),
      ...(typeof lineCount === 'number' ? [`约 ${lineCount} 行`] : []),
      ...(encodingLabel ? [`编码：${encodingLabel}`] : []),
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
