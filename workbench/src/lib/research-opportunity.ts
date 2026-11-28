import { decodeOpportunityEnd, decodeOpportunityProduct, decodeOpportunityReceipt, decodeSourceToolResult, decodeProfileToolResult,
  opportunityCitations, resolveOpportunityCitation, type OpportunityCitationResolution, type OpportunityEnd, type OpportunityReceipt,
  type SourceToolResult, type ProfileToolResult } from '../../../packages/workbench-protocols/src/research-opportunity-schema.mjs';
import type { CanvasExecution } from './canvas-execution-state.ts';
import { contentSha256 } from './browser-compat.ts';

type Obj = Record<string, any>;
interface Pair { id: string; name: string; args: Obj; callSeq: number; resultSeq?: number; value?: unknown; success?: boolean }
export interface OpportunityView { execution: CanvasExecution; log?: string; readError?: string; orphaned?: boolean }
export interface ResearchOpportunityProjection {
  state: 'unobserved' | 'running' | 'completed' | 'partial' | 'no_result' | 'unsupported' | 'stopped' | 'cancelled' | 'exhausted' | 'unknown';
  promptText?: string;
  issues: string[];
  citationIssues?: string[];
  receipts: OpportunityReceipt[];
  sourceFailures: Extract<SourceToolResult, { ok: false }>[];
  profileFailures: Extract<ProfileToolResult, { ok: false }>[];
  end?: OpportunityEnd;
}

export const OPPORTUNITY_CITATION_ISSUES = {
  missing_target: '留存记录中没有这个引用目标。',
  invalid_reference: '引用地址格式无效。',
  version_mismatch: '引用版本与原记录不一致。',
  hash_mismatch: '引用的文字 SHA-256 与实际捕获不一致。',
  range_mismatch: 'UTF-16 区间超出捕获内容或截断了一个字符。',
  quote_mismatch: '摘录与原记录中的指定区间不一致。',
} satisfies Record<Extract<OpportunityCitationResolution, { ok: false }>['reason'], string>;
export function sameOpportunityValue(a: unknown, b: unknown): boolean {
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}
async function textHash(text: string): Promise<string> {
  return contentSha256(text);
}
function content(parts: unknown): string {
  if (!Array.isArray(parts) || !parts.every(part => part?.type === 'text' && typeof part.text === 'string')) throw new Error('原生文本内容无法核对');
  return parts.map(part => part.text).join('');
}
function object(value: unknown): Obj {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('原生调用内容无法核对');
  return parsed;
}
function requireMatch(ok: unknown, reason: string): asserts ok { if (!ok) throw new Error(reason); }

/** A control projection of paired native events. It never parses model prose as a receipt. */
export async function projectResearchOpportunity(view: OpportunityView): Promise<ResearchOpportunityProjection> {
  const out: ResearchOpportunityProjection = { state: 'unobserved', issues: [], receipts: [], sourceFailures: [], profileFailures: [] };
  if (!view.log) { if (view.readError || view.orphaned) out.state = 'unknown'; return out; }
  const e = view.execution;
  try {
    requireMatch(e.task?.protocol === 'research-opportunity.v1' && e.sessionId && e.requestId && e.userMessageId && e.turn && e.turnSeq !== undefined, '原生研究身份尚未完整读回');
    const events: Obj[] = [];
    const lines = view.log.split('\n');
    let torn = false;
    for (let index = 0; index < lines.length; index++) {
      if (!lines[index].trim()) continue;
      try { events.push(object(JSON.parse(lines[index]))); }
      catch { if (index === lines.length - 1) { torn = true; break; } throw new Error('原生日志内容损坏'); }
    }
    const headers = events.filter(event => event.type === 'session');
    requireMatch(headers.length === 1 && headers[0].id === e.sessionId, '原生日志会话不匹配');
    let lastSeq = -1;
    for (const event of events) {
      if (event.type === 'session' && event.seq === undefined) continue;
      requireMatch(Number.isSafeInteger(event.seq) && event.seq > lastSeq, '原生日志序号冲突');
      lastSeq = event.seq;
    }
    const starts = events.filter(event => event.type === 'turn/start');
    const users = events.filter(event => event.type === 'user/message' && (event.data?.source?.kind ?? 'user') === 'user');
    requireMatch(starts.length === 1 && starts[0].seq === e.turnSeq && starts[0].data?.turn === e.turn && users.length === 1
      && users[0].seq > e.turnSeq && users[0].data?.id === e.userMessageId && users[0].data?.source?.rpcId === e.requestId, '原生请求或回合不匹配');
    out.promptText = content(users[0].data.content);
    const pairs = new Map<string, Pair>();
    let nativeEnd: Obj | undefined;
    for (const event of events) {
      if (event.seq <= e.turnSeq) continue;
      if (event.type === 'turn/end') {
        requireMatch(!nativeEnd && event.data?.turn === e.turn, '原生结束回合冲突'); nativeEnd = event; continue;
      }
      if (!['tool/call', 'tool/result'].includes(event.type)) continue;
      requireMatch(!nativeEnd, '原生回合结束后出现工具记录');
      const data = object(event.data);
      requireMatch(data.turn === undefined || data.turn === e.turn, '工具记录属于其他回合');
      if (event.type === 'tool/call') {
        requireMatch(typeof data.callId === 'string' && data.callId && typeof data.name === 'string' && !pairs.has(data.callId), '工具调用身份重复或缺失');
        pairs.set(data.callId, { id: data.callId, name: data.name, args: object(data.arguments), callSeq: event.seq });
      } else {
        const message = object(data.message);
        const pair = pairs.get(message.toolCallId);
        requireMatch(pair && pair.resultSeq === undefined && message.source?.kind === 'tool'
          && message.source.callId === pair.id && typeof message.isError === 'boolean', '原生工具结果归属不匹配');
        pair.resultSeq = event.seq; pair.success = message.isError === false;
        try { pair.value = JSON.parse(content(message.content)); } catch { pair.success = false; }
      }
    }
    const snapshots: Pick<OpportunityReceipt, 'sourceSnapshots' | 'profileSnapshots'> = { sourceSnapshots: [], profileSnapshots: [] };
    const noteRejectedCitations = (pair: Pair) => {
      if (out.receipts.length) return;
      const product = decodeOpportunityProduct(pair.args.product);
      if (!product.ok) return;
      const beforePublication = ({ callId }: { callId: string }) => (pairs.get(callId)?.resultSeq ?? Infinity) < pair.callSeq;
      const prior = { sourceSnapshots: snapshots.sourceSnapshots.filter(beforePublication), profileSnapshots: snapshots.profileSnapshots.filter(beforePublication) };
      for (const ref of opportunityCitations(product.value)) {
        const result = resolveOpportunityCitation(ref, prior);
        if (!result.ok) {
          const message = OPPORTUNITY_CITATION_ISSUES[result.reason];
          const issues = out.citationIssues ??= [];
          if (!issues.includes(message)) issues.push(message);
        }
      }
    };
    for (const pair of pairs.values()) {
      if (pair.success && pair.name === 'read_opportunity_source') {
        const source = decodeSourceToolResult(pair.value);
        requireMatch(source.ok && source.value.callId === pair.id, '来源读取凭据无法核对');
        if (source.value.ok) snapshots.sourceSnapshots.push(source.value);
        else out.sourceFailures.push(source.value);
      }
      if (pair.success && pair.name === 'read_opportunity_profile') {
        const profile = decodeProfileToolResult(pair.value);
        requireMatch(profile.ok && profile.value.callId === pair.id, '概况读取凭据无法核对');
        if (profile.value.ok) snapshots.profileSnapshots.push(profile.value);
        else out.profileFailures.push(profile.value);
      }
      if (pair.resultSeq === undefined || pair.name !== 'publish_research_opportunity') continue;
      if (!pair.success || (pair.value as Obj)?.ok === false) { noteRejectedCitations(pair); continue; }
      const decoded = decodeOpportunityReceipt(pair.value);
      if (!decoded.ok && decoded.errors.some(item => item.code === 'CITATION_MISMATCH')) noteRejectedCitations(pair);
      requireMatch(decoded.ok, '研究发表凭据无法核对');
      const r = decoded.value, b = r.binding;
      requireMatch(b.taskId === e.task.taskId && b.sessionId === e.sessionId && b.requestId === e.requestId && b.userMessageId === e.userMessageId
        && b.turn === e.turn && b.turnSeq === e.turnSeq && b.publicationCallId === pair.id && sameOpportunityValue(pair.args, { product: r.product }), '研究发表与原请求不匹配');
      for (const snapshot of [...r.sourceSnapshots, ...r.profileSnapshots]) {
        const input = pairs.get(snapshot.callId);
        requireMatch(input?.success && input.resultSeq !== undefined && input.resultSeq < pair.callSeq
          && input.name === ('snapshot' in snapshot ? 'read_opportunity_source' : 'read_opportunity_profile')
          && sameOpportunityValue(input.value, snapshot), '研究来源与实际配对读取不匹配');
        if ('snapshot' in snapshot) requireMatch(await textHash(snapshot.snapshot.text) === snapshot.snapshot.capture.textSha256, '来源文字 hash 与捕获内容不匹配');
      }
      delete out.citationIssues;
      out.receipts.push(r);
    }
    const ends = [...pairs.values()].filter(pair => pair.name === 'end_research_opportunity' && pair.success && (pair.value as Obj)?.ok === true);
    requireMatch(ends.length <= 1, '研究结束凭据存在歧义');
    if (ends.length) {
      const pair = ends[0], decoded = decodeOpportunityEnd(pair.value);
      requireMatch(decoded.ok, '研究结束凭据无法核对');
      const end = decoded.value;
      requireMatch(end.taskId === e.task.taskId && end.requestId === e.requestId && end.outcome === pair.args.outcome
        && sameOpportunityValue(end.gaps, pair.args.gaps) && sameOpportunityValue(end.publicationCallIds, out.receipts.map(r => r.binding.publicationCallId))
        && (end.outcome !== 'completed' || out.receipts.length > 0), '研究结束与发表记录不匹配');
      requireMatch(out.receipts.every(r => pairs.get(r.binding.publicationCallId)!.resultSeq! < pair.callSeq), '研究发表晚于结束');
      for (const later of pairs.values()) {
        if (later.callSeq <= pair.callSeq) continue;
        if (later.resultSeq === undefined) { torn = true; out.issues.push('结束后的调用结果未知'); }
        else requireMatch(later.success === false || (later.value as Obj)?.ok === false, '研究结束后出现未拒绝的工具调用');
      }
      out.end = end;
    }
    const terminal = e.taskStatus?.status;
    if (terminal === 'cancelled' || terminal === 'exhausted') out.state = terminal;
    else if (view.readError || view.orphaned || torn || terminal === 'unknown' || terminal === 'disposed') out.state = 'unknown';
    else if (out.end && nativeEnd?.data?.reason?.kind === 'completed') out.state = out.end.outcome;
    else if (nativeEnd) out.state = 'unknown';
    else out.state = 'running';
  } catch (error) {
    out.state = 'unknown'; out.receipts = [];
    out.issues.push(error instanceof Error ? error.message : String(error));
  }
  return out;
}
