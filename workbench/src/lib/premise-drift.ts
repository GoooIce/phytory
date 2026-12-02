import { oneLineQuestionAnchor } from './execution-context.ts';
import {
  isCompletedThoughtNode,
  isContentKind,
  resolveEdgeContextPassMode,
  type WorkbenchEdge,
  type WorkbenchNode,
} from './model.ts';
import { readSourceExcerptProvenance } from './research-excerpt.ts';

export type PremiseDriftReasonCode =
  | 'source-file-updated'
  | 'source-columns-stale'
  | 'upstream-replayed'
  | 'upstream-archived'
  | 'upstream-rejected';

export interface PremiseDriftSource {
  sourceNodeId: string;
  sourceTitle: string;
  reasonCode: PremiseDriftReasonCode;
  reasonLabel: string;
  hopDistance: number;
  /** Latest non-archived sibling node ID when reasonCode === 'upstream-replayed' */
  replacementNodeId?: string;
  /** Frozen vs live version details when reasonCode === 'source-file-updated' */
  expectedVersion?: string;
  liveVersion?: string;
}

export interface NodePremiseDriftReport {
  nodeId: string;
  drifted: boolean;
  sources: PremiseDriftSource[];
}

const REASON_LABEL: Record<PremiseDriftReasonCode, string> = {
  'source-file-updated': '引用资料内容已更新',
  'source-columns-stale': '表格选中列已失效',
  'upstream-replayed': '上游节点已产生对照重跑',
  'upstream-archived': '上游节点已归档',
  'upstream-rejected': '上游节点已标记为探索否定',
};

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

export function derivePremiseSourceTitle(node: Pick<WorkbenchNode, 'id' | 'data'>): string {
  if (node.data.kind === 'file') {
    const preview = node.data.materialPreview as { title?: unknown } | undefined;
    const previewTitle = nonEmpty(preview?.title);
    if (previewTitle) return previewTitle;
    const attachment = nonEmpty(node.data.attachmentNames?.[0]);
    if (attachment) return attachment;
    const pathName = nonEmpty(node.data.workspacePath)?.split('/').pop();
    if (pathName && nonEmpty(node.data.question) === undefined) return pathName;
  }
  if (node.data.kind === 'link') {
    const linkLabel = nonEmpty(node.data.linkTitle) ?? nonEmpty(node.data.linkUrl);
    if (linkLabel) return linkLabel;
  }
  return oneLineQuestionAnchor(node.data.question, 80)
    || oneLineQuestionAnchor(node.data.summary, 80)
    || node.id;
}

function hasActiveStaleColumns(node: Pick<WorkbenchNode, 'data'>): boolean {
  if (Array.isArray(node.data.staleColumns)) {
    for (const item of node.data.staleColumns) {
      if (item && Array.isArray(item.missingColumns) && item.missingColumns.length > 0) {
        return true;
      }
    }
  }
  if (Array.isArray(node.data.entries)) {
    for (const entry of node.data.entries) {
      if (Array.isArray(entry?.staleColumns)) {
        for (const item of entry.staleColumns) {
          if (item && Array.isArray(item.missingColumns) && item.missingColumns.length > 0) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

function liveFileVersionForNode(
  fileNode: Pick<WorkbenchNode, 'data'>,
  entryId?: string,
): string | undefined {
  if (entryId && Array.isArray(fileNode.data.entries)) {
    const matched = fileNode.data.entries.find(entry => entry.id === entryId);
    const entryVersion = nonEmpty(matched?.fileVersion);
    if (entryVersion) return entryVersion;
  }
  return nonEmpty(fileNode.data.fileVersion);
}

/**
 * Resolve the latest completed, non-archived, non-rejected Comparative Replay descendant
 * for `upstreamId`, traversing `replayOf` chains safely without cycles.
 */
export function resolveLatestReplayReplacement(
  upstreamId: string,
  nodes: readonly WorkbenchNode[],
): string | undefined {
  const byReplayOf = new Map<string, Array<{ node: WorkbenchNode; index: number }>>();
  nodes.forEach((node, index) => {
    const parentReplay = nonEmpty(node.data.replayOf);
    if (!parentReplay || node.id === parentReplay) return;
    const list = byReplayOf.get(parentReplay) ?? [];
    list.push({ node, index });
    byReplayOf.set(parentReplay, list);
  });

  const visited = new Set<string>([upstreamId]);
  const queue: Array<{ id: string; depth: number }> = [{ id: upstreamId, depth: 0 }];
  let best: { node: WorkbenchNode; depth: number; index: number } | null = null;

  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = byReplayOf.get(current.id) ?? [];
    for (const child of children) {
      const nextDepth = current.depth + 1;
      if (
        isCompletedThoughtNode(child.node)
        && !child.node.data.archived
        && !child.node.data.rejectedExploration
      ) {
        const candidateStamp = nonEmpty(child.node.data.modifiedAt) ?? nonEmpty(child.node.data.createdAt) ?? '';
        const bestStamp = best
          ? (nonEmpty(best.node.data.modifiedAt) ?? nonEmpty(best.node.data.createdAt) ?? '')
          : '';
        const isBetter = !best
          || nextDepth > best.depth
          || (nextDepth === best.depth && candidateStamp > bestStamp)
          || (nextDepth === best.depth && candidateStamp === bestStamp && child.index > best.index);
        if (isBetter) {
          best = { node: child.node, depth: nextDepth, index: child.index };
        }
      }
      if (!visited.has(child.node.id)) {
        visited.add(child.node.id);
        queue.push({ id: child.node.id, depth: nextDepth });
      }
    }
  }

  return best?.node.id;
}

function isDriftEligibleThoughtNode(node: WorkbenchNode): boolean {
  return node.data.kind === 'thought'
    && !node.data.archived
    && !node.data.workItemProjection
    && node.data.canvasResearchView === undefined;
}

function collectFrozenFileVersions(
  node: WorkbenchNode,
): Map<string, { expectedVersion: string; entryId?: string }> {
  const frozen = new Map<string, { expectedVersion: string; entryId?: string }>();
  const record = (fileNodeId: string | undefined, version: unknown, entryId?: string) => {
    const cleanId = nonEmpty(fileNodeId);
    const cleanVer = nonEmpty(version);
    if (!cleanId || !cleanVer || frozen.has(cleanId)) return;
    frozen.set(cleanId, { expectedVersion: cleanVer, ...(entryId ? { entryId } : {}) });
  };

  const provenance = node.data.turnProvenance;
  if (provenance) {
    for (const item of provenance.nodes) {
      record(item.nodeId, item.fileVersion);
    }
    for (const mat of provenance.materials) {
      if (mat.kind === 'file-ref') {
        record(mat.nodeId, mat.version);
      } else if (mat.kind === 'excerpt' && mat.provenance && typeof mat.provenance === 'object') {
        const p = mat.provenance as Record<string, unknown>;
        record(nonEmpty(p.sourceNodeId), p.fileVersion, nonEmpty(p.entryId));
      }
    }
    for (const mention of provenance.inlineWorkspaceMentions) {
      record(mention.mountedNodeId, mention.fileVersion);
    }
  }

  const sendSnapshot = node.data.researchSendSnapshot as { materials?: unknown[] } | undefined;
  if (sendSnapshot && Array.isArray(sendSnapshot.materials)) {
    for (const rawMat of sendSnapshot.materials) {
      if (!rawMat || typeof rawMat !== 'object') continue;
      const mat = rawMat as Record<string, unknown>;
      if (mat.kind === 'file-ref') {
        record(nonEmpty(mat.nodeId), mat.version);
      } else if (mat.kind === 'excerpt' && mat.provenance && typeof mat.provenance === 'object') {
        const p = mat.provenance as Record<string, unknown>;
        record(nonEmpty(p.sourceNodeId), p.fileVersion, nonEmpty(p.entryId));
      }
    }
  }

  const excerpt = readSourceExcerptProvenance(node.data.researchExcerpt);
  if (excerpt) {
    record(excerpt.sourceNodeId, excerpt.fileVersion, excerpt.entryId);
  }

  return frozen;
}

function collectDirectUpstreamIds(
  node: WorkbenchNode,
  nodes: readonly WorkbenchNode[],
  edges: readonly WorkbenchEdge[],
): Set<string> {
  const upstream = new Set<string>();

  for (const edge of edges) {
    if (edge.target !== node.id) continue;
    if (resolveEdgeContextPassMode(edge, nodes, edges) !== null) {
      upstream.add(edge.source);
    }
  }

  const excerpt = readSourceExcerptProvenance(node.data.researchExcerpt);
  if (excerpt?.sourceNodeId) {
    upstream.add(excerpt.sourceNodeId);
  }

  const provenance = node.data.turnProvenance;
  if (provenance) {
    if (provenance.carryParentNodeId) upstream.add(provenance.carryParentNodeId);
    for (const item of provenance.nodes) {
      if (item.nodeId) upstream.add(item.nodeId);
      if (item.excerptSourceNodeId) upstream.add(item.excerptSourceNodeId);
    }
    for (const mat of provenance.materials) {
      if (mat.nodeId) upstream.add(mat.nodeId);
      if (mat.kind === 'excerpt' && mat.provenance && typeof mat.provenance === 'object') {
        const sourceId = nonEmpty((mat.provenance as Record<string, unknown>).sourceNodeId);
        if (sourceId) upstream.add(sourceId);
      }
    }
    for (const mention of provenance.inlineWorkspaceMentions) {
      if (mention.mountedNodeId) upstream.add(mention.mountedNodeId);
    }
  }

  if (node.data.questionDraft) {
    for (const sourceId of node.data.questionDraft.sourceNodeIds) {
      if (sourceId) upstream.add(sourceId);
    }
  }

  upstream.delete(node.id);
  return upstream;
}

/**
 * Pure, cycle-safe derivation of transitive non-blocking Premise Drift across the canvas.
 *
 * - Never mutates graph state or auto-reruns any node.
 * - Propagates across BOTH `'session-carry'` and `'output-citation'` edges
 *   (and `researchExcerpt` derivation edges), tracking shortest `hopDistance`
 *   per `(sourceNodeId, reasonCode)` pair.
 */
export function computePremiseDriftMap(
  nodes: readonly WorkbenchNode[],
  edges: readonly WorkbenchEdge[],
): Map<string, NodePremiseDriftReport> {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const replayReplacementCache = new Map<string, string | undefined>();
  const getReplayReplacement = (upstreamId: string): string | undefined => {
    if (!replayReplacementCache.has(upstreamId)) {
      replayReplacementCache.set(upstreamId, resolveLatestReplayReplacement(upstreamId, nodes));
    }
    return replayReplacementCache.get(upstreamId);
  };

  // Build directed downstream adjacency for propagation (context edges + excerpt derivations).
  const downstreamOf = new Map<string, Set<string>>();
  const addDownstream = (fromId: string, toId: string) => {
    if (!fromId || !toId || fromId === toId) return;
    const set = downstreamOf.get(fromId) ?? new Set<string>();
    set.add(toId);
    downstreamOf.set(fromId, set);
  };

  for (const edge of edges) {
    if (resolveEdgeContextPassMode(edge, nodes, edges) !== null) {
      addDownstream(edge.source, edge.target);
    }
  }
  for (const node of nodes) {
    const excerpt = readSourceExcerptProvenance(node.data.researchExcerpt);
    if (excerpt?.sourceNodeId) {
      addDownstream(excerpt.sourceNodeId, node.id);
    }
    const provenance = node.data.turnProvenance;
    if (provenance) {
      if (provenance.carryParentNodeId) addDownstream(provenance.carryParentNodeId, node.id);
      for (const item of provenance.nodes) {
        if (item.nodeId) addDownstream(item.nodeId, node.id);
      }
      for (const mat of provenance.materials) {
        if (mat.nodeId) addDownstream(mat.nodeId, node.id);
      }
    }
  }

  // Track best (shortest-hop) drift entries per node keyed by `${sourceNodeId}:${reasonCode}`.
  const entriesByNode = new Map<string, Map<string, PremiseDriftSource>>();
  const workQueue: Array<{ nodeId: string; key: string }> = [];

  const upsertEntry = (targetId: string, candidate: PremiseDriftSource): boolean => {
    if (candidate.sourceNodeId === targetId) return false;
    let map = entriesByNode.get(targetId);
    if (!map) {
      map = new Map<string, PremiseDriftSource>();
      entriesByNode.set(targetId, map);
    }
    const key = `${candidate.sourceNodeId}:${candidate.reasonCode}`;
    const existing = map.get(key);
    if (!existing || candidate.hopDistance < existing.hopDistance) {
      map.set(key, candidate);
      return true;
    }
    return false;
  };

  // Seed direct (hop 1) drift triggers on every node.
  for (const node of nodes) {
    if (node.data.kind === 'frame' || node.data.workItemProjection || node.data.canvasResearchView !== undefined) {
      continue;
    }

    const directUpstreamIds = collectDirectUpstreamIds(node, nodes, edges);
    const frozenVersions = collectFrozenFileVersions(node);

    // 1. Frozen fileVersion vs live fileVersion
    for (const [fileNodeId, frozen] of frozenVersions) {
      const fileNode = byId.get(fileNodeId);
      if (!fileNode || fileNode.data.kind !== 'file') continue;
      const liveVersion = liveFileVersionForNode(fileNode, frozen.entryId);
      if (liveVersion && liveVersion !== frozen.expectedVersion) {
        const source: PremiseDriftSource = {
          sourceNodeId: fileNode.id,
          sourceTitle: derivePremiseSourceTitle(fileNode),
          reasonCode: 'source-file-updated',
          reasonLabel: REASON_LABEL['source-file-updated'],
          hopDistance: 1,
          expectedVersion: frozen.expectedVersion,
          liveVersion,
        };
        if (upsertEntry(node.id, source)) {
          workQueue.push({ nodeId: node.id, key: `${source.sourceNodeId}:${source.reasonCode}` });
        }
      }
    }

    // 2-5. Upstream structural/state triggers
    for (const upstreamId of directUpstreamIds) {
      const upstreamNode = byId.get(upstreamId);
      if (!upstreamNode || upstreamNode.data.kind === 'frame') continue;
      const sourceTitle = derivePremiseSourceTitle(upstreamNode);

      if (upstreamNode.data.kind === 'file' && hasActiveStaleColumns(upstreamNode)) {
        const source: PremiseDriftSource = {
          sourceNodeId: upstreamNode.id,
          sourceTitle,
          reasonCode: 'source-columns-stale',
          reasonLabel: REASON_LABEL['source-columns-stale'],
          hopDistance: 1,
        };
        if (upsertEntry(node.id, source)) {
          workQueue.push({ nodeId: node.id, key: `${source.sourceNodeId}:${source.reasonCode}` });
        }
      }

      if (upstreamNode.data.archived) {
        const source: PremiseDriftSource = {
          sourceNodeId: upstreamNode.id,
          sourceTitle,
          reasonCode: 'upstream-archived',
          reasonLabel: REASON_LABEL['upstream-archived'],
          hopDistance: 1,
        };
        if (upsertEntry(node.id, source)) {
          workQueue.push({ nodeId: node.id, key: `${source.sourceNodeId}:${source.reasonCode}` });
        }
      }

      if (upstreamNode.data.kind === 'thought' && !upstreamNode.data.workItemProjection && upstreamNode.data.canvasResearchView === undefined) {
        if (upstreamNode.data.rejectedExploration) {
          const source: PremiseDriftSource = {
            sourceNodeId: upstreamNode.id,
            sourceTitle,
            reasonCode: 'upstream-rejected',
            reasonLabel: REASON_LABEL['upstream-rejected'],
            hopDistance: 1,
          };
          if (upsertEntry(node.id, source)) {
            workQueue.push({ nodeId: node.id, key: `${source.sourceNodeId}:${source.reasonCode}` });
          }
        }

        const replacementNodeId = getReplayReplacement(upstreamNode.id);
        if (replacementNodeId && replacementNodeId !== node.id) {
          const source: PremiseDriftSource = {
            sourceNodeId: upstreamNode.id,
            sourceTitle,
            reasonCode: 'upstream-replayed',
            reasonLabel: REASON_LABEL['upstream-replayed'],
            hopDistance: 1,
            replacementNodeId,
          };
          if (upsertEntry(node.id, source)) {
            workQueue.push({ nodeId: node.id, key: `${source.sourceNodeId}:${source.reasonCode}` });
          }
        }
      }
    }
  }

  // Transitive shortest-hop propagation (cycle-safe: only relaxes when hopDistance strictly improves).
  while (workQueue.length > 0) {
    const { nodeId, key } = workQueue.shift()!;
    const current = entriesByNode.get(nodeId)?.get(key);
    if (!current) continue;
    const targets = downstreamOf.get(nodeId);
    if (!targets) continue;

    for (const targetId of targets) {
      const targetNode = byId.get(targetId);
      if (!targetNode || targetNode.data.kind === 'frame' || targetNode.data.workItemProjection || targetNode.data.canvasResearchView !== undefined) {
        continue;
      }
      if (isContentKind(targetNode.data.kind) && !targetNode.data.researchExcerpt) {
        continue;
      }
      const nextSource: PremiseDriftSource = {
        ...current,
        hopDistance: current.hopDistance + 1,
      };
      if (upsertEntry(targetId, nextSource)) {
        workQueue.push({ nodeId: targetId, key });
      }
    }
  }

  const reports = new Map<string, NodePremiseDriftReport>();
  for (const node of nodes) {
    if (!isDriftEligibleThoughtNode(node)) {
      reports.set(node.id, { nodeId: node.id, drifted: false, sources: [] });
      continue;
    }
    const nodeEntries = entriesByNode.get(node.id);
    const sources = nodeEntries
      ? [...nodeEntries.values()].sort((a, b) => (
          a.hopDistance - b.hopDistance
          || a.sourceTitle.localeCompare(b.sourceTitle)
          || a.reasonCode.localeCompare(b.reasonCode)
        ))
      : [];
    reports.set(node.id, {
      nodeId: node.id,
      drifted: sources.length > 0,
      sources,
    });
  }

  return reports;
}

export function computeNodePremiseDrift(
  nodeId: string,
  nodes: readonly WorkbenchNode[],
  edges: readonly WorkbenchEdge[],
): NodePremiseDriftReport {
  return computePremiseDriftMap(nodes, edges).get(nodeId) ?? {
    nodeId,
    drifted: false,
    sources: [],
  };
}
