/**
 * Incremental session event stream route (`GET /thoughtdag/api/sessions/:sessionId/events?since=<seq>`).
 *
 * Replaces full-log polling with incremental seq-cursor reads and optional SSE push,
 * while computing Smart Zone context token usage from session events.
 */
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs'

const SMART_ZONE_MAX_TOKENS = 170_000

export function computeSmartZoneStatus(tokens, maxSmartZone = SMART_ZONE_MAX_TOKENS) {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0) return 'normal'
  if (tokens >= 150_000) return 'over'
  if (tokens >= 120_000 || (maxSmartZone > 0 && tokens / maxSmartZone >= 0.7)) return 'warn'
  return 'normal'
}

function readUsageTokensFromEvent(event) {
  const data = event?.data
  if (!data || typeof data !== 'object') return null
  const usage = data.usage && typeof data.usage === 'object'
    ? data.usage
    : data.message?.usage && typeof data.message.usage === 'object'
      ? data.message.usage
      : null
  if (!usage) {
    if (typeof data.contextTokens === 'number' && Number.isFinite(data.contextTokens)) {
      return data.contextTokens
    }
    return null
  }
  if (typeof usage.total_tokens === 'number' && Number.isFinite(usage.total_tokens)) {
    return usage.total_tokens
  }
  if (typeof usage.totalTokens === 'number' && Number.isFinite(usage.totalTokens)) {
    return usage.totalTokens
  }
  const input = typeof usage.input_tokens === 'number'
    ? usage.input_tokens
    : (typeof usage.inputTokens === 'number' ? usage.inputTokens : 0)
  const output = typeof usage.output_tokens === 'number'
    ? usage.output_tokens
    : (typeof usage.outputTokens === 'number' ? usage.outputTokens : 0)
  const cacheRead = typeof usage.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : 0
  const sum = input + output + cacheRead
  return sum > 0 ? sum : null
}

export function extractLatestSessionTokens(events) {
  let latest = 0
  for (const event of Array.isArray(events) ? events : []) {
    const tokens = readUsageTokensFromEvent(event)
    if (tokens !== null && tokens > 0) {
      latest = tokens
    }
  }
  return latest
}

function resolveSession(ctx, sessionId) {
  const sessions = safeService(ctx, 'sessions')
  if (!sessions) return null
  if (typeof sessions.get === 'function') {
    const direct = sessions.get(sessionId)
    if (direct) return direct
  }
  if (typeof sessions.sessionOf === 'function') {
    const found = sessions.sessionOf(sessionId)
    if (found) return found
  }
  return null
}

function snapshotSessionEvents(session) {
  if (!session) return []
  if (typeof session.snapshotEvents === 'function') return session.snapshotEvents()
  return Array.isArray(session.events) ? session.events : []
}

function buildSessionHeader(session) {
  const header = session.header ?? {}
  const hdr = { type: 'session', version: 0, id: session.id }
  if (header.createdAt !== undefined) hdr.createdAt = header.createdAt
  if (header.meta?.cwd !== undefined) hdr.cwd = header.meta.cwd
  if (header.parentSession !== undefined) hdr.parentSession = header.parentSession
  if (typeof session.inheritedEventCount === 'number' && session.inheritedEventCount > 0) {
    hdr.seedLength = session.inheritedEventCount
  }
  return hdr
}

export function createSessionStreamHandler(ctx, config = {}) {
  const prefix = (config.mountPrefix ?? '/thoughtdag').replace(/\/+$/, '') + '/api/session-events'
  const trusted = trustedHostSet(config.trustedHosts)

  return async function handleSessionStream(req, res) {
    try {
      fence(req, trusted, { allowedMethods: ['GET'] })
      const url = new URL(req.url ?? '', 'http://localhost')
      const subpath = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : url.pathname
      const match = /^\/([^/]+?)(?:\/events)?$/.exec(subpath)
      if (!match) fail(404, '未找到会话增量事件接口')

      const sessionId = decodeURIComponent(match[1])
      if (!sessionId || /[\0/\\]/.test(sessionId)) fail(400, '无效的 sessionId')

      const rawSince = url.searchParams.get('since')
      const since = rawSince === null || rawSince === '' ? 0 : Number(rawSince)
      if (!Number.isFinite(since) || since < 0) fail(400, '无效的 since 游标')

      const session = resolveSession(ctx, sessionId)
      if (!session) fail(404, `未找到活跃会话：${sessionId}`)

      const wantSse = url.searchParams.get('stream') === '1'
        || String(req.headers?.accept ?? '').includes('text/event-stream')

      const readSlice = (cursor) => {
        const all = snapshotSessionEvents(session)
        const events = all.filter((ev) => typeof ev?.seq === 'number' && ev.seq > cursor)
        const nextSeq = events.length > 0 ? events[events.length - 1].seq : cursor
        const totalTokens = extractLatestSessionTokens(all)
        return {
          sessionId,
          header: cursor === 0 ? buildSessionHeader(session) : undefined,
          events,
          nextSeq,
          totalTokens,
          smartZone: computeSmartZoneStatus(totalTokens),
          live: true,
        }
      }

      if (!wantSse) {
        return send(res, 200, readSlice(since))
      }

      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })

      let cursor = since
      const pushDelta = () => {
        const slice = readSlice(cursor)
        if (slice.events.length > 0 || cursor === since) {
          cursor = slice.nextSeq
          res.write(`data: ${JSON.stringify({ type: 'events', ...slice })}\n\n`)
        }
      }

      pushDelta()
      const unsubscribe = typeof session.subscribe === 'function' ? session.subscribe(pushDelta) : null
      const pollFallback = unsubscribe ? null : setInterval(pushDelta, 350)
      pollFallback?.unref?.()
      const keepAlive = setInterval(() => {
        try { res.write(': keepalive\n\n') } catch { /* closed */ }
      }, 25_000)
      keepAlive.unref?.()

      req.on?.('close', () => {
        clearInterval(keepAlive)
        if (pollFallback) clearInterval(pollFallback)
        if (typeof unsubscribe === 'function') unsubscribe()
      })
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(res, error.status, { error: error.message }, error.headers)
      }
      return send(res, 500, { error: '读取会话增量事件失败' })
    }
  }
}

export function registerSessionStreamRoutes(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {}
  }
  const prefix = (config.mountPrefix ?? '/thoughtdag').replace(/\/+$/, '') + '/api/session-events'
  const handler = createSessionStreamHandler(ctx, config)
  const mount = () => webServer.register({ kind: 'prefix', path: prefix, handler })
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'workbench incremental session event stream')
  }
  return mount()
}
