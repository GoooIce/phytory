/** Browser-local navigation references. Never a native workspace or evidence ledger. */
import type { CanvasAssociationRepairIdentity, CanvasExecution } from './canvas-execution-state.ts';
import { journalCanvasExecution, listCanvasExecutions } from './canvas-execution-store.ts';
import {
  WORKBENCH_STATE_PATHS,
  WORKBENCH_STATE_SCHEMA_VERSION,
} from '../../../packages/workbench-protocols/src/workbench-state-contract.mjs';

const STORAGE_KEY = 'phytory.session-associations.v1';
const LEGACY_STORAGE_KEY = 'genieyumi.session-associations.v1';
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

type ExecutionAssociation = Extract<SessionAssociation, { source: 'execution' }>;
type ExecutionAssociationDecision =
  | { state: 'unavailable' }
  | { state: 'conflict'; error: string }
  | { state: 'recorded' }
  | { state: 'pending'; association: ExecutionAssociation; repairIdentity: CanvasAssociationRepairIdentity; writeRequired: boolean };

const associationKey = (row: { projectId: string; sessionId: string }) => JSON.stringify([row.projectId, row.sessionId]);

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

/** 待确认的回执优先显示。已确认和历史回执仅展示仍保存在关联表中的链接。 */
export function readSessionAssociationViews(): SessionAssociationView[] {
  const rows = new Map<string, SessionAssociationView>(readSessionAssociations().map(row => [associationKey(row), { ...row, associationState: 'recorded' }]));
  for (const execution of listCanvasExecutions()) {
    if (execution.associationIntent?.state !== 'pending' || !execution.sessionId) continue;
    const key = associationKey({ projectId: execution.projectId, sessionId: execution.sessionId });
    const decision = resolveExecutionAssociation(execution, rows.get(key));
    if (decision.state === 'conflict') throw new Error(decision.error);
    if (decision.state === 'pending') rows.set(key, { ...decision.association, associationState: 'pending', repairIdentity: decision.repairIdentity });
  }
  return [...rows.values()];
}

interface AssociationStore {
  version: 1;
  associations: SessionAssociation[];
}

const listeners = new Set<() => void>();

export function subscribeSessionAssociations(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === LEGACY_STORAGE_KEY || event.key === null) listener();
  };
  globalThis.addEventListener?.('storage', onStorage);
  return () => {
    listeners.delete(listener);
    globalThis.removeEventListener?.('storage', onStorage);
  };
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

function parseStoreRaw(raw: string | null): AssociationStore {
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

function readStore(): AssociationStore {
  const primary = globalThis.localStorage.getItem(STORAGE_KEY);
  if (primary !== null) return parseStoreRaw(primary);
  return parseStoreRaw(globalThis.localStorage.getItem(LEGACY_STORAGE_KEY));
}

/** Read durable data every time, including after reload. Storage errors propagate. */
export function readSessionAssociations(): SessionAssociation[] {
  return readStore().associations;
}

function canSyncHostState(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined' && typeof fetch === 'function';
}

function syncStoreToHost(store: AssociationStore): void {
  if (!canSyncHostState()) return;
  void fetch(STATE_API_PATH, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ schemaVersion: WORKBENCH_STATE_SCHEMA_VERSION, ...store }),
  }).catch(() => {});
}

function persistLocalStore(store: AssociationStore): void {
  globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  // A subscriber's render failure cannot undo an acknowledged durable write.
  for (const listener of listeners) { try { listener(); } catch { /* subscriber owns its read/render error */ } }
}

function writeStore(store: AssociationStore): void {
  persistLocalStore(store);
  syncStoreToHost(store);
}

/** Hydrate session associations from the ADR 0039 host state store when available. */
export async function hydrateSessionAssociationsFromHost(): Promise<SessionAssociation[]> {
  if (typeof fetch !== 'function') {
    try { return readSessionAssociations(); } catch { return []; }
  }
  try {
    const response = await fetch(STATE_API_PATH, { credentials: 'same-origin', cache: 'no-store' });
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
    const next: AssociationStore = { version: 1, associations: [...merged.values()] };
    if (globalThis.localStorage) {
      persistLocalStore(next);
    }
    if (merged.size > hostKeys.size) {
      syncStoreToHost(next);
    }
    return next.associations;
  } catch {
    try { return readSessionAssociations(); } catch { return []; }
  }
}

/** Explicit linking only: the original session, context and history are untouched. */
export function referenceCanvasSession(projectId: string, projectName: string, sessionId: string): void {
  if (![projectId, projectName, sessionId].every(nonempty)) throw new Error('会话关联身份无效');
  const store = readStore();
  const { associations } = store;
  if (associations.some(row => row.projectId === projectId && row.sessionId === sessionId)) return;
  associations.push({ projectId, projectName, sessionId, source: 'reference' });
  writeStore(store);
}

/** 先保存链接，再确认执行回执。如果第二步失败，重试只补写回执。 */
export function recordCanvasSession(execution: CanvasExecution): CanvasExecution {
  const store = readStore();
  const index = store.associations.findIndex(item => item.projectId === execution.projectId && item.sessionId === execution.sessionId);
  const decision = resolveExecutionAssociation(execution, store.associations[index]);
  if (decision.state === 'unavailable') throw new Error('没有可修复的精确会话关联');
  if (decision.state === 'conflict') throw new Error(decision.error);
  if (decision.state === 'recorded') return execution;
  if (decision.writeRequired) {
    if (index < 0) store.associations.push(decision.association);
    else store.associations[index] = decision.association;
    writeStore(store);
  }
  const recorded: CanvasExecution = { ...execution, associationIntent: { version: 1, projectName: decision.association.projectName, state: 'recorded' } };
  journalCanvasExecution(recorded);
  return recorded;
}
