import type { ReactNode } from 'react';
import type { InvestigationArtifactCandidate, ResearchInvestigationProjection } from '../lib/research-investigation.ts';
import { INVESTIGATION_PREVIEW_STATES, INVESTIGATION_STEP_STATES } from '../lib/research-preview.ts';

export interface ResearchInvestigationPanelProps {
  projection: ResearchInvestigationProjection;
  onOpenArtifact?: (artifact: InvestigationArtifactCandidate) => void;
  verificationAction?: ReactNode;
}

/** A read-only view of native control events. Opening a product is delegated to the owner. */
export function ResearchInvestigationPanel({ projection, onOpenArtifact, verificationAction }: ResearchInvestigationPanelProps) {
  const scope = projection.scope;
  const root = scope && typeof scope.root === 'object' && scope.root !== null && !Array.isArray(scope.root)
    ? scope.root as Record<string, unknown> : undefined;
  return <section aria-label="调查进度" data-research-investigation-state={projection.state}>
    <h3>调查进度</h3>
    <p role="status">{INVESTIGATION_PREVIEW_STATES[projection.state]} · 已观察到 {projection.artifacts.length} 项独立产物</p>
    {projection.issues.map((issue, index) => <p key={index}>{issue}</p>)}
    {scope ? <details>
      <summary>{projection.raw.confirmation ? '已确认的调查范围' : '待确认的调查范围'}</summary>
      <p>数据版本 {String(scope.dataset_version ?? '未记录')} · 实体 {String(root?.type ?? '未记录')}:{String(root?.id ?? '未记录')}
        {' '}· 条件 {String(scope.condition ?? '未记录')}</p>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(scope, null, 2)}</pre>
    </details> : null}
    {projection.steps.length ? <ol aria-label="调查步骤">
      {projection.steps.map(step => <li key={step.id} data-research-investigation-step={step.id}>
        <p><strong>步骤 {step.ordinal}：{step.purpose}</strong> · {INVESTIGATION_STEP_STATES[step.status]}</p>
        {step.dependsOn.length ? <p>依赖：{step.dependsOn.join('、')}</p> : null}
        {step.errors.length ? <p>本步骤有 {step.errors.length} 次失败或未通过的工具调用；可在原始记录查看。</p> : null}
        {projection.artifacts.filter(artifact => artifact.identity.stepId === step.id).map(artifact =>
          <div key={artifact.identity.publicationCallId} data-research-investigation-artifact={artifact.identity.publicationCallId}>
            <p>独立校验产物 · {String(artifact.answer.answer_type ?? '结果')} · 调用 {artifact.identity.publicationCallId}</p>
            {onOpenArtifact ? <button type="button" className="wb-toolbar-btn" onClick={() => onOpenArtifact(artifact)}>查看此产物</button>
              : <p>产物可从原始执行记录读取。</p>}
          </div>)}
      </li>)}
    </ol> : <p>尚无可归属的调查步骤。</p>}
    {projection.end ? <section aria-label="调查停止原因和缺口">
      <p>结束记录：{projection.end.outcome}</p>
      {projection.end.remainingGaps.length ? <><p>剩余缺口</p><ul>{projection.end.remainingGaps.map((gap, index) => <li key={index}>{gap}</li>)}</ul></> : <p>结束记录未列出其他缺口。</p>}
      {verificationAction}
    </section> : null}
    <p>未运行、无结果或执行失败均不表示科学结论已被推翻。</p>
    <details><summary>原生控制记录详情</summary>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify({ ...projection.raw,
        steps: projection.steps, artifacts: projection.artifacts.map(artifact => artifact.identity), issues: projection.issues }, null, 2)}</pre>
    </details>
  </section>;
}
