import { defaultMaterialsHost } from './host-bridge.ts';
import type { MaterialsHost } from './materials/host.ts';
import { formatDshFileMention } from './materials/mention.ts';
import { reconcileWorkspaceReferences } from './materials/reference-lifecycle.ts';
import {
  formatExcerptProvenance,
  inspectReferenceSourcesForSubmission,
  ReferenceSourceGateError,
} from './materials/reference-submission-gate.ts';
import {
  hydrateNodeSkeletonForSubmission,
  needsWorkspaceSkeletonHydration,
} from './materials/skeleton-hydration.ts';
import { flushPendingImportedCopiesForProject } from './materials/workspace-reference.ts';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';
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
  includeConvention?: boolean;
  host?: MaterialsHost;
  edges?: readonly WorkbenchEdge[];
  requestId?: string;
  skipFlushAndReconcile?: boolean;
  skipGate?: boolean;
  driftedNodeIds?: ReadonlySet<string>;
  readConvention?: (workspaceId: string) => Promise<WorkspaceConvention | null>;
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

  const driftedNodeIds = new Set<string>(options?.driftedNodeIds ?? []);

  const host = options?.host ?? defaultMaterialsHost;

  if (workspaceId && sourceIds.length > 0 && !options?.skipFlushAndReconcile) {
    const projectId = options?.projectId ?? 'default-canvas';
    const flushedExcerpts = await flushPendingExcerptsForProject(projectId, workspaceId, {
      nodes: effectiveNodes,
      host,
    });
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

    const wiredNodes = effectiveNodes.filter(node => targetIdSet.has(node.id));
    const flushedPatches = new Map<string, Partial<WorkbenchNode['data']>>();
    const flushedImports = await flushPendingImportedCopiesForProject(projectId, workspaceId, {
      nodes: wiredNodes,
      host,
      onNodeUpdated: (updatedId, patch) => {
        flushedPatches.set(updatedId, patch);
      },
    }).catch(() => new Map<string, string>());
    if (flushedImports.size > 0) {
      effectiveNodes = effectiveNodes.map(node => {
        const relativePath = flushedImports.get(node.id);
        if (!relativePath) return node;
        const fullPatch = flushedPatches.get(node.id);
        return {
          ...node,
          data: {
            ...node.data,
            sourceOrigin: 'imported-copy',
            workspacePath: relativePath,
            workspacePathStatus: 'matched',
            workspacePathCandidates: [relativePath],
            ...(fullPatch ?? {}),
          },
        };
      });
    }

    const reconciled = await reconcileWorkspaceReferences({
      nodes: effectiveNodes,
      workspaceId,
      targetNodeIds: sourceIds,
      includeHash: true,
      refreshFolders: false,
      host,
    });
    if (reconciled.ok) {
      effectiveNodes = reconciled.updatedNodes;
      for (const driftedId of reconciled.driftedNodeIds) {
        driftedNodeIds.add(driftedId);
      }
    }
  }

  // Enforce fail-closed reference source gates programmatically (unbound local-preview & missing paths).
  if (!options?.skipGate) {
    const gateReport = inspectReferenceSourcesForSubmission(effectiveNodes, sourceIds, {
      ...(options?.edges ? { edges: options.edges } : {}),
      ...(options?.requestId ? { requestId: options.requestId } : {}),
      workspaceId,
    });
    if (gateReport.hasBlocking) {
      throw new ReferenceSourceGateError(gateReport.blocking);
    }
  }

  // Lazily hydrate lightweight format skeletons & OOXML companion .md caches when missing or drifted on disk.
  if (workspaceId && sourceIds.length > 0) {
    const hydratedList: WorkbenchNode[] = [];
    for (const node of effectiveNodes) {
      if (
        targetIdSet.has(node.id)
        && needsWorkspaceSkeletonHydration(node, { drifted: driftedNodeIds.has(node.id) })
      ) {
        const hydrated = await hydrateNodeSkeletonForSubmission(node, workspaceId, {
          drifted: driftedNodeIds.has(node.id),
          host,
        }).catch(() => node);
        hydratedList.push(hydrated);
      } else {
        hydratedList.push(node);
      }
    }
    effectiveNodes = hydratedList;
  }

  const materials = await snapshotResearchMaterials(effectiveNodes, sourceIds, { workspaceId });
  const includeConvention = options?.includeConvention !== false;
  const readConventionFn = options?.readConvention ?? readWorkspaceConvention;
  const convention = includeConvention && workspaceId ? await readConventionFn(workspaceId) : null;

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
