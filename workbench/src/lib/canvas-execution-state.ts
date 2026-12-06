/** Local execution receipt and leaf question schemas. Scientific validation remains on EvidenceRecord. */
import type { ResearchTaskOptions, ResearchTaskStatus } from './host-bridge.ts';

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
