import { create } from 'zustand';
import type { ResearchLocatorNavigation } from './lib/research-evidence-locator.ts';
import type { VerificationVisit } from './lib/verification-sources.ts';
import { assignUnassignedChatDraft, chatDraftKey, queueChatHandoff } from './lib/chat-drafts.ts';
import {
  DEFAULT_VIEWPORT,
  UI_SLICE_KEY,
  parseUiSlice,
  parseReading,
  serializeUiSlice,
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
  canConnect,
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
  type DecodedGraph,
  type WorkbenchEdge,
  type WorkbenchGraph,
  type WorkbenchNode,
  type ProjectMeta,
  type WorkbenchNodeData,
} from './lib/model.ts';
import { draftWireRejectionReason, isDraftContextEdge, runDraftWireSync } from './lib/draft-wire-sync.ts';
import {
  clearActiveProject,
  createWorkbenchProject,
  deleteWorkbenchProject,
  listPersistedProjects,
  loadProjectById,
  loadWorkbenchGraph,
  renameWorkbenchProject,
  saveWorkbenchGraph,
  setActiveProject,
  setWorkbenchProjectArchived,
  updatePersistedProject,
  encodeProjectMutation,
  encodeSharedProjectMutation,
} from './lib/graph-storage.ts';
import {
  loadSettings,
  normalizeAgentModel,
  saveAgentModel,
  saveAgentRole,
  saveLocale,
  savePaper,
  savePresentation,
  saveTutorialDone,
  type AgentRoleChoice,
  type WorkbenchLocale,
} from './lib/settings.ts';
import { DEFAULT_CORPUS, corpusGraph } from './lib/corpus.ts';
import { readSessionLog, type HostSession } from './lib/host-bridge.ts';
import { parseSessionJsonl } from './lib/session-turns.ts';
import { readOnlyGraphFromHash } from './lib/readonly-link.ts';
import type { RunLedgerHandoff } from './lib/runs/handoff.ts';
import { CanvasViewHistory } from './lib/canvas-view.ts';
import { acquireOpportunityDeletion, hasLiveOpportunity, isManagedControlTask, planOpportunityNodeStops, requestOpportunityStop, validateOpportunityStop } from './lib/opportunity-stop-intent.ts';
import {
  buildSafeStoppedSnapshot,
  formatBoundaryDeleteStoppedToastText,
  formatOrdinaryDeleteToastText,
  planCanvasNodeDeletion,
  revertQueuedGraphForDeletedParents,
  type DeleteBoundaryConfirm,
} from './lib/canvas-delete-protection.ts';
import { listCanvasExecutions } from './lib/canvas-execution-store.ts';
import { sharedCanvasActive, sharedCanvasEnabled, refreshSharedCanvases, registerDirtyDraftFlusher, subscribeSharedCanvases } from './lib/shared-canvas-client.ts';
import { hydrateDomainExtensionsFromHost } from './lib/domain-extensions.ts';
import { hydrateSessionAssociationsFromHost } from './lib/session-associations.ts';
import { hydrateCanvasWorkspaceBindingsFromHost } from './lib/canvas-workspace-selection.ts';

// Module-level on purpose: dsh unmounts the workbench panel when the user
// switches to the chat. The store outlives the mount, so selection, route,
// viewport and the graph survive without a keep-alive host slot.
// IndexedDB/localStorage cover a full page reload.

const GRAPH_SAVE_DELAY_MS = 300;
const canvasViews = new CanvasViewHistory();
// Measurements follow rendered data and never enter the persisted graph.
const cardSizes = new WeakMap<WorkbenchNodeData, CardSize>();

export function rememberCanvasCardSize(data: WorkbenchNodeData, size: CardSize): void {
  if (size.width > 0 && size.height > 0) cardSizes.set(data, size);
}

/** #108 uses the same measured, incremental placement as native request creation. */
export function placeCanvasNodes(nodes: WorkbenchNode[], edges: WorkbenchEdge[], newIds: string[]): WorkbenchNode[] {
  return placeNewNodes(nodes, edges, newIds, cardSizes);
}

export interface MenuState {
  kind: 'node' | 'pane';
  x: number;
  y: number;
  nodeId: string | null;
}

export interface PdfHighlightTarget {
  entryId?: string;
  page: number;
  rects?: Array<{ x: number; y: number; w: number; h: number }>;
  fileVersion?: string;
  filename?: string;
  image?: string;
}

export interface FocusRequest {
  id: string;
  nonce: number;
  savedEvidence?: true;
  draftInput?: true;
  researchLocator?: ResearchLocatorNavigation;
  verificationVisit?: VerificationVisit;
  pdfHighlight?: PdfHighlightTarget;
}

/** A transient "show this record in the evidence index" request. It is never
 *  persisted and clears itself once the index has scrolled to the row. */
export interface EvidenceFocusRequest {
  projectId: string | null;
  recordId: string;
  nonce: number;
}

/** A transient request to open one hypothesis in the read-only ledger. */
export interface HypothesisFocusRequest {
  id: string;
  nonce: number;
}

/** A transient request to open one run in the read-only runs surface. */
export interface RunFocusRequest {
  token: string;
  nonce: number;
}

/** The selection → ledger handoff plus the nonce that makes a repeat request
 *  observable. It carries ids only: no filesystem path and no re-derived
 *  judgement. The ledger must name `revision` even when it no longer has it. */
export interface RunLedgerHandoffRequest extends RunLedgerHandoff {
  nonce: number;
}

/** Open the ledger list filtered to one pair when a resolver is ambiguous. */
export interface HypothesisPairFocus {
  srcType: string;
  srcId: string;
  dstType: string;
  dstId: string;
  condition: string | null;
  nonce: number;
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
  corpusId: string | null;
  projects: ProjectMeta[];
  switchingProject: boolean;
  agentModel: string;
  agentRole: AgentRoleChoice | null;
  presentation: boolean;
  /** The single evidence node shown by the optional presentation card. */
  presentationRecordId: string | null;
  tutorialDone: boolean;
  paper: 'plain' | 'grid';
  locale: WorkbenchLocale;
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
  reading: WorkbenchReading;
  readingRestore: number;
  rememberReading: (reading: WorkbenchReading) => void;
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
  focusRequest: FocusRequest | null;
  /** Monotonic marker so a focus request survives a route remount without
   *  firing again, and a new request always gets a higher nonce. */
  focusHandledNonce: number;
  /** Per-session answer probe: how many turns the session log holds and how
   *  many are already on the canvas. A delivered draft reads this to tell
   *  "waiting for dsh" apart from "answered, not imported". */
  sessionProbe: Record<string, { turns: number; imported: number; at: number }>;
  evidenceFocus: EvidenceFocusRequest | null;
  hypothesisFocus: HypothesisFocusRequest | null;
  hypothesisPairFocus: HypothesisPairFocus | null;
  runHandoff: RunLedgerHandoffRequest | null;
  runFocus: RunFocusRequest | null;
  menu: MenuState | null;

  setRoute: (route: WorkbenchRoute) => void;
  focusEvidence: (recordId: string, projectId?: string | null) => void;
  clearEvidenceFocus: () => void;
  openHypothesis: (id: string) => void;
  clearHypothesisFocus: () => void;
  focusHypothesisPair: (pair: Omit<HypothesisPairFocus, 'nonce'>) => void;
  clearHypothesisPairFocus: () => void;
  openRunLedger: (handoff: RunLedgerHandoff) => void;
  clearRunHandoff: () => void;
  focusRun: (token: string) => void;
  clearRunFocus: () => void;
  select: (id: string | null, additive?: boolean) => void;
  setSelection: (ids: string[], primary?: string | null) => void;
  selectEdge: (id: string | null) => void;
  clearSelection: () => void;
  setViewport: (viewport: WorkbenchViewport) => void;
  requestFit: () => void;
  focusNode: (id: string, options?: { savedEvidence?: boolean; draftInput?: boolean; researchLocator?: ResearchLocatorNavigation; verificationVisit?: VerificationVisit; pdfHighlight?: PdfHighlightTarget }) => void;
  markFocusHandled: (nonce: number) => void;
  openMenu: (kind: 'node' | 'pane', x: number, y: number, nodeId?: string | null) => void;
  closeMenu: () => void;

  record: () => void;
  moveNode: (id: string, position: { x: number; y: number }) => void;
  resizeNode: (id: string, width: number, height: number) => void;
  toggleCollapse: (id: string) => void;
  setArchived: (ids: string[], archived: boolean) => void;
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
  createCanvas: (name?: string) => Promise<string | null>;
  renameCanvas: (projectId: string, name: string) => Promise<boolean>;
  /** Hide or restore a canvas; hiding the open one first leaves it. */
  archiveCanvas: (projectId: string, archived?: boolean) => Promise<boolean>;
  deleteCanvas: (projectId: string) => Promise<boolean>;
  setAgentModel: (model: string) => void;
  setAgentRole: (role: AgentRoleChoice | null) => void;
  setPresentation: (on: boolean) => void;
  startPresentation: (nodeId: string) => void;
  stopPresentation: () => void;
  setTutorialDone: (done: boolean) => void;
  setPaper: (paper: 'plain' | 'grid') => void;
  setLocale: (locale: WorkbenchLocale) => void;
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
  importSessionTurns: (sessionId: string, turns: SessionTurn[]) => ImportedTurns;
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

let loadedDecoded: DecodedGraph | null = null;
/** One probe per session at a time; a canvas can hold several pending nodes. */
const sessionIdsInFlight = new Set<string>();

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
const toastTimers = new Map<string, ToastTimerEntry>();

function clearToastEntry(id: string): void {
  const entry = toastTimers.get(id);
  if (entry?.timer !== null && entry?.timer !== undefined) globalThis.clearTimeout(entry.timer);
  toastTimers.delete(id);
}

function clearAllToastEntries(): void {
  for (const id of [...toastTimers.keys()]) clearToastEntry(id);
}

function uniqueIds(nodes: WorkbenchNode[], ids: string[]): string[] {
  const known = new Set(nodes.map((node) => node.id));
  return [...new Set(ids)].filter((id) => known.has(id));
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
    .map((edge) => `${edge.source}->${edge.target}`));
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

/** History may change layout, but cannot erase source-task ownership or captures. */
function preserveControlHistory(state: WorkbenchState, restore: Snapshot): Snapshot {
  if (state.source !== 'project' || !state.projectId) return restore;
  const receipts = globalThis.localStorage ? listCanvasExecutions().filter(execution =>
    execution.projectId === state.projectId && ['research-opportunity.v1', 'research-consultation.v1'].includes(execution.task?.protocol ?? '')) : [];
  const owners = new Map(state.nodes.filter(node => {
    const execution = node.data.canvasExecution;
    const recorded = receipts.some(receipt => receipt.nodeId === node.id && (!execution || receipt.attemptId === execution.attemptId));
    return ['research-opportunity.v1', 'research-consultation.v1'].includes(execution?.task?.protocol ?? '')
      || Boolean(node.data.researchOpportunity || node.data.researchConsultation)
      || recorded || hasLiveOpportunity(state.projectId!, [node.id]);
  }).map(node => [node.id, node]));
  const currentIds = new Set(state.nodes.map(node => node.id));
  // A history snapshot is not authority to resurrect an explicitly removed
  // source owner or capture after its native task has been stopped.
  const restoredNodes = restore.nodes.filter(node => currentIds.has(node.id) || (
    !node.data.researchOpportunity && !node.data.researchConsultation
    && !['research-opportunity.v1', 'research-consultation.v1'].includes(node.data.canvasExecution?.task?.protocol ?? '')
    && !receipts.some(receipt => receipt.nodeId === node.id)));
  const removed = new Set(restore.nodes.filter(node => !restoredNodes.includes(node)).map(node => node.id));
  const restoredIds = new Set(restoredNodes.map(node => node.id));
  const nodes = restoredNodes.map(node => {
    const owner = owners.get(node.id);
    if (!owner) return node;
    const current = owner.data;
    return { ...node, data: { ...node.data, questionDraft: current.questionDraft, canvasExecution: current.canvasExecution,
      researchOpportunity: current.researchOpportunity, researchOpportunityIds: current.researchOpportunityIds,
      researchConsultation: current.researchConsultation, consultationNodeId: current.consultationNodeId,
      researchPending: current.researchPending, researchDelivery: current.researchDelivery, researchSessionId: current.researchSessionId } };
  });
  const added = new Set<string>();
  for (const owner of owners.values()) if (!restoredIds.has(owner.id)) { nodes.push(owner); added.add(owner.id); }
  const ids = new Set(nodes.map(node => node.id));
  const edges = restore.edges.filter(edge => !removed.has(edge.source) && !removed.has(edge.target));
  const edgeIds = new Set(edges.map(edge => edge.id));
  for (const edge of state.edges) {
    if ((added.has(edge.source) || added.has(edge.target)) && ids.has(edge.source) && ids.has(edge.target) && !edgeIds.has(edge.id)) {
      edges.push(edge); edgeIds.add(edge.id);
    }
  }
  return { nodes, edges };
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
    menu: state.menu?.nodeId !== null && state.menu?.nodeId !== undefined && targets.has(state.menu.nodeId) ? null : state.menu,
  };
}

export const useWorkbench = create<WorkbenchState>()((set, get) => ({
  ready: false,
  error: null,
  projectRecovery: null,
  saveError: null,
  syncError: null,
  source: null,
  readOnly: false,
  projectId: null,
  projectName: null,
  corpusId: null,
  projects: [],
  switchingProject: false,
  ...(() => {
    const settings = loadSettings();
    return {
      agentModel: settings.agentModel,
      agentRole: settings.agentRole,
      presentation: settings.presentation,
      presentationRecordId: null,
      tutorialDone: settings.tutorialDone,
      paper: settings.paper,
      locale: settings.locale,
      chatPrompts: {},
      chatDrafts: {},
      toasts: [],
      confirmRequest: null,
      deleteBoundaryConfirm: null,
    };
  })(),
  route: 'canvas',
  reading: {},
  readingRestore: 0,
  rememberReading: (reading) => set((state) => {
    const next = parseReading({ ...state.reading, ...reading });
    return JSON.stringify(next) === JSON.stringify(state.reading) ? state : { reading: next };
  }),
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
  focusRequest: null,
  focusHandledNonce: 0,
  sessionProbe: {},
  evidenceFocus: null,
  hypothesisFocus: null,
  hypothesisPairFocus: null,
  runHandoff: null,
  runFocus: null,
  menu: null,

  setRoute: (route) => set({ route }),
  focusEvidence: (recordId, projectId = null) => set((state) => ({
    route: 'evidence',
    menu: null,
    evidenceFocus: { recordId, projectId, nonce: (state.evidenceFocus?.nonce ?? 0) + 1 },
  })),
  clearEvidenceFocus: () => set({ evidenceFocus: null }),
  openHypothesis: (id) => set((state) => ({
    route: 'hypotheses',
    reading: parseReading({ ...state.reading, hypotheses: { ...state.reading.hypotheses, id, revision: null, revisionUnrecorded: false } }),
    menu: null,
    hypothesisFocus: { id, nonce: (state.hypothesisFocus?.nonce ?? 0) + 1 },
  })),
  clearHypothesisFocus: () => set({ hypothesisFocus: null }),
  focusHypothesisPair: (pair) => set((state) => ({
    route: 'hypotheses',
    menu: null,
    hypothesisPairFocus: { ...pair, nonce: (state.hypothesisPairFocus?.nonce ?? 0) + 1 },
  })),
  clearHypothesisPairFocus: () => set({ hypothesisPairFocus: null }),
  openRunLedger: (handoff) => set((state) => ({
    route: 'hypotheses',
    reading: parseReading({
      ...state.reading,
      hypotheses: { ...state.reading.hypotheses, id: handoff.hypothesisId, revision: handoff.revision, revisionUnrecorded: handoff.revision === null },
    }),
    menu: null,
    runHandoff: {
      ...handoff,
      nonce: (state.runHandoff?.nonce ?? 0) + 1,
    },
  })),
  clearRunHandoff: () => set({ runHandoff: null }),
  focusRun: (token) => set((state) => ({
    route: 'runs',
    reading: parseReading({ ...state.reading, runs: { root: state.reading.runs?.root ?? '', locator: token } }),
    menu: null,
    runFocus: { token, nonce: (state.runFocus?.nonce ?? 0) + 1 },
  })),
  clearRunFocus: () => set({ runFocus: null }),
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
  requestFit: () => set((state) => ({ fitRequest: state.fitRequest + 1 })),
  focusNode: (id, options) => set((state) => {
    if (!state.nodes.some((node) => node.id === id)) return {};
    return {
      selectedIds: [id],
      selectedId: id,
      selectedEdgeId: null,
      focusRequest: { id, nonce: nextFocusNonce(state), ...(options?.savedEvidence ? { savedEvidence: true } : {}),
        ...(options?.draftInput ? { draftInput: true } : {}),
        ...(options?.researchLocator ? { researchLocator: options.researchLocator } : {}),
        ...(options?.verificationVisit ? { verificationVisit: options.verificationVisit } : {}),
        ...(options?.pdfHighlight ? { pdfHighlight: options.pdfHighlight } : {}) },
    };
  }),
  markFocusHandled: (nonce) => set((state) => (
    nonce > state.focusHandledNonce ? { focusHandledNonce: nonce } : {}
  )),
  openMenu: (kind, x, y, nodeId = null) => set({ menu: { kind, x, y, nodeId } }),
  closeMenu: () => set({ menu: null }),

  record: () => set((state) => ({
    history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
  })),

  moveNode: (id, position) => set((state) => {
    const node = state.nodes.find((candidate) => candidate.id === id);
    if (node === undefined) return {};
    if (isFrameNode(node) && node.data.frameCarry) {
      const selected = new Set(state.selectedIds);
      const members = frameMembers(node, state.nodes).filter((member) => !selected.has(member.id));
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
        revision: state.revision + 1,
        dirty: true,
      };
    }
    return {
      nodes: state.nodes.map((candidate) =>
        candidate.id === id ? { ...candidate, position } : candidate),
      revision: state.revision + 1,
      dirty: true,
    };
  }),
  resizeNode: (id, width, height) => set((state) => ({
    nodes: state.nodes.map((node) => node.id === id
      ? { ...node, width: Math.max(1, width), height: Math.max(1, height) }
      : node),
    revision: state.revision + 1,
    dirty: true,
  })),
  toggleCollapse: (id) => {
    const state = get();
    const node = state.nodes.find((candidate) => candidate.id === id);
    if (node === undefined) return;
    set({
      history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
      nodes: state.nodes.map((candidate) => candidate.id === id
        ? { ...candidate, data: { ...candidate.data, isCollapsed: !candidate.data.isCollapsed } }
        : candidate),
      revision: state.revision + 1,
      dirty: true,
    });
  },
  setArchived: (ids, archived) => {
    const state = get();
    const targets = new Set(uniqueIds(state.nodes, ids));
    if (targets.size === 0) return;
    set({
      history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
      nodes: state.nodes.map((node) => targets.has(node.id)
        ? { ...node, data: { ...node.data, archived } }
        : node),
      revision: state.revision + 1,
      dirty: true,
    });
  },
  updateNodeData: (id, patch, record = true) => {
    const state = get();
    if (!state.nodes.some((node) => node.id === id)) return;
    const nodes = state.nodes.map((node) => node.id === id
      ? { ...node, data: { ...node.data, ...patch } }
      : node);
    set({
      ...(record
        ? { history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }) }
        : {}),
      nodes,
      edges: [...state.edges, ...lineageEdgesFor(nodes, state.edges)],
      revision: state.revision + 1,
      dirty: true,
    });
  },
  setNodeKind: (id, kind) => {
    const state = get();
    if (!state.nodes.some((node) => node.id === id)) return;
    set({
      history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
      nodes: state.nodes.map((node) => node.id === id
        ? { ...node, data: { ...node.data, kind } }
        : node),
      revision: state.revision + 1,
      dirty: true,
    });
  },
  deleteNodes: (ids) => {
    if (get().readOnly) return;
    const state = get();
    const targets = new Set(uniqueIds(state.nodes, ids));
    if (targets.size === 0) return;
    const receipts = globalThis.localStorage ? listCanvasExecutions() : [];
    try {
      if (state.projectId) {
        const plan = planOpportunityNodeStops(
          state.projectId,
          state.nodes.filter(node => targets.has(node.id))
            .map(node => ({ nodeId: node.id, execution: node.data.canvasExecution })),
          receipts,
        );
        validateOpportunityStop(state.projectId, plan.targets);
      }
    } catch (error) {
      get().notify('error', `删除前未能核对研究任务：${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    const deletionPlan = planCanvasNodeDeletion({
      projectId: state.projectId,
      nodes: state.nodes,
      targetIds: [...targets],
      receipts,
      hasLiveOpportunityForNode: (nodeId) => Boolean(state.projectId && hasLiveOpportunity(state.projectId, [nodeId])),
    });
    if (deletionPlan === null) return;
    if (deletionPlan.kind === 'boundary') {
      if (state.deleteBoundaryConfirm?.stopping) return;
      set({ deleteBoundaryConfirm: deletionPlan.confirm });
      return;
    }
    set(removeNodes(state, new Set(deletionPlan.nodeIds)));
    get().notify('info', formatOrdinaryDeleteToastText({ nodeCount: deletionPlan.nodeIds.length, edgeCount: 0 }), {
      undoable: true,
    });
  },
  cancelDeleteBoundary: () => {
    const pending = get().deleteBoundaryConfirm;
    if (pending === null || pending.stopping) return;
    set({ deleteBoundaryConfirm: null });
  },
  confirmDeleteBoundary: async () => {
    const pending = get().deleteBoundaryConfirm;
    if (pending === null || pending.stopping) return;
    if (get().readOnly) {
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
    const otherExecSessions = new Map(
      startState.nodes
        .filter(node => pending.otherExecutionRunningIds.includes(node.id))
        .map(node => [node.id, node.data.canvasExecution?.sessionId]),
    );

    try {
      if (pending.managedRunningIds.length > 0 && ownerProjectId) {
        const receipts = globalThis.localStorage ? listCanvasExecutions() : [];
        const plan = planOpportunityNodeStops(
          ownerProjectId,
          startState.nodes.filter(node => targets.has(node.id))
            .map(node => ({ nodeId: node.id, execution: node.data.canvasExecution })),
          receipts,
        );
        requestOpportunityStop(ownerProjectId, plan.targets);
        const { stopOpportunityTasksForDeletion } = await import('./lib/canvas-execution.ts');
        await stopOpportunityTasksForDeletion(ownerProjectId, [...targets]);
      }

      if (pending.dshRunningIds.length > 0) {
        const { stopDshTurnForDeletion } = await import('./lib/dsh-canvas-session.ts');
        for (const nodeId of pending.dshRunningIds) {
          const res = await stopDshTurnForDeletion(nodeId, dshSessions.get(nodeId));
          if (!res.ok) throw new Error(res.error ?? '停止运行中任务失败');
        }
      }

      if (pending.otherExecutionRunningIds.length > 0) {
        const cancelHost = typeof window !== 'undefined' ? window.__dshThoughtDagHost?.canvasExecution?.cancel : undefined;
        for (const nodeId of pending.otherExecutionRunningIds) {
          const sessionId = otherExecSessions.get(nodeId);
          if (sessionId && typeof cancelHost === 'function') {
            const res = await cancelHost(sessionId);
            if (!res.ok) throw new Error(res.error ?? '停止运行中任务失败');
          }
        }
      }

      const current = get();
      if (ownerProjectId === null || (current.source === 'project' && current.projectId === ownerProjectId)) {
        if (current.readOnly || !matches(current.nodes)) throw new Error('原请求身份已变化；未删除。');
        const presentCount = current.nodes.filter(node => targets.has(node.id)).length;
        if (presentCount > 0) {
          const safeSnapshot = buildSafeStoppedSnapshot(current.nodes, current.edges, runningSet);
          set({
            ...removeNodes(current, targets, safeSnapshot),
            deleteBoundaryConfirm: null,
          });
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
    if (get().readOnly) return;
    const state = get();
    const targets = new Set(ids);
    const removedEdges = state.edges.filter((edge) => targets.has(edge.id));
    if (targets.size === 0 || removedEdges.length === 0) return;
    let nextEdges = state.edges.filter((edge) => !targets.has(edge.id));
    let nextNodes = state.nodes;
    if (state.source === 'project' && state.projectId) {
      const affectedDraftIds = new Set(
        removedEdges
          .filter((edge) => isDraftContextEdge(edge))
          .map((edge) => edge.target),
      );
      const now = new Date().toISOString();
      for (const draftId of affectedDraftIds) {
        const draftNode = nextNodes.find((node) => node.id === draftId);
        const draft = draftNode?.data.questionDraft;
        if (!draftNode || !draft || draftNode.data.canvasExecution || draftNode.data.researchDelivery) continue;
        if (draftWireRejectionReason(draft)) continue;
        const removedSources = new Set(
          removedEdges
            .filter((edge) => edge.target === draftId && isDraftContextEdge(edge))
            .map((edge) => edge.source),
        );
        const remainingSources = draft.sourceNodeIds.filter((sourceId) => !removedSources.has(sourceId));
        if (remainingSources.length === draft.sourceNodeIds.length) continue;
        const synced = runDraftWireSync({
          projectId: state.projectId,
          node: draftNode,
          sourceNodeIds: remainingSources,
          nodes: nextNodes,
          edges: nextEdges,
          now,
        });
        if (synced) {
          nextEdges = synced.edges;
          nextNodes = nextNodes.map((node) => node.id === draftId
            ? {
              ...node,
              data: {
                ...node.data,
                question: synced.draft.question,
                questionDraft: synced.draft,
                isRoot: synced.draft.intent === 'root',
                isBranch: synced.draft.intent === 'branch',
                modifiedAt: synced.draft.updatedAt,
              },
            }
            : node);
        }
      }
    }
    set({
      history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
      nodes: nextNodes,
      edges: nextEdges,
      selectedEdgeId: state.selectedEdgeId !== null && targets.has(state.selectedEdgeId) ? null : state.selectedEdgeId,
      revision: state.revision + 1,
      dirty: true,
    });
    get().notify('info', formatOrdinaryDeleteToastText({ nodeCount: 0, edgeCount: removedEdges.length }), {
      undoable: true,
    });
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
    if (state.readOnly || state.presentation || state.switchingProject) return false;
    const rawSource = connection.source;
    const target = connection.target;
    if (!rawSource || !target) return false;
    const targetNode = state.nodes.find((node) => node.id === target);
    const targetDraft = targetNode?.data.questionDraft;
    if (
      targetNode
      && targetDraft
      && !targetNode.data.canvasExecution
      && !targetNode.data.researchDelivery
      && state.source === 'project'
      && state.projectId === targetDraft.projectId
    ) {
      if (draftWireRejectionReason(targetDraft)) return false;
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
      const now = new Date().toISOString();
      const synced = runDraftWireSync({
        projectId: state.projectId,
        node: targetNode,
        sourceNodeIds: nextSources,
        nodes: state.nodes,
        edges: state.edges,
        now,
      });
      if (!synced) return false;
      const addedEdgeId = synced.edges.find(
        (edge) => edge.target === targetDraft.requestId && edge.source === resolvedSource && isDraftContextEdge(edge),
      )?.id ?? `${targetDraft.requestId}:context:${resolvedSource}`;
      set({
        history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
        nodes: state.nodes.map((node) => node.id === target
          ? {
            ...node,
            data: {
              ...node.data,
              question: synced.draft.question,
              questionDraft: synced.draft,
              isRoot: synced.draft.intent === 'root',
              isBranch: synced.draft.intent === 'branch',
              modifiedAt: synced.draft.updatedAt,
            },
          }
          : node),
        edges: synced.edges,
        selectedEdgeId: addedEdgeId,
        revision: state.revision + 1,
        dirty: true,
      });
      return true;
    }
    if (!canConnect(connection, state.nodes, state.edges)) return false;
    const source = rawSource;
    const edge: WorkbenchEdge = {
      id: outgoingId(),
      source,
      target,
      data: { createdAt: new Date().toISOString() },
    };
    set({
      history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
      edges: [...state.edges, edge],
      selectedEdgeId: edge.id,
      revision: state.revision + 1,
      dirty: true,
    });
    return true;
  },
  reconnect: (edgeId, connection) => {
    const state = get();
    if (state.readOnly || state.presentation || state.switchingProject) return false;
    const original = state.edges.find(edge => edge.id === edgeId);
    if (!original) return false;
    const replacement = reconnectedEdge(original, connection, state.nodes, state.edges);
    if (!replacement) return false;
    if (replacement === original) return true;
    set({
      history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
      edges: state.edges.map(edge => edge.id === edgeId ? replacement : edge),
      selectedEdgeId: edgeId, selectedId: null, selectedIds: [],
      revision: state.revision + 1, dirty: true,
    });
    return true;
  },
  duplicateNodes: (ids) => {
    const state = get();
    const selected = new Set(uniqueIds(state.nodes, ids));
    if (selected.size === 0) return;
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
    set({
      history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
      nodes: placeNodeCopies(state.nodes, edges, clones, cardSizes),
      edges,
      selectedIds,
      selectedId,
      selectedEdgeId: null,
      focusRequest: selectedId === null ? null : { id: selectedId, nonce: nextFocusNonce(state) },
      revision: state.revision + 1,
      dirty: true,
    });
  },
  alignNodes: (ids) => {
    const state = get();
    const selected = new Set(uniqueIds(state.nodes, ids));
    if (selected.size < 2) return;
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
    set({
      history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
      nodes: state.nodes.map((node) => {
        const position = placed.get(node.id);
        return position === undefined ? node : { ...node, position };
      }),
      revision: state.revision + 1,
      dirty: true,
    });
  },
  autoLayoutGraph: () => {
    const state = get();
    set({
      history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
      nodes: autoLayout(state.nodes, state.edges),
      fitRequest: state.fitRequest + 1,
      revision: state.revision + 1,
      dirty: true,
    });
  },
  undo: () => {
    if (get().readOnly) return;
    const state = get();
    const result = undoHistory(state.history, { nodes: state.nodes, edges: state.edges });
    if (result.restore === null) return;
    let restore: Snapshot;
    try { restore = preserveControlHistory(state, result.restore); }
    catch (error) { get().notify('error', `无法核对研究任务历史：${error instanceof Error ? error.message : String(error)}`); return; }
    const selectedIds = state.selectedIds.filter((id) => restore.nodes.some((node) => node.id === id));
    const undoableToastIds = state.toasts.filter((toast) => toast.undoable).map((toast) => toast.id);
    for (const id of undoableToastIds) clearToastEntry(id);
    set({
      nodes: restore.nodes,
      edges: restore.edges,
      history: result.history,
      selectedIds,
      selectedId: primaryOf(selectedIds, state.selectedId),
      selectedEdgeId: null,
      revision: state.revision + 1,
      dirty: true,
      menu: null,
      ...(undoableToastIds.length > 0
        ? { toasts: state.toasts.filter((toast) => !toast.undoable) }
        : {}),
    });
  },
  redo: () => {
    if (get().readOnly) return;
    const state = get();
    const result = redoHistory(state.history, { nodes: state.nodes, edges: state.edges });
    if (result.restore === null) return;
    let restore: Snapshot;
    try { restore = preserveControlHistory(state, result.restore); }
    catch (error) { get().notify('error', `无法核对研究任务历史：${error instanceof Error ? error.message : String(error)}`); return; }
    const selectedIds = state.selectedIds.filter((id) => restore.nodes.some((node) => node.id === id));
    const undoableToastIds = state.toasts.filter((toast) => toast.undoable).map((toast) => toast.id);
    for (const id of undoableToastIds) clearToastEntry(id);
    set({
      nodes: restore.nodes,
      edges: restore.edges,
      history: result.history,
      selectedIds,
      selectedId: primaryOf(selectedIds, state.selectedId),
      selectedEdgeId: null,
      revision: state.revision + 1,
      dirty: true,
      menu: null,
      ...(undoableToastIds.length > 0
        ? { toasts: state.toasts.filter((toast) => !toast.undoable) }
        : {}),
    });
  },
  setSaveError: (saveError) => set({ saveError }),
  setAgentModel: (model) => {
    const normalized = normalizeAgentModel(model);
    saveAgentModel(normalized);
    set({ agentModel: normalized });
  },
  setAgentRole: (agentRole) => {
    saveAgentRole(agentRole);
    set({ agentRole });
  },
  setPresentation: (presentation) => {
    savePresentation(presentation);
    set({ presentation, ...(presentation ? {} : { presentationRecordId: null }) });
  },
  startPresentation: (nodeId) => {
    savePresentation(true);
    set({ presentation: true, presentationRecordId: nodeId, route: 'canvas', selectedId: nodeId, selectedIds: [nodeId] });
  },
  stopPresentation: () => {
    savePresentation(false);
    set({ presentation: false, presentationRecordId: null });
  },
  setTutorialDone: (tutorialDone) => {
    saveTutorialDone(tutorialDone);
    set({ tutorialDone });
  },
  setPaper: (paper) => {
    savePaper(paper);
    set({ paper });
  },
  setLocale: (locale) => {
    saveLocale(locale);
    set({ locale });
  },
  queueChatPrompt: (text, draftKey) => set(state => {
    const key = draftKey ?? chatDraftKey(state.projectId, state.reading.sessions?.id ?? null);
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
    const state = get();
    const now = new Date().toISOString();
    const id = `request-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const fromId = options.fromNodeId ?? null;
    const replayOf = options.replayOf ?? null;
    const hypothesisId = options.hypothesisId ?? null;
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
    set({
      history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
      nodes: placeNewNodes([...state.nodes, node], placementEdges, [id], cardSizes),
      edges,
      selectedIds: [id],
      selectedId: id,
      selectedEdgeId: null,
      focusRequest: { id, nonce: nextFocusNonce(state) },
      revision: state.revision + 1,
      dirty: true,
      menu: null,
    });
    return id;
  },
  createHypothesisRequests: (items) => get().createRequestBatch(items),
  createRequestBatch: (items) => {
    const state = get();
    if (items.length === 0) return [];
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
    set({
      history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
      nodes: placeNewNodes([...state.nodes, ...created], state.edges, ids, cardSizes),
      selectedIds: [lastId],
      selectedId: lastId,
      selectedEdgeId: null,
      focusRequest: { id: lastId, nonce: nextFocusNonce(state) },
      revision: state.revision + 1,
      dirty: true,
      menu: null,
    });
    return ids;
  },
  markRequestDelivery: (nodeId, delivery, sessionId = null) => set((state) => ({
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
    revision: state.revision + 1,
    dirty: true,
  })),
  importSessionTurns: (sessionId, turns) => {
    const result = get().syncSessionTurns(sessionId, turns, { select: false });
    const touched = result.added + result.updated;
    return { ...result, already: Math.max(0, turns.length - touched) };
  },
  syncSessionTurns: (sessionId, turns, options = {}) => {
    const state = get();
    const usable = turns.filter((turn) => turn.question.trim() !== '');
    if (usable.length === 0) return { added: 0, updated: 0, evidence: 0, latestEvidenceId: null, latestNodeId: null };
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
        if (existing.data.record === null || existing.data.record === undefined) {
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
    if (added === 0 && updated === 0) {
      return { added, updated, evidence: evidenceCount, latestEvidenceId, latestNodeId: lastNode?.id ?? null };
    }
    edges = [...edges, ...lineageEdgesFor(nodes, edges)];
    const primary = options.select === true ? selectedIds[selectedIds.length - 1] ?? state.selectedId : state.selectedId;
    set({
      history: recordHistory(state.history, { nodes: state.nodes, edges: state.edges }),
      nodes,
      edges,
      selectedIds: primary === null || primary === undefined ? state.selectedIds : [primary],
      selectedId: primary ?? null,
      focusRequest: options.select === true && primary !== null && primary !== undefined
        ? { id: primary, nonce: nextFocusNonce(state) }
        : state.focusRequest,
      revision: state.revision + 1,
      dirty: true,
      menu: null,
    });
    return { added, updated, evidence: evidenceCount, latestEvidenceId, latestNodeId: lastNode?.id ?? null };
  },
  switchProject: async (projectId) => {
    const state = get();
    if (state.switchingProject) return false;
    if (state.source === 'project' && state.projectId === projectId && state.projectRecovery === null) return true;
    const target = state.projects.find((project) => project.id === projectId);
    set({ switchingProject: true, saveError: null });
    return coordinateGraphWrite(async () => {
      try {
        await saveActiveGraph();
        const loaded = await loadProjectById(projectId, target?.name);
        if (loaded === null) {
          set({ switchingProject: false, saveError: '目标画布不存在或已被删除' });
          return false;
        }
        await setActiveProject(projectId).catch(() => {});
        const projects = await listPersistedProjects().catch(() => get().projects);
        // User edits can continue while the target is read. Finish those writes
        // before replacing the active graph; queued execution updates run next.
        await saveActiveGraph();
        rememberCanvasView(get());
        const view = canvasViews.restore(projectId, loaded.graph.nodes);
        loadedDecoded = loaded.decoded;
        set({
          ready: true,
          readOnly: false,
          error: loaded.error,
          projectRecovery: loaded.recovery ?? null,
          source: 'project',
          projectId,
          projectName: loaded.graph.projectName ?? null,
          corpusId: null,
          projects,
          nodes: loaded.graph.nodes,
          edges: loaded.graph.edges,
          selectedIds: view?.selectedIds ?? [],
          selectedId: view?.selectedId ?? null,
          viewport: view?.viewport ?? { ...DEFAULT_VIEWPORT },
          zoomTier: computeNextZoomTier(view?.zoomTier, (view?.viewport ?? DEFAULT_VIEWPORT).zoom),
          selectedEdgeId: null,
          history: emptyHistory(),
          dirty: false,
          revision: 0,
          restoredViewport: view?.restoredViewport ?? false,
          fitRequest: get().fitRequest + (view?.restoredViewport ? 0 : 1),
          menu: null,
          focusRequest: null,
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
  linkRequestAnswer: (requestNodeId, answerNodeId) => set((state) => ({
    nodes: state.nodes.map((node) => node.id === requestNodeId
      ? { ...node, data: { ...node.data, answeredByNodeId: answerNodeId } }
      : node),
    dirty: true,
  })),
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
    const text = await readSessionLogText(sessionId);
    if (text === null) return null;
    const turns = parseSessionJsonl(text).turns;
    if (turns.length === 0) return { added: 0, updated: 0, evidence: 0, latestEvidenceId: null, latestNodeId: null, already: 0 };
    const result = get().importSessionTurns(sessionId, turns);
    await get().probeSessionTurns(sessionId);
    return result;
  },
  createCanvas: async (name) => {
    set({ saveError: null });
    try {
      const id = await createWorkbenchProject(name);
      const projects = await listPersistedProjects().catch(() => get().projects);
      set({ projects });
      const switched = await get().switchProject(id);
      if (!switched) {
        set({ saveError: '新画布已创建，但未能切换过去' });
        return null;
      }
      return id;
    } catch (error) {
      set({ saveError: `新建画布失败：${error instanceof Error ? error.message : String(error)}` });
      return null;
    }
  },
  renameCanvas: async (projectId, name) => {
    try {
      await renameWorkbenchProject(projectId, name);
      const projects = await listPersistedProjects().catch(() => get().projects);
      const state = get();
      set({
        projects,
        ...(state.source === 'project' && state.projectId === projectId ? { projectName: name.trim() } : {}),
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
      await setWorkbenchProjectArchived(projectId, archived);
      const projects = await listPersistedProjects().catch(() => get().projects);
      set({ projects });
      return true;
    } catch (error) {
      set({ saveError: `${archived ? '归档' : '取消归档'}画布失败：${error instanceof Error ? error.message : String(error)}` });
      return false;
    }
  },
  deleteCanvas: async (projectId) => {
    const releaseDeletion = acquireOpportunityDeletion(projectId);
    const state = get();
    try {
      const ownedNodes = state.source === 'project' && state.projectId === projectId ? state.nodes : (await loadProjectById(projectId)).graph.nodes;
      const trackedOpportunity = hasLiveOpportunity(projectId) || Boolean(globalThis.localStorage && listCanvasExecutions().some(execution =>
        execution.projectId === projectId && isManagedControlTask(execution.task?.protocol) && execution.endSeq === undefined));
      if (trackedOpportunity || ownedNodes.some(node => isManagedControlTask(node.data.questionDraft?.researchGoal?.protocol)
        || isManagedControlTask(node.data.canvasExecution?.task?.protocol))) {
        const { stopOpportunityTasksForDeletion } = await import('./lib/canvas-execution.ts');
        await stopOpportunityTasksForDeletion(projectId);
      }
      const current = get();
      if (current.source === 'project' && current.projectId === projectId) {
        const next = current.projects.find((project) => project.id !== projectId && !project.archived);
        if (next !== undefined) {
          await get().switchProject(next.id);
        } else {
          openCorpusCanvas();
        }
      }
      await deleteWorkbenchProject(projectId);
      const projects = await listPersistedProjects().catch(() => get().projects);
      set({ projects });
      return true;
    } catch (error) {
      set({ saveError: `删除画布失败：${error instanceof Error ? error.message : String(error)}` });
      return false;
    } finally { releaseDeletion(); }
  },
}));

export function openCorpusSandbox(corpusId: string = DEFAULT_CORPUS): void {
  rememberCanvasView(useWorkbench.getState());
  const graph = corpusGraph(corpusId);
  installGraph(
    {
      graph: { nodes: graph.nodes, edges: graph.edges, source: 'corpus', corpusId },
      decoded: null,
      error: null,
    },
    { selectedId: null, selectedIds: [] },
    useWorkbench.getState().projects,
  );
}

/** The state with no canvas left: the deterministic corpus, same shape the
 *  first mount uses when nothing is persisted. */
function openCorpusCanvas(): void {
  openCorpusSandbox(DEFAULT_CORPUS);
  void clearActiveProject();
}

let hydration: Promise<void> | null = null;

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
  if (!state.ready || state.readOnly || state.projectRecovery !== null) return;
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

function installGraph(loaded: Awaited<ReturnType<typeof loadWorkbenchGraph>>, parsedSelection: {
  selectedId: string | null;
  selectedIds: string[];
}, projects: ProjectMeta[] = []): void {
  const selection = uniqueIds(loaded.graph.nodes, parsedSelection.selectedIds);
  const primary = primaryOf(selection, parsedSelection.selectedId);
  loadedDecoded = loaded.decoded;
  useWorkbench.setState({
    ready: true,
    readOnly: false,
    error: loaded.error,
    projectRecovery: loaded.recovery ?? null,
    saveError: null,
    source: loaded.graph.source,
    projectId: loaded.graph.projectId ?? null,
    projectName: loaded.graph.projectName ?? null,
    corpusId: loaded.graph.corpusId ?? null,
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
  });
}

/**
 * Hydrate once per page. Fresh entry opens canvas; an explicit browser entry
 * restores its reader. The saved graph/selection/view follow independently.
 */
export function hydrateWorkbench(): Promise<void> {
  if (hydration !== null) return hydration;
  hydration = coordinateGraphWrite(async () => {
    const shared = readOnlyGraphFromHash(window.location.hash);
    if (shared !== null) {
      loadedDecoded = null;
      useWorkbench.setState({
        ready: true,
        readOnly: true,
        error: null,
        projectRecovery: null,
        saveError: null,
        source: 'share',
        projectId: null,
        projectName: '只读快照',
        corpusId: null,
        projects: [],
        switchingProject: false,
        route: 'canvas',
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
      });
      return;
    }
    const parsed = parseUiSlice(readLocalStorage(UI_SLICE_KEY));
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const entry = initialReadingHistory(window.history.state, parsed.slice, navigation?.type ?? 'navigate');
    useWorkbench.setState({
      ...entry,
      selectedIds: [],
      selectedId: null,
      viewport: parsed.slice.viewport,
      zoomTier: computeNextZoomTier(parsed.slice.zoomTier, parsed.slice.viewport.zoom),
      restoredViewport: parsed.restoredViewport,
    });
    await Promise.allSettled([
      hydrateDomainExtensionsFromHost(),
      hydrateSessionAssociationsFromHost(),
      hydrateCanvasWorkspaceBindingsFromHost(),
    ]);
    try {
      const [loaded, projects] = await Promise.all([
        loadWorkbenchGraph(),
        listPersistedProjects().catch(() => []),
      ]);
      const view = loaded.graph.projectId ? canvasViews.restore(loaded.graph.projectId, loaded.graph.nodes) : null;
      if (view) {
        useWorkbench.setState({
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
export async function retryWorkbenchProject(): Promise<boolean> {
  const state = useWorkbench.getState();
  if (state.projectRecovery === null || state.switchingProject) return false;
  const parsed = parseUiSlice(readLocalStorage(UI_SLICE_KEY));
  useWorkbench.setState({ switchingProject: true });
  return coordinateGraphWrite(async () => {
    try {
      const loaded = state.projectId === null
        ? await loadWorkbenchGraph()
        : await loadProjectById(state.projectId, state.projectName ?? undefined);
      const projects = await listPersistedProjects();
      const view = loaded.graph.projectId ? canvasViews.restore(loaded.graph.projectId, loaded.graph.nodes) : null;
      const nextViewport = view?.viewport ?? parsed.slice.viewport;
      useWorkbench.setState({
        viewport: nextViewport,
        zoomTier: computeNextZoomTier(view?.zoomTier ?? parsed.slice.zoomTier, nextViewport.zoom),
        restoredViewport: view?.restoredViewport ?? parsed.restoredViewport,
      });
      installGraph(loaded, view ?? parsed.slice, projects);
      return loaded.recovery === undefined;
    } catch (error) {
      useWorkbench.setState({ switchingProject: false, error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  });
}

let persistenceStarted = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let browserReadingSnapshot: ReadingHistorySnapshot | null = null;
let restoringBrowserReading = false;
let graphWrite: Promise<unknown> = Promise.resolve();

/** One page-local ordering for autosave, execution patches and project loads. */
function coordinateGraphWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = graphWrite.then(operation);
  graphWrite = result.catch(() => {});
  return result;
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

async function adoptSharedGraph(before: WorkbenchState, remote: boolean): Promise<boolean> {
  const priorDecoded = loadedDecoded;
  const projects = await listPersistedProjects();
  const entry = projects.find(project => project.id === before.projectId);
  const loaded = before.projectId === null ? null : await loadProjectById(before.projectId, entry?.name);
  const submitted = priorDecoded ? decodeGraph(encodeProjectMutation(graphFromState(before), priorDecoded)) : null;
  const remoteGraphChanged = loaded !== null && (JSON.stringify(loaded.graph.nodes) !== JSON.stringify(submitted?.nodes ?? before.nodes)
    || JSON.stringify(loaded.graph.edges) !== JSON.stringify(submitted?.edges ?? before.edges));
  const current = useWorkbench.getState();
  if (!sameGraph(current, before)) {
    if (!remote && priorDecoded && loaded?.decoded && current.dirty
      && current.source === 'project' && current.projectId === before.projectId) {
      // The user typed again during this acknowledgement. Rebase only the
      // changes since the submitted UI, so its own accepted edit is not a
      // conflict and unrelated remote changes never become local reversions.
      const merged = encodeSharedProjectMutation(graphFromState(current), submitted!, loaded.decoded.envelope);
      const next = decodeGraph(merged)!;
      loadedDecoded = loaded.decoded;
      useWorkbench.setState({ nodes: next.nodes, edges: next.edges, projects, dirty: true,
        history: remoteGraphChanged ? emptyHistory() : current.history });
    }
    return false;
  }
  if (remote && (current.dirty || current.switchingProject)) return false;
  if (loaded === null || before.source !== 'project') {
    useWorkbench.setState({ projects });
    return true;
  }
  if (remote && loaded.recovery === undefined
    && JSON.stringify(loaded.graph.nodes) === JSON.stringify(current.nodes)
    && JSON.stringify(loaded.graph.edges) === JSON.stringify(current.edges)) {
    useWorkbench.setState({ projects, projectName: entry?.name ?? current.projectName, syncError: null });
    return true;
  }
  loadedDecoded = loaded.decoded;
  const selectedIds = current.selectedIds.filter(id => loaded.graph.nodes.some(node => node.id === id));
  useWorkbench.setState({ projects, nodes: loaded.graph.nodes, edges: loaded.graph.edges,
    projectName: entry?.name ?? current.projectName,
    error: loaded.error, projectRecovery: loaded.recovery ?? null,
    selectedIds, selectedId: selectedIds.includes(current.selectedId ?? '') ? current.selectedId : selectedIds[0] ?? null,
    selectedEdgeId: loaded.graph.edges.some(edge => edge.id === current.selectedEdgeId) ? current.selectedEdgeId : null,
    dirty: false, saveError: null, syncError: null,
    history: remote || remoteGraphChanged ? emptyHistory() : current.history });
  return true;
}

function sharedReadCanApply(): boolean {
  const state = useWorkbench.getState();
  if (!state.ready || state.readOnly || state.dirty || state.switchingProject) return false;
  if (document.querySelector('[data-native-workbench]')?.shadowRoot?.querySelector('dialog[open]')) return false;
  let active: Element | null = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return !active?.matches('input,textarea,[contenteditable="true"]');
}

function startSharedCanvasSynchronization(): void {
  if (typeof document === 'undefined') return;
  void sharedCanvasEnabled().then(enabled => {
    if (!enabled) return;
    subscribeSharedCanvases(() => {
      if (!sharedReadCanApply()) return;
      void coordinateGraphWrite(async () => {
        if (sharedReadCanApply()) await adoptSharedGraph(useWorkbench.getState(), true);
      }).catch(error => useWorkbench.setState({ syncError: String(error) }));
    });
    let polling = false;
    setInterval(() => {
      if (polling || !sharedReadCanApply()) return;
      polling = true;
      void refreshSharedCanvases(sharedReadCanApply)
        .then(() => useWorkbench.setState({ syncError: null }))
        .catch(error => useWorkbench.setState({ syncError: error instanceof Error ? error.message : String(error) }))
        .finally(() => { polling = false; });
    }, 1000);
  }).catch(error => useWorkbench.setState({ syncError: error instanceof Error ? error.message : String(error) }));
}

/** Preserve the unsaved graph before the user's explicit conflict recovery. */
export async function downloadDraftAndReadSharedCanvas(): Promise<void> {
  const before = useWorkbench.getState();
  if (!sharedCanvasActive() || before.projectId === null) return;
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
    const current = useWorkbench.getState();
    if (!sameGraph(current, before)) throw new Error('下载后画布又有修改，请再次保存副本');
    await refreshSharedCanvases(() => true);
    await adoptSharedGraph(before, false);
  });
}

async function saveActiveGraph(): Promise<void> {
  // Re-read after each write: a drag/edit during IndexedDB I/O stays dirty.
  for (;;) {
    const state = useWorkbench.getState();
    if (!state.ready || !state.dirty || state.readOnly || state.projectRecovery !== null) return;
    await saveWorkbenchGraph(graphFromState(state), loadedDecoded);
    if (sharedCanvasActive()) {
      if (await adoptSharedGraph(state, false)) return;
    } else if (sameGraph(useWorkbench.getState(), state)) {
      useWorkbench.setState({ dirty: false, saveError: null });
      return;
    }
    const current = useWorkbench.getState();
    if (current.source !== state.source || current.projectId !== state.projectId) return;
  }
}

const canvasProjectWriteListeners = new Set<(projectId: string) => void>();
/** Observe committed named-canvas mutations, including inactive projects. */
export function subscribeCanvasProjectWrites(listener: (projectId: string) => void): () => void {
  canvasProjectWriteListeners.add(listener);
  return () => canvasProjectWriteListeners.delete(listener);
}

/** Durable mutation of one existing project. The transform is synchronous;
 * active state changes before the write completes, never from a stale snapshot
 * after an await. Inactive projects never become the active canvas. */
export function updateCanvasProject(projectId: string,
  transform: (graph: WorkbenchGraph) => WorkbenchGraph | null): Promise<boolean> {
  return coordinateGraphWrite(async () => {
    let snapshot: WorkbenchState | undefined;
    const currentBase = useWorkbench.getState();
    const baseline = currentBase.source === 'project' && currentBase.projectId === projectId ? loadedDecoded : null;
    try {
      const written = await updatePersistedProject(projectId, (stored) => {
        const current = useWorkbench.getState();
        const active = current.source === 'project' && current.projectId === projectId;
        if (active && (current.readOnly || current.projectRecovery !== null)) return null;
        const next = transform(active ? graphFromState(current) : stored);
        if (next === null) return null;
        if (next.source !== 'project' || next.projectId !== projectId) throw new Error('画布更新不能改变所属项目');
        if (active) {
          useWorkbench.setState({ nodes: next.nodes, edges: next.edges,
            revision: current.revision + 1, dirty: true });
          snapshot = useWorkbench.getState();
        }
        return next;
      }, baseline);
      if (written && snapshot !== undefined) {
        if (sharedCanvasActive()) await adoptSharedGraph(snapshot, false);
        else if (sameGraph(useWorkbench.getState(), snapshot)) useWorkbench.setState({ dirty: false, saveError: null });
      }
      if (written) for (const listener of canvasProjectWriteListeners) {
        try { listener(projectId); } catch { /* Observers do not own the write. */ }
      }
      return written;
    } catch (error) {
      if (snapshot !== undefined && useWorkbench.getState().projectId === projectId) {
        useWorkbench.setState({ saveError: error instanceof Error ? error.message : String(error) });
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
  const state = useWorkbench.getState();
  if (!state.ready || !state.dirty || state.readOnly || state.projectRecovery !== null) return;
  void coordinateGraphWrite(saveActiveGraph)
    .catch((error: unknown) => {
      if (useWorkbench.getState().source !== state.source || useWorkbench.getState().projectId !== state.projectId) return;
      useWorkbench.setState({
        saveError: error instanceof Error ? error.message : String(error),
      });
    });
}

/** Explicit Save waits for the same ordered writer as autosave. A rejected
 * IndexedDB write must not be acknowledged as a saved draft by the caller. */
export function persistActiveCanvas(): Promise<void> {
  if (saveTimer !== null) { clearTimeout(saveTimer); saveTimer = null; }
  return coordinateGraphWrite(saveActiveGraph);
}
registerDirtyDraftFlusher(async () => {
  await persistActiveCanvas();
  const currentError = useWorkbench.getState().saveError;
  if (currentError) throw new Error(currentError);
});

function scheduleGraphSave(state: WorkbenchState): void {
  if (!state.ready || !state.dirty) return;
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = setTimeout(flushGraphSave, GRAPH_SAVE_DELAY_MS);
}

/** One subscription per page, independent of panel mounts. */
export function startWorkbenchPersistence(): void {
  if (persistenceStarted) return;
  persistenceStarted = true;
  startSharedCanvasSynchronization();
  writeBrowserReading(useWorkbench.getState());
  useWorkbench.subscribe((state, previous) => {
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
  window.addEventListener('popstate', (event) => {
    const current = useWorkbench.getState();
    if (current.readOnly) return;
    const restored = restoreReadingHistory(event.state, current.readingRestore);
    if (restored === null) return;
    restoringBrowserReading = true;
    browserReadingSnapshot = readingHistorySnapshot(restored);
    try {
      useWorkbench.setState(restored);
    } finally {
      restoringBrowserReading = false;
    }
  });
  window.addEventListener('pagehide', flushGraphSave);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushGraphSave();
  });
}

export { canRedo, canUndo };
