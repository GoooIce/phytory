/**
 * Typed HTTP client for host lightweight semantic titling routes (ADR-0013, #128 / #130).
 *
 * Calls:
 *   - POST /api/workbench/titles/node
 *   - POST /api/workbench/titles/canvas
 *   - POST /api/workbench/titles/frame
 *
 * Uses `new URL(path, window.location.origin)` with `credentials: 'same-origin'`
 * (matching `shared-canvas-client.ts`) and degrades gracefully on offline,
 * timeout, non-2xx, or non-JSON responses without throwing unhandled errors.
 */
import type { TitleLanguage, TitleSource } from '../../../packages/workbench-protocols/src/canvas-title-contract.mjs';

export const CANVAS_TITLE_NODE_PATH = '/api/workbench/titles/node';
export const CANVAS_TITLE_CANVAS_PATH = '/api/workbench/titles/canvas';
export const CANVAS_TITLE_FRAME_PATH = '/api/workbench/titles/frame';

export type TitleCallStatus = 'renamed' | 'kept' | 'locked' | 'fallback' | 'error';

export interface TitleModelOverride {
  provider: string;
  model: string;
}

export interface TitleUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface NodeTitleRequest {
  question: string;
  responseExcerpt?: string;
  evidenceExcerpt?: string;
  canvasTitle?: string;
  replayBaseTitle?: string;
  premiseDiff?: string;
  existingSiblingTitles?: string[];
  languageHint?: TitleLanguage;
  titleLocked?: boolean;
  currentTitle?: string;
  modelOverride?: TitleModelOverride | null;
}

export interface NodeTitleResponse {
  ok: true;
  status: TitleCallStatus;
  title: string;
  source: TitleSource;
  reason: string;
  language?: TitleLanguage;
  model?: string;
  usage?: TitleUsage;
  durationMs: number;
}

export interface CanvasNodeSummaryItem {
  title?: string;
  question?: string;
  summary?: string;
  kind?: string;
  isRoot?: boolean;
  isWorkItem?: boolean;
}

export interface CanvasTitleRequest {
  currentTitle?: string;
  nodesSummary: CanvasNodeSummaryItem[];
  workspaceName?: string;
  importedSessionTitle?: string;
  conflictingTitles?: string[];
  languageHint?: TitleLanguage;
  titleLocked?: boolean;
  modelOverride?: TitleModelOverride | null;
}

export interface CanvasTitleResponse {
  ok: true;
  status: TitleCallStatus;
  action: 'keep' | 'rename';
  title: string;
  source: TitleSource;
  reason: string;
  retriedConflict?: boolean;
  language?: TitleLanguage;
  model?: string;
  usage?: TitleUsage;
  durationMs: number;
}

export interface FrameTitleRequest {
  nodeTitles: string[];
  canvasTitle?: string;
  currentTitle?: string;
  languageHint?: TitleLanguage;
  modelOverride?: TitleModelOverride | null;
}

export interface FrameTitleResponse {
  ok: true;
  status: TitleCallStatus;
  title: string;
  source: TitleSource;
  reason: string;
  language?: TitleLanguage;
  model?: string;
  usage?: TitleUsage;
  durationMs: number;
}

export type TitleFetcher = (input: string, init?: RequestInit) => Promise<Response>;

export interface CanvasTitleClientOptions {
  fetcher?: TitleFetcher;
  baseUrl?: string;
  timeoutMs?: number;
}

export interface CanvasTitleClient {
  requestNodeTitle: (payload: NodeTitleRequest, signal?: AbortSignal) => Promise<NodeTitleResponse | null>;
  requestCanvasTitle: (payload: CanvasTitleRequest, signal?: AbortSignal) => Promise<CanvasTitleResponse | null>;
  requestFrameTitle: (payload: FrameTitleRequest, signal?: AbortSignal) => Promise<FrameTitleResponse | null>;
}

const DEFAULT_CLIENT_TIMEOUT_MS = 20_000;
const VALID_STATUSES = new Set<TitleCallStatus>(['renamed', 'kept', 'locked', 'fallback', 'error']);
const VALID_SOURCES = new Set<TitleSource>(['fallback', 'auto', 'user']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonNegativeInt(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.floor(num);
}

function parseUsage(raw: unknown): TitleUsage | undefined {
  if (!isPlainRecord(raw)) return undefined;
  return {
    inputTokens: nonNegativeInt(raw.inputTokens),
    outputTokens: nonNegativeInt(raw.outputTokens),
  };
}

function parseLanguage(raw: unknown): TitleLanguage | undefined {
  return raw === 'zh' || raw === 'en' ? raw : undefined;
}

function parseStatus(raw: unknown): TitleCallStatus | null {
  return typeof raw === 'string' && VALID_STATUSES.has(raw as TitleCallStatus)
    ? (raw as TitleCallStatus)
    : null;
}

function parseSource(raw: unknown): TitleSource | null {
  return typeof raw === 'string' && VALID_SOURCES.has(raw as TitleSource)
    ? (raw as TitleSource)
    : null;
}

function resolveEndpointUrl(path: string, baseUrl?: string): string {
  if (typeof baseUrl === 'string' && baseUrl.trim() !== '') {
    try {
      return new URL(path, baseUrl).toString();
    } catch {
      return path;
    }
  }
  if (typeof window !== 'undefined' && typeof window.location?.origin === 'string' && window.location.origin !== 'null') {
    try {
      return new URL(path, window.location.origin).toString();
    } catch {
      return path;
    }
  }
  return path;
}

function stripEmptyModelOverride<T extends { modelOverride?: TitleModelOverride | null }>(payload: T): Record<string, unknown> {
  const record: Record<string, unknown> = { ...payload };
  if (!payload.modelOverride || !payload.modelOverride.provider.trim() || !payload.modelOverride.model.trim()) {
    delete record.modelOverride;
  } else {
    record.modelOverride = {
      provider: payload.modelOverride.provider.trim(),
      model: payload.modelOverride.model.trim(),
    };
  }
  return record;
}

function parseNodeOrFrameResponse(raw: unknown): NodeTitleResponse | null {
  if (!isPlainRecord(raw) || raw.ok !== true) return null;
  const status = parseStatus(raw.status);
  const source = parseSource(raw.source);
  if (!status || !source || typeof raw.title !== 'string') return null;
  const language = parseLanguage(raw.language);
  const usage = parseUsage(raw.usage);
  return {
    ok: true,
    status,
    title: raw.title,
    source,
    reason: typeof raw.reason === 'string' ? raw.reason : 'unknown',
    ...(language ? { language } : {}),
    ...(typeof raw.model === 'string' && raw.model.trim() !== '' ? { model: raw.model.trim() } : {}),
    ...(usage ? { usage } : {}),
    durationMs: nonNegativeInt(raw.durationMs),
  };
}

function parseCanvasResponse(raw: unknown): CanvasTitleResponse | null {
  if (!isPlainRecord(raw) || raw.ok !== true) return null;
  const status = parseStatus(raw.status);
  const source = parseSource(raw.source);
  const action = raw.action === 'keep' || raw.action === 'rename' ? raw.action : null;
  if (!status || !source || !action || typeof raw.title !== 'string') return null;
  const language = parseLanguage(raw.language);
  const usage = parseUsage(raw.usage);
  return {
    ok: true,
    status,
    action,
    title: raw.title,
    source,
    reason: typeof raw.reason === 'string' ? raw.reason : 'unknown',
    ...(typeof raw.retriedConflict === 'boolean' ? { retriedConflict: raw.retriedConflict } : {}),
    ...(language ? { language } : {}),
    ...(typeof raw.model === 'string' && raw.model.trim() !== '' ? { model: raw.model.trim() } : {}),
    ...(usage ? { usage } : {}),
    durationMs: nonNegativeInt(raw.durationMs),
  };
}

export function createCanvasTitleClient(options: CanvasTitleClientOptions = {}): CanvasTitleClient {
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0
    ? options.timeoutMs
    : DEFAULT_CLIENT_TIMEOUT_MS;

  const resolveFetcher = (): TitleFetcher | null => {
    if (typeof options.fetcher === 'function') return options.fetcher;
    if (typeof globalThis.fetch === 'function') {
      return (input, init) => globalThis.fetch(input, init);
    }
    return null;
  };

  async function runFetch(
    path: string,
    init: RequestInit,
    parentSignal?: AbortSignal,
  ): Promise<{ ok: true; response: Response } | { ok: false; offline: boolean; error: string }> {
    const fetcher = resolveFetcher();
    if (!fetcher) {
      return { ok: false, offline: true, error: '当前运行环境不支持网络请求' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onParentAbort = () => controller.abort();
    if (parentSignal) {
      if (parentSignal.aborted) {
        clearTimeout(timer);
        return { ok: false, offline: false, error: '请求已取消' };
      }
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
    try {
      const url = resolveEndpointUrl(path, options.baseUrl);
      const response = await fetcher(url, {
        credentials: 'same-origin',
        cache: 'no-store',
        ...init,
        signal: controller.signal,
      });
      return { ok: true, response };
    } catch (caught) {
      const msg = caught instanceof Error ? caught.message : String(caught);
      return { ok: false, offline: true, error: msg || '网络请求失败' };
    } finally {
      clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    }
  }

  async function postJson(
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown | null> {
    const fetched = await runFetch(
      path,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      signal,
    );
    if (!fetched.ok || !fetched.response.ok) return null;
    try {
      return await fetched.response.json();
    } catch {
      return null;
    }
  }

  return {
    async requestNodeTitle(payload, signal) {
      const raw = await postJson(CANVAS_TITLE_NODE_PATH, stripEmptyModelOverride(payload), signal);
      return parseNodeOrFrameResponse(raw);
    },
    async requestCanvasTitle(payload, signal) {
      const raw = await postJson(CANVAS_TITLE_CANVAS_PATH, stripEmptyModelOverride(payload), signal);
      return parseCanvasResponse(raw);
    },
    async requestFrameTitle(payload, signal) {
      const raw = await postJson(CANVAS_TITLE_FRAME_PATH, stripEmptyModelOverride(payload), signal);
      return parseNodeOrFrameResponse(raw);
    },
  };
}

export const defaultCanvasTitleClient: CanvasTitleClient = createCanvasTitleClient();
