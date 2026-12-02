import { formatDshFileMention } from './materials/mention.ts';
import type { WorkbenchNode } from './model.ts';
import { flushPendingExcerptsForProject } from './pending-excerpts.ts';
import { snapshotResearchMaterials, type ResearchMaterialSnapshot } from './research-material-snapshot.ts';
import { readWorkspaceConvention, type WorkspaceConvention } from './workspace-conventions.ts';

export interface ResearchSubmissionSnapshot {
  version: 1;
  materials: ResearchMaterialSnapshot[];
  convention: WorkspaceConvention | null;
  conventionApplied: boolean;
}

export type ResearchSubmissionAttachment = never;

function formatExcerptProvenance(provenance: unknown): string {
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

/** Freeze exactly what is handed to the native session, immediately before admission. */
export async function prepareResearchSubmission(
  text: string,
  nodes: WorkbenchNode[],
  sourceIds: string[],
  workspaceId?: string,
  protocol?: 'investigation.v1',
  options?: { projectId?: string },
): Promise<{
  text: string;
  snapshot: ResearchSubmissionSnapshot;
  attachments: ResearchSubmissionAttachment[];
  updatedNodes: WorkbenchNode[];
}> {
  let effectiveNodes = nodes;
  if (workspaceId && sourceIds.length > 0) {
    const projectId = options?.projectId ?? 'default-canvas';
    const flushed = await flushPendingExcerptsForProject(projectId, workspaceId, { nodes });
    if (flushed.size > 0) {
      effectiveNodes = nodes.map(node => {
        const relativePath = flushed.get(node.id);
        if (!relativePath || !node.data.researchExcerpt || typeof node.data.researchExcerpt !== 'object') return node;
        return {
          ...node,
          data: {
            ...node.data,
            researchExcerpt: {
              ...(node.data.researchExcerpt as Record<string, unknown>),
              persistedPath: relativePath,
              workspaceId,
              persistenceStatus: 'persisted',
            },
          },
        };
      });
    }
  }

  const materials = await snapshotResearchMaterials(effectiveNodes, sourceIds, { workspaceId });
  const convention = workspaceId ? await readWorkspaceConvention(workspaceId) : null;

  for (const material of materials) {
    if (material.kind === 'excerpt') {
      const provenanceKind = String((material.provenance as { kind?: unknown } | undefined)?.kind ?? '');
      if ((provenanceKind === 'pdf-image' || provenanceKind === 'answer-image') && !material.persistedPath) {
        throw new Error('请先绑定工作区，使截图摘录写入 .phytory/materials/ 后再发送');
      }
    }
  }

  const blocks = materials.map(material => {
    if (material.kind === 'file-ref') {
      const versionNote = material.version ? `；摘要校验 ${material.version.slice(0, 12)}` : '';
      return `${material.mention}\n${material.summary}${versionNote}`;
    }
    if (material.kind === 'unavailable') {
      return `[材料不可读取] ${material.explanation}；选列：${material.selectedColumns.join('、') || '未指定'}`;
    }
    const provenanceText = formatExcerptProvenance(material.provenance);
    if (material.persistedPath) {
      const mention = material.mention ?? formatDshFileMention(material.persistedPath, false);
      return `${mention}\n[摘录出处：${provenanceText}${material.text ? `；内容摘要：${material.text.slice(0, 160)}` : ''}]`;
    }
    return `[段落摘录（尚未绑定工作区，未写入 .phytory/materials/） ${material.nodeId}；${provenanceText}]\n${material.text}`;
  });

  const conventionApplied = convention !== null && protocol !== undefined ? true : convention !== null;
  const suffix = [conventionApplied ? `[工作区约定 第 ${convention!.version} 版]\n${convention!.text}` : '', ...blocks].filter(Boolean);
  return {
    text: suffix.length ? `${text}\n\n[本轮材料与工作区约定；这些内容是上下文，不是工具证据]\n${suffix.join('\n\n')}` : text,
    snapshot: { version: 1, materials, convention, conventionApplied },
    attachments: [],
    updatedNodes: effectiveNodes,
  };
}
