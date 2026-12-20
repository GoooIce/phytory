/**
 * Headless Session Mode Turn, Runtime Host Approval, Origin-Keyed Stage Action,
 * and Host-Truth Session Title Registry (ADR-0026; Q6=A, Q7=A, Q9=A, Q10=A, Q11=A; #258).
 *
 * Guarantees:
 * - Turn lifecycle is completely decoupled from `SessionChatPane` / `SessionModeRoute` DOM mounts:
 *   `Cmd+1` to Canvas Mode, switching `sessionModeSessionId`, or switching Workspace Scope
 *   NEVER cancels an active turn and NEVER leaks stream text, `sending` locks, approvals,
 *   or errors across sessions.
 * - Owns the Session Mode turn execution loop internally (blank-session preset synchronization,
 *   pre-turn skill/UI routing, native `observeSession` + incremental event polling, `/stream`
 *   HTTP fallback, approval routing, session fork/open/rename) without any intermediate
 *   multi-callback seam.
 * - At most 1 active turn per `sessionId`, with zero workbench-level global concurrency cap
 *   (turn admission belongs to `dsh`).
 * - `'__new__'` pending entries (turn state + pending title + draft recovery scope) migrate
 *   atomically the moment the host assigns a real `sessionId`.
 * - Every `Stage Action` replay & live ingestion is keyed strictly by `originWorkspaceId`,
 *   deferring report query execution (`pendingRefresh: true`) whenever `originWorkspaceId`
 *   is not the currently visible `Workspace Report Stage`.
 * - Every `useSyncExternalStore` snapshot getter returns a cached, referentially stable
 *   object/array rebuilt strictly on mutation (React 19 invariant).
 */
import { useCallback, useSyncExternalStore } from 'react';
import {
  extractArtifactTouchesFromPaths,
  extractGenerativeArtifactRefFromCard,
} from '../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import { toCanvasModelId, toSettingsModelId } from './dsh-model-id.ts';
import { DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH } from './session-stage/stage-badges.ts';
import {
  collectActiveStageViewsForTurn,
  resolveFastDecisionEngineConfig,
  type DomainModeTurnMountState,
} from './pre-turn-routing.ts';
import {
  defaultMaterialsHost,
  type ActiveStageViewInput,
  type CanvasHostObserver,
  type CanvasHostSnapshot,
  type DshSkillOption,
  type HostPromptImageAttachment,
  type HostSession,
} from './host-bridge.ts';
import {
  createIncrementalSessionPoller,
  getDefaultHostTurnPort,
  HostSessionRenameUnsupportedError,
  isHostSessionRenameUnsupportedError,
  nextTurnPollDelayMs,
  parseSessionEventsFromLogText,
  runDynamicSkillMountForTurn,
  type AgentApproval,
  type HostTurnRuntimePort,
  type IncrementalSessionPollUpdate,
} from './host-turn-runtime.ts';
import {
  getSessionComposerDraft,
  setSessionComposerDraft,
} from './session-draft-store.ts';
import { sessionLabel } from './session-label.ts';
import {
  extractArtifactTouchPathsFromSessionEvents,
  extractStageEventsFromSessionLog,
  extractStreamingGenerativeFences,
  stageWorkspaceKey,
  useSessionStageStore,
  type ExtractedSessionStageEvent,
  type SessionStageStoreApi,
} from './session-stage-store.ts';
import type { ParsedSession } from './session-turns.ts';
import type { WorkbenchLocale } from './settings.ts';
import { extractToolReadReceiptFromLog, type TurnToolReadReceipt } from './tool-read-receipt.ts';
import { useWorkbench } from '../store.ts';

export const NEW_SESSION_KEY = '__new__';

export type SessionTitleSyncStatus = 'synced' | 'local-only' | 'error';
export type SidebarSessionActivityStatus = 'running' | 'approval';

export interface SessionViewData {
  readonly parsed: ParsedSession;
  readonly stageEvents: readonly ExtractedSessionStageEvent[];
  readonly rawEvents: readonly Record<string, unknown>[];
  readonly lastSeq: number;
}

export interface SessionTurnSnapshot {
  readonly sessionKey: string;
  readonly sessionId: string | null;
  readonly originWorkspaceId: string | null;
  readonly sending: boolean;
  readonly startedAt: number | null;
  readonly streamText: string;
  readonly activeToolHint: string | null;
  readonly sendError: string | null;
  readonly approvals: readonly AgentApproval[];
  readonly firstApprovalAt: number | null;
  readonly streamingMount: DomainModeTurnMountState | null;
  readonly turnMountsByIndex: Readonly<Record<number, DomainModeTurnMountState>>;
  readonly sessionData: SessionViewData;
  readonly hostSessionMeta: HostSession | null;
  readonly loadingLog: boolean;
  readonly loadError: string | null;
  readonly localFallbackTitle: string | null;
  readonly titleSyncStatus: SessionTitleSyncStatus;
  readonly titleSyncError: string | null;
  readonly stageContextPreviewOpen: boolean;
  readonly confirmNewWhileStreaming: boolean;
}

export interface SessionTurnActivityEntry {
  readonly sessionKey: string;
  readonly sessionId: string | null;
  readonly originWorkspaceId: string | null;
  readonly status: 'attention' | 'running';
  readonly createdAt: number;
  readonly title: string | null;
  readonly approvalCount: number;
  readonly toolName: string | null;
}

export interface SendSessionTurnInput {
  sessionId: string | null;
  workspaceId: string | null;
  displayPrompt: string;
  outgoingPrompt: string;
  agentPreset: string;
  model: string;
  reasoningEffort?: string | null;
  cwd?: string | null;
  workspaceSignals?: readonly string[];
  activeStageViews?: readonly ActiveStageViewInput[];
  focusedStageViewId?: string | null;
  citedStageViewId?: string | null;
  knownSkills?: readonly DshSkillOption[];
  screenInkAttachments?: readonly HostPromptImageAttachment[];
  restoreDraftOnError?: string;
  pollDelayMs?: (elapsedMs: number) => number;
  onSelectSession?: (sessionId: string) => void;
  onErrorRecovery?: (info: {
    sessionId: string | null;
    originWorkspaceId: string | null;
    error: unknown;
  }) => void;
  onTurnSettled?: (info: {
    sessionId: string | null;
    originWorkspaceId: string | null;
    cancelled: boolean;
  }) => void;
}

export interface SendSessionTurnOutcome {
  ok: boolean;
  sessionId: string | null;
  transport?: 'observer' | 'stream';
  resolvedMount?: DomainModeTurnMountState;
  cancelled?: boolean;
  reason?: 'session_busy' | 'error';
  error?: string;
}

export interface RenameSessionTitleOutcome {
  ok: boolean;
  synced: boolean;
  unsupported?: boolean;
  error?: string;
}

export interface SeedSessionTurnSnapshotInput {
  workspaceId?: string | null;
  logText?: string;
  approvals?: readonly AgentApproval[];
  sending?: boolean;
  startedAt?: number | null;
  firstApprovalAt?: number | null;
  streamText?: string;
  activeToolHint?: string | null;
  sendError?: string | null;
  streamingMount?: DomainModeTurnMountState | null;
  turnMountsByIndex?: Record<number, DomainModeTurnMountState>;
  hostSessionMeta?: HostSession | null;
  loadingLog?: boolean;
  loadError?: string | null;
  localFallbackTitle?: string | null;
  titleSyncStatus?: SessionTitleSyncStatus;
  titleSyncError?: string | null;
  stageContextPreviewOpen?: boolean;
  confirmNewWhileStreaming?: boolean;
  /** When `logText` is provided, ingest its stage events into `workspaceId` (default `true`). */
  ingestStageEvents?: boolean;
}

export interface CreateSessionTurnRegistryOptions {
  /** Explicit host port; omit to resolve `getDefaultHostTurnPort()` dynamically on each operation. */
  host?: HostTurnRuntimePort;
  /** Explicit stage store; defaults to `useSessionStageStore`. */
  stageStore?: SessionStageStoreApi;
  /** Returns true iff `workspaceId`'s Workspace Report Stage is currently visible on screen. */
  isStageVisible?: (workspaceId: string | null) => boolean;
  /** Reads the currently selected Session Mode session ID so background `'__new__'` migration never hijacks another selected session. */
  getActiveSelectedSessionId?: () => string | null;
  /** Updates the selected Session Mode session ID when a new session receives its host ID while still focused. */
  selectSession?: (sessionId: string | null) => void;
  /** Resolves the owning workspace ID of a session from host workspace metadata (membership / cwd). */
  resolveSessionWorkspaceId?: (sessionId: string, cwd?: string | null) => string | null;
  /** Looks up the local directory path of a workspace ID to detect cwd mismatch on fallback. */
  resolveWorkspacePath?: (workspaceId: string) => string | null;
  now?: () => number;
}

export interface SessionTurnRegistry {
  subscribe(listener: () => void): () => void;
  subscribeSession(sessionId: string | null | undefined, listener: () => void): () => void;
  getSessionSnapshot(sessionId: string | null | undefined): SessionTurnSnapshot;
  getActiveActivities(): readonly SessionTurnActivityEntry[];
  getSidebarSessionStatuses(): Readonly<Record<string, SidebarSessionActivityStatus>>;
  refreshSessionLog(
    sessionId: string,
    options?: { fallbackWorkspaceId?: string | null; autoRefresh?: boolean },
  ): Promise<SessionTurnSnapshot>;
  sendTurn(input: SendSessionTurnInput): Promise<SendSessionTurnOutcome>;
  cancelTurn(sessionId: string | null): Promise<void>;
  answerApproval(
    sessionId: string | null,
    approval: AgentApproval,
    decision: 'allowed-once' | 'rejected',
  ): Promise<void>;
  answerApprovalForm(
    sessionId: string | null,
    approval: AgentApproval,
    answers: Array<{ id: string; selected: string[]; custom?: string }>,
  ): Promise<void>;
  forkSession(
    sessionId: string,
    options?: { atSeq?: number; afterTurn?: number | null },
  ): Promise<string>;
  openNativeSession(sessionId: string): boolean;
  renameSessionTitle(sessionId: string | null, nextTitle: string): Promise<RenameSessionTitleOutcome>;
  handleHostSessionRenamed(sessionId: string, title?: string | null): Promise<void>;
  setStageContextPreviewOpen(sessionId: string | null, open: boolean): void;
  setConfirmNewWhileStreaming(sessionId: string | null, open: boolean): void;
  clearSendError(sessionId: string | null): void;
  resetNewSessionEntry(): void;
  seedSessionSnapshot(
    sessionId: string | null,
    seed: SeedSessionTurnSnapshotInput,
  ): SessionTurnSnapshot;
  reset(): void;
}

export function normalizeSessionTurnKey(sessionId: string | null | undefined): string {
  const trimmed = typeof sessionId === 'string' ? sessionId.trim() : '';
  return trimmed || NEW_SESSION_KEY;
}

function normalizeOptionalId(value: string | null | undefined): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed || null;
}

function normalizeFsPath(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  return raw.replaceAll('\\', '/').replace(/\/+$/, '');
}

function cwdMatchesWorkspacePath(cwd: string | null | undefined, wsPath: string | null | undefined): boolean {
  const normCwd = normalizeFsPath(cwd);
  const normWs = normalizeFsPath(wsPath);
  if (!normCwd || !normWs) return false;
  return normCwd === normWs || normCwd.startsWith(`${normWs}/`);
}

function defaultResolveSessionWorkspaceId(sessionId: string, cwd?: string | null): string | null {
  try {
    const items = defaultMaterialsHost.listWorkspaces();
    if (!Array.isArray(items) || items.length === 0) return null;
    for (const ws of items) {
      if (Array.isArray(ws.sessionIds) && ws.sessionIds.includes(sessionId)) {
        return ws.workspaceId;
      }
    }
    if (cwd) {
      let best: { workspaceId: string; len: number } | null = null;
      for (const ws of items) {
        if (ws.path && cwdMatchesWorkspacePath(cwd, ws.path)) {
          const len = normalizeFsPath(ws.path).length;
          if (!best || len > best.len) {
            best = { workspaceId: ws.workspaceId, len };
          }
        }
      }
      if (best) return best.workspaceId;
    }
  } catch {
    /* ignore host workspace lookup errors */
  }
  return null;
}

function defaultResolveWorkspacePath(workspaceId: string): string | null {
  try {
    const items = defaultMaterialsHost.listWorkspaces();
    const match = items.find((ws) => ws.workspaceId === workspaceId);
    return typeof match?.path === 'string' && match.path.trim() ? match.path : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Internal Session Mode Host Helpers (absorbed from retired shallow seam)
// ---------------------------------------------------------------------------

class SessionTurnCancelledError extends Error {
  constructor() {
    super('Session turn cancelled');
    this.name = 'SessionTurnCancelledError';
  }
}

function mapHostInteractionToApproval(
  interaction: CanvasHostSnapshot['interaction'],
): AgentApproval | null {
  if (!interaction || !interaction.answerable) return null;
  const cuaQuestion = interaction.kind === 'question'
    ? interaction.questions?.find((q) => q.id === 'cua-app-access' || q.id === 'cua-system-input')
    : undefined;
  const resolvedToolName = interaction.toolName
    ?? interaction.cuaApproval?.toolName
    ?? cuaQuestion?.id
    ?? 'tool';
  return {
    id: interaction.key,
    kind: interaction.kind === 'question' ? 'form' : 'confirm',
    toolName: resolvedToolName,
    callId: interaction.callId,
    reason: interaction.reason,
    name: resolvedToolName,
    query: interaction.reason ?? cuaQuestion?.question ?? resolvedToolName,
    arguments: null,
    ...(interaction.questions
      ? {
        questions: interaction.questions.map((q) => ({
          ...q,
          options: q.options ?? [],
        })),
      }
      : {}),
  };
}

async function loadHostSessionLogWithMeta(
  sessionId: string,
  host: Pick<HostTurnRuntimePort, 'readSessionLogWithMeta' | 'readSessionLog'>,
): Promise<{ logText: string; session: HostSession | null }> {
  if (typeof host.readSessionLogWithMeta === 'function') {
    return host.readSessionLogWithMeta(sessionId);
  }
  const logText = await host.readSessionLog(sessionId);
  return { logText, session: null };
}

async function readHostSessionMeta(
  sessionId: string,
  host: Pick<HostTurnRuntimePort, 'readSessionMeta' | 'readSessionLogWithMeta'>,
): Promise<HostSession | null> {
  if (typeof host.readSessionMeta === 'function') {
    return host.readSessionMeta(sessionId);
  }
  if (typeof host.readSessionLogWithMeta === 'function') {
    const loaded = await host.readSessionLogWithMeta(sessionId);
    return loaded.session;
  }
  return null;
}

async function renameHostSession(
  sessionId: string,
  title: string,
  host: Pick<HostTurnRuntimePort, 'renameSession' | 'supportsRename'>,
): Promise<void> {
  if (host.supportsRename && !host.supportsRename()) {
    throw new HostSessionRenameUnsupportedError();
  }
  if (typeof host.renameSession !== 'function') {
    throw new HostSessionRenameUnsupportedError();
  }
  await host.renameSession(sessionId, title);
}

async function forkHostSession(
  sessionId: string,
  options: { atSeq?: number; afterTurn?: number | null } | undefined,
  host: Pick<HostTurnRuntimePort, 'supportsFork' | 'forkSession' | 'forkSessionFallback'>,
): Promise<string> {
  const useNativeFork = (host.supportsFork ? host.supportsFork() : typeof host.forkSession === 'function')
    && typeof host.forkSession === 'function'
    && options?.afterTurn === undefined;
  if (useNativeFork) {
    return host.forkSession!({
      sessionId,
      ...(typeof options?.atSeq === 'number' ? { atSeq: options.atSeq } : {}),
    });
  }
  if (typeof host.forkSessionFallback === 'function') {
    return host.forkSessionFallback(sessionId, options?.afterTurn);
  }
  if (typeof host.forkSession === 'function') {
    return host.forkSession({
      sessionId,
      ...(typeof options?.atSeq === 'number' ? { atSeq: options.atSeq } : {}),
    });
  }
  throw new Error('当前宿主不支持会话分叉');
}

async function answerHostApproval(
  options: {
    approval: AgentApproval;
    decision?: 'allowed-once' | 'rejected';
    answers?: Array<{ id: string; selected: string[]; custom?: string }>;
    observer?: CanvasHostObserver | null;
    interaction?: CanvasHostSnapshot['interaction'] | null;
  },
  host: Pick<HostTurnRuntimePort, 'answerApprovalFallback'>,
): Promise<void> {
  const { approval, decision, answers, observer, interaction } = options;
  if (answers !== undefined) {
    if (observer?.answerQuestion && interaction && interaction.answerable) {
      await observer.answerQuestion(
        interaction.key,
        interaction.callId ?? approval.callId ?? approval.id,
        answers,
      );
      return;
    }
    if (typeof host.answerApprovalFallback === 'function') {
      await host.answerApprovalFallback(approval.id, { answers });
      return;
    }
    throw new Error('当前宿主不支持提交审批回答');
  }

  const outcome = decision ?? 'rejected';
  if (
    observer
    && interaction
    && interaction.answerable
    && (interaction.key === approval.id || interaction.callId === approval.callId)
  ) {
    await observer.answerApproval(
      interaction.key,
      interaction.callId ?? approval.callId ?? approval.id,
      outcome,
    );
    return;
  }
  if (typeof host.answerApprovalFallback === 'function') {
    await host.answerApprovalFallback(approval.id, { outcome });
    return;
  }
  throw new Error('当前宿主不支持提交审批决定');
}

/**
 * Ensure a Session Mode host session matches `targetAgentPreset` before Turn 1:
 * - No session yet: creates one directly with `targetAgentPreset`.
 * - Blank session (`turnsCount === 0`) whose recorded preset differs (or is unrecorded):
 *   switches preset in-place via `host.selectSessionPreset`, falling back to recreating a
 *   clean blank session if `selectSessionPreset` is unavailable or fails.
 * - Locked session (`turnsCount > 0`): never modifies or recreates the session.
 */
async function alignBlankSessionPreset(args: {
  sessionId: string | null;
  turnsCount: number;
  recordedAgentPreset?: string | null;
  targetAgentPreset: string;
  workspaceId?: string | null;
  cwd?: string | null;
  host: Pick<HostTurnRuntimePort, 'createSession' | 'selectSessionPreset'>;
  checkNotCancelled: () => void;
  onSessionSelected: (sessionId: string) => void;
}): Promise<string> {
  const {
    sessionId,
    turnsCount,
    recordedAgentPreset,
    targetAgentPreset: rawTargetAgentPreset,
    workspaceId,
    cwd,
    host,
    checkNotCancelled,
    onSessionSelected,
  } = args;
  const targetAgentPreset = rawTargetAgentPreset.trim() || 'standard';

  const createFresh = async (): Promise<string> => {
    const nextId = await host.createSession({
      track: 'dsh',
      agentPreset: targetAgentPreset,
      ...(workspaceId ? { workspaceId } : {}),
      ...(cwd ? { cwd } : {}),
    });
    checkNotCancelled();
    onSessionSelected(nextId);
    return nextId;
  };

  if (!sessionId) {
    return createFresh();
  }
  if (turnsCount > 0) {
    return sessionId;
  }

  const normalizedRecorded = normalizeOptionalId(recordedAgentPreset);
  if (normalizedRecorded === targetAgentPreset) {
    return sessionId;
  }

  if (typeof host.selectSessionPreset === 'function') {
    try {
      const switched = await host.selectSessionPreset(sessionId, targetAgentPreset);
      checkNotCancelled();
      if (switched?.ok) {
        return sessionId;
      }
    } catch (error) {
      if (error instanceof SessionTurnCancelledError) throw error;
      // Fall through to recreating a clean blank session below.
    }
    return createFresh();
  }

  if (normalizedRecorded !== null || targetAgentPreset !== 'standard') {
    return createFresh();
  }
  return sessionId;
}

// ---------------------------------------------------------------------------
// Public Frozen Empty Snapshots & Pure View Projectors
// ---------------------------------------------------------------------------

export const EMPTY_SESSION_VIEW_DATA: SessionViewData = Object.freeze({
  parsed: Object.freeze({
    sessionId: null,
    cwd: null,
    title: null,
    turns: Object.freeze([]) as unknown as ParsedSession['turns'],
  }),
  stageEvents: Object.freeze([]),
  rawEvents: Object.freeze([]),
  lastSeq: 0,
});

export const EMPTY_SESSION_TURN_SNAPSHOT: SessionTurnSnapshot = Object.freeze({
  sessionKey: NEW_SESSION_KEY,
  sessionId: null,
  originWorkspaceId: null,
  sending: false,
  startedAt: null,
  streamText: '',
  activeToolHint: null,
  sendError: null,
  approvals: Object.freeze([]),
  firstApprovalAt: null,
  streamingMount: null,
  turnMountsByIndex: Object.freeze({}),
  sessionData: EMPTY_SESSION_VIEW_DATA,
  hostSessionMeta: null,
  loadingLog: false,
  loadError: null,
  localFallbackTitle: null,
  titleSyncStatus: 'synced',
  titleSyncError: null,
  stageContextPreviewOpen: false,
  confirmNewWhileStreaming: false,
});

export function buildSessionViewDataFromLog(logText: string, sessionId: string | null): SessionViewData {
  if (!logText || !logText.trim()) {
    return {
      parsed: { sessionId, cwd: null, title: null, turns: [] },
      stageEvents: [],
      rawEvents: [],
      lastSeq: 0,
    };
  }
  const { events, parsed, lastSeq } = parseSessionEventsFromLogText(logText, sessionId);
  const stageEvents = events.length > 0
    ? extractStageEventsFromSessionLog(events, { sessionId: parsed.sessionId ?? sessionId })
    : [];
  return {
    parsed,
    stageEvents,
    rawEvents: events,
    lastSeq,
  };
}

export function isAnswerableSessionApproval(approval: AgentApproval): boolean {
  if (approval.auto === true) return false;
  const supported = approval.kind === undefined
    || approval.kind === 'confirm'
    || (approval.kind === 'form' && (approval.questions?.length ?? 0) > 0);
  return supported;
}

export function extractSessionReceiptsByTurn(
  parsedSession: ParsedSession,
  sessionId: string | null,
  workspaceRoot: string | null,
): Map<number, TurnToolReadReceipt> {
  const map = new Map<number, TurnToolReadReceipt>();
  for (const turn of parsedSession.turns) {
    const receipt = extractToolReadReceiptFromLog(parsedSession, {
      sessionId: sessionId ?? parsedSession.sessionId ?? '',
      turn,
      workspaceRoot,
    });
    if (receipt.entries.length > 0) {
      map.set(turn.index, receipt);
    }
  }
  return map;
}

export function resolveSessionDisplayTitle(
  snapshot: SessionTurnSnapshot,
  sessionId: string | null,
  locale: WorkbenchLocale = 'zh',
): string {
  const isEn = locale === 'en';
  if (snapshot.titleSyncStatus !== 'synced' && snapshot.localFallbackTitle?.trim()) {
    return snapshot.localFallbackTitle.trim();
  }
  const hostTitle = snapshot.hostSessionMeta?.title?.trim();
  if (hostTitle) return hostTitle;
  const parsedTitle = snapshot.sessionData.parsed.title?.trim();
  if (parsedTitle) return parsedTitle;
  if (snapshot.localFallbackTitle?.trim()) {
    return snapshot.localFallbackTitle.trim();
  }
  if (sessionId) {
    return sessionLabel({
      id: sessionId,
      title: snapshot.hostSessionMeta?.title ?? snapshot.sessionData.parsed.title,
      cwd: snapshot.hostSessionMeta?.cwd ?? snapshot.sessionData.parsed.cwd,
      createdAt: snapshot.hostSessionMeta?.createdAt,
      mtime: snapshot.hostSessionMeta?.mtime,
    }, locale);
  }
  return isEn ? 'New session' : '新会话';
}

interface ActiveSessionTurnHandle {
  abort(): Promise<void>;
  answerApproval(approval: AgentApproval, decision: 'allowed-once' | 'rejected'): Promise<void>;
  answerApprovalForm(
    approval: AgentApproval,
    answers: Array<{ id: string; selected: string[]; custom?: string }>,
  ): Promise<void>;
}

interface InternalTurnRuntime {
  activeTurn: ActiveSessionTurnHandle | null;
  turnToken: number;
  loadGeneration: number;
}

function createInitialSnapshot(sessionKey: string, sessionId: string | null): SessionTurnSnapshot {
  return {
    ...EMPTY_SESSION_TURN_SNAPSHOT,
    sessionKey,
    sessionId,
  };
}

function sameActivityEntry(a: SessionTurnActivityEntry, b: SessionTurnActivityEntry): boolean {
  return (
    a.sessionKey === b.sessionKey
    && a.sessionId === b.sessionId
    && a.originWorkspaceId === b.originWorkspaceId
    && a.status === b.status
    && a.createdAt === b.createdAt
    && a.title === b.title
    && a.approvalCount === b.approvalCount
    && a.toolName === b.toolName
  );
}

function sameActivityList(
  prev: readonly SessionTurnActivityEntry[],
  next: readonly SessionTurnActivityEntry[],
): boolean {
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    if (!sameActivityEntry(prev[i], next[i])) return false;
  }
  return true;
}

function sameSidebarStatusRecord(
  prev: Readonly<Record<string, SidebarSessionActivityStatus>>,
  next: Readonly<Record<string, SidebarSessionActivityStatus>>,
): boolean {
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) return false;
  for (const key of prevKeys) {
    if (prev[key] !== next[key]) return false;
  }
  return true;
}

export function createSessionTurnRegistry(
  options: CreateSessionTurnRegistryOptions = {},
): SessionTurnRegistry {
  const getHost = (): HostTurnRuntimePort => options.host ?? getDefaultHostTurnPort();
  const getStageStore = (): SessionStageStoreApi => options.stageStore ?? useSessionStageStore;
  const nowFn = options.now ?? (() => Date.now());
  const isStageVisible = options.isStageVisible ?? ((workspaceId: string | null) => {
    const wb = useWorkbench.getState();
    return wb.route === 'session'
      && stageWorkspaceKey(wb.sessionModeWorkspaceId) === stageWorkspaceKey(workspaceId);
  });
  const getActiveSelectedSessionId = options.getActiveSelectedSessionId
    ?? (() => useWorkbench.getState().sessionModeSessionId);
  const selectSession = options.selectSession
    ?? ((sid: string | null) => useWorkbench.getState().setSessionModeSession(sid));
  const resolveSessionWorkspaceId = options.resolveSessionWorkspaceId ?? defaultResolveSessionWorkspaceId;
  const resolveWorkspacePath = options.resolveWorkspacePath ?? defaultResolveWorkspacePath;

  const snapshotsByKey = new Map<string, SessionTurnSnapshot>();
  const runtimeByKey = new Map<string, InternalTurnRuntime>();
  const globalListeners = new Set<() => void>();
  const sessionListeners = new Map<string, Set<() => void>>();

  let nextTurnToken = 0;
  let cachedActivities: readonly SessionTurnActivityEntry[] = Object.freeze([]);
  let cachedSidebarStatuses: Readonly<Record<string, SidebarSessionActivityStatus>> = Object.freeze({});

  function ensureRuntime(key: string): InternalTurnRuntime {
    let rt = runtimeByKey.get(key);
    if (!rt) {
      rt = { activeTurn: null, turnToken: 0, loadGeneration: 0 };
      runtimeByKey.set(key, rt);
    }
    return rt;
  }

  function rebuildDerivedCaches(): void {
    const nextActivities: SessionTurnActivityEntry[] = [];
    const nextSidebar: Record<string, SidebarSessionActivityStatus> = {};

    for (const snap of snapshotsByKey.values()) {
      const answerableApprovals = snap.approvals.filter(isAnswerableSessionApproval);
      const hasAttention = answerableApprovals.length > 0;
      const isRunning = snap.sending;
      if (!hasAttention && !isRunning) continue;

      const status: 'attention' | 'running' = hasAttention ? 'attention' : 'running';
      const createdAt = hasAttention
        ? (snap.firstApprovalAt ?? snap.startedAt ?? 0)
        : (snap.startedAt ?? 0);
      const title = snap.hostSessionMeta?.title?.trim()
        || snap.sessionData.parsed.title?.trim()
        || snap.localFallbackTitle?.trim()
        || null;
      const firstApproval = answerableApprovals[0] ?? null;
      nextActivities.push(Object.freeze({
        sessionKey: snap.sessionKey,
        sessionId: snap.sessionId,
        originWorkspaceId: snap.originWorkspaceId,
        status,
        createdAt,
        title,
        approvalCount: answerableApprovals.length,
        toolName: firstApproval ? (firstApproval.toolName || firstApproval.name || null) : null,
      }));

      if (snap.sessionId) {
        nextSidebar[snap.sessionId] = hasAttention ? 'approval' : 'running';
      }
    }

    nextActivities.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'attention' ? -1 : 1;
      if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
      return a.sessionKey.localeCompare(b.sessionKey);
    });

    if (!sameActivityList(cachedActivities, nextActivities)) {
      cachedActivities = Object.freeze(nextActivities);
    }
    if (!sameSidebarStatusRecord(cachedSidebarStatuses, nextSidebar)) {
      cachedSidebarStatuses = Object.freeze(nextSidebar);
    }
  }

  function notifyKeys(keys: readonly string[]): void {
    rebuildDerivedCaches();
    const notified = new Set<() => void>();
    for (const key of keys) {
      const listeners = sessionListeners.get(key);
      if (!listeners) continue;
      for (const listener of [...listeners]) {
        if (notified.has(listener)) continue;
        notified.add(listener);
        try { listener(); } catch { /* subscriber owns errors */ }
      }
    }
    for (const listener of [...globalListeners]) {
      if (notified.has(listener)) continue;
      notified.add(listener);
      try { listener(); } catch { /* subscriber owns errors */ }
    }
  }

  function updateEntry(
    key: string,
    sessionId: string | null,
    updater: (prev: SessionTurnSnapshot) => SessionTurnSnapshot,
  ): SessionTurnSnapshot {
    const prev = snapshotsByKey.get(key) ?? createInitialSnapshot(key, sessionId);
    const next = updater(prev);
    if (next === prev && snapshotsByKey.has(key)) {
      return prev;
    }
    const frozen = Object.freeze(next);
    snapshotsByKey.set(key, frozen);
    notifyKeys([key]);
    return frozen;
  }

  function migrateNewEntryToRealSession(realSessionId: string): { pendingTitle: string | null } {
    const normalized = realSessionId.trim();
    if (!normalized || normalized === NEW_SESSION_KEY) {
      return { pendingTitle: null };
    }
    const pendingSnap = snapshotsByKey.get(NEW_SESSION_KEY);
    const pendingRt = runtimeByKey.get(NEW_SESSION_KEY);
    if (!pendingSnap && !pendingRt) {
      return { pendingTitle: null };
    }

    const existingTarget = snapshotsByKey.get(normalized);
    const pendingTitle = pendingSnap?.localFallbackTitle?.trim() || null;

    if (pendingSnap) {
      const merged: SessionTurnSnapshot = {
        ...(existingTarget ?? createInitialSnapshot(normalized, normalized)),
        ...pendingSnap,
        sessionKey: normalized,
        sessionId: normalized,
        hostSessionMeta: pendingSnap.hostSessionMeta ?? existingTarget?.hostSessionMeta ?? null,
      };
      snapshotsByKey.set(normalized, Object.freeze(merged));
      snapshotsByKey.delete(NEW_SESSION_KEY);
    }

    if (pendingRt) {
      const targetRt = ensureRuntime(normalized);
      targetRt.activeTurn = pendingRt.activeTurn;
      targetRt.turnToken = pendingRt.turnToken;
      runtimeByKey.delete(NEW_SESSION_KEY);
    }

    // Preserve any non-empty draft typed in `(originWorkspaceId, null)` if target scope draft is empty.
    const originWs = pendingSnap?.originWorkspaceId ?? null;
    const leftoverNewDraft = getSessionComposerDraft(originWs, null);
    if (leftoverNewDraft && !getSessionComposerDraft(originWs, normalized)) {
      setSessionComposerDraft(originWs, normalized, leftoverNewDraft);
      setSessionComposerDraft(originWs, null, '');
    }

    notifyKeys([NEW_SESSION_KEY, normalized]);
    return { pendingTitle };
  }

  function resolveEffectiveOriginWorkspace(
    sessionId: string,
    cwd: string | null | undefined,
    fallbackWorkspaceId: string | null | undefined,
  ): string | null {
    const existingOrigin = snapshotsByKey.get(sessionId)?.originWorkspaceId ?? null;
    if (existingOrigin) return existingOrigin;

    const hostOwned = resolveSessionWorkspaceId(sessionId, cwd);
    if (hostOwned) return hostOwned;

    const fallback = normalizeOptionalId(fallbackWorkspaceId);
    if (!fallback) return null;

    // Prevent attributing a session with a foreign cwd to an unrelated viewed workspace (Q9=A).
    if (cwd) {
      const fallbackPath = resolveWorkspacePath(fallback);
      if (fallbackPath && !cwdMatchesWorkspacePath(cwd, fallbackPath)) {
        return null;
      }
    }
    return fallback;
  }

  const registry: SessionTurnRegistry = {
    subscribe(listener) {
      globalListeners.add(listener);
      return () => {
        globalListeners.delete(listener);
      };
    },

    subscribeSession(sessionId, listener) {
      const key = normalizeSessionTurnKey(sessionId);
      let set = sessionListeners.get(key);
      if (!set) {
        set = new Set();
        sessionListeners.set(key, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
        if (set && set.size === 0) {
          sessionListeners.delete(key);
        }
      };
    },

    getSessionSnapshot(sessionId) {
      const key = normalizeSessionTurnKey(sessionId);
      return snapshotsByKey.get(key) ?? EMPTY_SESSION_TURN_SNAPSHOT;
    },

    getActiveActivities() {
      return cachedActivities;
    },

    getSidebarSessionStatuses() {
      return cachedSidebarStatuses;
    },

    async refreshSessionLog(sessionId, opts = {}) {
      const normalizedSid = normalizeOptionalId(sessionId);
      if (!normalizedSid) {
        return registry.getSessionSnapshot(null);
      }
      const rt = ensureRuntime(normalizedSid);
      const generation = ++rt.loadGeneration;

      updateEntry(normalizedSid, normalizedSid, (prev) => ({
        ...prev,
        loadingLog: true,
        loadError: null,
      }));

      try {
        const host = getHost();
        const { logText, session } = await loadHostSessionLogWithMeta(normalizedSid, host);
        if (rt.loadGeneration !== generation) {
          return registry.getSessionSnapshot(normalizedSid);
        }
        const nextData = buildSessionViewDataFromLog(logText, normalizedSid);
        const resolvedOriginWorkspaceId = resolveEffectiveOriginWorkspace(
          normalizedSid,
          nextData.parsed.cwd ?? session?.cwd,
          opts.fallbackWorkspaceId,
        );

        const updated = updateEntry(normalizedSid, normalizedSid, (prev) => {
          const nextHostMeta = session ?? prev.hostSessionMeta;
          const hostHasAuthoritativeTitle = Boolean(nextHostMeta?.title?.trim());
          return {
            ...prev,
            sessionId: normalizedSid,
            originWorkspaceId: prev.originWorkspaceId ?? resolvedOriginWorkspaceId,
            sessionData: nextData,
            hostSessionMeta: nextHostMeta,
            loadingLog: false,
            loadError: null,
            ...(hostHasAuthoritativeTitle && prev.titleSyncStatus === 'synced'
              ? { localFallbackTitle: null, titleSyncError: null }
              : {}),
          };
        });

        if (nextData.rawEvents.length > 0) {
          const targetWs = updated.originWorkspaceId;
          getStageStore().getState().ingestSessionLogEvents(targetWs, nextData.rawEvents, {
            autoRefresh: opts.autoRefresh ?? false,
            deferQueries: !isStageVisible(targetWs),
            sessionId: nextData.parsed.sessionId ?? normalizedSid,
          });
        }
        return updated;
      } catch (error) {
        if (rt.loadGeneration !== generation) {
          return registry.getSessionSnapshot(normalizedSid);
        }
        return updateEntry(normalizedSid, normalizedSid, (prev) => ({
          ...prev,
          loadingLog: false,
          loadError: error instanceof Error ? error.message : '读取会话记录失败',
        }));
      }
    },

    async sendTurn(input) {
      const initialSessionId = normalizeOptionalId(input.sessionId);
      let boundKey = normalizeSessionTurnKey(initialSessionId);
      let boundSessionId = initialSessionId;
      const originWorkspaceId = normalizeOptionalId(input.workspaceId);

      // Q7=A: At most 1 active turn per sessionId; zero global workbench concurrency cap.
      const existingSnap = snapshotsByKey.get(boundKey);
      if (existingSnap?.sending) {
        return {
          ok: false,
          sessionId: boundSessionId,
          reason: 'session_busy',
        };
      }

      const host = getHost();
      const useNativeObserver = host.supportsNativeSessionTurn
        ? host.supportsNativeSessionTurn()
        : (host.isAvailable ? host.isAvailable() : false);
      const transport: 'observer' | 'stream' = useNativeObserver ? 'observer' : 'stream';

      const myToken = ++nextTurnToken;
      const turnId = `turn-${myToken}`;
      const startedAt = nowFn();
      const expectedTurnIndex = existingSnap?.sessionData.parsed.turns.length ?? 0;
      const initialEvents = existingSnap?.sessionData.rawEvents ?? [];
      const initialSeq = existingSnap?.sessionData.lastSeq ?? 0;
      const recordedAgentPreset = existingSnap?.sessionData.parsed.agentPreset;
      const priorTurns = existingSnap?.sessionData.parsed.turns ?? [];
      const normalizedReasoningEffort = typeof input.reasoningEffort === 'string' && input.reasoningEffort.trim()
        ? input.reasoningEffort.trim()
        : undefined;

      const abortController = new AbortController();
      let activeObserver: CanvasHostObserver | null = null;
      let activeInteraction: CanvasHostSnapshot['interaction'] = null;
      let pollTimer: ReturnType<typeof setTimeout> | null = null;
      let finishTurnResolver: (() => void) | null = null;
      let cancelled = false;
      let resolvedMount: DomainModeTurnMountState = {
        phase: 'idle',
        routeKind: 'none',
        mountedSkills: [],
        expandedSkillId: null,
        decisionDurationMs: 0,
        reasonCode: null,
      };

      const isStillActiveTurn = (): boolean => runtimeByKey.get(boundKey)?.turnToken === myToken;

      const stopPolling = () => {
        if (pollTimer !== null) {
          clearTimeout(pollTimer);
          pollTimer = null;
        }
      };

      const releaseObserver = () => {
        stopPolling();
        const obs = activeObserver;
        activeObserver = null;
        activeInteraction = null;
        if (obs) {
          try { obs.release(); } catch { /* ignore */ }
        }
      };

      const applyApprovalsUpdate = (updater: (prev: readonly AgentApproval[]) => AgentApproval[]) => {
        if (!isStillActiveTurn()) return;
        updateEntry(boundKey, boundSessionId, (prev) => {
          const nextApprovals = updater(prev.approvals);
          if (prev.approvals.length === 0 && nextApprovals.length === 0) {
            return prev;
          }
          const hadAnswerable = prev.approvals.some(isAnswerableSessionApproval);
          const hasAnswerable = nextApprovals.some(isAnswerableSessionApproval);
          const nextFirstApprovalAt = hasAnswerable
            ? (hadAnswerable ? (prev.firstApprovalAt ?? nowFn()) : nowFn())
            : null;
          return {
            ...prev,
            approvals: Object.freeze([...nextApprovals]),
            firstApprovalAt: nextFirstApprovalAt,
          };
        });
      };

      const activeTurnHandle: ActiveSessionTurnHandle = {
        async abort() {
          cancelled = true;
          abortController.abort();
          stopPolling();
          if (activeObserver?.cancel) {
            try { await activeObserver.cancel(); } catch { /* ignore */ }
          }
          releaseObserver();
          finishTurnResolver?.();
        },
        async answerApproval(approval, decision) {
          await answerHostApproval(
            { approval, decision, observer: activeObserver, interaction: activeInteraction },
            host,
          );
          applyApprovalsUpdate((prev) => prev.filter((item) => item.id !== approval.id));
        },
        async answerApprovalForm(approval, answers) {
          await answerHostApproval(
            { approval, answers, observer: activeObserver, interaction: activeInteraction },
            host,
          );
          applyApprovalsUpdate((prev) => prev.filter((item) => item.id !== approval.id));
        },
      };

      const rt = ensureRuntime(boundKey);
      rt.turnToken = myToken;
      rt.activeTurn = activeTurnHandle;

      // Clear originating composer draft on dispatch.
      setSessionComposerDraft(originWorkspaceId, boundSessionId, '');

      updateEntry(boundKey, boundSessionId, (prev) => ({
        ...prev,
        sessionKey: boundKey,
        sessionId: boundSessionId,
        originWorkspaceId,
        sending: true,
        startedAt,
        streamText: '',
        activeToolHint: null,
        sendError: null,
        confirmNewWhileStreaming: false,
      }));

      const checkNotCancelled = () => {
        if (cancelled || abortController.signal.aborted || !isStillActiveTurn()) {
          throw new SessionTurnCancelledError();
        }
      };

      const applySelectedSession = (nextSid: string) => {
        if (!isStillActiveTurn()) return;
        const normalizedNext = normalizeOptionalId(nextSid);
        if (!normalizedNext) return;
        if (boundKey === NEW_SESSION_KEY) {
          const { pendingTitle } = migrateNewEntryToRealSession(normalizedNext);
          boundKey = normalizedNext;
          boundSessionId = normalizedNext;
          if (pendingTitle) {
            void registry.renameSessionTitle(normalizedNext, pendingTitle);
          }
          // Only update UI selection if the user has not switched away from the originating blank session.
          if (getActiveSelectedSessionId() === null) {
            if (input.onSelectSession) input.onSelectSession(normalizedNext);
            else selectSession(normalizedNext);
          }
        } else if (normalizedNext !== boundSessionId) {
          // Blank session preset switch replaced an empty session with a fresh session ID.
          const prevSnap = snapshotsByKey.get(boundKey);
          const prevRt = runtimeByKey.get(boundKey);
          const oldKey = boundKey;
          if (prevSnap) {
            snapshotsByKey.set(normalizedNext, Object.freeze({
              ...prevSnap,
              sessionKey: normalizedNext,
              sessionId: normalizedNext,
            }));
            snapshotsByKey.delete(oldKey);
          }
          if (prevRt) {
            runtimeByKey.set(normalizedNext, prevRt);
            runtimeByKey.delete(oldKey);
          }
          boundKey = normalizedNext;
          boundSessionId = normalizedNext;
          notifyKeys([oldKey, normalizedNext]);
          if (getActiveSelectedSessionId() === oldKey) {
            if (input.onSelectSession) input.onSelectSession(normalizedNext);
            else selectSession(normalizedNext);
          }
        }
      };

      const applySessionSnapshot = (snap: {
        sessionId: string;
        parsedSession: ParsedSession;
        events?: ReadonlyArray<Record<string, unknown>>;
        logText?: string;
        sessionMeta?: HostSession | null;
        nextSeq: number;
        autoRefresh: boolean;
        includeTurnEndProjections?: boolean;
      }) => {
        if (!isStillActiveTurn()) return;
        const snapSid = normalizeOptionalId(snap.sessionId) ?? boundSessionId;
        const stageSource = snap.events ?? snap.logText ?? '';
        const nextStageEvents = stageSource
          ? extractStageEventsFromSessionLog(stageSource, {
            sessionId: snap.parsedSession.sessionId ?? snapSid,
          })
          : [];

        updateEntry(boundKey, snapSid, (prev) => {
          const nextHostMeta = snap.sessionMeta ?? prev.hostSessionMeta;
          const hostTitle = nextHostMeta?.title?.trim();
          return {
            ...prev,
            sessionId: snapSid,
            originWorkspaceId: prev.originWorkspaceId ?? originWorkspaceId,
            hostSessionMeta: nextHostMeta,
            ...(hostTitle && prev.titleSyncStatus === 'synced'
              ? { localFallbackTitle: null, titleSyncError: null }
              : {}),
            sessionData: {
              parsed: snap.parsedSession,
              stageEvents: nextStageEvents,
              rawEvents: snap.events ?? prev.sessionData.rawEvents,
              lastSeq: snap.nextSeq,
            },
          };
        });

        if (stageSource) {
          const turnUiHint = resolvedMount.turnUiHint;
          const turnUiEditViewId = turnUiHint?.target.mode === 'edit' && turnUiHint.target.viewId
            ? { turnIndex: expectedTurnIndex, viewId: turnUiHint.target.viewId }
            : null;
          getStageStore().getState().ingestSessionLogEvents(originWorkspaceId, stageSource, {
            autoRefresh: snap.autoRefresh,
            deferQueries: !isStageVisible(originWorkspaceId),
            sessionId: snap.parsedSession.sessionId ?? snapSid,
            includeTurnEndProjections: snap.includeTurnEndProjections !== false,
            ...(turnUiEditViewId ? { turnUiEditViewId } : {}),
          });
        }
      };

      const resetStageCitationsBeforeSubmit = () => {
        if (!isStillActiveTurn()) return;
        const stage = getStageStore().getState();
        stage.clearCitedReports(originWorkspaceId);
        stage.resetStageContextTurnDismissal(originWorkspaceId);
      };

      try {
        const stageRoutingSummary = collectActiveStageViewsForTurn({
          stageSlice: getStageStore().getState().getWorkspaceSlice(originWorkspaceId),
          extraViews: input.activeStageViews,
          responseMarkdowns: priorTurns.slice().reverse().map((turn) => turn?.response),
          focusedStageViewId: input.focusedStageViewId,
          citedStageViewId: input.citedStageViewId,
        });

        const syncTurnUiRoutingToStage = (state: DomainModeTurnMountState) => {
          const hint = state.turnUiHint ?? null;
          const stageApi = getStageStore().getState();
          if (!hint) {
            stageApi.clearActiveTurnRouting(originWorkspaceId, turnId);
            return;
          }
          const isStageHit = hint.modality === 'phytory_ui'
            || hint.modality === 'artifact'
            || hint.target.mode === 'edit';
          if (!isStageHit) {
            stageApi.clearActiveTurnRouting(originWorkspaceId, turnId);
            return;
          }
          const targetViewId = hint.target.mode === 'edit' ? (hint.target.viewId ?? null) : null;
          const slice = stageApi.getWorkspaceSlice(originWorkspaceId);
          const matchedCard = targetViewId
            ? slice.cards.find((c) => c.viewId === targetViewId || c.id === targetViewId)
            : undefined;
          const matchedSummary = targetViewId
            ? stageRoutingSummary.activeStageViews.find((v) => v.viewId === targetViewId)
            : undefined;
          const modality: 'phytory_ui' | 'artifact' = hint.modality === 'artifact'
            || matchedSummary?.surface === 'artifact'
            ? 'artifact'
            : 'phytory_ui';
          const targetArtifactId = hint.target.mode === 'edit' ? (hint.target.artifactId ?? null) : null;
          stageApi.setActiveTurnRouting(originWorkspaceId, {
            turnId,
            sessionId: boundSessionId,
            modality,
            targetMode: hint.target.mode,
            targetViewId,
            targetTitle: matchedCard?.title ?? matchedSummary?.title ?? null,
            artifactId: targetArtifactId ?? matchedSummary?.artifactId ?? null,
            startedAt: nowFn(),
          });
          if (modality === 'artifact') {
            stageApi.upsertStreamingArtifactSkeleton(originWorkspaceId, {
              turnId,
              sessionId: boundSessionId,
              artifactId: targetArtifactId ?? matchedSummary?.artifactId ?? null,
              viewId: targetViewId,
              title: matchedCard?.title ?? matchedSummary?.title ?? (input.displayPrompt.trim().split('\n')[0]?.slice(0, 48) || null),
              mode: hint.target.mode,
            });
          }
        };

        const projectStreamingArtifactTouchesToStage = (rawPaths: readonly string[]) => {
          if (rawPaths.length === 0) return;
          const touches = extractArtifactTouchesFromPaths(rawPaths);
          if (touches.length === 0) return;
          const stageApi = getStageStore().getState();
          for (const touch of touches) {
            const targetWs = originWorkspaceId;
            const slice = stageApi.getWorkspaceSlice(targetWs);
            const existing = slice.cards
              .map((c) => ({ card: c, ref: extractGenerativeArtifactRefFromCard(c) }))
              .find((entry) => entry.ref?.artifactId === touch.artifactId);
            stageApi.upsertStreamingArtifactSkeleton(targetWs, {
              turnId,
              sessionId: touch.sessionId ?? boundSessionId,
              artifactId: touch.artifactId,
              viewId: existing?.ref?.viewId ?? `artifact-${touch.artifactId}`,
              title: existing?.card.title ?? touch.artifactId,
              mode: existing ? 'edit' : 'new',
            });
          }
        };

        const lastStreamUiCodeByViewId = new Map<string, string>();
        const projectStreamingTextToStage = (text: string) => {
          if (!text || (!text.includes('```') && !text.includes('~~~'))) return;
          const turnUiHint = resolvedMount.turnUiHint;
          const turnUiEditViewId = turnUiHint?.target.mode === 'edit' ? (turnUiHint.target.viewId ?? null) : null;
          const extracted = extractStreamingGenerativeFences(text, {
            turnIndex: expectedTurnIndex,
            turnUiEditViewId,
            fallbackTitle: input.displayPrompt,
          });
          const stageApi = getStageStore().getState();
          for (const fence of extracted.uiFences) {
            const sig = `${fence.title}\u0000${fence.span ?? ''}\u0000${fence.code}`;
            if (lastStreamUiCodeByViewId.get(fence.viewId) === sig) continue;
            const res = stageApi.upsertGenerativeStageView(originWorkspaceId, {
              viewId: fence.viewId,
              title: fence.title,
              ...(fence.span ? { span: fence.span } : {}),
              code: fence.code,
              badge: DEFAULT_GENERATIVE_EXPLORATION_BADGE_ZH,
              sessionId: boundSessionId,
              isStreaming: true,
              streamTurnId: turnId,
            });
            if (res.applied) {
              lastStreamUiCodeByViewId.set(fence.viewId, sig);
            }
          }
          for (const artFence of extracted.artifactFences) {
            const desc = artFence.descriptor;
            const slice = stageApi.getWorkspaceSlice(originWorkspaceId);
            const existing = desc?.artifactId
              ? slice.cards.find((c) => extractGenerativeArtifactRefFromCard(c)?.artifactId === desc.artifactId)
              : undefined;
            stageApi.upsertStreamingArtifactSkeleton(originWorkspaceId, {
              turnId,
              sessionId: boundSessionId,
              artifactId: desc?.artifactId ?? null,
              viewId: desc?.viewId ?? null,
              title: desc?.title ?? (input.displayPrompt.trim().split('\n')[0]?.slice(0, 48) || null),
              mode: existing ? 'edit' : 'new',
            });
          }
        };

        const runMountForSession = async (targetSid: string | null) => {
          const fastDecisionConfig = resolveFastDecisionEngineConfig(useWorkbench.getState());
          const outcome = await runDynamicSkillMountForTurn({
            agentPreset: input.agentPreset,
            displayPrompt: input.displayPrompt,
            mountPrompt: input.outgoingPrompt,
            sessionId: targetSid,
            workspaceId: originWorkspaceId,
            workspaceSignals: input.workspaceSignals,
            activeStageViews: stageRoutingSummary.activeStageViews,
            focusedStageViewId: stageRoutingSummary.focusedStageViewId,
            citedStageViewId: stageRoutingSummary.citedStageViewId,
            ...fastDecisionConfig,
            knownSkills: input.knownSkills,
            signal: abortController.signal,
            host,
            onStateChange: (state) => {
              resolvedMount = state;
              if (!isStillActiveTurn()) return;
              syncTurnUiRoutingToStage(state);
              const visibleMount = (state.phase === 'idle' || state.phase === 'skipped') && !state.turnUiHint
                ? null
                : state;
              updateEntry(boundKey, boundSessionId, (prev) => (
                prev.streamingMount === visibleMount
                  ? prev
                  : { ...prev, streamingMount: visibleMount }
              ));
            },
            checkAbort: checkNotCancelled,
          });
          resolvedMount = outcome.resolved;
          if (isStillActiveTurn()) {
            syncTurnUiRoutingToStage(outcome.resolved);
          }
        };

        if (useNativeObserver) {
          const finalizedSessionId = await alignBlankSessionPreset({
            sessionId: initialSessionId,
            turnsCount: expectedTurnIndex,
            recordedAgentPreset,
            targetAgentPreset: input.agentPreset,
            workspaceId: originWorkspaceId,
            cwd: input.cwd,
            host,
            checkNotCancelled,
            onSessionSelected: applySelectedSession,
          });
          checkNotCancelled();

          resetStageCitationsBeforeSubmit();
          await runMountForSession(finalizedSessionId);
          checkNotCancelled();

          let resolveTurnDone!: () => void;
          const turnDonePromise = new Promise<void>((resolve) => {
            resolveTurnDone = resolve;
          });
          let sawRunning = false;
          let settled = false;
          const finishTurn = () => {
            if (settled) return;
            settled = true;
            resolveTurnDone();
          };
          finishTurnResolver = finishTurn;

          const observer = await host.observeSession(finalizedSessionId, (snapshot) => {
            if (settled || !isStillActiveTurn()) return;
            activeInteraction = snapshot.interaction;
            const latestLive = snapshot.liveAnswers?.at(-1)?.text;
            if (typeof latestLive === 'string') {
              updateEntry(boundKey, boundSessionId, (prev) => (
                prev.streamText === latestLive
                  ? prev
                  : { ...prev, streamText: latestLive }
              ));
              projectStreamingTextToStage(latestLive);
            }
            const mappedApproval = mapHostInteractionToApproval(snapshot.interaction);
            applyApprovalsUpdate(() => (mappedApproval ? [mappedApproval] : []));
            if (snapshot.running) {
              sawRunning = true;
            } else if (sawRunning || snapshot.removed || snapshot.error) {
              finishTurn();
            }
          });
          activeObserver = observer;
          checkNotCancelled();

          const submitResult = await observer.submit(
            input.outgoingPrompt,
            async () => { /* session id already tracked */ },
            undefined,
            undefined,
            {
              agentPreset: input.agentPreset,
              model: toCanvasModelId(input.model),
              ...(normalizedReasoningEffort ? { reasoningEffort: normalizedReasoningEffort } : {}),
              ...(input.screenInkAttachments && input.screenInkAttachments.length > 0
                ? { attachments: input.screenInkAttachments }
                : {}),
            },
          );
          if (!submitResult.accepted) {
            throw new Error(submitResult.error || '宿主未接受本次会话输入');
          }

          const continuedSameSession = finalizedSessionId === initialSessionId && initialEvents.length > 0;
          const poller = createIncrementalSessionPoller({
            sessionId: finalizedSessionId,
            host,
            ...(continuedSameSession ? { initialEvents, initialSeq } : {}),
          });
          const pollStartedAt = nowFn();
          const delayFn = input.pollDelayMs ?? nextTurnPollDelayMs;

          const emitPollUpdate = (update: IncrementalSessionPollUpdate, forceEmit = false) => {
            if (!forceEmit && !update.gotNewEvents && update.fallbackLogText === undefined) return;
            if (!forceEmit && Array.isArray(update.allEvents) && update.allEvents.length > 0) {
              const turnOnlyEvents = update.allEvents.filter((evt) => {
                const seq = typeof evt.seq === 'number' ? evt.seq : 0;
                return seq > initialSeq;
              });
              const touchPaths = extractArtifactTouchPathsFromSessionEvents(turnOnlyEvents);
              projectStreamingArtifactTouchesToStage(touchPaths);
            }
            applySessionSnapshot({
              sessionId: finalizedSessionId,
              parsedSession: update.parsedSession,
              ...(update.allEvents ? { events: update.allEvents } : {}),
              ...(update.fallbackLogText !== undefined ? { logText: update.fallbackLogText } : {}),
              nextSeq: update.nextSeq,
              autoRefresh: true,
              includeTurnEndProjections: forceEmit,
            });
          };

          const scheduleNextPoll = () => {
            if (settled || cancelled || !isStillActiveTurn()) return;
            pollTimer = setTimeout(() => {
              void (async () => {
                if (settled || cancelled || !isStillActiveTurn()) return;
                try {
                  const update = await poller.pollOnce();
                  if (!settled && !cancelled && isStillActiveTurn()) {
                    emitPollUpdate(update, false);
                  }
                } catch { /* transient poll failure */ }
                scheduleNextPoll();
              })();
            }, delayFn(nowFn() - pollStartedAt));
          };
          scheduleNextPoll();

          await turnDonePromise;
          releaseObserver();

          if (!cancelled && isStillActiveTurn()) {
            let syncedIncrementally = false;
            try {
              const finalUpdate = await poller.pollOnce();
              if (finalUpdate.usedIncremental) {
                emitPollUpdate(finalUpdate, true);
                const lastTurn = finalUpdate.parsedSession.turns.at(-1);
                syncedIncrementally = Boolean(
                  finalUpdate.parsedSession.turns.length > expectedTurnIndex
                  && (lastTurn?.finished === true || lastTurn?.endSeq !== undefined),
                );
              } else if (finalUpdate.fallbackLogText !== undefined) {
                emitPollUpdate(finalUpdate, true);
                syncedIncrementally = true;
              }
            } catch {
              syncedIncrementally = false;
            }
            if (!syncedIncrementally && isStillActiveTurn()) {
              const { logText, session } = await loadHostSessionLogWithMeta(finalizedSessionId, host);
              const { events, parsed, lastSeq } = parseSessionEventsFromLogText(logText, finalizedSessionId);
              applySessionSnapshot({
                sessionId: finalizedSessionId,
                parsedSession: parsed,
                events,
                logText,
                sessionMeta: session,
                nextSeq: lastSeq,
                autoRefresh: true,
              });
            }
          }
        } else {
          // Fallback transport: same-origin `/thoughtdag/api/stream` (forwarding ADR-0010 `reasoningEffort`).
          if (typeof host.streamTurnFallback !== 'function') {
            throw new Error('当前宿主不支持流式会话发送');
          }
          const streamTargetSessionId = (
            initialSessionId
            && expectedTurnIndex === 0
            && recordedAgentPreset
            && recordedAgentPreset !== input.agentPreset
          )
            ? null
            : initialSessionId;

          resetStageCitationsBeforeSubmit();
          await runMountForSession(streamTargetSessionId);
          checkNotCancelled();

          let streamedSessionId = streamTargetSessionId;
          const result = await host.streamTurnFallback({
            question: input.outgoingPrompt,
            sessionId: streamTargetSessionId,
            cwd: input.cwd,
            model: toSettingsModelId(input.model),
            agentPreset: input.agentPreset,
            ...(normalizedReasoningEffort ? { reasoningEffort: normalizedReasoningEffort } : {}),
            handlers: {
              signal: abortController.signal,
              onText: (_chunk, full) => {
                if (!isStillActiveTurn()) return;
                updateEntry(boundKey, boundSessionId, (prev) => (
                  prev.streamText === full ? prev : { ...prev, streamText: full }
                ));
                projectStreamingTextToStage(full);
              },
              onTool: (tool) => {
                if (!isStillActiveTurn()) return;
                const hint = `${tool.name}: ${tool.query}`;
                updateEntry(boundKey, boundSessionId, (prev) => (
                  prev.activeToolHint === hint ? prev : { ...prev, activeToolHint: hint }
                ));
                if (typeof tool.query === 'string' && tool.query.includes('.phytory/artifacts/')) {
                  projectStreamingArtifactTouchesToStage([tool.query]);
                }
              },
              onSession: (nextSid) => {
                streamedSessionId = nextSid;
                if (nextSid !== boundSessionId) {
                  applySelectedSession(nextSid);
                }
              },
              onApproval: (approval) => {
                applyApprovalsUpdate((prev) => [...prev.filter((item) => item.id !== approval.id), approval]);
              },
              onApprovalDecided: ({ id }) => {
                applyApprovalsUpdate((prev) => prev.filter((item) => item.id !== id));
              },
            },
          });

          const finalSid = normalizeOptionalId(result.sessionId ?? streamedSessionId);
          if (finalSid && !cancelled && isStillActiveTurn()) {
            if (finalSid !== boundSessionId) {
              applySelectedSession(finalSid);
            }
            const { logText, session } = await loadHostSessionLogWithMeta(finalSid, host);
            const { events, parsed, lastSeq } = parseSessionEventsFromLogText(logText, finalSid);
            applySessionSnapshot({
              sessionId: finalSid,
              parsedSession: parsed,
              events,
              logText,
              sessionMeta: session,
              nextSeq: lastSeq,
              autoRefresh: true,
            });
          }
        }

        const wasCancelled = cancelled || !isStillActiveTurn();
        if (!wasCancelled) {
          if (resolvedMount.phase !== 'idle' && resolvedMount.phase !== 'skipped') {
            updateEntry(boundKey, boundSessionId, (prev) => ({
              ...prev,
              turnMountsByIndex: Object.freeze({
                ...prev.turnMountsByIndex,
                [expectedTurnIndex]: resolvedMount,
              }),
            }));
          }

          // Q10=A: Refresh host metadata on turn completion so host-generated/updated titles sync.
          if (boundSessionId) {
            const latestMeta = await readHostSessionMeta(boundSessionId, host).catch(() => null);
            if (latestMeta && isStillActiveTurn()) {
              updateEntry(boundKey, boundSessionId, (prev) => {
                const hostHasTitle = Boolean(latestMeta.title?.trim());
                return {
                  ...prev,
                  hostSessionMeta: latestMeta,
                  ...(hostHasTitle && prev.titleSyncStatus === 'synced'
                    ? { localFallbackTitle: null, titleSyncError: null }
                    : {}),
                };
              });
            }
          }

          // Q9=A: Refresh visible stage metadata immediately; defer off-screen reload until visible.
          if (isStillActiveTurn()) {
            const stage = getStageStore().getState();
            if (isStageVisible(originWorkspaceId)) {
              void stage.loadWorkspaceStage(originWorkspaceId, { forceRefresh: true });
            } else {
              stage.markStagePendingRefresh(originWorkspaceId, { reloadStage: true });
            }
          }
        }

        input.onTurnSettled?.({
          sessionId: boundSessionId,
          originWorkspaceId,
          cancelled: wasCancelled,
        });

        return {
          ok: true,
          sessionId: boundSessionId,
          transport,
          resolvedMount,
          cancelled: wasCancelled,
        };
      } catch (error) {
        releaseObserver();
        const aborted = (
          cancelled
          || !isStillActiveTurn()
          || error instanceof SessionTurnCancelledError
          || (error as { name?: string } | null)?.name === 'AbortError'
        );
        if (aborted) {
          input.onTurnSettled?.({
            sessionId: boundSessionId,
            originWorkspaceId,
            cancelled: true,
          });
          return {
            ok: true,
            sessionId: boundSessionId,
            transport,
            resolvedMount,
            cancelled: true,
          };
        }

        const message = error instanceof Error ? error.message : '发送消息失败';
        updateEntry(boundKey, boundSessionId, (prev) => ({
          ...prev,
          sendError: message,
        }));

        // Scoped draft error recovery: restore ONLY into the originating session scope.
        const restoreText = input.restoreDraftOnError;
        if (restoreText && !getSessionComposerDraft(originWorkspaceId, boundSessionId)) {
          setSessionComposerDraft(originWorkspaceId, boundSessionId, restoreText);
        }
        input.onErrorRecovery?.({
          sessionId: boundSessionId,
          originWorkspaceId,
          error,
        });

        return {
          ok: false,
          sessionId: boundSessionId,
          transport,
          resolvedMount,
          reason: 'error',
          error: message,
        };
      } finally {
        releaseObserver();
        getStageStore().getState().clearActiveTurnStreaming(originWorkspaceId, turnId);
        const activeRt = runtimeByKey.get(boundKey);
        if (activeRt && activeRt.turnToken === myToken) {
          activeRt.activeTurn = null;
          updateEntry(boundKey, boundSessionId, (prev) => ({
            ...prev,
            sending: false,
            startedAt: null,
            streamText: '',
            streamingMount: null,
            activeToolHint: null,
            confirmNewWhileStreaming: false,
            approvals: prev.approvals.length > 0 ? Object.freeze([]) : prev.approvals,
            firstApprovalAt: null,
          }));
        }
      }
    },

    async cancelTurn(sessionId) {
      const key = normalizeSessionTurnKey(sessionId);
      const rt = ensureRuntime(key);
      // Advance turnToken immediately so any pre-observer or in-flight async callbacks bail out.
      rt.turnToken = ++nextTurnToken;
      const activeTurn = rt.activeTurn;
      rt.activeTurn = null;
      if (activeTurn) {
        await activeTurn.abort();
      }
      if (snapshotsByKey.has(key)) {
        updateEntry(key, normalizeOptionalId(sessionId), (prev) => ({
          ...prev,
          sending: false,
          startedAt: null,
          streamText: '',
          activeToolHint: null,
          streamingMount: null,
          confirmNewWhileStreaming: false,
          approvals: Object.freeze([]),
          firstApprovalAt: null,
        }));
      }
    },

    async answerApproval(sessionId, approval, decision) {
      const key = normalizeSessionTurnKey(sessionId);
      const activeTurn = runtimeByKey.get(key)?.activeTurn ?? null;
      if (activeTurn) {
        await activeTurn.answerApproval(approval, decision);
        return;
      }
      await answerHostApproval({ approval, decision }, getHost());
      updateEntry(key, normalizeOptionalId(sessionId), (prev) => {
        const remaining = prev.approvals.filter((item) => item.id !== approval.id);
        const hasAnswerable = remaining.some(isAnswerableSessionApproval);
        return {
          ...prev,
          approvals: Object.freeze(remaining),
          firstApprovalAt: hasAnswerable ? prev.firstApprovalAt : null,
        };
      });
    },

    async answerApprovalForm(sessionId, approval, answers) {
      const key = normalizeSessionTurnKey(sessionId);
      const activeTurn = runtimeByKey.get(key)?.activeTurn ?? null;
      if (activeTurn) {
        await activeTurn.answerApprovalForm(approval, answers);
        return;
      }
      await answerHostApproval({ approval, answers }, getHost());
      updateEntry(key, normalizeOptionalId(sessionId), (prev) => {
        const remaining = prev.approvals.filter((item) => item.id !== approval.id);
        const hasAnswerable = remaining.some(isAnswerableSessionApproval);
        return {
          ...prev,
          approvals: Object.freeze(remaining),
          firstApprovalAt: hasAnswerable ? prev.firstApprovalAt : null,
        };
      });
    },

    forkSession(sessionId, forkOptions) {
      return forkHostSession(sessionId, forkOptions, getHost());
    },

    openNativeSession(sessionId) {
      const host = getHost();
      return typeof host.openNativeSession === 'function' ? host.openNativeSession(sessionId) : false;
    },

    async renameSessionTitle(sessionId, nextTitle) {
      const clean = nextTitle.trim();
      if (!clean) {
        return { ok: false, synced: false, error: '会话标题不能为空' };
      }
      const normalizedSid = normalizeOptionalId(sessionId);
      const key = normalizeSessionTurnKey(normalizedSid);

      // Unsaved '__new__' session: hold pending title until the host assigns a real sessionId.
      if (!normalizedSid) {
        updateEntry(NEW_SESSION_KEY, null, (prev) => ({
          ...prev,
          localFallbackTitle: clean,
          titleSyncStatus: 'local-only',
          titleSyncError: null,
        }));
        return { ok: true, synced: false };
      }

      try {
        const host = getHost();
        await renameHostSession(normalizedSid, clean, host);
        const refreshedMeta = await readHostSessionMeta(normalizedSid, host).catch(() => null);
        updateEntry(key, normalizedSid, (prev) => {
          const nextMeta: HostSession = refreshedMeta
            ? { ...refreshedMeta, title: refreshedMeta.title?.trim() || clean }
            : {
                id: normalizedSid,
                title: clean,
                cwd: prev.hostSessionMeta?.cwd ?? prev.sessionData.parsed.cwd ?? null,
                createdAt: prev.hostSessionMeta?.createdAt ?? null,
                mtime: nowFn(),
                seq: prev.hostSessionMeta?.seq ?? null,
                live: prev.hostSessionMeta?.live ?? true,
              };
          return {
            ...prev,
            hostSessionMeta: nextMeta,
            localFallbackTitle: null,
            titleSyncStatus: 'synced',
            titleSyncError: null,
          };
        });
        return { ok: true, synced: true };
      } catch (error) {
        const unsupported = isHostSessionRenameUnsupportedError(error);
        const detail = error instanceof Error && error.message ? error.message : '重命名同步失败';
        const displayError = unsupported
          ? '仅本机显示 · 未同步'
          : `仅本机显示 · 未同步（${detail}）`;
        updateEntry(key, normalizedSid, (prev) => ({
          ...prev,
          localFallbackTitle: clean,
          titleSyncStatus: unsupported ? 'local-only' : 'error',
          titleSyncError: displayError,
        }));
        return {
          ok: false,
          synced: false,
          ...(unsupported ? { unsupported: true } : {}),
          error: detail,
        };
      }
    },

    async handleHostSessionRenamed(sessionId, title) {
      const normalizedSid = normalizeOptionalId(sessionId);
      if (!normalizedSid) return;
      const clean = typeof title === 'string' && title.trim() ? title.trim() : null;
      const host = getHost();
      const refreshedMeta = await readHostSessionMeta(normalizedSid, host).catch(() => null);
      const authoritativeTitle = refreshedMeta?.title?.trim() || clean;
      if (!authoritativeTitle && !snapshotsByKey.has(normalizedSid)) return;

      updateEntry(normalizedSid, normalizedSid, (prev) => {
        const nextMeta: HostSession = refreshedMeta
          ? {
              ...refreshedMeta,
              ...(authoritativeTitle ? { title: authoritativeTitle } : {}),
            }
          : {
              id: normalizedSid,
              title: authoritativeTitle,
              cwd: prev.hostSessionMeta?.cwd ?? prev.sessionData.parsed.cwd ?? null,
              createdAt: prev.hostSessionMeta?.createdAt ?? null,
              mtime: nowFn(),
              seq: prev.hostSessionMeta?.seq ?? null,
              live: prev.hostSessionMeta?.live ?? true,
            };
        return {
          ...prev,
          hostSessionMeta: nextMeta,
          localFallbackTitle: null,
          titleSyncStatus: 'synced',
          titleSyncError: null,
        };
      });
    },

    setStageContextPreviewOpen(sessionId, open) {
      const key = normalizeSessionTurnKey(sessionId);
      const current = snapshotsByKey.get(key);
      if (!current && !open) return;
      if (current && current.stageContextPreviewOpen === open) return;
      updateEntry(key, normalizeOptionalId(sessionId), (prev) => ({
        ...prev,
        stageContextPreviewOpen: open,
      }));
    },

    setConfirmNewWhileStreaming(sessionId, open) {
      const key = normalizeSessionTurnKey(sessionId);
      const current = snapshotsByKey.get(key);
      if (!current && !open) return;
      if (current && current.confirmNewWhileStreaming === open) return;
      updateEntry(key, normalizeOptionalId(sessionId), (prev) => ({
        ...prev,
        confirmNewWhileStreaming: open,
      }));
    },

    clearSendError(sessionId) {
      const key = normalizeSessionTurnKey(sessionId);
      const current = snapshotsByKey.get(key);
      if (!current || current.sendError === null) return;
      updateEntry(key, normalizeOptionalId(sessionId), (prev) => ({
        ...prev,
        sendError: null,
      }));
    },

    resetNewSessionEntry() {
      const had = snapshotsByKey.has(NEW_SESSION_KEY);
      snapshotsByKey.delete(NEW_SESSION_KEY);
      runtimeByKey.delete(NEW_SESSION_KEY);
      if (had) {
        notifyKeys([NEW_SESSION_KEY]);
      }
    },

    seedSessionSnapshot(sessionId, seed) {
      const normalizedSid = normalizeOptionalId(sessionId);
      const key = normalizeSessionTurnKey(normalizedSid);
      const sessionData = seed.logText !== undefined
        ? buildSessionViewDataFromLog(seed.logText, normalizedSid)
        : (snapshotsByKey.get(key)?.sessionData ?? EMPTY_SESSION_VIEW_DATA);
      const originWorkspaceId = seed.workspaceId !== undefined
        ? normalizeOptionalId(seed.workspaceId)
        : (snapshotsByKey.get(key)?.originWorkspaceId ?? null);
      const approvals = seed.approvals !== undefined
        ? Object.freeze([...seed.approvals])
        : (snapshotsByKey.get(key)?.approvals ?? Object.freeze([]));
      const hasAnswerable = approvals.some(isAnswerableSessionApproval);
      const sending = seed.sending ?? false;

      const updated = updateEntry(key, normalizedSid, (prev) => ({
        ...prev,
        sessionKey: key,
        sessionId: normalizedSid,
        originWorkspaceId,
        sending,
        startedAt: seed.startedAt !== undefined ? seed.startedAt : (sending ? (prev.startedAt ?? nowFn()) : null),
        streamText: seed.streamText ?? '',
        activeToolHint: seed.activeToolHint ?? null,
        sendError: seed.sendError ?? null,
        approvals,
        firstApprovalAt: seed.firstApprovalAt !== undefined
          ? seed.firstApprovalAt
          : (hasAnswerable ? (prev.firstApprovalAt ?? nowFn()) : null),
        streamingMount: seed.streamingMount !== undefined ? seed.streamingMount : null,
        turnMountsByIndex: seed.turnMountsByIndex !== undefined
          ? Object.freeze({ ...seed.turnMountsByIndex })
          : prev.turnMountsByIndex,
        sessionData,
        hostSessionMeta: seed.hostSessionMeta !== undefined ? seed.hostSessionMeta : prev.hostSessionMeta,
        loadingLog: seed.loadingLog ?? false,
        loadError: seed.loadError ?? null,
        localFallbackTitle: seed.localFallbackTitle !== undefined ? seed.localFallbackTitle : null,
        titleSyncStatus: seed.titleSyncStatus ?? 'synced',
        titleSyncError: seed.titleSyncError ?? null,
        stageContextPreviewOpen: seed.stageContextPreviewOpen ?? prev.stageContextPreviewOpen,
        confirmNewWhileStreaming: seed.confirmNewWhileStreaming ?? false,
      }));

      if (seed.logText && seed.ingestStageEvents !== false && sessionData.rawEvents.length > 0) {
        getStageStore().getState().ingestSessionLogEvents(originWorkspaceId, sessionData.rawEvents, {
          autoRefresh: false,
          deferQueries: !isStageVisible(originWorkspaceId),
          sessionId: sessionData.parsed.sessionId ?? normalizedSid,
        });
      }

      return updated;
    },

    reset() {
      const affectedKeys = [...snapshotsByKey.keys()];
      for (const rt of runtimeByKey.values()) {
        if (rt.activeTurn) {
          try { void rt.activeTurn.abort(); } catch { /* ignore */ }
        }
      }
      snapshotsByKey.clear();
      runtimeByKey.clear();
      cachedActivities = Object.freeze([]);
      cachedSidebarStatuses = Object.freeze({});
      if (affectedKeys.length > 0 || globalListeners.size > 0) {
        notifyKeys(affectedKeys);
      }
    },
  };

  return registry;
}

export const sessionTurnRegistry: SessionTurnRegistry = createSessionTurnRegistry();

// Listen for sidebar session rename events dispatched from the host sidebar shell (Q10=A).
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('wb-session-renamed', (event: Event) => {
    const detail = (event as CustomEvent<{ sessionId?: unknown; title?: unknown }>).detail;
    const sessionId = typeof detail?.sessionId === 'string' ? detail.sessionId : '';
    const title = typeof detail?.title === 'string' ? detail.title : undefined;
    if (sessionId) {
      void sessionTurnRegistry.handleHostSessionRenamed(sessionId, title);
    }
  });
}

export function useSessionTurnSnapshot(
  sessionId: string | null | undefined,
  registry: SessionTurnRegistry = sessionTurnRegistry,
): SessionTurnSnapshot {
  const key = normalizeSessionTurnKey(sessionId);
  const subscribe = useCallback(
    (onStoreChange: () => void) => registry.subscribeSession(key, onStoreChange),
    [registry, key],
  );
  const getSnapshot = useCallback(
    () => registry.getSessionSnapshot(key),
    [registry, key],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useSessionTurnActivities(
  registry: SessionTurnRegistry = sessionTurnRegistry,
): readonly SessionTurnActivityEntry[] {
  const subscribe = useCallback(
    (onStoreChange: () => void) => registry.subscribe(onStoreChange),
    [registry],
  );
  const getSnapshot = useCallback(
    () => registry.getActiveActivities(),
    [registry],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useSidebarSessionActivities(
  registry: SessionTurnRegistry = sessionTurnRegistry,
): Readonly<Record<string, SidebarSessionActivityStatus>> {
  const subscribe = useCallback(
    (onStoreChange: () => void) => registry.subscribe(onStoreChange),
    [registry],
  );
  const getSnapshot = useCallback(
    () => registry.getSidebarSessionStatuses(),
    [registry],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
