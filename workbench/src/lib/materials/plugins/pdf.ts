import type { CanvasMaterialPreview } from '../../canvas-material-import.ts';
import type { WorkbenchNode } from '../../model.ts';
import { readLocalPdfReference } from '../../research-pdf.ts';
import { formatDshFileMention } from '../mention.ts';
import { formatPageRangesSummary } from '../page-ranges.ts';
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

export const legacyPdfMaterialPlugin: MaterialPlugin = {
  id: 'pdf',
  kind: 'pdf',
  priority: 70,
  label: 'PDF',

  match(candidate: MaterialCandidate): boolean {
    if (candidate.kindHint === 'pdf') return true;
    if (candidate.node && readLocalPdfReference(candidate.node.data.researchFile)) return true;
    return candidate.name.toLowerCase().endsWith('.pdf') || candidate.mimeType === 'application/pdf';
  },

  extractSummary(source): MaterialSummaryResult {
    const file = source.file;
    return {
      kind: 'pdf',
      title: file?.name ?? source.entry?.name ?? 'PDF',
      ...(file?.type ? { mimeType: file.type } : { mimeType: 'application/pdf' }),
      ...(typeof (file?.size ?? source.entry?.size) === 'number' ? { size: file?.size ?? source.entry?.size } : {}),
    };
  },

  renderPreview(props: MaterialPreviewProps) {
    return renderRegisteredMaterialPreview('pdf', props);
  },

  formatReference(node: WorkbenchNode, context: MaterialReferenceContext): MaterialFormattedReference {
    const pdf = readLocalPdfReference(node.data.researchFile);
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    const entry = context.activeEntry;
    const name = entry?.name ?? pdf?.name ?? preview?.title ?? node.data.attachmentNames[0] ?? 'document.pdf';
    const size = entry?.size ?? pdf?.size ?? preview?.size;
    const pageCount = entry?.pageCount ?? (!entry ? (node.data.pageCount ?? preview?.pageCount) : undefined);
    const pageRanges = entry ? entry.structuralRange?.pageRanges : node.data.structuralRange?.pageRanges;
    const pageRangesSummary = formatPageRangesSummary(pageRanges);
    const { resolvedPath, status } = resolveNodeWorkspacePath(node, name, entry);
    const parts = [
      `PDF ${name}`,
      ...(typeof size === 'number' ? [formatByteSize(size)] : []),
      ...(typeof pageCount === 'number' && pageCount > 0 ? [`共 ${pageCount} 页`] : []),
      ...(pageRangesSummary ? [`已选页范围：${pageRangesSummary}`] : []),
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
