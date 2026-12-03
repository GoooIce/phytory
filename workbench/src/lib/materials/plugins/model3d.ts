import type { CanvasMaterialPreview } from '../../canvas-material-import.ts';
import type { WorkbenchNode } from '../../model.ts';
import { readResearchFileReference } from '../reference-decoders.ts';
import { resolveExtractSourceMetadata } from '../byte-source.ts';
import { formatDshFileMention } from '../mention.ts';
import {
  detectModel3dFormat,
  inspectModel3dBytes,
  inspectModel3dFile,
  isModel3dFile,
} from '../model3d-parser.ts';
import type {
  MaterialCandidate,
  MaterialFormattedReference,
  MaterialPlugin,
  MaterialReferenceContext,
  MaterialSummaryResult,
  Model3dSummaryMeta,
} from '../types.ts';
import { formatByteSize, resolveNodeWorkspacePath } from '../workspace-match.ts';

function formatBoundsText(meta: Model3dSummaryMeta): string | null {
  if (!meta.bounds) return null;
  const dims = meta.bounds.size.map(v => Number(v.toFixed(2)));
  return dims.join(' × ');
}

export function formatModel3dReferenceSummary(
  name: string,
  size: number | undefined,
  meta: Model3dSummaryMeta | undefined,
  fallbackFormat = detectModel3dFormat(name),
): string {
  const fmtLabel = (meta?.format ?? fallbackFormat ?? '3d').toUpperCase();
  const sizePart = typeof size === 'number' ? formatByteSize(size) : undefined;

  if (!meta) {
    const parts = [`3D 模型 ${name}（${fmtLabel}）`, ...(sizePart ? [sizePart] : [])];
    return `[${parts.join('；')}]`;
  }

  if (meta.parseError) {
    const parts = [
      `3D 模型 ${name}（${fmtLabel}）`,
      ...(sizePart ? [sizePart] : []),
      `未完成在线解析：${meta.parseError}`,
    ];
    return `[${parts.join('；')}]`;
  }

  const boundsStr = formatBoundsText(meta);
  if (meta.category === 'molecule') {
    const parts = [
      `分子结构 ${name}（${fmtLabel}）`,
      ...(sizePart ? [sizePart] : []),
      ...(meta.title ? [`标题：${meta.title}`] : []),
      `原子 ${meta.atomCount ?? 0} 个`,
      ...(typeof meta.residueCount === 'number' && meta.residueCount > 0 ? [`残基 ${meta.residueCount} 个`] : []),
      ...(meta.chains && meta.chains.length > 0 ? [`链 ${meta.chains.join('/')}`] : []),
      ...(meta.elements && meta.elements.length > 0 ? [`元素 ${meta.elements.slice(0, 12).join('/')}`] : []),
      ...(typeof meta.bondCount === 'number' ? [`共价键 ${meta.bondCount}`] : []),
      ...(boundsStr ? [`包围盒 ${boundsStr} Å`] : []),
    ];
    return `[${parts.join('；')}]`;
  }

  const parts = [
    `3D 模型 ${name}（${fmtLabel}）`,
    ...(sizePart ? [sizePart] : []),
    ...(typeof meta.meshCount === 'number' ? [`网格 ${meta.meshCount} 个`] : []),
    ...(typeof meta.vertexCount === 'number' ? [`顶点 ${meta.vertexCount}`] : []),
    ...(typeof meta.faceCount === 'number' ? [`三角面 ${meta.faceCount}`] : []),
    ...(boundsStr ? [`包围盒 ${boundsStr}`] : []),
  ];
  return `[${parts.join('；')}]`;
}

export const model3dMaterialPlugin: MaterialPlugin = {
  id: 'model3d',
  kind: 'model3d',
  priority: 72,
  label: '3D 模型',

  match(candidate: MaterialCandidate): boolean {
    if (candidate.kindHint === 'model3d') return true;
    const preview = candidate.node?.data.materialPreview as { kind?: unknown } | undefined;
    if (preview?.kind === 'model3d') return true;
    if (candidate.entry?.kind === 'model3d') return true;
    return isModel3dFile(candidate.name, candidate.mimeType);
  },

  getSkeletonReadSpec() {
    return { supportsSkeleton: false, maxBytes: 0 };
  },

  async extractSummary(source): Promise<MaterialSummaryResult> {
    if (source.bytes) {
      const meta = resolveExtractSourceMetadata(source, '3D 模型');
      const size = meta.size ?? source.bytes.byteLength;
      const model3d = inspectModel3dBytes(meta.name, meta.mimeType ?? '', size, source.bytes, Boolean(source.truncated));
      return {
        kind: 'model3d',
        title: meta.name,
        ...(meta.mimeType ? { mimeType: meta.mimeType } : {}),
        size,
        model3d,
        ...(model3d.parseError ? { parseError: model3d.parseError } : {}),
        ...(model3d.warning ? { warnings: [model3d.warning] } : {}),
      };
    }
    const file = source.file;
    if (!file) {
      const meta = resolveExtractSourceMetadata(source, '3D 模型');
      return {
        kind: 'model3d',
        title: meta.name,
        ...(meta.mimeType ? { mimeType: meta.mimeType } : {}),
        ...(typeof meta.size === 'number' ? { size: meta.size } : {}),
        ...(source.entry?.model3d ? { model3d: source.entry.model3d } : {}),
      };
    }
    const model3d = await inspectModel3dFile(file);
    return {
      kind: 'model3d',
      title: file.name,
      ...(file.type ? { mimeType: file.type } : {}),
      size: file.size,
      model3d,
      ...(model3d.parseError ? { parseError: model3d.parseError } : {}),
      ...(model3d.warning ? { warnings: [model3d.warning] } : {}),
    };
  },

  formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference {
    const rf = readResearchFileReference(node.data.researchFile);
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    const entry = context.activeEntry;
    const name = entry?.name ?? rf?.name ?? preview?.title ?? node.data.attachmentNames[0] ?? 'model.glb';
    const mime = entry?.mimeType ?? rf?.mimeType ?? preview?.mimeType;
    const size = entry?.size ?? rf?.size ?? preview?.size;
    const meta = entry ? entry.model3d : preview?.model3d;
    const { resolvedPath, status } = resolveNodeWorkspacePath(node, name, entry);
    return {
      mention: formatDshFileMention(resolvedPath, false),
      summary: formatModel3dReferenceSummary(name, size, meta, detectModel3dFormat(name, mime)),
      isDirectory: false,
      resolvedPath,
      status,
    };
  },
};
