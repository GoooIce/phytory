// The dsh host bridge used by the native workbench. It is the same
// same-origin HTTP bridge the old canvas used (/thoughtdag/api), so sessions,
// agent followups and logs never go through a model provider directly.
// `dsh` remains the agent loop; this module only lists/reads sessions and
// asks the host to wake one.

const API = '/thoughtdag/api';
import {
  STAGING_MATERIAL_HOST_KINDS,
  WORKBENCH_STATE_PATHS,
} from '../../../packages/workbench-protocols/src/workbench-state-contract.mjs';
import type {
  DomainModeBasePreset,
  DomainModeSkillMounting,
  DomainModeStaticCapabilities,
  DomainQuickTaskDef,
} from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import {
  DYNAMIC_SKILL_AUDIT_PATH,
  DYNAMIC_SKILL_MOUNT_PATH,
  DYNAMIC_SKILL_TOTAL_TIMEOUT_MS,
  isBuiltinGeneralPreset,
  isValidDynamicSkillDriver,
  isValidDynamicSkillMountPhase,
  isValidDynamicSkillRouteKind,
  sanitizeDynamicSkillAuditEntry,
  type DynamicSkillAuditEntry,
  type DynamicSkillDriver,
  type DynamicSkillMountPhase,
  type DynamicSkillMountResult,
  type DynamicSkillRouteKind,
  type MountedSkillSummary,
} from '../../../packages/workbench-protocols/src/dynamic-skill-mounting-contract.mjs';
import type { ResearchQuestion, ResearchQuestionAnswer } from './canvas-question.ts';
import { getDomainApiBase } from './domain-extensions.ts';
import {
  basenameOfWorkspacePath,
  matchFileReferenceCandidates,
  type ExcerptPersistenceInput,
  type ExcerptPersistenceResult,
  type HostStagingMaterialKind,
  type HostWorkspacesState,
  type HostWorkspaceSummary,
  type MaterialsHost,
  type StagingMaterialInput,
  type StagingMaterialRecord,
} from './materials/host.ts';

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
  basePreset?: 'standard' | 'ptc';
  skillMounting?: 'dynamic' | 'static';
  packId?: string;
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
  requiredDatasetSlots?: readonly string[];
  datasetReady?: boolean;
  disabled?: boolean;
  missingDatasetSlots?: readonly string[];
  guidanceRoute?: string;
  domainPackId?: string;
  presetId?: string;
  skillMounting?: 'dynamic' | 'static' | string;
  group?: string;
  groupLabel?: string;
  routeSummary?: string;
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
export interface WorkspaceTreeEntry {
  name: string;
  path: string;
  kind: 'file' | 'directory';
  size: number;
  mtimeMs: number;
}
export interface WorkspaceTreeResult {
  ok: boolean;
  status?: number;
  workspaceId?: string;
  path?: string;
  entries: WorkspaceTreeEntry[];
  truncated: boolean;
  error?: string;
}
export interface WorkspaceSearchResult {
  ok: boolean;
  status?: number;
  workspaceId?: string;
  query?: string;
  items: WorkspaceTreeEntry[];
  truncated: boolean;
  error?: string;
}
export interface WorkspaceBytesReadResult {
  ok: boolean;
  status?: number;
  path?: string;
  size?: number;
  offset?: number;
  bytesRead?: number;
  truncated?: boolean;
  mtimeMs?: number;
  fingerprint?: string;
  sha256?: string;
  bytes?: Uint8Array;
  error?: string;
}
export interface WorkspacePathStatItem {
  path: string;
  exists: boolean;
  kind?: 'file' | 'directory';
  size?: number;
  mtimeMs?: number;
  fingerprint?: string;
  sha256?: string;
}
export interface WorkspaceStatResult {
  ok: boolean;
  status?: number;
  workspaceId?: string;
  items: WorkspacePathStatItem[];
  error?: string;
}
export interface ExternalImportFileResult {
  ok: boolean;
  status?: number;
  workspaceId?: string;
  relativePath?: string;
  filename?: string;
  bundleDir?: string;
  size?: number;
  sha256?: string;
  deduplicated?: boolean;
  error?: string;
}
export interface SourceCacheReadResult {
  ok: boolean;
  status?: number;
  hit: boolean;
  stale: boolean;
  reason?: string;
  sha256?: string;
  expectedSha256?: string;
  currentSha256?: string;
  relativePath?: string;
  content?: string;
  meta?: Record<string, unknown>;
  error?: string;
}
export interface SourceCacheWriteResult {
  ok: boolean;
  status?: number;
  workspaceId?: string;
  sha256?: string;
  relativePath?: string;
  size?: number;
  error?: string;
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
    listWorkspaces(): HostWorkspaceSummary[];
    getWorkspacesState?(): HostWorkspacesState;
    subscribeWorkspaces?(listener: () => void): () => void;
    pickDirectory?(): Promise<string | null>;
    createWorkspace?(input: string | { path: string; title?: string }): Promise<{ workspaceId: string; path?: string; title?: string; existed?: boolean }>;
    openWorkspace?(workspaceId: string): Promise<void>;
    listFileReferences?(workspaceId: string, query?: string): Promise<{ available: boolean; reason?: string; items: HostFileReferenceItem[] }>;
  };
  canvasExecution?: {
    listPresets?(): Promise<DshPresetOption[]>;
    listModels?(): Promise<HostModel[]>;
    getModelCatalog?(): Promise<HostModelCatalog>;
    listSkills?(input?: string | { sessionId?: string; workspaceId?: string }): Promise<DshSkillOption[]>;
    fork?(options: { sessionId: string; atSeq?: number }): Promise<string>;
    selectPreset?(sessionId: string, agentPreset: string): Promise<{ ok: boolean; preset?: string; error?: string }>;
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
  /** Open the unified host Model Connection modal (ADR-0014). */
  openModelConnection?: (options?: { tab?: 'magpie' | 'deepseek' }) => boolean;
  /** Read non-secret host Model Connection summary (ADR-0014). */
  getModelConnectionSummary?: () => HostModelConnectionSummary;
}

export interface HostModelConnectionSummary {
  loaded: boolean;
  hasAnyAvailableModel: boolean;
  magpie: {
    connected: boolean;
    baseURL: string;
    api: string;
    modelCount: number;
    keyConfigured: boolean;
  };
  deepseek: {
    available: boolean;
    signedIn: boolean;
    label: string | null;
  };
}

export function openHostModelConnection(options?: { tab?: 'magpie' | 'deepseek' }): boolean {
  if (typeof window === 'undefined') return false;
  const open = window.__dshThoughtDagHost?.openModelConnection;
  return typeof open === 'function' ? Boolean(open(options)) : false;
}

export function getHostModelConnectionSummary(): HostModelConnectionSummary | null {
  if (typeof window === 'undefined') return null;
  const read = window.__dshThoughtDagHost?.getModelConnectionSummary;
  return typeof read === 'function' ? read() : null;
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

const STAGING_API = WORKBENCH_STATE_PATHS.stagingMaterials;

function makeTimeoutSignal(ms: number, externalSignal?: AbortSignal): AbortSignal | undefined {
  const timeoutSignal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined;
  if (externalSignal && timeoutSignal) {
    if (typeof AbortSignal.any === 'function') {
      return AbortSignal.any([externalSignal, timeoutSignal]);
    }
    return externalSignal;
  }
  return externalSignal ?? timeoutSignal;
}

function safeDecodeHeaderPath(raw: string | null, fallback: string): string {
  if (!raw) return fallback;
  try {
    return decodeURIComponent(raw);
  } catch {
    return fallback;
  }
}

function toHostStagingKind(kind: StagingMaterialInput['kind']): HostStagingMaterialKind {
  return kind === 'image' || kind === 'png' ? STAGING_MATERIAL_HOST_KINDS.png : STAGING_MATERIAL_HOST_KINDS.markdown;
}

function toClientStagingKind(kind: unknown): 'text' | 'image' | null {
  if (kind === 'image' || kind === 'png') return 'image';
  if (kind === 'text' || kind === 'markdown' || kind === 'md') return 'text';
  return null;
}

function toPngDataUrl(pngDataUrl: unknown, pngBase64: unknown): string | undefined {
  if (typeof pngDataUrl === 'string' && pngDataUrl) return pngDataUrl;
  if (typeof pngBase64 === 'string' && pngBase64) return `data:image/png;base64,${pngBase64}`;
  return undefined;
}

function normalizeStagingHostItem(
  rawItem: unknown,
  extra?: { content?: unknown; pngBase64?: unknown },
): StagingMaterialRecord | null {
  const row = asRecord(rawItem);
  if (!row) return null;
  const id = typeof row.id === 'string' && row.id.trim() ? row.id.trim() : null;
  const metadata = asRecord(row.metadata) ?? {};
  const projectIdRaw = typeof row.projectId === 'string' && row.projectId.trim()
    ? row.projectId
    : typeof metadata.projectId === 'string'
      ? metadata.projectId
      : '';
  const projectId = projectIdRaw.trim();
  const kind = toClientStagingKind(row.kind);
  if (!id || !projectId || !kind) return null;
  const sourceNodeId = typeof row.sourceNodeId === 'string'
    ? row.sourceNodeId
    : typeof metadata.sourceNodeId === 'string'
      ? metadata.sourceNodeId
      : '';
  const content = typeof extra?.content === 'string'
    ? extra.content
    : typeof row.content === 'string'
      ? row.content
      : undefined;
  const pngDataUrl = toPngDataUrl(row.pngDataUrl, extra?.pngBase64 ?? row.pngBase64);
  return {
    id,
    projectId,
    sourceNodeId,
    kind,
    ...(content !== undefined ? { content } : {}),
    ...(pngDataUrl !== undefined ? { pngDataUrl } : {}),
    ...(typeof row.filename === 'string' && row.filename.trim() ? { filename: row.filename.trim() } : {}),
    provenance: asRecord(row.provenance) ?? {},
    createdAt: typeof row.createdAt === 'string' && row.createdAt ? row.createdAt : new Date().toISOString(),
  };
}

function normalizeStagingResponseRecord(payload: unknown): StagingMaterialRecord | null {
  const row = asRecord(payload);
  if (!row) return null;
  if ('item' in row) {
    return normalizeStagingHostItem(row.item, { content: row.content, pngBase64: row.pngBase64 });
  }
  return normalizeStagingHostItem(row);
}

export interface HttpMaterialsHostDeps {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  getHostBridge?: () => ThoughtDagHost['researchMaterials'] | undefined;
}

/** Single production HTTP adapter for `/thoughtdag/api/materials/*` and staging-materials, plus ctx-backed workspace bridge. */
function readGlobalResearchMaterialsBridge(): ThoughtDagHost['researchMaterials'] | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    return window.__dshThoughtDagHost?.researchMaterials;
  } catch {
    return undefined;
  }
}

export function createHttpMaterialsHost(deps: HttpMaterialsHostDeps = {}): MaterialsHost {
  const apiBase = deps.apiBase ?? API;
  const getFetch = (): typeof fetch | undefined => (
    deps.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined)
  );
  const getHostBridge = (): ThoughtDagHost['researchMaterials'] | undefined => (
    deps.getHostBridge ? deps.getHostBridge() : readGlobalResearchMaterialsBridge()
  );

  const host: MaterialsHost = {
    listWorkspaces(): HostWorkspaceSummary[] {
      const fn = getHostBridge()?.listWorkspaces;
      return typeof fn === 'function' ? fn() : [];
    },

    getWorkspacesState(): HostWorkspacesState {
      const bridge = getHostBridge();
      if (!bridge) return { phase: 'unavailable', items: [] };
      if (typeof bridge.getWorkspacesState === 'function') {
        return bridge.getWorkspacesState();
      }
      if (typeof bridge.listWorkspaces === 'function') {
        try {
          return { phase: 'ready', items: bridge.listWorkspaces() };
        } catch {
          return { phase: 'loading', items: [] };
        }
      }
      return { phase: 'unavailable', items: [] };
    },

    subscribeWorkspaces(listener: () => void): () => void {
      const sub = getHostBridge()?.subscribeWorkspaces;
      return typeof sub === 'function' ? sub(listener) : () => {};
    },

    canPickDirectory(): boolean {
      return typeof getHostBridge()?.pickDirectory === 'function';
    },

    async pickDirectory(): Promise<string | null> {
      const picker = getHostBridge()?.pickDirectory;
      if (typeof picker !== 'function') return null;
      const picked = await picker();
      return typeof picked === 'string' && picked.trim() ? picked.trim() : null;
    },

    canCreateWorkspace(): boolean {
      return typeof getHostBridge()?.createWorkspace === 'function';
    },

    async createWorkspace(input: string | { path: string; title?: string }) {
      const create = getHostBridge()?.createWorkspace;
      if (typeof create !== 'function') {
        throw new Error('当前宿主不支持创建工作区');
      }
      return create(input);
    },

    async openWorkspace(workspaceId: string): Promise<void> {
      const open = getHostBridge()?.openWorkspace;
      if (typeof open === 'function') {
        await open(workspaceId);
      }
    },

    async listFileReferences(workspaceId: string, query = '') {
      const listRefs = getHostBridge()?.listFileReferences;
      if (typeof listRefs !== 'function') {
        return { available: false, reason: 'unavailable', items: [] };
      }
      return listRefs(workspaceId, query);
    },

    async listWorkspaceTree(
      workspaceId: string,
      options?: { path?: string; depth?: number; limit?: number },
    ): Promise<WorkspaceTreeResult> {
      const trimmedWorkspace = typeof workspaceId === 'string' ? workspaceId.trim() : '';
      if (!trimmedWorkspace) {
        return { ok: false, status: 400, entries: [], truncated: false, error: '需要有效的工作区标识' };
      }
      const fetchFn = getFetch();
      if (typeof fetchFn !== 'function') {
        return { ok: false, status: 0, entries: [], truncated: false, error: '当前环境不可访问宿主文件系统' };
      }
      const params = new URLSearchParams({ workspaceId: trimmedWorkspace });
      if (typeof options?.path === 'string' && options.path.trim()) params.set('path', options.path.trim());
      if (typeof options?.depth === 'number' && Number.isFinite(options.depth)) params.set('depth', String(Math.floor(options.depth)));
      if (typeof options?.limit === 'number' && Number.isFinite(options.limit)) params.set('limit', String(Math.floor(options.limit)));
      try {
        const signal = makeTimeoutSignal(8000);
        const response = await fetchFn(`${apiBase}/materials/tree?${params.toString()}`, {
          method: 'GET',
          credentials: 'same-origin',
          ...(signal ? { signal } : {}),
        });
        const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
        if (!response.ok || !payload || !Array.isArray(payload.entries)) {
          return {
            ok: false,
            status: response.status,
            entries: [],
            truncated: false,
            error: typeof payload?.error === 'string' && payload.error ? payload.error : `浏览工作区目录失败：HTTP ${response.status}`,
          };
        }
        return {
          ok: true,
          workspaceId: typeof payload.workspaceId === 'string' ? payload.workspaceId : trimmedWorkspace,
          path: typeof payload.path === 'string' ? payload.path : '',
          entries: payload.entries as WorkspaceTreeEntry[],
          truncated: payload.truncated === true,
        };
      } catch (error) {
        return {
          ok: false,
          status: 0,
          entries: [],
          truncated: false,
          error: error instanceof Error && error.message ? error.message : '浏览工作区目录请求失败',
        };
      }
    },

    async searchWorkspaceFiles(
      workspaceId: string,
      query = '',
      options?: { limit?: number; kind?: 'all' | 'file' | 'directory' },
    ): Promise<WorkspaceSearchResult> {
      const trimmedWorkspace = typeof workspaceId === 'string' ? workspaceId.trim() : '';
      if (!trimmedWorkspace) {
        return { ok: false, status: 400, items: [], truncated: false, error: '需要有效的工作区标识' };
      }
      const fetchFn = getFetch();
      if (typeof fetchFn !== 'function') {
        return { ok: false, status: 0, items: [], truncated: false, error: '当前环境不可访问宿主文件系统' };
      }
      const normalizedQuery = String(query ?? '');
      const params = new URLSearchParams({ workspaceId: trimmedWorkspace, q: normalizedQuery });
      if (typeof options?.limit === 'number' && Number.isFinite(options.limit)) params.set('limit', String(Math.floor(options.limit)));
      if (options?.kind === 'file' || options?.kind === 'directory' || options?.kind === 'all') params.set('kind', options.kind);
      try {
        const signal = makeTimeoutSignal(8000);
        const response = await fetchFn(`${apiBase}/materials/search?${params.toString()}`, {
          method: 'GET',
          credentials: 'same-origin',
          ...(signal ? { signal } : {}),
        });
        const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
        if (!response.ok || !payload || !Array.isArray(payload.items)) {
          return {
            ok: false,
            status: response.status,
            items: [],
            truncated: false,
            error: typeof payload?.error === 'string' && payload.error ? payload.error : `搜索工作区文件失败：HTTP ${response.status}`,
          };
        }
        return {
          ok: true,
          workspaceId: typeof payload.workspaceId === 'string' ? payload.workspaceId : trimmedWorkspace,
          query: typeof payload.query === 'string' ? payload.query : normalizedQuery,
          items: payload.items as WorkspaceTreeEntry[],
          truncated: payload.truncated === true,
        };
      } catch (error) {
        return {
          ok: false,
          status: 0,
          items: [],
          truncated: false,
          error: error instanceof Error && error.message ? error.message : '搜索工作区文件请求失败',
        };
      }
    },

    async readWorkspaceBytes(input: {
      workspaceId: string;
      path: string;
      offset?: number;
      length?: number;
    }): Promise<WorkspaceBytesReadResult> {
      const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : '';
      const relPath = typeof input?.path === 'string' ? input.path.trim() : '';
      if (!workspaceId || !relPath) {
        return { ok: false, status: 400, error: '需要有效的工作区与文件相对路径' };
      }
      const fetchFn = getFetch();
      if (typeof fetchFn !== 'function') {
        return { ok: false, status: 0, error: '当前环境不可访问宿主文件系统' };
      }
      const params = new URLSearchParams({ workspaceId, path: relPath });
      if (typeof input.offset === 'number' && Number.isFinite(input.offset) && input.offset >= 0) {
        params.set('offset', String(Math.floor(input.offset)));
      }
      if (typeof input.length === 'number' && Number.isFinite(input.length) && input.length > 0) {
        params.set('length', String(Math.floor(input.length)));
      }
      try {
        const signal = makeTimeoutSignal(20000);
        const response = await fetchFn(`${apiBase}/materials/workspace-bytes?${params.toString()}`, {
          method: 'GET',
          credentials: 'same-origin',
          ...(signal ? { signal } : {}),
        });
        if (!response.ok) {
          const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
          return {
            ok: false,
            status: response.status,
            error: typeof payload?.error === 'string' && payload.error ? payload.error : `读取工作区文件失败：HTTP ${response.status}`,
          };
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        const rawPath = response.headers.get('x-phytory-path');
        const size = Number.parseInt(response.headers.get('x-phytory-size') ?? String(bytes.byteLength), 10);
        const offset = Number.parseInt(response.headers.get('x-phytory-offset') ?? '0', 10);
        const bytesRead = Number.parseInt(response.headers.get('x-phytory-bytes-read') ?? String(bytes.byteLength), 10);
        const mtimeMs = Number.parseInt(response.headers.get('x-phytory-mtime-ms') ?? '0', 10);
        const sha256 = response.headers.get('x-phytory-sha256') || undefined;
        const fingerprint = response.headers.get('x-phytory-fingerprint') || sha256 || `mtime:${mtimeMs}:${size}`;
        return {
          ok: true,
          path: safeDecodeHeaderPath(rawPath, relPath),
          size: Number.isFinite(size) ? size : bytes.byteLength,
          offset: Number.isFinite(offset) ? offset : 0,
          bytesRead: Number.isFinite(bytesRead) ? bytesRead : bytes.byteLength,
          truncated: response.headers.get('x-phytory-truncated') === '1',
          mtimeMs: Number.isFinite(mtimeMs) ? mtimeMs : 0,
          fingerprint,
          ...(sha256 ? { sha256 } : {}),
          bytes,
        };
      } catch (error) {
        return {
          ok: false,
          status: 0,
          error: error instanceof Error && error.message ? error.message : '读取工作区文件字节请求失败',
        };
      }
    },

    async statWorkspacePaths(
      workspaceId: string,
      paths: string[],
      options?: { includeHash?: boolean },
    ): Promise<WorkspaceStatResult> {
      const trimmedWorkspace = typeof workspaceId === 'string' ? workspaceId.trim() : '';
      if (!trimmedWorkspace || !Array.isArray(paths)) {
        return { ok: false, status: 400, items: [], error: '需要有效的工作区标识与路径列表' };
      }
      const fetchFn = getFetch();
      if (typeof fetchFn !== 'function') {
        return { ok: false, status: 0, items: [], error: '当前环境不可访问宿主文件系统' };
      }
      try {
        const signal = makeTimeoutSignal(15000);
        const response = await fetchFn(`${apiBase}/materials/stat`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            workspaceId: trimmedWorkspace,
            paths,
            ...(typeof options?.includeHash === 'boolean' ? { includeHash: options.includeHash } : {}),
          }),
          ...(signal ? { signal } : {}),
        });
        const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
        if (!response.ok || !payload || !Array.isArray(payload.items)) {
          return {
            ok: false,
            status: response.status,
            items: [],
            error: typeof payload?.error === 'string' && payload.error ? payload.error : `探测工作区路径失败：HTTP ${response.status}`,
          };
        }
        return {
          ok: true,
          workspaceId: typeof payload.workspaceId === 'string' ? payload.workspaceId : trimmedWorkspace,
          items: payload.items as WorkspacePathStatItem[],
        };
      } catch (error) {
        return {
          ok: false,
          status: 0,
          items: [],
          error: error instanceof Error && error.message ? error.message : '探测工作区路径请求失败',
        };
      }
    },

    async importExternalFile(input: {
      workspaceId: string;
      filename: string;
      bytes: Uint8Array | ArrayBuffer;
      bundleDir?: string;
      relativePath?: string;
    }): Promise<ExternalImportFileResult> {
      const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : '';
      const filename = typeof input?.filename === 'string' ? input.filename.trim() : '';
      const rawBytes = input?.bytes;
      if (!workspaceId || !filename || !(rawBytes instanceof Uint8Array || rawBytes instanceof ArrayBuffer)) {
        return { ok: false, status: 400, error: '需要有效的工作区标识、文件名与文件内容' };
      }
      const fetchFn = getFetch();
      if (typeof fetchFn !== 'function') {
        return { ok: false, status: 0, error: '当前环境不可访问宿主文件系统' };
      }
      const params = new URLSearchParams({ workspaceId, filename });
      if (typeof input.bundleDir === 'string' && input.bundleDir.trim()) params.set('bundleDir', input.bundleDir.trim());
      if (typeof input.relativePath === 'string' && input.relativePath.trim()) params.set('relativePath', input.relativePath.trim());
      const rawBody = new Uint8Array(rawBytes);
      try {
        const signal = makeTimeoutSignal(30000);
        const response = await fetchFn(`${apiBase}/materials/imports?${params.toString()}`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/octet-stream' },
          body: rawBody,
          ...(signal ? { signal } : {}),
        });
        const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
        if (!response.ok || !payload || typeof payload.relativePath !== 'string') {
          return {
            ok: false,
            status: response.status,
            error: typeof payload?.error === 'string' && payload.error ? payload.error : `写入导入副本失败：HTTP ${response.status}`,
          };
        }
        return {
          ok: true,
          workspaceId: typeof payload.workspaceId === 'string' ? payload.workspaceId : workspaceId,
          relativePath: payload.relativePath,
          filename: typeof payload.filename === 'string' ? payload.filename : filename,
          ...(typeof payload.bundleDir === 'string' ? { bundleDir: payload.bundleDir } : {}),
          size: typeof payload.size === 'number' ? payload.size : rawBody.byteLength,
          sha256: typeof payload.sha256 === 'string' ? payload.sha256 : undefined,
          deduplicated: payload.deduplicated === true,
        };
      } catch (error) {
        return {
          ok: false,
          status: 0,
          error: error instanceof Error && error.message ? error.message : '写入导入副本请求失败',
        };
      }
    },

    async readSourceCache(input: {
      workspaceId: string;
      sha256?: string;
      sourcePath?: string;
    }): Promise<SourceCacheReadResult> {
      const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : '';
      const sha256 = typeof input?.sha256 === 'string' ? input.sha256.trim() : '';
      const sourcePath = typeof input?.sourcePath === 'string' ? input.sourcePath.trim() : '';
      if (!workspaceId || (!sha256 && !sourcePath)) {
        return { ok: false, status: 400, hit: false, stale: false, error: '需要工作区标识以及 sha256 或原文件路径' };
      }
      const fetchFn = getFetch();
      if (typeof fetchFn !== 'function') {
        return { ok: false, status: 0, hit: false, stale: false, error: '当前环境不可访问宿主文件系统' };
      }
      const params = new URLSearchParams({ workspaceId });
      if (sha256) params.set('sha256', sha256);
      if (sourcePath) params.set('sourcePath', sourcePath);
      try {
        const signal = makeTimeoutSignal(10000);
        const response = await fetchFn(`${apiBase}/materials/source-cache?${params.toString()}`, {
          method: 'GET',
          credentials: 'same-origin',
          ...(signal ? { signal } : {}),
        });
        const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
        if (!response.ok || !payload) {
          return {
            ok: false,
            status: response.status,
            hit: false,
            stale: false,
            error: typeof payload?.error === 'string' && payload.error ? payload.error : `读取伴生缓存失败：HTTP ${response.status}`,
          };
        }
        return {
          ok: true,
          hit: payload.hit === true,
          stale: payload.stale === true,
          ...(typeof payload.reason === 'string' ? { reason: payload.reason } : {}),
          ...(typeof payload.sha256 === 'string' ? { sha256: payload.sha256 } : {}),
          ...(typeof payload.expectedSha256 === 'string' ? { expectedSha256: payload.expectedSha256 } : {}),
          ...(typeof payload.currentSha256 === 'string' ? { currentSha256: payload.currentSha256 } : {}),
          ...(typeof payload.relativePath === 'string' ? { relativePath: payload.relativePath } : {}),
          ...(typeof payload.content === 'string' ? { content: payload.content } : {}),
          ...(payload.meta && typeof payload.meta === 'object' ? { meta: payload.meta as Record<string, unknown> } : {}),
        };
      } catch (error) {
        return {
          ok: false,
          status: 0,
          hit: false,
          stale: false,
          error: error instanceof Error && error.message ? error.message : '读取伴生缓存请求失败',
        };
      }
    },

    async writeSourceCache(input: {
      workspaceId: string;
      sourceSha256: string;
      sourcePath?: string;
      content: string;
      format?: string;
    }): Promise<SourceCacheWriteResult> {
      const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : '';
      const sourceSha256 = typeof input?.sourceSha256 === 'string' ? input.sourceSha256.trim() : '';
      const content = typeof input?.content === 'string' ? input.content : null;
      if (!workspaceId || !sourceSha256 || content === null) {
        return { ok: false, status: 400, error: '需要工作区标识、原件 sha256 与伴生文本内容' };
      }
      const fetchFn = getFetch();
      if (typeof fetchFn !== 'function') {
        return { ok: false, status: 0, error: '当前环境不可访问宿主文件系统' };
      }
      try {
        const signal = makeTimeoutSignal(15000);
        const response = await fetchFn(`${apiBase}/materials/source-cache`, {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            workspaceId,
            sourceSha256,
            content,
            ...(typeof input.sourcePath === 'string' && input.sourcePath.trim() ? { sourcePath: input.sourcePath.trim() } : {}),
            ...(typeof input.format === 'string' && input.format.trim() ? { format: input.format.trim() } : {}),
          }),
          ...(signal ? { signal } : {}),
        });
        const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
        if (!response.ok || !payload || typeof payload.relativePath !== 'string') {
          return {
            ok: false,
            status: response.status,
            error: typeof payload?.error === 'string' && payload.error ? payload.error : `写入伴生缓存失败：HTTP ${response.status}`,
          };
        }
        return {
          ok: true,
          workspaceId: typeof payload.workspaceId === 'string' ? payload.workspaceId : workspaceId,
          sha256: typeof payload.sha256 === 'string' ? payload.sha256 : sourceSha256,
          relativePath: payload.relativePath,
          ...(typeof payload.size === 'number' ? { size: payload.size } : {}),
        };
      } catch (error) {
        return {
          ok: false,
          status: 0,
          error: error instanceof Error && error.message ? error.message : '写入伴生缓存请求失败',
        };
      }
    },

    async persistExcerpt(
      workspaceId: string,
      record: ExcerptPersistenceInput,
    ): Promise<ExcerptPersistenceResult> {
      const trimmedWorkspace = typeof workspaceId === 'string' ? workspaceId.trim() : '';
      const excerptId = typeof record?.excerptId === 'string' ? record.excerptId.trim() : '';
      if (!trimmedWorkspace || !excerptId) {
        return { ok: false, rejected: true, status: 400, error: '需要有效的工作区标识与摘录标识' };
      }
      const fetchFn = getFetch();
      if (typeof fetchFn !== 'function') {
        return { ok: false, rejected: false, status: 0, error: '当前环境不可访问宿主文件系统' };
      }
      try {
        const signal = makeTimeoutSignal(15000);
        const response = await fetchFn(`${apiBase}/materials/excerpts`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            workspaceId: trimmedWorkspace,
            id: excerptId,
            kind: record.kind,
            ...(record.kind === 'text' ? { content: record.content ?? '' } : { pngDataUrl: record.pngDataUrl ?? '' }),
            provenance: {
              ...record.provenance,
              sourceNodeId: record.sourceNodeId,
              createdAt: record.createdAt,
            },
          }),
          ...(signal ? { signal } : {}),
        });
        if (!response.ok) {
          let message = `HTTP ${response.status}`;
          try {
            const errBody = await response.json() as { error?: unknown };
            if (typeof errBody.error === 'string' && errBody.error) message = errBody.error;
          } catch { /* ignore */ }
          return {
            ok: false,
            rejected: response.status >= 400 && response.status < 500,
            status: response.status,
            error: message,
          };
        }
        const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
        if (!payload || typeof payload.relativePath !== 'string') {
          return { ok: false, rejected: false, status: response.status, error: '摘录落盘响应格式无效' };
        }
        return {
          ok: true,
          relativePath: payload.relativePath,
          ...(typeof payload.filename === 'string' ? { filename: payload.filename } : {}),
          ...(typeof payload.workspaceId === 'string' ? { workspaceId: payload.workspaceId } : {}),
        };
      } catch (error) {
        return {
          ok: false,
          rejected: false,
          status: 0,
          error: error instanceof Error && error.message ? error.message : String(error),
        };
      }
    },

    async findWorkspaceMatches(
      workspaceId: string,
      name: string,
      isDirectory = false,
    ): Promise<HostWorkspaceMatchResult> {
      const trimmedWorkspace = typeof workspaceId === 'string' ? workspaceId.trim() : '';
      const trimmedName = typeof name === 'string' ? name.trim() : '';
      if (!trimmedWorkspace || !trimmedName) {
        return { status: 'unmatched', candidates: [] };
      }
      const listed = await host.listFileReferences(trimmedWorkspace, trimmedName).catch(() => ({
        available: false,
        reason: 'error',
        items: [] as HostFileReferenceItem[],
      }));
      if (listed.available) {
        const res = matchFileReferenceCandidates(listed.items, trimmedName, isDirectory);
        return {
          status: res.workspacePathStatus,
          ...(res.workspacePath ? { workspacePath: res.workspacePath } : {}),
          candidates: res.workspacePathCandidates,
          ...(res.reason ? { reason: res.reason } : {}),
        };
      }
      const base = basenameOfWorkspacePath(trimmedName);
      const searched = await host.searchWorkspaceFiles(trimmedWorkspace, base, { limit: 100 });
      if (!searched.ok) {
        return {
          status: 'unmatched',
          candidates: [],
          ...(listed.reason ? { reason: listed.reason } : {}),
        };
      }
      const res = matchFileReferenceCandidates(
        searched.items.map((item) => ({ path: item.path, kind: item.kind })),
        trimmedName,
        isDirectory,
      );
      return {
        status: res.workspacePathStatus,
        ...(res.workspacePath ? { workspacePath: res.workspacePath } : {}),
        candidates: res.workspacePathCandidates,
      };
    },

    async probeDatabase(
      workspaceId: string,
      path: string,
      options?: { signal?: AbortSignal },
    ): Promise<DbProbeResponse> {
      const trimmedWorkspace = typeof workspaceId === 'string' ? workspaceId.trim() : '';
      const trimmedPath = typeof path === 'string' ? path.trim() : '';
      if (!trimmedWorkspace || !trimmedPath) {
        return { ok: false, status: 400, error: '需要有效的工作区与文件相对路径' };
      }
      const fetchFn = getFetch();
      if (typeof fetchFn !== 'function') {
        return { ok: false, status: 0, error: '当前环境不可访问宿主文件系统' };
      }
      try {
        const signal = makeTimeoutSignal(15000, options?.signal);
        const query = `workspaceId=${encodeURIComponent(trimmedWorkspace)}&path=${encodeURIComponent(trimmedPath)}`;
        const response = await fetchFn(`${apiBase}/materials/db-probe?${query}`, {
          method: 'GET',
          credentials: 'same-origin',
          ...(signal ? { signal } : {}),
        });
        const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
        if (!response.ok || !payload || typeof payload.engine !== 'string' || !Array.isArray(payload.tables)) {
          return {
            ok: false,
            status: response.status,
            error: typeof payload?.error === 'string' && payload.error
              ? payload.error
              : `数据库只读探测失败：HTTP ${response.status}`,
          };
        }
        return {
          ok: true,
          engine: payload.engine as 'sqlite' | 'duckdb' | 'parquet',
          tables: payload.tables as DbProbeResponse extends { ok: true; tables: infer T } ? T : never,
          truncated: payload.truncated === true,
          warnings: Array.isArray(payload.warnings)
            ? payload.warnings.filter((item): item is string => typeof item === 'string')
            : [],
        };
      } catch (error) {
        if (options?.signal?.aborted) {
          throw error;
        }
        return {
          ok: false,
          status: 0,
          error: error instanceof Error && error.message ? error.message : '数据库只读探测请求失败',
        };
      }
    },

    async readWorkspaceText(input: { workspaceId?: string; path: string }): Promise<WorkspaceTextReadResult> {
      const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : '';
      const relPath = typeof input?.path === 'string' ? input.path.trim() : '';
      if (!workspaceId || !relPath) {
        return { ok: false, status: 400, error: '需要有效的工作区与文件相对路径' };
      }
      const fetchFn = getFetch();
      if (typeof fetchFn !== 'function') {
        return { ok: false, status: 0, error: '当前环境不可访问宿主文件系统' };
      }
      try {
        const signal = makeTimeoutSignal(10000);
        const query = `workspaceId=${encodeURIComponent(workspaceId)}&path=${encodeURIComponent(relPath)}`;
        const response = await fetchFn(`${apiBase}/materials/workspace-read?${query}`, {
          method: 'GET',
          credentials: 'same-origin',
          ...(signal ? { signal } : {}),
        });
        const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
        if (!response.ok || !payload || typeof payload.content !== 'string') {
          return {
            ok: false,
            status: response.status,
            error: typeof payload?.error === 'string' && payload.error
              ? payload.error
              : `读取工作区文件失败：HTTP ${response.status}`,
          };
        }
        return {
          ok: true,
          path: typeof payload.path === 'string' ? payload.path : relPath,
          ...(typeof payload.name === 'string' ? { name: payload.name } : {}),
          ...(typeof payload.size === 'number' ? { size: payload.size } : {}),
          truncated: payload.truncated === true,
          content: payload.content,
        };
      } catch (error) {
        return {
          ok: false,
          status: 0,
          error: error instanceof Error && error.message ? error.message : '读取工作区文件请求失败',
        };
      }
    },

    async openWorkspacePath(input: { workspaceId: string; path?: string }): Promise<WorkspacePathOpenResult> {
      const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : '';
      const relPath = typeof input?.path === 'string' && input.path.trim() ? input.path.trim() : '.';
      if (!workspaceId) {
        return { ok: false, status: 400, error: '需要有效的工作区标识' };
      }
      const fetchFn = getFetch();
      if (typeof fetchFn !== 'function') {
        return { ok: false, status: 0, error: '当前环境不可访问宿主文件系统' };
      }
      try {
        const signal = makeTimeoutSignal(10000);
        const response = await fetchFn(`${apiBase}/materials/open-path`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ workspaceId, path: relPath }),
          ...(signal ? { signal } : {}),
        });
        const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
        if (!response.ok || !payload?.ok) {
          return {
            ok: false,
            status: response.status,
            error: typeof payload?.error === 'string' && payload.error ? payload.error : `打开路径失败：HTTP ${response.status}`,
          };
        }
        return {
          ok: true,
          workspaceId: typeof payload.workspaceId === 'string' ? payload.workspaceId : workspaceId,
          path: typeof payload.path === 'string' ? payload.path : relPath,
          ...(typeof payload.resolvedPath === 'string' ? { resolvedPath: payload.resolvedPath } : {}),
        };
      } catch (error) {
        return {
          ok: false,
          status: 0,
          error: error instanceof Error && error.message ? error.message : '打开工作区路径请求失败',
        };
      }
    },

    async saveStagingMaterial(input: StagingMaterialInput): Promise<StagingMaterialRecord> {
      const id = input.id.trim();
      const projectId = input.projectId.trim();
      if (!id || !projectId) {
        throw new Error('暂存资料摘录缺少 id 或 projectId');
      }
      const fetchFn = getFetch();
      if (typeof fetchFn !== 'function') {
        throw new Error('当前环境不可访问宿主暂存区');
      }
      const hostKind = toHostStagingKind(input.kind);
      const clientKind: 'text' | 'image' = hostKind === 'png' ? 'image' : 'text';
      const sourceNodeId = input.sourceNodeId ?? '';
      const body: Record<string, unknown> = {
        id,
        kind: hostKind,
        ...(hostKind === 'png'
          ? (input.pngDataUrl ? { pngDataUrl: input.pngDataUrl } : { pngBase64: input.pngBase64 ?? '' })
          : { content: input.content ?? '' }),
        ...(input.filename ? { filename: input.filename } : {}),
        provenance: input.provenance ?? {},
        metadata: {
          projectId,
          ...(sourceNodeId ? { sourceNodeId } : {}),
        },
      };
      const signal = makeTimeoutSignal(10000);
      const response = await fetchFn(STAGING_API, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) {
        throw new Error(`保存暂存资料摘录失败（HTTP ${response.status}）`);
      }
      const decoded = normalizeStagingResponseRecord(await response.json().catch(() => null));
      if (decoded) {
        return {
          ...decoded,
          ...(decoded.content === undefined && input.content !== undefined ? { content: input.content } : {}),
          ...(decoded.pngDataUrl === undefined && input.pngDataUrl !== undefined ? { pngDataUrl: input.pngDataUrl } : {}),
        };
      }
      return {
        id,
        projectId,
        sourceNodeId,
        kind: clientKind,
        ...(input.content !== undefined ? { content: input.content } : {}),
        ...(input.pngDataUrl !== undefined ? { pngDataUrl: input.pngDataUrl } : {}),
        ...(input.filename ? { filename: input.filename } : {}),
        provenance: input.provenance ?? {},
        createdAt: input.createdAt ?? new Date().toISOString(),
      };
    },

    async listStagingMaterials(projectId?: string): Promise<StagingMaterialRecord[]> {
      const fetchFn = getFetch();
      if (typeof fetchFn !== 'function') return [];
      const signal = makeTimeoutSignal(10000);
      const response = await fetchFn(STAGING_API, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        ...(signal ? { signal } : {}),
      });
      if (response.status === 404) return [];
      if (!response.ok) {
        throw new Error(`读取暂存资料摘录列表失败（HTTP ${response.status}）`);
      }
      const payload = await response.json().catch(() => null) as unknown;
      const rawItems = Array.isArray(payload)
        ? payload
        : asRecord(payload) && Array.isArray((payload as Record<string, unknown>).items)
          ? (payload as Record<string, unknown>).items as unknown[]
          : [];
      const items = rawItems
        .map((entry) => normalizeStagingHostItem(entry))
        .filter((item): item is StagingMaterialRecord => item !== null);
      return projectId ? items.filter((item) => item.projectId === projectId) : items;
    },

    async readStagingMaterial(id: string): Promise<StagingMaterialRecord | null> {
      const fetchFn = getFetch();
      if (!id.trim() || typeof fetchFn !== 'function') return null;
      const signal = makeTimeoutSignal(10000);
      const response = await fetchFn(`${STAGING_API}/${encodeURIComponent(id.trim())}`, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        ...(signal ? { signal } : {}),
      });
      if (response.status === 404) return null;
      if (!response.ok) {
        throw new Error(`读取暂存资料摘录失败（HTTP ${response.status}）`);
      }
      return normalizeStagingResponseRecord(await response.json().catch(() => null));
    },

    async deleteStagingMaterial(id: string): Promise<boolean> {
      const fetchFn = getFetch();
      if (!id.trim() || typeof fetchFn !== 'function') return false;
      const signal = makeTimeoutSignal(10000);
      const response = await fetchFn(`${STAGING_API}/${encodeURIComponent(id.trim())}`, {
        method: 'DELETE',
        credentials: 'same-origin',
        ...(signal ? { signal } : {}),
      });
      if (response.status === 404) return false;
      if (!response.ok) {
        throw new Error(`删除暂存资料摘录失败（HTTP ${response.status}）`);
      }
      return true;
    },
  };

  return host;
}

export const defaultMaterialsHost: MaterialsHost = createHttpMaterialsHost();

export function hasMaterialsHostBridge(): boolean {
  return Boolean(readGlobalResearchMaterialsBridge());
}

/** Open a verified local file or directory inside the workspace via the host route. */
export function openWorkspacePath(input: {
  workspaceId: string;
  path?: string;
}): Promise<WorkspacePathOpenResult> {
  return defaultMaterialsHost.openWorkspacePath(input);
}

/** Browse a bound workspace directory tree without requiring an active dsh session. */
export function listWorkspaceTree(
  workspaceId: string,
  options?: { path?: string; depth?: number; limit?: number },
): Promise<WorkspaceTreeResult> {
  return defaultMaterialsHost.listWorkspaceTree(workspaceId, options);
}

/** Search files and directories inside a bound workspace without requiring an active dsh session. */
export function searchWorkspaceFiles(
  workspaceId: string,
  query = '',
  options?: { limit?: number; kind?: 'all' | 'file' | 'directory' },
): Promise<WorkspaceSearchResult> {
  return defaultMaterialsHost.searchWorkspaceFiles(workspaceId, query, options);
}

/** Read a bounded binary or text slice from a workspace file with fingerprint metadata. */
export function readWorkspaceBytes(input: {
  workspaceId: string;
  path: string;
  offset?: number;
  length?: number;
}): Promise<WorkspaceBytesReadResult> {
  return defaultMaterialsHost.readWorkspaceBytes(input);
}

/** Batch probe workspace path existence and content fingerprints. */
export function statWorkspacePaths(
  workspaceId: string,
  paths: string[],
  options?: { includeHash?: boolean },
): Promise<WorkspaceStatResult> {
  return defaultMaterialsHost.statWorkspacePaths(workspaceId, paths, options);
}

/** Persist an external file copy under `.phytory/runtime/imports/` with content-hash deduplication. */
export function importExternalFile(input: {
  workspaceId: string;
  filename: string;
  bytes: Uint8Array | ArrayBuffer;
  bundleDir?: string;
  relativePath?: string;
}): Promise<ExternalImportFileResult> {
  return defaultMaterialsHost.importExternalFile(input);
}

/** Read a sha256-verified companion Markdown cache entry from `.phytory/runtime/source-cache/`. */
export function readSourceCache(input: {
  workspaceId: string;
  sha256?: string;
  sourcePath?: string;
}): Promise<SourceCacheReadResult> {
  return defaultMaterialsHost.readSourceCache(input);
}

/** Write a sha256-keyed companion Markdown cache entry under `.phytory/runtime/source-cache/`. */
export function writeSourceCache(input: {
  workspaceId: string;
  sourceSha256: string;
  sourcePath?: string;
  content: string;
  format?: string;
}): Promise<SourceCacheWriteResult> {
  return defaultMaterialsHost.writeSourceCache(input);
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

export type {
  DynamicSkillAuditEntry,
  DynamicSkillDriver,
  DynamicSkillMountPhase,
  DynamicSkillMountResult,
  DynamicSkillRouteKind,
  MountedSkillSummary,
};

export interface DynamicSkillMountRequest {
  agentPreset: string;
  prompt: string;
  sessionId?: string;
  turnKey?: string;
  quickTaskId?: string | null;
  workspaceId?: string;
  workspaceSignals?: readonly string[];
  signal?: AbortSignal;
}

export interface DynamicSkillMountClientDeps {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function normalizeMountedSkillSummary(raw: unknown): MountedSkillSummary | null {
  const rec = asRecord(raw);
  const id = asText(rec?.id)?.trim();
  const packId = asText(rec?.packId)?.trim();
  if (!id || !packId) return null;
  const subdomain = typeof rec?.subdomain === 'string' ? rec.subdomain.trim() : '';
  const summary = typeof rec?.summary === 'string' ? rec.summary.trim() : '';
  const group = asText(rec?.group)?.trim() || undefined;
  const titleZh = asText(rec?.titleZh)?.trim() || undefined;
  return {
    id,
    subdomain,
    packId,
    summary,
    ...(group ? { group } : {}),
    ...(titleZh ? { titleZh } : {}),
  };
}

function normalizeStringList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw
    .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    .map((item) => item.trim());
  return list.length > 0 ? list : undefined;
}

/**
 * Request per-turn Domain Mode dynamic skill mounting from the host (`POST /thoughtdag/api/domain-skills/mount`).
 * Builtin general presets return immediately in 0ms with zero network requests.
 * Strictly fail-open on any network, timeout, HTTP, or payload error so message submission is never blocked.
 */
export async function mountDynamicDomainSkills(
  request: DynamicSkillMountRequest,
  deps: DynamicSkillMountClientDeps = {},
): Promise<DynamicSkillMountResult> {
  const startedAt = Date.now();
  const agentPreset = typeof request.agentPreset === 'string' && request.agentPreset.trim()
    ? request.agentPreset.trim()
    : 'standard';
  const quickTaskId = typeof request.quickTaskId === 'string' && request.quickTaskId.trim()
    ? request.quickTaskId.trim()
    : undefined;
  const fallbackRouteKind: DynamicSkillRouteKind = quickTaskId ? 'quick_task_narrow' : 'two_stage';

  if (isBuiltinGeneralPreset(agentPreset)) {
    return {
      ok: true,
      phase: 'idle',
      routeKind: 'none',
      agentPreset,
      mountedSkills: [],
      decisionDurationMs: 0,
      reasonCode: 'builtin_preset',
      driver: 'local',
    };
  }

  const fetchFn = deps.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  if (typeof fetchFn !== 'function') {
    return {
      ok: true,
      phase: 'fail_open',
      routeKind: fallbackRouteKind,
      agentPreset,
      mountedSkills: [],
      decisionDurationMs: 0,
      reasonCode: 'host_unavailable',
      driver: 'fallback',
      ...(quickTaskId ? { quickTaskId } : {}),
    };
  }

  const apiBase = deps.apiBase ?? API;
  const endpoint = `${apiBase}${DYNAMIC_SKILL_MOUNT_PATH.replace(/^\/api/, '')}`;
  const clientTimeoutMs = typeof deps.timeoutMs === 'number' && Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0
    ? Math.floor(deps.timeoutMs)
    : DYNAMIC_SKILL_TOTAL_TIMEOUT_MS + 1000;
  const signal = makeTimeoutSignal(clientTimeoutMs, request.signal);

  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        agentPreset,
        prompt: typeof request.prompt === 'string' ? request.prompt : '',
        ...(request.sessionId ? { sessionId: request.sessionId } : {}),
        ...(request.turnKey ? { turnKey: request.turnKey } : {}),
        ...(quickTaskId ? { quickTaskId } : {}),
        ...(request.workspaceId ? { workspaceId: request.workspaceId } : {}),
        ...(Array.isArray(request.workspaceSignals) ? { workspaceSignals: [...request.workspaceSignals] } : {}),
      }),
      ...(signal ? { signal } : {}),
    });

    const raw = await response.json().catch(() => null);
    const rec = asRecord(raw);
    if (!response.ok || !rec || rec.ok !== true) {
      return {
        ok: true,
        phase: 'fail_open',
        routeKind: fallbackRouteKind,
        agentPreset,
        mountedSkills: [],
        decisionDurationMs: Math.max(0, Date.now() - startedAt),
        reasonCode: response.ok ? 'invalid_payload' : `host_http_${response.status}`,
        driver: 'fallback',
        ...(quickTaskId ? { quickTaskId } : {}),
      };
    }

    const phase: DynamicSkillMountPhase = isValidDynamicSkillMountPhase(rec.phase) ? rec.phase : 'fail_open';
    const routeKind: DynamicSkillRouteKind = isValidDynamicSkillRouteKind(rec.routeKind) ? rec.routeKind : fallbackRouteKind;
    const driver: DynamicSkillDriver = isValidDynamicSkillDriver(rec.driver) ? rec.driver : 'fallback';
    const mountedSkills = Array.isArray(rec.mountedSkills)
      ? rec.mountedSkills
        .map(normalizeMountedSkillSummary)
        .filter((item): item is MountedSkillSummary => item !== null)
      : [];
    const deliverables = normalizeStringList(rec.deliverables);
    const stopConditions = normalizeStringList(rec.stopConditions);
    const decisionDurationMs = asNumber(rec.decisionDurationMs) ?? Math.max(0, Date.now() - startedAt);
    const reasonCode = asText(rec.reasonCode)?.trim() || 'unknown';
    const injectionToken = asText(rec.injectionToken)?.trim() || undefined;
    const resolvedQuickTaskId = asText(rec.quickTaskId)?.trim() || quickTaskId;

    return {
      ok: true,
      phase,
      routeKind,
      agentPreset: asText(rec.agentPreset)?.trim() || agentPreset,
      mountedSkills,
      ...(deliverables ? { deliverables } : {}),
      ...(stopConditions ? { stopConditions } : {}),
      decisionDurationMs: Math.max(0, Math.floor(decisionDurationMs)),
      reasonCode,
      driver,
      ...(injectionToken ? { injectionToken } : {}),
      ...(resolvedQuickTaskId ? { quickTaskId: resolvedQuickTaskId } : {}),
    };
  } catch (error) {
    const isAbort = error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
    return {
      ok: true,
      phase: 'fail_open',
      routeKind: fallbackRouteKind,
      agentPreset,
      mountedSkills: [],
      decisionDurationMs: Math.max(0, Date.now() - startedAt),
      reasonCode: isAbort ? 'timeout' : 'host_unreachable',
      driver: 'fallback',
      ...(quickTaskId ? { quickTaskId } : {}),
    };
  }
}

/**
 * Fetch recent redacted Dynamic Skill Mounting audit entries (`GET /thoughtdag/api/domain-skills/audit`).
 */
export async function fetchDynamicSkillAudit(
  limit = 50,
  deps: DynamicSkillMountClientDeps = {},
): Promise<{ ok: boolean; entries: DynamicSkillAuditEntry[] }> {
  const fetchFn = deps.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  if (typeof fetchFn !== 'function') return { ok: false, entries: [] };
  const apiBase = deps.apiBase ?? API;
  const boundedLimit = Math.max(1, Math.min(500, Math.floor(Number.isFinite(limit) ? limit : 50)));
  const endpoint = `${apiBase}${DYNAMIC_SKILL_AUDIT_PATH.replace(/^\/api/, '')}?limit=${boundedLimit}`;
  try {
    const response = await fetchFn(endpoint, {
      method: 'GET',
      credentials: 'same-origin',
    });
    const raw = await response.json().catch(() => null);
    const rec = asRecord(raw);
    if (!response.ok || !rec || rec.ok !== true || !Array.isArray(rec.entries)) {
      return { ok: false, entries: [] };
    }
    const entries = rec.entries
      .map((item) => asRecord(item))
      .filter((item): item is Record<string, unknown> => item !== null)
      .map((item) => sanitizeDynamicSkillAuditEntry(item));
    return { ok: true, entries };
  } catch {
    return { ok: false, entries: [] };
  }
}

export interface HostDomainModeSummary {
  packId: string;
  presetId: string;
  name: string;
  description: string;
  order?: number;
  basePreset: DomainModeBasePreset;
  skillMounting: DomainModeSkillMounting;
  capabilities: DomainModeStaticCapabilities;
  quickTasks: readonly DomainQuickTaskDef[];
}

export interface HostDomainExtensionsPayload {
  domainModes: readonly HostDomainModeSummary[];
  quickTasksByPreset: Readonly<Record<string, readonly DomainQuickTaskDef[]>>;
}

function normalizeHostDomainModeSummary(raw: unknown): HostDomainModeSummary | null {
  const rec = asRecord(raw);
  const packId = asText(rec?.packId)?.trim();
  const presetId = asText(rec?.presetId)?.trim();
  const name = asText(rec?.name)?.trim();
  if (!packId || !presetId || !name) return null;
  const description = typeof rec?.description === 'string' ? rec.description.trim() : '';
  const order = asNumber(rec?.order) ?? undefined;
  const basePreset: DomainModeBasePreset = rec?.basePreset === 'ptc' ? 'ptc' : 'standard';
  const skillMounting: DomainModeSkillMounting = rec?.skillMounting === 'static' ? 'static' : 'dynamic';
  const rawCaps = asRecord(rec?.capabilities);
  const rawSubdomains = Array.isArray(rawCaps?.subdomains) ? rawCaps.subdomains : [];
  const subdomains = rawSubdomains
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => item !== null && typeof item.group === 'string' && item.group.trim() !== '')
    .map((item) => ({
      group: String(item.group).trim(),
      groupLabel: typeof item.groupLabel === 'string' && item.groupLabel.trim()
        ? item.groupLabel.trim()
        : String(item.group).trim(),
      skillCount: Math.max(0, Math.floor(asNumber(item.skillCount) ?? 0)),
    }));
  const quickTasks = Array.isArray(rec?.quickTasks) ? rec.quickTasks as DomainQuickTaskDef[] : [];
  const totalSkillCount = Math.max(0, Math.floor(asNumber(rawCaps?.totalSkillCount) ?? 0));
  const dynamicSkillCount = Math.max(
    0,
    Math.floor(asNumber(rawCaps?.dynamicSkillCount) ?? (skillMounting === 'dynamic' ? totalSkillCount : 0)),
  );
  const capabilities: DomainModeStaticCapabilities = {
    subdomainCount: Math.max(0, Math.floor(asNumber(rawCaps?.subdomainCount) ?? subdomains.length)),
    dynamicSkillCount,
    totalSkillCount: totalSkillCount || dynamicSkillCount,
    quickTaskCount: Math.max(0, Math.floor(asNumber(rawCaps?.quickTaskCount) ?? quickTasks.length)),
    readOnlyToolCount: Math.max(0, Math.floor(asNumber(rawCaps?.readOnlyToolCount) ?? 0)),
    subdomains,
  };
  return {
    packId,
    presetId,
    name,
    description,
    ...(order !== undefined ? { order } : {}),
    basePreset,
    skillMounting,
    capabilities,
    quickTasks,
  };
}

/**
 * Fetch zero-process static Domain Mode capability summaries & quickTasks from
 * `GET /thoughtdag/api/domain-extensions` (ADR-0018 / ADR-0019).
 * Strictly fail-open: returns empty lists if the endpoint is unavailable.
 */
export async function fetchDomainModeExtensions(
  deps: { apiBase?: string; fetchImpl?: typeof fetch; presetId?: string } = {},
): Promise<HostDomainExtensionsPayload> {
  const fetchFn = deps.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
  if (typeof fetchFn !== 'function') {
    return { domainModes: [], quickTasksByPreset: {} };
  }
  const apiBase = deps.apiBase ?? API;
  const query = typeof deps.presetId === 'string' && deps.presetId.trim()
    ? `?presetId=${encodeURIComponent(deps.presetId.trim())}`
    : '';
  try {
    const response = await fetchFn(`${apiBase}/domain-extensions${query}`, {
      method: 'GET',
      credentials: 'same-origin',
    });
    if (!response.ok) return { domainModes: [], quickTasksByPreset: {} };
    const raw = await response.json().catch(() => null);
    const rec = asRecord(raw);
    if (!rec) return { domainModes: [], quickTasksByPreset: {} };
    const rawModes = Array.isArray(rec.domainModes) ? rec.domainModes : [];
    const domainModes = rawModes
      .map(normalizeHostDomainModeSummary)
      .filter((item): item is HostDomainModeSummary => item !== null);
    const quickTasksByPreset: Record<string, readonly DomainQuickTaskDef[]> = {};
    for (const dm of domainModes) {
      quickTasksByPreset[dm.presetId] = dm.quickTasks;
    }
    return { domainModes, quickTasksByPreset };
  } catch {
    return { domainModes: [], quickTasksByPreset: {} };
  }
}
