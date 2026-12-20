/**
 * Focused Host Turn Transport & Incremental Session Polling Port (`#258`, `#259`, `#264`).
 *
 * Owns:
 * - `HostTurnRuntimePort` and its two canonical adapters:
 *   1. `createProductionHostTurnPort()` (in-page `canvasExecution` bridge + `/stream`,
 *      `/approvals/:id`, `/sessions/:id/fork`, and `/research-tasks/*` HTTP transports)
 *   2. `createInMemoryHostTurnPort()` (single canonical headless in-memory test adapter)
 * - The single canonical `readSessionLog()` implementation (`/sessions/:id/log` <->
 *   `/disksessions/:id/log` fallback with consistent 12s timeout and `HostHttpError`).
 * - The shared incremental session event poller (`createIncrementalSessionPoller`) built
 *   on `readSessionEventsSince` + `createSessionLogDecoder` with full-log fallback.
 * - Pre-Turn Routing turn delegation (`runDynamicSkillMountForTurn`).
 *
 * Model, preset, and skill catalog discovery & 30s TTL caching live exclusively in
 * `HostEnvironmentPort.catalog` (`./host-environment-port.ts`). Session Mode turn
 * lifecycle orchestration lives internally in `SessionTurnRegistry` (`./session-turn-registry.ts`).
 */

import {
  runDynamicSkillMountForTurn as runPreTurnRouting,
  type LocalPreMountDecision,
  type RunDynamicSkillMountOptions as BaseRunDynamicSkillMountOptions,
  type RunDynamicSkillMountOutcome,
} from './pre-turn-routing.ts';
import { toSettingsModelId } from './dsh-model-id.ts';
import {
  datasetVersion,
  HostHttpError,
  hostJson,
  listSessions,
  mountDynamicDomainSkills,
  openDshSession,
  readSessionEventsSince,
  type CanvasHostObserver,
  type CanvasHostSnapshot,
  type DynamicSkillMountRequest,
  type DynamicSkillMountResult,
  type HostSession,
  type IncrementalSessionEventsResult,
  type ResearchTaskStatus,
} from './host-bridge.ts';
import {
  createSessionLogDecoder,
  parseSessionJsonl,
  type ParsedSession,
} from './session-turns.ts';

const API = '/thoughtdag/api';
const SESSION_LOG_TIMEOUT_MS = 12_000;

export interface AgentApprovalQuestion {
  id: string;
  question: string;
  header?: string;
  detail?: string;
  options: Array<{ label: string; description?: string }>;
  multiSelect?: boolean;
  custom?: boolean;
  secret?: boolean;
}

export interface AgentApproval {
  id: string;
  kind?: string;
  toolName: string;
  callId: string | null;
  reason: string | null;
  name: string;
  query: string;
  arguments: string | null;
  questions?: AgentApprovalQuestion[];
  rule?: string | null;
  auto?: boolean;
}

export interface AgentTurnRef {
  session: string;
  turn: number | null;
  userMessageId: string | null;
  seq: number | null;
}

export interface AgentRunHandlers {
  onText?: (chunk: string, full: string) => void;
  onReasoning?: (chunk: string, full: string) => void;
  onTool?: (tool: { name: string; query: string }) => void;
  onSession?: (session: string, continued: boolean) => void;
  onTurn?: (turn: AgentTurnRef) => void;
  onApproval?: (approval: AgentApproval) => void;
  onApprovalDecided?: (decision: { id: string; outcome: string; value?: string | null; auto?: boolean }) => void;
  signal?: AbortSignal;
}

export interface AgentRunResult {
  text: string;
  sessionId: string | null;
  turn: AgentTurnRef | null;
}

export interface HostStreamTurnRequest {
  question: string;
  sessionId?: string | null;
  cwd?: string | null;
  /** Harness agent id or canonical canvas model id; normalized via `toSettingsModelId`. */
  model?: string;
  agentPreset?: string | null;
  reasoningEffort?: string | null;
  harness?: { permission?: 'auto' | 'allow'; extraContext?: string };
  handlers?: AgentRunHandlers;
}

export interface HostTurnRuntimePort {
  isAvailable?(): boolean;
  supportsNativeSessionTurn?(): boolean;
  supportsFork?(): boolean;
  supportsCancel?(): boolean;
  supportsRename?(): boolean;
  createSession(input: {
    track: 'dsh' | 'structured';
    agentPreset?: string;
    workspaceId?: string;
    cwd?: string;
    researchTask?: boolean;
    protocol?: 'investigation.v1';
    compareExplanations?: boolean;
  }): Promise<string>;
  selectSessionPreset?(
    sessionId: string,
    agentPreset: string,
  ): Promise<{ ok: boolean; preset?: string; error?: string }>;
  forkSession?(input: { sessionId: string; atSeq?: number }): Promise<string>;
  forkSessionFallback?(sessionId: string, afterTurn?: number | null): Promise<string>;
  renameSession?(sessionId: string, title: string): Promise<void>;
  readSessionMeta?(sessionId: string): Promise<HostSession | null>;
  openNativeSession?(sessionId: string): boolean;
  observeSession(
    sessionId: string,
    listener: (snapshot: CanvasHostSnapshot) => void,
  ): Promise<CanvasHostObserver>;
  cancelSession?(sessionId: string): Promise<{ ok: boolean; error?: string }>;
  readSessionEventsSince?(
    sessionId: string,
    sinceSeq: number,
  ): Promise<IncrementalSessionEventsResult>;
  readSessionLog(sessionId: string): Promise<string>;
  readSessionLogWithMeta?(
    sessionId: string,
  ): Promise<{ logText: string; session: HostSession | null }>;
  mountDynamicDomainSkills?(
    request: DynamicSkillMountRequest,
  ): Promise<DynamicSkillMountResult>;
  streamTurnFallback?(options: HostStreamTurnRequest): Promise<AgentRunResult>;
  answerApprovalFallback?(
    id: string,
    body: { outcome?: string; answers?: unknown[] },
  ): Promise<void>;
  fetchDatasetVersion?(): Promise<string | null>;
  readResearchTaskStatus?(taskId: string, sessionId: string): Promise<ResearchTaskStatus>;
  cancelResearchTask?(taskId: string, body: { sessionId: string; requestId: string }): Promise<ResearchTaskStatus>;
}

// ---------------------------------------------------------------------------
// Canonical Session Log Reader (`/sessions/:id/log` <-> `/disksessions/:id/log`)
// ---------------------------------------------------------------------------

/**
 * Single canonical session JSONL log reader across the workbench.
 * Probes `/sessions/:id/log` then `/disksessions/:id/log` (or disk-first when `target.live === false`),
 * enforcing a 12s timeout per probe and preserving HTTP status codes via `HostHttpError`.
 */
export async function readSessionLog(
  target: string | Pick<HostSession, 'id' | 'live'>,
  options?: { timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<string> {
  const rawId = typeof target === 'string' ? target : target?.id;
  const sessionId = typeof rawId === 'string' ? rawId.trim() : '';
  if (!sessionId) {
    throw new HostHttpError('/sessions//log', 404, '执行会话不存在或已不可读');
  }
  const preferDisk = typeof target === 'object' && target !== null && target.live === false;
  const namespaces = preferDisk
    ? (['disksessions', 'sessions'] as const)
    : (['sessions', 'disksessions'] as const);
  const timeoutMs = options?.timeoutMs ?? SESSION_LOG_TIMEOUT_MS;
  const fetchFn = options?.fetchImpl ?? fetch;

  for (const namespace of namespaces) {
    const path = `/${namespace}/${encodeURIComponent(sessionId)}/log`;
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
    const response = await fetchFn(`${API}${path}`, {
      credentials: 'same-origin',
      ...(signal ? { signal } : {}),
    });
    if (response.ok) {
      return response.text();
    }
    if (response.status !== 404) {
      let detail = '';
      try { detail = (await response.text()).slice(0, 300); } catch { /* ignore */ }
      throw new HostHttpError(path, response.status, detail || `执行记录读取失败：HTTP ${response.status}`);
    }
  }

  throw new HostHttpError(
    `/sessions/${encodeURIComponent(sessionId)}/log`,
    404,
    '执行会话不存在或已不可读',
  );
}

async function readHostSessionLogWithMeta(
  sessionId: string,
): Promise<{ logText: string; session: HostSession | null }> {
  let matched: HostSession | null = null;
  try {
    const listed = await listSessions();
    matched = listed.sessions.find((item) => item.id === sessionId) ?? null;
  } catch {
    matched = null;
  }
  try {
    const logText = await readSessionLog(matched ?? sessionId);
    return { logText, session: matched };
  } catch (error) {
    if (error instanceof HostHttpError && error.status === 404 && !matched) {
      return { logText: '', session: null };
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Internal HTTP fallback transports (`/stream`, `/approvals/:id`, `/sessions/:id/fork`)
// ---------------------------------------------------------------------------

async function streamAgentTurnViaHttp(options: HostStreamTurnRequest): Promise<AgentRunResult> {
  const handlers = options.handlers ?? {};
  const agentPreset = typeof options.agentPreset === 'string' && options.agentPreset.trim()
    ? options.agentPreset.trim()
    : undefined;
  const reasoningEffort = typeof options.reasoningEffort === 'string' && options.reasoningEffort.trim()
    ? options.reasoningEffort.trim()
    : undefined;
  const model = toSettingsModelId(options.model ?? 'harness/agent');
  const hasHarnessFields = Boolean(
    options.sessionId || options.cwd || options.harness || agentPreset || reasoningEffort,
  );

  const response = await fetch(`${API}/stream`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    signal: handlers.signal,
    body: JSON.stringify({
      messages: [{ role: 'user', content: options.question }],
      model,
      ...(agentPreset ? { agentPreset } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(hasHarnessFields
        ? {
          harness: {
            ...(options.sessionId ? { session: options.sessionId } : {}),
            ...(options.cwd ? { cwd: options.cwd } : {}),
            ...(agentPreset ? { agentPreset } : {}),
            ...(reasoningEffort ? { reasoningEffort } : {}),
            ...(options.harness?.permission ? { permission: options.harness.permission } : {}),
            ...(options.harness?.extraContext ? { extraContext: options.harness.extraContext } : {}),
          },
        }
        : {}),
    }),
  });
  if (!response.ok) {
    let detail = '';
    try { detail = (await response.text()).slice(0, 300); } catch { /* ignore */ }
    throw new Error(`/stream: HTTP ${response.status}${detail ? ` — ${detail}` : ''}`);
  }
  if (response.body === null) throw new Error('/stream: empty response body');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let reasoning = '';
  let sessionId: string | null = options.sessionId ?? null;
  let turn: AgentTurnRef | null = null;

  const consume = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data: ')) return;
    const data = trimmed.slice(6);
    if (data === '[DONE]') return;
    let frame: Record<string, any>;
    try { frame = JSON.parse(data) as Record<string, any>; } catch { return; }
    if (typeof frame.error === 'string') throw new Error(frame.error);
    if (typeof frame.text === 'string') {
      full += frame.text;
      handlers.onText?.(frame.text, full);
    }
    if (typeof frame.reasoning === 'string') {
      reasoning += frame.reasoning;
      handlers.onReasoning?.(frame.reasoning, reasoning);
    }
    if (frame.tool?.query) {
      handlers.onTool?.({ name: String(frame.tool.name ?? 'tool'), query: String(frame.tool.query) });
    }
    if (typeof frame.harnessSession === 'string') {
      sessionId = frame.harnessSession;
      handlers.onSession?.(frame.harnessSession, frame.continued === true);
    }
    if (frame.harnessTurn?.session) {
      turn = {
        session: String(frame.harnessTurn.session),
        turn: typeof frame.harnessTurn.turn === 'number' ? frame.harnessTurn.turn : null,
        userMessageId: typeof frame.harnessTurn.userMessageId === 'string' ? frame.harnessTurn.userMessageId : null,
        seq: typeof frame.harnessTurn.seq === 'number' ? frame.harnessTurn.seq : null,
      };
      handlers.onTurn?.(turn);
    }
    if (frame.approval?.id) handlers.onApproval?.(frame.approval as AgentApproval);
    if (frame.approvalDecided?.id) handlers.onApprovalDecided?.(frame.approvalDecided);
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) consume(line);
    }
    if (buffer !== '') consume(buffer);
  } finally {
    reader.releaseLock();
  }
  return { text: full, sessionId, turn };
}

async function answerApprovalViaHttp(
  id: string,
  body: { outcome?: string; answers?: unknown[] },
): Promise<void> {
  const receipt = await hostJson<{ id?: string; outcome?: string }>(`/approvals/${encodeURIComponent(id)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const expected = body.answers !== undefined ? 'answered' : body.outcome;
  if (receipt?.id !== id || !expected || receipt.outcome !== expected) {
    throw new Error('审批结果未知：缺少匹配请求与决定的 host 回执；请在 dsh 核对，不会自动重试。');
  }
}

async function forkSessionViaHttp(sessionId: string, afterTurn?: number | null): Promise<string> {
  const payload = await hostJson<{ session?: string }>(`/sessions/${encodeURIComponent(sessionId)}/fork`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(afterTurn === undefined || afterTurn === null ? {} : { afterTurn }),
  });
  if (typeof payload.session !== 'string' || payload.session === '') {
    throw new Error('fork returned no session');
  }
  return payload.session;
}

// ---------------------------------------------------------------------------
// Production Host Turn Runtime Port
// ---------------------------------------------------------------------------

function getLiveHost() {
  return typeof window !== 'undefined' ? window.__dshThoughtDagHost : undefined;
}

function getLiveHostCanvasExecution() {
  return getLiveHost()?.canvasExecution;
}

export class HostSessionRenameUnsupportedError extends Error {
  readonly unsupported = true;
  readonly code = 'HOST_SESSION_RENAME_UNSUPPORTED' as const;
  constructor(message = '当前宿主不支持会话重命名') {
    super(message);
    this.name = 'HostSessionRenameUnsupportedError';
  }
}

export function isHostSessionRenameUnsupportedError(error: unknown): boolean {
  if (error instanceof HostSessionRenameUnsupportedError) return true;
  if (!error || typeof error !== 'object') return false;
  const rec = error as { unsupported?: unknown; code?: unknown };
  return rec.unsupported === true || rec.code === 'HOST_SESSION_RENAME_UNSUPPORTED';
}

export function createProductionHostTurnPort(): HostTurnRuntimePort {
  return {
    isAvailable() {
      return Boolean(getLiveHostCanvasExecution());
    },

    supportsNativeSessionTurn() {
      const adapter = getLiveHostCanvasExecution();
      return Boolean(adapter && typeof adapter.create === 'function' && typeof adapter.observe === 'function');
    },

    supportsFork() {
      return typeof getLiveHostCanvasExecution()?.fork === 'function';
    },

    supportsCancel() {
      return typeof getLiveHostCanvasExecution()?.cancel === 'function';
    },

    supportsRename() {
      const hostRename = (getLiveHost() as { renameSession?: unknown } | undefined)?.renameSession;
      return typeof hostRename === 'function';
    },

    async createSession(input) {
      const adapter = getLiveHostCanvasExecution();
      if (!adapter) {
        throw new Error(
          input.track === 'structured'
            ? '当前宿主不支持画布执行，请刷新已更新的工作台'
            : '当前宿主不支持原生画布执行',
        );
      }
      if (input.track === 'structured') {
        return adapter.create({
          researchTask: Boolean(input.researchTask),
          ...(input.protocol ? { protocol: input.protocol } : {}),
          ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
          ...(input.compareExplanations ? { compareExplanations: true } : {}),
        });
      }
      return adapter.create({
        agentPreset: input.agentPreset,
        workspaceId: input.workspaceId,
        ...(input.cwd ? { cwd: input.cwd } : {}),
      });
    },

    async selectSessionPreset(sessionId, agentPreset) {
      const adapter = getLiveHostCanvasExecution();
      if (typeof adapter?.selectPreset === 'function') {
        return adapter.selectPreset(sessionId, agentPreset);
      }
      return { ok: false, error: '当前宿主不支持切换空白会话 preset' };
    },

    async forkSession(input) {
      const adapter = getLiveHostCanvasExecution();
      if (!adapter?.fork) {
        throw new Error('当前宿主不支持原生会话分叉（fork）');
      }
      return adapter.fork(input);
    },

    forkSessionFallback(sessionId, afterTurn) {
      return forkSessionViaHttp(sessionId, afterTurn);
    },

    async renameSession(sessionId, title) {
      const hostRename = (getLiveHost() as { renameSession?: (id: string, nextTitle: string) => Promise<void> | void } | undefined)?.renameSession;
      if (typeof hostRename !== 'function') {
        throw new HostSessionRenameUnsupportedError();
      }
      await hostRename(sessionId, title);
    },

    async readSessionMeta(sessionId) {
      try {
        const listed = await listSessions();
        return listed.sessions.find((item) => item.id === sessionId) ?? null;
      } catch {
        return null;
      }
    },

    openNativeSession(sessionId) {
      return openDshSession(sessionId);
    },

    async observeSession(sessionId, listener) {
      const adapter = getLiveHostCanvasExecution();
      if (!adapter) {
        throw new Error('当前宿主不支持原生画布执行');
      }
      return adapter.observe(sessionId, listener);
    },

    async cancelSession(sessionId) {
      const adapter = getLiveHostCanvasExecution();
      if (typeof adapter?.cancel === 'function') {
        return adapter.cancel(sessionId);
      }
      return {
        ok: false,
        error: '当前禾络引擎版本暂不支持画布直停，请点击「在对话中打开」停止（重启应用后生效）',
      };
    },

    readSessionEventsSince(sessionId, sinceSeq) {
      return readSessionEventsSince(sessionId, sinceSeq);
    },

    readSessionLog(sessionId) {
      return readSessionLog(sessionId);
    },

    readSessionLogWithMeta(sessionId) {
      return readHostSessionLogWithMeta(sessionId);
    },

    mountDynamicDomainSkills(request) {
      return mountDynamicDomainSkills(request);
    },

    streamTurnFallback(options) {
      return streamAgentTurnViaHttp(options);
    },

    answerApprovalFallback(id, body) {
      return answerApprovalViaHttp(id, body);
    },

    fetchDatasetVersion() {
      return datasetVersion();
    },

    readResearchTaskStatus(taskId, sessionId) {
      return hostJson<ResearchTaskStatus>(
        `/research-tasks/${encodeURIComponent(taskId)}?sessionId=${encodeURIComponent(sessionId)}`,
        { signal: AbortSignal.timeout(SESSION_LOG_TIMEOUT_MS) },
      );
    },

    cancelResearchTask(taskId, body) {
      return hostJson<ResearchTaskStatus>(
        `/research-tasks/${encodeURIComponent(taskId)}/cancel`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
    },
  };
}

let defaultHostTurnPortSingleton: HostTurnRuntimePort | null = null;

export function getDefaultHostTurnPort(): HostTurnRuntimePort {
  if (!defaultHostTurnPortSingleton) {
    defaultHostTurnPortSingleton = createProductionHostTurnPort();
  }
  return defaultHostTurnPortSingleton;
}

export function setDefaultHostTurnPort(port: HostTurnRuntimePort): void {
  defaultHostTurnPortSingleton = port;
}

export function resetDefaultHostTurnPort(): void {
  defaultHostTurnPortSingleton = null;
}

export function withHostTurnPort<T>(port: HostTurnRuntimePort, fn: () => T): T {
  const previousPort = defaultHostTurnPortSingleton;
  defaultHostTurnPortSingleton = port;
  try {
    return fn();
  } finally {
    defaultHostTurnPortSingleton = previousPort;
  }
}

export async function withHostTurnPortAsync<T>(
  port: HostTurnRuntimePort,
  fn: () => Promise<T>,
): Promise<T> {
  const previousPort = defaultHostTurnPortSingleton;
  defaultHostTurnPortSingleton = port;
  try {
    return await fn();
  } finally {
    defaultHostTurnPortSingleton = previousPort;
  }
}

// ---------------------------------------------------------------------------
// Canonical In-Memory HostTurnRuntimePort Adapter
// ---------------------------------------------------------------------------

export interface InMemoryHostTurnPortSeed {
  available?: boolean;
  supportsNativeSessionTurn?: boolean;
  supportsFork?: boolean;
  supportsCancel?: boolean;
  supportsRename?: boolean;
  sessionLogs?: Record<string, string>;
  sessionEvents?: Record<string, Array<{ seq?: number; type?: string; data?: Record<string, unknown> }>>;
  sessionHeaders?: Record<string, Record<string, unknown>>;
  sessionMeta?: Record<string, HostSession>;
  datasetVersion?: string | null;
  onFetchDatasetVersion?: () => Promise<string | null>;
  researchTaskStatuses?: Record<string, ResearchTaskStatus>;
  onReadResearchTaskStatus?: (taskId: string, sessionId: string) => Promise<ResearchTaskStatus>;
  resolveRpcId?: (sessionId: string) => string;
  onReadSessionEventsSince?: (sessionId: string, sinceSeq: number) => Promise<IncrementalSessionEventsResult>;
  onCreateSession?: (input: Parameters<HostTurnRuntimePort['createSession']>[0]) => Promise<string>;
  onSelectSessionPreset?: (sessionId: string, agentPreset: string) => Promise<{ ok: boolean; preset?: string; error?: string }>;
  onForkSession?: (input: { sessionId: string; atSeq?: number }) => Promise<string>;
  onForkSessionFallback?: (sessionId: string, afterTurn?: number | null) => Promise<string>;
  onRenameSession?: (sessionId: string, title: string) => Promise<void>;
  onOpenNativeSession?: (sessionId: string) => boolean;
  onObserveSession?: (sessionId: string) => Promise<void> | void;
  onSubmitPrompt?: (input: {
    sessionId: string;
    prompt: string;
    requestId: string;
    options?: {
      agentPreset?: string;
      model?: string;
      reasoningEffort?: string;
      skipPresetCheck?: boolean;
      attachments?: readonly unknown[];
    };
  }) => Promise<{ accepted: boolean; rejected?: boolean; error?: string }>;
  onCancelSession?: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
  onAnswerApproval?: (input: {
    sessionId: string;
    key: string;
    callId: string;
    decision: 'allowed-once' | 'rejected';
  }) => Promise<void>;
  onAnswerQuestion?: (input: {
    sessionId: string;
    key: string;
    callId: string;
    answers: Array<{ id: string; selected: string[]; custom?: string }>;
  }) => Promise<void>;
  onCancelQuestion?: (input: {
    sessionId: string;
    key: string;
    callId: string;
  }) => Promise<void>;
  onAnswerApprovalFallback?: (id: string, body: { outcome?: string; answers?: unknown[] }) => Promise<void>;
  onMountDynamicDomainSkills?: (request: DynamicSkillMountRequest) => Promise<DynamicSkillMountResult>;
  onStreamTurnFallback?: (options: HostStreamTurnRequest) => Promise<AgentRunResult>;
}

export interface InMemoryHostTurnPort extends HostTurnRuntimePort {
  readonly createCalls: Array<Parameters<HostTurnRuntimePort['createSession']>[0]>;
  readonly selectPresetCalls: Array<{ sessionId: string; agentPreset: string }>;
  readonly forkCalls: Array<{ sessionId: string; atSeq?: number }>;
  readonly forkFallbackCalls: Array<{ sessionId: string; afterTurn?: number | null }>;
  readonly renameCalls: Array<{ sessionId: string; title: string }>;
  readonly observeCalls: string[];
  readonly cancelCalls: string[];
  readonly logReads: string[];
  readonly eventsSinceCalls: Array<{ sessionId: string; sinceSeq: number }>;
  readonly mountSkillCalls: DynamicSkillMountRequest[];
  readonly streamFallbackCalls: HostStreamTurnRequest[];
  readonly submittedPrompts: Array<{
    sessionId: string;
    prompt: string;
    requestId: string;
    attachments?: readonly unknown[];
    options?: {
      agentPreset?: string;
      model?: string;
      reasoningEffort?: string;
      skipPresetCheck?: boolean;
      attachments?: readonly unknown[];
    };
  }>;
  readonly approvalCalls: Array<{
    via: 'observer' | 'fallback';
    id: string;
    sessionId?: string;
    callId?: string;
    outcome?: string;
    answers?: unknown[];
  }>;
  setSessionLog(sessionId: string, log: string): void;
  setSessionEvents(
    sessionId: string,
    events: Array<{ seq?: number; type?: string; data?: Record<string, unknown> }>,
    header?: Record<string, unknown>,
  ): void;
  appendSessionEvents(
    sessionId: string,
    events: Array<{ seq?: number; type?: string; data?: Record<string, unknown> }>,
  ): void;
  setSessionMeta(sessionId: string, meta: HostSession | null): void;
  getSessionMeta(sessionId: string): HostSession | null;
  setResearchTaskStatus(taskId: string, status: ResearchTaskStatus): void;
  emitSnapshot(sessionId: string, snapshot: CanvasHostSnapshot): void;
  hasActiveObserver(sessionId: string): boolean;
}

/**
 * Single canonical in-memory `HostTurnRuntimePort` adapter paired with `createProductionHostTurnPort()`.
 * Drives headless session turns, incremental polling, approvals, cancellation, research task
 * status, dataset version checks, and host metadata without touching `window` or HTTP endpoints.
 */
export function createInMemoryHostTurnPort(
  seed: InMemoryHostTurnPortSeed = {},
): InMemoryHostTurnPort {
  let seqCounter = 0;
  const sessionLogs = new Map<string, string>(Object.entries(seed.sessionLogs ?? {}));
  const sessionEvents = new Map<string, Array<{ seq?: number; type?: string; data?: Record<string, unknown> }>>(
    Object.entries(seed.sessionEvents ?? {}),
  );
  const sessionHeaders = new Map<string, Record<string, unknown>>(Object.entries(seed.sessionHeaders ?? {}));
  const sessionMeta = new Map<string, HostSession>(Object.entries(seed.sessionMeta ?? {}));
  const taskStatuses = new Map<string, ResearchTaskStatus>(Object.entries(seed.researchTaskStatuses ?? {}));
  const listenersBySession = new Map<string, Set<(snapshot: CanvasHostSnapshot) => void>>();

  const createCalls: InMemoryHostTurnPort['createCalls'] = [];
  const selectPresetCalls: InMemoryHostTurnPort['selectPresetCalls'] = [];
  const forkCalls: InMemoryHostTurnPort['forkCalls'] = [];
  const forkFallbackCalls: InMemoryHostTurnPort['forkFallbackCalls'] = [];
  const renameCalls: InMemoryHostTurnPort['renameCalls'] = [];
  const observeCalls: string[] = [];
  const cancelCalls: string[] = [];
  const logReads: string[] = [];
  const eventsSinceCalls: InMemoryHostTurnPort['eventsSinceCalls'] = [];
  const mountSkillCalls: DynamicSkillMountRequest[] = [];
  const streamFallbackCalls: HostStreamTurnRequest[] = [];
  const submittedPrompts: InMemoryHostTurnPort['submittedPrompts'] = [];
  const approvalCalls: InMemoryHostTurnPort['approvalCalls'] = [];

  return {
    createCalls,
    selectPresetCalls,
    forkCalls,
    forkFallbackCalls,
    renameCalls,
    observeCalls,
    cancelCalls,
    logReads,
    eventsSinceCalls,
    mountSkillCalls,
    streamFallbackCalls,
    submittedPrompts,
    approvalCalls,

    isAvailable() {
      return seed.available ?? true;
    },

    supportsNativeSessionTurn() {
      return seed.supportsNativeSessionTurn ?? (seed.available ?? true);
    },

    supportsFork() {
      return seed.supportsFork ?? true;
    },

    supportsCancel() {
      return seed.supportsCancel ?? true;
    },

    supportsRename() {
      return seed.supportsRename ?? true;
    },

    setSessionLog(sessionId, log) {
      sessionLogs.set(sessionId, log);
    },

    setSessionEvents(sessionId, events, header) {
      sessionEvents.set(sessionId, [...events]);
      if (header) sessionHeaders.set(sessionId, header);
    },

    appendSessionEvents(sessionId, events) {
      const existing = sessionEvents.get(sessionId) ?? [];
      sessionEvents.set(sessionId, [...existing, ...events]);
    },

    setSessionMeta(sessionId, meta) {
      if (meta === null) sessionMeta.delete(sessionId);
      else sessionMeta.set(sessionId, { ...meta });
    },

    getSessionMeta(sessionId) {
      return sessionMeta.get(sessionId) ?? null;
    },

    setResearchTaskStatus(taskId, status) {
      taskStatuses.set(taskId, status);
    },

    emitSnapshot(sessionId, snapshot) {
      const listeners = listenersBySession.get(sessionId);
      if (!listeners) return;
      for (const listener of [...listeners]) {
        listener(snapshot);
      }
    },

    hasActiveObserver(sessionId) {
      return (listenersBySession.get(sessionId)?.size ?? 0) > 0;
    },

    async createSession(input) {
      createCalls.push(input);
      if (seed.onCreateSession) return seed.onCreateSession(input);
      seqCounter += 1;
      const id = `mem-session-${seqCounter}`;
      if (!sessionMeta.has(id)) {
        sessionMeta.set(id, {
          id,
          title: null,
          cwd: input.cwd ?? null,
          createdAt: Date.now(),
          mtime: null,
          seq: 0,
          live: true,
        });
      }
      return id;
    },

    async selectSessionPreset(sessionId, agentPreset) {
      selectPresetCalls.push({ sessionId, agentPreset });
      if (seed.onSelectSessionPreset) return seed.onSelectSessionPreset(sessionId, agentPreset);
      return { ok: true, preset: agentPreset };
    },

    async forkSession(input) {
      forkCalls.push(input);
      if (seed.onForkSession) return seed.onForkSession(input);
      seqCounter += 1;
      return `mem-fork-${seqCounter}`;
    },

    async forkSessionFallback(sessionId, afterTurn) {
      forkFallbackCalls.push({ sessionId, ...(afterTurn !== undefined ? { afterTurn } : {}) });
      if (seed.onForkSessionFallback) return seed.onForkSessionFallback(sessionId, afterTurn);
      seqCounter += 1;
      return `mem-http-fork-${seqCounter}`;
    },

    async renameSession(sessionId, title) {
      if (seed.supportsRename === false) {
        throw new HostSessionRenameUnsupportedError();
      }
      renameCalls.push({ sessionId, title });
      if (seed.onRenameSession) {
        await seed.onRenameSession(sessionId, title);
      }
      const existing = sessionMeta.get(sessionId);
      sessionMeta.set(sessionId, {
        id: sessionId,
        title,
        cwd: existing?.cwd ?? null,
        createdAt: existing?.createdAt ?? Date.now(),
        mtime: Date.now(),
        seq: existing?.seq ?? null,
        live: existing?.live ?? true,
      });
    },

    async readSessionMeta(sessionId) {
      return sessionMeta.get(sessionId) ?? null;
    },

    openNativeSession(sessionId) {
      return seed.onOpenNativeSession ? seed.onOpenNativeSession(sessionId) : true;
    },

    async observeSession(sessionId, listener) {
      observeCalls.push(sessionId);
      if (seed.onObserveSession) {
        await seed.onObserveSession(sessionId);
      }
      let set = listenersBySession.get(sessionId);
      if (!set) {
        set = new Set();
        listenersBySession.set(sessionId, set);
      }
      set.add(listener);
      return {
        release() {
          set?.delete(listener);
        },
        async cancel() {
          cancelCalls.push(sessionId);
          if (seed.onCancelSession) return seed.onCancelSession(sessionId);
          return { ok: true };
        },
        async submit(text, beforePrompt, _task, materials, options) {
          const requestId = seed.resolveRpcId ? seed.resolveRpcId(sessionId) : `mem-rpc-${++seqCounter}`;
          await beforePrompt(requestId);
          submittedPrompts.push({
            sessionId,
            prompt: text,
            requestId,
            ...(materials !== undefined ? { attachments: materials } : {}),
            ...(options ? { options } : {}),
          });
          if (seed.onSubmitPrompt) {
            return seed.onSubmitPrompt({ sessionId, prompt: text, requestId, options });
          }
          return { accepted: true };
        },
        async answerApproval(key, callId, decision) {
          approvalCalls.push({ via: 'observer', id: key, sessionId, callId, outcome: decision });
          if (seed.onAnswerApproval) {
            await seed.onAnswerApproval({ sessionId, key, callId, decision });
          }
        },
        async answerQuestion(key, callId, answers) {
          approvalCalls.push({ via: 'observer', id: key, sessionId, callId, answers });
          if (seed.onAnswerQuestion) {
            await seed.onAnswerQuestion({ sessionId, key, callId, answers });
          }
        },
        async cancelQuestion(key, callId) {
          if (seed.onCancelQuestion) {
            await seed.onCancelQuestion({ sessionId, key, callId });
          }
        },
      };
    },

    async cancelSession(sessionId) {
      cancelCalls.push(sessionId);
      if (seed.onCancelSession) return seed.onCancelSession(sessionId);
      return { ok: true };
    },

    async readSessionEventsSince(sessionId, sinceSeq) {
      eventsSinceCalls.push({ sessionId, sinceSeq });
      if (seed.onReadSessionEventsSince) {
        return seed.onReadSessionEventsSince(sessionId, sinceSeq);
      }
      if (!sessionEvents.has(sessionId)) {
        return {
          ok: false,
          status: 404,
          sessionId,
          events: [],
          nextSeq: sinceSeq,
          totalTokens: 0,
          smartZone: 'normal',
        };
      }
      const all = sessionEvents.get(sessionId) ?? [];
      const delta = all.filter((ev) => typeof ev.seq === 'number' && ev.seq > sinceSeq);
      const nextSeq = all.reduce(
        (max, ev) => (typeof ev.seq === 'number' && ev.seq > max ? ev.seq : max),
        sinceSeq,
      );
      const header = sinceSeq === 0 ? sessionHeaders.get(sessionId) : undefined;
      return {
        ok: true,
        status: 200,
        sessionId,
        ...(header ? { header } : {}),
        events: delta,
        nextSeq,
        totalTokens: 0,
        smartZone: 'normal',
        live: true,
      };
    },

    async readSessionLog(sessionId) {
      logReads.push(sessionId);
      if (sessionLogs.has(sessionId)) return sessionLogs.get(sessionId) ?? '';
      const evs = sessionEvents.get(sessionId);
      if (evs) {
        const header = sessionHeaders.get(sessionId);
        return [...(header ? [header] : []), ...evs].map((ev) => JSON.stringify(ev)).join('\n');
      }
      return '';
    },

    async readSessionLogWithMeta(sessionId) {
      logReads.push(sessionId);
      let logText = sessionLogs.get(sessionId) ?? '';
      if (!logText && sessionEvents.has(sessionId)) {
        const header = sessionHeaders.get(sessionId);
        const evs = sessionEvents.get(sessionId) ?? [];
        logText = [...(header ? [header] : []), ...evs].map((ev) => JSON.stringify(ev)).join('\n');
      }
      return {
        logText,
        session: sessionMeta.get(sessionId) ?? null,
      };
    },

    async mountDynamicDomainSkills(request) {
      mountSkillCalls.push(request);
      if (seed.onMountDynamicDomainSkills) return seed.onMountDynamicDomainSkills(request);
      const preset = request.agentPreset.trim() || 'standard';
      const hasExplicitSlash = /^\/[a-z0-9][a-z0-9_-]*/i.test(request.prompt.trim());
      if (seed.available === false) {
        return {
          ok: true,
          phase: 'fail_open',
          routeKind: hasExplicitSlash ? 'explicit_slash' : 'two_stage',
          agentPreset: preset,
          mountedSkills: [],
          decisionDurationMs: 0,
          reasonCode: 'host_unavailable',
          driver: 'fallback',
        };
      }
      return {
        ok: true,
        phase: 'none',
        routeKind: hasExplicitSlash ? 'explicit_slash' : 'two_stage',
        agentPreset: preset,
        mountedSkills: [],
        decisionDurationMs: 1,
        reasonCode: 'no_match',
        driver: 'local',
      };
    },

    async streamTurnFallback(options) {
      streamFallbackCalls.push(options);
      if (seed.onStreamTurnFallback) return seed.onStreamTurnFallback(options);
      throw new Error('In-memory host turn port has no streamTurnFallback handler configured');
    },

    async answerApprovalFallback(id, body) {
      approvalCalls.push({ via: 'fallback', id, outcome: body.outcome, answers: body.answers });
      if (seed.onAnswerApprovalFallback) {
        await seed.onAnswerApprovalFallback(id, body);
      }
    },

    async fetchDatasetVersion() {
      if (seed.onFetchDatasetVersion) return seed.onFetchDatasetVersion();
      return seed.datasetVersion ?? null;
    },

    async readResearchTaskStatus(taskId, sessionId) {
      if (seed.onReadResearchTaskStatus) return seed.onReadResearchTaskStatus(taskId, sessionId);
      return taskStatuses.get(taskId) ?? { taskId, sessionId, status: 'unknown' };
    },

    async cancelResearchTask(taskId, body) {
      const next: ResearchTaskStatus = {
        taskId,
        sessionId: body.sessionId,
        requestId: body.requestId,
        status: 'cancelled',
      };
      taskStatuses.set(taskId, next);
      return next;
    },
  };
}

// ---------------------------------------------------------------------------
// Unified Pre-Turn Routing Coordinator (delegated to `./pre-turn-routing.ts`)
// ---------------------------------------------------------------------------

export interface RunDynamicSkillMountOptions extends Omit<BaseRunDynamicSkillMountOptions, 'host'> {
  host?: Pick<HostTurnRuntimePort, 'mountDynamicDomainSkills'>;
}

export type { LocalPreMountDecision, RunDynamicSkillMountOutcome };

export function runDynamicSkillMountForTurn(
  options: RunDynamicSkillMountOptions,
): Promise<RunDynamicSkillMountOutcome> {
  return runPreTurnRouting({
    ...options,
    host: options.host ?? getDefaultHostTurnPort(),
  });
}

// ---------------------------------------------------------------------------
// Unified Incremental Session Log Poller & JSONL Event Seeder
// ---------------------------------------------------------------------------

export function nextTurnPollDelayMs(elapsedMs: number): number {
  if (elapsedMs < 20_000) return 600;
  if (elapsedMs < 120_000) return 1500;
  return 2500;
}

export function parseSessionEventsFromLogText(
  logText: string,
  fallbackSessionId: string | null = null,
): {
  events: Record<string, unknown>[];
  parsed: ParsedSession;
  lastSeq: number;
} {
  if (!logText || !logText.trim()) {
    return {
      events: [],
      parsed: { sessionId: fallbackSessionId, cwd: null, title: null, turns: [] },
      lastSeq: 0,
    };
  }
  const decoder = createSessionLogDecoder();
  const events: Record<string, unknown>[] = [];
  let lastSeq = 0;
  for (const rawLine of logText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let obj: unknown;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
    const rec = obj as Record<string, unknown>;
    events.push(rec);
    decoder.appendEvent(rec);
    if (typeof rec.seq === 'number' && Number.isFinite(rec.seq) && rec.seq > lastSeq) {
      lastSeq = rec.seq;
    }
  }
  return {
    events,
    parsed: decoder.finish(),
    lastSeq,
  };
}

export interface IncrementalSessionPollUpdate {
  parsedSession: ParsedSession;
  fallbackLogText?: string;
  allEvents?: ReadonlyArray<Record<string, unknown>>;
  deltaEvents: ReadonlyArray<Record<string, unknown>>;
  nextSeq: number;
  latestTokenCount: number;
  gotNewEvents: boolean;
  lastActivityAt: number;
  usedIncremental: boolean;
}

export interface IncrementalSessionPoller {
  pollOnce(): Promise<IncrementalSessionPollUpdate>;
  getLatestTokenCount(): number;
  observeTokenCount(tokens: number): void;
  getLastActivityAt(): number;
  getNextSeq(): number;
}

export function createIncrementalSessionPoller(options: {
  sessionId: string;
  host: Pick<HostTurnRuntimePort, 'readSessionEventsSince' | 'readSessionLog'>;
  initialTokenCount?: number;
  initialEvents?: ReadonlyArray<Record<string, unknown>>;
  initialSeq?: number;
  now?: () => number;
}): IncrementalSessionPoller {
  const { sessionId, host } = options;
  const now = options.now ?? (() => Date.now());
  const decoder = createSessionLogDecoder();
  const accumulatedEvents: Record<string, unknown>[] = [];

  let incrementalSeq = 0;
  let headerFed = false;
  if (options.initialEvents && options.initialEvents.length > 0) {
    for (const ev of options.initialEvents) {
      accumulatedEvents.push(ev);
      decoder.appendEvent(ev);
      if (ev.type === 'session') headerFed = true;
      if (typeof ev.seq === 'number' && Number.isFinite(ev.seq) && ev.seq > incrementalSeq) {
        incrementalSeq = ev.seq;
      }
    }
  }
  if (typeof options.initialSeq === 'number' && Number.isFinite(options.initialSeq)) {
    incrementalSeq = Math.max(incrementalSeq, options.initialSeq);
  }

  let incrementalSupported = typeof host.readSessionEventsSince === 'function';
  let lastLogLen = 0;
  let lastActivityAt = now();
  let latestTokenCount = options.initialTokenCount ?? 0;

  return {
    async pollOnce(): Promise<IncrementalSessionPollUpdate> {
      if (incrementalSupported && typeof host.readSessionEventsSince === 'function') {
        const delta = await host.readSessionEventsSince(sessionId, incrementalSeq).catch(() => null);
        if (delta?.ok) {
          let gotNewEvents = false;
          const deltaEvents: Record<string, unknown>[] = [];
          if (!headerFed && delta.header) {
            const headerEv = delta.header as Record<string, unknown>;
            decoder.appendEvent(headerEv);
            accumulatedEvents.push(headerEv);
            headerFed = true;
            gotNewEvents = true;
          }
          if (delta.events.length > 0) {
            const incoming = delta.events as Array<Record<string, unknown>>;
            decoder.appendEvents(incoming);
            accumulatedEvents.push(...incoming);
            deltaEvents.push(...incoming);
            gotNewEvents = true;
          }
          incrementalSeq = Math.max(incrementalSeq, delta.nextSeq);
          if (delta.totalTokens > latestTokenCount) {
            latestTokenCount = delta.totalTokens;
          }
          if (gotNewEvents) {
            lastActivityAt = now();
          }
          return {
            parsedSession: decoder.snapshot(),
            allEvents: [...accumulatedEvents],
            deltaEvents,
            nextSeq: incrementalSeq,
            latestTokenCount,
            gotNewEvents,
            lastActivityAt,
            usedIncremental: true,
          };
        }
        incrementalSupported = false;
        headerFed = false;
        decoder.reset();
        accumulatedEvents.length = 0;
      }

      const fullLog = await host.readSessionLog(sessionId);
      const gotNewEvents = fullLog.length !== lastLogLen;
      if (gotNewEvents) {
        lastLogLen = fullLog.length;
        lastActivityAt = now();
      }
      const parsedSession = parseSessionJsonl(fullLog);
      return {
        parsedSession,
        fallbackLogText: fullLog,
        deltaEvents: [],
        nextSeq: incrementalSeq,
        latestTokenCount,
        gotNewEvents,
        lastActivityAt,
        usedIncremental: false,
      };
    },

    getLatestTokenCount() {
      return latestTokenCount;
    },

    observeTokenCount(tokens: number) {
      if (typeof tokens === 'number' && Number.isFinite(tokens) && tokens > latestTokenCount) {
        latestTokenCount = tokens;
      }
    },

    getLastActivityAt() {
      return lastActivityAt;
    },

    getNextSeq() {
      return incrementalSeq;
    },
  };
}
