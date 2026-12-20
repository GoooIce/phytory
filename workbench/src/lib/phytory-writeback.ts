/**
 * Deep Work-Item Canvas Writeback module (Ticket #36, ADR-0027, ADR-0028, #262):
 * - Pure state machine & validators:
 *   - Bidirectional dependency edge add/remove planning with cycle detection
 *   - Legal frame drag-in/out & cross-type drop rejection
 *   - Non-destructive explicit promotion draft & provenance edge builders
 *   - 3-tier work-item delete boundary confirmation planner
 *   - `etag` conflict state & deterministic line diff computation
 * - Guarded thought-draft & provenance-edge spawners (absorbed from `phytory-draft-spawn.ts`)
 * - Standalone `createWorkItemCanvasWritebackController` built over `transactGraph` +
 *   `WorkspaceBindingCoordinator` (zero global `useWorkbench` dependency).
 */
import {
  detectDependencyCycle,
  type CollaborationArtifactRecord,
  type PhytoryWorkspaceSnapshot,
  type WorkItemKind,
  type WorkItemState,
} from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import {
  canWriteGraph,
  type GraphTransactionPatch,
  type GraphTransactionRecipe,
  type GraphTransactionStateSlice,
  type GraphWriteExpectation,
  type GraphWriteResult,
} from './canvas-graph-transaction.ts';
import {
  addWorkspaceViaNativePicker,
  inheritedCanvasWorkspace,
  rememberCanvasWorkspace,
  type AddWorkspaceViaNativePickerResult,
} from './canvas-workspace-selection.ts';
import { NODE_WIDTH, nodeCenter, nodeRect } from './graph.ts';
import type { StorageLike } from './host-environment-port.ts';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';
import {
  isPhytoryRegionFrame,
  isPinnedArtifactNode,
  isWorkDependencyEdge,
  isWorkItemProjectionNode,
  mergeWorkItemProjection,
  phytoryRegionFrameId,
  pinnedArtifactNodeId,
  workItemNodeId,
} from './phytory-projection.ts';
import {
  createPhytoryContextPointer,
  createPhytoryWorkItem,
  deletePhytoryWorkItem,
  fetchPhytorySnapshot,
  updatePhytoryWorkItem,
  type UpdateWorkItemInput,
} from './phytory-work-client.ts';
import {
  ensureWorkspacePhytoryInitialized,
  type PhytoryInitActionKind,
} from './phytory-init-gate.ts';
import type { WorkspaceBindingCoordinator } from './workspace-binding-coordinator.ts';

const WORK_KIND_LABELS: Record<WorkItemKind, string> = {
  effort: '探索地图',
  decision: '决策票',
  triage: '接诊单',
  spec: '规格',
  slice: '执行切片',
  diagnostic: '故障诊断环',
};

const REGION_KIND_LABELS: Record<'effort' | 'spec' | 'triage' | 'diagnostic', string> = {
  effort: '探索地图',
  spec: '规格',
  triage: '接诊单收件区',
  diagnostic: '故障诊断环区域',
};

export type DependencyEdgeAddPlan =
  | {
      ok: true;
      sourceWorkItemId: string;
      targetWorkItemId: string;
      nextBlockedBy: string[];
      expectedEtag: string;
    }
  | {
      ok: false;
      reason: string;
    };

export type DependencyEdgeRemovePlan =
  | {
      ok: true;
      sourceWorkItemId: string;
      targetWorkItemId: string;
      nextBlockedBy: string[];
      expectedEtag: string;
    }
  | {
      ok: false;
      reason: string;
    };

/**
 * Validate and plan adding a work-item dependency edge (`sourceNodeId -> targetNodeId`,
 * meaning `target` becomes blocked by `source`). Enforces strict layer isolation and cycle rejection.
 */
export function planDependencyEdgeAdd(
  nodes: readonly WorkbenchNode[],
  _edges: readonly WorkbenchEdge[],
  sourceNodeId: string,
  targetNodeId: string,
): DependencyEdgeAddPlan {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const srcNode = byId.get(sourceNodeId);
  const dstNode = byId.get(targetNodeId);
  if (!srcNode || !dstNode) {
    return { ok: false, reason: '连接端点节点已不存在' };
  }
  if (srcNode.data.workItemParseError || dstNode.data.workItemParseError) {
    return { ok: false, reason: '解析异常卡片处于只读状态，请先在外部编辑器修复 YAML Frontmatter' };
  }
  const srcProj = srcNode.data.workItemProjection;
  const dstProj = dstNode.data.workItemProjection;
  if (!srcProj || !dstProj) {
    return { ok: false, reason: '思维分支边不能跨层接入工作项依赖图，请改用「转为工作项」或溯源引用' };
  }
  if (srcProj.item.id === dstProj.item.id) {
    return { ok: false, reason: '不能把工作项连接到自身' };
  }
  if (dstProj.item.blockedBy.includes(srcProj.item.id)) {
    return { ok: false, reason: `依赖边 ${srcProj.item.id} → ${dstProj.item.id} 已经存在` };
  }

  const allItems = nodes
    .map((node) => node.data.workItemProjection?.item)
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  if (detectDependencyCycle(allItems, srcProj.item.id, dstProj.item.id)) {
    return {
      ok: false,
      reason: `依赖边 ${srcProj.item.id} → ${dstProj.item.id} 会形成循环依赖，已拦截写入`,
    };
  }

  return {
    ok: true,
    sourceWorkItemId: srcProj.item.id,
    targetWorkItemId: dstProj.item.id,
    nextBlockedBy: [...dstProj.item.blockedBy, srcProj.item.id],
    expectedEtag: dstProj.item.etag,
  };
}

/**
 * Plan removing a work-item dependency edge from the target file's `blocked_by` frontmatter.
 */
export function planDependencyEdgeRemove(
  nodes: readonly WorkbenchNode[],
  edge: WorkbenchEdge,
): DependencyEdgeRemovePlan {
  if (!isWorkDependencyEdge(edge)) {
    return { ok: false, reason: '该连线不是工作项依赖边' };
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const srcItem = byId.get(edge.source)?.data.workItemProjection?.item;
  const dstItem = byId.get(edge.target)?.data.workItemProjection?.item;
  if (!srcItem || !dstItem) {
    return { ok: false, reason: '未找到该依赖边对应的工作项投影' };
  }
  return {
    ok: true,
    sourceWorkItemId: srcItem.id,
    targetWorkItemId: dstItem.id,
    nextBlockedBy: dstItem.blockedBy.filter((id) => id !== srcItem.id),
    expectedEtag: dstItem.etag,
  };
}

export type FrameDropEvaluation =
  | { action: 'noop' }
  | { action: 'reject'; reason: string }
  | {
      action: 'reparent';
      workItemId: string;
      expectedEtag: string;
      parentSlug: string;
      parentId: string | null;
      targetRegionTitle: string;
    }
  | {
      action: 'detach';
      workItemId: string;
      expectedEtag: string;
      parentSlug: null;
      parentId: null;
    };

function findEnclosingRegionFrame(
  node: WorkbenchNode,
  allNodes: readonly WorkbenchNode[],
): WorkbenchNode | null {
  const center = nodeCenter(node);
  const candidates: Array<{ frame: WorkbenchNode; area: number }> = [];
  for (const candidate of allNodes) {
    if (candidate.id === node.id || !isPhytoryRegionFrame(candidate)) continue;
    const rect = nodeRect(candidate);
    if (
      center.x >= rect.x
      && center.x <= rect.x + rect.width
      && center.y >= rect.y
      && center.y <= rect.y + rect.height
    ) {
      candidates.push({ frame: candidate, area: rect.width * rect.height });
    }
  }
  candidates.sort((a, b) => a.area - b.area);
  return candidates[0]?.frame ?? null;
}

function isCompatibleParentRegion(
  workItemKind: WorkItemKind,
  regionKind: 'effort' | 'spec' | 'triage' | 'diagnostic',
): boolean {
  if (workItemKind === 'decision') return regionKind === 'effort';
  if (workItemKind === 'slice') return regionKind === 'spec';
  if (workItemKind === 'triage') return regionKind === 'triage';
  if (workItemKind === 'diagnostic') return regionKind === 'diagnostic';
  return false;
}

/**
 * Evaluate the legality of dropping a node after dragging on the canvas.
 * - Repositioning within the same parent region returns `{ action: 'noop' }` (never mutates `.phytory/`).
 * - Moving a `decision` between `effort` frames or a `slice` between `spec` frames returns `reparent`.
 * - Dragging a `decision` or `slice` out to open canvas returns `detach`.
 * - Cross-type drops (or dragging a Thought Node into a Work-Item region frame) return `reject`.
 */
export function evaluateWorkItemFrameDrop(
  node: WorkbenchNode,
  allNodes: readonly WorkbenchNode[],
): FrameDropEvaluation {
  if (isPhytoryRegionFrame(node) || node.data.kind === 'frame' || isPinnedArtifactNode(node)) {
    return { action: 'noop' };
  }
  if (node.data.workItemParseError) {
    return { action: 'noop' };
  }

  const targetFrame = findEnclosingRegionFrame(node, allNodes);
  const targetRegion = targetFrame?.data.phytoryRegion;

  // Free thought nodes cannot be dropped directly into work-item region frames.
  if (!isWorkItemProjectionNode(node)) {
    if (targetRegion) {
      return {
        action: 'reject',
        reason: `思维节点不能直接拖入「${targetRegion.title}」区域框，请改用「转为工作项」或立案操作。`,
      };
    }
    return { action: 'noop' };
  }

  const item = node.data.workItemProjection?.item;
  if (!item) return { action: 'noop' };

  if (targetRegion) {
    if (!isCompatibleParentRegion(item.kind, targetRegion.kind)) {
      const itemLabel = WORK_KIND_LABELS[item.kind] ?? item.kind;
      const regionLabel = REGION_KIND_LABELS[targetRegion.kind] ?? targetRegion.kind;
      return {
        action: 'reject',
        reason: `「${itemLabel}」不能跨类拖入「${regionLabel}」区域框，请改用「转为工作项」或重新立案操作。`,
      };
    }
    if (item.kind === 'triage' || item.kind === 'diagnostic') {
      return { action: 'noop' };
    }
    const nextParentId = targetRegion.workItemId ?? null;
    if (item.parentSlug === targetRegion.slug && (item.parentId ?? null) === nextParentId) {
      return { action: 'noop' };
    }
    return {
      action: 'reparent',
      workItemId: item.id,
      expectedEtag: item.etag,
      parentSlug: targetRegion.slug,
      parentId: nextParentId,
      targetRegionTitle: targetRegion.title,
    };
  }

  // Dropped outside any work-item region frame: allow detaching decisions & slices.
  if ((item.kind === 'decision' || item.kind === 'slice') && (item.parentSlug !== null || item.parentId !== null)) {
    return {
      action: 'detach',
      workItemId: item.id,
      expectedEtag: item.etag,
      parentSlug: null,
      parentId: null,
    };
  }

  return { action: 'noop' };
}

export type PromotionTargetKind = 'triage' | 'decision' | 'fog' | 'context-pointer';

export interface PromotionDraft {
  sourceNodeId: string;
  title: string;
  body: string;
}

/**
 * Extract an initial non-destructive promotion title & body from a Thought Node
 * without mutating the source node.
 */
export function buildPromotionDraftFromNode(node: WorkbenchNode): PromotionDraft {
  const rawTitle = (node.data.question || node.data.linkTitle || node.data.summary || node.data.response || '未命名探索')
    .split('\n')[0]
    .trim();
  const title = rawTitle.length > 80 ? `${rawTitle.slice(0, 79)}…` : rawTitle;
  const parts: string[] = [];
  if (node.data.question.trim()) parts.push(`## 探索问题\n\n${node.data.question.trim()}`);
  if (node.data.response.trim()) parts.push(`## 探索要点\n\n${node.data.response.trim()}`);
  else if (node.data.summary.trim()) parts.push(`## 探索要点\n\n${node.data.summary.trim()}`);
  return {
    sourceNodeId: node.id,
    title: title || '未命名探索',
    body: parts.join('\n\n'),
  };
}

/**
 * Create a non-blocking provenance reference edge connecting a Thought Node to
 * a promoted Work-Item Projection Node (or spatial region / context pointer).
 */
export function createProvenanceEdge(sourceNodeId: string, targetNodeId: string, suffix?: string): WorkbenchEdge {
  const unique = suffix ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    id: `prov:${sourceNodeId}->${targetNodeId}:${unique}`,
    source: sourceNodeId,
    target: targetNodeId,
    data: {
      isCrossLink: true,
      edgeRole: 'provenance',
      createdAt: new Date().toISOString(),
    },
  };
}

export type WorkItemDeleteTier = 'close' | 'hide' | 'physical';

export interface WorkItemDeleteTargetItem {
  nodeId: string;
  workItemId: string;
  kind: WorkItemKind;
  title: string;
  state: WorkItemState;
  closeState: WorkItemState;
  relativePath: string;
  etag: string;
}

export interface AffectedDependencySummary {
  edgeId: string;
  direction: 'upstream' | 'downstream';
  fromId: string;
  fromTitle: string;
  toId: string;
  toTitle: string;
}

export interface WorkItemDeleteBoundaryConfirm {
  items: WorkItemDeleteTargetItem[];
  otherNodeIds: string[];
  affectedDependencies: AffectedDependencySummary[];
  busy: boolean;
}

export function defaultCloseStateForWorkItem(kind: WorkItemKind): WorkItemState {
  if (kind === 'effort' || kind === 'decision') return 'out_of_scope';
  if (kind === 'triage') return 'wontfix';
  if (kind === 'spec') return 'superseded';
  return 'cancelled';
}

/**
 * Build the 3-tier delete boundary confirmation payload whenever a canvas delete
 * selection includes one or more projected work-item nodes.
 */
export function planWorkItemDeleteBoundary(input: {
  nodes: readonly WorkbenchNode[];
  targetIds: readonly string[];
  snapshot: PhytoryWorkspaceSnapshot | null;
}): WorkItemDeleteBoundaryConfirm | null {
  const byId = new Map(input.nodes.map((node) => [node.id, node]));
  const items: WorkItemDeleteTargetItem[] = [];
  const otherNodeIds: string[] = [];
  const seen = new Set<string>();

  for (const id of input.targetIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const node = byId.get(id);
    if (!node) continue;
    const item = node.data.workItemProjection?.item;
    if (item) {
      items.push({
        nodeId: node.id,
        workItemId: item.id,
        kind: item.kind,
        title: item.title,
        state: item.state,
        closeState: defaultCloseStateForWorkItem(item.kind),
        relativePath: item.relativePath,
        etag: item.etag,
      });
    } else {
      otherNodeIds.push(node.id);
    }
  }

  if (items.length === 0) return null;

  const targetWorkItemIds = new Set(items.map((item) => item.workItemId));
  const titleById = new Map<string, string>();
  for (const wi of input.snapshot?.workItems ?? []) {
    titleById.set(wi.id, wi.title);
  }
  for (const item of items) {
    titleById.set(item.workItemId, item.title);
  }

  const affectedDependencies: AffectedDependencySummary[] = [];
  for (const dep of input.snapshot?.dependencyEdges ?? []) {
    const involvesFrom = targetWorkItemIds.has(dep.from);
    const involvesTo = targetWorkItemIds.has(dep.to);
    if (!involvesFrom && !involvesTo) continue;
    affectedDependencies.push({
      edgeId: dep.id,
      direction: involvesFrom ? 'downstream' : 'upstream',
      fromId: dep.from,
      fromTitle: titleById.get(dep.from) ?? dep.from,
      toId: dep.to,
      toTitle: titleById.get(dep.to) ?? dep.to,
    });
  }

  return {
    items,
    otherNodeIds,
    affectedDependencies,
    busy: false,
  };
}

export type WorkItemConflictOrigin =
  | 'work-item-truth'
  | 'triage-finalize'
  | 'spec-lock'
  | 'spec-tickets-commit'
  | 'retro-apply';

export interface WorkItemConflictState {
  workItemId: string;
  relativePath: string;
  origin?: WorkItemConflictOrigin;
  localTitle: string;
  localBody: string;
  localState?: WorkItemState;
  localClaimedBy?: string | null;
  localSummary?: string;
  diskEtag: string;
  diskTitle: string;
  diskBody: string;
  diskState: WorkItemState;
  diskClaimedBy: string | null;
  diskContent: string;
  detectedAt: string;
}

export interface DiffLine {
  kind: 'same' | 'removed' | 'added';
  text: string;
}

/**
 * Deterministic line-based LCS diff comparing disk content (baseline) with local edit.
 */
export function computeLineDiff(diskText: string, localText: string): DiffLine[] {
  const a = diskText === '' ? [] : diskText.replaceAll('\r\n', '\n').split('\n');
  const b = localText === '' ? [] : localText.replaceAll('\r\n', '\n').split('\n');
  const m = a.length;
  const n = b.length;

  // Guard against huge files: fall back to clean block diff above 400 lines.
  if (m * n > 160_000) {
    return [
      ...a.map((text): DiffLine => ({ kind: 'removed', text })),
      ...b.map((text): DiffLine => ({ kind: 'added', text })),
    ];
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j]
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: 'removed', text: a[i] });
      i += 1;
    } else {
      out.push({ kind: 'added', text: b[j] });
      j += 1;
    }
  }
  while (i < m) {
    out.push({ kind: 'removed', text: a[i] });
    i += 1;
  }
  while (j < n) {
    out.push({ kind: 'added', text: b[j] });
    j += 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Per-canvas hidden work-item storage helpers
// ---------------------------------------------------------------------------

const HIDDEN_WORK_ITEMS_PREFIX = 'phytory.canvas-hidden-work-items.v1:';

export function readHiddenWorkItemIds(
  projectId: string | null,
  storage?: Pick<StorageLike, 'getItem'> | null,
): string[] {
  const store = storage ?? (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null);
  if (!projectId || !store) return [];
  try {
    const raw = store.getItem(`${HIDDEN_WORK_ITEMS_PREFIX}${encodeURIComponent(projectId)}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

export function writeHiddenWorkItemIds(
  projectId: string | null,
  ids: string[],
  storage?: (Pick<StorageLike, 'setItem'> & { removeItem?: (key: string) => void }) | null,
): void {
  const store = storage ?? (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null);
  if (!projectId || !store) return;
  try {
    const key = `${HIDDEN_WORK_ITEMS_PREFIX}${encodeURIComponent(projectId)}`;
    if (ids.length === 0) {
      if (typeof store.removeItem === 'function') store.removeItem(key);
      else store.setItem(key, '[]');
    } else {
      store.setItem(key, JSON.stringify([...new Set(ids)]));
    }
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

// ---------------------------------------------------------------------------
// Guarded thought-draft & provenance-edge spawning (absorbed from phytory-draft-spawn.ts)
// ---------------------------------------------------------------------------

export interface SpawnPrefilledThoughtDraftOptions {
  /** Prefix used for the spawned thought node ID (e.g. `thought-triage`, `thought-route`). */
  idPrefix: string;
  /** Source node ID the spawned draft attaches to. */
  sourceNodeId: string;
  /** Whether the source node must exist in the graph before spawning (default `true`). */
  requireSourceNode?: boolean;
  /** Fallback position when `requireSourceNode` is `false` and the source node is not yet present. */
  fallbackPosition?: { x: number; y: number };
  question: string;
  summary: string;
  topic: string;
  branchContext?: string;
  draftSkill?: string;
  edgeRole: 'thought' | 'provenance';
  /** Prefix used for the connecting edge ID (`<edgeIdPrefix>:<source>-><target>`). */
  edgeIdPrefix: string;
  /** Explicit workspace override; defaults to source/canvas inherited workspace. */
  workspaceId?: string;
  /** Sibling counting mode for vertical stacking to the right of `sourceNodeId`. */
  siblingFilter?: 'all' | 'non-dependency' | 'thought-only';
  /** Optional expectation bounds verified atomically at commit time. */
  expect?: GraphWriteExpectation;
}

export interface DraftSpawnStorePort<TState extends GraphTransactionStateSlice = GraphTransactionStateSlice> {
  transactGraph: <TResult = void>(
    intent: 'graph-edit',
    expect: GraphWriteExpectation | undefined,
    recipe: GraphTransactionRecipe<TState, TResult>,
  ) => GraphWriteResult<TResult>;
  focusNode: (id: string, options?: { draftInput?: boolean }) => void;
}

/**
 * Guarded single seam for spawning a prefilled right-side Thought Draft card plus its
 * connecting thought/provenance edge from a work item or router card (Q15/Q20).
 */
export function spawnPrefilledWorkItemThoughtDraftOnStore<TState extends GraphTransactionStateSlice>(
  storePort: DraftSpawnStorePort<TState>,
  options: SpawnPrefilledThoughtDraftOptions,
): string | null {
  const newId = `${options.idPrefix}-${crypto.randomUUID().slice(0, 8)}`;
  const requireSource = options.requireSourceNode !== false;
  const siblingFilter = options.siblingFilter ?? 'all';

  const tx = storePort.transactGraph(
    'graph-edit',
    {
      ...options.expect,
      targetNodeIds: [options.sourceNodeId],
    },
    (current) => {
      const projectId = current.projectId ?? (requireSource ? null : 'default');
      if (!projectId) return null;
      const source = current.nodes.find((node) => node.id === options.sourceNodeId);
      if (requireSource && !source) return null;
      if (source?.data.archived) return null;

      const now = new Date().toISOString();
      const workspaceId = options.workspaceId
        ?? source?.data.questionDraft?.workspaceId
        ?? (current.projectId
          ? (current.phytoryWorkspaceId
            ?? inheritedCanvasWorkspace(current.projectId, [options.sourceNodeId], current.nodes))
          : undefined)
        ?? current.phytoryWorkspaceId
        ?? undefined;

      const existingSiblings = current.edges.filter((edge) => {
        if (edge.source !== options.sourceNodeId) return false;
        if (siblingFilter === 'non-dependency') {
          return edge.data.edgeRole !== 'dependency';
        }
        if (siblingFilter === 'thought-only') {
          return edge.data.edgeRole !== 'dependency' && edge.data.edgeRole !== 'provenance';
        }
        return true;
      }).length;

      const position = source
        ? {
            x: Math.round(source.position.x + NODE_WIDTH + 96),
            y: Math.round(source.position.y + existingSiblings * 180),
          }
        : (options.fallbackPosition ?? { x: 560, y: 120 });

      const newNode: WorkbenchNode = {
        id: newId,
        position,
        data: {
          kind: 'thought',
          question: options.question,
          response: '',
          summary: options.summary,
          topic: options.topic,
          isCollapsed: false,
          archived: false,
          tokenCount: 0,
          branchContext: options.branchContext ?? options.summary,
          evidence: null,
          evidenceSummary: '',
          instruction: '',
          linkUrl: '',
          linkTitle: '',
          attachmentNames: [],
          frameColor: 'gray',
          frameCarry: true,
          createdAt: now,
          modifiedAt: now,
          highlights: [],
          highlightCount: 0,
          isRoot: false,
          isBranch: true,
          isEvaluator: false,
          importSource: false,
          ...(options.draftSkill ? { draftSkill: options.draftSkill } : {}),
          dshPreset: source?.data.dshPreset ?? 'standard',
          ...(source?.data.dshModel ? { dshModel: source.data.dshModel } : {}),
          dshTurnState: 'draft',
          questionDraft: {
            version: 1,
            requestId: newId,
            projectId,
            composition: {
              mode: 'entity',
              condition: 'ln',
              direction: 'both',
              datasetVersion: null,
            },
            question: options.question,
            branchDraftText: options.question,
            intent: 'branch',
            branchParentNodeId: options.sourceNodeId,
            sourceNodeIds: [options.sourceNodeId],
            sourceSnapshots: [],
            contextText: options.question,
            ...(workspaceId ? { workspaceId } : {}),
            createdAt: now,
            updatedAt: now,
          },
        },
      };

      const newEdge: WorkbenchEdge = {
        id: `${options.edgeIdPrefix}:${options.sourceNodeId}->${newId}`,
        source: options.sourceNodeId,
        target: newId,
        data: {
          isCrossLink: options.edgeRole === 'provenance',
          edgeRole: options.edgeRole,
          createdAt: now,
        },
      };

      return {
        nodes: [...current.nodes, newNode],
        edges: [...current.edges, newEdge],
        selectedIds: [newId],
        selectedId: newId,
        markDirty: true,
        bumpRevision: true,
      };
    },
  );

  if (!tx.ok || !tx.changed) return null;
  storePort.focusNode(newId, { draftInput: true });
  return newId;
}

/**
 * Guarded helper to attach a deduplicated provenance edge between two canvas nodes
 * through `transactGraph`.
 */
export function ensureGuardedProvenanceEdgeOnStore<TState extends GraphTransactionStateSlice>(
  storePort: Pick<DraftSpawnStorePort<TState>, 'transactGraph'>,
  sourceNodeId: string,
  targetNodeId: string,
  options?: {
    edgeId?: string;
    expect?: GraphWriteExpectation;
  },
): boolean {
  const edgeId = options?.edgeId ?? `prov:${sourceNodeId}->${targetNodeId}`;
  const tx = storePort.transactGraph(
    'graph-edit',
    {
      ...options?.expect,
      targetNodeIds: [sourceNodeId],
    },
    (current) => {
      const liveSource = current.nodes.find((node) => node.id === sourceNodeId);
      if (!liveSource || liveSource.data.archived) return null;
      const exists = current.edges.some(
        (edge) =>
          edge.source === sourceNodeId
          && edge.target === targetNodeId
          && edge.data.edgeRole === 'provenance',
      );
      if (exists) return null;
      return {
        edges: [
          ...current.edges,
          {
            id: edgeId,
            source: sourceNodeId,
            target: targetNodeId,
            data: {
              isCrossLink: true,
              edgeRole: 'provenance',
              createdAt: new Date().toISOString(),
            },
          },
        ],
        markDirty: true,
        bumpRevision: true,
      };
    },
  );
  return tx.ok && tx.changed;
}

// ---------------------------------------------------------------------------
// Deep Work-Item Canvas Writeback Controller (extracted from store.ts)
// ---------------------------------------------------------------------------

export interface PromoteThoughtNodeInput {
  sourceNodeId: string;
  targetKind: PromotionTargetKind;
  title: string;
  body: string;
  targetEffortSlug?: string;
  targetEffortId?: string | null;
}

export interface UpdateWorkItemTruthOptions {
  localDraft?: {
    title?: string;
    body?: string;
    state?: WorkItemState;
    claimedBy?: string | null;
  };
}

export interface WorkItemWritebackClient {
  updatePhytoryWorkItem: typeof updatePhytoryWorkItem;
  deletePhytoryWorkItem: typeof deletePhytoryWorkItem;
  fetchPhytorySnapshot: typeof fetchPhytorySnapshot;
  createPhytoryWorkItem: typeof createPhytoryWorkItem;
  createPhytoryContextPointer: typeof createPhytoryContextPointer;
}

export interface WorkItemWritebackStoreSlice extends GraphTransactionStateSlice {
  projectId: string | null;
  bindingEpoch: number;
  selectedEdgeId: string | null;
  focusRequest: { id: string; nonce: number; draftInput?: boolean } | null;
  focusHandledNonce: number;
  workItemDeleteConfirm: WorkItemDeleteBoundaryConfirm | null;
  promotionPrompt: { sourceNodeId: string } | null;
  triageCreatePromptOpen: boolean;
  notify: (kind: 'info' | 'success' | 'error', text: string) => void;
  focusNode: (id: string, options?: { draftInput?: boolean }) => void;
  locale?: 'zh' | 'en';
  transactGraph: <TResult = void>(
    intent: 'graph-edit',
    expect: GraphWriteExpectation | undefined,
    recipe: GraphTransactionRecipe<WorkItemWritebackStoreSlice, TResult>,
  ) => GraphWriteResult<TResult>;
}

export interface WorkItemWritebackCoordinatorPort {
  runWorkItemWrite: WorkspaceBindingCoordinator['runWorkItemWrite'];
  clearContentConflict: WorkspaceBindingCoordinator['clearContentConflict'];
  adoptWorkItemSnapshot: WorkspaceBindingCoordinator['adoptWorkItemSnapshot'];
  getContentConflictRetryHandler: WorkspaceBindingCoordinator['getContentConflictRetryHandler'];
  isBindingCurrent: WorkspaceBindingCoordinator['isBindingCurrent'];
}

export interface WorkItemWritebackControllerDeps<
  TState extends WorkItemWritebackStoreSlice = WorkItemWritebackStoreSlice,
> {
  getState: () => TState;
  setState: (partial: Partial<TState>) => void;
  getCoordinator: () => WorkItemWritebackCoordinatorPort;
  removeNodes: (state: TState, targets: Set<string>) => GraphTransactionPatch<TState>;
  nextFocusNonce: (state: { focusRequest: { id: string; nonce: number } | null; focusHandledNonce: number }) => number;
  writeHiddenWorkItemIds?: (projectId: string | null, ids: string[]) => void;
  bindCanvasWorkspace?: (projectId: string, workspaceId: string) => void;
  addWorkspace?: (options?: { locale?: 'zh' | 'en' }) => Promise<AddWorkspaceViaNativePickerResult>;
  client?: Partial<WorkItemWritebackClient>;
  ensurePhytoryInitialized?: (input: {
    workspaceId: string;
    action: PhytoryInitActionKind;
  }) => Promise<{ ok: boolean; status?: string; error?: string }>;
}

export interface WorkItemCanvasWritebackController {
  hideWorkItemsInView: (workItemIds: string[]) => void;
  restoreHiddenWorkItems: () => void;
  updateWorkItemTruth: (
    workItemId: string,
    patch: UpdateWorkItemInput,
    options?: UpdateWorkItemTruthOptions,
  ) => Promise<{ ok: boolean; conflict?: boolean; error?: string }>;
  resolveWorkItemConflict: (
    workItemId: string,
    resolution: 'adopt-disk' | 'overwrite-local',
  ) => Promise<boolean>;
  handleNodeDragDrop: (nodeId: string, preDragPosition: { x: number; y: number }) => Promise<void>;
  cancelWorkItemDeleteBoundary: () => void;
  confirmWorkItemDeleteBoundary: (tier: WorkItemDeleteTier, physicalConfirmed: boolean) => Promise<void>;
  openPromotionPrompt: (sourceNodeId: string) => void;
  closePromotionPrompt: () => void;
  openTriageCreatePrompt: () => void;
  closeTriageCreatePrompt: () => void;
  addProvenanceEdge: (sourceNodeId: string, targetNodeId: string) => void;
  promoteThoughtNode: (input: PromoteThoughtNodeInput) => Promise<{ ok: boolean; targetNodeId?: string; error?: string }>;
  pinArtifactToCanvas: (artifact: CollaborationArtifactRecord, ownerNodeId?: string) => void;
  connectDependencyEdge: (sourceNodeId: string, targetNodeId: string) => boolean;
  removeDependencyEdges: (depEdges: readonly WorkbenchEdge[]) => void;
  spawnPrefilledThoughtDraft: (options: SpawnPrefilledThoughtDraftOptions) => string | null;
  ensureProvenanceEdge: (
    sourceNodeId: string,
    targetNodeId: string,
    options?: { edgeId?: string; expect?: GraphWriteExpectation },
  ) => boolean;
}

/**
 * Create a standalone, instance-scoped Work-Item Canvas Writeback controller built over
 * `transactGraph` (ADR-0027) and `WorkspaceBindingCoordinator` (ADR-0028).
 */
export function createWorkItemCanvasWritebackController<TState extends WorkItemWritebackStoreSlice>(
  deps: WorkItemWritebackControllerDeps<TState>,
): WorkItemCanvasWritebackController {
  const client: WorkItemWritebackClient = {
    updatePhytoryWorkItem,
    deletePhytoryWorkItem,
    fetchPhytorySnapshot,
    createPhytoryWorkItem,
    createPhytoryContextPointer,
    ...deps.client,
  };
  const persistHiddenIds = deps.writeHiddenWorkItemIds ?? writeHiddenWorkItemIds;

  const hideWorkItemsInView = (workItemIds: string[]): void => {
    const state = deps.getState();
    if (!canWriteGraph(state, 'graph-edit').ok) return;
    const nextHidden = [...new Set([...state.hiddenWorkItemIds, ...workItemIds])];
    persistHiddenIds(state.projectId, nextHidden);
    state.transactGraph('graph-edit', { allowArchivedMutation: true }, (current) => {
      const merged = mergeWorkItemProjection(current.nodes, current.edges, current.phytorySnapshot, {
        hiddenWorkItemIds: new Set(nextHidden),
      });
      const validIds = new Set(merged.nodes.map((node) => node.id));
      const nextSelectedIds = current.selectedIds.filter((id) => validIds.has(id));
      return {
        hiddenWorkItemIds: nextHidden,
        nodes: merged.nodes,
        edges: merged.edges,
        selectedIds: nextSelectedIds,
        selectedId: current.selectedId && validIds.has(current.selectedId) ? current.selectedId : (nextSelectedIds[0] ?? null),
        markDirty: false,
        bumpRevision: false,
      };
    });
  };

  const restoreHiddenWorkItems = (): void => {
    const state = deps.getState();
    if (!canWriteGraph(state, 'graph-edit').ok) return;
    if (state.hiddenWorkItemIds.length === 0) return;
    persistHiddenIds(state.projectId, []);
    state.transactGraph('graph-edit', { allowArchivedMutation: true }, (current) => {
      const merged = mergeWorkItemProjection(current.nodes, current.edges, current.phytorySnapshot, {
        hiddenWorkItemIds: new Set(),
      });
      return {
        hiddenWorkItemIds: [],
        nodes: merged.nodes,
        edges: merged.edges,
        markDirty: false,
        bumpRevision: false,
      };
    });
    deps.getState().notify('info', '已恢复当前画布隐藏的工作项视图');
  };

  const updateWorkItemTruth = async (
    workItemId: string,
    patch: UpdateWorkItemInput,
    options?: UpdateWorkItemTruthOptions,
  ): Promise<{ ok: boolean; conflict?: boolean; error?: string }> => {
    const state = deps.getState();
    const targetNode = state.nodes.find((node) => node.data.workItemProjection?.item.id === workItemId);
    const guard = canWriteGraph(state, 'graph-edit', {
      targetNodeIds: targetNode ? [targetNode.id] : undefined,
    });
    if (!guard.ok) {
      return { ok: false, error: guard.reason === 'archived-node' ? '已归档工作项只读' : '当前画布只读' };
    }
    const wsId = state.phytoryWorkspaceId;
    if (!wsId) {
      state.notify('error', '当前画布尚未归属工作区，无法回写磁盘真源');
      return { ok: false, error: '尚未归属工作区' };
    }
    const outcome = await deps.getCoordinator().runWorkItemWrite({
      workspaceId: wsId,
      workItemId,
      conflictClass: 'content',
      execute: () => client.updatePhytoryWorkItem(wsId, workItemId, patch),
      describeContentConflict: (_error, existingItem) => ({
        conflictKey: workItemId,
        workItemId,
        origin: 'work-item-truth',
        localTitle: options?.localDraft?.title ?? patch.title ?? existingItem?.title ?? '',
        localBody: options?.localDraft?.body ?? patch.body ?? existingItem?.body ?? '',
        ...(options?.localDraft?.state !== undefined
          ? { localState: options.localDraft.state }
          : patch.state !== undefined ? { localState: patch.state } : {}),
        ...(options?.localDraft?.claimedBy !== undefined
          ? { localClaimedBy: options.localDraft.claimedBy }
          : patch.claimedBy !== undefined ? { localClaimedBy: patch.claimedBy } : {}),
      }),
    });
    if (outcome.ok) return { ok: true };
    return {
      ok: false,
      ...(outcome.conflict ? { conflict: true } : {}),
      error: outcome.error,
    };
  };

  const resolveWorkItemConflict = async (
    workItemId: string,
    resolution: 'adopt-disk' | 'overwrite-local',
  ): Promise<boolean> => {
    const state = deps.getState();
    const targetNode = state.nodes.find((node) => node.data.workItemProjection?.item.id === workItemId);
    if (!canWriteGraph(state, 'graph-edit', { targetNodeIds: targetNode ? [targetNode.id] : undefined }).ok) {
      return false;
    }
    const wsId = state.phytoryWorkspaceId;
    const conflict = state.workItemConflicts[workItemId];
    if (!wsId || !conflict) return false;
    const capturedProjectId = state.projectId;
    const capturedEpoch = state.bindingEpoch;
    const coordinator = deps.getCoordinator();

    if (resolution === 'adopt-disk') {
      try {
        const snapshot = await client.fetchPhytorySnapshot(wsId);
        coordinator.clearContentConflict(workItemId);
        coordinator.adoptWorkItemSnapshot(wsId, snapshot, {
          projectId: capturedProjectId,
          bindingEpoch: capturedEpoch,
        });
        deps.getState().notify('info', '已采用磁盘最新版本并清除冲突态');
        return true;
      } catch (error) {
        deps.getState().notify('error', error instanceof Error ? error.message : String(error));
        return false;
      }
    }

    const customRetry = coordinator.getContentConflictRetryHandler(workItemId);
    if (customRetry) {
      try {
        const retryRes = await customRetry(conflict.diskEtag || '');
        if (retryRes.ok) {
          coordinator.clearContentConflict(workItemId);
          if (retryRes.snapshot !== undefined) {
            coordinator.adoptWorkItemSnapshot(wsId, retryRes.snapshot, {
              projectId: capturedProjectId,
              bindingEpoch: capturedEpoch,
            });
          }
          deps.getState().notify('success', '已用当前画布编辑覆盖磁盘文件');
          return true;
        }
        if (retryRes.error) deps.getState().notify('error', retryRes.error);
        return false;
      } catch (error) {
        deps.getState().notify('error', error instanceof Error ? error.message : String(error));
        return false;
      }
    }

    const res = await updateWorkItemTruth(
      workItemId,
      {
        expectedEtag: conflict.diskEtag || undefined,
        title: conflict.localTitle,
        body: conflict.localBody,
        ...(conflict.localState !== undefined ? { state: conflict.localState } : {}),
        ...(conflict.localClaimedBy !== undefined ? { claimedBy: conflict.localClaimedBy } : {}),
      },
      {
        localDraft: {
          title: conflict.localTitle,
          body: conflict.localBody,
          ...(conflict.localState !== undefined ? { state: conflict.localState } : {}),
          ...(conflict.localClaimedBy !== undefined ? { claimedBy: conflict.localClaimedBy } : {}),
        },
      },
    );
    if (res.ok) {
      deps.getState().notify('success', '已用当前画布编辑覆盖磁盘文件');
    }
    return res.ok;
  };

  const handleNodeDragDrop = async (
    nodeId: string,
    preDragPosition: { x: number; y: number },
  ): Promise<void> => {
    const state = deps.getState();
    if (!canWriteGraph(state, 'graph-edit', { targetNodeIds: [nodeId] }).ok) return;
    const node = state.nodes.find((candidate) => candidate.id === nodeId);
    if (!node || node.data.archived) return;
    const initialDrop = evaluateWorkItemFrameDrop(node, state.nodes);
    if (initialDrop.action === 'noop') return;
    const capturedProjectId = state.projectId;
    const capturedEpoch = state.bindingEpoch;

    const revertNodePosition = () => {
      deps.getState().transactGraph(
        'graph-edit',
        { projectId: capturedProjectId, bindingEpoch: capturedEpoch, targetNodeIds: [nodeId] },
        (prev) => ({
          nodes: prev.nodes.map((candidate) => (
            candidate.id === nodeId ? { ...candidate, position: { ...preDragPosition } } : candidate
          )),
          markDirty: false,
          bumpRevision: false,
        }),
      );
    };

    if (initialDrop.action === 'reject') {
      revertNodePosition();
      deps.getState().notify('error', initialDrop.reason);
      return;
    }

    const wsId = state.phytoryWorkspaceId;
    if (!wsId) {
      revertNodePosition();
      deps.getState().notify('error', '当前画布尚未归属工作区，无法回写磁盘真源');
      return;
    }

    let activeDrop: Extract<typeof initialDrop, { action: 'reparent' | 'detach' }> = initialDrop;
    const outcome = await deps.getCoordinator().runWorkItemWrite({
      workspaceId: wsId,
      workItemId: activeDrop.workItemId,
      conflictClass: 'intent',
      execute: () => client.updatePhytoryWorkItem(wsId, activeDrop.workItemId, {
        expectedEtag: activeDrop.expectedEtag,
        parentSlug: activeDrop.parentSlug,
        parentId: activeDrop.parentId,
      }),
      reverifyOnConflict: () => {
        const freshState = deps.getState();
        const freshNode = freshState.nodes.find((candidate) => candidate.id === nodeId);
        if (!freshNode || freshNode.data.archived) {
          return { retry: false, notice: '目标工作项在冲突后已不可移动，已恢复原位置' };
        }
        const replanned = evaluateWorkItemFrameDrop(
          { ...freshNode, position: node.position },
          freshState.nodes,
        );
        if (replanned.action === 'reparent' || replanned.action === 'detach') {
          activeDrop = replanned;
          return { retry: true };
        }
        return {
          retry: false,
          notice: replanned.action === 'reject'
            ? replanned.reason
            : '工作项在磁盘侧已处于最新归属，无需重复移动',
        };
      },
    });
    if (!outcome.ok) {
      revertNodePosition();
      return;
    }
    if (activeDrop.action === 'reparent') {
      deps.getState().notify('success', `已将工作项移入「${activeDrop.targetRegionTitle}」并同步磁盘真源`);
    } else {
      deps.getState().notify('info', '已将工作项移出父区域框并同步磁盘真源');
    }
  };

  const cancelWorkItemDeleteBoundary = (): void => {
    const pending = deps.getState().workItemDeleteConfirm;
    if (pending === null || pending.busy) return;
    deps.setState({ workItemDeleteConfirm: null } as Partial<TState>);
  };

  const confirmWorkItemDeleteBoundary = async (
    tier: WorkItemDeleteTier,
    physicalConfirmed: boolean,
  ): Promise<void> => {
    const state = deps.getState();
    if (!canWriteGraph(state, 'graph-edit').ok) return;
    const pending = state.workItemDeleteConfirm;
    if (pending === null || pending.busy) return;
    if (tier === 'physical' && !physicalConfirmed) {
      deps.getState().notify('error', '请先勾选危险确认项并核对受影响的依赖边清单，再执行物理删除');
      return;
    }
    const wsId = state.phytoryWorkspaceId;
    if ((tier === 'close' || tier === 'physical') && !wsId) {
      deps.getState().notify('error', '当前画布尚未归属工作区');
      deps.setState({ workItemDeleteConfirm: null } as Partial<TState>);
      return;
    }
    const capturedProjectId = state.projectId;
    const capturedEpoch = state.bindingEpoch;
    const originalTargetIds = [
      ...pending.items.map((item) => item.nodeId),
      ...pending.otherNodeIds,
    ];
    const coordinator = deps.getCoordinator();

    deps.setState({ workItemDeleteConfirm: { ...pending, busy: true } } as Partial<TState>);
    if (tier === 'hide') {
      const hideIds = pending.items.map((item) => item.workItemId);
      deps.setState({ workItemDeleteConfirm: null } as Partial<TState>);
      if (pending.otherNodeIds.length > 0) {
        deps.getState().transactGraph(
          'graph-edit',
          { projectId: capturedProjectId, bindingEpoch: capturedEpoch, allowArchivedMutation: true },
          (prev) => deps.removeNodes(prev as TState, new Set(pending.otherNodeIds)),
        );
      }
      hideWorkItemsInView(hideIds);
      deps.getState().notify('info', '已仅从当前画布隐藏该视图，磁盘真源未作任何改动');
      return;
    }

    const outcome = await coordinator.runWorkItemWrite({
      workspaceId: wsId!,
      conflictClass: 'destructive',
      execute: async () => {
        let latestSnapshot: PhytoryWorkspaceSnapshot | null = null;
        if (tier === 'close') {
          for (const item of pending.items) {
            const res = await client.updatePhytoryWorkItem(wsId!, item.workItemId, {
              expectedEtag: item.etag,
              state: item.closeState,
            });
            latestSnapshot = res.snapshot;
          }
        } else {
          for (const item of pending.items) {
            const res = await client.deletePhytoryWorkItem(wsId!, item.workItemId, item.etag);
            latestSnapshot = res.snapshot;
          }
        }
        return { snapshot: latestSnapshot };
      },
      onDestructiveConflict: (freshSnapshot) => {
        const latestState = deps.getState();
        const refreshedPlan = planWorkItemDeleteBoundary({
          nodes: latestState.nodes,
          targetIds: originalTargetIds,
          snapshot: freshSnapshot,
        });
        deps.setState({ workItemDeleteConfirm: refreshedPlan } as Partial<TState>);
      },
    });

    if (!outcome.ok) {
      if (!outcome.conflict) {
        deps.setState({ workItemDeleteConfirm: { ...pending, busy: false } } as Partial<TState>);
      }
      return;
    }

    // Commit post-await canvas cleanup ONLY via guarded transactGraph with captured expectations!
    if (tier === 'close') {
      const hideIds = pending.items.map((item) => item.workItemId);
      const latest = deps.getState();
      if (coordinator.isBindingCurrent(capturedProjectId, wsId!, capturedEpoch)) {
        const nextHidden = [...new Set([...latest.hiddenWorkItemIds, ...hideIds])];
        persistHiddenIds(latest.projectId, nextHidden);
        deps.setState({ hiddenWorkItemIds: nextHidden, workItemDeleteConfirm: null } as Partial<TState>);
        if (pending.otherNodeIds.length > 0) {
          deps.getState().transactGraph(
            'graph-edit',
            { projectId: capturedProjectId, workspaceId: wsId, bindingEpoch: capturedEpoch, allowArchivedMutation: true },
            (prev) => deps.removeNodes(prev as TState, new Set(pending.otherNodeIds)),
          );
        }
        if (outcome.value.snapshot) {
          coordinator.adoptWorkItemSnapshot(wsId!, outcome.value.snapshot, {
            projectId: capturedProjectId,
            bindingEpoch: capturedEpoch,
          });
        }
      } else {
        deps.setState({ workItemDeleteConfirm: null } as Partial<TState>);
      }
      deps.getState().notify('info', '已关闭工作项并移出活跃画布，磁盘 .md 历史文件已保留');
      return;
    }

    deps.setState({ workItemDeleteConfirm: null } as Partial<TState>);
    if (pending.otherNodeIds.length > 0) {
      deps.getState().transactGraph(
        'graph-edit',
        { projectId: capturedProjectId, workspaceId: wsId, bindingEpoch: capturedEpoch, allowArchivedMutation: true },
        (prev) => deps.removeNodes(prev as TState, new Set(pending.otherNodeIds)),
      );
    }
    deps.getState().notify('info', '已永久删除所选工作项的磁盘 .md 真源文件');
  };

  const ensurePhytory = deps.ensurePhytoryInitialized
    ?? ((input: { workspaceId: string; action: PhytoryInitActionKind }) =>
      ensureWorkspacePhytoryInitialized({
        workspaceId: input.workspaceId,
        action: input.action,
        getCachedSnapshot: () => deps.getState().phytorySnapshot,
        fetchSnapshot: (targetWsId) => client.fetchPhytorySnapshot(targetWsId),
        adoptSnapshot: (targetWsId, snap) => {
          deps.getCoordinator().adoptWorkItemSnapshot(targetWsId, snap);
        },
      }));

  const addWorkspace = deps.addWorkspace ?? addWorkspaceViaNativePicker;
  const bindPickedWorkspace = (projectId: string | null, workspaceId: string): void => {
    if (projectId && deps.bindCanvasWorkspace) {
      deps.bindCanvasWorkspace(projectId, workspaceId);
      return;
    }
    if (projectId) {
      rememberCanvasWorkspace(projectId, workspaceId);
    }
    deps.setState({ phytoryWorkspaceId: workspaceId } as Partial<TState>);
  };

  const openPromotionPrompt = (sourceNodeId: string): void => {
    const state = deps.getState();
    if (!canWriteGraph(state, 'graph-edit', { targetNodeIds: [sourceNodeId] }).ok) return;
    const sourceNode = state.nodes.find((node) => node.id === sourceNodeId);
    if (!sourceNode || sourceNode.data.archived || isWorkItemProjectionNode(sourceNode)) return;
    const proceedWithWorkspace = (wsId: string): void => {
      const current = deps.getState();
      if (!canWriteGraph(current, 'graph-edit', { targetNodeIds: [sourceNodeId] }).ok) return;
      const liveSource = current.nodes.find((node) => node.id === sourceNodeId);
      if (!liveSource || liveSource.data.archived || isWorkItemProjectionNode(liveSource)) return;
      if (current.phytorySnapshot?.initialized === true && current.phytorySnapshot.workspaceId === wsId) {
        deps.setState({ promotionPrompt: { sourceNodeId } } as Partial<TState>);
        return;
      }
      const capturedProjectId = current.projectId;
      const capturedEpoch = current.bindingEpoch;
      void ensurePhytory({ workspaceId: wsId, action: 'promote' }).then((gate) => {
        if (!gate.ok) {
          if (gate.status === 'error' && gate.error) {
            deps.getState().notify('error', gate.error);
          }
          return;
        }
        const latest = deps.getState();
        if (!deps.getCoordinator().isBindingCurrent(capturedProjectId, wsId, capturedEpoch)) return;
        if (!canWriteGraph(latest, 'graph-edit', { targetNodeIds: [sourceNodeId] }).ok) return;
        const latestSource = latest.nodes.find((node) => node.id === sourceNodeId);
        if (!latestSource || latestSource.data.archived || isWorkItemProjectionNode(latestSource)) return;
        deps.setState({ promotionPrompt: { sourceNodeId } } as Partial<TState>);
      });
    };
    if (!state.phytoryWorkspaceId) {
      const capturedProjectId = state.projectId;
      void addWorkspace({ locale: state.locale }).then((added) => {
        if (added.status !== 'added') {
          if (added.status === 'error' || added.status === 'unavailable') {
            deps.getState().notify('error', added.error);
          }
          return;
        }
        const latest = deps.getState();
        if (latest.projectId !== capturedProjectId) return;
        if (!canWriteGraph(latest, 'graph-edit', { allowUngrouped: true, targetNodeIds: [sourceNodeId] }).ok) return;
        bindPickedWorkspace(capturedProjectId, added.workspaceId);
        proceedWithWorkspace(added.workspaceId);
      });
      return;
    }
    proceedWithWorkspace(state.phytoryWorkspaceId);
  };

  const closePromotionPrompt = (): void => {
    deps.setState({ promotionPrompt: null } as Partial<TState>);
  };

  const openTriageCreatePrompt = (): void => {
    const state = deps.getState();
    if (!canWriteGraph(state, 'graph-edit').ok) return;
    const proceedWithWorkspace = (wsId: string): void => {
      const current = deps.getState();
      if (!canWriteGraph(current, 'graph-edit').ok) return;
      if (current.phytorySnapshot?.initialized === true && current.phytorySnapshot.workspaceId === wsId) {
        deps.setState({ triageCreatePromptOpen: true } as Partial<TState>);
        return;
      }
      const capturedProjectId = current.projectId;
      const capturedEpoch = current.bindingEpoch;
      void ensurePhytory({ workspaceId: wsId, action: 'triage' }).then((gate) => {
        if (!gate.ok) {
          if (gate.status === 'error' && gate.error) {
            deps.getState().notify('error', gate.error);
          }
          return;
        }
        const latest = deps.getState();
        if (!deps.getCoordinator().isBindingCurrent(capturedProjectId, wsId, capturedEpoch)) return;
        if (!canWriteGraph(latest, 'graph-edit').ok) return;
        deps.setState({ triageCreatePromptOpen: true } as Partial<TState>);
      });
    };
    if (!state.phytoryWorkspaceId) {
      const capturedProjectId = state.projectId;
      void addWorkspace({ locale: state.locale }).then((added) => {
        if (added.status !== 'added') {
          if (added.status === 'error' || added.status === 'unavailable') {
            deps.getState().notify('error', added.error);
          }
          return;
        }
        const latest = deps.getState();
        if (latest.projectId !== capturedProjectId) return;
        if (!canWriteGraph(latest, 'graph-edit', { allowUngrouped: true }).ok) return;
        bindPickedWorkspace(capturedProjectId, added.workspaceId);
        proceedWithWorkspace(added.workspaceId);
      });
      return;
    }
    proceedWithWorkspace(state.phytoryWorkspaceId);
  };

  const closeTriageCreatePrompt = (): void => {
    deps.setState({ triageCreatePromptOpen: false } as Partial<TState>);
  };

  const addProvenanceEdge = (sourceNodeId: string, targetNodeId: string): void => {
    deps.getState().transactGraph('graph-edit', { targetNodeIds: [sourceNodeId] }, (state) => {
      const exists = state.edges.some(
        (edge) => edge.source === sourceNodeId && edge.target === targetNodeId && edge.data.edgeRole === 'provenance',
      );
      if (exists) return null;
      return {
        edges: [...state.edges, createProvenanceEdge(sourceNodeId, targetNodeId)],
      };
    });
  };

  const pinArtifactToCanvas = (artifact: CollaborationArtifactRecord, ownerNodeId?: string): void => {
    const nodeId = pinnedArtifactNodeId(artifact.relativePath);
    const current = deps.getState();
    const existing = current.nodes.find((node) => node.id === nodeId);
    const owner = ownerNodeId ? current.nodes.find((node) => node.id === ownerNodeId) : undefined;
    const targetIds = [
      ...(existing ? [existing.id] : []),
      ...(owner ? [owner.id] : []),
    ];
    current.transactGraph('graph-edit', { targetNodeIds: targetIds }, (state) => {
      const liveExisting = state.nodes.find((node) => node.id === nodeId);
      const liveOwner = ownerNodeId ? state.nodes.find((node) => node.id === ownerNodeId) : undefined;
      if (liveExisting?.data.archived || liveOwner?.data.archived) return null;
      if (liveExisting) {
        return {
          selectedIds: [nodeId],
          selectedId: nodeId,
          focusRequest: { id: nodeId, nonce: deps.nextFocusNonce(state) },
          markDirty: false,
          bumpRevision: false,
        };
      }
      const position = liveOwner
        ? { x: liveOwner.position.x + 460, y: liveOwner.position.y }
        : { x: 120, y: 120 };
      const pinnedNode: WorkbenchNode = {
        id: nodeId,
        position,
        data: {
          kind: 'file',
          question: artifact.title,
          response: '',
          summary: artifact.relativePath,
          topic: artifact.category,
          isCollapsed: false,
          archived: false,
          tokenCount: 0,
          branchContext: '',
          evidence: null,
          evidenceSummary: '',
          instruction: '',
          linkUrl: '',
          linkTitle: '',
          attachmentNames: [artifact.relativePath],
          frameColor: 'gray',
          frameCarry: true,
          highlights: [],
          highlightCount: 0,
          isRoot: false,
          isBranch: false,
          isEvaluator: false,
          importSource: false,
          workspacePath: artifact.relativePath,
          phytoryPinnedArtifactPath: artifact.relativePath,
          phytoryPinnedArtifact: artifact,
        },
      };
      const nextEdges = liveOwner
        ? [
            ...state.edges,
            {
              id: `prov-art:${liveOwner.id}->${nodeId}`,
              source: liveOwner.id,
              target: nodeId,
              data: { isCrossLink: true, edgeRole: 'provenance' as const },
            },
          ]
        : state.edges;
      return {
        nodes: [...state.nodes, pinnedNode],
        edges: nextEdges,
        selectedIds: [nodeId],
        selectedId: nodeId,
      };
    });
  };

  const promoteThoughtNode = async (
    input: PromoteThoughtNodeInput,
  ): Promise<{ ok: boolean; targetNodeId?: string; error?: string }> => {
    const state = deps.getState();
    const guard = canWriteGraph(state, 'graph-edit', { targetNodeIds: [input.sourceNodeId] });
    if (!guard.ok) {
      return { ok: false, error: guard.reason === 'archived-node' ? '已归档节点只读' : '当前画布只读' };
    }
    const wsId = state.phytoryWorkspaceId;
    const sourceNode = state.nodes.find((node) => node.id === input.sourceNodeId);
    if (!wsId || !sourceNode) {
      return { ok: false, error: '尚未归属工作区或原思维节点不存在' };
    }
    if (sourceNode.data.archived) {
      return { ok: false, error: '已归档节点只读' };
    }
    const cleanTitle = input.title.trim();
    if (!cleanTitle) {
      return { ok: false, error: '标题不能为空' };
    }
    const capturedProjectId = state.projectId;
    const capturedEpoch = state.bindingEpoch;
    const postWriteExpect: GraphWriteExpectation = {
      projectId: capturedProjectId,
      workspaceId: wsId,
      bindingEpoch: capturedEpoch,
      targetNodeIds: [input.sourceNodeId],
    };
    const coordinator = deps.getCoordinator();
    if (state.phytorySnapshot?.initialized !== true || state.phytorySnapshot.workspaceId !== wsId) {
      const gate = await ensurePhytory({ workspaceId: wsId, action: 'promote' });
      if (!gate.ok) {
        return { ok: false, ...(gate.error ? { error: gate.error } : {}) };
      }
      if (!coordinator.isBindingCurrent(capturedProjectId, wsId, capturedEpoch)) {
        return { ok: false, error: '当前画布或工作区已切换，已取消写入' };
      }
    }

    try {
      if (input.targetKind === 'triage') {
        const res = await client.createPhytoryWorkItem(wsId, {
          kind: 'triage',
          title: cleanTitle,
          body: input.body,
        });
        const targetId = workItemNodeId(res.item.id);
        const provEdge = createProvenanceEdge(input.sourceNodeId, targetId);
        const tx = deps.getState().transactGraph('graph-edit', postWriteExpect, (prev) => ({
          edges: [...prev.edges, provEdge],
          promotionPrompt: null,
          recordHistory: true,
        }));
        if (tx.ok) {
          coordinator.adoptWorkItemSnapshot(wsId, res.snapshot, {
            projectId: capturedProjectId,
            bindingEpoch: capturedEpoch,
          });
        }
        deps.getState().notify('success', `已转为接诊单 ${res.item.id}，原思维节点完整保留`);
        return { ok: true, targetNodeId: targetId };
      }

      if (input.targetKind === 'decision') {
        const targetSlug = input.targetEffortSlug?.trim();
        if (!targetSlug) {
          return { ok: false, error: '请先选择目标探索地图' };
        }
        const res = await client.createPhytoryWorkItem(wsId, {
          kind: 'decision',
          title: cleanTitle,
          body: input.body,
          parentSlug: targetSlug,
          parentId: input.targetEffortId ?? null,
        });
        const targetId = workItemNodeId(res.item.id);
        const provEdge = createProvenanceEdge(input.sourceNodeId, targetId);
        const tx = deps.getState().transactGraph('graph-edit', postWriteExpect, (prev) => ({
          edges: [...prev.edges, provEdge],
          promotionPrompt: null,
          recordHistory: true,
        }));
        if (tx.ok) {
          coordinator.adoptWorkItemSnapshot(wsId, res.snapshot, {
            projectId: capturedProjectId,
            bindingEpoch: capturedEpoch,
          });
        }
        deps.getState().notify('success', `已转为决策票 ${res.item.id}，原思维节点完整保留`);
        return { ok: true, targetNodeId: targetId };
      }

      if (input.targetKind === 'fog') {
        const findEffort = (snap: PhytoryWorkspaceSnapshot | null) => snap?.workItems.find(
          (item) => item.kind === 'effort' && (item.id === input.targetEffortId || item.slug === input.targetEffortSlug),
        );
        let activeEffort = findEffort(state.phytorySnapshot);
        if (!activeEffort) {
          return { ok: false, error: '请先选择目标探索地图以追加迷雾条目' };
        }
        const fogEntryId = `fog-${Date.now().toString(36)}`;
        const outcome = await coordinator.runWorkItemWrite({
          workspaceId: wsId,
          workItemId: activeEffort.id,
          conflictClass: 'intent',
          execute: async ({ freshSnapshot }) => {
            const targetEffort = freshSnapshot ? findEffort(freshSnapshot) ?? activeEffort! : activeEffort!;
            const nextFogItems = [
              ...(targetEffort.fogItems ?? []),
              { id: fogEntryId, text: cleanTitle },
            ];
            return client.updatePhytoryWorkItem(wsId, targetEffort.id, {
              expectedEtag: targetEffort.etag,
              fogItems: nextFogItems,
            });
          },
          reverifyOnConflict: (freshSnap) => {
            const latestEffort = findEffort(freshSnap);
            if (!latestEffort) {
              return { retry: false, notice: '目标探索地图已不存在，无法追加迷雾条目' };
            }
            if ((latestEffort.fogItems ?? []).some((f) => f.text.trim() === cleanTitle)) {
              return { retry: false, notice: '该迷雾条目已存在于最新探索地图中' };
            }
            activeEffort = latestEffort;
            return { retry: true };
          },
        });
        if (!outcome.ok) {
          return { ok: false, error: outcome.error };
        }
        const targetFrameId = phytoryRegionFrameId('effort', activeEffort.slug);
        const provEdge = createProvenanceEdge(input.sourceNodeId, targetFrameId);
        deps.getState().transactGraph('graph-edit', postWriteExpect, (prev) => ({
          edges: [...prev.edges, provEdge],
          promotionPrompt: null,
          recordHistory: true,
        }));
        deps.getState().notify('success', `已转为「${activeEffort.title}」的迷雾条目，原思维节点完整保留`);
        return { ok: true, targetNodeId: targetFrameId };
      }

      // targetKind === 'context-pointer'
      const res = await client.createPhytoryContextPointer(wsId, {
        title: cleanTitle,
        sourceNodeId: input.sourceNodeId,
        summary: sourceNode.data.summary || undefined,
        body: input.body,
      });
      if (coordinator.isBindingCurrent(capturedProjectId, wsId, capturedEpoch)) {
        deps.setState({ promotionPrompt: null } as Partial<TState>);
        coordinator.adoptWorkItemSnapshot(wsId, res.snapshot, {
          projectId: capturedProjectId,
          bindingEpoch: capturedEpoch,
        });
        pinArtifactToCanvas(res.artifact, input.sourceNodeId);
      }
      deps.getState().notify('success', `已转为上下文指针「${res.artifact.title}」，原思维节点完整保留`);
      return { ok: true, targetNodeId: pinnedArtifactNodeId(res.artifact.relativePath) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.getState().notify('error', message);
      return { ok: false, error: message };
    }
  };

  const connectDependencyEdge = (sourceNodeId: string, targetNodeId: string): boolean => {
    const state = deps.getState();
    const initialPlan = planDependencyEdgeAdd(state.nodes, state.edges, sourceNodeId, targetNodeId);
    if (!initialPlan.ok) {
      state.notify('error', initialPlan.reason);
      return false;
    }
    const wsId = state.phytoryWorkspaceId;
    if (!wsId) {
      state.notify('error', '当前画布尚未归属工作区，无法回写磁盘真源');
      return false;
    }
    let activePlan = initialPlan;
    void deps.getCoordinator().runWorkItemWrite({
      workspaceId: wsId,
      workItemId: activePlan.targetWorkItemId,
      conflictClass: 'intent',
      execute: () => client.updatePhytoryWorkItem(wsId, activePlan.targetWorkItemId, {
        expectedEtag: activePlan.expectedEtag,
        blockedBy: activePlan.nextBlockedBy,
      }),
      reverifyOnConflict: () => {
        const freshState = deps.getState();
        const replanned = planDependencyEdgeAdd(freshState.nodes, freshState.edges, sourceNodeId, targetNodeId);
        if (!replanned.ok) {
          return { retry: false, notice: replanned.reason };
        }
        activePlan = replanned;
        return { retry: true };
      },
    }).then((res) => {
      if (res.ok) {
        deps.getState().notify('success', `已写入依赖边 ${activePlan.sourceWorkItemId} → ${activePlan.targetWorkItemId}`);
      }
    });
    return true;
  };

  const removeDependencyEdges = (depEdges: readonly WorkbenchEdge[]): void => {
    const state = deps.getState();
    const wsId = state.phytoryWorkspaceId;
    const coordinator = deps.getCoordinator();
    for (const depEdge of depEdges) {
      const initialPlan = planDependencyEdgeRemove(state.nodes, depEdge);
      if (!initialPlan.ok) {
        state.notify('error', initialPlan.reason);
        continue;
      }
      if (!wsId) {
        state.notify('error', '当前画布尚未归属工作区，无法回写磁盘真源');
        continue;
      }
      let activePlan = initialPlan;
      void coordinator.runWorkItemWrite({
        workspaceId: wsId,
        workItemId: activePlan.targetWorkItemId,
        conflictClass: 'intent',
        execute: () => client.updatePhytoryWorkItem(wsId, activePlan.targetWorkItemId, {
          expectedEtag: activePlan.expectedEtag,
          blockedBy: activePlan.nextBlockedBy,
        }),
        reverifyOnConflict: () => {
          const freshState = deps.getState();
          const freshEdge = freshState.edges.find(
            (e) => e.source === depEdge.source && e.target === depEdge.target && isWorkDependencyEdge(e),
          );
          if (!freshEdge) {
            return { retry: false, notice: '该工作项依赖边在最新磁盘真源中已不存在' };
          }
          const replanned = planDependencyEdgeRemove(freshState.nodes, freshEdge);
          if (!replanned.ok) {
            return { retry: false, notice: replanned.reason };
          }
          activePlan = replanned;
          return { retry: true };
        },
      }).then((res) => {
        if (res.ok) {
          deps.getState().notify('info', `已移除依赖边 ${activePlan.sourceWorkItemId} → ${activePlan.targetWorkItemId} 并同步真源`);
        }
      });
    }
  };

  const spawnPrefilledThoughtDraft = (options: SpawnPrefilledThoughtDraftOptions): string | null =>
    spawnPrefilledWorkItemThoughtDraftOnStore(deps.getState(), options);

  const ensureProvenanceEdge = (
    sourceNodeId: string,
    targetNodeId: string,
    options?: { edgeId?: string; expect?: GraphWriteExpectation },
  ): boolean => ensureGuardedProvenanceEdgeOnStore(deps.getState(), sourceNodeId, targetNodeId, options);

  return {
    hideWorkItemsInView,
    restoreHiddenWorkItems,
    updateWorkItemTruth,
    resolveWorkItemConflict,
    handleNodeDragDrop,
    cancelWorkItemDeleteBoundary,
    confirmWorkItemDeleteBoundary,
    openPromotionPrompt,
    closePromotionPrompt,
    openTriageCreatePrompt,
    closeTriageCreatePrompt,
    addProvenanceEdge,
    promoteThoughtNode,
    pinArtifactToCanvas,
    connectDependencyEdge,
    removeDependencyEdges,
    spawnPrefilledThoughtDraft,
    ensureProvenanceEdge,
  };
}
