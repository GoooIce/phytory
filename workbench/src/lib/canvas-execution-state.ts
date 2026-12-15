/** Local execution receipt and leaf question schemas. Scientific validation remains on EvidenceRecord. */
import type { ResearchTaskOptions, ResearchTaskStatus } from './host-bridge.ts';
import type { StorageLike } from './host-environment-port.ts';

export interface ResearchQuestion {
  id: string;
  question: string;
  header?: string;
  detail?: string;
  options?: { label: string; description?: string; recommended?: boolean }[];
  multiSelect?: boolean;
  recommendedOption?: string;
  recommendedOptions?: string[];
  recommendationRationale?: string;
}

export interface ResearchQuestionAnswer {
  id: string;
  selected: string[];
  custom?: string;
}

export interface ResearchQuestionReply {
  key: string;
  sessionId: string;
  requestId: string;
  callId: string;
  answers: ResearchQuestionAnswer[];
  state: 'submitting' | 'submitted' | 'recorded' | 'cancelled' | 'unknown';
  error?: string;
}
export interface CanvasAssociationIntent {
  version: 1;
  projectName: string;
  state: 'pending' | 'recorded';
}
export interface CanvasAssociationRepairIdentity {
  version: 1;
  projectId: string;
  nodeId: string;
  attemptId: string;
  sessionId: string;
  requestId?: string;
}
export interface CanvasExecution {
  version: 1;
  projectId: string;
  nodeId: string;
  attemptId: string;
  startedAt: string;
  delivery: 'preparing' | 'submitting' | 'accepted' | 'rejected' | 'unknown';
  sessionId?: string;
  requestId?: string;
  userMessageId?: string;
  turn?: number;
  turnSeq?: number;
  endSeq?: number;
  endReason?: string;
  observation: 'unobserved' | 'running' | 'completed' | 'ended' | 'ambiguous';
  error?: string;
  task?: ResearchTaskOptions;
  taskStatus?: ResearchTaskStatus;
  /** Latest reply (kept in sync with `questionReplies.at(-1)` for backward compatibility). */
  questionReply?: ResearchQuestionReply;
  /** Unlimited multi-turn `ask_user_question` reply history on a single node/session. */
  questionReplies?: ResearchQuestionReply[];
  associationIntent?: CanvasAssociationIntent;
}

/** A persisted in-flight write is ambiguous after reload, never retryable. */
export function decodeCanvasExecution(value: unknown): CanvasExecution | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const r = value as Record<string, unknown>;
  if (r.version !== 1 || ['projectId', 'nodeId', 'attemptId', 'startedAt'].some((key) => typeof r[key] !== 'string' || !r[key])) return undefined;
  if (!['preparing', 'submitting', 'accepted', 'rejected', 'unknown'].includes(String(r.delivery))) return undefined;
  if (!['unobserved', 'running', 'completed', 'ended', 'ambiguous'].includes(String(r.observation))) return undefined;
  const optionalText = ['sessionId', 'requestId', 'userMessageId', 'endReason', 'error'];
  if (optionalText.some((key) => r[key] !== undefined && typeof r[key] !== 'string')) return undefined;
  if (['turn', 'turnSeq', 'endSeq'].some((key) => r[key] !== undefined && (!Number.isSafeInteger(r[key]) || Number(r[key]) < 0))) return undefined;
  if (r.associationIntent !== undefined) {
    const intent = r.associationIntent as Partial<CanvasAssociationIntent> | null;
    if (!intent || typeof intent !== 'object' || Array.isArray(intent) || intent.version !== 1
      || typeof intent.projectName !== 'string' || intent.projectName.trim() === ''
      || (intent.state !== 'pending' && intent.state !== 'recorded')) return undefined;
  }
  return { ...(r as unknown as CanvasExecution), delivery: r.delivery === 'preparing' || r.delivery === 'submitting' ? 'unknown' : r.delivery as CanvasExecution['delivery'] };
}

export function executionLabel(execution: CanvasExecution, subject: '执行' | '咨询' = '执行'): string {
  if (execution.observation === 'completed') return `${subject}已结束`;
  if (execution.observation === 'ended') return `${subject}已停止 · ${execution.endReason ?? '原因未记录'}`;
  if (execution.observation === 'ambiguous') return '请求标识存在歧义，无法归属';
  if (execution.observation === 'running') return `已观察到${subject}回合`;
  const labels = { preparing: `正在创建${subject}会话`, submitting: '正在等待送达回执', accepted: '宿主已接收，等待回合记录', rejected: '宿主拒绝了请求', unknown: '送达未知；只读取记录，不会自动重试' };
  return labels[execution.delivery];
}

// ---------------------------------------------------------------------------
// Synchronous durable execution receipt journal (leaf storage boundary)
// ---------------------------------------------------------------------------

export const CANVAS_EXECUTION_JOURNAL_KEY = 'phytory.canvas-executions.v1';
const journalListeners = new Set<() => void>();

export function subscribeCanvasExecutionReceipts(listener: () => void): () => void {
  journalListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === CANVAS_EXECUTION_JOURNAL_KEY || event.key === null) listener();
  };
  globalThis.addEventListener?.('storage', onStorage);
  return () => {
    journalListeners.delete(listener);
    globalThis.removeEventListener?.('storage', onStorage);
  };
}

/** Receipt identity only. Free-text errors/reasons can contain prompts or secrets. */
export function sanitizeExecutionReceipt(execution: CanvasExecution): CanvasExecution {
  const {
    version,
    projectId,
    nodeId,
    attemptId,
    startedAt,
    delivery,
    observation,
    sessionId,
    requestId,
    userMessageId,
    turn,
    turnSeq,
    endSeq,
    task,
    questionReply,
    questionReplies,
    associationIntent,
  } = execution;
  const sanitizedReplies = Array.isArray(questionReplies) && questionReplies.length > 0
    ? questionReplies.map(item => ({ ...item, answers: [], error: undefined }))
    : undefined;
  return {
    version,
    projectId,
    nodeId,
    attemptId,
    startedAt,
    delivery,
    observation,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(requestId === undefined ? {} : { requestId }),
    ...(userMessageId === undefined ? {} : { userMessageId }),
    ...(turn === undefined ? {} : { turn }),
    ...(turnSeq === undefined ? {} : { turnSeq }),
    ...(endSeq === undefined ? {} : { endSeq }),
    ...(task
      ? {
        task: {
          taskId: task.taskId,
          maxCalls: task.maxCalls,
          deadlineMs: task.deadlineMs,
          ...(task.protocol ? { protocol: task.protocol } : {}),
          ...(task.datasetVersion ? { datasetVersion: task.datasetVersion } : {}),
          ...(task.compareExplanations === undefined ? {} : { compareExplanations: task.compareExplanations }),
        },
      }
      : {}),
    ...(associationIntent
      ? {
        associationIntent: {
          version: associationIntent.version,
          projectName: associationIntent.projectName,
          state: associationIntent.state,
        },
      }
      : {}),
    ...(questionReply ? { questionReply: { ...questionReply, answers: [], error: undefined } } : {}),
    ...(sanitizedReplies ? { questionReplies: sanitizedReplies } : {}),
  };
}

/** In-flight delivery decodes as unknown; reading this index never resubmits. */
export function listCanvasExecutions(executionJournal?: StorageLike): CanvasExecution[] {
  const storage = executionJournal ?? globalThis.localStorage;
  const raw = storage.getItem(CANVAS_EXECUTION_JOURNAL_KEY);
  if (raw === null) return [];
  const entries: unknown = JSON.parse(raw);
  if (!Array.isArray(entries)) throw new Error('本地执行回执索引无法读取');
  return entries.map(entry => {
    const decoded = decodeCanvasExecution(entry);
    if (decoded === undefined) throw new Error('本地执行回执索引包含无效记录');
    return sanitizeExecutionReceipt(decoded);
  });
}

/** Synchronous durable boundary: storage errors must stop prompt admission. */
export function journalCanvasExecution(execution: CanvasExecution, executionJournal?: StorageLike): void {
  if (decodeCanvasExecution(execution) === undefined) throw new Error('执行回执无效');
  const storage = executionJournal ?? globalThis.localStorage;
  const entries = listCanvasExecutions(storage);
  const index = entries.findIndex(
    entry => entry.projectId === execution.projectId
      && entry.nodeId === execution.nodeId
      && entry.attemptId === execution.attemptId,
  );
  if (index < 0) entries.push(sanitizeExecutionReceipt(execution));
  else entries[index] = sanitizeExecutionReceipt(execution);
  storage.setItem(CANVAS_EXECUTION_JOURNAL_KEY, JSON.stringify(entries));
  for (const listener of journalListeners) {
    try { listener(); } catch { /* readers own their errors */ }
  }
}
