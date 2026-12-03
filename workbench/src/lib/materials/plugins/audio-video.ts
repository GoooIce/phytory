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

function createMediaPlugin(kind: 'audio' | 'video'): MaterialPlugin {
  const label = kind === 'audio' ? '音频' : '视频';
  const extRegex = kind === 'audio'
    ? /\.(mp3|wav|ogg|flac|m4a|aac|opus)$/i
    : /\.(mp4|webm|mov|m4v|ogv)$/i;
  const mimePrefix = `${kind}/`;

  return {
    id: kind,
    kind,
    priority: 75,
    label,

    match(candidate: MaterialCandidate): boolean {
      if (candidate.kindHint === kind) return true;
      const preview = candidate.node?.data.materialPreview as { kind?: unknown } | undefined;
      if (preview?.kind === kind) return true;
      return extRegex.test(candidate.name.toLowerCase()) || Boolean(candidate.mimeType?.startsWith(mimePrefix));
    },

    getSkeletonReadSpec() {
      return { supportsSkeleton: false, maxBytes: 0 };
    },

    extractSummary(source): MaterialSummaryResult {
      const meta = resolveExtractSourceMetadata(source, label);
      return {
        kind,
        title: meta.name,
        ...(meta.mimeType ? { mimeType: meta.mimeType } : {}),
        ...(typeof meta.size === 'number' ? { size: meta.size } : {}),
      };
    },

    formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference {
      const rf = node.data.researchFile as { name?: string; mimeType?: string; size?: number } | undefined;
      const preview = node.data.materialPreview as { title?: string; mimeType?: string; size?: number } | undefined;
      const name = context.activeEntry?.name ?? rf?.name ?? preview?.title ?? node.data.attachmentNames[0] ?? label;
      const mimeType = context.activeEntry?.mimeType ?? rf?.mimeType ?? preview?.mimeType ?? '未知格式';
      const size = context.activeEntry?.size ?? rf?.size ?? preview?.size;
      const { resolvedPath, status } = resolveNodeWorkspacePath(node, name, context.activeEntry);
      return {
        mention: formatDshFileMention(resolvedPath, false),
        summary: `[${label} ${name}，${mimeType}，${formatByteSize(size)}]`,
        isDirectory: false,
        resolvedPath,
        status,
      };
    },
  };
}

export const audioMaterialPlugin = createMediaPlugin('audio');
export const videoMaterialPlugin = createMediaPlugin('video');
