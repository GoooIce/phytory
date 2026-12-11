import { comparisonNextStep, comparisonReadState, type ResearchExplanationsProjection } from '../lib/structured-research/index.ts';

export interface ResearchExplanationsPanelProps { projection: ResearchExplanationsProjection }
const candidateNames: Record<string, string> = { adjustment_robust: '调整后关联仍可观察', adjustment_sensitive: '调整后结果不再满足已有检验' };
const outcomeLabels = { supported: '既有检验记录为 supported', refuted: '既有检验记录为 refuted', inconclusive: '既有检验结果不确定',
  not_run: '该检验未运行', failed: '读取失败', unknown: '判别结果未知' };

/** Native questions collect decisions; this view only reads their recorded outcome. */
export function ResearchExplanationsPanel({ projection }: ResearchExplanationsPanelProps) {
  const p = projection;
  const outcome = p.discriminator;
  const readState = comparisonReadState(p);
  const matching = outcome?.outcome === 'supported' ? 'adjustment_robust' : outcome?.outcome === 'refuted' ? 'adjustment_sensitive' : null;
  return <section aria-label="候选解释" data-research-explanations={p.status}>
    <h3>已知、未知与下一步</h3>
    {p.status === 'unknown' ? <p role="status">解释记录未能核实：{p.issue ?? '来源或选择未知'}。</p> : <>
      <p>来源：{p.pair?.src.type}:{p.pair?.src.id} → {p.pair?.dst.type}:{p.pair?.dst.id} · {p.condition} · {p.datasetVersion}</p>
      <p>已知：一项经过独立校验的关系读取。{readState.kind === 'available' ? '已有该实体对的既有调整检验记录。'
        : readState.kind === 'not_run' ? '已记录该调整检验未运行，检验结果未知。'
          : readState.kind === 'failed' ? '调整检验记录读取失败，结果未知。' : '该实体对的既有调整检验是否可用仍未知。'}
        {' '}因果关系和留出验证仍未知。</p>
      {p.choice ? <p>用户选择：{p.choice.focus ? candidateNames[p.choice.focus] ?? p.choice.focus : '均不采用'}
        {p.choice.rejected ? `；否定 ${candidateNames[p.choice.rejected] ?? p.choice.rejected}` : ''}
        {p.choice.reason ? `；用户理由：${p.choice.reason}` : ''}</p> : <p>{p.taskState === 'unknown' ? '当前执行状态未知；尚未读到已记录的选择。' : '等待原生问题中的选择；尚未指定后续方向。'}</p>}
      {outcome ? <div data-research-explanation-outcome={outcome.outcome}>
        <p>{outcomeLabels[outcome.outcome]}{matching ? `；按本次读取前的规则对应“${candidateNames[matching]}”` : ''}。</p>
        {readState.mismatch ? <p>既有检验结果与所关注候选的预期不一致；保留另一候选与原选择记录，不据此作因果结论。</p> : null}
        {outcome.reason ? <p>{outcome.reason}</p> : null}
        <p>检验有效 n：{outcome.n == null ? '未记录' : String(outcome.n)} · 条件：{outcome.condition ?? '未记录'}</p><p>BH family（独立记录）：{outcome.familyStatus ?? '未记录'}
          {outcome.q == null ? '' : ` · q=${String(outcome.q)}`}{outcome.qBatch == null ? '' : ` · 批次 ${String(outcome.qBatch)}`}
          {outcome.qOutcome == null ? '' : ` · 校正结果 ${String(outcome.qOutcome)}`}</p>
      </div> : <p>下一步：{comparisonNextStep(p)}</p>}
      <details><summary>展开两项候选及判定口径</summary>
        {p.candidates?.map(candidate => <section key={candidate.id}>
          <h4>{candidateNames[candidate.id] ?? candidate.id}</h4>
          <p>{candidate.text}</p>
          <p>预期的既有偏相关检验结果：{candidate.expectedOutcome}；若观察到该结果，按本次读取前的口径关注此解释。</p>
        </section>)}
        <p>此规则在本次读取前说明，不是科学预注册。候选是观察性解释，不证明因果关系；不确定、未运行或读取失败不能作为反驳。</p>
        <p>新对照、留出验证及实验均未运行；当前任务不执行新计算。</p>
        <p>来源步骤 {p.source?.step_id} · 产物 {p.source?.publication_call_id} · 数据调用 {p.source?.data_call_id}</p>
      </details>
    </>}
  </section>;
}
