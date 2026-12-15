import type { CanvasComposerEntry } from '../canvas/canvas-draft-actions.tsx';
import type {
  GraphTransactionRecipe,
  GraphTransactionStateSlice,
  GraphWriteExpectation,
  GraphWriteResult,
} from './canvas-graph-transaction.ts';
import { getDefaultHostTurnPort, type HostTurnRuntimePort } from './host-turn-runtime.ts';
import type { WorkbenchGraph, WorkbenchNode } from './model.ts';
import {
  evidenceForTurn,
  identityForTurn,
  parseSessionJsonl,
  type SessionTurn,
} from './session-turns.ts';

export type SessionCopyTarget = { projectId: string; sessionId: string; generation?: string; afterIndex?: number };

const TARGETS_STORAGE_KEY = 'thoughtdag:workbench:session-copy-targets:v1';
const DEFAULT_POLL_INTERVAL_MS = 2_000;
type StorageAdapter = Pick<Storage, 'getItem' | 'setItem'>;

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

export function readSessionCopyTargets(storage: StorageAdapter): SessionCopyTarget[] {
  const raw = storage.getItem(TARGETS_STORAGE_KEY);
  if (raw === null) return [];
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value) || !value.every(row => row && typeof row.projectId === 'string' && row.projectId
    && typeof row.sessionId === 'string' && row.sessionId && typeof row.generation === 'string' && row.generation
    && (row.afterIndex === undefined || Number.isInteger(row.afterIndex) && row.afterIndex >= -1))) {
    throw new Error('自动复制设置无法读取');
  }
  const targets = value as SessionCopyTarget[];
  if (new Set(targets.map(row => JSON.stringify([row.projectId, row.sessionId]))).size !== targets.length) throw new Error('自动复制目标重复');
  return targets;
}

export function setSessionCopyTarget(storage: StorageAdapter, projectId: string, sessionId: string, enabled: boolean, afterIndex = -1): void {
  if (!projectId || !sessionId) throw new Error('请明确选择画布和会话');
  const targets = readSessionCopyTargets(storage).filter(row => row.projectId !== projectId || row.sessionId !== sessionId);
  if (enabled) targets.push({ projectId, sessionId, generation: crypto.randomUUID(), afterIndex });
  storage.setItem(TARGETS_STORAGE_KEY, JSON.stringify(targets));
}

export interface SessionCopyVisit {
  projectId: string;
  sessionId: string;
  turn?: number;
  composer?: CanvasComposerEntry;
  draftId?: string;
  caret?: { start: number; end: number };
}

export interface CardDraftReturn {
  projectId: string;
  draftId: string;
  caret: { start: number; end: number };
}

/**
 * Shared mirror-node projection helper used by both `copySessionTurns` and
 * `store.ts` `syncSessionTurns` (single source of truth for session-turn node projection).
 */
export function buildSessionTurnMirrorNode(input: {
  sessionId: string;
  turn: SessionTurn;
  identity: ReturnType<typeof identityForTurn>;
  position: { x: number; y: number };
  now: string;
}): { node: WorkbenchNode; hasRecord: boolean } {
  const { sessionId, turn, identity, position, now } = input;
  const { record, validation } = evidenceForTurn(turn, sessionId);
  const id = identity?.sourceId ?? `mirror-${sessionId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 14)}-${turn.index}`;
  const node: WorkbenchNode = {
    id,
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
      evidence: record === undefined
        ? null
        : {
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
  return { node, hasRecord: record !== undefined };
}

/** Adds only the explicitly supplied turns, without creating implicit context edges. */
export function copySessionTurns(
  graph: WorkbenchGraph,
  sessionId: string,
  turns: SessionTurn[],
  options: {
    restore?: boolean;
    sessionTitle?: string | null;
    onRememberSessionTitle?: (projectId: string, sessionTitle: string) => void;
  } = {},
): WorkbenchGraph | null {
  const startedEmpty = graph.nodes.filter(node => !node.data.archived).length === 0;
  let nodes = graph.nodes;
  const now = new Date().toISOString();
  for (const turn of turns) {
    if (!turn.question.trim() || !turn.response.trim()) continue;
    const identity = identityForTurn(turn, sessionId);
    const existing = nodes.find(node => identity
      ? (node.data.canvasAnswer ?? node.data.importIdentity)?.sourceId === identity.sourceId
        || (!node.data.importIdentity && !node.data.canvasAnswer && node.data.importSessionId === sessionId && node.data.importTurnIndex === turn.index)
      : node.data.importSessionId === sessionId && node.data.importTurnIndex === turn.index);
    if (existing) {
      const previous = existing.data.canvasAnswer ?? existing.data.importIdentity;
      if (identity && previous && previous.requestId !== identity.requestId) throw new Error('会话回合身份冲突');
      if (options.restore && existing.data.sessionCopyRemoved === true) {
        nodes = nodes.map(node => node.id === existing.id ? { ...node, data: { ...node.data, sessionCopyRemoved: false } } : node);
      }
      continue;
    }
    const id = identity?.sourceId ?? `mirror-${sessionId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 14)}-${turn.index}`;
    if (nodes.some(node => node.id === id)) throw new Error('会话回合身份与画布节点冲突');
    const position = {
      x: 0,
      y: nodes.length ? Math.max(...nodes.map(n => n.position.y + (n.height ?? 240))) + 100 : 0,
    };
    const { node } = buildSessionTurnMirrorNode({ sessionId, turn, identity, position, now });
    nodes = [...nodes, node];
  }
  if (nodes === graph.nodes) return null;
  if (startedEmpty && graph.projectId && options.sessionTitle) {
    if (options.onRememberSessionTitle) {
      options.onRememberSessionTitle(graph.projectId, options.sessionTitle);
    } else {
      getDefaultSessionCopyRuntime().rememberImportedSessionTitle(graph.projectId, options.sessionTitle);
    }
  }
  return { ...graph, nodes };
}

export function createSessionCopyCoordinator(adapter: {
  targets: () => SessionCopyTarget[];
  read: (sessionId: string) => Promise<SessionTurn[]>;
  write: (projectId: string, transform: (graph: WorkbenchGraph) => WorkbenchGraph | null) => Promise<unknown>;
  onRememberSessionTitle?: (projectId: string, sessionTitle: string) => void;
}) {
  const inflight = new Map<string, Promise<void>>();
  const refresh = async () => {
    const initial = adapter.targets();
    const sessions = [...new Set(initial.map(target => target.sessionId))];
    await Promise.all(sessions.map(sessionId => {
      const existing = inflight.get(sessionId);
      if (existing) return existing;
      const pending = (async () => {
        const turns = await adapter.read(sessionId);
        const targets = initial.filter(target => target.sessionId === sessionId);
        await Promise.all(targets.map(target => adapter.write(target.projectId, graph => {
          if (!adapter.targets().some(current => current.projectId === target.projectId && current.sessionId === sessionId && current.generation === target.generation)) return null;
          return copySessionTurns(
            graph,
            sessionId,
            turns.filter(turn => turn.index > (target.afterIndex ?? -1)),
            { onRememberSessionTitle: adapter.onRememberSessionTitle },
          );
        })));
      })();
      inflight.set(sessionId, pending);
      void pending.finally(() => inflight.delete(sessionId)).catch(() => {});
      return pending;
    }));
  };
  const settle = async (sessionId: string) => { await inflight.get(sessionId)?.catch(() => {}); };
  return { refresh, settle };
}

// ---------------------------------------------------------------------------
// Disposable instance-scoped Session Copy Runtime (replaces session-copy-runtime.ts)
// ---------------------------------------------------------------------------

export interface SessionCopyStoreSlice extends GraphTransactionStateSlice {
  notify: (kind: 'info' | 'success' | 'error', text: string) => void;
  transactGraph: <TResult = void>(
    intent: 'graph-edit',
    expect: GraphWriteExpectation | undefined,
    recipe: GraphTransactionRecipe<SessionCopyStoreSlice, TResult>,
  ) => GraphWriteResult<TResult>;
}

export interface SessionCopyRuntimeDeps {
  getState?: () => SessionCopyStoreSlice;
  updateCanvasProject?: (
    projectId: string,
    transform: (graph: WorkbenchGraph) => WorkbenchGraph | null,
  ) => Promise<boolean>;
  hostTurnPort?: Pick<HostTurnRuntimePort, 'readSessionLog'>;
  storage?: () => StorageAdapter | null;
  pollIntervalMs?: number;
  setIntervalImpl?: typeof globalThis.setInterval;
  clearIntervalImpl?: typeof globalThis.clearInterval;
}

export interface SessionCopyRuntime {
  beginVisit: (value: SessionCopyVisit) => void;
  currentVisit: () => SessionCopyVisit | null;
  returnFromVisit: () => void;
  takeReturn: () => SessionCopyVisit | null;
  queueCardDraftReturn: (value: CardDraftReturn) => void;
  takeCardDraftReturn: (projectId: string, draftId: string) => { start: number; end: number } | null;
  rememberImportedSessionTitle: (projectId: string, sessionTitle: string | null | undefined) => void;
  peekImportedSessionTitle: (projectId: string) => string | undefined;
  consumeImportedSessionTitle: (projectId: string) => string | undefined;
  clearImportedSessionTitleHints: () => void;
  removeTurn: (nodeId: string) => void;
  start: () => () => void;
  stop: () => void;
  refresh: () => Promise<void>;
  settle: (sessionId: string) => Promise<void>;
  isRunning: () => boolean;
  reset: () => void;
  dispose: () => void;
}

/**
 * Create a disposable, instance-scoped session-copy runtime owned by a
 * `createWorkbenchStore()` instance (zero module-global visit/hint/timer leaks).
 */
export function createSessionCopyRuntime(deps: SessionCopyRuntimeDeps = {}): SessionCopyRuntime {
  let visit: SessionCopyVisit | null = null;
  let returning: SessionCopyVisit | null = null;
  let cardReturn: CardDraftReturn | null = null;
  const importedSessionTitleHints = new Map<string, string>();
  let started = false;
  let pollTimer: ReturnType<typeof globalThis.setInterval> | null = null;
  let lastError: string | null = null;

  const resolveStorage = (): StorageAdapter | null => {
    if (deps.storage) return deps.storage();
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
  };
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const setIntervalFn = deps.setIntervalImpl ?? globalThis.setInterval;
  const clearIntervalFn = deps.clearIntervalImpl ?? globalThis.clearInterval;

  const rememberImportedSessionTitle = (projectId: string, sessionTitle: string | null | undefined): void => {
    const pid = typeof projectId === 'string' ? projectId.trim() : '';
    const title = typeof sessionTitle === 'string' ? sessionTitle.trim() : '';
    if (!pid || !title) return;
    importedSessionTitleHints.set(pid, title);
  };

  const peekImportedSessionTitle = (projectId: string): string | undefined =>
    importedSessionTitleHints.get(projectId);

  const consumeImportedSessionTitle = (projectId: string): string | undefined => {
    const value = importedSessionTitleHints.get(projectId);
    if (value !== undefined) importedSessionTitleHints.delete(projectId);
    return value;
  };

  const clearImportedSessionTitleHints = (): void => {
    importedSessionTitleHints.clear();
  };

  const coordinator = createSessionCopyCoordinator({
    targets: () => {
      const storage = resolveStorage();
      return storage ? readSessionCopyTargets(storage) : [];
    },
    read: async (sessionId) => {
      const port = deps.hostTurnPort ?? getDefaultHostTurnPort();
      const text = await port.readSessionLog(sessionId);
      const parsed = parseSessionJsonl(text);
      return parsed.turns.filter(turn => turn.finished === true);
    },
    write: async (projectId, transform) => {
      if (!deps.updateCanvasProject) {
        throw new Error(`目标画布 ${projectId} 当前不可写或不存在`);
      }
      let visited = false;
      await deps.updateCanvasProject(projectId, graph => { visited = true; return transform(graph); });
      if (!visited) throw new Error(`目标画布 ${projectId} 当前不可写或不存在`);
    },
    onRememberSessionTitle: rememberImportedSessionTitle,
  });

  const removeTurn = (nodeId: string): void => {
    const state = deps.getState?.();
    if (!state) return;
    state.transactGraph(
      'graph-edit',
      { requireProject: true, targetNodeIds: [nodeId] },
      (current) => {
        const node = current.nodes.find(item => item.id === nodeId);
        if (!node?.data.importSessionId || node.data.archived || node.data.sessionCopyRemoved) return null;
        return {
          nodes: current.nodes.map(item => (item.id === nodeId
            ? { ...item, data: { ...item.data, sessionCopyRemoved: true } }
            : item)),
          selectedIds: current.selectedIds.filter(id => id !== nodeId),
          selectedId: current.selectedId === nodeId ? null : current.selectedId,
          recordHistory: true,
          bumpRevision: true,
          markDirty: true,
        };
      },
    );
  };

  const runPollTick = (): Promise<void> => {
    const state = deps.getState?.();
    if (state && (!state.ready || state.readOnly || state.projectRecovery !== null)) {
      return Promise.resolve();
    }
    return coordinator.refresh().then(() => {
      lastError = null;
    }).catch(error => {
      const message = error instanceof Error ? error.message : String(error);
      if (message !== lastError) {
        deps.getState?.().notify('error', `自动复制失败：${message}`);
      }
      lastError = message;
    });
  };

  const stop = (): void => {
    started = false;
    lastError = null;
    if (pollTimer !== null) {
      clearIntervalFn(pollTimer);
      pollTimer = null;
    }
  };

  const start = (): (() => void) => {
    if (!started) {
      started = true;
      void runPollTick();
      pollTimer = setIntervalFn(() => {
        void runPollTick();
      }, pollIntervalMs);
      unrefTimer(pollTimer);
    }
    return stop;
  };

  const reset = (): void => {
    stop();
    visit = null;
    returning = null;
    cardReturn = null;
    importedSessionTitleHints.clear();
  };

  return {
    beginVisit(value) { visit = value; },
    currentVisit() { return visit; },
    returnFromVisit() { returning = visit; visit = null; },
    takeReturn() { const value = returning; returning = null; return value; },
    queueCardDraftReturn(value) { cardReturn = value; },
    takeCardDraftReturn(projectId, draftId) {
      if (!cardReturn || cardReturn.projectId !== projectId || cardReturn.draftId !== draftId) return null;
      const caret = cardReturn.caret;
      cardReturn = null;
      return caret;
    },
    rememberImportedSessionTitle,
    peekImportedSessionTitle,
    consumeImportedSessionTitle,
    clearImportedSessionTitleHints,
    removeTurn,
    start,
    stop,
    refresh: runPollTick,
    settle: coordinator.settle,
    isRunning: () => started && pollTimer !== null,
    reset,
    dispose: reset,
  };
}

let boundDefaultRuntime: SessionCopyRuntime | null = null;

/** Bind the default workbench store's session-copy runtime for top-level convenience wrappers. */
export function bindDefaultSessionCopyRuntime(runtime: SessionCopyRuntime): void {
  boundDefaultRuntime = runtime;
}

function getDefaultSessionCopyRuntime(): SessionCopyRuntime {
  if (!boundDefaultRuntime) {
    boundDefaultRuntime = createSessionCopyRuntime();
  }
  return boundDefaultRuntime;
}

export function beginSessionCopyVisit(value: SessionCopyVisit): void {
  getDefaultSessionCopyRuntime().beginVisit(value);
}
export function currentSessionCopyVisit(): SessionCopyVisit | null {
  return getDefaultSessionCopyRuntime().currentVisit();
}
export function returnFromSessionCopyVisit(): void {
  getDefaultSessionCopyRuntime().returnFromVisit();
}
export function takeSessionCopyReturn(): SessionCopyVisit | null {
  return getDefaultSessionCopyRuntime().takeReturn();
}
export function queueCardDraftReturn(value: CardDraftReturn): void {
  getDefaultSessionCopyRuntime().queueCardDraftReturn(value);
}
export function takeCardDraftReturn(projectId: string, draftId: string): { start: number; end: number } | null {
  return getDefaultSessionCopyRuntime().takeCardDraftReturn(projectId, draftId);
}
export function rememberImportedSessionTitleForProject(projectId: string, sessionTitle: string | null | undefined): void {
  getDefaultSessionCopyRuntime().rememberImportedSessionTitle(projectId, sessionTitle);
}
export function peekImportedSessionTitleForProject(projectId: string): string | undefined {
  return getDefaultSessionCopyRuntime().peekImportedSessionTitle(projectId);
}
export function consumeImportedSessionTitleForProject(projectId: string): string | undefined {
  return getDefaultSessionCopyRuntime().consumeImportedSessionTitle(projectId);
}
export function clearImportedSessionTitleHints(): void {
  getDefaultSessionCopyRuntime().clearImportedSessionTitleHints();
}
export function removeSessionCopyTurn(nodeId: string): void {
  getDefaultSessionCopyRuntime().removeTurn(nodeId);
}
export function startSessionCopies(): () => void {
  return getDefaultSessionCopyRuntime().start();
}
export function stopSessionCopies(): void {
  getDefaultSessionCopyRuntime().stop();
}
export function settleSessionCopies(sessionId: string): Promise<void> {
  return getDefaultSessionCopyRuntime().settle(sessionId);
}
