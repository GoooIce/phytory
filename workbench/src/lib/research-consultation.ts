import { decodeConsultationReceipt, decodeConsultationResult, type ConsultationReceipt } from '../../../packages/workbench-protocols/src/research-consultation-schema.mjs';
import type { CanvasExecution } from './canvas-execution-state.ts';
import { sameOpportunityValue } from './research-opportunity.ts';

type Obj = Record<string, any>;
interface ConsultationView { execution: CanvasExecution; log?: string; readError?: string; orphaned?: boolean }
interface Call { id: string; name: string; args: Obj; resultSeq?: number }

export interface ResearchConsultationProjection {
  state: 'unobserved' | 'running' | 'completed' | 'cancelled' | 'exhausted' | 'unknown';
  issues: string[];
  promptText?: string;
  receipt?: ConsultationReceipt;
}

function requireMatch(ok: unknown, reason: string): asserts ok { if (!ok) throw new Error(reason); }
function object(value: unknown): Obj {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  requireMatch(parsed && typeof parsed === 'object' && !Array.isArray(parsed), '原生记录不是对象');
  return parsed;
}
function content(parts: unknown): string {
  requireMatch(Array.isArray(parts) && parts.length > 0
    && parts.every(part => part?.type === 'text' && typeof part.text === 'string'), '原生文本内容无法核对');
  return parts.map(part => part.text).join('');
}

/** Only paired native control events can publish a consultation; model prose has no authority. */
export function projectResearchConsultation(view: ConsultationView): ResearchConsultationProjection {
  const out: ResearchConsultationProjection = { state: 'unobserved', issues: [] };
  if (view.readError || view.orphaned) {
    out.state = 'unknown';
    out.issues.push(view.readError || '原生会话不可读取');
    return out;
  }
  if (!view.log?.trim()) return out;
  const e = view.execution;
  try {
    requireMatch(e.task?.protocol === 'research-consultation.v1' && e.task.taskId && e.sessionId && e.requestId && e.userMessageId
      && Number.isSafeInteger(e.turn) && e.turn! > 0 && Number.isSafeInteger(e.turnSeq) && e.turnSeq! >= 0, '原生咨询身份尚未完整读回');
    const events: Obj[] = [];
    const lines = view.log.trimEnd().split('\n');
    let torn = false;
    for (let index = 0; index < lines.length; index++) {
      if (!lines[index].trim()) continue;
      try { events.push(object(JSON.parse(lines[index]))); }
      catch {
        if (index !== lines.length - 1) throw new Error('原生日志内容损坏');
        torn = true;
      }
    }
    const headers = events.filter(event => event.type === 'session');
    requireMatch(headers.length === 1 && events[0] === headers[0] && headers[0].id === e.sessionId, '原生日志会话不匹配');
    let lastSeq = -1;
    for (const event of events) {
      if (event.type === 'session' && event.seq === undefined) continue;
      requireMatch(Number.isSafeInteger(event.seq) && event.seq > lastSeq, '原生日志序号冲突');
      lastSeq = event.seq;
    }
    const starts = events.filter(event => event.type === 'turn/start');
    const users = events.filter(event => event.type === 'user/message' && (event.data?.source?.kind ?? 'user') === 'user');
    requireMatch(starts.length === 1 && starts[0].seq === e.turnSeq && starts[0].data?.turn === e.turn
      && users.length === 1 && users[0].seq > e.turnSeq! && users[0].data?.id === e.userMessageId
      && users[0].data?.source?.rpcId === e.requestId, '原生请求或回合不匹配');
    out.promptText = content(users[0].data.content);
    const calls = new Map<string, Call>();
    let nativeEnd: Obj | undefined;
    let receipt: ConsultationReceipt | undefined;
    for (const event of events) {
      if (!['tool/call', 'tool/result', 'turn/end'].includes(event.type)) continue;
      requireMatch(event.seq > users[0].seq && !nativeEnd, '原生工具或结束记录不在本次请求内');
      const data = object(event.data);
      requireMatch(data.turn === undefined || data.turn === e.turn, '原生记录属于其他回合');
      if (event.type === 'turn/end') {
        requireMatch(data.turn === e.turn, '原生结束回合不匹配');
        nativeEnd = event;
        continue;
      }
      requireMatch(!receipt, '咨询提交成功后出现迟到工具记录');
      if (event.type === 'tool/call') {
        requireMatch(typeof data.callId === 'string' && data.callId && !calls.has(data.callId), '工具调用身份重复或缺失');
        requireMatch(data.name === 'finish_consultation' || data.name === 'ask_user_question', '咨询出现未授权工具');
        calls.set(data.callId, { id: data.callId, name: data.name, args: object(data.arguments) });
        continue;
      }
      const message = object(data.message), call = calls.get(message.toolCallId);
      requireMatch(call && call.resultSeq === undefined && message.source?.kind === 'tool'
        && message.source.callId === call.id && typeof message.isError === 'boolean', '原生工具结果归属不匹配');
      call.resultSeq = event.seq;
      if (call.name !== 'finish_consultation' || message.isError) continue;
      const value = object(JSON.parse(content(message.content)));
      if (value.ok === false) continue;
      const decoded = decodeConsultationReceipt(value), result = decodeConsultationResult(call.args.result);
      requireMatch(decoded.ok && result.ok, '咨询提交或回执不符合协议');
      const r = decoded.value, b = r.binding;
      requireMatch(b.taskId === e.task.taskId && b.sessionId === e.sessionId && b.requestId === e.requestId
        && b.userMessageId === e.userMessageId && b.turn === e.turn && b.turnSeq === e.turnSeq
        && b.publicationCallId === call.id && sameOpportunityValue(call.args, { result: r.result })
        && sameOpportunityValue(result.value, r.result), '咨询回执与原生请求或提交内容不匹配');
      receipt = r;
    }
    const status = e.taskStatus;
    if (status) requireMatch(status.taskId === e.task.taskId && status.sessionId === e.sessionId
      && (status.requestId === undefined || status.requestId === e.requestId), '咨询任务状态归属不匹配');
    if (torn) {
      out.state = 'unknown';
      out.issues.push('原生日志尾部尚未完整读回');
    } else if (status?.status === 'cancelled' || status?.status === 'exhausted') out.state = status.status;
    else if (nativeEnd) {
      if (nativeEnd.data?.reason?.kind === 'completed' && receipt
        && [...calls.values()].every(call => call.resultSeq !== undefined)) {
        out.state = 'completed';
        out.receipt = receipt;
      } else {
        out.state = 'unknown';
        out.issues.push('原生回合未完整完成咨询提交');
      }
    } else if (status?.status === 'unknown' || status?.status === 'disposed') {
      out.state = 'unknown';
      out.issues.push('咨询任务状态未知');
    } else out.state = 'running';
  } catch (error) {
    out.state = 'unknown';
    out.issues.push(error instanceof Error ? error.message : String(error));
  }
  return out;
}
