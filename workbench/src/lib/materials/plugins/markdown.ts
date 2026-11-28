import type { CanvasMaterialPreview } from '../../canvas-material-import.ts';
import type { WorkbenchNode } from '../../model.ts';
import { readResearchFileReference } from '../../research-file.ts';
import { formatDshFileMention } from '../mention.ts';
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

  async extractSummary(source): Promise<MaterialSummaryResult> {
    const file = source.file;
    if (!file) {
      return { kind: 'markdown', title: source.entry?.name ?? '文档' };
    }
    const raw = await file.text();
    return {
      kind: 'markdown',
      title: file.name,
      ...(file.type ? { mimeType: file.type } : {}),
      size: file.size,
      text: raw,
    };
  },

  renderPreview(props: MaterialPreviewProps) {
    return renderRegisteredMaterialPreview('markdown', props);
  },

  formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference {
    const rf = readResearchFileReference(node.data.researchFile);
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    const name = context.activeEntry?.name ?? rf?.name ?? preview?.title ?? node.data.attachmentNames[0] ?? 'README.md';
    const size = context.activeEntry?.size ?? rf?.size ?? preview?.size;
    const { resolvedPath, status } = resolveNodeWorkspacePath(node, name, context.activeEntry);
    const textSample = context.activeEntry ? undefined : preview?.text;
    const lineCount = typeof textSample === 'string' && textSample.length > 0
      ? textSample.replace(/\r\n?/g, '\n').split('\n').length
      : undefined;
    const parts = [
      `文档 ${name}`,
      ...(typeof size === 'number' ? [formatByteSize(size)] : []),
      ...(typeof lineCount === 'number' ? [`约 ${lineCount} 行`] : []),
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
