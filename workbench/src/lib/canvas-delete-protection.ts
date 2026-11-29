import type { CanvasExecution } from './canvas-execution-state.ts';
import type { Snapshot } from './history.ts';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';
import { reconcileDraftContextEdges } from './draft-wire-sync.ts';
import { isManagedControlTask } from './opportunity-stop-intent.ts';

export const QUEUE_REVERT_REASONS = {
  parentFailed: '父轮执行失败，排队发送已自动取消，草稿正文已保留为可编辑态。',
  parentCancelled: '父轮已被手动取消，排队发送已自动取消，草稿正文已保留为可编辑态。',
  parentDeleted: '父节点已被删除，排队发送已自动取消，草稿正文已保留为可编辑态。',
  sourceFailed: '引用来源执行失败，排队发送已自动取消，草稿正文已保留为可编辑态。',
  sourceCancelled: '引用来源已被手动取消，排队发送已自动取消，草稿正文已保留为可编辑态。',
  sourceDeleted: '引用来源已被删除，排队发送已自动取消，草稿正文已保留为可编辑态。',
  emptyDraft: '排队期间问题正文为空，已自动取消排队并退回草稿态。',
} as const;

const TERMINAL_MANAGED_STATUSES = new Set([
  'finished',
  'partial',
  'no_result',
  'cancelled',
  'exhausted',
  'disposed',
]);

export interface DeleteBoundaryConfirm {
  projectId: string | null;
  nodeIds: string[];
  runningIds: string[];
  dshRunningIds: string[];
  managedRunningIds: string[];
  otherExecutionRunningIds: string[];
  runningCount: number;
  totalCount: number;
  affectedQueuedCount?: number;
  stopping: boolean;
}

export type CanvasNodeDeletionPlan =
  | { kind: 'ordinary'; nodeIds: string[] }
  | { kind: 'boundary'; confirm: DeleteBoundaryConfirm };

export interface PlanCanvasNodeDeletionInput {
  projectId: string | null;
  nodes: readonly WorkbenchNode[];
  targetIds: readonly string[];
  receipts: readonly CanvasExecution[];
  hasLiveOpportunityForNode: (nodeId: string) => boolean;
}

function isExecutionManagedActive(execution: CanvasExecution | undefined): boolean {
  if (!execution || !isManagedControlTask(execution.task?.protocol)) return false;
  if (execution.endSeq !== undefined) return false;
  return !TERMINAL_MANAGED_STATUSES.has(execution.taskStatus?.status ?? '');
}

function isExecutionOtherActive(execution: CanvasExecution | undefined): boolean {
  if (!execution || isManagedControlTask(execution.task?.protocol)) return false;
  if (execution.endSeq !== undefined) return false;
  if (TERMINAL_MANAGED_STATUSES.has(execution.taskStatus?.status ?? '')) return false;
  return execution.observation === 'running'
    || execution.delivery === 'preparing'
    || execution.delivery === 'submitting';
}

function isNodeDshRunning(node: WorkbenchNode): boolean {
  return node.data.dshTurnState === 'running' || node.data.dshTurnState === 'waiting';
}

function sourceDependsOnTargets(
  sourceId: string,
  byId: ReadonlyMap<string, WorkbenchNode>,
  targetIds: ReadonlySet<string>,
): boolean {
  if (targetIds.has(sourceId)) return true;
  const source = byId.get(sourceId);
  const ownerId = source?.data.canvasAnswer?.requestNodeId;
  return Boolean(ownerId && targetIds.has(ownerId));
}

/** Find surviving queued follow-up cards whose parent or referenced source is in `targetIds`. */
export function findAffectedQueuedNodes(
  nodes: readonly WorkbenchNode[],
  targetIds: ReadonlySet<string>,
): WorkbenchNode[] {
  if (targetIds.size === 0) return [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const affected: WorkbenchNode[] = [];
  for (const node of nodes) {
    if (targetIds.has(node.id) || node.data.archived || node.data.canvasExecution || node.data.researchDelivery) {
      continue;
    }
    const draft = node.data.questionDraft;
    if (!draft || draft.branchSendIntent?.state !== 'waiting') continue;
    const primaryParent = draft.branchParentNodeId ?? draft.sourceNodeIds[0];
    const primaryHit = Boolean(primaryParent && sourceDependsOnTargets(primaryParent, byId, targetIds));
    const anySourceHit = primaryHit || draft.sourceNodeIds.some((id) => sourceDependsOnTargets(id, byId, targetIds));
    if (anySourceHit) affected.push(node);
  }
  return affected;
}

/**
 * Revert every surviving queued follow-up card whose parent/source was deleted
 * back to an editable draft preserving handwritten text and attaching an inline revert reason.
 */
export function revertQueuedNodesForDeletedParents(
  remainingNodes: readonly WorkbenchNode[],
  allNodesBeforeDelete: readonly WorkbenchNode[],
  deletedIds: ReadonlySet<string>,
  now: string = new Date().toISOString(),
): WorkbenchNode[] {
  if (deletedIds.size === 0) return [...remainingNodes];
  const byId = new Map(allNodesBeforeDelete.map((node) => [node.id, node]));
  return remainingNodes.map((node) => {
    if (node.data.archived || node.data.canvasExecution || node.data.researchDelivery) return node;
    const draft = node.data.questionDraft;
    if (!draft || draft.branchSendIntent?.state !== 'waiting') return node;
    const primaryParent = draft.branchParentNodeId ?? draft.sourceNodeIds[0];
    const primaryHit = Boolean(primaryParent && sourceDependsOnTargets(primaryParent, byId, deletedIds));
    const anySourceHit = primaryHit || draft.sourceNodeIds.some((id) => sourceDependsOnTargets(id, byId, deletedIds));
    if (!anySourceHit) return node;

    const preservedText = draft.branchDraftText ?? draft.question;
    const remainingSources = draft.sourceNodeIds.filter((id) => !deletedIds.has(id));
    const nextIntent = remainingSources.length === 0
      ? 'root' as const
      : remainingSources.length > 1
        ? 'fan-in' as const
        : draft.intent === 'continue' ? 'continue' as const : 'branch' as const;
    const nextParent = draft.branchParentNodeId && remainingSources.includes(draft.branchParentNodeId)
      ? draft.branchParentNodeId
      : undefined;
    const { branchSendIntent: _removedIntent, ...restDraft } = draft;
    const nextDraft = {
      ...restDraft,
      intent: nextIntent,
      sourceNodeIds: remainingSources,
      sourceSnapshots: restDraft.sourceSnapshots.filter((snap) => !deletedIds.has(snap.nodeId)),
      ...(draft.branchDraftText !== undefined ? { branchDraftText: preservedText } : {}),
      queueRevertReason: primaryHit ? QUEUE_REVERT_REASONS.parentDeleted : QUEUE_REVERT_REASONS.sourceDeleted,
      updatedAt: now,
    };
    if (nextParent) nextDraft.branchParentNodeId = nextParent;
    else delete nextDraft.branchParentNodeId;

    return {
      ...node,
      data: {
        ...node.data,
        question: nextDraft.question,
        questionDraft: nextDraft,
        isRoot: nextDraft.intent === 'root',
        isBranch: nextDraft.intent === 'branch',
        modifiedAt: now,
      },
    };
  });
}

/**
 * Revert surviving queued follow-up cards whose parent/source was deleted and
 * losslessly reconcile their surviving incoming context edges in place.
 */
export function revertQueuedGraphForDeletedParents(
  remainingNodes: readonly WorkbenchNode[],
  allNodesBeforeDelete: readonly WorkbenchNode[],
  remainingEdges: readonly WorkbenchEdge[],
  deletedIds: ReadonlySet<string>,
  now: string = new Date().toISOString(),
): { nodes: WorkbenchNode[]; edges: WorkbenchEdge[] } {
  const nodes = revertQueuedNodesForDeletedParents(remainingNodes, allNodesBeforeDelete, deletedIds, now);
  let edges = [...remainingEdges];
  for (let i = 0; i < nodes.length; i += 1) {
    const before = remainingNodes[i];
    const after = nodes[i];
    if (before === after) continue;
    const draft = after.data.questionDraft;
    if (!draft) continue;
    edges = reconcileDraftContextEdges(edges, draft.requestId, draft.sourceNodeIds, now);
  }
  return { nodes, edges };
}

/**
 * Split canvas node deletion into two paths:
 * - ordinary: zero running tasks -> zero modal, immediate delete + undoable Toast
 * - boundary: >= 1 running task -> single merged native <dialog> boundary confirmation
 */
export function planCanvasNodeDeletion(input: PlanCanvasNodeDeletionInput): CanvasNodeDeletionPlan | null {
  const byId = new Map(input.nodes.map((node) => [node.id, node]));
  const seen = new Set<string>();
  const nodeIds: string[] = [];
  for (const id of input.targetIds) {
    if (seen.has(id) || !byId.has(id)) continue;
    seen.add(id);
    nodeIds.push(id);
  }
  if (nodeIds.length === 0) return null;

  const runningIds: string[] = [];
  const dshRunningIds: string[] = [];
  const managedRunningIds: string[] = [];
  const otherExecutionRunningIds: string[] = [];

  for (const id of nodeIds) {
    const node = byId.get(id)!;
    const execution = node.data.canvasExecution;
    const dshRunning = isNodeDshRunning(node);
    const hasActiveReceipt = input.projectId !== null && input.receipts.some((receipt) =>
      receipt.projectId === input.projectId
      && receipt.nodeId === id
      && isExecutionManagedActive(receipt));
    const managedRunning = isExecutionManagedActive(execution)
      || hasActiveReceipt
      || (input.projectId !== null && input.hasLiveOpportunityForNode(id));
    const otherRunning = !managedRunning && isExecutionOtherActive(execution);

    if (dshRunning) dshRunningIds.push(id);
    if (managedRunning) managedRunningIds.push(id);
    if (otherRunning) otherExecutionRunningIds.push(id);
    if (dshRunning || managedRunning || otherRunning) runningIds.push(id);
  }

  if (runningIds.length === 0) {
    return { kind: 'ordinary', nodeIds };
  }

  const affectedQueuedCount = findAffectedQueuedNodes(input.nodes, seen).length;

  return {
    kind: 'boundary',
    confirm: {
      projectId: input.projectId,
      nodeIds,
      runningIds,
      dshRunningIds,
      managedRunningIds,
      otherExecutionRunningIds,
      runningCount: runningIds.length,
      totalCount: nodeIds.length,
      affectedQueuedCount,
      stopping: false,
    },
  };
}

/**
 * Produce a static undo snapshot where every stopped running node is forced to
 * `cancelled` and any downstream queued follow-up is reverted to editable draft
 * so a subsequent Cmd/Ctrl+Z never restarts or auto-dispatches any task.
 */
export function buildSafeStoppedSnapshot(
  nodes: readonly WorkbenchNode[],
  edges: readonly WorkbenchEdge[],
  runningIds: ReadonlySet<string>,
): Snapshot {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const safeNodes = nodes.map((node) => {
    if (runningIds.has(node.id)) {
      const nextData = { ...node.data };
      if (nextData.dshTurnState === 'running' || nextData.dshTurnState === 'waiting') {
        nextData.dshTurnState = 'cancelled';
        nextData.dshTurnError = undefined;
      }
      if (nextData.canvasExecution) {
        const execution = nextData.canvasExecution;
        nextData.canvasExecution = {
          ...execution,
          observation: 'ended',
          endReason: 'cancelled',
          ...(execution.taskStatus
            ? { taskStatus: { ...execution.taskStatus, status: 'cancelled' } }
            : {}),
        };
      }
      nextData.canvasAnswerLive = false;
      return { ...node, data: nextData };
    }
    const draft = node.data.questionDraft;
    if (draft?.branchSendIntent?.state === 'waiting') {
      const primaryParent = draft.branchParentNodeId ?? draft.sourceNodeIds[0];
      const dependsOnStopped = Boolean(primaryParent && sourceDependsOnTargets(primaryParent, byId, runningIds))
        || draft.sourceNodeIds.some((id) => sourceDependsOnTargets(id, byId, runningIds));
      if (dependsOnStopped) {
        const { branchSendIntent: _removed, ...restDraft } = draft;
        return {
          ...node,
          data: {
            ...node.data,
            questionDraft: {
              ...restDraft,
              queueRevertReason: QUEUE_REVERT_REASONS.parentCancelled,
            },
          },
        };
      }
    }
    return node;
  });
  return { nodes: safeNodes, edges: [...edges] };
}

export function formatOrdinaryDeleteToastText(counts: { nodeCount: number; edgeCount: number }): string {
  if (counts.nodeCount > 0) return `已删除 ${counts.nodeCount} 个节点`;
  if (counts.edgeCount > 0) return `已删除 ${counts.edgeCount} 条连线`;
  return '已删除所选内容';
}

export function formatBoundaryDeleteStoppedToastText(
  confirm: Pick<DeleteBoundaryConfirm, 'runningCount' | 'totalCount' | 'affectedQueuedCount'>,
): string {
  const base = `已停止 ${confirm.runningCount} 个运行中任务并删除 ${confirm.totalCount} 个节点`;
  return (confirm.affectedQueuedCount ?? 0) > 0
    ? `${base}，${confirm.affectedQueuedCount} 张排队追问已退回草稿`
    : base;
}

export interface BoundaryDeleteDialogContent {
  title: string;
  summary: string;
  impacts: string[];
  cancelLabel: string;
  confirmLabel: string;
  stoppingLabel: string;
}

export function formatBoundaryDeleteDialogContent(confirm: DeleteBoundaryConfirm): BoundaryDeleteDialogContent {
  const impacts = [
    '将先向宿主请求停止运行中任务，停止完成后再移除所选节点与关联连线。',
    '若事后按 ⌘Z 撤销，原运行中任务仅还原为已取消（cancelled）静态快照，不会自动重启后台任务。',
  ];
  if ((confirm.affectedQueuedCount ?? 0) > 0) {
    impacts.push(`联动保护：${confirm.affectedQueuedCount} 张下游排队追问卡将自动取消排队并退回可编辑草稿。`);
  }
  return {
    title: '边界确认：停止运行中任务并删除',
    summary: `将停止 ${confirm.runningCount} 个运行中任务并删除共 ${confirm.totalCount} 个节点，运行进度不可恢复。`,
    impacts,
    cancelLabel: '取消',
    confirmLabel: '停止任务并删除',
    stoppingLabel: `正在停止 ${confirm.runningCount} 个运行中任务…`,
  };
}
