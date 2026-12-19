import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Background,
  BackgroundVariant,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useStore as useReactFlowStore,
  useStoreApi,
  useUpdateNodeInternals,
  type EdgeChange,
  type NodeChange,
  type NodeProps,
  type OnMove,
  type OnMoveEnd,
  type ReactFlowInstance,
} from '@xyflow/react';
import { hasOpenModalDialog, type ModalDialogQueryRoot } from '../lib/a11y.ts';
import { computeArrowMarkerSize } from '../lib/edge-path.ts';
import { getDefaultHostEnvironmentPort } from '../lib/host-environment-port.ts';
import { FRAME_DEFAULT_HEIGHT, FRAME_DEFAULT_WIDTH, NODE_WIDTH, canConnect, canReconnectEdge, connectionProblem, nodeRect } from '../lib/graph.ts';
import { cardRenderWidth } from '../lib/canvas-card-layout.ts';
import {
  computeCanvasSafeRect,
  computeDrawerRevealPan,
  computeFitAllViewport,
  computeFocusNodeViewport,
  isInspectorOverlayWidth,
} from '../lib/canvas-viewport-inset.ts';
import { edgeKind, isContentKind, type WorkbenchEdge, type WorkbenchNode } from '../lib/model.ts';
import { buildCanvasContextTopology, type CanvasContextTopology } from '../lib/canvas-context-topology.ts';
import {
  draftContextHighlightToSemanticLineage,
  resolveLineageHudState,
  resolveSemanticEdgeRole,
  resolveSemanticNodeRole,
  type SemanticLineagePath,
  type SemanticLineageRole,
} from '../lib/lineage-path.ts';
import { computePremiseDriftMap } from '../lib/premise-drift.ts';
import { CanvasSemanticContextsProvider } from './CanvasSemanticContexts.tsx';
import { verificationPathEdges } from '../lib/structured-research/index.ts';
import { useZoomTier } from '../lib/use-zoom-tier.ts';
import {
  EXIT_OVERVIEW_ZOOM,
  ZOOM_MAX,
  ZOOM_MIN,
  clampZoom,
  collectResizedNodeIds,
  computeNextZoomTier,
  computeSteppedZoomViewport,
  resolveRapidZoomBase,
  shouldBlurCanvasEditorOnTierTransition,
  tierLabel,
  type PendingZoomTarget,
  type ZoomTier,
} from '../lib/zoom.ts';
import { getCanvasCopy } from '../lib/canvas-i18n.ts';
import {
  formatWorkspaceDisplayTitle,
  readHostWorkspacesState,
  type HostWorkspacesState,
} from '../lib/canvas-workspace-selection.ts';
import { defaultMaterialsHost } from '../lib/host-bridge.ts';
import { defaultWorkspaceBindingCoordinator, rememberCanvasCardSize, useWorkbench } from '../store.ts';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { workbenchPerf } from '../lib/perf.ts';
import { CanvasRelationReadingProvider, canvasRelationReadingOwner } from '../evidence/CurrentRelationReading.tsx';
import { CanvasRightDrawer } from './CanvasRightDrawer.tsx';
import {
  defaultInspectorShell,
  resolveInspectorShellView,
  useInspectorShellSnapshot,
} from '../lib/drawer-shell-sync.ts';
import { SourceReaderPanel } from './SourceReaderPanel.tsx';
import { CanvasQuickSearch } from './CanvasQuickSearch.tsx';
import { CanvasToolbar } from './CanvasToolbar.tsx';
import { NodeContextMenu } from './NodeContextMenu.tsx';
import { RadialWheel } from './RadialWheel.tsx';
import {
  canOpenRadialWheel,
  commitRadialWheelAction,
  createContextMenuSuppressionGuard,
  dismissRadialWheelSession,
  isRadialWheelCtrlLeftClick,
  isRadialWheelKeyboardTrigger,
  isRadialWheelTriggerEvent,
  openRadialWheelFromKeyboard,
  openRadialWheelFromPointer,
  releaseRadialWheelPointer,
  updateRadialWheelPointer,
  type RadialWheelAction,
  type RadialWheelSession,
} from '../lib/radial-wheel.ts';
import { SelectionToolbar } from './SelectionToolbar.tsx';
import { ThoughtEdgeView } from './ThoughtEdgeView.tsx';
import { ConnectionFeedback, ConnectionPreview, ReconnectingEdge } from './ConnectionFeedback.tsx';
import { ContentNodeCard } from './nodes/ContentNodeCard.tsx';
import { FrameNodeCard } from './nodes/FrameNodeCard.tsx';
import { ParadigmNodeCard } from './nodes/ParadigmNodeCard.tsx';
import { ThoughtNodeCard } from './nodes/ThoughtNodeCard.tsx';
import { WorkItemNodeCard } from './nodes/WorkItemNodeCard.tsx';
import { PinnedDeliveryBriefNodeCard } from './DeliveryBriefCopilotSurface.tsx';
import { RetroProposalCard } from './RetroProposalCard.tsx';
import { WorkItemPromotionDialog } from './WorkItemPromotionDialog.tsx';
import { TriageCreateDialog } from './TriageCreateDialog.tsx';
import { PhytoryWizardDrawer } from './PhytoryWizardDrawer.tsx';
import { computeSpotlightDimmed, isWorkItemProjectionNode } from '../lib/phytory-projection.ts';
import { Icon } from './icons.tsx';
import { CanvasDraftActions, type CanvasComposerEntry } from './canvas-draft-actions.tsx';
import { CanvasQuestionComposer } from './CanvasQuestionComposer.tsx';
import {
  CanvasImportDialog,
  ImportBoundaryConfirmDialog,
  importBatchToCanvas,
} from './CanvasImportDialog.tsx';
import { captureDataTransferDrop, extractDropMaterialBatches, type CapturedDropData } from '../lib/canvas-material-import.ts';
import { type ExternalImportConfirmationNeed } from '../lib/materials/workspace-reference.ts';
import { WorkspacePathRelocateDialog } from './WorkspacePathRelocateDialog.tsx';
import { queueCardDraftReturn, takeCardDraftReturn, takeSessionCopyReturn } from '../lib/session-copies.ts';
import { CanvasComposedViewCard } from './CanvasComposedViewCard.tsx';
import { savedCanvasView } from '../lib/canvas-composed-view.ts';
import { CanvasDraftNodeCard } from './CanvasDraftNodeCard.tsx';
import type { WorkbenchFlowEdge, WorkbenchFlowNode } from './types.ts';
import { researchCanvasExample } from '../lib/research-canvas-examples.ts';
import { isBranchReferenceEdge, isUnsentCanvasDraftNode } from '../lib/canvas-drafts.ts';
import { addBranchReference, launchInlineThoughtOnCanvas, openBranchDraft, openFanInDraft, removeBranchReference, wireReferenceToFollowUp } from '../lib/canvas-draft-store.ts';
import { CanvasEmptyOverlay } from './EmptyCanvasTipsCarousel.tsx';
import { focusDraftTextareaAtEnd } from './ResearchCanvasDraftInput.tsx';
import { collectFoldableChains } from '../lib/canvas-fold-chains.ts';
import { Handle, Position } from '@xyflow/react';
import { OverviewCardShell } from './nodes/OverviewCardShell.tsx';
import { InlineVoiceBar } from '../components/InlineVoiceBar.tsx';
import {
  bindCanvasVoiceToOrchestrator,
  buildCanvasVoiceCatalog,
  formatCanvasVoiceActionLabel,
} from '../lib/canvas-voice-router.ts';
import {
  useVoiceOrchestratorSnapshot,
  voiceOrchestrator,
} from '../lib/voice-orchestrator-store.ts';
import {
  createLiveVoiceCaptureSession,
  type LiveVoiceCaptureSession,
} from '../lib/voice-stream-client.ts';

interface FoldChainData {
  count: number;
  expand: () => void;
}

function EdgeArrowDefs() {
  const liveZoom = useReactFlowStore((state) => clampZoom(state.transform[2]));
  const arrowSize = computeArrowMarkerSize(liveZoom, false);
  const selectedArrowSize = computeArrowMarkerSize(liveZoom, true);
  return (
    <svg className="wb-edge-defs" aria-hidden="true" focusable="false">
      <defs>
        <marker id="wb-arrow-structural" viewBox="0 0 12 12" refX="10" refY="6" markerWidth={arrowSize} markerHeight={arrowSize} markerUnits="userSpaceOnUse" orient="auto-start-reverse">
          <path d="M 1 2 L 10 6 L 1 10 z" fill="var(--color-ink-faint, #71717a)" />
        </marker>
        <marker id="wb-arrow-reference" viewBox="0 0 12 12" refX="10" refY="6" markerWidth={arrowSize} markerHeight={arrowSize} markerUnits="userSpaceOnUse" orient="auto-start-reverse">
          <path d="M 1 2 L 10 6 L 1 10 z" fill="var(--color-botanical, #1f5e4b)" />
        </marker>
        <marker id="wb-arrow-watch" viewBox="0 0 12 12" refX="10" refY="6" markerWidth={arrowSize} markerHeight={arrowSize} markerUnits="userSpaceOnUse" orient="auto-start-reverse">
          <path d="M 1 2 L 10 6 L 1 10 z" fill="var(--color-status-danger, #a62626)" />
        </marker>
        <marker id="wb-arrow-dependency" viewBox="0 0 12 12" refX="10" refY="6" markerWidth={arrowSize} markerHeight={arrowSize} markerUnits="userSpaceOnUse" orient="auto-start-reverse">
          <path d="M 1 2 L 10 6 L 1 10 z" fill="var(--color-status-warn, #9a5b13)" />
        </marker>
        <marker id="wb-arrow-dependency-done" viewBox="0 0 12 12" refX="10" refY="6" markerWidth={arrowSize} markerHeight={arrowSize} markerUnits="userSpaceOnUse" orient="auto-start-reverse">
          <path d="M 1 2 L 10 6 L 1 10 z" fill="var(--color-status-ok, #1f6e50)" />
        </marker>
        <marker id="wb-arrow-provenance" viewBox="0 0 12 12" refX="10" refY="6" markerWidth={arrowSize} markerHeight={arrowSize} markerUnits="userSpaceOnUse" orient="auto-start-reverse">
          <path d="M 1 2 L 10 6 L 1 10 z" fill="var(--color-ink-muted, #64748b)" />
        </marker>
        <marker id="wb-arrow-carry" viewBox="0 0 12 12" refX="10" refY="6" markerWidth={arrowSize} markerHeight={arrowSize} markerUnits="userSpaceOnUse" orient="auto-start-reverse">
          <path d="M 1 2 L 10 6 L 1 10 z" fill="var(--color-ink, #18181b)" />
        </marker>
        <marker id="wb-arrow-selected" viewBox="0 0 12 12" refX="10" refY="6" markerWidth={selectedArrowSize} markerHeight={selectedArrowSize} markerUnits="userSpaceOnUse" orient="auto-start-reverse">
          <path d="M 1 2 L 10 6 L 1 10 z" fill="var(--color-botanical, #1f5e4b)" />
        </marker>
      </defs>
    </svg>
  );
}

function FoldChainNodeCard({ fold }: { fold: FoldChainData }) {
  const tier = useZoomTier();
  const locale = useWorkbench((state) => state.locale);
  const copy = getCanvasCopy(locale);
  return (
    <article
      className={`wb-node wb-node--folded wb-node--${tier}`}
      data-fold-chain={fold.count}
      data-node-tier={tier}
      role="group"
      aria-label={copy.hud.foldLabel(fold.count)}
    >
      <Handle type="target" position={Position.Left} id="in" isConnectable={false} className="wb-handle wb-handle--anchor wb-handle--anchor-left" />
      {tier === 'overview' ? (
        <OverviewCardShell
          icon="layers"
          tone="fold"
          title={copy.hud.foldLabel(fold.count)}
          trailing={(
            <button
              type="button"
              className="wb-toolbar-btn wb-fold-expand-btn nodrag nopan"
              data-fold-expand=""
              onClick={event => { event.stopPropagation(); fold.expand(); }}
            >
              {copy.hud.foldExpandShort}
            </button>
          )}
        />
      ) : (
        <button
          type="button"
          className="wb-toolbar-btn wb-fold-expand-btn nodrag nopan"
          data-fold-expand=""
          onClick={event => { event.stopPropagation(); fold.expand(); }}
        >
          <Icon name="layers" size={14} />
          <span>{copy.hud.foldExpandFull(fold.count)}</span>
        </button>
      )}
      <Handle type="source" position={Position.Right} id="out" isConnectable={false} className="wb-handle wb-handle--anchor wb-handle--anchor-right" />
    </article>
  );
}

const NodeDispatch = memo(function NodeDispatch(props: NodeProps<WorkbenchFlowNode>) {
  const fold = (props.data as unknown as { foldChain?: FoldChainData }).foldChain;
  if (fold) return <FoldChainNodeCard fold={fold} />;
  if (props.data.retroProposal !== undefined) {
    return <RetroProposalCard {...props} />;
  }
  if (
    props.data.phytoryPinnedArtifact?.category === 'deliveries'
    || (typeof props.data.phytoryPinnedArtifactPath === 'string'
      && props.data.phytoryPinnedArtifactPath.startsWith('.phytory/artifacts/deliveries/'))
  ) {
    return <PinnedDeliveryBriefNodeCard {...props} />;
  }
  if (props.data.workItemProjection !== undefined || props.data.workItemParseError !== undefined) {
    return <WorkItemNodeCard {...props} />;
  }
  if (props.data.canvasResearchView !== undefined) return <CanvasComposedViewCard {...props} />;
  if (researchCanvasExample({ data: props.data })?.completed) return <ThoughtNodeCard {...props} />;
  if (props.data.questionDraft && (!props.data.dshTurnState || props.data.dshTurnState === 'draft')) {
    return <CanvasDraftNodeCard {...props} />;
  }
  const kind = props.data.kind;
  if (kind === 'frame') return <FrameNodeCard {...props} />;
  if (isContentKind(kind)) return <ContentNodeCard {...props} />;
  if (kind === 'human' || kind === 'prompt') return <ParadigmNodeCard {...props} />;
  return <ThoughtNodeCard {...props} />;
});

const nodeTypes = { workbench: NodeDispatch };
const edgeTypes = { workbenchEdge: ThoughtEdgeView };

function flowNode(
  node: WorkbenchNode,
  selected: boolean,
  tier: ZoomTier,
  measured?: WorkbenchFlowNode['measured'],
  faded = false,
  wireEndpoint = false,
  spotlightDimmed = false,
  lineageRole: SemanticLineageRole | 'focal' | null = null,
): WorkbenchFlowNode {
  const view = savedCanvasView(node.data.canvasResearchView);
  const frame = node.data.kind === 'frame';
  const content = isContentKind(node.data.kind);
  const renderWidth = cardRenderWidth(node, FRAME_DEFAULT_WIDTH);
  const style = frame
    ? { width: renderWidth, height: node.height ?? FRAME_DEFAULT_HEIGHT }
    : content && tier === 'work' && node.height !== undefined
      ? { width: renderWidth, height: node.height }
      : { width: renderWidth };
  const lineageClass = lineageRole ? ` is-lineage-${lineageRole}` : '';
  return {
    id: node.id,
    type: 'workbench',
    position: node.position,
    data: node.data,
    selected,
    measured,
    draggable: !node.data.archived,
    hidden: view?.hidden === true || node.data.sessionCopyRemoved === true,
    dragHandle: '.drag-handle',
    ...(style === undefined ? {} : { style }),
    ...(frame ? { zIndex: -1 } : {}),
    className: `wb-flow-node wb-flow-node--${node.data.kind}${faded ? ' is-lineage-faded' : ''}${lineageClass}${spotlightDimmed ? ' is-spotlight-dimmed' : ''}${wireEndpoint ? ' wb-wire-endpoint' : ''}`,
  };
}

function flowEdge(
  edge: WorkbenchEdge,
  selected: boolean,
  editable: boolean,
  onVerificationPath: boolean,
  nodes: WorkbenchNode[],
  topology: CanvasContextTopology,
  lineageState: 'none' | 'active' | 'muted' = 'none',
  spotlightDimmed = false,
  lineageRole: SemanticLineageRole | null = null,
): WorkbenchFlowEdge {
  const kind = edgeKind(edge);
  const passMode = topology.getEdgePassMode(edge);
  const emphasized = onVerificationPath || lineageState === 'active';
  const style = lineageState === 'active' && lineageRole
    ? {
        stroke: lineageRole === 'session-carry'
          ? 'var(--color-ink)'
          : lineageRole === 'cited-input'
            ? 'var(--color-botanical)'
            : 'var(--color-status-warn)',
        strokeWidth: lineageRole === 'session-carry' ? 2.4 : 2.2,
        opacity: 1,
      }
    : emphasized
      ? { stroke: 'var(--wb-accent)', opacity: 1 }
      : lineageState === 'muted'
        ? { opacity: 0.24 }
        : spotlightDimmed
          ? { opacity: 0.28 }
          : undefined;
  const pendingRef = isBranchReferenceEdge(edge, nodes);
  const targetHandle = pendingRef
    ? 'material-in'
    : kind === 'reference'
      ? 'used-in'
      : kind === 'structural' || kind === 'dependency' || kind === 'provenance'
        ? 'in'
        : 'left';
  const markerKind = lineageState === 'active' && lineageRole
    ? (lineageRole === 'session-carry' ? 'carry' : lineageRole === 'cited-input' ? 'reference' : 'dependency')
    : onVerificationPath || lineageState === 'active' || pendingRef || passMode === 'output-citation'
      ? 'reference'
      : kind === 'dependency' && edge.data.dependencySatisfied
        ? 'dependency-done'
        : kind;
  const passModeClass = passMode === 'output-citation'
    ? ' wb-edge--output-citation'
    : passMode === 'session-carry'
      ? ' wb-edge--session-carry'
      : '';
  const lineageRoleClass = lineageRole ? ` is-lineage-${lineageRole}` : '';
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    type: 'workbenchEdge',
    sourceHandle: kind === 'structural' || kind === 'dependency' || kind === 'provenance' ? 'out' : 'branch',
    targetHandle,
    selected,
    reconnectable: selected && editable && !pendingRef && canReconnectEdge(edge),
    data: edge.data,
    markerEnd: `url(#wb-arrow-${markerKind})`,
    ...(style ? { style } : {}),
    className: `wb-edge wb-edge--${kind}${passModeClass}${emphasized ? ' is-emphasized' : ''}${lineageRoleClass}${edge.data.isEvidenceLineage === true ? ' wb-edge--lineage' : ''}${lineageState === 'muted' ? ' is-lineage-muted' : ''}${spotlightDimmed ? ' is-spotlight-dimmed' : ''}`,
  };
}

function CanvasSurface() {
  const ready = useWorkbench((state) => state.ready);
  const projectId = useWorkbench((state) => state.projectId);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const projectRecovery = useWorkbench((state) => state.projectRecovery);
  const source = useWorkbench((state) => state.source);
  const nodes = useWorkbench((state) => state.nodes);
  const edges = useWorkbench((state) => state.edges);
  const canvasLens = useWorkbench((state) => state.canvasLens);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const phytorySnapshot = useWorkbench((state) => state.phytorySnapshot);
  const handleNodeDragDrop = useWorkbench((state) => state.handleNodeDragDrop);
  const preDragPositionsRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const selectedIds = useWorkbench((state) => state.selectedIds);
  const readOnly = useWorkbench((state) => state.readOnly);
  const projectName = useWorkbench((state) => state.projectName);
  const ungroupedReadOnly = useWorkbench((state) => state.ungroupedReadOnly);
  const [hostWorkspacesState, setHostWorkspacesState] = useState<HostWorkspacesState | null>(() => (
    typeof window !== 'undefined' ? readHostWorkspacesState(defaultMaterialsHost) : null
  ));
  const [assigningWorkspaceId, setAssigningWorkspaceId] = useState<string | null>(null);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const syncHostWorkspaces = () => {
      try {
        setHostWorkspacesState(readHostWorkspacesState(defaultMaterialsHost));
      } catch {
        /* ignore transient host reads */
      }
    };
    syncHostWorkspaces();
    const unsubscribeHost = defaultMaterialsHost.subscribeWorkspaces(syncHostWorkspaces);
    return () => {
      unsubscribeHost?.();
    };
  }, []);
  const graphLockState = {
    ready,
    source,
    projectId,
    readOnly,
    ungroupedReadOnly,
    switchingProject,
    projectRecovery,
  };
  const canvasWriteDecision = canWriteGraph(graphLockState, 'graph-edit');
  const canvasWritable = canvasWriteDecision.ok;
  const isUngroupedCanvas = !canvasWriteDecision.ok
    && canvasWriteDecision.reason === 'ungrouped-canvas'
    && canWriteGraph(graphLockState, 'graph-edit', { allowUngrouped: true }).ok
    && source === 'project'
    && Boolean(projectId);
  const canvasReadOnlySurface = !canWriteGraph({ readOnly, ungroupedReadOnly }, 'graph-edit').ok;
  const selectedId = useWorkbench((state) => state.selectedId);
  const selectedEdgeId = useWorkbench((state) => state.selectedEdgeId);
  const theme = useWorkbench((state) => state.theme);
  const locale = useWorkbench((state) => state.locale);
  const copy = useMemo(() => getCanvasCopy(locale), [locale]);
  const viewport = useWorkbench((state) => state.viewport);
  const restoredViewport = useWorkbench((state) => state.restoredViewport);
  const fitRequest = useWorkbench((state) => state.fitRequest);
  const fitHandledNonce = useWorkbench((state) => state.fitHandledNonce);
  const markFitHandled = useWorkbench((state) => state.markFitHandled);
  const focusRequest = useWorkbench((state) => state.focusRequest);
  const focusHandledNonce = useWorkbench((state) => state.focusHandledNonce);
  const markFocusHandled = useWorkbench((state) => state.markFocusHandled);
  const moveNode = useWorkbench((state) => state.moveNode);
  const resizeNode = useWorkbench((state) => state.resizeNode);
  const setViewport = useWorkbench((state) => state.setViewport);
  const setSelection = useWorkbench((state) => state.setSelection);
  const selectEdge = useWorkbench((state) => state.selectEdge);
  const clearSelection = useWorkbench((state) => state.clearSelection);
  const menu = useWorkbench((state) => state.menu);
  const openMenu = useWorkbench((state) => state.openMenu);
  const closeMenu = useWorkbench((state) => state.closeMenu);
  const connect = useWorkbench((state) => state.connect);
  const reconnect = useWorkbench(state => state.reconnect);
  const reconnectingRef = useRef<string | null>(null);
  const [reconnectingId, setReconnectingId] = useState<string | null>(null);
  const flowStore = useStoreApi<WorkbenchFlowNode, WorkbenchFlowEdge>();
  const wireGesture = useRef<{ projectId: string | null; source: typeof source; cancelled: boolean; committed?: boolean } | null>(null);
  const beginWire = () => {
    const state = useWorkbench.getState();
    wireGesture.current = { projectId: state.projectId, source: state.source, cancelled: false };
  };
  const canCommitWire = () => {
    const state = useWorkbench.getState();
    const gesture = wireGesture.current;
    return gesture !== null && !gesture.cancelled && canWriteGraph(state, 'graph-edit').ok
      && gesture.projectId === state.projectId && gesture.source === state.source;
  };
  const cancelWire = useCallback((pendingTouch = false) => {
    if (!pendingTouch && !wireGesture.current && !flowStore.getState().connectionClickStartHandle) return;
    if (wireGesture.current) wireGesture.current.cancelled = true;
    const flow = flowStore.getState();
    flow.cancelConnection();
    flowStore.setState({ connectionClickStartHandle: null });
    // React Flow registers mouse-up for both mouse and touch gestures. Ending
    // it also removes touch listeners and stops auto-pan after cancellation.
    flow.domNode?.getRootNode().dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    wireGesture.current = null;
    setWiring(false);
  }, [flowStore]);
  useEffect(() => { cancelWire(); }, [projectId, source, readOnly, ungroupedReadOnly, switchingProject, cancelWire]);
  useEffect(() => {
    const cancelOnBlur = () => cancelWire();
    const cancelTouchWire = (event: TouchEvent) => {
      // Before the drag threshold React Flow has listeners, but has not yet
      // called onConnectStart. End a cancelled handle gesture in that state too.
      const canvas = flowStore.getState().domNode;
      const pendingTouch = event.composedPath().some(part => part instanceof Element
        && part.matches('.react-flow__handle') && canvas?.contains(part));
      cancelWire(pendingTouch);
    };
    window.addEventListener('blur', cancelOnBlur);
    window.addEventListener('touchcancel', cancelTouchWire);
    return () => {
      cancelWire();
      window.removeEventListener('blur', cancelOnBlur);
      window.removeEventListener('touchcancel', cancelTouchWire);
    };
  }, [cancelWire, flowStore]);
  const record = useWorkbench((state) => state.record);
  const undo = useWorkbench((state) => state.undo);
  const redo = useWorkbench((state) => state.redo);
  const deleteSelection = useWorkbench((state) => state.deleteSelection);
  const requestFit = useWorkbench((state) => state.requestFit);
  const tier = useZoomTier();
  const updateNodeInternals = useUpdateNodeInternals();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [canvasRoot, setCanvasRoot] = useState<ShadowRoot | Document | null>(null);
  const resolvePortalRoot = useCallback((node: HTMLDivElement | null): ShadowRoot | Document | null => {
    const raw = node?.getRootNode();
    if (typeof ShadowRoot !== 'undefined' && raw instanceof ShadowRoot) return raw;
    if (typeof Document !== 'undefined' && raw instanceof Document) return raw;
    return null;
  }, []);
  const setCanvasNode = useCallback((node: HTMLDivElement | null) => {
    canvasRef.current = node;
    const next = resolvePortalRoot(node);
    setCanvasRoot((prev) => (prev === next ? prev : next));
  }, [resolvePortalRoot]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const measuredSizesRef = useRef<Map<string, { width: number; height: number }>>(new Map());
  const liveTierRef = useRef<ZoomTier>(tier);
  const prevTierRef = useRef<ZoomTier>(tier);
  const syncCssZoom = useCallback((zoom: number) => {
    wrapperRef.current?.style.setProperty('--wb-zoom', String(clampZoom(zoom)));
  }, []);
  const blurInlineCanvasEditor = useCallback(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const root = canvasRef.current?.getRootNode();
    const active = (root && 'activeElement' in root ? (root as Document | ShadowRoot).activeElement : null)
      ?? (typeof document !== 'undefined' ? document.activeElement : null);
    if (!(active instanceof HTMLElement) || !wrapper.contains(active)) return;
    if (
      active.matches('[data-research-canvas-draft-input], textarea, input, [contenteditable="true"]')
      && active.closest('[data-canvas-draft-node], [data-workbench-node-id]')
    ) {
      active.blur();
    }
  }, []);
  useEffect(() => {
    measuredSizesRef.current.clear();
  }, [projectId, source]);
  useEffect(() => {
    const prevTier = prevTierRef.current;
    if (prevTier === tier) return;
    prevTierRef.current = tier;
    liveTierRef.current = tier;
    if (shouldBlurCanvasEditorOnTierTransition(prevTier, tier)) {
      blurInlineCanvasEditor();
    }
    const ids = useWorkbench.getState().nodes.map(node => node.id);
    if (ids.length > 0) updateNodeInternals(ids);
  }, [tier, updateNodeInternals, blurInlineCanvasEditor]);
  const instanceRef = useRef<ReactFlowInstance<WorkbenchFlowNode, WorkbenchFlowEdge> | null>(null);
  const cameraOwner = useRef({ source, projectId });
  const [flowReady, setFlowReady] = useState(false);
  const [composerEntry, setComposerEntry] = useState<CanvasComposerEntry | null>(null);
  const [importPrompt, setImportPrompt] = useState<{ position: { x: number; y: number } } | null>(null);
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const [stageBoundaryConfirm, setStageBoundaryConfirm] = useState<{
    need: ExternalImportConfirmationNeed;
    resolve: (confirmed: boolean) => void;
  } | null>(null);
  const sourceReader = useWorkbench((state) => state.sourceReader);
  const relocateSourceNodeId = useWorkbench((state) => state.relocateSourceNodeId);
  const setSourceReaderMode = useWorkbench((state) => state.setSourceReaderMode);
  const clearSourceReaderHighlight = useWorkbench((state) => state.clearSourceReaderHighlight);
  const shellSnapshot = useInspectorShellSnapshot();
  useLayoutEffect(() => {
    const next = resolvePortalRoot(canvasRef.current);
    if (next) setCanvasRoot((prev) => (prev === next ? prev : next));
  }, [ready, importPrompt, quickSearchOpen, sourceReader, stageBoundaryConfirm, relocateSourceNodeId, resolvePortalRoot]);
  useLayoutEffect(() => {
    return defaultInspectorShell.bindSurface({
      getPortalRoot: () => resolvePortalRoot(canvasRef.current),
      getViewportWidth: () => (typeof window !== 'undefined' ? window.innerWidth : 1440),
      focusCanvasNode: (nodeId) => {
        canvasRef.current
          ?.querySelector<HTMLElement>(`[data-workbench-node-id="${CSS.escape(nodeId)}"]`)
          ?.focus({ preventScroll: true });
      },
    });
  }, [resolvePortalRoot]);
  const [fileDragOver, setFileDragOver] = useState(false);
  const [lineageActive, setLineageActive] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const legendControlRef = useRef<HTMLDivElement>(null);
  const legendToggleRef = useRef<HTMLButtonElement>(null);
  const legendPopoverId = useId();
  const pendingZoomRef = useRef<PendingZoomTarget | null>(null);
  const [expandedFoldIds, setExpandedFoldIds] = useState<Set<string>>(() => new Set());
  const [wiring, setWiring] = useState(false);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const drawerWidth = shellSnapshot.width;
  const suppressPaneClickRef = useRef(false);
  const suppressPaneClickTimerRef = useRef<number | null>(null);
  const [contextMenuGuard] = useState(() => createContextMenuSuppressionGuard(
    (callback, delayMs) => window.setTimeout(callback, delayMs),
    (timerId) => window.clearTimeout(timerId),
    300,
  ));
  const suppressNextPaneClick = useCallback(() => {
    suppressPaneClickRef.current = true;
    if (suppressPaneClickTimerRef.current !== null) window.clearTimeout(suppressPaneClickTimerRef.current);
    suppressPaneClickTimerRef.current = window.setTimeout(() => {
      suppressPaneClickRef.current = false;
      suppressPaneClickTimerRef.current = null;
    }, 220);
  }, []);
  useEffect(() => () => {
    if (suppressPaneClickTimerRef.current !== null) window.clearTimeout(suppressPaneClickTimerRef.current);
    contextMenuGuard.clear();
  }, [contextMenuGuard]);
  const [radialWheel, setRadialWheel] = useState<RadialWheelSession | null>(null);
  const radialWheelRef = useRef<RadialWheelSession | null>(null);
  const radialWheelElRef = useRef<HTMLDivElement | null>(null);
  const setRadialWheelState = useCallback((next: RadialWheelSession | null) => {
    radialWheelRef.current = next;
    setRadialWheel(next);
  }, []);
  const closeRadialWheel = useCallback((options?: { restoreFocus?: boolean }) => {
    const result = dismissRadialWheelSession({
      session: radialWheelRef.current,
      restoreFocus: options?.restoreFocus,
      focusTarget: wrapperRef.current,
    });
    if (!result.closed) return;
    radialWheelRef.current = result.next;
    setRadialWheel(result.next);
  }, []);
  const canTriggerBlankPaneRadialWheel = useCallback(
    (
      target: EventTarget | null,
      event: Pick<MouseEvent, 'button' | 'ctrlKey' | 'metaKey' | 'altKey'>,
      ctrlLeftOnly = false,
    ) => {
      if (!canOpenRadialWheel({ readOnly, ungroupedReadOnly, switchingProject, projectRecovery })) return false;
      if (!(target instanceof Element) || !target.matches('.react-flow__pane')) return false;
      return ctrlLeftOnly ? isRadialWheelCtrlLeftClick(event) : isRadialWheelTriggerEvent(event);
    },
    [readOnly, ungroupedReadOnly, switchingProject, projectRecovery],
  );
  useEffect(() => {
    closeRadialWheel();
  }, [projectId, source, readOnly, ungroupedReadOnly, switchingProject, closeRadialWheel]);
  useEffect(() => {
    if (menu !== null) closeRadialWheel();
  }, [menu, closeRadialWheel]);
  useEffect(() => {
    if (!selectedId) setLineageActive(false);
  }, [selectedId]);
  useEffect(() => {
    defaultInspectorShell.ensureStarted();
    const env = getDefaultHostEnvironmentPort();
    const onOpenSearch = () => setQuickSearchOpen(true);
    const offOpenImportMaterials = env.events.onOpenImportMaterials((detail) => {
      const state = useWorkbench.getState();
      if (state.route !== 'canvas' || !canWriteGraph(state, 'graph-edit', { requireReady: true }).ok) return;
      if (state.confirmRequest !== null) return;
      const root = canvasRef.current?.getRootNode();
      const queryRoot = root && typeof (root as ModalDialogQueryRoot).querySelector === 'function'
        ? (root as ModalDialogQueryRoot)
        : null;
      if (hasOpenModalDialog(queryRoot)) return;
      setImportPrompt({ position: detail?.position ?? { x: 160, y: 120 } });
    });
    window.addEventListener('wb-open-quick-search', onOpenSearch);
    return () => {
      window.removeEventListener('wb-open-quick-search', onOpenSearch);
      offOpenImportMaterials();
    };
  }, []);
  useEffect(() => {
    const visit = takeSessionCopyReturn();
    if (visit?.composer && visit.projectId === useWorkbench.getState().projectId) {
      setComposerEntry({ ...visit.composer, sessionCopyCaret: visit.caret });
    } else if (visit?.draftId && visit.caret && visit.projectId === useWorkbench.getState().projectId) {
      queueCardDraftReturn({ projectId: visit.projectId, draftId: visit.draftId, caret: visit.caret });
      useWorkbench.getState().focusNode(visit.draftId);
    }
  }, []);
  const [cameraReady, setCameraReady] = useState(() => restoredViewport && fitRequest <= fitHandledNonce);
  const requestReturnFocus = useRef<{ id: string; nonce: number } | null>(null);
  const [surfaceWidth, setSurfaceWidth] = useState(0);
  useEffect(() => {
    const element = bodyRef.current;
    if (element === null) return;
    const measure = () => setSurfaceWidth(element.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!cameraReady) return;
    const perf = workbenchPerf();
    if (perf.cameraReady === undefined) perf.cameraReady = performance.now();
  }, [cameraReady]);
  const selectedNode = selectedIds.length === 1 && selectedId !== null
    ? nodes.find((node) => node.id === selectedId)
    : undefined;
  const relationReadingOwner = useMemo(() => source === 'project' && !switchingProject
    ? canvasRelationReadingOwner(projectId, selectedNode?.id, selectedNode?.data.record) : null,
  [source, switchingProject, projectId, selectedNode?.id, selectedNode?.data.record]);
  const {
    sourceReaderNode,
    sourceReaderOpen,
    drawerNode,
    drawerOpen,
    activeDrawerNodeId,
  } = useMemo(
    () => resolveInspectorShellView(shellSnapshot, { nodes, sourceReader }),
    [shellSnapshot, nodes, sourceReader],
  );
  useEffect(() => {
    setLegendOpen(false);
  }, [projectId, source]);
  useEffect(() => {
    if (nodes.length === 0 && legendOpen) setLegendOpen(false);
  }, [nodes.length, legendOpen]);
  useEffect(() => {
    if (!legendOpen) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const container = legendControlRef.current;
      if (container && event.composedPath().includes(container)) return;
      setLegendOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setLegendOpen(false);
      legendToggleRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [legendOpen]);
  const inspectorOverlay = isInspectorOverlayWidth(surfaceWidth);
  const inspectorMode: 'docked' | 'overlay' = inspectorOverlay ? 'overlay' : 'docked';
  const inspectorWidth = !inspectorOverlay && (drawerOpen || (sourceReaderOpen && sourceReader?.mode === 'drawer'))
    ? drawerWidth
    : 0;
  const inspectorWidthRef = useRef(inspectorWidth);
  const inspectorOverlayRef = useRef(inspectorOverlay);
  useLayoutEffect(() => {
    inspectorWidthRef.current = inspectorWidth;
    inspectorOverlayRef.current = inspectorOverlay;
  }, [inspectorWidth, inspectorOverlay]);

  const safeRect = useCallback((executionPanelLeft?: number | null) => {
    const wrapperRect = wrapperRef.current?.getBoundingClientRect();
    if (wrapperRect === undefined) return null;
    const bodyRect = bodyRef.current?.getBoundingClientRect() ?? null;
    const isOverlay = inspectorOverlayRef.current;
    const drawerEl = isOverlay
      ? null
      : bodyRef.current?.querySelector<HTMLElement>('[data-canvas-right-drawer], [data-source-reader-drawer]');
    const drawerDomRect = drawerEl?.getBoundingClientRect() ?? null;
    const domInspectorWidth = isOverlay ? 0 : Number(bodyRef.current?.dataset.workbenchInspectorWidth ?? 0);
    const effectiveInspectorWidth = isOverlay
      ? 0
      : Math.max(
          inspectorWidthRef.current,
          Number.isFinite(domInspectorWidth) ? domInspectorWidth : 0,
        );
    const bottomHudEl = wrapperRef.current?.querySelector<HTMLElement>('.wb-canvas-bottom-hud');
    const bottomHudRect = bottomHudEl?.getBoundingClientRect() ?? null;
    const bottomHudHeight = bottomHudRect && bottomHudRect.height > 0
      ? Math.max(0, wrapperRect.bottom - bottomHudRect.top)
      : 0;
    const state = useWorkbench.getState();
    return computeCanvasSafeRect({
      wrapperRect,
      bodyRect,
      drawerRect: drawerDomRect && drawerDomRect.width > 0
        ? { left: drawerDomRect.left, width: drawerDomRect.width }
        : null,
      inspectorWidth: effectiveInspectorWidth,
      toastOpen: state.toasts.length > 0,
      executionPanelLeft,
      bottomHudHeight,
    });
  }, []);

  const topology = useMemo(
    () => buildCanvasContextTopology(nodes, edges),
    [nodes, edges],
  );
  const lineage = useMemo(
    () => (lineageActive && selectedId ? topology.getSemanticLineagePath(selectedId) : null),
    [lineageActive, selectedId, topology],
  );
  const lineageHud = useMemo(
    () => resolveLineageHudState({ lineageActive, selectedId, lineage, nodes }),
    [lineageActive, selectedId, lineage, nodes],
  );
  // Highlight actual upstream context whenever an unsent draft node is selected (respecting Output Citation single-node cuts).
  const activeContextHighlight = useMemo(
    () => topology.getDraftContextHighlight(selectedNode),
    [selectedNode, topology],
  );
  const effectiveSemanticLineage = useMemo<SemanticLineagePath | null>(() => {
    if (lineage !== null && lineageHud.shouldDimGraph) return lineage;
    if (activeContextHighlight !== null) {
      return draftContextHighlightToSemanticLineage(activeContextHighlight);
    }
    return null;
  }, [lineage, lineageHud.shouldDimGraph, activeContextHighlight]);
  const premiseDriftMap = useMemo(
    () => computePremiseDriftMap(nodes, edges, topology),
    [nodes, edges, topology],
  );
  useEffect(() => {
    setExpandedFoldIds(new Set());
  }, [projectId, source]);

  // Workspace binding, onboarding, post-bind flush/probe, and visibility-scoped SSE are
  // owned by the route-independent headless coordinator (`defaultWorkspaceBindingCoordinator`).
  // CanvasRoute only ensures it is started (never tearing it down on unmount).
  useEffect(() => {
    defaultWorkspaceBindingCoordinator.ensureStarted();
  }, []);

  const spotlight = useMemo(() => computeSpotlightDimmed({
    nodes,
    edges,
    selectedId,
    frontierIds: phytorySnapshot?.frontierIds ?? [],
    attentionIds: phytorySnapshot?.attentionIds ?? [],
    lens: canvasLens,
  }), [nodes, edges, selectedId, phytorySnapshot?.frontierIds, phytorySnapshot?.attentionIds, canvasLens]);
  const activeWireEdge = useMemo(
    () => edges.find(edge => edge.id === (hoveredEdgeId ?? selectedEdgeId)) ?? null,
    [edges, hoveredEdgeId, selectedEdgeId],
  );
  const foldInfo = useMemo(() => {
    if (tier === 'work') return { chains: [] as string[][], hiddenToFold: new Map<string, string>() };
    const chains = collectFoldableChains(nodes, edges, expandedFoldIds, selectedId);
    const hiddenToFold = new Map<string, string>();
    for (const chain of chains) {
      const foldId = `fold:${chain[0]}`;
      for (const id of chain) hiddenToFold.set(id, foldId);
    }
    return { chains, hiddenToFold };
  }, [tier, nodes, edges, expandedFoldIds, selectedId]);
  const flowNodes = useMemo(() => {
    const rendered = flowStore.getState().nodeLookup;
    const base = nodes
      .filter(node => !foldInfo.hiddenToFold.has(node.id))
      .map(node => {
        const previous = rendered.get(node.id);
        const measured = previous?.data === node.data ? previous.measured : undefined;
        const faded = effectiveSemanticLineage !== null && !effectiveSemanticLineage.nodeIds.has(node.id);
        const highlighted = activeContextHighlight !== null && activeContextHighlight.nodeIds.has(node.id) && node.id !== selectedNode?.id;
        const endpoint = activeWireEdge !== null && (activeWireEdge.source === node.id || activeWireEdge.target === node.id);
        const spotlightDimmed = spotlight.active && spotlight.dimmedNodeIds.has(node.id);
        const lineageNodeRole = effectiveSemanticLineage === null
          ? null
          : effectiveSemanticLineage.focalNodeId === node.id
            ? 'focal'
            : resolveSemanticNodeRole(effectiveSemanticLineage, node.id);
        const built = flowNode(node, selectedIds.includes(node.id), tier, measured, faded, endpoint, spotlightDimmed, lineageNodeRole);
        if (highlighted) {
          built.className = `${built.className ?? ''} is-context-highlighted`;
          built.zIndex = 12;
        } else if (faded) {
          built.zIndex = 0;
        }
        return built;
      });
    for (const chain of foldInfo.chains) {
      const mid = nodes.find(item => item.id === chain[Math.floor((chain.length - 1) / 2)]);
      if (!mid) continue;
      const foldId = `fold:${chain[0]}`;
      base.push({
        id: foldId,
        type: 'workbench',
        position: mid.position,
        draggable: false,
        selectable: false,
        data: {
          ...mid.data,
          foldChain: {
            count: chain.length,
            expand: () => setExpandedFoldIds(prev => new Set([...prev, ...chain])),
          },
        } as WorkbenchNode['data'],
        style: { width: NODE_WIDTH, pointerEvents: 'all' },
        className: 'wb-flow-node wb-flow-node--fold',
      });
    }
    return base;
  }, [flowStore, nodes, selectedIds, tier, effectiveSemanticLineage, activeWireEdge, foldInfo, activeContextHighlight, selectedNode, spotlight]);
  useEffect(() => {
    if (tier === 'work' && expandedFoldIds.size > 0) {
      setExpandedFoldIds(new Set());
    }
  }, [tier, expandedFoldIds.size]);
  const visit = focusRequest?.id === selectedNode?.id ? focusRequest?.verificationVisit : undefined;
  const pathSelection = (visit || selectedNode?.data.questionDraft?.researchRevision?.verification)
    ? selectedNode?.id : undefined;
  const verificationPath = useMemo(() => pathSelection
    ? verificationPathEdges({ projectId, source, nodes, switchingProject }, edges, pathSelection, visit) : null,
  [projectId, source, nodes, switchingProject, edges, pathSelection, visit]);
  const flowEdges = useMemo<WorkbenchFlowEdge[]>(() => {
    const removed = new Set(nodes.filter(node => node.data.sessionCopyRemoved === true).map(node => node.id));
    const result: WorkbenchFlowEdge[] = [];
    for (const edge of edges) {
      const mappedSource = foldInfo.hiddenToFold.get(edge.source) ?? edge.source;
      const mappedTarget = foldInfo.hiddenToFold.get(edge.target) ?? edge.target;
      if (mappedSource === mappedTarget) continue;
      const lineageState = effectiveSemanticLineage === null ? 'none' : effectiveSemanticLineage.edgeIds.has(edge.id) ? 'active' : 'muted';
      const lineageEdgeRole = lineageState === 'active' ? resolveSemanticEdgeRole(effectiveSemanticLineage, edge.id) : null;
      const mappedEdge = mappedSource === edge.source && mappedTarget === edge.target
        ? edge
        : { ...edge, source: mappedSource, target: mappedTarget };
      result.push({
        ...flowEdge(
          mappedEdge,
          selectedEdgeId === edge.id,
          canvasWritable,
          verificationPath?.includes(edge.id) ?? false,
          nodes,
          topology,
          lineageState,
          spotlight.active && spotlight.dimmedEdgeIds.has(edge.id),
          lineageEdgeRole,
        ),
        hidden: removed.has(edge.source) || removed.has(edge.target),
      });
    }
    return result;
  }, [edges, nodes, topology, selectedEdgeId, canvasWritable, verificationPath, effectiveSemanticLineage, foldInfo, spotlight]);

  const fitAll = useCallback(async (instance: ReactFlowInstance<WorkbenchFlowNode, WorkbenchFlowEdge>) => {
    const current = useWorkbench.getState().nodes;
    if (current.length === 0) {
      setCameraReady(true);
      return;
    }
    const safe = safeRect();
    if (safe === null) return;
    const rects = current.map(nodeRect);
    const next = computeFitAllViewport(rects, safe, {
      minZoom: ZOOM_MIN,
      maxZoom: 1,
      paddingFactor: 0.9,
    });
    pendingZoomRef.current = null;
    await instance.setViewport(next, { duration: 0 });
    syncCssZoom(next.zoom);
    setViewport(next);
    setCameraReady(true);
  }, [safeRect, setViewport, syncCssZoom]);

  const focusOnNode = useCallback(async (
    instance: ReactFlowInstance<WorkbenchFlowNode, WorkbenchFlowEdge>,
    node: WorkbenchNode,
    reserveExecutionPanel: boolean,
    targetZoom?: number,
  ) => {
    let executionPanelLeft: number | null = null;
    if (reserveExecutionPanel && node.data.questionDraft && wrapperRef.current) {
      const panel = canvasRef.current?.querySelector<HTMLElement>('[data-canvas-execution-panel]');
      if (panel?.dataset.canvasExecutionPanel === node.id) {
        executionPanelLeft = panel.getBoundingClientRect().left;
      }
    }
    const safe = safeRect(executionPanelLeft);
    if (safe === null) return;
    const rect = nodeRect(node);
    const isFrame = node.data.kind === 'frame';
    const internal = flowStore.getState().nodeLookup.get(node.id);
    const measuredWidth = internal?.measured?.width;
    const measuredHeight = internal?.measured?.height;
    const fallbackDraftHeight = isUnsentCanvasDraftNode(node)
      ? Math.max(rect.height, 340)
      : rect.height;
    const effectiveRect = {
      x: rect.x,
      y: rect.y,
      width: Math.max(1, measuredWidth && measuredWidth > 0 ? measuredWidth : rect.width),
      height: Math.max(1, measuredHeight && measuredHeight > 0 ? measuredHeight : fallbackDraftHeight),
    };
    const next = computeFocusNodeViewport(effectiveRect, safe, {
      currentZoom: instance.getZoom(),
      minZoom: ZOOM_MIN,
      maxZoom: ZOOM_MAX,
      exitOverviewZoom: EXIT_OVERVIEW_ZOOM,
      composed: node.data.canvasResearchView !== undefined,
      isFrame,
      targetZoom,
    });
    pendingZoomRef.current = null;
    await instance.setViewport(next, { duration: 250 });
    syncCssZoom(next.zoom);
    setViewport(next);
    setCameraReady(true);
  }, [flowStore, safeRect, setViewport, syncCssZoom]);

  const prevDrawerRevealRef = useRef<{ nodeId: string | null; width: number }>({ nodeId: null, width: 0 });
  useEffect(() => {
    const activeDrawerNodeId = drawerOpen && drawerNode ? drawerNode.id : null;
    const prev = prevDrawerRevealRef.current;
    prevDrawerRevealRef.current = { nodeId: activeDrawerNodeId, width: inspectorWidth };
    if (!flowReady || !activeDrawerNodeId || inspectorWidth <= 0) return;
    const openedOrWidened = prev.nodeId !== activeDrawerNodeId || inspectorWidth > prev.width;
    if (!openedOrWidened) return;
    const instance = instanceRef.current;
    if (!instance || !drawerNode) return;
    const frameId = requestAnimationFrame(() => {
      const safe = safeRect();
      if (!safe) return;
      const next = computeDrawerRevealPan(instance.getViewport(), nodeRect(drawerNode), safe);
      if (!next) return;
      void instance.setViewport(next, { duration: 180 });
      syncCssZoom(next.zoom);
      setViewport(next);
    });
    return () => cancelAnimationFrame(frameId);
  }, [drawerOpen, drawerNode, inspectorWidth, flowReady, safeRect, setViewport, syncCssZoom]);

  const onNodesChange = useCallback((changes: NodeChange<WorkbenchFlowNode>[]) => {
    const selectChanges = changes.filter((change) => change.type === 'select');
    if (selectChanges.length > 0 && !suppressPaneClickRef.current) {
      const current = new Set(useWorkbench.getState().selectedIds);
      let primary: string | null = null;
      for (const change of selectChanges) {
        if (change.selected) {
          current.add(change.id);
          primary = change.id;
        } else {
          current.delete(change.id);
        }
      }
      const ids = [...current];
      setSelection(ids, primary ?? (ids.length === 0 ? null : ids[ids.length - 1]));
    }
    const dimensionMeasurements: Array<{ id: string; width: number; height: number }> = [];
    for (const change of changes) {
      if (change.type === 'position' && change.position !== undefined) {
        moveNode(change.id, change.position);
      } else if (change.type === 'dimensions' && change.dimensions !== undefined) {
        dimensionMeasurements.push({
          id: change.id,
          width: change.dimensions.width,
          height: change.dimensions.height,
        });
        const rendered = flowStore.getState().nodeLookup.get(change.id);
        if (tier === 'work' && rendered !== undefined) rememberCanvasCardSize(rendered.data, change.dimensions);
        if (change.resizing === true) resizeNode(change.id, change.dimensions.width, change.dimensions.height);
      }
    }
    const resizedIds = collectResizedNodeIds(measuredSizesRef.current, dimensionMeasurements);
    if (resizedIds.length > 0) updateNodeInternals(resizedIds);
  }, [moveNode, resizeNode, setSelection, flowStore, tier, updateNodeInternals]);

  const onEdgesChange = useCallback((changes: EdgeChange<WorkbenchFlowEdge>[]) => {
    const selectChanges = changes.filter((change) => change.type === 'select');
    if (selectChanges.length === 0) return;
    let selected: string | null = null;
    for (const change of selectChanges) {
      if (change.selected) selected = change.id;
    }
    selectEdge(selected);
  }, [selectEdge]);

  const onMoveEnd = useCallback<OnMoveEnd>((_event, next) => {
    setViewport({ x: next.x, y: next.y, zoom: clampZoom(next.zoom) });
    setCameraReady(true);
  }, [setViewport]);

  const onMove = useCallback<OnMove>((_event, next) => {
    syncCssZoom(next.zoom);
    const nextTier = computeNextZoomTier(liveTierRef.current, next.zoom);
    if (shouldBlurCanvasEditorOnTierTransition(liveTierRef.current, nextTier)) {
      blurInlineCanvasEditor();
    }
    liveTierRef.current = nextTier;
  }, [blurInlineCanvasEditor, syncCssZoom]);

  const onInit = useCallback((instance: ReactFlowInstance<WorkbenchFlowNode, WorkbenchFlowEdge>) => {
    instanceRef.current = instance;
    setFlowReady(true);
    syncCssZoom(instance.getViewport().zoom);
    applyCanvasCameraInit({
      state: useWorkbench.getState(),
      restoredViewport,
      markFitHandled,
      fitAll: () => { void fitAll(instance); },
      setCameraReady,
    });
  }, [fitAll, markFitHandled, restoredViewport, syncCssZoom]);

  useEffect(() => {
    const instance = instanceRef.current;
    if (instance === null || !flowReady) return;
    if (cameraOwner.current.source !== source || cameraOwner.current.projectId !== projectId) {
      cameraOwner.current = { source, projectId };
      const view = useWorkbench.getState();
      const hasPendingFit = view.fitRequest > view.fitHandledNonce;
      if (hasPendingFit) {
        markFitHandled(view.fitRequest);
      }
      // Restore only the camera. Remounting the route would discard an open
      // question composer when it creates its first project.
      void instance.setViewport(view.viewport, { duration: 0 }).then(() => {
        const current = useWorkbench.getState();
        if (current.projectId !== projectId || current.source !== source) return;
        syncCssZoom(view.viewport.zoom);
        if (view.restoredViewport && !hasPendingFit) setCameraReady(true);
        else void fitAll(instance);
      });
      return;
    }
    if (fitRequest <= fitHandledNonce) return;
    markFitHandled(fitRequest);
    void fitAll(instance);
  }, [fitAll, fitHandledNonce, fitRequest, flowReady, markFitHandled, projectId, source, syncCssZoom]);

  useEffect(() => {
    if (!flowReady) return;
    if (focusRequest === null || focusRequest.nonce <= focusHandledNonce) return;
    const node = useWorkbench.getState().nodes.find((candidate) => candidate.id === focusRequest.id);
    const instance = instanceRef.current;
    if (node === undefined || instance === null) return;
    const owner = useWorkbench.getState();
    markFocusHandled(focusRequest.nonce);
    void focusOnNode(instance, node, !!(focusRequest.verificationVisit || focusRequest.draftInput), focusRequest.zoom).then(() => {
      const state = useWorkbench.getState();
      if (state.projectId !== owner.projectId || state.source !== owner.source || state.switchingProject
        || (!focusRequest.preserveSelection && state.selectedId !== node.id)
        || state.focusRequest?.nonce !== focusRequest.nonce
        || focusRequest.savedEvidence || focusRequest.researchLocator) return;
      // Restore only after the camera has settled: React Flow may remount the
      // card while measuring it, losing an earlier focus and selection.
      requestAnimationFrame(() => {
        const current = useWorkbench.getState();
        if (!current.projectId || current.projectId !== owner.projectId || current.source !== owner.source
          || current.switchingProject
          || (!focusRequest.preserveSelection && current.selectedId !== node.id)
          || current.focusRequest?.nonce !== focusRequest.nonce) return;
        const field = canvasRef.current?.querySelector<HTMLTextAreaElement>(`[data-research-canvas-draft-input="${CSS.escape(node.id)}"]`);
        if (!field || field.disabled) return;
        const caret = takeCardDraftReturn(current.projectId, node.id);
        if (!caret && !focusRequest.draftInput) return;
        field.focus({ preventScroll: true });
        if (caret) field.setSelectionRange(caret.start, caret.end);
      });
      if (requestReturnFocus.current?.id !== node.id || requestReturnFocus.current.nonce !== focusRequest.nonce) return;
      requestReturnFocus.current = null;
      // Native navigation to the answer's own request returns keyboard focus
      // to that exact card. Saved readers and scientific locators own their
      // own focus; camera completion must not take it back from them.
      canvasRef.current?.querySelector<HTMLElement>(`[data-workbench-node-id="${CSS.escape(node.id)}"]`)?.focus({ preventScroll: true });
    });
  }, [flowReady, focusHandledNonce, focusOnNode, focusRequest, markFocusHandled]);

  const openResearchComposer = useCallback((entry: CanvasComposerEntry = {}) => {
    setComposerEntry(entry);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && (wireGesture.current || flowStore.getState().connectionClickStartHandle)) {
        event.preventDefault();
        cancelWire();
        return;
      }
      if (composerEntry !== null) return;
      const modalState = useWorkbench.getState();
      if (
        modalState.deleteBoundaryConfirm !== null
        || modalState.workItemDeleteConfirm !== null
        || modalState.promotionPrompt !== null
        || modalState.triageCreatePromptOpen
        || modalState.confirmRequest !== null
      ) return;
      const origin = event.composedPath()[0] ?? event.target;
      const target = origin instanceof Element ? origin : null;
      if (target?.closest('input,textarea,select,[contenteditable="true"],dialog,[data-confirm-dialog]')) return;
      if (target?.closest('[data-inspector-panel], [data-timeline-bar]')) return;
      const meta = event.metaKey || event.ctrlKey;
      if (meta && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (meta && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        redo();
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        const state = useWorkbench.getState();
        if (!canWriteGraph(state, 'graph-edit').ok) return;
        if (state.selectedIds.length === 0 && state.selectedEdgeId === null) return;
        event.preventDefault();
        const edge = state.edges.find(item => item.id === state.selectedEdgeId);
        if (edge && isBranchReferenceEdge(edge, state.nodes)) {
          try { removeBranchReference(edge.target, edge.source); }
          catch (error) { state.notify('error', error instanceof Error ? error.message : String(error)); }
          return;
        }
        deleteSelection();
        return;
      }
      if (event.key === 'Escape') {
        closeMenu();
        clearSelection();
        return;
      }
      if (!meta && !event.altKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        requestFit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cancelWire, flowStore, clearSelection, closeMenu, composerEntry, deleteSelection, redo, requestFit, undo]);

  const launchInlineNode = useCallback((options?: {
    position?: { x: number; y: number };
    initialText?: string;
    onCreatedDraft?: (draftId: string) => void;
  }) => {
    if (!canvasWritable) return;
    void launchInlineThoughtOnCanvas({
      position: options?.position,
      initialText: options?.initialText,
      onCreatedDraft: (draftId) => {
        options?.onCreatedDraft?.(draftId);
        window.setTimeout(() => {
          const field = canvasRef.current?.querySelector<HTMLTextAreaElement>(`[data-research-canvas-draft-input="${CSS.escape(draftId)}"]`);
          if (!field || field.disabled) return;
          const root = field.getRootNode?.() as Document | ShadowRoot | undefined;
          if (root && 'activeElement' in root && root.activeElement === field) return;
          focusDraftTextareaAtEnd(field);
        }, 80);
      },
      onFallback: (position) => {
        openResearchComposer(position ? { position } : {});
      },
    });
  }, [openResearchComposer, canvasWritable]);

  const launchFanInInlineNode = useCallback((sourceIds: string[]) => {
    if (!canvasWritable) return;
    try {
      const draftId = openFanInDraft(sourceIds);
      window.setTimeout(() => {
        const field = canvasRef.current?.querySelector<HTMLTextAreaElement>(`[data-research-canvas-draft-input="${CSS.escape(draftId)}"]`);
        if (field && !field.disabled) field.focus({ preventScroll: true });
      }, 80);
    } catch (error) {
      useWorkbench.getState().notify('error', error instanceof Error ? error.message : String(error));
    }
  }, [canvasWritable]);

  const resolveViewportCenterPosition = useCallback((offsetX = 0, offsetY = 0): { x: number; y: number } | undefined => {
    const rect = wrapperRef.current?.getBoundingClientRect();
    if (!rect || !instanceRef.current) return undefined;
    const center = instanceRef.current.screenToFlowPosition({
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    });
    return { x: Math.round(center.x + offsetX), y: Math.round(center.y + offsetY) };
  }, []);

  const createNoteAt = useCallback((position?: { x: number; y: number }) => {
    if (!canvasWritable) return;
    const addNote = () => {
      const pos = position ?? resolveViewportCenterPosition(-NODE_WIDTH / 2, -110);
      useWorkbench.getState().createNoteNode(undefined, pos ? { position: pos } : undefined);
    };
    const state = useWorkbench.getState();
    if (state.source !== 'project' || !state.projectId) {
      void state.createCanvas().then(createdId => {
        if (createdId) addNote();
      });
      return;
    }
    addNote();
  }, [canvasWritable, resolveViewportCenterPosition]);

  const voiceSnap = useVoiceOrchestratorSnapshot(voiceOrchestrator);
  const canvasVoiceCaptureRef = useRef<LiveVoiceCaptureSession | null>(null);
  const [canvasVoiceMicDenied, setCanvasVoiceMicDenied] = useState(false);

  const canvasVoiceTargets = useMemo(
    () => buildCanvasVoiceCatalog({ nodes, edges, selectedIds, selectedId, focusRequest }).map((item) => ({
      nodeId: item.nodeId,
      title: item.title,
    })),
    [nodes, edges, selectedIds, selectedId, focusRequest],
  );

  useEffect(() => {
    const unbind = bindCanvasVoiceToOrchestrator(voiceOrchestrator, {
      resolveViewportAnchor: () => resolveViewportCenterPosition(-NODE_WIDTH / 2, -110),
    });
    return () => {
      unbind();
      const activeCapture = canvasVoiceCaptureRef.current;
      canvasVoiceCaptureRef.current = null;
      if (activeCapture) {
        void activeCapture.stop();
      }
    };
  }, [resolveViewportCenterPosition]);

  const handleToggleCanvasLiveVoice = useCallback(async () => {
    const isEn = locale === 'en';
    if ((voiceSnap.listening && voiceSnap.mode === 'canvas') || canvasVoiceCaptureRef.current?.isActive()) {
      const activeCapture = canvasVoiceCaptureRef.current;
      canvasVoiceCaptureRef.current = null;
      if (activeCapture) {
        await activeCapture.stop();
      } else {
        voiceOrchestrator.stopListening();
      }
      return;
    }

    setCanvasVoiceMicDenied(false);
    const env = getDefaultHostEnvironmentPort();
    const capBridge = env.getDesktopBridge()?.capabilities;
    if (capBridge) {
      try {
        const cap = await capBridge.get();
        if (cap && !cap.effective.voiceListeningEnabled) {
          voiceOrchestrator.setError(
            isEn
              ? 'Live Voice Listening is off. Enable it in Settings → Advanced → Desktop Perception.'
              : '实时语音监听尚未开启，请先前往「设置 → 高级与诊断 → 桌面感知与受控操控」开启开关。',
          );
          return;
        }
      } catch {
        /* ignore capability probe failure */
      }
    }

    const capture = createLiveVoiceCaptureSession({
      orchestrator: voiceOrchestrator,
      env,
      mode: 'canvas',
      sessionId: null,
      workspaceId: phytoryWorkspaceId,
      language: locale === 'en' ? 'en' : 'auto',
    });
    canvasVoiceCaptureRef.current = capture;
    const started = await capture.start();
    if (!started.ok) {
      canvasVoiceCaptureRef.current = null;
      if (started.code === 'MICROPHONE_PERMISSION_DENIED') {
        setCanvasVoiceMicDenied(true);
        return;
      }
      if (started.code === 'MODEL_NOT_PREPARED') {
        voiceOrchestrator.setError(
          isEn
            ? 'Local SenseVoice model is not prepared yet. Download or import it in Settings → Live Voice Models.'
            : '本地 SenseVoice 模型尚未准备，请先前往「设置 → 实时语音模型与麦克风」按需下载或离线导入。',
        );
        return;
      }
      voiceOrchestrator.setError(
        started.message
          || (isEn ? 'Unable to start Live Voice Listening.' : '无法启动实时语音监听，请检查麦克风与语音引擎状态。'),
      );
    }
  }, [voiceSnap.listening, voiceSnap.mode, locale, phytoryWorkspaceId]);

  const handleOpenCanvasVoiceMicSettings = useCallback(() => {
    const permBridge = getDefaultHostEnvironmentPort().getDesktopBridge()?.permissions;
    if (permBridge && typeof permBridge.openSystemSettings === 'function') {
      void permBridge.openSystemSettings('microphone');
    }
  }, []);

  const handleOverrideCanvasVoiceTarget = useCallback((nextNodeId: string) => {
    const live = useWorkbench.getState();
    const catalog = buildCanvasVoiceCatalog(live);
    const nextNode = catalog.find((item) => item.nodeId === nextNodeId);
    const current = voiceOrchestrator.getSnapshot().countdownAction;
    if (!nextNode || !current) return;
    const currentPayload = (current.payload ?? {}) as { decision?: Record<string, unknown>; expect?: unknown };
    const prevCommand = typeof currentPayload.decision?.command === 'string'
      ? currentPayload.decision.command
      : current.kind;
    const effectiveCommand = prevCommand === 'create_thought'
      ? (nextNode.running ? 'queue_followup' : 'followup_node')
      : (prevCommand === 'followup_node' && nextNode.running ? 'queue_followup' : prevCommand);
    const nextDecision = {
      ...(currentPayload.decision ?? {}),
      command: effectiveCommand,
      targetNodeId: nextNode.nodeId,
      highImpact: effectiveCommand === 'delete_node'
        || effectiveCommand === 'toggle_rejection'
        || effectiveCommand === 'promote_node'
        || effectiveCommand === 'interrupt_node',
      reasonCode: 'user_override_target',
    };
    voiceOrchestrator.overrideCountdownAction({
      kind: effectiveCommand,
      label: formatCanvasVoiceActionLabel(nextDecision as never, nextNode, live.locale),
      targetLabel: nextNode.title,
      targetNodeId: nextNode.nodeId,
      highImpact: nextDecision.highImpact,
      payload: {
        ...currentPayload,
        decision: nextDecision,
      },
    });
  }, []);

  const handleOverrideCanvasVoiceToThought = useCallback(() => {
    const live = useWorkbench.getState();
    const current = voiceOrchestrator.getSnapshot().countdownAction;
    if (!current) return;
    const currentPayload = (current.payload ?? {}) as { expect?: unknown };
    const nextDecision = {
      command: 'create_thought' as const,
      targetNodeId: null,
      highImpact: false,
      reasonCode: 'user_override_create_thought',
    };
    voiceOrchestrator.overrideCountdownAction({
      kind: 'create_thought',
      label: formatCanvasVoiceActionLabel(nextDecision, null, live.locale),
      targetLabel: null,
      targetNodeId: null,
      highImpact: false,
      payload: {
        ...currentPayload,
        decision: nextDecision,
      },
    });
  }, []);

  const handleOverrideCanvasVoiceToNote = useCallback(() => {
    const live = useWorkbench.getState();
    const current = voiceOrchestrator.getSnapshot().countdownAction;
    if (!current) return;
    const currentPayload = (current.payload ?? {}) as { expect?: unknown };
    const nextDecision = {
      command: 'create_note' as const,
      targetNodeId: current.targetNodeId ?? null,
      highImpact: false,
      reasonCode: 'user_override_create_note',
    };
    voiceOrchestrator.overrideCountdownAction({
      kind: 'create_note',
      label: formatCanvasVoiceActionLabel(nextDecision, null, live.locale),
      targetLabel: current.targetLabel,
      targetNodeId: current.targetNodeId ?? null,
      highImpact: false,
      payload: {
        ...currentPayload,
        decision: nextDecision,
      },
    });
  }, []);

  const createFrameAt = useCallback((position?: { x: number; y: number }) => {
    if (!canvasWritable) return;
    const addFrame = () => {
      const state = useWorkbench.getState();
      if (state.source !== 'project') return;
      const pos = position ?? resolveViewportCenterPosition(-FRAME_DEFAULT_WIDTH / 2, -FRAME_DEFAULT_HEIGHT / 2);
      state.createFrame(pos);
    };
    const state = useWorkbench.getState();
    if (state.source !== 'project' || !state.projectId) {
      void state.createCanvas().then(createdId => {
        if (createdId) addFrame();
      });
      return;
    }
    addFrame();
  }, [canvasWritable, resolveViewportCenterPosition]);

  const executeRadialAction = useCallback((action: RadialWheelAction['id'], position: { x: number; y: number }) => {
    closeRadialWheel();
    if (!canOpenRadialWheel({ readOnly, ungroupedReadOnly, switchingProject, projectRecovery })) return;
    if (action === 'root') {
      launchInlineNode({ position });
    } else if (action === 'note') {
      createNoteAt(position);
    } else if (action === 'frame') {
      createFrameAt(position);
    } else {
      setImportPrompt({ position });
    }
  }, [closeRadialWheel, createFrameAt, createNoteAt, launchInlineNode, readOnly, ungroupedReadOnly, switchingProject, projectRecovery]);

  const handleAssignUngroupedWorkspace = useCallback(async (targetWorkspaceId: string, displayTitle: string) => {
    if (!projectId || !targetWorkspaceId || assigningWorkspaceId !== null) return;
    setAssigningWorkspaceId(targetWorkspaceId);
    try {
      const res = await defaultWorkspaceBindingCoordinator.moveCanvasToWorkspace(projectId, targetWorkspaceId);
      if (res.ok) {
        useWorkbench.getState().notify('success', copy.ungrouped.assignedNotice(displayTitle));
      } else {
        useWorkbench.getState().notify('error', res.error ?? copy.ungrouped.assignFailed);
      }
    } catch (caught: unknown) {
      useWorkbench.getState().notify(
        'error',
        caught instanceof Error ? caught.message : copy.ungrouped.assignFailed,
      );
    } finally {
      setAssigningWorkspaceId(null);
    }
  }, [projectId, assigningWorkspaceId, copy.ungrouped]);

  const radialWheelOpen = radialWheel !== null;
  useEffect(() => {
    if (!radialWheelOpen) return;
    const onPointerMove = (event: PointerEvent) => {
      const current = radialWheelRef.current;
      if (!current) return;
      if (current.phase === 'dragging' && current.pointerId !== null && event.pointerId !== current.pointerId) return;
      const next = updateRadialWheelPointer(current, event.clientX, event.clientY);
      if (next !== current) setRadialWheelState(next);
    };
    const onPointerUp = (event: PointerEvent) => {
      const current = radialWheelRef.current;
      if (!current || current.phase !== 'dragging') return;
      if (current.pointerId !== null && event.pointerId !== current.pointerId) return;
      suppressNextPaneClick();
      contextMenuGuard.arm();
      const resolved = releaseRadialWheelPointer(current, event.clientX, event.clientY);
      if (resolved.action && resolved.position) {
        executeRadialAction(resolved.action, resolved.position);
        return;
      }
      setRadialWheelState(resolved.next);
    };
    const onPointerCancel = () => {
      if (radialWheelRef.current?.phase === 'dragging') {
        contextMenuGuard.arm();
        closeRadialWheel();
      }
    };
    const onOutsidePointerDown = (event: PointerEvent) => {
      const current = radialWheelRef.current;
      if (!current || current.phase !== 'pinned') return;
      const wheelEl = radialWheelElRef.current;
      if (wheelEl && event.composedPath().includes(wheelEl)) return;
      closeRadialWheel();
    };
    const onEscapeKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeRadialWheel({ restoreFocus: true });
    };
    const onBlur = () => closeRadialWheel();

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    document.addEventListener('pointerdown', onOutsidePointerDown, true);
    window.addEventListener('keydown', onEscapeKeyDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      document.removeEventListener('pointerdown', onOutsidePointerDown, true);
      window.removeEventListener('keydown', onEscapeKeyDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [radialWheelOpen, closeRadialWheel, contextMenuGuard, executeRadialAction, setRadialWheelState, suppressNextPaneClick]);

  const handleStageFileDrop = useCallback(async (captured: CapturedDropData, clientX: number, clientY: number) => {
    if ((captured.items.length === 0 && captured.files.length === 0) || !canvasWritable) return;
    let state = useWorkbench.getState();
    let targetProjectId = state.source === 'project' ? state.projectId : null;
    if (!targetProjectId) {
      targetProjectId = await state.createCanvas();
      if (!targetProjectId) return;
    }
    const flowPos = instanceRef.current?.screenToFlowPosition({ x: clientX, y: clientY }) ?? { x: 160, y: 120 };
    try {
      const batches = await extractDropMaterialBatches(captured);
      if (batches.length === 0) {
        const dropCopy = getCanvasCopy(useWorkbench.getState().locale);
        useWorkbench.getState().notify('info', dropCopy.hud.dropNoFiles);
        return;
      }
      const result = await importBatchToCanvas(batches, targetProjectId, flowPos, {
        layout: 'spread',
        workspaceId: useWorkbench.getState().phytoryWorkspaceId ?? undefined,
        onConfirmBoundary: (need) => new Promise<boolean>((resolve) => {
          setStageBoundaryConfirm({ need, resolve });
        }),
      });
      if (result.cancelled) {
        return;
      }
      state = useWorkbench.getState();
      if (result.firstId) state.focusNode(result.firstId);
      const dropCopy = getCanvasCopy(state.locale);
      state.notify('success', result.count === 1 ? dropCopy.hud.addedSourceSingle(result.label) : dropCopy.hud.addedSourceMulti(result.count));
    } catch (error) {
      useWorkbench.getState().notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setStageBoundaryConfirm(null);
    }
  }, [canvasWritable]);

  const adjustZoom = useCallback((factor: number) => {
    const instance = instanceRef.current;
    if (!instance) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const base = resolveRapidZoomBase(instance.getViewport(), pendingZoomRef.current, now);
    const rect = wrapperRef.current?.getBoundingClientRect();
    const next = computeSteppedZoomViewport(base, factor, {
      cx: rect ? rect.width / 2 : 0,
      cy: rect ? rect.height / 2 : 0,
    });
    void instance.setViewport(next, { duration: 150 });
    pendingZoomRef.current = { viewport: next, expiresAt: now + 240 };
    syncCssZoom(next.zoom);
    setViewport(next);
  }, [setViewport, syncCssZoom]);

  if (!ready) {
    return <div className="wb-loading" data-workbench-loading="">{copy.hud.loading}</div>;
  }

  const staleWikiCount = phytorySnapshot?.wikiPages?.filter((page) => page.derivedStale).length ?? 0;

  return (
    <CanvasDraftActions.Provider value={openResearchComposer}>
    <div
      ref={setCanvasNode}
      className="wb-canvas"
      data-workbench-canvas=""
      data-workbench-camera={cameraReady ? 'ready' : 'pending'}
      data-workbench-zoom-tier={tier}
      data-workbench-surface-width={Math.round(surfaceWidth)}
      data-canvas-ungrouped={isUngroupedCanvas ? 'on' : 'off'}
      onPointerDownCapture={() => {
        contextMenuGuard.clear();
      }}
      onContextMenuCapture={event => {
        if (contextMenuGuard.consume()) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <EdgeArrowDefs />
      {isUngroupedCanvas && projectId ? (
        <section
          className="wb-ungrouped-canvas-bar nodrag nopan"
          role="region"
          aria-label={copy.ungrouped.barAria}
          data-ungrouped-canvas-bar=""
        >
          <div className="wb-ungrouped-canvas-copy">
            <span className="wb-ungrouped-canvas-badge">{copy.ungrouped.badge}</span>
            <span className="wb-ungrouped-canvas-desc">{copy.ungrouped.description}</span>
          </div>
          <div
            className="wb-ungrouped-canvas-actions"
            role="group"
            aria-label={copy.ungrouped.assignAria}
          >
            {(hostWorkspacesState?.items ?? []).length > 0 ? (
              (hostWorkspacesState?.items ?? []).map((ws) => {
                const wsTitle = formatWorkspaceDisplayTitle(ws, locale) || ws.workspaceId;
                return (
                  <button
                    key={ws.workspaceId}
                    type="button"
                    className="wb-ungrouped-assign-btn"
                    data-ungrouped-assign-workspace={ws.workspaceId}
                    disabled={assigningWorkspaceId !== null}
                    onClick={() => { void handleAssignUngroupedWorkspace(ws.workspaceId, wsTitle); }}
                  >
                    <Icon name="folder" size={13} />
                    <span>{copy.ungrouped.assignButton(wsTitle)}</span>
                  </button>
                );
              })
            ) : (
              <span className="wb-ungrouped-canvas-empty">{copy.ungrouped.noWorkspacesHint}</span>
            )}
            <button
              type="button"
              className="wb-ungrouped-add-btn"
              data-ungrouped-add-workspace=""
              disabled={assigningWorkspaceId !== null}
              onClick={() => {
                useWorkbench.getState().openWorkspaceInitPrompt({
                  mode: 'onboarding',
                  command: 'workspace-onboarding',
                  reason: copy.ungrouped.addWorkspaceReason,
                });
              }}
            >
              {copy.ungrouped.addWorkspace}
            </button>
          </div>
        </section>
      ) : !canvasReadOnlySurface ? (
        <CanvasToolbar
          lineageActive={lineageActive}
          onToggleLineage={() => setLineageActive(prev => !prev)}
          onNewQuestion={canvasWritable ? () => launchInlineNode() : undefined}
          onImportMaterials={canvasWritable ? () => setImportPrompt({ position: { x: 160, y: 120 } }) : undefined}
          onQuickSearch={() => setQuickSearchOpen(true)}
          onFanIn={canvasWritable ? () => launchFanInInlineNode(selectedIds) : undefined}
          voiceListening={voiceSnap.listening && voiceSnap.mode === 'canvas'}
          onToggleLiveVoice={() => { void handleToggleCanvasLiveVoice(); }}
        />
      ) : null}
      <CanvasSemanticContextsProvider
        topology={topology}
        semanticLineage={effectiveSemanticLineage}
        premiseDriftMap={premiseDriftMap}
        activeDrawerNodeId={activeDrawerNodeId}
      >
      <CanvasRelationReadingProvider owner={relationReadingOwner}>
      <div
        ref={bodyRef}
        className="wb-canvas-body"
        data-workbench-inspector={drawerOpen ? 'open' : 'closed'}
        data-workbench-inspector-mode={inspectorMode}
        data-workbench-inspector-overlay={inspectorOverlay ? 'on' : 'off'}
        data-workbench-inspector-width={inspectorWidth}
        data-workbench-readonly={canvasReadOnlySurface ? 'on' : 'off'}
        style={{ '--wb-inspector-width': `${inspectorWidth}px` } as CSSProperties}
      >
      <div
        ref={wrapperRef}
        className={`wb-flowwrap wb-stage${wiring ? ' is-wiring' : ''}${fileDragOver ? ' is-file-drag-over' : ''}`}
        tabIndex={0}
        onPointerDownCapture={event => {
          if (!canOpenRadialWheel({ readOnly, ungroupedReadOnly, switchingProject, projectRecovery })) return;
          if (!canTriggerBlankPaneRadialWheel(event.target, event.nativeEvent)) return;
          const wrapper = wrapperRef.current;
          if (!wrapper) return;
          event.preventDefault();
          if (isRadialWheelCtrlLeftClick(event.nativeEvent)) {
            event.stopPropagation();
            suppressNextPaneClick();
          }
          closeMenu();
          cancelWire();
          const rect = wrapper.getBoundingClientRect();
          const flowPos = instanceRef.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY }) ?? { x: 160, y: 120 };
          setRadialWheelState(openRadialWheelFromPointer({
            clientX: event.clientX,
            clientY: event.clientY,
            flowX: flowPos.x,
            flowY: flowPos.y,
            bounds: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
            pointerId: event.pointerId,
          }));
        }}
        onMouseDownCapture={event => {
          if (!canOpenRadialWheel({ readOnly, ungroupedReadOnly, switchingProject, projectRecovery })) return;
          if (!canTriggerBlankPaneRadialWheel(event.target, event.nativeEvent, true)) return;
          event.preventDefault();
          event.stopPropagation();
        }}
        onContextMenuCapture={event => {
          if (contextMenuGuard.consume()) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          if (radialWheelRef.current !== null || (event.target instanceof Element && event.target.matches('.react-flow__pane'))) {
            event.preventDefault();
          }
        }}
        onDragOver={event => {
          if (!canvasWritable) return;
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
            setFileDragOver(true);
          }
        }}
        onDragLeave={event => {
          if (event.currentTarget === event.target) setFileDragOver(false);
        }}
        onDrop={event => {
          setFileDragOver(false);
          const captured = captureDataTransferDrop(event.dataTransfer);
          if (captured.items.length === 0 && captured.files.length === 0) return;
          event.preventDefault();
          void handleStageFileDrop(captured, event.clientX, event.clientY);
        }}
        onKeyDown={event => {
          if (!canOpenRadialWheel({ readOnly, ungroupedReadOnly, switchingProject, projectRecovery }) || event.target !== wrapperRef.current) return;
          if (isRadialWheelKeyboardTrigger(event)) {
            event.preventDefault();
            closeMenu();
            cancelWire();
            const rect = wrapperRef.current.getBoundingClientRect();
            const flowPos = instanceRef.current?.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }) ?? { x: 160, y: 120 };
            setRadialWheelState(openRadialWheelFromKeyboard({
              flowX: flowPos.x,
              flowY: flowPos.y,
              bounds: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
            }));
          }
        }}
      >
        <ReconnectingEdge.Provider value={reconnectingId}>
        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          defaultViewport={viewport}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDragStart={(_event, node) => {
            record();
            preDragPositionsRef.current.set(node.id, { ...node.position });
          }}
          onNodeDragStop={(_event, node) => {
            const pre = preDragPositionsRef.current.get(node.id);
            preDragPositionsRef.current.delete(node.id);
            if (pre) void handleNodeDragDrop(node.id, pre);
          }}
          onSelectionDragStart={record}
          onMoveStart={(event) => {
            if (event !== null) pendingZoomRef.current = null;
          }}
          onMove={onMove}
          onMoveEnd={onMoveEnd}
          onInit={onInit}
          onPaneClick={() => {
            if (suppressPaneClickRef.current) {
              suppressPaneClickRef.current = false;
              return;
            }
            cancelWire();
            clearSelection();
            closeMenu();
            closeRadialWheel();
            setLineageActive(false);
          }}
          onNodeContextMenu={(event, node) => {
            event.preventDefault();
            if (contextMenuGuard.consume()) return;
            closeRadialWheel();
            if (!canvasWritable) return;
            if (!useWorkbench.getState().selectedIds.includes(node.id)) {
              useWorkbench.getState().select(node.id);
            }
            // `.wb-menu` uses `position: fixed`, so pass viewport coordinates directly.
            openMenu('node', event.clientX, event.clientY, node.id);
          }}
          onPaneContextMenu={event => {
            event.preventDefault();
          }}
          onEdgeClick={(_event, edge) => selectEdge(edge.id)}
          onEdgeMouseEnter={(_event, edge) => setHoveredEdgeId(edge.id)}
          onEdgeMouseLeave={() => setHoveredEdgeId(null)}
          onConnectStart={() => { setWiring(true); beginWire(); }}
          onConnectEnd={(event, connection) => {
            setWiring(false);
            try {
              if (!canCommitWire() || wireGesture.current?.committed || reconnectingRef.current !== null
                || connection.isValid || connection.fromHandle?.type !== 'source') return;
              const state = useWorkbench.getState();
              const parent = state.nodes.find(node => node.id === connection.fromNode?.id);
              if (state.source !== 'project' || !state.projectId || !parent || parent.data.kind === 'frame' || parent.data.archived) return;
              const pointer = 'changedTouches' in event ? event.changedTouches[0] : event;
              const instance = instanceRef.current;
              const root = canvasRef.current?.getRootNode() as Document | ShadowRoot | undefined;
              if (!pointer || !instance || !root) return;
              // Use the actual landing element inside the native shadow root:
              // cards, edges, toolbars and host panels are not empty canvas.
              const landing = root.elementFromPoint(pointer.clientX, pointer.clientY);
              const landingCard = landing?.closest<HTMLElement>('[data-workbench-node-id]');
              const landingNodeId = landingCard?.getAttribute('data-workbench-node-id');
              if (landingNodeId && landingNodeId !== parent.id) {
                const invalidReason = connectionProblem({ source: parent.id, target: landingNodeId }, state.nodes, state.edges);
                if (invalidReason && (isWorkItemProjectionNode(parent) || state.nodes.some(n => n.id === landingNodeId && isWorkItemProjectionNode(n)))) {
                  state.notify('error', invalidReason);
                  return;
                }
              }
              if (isWorkItemProjectionNode(parent)) return;
              const followUpEl = landing?.closest<HTMLElement>('[data-followup-drop]');
              const followUpId = followUpEl?.getAttribute('data-followup-drop');
              if (followUpId && followUpId !== parent.id) {
                suppressNextPaneClick();
                try {
                  const res = wireReferenceToFollowUp(followUpId, parent.id);
                  if (res.status === 'duplicate') {
                    state.notify('info', '这份内容已随上下文带入');
                  } else {
                    state.notify('success', '这轮内容已加入下一问的引用');
                  }
                } catch (error) {
                  state.notify('error', error instanceof Error ? error.message : String(error));
                }
                return;
              }
              const input = landing?.closest<HTMLElement>('[data-research-canvas-draft-input],[data-citation-input],[data-canvas-draft-node]');
              const targetId = input?.getAttribute('data-research-canvas-draft-input')
                ?? input?.getAttribute('data-citation-input')
                ?? input?.getAttribute('data-canvas-draft-node');
              if (targetId && targetId !== parent.id) {
                const targetNode = state.nodes.find(node => node.id === targetId);
                if (targetNode?.data.questionDraft && !targetNode.data.canvasExecution && !targetNode.data.researchDelivery) {
                  try {
                    addBranchReference(targetId, parent.id);
                    state.notify('success', '这轮内容已加入下一问的引用');
                  } catch (error) {
                    state.notify('error', error instanceof Error ? error.message : String(error));
                  }
                  return;
                }
              }
              if (!landing?.matches('.react-flow__pane') || !canvasRef.current?.contains(landing)) return;
              const position = instance.screenToFlowPosition({ x: pointer.clientX, y: pointer.clientY });
              suppressNextPaneClick();
              try {
                const draftId = openBranchDraft(parent.id, { position });
                window.setTimeout(() => {
                  const field = canvasRef.current?.querySelector<HTMLTextAreaElement>(`[data-research-canvas-draft-input="${CSS.escape(draftId)}"]`);
                  if (field && !field.disabled) field.focus({ preventScroll: true });
                }, 80);
              } catch (caught) {
                state.notify('error', caught instanceof Error ? caught.message : String(caught));
              }
            } finally { wireGesture.current = null; }
          }}
          onClickConnectStart={() => { setWiring(true); beginWire(); }}
          onClickConnectEnd={(event) => {
            setWiring(false);
            const from = flowStore.getState().connectionClickStartHandle;
            const handle = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-handleid]');
            if (from && handle && !wireGesture.current?.committed) {
              const state = useWorkbench.getState();
              const source = from.type === 'source' ? from.nodeId : handle.dataset.nodeid ?? null;
              const target = from.type === 'target' ? from.nodeId : handle.dataset.nodeid ?? null;
              const sameType = handle.classList.contains(from.type);
              const reason = sameType ? '请连接来源下方和目标上方的连接点' : connectionProblem({ source, target }, state.nodes, state.edges);
              if (reason) state.notify('error', reason);
            }
            wireGesture.current = null;
          }}
          onReconnectStart={(_event, edge) => {
            reconnectingRef.current = edge.id;
            setReconnectingId(edge.id);
          }}
          onReconnect={(edge, connection) => {
            if (canCommitWire()) reconnect(edge.id, connection);
          }}
          onReconnectEnd={() => {
            reconnectingRef.current = null;
            setReconnectingId(null);
          }}
          reconnectRadius={18 / viewport.zoom}
          onConnect={(connection) => {
            if (!canCommitWire()) return;
            const current = useWorkbench.getState();
            const target = current.nodes.find(node => node.id === connection.target);
            const draft = target?.data.questionDraft;
            if (connection.source && connection.targetHandle === 'material-in' && target && !draft && target.data.kind === 'thought') {
              try {
                const res = wireReferenceToFollowUp(target.id, connection.source);
                current.notify(res.status === 'duplicate' ? 'info' : 'success',
                  res.status === 'duplicate' ? '这份内容已随上下文带入' : '这轮内容已加入下一问的引用');
                if (wireGesture.current) wireGesture.current.committed = true;
              } catch (error) {
                current.notify('error', error instanceof Error ? error.message : String(error));
              }
              return;
            }
            if (connection.source && draft && !target?.data.canvasExecution && !target?.data.researchDelivery) {
              try {
                addBranchReference(target!.id, connection.source);
                current.notify('success', '这轮内容已加入下一问的引用');
                if (wireGesture.current) wireGesture.current.committed = true;
              }
              catch (error) { current.notify('error', error instanceof Error ? error.message : String(error)); }
              return;
            }
            const added = connect({ source: connection.source, target: connection.target });
            if (!added) return;
            if (wireGesture.current) wireGesture.current.committed = true;
            const owner = useWorkbench.getState();
            const edgeId = owner.selectedEdgeId;
            // React Flow may select the target node on mouse-up. The user just
            // drew a wire; keep the new edge as the selection so Delete removes
            // the wire, not the card it landed on.
            window.setTimeout(() => {
              const state = useWorkbench.getState();
              if (state.projectId === owner.projectId && state.source === owner.source
                && edgeId !== null && state.edges.some(edge => edge.id === edgeId)) {
                state.selectEdge(edgeId);
              }
            }, 0);
          }}
          isValidConnection={(connection) => canConnect(
            { source: connection.source, target: connection.target },
            useWorkbench.getState().nodes,
            useWorkbench.getState().edges.filter(edge => edge.id !== reconnectingRef.current),
          )}
          selectionMode={SelectionMode.Partial}
          panOnDrag={[0, 1]}
          panOnScroll={false}
          zoomOnScroll
          zoomOnPinch
          zoomOnDoubleClick={false}
          multiSelectionKeyCode="Shift"
          selectionKeyCode="Shift"
          deleteKeyCode={null}
          nodeDragThreshold={3}
          connectionRadius={24 / viewport.zoom}
          connectionLineComponent={ConnectionPreview}
          minZoom={ZOOM_MIN}
          maxZoom={ZOOM_MAX}
          fitView={false}
          nodesDraggable={canvasWritable}
          nodesConnectable={canvasWritable}
          elementsSelectable
          selectionOnDrag={false}
          proOptions={{ hideAttribution: true }}
          aria-label={copy.hud.canvasAria}
        >
          <Background
            variant={BackgroundVariant.Dots}
            gap={20}
            size={1.2}
            color={theme === 'command-dark' ? '#1e3a5f' : theme === 'precision-dark' ? '#253548' : '#dcd7ce'}
          />
          <ConnectionFeedback />
        </ReactFlow>
        </ReconnectingEdge.Provider>
        {(voiceSnap.mode === 'canvas' || canvasVoiceMicDenied) ? (
          <div className="wb-canvas-voice-dock nodrag nopan" data-canvas-voice-dock="">
            <InlineVoiceBar
              snapshot={voiceSnap}
              locale={locale}
              boundSessionTitle={projectName || (locale === 'en' ? 'Active Canvas' : '当前画布')}
              canvasTargets={canvasVoiceTargets}
              micPermissionDenied={canvasVoiceMicDenied}
              onToggleListening={() => { void handleToggleCanvasLiveVoice(); }}
              onCancelCountdown={() => voiceOrchestrator.cancelCountdown()}
              onSendNow={() => { void voiceOrchestrator.commitCountdownNow(); }}
              onToggleSubmitMode={() => {
                voiceOrchestrator.setSubmitMode(
                  voiceSnap.submitMode === 'draft-only' ? 'auto-countdown' : 'draft-only',
                );
              }}
              onOverrideTargetNode={handleOverrideCanvasVoiceTarget}
              onOverrideToCreateThought={handleOverrideCanvasVoiceToThought}
              onOverrideToCreateNote={handleOverrideCanvasVoiceToNote}
              onOpenMicSettings={handleOpenCanvasVoiceMicSettings}
              onDismissNotices={() => {
                setCanvasVoiceMicDenied(false);
                voiceOrchestrator.dismissNotices();
              }}
            />
          </div>
        ) : null}
        <div className="wb-canvas-bottom-hud nodrag nopan" data-canvas-bottom-hud="">
          <div className="wb-zoom-pill nodrag nopan" data-workbench-zoom-pill="" role="group" aria-label={copy.hud.zoomGroupAria}>
            <button type="button" className="wb-zoom-pill-btn" data-workbench-action="zoom-out" data-tooltip={copy.hud.zoomOut} aria-label={copy.hud.zoomOut} onClick={() => adjustZoom(1 / 1.2)}>−</button>
            <span className="wb-zoom-pill-value" data-workbench-zoom-pct="">{Math.round(viewport.zoom * 100)}%</span>
            <button type="button" className="wb-zoom-pill-btn" data-workbench-action="zoom-in" data-tooltip={copy.hud.zoomIn} aria-label={copy.hud.zoomIn} onClick={() => adjustZoom(1.2)}>+</button>
            <button type="button" className="wb-zoom-pill-btn" data-workbench-action="fit" data-tooltip={copy.hud.fitViewTooltip} aria-label={copy.hud.fitView} onClick={requestFit}>
              <Icon name="fit" size={14} />
            </button>
            <span className="wb-zoom-pill-sep" aria-hidden="true" />
            <span
              className="wb-zoom-pill-tier"
              data-workbench-tier={tier}
              data-tooltip={tier === 'work' ? copy.hud.tierWorkTooltip : copy.hud.tierOverviewTooltip}
            >
              {tierLabel(tier, locale)}
            </span>
          </div>
          <div
            className="wb-canvas-stats-pill nodrag nopan"
            data-workbench-status=""
            data-canvas-stats-pill=""
          >
            <span>
              {locale === 'en'
                ? `${nodes.length} nodes · ${edges.length} edges`
                : `${nodes.length} 节点 · ${edges.length} 边`}
            </span>
          </div>
          {nodes.length > 0 ? (
            <div ref={legendControlRef} className="wb-canvas-legend-control nodrag nopan" data-canvas-legend="">
              <button
                ref={legendToggleRef}
                type="button"
                className={`wb-canvas-legend-toggle${legendOpen ? ' is-active' : ''}`}
                data-canvas-legend-toggle=""
                aria-expanded={legendOpen}
                aria-controls={legendPopoverId}
                aria-label={copy.hud.legendToggleAria}
                data-tooltip={copy.hud.legendToggleAria}
                onClick={() => setLegendOpen((prev) => !prev)}
              >
                <Icon name="info" size={14} />
              </button>
              {legendOpen ? (
                <div
                  id={legendPopoverId}
                  className="wb-canvas-legend-popover"
                  data-canvas-legend-popover=""
                  role="region"
                  aria-label={copy.hud.legendAria}
                >
                  <div className="wb-canvas-legend-popover-title">{copy.hud.legendTitle}</div>
                  <div className="wb-canvas-legend-popover-list">
                    <span className="wb-legend-item"><i className="wb-legend-dot wb-legend-dot--thought" />{copy.hud.legendThought}</span>
                    <span className="wb-legend-item"><i className="wb-legend-dot wb-legend-dot--frontier" />{copy.hud.legendFrontier}</span>
                    <span className="wb-legend-item"><i className="wb-legend-dot wb-legend-dot--dep" />{copy.hud.legendDependency}</span>
                    <span className="wb-legend-item"><i className="wb-legend-dot wb-legend-dot--prov" />{copy.hud.legendProvenance}</span>
                  </div>
                </div>
              ) : null}
              {staleWikiCount > 0 ? (
                <span className="wb-legend-stale" data-wiki-stale-badge="">
                  {copy.hud.wikiStale(staleWikiCount)}
                </span>
              ) : null}
            </div>
          ) : null}
          {lineageActive ? (
            <div className="wb-semantic-lineage-legend nodrag nopan" data-semantic-lineage-legend="" aria-label={copy.hud.lineageAria}>
              {lineageHud.mode === 'linked' && lineage ? (
                <>
                  <span className="wb-legend-item"><i className="wb-legend-dot wb-legend-dot--carry" />{copy.hud.lineageCarry(lineage.sessionCarryNodeIds.size)}</span>
                  <span className="wb-legend-item"><i className="wb-legend-dot wb-legend-dot--cited" />{copy.hud.lineageCited(lineage.citedInputNodeIds.size)}</span>
                  <span className="wb-legend-item"><i className="wb-legend-dot wb-legend-dot--drift" />{copy.hud.lineageDrift(lineage.driftImpactNodeIds.size)}</span>
                </>
              ) : lineageHud.mode === 'no-links' ? (
                <span className="wb-legend-item" data-lineage-empty-notice="no-links">{copy.hud.lineageNoLinksHint}</span>
              ) : (
                <span className="wb-legend-item" data-lineage-empty-notice="no-selection">{copy.hud.lineageSelectHint}</span>
              )}
            </div>
          ) : null}
        </div>
        {nodes.length === 0 ? (
          <CanvasEmptyOverlay
            key={`${source}:${projectId ?? 'none'}`}
            readOnly={!canvasWritable}
            onNewThought={() => launchInlineNode()}
            onNewNote={() => createNoteAt()}
            onImport={() => setImportPrompt({ position: { x: 160, y: 120 } })}
            onDraftTip={(tip) => launchInlineNode({ initialText: tip.draftText })}
          />
        ) : null}
        {canvasWritable ? <SelectionToolbar onFanIn={() => launchFanInInlineNode(selectedIds)} /> : null}
        {canOpenRadialWheel({ readOnly, ungroupedReadOnly, switchingProject, projectRecovery }) && radialWheel !== null ? (
          <RadialWheel
            session={radialWheel}
            wheelRef={radialWheelElRef}
            onActiveChange={(actionId) => {
              const current = radialWheelRef.current;
              if (!current || current.active === actionId) return;
              setRadialWheelState({ ...current, active: actionId });
            }}
            onSelect={(actionId) => {
              const committed = commitRadialWheelAction(radialWheel, actionId);
              executeRadialAction(committed.action, committed.position);
            }}
            onCancel={() => closeRadialWheel({ restoreFocus: true })}
          />
        ) : null}
        {canvasWritable ? (
          <NodeContextMenu
            onOpenDrawer={(nodeId, tab) => {
              defaultInspectorShell.openDrawer({ nodeId, tab: tab ?? 'content' });
            }}
          />
        ) : null}
      </div>
      {sourceReaderOpen && sourceReader !== null && sourceReaderNode !== undefined ? (
        <SourceReaderPanel
          node={sourceReaderNode}
          mode={sourceReader.mode}
          highlight={sourceReader.highlight}
          width={Math.max(440, drawerWidth)}
          overlay={inspectorOverlay}
          projectId={source === 'project' && canvasWritable ? projectId : null}
          readOnly={!canvasWritable}
          workspaceId={phytoryWorkspaceId}
          root={canvasRoot}
          onWidthChange={(next) => { defaultInspectorShell.setWidth(next); }}
          onToggleExpand={() => { defaultInspectorShell.toggleSourceReaderExpand(); }}
          onSetMode={setSourceReaderMode}
          onClearHighlight={clearSourceReaderHighlight}
          onClose={() => {
            defaultInspectorShell.closeSourceReader({ restoreFocus: true });
          }}
        />
      ) : null}
      {drawerOpen && drawerNode !== undefined ? (
        <CanvasRightDrawer
          node={drawerNode}
          initialTab={shellSnapshot.drawer?.tab}
          focusSection={shellSnapshot.drawer?.section}
          focusAnchorId={shellSnapshot.drawer?.anchorId}
          focusAnchorNonce={shellSnapshot.drawer?.anchorNonce}
          width={drawerWidth}
          overlay={inspectorOverlay}
          pinned={shellSnapshot.pinned}
          onTogglePin={() => { defaultInspectorShell.togglePin(); }}
          onWidthChange={(next) => { defaultInspectorShell.setWidth(next); }}
          onToggleExpand={() => { defaultInspectorShell.toggleDrawerExpand(); }}
          onOpenFullscreen={(triggerEl) => {
            defaultInspectorShell.switchDrawerToFullscreen(drawerNode.id, { returnFocusEl: triggerEl });
          }}
          onReturnRequest={(id) => {
            useWorkbench.getState().focusNode(id);
            const pending = useWorkbench.getState().focusRequest;
            requestReturnFocus.current = pending?.id === id ? { id, nonce: pending.nonce } : null;
          }}
          onClose={() => {
            defaultInspectorShell.closeDrawer({ restoreFocus: true });
          }}
        />
      ) : null}
      </div>
      </CanvasRelationReadingProvider>
      </CanvasSemanticContextsProvider>
      {composerEntry !== null ? <CanvasQuestionComposer entry={composerEntry} onClose={() => setComposerEntry(null)} /> : null}
      <CanvasImportDialog
        open={importPrompt !== null && canvasWritable}
        position={importPrompt?.position ?? { x: 160, y: 120 }}
        root={canvasRoot}
        workspaceId={phytoryWorkspaceId}
        onClose={() => setImportPrompt(null)}
      />
      <WorkspacePathRelocateDialog
        root={canvasRoot}
        workspaceId={phytoryWorkspaceId}
      />
      <ImportBoundaryConfirmDialog
        need={stageBoundaryConfirm?.need ?? null}
        workspaceBound={Boolean(phytoryWorkspaceId)}
        root={canvasRoot}
        onDecision={(confirmed) => {
          setStageBoundaryConfirm((current) => {
            current?.resolve(confirmed);
            return null;
          });
        }}
      />
      <CanvasQuickSearch
        open={quickSearchOpen}
        root={canvasRoot}
        onClose={() => setQuickSearchOpen(false)}
        onNewNode={() => { if (canvasWritable) launchInlineNode(); }}
        onNewNote={() => { if (canvasWritable) createNoteAt(); }}
        onNewFrame={() => { if (canvasWritable) createFrameAt(); }}
        onImport={() => { if (canvasWritable) setImportPrompt({ position: { x: 160, y: 120 } }); }}
      />
      <WorkItemPromotionDialog />
      <TriageCreateDialog />
      <PhytoryWizardDrawer />
    </div>
    </CanvasDraftActions.Provider>
  );
}

type CanvasCameraInitState = Pick<
  ReturnType<typeof useWorkbench.getState>,
  'focusRequest' | 'focusHandledNonce' | 'fitRequest' | 'fitHandledNonce' | 'nodes'
>;

/**
 * Resolve initial React Flow camera placement on `CanvasRoute` mount/init.
 * Any unhandled `fitRequest` incremented prior to mount executes even when
 * `restoredViewport` is true, and is marked handled so unrelated remounts
 * keep the restored viewport.
 */
export function applyCanvasCameraInit({
  state,
  restoredViewport,
  markFitHandled,
  fitAll,
  setCameraReady,
}: {
  state: CanvasCameraInitState;
  restoredViewport: boolean;
  markFitHandled: (nonce: number) => void;
  fitAll: () => void;
  setCameraReady: (ready: boolean) => void;
}): void {
  const {
    focusRequest: pending,
    focusHandledNonce: handled,
    fitRequest: pendingFit,
    fitHandledNonce: handledFit,
    nodes: currentNodes,
  } = state;
  if (pendingFit > handledFit) {
    markFitHandled(pendingFit);
    fitAll();
    return;
  }
  const pendingNode = pending !== null && pending.nonce > handled
    ? currentNodes.find((node) => node.id === pending.id)
    : undefined;
  if (restoredViewport || pendingNode !== undefined) {
    setCameraReady(true);
    return;
  }
  fitAll();
}

export function CanvasRoute() {
  return (
    <ReactFlowProvider>
      <CanvasSurface />
    </ReactFlowProvider>
  );
}
