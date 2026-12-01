// The dsh host bridge used by the native workbench. It is the same
// same-origin HTTP bridge the old canvas used (/thoughtdag/api), so sessions,
// agent followups and logs never go through a model provider directly.
// `dsh` remains the agent loop; this module only lists/reads sessions and
// asks the host to wake one.

const API = '/thoughtdag/api';
import type { ResearchQuestion, ResearchQuestionAnswer } from './canvas-question.ts';
import { getDomainApiBase } from './domain-extensions.ts';

export interface ResearchTaskOptions {
  taskId: string;
  maxCalls: number;
  deadlineMs: number;
  protocol?: 'investigation.v1';
  datasetVersion?: string;
  compareExplanations?: boolean;
  goal?: string;
}
export interface ResearchTaskStatus {
  taskId: string;
  sessionId: string;
  requestId?: string;
  status: 'active' | 'finished' | 'partial' | 'no_result' | 'exhausted' | 'cancelled' | 'disposed' | 'unknown';
  calls?: number;
  maxCalls?: number;
  deadlineMs?: number;
  reason?: string | null;
}

export interface CanvasHostLiveAnswer {
  sessionId: string;
  turn: number;
  step: number;
  attemptId: string;
  text: string;
}
export interface CanvasHostSnapshot {
  openState: string;
  running: boolean;
  removed: boolean;
  error: string | null;
  liveAnswers?: CanvasHostLiveAnswer[];
  lastSeq?: number;
  tokenCount?: number;
  interaction: { key: string; kind: string; sessionId: string; toolName: string | null; callId: string | null; reason: string | null; answerable: boolean;
    questions?: ResearchQuestion[]; questionState?: string } | null;
}
export interface DshPresetOption {
  id: string;
  name: string;
  description?: string;
  isDefault?: boolean;
}
export interface DshSkillOption {
  name: string;
  description?: string;
  source?: string;
  path?: string;
  modelInvocable?: boolean;
  role?: 'methodology' | 'research-action';
  invocationPolicy?: 'user-only' | 'composable';
  category?: string;
  titleZh?: string;
  workItemTargetKind?: string | null;
  requiresWorkspaceSignals?: readonly string[];
  domainPackId?: string;
}
export interface WorkspacePathOpenResult {
  ok: boolean;
  status?: number;
  workspaceId?: string;
  path?: string;
  resolvedPath?: string;
  error?: string;
}
export interface SubagentJobSummary {
  id: string;
  lane: 'foreground' | 'background';
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  prompt: string;
  skill?: string;
  callerSkill?: string;
  cwd?: string;
  workspaceId?: string;
  parentSessionId?: string;
  agentPreset?: string;
  sessionId?: string;
  result?: unknown;
  error?: string;
  retries: number;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}
export interface SubagentQueueStats {
  maxActive: number;
  foregroundLimit: number;
  backgroundLimit: number;
  activeForeground: number;
  activeBackground: number;
  activeTotal: number;
  queuedTotal: number;
  backgroundPaused: boolean;
}
export interface IncrementalSessionEventsResult {
  ok: boolean;
  status?: number;
  sessionId?: string;
  header?: Record<string, unknown>;
  events: Array<{ seq?: number; type?: string; data?: Record<string, unknown> }>;
  nextSeq: number;
  totalTokens: number;
  smartZone: 'normal' | 'warn' | 'over';
  live?: boolean;
  error?: string;
}
export interface WorkspaceTextReadResult {
  ok: boolean;
  status?: number;
  path?: string;
  name?: string;
  size?: number;
  truncated?: boolean;
  content?: string;
  error?: string;
}
export interface CanvasHostObserver {
  release(): void;
  cancel?(): Promise<{ ok: boolean; error?: string }>;
  submit(text: string, beforePrompt: (requestId: string) => Promise<void>, task?: ResearchTaskOptions,
    materials?: never[],
    options?: { agentPreset?: string; model?: string; reasoningEffort?: string; skipPresetCheck?: boolean }): Promise<{ accepted: boolean; rejected?: boolean; error?: string }>;
  answerApproval(key: string, callId: string, decision: 'allowed-once' | 'rejected'): Promise<void>;
  answerQuestion?(key: string, callId: string, answers: ResearchQuestionAnswer[]): Promise<void>;
  cancelQuestion?(key: string, callId: string): Promise<void>;
}
export interface HostFileReferenceItem {
  path: string;
  kind: 'file' | 'directory';
}
export interface HostWorkspaceMatchResult {
  status: 'matched' | 'ambiguous' | 'unmatched';
  workspacePath?: string;
  candidates: string[];
  reason?: string;
}
export interface DbProbeColumn {
  name: string;
  type: string;
}
export interface DbProbeTable {
  name: string;
  kind?: 'table' | 'view' | 'file';
  rowCount: number | null;
  columns: DbProbeColumn[];
}
export interface DbProbeSuccess {
  ok: true;
  engine: 'sqlite' | 'duckdb' | 'parquet';
  tables: DbProbeTable[];
  truncated: boolean;
  warnings: string[];
}
export interface DbProbeFailure {
  ok: false;
  status: number;
  error: string;
}
export type DbProbeResponse = DbProbeSuccess | DbProbeFailure;
interface ThoughtDagHost {
  openWorkbench?: () => void;
  researchMaterials?: {
    listWorkspaces(): Array<{ workspaceId: string; title?: string; path?: string; sessionIds: string[] }>;
    getWorkspacesState?(): { phase: 'loading' | 'ready' | 'error' | 'unavailable'; items: Array<{ workspaceId: string; title?: string; path?: string; sessionIds: string[] }> };
    subscribeWorkspaces?(listener: () => void): () => void;
    pickDirectory?(): Promise<string | null>;
    createWorkspace?(input: string | { path: string; title?: string }): Promise<{ workspaceId: string; path?: string; title?: string; existed?: boolean }>;
    openWorkspace?(workspaceId: string): Promise<void>;
    listFileReferences?(workspaceId: string, query?: string): Promise<{ available: boolean; reason?: string; items: HostFileReferenceItem[] }>;
    findWorkspaceMatches?(workspaceId: string, name: string, isDirectory?: boolean): Promise<HostWorkspaceMatchResult>;
    probeDatabase?(workspaceId: string, path: string): Promise<DbProbeResponse>;
    readWorkspaceText?(input: { workspaceId?: string; path: string }): Promise<WorkspaceTextReadResult>;
    openWorkspacePath?(input: { workspaceId: string; path?: string }): Promise<WorkspacePathOpenResult>;
  };
  canvasExecution?: {
    listPresets?(): Promise<DshPresetOption[]>;
    listModels?(): Promise<HostModel[]>;
    getModelCatalog?(): Promise<HostModelCatalog>;
    listSkills?(input?: string | { sessionId?: string; workspaceId?: string }): Promise<DshSkillOption[]>;
    fork?(options: { sessionId: string; atSeq?: number }): Promise<string>;
    cancel?(sessionId: string): Promise<{ ok: boolean; error?: string }>;
    create(options?: { agentPreset?: string; researchTask?: boolean; protocol?: 'investigation.v1'; compareExplanations?: boolean; workspaceId?: string; cwd?: string }): Promise<string>;
    observe(sessionId: string, listener: (snapshot: CanvasHostSnapshot) => void): Promise<CanvasHostObserver>;
    streamEvents?(sessionId: string, options?: { since?: number }): Promise<IncrementalSessionEventsResult>;
    subagents?: {
      list(): Promise<{ jobs: SubagentJobSummary[]; stats: SubagentQueueStats }>;
      dispatch(input: {
        lane?: 'foreground' | 'background';
        prompt: string;
        skill?: string;
        callerSkill?: string;
        cwd?: string;
        workspaceId?: string;
        parentSessionId?: string;
        agentPreset?: string;
        metadata?: Record<string, unknown>;
      }): Promise<{ job: SubagentJobSummary; stats: SubagentQueueStats }>;
      status(jobId: string): Promise<{ job: SubagentJobSummary; stats: SubagentQueueStats }>;
      cancel(jobId: string): Promise<{ ok: boolean; job?: SubagentJobSummary; stats?: SubagentQueueStats; error?: string }>;
    };
  };
  subagents?: NonNullable<ThoughtDagHost['canvasExecution']>['subagents'];
  openSession?: (sessionId: string) => boolean;
  currentSession?: () => { id: string; title: string | null; cwd: string | null } | null;
  /** Optional draft hand-off; hosts without it degrade to a copied prompt. */
  startDraft?: (options: { preset: string; prompt: string }) => boolean | Promise<boolean>;
}

declare global {
  interface Window {
    __dshThoughtDagHost?: ThoughtDagHost;
  }
}

export interface HostSession {
  id: string;
  title: string | null;
  cwd: string | null;
  createdAt: number | null;
  mtime: number | null;
  seq: number | null;
  parentSession?: string | null;
  live: boolean;
}

interface LivePayload {
  sessions?: Array<{
    id?: unknown;
    title?: unknown;
    cwd?: unknown;
    createdAt?: unknown;
    seq?: unknown;
    parentSession?: unknown;
  }>;
}

interface DiskPayload {
  sessions?: Array<{
    id?: unknown;
    title?: unknown;
    cwd?: unknown;
    mtime?: unknown;
    size?: unknown;
  }>;
}

function asRecord(value: unknown): Record<string, any> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : null;
}

function asText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export class HostHttpError extends Error {
  readonly status: number;
  constructor(path: string, status: number, detail: string) {
    super(`${path}: HTTP ${status}${detail ? ` — ${detail}` : ''}`);
    this.status = status;
  }
}

/** A timeout or server error cannot establish whether a write was applied. */
export function hostRejected(error: unknown): boolean {
  return error instanceof HostHttpError && error.status >= 400 && error.status < 500 && error.status !== 408;
}

export async function hostJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(API + path, { credentials: 'same-origin', ...init });
  if (!response.ok) {
    let detail = '';
    try { detail = (await response.text()).slice(0, 300); } catch { /* ignore */ }
    throw new HostHttpError(path, response.status, detail);
  }
  return response.json() as Promise<T>;
}

const json = hostJson;

export async function listLiveSessions(): Promise<HostSession[]> {
  const payload = await json<LivePayload>('/sessions');
  return (payload.sessions ?? [])
    .map((session): HostSession | null => {
      const id = asText(session.id);
      if (id === null) return null;
      return {
        id,
        title: asText(session.title),
        cwd: asText(session.cwd),
        createdAt: asNumber(session.createdAt),
        mtime: null,
        seq: asNumber(session.seq),
        parentSession: asText(session.parentSession),
        live: true,
      };
    })
    .filter((session): session is HostSession => session !== null);
}

export async function listDiskSessions(): Promise<HostSession[]> {
  const payload = await json<DiskPayload>('/disksessions');
  return (payload.sessions ?? [])
    .map((session): HostSession | null => {
      const id = asText(session.id);
      if (id === null) return null;
      return {
        id,
        title: asText(session.title),
        cwd: asText(session.cwd),
        createdAt: null,
        mtime: asNumber(session.mtime),
        seq: null,
        live: false,
      };
    })
    .filter((session): session is HostSession => session !== null);
}

/** Live first (fresh log), then disk sessions not already live. */
export async function listSessions(): Promise<{ sessions: HostSession[]; error: string | null }> {
  let error: string | null = null;
  const live = await listLiveSessions().catch((caught: unknown) => {
    error = caught instanceof Error ? caught.message : String(caught);
    return [] as HostSession[];
  });
  const disk = await listDiskSessions().catch((caught: unknown) => {
    error = error ?? (caught instanceof Error ? caught.message : String(caught));
    return [] as HostSession[];
  });
  const seen = new Set(live.map((session) => session.id));
  const sessions = [...live, ...disk.filter((session) => !seen.has(session.id))]
    .sort((a, b) => (b.createdAt ?? b.mtime ?? 0) - (a.createdAt ?? a.mtime ?? 0));
  return { sessions, error };
}

export async function readSessionLog(session: HostSession): Promise<string> {
  const prefix = session.live ? '/sessions/' : '/disksessions/';
  const response = await fetch(`${API}${prefix}${encodeURIComponent(session.id)}/log`, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`session log: HTTP ${response.status}`);
  return response.text();
}

/** Read only events after `sinceSeq` from the host incremental session stream. */
export async function readSessionEventsSince(
  sessionId: string,
  sinceSeq = 0,
): Promise<IncrementalSessionEventsResult> {
  const hostStream = window.__dshThoughtDagHost?.canvasExecution?.streamEvents;
  if (typeof hostStream === 'function') {
    return hostStream(sessionId, { since: sinceSeq });
  }
  const response = await fetch(
    `${API}/session-events/${encodeURIComponent(sessionId)}?since=${Math.max(0, Math.floor(sinceSeq))}`,
    { credentials: 'same-origin' },
  );
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok || !payload) {
    return {
      ok: false,
      status: response.status,
      events: [],
      nextSeq: sinceSeq,
      totalTokens: 0,
      smartZone: 'normal',
      error: typeof payload?.error === 'string' ? payload.error : `session events: HTTP ${response.status}`,
    };
  }
  return {
    ok: true,
    sessionId: typeof payload.sessionId === 'string' ? payload.sessionId : sessionId,
    ...(payload.header && typeof payload.header === 'object' ? { header: payload.header as Record<string, unknown> } : {}),
    events: Array.isArray(payload.events) ? payload.events as IncrementalSessionEventsResult['events'] : [],
    nextSeq: typeof payload.nextSeq === 'number' ? payload.nextSeq : sinceSeq,
    totalTokens: typeof payload.totalTokens === 'number' ? payload.totalTokens : 0,
    smartZone: payload.smartZone === 'over' || payload.smartZone === 'warn' ? payload.smartZone : 'normal',
    live: payload.live === true,
  };
}

/** Open a verified local file or directory inside the workspace via Desktop IPC or host route. */
export async function openWorkspacePath(input: {
  workspaceId: string;
  path?: string;
}): Promise<WorkspacePathOpenResult> {
  const hostOpen = window.__dshThoughtDagHost?.researchMaterials?.openWorkspacePath;
  if (typeof hostOpen === 'function') {
    return hostOpen(input);
  }
  const response = await fetch(`${API}/materials/open-path`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: input.workspaceId, path: input.path ?? '.' }),
  });
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok || !payload?.ok) {
    return {
      ok: false,
      status: response.status,
      error: typeof payload?.error === 'string' ? payload.error : `打开路径失败：HTTP ${response.status}`,
    };
  }
  return {
    ok: true,
    workspaceId: typeof payload.workspaceId === 'string' ? payload.workspaceId : input.workspaceId,
    path: typeof payload.path === 'string' ? payload.path : (input.path ?? '.'),
    ...(typeof payload.resolvedPath === 'string' ? { resolvedPath: payload.resolvedPath } : {}),
  };
}

export async function dispatchSubagent(input: {
  lane?: 'foreground' | 'background';
  prompt: string;
  skill?: string;
  callerSkill?: string;
  cwd?: string;
  workspaceId?: string;
  parentSessionId?: string;
  agentPreset?: string;
  metadata?: Record<string, unknown>;
}): Promise<{ job: SubagentJobSummary; stats: SubagentQueueStats }> {
  const hostSub = window.__dshThoughtDagHost?.canvasExecution?.subagents ?? window.__dshThoughtDagHost?.subagents;
  if (hostSub?.dispatch) return hostSub.dispatch(input);
  return hostJson<{ job: SubagentJobSummary; stats: SubagentQueueStats }>('/subagents/dispatch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
}

export async function listSubagents(): Promise<{ jobs: SubagentJobSummary[]; stats: SubagentQueueStats }> {
  const hostSub = window.__dshThoughtDagHost?.canvasExecution?.subagents ?? window.__dshThoughtDagHost?.subagents;
  if (hostSub?.list) return hostSub.list();
  return hostJson<{ jobs: SubagentJobSummary[]; stats: SubagentQueueStats }>('/subagents');
}

export async function cancelSubagent(jobId: string): Promise<{ ok: boolean; error?: string }> {
  const hostSub = window.__dshThoughtDagHost?.canvasExecution?.subagents ?? window.__dshThoughtDagHost?.subagents;
  if (hostSub?.cancel) return hostSub.cancel(jobId);
  return hostJson<{ ok: boolean; error?: string }>(`/subagents/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
}

/** Wake the dsh agent in an existing session. This is the only write path;
 *  the answer belongs to dsh and lands in the session log, not here. */
export async function followupSession(sessionId: string, text: string): Promise<{ accepted: boolean; requestId?: string }> {
  return json(`/sessions/${encodeURIComponent(sessionId)}/followup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, mode: 'queue' }),
  });
}

/** Hand a session to the host chat through the same-page host function. This
 *  is not a second chat and not a message bridge: the dsh client owns the
 *  panel switch and the conversation. */
export function openDshSession(sessionId: string): boolean {
  const open = window.__dshThoughtDagHost?.openSession;
  if (typeof open !== 'function') return false;
  try {
    return open(sessionId) !== false;
  } catch {
    return false;
  }
}

/** Open the host's chat when no session id is known. This is a handoff to the
 *  host UI, not a native second chat. */
export function openHostChat(): boolean {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('button')];
  const target = buttons.find((button) => /new session|新会话|新建会话/i.test(button.textContent ?? ''));
  if (target === undefined) return false;
  target.click();
  return true;
}

export async function datasetVersion(): Promise<string | null> {
  const apiBase = getDomainApiBase();
  if (!apiBase) return null;
  try {
    const response = await fetch(`${apiBase}/dataset/version`, { credentials: 'same-origin' });
    if (!response.ok) return null;
    const payload = await response.json() as { dataset_version?: unknown };
    return asText(payload.dataset_version);
  } catch {
    return null;
  }
}


/** Bounded read-only entity lookup through the registered domain data proxy. */
export async function searchEntities(type: string, query: string, limit = 8, expectedVersion?: string): Promise<{ type: string; id: string; label: string | null }[]> {
  const apiBase = getDomainApiBase();
  if (!apiBase) return [];
  const response = await fetch(`${apiBase}/entities/search?type=${encodeURIComponent(type)}&q=${encodeURIComponent(query)}&limit=${limit}`, { credentials: 'same-origin' });
  if (!response.ok) {
    let detail = '';
    try { detail = (await response.text()).slice(0, 200); } catch { /* ignore */ }
    throw new Error(`entities/search: HTTP ${response.status}${detail ? ` — ${detail}` : ''}`);
  }
  const payload = await response.json() as { items?: unknown; dataset_version?: unknown };
  if (expectedVersion !== undefined && payload.dataset_version !== expectedVersion) {
    throw new Error('实体查询的数据集版本与当前草稿不一致；请核对版本后重新搜索选择。');
  }
  if (!Array.isArray(payload.items)) return [];
  return payload.items
    .map((item): { type: string; id: string; label: string | null } | null => {
      const record = asRecord(item);
      const id = asText(record?.id);
      if (id === null) return null;
      return {
        type: asText(record?.type) ?? type,
        id,
        label: asText(record?.label),
      };
    })
    .filter((item): item is { type: string; id: string; label: string | null } => item !== null);
}

export interface HostModelReasoningEffort {
  id: string;
  name?: string;
  description?: string;
}

export interface HostModelReasoning {
  efforts: HostModelReasoningEffort[];
  defaultEffort?: string;
}

export interface HostModelDefault {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

export interface HostModel {
  id: string;
  name: string;
  provider: string;
  providerName?: string;
  description?: string;
  vision?: boolean;
  efforts?: string[];
  reasoning?: HostModelReasoning;
}

export interface HostModelCatalog {
  models: HostModel[];
  defaultSelection: HostModelDefault | null;
  /** Compatibility alias emitted alongside `defaultSelection` by host `getModelCatalog()`. */
  default?: HostModelDefault | null;
}

function parseHostModelReasoning(value: unknown): HostModelReasoning | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const efforts: HostModelReasoningEffort[] = Array.isArray(record.efforts)
    ? record.efforts
      .map((item): HostModelReasoningEffort | null => {
        if (typeof item === 'string') {
          const id = asText(item);
          return id ? { id: id.trim() } : null;
        }
        const obj = asRecord(item);
        const id = asText(obj?.id);
        if (!id) return null;
        const name = asText(obj?.name);
        const description = asText(obj?.description);
        return {
          id: id.trim(),
          ...(name ? { name: name.trim() } : {}),
          ...(description ? { description: description.trim() } : {}),
        };
      })
      .filter((item): item is HostModelReasoningEffort => item !== null)
    : [];
  const defaultEffort = asText(record.defaultEffort)?.trim() || undefined;
  if (efforts.length === 0 && !defaultEffort) return undefined;
  return {
    efforts,
    ...(defaultEffort ? { defaultEffort } : {}),
  };
}

function parseHostModelDefault(value: unknown): HostModelDefault | null {
  const record = asRecord(value);
  const provider = asText(record?.provider)?.trim();
  const model = asText(record?.model)?.trim();
  if (!provider || !model) return null;
  const reasoningEffort = asText(record?.reasoningEffort)?.trim() || undefined;
  return {
    provider,
    model,
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
}

export async function listModels(): Promise<{
  models: HostModel[];
  default: string | null;
  defaultSelection: HostModelDefault | null;
  capabilities: Record<string, unknown> | null;
}> {
  const payload = await json<{
    models?: unknown;
    default?: unknown;
    defaultSelection?: unknown;
    capabilities?: unknown;
  }>('/models');
  const models = Array.isArray(payload.models)
    ? payload.models.map((entry): HostModel | null => {
      const record = asRecord(entry);
      const id = asText(record?.id);
      if (id === null) return null;
      const reasoning = parseHostModelReasoning(record?.reasoning);
      const providerName = asText(record?.providerName)?.trim() || undefined;
      const description = asText(record?.description)?.trim() || undefined;
      const rawEfforts = Array.isArray(record?.efforts)
        ? record.efforts.filter((value): value is string => typeof value === 'string' && value.trim() !== '')
        : undefined;
      const efforts = rawEfforts && rawEfforts.length > 0
        ? rawEfforts
        : (reasoning?.efforts.length ? reasoning.efforts.map((item) => item.id) : undefined);
      return {
        id,
        name: asText(record?.name) ?? id,
        provider: asText(record?.provider) ?? 'model',
        ...(providerName ? { providerName } : {}),
        ...(description ? { description } : {}),
        vision: record?.vision === true,
        ...(efforts ? { efforts } : {}),
        ...(reasoning ? { reasoning } : {}),
      };
    }).filter((entry): entry is HostModel => entry !== null)
    : [];
  return {
    models,
    default: asText(payload.default),
    defaultSelection: parseHostModelDefault(payload.defaultSelection),
    capabilities: asRecord(payload.capabilities),
  };
}

export async function hostVersion(): Promise<{ version: string | null; latest: string | null; checkedAt: string | null }> {
  const payload = await json<{ version?: unknown; latest?: unknown; checkedAt?: unknown }>('/version');
  return { version: asText(payload.version), latest: asText(payload.latest), checkedAt: asText(payload.checkedAt) };
}

/** Research Lab prefill. The host may expose a draft hand-off; when it does
 *  not, the caller copies the prompt and says so instead of pretending. */
export async function startResearchLabDraft(prompt: string): Promise<boolean> {
  const start = window.__dshThoughtDagHost?.startDraft;
  if (typeof start !== 'function') return false;
  try {
    return (await start({ preset: 'research', prompt })) !== false;
  } catch {
    return false;
  }
}
