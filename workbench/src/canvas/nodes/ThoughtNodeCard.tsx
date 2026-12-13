import { writeClipboardText } from '../../lib/browser-compat.ts';
import { isImeComposing } from '../../lib/a11y.ts';
import { NodePorts } from '../NodePorts.tsx';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { nodeFinding, stripMarkdown, type WorkbenchNode, type WorkbenchNodeData } from '../../lib/model.ts';
import { resolveNodeActionCapabilities } from '../../lib/node-action-policy.ts';
import { openBranchDraft, openComparativeReplayDraft } from '../../lib/canvas-draft-store.ts';
import { openDshSession } from '../../lib/host-bridge.ts';
import { emitOpenDrawer } from '../../lib/host-environment-port.ts';
import { retryThoughtNodeRequest } from '../../lib/canvas-turn/index.ts';
import { useZoomTier } from '../../lib/use-zoom-tier.ts';
import { useWorkbench } from '../../store.ts';
import { EvidenceChip } from '../EvidenceChip.tsx';
import { EvidenceSpecimen } from '../../evidence/EvidenceSpecimen.tsx';
import { MentionText } from '../MentionText.tsx';
import { Icon } from '../icons.tsx';
import { KIND_LABEL, TYPE_BADGE, VALIDATION_LABEL, statusTitle } from '../node-meta.ts';
import { OverviewCardShell } from './OverviewCardShell.tsx';
import type { WorkbenchCardProps } from '../types.ts';
import { researchQuestionIdentityIssues, type ResearchSubmissionSnapshot } from '../../lib/structured-research/index.ts';
import { useCanvasDraftComposer } from '../canvas-draft-actions.tsx';
import { ResearchCanvasQuestions } from '../ResearchCanvasQuestions.tsx';
import { ResearchCanvasSourceReturns } from '../ResearchCanvasSourceReturns.tsx';
import { researchCanvasExample } from '../../lib/research-canvas-examples.ts';
import { getDomainCanvasExamples, useDomainExtensions } from '../../lib/domain-extensions.ts';
import { ResearchCanvasExamplePanel } from '../ResearchCanvasExamplePanel.tsx';
import { removeSessionCopyTurn } from '../../lib/session-copy-runtime.ts';
import { beginSessionCopyVisit } from '../../lib/session-copies.ts';
import { ResearchAnswerExcerpt } from '../ResearchAnswerExcerpt.tsx';
import { FrozenTableCitationsView, ResearchSubmissionSnapshotView } from '../ResearchSubmissionSnapshot.tsx';
import { ResearchFigureExcerpt } from '../ResearchFigureExcerpt.tsx';
import { summarizeMaterialContext } from '../../lib/materials/context-summary.ts';
import { overviewCardSummary, resolveThoughtOverviewStatus, sessionCardLayoutState } from '../../lib/canvas-card-layout.ts';
import { CardFullscreenModal } from '../CardFullscreenModal.tsx';
import { AnalysisChartList } from '../../figures/AnalysisChartSurface.tsx';
import { AnalysisChartSummaryBar } from '../../figures/AnalysisChartSummaryBar.tsx';
import { useCanvasTopology, useCarriedSessionAncestors, useIsActiveDrawerNode, useNodeLineageState, useNodePremiseDrift } from '../CanvasSemanticContexts.tsx';
import { OPEN_CARD_FULLSCREEN_EVENT, type OpenCardFullscreenDetail } from '../../lib/drawer-shell-sync.ts';
import { LiteratureAuditList, PeerReviewChecklistList } from '../../academic/AcademicCardSurface.tsx';
import { ArtifactPathChips } from '../../academic/ArtifactPathChips.tsx';
import { DraftPerspectiveForkBar } from '../../academic/DraftPerspectiveForkBar.tsx';
import { RevisionInvarianceBanner } from '../../academic/RevisionInvarianceBanner.tsx';
import { filterStandaloneAcademicArtifacts } from '../../lib/academic/contracts.ts';
import {
  answerLiveSessionQuestion,
  cancelDshTurn,
  cancelLiveSessionQuestion,
  getLiveSessionQaState,
  getNodeChannelOverride,
  reopenFailedDshDraft,
  sendDshTurn,
  subscribeLiveSessionQaState,
  syncDshTurnFromSession,
} from '../../lib/canvas-turn/index.ts';
import {
  hasPhytoryUiFence,
  SafeMarkdownView,
  type MarkdownCitationContext,
} from '../materials/SafeMarkdownView.tsx';
import { CompactCitationResponse, navigateInlineCitation } from '../InlineCitationText.tsx';
import { PhytoryRouterCard } from '../PhytoryRouterCard.tsx';
import { InlineSessionQaCard } from '../InlineSessionQaCard.tsx';
import { DomainModelReceiptStrip } from '../DomainModelReceiptStrip.tsx';
import { DynamicSkillMountStrip } from '../../components/DynamicSkillMountStrip.tsx';
import { SmartZoneBadge } from '../SmartZoneBadge.tsx';
import { smartZoneHeaderLabel } from '../../lib/smart-zone.ts';
import { resolveThoughtNodeSemanticTitle } from '../../lib/title-actions.ts';
import { PhaseBoundaryBar } from '../PhaseBoundaryBar.tsx';
import { PaperDraftGateBanner } from '../PaperDraftGateBanner.tsx';
import { WaitWhatInlineBox } from '../WaitWhatInlineBox.tsx';
import { HandoffPanel } from '../HandoffPanel.tsx';
import {
  collectAdoptedDomainProposals,
  markDomainReceiptUndone,
  mergeDomainReceipts,
} from '../../lib/domain-model-session.ts';
import {
  DomainDocConflictError,
  applyDomainDocProposalApi,
  undoDomainDocReceiptApi,
} from '../../lib/phytory-planning-client.ts';
import {
  isCardInteractiveViewAllowedForNode,
  normalizeCardInteractiveViewRecord,
  sliceMarkdownForCardView,
  validateCardViewDecision,
  type CardInteractiveViewLocalState,
  type CardViewDriver,
  type CardViewMode,
} from '../../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';
import { CardInteractiveSurface } from '../CardInteractiveSurface.tsx';
import {
  classifyTurnError,
  getCanvasCopy,
  localizeStepKind,
  localizeTypeBadgeLabel,
} from '../../lib/canvas-i18n.ts';
import type { ResearchQuestionAnswer } from '../../lib/canvas-turn/index.ts';

function cardViewDriverLabel(driver: CardViewDriver, copy: ReturnType<typeof getCanvasCopy>['thought']): string {
  if (driver === 'decisions' || driver === 'systemone') return copy.driverNative;
  if (driver === 'llm') return copy.driverLight;
  return copy.driverDeterministic;
}

function ValidationBadge({ state }: { state: WorkbenchNodeData['validation'] }) {
  if (state === undefined) return null;
  return (
    <span className={`wb-pill wb-pill--${state}`} data-validation-badge={state}>
      {VALIDATION_LABEL[state]}
    </span>
  );
}

export function ThoughtNodeCard({ id, data, selected }: WorkbenchCardProps) {
  useDomainExtensions();
  const tier = useZoomTier();
  const toggleCollapse = useWorkbench((state) => state.toggleCollapse);
  const deleteNodes = useWorkbench((state) => state.deleteNodes);
  const storeReadOnly = useWorkbench((state) => state.readOnly);
  const recordPresentation = useWorkbench((state) => state.recordPresentation);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const projectRecovery = useWorkbench((state) => state.projectRecovery);
  const tutorialActive = useWorkbench((state) => state.tutorialActive);
  const projectId = useWorkbench((state) => (state.source === 'project' ? state.projectId : null));
  const focusNode = useWorkbench((state) => state.focusNode);
  const probeSessionTurns = useWorkbench((state) => state.probeSessionTurns);
  const importSessionById = useWorkbench((state) => state.importSessionById);
  const linkRequestAnswer = useWorkbench((state) => state.linkRequestAnswer);
  const nodes = useWorkbench(state => state.nodes);
  const topology = useCanvasTopology();
  const submissionSnapshot = useWorkbench(state => data.researchSendSnapshot ?? (data.canvasAnswer
    ? state.nodes.find(node => node.id === data.canvasAnswer?.requestNodeId)?.data.researchSendSnapshot : undefined)) as ResearchSubmissionSnapshot | undefined;
  const usedSourceIds = useMemo(
    () => topology.getIncomingContextEdges(id)
      .filter(edge => edge.data.isUsedReference === true || Boolean(edge.data.usedRefKind) || edge.data.isCrossLink === true)
      .map(edge => edge.source),
    [topology, id],
  );
  const locale = useWorkbench((state) => state.locale);
  const copy = getCanvasCopy(locale).thought;
  const usedSummary = summarizeMaterialContext({
    scope: 'used',
    sourceIds: usedSourceIds,
    nodes,
    snapshot: submissionSnapshot?.version === 1 ? submissionSnapshot.materials : undefined,
    locale,
  });
  const sessionId = data.researchSessionId;
  const probe = useWorkbench((state) => (sessionId === undefined ? null : state.sessionProbe[sessionId] ?? null));
  const [importing, setImporting] = useState(false);
  const notify = useWorkbench((state) => state.notify);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const effectiveWorkspaceId = phytoryWorkspaceId ?? data.questionDraft?.workspaceId ?? null;
  const syntheticNode = useMemo<WorkbenchNode>(() => ({
    id,
    position: { x: 0, y: 0 },
    data,
  }), [id, data]);
  const capabilities = useMemo(
    () => resolveNodeActionCapabilities(syntheticNode, {
      readOnly: storeReadOnly,
      recordPresentation,
      switchingProject,
      projectRecovery,
      tutorialActive,
      projectId,
      workspaceId: effectiveWorkspaceId,
    }),
    [syntheticNode, storeReadOnly, recordPresentation, switchingProject, projectRecovery, tutorialActive, projectId, effectiveWorkspaceId],
  );
  const canMutate = capabilities.canMutateNode;
  const domainReceipts = data.domainDocReceipts ?? [];
  const domainConflict = data.domainDocConflict ?? null;
  const pendingQaAnswersRef = useRef<{ key: string; callId: string; answers: ResearchQuestionAnswer[] } | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenRoot, setFullscreenRoot] = useState<ShadowRoot | Document | null>(null);
  const cardRootRef = useRef<HTMLDivElement | null>(null);
  const fullscreenTriggerRef = useRef<HTMLButtonElement | null>(null);
  const fullscreenReturnFocusRef = useRef<HTMLElement | null>(null);
  const [copiedFullscreen, setCopiedFullscreen] = useState(false);
  const copiedFullscreenTimerRef = useRef<number | null>(null);
  const isInspecting = useIsActiveDrawerNode(id);
  const retryLock = useRef(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const titleComposingRef = useRef(false);
  const titleCommitGuardRef = useRef(false);
  const titleInitialDraftRef = useRef('');
  const compose = useCanvasDraftComposer();
  const liveQaState = useSyncExternalStore(
    subscribeLiveSessionQaState,
    () => getLiveSessionQaState(id),
    () => null,
  );
  const effectiveQaRounds = liveQaState?.rounds && liveQaState.rounds.length > 0
    ? liveQaState.rounds
    : (data.sessionQaRounds ?? []);
  const showPhaseBoundary = Boolean(
    data.phaseBoundaryReady === true
    && data.phaseBoundaryDismissed !== true
    && data.dshTurnState !== 'running'
    && data.dshTurnState !== 'waiting',
  );

  // A delivered request reads its session once so "waiting for dsh" and "the
  // session has turns the canvas has not imported" stop looking the same.
  useEffect(() => {
    if (!canMutate) return;
    if (data.researchPending !== true || data.researchDelivery !== 'sent') return;
    if (sessionId === undefined) return;
    void probeSessionTurns(sessionId);
  }, [canMutate, data.researchDelivery, data.researchPending, probeSessionTurns, sessionId]);

  useEffect(() => {
    if (!capabilities.canSyncDshTurn || data.dshTurnState !== 'running' || !data.dshSessionId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (cancelled) return;
      try {
        const status = await syncDshTurnFromSession(id);
        if (cancelled || status !== 'running') return;
      } catch {
        /* retry transiently */
      }
      if (!cancelled) timer = setTimeout(() => void tick(), 2500);
    };
    timer = setTimeout(() => void tick(), 2000);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [capabilities.canSyncDshTurn, data.dshTurnState, data.dshSessionId, id]);

  const finding = nodeFinding(data);
  const standaloneArtifacts = filterStandaloneAcademicArtifacts(data);
  const agentPreset = useWorkbench((state) => state.agentPreset);
  const agentModel = useWorkbench((state) => state.agentModel);
  const agentReasoningEffort = useWorkbench((state) => state.agentReasoningEffort);
  const { isOverridden, label: overrideLabel } = getNodeChannelOverride(
    data,
    agentPreset,
    agentModel,
    agentReasoningEffort,
    locale,
  );
  const question = data.question;
  const requestAnchorNode = useMemo(
    () => (data.canvasAnswer?.requestNodeId
      ? nodes.find(node => node.id === data.canvasAnswer?.requestNodeId)
      : undefined),
    [data.canvasAnswer?.requestNodeId, nodes],
  );
  const effectiveProvenance = data.turnProvenance ?? requestAnchorNode?.data.turnProvenance;
  const effectiveToolReadReceipt = data.toolReadReceipt ?? requestAnchorNode?.data.toolReadReceipt;
  const effectiveDynamicSkillMount = data.dynamicSkillMount ?? requestAnchorNode?.data.dynamicSkillMount;
  const mcpReadReceipts = useMemo(
    () => (effectiveToolReadReceipt?.entries ?? []).filter((entry) => entry.kind === 'mcp-read'),
    [effectiveToolReadReceipt],
  );
  const carriedAncestors = useCarriedSessionAncestors(id);
  const answerCitationContext = useMemo<MarkdownCitationContext>(() => ({
    provenance: effectiveProvenance,
    toolReadReceipt: effectiveToolReadReceipt,
    carriedAncestorReceipts: carriedAncestors.receipts,
    carriedAncestorProvenances: carriedAncestors.provenances,
    nodes,
    isStreaming: data.dshTurnState === 'running' || data.dshTurnState === 'waiting',
    onSelectCitation: (citation) => {
      navigateInlineCitation(citation, { notify, provenance: effectiveProvenance });
    },
  }), [effectiveProvenance, effectiveToolReadReceipt, carriedAncestors, data.dshTurnState, nodes, notify]);
  const identityIssues = researchQuestionIdentityIssues(question);
  const repairable = !data.researchDelivery || data.researchDelivery === 'failed' || data.researchDelivery === 'manual';
  const response = stripMarkdown(data.response, locale);
  const allowCardInteractiveView = useMemo(() => isCardInteractiveViewAllowedForNode(data), [data]);
  const isStreamingResponse = data.dshTurnState === 'running';
  const slicedCardMarkdown = useMemo(
    () => (allowCardInteractiveView && !isStreamingResponse && data.response !== ''
      ? sliceMarkdownForCardView(data.response)
      : null),
    [allowCardInteractiveView, isStreamingResponse, data.response],
  );
  const activeCardView = useMemo(() => {
    if (!allowCardInteractiveView || !slicedCardMarkdown || !data.cardInteractiveView) return null;
    const normalized = normalizeCardInteractiveViewRecord(data.cardInteractiveView);
    if (!normalized) return null;
    if (normalized.responseFingerprint !== slicedCardMarkdown.responseFingerprint) return null;
    const validated = validateCardViewDecision(
      { shouldUpgrade: true, blocks: normalized.selectedBlocks },
      slicedCardMarkdown,
    );
    if (!validated || !validated.shouldUpgrade || validated.blocks.length === 0) return null;
    return normalized;
  }, [allowCardInteractiveView, slicedCardMarkdown, data.cardInteractiveView]);
  const [ephemeralCardViewMode, setEphemeralCardViewMode] = useState<CardViewMode | null>(null);
  const effectiveCardViewMode: CardViewMode = activeCardView
    ? (!canMutate && ephemeralCardViewMode !== null ? ephemeralCardViewMode : activeCardView.mode)
    : 'compact_text';
  const isInteractiveCardActive = Boolean(activeCardView && effectiveCardViewMode === 'interactive');
  const openFullContentDrawer = (anchorId?: string) => {
    useWorkbench.getState().select(id);
    emitOpenDrawer({ nodeId: id, tab: 'content', ...(anchorId ? { anchorId } : {}) });
  };
  const setCardViewMode = (nextMode: CardViewMode) => {
    if (!activeCardView) return;
    if (!canMutate) {
      setEphemeralCardViewMode(nextMode);
      return;
    }
    if (activeCardView.mode === nextMode) return;
    updateNodeData(id, {
      cardInteractiveView: {
        ...activeCardView,
        mode: nextMode,
      },
    }, false);
  };
  const handleCardViewLocalStateChange = (nextLocalState: CardInteractiveViewLocalState | undefined) => {
    if (!activeCardView || !canMutate) return;
    const nextRecord = { ...activeCardView };
    if (nextLocalState) {
      nextRecord.localState = nextLocalState;
    } else {
      delete nextRecord.localState;
    }
    updateNodeData(id, { cardInteractiveView: nextRecord }, false);
  };
  const handleCardFollowupDraft = (promptText: string) => {
    if (!canMutate) return;
    try {
      openBranchDraft(id, { initialGoal: promptText });
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    }
  };
  const evidence = data.evidence;
  const example = researchCanvasExample({ data });
  const validation = data.validation ?? evidence?.validation;
  const stale = evidence?.staleness === 'stale';
  const badge = data.summaryType === undefined ? undefined : TYPE_BADGE[data.summaryType];
  const archived = data.archived;
  const collapsed = data.isCollapsed;
  const rejected = data.rejectedExploration;
  const premiseDrift = useNodePremiseDrift(id);
  const lineageState = useNodeLineageState(id);
  const title = example
    ? (locale === 'en' ? 'Guided example · preset reply, not scientific evidence' : '示例演练 · 预设回复，不是科学证据')
    : statusTitle(validation, evidence?.fixture ?? false, evidence?.staleness, locale);
  // A pending request may only claim it is waiting when a session accepted it;
  // a draft that never left the browser says so instead.
  const turnsAhead = probe !== null && probe.turns > probe.imported;
  const answerImported = data.answeredByNodeId !== undefined;
  const pendingLabel = data.researchPending !== true
    ? null
    : data.researchDelivery === 'sent'
      ? (turnsAhead
        ? (locale === 'en' ? 'New session turns not imported' : '会话有新回合，未导入')
        : (answerImported
          ? (locale === 'en' ? 'Answer imported' : '已导入回答')
          : (data.replayOf
            ? (locale === 'en' ? 'Replay pending answer' : '重跑待回答')
            : (locale === 'en' ? 'Awaiting answer' : '待回答'))))
      : data.researchDelivery === 'pending' ? (locale === 'en' ? 'Waiting for delivery receipt' : '正在等待送达回执')
      : data.researchDelivery === 'unknown' ? (locale === 'en' ? 'Delivery unknown; check session first' : '送达未知；先核对会话')
      : data.researchDelivery === 'manual' ? (locale === 'en' ? 'Send manually in session' : '待在会话中手动发送')
      : data.researchDelivery === 'failed'
        ? (locale === 'en' ? 'Engine rejected request' : '引擎拒绝了请求')
        : (locale === 'en' ? 'Draft not sent' : '草稿未发送');

  const retrySend = async () => {
    if (retryLock.current || !canMutate || data.researchDelivery === 'pending' || data.researchDelivery === 'unknown' || question.trim() === '') return;
    if (identityIssues.length) { notify('error', identityIssues.join('\n')); return; }
    retryLock.current = true;
    setRetrying(true);
    try {
      const result = await retryThoughtNodeRequest(id);
      notify(result.mode === 'inline-dsh' || result.delivery === 'sent' ? 'success' : 'info', result.message);
    } catch (caught) {
      notify('error', caught instanceof Error ? caught.message : String(caught));
    } finally {
      retryLock.current = false;
      setRetrying(false);
    }
  };

  const selectSelf = () => useWorkbench.getState().select(id);
  const openEvidence = () => {
    // Selecting alone is not enough after the inspector was dismissed; a
    // focus request clears the dismissal and asks for a work-tier camera.
    useWorkbench.getState().focusNode(id);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      selectSelf();
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      event.stopPropagation();
      if (!capabilities.canDelete) return;
      const state = useWorkbench.getState();
      if (state.selectedIds.includes(id)) state.deleteSelection();
      else deleteNodes([id]);
    }
  };

  const handles = <NodePorts />;
  const layout = sessionCardLayoutState({ tier, selected, collapsed });
  const expanded = layout.expanded;
  const thoughtKindLabel = localizeStepKind('thought', locale);
  const resolvedTitle = resolveThoughtNodeSemanticTitle(data, locale === 'en' ? thoughtKindLabel : KIND_LABEL.thought);
  const semanticTitle = resolvedTitle.title;
  const fallbackTitle = resolvedTitle.fallbackTitle;

  const startTitleEdit = () => {
    if (!capabilities.canEditThoughtTitle) return;
    const initial = data.displayTitle ?? semanticTitle;
    titleInitialDraftRef.current = initial;
    titleCommitGuardRef.current = false;
    setTitleDraft(initial);
    setEditingTitle(true);
  };

  const cancelTitleEdit = () => {
    titleCommitGuardRef.current = true;
    setEditingTitle(false);
    setTitleDraft(data.displayTitle ?? semanticTitle);
  };

  const commitTitleEdit = () => {
    if (titleCommitGuardRef.current) return;
    titleCommitGuardRef.current = true;
    setEditingTitle(false);
    if (!capabilities.canEditThoughtTitle) return;
    const trimmed = titleDraft.trim();
    if (trimmed === '') {
      useWorkbench.getState().setNodeDisplayTitle(id, null, { record: true });
      return;
    }
    if (trimmed === titleInitialDraftRef.current.trim()) return;
    useWorkbench.getState().setNodeDisplayTitle(id, trimmed, {
      source: 'user',
      locked: true,
      record: true,
    });
  };

  useEffect(() => {
    if (!editingTitle) return;
    const frame = requestAnimationFrame(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [editingTitle]);

  useEffect(() => {
    if (!capabilities.canEditThoughtTitle && editingTitle) {
      setEditingTitle(false);
    }
  }, [capabilities.canEditThoughtTitle, editingTitle]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onStartRename = (event: Event) => {
      const detail = (event as CustomEvent<{ nodeId?: string }>).detail;
      if (detail?.nodeId === id && tier === 'work' && capabilities.canEditThoughtTitle) {
        const initial = data.displayTitle ?? semanticTitle;
        titleInitialDraftRef.current = initial;
        titleCommitGuardRef.current = false;
        setTitleDraft(initial);
        setEditingTitle(true);
      }
    };
    window.addEventListener('wb-start-node-rename', onStartRename);
    return () => window.removeEventListener('wb-start-node-rename', onStartRename);
  }, [id, tier, capabilities.canEditThoughtTitle, data.displayTitle, semanticTitle]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onOpenFullscreen = (event: Event) => {
      const detail = (event as CustomEvent<OpenCardFullscreenDetail>).detail;
      if (detail?.nodeId !== id) return;
      const rootNode = fullscreenTriggerRef.current?.getRootNode() ?? cardRootRef.current?.getRootNode() ?? document;
      setFullscreenRoot(rootNode instanceof ShadowRoot || rootNode instanceof Document ? rootNode : document);
      fullscreenReturnFocusRef.current = detail.returnFocusEl ?? fullscreenTriggerRef.current ?? cardRootRef.current;
      setFullscreen(true);
    };
    window.addEventListener(OPEN_CARD_FULLSCREEN_EVENT, onOpenFullscreen);
    return () => window.removeEventListener(OPEN_CARD_FULLSCREEN_EVENT, onOpenFullscreen);
  }, [id]);

  useEffect(() => () => {
    if (copiedFullscreenTimerRef.current !== null) window.clearTimeout(copiedFullscreenTimerRef.current);
  }, []);

  const overviewIcon = badge?.icon ?? (example ? 'layout' : 'thought');
  const overviewTone = 'thought';
  const overviewTitle = semanticTitle;
  const overviewSummary = overviewCardSummary(overviewTitle, [
    data.summary,
    response,
    finding,
  ]);
  const { status: overviewStatus, label: overviewStatusLabel } = resolveThoughtOverviewStatus({
    dshTurnState: data.dshTurnState,
    canvasAnswerLive: data.canvasAnswerLive,
    canvasExecutionEndReason: data.canvasExecution?.endReason,
    canvasExecutionTaskStatus: data.canvasExecution?.taskStatus?.status,
    validation,
    validationLabel: validation ? VALIDATION_LABEL[validation] : undefined,
    stale,
    researchPending: data.researchPending,
    pendingLabel: pendingLabel ?? undefined,
    fixture: evidence?.fixture,
    example: Boolean(example),
    response: data.response,
    summary: data.summary,
    locale,
  });

  const rootClass = [
    'wb-node',
    'wb-node--thought',
    `wb-node--${tier}`,
    tier === 'work' ? (expanded ? 'is-expanded-topic' : 'is-compact-topic') : '',
    selected ? 'is-selected' : '',
    isInspecting ? 'is-inspecting' : '',
    archived ? 'is-archived' : '',
    rejected ? 'is-rejected-exploration' : '',
    premiseDrift.drifted ? 'is-premise-drifted' : '',
    collapsed && tier === 'work' ? 'is-collapsed' : '',
    stale ? 'is-stale' : '',
    validation === 'failed' ? 'is-failed' : '',
  ].filter(Boolean).join(' ');

  const premiseDriftTitle = premiseDrift.sources
    .map(src => `${src.sourceTitle}：${src.reasonLabel}`)
    .join('；');
  const openPremiseDriftDrawer = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    useWorkbench.getState().select(id);
    emitOpenDrawer({ nodeId: id, tab: 'content', section: 'premise-drift' });
  };

  const hasSmartZoneBadge = typeof data.tokenCount === 'number'
    && Number.isFinite(data.tokenCount)
    && data.tokenCount > 0
    && smartZoneHeaderLabel(data.tokenCount).status !== 'normal';

  const hasMetaBadges = Boolean(
    (isOverridden && overrideLabel)
    || data.dshTurnState === 'running'
    || data.dshTurnState === 'waiting'
    || data.dshTurnState === 'cancelled'
    || data.dshTurnState === 'error'
    || data.replayOf
    || premiseDrift.drifted
    || hasSmartZoneBadge
    || validation !== undefined
    || Boolean(data.canvasAnswerLive)
    || stale
    || evidence?.fixture
    || archived
    || pendingLabel !== null
    || badge !== undefined
    || data.importSessionId,
  );

  const collapsedStatusSummary = (() => {
    const parts: string[] = [];
    let tone: 'running' | 'waiting' | 'error' | 'warn' | 'muted' | null = null;
    if (data.dshTurnState === 'error' || validation === 'failed') {
      parts.push(data.dshTurnState === 'error' ? copy.error : VALIDATION_LABEL.failed);
      tone = 'error';
    } else if (data.dshTurnState === 'waiting') {
      parts.push(copy.waiting);
      tone = 'waiting';
    } else if (data.dshTurnState === 'running' || data.canvasAnswerLive) {
      parts.push(copy.running);
      tone = 'running';
    }
    if (data.dshTurnState === 'cancelled') {
      parts.push(copy.cancelled);
      tone ??= 'muted';
    }
    if (rejected) {
      parts.push(copy.rejectedBadge);
      tone ??= 'error';
    }
    if (stale) {
      parts.push('stale');
      tone ??= 'warn';
    }
    if (hasSmartZoneBadge) {
      parts.push(copy.contextNearLimit);
      tone ??= 'warn';
    }
    if (data.replayOf) {
      parts.push(copy.replayShort);
      tone ??= 'muted';
    }
    if (archived) {
      parts.push(copy.archived);
      tone ??= 'muted';
    }
    if (isOverridden && overrideLabel) {
      parts.push(copy.channelOverridePrefix(overrideLabel));
      tone ??= 'muted';
    }
    if (pendingLabel !== null) {
      parts.push(pendingLabel);
      tone ??= 'warn';
    }
    return { tone, label: parts.join(' · ') };
  })();

  const overviewTrailing = (premiseDrift.drifted || rejected) ? (
    <span className="wb-overview-trailing-group">
      {premiseDrift.drifted ? (
        <button
          type="button"
          className="wb-premise-drift-dot nodrag nopan"
          data-premise-drift-pill={id}
          data-premise-drift-count={premiseDrift.sources.length}
          title={premiseDriftTitle || copy.premiseDriftedMany(premiseDrift.sources.length)}
          aria-label={copy.premiseDriftAria(premiseDrift.sources.length)}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={openPremiseDriftDrawer}
        />
      ) : null}
      {rejected ? (
        <span className="wb-pill wb-pill--rejected" data-rejected-exploration-badge="">{copy.rejectedBadge}</span>
      ) : null}
    </span>
  ) : undefined;

  return (
    <div
      ref={cardRootRef}
      className={rootClass}
      data-workbench-node-id={id}
      data-node-kind="thought"
      data-dsh-turn-state={data.dshTurnState}
      data-expanded={tier === 'work' ? (expanded ? 'true' : 'false') : undefined}
      data-node-tier={tier}
      data-node-collapsed={collapsed ? 'true' : 'false'}
      data-node-archived={archived ? 'true' : 'false'}
      data-node-rejected={rejected ? 'true' : undefined}
      data-rejected-reason={rejected?.reason || undefined}
      data-premise-drifted={premiseDrift.drifted ? 'true' : undefined}
      data-lineage-role={lineageState.role ?? undefined}
      data-lineage-focal={lineageState.focal ? 'true' : undefined}
      data-replay-of={data.replayOf || undefined}
      data-node-validation={validation ?? 'none'}
      data-node-evidence={data.record ? 'true' : 'false'}
      data-canvas-answer-live={data.canvasAnswerLive ? 'true' : undefined}
      data-node-fixture={data.evidence?.fixture ? 'true' : 'false'}
      data-node-root={data.isRoot ? 'true' : 'false'}
      data-node-branch={data.isBranch ? 'true' : 'false'}
      data-research-pending={data.researchPending ? 'true' : undefined}
      data-research-delivery={data.researchPending ? data.researchDelivery ?? 'draft' : undefined}
      data-replay-pending={data.replayOf ? 'true' : undefined}
      data-import-session={data.importSessionId}
      data-import-turn={data.importTurnIndex}
      data-node-hypothesis={data.hypothesisId}
      role="group"
      tabIndex={0}
      aria-label={locale === 'en' ? `${thoughtKindLabel}: ${semanticTitle}` : `${KIND_LABEL.thought}：${semanticTitle}`}
      aria-current={selected ? 'true' : undefined}
      onKeyDown={onKeyDown}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest('button,input,textarea,a,.nodrag,[data-thought-semantic-title]')) return;
        focusNode(id);
      }}
      title={title || undefined}
    >
      {handles}
      {tier === 'overview' ? (
        <OverviewCardShell
          icon={overviewIcon}
          tone={overviewTone}
          title={overviewTitle}
          summary={overviewSummary}
          status={overviewStatus}
          statusLabel={overviewStatusLabel}
          trailing={overviewTrailing}
        />
      ) : (
        <>
          <div className="wb-node-head wb-node-head--thought drag-handle" data-thought-head-primary="">
            <span className="wb-node-mark" data-tone="research" aria-hidden="true">
              <Icon name={example ? 'layout' : 'thought'} size={16} />
            </span>
            {editingTitle && capabilities.canEditThoughtTitle ? (
              <input
                ref={titleInputRef}
                type="text"
                className="wb-node-title-input nodrag nopan"
                data-node-title-input={id}
                aria-label={copy.renameTitleAria}
                placeholder={fallbackTitle}
                value={titleDraft}
                onChange={(event) => setTitleDraft(event.currentTarget.value)}
                onCompositionStart={() => { titleComposingRef.current = true; }}
                onCompositionEnd={() => { titleComposingRef.current = false; }}
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
                onBlur={commitTitleEdit}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (isImeComposing(event, titleComposingRef.current)) return;
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitTitleEdit();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    cancelTitleEdit();
                  }
                }}
              />
            ) : (
              <div className="wb-node-title-slot">
                <span
                  className={`wb-node-head-title${capabilities.canEditThoughtTitle ? ' is-editable' : ''}`}
                  data-thought-semantic-title={id}
                  data-title-source={data.titleSource ?? 'fallback'}
                  data-title-locked={data.titleLocked === true ? 'true' : 'false'}
                  title={capabilities.canEditThoughtTitle ? copy.doubleClickRename(semanticTitle) : semanticTitle}
                  onDoubleClick={(event) => {
                    if (!capabilities.canEditThoughtTitle) return;
                    event.stopPropagation();
                    startTitleEdit();
                  }}
                >
                  {semanticTitle}
                </span>
                {data.titleLocked === true ? (
                  <span
                    className="wb-node-title-lock"
                    data-node-title-lock={id}
                    title={copy.titleLockedTitle}
                    aria-label={copy.titleLockedAria}
                  >
                    <Icon name="lock" size={11} />
                  </span>
                ) : null}
              </div>
            )}
            {collapsed && (premiseDrift.drifted || collapsedStatusSummary.tone !== null) ? (
              <span className="wb-node-collapsed-status" data-collapsed-status-indicator={id}>
                {premiseDrift.drifted ? (
                  <button
                    type="button"
                    className="wb-premise-drift-dot nodrag nopan"
                    data-premise-drift-pill={id}
                    data-premise-drift-count={premiseDrift.sources.length}
                    title={premiseDriftTitle || copy.premiseDriftedMany(premiseDrift.sources.length)}
                    aria-label={copy.premiseDriftAria(premiseDrift.sources.length)}
                    onPointerDown={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={openPremiseDriftDrawer}
                  />
                ) : null}
                {collapsedStatusSummary.tone !== null ? (
                  <span
                    className={`wb-node-collapsed-dot is-${collapsedStatusSummary.tone}`}
                    data-collapsed-status-dot={collapsedStatusSummary.tone}
                    title={collapsedStatusSummary.label}
                    aria-label={collapsedStatusSummary.label}
                  />
                ) : null}
              </span>
            ) : null}
            <div className="wb-node-head-actions nodrag nopan">
              <button
                type="button"
                className={`wb-toolbar-btn nodrag nopan${isInspecting ? ' wb-toolbar-btn--primary' : ''}`}
                data-card-open-drawer={id}
                aria-pressed={isInspecting}
                aria-label={copy.detailsAria}
                onClick={event => {
                  event.stopPropagation();
                  useWorkbench.getState().select(id);
                  emitOpenDrawer({ nodeId: id, tab: data.record ? 'evidence' : 'content' });
                }}
              >
                {isInspecting ? copy.viewing : copy.details}
              </button>
              <button
                ref={fullscreenTriggerRef}
                type="button"
                className="wb-toolbar-btn wb-card-fullscreen-btn nodrag nopan"
                data-card-fullscreen=""
                aria-label={copy.fullscreenAria}
                onClick={event => {
                  event.stopPropagation();
                  fullscreenReturnFocusRef.current = event.currentTarget;
                  setFullscreenRoot(event.currentTarget.getRootNode() as ShadowRoot | Document);
                  setFullscreen(true);
                }}
              >
                {copy.fullscreen}
              </button>
              {capabilities.canToggleCollapse ? (
                <button
                  type="button"
                  className="wb-icon-btn nodrag"
                  aria-expanded={!collapsed}
                  aria-label={collapsed ? copy.expand : copy.collapse}
                  title={collapsed ? copy.expand : copy.collapse}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (!capabilities.canToggleCollapse) return;
                    toggleCollapse(id);
                  }}
                >
                  <Icon name={collapsed ? 'chevron-right' : 'chevron-down'} />
                </button>
              ) : null}
            </div>
          </div>
          {!collapsed && hasMetaBadges ? (
            <div className="wb-node-meta-strip" data-node-meta-strip={id}>
              {isOverridden && overrideLabel ? <span className="wb-node-override-badge" data-node-override-badge="">{overrideLabel}</span> : null}
              {data.dshTurnState === 'running' ? <span className="wb-dsh-status-pill is-running">{copy.running}</span> : null}
              {data.dshTurnState === 'waiting' ? <span className="wb-dsh-status-pill is-waiting">{copy.waiting}</span> : null}
              {data.dshTurnState === 'cancelled' ? <span className="wb-dsh-status-pill is-cancelled" data-dsh-cancelled-badge="">{copy.cancelled}</span> : null}
              {data.dshTurnState === 'error' ? <span className="wb-dsh-status-pill is-error">{copy.error}</span> : null}
              {data.replayOf ? <span className="wb-pill wb-pill--replay" data-comparative-replay-badge={data.replayOf}>{copy.replayBranch}</span> : null}
              {premiseDrift.drifted ? (
                <button
                  type="button"
                  className="wb-pill wb-pill--premise-drift nodrag nopan"
                  data-premise-drift-pill={id}
                  data-premise-drift-count={premiseDrift.sources.length}
                  title={premiseDriftTitle}
                  aria-label={copy.premiseDriftAria(premiseDrift.sources.length)}
                  onPointerDown={(event) => event.stopPropagation()}
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={openPremiseDriftDrawer}
                >
                  {premiseDrift.sources.length > 1 ? copy.premiseDriftedMany(premiseDrift.sources.length) : copy.premiseDriftedOne}
                </button>
              ) : null}
              <SmartZoneBadge tokens={data.tokenCount} />
              {data.importSessionId ? (
                <>
                  <button type="button" className="wb-toolbar-btn nodrag" data-session-copy-origin="" onClick={event => {
                    event.stopPropagation();
                    const state = useWorkbench.getState();
                    if (!state.projectId || !data.importSessionId) return;
                    beginSessionCopyVisit({ projectId: state.projectId, sessionId: data.importSessionId, turn: data.importTurn });
                    state.enterSessionMode({ sessionId: data.importSessionId });
                  }}>{copy.viewOriginSession(data.importTurn ?? (data.importTurnIndex ?? 0) + 1)}</button>
                  <button type="button" className="wb-toolbar-btn nodrag" data-session-copy-remove="" disabled={!canMutate} onClick={event => {
                    event.stopPropagation();
                    if (!canMutate) return;
                    removeSessionCopyTurn(id);
                  }}>{copy.removeFromCopy}</button>
                </>
              ) : null}
              <ValidationBadge state={validation} />
              {data.canvasAnswerLive && data.dshTurnState !== 'running' ? <span className="wb-pill wb-pill--pending">{copy.generating}</span> : null}
              {stale ? <span className="wb-pill wb-pill--stale" data-stale-badge="">stale</span> : null}
              {evidence?.fixture ? <span className="wb-pill wb-pill--fixture" data-research-canvas-example-answer={example ? '' : undefined}>{example ? copy.example : 'fixture'}</span> : null}
              {archived ? <span className="wb-pill wb-pill--archived">{copy.archived}</span> : null}
              {pendingLabel === null ? null : (
                <span
                  className={`wb-pill wb-pill--pending${data.researchDelivery === 'sent' ? '' : ' is-undelivered'}`}
                  data-research-pending=""
                  data-research-delivery={data.researchDelivery ?? 'draft'}
                >
                  {pendingLabel}
                </span>
              )}
              {badge !== undefined ? (
                <span className={`wb-type-chip ${badge.className}`}>
                  <Icon name={badge.icon} size={12} /> {localizeTypeBadgeLabel(data.summaryType ?? '', locale)}
                </span>
              ) : null}
            </div>
          ) : null}
          {collapsed ? null : (
            <div className="wb-node-body">
              {rejected ? (
                <div className="wb-rejected-reason" data-rejected-exploration-reason="">
                  <strong>{copy.rejectedBadge}</strong>
                  {rejected.reason ? <span>{locale === 'en' ? `: ${rejected.reason}` : `：${rejected.reason}`}</span> : <span>{copy.rejectedDefaultReason}</span>}
                </div>
              ) : null}
              {data.revisionInvarianceCheck ? (
                <RevisionInvarianceBanner nodeId={id} check={data.revisionInvarianceCheck} variant="compact" readOnly={!canMutate} />
              ) : null}
              {data.branchContext !== '' ? (
                <div className="wb-branch-context" data-branch-context="">
                  <Icon name="chevron-right" size={11} />
                  <span><MentionText text={data.branchContext} /></span>
                </div>
              ) : null}
              {activeCardView ? (
                <div
                  className="wb-card-view-bar nodrag nopan"
                  data-card-view-bar={id}
                  onPointerDown={(event) => event.stopPropagation()}
                  onMouseDown={(event) => event.stopPropagation()}
                >
                  <div className="wb-card-view-segmented" role="group" aria-label={copy.cardViewGroupAria}>
                    <button
                      type="button"
                      className={`wb-card-view-mode-btn nodrag nopan${effectiveCardViewMode === 'interactive' ? ' is-active' : ''}`}
                      data-card-view-mode-btn="interactive"
                      aria-pressed={effectiveCardViewMode === 'interactive'}
                      onClick={(event) => {
                        event.stopPropagation();
                        setCardViewMode('interactive');
                      }}
                    >
                      {copy.cardViewInteractive}
                    </button>
                    <button
                      type="button"
                      className={`wb-card-view-mode-btn nodrag nopan${effectiveCardViewMode === 'compact_text' ? ' is-active' : ''}`}
                      data-card-view-mode-btn="compact_text"
                      aria-pressed={effectiveCardViewMode === 'compact_text'}
                      onClick={(event) => {
                        event.stopPropagation();
                        setCardViewMode('compact_text');
                      }}
                    >
                      {copy.cardViewCompact}
                    </button>
                  </div>
                  <span className="wb-card-view-bar-caption">
                    {copy.cardViewCaption(activeCardView.selectedBlocks.length)}
                  </span>
                </div>
              ) : null}
              {!(isInteractiveCardActive && !example && !data.record && evidence === null) ? (
                <>
                  {example ? <div className="wb-question wb-question--lead">{question}</div> : data.record ? (
                    <EvidenceSpecimen record={data.record} variant="compact" answerNodeId={id} />
                  ) : evidence !== null ? (
                    <div className="wb-finding" data-evidence-finding-title="">
                      {finding}
                    </div>
                  ) : (
                    <div className="wb-question wb-question--lead">{question || finding}</div>
                  )}
                  {!example && evidence !== null && question !== '' ? (
                    <div className="wb-question" data-node-question="">{question}</div>
                  ) : null}
                </>
              ) : null}
              {effectiveDynamicSkillMount ? (
                <DynamicSkillMountStrip
                  state={effectiveDynamicSkillMount}
                  surface="canvas"
                  locale={locale}
                />
              ) : null}
              {response !== '' ? (() => {
                const compactResponseContent = data.response.includes('[') || data.response.includes('@') ? (
                  <CompactCitationResponse
                    markdown={data.response}
                    context={answerCitationContext}
                    onSelect={answerCitationContext.onSelectCitation}
                    locale={locale}
                  />
                ) : (
                  <MentionText text={response} />
                );
                if (allowCardInteractiveView && isStreamingResponse) {
                  return (
                    <div
                      className="wb-response wb-response--streaming-clamped"
                      data-node-response=""
                      data-thought-response-layout="streaming-clamped"
                    >
                      {compactResponseContent}
                    </div>
                  );
                }
                if (allowCardInteractiveView && activeCardView && slicedCardMarkdown && effectiveCardViewMode === 'interactive') {
                  const showInlineQuestion = !example && !data.record && evidence === null && Boolean(question || finding);
                  return (
                    <div
                      className="wb-card-view-interactive"
                      data-node-response=""
                      data-thought-response-layout="interactive"
                      data-card-view-driver={activeCardView.driver}
                    >
                      {showInlineQuestion || slicedCardMarkdown.leadText ? (
                        <div className="wb-card-view-lead" data-card-view-lead="">
                          {showInlineQuestion ? (
                            <div className="wb-question wb-card-view-lead-question">{question || finding}</div>
                          ) : null}
                          {slicedCardMarkdown.leadText ? (
                            <div className="wb-card-view-lead-text">
                              {slicedCardMarkdown.leadText.includes('[') || slicedCardMarkdown.leadText.includes('@') ? (
                                <CompactCitationResponse
                                  markdown={slicedCardMarkdown.leadText}
                                  context={answerCitationContext}
                                  onSelect={answerCitationContext.onSelectCitation}
                                  locale={locale}
                                />
                              ) : (
                                <MentionText text={slicedCardMarkdown.leadText} />
                              )}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                      <CardInteractiveSurface
                        nodeId={id}
                        record={activeCardView}
                        sliced={slicedCardMarkdown}
                        readOnly={!canMutate}
                        fallback={(
                          <div
                            className="wb-response wb-response--compact-clamped"
                            data-thought-response-layout="compact-clamped"
                          >
                            {compactResponseContent}
                          </div>
                        )}
                        onFollowupDraft={handleCardFollowupDraft}
                        onJumpAnchor={(anchorId) => openFullContentDrawer(anchorId)}
                        onUpdateLocalState={handleCardViewLocalStateChange}
                      />
                      <div className="wb-card-view-footer nodrag nopan" data-card-view-footer={id}>
                        <span className="wb-card-view-meta">
                          {copy.cardViewMeta(
                            cardViewDriverLabel(activeCardView.driver, copy),
                            activeCardView.selectedBlocks.length,
                            usedSourceIds.length,
                          )}
                        </span>
                        <button
                          type="button"
                          className="wb-card-view-full-link nodrag nopan"
                          data-card-view-open-full={id}
                          onPointerDown={(event) => event.stopPropagation()}
                          onMouseDown={(event) => event.stopPropagation()}
                          onClick={(event) => {
                            event.stopPropagation();
                            openFullContentDrawer();
                          }}
                        >
                          {copy.viewFullContent}
                        </button>
                      </div>
                    </div>
                  );
                }
                if (allowCardInteractiveView && slicedCardMarkdown && (activeCardView !== null || slicedCardMarkdown.budget === 'compact_candidate')) {
                  return (
                    <div className="wb-card-view-compact-wrap">
                      <div
                        className="wb-response wb-response--compact-clamped"
                        data-node-response=""
                        data-thought-response-layout="compact-clamped"
                      >
                        {compactResponseContent}
                      </div>
                      <div className="wb-card-view-fallback-foot nodrag nopan" data-card-view-fallback-foot={id}>
                        <button
                          type="button"
                          className="wb-card-view-full-link nodrag nopan"
                          data-card-view-open-full={id}
                          onPointerDown={(event) => event.stopPropagation()}
                          onMouseDown={(event) => event.stopPropagation()}
                          onClick={(event) => {
                            event.stopPropagation();
                            openFullContentDrawer();
                          }}
                        >
                          {copy.viewFullContent}
                        </button>
                      </div>
                    </div>
                  );
                }
                if (allowCardInteractiveView && slicedCardMarkdown && slicedCardMarkdown.budget === 'direct_text') {
                  return (
                    <div
                      className="wb-response"
                      data-node-response=""
                      data-thought-response-layout="direct"
                    >
                      {compactResponseContent}
                    </div>
                  );
                }
                return (
                  <div className="wb-response" data-node-response="">
                    {compactResponseContent}
                  </div>
                );
              })() : null}
              {data.dshTurnState !== 'running' && data.response && hasPhytoryUiFence(data.response) ? (
                <button
                  type="button"
                  className="wb-gen-thought-chip nodrag nopan"
                  data-thought-phytory-ui-chip={id}
                  data-gen-thought-chip=""
                  onPointerDown={(event) => event.stopPropagation()}
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    openFullContentDrawer();
                  }}
                >
                  <span>
                    {locale === 'en'
                      ? 'Generative Exploration Block · Open details to interact'
                      : '生成式探索块 · 在详情中交互查看'}
                  </span>
                </button>
              ) : null}
              {mcpReadReceipts.length > 0 ? (
                <details
                  className="wb-card-receipt-strip nodrag nopan"
                  data-thought-card-receipt={id}
                  onPointerDown={(event) => event.stopPropagation()}
                  onMouseDown={(event) => event.stopPropagation()}
                >
                  <summary className="wb-card-receipt-summary">
                    <span>
                      {locale === 'en'
                        ? `Tool-Read Receipt · ${mcpReadReceipts.length} external lookup(s) (non-evidence)`
                        : `实读回执 · ${mcpReadReceipts.length} 次外部查库（非科研存证）`}
                    </span>
                    <span className="wb-receipt-external-badge">external / not_evidence</span>
                  </summary>
                  <ul className="wb-card-receipt-list">
                    {mcpReadReceipts.map((entry) => (
                      <li
                        key={entry.id}
                        className="wb-card-receipt-item"
                        data-receipt-kind="mcp-read"
                        data-receipt-provenance={entry.provenance ?? 'external/not_evidence'}
                      >
                        <span className="wb-card-receipt-main">
                          <code className="wb-card-receipt-tool">{entry.tool}</code>
                          {entry.summary ? ` · ${entry.summary}` : ''}
                        </span>
                        <span className="wb-receipt-external-badge">external / not_evidence</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {data.waitWhatResult ? (
                <WaitWhatInlineBox
                  nodeId={id}
                  result={data.waitWhatResult}
                  contextText={`${question}\n${response}`}
                  workspaceId={useWorkbench.getState().phytoryWorkspaceId}
                  readOnly={!canMutate}
                  onClose={() => {
                    if (!canMutate) return;
                    useWorkbench.getState().updateNodeData(id, { waitWhatResult: undefined }, false);
                  }}
                />
              ) : null}
              {data.handoffPacket ? (
                <HandoffPanel
                  nodeId={id}
                  packet={data.handoffPacket}
                  markdown={data.handoffMarkdown}
                  workspaceId={useWorkbench.getState().phytoryWorkspaceId}
                  readOnly={!canMutate}
                  onClose={() => {
                    if (!canMutate) return;
                    useWorkbench.getState().updateNodeData(id, { handoffPacket: undefined, handoffMarkdown: undefined }, false);
                  }}
                />
              ) : null}
              {Array.isArray(data.phytoryRouteCards) && data.phytoryRouteCards.length > 0 ? (
                data.phytoryRouteCards.map((routeCard, idx) => (
                  <PhytoryRouterCard key={`${id}:route:${idx}`} nodeId={id} card={routeCard} variant="compact" readOnly={!canMutate} />
                ))
              ) : null}
              {effectiveQaRounds.length > 0 ? (
                <InlineSessionQaCard
                  nodeId={id}
                  rounds={effectiveQaRounds}
                  readOnly={!canMutate}
                  onSubmitAnswer={async (key, callId, answers) => {
                    if (!canMutate) return;
                    const activeRound = effectiveQaRounds.find((r) => r.callId === callId);
                    const adopted = activeRound
                      ? collectAdoptedDomainProposals(activeRound.questions, answers)
                      : [];
                    if (adopted.length > 0 && effectiveWorkspaceId) {
                      let nextReceipts = [...domainReceipts];
                      for (const proposal of adopted) {
                        try {
                          const res = await applyDomainDocProposalApi(effectiveWorkspaceId, proposal, {
                            nodeId: id,
                            sessionId: data.dshSessionId ?? liveQaState?.sessionId,
                          });
                          nextReceipts = mergeDomainReceipts(nextReceipts, [res.receipt]);
                          updateNodeData(id, { domainDocReceipts: nextReceipts, domainDocConflict: null }, false);
                        } catch (error) {
                          if (error instanceof DomainDocConflictError) {
                            pendingQaAnswersRef.current = { key, callId, answers };
                            updateNodeData(
                              id,
                              {
                                domainDocReceipts: nextReceipts,
                                domainDocConflict: {
                                  proposal,
                                  conflicts: error.conflicts,
                                  requiresAuthorization: error.requiresAuthorization,
                                  roundKey: key,
                                  callId,
                                  message: error.message,
                                },
                              },
                              false,
                            );
                            notify('error', error.message);
                            return;
                          }
                          throw error;
                        }
                      }
                    }
                    await answerLiveSessionQuestion(id, key, callId, answers);
                  }}
                  onCancelQuestion={(key, callId) => {
                    if (!canMutate) return Promise.resolve();
                    return cancelLiveSessionQuestion(id, key, callId);
                  }}
                />
              ) : null}
              <DomainModelReceiptStrip
                nodeId={id}
                workspaceId={effectiveWorkspaceId}
                receipts={domainReceipts}
                conflict={domainConflict}
                readOnly={!canMutate}
                onUndoReceipt={async (receiptId) => {
                  if (!canMutate || !effectiveWorkspaceId) return;
                  await undoDomainDocReceiptApi(effectiveWorkspaceId, receiptId);
                  updateNodeData(id, { domainDocReceipts: markDomainReceiptUndone(domainReceipts, receiptId) }, false);
                  notify('info', '已一键撤回该次领域模型写入');
                }}
                onAuthorizeConflict={async (mode) => {
                  if (!canMutate || !effectiveWorkspaceId || !domainConflict) return;
                  const res = await applyDomainDocProposalApi(effectiveWorkspaceId, domainConflict.proposal, {
                    ...(mode === 'authorizeRevision' ? { authorizeRevision: true } : { authorizeSupersede: true }),
                    nodeId: id,
                    sessionId: data.dshSessionId ?? liveQaState?.sessionId,
                  });
                  const nextReceipts = mergeDomainReceipts(domainReceipts, [res.receipt]);
                  updateNodeData(id, { domainDocReceipts: nextReceipts, domainDocConflict: null }, false);
                  notify('success', `已按授权落盘：${res.receipt.summary}`);
                  const pending = pendingQaAnswersRef.current;
                  pendingQaAnswersRef.current = null;
                  if (pending && liveQaState?.rounds.some((r) => r.callId === pending.callId && r.answerable)) {
                    await answerLiveSessionQuestion(id, pending.key, pending.callId, pending.answers);
                  }
                }}
                onDismissConflict={() => {
                  if (!canMutate) return;
                  pendingQaAnswersRef.current = null;
                  updateNodeData(id, { domainDocConflict: null }, false);
                }}
              />
              <PhaseBoundaryBar
                nodeId={id}
                tokens={data.tokenCount}
                visible={showPhaseBoundary && canMutate}
              />
              <PaperDraftGateBanner nodeId={id} data={data} nodes={nodes} edges={[...topology.edges]} />
              <DraftPerspectiveForkBar nodeId={id} data={data} variant="compact" readOnly={!canMutate} />
              {standaloneArtifacts.length > 0 ? (
                <ArtifactPathChips sourceNodeId={id} artifacts={standaloneArtifacts} variant="compact" readOnly={!canMutate} />
              ) : null}
              {usedSummary.caption ? (
                <p className="wb-context-caption contextCaption" data-context-anchor="used">{usedSummary.caption}</p>
              ) : null}
              <FrozenTableCitationsView value={submissionSnapshot} />
              {Array.isArray(data.literatureAudits) && data.literatureAudits.length > 0 ? (
                <LiteratureAuditList
                  nodeId={id}
                  audits={data.literatureAudits}
                  variant="compact"
                  readOnly={!canMutate}
                  onOpenDrawer={() => {
                    useWorkbench.getState().select(id);
                    emitOpenDrawer({ nodeId: id, tab: 'literature' });
                  }}
                  onOpenFullscreen={() => {
                    const rootNode = fullscreenTriggerRef.current?.getRootNode();
                    setFullscreenRoot((rootNode instanceof ShadowRoot || rootNode instanceof Document) ? rootNode : document);
                    setFullscreen(true);
                  }}
                />
              ) : null}
              {Array.isArray(data.paperReviews) && data.paperReviews.length > 0 ? (
                <PeerReviewChecklistList
                  nodeId={id}
                  reviews={data.paperReviews}
                  variant="compact"
                  readOnly={!canMutate}
                  onOpenDrawer={() => {
                    useWorkbench.getState().select(id);
                    emitOpenDrawer({ nodeId: id, tab: 'review' });
                  }}
                  onOpenFullscreen={() => {
                    const rootNode = fullscreenTriggerRef.current?.getRootNode();
                    setFullscreenRoot((rootNode instanceof ShadowRoot || rootNode instanceof Document) ? rootNode : document);
                    setFullscreen(true);
                  }}
                />
              ) : null}
              {Array.isArray(data.analysisCharts) && data.analysisCharts.length > 0 ? (
                <AnalysisChartSummaryBar
                  nodeId={id}
                  charts={data.analysisCharts}
                  readOnly={!canMutate}
                  onOpenDrawer={() => {
                    useWorkbench.getState().select(id);
                    emitOpenDrawer({ nodeId: id, tab: 'charts' });
                  }}
                  onOpenFullscreen={() => {
                    const rootNode = fullscreenTriggerRef.current?.getRootNode();
                    setFullscreenRoot((rootNode instanceof ShadowRoot || rootNode instanceof Document) ? rootNode : document);
                    setFullscreen(true);
                  }}
                />
              ) : null}
              {expanded && example ? (() => {
                const signalPanel = getDomainCanvasExamples().find((entry) => entry.id === example.id)?.signalPanel?.(example.step) ?? null;
                return signalPanel ? <ResearchCanvasExamplePanel nodeId={id} panel={signalPanel} /> : null;
              })() : null}
              {expanded ? <ResearchCanvasSourceReturns nodeId={id} /> : null}
              {expanded && data.record ? <ResearchFigureExcerpt sourceNodeId={id} readOnly={!canMutate} /> : null}
              {expanded ? <ResearchSubmissionSnapshotView value={submissionSnapshot} /> : null}
              {data.dshTurnState === 'running' ? (
                <div
                  role="status"
                  className="wb-dsh-running-hint nodrag nopan"
                  data-dsh-running-hint=""
                >
                  <span className="wb-dsh-running-hint-text">{data.summary || copy.runningFallback}</span>
                  {capabilities.canCancelDshTurn && data.dshSessionId ? (
                    <button
                      type="button"
                      className="wb-toolbar-btn wb-toolbar-btn--danger wb-dsh-cancel-btn"
                      data-dsh-cancel-btn=""
                      onClick={event => {
                        event.stopPropagation();
                        if (!capabilities.canCancelDshTurn) return;
                        void cancelDshTurn(id).then(res => {
                          if (res.ok) notify('info', locale === 'en' ? 'Stop request sent' : '已发送停止生成请求');
                          else notify('error', res.error || (locale === 'en' ? 'Failed to stop generation' : '停止生成失败'));
                        });
                      }}
                    >
                      {copy.stop}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {data.dshTurnState === 'waiting' ? (
                <div className="wb-turn-inline-status is-waiting nodrag nopan">
                  <span>{copy.waitingPrompt}</span>
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-toolbar-btn--primary"
                    onClick={event => {
                      event.stopPropagation();
                      useWorkbench.getState().select(id);
                      if (data.dshSessionId) openDshSession(data.dshSessionId);
                      else emitOpenDrawer({ nodeId: id, tab: 'execution' });
                    }}
                  >
                    {copy.respondNow}
                  </button>
                </div>
              ) : null}
              {data.dshTurnState === 'error' ? (() => {
                const classified = classifyTurnError(data.dshTurnError, {
                  locale,
                  hasSessionId: Boolean(data.dshSessionId),
                });
                return (
                  <div
                    className="wb-dsh-error-panel nodrag nopan"
                    data-dsh-error-panel=""
                    data-dsh-error-category={classified.category}
                  >
                    <p role="alert" className="wb-dsh-error-headline">
                      {classified.headline}
                    </p>
                    <p className="wb-dsh-error-guidance">
                      {classified.guidance}
                    </p>
                    {classified.rawDetail ? (
                      <details
                        className="wb-dsh-error-details nodrag nopan"
                        data-dsh-error-details=""
                        onPointerDown={(event) => event.stopPropagation()}
                        onMouseDown={(event) => event.stopPropagation()}
                      >
                        <summary>{classified.detailsSummary}</summary>
                        <pre className="wb-dsh-error-raw">{classified.rawDetail}</pre>
                      </details>
                    ) : null}
                    {canMutate ? (
                      <div className="wb-dsh-error-actions">
                        {data.dshSessionId ? (
                          <button
                            type="button"
                            className="wb-toolbar-btn wb-toolbar-btn--primary"
                            data-dsh-resume-btn=""
                            title={copy.resumeSessionTitle}
                            onClick={event => {
                              event.stopPropagation();
                              if (!canMutate) return;
                              void sendDshTurn(
                                id,
                                '请基于当前会话已完成的工具调用与中间结果直接继续并给出完整结论，不要重复已经成功的耗时步骤。',
                                {
                                  preset: data.dshPreset,
                                  model: data.dshModel,
                                  reasoningEffort: data.dshReasoningEffort,
                                  resumeSessionId: data.dshSessionId,
                                  preserveQuestion: true,
                                },
                              ).catch(caught => notify('error', caught instanceof Error ? caught.message : String(caught)));
                            }}
                          >
                            {copy.resumeSession}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="wb-toolbar-btn wb-toolbar-btn--primary"
                            data-dsh-retry-btn=""
                            onClick={event => {
                              event.stopPropagation();
                              if (!canMutate) return;
                              void sendDshTurn(id, data.question, {
                                preset: data.dshPreset,
                                model: data.dshModel,
                                reasoningEffort: data.dshReasoningEffort,
                              })
                                .catch(caught => notify('error', caught instanceof Error ? caught.message : String(caught)));
                            }}
                          >
                            {copy.retry}
                          </button>
                        )}
                        <button
                          type="button"
                          className="wb-toolbar-btn"
                          data-dsh-edit-retry-btn=""
                          onClick={event => {
                            event.stopPropagation();
                            if (!canMutate) return;
                            reopenFailedDshDraft(id, { openChannelOverride: true });
                          }}
                        >
                          {copy.editRetry}
                        </button>
                      </div>
                    ) : null}
                  </div>
                );
              })() : null}
              {data.dshTurnState === 'cancelled' && canMutate ? (
                <div className="wb-dsh-cancelled-panel nodrag nopan" data-dsh-cancelled-panel="">
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-dsh-edit-retry-btn=""
                    onClick={event => {
                      event.stopPropagation();
                      if (!canMutate) return;
                      reopenFailedDshDraft(id, { openChannelOverride: true });
                    }}
                  >
                    {copy.editRetry}
                  </button>
                </div>
              ) : null}
              {canMutate && (
                data.dshTurnState === 'running'
                || data.dshTurnState === 'waiting'
                || data.response
                || data.canvasAnswer
                || data.dshTurnState === 'completed'
              ) ? (
                <div className="wb-card-completed-actions nodrag nopan">
                  <button
                    type="button"
                    className="wb-compact-composer nodrag nopan"
                    data-prototype-follow-up-bar={id}
                    data-queued-follow-up-trigger={data.dshTurnState === 'running' || data.dshTurnState === 'waiting' ? id : undefined}
                    data-followup-drop={id}
                    data-citation-input={id}
                    onClick={event => {
                      event.stopPropagation();
                      if (!canMutate) return;
                      try { openBranchDraft(id); }
                      catch (error) { notify('error', error instanceof Error ? error.message : String(error)); }
                    }}
                  >
                    {data.dshTurnState === 'running' || data.dshTurnState === 'waiting' ? copy.queueFollowUp : copy.followUp}
                  </button>
                  {capabilities.canComparativeReplay ? (
                    <button
                      type="button"
                      className="wb-toolbar-btn wb-card-replay-btn nodrag nopan"
                      data-comparative-replay-btn={id}
                      title={copy.replayBtnTitle}
                      onClick={event => {
                        event.stopPropagation();
                        if (!capabilities.canComparativeReplay) return;
                        try { openComparativeReplayDraft(id); }
                        catch (error) { notify('error', error instanceof Error ? error.message : String(error)); }
                      }}
                    >
                      {copy.replayShort}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {data.researchPending === true && data.dshTurnState !== 'running' && tier === 'work' ? (
                <div className="wb-request-handoff nodrag" data-request-handoff="">
                  {repairable && identityIssues.length > 0 ? <>
                    <p role="alert" className="wb-index-warning" data-request-identity-error="">{identityIssues.join(' ')}</p>
                    {canMutate ? <button type="button" className="wb-toolbar-btn" data-request-reselect="" onClick={() => compose({})}>{locale === 'en' ? 'Reselect entity & save draft' : '重新选择实体，另存草稿'}</button> : null}
                  </> : null}
                  {data.researchDelivery === 'sent' && data.researchSessionId !== undefined ? (
                    <>
                      <button
                        type="button"
                        className="wb-toolbar-btn"
                        onClick={() => {
                          if (!openDshSession(data.researchSessionId as string)) {
                            notify('error', locale === 'en' ? 'Session not found; it may have been closed.' : '没有找到该会话；它可能已关闭。');
                          }
                        }}
                        data-request-open-session=""
                      >
                        <Icon name="book" />{copy.openSession}
                      </button>
                      {canMutate && turnsAhead ? (
                        <button
                          type="button"
                          className="wb-toolbar-btn"
                          disabled={!canMutate || importing}
                          onClick={() => {
                            if (!canMutate) return;
                            setImporting(true);
                            void importSessionById(data.researchSessionId as string)
                              .then((result) => {
                                if (result === null) {
                                  notify('error', locale === 'en' ? 'Failed to read session log; the answer remains in the session.' : '读取会话日志失败；回答仍在原会话中。');
                                  return;
                                }
                                if (result.latestNodeId !== null) linkRequestAnswer(id, result.latestNodeId);
                                notify('success', result.evidence > 0
                                  ? (locale === 'en'
                                    ? `Imported ${result.added} turn(s) and ${result.evidence} evidence record(s).`
                                    : `已导入 ${result.added} 个回合、${result.evidence} 条证据记录。`)
                                  : (locale === 'en'
                                    ? `Imported ${result.added} turn(s) (session text only, no evidence records).`
                                    : `已导入 ${result.added} 个回合；其中没有证据记录，只是会话文本。`));
                              })
                              .finally(() => setImporting(false));
                          }}
                          data-request-import=""
                        >
                          <Icon name="file" />{importing ? copy.importing : copy.importTurns}
                        </button>
                      ) : null}
                      {answerImported ? (
                        <button
                          type="button"
                          className="wb-toolbar-btn"
                          onClick={() => focusNode(data.answeredByNodeId as string)}
                          data-request-answer-node=""
                        >
                          <Icon name="fit" />{copy.viewAnswerNode}
                        </button>
                      ) : null}
                    </>
                  ) : (
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      onClick={() => { void retrySend(); }}
                      disabled={!canMutate || retrying || data.researchDelivery === 'pending' || data.researchDelivery === 'unknown' || identityIssues.length > 0}
                      data-request-retry=""
                    >
                      <Icon name="refresh" />{retrying ? copy.sending : copy.retrySend}
                    </button>
                  )}
                  {data.researchDelivery === 'unknown' && sessionId ? <button type="button" className="wb-toolbar-btn" data-request-check-target="" onClick={() => openDshSession(sessionId)}>{locale === 'en' ? 'Open target session to verify' : '打开原目标会话核对'}</button> : null}
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    onClick={() => {
                      void writeClipboardText(question)
                        .then(() => notify('success', locale === 'en' ? 'Prompt copied.' : '问题已复制。'))
                        .catch(() => notify('error', locale === 'en' ? 'Copy failed; select the prompt manually.' : '复制失败；请手动选择问题文本。'));
                    }}
                    data-request-copy=""
                  >
                    <Icon name="copy-clipboard" />{copy.copyQuestion}
                  </button>
                  <span className="wb-request-note">
                    {data.researchDelivery !== 'sent'
                      ? data.researchDelivery === 'unknown'
                        ? (locale === 'en' ? 'May have executed; check the original target session first—auto-retry disabled.' : '可能已执行；请先打开原目标会话核对，禁止自动重试。')
                        : data.researchDelivery === 'pending'
                          ? (locale === 'en' ? 'Waiting for receipt; do not resend.' : '正在等待回执；请勿重复发送。')
                          : (locale === 'en' ? 'No engine delivery receipt received yet.' : '尚未收到引擎接收回执。')
                      : turnsAhead
                        ? (locale === 'en' ? 'Unimported turns are available in the session; import to create evidence nodes.' : '会话中已有未导入的回合；导入后才会出现证据节点。')
                        : (answerImported
                          ? (locale === 'en' ? 'Answer imported to canvas.' : '回答已导入画布。')
                          : (locale === 'en' ? 'Evidence appears after the model responds and validates.' : '证据要等模型回答并校验后才出现。'))}
                  </span>
                </div>
              ) : null}

              <div className="wb-node-foot">
                {!example && evidence !== null ? <EvidenceChip evidence={evidence} onOpen={openEvidence} /> : null}
                {data.topic !== '' ? <span className="wb-topic">{data.topic}</span> : null}
                {data.highlightCount > 0 ? <span className="wb-highlights">{copy.highlights(data.highlightCount)}</span> : null}
                {data.importSource ? <span className="wb-imported">{copy.imported}</span> : null}
                {data.hypothesisId === undefined ? null : (
                  <span
                    className="wb-topic"
                    data-node-hypothesis-link={data.hypothesisId}
                  >
                    {copy.fromHypothesis(data.hypothesisId)}
                  </span>
                )}
              </div>
            </div>
          )}
          <ResearchCanvasQuestions nodeId={id} readOnly={!canMutate} />
        </>
      )}
      <CardFullscreenModal
        open={fullscreen}
        title={semanticTitle}
        root={fullscreenRoot}
        returnFocusTo={fullscreenReturnFocusRef}
        onClose={() => setFullscreen(false)}
        headerActions={(
          <>
            {data.response ? (
              <button
                type="button"
                className="wb-toolbar-btn"
                data-fullscreen-copy-response=""
                onClick={() => {
                  const fsCopy = getCanvasCopy(locale).fullscreen;
                  void writeClipboardText(data.response)
                    .then(() => {
                      setCopiedFullscreen(true);
                      notify('success', fsCopy.copySuccess);
                      if (copiedFullscreenTimerRef.current !== null) window.clearTimeout(copiedFullscreenTimerRef.current);
                      copiedFullscreenTimerRef.current = window.setTimeout(() => {
                        setCopiedFullscreen(false);
                        copiedFullscreenTimerRef.current = null;
                      }, 1800);
                    })
                    .catch(() => {
                      notify('error', fsCopy.copyFailed);
                    });
                }}
              >
                {copiedFullscreen ? getCanvasCopy(locale).fullscreen.copied : getCanvasCopy(locale).fullscreen.copyAnswer}
              </button>
            ) : null}
            <button
              type="button"
              className="wb-toolbar-btn"
              data-fullscreen-open-drawer=""
              aria-label={getCanvasCopy(locale).fullscreen.openDetailsAria}
              onClick={() => {
                fullscreenReturnFocusRef.current = null;
                setFullscreen(false);
                useWorkbench.getState().select(id);
                emitOpenDrawer({ nodeId: id, tab: 'content' });
              }}
            >
              {getCanvasCopy(locale).fullscreen.openDetails}
            </button>
          </>
        )}
      >
        <div className="wb-node-body">
          {data.revisionInvarianceCheck ? (
            <RevisionInvarianceBanner nodeId={id} check={data.revisionInvarianceCheck} variant="fullscreen" readOnly={!canMutate} />
          ) : null}
          {question ? <div className="wb-question wb-question--lead">{question}</div> : null}
          {effectiveDynamicSkillMount ? (
            <DynamicSkillMountStrip
              state={effectiveDynamicSkillMount}
              surface="canvas"
              locale={locale}
            />
          ) : null}
          {data.response ? (
            <div className="wb-drawer-markdown" data-fullscreen-markdown-response="">
              <SafeMarkdownView
                text={data.response}
                citationContext={answerCitationContext}
                generativeUi={{
                  mode: 'interactive',
                  isStreaming: data.dshTurnState === 'running',
                  readOnly: !canMutate,
                  onIntent: (intent) => {
                    if (intent.type === 'prefill_followup' && canMutate) {
                      try {
                        openBranchDraft(id, { initialGoal: intent.prompt });
                        setFullscreen(false);
                      } catch (err) {
                        notify('error', err instanceof Error ? err.message : String(err));
                      }
                    }
                  },
                }}
              />
            </div>
          ) : null}
          <DraftPerspectiveForkBar nodeId={id} data={data} variant="drawer" readOnly={!canMutate} />
          {standaloneArtifacts.length > 0 ? (
            <ArtifactPathChips sourceNodeId={id} artifacts={standaloneArtifacts} variant="drawer" readOnly={!canMutate} />
          ) : null}
          {data.response !== '' ? <ResearchAnswerExcerpt sourceNodeId={id} response={data.response} readOnly={!canMutate} /> : null}
          {Array.isArray(data.literatureAudits) && data.literatureAudits.length > 0 ? (
            <LiteratureAuditList nodeId={id} audits={data.literatureAudits} variant="fullscreen" readOnly={!canMutate} />
          ) : null}
          {Array.isArray(data.paperReviews) && data.paperReviews.length > 0 ? (
            <PeerReviewChecklistList nodeId={id} reviews={data.paperReviews} variant="fullscreen" readOnly={!canMutate} />
          ) : null}
          {Array.isArray(data.analysisCharts) && data.analysisCharts.length > 0 ? (
            <AnalysisChartList ownerId={`${id}:fullscreen`} nodeId={id} charts={data.analysisCharts} variant="fullscreen" />
          ) : null}
          {data.record ? <EvidenceSpecimen record={data.record} variant="compact" answerNodeId={id} /> : null}
        </div>
      </CardFullscreenModal>
    </div>
  );
}
