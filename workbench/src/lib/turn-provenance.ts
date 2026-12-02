import type { CanvasMaterialPreview } from './canvas-material-import.ts';
import {
  extractMentionedWorkspacePaths,
  findMountedWorkspacePathNode,
} from './canvas-mention-autocomplete.ts';
import type { TurnSessionStrategy } from './dsh-canvas-session.ts';
import { extractNodeWorkspaceArtifactPaths, oneLineQuestionAnchor } from './execution-context.ts';
import { buildShortCodeIndex } from './inline-citations.ts';
import type { ContextPassMode, WorkbenchNode } from './model.ts';
import {
  sanitizeMaterialSnapshotForProvenance,
  sanitizeTurnProvenanceSnapshot,
  type ShortCodeEntry,
  type TurnInlineMentionSnapshot,
  type TurnInputNodeSnapshot,
  type TurnProvenanceSnapshot,
} from './provenance-types.ts';
import { readSourceExcerptProvenance } from './research-excerpt.ts';
import { readResearchFileReference } from './research-file.ts';
import type { ResearchMaterialSnapshot } from './research-material-snapshot.ts';
import { readLocalPdfReference } from './research-pdf.ts';

export {
  sanitizeMaterialSnapshotForProvenance,
  sanitizeTurnProvenanceSnapshot,
  type ShortCodeEntry,
  type TurnInlineMentionSnapshot,
  type TurnInputNodeSnapshot,
  type TurnProvenanceSnapshot,
};

export type DispatchableTurnStrategy = Exclude<TurnSessionStrategy, { kind: 'blocked' }>;

export interface BuildTurnProvenanceInput {
  requestNodeId?: string;
  question: string;
  strategy: DispatchableTurnStrategy;
  sourceNodeIds: readonly string[];
  nodes: readonly WorkbenchNode[];
  materials?: readonly ResearchMaterialSnapshot[];
  capturedAt?: string;
}

function deriveNodeSnapshotTitle(node: WorkbenchNode): string {
  if (node.data.kind === 'file') {
    const pdf = readLocalPdfReference(node.data.researchFile);
    const rf = readResearchFileReference(node.data.researchFile);
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    const name = preview?.title
      ?? pdf?.name
      ?? rf?.name
      ?? node.data.attachmentNames[0]
      ?? oneLineQuestionAnchor(node.data.question)
      ?? node.data.workspacePath?.split('/').pop();
    if (name && name.trim()) return name.trim();
  }
  if (node.data.kind === 'link') {
    const label = node.data.linkTitle?.trim() || node.data.linkUrl?.trim();
    if (label) return label;
  }
  const anchor = oneLineQuestionAnchor(node.data.question);
  if (anchor) return anchor;
  if (node.data.summary?.trim()) return oneLineQuestionAnchor(node.data.summary);
  return node.id;
}

function buildInputNodeSnapshot(
  node: WorkbenchNode,
  passMode: ContextPassMode,
  materialByNodeId: ReadonlyMap<string, ResearchMaterialSnapshot>,
): TurnInputNodeSnapshot {
  const mat = materialByNodeId.get(node.id);
  const materialVersion = mat?.kind === 'file-ref' ? mat.version : undefined;
  const fileVersion = materialVersion
    ?? (typeof node.data.fileVersion === 'string' && node.data.fileVersion.trim()
      ? node.data.fileVersion.trim()
      : undefined);
  const artifactPaths = extractNodeWorkspaceArtifactPaths(node);
  const excerpt = readSourceExcerptProvenance(node.data.researchExcerpt);
  const excerptSourceNodeId = excerpt?.sourceNodeId;

  return {
    nodeId: node.id,
    passMode,
    title: deriveNodeSnapshotTitle(node),
    kind: node.data.kind,
    ...(fileVersion ? { fileVersion } : {}),
    ...(artifactPaths.length > 0 ? { artifactPaths } : {}),
    ...(excerptSourceNodeId ? { excerptSourceNodeId } : {}),
  };
}

/**
 * Deterministically freeze all inputs handed to a turn immediately before dispatch:
 * - Session Carry parent node + session ID (when `continue` or `fork`)
 * - Directly wired Output Citation nodes, Reference Sources, and Source Excerpts
 * - Sanitized lightweight material snapshots (structural ranges, column selections, `fileVersion` — never full bodies/rows)
 * - Inline `@path` workspace mentions extracted from the sent question and reconciled against mounted canvas file nodes
 */
export function buildTurnProvenanceSnapshot(input: BuildTurnProvenanceInput): TurnProvenanceSnapshot {
  const { requestNodeId, question, strategy, sourceNodeIds, nodes, materials = [], capturedAt = new Date().toISOString() } = input;
  const byId = new Map(nodes.map(node => [node.id, node]));

  const cleanMaterials: ResearchMaterialSnapshot[] = [];
  const materialByNodeId = new Map<string, ResearchMaterialSnapshot>();
  for (const item of materials) {
    const clean = sanitizeMaterialSnapshotForProvenance(item);
    if (!clean) continue;
    cleanMaterials.push(clean);
    if (!materialByNodeId.has(clean.nodeId)) {
      materialByNodeId.set(clean.nodeId, clean);
    }
  }

  const inputNodes: TurnInputNodeSnapshot[] = [];
  const seenNodeIds = new Set<string>();
  const pushNode = (id: string, passMode: ContextPassMode) => {
    if (!id || (requestNodeId && id === requestNodeId) || seenNodeIds.has(id)) return;
    const node = byId.get(id);
    if (!node || node.data.kind === 'frame' || node.data.canvasResearchView !== undefined) return;
    seenNodeIds.add(id);
    inputNodes.push(buildInputNodeSnapshot(node, passMode, materialByNodeId));
  };

  let carryParentNodeId: string | undefined;
  let carryParentSessionId: string | undefined;

  if (strategy.kind === 'continue' || strategy.kind === 'fork') {
    const hasDistinctCarryParent = Boolean(
      strategy.carryParentId && (!requestNodeId || strategy.carryParentId !== requestNodeId),
    );
    if (hasDistinctCarryParent) {
      carryParentNodeId = strategy.carryParentId;
      carryParentSessionId = strategy.kind === 'continue' ? strategy.sessionId : strategy.parentSessionId;
      pushNode(strategy.carryParentId, 'session-carry');
    }
    for (const extraId of strategy.extraSourceIds) {
      pushNode(extraId, 'output-citation');
    }
  } else {
    for (const id of sourceNodeIds) {
      pushNode(id, 'output-citation');
    }
  }

  const knownMountedPaths = new Set<string>();
  for (const node of nodes) {
    if (node.data.archived || node.data.kind !== 'file') continue;
    const rawPath = typeof node.data.workspacePath === 'string' ? node.data.workspacePath.trim() : '';
    if (rawPath) {
      knownMountedPaths.add(rawPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''));
    }
  }

  const extractedMentions = extractMentionedWorkspacePaths(question, knownMountedPaths);
  const baseInlineMentions: TurnInlineMentionSnapshot[] = extractedMentions.map(item => {
    const mounted = findMountedWorkspacePathNode(nodes, item.path);
    const mountedVersion = mounted && typeof mounted.data.fileVersion === 'string' && mounted.data.fileVersion.trim()
      ? mounted.data.fileVersion.trim()
      : undefined;
    return {
      path: item.path,
      isDirectory: item.isDirectory,
      ...(mounted ? { mountedNodeId: mounted.id } : {}),
      ...(mountedVersion ? { fileVersion: mountedVersion } : {}),
    };
  });

  const { shortCodeIndex, nodeCodeById, mentionCodeByPath } = buildShortCodeIndex({
    inputNodes,
    materials: cleanMaterials,
    inlineWorkspaceMentions: baseInlineMentions,
    nodes,
  });

  const nodesWithCodes: TurnInputNodeSnapshot[] = inputNodes.map(item => {
    const shortCode = nodeCodeById.get(item.nodeId);
    return shortCode ? { ...item, shortCode } : item;
  });

  const inlineWorkspaceMentions: TurnInlineMentionSnapshot[] = baseInlineMentions.map(item => {
    const shortCode = mentionCodeByPath.get(item.path);
    return shortCode ? { ...item, shortCode } : item;
  });

  return {
    version: 1,
    capturedAt,
    ...(carryParentNodeId ? { carryParentNodeId } : {}),
    ...(carryParentSessionId ? { carryParentSessionId } : {}),
    strategyKind: strategy.kind,
    nodes: nodesWithCodes,
    materials: cleanMaterials,
    inlineWorkspaceMentions,
    ...(shortCodeIndex.length > 0 ? { shortCodeIndex } : {}),
  };
}
