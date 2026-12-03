import type { CanvasMaterialPreview } from '../../canvas-material-import.ts';
import type { WorkbenchNode } from '../../model.ts';
import { readLocalPdfReference } from '../reference-decoders.ts';
import { resolveExtractByteSource, resolveExtractSourceMetadata } from '../byte-source.ts';
import { formatDshFileMention } from '../mention.ts';
import { formatPageRangesSummary } from '../page-ranges-format.ts';
import type {
  MaterialCandidate,
  MaterialEntry,
  MaterialFormattedReference,
  MaterialPlugin,
  MaterialReferenceContext,
  MaterialSummaryResult,
} from '../types.ts';
import { formatByteSize, resolveNodeWorkspacePath } from '../workspace-match.ts';

export const MAX_PDF_SKELETON_BYTES = 512 * 1024;

/**
 * Lightweight, zero-dependency PDF page-count reader for uncompressed `/Type /Pages` trees.
 * Returns `undefined` if encrypted, object-stream compressed, or not unambiguously present
 * (honoring "Missing is not zero" — never guesses or returns 0).
 */
export function extractLightweightPdfPageCount(bytes: Uint8Array): number | undefined {
  if (bytes.byteLength < 8) return undefined;
  const header = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.byteLength, 32)));
  if (!header.includes('%PDF-')) return undefined;
  const text = new TextDecoder('latin1').decode(bytes);
  const dictRe = /<<(?:(?!<<|>>).){1,600}>>/gs;
  let maxCount = 0;
  let match: RegExpExecArray | null;
  while ((match = dictRe.exec(text)) !== null) {
    const dict = match[0];
    if (!/\/Type\s*\/Pages(?![A-Za-z0-9_])/.test(dict)) continue;
    const countMatch = /\/Count\s+(\d+)(?!\d)/.exec(dict);
    if (!countMatch) continue;
    const parsed = Number.parseInt(countMatch[1], 10);
    if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 100_000 && parsed > maxCount) {
      maxCount = parsed;
    }
  }
  return maxCount > 0 ? maxCount : undefined;
}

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

  getSkeletonReadSpec() {
    return { supportsSkeleton: true, maxBytes: MAX_PDF_SKELETON_BYTES };
  },

  isSkeletonComplete(node: WorkbenchNode): boolean {
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    return typeof (node.data.pageCount ?? preview?.pageCount) === 'number';
  },

  async extractSummary(source, context): Promise<MaterialSummaryResult> {
    const maxBytes = context?.maxPreviewBytes ?? MAX_PDF_SKELETON_BYTES;
    const byteSource = await resolveExtractByteSource(source, maxBytes);
    if (!byteSource) {
      const meta = resolveExtractSourceMetadata(source, 'PDF');
      return {
        kind: 'pdf',
        title: meta.name,
        mimeType: meta.mimeType ?? 'application/pdf',
        ...(typeof meta.size === 'number' ? { size: meta.size } : {}),
      };
    }
    const pageCount = extractLightweightPdfPageCount(byteSource.bytes);
    return {
      kind: 'pdf',
      title: byteSource.name,
      mimeType: byteSource.mimeType ?? 'application/pdf',
      size: byteSource.size,
      ...(typeof pageCount === 'number' ? { pageCount } : {}),
    };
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

  formatSelectedEntryLines(node: WorkbenchNode, entry: MaterialEntry): string[] {
    if (!entry.structuralRange?.pageRanges?.length) return [];
    const rangeLabel = formatPageRangesSummary(entry.structuralRange.pageRanges);
    if (!rangeLabel) return [];
    const childPath = resolveNodeWorkspacePath(node, entry.path, entry);
    const childMention = formatDshFileMention(childPath.resolvedPath, false);
    const pdfParts = [
      `PDF，${formatByteSize(entry.size)}`,
      ...(typeof entry.pageCount === 'number' && entry.pageCount > 0 ? [`共 ${entry.pageCount} 页`] : []),
      `已选页范围：${rangeLabel}`,
    ];
    return [`已选子文件引用：${childMention}（${pdfParts.join('，')}）`];
  },
};
