import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createMethodCandidatesClient, methodExtractionAvailable, type MethodCandidate, type MethodCandidateRead, type MethodSourceBinding, type MethodStorage } from '../lib/method-candidates.ts';
import { MethodEvaluationPanel } from './MethodEvaluationPanel.tsx';

/** Optional reader: opening it reads history; only explicit extraction invokes dsh. */
export function MethodCandidatePanel({ binding, readOnly = false }: { binding: MethodSourceBinding | null; readOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  return <details className="wb-method-candidates" data-method-candidates="" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>研究方法候选</summary>
    {open ? binding ? <MethodCandidatesBody key={JSON.stringify(binding)} binding={binding} readOnly={readOnly} />
      : <p>此任务尚无完整的任务、请求和回合身份，无法提取方法候选。</p> : null}
  </details>;
}
function MethodCandidatesBody({ binding, readOnly }: { binding: MethodSourceBinding; readOnly: boolean }) {
  const storage = useMemo<MethodStorage | null>(() => { try { return window.localStorage; } catch { return null; } }, []);
  const client = useMemo(() => createMethodCandidatesClient(storage), [storage]);
  const [result, setResult] = useState<MethodCandidateRead | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [initialReview] = useState(() => { try { const value = client.pending(binding); return value?.action === 'review' ? value.review : null; } catch { return null; } });
  const [operator, setOperator] = useState(initialReview?.operator ?? '');
  const [comment, setComment] = useState(initialReview?.comment ?? '');
  const [correction, setCorrection] = useState(initialReview?.correction ?? '');
  const active = useRef(true), locked = useRef(false);
  const { taskId, sessionId, requestId, turn, datasetVersion } = binding;
  const stableBinding = useMemo(
    () => ({ taskId, sessionId, requestId, turn, datasetVersion }),
    [taskId, sessionId, requestId, turn, datasetVersion],
  );
  let pending = null;
  try { pending = client.pending(binding); } catch { /* read() exposes corrupt storage and blocks sending */ }
  const run = useCallback(async (action: () => Promise<MethodCandidateRead>) => {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError(null);
    try { const value = await action(); if (active.current) setResult(value); }
    catch (caught) { if (active.current) setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { if (active.current) { locked.current = false; setBusy(false); } }
  }, []);
  useEffect(() => {
    active.current = true; void run(() => client.read(stableBinding));
    return () => { active.current = false; };
  }, [client, run, stableBinding]);
  const review = (item: MethodCandidate, action: 'keep' | 'correct' | 'reject') => run(() => client.review(binding, {
    requestId: crypto.randomUUID(), candidateId: item.id, expectedHead: item.head, action,
    operator, comment, correction: action === 'correct' ? correction : null,
  }));
  return <div data-method-candidates-source={binding.taskId}>
    <p>独立的方法改进讨论。提取可能消耗模型额度；仅读取本任务的已记录轨迹，最多 6 次工具调用、90 秒。候选未经评估；保留或评语不构成执行审批、科学支持或策略应用。</p>
    <p className="wb-method-scope">任务 {binding.taskId} · 请求 {binding.requestId} · 回合 {binding.turn} · {binding.datasetVersion}</p>
    <div className="wb-method-actions">
      <button type="button" disabled={busy} data-method-refresh="" onClick={() => void run(() => client.read(binding))}>重新读取</button>
      <button type="button" disabled={readOnly || busy || !!pending || !result || !!error || !methodExtractionAvailable(result)} data-method-extract=""
        onClick={() => void run(() => client.extract(binding, crypto.randomUUID()))}>从本任务提取候选</button>
    </div>
    {busy ? <p role="status">正在读取或处理明确请求…</p> : null}
    {error ? <p role="alert" data-method-error="">{error}。内容或送达状态未核实；请先重新读取，不会自动重发。</p> : null}
    {pending ? <div className="wb-method-pending" data-method-pending={pending.requestId}>
      <p>保留的请求：{pending.requestId}；状态尚未核实，仅可重新读取。未查到记录也不能证明未送达；原请求身份继续保留，不能重发或重新编辑。</p>
      {pending.action === 'review' ? <p>{pending.review.operator} · {pending.review.action} · {pending.review.comment}</p> : null}
    </div> : null}
    {result && !result.items.length ? <p data-method-empty="">{pending ? '尚未读到原请求记录；送达状态未知，请继续读取同一请求。' : '本任务尚无方法提取记录。缺少诊断依据时，提取会如实记录「不产生候选」。'}</p> : null}
    {result?.items.map(item => <article key={item.id} className="wb-method-item" data-method-candidate-id={item.id}>
      <p>{item.state === 'complete' ? '已读回方法记录' : item.state === 'pending' ? '提取已登记，结果尚未读回' : '提取结果未知；仅重新读取，不重新执行'}</p>
      <p>提取口径：{item.trace.eligibilityVersion ?? 'confounder_selection-v1（旧版，保留原记录）'}</p>
      <p data-method-source-state={item.sourceState}>{item.sourceState === 'verified' ? '原始来源已核对' : item.sourceState === 'changed' ? '来源与留存快照不一致' : '原始来源暂不可读；以下是留存快照'}</p>
      <p>审查时策略基线 {item.trace.reviewBase.version} · {item.trace.reviewBase.confounder_selection}。源执行策略版本：{item.trace.executionPolicyVersion ?? '未记录'}；工具版本：{item.trace.toolVersion ?? '未记录'}。</p>
      {item.machine?.proposal.outcome === 'no_candidate' ? <p data-method-no-candidate="">不产生候选：{item.machine.proposal.reason}</p> : null}
      {item.machine?.proposal.outcome === 'candidate' ? <>
        <h4>未试用的方法候选</h4>
        <dl>
          <dt>观察到的问题</dt><dd>{item.trace.diagnostics.find(value => value.code === (item.machine?.proposal as { diagnostic?: string }).diagnostic)?.observation}</dd>
          <dt>尚未证实的原因</dt><dd>{item.machine.proposal.causeHypothesis}</dd>
          <dt>拟改动作</dt><dd>{item.machine.proposal.proposedAction}</dd>
          <dt>单键策略</dt><dd>skill · confounder_selection → pre_registered（未应用）</dd>
          <dt>预期效果（未评估）</dt><dd>{item.machine.proposal.expectedEffect}</dd>
          <dt>适用条件</dt><dd>{item.machine.proposal.applicability}</dd>
          <dt>反例</dt><dd>{item.machine.proposal.counterexample}</dd>
          <dt>验证要求</dt><dd>{item.machine.proposal.validationPlan}</dd>
        </dl>
        <fieldset disabled={readOnly || busy || !!pending || item.sourceState !== 'verified'}><legend>独立人工评语</legend>
          <label>署名（未经身份验证）<input maxLength={4000} value={operator} data-method-operator="" onChange={event => setOperator(event.target.value)} /></label>
          <label>保留、驳回或更正的理由<textarea maxLength={4000} value={comment} data-method-comment="" onChange={event => setComment(event.target.value)} /></label>
          <label>更正建议（保留机器原文）<textarea maxLength={4000} value={correction} data-method-correction="" onChange={event => setCorrection(event.target.value)} /></label>
          <div className="wb-method-actions">
            <button type="button" disabled={!operator.trim() || !comment.trim()} data-method-keep="" onClick={() => void review(item, 'keep')}>保留候选</button>
            <button type="button" disabled={!operator.trim() || !comment.trim()} data-method-reject="" onClick={() => void review(item, 'reject')}>驳回候选</button>
            <button type="button" disabled={!operator.trim() || !comment.trim() || !correction.trim()} data-method-correct="" onClick={() => void review(item, 'correct')}>记录更正建议</button>
          </div>
        </fieldset>
        <MethodEvaluationPanel candidateId={item.id} readOnly={readOnly} />
      </> : null}
      <details><summary>精确来源与提案出处</summary>
        <p>来源 hash：{item.trace.sourceHash} · 回合 seq {item.trace.turnSeq}–{item.trace.endSeq} · pipeline {item.trace.pipelineRef ?? '未记录'}</p>
        <p>机器提案：dsh 会话 {item.machine?.reviewer.sessionId ?? '未记录'} · 调用 {item.machine?.reviewer.callId ?? '未记录'}</p>
        <ul data-method-logical-steps="">{item.trace.steps?.map(step => <li key={step.stepId}>逻辑步骤 {step.ordinal} · {step.stepId} · {step.purpose} · 开始 {step.startCallId}（seq {step.startCallSeq}/{step.startResultSeq}）· 结束 {step.endCallId ?? '未记录'}（seq {step.endCallSeq ?? '未记录'}/{step.endResultSeq ?? '未记录'}）</li>)}</ul>
        <ul>{item.trace.calls.map(call => <li key={call.callId}>逻辑步骤 {typeof call.step === 'string' ? call.step : '未记录'} · 原生迭代 {call.nativeStep ?? (typeof call.step === 'number' ? call.step : '未记录')} · {call.tool} · {call.callId} · {call.observationClass === 'technical_failure' ? '技术/协议失败' : call.observationClass === 'scientific_negative' ? '科学阴性' : call.observationClass === 'not_run' ? '未运行' : call.observationClass === 'missing_data' ? '明确缺数据' : '已记录结果'} · seq {call.callSeq}/{call.resultSeq} · {call.resultHash}</li>)}</ul>
      </details>
      <ol data-method-reviews="">{item.reviews.map(event => <li key={event.receipt}>
        {event.action === 'keep' ? '保留' : event.action === 'reject' ? '驳回' : '更正建议'} · {event.attribution.operator}（未经身份验证） · {event.comment}
        {event.correction ? <p>{event.correction}</p> : null}<small>读回凭证：{event.receipt}</small>
      </li>)}</ol>
    </article>)}
  </div>;
}
