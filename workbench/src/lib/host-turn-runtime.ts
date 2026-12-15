/**
 * Deep Dual-Mode Host Turn Runtime shared by Canvas Mode (`dsh-canvas-session.ts`,
 * `ResearchCanvasDraftInput.tsx`) and Session Mode (`SessionChatPane.tsx`).
 *
 * Owns:
 * - The unified `HostTurnRuntimePort` boundary and its production adapter (including
 *   absorbed `/stream`, `/approvals/:id`, and `/sessions/:id/fork` HTTP fallbacks with
 *   ADR-0010 `reasoningEffort` forwarding).
 * - The single ADR-0018/0019 Dynamic Skill Mounting turn coordinator (`runDynamicSkillMountForTurn`).
 * - The shared incremental session event poller (`createIncrementalSessionPoller`) built
 *   on `readSessionEventsSince` + `createSessionLogDecoder` with full-log fallback.
 * - The unified 30s TTL cached skill-catalog loader (`loadHostSkillsCatalog`) with 4s
 *   timeout, route-drift reporting, and workspace session fallback.
 * - Session Mode turn orchestration (`runSessionModeTurn`), approval handling, session
 *   fork/rename, and preset/model catalog discovery.
 */

import type { DynamicSkillRouteKind } from '../../../packages/workbench-protocols/src/dynamic-skill-mounting-contract.mjs';
import {
  classifyLocalPreMount,
  ensureBlankSessionTargetPreset,
  toDynamicSkillMountRecord,
  turnMountStateFromResult,
  type DomainModeTurnMountState,
  type DynamicSkillMountRecord,
  type LocalPreMountDecision,
} from './domain-mode-mounting.ts';
import { clearHostRouteDrift, reportHostRouteDrift } from './dsh-host-drift.ts';
import { toCanvasModelId, toSettingsModelId } from './dsh-model-id.ts';
import { localizePresetOption } from './execution-channel.ts';
import {
  datasetVersion,
  defaultMaterialsHost,
  hostJson,
  listModels,
  listSessions,
  mountDynamicDomainSkills,
  openDshSession,
  readSessionEventsSince,
  readSessionLog,
  type ActiveStageViewInput,
  type CanvasHostObserver,
  type CanvasHostSnapshot,
  type DshPresetOption,
  type DshSkillOption,
  type DynamicSkillMountRequest,
  type DynamicSkillMountResult,
  type HostModel,
  type HostModelCatalog,
  type HostSession,
  type IncrementalSessionEventsResult,
  type ResearchTaskStatus,
} from './host-bridge.ts';
import {
  createSessionLogDecoder,
  parseSessionJsonl,
  type ParsedSession,
} from './session-turns.ts';
import type { WorkbenchLocale } from './settings.ts';

const API = '/thoughtdag/api';
const SKILLS_ROUTE = '/thoughtdag/api/skills';
export const SKILL_CACHE_TTL_MS = 30_000;
const SKILL_FETCH_TIMEOUT_MS = 4_000;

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

export type HostSkillsFetchStatus = 'idle' | 'loading' | 'ok' | 'unavailable';

export interface HostSkillsFetchResult {
  skills: DshSkillOption[];
  workspaceSignals: string[];
  status: 'ok' | 'unavailable';
  /** Internal hint allowing empty fallback bridge responses to skip caching. */
  cacheable?: boolean;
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
  listSkills?(input?: {
    sessionId?: string;
    workspaceId?: string;
    agentPreset?: string;
  }): Promise<HostSkillsFetchResult>;
  listPresets?(): Promise<DshPresetOption[]>;
  getModelCatalog?(): Promise<HostModelCatalog>;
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
// Internal HTTP fallback transport (absorbed from retired agent-stream.ts)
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

function resolveFallbackWorkspaceSessionId(workspaceId?: string): string | undefined {
  try {
    const items = defaultMaterialsHost.listWorkspaces();
    if (!Array.isArray(items) || items.length === 0) return undefined;
    if (workspaceId) {
      const matched = items.find(
        (item) => item.workspaceId === workspaceId && Array.isArray(item.sessionIds) && item.sessionIds.length > 0,
      );
      if (matched?.sessionIds?.[0]) return matched.sessionIds[0];
    }
    const anyWithSession = items.find((item) => Array.isArray(item.sessionIds) && item.sessionIds.length > 0);
    return anyWithSession?.sessionIds?.[0];
  } catch {
    return undefined;
  }
}

export async function readHostSessionLogText(sessionId: string): Promise<string> {
  for (const namespace of ['sessions', 'disksessions']) {
    const response = await fetch(`${API}/${namespace}/${encodeURIComponent(sessionId)}/log`, {
      credentials: 'same-origin',
      signal: AbortSignal.timeout(12_000),
    });
    if (response.ok) return response.text();
    if (response.status !== 404) throw new Error(`执行记录读取失败：HTTP ${response.status}`);
  }
  throw new Error('执行会话不存在或已不可读');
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
  if (matched) {
    const text = await readSessionLog(matched);
    return { logText: text, session: matched };
  }
  for (const namespace of ['sessions', 'disksessions']) {
    try {
      const res = await fetch(`${API}/${namespace}/${encodeURIComponent(sessionId)}/log`, {
        credentials: 'same-origin',
      });
      if (res.ok) {
        return { logText: await res.text(), session: null };
      }
    } catch {
      /* try next */
    }
  }
  return { logText: '', session: null };
}

async function discoverHostSkills(input?: {
  sessionId?: string;
  workspaceId?: string;
  agentPreset?: string;
}): Promise<HostSkillsFetchResult> {
  const sessionId = input?.sessionId?.trim() || undefined;
  const workspaceId = input?.workspaceId?.trim() || undefined;
  const agentPreset = input?.agentPreset?.trim() || undefined;

  // 1. Prefer canonical host route (works on blank root nodes & preserves workspaceSignals + metadata).
  let routeMissing = false;
  if (typeof fetch === 'function') {
    try {
      const params = new URLSearchParams();
      if (workspaceId) params.set('workspaceId', workspaceId);
      if (sessionId) params.set('sessionId', sessionId);
      if (agentPreset) params.set('agentPreset', agentPreset);
      const qs = params.toString();
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(SKILL_FETCH_TIMEOUT_MS)
        : undefined;
      const res = await fetch(`${SKILLS_ROUTE}${qs ? `?${qs}` : ''}`, {
        method: 'GET',
        credentials: 'same-origin',
        ...(signal ? { signal } : {}),
      });
      if (res.ok) {
        clearHostRouteDrift(SKILLS_ROUTE);
        const payload = await res.json().catch(() => null) as {
          skills?: DshSkillOption[];
          workspaceSignals?: string[];
        } | null;
        if (Array.isArray(payload?.skills)) {
          const signals = Array.isArray(payload.workspaceSignals) ? payload.workspaceSignals : [];
          return { skills: payload.skills, workspaceSignals: signals, status: 'ok', cacheable: true };
        }
      } else if (res.status === 404) {
        routeMissing = true;
        reportHostRouteDrift(SKILLS_ROUTE);
      }
    } catch {
      /* fall back to host bridge */
    }
  }

  // 2. Fallback via host bridge; pass a plain sessionId string when route is missing
  // so older unrestarted dsh client.js instances still return workspace skills.
  const listSkills = getLiveHostCanvasExecution()?.listSkills;
  if (typeof listSkills === 'function') {
    try {
      const effectiveSessionId = sessionId || resolveFallbackWorkspaceSessionId(workspaceId);
      const raw = routeMissing
        ? (effectiveSessionId ? await listSkills(effectiveSessionId) : [])
        : await listSkills({
          ...(effectiveSessionId ? { sessionId: effectiveSessionId } : {}),
          ...(workspaceId ? { workspaceId } : {}),
          ...(agentPreset ? { agentPreset } : {}),
        });
      const normalized = Array.isArray(raw) ? raw : [];
      if (normalized.length > 0 || !routeMissing) {
        return {
          skills: normalized,
          workspaceSignals: [],
          status: 'ok',
          cacheable: normalized.length > 0,
        };
      }
    } catch {
      /* fall through to unavailable */
    }
  }

  return { skills: [], workspaceSignals: [], status: 'unavailable', cacheable: false };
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
      return readHostSessionLogText(sessionId);
    },

    readSessionLogWithMeta(sessionId) {
      return readHostSessionLogWithMeta(sessionId);
    },

    mountDynamicDomainSkills(request) {
      return mountDynamicDomainSkills(request);
    },

    listSkills(input) {
      return discoverHostSkills(input);
    },

    async listPresets() {
      const adapter = getLiveHostCanvasExecution();
      if (typeof adapter?.listPresets === 'function') {
        const list = await adapter.listPresets();
        if (Array.isArray(list)) return list;
      }
      return [];
    },

    async getModelCatalog() {
      const adapter = getLiveHostCanvasExecution();
      if (typeof adapter?.getModelCatalog === 'function') {
        try {
          const catalog = await adapter.getModelCatalog();
          if (catalog && Array.isArray(catalog.models)) {
            const defaultSelection = catalog.defaultSelection ?? catalog.default ?? null;
            if (catalog.models.length > 0 || defaultSelection !== null) {
              return { models: catalog.models, defaultSelection };
            }
          }
        } catch { /* fallback below */ }
      }
      if (typeof adapter?.listModels === 'function') {
        try {
          const list = await adapter.listModels();
          if (Array.isArray(list) && list.length > 0) {
            return { models: list, defaultSelection: null };
          }
        } catch { /* fallback below */ }
      }
      try {
        const result = await listModels();
        if (result.models.length > 0 || result.defaultSelection !== null) {
          return { models: result.models, defaultSelection: result.defaultSelection ?? null };
        }
      } catch { /* fallback */ }
      return { models: [], defaultSelection: null };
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
        { signal: AbortSignal.timeout(12_000) },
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
let activeSkillCatalogCache: SkillCatalogCache | null = null;

function ensureActiveSkillCatalogCache(): SkillCatalogCache {
  if (!activeSkillCatalogCache) {
    activeSkillCatalogCache = createSkillCatalogCache();
  }
  return activeSkillCatalogCache;
}

export function getDefaultHostTurnPort(): HostTurnRuntimePort {
  if (!defaultHostTurnPortSingleton) {
    defaultHostTurnPortSingleton = createProductionHostTurnPort();
  }
  return defaultHostTurnPortSingleton;
}

export function setDefaultHostTurnPort(port: HostTurnRuntimePort): void {
  defaultHostTurnPortSingleton = port;
  activeSkillCatalogCache?.clear();
}

export function resetDefaultHostTurnPort(): void {
  defaultHostTurnPortSingleton = null;
  activeSkillCatalogCache?.clear();
}

export function withHostTurnPort<T>(port: HostTurnRuntimePort, fn: () => T): T {
  const previousPort = defaultHostTurnPortSingleton;
  const previousCache = activeSkillCatalogCache;
  defaultHostTurnPortSingleton = port;
  activeSkillCatalogCache = createSkillCatalogCache();
  try {
    return fn();
  } finally {
    defaultHostTurnPortSingleton = previousPort;
    activeSkillCatalogCache = previousCache;
  }
}

export async function withHostTurnPortAsync<T>(
  port: HostTurnRuntimePort,
  fn: () => Promise<T>,
): Promise<T> {
  const previousPort = defaultHostTurnPortSingleton;
  const previousCache = activeSkillCatalogCache;
  defaultHostTurnPortSingleton = port;
  activeSkillCatalogCache = createSkillCatalogCache();
  try {
    return await fn();
  } finally {
    defaultHostTurnPortSingleton = previousPort;
    activeSkillCatalogCache = previousCache;
  }
}

export function createTestHostTurnPort(
  overrides: Partial<HostTurnRuntimePort> = {},
): HostTurnRuntimePort {
  return {
    isAvailable: () => true,
    async createSession() {
      return 'test-session-1';
    },
    async observeSession() {
      return {
        release: () => {},
        submit: async () => ({ accepted: true }),
        answerApproval: async () => {},
      };
    },
    async readSessionLog() {
      return '';
    },
    ...overrides,
  };
}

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
  presets?: DshPresetOption[];
  modelCatalog?: HostModelCatalog;
  skills?: HostSkillsFetchResult | ((input?: {
    sessionId?: string;
    workspaceId?: string;
    agentPreset?: string;
  }) => Promise<HostSkillsFetchResult> | HostSkillsFetchResult);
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
    options?: { agentPreset?: string; model?: string; reasoningEffort?: string; skipPresetCheck?: boolean };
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
  readonly skillCatalogCalls: Array<{ sessionId?: string; workspaceId?: string; agentPreset?: string }>;
  readonly streamFallbackCalls: HostStreamTurnRequest[];
  readonly submittedPrompts: Array<{
    sessionId: string;
    prompt: string;
    requestId: string;
    attachments?: readonly unknown[];
    options?: { agentPreset?: string; model?: string; reasoningEffort?: string; skipPresetCheck?: boolean };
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
 * First-class in-memory `HostTurnRuntimePort` adapter paired with `createProductionHostTurnPort()`.
 * Drives headless session turns, incremental polling, approvals, cancellation, research task
 * status, dataset version checks, and host metadata without touching `window` or HTTP endpoints (Q11=A).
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
  const skillCatalogCalls: InMemoryHostTurnPort['skillCatalogCalls'] = [];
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
    skillCatalogCalls,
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

    async listSkills(input) {
      skillCatalogCalls.push({ ...(input ?? {}) });
      if (typeof seed.skills === 'function') return seed.skills(input);
      if (seed.skills) return seed.skills;
      return { skills: [], workspaceSignals: [], status: 'ok', cacheable: true };
    },

    async listPresets() {
      return seed.presets ? [...seed.presets] : [];
    },

    async getModelCatalog() {
      return seed.modelCatalog ?? { models: [], defaultSelection: null };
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
// Unified Preset & Model Catalog Discovery
// ---------------------------------------------------------------------------

export const FALLBACK_DSH_PRESETS: ReadonlyArray<DshPresetOption> = [
  {
    id: 'standard',
    name: '标准模式',
    description: '处理代码、文件和资料，适合大多数任务。Agent 会按需使用检索、编辑和终端等工具。',
    isDefault: true,
  },
  {
    id: 'ptc',
    name: 'PTC 模式',
    description: '包含标准模式的所有能力，更适合批量调用工具，并对结果进行筛选、整理、去重、统计或汇总的任务。',
  },
  {
    id: 'minimal',
    name: '极简模式',
    description: 'Agent 使用终端和图片读取工具，并支持上下文压缩，适合测试和对比其基础表现。',
  },
  {
    id: 'cordis',
    name: '创造模式',
    description: '用对话定制 DSH：让 Agent 编写插件，添加新功能或界面；也能组合工具和提示词，创建自己的模式。',
  },
];

export function getFallbackDshPresets(locale: WorkbenchLocale = 'zh'): DshPresetOption[] {
  const seen = new Set<string>();
  const merged: DshPresetOption[] = [];
  for (const preset of FALLBACK_DSH_PRESETS) {
    if (seen.has(preset.id)) continue;
    seen.add(preset.id);
    merged.push(localizePresetOption(preset, locale));
  }
  return merged;
}

const HOST_DEFAULT_MODEL_OPTION: HostModel = {
  id: 'harness/agent',
  name: '宿主默认模型',
  provider: 'dsh',
};

function withHostDefaultModel(models: readonly HostModel[]): HostModel[] {
  const filtered = models.filter((entry) => entry && entry.id !== HOST_DEFAULT_MODEL_OPTION.id);
  return [HOST_DEFAULT_MODEL_OPTION, ...filtered];
}

export async function listAvailableHostPresets(
  locale: WorkbenchLocale = 'zh',
  host: Pick<HostTurnRuntimePort, 'listPresets'> = getDefaultHostTurnPort(),
): Promise<DshPresetOption[]> {
  if (typeof host.listPresets === 'function') {
    try {
      const list = await host.listPresets();
      if (Array.isArray(list) && list.length > 0) {
        const builtinOrder = ['standard', 'ptc', 'minimal', 'cordis'];
        const builtinSet = new Set<string>(builtinOrder);
        const seen = new Set<string>();
        const merged: DshPresetOption[] = [];
        for (const preset of list) {
          if (!preset || typeof preset.id !== 'string') continue;
          const cleanId = preset.id.trim();
          if (!cleanId || !builtinSet.has(cleanId) || seen.has(cleanId)) continue;
          seen.add(cleanId);
          merged.push(localizePresetOption({ ...preset, id: cleanId }, locale));
        }
        for (const fallback of FALLBACK_DSH_PRESETS) {
          if (seen.has(fallback.id)) continue;
          seen.add(fallback.id);
          merged.push(localizePresetOption(fallback, locale));
        }
        return merged.sort((a, b) => builtinOrder.indexOf(a.id) - builtinOrder.indexOf(b.id));
      }
    } catch { /* fallback below */ }
  }
  return getFallbackDshPresets(locale);
}

export async function getAvailableHostModelCatalog(
  host: Pick<HostTurnRuntimePort, 'getModelCatalog'> = getDefaultHostTurnPort(),
): Promise<HostModelCatalog> {
  if (typeof host.getModelCatalog === 'function') {
    try {
      const catalog = await host.getModelCatalog();
      if (catalog && Array.isArray(catalog.models)) {
        const defaultSelection = catalog.defaultSelection ?? catalog.default ?? null;
        if (catalog.models.length > 0 || defaultSelection !== null) {
          return {
            models: withHostDefaultModel(catalog.models),
            defaultSelection,
          };
        }
      }
    } catch { /* fallback below */ }
  }
  return {
    models: [HOST_DEFAULT_MODEL_OPTION],
    defaultSelection: null,
  };
}

// ---------------------------------------------------------------------------
// Unified Cached Skill-Catalog Loader (30s TTL)
// ---------------------------------------------------------------------------

interface CachedSkillEntry {
  skills: DshSkillOption[];
  workspaceSignals: string[];
  fetchedAt: number;
}

export interface SkillCatalogLookupInput {
  sessionId?: string | null;
  workspaceId?: string | null;
  agentPreset?: string | null;
}

export interface SkillCatalogCache {
  load(
    input: SkillCatalogLookupInput & { forceRefresh?: boolean },
    host?: Pick<HostTurnRuntimePort, 'listSkills'>,
  ): Promise<HostSkillsFetchResult>;
  peek(input: SkillCatalogLookupInput): HostSkillsFetchResult | null;
  clear(): void;
}

function normalizeSkillCatalogLookup(input: SkillCatalogLookupInput): {
  sessionId?: string;
  workspaceId?: string;
  agentPreset?: string;
  cacheKey: string;
} {
  const sessionId = typeof input.sessionId === 'string' && input.sessionId.trim()
    ? input.sessionId.trim()
    : undefined;
  const workspaceId = typeof input.workspaceId === 'string' && input.workspaceId.trim()
    ? input.workspaceId.trim()
    : undefined;
  const agentPreset = typeof input.agentPreset === 'string' && input.agentPreset.trim()
    ? input.agentPreset.trim()
    : undefined;
  return {
    ...(sessionId ? { sessionId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(agentPreset ? { agentPreset } : {}),
    cacheKey: `${sessionId ?? ''}|${workspaceId ?? ''}|${agentPreset ?? ''}`,
  };
}

export function createSkillCatalogCache(options?: {
  ttlMs?: number;
  now?: () => number;
}): SkillCatalogCache {
  const ttlMs = options?.ttlMs ?? SKILL_CACHE_TTL_MS;
  const now = options?.now ?? (() => Date.now());
  const cache = new Map<string, CachedSkillEntry>();

  return {
    async load(input, host = getDefaultHostTurnPort()): Promise<HostSkillsFetchResult> {
      const { sessionId, workspaceId, agentPreset, cacheKey } = normalizeSkillCatalogLookup(input);
      const cached = cache.get(cacheKey);
      if (!input.forceRefresh && cached && now() - cached.fetchedAt < ttlMs) {
        return { skills: cached.skills, workspaceSignals: cached.workspaceSignals, status: 'ok' };
      }

      if (typeof host.listSkills === 'function') {
        try {
          const result = await host.listSkills({
            ...(sessionId ? { sessionId } : {}),
            ...(workspaceId ? { workspaceId } : {}),
            ...(agentPreset ? { agentPreset } : {}),
          });
          if (result.status === 'ok') {
            if (result.cacheable !== false) {
              cache.set(cacheKey, {
                skills: result.skills,
                workspaceSignals: result.workspaceSignals,
                fetchedAt: now(),
              });
            }
            return {
              skills: result.skills,
              workspaceSignals: result.workspaceSignals,
              status: 'ok',
            };
          }
        } catch {
          /* fall through to stale cache or unavailable */
        }
      }

      return cached
        ? { skills: cached.skills, workspaceSignals: cached.workspaceSignals, status: 'ok' }
        : { skills: [], workspaceSignals: [], status: 'unavailable' };
    },

    peek(input): HostSkillsFetchResult | null {
      const { cacheKey } = normalizeSkillCatalogLookup(input);
      const cached = cache.get(cacheKey);
      if (!cached || now() - cached.fetchedAt >= ttlMs) return null;
      return {
        skills: cached.skills,
        workspaceSignals: cached.workspaceSignals,
        status: 'ok',
      };
    },

    clear() {
      cache.clear();
    },
  };
}

export function loadHostSkillsCatalog(
  input: SkillCatalogLookupInput & { forceRefresh?: boolean },
  deps?: {
    host?: Pick<HostTurnRuntimePort, 'listSkills'>;
    cache?: SkillCatalogCache;
  },
): Promise<HostSkillsFetchResult> {
  const targetCache = deps?.cache ?? ensureActiveSkillCatalogCache();
  return targetCache.load(input, deps?.host ?? getDefaultHostTurnPort());
}

export function peekCachedHostSkillsCatalog(
  input: SkillCatalogLookupInput,
  deps?: {
    cache?: SkillCatalogCache;
  },
): HostSkillsFetchResult | null {
  const targetCache = deps?.cache ?? ensureActiveSkillCatalogCache();
  return targetCache.peek(input);
}

export function clearSharedSkillCatalogCache(): void {
  activeSkillCatalogCache?.clear();
}

// ---------------------------------------------------------------------------
// Unified Dynamic Skill Mounting Coordinator (ADR-0018/0019)
// ---------------------------------------------------------------------------

export interface RunDynamicSkillMountOptions {
  agentPreset: string;
  /** User-facing question text used for local pre-classification (`classifyLocalPreMount`). */
  displayPrompt: string;
  /** Full prompt text sent to host dynamic skill mounting (defaults to `displayPrompt`). */
  mountPrompt?: string;
  sessionId?: string | null;
  workspaceId?: string | null;
  workspaceSignals?: readonly string[];
  activeStageViews?: readonly ActiveStageViewInput[];
  focusedStageViewId?: string | null;
  knownSkills?: readonly DshSkillOption[];
  /** Prior mount state/record preserved if host mounting fails open (e.g. Canvas `resumeSessionId`). */
  preserveOnFailOpen?: DomainModeTurnMountState | DynamicSkillMountRecord | null;
  signal?: AbortSignal;
  host?: Pick<HostTurnRuntimePort, 'mountDynamicDomainSkills'>;
  onStateChange?: (
    state: DomainModeTurnMountState,
    meta: { stage: 'immediate' | 'deciding' | 'resolved'; preMount: LocalPreMountDecision },
  ) => Promise<void> | void;
  /** Runs after async host mount completes and before emitting `resolved` (e.g. Canvas TOCTOU guard). */
  checkAbort?: () => Promise<void> | void;
}

export interface RunDynamicSkillMountOutcome {
  preMount: LocalPreMountDecision;
  resolved: DomainModeTurnMountState;
  record: DynamicSkillMountRecord;
  didCallHost: boolean;
}

function toTurnMountStateFromRecord(
  value: DomainModeTurnMountState | DynamicSkillMountRecord,
): DomainModeTurnMountState {
  return {
    phase: value.phase,
    routeKind: value.routeKind,
    mountedSkills: value.mountedSkills,
    expandedSkillId: 'expandedSkillId' in value ? value.expandedSkillId : null,
    decisionDurationMs: value.decisionDurationMs,
    reasonCode: value.reasonCode,
  };
}

function makeFailOpenResult(input: {
  agentPreset: string;
  routeKind: DynamicSkillRouteKind;
  durationMs: number;
  reasonCode: string;
}): DynamicSkillMountResult {
  return {
    ok: true,
    phase: 'fail_open',
    routeKind: input.routeKind,
    agentPreset: input.agentPreset,
    mountedSkills: [],
    decisionDurationMs: Math.max(0, Math.floor(input.durationMs)),
    reasonCode: input.reasonCode,
    driver: 'fallback',
  };
}

async function callHostMountFailOpen(
  host: Pick<HostTurnRuntimePort, 'mountDynamicDomainSkills'>,
  request: DynamicSkillMountRequest,
  fallbackRouteKind: DynamicSkillRouteKind,
): Promise<DynamicSkillMountResult> {
  const startedAt = Date.now();
  if (typeof host.mountDynamicDomainSkills !== 'function') {
    return makeFailOpenResult({
      agentPreset: request.agentPreset,
      routeKind: fallbackRouteKind,
      durationMs: 0,
      reasonCode: 'host_unavailable',
    });
  }
  try {
    return await host.mountDynamicDomainSkills(request);
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    const isTimeout = name === 'TimeoutError' || name === 'AbortError';
    return makeFailOpenResult({
      agentPreset: request.agentPreset,
      routeKind: fallbackRouteKind,
      durationMs: Date.now() - startedAt,
      reasonCode: isTimeout ? 'timeout' : 'host_error',
    });
  }
}

export async function runDynamicSkillMountForTurn(
  options: RunDynamicSkillMountOptions,
): Promise<RunDynamicSkillMountOutcome> {
  const host = options.host ?? getDefaultHostTurnPort();
  const preset = options.agentPreset.trim() || 'standard';
  const mountPrompt = options.mountPrompt ?? options.displayPrompt;
  const sessionId = typeof options.sessionId === 'string' && options.sessionId.trim()
    ? options.sessionId.trim()
    : undefined;
  const workspaceId = typeof options.workspaceId === 'string' && options.workspaceId.trim()
    ? options.workspaceId.trim()
    : undefined;

  const preMount = classifyLocalPreMount({
    agentPreset: preset,
    prompt: options.displayPrompt,
    knownSkills: options.knownSkills,
  });

  if (preMount.immediate) {
    if (preMount.turn.phase !== 'idle') {
      await options.onStateChange?.(preMount.turn, { stage: 'immediate', preMount });
    }
    if (preMount.turn.routeKind === 'explicit_slash' && preMount.turn.phase === 'mounted') {
      const explicitRes = await callHostMountFailOpen(
        host,
        {
          agentPreset: preset,
          prompt: mountPrompt,
          ...(sessionId ? { sessionId } : {}),
          ...(workspaceId ? { workspaceId } : {}),
          ...(options.workspaceSignals?.length ? { workspaceSignals: options.workspaceSignals } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        },
        'explicit_slash',
      );
      await options.checkAbort?.();
      const resolved = turnMountStateFromResult(explicitRes);
      await options.onStateChange?.(resolved, { stage: 'resolved', preMount });
      return {
        preMount,
        resolved,
        record: toDynamicSkillMountRecord(resolved),
        didCallHost: true,
      };
    }
    return {
      preMount,
      resolved: preMount.turn,
      record: toDynamicSkillMountRecord(preMount.turn),
      didCallHost: false,
    };
  }

  await options.onStateChange?.(preMount.turn, { stage: 'deciding', preMount });
  const mountRes = await callHostMountFailOpen(
    host,
    {
      agentPreset: preset,
      prompt: mountPrompt,
      ...(sessionId ? { sessionId } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(options.workspaceSignals?.length ? { workspaceSignals: options.workspaceSignals } : {}),
      ...(options.activeStageViews?.length ? { activeStageViews: options.activeStageViews } : {}),
      ...(options.focusedStageViewId ? { focusedStageViewId: options.focusedStageViewId } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    },
    preMount.turn.routeKind,
  );
  await options.checkAbort?.();

  const preserved = mountRes.phase === 'fail_open' && options.preserveOnFailOpen
    ? options.preserveOnFailOpen
    : null;
  const resolved = preserved
    ? toTurnMountStateFromRecord(preserved)
    : turnMountStateFromResult(mountRes);
  const record = preserved && !('expandedSkillId' in preserved)
    ? preserved
    : toDynamicSkillMountRecord(resolved);

  await options.onStateChange?.(resolved, { stage: 'resolved', preMount });
  return {
    preMount,
    resolved,
    record,
    didCallHost: true,
  };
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

// ---------------------------------------------------------------------------
// Session Mode Runtime Operations (open, fork, rename, approvals, turn run)
// ---------------------------------------------------------------------------

export function mapHostInteractionToApproval(
  interaction: CanvasHostSnapshot['interaction'],
): AgentApproval | null {
  if (!interaction || !interaction.answerable) return null;
  return {
    id: interaction.key,
    kind: interaction.kind === 'question' ? 'form' : 'confirm',
    toolName: interaction.toolName ?? 'tool',
    callId: interaction.callId,
    reason: interaction.reason,
    name: interaction.toolName ?? 'tool',
    query: interaction.reason ?? interaction.toolName ?? '',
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

export async function loadSessionLogWithMeta(
  sessionId: string,
  host: Pick<HostTurnRuntimePort, 'readSessionLogWithMeta' | 'readSessionLog'> = getDefaultHostTurnPort(),
): Promise<{ logText: string; session: HostSession | null }> {
  if (typeof host.readSessionLogWithMeta === 'function') {
    return host.readSessionLogWithMeta(sessionId);
  }
  const logText = await host.readSessionLog(sessionId);
  return { logText, session: null };
}

export async function forkRuntimeSession(
  sessionId: string,
  options?: { atSeq?: number; afterTurn?: number | null },
  host: Pick<HostTurnRuntimePort, 'supportsFork' | 'forkSession' | 'forkSessionFallback'> = getDefaultHostTurnPort(),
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

export async function renameRuntimeSession(
  sessionId: string,
  title: string,
  host: Pick<HostTurnRuntimePort, 'renameSession' | 'supportsRename'> = getDefaultHostTurnPort(),
): Promise<void> {
  if (host.supportsRename && !host.supportsRename()) {
    throw new HostSessionRenameUnsupportedError();
  }
  if (typeof host.renameSession !== 'function') {
    throw new HostSessionRenameUnsupportedError();
  }
  await host.renameSession(sessionId, title);
}

export async function readRuntimeSessionMeta(
  sessionId: string,
  host: Pick<HostTurnRuntimePort, 'readSessionMeta' | 'readSessionLogWithMeta'> = getDefaultHostTurnPort(),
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

export function openRuntimeNativeSession(
  sessionId: string,
  host: Pick<HostTurnRuntimePort, 'openNativeSession'> = getDefaultHostTurnPort(),
): boolean {
  return typeof host.openNativeSession === 'function' ? host.openNativeSession(sessionId) : false;
}

export async function answerRuntimeApproval(
  options: {
    approval: AgentApproval;
    decision?: 'allowed-once' | 'rejected';
    answers?: Array<{ id: string; selected: string[]; custom?: string }>;
    observer?: CanvasHostObserver | null;
    interaction?: CanvasHostSnapshot['interaction'] | null;
  },
  host: Pick<HostTurnRuntimePort, 'answerApprovalFallback'> = getDefaultHostTurnPort(),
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

class SessionTurnCancelledError extends Error {
  constructor() {
    super('Session turn cancelled');
    this.name = 'SessionTurnCancelledError';
  }
}

export interface SessionTurnController {
  readonly sessionId: string | null;
  cancel(): Promise<void>;
  answerApproval(approval: AgentApproval, decision: 'allowed-once' | 'rejected'): Promise<void>;
  answerApprovalForm(
    approval: AgentApproval,
    answers: Array<{ id: string; selected: string[]; custom?: string }>,
  ): Promise<void>;
}

export interface RunSessionModeTurnInput {
  sessionId: string | null;
  turnsCount: number;
  recordedAgentPreset?: string | null;
  displayPrompt: string;
  outgoingPrompt: string;
  agentPreset: string;
  model: string;
  reasoningEffort?: string | null;
  workspaceId?: string | null;
  cwd?: string | null;
  workspaceSignals?: readonly string[];
  activeStageViews?: readonly ActiveStageViewInput[];
  focusedStageViewId?: string | null;
  knownSkills?: readonly DshSkillOption[];
  initialEvents?: ReadonlyArray<Record<string, unknown>>;
  initialSeq?: number;
  pollDelayMs?: (elapsedMs: number) => number;
  host?: HostTurnRuntimePort;
  onControllerReady?: (controller: SessionTurnController) => void;
  onSelectSession?: (sessionId: string) => void;
  onBeforeSubmit?: (sessionId: string | null) => void;
  onMountStateChange?: (state: DomainModeTurnMountState | null) => void;
  onStreamText?: (fullText: string) => void;
  onToolHint?: (hint: string | null) => void;
  onApprovalsChange?: (updater: (prev: AgentApproval[]) => AgentApproval[]) => void;
  onSessionSnapshot?: (snapshot: {
    sessionId: string;
    parsedSession: ParsedSession;
    events?: ReadonlyArray<Record<string, unknown>>;
    logText?: string;
    sessionMeta?: HostSession | null;
    nextSeq: number;
    autoRefresh: boolean;
  }) => void;
}

export interface RunSessionModeTurnResult {
  sessionId: string | null;
  transport: 'observer' | 'stream';
  resolvedMount: DomainModeTurnMountState;
  cancelled: boolean;
}

export async function runSessionModeTurn(
  input: RunSessionModeTurnInput,
): Promise<RunSessionModeTurnResult> {
  const effectiveDisplayPrompt = input.displayPrompt;
  const effectiveOutgoingPrompt = input.outgoingPrompt;

  const host = input.host ?? getDefaultHostTurnPort();
  const normalizedReasoningEffort = typeof input.reasoningEffort === 'string' && input.reasoningEffort.trim()
    ? input.reasoningEffort.trim()
    : undefined;
  const abortController = new AbortController();

  let activeSessionId: string | null = input.sessionId;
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

  const controller: SessionTurnController = {
    get sessionId() {
      return activeSessionId;
    },
    async cancel() {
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
      await answerRuntimeApproval(
        { approval, decision, observer: activeObserver, interaction: activeInteraction },
        host,
      );
      input.onApprovalsChange?.((prev) => prev.filter((item) => item.id !== approval.id));
    },
    async answerApprovalForm(approval, answers) {
      await answerRuntimeApproval(
        { approval, answers, observer: activeObserver, interaction: activeInteraction },
        host,
      );
      input.onApprovalsChange?.((prev) => prev.filter((item) => item.id !== approval.id));
    },
  };
  input.onControllerReady?.(controller);

  const checkNotCancelled = () => {
    if (cancelled || abortController.signal.aborted) {
      throw new SessionTurnCancelledError();
    }
  };

  const emitMountState = (state: DomainModeTurnMountState) => {
    resolvedMount = state;
    input.onMountStateChange?.(
      state.phase === 'idle' || state.phase === 'skipped' ? null : state,
    );
  };

  const runMountForSession = async (targetSid: string | null) => {
    const outcome = await runDynamicSkillMountForTurn({
      agentPreset: input.agentPreset,
      displayPrompt: effectiveDisplayPrompt,
      mountPrompt: effectiveOutgoingPrompt,
      sessionId: targetSid,
      workspaceId: input.workspaceId,
      workspaceSignals: input.workspaceSignals,
      activeStageViews: input.activeStageViews,
      focusedStageViewId: input.focusedStageViewId,
      knownSkills: input.knownSkills,
      signal: abortController.signal,
      host,
      onStateChange: (state) => {
        emitMountState(state);
      },
      checkAbort: checkNotCancelled,
    });
    resolvedMount = outcome.resolved;
  };

  const useNativeObserver = host.supportsNativeSessionTurn
    ? host.supportsNativeSessionTurn()
    : (host.isAvailable ? host.isAvailable() : false);

  try {
    if (useNativeObserver) {
      const finalizedSessionId = await ensureBlankSessionTargetPreset({
        sessionId: input.sessionId,
        turnsCount: input.turnsCount,
        recordedAgentPreset: input.recordedAgentPreset,
        targetAgentPreset: input.agentPreset,
        workspaceId: input.workspaceId,
        cwd: input.cwd,
        hostExec: {
          create: (opts) => host.createSession({
            track: 'dsh',
            agentPreset: opts?.agentPreset,
            workspaceId: opts?.workspaceId,
            cwd: opts?.cwd,
          }),
          ...(typeof host.selectSessionPreset === 'function'
            ? { selectPreset: (sid: string, preset: string) => host.selectSessionPreset!(sid, preset) }
            : {}),
        },
        onSelectSession: (nextSid) => {
          activeSessionId = nextSid;
          input.onSelectSession?.(nextSid);
        },
      });
      activeSessionId = finalizedSessionId;
      checkNotCancelled();

      input.onBeforeSubmit?.(finalizedSessionId);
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
        if (settled) return;
        activeInteraction = snapshot.interaction;
        const latestLive = snapshot.liveAnswers?.at(-1)?.text;
        if (typeof latestLive === 'string') {
          input.onStreamText?.(latestLive);
        }
        const mappedApproval = mapHostInteractionToApproval(snapshot.interaction);
        if (mappedApproval) {
          input.onApprovalsChange?.(() => [mappedApproval]);
        } else {
          input.onApprovalsChange?.(() => []);
        }
        if (snapshot.running) {
          sawRunning = true;
        } else if (sawRunning || snapshot.removed || snapshot.error) {
          finishTurn();
        }
      });
      activeObserver = observer;
      checkNotCancelled();

      const submitResult = await observer.submit(
        effectiveOutgoingPrompt,
        async () => { /* session id already tracked */ },
        undefined,
        undefined,
        {
          agentPreset: input.agentPreset,
          model: toCanvasModelId(input.model),
          ...(normalizedReasoningEffort ? { reasoningEffort: normalizedReasoningEffort } : {}),
        },
      );
      if (!submitResult.accepted) {
        throw new Error(submitResult.error || '宿主未接受本次会话输入');
      }

      // Incremental event polling via `readSessionEventsSince` + `createSessionLogDecoder`
      // (replacing full-JSONL polling while running; falls back cleanly to full log read).
      const continuedSameSession = finalizedSessionId === input.sessionId && Boolean(input.initialEvents?.length);
      const poller = createIncrementalSessionPoller({
        sessionId: finalizedSessionId,
        host,
        ...(continuedSameSession
          ? { initialEvents: input.initialEvents, initialSeq: input.initialSeq }
          : {}),
      });
      const startedAt = Date.now();
      const delayFn = input.pollDelayMs ?? nextTurnPollDelayMs;

      const emitPollUpdate = (update: IncrementalSessionPollUpdate, forceEmit = false) => {
        if (!forceEmit && !update.gotNewEvents && update.fallbackLogText === undefined) return;
        input.onSessionSnapshot?.({
          sessionId: finalizedSessionId,
          parsedSession: update.parsedSession,
          ...(update.allEvents ? { events: update.allEvents } : {}),
          ...(update.fallbackLogText !== undefined ? { logText: update.fallbackLogText } : {}),
          nextSeq: update.nextSeq,
          autoRefresh: true,
        });
      };

      const scheduleNextPoll = () => {
        if (settled || cancelled) return;
        pollTimer = setTimeout(() => {
          void (async () => {
            if (settled || cancelled) return;
            try {
              const update = await poller.pollOnce();
              if (!settled && !cancelled) {
                emitPollUpdate(update, false);
              }
            } catch { /* transient poll failure */ }
            scheduleNextPoll();
          })();
        }, delayFn(Date.now() - startedAt));
      };
      scheduleNextPoll();

      await turnDonePromise;
      releaseObserver();

      if (!cancelled) {
        let syncedIncrementally = false;
        try {
          const finalUpdate = await poller.pollOnce();
          if (finalUpdate.usedIncremental) {
            emitPollUpdate(finalUpdate, true);
            const lastTurn = finalUpdate.parsedSession.turns.at(-1);
            syncedIncrementally = Boolean(
              finalUpdate.parsedSession.turns.length > input.turnsCount
              && (lastTurn?.finished === true || lastTurn?.endSeq !== undefined),
            );
          } else if (finalUpdate.fallbackLogText !== undefined) {
            emitPollUpdate(finalUpdate, true);
            syncedIncrementally = true;
          }
        } catch {
          syncedIncrementally = false;
        }
        if (!syncedIncrementally) {
          const { logText, session } = await loadSessionLogWithMeta(finalizedSessionId, host);
          const { events, parsed, lastSeq } = parseSessionEventsFromLogText(logText, finalizedSessionId);
          input.onSessionSnapshot?.({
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

      return {
        sessionId: finalizedSessionId,
        transport: 'observer',
        resolvedMount,
        cancelled,
      };
    }

    // Fallback transport: same-origin `/thoughtdag/api/stream` (forwarding ADR-0010 `reasoningEffort`).
    if (typeof host.streamTurnFallback !== 'function') {
      throw new Error('当前宿主不支持流式会话发送');
    }
    const streamTargetSessionId = (
      input.sessionId
      && input.turnsCount === 0
      && input.recordedAgentPreset
      && input.recordedAgentPreset !== input.agentPreset
    )
      ? null
      : input.sessionId;
    activeSessionId = streamTargetSessionId;
    input.onBeforeSubmit?.(streamTargetSessionId);
    await runMountForSession(streamTargetSessionId);
    checkNotCancelled();

    let streamedSessionId = streamTargetSessionId;
    const result = await host.streamTurnFallback({
      question: effectiveOutgoingPrompt,
      sessionId: streamTargetSessionId,
      cwd: input.cwd,
      model: toSettingsModelId(input.model),
      agentPreset: input.agentPreset,
      ...(normalizedReasoningEffort ? { reasoningEffort: normalizedReasoningEffort } : {}),
      handlers: {
        signal: abortController.signal,
        onText: (_chunk, full) => input.onStreamText?.(full),
        onTool: (tool) => input.onToolHint?.(`${tool.name}: ${tool.query}`),
        onSession: (nextSid) => {
          streamedSessionId = nextSid;
          activeSessionId = nextSid;
          if (nextSid !== input.sessionId) {
            input.onSelectSession?.(nextSid);
          }
        },
        onApproval: (approval) => {
          input.onApprovalsChange?.((prev) => [...prev.filter((item) => item.id !== approval.id), approval]);
        },
        onApprovalDecided: ({ id }) => {
          input.onApprovalsChange?.((prev) => prev.filter((item) => item.id !== id));
        },
      },
    });

    const finalSid = result.sessionId ?? streamedSessionId;
    activeSessionId = finalSid;
    if (finalSid) {
      if (finalSid !== input.sessionId) {
        input.onSelectSession?.(finalSid);
      }
      const { logText, session } = await loadSessionLogWithMeta(finalSid, host);
      const { events, parsed, lastSeq } = parseSessionEventsFromLogText(logText, finalSid);
      input.onSessionSnapshot?.({
        sessionId: finalSid,
        parsedSession: parsed,
        events,
        logText,
        sessionMeta: session,
        nextSeq: lastSeq,
        autoRefresh: true,
      });
    }

    return {
      sessionId: finalSid,
      transport: 'stream',
      resolvedMount,
      cancelled,
    };
  } catch (error) {
    releaseObserver();
    if (
      cancelled
      || error instanceof SessionTurnCancelledError
      || (error as { name?: string } | null)?.name === 'AbortError'
    ) {
      return {
        sessionId: activeSessionId,
        transport: useNativeObserver ? 'observer' : 'stream',
        resolvedMount,
        cancelled: true,
      };
    }
    throw error;
  } finally {
    releaseObserver();
  }
}
