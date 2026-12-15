import { useSyncExternalStore } from 'react';
import { create } from 'zustand';
import { defaultWorkbench, type WorkbenchStoreInstance } from '../../store.ts';
import { registerDraftPassModeChangeListener } from '../canvas-drafts.ts';
import { decodeCanvasExecution, type CanvasExecution, type ResearchQuestionReply } from '../canvas-execution-state.ts';
import type { CanvasHostObserver, CanvasHostSnapshot } from '../host-bridge.ts';
import type { StorageLike } from '../host-environment-port.ts';
import { extractSessionQaRounds, type SessionQaRound } from '../session-qa-rounds.ts';
import type { ParsedSession } from '../session-turns.ts';
import type {
  BranchSendView,
  CanvasExecutionView,
  CanvasTurnStateSnapshot,
  LiveSessionQaState,
  RunningTurnTrailEntry,
  SessionCarryBlockedInfo,
} from './types.ts';

// ---------------------------------------------------------------------------
// Canonical (projectId, nodeId) key codec
// ---------------------------------------------------------------------------

export const executionKey = (projectId: string, nodeId: string): string => JSON.stringify([projectId, nodeId]);

export function parseExecutionKey(key: string): [string, string] | null {
  try {
    const parsed: unknown = JSON.parse(key);
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === 'string' && typeof parsed[1] === 'string') {
      return [parsed[0], parsed[1]];
    }
  } catch { /* malformed key */ }
  return null;
}

function activeWorkbenchProjectId(store: WorkbenchStoreInstance = defaultWorkbench): string {
  try {
    return store.store.getState().projectId ?? '';
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------------
// Synchronous durable localStorage receipt journal (absorbed from canvas-execution-store.ts)
// ---------------------------------------------------------------------------

const JOURNAL_KEY = 'phytory.canvas-executions.v1';
const journalListeners = new Set<() => void>();

export function subscribeCanvasExecutionReceipts(listener: () => void): () => void {
  journalListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === JOURNAL_KEY || event.key === null) listener();
  };
  globalThis.addEventListener?.('storage', onStorage);
  return () => {
    journalListeners.delete(listener);
    globalThis.removeEventListener?.('storage', onStorage);
  };
}

/** Receipt identity only. Free-text errors/reasons can contain prompts or secrets. */
function receipt(execution: CanvasExecution): CanvasExecution {
  const {
    version,
    projectId,
    nodeId,
    attemptId,
    startedAt,
    delivery,
    observation,
    sessionId,
    requestId,
    userMessageId,
    turn,
    turnSeq,
    endSeq,
    task,
    questionReply,
    questionReplies,
    associationIntent,
  } = execution;
  const sanitizedReplies = Array.isArray(questionReplies) && questionReplies.length > 0
    ? questionReplies.map(item => ({ ...item, answers: [], error: undefined }))
    : undefined;
  return {
    version,
    projectId,
    nodeId,
    attemptId,
    startedAt,
    delivery,
    observation,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(requestId === undefined ? {} : { requestId }),
    ...(userMessageId === undefined ? {} : { userMessageId }),
    ...(turn === undefined ? {} : { turn }),
    ...(turnSeq === undefined ? {} : { turnSeq }),
    ...(endSeq === undefined ? {} : { endSeq }),
    ...(task
      ? {
        task: {
          taskId: task.taskId,
          maxCalls: task.maxCalls,
          deadlineMs: task.deadlineMs,
          ...(task.protocol ? { protocol: task.protocol } : {}),
          ...(task.datasetVersion ? { datasetVersion: task.datasetVersion } : {}),
          ...(task.compareExplanations === undefined ? {} : { compareExplanations: task.compareExplanations }),
        },
      }
      : {}),
    ...(associationIntent
      ? {
        associationIntent: {
          version: associationIntent.version,
          projectName: associationIntent.projectName,
          state: associationIntent.state,
        },
      }
      : {}),
    ...(questionReply ? { questionReply: { ...questionReply, answers: [], error: undefined } } : {}),
    ...(sanitizedReplies ? { questionReplies: sanitizedReplies } : {}),
  };
}

/** In-flight delivery decodes as unknown; reading this index never resubmits. */
export function listCanvasExecutions(executionJournal?: StorageLike): CanvasExecution[] {
  const storage = executionJournal ?? globalThis.localStorage;
  const raw = storage.getItem(JOURNAL_KEY);
  if (raw === null) return [];
  const entries: unknown = JSON.parse(raw);
  if (!Array.isArray(entries)) throw new Error('本地执行回执索引无法读取');
  return entries.map(entry => {
    const decoded = decodeCanvasExecution(entry);
    if (decoded === undefined) throw new Error('本地执行回执索引包含无效记录');
    return receipt(decoded);
  });
}

/** Synchronous durable boundary: storage errors must stop prompt admission. */
export function journalCanvasExecution(execution: CanvasExecution, executionJournal?: StorageLike): void {
  if (decodeCanvasExecution(execution) === undefined) throw new Error('执行回执无效');
  const storage = executionJournal ?? globalThis.localStorage;
  const entries = listCanvasExecutions(storage);
  const index = entries.findIndex(
    entry => entry.projectId === execution.projectId
      && entry.nodeId === execution.nodeId
      && entry.attemptId === execution.attemptId,
  );
  if (index < 0) entries.push(receipt(execution));
  else entries[index] = receipt(execution);
  storage.setItem(JOURNAL_KEY, JSON.stringify(entries));
  for (const listener of journalListeners) {
    try { listener(); } catch { /* readers own their errors */ }
  }
}

/** The journal survives deletion of the original local project or request. */
export async function persistCanvasExecution(
  execution: CanvasExecution,
  options?: { store?: WorkbenchStoreInstance; executionJournal?: StorageLike },
): Promise<boolean> {
  const owned = {
    ...receipt(execution),
    ...(execution.questionReply ? { questionReply: execution.questionReply } : {}),
    ...(Array.isArray(execution.questionReplies) && execution.questionReplies.length > 0
      ? { questionReplies: execution.questionReplies }
      : {}),
    ...(execution.taskStatus ? { taskStatus: execution.taskStatus } : {}),
    ...(execution.error === undefined ? {} : { error: execution.error }),
    ...(execution.endReason === undefined ? {} : { endReason: execution.endReason }),
  };
  journalCanvasExecution(owned, options?.executionJournal);
  const wb = options?.store ?? defaultWorkbench;
  return wb.updateCanvasProject(owned.projectId, graph => {
    const anchor = graph.nodes.find(node => node.id === owned.nodeId);
    if (!anchor || anchor.data.archived) return null;
    if (owned.task) {
      const draft = anchor.data.questionDraft;
      const prior = anchor.data.canvasExecution;
      if (!draft || draft.projectId !== owned.projectId || draft.requestId !== anchor.id
        || (prior && prior.attemptId !== owned.attemptId)
        || ((owned.sessionId || owned.requestId) && !prior)) {
        return null;
      }
    }
    return {
      ...graph,
      nodes: graph.nodes.map(node => {
        if (node.id !== owned.nodeId) return node;
        const previous = node.data.canvasExecution?.questionReply;
        const previousReplies = node.data.canvasExecution?.questionReplies ?? (previous ? [previous] : []);
        const reply = owned.questionReply;
        const incomingReplies = owned.questionReplies ?? (reply ? [reply] : []);
        const restoredReplies = incomingReplies.map(item => {
          if (item.answers.length > 0) return item;
          const match = previousReplies.find(
            prev => prev.key === item.key
              && prev.sessionId === item.sessionId
              && prev.requestId === item.requestId
              && prev.callId === item.callId,
          );
          return match ? { ...item, answers: match.answers } : item;
        });
        // The identity journal intentionally omits reply text. Recovering an
        // off-screen project must never erase its durable answer batch.
        const completeReply = reply && reply.answers.length === 0 && previous?.key === reply.key
          && previous.sessionId === reply.sessionId && previous.requestId === reply.requestId
          ? { ...reply, answers: previous.answers }
          : reply;
        const complete = {
          ...owned,
          ...(completeReply ? { questionReply: completeReply } : {}),
          ...(restoredReplies.length > 0 ? { questionReplies: restoredReplies } : {}),
        };
        return { ...node, data: { ...node.data, canvasExecution: complete } };
      }),
    };
  });
}

// ---------------------------------------------------------------------------
// Reactive Turn State Stores (referentially stable snapshots for React 19)
// ---------------------------------------------------------------------------

export const useCanvasExecutions = create<{
  views: Record<string, CanvasExecutionView>;
  recoveryError: string | null;
}>(() => ({ views: {}, recoveryError: null }));

export const useBranchSendState = create<{
  views: Record<string, BranchSendView>;
}>(() => ({ views: {} }));

const unifiedListeners = new Set<() => void>();
const unifiedSnapshotCache = new Map<string, CanvasTurnStateSnapshot>();
const EMPTY_TRAIL: readonly RunningTurnTrailEntry[] = Object.freeze([]);
const EMPTY_UNIFIED_SNAPSHOT: CanvasTurnStateSnapshot = Object.freeze({
  execution: undefined,
  branchSend: undefined,
  liveQa: null,
  runningTrail: EMPTY_TRAIL,
  carryBlock: null,
});

function invalidateUnifiedSnapshot(key?: string): void {
  if (key === undefined) {
    unifiedSnapshotCache.clear();
  } else {
    unifiedSnapshotCache.delete(key);
  }
  for (const listener of unifiedListeners) {
    try { listener(); } catch { /* ignore */ }
  }
}

useCanvasExecutions.subscribe(() => invalidateUnifiedSnapshot());
useBranchSendState.subscribe(() => invalidateUnifiedSnapshot());

export function publishBranchSendView(projectId: string, nodeId: string, view?: BranchSendView): void {
  const key = executionKey(projectId, nodeId);
  useBranchSendState.setState(state => {
    if (!view && !(key in state.views)) return state;
    const views = { ...state.views };
    if (view) views[key] = view;
    else delete views[key];
    return { views };
  });
}

/**
 * Evict stale `'waiting'` branch-send views for nodes in `projectId` whose
 * waiting intent was removed/reverted or whose node was deleted.
 * Uses `parseExecutionKey` rather than `${projectId}:` prefix slicing.
 */
export function evictStaleBranchSendWaitingViews(
  projectId: string,
  activeWaitingKeys: ReadonlySet<string>,
): void {
  const current = useBranchSendState.getState().views;
  let nextViews: Record<string, BranchSendView> | null = null;
  for (const [key, view] of Object.entries(current)) {
    if (view.state !== 'waiting' || activeWaitingKeys.has(key)) continue;
    const parsed = parseExecutionKey(key);
    if (!parsed || parsed[0] !== projectId) continue;
    if (!nextViews) nextViews = { ...current };
    delete nextViews[key];
  }
  if (nextViews) {
    useBranchSendState.setState({ views: nextViews });
  }
}

// ---------------------------------------------------------------------------
// Per-(projectId, nodeId) carry-block, live Q&A, and running trail stores
// ---------------------------------------------------------------------------

function resolveReadFromProjectMap<T>(
  map: Map<string, T>,
  latestProjectByNode: Map<string, string>,
  nodeId: string,
  explicitProjectId?: string,
): T | undefined {
  if (explicitProjectId !== undefined) {
    return map.get(executionKey(explicitProjectId, nodeId));
  }
  const activePid = activeWorkbenchProjectId();
  if (activePid !== '') {
    return map.get(executionKey(activePid, nodeId));
  }
  const unkeyed = map.get(executionKey('', nodeId));
  if (unkeyed !== undefined) return unkeyed;
  const latestPid = latestProjectByNode.get(nodeId);
  return latestPid !== undefined ? map.get(executionKey(latestPid, nodeId)) : undefined;
}

function resolveWriteProjectId(explicitProjectId?: string): string {
  return explicitProjectId ?? activeWorkbenchProjectId();
}

// 1. Session carry block
const carryBlockByKey = new Map<string, SessionCarryBlockedInfo>();
const carryBlockLatestProjectByNode = new Map<string, string>();
const carryBlockListeners = new Set<() => void>();

function emitCarryBlockChange(key?: string): void {
  invalidateUnifiedSnapshot(key);
  for (const listener of carryBlockListeners) {
    try { listener(); } catch { /* ignore */ }
  }
}

export function setSessionCarryBlock(nodeId: string, info: SessionCarryBlockedInfo, projectId?: string): void {
  const pid = resolveWriteProjectId(projectId);
  const key = executionKey(pid, nodeId);
  carryBlockByKey.set(key, info);
  carryBlockLatestProjectByNode.set(nodeId, pid);
  emitCarryBlockChange(key);
}

export function clearSessionCarryBlock(nodeId: string, projectId?: string): void {
  if (projectId !== undefined) {
    const key = executionKey(projectId, nodeId);
    if (!carryBlockByKey.delete(key)) return;
    emitCarryBlockChange(key);
    return;
  }
  const activePid = activeWorkbenchProjectId();
  if (activePid !== '') {
    const key = executionKey(activePid, nodeId);
    if (!carryBlockByKey.delete(key)) return;
    emitCarryBlockChange(key);
    return;
  }
  let deleted = false;
  const emptyKey = executionKey('', nodeId);
  if (carryBlockByKey.delete(emptyKey)) deleted = true;
  const latestPid = carryBlockLatestProjectByNode.get(nodeId);
  if (latestPid !== undefined) {
    if (carryBlockByKey.delete(executionKey(latestPid, nodeId))) deleted = true;
    carryBlockLatestProjectByNode.delete(nodeId);
  }
  if (deleted) emitCarryBlockChange();
}

export function getSessionCarryBlock(nodeId: string, projectId?: string): SessionCarryBlockedInfo | null {
  return resolveReadFromProjectMap(carryBlockByKey, carryBlockLatestProjectByNode, nodeId, projectId) ?? null;
}

export function subscribeSessionCarryBlock(listener: () => void): () => void {
  carryBlockListeners.add(listener);
  return () => { carryBlockListeners.delete(listener); };
}

registerDraftPassModeChangeListener((projectId, nodeId) => {
  clearSessionCarryBlock(nodeId, projectId);
});

// 2. Live Q&A state
export interface LiveQaEntry {
  state: LiveSessionQaState;
  observer?: CanvasHostObserver;
  store?: WorkbenchStoreInstance;
  logText: string;
  parsedSession?: ParsedSession | null;
}

const liveQaByKey = new Map<string, LiveQaEntry>();
const liveQaLatestProjectByNode = new Map<string, string>();
const liveQaListeners = new Set<() => void>();

function emitLiveQaChange(key?: string): void {
  invalidateUnifiedSnapshot(key);
  for (const listener of liveQaListeners) {
    try { listener(); } catch { /* ignore */ }
  }
}

export function getLiveQaEntry(nodeId: string, projectId?: string): LiveQaEntry | undefined {
  return resolveReadFromProjectMap(liveQaByKey, liveQaLatestProjectByNode, nodeId, projectId);
}

export function getLiveSessionQaState(nodeId: string, projectId?: string): LiveSessionQaState | null {
  return getLiveQaEntry(nodeId, projectId)?.state ?? null;
}

export function subscribeLiveSessionQaState(listener: () => void): () => void {
  liveQaListeners.add(listener);
  return () => { liveQaListeners.delete(listener); };
}

export function updateLiveQaForNode(
  nodeId: string,
  patch: {
    projectId?: string;
    sessionId?: string;
    observer?: CanvasHostObserver;
    store?: WorkbenchStoreInstance;
    interaction?: CanvasHostSnapshot['interaction'];
    logText?: string;
    parsedSession?: ParsedSession | null;
    replies?: ResearchQuestionReply[];
  },
): SessionQaRound[] {
  const pid = patch.projectId
    ?? patch.store?.store.getState().projectId
    ?? resolveWriteProjectId(patch.projectId);
  const key = executionKey(pid, nodeId);
  const prev = liveQaByKey.get(key);
  const sessionId = patch.sessionId ?? prev?.state.sessionId ?? '';
  const interaction = patch.interaction !== undefined ? patch.interaction : (prev?.state.interaction ?? null);
  const logText = patch.logText !== undefined ? patch.logText : (prev?.logText ?? '');
  const parsedSession = patch.parsedSession !== undefined ? patch.parsedSession : (prev?.parsedSession ?? null);
  const replies = patch.replies ?? prev?.state.replies ?? [];
  const rounds = extractSessionQaRounds({
    parsed: parsedSession,
    log: logText,
    activeInteraction: interaction,
    replies,
    sessionId,
  });
  liveQaByKey.set(key, {
    observer: patch.observer ?? prev?.observer,
    store: patch.store ?? prev?.store,
    logText,
    parsedSession,
    state: { sessionId, interaction, rounds, replies },
  });
  liveQaLatestProjectByNode.set(nodeId, pid);
  emitLiveQaChange(key);
  return rounds;
}

// 3. Running turn tool trail
const trailByKey = new Map<string, RunningTurnTrailEntry[]>();
const trailLatestProjectByNode = new Map<string, string>();
const trailListeners = new Set<() => void>();

export function setNodeTurnTrail(nodeId: string, entries: RunningTurnTrailEntry[], projectId?: string): void {
  const pid = resolveWriteProjectId(projectId);
  const key = executionKey(pid, nodeId);
  if (entries.length === 0) {
    if (!trailByKey.has(key)) return;
    trailByKey.delete(key);
  } else {
    const prev = trailByKey.get(key);
    const same = prev && prev.length === entries.length && prev.every((item, idx) => (
      item.seq === entries[idx].seq
      && item.status === entries[idx].status
      && item.tool === entries[idx].tool
      && item.detail === entries[idx].detail
    ));
    if (same) return;
    trailByKey.set(key, entries);
    trailLatestProjectByNode.set(nodeId, pid);
  }
  invalidateUnifiedSnapshot(key);
  for (const listener of trailListeners) {
    try { listener(); } catch { /* ignore */ }
  }
}

export function getRunningTurnTrail(nodeId: string, projectId?: string): RunningTurnTrailEntry[] {
  return resolveReadFromProjectMap(trailByKey, trailLatestProjectByNode, nodeId, projectId)
    ?? (EMPTY_TRAIL as RunningTurnTrailEntry[]);
}

export function subscribeRunningTurnTrail(listener: () => void): () => void {
  trailListeners.add(listener);
  return () => { trailListeners.delete(listener); };
}

// ---------------------------------------------------------------------------
// Unified reactive turn-state subscription (cached & referentially stable)
// ---------------------------------------------------------------------------

export function subscribeCanvasTurnState(listener: () => void): () => void {
  unifiedListeners.add(listener);
  return () => { unifiedListeners.delete(listener); };
}

export function getCanvasTurnSnapshot(projectId: string | null | undefined, nodeId: string): CanvasTurnStateSnapshot {
  if (!projectId) return EMPTY_UNIFIED_SNAPSHOT;
  const key = executionKey(projectId, nodeId);
  const cached = unifiedSnapshotCache.get(key);
  if (cached) return cached;
  const execution = useCanvasExecutions.getState().views[key];
  const branchSend = useBranchSendState.getState().views[key];
  const liveQa = liveQaByKey.get(key)?.state ?? null;
  const runningTrail = trailByKey.get(key) ?? EMPTY_TRAIL;
  const carryBlock = carryBlockByKey.get(key) ?? null;
  if (!execution && !branchSend && !liveQa && runningTrail.length === 0 && !carryBlock) {
    return EMPTY_UNIFIED_SNAPSHOT;
  }
  const snapshot: CanvasTurnStateSnapshot = Object.freeze({
    execution,
    branchSend,
    liveQa,
    runningTrail,
    carryBlock,
  });
  unifiedSnapshotCache.set(key, snapshot);
  return snapshot;
}

export function useCanvasTurnState(projectId: string | null | undefined, nodeId: string): CanvasTurnStateSnapshot {
  return useSyncExternalStore(
    subscribeCanvasTurnState,
    () => getCanvasTurnSnapshot(projectId, nodeId),
    () => EMPTY_UNIFIED_SNAPSHOT,
  );
}
