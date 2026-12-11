import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { scrollWithinCanvasReader } from './reading-scroll.ts';
import { useShallow } from 'zustand/react/shallow';
import { useWorkbench } from '../store.ts';
import { executionKey, useCanvasExecutions, type CanvasExecutionView } from '../lib/canvas-turn/index.ts';
import {
  CONDITION_LABEL,
  buildVerificationBranchSubmission,
  evaluateVerificationBranch,
  investigationVerification,
  isVerificationCondition,
  prepareVerificationPredictionRevision,
  resolveVerificationPrefill,
  resolveVerificationRecovery,
  type ResearchRecordContext,
  type VerificationPickedRange,
  type VerificationPredictionRequest,
  type VerificationQuotedMaterial,
} from '../lib/structured-research/index.ts';
import { useCanvasDraftComposer } from './canvas-draft-actions.tsx';
import { CanvasResearchSurface, CriterionExcerptAction } from './CanvasResearchSurface.tsx';

export function ResearchVerificationBranch({ view, context, onPrepareRevision, prefill }: {
  view: CanvasExecutionView; context: ResearchRecordContext; onPrepareRevision?: (target: VerificationPredictionRequest) => void; prefill?: VerificationQuotedMaterial;
}) {
  const compose = useCanvasDraftComposer();
  const [error, setError] = useState('');
  const [pairNodeId, setPairNodeId] = useState('');
  const [condition, setCondition] = useState('');
  const [sourceKey, setSourceKey] = useState('');
  const [excerpt, setExcerpt] = useState('');
  const [pickedRange, setPickedRange] = useState<VerificationPickedRange | null>(null);
  const [gapValue, setGapValue] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const restoredRecovery = useRef<string | null>(null);
  const quotedMaterial = useRef<VerificationQuotedMaterial | null>(null);
  const canvas = useWorkbench(useShallow(state => ({ projectId: state.projectId, source: state.source, nodes: state.nodes,
    readOnly: state.readOnly, presentation: state.presentation, switchingProject: state.switchingProject,
    selectedId: state.selectedIds.length === 1 ? state.selectedId : null, focus: state.focusRequest })));
  const views = useCanvasExecutions(state => state.views);
  const visit = canvas.focus?.verificationVisit;
  const recoveryRequested = !!visit?.recoveryKey && canvas.focus?.id === view.execution.nodeId
    && canvas.selectedId === view.execution.nodeId && visit.targetId === view.execution.nodeId;
  const recovery = useMemo(() => {
    if (!recoveryRequested || !visit) return null;
    return resolveVerificationRecovery(canvas, views, visit.branchId, { visit, originAttemptId: view.execution.attemptId });
  }, [canvas, views, recoveryRequested, visit, view.execution.attemptId]);
  const source = investigationVerification(view, context);
  const hasSource = Boolean(source);
  const focusNonce = canvas.focus?.nonce;
  const recoveryKey = recovery?.key;
  const recoveryRef = useRef(recovery);
  const visitRef = useRef(visit);
  useLayoutEffect(() => {
    recoveryRef.current = recovery;
    visitRef.current = visit;
  });
  useLayoutEffect(() => {
    const activeRecovery = recoveryRef.current;
    const activeVisit = visitRef.current;
    if (!activeRecovery || !recoveryKey || !hasSource || !activeVisit || focusNonce === undefined) return;
    const focusKey = JSON.stringify([focusNonce, recoveryKey]);
    if (restoredRecovery.current === focusKey) return;
    setPairNodeId(activeRecovery.pair.nodeId);
    setCondition(activeRecovery.condition);
    setGapValue(activeRecovery.gap);
    setSourceKey(''); setExcerpt(''); setPickedRange(null); setError('');
    const frame = requestAnimationFrame(() => {
      const current = useWorkbench.getState();
      if (current.focusRequest?.nonce !== focusNonce || current.selectedId !== activeRecovery.origin.nodeId
        || !resolveVerificationRecovery(current, useCanvasExecutions.getState().views, activeVisit.branchId, { visit: activeVisit })) return;
      const target = form.current?.querySelector<HTMLElement>('select[name="criterionSource"]')
        ?? form.current?.querySelector<HTMLElement>('[data-verification-criterion-excerpt]')
        ?? form.current?.querySelector<HTMLElement>('[data-verification-recovery-context]') ?? form.current;
      if (!target) return;
      restoredRecovery.current = focusKey;
      target.focus({ preventScroll: true });
      scrollWithinCanvasReader(target, target, 'center');
    });
    return () => cancelAnimationFrame(frame);
  }, [recoveryKey, focusNonce, hasSource]);
  useLayoutEffect(() => {
    if (!prefill || !source || prefill === quotedMaterial.current || recoveryRequested) return;
    const resolved = resolveVerificationPrefill(source, prefill);
    if (!resolved) return;
    quotedMaterial.current = prefill;
    setSourceKey(resolved.sourceKey);
    setExcerpt(resolved.excerpt);
    setPickedRange(resolved.pickedRange);
    if (resolved.condition) setCondition(resolved.condition);
    if (resolved.pairNodeId) setPairNodeId(resolved.pairNodeId);
  }, [prefill, source, recoveryRequested]);
  if (recoveryRequested && !recovery) return <p role="alert" data-verification-recovery-unavailable="">
    恢复定位已失效，请从中断请求重新核对；没有代选其他配对、条件或缺口。
  </p>;
  if (!source) return null;
  const { origin } = source;
  const canMutate = !canvas.readOnly && !canvas.presentation && !canvas.switchingProject
    && !canvas.nodes.find(item => item.id === origin.nodeId)?.data.archived;
  const branch = evaluateVerificationBranch({
    source,
    pairNodeId,
    condition,
    gapValue,
    sourceKey,
    excerpt,
    pickedRange,
    canMutate,
    recoveryBlocked: recoveryRequested && !recovery,
  });
  const {
    selectedPair,
    gap,
    sameCondition,
    sameConditionBadge,
    sourceOptions,
    readableText,
    selectedSourceLocation,
    excerptRange: { start, repeated },
    criterion,
    statement,
    criterionAttribution,
    canSubmit,
  } = branch;
  function quoteRange(original: string, rangeStart: number, rangeEnd: number) {
    if (original !== readableText || rangeStart < 0 || rangeEnd <= rangeStart || rangeEnd > original.length) return;
    setPickedRange({ sourceKey, text: original, start: rangeStart });
    setExcerpt(original.slice(rangeStart, rangeEnd));
    setError('');
  }
  return <form ref={form} tabIndex={-1} aria-label="按原判据核验" data-verification-branch={origin.attemptId}
    onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const submission = buildVerificationBranchSubmission({
        state: useWorkbench.getState(),
        views: useCanvasExecutions.getState().views,
        origin,
        selectedPair,
        formValues: {
          pairNodeId: String(fields.get('pair') ?? ''),
          condition: String(fields.get('condition') ?? ''),
          gap: String(fields.get('gap') ?? ''),
        },
        criterion,
        statement,
        embeddedInComposedView: Boolean(prefill),
        recoveryRequested,
        visit,
        expectedFocusNonce: canvas.focus?.nonce,
      });
      if (!submission.ok) {
        setError(submission.error);
        return;
      }
      setError('');
      compose(submission.composerInput);
    }}>
    <h3>按原判据核验</h3>
    <label className="wb-research-field">待核验的缺口
      <select name="gap" value={gap} disabled={!canMutate} style={{ maxWidth: '100%' }} onChange={event => { setGapValue(event.target.value); }}>{source.gaps.map((item, index) => <option key={index} value={item}>{item}</option>)}</select>
    </label>
    <label className="wb-research-field">来源配对
      <select name="pair" value={selectedPair.nodeId} disabled={!canMutate} onChange={event => { setPairNodeId(event.target.value); }}>
        {source.pairs.map(pair => <option key={pair.nodeId} value={pair.nodeId}>{CONDITION_LABEL[pair.condition]}（{pair.condition}） · {pair.src.type}:{pair.src.id} → {pair.dst.type}:{pair.dst.id}</option>)}
      </select>
    </label>
    <label className="wb-research-field">本次核验条件
      <select name="condition" required value={condition} disabled={!canMutate} onChange={event => { setCondition(event.target.value); }}><option value="">请选择条件</option>
        {Object.entries(CONDITION_LABEL).map(([value, label]) => <option key={value} value={value}>{label}（{value}）</option>)}
      </select>
    </label>
    {!source.statement ? <p role="status">禾络在这个回合没有留下公开陈述。可从已发表的原文选引判据，也可先请禾络补写预测。</p> : null}
    {recoveryRequested ? <div tabIndex={-1} data-verification-recovery-context="">
      {recovery ? <>
        <p>已沿用中断请求保存的配对、目标条件和缺口；请明确选定判据。新草稿保留原研究目标与原预算，仍需逐次确认执行。</p>
        <button type="button" className="wb-toolbar-btn" data-verification-recovery-return={recovery.branchId} onClick={() => {
          const current = useWorkbench.getState();
          if (!visit || current.selectedId !== origin.nodeId || current.focusRequest?.nonce !== canvas.focus?.nonce
            || !resolveVerificationRecovery(current, useCanvasExecutions.getState().views, recovery.branchId, { visit })) {
            setError('中断请求或来源已变化，请从画布重新选择。'); return;
          }
          current.focusNode(recovery.branchId, { verificationVisit: visit });
        }}>回到中断的核验请求</button>
      </> : <p role="alert">恢复定位已失效，请从中断请求重新核对；没有代选其他范围。</p>}
    </div> : null}
    <label className="wb-research-field">判据出处<select name="criterionSource" value={sourceKey} disabled={!canMutate}
      onChange={event => { setSourceKey(event.target.value); setExcerpt(''); setPickedRange(null); }}>
      <option value="">请选择公开陈述或一项具体发表原文</option>
      {sourceOptions.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
    </select></label>
    {readableText && selectedSourceLocation ? <>
      <CriterionExcerptAction.Provider value={quoteRange}>
        <CanvasResearchSurface owner={JSON.stringify(['criterion-source', origin, sourceKey])}
          value={{ kind: 'criterionSource', text: readableText, source: selectedSourceLocation }} />
      </CriterionExcerptAction.Provider>
      <label className="wb-research-field">逐字摘录包含预测与可判别判据的原文<textarea rows={4} value={excerpt} disabled={!canMutate} data-verification-criterion-excerpt=""
        onChange={event => { setPickedRange(null); setExcerpt(event.target.value); }} /></label>
      <button type="button" className="wb-toolbar-btn" disabled={!canMutate} data-verification-quote-full="" onClick={() => quoteRange(readableText, 0, readableText.length)}>引用这段全文</button>
      {excerpt && start >= 0 ? <p role="status" data-verification-criterion-selected="">已选定判据原文 · UTF-16 [{start}, {start + excerpt.length})</p> : null}
      {excerpt && start < 0 ? <p role="alert">{repeated ? '原文中有多处相同文字，请在来源中选中本次引用的位置。'
        : '摘录与这项来源不逐字一致，请在来源中选择连续原文。'}</p> : null}
    </> : null}
    {criterion && criterionAttribution ? <CanvasResearchSurface owner={JSON.stringify(['criterion-preview', origin, criterion])}
      value={{ kind: 'criterion', statement, gap, source: origin.requestId, attribution: criterionAttribution }} /> : null}
    {onPrepareRevision ? <button type="button" className="wb-toolbar-btn" disabled={!canMutate || !isVerificationCondition(condition)} onClick={event => {
      const fields = event.currentTarget.form ? new FormData(event.currentTarget.form) : null;
      const latestCanvas = useWorkbench.getState();
      if (!isVerificationCondition(condition) || !fields || fields.get('pair') !== selectedPair.nodeId
        || fields.get('condition') !== condition || fields.get('gap') !== gap || latestCanvas.readOnly || latestCanvas.presentation || latestCanvas.switchingProject
        || Boolean(latestCanvas.nodes.find(item => item.id === origin.nodeId)?.data.archived)
        || latestCanvas.projectId !== origin.projectId || latestCanvas.selectedId !== origin.nodeId) {
        setError('画布或当前选择已变化，请重新选择补写来源。'); return;
      }
      const target: VerificationPredictionRequest = { src: selectedPair.src, dst: selectedPair.dst,
        sourceCondition: selectedPair.condition, condition, datasetVersion: selectedPair.datasetVersion,
        source: selectedPair.source, gap };
      const current = useCanvasExecutions.getState().views[executionKey(origin.projectId, origin.nodeId)];
      const resolved = prepareVerificationPredictionRevision({ request: target, view: current, context: latestCanvas, edges: latestCanvas.edges });
      if (!resolved.ok) { setError(resolved.issue); return; }
      setError(''); onPrepareRevision(target);
    }}>{sameCondition ? '准备新修订，补写复查判据' : '准备新修订，补写公开预测'}</button> : null}
    {onPrepareRevision && !isVerificationCondition(condition) ? <p>选择本次核验条件后，即可为这个配对准备补写目标。</p> : null}
    {sameConditionBadge ? <p className="wb-verification-semantic-row" role="status">
      <span className="wb-pill wb-pill--warm" data-verification-same-condition-badge="">{sameConditionBadge}</span>
    </p> : condition ? <p>本次为跨条件核验，沿用原判据，使用独立预算。</p> : null}
    <button type="submit" className="wb-toolbar-btn" data-prepare-verification="" disabled={!canSubmit}>准备核验分支</button>
    {error ? <p role="alert">{error}</p> : null}
  </form>;
}
