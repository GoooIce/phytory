/**
 * Shared same-origin Host JSON Transport seam for Phytory host HTTP routes.
 *
 * Centralizes `credentials: 'same-origin'`, `cache: 'no-store'`, JSON content-type
 * negotiation, safe JSON error parsing, unified `HostApiError` (`{ status, code, details }`),
 * domain-specific error mapping (e.g. conflict guards), and an injectable in-memory test
 * transport adapter (`createMemoryHostJsonTransport`) so callers and tests never duplicate
 * `fetch` wrappers or monkey-patch `globalThis.fetch`.
 */

export class HostApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    message: string,
    code?: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'HostApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface HostJsonErrorContext {
  url: string;
  method: string;
  status: number;
  message: string;
  code?: string;
  payload: Record<string, unknown> | null;
}

export type HostJsonErrorMapper = (context: HostJsonErrorContext) => Error | null | undefined;

export interface HostJsonRequestOptions extends Omit<RequestInit, 'body' | 'headers'> {
  /** JSON-serializable payload automatically encoded with `content-type: application/json`. */
  json?: unknown;
  /** Raw request body when caller already serialized it. */
  body?: BodyInit | null;
  headers?: HeadersInit;
  /** Fallback prefix when an error response omits `payload.error` (default: `'请求失败'`). */
  fallbackErrorPrefix?: string;
  /** Optional domain-specific error mapper evaluated before throwing `HostApiError`. */
  mapError?: HostJsonErrorMapper;
}

export interface HostJsonTransport {
  requestJson<T>(url: string, options?: HostJsonRequestOptions): Promise<T>;
}

export interface HostTransportOption {
  transport?: HostJsonTransport;
}

export type HostFetchImpl = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface CreateHostJsonTransportOptions {
  fetchImpl?: HostFetchImpl;
  defaultCredentials?: RequestCredentials;
  defaultCache?: RequestCache;
  defaultErrorPrefix?: string;
  mapError?: HostJsonErrorMapper;
}

function normalizeHeaders(headersInit?: HeadersInit): Record<string, string> {
  const result: Record<string, string> = {};
  if (!headersInit) return result;
  if (headersInit instanceof Headers) {
    headersInit.forEach((value, key) => {
      result[key] = value;
    });
    return result;
  }
  if (Array.isArray(headersInit)) {
    for (const [key, value] of headersInit) {
      result[key] = value;
    }
    return result;
  }
  for (const [key, value] of Object.entries(headersInit)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

export function createHostJsonTransport(
  options?: CreateHostJsonTransportOptions,
): HostJsonTransport {
  const defaultCredentials = options?.defaultCredentials ?? 'same-origin';
  const defaultCache = options?.defaultCache ?? 'no-store';
  const transportErrorPrefix = options?.defaultErrorPrefix ?? '请求失败';
  const transportErrorMapper = options?.mapError;

  return {
    async requestJson<T>(url: string, requestOptions?: HostJsonRequestOptions): Promise<T> {
      const fetchFn = options?.fetchImpl ?? globalThis.fetch;
      const {
        json,
        body,
        headers: headersInit,
        fallbackErrorPrefix,
        mapError,
        ...restInit
      } = requestOptions ?? {};

      const serializedBody = json !== undefined ? JSON.stringify(json) : body;
      const hasBody = serializedBody !== undefined && serializedBody !== null;
      const extraHeaders = normalizeHeaders(headersInit);
      const hasContentType = Object.keys(extraHeaders).some(
        (key) => key.toLowerCase() === 'content-type',
      );
      const headers: Record<string, string> = {
        ...(hasBody && !hasContentType ? { 'content-type': 'application/json' } : {}),
        ...extraHeaders,
      };

      const init: RequestInit = {
        credentials: defaultCredentials,
        cache: defaultCache,
        ...restInit,
        ...(serializedBody !== undefined ? { body: serializedBody } : {}),
        headers,
      };

      const response = await fetchFn(url, init);
      const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;

      if (!response.ok) {
        const prefix = fallbackErrorPrefix ?? transportErrorPrefix;
        const message = typeof payload?.error === 'string'
          ? payload.error
          : `${prefix}（HTTP ${response.status}）`;
        const code = typeof payload?.code === 'string' ? payload.code : undefined;
        const errorContext: HostJsonErrorContext = {
          url,
          method: (init.method ?? 'GET').toUpperCase(),
          status: response.status,
          message,
          code,
          payload,
        };
        const mapped = mapError?.(errorContext) ?? transportErrorMapper?.(errorContext);
        if (mapped) throw mapped;
        throw new HostApiError(response.status, message, code, payload ?? undefined);
      }

      return payload as T;
    },
  };
}

export const defaultHostJsonTransport: HostJsonTransport = createHostJsonTransport();

export function hostRequestJson<T>(
  url: string,
  options?: HostJsonRequestOptions & HostTransportOption,
): Promise<T> {
  const { transport, ...requestOptions } = options ?? {};
  return (transport ?? defaultHostJsonTransport).requestJson<T>(url, requestOptions);
}

// ── In-memory test transport adapter ────────────────────────────────────────

export interface MemoryHostRequest {
  url: string;
  pathname: string;
  searchParams: URLSearchParams;
  method: string;
  headers: Record<string, string>;
  rawBody: string | undefined;
  body: unknown;
  credentials: RequestCredentials | undefined;
  cache: RequestCache | undefined;
}

export interface MemoryHostResponse {
  status?: number;
  body?: unknown;
  /** Optional non-JSON raw response text (e.g. testing HTML 502 error fallbacks). */
  rawText?: string;
}

export type MemoryHostHandler = (
  request: MemoryHostRequest,
) => MemoryHostResponse | Promise<MemoryHostResponse>;

export type MemoryHostRoutes = Record<string, MemoryHostResponse | MemoryHostHandler>;

export interface MemoryHostJsonTransport extends HostJsonTransport {
  readonly requests: MemoryHostRequest[];
  clearRequests: () => void;
}

function resolveRouteHandler(
  routes: MemoryHostRoutes,
  request: MemoryHostRequest,
): MemoryHostResponse | MemoryHostHandler | undefined {
  return (
    routes[`${request.method} ${request.url}`]
    ?? routes[`${request.method} ${request.pathname}`]
    ?? routes[request.url]
    ?? routes[request.pathname]
  );
}

/**
 * Create an in-memory `HostJsonTransport` backed by `createHostJsonTransport` so tests
 * exercise the real same-origin/JSON/error-mapping pipeline without mutating `globalThis.fetch`.
 */
export function createMemoryHostJsonTransport(
  handlerOrRoutes: MemoryHostHandler | MemoryHostRoutes,
): MemoryHostJsonTransport {
  const requests: MemoryHostRequest[] = [];

  const dispatch: MemoryHostHandler = typeof handlerOrRoutes === 'function'
    ? handlerOrRoutes
    : async (request) => {
        const entry = resolveRouteHandler(handlerOrRoutes, request);
        if (!entry) {
          return {
            status: 404,
            body: {
              error: `Unmatched memory host route: ${request.method} ${request.url}`,
              code: 'UNMATCHED_TEST_ROUTE',
            },
          };
        }
        return typeof entry === 'function' ? entry(request) : entry;
      };

  const inner = createHostJsonTransport({
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
      const parsedUrl = new URL(url, 'http://localhost');
      const method = (init?.method ?? 'GET').toUpperCase();
      const rawBody = typeof init?.body === 'string' ? init.body : undefined;
      let parsedBody: unknown = rawBody;
      if (rawBody !== undefined) {
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          parsedBody = rawBody;
        }
      }

      const request: MemoryHostRequest = {
        url,
        pathname: parsedUrl.pathname,
        searchParams: parsedUrl.searchParams,
        method,
        headers: normalizeHeaders(init?.headers),
        rawBody,
        body: parsedBody,
        credentials: init?.credentials,
        cache: init?.cache,
      };
      requests.push(request);

      const res = await dispatch(request);
      const status = res.status ?? 200;
      if (status === 204 || status === 304) {
        return new Response(null, { status });
      }
      if (res.rawText !== undefined) {
        return new Response(res.rawText, {
          status,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        });
      }
      return new Response(res.body === undefined ? 'null' : JSON.stringify(res.body), {
        status,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    },
  });

  return {
    requestJson: inner.requestJson,
    requests,
    clearRequests() {
      requests.length = 0;
    },
  };
}
