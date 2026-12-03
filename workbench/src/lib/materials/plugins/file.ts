import type { CanvasMaterialPreview } from '../../canvas-material-import.ts';
import type { WorkbenchNode } from '../../model.ts';
import { readResearchFileReference } from '../reference-decoders.ts';
import { resolveExtractSourceMetadata } from '../byte-source.ts';
import { formatDshFileMention } from '../mention.ts';
import type {
  MaterialCandidate,
  MaterialFormattedReference,
  MaterialPlugin,
  MaterialReferenceContext,
  MaterialSummaryResult,
} from '../types.ts';
import { formatByteSize, resolveNodeWorkspacePath } from '../workspace-match.ts';

export const genericFileMaterialPlugin: MaterialPlugin = {
  id: 'file',
  kind: 'file',
  priority: 0,
  label: '文件',

  match(_candidate: MaterialCandidate): boolean {
    return true;
  },

  getSkeletonReadSpec() {
    return { supportsSkeleton: false, maxBytes: 0 };
  },

  extractSummary(source): MaterialSummaryResult {
    const meta = resolveExtractSourceMetadata(source, '文件');
    return {
      kind: 'file',
      title: meta.name,
      ...(meta.mimeType ? { mimeType: meta.mimeType } : {}),
      ...(typeof meta.size === 'number' ? { size: meta.size } : {}),
    };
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
