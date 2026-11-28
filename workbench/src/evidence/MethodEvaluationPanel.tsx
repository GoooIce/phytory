import { useEffect, useMemo, useRef, useState } from 'react';
import { createMethodEvaluationsClient, methodDecisionBinding, buildMethodDecisionRequest, type MethodEvaluation, type MethodEvaluationRead, type MethodExecutionRequest, type MethodDecisionRequest, type MethodEvaluationStorage } from '../lib/method-evaluations.ts';
import methodEvaluationCss from './method-evaluations.css?inline';

/** Closed readers do nothing. Evaluation and each human decision are explicit. */
export function MethodEvaluationPanel({ candidateId, readOnly = false }: { candidateId: string; readOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  return <details className="wb-method-evaluation" data-method-evaluations={candidateId} onToggle={event => setOpen(event.currentTarget.open)}>
    <style>{methodEvaluationCss}</style><summary>隔离评估与版本使用</summary>
    {open ? <MethodEvaluationBody key={candidateId} candidateId={candidateId} readOnly={readOnly} /> : null}
  </details>;
}
function MethodEvaluationBody({ candidateId, readOnly }: { candidateId: string; readOnly: boolean }) {
  const storage = useMemo<MethodEvaluationStorage | null>(() => { try { return window.localStorage; } catch { return null; } }, []);
  const client = useMemo(() => createMethodEvaluationsClient(storage), [storage]);
  const [value, setValue] = useState<MethodEvaluationRead | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const active = useRef(true), locked = useRef(false);
  let pending = null;
  try { pending = client.pending(candidateId); } catch { /* read exposes the retained-storage error */ }
  const run = async (action: () => Promise<MethodEvaluationRead>) => {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError(null);
    try { const next = await action(); if (active.current) setValue(next); }
    catch (caught) { if (active.current) setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { if (active.current) { locked.current = false; setBusy(false); } }
  };
  useEffect(() => { active.current = true; void run(() => client.read(candidateId)); return () => { active.current = false; }; }, []);
  const send = (request: MethodExecutionRequest) => run(() => client.send(candidateId, request));
  return <div data-method-evaluation-body={candidateId}>
    <p>读取历史不会执行研究。明确评估后，独立 dsh 入口最多 4 次工具调用、300 秒，在隔离副本运行既有固定 dev gate。原科学记录、阈值与正式策略文件保持原样。</p>
    <p>dev gate 通过仅表示可供人工考虑；接纳隔离版本和授权一个新应用任务分别记录。候选评语不构成其中任何授权，也不代表方法已有效。</p>
    <div className="wb-method-evaluation-actions">
      <button type="button" data-method-evaluation-refresh="" disabled={busy} onClick={() => void run(() => client.read(candidateId))}>读取评估与决定</button>
      <button type="button" data-method-evaluation-start="" disabled={readOnly || busy || !!pending || !!error || !value?.preview || value.items.some(item => item.bindingHash === value.preview?.bindingHash)}
        onClick={() => { if (value?.preview) void send({ action: 'evaluate', requestId: crypto.randomUUID(), candidateId, bindingHash: value.preview.bindingHash }); }}>明确开始一次隔离评估</button>
    </div>
    {busy ? <p role="status">正在读取或处理已明确的请求…</p> : null}
    {error ? <p role="alert" data-method-evaluation-error="">{error}。送达与执行结果未核实；请读取原请求，不会自动重发。</p> : null}
    {value?.sourceGap ? <p data-method-evaluation-source-gap="">当前来源或基线缺口：{value.sourceGap}。留存历史仍可查看，新执行需重新核对。</p> : null}
    {pending ? <div data-method-evaluation-pending={pending.request.requestId}>
      <p>保留的 {pending.request.action} 请求：{pending.request.requestId}。状态尚未核实，仅可重新读取。未查到记录也不能证明未送达；原请求身份继续保留，不能重发或重新编辑。</p>
      {pending.request.action !== 'evaluate' ? <p>{pending.request.operator} · {pending.request.reason}</p> : null}
    </div> : null}
    {value?.preview ? <details><summary>本次可评估范围与固定规则</summary>
      <ScopeText scope={value.preview.plan.scope} />
      <p>候选内容 {value.preview.plan.machineHash} · 来源 {value.preview.plan.sourceHash}</p>
      <p>基线 {value.preview.plan.skill.version} / {value.preview.plan.harness.version} · {value.preview.plan.evaluationContract.gateSemanticsVersion} / {value.preview.plan.evaluationContract.gateAssetVersion}</p>
      <p>绑定 {value.preview.bindingHash} · 仅 skill.confounder_selection：strongest → pre_registered（现有 hash-first 选择器）。</p>
    </details> : null}
    {value && !value.items.length ? <p data-method-evaluation-empty="">{pending ? '尚未读到原请求记录；送达与执行状态未知，请继续读取同一请求。' : '此候选尚无评估记录。'}</p> : null}
    {value?.items.map(item => <article key={item.id} data-method-evaluation-id={item.id}>
      <h5>{stateText[item.state]}</h5><p className="wb-method-evaluation-id">{item.id}</p>
      <ScopeText scope={item.plan.scope} />
      <p>源科学结论：{item.plan.sourceOutcome}（保持原结论）；方法效果尚无独立最终证据。</p>
      <details><summary>固定输入快照</summary><pre>{JSON.stringify(item.plan.inputManifest ?? { status: 'not_recorded', reason: '旧记录未绑定输入内容，不能补记为当前快照。' }, null, 2)}</pre></details>
      {value?.preview && value.preview.bindingHash !== item.bindingHash ? <p>此历史评估与当前候选或基线绑定不同，禁止接纳或新用；历史与撤回记录仍可读。</p> : null}
      {item.plan.applicationCompatibility === 'inapplicable_legacy_ln_writer' ? <p>应用能力缺口：当前原生 application writer 仅选择 LN 新种子，不能用于此来源口径。不会替换条件或转移来源身份。</p> : null}
      {item.result ? <>
        <p data-method-evaluation-verdict={item.result.decision}>固定 dev gate：{item.result.decision} · {item.result.reason}</p>
        <p>评估规则 {item.result.gate.gateSemanticsVersion} / {item.result.gate.gateAssetVersion}；同一任务集合：{item.result.comparison.sameTaskSet ? '是' : '未核实'}；任务检查数 {item.result.comparison.taskDenominator}。</p>
        <p>独立最终效果的任务分母：{item.result.comparison.independentTaskDenominator ?? '未建立'}。{item.result.comparison.independenceGap}</p>
        <details><summary>逐任务、相关任务族与资源记账</summary><pre>{JSON.stringify(item.result.comparison, null, 2)}</pre></details>
        <details><summary>原始固定评估报告</summary><pre>{JSON.stringify(item.result.report, null, 2)}</pre></details>
        {item.result.acceptance ? <p data-method-accepted-version={item.result.acceptance.version}>隔离接纳版本 {item.result.acceptance.version} · artifact {item.result.acceptance.artifact.id} · parent {item.result.acceptance.artifact.parentVersion} · 内容 {item.result.acceptance.policyHash}</p> : null}
        {item.result.application ? <details open><summary>实际新应用批次与策略消费</summary><p>{item.result.application.boundary}</p><pre>{JSON.stringify(item.result.application, null, 2)}</pre></details> : null}
      </> : <p>尚无已读回的评估结果；不会当作成功或再次执行。</p>}
      {item.applicationGap ? <p data-method-application-gap="">新应用范围缺口：{item.applicationGap}</p> : null}
      {item.applicationPreview ? <div data-method-application-preview=""><p>与原始来源配对分开：以下是待明确授权的一条新任务，不代表方法可泛化。</p><ScopeText scope={item.applicationPreview.target} /><p>新边 {item.applicationPreview.target.edgeId} · 仅 1 条 · 版本 {item.applicationPreview.target.skillVersion} · 目标 hash {item.applicationPreview.targetHash}</p></div> : null}
      <MethodDecision item={item} blocked={readOnly || busy || !!pending || item.operations.some(operation => operation.state !== 'complete')}
        sourceGap={!!value?.sourceGap || value?.preview?.bindingHash !== item.bindingHash} retained={pending?.request.action !== 'evaluate' && pending?.request.evaluationId === item.id ? pending.request : null} onSend={send} />
      <details><summary>执行出处与独立人工决定历史</summary>
        <p>记录 head {item.head ?? '未记录'} · cycle {item.result?.cycleId ?? '未记录'}</p>
        <ul>{item.operations.map(operation => <li key={operation.id}>{operation.action} · {operation.state} · {operation.id} · dsh {operation.executor?.sessionId ?? '未记录'} / {operation.executor?.callId ?? '未记录'}</li>)}</ul>
        <pre data-method-evaluation-history="">{JSON.stringify(item.history, null, 2)}</pre>
      </details>
    </article>)}
  </div>;
}
const stateText = { pending: '评估待读回', eligible: '固定 dev gate 通过，尚未人工接纳', rejected: '评估拒绝，不生效', accepted: '已接纳隔离版本，应用需另行授权', applied: '隔离新任务已实际消费版本', unknown: '执行结果未知，仅可读回', withdrawn: '已撤回，禁止新用', superseded: '已标记替代，禁止新用' };
const actionText = { accept: '接纳此隔离版本', apply: '授权一个新应用任务', withdraw: '撤回后续使用', supersede: '标记已替代并停止新用' };
function ScopeText({ scope }: { scope: { datasetVersion: string; condition: string; srcType: string; srcId: string; dstType: string; dstId: string } }) {
  return <p className="wb-method-evaluation-scope">{scope.datasetVersion} · {scope.condition} · {scope.srcType}:{scope.srcId} → {scope.dstType}:{scope.dstId}</p>;
}
function MethodDecision({ item, blocked, sourceGap, retained, onSend }: { item: MethodEvaluation; blocked: boolean; sourceGap: boolean; retained: MethodDecisionRequest | null; onSend: (request: MethodExecutionRequest) => Promise<void> }) {
  const [action, setAction] = useState<MethodDecisionRequest['action'] | null>(retained?.action ?? null);
  const [operator, setOperator] = useState(retained?.operator ?? '');
  const [reason, setReason] = useState(retained?.reason ?? '');
  if (['pending', 'unknown', 'withdrawn', 'superseded'].includes(item.state)) return null;
  const choose = (next: MethodDecisionRequest['action']) => { setAction(next); };
  return <div>
    <div className="wb-method-evaluation-actions">
      {item.state === 'eligible' ? <button type="button" data-method-decision="accept" disabled={blocked || sourceGap} onClick={() => choose('accept')}>{actionText.accept}…</button> : null}
      {item.state === 'accepted' ? <button type="button" data-method-decision="apply" disabled={blocked || sourceGap || !item.applicationPreview} onClick={() => choose('apply')}>{actionText.apply}…</button> : null}
      <button type="button" data-method-decision="withdraw" disabled={blocked} onClick={() => choose('withdraw')}>{actionText.withdraw}…</button>
      {item.result?.acceptance ? <button type="button" data-method-decision="supersede" disabled={blocked} onClick={() => choose('supersede')}>{actionText.supersede}…</button> : null}
    </div>
    {action ? <MethodDecisionForm key={methodDecisionBinding(item, action)} item={item} action={action} blocked={blocked || (sourceGap && (action === 'accept' || action === 'apply'))}
      operator={operator} reason={reason} setOperator={setOperator} setReason={setReason} onSend={onSend} onCancel={() => setAction(null)} /> : null}
  </div>;
}
function MethodDecisionForm({ item, action, blocked, operator, reason, setOperator, setReason, onSend, onCancel }: {
  item: MethodEvaluation; action: MethodDecisionRequest['action']; blocked: boolean; operator: string; reason: string;
  setOperator: (value: string) => void; setReason: (value: string) => void; onSend: (request: MethodExecutionRequest) => Promise<void>; onCancel: () => void;
}) {
  // A new displayed head/version/target remounts this form. Text is owned above;
  // authority checkboxes are fresh, including A -> B -> A refreshes.
  const [binding] = useState(() => methodDecisionBinding(item, action));
  const [confirmed, setConfirmed] = useState(false), [scopeConfirmed, setScopeConfirmed] = useState(false);
  return <form onSubmit={event => {
      event.preventDefault(); if (!confirmed || blocked || !operator.trim() || !reason.trim() || (action === 'apply' && (!scopeConfirmed || !item.applicationPreview))) return;
      const request = buildMethodDecisionRequest(item, { action, requestId: crypto.randomUUID(), operator, reason, consent: { binding, confirmed, scopeConfirmed } });
      void onSend(request).then(() => { setConfirmed(false); setScopeConfirmed(false); });
    }}><fieldset disabled={blocked}><legend>{actionText[action]} · 独立明确决定</legend>
      <p>署名未经身份验证。此决定只绑定本记录、内容、版本与当前 head；候选评语和机器 gate 结果不能替代它。</p>
      <label>署名（未经身份验证）<input data-method-decision-operator="" maxLength={4000} value={operator} onChange={event => setOperator(event.target.value)} /></label>
      <label>本次决定与执行理由<textarea data-method-decision-reason="" maxLength={4000} value={reason} onChange={event => setReason(event.target.value)} /></label>
      {action === 'apply' && item.applicationPreview ? <label className="wb-method-evaluation-check"><input type="checkbox" data-method-target-confirm="" checked={scopeConfirmed} onChange={event => setScopeConfirmed(event.target.checked)} />明确将本次授权限于上列新边 {item.applicationPreview.target.edgeId}、新配对、{item.applicationPreview.target.condition} 条件及版本 {item.applicationPreview.target.skillVersion}，仅执行 1 条；这不是从原始配对自动泛化。</label> : null}
      <label className="wb-method-evaluation-check"><input type="checkbox" data-method-decision-confirm="" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />我明确请求「{actionText[action]}」，与其他决定分开；不将此操作当作科学支持或最终方法效果证明。</label>
      <div className="wb-method-evaluation-actions"><button type="submit" data-method-confirm-action={action} disabled={!confirmed || !operator.trim() || !reason.trim() || (action === 'apply' && !scopeConfirmed)}>记录并执行「{actionText[action]}」</button><button type="button" onClick={onCancel}>取消</button></div>
    </fieldset></form>;
}
