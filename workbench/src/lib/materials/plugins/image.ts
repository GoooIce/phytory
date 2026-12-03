import type { WorkbenchNode } from '../../model.ts';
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

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

export const imageMaterialPlugin: MaterialPlugin = {
  id: 'image',
  kind: 'image',
  priority: 80,
  label: '图片',

  match(candidate: MaterialCandidate): boolean {
    if (candidate.kindHint === 'image') return true;
    const preview = candidate.node?.data.materialPreview as { kind?: unknown } | undefined;
    if (preview?.kind === 'image') return true;
    const lower = candidate.name.toLowerCase();
    return /\.(png|jpe?g|webp|gif|svg|bmp|tiff?)$/i.test(lower)
      || Boolean(candidate.mimeType?.startsWith('image/'));
  },

  getSkeletonReadSpec() {
    return { supportsSkeleton: false, maxBytes: 0 };
  },

  async extractSummary(source): Promise<MaterialSummaryResult> {
    const file = source.file;
    if (!file) {
      const meta = resolveExtractSourceMetadata(source, '图片');
      return {
        kind: 'image',
        title: meta.name,
        ...(meta.mimeType ? { mimeType: meta.mimeType } : {}),
        ...(typeof meta.size === 'number' ? { size: meta.size } : {}),
      };
    }
    const imageDataUrl = file.size <= 2_500_000 && typeof FileReader !== 'undefined'
      ? await readFileAsDataUrl(file)
      : undefined;
    return {
      kind: 'image',
      title: file.name,
      ...(file.type ? { mimeType: file.type } : {}),
      size: file.size,
      ...(imageDataUrl ? { imageDataUrl } : {}),
    };
  },

  formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference {
    const rf = node.data.researchFile as { name?: string; size?: number } | undefined;
    const preview = node.data.materialPreview as { title?: string; size?: number } | undefined;
    const name = context.activeEntry?.name ?? rf?.name ?? preview?.title ?? node.data.attachmentNames[0] ?? 'image';
    const size = context.activeEntry?.size ?? rf?.size ?? preview?.size;
    const { resolvedPath, status } = resolveNodeWorkspacePath(node, name, context.activeEntry);
    return {
      mention: formatDshFileMention(resolvedPath, false),
      summary: `[图片 ${name}，${formatByteSize(size)}]`,
      isDirectory: false,
      resolvedPath,
      status,
    };
  },
};
