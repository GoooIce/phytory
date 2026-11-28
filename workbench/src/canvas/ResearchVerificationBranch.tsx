import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { scrollWithinCanvasReader } from './reading-scroll.ts';
import { useShallow } from 'zustand/react/shallow';
import { useWorkbench } from '../store.ts';
import { executionKey, useCanvasExecutions, type CanvasExecutionView } from '../lib/canvas-execution.ts';
import type { ResearchRecordContext } from '../lib/research-evidence-locator.ts';
import { CONDITION_LABEL } from '../lib/research.ts';
import { investigationVerification, isVerificationCondition, resolveVerificationPredictionSource,
  VERIFICATION_GOAL, type VerificationPredictionRequest } from '../lib/research-verification.ts';
import { createVerificationScope } from '../lib/research-revision.ts';
import { useCanvasDraftComposer } from './canvas-draft-actions.tsx';
import { CanvasResearchSurface, CriterionExcerptAction } from './CanvasResearchSurface.tsx';
import { canvasPredictionLocation } from '../lib/canvas-view-prediction.ts';
import { publicStatementLocation, verificationCriterionLabel, type VerificationCriterion } from '../lib/verification-criterion.ts';
import { matchesVerificationRecovery, verificationRecovery } from '../lib/verification-recovery.ts';

type QuotedMaterial = { predictionCallId?: string; publicationCallId?: string; text: string; start: number; end: number; pairNodeId?: string };
const predictionKey = (callId: string) => `prediction:${callId}`;
const publicationKey = (item: { nodeId: string; publicationCallId: string; field: string; caveatIndex?: number }) =>
  JSON.stringify([item.nodeId, item.publicationCallId, item.field, item.caveatIndex ?? null]);
export function ResearchVerificationBranch({ view, context, onPrepareRevision, prefill }: {
  view: CanvasExecutionView; context: ResearchRecordContext; onPrepareRevision?: (target: VerificationPredictionRequest) => void; prefill?: QuotedMaterial;
}) {
  const compose = useCanvasDraftComposer();
  const [error, setError] = useState('');
  const [pairNodeId, setPairNodeId] = useState('');
  const [condition, setCondition] = useState('');
  const [confirmedKey, setConfirmedKey] = useState<string | null>(null);
  const [sourceKey, setSourceKey] = useState('');
  const [excerpt, setExcerpt] = useState('');
  const [pickedRange, setPickedRange] = useState<{ sourceKey: string; text: string; start: number } | null>(null);
  const [selectedAsCriterion, setSelectedAsCriterion] = useState(false);
  const [gapValue, setGapValue] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const restoredRecovery = useRef<string | null>(null);
  const quotedMaterial = useRef<QuotedMaterial | null>(null);
  const canvas = useWorkbench(useShallow(state => ({ projectId: state.projectId, source: state.source, nodes: state.nodes,
    readOnly: state.readOnly, switchingProject: state.switchingProject,
    selectedId: state.selectedIds.length === 1 ? state.selectedId : null, focus: state.focusRequest })));
  const views = useCanvasExecutions(state => state.views);
  const visit = canvas.focus?.verificationVisit;
  const recoveryRequested = !!visit?.recoveryKey && canvas.focus?.id === view.execution.nodeId
    && canvas.selectedId === view.execution.nodeId && visit.targetId === view.execution.nodeId;
  const recovery = useMemo(() => {
    if (!recoveryRequested || !visit) return null;
    const candidate = verificationRecovery(canvas, views, visit.branchId);
    return matchesVerificationRecovery(visit, candidate) && candidate?.origin.attemptId === view.execution.attemptId ? candidate : null;
  }, [canvas, views, recoveryRequested, visit, view.execution.attemptId]);
  const source = investigationVerification(view, context);
  useLayoutEffect(() => {
    if (!recovery || !source || !visit || !canvas.focus) return;
    const focusKey = JSON.stringify([canvas.focus.nonce, recovery.key]);
    if (restoredRecovery.current === focusKey) return;
    setPairNodeId(recovery.pair.nodeId);
    setCondition(recovery.condition);
    setGapValue(recovery.gap);
    setSourceKey(''); setExcerpt(''); setPickedRange(null); setSelectedAsCriterion(false); setConfirmedKey(null); setError('');
    const frame = requestAnimationFrame(() => {
      const current = useWorkbench.getState();
      if (current.focusRequest?.nonce !== canvas.focus?.nonce || current.selectedId !== recovery.origin.nodeId
        || !matchesVerificationRecovery(visit, verificationRecovery(current, useCanvasExecutions.getState().views, visit.branchId))) return;
      const target = form.current?.querySelector<HTMLElement>('select[name="criterionSource"]')
        ?? form.current?.querySelector<HTMLElement>('[data-verification-criterion-excerpt]')
        ?? form.current?.querySelector<HTMLElement>('[data-verification-recovery-context]') ?? form.current;
      if (!target) return;
      restoredRecovery.current = focusKey;
      target.focus({ preventScroll: true });
      scrollWithinCanvasReader(target, target, 'center');
    });
    return () => cancelAnimationFrame(frame);
  }, [recovery?.key, canvas.focus?.nonce, source?.origin.attemptId]);
  useLayoutEffect(() => {
    if (!prefill || !source || prefill === quotedMaterial.current || recoveryRequested) return;
    const prediction = source.predictions.find(item => item.callId === prefill.predictionCallId);
    const publication = source.publications.find(item => item.publicationCallId === prefill.publicationCallId && item.text === prefill.text);
    const key = prediction && prediction.prediction.text === prefill.text ? predictionKey(prediction.callId)
      : publication ? publicationKey(publication) : !prefill.predictionCallId && !prefill.publicationCallId && source.publicStatement?.text === prefill.text ? 'public' : null;
    if (!key || prefill.start < 0 || prefill.end <= prefill.start || prefill.end > prefill.text.length) return;
    quotedMaterial.current = prefill;
    setSourceKey(key);
    setExcerpt(prefill.text.slice(prefill.start, prefill.end));
    setPickedRange({ sourceKey: key, text: prefill.text, start: prefill.start });
    setSelectedAsCriterion(false);
    setConfirmedKey(null);
    if (prediction) setCondition(prediction.prediction.target_condition);
    if (prefill.pairNodeId && source.pairs.some(pair => pair.nodeId === prefill.pairNodeId)) setPairNodeId(prefill.pairNodeId);
  }, [prefill, source, recoveryRequested]);
  if (recoveryRequested && !recovery) return <p role="alert" data-verification-recovery-unavailable="">
    恢复定位已失效，请从中断请求重新核对；没有代选其他配对、条件或缺口。
  </p>;
  if (!source) return null;
  const { origin } = source;
  const selectedPair = source.pairs.find(pair => pair.nodeId === pairNodeId) ?? source.pairs[0];
  const gap = source.gaps.includes(gapValue) ? gapValue : source.gaps[0];
  const publication = source.publications.find(item => publicationKey(item) === sourceKey);
  const prediction = source.predictions.find(item => predictionKey(item.callId) === sourceKey);
  const publicStatement = sourceKey === 'public' ? source.publicStatement : null;
  const readableText = publicStatement?.text ?? prediction?.prediction.text ?? publication?.text;
  const first = readableText && excerpt ? readableText.indexOf(excerpt) : -1;
  const repeated = first >= 0 && readableText!.indexOf(excerpt, first + 1) >= 0;
  const exactRange = pickedRange?.sourceKey === sourceKey && pickedRange.text === readableText
    && readableText?.slice(pickedRange.start, pickedRange.start + excerpt.length) === excerpt;
  const start = pickedRange ? (exactRange ? pickedRange.start : -1) : (repeated ? -1 : first);
  function quoteRange(original: string, start: number, end: number) {
    if (original !== readableText || start < 0 || end <= start || end > original.length) return;
    setPickedRange({ sourceKey, text: original, start });
    setExcerpt(original.slice(start, end));
    setSelectedAsCriterion(false); setConfirmedKey(null); setError('');
  }
  const criterion: VerificationCriterion | null = start >= 0 && excerpt.trim() && selectedAsCriterion
    ? publicStatement ? { version: 1, kind: 'public-statement', text: publicStatement.text,
      turn: publicStatement.turn,
      turnSeq: publicStatement.turnSeq, endSeq: publicStatement.endSeq, start, end: start + excerpt.length, selectedByResearcher: true }
    : prediction ? { version: 1, kind: 'canvas-prediction', text: prediction.prediction.text, callId: prediction.callId,
      resultSeq: prediction.resultSeq, targetCondition: prediction.prediction.target_condition, start, end: start + excerpt.length, selectedByResearcher: true }
    : publication ? {
      version: 1, kind: 'publication', nodeId: publication.nodeId, publicationCallId: publication.publicationCallId,
      field: publication.field, ...(publication.field === 'caveat' ? { caveatIndex: publication.caveatIndex } : {}),
      text: publication.text, start, end: start + excerpt.length, selectedByResearcher: true,
    } : null : null;
  const statement = criterion ? criterion.text.slice(criterion.start, criterion.end) : '';
  const selectedRevision = { version: 1 as const, ...origin, at: 'preview',
    verification: { sourceNodeId: selectedPair.nodeId, gap, statement, ...(criterion ? { criterion } : {}) } };
  const sameCondition = selectedPair.condition === condition;
  const confirmationKey = JSON.stringify([origin, selectedPair, condition, criterion, gap]);
  return <form ref={form} tabIndex={-1} aria-label="按原判据核验" data-verification-branch={origin.attemptId}
    onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const condition = String(fields.get('condition')), gap = String(fields.get('gap'));
      const state = useWorkbench.getState();
      const current = useCanvasExecutions.getState().views[executionKey(origin.projectId, origin.nodeId)];
      // An embedded form is attached to its exact original request while the
      // composed view itself owns canvas selection.
      const fresh = investigationVerification(current, prefill
        ? { projectId: state.projectId, selectedId: origin.nodeId, nodes: state.nodes } : state);
      const pair = fresh?.pairs.find(item => item.nodeId === fields.get('pair'));
      const retry = recoveryRequested && visit ? verificationRecovery(state, useCanvasExecutions.getState().views, visit.branchId) : null;
      if (recoveryRequested && (!visit || !matchesVerificationRecovery(visit, retry)
        || state.focusRequest?.nonce !== canvas.focus?.nonce || !retry || pair?.nodeId !== retry.pair.nodeId
        || condition !== retry.condition || gap !== retry.gap)) {
        setError('恢复请求或保存的配对、目标条件、缺口已变化。请返回中断请求重新定位；更换范围请从原调查另行准备。');
        return;
      }
      if (state.readOnly || state.switchingProject || !fresh || JSON.stringify(fresh.origin) !== JSON.stringify(origin)
        || !criterion || !fresh.gaps.includes(gap) || !pair
        || JSON.stringify(pair) !== JSON.stringify(selectedPair) || !isVerificationCondition(condition)) {
        setError('调查记录或画布已变化，请重新选择核验范围。');
        return;
      }
      const currentPrediction = criterion.kind === 'canvas-prediction' ? fresh.predictions.find(item => item.callId === criterion.callId) : undefined;
      const currentText = criterion.kind === 'public-statement' ? fresh.publicStatement?.text
        : criterion.kind === 'canvas-prediction' ? currentPrediction?.prediction.text : fresh.publications.find(item => item.nodeId === criterion.nodeId && item.publicationCallId === criterion.publicationCallId
          && item.field === criterion.field && (item.field !== 'caveat' || item.caveatIndex === criterion.caveatIndex))?.text;
      if (!currentText || currentText !== criterion.text || statement !== currentText.slice(criterion.start, criterion.end)
        || criterion.kind === 'public-statement' && (criterion.turn !== fresh.publicStatement?.turn
          || criterion.turnSeq !== fresh.publicStatement?.turnSeq || criterion.endSeq !== fresh.publicStatement?.endSeq)
        || criterion.kind === 'canvas-prediction' && (currentPrediction?.resultSeq !== criterion.resultSeq
          || currentPrediction.prediction.target_condition !== condition || criterion.targetCondition !== condition)) {
        setError('选定的原文或成功发表来源已变化，请重新读取并逐字选择。');
        return;
      }
      const scope = createVerificationScope(pair.condition, condition, confirmedKey === confirmationKey
        && pair.condition === selectedPair.condition && pair.nodeId === selectedPair.nodeId);
      if (!scope) {
        setError('请显式确认“同条件复查”意图；原跨条件缺口仍待核验。');
        return;
      }
      setError('');
      compose({ intent: 'branch', researchMode: 'evidence', sourceNodeIds: [pair.nodeId], initialGoal: retry?.goal ?? VERIFICATION_GOAL,
        ...(retry ? { initialLimits: retry.limits, verificationRecoveryScope: retry.bufferScope } : {}),
        initialComposition: { mode: 'pair', src: pair.src, dst: pair.dst, direction: 'out', condition, datasetVersion: pair.datasetVersion },
        researchRevision: { version: 1, ...fresh.origin, at: new Date().toISOString(),
          verification: { sourceNodeId: pair.nodeId, gap, statement, scope, criterion } } });
    }}>
    <h3>按原判据核验</h3>
    <label className="wb-research-field">待核验的缺口
      <select name="gap" value={gap} style={{ maxWidth: '100%' }} onChange={event => { setGapValue(event.target.value); setSelectedAsCriterion(false); setConfirmedKey(null); }}>{source.gaps.map((gap, index) => <option key={index} value={gap}>{gap}</option>)}</select>
    </label>
    <label className="wb-research-field">来源配对
      <select name="pair" value={selectedPair.nodeId} onChange={event => { setPairNodeId(event.target.value); setSelectedAsCriterion(false); setConfirmedKey(null); }}>
        {source.pairs.map(pair => <option key={pair.nodeId} value={pair.nodeId}>{CONDITION_LABEL[pair.condition]}（{pair.condition}） · {pair.src.type}:{pair.src.id} → {pair.dst.type}:{pair.dst.id}</option>)}
      </select>
    </label>
    <label className="wb-research-field">本次核验条件
      <select name="condition" required value={condition} onChange={event => { setCondition(event.target.value); setSelectedAsCriterion(false); setConfirmedKey(null); }}><option value="">请选择条件</option>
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
            || !matchesVerificationRecovery(visit, verificationRecovery(current, useCanvasExecutions.getState().views, recovery.branchId))) {
            setError('中断请求或来源已变化，请从画布重新选择。'); return;
          }
          current.focusNode(recovery.branchId, { verificationVisit: visit });
        }}>回到中断的核验请求</button>
      </> : <p role="alert">恢复定位已失效，请从中断请求重新核对；没有代选其他范围。</p>}
    </div> : null}
    <label className="wb-research-field">判据出处<select name="criterionSource" value={sourceKey}
      onChange={event => { setSourceKey(event.target.value); setExcerpt(''); setPickedRange(null); setSelectedAsCriterion(false); setConfirmedKey(null); }}>
      <option value="">请选择公开陈述或一项具体发表原文</option>
      {source.publicStatement ? <option value="public">禾络在原调查中的公开陈述</option> : null}
      {source.predictions.map(item => <option key={item.callId} value={predictionKey(item.callId)}>公开预测 · {item.prediction.target_condition} · 事件 {item.resultSeq}</option>)}
      {source.publications.map(item => <option key={publicationKey(item)} value={publicationKey(item)}>{item.publicationLabel} · {item.label} · {item.publicationCallId}</option>)}
    </select></label>
    {readableText ? <>
      <CriterionExcerptAction.Provider value={quoteRange}>
        <CanvasResearchSurface owner={JSON.stringify(['criterion-source', origin, sourceKey])}
          value={{ kind: 'criterionSource', text: readableText, source: publicStatement
            ? publicStatementLocation(origin.requestId, publicStatement)
            : prediction ? canvasPredictionLocation(prediction) : `成功发表 ${publication!.publicationCallId} · ${publication!.label}` }} />
      </CriterionExcerptAction.Provider>
      <label className="wb-research-field">逐字摘录包含预测与可判别判据的原文<textarea rows={4} value={excerpt} data-verification-criterion-excerpt=""
        onChange={event => { setPickedRange(null); setExcerpt(event.target.value); setSelectedAsCriterion(false); setConfirmedKey(null); }} /></label>
      <button type="button" className="wb-toolbar-btn" onClick={() => quoteRange(readableText, 0, readableText.length)}>引用这段全文</button>
      {excerpt && start >= 0 ? <p role="status">已摘录原文 · UTF-16 [{start}, {start + excerpt.length})</p> : null}
      {excerpt && start < 0 ? <p role="alert">{repeated ? '原文中有多处相同文字，请在来源中选中本次引用的位置。'
        : '摘录与这项来源不逐字一致，请在来源中选择连续原文。'}</p> : null}
      <label><input type="checkbox" checked={selectedAsCriterion} data-verification-criterion-confirm=""
        onChange={event => { setSelectedAsCriterion(event.target.checked); setConfirmedKey(null); }} />这段原文写明了所选配对在目标条件下的预测，以及判断结果的标准。</label>
    </> : null}
    {criterion ? <CanvasResearchSurface owner={JSON.stringify(['criterion-preview', origin, criterion])}
      value={{ kind: 'criterion', statement, gap, source: origin.requestId, attribution: verificationCriterionLabel(selectedRevision) }} /> : null}
    {onPrepareRevision ? <button type="button" className="wb-toolbar-btn" disabled={!isVerificationCondition(condition)} onClick={event => {
      const fields = event.currentTarget.form ? new FormData(event.currentTarget.form) : null;
      const canvas = useWorkbench.getState();
      if (!isVerificationCondition(condition) || !fields || fields.get('pair') !== selectedPair.nodeId
        || fields.get('condition') !== condition || fields.get('gap') !== gap || canvas.readOnly || canvas.switchingProject
        || canvas.projectId !== origin.projectId || canvas.selectedId !== origin.nodeId) {
        setError('画布或当前选择已变化，请重新选择补写来源。'); return;
      }
      const target: VerificationPredictionRequest = { src: selectedPair.src, dst: selectedPair.dst,
        sourceCondition: selectedPair.condition, condition, datasetVersion: selectedPair.datasetVersion,
        source: selectedPair.source, gap };
      const current = useCanvasExecutions.getState().views[executionKey(origin.projectId, origin.nodeId)];
      const resolved = resolveVerificationPredictionSource(target, current, canvas, canvas.edges);
      if (!resolved.ok) { setError(resolved.issue); return; }
      setError(''); onPrepareRevision(target);
    }}>{sameCondition ? '准备新修订，补写复查判据' : '准备新修订，补写公开预测'}</button> : null}
    {onPrepareRevision && !isVerificationCondition(condition) ? <p>选择本次核验条件后，即可为这个配对准备补写目标。</p> : null}
    {sameCondition ? <>
      <p role="status">原跨条件缺口仍待核验；本次同条件复查不能填补该缺口。</p>
      <label><input type="checkbox" name="sameConditionRecheck" data-verification-same-condition="" checked={confirmedKey === confirmationKey}
        onChange={event => setConfirmedKey(event.target.checked ? confirmationKey : null)} />我明确选择“同条件复查”，沿用原判据并使用独立预算。</label>
    </> : condition ? <p>本次为跨条件核验，沿用原判据，使用独立预算。</p> : null}
    <button type="submit" className="wb-toolbar-btn" data-prepare-verification="" disabled={recoveryRequested && !recovery || !criterion || !isVerificationCondition(condition) || prediction && prediction.prediction.target_condition !== condition || sameCondition && confirmedKey !== confirmationKey}>准备核验分支</button>
    {error ? <p role="alert">{error}</p> : null}
  </form>;
}
