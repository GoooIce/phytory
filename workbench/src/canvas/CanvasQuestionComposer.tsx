import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { VerificationScopeControl } from './VerificationScopeControl.tsx';
import { ResearchComposer, useResearchComposer } from '../evidence/ResearchComposer.tsx';
import { inspectCanvasDraft, prepareCanvasDraft, type CanvasQuestionDraft } from '../lib/canvas-drafts.ts';
import { commitComposerDraft, type ComposerCommitMode } from '../lib/canvas-turn/index.ts';
import { ResearchWorkspaceSelector } from './ResearchWorkspaceSelector.tsx';
import { inheritedCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
import type { ExecutionIntent } from '../lib/execution-context.ts';
import type { CanvasComposerEntry } from './canvas-draft-actions.tsx';
import {
  CONDITION_LABEL,
  DEFAULT_RESEARCH_LIMITS,
  clearGoalBuffer,
  goalBufferKey,
  readGoalBuffer,
  researchNodeIdentity,
  researchRevisionShape,
  resolveResearchEntryMode,
  verificationCriterionIssue,
  verificationCriterionLabel,
  writeGoalBuffer,
  type GoalBuffer,
} from '../lib/structured-research/index.ts';
import { hypothesisGoalBody, hypothesisScopedGoal, hypothesisScopeComposition, hypothesisScopeHeader, hypothesisScopeKey, readHypothesisScope } from '../lib/hypothesis-goal-scope.ts';
import { CanvasResearchSurface } from './CanvasResearchSurface.tsx';
import { CanvasContextSources } from './CanvasContextSources.tsx';
import { beginSessionCopyVisit } from '../lib/session-copies.ts';
import { researchCanvasExample } from '../lib/research-canvas-examples.ts';
import { confirmedExampleVersion } from '../lib/canvas-turn/index.ts';
import {
  ensureWorkspacePhytoryInitialized,
  type PhytoryInitActionKind,
} from '../lib/phytory-init-gate.ts';
import { METHODOLOGY_TRUTH_COMMANDS } from '../lib/phytory-projection.ts';

const INTENTS: Record<ExecutionIntent, string> = { root: '独立问题', continue: '从一个来源继续', branch: '从一个来源新建分支', 'fan-in': '合并多个来源' };

/**
 * Commit a structured composer draft while enforcing the ADR-0038 on-demand
 * `.phytory/` initialization gate only for explicit `.phytory/` persistence
 * commands when `mode === 'save-and-execute'`. Ordinary prompts and free
 * exploration never open a workspace-init blocking modal.
 */
export async function commitComposerWithWorkspaceGate(input: {
  candidate: CanvasQuestionDraft;
  mode: ComposerCommitMode;
  expectedText: string;
  position?: { x: number; y: number };
  hypothesisScope: boolean;
  onSaved?: (draft: CanvasQuestionDraft) => void;
  onClose: () => void;
  commit?: typeof commitComposerDraft;
  ensurePhytoryInitialized?: typeof ensureWorkspacePhytoryInitialized;
}): Promise<{ gated: boolean }> {
  const {
    candidate,
    mode,
    expectedText,
    position,
    hypothesisScope,
    onSaved,
    onClose,
    commit = commitComposerDraft,
    ensurePhytoryInitialized = ensureWorkspacePhytoryInitialized,
  } = input;

  if (mode === 'save-and-execute') {
    const match = /^\/([a-z0-9-]+)(?:\s|$)/i.exec(expectedText.trim());
    const command = match ? match[1].toLowerCase() : null;
    if (command && METHODOLOGY_TRUTH_COMMANDS.has(command)) {
      const wbState = useWorkbench.getState();
      const effectiveWsId = candidate.workspaceId || wbState.phytoryWorkspaceId || undefined;
      const action: PhytoryInitActionKind = command === 'to-spec'
        ? 'to-spec'
        : command === 'triage'
          ? 'triage'
          : command === 'handoff'
            ? 'handoff'
            : command === 'init-workspace'
              ? 'init-workspace'
              : 'work-item';
      const gate = await ensurePhytoryInitialized({
        workspaceId: effectiveWsId,
        action,
        actionLabel: `/${command}`,
      });
      if (!gate.ok) {
        if ((gate.status === 'error' || gate.status === 'no-workspace') && gate.error) {
          useWorkbench.getState().notify('error', gate.error);
        }
        return { gated: true };
      }
      if (!canWriteGraph(useWorkbench.getState(), 'graph-edit').ok) {
        return { gated: true };
      }
    }
  }

  await commit({
    candidate,
    mode,
    position,
    hypothesisScope,
    expectedText,
    onSaved,
  });
  onClose();
  return { gated: false };
}

export function CanvasQuestionComposer({ entry, onClose, onSaved, onGoalChange }: { entry: CanvasComposerEntry; onClose: () => void;
  onSaved?: (draft: CanvasQuestionDraft) => void; onGoalChange?: (goal: string) => void }) {
  const nodes = useWorkbench(state => state.nodes);
  const edges = useWorkbench(state => state.edges);
  const projectId = useWorkbench(state => state.projectId);
  const sourceLabels = useMemo(() => new Map(nodes.map(node => [node.id, researchNodeIdentity(node, nodes, projectId).sourceLabel])), [nodes, projectId]);
  const source = useWorkbench(state => state.source);
  const storeReadOnly = useWorkbench(state => !canWriteGraph(state, 'graph-edit').ok);
  const targetDraftNode = entry.draftId ? nodes.find(node => node.id === entry.draftId) : undefined;
  const readOnly = storeReadOnly || Boolean(targetDraftNode?.data.archived);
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
      return { value: readGoalBuffer(localStorage, bufferKey, entry) };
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
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [savingMode, setSavingMode] = useState<ComposerCommitMode | null>(null);
  const saving = savingMode !== null;
  const saveLock = useRef(false);
  const [entryMode, setEntryMode] = useState(() => resolveResearchEntryMode({ explicit: verification || hypothesisScope ? 'evidence' : entry.researchMode,
    buffer: recovery.value, original }));
  const taskMode = entryMode !== 'precise';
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
  const branchParentNodeId = sourceNodeIds[0] === original?.branchParentNodeId ? original?.branchParentNodeId : undefined;
  const candidate = prepareCanvasDraft({ ...graph, projectId: ownerProjectId ?? '', requestId,
    composition: hypothesisScope ? hypothesisScopeComposition(hypothesisScope) : composer.composition, intent,
    sourceNodeIds, branchParentNodeId, source: original?.source,
    ...(taskMode && goal.trim() ? { researchGoal: { text: hypothesisScope ? hypothesisScopedGoal(hypothesisScope, goal) : goal, maxCalls: limits.maxCalls, deadlineMs: limits.deadlineMs,
      ...(investigation ? { protocol: 'investigation.v1' as const, ...(compareExplanations ? { compareExplanations: true } : {}) } : {}) } } : {}),
    now: new Date().toISOString(), createdAt: original?.createdAt, baseDraft: original, workspaceId: workspaceId || null,
    researchRevision });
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
  const originalInspection = original ? inspectCanvasDraft(original, graph) : null;
  const upstreamUpdated = Boolean(originalInspection?.upstreamUpdated && originalInspection.blockingIssues.length === 0);
  const originalBlockingIssues = originalInspection
    ? originalInspection.blockingIssues.filter(issue => issue !== '请先填写追问。')
    : [];
  const missingInvestigationVersion = taskMode && investigation && !composer.version;
  const saveDisabled = !!scopeRead.issue || !canSaveHere || compilation.issues.length > 0 || (taskMode && !goal.trim()) || missingInvestigationVersion
    || (exampleNative && (!candidate.composition.datasetVersion || candidate.exampleConfirmedDatasetVersion !== candidate.composition.datasetVersion));

  useEffect(() => {
    if (!inputChanged || readOnly || locked) return;
    try {
      writeGoalBuffer(localStorage, bufferKey, { version: 1, goal: { text: goal, ...limits,
        ...(investigation ? { protocol: 'investigation.v1' as const, ...(compareExplanations ? { compareExplanations: true } : {}) } : {}) },
        intent, sourceNodeIds, entryMode });
      setBufferError(null);
    } catch { setBufferError('目标输入未能保存在浏览器；请保留当前页面并保存画布草稿'); }
  }, [entryMode, inputChanged, readOnly, locked, bufferKey, goal, limits, intent, sourceNodeIds, investigation, compareExplanations]);

  const fallbackSourceId = entry.draftId ?? entry.sourceNodeIds?.[0];
  const fallbackSourceIdRef = useRef<string | undefined>(fallbackSourceId);
  useLayoutEffect(() => {
    fallbackSourceIdRef.current = fallbackSourceId;
  });
  const caretStart = entry.sessionCopyCaret?.start;
  const caretEnd = entry.sessionCopyCaret?.end;
  const appliedCaretRef = useRef<string | null>(null);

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
        const sourceId = fallbackSourceIdRef.current;
        const sourceCard = sourceId ? root.querySelector<HTMLElement>(`[data-workbench-node-id="${CSS.escape(sourceId)}"]`) : null;
        (sourceCard ?? root.querySelector<HTMLElement>('[data-canvas-new-question]'))?.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>(taskMode ? '[data-research-goal]' : '[data-research-search]')?.focus();
  }, [taskMode]);

  useEffect(() => {
    if (caretStart === undefined || caretEnd === undefined) return;
    const key = `${caretStart}:${caretEnd}`;
    if (appliedCaretRef.current === key) return;
    const input = ref.current?.querySelector<HTMLTextAreaElement>('[data-research-goal]');
    if (!input) return;
    appliedCaretRef.current = key;
    input.focus();
    input.setSelectionRange(caretStart, caretEnd);
  }, [caretStart, caretEnd]);

  const save = async (mode: ComposerCommitMode) => {
    const latest = useWorkbench.getState();
    const latestArchived = entry.draftId ? Boolean(latest.nodes.find(node => node.id === entry.draftId)?.data.archived) : false;
    if (saveDisabled || saveLock.current || !canWriteGraph(latest, 'graph-edit').ok || latestArchived) return;
    saveLock.current = true; setSavingMode(mode); setError(null);
    try {
      await commitComposerWithWorkspaceGate({
        candidate,
        mode,
        expectedText: compilation.text,
        position: entry.position,
        hypothesisScope: Boolean(hypothesisScope),
        onSaved: savedDraft => {
          clearGoalBuffer(localStorage, bufferKey);
          if (originBufferKey !== bufferKey) clearGoalBuffer(localStorage, originBufferKey);
          setInputChanged(false);
          onSaved?.(savedDraft);
        },
        onClose,
      });
    }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { saveLock.current = false; setSavingMode(null); }
  };
  return <dialog ref={ref} className="wb-canvas-composer nodrag nopan" aria-labelledby={titleId} data-canvas-question-composer=""
    aria-busy={saving} onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!saveLock.current) onClose(); }} onKeyDown={event => event.stopPropagation()}>
    <header className="wb-canvas-composer-head"><div><h2 id={titleId}>{original ? '编辑结构化参数' : '结构化参数配置'}</h2>
      <p>按需调整结构化研究参数；可直接「保存并执行」，或「仅存草稿」留待稍后发送。</p></div>
      <button type="button" className="wb-toolbar-btn" aria-label="关闭问题草稿" disabled={saving} onClick={onClose}>关闭</button></header>
    <div style={{ display: 'contents' }} inert={saving}>
    {!canSaveHere ? <div className="wb-index-warning" role="status">
      {locked ? '此请求已进入执行；请从原请求准备新分支。' : ownerProjectId && ownerProjectId !== projectId ? '画布已切换；请返回原画布编辑此草稿。' : '先新建或打开一个画布，才能保存问题。'}
      {!ownerProjectId && !readOnly ? <button type="button" className="wb-toolbar-btn" disabled={creating} data-canvas-draft-create-project=""
        onClick={() => { if (readOnly) return; setCreating(true); void useWorkbench.getState().createCanvas().then(id => {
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
      <button type="button" className={`wb-toolbar-btn${taskMode ? ' wb-toolbar-btn--primary' : ''}`} data-research-goal-mode="" aria-pressed={taskMode}
        onClick={() => { setEntryMode('evidence'); setInputChanged(true); }}>查询本地证据</button>
      <button type="button" className={`wb-toolbar-btn${!taskMode ? ' wb-toolbar-btn--primary' : ''}`} data-research-advanced="" aria-pressed={!taskMode} onClick={() => { setEntryMode('precise'); setInputChanged(true); }}>精确编辑 · 实体与配对</button>
    </div>}
    {taskMode ? <section className="wb-goal-editor" aria-label="有界研究任务">
      {recovery.value?.goal.text ? <p className="wb-index-note" data-research-goal-restored="">已恢复此画布的未发送输入；{sourceNodeIds.length ? `含 ${sourceNodeIds.length} 个明确来源，请核对。` : '没有附带历史来源。'}</p> : null}
      <label className="wb-research-field"><span>你想弄清什么？</span>
        <textarea data-research-goal="" value={goal} maxLength={hypothesisScope ? 24000 - hypothesisScopedGoal(hypothesisScope, '').length : 24000} rows={5} onChange={event => { setGoal(event.target.value); setInputChanged(true); onGoalChange?.(event.target.value); }}
          placeholder="例如：梳理当前研究目标下的关键线索与实体关系；遇到影响查询范围的歧义请先问我。" /></label>
      <p>查询当前已加载领域数据集中的实体与关系；名称由 Agent 检索。</p>
      {researchRevision ? <p data-research-revision-source="">新修订来源任务 {researchRevision.taskId}。原目标与回执仍保留；新任务使用本次独立预算，确认原任务停止后才可明确开始。</p> : null}
      {!verification && !hypothesisScope ? <label><input type="checkbox" data-research-investigation="" checked={investigation} onChange={event => { setInvestigation(event.target.checked); if (!event.target.checked) setCompareExplanations(false); setInputChanged(true); }} />允许根据结果继续调查</label> : null}
      {investigation ? <p>当前支持先检索关联实体，再从返回候选中选择一项读取已有结构化证据。Agent 会先提出具体范围供你确认；各项产物分别校验，共用下方预算。</p> : null}
      {investigation ? <label><input type="checkbox" data-research-compare-explanations="" checked={compareExplanations}
        onChange={event => { setCompareExplanations(event.target.checked); setInputChanged(true); }} />比较已有调整结果的不同解释</label> : null}
      {investigation && compareExplanations ? <p>有实际关联后，Agent 可提出两种待检验的解释供你选择，再读取同一实体对已有的混杂分析。缺少分析时如实保留未知；不会新增计算。提问与比较也消耗下方预算，请核对调用上限。</p> : null}
      <div className="wb-research-goal-dataset"><span>当前草稿 dataset {composer.version ?? 'not_recorded'}</span>
        <button type="button" className="wb-toolbar-btn" disabled={composer.versionLoading} data-research-goal-refresh-version="" onClick={() => void composer.refreshVersion(!hypothesisScope)}>重新读取版本</button>
        {composer.liveVersion && composer.liveVersion !== composer.version ? verification || hypothesisScope
          ? <span role="status">{hypothesisScope ? '冻结版本与当前数据版本不同，请核对执行范围；不会自动替换版本。' : '来源版本与当前数据版本不同，请核对执行范围。'}</span>
          : <button type="button" className="wb-toolbar-btn" onClick={() => composer.setVersion(composer.liveVersion)}>改用 {composer.liveVersion}</button> : null}
      </div>
      {composer.versionError ? <p role="alert">数据版本读取失败；目标输入已保留，请重新读取。</p> : null}
      {exampleNative && !candidate.exampleConfirmedDatasetVersion ? <p role="status" data-example-version-required="">实际研究需要重新读取并确认数据版本；示例的占位版本不会用于发送。</p> : null}
      {missingInvestigationVersion ? <p role="alert">多步调查需要实际数据版本；请重新读取版本。</p> : null}
      <p>上限：{limits.maxCalls} 次工具调用 · {Math.round(limits.deadlineMs / 1000)} 秒，包含模型运行和等待回复。可能消耗模型额度。</p>
      <details><summary>执行预算</summary>
        <label className="wb-research-field"><span>最多工具调用次数</span><input data-research-max-calls="" type="number" min={1} max={100} value={limits.maxCalls}
          onChange={event => { setInputChanged(true); setLimits(current => ({ ...current, maxCalls: Math.max(1, Math.min(100, Math.trunc(Number(event.target.value)) || 1)) })); }} /></label>
        <label className="wb-research-field"><span>最多运行秒数</span><input data-research-deadline="" type="number" min={1} max={900} value={limits.deadlineMs / 1000}
          onChange={event => { setInputChanged(true); setLimits(current => ({ ...current, deadlineMs: Math.max(1, Math.min(900, Math.trunc(Number(event.target.value)) || 1)) * 1000 })); }} /></label>
        <p>运行端约束次数与时长；不提供精确金额或 token 上限。</p>
      </details>
    </section> : <ResearchComposer controller={composer} />}
    {hypothesisScope ? <p>本次只沿用明示范围，不自动附带账本条目、画布选择或会话历史。</p>
      : verification ? <p>核验引用原调查的配对证据卡，完整执行输入保留其出处。</p>
      : <fieldset className="wb-canvas-context"><legend>直接选择来源</legend>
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
      if (readOnly) return;
      try {
        if (ownerProjectId) {
          defaultWorkspaceBindingCoordinator.bindProjectWorkspace(ownerProjectId, value);
        }
        workspaceTouched.current = true;
        setWorkspaceId(value);
        setInputChanged(true);
      }
      catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    }} />
    {candidate.source ? <p className="wb-research-note" data-canvas-draft-origin="">原始来源：{candidate.source.hypothesisId ?? candidate.source.nodeId ?? 'not_recorded'} · revision {candidate.source.revision ?? 'not_recorded'} · {candidate.source.condition ?? 'not_recorded'} · dataset {candidate.source.datasetVersion ?? 'not_recorded'}</p> : null}
    {sourceNodeIds.length ? <div className="wb-research-source-chips" aria-label="直接选用来源">{sourceNodeIds.map(id => <span key={id}>
      {sourceLabels.get(id) ?? id}
      {nodes.find(node => node.id === id)?.data.importSessionId && ownerProjectId ? <button type="button" className="wb-toolbar-btn" data-session-copy-draft-origin={id}
        onClick={() => {
          const origin = nodes.find(node => node.id === id);
          if (!origin?.data.importSessionId || !ownerProjectId) return;
          try {
            if (!readOnly) {
              writeGoalBuffer(localStorage, bufferKey, { version: 1, goal: { text: goal, ...limits,
                ...(investigation
                  ? { protocol: 'investigation.v1' as const, ...(compareExplanations ? { compareExplanations: true } : {}) } : {}) },
                intent, sourceNodeIds, entryMode });
            }
          } catch { setBufferError('未能保存草稿输入，请留在当前页面重试'); return; }
          const input = ref.current?.querySelector<HTMLTextAreaElement>('[data-research-goal]');
          beginSessionCopyVisit({ projectId: ownerProjectId, sessionId: origin.data.importSessionId, turn: origin.data.importTurn,
            composer: { ...entry, initialGoal: undefined, sessionCopyRequestId: requestId },
            ...(input ? { caret: { start: input.selectionStart, end: input.selectionEnd } } : {}) });
          useWorkbench.getState().enterSessionMode({ sessionId: origin.data.importSessionId });
        }}>查看原会话</button> : null}
      {!verification ? <button type="button" className="wb-toolbar-btn" data-canvas-remove-source={id} aria-label={`移除来源 ${id}`}
        onClick={() => { setInputChanged(true); setSourceNodeIds(current => current.filter(value => value !== id)); }}>移除</button> : null}</span>)}</div> : null}
    <CanvasContextSources owner={JSON.stringify(['composer-context-sources', ownerProjectId, requestId])}
      sources={compilation.sources} directSourceNodeIds={candidate.sourceNodeIds} nodes={nodes} projectId={ownerProjectId} stage="preview" />
    <details className="wb-canvas-context-preview" open={!taskMode}><summary>完整执行输入预览</summary>
      <p>新会话接收以下完整输入，包括清单中的直接来源与沿线带入来源。</p>
      <pre data-canvas-context-preview="" tabIndex={0} aria-label="完整执行输入">{compilation.text || (taskMode ? '输入目标后显示准确发送文本。' : '选择实体或配对后生成问题。')}</pre>
    </details>
    {upstreamUpdated ? <div className="wb-draft-upstream-hint" data-draft-upstream-stale={requestId} role="status">
      <p>上游已更新：保存将自动同步最新上下文快照，完整保留你填写的问题正文。</p>
    </div> : null}
    {originalBlockingIssues.length > 0 ? <div className="wb-index-warning" data-canvas-draft-reconciliation="" role="alert">
      <p>{originalBlockingIssues.join(' ')}</p>
    </div> : null}
    {compilation.issues.length > 0 ? <p className="wb-research-note" data-canvas-context-issues="">{compilation.issues.join(' ')}</p> : null}
    {scopeRead.issue || error || saveError || bufferError ? <p className="wb-index-warning" role="alert">{scopeRead.issue ?? error ?? saveError ?? bufferError}</p> : null}
    </div>
    <footer className="wb-canvas-composer-actions">
      <button type="button" className="wb-toolbar-btn" data-canvas-draft-cancel="" disabled={saving} onClick={onClose}>取消</button>
      <button type="button" className="wb-toolbar-btn" data-canvas-draft-save="" disabled={saveDisabled || saving} onClick={() => { void save('save-only'); }}>
        {savingMode === 'save-only' ? '保存中…' : '仅存草稿'}
      </button>
      <button type="button" className="wb-toolbar-btn wb-toolbar-btn--primary" data-canvas-draft-save-and-execute="" data-canvas-draft-send-now="" disabled={saveDisabled || saving} onClick={() => { void save('save-and-execute'); }}>
        {savingMode === 'save-and-execute' ? '保存并执行中…' : '保存并执行'}
      </button>
    </footer>
  </dialog>;
}
