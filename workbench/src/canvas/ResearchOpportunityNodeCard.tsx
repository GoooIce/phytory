import { useRef } from 'react';
import { NodePorts } from './NodePorts.tsx';
import type { Statement } from '../../../packages/workbench-protocols/src/research-opportunity-schema.mjs';
import { useWorkbench } from '../store.ts';
import { executionKey, useCanvasExecutions } from '../lib/canvas-execution.ts';
import { opportunityReadback } from '../lib/research-evidence-locator.ts';
import { openDshSession } from '../lib/host-bridge.ts';
import { APPLICABILITY_DIMENSIONS, APPLICABILITY_STATES } from '../lib/research-preview.ts';
import type { WorkbenchCardProps } from './types.ts';
import { researchLocatorValue, ReturnToEvidenceLocator, useLocatedResearchRecord, useResearchLocationFocus } from './ResearchEvidenceLocator.tsx';
import opportunityCss from './research-opportunity.css?inline';
import { useZoomTier } from '../lib/use-zoom-tier.ts';
import { Icon } from './icons.tsx';
import { OverviewCardShell, type OverviewStatusTone } from './nodes/OverviewCardShell.tsx';
import { overviewCardSummary } from '../lib/canvas-card-layout.ts';

const DISPOSITIONS = { investigate: '值得调查', conditional: '有条件', not_applicable: '当前不适用', unknown: '适用性未知' };
const KINDS = { agronomic_finding: '农学发现', computational_method: '计算方法', mixed: '混合来源', unknown: '来源类型未知' };
const AUTHORITY = {
  verified: '已重新核对匹配的原生控制凭据；结构与引用通过不证明科学解释成立。',
  pending: '尚未重新核对原生记录；以下为保存的历史捕获，不会重新读取来源。',
  unavailable: '原生记录当前不可重新核对；以下仍为历史捕获，不会重新读取来源。',
  mismatch: '当前原生记录与留存凭据无法匹配；保留历史捕获，不重新生成结论。',
  historical_copy: '历史副本；此卡不构成新的原生研究尝试或执行许可。',
};
function Lines({ values, empty = '未列出；不表示已经解决。' }: { values: string[]; empty?: string }) {
  return values.length ? <ul>{values.map((value, index) => <li key={index}>{value}</li>)}</ul> : <p>{empty}</p>;
}
function Basis({ statement }: { statement: Statement }) {
  return <><p>{statement.text}</p>{statement.citations.length ? <details><summary>依据位置 · {statement.citations.length}</summary>
    {statement.citations.map((citation, index) => <div key={index}>
      {citation.kind === 'source-text' ? <><p>来源调用 {citation.callId} · 文字区间 {citation.start}–{citation.end}（UTF-16）</p>
        <blockquote>{citation.quote}</blockquote><code>{citation.textSha256}</code></>
        : <p>概况调用 {citation.callId} · dataset {citation.datasetVersion} · 路径 <code>{citation.pointer}</code></p>}
    </div>)}
  </details> : <p className="wb-research-note">没有直接引用；保留为未知或待检验解释。</p>}</>;
}

/** Sources are inert text, including imported URLs; rendering never fetches or regenerates. */
export function ResearchOpportunityNodeCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();
  const capture = data.researchOpportunity!;
  const projectId = useWorkbench(state => state.projectId);
  const view = useCanvasExecutions(state => state.views[executionKey(capture.identity.projectId, capture.identity.requestNodeId)]);
  const authority = opportunityReadback(capture, { nodeId: id, projectId }, view);
  const { receipt } = capture;
  const located = useLocatedResearchRecord(id);
  const body = useRef<HTMLDivElement>(null);
  useResearchLocationFocus(body, located?.nonce);
  const target = located?.navigation.locator.target;
  const sourceCitation = target?.kind === 'source-text' ? target.citation : null;
  const profileCitation = target?.kind === 'dataset-profile' ? target.citation : null;
  const cited = located?.resolved.kind === 'opportunity' ? located.resolved.cited : null;
  const product = receipt.product;
  const proposal = product.proposal;
  const overviewTitle = proposal.question || product.goalRelevance.text || '研究机会';
  const overviewSummary = overviewCardSummary(overviewTitle, [
    `${DISPOSITIONS[product.disposition]} · ${KINDS[product.sourceKind]}`,
    product.goalRelevance.text,
  ]);
  const overviewStatus: OverviewStatusTone = authority === 'verified'
    ? 'done'
    : authority === 'mismatch'
      ? 'failed'
      : authority === 'pending'
        ? 'pending'
        : 'stale';
  return <div className={`wb-node wb-node--thought wb-node--opportunity wb-node--${tier} wb-opportunity-node${selected ? ' is-selected' : ''}${data.archived ? ' is-archived' : ''}`}
    data-workbench-node-id={id} data-research-opportunity-node={id} data-node-kind="thought" data-node-tier={tier} data-node-evidence="false"
    data-node-archived={data.archived ? 'true' : 'false'} role="group" tabIndex={0} aria-label={`研究机会：${product.goalRelevance.text}`}
    onClick={() => useWorkbench.getState().select(id)}
    onDoubleClick={(event) => {
      if ((event.target as HTMLElement).closest('button,input,textarea,a,summary,.nodrag')) return;
      useWorkbench.getState().focusNode(id);
    }}
    onKeyDown={event => {
      if (event.target === event.currentTarget && ['Enter', ' '].includes(event.key)) { event.preventDefault(); useWorkbench.getState().select(id); }
    }}>
    <style>{opportunityCss}</style>
    <NodePorts />
    {tier === 'overview' ? (
      <OverviewCardShell
        icon="compass"
        tone="opportunity"
        title={overviewTitle}
        summary={overviewSummary}
        status={overviewStatus}
        statusLabel={DISPOSITIONS[product.disposition]}
      />
    ) : (
      <>
        <header className="wb-node-head drag-handle">
          <span className="wb-node-mark" data-tone="source" aria-hidden="true">
            <Icon name="compass" size={16} />
          </span>
          <span className="wb-pill wb-pill--material">研究机会 · 待验证</span>
          <span>{KINDS[product.sourceKind]}</span>
        </header>
        <div ref={body} className="wb-opportunity-body nodrag nopan nowheel">
      <p className="wb-opportunity-boundary">未批准执行 · 未采用 · 未证明有效</p>
      <p role="status" data-research-opportunity-authority={authority}>{AUTHORITY[authority]}</p>
      {located ? <ReturnToEvidenceLocator navigation={located.navigation} /> : null}
      <section aria-label="与目标的关系"><h3>为什么与目标有关</h3><Basis statement={product.goalRelevance} /></section>
      <section aria-label="适用性" data-research-opportunity-disposition={product.disposition}><h3>{DISPOSITIONS[product.disposition]}</h3>
        {product.applicability.map(check => <details key={check.dimension} data-research-opportunity-check={check.dimension}>
          <summary>{APPLICABILITY_DIMENSIONS[check.dimension]} · {APPLICABILITY_STATES[check.status]}</summary><Basis statement={check.reasoning} /><Lines values={check.missing} />
        </details>)}
      </section>
      <section aria-label="依据与缺口"><h3>依据与缺口</h3><Lines values={product.gaps} />
        {product.sourceClaims.length ? <details><summary>来源自称 · 未经本地复核 · 非本系统结果</summary>
          {product.sourceClaims.map((claim, index) => <blockquote key={index}>{claim.text}</blockquote>)}
        </details> : null}
        <details data-research-opportunity-sources=""><summary>实际来源捕获与版本 / hash</summary>
          {receipt.sourceSnapshots.map(source => <section key={source.callId} data-research-source-capture={source.callId}>
            <h4>{source.snapshot.title ?? '来源标题未知'}</h4>
            <p>输入 URL（仅文字）：<code>{source.snapshot.requestedUrl}</code></p>
            <p>实际 URL（仅文字）：<code>{source.snapshot.resolvedUrl}</code></p>
            <p>获取于 {source.snapshot.fetchedAt} · 版本 {source.snapshot.sourceVersion ? `${source.snapshot.sourceVersion.kind}: ${source.snapshot.sourceVersion.value}` : '未记录'}</p>
            <p>{source.snapshot.capture.bodyComplete ? '正文已完整读取' : '部分正文捕获'} · {source.snapshot.capture.extractionComplete ? '文字抽取完整' : '文字抽取不完整'}</p>
            <p>捕获正文 SHA-256：<code>{source.snapshot.capture.rawBodySha256 ?? '未完整读取，不能给出完整正文 hash'}</code></p>
            <p>规范化文字 SHA-256：<code>{source.snapshot.capture.textSha256}</code></p>
            <Lines values={source.snapshot.capture.limitations} empty="未列出额外捕获限制；不表示科学内容已核实。" />
            <pre>{sourceCitation?.callId === source.callId ? <>
              {source.snapshot.text.slice(0, sourceCitation.start)}
              <mark tabIndex={-1} data-research-located="source-text" data-research-source-range={`${sourceCitation.start}:${sourceCitation.end}`}>
                {source.snapshot.text.slice(sourceCitation.start, sourceCitation.end)}
              </mark>
              {source.snapshot.text.slice(sourceCitation.end)}
            </> : source.snapshot.text}</pre>
          </section>)}
          {receipt.profileSnapshots.map(source => <section key={source.callId} data-research-profile-capture={source.callId}>
            <h4>实际数据概况 · {source.profile.datasetVersion}</h4>
            <p>{source.profile.observedAt}</p><Lines values={source.profile.limitations} />
            {profileCitation?.callId === source.callId && cited?.kind === 'dataset-profile' ? <div tabIndex={-1}
              data-research-located="dataset-profile" data-research-profile-pointer={profileCitation.pointer}>
              <code>{profileCitation.pointer}</code><pre>{researchLocatorValue(cited.value)}</pre>
            </div> : null}
            <pre>{JSON.stringify(source.profile.fields, null, 2)}</pre>
          </section>)}
          {!receipt.profileSnapshots.length ? <p>未捕获可核对的数据概况；本地适配未知。</p> : null}
          <p>原生会话 {receipt.binding.sessionId} · 请求 {receipt.binding.requestId} · 发表调用 {receipt.binding.publicationCallId}</p>
        </details>
      </section>
      <section aria-label="可检验提案" data-research-opportunity-proposal=""><h3>可检验提案 · 尚未执行</h3>
        <p>{proposal.question}</p><p>研究取舍：{proposal.tradeoff}</p><Basis statement={proposal.rationale} />
        <dl><dt>输入条件</dt><dd><Lines values={proposal.prerequisites} /></dd><dt>基线／对照</dt><dd>{proposal.baselineOrControl}</dd>
          <dt>独立单位</dt><dd>{proposal.independentUnit}</dd><dt>失败／停止条件</dt><dd>{proposal.failureOrStopCondition}</dd>
          <dt>仍未知</dt><dd><Lines values={proposal.unknowns} /></dd></dl>
      </section>
      <button type="button" className="wb-toolbar-btn" onClick={event => { event.stopPropagation(); openDshSession(receipt.binding.sessionId); }}>查看原生会话</button>
    </div>
      </>
    )}
  </div>;
}
