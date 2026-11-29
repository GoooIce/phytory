import type { CanvasExecution } from './canvas-execution-state.ts';
import type { Snapshot } from './history.ts';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';
import { isManagedControlTask } from './opportunity-stop-intent.ts';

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
  /** Extensible hook for #21 queued follow-up protection. */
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
  /** Optional count of queued follow-up cards impacted by deleting these nodes (#21). */
  affectedQueuedCount?: number;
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
      ...(input.affectedQueuedCount !== undefined ? { affectedQueuedCount: input.affectedQueuedCount } : {}),
      stopping: false,
    },
  };
}

/**
 * Produce a static undo snapshot where every stopped running node is forced to
 * `cancelled` so a subsequent Cmd/Ctrl+Z never restarts any background task.
 */
export function buildSafeStoppedSnapshot(
  nodes: readonly WorkbenchNode[],
  edges: readonly WorkbenchEdge[],
  runningIds: ReadonlySet<string>,
): Snapshot {
  const safeNodes = nodes.map((node) => {
    if (!runningIds.has(node.id)) return node;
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
  });
  return { nodes: safeNodes, edges: [...edges] };
}

export function formatOrdinaryDeleteToastText(counts: { nodeCount: number; edgeCount: number }): string {
  if (counts.nodeCount > 0) return `已删除 ${counts.nodeCount} 个节点`;
  if (counts.edgeCount > 0) return `已删除 ${counts.edgeCount} 条连线`;
  return '已删除所选内容';
}

export function formatBoundaryDeleteStoppedToastText(confirm: Pick<DeleteBoundaryConfirm, 'runningCount' | 'totalCount'>): string {
  return `已停止 ${confirm.runningCount} 个运行中任务并删除 ${confirm.totalCount} 个节点`;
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
