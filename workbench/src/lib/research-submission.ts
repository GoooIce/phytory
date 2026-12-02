import {
  type importExternalFile,
  type statWorkspacePaths,
} from './host-bridge.ts';
import { formatDshFileMention } from './materials/mention.ts';
import {
  formatExcerptProvenance,
  inspectReferenceSourcesForSubmission,
  ReferenceSourceGateError,
} from './materials/reference-submission-gate.ts';
import { flushPendingImportedCopiesForProject } from './materials/workspace-reference.ts';
import type { WorkbenchNode } from './model.ts';
import { flushPendingExcerptsForProject } from './pending-excerpts.ts';
import { snapshotResearchMaterials, type ResearchMaterialSnapshot } from './research-material-snapshot.ts';
import { readWorkspaceConvention, type WorkspaceConvention } from './workspace-conventions.ts';

export { formatExcerptProvenance, ReferenceSourceGateError };

export interface ResearchSubmissionSnapshot {
  version: 1;
  materials: ResearchMaterialSnapshot[];
  convention: WorkspaceConvention | null;
  conventionApplied: boolean;
}

export type ResearchSubmissionAttachment = never;

export interface PrepareResearchSubmissionOptions {
  projectId?: string;
  statWorkspacePaths?: typeof statWorkspacePaths;
  importFile?: typeof importExternalFile;
}

function resolveAvailableStatFn(
  injected?: typeof statWorkspacePaths,
): typeof statWorkspacePaths | undefined {
  if (typeof injected === 'function') return injected;
  if (typeof window !== 'undefined' && typeof window.__dshThoughtDagHost?.researchMaterials?.statWorkspacePaths === 'function') {
    return window.__dshThoughtDagHost.researchMaterials.statWorkspacePaths;
  }
  return undefined;
}

function resolveAvailableImportFn(
  injected?: typeof importExternalFile,
): typeof importExternalFile | undefined {
  if (typeof injected === 'function') return injected;
  if (typeof window !== 'undefined' && typeof window.__dshThoughtDagHost?.researchMaterials?.importExternalFile === 'function') {
    return window.__dshThoughtDagHost.researchMaterials.importExternalFile;
  }
  return undefined;
}

/** Freeze exactly what is handed to the native session, immediately before admission. */
export async function prepareResearchSubmission(
  text: string,
  nodes: WorkbenchNode[],
  sourceIds: string[],
  workspaceId?: string,
  protocol?: 'investigation.v1',
  options?: PrepareResearchSubmissionOptions,
): Promise<{
  text: string;
  snapshot: ResearchSubmissionSnapshot;
  attachments: ResearchSubmissionAttachment[];
  updatedNodes: WorkbenchNode[];
}> {
  let effectiveNodes = nodes;
  const targetIdSet = new Set(sourceIds);

  if (workspaceId && sourceIds.length > 0) {
    const projectId = options?.projectId ?? 'default-canvas';
    const flushedExcerpts = await flushPendingExcerptsForProject(projectId, workspaceId, { nodes: effectiveNodes });
    if (flushedExcerpts.size > 0) {
      effectiveNodes = effectiveNodes.map(node => {
        const relativePath = flushedExcerpts.get(node.id);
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

    const importFn = resolveAvailableImportFn(options?.importFile);
    if (importFn) {
      const wiredNodes = effectiveNodes.filter(node => targetIdSet.has(node.id));
      const flushedImports = await flushPendingImportedCopiesForProject(projectId, workspaceId, {
        nodes: wiredNodes,
        importFile: importFn,
      }).catch(() => new Map<string, string>());
      if (flushedImports.size > 0) {
        effectiveNodes = effectiveNodes.map(node => {
          const relativePath = flushedImports.get(node.id);
          if (!relativePath) return node;
          return {
            ...node,
            data: {
              ...node.data,
              sourceOrigin: 'imported-copy',
              workspacePath: relativePath,
              workspacePathStatus: 'matched',
              workspacePathCandidates: [relativePath],
            },
          };
        });
      }
    }

    const statFn = resolveAvailableStatFn(options?.statWorkspacePaths);
    if (statFn) {
      const pathsToProbe = [...new Set(
        effectiveNodes
          .filter(node => targetIdSet.has(node.id) && !node.data.archived && node.data.kind === 'file')
          .map(node => (typeof node.data.workspacePath === 'string' ? node.data.workspacePath.trim() : ''))
          .filter(Boolean),
      )];
      if (pathsToProbe.length > 0) {
        const statRes = await statFn(workspaceId, pathsToProbe, { includeHash: false }).catch(() => null);
        if (statRes?.ok && Array.isArray(statRes.items)) {
          const existsByPath = new Map(statRes.items.map(item => [item.path, item.exists]));
          effectiveNodes = effectiveNodes.map(node => {
            if (!targetIdSet.has(node.id) || node.data.archived || node.data.kind !== 'file') return node;
            const wsPath = typeof node.data.workspacePath === 'string' ? node.data.workspacePath.trim() : '';
            if (!wsPath || !existsByPath.has(wsPath)) return node;
            const exists = existsByPath.get(wsPath);
            if (exists === false && node.data.workspacePathStatus !== 'missing') {
              return {
                ...node,
                data: {
                  ...node.data,
                  workspacePathStatus: 'missing',
                },
              };
            }
            if (exists === true && node.data.workspacePathStatus === 'missing') {
              return {
                ...node,
                data: {
                  ...node.data,
                  workspacePathStatus: 'matched',
                },
              };
            }
            return node;
          });
        }
      }
    }
  }

  // Enforce fail-closed reference source gates programmatically (unbound local-preview & missing paths).
  const gateReport = inspectReferenceSourcesForSubmission(effectiveNodes, sourceIds, { workspaceId });
  if (gateReport.hasBlocking) {
    throw new ReferenceSourceGateError(gateReport.blocking);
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
      return `[引用资料不可读取] ${material.explanation}；选列：${material.selectedColumns.join('、') || '未指定'}`;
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
    text: suffix.length ? `${text}\n\n[本轮引用资料与工作区约定；这些内容是上下文，不是工具证据]\n${suffix.join('\n\n')}` : text,
    snapshot: { version: 1, materials, convention, conventionApplied },
    attachments: [],
    updatedNodes: effectiveNodes,
  };
}
