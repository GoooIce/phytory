import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { ensureGuardedProvenanceEdge } from '../lib/phytory-draft-spawn.ts';
import { writeClipboardText } from '../lib/browser-compat.ts';
import { classifyTurnError, getCanvasCopy } from '../lib/canvas-i18n.ts';
import { getWorkItemCardCopy } from '../lib/canvas-specialty-i18n.ts';
import { Icon } from './icons.tsx';
import { preferredScrollBehavior, resolveTablistArrowTarget, shouldDismissInspectorOnEscape } from '../lib/a11y.ts';
import { InspectorPanel } from '../evidence/InspectorPanel.tsx';
import { CanvasExecutionPanel } from './CanvasExecutionPanel.tsx';
import { EvidenceSpecimen } from '../evidence/EvidenceSpecimen.tsx';
import { AnalysisChartList } from '../figures/AnalysisChartSurface.tsx';
import { AnalysisChartSummaryBar } from '../figures/AnalysisChartSummaryBar.tsx';
import {
  analysisChartStableKey,
  analysisChartTitle,
  extractChartsToCanvasViewer,
  extractSingleChartToCanvasNode,
  findChartViewerNode,
  findSingleChartExcerptNode,
  readAnswerChartExcerpt,
} from '../lib/figures/chart-node-projection.ts';
import { LiteratureAuditList, PeerReviewChecklistList } from '../academic/AcademicCardSurface.tsx';
import { ArtifactPathChips } from '../academic/ArtifactPathChips.tsx';
import { DraftPerspectiveForkBar } from '../academic/DraftPerspectiveForkBar.tsx';
import { RevisionInvarianceBanner } from '../academic/RevisionInvarianceBanner.tsx';
import { openBranchDraft } from '../lib/canvas-draft-store.ts';
import { SafeMarkdownView, type MarkdownCitationContext } from './materials/SafeMarkdownView.tsx';
import { ResearchAnswerExcerpt } from './ResearchAnswerExcerpt.tsx';
import { navigateInlineCitation } from './InlineCitationText.tsx';
import { shortModelDisplayName } from '../lib/execution-channel.ts';
import { filterStandaloneAcademicArtifacts } from '../lib/academic/contracts.ts';
import {
  emitOpenCardFullscreen,
  nodeSupportsCardFullscreenModal,
  resolveDrawerNodeIdentity,
} from '../lib/drawer-shell-sync.ts';
import {
  cancelDshTurn,
  getLiveSessionQaState,
  getRunningTurnTrail,
  reopenFailedDshDraft,
  sendDshTurn,
  subscribeLiveSessionQaState,
  subscribeRunningTurnTrail,
  syncDshTurnFromSession,
} from '../lib/canvas-turn/index.ts';
import { useCanvasExecutions, executionKey } from '../lib/canvas-turn/index.ts';
import type { RejectedExplorationState, WorkbenchNode } from '../lib/model.ts';
import {
  openComparativeReplayDraft,
  setNodeRejectedExploration,
} from '../lib/canvas-draft-store.ts';
import { resolveNodeActionCapabilities, type NodeActionCapabilities } from '../lib/node-action-policy.ts';
import {
  continueNodeInSessionMode,
  replayNodeViewInSessionMode,
  resolveNodeReplayContext,
} from '../lib/session-canvas-handoff.ts';
import {
  EMPTY_WORKSPACE_STAGE_SLICE,
  stageWorkspaceKey,
  useSessionStageStore,
} from '../lib/session-stage-store.ts';
import type { CanvasReplayContext } from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { PhytoryRouterCard } from './PhytoryRouterCard.tsx';
import { SessionQaDrawerHistory } from './InlineSessionQaCard.tsx';
import { SmartZoneBadge } from './SmartZoneBadge.tsx';
import { DeliveryBriefDrawerPanel } from './PhytoryReviewDeliveryPanel.tsx';
import { CanvasComposedViewControls } from './CanvasComposedViewControls.tsx';
import { ComposedSurface } from './CanvasComposedViewCard.tsx';
import { canvasViewNodeId, canvasViewRequest, savedCanvasView } from '../lib/canvas-composed-view.ts';
import { inheritedCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
import { SessionToSpecInlineTrigger } from './PhytorySpecHandoffPanel.tsx';
import { DiagnosticLoopCard } from './nodes/DiagnosticLoopCard.tsx';
import { resolveWorkItemStatusBadge } from './nodes/WorkItemNodeCard.tsx';
import {
  buildSourceHighlightFromExcerpt,
  formatSourceExcerptAnchorLabel,
  isImageExcerptKind,
  readSourceExcerptProvenance,
} from '../lib/research-excerpt.ts';
import { beginSessionCopyVisit } from '../lib/session-copies.ts';
import { removeSessionCopyTurn } from '../lib/session-copy-runtime.ts';
import { createHandoffPacketApi, requestWaitWhat } from '../lib/phytory-handoff-client.ts';
import { workItemNodeId } from '../lib/phytory-projection.ts';
import { createPhytoryDiagnosticLoop } from '../lib/phytory-diagnostics-client.ts';
import { usePhytoryCollabUi } from '../lib/phytory-collab-ui-store.ts';
import { TurnProvenancePanel } from './TurnProvenancePanel.tsx';
import { useCarriedSessionAncestors, useNodePremiseDrift } from './CanvasSemanticContexts.tsx';
import type { NodePremiseDriftReport } from '../lib/premise-drift.ts';
import { sliceMarkdownForCardView } from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';

export type RightDrawerTab = 'content' | 'qa' | 'delivery' | 'charts' | 'literature' | 'review' | 'evidence' | 'execution';

interface DrawerTabAvailability {
  hasQa: boolean;
  hasDelivery: boolean;
  hasCharts: boolean;
  hasLiteratureAudits: boolean;
  hasPaperReviews: boolean;
  hasEvidence: boolean;
  hasExecution: boolean;
}

function resolveDrawerTab(
  requestedTab: RightDrawerTab,
  available: DrawerTabAvailability,
): RightDrawerTab {
  if (requestedTab === 'qa' && available.hasQa) return 'qa';
  if (requestedTab === 'delivery' && available.hasDelivery) return 'delivery';
  if (requestedTab === 'charts' && available.hasCharts) return 'charts';
  if (requestedTab === 'literature' && available.hasLiteratureAudits) return 'literature';
  if (requestedTab === 'review' && available.hasPaperReviews) return 'review';
  if (requestedTab === 'evidence' && available.hasEvidence) return 'evidence';
  if (requestedTab === 'execution' && available.hasExecution) return 'execution';
  if (available.hasDelivery && requestedTab === 'content') return 'delivery';
  return 'content';
}

export function CanvasRightDrawer({
  node,
  initialTab = 'content',
  focusSection,
  focusAnchorId,
  focusAnchorNonce,
  width = 380,
  overlay = false,
  pinned = false,
  onTogglePin,
  onWidthChange,
  onToggleExpand,
  onClose,
  onReturnRequest,
}: {
  node: WorkbenchNode;
  initialTab?: RightDrawerTab;
  focusSection?: 'premise-drift';
  focusAnchorId?: string;
  focusAnchorNonce?: number;
  width?: number;
  overlay?: boolean;
  pinned?: boolean;
  onTogglePin?: () => void;
  onWidthChange?: (width: number) => void;
  onToggleExpand?: () => void;
  onClose: () => void;
  onReturnRequest?: (nodeId: string) => void;
}) {
  const expanded = width >= 560;
  const [resizing, setResizing] = useState(false);
  const drawerAsideRef = useRef<HTMLElement>(null);
  const driftSectionRef = useRef<HTMLElement>(null);
  const drawerBodyRef = useRef<HTMLDivElement>(null);
  const projectId = useWorkbench(state => state.projectId);
  const nodes = useWorkbench(state => state.nodes);
  const readOnly = useWorkbench(state => state.readOnly);
  const recordPresentation = useWorkbench(state => state.recordPresentation);
  const switchingProject = useWorkbench(state => state.switchingProject);
  const projectRecovery = useWorkbench(state => state.projectRecovery);
  const tutorialActive = useWorkbench(state => state.tutorialActive);
  const locale = useWorkbench(state => state.locale);
  const copy = useMemo(() => getCanvasCopy(locale), [locale]);
  const [copiedAnswer, setCopiedAnswer] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);
  useEffect(() => {
    setCopiedAnswer(false);
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
  }, [node.id]);
  useEffect(() => () => {
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
  }, []);
  const notify = useWorkbench(state => state.notify);
  const focusNode = useWorkbench(state => state.focusNode);
  const select = useWorkbench(state => state.select);
  const openSourceReader = useWorkbench(state => state.openSourceReader);
  const views = useCanvasExecutions(state => state.views);
  const isChartExcerptNode = readAnswerChartExcerpt(node.data.researchExcerpt) !== null;
  const linkedViewerNode = !isChartExcerptNode ? findChartViewerNode(nodes, node.id) : undefined;
  const [cancelling, setCancelling] = useState(false);
  const toolTrail = useSyncExternalStore(
    subscribeRunningTurnTrail,
    () => getRunningTurnTrail(node.id),
    () => [],
  );
  const isThoughtDetailNode = node.data.kind === 'thought' && !node.data.workItemProjection && node.data.canvasResearchView === undefined;
  const requestAnchorNode = useMemo(
    () => (node.data.canvasAnswer?.requestNodeId
      ? nodes.find(item => item.id === node.data.canvasAnswer?.requestNodeId)
      : undefined),
    [node.data.canvasAnswer?.requestNodeId, nodes],
  );
  const effectiveProvenance = node.data.turnProvenance ?? requestAnchorNode?.data.turnProvenance;
  const effectiveToolReadReceipt = node.data.toolReadReceipt ?? requestAnchorNode?.data.toolReadReceipt;
  const carriedAncestors = useCarriedSessionAncestors(isThoughtDetailNode ? node.id : null);
  const answerCitationContext = useMemo<MarkdownCitationContext | undefined>(() => {
    if (!isThoughtDetailNode) return undefined;
    const isStreaming = node.data.dshTurnState === 'running' || node.data.dshTurnState === 'waiting';
    return {
      provenance: effectiveProvenance,
      toolReadReceipt: effectiveToolReadReceipt,
      carriedAncestorReceipts: carriedAncestors.receipts,
      carriedAncestorProvenances: carriedAncestors.provenances,
      nodes,
      isStreaming,
      onSelectCitation: (citation) => {
        navigateInlineCitation(citation, { notify, provenance: effectiveProvenance });
      },
    };
  }, [isThoughtDetailNode, node.data.dshTurnState, effectiveProvenance, effectiveToolReadReceipt, carriedAncestors, nodes, notify]);

  const liveQaState = useSyncExternalStore(
    subscribeLiveSessionQaState,
    () => getLiveSessionQaState(node.id),
    () => null,
  );
  const qaRounds = liveQaState?.rounds && liveQaState.rounds.length > 0
    ? liveQaState.rounds
    : (node.data.sessionQaRounds ?? []);
  const hasQa = qaRounds.length > 0;
  const hasDelivery = Boolean(
    node.data.phytoryPinnedArtifact?.category === 'deliveries'
    || (typeof node.data.phytoryPinnedArtifactPath === 'string' && node.data.phytoryPinnedArtifactPath.includes('/deliveries/'))
    || node.data.workItemProjection?.linkedArtifacts.some((a) => a.category === 'deliveries'),
  );
  const phytoryWorkspaceId = useWorkbench(state => state.phytoryWorkspaceId);
  const effectiveWorkspaceId = phytoryWorkspaceId ?? node.data.questionDraft?.workspaceId ?? null;
  const hasCharts = Array.isArray(node.data.analysisCharts) && node.data.analysisCharts.length > 0;
  const hasLiteratureAudits = Array.isArray(node.data.literatureAudits) && node.data.literatureAudits.length > 0;
  const hasPaperReviews = Array.isArray(node.data.paperReviews) && node.data.paperReviews.length > 0;
  const isNativeDshNode = Boolean(node.data.dshTurnState && node.data.dshTurnState !== 'draft');
  const hasEvidence = Boolean(node.data.record || node.data.validationRecord);
  const hasExecution = Boolean((node.data.questionDraft && !isNativeDshNode) || node.data.canvasExecution);
  const standaloneArtifacts = useMemo(() => filterStandaloneAcademicArtifacts(node.data), [node.data]);
  const premiseDrift = useNodePremiseDrift(node.id);
  const view = projectId ? views[executionKey(projectId, node.id)] : undefined;
  const identity = useMemo(() => resolveDrawerNodeIdentity(node, locale), [node, locale]);
  const supportsCardFullscreen = useMemo(() => nodeSupportsCardFullscreenModal(node), [node]);
  const replayContext = useMemo(
    () => resolveNodeReplayContext(node, effectiveWorkspaceId),
    [node, effectiveWorkspaceId],
  );
  const replayWorkspaceId = replayContext?.workspaceId ?? null;
  const replayWsKey = stageWorkspaceKey(replayWorkspaceId ?? effectiveWorkspaceId);
  const replayStageSlice = useSessionStageStore((state) => state.byWorkspace[replayWsKey] ?? EMPTY_WORKSPACE_STAGE_SLICE);

  // Lightweight read-only Analysis Index fingerprint probe on mount / workspace change
  // so cold Canvas opens and post-rebuild opens reflect live index diffs without mutating state.
  useEffect(() => {
    if (typeof window === 'undefined' || readOnly || node.data.archived || !replayWorkspaceId) return;
    void useSessionStageStore.getState().probeWorkspaceStageIndex(replayWorkspaceId, {
      forceRefresh: true,
    });
  }, [readOnly, node.data.archived, node.id, replayWorkspaceId]);
  const currentWorkspaceIndexFingerprint = useMemo(() => {
    if (!replayContext) return null;
    const cardMatch = replayContext.reportId
      ? replayStageSlice.cards.find((card) => card.id === replayContext.reportId)
      : undefined;
    if (cardMatch?.analysisIndexId) {
      const idxMatch = replayStageSlice.analysisIndexes.find((idx) => idx.id === cardMatch.analysisIndexId);
      if (idxMatch?.effectiveFingerprint) return idxMatch.effectiveFingerprint;
    }
    return replayStageSlice.analysisIndexFingerprint
      ?? replayStageSlice.analysisIndexes[0]?.effectiveFingerprint
      ?? cardMatch?.analysisIndexFingerprint
      ?? null;
  }, [replayContext, replayStageSlice]);
  const capabilities = useMemo(
    () => resolveNodeActionCapabilities(node, {
      readOnly,
      recordPresentation,
      switchingProject,
      projectRecovery,
      tutorialActive,
      projectId,
      workspaceId: effectiveWorkspaceId,
      hasLinkedChartViewer: Boolean(linkedViewerNode),
    }),
    [node, readOnly, recordPresentation, switchingProject, projectRecovery, tutorialActive, projectId, effectiveWorkspaceId, linkedViewerNode],
  );

  const [tab, setTab] = useState<RightDrawerTab>(() => resolveDrawerTab(initialTab, {
    hasQa,
    hasDelivery,
    hasCharts,
    hasLiteratureAudits,
    hasPaperReviews,
    hasEvidence,
    hasExecution,
  }));

  useEffect(() => {
    setTab(resolveDrawerTab(initialTab, {
      hasQa,
      hasDelivery,
      hasCharts,
      hasLiteratureAudits,
      hasPaperReviews,
      hasEvidence,
      hasExecution,
    }));
  }, [node.id, initialTab, hasQa, hasDelivery, hasCharts, hasLiteratureAudits, hasPaperReviews, hasEvidence, hasExecution]);

  const cardAnchorMap = useMemo<ReadonlyMap<number, string> | undefined>(() => {
    if (!isThoughtDetailNode || !node.data.response) return undefined;
    const sliced = sliceMarkdownForCardView(node.data.response);
    if (sliced.blocks.length === 0) return undefined;
    const map = new Map<number, string>();
    for (const block of sliced.blocks) {
      if (!map.has(block.anchorMatch.blockIndex)) {
        map.set(block.anchorMatch.blockIndex, block.anchorId);
      }
    }
    return map.size > 0 ? map : undefined;
  }, [isThoughtDetailNode, node.data.response]);

  useEffect(() => {
    if (focusSection === 'premise-drift' && driftSectionRef.current) {
      driftSectionRef.current.scrollIntoView?.({ block: 'nearest' });
    }
  }, [focusSection, node.id, premiseDrift.drifted]);

  useEffect(() => {
    if (!focusAnchorId || tab !== 'content') return;
    const container = drawerBodyRef.current;
    if (!container) return;
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(focusAnchorId)
      : focusAnchorId.replace(/["\\]/g, '\\$&');
    const target = container.querySelector<HTMLElement>(`[data-card-anchor="${escaped}"]`);
    target?.scrollIntoView?.({ behavior: preferredScrollBehavior(), block: 'center' });
  }, [focusAnchorId, focusAnchorNonce, node.id, tab]);

  // Escape closes CanvasRightDrawer across all viewports (yielding to IME, inputs, modals, and topmost overlays).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const rootNode = drawerAsideRef.current?.getRootNode();
      const queryRoot = rootNode && 'querySelector' in rootNode
        ? (rootNode as ShadowRoot | Document)
        : null;
      const modalState = useWorkbench.getState();
      const hasOpenOverlay = modalState.menu !== null
        || modalState.deleteBoundaryConfirm !== null
        || modalState.workItemDeleteConfirm !== null
        || modalState.promotionPrompt !== null
        || modalState.triageCreatePromptOpen
        || modalState.confirmRequest !== null
        || usePhytoryCollabUi.getState().wizardTarget !== null;
      if (!shouldDismissInspectorOnEscape(event, queryRoot, { hasOpenOverlay })) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const visibleDrawerTabs: RightDrawerTab[] = ['content'];
  if (hasQa) visibleDrawerTabs.push('qa');
  if (hasDelivery) visibleDrawerTabs.push('delivery');
  if (hasCharts) visibleDrawerTabs.push('charts');
  if (hasLiteratureAudits) visibleDrawerTabs.push('literature');
  if (hasPaperReviews) visibleDrawerTabs.push('review');
  if (hasEvidence) visibleDrawerTabs.push('evidence');
  if (hasExecution) visibleDrawerTabs.push('execution');

  const handleDrawerTabKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const currentId = (event.target as HTMLElement).dataset.drawerTab as RightDrawerTab | undefined;
    const currentIndex = currentId ? visibleDrawerTabs.indexOf(currentId) : -1;
    const nextIndex = resolveTablistArrowTarget(event.key, currentIndex, visibleDrawerTabs.length);
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = visibleDrawerTabs[nextIndex];
    setTab(nextTab);
    const nextBtn = event.currentTarget.querySelector<HTMLButtonElement>(`[data-drawer-tab="${nextTab}"]`);
    nextBtn?.focus();
    nextBtn?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  };

  return (
    <aside
      ref={drawerAsideRef}
      className={`wb-right-drawer nodrag nopan${expanded ? ' is-expanded' : ''}${resizing ? ' is-resizing' : ''}${overlay ? ' is-overlay' : ''}`}
      data-canvas-right-drawer=""
      data-drawer-node={node.id}
      data-drawer-expanded={expanded ? 'true' : 'false'}
      data-drawer-overlay={overlay ? 'true' : 'false'}
      style={overlay ? undefined : { flexBasis: width, width }}
      aria-label={copy.drawer.aria}
    >
      {onWidthChange && !overlay ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={copy.drawer.resizerAria}
          aria-valuemin={340}
          aria-valuemax={960}
          aria-valuenow={Math.round(width)}
          tabIndex={0}
          className="wb-right-drawer-resizer"
          data-drawer-resizer=""
          title={copy.drawer.resizerTitle}
          onDoubleClick={() => onToggleExpand?.()}
          onKeyDown={event => {
            if (event.key === 'ArrowLeft') {
              event.preventDefault();
              onWidthChange(width + 48);
            } else if (event.key === 'ArrowRight') {
              event.preventDefault();
              onWidthChange(width - 48);
            } else if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onToggleExpand?.();
            }
          }}
          onPointerDown={event => {
            event.preventDefault();
            event.stopPropagation();
            const startX = event.clientX;
            const startWidth = width;
            setResizing(true);
            const onMove = (moveEvent: PointerEvent) => {
              onWidthChange(startWidth + (startX - moveEvent.clientX));
            };
            const onUp = () => {
              setResizing(false);
              window.removeEventListener('pointermove', onMove);
              window.removeEventListener('pointerup', onUp);
              window.removeEventListener('pointercancel', onUp);
            };
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
            window.addEventListener('pointercancel', onUp);
          }}
        />
      ) : null}
      <header className="wb-right-drawer-head">
        <div className="wb-right-drawer-identity">
          <span className="wb-drawer-kind-badge" data-drawer-node-kind={identity.kindTone}>
            {identity.kindLabel}
          </span>
          <strong className="wb-drawer-head-title" data-drawer-node-title="" title={identity.title}>
            {identity.title}
          </strong>
          <SmartZoneBadge tokens={node.data.tokenCount} />
          <button
            type="button"
            className="wb-toolbar-btn wb-right-drawer-close-btn"
            data-drawer-close=""
            aria-label={copy.drawer.closeAria}
            onClick={onClose}
          >
            {copy.drawer.close}
          </button>
        </div>
        <div className="wb-right-drawer-actions">
          {onTogglePin ? (
            <button
              type="button"
              className={`wb-toolbar-btn${pinned ? ' wb-toolbar-btn--primary is-pinned' : ''}`}
              data-drawer-pin=""
              aria-pressed={pinned}
              title={pinned ? copy.drawer.unpinTitle : copy.drawer.pinTitle}
              onClick={onTogglePin}
            >
              {pinned ? copy.drawer.pinned : copy.drawer.pin}
            </button>
          ) : null}
          {capabilities.canOpenFullscreen && supportsCardFullscreen ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-drawer-fullscreen=""
              title={copy.drawer.fullscreenTitle}
              onClick={(event) => {
                emitOpenCardFullscreen(node.id, { returnFocusEl: event.currentTarget });
              }}
            >
              {copy.drawer.fullscreen}
            </button>
          ) : null}
          {onToggleExpand && !overlay ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-drawer-expand=""
              aria-expanded={expanded}
              title={expanded ? copy.drawer.narrowTitle : copy.drawer.widenTitle}
              onClick={onToggleExpand}
            >
              {expanded ? copy.drawer.narrow : copy.drawer.widen}
            </button>
          ) : null}
          {capabilities.canContinueInSessionMode ? (
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-drawer-continue-in-session=""
              onClick={() => { continueNodeInSessionMode(node.id); }}
            >
              {copy.drawer.continueInSession}
            </button>
          ) : null}
        </div>
      </header>
      {visibleDrawerTabs.length > 1 ? (
        <nav
          className="wb-right-drawer-tabs"
          role="tablist"
          aria-label={copy.drawer.tabsAria}
          onKeyDown={handleDrawerTabKeyDown}
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'content'}
            tabIndex={tab === 'content' ? 0 : -1}
            className={`wb-right-drawer-tab${tab === 'content' ? ' is-active' : ''}`}
            data-drawer-tab="content"
            onClick={() => setTab('content')}
          >
            {copy.drawer.tabContent}
          </button>
          {hasQa ? (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'qa'}
              tabIndex={tab === 'qa' ? 0 : -1}
              className={`wb-right-drawer-tab${tab === 'qa' ? ' is-active' : ''}`}
              data-drawer-tab="qa"
              onClick={() => setTab('qa')}
            >
              {copy.drawer.tabQa(qaRounds.length)}
            </button>
          ) : null}
          {hasDelivery ? (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'delivery'}
              tabIndex={tab === 'delivery' ? 0 : -1}
              className={`wb-right-drawer-tab${tab === 'delivery' ? ' is-active' : ''}`}
              data-drawer-tab="delivery"
              onClick={() => setTab('delivery')}
            >
              {copy.drawer.tabDelivery}
            </button>
          ) : null}
          {hasCharts ? (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'charts'}
              tabIndex={tab === 'charts' ? 0 : -1}
              className={`wb-right-drawer-tab${tab === 'charts' ? ' is-active' : ''}`}
              data-drawer-tab="charts"
              onClick={() => setTab('charts')}
            >
              {copy.drawer.tabCharts(node.data.analysisCharts!.length)}
            </button>
          ) : null}
          {hasLiteratureAudits ? (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'literature'}
              tabIndex={tab === 'literature' ? 0 : -1}
              className={`wb-right-drawer-tab${tab === 'literature' ? ' is-active' : ''}`}
              data-drawer-tab="literature"
              onClick={() => setTab('literature')}
            >
              {copy.drawer.tabLiterature(node.data.literatureAudits!.length)}
            </button>
          ) : null}
          {hasPaperReviews ? (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'review'}
              tabIndex={tab === 'review' ? 0 : -1}
              className={`wb-right-drawer-tab${tab === 'review' ? ' is-active' : ''}`}
              data-drawer-tab="review"
              onClick={() => setTab('review')}
            >
              {copy.drawer.tabReview(node.data.paperReviews!.length)}
            </button>
          ) : null}
          {hasEvidence ? (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'evidence'}
              tabIndex={tab === 'evidence' ? 0 : -1}
              className={`wb-right-drawer-tab${tab === 'evidence' ? ' is-active' : ''}`}
              data-drawer-tab="evidence"
              onClick={() => setTab('evidence')}
            >
              {copy.drawer.tabEvidence}
            </button>
          ) : null}
          {hasExecution ? (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'execution'}
              tabIndex={tab === 'execution' ? 0 : -1}
              className={`wb-right-drawer-tab${tab === 'execution' ? ' is-active' : ''}`}
              data-drawer-tab="execution"
              onClick={() => setTab('execution')}
            >
              {copy.drawer.tabExecution(Boolean(view?.host?.interaction?.answerable))}
            </button>
          ) : null}
        </nav>
      ) : null}
      <div ref={drawerBodyRef} className="wb-right-drawer-body">
        {tab === 'qa' && hasQa ? (
          <SessionQaDrawerHistory rounds={qaRounds} />
        ) : tab === 'delivery' && hasDelivery ? (
          <DeliveryBriefDrawerPanel
            node={node}
            workspaceId={effectiveWorkspaceId}
            readOnly={!capabilities.canMutateNode}
          />
        ) : tab === 'charts' && hasCharts ? (
          <>
            {linkedViewerNode && capabilities.canLocateLinkedChartViewer ? (
              <div className="wb-drawer-charts-bar">
                <span style={{ fontSize: 12, color: 'var(--color-ink-muted)' }}>
                  {copy.drawer.chartsTotalExtracted(node.data.analysisCharts!.length)}
                </span>
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-drawer-locate-viewer-btn=""
                  onClick={() => {
                    select(linkedViewerNode.id);
                    focusNode(linkedViewerNode.id);
                  }}
                >
                  {copy.drawer.locateChartViewer}
                </button>
              </div>
            ) : !linkedViewerNode && capabilities.canExtractCharts ? (
              <div className="wb-drawer-charts-bar">
                <span style={{ fontSize: 12, color: 'var(--color-ink-muted)' }}>
                  {copy.drawer.chartsTotal(node.data.analysisCharts!.length)}
                </span>
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-drawer-extract-viewer-btn=""
                  onClick={() => {
                    const res = extractChartsToCanvasViewer(node.id);
                    if (res) {
                      notify(
                        'success',
                        locale === 'en'
                          ? (res.created ? 'Extracted all charts into a canvas viewer' : 'Focused canvas chart viewer')
                          : (res.created ? '已将全部图表引出为画布查看器' : '已定位画布图表查看器'),
                      );
                    }
                  }}
                >
                  {copy.drawer.extractChartViewer}
                </button>
              </div>
            ) : null}
            <AnalysisChartList
              ownerId={`${node.id}:drawer`}
              nodeId={node.id}
              charts={node.data.analysisCharts!}
              variant="drawer"
              {...(capabilities.canExtractCharts ? {
                onExtractChart: (index: number) => {
                  const res = extractSingleChartToCanvasNode(node.id, index);
                  if (res) {
                    const chartTitle = analysisChartTitle(node.data.analysisCharts![index], index);
                    notify(
                      'success',
                      locale === 'en'
                        ? (res.created ? `Extracted chart node: ${chartTitle}` : `Focused chart node: ${chartTitle}`)
                        : (res.created ? `已摘出图表节点：${chartTitle}` : `已定位图表节点：${chartTitle}`),
                    );
                  }
                },
                isChartExtracted: (index: number) => Boolean(
                  findSingleChartExcerptNode(
                    nodes,
                    node.id,
                    analysisChartStableKey(node.data.analysisCharts![index], index),
                  ),
                ),
              } : {})}
            />
          </>
        ) : tab === 'literature' && hasLiteratureAudits ? (
          <LiteratureAuditList nodeId={node.id} audits={node.data.literatureAudits!} variant="drawer" readOnly={!capabilities.canMutateNode} />
        ) : tab === 'review' && hasPaperReviews ? (
          <PeerReviewChecklistList nodeId={node.id} reviews={node.data.paperReviews!} variant="drawer" readOnly={!capabilities.canMutateNode} />
        ) : tab === 'evidence' && hasEvidence ? (
          <InspectorPanel onClose={onClose} onReturnRequest={onReturnRequest} readOnly={!capabilities.canMutateNode} />
        ) : tab === 'execution' && hasExecution ? (
          <CanvasExecutionPanel readOnly={!capabilities.canMutateNode} />
        ) : (
          <div style={{ display: 'grid', gap: 12, minWidth: 0 }}>
            {replayContext ? (
              <SnapshotReplayDrawerSection
                node={node}
                replayContext={replayContext}
                currentIndexFingerprint={currentWorkspaceIndexFingerprint}
                canReplay={capabilities.canReplayNodeViewInSessionMode}
                notify={notify}
              />
            ) : null}
            {(() => {
              if (node.data.canvasResearchView === undefined) return null;
              const savedComposed = savedCanvasView(node.data.canvasResearchView);
              const latestReceipt = savedComposed?.declarations.at(-1);
              const isStaticView = Boolean(savedComposed && latestReceipt && savedComposed.mode === 'static');
              const composedAvailable = Boolean(savedComposed && latestReceipt && (
                isStaticView
                || (node.id === canvasViewNodeId(savedComposed.ownerNodeId, savedComposed.viewId)
                  && savedComposed.projectId === projectId
                  && canvasViewRequest(nodes, savedComposed.projectId, latestReceipt))
              ));
              return (
                <>
                  {savedComposed && capabilities.canEditComposedView ? (
                    <CanvasComposedViewControls nodeId={node.id} view={savedComposed} node={node} />
                  ) : null}
                  <section className="wb-drawer-typed-section wb-drawer-composed-preview" data-drawer-composed-preview="">
                    <div className="wb-drawer-section-title" style={{ margin: 0 }}>{copy.drawer.composedPreview}</div>
                    {composedAvailable && savedComposed && latestReceipt ? (
                      <div className="wb-drawer-composed-surface">
                        <ComposedSurface view={savedComposed} receipt={latestReceipt} cardArchived={node.data.archived} />
                      </div>
                    ) : (
                      <p role="status" className="wb-drawer-empty-caption">{copy.drawer.composedUnavailable}</p>
                    )}
                  </section>
                </>
              );
            })()}
            {node.data.revisionInvarianceCheck ? (
              <RevisionInvarianceBanner nodeId={node.id} check={node.data.revisionInvarianceCheck} variant="drawer" readOnly={!capabilities.canMutateNode} />
            ) : null}
            {isThoughtDetailNode && node.data.question ? (
              <section style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-ink-muted)', marginBottom: 4 }}>{copy.drawer.question}</div>
                <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 13.5, color: 'var(--color-ink)' }}>{node.data.question}</div>
              </section>
            ) : null}
            {node.data.kind === 'note' && !node.data.researchExcerpt ? (
              <StickyNoteDrawerSection node={node} locale={locale} />
            ) : null}
            {node.data.kind === 'note' && Boolean(node.data.researchExcerpt) && !isChartExcerptNode ? (
              <SourceExcerptDrawerSection
                node={node}
                nodes={nodes}
                locale={locale}
                focusNode={focusNode}
                select={select}
                openSourceReader={openSourceReader}
              />
            ) : null}
            {node.data.kind === 'link' ? (
              <LinkDrawerSection node={node} locale={locale} />
            ) : null}
            {node.data.kind === 'frame' ? (
              <FrameDrawerSection node={node} fallbackTitle={identity.title} locale={locale} />
            ) : null}
            {hasCharts && !isChartExcerptNode ? (
              <AnalysisChartSummaryBar
                nodeId={node.id}
                charts={node.data.analysisCharts!}
                readOnly={!capabilities.canMutateNode}
                onOpenDrawer={() => setTab('charts')}
              />
            ) : hasCharts ? (
              <AnalysisChartList ownerId={`${node.id}:drawer-inline`} nodeId={node.id} charts={node.data.analysisCharts!} variant="drawer" />
            ) : null}
            {hasLiteratureAudits ? (
              <LiteratureAuditList
                nodeId={node.id}
                audits={node.data.literatureAudits!}
                variant="compact"
                readOnly={!capabilities.canMutateNode}
                onOpenDrawer={() => setTab('literature')}
              />
            ) : null}
            {hasPaperReviews ? (
              <PeerReviewChecklistList
                nodeId={node.id}
                reviews={node.data.paperReviews!}
                variant="compact"
                readOnly={!capabilities.canMutateNode}
                onOpenDrawer={() => setTab('review')}
              />
            ) : null}
            {node.data.record ? (
              <EvidenceSpecimen record={node.data.record} variant="full" answerNodeId={node.id} />
            ) : null}
            {node.data.dshTurnState === 'running' || node.data.dshTurnState === 'waiting' ? (
              <section
                role="status"
                data-drawer-dsh-running=""
                className="wb-drawer-running-box"
              >
                <div className="wb-drawer-running-head">
                  <strong className="wb-drawer-running-title">{node.data.dshTurnState === 'waiting' ? copy.drawer.waitingTitle : copy.drawer.runningTitle}</strong>
                  {node.data.dshModel ? <span className="wb-drawer-meta-muted wb-drawer-running-model">{shortModelDisplayName(node.data.dshModel, locale)}</span> : null}
                </div>
                <div>{node.data.summary || copy.drawer.runningFallback}</div>
                {toolTrail.length > 0 ? (
                  <details className="wb-dsh-trail" data-drawer-dsh-trail="" open>
                    <summary>{copy.drawer.toolTrailSummary(toolTrail.length)}</summary>
                    <ol className="wb-dsh-trail-list">
                      {toolTrail.map(item => (
                        <li key={`${item.seq}-${item.tool}`} className={`wb-dsh-trail-item is-${item.status}`}>
                          <span className="wb-dsh-trail-step">#{item.step}</span>
                          <code className="wb-dsh-trail-tool">{item.tool}</code>
                          {item.detail ? <span className="wb-dsh-trail-detail">{item.detail}</span> : null}
                          <span className="wb-dsh-trail-state">{item.status === 'running' ? copy.drawer.toolRunning : copy.drawer.toolDone}</span>
                        </li>
                      ))}
                    </ol>
                  </details>
                ) : null}
                {node.data.dshSessionId && (capabilities.canSyncDshTurn || capabilities.canCancelDshTurn) ? (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {capabilities.canSyncDshTurn ? (
                      <button
                        type="button"
                        className="wb-toolbar-btn"
                        data-drawer-dsh-sync=""
                        onClick={() => { void syncDshTurnFromSession(node.id); }}
                      >
                        {copy.drawer.syncProgress}
                      </button>
                    ) : null}
                    {capabilities.canCancelDshTurn ? (
                      <button
                        type="button"
                        className="wb-toolbar-btn wb-toolbar-btn--danger"
                        data-drawer-dsh-cancel=""
                        disabled={cancelling}
                        onClick={() => {
                          setCancelling(true);
                          void cancelDshTurn(node.id)
                            .then(res => {
                              if (res.ok) notify('info', locale === 'en' ? 'Sent stop generation request' : '已发送停止生成请求');
                              else notify('error', res.error || (locale === 'en' ? 'Failed to stop generation' : '停止生成失败'));
                            })
                            .finally(() => setCancelling(false));
                        }}
                      >
                        {cancelling ? copy.drawer.stopping : copy.drawer.stopGeneration}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </section>
            ) : null}
            {node.data.dshTurnState === 'error' && (node.data.dshTurnError || capabilities.canMutateNode) ? (() => {
              const classified = classifyTurnError(node.data.dshTurnError || copy.drawer.errorHeading, {
                locale,
                hasSessionId: Boolean(node.data.dshSessionId),
              });
              const showSync = Boolean(node.data.dshSessionId && capabilities.canSyncDshTurn);
              return (
                <section role="alert" className="wb-drawer-error-box" data-dsh-error-category={classified.category}>
                  <div>
                    <strong>{classified.headline}</strong>
                    {node.data.dshModel ? (
                      <span className="wb-drawer-meta-muted wb-drawer-error-model">
                        {copy.drawer.modelPrefix(shortModelDisplayName(node.data.dshModel, locale))}
                      </span>
                    ) : null}
                    <p className="wb-dsh-error-guidance">{classified.guidance}</p>
                    {classified.rawDetail ? (
                      <details className="wb-dsh-error-details" data-dsh-error-details="">
                        <summary>{classified.detailsSummary}</summary>
                        <pre className="wb-dsh-error-raw">{classified.rawDetail}</pre>
                      </details>
                    ) : null}
                  </div>
                  {capabilities.canMutateNode || showSync ? (
                    <div className="wb-drawer-btn-row">
                      {capabilities.canMutateNode ? (
                        node.data.dshSessionId ? (
                          <button
                            type="button"
                            className="wb-toolbar-btn wb-toolbar-btn--primary"
                            data-drawer-dsh-resume=""
                            title={copy.thought.resumeSessionTitle}
                            onClick={() => {
                              if (!capabilities.canMutateNode) return;
                              void sendDshTurn(
                                node.id,
                                '请基于当前会话已完成的工具调用与中间结果直接继续并给出完整结论，不要重复已经成功的耗时步骤。',
                                {
                                  preset: node.data.dshPreset,
                                  model: node.data.dshModel,
                                  reasoningEffort: node.data.dshReasoningEffort,
                                  resumeSessionId: node.data.dshSessionId,
                                  preserveQuestion: true,
                                },
                              ).catch(caught => notify('error', caught instanceof Error ? caught.message : String(caught)));
                            }}
                          >
                            {copy.thought.resumeSession}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="wb-toolbar-btn wb-toolbar-btn--primary"
                            data-drawer-dsh-retry=""
                            onClick={() => {
                              if (!capabilities.canMutateNode) return;
                              void sendDshTurn(node.id, node.data.question, {
                                preset: node.data.dshPreset,
                                model: node.data.dshModel,
                                reasoningEffort: node.data.dshReasoningEffort,
                              }).catch(caught => notify('error', caught instanceof Error ? caught.message : String(caught)));
                            }}
                          >
                            {copy.thought.retry}
                          </button>
                        )
                      ) : null}
                      {capabilities.canMutateNode ? (
                        <button
                          type="button"
                          className="wb-toolbar-btn"
                          data-drawer-dsh-edit-retry=""
                          onClick={() => {
                            if (!capabilities.canMutateNode) return;
                            reopenFailedDshDraft(node.id, { openChannelOverride: true });
                          }}
                        >
                          {copy.thought.editRetry}
                        </button>
                      ) : null}
                      {showSync ? (
                        <button
                          type="button"
                          className="wb-toolbar-btn"
                          data-drawer-dsh-sync=""
                          onClick={() => {
                            void syncDshTurnFromSession(node.id)
                              .then(status => {
                                if (status === 'completed') notify('success', locale === 'en' ? 'Synced latest completed result from session' : '已从会话同步最新完成结果');
                                else if (status === 'running') notify('info', locale === 'en' ? 'Session is still running; refreshed latest progress' : '会话仍在运行中，已刷新最新进度');
                                else if (status === 'missing') notify('error', locale === 'en' ? 'Could not find matching turn in session log' : '未在会话日志中找到对应回合');
                              })
                              .catch(caught => notify('error', caught instanceof Error ? caught.message : String(caught)));
                          }}
                        >
                          {copy.drawer.syncResult}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              );
            })() : null}
            {node.data.dshTurnState === 'cancelled' ? (
              <section role="status" className="wb-drawer-cancelled-box" data-drawer-dsh-cancelled="">
                <div>
                  <strong>{copy.drawer.cancelledHeading}</strong>
                  <p className="wb-dsh-error-guidance">{copy.drawer.cancelledGuidance}</p>
                </div>
                {capabilities.canMutateNode ? (
                  <div className="wb-drawer-btn-row">
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      data-drawer-dsh-edit-retry=""
                      onClick={() => {
                        if (!capabilities.canMutateNode) return;
                        reopenFailedDshDraft(node.id, { openChannelOverride: true });
                      }}
                    >
                      {copy.thought.editRetry}
                    </button>
                  </div>
                ) : null}
              </section>
            ) : null}
            {isThoughtDetailNode && premiseDrift.drifted ? (
              <PremiseDriftDrawerSection
                sectionRef={driftSectionRef}
                node={node}
                report={premiseDrift}
                canRerun={capabilities.canRerunFromPremiseDrift}
                locale={locale}
                focusNode={focusNode}
                select={select}
                notify={notify}
              />
            ) : null}
            {node.data.response ? (
              <section className="wb-drawer-body-section">
                <div className="wb-drawer-answer-head">
                  <div className="wb-drawer-section-title" style={{ margin: 0 }}>{copy.drawer.answer}</div>
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-drawer-copy-btn"
                    data-drawer-copy-response=""
                    onClick={() => {
                      void writeClipboardText(node.data.response)
                        .then(() => {
                          setCopiedAnswer(true);
                          notify('success', copy.drawer.copySuccess);
                          if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
                          copiedTimerRef.current = window.setTimeout(() => {
                            setCopiedAnswer(false);
                            copiedTimerRef.current = null;
                          }, 1800);
                        })
                        .catch(() => {
                          notify('error', copy.drawer.copyFailed);
                        });
                    }}
                  >
                    <Icon name={copiedAnswer ? 'check' : 'copy-clipboard'} size={13} />
                    <span>{copiedAnswer ? copy.drawer.copied : copy.drawer.copyAnswer}</span>
                  </button>
                </div>
                <div className="wb-drawer-markdown" data-drawer-markdown-response="">
                  <SafeMarkdownView
                    text={node.data.response}
                    citationContext={answerCitationContext}
                    cardAnchors={cardAnchorMap}
                    highlightedAnchorId={focusAnchorId ?? null}
                    generativeUi={{
                      mode: 'interactive',
                      isStreaming: node.data.dshTurnState === 'running',
                      readOnly: !capabilities.canMutateNode,
                      onIntent: (intent) => {
                        if (intent.type === 'prefill_followup' && capabilities.canMutateNode) {
                          try {
                            openBranchDraft(node.id, { initialGoal: intent.prompt });
                          } catch (err) {
                            notify('error', err instanceof Error ? err.message : String(err));
                          }
                        }
                      },
                    }}
                  />
                </div>
                {isThoughtDetailNode ? (
                  <ResearchAnswerExcerpt
                    sourceNodeId={node.id}
                    response={node.data.response}
                    readOnly={!capabilities.canMutateNode}
                  />
                ) : null}
              </section>
            ) : null}
            {Array.isArray(node.data.phytoryRouteCards) && node.data.phytoryRouteCards.length > 0 ? (
              node.data.phytoryRouteCards.map((routeCard, idx) => (
                <PhytoryRouterCard
                  key={`${node.id}:drawer-route:${idx}`}
                  nodeId={node.id}
                  card={routeCard}
                  variant="drawer"
                  readOnly={!capabilities.canMutateNode}
                />
              ))
            ) : null}
            <DraftPerspectiveForkBar
              nodeId={node.id}
              data={node.data}
              variant="drawer"
              readOnly={!capabilities.canMutateNode}
            />
            {standaloneArtifacts.length > 0 ? (
              <section>
                <div className="wb-drawer-section-title">{copy.drawer.workspaceArtifacts}</div>
                <ArtifactPathChips sourceNodeId={node.id} artifacts={standaloneArtifacts} variant="drawer" readOnly={!capabilities.canMutateNode} />
              </section>
            ) : null}
            {isThoughtDetailNode && node.data.rejectedExploration ? (
              <RejectedExplorationDrawerSection
                key={`${node.id}:${node.data.rejectedExploration.rejectedAt}:${node.data.rejectedExploration.reason ?? ''}`}
                nodeId={node.id}
                rejected={node.data.rejectedExploration}
                readOnly={!capabilities.canToggleRejectedExploration}
                locale={locale}
                notify={notify}
              />
            ) : null}
            {isThoughtDetailNode && node.data.importSessionId ? (
              <SessionCopyDrawerSection node={node} capabilities={capabilities} locale={locale} />
            ) : null}
            {isThoughtDetailNode ? (
              <TurnProvenancePanel node={node} />
            ) : null}
            {isThoughtDetailNode ? (
              <ThoughtDrawerActions node={node} capabilities={capabilities} locale={locale} notify={notify} />
            ) : null}
            {node.data.workItemProjection ? (
              <WorkItemDrawerPanel node={node} capabilities={capabilities} notify={notify} phytoryWorkspaceId={effectiveWorkspaceId} />
            ) : null}
          </div>
        )}
      </div>
    </aside>
  );
}

function shortReplayFingerprint(fp: string | null | undefined): string {
  if (!fp) return '';
  return fp.length <= 16 ? fp : `${fp.slice(0, 14)}…`;
}

function formatReplayFilterValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'object') {
    const rec = value as { min?: unknown; max?: unknown };
    if (rec.min !== undefined || rec.max !== undefined) {
      return `${rec.min ?? '−∞'}–${rec.max ?? '+∞'}`;
    }
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function formatReplayFiltersLine(filters: Record<string, unknown> | undefined): string {
  if (!filters) return '';
  return Object.entries(filters)
    .filter(([, val]) => val !== null && val !== undefined && val !== '')
    .slice(0, 6)
    .map(([key, val]) => `${key}=${formatReplayFilterValue(val)}`)
    .join(' · ');
}

function SnapshotReplayDrawerSection({
  node,
  replayContext,
  currentIndexFingerprint,
  canReplay,
  notify,
}: {
  node: WorkbenchNode;
  replayContext: CanvasReplayContext;
  currentIndexFingerprint: string | null;
  canReplay: boolean;
  notify: (tone: 'success' | 'info' | 'error', message: string) => void;
}) {
  const locale = useWorkbench((state) => state.locale);
  const en = locale === 'en';
  const copy = getCanvasCopy(locale).drawer;
  const sharedSummary = formatReplayFiltersLine(replayContext.sharedFilters);
  const cardSummary = formatReplayFiltersLine(replayContext.cardFilters);
  const snapshotFp = replayContext.analysisIndexFingerprint ?? null;
  const hasIndexDiff = Boolean(snapshotFp && currentIndexFingerprint && snapshotFp !== currentIndexFingerprint);

  return (
    <section
      className="wb-drawer-section wb-drawer-replay-box"
      data-drawer-replay-provenance={node.id}
      aria-label={copy.replayTitle}
    >
      <div className="wb-drawer-replay-head">
        <span className="wb-drawer-section-title" style={{ margin: 0 }}>{copy.replayTitle}</span>
        <span className="wb-pill wb-pill--frozen-snapshot">{copy.frozenSnapshot}</span>
      </div>

      <dl className="wb-drawer-replay-meta">
        <dt>{en ? 'Workspace' : '工作区'}</dt>
        <dd className="wb-tabular"><code>{replayContext.workspaceId}</code></dd>
        {replayContext.stageViewId ? (
          <>
            <dt>{en ? 'Active view' : '激活视角'}</dt>
            <dd className="wb-tabular"><code>{replayContext.stageViewId}</code></dd>
          </>
        ) : null}
        {replayContext.reportId ? (
          <>
            <dt>{en ? 'Source report' : '来源报表'}</dt>
            <dd className="wb-tabular"><code>{replayContext.reportId}</code></dd>
          </>
        ) : null}
        <dt>{en ? 'Shared filters' : '共享筛选'}</dt>
        <dd>{sharedSummary || (en ? 'No shared filters' : '无共享筛选')}</dd>
        {cardSummary ? (
          <>
            <dt>{en ? 'Card filters' : '单卡筛选'}</dt>
            <dd>{cardSummary}</dd>
          </>
        ) : null}
        {replayContext.focusedEntity ? (
          <>
            <dt>{en ? 'Focused entity' : '聚焦实体'}</dt>
            <dd>{replayContext.focusedEntity.label ?? `${replayContext.focusedEntity.key}=${replayContext.focusedEntity.value}`}</dd>
          </>
        ) : null}
        {typeof replayContext.excludeSemanticMissing === 'boolean' ? (
          <>
            <dt>{en ? 'Missing codes' : '语义缺失码'}</dt>
            <dd>{replayContext.excludeSemanticMissing ? (en ? 'Excluded semantic missing codes' : '已排除语义缺失码') : (en ? 'Kept original missing codes' : '保留原始语义缺失码')}</dd>
          </>
        ) : null}
        {snapshotFp ? (
          <>
            <dt>{en ? 'Index hash' : '索引指纹'}</dt>
            <dd className="wb-tabular" title={snapshotFp}><code>{shortReplayFingerprint(snapshotFp)}</code></dd>
          </>
        ) : null}
        <dt>{en ? 'Captured at' : '采集时间'}</dt>
        <dd className="wb-tabular">{replayContext.capturedAt.slice(0, 16).replace('T', ' ')}</dd>
      </dl>

      {hasIndexDiff && snapshotFp && currentIndexFingerprint ? (
        <div
          className="wb-drawer-index-diff-callout"
          role="status"
          data-drawer-index-diff={node.id}
        >
          <div className="wb-drawer-index-diff-head">
            <span className="wb-pill wb-pill--index-diff">{en ? 'Analysis index updated' : '分析索引库已更新'}</span>
            <span className="wb-drawer-meta-muted">{en ? 'Non-blocking · canvas baseline unchanged' : '非阻断提示 · 画布基线不变'}</span>
          </div>
          <div className="wb-drawer-index-diff-versions wb-tabular">
            <code title={snapshotFp}>{shortReplayFingerprint(snapshotFp)}</code>
            <span>→</span>
            <code title={currentIndexFingerprint}>{shortReplayFingerprint(currentIndexFingerprint)}</code>
          </div>
          <p className="wb-drawer-index-diff-desc">
            {en
              ? 'View Replay queries the latest workspace analysis index read-only; frozen snapshot values on canvas stay intact.'
              : '视角回放将按工作区当前最新分析索引库只读重查，原画布冻结快照数值保持不变。'}
          </p>
        </div>
      ) : null}

      {canReplay ? (
        <div className="wb-drawer-btn-row">
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary wb-drawer-replay-cta"
            data-drawer-replay-view=""
            onClick={() => {
              void replayNodeViewInSessionMode(node.id).then((res) => {
                if (!res.ok && res.message) {
                  notify('error', res.message);
                }
              });
            }}
          >
            {copy.replayBtn}
          </button>
          <button
            type="button"
            className="wb-toolbar-btn wb-drawer-replay-cta"
            data-drawer-replay-presentation=""
            onClick={() => {
              void replayNodeViewInSessionMode(node.id, { presentationMode: true }).then((res) => {
                if (!res.ok && res.message) {
                  notify('error', res.message);
                }
              });
            }}
          >
            {copy.replayPresentationBtn}
          </button>
        </div>
      ) : null}
    </section>
  );
}

function PremiseDriftDrawerSection({
  sectionRef,
  node,
  report,
  canRerun,
  locale,
  focusNode,
  select,
  notify,
}: {
  sectionRef: RefObject<HTMLElement | null>;
  node: WorkbenchNode;
  report: NodePremiseDriftReport;
  canRerun: boolean;
  locale: 'zh' | 'en';
  focusNode: (nodeId: string) => void;
  select: (nodeId: string) => void;
  notify: (tone: 'success' | 'info' | 'error', message: string) => void;
}) {
  const copy = getCanvasCopy(locale);
  return (
    <section
      ref={sectionRef}
      className="wb-drawer-section wb-drawer-premise-drift-box"
      data-drawer-premise-drift={node.id}
    >
      <div className="wb-drawer-premise-drift-head">
        <span className="wb-pill wb-pill--premise-drift">{copy.drawer.premiseDriftBadge(report.sources.length)}</span>
        <span className="wb-drawer-meta-muted">{copy.drawer.premiseDriftNote}</span>
      </div>
      <ul className="wb-premise-drift-list">
        {report.sources.map((src) => (
          <li key={`${src.sourceNodeId}:${src.reasonCode}`} className="wb-premise-drift-item">
            <div className="wb-premise-drift-item-main">
              <div className="wb-premise-drift-item-title">
                <strong>{src.sourceTitle}</strong>
                <span className="wb-premise-drift-hop wb-tabular">
                  {src.hopDistance === 1 ? copy.drawer.directUpstream : copy.drawer.transitiveHops(src.hopDistance)}
                </span>
              </div>
              <div className="wb-premise-drift-item-reason">
                <span>{src.reasonLabel}</span>
                {src.expectedVersion && src.liveVersion ? (
                  <code className="wb-premise-drift-version wb-tabular">
                    {src.expectedVersion.slice(0, 8)} → {src.liveVersion.slice(0, 8)}
                  </code>
                ) : null}
              </div>
            </div>
            <div className="wb-premise-drift-item-actions">
              <button
                type="button"
                className="wb-toolbar-btn"
                data-premise-drift-jump={src.sourceNodeId}
                onClick={() => {
                  select(src.sourceNodeId);
                  focusNode(src.sourceNodeId);
                }}
              >
                {copy.drawer.jumpSource}
              </button>
              {src.replacementNodeId ? (
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-premise-drift-jump-replacement={src.replacementNodeId}
                  onClick={() => {
                    select(src.replacementNodeId!);
                    focusNode(src.replacementNodeId!);
                  }}
                >
                  {copy.drawer.jumpReplacement}
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {canRerun ? (
        <div className="wb-drawer-btn-row">
          <button
            type="button"
            className="wb-toolbar-btn wb-premise-drift-rerun-btn"
            data-premise-drift-rerun={node.id}
            onClick={() => {
              try {
                openComparativeReplayDraft(node.id, { useLatestPremises: true });
                notify('info', locale === 'en' ? 'Created comparative replay draft with latest premises' : '已按最新上游前提派生对照重跑草稿');
              } catch (error) {
                notify('error', error instanceof Error ? error.message : String(error));
              }
            }}
          >
            {copy.drawer.rerunPremiseBranch}
          </button>
        </div>
      ) : null}
    </section>
  );
}

function RejectedExplorationDrawerSection({
  nodeId,
  rejected,
  readOnly,
  locale,
  notify,
}: {
  nodeId: string;
  rejected: RejectedExplorationState;
  readOnly: boolean;
  locale: 'zh' | 'en';
  notify: (tone: 'success' | 'info' | 'error', message: string) => void;
}) {
  const copy = getCanvasCopy(locale);
  const [reasonDraft, setReasonDraft] = useState(rejected.reason ?? '');

  return (
    <section className="wb-drawer-section wb-drawer-rejected-box" data-drawer-rejected-section="">
      <div className="wb-drawer-rejected-head">
        <span className="wb-pill wb-pill--rejected">{copy.drawer.rejectedBadge}</span>
        <span className="wb-drawer-meta-muted wb-tabular">{rejected.rejectedAt.slice(0, 16).replace('T', ' ')}</span>
      </div>
      <p className="wb-drawer-meta-muted" style={{ margin: 0 }}>
        {copy.drawer.rejectedNote}
      </p>
      {readOnly ? (
        rejected.reason ? <div className="wb-rejected-reason">{rejected.reason}</div> : null
      ) : (
        <div className="wb-drawer-editor-stack">
          <input
            type="text"
            className="wb-input"
            aria-label={copy.drawer.rejectedReasonAria}
            placeholder={copy.drawer.rejectedReasonPlaceholder}
            data-drawer-rejected-reason-input=""
            value={reasonDraft}
            onChange={(event) => setReasonDraft(event.target.value)}
          />
          <div className="wb-drawer-btn-row">
            <button
              type="button"
              className="wb-toolbar-btn"
              data-drawer-rejected-reason-save=""
              onClick={() => {
                setNodeRejectedExploration(nodeId, true, reasonDraft);
                notify('info', locale === 'en' ? 'Updated rejection note' : '已更新探索否定说明');
              }}
            >
              {copy.drawer.saveNote}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              data-drawer-reject-toggle=""
              onClick={() => {
                setNodeRejectedExploration(nodeId, false);
                notify('info', locale === 'en' ? 'Removed rejected mark' : '已取消探索否定标记');
              }}
            >
              {copy.drawer.unmarkRejected}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function ThoughtDrawerActions({
  node,
  capabilities,
  locale,
  notify,
}: {
  node: WorkbenchNode;
  capabilities: NodeActionCapabilities;
  locale: 'zh' | 'en';
  notify: (tone: 'success' | 'info' | 'error', message: string) => void;
}) {
  const copy = getCanvasCopy(locale);
  const [waitWhatBusy, setWaitWhatBusy] = useState(false);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const question = node.data.question ?? '';
  const response = node.data.response ?? '';

  if (!capabilities.canRunThoughtTools) return null;

  return (
    <section className="wb-drawer-section">
      <div className="wb-drawer-section-title">{copy.drawer.nodeActions}</div>
      <div className="wb-drawer-btn-row">
        {capabilities.canComparativeReplay ? (
          <button
            type="button"
            className="wb-toolbar-btn"
            data-drawer-comparative-replay=""
            onClick={() => {
              try {
                openComparativeReplayDraft(node.id);
              } catch (error) {
                notify('error', error instanceof Error ? error.message : String(error));
              }
            }}
          >
            {copy.drawer.comparativeReplay}
          </button>
        ) : null}
        {capabilities.canToggleRejectedExploration && !node.data.rejectedExploration ? (
          <button
            type="button"
            className="wb-toolbar-btn"
            data-drawer-reject-toggle=""
            onClick={() => {
              setNodeRejectedExploration(node.id, true);
              notify('info', locale === 'en' ? 'Marked as rejected' : '已标记为探索否定');
            }}
          >
            {copy.drawer.markRejected}
          </button>
        ) : null}
        {capabilities.canPromoteToWorkItem ? (
          <button
            type="button"
            className="wb-toolbar-btn"
            onClick={() => useWorkbench.getState().openPromotionPrompt(node.id)}
          >
            {copy.drawer.promote}
          </button>
        ) : null}
        <button
          type="button"
          className="wb-toolbar-btn"
          data-drawer-wait-what=""
          disabled={waitWhatBusy}
          onClick={() => {
            if (waitWhatBusy) return;
            setWaitWhatBusy(true);
            const wb = useWorkbench.getState();
            const wsId = wb.phytoryWorkspaceId
              || (wb.projectId ? inheritedCanvasWorkspace(wb.projectId, [node.id], wb.nodes) : null);
            void requestWaitWhat({
              workspaceId: wsId,
              query: question || response.slice(0, 120),
              contextText: `${question}\n${response}`,
            })
              .then((res) => {
                wb.updateNodeData(node.id, { waitWhatResult: res }, false);
                notify('success', locale === 'en' ? 'Plain explanation generated' : '白话解释已生成');
              })
              .catch((error) => {
                notify('error', error instanceof Error ? error.message : (locale === 'en' ? 'Plain explanation failed' : '白话解释失败'));
              })
              .finally(() => setWaitWhatBusy(false));
          }}
        >
          {waitWhatBusy ? copy.drawer.plainExplaining : copy.drawer.plainExplain}
        </button>
        <button
          type="button"
          className="wb-toolbar-btn"
          data-drawer-handoff=""
          disabled={handoffBusy}
          onClick={() => {
            if (handoffBusy) return;
            setHandoffBusy(true);
            const wb = useWorkbench.getState();
            const wsId = wb.phytoryWorkspaceId
              || (wb.projectId ? inheritedCanvasWorkspace(wb.projectId, [node.id], wb.nodes) : null);
            const en = locale === 'en';
            void createHandoffPacketApi({
              workspaceId: wsId,
              sourceNodeId: node.id,
              sourceSessionId: node.data.dshSessionId ?? node.data.researchSessionId ?? null,
              title: en
                ? `Handoff: ${(question || node.data.summary || 'Current session').slice(0, 48)}`
                : `交接：${(question || node.data.summary || '当前会话').slice(0, 48)}`,
              summary: response.slice(0, 600),
              currentState: [
                question
                  ? (en ? `Original question: ${question.slice(0, 120)}` : `原问题：${question.slice(0, 120)}`)
                  : (en ? 'Completed this discussion round on the current node' : '当前节点已完成本轮讨论'),
              ],
              nextSteps: [en ? 'Continue in a clean Fresh window using the context pointers' : '在干净的 Fresh 窗口对照上下文指针继续下一步'],
              pointers: [
                { label: en ? 'Source Thought Node' : '来源思维节点', ref: node.id, kind: 'node' },
                ...(wsId ? [{ label: en ? 'Workspace Wiki index' : '工作区百科索引', ref: '.phytory/wiki/index.md', kind: 'wiki' as const }] : []),
              ],
              suggestedSkills: [{ skill: 'ask-phytory', reason: en ? 'Choose the next phase entry in a fresh window' : '进入干净窗口后按阶段选择下一步入口' }],
            })
              .then((res) => {
                wb.updateNodeData(node.id, {
                  handoffPacket: res.packet,
                  handoffMarkdown: res.markdown,
                }, false);
                notify('success', locale === 'en'
                  ? `Handoff packet created (${res.relativePath ?? res.exportPath}).`
                  : `已生成脱敏交接包（${res.relativePath ?? res.exportPath}）。`);
              })
              .catch((error) => {
                notify('error', error instanceof Error ? error.message : (locale === 'en' ? 'Failed to create handoff packet' : '生成交接包失败'));
              })
              .finally(() => setHandoffBusy(false));
          }}
        >
          {handoffBusy ? copy.drawer.handoffBusy : copy.drawer.handoff}
        </button>
      </div>
      {capabilities.canTriggerSessionToSpec ? (
        <div className="wb-drawer-spec-trigger">
          <SessionToSpecInlineTrigger
            nodeId={node.id}
            question={question}
            summary={node.data.summary}
            response={response}
            readOnly={!capabilities.canTriggerSessionToSpec}
          />
        </div>
      ) : null}
    </section>
  );
}

function safeExternalHttpUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function StickyNoteDrawerSection({
  node,
  locale,
}: {
  node: WorkbenchNode;
  locale: 'zh' | 'en';
}) {
  const copy = getCanvasCopy(locale);
  const noteText = node.data.question ?? '';
  const noteHistory = Array.isArray(node.data.noteHistory)
    ? (node.data.noteHistory as Array<{ version: number; text: string; savedAt?: string }>)
    : [];

  return (
    <section className="wb-drawer-typed-section" data-drawer-note-body="">
      <div className="wb-drawer-section-title" style={{ margin: 0 }}>{copy.drawer.noteContent}</div>
      {noteText.trim() !== '' ? (
        <div className="wb-drawer-markdown">
          <SafeMarkdownView text={noteText} />
        </div>
      ) : (
        <p className="wb-drawer-empty-caption">{copy.content.emptyNote}</p>
      )}
      {noteHistory.length > 0 ? (
        <details className="wb-note-history wb-drawer-note-history" data-drawer-note-history="">
          <summary>{copy.content.noteHistorySummary(noteHistory.length)}</summary>
          {noteHistory.map((entry) => (
            <div key={entry.version} className="wb-note-history-item">
              <strong>{copy.content.noteVersion(entry.version)}</strong>
              <p>{entry.text}</p>
            </div>
          ))}
        </details>
      ) : null}
    </section>
  );
}

function SourceExcerptDrawerSection({
  node,
  nodes,
  locale,
  focusNode,
  select,
  openSourceReader,
}: {
  node: WorkbenchNode;
  nodes: WorkbenchNode[];
  locale: 'zh' | 'en';
  focusNode: (nodeId: string) => void;
  select: (nodeId: string) => void;
  openSourceReader: (
    nodeId: string,
    options?: { entryId?: string; highlight?: ReturnType<typeof buildSourceHighlightFromExcerpt> extends infer T ? Exclude<T, null> : never },
  ) => void;
}) {
  const copy = getCanvasCopy(locale);
  const normalized = readSourceExcerptProvenance(node.data.researchExcerpt);
  const sourceNode = normalized?.sourceNodeId
    ? nodes.find((item) => item.id === normalized.sourceNodeId && !item.data.archived)
    : undefined;
  const anchorLabel = normalized ? formatSourceExcerptAnchorLabel(normalized, locale) : null;
  const isImage = normalized ? isImageExcerptKind(normalized.kind) && Boolean(normalized.image) : false;
  const quoteText = (node.data.question ?? '').trim() || normalized?.snapshotText?.trim() || '';

  const handleJumpToSource = () => {
    if (!sourceNode || !normalized) return;
    if (sourceNode.data.kind === 'file') {
      const highlight = buildSourceHighlightFromExcerpt(node.id, node.data.question, node.data.researchExcerpt);
      if (highlight) {
        openSourceReader(sourceNode.id, {
          ...(highlight.entryId ? { entryId: highlight.entryId } : {}),
          highlight,
        });
        return;
      }
      openSourceReader(sourceNode.id);
      return;
    }
    select(sourceNode.id);
    focusNode(sourceNode.id);
  };

  return (
    <section className="wb-drawer-typed-section" data-drawer-excerpt-body="">
      <div className="wb-drawer-section-title" style={{ margin: 0 }}>{copy.drawer.excerptContent}</div>
      {normalized ? (
        <div className="wb-drawer-excerpt-meta" data-drawer-excerpt-meta="">
          <span className="wb-excerpt-anchor-pill">
            {normalized.filename ? `${normalized.filename} · ` : ''}
            {anchorLabel}
          </span>
          {sourceNode ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-drawer-excerpt-origin=""
              onClick={handleJumpToSource}
            >
              {copy.drawer.excerptOpenSource}
            </button>
          ) : null}
        </div>
      ) : null}
      {isImage && normalized?.image ? (
        <img
          src={normalized.image}
          alt={normalized.filename || copy.drawer.excerptContent}
          className="wb-drawer-excerpt-img"
        />
      ) : quoteText ? (
        <blockquote className="wb-drawer-excerpt-quote">{quoteText}</blockquote>
      ) : (
        <p className="wb-drawer-empty-caption">{copy.content.emptyNote}</p>
      )}
    </section>
  );
}

function LinkDrawerSection({
  node,
  locale,
}: {
  node: WorkbenchNode;
  locale: 'zh' | 'en';
}) {
  const copy = getCanvasCopy(locale);
  const title = (node.data.linkTitle ?? '').trim();
  const rawUrl = (node.data.linkUrl ?? '').trim();
  const safeHref = safeExternalHttpUrl(rawUrl);
  const noteText = (node.data.question ?? '').trim();

  return (
    <section className="wb-drawer-typed-section" data-drawer-link-body="">
      <div className="wb-drawer-section-title" style={{ margin: 0 }}>{copy.drawer.linkDetails}</div>
      {title ? <div className="wb-drawer-link-title">{title}</div> : null}
      {rawUrl ? (
        safeHref ? (
          <a
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="wb-drawer-link-url"
            data-drawer-link-url=""
          >
            {rawUrl}
          </a>
        ) : (
          <span className="wb-drawer-link-url is-plain" data-drawer-link-url-invalid="">
            {rawUrl}
          </span>
        )
      ) : null}
      {noteText ? (
        <div className="wb-drawer-link-note-block">
          <div className="wb-drawer-section-title" style={{ margin: 0 }}>{copy.drawer.linkNote}</div>
          <div className="wb-drawer-link-note">{noteText}</div>
        </div>
      ) : null}
    </section>
  );
}

function FrameDrawerSection({
  node,
  fallbackTitle,
  locale,
}: {
  node: WorkbenchNode;
  fallbackTitle: string;
  locale: 'zh' | 'en';
}) {
  const copy = getCanvasCopy(locale);
  const region = node.data.phytoryRegion;
  const frameTitle = region?.title?.trim() || (node.data.question ?? '').trim() || fallbackTitle;

  return (
    <section className="wb-drawer-typed-section" data-drawer-frame-body="">
      <div className="wb-drawer-section-title" style={{ margin: 0 }}>{copy.drawer.frameSummary}</div>
      <div className="wb-drawer-frame-title">{frameTitle}</div>
      {region ? (
        <div className="wb-drawer-meta-muted wb-tabular">
          {copy.drawer.frameRegionCounts(region.resolvedCount, region.totalCount, region.frontierCount)}
        </div>
      ) : null}
    </section>
  );
}

function SessionCopyDrawerSection({
  node,
  capabilities,
  locale,
}: {
  node: WorkbenchNode;
  capabilities: NodeActionCapabilities;
  locale: 'zh' | 'en';
}) {
  const copy = getCanvasCopy(locale);
  const importSessionId = node.data.importSessionId;
  if (!importSessionId) return null;
  const turnNumber = node.data.importTurn ?? (node.data.importTurnIndex ?? 0) + 1;

  return (
    <section className="wb-drawer-section wb-drawer-session-copy" data-drawer-session-copy="">
      <div className="wb-drawer-section-title" style={{ margin: 0 }}>{copy.drawer.sessionCopyHeading}</div>
      <div className="wb-drawer-btn-row">
        <button
          type="button"
          className="wb-toolbar-btn"
          data-drawer-session-copy-origin=""
          onClick={() => {
            const state = useWorkbench.getState();
            if (!state.projectId) return;
            beginSessionCopyVisit({
              projectId: state.projectId,
              sessionId: importSessionId,
              turn: node.data.importTurn,
            });
            state.enterSessionMode({ sessionId: importSessionId });
          }}
        >
          {copy.thought.viewOriginSession(turnNumber)}
        </button>
        {capabilities.canMutateNode ? (
          <button
            type="button"
            className="wb-toolbar-btn"
            data-drawer-session-copy-remove=""
            onClick={() => {
              if (!capabilities.canMutateNode) return;
              removeSessionCopyTurn(node.id);
            }}
          >
            {copy.thought.removeFromCopy}
          </button>
        ) : null}
      </div>
    </section>
  );
}

function WorkItemDrawerPanel({ node, capabilities, notify, phytoryWorkspaceId }: { node: WorkbenchNode; capabilities: NodeActionCapabilities; notify: (tone: 'success' | 'info' | 'error', message: string) => void; phytoryWorkspaceId: string | null }) {
  const updateWorkItemTruth = useWorkbench(state => state.updateWorkItemTruth);
  const pinArtifactToCanvas = useWorkbench(state => state.pinArtifactToCanvas);
  const openWizardDrawer = usePhytoryCollabUi(state => state.openWizardDrawer);

  const projection = node.data.workItemProjection;
  const item = projection?.item;
  const conflict = useWorkbench(state => (item?.id ? state.workItemConflicts[item.id] ?? null : null));

  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(item?.title ?? '');
  const [draftBody, setDraftBody] = useState(item?.body ?? '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (item && !editing) {
      setDraftTitle(item.title);
      setDraftBody(item.body);
    }
  }, [item, editing]);

  const locale = useWorkbench(state => state.locale);
  const fullWorkCopy = getWorkItemCardCopy(locale);
  const workCopy = fullWorkCopy.drawerEditor;

  if (!projection || !item) return null;

  const status = resolveWorkItemStatusBadge(projection, fullWorkCopy);
  const kindLabel = fullWorkCopy.kindLabels[item.kind] ?? item.kind;
  const stateLabel = conflict ? fullWorkCopy.status.conflict : status.label;
  const shortRelativePath = item.relativePath.replace(/^\.phytory\/work\//, '');
  const hasActionButtons = capabilities.canEditWorkItem
    || capabilities.canOpenWorkItemWizard
    || capabilities.canConvertTriageToDiagnostic;

  const commitEdit = async () => {
    if (!capabilities.canEditWorkItem) return;
    const nextTitle = draftTitle.trim();
    if (!nextTitle) {
      notify('error', workCopy.errEmptyTitle);
      return;
    }
    setSaving(true);
    const result = await updateWorkItemTruth(
      item.id,
      { expectedEtag: item.etag, title: nextTitle, body: draftBody },
      { localDraft: { title: nextTitle, body: draftBody } },
    );
    setSaving(false);
    if (result.ok) {
      setEditing(false);
      notify('success', workCopy.notifySaved(nextTitle));
    }
  };

  const handleConvertTriageToDiagnostic = async () => {
    if (!capabilities.canConvertTriageToDiagnostic || !phytoryWorkspaceId) return;
    const startState = useWorkbench.getState();
    const capturedProjectId = startState.projectId;
    const capturedEpoch = startState.bindingEpoch;
    setSaving(true);
    try {
      const res = await createPhytoryDiagnosticLoop(phytoryWorkspaceId, {
        title: workCopy.diagTitlePrefix(item.title),
        symptom: item.body,
        sourceTriageId: item.id,
      });
      const targetNodeId = workItemNodeId(res.item.id);
      const latestWb = useWorkbench.getState();
      if (!canWriteGraph(latestWb, 'graph-edit', {
        targetNodeIds: [node.id],
        expect: { projectId: capturedProjectId, bindingEpoch: capturedEpoch },
      }).ok) {
        return;
      }
      defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot(phytoryWorkspaceId, res.snapshot, {
        projectId: capturedProjectId,
        bindingEpoch: capturedEpoch,
      });
      ensureGuardedProvenanceEdge(node.id, targetNodeId, {
        expect: { projectId: capturedProjectId, bindingEpoch: capturedEpoch },
      });
      latestWb.select(targetNodeId);
      latestWb.focusNode(targetNodeId);
      notify('success', workCopy.notifyConvertedDiag(item.id, res.item.id));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="wb-drawer-section wb-drawer-section--work">
      <div className="wb-drawer-work-meta" data-drawer-work-meta="">
        <div className="wb-drawer-work-meta-head">
          <span className={`wb-work-kind wb-work-kind--${item.domain}`}>{kindLabel}</span>
          <span className="wb-work-id" title={item.relativePath}>{item.id}</span>
          <span
            className={`wb-work-chip wb-work-chip--${conflict ? 'attention' : status.tone}`}
            data-work-status-chip=""
          >
            {stateLabel}
          </span>
        </div>
        <div className="wb-work-meta-row">
          <span className="wb-work-meta-pill" title={item.relativePath}>
            {shortRelativePath}
          </span>
          {item.claimedBy ? (
            <span className="wb-work-meta-pill wb-work-meta-pill--claim" data-work-claimed-by={item.claimedBy}>
              {fullWorkCopy.card.claimedPill(item.claimedBy)}
            </span>
          ) : null}
          {projection.activeLease ? (
            <span className="wb-work-meta-pill wb-work-meta-pill--lease" data-work-active-lease={projection.activeLease.runId}>
              {fullWorkCopy.card.leasePill(projection.activeLease.runId)}
            </span>
          ) : null}
        </div>
        {projection.blockers.length > 0 ? (
          <div className="wb-work-blockers" data-drawer-work-blockers="">
            {fullWorkCopy.card.blockersPrefix}
            {projection.blockers.join(fullWorkCopy.card.blockersSep)}
          </div>
        ) : null}
        {projection.linkedArtifacts.length > 0 ? (
          <div className="wb-drawer-work-artifacts" data-drawer-work-artifacts="">
            <div className="wb-drawer-section-title" style={{ margin: 0 }}>{workCopy.linkedArtifactsHeading}</div>
            <div className="wb-work-artifacts">
              {projection.linkedArtifacts.map((art) => (
                <span key={art.id} className="wb-work-artifact-chip">
                  <span>{fullWorkCopy.artifactCategoryLabels[art.category] ?? art.category} · {art.title}</span>
                  {capabilities.canMutateNode ? (
                    <button
                      type="button"
                      className="wb-work-pin-btn"
                      data-pin-artifact={art.relativePath}
                      onClick={() => {
                        if (!capabilities.canMutateNode) return;
                        pinArtifactToCanvas(art, node.id);
                        notify('info', fullWorkCopy.card.notifyPinned(art.title));
                      }}
                    >
                      {fullWorkCopy.card.pinToCanvas}
                    </button>
                  ) : null}
                </span>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      {editing && capabilities.canEditWorkItem ? (
        <div className="wb-drawer-editor-stack">
          <input
            type="text"
            className="wb-work-editor-title"
            value={draftTitle}
            data-work-edit-title=""
            disabled={saving}
            onChange={e => setDraftTitle(e.target.value)}
          />
          <textarea
            rows={6}
            className="wb-work-editor-body"
            value={draftBody}
            data-work-edit-body=""
            disabled={saving}
            onChange={e => setDraftBody(e.target.value)}
          />
          <div className="wb-drawer-btn-row">
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={saving}
              onClick={() => {
                setEditing(false);
                setDraftTitle(item.title);
                setDraftBody(item.body);
              }}
            >
              {workCopy.cancel}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-work-edit-save=""
              disabled={saving}
              onClick={() => void commitEdit()}
            >
              {saving ? workCopy.saving : workCopy.saveToDisk}
            </button>
          </div>
        </div>
      ) : (
        <>
          {item.body.trim() !== '' ? (
            <div className="wb-drawer-markdown wb-drawer-work-body" data-drawer-work-body="">
              <SafeMarkdownView text={item.body} />
            </div>
          ) : (
            <p className="wb-drawer-empty-caption" data-drawer-work-body="">{workCopy.emptyBody}</p>
          )}
          {hasActionButtons ? (
            <div className="wb-drawer-btn-row">
              {capabilities.canEditWorkItem ? (
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  onClick={() => {
                    setDraftTitle(item.title);
                    setDraftBody(item.body);
                    setEditing(true);
                  }}
                >
                  {workCopy.editBtn}
                </button>
              ) : null}
              {capabilities.canOpenWorkItemWizard ? (
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-work-wizard-btn={item.id}
                  onClick={() => openWizardDrawer({ workItemId: item.id, workItemTitle: item.title })}
                >
                  {workCopy.humanWizardBtn}
                </button>
              ) : null}
              {capabilities.canConvertTriageToDiagnostic ? (
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-triage-to-diagnostic={item.id}
                  disabled={saving}
                  onClick={() => void handleConvertTriageToDiagnostic()}
                >
                  {workCopy.convertDiagBtn}
                </button>
              ) : null}
            </div>
          ) : null}
        </>
      )}
      {item.kind === 'diagnostic' ? (
        <div className="wb-drawer-spec-trigger">
          <DiagnosticLoopCard nodeId={node.id} item={item} readOnly={!capabilities.canEditWorkItem} />
        </div>
      ) : null}
    </section>
  );
}
