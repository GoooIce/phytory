import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import type { EvidenceRecord } from '../lib/evidence/types.ts';
import { evidenceAnatomy, relationIndexForLocation, type EvidenceAnatomy, type PrimaryNegative } from '../lib/evidence/anatomy.ts';
import { methodsCitation, normalizeEvidenceRecord } from '../lib/evidence/record.ts';
import { forestRowsFromRecord, figureMeta, negativeSummary } from '../lib/figures/forest.ts';
import { ForestPlot } from '../figures/ForestPlot.tsx';
import { NegativePanel } from '../figures/NegativePanel.tsx';
import { Icon } from '../canvas/icons.tsx';
import { HypothesisPill } from './HypothesisPill.tsx';
import { linearFromRecord } from '../lib/figures/linear.ts';
import { ReportedVariants } from './ReportedVariants.tsx';
import { useWorkbench } from '../store.ts';
import { verificationReference, verificationNodeSummary } from '../lib/evidence/verification-reference.ts';
import { CanvasResearchSurface } from '../canvas/CanvasResearchSurface.tsx';
import { verificationCriterionLabel } from '../lib/verification-criterion.ts';
import { useCanvasExecutions } from '../lib/canvas-execution.ts';
import { relationCoverageForCard } from '../lib/evidence/relation-coverage.ts';
import { useCurrentRelationReading } from './CurrentRelationReading.tsx';
import { scrollWithinCanvasReader } from '../canvas/reading-scroll.ts';
import type { FigureRow } from '../lib/figures/types.ts';
import type { CanvasViewAction } from '../../../packages/workbench-protocols/src/canvas-view-control.mjs';

export type SpecimenVariant = 'full' | 'compact';

type RelationReturnPoint = {
  owner: string; index: number; edgeId: string | null;
  origin: 'row' | 'figure'; element: HTMLElement | SVGElement | null;
  figureRowId?: string;
};

function Seal({ tone, children, attr }: { tone?: string; children: ReactNode; attr?: Record<string, string> }) {
  return <span className={`wb-seal-chip${tone ? ` is-${tone}` : ''}`} data-evidence-seal="" {...attr}>{children}</span>;
}

/** Only subscribes to the existing native replay. No query, refresh, execution
 * or permission action is introduced by this reading surface. */
function RelationCoverage({ record, answerNodeId, owner, variant, currentRelation, primaryRef, children }: {
  record: EvidenceRecord; answerNodeId?: string; owner: string; variant: SpecimenVariant;
  currentRelation: EvidenceAnatomy['currentRelation'];
  primaryRef?: Ref<HTMLDivElement>; children?: ReactNode;
}) {
  const nodes = useWorkbench(state => state.nodes);
  const projectId = useWorkbench(state => state.source === 'project' && !state.switchingProject ? state.projectId : null);
  const views = useCanvasExecutions(state => state.views);
  const coverage = relationCoverageForCard(record, nodes, projectId, views, answerNodeId);
  const currentEdge = useMemo(() => currentRelation
    ? { src: currentRelation.src, dst: currentRelation.dst } : null, [currentRelation]);
  return <section className="wb-specimen-reading" data-relation-coverage=""
    data-relation-matched={coverage.matched ?? 'unknown'} data-relation-returned={coverage.returned ?? 'unknown'}
    data-relation-published={coverage.published ?? 'unknown'} aria-label="本卡选登与原生查询范围">
    {coverage.reason ? <p className="wb-reading-basis">{coverage.reason}选登数不代替匹配数或返回数。</p> : null}
    {coverage.source ? <details className="nodrag nopan" data-relation-coverage-source={coverage.source.queryCallId}>
      <summary>本卡计数的原生出处</summary>
      <p>同一次请求与执行内的 query_edges：{coverage.source.queryCallId}</p>
      <p>成功发表：{coverage.source.publicationCallId} · dataset {coverage.source.datasetVersion}</p>
      <p>仅计这次读取，不合并其他查询、方向、类型或分页。</p>
      <pre>{JSON.stringify(coverage.source.params, null, 2)}</pre>
    </details> : null}
    <div ref={primaryRef} className="wb-relation-primary-reading" data-relation-primary-reading=""
      data-current-relation-index={currentRelation?.index ?? 'unrecorded'} tabIndex={variant === 'full' ? -1 : undefined}
      role={variant === 'full' ? 'region' : undefined} aria-label="当前展示配对与主统计">
      <CanvasResearchSurface owner={JSON.stringify([owner, 'entity-relations-coverage', variant, currentRelation?.index,
        currentRelation?.edgeId, currentEdge])}
        value={{ kind: 'coverage', matched: coverage.matched, returned: coverage.returned, published: coverage.published, currentEdge }} />
      {children}
    </div>
  </section>;
}

function VerificationReference({ answerNodeId, record, showQuestion }: { answerNodeId: string; record: EvidenceRecord; showQuestion: boolean }) {
  const nodes = useWorkbench(state => state.nodes);
  const projectId = useWorkbench(state => state.projectId);
  const revision = useWorkbench(state => state.source === 'project' && !state.switchingProject
    ? verificationReference(state.nodes, state.projectId, answerNodeId, record) : null);
  const question = useWorkbench(state => {
    if (!showQuestion || revision || state.source !== 'project' || state.switchingProject) return null;
    const answer = state.nodes.find(node => node.id === answerNodeId)?.data;
    return answer?.canvasAnswer && answer.record?.id === record.id && answer.record.raw === record.raw
      ? answer.question : null;
  });
  const reference = revision?.verification;
  if (!revision || !reference) return question ? <details data-specimen-original-question="">
    <summary>查看本次原问题</summary><div className="wb-verification-statement">{question}</div>
  </details> : null;
  const answer = nodes.find(node => node.id === answerNodeId);
  const summary = answer ? verificationNodeSummary(answer, nodes, projectId) : null;
  return <section aria-label={summary?.label ?? '核验分支出处'}>
    {summary ? <><p data-verification-summary="">{summary.label}</p><p>{summary.note}</p></> : null}
    <details className="nodrag nopan" data-verification-reference={revision.requestId}
      data-verification-source-node={reference.sourceNodeId}>
      <summary>回看本次核验引用的原文与出处</summary>
      <p className="wb-reading-basis">核验分支引用的原请求 {revision.requestId}</p>
      <h3>选定的调查缺口</h3><p className="wb-reading-text" data-verification-gap="">{reference.gap}</p>
      <div data-verification-statement=""><CanvasResearchSurface
        owner={JSON.stringify(['answer-criterion', answerNodeId, record.id, revision.requestId, reference.criterion ?? null])}
        value={reference.criterion && (reference.criterion.kind !== 'public-statement' || reference.criterion.selectedByResearcher === true)
          ? { kind: 'criterion', statement: reference.statement, gap: reference.gap, source: revision.requestId,
            attribution: verificationCriterionLabel(revision, nodes) }
          : { kind: 'criterionSource', text: reference.statement, source: verificationCriterionLabel(revision, nodes) }} /></div>
    </details>
  </section>;
}

function AcceptedReading({ owner, anatomy, compact = false, reference }: { owner: string; anatomy: EvidenceAnatomy; compact?: boolean; reference?: ReactNode }) {
  const reading = anatomy.acceptedReading;
  if (!reading || (!reading.basis && !reading.narration && !reading.caveats.length)) return null;
  return <section className="wb-specimen-reading" data-specimen-accepted-reading="" aria-label="校验回答原文">
    {compact && <div className="wb-specimen-pair" data-specimen-subject="">{anatomy.header.pairText}</div>}
    {compact && <div className="wb-specimen-condition" data-specimen-condition="">{anatomy.header.conditionText} · dataset {anatomy.header.datasetVersion}</div>}
    {reading.narration ? <CanvasResearchSurface owner={owner} value={{ kind: 'interpretation', text: reading.narration }} />
      : reading.basis && <p className="wb-reading-basis">判读原文未记录</p>}
    {reading.basis && <p className="wb-reading-basis" data-specimen-basis="">{reading.basis}</p>}
    {reading.basis && reference}
    {reading.caveats.length > 0 && <details className="nodrag nopan" data-specimen-caveats="">
      <summary>回答附注原文（{reading.caveats.length}）</summary>
      <ul>{reading.caveats.map((line, index) => <li key={index}>{line}</li>)}</ul>
    </details>}
  </section>;
}

/** A zero result is a finding. It gets its own band instead of a giant
 *  `not_recorded`, and names what was searched and which statistics do not
 *  apply. */
function NegativeBand({ negative, compact = false }: { negative: PrimaryNegative; compact?: boolean }) {
  return (
    <div className={`wb-specimen-negative${compact ? ' is-compact' : ''}`} data-evidence-negative="">
      <div className="wb-specimen-negative-headline" data-evidence-negative-headline="">{negative.headline}</div>
      <div className="wb-specimen-negative-detail">{negative.detail}</div>
      {negative.searchedText !== null && negative.searchedText !== '' ? (
        <div className="wb-specimen-negative-searched" data-evidence-negative-searched="">{negative.searchedText}</div>
      ) : null}
      <div className="wb-specimen-negative-missing" data-evidence-negative-missing="">
        未获得的统计值　{negative.missing.join('、')}
      </div>
    </div>
  );
}

/**
 * The one evidence anatomy renderer. `full` is the inspector/mobile reader;
 * `compact` is the canvas card and any compare preview. Both read the same
 * `evidenceAnatomy` projection, so a field or status word cannot drift.
 */
export function EvidenceSpecimen({
  record,
  variant,
  answerNodeId,
  savedEvidence,
  showOriginalQuestion = true,
  locatedRow,
  onCopyCitation,
  onExport,
  actions,
  relationIndex,
  onRelationChange,
}: {
  record: EvidenceRecord;
  variant: SpecimenVariant;
  answerNodeId?: string;
  savedEvidence?: boolean;
  showOriginalQuestion?: boolean;
  locatedRow?: import('../lib/research-evidence-locator.ts').ResearchEvidenceRow;
  onCopyCitation?: () => void;
  onExport?: () => void;
  actions?: readonly CanvasViewAction[];
  relationIndex?: number;
  onRelationChange?: (index: number) => void;
}) {
  const normalized = useMemo(() => normalizeEvidenceRecord(record), [record]);
  const projectId = useWorkbench(state => state.projectId);
  const source = useWorkbench(state => state.source ?? 'unavailable');
  const switchingProject = useWorkbench(state => state.switchingProject);
  const readingOwner = JSON.stringify([projectId, answerNodeId, normalized.id, normalized.provenance.sessionId,
    normalized.provenance.research?.publicationCallId, normalized.datasetVersion]);
  const { index: localRelationIndex, choose: chooseRelation, readerOwner } = useCurrentRelationReading(normalized,
    { projectId, nodeId: answerNodeId, source, switchingProject, locatedRow });
  const selectedRelationIndex = relationIndex ?? localRelationIndex;
  const selectPair = actions === undefined || actions.includes('select_pair');
  const anatomy = useMemo(() => evidenceAnatomy(normalized, selectedRelationIndex), [normalized, selectedRelationIndex]);
  const specimenRef = useRef<HTMLDivElement>(null);
  const primaryReadingRef = useRef<HTMLDivElement>(null);
  const [returnPoint, setReturnPoint] = useState<RelationReturnPoint | null>(null);
  const completedJump = useRef<RelationReturnPoint | null>(null);
  const currentReturn = returnPoint?.owner === readerOwner ? returnPoint : null;
  useLayoutEffect(() => { setReturnPoint(null); }, [readerOwner, locatedRow]);
  const readRelation = (index: number, element: HTMLElement | SVGElement | null, origin: RelationReturnPoint['origin'], figureRowId?: string) => {
    if (!selectPair) return;
    chooseRelation(index);
    onRelationChange?.(index);
    setReturnPoint({ owner: readerOwner, index, edgeId: anatomy.relations[index]?.edgeId ?? null, origin, element, figureRowId });
  };
  useLayoutEffect(() => {
    if (variant !== 'full' || !currentReturn || currentReturn.index !== anatomy.primaryRelationIndex
      || completedJump.current === currentReturn) return;
    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      // The A2UI row and native values commit together before moving focus.
      secondFrame = requestAnimationFrame(() => {
        const region = primaryReadingRef.current;
        const root = specimenRef.current;
        if (!region?.isConnected || !root) return;
        region.focus({ preventScroll: true });
        scrollWithinCanvasReader(region, root, 'start');
        completedJump.current = currentReturn;
      });
    });
    return () => { cancelAnimationFrame(firstFrame); cancelAnimationFrame(secondFrame); };
  }, [variant, currentReturn, anatomy.primaryRelationIndex]);
  const returnToRelation = () => {
    const root = specimenRef.current;
    if (!currentReturn || !root) return;
    const row = anatomy.relations[currentReturn.index];
    if (row && row.edgeId !== currentReturn.edgeId) return;
    const original = currentReturn.element;
    const figureRowId = currentReturn.figureRowId ?? currentReturn.edgeId;
    const target = original?.isConnected && root.contains(original) ? original
      : currentReturn.origin === 'row'
        ? root.querySelector<HTMLElement>(`[data-specimen-select-relation="${currentReturn.index}"]`)
        : figureRowId ? root.querySelector<SVGElement>(`[data-specimen-figure] [data-figure-row="${CSS.escape(figureRowId)}"]`) : null;
    if (!target) return;
    target.focus({ preventScroll: true });
    scrollWithinCanvasReader(target, root, 'center');
  };
  const readFigureRelation = (row: FigureRow) => {
    const index = relationIndexForLocation(normalized, { kind: 'effect', id: row.recordedId ?? '' });
    if (index === undefined) return;
    const element = specimenRef.current?.querySelector<SVGElement>(`[data-specimen-figure] [data-figure-row="${CSS.escape(row.id)}"]`) ?? null;
    readRelation(index, element, 'figure', row.id);
  };
  const reference = answerNodeId ? <VerificationReference answerNodeId={answerNodeId} record={record} showQuestion={variant === 'full' && showOriginalQuestion} /> : null;
  const primary = anatomy.primary;
  const fixture = anatomy.header.fixture;
  const failed = anatomy.header.validationState === 'failed';
  const forest = forestRowsFromRecord(normalized);
  const negative = negativeSummary(forest);
  const figure = figureMeta(normalized);
  const showFigure = forest.rows.length > 0;
  const statisticBand = (
    <section className="wb-specimen-band" data-specimen-stat-band="">
      <h3>{anatomy.relationScope ? '本卡当前关系的统计量' : '主统计带'}</h3>
      {primary.available ? (
        <dl className="wb-specimen-kv">
          <dt>统计量</dt><dd data-specimen-stat="">{primary.statText}</dd>
          <dt>estimate</dt><dd data-specimen-estimate="">{primary.estimateText}</dd>
          <dt>方向</dt><dd>{primary.directionWord}</dd>
          <dt>95% CI</dt><dd>{primary.ciText}</dd>
          <dt>{primary.nEffLabel}</dt><dd data-specimen-n-eff="">{primary.nEffText}</dd>
          <dt>p_raw</dt><dd>{primary.pRawText}</dd>
          <dt>{primary.pAdjDetail}</dt><dd data-specimen-p-adj="">{primary.pAdjText}</dd>
          <dt>{primary.qDetail}</dt><dd data-specimen-q="">{primary.qText}</dd>
          <dt>family</dt><dd>{primary.familyText}</dd>
          <dt>统计置信度</dt><dd data-specimen-confidence-text="">{primary.confidenceText}</dd>
        </dl>
      ) : primary.negative ? (
        <NegativeBand negative={primary.negative} />
      ) : (
        <div className="wb-specimen-missing">统计量 not_recorded；回答校验与 attempt 仍可审计。</div>
      )}
      {primary.available && primary.confidenceReasons.length > 0 ? (
        <div className="wb-specimen-missing">降级原因：{primary.confidenceReasons.join('；')}</div>
      ) : null}
      {primary.available && primary.missing.length > 0 ? (
        <div className="wb-specimen-missing">缺值：{primary.missing.join(', ')}</div>
      ) : null}
      {primary.available && primary.note !== null ? (
        <div className="wb-specimen-missing">{primary.note}</div>
      ) : null}
      {currentReturn && selectPair ? <div className="wb-relation-reading-return">
        <button type="button" className="wb-link-btn nodrag nopan" data-relation-return={currentReturn.index}
          onClick={returnToRelation}>
          {currentReturn.origin === 'figure' ? '回到刚才图中的关系' : `回到第 ${currentReturn.index + 1} 条关系`}
        </button>
      </div> : null}
    </section>
  );
  const linear = linearFromRecord(normalized);
  if (linear) return <section className={`wb-specimen wb-specimen--${variant}`} data-evidence-specimen=""
    data-specimen-kind={normalized.kind} data-specimen-variant={variant}
    data-specimen-validation={anatomy.header.validationState ?? 'none'}
    data-specimen-fixture={fixture ? 'true' : 'false'} data-specimen-citable={fixture || failed ? 'false' : 'true'}>
    <header className="wb-specimen-head"><div className="wb-specimen-seals">
      <Seal>{anatomy.header.validationText}</Seal><Seal>{fixture ? 'fixture' : '来源报告'}</Seal>
      <Seal>{anatomy.header.datasetVersion}</Seal><Seal>参考版本 {anatomy.header.genomeVersion}</Seal>
    </div></header>
    <ReportedVariants report={linear} compact={variant === 'compact'} selectable={selectPair} exportable={actions === undefined} />
    {normalized.narration ? <p>{normalized.narration}</p> : null}
  </section>;

  if (variant === 'compact') {
    return (
      <div
        ref={specimenRef}
        className="wb-specimen wb-specimen--compact"
        data-evidence-specimen=""
        data-specimen-variant="compact"
        data-specimen-kind={normalized.kind}
        data-specimen-validation={anatomy.header.validationState ?? 'none'}
        data-specimen-fixture={fixture ? 'true' : 'false'}
        data-specimen-citable={fixture || failed ? 'false' : 'true'}
      >
        <div className="wb-specimen-seals">
          <Seal tone={failed ? 'bad' : anatomy.header.validationState ?? undefined} attr={{ 'data-specimen-validation-label': '' }}>
            {anatomy.header.validationText}
          </Seal>
          <Seal>{normalized.kind}</Seal>
          {fixture ? <Seal tone="fixture">fixture</Seal> : null}
          {anatomy.header.staleness === 'stale' ? <Seal tone="stale">stale</Seal> : null}
          {primary.available ? <Seal tone="confidence">{primary.confidenceText}</Seal> : null}
        </div>
        <AcceptedReading owner={readingOwner} anatomy={anatomy} compact reference={reference} />
        <div className="wb-specimen-finding" data-specimen-finding="" data-evidence-finding-title="">{anatomy.finding.sentence}</div>
        {anatomy.relationScope ? <>
          <p className="wb-reading-basis" data-relation-selection-rule="">{anatomy.relationScope.selection}</p>
          <RelationCoverage record={normalized} answerNodeId={answerNodeId} owner={readingOwner} variant={variant} currentRelation={anatomy.currentRelation} />
        </> : null}
        {primary.available ? (
          <div className="wb-specimen-statline" data-specimen-stat="">
            <span>{primary.statText}</span>
            <span data-specimen-estimate="">{primary.estimateText}</span>
            <span className="wb-specimen-n-eff-line" data-specimen-n-eff-label={primary.nEffLabel}>
              <span>{primary.nEffLabel}</span>
              <span data-specimen-n-eff="">{primary.nEffText}</span>
            </span>
            <span data-specimen-p-adj="">p_adj {primary.pAdjText}</span>
            <span data-specimen-q="">q {primary.qText}</span>
          </div>
        ) : primary.negative ? (
          <NegativeBand negative={primary.negative} compact />
        ) : (
          <div className="wb-specimen-statline is-missing">统计量 not_recorded</div>
        )}
        {anatomy.moduleSummary ? (
          <div className="wb-specimen-module-compact" data-specimen-module-compact="">
            <span>{anatomy.moduleSummary.stableText}</span>
            <span>gate {anatomy.moduleSummary.gate}</span>
            <span>{anatomy.moduleSummary.controlText}</span>
          </div>
        ) : null}
        {showFigure ? (
          <div className="wb-specimen-figure" data-specimen-figure="">
            {anatomy.relationScope ? <p className="wb-reading-basis">图示仅含本卡选登关系，当前展示 {Math.min(forest.rows.length, 4)} 条，不是全体候选排序。</p> : null}
            <ForestPlot rows={forest.rows.slice(0, 4)} title={forest.title} compact />
            <NegativePanel summary={negative} compact />
          </div>
        ) : null}
        <div className="wb-specimen-boundary">{anatomy.finding.boundary}</div>
        {fixture ? <div className="wb-specimen-warning">fixture 示例：不可引用或导出为论文证据。</div> : null}
        {failed ? <div className="wb-specimen-warning is-bad">未通过回答校验，不可作为证据。</div> : null}
      </div>
    );
  }

  return (
    <div
      ref={specimenRef}
      className="wb-specimen wb-specimen--full"
      data-evidence-specimen=""
      data-specimen-variant="full"
      data-specimen-kind={normalized.kind}
      data-specimen-validation={anatomy.header.validationState ?? 'none'}
      data-specimen-fixture={fixture ? 'true' : 'false'}
      data-specimen-citable={fixture || failed ? 'false' : 'true'}
    >
      <header className="wb-specimen-head">
        <div className="wb-specimen-pair" data-specimen-subject="">{anatomy.header.pairText}</div>
        <div className="wb-specimen-condition">
          <span data-specimen-condition="">{anatomy.header.conditionText}</span>
          <span aria-hidden="true">·</span>
          <span>dataset {anatomy.header.datasetVersion}</span>
          <span aria-hidden="true">·</span>
          <span>{anatomy.header.genomeVersion}</span>
        </div>
        <div className="wb-specimen-seals">
          <Seal tone={failed ? 'bad' : anatomy.header.validationState ?? undefined} attr={{ 'data-specimen-validation-label': '' }}>
            {anatomy.header.validationText}
          </Seal>
          <Seal tone="kind">{normalized.kind}</Seal>
          {fixture ? <Seal tone="fixture">fixture</Seal> : <Seal tone="live">live/imported</Seal>}
          <Seal tone={anatomy.header.staleness === 'stale' ? 'stale' : 'fresh'}>
            freshness {anatomy.header.staleness}
          </Seal>
          {primary.available ? (
            <Seal tone={`confidence ${primary.confidence.level}`} attr={{ 'data-specimen-confidence': primary.confidence.level }}>
              {primary.confidenceText}
            </Seal>
          ) : null}
        </div>
      </header>

      <AcceptedReading owner={readingOwner} anatomy={anatomy} reference={reference} />

      <section className="wb-specimen-finding-block">
        <h2 data-specimen-finding="">{anatomy.finding.sentence}</h2>
        {anatomy.relationScope ? <p data-relation-selection-rule="">{anatomy.relationScope.selection}</p> : null}
        <p>{anatomy.finding.boundary}</p>
      </section>

      {anatomy.relationScope ? <RelationCoverage record={normalized} answerNodeId={answerNodeId} owner={readingOwner}
        variant={variant} currentRelation={anatomy.currentRelation} primaryRef={primaryReadingRef}>
        {statisticBand}
      </RelationCoverage> : statisticBand}

      <section className="wb-specimen-rows">
        <h3>同一关联的三项稳健性检查</h3>
        {anatomy.rows.map((row) => {
          const located = locatedRow?.kind === 'confounder' && row.key === 'confounder';
          return <div key={row.key} className={`wb-specimen-row${row.present ? '' : ' is-absent'}`} data-specimen-row={row.key}
            data-research-located={located ? 'evidence-row' : undefined} tabIndex={located ? -1 : undefined}>
            <div className="wb-specimen-row-head">
              <span className="wb-specimen-row-label">{row.label}</span>
              <span className={`wb-specimen-row-status${row.present ? '' : ' is-absent'}`}>{row.statusText}</span>
            </div>
            <div className="wb-specimen-row-headline">{row.headline}</div>
            {row.details.length > 0 ? (
              <dl className="wb-specimen-kv is-small">
                {row.details.map((detail) => (
                  <div key={detail.label} className="wb-specimen-kv-row">
                    <dt>{detail.label}</dt><dd className={detail.missing ? 'is-missing' : ''}>{detail.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {row.reason ? <div className="wb-specimen-missing">{row.reason}</div> : null}
          </div>;
        })}
      </section>

      {showFigure ? (
        <section className="wb-specimen-figure" data-specimen-figure="">
          {anatomy.relationScope ? <p className="wb-reading-basis">图示仅含本卡选登关系（{forest.rows.length} 条），不是全体候选排序。</p> : null}
          <div className="wb-specimen-figure-meta">
            <span>figure {figure.chartType}</span>
            <span>{anatomy.relationScope ? '本卡图声明 coverage' : 'coverage'} {figure.coverage}</span>
            <span>n {figure.nText}</span>
            <span>threshold {figure.thresholdText}</span>
          </div>
          <ForestPlot rows={forest.rows} title={forest.title}
            selectedId={anatomy.relationScope
              ? anatomy.currentRelation?.edgeId ?? undefined : locatedRow?.kind === 'effect' ? locatedRow.id : undefined}
            onSelect={anatomy.relationScope && selectPair ? readFigureRelation : undefined}
            focusOriginal={locatedRow?.kind === 'effect' && !currentReturn} />
          <NegativePanel summary={negative} />
          {normalized.figureSpec?.read_hint ? (
            <p className="wb-specimen-read-hint">{anatomy.relationScope ? '本卡选登图原文提示：' : ''}{normalized.figureSpec.read_hint}</p>
          ) : null}
        </section>
      ) : null}

      {anatomy.relations.length > 0 ? (
        <section className="wb-specimen-relations">
          <h3>{anatomy.relationScope ? '本卡选登关系' : '关系列表 · 默认最强'} {anatomy.primaryRelationIndex >= 0 ? `#${anatomy.primaryRelationIndex + 1}` : ''}</h3>
          <ul>
            {anatomy.relations.map((relation) => {
              const located = locatedRow?.kind === 'relation' && locatedRow.index === relation.index && locatedRow.edgeId === relation.edgeId;
              return <li key={`${relation.index}:${relation.edgeId ?? 'not_recorded'}`} data-specimen-relation={relation.index}
                data-current-relation={anatomy.primaryRelationIndex === relation.index ? 'true' : 'false'}
                data-research-located={located ? 'evidence-row' : undefined} tabIndex={located ? -1 : undefined}>
                <span className="wb-specimen-relation-dir">{relation.directionText}</span>
                <span className="wb-specimen-relation-other">{anatomy.relationScope
                  ? `${relation.srcText ?? '来源端点未记录'} → ${relation.dstText ?? '目标端点未记录'}` : relation.otherText}</span>
                <span>{relation.statText} {relation.estimateText}</span>
                <span>p_adj {relation.pAdjText}</span>
                {anatomy.relationScope && selectPair && <button type="button" className="wb-link-btn nodrag nopan" data-specimen-select-relation={relation.index}
                  aria-pressed={anatomy.primaryRelationIndex === relation.index}
                  aria-label={`查看第 ${relation.index + 1} 条关系的配对与统计量`}
                  onClick={event => readRelation(relation.index, event.currentTarget, 'row')}>
                  {anatomy.primaryRelationIndex === relation.index ? '当前展示' : '查看本条统计'}
                </button>}
              </li>;
            })}
          </ul>
        </section>
      ) : null}

      {anatomy.moduleSummary ? (
        <section className="wb-specimen-module" data-specimen-module="">
          <h3>{anatomy.moduleSummary.label}</h3>
          <div>{anatomy.moduleSummary.stableText}</div>
          <div>gate {anatomy.moduleSummary.gate} · control {anatomy.moduleSummary.controlText}</div>
          <div>{anatomy.moduleSummary.familyText}</div>
        </section>
      ) : null}

      <section className="wb-specimen-provenance">
        <h3>Provenance</h3>
        <dl className="wb-specimen-kv">
          <dt>analysis</dt><dd>{anatomy.provenance.analysisId}</dd>
          <dt>method</dt><dd>{anatomy.provenance.method}</dd>
          <dt>condition</dt><dd>{anatomy.provenance.condition}</dd>
          <dt>dataset</dt><dd>{anatomy.provenance.datasetVersion} · {anatomy.header.genomeVersion}</dd>
          <dt>hypothesis</dt><dd>{anatomy.provenance.hypothesisId} · {anatomy.provenance.hypothesisRevision}</dd>
          <dt>captured</dt><dd>{anatomy.header.capturedAt ?? 'not_recorded'}</dd>
        </dl>
        {actions === undefined || actions.includes('source') ? <HypothesisPill record={normalized} savedEvidence={savedEvidence} /> : null}
      </section>

      <section className="wb-specimen-citation">
        <h3>Methods citation</h3>
        <pre data-specimen-citation="" tabIndex={0}>{methodsCitation(normalized, 'provenance')}</pre>
        <div className="wb-specimen-actions">
          {onCopyCitation && (actions === undefined || actions.includes('quote')) ? (
            <button type="button" className="wb-toolbar-btn" onClick={onCopyCitation} disabled={fixture || failed} data-specimen-copy="">
              <Icon name="copy-clipboard" />复制引用
            </button>
          ) : null}
          {onExport && actions === undefined ? (
            <button type="button" className="wb-toolbar-btn" onClick={onExport} disabled={fixture || failed} data-specimen-export="">
              <Icon name="file" />导出审计包
            </button>
          ) : null}
        </div>
        {fixture ? <div className="wb-specimen-warning">fixture 示例：引用/导出已禁用。</div> : null}
        {failed ? <div className="wb-specimen-warning is-bad">未通过校验，不能引用或导出为证据。</div> : null}
      </section>
    </div>
  );
}
