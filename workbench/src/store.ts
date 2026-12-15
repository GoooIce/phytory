import { create } from 'zustand';
import { hasOpenModalDialog } from './lib/a11y.ts';
import { GUIDED_TUTORIAL_STEPS, buildGuidedTutorialGraph } from './lib/guided-tutorial.ts';
import type { SourceHighlightTarget, SourceReaderCardMemory } from './lib/materials/types.ts';
import type { ResearchLocatorNavigation, VerificationVisit } from './lib/structured-research/index.ts';
import { assignUnassignedChatDraft, chatDraftKey, queueChatHandoff } from './lib/chat-drafts.ts';
import {
  DEFAULT_VIEWPORT,
  UI_SLICE_KEY,
  parseUiSlice,
  parseReading,
  resolveSettingsSectionCategory,
  serializeUiSlice,
  type SettingsCategory,
  type WorkbenchRoute,
  type WorkbenchViewport,
  type WorkbenchReading,
} from './lib/ui-slice.ts';
import { clampZoom, computeNextZoomTier, type ZoomTier } from './lib/zoom.ts';
import {
  readingHistorySnapshot,
  initialReadingHistory,
  restoreReadingHistory,
  syncReadingHistory,
  type ReadingHistorySnapshot,
} from './lib/reading-history.ts';
import {
  FRAME_DEFAULT_HEIGHT,
  FRAME_DEFAULT_WIDTH,
  canConnect,
  computeEnclosingFrameBounds,
  frameMembers,
  isFrameNode,
  nodeHeight,
  reconnectedEdge,
} from './lib/graph.ts';
import { autoLayout, placeNewNodes, placeNodeCopies, type CardSize } from './lib/layout.ts';
import { evidenceForTurn, identityForTurn, type SessionTurn } from './lib/session-turns.ts';
import {
  canRedo,
  canUndo,
  emptyHistory,
  recordHistory,
  redoHistory,
  undoHistory,
  type HistoryState,
  type Snapshot,
} from './lib/history.ts';
import {
  encodeGraph,
  decodeGraph,
  isContentKind,
  isContextEdge,
  isTruthProjectedNodeData,
  type DecodedGraph,
  type TitleSource,
  type WorkbenchEdge,
  type WorkbenchGraph,
  type WorkbenchNode,
  type ProjectMeta,
  type WorkbenchNodeData,
  DEFAULT_CANVAS_TITLE,
} from './lib/model.ts';
import {
  isCardInteractiveViewAllowedForNode,
  normalizeCardInteractiveViewRecord,
} from '../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';
import {
  buildDeterministicCanvasTitleFallback,
  buildDeterministicFrameTitleSuggestion,
  buildDeterministicNodeTitleFallback,
  getTitleActionHandlers,
} from './lib/title-actions.ts';
import { applyCanvasDraftCommand, draftWireRejectionReason } from './lib/canvas-drafts.ts';
import {
  clearActiveProject,
  createWorkbenchProject,
  deleteWorkbenchProject,
  listPersistedProjects,
  loadProjectById,
  loadWorkbenchGraph,
  readProjectCatalog,
  renameWorkbenchProject,
  saveWorkbenchGraph,
  setActiveProject,
  setWorkbenchProjectArchived,
  updatePersistedProject,
  updateWorkbenchProjectTitleMeta,
  encodeProjectMutation,
  encodeSharedProjectMutation,
  type CreateWorkbenchProjectOptions,
  type RenameWorkbenchProjectOptions,
  type UpdateWorkbenchProjectTitleMetaPatch,
} from './lib/graph-storage.ts';
import {
  loadSettings,
  normalizeAgentModel,
  normalizeAutoTitleModel,
  normalizeCardViewCustomEndpoint,
  normalizeCardViewDecisionModel,
  normalizeCardViewDecisionStrategy,
  normalizeCardViewFallbackModel,
  normalizeWorkbenchTheme,
  saveAgentModel,
  saveAgentPreset,
  saveAgentReasoningEffort,
  saveAutoTitleEnabled,
  saveAutoTitleModel,
  saveCardInteractiveViewEnabled,
  saveCardViewCustomEndpoint,
  saveCardViewDecisionModel,
  saveCardViewDecisionStrategy,
  saveCardViewFallbackModel,
  saveExecutionBudget,
  saveAgentRole,
  saveLocale,
  savePaper,
  saveTheme,
  saveRecordPresentation,
  saveTutorialDone,
  type AgentRoleChoice,
  type CardViewDecisionStrategy,
  type WorkbenchLocale,
  type WorkbenchTheme,
  type ExecutionBudget,
} from './lib/settings.ts';
import { rememberImportedSessionTitleForProject } from './lib/session-copies.ts';
import { defaultPresentationModeStore } from './lib/isolated-panel-coordinator.ts';
import { DEFAULT_CORPUS, corpusGraph } from './lib/corpus.ts';
import { readSessionLog, type HostSession } from './lib/host-bridge.ts';
import { parseSessionJsonl } from './lib/session-turns.ts';
import { readOnlyGraphFromHash } from './lib/readonly-link.ts';
import { CanvasViewHistory } from './lib/canvas-view.ts';
import {
  buildSafeStoppedSnapshot,
  formatBoundaryDeleteStoppedToastText,
  formatOrdinaryDeleteToastText,
  planCanvasNodeDeletion,
  revertQueuedGraphForDeletedParents,
  type DeleteBoundaryConfirm,
} from './lib/canvas-delete-protection.ts';
import { listCanvasExecutions, stopCanvasTurnForDeletion } from './lib/canvas-turn/index.ts';
import { sharedCanvasActive, sharedCanvasEnabled, refreshSharedCanvases, subscribeSharedCanvases } from './lib/shared-canvas-client.ts';
import { hydrateSessionAssociationsFromHost, readSessionAssociationViews } from './lib/session-associations.ts';
import { defaultMaterialsHost, hasMaterialsHostBridge } from './lib/host-bridge.ts';
import {
  getDefaultWorkspaceId,
  hydrateCanvasWorkspaceBindingsFromHost,
  hydrateWorkspaceOnboardingFromHost,
  inheritedCanvasWorkspace,
  readHostWorkspacesState,
  rememberCanvasWorkspace,
  resolveAvailableDefaultWorkspaceId,
  syncDefaultWorkspaceFromItems,
} from './lib/canvas-workspace-selection.ts';
import type {
  CollaborationArtifactRecord,
  PhytoryWorkspaceSnapshot,
  WorkItemState,
} from '../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import {
  isWorkDependencyEdge,
  isWorkItemProjectionNode,
  mergeWorkItemProjection,
  phytoryRegionFrameId,
  pinnedArtifactNodeId,
  workItemNodeId,
  type CanvasLens,
} from './lib/phytory-projection.ts';
import {
  createPhytoryContextPointer,
  createPhytoryWorkItem,
  deletePhytoryWorkItem,
  fetchPhytorySnapshot,
  updatePhytoryWorkItem,
  type UpdateWorkItemInput,
} from './lib/phytory-work-client.ts';
import {
  createProvenanceEdge,
  evaluateWorkItemFrameDrop,
  planDependencyEdgeAdd,
  planDependencyEdgeRemove,
  planWorkItemDeleteBoundary,
  type PromotionTargetKind,
  type WorkItemConflictState,
  type WorkItemDeleteBoundaryConfirm,
  type WorkItemDeleteTier,
} from './lib/phytory-writeback.ts';
import {
  canWriteGraph,
  createProjectionRefreshAuthority,
  executeGraphTransaction,
  type GraphTransactionRecipe,
  type GraphWriteExpectation,
  type GraphWriteIntent,
  type GraphWriteResult,
} from './lib/canvas-graph-transaction.ts';
import {
  createWorkspaceBindingCoordinator,
  type WorkspaceBindingCoordinator,
  type WorkspaceBindingCoordinatorDeps,
} from './lib/workspace-binding-coordinator.ts';

const HIDDEN_WORK_ITEMS_PREFIX = 'phytory.canvas-hidden-work-items.v1:';

function readHiddenWorkItemIds(projectId: string | null): string[] {
  if (!projectId || typeof globalThis.localStorage === 'undefined') return [];
  try {
    const raw = globalThis.localStorage.getItem(`${HIDDEN_WORK_ITEMS_PREFIX}${encodeURIComponent(projectId)}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string' && id.trim().length > 0) : [];
  } catch {
    return [];
  }
}

function writeHiddenWorkItemIds(projectId: string | null, ids: string[]): void {
  if (!projectId || typeof globalThis.localStorage === 'undefined') return;
  try {
    const key = `${HIDDEN_WORK_ITEMS_PREFIX}${encodeURIComponent(projectId)}`;
    if (ids.length === 0) globalThis.localStorage.removeItem(key);
    else globalThis.localStorage.setItem(key, JSON.stringify([...new Set(ids)]));
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

// Module-level on purpose: dsh unmounts the workbench panel when the user
// switches to the chat. The store outlives the mount, so selection, route,
// viewport and the graph survive without a keep-alive host slot.
// IndexedDB/localStorage cover a full page reload.

const GRAPH_SAVE_DELAY_MS = 300;
const SHARED_SYNC_INTERVAL_MS = 1_000;

export interface WorkbenchStorePersistenceAdapter {
  loadWorkbenchGraph: typeof loadWorkbenchGraph;
  loadProjectById: typeof loadProjectById;
  listPersistedProjects: typeof listPersistedProjects;
  saveWorkbenchGraph: typeof saveWorkbenchGraph;
  updatePersistedProject: typeof updatePersistedProject;
  setActiveProject: typeof setActiveProject;
  clearActiveProject: typeof clearActiveProject;
  createWorkbenchProject: typeof createWorkbenchProject;
  deleteWorkbenchProject: typeof deleteWorkbenchProject;
  renameWorkbenchProject: typeof renameWorkbenchProject;
  setWorkbenchProjectArchived: typeof setWorkbenchProjectArchived;
  updateWorkbenchProjectTitleMeta: typeof updateWorkbenchProjectTitleMeta;
  readProjectCatalog: typeof readProjectCatalog;
}

export interface WorkbenchStoreSharedCanvasAdapter {
  enabled: () => Promise<boolean>;
  active: () => boolean;
  subscribe: (listener: () => void) => () => void;
  refresh: (canAdopt?: () => boolean) => Promise<boolean>;
}

export interface WorkbenchStoreIdleDomAdapter {
  canApplySharedRead: () => boolean;
}

export interface CreateWorkbenchStoreOptions {
  persistence?: Partial<WorkbenchStorePersistenceAdapter>;
  sharedCanvas?: Partial<WorkbenchStoreSharedCanvasAdapter>;
  idleDom?: Partial<WorkbenchStoreIdleDomAdapter>;
  coordinator?: Partial<WorkspaceBindingCoordinatorDeps>;
  saveDelayMs?: number;
  sharedSyncIntervalMs?: number;
}

export interface MenuState {
  kind: 'node';
  x: number;
  y: number;
  nodeId: string;
}

export interface PdfHighlightTarget {
  entryId?: string;
  page: number;
  rects?: Array<{ x: number; y: number; w: number; h: number }>;
  fileVersion?: string;
  filename?: string;
  image?: string;
}

export type SourceReaderMode = 'drawer' | 'fullscreen';

export interface SourceReaderSessionState {
  nodeId: string;
  mode: SourceReaderMode;
  highlight: SourceHighlightTarget | null;
  nonce: number;
}

export interface FocusRequest {
  id: string;
  nonce: number;
  zoom?: number;
  savedEvidence?: true;
  draftInput?: true;
  researchLocator?: ResearchLocatorNavigation;
  verificationVisit?: VerificationVisit;
  pdfHighlight?: PdfHighlightTarget;
  sourceHighlight?: SourceHighlightTarget;
}

export const DEFAULT_TOAST_DURATION_MS = 3_200;
export const DEFAULT_UNDO_TOAST_DURATION_MS = 7_000;

export interface ToastOptions {
  undoable?: boolean;
  durationMs?: number;
  actionLabel?: string;
  onUndo?: () => void;
}

export interface ToastItem {
  id: string;
  kind: 'info' | 'success' | 'error';
  text: string;
  undoable: boolean;
  durationMs: number;
  actionLabel?: string;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  defaultFocus?: 'cancel' | 'confirm';
  tone?: 'default' | 'danger';
  details?: string[];
}

export interface ConfirmRequest extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

export type { DeleteBoundaryConfirm };

export interface WorkbenchState {
  ready: boolean;
  error: string | null;
  projectRecovery: 'missing' | 'unreadable' | null;
  saveError: string | null;
  syncError: string | null;
  source: 'project' | 'corpus' | 'share' | null;
  readOnly: boolean;
  projectId: string | null;
  projectName: string | null;
  projectTitleSource: TitleSource | null;
  projectTitleLocked: boolean;
  corpusId: string | null;
  projects: ProjectMeta[];
  switchingProject: boolean;
  agentModel: string;
  agentPreset: string;
  agentReasoningEffort: string;
  executionBudget: ExecutionBudget;
  agentRole: AgentRoleChoice | null;
  /** Single-record presentation card lock on the canvas (distinct from Stage Presentation Mode). */
  recordPresentation: boolean;
  /** The single evidence node shown by the optional presentation card. */
  presentationRecordId: string | null;
  tutorialDone: boolean;
  tutorialActive: boolean;
  tutorialStep: number;
  tutorialReturnSnapshot: {
    projectId: string | null;
    source: 'project' | 'corpus' | 'share' | null;
    corpusId: string | null;
    route: WorkbenchRoute;
    readOnly: boolean;
  } | null;
  openGuidedTutorial: () => void;
  setTutorialStep: (index: number) => void;
  exitGuidedTutorial: (options?: { skipProjectRestore?: boolean; preserveRoute?: boolean }) => void;
  paper: 'plain' | 'grid';
  theme: WorkbenchTheme;
  /** Outer host sidebar collapsed state (defaults false = expanded when standalone/unbridged). */
  sidebarCollapsed: boolean;
  locale: WorkbenchLocale;
  autoTitleEnabled: boolean;
  autoTitleModel: string;
  cardInteractiveViewEnabled: boolean;
  cardViewDecisionStrategy: CardViewDecisionStrategy;
  cardViewDecisionModel: string;
  cardViewFallbackModel: string;
  cardViewCustomEndpoint: string;
  /** Auxiliary handoffs retain their originating canvas/session destination. */
  chatPrompts: Record<string, string>;
  /** Unsent text scoped to canvas/session, kept only for this page lifetime. */
  chatDrafts: Record<string, string>;
  setChatDraft: (key: string, text: string) => void;
  assignUnassignedChatDraft: (projectId: string | null, sessionId: string) => void;
  toasts: ToastItem[];
  confirmRequest: ConfirmRequest | null;
  deleteBoundaryConfirm: DeleteBoundaryConfirm | null;
  route: WorkbenchRoute;
  settingsCategory: SettingsCategory;
  settingsActiveSection: string | null;
  settingsFocusSection: string | null;
  reading: WorkbenchReading;
  readingRestore: number;
  rememberReading: (reading: WorkbenchReading) => void;
  /** Active workspace in Session Mode (null = explicitly unbound / no workspace). */
  sessionModeWorkspaceId: string | null;
  /** Active session ID in Session Mode. */
  sessionModeSessionId: string | null;
  /** Active workspace filter in the shared outer left sidebar ('' = all workspaces). */
  sidebarWorkspaceFilter: string;
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
  selectedIds: string[];
  selectedId: string | null;
  selectedEdgeId: string | null;
  viewport: WorkbenchViewport;
  zoomTier: ZoomTier;
  /** false when the camera was never persisted → the canvas fits the graph. */
  restoredViewport: boolean;
  history: HistoryState;
  dirty: boolean;
  revision: number;
  fitRequest: number;
  /** Monotonic marker so an unhandled fitRequest created while CanvasRoute is
   *  unmounted executes on mount/init, while handled fits never re-fire on remount. */
  fitHandledNonce: number;
  focusRequest: FocusRequest | null;
  /** Monotonic marker so a focus request survives a route remount without
   *  firing again, and a new request always gets a higher nonce. */
  focusHandledNonce: number;
  /** Single-instance Source Reader state (outside React Flow node tree, ADR-0011). */
  sourceReader: SourceReaderSessionState | null;
  /** Per-card Source Reader state memory (page, activeSheet, entryId, scrollTop, viewMode). */
  sourceReaderMemory: Record<string, SourceReaderCardMemory>;
  /** Target Reference Source node ID for the Workspace Path Relocate modal dialog. */
  relocateSourceNodeId: string | null;
  /** Per-session answer probe: how many turns the session log holds and how
   *  many are already on the canvas. A delivered draft reads this to tell
   *  "waiting for dsh" apart from "answered, not imported". */
  sessionProbe: Record<string, { turns: number; imported: number; at: number }>;
  menu: MenuState | null;
  /** Spec #33: Frontier Spotlight default ('frontier') with one-click 'all' ("全量共存") toggle. */
  canvasLens: CanvasLens;
  phytoryWorkspaceId: string | null;
  /** Monotonic generation incremented on every `(projectId, workspaceId)` resolution or switch. */
  bindingEpoch: number;
  phytorySnapshot: PhytoryWorkspaceSnapshot | null;
  hiddenWorkItemIds: string[];
  workItemDeleteConfirm: WorkItemDeleteBoundaryConfirm | null;
  workItemConflicts: Record<string, WorkItemConflictState>;
  promotionPrompt: { sourceNodeId: string } | null;
  triageCreatePromptOpen: boolean;
  workspaceInitPrompt: {
    mode?: 'onboarding' | 'bind';
    command: string;
    reason: string;
    pendingText?: string;
    sourceNodeId?: string;
    preserveActiveCanvasBinding?: boolean;
  } | null;

  /** Guarded canvas graph transaction seam (Q15, Q17, Q20). */
  transactGraph: <TResult = void>(
    intent: Exclude<GraphWriteIntent, 'persist'>,
    expect: GraphWriteExpectation | undefined,
    recipe: GraphTransactionRecipe<WorkbenchState, TResult>,
  ) => GraphWriteResult<TResult>;

  setCanvasLens: (lens: CanvasLens) => void;
  toggleCanvasLens: () => void;
  setPhytoryWorkspaceId: (workspaceId: string | null) => void;
  pinArtifactToCanvas: (artifact: CollaborationArtifactRecord, ownerNodeId?: string) => void;
  hideWorkItemsInView: (workItemIds: string[]) => void;
  restoreHiddenWorkItems: () => void;
  updateWorkItemTruth: (
    workItemId: string,
    patch: UpdateWorkItemInput,
    options?: { localDraft?: { title?: string; body?: string; state?: WorkItemState; claimedBy?: string | null } },
  ) => Promise<{ ok: boolean; conflict?: boolean; error?: string }>;
  resolveWorkItemConflict: (workItemId: string, resolution: 'adopt-disk' | 'overwrite-local') => Promise<boolean>;
  handleNodeDragDrop: (nodeId: string, preDragPosition: { x: number; y: number }) => Promise<void>;
  cancelWorkItemDeleteBoundary: () => void;
  confirmWorkItemDeleteBoundary: (tier: WorkItemDeleteTier, physicalConfirmed: boolean) => Promise<void>;
  openPromotionPrompt: (sourceNodeId: string) => void;
  closePromotionPrompt: () => void;
  openTriageCreatePrompt: () => void;
  closeTriageCreatePrompt: () => void;
  addProvenanceEdge: (sourceNodeId: string, targetNodeId: string) => void;
  promoteThoughtNode: (input: {
    sourceNodeId: string;
    targetKind: PromotionTargetKind;
    title: string;
    body: string;
    targetEffortSlug?: string;
    targetEffortId?: string;
  }) => Promise<{ ok: boolean; targetNodeId?: string; error?: string }>;
  openWorkspaceInitPrompt: (req: {
    mode?: 'onboarding' | 'bind';
    command: string;
    reason: string;
    pendingText?: string;
    sourceNodeId?: string;
    preserveActiveCanvasBinding?: boolean;
  }) => void;
  closeWorkspaceInitPrompt: () => void;

  setRoute: (route: WorkbenchRoute) => void;
  setSettingsCategory: (category: SettingsCategory) => void;
  openSettingsSection: (section: string, category?: SettingsCategory) => void;
  clearSettingsFocusSection: () => void;
  enterSessionMode: (options?: {
    sessionId?: string | null;
    workspaceId?: string | null;
    explicitUnbound?: boolean;
  }) => void;
  enterCanvasMode: () => void;
  setSessionModeWorkspace: (workspaceId: string | null) => void;
  setSessionModeSession: (sessionId: string | null) => void;
  setSidebarWorkspaceFilter: (workspaceId: string) => void;
  select: (id: string | null, additive?: boolean) => void;
  setSelection: (ids: string[], primary?: string | null) => void;
  selectEdge: (id: string | null) => void;
  clearSelection: () => void;
  setViewport: (viewport: WorkbenchViewport) => void;
  requestFit: () => void;
  markFitHandled: (nonce: number) => void;
  focusNode: (id: string, options?: { savedEvidence?: boolean; draftInput?: boolean; researchLocator?: ResearchLocatorNavigation; verificationVisit?: VerificationVisit; pdfHighlight?: PdfHighlightTarget; sourceHighlight?: SourceHighlightTarget }) => void;
  markFocusHandled: (nonce: number) => void;
  openSourceReader: (
    nodeId: string,
    options?: {
      mode?: SourceReaderMode;
      entryId?: string | null;
      highlight?: SourceHighlightTarget | null;
    },
  ) => void;
  closeSourceReader: () => void;
  setSourceReaderMode: (mode: SourceReaderMode) => void;
  clearSourceReaderHighlight: () => void;
  rememberSourceReaderState: (
    nodeId: string,
    patch: Partial<SourceReaderCardMemory>,
    persistToNode?: boolean,
  ) => void;
  openSourceRelocateDialog: (nodeId: string) => void;
  closeSourceRelocateDialog: () => void;
  openMenu: (kind: 'node', x: number, y: number, nodeId: string) => void;
  closeMenu: () => void;

  record: () => void;
  moveNode: (id: string, position: { x: number; y: number }) => void;
  resizeNode: (id: string, width: number, height: number) => void;
  toggleCollapse: (id: string) => void;
  setArchived: (ids: string[], archived: boolean) => void;
  setNodeRejectedExploration: (id: string, rejected: boolean, reason?: string) => boolean;
  updateNodeRejectedExplorationReason: (id: string, reason?: string) => boolean;
  setNodeDisplayTitle: (
    id: string,
    title: string | null,
    options?: { source?: TitleSource; locked?: boolean; record?: boolean; force?: boolean },
  ) => void;
  setNodeTitleLocked: (id: string, locked: boolean) => void;
  updateNodeData: (id: string, patch: Partial<WorkbenchNodeData>, record?: boolean) => void;
  setNodeKind: (id: string, kind: WorkbenchNodeData['kind']) => void;
  deleteNodes: (ids: string[]) => void;
  deleteEdges: (ids: string[]) => void;
  deleteSelection: () => void;
  confirmDeleteBoundary: () => Promise<void>;
  cancelDeleteBoundary: () => void;
  connect: (connection: { source: string | null; target: string | null }) => boolean;
  reconnect: (edgeId: string, connection: { source: string | null; target: string | null }) => boolean;
  duplicateNodes: (ids: string[]) => void;
  alignNodes: (ids: string[]) => void;
  createFrame: (
    position?: { x: number; y: number },
    bounds?: { width?: number; height?: number; title?: string },
  ) => string | null;
  wrapNodesInFrame: (ids: string[]) => string | null;
  autoLayoutGraph: () => void;
  undo: () => void;
  redo: () => void;
  setSaveError: (message: string | null) => void;
  switchProject: (projectId: string) => Promise<boolean>;
  /** Read one session log and record how many of its turns are on the canvas. */
  probeSessionTurns: (sessionId: string) => Promise<void>;
  /** Record which node imported a request's answer, from the request itself. */
  linkRequestAnswer: (requestNodeId: string, answerNodeId: string) => void;
  /** Import one session's turns by id, reading its log first. */
  importSessionById: (sessionId: string) => Promise<ImportedTurns | null>;
  /** Create an empty canvas, switch to it and return its id. */
  createCanvas: (
    name?: string,
    options?: { skipWorkspaceInitPrompt?: boolean; workspaceId?: string | null } & CreateWorkbenchProjectOptions,
  ) => Promise<string | null>;
  renameCanvas: (projectId: string, name: string, options?: RenameWorkbenchProjectOptions) => Promise<boolean>;
  setCanvasTitleMetadata: (projectId: string, patch: UpdateWorkbenchProjectTitleMetaPatch) => Promise<boolean>;
  unlockCanvasTitle: (projectId: string) => Promise<boolean>;
  regenerateCanvasTitle: (projectId: string) => Promise<boolean>;
  regenerateNodeTitle: (nodeId: string) => Promise<boolean>;
  suggestFrameTitle: (frameId: string) => Promise<boolean>;
  /** Hide or restore a canvas; hiding the open one first leaves it. */
  archiveCanvas: (projectId: string, archived?: boolean) => Promise<boolean>;
  deleteCanvas: (projectId: string) => Promise<boolean>;
  setAgentModel: (model: string) => void;
  setAgentPreset: (preset: string) => void;
  setAgentReasoningEffort: (effort: string) => void;
  setExecutionBudget: (budget: ExecutionBudget) => void;
  setAgentRole: (role: AgentRoleChoice | null) => void;
  setRecordPresentation: (on: boolean) => void;
  startPresentation: (nodeId: string) => void;
  stopPresentation: () => void;
  setTutorialDone: (done: boolean) => void;
  setPaper: (paper: 'plain' | 'grid') => void;
  setTheme: (theme: WorkbenchTheme) => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setLocale: (locale: WorkbenchLocale) => void;
  setAutoTitleEnabled: (enabled: boolean) => void;
  setAutoTitleModel: (model: string) => void;
  setCardInteractiveViewEnabled: (enabled: boolean) => void;
  setCardViewDecisionStrategy: (strategy: CardViewDecisionStrategy) => void;
  setCardViewDecisionModel: (model: string) => void;
  setCardViewFallbackModel: (model: string) => void;
  setCardViewCustomEndpoint: (endpoint: string) => void;
  queueChatPrompt: (text: string | null, draftKey?: string) => void;
  notify: (kind: ToastItem['kind'], text: string, options?: ToastOptions) => void;
  dismissToast: (id: string) => void;
  pauseToast: (id: string) => void;
  resumeToast: (id: string) => void;
  triggerToastUndo: (id: string) => void;
  requestConfirm: (options: ConfirmOptions) => Promise<boolean>;
  resolveConfirm: (ok: boolean) => void;
  createRequestNode: (question: string, options?: { fromNodeId?: string | null; replayOf?: string | null; hypothesisId?: string | null }) => string;
  /** One undo step for a batch of composed questions: a pending node per item,
   *  none delivered. Returns the new node ids in order. */
  createRequestBatch: (items: Array<{ question: string; hypothesisId?: string }>) => string[];
  /** The hypothesis flavour of the batch; kept as the named call the ledger makes. */
  createHypothesisRequests: (items: Array<{ hypothesisId: string; question: string }>) => string[];
  /** Record whether the composed question actually reached a dsh session. */
  markRequestDelivery: (nodeId: string, delivery: NonNullable<WorkbenchNodeData['researchDelivery']>, sessionId?: string | null) => void;
  importSessionTurns: (sessionId: string, turns: SessionTurn[], options?: { sessionTitle?: string | null }) => ImportedTurns;
  syncSessionTurns: (sessionId: string, turns: SessionTurn[], options?: { select?: boolean }) => SyncResult;
}

/** What one sync added or changed, split so the UI can say "evidence"
 *  separately from "session text only" instead of reporting one misleading
 *  total. */
export interface SyncResult {
  added: number;
  updated: number;
  evidence: number;
  /** Newest node carrying an EvidenceRecord, when one was added or updated. */
  latestEvidenceId: string | null;
  /** Newest node touched by this call, evidence or not. */
  latestNodeId: string | null;
}

export interface ImportedTurns extends SyncResult {
  /** Turns that were already on the canvas before this call. */
  already: number;
}

function hostSession(sessionId: string, live: boolean): HostSession {
  return { id: sessionId, live, title: null, cwd: null, createdAt: null, mtime: null, seq: null };
}

/** Read a session log; the live namespace first, the disk namespace second. */
async function readSessionLogText(sessionId: string): Promise<string | null> {
  try {
    return await readSessionLog(hostSession(sessionId, true));
  } catch {
    try {
      return await readSessionLog(hostSession(sessionId, false));
    } catch {
      return null;
    }
  }
}
interface ToastTimerEntry {
  timer: ReturnType<typeof globalThis.setTimeout> | null;
  remainingMs: number;
  startedAt: number;
  paused: boolean;
  onUndo?: () => void;
}

function unrefTimer(timer: unknown): void {
  if (
    timer
    && typeof timer === 'object'
    && 'unref' in timer
    && typeof (timer as { unref?: () => void }).unref === 'function'
  ) {
    (timer as { unref: () => void }).unref();
  }
}

function createToastTimerRegistry() {
  const toastTimers = new Map<string, ToastTimerEntry>();

  function clearToastEntry(id: string): void {
    const entry = toastTimers.get(id);
    if (entry?.timer !== null && entry?.timer !== undefined) globalThis.clearTimeout(entry.timer);
    toastTimers.delete(id);
  }

  function clearAllToastEntries(): void {
    for (const id of [...toastTimers.keys()]) clearToastEntry(id);
  }

  return { toastTimers, clearToastEntry, clearAllToastEntries };
}

function uniqueIds(nodes: WorkbenchNode[], ids: string[]): string[] {
  const known = new Set(nodes.map((node) => node.id));
  return [...new Set(ids)].filter((id) => known.has(id));
}

/** A fit request must outrank both the last request and the last handled one,
 *  so pre-mount requests execute once on CanvasRoute init without re-firing on remount. */
function nextFitNonce(state: {
  fitRequest: number;
  fitHandledNonce: number;
}): number {
  return Math.max(state.fitRequest, state.fitHandledNonce) + 1;
}

/** A focus request must outrank both the last request and the last handled
 *  one, otherwise a request created after a graph reload can be skipped. */
function nextFocusNonce(state: {
  focusRequest: FocusRequest | null;
  focusHandledNonce: number;
}): number {
  return Math.max(state.focusRequest?.nonce ?? 0, state.focusHandledNonce) + 1;
}

function lineageEdgesFor(nodes: WorkbenchNode[], edges: WorkbenchEdge[]): WorkbenchEdge[] {
  const existing = new Set(edges
    .filter((edge) => edge.data.isEvidenceLineage === true)
    .flatMap((edge) => {
      const keys = [`${edge.source}->${edge.target}`];
      if (typeof edge.data.supersedesNodeId === 'string' && edge.data.supersedesNodeId !== '') {
        const replacement = edge.source === edge.data.supersedesNodeId ? edge.target : edge.source;
        keys.push(`${replacement}->${edge.data.supersedesNodeId}`);
      }
      return keys;
    }));
  const additions: WorkbenchEdge[] = [];
  for (const node of nodes) {
    if (typeof node.data.replayOf !== 'string' || node.data.replayOf === '') continue;
    const state = node.data.record?.validation?.state;
    if (state !== 'validated' && state !== 'repaired') continue;
    const key = `${node.id}->${node.data.replayOf}`;
    if (existing.has(key)) continue;
    existing.add(key);
    additions.push({
      id: `lineage-${node.data.replayOf}-${node.id}`,
      source: node.id,
      target: node.data.replayOf,
      data: {
        isCrossLink: true,
        isEvidenceLineage: true,
        supersedesNodeId: node.data.replayOf,
        createdAt: node.data.modifiedAt ?? new Date().toISOString(),
      },
    });
  }
  return additions;
}

function primaryOf(ids: string[], primary: string | null | undefined): string | null {
  if (primary !== null && primary !== undefined && ids.includes(primary)) return primary;
  return ids.length === 0 ? null : ids[ids.length - 1];
}

function outgoingId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  return `e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function removeNodes(state: WorkbenchState, targets: Set<string>, snapshotOverride?: Snapshot): Partial<WorkbenchState> {
  const remaining = state.nodes.filter(node => !targets.has(node.id));
  const remainingEdges = state.edges.filter(edge => !targets.has(edge.source) && !targets.has(edge.target));
  const { nodes, edges } = revertQueuedGraphForDeletedParents(remaining, state.nodes, remainingEdges, targets);
  const selectedIds = state.selectedIds.filter(id => !targets.has(id));
  const snapshot = snapshotOverride ?? { nodes: state.nodes, edges: state.edges };
  return {
    history: recordHistory(state.history, snapshot),
    nodes, edges, selectedIds, selectedId: primaryOf(selectedIds, state.selectedId),
    selectedEdgeId: state.selectedEdgeId !== null && edges.some(edge => edge.id === state.selectedEdgeId) ? state.selectedEdgeId : null,
    revision: state.revision + 1, dirty: true,
    menu: state.menu !== null && targets.has(state.menu.nodeId) ? null : state.menu,
    sourceReader: state.sourceReader !== null && targets.has(state.sourceReader.nodeId) ? null : state.sourceReader,
    relocateSourceNodeId: state.relocateSourceNodeId !== null && targets.has(state.relocateSourceNodeId) ? null : state.relocateSourceNodeId,
  };
}

const SESSION_MODE_WORKSPACE_KEY = 'phytory.session-mode-workspace.v1';

function normalizeOptionalId(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function readPersistedSessionModeWorkspace(): string | null {
  try {
    return normalizeOptionalId(globalThis.localStorage?.getItem(SESSION_MODE_WORKSPACE_KEY));
  } catch {
    return null;
  }
}

function persistSessionModeWorkspace(workspaceId: string | null): void {
  try {
    if (workspaceId) globalThis.localStorage?.setItem(SESSION_MODE_WORKSPACE_KEY, workspaceId);
    else globalThis.localStorage?.removeItem(SESSION_MODE_WORKSPACE_KEY);
  } catch {
    /* ignore storage failures */
  }
}

function latestAssociatedSessionIdForProject(projectId: string | null): string | null {
  if (!projectId) return null;
  try {
    const views = readSessionAssociationViews().filter((item) => item.projectId === projectId);
    if (views.length === 0) return null;
    let best = views[views.length - 1];
    let bestTime = best.source === 'execution' ? Date.parse(best.startedAt) : Number.NaN;
    for (const item of views) {
      if (item.source !== 'execution') continue;
      const ts = Date.parse(item.startedAt);
      if (!Number.isFinite(ts)) continue;
      if (!Number.isFinite(bestTime) || ts >= bestTime) {
        best = item;
        bestTime = ts;
      }
    }
    return best?.sessionId ?? null;
  } catch {
    return null;
  }
}

function resolveWorkspaceIdForSession(sessionId: string | null): string | null {
  if (!sessionId) return null;
  try {
    const wsState = readHostWorkspacesState(defaultMaterialsHost);
    const items = wsState?.items ?? [];
    const matches = items.filter((item) => Array.isArray(item.sessionIds) && item.sessionIds.includes(sessionId));
    if (matches.length === 1) {
      return normalizeOptionalId(matches[0].workspaceId);
    }
  } catch {
    /* ignore transient host reads */
  }
  return null;
}

function activeProjectTitleMeta(
  projects: readonly ProjectMeta[],
  projectId: string | null,
): { projectTitleSource: TitleSource | null; projectTitleLocked: boolean } {
  if (!projectId) return { projectTitleSource: null, projectTitleLocked: false };
  const match = projects.find((entry) => entry.id === projectId);
  return {
    projectTitleSource: match?.titleSource ?? null,
    projectTitleLocked: match?.titleLocked === true,
  };
}

export function createWorkbenchStore(options: CreateWorkbenchStoreOptions = {}) {
  const persistence: WorkbenchStorePersistenceAdapter = {
    loadWorkbenchGraph,
    loadProjectById,
    listPersistedProjects,
    saveWorkbenchGraph,
    updatePersistedProject,
    setActiveProject,
    clearActiveProject,
    createWorkbenchProject,
    deleteWorkbenchProject,
    renameWorkbenchProject,
    setWorkbenchProjectArchived,
    updateWorkbenchProjectTitleMeta,
    readProjectCatalog: options.persistence?.readProjectCatalog
      ?? (options.persistence?.listPersistedProjects
        ? async () => ({
            activeId: null,
            activeName: null,
            projects: await options.persistence!.listPersistedProjects!(),
            lifecycleProjects: [],
          })
        : readProjectCatalog),
    ...options.persistence,
  };
  const sharedCanvas: WorkbenchStoreSharedCanvasAdapter = {
    enabled: sharedCanvasEnabled,
    active: sharedCanvasActive,
    subscribe: subscribeSharedCanvases,
    refresh: refreshSharedCanvases,
    ...options.sharedCanvas,
  };
  const saveDelayMs = options.saveDelayMs ?? GRAPH_SAVE_DELAY_MS;
  const sharedSyncIntervalMs = options.sharedSyncIntervalMs ?? SHARED_SYNC_INTERVAL_MS;

  // Instance-scoped mutable state (Q19=A: zero module-level mutable globals shared across stores)
  const { toastTimers, clearToastEntry, clearAllToastEntries } = createToastTimerRegistry();
  const canvasViews = new CanvasViewHistory();
  const cardSizes = new WeakMap<WorkbenchNodeData, CardSize>();
  const sessionIdsInFlight = new Set<string>();
  const canvasProjectWriteListeners = new Set<(projectId: string) => void>();
  let loadedDecoded: DecodedGraph | null = null;
  let workspaceScopeExplicitlySet = false;
  let hydrateWorkspaceUnsub: (() => void) | null = null;
  let hydration: Promise<void> | null = null;
  let persistenceStarted = false;
  let persistenceGeneration = 0;
  let persistenceDisposers: Array<() => void> = [];
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let sharedSyncInterval: ReturnType<typeof setInterval> | null = null;
  let browserReadingSnapshot: ReadingHistorySnapshot | null = null;
  let restoringBrowserReading = false;
  let graphWrite: Promise<unknown> = Promise.resolve();

  const projectionAuthority = createProjectionRefreshAuthority();
  let coordinator!: WorkspaceBindingCoordinator;

  function coordinateGraphWrite<T>(operation: () => Promise<T>): Promise<T> {
    const result = graphWrite.then(operation);
    graphWrite = result.catch(() => {});
    return result;
  }

  function rememberCardSize(data: WorkbenchNodeData, size: CardSize): void {
    if (size.width > 0 && size.height > 0) cardSizes.set(data, size);
  }

  function placeNodes(nodes: WorkbenchNode[], edges: WorkbenchEdge[], newIds: string[]): WorkbenchNode[] {
    return placeNewNodes(nodes, edges, newIds, cardSizes);
  }

  const store = create<WorkbenchState>()((set, get) => {
    const applyWorkspaceScopeTransition = (workspaceId: string | null | undefined): void => {
      const normalizedWorkspaceId = normalizeOptionalId(workspaceId);
      const normalizedFilter = normalizedWorkspaceId ?? '';
      workspaceScopeExplicitlySet = true;
      persistSessionModeWorkspace(normalizedWorkspaceId);
      set((state) => (
        state.sessionModeWorkspaceId === normalizedWorkspaceId
        && state.sidebarWorkspaceFilter === normalizedFilter
          ? state
          : {
              sessionModeWorkspaceId: normalizedWorkspaceId,
              sidebarWorkspaceFilter: normalizedFilter,
            }
      ));
      defaultPresentationModeStore.reconcileContext({
        route: get().route,
        workspaceId: normalizedWorkspaceId,
      });
    };

    return {
  ready: false,
  error: null,
  projectRecovery: null,
  saveError: null,
  syncError: null,
  source: null,
  readOnly: false,
  projectId: null,
  projectName: null,
  projectTitleSource: null,
  projectTitleLocked: false,
  corpusId: null,
  projects: [],
  switchingProject: false,
  ...(() => {
    const settings = loadSettings();
    return {
      agentModel: settings.agentModel,
      agentPreset: settings.agentPreset,
      agentReasoningEffort: settings.agentReasoningEffort,
      executionBudget: settings.executionBudget,
      agentRole: settings.agentRole,
      recordPresentation: settings.recordPresentation,
      presentationRecordId: null,
      tutorialDone: settings.tutorialDone,
      tutorialActive: false,
      tutorialStep: 0,
      tutorialReturnSnapshot: null,
      paper: settings.paper,
      theme: settings.theme,
      sidebarCollapsed: false,
      locale: settings.locale,
      autoTitleEnabled: settings.autoTitleEnabled,
      autoTitleModel: settings.autoTitleModel,
      cardInteractiveViewEnabled: settings.cardInteractiveViewEnabled,
      cardViewDecisionStrategy: settings.cardViewDecisionStrategy,
      cardViewDecisionModel: settings.cardViewDecisionModel,
      cardViewFallbackModel: settings.cardViewFallbackModel,
      cardViewCustomEndpoint: settings.cardViewCustomEndpoint,
      chatPrompts: {},
      chatDrafts: {},
      toasts: [],
      confirmRequest: null,
      deleteBoundaryConfirm: null,
    };
  })(),
  route: 'canvas',
  settingsCategory: 'all',
  settingsActiveSection: null,
  settingsFocusSection: null,
  reading: {},
  readingRestore: 0,
  rememberReading: (reading) => set((state) => {
    const next = parseReading({ ...state.reading, ...parseReading(reading) });
    return JSON.stringify(next) === JSON.stringify(state.reading) ? state : { reading: next };
  }),
  sessionModeWorkspaceId: null,
  sessionModeSessionId: null,
  sidebarWorkspaceFilter: '',
  nodes: [],
  edges: [],
  selectedIds: [],
  selectedId: null,
  selectedEdgeId: null,
  viewport: { ...DEFAULT_VIEWPORT },
  zoomTier: 'work',
  restoredViewport: false,
  history: emptyHistory(),
  dirty: false,
  revision: 0,
  fitRequest: 0,
  fitHandledNonce: 0,
  focusRequest: null,
  focusHandledNonce: 0,
  sourceReader: null,
  sourceReaderMemory: {},
  relocateSourceNodeId: null,
  sessionProbe: {},
  menu: null,
  canvasLens: 'frontier',
  phytoryWorkspaceId: null,
  bindingEpoch: 0,
  phytorySnapshot: null,
  hiddenWorkItemIds: [],
  workItemDeleteConfirm: null,
  workItemConflicts: {},
  promotionPrompt: null,
  triageCreatePromptOpen: false,
  workspaceInitPrompt: null,

  transactGraph: <TResult = void>(
    intent: Exclude<GraphWriteIntent, 'persist'>,
    expect: GraphWriteExpectation | undefined,
    recipe: GraphTransactionRecipe<WorkbenchState, TResult>,
  ): GraphWriteResult<TResult> => executeGraphTransaction({
    intent,
    expect,
    recipe,
    getState: get,
    applyPatch: (patch) => set(patch),
    projectionAuthority,
    computeLineageEdges: lineageEdgesFor,
  }),

  setCanvasLens: (canvasLens) => set({ canvasLens }),
  toggleCanvasLens: () => set((state) => ({
    canvasLens: state.canvasLens === 'frontier' ? 'all' : 'frontier',
  })),
  setPhytoryWorkspaceId: (phytoryWorkspaceId) => set((state) => (
    state.phytoryWorkspaceId === phytoryWorkspaceId
      ? state
      : { phytoryWorkspaceId, bindingEpoch: state.bindingEpoch + 1 }
  )),
  hideWorkItemsInView: (workItemIds) => {
    const state = get();
    if (!canWriteGraph(state, 'graph-edit').ok) return;
    const nextHidden = [...new Set([...state.hiddenWorkItemIds, ...workItemIds])];
    writeHiddenWorkItemIds(state.projectId, nextHidden);
    get().transactGraph('graph-edit', { allowArchivedMutation: true }, (current) => {
      const merged = mergeWorkItemProjection(current.nodes, current.edges, current.phytorySnapshot, {
        hiddenWorkItemIds: new Set(nextHidden),
      });
      const validIds = new Set(merged.nodes.map((node) => node.id));
      const nextSelectedIds = current.selectedIds.filter((id) => validIds.has(id));
      return {
        hiddenWorkItemIds: nextHidden,
        nodes: merged.nodes,
        edges: merged.edges,
        selectedIds: nextSelectedIds,
        selectedId: current.selectedId && validIds.has(current.selectedId) ? current.selectedId : (nextSelectedIds[0] ?? null),
        markDirty: false,
        bumpRevision: false,
      };
    });
  },
  restoreHiddenWorkItems: () => {
    const state = get();
    if (!canWriteGraph(state, 'graph-edit').ok) return;
    if (state.hiddenWorkItemIds.length === 0) return;
    writeHiddenWorkItemIds(state.projectId, []);
    get().transactGraph('graph-edit', { allowArchivedMutation: true }, (current) => {
      const merged = mergeWorkItemProjection(current.nodes, current.edges, current.phytorySnapshot, {
        hiddenWorkItemIds: new Set(),
      });
      return {
        hiddenWorkItemIds: [],
        nodes: merged.nodes,
        edges: merged.edges,
        markDirty: false,
        bumpRevision: false,
      };
    });
    get().notify('info', '已恢复当前画布隐藏的工作项视图');
  },
  updateWorkItemTruth: async (workItemId, patch, options) => {
    const state = get();
    const targetNode = state.nodes.find((node) => node.data.workItemProjection?.item.id === workItemId);
    const guard = canWriteGraph(state, 'graph-edit', {
      targetNodeIds: targetNode ? [targetNode.id] : undefined,
    });
    if (!guard.ok) {
      return { ok: false, error: guard.reason === 'archived-node' ? '已归档工作项只读' : '当前画布只读' };
    }
    const wsId = state.phytoryWorkspaceId;
    if (!wsId) {
      state.notify('error', '当前画布尚未绑定本地工作区，无法回写磁盘真源');
      return { ok: false, error: '未绑定本地工作区' };
    }
    const outcome = await coordinator.runWorkItemWrite({
      workspaceId: wsId,
      workItemId,
      conflictClass: 'content',
      execute: () => updatePhytoryWorkItem(wsId, workItemId, patch),
      describeContentConflict: (_error, existingItem) => ({
        conflictKey: workItemId,
        workItemId,
        origin: 'work-item-truth',
        localTitle: options?.localDraft?.title ?? patch.title ?? existingItem?.title ?? '',
        localBody: options?.localDraft?.body ?? patch.body ?? existingItem?.body ?? '',
        ...(options?.localDraft?.state !== undefined
          ? { localState: options.localDraft.state }
          : patch.state !== undefined ? { localState: patch.state } : {}),
        ...(options?.localDraft?.claimedBy !== undefined
          ? { localClaimedBy: options.localDraft.claimedBy }
          : patch.claimedBy !== undefined ? { localClaimedBy: patch.claimedBy } : {}),
      }),
    });
    if (outcome.ok) return { ok: true };
    return {
      ok: false,
      ...(outcome.conflict ? { conflict: true } : {}),
      error: outcome.error,
    };
  },
  resolveWorkItemConflict: async (workItemId, resolution) => {
    const state = get();
    const targetNode = state.nodes.find((node) => node.data.workItemProjection?.item.id === workItemId);
    if (!canWriteGraph(state, 'graph-edit', { targetNodeIds: targetNode ? [targetNode.id] : undefined }).ok) {
      return false;
    }
    const wsId = state.phytoryWorkspaceId;
    const conflict = state.workItemConflicts[workItemId];
    if (!wsId || !conflict) return false;
    const capturedProjectId = state.projectId;
    const capturedEpoch = state.bindingEpoch;

    if (resolution === 'adopt-disk') {
      try {
        const snapshot = await fetchPhytorySnapshot(wsId);
        coordinator.clearContentConflict(workItemId);
        coordinator.adoptWorkItemSnapshot(wsId, snapshot, {
          projectId: capturedProjectId,
          bindingEpoch: capturedEpoch,
        });
        get().notify('info', '已采用磁盘最新版本并清除冲突态');
        return true;
      } catch (error) {
        get().notify('error', error instanceof Error ? error.message : String(error));
        return false;
      }
    }

    const customRetry = coordinator.getContentConflictRetryHandler(workItemId);
    if (customRetry) {
      try {
        const retryRes = await customRetry(conflict.diskEtag || '');
        if (retryRes.ok) {
          coordinator.clearContentConflict(workItemId);
          if (retryRes.snapshot !== undefined) {
            coordinator.adoptWorkItemSnapshot(wsId, retryRes.snapshot, {
              projectId: capturedProjectId,
              bindingEpoch: capturedEpoch,
            });
          }
          get().notify('success', '已用当前画布编辑覆盖磁盘文件');
          return true;
        }
        if (retryRes.error) get().notify('error', retryRes.error);
        return false;
      } catch (error) {
        get().notify('error', error instanceof Error ? error.message : String(error));
        return false;
      }
    }

    const res = await get().updateWorkItemTruth(
      workItemId,
      {
        expectedEtag: conflict.diskEtag || undefined,
        title: conflict.localTitle,
        body: conflict.localBody,
        ...(conflict.localState !== undefined ? { state: conflict.localState } : {}),
        ...(conflict.localClaimedBy !== undefined ? { claimedBy: conflict.localClaimedBy } : {}),
      },
      {
        localDraft: {
          title: conflict.localTitle,
          body: conflict.localBody,
          ...(conflict.localState !== undefined ? { state: conflict.localState } : {}),
          ...(conflict.localClaimedBy !== undefined ? { claimedBy: conflict.localClaimedBy } : {}),
        },
      },
    );
    if (res.ok) {
      get().notify('success', '已用当前画布编辑覆盖磁盘文件');
    }
    return res.ok;
  },
  handleNodeDragDrop: async (nodeId, preDragPosition) => {
    const state = get();
    if (!canWriteGraph(state, 'graph-edit', { targetNodeIds: [nodeId] }).ok) return;
    const node = state.nodes.find((candidate) => candidate.id === nodeId);
    if (!node || node.data.archived) return;
    const initialDrop = evaluateWorkItemFrameDrop(node, state.nodes);
    if (initialDrop.action === 'noop') return;
    const capturedProjectId = state.projectId;
    const capturedEpoch = state.bindingEpoch;

    const revertNodePosition = () => {
      get().transactGraph(
        'graph-edit',
        { projectId: capturedProjectId, bindingEpoch: capturedEpoch, targetNodeIds: [nodeId] },
        (prev) => ({
          nodes: prev.nodes.map((candidate) => (
            candidate.id === nodeId ? { ...candidate, position: { ...preDragPosition } } : candidate
          )),
          markDirty: false,
          bumpRevision: false,
        }),
      );
    };

    if (initialDrop.action === 'reject') {
      revertNodePosition();
      get().notify('error', initialDrop.reason);
      return;
    }

    const wsId = state.phytoryWorkspaceId;
    if (!wsId) {
      revertNodePosition();
      get().notify('error', '当前画布尚未绑定本地工作区，无法回写磁盘真源');
      return;
    }

    let activeDrop: Extract<typeof initialDrop, { action: 'reparent' | 'detach' }> = initialDrop;
    const outcome = await coordinator.runWorkItemWrite({
      workspaceId: wsId,
      workItemId: activeDrop.workItemId,
      conflictClass: 'intent',
      execute: () => updatePhytoryWorkItem(wsId, activeDrop.workItemId, {
        expectedEtag: activeDrop.expectedEtag,
        parentSlug: activeDrop.parentSlug,
        parentId: activeDrop.parentId,
      }),
      reverifyOnConflict: () => {
        const freshState = get();
        const freshNode = freshState.nodes.find((candidate) => candidate.id === nodeId);
        if (!freshNode || freshNode.data.archived) {
          return { retry: false, notice: '目标工作项在冲突后已不可移动，已恢复原位置' };
        }
        const replanned = evaluateWorkItemFrameDrop(
          { ...freshNode, position: node.position },
          freshState.nodes,
        );
        if (replanned.action === 'reparent' || replanned.action === 'detach') {
          activeDrop = replanned;
          return { retry: true };
        }
        return {
          retry: false,
          notice: replanned.action === 'reject'
            ? replanned.reason
            : '工作项在磁盘侧已处于最新归属，无需重复移动',
        };
      },
    });
    if (!outcome.ok) {
      revertNodePosition();
      return;
    }
    if (activeDrop.action === 'reparent') {
      get().notify('success', `已将工作项移入「${activeDrop.targetRegionTitle}」并同步磁盘真源`);
    } else {
      get().notify('info', '已将工作项移出父区域框并同步磁盘真源');
    }
  },
  cancelWorkItemDeleteBoundary: () => {
    const pending = get().workItemDeleteConfirm;
    if (pending === null || pending.busy) return;
    set({ workItemDeleteConfirm: null });
  },
  confirmWorkItemDeleteBoundary: async (tier, physicalConfirmed) => {
    const state = get();
    if (!canWriteGraph(state, 'graph-edit').ok) return;
    const pending = state.workItemDeleteConfirm;
    if (pending === null || pending.busy) return;
    if (tier === 'physical' && !physicalConfirmed) {
      get().notify('error', '请先勾选危险确认项并核对受影响的依赖边清单，再执行物理删除');
      return;
    }
    const wsId = state.phytoryWorkspaceId;
    if ((tier === 'close' || tier === 'physical') && !wsId) {
      get().notify('error', '当前画布尚未绑定本地工作区');
      set({ workItemDeleteConfirm: null });
      return;
    }
    const capturedProjectId = state.projectId;
    const capturedEpoch = state.bindingEpoch;
    const originalTargetIds = [
      ...pending.items.map((item) => item.nodeId),
      ...pending.otherNodeIds,
    ];

    set({ workItemDeleteConfirm: { ...pending, busy: true } });
    if (tier === 'hide') {
      const hideIds = pending.items.map((item) => item.workItemId);
      set({ workItemDeleteConfirm: null });
      if (pending.otherNodeIds.length > 0) {
        get().transactGraph(
          'graph-edit',
          { projectId: capturedProjectId, bindingEpoch: capturedEpoch, allowArchivedMutation: true },
          (prev) => removeNodes(prev, new Set(pending.otherNodeIds)),
        );
      }
      get().hideWorkItemsInView(hideIds);
      get().notify('info', '已仅从当前画布隐藏该视图，磁盘真源未作任何改动');
      return;
    }

    const outcome = await coordinator.runWorkItemWrite({
      workspaceId: wsId!,
      conflictClass: 'destructive',
      execute: async () => {
        let latestSnapshot: PhytoryWorkspaceSnapshot | null = null;
        if (tier === 'close') {
          for (const item of pending.items) {
            const res = await updatePhytoryWorkItem(wsId!, item.workItemId, {
              expectedEtag: item.etag,
              state: item.closeState,
            });
            latestSnapshot = res.snapshot;
          }
        } else {
          for (const item of pending.items) {
            const res = await deletePhytoryWorkItem(wsId!, item.workItemId, item.etag);
            latestSnapshot = res.snapshot;
          }
        }
        return { snapshot: latestSnapshot };
      },
      onDestructiveConflict: (freshSnapshot) => {
        const latestState = get();
        const refreshedPlan = planWorkItemDeleteBoundary({
          nodes: latestState.nodes,
          targetIds: originalTargetIds,
          snapshot: freshSnapshot,
        });
        set({ workItemDeleteConfirm: refreshedPlan });
      },
    });

    if (!outcome.ok) {
      if (!outcome.conflict) {
        set({ workItemDeleteConfirm: { ...pending, busy: false } });
      }
      return;
    }

    // Commit post-await canvas cleanup ONLY via guarded transactGraph with captured expectations!
    if (tier === 'close') {
      const hideIds = pending.items.map((item) => item.workItemId);
      const latest = get();
      if (coordinator.isBindingCurrent(capturedProjectId, wsId!, capturedEpoch)) {
        const nextHidden = [...new Set([...latest.hiddenWorkItemIds, ...hideIds])];
        writeHiddenWorkItemIds(latest.projectId, nextHidden);
        set({ hiddenWorkItemIds: nextHidden, workItemDeleteConfirm: null });
        if (pending.otherNodeIds.length > 0) {
          get().transactGraph(
            'graph-edit',
            { projectId: capturedProjectId, workspaceId: wsId, bindingEpoch: capturedEpoch, allowArchivedMutation: true },
            (prev) => removeNodes(prev, new Set(pending.otherNodeIds)),
          );
        }
        if (outcome.value.snapshot) {
          coordinator.adoptWorkItemSnapshot(wsId!, outcome.value.snapshot, {
            projectId: capturedProjectId,
            bindingEpoch: capturedEpoch,
          });
        }
      } else {
        set({ workItemDeleteConfirm: null });
      }
      get().notify('info', '已关闭工作项并移出活跃画布，磁盘 .md 历史文件已保留');
      return;
    }

    set({ workItemDeleteConfirm: null });
    if (pending.otherNodeIds.length > 0) {
      get().transactGraph(
        'graph-edit',
        { projectId: capturedProjectId, workspaceId: wsId, bindingEpoch: capturedEpoch, allowArchivedMutation: true },
        (prev) => removeNodes(prev, new Set(pending.otherNodeIds)),
      );
    }
    get().notify('info', '已永久删除所选工作项的磁盘 .md 真源文件');
  },
  openPromotionPrompt: (sourceNodeId) => {
    const state = get();
    if (!canWriteGraph(state, 'graph-edit', { targetNodeIds: [sourceNodeId] }).ok) return;
    const sourceNode = state.nodes.find((node) => node.id === sourceNodeId);
    if (!sourceNode || sourceNode.data.archived || isWorkItemProjectionNode(sourceNode)) return;
    if (!state.phytoryWorkspaceId || state.phytorySnapshot?.initialized !== true) {
      state.openWorkspaceInitPrompt({
        command: 'init-workspace',
        reason: '转为工作项需要把新工作项写入本地 .phytory/ 真源。请先绑定本地工作区目录并完成初始化。',
        sourceNodeId,
      });
      return;
    }
    set({ promotionPrompt: { sourceNodeId } });
  },
  closePromotionPrompt: () => set({ promotionPrompt: null }),
  openTriageCreatePrompt: () => {
    const state = get();
    if (!canWriteGraph(state, 'graph-edit').ok) return;
    if (!state.phytoryWorkspaceId || state.phytorySnapshot?.initialized !== true) {
      state.openWorkspaceInitPrompt({
        command: 'triage',
        reason: '新建接诊单需要写入本地 .phytory/work/triage/ 真源。请先绑定本地工作区目录并完成初始化。',
      });
      return;
    }
    set({ triageCreatePromptOpen: true });
  },
  closeTriageCreatePrompt: () => set({ triageCreatePromptOpen: false }),
  addProvenanceEdge: (sourceNodeId, targetNodeId) => {
    get().transactGraph('graph-edit', { targetNodeIds: [sourceNodeId] }, (state) => {
      const exists = state.edges.some(
        (edge) => edge.source === sourceNodeId && edge.target === targetNodeId && edge.data.edgeRole === 'provenance',
      );
      if (exists) return null;
      return {
        edges: [...state.edges, createProvenanceEdge(sourceNodeId, targetNodeId)],
      };
    });
  },
  promoteThoughtNode: async (input) => {
    const state = get();
    const guard = canWriteGraph(state, 'graph-edit', { targetNodeIds: [input.sourceNodeId] });
    if (!guard.ok) {
      return { ok: false, error: guard.reason === 'archived-node' ? '已归档节点只读' : '当前画布只读' };
    }
    const wsId = state.phytoryWorkspaceId;
    const sourceNode = state.nodes.find((node) => node.id === input.sourceNodeId);
    if (!wsId || !sourceNode) {
      return { ok: false, error: '未绑定工作区或原思维节点不存在' };
    }
    if (sourceNode.data.archived) {
      return { ok: false, error: '已归档节点只读' };
    }
    const cleanTitle = input.title.trim();
    if (!cleanTitle) {
      return { ok: false, error: '标题不能为空' };
    }
    const capturedProjectId = state.projectId;
    const capturedEpoch = state.bindingEpoch;
    const postWriteExpect: GraphWriteExpectation = {
      projectId: capturedProjectId,
      workspaceId: wsId,
      bindingEpoch: capturedEpoch,
      targetNodeIds: [input.sourceNodeId],
    };

    try {
      if (input.targetKind === 'triage') {
        const res = await createPhytoryWorkItem(wsId, {
          kind: 'triage',
          title: cleanTitle,
          body: input.body,
        });
        const targetId = workItemNodeId(res.item.id);
        const provEdge = createProvenanceEdge(input.sourceNodeId, targetId);
        const tx = get().transactGraph('graph-edit', postWriteExpect, (prev) => ({
          edges: [...prev.edges, provEdge],
          promotionPrompt: null,
        }));
        if (tx.ok) {
          coordinator.adoptWorkItemSnapshot(wsId, res.snapshot, {
            projectId: capturedProjectId,
            bindingEpoch: capturedEpoch,
          });
        }
        get().notify('success', `已转为接诊单 ${res.item.id}，原思维节点完整保留`);
        return { ok: true, targetNodeId: targetId };
      }

      if (input.targetKind === 'decision') {
        const targetSlug = input.targetEffortSlug?.trim();
        if (!targetSlug) {
          return { ok: false, error: '请先选择目标探索地图' };
        }
        const res = await createPhytoryWorkItem(wsId, {
          kind: 'decision',
          title: cleanTitle,
          body: input.body,
          parentSlug: targetSlug,
          parentId: input.targetEffortId ?? null,
        });
        const targetId = workItemNodeId(res.item.id);
        const provEdge = createProvenanceEdge(input.sourceNodeId, targetId);
        const tx = get().transactGraph('graph-edit', postWriteExpect, (prev) => ({
          edges: [...prev.edges, provEdge],
          promotionPrompt: null,
        }));
        if (tx.ok) {
          coordinator.adoptWorkItemSnapshot(wsId, res.snapshot, {
            projectId: capturedProjectId,
            bindingEpoch: capturedEpoch,
          });
        }
        get().notify('success', `已转为决策票 ${res.item.id}，原思维节点完整保留`);
        return { ok: true, targetNodeId: targetId };
      }

      if (input.targetKind === 'fog') {
        const findEffort = (snap: PhytoryWorkspaceSnapshot | null) => snap?.workItems.find(
          (item) => item.kind === 'effort' && (item.id === input.targetEffortId || item.slug === input.targetEffortSlug),
        );
        let activeEffort = findEffort(state.phytorySnapshot);
        if (!activeEffort) {
          return { ok: false, error: '请先选择目标探索地图以追加迷雾条目' };
        }
        const fogEntryId = `fog-${Date.now().toString(36)}`;
        const outcome = await coordinator.runWorkItemWrite({
          workspaceId: wsId,
          workItemId: activeEffort.id,
          conflictClass: 'intent',
          execute: async ({ freshSnapshot }) => {
            const targetEffort = freshSnapshot ? findEffort(freshSnapshot) ?? activeEffort! : activeEffort!;
            const nextFogItems = [
              ...(targetEffort.fogItems ?? []),
              { id: fogEntryId, text: cleanTitle },
            ];
            return updatePhytoryWorkItem(wsId, targetEffort.id, {
              expectedEtag: targetEffort.etag,
              fogItems: nextFogItems,
            });
          },
          reverifyOnConflict: (freshSnap) => {
            const latestEffort = findEffort(freshSnap);
            if (!latestEffort) {
              return { retry: false, notice: '目标探索地图已不存在，无法追加迷雾条目' };
            }
            if ((latestEffort.fogItems ?? []).some((f) => f.text.trim() === cleanTitle)) {
              return { retry: false, notice: '该迷雾条目已存在于最新探索地图中' };
            }
            activeEffort = latestEffort;
            return { retry: true };
          },
        });
        if (!outcome.ok) {
          return { ok: false, error: outcome.error };
        }
        const targetFrameId = phytoryRegionFrameId('effort', activeEffort.slug);
        const provEdge = createProvenanceEdge(input.sourceNodeId, targetFrameId);
        get().transactGraph('graph-edit', postWriteExpect, (prev) => ({
          edges: [...prev.edges, provEdge],
          promotionPrompt: null,
        }));
        get().notify('success', `已转为「${activeEffort.title}」的迷雾条目，原思维节点完整保留`);
        return { ok: true, targetNodeId: targetFrameId };
      }

      // targetKind === 'context-pointer'
      const res = await createPhytoryContextPointer(wsId, {
        title: cleanTitle,
        sourceNodeId: input.sourceNodeId,
        summary: sourceNode.data.summary || undefined,
        body: input.body,
      });
      if (coordinator.isBindingCurrent(capturedProjectId, wsId, capturedEpoch)) {
        set({ promotionPrompt: null });
        coordinator.adoptWorkItemSnapshot(wsId, res.snapshot, {
          projectId: capturedProjectId,
          bindingEpoch: capturedEpoch,
        });
        get().pinArtifactToCanvas(res.artifact, input.sourceNodeId);
      }
      get().notify('success', `已转为上下文指针「${res.artifact.title}」，原思维节点完整保留`);
      return { ok: true, targetNodeId: pinnedArtifactNodeId(res.artifact.relativePath) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      get().notify('error', message);
      return { ok: false, error: message };
    }
  },
  pinArtifactToCanvas: (artifact, ownerNodeId) => {
    const nodeId = pinnedArtifactNodeId(artifact.relativePath);
    const current = get();
    const existing = current.nodes.find((node) => node.id === nodeId);
    const owner = ownerNodeId ? current.nodes.find((node) => node.id === ownerNodeId) : undefined;
    const targetIds = [
      ...(existing ? [existing.id] : []),
      ...(owner ? [owner.id] : []),
    ];
    get().transactGraph('graph-edit', { targetNodeIds: targetIds }, (state) => {
      const liveExisting = state.nodes.find((node) => node.id === nodeId);
      const liveOwner = ownerNodeId ? state.nodes.find((node) => node.id === ownerNodeId) : undefined;
      if (liveExisting?.data.archived || liveOwner?.data.archived) return null;
      if (liveExisting) {
        return {
          selectedIds: [nodeId],
          selectedId: nodeId,
          focusRequest: { id: nodeId, nonce: nextFocusNonce(state) },
          markDirty: false,
          bumpRevision: false,
        };
      }
      const position = liveOwner
        ? { x: liveOwner.position.x + 460, y: liveOwner.position.y }
        : { x: 120, y: 120 };
      const pinnedNode: WorkbenchNode = {
        id: nodeId,
        position,
        data: {
          kind: 'file',
          question: artifact.title,
          response: '',
          summary: artifact.relativePath,
          topic: artifact.category,
          isCollapsed: false,
          archived: false,
          tokenCount: 0,
          branchContext: '',
          evidence: null,
          evidenceSummary: '',
          instruction: '',
          linkUrl: '',
          linkTitle: '',
          attachmentNames: [artifact.relativePath],
          frameColor: 'gray',
          frameCarry: true,
          highlights: [],
          highlightCount: 0,
          isRoot: false,
          isBranch: false,
          isEvaluator: false,
          importSource: false,
          workspacePath: artifact.relativePath,
          phytoryPinnedArtifactPath: artifact.relativePath,
          phytoryPinnedArtifact: artifact,
        },
      };
      const nextEdges = liveOwner
        ? [
            ...state.edges,
            {
              id: `prov-art:${liveOwner.id}->${nodeId}`,
              source: liveOwner.id,
              target: nodeId,
              data: { isCrossLink: true, edgeRole: 'provenance' as const },
            },
          ]
        : state.edges;
      return {
        nodes: [...state.nodes, pinnedNode],
        edges: nextEdges,
        selectedIds: [nodeId],
        selectedId: nodeId,
      };
    });
  },
  openWorkspaceInitPrompt: (workspaceInitPrompt) => set((state) => {
    if (!canWriteGraph(state, 'graph-edit', {
      targetNodeIds: workspaceInitPrompt.sourceNodeId ? [workspaceInitPrompt.sourceNodeId] : undefined,
    }).ok) {
      return {};
    }
    return { workspaceInitPrompt };
  }),
  closeWorkspaceInitPrompt: () => set({ workspaceInitPrompt: null }),

  setRoute: (route) => {
    const normalized = (route as string) === 'sessions' ? 'session' : route;
    if (normalized === 'session') {
      get().enterSessionMode();
      return;
    }
    set((state) => (state.route === normalized ? state : { route: normalized }));
    defaultPresentationModeStore.reconcileContext({
      route: normalized,
      workspaceId: get().sessionModeWorkspaceId,
    });
  },
  setSettingsCategory: (settingsCategory) => set({
    settingsCategory,
    settingsActiveSection: null,
    settingsFocusSection: null,
  }),
  openSettingsSection: (section, category) => {
    const trimmed = section.trim();
    const targetCategory = category ?? resolveSettingsSectionCategory(trimmed);
    set({
      route: 'aux',
      settingsCategory: targetCategory,
      settingsActiveSection: trimmed || null,
      settingsFocusSection: trimmed || null,
    });
    defaultPresentationModeStore.reconcileContext({
      route: 'aux',
      workspaceId: get().sessionModeWorkspaceId,
    });
  },
  clearSettingsFocusSection: () => set((state) => (
    state.settingsFocusSection === null ? state : { settingsFocusSection: null }
  )),
  enterSessionMode: (options) => {
    const state = get();
    const hasExplicitWorkspace = options !== undefined && Object.prototype.hasOwnProperty.call(options, 'workspaceId');
    const hasExplicitSession = options !== undefined && Object.prototype.hasOwnProperty.call(options, 'sessionId');
    const explicitSessionId = hasExplicitSession ? normalizeOptionalId(options?.sessionId) : null;

    let nextWorkspaceId: string | null;
    if (options?.explicitUnbound === true) {
      workspaceScopeExplicitlySet = true;
      nextWorkspaceId = null;
    } else if (hasExplicitWorkspace) {
      workspaceScopeExplicitlySet = true;
      nextWorkspaceId = normalizeOptionalId(options?.workspaceId);
    } else if (explicitSessionId !== null) {
      nextWorkspaceId = resolveWorkspaceIdForSession(explicitSessionId)
        ?? normalizeOptionalId(state.sidebarWorkspaceFilter);
    } else {
      nextWorkspaceId = normalizeOptionalId(state.sidebarWorkspaceFilter);
    }
    const nextSidebarFilter = nextWorkspaceId ?? '';

    let nextSessionId: string | null;
    if (hasExplicitSession) {
      nextSessionId = explicitSessionId;
    } else if (state.route === 'canvas') {
      nextSessionId = latestAssociatedSessionIdForProject(state.projectId)
        ?? state.reading.session?.id
        ?? state.sessionModeSessionId
        ?? null;
    } else {
      nextSessionId = state.sessionModeSessionId
        ?? state.reading.session?.id
        ?? latestAssociatedSessionIdForProject(state.projectId)
        ?? null;
    }

    persistSessionModeWorkspace(nextWorkspaceId);
    const nextReading = nextSessionId !== null || hasExplicitSession
      ? parseReading({ ...state.reading, session: { id: nextSessionId } })
      : state.reading;
    set({
      route: 'session',
      sessionModeWorkspaceId: nextWorkspaceId,
      sidebarWorkspaceFilter: nextSidebarFilter,
      sessionModeSessionId: nextSessionId,
      ...(JSON.stringify(nextReading) === JSON.stringify(state.reading) ? {} : { reading: nextReading }),
    });
    defaultPresentationModeStore.reconcileContext({
      route: 'session',
      workspaceId: nextWorkspaceId,
    });
  },
  enterCanvasMode: () => {
    set((state) => (state.route === 'canvas' ? state : { route: 'canvas' }));
    defaultPresentationModeStore.reconcileContext({
      route: 'canvas',
      workspaceId: get().sessionModeWorkspaceId,
    });
  },
  setSessionModeWorkspace: (workspaceId) => {
    applyWorkspaceScopeTransition(workspaceId);
  },
  setSessionModeSession: (sessionId) => {
    const normalized = normalizeOptionalId(sessionId);
    const ownedWorkspaceId = resolveWorkspaceIdForSession(normalized);
    const prevWorkspaceId = get().sessionModeWorkspaceId;
    if (ownedWorkspaceId !== null) {
      workspaceScopeExplicitlySet = true;
      persistSessionModeWorkspace(ownedWorkspaceId);
    }
    set((state) => {
      const nextReading = parseReading({ ...state.reading, session: { id: normalized } });
      const readingSame = JSON.stringify(nextReading) === JSON.stringify(state.reading);
      const workspacePatch = ownedWorkspaceId !== null
        && (state.sessionModeWorkspaceId !== ownedWorkspaceId || state.sidebarWorkspaceFilter !== ownedWorkspaceId)
        ? {
            sessionModeWorkspaceId: ownedWorkspaceId,
            sidebarWorkspaceFilter: ownedWorkspaceId,
          }
        : null;
      if (state.sessionModeSessionId === normalized && readingSame && workspacePatch === null) return state;
      return {
        sessionModeSessionId: normalized,
        ...(readingSame ? {} : { reading: nextReading }),
        ...(workspacePatch ?? {}),
      };
    });
    if (ownedWorkspaceId !== null && ownedWorkspaceId !== prevWorkspaceId) {
      defaultPresentationModeStore.reconcileContext({
        route: get().route,
        workspaceId: ownedWorkspaceId,
      });
    }
  },
  setSidebarWorkspaceFilter: (workspaceId) => {
    applyWorkspaceScopeTransition(workspaceId);
  },
  select: (id, additive = false) => {
    const state = get();
    const current = state.focusRequest;
    const clearFocus = current?.researchLocator || current?.verificationVisit ? current.id !== id || additive : current?.savedEvidence;
    const focus = clearFocus ? { focusRequest: null } : {};
    if (id === null) {
      set({ ...focus, selectedIds: [], selectedId: null, selectedEdgeId: null });
      return;
    }
    if (!state.nodes.some((node) => node.id === id)) return;
    if (additive) {
      const exists = state.selectedIds.includes(id);
      const ids = exists ? state.selectedIds.filter((item) => item !== id) : [...state.selectedIds, id];
      set({
        ...focus,
        selectedIds: ids,
        selectedId: exists ? primaryOf(ids, null) : id,
        selectedEdgeId: null,
      });
      return;
    }
    set({ ...focus, selectedIds: [id], selectedId: id, selectedEdgeId: null });
  },
  setSelection: (ids, primary = null) => {
    const state = get();
    const unique = uniqueIds(state.nodes, ids);
    const selectedId = primaryOf(unique, primary);
    const current = state.focusRequest;
    const focus = (current?.savedEvidence || current?.researchLocator || current?.verificationVisit)
      && (current.id !== selectedId || (current.verificationVisit && unique.length !== 1)) ? { focusRequest: null } : {};
    set({ ...focus, selectedIds: unique, selectedId, selectedEdgeId: null });
  },
  selectEdge: (selectedEdgeId) => set((state) => ({
    ...(selectedEdgeId !== null && (state.focusRequest?.savedEvidence || state.focusRequest?.researchLocator || state.focusRequest?.verificationVisit) ? { focusRequest: null } : {}),
    selectedEdgeId,
    selectedIds: selectedEdgeId === null ? state.selectedIds : [],
    selectedId: selectedEdgeId === null ? state.selectedId : null,
  })),
  clearSelection: () => get().select(null),
  setViewport: (viewport) => {
    const clamped: WorkbenchViewport = {
      x: viewport.x,
      y: viewport.y,
      zoom: clampZoom(viewport.zoom),
    };
    const current = get().viewport;
    const nextTier = computeNextZoomTier(get().zoomTier, clamped.zoom);
    if (
      Math.abs(current.x - clamped.x) < 0.01 &&
      Math.abs(current.y - clamped.y) < 0.01 &&
      Math.abs(current.zoom - clamped.zoom) < 0.001 &&
      get().zoomTier === nextTier
    ) return;
    set({ viewport: clamped, zoomTier: nextTier, restoredViewport: true });
  },
  requestFit: () => set((state) => ({ fitRequest: nextFitNonce(state) })),
  markFitHandled: (nonce) => set((state) => (
    nonce > state.fitHandledNonce ? { fitHandledNonce: nonce } : {}
  )),
  focusNode: (id, options) => set((state) => {
    const targetNode = state.nodes.find((node) => node.id === id);
    if (!targetNode) return {};
    const derivedHighlight: SourceHighlightTarget | null = options?.sourceHighlight
      ? options.sourceHighlight
      : options?.pdfHighlight
        ? {
            ...(options.pdfHighlight.entryId ? { entryId: options.pdfHighlight.entryId } : {}),
            sourceKind: 'pdf',
            filename: options.pdfHighlight.filename,
            fileVersion: options.pdfHighlight.fileVersion,
            image: options.pdfHighlight.image,
            anchor: {
              page: options.pdfHighlight.page,
              ...(options.pdfHighlight.rects ? { rects: options.pdfHighlight.rects } : {}),
            },
          }
        : null;
    const nextReaderPatch: Partial<WorkbenchState> = derivedHighlight && targetNode.data.kind === 'file'
      ? (() => {
          const nextNonce = (state.sourceReader?.nonce ?? 0) + 1;
          const prevMem = state.sourceReaderMemory[id] ?? {};
          const entryKey = derivedHighlight.entryId ?? '__root__';
          const nextMem: SourceReaderCardMemory = {
            ...prevMem,
            ...(derivedHighlight.entryId !== undefined ? { entryId: derivedHighlight.entryId } : {}),
            ...(typeof derivedHighlight.anchor.page === 'number'
              ? {
                  page: derivedHighlight.anchor.page,
                  pages: { ...(prevMem.pages ?? {}), [entryKey]: derivedHighlight.anchor.page },
                }
              : {}),
          };
          return {
            sourceReader: {
              nodeId: id,
              mode: state.sourceReader?.mode === 'fullscreen' ? 'fullscreen' : 'drawer',
              highlight: { ...derivedHighlight, nonce: nextNonce },
              nonce: nextNonce,
            },
            sourceReaderMemory: {
              ...state.sourceReaderMemory,
              [id]: nextMem,
            },
          };
        })()
      : {};
    return {
      selectedIds: [id],
      selectedId: id,
      selectedEdgeId: null,
      focusRequest: { id, nonce: nextFocusNonce(state), ...(options?.savedEvidence ? { savedEvidence: true } : {}),
        ...(options?.draftInput ? { draftInput: true } : {}),
        ...(options?.researchLocator ? { researchLocator: options.researchLocator } : {}),
        ...(options?.verificationVisit ? { verificationVisit: options.verificationVisit } : {}),
        ...(options?.pdfHighlight ? { pdfHighlight: options.pdfHighlight } : {}),
        ...(derivedHighlight ? { sourceHighlight: derivedHighlight } : {}) },
      ...nextReaderPatch,
    };
  }),
  markFocusHandled: (nonce) => set((state) => (
    nonce > state.focusHandledNonce ? { focusHandledNonce: nonce } : {}
  )),
  openSourceReader: (nodeId, options) => set((state) => {
    const targetNode = state.nodes.find((node) => node.id === nodeId && !node.data.archived);
    if (!targetNode || targetNode.data.kind !== 'file') return {};
    const nextNonce = (state.sourceReader?.nonce ?? 0) + 1;
    const mode: SourceReaderMode = options?.mode ?? (state.sourceReader?.mode === 'fullscreen' ? 'fullscreen' : 'drawer');
    const highlight = options?.highlight
      ? { ...options.highlight, nonce: nextNonce }
      : null;
    const prevMem = state.sourceReaderMemory[nodeId] ?? {};
    const seededFromNode: SourceReaderCardMemory = {
      ...(targetNode.data.reader?.entryId !== undefined ? { entryId: targetNode.data.reader.entryId } : {}),
      ...(targetNode.data.reader?.pages ? { pages: { ...targetNode.data.reader.pages } } : {}),
      ...(targetNode.data.reader?.activeSheet !== undefined ? { activeSheet: targetNode.data.reader.activeSheet } : {}),
      ...(typeof targetNode.data.reader?.scrollTop === 'number' ? { scrollTop: targetNode.data.reader.scrollTop } : {}),
    };
    const mergedPages = {
      ...(seededFromNode.pages ?? {}),
      ...(prevMem.pages ?? {}),
    };
    const entryId = options?.entryId !== undefined
      ? options.entryId
      : (highlight?.entryId !== undefined ? highlight.entryId : (prevMem.entryId !== undefined ? prevMem.entryId : seededFromNode.entryId));
    if (highlight && typeof highlight.anchor.page === 'number') {
      mergedPages[entryId ?? '__root__'] = highlight.anchor.page;
    }
    const nextMem: SourceReaderCardMemory = {
      ...seededFromNode,
      ...prevMem,
      ...(entryId !== undefined ? { entryId } : {}),
      ...(Object.keys(mergedPages).length > 0 ? { pages: mergedPages } : {}),
      ...(highlight && typeof highlight.anchor.page === 'number' ? { page: highlight.anchor.page } : {}),
    };
    return {
      selectedIds: [nodeId],
      selectedId: nodeId,
      selectedEdgeId: null,
      sourceReader: {
        nodeId,
        mode,
        highlight,
        nonce: nextNonce,
      },
      sourceReaderMemory: {
        ...state.sourceReaderMemory,
        [nodeId]: nextMem,
      },
    };
  }),
  closeSourceReader: () => set((state) => (
    state.sourceReader === null ? {} : { sourceReader: null }
  )),
  setSourceReaderMode: (mode) => set((state) => {
    if (state.sourceReader === null || state.sourceReader.mode === mode) return {};
    return { sourceReader: { ...state.sourceReader, mode } };
  }),
  clearSourceReaderHighlight: () => set((state) => {
    if (state.sourceReader === null || state.sourceReader.highlight === null) return {};
    return { sourceReader: { ...state.sourceReader, highlight: null } };
  }),
  openSourceRelocateDialog: (nodeId) => set((state) => {
    if (!canWriteGraph(state, 'graph-edit', { targetNodeIds: [nodeId] }).ok) return {};
    const target = state.nodes.find((node) => node.id === nodeId && !node.data.archived && node.data.kind === 'file');
    if (!target) return {};
    return { relocateSourceNodeId: nodeId };
  }),
  closeSourceRelocateDialog: () => set((state) => (
    state.relocateSourceNodeId === null ? {} : { relocateSourceNodeId: null }
  )),
  rememberSourceReaderState: (nodeId, patch, persistToNode = false) => {
    const state = get();
    const prevMem = state.sourceReaderMemory[nodeId] ?? {};
    const nextPages = patch.pages
      ? { ...(prevMem.pages ?? {}), ...patch.pages }
      : prevMem.pages;
    const nextMem: SourceReaderCardMemory = {
      ...prevMem,
      ...patch,
      ...(nextPages ? { pages: nextPages } : {}),
    };
    const nextMemoryMap = {
      ...state.sourceReaderMemory,
      [nodeId]: nextMem,
    };
    if (!persistToNode || !canWriteGraph(state, 'graph-edit', { targetNodeIds: [nodeId] }).ok) {
      set({ sourceReaderMemory: nextMemoryMap });
      return;
    }
    const target = state.nodes.find((node) => node.id === nodeId);
    if (!target || target.data.archived || target.data.kind !== 'file') {
      set({ sourceReaderMemory: nextMemoryMap });
      return;
    }
    const nextReader = {
      ...(target.data.reader ?? {}),
      ...(nextMem.entryId !== undefined ? { entryId: nextMem.entryId } : {}),
      ...(nextMem.pages ? { pages: { ...(target.data.reader?.pages ?? {}), ...nextMem.pages } } : {}),
      ...(nextMem.activeSheet !== undefined ? { activeSheet: nextMem.activeSheet } : {}),
      ...(typeof nextMem.scrollTop === 'number' ? { scrollTop: Math.max(0, Math.round(nextMem.scrollTop)) } : {}),
    };
    get().transactGraph('graph-edit', { targetNodeIds: [nodeId] }, (current) => ({
      sourceReaderMemory: nextMemoryMap,
      nodes: current.nodes.map((node) => (
        node.id === nodeId ? { ...node, data: { ...node.data, reader: nextReader } } : node
      )),
      markDirty: false,
      bumpRevision: false,
    }));
  },
  openMenu: (kind, x, y, nodeId) => set({ menu: { kind, x, y, nodeId } }),
  closeMenu: () => set({ menu: null }),

  record: () => set((state) => ({
    history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
  })),

  moveNode: (id, position) => {
    get().transactGraph('graph-edit', { targetNodeIds: [id] }, (state) => {
      const node = state.nodes.find((candidate) => candidate.id === id);
      if (node === undefined || node.data.archived) return null;
      if (isFrameNode(node) && node.data.frameCarry) {
        const selected = new Set(state.selectedIds);
        const members = frameMembers(node, state.nodes).filter(
          (member) => !selected.has(member.id) && !member.data.archived,
        );
        const memberIds = new Set(members.map((member) => member.id));
        const dx = position.x - node.position.x;
        const dy = position.y - node.position.y;
        return {
          nodes: state.nodes.map((candidate) => {
            if (candidate.id === id) return { ...candidate, position };
            if (!memberIds.has(candidate.id)) return candidate;
            return {
              ...candidate,
              position: { x: candidate.position.x + dx, y: candidate.position.y + dy },
            };
          }),
        };
      }
      return {
        nodes: state.nodes.map((candidate) =>
          candidate.id === id ? { ...candidate, position } : candidate),
      };
    });
  },
  resizeNode: (id, width, height) => {
    get().transactGraph('graph-edit', { targetNodeIds: [id] }, (state) => {
      const target = state.nodes.find((node) => node.id === id);
      if (!target || target.data.archived) return null;
      return {
        nodes: state.nodes.map((node) => node.id === id
          ? { ...node, width: Math.max(1, width), height: Math.max(1, height) }
          : node),
      };
    });
  },
  toggleCollapse: (id) => {
    get().transactGraph('graph-edit', { targetNodeIds: [id] }, (state) => {
      const node = state.nodes.find((candidate) => candidate.id === id);
      if (node === undefined || node.data.archived) return null;
      return {
        recordHistory: true,
        nodes: state.nodes.map((candidate) => candidate.id === id
          ? { ...candidate, data: { ...candidate.data, isCollapsed: !candidate.data.isCollapsed } }
          : candidate),
      };
    });
  },
  setArchived: (ids, archived) => {
    get().transactGraph('graph-edit', { allowArchivedMutation: true }, (state) => {
      const targets = new Set(uniqueIds(state.nodes, ids));
      if (targets.size === 0) return null;
      return {
        recordHistory: true,
        nodes: state.nodes.map((node) => targets.has(node.id)
          ? { ...node, data: { ...node.data, archived } }
          : node),
        ...(archived && state.sourceReader && targets.has(state.sourceReader.nodeId) ? { sourceReader: null } : {}),
      };
    });
  },
  setNodeRejectedExploration: (id, rejected, reason) => {
    const tx = get().transactGraph('graph-edit', { targetNodeIds: [id] }, (state) => {
      const target = state.nodes.find((node) => node.id === id);
      if (
        !target
        || target.data.kind !== 'thought'
        || target.data.archived
        || target.data.workItemProjection
        || target.data.canvasResearchView !== undefined
      ) {
        return null;
      }
      const trimmedReason = typeof reason === 'string' && reason.trim() !== '' ? reason.trim() : undefined;
      const nextRejected = rejected
        ? {
            rejectedAt: target.data.rejectedExploration?.rejectedAt ?? new Date().toISOString(),
            ...(trimmedReason !== undefined ? { reason: trimmedReason } : {}),
          }
        : undefined;
      const prevRejected = target.data.rejectedExploration;
      if (
        prevRejected?.rejectedAt === nextRejected?.rejectedAt
        && prevRejected?.reason === nextRejected?.reason
      ) {
        return null;
      }
      return {
        recordHistory: true,
        nodes: state.nodes.map((node) => {
          if (node.id !== id) return node;
          const nextData = { ...node.data, modifiedAt: new Date().toISOString() };
          if (nextRejected) {
            nextData.rejectedExploration = nextRejected;
          } else {
            delete nextData.rejectedExploration;
          }
          return { ...node, data: nextData };
        }),
      };
    });
    return tx.ok && tx.changed;
  },
  updateNodeRejectedExplorationReason: (id, reason) => {
    const tx = get().transactGraph('graph-edit', { targetNodeIds: [id] }, (state) => {
      const target = state.nodes.find((node) => node.id === id);
      if (
        !target
        || target.data.kind !== 'thought'
        || !target.data.rejectedExploration
        || target.data.archived
        || target.data.workItemProjection
        || target.data.canvasResearchView !== undefined
      ) {
        return null;
      }
      const trimmedReason = typeof reason === 'string' && reason.trim() !== '' ? reason.trim() : undefined;
      const prevReason = (target.data.rejectedExploration.reason ?? '').trim() || undefined;
      if (trimmedReason === prevReason) {
        return null;
      }
      const nextRejected = {
        rejectedAt: target.data.rejectedExploration.rejectedAt,
        ...(trimmedReason !== undefined ? { reason: trimmedReason } : {}),
      };
      return {
        recordHistory: true,
        nodes: state.nodes.map((node) => {
          if (node.id !== id) return node;
          return {
            ...node,
            data: {
              ...node.data,
              modifiedAt: new Date().toISOString(),
              rejectedExploration: nextRejected,
            },
          };
        }),
      };
    });
    return tx.ok && tx.changed;
  },
  setNodeDisplayTitle: (id, title, options = {}) => {
    get().transactGraph('graph-edit', { targetNodeIds: [id] }, (state) => {
      const target = state.nodes.find((node) => node.id === id);
      if (!target || target.data.archived || isTruthProjectedNodeData(target.data)) return null;

      const trimmed = typeof title === 'string' ? title.trim() : '';
      const source: TitleSource = options.source ?? 'user';
      if (source === 'auto' && options.force !== true && target.data.titleLocked === true) return null;

      const nextDisplayTitle = trimmed === '' ? undefined : trimmed;
      const nextTitleSource = nextDisplayTitle === undefined
        ? (options.source ?? undefined)
        : source;
      const nextTitleLocked = nextDisplayTitle === undefined
        ? (typeof options.locked === 'boolean' ? options.locked : undefined)
        : (typeof options.locked === 'boolean' ? options.locked : source === 'user');

      if (
        target.data.displayTitle === nextDisplayTitle
        && target.data.titleSource === nextTitleSource
        && target.data.titleLocked === nextTitleLocked
      ) {
        return null;
      }

      const record = options.record ?? (source === 'user');
      return {
        recordHistory: record,
        nodes: state.nodes.map((node) => {
          if (node.id !== id) return node;
          const nextData: WorkbenchNodeData = { ...node.data, modifiedAt: new Date().toISOString() };
          if (nextDisplayTitle !== undefined) nextData.displayTitle = nextDisplayTitle;
          else delete nextData.displayTitle;
          if (nextTitleSource !== undefined) nextData.titleSource = nextTitleSource;
          else delete nextData.titleSource;
          if (nextTitleLocked !== undefined) nextData.titleLocked = nextTitleLocked;
          else delete nextData.titleLocked;
          return { ...node, data: nextData };
        }),
      };
    });
  },
  setNodeTitleLocked: (id, locked) => {
    get().transactGraph('graph-edit', { targetNodeIds: [id] }, (state) => {
      const target = state.nodes.find((node) => node.id === id);
      if (!target || target.data.archived || isTruthProjectedNodeData(target.data)) return null;
      if (target.data.titleLocked === locked) return null;
      return {
        recordHistory: true,
        nodes: state.nodes.map((node) => (
          node.id === id
            ? { ...node, data: { ...node.data, titleLocked: locked, modifiedAt: new Date().toISOString() } }
            : node
        )),
      };
    });
  },
  updateNodeData: (id, patch, record = true) => {
    get().transactGraph('graph-edit', { targetNodeIds: [id] }, (state) => {
      const target = state.nodes.find((node) => node.id === id);
      if (!target || target.data.archived) return null;
      let effectivePatch: Partial<WorkbenchNodeData> = isTruthProjectedNodeData(target.data)
        && ('displayTitle' in patch || 'titleSource' in patch || 'titleLocked' in patch)
        ? Object.fromEntries(
            Object.entries(patch).filter(([key]) => key !== 'displayTitle' && key !== 'titleSource' && key !== 'titleLocked'),
          ) as Partial<WorkbenchNodeData>
        : patch;
      if ('cardInteractiveView' in effectivePatch) {
        if (!isCardInteractiveViewAllowedForNode(target.data)) {
          effectivePatch = Object.fromEntries(
            Object.entries(effectivePatch).filter(([key]) => key !== 'cardInteractiveView'),
          ) as Partial<WorkbenchNodeData>;
        } else if (effectivePatch.cardInteractiveView !== undefined) {
          const normalized = normalizeCardInteractiveViewRecord(effectivePatch.cardInteractiveView);
          effectivePatch = { ...effectivePatch, cardInteractiveView: normalized };
        }
      }
      const nodes = state.nodes.map((node) => {
        if (node.id !== id) return node;
        const nextData: WorkbenchNodeData = { ...node.data, ...effectivePatch };
        if ('cardInteractiveView' in effectivePatch && effectivePatch.cardInteractiveView === undefined) {
          delete nextData.cardInteractiveView;
        }
        return { ...node, data: nextData };
      });
      return {
        recordHistory: record,
        nodes,
        syncLineageEdges: true,
      };
    });
  },
  setNodeKind: (id, kind) => {
    get().transactGraph('graph-edit', { targetNodeIds: [id] }, (state) => {
      const target = state.nodes.find((node) => node.id === id);
      if (!target || target.data.archived) return null;
      return {
        recordHistory: true,
        nodes: state.nodes.map((node) => node.id === id
          ? { ...node, data: { ...node.data, kind } }
          : node),
      };
    });
  },
  deleteNodes: (ids) => {
    const state = get();
    if (!canWriteGraph(state, 'graph-edit').ok) return;
    const targets = new Set(uniqueIds(state.nodes, ids));
    if (targets.size === 0) return;

    // Spec #33 / Ticket #36: deleting any Work-Item Projection Node ALWAYS triggers
    // the 3-tier boundary confirmation dialog (default close/cancel keeping .md,
    // hide view only, or explicit double-confirmed physical delete).
    const workItemPlan = planWorkItemDeleteBoundary({
      nodes: state.nodes,
      targetIds: [...targets],
      snapshot: state.phytorySnapshot,
    });
    if (workItemPlan !== null) {
      if (state.workItemDeleteConfirm?.busy) return;
      set({ workItemDeleteConfirm: workItemPlan });
      return;
    }

    const receipts = globalThis.localStorage ? listCanvasExecutions() : [];
    const deletionPlan = planCanvasNodeDeletion({
      projectId: state.projectId,
      nodes: state.nodes,
      targetIds: [...targets],
      receipts,
    });
    if (deletionPlan === null) return;
    if (deletionPlan.kind === 'boundary') {
      if (state.deleteBoundaryConfirm?.stopping) return;
      set({ deleteBoundaryConfirm: deletionPlan.confirm });
      return;
    }
    const tx = get().transactGraph('graph-edit', { allowArchivedMutation: true }, (current) => (
      removeNodes(current, new Set(deletionPlan.nodeIds))
    ));
    if (tx.ok && tx.changed) {
      get().notify('info', formatOrdinaryDeleteToastText({ nodeCount: deletionPlan.nodeIds.length, edgeCount: 0 }), {
        undoable: true,
      });
    }
  },
  cancelDeleteBoundary: () => {
    const pending = get().deleteBoundaryConfirm;
    if (pending === null || pending.stopping) return;
    set({ deleteBoundaryConfirm: null });
  },
  confirmDeleteBoundary: async () => {
    const initial = get();
    const pending = initial.deleteBoundaryConfirm;
    if (pending === null || pending.stopping) return;
    if (!canWriteGraph(initial, 'graph-edit').ok) {
      set({ deleteBoundaryConfirm: null });
      return;
    }
    set({ deleteBoundaryConfirm: { ...pending, stopping: true } });
    const startState = get();
    const ownerProjectId = pending.projectId;
    const targets = new Set(pending.nodeIds);
    const runningSet = new Set(pending.runningIds);
    const attempts = new Map(
      startState.nodes
        .filter(node => targets.has(node.id))
        .map(node => [node.id, node.data.canvasExecution?.attemptId]),
    );
    const matches = (nodes: WorkbenchNode[]) =>
      nodes.every(node => !targets.has(node.id) || node.data.canvasExecution?.attemptId === attempts.get(node.id));
    const dshSessions = new Map(
      startState.nodes
        .filter(node => pending.dshRunningIds.includes(node.id))
        .map(node => [node.id, node.data.dshSessionId]),
    );
    const otherExecByNode = new Map(
      startState.nodes
        .filter(node => pending.otherExecutionRunningIds.includes(node.id))
        .map(node => [node.id, node.data.canvasExecution]),
    );

    try {
      if (pending.dshRunningIds.length > 0) {
        for (const nodeId of pending.dshRunningIds) {
          const res = await stopCanvasTurnForDeletion({
            projectId: ownerProjectId,
            nodeId,
            track: 'dsh',
            fallbackSessionId: dshSessions.get(nodeId),
          });
          if (!res.ok) throw new Error(res.error ?? '停止运行中任务失败');
        }
      }

      if (pending.otherExecutionRunningIds.length > 0) {
        for (const nodeId of pending.otherExecutionRunningIds) {
          const res = await stopCanvasTurnForDeletion({
            projectId: ownerProjectId,
            nodeId,
            track: 'structured',
            execution: otherExecByNode.get(nodeId),
          });
          if (!res.ok) throw new Error(res.error ?? '停止运行中任务失败');
        }
      }

      const current = get();
      if (ownerProjectId === null || (current.source === 'project' && current.projectId === ownerProjectId)) {
        if (!canWriteGraph(current, 'graph-edit').ok || !matches(current.nodes)) {
          throw new Error('原请求身份已变化；未删除。');
        }
        const presentCount = current.nodes.filter(node => targets.has(node.id)).length;
        if (presentCount > 0) {
          const safeSnapshot = buildSafeStoppedSnapshot(current.nodes, current.edges, runningSet);
          get().transactGraph(
            'graph-edit',
            { projectId: ownerProjectId, allowArchivedMutation: true },
            (live) => ({
              ...removeNodes(live, targets, safeSnapshot),
              deleteBoundaryConfirm: null,
            }),
          );
        } else {
          set({ deleteBoundaryConfirm: null });
        }
      } else {
        set({ deleteBoundaryConfirm: null });
        await updateCanvasProject(ownerProjectId, graph => {
          if (!matches(graph.nodes)) throw new Error('原请求身份已变化；未删除。');
          if (!graph.nodes.some(node => targets.has(node.id))) return null;
          const reverted = revertQueuedGraphForDeletedParents(
            graph.nodes.filter(node => !targets.has(node.id)),
            graph.nodes,
            graph.edges.filter(edge => !targets.has(edge.source) && !targets.has(edge.target)),
            targets,
          );
          return {
            ...graph,
            nodes: reverted.nodes,
            edges: reverted.edges,
          };
        });
      }
      get().notify('info', formatBoundaryDeleteStoppedToastText(pending), { undoable: false });
    } catch (error) {
      set({ deleteBoundaryConfirm: null });
      get().notify('error', `删除前未能停止运行中任务：${error instanceof Error ? error.message : String(error)}`);
    }
  },
  deleteEdges: (ids) => {
    const state = get();
    if (!canWriteGraph(state, 'graph-edit').ok) return;
    const targets = new Set(ids);
    const removedEdges = state.edges.filter((edge) => targets.has(edge.id));
    if (targets.size === 0 || removedEdges.length === 0) return;

    // Ticket #36 + Q14=A: Work-Item Dependency Edge removal uses Intent-class conflict retry.
    const depEdgesToRemove = removedEdges.filter(isWorkDependencyEdge);
    const ordinaryEdgeIds = new Set(removedEdges.filter((edge) => !isWorkDependencyEdge(edge)).map((edge) => edge.id));
    if (depEdgesToRemove.length > 0) {
      const wsId = state.phytoryWorkspaceId;
      for (const depEdge of depEdgesToRemove) {
        const initialPlan = planDependencyEdgeRemove(state.nodes, depEdge);
        if (!initialPlan.ok) {
          get().notify('error', initialPlan.reason);
          continue;
        }
        if (!wsId) {
          get().notify('error', '当前画布尚未绑定本地工作区，无法回写磁盘真源');
          continue;
        }
        let activePlan = initialPlan;
        void coordinator.runWorkItemWrite({
          workspaceId: wsId,
          workItemId: activePlan.targetWorkItemId,
          conflictClass: 'intent',
          execute: () => updatePhytoryWorkItem(wsId, activePlan.targetWorkItemId, {
            expectedEtag: activePlan.expectedEtag,
            blockedBy: activePlan.nextBlockedBy,
          }),
          reverifyOnConflict: () => {
            const freshState = get();
            const freshEdge = freshState.edges.find((e) => e.source === depEdge.source && e.target === depEdge.target && isWorkDependencyEdge(e));
            if (!freshEdge) {
              return { retry: false, notice: '该工作项依赖边在最新磁盘真源中已不存在' };
            }
            const replanned = planDependencyEdgeRemove(freshState.nodes, freshEdge);
            if (!replanned.ok) {
              return { retry: false, notice: replanned.reason };
            }
            activePlan = replanned;
            return { retry: true };
          },
        }).then((res) => {
          if (res.ok) {
            get().notify('info', `已移除依赖边 ${activePlan.sourceWorkItemId} → ${activePlan.targetWorkItemId} 并同步真源`);
          }
        });
      }
      if (ordinaryEdgeIds.size === 0) {
        set({
          selectedEdgeId: state.selectedEdgeId !== null && targets.has(state.selectedEdgeId) ? null : state.selectedEdgeId,
        });
        return;
      }
    }

    const ordinaryTargets = ordinaryEdgeIds.size > 0 ? ordinaryEdgeIds : targets;
    const removedOrdinary = removedEdges.filter((edge) => ordinaryTargets.has(edge.id));
    const tx = get().transactGraph('graph-edit', undefined, (current) => {
      let nextEdges = current.edges.filter((edge) => !ordinaryTargets.has(edge.id));
      let nextNodes = current.nodes;
      if (current.source === 'project' && current.projectId) {
        const affectedDraftIds = new Set(
          removedOrdinary
            .filter((edge) => isContextEdge(edge))
            .map((edge) => edge.target),
        );
        const now = new Date().toISOString();
        for (const draftId of affectedDraftIds) {
          const draftNode = nextNodes.find((node) => node.id === draftId);
          const draft = draftNode?.data.questionDraft;
          if (!draftNode || draftNode.data.archived || !draft || draftNode.data.canvasExecution || draftNode.data.researchDelivery) continue;
          if (draftWireRejectionReason(draft)) continue;
          const removedSources = new Set(
            removedOrdinary
              .filter((edge) => edge.target === draftId && isContextEdge(edge))
              .map((edge) => edge.source),
          );
          const remainingSources = draft.sourceNodeIds.filter((sourceId) => !removedSources.has(sourceId));
          if (remainingSources.length === draft.sourceNodeIds.length) continue;
          const reconciled = applyCanvasDraftCommand(
            { projectId: current.projectId, nodes: nextNodes, edges: nextEdges },
            {
              type: 'reconcile-sources',
              nodeId: draftId,
              sourceNodeIds: remainingSources,
              allowRemovePinnedParent: true,
              silentOnRejected: true,
            },
            { now },
          );
          if (!reconciled.noOp) {
            nextNodes = [...reconciled.graph.nodes];
            nextEdges = [...reconciled.graph.edges];
          }
        }
      }
      return {
        recordHistory: true,
        nodes: nextNodes,
        edges: nextEdges,
        selectedEdgeId: current.selectedEdgeId !== null && targets.has(current.selectedEdgeId) ? null : current.selectedEdgeId,
      };
    });
    if (tx.ok && tx.changed) {
      get().notify('info', formatOrdinaryDeleteToastText({ nodeCount: 0, edgeCount: removedOrdinary.length }), {
        undoable: true,
      });
    }
  },
  deleteSelection: () => {
    const state = get();
    if (state.selectedIds.length > 0) {
      get().deleteNodes(state.selectedIds);
      return;
    }
    if (state.selectedEdgeId !== null) get().deleteEdges([state.selectedEdgeId]);
  },
  connect: (connection) => {
    const state = get();
    if (!canWriteGraph(state, 'graph-edit').ok) return false;
    const rawSource = connection.source;
    const target = connection.target;
    if (!rawSource || !target) return false;
    const sourceNodeForRole = state.nodes.find((node) => node.id === rawSource);
    const targetNode = state.nodes.find((node) => node.id === target);

    // Ticket #36 + Q14=A: Work-Item Dependency Edge writeback with Intent-class 409 retry & cycle check.
    const sourceIsWork = Boolean(sourceNodeForRole && isWorkItemProjectionNode(sourceNodeForRole));
    const targetIsWork = Boolean(targetNode && isWorkItemProjectionNode(targetNode));
    if (sourceIsWork || targetIsWork) {
      const initialPlan = planDependencyEdgeAdd(state.nodes, state.edges, rawSource, target);
      if (!initialPlan.ok) {
        get().notify('error', initialPlan.reason);
        return false;
      }
      const wsId = state.phytoryWorkspaceId;
      if (!wsId) {
        get().notify('error', '当前画布尚未绑定本地工作区，无法回写磁盘真源');
        return false;
      }
      let activePlan = initialPlan;
      void coordinator.runWorkItemWrite({
        workspaceId: wsId,
        workItemId: activePlan.targetWorkItemId,
        conflictClass: 'intent',
        execute: () => updatePhytoryWorkItem(wsId, activePlan.targetWorkItemId, {
          expectedEtag: activePlan.expectedEtag,
          blockedBy: activePlan.nextBlockedBy,
        }),
        reverifyOnConflict: () => {
          const freshState = get();
          const replanned = planDependencyEdgeAdd(freshState.nodes, freshState.edges, rawSource, target);
          if (!replanned.ok) {
            return { retry: false, notice: replanned.reason };
          }
          activePlan = replanned;
          return { retry: true };
        },
      }).then((res) => {
        if (res.ok) {
          get().notify('success', `已写入依赖边 ${activePlan.sourceWorkItemId} → ${activePlan.targetWorkItemId}`);
        }
      });
      return true;
    }

    const targetDraft = targetNode?.data.questionDraft;
    if (
      targetNode
      && targetDraft
      && !targetNode.data.canvasExecution
      && !targetNode.data.researchDelivery
      && state.source === 'project'
      && state.projectId === targetDraft.projectId
    ) {
      if (targetNode.data.archived || draftWireRejectionReason(targetDraft)) return false;
      let resolvedSource = rawSource;
      const sourceNode = state.nodes.find((node) => node.id === resolvedSource);
      if (sourceNode?.data.canvasExecution && !sourceNode.data.canvasAnswer && !isContentKind(sourceNode.data.kind)) {
        const answer = state.nodes.find((node) => node.id === sourceNode.data.answeredByNodeId
          && node.data.canvasAnswer?.requestNodeId === resolvedSource);
        if (!answer) return false;
        resolvedSource = answer.id;
      }
      if (!targetDraft.sourceNodeIds.includes(resolvedSource)
        && !canConnect({ source: resolvedSource, target }, state.nodes, state.edges)) {
        return false;
      }
      const nextSources = targetDraft.sourceNodeIds.includes(resolvedSource)
        ? targetDraft.sourceNodeIds
        : [...targetDraft.sourceNodeIds, resolvedSource];
      const tx = get().transactGraph('graph-edit', { projectId: state.projectId, targetNodeIds: [target] }, (current) => {
        const reconciled = applyCanvasDraftCommand(
          { projectId: current.projectId!, nodes: current.nodes, edges: current.edges },
          {
            type: 'reconcile-sources',
            nodeId: target,
            sourceNodeIds: nextSources,
            allowRemovePinnedParent: true,
            silentOnRejected: true,
          },
          { now: new Date().toISOString() },
        );
        if (reconciled.noOp) return null;
        const addedEdgeId = reconciled.graph.edges.find(
          (edge) => edge.target === targetDraft.requestId && edge.source === resolvedSource && isContextEdge(edge),
        )?.id ?? `${targetDraft.requestId}:context:${resolvedSource}`;
        return {
          recordHistory: true,
          nodes: [...reconciled.graph.nodes],
          edges: [...reconciled.graph.edges],
          selectedEdgeId: addedEdgeId,
        };
      });
      return tx.ok && tx.changed;
    }
    if (!canConnect(connection, state.nodes, state.edges)) return false;
    const source = rawSource;
    const edge: WorkbenchEdge = {
      id: outgoingId(),
      source,
      target,
      data: { createdAt: new Date().toISOString(), contextPassMode: 'output-citation' },
    };
    const tx = get().transactGraph('graph-edit', undefined, (current) => ({
      recordHistory: true,
      edges: [...current.edges, edge],
      selectedEdgeId: edge.id,
    }));
    return tx.ok && tx.changed;
  },
  reconnect: (edgeId, connection) => {
    const state = get();
    if (!canWriteGraph(state, 'graph-edit').ok) return false;
    const original = state.edges.find(edge => edge.id === edgeId);
    if (!original) return false;
    const replacement = reconnectedEdge(original, connection, state.nodes, state.edges);
    if (!replacement) return false;
    if (replacement === original) return true;
    const tx = get().transactGraph('graph-edit', undefined, (current) => ({
      recordHistory: true,
      edges: current.edges.map(edge => edge.id === edgeId ? replacement : edge),
      selectedEdgeId: edgeId,
      selectedId: null,
      selectedIds: [],
    }));
    return tx.ok && tx.changed;
  },
  duplicateNodes: (ids) => {
    get().transactGraph('graph-edit', undefined, (state) => {
      const selected = new Set(uniqueIds(state.nodes, ids));
      if (selected.size === 0) return null;
      const idMap = new Map<string, string>();
      for (const node of state.nodes) {
        if (selected.has(node.id)) idMap.set(node.id, `${node.id}-copy-${state.revision + 1}-${idMap.size + 1}`);
      }
      const clones = state.nodes
        .filter((node) => selected.has(node.id))
        .map((node) => {
          const data = { ...node.data };
          const size = cardSizes.get(node.data);
          if (size !== undefined) cardSizes.set(data, size);
          return { ...node, id: idMap.get(node.id) as string, data };
        });
      const internalEdges = state.edges
        .filter((edge) => selected.has(edge.source) && selected.has(edge.target))
        .map((edge) => ({
          ...edge,
          id: outgoingId(),
          source: idMap.get(edge.source) as string,
          target: idMap.get(edge.target) as string,
          data: { ...edge.data },
        }));
      const edges = [...state.edges, ...internalEdges];
      const selectedIds = clones.map((node) => node.id);
      const selectedId = primaryOf(selectedIds, null);
      return {
        recordHistory: true,
        nodes: placeNodeCopies(state.nodes, edges, clones, cardSizes),
        edges,
        selectedIds,
        selectedId,
        selectedEdgeId: null,
        focusRequest: selectedId === null ? null : { id: selectedId, nonce: nextFocusNonce(state) },
      };
    });
  },
  alignNodes: (ids) => {
    get().transactGraph('graph-edit', { allowArchivedMutation: true }, (state) => {
      const selected = new Set(uniqueIds(state.nodes, ids));
      if (selected.size < 2) return null;
      const ordered = state.nodes
        .filter((node) => selected.has(node.id))
        .sort((a, b) => a.position.y - b.position.y);
      const x = ordered[0].position.x;
      let y = ordered[0].position.y;
      const placed = new Map<string, { x: number; y: number }>();
      for (const node of ordered) {
        placed.set(node.id, { x, y });
        y += nodeHeight(node) + 32;
      }
      return {
        recordHistory: true,
        nodes: state.nodes.map((node) => {
          const position = placed.get(node.id);
          return position === undefined ? node : { ...node, position };
        }),
      };
    });
  },
  createFrame: (position, bounds) => {
    let createdFrameId: string | null = null;
    const tx = get().transactGraph('graph-edit', {}, (state) => {
      const pos = position ?? {
        x: 140 + state.nodes.length * 36,
        y: 100 + state.nodes.length * 24,
      };
      const width = Math.max(280, Math.round(bounds?.width ?? FRAME_DEFAULT_WIDTH));
      const height = Math.max(180, Math.round(bounds?.height ?? FRAME_DEFAULT_HEIGHT));
      const frameId = `frame-${crypto.randomUUID()}`;
      const created = decodeGraph({
        nodes: [{
          id: frameId,
          position: { x: Math.round(pos.x), y: Math.round(pos.y) },
          width,
          height,
          data: {
            kind: 'frame',
            question: bounds?.title ?? (state.locale === 'en' ? 'Untitled frame' : '未命名区域'),
            frameColor: 'gray',
            frameCarry: true,
          },
        }],
      })?.nodes[0];
      if (!created) return null;
      createdFrameId = frameId;
      return {
        recordHistory: true,
        nodes: [created, ...state.nodes],
        selectedId: frameId,
        selectedIds: [frameId],
        selectedEdgeId: null,
        menu: null,
      };
    });
    return tx.ok && tx.changed ? createdFrameId : null;
  },
  wrapNodesInFrame: (ids) => {
    const state = get();
    if (!canWriteGraph(state, 'graph-edit').ok) return null;
    const memberSet = new Set(uniqueIds(state.nodes, ids));
    const targets = state.nodes.filter((node) => memberSet.has(node.id) && !isFrameNode(node));
    if (targets.length < 2) return null;
    const bounds = computeEnclosingFrameBounds(targets, cardSizes);
    if (bounds === null) return null;
    return state.createFrame(
      { x: bounds.x, y: bounds.y },
      { width: bounds.width, height: bounds.height },
    );
  },
  autoLayoutGraph: () => {
    get().transactGraph('graph-edit', { allowArchivedMutation: true }, (state) => ({
      recordHistory: true,
      nodes: autoLayout(state.nodes, state.edges, cardSizes),
      fitRequest: nextFitNonce(state),
    }));
  },
  undo: () => {
    get().transactGraph('graph-edit', { allowArchivedMutation: true }, (state) => {
      const result = undoHistory(state.history, { nodes: state.nodes, edges: state.edges });
      if (result.restore === null) return null;
      const restore = result.restore;
      const selectedIds = state.selectedIds.filter((id) => restore.nodes.some((node) => node.id === id));
      const undoableToastIds = state.toasts.filter((toast) => toast.undoable).map((toast) => toast.id);
      for (const id of undoableToastIds) clearToastEntry(id);
      return {
        nodes: restore.nodes,
        edges: restore.edges,
        history: result.history,
        selectedIds,
        selectedId: primaryOf(selectedIds, state.selectedId),
        selectedEdgeId: null,
        menu: null,
        markDirty: true,
        bumpRevision: true,
        ...(undoableToastIds.length > 0
          ? { toasts: state.toasts.filter((toast) => !toast.undoable) }
          : {}),
      };
    });
  },
  redo: () => {
    get().transactGraph('graph-edit', { allowArchivedMutation: true }, (state) => {
      const result = redoHistory(state.history, { nodes: state.nodes, edges: state.edges });
      if (result.restore === null) return null;
      const restore = result.restore;
      const selectedIds = state.selectedIds.filter((id) => restore.nodes.some((node) => node.id === id));
      const undoableToastIds = state.toasts.filter((toast) => toast.undoable).map((toast) => toast.id);
      for (const id of undoableToastIds) clearToastEntry(id);
      return {
        nodes: restore.nodes,
        edges: restore.edges,
        history: result.history,
        selectedIds,
        selectedId: primaryOf(selectedIds, state.selectedId),
        selectedEdgeId: null,
        menu: null,
        markDirty: true,
        bumpRevision: true,
        ...(undoableToastIds.length > 0
          ? { toasts: state.toasts.filter((toast) => !toast.undoable) }
          : {}),
      };
    });
  },
  setSaveError: (saveError) => set({ saveError }),
  setAgentModel: (model) => {
    const normalized = normalizeAgentModel(model);
    saveAgentModel(normalized);
    set({ agentModel: normalized });
  },
  setAgentPreset: (preset) => {
    saveAgentPreset(preset);
    set({ agentPreset: preset });
  },
  setAgentReasoningEffort: (effort) => {
    const normalized = effort.trim();
    saveAgentReasoningEffort(normalized);
    set({ agentReasoningEffort: normalized });
  },
  setExecutionBudget: (budget) => {
    saveExecutionBudget(budget);
    set({ executionBudget: budget });
  },
  setAgentRole: (agentRole) => {
    saveAgentRole(agentRole);
    set({ agentRole });
  },
  setRecordPresentation: (recordPresentation) => {
    saveRecordPresentation(recordPresentation);
    set({
      recordPresentation,
      ...(recordPresentation ? {} : { presentationRecordId: null }),
    });
  },
  startPresentation: (nodeId) => {
    saveRecordPresentation(true);
    set({
      recordPresentation: true,
      presentationRecordId: nodeId,
      route: 'canvas',
      selectedId: nodeId,
      selectedIds: [nodeId],
    });
  },
  stopPresentation: () => {
    saveRecordPresentation(false);
    set({ recordPresentation: false, presentationRecordId: null });
  },
  setTutorialDone: (tutorialDone) => {
    saveTutorialDone(tutorialDone);
    set({ tutorialDone });
  },
  setPaper: (paper) => {
    savePaper(paper);
    set({ paper });
  },
  setTheme: (theme) => {
    const normalized = normalizeWorkbenchTheme(theme);
    saveTheme(normalized);
    set({ theme: normalized });
  },
  setSidebarCollapsed: (collapsed) => {
    const next = Boolean(collapsed);
    if (get().sidebarCollapsed === next) return;
    set({ sidebarCollapsed: next });
  },
  setLocale: (locale) => {
    saveLocale(locale);
    set({ locale });
  },
  setAutoTitleEnabled: (autoTitleEnabled) => {
    saveAutoTitleEnabled(autoTitleEnabled);
    set({ autoTitleEnabled });
  },
  setAutoTitleModel: (model) => {
    const normalized = normalizeAutoTitleModel(model);
    saveAutoTitleModel(normalized);
    set({ autoTitleModel: normalized });
  },
  setCardInteractiveViewEnabled: (cardInteractiveViewEnabled) => {
    saveCardInteractiveViewEnabled(cardInteractiveViewEnabled);
    set({ cardInteractiveViewEnabled });
  },
  setCardViewDecisionStrategy: (strategy) => {
    const normalized = normalizeCardViewDecisionStrategy(strategy);
    saveCardViewDecisionStrategy(normalized);
    set({ cardViewDecisionStrategy: normalized });
  },
  setCardViewDecisionModel: (model) => {
    const normalized = normalizeCardViewDecisionModel(model);
    saveCardViewDecisionModel(normalized);
    set({ cardViewDecisionModel: normalized });
  },
  setCardViewFallbackModel: (model) => {
    const normalized = normalizeCardViewFallbackModel(model);
    saveCardViewFallbackModel(normalized);
    set({ cardViewFallbackModel: normalized });
  },
  setCardViewCustomEndpoint: (endpoint) => {
    const normalized = normalizeCardViewCustomEndpoint(endpoint);
    saveCardViewCustomEndpoint(normalized);
    set({ cardViewCustomEndpoint: normalized });
  },
  queueChatPrompt: (text, draftKey) => set(state => {
    const key = draftKey ?? chatDraftKey(state.projectId, state.sessionModeSessionId ?? state.reading.session?.id ?? state.reading.sessions?.id ?? null);
    return { chatPrompts: queueChatHandoff(state.chatPrompts, key, text) };
  }),
  assignUnassignedChatDraft: (projectId, sessionId) => set(state => state.projectId === projectId
    ? assignUnassignedChatDraft(state, projectId, sessionId) : state),
  setChatDraft: (key, text) => set(state => {
    const chatDrafts = { ...state.chatDrafts };
    if (text === '') delete chatDrafts[key]; else chatDrafts[key] = text;
    return { chatDrafts };
  }),
  notify: (kind, text, options = {}) => {
    clearAllToastEntries();
    const undoable = Boolean(options.undoable);
    const durationMs = options.durationMs ?? (undoable ? DEFAULT_UNDO_TOAST_DURATION_MS : DEFAULT_TOAST_DURATION_MS);
    const id = `toast-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const entry: ToastTimerEntry = {
      timer: null,
      remainingMs: durationMs,
      startedAt: Date.now(),
      paused: false,
      onUndo: options.onUndo,
    };
    entry.timer = globalThis.setTimeout(() => {
      if (toastTimers.get(id)?.paused) return;
      clearToastEntry(id);
      set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
    }, durationMs);
    unrefTimer(entry.timer);
    toastTimers.set(id, entry);
    set({
      toasts: [{
        id,
        kind,
        text,
        undoable,
        durationMs,
        ...(options.actionLabel ? { actionLabel: options.actionLabel } : {}),
      }],
    });
  },
  dismissToast: (id) => {
    clearToastEntry(id);
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
  },
  pauseToast: (id) => {
    const entry = toastTimers.get(id);
    if (!entry || entry.paused) return;
    if (entry.timer !== null) {
      globalThis.clearTimeout(entry.timer);
      entry.timer = null;
    }
    const elapsed = Math.max(0, Date.now() - entry.startedAt);
    entry.remainingMs = Math.max(1_000, entry.remainingMs - elapsed);
    entry.paused = true;
  },
  resumeToast: (id) => {
    const entry = toastTimers.get(id);
    if (!entry || !entry.paused) return;
    entry.paused = false;
    entry.startedAt = Date.now();
    entry.timer = globalThis.setTimeout(() => {
      if (toastTimers.get(id)?.paused) return;
      clearToastEntry(id);
      set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
    }, entry.remainingMs);
    unrefTimer(entry.timer);
  },
  triggerToastUndo: (id) => {
    const entry = toastTimers.get(id);
    const onUndo = entry?.onUndo;
    get().dismissToast(id);
    if (onUndo) onUndo();
    else get().undo();
  },
  requestConfirm: (options) => new Promise<boolean>((resolve) => {
    get().confirmRequest?.resolve(false);
    set({
      confirmRequest: {
        ...options,
        resolve: (ok) => {
          set({ confirmRequest: null });
          resolve(ok);
        },
      },
    });
  }),
  resolveConfirm: (ok) => {
    const request = get().confirmRequest;
    if (request === null) return;
    request.resolve(ok);
  },
  createRequestNode: (question, options = {}) => {
    const id = `request-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const fromId = options.fromNodeId ?? null;
    const replayOf = options.replayOf ?? null;
    const hypothesisId = options.hypothesisId ?? null;
    const tx = get().transactGraph('graph-edit', undefined, (state) => {
      const now = new Date().toISOString();
      const source = fromId === null ? undefined : state.nodes.find((node) => node.id === fromId);
      const node: WorkbenchNode = {
        id,
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question,
          response: '',
          summary: '',
          topic: '',
          isCollapsed: false,
          archived: false,
          tokenCount: Math.ceil(question.length / 4),
          branchContext: '',
          evidence: null,
          record: null,
          validationRecord: null,
          evidenceSummary: '',
          instruction: '',
          linkUrl: '',
          linkTitle: '',
          attachmentNames: [],
          frameColor: 'gray',
          frameCarry: false,
          createdAt: now,
          modifiedAt: now,
          highlights: [],
          highlightCount: 0,
          isRoot: source === undefined && replayOf === null,
          isBranch: source !== undefined || replayOf !== null,
          isEvaluator: false,
          importSource: false,
          researchPending: true,
          ...(replayOf === null ? {} : { replayOf }),
          ...(hypothesisId === null ? {} : { hypothesisId }),
        },
      };
      const placementEdges = fromId === null ? state.edges : [
        ...state.edges, { id: `request-${fromId}-${id}`, source: fromId, target: id, data: { createdAt: now } },
      ];
      // A replay uses its source as a placement anchor. Its lineage is recorded on answer import.
      const edges = replayOf === null ? placementEdges : state.edges;
      return {
        recordHistory: true,
        nodes: placeNewNodes([...state.nodes, node], placementEdges, [id], cardSizes),
        edges,
        selectedIds: [id],
        selectedId: id,
        selectedEdgeId: null,
        focusRequest: { id, nonce: nextFocusNonce(state) },
        menu: null,
        result: id,
      };
    });
    return tx.ok && tx.changed ? id : '';
  },
  createHypothesisRequests: (items) => get().createRequestBatch(items),
  createRequestBatch: (items) => {
    if (items.length === 0) return [];
    const tx = get().transactGraph('graph-edit', undefined, (state) => {
      const now = new Date().toISOString();
      const created = items.map((item, index) => {
        const id = `request-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}-${index}`;
        const node: WorkbenchNode = {
          id,
          position: { x: 0, y: 0 },
          data: {
            kind: 'thought',
            question: item.question,
            response: '',
            summary: '',
            topic: '',
            isCollapsed: false,
            archived: false,
            tokenCount: Math.ceil(item.question.length / 4),
            branchContext: '',
            evidence: null,
            record: null,
            validationRecord: null,
            evidenceSummary: '',
            instruction: '',
            linkUrl: '',
            linkTitle: '',
            attachmentNames: [],
            highlights: [],
            frameColor: 'gray',
            frameCarry: false,
            createdAt: now,
            modifiedAt: now,
            highlightCount: 0,
            isRoot: false,
            isBranch: false,
            isEvaluator: false,
            importSource: false,
            researchPending: true,
            ...(item.hypothesisId === undefined ? {} : { hypothesisId: item.hypothesisId }),
          },
        };
        return node;
      });
      const ids = created.map((node) => node.id);
      const lastId = ids[ids.length - 1];
      return {
        recordHistory: true,
        nodes: placeNewNodes([...state.nodes, ...created], state.edges, ids, cardSizes),
        selectedIds: [lastId],
        selectedId: lastId,
        selectedEdgeId: null,
        focusRequest: { id: lastId, nonce: nextFocusNonce(state) },
        menu: null,
        result: ids,
      };
    });
    return tx.ok && tx.value ? tx.value : [];
  },
  markRequestDelivery: (nodeId, delivery, sessionId = null) => {
    get().transactGraph('graph-edit', { targetNodeIds: [nodeId] }, (state) => ({
      nodes: state.nodes.map((node) => node.id === nodeId
        ? {
          ...node,
          data: {
            ...node.data,
            researchDelivery: delivery,
            ...(sessionId === null ? {} : { researchSessionId: sessionId }),
          },
        }
        : node),
    }));
  },
  importSessionTurns: (sessionId, turns, options) => {
    const before = get();
    const startedEmpty = before.source === 'project'
      && before.projectId !== null
      && before.nodes.filter((node) => !node.data.archived).length === 0;
    if (startedEmpty && before.projectId && options?.sessionTitle) {
      rememberImportedSessionTitleForProject(before.projectId, options.sessionTitle);
    }
    const result = get().syncSessionTurns(sessionId, turns, { select: false });
    const touched = result.added + result.updated;
    return { ...result, already: Math.max(0, turns.length - touched) };
  },
  syncSessionTurns: (sessionId, turns, options = {}) => {
    const emptyResult: SyncResult = { added: 0, updated: 0, evidence: 0, latestEvidenceId: null, latestNodeId: null };
    const usable = turns.filter((turn) => turn.question.trim() !== '');
    if (usable.length === 0) return emptyResult;
    let outcome: SyncResult = emptyResult;
    const tx = get().transactGraph('graph-edit', undefined, (state) => {
      const byTurn = new Map<number, WorkbenchNode>();
      const bySource = new Map<string, WorkbenchNode>();
      for (const node of state.nodes) {
        const identity = node.data.canvasAnswer ?? node.data.importIdentity;
        if (identity?.sessionId === sessionId) {
          bySource.set(identity.sourceId, node);
          continue;
        }
        if (node.data.importSessionId === sessionId && node.data.importTurnIndex !== undefined) {
          byTurn.set(node.data.importTurnIndex, node);
        }
      }
      const now = new Date().toISOString();
      const baseX = state.nodes.length === 0 ? 0 : Math.min(...state.nodes.map((node) => node.position.x));
      const baseY = state.nodes.length === 0
        ? 0
        : Math.max(...state.nodes.map((node) => node.position.y + nodeHeight(node))) + 100;
      let nodes = [...state.nodes];
      let edges = [...state.edges];
      let added = 0;
      let updated = 0;
      let evidenceCount = 0;
      let lastNode: WorkbenchNode | undefined;
      let latestEvidenceId: string | null = null;
      const selectedIds: string[] = [];
      for (const turn of usable) {
        const { record, validation } = evidenceForTurn(turn, sessionId);
        const identity = identityForTurn(turn, sessionId);
        const pinned = identity === null ? undefined : bySource.get(identity.sourceId);
        const pinnedIdentity = pinned?.data.canvasAnswer ?? pinned?.data.importIdentity;
        if (pinnedIdentity && pinnedIdentity.requestId !== turn.requestId) continue;
        const origin = state.nodes.find(node => node.data.canvasExecution?.sessionId === sessionId
          && node.data.canvasExecution.requestId === turn.requestId && turn.requestId !== undefined);
        if (origin?.data.answeredByNodeId && !state.nodes.some(node => node.id === origin.data.answeredByNodeId)) continue;
        const existing = identity ? pinned : byTurn.get(turn.index);
        if (existing !== undefined) {
          if (!existing.data.archived && (existing.data.record === null || existing.data.record === undefined)) {
            const changing = existing.data.response !== turn.response || record !== undefined || validation !== undefined;
            if (changing) {
              nodes = nodes.map((node) => node.id === existing.id ? {
                ...node,
                data: {
                  ...node.data,
                  response: turn.response || node.data.response,
                  summary: record?.summary ?? node.data.summary,
                  record: record ?? node.data.record ?? null,
                  validationRecord: validation ?? node.data.validationRecord ?? null,
                  validation: record?.validation?.state ?? validation?.state ?? node.data.validation,
                  evidence: record === null || record === undefined ? node.data.evidence : {
                    kind: record.kind,
                    finding: record.summary,
                    fixture: record.fixture === true || record.provenance?.fixture === true,
                    validation: record.validation?.state,
                    staleness: record.provenance?.staleness,
                  },
                  evidenceSummary: record?.summary ?? node.data.evidenceSummary,
                  researchPending: record === undefined && validation === undefined && turn.response === '',
                  importTurn: node.data.importTurn ?? turn.turn ?? undefined,
                  ...(turn.at === undefined ? {} : { modifiedAt: turn.at }),
                },
              } : node);
              updated += 1;
              if (record !== undefined) {
                evidenceCount += 1;
                latestEvidenceId = existing.id;
              }
            }
          }
          lastNode = nodes.find((node) => node.id === existing.id);
          continue;
        }
        const position = lastNode === undefined
          ? { x: baseX, y: baseY + (turn.index % 1) * 300 }
          : { x: lastNode.position.x, y: lastNode.position.y + nodeHeight(lastNode) + 80 };
        const node: WorkbenchNode = {
          id: identity?.sourceId ?? `mirror-${sessionId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 14)}-${turn.index}`,
          position,
          data: {
            kind: 'thought',
            question: turn.question,
            response: turn.response,
            summary: record?.summary ?? turn.response.replace(/\s+/g, ' ').slice(0, 120),
            topic: '',
            isCollapsed: false,
            archived: false,
            tokenCount: Math.ceil((turn.question.length + turn.response.length) / 4),
            branchContext: '',
            evidence: record === undefined ? null : {
              kind: record.kind,
              finding: record.summary,
              fixture: record.fixture === true || record.provenance?.fixture === true,
              validation: record.validation?.state,
              staleness: record.provenance?.staleness,
            },
            record: record ?? null,
            validationRecord: validation ?? null,
            evidenceSummary: record?.summary ?? '',
            validation: record?.validation?.state ?? validation?.state,
            instruction: '',
            linkUrl: '',
            linkTitle: '',
            attachmentNames: [],
            highlights: [],
            frameColor: 'gray',
            frameCarry: false,
            createdAt: turn.at ?? now,
            modifiedAt: turn.at ?? now,
            highlightCount: 0,
            isRoot: false,
            isBranch: true,
            isEvaluator: false,
            importSource: true,
            importSessionId: sessionId,
            ...(identity ? { importIdentity: identity } : {}),
            importTurnIndex: turn.index,
            ...(turn.turn === null || turn.turn === undefined ? {} : { importTurn: turn.turn }),
            researchPending: record === undefined && validation === undefined && turn.response === '',
          },
        };
        nodes = [...nodes, node];
        if (identity) bySource.set(identity.sourceId, node);
        added += 1;
        selectedIds.push(node.id);
        if (record !== undefined) {
          evidenceCount += 1;
          latestEvidenceId = node.id;
        }
        if (lastNode !== undefined) {
          const edgeId = `mirror-edge-${sessionId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 14)}-${turn.index - 1}-${turn.index}`;
          if (!edges.some((edge) => edge.id === edgeId)) {
            edges = [...edges, { id: edgeId, source: lastNode.id, target: node.id, data: { createdAt: now } }];
          }
        }
        lastNode = node;
      }
      outcome = { added, updated, evidence: evidenceCount, latestEvidenceId, latestNodeId: lastNode?.id ?? null };
      if (added === 0 && updated === 0) return null;
      const primary = options.select === true ? selectedIds[selectedIds.length - 1] ?? state.selectedId : state.selectedId;
      return {
        recordHistory: true,
        nodes,
        edges,
        syncLineageEdges: true,
        selectedIds: primary === null || primary === undefined ? state.selectedIds : [primary],
        selectedId: primary ?? null,
        focusRequest: options.select === true && primary !== null && primary !== undefined
          ? { id: primary, nonce: nextFocusNonce(state) }
          : state.focusRequest,
        menu: null,
      };
    });
    return tx.ok ? outcome : emptyResult;
  },
  switchProject: async (projectId) => {
    const state = get();
    if (state.switchingProject) return false;
    if (state.source === 'project' && state.projectId === projectId && state.projectRecovery === null) return true;
    const target = state.projects.find((project) => project.id === projectId);
    coordinator.clearAllContentConflicts();
    // Q12=A: immediately reset phytorySnapshot, phytoryWorkspaceId, workItemConflicts, and advance bindingEpoch
    set({
      switchingProject: true,
      saveError: null,
      phytorySnapshot: null,
      phytoryWorkspaceId: null,
      workItemConflicts: {},
      bindingEpoch: state.bindingEpoch + 1,
    });
    return coordinateGraphWrite(async () => {
      try {
        await saveActiveGraph({ allowDuringSwitch: true });
        const loaded = await persistence.loadProjectById(projectId, target?.name);
        if (loaded === null) {
          set({ switchingProject: false, saveError: '目标画布不存在或已被删除' });
          return false;
        }
        await persistence.setActiveProject(projectId).catch(() => {});
        const projects = await persistence.listPersistedProjects().catch(() => get().projects);
        // User edits can continue while the target is read. Finish those writes
        // before replacing the active graph; queued execution updates run next.
        await saveActiveGraph({ allowDuringSwitch: true });
        rememberCanvasView(get());
        const view = canvasViews.restore(projectId, loaded.graph.nodes);
        loadedDecoded = loaded.decoded;
        const current = get();
        set({
          ready: true,
          readOnly: false,
          error: loaded.error,
          projectRecovery: loaded.recovery ?? null,
          source: 'project',
          projectId,
          projectName: loaded.graph.projectName ?? null,
          ...activeProjectTitleMeta(projects, projectId),
          corpusId: null,
          projects,
          nodes: loaded.graph.nodes,
          edges: loaded.graph.edges,
          hiddenWorkItemIds: readHiddenWorkItemIds(projectId),
          phytorySnapshot: null,
          phytoryWorkspaceId: null,
          workItemDeleteConfirm: null,
          workItemConflicts: {},
          promotionPrompt: null,
          triageCreatePromptOpen: false,
          bindingEpoch: current.bindingEpoch + 1,
          selectedIds: view?.selectedIds ?? [],
          selectedId: view?.selectedId ?? null,
          viewport: view?.viewport ?? { ...DEFAULT_VIEWPORT },
          zoomTier: computeNextZoomTier(view?.zoomTier, (view?.viewport ?? DEFAULT_VIEWPORT).zoom),
          selectedEdgeId: null,
          history: emptyHistory(),
          dirty: false,
          revision: 0,
          restoredViewport: view?.restoredViewport ?? false,
          fitRequest: view?.restoredViewport ? current.fitRequest : nextFitNonce(current),
          ...(view?.restoredViewport
            ? { fitHandledNonce: Math.max(current.fitRequest, current.fitHandledNonce) }
            : {}),
          menu: null,
          focusRequest: null,
          sourceReader: null,
          sourceReaderMemory: {},
          switchingProject: false,
        });
        return true;
      } catch (error) {
        set({
          switchingProject: false,
          saveError: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    });
  },
  linkRequestAnswer: (requestNodeId, answerNodeId) => {
    get().transactGraph('graph-edit', { targetNodeIds: [requestNodeId] }, (state) => ({
      nodes: state.nodes.map((node) => node.id === requestNodeId
        ? { ...node, data: { ...node.data, answeredByNodeId: answerNodeId } }
        : node),
      bumpRevision: false,
    }));
  },
  probeSessionTurns: async (sessionId) => {
    if (!sessionIdsInFlight.has(sessionId)) {
      sessionIdsInFlight.add(sessionId);
      try {
        const text = await readSessionLogText(sessionId);
        if (text === null) return;
        const turns = parseSessionJsonl(text).turns.length;
        const imported = get().nodes.filter((node) => node.data.importSessionId === sessionId).length;
        set((state) => ({
          sessionProbe: { ...state.sessionProbe, [sessionId]: { turns, imported, at: Date.now() } },
        }));
      } finally {
        sessionIdsInFlight.delete(sessionId);
      }
    }
  },
  importSessionById: async (sessionId) => {
    const state = get();
    if (!canWriteGraph(state, 'graph-edit').ok) return null;
    const text = await readSessionLogText(sessionId);
    if (text === null) return null;
    const turns = parseSessionJsonl(text).turns;
    if (turns.length === 0) return { added: 0, updated: 0, evidence: 0, latestEvidenceId: null, latestNodeId: null, already: 0 };
    const result = get().importSessionTurns(sessionId, turns);
    await get().probeSessionTurns(sessionId);
    return result;
  },
  createCanvas: async (name, options) => {
    set({ saveError: null });
    try {
      const id = await persistence.createWorkbenchProject(name, {
        ...(options?.source !== undefined ? { source: options.source } : {}),
        ...(options?.locked !== undefined ? { locked: options.locked } : {}),
        ...(options?.titleAutoState !== undefined ? { titleAutoState: options.titleAutoState } : {}),
      });
      const hasExplicitWorkspace = options !== undefined && Object.prototype.hasOwnProperty.call(options, 'workspaceId');
      const scopeWorkspaceId = hasExplicitWorkspace
        ? normalizeOptionalId(options?.workspaceId)
        : normalizeOptionalId(get().sidebarWorkspaceFilter);
      if (scopeWorkspaceId) {
        rememberCanvasWorkspace(id, scopeWorkspaceId);
      }
      const projects = await persistence.listPersistedProjects().catch(() => get().projects);
      set({ projects });
      const switched = await get().switchProject(id);
      if (!switched) {
        set({ saveError: '新画布已创建，但未能切换过去' });
        return null;
      }

      const nextState = get();
      if (canWriteGraph(nextState, 'graph-edit').ok) {
        if (scopeWorkspaceId) {
          if (nextState.phytoryWorkspaceId !== scopeWorkspaceId) {
            nextState.setPhytoryWorkspaceId(scopeWorkspaceId);
          }
          return id;
        }
        const applyCreatedCanvasWorkspace = (items: ReadonlyArray<{ workspaceId: string; title?: string }>) => {
          const current = get();
          if (!canWriteGraph(current, 'graph-edit', { requireProject: true, expect: { projectId: id } }).ok) {
            return;
          }
          const resolution = syncDefaultWorkspaceFromItems(items);
          const resolvedWsId = resolution.workspaceId ?? inheritedCanvasWorkspace(id, [], []) ?? null;
          if (resolvedWsId) {
            if (current.phytoryWorkspaceId !== resolvedWsId) {
              current.setPhytoryWorkspaceId(resolvedWsId);
            }
            return;
          }
          if (current.phytoryWorkspaceId !== null) {
            current.setPhytoryWorkspaceId(null);
          }
        };

        const wsState = readHostWorkspacesState(defaultMaterialsHost);
        if (wsState?.phase === 'ready') {
          applyCreatedCanvasWorkspace(wsState.items);
        } else if (wsState?.phase === 'loading') {
          let settled = false;
          let unsubscribe: (() => void) | undefined;
          const finishIfReady = () => {
            if (settled) return;
            const current = get();
            if (!canWriteGraph(current, 'graph-edit', { requireProject: true, expect: { projectId: id } }).ok) {
              settled = true;
              unsubscribe?.();
              return;
            }
            const latest = readHostWorkspacesState(defaultMaterialsHost);
            if (!latest) {
              settled = true;
              unsubscribe?.();
              return;
            }
            if (latest.phase === 'ready') {
              settled = true;
              unsubscribe?.();
              applyCreatedCanvasWorkspace(latest.items);
            } else if (latest.phase === 'error' || latest.phase === 'unavailable') {
              settled = true;
              unsubscribe?.();
            }
          };
          const rawUnsub = defaultMaterialsHost.subscribeWorkspaces(finishIfReady);
          unsubscribe = typeof rawUnsub === 'function' ? rawUnsub : undefined;
          if (settled) {
            unsubscribe?.();
          } else {
            finishIfReady();
          }
        }
      }

      return id;
    } catch (error) {
      set({ saveError: `新建画布失败：${error instanceof Error ? error.message : String(error)}` });
      return null;
    }
  },
  renameCanvas: async (projectId, name, options) => {
    try {
      await persistence.renameWorkbenchProject(projectId, name, options);
      const projects = await persistence.listPersistedProjects().catch(() => get().projects);
      const state = get();
      const updatedProject = projects.find((entry) => entry.id === projectId);
      set({
        projects,
        ...(state.source === 'project' && state.projectId === projectId
          ? {
              projectName: updatedProject?.name ?? name.trim(),
              projectTitleSource: updatedProject?.titleSource ?? options?.source ?? 'user',
              projectTitleLocked: updatedProject
                ? updatedProject.titleLocked === true
                : (typeof options?.locked === 'boolean' ? options.locked : (options?.source ?? 'user') === 'user'),
            }
          : {}),
        // A successful rename resolves its own failure, not a separate graph
        // save error that may still need attention.
        ...(state.saveError?.startsWith('重命名画布失败：') ? { saveError: null } : {}),
      });
      return true;
    } catch (error) {
      set({ saveError: `重命名画布失败：${error instanceof Error ? error.message : String(error)}` });
      return false;
    }
  },
  setCanvasTitleMetadata: async (projectId, patch) => {
    try {
      await persistence.updateWorkbenchProjectTitleMeta(projectId, patch);
      const projects = await persistence.listPersistedProjects().catch(() => get().projects);
      const state = get();
      set({
        projects,
        ...(state.source === 'project' && state.projectId === projectId
          ? activeProjectTitleMeta(projects, projectId)
          : {}),
      });
      return true;
    } catch (error) {
      set({ saveError: `更新画布标题状态失败：${error instanceof Error ? error.message : String(error)}` });
      return false;
    }
  },
  unlockCanvasTitle: async (projectId) => {
    const ok = await get().setCanvasTitleMetadata(projectId, { titleLocked: false });
    if (ok) {
      get().notify('info', '已解锁画布自动命名');
    }
    return ok;
  },
  regenerateCanvasTitle: async (projectId) => {
    const state = get();
    if (!canWriteGraph(state, 'graph-edit').ok) return false;
    const customHandler = getTitleActionHandlers().regenerateCanvasTitle;
    if (typeof customHandler === 'function') {
      return customHandler(projectId);
    }
    let nodesForTitle: WorkbenchNode[] = [];
    if (state.source === 'project' && state.projectId === projectId) {
      nodesForTitle = state.nodes;
    } else {
      const loaded = await persistence.loadProjectById(projectId).catch(() => null);
      if (loaded && loaded.recovery === undefined) {
        nodesForTitle = loaded.graph.nodes;
      }
    }
    const wsId = inheritedCanvasWorkspace(projectId, [], nodesForTitle) ?? state.phytoryWorkspaceId ?? undefined;
    const wsState = typeof window !== 'undefined' ? readHostWorkspacesState(defaultMaterialsHost) : null;
    const workspaceName = wsId
      ? wsState?.items.find((item) => item.workspaceId === wsId)?.title?.trim() || wsId
      : undefined;
    const nextTitle = buildDeterministicCanvasTitleFallback(nodesForTitle, { workspaceName });
    if (nextTitle === DEFAULT_CANVAS_TITLE) {
      get().notify('info', '当前画布尚无实质节点内容，保持当前标题');
      return false;
    }
    const renamed = await get().renameCanvas(projectId, nextTitle, {
      source: 'fallback',
      locked: false,
      force: true,
    });
    if (renamed) {
      get().notify('success', `已重新生成画布标题：${nextTitle}`);
    }
    return renamed;
  },
  regenerateNodeTitle: async (nodeId) => {
    const state = get();
    if (!canWriteGraph(state, 'graph-edit', { targetNodeIds: [nodeId] }).ok) return false;
    const target = state.nodes.find((node) => node.id === nodeId);
    if (!target || target.data.archived || isTruthProjectedNodeData(target.data) || target.data.kind !== 'thought' || target.data.canvasResearchView !== undefined) {
      return false;
    }
    const customHandler = getTitleActionHandlers().regenerateNodeTitle;
    if (typeof customHandler === 'function') {
      return customHandler(nodeId);
    }
    const redundant = state.projectName && state.projectName !== DEFAULT_CANVAS_TITLE ? [state.projectName] : [];
    const nextTitle = buildDeterministicNodeTitleFallback(target, state.nodes, redundant);
    state.setNodeDisplayTitle(nodeId, nextTitle, { source: 'fallback', locked: false, record: true });
    state.notify('success', `已更新节点标题：${nextTitle}`);
    return true;
  },
  suggestFrameTitle: async (frameId) => {
    const state = get();
    if (!canWriteGraph(state, 'graph-edit', { targetNodeIds: [frameId] }).ok) return false;
    const target = state.nodes.find((node) => node.id === frameId);
    if (!target || target.data.archived || target.data.kind !== 'frame' || isTruthProjectedNodeData(target.data)) {
      return false;
    }
    const customHandler = getTitleActionHandlers().suggestFrameTitle;
    if (typeof customHandler === 'function') {
      return customHandler(frameId);
    }
    const redundant = state.projectName && state.projectName !== DEFAULT_CANVAS_TITLE ? [state.projectName] : [];
    const suggestion = buildDeterministicFrameTitleSuggestion(target, state.nodes, redundant);
    if (!suggestion) {
      state.notify('info', '当前区域内尚无可供归纳的节点内容');
      return false;
    }
    state.updateNodeData(frameId, { question: suggestion }, true);
    state.notify('success', `已建议区域标题：${suggestion}`);
    return true;
  },
  archiveCanvas: async (projectId, archived = true) => {
    const state = get();
    try {
      // Leave the canvas before hiding it: autosave must not target a project
      // the catalog no longer shows.
      if (archived && state.source === 'project' && state.projectId === projectId) {
        const next = state.projects.find((project) => project.id !== projectId && !project.archived);
        if (next !== undefined) {
          await get().switchProject(next.id);
        } else {
          openCorpusCanvas();
        }
      }
      await persistence.setWorkbenchProjectArchived(projectId, archived);
      const projects = await persistence.listPersistedProjects().catch(() => get().projects);
      set({ projects });
      return true;
    } catch (error) {
      set({ saveError: `${archived ? '归档' : '取消归档'}画布失败：${error instanceof Error ? error.message : String(error)}` });
      return false;
    }
  },
  openGuidedTutorial: () => {
    const current = get();
    rememberCanvasView(current);
    coordinator.clearAllContentConflicts();
    const snapshot = current.tutorialActive
      ? current.tutorialReturnSnapshot
      : {
          projectId: current.projectId,
          source: current.source,
          corpusId: current.corpusId,
          route: current.route,
          readOnly: current.readOnly,
        };
    const graph = buildGuidedTutorialGraph();
    const firstStep = GUIDED_TUTORIAL_STEPS[0];
    const firstLandmark = firstStep?.landmarkNodeId ?? null;
    set({
      ready: true,
      route: 'canvas',
      readOnly: true,
      source: 'corpus',
      corpusId: 'guided-tutorial',
      projectId: null,
      projectName: '使用教程',
      projectTitleSource: null,
      projectTitleLocked: false,
      projectRecovery: null,
      error: null,
      saveError: null,
      phytorySnapshot: null,
      phytoryWorkspaceId: null,
      workItemConflicts: {},
      bindingEpoch: current.bindingEpoch + 1,
      nodes: graph.nodes,
      edges: graph.edges,
      selectedId: null,
      selectedIds: [],
      selectedEdgeId: null,
      dirty: false,
      tutorialActive: true,
      tutorialStep: 0,
      tutorialReturnSnapshot: snapshot,
      focusRequest: firstLandmark
        ? { id: firstLandmark, nonce: nextFocusNonce(current), ...(firstStep?.recommendedZoom ? { zoom: firstStep.recommendedZoom } : {}) }
        : null,
    });
  },
  setTutorialStep: (index) => {
    const current = get();
    if (!current.tutorialActive) return;
    const clamped = Math.max(0, Math.min(GUIDED_TUTORIAL_STEPS.length - 1, Math.trunc(index)));
    const step = GUIDED_TUTORIAL_STEPS[clamped];
    const landmark = step?.landmarkNodeId ?? null;
    set({
      tutorialStep: clamped,
      focusRequest: landmark
        ? { id: landmark, nonce: nextFocusNonce(current), ...(step?.recommendedZoom ? { zoom: step.recommendedZoom } : {}) }
        : current.focusRequest,
    });
  },
  exitGuidedTutorial: (options) => {
    const current = get();
    const snapshot = current.tutorialReturnSnapshot;
    const preserveRoute = options?.preserveRoute === true;
    const skipProjectRestore = options?.skipProjectRestore === true;
    const returnRoute = snapshot?.route ?? 'canvas';
    set({
      tutorialActive: false,
      tutorialStep: 0,
      tutorialReturnSnapshot: null,
      readOnly: false,
      ...(preserveRoute ? {} : { route: returnRoute }),
      phytorySnapshot: null,
      phytoryWorkspaceId: null,
      workItemConflicts: {},
      bindingEpoch: current.bindingEpoch + 1,
    });
    if (!skipProjectRestore && snapshot?.projectId) {
      const routeAtStart = get().route;
      void get().switchProject(snapshot.projectId).then(() => {
        if (!preserveRoute && returnRoute !== 'canvas' && get().route === routeAtStart) {
          set({ route: returnRoute });
        }
      });
      return;
    }
    if (!skipProjectRestore && snapshot?.source === 'corpus' && snapshot.corpusId && snapshot.corpusId !== 'guided-tutorial') {
      const restored = corpusGraph(snapshot.corpusId);
      set({
        source: 'corpus',
        projectId: null,
        projectName: null,
        projectTitleSource: null,
        projectTitleLocked: false,
        corpusId: snapshot.corpusId,
        readOnly: snapshot.readOnly ?? true,
        nodes: restored.nodes,
        edges: restored.edges,
        selectedId: null,
        selectedIds: [],
        selectedEdgeId: null,
        dirty: false,
        ...(preserveRoute ? {} : { route: returnRoute }),
      });
      return;
    }
    const empty = corpusGraph('empty');
    set({
      source: 'project',
      projectId: null,
      projectName: null,
      projectTitleSource: null,
      projectTitleLocked: false,
      corpusId: null,
      readOnly: false,
      nodes: empty.nodes,
      edges: empty.edges,
      selectedId: null,
      selectedIds: [],
      selectedEdgeId: null,
      dirty: false,
      ...(preserveRoute ? {} : { route: returnRoute }),
    });
  },
  deleteCanvas: async (projectId) => {
    try {
      const current = get();
      if (current.source === 'project' && current.projectId === projectId) {
        const next = current.projects.find((project) => project.id !== projectId && !project.archived);
        if (next !== undefined) {
          await get().switchProject(next.id);
        } else {
          openCorpusCanvas();
        }
      }
      await persistence.deleteWorkbenchProject(projectId);
      const projects = await persistence.listPersistedProjects().catch(() => get().projects);
      set({ projects });
      return true;
    } catch (error) {
      set({ saveError: `删除画布失败：${error instanceof Error ? error.message : String(error)}` });
      return false;
    }
  },
    };
  });

  function readLocalStorage(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function rememberCanvasView(state: WorkbenchState): void {
    if (state.ready && !state.readOnly && state.projectRecovery === null && state.source === 'project' && state.projectId) {
      canvasViews.remember(state.projectId, state);
    }
  }

  function writeUiSlice(state: WorkbenchState): void {
    // Keep the saved selection/view available for retry after an unavailable read.
    if (!canWriteGraph(state, 'persist').ok) return;
    rememberCanvasView(state);
    try {
      window.localStorage.setItem(UI_SLICE_KEY, serializeUiSlice({
        route: state.route,
        selectedId: state.selectedId,
        selectedIds: state.selectedIds,
        viewport: state.viewport,
        zoomTier: state.zoomTier,
        reading: state.reading,
      }));
    } catch {
      // private mode / quota: the session still works from the module store
    }
  }

  function writeBrowserReading(state: WorkbenchState): void {
    if (!state.ready || state.readOnly || restoringBrowserReading) return;
    const next = readingHistorySnapshot(state);
    try {
      syncReadingHistory(window.history, browserReadingSnapshot, next);
      browserReadingSnapshot = next;
    } catch {
      // A denied History API must not break the reading or localStorage fallback.
    }
  }

  function graphFromState(state: WorkbenchState): WorkbenchGraph {
    return {
      nodes: state.nodes,
      edges: state.edges,
      source: state.source ?? 'corpus',
      ...(state.projectId === null ? {} : { projectId: state.projectId }),
      ...(state.projectName === null ? {} : { projectName: state.projectName }),
      ...(state.corpusId === null ? {} : { corpusId: state.corpusId }),
    };
  }

  function sameGraph(state: WorkbenchState, snapshot: WorkbenchState): boolean {
    return state.source === snapshot.source && state.projectId === snapshot.projectId
      && state.nodes === snapshot.nodes && state.edges === snapshot.edges;
  }

  function installGraph(loaded: Awaited<ReturnType<typeof loadWorkbenchGraph>>, parsedSelection: {
    selectedId: string | null;
    selectedIds: string[];
  }, projects: ProjectMeta[] = []): void {
    const selection = uniqueIds(loaded.graph.nodes, parsedSelection.selectedIds);
    const primary = primaryOf(selection, parsedSelection.selectedId);
    loadedDecoded = loaded.decoded;
    coordinator.clearAllContentConflicts();
    const current = store.getState();
    store.setState({
      ready: true,
      readOnly: false,
      error: loaded.error,
      projectRecovery: loaded.recovery ?? null,
      saveError: null,
      source: loaded.graph.source,
      projectId: loaded.graph.projectId ?? null,
      projectName: loaded.graph.projectName ?? null,
      ...activeProjectTitleMeta(projects, loaded.graph.projectId ?? null),
      corpusId: loaded.graph.corpusId ?? null,
      hiddenWorkItemIds: readHiddenWorkItemIds(loaded.graph.projectId ?? null),
      phytorySnapshot: null,
      phytoryWorkspaceId: null,
      bindingEpoch: current.bindingEpoch + 1,
      workItemDeleteConfirm: null,
      workItemConflicts: {},
      promotionPrompt: null,
      triageCreatePromptOpen: false,
      projects,
      switchingProject: false,
      nodes: loaded.graph.nodes,
      edges: loaded.graph.edges,
      selectedIds: selection,
      selectedId: primary,
      selectedEdgeId: null,
      history: emptyHistory(),
      dirty: false,
      revision: 0,
      menu: null,
      focusRequest: null,
      sourceReader: null,
      sourceReaderMemory: {},
    });
  }

  function openCorpusSandbox(corpusId: string = DEFAULT_CORPUS): void {
    rememberCanvasView(store.getState());
    const graph = corpusGraph(corpusId);
    installGraph(
      {
        graph: { nodes: graph.nodes, edges: graph.edges, source: 'corpus', corpusId },
        decoded: null,
        error: null,
      },
      { selectedId: null, selectedIds: [] },
      store.getState().projects,
    );
  }

  /** The state with no canvas left: the deterministic corpus, same shape the
   *  first mount uses when nothing is persisted. */
  function openCorpusCanvas(): void {
    openCorpusSandbox(DEFAULT_CORPUS);
    void persistence.clearActiveProject();
  }

  async function adoptSharedGraph(before: WorkbenchState, remote: boolean): Promise<boolean> {
    const priorDecoded = loadedDecoded;
    const projects = await persistence.listPersistedProjects();
    const entry = projects.find(project => project.id === before.projectId);
    const loaded = before.projectId === null ? null : await persistence.loadProjectById(before.projectId, entry?.name);
    const submitted = priorDecoded ? decodeGraph(encodeProjectMutation(graphFromState(before), priorDecoded)) : null;
    const remoteGraphChanged = loaded !== null && (JSON.stringify(loaded.graph.nodes) !== JSON.stringify(submitted?.nodes ?? before.nodes)
      || JSON.stringify(loaded.graph.edges) !== JSON.stringify(submitted?.edges ?? before.edges));
    const current = store.getState();
    if (!sameGraph(current, before)) {
      if (!remote && priorDecoded && loaded?.decoded && current.dirty
        && current.source === 'project' && current.projectId === before.projectId) {
        // The user typed again during this acknowledgement. Rebase only the
        // changes since the submitted UI, so its own accepted edit is not a
        // conflict and unrelated remote changes never become local reversions.
        const merged = encodeSharedProjectMutation(graphFromState(current), submitted!, loaded.decoded.envelope);
        const next = decodeGraph(merged)!;
        loadedDecoded = loaded.decoded;
        store.setState({
          nodes: next.nodes,
          edges: next.edges,
          projects,
          dirty: true,
          history: remoteGraphChanged ? emptyHistory() : current.history,
        });
      }
      return false;
    }
    if (remote && (current.dirty || current.switchingProject)) return false;
    if (loaded === null || before.source !== 'project') {
      store.setState({ projects });
      return true;
    }
    if (remote && loaded.recovery === undefined
      && JSON.stringify(loaded.graph.nodes) === JSON.stringify(current.nodes)
      && JSON.stringify(loaded.graph.edges) === JSON.stringify(current.edges)) {
      store.setState({
        projects,
        projectName: entry?.name ?? current.projectName,
        ...activeProjectTitleMeta(projects, current.projectId),
        syncError: null,
      });
      return true;
    }
    loadedDecoded = loaded.decoded;
    const selectedIds = current.selectedIds.filter(id => loaded.graph.nodes.some(node => node.id === id));
    store.setState({
      projects,
      nodes: loaded.graph.nodes,
      edges: loaded.graph.edges,
      projectName: entry?.name ?? current.projectName,
      ...activeProjectTitleMeta(projects, current.projectId),
      error: loaded.error,
      projectRecovery: loaded.recovery ?? null,
      selectedIds,
      selectedId: selectedIds.includes(current.selectedId ?? '') ? current.selectedId : selectedIds[0] ?? null,
      selectedEdgeId: loaded.graph.edges.some(edge => edge.id === current.selectedEdgeId) ? current.selectedEdgeId : null,
      dirty: false,
      saveError: null,
      syncError: null,
      history: remote || remoteGraphChanged ? emptyHistory() : current.history,
    });
    return true;
  }

  function defaultCanApplySharedRead(): boolean {
    if (typeof document === 'undefined') return false;
    const shadowRoot = document.querySelector('[data-native-workbench]')?.shadowRoot ?? null;
    if (hasOpenModalDialog(shadowRoot)) return false;
    let active: Element | null = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return !active?.matches('input,textarea,[contenteditable="true"]');
  }

  const idleDom: WorkbenchStoreIdleDomAdapter = {
    canApplySharedRead: options.idleDom?.canApplySharedRead ?? defaultCanApplySharedRead,
  };

  function sharedReadCanApply(): boolean {
    const state = store.getState();
    if (!canWriteGraph(state, 'persist').ok || state.dirty) return false;
    return idleDom.canApplySharedRead();
  }

  function startSharedCanvasSynchronization(generation: number): void {
    if (typeof document === 'undefined' && !options.sharedCanvas) return;
    void sharedCanvas.enabled().then(enabled => {
      if (!enabled || !persistenceStarted || persistenceGeneration !== generation) return;
      const unsubShared = sharedCanvas.subscribe(() => {
        if (!persistenceStarted || persistenceGeneration !== generation || !sharedReadCanApply()) return;
        void coordinateGraphWrite(async () => {
          if (persistenceStarted && persistenceGeneration === generation && sharedReadCanApply()) {
            await adoptSharedGraph(store.getState(), true);
          }
        }).catch(error => store.setState({ syncError: error instanceof Error ? error.message : String(error) }));
      });
      persistenceDisposers.push(unsubShared);
      let polling = false;
      if (sharedSyncInterval !== null) clearInterval(sharedSyncInterval);
      sharedSyncInterval = setInterval(() => {
        if (!persistenceStarted || persistenceGeneration !== generation || polling || !sharedReadCanApply()) return;
        polling = true;
        void sharedCanvas.refresh(sharedReadCanApply)
          .then(() => {
            if (persistenceGeneration === generation) store.setState({ syncError: null });
          })
          .catch(error => {
            if (persistenceGeneration === generation) {
              store.setState({ syncError: error instanceof Error ? error.message : String(error) });
            }
          })
          .finally(() => { polling = false; });
      }, sharedSyncIntervalMs);
      unrefTimer(sharedSyncInterval);
    }).catch(error => {
      if (persistenceGeneration === generation) store.setState({ syncError: error instanceof Error ? error.message : String(error) });
    });
  }

  /** Preserve the unsaved graph before the user's explicit conflict recovery. */
  async function downloadDraftAndReadSharedCanvas(): Promise<void> {
    const before = store.getState();
    if (!sharedCanvas.active() || before.projectId === null) return;
    const graph = loadedDecoded ? encodeGraph(graphFromState(before), loadedDecoded)
      : { version: 1, state: { nodes: before.nodes, edges: before.edges } };
    const blob = new Blob([JSON.stringify({ schema_version: 1, project: { id: before.projectId, name: before.projectName }, graph }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `phytory-unsaved-canvas-${Date.now()}.json`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    await coordinateGraphWrite(async () => {
      const current = store.getState();
      if (!sameGraph(current, before)) throw new Error('下载后画布又有修改，请再次保存副本');
      await sharedCanvas.refresh(() => true);
      await adoptSharedGraph(before, false);
    });
  }

  async function saveActiveGraph(opts: { allowDuringSwitch?: boolean } = {}): Promise<void> {
    // Re-read after each write: a drag/edit during IndexedDB I/O stays dirty.
    for (;;) {
      const state = store.getState();
      const persistState = opts.allowDuringSwitch ? { ...state, switchingProject: false } : state;
      if (!state.dirty || !canWriteGraph(persistState, 'persist').ok) return;
      await persistence.saveWorkbenchGraph(graphFromState(state), loadedDecoded);
      if (sharedCanvas.active()) {
        if (await adoptSharedGraph(state, false)) return;
      } else if (sameGraph(store.getState(), state)) {
        store.setState({ dirty: false, saveError: null });
        return;
      }
      const current = store.getState();
      if (current.source !== state.source || current.projectId !== state.projectId) return;
    }
  }

  function subscribeCanvasProjectWrites(listener: (projectId: string) => void): () => void {
    canvasProjectWriteListeners.add(listener);
    return () => canvasProjectWriteListeners.delete(listener);
  }

  /** Durable mutation of one existing project. The transform is synchronous;
   * active state changes before the write completes, never from a stale snapshot
   * after an await. Inactive projects never become the active canvas. */
  function updateCanvasProject(
    projectId: string,
    transform: (graph: WorkbenchGraph) => WorkbenchGraph | null,
  ): Promise<boolean> {
    return coordinateGraphWrite(async () => {
      let snapshot: WorkbenchState | undefined;
      const currentBase = store.getState();
      const activeBase = currentBase.source === 'project' && currentBase.projectId === projectId;
      if (activeBase && !canWriteGraph(currentBase, 'graph-edit').ok) {
        return false;
      }
      const baseline = activeBase ? loadedDecoded : null;
      try {
        const written = await persistence.updatePersistedProject(projectId, (stored) => {
          const current = store.getState();
          const active = current.source === 'project' && current.projectId === projectId;
          if (active && !canWriteGraph(current, 'graph-edit').ok) return null;
          const next = transform(active ? graphFromState(current) : stored);
          if (next === null) return null;
          if (next.source !== 'project' || next.projectId !== projectId) throw new Error('画布更新不能改变所属项目');
          if (active) {
            store.setState({
              nodes: next.nodes,
              edges: next.edges,
              revision: current.revision + 1,
              dirty: true,
            });
            snapshot = store.getState();
          }
          return next;
        }, baseline);
        if (written && snapshot !== undefined) {
          if (sharedCanvas.active()) await adoptSharedGraph(snapshot, false);
          else if (sameGraph(store.getState(), snapshot)) store.setState({ dirty: false, saveError: null });
        }
        if (written) {
          for (const listener of canvasProjectWriteListeners) {
            try { listener(projectId); } catch { /* Observers do not own the write. */ }
          }
        }
        return written;
      } catch (error) {
        if (snapshot !== undefined && store.getState().projectId === projectId) {
          store.setState({ saveError: error instanceof Error ? error.message : String(error) });
        }
        throw error;
      }
    });
  }

  function flushGraphSave(): void {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const state = store.getState();
    if (!state.dirty || !canWriteGraph(state, 'persist').ok) return;
    void coordinateGraphWrite(() => saveActiveGraph())
      .catch((error: unknown) => {
        if (store.getState().source !== state.source || store.getState().projectId !== state.projectId) return;
        store.setState({
          saveError: error instanceof Error ? error.message : String(error),
        });
      });
  }

  /** Explicit Save waits for the same ordered writer as autosave. A rejected
   * IndexedDB write must not be acknowledged as a saved draft by the caller. */
  function persistActiveCanvas(): Promise<void> {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    return coordinateGraphWrite(() => saveActiveGraph());
  }

  function scheduleGraphSave(state: WorkbenchState): void {
    if (!state.dirty || !canWriteGraph(state, 'persist').ok) return;
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(flushGraphSave, saveDelayMs);
    unrefTimer(saveTimer);
  }

  /**
   * Hydrate once per instance. Fresh entry opens canvas; an explicit browser entry
   * restores its reader. The saved graph/selection/view follow independently.
   */
  function hydrate(): Promise<void> {
    if (hydration !== null) return hydration;
    hydration = coordinateGraphWrite(async () => {
      const shared = readOnlyGraphFromHash(window.location.hash);
      if (shared !== null) {
        loadedDecoded = null;
        coordinator.clearAllContentConflicts();
        store.setState((prev) => ({
          ready: true,
          readOnly: true,
          error: null,
          projectRecovery: null,
          saveError: null,
          source: 'share',
          projectId: null,
          projectName: '只读快照',
          projectTitleSource: null,
          projectTitleLocked: false,
          corpusId: null,
          projects: [],
          switchingProject: false,
          route: 'canvas',
          phytorySnapshot: null,
          phytoryWorkspaceId: null,
          workItemConflicts: {},
          bindingEpoch: prev.bindingEpoch + 1,
          nodes: shared.nodes,
          edges: shared.edges,
          selectedIds: [],
          selectedId: null,
          selectedEdgeId: null,
          viewport: { ...DEFAULT_VIEWPORT },
          zoomTier: 'work',
          restoredViewport: false,
          history: emptyHistory(),
          dirty: false,
          revision: 0,
          menu: null,
          focusRequest: null,
        }));
        return;
      }
      const parsed = parseUiSlice(readLocalStorage(UI_SLICE_KEY));
      const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      const entry = initialReadingHistory(window.history.state, parsed.slice, navigation?.type ?? 'navigate');
      const restoredSessionWs = entry.route === 'session' ? readPersistedSessionModeWorkspace() : null;
      store.setState({
        ...entry,
        sessionModeSessionId: entry.reading.session?.id ?? null,
        ...(entry.route === 'session'
          ? {
              sessionModeWorkspaceId: restoredSessionWs,
              sidebarWorkspaceFilter: restoredSessionWs ?? '',
            }
          : {}),
        selectedIds: [],
        selectedId: null,
        viewport: parsed.slice.viewport,
        zoomTier: computeNextZoomTier(parsed.slice.zoomTier, parsed.slice.viewport.zoom),
        restoredViewport: parsed.restoredViewport,
      });
      const [, , onboardingResult] = await Promise.allSettled([
        hydrateSessionAssociationsFromHost(),
        hydrateCanvasWorkspaceBindingsFromHost(),
        hydrateWorkspaceOnboardingFromHost(),
      ]);
      const hydratedDefaultWs = onboardingResult.status === 'fulfilled'
        ? normalizeOptionalId(onboardingResult.value.defaultWorkspaceId)
        : normalizeOptionalId(getDefaultWorkspaceId());
      const applyHydratedDefaultWorkspaceScope = (
        items: ReadonlyArray<{ workspaceId: string }> | null,
      ): void => {
        if (workspaceScopeExplicitlySet || store.getState().sidebarWorkspaceFilter !== '') return;
        const resolvedId = items !== null
          ? normalizeOptionalId(resolveAvailableDefaultWorkspaceId(items).workspaceId)
          : hydratedDefaultWs;
        if (!resolvedId) return;
        store.setState((state) => (
          state.sidebarWorkspaceFilter !== ''
            ? state
            : {
                sidebarWorkspaceFilter: resolvedId,
                sessionModeWorkspaceId: resolvedId,
              }
        ));
        const updated = store.getState();
        defaultPresentationModeStore.reconcileContext({
          route: updated.route,
          workspaceId: updated.sessionModeWorkspaceId,
        });
      };
      if (hydratedDefaultWs && !workspaceScopeExplicitlySet && store.getState().sidebarWorkspaceFilter === '') {
        if (hasMaterialsHostBridge()) {
          const wsState = readHostWorkspacesState(defaultMaterialsHost);
          if (wsState?.phase === 'ready') {
            applyHydratedDefaultWorkspaceScope(wsState.items);
          } else if (wsState?.phase === 'loading') {
            let settled = false;
            let unsubscribe: (() => void) | undefined;
            const finishIfReady = () => {
              if (settled) return;
              if (workspaceScopeExplicitlySet || store.getState().sidebarWorkspaceFilter !== '') {
                settled = true;
                unsubscribe?.();
                if (hydrateWorkspaceUnsub === unsubscribe) hydrateWorkspaceUnsub = null;
                return;
              }
              const latest = readHostWorkspacesState(defaultMaterialsHost);
              if (!latest || latest.phase === 'error' || latest.phase === 'unavailable') {
                settled = true;
                unsubscribe?.();
                if (hydrateWorkspaceUnsub === unsubscribe) hydrateWorkspaceUnsub = null;
                return;
              }
              if (latest.phase === 'ready') {
                settled = true;
                unsubscribe?.();
                if (hydrateWorkspaceUnsub === unsubscribe) hydrateWorkspaceUnsub = null;
                applyHydratedDefaultWorkspaceScope(latest.items);
              }
            };
            const rawUnsub = defaultMaterialsHost.subscribeWorkspaces(finishIfReady);
            unsubscribe = typeof rawUnsub === 'function' ? rawUnsub : undefined;
            if (unsubscribe) {
              hydrateWorkspaceUnsub?.();
              hydrateWorkspaceUnsub = unsubscribe;
            }
            if (settled) {
              unsubscribe?.();
            } else {
              finishIfReady();
            }
          }
        } else {
          applyHydratedDefaultWorkspaceScope(null);
        }
      }
      try {
        const [loaded, projects] = await Promise.all([
          persistence.loadWorkbenchGraph(),
          persistence.listPersistedProjects().catch(() => []),
        ]);
        const view = loaded.graph.projectId ? canvasViews.restore(loaded.graph.projectId, loaded.graph.nodes) : null;
        if (view) {
          store.setState({
            viewport: view.viewport,
            zoomTier: computeNextZoomTier(view.zoomTier ?? parsed.slice.zoomTier, view.viewport.zoom),
            restoredViewport: view.restoredViewport,
          });
        }
        installGraph(loaded, view ?? parsed.slice, projects);
      } catch (error) {
        installGraph({
          graph: { nodes: [], edges: [], source: 'project' },
          decoded: null,
          recovery: 'unreadable',
          error: error instanceof Error ? error.message : String(error),
        }, { selectedId: null, selectedIds: [] }, []);
      }
    });
    return hydration;
  }

  /** Retry the unavailable identity; never resolve it to a newer catalog choice. */
  async function retryProject(): Promise<boolean> {
    const state = store.getState();
    if (state.projectRecovery === null || state.switchingProject) return false;
    const parsed = parseUiSlice(readLocalStorage(UI_SLICE_KEY));
    store.setState({ switchingProject: true });
    return coordinateGraphWrite(async () => {
      try {
        const loaded = state.projectId === null
          ? await persistence.loadWorkbenchGraph()
          : await persistence.loadProjectById(state.projectId, state.projectName ?? undefined);
        const projects = await persistence.listPersistedProjects();
        const view = loaded.graph.projectId ? canvasViews.restore(loaded.graph.projectId, loaded.graph.nodes) : null;
        const nextViewport = view?.viewport ?? parsed.slice.viewport;
        store.setState({
          viewport: nextViewport,
          zoomTier: computeNextZoomTier(view?.zoomTier ?? parsed.slice.zoomTier, nextViewport.zoom),
          restoredViewport: view?.restoredViewport ?? parsed.restoredViewport,
        });
        installGraph(loaded, view ?? parsed.slice, projects);
        return loaded.recovery === undefined;
      } catch (error) {
        store.setState({ switchingProject: false, error: error instanceof Error ? error.message : String(error) });
        return false;
      }
    });
  }

  function stopPersistence(): void {
    persistenceGeneration += 1;
    persistenceStarted = false;
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (sharedSyncInterval !== null) {
      clearInterval(sharedSyncInterval);
      sharedSyncInterval = null;
    }
    for (const disposeFn of persistenceDisposers) {
      try { disposeFn(); } catch { /* ignore listener cleanup errors */ }
    }
    persistenceDisposers = [];
    coordinator.stop();
  }

  /** One subscription per instance, independent of panel/route mounts (Q12=A, Q19=A). */
  function startPersistence(): void {
    if (persistenceStarted) return;
    persistenceStarted = true;
    persistenceGeneration += 1;
    const generation = persistenceGeneration;
    startSharedCanvasSynchronization(generation);
    coordinator.start();
    if (typeof window !== 'undefined') {
      writeBrowserReading(store.getState());
    }
    const unsubStore = store.subscribe((state, previous) => {
      if (
        state.route !== previous.route ||
        state.selectedId !== previous.selectedId ||
        state.selectedIds !== previous.selectedIds ||
        state.viewport !== previous.viewport ||
        state.zoomTier !== previous.zoomTier ||
        state.reading !== previous.reading
      ) {
        writeUiSlice(state);
      }
      if (state.ready !== previous.ready || state.route !== previous.route || state.reading !== previous.reading) {
        writeBrowserReading(state);
      }
      if (state.nodes !== previous.nodes || state.edges !== previous.edges) {
        scheduleGraphSave(state);
      }
    });
    persistenceDisposers.push(unsubStore);
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      const onPopstate = (event: PopStateEvent) => {
        const current = store.getState();
        if (current.readOnly) return;
        const restored = restoreReadingHistory(event.state, current.readingRestore);
        if (restored === null) return;
        restoringBrowserReading = true;
        browserReadingSnapshot = readingHistorySnapshot(restored);
        try {
          store.setState({
            ...restored,
            ...(restored.reading.session !== undefined ? { sessionModeSessionId: restored.reading.session.id } : {}),
          });
        } finally {
          restoringBrowserReading = false;
        }
      };
      const onVisibilityChange = () => {
        if (document.visibilityState === 'hidden') flushGraphSave();
      };
      window.addEventListener('popstate', onPopstate);
      window.addEventListener('pagehide', flushGraphSave);
      document.addEventListener('visibilitychange', onVisibilityChange);
      persistenceDisposers.push(
        () => window.removeEventListener('popstate', onPopstate),
        () => window.removeEventListener('pagehide', flushGraphSave),
        () => document.removeEventListener('visibilitychange', onVisibilityChange),
      );
    }
  }

  // Instantiate the route-independent Workspace Binding & Projection Coordinator for this store instance
  coordinator = createWorkspaceBindingCoordinator({
    store: {
      getState: () => store.getState(),
      setState: (partial) => store.setState(partial as Parameters<typeof store.setState>[0]),
      subscribe: (listener) => store.subscribe((state, prev) => listener(state, prev)),
    },
    projectionToken: projectionAuthority.token,
    updateCanvasProject,
    deps: options.coordinator,
  });

  const pristineInitialState: WorkbenchState = { ...store.getInitialState() };

  function resetInstanceState(): void {
    clearAllToastEntries();
    stopPersistence();
    coordinator.reset();
    hydration = null;
    workspaceScopeExplicitlySet = false;
    hydrateWorkspaceUnsub?.();
    hydrateWorkspaceUnsub = null;
    loadedDecoded = null;
    sessionIdsInFlight.clear();
    browserReadingSnapshot = null;
    restoringBrowserReading = false;
    canvasProjectWriteListeners.clear();
    graphWrite = Promise.resolve();
  }

  return {
    store,
    persistence,
    coordinator,
    hydrate,
    retryProject,
    startPersistence,
    stopPersistence,
    persistActiveCanvas,
    updateCanvasProject,
    coordinateGraphWrite,
    subscribeCanvasProjectWrites,
    openCorpusSandbox,
    downloadDraftAndReadSharedCanvas,
    rememberCardSize,
    placeCanvasNodes: placeNodes,
    reset: (overrides?: Partial<WorkbenchState>) => {
      resetInstanceState();
      const currentInitial = store.getInitialState() as unknown as Record<string, unknown>;
      const pristineRecord = pristineInitialState as unknown as Record<string, unknown>;
      for (const key of Object.keys(currentInitial)) {
        if (!(key in pristineRecord)) delete currentInitial[key];
      }
      Object.assign(currentInitial, pristineInitialState);
      store.setState(pristineInitialState, true);
      if (overrides) {
        store.setState(overrides);
        const current = store.getState();
        defaultPresentationModeStore.reconcileContext({
          route: current.route,
          workspaceId: current.sessionModeWorkspaceId,
        });
      } else {
        defaultPresentationModeStore.reset();
      }
    },
    dispose: () => {
      resetInstanceState();
      coordinator.dispose();
    },
  };
}

export type WorkbenchStoreInstance = ReturnType<typeof createWorkbenchStore>;

export const defaultWorkbench = createWorkbenchStore();
export const useWorkbench = defaultWorkbench.store;
export const defaultWorkspaceBindingCoordinator = defaultWorkbench.coordinator;

export function rememberCanvasCardSize(data: WorkbenchNodeData, size: CardSize): void {
  defaultWorkbench.rememberCardSize(data, size);
}

/** #108 uses the same measured, incremental placement as native request creation. */
export function placeCanvasNodes(nodes: WorkbenchNode[], edges: WorkbenchEdge[], newIds: string[]): WorkbenchNode[] {
  return defaultWorkbench.placeCanvasNodes(nodes, edges, newIds);
}

export function openCorpusSandbox(corpusId: string = DEFAULT_CORPUS): void {
  defaultWorkbench.openCorpusSandbox(corpusId);
}

/** Hydrate once per page. Fresh entry opens canvas; an explicit browser entry
 * restores its reader. The saved graph/selection/view follow independently. */
export function hydrateWorkbench(): Promise<void> {
  return defaultWorkbench.hydrate();
}

/** Retry the unavailable identity; never resolve it to a newer catalog choice. */
export function retryWorkbenchProject(): Promise<boolean> {
  return defaultWorkbench.retryProject();
}

/** Preserve the unsaved graph before the user's explicit conflict recovery. */
export function downloadDraftAndReadSharedCanvas(): Promise<void> {
  return defaultWorkbench.downloadDraftAndReadSharedCanvas();
}

/** Observe committed named-canvas mutations, including inactive projects. */
export function subscribeCanvasProjectWrites(listener: (projectId: string) => void): () => void {
  return defaultWorkbench.subscribeCanvasProjectWrites(listener);
}

/** Durable mutation of one existing project. */
export function updateCanvasProject(
  projectId: string,
  transform: (graph: WorkbenchGraph) => WorkbenchGraph | null,
): Promise<boolean> {
  return defaultWorkbench.updateCanvasProject(projectId, transform);
}

/** Explicit Save waits for the same ordered writer as autosave. */
export function persistActiveCanvas(): Promise<void> {
  return defaultWorkbench.persistActiveCanvas();
}

/** Reset the default workbench singleton and dispose all timers/subscriptions. */
export function resetWorkbenchStore(overrides?: Partial<WorkbenchState>): void {
  defaultWorkbench.reset(overrides);
}

/** One subscription per page, independent of panel mounts. */
export function startWorkbenchPersistence(): void {
  defaultWorkbench.startPersistence();
}

export { canRedo, canUndo };
export { canWriteGraph, isCanvasGraphWritable, isRecordPresentationActive } from './lib/canvas-graph-transaction.ts';
export type {
  GraphTransactionPatch,
  GraphTransactionRecipe,
  GraphWriteDecision,
  GraphWriteExpectation,
  GraphWriteIntent,
  GraphWriteLockState,
  GraphWriteRejectionReason,
  GraphWriteResult,
} from './lib/canvas-graph-transaction.ts';
