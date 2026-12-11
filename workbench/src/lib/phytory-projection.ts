/**
 * Deterministic dual-layer canvas projection engine (Spec #33, ADR-0001 & ADR-0003).
 *
 * Strictly separates:
 *   - Thought Nodes & Thought Edges (canvas-owned free exploration)
 *   - Work-Item Projection Nodes, Spatial Region Frames & Work-Item Dependency Edges
 *     (projected deterministically from `.phytory/` Markdown truth; only layout/collapse
 *     overrides live in the canvas project snapshot)
 *   - Non-blocking Provenance Reference Edges (connecting Thought Nodes -> promoted Work Items)
 */
import type {
  CollaborationArtifactRecord,
  PhytoryWorkspaceSnapshot,
  WorkItemRecord,
} from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { METHODOLOGY_TRUTH_SKILL_NAMES } from '../../../packages/workbench-protocols/src/phytory-skills-catalog.mjs';
import {
  isFrameNode,
  nodeCenter,
  nodeRect,
  NODE_WIDTH,
} from './graph.ts';
import type {
  PhytoryRegionFrameMeta,
  WorkbenchEdge,
  WorkbenchNode,
  WorkbenchNodeData,
  WorkItemProjectionPayload,
} from './model.ts';

export const WORK_ITEM_CARD_WIDTH = NODE_WIDTH; // Fixed 408px card invariant
export const WORK_ITEM_COLUMN_GAP = 96;
export const WORK_ITEM_COLUMN_STEP = WORK_ITEM_CARD_WIDTH + WORK_ITEM_COLUMN_GAP; // 504px
/** High-density map & spec vertical spacing invariant: >= 370px prevents card overlap. */
export const WORK_ITEM_VERTICAL_STEP = 380;
export const WORK_ITEM_FRAME_PADDING_X = 36;
export const WORK_ITEM_FRAME_HEADER_HEIGHT = 128;
export const WORK_ITEM_FRAME_FOOTER_HEIGHT = 48;
export const WORK_ITEM_FRAME_GAP_Y = 72;

export const WORK_ITEM_NODE_PREFIX = 'work-item:';
export const WORK_ITEM_FRAME_PREFIX = 'work-frame:';
export const WORK_ITEM_PARSE_ERROR_PREFIX = 'work-error:';
export const WORK_ITEM_ARTIFACT_PIN_PREFIX = 'work-artifact:';
export const WORK_DEPENDENCY_EDGE_PREFIX = 'work-dep:';

export type CanvasLens = 'frontier' | 'all';

export const METHODOLOGY_TRUTH_COMMANDS: ReadonlySet<string> = new Set([
  'init-workspace',
  'handoff',
  ...METHODOLOGY_TRUTH_SKILL_NAMES,
]);

export function workItemNodeId(workItemId: string): string {
  return `${WORK_ITEM_NODE_PREFIX}${workItemId}`;
}

export function phytoryRegionFrameId(kind: PhytoryRegionFrameMeta['kind'], slug: string): string {
  return `${WORK_ITEM_FRAME_PREFIX}${kind}:${slug}`;
}

export function parseErrorNodeId(relativePath: string): string {
  return `${WORK_ITEM_PARSE_ERROR_PREFIX}${relativePath}`;
}

export function pinnedArtifactNodeId(relativePath: string): string {
  return `${WORK_ITEM_ARTIFACT_PIN_PREFIX}${relativePath}`;
}

export function isWorkItemProjectionNode(node: WorkbenchNode): boolean {
  return Boolean(node.data.workItemId || node.data.workItemProjection || node.data.workItemParseError);
}

export function isPhytoryRegionFrame(node: WorkbenchNode): boolean {
  return node.data.kind === 'frame' && Boolean(node.data.phytoryRegionId || node.data.phytoryRegion);
}

export function isPinnedArtifactNode(node: WorkbenchNode): boolean {
  return Boolean(node.data.phytoryPinnedArtifactPath || node.data.phytoryPinnedArtifact);
}

export function isWorkDependencyEdge(edge: WorkbenchEdge): boolean {
  return edge.data.edgeRole === 'dependency';
}

export function isProvenanceEdge(edge: WorkbenchEdge): boolean {
  return edge.data.edgeRole === 'provenance';
}

function emptyBaseData(kind: WorkbenchNodeData['kind'], isCollapsed = false): WorkbenchNodeData {
  return {
    kind,
    question: '',
    response: '',
    summary: '',
    topic: '',
    isCollapsed,
    archived: false,
    tokenCount: 0,
    branchContext: '',
    evidence: null,
    evidenceSummary: '',
    instruction: '',
    linkUrl: '',
    linkTitle: '',
    attachmentNames: [],
    frameColor: 'gray',
    frameCarry: true,
    highlights: [],
    highlightCount: 0,
    isRoot: false,
    isBranch: false,
    isEvaluator: false,
    importSource: false,
  };
}

function computeTopologicalColumns(items: WorkItemRecord[]): Map<string, number> {
  const ids = new Set(items.map(item => item.id));
  const cols = new Map<string, number>();
  for (const item of items) cols.set(item.id, 0);

  for (let pass = 0; pass < items.length + 2; pass += 1) {
    let changed = false;
    for (const item of items) {
      const localBlockers = item.blockedBy.filter(blockerId => ids.has(blockerId));
      if (localBlockers.length === 0) continue;
      const targetCol = Math.max(...localBlockers.map(id => cols.get(id) ?? 0)) + 1;
      if ((cols.get(item.id) ?? 0) < targetCol) {
        cols.set(item.id, targetCol);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return cols;
}

function layoutRegionChildren(
  items: WorkItemRecord[],
  originX: number,
  originY: number,
): {
  positions: Map<string, { x: number; y: number }>;
  width: number;
  height: number;
} {
  const positions = new Map<string, { x: number; y: number }>();
  if (items.length === 0) {
    return {
      positions,
      width: WORK_ITEM_CARD_WIDTH + WORK_ITEM_FRAME_PADDING_X * 2,
      height: WORK_ITEM_FRAME_HEADER_HEIGHT + 160,
    };
  }

  const cols = computeTopologicalColumns(items);
  const byCol = new Map<number, WorkItemRecord[]>();
  let maxCol = 0;
  for (const item of items) {
    const col = cols.get(item.id) ?? 0;
    maxCol = Math.max(maxCol, col);
    const list = byCol.get(col) ?? [];
    list.push(item);
    byCol.set(col, list);
  }

  let maxRows = 1;
  for (let col = 0; col <= maxCol; col += 1) {
    const list = byCol.get(col) ?? [];
    list.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
    maxRows = Math.max(maxRows, list.length);
    list.forEach((item, rowIndex) => {
      positions.set(item.id, {
        x: originX + WORK_ITEM_FRAME_PADDING_X + col * WORK_ITEM_COLUMN_STEP,
        y: originY + WORK_ITEM_FRAME_HEADER_HEIGHT + rowIndex * WORK_ITEM_VERTICAL_STEP,
      });
    });
  }

  const width = WORK_ITEM_FRAME_PADDING_X * 2 + (maxCol + 1) * WORK_ITEM_CARD_WIDTH + maxCol * WORK_ITEM_COLUMN_GAP;
  const height = WORK_ITEM_FRAME_HEADER_HEIGHT
    + (maxRows - 1) * WORK_ITEM_VERTICAL_STEP
    + 280
    + WORK_ITEM_FRAME_FOOTER_HEIGHT;
  return { positions, width, height };
}

function frameColorForRegion(kind: PhytoryRegionFrameMeta['kind']): string {
  if (kind === 'effort') return 'purple';
  if (kind === 'spec') return 'blue';
  if (kind === 'triage') return 'amber';
  return 'rose';
}

export interface MergeWorkItemProjectionResult {
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
}

export interface MergeWorkItemProjectionOptions {
  hiddenWorkItemIds?: ReadonlySet<string>;
}

/**
 * Deterministically merge a local `.phytory/` workspace snapshot with the canvas's
 * Thought Nodes, Thought Edges, Provenance Edges, and saved per-canvas layout overrides.
 */
export function mergeWorkItemProjection(
  canvasNodes: WorkbenchNode[],
  canvasEdges: WorkbenchEdge[],
  snapshot: PhytoryWorkspaceSnapshot | null,
  options?: MergeWorkItemProjectionOptions,
): MergeWorkItemProjectionResult {
  const hiddenSet = options?.hiddenWorkItemIds ?? new Set<string>();
  // Preserve thought nodes and pinned artifact anchors
  const thoughtNodes = canvasNodes.filter(node =>
    !isWorkItemProjectionNode(node)
    && !isPhytoryRegionFrame(node)
    && !isPinnedArtifactNode(node),
  );

  // Saved layout overrides keyed by node id (only coordinates, dimensions, collapse state)
  const savedNodeMap = new Map<string, WorkbenchNode>();
  for (const node of canvasNodes) {
    if (isWorkItemProjectionNode(node) || isPhytoryRegionFrame(node) || isPinnedArtifactNode(node)) {
      savedNodeMap.set(node.id, node);
    }
  }

  if (!snapshot || !snapshot.initialized) {
    // Keep only pure thought nodes & thought edges when workspace is unbound/uninitialized.
    const validIds = new Set(thoughtNodes.map(n => n.id));
    const keptEdges = canvasEdges.filter(edge =>
      !isWorkDependencyEdge(edge)
      && validIds.has(edge.source)
      && validIds.has(edge.target),
    );
    return { nodes: thoughtNodes, edges: keptEdges };
  }

  const frontierSet = new Set(snapshot.frontierIds);
  const attentionSet = new Set(snapshot.attentionIds);
  const recoverableSet = new Set(snapshot.recoverableIds);
  const artifactsByWorkItem = new Map<string, CollaborationArtifactRecord[]>();
  const artifactsByPath = new Map<string, CollaborationArtifactRecord>();

  for (const art of snapshot.artifacts) {
    artifactsByPath.set(art.relativePath, art);
    for (const id of art.workItemIds) {
      const list = artifactsByWorkItem.get(id) ?? [];
      list.push(art);
      artifactsByWorkItem.set(id, list);
    }
  }

  // Anchor projected spatial regions cleanly to the right of existing thought nodes (or x=60 if empty)
  let baseOriginX = 60;
  if (thoughtNodes.length > 0) {
    const rightmostThought = Math.max(...thoughtNodes.map(node => nodeRect(node).x + nodeRect(node).width));
    baseOriginX = Math.max(60, Math.round(rightmostThought + 120));
  }

  const projectedFrames: WorkbenchNode[] = [];
  const projectedItems: WorkbenchNode[] = [];
  const projectedIds = new Set<string>();
  const placedWorkItemIds = new Set<string>();

  const buildWorkItemNode = (item: WorkItemRecord, defaultPos: { x: number; y: number }): WorkbenchNode => {
    const nodeId = workItemNodeId(item.id);
    const saved = savedNodeMap.get(nodeId);
    const prevAutoPos = saved?.data.workItemAutoPos;
    const isStillAtAutoPos = Boolean(
      saved
      && prevAutoPos
      && saved.position.x === prevAutoPos.x
      && saved.position.y === prevAutoPos.y,
    );
    const position = saved && !isStillAtAutoPos ? { ...saved.position } : defaultPos;
    const blockers = snapshot.blockedMap[item.id] ?? [];
    const payload: WorkItemProjectionPayload = {
      item,
      blockers,
      isBlocked: blockers.length > 0,
      isFrontier: frontierSet.has(item.id),
      isAttention: attentionSet.has(item.id),
      activeLease: snapshot.activeLeases[item.id] ?? null,
      isRecoverable: recoverableSet.has(item.id),
      linkedArtifacts: artifactsByWorkItem.get(item.id) ?? [],
    };
    placedWorkItemIds.add(item.id);
    projectedIds.add(nodeId);
    return {
      id: nodeId,
      position,
      ...(saved?.width !== undefined ? { width: saved.width } : {}),
      ...(saved?.height !== undefined ? { height: saved.height } : {}),
      data: {
        ...emptyBaseData('thought', saved?.data.isCollapsed ?? false),
        archived: saved?.data.archived ?? false,
        question: item.title,
        workItemId: item.id,
        workItemProjection: payload,
        workItemAutoPos: { ...defaultPos },
      },
    };
  };

  const visibleWorkItems = snapshot.workItems.filter(item => !hiddenSet.has(item.id));

  let cursorY = 40;

  // 1. Effort spatial region frames (探索地图) + decision items
  const efforts = visibleWorkItems.filter(item => item.kind === 'effort');
  const decisions = visibleWorkItems.filter(item => item.kind === 'decision');
  const effortSlugs = new Set(efforts.map(e => e.slug));
  for (const decision of decisions) {
    if (decision.parentSlug && !effortSlugs.has(decision.parentSlug)) {
      effortSlugs.add(decision.parentSlug);
    }
  }

  for (const slug of [...effortSlugs].sort()) {
    const effortItem = efforts.find(e => e.slug === slug) ?? null;
    const regionItems = decisions.filter(d => d.parentSlug === slug || (effortItem && d.parentId === effortItem.id));
    const regionId = phytoryRegionFrameId('effort', slug);
    const savedFrame = savedNodeMap.get(regionId);
    const frameOrigin = savedFrame ? savedFrame.position : { x: baseOriginX, y: cursorY };
    const layout = layoutRegionChildren(regionItems, frameOrigin.x, frameOrigin.y);
    const resolvedCount = regionItems.filter(d => d.state === 'resolved').length;
    const frontierCount = regionItems.filter(d => frontierSet.has(d.id)).length;
    const extraPanelsHeight = (effortItem?.fogItems?.length || effortItem?.outOfScopeItems?.length || effortItem?.decisionsSoFar?.length) ? 168 : 0;

    const regionMeta: PhytoryRegionFrameMeta = {
      regionId,
      kind: 'effort',
      slug,
      title: effortItem?.title ?? `探索地图 · ${slug}`,
      workItemId: effortItem?.id ?? null,
      destination: effortItem?.destination ?? null,
      resolvedCount,
      totalCount: regionItems.length,
      frontierCount,
      decisionsSoFar: effortItem?.decisionsSoFar ?? [],
      handedOffSpecs: effortItem?.handedOffSpecs ?? [],
      fogItems: effortItem?.fogItems ?? [],
      outOfScopeItems: effortItem?.outOfScopeItems ?? [],
    };
    projectedIds.add(regionId);
    projectedFrames.push({
      id: regionId,
      position: { ...frameOrigin },
      width: savedFrame?.width ?? layout.width,
      height: savedFrame?.height ?? (layout.height + extraPanelsHeight),
      data: {
        ...emptyBaseData('frame', savedFrame?.data.isCollapsed ?? false),
        archived: savedFrame?.data.archived ?? false,
        question: regionMeta.title,
        frameColor: savedFrame?.data.frameColor ?? frameColorForRegion('effort'),
        frameCarry: savedFrame?.data.frameCarry ?? true,
        phytoryRegionId: regionId,
        phytoryRegion: regionMeta,
      },
    });

    for (const item of regionItems) {
      const pos = layout.positions.get(item.id) ?? { x: frameOrigin.x + WORK_ITEM_FRAME_PADDING_X, y: frameOrigin.y + WORK_ITEM_FRAME_HEADER_HEIGHT };
      projectedItems.push(buildWorkItemNode(item, pos));
    }
    if (!savedFrame) {
      cursorY += layout.height + extraPanelsHeight + WORK_ITEM_FRAME_GAP_Y;
    }
  }

  // 2. Spec spatial region frames (规格) + execution slice items
  const specs = visibleWorkItems.filter(item => item.kind === 'spec');
  const slices = visibleWorkItems.filter(item => item.kind === 'slice');
  const specSlugs = new Set(specs.map(s => s.slug));
  for (const slice of slices) {
    if (slice.parentSlug && !specSlugs.has(slice.parentSlug)) {
      specSlugs.add(slice.parentSlug);
    }
  }

  for (const slug of [...specSlugs].sort()) {
    const specItem = specs.find(s => s.slug === slug) ?? null;
    const regionItems = slices.filter(s => s.parentSlug === slug || (specItem && s.parentId === specItem.id));
    const regionId = phytoryRegionFrameId('spec', slug);
    const savedFrame = savedNodeMap.get(regionId);
    const frameOrigin = savedFrame ? savedFrame.position : { x: baseOriginX, y: cursorY };
    const layout = layoutRegionChildren(regionItems, frameOrigin.x, frameOrigin.y);
    const doneCount = regionItems.filter(s => s.state === 'done').length;
    const frontierCount = regionItems.filter(s => frontierSet.has(s.id)).length;
    const specExtraHeight = regionItems.length === 0 ? 180 : 0;
    const specMinWidth = regionItems.length === 0 ? 540 : layout.width;

    const regionMeta: PhytoryRegionFrameMeta = {
      regionId,
      kind: 'spec',
      slug,
      title: specItem?.title ?? `规格 · ${slug}`,
      workItemId: specItem?.id ?? null,
      specState: specItem?.state ?? 'draft',
      verificationSeam: specItem?.verificationSeam ?? null,
      verificationSeamConfirmed: specItem?.verificationSeamConfirmed ?? (specItem?.state === 'locked'),
      sourceMode: specItem?.sourceMode ?? null,
      sourceEffortId: specItem?.sourceEffortId ?? null,
      sourceEffortSlug: specItem?.sourceEffortSlug ?? null,
      sourceNodeId: specItem?.sourceNodeId ?? null,
      partialSpec: specItem?.partialSpec ?? false,
      resolvedCount: doneCount,
      totalCount: regionItems.length,
      frontierCount,
      fogItems: [],
      outOfScopeItems: [],
    };
    projectedIds.add(regionId);
    const computedWidth = Math.max(layout.width, specMinWidth);
    const computedHeight = layout.height + specExtraHeight;
    projectedFrames.push({
      id: regionId,
      position: { ...frameOrigin },
      width: savedFrame?.width !== undefined ? Math.max(savedFrame.width, computedWidth) : computedWidth,
      height: savedFrame?.height !== undefined ? Math.max(savedFrame.height, computedHeight) : computedHeight,
      data: {
        ...emptyBaseData('frame', savedFrame?.data.isCollapsed ?? false),
        archived: savedFrame?.data.archived ?? false,
        question: regionMeta.title,
        frameColor: savedFrame?.data.frameColor ?? frameColorForRegion('spec'),
        frameCarry: savedFrame?.data.frameCarry ?? true,
        phytoryRegionId: regionId,
        phytoryRegion: regionMeta,
      },
    });

    for (const item of regionItems) {
      const pos = layout.positions.get(item.id) ?? { x: frameOrigin.x + WORK_ITEM_FRAME_PADDING_X, y: frameOrigin.y + WORK_ITEM_FRAME_HEADER_HEIGHT };
      projectedItems.push(buildWorkItemNode(item, pos));
    }
    if (!savedFrame) {
      cursorY += layout.height + specExtraHeight + WORK_ITEM_FRAME_GAP_Y;
    }
  }

  // 3. Lightweight spatial frames for Triage items (接诊单) and Diagnostic Loops (故障诊断环)
  const triageItems = visibleWorkItems.filter(item => item.kind === 'triage');
  if (triageItems.length > 0) {
    const regionId = phytoryRegionFrameId('triage', 'inbox');
    const savedFrame = savedNodeMap.get(regionId);
    const frameOrigin = savedFrame ? savedFrame.position : { x: baseOriginX, y: cursorY };
    const layout = layoutRegionChildren(triageItems, frameOrigin.x, frameOrigin.y);
    const regionMeta: PhytoryRegionFrameMeta = {
      regionId,
      kind: 'triage',
      slug: 'inbox',
      title: '接诊单收件区',
      resolvedCount: triageItems.filter(item => item.state === 'wontfix' || item.triageMeta?.closed === true).length,
      totalCount: triageItems.length,
      frontierCount: triageItems.filter(item =>
        item.triageMeta?.closed !== true && (item.state === 'ready-for-agent' || item.state === 'ready-for-human'),
      ).length,
      fogItems: [],
      outOfScopeItems: [],
    };
    projectedIds.add(regionId);
    projectedFrames.push({
      id: regionId,
      position: { ...frameOrigin },
      width: savedFrame?.width ?? layout.width,
      height: savedFrame?.height ?? layout.height,
      data: {
        ...emptyBaseData('frame', savedFrame?.data.isCollapsed ?? false),
        archived: savedFrame?.data.archived ?? false,
        question: regionMeta.title,
        frameColor: savedFrame?.data.frameColor ?? frameColorForRegion('triage'),
        frameCarry: savedFrame?.data.frameCarry ?? true,
        phytoryRegionId: regionId,
        phytoryRegion: regionMeta,
      },
    });
    for (const item of triageItems) {
      const pos = layout.positions.get(item.id) ?? { x: frameOrigin.x + WORK_ITEM_FRAME_PADDING_X, y: frameOrigin.y + WORK_ITEM_FRAME_HEADER_HEIGHT };
      projectedItems.push(buildWorkItemNode(item, pos));
    }
    if (!savedFrame) {
      cursorY += layout.height + WORK_ITEM_FRAME_GAP_Y;
    }
  }

  const diagnosticItems = visibleWorkItems.filter(item => item.kind === 'diagnostic');
  if (diagnosticItems.length > 0) {
    const regionId = phytoryRegionFrameId('diagnostic', 'loops');
    const savedFrame = savedNodeMap.get(regionId);
    const frameOrigin = savedFrame ? savedFrame.position : { x: baseOriginX, y: cursorY };
    const layout = layoutRegionChildren(diagnosticItems, frameOrigin.x, frameOrigin.y);
    const regionMeta: PhytoryRegionFrameMeta = {
      regionId,
      kind: 'diagnostic',
      slug: 'loops',
      title: '故障诊断环区域',
      resolvedCount: diagnosticItems.filter(item => item.state === 'done').length,
      totalCount: diagnosticItems.length,
      frontierCount: diagnosticItems.filter(item => item.state === 'open').length,
      fogItems: [],
      outOfScopeItems: [],
    };
    projectedIds.add(regionId);
    projectedFrames.push({
      id: regionId,
      position: { ...frameOrigin },
      width: savedFrame?.width ?? layout.width,
      height: savedFrame?.height ?? layout.height,
      data: {
        ...emptyBaseData('frame', savedFrame?.data.isCollapsed ?? false),
        archived: savedFrame?.data.archived ?? false,
        question: regionMeta.title,
        frameColor: savedFrame?.data.frameColor ?? frameColorForRegion('diagnostic'),
        frameCarry: savedFrame?.data.frameCarry ?? true,
        phytoryRegionId: regionId,
        phytoryRegion: regionMeta,
      },
    });
    for (const item of diagnosticItems) {
      const pos = layout.positions.get(item.id) ?? { x: frameOrigin.x + WORK_ITEM_FRAME_PADDING_X, y: frameOrigin.y + WORK_ITEM_FRAME_HEADER_HEIGHT };
      projectedItems.push(buildWorkItemNode(item, pos));
    }
    if (!savedFrame) {
      cursorY += layout.height + WORK_ITEM_FRAME_GAP_Y;
    }
  }

  // 3.5 Detached/ungrouped decisions or slices (e.g., legally dragged out of a parent region frame)
  const detachedItems = visibleWorkItems.filter(item =>
    (item.kind === 'decision' || item.kind === 'slice') && !placedWorkItemIds.has(item.id),
  );
  detachedItems.forEach((item, idx) => {
    const pos = { x: baseOriginX + idx * WORK_ITEM_COLUMN_STEP, y: cursorY };
    projectedItems.push(buildWorkItemNode(item, pos));
  });
  if (detachedItems.length > 0) {
    cursorY += WORK_ITEM_VERTICAL_STEP;
  }

  // 4. Malformed YAML parse-error cards (read-only degraded cards, never overwrite source)
  snapshot.parseErrors.forEach((parseError, idx) => {
    const errId = parseErrorNodeId(parseError.relativePath);
    projectedIds.add(errId);
    const savedErr = savedNodeMap.get(errId);
    projectedItems.push({
      id: errId,
      position: savedErr ? { ...savedErr.position } : { x: baseOriginX + idx * WORK_ITEM_COLUMN_STEP, y: cursorY },
      data: {
        ...emptyBaseData('thought', savedErr?.data.isCollapsed ?? false),
        archived: savedErr?.data.archived ?? false,
        question: `解析异常：${parseError.fileName}`,
        workItemParseError: parseError,
      },
    });
  });

  // 5. Hydrate canvas-pinned collaboration artifacts (view-only pins; never mutate .phytory/)
  const pinnedArtifactNodes: WorkbenchNode[] = [];
  for (const node of canvasNodes) {
    if (!isPinnedArtifactNode(node)) continue;
    const relPath = node.data.phytoryPinnedArtifactPath ?? node.data.phytoryPinnedArtifact?.relativePath;
    if (!relPath) continue;
    const artifact = artifactsByPath.get(relPath);
    if (!artifact) continue;
    projectedIds.add(node.id);
    pinnedArtifactNodes.push({
      ...node,
      data: {
        ...emptyBaseData('file', node.data.isCollapsed),
        archived: node.data.archived ?? false,
        question: artifact.title,
        workspacePath: artifact.relativePath,
        attachmentNames: [artifact.relativePath],
        phytoryPinnedArtifactPath: artifact.relativePath,
        phytoryPinnedArtifact: artifact,
      },
    });
  }

  const allNodes = [
    ...thoughtNodes,
    ...projectedFrames,
    ...projectedItems,
    ...pinnedArtifactNodes,
  ];
  const allNodeIds = new Set(allNodes.map(n => n.id));

  // Keep all Thought Edges & non-blocking Provenance Edges whose endpoints exist
  const keptCanvasEdges = canvasEdges.filter(edge =>
    !isWorkDependencyEdge(edge)
    && allNodeIds.has(edge.source)
    && allNodeIds.has(edge.target),
  );

  // Deterministically project non-blocking provenance edges from source Effort Frame / Thought Node -> Spec Frame
  const existingProvPairs = new Set(
    keptCanvasEdges
      .filter(edge => edge.data.edgeRole === 'provenance')
      .map(edge => `${edge.source}->${edge.target}`),
  );
  const specProvenanceEdges: WorkbenchEdge[] = [];
  for (const specItem of specs) {
    const targetFrameId = phytoryRegionFrameId('spec', specItem.slug);
    if (!allNodeIds.has(targetFrameId)) continue;
    const candidateSources: string[] = [];
    if (specItem.sourceEffortSlug) {
      candidateSources.push(phytoryRegionFrameId('effort', specItem.sourceEffortSlug));
    }
    if (specItem.sourceNodeId) {
      candidateSources.push(specItem.sourceNodeId);
    }
    for (const sourceId of candidateSources) {
      if (!allNodeIds.has(sourceId) || sourceId === targetFrameId) continue;
      const pairKey = `${sourceId}->${targetFrameId}`;
      if (existingProvPairs.has(pairKey)) continue;
      existingProvPairs.add(pairKey);
      specProvenanceEdges.push({
        id: `work-prov:${sourceId}->${targetFrameId}`,
        source: sourceId,
        target: targetFrameId,
        data: {
          edgeRole: 'provenance',
          isCrossLink: true,
          isWatch: false,
        },
      });
    }
  }

  // Project Work-Item Dependency Edges exclusively from `.phytory/` truth
  const workItemsById = new Map(snapshot.workItems.map(item => [item.id, item]));
  const dependencyEdges: WorkbenchEdge[] = [];
  for (const dep of snapshot.dependencyEdges) {
    const srcId = workItemNodeId(dep.from);
    const dstId = workItemNodeId(dep.to);
    if (!allNodeIds.has(srcId) || !allNodeIds.has(dstId)) continue;
    const srcItem = workItemsById.get(dep.from);
    const satisfied = srcItem?.state === 'resolved'
      || srcItem?.state === 'done'
      || (srcItem?.kind === 'spec' && srcItem?.state === 'completed');
    dependencyEdges.push({
      id: `${WORK_DEPENDENCY_EDGE_PREFIX}${dep.from}->${dep.to}`,
      source: srcId,
      target: dstId,
      data: {
        edgeRole: 'dependency',
        dependencySatisfied: satisfied,
        isCrossLink: false,
        isWatch: false,
      },
    });
  }

  return {
    nodes: allNodes,
    edges: [...keptCanvasEdges, ...specProvenanceEdges, ...dependencyEdges],
  };
}

export interface SpotlightResult {
  active: boolean;
  highlightedNodeIds: Set<string>;
  dimmedNodeIds: Set<string>;
  dimmedEdgeIds: Set<string>;
}

/**
 * Compute Frontier Spotlight dimming sets.
 * - Default lens is `'frontier'`: highlights active frontier, attention items, parse errors,
 *   selected node + its direct 1-hop upstream/downstream neighbors, and active spatial frames.
 * - Switching to `'all'` ("全量共存") restores 100% saturation across the whole canvas.
 * - Pure-thought canvases with zero work-item projections are never dimmed.
 */
export function computeSpotlightDimmed(input: {
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
  selectedId: string | null;
  frontierIds: readonly string[];
  attentionIds: readonly string[];
  lens: CanvasLens;
}): SpotlightResult {
  const { nodes, edges, selectedId, frontierIds, attentionIds, lens } = input;
  const hasWorkItems = nodes.some(isWorkItemProjectionNode);
  if (lens === 'all' || !hasWorkItems) {
    return {
      active: false,
      highlightedNodeIds: new Set(nodes.map(n => n.id)),
      dimmedNodeIds: new Set(),
      dimmedEdgeIds: new Set(),
    };
  }

  const highlighted = new Set<string>();
  const frontierSet = new Set(frontierIds);
  const attentionSet = new Set(attentionIds);

  for (const node of nodes) {
    if (node.data.workItemParseError) {
      highlighted.add(node.id);
      continue;
    }
    const wiId = node.data.workItemId ?? node.data.workItemProjection?.item.id;
    if (wiId && (frontierSet.has(wiId) || attentionSet.has(wiId))) {
      highlighted.add(node.id);
    }
  }

  if (selectedId) {
    highlighted.add(selectedId);
    for (const edge of edges) {
      if (edge.source === selectedId) highlighted.add(edge.target);
      if (edge.target === selectedId) highlighted.add(edge.source);
    }
  }

  // Keep any spatial region frame highlighted if it contains a highlighted node or is itself selected
  const nonFrames = nodes.filter(node => !isFrameNode(node));
  for (const node of nodes) {
    if (!isFrameNode(node)) continue;
    if (node.id === selectedId) {
      highlighted.add(node.id);
      continue;
    }
    const frameBox = nodeRect(node);
    const ownsHighlighted = nonFrames.some(child => {
      if (!highlighted.has(child.id)) return false;
      const c = nodeCenter(child);
      return c.x >= frameBox.x && c.x <= frameBox.x + frameBox.width
        && c.y >= frameBox.y && c.y <= frameBox.y + frameBox.height;
    });
    if (ownsHighlighted) highlighted.add(node.id);
  }

  const dimmedNodeIds = new Set<string>();
  for (const node of nodes) {
    if (!highlighted.has(node.id)) dimmedNodeIds.add(node.id);
  }

  const dimmedEdgeIds = new Set<string>();
  for (const edge of edges) {
    if (!highlighted.has(edge.source) || !highlighted.has(edge.target)) {
      dimmedEdgeIds.add(edge.id);
    }
  }

  return {
    active: true,
    highlightedNodeIds: highlighted,
    dimmedNodeIds,
    dimmedEdgeIds,
  };
}

export interface WorkspaceInitGateResult {
  required: boolean;
  command: string | null;
  reason: string | null;
}

/**
 * Workspace binding & initialization gate (Spec #90 / #96):
 * - Unbound canvases block every non-empty submission until bound to a local directory.
 * - Bound canvases without `.phytory/` initialized allow free exploration, `/ask-phytory`,
 *   and non-truth research-action skills, while gating `/init-workspace` and truth-writing
 *   methodology commands (`METHODOLOGY_TRUTH_COMMANDS`).
 * - Bound and initialized canvases allow all submissions.
 */
export function detectWorkspaceInitGateTrigger(
  rawText: string,
  boundWorkspaceId?: string,
  workspaceInitialized = false,
): WorkspaceInitGateResult {
  const trimmed = rawText.trim();
  if (!trimmed) return { required: false, command: null, reason: null };

  const match = /^\/([a-z0-9-]+)(?:\s|$)/i.exec(trimmed);
  const command = match ? match[1].toLowerCase() : null;

  if (!boundWorkspaceId) {
    if (command === 'init-workspace') {
      return {
        required: true,
        command,
        reason: '请先绑定本地工作区目录并初始化 .phytory/，再开始结构化工作项协作。',
      };
    }
    if (command && METHODOLOGY_TRUTH_COMMANDS.has(command)) {
      return {
        required: true,
        command,
        reason: `/${command} 会读写本地 .phytory/ 真源。请先为当前画布绑定本地工作区目录并完成初始化。`,
      };
    }
    if (command) {
      return {
        required: true,
        command,
        reason: `当前画布尚未绑定本地工作区目录。请先绑定工作区目录，再发送 /${command}。`,
      };
    }
    return {
      required: true,
      command: null,
      reason: '当前画布尚未绑定本地工作区目录。请先绑定工作区目录，再发送提问。',
    };
  }

  if (workspaceInitialized) {
    return { required: false, command, reason: null };
  }

  if (!command) {
    return { required: false, command: null, reason: null };
  }

  if (command === 'init-workspace') {
    return {
      required: true,
      command,
      reason: '当前工作区尚未初始化 .phytory/ 目录结构，初始化后即可启用本地 Markdown 真源与画布投影。',
    };
  }

  if (!METHODOLOGY_TRUTH_COMMANDS.has(command)) {
    return { required: false, command, reason: null };
  }

  return {
    required: true,
    command,
    reason: `/${command} 需要已初始化的 .phytory/ 目录结构。点击确认即可在当前工作区创建目录与 .gitignore。`,
  };
}
