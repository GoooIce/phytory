import { useMemo, useSyncExternalStore } from 'react';
import { getCanvasCopy, localizeStepKind } from './canvas-i18n.ts';
import { getWorkItemCardCopy } from './canvas-specialty-i18n.ts';
import { savedCanvasView } from './canvas-composed-view.ts';
import { isUnsentCanvasDraftNode } from './canvas-drafts.ts';
import { readAnswerChartExcerpt } from './figures/chart-node-projection.ts';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
  type OpenDrawerEventDetail,
} from './host-environment-port.ts';
import type { SourceHighlightTarget } from './materials/types.ts';
import { nodeDisplayTitle, type WorkbenchNode } from './model.ts';
import { readSourceExcerptProvenance } from './research-excerpt.ts';
import type { WorkbenchLocale } from './settings.ts';
import { resolveThoughtNodeSemanticTitle } from './title-actions.ts';
import {
  registerDefaultWorkbenchResetHook,
  useWorkbench,
  type SourceReaderMode,
  type SourceReaderSessionState,
} from '../store.ts';

export const RIGHT_DRAWER_TABS = Object.freeze([
  'content',
  'qa',
  'delivery',
  'charts',
  'literature',
  'review',
  'evidence',
  'execution',
] as const);

export type RightDrawerTab = (typeof RIGHT_DRAWER_TABS)[number];

const RIGHT_DRAWER_TAB_SET: ReadonlySet<string> = new Set(RIGHT_DRAWER_TABS);

export function isRightDrawerTab(value: unknown): value is RightDrawerTab {
  return typeof value === 'string' && RIGHT_DRAWER_TAB_SET.has(value);
}

export type DrawerNodeKindTone = 'thought' | 'work' | 'composed' | 'note' | 'link' | 'frame' | 'other';

export interface DrawerNodeIdentity {
  kindLabel: string;
  title: string;
  kindTone: DrawerNodeKindTone;
}

/**
 * Resolve the inspected node's type badge label and primary title for `CanvasRightDrawer`.
 * Honors explicit display aliases / semantic titles before falling back to structured or body text.
 */
export function resolveDrawerNodeIdentity(
  node: WorkbenchNode,
  locale: WorkbenchLocale = 'zh',
): DrawerNodeIdentity {
  const copy = getCanvasCopy(locale);
  const data = node.data;
  const alias = nodeDisplayTitle(data);

  if (data.workItemProjection?.item) {
    const workCopy = getWorkItemCardCopy(locale);
    const item = data.workItemProjection.item;
    const kindLabel = workCopy.kindLabels[item.kind]
      ?? (locale === 'en' ? 'Work item' : '工作项');
    return {
      kindLabel,
      title: alias ?? (item.title.trim() || item.id),
      kindTone: 'work',
    };
  }

  if (data.canvasResearchView !== undefined) {
    const saved = savedCanvasView(data.canvasResearchView);
    return {
      kindLabel: copy.composed.defaultTitle,
      title: alias ?? (data.question.trim() || data.topic?.trim() || saved?.viewId?.trim() || copy.composed.defaultTitle),
      kindTone: 'composed',
    };
  }

  if (data.kind === 'note') {
    const isChart = readAnswerChartExcerpt(data.researchExcerpt) !== null;
    const isSourceExcerpt = !isChart && (
      readSourceExcerptProvenance(data.researchExcerpt) !== null
      || Boolean(data.researchExcerpt)
    );
    const kindLabel = isChart
      ? (locale === 'en' ? 'Chart excerpt' : '图表摘录')
      : isSourceExcerpt
        ? (locale === 'en' ? 'Excerpt' : '资料摘录')
        : localizeStepKind('note', locale);
    const firstLine = data.question
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '')
      ?.replace(/^#+\s*/, '') ?? '';
    return {
      kindLabel,
      title: alias ?? (firstLine || kindLabel),
      kindTone: 'note',
    };
  }

  if (data.kind === 'link') {
    const kindLabel = localizeStepKind('link', locale);
    return {
      kindLabel,
      title: alias ?? (data.linkTitle?.trim() || data.linkUrl?.trim() || copy.content.untitledLink),
      kindTone: 'link',
    };
  }

  if (data.kind === 'frame') {
    const kindLabel = localizeStepKind('frame', locale);
    return {
      kindLabel,
      title: alias ?? (data.question.trim() || kindLabel),
      kindTone: 'frame',
    };
  }

  if (data.kind === 'thought') {
    const kindLabel = localizeStepKind('thought', locale);
    if (isUnsentCanvasDraftNode(node)) {
      const draft = data.questionDraft!;
      const isFollowUpDraft = Boolean(
        draft.branchParentNodeId
        || draft.sourceNodeIds.length > 0
        || draft.intent === 'branch'
        || draft.intent === 'continue'
        || draft.intent === 'fan-in',
      );
      return {
        kindLabel,
        title: alias ?? (isFollowUpDraft ? copy.draft.followUpDraft : copy.draft.newConversationDraft),
        kindTone: 'thought',
      };
    }
    const resolved = resolveThoughtNodeSemanticTitle(data, copy.drawer.title);
    return {
      kindLabel,
      title: resolved.title,
      kindTone: 'thought',
    };
  }

  const kindLabel = localizeStepKind(data.kind, locale);
  return {
    kindLabel,
    title: alias ?? (data.question.trim() || copy.drawer.title),
    kindTone: 'other',
  };
}

/**
 * Compute whether an open, unpinned right drawer should switch to the newly single-selected node.
 * Returns the next nodeId to inspect, or `null` to keep the current drawer state untouched.
 */
export function resolveDrawerSelectionFollowTarget(params: {
  drawerOpen: boolean;
  pinned: boolean;
  currentDrawerNodeId: string | null;
  selectedIds: readonly string[];
  selectedId: string | null;
  nodes: readonly WorkbenchNode[];
}): string | null {
  const { drawerOpen, pinned, currentDrawerNodeId, selectedIds, selectedId, nodes } = params;
  if (!drawerOpen || pinned) return null;
  if (selectedIds.length !== 1 || !selectedId) return null;
  if (selectedId === currentDrawerNodeId) return null;
  const candidate = nodes.find((node) => node.id === selectedId);
  if (!candidate || candidate.data.archived || candidate.data.kind === 'file') return null;
  return candidate.id;
}

/** Shared delivery-artifact path matcher used by drawer tabs and fullscreen eligibility. */
export function isDeliveryArtifactPath(path: string | undefined): boolean {
  return typeof path === 'string'
    && (path.startsWith('.phytory/artifacts/deliveries/') || path.includes('/deliveries/'));
}

/** Whether node data points to a pinned delivery artifact. */
export function isDeliveryArtifactNodeData(data: WorkbenchNode['data']): boolean {
  return data.phytoryPinnedArtifact?.category === 'deliveries'
    || isDeliveryArtifactPath(data.phytoryPinnedArtifactPath);
}

/**
 * Whether the node's canvas card component mounts a `CardFullscreenModal`
 * (Thought, non-file Content, and Composed View cards).
 */
export function nodeSupportsCardFullscreenModal(node: WorkbenchNode): boolean {
  const data = node.data;
  if (
    data.kind === 'file'
    || data.kind === 'frame'
    || data.kind === 'human'
    || data.kind === 'prompt'
  ) {
    return false;
  }
  if (data.workItemProjection !== undefined || data.workItemParseError !== undefined) {
    return false;
  }
  if (isDeliveryArtifactNodeData(data)) {
    return false;
  }
  if (data.questionDraft && (!data.dshTurnState || data.dshTurnState === 'draft')) {
    return false;
  }
  return true;
}

export interface InspectorFocusTarget {
  readonly isConnected?: boolean;
  focus: (options?: { preventScroll?: boolean }) => void;
  getRootNode?: () => unknown;
}

export interface InspectorDrawerState {
  readonly nodeId: string;
  readonly tab: RightDrawerTab;
  readonly section?: 'premise-drift';
  readonly anchorId?: string;
  readonly anchorNonce: number;
}

export interface InspectorFullscreenState {
  readonly nodeId: string;
  readonly root: ShadowRoot | Document | null;
  readonly returnFocusEl: InspectorFocusTarget | null;
}

export interface InspectorShellSnapshot {
  readonly drawer: InspectorDrawerState | null;
  readonly pinned: boolean;
  readonly width: number;
  readonly fullscreen: InspectorFullscreenState | null;
}

export interface CardFullscreenSliceSnapshot {
  readonly isOpen: boolean;
  readonly root: ShadowRoot | Document | null;
}

export interface InspectorShellStoreSlice {
  readonly nodes: readonly WorkbenchNode[];
  readonly selectedId: string | null;
  readonly selectedIds: readonly string[];
  readonly sourceReader: SourceReaderSessionState | null;
  readonly recordPresentation: boolean;
  readonly projectId: string | null;
  readonly source: 'project' | 'corpus' | 'share' | null;
  readonly focusRequest: {
    readonly id: string;
    readonly nonce: number;
    readonly savedEvidence?: boolean;
  } | null;
  readonly focusHandledNonce: number;
  select: (id: string | null) => void;
  openSourceReader: (
    nodeId: string,
    options?: {
      mode?: SourceReaderMode;
      entryId?: string | null;
      highlight?: SourceHighlightTarget | null;
    },
  ) => void;
  closeSourceReader: () => void;
}

export interface InspectorShellStorePort {
  getState: () => InspectorShellStoreSlice;
  subscribe: (
    listener: (state: InspectorShellStoreSlice, prev: InspectorShellStoreSlice) => void,
  ) => () => void;
}

export interface InspectorSurfaceBinding {
  getPortalRoot?: () => ShadowRoot | Document | null;
  getViewportWidth?: () => number;
  focusCanvasNode?: (nodeId: string) => void;
}

export interface OpenInspectorDrawerRequest {
  nodeId?: string | null;
  deliverySlug?: string | null;
  tab?: RightDrawerTab | string | null;
  section?: 'premise-drift';
  anchorId?: string;
}

export interface OpenCardFullscreenOptions {
  root?: ShadowRoot | Document | null;
  returnFocusEl?: InspectorFocusTarget | null;
}

export interface InspectorShellResolvedView {
  readonly sourceReaderNode: WorkbenchNode | undefined;
  readonly sourceReaderOpen: boolean;
  readonly drawerNode: WorkbenchNode | undefined;
  readonly drawerOpen: boolean;
  readonly activeDrawerNodeId: string | null;
  readonly fullscreenNode: WorkbenchNode | undefined;
  readonly fullscreenOpen: boolean;
  readonly activeFullscreenNodeId: string | null;
}

export interface CreateInspectorShellControllerOptions {
  store?: InspectorShellStorePort;
  env?: Pick<HostEnvironmentPort, 'events'>;
  getEnv?: () => Pick<HostEnvironmentPort, 'events'>;
  initialWidth?: number;
  surface?: InspectorSurfaceBinding;
  scheduleFocus?: (callback: () => void) => void;
}

export interface InspectorShellController {
  start: () => () => void;
  ensureStarted: () => void;
  stop: () => void;
  reset: () => void;
  bindSurface: (binding: InspectorSurfaceBinding) => () => void;
  getSnapshot: () => InspectorShellSnapshot;
  getCardFullscreenSnapshot: (nodeId: string) => CardFullscreenSliceSnapshot;
  resolveView: (storeState?: Pick<InspectorShellStoreSlice, 'nodes' | 'sourceReader' | 'recordPresentation'>) => InspectorShellResolvedView;
  subscribe: (listener: () => void) => () => void;
  openDrawer: (request?: OpenInspectorDrawerRequest) => boolean;
  closeDrawer: (options?: { restoreFocus?: boolean }) => boolean;
  setPinned: (pinned: boolean) => void;
  togglePin: () => boolean;
  setWidth: (nextWidth: number, viewportWidth?: number) => number;
  toggleDrawerExpand: (viewportWidth?: number) => number;
  toggleSourceReaderExpand: (viewportWidth?: number) => number;
  openSourceReader: (
    nodeId: string,
    options?: Parameters<InspectorShellStoreSlice['openSourceReader']>[1],
  ) => boolean;
  closeSourceReader: (options?: { restoreFocus?: boolean }) => boolean;
  openCardFullscreen: (nodeId: string, options?: OpenCardFullscreenOptions) => boolean;
  closeCardFullscreen: (options?: { restoreFocus?: boolean }) => boolean;
  switchDrawerToFullscreen: (nodeId?: string, options?: OpenCardFullscreenOptions) => boolean;
  switchFullscreenToDrawer: (nodeId?: string, tab?: RightDrawerTab) => boolean;
}

const DEFAULT_DRAWER_WIDTH = 380;

const CLOSED_CARD_FULLSCREEN: CardFullscreenSliceSnapshot = Object.freeze({
  isOpen: false,
  root: null,
});

export function clampInspectorDrawerWidth(next: number, viewportWidth?: number): number {
  const effectiveViewport = typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0
    ? viewportWidth
    : (typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0
      ? window.innerWidth
      : null);
  const viewportCap = effectiveViewport !== null
    ? Math.max(460, Math.floor(effectiveViewport * 0.72))
    : 960;
  return Math.max(340, Math.min(Math.min(960, viewportCap), Math.round(next)));
}

export function resolvePortalRootFromTarget(
  target: InspectorFocusTarget | null | undefined,
): ShadowRoot | Document | null {
  if (!target || typeof target.getRootNode !== 'function') return null;
  const root = target.getRootNode();
  if (typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot) return root;
  if (typeof Document !== 'undefined' && root instanceof Document) return root;
  if (root && typeof root === 'object' && ('host' in root || 'body' in root)) {
    return root as ShadowRoot | Document;
  }
  return null;
}

export function resolveInspectorShellView(
  snapshot: InspectorShellSnapshot,
  storeState: Pick<InspectorShellStoreSlice, 'nodes' | 'sourceReader' | 'recordPresentation'>,
): InspectorShellResolvedView {
  const { nodes, sourceReader, recordPresentation } = storeState;
  const sourceReaderNode = sourceReader !== null
    ? nodes.find((node) => node.id === sourceReader.nodeId && !node.data.archived && node.data.kind === 'file')
    : undefined;
  const sourceReaderOpen = sourceReaderNode !== undefined && !recordPresentation;

  const drawerNode = snapshot.drawer !== null
    ? nodes.find((node) => node.id === snapshot.drawer!.nodeId && !node.data.archived && node.data.kind !== 'file')
    : undefined;
  const drawerOpen = drawerNode !== undefined && !sourceReaderOpen && !recordPresentation;
  const activeDrawerNodeId = drawerOpen && drawerNode ? drawerNode.id : null;

  const fullscreenNode = snapshot.fullscreen !== null
    ? nodes.find((node) => (
        node.id === snapshot.fullscreen!.nodeId
        && !node.data.archived
        && nodeSupportsCardFullscreenModal(node)
      ))
    : undefined;
  const fullscreenOpen = fullscreenNode !== undefined && !recordPresentation;
  const activeFullscreenNodeId = fullscreenOpen && fullscreenNode ? fullscreenNode.id : null;

  return {
    sourceReaderNode,
    sourceReaderOpen,
    drawerNode,
    drawerOpen,
    activeDrawerNodeId,
    fullscreenNode,
    fullscreenOpen,
    activeFullscreenNodeId,
  };
}

/**
 * Headless Inspector Shell controller owning unified state transitions for:
 * - Right drawer (`content | qa | delivery | charts | literature | review | evidence | execution`)
 * - Pin vs single-selection follow behavior (ADR-0033 §1)
 * - Strict single-instance mutual exclusion with Source Reader
 * - Drawer <-> Card Fullscreen bidirectional switching (ADR-0033 §4) and focus restoration
 * - Single guarded `focusRequest.savedEvidence` navigation (`nonce > focusHandledNonce`)
 */
export function createInspectorShellController(
  options: CreateInspectorShellControllerOptions = {},
): InspectorShellController {
  const store: InspectorShellStorePort = options.store ?? (useWorkbench as unknown as InspectorShellStorePort);
  const resolveEnv = (): Pick<HostEnvironmentPort, 'events'> => (
    options.env ?? options.getEnv?.() ?? getDefaultHostEnvironmentPort()
  );
  const initialWidth = clampInspectorDrawerWidth(options.initialWidth ?? DEFAULT_DRAWER_WIDTH);
  const scheduleFocus = options.scheduleFocus
    ?? ((callback: () => void) => {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(callback);
      } else {
        callback();
      }
    });

  let surface: InspectorSurfaceBinding = { ...(options.surface ?? {}) };
  let snapshot: InspectorShellSnapshot = Object.freeze({
    drawer: null,
    pinned: false,
    width: initialWidth,
    fullscreen: null,
  });
  let cachedCardFullscreen: { nodeId: string; slice: CardFullscreenSliceSnapshot } | null = null;

  const listeners = new Set<() => void>();
  let started = false;
  let boundEventsPort: Pick<HostEnvironmentPort, 'events'> | null = null;
  let offStore: (() => void) | null = null;
  let offOpenDrawerEvent: (() => void) | null = null;

  let anchorNonceSeq = 0;
  let prevSelectionKey: string | null = null;
  let lastHandledSavedEvidenceNonce = 0;

  const emitChange = (): void => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const commitSnapshot = (next: InspectorShellSnapshot): boolean => {
    if (
      next.drawer === snapshot.drawer
      && next.pinned === snapshot.pinned
      && next.width === snapshot.width
      && next.fullscreen === snapshot.fullscreen
    ) {
      return false;
    }
    snapshot = Object.freeze(next);
    if (snapshot.fullscreen === null) {
      cachedCardFullscreen = null;
    }
    emitChange();
    return true;
  };

  const syncBaselinesFromStore = (s: InspectorShellStoreSlice): void => {
    prevSelectionKey = s.selectedIds.length === 1 ? s.selectedId : null;
    lastHandledSavedEvidenceNonce = s.focusHandledNonce;
  };

  const resolvePortalRoot = (returnFocusEl?: InspectorFocusTarget | null): ShadowRoot | Document | null => (
    resolvePortalRootFromTarget(returnFocusEl)
    ?? surface.getPortalRoot?.()
    ?? (typeof document !== 'undefined' ? document : null)
  );

  const restoreFocusToNode = (nodeId: string): void => {
    surface.focusCanvasNode?.(nodeId);
  };

  const openDrawer = (request: OpenInspectorDrawerRequest = {}): boolean => {
    const state = store.getState();
    const explicitId = typeof request.nodeId === 'string' && request.nodeId.trim() !== ''
      ? request.nodeId.trim()
      : null;
    const slug = typeof request.deliverySlug === 'string' && request.deliverySlug.trim() !== ''
      ? request.deliverySlug.trim()
      : null;

    let targetId = explicitId;
    if (!targetId && slug) {
      const pinnedBriefNode = state.nodes.find(
        (node) => !node.data.archived && node.data.phytoryPinnedArtifactPath?.endsWith(`/${slug}.md`),
      );
      targetId = pinnedBriefNode?.id ?? state.selectedId;
    }
    if (!targetId) {
      targetId = state.selectedId;
    }
    if (!targetId) return false;

    const targetNode = state.nodes.find((candidate) => candidate.id === targetId && !candidate.data.archived);
    if (!targetNode) return false;

    if (targetNode.data.kind === 'file') {
      commitSnapshot({
        ...snapshot,
        drawer: null,
        pinned: false,
        fullscreen: null,
      });
      state.openSourceReader(targetId);
      return true;
    }

    if (state.sourceReader !== null) {
      state.closeSourceReader();
    }

    const requestedTab = request.tab;
    const nextTab: RightDrawerTab = isRightDrawerTab(requestedTab)
      ? requestedTab
      : (slug ? 'delivery' : 'content');
    const nextSection = request.section === 'premise-drift' ? 'premise-drift' : undefined;
    const nextAnchorId = typeof request.anchorId === 'string' && request.anchorId.trim() !== ''
      ? request.anchorId.trim()
      : undefined;
    if (nextAnchorId) {
      anchorNonceSeq += 1;
    }
    const nextDrawer: InspectorDrawerState = Object.freeze({
      nodeId: targetId,
      tab: nextTab,
      ...(nextSection ? { section: nextSection } : {}),
      ...(nextAnchorId ? { anchorId: nextAnchorId } : {}),
      anchorNonce: anchorNonceSeq,
    });

    commitSnapshot({
      ...snapshot,
      drawer: nextDrawer,
      fullscreen: null,
    });
    return true;
  };

  const closeDrawer = (closeOptions?: { restoreFocus?: boolean }): boolean => {
    const closingNodeId = snapshot.drawer?.nodeId ?? null;
    if (closingNodeId === null && !snapshot.pinned) return false;
    commitSnapshot({
      ...snapshot,
      drawer: null,
      pinned: false,
    });
    if (closeOptions?.restoreFocus !== false && closingNodeId) {
      restoreFocusToNode(closingNodeId);
    }
    return closingNodeId !== null;
  };

  const setPinned = (pinned: boolean): void => {
    const normalized = snapshot.drawer !== null ? Boolean(pinned) : false;
    commitSnapshot({
      ...snapshot,
      pinned: normalized,
    });
  };

  const togglePin = (): boolean => {
    if (snapshot.drawer === null) return false;
    const next = !snapshot.pinned;
    commitSnapshot({
      ...snapshot,
      pinned: next,
    });
    return next;
  };

  const setWidth = (nextWidth: number, viewportWidth?: number): number => {
    const clamped = clampInspectorDrawerWidth(nextWidth, viewportWidth ?? surface.getViewportWidth?.());
    commitSnapshot({
      ...snapshot,
      width: clamped,
    });
    return clamped;
  };

  const toggleDrawerExpand = (viewportWidth?: number): number => {
    const vp = viewportWidth ?? surface.getViewportWidth?.();
    const next = snapshot.width >= 560 ? DEFAULT_DRAWER_WIDTH : clampInspectorDrawerWidth(760, vp);
    return setWidth(next, vp);
  };

  const toggleSourceReaderExpand = (viewportWidth?: number): number => {
    const vp = viewportWidth ?? surface.getViewportWidth?.();
    const next = snapshot.width >= 620 ? 460 : clampInspectorDrawerWidth(820, vp);
    return setWidth(next, vp);
  };

  const openSourceReader = (
    nodeId: string,
    readerOptions?: Parameters<InspectorShellStoreSlice['openSourceReader']>[1],
  ): boolean => {
    const state = store.getState();
    const targetNode = state.nodes.find((node) => node.id === nodeId && !node.data.archived);
    if (!targetNode || targetNode.data.kind !== 'file') return false;
    commitSnapshot({
      ...snapshot,
      drawer: null,
      pinned: false,
      fullscreen: null,
    });
    state.openSourceReader(nodeId, readerOptions);
    return true;
  };

  const closeSourceReader = (closeOptions?: { restoreFocus?: boolean }): boolean => {
    const state = store.getState();
    const closingNodeId = state.sourceReader?.nodeId ?? null;
    if (!closingNodeId) return false;
    state.closeSourceReader();
    if (closeOptions?.restoreFocus !== false) {
      restoreFocusToNode(closingNodeId);
    }
    return true;
  };

  const openCardFullscreen = (nodeId: string, fullscreenOptions?: OpenCardFullscreenOptions): boolean => {
    const state = store.getState();
    if (state.recordPresentation) return false;
    const targetNode = state.nodes.find((node) => node.id === nodeId && !node.data.archived);
    if (!targetNode || !nodeSupportsCardFullscreenModal(targetNode)) return false;

    if (state.sourceReader !== null) {
      state.closeSourceReader();
    }

    const returnFocusEl = fullscreenOptions?.returnFocusEl ?? null;
    const root = fullscreenOptions?.root !== undefined
      ? fullscreenOptions.root
      : resolvePortalRoot(returnFocusEl);

    commitSnapshot({
      ...snapshot,
      fullscreen: Object.freeze({
        nodeId,
        root,
        returnFocusEl,
      }),
    });
    return true;
  };

  const closeCardFullscreen = (closeOptions?: { restoreFocus?: boolean }): boolean => {
    const current = snapshot.fullscreen;
    if (current === null) return false;
    commitSnapshot({
      ...snapshot,
      fullscreen: null,
    });
    if (closeOptions?.restoreFocus !== false) {
      const returnFocusEl = current.returnFocusEl;
      const closingNodeId = current.nodeId;
      scheduleFocus(() => {
        if (returnFocusEl && returnFocusEl.isConnected !== false) {
          returnFocusEl.focus({ preventScroll: true });
        } else {
          restoreFocusToNode(closingNodeId);
        }
      });
    }
    return true;
  };

  const switchDrawerToFullscreen = (
    nodeId?: string,
    fullscreenOptions?: OpenCardFullscreenOptions,
  ): boolean => {
    const targetId = nodeId ?? snapshot.drawer?.nodeId ?? null;
    if (!targetId) return false;
    return openCardFullscreen(targetId, fullscreenOptions);
  };

  const switchFullscreenToDrawer = (nodeId?: string, tab: RightDrawerTab = 'content'): boolean => {
    const targetId = nodeId ?? snapshot.fullscreen?.nodeId ?? null;
    if (!targetId) return false;
    store.getState().select(targetId);
    return openDrawer({ nodeId: targetId, tab });
  };

  const checkPendingSavedEvidence = (state: InspectorShellStoreSlice): void => {
    const req = state.focusRequest;
    if (
      req !== null
      && req.savedEvidence === true
      && req.nonce > state.focusHandledNonce
      && req.nonce > lastHandledSavedEvidenceNonce
    ) {
      const exists = state.nodes.some((node) => node.id === req.id);
      if (exists) {
        lastHandledSavedEvidenceNonce = req.nonce;
        prevSelectionKey = state.selectedIds.length === 1 ? state.selectedId : null;
        openDrawer({ nodeId: req.id, tab: 'evidence' });
      }
    }
  };

  const handleStoreChange = (state: InspectorShellStoreSlice, prev: InspectorShellStoreSlice): void => {
    // 1. Project or source switch resets drawer, pin, and fullscreen
    if (state.projectId !== prev.projectId || state.source !== prev.source) {
      prevSelectionKey = state.selectedIds.length === 1 ? state.selectedId : null;
      commitSnapshot({
        ...snapshot,
        drawer: null,
        pinned: false,
        fullscreen: null,
      });
    }

    // 2. Strict single-instance mutual exclusion when Source Reader opens via any store caller
    if (state.sourceReader !== null && (snapshot.drawer !== null || snapshot.pinned || snapshot.fullscreen !== null)) {
      commitSnapshot({
        ...snapshot,
        drawer: null,
        pinned: false,
        fullscreen: null,
      });
    }

    // 3. Clean up drawer or fullscreen if target node was deleted, archived, or locked by presentation
    let nextDrawer = snapshot.drawer;
    let nextPinned = snapshot.pinned;
    let nextFullscreen = snapshot.fullscreen;

    if (nextDrawer !== null) {
      const drawerTarget = state.nodes.find((node) => node.id === nextDrawer!.nodeId);
      if (!drawerTarget || drawerTarget.data.archived || drawerTarget.data.kind === 'file') {
        nextDrawer = null;
        nextPinned = false;
      }
    }
    if (nextFullscreen !== null) {
      const fsTarget = state.nodes.find((node) => node.id === nextFullscreen!.nodeId);
      if (
        state.recordPresentation
        || !fsTarget
        || fsTarget.data.archived
        || !nodeSupportsCardFullscreenModal(fsTarget)
      ) {
        nextFullscreen = null;
      }
    }
    if (nextDrawer !== snapshot.drawer || nextPinned !== snapshot.pinned || nextFullscreen !== snapshot.fullscreen) {
      commitSnapshot({
        ...snapshot,
        drawer: nextDrawer,
        pinned: nextPinned,
        fullscreen: nextFullscreen,
      });
    }

    // 4. Single guarded saved-evidence navigation (`nonce > focusHandledNonce` & closes Source Reader atomically)
    checkPendingSavedEvidence(state);

    // 5. Unpinned single-selection follow on the canvas
    const selectionKey = state.selectedIds.length === 1 ? state.selectedId : null;
    const prevKey = prevSelectionKey;
    prevSelectionKey = selectionKey;
    if (selectionKey !== prevKey) {
      const view = resolveInspectorShellView(snapshot, state);
      const nextNodeId = resolveDrawerSelectionFollowTarget({
        drawerOpen: view.drawerOpen,
        pinned: snapshot.pinned,
        currentDrawerNodeId: view.drawerNode?.id ?? null,
        selectedIds: state.selectedIds,
        selectedId: state.selectedId,
        nodes: state.nodes,
      });
      if (nextNodeId) {
        commitSnapshot({
          ...snapshot,
          drawer: Object.freeze({
            nodeId: nextNodeId,
            tab: 'content',
            anchorNonce: anchorNonceSeq,
          }),
        });
      }
    }
  };

  const bindEventsPort = (): void => {
    const currentPort = resolveEnv();
    if (boundEventsPort === currentPort && offOpenDrawerEvent !== null) return;
    offOpenDrawerEvent?.();
    boundEventsPort = currentPort;
    offOpenDrawerEvent = currentPort.events.onOpenDrawer((detail: OpenDrawerEventDetail) => {
      openDrawer({
        nodeId: detail?.nodeId,
        deliverySlug: detail?.deliverySlug,
        tab: detail?.tab,
        section: detail?.section,
        anchorId: detail?.anchorId,
      });
    });
  };

  const stop = (): void => {
    if (!started) return;
    started = false;
    offStore?.();
    offStore = null;
    offOpenDrawerEvent?.();
    offOpenDrawerEvent = null;
    boundEventsPort = null;
  };

  const start = (): (() => void) => {
    bindEventsPort();
    if (started) return stop;
    started = true;
    const initialStoreState = store.getState();
    prevSelectionKey = initialStoreState.selectedIds.length === 1 ? initialStoreState.selectedId : null;
    if (initialStoreState.sourceReader !== null && (snapshot.drawer !== null || snapshot.pinned || snapshot.fullscreen !== null)) {
      commitSnapshot({
        ...snapshot,
        drawer: null,
        pinned: false,
        fullscreen: null,
      });
    } else {
      checkPendingSavedEvidence(initialStoreState);
    }
    offStore = store.subscribe(handleStoreChange);
    return stop;
  };

  const ensureStarted = (): void => {
    start();
  };

  const reset = (): void => {
    anchorNonceSeq = 0;
    syncBaselinesFromStore(store.getState());
    if (started) {
      bindEventsPort();
    }
    commitSnapshot({
      drawer: null,
      pinned: false,
      width: initialWidth,
      fullscreen: null,
    });
  };

  const bindSurface = (binding: InspectorSurfaceBinding): (() => void) => {
    surface = { ...binding };
    return () => {
      if (surface.getPortalRoot === binding.getPortalRoot && surface.focusCanvasNode === binding.focusCanvasNode) {
        surface = {};
      }
    };
  };

  const getSnapshot = (): InspectorShellSnapshot => snapshot;

  const getCardFullscreenSnapshot = (nodeId: string): CardFullscreenSliceSnapshot => {
    const view = resolveInspectorShellView(snapshot, store.getState());
    if (view.activeFullscreenNodeId !== nodeId || snapshot.fullscreen === null) {
      return CLOSED_CARD_FULLSCREEN;
    }
    const root = snapshot.fullscreen.root ?? surface.getPortalRoot?.() ?? null;
    if (
      cachedCardFullscreen
      && cachedCardFullscreen.nodeId === nodeId
      && cachedCardFullscreen.slice.isOpen
      && cachedCardFullscreen.slice.root === root
    ) {
      return cachedCardFullscreen.slice;
    }
    const slice: CardFullscreenSliceSnapshot = Object.freeze({
      isOpen: true,
      root,
    });
    cachedCardFullscreen = { nodeId, slice };
    return slice;
  };

  const resolveView = (
    storeState?: Pick<InspectorShellStoreSlice, 'nodes' | 'sourceReader' | 'recordPresentation'>,
  ): InspectorShellResolvedView => resolveInspectorShellView(snapshot, storeState ?? store.getState());

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    start,
    ensureStarted,
    stop,
    reset,
    bindSurface,
    getSnapshot,
    getCardFullscreenSnapshot,
    resolveView,
    subscribe,
    openDrawer,
    closeDrawer,
    setPinned,
    togglePin,
    setWidth,
    toggleDrawerExpand,
    toggleSourceReaderExpand,
    openSourceReader,
    closeSourceReader,
    openCardFullscreen,
    closeCardFullscreen,
    switchDrawerToFullscreen,
    switchFullscreenToDrawer,
  };
}

export const defaultInspectorShell: InspectorShellController = createInspectorShellController();
defaultInspectorShell.ensureStarted();
registerDefaultWorkbenchResetHook(() => {
  defaultInspectorShell.reset();
});

export function useInspectorShellSnapshot(
  controller: InspectorShellController = defaultInspectorShell,
): InspectorShellSnapshot {
  return useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
}

export interface InspectorCardFullscreenControls {
  readonly isOpen: boolean;
  readonly root: ShadowRoot | Document | null;
  open: (triggerEl?: InspectorFocusTarget | null) => boolean;
  close: (options?: { restoreFocus?: boolean }) => boolean;
  switchToDrawer: (tab?: RightDrawerTab) => boolean;
}

export function useInspectorCardFullscreen(
  nodeId: string,
  options?: {
    enabled?: boolean;
    controller?: InspectorShellController;
  },
): InspectorCardFullscreenControls {
  const enabled = options?.enabled !== false;
  const controller = options?.controller ?? defaultInspectorShell;
  const getSlice = () => (enabled ? controller.getCardFullscreenSnapshot(nodeId) : CLOSED_CARD_FULLSCREEN);
  const slice = useSyncExternalStore(controller.subscribe, getSlice, getSlice);

  return useMemo(
    () => ({
      isOpen: slice.isOpen,
      root: slice.root,
      open: (triggerEl?: InspectorFocusTarget | null) => {
        if (!enabled) return false;
        return controller.openCardFullscreen(nodeId, {
          ...(triggerEl ? { returnFocusEl: triggerEl } : {}),
        });
      },
      close: (closeOptions?: { restoreFocus?: boolean }) => controller.closeCardFullscreen(closeOptions),
      switchToDrawer: (tab: RightDrawerTab = 'content') => controller.switchFullscreenToDrawer(nodeId, tab),
    }),
    [controller, enabled, nodeId, slice.isOpen, slice.root],
  );
}
