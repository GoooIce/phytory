/**
 * Typed HTTP client for host ADR-0015 Card Interactive View dual-driver routes
 * (`卡面交互视图`, Ticket #137, Part of #133).
 *
 * Calls:
 *   - GET  /api/workbench/card-view/models(?refresh=1)
 *   - POST /api/workbench/card-view/decide
 *   - GET  /api/workbench/card-view/audit(?limit=50)
 *
 * Uses `new URL(path, window.location.origin)` with `credentials: 'same-origin'`
 * and degrades gracefully on offline, timeout, non-2xx, or malformed responses
 * without throwing unhandled rejections.
 */
import {
  CARD_VIEW_MAX_BLOCKS,
  isValidCardViewDriver,
  isValidCardViewMode,
  isValidCardWidgetKind,
  type CardInteractiveViewSelectedBlock,
  type CardViewDecisionStrategy,
  type CardViewDriver,
  type CardViewMode,
  type CardViewTokenUsage,
  type CardWidgetKind,
} from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';

export const CARD_VIEW_MODELS_PATH = '/api/workbench/card-view/models';
export const CARD_VIEW_DECIDE_PATH = '/api/workbench/card-view/decide';
export const CARD_VIEW_AUDIT_PATH = '/api/workbench/card-view/audit';

export interface CardViewDecisionModelDescriptor {
  id: string;
  name: string;
  provider: string;
  isGroup: boolean;
  endpoints: string[];
}

export interface CardViewModelsSnapshot {
  ok: true;
  magpieConnected: boolean;
  magpieOrigin: string | null;
  decisionModels: CardViewDecisionModelDescriptor[];
  llmFallbackAvailable: boolean;
  discoveryError?: string;
}

export interface CardViewFallbackModelOverride {
  provider: string;
  model: string;
}

export interface CardViewDecideRequest {
  question?: string;
  response: string;
  strategy?: CardViewDecisionStrategy;
  decisionModel?: string;
  fallbackModelOverride?: CardViewFallbackModelOverride | null;
  customEndpoint?: string;
}

export type CardViewDecideStatus = 'upgraded' | 'kept_compact' | 'fallback';

export interface CardViewDecideResponse {
  ok: true;
  status: CardViewDecideStatus;
  mode: CardViewMode;
  driver: CardViewDriver;
  model: string | null;
  reason: string;
  responseFingerprint: string;
  selectedBlocks: CardInteractiveViewSelectedBlock[];
  upgradeProbability?: number;
  usage?: CardViewTokenUsage;
  durationMs: number;
}

export type CardViewAuditStatus = 'upgraded' | 'kept_compact' | 'fallback' | 'error';

export interface CardViewAuditEvent {
  timestamp: string;
  status: CardViewAuditStatus;
  driver: CardViewDriver;
  model: string | null;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  selectedWidgets: CardWidgetKind[];
  reason: string;
}

export interface CardViewAuditDriverCounts {
  decisions: number;
  systemone: number;
  llm: number;
  fallback: number;
}

export interface CardViewAuditSummary {
  ok: true;
  totalCalls: number;
  upgradedCount: number;
  keptCompactCount: number;
  fallbackCount: number;
  errorCount: number;
  driverCounts: CardViewAuditDriverCounts;
  avgDurationMs: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  recentEvents: CardViewAuditEvent[];
}

export type CardViewFetchResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; offline?: boolean; status?: number };

export type CardViewFetcher = (input: string, init?: RequestInit) => Promise<Response>;

export interface CardViewRequestOptions {
  signal?: AbortSignal;
  fetchImpl?: CardViewFetcher;
  baseUrl?: string;
  timeoutMs?: number;
}

export interface FetchCardViewModelsOptions extends CardViewRequestOptions {
  refresh?: boolean;
}

export interface FetchCardViewAuditOptions extends CardViewRequestOptions {
  limit?: number;
}

export interface CardInteractiveViewClient {
  fetchModels: (options?: FetchCardViewModelsOptions) => Promise<CardViewFetchResult<CardViewModelsSnapshot>>;
  requestDecision: (
    request: CardViewDecideRequest,
    options?: CardViewRequestOptions,
  ) => Promise<CardViewFetchResult<CardViewDecideResponse>>;
  fetchAudit: (options?: FetchCardViewAuditOptions) => Promise<CardViewFetchResult<CardViewAuditSummary>>;
}

const DEFAULT_DECIDE_TIMEOUT_MS = 20_000;
const DEFAULT_META_TIMEOUT_MS = 12_000;
const VALID_DECIDE_STATUSES = new Set<CardViewDecideStatus>(['upgraded', 'kept_compact', 'fallback']);
const VALID_AUDIT_STATUSES = new Set<CardViewAuditStatus>(['upgraded', 'kept_compact', 'fallback', 'error']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonNegativeInt(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.floor(num);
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

function resolveFetcher(fetchImpl?: CardViewFetcher): CardViewFetcher | null {
  if (typeof fetchImpl === 'function') return fetchImpl;
  if (typeof globalThis.fetch === 'function') {
    return (input, init) => globalThis.fetch(input, init);
  }
  return null;
}

async function runCardViewFetch(
  path: string,
  init: RequestInit,
  options: CardViewRequestOptions,
  defaultTimeoutMs: number,
): Promise<{ ok: true; response: Response } | { ok: false; offline: boolean; error: string }> {
  const fetcher = resolveFetcher(options.fetchImpl);
  if (!fetcher) {
    return { ok: false, offline: true, error: '当前运行环境不支持网络请求' };
  }
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0
    ? options.timeoutMs
    : defaultTimeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const parentSignal = options.signal;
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

function parseDecisionModelDescriptor(raw: unknown): CardViewDecisionModelDescriptor | null {
  if (!isPlainRecord(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;
  const name = typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : id;
  const provider = typeof raw.provider === 'string' && raw.provider.trim() !== '' ? raw.provider.trim() : 'magpie';
  const endpoints = Array.isArray(raw.endpoints)
    ? raw.endpoints.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '').map((entry) => entry.trim())
    : [];
  return {
    id,
    name,
    provider,
    isGroup: raw.isGroup === true,
    endpoints: endpoints.length > 0 ? endpoints : ['/v1/decisions'],
  };
}

function parseModelsSnapshot(raw: unknown): CardViewModelsSnapshot | null {
  if (!isPlainRecord(raw) || raw.ok !== true) return null;
  const decisionModels = Array.isArray(raw.decisionModels)
    ? raw.decisionModels
        .map(parseDecisionModelDescriptor)
        .filter((entry): entry is CardViewDecisionModelDescriptor => entry !== null)
    : [];
  const magpieOrigin = typeof raw.magpieOrigin === 'string' && raw.magpieOrigin.trim() !== ''
    ? raw.magpieOrigin.trim()
    : null;
  const discoveryError = typeof raw.discoveryError === 'string' && raw.discoveryError.trim() !== ''
    ? raw.discoveryError.trim()
    : undefined;
  return {
    ok: true,
    magpieConnected: raw.magpieConnected === true,
    magpieOrigin,
    decisionModels,
    llmFallbackAvailable: raw.llmFallbackAvailable === true,
    ...(discoveryError ? { discoveryError } : {}),
  };
}

function parseSelectedBlocks(raw: unknown): CardInteractiveViewSelectedBlock[] {
  if (!Array.isArray(raw)) return [];
  const out: CardInteractiveViewSelectedBlock[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    const blockId = typeof item.blockId === 'string' ? item.blockId.trim() : '';
    if (!blockId || seen.has(blockId) || !isValidCardWidgetKind(item.widgetKind)) continue;
    seen.add(blockId);
    out.push({ blockId, widgetKind: item.widgetKind });
    if (out.length >= CARD_VIEW_MAX_BLOCKS) break;
  }
  return out;
}

function parseUsage(raw: unknown): CardViewTokenUsage | undefined {
  if (!isPlainRecord(raw)) return undefined;
  return {
    inputTokens: nonNegativeInt(raw.inputTokens),
    outputTokens: nonNegativeInt(raw.outputTokens),
  };
}

function parseDecideResponse(raw: unknown): CardViewDecideResponse | null {
  if (!isPlainRecord(raw) || raw.ok !== true) return null;
  if (typeof raw.status !== 'string' || !VALID_DECIDE_STATUSES.has(raw.status as CardViewDecideStatus)) return null;
  if (!isValidCardViewMode(raw.mode)) return null;
  if (!isValidCardViewDriver(raw.driver)) return null;
  if (typeof raw.responseFingerprint !== 'string' || raw.responseFingerprint.trim() === '') return null;
  const usage = parseUsage(raw.usage);
  return {
    ok: true,
    status: raw.status as CardViewDecideStatus,
    mode: raw.mode,
    driver: raw.driver,
    model: typeof raw.model === 'string' && raw.model.trim() !== '' ? raw.model.trim() : null,
    reason: typeof raw.reason === 'string' && raw.reason.trim() !== '' ? raw.reason.trim() : 'unknown',
    responseFingerprint: raw.responseFingerprint.trim(),
    selectedBlocks: parseSelectedBlocks(raw.selectedBlocks),
    ...(typeof raw.upgradeProbability === 'number' && Number.isFinite(raw.upgradeProbability)
      ? { upgradeProbability: raw.upgradeProbability }
      : {}),
    ...(usage ? { usage } : {}),
    durationMs: nonNegativeInt(raw.durationMs),
  };
}

function parseAuditEvent(raw: unknown): CardViewAuditEvent | null {
  if (!isPlainRecord(raw)) return null;
  const status = typeof raw.status === 'string' && VALID_AUDIT_STATUSES.has(raw.status as CardViewAuditStatus)
    ? (raw.status as CardViewAuditStatus)
    : 'error';
  const driver: CardViewDriver = isValidCardViewDriver(raw.driver) ? raw.driver : 'fallback';
  const selectedWidgets = Array.isArray(raw.selectedWidgets)
    ? raw.selectedWidgets.filter((entry): entry is CardWidgetKind => isValidCardWidgetKind(entry)).slice(0, CARD_VIEW_MAX_BLOCKS)
    : [];
  return {
    timestamp: typeof raw.timestamp === 'string' ? raw.timestamp : '',
    status,
    driver,
    model: typeof raw.model === 'string' && raw.model.trim() !== '' ? raw.model.trim() : null,
    durationMs: nonNegativeInt(raw.durationMs),
    inputTokens: nonNegativeInt(raw.inputTokens),
    outputTokens: nonNegativeInt(raw.outputTokens),
    selectedWidgets,
    reason: typeof raw.reason === 'string' && raw.reason.trim() !== '' ? raw.reason.trim() : 'unknown',
  };
}

function parseAuditSummary(raw: unknown): CardViewAuditSummary | null {
  if (!isPlainRecord(raw) || raw.ok !== true) return null;
  const rawDrivers = isPlainRecord(raw.driverCounts) ? raw.driverCounts : {};
  const recentEvents = Array.isArray(raw.recentEvents)
    ? raw.recentEvents.map(parseAuditEvent).filter((entry): entry is CardViewAuditEvent => entry !== null)
    : [];
  return {
    ok: true,
    totalCalls: nonNegativeInt(raw.totalCalls),
    upgradedCount: nonNegativeInt(raw.upgradedCount),
    keptCompactCount: nonNegativeInt(raw.keptCompactCount),
    fallbackCount: nonNegativeInt(raw.fallbackCount),
    errorCount: nonNegativeInt(raw.errorCount),
    driverCounts: {
      decisions: nonNegativeInt(rawDrivers.decisions),
      systemone: nonNegativeInt(rawDrivers.systemone),
      llm: nonNegativeInt(rawDrivers.llm),
      fallback: nonNegativeInt(rawDrivers.fallback),
    },
    avgDurationMs: nonNegativeInt(raw.avgDurationMs),
    totalInputTokens: nonNegativeInt(raw.totalInputTokens),
    totalOutputTokens: nonNegativeInt(raw.totalOutputTokens),
    recentEvents,
  };
}

function serializeDecideBody(request: CardViewDecideRequest): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    question: typeof request.question === 'string' ? request.question : '',
    response: typeof request.response === 'string' ? request.response : '',
  };
  if (request.strategy) {
    payload.strategy = request.strategy;
  }
  const decisionModel = typeof request.decisionModel === 'string' ? request.decisionModel.trim() : '';
  if (decisionModel !== '') {
    payload.decisionModel = decisionModel;
  }
  if (
    request.fallbackModelOverride
    && request.fallbackModelOverride.provider.trim() !== ''
    && request.fallbackModelOverride.model.trim() !== ''
  ) {
    payload.fallbackModelOverride = {
      provider: request.fallbackModelOverride.provider.trim(),
      model: request.fallbackModelOverride.model.trim(),
    };
  }
  const customEndpoint = typeof request.customEndpoint === 'string' ? request.customEndpoint.trim() : '';
  if (customEndpoint !== '') {
    payload.customEndpoint = customEndpoint;
  }
  return payload;
}

export async function fetchCardViewModels(
  options: FetchCardViewModelsOptions = {},
): Promise<CardViewFetchResult<CardViewModelsSnapshot>> {
  const path = options.refresh === true
    ? `${CARD_VIEW_MODELS_PATH}?refresh=1`
    : CARD_VIEW_MODELS_PATH;
  const fetched = await runCardViewFetch(path, { method: 'GET' }, options, DEFAULT_META_TIMEOUT_MS);
  if (!fetched.ok) {
    return { ok: false, offline: fetched.offline, error: fetched.error };
  }
  if (!fetched.response.ok) {
    return {
      ok: false,
      offline: fetched.response.status === 404 || fetched.response.status === 502 || fetched.response.status === 503,
      status: fetched.response.status,
      error: `宿主决策模型探测返回 HTTP ${fetched.response.status}`,
    };
  }
  let raw: unknown;
  try {
    raw = await fetched.response.json();
  } catch {
    return { ok: false, offline: true, error: '宿主返回非 JSON 响应' };
  }
  const parsed = parseModelsSnapshot(raw);
  if (!parsed) {
    return { ok: false, offline: false, error: '决策模型探测结果格式无效' };
  }
  return { ok: true, data: parsed };
}

export async function requestCardViewDecision(
  request: CardViewDecideRequest,
  options: CardViewRequestOptions = {},
): Promise<CardViewFetchResult<CardViewDecideResponse>> {
  const fetched = await runCardViewFetch(
    CARD_VIEW_DECIDE_PATH,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(serializeDecideBody(request)),
    },
    options,
    DEFAULT_DECIDE_TIMEOUT_MS,
  );
  if (!fetched.ok) {
    return { ok: false, offline: fetched.offline, error: fetched.error };
  }
  if (!fetched.response.ok) {
    return {
      ok: false,
      offline: fetched.response.status === 404 || fetched.response.status === 502 || fetched.response.status === 503,
      status: fetched.response.status,
      error: `宿主卡面决策服务返回 HTTP ${fetched.response.status}`,
    };
  }
  let raw: unknown;
  try {
    raw = await fetched.response.json();
  } catch {
    return { ok: false, offline: true, error: '宿主返回非 JSON 响应' };
  }
  const parsed = parseDecideResponse(raw);
  if (!parsed) {
    return { ok: false, offline: false, error: '卡面决策响应格式无效' };
  }
  return { ok: true, data: parsed };
}

export async function fetchCardViewAudit(
  options: FetchCardViewAuditOptions = {},
): Promise<CardViewFetchResult<CardViewAuditSummary>> {
  const limit = typeof options.limit === 'number' && Number.isInteger(options.limit) && options.limit > 0
    ? Math.min(options.limit, 200)
    : 50;
  const fetched = await runCardViewFetch(
    `${CARD_VIEW_AUDIT_PATH}?limit=${limit}`,
    { method: 'GET' },
    options,
    DEFAULT_META_TIMEOUT_MS,
  );
  if (!fetched.ok) {
    return { ok: false, offline: fetched.offline, error: fetched.error };
  }
  if (!fetched.response.ok) {
    return {
      ok: false,
      offline: fetched.response.status === 404 || fetched.response.status === 502 || fetched.response.status === 503,
      status: fetched.response.status,
      error: `宿主卡面决策账本返回 HTTP ${fetched.response.status}`,
    };
  }
  let raw: unknown;
  try {
    raw = await fetched.response.json();
  } catch {
    return { ok: false, offline: true, error: '宿主返回非 JSON 响应' };
  }
  const parsed = parseAuditSummary(raw);
  if (!parsed) {
    return { ok: false, offline: false, error: '决策审计摘要格式无效' };
  }
  return { ok: true, data: parsed };
}

export function createCardInteractiveViewClient(
  baseOptions: CardViewRequestOptions = {},
): CardInteractiveViewClient {
  return {
    fetchModels: (options = {}) => fetchCardViewModels({ ...baseOptions, ...options }),
    requestDecision: (request, options = {}) => requestCardViewDecision(request, { ...baseOptions, ...options }),
    fetchAudit: (options = {}) => fetchCardViewAudit({ ...baseOptions, ...options }),
  };
}

export const defaultCardInteractiveViewClient: CardInteractiveViewClient = createCardInteractiveViewClient();
