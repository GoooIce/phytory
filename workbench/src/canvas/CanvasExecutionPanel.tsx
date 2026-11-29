import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useWorkbench } from '../store.ts';
import { scrollWithinCanvasReader } from './reading-scroll.ts';
import { canvasDraftVersionIssue, inspectCanvasDraft } from '../lib/canvas-drafts.ts';
import { fetchAndApplyDraftDatasetVersion, syncCanvasDraftContext } from '../lib/canvas-draft-store.ts';
import { openBranchDraft, openPanelConsultationDraft, openPanelRevisionDraft } from '../lib/canvas-branch-references.ts';
import { branchParentWaiting, supportsBranchFollowUp } from '../lib/canvas-branch-lifecycle.ts';
import { cancelBranchSend, requestBranchSend } from '../lib/canvas-branch-send.ts';
import { CONDITION_LABEL, entityText } from '../lib/research.ts';
import { readHypothesisScope } from '../lib/hypothesis-goal-scope.ts';
import { researchNodeIdentity } from '../lib/evidence/verification-reference.ts';
import { executionLabel } from '../lib/canvas-execution-state.ts';
import { answerCanvasApproval, cancelCanvasTask, dispatchCanvasRequest, executionKey, refreshCanvasExecution, useCanvasExecutions } from '../lib/canvas-execution.ts';
import { openDshSession } from '../lib/host-bridge.ts';
import { useCanvasDraftComposer } from './canvas-draft-actions.tsx';
import { canvasApprovalCard } from '../lib/canvas-approval.ts';
import { canvasQuestionCard } from '../lib/canvas-question.ts';
import { ResearchQuestionPanel } from './ResearchQuestionPanel.tsx';
import { researchLookups } from '../lib/research-observation.ts';
import { ResearchInvestigationPanel } from './ResearchInvestigationPanel.tsx';
import { ResearchVerificationBranch } from './ResearchVerificationBranch.tsx';
import { resolveVerificationPredictionSource, verificationPredictionGoal, type VerificationPredictionRequest } from '../lib/research-verification.ts';
import { researchRevisionIssue, verificationContext } from '../lib/research-revision.ts';
import { matchesVerificationRecovery, readVerificationRecoveryRecords, verificationRecovery, verificationRecoveryReadTarget } from '../lib/verification-recovery.ts';
import { publicCriterionReplayIssue, verificationCriterionIssue, verificationCriterionLabel } from '../lib/verification-criterion.ts';
import { MethodCandidatePanel } from '../evidence/MethodCandidatePanel.tsx';
import { ResearchExplanationsPanel } from './ResearchExplanationsPanel.tsx';
import { investigationForObservation } from '../lib/research-explanations.ts';
import { decodeOpportunityAdmission } from '../../../packages/workbench-protocols/src/research-opportunity-schema.mjs';
import { decodeConsultationAdmission } from '../../../packages/workbench-protocols/src/research-consultation-schema.mjs';
import { ResearchConsultationPanel } from './ResearchConsultationPanel.tsx';
import { ResearchPreview } from './ResearchPreview.tsx';
import { CanvasResearchSurface } from './CanvasResearchSurface.tsx';
import { CanvasContextSources } from './CanvasContextSources.tsx';
import { ReturnToVerification, VerificationSourceLinks } from './VerificationSourceNavigation.tsx';
import { OPPORTUNITY_PREVIEW_STATES, previewInvestigation, previewOpportunity } from '../lib/research-preview.ts';
import { historicalOpportunityTarget, investigationRecordTarget, opportunityRecordTarget, matchesResearchLocatorOwner,
  resolveCurrentResearchLocator, resolveResearchRecord, resolveResearchRecordRequest, type ResearchEvidenceLocator,
  type SavedResearchRecord } from '../lib/research-evidence-locator.ts';
import type { ResearchLocatorControls } from './ResearchEvidenceLocator.tsx';

const LOOKUP_LABELS = { not_found: '未找到匹配实体', one_candidate: '检索返回一个候选', ambiguous: '存在多个候选，需要明确范围', truncated: '候选结果已截断，需要缩小检索', failed: '实体检索失败，可查看原生轨迹' };
const TASK_LABELS = { active: '研究进行中', finished: '研究已结束', partial: '已有部分产物 · 本次已停止', no_result: '未产生科学产物', cancelled: '已请求取消',
  exhausted: '预算已耗尽', disposed: '执行会话已释放', unknown: '执行状态未知' };

export function CanvasExecutionPanel() {
  const owner = useWorkbench(state => JSON.stringify([state.source, state.projectId, state.selectedId, state.switchingProject, state.readOnly]));
  // A different request gets fresh UI state. Starting its first native attempt
  // must not remount the panel or cancel work that was already authorized.
  return <OwnedCanvasExecutionPanel key={owner} panelOwner={owner} />;
}

function OwnedCanvasExecutionPanel({ panelOwner }: { panelOwner: string }) {
  const selectedId = useWorkbench(state => state.selectedId);
  const projectId = useWorkbench(state => state.projectId);
  const nodes = useWorkbench(state => state.nodes);
  const edges = useWorkbench(state => state.edges);
  const readOnly = useWorkbench(state => state.readOnly);
  const selectedFocus = useWorkbench(state => state.focusRequest?.id === state.selectedId ? state.focusRequest : null);
  const locatorRestore = selectedFocus?.researchLocator;
  const views = useCanvasExecutions(state => state.views);
  const recoveryError = useCanvasExecutions(state => state.recoveryError);
  const node = nodes.find(item => item.id === selectedId);
  const draft = node?.data.questionDraft;
  const researchIdentity = useMemo(() => draft && node ? researchNodeIdentity(node, nodes, projectId) : null,
    [draft, node, nodes, projectId]);
  const view = projectId && selectedId ? views[executionKey(projectId, selectedId)] : undefined;
  const execution = view?.execution ?? node?.data.canvasExecution;
  const attemptId = execution?.attemptId ?? null;
  const [failure, setFailure] = useState<{ attemptId: string | null; message: string } | null>(null);
  const [fetchingVersion, setFetchingVersion] = useState(false);
  const [versionFetchError, setVersionFetchError] = useState<string | null>(null);
  const error = failure && failure.attemptId === attemptId ? failure.message : null;
  const busy = useRef<{ attemptId: string | null } | null>(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const currentAttempt = () => {
    const canvas = useWorkbench.getState();
    const node = canvas.nodes.find(item => item.id === selectedId);
    return (projectId && selectedId ? useCanvasExecutions.getState().views[executionKey(projectId, selectedId)]?.execution : undefined)
      ?.attemptId ?? node?.data.canvasExecution?.attemptId ?? null;
  };
  const ownsAttempt = (expected = attemptId) => {
    const canvas = useWorkbench.getState();
    return mounted.current && panelOwner === JSON.stringify([canvas.source, canvas.projectId, canvas.selectedId, canvas.switchingProject, canvas.readOnly])
      && canvas.nodes.some(item => item.id === selectedId) && currentAttempt() === expected;
  };
  // Async failures from a departed panel/attempt never become the new one's
  // message. Synchronous recovery callers keep the existing setError API.
  const setError = (message: string | null, expected = attemptId) => {
    if (ownsAttempt(expected)) setFailure(message === null ? null : { attemptId: expected, message });
  };
  const verificationRetryButton = useRef<HTMLButtonElement>(null);
  const recoveryFocusHandled = useRef<number | null>(null);
  const verificationReadFlight = useRef<{ controller: AbortController } | null>(null);
  const [verificationRead, setVerificationRead] = useState<{ attemptId: string | null; focusNonce: number | null;
    phase: 'loading' | 'loaded' | 'error'; message: string } | null>(null);
  const visibleVerificationRead = verificationRead?.attemptId === attemptId
    && verificationRead?.focusNonce === (selectedFocus?.nonce ?? null) ? verificationRead : null;
  useLayoutEffect(() => () => {
    verificationReadFlight.current?.controller.abort();
    verificationReadFlight.current = null;
  }, [attemptId, selectedFocus?.nonce]);
  const compose = useCanvasDraftComposer();
  useLayoutEffect(() => {
    const visit = selectedFocus?.verificationVisit;
    if (!visit?.recoveryKey || !node || !selectedFocus || visit.branchId !== node.id || selectedFocus.id !== node.id
      || recoveryFocusHandled.current === selectedFocus.nonce) return;
    const current = useWorkbench.getState();
    if (!matchesVerificationRecovery(visit, verificationRecovery(current, useCanvasExecutions.getState().views, node.id))) return;
    const frame = requestAnimationFrame(() => {
      const latest = useWorkbench.getState();
      if (latest.focusRequest?.nonce !== selectedFocus.nonce || latest.selectedId !== node.id
        || !matchesVerificationRecovery(visit, verificationRecovery(latest, useCanvasExecutions.getState().views, node.id))) return;
      if (!verificationRetryButton.current) return;
      recoveryFocusHandled.current = selectedFocus.nonce;
      verificationRetryButton.current.focus({ preventScroll: true });
      scrollWithinCanvasReader(verificationRetryButton.current, verificationRetryButton.current, 'center');
    });
    return () => cancelAnimationFrame(frame);
  }, [node?.id, selectedFocus?.nonce, views, readOnly]);
  const orphans = Object.values(views).filter(item => item.orphaned);
  if (!draft || !node || !projectId || !researchIdentity) return recoveryError || orphans.length ? <aside className="wb-canvas-execution" aria-label="执行恢复">
    {recoveryError ? <p role="alert">{recoveryError}；未重新发送任何请求。</p> : null}
    {orphans.map(item => <div key={item.execution.attemptId}><p>原画布或请求已删除，结果没有转放到当前画布。</p>
      {item.execution.sessionId ? <button type="button" className="wb-toolbar-btn" onClick={() => openDshSession(item.execution.sessionId!)}>在宿主查看原执行</button> : null}</div>)}
  </aside> : null;
  const inspection = inspectCanvasDraft(draft, { projectId, requestId: node.id, nodes, edges });
  const upstreamStale = inspection.upstreamUpdated && inspection.blockingIssues.length === 0;
  const parentWaiting = branchParentWaiting(draft, nodes);
  const branchSend = supportsBranchFollowUp(draft) && (draft.intent === 'branch' || draft.intent === 'continue' || Boolean(draft.branchParentNodeId));
  const queuedWaiting = !execution && draft.branchSendIntent?.state === 'waiting';
  const queuedDispatching = !execution && draft.branchSendIntent?.state === 'dispatching';
  const queueRevertReason = !execution && !queuedWaiting && !queuedDispatching ? draft.queueRevertReason : undefined;
  const versionIssue = canvasDraftVersionIssue(draft);
  const opportunity = draft.researchGoal?.protocol === 'research-opportunity.v1' ? draft.researchGoal : undefined;
  const consultation = draft.researchGoal?.protocol === 'research-consultation.v1' ? draft.researchGoal : undefined;
  if (!execution && consultation && draft.branchDraftText !== undefined && (draft.intent === 'root' || node.id.startsWith('consult-'))) return null;
  const sourceInputValid = consultation ? decodeConsultationAdmission({ protocol: consultation.protocol!, taskId: 'draft', sessionId: 'draft', requestId: 'draft',
    maxCalls: consultation.maxCalls, deadlineMs: consultation.deadlineMs, promptText: inspection.compilation.text, goal: consultation.text }).ok
    : !opportunity || decodeOpportunityAdmission({ protocol: 'research-opportunity.v1', taskId: 'draft', sessionId: 'draft', requestId: 'draft',
      maxCalls: opportunity.maxCalls, deadlineMs: opportunity.deadlineMs, promptText: inspection.compilation.text, goal: opportunity.text, sourceUrl: opportunity.sourceUrl }).ok;
  const opportunityIds = Array.isArray(node.data.researchOpportunityIds) ? node.data.researchOpportunityIds.filter((id): id is string => typeof id === 'string') : [];
  const pending = canvasApprovalCard(view);
  const question = canvasQuestionCard(view);
  const lookups = draft.researchGoal ? researchLookups(view) : [];
  const investigation = view?.investigation ? investigationForObservation(view.investigation, view) : undefined;
  const owner = view?.execution;
  const requestAvailable = resolveResearchRecordRequest(owner, view, { projectId, selectedId, nodes }).ok;
  const previewOwner = requestAvailable && owner?.task && owner.sessionId && owner.requestId
    ? JSON.stringify([projectId, node.id, owner.attemptId, owner.task.taskId, owner.sessionId, owner.requestId]) : null;
  const recordOwner = { projectId, requestNodeId: node.id, attemptId: execution?.attemptId ?? '' };
  const opportunityTargets = new Map(opportunityIds.map(id => [id, execution ? historicalOpportunityTarget(execution, id, nodes) : undefined]));
  const openRecord = (target: SavedResearchRecord | undefined) => {
    const current = useWorkbench.getState();
    const now = useCanvasExecutions.getState().views[executionKey(projectId, node.id)];
    const result = resolveResearchRecord(target, execution, now, current);
    if (result.ok) current.focusNode(result.nodeId, { savedEvidence: true });
    else setError(result.message);
  };
  const revision = draft.researchRevision;
  const previousView = revision ? views[executionKey(revision.projectId, revision.nodeId)] : undefined;
  const previous = revision ? previousView?.execution
    ?? nodes.find(item => item.id === revision.nodeId)?.data.canvasExecution : undefined;
  const replayIssue = execution ? null : publicCriterionReplayIssue(revision, previousView);
  const revisionIssue = researchRevisionIssue(revision, previous) ?? replayIssue;
  const verification = researchIdentity.verification;
  const verificationInterrupted = Boolean(revision?.verification && execution?.endReason === 'error'
    && execution.endSeq !== undefined && execution.delivery === 'accepted' && execution.observation === 'ended'
    && execution.taskStatus?.status === 'no_result' && !node.data.answeredByNodeId);
  const nativeTurn = view?.observation?.turn;
  const artifactIds = node.data.researchArtifactIds;
  // A missing investigation end control is not a scientific empty result.
  // Only an attributed native error plus two explicit zero-call readings can
  // establish that this investigation stopped before reading any data.
  const investigationStoppedBeforeRead = Boolean(requestAvailable && !view?.readError && !view?.orphaned
    && draft.researchGoal?.protocol === 'investigation.v1' && !revision?.verification
    && execution?.task?.protocol === 'investigation.v1'
    && execution.delivery === 'accepted' && execution.observation === 'ended' && execution.endReason === 'error'
    && execution.endSeq !== undefined && execution.sessionId && execution.requestId && execution.userMessageId
    && execution.taskStatus?.status === 'no_result' && execution.taskStatus.calls === 0
    && execution.taskStatus.taskId === execution.task.taskId && execution.taskStatus.sessionId === execution.sessionId
    && execution.taskStatus.requestId === execution.requestId
    && view?.observation?.status === 'ended' && view.observation.sessionId === execution.sessionId
    && nativeTurn?.requestId === execution.requestId && nativeTurn.userMessageId === execution.userMessageId
    && nativeTurn.turn === execution.turn && nativeTurn.startSeq === execution.turnSeq
    && nativeTurn.endSeq === execution.endSeq && nativeTurn.endReason === 'error'
    && Array.isArray(nativeTurn.tools) && nativeTurn.tools.length === 0
    && !node.data.answeredByNodeId && !investigation?.artifacts.length
    && (artifactIds === undefined || Array.isArray(artifactIds) && artifactIds.length === 0)
    && !nodes.some(item => {
      const record = item.data.record;
      if (!record || !['validated', 'repaired'].includes(record.validation?.state ?? '')) return false;
      return item.id === node.id || record.provenance.sessionId === execution.sessionId
        && (record.provenance.research?.requestId === execution.requestId
          || record.provenance.itemIds?.includes(execution.userMessageId!));
    }));
  const criterionIssue = revision?.verification ? verificationCriterionIssue(revision, nodes) : null;
  const criterion = revision?.verification && !revisionIssue && !inspection.reconciliation.length ? {
    owner: JSON.stringify([projectId, node.id, revision.attemptId, revision.requestId, revision.verification.sourceNodeId]),
    value: { kind: 'criterion' as const, statement: revision.verification.statement, gap: revision.verification.gap, source: revision.requestId,
      attribution: verificationCriterionLabel(revision, nodes) },
  } : undefined;
  const ledgerScope = readHypothesisScope(draft.composition).scope;
  const { src, dst, mode, condition } = draft.composition;
  const target = (ledgerScope || !draft.researchGoal) && src
    ? [entityText(src), ...(mode === 'pair' && dst ? [entityText(dst)] : [])].join(' → ') : '';
  const scopeLabel = verification?.label ?? (target ? `${CONDITION_LABEL[condition]}（${condition}） · ${target}` : '');
  const selection = previewOwner && owner?.task && owner.requestId ? {
    owner: { projectId, requestNodeId: node.id },
    task: { taskId: owner.task.taskId, attemptId: owner.attemptId, requestId: owner.requestId },
    datasetVersion: owner.task.datasetVersion, sourceUrl: owner.task.sourceUrl,
    revision: revisionIssue === null ? revision?.taskId : undefined, readFailed: Boolean(view?.readError),
  } : undefined;
  const sourcePreview = opportunity ? view?.opportunity : undefined;
  const preview = selection ? investigation ? previewInvestigation(investigation, selection)
    : sourcePreview ? previewOpportunity(sourcePreview, selection) : undefined : undefined;
  const previewLinks = new Map<string, () => void>();
  const linkPreviewSource = (id: string, target: SavedResearchRecord) => {
    if (resolveResearchRecord(target, owner, view, { projectId, selectedId, nodes }).ok) previewLinks.set(id, () => openRecord(target));
  };
  if (preview) {
    for (const artifact of investigation?.artifacts ?? []) linkPreviewSource(artifact.identity.publicationCallId, investigationRecordTarget(recordOwner, artifact));
    for (const receipt of sourcePreview?.receipts ?? []) {
      const target = opportunityRecordTarget(recordOwner, receipt);
      linkPreviewSource(receipt.binding.publicationCallId, target);
      for (const snapshot of [...receipt.sourceSnapshots, ...receipt.profileSnapshots]) linkPreviewSource(snapshot.callId, target);
    }
  }
  const readLocator = (locator: ResearchEvidenceLocator) => {
    const current = useWorkbench.getState();
    const now = useCanvasExecutions.getState().views[executionKey(locator.projectId, locator.requestNodeId)];
    return resolveCurrentResearchLocator(locator, now, current);
  };
  const openPreviewSession = () => {
    const current = useWorkbench.getState();
    const now = useCanvasExecutions.getState().views[executionKey(projectId, node.id)];
    if (resolveResearchRecordRequest(owner, now, current).ok && now?.execution.sessionId) openDshSession(now.execution.sessionId);
  };
  const locatorIssues = [...(sourcePreview?.citationIssues ?? [])];
  const uncertain = investigation?.state === 'unknown' ? investigation : sourcePreview?.state === 'unknown' ? sourcePreview : null;
  if (uncertain) locatorIssues.push(...(uncertain.issues.length ? uncertain.issues : ['当前原生记录无法核对。']));
  else if (view?.readError) locatorIssues.push('当前原生记录无法核对。');
  if (preview?.data.scope.absences.some(item => item.cause === 'version_mismatch')) locatorIssues.push('引用与当前数据版本不匹配。');
  const locatorControls: ResearchLocatorControls | undefined = preview?.locators?.length ? {
    references: new Map(preview.locators.map(locator => [locator.id, locator])),
    read: readLocator,
    open(navigation) {
      const result = readLocator(navigation.locator);
      if (result.ok) useWorkbench.getState().focusNode(result.nodeId, { savedEvidence: true, researchLocator: navigation });
      return result;
    },
    openNativeSession: openPreviewSession,
    restore: locatorRestore && preview.locators.some(locator => locator.id === locatorRestore.locator.id)
      && matchesResearchLocatorOwner(locatorRestore.locator, owner) ? locatorRestore : undefined,
  } : undefined;
  const canCancel = execution?.taskStatus?.status === 'active' && execution.endSeq === undefined;
  const consultationNode = typeof node.data.consultationNodeId === 'string'
    ? nodes.find(item => item.id === node.data.consultationNodeId && item.data.researchConsultation) : undefined;
  const canFetchVersionInPlace = Boolean(versionIssue && !readOnly && !ledgerScope && !revision?.verification);
  const fetchVersionAndContinue = async () => {
    if (!ownsAttempt() || busy.current?.attemptId === attemptId || fetchingVersion || readOnly || !canFetchVersionInPlace) return;
    const operation = { attemptId };
    busy.current = operation;
    setFetchingVersion(true);
    setVersionFetchError(null);
    setError(null);
    try {
      const result = await fetchAndApplyDraftDatasetVersion(node.id);
      if (!ownsAttempt()) return;
      if (!result.ok) {
        setVersionFetchError(result.error);
        return;
      }
      if (parentWaiting || revisionIssue || !sourceInputValid) return;
      const latest = useWorkbench.getState();
      const postCheck = inspectCanvasDraft(result.draft, {
        projectId,
        requestId: node.id,
        nodes: latest.nodes,
        edges: latest.edges,
      });
      if (!branchSend && postCheck.blockingIssues.length > 0) return;
      if (branchSend) {
        await requestBranchSend(node.id);
        return;
      }
      const sending = dispatchCanvasRequest(node.id, result.draft.contextText, result.draft);
      operation.attemptId = currentAttempt();
      await sending;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught), operation.attemptId);
    } finally {
      if (mounted.current) setFetchingVersion(false);
      if (busy.current === operation) busy.current = null;
    }
  };
  const send = async () => {
    const canQueueBranch = branchSend && parentWaiting && !queuedWaiting && !queuedDispatching;
    if (!ownsAttempt() || busy.current?.attemptId === attemptId || readOnly || queuedWaiting || queuedDispatching || (parentWaiting && !canQueueBranch) || versionIssue || revisionIssue || !sourceInputValid || !branchSend && inspection.blockingIssues.length) return;
    const operation = { attemptId };
    busy.current = operation; setError(null);
    try {
      let effectiveDraft = draft;
      let effectiveText = inspection.compilation.text;
      if (upstreamStale && !parentWaiting) {
        const refreshed = syncCanvasDraftContext(node.id);
        if (!refreshed) throw new Error('上游上下文同步失败，请稍后重试。');
        effectiveDraft = refreshed;
        effectiveText = refreshed.contextText;
      }
      if (branchSend) {
        await requestBranchSend(node.id);
        return;
      }
      if (!ownsAttempt()) return;
      const sending = dispatchCanvasRequest(node.id, effectiveText, effectiveDraft);
      // Dispatch publishes its own attempt synchronously. Keep it locked across that transition.
      operation.attemptId = currentAttempt();
      await sending;
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught), operation.attemptId); }
    finally { if (busy.current === operation) busy.current = null; }
  };
  const decide = async (decision: 'allowed-once' | 'rejected') => {
    if (!ownsAttempt() || readOnly || !pending?.auditId) return;
    setError(null);
    try { await answerCanvasApproval(projectId, node.id, pending.key, pending.auditId, decision); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  };
  const revise = async (prediction?: VerificationPredictionRequest) => {
    if (!ownsAttempt() || busy.current?.attemptId === attemptId || !execution?.task || !execution.sessionId || !execution.requestId || !draft.researchGoal || readOnly) return;
    const operation = { attemptId };
    busy.current = operation; setError(null);
    try {
      if (prediction) {
        const canvas = useWorkbench.getState();
        if (canvas.source !== 'project' || canvas.readOnly || canvas.switchingProject
          || canvas.projectId !== projectId || canvas.selectedId !== node.id) throw new Error('画布或当前调查已变化，请重新选择补写来源。');
        const current = useCanvasExecutions.getState().views[executionKey(projectId, node.id)];
        const resolved = resolveVerificationPredictionSource(prediction, current, canvas, canvas.edges);
        const originalGoal = canvas.nodes.find(item => item.id === node.id)?.data.questionDraft?.researchGoal;
        if (!resolved.ok) throw new Error(resolved.issue);
        if (!originalGoal || resolved.origin.nodeId !== node.id) throw new Error('原调查目标或预算无法核对，请重新读取来源。');
        compose({ intent: 'branch', researchMode: 'evidence', sourceNodeIds: [resolved.sourceNodeId],
          initialGoal: verificationPredictionGoal(prediction, prediction.gap),
          initialComposition: { mode: 'pair', src: prediction.src, dst: prediction.dst,
            condition: prediction.sourceCondition, direction: 'out', datasetVersion: prediction.datasetVersion },
          initialLimits: { maxCalls: originalGoal.maxCalls, deadlineMs: originalGoal.deadlineMs },
          researchRevision: { version: 1, ...resolved.origin, at: new Date().toISOString() } });
        return;
      }
      if (canCancel) await cancelCanvasTask(projectId, node.id);
      // Native cancellation may finish after a timeline/project switch. Its
      // receipt stays with that run; it must not open a composer in a new one.
      if (!ownsAttempt()) return;
      if (opportunity) {
        openPanelRevisionDraft(node.id, {
          initialGoal: opportunity.text,
          opportunitySourceUrl: opportunity.sourceUrl,
          limits: { maxCalls: opportunity.maxCalls, deadlineMs: opportunity.deadlineMs },
        });
        return;
      }
      openPanelRevisionDraft(node.id, {
        initialGoal: draft.researchGoal.text,
        limits: { maxCalls: draft.researchGoal.maxCalls, deadlineMs: draft.researchGoal.deadlineMs },
        researchRevision: { version: 1, projectId, nodeId: node.id, taskId: execution.task.taskId,
          attemptId: execution.attemptId, sessionId: execution.sessionId, requestId: execution.requestId, at: new Date().toISOString() },
      });
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { if (busy.current === operation) busy.current = null; }
  };
  const prepareFollowup = (kind: 'consultation' | 'local_evidence' | 'public_source', goal = draft.researchGoal?.text ?? draft.question) => {
    if (readOnly) return;
    if (consultation && !consultationNode) { setError('咨询结果节点已删除或尚未保存；请明确选择新的上下文后准备问题。'); return; }
    const resultId = consultationNode?.id ?? node.id;
    const limits = draft.researchGoal ? { maxCalls: draft.researchGoal.maxCalls, deadlineMs: draft.researchGoal.deadlineMs } : undefined;
    if (kind === 'consultation') {
      try {
        openPanelConsultationDraft(resultId, { initialGoal: goal, limits });
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
      return;
    }
    if (kind === 'local_evidence') {
      try {
        openBranchDraft(resultId, { initialGoal: goal, researchMode: 'evidence', limits });
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
      return;
    }
    compose({ intent: 'root',
      researchMode: 'opportunity',
      sourceNodeIds: [], initialGoal: goal,
      initialSourceUrl: '',
      ...(limits ? { initialLimits: limits } : {}) });
  };
  const prepareVerificationRetry = async () => {
    const canvas = useWorkbench.getState();
    if (verificationReadFlight.current || canvas.readOnly || canvas.switchingProject || canvas.projectId !== projectId
      || canvas.selectedId !== node.id || canvas.selectedIds.length !== 1 || !ownsAttempt()) return;
    const focusNonce = canvas.focusRequest?.nonce ?? null;
    const target = verificationRecoveryReadTarget(canvas, node.id);
    const feedback = (phase: 'loading' | 'loaded' | 'error', message: string) =>
      setVerificationRead({ attemptId, focusNonce, phase, message });
    setError(null);
    if (!target || target.saved.attemptId !== attemptId) {
      feedback('error', '保存的中断请求或绑定来源不完整、已变化；无法安全读取。未查找替代调查，也未重新发送。');
      return;
    }
    const flight = { controller: new AbortController() };
    verificationReadFlight.current = flight;
    const isCurrent = () => {
      const now = useWorkbench.getState();
      return verificationReadFlight.current === flight && !flight.controller.signal.aborted && ownsAttempt()
        && now.selectedIds.length === 1 && (now.focusRequest?.nonce ?? null) === focusNonce
        && verificationRecoveryReadTarget(now, node.id)?.ownerKey === target.ownerKey;
    };
    try {
      let recovery = verificationRecovery(canvas, useCanvasExecutions.getState().views, node.id);
      if (!recovery) {
        feedback('loading', '正在只读加载中断记录和绑定的原调查；不会重新发送。');
        const loaded = await readVerificationRecoveryRecords(target, { signal: flight.controller.signal, isCurrent,
          onProgress: message => { if (isCurrent()) feedback('loading', message); } });
        if (!isCurrent()) return;
        const current = useWorkbench.getState();
        const views = { ...useCanvasExecutions.getState().views, ...loaded };
        recovery = verificationRecovery(current, views, node.id);
        if (!recovery) throw new Error('两份原生记录已读回，但保存的配对、冻结版本、目标条件、缺口或实际输入未能通过核对。未代选其他范围。');
        // Publish a read-only in-memory projection; no graph/journal write or
        // generic refresh path, and no re-admission of the stopped request.
        useCanvasExecutions.setState(state => ({ views: { ...state.views, ...loaded } }));
      }
      if (!isCurrent()) return;
      const current = useWorkbench.getState();
      const saved = target.draft, origin = target.revision;
      const { issue } = verificationContext(origin, saved.composition, current.nodes, saved.sourceNodeIds, { requireCriterion: true });
      const needsCriterion = issue || publicCriterionReplayIssue(origin, useCanvasExecutions.getState().views[executionKey(projectId, origin.nodeId)])
        || canvasDraftVersionIssue(saved) || inspectCanvasDraft(saved, { nodes: current.nodes, edges: current.edges, requestId: node.id, projectId }).reconciliation.length;
      feedback('loaded', '中断记录与绑定的原调查已读回并核对；原目标、预算和历史尝试保留，尚未执行新请求。');
      if (needsCriterion) {
        current.focusNode(recovery.origin.nodeId, { verificationVisit: recovery.visit });
        current.notify('info', '绑定来源已读并核对。请在原调查选定逐字判据，再准备新的核验草稿；未重新发送。');
        return;
      }
      compose({ intent: 'branch', researchMode: 'evidence', sourceNodeIds: [...saved.sourceNodeIds],
        initialComposition: saved.composition, initialGoal: target.goal.text, initialLimits: target.goal,
        verificationRecoveryScope: recovery.bufferScope,
        researchRevision: { ...origin, at: new Date().toISOString() } });
    } catch (caught) {
      if (isCurrent()) feedback('error', caught instanceof Error ? caught.message : String(caught));
    } finally {
      flight.controller.abort();
      if (verificationReadFlight.current === flight) verificationReadFlight.current = null;
      const current = useWorkbench.getState();
      if (ownsAttempt() && (current.focusRequest?.nonce ?? null) === focusNonce) {
        setVerificationRead(previous => previous?.attemptId === attemptId && previous.focusNonce === focusNonce && previous.phase === 'loading'
          ? { ...previous, phase: 'error', message: '绑定来源或保存范围在读取期间已变化；已停止恢复，可从同一入口重新核对。未转跳或重新发送。' } : previous);
      }
    }
  };
  return <>
    <aside className="wb-canvas-execution nodrag nopan" aria-label={consultation ? '咨询请求与答复' : '画布请求与执行'} data-canvas-execution-panel={node.id}>
      <header>{researchIdentity.goal ? <CanvasResearchSurface owner={JSON.stringify(['canvas-request-goal', projectId, node.id])}
        value={{ kind: 'goal', text: researchIdentity.goal }} /> : <h2>{researchIdentity.draftIssue ?? (consultation ? '研究咨询' : execution ? '执行与回答' : '问题已准备')}</h2>}
        <button type="button" className="wb-toolbar-btn" aria-label="关闭执行详情" onClick={() => useWorkbench.getState().select(null)}>关闭</button></header>
      <p>{execution ? executionLabel(execution, consultation ? '咨询' : '执行') : '草稿 · 尚未发送'}</p>
      {selectedFocus?.verificationVisit?.targetId === node.id && <ReturnToVerification />}
      {scopeLabel ? <p data-canvas-request-scope="">{scopeLabel}</p> : null}
      {verification ? <p className="wb-research-note">{verification.note}</p> : null}
      <p className="wb-research-note">{consultation ? '仅提供咨询建议，执行方案需另行授权。' : opportunity ? '新成果／方法 · 待验证的研究提案' : <>{draft.researchGoal ? '本地证据研究' : draft.composition.condition} · dataset {draft.composition.datasetVersion ?? 'not_recorded'}</>}</p>
      {!execution && draft.researchGoal ? <p className="wb-research-note" data-canvas-execution-budget="">执行预算：最多 {draft.researchGoal.maxCalls} 次工具调用 / {draft.researchGoal.deadlineMs / 1000} 秒</p> : null}
      {opportunity ? <p data-research-original-source="">输入来源（仅文字）：{opportunity.sourceUrl || '尚未填写'}；只有明确开始才读取。</p> : null}
      {!execution && criterion && <CanvasResearchSurface {...criterion} />}
      {!execution && criterionIssue && revision?.verification ? <CanvasResearchSurface
        owner={JSON.stringify(['legacy-criterion', projectId, node.id, revision.requestId])}
        value={{ kind: 'criterionSource', text: revision.verification.statement, source: verificationCriterionLabel(revision, nodes) }} /> : null}
      {revision?.verification && <VerificationSourceLinks branchId={node.id} />}
      <CanvasContextSources owner={JSON.stringify(['request-context-sources', projectId, node.id, execution ? 'saved' : 'preview'])}
        sources={execution || criterionIssue || replayIssue ? draft.sourceSnapshots : inspection.compilation.sources}
        directSourceNodeIds={draft.sourceNodeIds} nodes={nodes} projectId={projectId}
        stage={execution || criterionIssue || replayIssue ? 'saved' : 'preview'} />
      {!execution ? <>
        <details><summary>{criterionIssue || replayIssue ? '原草稿保存的输入' : consultation ? '完整咨询输入' : '完整发送预览'}</summary>
          <pre data-canvas-execution-preview="">{criterionIssue || replayIssue ? draft.contextText : inspection.compilation.text}</pre></details>
        {upstreamStale ? <p className="wb-draft-upstream-hint" role="status" data-draft-upstream-stale={node.id}>上游已更新：点击下方按钮将自动刷新最新上下文快照并发送，手写问题完整保留。</p> : null}
        {inspection.blockingIssues.map((item, i) => <p role="alert" key={i}>{item}</p>)}
        {versionIssue ? <div className="wb-canvas-version-recovery" data-canvas-version-recovery="">
          <p role="status" data-canvas-version-issue="">{versionIssue}</p>
          {canFetchVersionInPlace ? <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            disabled={fetchingVersion || readOnly || !sourceInputValid || (!branchSend && inspection.blockingIssues.length > 0) || Boolean(revisionIssue)}
            data-canvas-fetch-version-and-send=""
            onClick={() => void fetchVersionAndContinue()}
          >{fetchingVersion ? '正在读取数据版本…' : '读取当前版本并继续发送'}</button> : null}
          {versionFetchError ? <p role="alert" data-canvas-version-error="">{versionFetchError}</p> : null}
        </div> : null}
        {inspection.blockingIssues.length > 0 && !readOnly ? <button type="button" className="wb-toolbar-btn" data-canvas-identity-reselect="" onClick={() => compose({ draftId: node.id })}>编辑草稿并修正来源</button> : null}
        {revision ? <section data-research-revision-of={revision.taskId}><p>新修订来源：{revision.taskId} · 原请求 {revision.requestId}</p>
          {revisionIssue ? <p role="status">{revisionIssue}</p> : <p>已读取原任务停止回合；新任务按本次预算单独开始。</p>}
          {(replayIssue || !revisionIssue && (criterionIssue || verification?.sameCondition && !verification.confirmed)) ? <button type="button" className="wb-toolbar-btn"
            onClick={() => useWorkbench.getState().focusNode(revision.nodeId)}>返回原调查重新准备核验</button> : null}
          <button type="button" className="wb-toolbar-btn" onClick={() => { void refreshCanvasExecution(revision.projectId, revision.nodeId).catch(caught => setError(String(caught))); }}>读取原任务停止状态</button>
        </section> : null}
        {!sourceInputValid ? <p role="alert">{consultation ? '原始输入已保留。请缩短过长的上下文并核对预算，再重新编辑保存。' : '原始输入已保留。开始前请编辑为公开 HTTPS URL（不带凭证、仅标准端口），并核对预算。'}</p> : null}
        {queueRevertReason ? <p className="wb-queue-revert-banner" role="alert" data-queue-revert-reason={node.id}>{queueRevertReason}</p> : null}
        {queuedWaiting ? <p className="wb-queue-waiting-banner" role="status" data-branch-send-waiting="" data-queue-waiting-banner={node.id}>排队等待中：待来源轮正常完成后自动纳入最新结果并发送。</p> : null}
        {!queuedWaiting && parentWaiting ? <p role="status" data-branch-parent-waiting="">{branchSend ? '来源轮仍在运行中：可点击「排队发送」，待父轮正常完成后自动发出。' : '来源轮尚未完成，完成后才能发送追问。'}</p> : null}
        {queuedWaiting ? (
          <button type="button" className="wb-toolbar-btn" disabled={readOnly} data-queue-cancel={node.id}
            onClick={() => { setError(null); void cancelBranchSend(node.id).catch(caught => setError(caught instanceof Error ? caught.message : String(caught))); }}>取消排队</button>
        ) : (
          <button
            type="button"
            className={`wb-toolbar-btn ${branchSend && parentWaiting ? 'wb-toolbar-btn--queued' : 'wb-toolbar-btn--primary'}`}
            disabled={readOnly || queuedDispatching || (parentWaiting && !branchSend) || !sourceInputValid || !branchSend && inspection.blockingIssues.length > 0 || Boolean(revisionIssue || versionIssue)}
            data-canvas-execute=""
            data-queue-submit={branchSend && parentWaiting ? node.id : undefined}
            onClick={() => void send()}
          >
            {queuedDispatching ? '发送中…' : branchSend && parentWaiting ? '排队发送' : upstreamStale ? '同步最新上下文并发送' : consultation ? '发送咨询' : branchSend ? '发送追问' : '开始执行'}
          </button>
        )}
      </> : <Fragment key={execution.attemptId}>
        <p className="wb-research-note">送达：{execution.delivery} · {consultation ? '咨询内容未经科学校验' : opportunity ? '研究意见待验证；执行结束不证明科学成立' : '科学结果需单独通过校验'}</p>
        {draft.researchGoal ? <details data-research-original-goal=""><summary>原始目标与输入</summary>
          <p>{draft.researchGoal.text}</p><pre>{view?.observation?.turn?.question ?? draft.contextText}</pre>
        </details> : null}
        {execution.error ? <p role="alert">{execution.error}</p> : null}
        {view?.readError ? <p role="alert">观察中断：{view.readError}。这不表示执行已取消，也不表示审批仍然有效。</p> : null}
        {execution.task ? <section aria-label="研究任务预算" data-research-task-status={execution.taskStatus?.status ?? 'unknown'}>
          <p>{view?.readError ? '执行状态未确认' : investigationStoppedBeforeRead ? '执行在读取数据前停止' : question?.answerable ? '等待你补充' : consultation && execution.taskStatus?.status === 'finished' ? '咨询已结束' : TASK_LABELS[execution.taskStatus?.status ?? 'unknown']}
            · 工具 {execution.taskStatus?.calls ?? '未读到'}/{execution.task.maxCalls} 次 · 上限 {execution.task.deadlineMs / 1000} 秒</p>
          {execution.taskStatus?.reason ? <p>{execution.taskStatus.reason}</p> : null}
          {canCancel ? <button type="button" className="wb-toolbar-btn" data-research-task-cancel="" disabled={readOnly}
            onClick={() => { setError(null); void cancelCanvasTask(projectId, node.id).catch(caught => setError(String(caught))); }}>取消研究任务</button> : null}
        </section> : null}
        {!consultation && !verificationInterrupted && execution.task && draft.researchGoal && execution.sessionId && execution.requestId ? <button type="button" className="wb-toolbar-btn"
          data-research-prepare-revision="" disabled={readOnly} onClick={() => { void revise(); }}>
          {execution.taskStatus?.status === 'active' ? '停止并准备新修订' : '准备新修订'}</button> : null}
        {question ? question.questionState === 'recorded' ? <details data-research-question-history=""><summary>历史澄清与范围提问</summary>
          <ResearchQuestionPanel key={question.key} card={question} projectId={projectId} nodeId={node.id} />
        </details> : <ResearchQuestionPanel key={question.key} card={question} projectId={projectId} nodeId={node.id} /> : null}
        {consultation && view?.consultation ? <>
          <ResearchConsultationPanel projection={view.consultation} readOnly={readOnly || !consultationNode}
            onNextStep={step => prepareFollowup(step.kind, step.goal)} />
          {view.consultation.receipt && !consultationNode ? <p role="status" data-consultation-context-missing="">咨询结果节点已删除或尚未保存，后续步骤暂不可用。请明确选择新的上下文后准备问题。</p> : null}
        </> : null}
        {verificationInterrupted ? <section aria-label="中断的核验" data-verification-interrupted="">
          <CanvasResearchSurface owner={JSON.stringify([projectId, node.id, execution.attemptId])} value={{ kind: 'verificationStop' }} />
          <button ref={verificationRetryButton} type="button" className="wb-toolbar-btn" data-verification-recovery=""
            disabled={readOnly || visibleVerificationRead?.phase === 'loading'} aria-busy={visibleVerificationRead?.phase === 'loading'}
            onClick={() => { void prepareVerificationRetry(); }}>{visibleVerificationRead?.phase === 'loading' ? '正在只读核对来源…' : criterionIssue ? '回到原调查选定判据' : '按原判据重新准备'}</button>
          {visibleVerificationRead ? <p role={visibleVerificationRead.phase === 'error' ? 'alert' : 'status'} aria-live="polite"
            data-verification-recovery-read-state={visibleVerificationRead.phase}>{visibleVerificationRead.message}</p> : null}
        </section> : investigationStoppedBeforeRead ? <section aria-label="读取数据前停止的调查" data-investigation-stopped-before-read="">
          <CanvasResearchSurface owner={JSON.stringify([projectId, node.id, execution.attemptId, 'stopped-before-read'])}
            value={{ kind: 'investigationStop' }} />
        </section> : !consultation && execution.endSeq !== undefined && (investigation?.state === 'unsupported' || execution.taskStatus?.status === 'no_result') ? <section aria-label="继续处理这个问题">
          <h3>可以怎样继续</h3>
          <p>当前本地证据工具没有回答这个问题。可以先整理问题和所需资料，或提供公开来源开展下一项研究。</p>
          <button type="button" className="wb-toolbar-btn" data-research-switch-consultation="" disabled={readOnly} onClick={() => prepareFollowup('consultation')}>改为研究咨询</button>
          <button type="button" className="wb-toolbar-btn" data-research-switch-source="" disabled={readOnly} onClick={() => prepareFollowup('public_source')}>补充公开来源</button>
        </section> : null}
        {previewOwner && preview ? <ResearchPreview owner={previewOwner} data={preview.data}
          figures={preview.figures} sources={previewLinks} locators={locatorControls}
          locatorFallback={locatorIssues.length ? { issues: [...new Set(locatorIssues)], openNativeSession: openPreviewSession } : undefined} /> : null}
        {investigation ? <ResearchInvestigationPanel projection={investigation}
          verificationAction={!readOnly && view && <ResearchVerificationBranch key={execution.attemptId}
            view={view} context={{ projectId, selectedId, nodes }} onPrepareRevision={target => { void revise(target); }} />}
          onOpenArtifact={artifact => openRecord(investigationRecordTarget(recordOwner, artifact))} /> : null}
        {investigation?.explanations ? <ResearchExplanationsPanel projection={investigation.explanations} /> : null}
        {opportunity && view?.opportunity ? <section aria-label="来源研究进度" data-research-opportunity-state={view.opportunity.state}>
          <h3>来源研究进度</h3>
          <p>{OPPORTUNITY_PREVIEW_STATES[view.opportunity.state]}</p>
          {view.opportunity.issues.map((issue, index) => <p key={index}>{issue}</p>)}
          {view.opportunity.sourceFailures.map(failure => <p key={failure.callId} data-research-source-failure={failure.failure.code}>来源读取失败：{failure.failure.message}</p>)}
          {view.opportunity.profileFailures.map(failure => <p key={failure.callId}>概况读取失败：{failure.failure.message}；本地兼容性未知。</p>)}
          {view.opportunity.end?.gaps.map((gap, index) => <p key={index}>{gap}</p>)}
          {opportunityIds.map(id => <button key={id} type="button" className="wb-toolbar-btn" data-research-opportunity-open={id}
            disabled={!resolveResearchRecord(opportunityTargets.get(id), execution, view, { projectId, selectedId, nodes }).ok}
            onClick={() => openRecord(opportunityTargets.get(id))}>查看研究机会卡</button>)}
          <p>提案仍待验证；没有运行新实验，也未批准采用。</p>
        </section> : null}
        {lookups.length ? <details data-research-lookups="" open={lookups.some(lookup => lookup.state !== 'one_candidate')}><summary>Agent 的实体检索 · {lookups.length} 次</summary>
          {lookups.map((lookup, i) => <section key={i} data-research-lookup-state={lookup.state}>
            <h3>{lookup.query}</h3><p>{LOOKUP_LABELS[lookup.state]}</p>
            <p>来源 dataset {lookup.datasetVersion ?? 'not_recorded'}</p>
            {lookup.datasetVersion && draft.composition.datasetVersion && lookup.datasetVersion !== draft.composition.datasetVersion
              ? <p role="alert">检索版本与草稿记录不同，请核对原始输入与产物。</p> : null}
            {lookup.items.map(item => <p key={`${item.type}:${item.id}`}><span>{item.label ?? item.id}</span> <code>{item.type}:{item.id}</code></p>)}
          </section>)}
        </details> : null}
        {view?.host?.interaction && !question && !pending ? <p role="status">此宿主交互（{view.host.interaction.kind}）暂不支持在画布回答；可在原生会话核对。</p> : null}
        {execution.questionReply ? <p role="status" data-research-question-reply={execution.questionReply.state}>
          {execution.questionReply.state === 'recorded' ? '最近一次提交的澄清回复已被原生执行记录确认。' : execution.questionReply.state === 'submitted' ? '最近一次提交的回复已交给原生提问通道，等待执行记录。' : execution.questionReply.state === 'submitting'
            ? '正在提交回复。' : `回复送达未知；不会自动重发。${execution.questionReply.error ?? ''}`}
        </p> : null}
        {execution.questionReply?.state === 'recorded' ? <details data-research-confirmed-replies=""><summary>原生已记录的澄清回复</summary>
          {execution.questionReply.answers.map(answer => <p key={answer.id}>{[...answer.selected, answer.custom].filter(Boolean).join('；') || '明确跳过此项'}</p>)}
        </details> : null}
        {pending ? <section data-canvas-approval={pending.key} aria-label="宿主审批">
          <h3>{pending.toolName}</h3>
          <p>{pending.reason ?? '宿主未提供说明'}</p>
          <p>范围：此会话中的本次工具调用 · {pending.callId ?? '调用标识未提供'}</p>
          <pre>{pending.arguments ?? '参数尚未读到；当前只读'}</pre>
          {pending.answerable || pending.decision ? <div className="wb-confirm-actions">
            <button type="button" className="wb-toolbar-btn" disabled={!pending.answerable} onClick={() => void decide('rejected')}>拒绝本次</button>
            <button type="button" className="wb-toolbar-btn wb-toolbar-btn--primary" disabled={!pending.answerable} onClick={() => void decide('allowed-once')}>仅允许本次</button>
          </div> : <p>当前交互不可在此回答；可显式打开宿主核对。</p>}
        </section> : null}
        {pending?.decision ? <p role={pending.state === 'failed' ? 'alert' : 'status'} data-canvas-approval-status="">
          {pending.state === 'failed' ? `提交失败，保留决定 ${pending.decision}：${pending.error}` : `决定 ${pending.decision} 已提交，等待匹配的宿主确认记录。`}
        </p> : null}
        {view?.observation?.approvals.filter(item => item.outcome !== null).map(item => <p key={item.id} data-canvas-approval-outcome={item.outcome!}>宿主已记录：{item.toolName} · {item.outcome}</p>)}
        {!pending && !view?.approval && !draft.researchGoal ? <p className="wb-research-note">未观察到待审批操作；这不代表人工已授权。</p> : null}
        {view?.observation?.turn?.response ? draft.researchGoal
          ? <details data-canvas-raw-response="" open={execution.taskStatus?.status === 'no_result' || view.observation.status === 'ended'}><summary>Agent 说明 · 解释与限制</summary><p>以下是 Agent 的过程说明，科学产物由独立校验记录提供。</p><pre>{view.observation.turn.response}</pre></details>
          : <section data-canvas-raw-response=""><h3>原始回复 · 不代表证据校验通过</h3><pre>{view.observation.turn.response}</pre></section> : null}
        {node.data.answeredByNodeId ? nodes.some(item => item.id === node.data.answeredByNodeId)
          ? <button type="button" className="wb-toolbar-btn" data-canvas-linked-answer="" onClick={() => useWorkbench.getState().focusNode(node.data.answeredByNodeId!)}>查看对应回答</button>
          : <p role="status">回答节点已删除；不会自动重新创建。仍可读取原执行轨迹。</p> : null}
        <div className="wb-confirm-actions">
          <button type="button" className="wb-toolbar-btn" onClick={() => { void refreshCanvasExecution(projectId, node.id).catch(caught => setError(String(caught))); }}>重新读取执行记录</button>
          {execution.sessionId ? <button type="button" className="wb-toolbar-btn" data-canvas-host-escape="" onClick={() => openDshSession(execution.sessionId!)}>在宿主打开会话</button> : null}
        </div>
        <details data-canvas-trace=""><summary>只读执行轨迹</summary><pre>{view?.observation?.turn ? JSON.stringify(view.observation.turn, null, 2) : '尚无可归属的回合记录'}</pre></details>
        {!opportunity && !consultation && execution.task && execution.sessionId && execution.requestId && execution.turn && execution.endSeq !== undefined
          && draft.composition.datasetVersion ? <MethodCandidatePanel readOnly={readOnly} binding={{
            taskId: execution.task.taskId, sessionId: execution.sessionId, requestId: execution.requestId,
            turn: execution.turn, datasetVersion: draft.composition.datasetVersion,
          }} /> : null}
        {!readOnly ? <button type="button" className="wb-toolbar-btn" data-canvas-panel-new-branch="" onClick={() => {
          const targetId = node.data.answeredByNodeId && nodes.some(item => item.id === node.data.answeredByNodeId && !item.data.archived)
            ? node.data.answeredByNodeId
            : node.id;
          try {
            openBranchDraft(targetId);
          } catch (caught) {
            setError(caught instanceof Error ? caught.message : String(caught));
          }
        }}>从此请求准备新分支</button> : null}
      </Fragment>}
      {error ? <p role="alert">{error}</p> : null}
    </aside>
  </>;
}
