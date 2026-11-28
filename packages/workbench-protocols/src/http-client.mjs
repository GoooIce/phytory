/**
 * Generic read-only HTTP client for workbench protocol tools.
 *
 * Every tool shares the same GET + timeout + JSON-error path; tool-specific
 * trimming lives with the tool definition, not here.
 */

export class ApiError extends Error {
  constructor(message, { status, code } = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

export function buildUrl(baseUrl, path, params = {}) {
  if (typeof baseUrl !== 'string' || baseUrl.trim() === '') {
    throw new ApiError('baseUrl is required')
  }
  const root = baseUrl.trim().replace(/\/+$/, '')
  let url
  try {
    url = new URL(`${root}${path.startsWith('/') ? path : `/${path}`}`)
  } catch {
    throw new ApiError(`baseUrl is not a valid URL: ${baseUrl}`)
  }
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) {
      url.searchParams.set(key, String(value))
    }
  }
  return url
}

export function timeoutError(toolName, timeoutMs) {
  return new ApiError(`${toolName} timed out after ${timeoutMs}ms`)
}

export function requestSignalFor(timeoutMs, signal) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  return {
    timeoutSignal,
    signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
  }
}

export async function getJson(
  baseUrl,
  path,
  params = {},
  {
    fetchImpl = globalThis.fetch,
    timeoutMs = 15000,
    signal,
    toolName = 'workbench tool',
  } = {},
) {
  if (typeof fetchImpl !== 'function') {
    throw new ApiError('fetch is unavailable')
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new ApiError('timeoutMs must be a positive number')
  }
  const url = buildUrl(baseUrl, path, params)
  const { timeoutSignal, signal: requestSignal } = requestSignalFor(timeoutMs, signal)

  let response
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: requestSignal,
    })
  } catch (error) {
    if (timeoutSignal.aborted) throw timeoutError(toolName, timeoutMs)
    if (signal?.aborted) throw new ApiError(`${toolName} was aborted`)
    throw new ApiError(`${toolName} request failed: ${error?.message ?? error}`)
  }

  let text
  try {
    text = await response.text()
  } catch (error) {
    if (timeoutSignal.aborted) throw timeoutError(toolName, timeoutMs)
    throw new ApiError(`${toolName} response failed: ${error?.message ?? error}`)
  }

  if (!response.ok) {
    let code
    try {
      const detail = JSON.parse(text)?.detail
      if (typeof detail?.code === 'string') code = detail.code
    } catch { /* An HTTP error may have a non-JSON body. */ }
    throw new ApiError(`${toolName} HTTP ${response.status}: ${text.slice(0, 500)}`, {
      status: response.status,
      code,
    })
  }

  try {
    return JSON.parse(text)
  } catch {
    throw new ApiError(`${toolName} returned invalid JSON`)
  }
}
