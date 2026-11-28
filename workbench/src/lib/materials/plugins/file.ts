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

export const genericFileMaterialPlugin: MaterialPlugin = {
  id: 'file',
  kind: 'file',
  priority: 0,
  label: '文件',

  match(_candidate: MaterialCandidate): boolean {
    return true;
  },

  extractSummary(source): MaterialSummaryResult {
    const file = source.file;
    return {
      kind: 'file',
      title: file?.name ?? source.entry?.name ?? '文件',
      ...(file?.type || source.entry?.mimeType ? { mimeType: file?.type ?? source.entry?.mimeType } : {}),
      ...(typeof (file?.size ?? source.entry?.size) === 'number' ? { size: file?.size ?? source.entry?.size } : {}),
    };
  },

  renderPreview(props: MaterialPreviewProps) {
    return renderRegisteredMaterialPreview('file', props);
  },

  formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference {
    const rf = readResearchFileReference(node.data.researchFile);
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    const name = context.activeEntry?.name ?? rf?.name ?? preview?.title ?? node.data.attachmentNames[0] ?? 'file';
    const size = context.activeEntry?.size ?? rf?.size ?? preview?.size ?? preview?.entries?.[0]?.size;
    const { resolvedPath, status } = resolveNodeWorkspacePath(node, name, context.activeEntry);
    return {
      mention: formatDshFileMention(resolvedPath, false),
      summary: `[文件 ${name}，${formatByteSize(size)}]`,
      isDirectory: false,
      resolvedPath,
      status,
    };
  },
};
