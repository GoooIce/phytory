import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { persistActiveCanvas, useWorkbench } from '../store.ts';
import { VerificationScopeControl } from './VerificationScopeControl.tsx';
import { ResearchComposer, useResearchComposer } from '../evidence/ResearchComposer.tsx';
import { inspectCanvasDraft, prepareCanvasDraft, type CanvasQuestionDraft } from '../lib/canvas-drafts.ts';
import { saveCanvasQuestionDraft } from '../lib/canvas-draft-store.ts';
import { dispatchCanvasRequest } from '../lib/canvas-execution.ts';
import { submitsBranchKey } from '../lib/canvas-branch-references.ts';
import { ResearchWorkspaceSelector } from './ResearchWorkspaceSelector.tsx';
import { inheritedCanvasWorkspace, rememberCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
import { researchNodeIdentity } from '../lib/evidence/verification-reference.ts';
import type { ExecutionIntent } from '../lib/execution-context.ts';
import type { CanvasComposerEntry } from './canvas-draft-actions.tsx';
import { DEFAULT_RESEARCH_LIMITS } from '../lib/research-task.ts';
import { clearGoalBuffer, goalBufferKey, readGoalBuffer, writeGoalBuffer, recoverGoalBufferForEntry, type GoalBuffer } from '../lib/research-goal-buffer.ts';
import { resolveResearchEntryMode } from '../lib/research-entry-mode.ts';
import { CONDITION_LABEL } from '../lib/research.ts';
import { hypothesisGoalBody, hypothesisScopedGoal, hypothesisScopeComposition, hypothesisScopeHeader, hypothesisScopeKey, readHypothesisScope } from '../lib/hypothesis-goal-scope.ts';
import { researchRevisionShape } from '../lib/research-revision.ts';
import { verificationCriterionIssue, verificationCriterionLabel } from '../lib/verification-criterion.ts';
import { CanvasResearchSurface } from './CanvasResearchSurface.tsx';
import { CanvasContextSources } from './CanvasContextSources.tsx';
import { beginSessionCopyVisit } from '../lib/session-copy-navigation.ts';
import { researchCanvasExample } from '../lib/research-canvas-examples.ts';
import { confirmedExampleVersion } from '../lib/research-canvas-send.ts';

const INTENTS: Record<ExecutionIntent, string> = { root: '独立问题', continue: '从一个来源继续', branch: '从一个来源新建分支', 'fan-in': '合并多个来源' };

export function CanvasQuestionComposer({ entry, onClose, onSaved, onGoalChange }: { entry: CanvasComposerEntry; onClose: () => void;
  onSaved?: (draft: CanvasQuestionDraft) => void; onGoalChange?: (goal: string) => void }) {
  const nodes = useWorkbench(state => state.nodes);
  const edges = useWorkbench(state => state.edges);
  const projectId = useWorkbench(state => state.projectId);
  const sourceLabels = useMemo(() => new Map(nodes.map(node => [node.id, researchNodeIdentity(node, nodes, projectId).sourceLabel])), [nodes, projectId]);
  const source = useWorkbench(state => state.source);
  const readOnly = useWorkbench(state => state.readOnly);
  const saveError = useWorkbench(state => state.saveError);
  const [original] = useState(() => nodes.find(node => node.id === entry.draftId)?.data.questionDraft);
  const [exampleNative] = useState(() => researchCanvasExample(nodes.find(node => node.id === entry.draftId))?.native === true);
  const [researchRevision, setResearchRevision] = useState(original?.researchRevision ?? entry.researchRevision);
  const verification = researchRevisionShape(researchRevision) ? researchRevision.verification : undefined;
  const [scopeRead] = useState(() => readHypothesisScope(original?.composition));
  const [hypothesisScope] = useState(scopeRead.scope ?? entry.hypothesisScope);
  const needsExampleVersion = exampleNative && (!original?.composition.datasetVersion
    || original.exampleConfirmedDatasetVersion !== original.composition.datasetVersion);
  const originalComposition = needsExampleVersion && original ? { ...original.composition, datasetVersion: null } : original?.composition;
  const initialComposition = hypothesisScope ? hypothesisScopeComposition(hypothesisScope) : originalComposition ?? entry.initialComposition;
  const [ownerProjectId, setOwnerProjectId] = useState(original?.projectId ?? projectId);
  const bufferOwner = { projectId: ownerProjectId, draftId: entry.draftId,
    intent: original?.intent ?? entry.intent ?? 'root', sourceNodeIds: original?.sourceNodeIds ?? entry.sourceNodeIds ?? [], entryPoint: entry.entryPoint,
    hypothesisScope: hypothesisScope ? hypothesisScopeKey(hypothesisScope) : undefined,
    verificationScope: researchRevision && verification && initialComposition
      ? [researchRevision.attemptId, verification.gap, initialComposition.condition, ...(entry.verificationRecoveryScope ? [entry.verificationRecoveryScope] : [])] : undefined };
  const bufferKey = goalBufferKey(bufferOwner);
  const [originBufferKey] = useState(bufferKey);
  const [recovery] = useState<{ value: GoalBuffer | null; error?: string }>(() => {
    try {
      const value = readGoalBuffer(localStorage, bufferKey);
      return { value: recoverGoalBufferForEntry(value, entry) };
    }
    catch (error) { return { value: null, error: String(error) }; }
  });
  const [requestId] = useState(original?.requestId ?? entry.sessionCopyRequestId ?? `request-${crypto.randomUUID()}`);
  // A fresh wire chooses its own context; recovery still preserves unsent text
  // and budgets, but a previous editor selection cannot redirect this gesture.
  const fromWire = entry.entryPoint === 'wire' && !original && entry.sessionCopyCaret === undefined;
  const explicitHandoff = entry.researchMode !== undefined && !original && entry.sessionCopyCaret === undefined;
  const [intent, setIntent] = useState<ExecutionIntent>(fromWire || explicitHandoff ? entry.intent ?? 'root' : recovery.value?.intent ?? original?.intent ?? entry.intent ?? 'root');
  const [sourceNodeIds, setSourceNodeIds] = useState(fromWire || explicitHandoff ? entry.sourceNodeIds ?? [] : recovery.value?.sourceNodeIds ?? original?.sourceNodeIds ?? entry.sourceNodeIds ?? []);
  const [workspaceId, setWorkspaceId] = useState(() => original?.workspaceId
    ?? inheritedCanvasWorkspace(ownerProjectId ?? '', sourceNodeIds, nodes) ?? '');
  const workspaceTouched = useRef(false);
  useEffect(() => {
    if (workspaceTouched.current || original?.workspaceId) return;
    setWorkspaceId(inheritedCanvasWorkspace(ownerProjectId ?? '', sourceNodeIds, nodes) ?? '');
  }, [ownerProjectId, sourceNodeIds, nodes, original?.workspaceId]);
  const [reconciledText, setReconciledText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const saveLock = useRef(false);
  const [entryMode, setEntryMode] = useState(() => resolveResearchEntryMode({ explicit: verification || hypothesisScope ? 'evidence' : entry.researchMode,
    buffer: recovery.value, original, sourceEntry: entry.initialSourceUrl !== undefined }));
  const taskMode = entryMode !== 'precise';
  const opportunityMode = entryMode === 'opportunity';
  const consultationMode = entryMode === 'consultation';
  const [sourceUrl, setSourceUrl] = useState(entry.initialSourceUrl ?? recovery.value?.sourceUrl ?? original?.researchGoal?.sourceUrl ?? '');
  const [investigation, setInvestigation] = useState(!verification && !hypothesisScope && ((original ? undefined
    : nodes.find(node => node.id === researchRevision?.nodeId)?.data.questionDraft?.researchGoal?.protocol)
    ?? recovery.value?.goal.protocol ?? original?.researchGoal?.protocol) === 'investigation.v1');
  const [compareExplanations, setCompareExplanations] = useState(recovery.value?.goal.compareExplanations ?? original?.researchGoal?.compareExplanations ?? false);
  const [goal, setGoal] = useState(() => {
    const text = (explicitHandoff && !verification && entry.entryPoint !== 'hypothesis' ? entry.initialGoal : undefined)
      ?? recovery.value?.goal.text ?? entry.initialGoal ?? original?.researchGoal?.text ?? '';
    return hypothesisScope ? hypothesisGoalBody(hypothesisScope, text) : text;
  });
  const [limits, setLimits] = useState({ maxCalls: entry.initialLimits?.maxCalls ?? recovery.value?.goal.maxCalls ?? original?.researchGoal?.maxCalls ?? DEFAULT_RESEARCH_LIMITS.maxCalls,
    deadlineMs: entry.initialLimits?.deadlineMs ?? recovery.value?.goal.deadlineMs ?? original?.researchGoal?.deadlineMs ?? DEFAULT_RESEARCH_LIMITS.deadlineMs });
  const [bufferError, setBufferError] = useState<string | null>(recovery.error ?? null);
  const [inputChanged, setInputChanged] = useState(entry.initialGoal !== undefined);
  const composer = useResearchComposer(initialComposition);
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const locked = nodes.some(node => node.id === entry.draftId && (node.data.canvasExecution || node.data.researchDelivery
    || (node.data.questionDraft && 'branchSendIntent' in node.data.questionDraft && node.data.questionDraft.branchSendIntent)));
  const canSaveHere = source === 'project' && projectId !== null && ownerProjectId === projectId && !readOnly
    && !locked && (!original || original.requestId === entry.draftId);
  const graph = { projectId: projectId ?? '', requestId: entry.draftId, nodes, edges };
  const branchParentNodeId = !opportunityMode && sourceNodeIds[0] === original?.branchParentNodeId ? original?.branchParentNodeId : undefined;
  const candidate = prepareCanvasDraft({ ...graph, projectId: ownerProjectId ?? '', requestId,
    composition: hypothesisScope ? hypothesisScopeComposition(hypothesisScope) : composer.composition, intent: taskMode && opportunityMode ? 'root' : intent,
    sourceNodeIds: taskMode && opportunityMode ? [] : sourceNodeIds, branchParentNodeId, source: taskMode && opportunityMode ? undefined : original?.source,
    ...(taskMode && goal.trim() ? { researchGoal: { text: hypothesisScope ? hypothesisScopedGoal(hypothesisScope, goal) : goal, maxCalls: limits.maxCalls, deadlineMs: limits.deadlineMs,
      ...(consultationMode ? { protocol: 'research-consultation.v1' as const } : opportunityMode ? { protocol: 'research-opportunity.v1' as const, sourceUrl }
        : investigation ? { protocol: 'investigation.v1' as const, ...(compareExplanations ? { compareExplanations: true } : {}) } : {}) } } : {}),
    now: new Date().toISOString(), createdAt: original?.createdAt, baseDraft: original, workspaceId: workspaceId || null,
    researchRevision: taskMode && (opportunityMode || consultationMode) ? undefined : researchRevision });
  // The full editor replaces the card's raw text as well as its compiled
  // question; otherwise reopening the card would restore the previous input.
  if (original?.branchDraftText !== undefined) candidate.branchDraftText = candidate.question;
  if (!branchParentNodeId) delete candidate.branchParentNodeId;
  if (!taskMode) delete candidate.branchQuestionText;
  if (exampleNative) {
    candidate.exampleVersionRequired = true;
    const confirmed = confirmedExampleVersion(candidate, composer.liveVersion, !needsExampleVersion ? original?.exampleConfirmedDatasetVersion : undefined);
    if (confirmed && confirmed === candidate.composition.datasetVersion) candidate.exampleConfirmedDatasetVersion = confirmed;
    else delete candidate.exampleConfirmedDatasetVersion;
  }
  const compiled = inspectCanvasDraft(candidate, graph).compilation;
  const compilation = taskMode && !goal.trim() ? { ...compiled, text: '', issues: ['请先描述研究目标。'] } : compiled;
  const reconciliation = original ? inspectCanvasDraft(original, graph).reconciliation.filter(issue => issue !== '请先填写追问。') : [];
  const reconciliationKey = JSON.stringify({ text: compilation.text, sources: compilation.sources });
  const needsReconciliation = reconciliation.length > 0 && reconciledText !== reconciliationKey;
  const missingInvestigationVersion = taskMode && !opportunityMode && !consultationMode && investigation && !composer.version;
  const saveDisabled = !!scopeRead.issue || !canSaveHere || compilation.issues.length > 0 || needsReconciliation || (taskMode && !goal.trim()) || missingInvestigationVersion
    || (exampleNative && (!candidate.composition.datasetVersion || candidate.exampleConfirmedDatasetVersion !== candidate.composition.datasetVersion));

  useEffect(() => {
    if (!inputChanged || readOnly || locked) return;
    try {
      writeGoalBuffer(localStorage, bufferKey, { version: 1, goal: { text: goal, ...limits,
        ...(consultationMode ? { protocol: 'research-consultation.v1' as const }
          : !opportunityMode && investigation ? { protocol: 'investigation.v1' as const, ...(compareExplanations ? { compareExplanations: true } : {}) } : {}) },
        intent, sourceNodeIds, sourceUrl, entryMode });
      setBufferError(null);
    } catch { setBufferError('目标输入未能保存在浏览器；请保留当前页面并保存画布草稿'); }
  }, [entryMode, inputChanged, readOnly, locked, bufferKey, goal, limits, intent, sourceNodeIds, investigation, compareExplanations, opportunityMode, consultationMode, sourceUrl]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const root = dialog.getRootNode() as Document | ShadowRoot;
    const previous = root.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-research-goal], [data-research-search]')?.focus();
    return () => {
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
      else {
        const sourceId = entry.draftId ?? entry.sourceNodeIds?.[0];
        const sourceCard = sourceId ? root.querySelector<HTMLElement>(`[data-workbench-node-id="${CSS.escape(sourceId)}"]`) : null;
        (sourceCard ?? root.querySelector<HTMLElement>('[data-canvas-new-question]'))?.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>(taskMode ? '[data-research-goal]' : '[data-research-search]')?.focus();
  }, [taskMode]);

  useEffect(() => {
    if (!entry.sessionCopyCaret) return;
    const input = ref.current?.querySelector<HTMLTextAreaElement>('[data-research-goal]');
    if (!input) return;
    input.focus();
    input.setSelectionRange(entry.sessionCopyCaret.start, entry.sessionCopyCaret.end);
  }, []);

  const save = async (dispatchConsultation = false) => {
    if (saveDisabled || saveLock.current) return;
    saveLock.current = true; setSaving(true); setError(null);
    try {
      saveCanvasQuestionDraft(candidate, { position: entry.position });
      await persistActiveCanvas();
      const current = useWorkbench.getState();
      if (current.projectId !== candidate.projectId) throw new Error('画布已切换；请返回原画布核对保存的草稿。');
      if (hypothesisScope) {
        const saved = current.nodes.find(node => node.id === requestId)?.data.questionDraft;
        if (current.source !== 'project' || current.readOnly || current.switchingProject || current.projectRecovery || current.dirty || !saved) {
          throw new Error('账本研究草稿尚未确认保存；未发送输入仍保留，请重试。');
        }
        const inspection = inspectCanvasDraft(saved, { ...current, projectId: candidate.projectId });
        if (inspection.reconciliation.length || inspection.compilation.text !== compilation.text
          || JSON.stringify(saved.composition) !== JSON.stringify(candidate.composition)
          || JSON.stringify(saved.researchGoal) !== JSON.stringify(candidate.researchGoal)) {
          throw new Error('已保存草稿与本次预览不一致；未发送输入仍保留，请重新核对。');
        }
      }
      clearGoalBuffer(localStorage, bufferKey);
      if (originBufferKey !== bufferKey) clearGoalBuffer(localStorage, originBufferKey);
      setInputChanged(false);
      onSaved?.(candidate);
      if (dispatchConsultation && taskMode && consultationMode) {
        const saved = useWorkbench.getState().nodes.find(node => node.id === requestId)?.data.questionDraft ?? candidate;
        onClose();
        await dispatchCanvasRequest(requestId, saved.contextText, saved);
        return;
      }
      onClose();
    }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { saveLock.current = false; setSaving(false); }
  };
  return <dialog ref={ref} className="wb-canvas-composer nodrag nopan" aria-labelledby={titleId} data-canvas-question-composer=""
    aria-busy={saving} onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!saveLock.current) onClose(); }} onKeyDown={event => event.stopPropagation()}>
    <header className="wb-canvas-composer-head"><div><h2 id={titleId}>{original ? '编辑问题草稿' : '准备研究目标'}</h2>
      <p>先保存画布草稿，明确开始后才创建 Agent 会话。</p></div>
      <button type="button" className="wb-toolbar-btn" aria-label="关闭问题草稿" disabled={saving} onClick={onClose}>关闭</button></header>
    <div style={{ display: 'contents' }} inert={saving}>
    {!canSaveHere ? <div className="wb-index-warning" role="status">
      {locked ? '此请求已进入执行；请从原请求准备新分支。' : ownerProjectId && ownerProjectId !== projectId ? '画布已切换；请返回原画布编辑此草稿。' : '先新建或打开一个画布，才能保存问题。'}
      {!ownerProjectId && !readOnly ? <button type="button" className="wb-toolbar-btn" disabled={creating} data-canvas-draft-create-project=""
        onClick={() => { setCreating(true); void useWorkbench.getState().createCanvas().then(id => {
          if (id) { setOwnerProjectId(id); setIntent('root'); setSourceNodeIds([]); }
        }).finally(() => setCreating(false)); }}>{creating ? '创建中…' : '新建画布以保存草稿'}</button> : null}
    </div> : null}
    {verification ? <section aria-label="本地证据核验" data-verification-origin={verification.sourceNodeId}>
      <strong>查询本地证据 · {CONDITION_LABEL[composer.condition]}（{composer.condition}）</strong>
      <p>{composer.composition.src?.type}:{composer.composition.src?.id} → {composer.composition.dst?.type}:{composer.composition.dst?.id}</p>
      <p>{verification.gap}</p>
      {researchRevision ? <VerificationScopeControl revision={researchRevision} composition={composer.composition}
        nodes={nodes} onChange={setResearchRevision} /> : null}
      {researchRevision ? <>
        <CanvasResearchSurface owner={JSON.stringify(['composer-criterion', ownerProjectId, requestId, researchRevision.requestId, verification.criterion ?? null])}
          value={verificationCriterionIssue(researchRevision, nodes)
            ? { kind: 'criterionSource', text: verification.statement, source: verificationCriterionLabel(researchRevision, nodes) }
            : { kind: 'criterion', statement: verification.statement, gap: verification.gap, source: researchRevision.requestId,
              attribution: verificationCriterionLabel(researchRevision, nodes) }} />
        {verificationCriterionIssue(researchRevision, nodes) ? <>
          <p role="alert">{verificationCriterionIssue(researchRevision, nodes)}</p>
          <button type="button" className="wb-toolbar-btn" data-verification-reselect-criterion="" onClick={() => {
            onClose(); useWorkbench.getState().focusNode(researchRevision.nodeId);
          }}>保留原稿，返回原调查选定判据</button>
        </> : null}
      </> : null}
    </section> : hypothesisScope ? <section aria-label="沿用账本范围" data-hypothesis-goal-scope="">
      <strong>查询本地证据 · 沿用当前配对与条件</strong>
      <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{hypothesisScopeHeader(hypothesisScope)}</p>
      <p>此草稿固定以上范围。要更换配对、条件或版本，请返回账本应用筛选后重新准备；仍需确认执行。</p>
    </section> : <div className="wb-research-entry-modes" aria-label="输入方式">
      <button type="button" className={`wb-toolbar-btn${taskMode && consultationMode ? ' wb-toolbar-btn--primary' : ''}`} data-research-consultation-mode="" aria-pressed={taskMode && consultationMode}
        onClick={() => { setEntryMode('consultation'); setInputChanged(true); }}>研究咨询</button>
      <button type="button" className={`wb-toolbar-btn${taskMode && !opportunityMode && !consultationMode ? ' wb-toolbar-btn--primary' : ''}`} data-research-goal-mode="" aria-pressed={taskMode && !opportunityMode && !consultationMode}
        onClick={() => { setEntryMode('evidence'); setInputChanged(true); }}>查询本地证据</button>
      <button type="button" className={`wb-toolbar-btn${taskMode && opportunityMode ? ' wb-toolbar-btn--primary' : ''}`} data-research-opportunity-mode="" aria-pressed={taskMode && opportunityMode}
        onClick={() => { setEntryMode('opportunity'); setInputChanged(true); }}>研究新成果／方法</button>
      <button type="button" className="wb-toolbar-btn" data-research-advanced="" aria-pressed={!taskMode} onClick={() => { setEntryMode('precise'); setInputChanged(true); }}>精确编辑 · 实体与配对</button>
    </div>}
    {taskMode ? <section className="wb-goal-editor" aria-label="有界研究任务">
      {recovery.value?.goal.text ? <p className="wb-index-note" data-research-goal-restored="">已恢复此画布的未发送输入；{sourceNodeIds.length ? `含 ${sourceNodeIds.length} 个明确来源，请核对。` : '没有附带历史来源。'}</p> : null}
      <label className="wb-research-field"><span>你想弄清什么？</span>
        <textarea data-research-goal="" value={goal} maxLength={hypothesisScope ? 24000 - hypothesisScopedGoal(hypothesisScope, '').length : 24000} rows={5} onChange={event => { setGoal(event.target.value); setInputChanged(true); onGoalChange?.(event.target.value); }}
          onKeyDown={event => {
            if (consultationMode && !saveDisabled && !saving && submitsBranchKey({
              key: event.key,
              shiftKey: event.shiftKey,
              isComposing: event.nativeEvent.isComposing,
              keyCode: event.nativeEvent.keyCode,
            })) {
              event.preventDefault();
              void save(true);
            }
          }}
          placeholder={consultationMode ? '例如：解释所选结果，或帮我拆解这个研究问题、确定需要哪些资料。（Enter 发送咨询，Shift+Enter 换行）' : '例如：梳理当前研究目标下的关键线索与实体关系；遇到影响查询范围的歧义请先问我。'} /></label>
      {opportunityMode ? <>
        <label className="wb-research-field"><span>公开来源 URL</span>
          <input type="text" inputMode="url" data-research-source-url="" value={sourceUrl}
            placeholder="https://github.com/组织/项目 或公开研究文章"
            onChange={event => { setSourceUrl(event.target.value); setInputChanged(true); }} /></label>
        <p>支持公开 HTTPS 文本、HTML 或 GitHub 项目。暂不支持 PDF、权重、认证页面；保存与取消只保留原始输入，明确开始后才读取来源。</p>
        <p>结果是待验证的研究提案；未批准执行、未采用、未证明有效。</p>
      </> : consultationMode ? <p>解释明确选择的画布内容、拆解问题并整理下一步。必要时先澄清一次；本次不读取数据库或网络，咨询内容未经科学校验。</p>
        : <p>查询当前已加载领域数据集中的实体与关系；名称由 Agent 检索。涉及未登记数据的建议请先用研究咨询明确所需资料。</p>}
      {researchRevision && !opportunityMode && !consultationMode ? <p data-research-revision-source="">新修订来源任务 {researchRevision.taskId}。原目标与回执仍保留；新任务使用本次独立预算，确认原任务停止后才可明确开始。</p> : null}
      {!verification && !hypothesisScope && !opportunityMode && !consultationMode ? <label><input type="checkbox" data-research-investigation="" checked={investigation} onChange={event => { setInvestigation(event.target.checked); if (!event.target.checked) setCompareExplanations(false); setInputChanged(true); }} />允许根据结果继续调查</label> : null}
      {!opportunityMode && !consultationMode && investigation ? <p>当前支持一次出向 assoc 查询，以及从返回实体对选择一项读取已有三层证据。Agent 会先提出具体范围供你确认；各项产物分别校验，共用下方预算。</p> : null}
      {!opportunityMode && !consultationMode && investigation ? <label><input type="checkbox" data-research-compare-explanations="" checked={compareExplanations}
        onChange={event => { setCompareExplanations(event.target.checked); setInputChanged(true); }} />比较已有调整结果的不同解释</label> : null}
      {!opportunityMode && !consultationMode && investigation && compareExplanations ? <p>有实际关联后，Agent 可提出两种待检验的解释供你选择，再读取同一实体对已有的混杂分析。缺少分析时如实保留未知；不会新增计算。提问与比较也消耗下方预算，请核对调用上限。</p> : null}
      {!opportunityMode && !consultationMode ? <div className="wb-research-goal-dataset"><span>当前草稿 dataset {composer.version ?? 'not_recorded'}</span>
        <button type="button" className="wb-toolbar-btn" disabled={composer.versionLoading} data-research-goal-refresh-version="" onClick={() => void composer.refreshVersion(!hypothesisScope)}>重新读取版本</button>
        {composer.liveVersion && composer.liveVersion !== composer.version ? verification || hypothesisScope
          ? <span role="status">{hypothesisScope ? '冻结版本与当前数据版本不同，请核对执行范围；不会自动替换版本。' : '来源版本与当前数据版本不同，请核对执行范围。'}</span>
          : <button type="button" className="wb-toolbar-btn" onClick={() => composer.setVersion(composer.liveVersion)}>改用 {composer.liveVersion}</button> : null}
      </div> : opportunityMode ? <p>开始后由 Agent 读取当前数据概况；未记录的物种、单位与兼容性保留未知。</p> : null}
      {!opportunityMode && !consultationMode && composer.versionError ? <p role="alert">数据版本读取失败；目标输入已保留，请重新读取。</p> : null}
      {exampleNative && !candidate.exampleConfirmedDatasetVersion ? <p role="status" data-example-version-required="">实际研究需要重新读取并确认数据版本；示例的占位版本不会用于发送。</p> : null}
      {missingInvestigationVersion ? <p role="alert">多步调查需要实际数据版本；请重新读取版本。</p> : null}
      <p>上限：{limits.maxCalls} 次工具调用 · {Math.round(limits.deadlineMs / 1000)} 秒，包含模型运行和等待回复。可能消耗模型额度。</p>
      <details><summary>{consultationMode ? '咨询预算' : '执行预算'}</summary>
        <label className="wb-research-field"><span>最多工具调用次数</span><input data-research-max-calls="" type="number" min={1} max={100} value={limits.maxCalls}
          onChange={event => { setInputChanged(true); setLimits(current => ({ ...current, maxCalls: Math.max(1, Math.min(100, Math.trunc(Number(event.target.value)) || 1)) })); }} /></label>
        <label className="wb-research-field"><span>最多运行秒数</span><input data-research-deadline="" type="number" min={1} max={900} value={limits.deadlineMs / 1000}
          onChange={event => { setInputChanged(true); setLimits(current => ({ ...current, deadlineMs: Math.max(1, Math.min(900, Math.trunc(Number(event.target.value)) || 1)) * 1000 })); }} /></label>
        <p>运行端约束次数与时长；不提供精确金额或 token 上限。</p>
      </details>
    </section> : <ResearchComposer controller={composer} />}
    {hypothesisScope ? <p>本次只沿用明示范围，不自动附带账本条目、画布选择或会话历史。</p>
      : verification ? <p>核验引用原调查的配对证据卡，完整执行输入保留其出处。</p>
      : taskMode && opportunityMode ? <p>本次只使用所填目标与来源，不继承画布分支或会话历史。</p> : <fieldset className="wb-canvas-context"><legend>直接选择来源</legend>
      <label className="wb-research-field"><span>问题与来源关系</span><select data-canvas-context-intent="" value={intent}
        onChange={event => { setIntent(event.target.value as ExecutionIntent); setSourceNodeIds([]); setInputChanged(true); }}>
        {Object.entries(INTENTS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      {intent === 'root' ? <p>独立问题不继承画布选择、其他分支或会话历史。</p> : <>
        <p>勾选直接来源后，也会沿现有上下文边带入祖先；全部来源和顺序见下方清单。</p>
        <div className="wb-canvas-source-list">
          {nodes.filter(node => node.id !== requestId && node.data.kind !== 'frame' && !node.data.archived
            && (node.data.sessionCopyRemoved !== true || sourceNodeIds.includes(node.id))).map(node => <label key={node.id}>
            <input type="checkbox" data-canvas-context-source={node.id} checked={sourceNodeIds.includes(node.id)}
              onChange={event => { setInputChanged(true); setSourceNodeIds(current => event.target.checked ? intent === 'fan-in' ? [...current, node.id] : [node.id] : current.filter(id => id !== node.id)); }} />
            <span>{sourceLabels.get(node.id)} <small>{node.id}</small></span></label>)}
          {sourceNodeIds.filter(id => !nodes.some(node => node.id === id && !node.data.archived)).map(id => <label key={id}>
            <input type="checkbox" checked data-canvas-context-source={id} onChange={() => { setInputChanged(true); setSourceNodeIds(current => current.filter(value => value !== id)); }} />
            <span>来源缺失或已归档：{id}（取消勾选以移除）</span></label>)}
        </div>
      </>}
    </fieldset>}
    <ResearchWorkspaceSelector value={workspaceId} onChange={value => {
      try {
        if (ownerProjectId) {
          rememberCanvasWorkspace(ownerProjectId, value);
          if (value) {
            void import('../lib/pending-excerpts.ts').then(({ flushPendingExcerptsForProject }) =>
              flushPendingExcerptsForProject(ownerProjectId, value),
            );
          }
        }
        workspaceTouched.current = true;
        setWorkspaceId(value);
        setInputChanged(true);
      }
      catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    }} />
    {opportunityMode && workspaceId ? <p className="wb-research-note">机会研究的既定协议只接受目标和来源 URL，本次不会发送工作区约定。</p> : null}
    {candidate.source ? <p className="wb-research-note" data-canvas-draft-origin="">原始来源：{candidate.source.hypothesisId ?? candidate.source.nodeId ?? 'not_recorded'} · revision {candidate.source.revision ?? 'not_recorded'} · {candidate.source.condition ?? 'not_recorded'} · dataset {candidate.source.datasetVersion ?? 'not_recorded'}</p> : null}
    {!(taskMode && opportunityMode) && sourceNodeIds.length ? <div className="wb-research-source-chips" aria-label="直接选用来源">{sourceNodeIds.map(id => <span key={id}>
      {sourceLabels.get(id) ?? id}
      {nodes.find(node => node.id === id)?.data.importSessionId && ownerProjectId ? <button type="button" className="wb-toolbar-btn" data-session-copy-draft-origin={id}
        onClick={() => {
          const origin = nodes.find(node => node.id === id);
          if (!origin?.data.importSessionId || !ownerProjectId) return;
          try {
            writeGoalBuffer(localStorage, bufferKey, { version: 1, goal: { text: goal, ...limits,
              ...(consultationMode ? { protocol: 'research-consultation.v1' as const } : !opportunityMode && investigation
                ? { protocol: 'investigation.v1' as const, ...(compareExplanations ? { compareExplanations: true } : {}) } : {}) },
              intent, sourceNodeIds, sourceUrl, entryMode });
          } catch { setBufferError('未能保存草稿输入，请留在当前页面重试'); return; }
          const input = ref.current?.querySelector<HTMLTextAreaElement>('[data-research-goal]');
          beginSessionCopyVisit({ projectId: ownerProjectId, sessionId: origin.data.importSessionId, turn: origin.data.importTurn,
            composer: { ...entry, initialGoal: undefined, sessionCopyRequestId: requestId },
            ...(input ? { caret: { start: input.selectionStart, end: input.selectionEnd } } : {}) });
          useWorkbench.getState().rememberReading({ sessions: { id: origin.data.importSessionId } });
          useWorkbench.getState().setRoute('sessions');
        }}>查看原会话</button> : null}
      {!verification ? <button type="button" className="wb-toolbar-btn" data-canvas-remove-source={id} aria-label={`移除来源 ${id}`}
        onClick={() => { setInputChanged(true); setSourceNodeIds(current => current.filter(value => value !== id)); }}>移除</button> : null}</span>)}</div> : null}
    <CanvasContextSources owner={JSON.stringify(['composer-context-sources', ownerProjectId, requestId])}
      sources={compilation.sources} directSourceNodeIds={candidate.sourceNodeIds} nodes={nodes} projectId={ownerProjectId} stage="preview" />
    <details className="wb-canvas-context-preview" open={!taskMode}><summary>{consultationMode ? '完整咨询输入预览' : '完整执行输入预览'}</summary>
      <p>新会话接收以下完整输入，包括清单中的直接来源与沿线带入来源。</p>
      <pre data-canvas-context-preview="" tabIndex={0} aria-label={consultationMode ? '完整咨询输入' : '完整执行输入'}>{compilation.text || (taskMode ? '输入目标后显示准确发送文本。' : '选择实体或配对后生成问题。')}</pre>
    </details>
    {reconciliation.length > 0 ? <div className="wb-index-warning" data-canvas-draft-reconciliation="" role="alert">
      <p>{reconciliation.join(' ')}</p>
      <label><input type="checkbox" data-canvas-draft-reconcile="" checked={reconciledText === reconciliationKey}
        onChange={event => setReconciledText(event.target.checked ? reconciliationKey : null)} />我已核对当前实体、来源与完整预览，确认更新草稿。</label>
    </div> : null}
    {compilation.issues.length > 0 ? <p className="wb-research-note" data-canvas-context-issues="">{compilation.issues.join(' ')}</p> : null}
    {scopeRead.issue || error || saveError || bufferError ? <p className="wb-index-warning" role="alert">{scopeRead.issue ?? error ?? saveError ?? bufferError}</p> : null}
    </div>
    <footer className="wb-canvas-composer-actions">
      <button type="button" className="wb-toolbar-btn" data-canvas-draft-cancel="" disabled={saving} onClick={onClose}>取消</button>
      <button type="button" className={`wb-toolbar-btn${taskMode && consultationMode ? '' : ' wb-toolbar-btn--primary'}`} data-canvas-draft-save="" disabled={saveDisabled || saving} onClick={() => { void save(false); }}>{saving ? '保存中…' : '保存未发送草稿'}</button>
      {taskMode && consultationMode ? (
        <button type="button" className="wb-toolbar-btn wb-toolbar-btn--primary" data-canvas-draft-send-now="" disabled={saveDisabled || saving} onClick={() => { void save(true); }}>
          {saving ? '发送中…' : '发送咨询'}
        </button>
      ) : null}
    </footer>
  </dialog>;
}
