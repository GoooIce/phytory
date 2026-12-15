/** Browser-local navigation references. Never a native workspace or evidence ledger. */
import {
  journalCanvasExecution,
  listCanvasExecutions,
  type CanvasAssociationRepairIdentity,
  type CanvasExecution,
} from './canvas-execution-state.ts';
import type { StorageLike } from './host-environment-port.ts';
import {
  WORKBENCH_STATE_PATHS,
  WORKBENCH_STATE_SCHEMA_VERSION,
} from '../../../packages/workbench-protocols/src/workbench-state-contract.mjs';

export const SESSION_ASSOCIATIONS_STORAGE_KEY = 'phytory.session-associations.v1';
const STORAGE_KEY = SESSION_ASSOCIATIONS_STORAGE_KEY;
const STATE_API_PATH = WORKBENCH_STATE_PATHS.sessionAssociations;

export type SessionAssociation = {
  projectId: string;
  projectName: string;
  sessionId: string;
} & ({ source: 'reference' } | {
  source: 'execution';
  nodeId: string;
  attemptId: string;
  startedAt: string;
  requestId?: string;
});

export type SessionAssociationView = SessionAssociation & {
  associationState: 'pending' | 'recorded';
  repairIdentity?: CanvasAssociationRepairIdentity;
};

export interface SessionAssociationsEnv {
  /** Backing storage for session associations (defaults to `globalThis.localStorage`). */
  storage?: StorageLike;
  /** Backing storage for execution receipts (defaults to `storage` when provided, else `globalThis.localStorage`). */
  executionJournal?: StorageLike;
  /** Injectable fetch implementation for host state hydration & sync (defaults to `globalThis.fetch`). */
  fetch?: typeof fetch;
  /** Injectable browser-runtime gate for background host sync (defaults to browser `window && document && fetch`). */
  canSyncHostState?: () => boolean;
  /** Optional override for listing execution receipts (defaults to `listCanvasExecutions(executionJournal)`). */
  listExecutions?: () => CanvasExecution[];
  /** Optional override for journaling execution receipts (defaults to `journalCanvasExecution(exec, executionJournal)`). */
  journalExecution?: (execution: CanvasExecution) => void;
}

export interface SessionAssociationsStore {
  readSessionAssociations: () => SessionAssociation[];
  readSessionAssociationViews: () => SessionAssociationView[];
  referenceCanvasSession: (projectId: string, projectName: string, sessionId: string) => void;
  recordCanvasSession: (execution: CanvasExecution, storageOverride?: StorageLike) => CanvasExecution;
  hydrateFromHost: () => Promise<SessionAssociation[]>;
  subscribe: (listener: () => void) => () => void;
}

type ExecutionAssociation = Extract<SessionAssociation, { source: 'execution' }>;
type ExecutionAssociationDecision =
  | { state: 'unavailable' }
  | { state: 'conflict'; error: string }
  | { state: 'recorded' }
  | { state: 'pending'; association: ExecutionAssociation; repairIdentity: CanvasAssociationRepairIdentity; writeRequired: boolean };

interface AssociationStorePayload {
  version: 1;
  associations: SessionAssociation[];
}

const associationKey = (row: { projectId: string; sessionId: string }) => JSON.stringify([row.projectId, row.sessionId]);

function isStorageLike(value: unknown): value is StorageLike {
  return value !== null && typeof value === 'object'
    && typeof (value as StorageLike).getItem === 'function'
    && typeof (value as StorageLike).setItem === 'function';
}

/** 回执补全请求 ID 后，旧的会话级修复操作即失效。 */
export function sameRepairIdentity(execution: CanvasExecution, identity: CanvasAssociationRepairIdentity): boolean {
  return identity.version === 1 && execution.projectId === identity.projectId && execution.nodeId === identity.nodeId
    && execution.attemptId === identity.attemptId && execution.sessionId === identity.sessionId
    && execution.requestId === identity.requestId;
}

function compareExecutionAssociation(previous: ExecutionAssociation, desired: ExecutionAssociation): 'exact' | 'partial' | 'conflict' {
  if (previous.projectId !== desired.projectId || previous.sessionId !== desired.sessionId
    || previous.nodeId !== desired.nodeId || previous.attemptId !== desired.attemptId || previous.startedAt !== desired.startedAt) return 'conflict';
  if (previous.requestId === desired.requestId) return 'exact';
  // 仅允许补全缺失的请求 ID。
  return previous.requestId === undefined ? 'partial' : 'conflict';
}

const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const validLifecycle = (value: unknown): boolean =>
  value === 'active' || value === 'archived' || value === 'deleted';

function validAssociation(value: unknown): value is SessionAssociation {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return ['projectId', 'projectName', 'sessionId'].every(key => nonempty(row[key]))
    && (row.lifecycle === undefined || validLifecycle(row.lifecycle))
    && (row.source === 'reference' || row.source === 'execution'
      && ['nodeId', 'attemptId', 'startedAt'].every(key => nonempty(row[key]))
      && (row.requestId === undefined || nonempty(row.requestId)));
}

/** 执行、修复和侧栏共用此判定。已确认的回执须匹配原链接，待确认的回执可以续写。 */
function resolveExecutionAssociation(execution: CanvasExecution, previous?: SessionAssociation): ExecutionAssociationDecision {
  const intent = execution.associationIntent;
  if (!intent || !execution.sessionId) return { state: 'unavailable' };
  const { projectId, nodeId, attemptId, sessionId, startedAt, requestId } = execution;
  const association: ExecutionAssociation = { projectId, projectName: intent.projectName, sessionId,
    source: 'execution', nodeId, attemptId, startedAt, ...(requestId === undefined ? {} : { requestId }) };
  if (!validAssociation(association)) return { state: 'conflict', error: '执行会话关联身份无效' };
  const match = previous?.source === 'execution' ? compareExecutionAssociation(previous, association) : undefined;
  if (intent.state === 'recorded') {
    return match === 'exact' ? { state: 'recorded' }
      : { state: 'conflict', error: '关联已经记录，但原链接缺失或身份已变化；不会重新建立' };
  }
  if (match === 'conflict') {
    return { state: 'conflict', error: '待修复关联与已记录执行身份不匹配' };
  }
  return { state: 'pending', association, writeRequired: match !== 'exact',
    repairIdentity: { version: 1, projectId, nodeId, attemptId, sessionId, ...(requestId === undefined ? {} : { requestId }) } };
}

function parseStoreRaw(raw: string | null): AssociationStorePayload {
  if (raw === null) return { version: 1, associations: [] };
  const record = JSON.parse(raw);
  const storeVersion = record?.version ?? record?.schemaVersion;
  if (!record || storeVersion !== 1 || !Array.isArray(record.associations)
    || !record.associations.every(validAssociation)) throw new Error('本地会话关联无法读取');
  const identities = record.associations.map(associationKey);
  if (new Set(identities).size !== identities.length) throw new Error('本地会话关联身份重复');
  // Pre-review lifecycle caches have no authority. Read only identity fields,
  // and drop caches on the next explicit link write, without inferring deletion.
  return { version: 1, associations: record.associations.map((row: SessionAssociation) => {
    const { projectId, projectName, sessionId } = row;
    return row.source === 'reference' ? { projectId, projectName, sessionId, source: 'reference' }
      : { projectId, projectName, sessionId, source: 'execution', nodeId: row.nodeId,
        attemptId: row.attemptId, startedAt: row.startedAt, ...(row.requestId === undefined ? {} : { requestId: row.requestId }) };
  }) };
}

function defaultCanSyncHostState(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined' && typeof fetch === 'function';
}

/**
 * Create an isolated, dependency-injected session-associations store.
 * Every read goes straight to the injected storage so reload behavior can be
 * verified directly without module cache-busting hacks.
 */
export function createSessionAssociationsStore(env: SessionAssociationsEnv = {}): SessionAssociationsStore {
  const listeners = new Set<() => void>();

  const resolveStorage = (override?: StorageLike): StorageLike =>
    override ?? env.storage ?? globalThis.localStorage;

  const resolveJournalStorage = (override?: StorageLike): StorageLike =>
    override ?? env.executionJournal ?? env.storage ?? globalThis.localStorage;

  const resolveFetch = (): typeof fetch | undefined =>
    env.fetch ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch : undefined);

  const canSyncHost = (): boolean => {
    if (env.canSyncHostState) return env.canSyncHostState();
    if (env.fetch) return true;
    return defaultCanSyncHostState();
  };

  const readStore = (storageOverride?: StorageLike): AssociationStorePayload =>
    parseStoreRaw(resolveStorage(storageOverride).getItem(STORAGE_KEY));

  const syncStoreToHost = (payload: AssociationStorePayload): void => {
    if (!canSyncHost()) return;
    const fetchFn = resolveFetch();
    if (!fetchFn) return;
    void fetchFn(STATE_API_PATH, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ schemaVersion: WORKBENCH_STATE_SCHEMA_VERSION, ...payload }),
    }).catch(() => {});
  };

  const persistLocalStore = (payload: AssociationStorePayload, storageOverride?: StorageLike): void => {
    resolveStorage(storageOverride).setItem(STORAGE_KEY, JSON.stringify(payload));
    // A subscriber's render failure cannot undo an acknowledged durable write.
    for (const listener of listeners) {
      try { listener(); } catch { /* subscriber owns its read/render error */ }
    }
  };

  const writeStore = (payload: AssociationStorePayload, storageOverride?: StorageLike): void => {
    persistLocalStore(payload, storageOverride);
    syncStoreToHost(payload);
  };

  const readSessionAssociations = (): SessionAssociation[] => readStore().associations;

  const readSessionAssociationViews = (): SessionAssociationView[] => {
    const rows = new Map<string, SessionAssociationView>(
      readSessionAssociations().map(row => [associationKey(row), { ...row, associationState: 'recorded' }]),
    );
    const executions = env.listExecutions
      ? env.listExecutions()
      : listCanvasExecutions(resolveJournalStorage());
    for (const execution of executions) {
      if (execution.associationIntent?.state !== 'pending' || !execution.sessionId) continue;
      const key = associationKey({ projectId: execution.projectId, sessionId: execution.sessionId });
      const decision = resolveExecutionAssociation(execution, rows.get(key));
      if (decision.state === 'conflict') throw new Error(decision.error);
      if (decision.state === 'pending') {
        rows.set(key, { ...decision.association, associationState: 'pending', repairIdentity: decision.repairIdentity });
      }
    }
    return [...rows.values()];
  };

  const referenceCanvasSession = (projectId: string, projectName: string, sessionId: string): void => {
    if (![projectId, projectName, sessionId].every(nonempty)) throw new Error('会话关联身份无效');
    const payload = readStore();
    const { associations } = payload;
    if (associations.some(row => row.projectId === projectId && row.sessionId === sessionId)) return;
    associations.push({ projectId, projectName, sessionId, source: 'reference' });
    writeStore(payload);
  };

  const recordCanvasSession = (execution: CanvasExecution, storageOverride?: StorageLike): CanvasExecution => {
    const payload = readStore(storageOverride);
    const index = payload.associations.findIndex(
      item => item.projectId === execution.projectId && item.sessionId === execution.sessionId,
    );
    const decision = resolveExecutionAssociation(execution, payload.associations[index]);
    if (decision.state === 'unavailable') throw new Error('没有可修复的精确会话关联');
    if (decision.state === 'conflict') throw new Error(decision.error);
    if (decision.state === 'recorded') return execution;
    if (decision.writeRequired) {
      if (index < 0) payload.associations.push(decision.association);
      else payload.associations[index] = decision.association;
      writeStore(payload, storageOverride);
    }
    const recorded: CanvasExecution = {
      ...execution,
      associationIntent: { version: 1, projectName: decision.association.projectName, state: 'recorded' },
    };
    if (env.journalExecution) {
      env.journalExecution(recorded);
    } else {
      journalCanvasExecution(recorded, resolveJournalStorage(storageOverride));
    }
    return recorded;
  };

  const hydrateFromHost = async (): Promise<SessionAssociation[]> => {
    const fetchFn = resolveFetch();
    if (!fetchFn) {
      try { return readSessionAssociations(); } catch { return []; }
    }
    try {
      const response = await fetchFn(STATE_API_PATH, { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) return readSessionAssociations();
      const payload = await response.json() as unknown;
      const hostStore = parseStoreRaw(JSON.stringify(payload));
      let localAssociations: SessionAssociation[] = [];
      try { localAssociations = readSessionAssociations(); } catch { localAssociations = []; }
      const merged = new Map<string, SessionAssociation>();
      const hostKeys = new Set<string>();
      for (const row of localAssociations) merged.set(associationKey(row), row);
      for (const row of hostStore.associations) {
        const k = associationKey(row);
        hostKeys.add(k);
        merged.set(k, row);
      }
      const next: AssociationStorePayload = { version: 1, associations: [...merged.values()] };
      const storage = env.storage ?? globalThis.localStorage;
      if (storage) {
        persistLocalStore(next, storage);
      }
      if (merged.size > hostKeys.size) {
        syncStoreToHost(next);
      }
      return next.associations;
    } catch {
      try { return readSessionAssociations(); } catch { return []; }
    }
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    const listenStorageEvents = env.storage === undefined;
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY || event.key === null) listener();
    };
    if (listenStorageEvents) {
      globalThis.addEventListener?.('storage', onStorage);
    }
    return () => {
      listeners.delete(listener);
      if (listenStorageEvents) {
        globalThis.removeEventListener?.('storage', onStorage);
      }
    };
  };

  return {
    readSessionAssociations,
    readSessionAssociationViews,
    referenceCanvasSession,
    recordCanvasSession,
    hydrateFromHost,
    subscribe,
  };
}

const defaultSessionAssociationsStore = createSessionAssociationsStore();

export function subscribeSessionAssociations(listener: () => void): () => void {
  return defaultSessionAssociationsStore.subscribe(listener);
}

/** Read durable data every time, including after reload. Storage errors propagate. */
export function readSessionAssociations(env?: SessionAssociationsEnv): SessionAssociation[] {
  return env ? createSessionAssociationsStore(env).readSessionAssociations() : defaultSessionAssociationsStore.readSessionAssociations();
}

/** 待确认的回执优先显示。已确认和历史回执仅展示仍保存在关联表中的链接。 */
export function readSessionAssociationViews(env?: SessionAssociationsEnv): SessionAssociationView[] {
  return env ? createSessionAssociationsStore(env).readSessionAssociationViews() : defaultSessionAssociationsStore.readSessionAssociationViews();
}

/** Hydrate session associations from the ADR 0039 host state store when available. */
export async function hydrateSessionAssociationsFromHost(env?: SessionAssociationsEnv): Promise<SessionAssociation[]> {
  return env ? createSessionAssociationsStore(env).hydrateFromHost() : defaultSessionAssociationsStore.hydrateFromHost();
}

/** Explicit linking only: the original session, context and history are untouched. */
export function referenceCanvasSession(
  projectId: string,
  projectName: string,
  sessionId: string,
  env?: SessionAssociationsEnv,
): void {
  if (env) {
    createSessionAssociationsStore(env).referenceCanvasSession(projectId, projectName, sessionId);
    return;
  }
  defaultSessionAssociationsStore.referenceCanvasSession(projectId, projectName, sessionId);
}

/** 先保存链接，再确认执行回执。如果第二步失败，重试只补写回执。 */
export function recordCanvasSession(
  execution: CanvasExecution,
  storageOrEnv?: StorageLike | SessionAssociationsEnv,
): CanvasExecution {
  if (!storageOrEnv) {
    return defaultSessionAssociationsStore.recordCanvasSession(execution);
  }
  if (isStorageLike(storageOrEnv)) {
    return defaultSessionAssociationsStore.recordCanvasSession(execution, storageOrEnv);
  }
  return createSessionAssociationsStore(storageOrEnv).recordCanvasSession(execution);
}
