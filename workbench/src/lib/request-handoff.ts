import { writeClipboardText } from './browser-compat.ts';
// Explicit delivery to the dsh host; never pick a replacement session or retry.
import type { WorkbenchNodeData } from './model.ts';
import { followupSession, hostRejected, openDshSession, openHostChat } from './host-bridge.ts';
import { researchQuestionIdentityIssues } from './structured-research/index.ts';

export type RequestTarget =
  | { kind: 'session'; session: { id: string; title: string | null } }
  | { kind: 'manual' };

export interface DeliveryResult {
  /** Browser observations, not host job status. `sent` requires an ACK. */
  delivery: Exclude<NonNullable<WorkbenchNodeData['researchDelivery']>, 'pending'>;
  sessionId: string | null;
  sessionLabel: string | null;
  openedChat: boolean;
  error: string | null;
}

const inFlight = new Map<string, Promise<DeliveryResult>>();

export function handOffQuestion(question: string, target: RequestTarget): Promise<DeliveryResult> {
  const issues = researchQuestionIdentityIssues(question);
  if (issues.length) return Promise.reject(new Error(issues.join('\n')));
  const key = JSON.stringify([target.kind === 'session' ? target.session.id : null, question]);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const request = deliver(question, target).finally(() => inFlight.delete(key));
  inFlight.set(key, request);
  return request;
}

async function deliver(question: string, target: RequestTarget): Promise<DeliveryResult> {
  if (target.kind === 'manual') {
    let copied = false;
    try {
      await writeClipboardText(question); copied = true;
    } catch { /* Keep the exact question visible for manual copying. */ }
    return {
      delivery: 'manual', sessionId: null, sessionLabel: null,
      openedChat: openHostChat(), error: copied ? null : '自动复制失败；请从问题预览手动复制。',
    };
  }
  const { id, title } = target.session;
  const result = { sessionId: id, sessionLabel: title ?? id, openedChat: false, error: null };
  try {
    const receipt = await followupSession(id, question);
    if (receipt?.accepted === false) return { ...result, delivery: 'failed', error: 'dsh 拒绝了请求。' };
    if (receipt?.accepted !== true) return { ...result, delivery: 'unknown', error: '没有收到可验证的 accepted 回执。' };
  } catch (caught) {
    return {
      ...result, delivery: hostRejected(caught) ? 'failed' : 'unknown',
      error: caught instanceof Error ? caught.message : String(caught),
    };
  }
  openDshSession(id);
  return { ...result, delivery: 'sent' };
}

export function deliveryMessage(result: DeliveryResult): string {
  const target = result.sessionId === null ? '' : `${result.sessionLabel ?? result.sessionId}（${result.sessionId}）`;
  if (result.delivery === 'sent') return `dsh 会话 ${target} 已确认接收；执行结果需在该会话查看。`;
  if (result.delivery === 'failed') return `dsh 会话 ${target} 已拒绝请求；未切换到其他会话。${result.error ?? ''}`;
  if (result.delivery === 'unknown') return `dsh 会话 ${target} 的送达结果未知，可能已经执行。请先核对该会话；不会自动重试。${result.error ?? ''}`;
  return `${result.error ?? '问题已复制。'}${result.openedChat ? '已打开 dsh 手动会话入口。' : '请在 dsh 打开目标会话。'}尚未发送；粘贴并发送后才会执行。`;
}
