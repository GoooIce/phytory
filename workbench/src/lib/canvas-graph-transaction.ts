/**
 * Guarded Canvas Graph Transaction Seam (Q15, Q17, Q20).
 *
 * Single source of truth for:
 *  - `canWriteGraph(state, intent, options?)`: unified write-lock predicate across
 *    `'graph-edit'`, `'projection-refresh'`, and `'persist'` intents.
 *  - `executeGraphTransaction(...)`: atomic commit-time lock, expectation (`projectId`,
 *    `workspaceId`, `bindingEpoch`), archived-node guard, truth-projected title &
 *    `cardInteractiveView` invariant enforcement, undo history, revision, and dirty state.
 *  - Exclusive `projection-refresh` authority token held solely by the Workspace Binding
 *    Coordinator so work-item panels cannot bypass epoch/lock validation.
 */
import {
  isCardInteractiveViewAllowedForNode,
  normalizeCardInteractiveViewRecord,
} from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';
import {
  recordHistory,
  type HistoryState,
  type Snapshot,
} from './history.ts';
import {
  isTruthProjectedNodeData,
  type WorkbenchEdge,
  type WorkbenchNode,
  type WorkbenchNodeData,
} from './model.ts';
import type {
  PhytoryWorkspaceSnapshot,
} from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import type { SourceReaderCardMemory } from './materials/types.ts';
import type { DeleteBoundaryConfirm } from './canvas-delete-protection.ts';
import type { WorkItemConflictState, WorkItemDeleteBoundaryConfirm } from './phytory-writeback.ts';

export type GraphWriteIntent = 'graph-edit' | 'projection-refresh' | 'persist';

export type GraphWriteRejectionReason =
  | 'not-ready'
  | 'read-only'
  | 'record-presentation'
  | 'switching-project'
  | 'project-recovery'
  | 'tutorial-active'
  | 'unbindable-source'
  | 'archived-node'
  | 'project-mismatch'
  | 'workspace-mismatch'
  | 'epoch-mismatch'
  | 'unauthorized-projection-caller'
  | 'aborted';

export interface GraphWriteExpectation {
  /** Expected active canvas project ID (`null` requires unbound project ID). */
  projectId?: string | null;
  /** Expected bound Phytory workspace ID. */
  workspaceId?: string | null;
  /** Expected monotonic binding epoch captured before an async step. */
  bindingEpoch?: number;
  /** Target node IDs that must not be archived (for `'graph-edit'`). */
  targetNodeIds?: readonly string[];
  /** Explicit archived flag when caller already resolved target node status. */
  targetArchived?: boolean;
  /** Require `state.ready === true` before committing a `'graph-edit'`. */
  requireReady?: boolean;
  /** Require `state.source === 'project' && Boolean(state.projectId)`. */
  requireProject?: boolean;
  /**
   * Explicit opt-in for operations allowed on archived nodes (`setArchived`, `deleteNodes`,
   * `undo`, `redo`, and `autoLayoutGraph` which preserves archived flags).
   */
  allowArchivedMutation?: boolean;
  /**
   * Internal capability token minted by `createWorkbenchStore` and held exclusively by
   * its Workspace Binding Coordinator for `'projection-refresh'` writes.
   */
  projectionToken?: symbol;
}

export interface GraphWriteLockState {
  ready?: boolean;
  readOnly: boolean;
  recordPresentation?: boolean;
  /** Temporary deprecated alias during Q17 migration; read only when `recordPresentation` is absent. */
  presentation?: boolean;
  switchingProject?: boolean;
  projectRecovery?: 'missing' | 'unreadable' | null;
  tutorialActive?: boolean;
  source?: 'project' | 'corpus' | 'share' | null;
  projectId?: string | null;
  phytoryWorkspaceId?: string | null;
  bindingEpoch?: number;
  nodes?: readonly WorkbenchNode[];
}

export type GraphWriteDecision =
  | { ok: true }
  | { ok: false; reason: GraphWriteRejectionReason; message: string };

export interface CanWriteGraphOptions {
  requireReady?: boolean;
  requireProject?: boolean;
  targetNodeIds?: readonly string[];
  targetArchived?: boolean;
  expect?: GraphWriteExpectation;
}

export interface ProjectionRefreshAuthority {
  readonly token: symbol;
  isAuthorized(candidate?: symbol): boolean;
}

export function createProjectionRefreshAuthority(): ProjectionRefreshAuthority {
  const token = Symbol('phytory.projection-refresh-authority');
  return {
    token,
    isAuthorized(candidate?: symbol): boolean {
      return candidate === token;
    },
  };
}

/** Read canonical `recordPresentation` lock flag (supporting temporary `presentation` fallback). */
export function isRecordPresentationActive(
  state: Pick<GraphWriteLockState, 'recordPresentation' | 'presentation'>,
): boolean {
  if (typeof state.recordPresentation === 'boolean') return state.recordPresentation;
  return Boolean(state.presentation);
}

const REJECTION_MESSAGES: Record<GraphWriteRejectionReason, string> = {
  'not-ready': '画布尚未就绪，暂不允许写入',
  'read-only': '当前画布处于只读状态',
  'record-presentation': '当前处于证据记录单卡展示状态，暂不允许修改画布',
  'switching-project': '正在切换画布，请稍后重试',
  'project-recovery': '当前画布处于恢复态，请先完成恢复或重试读取',
  'tutorial-active': '教程导览画布为只读视图，退出教程后可继续编辑',
  'unbindable-source': '当前画布来源不支持绑定或写入目标操作',
  'archived-node': '已归档节点处于只读状态',
  'project-mismatch': '画布已切换，已取消过期写入',
  'workspace-mismatch': '画布绑定的本地工作区已变化，已取消过期写入',
  'epoch-mismatch': '画布工作区绑定纪元已变化，已丢弃过期写入',
  'unauthorized-projection-caller': '工作项投影刷新必须经由工作区绑定协调器发起',
  aborted: '事务未产生有效变更',
};

function reject(reason: GraphWriteRejectionReason): GraphWriteDecision {
  return { ok: false, reason, message: REJECTION_MESSAGES[reason] };
}

function checkExpectations(
  state: GraphWriteLockState,
  expect?: GraphWriteExpectation,
): GraphWriteDecision | null {
  if (!expect) return null;
  if (expect.projectId !== undefined && (state.projectId ?? null) !== expect.projectId) {
    return reject('project-mismatch');
  }
  if (expect.workspaceId !== undefined && (state.phytoryWorkspaceId ?? null) !== expect.workspaceId) {
    return reject('workspace-mismatch');
  }
  if (expect.bindingEpoch !== undefined && (state.bindingEpoch ?? 0) !== expect.bindingEpoch) {
    return reject('epoch-mismatch');
  }
  return null;
}

/**
 * Unified graph write-lock predicate (Q17=A & Q20=A):
 *
 * - `'graph-edit'`: rejects `readOnly`, `recordPresentation`, `switchingProject`,
 *   `projectRecovery !== null`, `tutorialActive`, optional `!ready` / `!project`,
 *   archived target nodes, and mismatched `(projectId, workspaceId, bindingEpoch)`.
 * - `'projection-refresh'`: allowed during `recordPresentation` and read-only project
 *   canvases (`source === 'project'`); rejects `switchingProject`, `projectRecovery !== null`,
 *   `tutorialActive`, unbindable sources (`corpus` / `share`), and mismatched expectations.
 * - `'persist'`: rejects `!ready`, `readOnly`, `switchingProject`, `projectRecovery !== null`,
 *   `tutorialActive`.
 */
export function canWriteGraph(
  state: GraphWriteLockState,
  intent: GraphWriteIntent,
  options?: CanWriteGraphOptions,
): GraphWriteDecision {
  const expect = options?.expect;
  const requireReady = options?.requireReady ?? expect?.requireReady ?? false;
  const requireProject = options?.requireProject ?? expect?.requireProject ?? false;
  const targetArchived = options?.targetArchived ?? expect?.targetArchived ?? false;
  const targetNodeIds = options?.targetNodeIds ?? expect?.targetNodeIds;

  if (intent === 'persist') {
    if (!state.ready) return reject('not-ready');
    if (state.readOnly) return reject('read-only');
    if (state.switchingProject) return reject('switching-project');
    if (state.projectRecovery !== null && state.projectRecovery !== undefined) {
      return reject('project-recovery');
    }
    if (state.tutorialActive) return reject('tutorial-active');
    const expectFailure = checkExpectations(state, expect);
    if (expectFailure) return expectFailure;
    return { ok: true };
  }

  if (intent === 'projection-refresh') {
    if (state.switchingProject) return reject('switching-project');
    if (state.projectRecovery !== null && state.projectRecovery !== undefined) {
      return reject('project-recovery');
    }
    if (state.tutorialActive) return reject('tutorial-active');
    if (state.source === 'corpus' || state.source === 'share') {
      return reject('unbindable-source');
    }
    if (requireProject && (state.source !== 'project' || !state.projectId)) {
      return reject('unbindable-source');
    }
    const expectFailure = checkExpectations(state, expect);
    if (expectFailure) return expectFailure;
    return { ok: true };
  }

  // intent === 'graph-edit'
  if (requireReady && !state.ready) return reject('not-ready');
  if (state.readOnly) return reject('read-only');
  if (isRecordPresentationActive(state)) return reject('record-presentation');
  if (state.switchingProject) return reject('switching-project');
  if (state.projectRecovery !== null && state.projectRecovery !== undefined) {
    return reject('project-recovery');
  }
  if (state.tutorialActive) return reject('tutorial-active');
  if (requireProject && (state.source !== 'project' || !state.projectId)) {
    return reject('unbindable-source');
  }
  const expectFailure = checkExpectations(state, expect);
  if (expectFailure) return expectFailure;

  if (targetArchived) {
    return reject('archived-node');
  }
  if (targetNodeIds && targetNodeIds.length > 0 && Array.isArray(state.nodes)) {
    const byId = new Map(state.nodes.map((node) => [node.id, node]));
    for (const id of targetNodeIds) {
      if (byId.get(id)?.data.archived) {
        return reject('archived-node');
      }
    }
  }

  return { ok: true };
}

/** Boolean shorthand for UI components & guards checking `'graph-edit'` writability. */
export function isCanvasGraphWritable(
  state: GraphWriteLockState,
  options?: CanWriteGraphOptions,
): boolean {
  return canWriteGraph(state, 'graph-edit', options).ok;
}

export interface GraphTransactionStateSlice extends GraphWriteLockState {
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
  history: HistoryState;
  dirty: boolean;
  revision: number;
  selectedId: string | null;
  selectedIds: string[];
  selectedEdgeId: string | null;
  fitRequest: number;
  menu: { kind: 'node'; x: number; y: number; nodeId: string } | null;
  sourceReader: {
    nodeId: string;
    mode: 'drawer' | 'fullscreen';
    highlight: unknown;
    nonce: number;
  } | null;
  sourceReaderMemory: Record<string, SourceReaderCardMemory>;
  relocateSourceNodeId: string | null;
  focusRequest: unknown;
  phytorySnapshot: PhytoryWorkspaceSnapshot | null;
  hiddenWorkItemIds: string[];
  promotionPrompt: { sourceNodeId: string } | null;
  deleteBoundaryConfirm: DeleteBoundaryConfirm | null;
  workItemDeleteConfirm: WorkItemDeleteBoundaryConfirm | null;
  workItemConflicts: Record<string, WorkItemConflictState>;
}

export interface GraphTransactionPatch<TResult = void> {
  nodes?: WorkbenchNode[];
  edges?: WorkbenchEdge[];
  selectedId?: string | null;
  selectedIds?: string[];
  selectedEdgeId?: string | null;
  menu?: GraphTransactionStateSlice['menu'];
  sourceReader?: GraphTransactionStateSlice['sourceReader'];
  sourceReaderMemory?: Record<string, SourceReaderCardMemory>;
  relocateSourceNodeId?: string | null;
  focusRequest?: unknown;
  fitRequest?: number;
  phytorySnapshot?: PhytoryWorkspaceSnapshot | null;
  hiddenWorkItemIds?: string[];
  promotionPrompt?: { sourceNodeId: string } | null;
  deleteBoundaryConfirm?: DeleteBoundaryConfirm | null;
  workItemDeleteConfirm?: WorkItemDeleteBoundaryConfirm | null;
  workItemConflicts?: Record<string, WorkItemConflictState>;
  toasts?: unknown[];
  /**
   * Record pre-transaction `{ nodes, edges }` into undo history (`true`) or record
   * a custom pre-mutation `Snapshot`. Ignored for `'projection-refresh'`.
   */
  recordHistory?: boolean | Snapshot;
  /** Explicit history state replacement (for undo/redo). */
  history?: HistoryState;
  /** Override dirty flag; defaults to `true` for `'graph-edit'` when nodes/edges change. */
  markDirty?: boolean;
  /** Override revision bump; defaults to `true` for `'graph-edit'` when nodes/edges change. */
  bumpRevision?: boolean;
  /** Automatically append validated replay lineage edges via `computeLineageEdges`. */
  syncLineageEdges?: boolean;
  /** Optional typed value surfaced back to the caller in `GraphWriteResult.value`. */
  result?: TResult;
}

export type GraphTransactionRecipe<TState extends GraphTransactionStateSlice, TResult = void> = (
  state: Readonly<TState>,
) => GraphTransactionPatch<TResult> | null | undefined;

export type GraphWriteResult<TResult = void> =
  | {
      ok: true;
      changed: boolean;
      value?: TResult;
    }
  | {
      ok: false;
      changed: false;
      reason: GraphWriteRejectionReason;
      message: string;
    };

/**
 * Enforce node-level invariants on edited nodes:
 *  - Truth-projected nodes never accept canvas-side `displayTitle` / `titleSource` / `titleLocked` overrides.
 *  - `cardInteractiveView` is stripped from ineligible nodes and normalized on eligible ones.
 */
function sanitizeEditedNode(prevNode: WorkbenchNode | undefined, nextNode: WorkbenchNode): WorkbenchNode {
  let nextData: WorkbenchNodeData = nextNode.data;
  let changed = false;

  if (prevNode && isTruthProjectedNodeData(prevNode.data)) {
    if (
      nextData.displayTitle !== prevNode.data.displayTitle
      || nextData.titleSource !== prevNode.data.titleSource
      || nextData.titleLocked !== prevNode.data.titleLocked
    ) {
      nextData = { ...nextData };
      if (prevNode.data.displayTitle !== undefined) nextData.displayTitle = prevNode.data.displayTitle;
      else delete nextData.displayTitle;
      if (prevNode.data.titleSource !== undefined) nextData.titleSource = prevNode.data.titleSource;
      else delete nextData.titleSource;
      if (prevNode.data.titleLocked !== undefined) nextData.titleLocked = prevNode.data.titleLocked;
      else delete nextData.titleLocked;
      changed = true;
    }
  }

  if (nextData.cardInteractiveView !== undefined) {
    const eligibilityBase = prevNode?.data ?? nextData;
    if (!isCardInteractiveViewAllowedForNode(eligibilityBase)) {
      if (!changed) nextData = { ...nextData };
      delete nextData.cardInteractiveView;
      changed = true;
    } else {
      const normalized = normalizeCardInteractiveViewRecord(nextData.cardInteractiveView);
      if (normalized !== nextData.cardInteractiveView) {
        if (!changed) nextData = { ...nextData };
        nextData.cardInteractiveView = normalized;
        changed = true;
      }
    }
  }

  return changed ? { ...nextNode, data: nextData } : nextNode;
}

function hasDisallowedArchivedMutation(
  prevNodes: readonly WorkbenchNode[],
  nextNodes: readonly WorkbenchNode[],
): boolean {
  const prevById = new Map<string, WorkbenchNode>();
  for (const node of prevNodes) {
    if (node.data.archived) prevById.set(node.id, node);
  }
  if (prevById.size === 0) return false;
  for (const nextNode of nextNodes) {
    const prevNode = prevById.get(nextNode.id);
    if (!prevNode) continue;
    if (nextNode === prevNode) continue;
    // Allowed only if archived status itself is unchanged AND neither data nor geometry changed.
    if (nextNode.data !== prevNode.data || nextNode.width !== prevNode.width || nextNode.height !== prevNode.height
      || nextNode.position.x !== prevNode.position.x || nextNode.position.y !== prevNode.position.y) {
      return true;
    }
  }
  return false;
}

export interface ExecuteGraphTransactionArgs<TState extends GraphTransactionStateSlice, TResult> {
  intent: Exclude<GraphWriteIntent, 'persist'>;
  expect?: GraphWriteExpectation;
  recipe: GraphTransactionRecipe<TState, TResult>;
  getState: () => TState;
  applyPatch: (patch: Partial<TState>) => void;
  projectionAuthority: ProjectionRefreshAuthority;
  computeLineageEdges: (nodes: WorkbenchNode[], edges: WorkbenchEdge[]) => WorkbenchEdge[];
}

export function executeGraphTransaction<
  TState extends GraphTransactionStateSlice,
  TResult = void,
>(args: ExecuteGraphTransactionArgs<TState, TResult>): GraphWriteResult<TResult> {
  const {
    intent,
    expect,
    recipe,
    getState,
    applyPatch,
    projectionAuthority,
    computeLineageEdges,
  } = args;

  if (intent === 'projection-refresh' && !projectionAuthority.isAuthorized(expect?.projectionToken)) {
    return {
      ok: false,
      changed: false,
      reason: 'unauthorized-projection-caller',
      message: REJECTION_MESSAGES['unauthorized-projection-caller'],
    };
  }

  const state = getState();
  const check = canWriteGraph(state, intent, { expect });
  if (!check.ok) {
    return {
      ok: false,
      changed: false,
      reason: check.reason,
      message: check.message,
    };
  }

  const patch = recipe(state);
  if (patch === null || patch === undefined) {
    return { ok: true, changed: false };
  }

  let nextNodes = patch.nodes;
  let nextEdges = patch.edges;

  if (intent === 'graph-edit' && nextNodes !== undefined && nextNodes !== state.nodes) {
    if (!expect?.allowArchivedMutation && hasDisallowedArchivedMutation(state.nodes, nextNodes)) {
      return {
        ok: false,
        changed: false,
        reason: 'archived-node',
        message: REJECTION_MESSAGES['archived-node'],
      };
    }
    const prevById = new Map(state.nodes.map((node) => [node.id, node]));
    let sanitizedAny = false;
    const sanitized = nextNodes.map((node) => {
      const prev = prevById.get(node.id);
      if (prev === node) return node;
      const clean = sanitizeEditedNode(prev, node);
      if (clean !== node) sanitizedAny = true;
      return clean;
    });
    if (sanitizedAny) nextNodes = sanitized;
  }

  if (patch.syncLineageEdges) {
    const effectiveNodes = nextNodes ?? state.nodes;
    const effectiveEdges = nextEdges ?? state.edges;
    const additions = computeLineageEdges(effectiveNodes, effectiveEdges);
    if (additions.length > 0) {
      nextEdges = [...effectiveEdges, ...additions];
    }
  }

  const nodesChanged = nextNodes !== undefined && nextNodes !== state.nodes;
  const edgesChanged = nextEdges !== undefined && nextEdges !== state.edges;
  const graphChanged = nodesChanged || edgesChanged;

  const storePatch: Record<string, unknown> = {};
  if (nextNodes !== undefined) storePatch.nodes = nextNodes;
  if (nextEdges !== undefined) storePatch.edges = nextEdges;
  if (patch.selectedId !== undefined) storePatch.selectedId = patch.selectedId;
  if (patch.selectedIds !== undefined) storePatch.selectedIds = patch.selectedIds;
  if (patch.selectedEdgeId !== undefined) storePatch.selectedEdgeId = patch.selectedEdgeId;
  if (patch.menu !== undefined) storePatch.menu = patch.menu;
  if (patch.sourceReader !== undefined) storePatch.sourceReader = patch.sourceReader;
  if (patch.sourceReaderMemory !== undefined) storePatch.sourceReaderMemory = patch.sourceReaderMemory;
  if (patch.relocateSourceNodeId !== undefined) storePatch.relocateSourceNodeId = patch.relocateSourceNodeId;
  if (patch.focusRequest !== undefined) storePatch.focusRequest = patch.focusRequest;
  if (patch.fitRequest !== undefined) storePatch.fitRequest = patch.fitRequest;
  if (patch.phytorySnapshot !== undefined) storePatch.phytorySnapshot = patch.phytorySnapshot;
  if (patch.hiddenWorkItemIds !== undefined) storePatch.hiddenWorkItemIds = patch.hiddenWorkItemIds;
  if (patch.promotionPrompt !== undefined) storePatch.promotionPrompt = patch.promotionPrompt;
  if (patch.deleteBoundaryConfirm !== undefined) storePatch.deleteBoundaryConfirm = patch.deleteBoundaryConfirm;
  if (patch.workItemDeleteConfirm !== undefined) storePatch.workItemDeleteConfirm = patch.workItemDeleteConfirm;
  if (patch.workItemConflicts !== undefined) storePatch.workItemConflicts = patch.workItemConflicts;
  if (patch.toasts !== undefined) storePatch.toasts = patch.toasts;

  if (intent === 'graph-edit') {
    if (patch.history !== undefined) {
      storePatch.history = patch.history;
    } else if (patch.recordHistory === true) {
      storePatch.history = recordHistory(state.history, { nodes: state.nodes, edges: state.edges });
    } else if (typeof patch.recordHistory === 'object' && patch.recordHistory !== null) {
      storePatch.history = recordHistory(state.history, patch.recordHistory);
    }

    const shouldBumpRevision = patch.bumpRevision ?? graphChanged;
    if (shouldBumpRevision) {
      storePatch.revision = state.revision + 1;
    }

    const shouldMarkDirty = patch.markDirty ?? graphChanged;
    if (shouldMarkDirty) {
      storePatch.dirty = true;
    }
  }

  if (Object.keys(storePatch).length === 0) {
    return {
      ok: true,
      changed: false,
      ...(patch.result !== undefined ? { value: patch.result } : {}),
    };
  }

  applyPatch(storePatch as Partial<TState>);
  return {
    ok: true,
    changed: true,
    ...(patch.result !== undefined ? { value: patch.result } : {}),
  };
}
