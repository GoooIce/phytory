import type { ConsultationResult } from '../../../packages/workbench-protocols/src/research-consultation-schema.mjs';
import type { ResearchConsultationProjection } from '../lib/research-consultation.ts';

type NextStep = ConsultationResult['nextSteps'][number];
const routeNames = { consultation: '继续咨询', local_evidence: '查询本地证据', public_source: '补充公开来源' };

export function ConsultationDetails({ result, readOnly, onNextStep }: {
  result: ConsultationResult; readOnly?: boolean; onNextStep?: (step: NextStep) => void;
}) {
  return <>
    {result.limitations.length ? <>
      <h4>依据与局限</h4>
      <ul>{result.limitations.map((item, index) => <li key={index}>{item}</li>)}</ul>
    </> : null}
    {result.nextSteps.length ? <>
      <h4>后续建议</h4>
      {onNextStep ? <p>选择后先准备草稿，核对并授权时才会开始新任务。</p> : null}
      {result.nextSteps.map((step, index) => <div key={index}>
        <p>{step.label}</p>
        {onNextStep ? <button type="button" className="wb-toolbar-btn" data-consultation-next={index}
          disabled={readOnly} onClick={() => onNextStep(step)}>{routeNames[step.kind]}</button> : <p>{step.goal}</p>}
      </div>)}
    </> : null}
  </>;
}

export function ResearchConsultationPanel({ projection, readOnly, onNextStep }: {
  projection: ResearchConsultationProjection; readOnly: boolean; onNextStep: (step: NextStep) => void;
}) {
  const result = projection.receipt?.result;
  return <section aria-label="研究咨询" data-research-consultation={projection.state}>
    <h3>{result ? '咨询答复 · 未执行方案' : '研究咨询'}</h3>
    {result ? <>
      <p style={{ whiteSpace: 'pre-wrap' }}>{result.summary}</p>
      <ConsultationDetails result={result} readOnly={readOnly} onNextStep={onNextStep} />
    </> : <p role="status">{projection.state === 'running' ? '正在整理问题与下一步。' : projection.state === 'cancelled'
      ? '咨询已取消。' : projection.state === 'exhausted' ? '咨询预算已用完。' : '尚未读到完整的咨询结果，可重新读取执行记录。'}</p>}
    {projection.issues.map((issue, index) => <p key={index} role="status">{issue}</p>)}
    <p className="wb-research-note">咨询内容未经科学校验，仅供解释与研究规划。</p>
  </section>;
}
