import type { CanvasMaterialPreview } from '../canvas-material-import.ts';
import { isContentKind, resolveEdgeContextPassMode, type WorkbenchEdge, type WorkbenchNode } from '../model.ts';
import { readResearchFileReference } from '../research-file.ts';
import { readLocalPdfReference } from '../research-pdf.ts';
import { formatStaleColumnsSummary } from './plugins/table.ts';
import type {
  MaterialEntry,
  MaterialSourceOrigin,
  MaterialStaleColumnNotice,
} from './types.ts';

export type ReferenceSourceGateBlockReason = 'local-preview' | 'missing' | 'unmatched';

export interface ReferenceSourceGateIssue {
  nodeId: string;
  title: string;
  reason: ReferenceSourceGateBlockReason;
  workspacePath?: string;
  sourceOrigin: MaterialSourceOrigin;
  message: string;
}

export interface ReferenceSourceStaleWarning {
  nodeId: string;
  title: string;
  staleColumns: MaterialStaleColumnNotice[];
  summary: string;
}

export interface ReferenceSourceGateReport {
  blocking: ReferenceSourceGateIssue[];
  warnings: ReferenceSourceStaleWarning[];
  hasBlocking: boolean;
  hasWarnings: boolean;
}

export class ReferenceSourceGateError extends Error {
  readonly code = 'REFERENCE_SOURCE_GATE_BLOCKED' as const;
  readonly issues: ReferenceSourceGateIssue[];

  constructor(issues: ReferenceSourceGateIssue[]) {
    super(issues.map(item => item.message).join('\n'));
    this.name = 'ReferenceSourceGateError';
    this.issues = issues;
  }
}

/** Format cross-format Source Excerpt provenance anchor for Agent prompt summaries. */
export function formatExcerptProvenance(provenance: unknown): string {
  const meta = provenance && typeof provenance === 'object' ? provenance as Record<string, unknown> : {};
  const anchor = meta.anchor && typeof meta.anchor === 'object' ? meta.anchor as Record<string, unknown> : {};
  const parts: string[] = [];
  if (typeof meta.kind === 'string') parts.push(`类型 ${meta.kind}`);
  if (typeof meta.filename === 'string') parts.push(`来源文件 ${meta.filename}`);
  const page = typeof anchor.page === 'number' ? anchor.page : (typeof meta.page === 'number' ? meta.page : undefined);
  if (typeof page === 'number') parts.push(`第 ${page} 页`);
  if (typeof anchor.slideNumber === 'number') parts.push(`第 ${anchor.slideNumber} 页幻灯片`);
  if (typeof anchor.startLine === 'number') {
    const end = typeof anchor.endLine === 'number' && anchor.endLine >= anchor.startLine ? anchor.endLine : anchor.startLine;
    parts.push(end > anchor.startLine ? `第 ${anchor.startLine}–${end} 行` : `第 ${anchor.startLine} 行`);
  }
  const heading = typeof anchor.headingText === 'string' && anchor.headingText
    ? anchor.headingText
    : (typeof anchor.sectionTitle === 'string' && anchor.sectionTitle ? anchor.sectionTitle : undefined);
  if (heading) parts.push(`章节「${heading}」`);
  if (typeof meta.sourceNodeId === 'string') parts.push(`源节点 ${meta.sourceNodeId}`);
  return parts.join('，') || '摘录';
}

function isContextEdge(edge: WorkbenchEdge): boolean {
  return edge.data.isWatch !== true && edge.data.isEvidenceLineage !== true && edge.data.isRelationOverlay !== true;
}

/**
 * Collect wired source node IDs that participate in submission pre-submit reference gates (ADR-0012):
 * - Always checks every directly selected source in `sourceIds`.
 * - Walks upward ONLY across uninterrupted `session-carry` edges, strictly stopping at
 *   `output-citation` boundaries so unrelated missing/unbound files on distant ancestors never
 *   cause false-positive submission blocks.
 */
export function collectWiredReferenceNodeIds(
  nodes: readonly WorkbenchNode[],
  sourceIds: readonly string[],
  edges?: readonly WorkbenchEdge[],
  requestId?: string,
): string[] {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const contextEdges = edges ? edges.filter(isContextEdge) : [];
  const ordered: string[] = [];
  const seen = new Set<string>(requestId ? [requestId] : []);

  const visit = (id: string, canTraverseUpstream: boolean) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    const node = byId.get(id);
    if (!node || node.data.archived || node.data.kind === 'frame' || node.data.canvasResearchView !== undefined) return;
    ordered.push(id);
    if (!canTraverseUpstream || contextEdges.length === 0) return;
    for (const edge of contextEdges) {
      if (edge.target !== id || seen.has(edge.source)) continue;
      const mode = resolveEdgeContextPassMode(edge, nodes, contextEdges);
      if (mode === 'session-carry') {
        visit(edge.source, true);
      }
    }
  };

  for (const id of sourceIds) {
    if (!id || seen.has(id)) continue;
    const directEdge = requestId
      ? contextEdges.find(edge => edge.source === id && edge.target === requestId)
      : undefined;
    const directNode = byId.get(id);
    const directMode = directEdge
      ? resolveEdgeContextPassMode(directEdge, nodes, contextEdges)
      : (sourceIds.length === 1 && directNode && !isContentKind(directNode.data.kind) && !directNode.data.researchExcerpt
        ? 'session-carry'
        : 'output-citation');
    visit(id, directMode === 'session-carry');
  }
  return ordered;
}

function resolveFileNodeMeta(node: WorkbenchNode): {
  title: string;
  workspacePath?: string;
  sourceOrigin: MaterialSourceOrigin;
  isMissing: boolean;
  staleColumns: MaterialStaleColumnNotice[];
} {
  const pdf = readLocalPdfReference(node.data.researchFile);
  const rf = readResearchFileReference(node.data.researchFile);
  const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
  const title = preview?.title
    ?? pdf?.name
    ?? rf?.name
    ?? node.data.attachmentNames[0]
    ?? node.data.question.split('\n')[0]
    ?? '未命名引用资料';
  const rawPath = typeof node.data.workspacePath === 'string' ? node.data.workspacePath.trim() : '';
  const workspacePath = rawPath || undefined;
  const handleId = pdf?.handleId ?? rf?.handleId;
  const sourceOrigin: MaterialSourceOrigin = node.data.sourceOrigin
    ?? (workspacePath && !handleId ? 'workspace-ref' : workspacePath ? 'imported-copy' : 'local-preview');
  const isMissing = node.data.workspacePathStatus === 'missing';

  const staleColumns: MaterialStaleColumnNotice[] = [];
  if (Array.isArray(node.data.staleColumns)) {
    for (const item of node.data.staleColumns) {
      if (item && Array.isArray(item.missingColumns) && item.missingColumns.length > 0) {
        staleColumns.push(item);
      }
    }
  }
  if (Array.isArray(node.data.entries)) {
    for (const entry of node.data.entries as MaterialEntry[]) {
      if (Array.isArray(entry.staleColumns)) {
        for (const item of entry.staleColumns) {
          if (item && Array.isArray(item.missingColumns) && item.missingColumns.length > 0) {
            staleColumns.push(item);
          }
        }
      }
    }
  }

  return { title, workspacePath, sourceOrigin, isMissing, staleColumns };
}

/**
 * Inspect all wired Reference Source nodes for pre-submit blocking gates & non-blocking warnings:
 * - Blocks unbound `local-preview` imported copies (no valid workspacePath)
 * - Blocks `missing` (broken path) reference sources
 * - Blocks any file card without a valid workspacePath (never emits bare `@filename`)
 * - Surfaces non-blocking yellow warnings for tables with unresolved `staleColumns`
 */
export function inspectReferenceSourcesForSubmission(
  nodes: readonly WorkbenchNode[],
  sourceIds: readonly string[],
  options: {
    edges?: readonly WorkbenchEdge[];
    requestId?: string;
    workspaceId?: string;
  } = {},
): ReferenceSourceGateReport {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const targetIds = options.edges
    ? collectWiredReferenceNodeIds(nodes, sourceIds, options.edges, options.requestId)
    : [...new Set(sourceIds)];

  const blocking: ReferenceSourceGateIssue[] = [];
  const warnings: ReferenceSourceStaleWarning[] = [];

  for (const nodeId of targetIds) {
    const node = byId.get(nodeId);
    if (!node || node.data.archived || node.data.kind !== 'file') continue;
    const meta = resolveFileNodeMeta(node);

    if (meta.isMissing) {
      const pathHint = meta.workspacePath ? `（@${meta.workspacePath}）` : '';
      blocking.push({
        nodeId,
        title: meta.title,
        reason: 'missing',
        ...(meta.workspacePath ? { workspacePath: meta.workspacePath } : {}),
        sourceOrigin: meta.sourceOrigin,
        message: `引用资料「${meta.title}」${pathHint}路径已失效，请重新定位路径或移除此引用后再发送。`,
      });
      continue;
    }

    if (!meta.workspacePath) {
      if (meta.sourceOrigin === 'local-preview') {
        const hasBoundWorkspace = Boolean(options.workspaceId && options.workspaceId.trim());
        blocking.push({
          nodeId,
          title: meta.title,
          reason: 'local-preview',
          sourceOrigin: 'local-preview',
          message: hasBoundWorkspace
            ? `导入副本「${meta.title}」尚未同步至当前工作区（.phytory/runtime/imports/），请点击「同步导入副本到工作区」激活 @path 或移除此引用后再发送。`
            : `导入副本「${meta.title}」当前仅限本地预览，请先绑定工作区（将自动落盘至 .phytory/runtime/imports/ 激活 @path）或移除此引用后再发送。`,
        });
      } else {
        blocking.push({
          nodeId,
          title: meta.title,
          reason: 'unmatched',
          sourceOrigin: meta.sourceOrigin,
          message: `引用资料「${meta.title}」尚未定位有效工作区路径，请重新定位路径或移除此引用后再发送。`,
        });
      }
      continue;
    }

    if (meta.staleColumns.length > 0) {
      warnings.push({
        nodeId,
        title: meta.title,
        staleColumns: meta.staleColumns,
        summary: formatStaleColumnsSummary(meta.staleColumns) ?? `表格「${meta.title}」表头已变更，请重选引用列`,
      });
    }
  }

  return {
    blocking,
    warnings,
    hasBlocking: blocking.length > 0,
    hasWarnings: warnings.length > 0,
  };
}
