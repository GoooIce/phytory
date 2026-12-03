import { readLocalPdfReference, readResearchFileReference } from './materials/reference-decoders.ts';
import {
  isContentKind,
  isContextEdge,
  nodeDisplayTitle,
  noteText,
  resolveEdgeContextPassMode,
  type ContextPassMode,
  type WorkbenchEdge,
  type WorkbenchNode,
} from './model.ts';
import type { TurnProvenanceSnapshot, TurnToolReadReceipt } from './provenance-types.ts';

export { isContextEdge };

export interface CarriedSessionAncestors {
  receipts: TurnToolReadReceipt[];
  provenances: TurnProvenanceSnapshot[];
}

export interface IndexedCarriedSessionAncestors extends CarriedSessionAncestors {
  readonly nodeIds: readonly string[];
}

export type SemanticLineageRole = 'session-carry' | 'cited-input' | 'drift-impact';

export interface SemanticLineagePath {
  focalNodeId: string | null;
  /** Active uninterrupted session-carry ancestor chain (stops at output-citation cuts). */
  sessionCarryNodeIds: Set<string>;
  sessionCarryEdgeIds: Set<string>;
  /** Direct output citations, reference sources, and excerpts consumed by focal node. */
  citedInputNodeIds: Set<string>;
  citedInputEdgeIds: Set<string>;
  /** Downstream nodes & edges reachable along directed outgoing context edges (drift blast radius). */
  driftImpactNodeIds: Set<string>;
  driftImpactEdgeIds: Set<string>;
  /** Union for backwards compatibility with callers expecting nodeIds/edgeIds. */
  nodeIds: Set<string>;
  edgeIds: Set<string>;
}

export interface DraftContextHighlight {
  focalNodeId: string;
  nodeIds: Set<string>;
  edgeIds: Set<string>;
  sessionCarryNodeIds: Set<string>;
  sessionCarryEdgeIds: Set<string>;
  citedInputNodeIds: Set<string>;
  citedInputEdgeIds: Set<string>;
}

const EMPTY_EDGES: readonly WorkbenchEdge[] = Object.freeze([]);
const EMPTY_CARRIED_ANCESTORS: IndexedCarriedSessionAncestors = Object.freeze({
  receipts: [],
  provenances: [],
  nodeIds: [],
});

export interface CanvasContextTopology {
  readonly nodes: readonly WorkbenchNode[];
  readonly edges: readonly WorkbenchEdge[];
  readonly nodeById: ReadonlyMap<string, WorkbenchNode>;

  getNode(nodeId: string): WorkbenchNode | undefined;
  isContextEdge(edge: Pick<WorkbenchEdge, 'data'>): boolean;
  getEdgePassMode(edgeOrId: string | Pick<WorkbenchEdge, 'id' | 'source' | 'target' | 'data'>): ContextPassMode | null;
  getIncomingContextEdges(nodeId: string): readonly WorkbenchEdge[];
  getOutgoingContextEdges(nodeId: string): readonly WorkbenchEdge[];
  getIncomingContextEdge(sourceId: string, targetId: string): WorkbenchEdge | undefined;

  /** Uninterrupted `session-carry` ancestors nearest-first (strictly cuts at `output-citation`; cached per nodeId). */
  getCarriedSessionAncestors(nodeId: string): IndexedCarriedSessionAncestors;

  /** Submission-gate wired source IDs walking upstream only across uninterrupted `session-carry` edges. */
  getWiredReferenceNodeIds(sourceIds: readonly string[], requestId?: string): string[];

  /** True if `sourceId` is already carried via uninterrupted `session-carry` (or excerpt derivation) into `targetId`. */
  hasAncestorContext(sourceId: string, targetId: string): boolean;

  /** Direct + transitive upstream context node IDs (optionally restricted to `session-carry` or all context edges). */
  collectUpstreamNodeIds(
    seedIds: readonly string[],
    options?: { mode?: 'all' | 'session-carry'; excludeIds?: ReadonlySet<string> },
  ): Set<string>;

  /** Transitive downstream node IDs reachable along outgoing context edges (cycle-safe). */
  collectDownstreamNodeIds(seedId: string): Set<string>;

  getSemanticLineagePath(focalNodeId: string | null): SemanticLineagePath;
  getDraftContextHighlight(draftNode: WorkbenchNode | undefined): DraftContextHighlight | null;
}

export function buildCanvasContextTopology(
  nodes: readonly WorkbenchNode[],
  edges: readonly WorkbenchEdge[],
): CanvasContextTopology {
  // Pass 1: O(N) node index (first-wins matches Array.prototype.find).
  const nodeById = new Map<string, WorkbenchNode>();
  for (const node of nodes) {
    if (!nodeById.has(node.id)) {
      nodeById.set(node.id, node);
    }
  }

  // Pass 2: O(E) context adjacency and legacy structural incoming count.
  const incomingByTarget = new Map<string, WorkbenchEdge[]>();
  const outgoingBySource = new Map<string, WorkbenchEdge[]>();
  const thoughtStructuralCountByTarget = new Map<string, number>();
  const contextEdges: WorkbenchEdge[] = [];
  const passModeByEdgeRef = new WeakMap<object, ContextPassMode | null>();
  const passModeByEdgeId = new Map<string, ContextPassMode | null>();

  for (const edge of edges) {
    if (!isContextEdge(edge)) {
      passModeByEdgeRef.set(edge, null);
      if (edge.id) {
        passModeByEdgeId.set(edge.id, null);
      }
      continue;
    }

    contextEdges.push(edge);
    let incomingList = incomingByTarget.get(edge.target);
    if (!incomingList) {
      incomingList = [];
      incomingByTarget.set(edge.target, incomingList);
    }
    incomingList.push(edge);

    let outgoingList = outgoingBySource.get(edge.source);
    if (!outgoingList) {
      outgoingList = [];
      outgoingBySource.set(edge.source, outgoingList);
    }
    outgoingList.push(edge);

    if (
      edge.data.isCrossLink !== true
      && edge.data.isUsedReference !== true
      && !edge.data.usedRefKind
      && edge.data.contextPassMode !== 'output-citation'
    ) {
      const src = nodeById.get(edge.source);
      if (!(src && (isContentKind(src.data.kind) || Boolean(src.data.researchExcerpt)))) {
        thoughtStructuralCountByTarget.set(
          edge.target,
          (thoughtStructuralCountByTarget.get(edge.target) ?? 0) + 1,
        );
      }
    }
  }

  // Pass 3: O(E) per-edge pass-mode resolution in O(1) per edge.
  for (const edge of contextEdges) {
    const sourceNode = nodeById.get(edge.source);
    let mode: ContextPassMode;
    if (sourceNode && (isContentKind(sourceNode.data.kind) || Boolean(sourceNode.data.researchExcerpt))) {
      mode = 'output-citation';
    } else if (edge.data.contextPassMode === 'session-carry' || edge.data.contextPassMode === 'output-citation') {
      mode = edge.data.contextPassMode;
    } else if (edge.data.isCrossLink === true || edge.data.isUsedReference === true || Boolean(edge.data.usedRefKind)) {
      mode = 'output-citation';
    } else {
      const targetNode = nodeById.get(edge.target);
      const draft = targetNode?.data.questionDraft;
      if (draft && !targetNode?.data.canvasExecution && !targetNode?.data.researchDelivery) {
        const isPeerFanIn = draft.intent === 'fan-in' && !draft.branchParentNodeId;
        if (isPeerFanIn) {
          mode = 'output-citation';
        } else {
          const primaryParentId = draft.branchParentNodeId
            ?? (draft.sourceNodeIds.length === 1 ? draft.sourceNodeIds[0] : undefined);
          mode = primaryParentId && edge.source === primaryParentId
            ? (draft.contextPassMode ?? 'session-carry')
            : 'output-citation';
        }
      } else {
        mode = (thoughtStructuralCountByTarget.get(edge.target) ?? 0) > 1
          ? 'output-citation'
          : 'session-carry';
      }
    }

    passModeByEdgeRef.set(edge, mode);
    if (edge.id) {
      passModeByEdgeId.set(edge.id, mode);
    }
  }

  const getIncomingContextEdges = (nodeId: string): readonly WorkbenchEdge[] =>
    incomingByTarget.get(nodeId) ?? EMPTY_EDGES;

  const getOutgoingContextEdges = (nodeId: string): readonly WorkbenchEdge[] =>
    outgoingBySource.get(nodeId) ?? EMPTY_EDGES;

  const getEdgePassMode = (
    edgeOrId: string | Pick<WorkbenchEdge, 'id' | 'source' | 'target' | 'data'>,
  ): ContextPassMode | null => {
    if (typeof edgeOrId === 'string') {
      return passModeByEdgeId.get(edgeOrId) ?? null;
    }
    const byRef = passModeByEdgeRef.get(edgeOrId);
    if (byRef !== undefined) return byRef;
    if (edgeOrId.id && passModeByEdgeId.has(edgeOrId.id)) {
      return passModeByEdgeId.get(edgeOrId.id) ?? null;
    }
    return resolveEdgeContextPassMode(edgeOrId, nodes, edges);
  };

  const getIncomingContextEdge = (sourceId: string, targetId: string): WorkbenchEdge | undefined =>
    getIncomingContextEdges(targetId).find(edge => edge.source === sourceId);

  const carriedAncestorsCache = new Map<string, IndexedCarriedSessionAncestors>();

  const getCarriedSessionAncestors = (nodeId: string): IndexedCarriedSessionAncestors => {
    if (!nodeId) return EMPTY_CARRIED_ANCESTORS;
    const cached = carriedAncestorsCache.get(nodeId);
    if (cached) return cached;

    const receipts: TurnToolReadReceipt[] = [];
    const provenances: TurnProvenanceSnapshot[] = [];
    const nodeIds: string[] = [];
    const visited = new Set<string>([nodeId]);
    const queue: string[] = [nodeId];

    while (queue.length > 0) {
      const currentId = queue.shift()!;
      const incoming = getIncomingContextEdges(currentId);
      const nextParentIds: string[] = [];

      if (incoming.length > 0) {
        for (const edge of incoming) {
          if (getEdgePassMode(edge) === 'session-carry') {
            nextParentIds.push(edge.source);
          }
        }
      } else {
        const currentNode = nodeById.get(currentId);
        const prov = currentNode?.data.turnProvenance;
        if (
          prov?.carryParentNodeId
          && (prov.strategyKind === 'continue' || prov.strategyKind === 'fork')
        ) {
          nextParentIds.push(prov.carryParentNodeId);
        }
      }

      for (const parentId of nextParentIds) {
        if (!parentId || visited.has(parentId)) continue;
        visited.add(parentId);
        const parentNode = nodeById.get(parentId);
        if (!parentNode) continue;
        nodeIds.push(parentId);
        if (parentNode.data.toolReadReceipt) {
          receipts.push(parentNode.data.toolReadReceipt);
        }
        if (parentNode.data.turnProvenance) {
          provenances.push(parentNode.data.turnProvenance);
        }
        queue.push(parentId);
      }
    }

    const result: IndexedCarriedSessionAncestors = { receipts, provenances, nodeIds };
    carriedAncestorsCache.set(nodeId, result);
    return result;
  };

  const getWiredReferenceNodeIds = (sourceIds: readonly string[], requestId?: string): string[] => {
    const ordered: string[] = [];
    const seen = new Set<string>(requestId ? [requestId] : []);

    const visit = (id: string, canTraverseUpstream: boolean) => {
      if (!id || seen.has(id)) return;
      seen.add(id);
      const node = nodeById.get(id);
      if (!node || node.data.archived || node.data.kind === 'frame' || node.data.canvasResearchView !== undefined) return;
      ordered.push(id);
      if (!canTraverseUpstream) return;
      for (const edge of getIncomingContextEdges(id)) {
        if (seen.has(edge.source)) continue;
        if (getEdgePassMode(edge) === 'session-carry') {
          visit(edge.source, true);
        }
      }
    };

    for (const id of sourceIds) {
      if (!id || seen.has(id)) continue;
      const directEdge = requestId ? getIncomingContextEdge(id, requestId) : undefined;
      const directNode = nodeById.get(id);
      const directMode = directEdge
        ? getEdgePassMode(directEdge)
        : (sourceIds.length === 1 && directNode && !isContentKind(directNode.data.kind) && !directNode.data.researchExcerpt
          ? 'session-carry'
          : 'output-citation');
      visit(id, directMode === 'session-carry');
    }
    return ordered;
  };

  const hasAncestorContext = (sourceId: string, targetId: string): boolean => {
    if (sourceId === targetId) return true;
    const seen = new Set<string>([targetId]);
    const queue = [targetId];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const edge of getIncomingContextEdges(cur)) {
        if (seen.has(edge.source)) continue;
        if (getEdgePassMode(edge) !== 'session-carry') continue;
        if (edge.source === sourceId) return true;
        seen.add(edge.source);
        queue.push(edge.source);
      }
      const node = nodeById.get(cur);
      const excerptSrc = (node?.data.researchExcerpt as { sourceNodeId?: unknown } | undefined)?.sourceNodeId;
      if (typeof excerptSrc === 'string' && !seen.has(excerptSrc)) {
        if (excerptSrc === sourceId) return true;
        seen.add(excerptSrc);
        queue.push(excerptSrc);
      }
    }
    return false;
  };

  const walkSessionCarryChain = (
    focalNodeId: string,
    initialCarryNodeIds: readonly string[],
    outNodeIds: Set<string>,
    outEdgeIds?: Set<string>,
  ): void => {
    const queue = [...initialCarryNodeIds];
    const visited = new Set<string>([focalNodeId, ...initialCarryNodeIds]);
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const edge of getIncomingContextEdges(current)) {
        if (getEdgePassMode(edge) !== 'session-carry') continue;
        outEdgeIds?.add(edge.id);
        if (edge.source !== focalNodeId) {
          outNodeIds.add(edge.source);
        }
        if (!visited.has(edge.source)) {
          visited.add(edge.source);
          queue.push(edge.source);
        }
      }
    }
  };

  const isDerivationContextEdge = (edge: WorkbenchEdge): boolean => {
    if (edge.data?.kind === 'derivation') return true;
    const target = nodeById.get(edge.target);
    const excerpt = target?.data.researchExcerpt as { sourceNodeId?: unknown } | undefined;
    return typeof excerpt?.sourceNodeId === 'string' && excerpt.sourceNodeId === edge.source;
  };

  const collectExcerptDerivationInput = (
    excerptNodeId: string,
    focalNodeId: string,
    citedInputNodeIds: Set<string>,
    citedInputEdgeIds?: Set<string>,
  ): void => {
    const excerptNode = nodeById.get(excerptNodeId);
    if (!excerptNode?.data.researchExcerpt) return;
    for (const edge of getIncomingContextEdges(excerptNodeId)) {
      if (!isDerivationContextEdge(edge)) continue;
      if (getEdgePassMode(edge) === null) continue;
      citedInputEdgeIds?.add(edge.id);
      if (edge.source !== focalNodeId) {
        citedInputNodeIds.add(edge.source);
      }
    }
  };

  const collectUpstreamNodeIds = (
    seedIds: readonly string[],
    options: { mode?: 'all' | 'session-carry'; excludeIds?: ReadonlySet<string> } = {},
  ): Set<string> => {
    const modeFilter = options.mode ?? 'all';
    const excludeIds = options.excludeIds;
    const result = new Set<string>();
    const visited = new Set<string>(seedIds);
    const queue = [...seedIds];

    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const edge of getIncomingContextEdges(current)) {
        if (excludeIds?.has(edge.source)) continue;
        const edgeMode = getEdgePassMode(edge);
        if (edgeMode === null) continue;
        if (modeFilter === 'session-carry' && edgeMode !== 'session-carry') continue;
        result.add(edge.source);
        if (!visited.has(edge.source)) {
          visited.add(edge.source);
          queue.push(edge.source);
        }
      }
    }
    return result;
  };

  const collectDownstreamNodeIds = (seedId: string): Set<string> => {
    const result = new Set<string>();
    if (!seedId) return result;
    const visited = new Set<string>([seedId]);
    const queue = [seedId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const edge of getOutgoingContextEdges(current)) {
        if (getEdgePassMode(edge) === null) continue;
        if (edge.target !== seedId) {
          result.add(edge.target);
        }
        if (!visited.has(edge.target)) {
          visited.add(edge.target);
          queue.push(edge.target);
        }
      }
    }
    return result;
  };

  const semanticLineageCache = new Map<string, SemanticLineagePath>();

  const getSemanticLineagePath = (focalNodeId: string | null): SemanticLineagePath => {
    if (!focalNodeId) {
      return {
        focalNodeId: null,
        sessionCarryNodeIds: new Set<string>(),
        sessionCarryEdgeIds: new Set<string>(),
        citedInputNodeIds: new Set<string>(),
        citedInputEdgeIds: new Set<string>(),
        driftImpactNodeIds: new Set<string>(),
        driftImpactEdgeIds: new Set<string>(),
        nodeIds: new Set<string>(),
        edgeIds: new Set<string>(),
      };
    }

    const cached = semanticLineageCache.get(focalNodeId);
    if (cached) return cached;

    const sessionCarryNodeIds = new Set<string>();
    const sessionCarryEdgeIds = new Set<string>();
    const citedInputNodeIds = new Set<string>();
    const citedInputEdgeIds = new Set<string>();
    const driftImpactNodeIds = new Set<string>();
    const driftImpactEdgeIds = new Set<string>();
    const nodeIds = new Set<string>([focalNodeId]);
    const edgeIds = new Set<string>();
    const carrySeeds: string[] = [];

    for (const edge of getIncomingContextEdges(focalNodeId)) {
      const mode = getEdgePassMode(edge);
      if (mode === null) continue;
      if (mode === 'session-carry') {
        sessionCarryEdgeIds.add(edge.id);
        if (edge.source !== focalNodeId) {
          sessionCarryNodeIds.add(edge.source);
          carrySeeds.push(edge.source);
        }
      } else {
        citedInputEdgeIds.add(edge.id);
        if (edge.source !== focalNodeId) {
          citedInputNodeIds.add(edge.source);
          collectExcerptDerivationInput(edge.source, focalNodeId, citedInputNodeIds, citedInputEdgeIds);
        }
      }
    }

    walkSessionCarryChain(focalNodeId, carrySeeds, sessionCarryNodeIds, sessionCarryEdgeIds);

    const downQueue = [focalNodeId];
    const downVisited = new Set<string>([focalNodeId]);
    while (downQueue.length > 0) {
      const current = downQueue.shift()!;
      for (const edge of getOutgoingContextEdges(current)) {
        if (getEdgePassMode(edge) === null) continue;
        driftImpactEdgeIds.add(edge.id);
        if (edge.target !== focalNodeId) {
          driftImpactNodeIds.add(edge.target);
        }
        if (!downVisited.has(edge.target)) {
          downVisited.add(edge.target);
          downQueue.push(edge.target);
        }
      }
    }

    for (const id of sessionCarryNodeIds) nodeIds.add(id);
    for (const id of citedInputNodeIds) nodeIds.add(id);
    for (const id of driftImpactNodeIds) nodeIds.add(id);

    for (const id of sessionCarryEdgeIds) edgeIds.add(id);
    for (const id of citedInputEdgeIds) edgeIds.add(id);
    for (const id of driftImpactEdgeIds) edgeIds.add(id);

    const result: SemanticLineagePath = {
      focalNodeId,
      sessionCarryNodeIds,
      sessionCarryEdgeIds,
      citedInputNodeIds,
      citedInputEdgeIds,
      driftImpactNodeIds,
      driftImpactEdgeIds,
      nodeIds,
      edgeIds,
    };
    semanticLineageCache.set(focalNodeId, result);
    return result;
  };

  const getDraftContextHighlight = (draftNode: WorkbenchNode | undefined): DraftContextHighlight | null => {
    if (
      !draftNode
      || !draftNode.data.questionDraft
      || draftNode.data.canvasExecution
      || (draftNode.data.dshTurnState && draftNode.data.dshTurnState !== 'draft')
    ) {
      return null;
    }
    const draft = draftNode.data.questionDraft;
    if (draft.sourceNodeIds.length === 0) return null;

    const sessionCarryNodeIds = new Set<string>();
    const sessionCarryEdgeIds = new Set<string>();
    const citedInputNodeIds = new Set<string>();
    const citedInputEdgeIds = new Set<string>();
    const nodeIds = new Set<string>([draftNode.id]);
    const edgeIds = new Set<string>();
    const carrySeeds: string[] = [];

    for (const sourceId of draft.sourceNodeIds) {
      if (!sourceId || sourceId === draftNode.id) continue;
      const directEdge = getIncomingContextEdge(sourceId, draftNode.id);
      const sourceNode = nodeById.get(sourceId);
      const fallbackCarry = !directEdge
        && sourceNode
        && !isContentKind(sourceNode.data.kind)
        && !sourceNode.data.researchExcerpt
        && (draft.branchParentNodeId === sourceId || (draft.sourceNodeIds.length === 1 && draft.intent !== 'fan-in'))
        && draft.contextPassMode !== 'output-citation';
      const mode = directEdge
        ? getEdgePassMode(directEdge)
        : (fallbackCarry ? 'session-carry' : 'output-citation');

      if (mode === 'session-carry') {
        sessionCarryNodeIds.add(sourceId);
        if (directEdge) sessionCarryEdgeIds.add(directEdge.id);
        carrySeeds.push(sourceId);
      } else {
        citedInputNodeIds.add(sourceId);
        if (directEdge) citedInputEdgeIds.add(directEdge.id);
        collectExcerptDerivationInput(sourceId, draftNode.id, citedInputNodeIds, citedInputEdgeIds);
      }
    }

    walkSessionCarryChain(draftNode.id, carrySeeds, sessionCarryNodeIds, sessionCarryEdgeIds);

    for (const id of sessionCarryNodeIds) nodeIds.add(id);
    for (const id of citedInputNodeIds) nodeIds.add(id);
    for (const id of sessionCarryEdgeIds) edgeIds.add(id);
    for (const id of citedInputEdgeIds) edgeIds.add(id);

    return {
      focalNodeId: draftNode.id,
      nodeIds,
      edgeIds,
      sessionCarryNodeIds,
      sessionCarryEdgeIds,
      citedInputNodeIds,
      citedInputEdgeIds,
    };
  };

  return {
    nodes,
    edges,
    nodeById,
    getNode: (nodeId: string) => nodeById.get(nodeId),
    isContextEdge,
    getEdgePassMode,
    getIncomingContextEdges,
    getOutgoingContextEdges,
    getIncomingContextEdge,
    getCarriedSessionAncestors,
    getWiredReferenceNodeIds,
    hasAncestorContext,
    collectUpstreamNodeIds,
    collectDownstreamNodeIds,
    getSemanticLineagePath,
    getDraftContextHighlight,
  };
}

export interface DeriveNodeDisplayTitleOptions {
  fallback?: string;
  maxLength?: number;
  includeResponse?: boolean;
  stripNoteSyntax?: boolean;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function oneLineDisplayAnchor(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const firstLine = raw
    .split(/\r?\n/)
    .map(line => line.replace(/^#+\s*/, '').trim())
    .find(Boolean);
  if (!firstLine) return undefined;
  if (maxLen > 1 && firstLine.length > maxLen) {
    return `${firstLine.slice(0, maxLen - 1)}…`;
  }
  return firstLine;
}

function readResearchFileTitleName(researchFile: unknown): string | undefined {
  const pdf = readLocalPdfReference(researchFile);
  if (pdf) return nonEmptyString(pdf.name);
  const rf = readResearchFileReference(researchFile);
  if (rf) return nonEmptyString(rf.name);
  if (researchFile && typeof researchFile === 'object') {
    const raw = researchFile as { version?: unknown; kind?: unknown; name?: unknown };
    if (raw.version === 1 && raw.kind === 'local-folder') return nonEmptyString(raw.name);
  }
  return undefined;
}

function workspaceBasename(workspacePath: unknown): string | undefined {
  const clean = nonEmptyString(workspacePath);
  if (!clean) return undefined;
  return nonEmptyString(clean.split('/').pop());
}

/**
 * Single canonical node display-title derivation across provenance snapshots, Premise Drift,
 * wire reading, and pre-submission Reference Source gates.
 */
export function deriveNodeDisplayTitle(
  node: Pick<WorkbenchNode, 'id' | 'data'> | undefined,
  options: DeriveNodeDisplayTitleOptions = {},
): string {
  if (!node) return options.fallback ?? '';
  const maxLen = options.maxLength ?? 120;
  const fallback = options.fallback ?? node.id;

  const semanticTitle = nodeDisplayTitle(node.data);
  if (semanticTitle !== null) {
    return oneLineDisplayAnchor(semanticTitle, maxLen) ?? fallback;
  }

  if (node.data.kind === 'file') {
    const preview = node.data.materialPreview as { title?: unknown } | undefined;
    return (
      nonEmptyString(preview?.title)
      ?? readResearchFileTitleName(node.data.researchFile)
      ?? nonEmptyString(node.data.attachmentNames?.[0])
      ?? oneLineDisplayAnchor(node.data.question, maxLen)
      ?? workspaceBasename(node.data.workspacePath)
      ?? oneLineDisplayAnchor(node.data.summary, maxLen)
      ?? fallback
    );
  }

  if (node.data.kind === 'link') {
    return (
      nonEmptyString(node.data.linkTitle)
      ?? nonEmptyString(node.data.linkUrl)
      ?? oneLineDisplayAnchor(node.data.question, maxLen)
      ?? oneLineDisplayAnchor(node.data.summary, maxLen)
      ?? fallback
    );
  }

  return (
    oneLineDisplayAnchor(node.data.question, maxLen)
    ?? (options.stripNoteSyntax && typeof node.data.question === 'string'
      ? oneLineDisplayAnchor(noteText(node.data.question), maxLen)
      : undefined)
    ?? oneLineDisplayAnchor(node.data.summary, maxLen)
    ?? (options.includeResponse ? oneLineDisplayAnchor(node.data.response, maxLen) : undefined)
    ?? fallback
  );
}
