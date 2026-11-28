import type { WorkbenchNode } from '../../model.ts';
import { readLocalPdfReference } from '../../research-pdf.ts';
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
    const name = context.activeEntry?.name ?? pdf?.name ?? node.data.attachmentNames[0] ?? 'document.pdf';
    const size = context.activeEntry?.size ?? pdf?.size;
    const { resolvedPath, status } = resolveNodeWorkspacePath(node, name, context.activeEntry);
    const sizeNote = typeof size === 'number' ? `，${formatByteSize(size)}` : '';
    return {
      mention: formatDshFileMention(resolvedPath, false),
      summary: `[PDF ${name}${sizeNote}]`,
      isDirectory: false,
      resolvedPath,
      status,
    };
  },
};
