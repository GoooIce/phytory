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

const TEXT_EXT_RE = /\.(txt|xml|bib|tex|json|yaml|yml|log|py|ts|tsx|js|mjs|r|sh|sql)$/i;
const EXCLUDED_HTML_RE = /\.html?$/i;
const MAX_SKELETON_BYTES = 256 * 1024;

export const textMaterialPlugin: MaterialPlugin = {
  id: 'text',
  kind: 'text',
  priority: 50,
  label: '文本',

  match(candidate: MaterialCandidate): boolean {
    const lower = candidate.name.toLowerCase();
    const mime = candidate.mimeType?.toLowerCase() ?? '';
    if (candidate.kindHint === 'html' || EXCLUDED_HTML_RE.test(lower) || mime === 'text/html') {
      return false;
    }
    if (candidate.kindHint === 'text') return true;
    const preview = candidate.node?.data.materialPreview as { kind?: unknown } | undefined;
    if (preview?.kind === 'text') return true;
    return TEXT_EXT_RE.test(lower) || mime.startsWith('text/');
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
