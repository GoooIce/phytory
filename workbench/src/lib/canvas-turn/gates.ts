import { persistActiveCanvas, useWorkbench } from '../../store.ts';
import {
  fetchAndApplyDraftDatasetVersion,
  saveBranchQuestionText,
  saveCanvasQuestionDraft,
  setDraftContextPassMode,
} from '../canvas-draft-store.ts';
import {
  canvasDraftVersionIssue,
  inspectCanvasDraft,
  supportsBranchFollowUp,
  type CanvasQuestionDraft,
} from '../canvas-drafts.ts';
import { slashSkillInvocationError } from '../canvas-slash-skills.ts';
import { inheritedCanvasWorkspace } from '../canvas-workspace-selection.ts';
import { getDomainPresets } from '../domain-extensions.ts';
import { inspectorSelection } from '../evidence/inspector.ts';
import { datasetVersion } from '../host-bridge.ts';
import { quickTaskRequiresRedactionGate } from '../host-turn-runtime.ts';
import {
  collectWiredReferenceNodeIds,
  inspectReferenceSourcesForSubmission,
} from '../materials/reference-submission-gate.ts';
import { isCompletedThoughtNode, isContextEdge, type WorkbenchNode } from '../model.ts';
import {
  createHandoffPacketApi,
  detectDirectHandoffOrWaitWhatCommand,
  requestWaitWhat,
} from '../phytory-handoff-client.ts';
import { detectWorkspaceInitGateTrigger } from '../phytory-projection.ts';
import { deliveryMessage, handOffQuestion, type RequestTarget } from '../request-handoff.ts';
import {
  convertExampleToLive,
  researchCanvasExample,
  sendResearchCanvasExample,
} from '../research-canvas-examples.ts';
import { researchQuestionIdentityIssues } from '../research-identity.ts';
import { createDefaultTurnLifecyclePorts, snapshotWorkbenchContext } from './adapters.ts';
import { executeDshTurnInternal, stopDshTurnForDeletion } from './dsh-track.ts';
import { collectCanvasWiredRedactionSources, reconcileAndGateReferenceSources } from './prepare.ts';
import { classifySourceStatus, requestBranchSend } from './queue.ts';
import { dispatchCanvasRequest, stopCanvasTaskForDeletion } from './structured-track.ts';
import {
  DEFAULT_DSH_PRESET,
  isTurnContextWritable,
  isTurnTargetWritable,
  type CommitComposerDraftOptions,
  type CommitComposerDraftResult,
  type DraftSubmitExecutionResult,
  type ExecuteDraftSubmitWithGatesInput,
  type InlineRetryResult,
  type ReconciledReferencesSnapshot,
  type StopCanvasTurnForDeletionInput,
  type SubmitInlineCanvasDraftOptions,
  type SubmitInlineCanvasDraftResult,
  type TurnGraphContextSnapshot,
  type TurnLifecyclePorts,
} from './types.ts';

// ---------------------------------------------------------------------------
// Pre-submit gates & direct `/wait-what` / `/handoff` commands
// (absorbed from ResearchCanvasDraftInput.tsx)
// ---------------------------------------------------------------------------

/**
 * Pre-submit workspace gate for canvas drafts.
 * Returns `true` when submission is blocked and the workspace binding/init dialog was opened.
 */
export function gateDraftSubmissionForWorkspace(input: {
  text: string;
  nodeId: string;
  effectiveWorkspaceId?: string;
}): boolean {
  const wbState = useWorkbench.getState();
  const effectiveWsId = input.effectiveWorkspaceId || wbState.phytoryWorkspaceId || undefined;
  const initGate = detectWorkspaceInitGateTrigger(
    input.text,
    effectiveWsId,
    wbState.phytorySnapshot?.initialized === true && wbState.phytorySnapshot.workspaceId === effectiveWsId,
  );
  if (initGate.required && initGate.reason) {
    wbState.openWorkspaceInitPrompt({
      command: initGate.command ?? 'thought-send',
      reason: initGate.reason,
      pendingText: input.text,
      sourceNodeId: input.nodeId,
    });
    return true;
  }
  return false;
}

export { collectCanvasWiredRedactionSources };

/**
 * Unified pre-submit gate and dispatch handler shared by both standard Send and blocked-carry
 * Output Citation fallback (`forceOutputCitation: true`), enforcing identical slash-skill,
 * Local Redaction Gate confirmation, workspace binding/init, reference source, `/wait-what`,
 * and `/handoff` gates (ADR-0011 × ADR-0012 × ADR-0022).
 */
export async function executeDraftSubmitWithGates(
  input: ExecuteDraftSubmitWithGatesInput,
): Promise<DraftSubmitExecutionResult> {
  const {
    nodeId,
    text,
    preset,
    model,
    reasoningEffort,
    quickTaskId,
    workspaceSignals,
    redactionGate,
    forceOutputCitation,
    fetchVersion,
    host,
    ports,
  } = input;
  const invocationError = slashSkillInvocationError(text);
  if (invocationError) {
    return { status: 'blocked-slash', error: invocationError };
  }

  const wbState = useWorkbench.getState();
  const initialCtx = snapshotWorkbenchContext();
  if (!initialCtx.projectId || !isTurnTargetWritable(initialCtx, initialCtx.projectId, nodeId)) {
    throw new Error('当前画布或节点不可编辑，无法执行发送');
  }
  const projectId = initialCtx.projectId;
  const node = wbState.nodes.find(item => item.id === nodeId)!;
  const draft = node.data.questionDraft;
  const effectivePreset = (preset ?? node.data.dshPreset ?? wbState.agentPreset ?? DEFAULT_DSH_PRESET).trim()
    || DEFAULT_DSH_PRESET;
  const effectiveRedactionRequired = Boolean(
    redactionGate?.required
    || quickTaskRequiresRedactionGate(effectivePreset, quickTaskId),
  );
  // Defense-in-depth fail-closed check: unconfirmed redaction-gated turns cannot dispatch programmatically.
  if (effectiveRedactionRequired && redactionGate?.confirmed !== true) {
    return {
      status: 'blocked-redaction',
      error: '本地前置脱敏门禁尚未完成人工预览确认，已阻断发送。',
    };
  }
  const confirmedRedactionGate = effectiveRedactionRequired
    ? {
      required: true,
      confirmed: true,
      ...(redactionGate?.blockedSourceNodeIds?.length
        ? { blockedSourceNodeIds: redactionGate.blockedSourceNodeIds }
        : {}),
      ...(redactionGate?.extraTerms?.length ? { extraTerms: redactionGate.extraTerms } : {}),
      ...(redactionGate?.workspacePath ? { workspacePath: redactionGate.workspacePath } : {}),
    }
    : undefined;
  const blockedSourceSet = new Set(confirmedRedactionGate?.blockedSourceNodeIds ?? []);

  const effectiveWsId = input.effectiveWorkspaceId
    ?? draft?.workspaceId
    ?? (draft ? inheritedCanvasWorkspace(projectId, draft.sourceNodeIds, wbState.nodes) : undefined)
    ?? (wbState.phytoryWorkspaceId || undefined);

  if (gateDraftSubmissionForWorkspace({
    text,
    nodeId,
    effectiveWorkspaceId: effectiveWsId,
  })) {
    return { status: 'blocked-workspace' };
  }

  const filteredDraftSourceIds = draft
    ? (blockedSourceSet.size > 0
      ? draft.sourceNodeIds.filter(id => !blockedSourceSet.has(id))
      : draft.sourceNodeIds)
    : [];
  const filteredEdges = blockedSourceSet.size > 0
    ? wbState.edges.filter(edge => !(edge.target === nodeId && blockedSourceSet.has(edge.source)))
    : wbState.edges;
  const referenceGate = (blockedSourceSet.size === 0 && input.referenceGate)
    ? input.referenceGate
    : (draft
      ? inspectReferenceSourcesForSubmission(wbState.nodes, filteredDraftSourceIds, {
        edges: filteredEdges,
        requestId: nodeId,
        workspaceId: effectiveWsId,
      })
      : { blocking: [], warnings: [], hasBlocking: false, hasWarnings: false });

  if (referenceGate.hasBlocking) {
    const localPreviewIssue = referenceGate.blocking.find(issue => issue.reason === 'local-preview');
    if (localPreviewIssue && !effectiveWsId) {
      wbState.openWorkspaceInitPrompt({
        mode: 'bind',
        command: 'reference-source-bind',
        reason: localPreviewIssue.message,
        pendingText: text,
        sourceNodeId: nodeId,
      });
    }
    return {
      status: 'blocked-reference',
      error: referenceGate.blocking.map(issue => issue.message).join(' '),
    };
  }

  const directCmd = detectDirectHandoffOrWaitWhatCommand(text);

  // Zero-side-effect `/wait-what`: explain in-place on parent/current node with zero disk writes & zero new nodes.
  if (directCmd?.command === 'wait-what') {
    const parentId = draft?.branchParentNodeId ?? draft?.sourceNodeIds[0] ?? null;
    const targetNode = (parentId ? wbState.nodes.find(n => n.id === parentId) : null)
      ?? wbState.nodes.find(n => n.id === nodeId);
    const contextText = targetNode
      ? `${targetNode.data.question ?? ''}\n${targetNode.data.response ?? ''}`.trim()
      : text;
    const result = await requestWaitWhat({
      workspaceId: effectiveWsId ?? null,
      query: directCmd.arg || targetNode?.data.question || contextText.slice(0, 120),
      contextText,
    });
    const latestWb = useWorkbench.getState();
    const latestCtx = snapshotWorkbenchContext();
    const latestTarget = parentId ? latestWb.nodes.find(n => n.id === parentId) : latestWb.nodes.find(n => n.id === nodeId);
    if (!isTurnTargetWritable(latestCtx, projectId, nodeId) || latestTarget?.data.archived) {
      throw new Error('当前画布或节点不可编辑，未写入结果');
    }
    if (parentId && latestTarget && latestTarget.id === parentId) {
      latestWb.updateNodeData(parentId, { waitWhatResult: result }, false);
      latestWb.deleteNodes([nodeId]);
    } else {
      latestWb.updateNodeData(nodeId, { waitWhatResult: result }, false);
    }
    latestWb.notify('success', '已在原会话生成白话解释（未新建节点，未写入 .phytory/）。');
    return { status: 'direct-wait-what' };
  }

  // `/handoff`: requires bound & initialized workspace (`.phytory/runtime/handoffs/`).
  if (directCmd?.command === 'handoff') {
    const parentId = draft?.branchParentNodeId ?? draft?.sourceNodeIds[0] ?? null;
    const targetNode = (parentId ? wbState.nodes.find(n => n.id === parentId) : null)
      ?? wbState.nodes.find(n => n.id === nodeId);
    const created = await createHandoffPacketApi({
      workspaceId: effectiveWsId ?? null,
      sourceNodeId: targetNode?.id ?? nodeId,
      sourceSessionId: targetNode?.data.dshSessionId ?? targetNode?.data.researchSessionId ?? null,
      title: directCmd.arg ? `交接：${directCmd.arg.slice(0, 48)}` : `交接：${(targetNode?.data.question || '当前会话').slice(0, 48)}`,
      summary: directCmd.arg || targetNode?.data.response?.slice(0, 600) || '跨会话便携交接包',
      currentState: [targetNode?.data.summary || '已完成当前阶段讨论'],
      nextSteps: ['在干净 Fresh 窗口依据上下文指针继续推进'],
      pointers: [
        ...(targetNode ? [{ label: '来源节点', ref: targetNode.id, kind: 'node' as const }] : []),
        ...(effectiveWsId ? [{ label: '工作区百科索引', ref: '.phytory/wiki/index.md', kind: 'wiki' as const }] : []),
      ],
      suggestedSkills: [{ skill: 'ask-phytory', reason: '进入干净窗口后按上下文路由下一步' }],
    });
    const latestWb = useWorkbench.getState();
    const latestCtx = snapshotWorkbenchContext();
    const latestTarget = parentId ? latestWb.nodes.find(n => n.id === parentId) : latestWb.nodes.find(n => n.id === nodeId);
    if (!isTurnTargetWritable(latestCtx, projectId, nodeId) || latestTarget?.data.archived) {
      throw new Error('当前画布或节点不可编辑，未写入交接包');
    }
    if (parentId && latestTarget && latestTarget.id === parentId) {
      latestWb.updateNodeData(parentId, { handoffPacket: created.packet, handoffMarkdown: created.markdown }, false);
      latestWb.deleteNodes([nodeId]);
    } else {
      latestWb.updateNodeData(nodeId, { handoffPacket: created.packet, handoffMarkdown: created.markdown }, false);
    }
    latestWb.notify('success', `已生成脱敏便携交接包（${created.relativePath ?? created.exportPath}）。`);
    return { status: 'direct-handoff' };
  }

  if (forceOutputCitation) {
    setDraftContextPassMode(nodeId, 'output-citation');
  }

  const submitResult = await submitInlineCanvasDraft(nodeId, {
    text,
    preset,
    model,
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(quickTaskId ? { quickTaskId } : {}),
    ...(workspaceSignals?.length ? { workspaceSignals } : {}),
    ...(confirmedRedactionGate ? { redactionGate: confirmedRedactionGate } : {}),
    ...(fetchVersion ? { fetchVersion } : {}),
    ...(host ? { host } : {}),
    ...(ports ? { ports } : {}),
  });
  return { status: 'dispatched', submitResult };
}

// ---------------------------------------------------------------------------
// Inline canvas draft submit & example helpers (absorbed from research-canvas-send.ts)
// ---------------------------------------------------------------------------

export function confirmedExampleVersion(
  draft: CanvasQuestionDraft,
  liveVersion: string | null,
  previous?: string,
): string | undefined {
  const version = draft.composition.datasetVersion;
  return version && (liveVersion === version || previous === version) ? version : undefined;
}

/**
 * True when an inline draft card carries structured research protocol metadata
 * (`researchRevision`, `investigation.v1` / evidence `researchGoal`,
 * or ledger `hypothesisScope`) that must dispatch through the structured canvas execution path
 * rather than plain `sendDshTurn`.
 */
export function shouldUseStructuredDraftDispatch(draft: CanvasQuestionDraft | undefined): boolean {
  if (!draft) return false;
  if (draft.researchRevision) return true;
  if (Object.hasOwn(draft.composition, 'hypothesisScope')) return true;
  if (draft.researchGoal) return true;
  return false;
}

/** One card action chooses between explicit example playback and real dsh. */
export function researchCanvasSubmitMode(
  nodeId: string,
  nodes: readonly WorkbenchNode[] = useWorkbench.getState().nodes,
): 'example' | 'prepare-native' | 'native' {
  const node = nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft) throw new Error('追问草稿已不存在');
  const example = researchCanvasExample(node);
  if (!example) return 'native';
  if (!example.native) return 'example';
  if (!draft.composition.datasetVersion
    || draft.exampleConfirmedDatasetVersion !== draft.composition.datasetVersion) return 'prepare-native';
  return 'native';
}

export function editResearchCanvasDraft(nodeId: string, text: string): void {
  const node = useWorkbench.getState().nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft) throw new Error('追问草稿已不存在');
  saveBranchQuestionText(nodeId, text);
}

/**
 * Single-step Enter / Send handler shared by `ResearchCanvasDraftInput` and offline Store tests.
 * Routes structured protocol inline drafts through structured dispatch / branch queueing,
 * refreshing stale upstream context in place, fetching live dataset version if missing,
 * and queueing if upstream sources are running.
 */
export async function submitInlineCanvasDraft(
  nodeId: string,
  options: SubmitInlineCanvasDraftOptions = {},
): Promise<SubmitInlineCanvasDraftResult> {
  const basePorts = options.ports ?? createDefaultTurnLifecyclePorts();
  const ports: TurnLifecyclePorts = options.host
    ? { ...basePorts, materials: options.host }
    : basePorts;
  const initialState = ports.graph.getActiveContext();
  const initialNode = initialState.nodes.find(item => item.id === nodeId);
  const initialDraft = initialNode?.data.questionDraft;
  if (!isTurnContextWritable(initialState) || !initialState.projectId || !initialNode || initialNode.data.archived || !initialDraft) {
    throw new Error('当前画布或草稿不可发送');
  }

  if (initialDraft.queueRevertReason) {
    ports.graph.applyDraftCommand(
      { type: 'clear-queue-revert-reason', nodeId },
      { recordHistory: false, selectDraft: false, focusDraftInput: false },
    );
  }

  const mode = researchCanvasSubmitMode(nodeId, initialState.nodes);
  if (mode === 'example') {
    sendResearchCanvasExample(nodeId);
    return { status: 'example' };
  }
  if (mode === 'prepare-native') {
    const fetched = await convertExampleToLive(nodeId, options.fetchVersion);
    if (!fetched.ok) {
      return { status: 'version-error', error: fetched.error };
    }
  }

  if (options.text !== undefined) {
    const currentDraft = ports.graph.getActiveContext().nodes.find(item => item.id === nodeId)?.data.questionDraft;
    if (currentDraft && (currentDraft.branchDraftText ?? currentDraft.question) !== options.text) {
      ports.graph.applyDraftCommand(
        { type: 'update-text', nodeId, text: options.text },
        { recordHistory: false, selectDraft: false, focusDraftInput: false },
      );
    }
  }

  const state = ports.graph.getActiveContext();
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!isTurnContextWritable(state, { targetProjectId: initialState.projectId }) || !node || node.data.archived || !draft) {
    throw new Error('追问草稿已不存在');
  }

  const effectiveText = (options.text ?? draft.branchDraftText ?? draft.question).trim();
  if (!effectiveText) throw new Error('请先填写追问');

  const anySourceWaiting = draft.sourceNodeIds.some(id => classifySourceStatus(id, state.nodes) === 'waiting');
  if (!anySourceWaiting) {
    const inspection = inspectCanvasDraft(draft, {
      projectId: state.projectId!,
      requestId: nodeId,
      nodes: state.nodes,
      edges: state.edges,
    });
    if (inspection.upstreamUpdated && inspection.blockingIssues.length === 0) {
      ports.graph.applyDraftCommand(
        { type: 'sync-context', nodeId },
        { recordHistory: false, selectDraft: false, focusDraftInput: false },
      );
    }
  }

  let latestDraft = ports.graph.getActiveContext().nodes.find(item => item.id === nodeId)?.data.questionDraft;
  if (!latestDraft) throw new Error('追问草稿已不存在');

  if (shouldUseStructuredDraftDispatch(latestDraft)) {
    const hypothesisScope = Object.hasOwn(latestDraft.composition, 'hypothesisScope');
    if (canvasDraftVersionIssue(latestDraft) && !hypothesisScope && !latestDraft.researchRevision?.verification) {
      const fetchVersionFn = options.fetchVersion
        ?? (ports.host.fetchDatasetVersion ? () => ports.host.fetchDatasetVersion!() : datasetVersion);
      const versionResult = await fetchAndApplyDraftDatasetVersion(nodeId, fetchVersionFn, { ports });
      if (!versionResult.ok) {
        throw new Error(versionResult.error);
      }
      latestDraft = versionResult.draft;
    }

    const canQueueOrBranch = supportsBranchFollowUp(latestDraft)
      && (latestDraft.sourceNodeIds.length > 0 || Boolean(latestDraft.branchParentNodeId));
    if (canQueueOrBranch) {
      const branchStatus = await requestBranchSend(nodeId, {
        dispatchMode: 'branch',
        ...(options.quickTaskId ? { quickTaskId: options.quickTaskId } : {}),
        ...(options.workspaceSignals?.length ? { workspaceSignals: options.workspaceSignals } : {}),
        ...(options.redactionGate ? { redactionGate: options.redactionGate } : {}),
        ports,
      });
      return { status: branchStatus };
    }

    await ports.graph.persistActiveCanvas();
    const freshDraft = ports.graph.getActiveContext().nodes.find(item => item.id === nodeId)?.data.questionDraft ?? latestDraft;
    await dispatchCanvasRequest(nodeId, freshDraft.contextText, freshDraft, undefined, {
      ports,
      ...(options.quickTaskId ? { quickTaskId: options.quickTaskId } : {}),
      ...(options.redactionGate ? { redactionGate: options.redactionGate } : {}),
    });
    return { status: 'sent' };
  }

  if (anySourceWaiting) {
    const status = await requestBranchSend(nodeId, {
      dispatchMode: 'dsh',
      preset: options.preset,
      model: options.model,
      reasoningEffort: options.reasoningEffort,
      ...(options.quickTaskId ? { quickTaskId: options.quickTaskId } : {}),
      ...(options.workspaceSignals?.length ? { workspaceSignals: options.workspaceSignals } : {}),
      ...(options.redactionGate ? { redactionGate: options.redactionGate } : {}),
      ports,
    });
    return { status };
  }

  await executeDshTurnInternal(nodeId, options.text ?? effectiveText, {
    preset: options.preset,
    model: options.model,
    reasoningEffort: options.reasoningEffort,
    ...(options.quickTaskId ? { quickTaskId: options.quickTaskId } : {}),
    ...(options.workspaceSignals?.length ? { workspaceSignals: options.workspaceSignals } : {}),
    ...(options.redactionGate ? { redactionGate: options.redactionGate } : {}),
    ports,
  });
  return { status: 'sent' };
}

// ---------------------------------------------------------------------------
// Composer commit (absorbed from canvas-composer-actions.ts)
// ---------------------------------------------------------------------------

/** Save a structured composer draft and optionally dispatch execution in a single step. */
export async function commitComposerDraft(options: CommitComposerDraftOptions): Promise<CommitComposerDraftResult> {
  const { candidate, mode, position, hypothesisScope, expectedText, fetchVersion = datasetVersion, onSaved, ports } = options;
  saveCanvasQuestionDraft(candidate, { position });
  await (ports ? ports.graph.persistActiveCanvas() : persistActiveCanvas());
  const current = useWorkbench.getState();
  if (current.projectId !== candidate.projectId) {
    throw new Error('画布已切换；请返回原画布核对保存的草稿。');
  }
  const savedNode = current.nodes.find(node => node.id === candidate.requestId);
  let saved = savedNode?.data.questionDraft;
  if (hypothesisScope) {
    if (current.source !== 'project' || current.readOnly || current.presentation || current.switchingProject || current.projectRecovery || current.dirty || !saved) {
      throw new Error('账本研究草稿尚未确认保存；未发送输入仍保留，请重试。');
    }
    const inspection = inspectCanvasDraft(saved, { ...current, projectId: candidate.projectId });
    if (inspection.reconciliation.length
      || (expectedText !== undefined && inspection.compilation.text !== expectedText)
      || JSON.stringify(saved.composition) !== JSON.stringify(candidate.composition)
      || JSON.stringify(saved.researchGoal) !== JSON.stringify(candidate.researchGoal)) {
      throw new Error('已保存草稿与本次预览不一致；未发送输入仍保留，请重新核对。');
    }
  }
  saved = saved ?? candidate;
  onSaved?.(saved);
  if (mode === 'save-only') {
    return { draft: saved, dispatched: false };
  }

  // If an evidence/precise draft is missing a dataset version, attempt an in-place
  // live version fetch so 「保存并执行」 remains single-step whenever host API is up.
  if (canvasDraftVersionIssue(saved) && !hypothesisScope && !saved.researchRevision?.verification) {
    const versionResult = await fetchAndApplyDraftDatasetVersion(candidate.requestId, fetchVersion, ports ? { ports } : undefined);
    if (!versionResult.ok) {
      throw new Error(versionResult.error);
    }
    saved = versionResult.draft;
    await (ports ? ports.graph.persistActiveCanvas() : persistActiveCanvas());
  }

  const branchSend = supportsBranchFollowUp(saved)
    && (saved.sourceNodeIds.length > 0 || Boolean(saved.branchParentNodeId));
  if (branchSend) {
    const branchStatus = await requestBranchSend(candidate.requestId, ports ? { ports } : undefined);
    return { draft: saved, dispatched: true, branchStatus };
  }
  await dispatchCanvasRequest(candidate.requestId, saved.contextText, saved, undefined, ports ? { ports } : undefined);
  return { draft: saved, dispatched: true };
}

// ---------------------------------------------------------------------------
// Inline retry & comparative evidence replay (absorbed from canvas-inline-retry.ts)
// ---------------------------------------------------------------------------

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** Resolve the original dsh session associated with an existing or legacy node. */
export function resolveNodeOriginalSessionId(node: WorkbenchNode | undefined): string | null {
  if (!node) return null;
  return (
    nonEmpty(node.data.dshSessionId)
    ?? nonEmpty(node.data.canvasExecution?.sessionId)
    ?? nonEmpty(node.data.record?.provenance?.sessionId)
    ?? nonEmpty(node.data.researchSessionId)
    ?? nonEmpty(node.data.importSessionId)
  );
}

/** Pick the dsh preset to use when converging a legacy retry or evidence replay into `sendDshTurn`. */
export function resolveInlinePresetForNode(node: WorkbenchNode | undefined): string {
  const explicit = nonEmpty(node?.data.dshPreset);
  if (explicit) return explicit;
  if (node?.data.record || node?.data.questionDraft?.researchGoal) {
    const scientific = getDomainPresets().find(entry => entry.scientific)?.id;
    if (scientific) return scientific;
  }
  return DEFAULT_DSH_PRESET;
}

function canUseInlineDshTurn(ctx: TurnGraphContextSnapshot, ports: TurnLifecyclePorts): boolean {
  return Boolean(
    isTurnContextWritable(ctx)
    && (ports.host.isAvailable ? ports.host.isAvailable() : true),
  );
}

function legacyDirectTarget(preferredSessionId: string | null): RequestTarget {
  if (preferredSessionId) {
    return { kind: 'session', session: { id: preferredSessionId, title: null } };
  }
  const current = typeof window !== 'undefined' ? window.__dshThoughtDagHost?.currentSession?.() ?? null : null;
  if (current && nonEmpty(current.id)) {
    return { kind: 'session', session: { id: current.id.trim(), title: current.title } };
  }
  return { kind: 'manual' };
}

function resolveSourceIdsForNode(ctx: TurnGraphContextSnapshot, node: WorkbenchNode): string[] {
  return node.data.questionDraft?.sourceNodeIds
    ?? ctx.edges
      .filter(edge => edge.target === node.id && isContextEdge(edge))
      .map(edge => edge.source);
}

async function dispatchInlineOrLegacy(options: {
  targetNodeId: string;
  sourceNode: WorkbenchNode;
  sourceNodeIds?: string[];
  reconciledReferences?: ReconciledReferencesSnapshot;
  question: string;
  originalSessionId: string | null;
  formatInlineMessage: (sessionId: string | null) => string;
  ports?: TurnLifecyclePorts;
}): Promise<InlineRetryResult> {
  const { targetNodeId, sourceNode, question, originalSessionId, formatInlineMessage } = options;
  const ports = options.ports ?? createDefaultTurnLifecyclePorts();
  const initialCtx = ports.graph.getActiveContext();
  if (canUseInlineDshTurn(initialCtx, ports)) {
    const preset = resolveInlinePresetForNode(sourceNode);
    await executeDshTurnInternal(
      targetNodeId,
      question,
      {
        preset,
        model: sourceNode.data.dshModel,
        ...(sourceNode.data.dshReasoningEffort ? { reasoningEffort: sourceNode.data.dshReasoningEffort } : {}),
        ...(originalSessionId ? { resumeSessionId: originalSessionId } : {}),
        ...(options.sourceNodeIds ? { sourceNodeIds: options.sourceNodeIds } : {}),
        ports,
      },
      options.reconciledReferences ? { reconciledReferences: options.reconciledReferences } : undefined,
    );
    const latestCtx = ports.graph.getActiveContext();
    const updated = latestCtx.nodes.find(item => item.id === targetNodeId);
    const sessionId = updated?.data.dshSessionId ?? originalSessionId;
    return {
      mode: 'inline-dsh',
      nodeId: targetNodeId,
      sessionId,
      message: formatInlineMessage(sessionId),
    };
  }

  if (!isTurnTargetWritable(initialCtx, initialCtx.projectId ?? '', targetNodeId)) {
    throw new Error('当前画布或节点不可编辑，无法发送请求');
  }
  const projectId = initialCtx.projectId!;
  if (!options.reconciledReferences) {
    const sourceNodeIds = options.sourceNodeIds ?? resolveSourceIdsForNode(initialCtx, sourceNode);
    const workspaceId = sourceNode.data.questionDraft?.workspaceId
      ?? inheritedCanvasWorkspace(projectId, sourceNodeIds, initialCtx.nodes)
      ?? (initialCtx.phytoryWorkspaceId || undefined);
    await reconcileAndGateReferenceSources(
      {
        projectId,
        nodeId: sourceNode.id,
        sourceNodeIds,
        nodes: initialCtx.nodes,
        edges: initialCtx.edges,
        workspaceId,
      },
      ports,
    );
  }
  const beforeHandOffCtx = ports.graph.getActiveContext();
  if (
    beforeHandOffCtx.projectId !== projectId
    || !isTurnTargetWritable(beforeHandOffCtx, projectId, targetNodeId)
  ) {
    throw new Error('当前画布或节点状态已变更，未发送请求');
  }

  const target = legacyDirectTarget(originalSessionId);
  const pendingSessionId = target.kind === 'session' ? target.session.id : null;
  ports.graph.patchNodeDataLive(projectId, targetNodeId, {
    researchDelivery: 'pending',
    ...(pendingSessionId === null ? {} : { researchSessionId: pendingSessionId }),
  });
  const result = await handOffQuestion(question, target);
  const afterHandOffCtx = ports.graph.getActiveContext();
  if (
    afterHandOffCtx.projectId !== projectId
    || !isTurnTargetWritable(afterHandOffCtx, projectId, targetNodeId)
  ) {
    throw new Error('当前画布或节点状态已变更，未写入送达回执');
  }
  ports.graph.patchNodeDataLive(projectId, targetNodeId, {
    researchDelivery: result.delivery,
    ...(result.sessionId === null ? {} : { researchSessionId: result.sessionId }),
  });
  return {
    mode: 'legacy-direct',
    nodeId: targetNodeId,
    sessionId: result.sessionId,
    delivery: result.delivery,
    message: deliveryMessage(result),
  };
}

/**
 * M2: Converge ThoughtNode legacy request retry to inline `sendDshTurn`.
 * Completed Thought Nodes stay immutable (ADR-0012).
 */
export async function retryThoughtNodeRequest(
  nodeId: string,
  options?: { ports?: TurnLifecyclePorts },
): Promise<InlineRetryResult> {
  const ports = options?.ports ?? createDefaultTurnLifecyclePorts();
  const ctx = ports.graph.getActiveContext();
  if (!isTurnContextWritable(ctx)) throw new Error('当前画布为只读模式，无法发送请求');
  const node = ctx.nodes.find(item => item.id === nodeId);
  if (!node || node.data.archived) throw new Error(node?.data.archived ? '已归档节点不可发送请求' : '目标节点已不存在');
  if (isCompletedThoughtNode(node)) {
    throw new Error('已完成思维节点不可原地重试，请使用「对照重跑」派生新节点');
  }
  if (node.data.researchDelivery === 'pending' || node.data.researchDelivery === 'unknown') {
    throw new Error('该请求仍在等待回执或送达状态未知，不能自动重试');
  }
  const question = node.data.question.trim();
  if (!question) throw new Error('问题内容为空，无法发送');
  const identityIssues = researchQuestionIdentityIssues(question);
  if (identityIssues.length > 0) throw new Error(identityIssues.join('\n'));

  return dispatchInlineOrLegacy({
    targetNodeId: nodeId,
    sourceNode: node,
    question,
    originalSessionId: resolveNodeOriginalSessionId(node),
    formatInlineMessage: sessionId => (sessionId
      ? `已通过内联会话（${sessionId}）直接重试发送。`
      : '已通过内联会话直接重试发送。'),
    ports,
  });
}

/**
 * M3: Converge Inspector evidence replay to inline `sendDshTurn`.
 * Always creates a new replay node (`replayOf: sourceNodeId`) so the original
 * evidence node stays immutable and read-only (ADR-0012), while reconciling
 * Reference Sources in a single pass internally (ADR-0011).
 */
export async function replayEvidenceNode(
  sourceNodeId: string,
  options?: { ports?: TurnLifecyclePorts },
): Promise<InlineRetryResult> {
  const ports = options?.ports ?? createDefaultTurnLifecyclePorts();
  const ctx = ports.graph.getActiveContext();
  if (!isTurnContextWritable(ctx)) throw new Error('当前画布为只读模式，无法发起重跑');
  const node = ctx.nodes.find(item => item.id === sourceNodeId);
  if (!node || node.data.archived || !node.data.record) {
    throw new Error(node?.data.archived ? '已归档节点不可发起重跑' : '未找到可重跑的证据节点');
  }
  const selection = inspectorSelection({
    id: node.id,
    data: {
      question: node.data.question,
      evidence: node.data.record,
      validation: node.data.validationRecord ?? node.data.record.validation,
    },
  });
  if (!selection || !selection.actions.canReplay) {
    throw new Error('fixture 或失败回合不能重跑');
  }
  const question = node.data.question.trim() !== '' ? node.data.question.trim() : selection.finding.trim();
  if (!question) throw new Error('原证据缺少可重跑的问题文本');
  const identityIssues = researchQuestionIdentityIssues(question);
  if (identityIssues.length > 0) throw new Error(identityIssues.join('\n'));

  const sourceIds = resolveSourceIdsForNode(ctx, node);
  const wiredSourceIds = [
    ...new Set([
      ...sourceIds,
      ...collectWiredReferenceNodeIds(ctx.nodes, sourceIds, ctx.edges, node.id),
    ]),
  ];
  const workspaceId = node.data.questionDraft?.workspaceId
    ?? inheritedCanvasWorkspace(ctx.projectId!, sourceIds, ctx.nodes)
    ?? (ctx.phytoryWorkspaceId || undefined);
  const reconciled = await reconcileAndGateReferenceSources(
    {
      projectId: ctx.projectId!,
      nodeId: node.id,
      sourceNodeIds: sourceIds,
      nodes: ctx.nodes,
      edges: ctx.edges,
      workspaceId,
    },
    ports,
  );
  const afterGateCtx = ports.graph.getActiveContext();
  const afterNode = afterGateCtx.nodes.find(item => item.id === sourceNodeId);
  if (
    afterGateCtx.projectId !== ctx.projectId
    || !isTurnTargetWritable(afterGateCtx, ctx.projectId!, sourceNodeId)
    || !afterNode?.data.record
  ) {
    throw new Error('当前画布或证据节点状态已变更，未发起重跑');
  }

  const originalSessionId = resolveNodeOriginalSessionId(afterNode);
  const newId = ports.graph.createRequestNode(question, { fromNodeId: afterNode.id, replayOf: afterNode.id });
  if (!newId) throw new Error('当前画布为只读模式，无法发起重跑');
  ports.graph.focusNode(afterNode.id);

  return dispatchInlineOrLegacy({
    targetNodeId: newId,
    sourceNode: afterNode,
    sourceNodeIds: wiredSourceIds,
    reconciledReferences: reconciled,
    question,
    originalSessionId,
    formatInlineMessage: sessionId => (sessionId
      ? `已新建重跑节点并通过内联会话（${sessionId}）直达发送；旧证据保持不变。`
      : '已新建重跑节点并通过内联会话直达发送；旧证据保持不变。'),
    ports,
  });
}

// ---------------------------------------------------------------------------
// Unified deletion stop control across dsh & structured tracks
// ---------------------------------------------------------------------------

export async function stopCanvasTurnForDeletion(
  input: StopCanvasTurnForDeletionInput,
): Promise<{ ok: boolean; error?: string }> {
  if (input.track === 'dsh') {
    return stopDshTurnForDeletion(input.nodeId, input.fallbackSessionId, input.projectId ?? undefined);
  }
  const exec = input.execution;
  if (input.projectId && exec?.task && exec.sessionId && exec.requestId) {
    await stopCanvasTaskForDeletion(input.projectId, input.nodeId);
    return { ok: true };
  }
  const sessionId = exec?.sessionId ?? input.fallbackSessionId;
  const cancelHost = typeof window !== 'undefined' ? window.__dshThoughtDagHost?.canvasExecution?.cancel : undefined;
  if (sessionId && typeof cancelHost === 'function') {
    const res = await cancelHost(sessionId);
    if (!res.ok) return { ok: false, error: res.error ?? '停止运行中任务失败' };
    return { ok: true };
  }
  return { ok: true };
}
