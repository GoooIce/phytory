/** Bounded source observations; native tools own permission, task identity and persistence. */
import { isIP } from 'node:net'
import { lookup as dnsLookup } from 'node:dns/promises'
import { request as httpsRequest } from 'node:https'
import { createHash } from 'node:crypto'

class SourceError extends Error {
  constructor(code, message, httpStatus = null) { super(message); this.code = code; this.httpStatus = httpStatus }
}
const fail = (code, message, status) => { throw new SourceError(code, message, status) }
function publicIPv4(address) {
  if (typeof address !== 'string' || isIP(address) !== 4) return false
  const [a, b, c] = address.split('.').map(Number)
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99)))
    || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113))
}
function checkedAddresses(addresses) {
  if (!Array.isArray(addresses) || !addresses.length || !addresses.every(publicIPv4)) fail('blocked_destination', 'Only exclusively public IPv4 destinations are supported')
  return [...new Set(addresses)]
}
function checkedUrl(value, config) {
  if (typeof value !== 'string' || value.length > config.maxUrlChars || /[\u0000-\u0020\u007f\\]/u.test(value)) fail('invalid_url', 'Invalid source URL')
  let url
  try { url = new URL(value) } catch { fail('invalid_url', 'Invalid source URL') }
  if (url.protocol !== 'https:' || !config.allowedSchemes.includes(url.protocol) || !config.allowedPorts.includes(Number(url.port || 443)) || (url.port && url.port !== '443')) fail('invalid_url', 'Only public HTTPS on port 443 is supported')
  if ([...url.searchParams.keys()].some(key => /^(?:access_token|token|api[_-]?key|password|authorization|auth|cookie|signature|x-amz-.+)$/iu.test(key))) fail('blocked_destination', 'Authenticated source URLs are unsupported')
  if (url.username || url.password) fail('blocked_destination', 'URL credentials are forbidden')
  if (url.hostname.startsWith('[') || (isIP(url.hostname) && !publicIPv4(url.hostname)) || /(?:^|\.)(?:localhost|local|internal)$/iu.test(url.hostname)) fail('blocked_destination', 'Destination is not a supported public IPv4 host')
  url.hash = ''
  if (url.href.length > config.maxUrlChars) fail('invalid_url', 'Normalized source URL exceeds the limit')
  return url
}
function retrievalUrl(value, config) {
  const url = checkedUrl(value, config)
  if (url.hostname !== 'github.com') return url
  if (/%(?:2f|5c)/iu.test(value) || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$|[?#])/iu.test(value) || url.search) fail('invalid_url', 'Ambiguous GitHub source path')
  const parts = url.pathname.split('/').filter(Boolean)
  const [owner, repo] = parts
  if (!owner || !repo || ![owner, repo].every(part => /^[A-Za-z0-9_.-]+$/u.test(part) && part !== '.' && part !== '..')) fail('invalid_url', 'Invalid GitHub repository')
  if (parts.length === 2) return checkedUrl(`https://api.github.com/repos/${owner}/${repo}/readme`, config)
  if (parts[2] === 'blob' && parts.length >= 5) return checkedUrl(`https://raw.githubusercontent.com/${owner}/${repo}/${parts.slice(3).join('/')}`, config)
  fail('invalid_url', 'Only GitHub repository roots and explicit file URLs are supported')
}
function entities(value) {
  const names = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
  return value.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos|nbsp);/giu, (whole, key) => {
    if (key[0] !== '#') return names[key.toLowerCase()] ?? whole
    const code = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1))
    return (code >= 32 || [9, 10, 13].includes(code)) && code !== 127 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '\ufffd'
  })
}
/** Conservative inert tokenizer, not a browser visibility or article-completeness claim. */
function htmlText(html) {
  const lower = html.toLowerCase(), output = [], title = [], stack = []
  const raw = new Set(['script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'svg', 'math'])
  const voids = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
  let offset = 0
  while (offset < html.length) {
    if (html[offset] !== '<') {
      let end = html.indexOf('<', offset); if (end < 0) end = html.length
      if (!stack.at(-1)?.hidden) {
        const text = entities(html.slice(offset, end))
        output.push(text)
        if (stack.some(item => item.name === 'title')) title.push(text)
      }
      offset = end; continue
    }
    if (html.startsWith('<!--', offset)) {
      const end = html.indexOf('-->', offset + 4)
      if (end < 0) fail('extraction_error', 'Unterminated HTML comment')
      offset = end + 3; continue
    }
    let cursor = offset + 1, quote = null
    for (; cursor < html.length; cursor++) {
      const ch = html[cursor]
      if (quote) { if (ch === quote) quote = null }
      else if (ch === '"' || ch === "'") quote = ch
      else if (ch === '>') break
    }
    if (cursor === html.length) fail('extraction_error', 'Unterminated HTML tag')
    const token = html.slice(offset + 1, cursor), match = /^\s*(\/?)\s*([a-z][a-z0-9:-]*)/iu.exec(token)
    offset = cursor + 1
    if (!match) { if (!/^\s*!doctype\b/iu.test(token)) fail('extraction_error', 'Unsupported HTML markup'); continue }
    const name = match[2].toLowerCase(), closing = Boolean(match[1])
    if (closing) {
      let index = stack.length - 1
      while (index >= 0 && stack[index].name !== name) index--
      if (index >= 0) {
        const item = stack[index]
        if (!item.hidden && item.href) output.push(` (${item.href})`)
        stack.length = index
      }
      output.push('\n'); continue
    }
    if (raw.has(name) && !voids.has(name)) {
      let end = lower.indexOf(`</${name}`, offset)
      while (end >= 0 && !/[\s>]/u.test(lower[end + name.length + 2] ?? '')) end = lower.indexOf(`</${name}`, end + 1)
      if (end < 0) fail('extraction_error', 'Unterminated non-content HTML section')
      offset = end; continue
    }
    const attrs = new Map()
    const attrPattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu
    for (const item of token.slice(match[0].length).matchAll(attrPattern)) attrs.set(item[1].toLowerCase(), entities(item[2] ?? item[3] ?? item[4] ?? ''))
    const hidden = Boolean(stack.at(-1)?.hidden || raw.has(name) || attrs.has('hidden') || attrs.get('aria-hidden')?.toLowerCase() === 'true'
      || /(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))/iu.test(attrs.get('style') ?? ''))
    let href = name === 'a' ? attrs.get('href') : null
    if (href && (/[\u0000-\u0020<>\\]/u.test(href) || (/^[a-z][a-z0-9+.-]*:/iu.test(href) && !href.startsWith('https://')))) href = null
    if (!hidden && /^(?:p|div|h[1-6]|li|br|hr|tr|section|article|pre)$/u.test(name)) output.push('\n')
    if (!voids.has(name)) {
      if (stack.length >= 128) fail('extraction_error', 'HTML nesting limit exceeded')
      stack.push({ name, hidden, href })
    }
  }
  return { text: output.join('').replace(/[ \t]+/gu, ' ').replace(/\n[ \t]+/gu, '\n').replace(/\n{3,}/gu, '\n\n').trim(),
    title: title.join('').replace(/\s+/gu, ' ').trim().slice(0, 512).replace(/[\uD800-\uDBFF]$/u, '') || null }
}
function whileActive(value, signal, disposeLate) {
  const promise = Promise.resolve(value)
  promise.then(result => { if (signal.aborted && disposeLate) void Promise.resolve(disposeLate(result)).catch(() => {}) }, () => {})
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const aborted = () => { reject(signal.reason) }
    signal.addEventListener('abort', aborted, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted))
  })
}
/** Host code injection only; policy checks cannot be disabled by an adapter. */
export function createBuiltinSourceAdapters({ lookup = dnsLookup, request = httpsRequest, now = () => new Date(), proxyEnvironment = process.env } = {}) {
  const directOnly = () => {
    const env = typeof proxyEnvironment === 'function' ? proxyEnvironment() : proxyEnvironment
    if (!env || ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'].some(key => typeof env[key] === 'string' && env[key].trim()) || env.NODE_USE_ENV_PROXY === '1') fail('proxy_unavailable', 'Configured proxy cannot guarantee pinned public destinations')
  }
  return {
    now,
    async sha256(bytes) { return createHash('sha256').update(bytes).digest('hex') },
    async resolvePublicAddresses(hostname, signal) {
      directOnly(); signal.throwIfAborted()
      if (isIP(hostname)) return checkedAddresses([hostname])
      const results = await whileActive(lookup(hostname, { all: true, family: 4, order: 'verbatim' }), signal)
      signal.throwIfAborted()
      return checkedAddresses(results.map(value => value.address))
    },
    async requestPinned({ url: input, addresses, signal }) {
      directOnly(); signal.throwIfAborted()
      const url = checkedUrl(input, { maxUrlChars: 2048, allowedSchemes: ['https:'], allowedPorts: [443] })
      const pinned = checkedAddresses(addresses)
      if (isIP(url.hostname) && !pinned.includes(url.hostname)) fail('blocked_destination', 'Literal address differs from validated destination')
      return new Promise((resolve, reject) => {
        let req
        try {
          req = request(url, {
            method: 'GET', agent: false, family: 4, autoSelectFamily: false,
            servername: isIP(url.hostname) ? undefined : url.hostname, rejectUnauthorized: true,
            signal, maxHeaderSize: 8192,
            headers: { accept: url.hostname === 'api.github.com' ? 'application/vnd.github.raw+json' : 'text/plain, text/markdown, text/html, application/xhtml+xml',
              'accept-encoding': 'identity', 'user-agent': 'phytory-research-source/1' },
            lookup(_hostname, options, callback) {
              if (signal.aborted) return callback(new Error('Source capture aborted'))
              if (options.family === 6 || options.family === 'IPv6') return callback(new Error('IPv6 is unsupported'))
              callback(null, options.all ? pinned.map(address => ({ address, family: 4 })) : pinned[0], ...(options.all ? [] : [4]))
            },
          }, response => {
            if (signal.aborted) { response.destroy(); reject(signal.reason); return }
            resolve({ status: response.statusCode ?? 0, headers: response.headers,
              body: response, async close() { response.destroy(); req.destroy() } })
          })
          req.maxHeadersCount = 64
          req.once('error', reject)
          req.end()
        } catch (error) { req?.destroy(); reject(error) }
      })
    },
  }
}
const MIME_TYPES = new Set(['text/plain', 'text/markdown', 'text/x-markdown', 'text/html', 'application/xhtml+xml', 'application/vnd.github.raw+json', 'text/x-python', 'text/x-script.python', 'text/javascript', 'text/typescript', 'text/x-c', 'text/x-c++', 'text/csv'])
function readerConfig(value) {
  const caps = { maxUrlChars: 2048, maxRedirects: 3, maxBodyBytesPerResponse: 262144, maxTextUtf16Units: 24000, timeoutMs: 15000 }
  const allowed = ['policyVersion', 'extractorVersion', 'allowedSchemes', 'allowedPorts', 'allowedContentTypes', 'adapters', ...Object.keys(caps)]
  if (!value || typeof value !== 'object' || Object.keys(value).some(key => !allowed.includes(key))) throw new TypeError('Invalid source reader configuration')
  for (const [key, max] of Object.entries(caps)) {
    if (!Number.isSafeInteger(value[key]) || value[key] < (key === 'maxRedirects' ? 0 : 1) || value[key] > max) throw new TypeError(`Invalid source reader limit: ${key}`)
  }
  for (const key of ['policyVersion', 'extractorVersion']) if (typeof value[key] !== 'string' || !value[key].trim() || value[key].length > 128) throw new TypeError(`Invalid source reader ${key}`)
  for (const [key, predicate] of [['allowedSchemes', item => item === 'https:'], ['allowedPorts', item => item === 443], ['allowedContentTypes', item => MIME_TYPES.has(item)]]) {
    if (!Array.isArray(value[key]) || !value[key].length || !value[key].every(predicate)) throw new TypeError(`Invalid source reader ${key}`)
  }
  if (value.adapters && ['now', 'resolvePublicAddresses', 'requestPinned', 'sha256'].some(key => typeof value.adapters[key] !== 'function')) throw new TypeError('Invalid source reader adapters')
  return Object.freeze({ ...value, allowedSchemes: Object.freeze([...value.allowedSchemes]), allowedPorts: Object.freeze([...value.allowedPorts]), allowedContentTypes: Object.freeze([...value.allowedContentTypes]) })
}
export function createSourceReader(inputConfig) {
  const config = readerConfig(inputConfig)
  const adapters = config.adapters ?? createBuiltinSourceAdapters()
  return {
    async read({ sourceUrl, signal: callerSignal, budget }) {
      const deadline = new AbortController()
      const signal = AbortSignal.any([callerSignal, deadline.signal])
      let timer, expiresAt
      const checkDeadline = () => {
        signal.throwIfAborted()
        if (expiresAt !== undefined && performance.now() >= expiresAt) fail('timeout', 'Source capture deadline exceeded')
      }
      try {
        signal.throwIfAborted()
        const remainingMs = budget.remainingMs()
        if (!(remainingMs > 0)) fail('budget_exhausted', 'Shared task deadline exhausted')
        const duration = Math.min(config.timeoutMs, remainingMs)
        expiresAt = performance.now() + duration
        timer = setTimeout(() => deadline.abort(), duration)
        let url = retrievalUrl(sourceUrl, config)
        const redirects = []
        for (;;) {
          checkDeadline()
          if (budget.remainingMs() <= 0) fail('budget_exhausted', 'Shared task deadline exhausted')
          try { budget.reserveHttpRequest(url.href) } catch { fail('budget_exhausted', 'Shared HTTP request budget exhausted') }
          const addresses = checkedAddresses(await whileActive(adapters.resolvePublicAddresses(url.hostname, signal), signal))
          signal.throwIfAborted()
          const response = await whileActive(adapters.requestPinned({ url: url.href, addresses, signal }), signal, value => value.close())
          try {
            signal.throwIfAborted()
            if ([301, 302, 303, 307, 308].includes(response.status)) {
              if (redirects.length >= config.maxRedirects) fail('blocked_destination', 'Redirect limit exhausted', response.status)
              const location = response.headers.location
              if (!location) fail('read_error', 'Redirect has no Location', response.status)
              let target
              try { target = new URL(location, url).href } catch { fail('invalid_url', 'Invalid redirect target', response.status) }
              const next = checkedUrl(target, config)
              redirects.push({ from: url.href, to: next.href, status: response.status })
              url = next
              continue
            }
            if (response.status < 200 || response.status >= 300) fail('http_error', 'Publisher returned a non-success HTTP status', response.status)
            const contentType = response.headers['content-type'] ?? null
            if (typeof contentType !== 'string' || contentType.length > 256) fail('unsupported_type', 'Unsupported or oversized content type', response.status)
            const mime = (contentType ?? '').split(';', 1)[0].trim().toLowerCase()
            const githubRaw = mime === 'application/vnd.github.raw+json' && url.hostname === 'api.github.com' && /^\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/readme$/u.test(url.pathname)
            if (!config.allowedContentTypes.includes(mime) || !(mime.startsWith('text/') || mime === 'application/xhtml+xml' || githubRaw)) fail('unsupported_type', 'Unsupported source content type', response.status)
            const encoding = response.headers['content-encoding']
            if (encoding && encoding.trim().toLowerCase() !== 'identity') fail('unsupported_type', 'Compressed source bodies are unsupported', response.status)
            const charset = /;\s*charset\s*=\s*"?([^;"\s]+)/iu.exec(contentType)?.[1]?.toLowerCase() ?? 'utf-8'
            if (!['utf-8', 'utf8', 'us-ascii'].includes(charset)) fail('unsupported_type', 'Unsupported source charset', response.status)
            const chunks = []
            let retained = 0, bodyComplete = true
            const iterator = response.body[Symbol.asyncIterator]()
            for (;;) {
              const { value: chunk, done } = await whileActive(iterator.next(), signal)
              checkDeadline()
              if (done) break
              try { budget.consumeBodyBytes(chunk.length) } catch { fail('budget_exhausted', 'Shared body byte budget exhausted') }
              const remaining = config.maxBodyBytesPerResponse - retained
              chunks.push(chunk.subarray(0, remaining)); retained += Math.min(chunk.length, remaining)
              if (chunk.length > remaining) { bodyComplete = false; break }
            }
            const bytes = Buffer.concat(chunks)
            if (bytes.includes(0) || bytes.subarray(0, 5).toString() === '%PDF-') fail('unsupported_type', 'Binary or PDF content is unsupported', response.status)
            let decoded
            try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: !bodyComplete }).replace(/\r\n?/g, '\n') }
            catch { fail('extraction_error', 'Source bytes are not valid UTF-8', response.status) }
            if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(decoded) || decoded.trimStart().startsWith('%PDF-') || (charset === 'us-ascii' && bytes.some(byte => byte > 127))) fail('unsupported_type', 'Binary controls or mismatched charset are unsupported', response.status)
            const html = mime === 'text/html' || mime === 'application/xhtml+xml'
            const extracted = html ? htmlText(decoded) : { text: decoded, title: null }
            decoded = extracted.text.replace(/\r\n?/g, '\n')
            let text = decoded.slice(0, config.maxTextUtf16Units)
            if (/[\uD800-\uDBFF]$/u.test(text)) text = text.slice(0, -1)
            if (!text.trim()) fail('extraction_error', 'Source contains no readable text', response.status)
            const extractionComplete = bodyComplete && text.length === decoded.length
            const limitations = html ? ['HTML converted to inert text; rendered visibility and article completeness are not verified'] : []
            if (!bodyComplete) limitations.push('Body truncated at the byte limit; total remote size is unknown')
            if (text.length !== decoded.length) limitations.push('Normalized text truncated at the UTF-16 limit')
            checkDeadline()
            const rawBodySha256 = bodyComplete ? await whileActive(adapters.sha256(bytes), signal) : null
            checkDeadline()
            const textSha256 = await whileActive(adapters.sha256(Buffer.from(text)), signal)
            checkDeadline()
            if (budget.remainingMs() <= 0) fail('budget_exhausted', 'Shared task deadline exhausted')
            return { ok: true, snapshot: {
              kind: 'source-snapshot.v1', requestedUrl: sourceUrl, resolvedUrl: url.href,
              fetchedAt: adapters.now().toISOString(), httpStatus: response.status,
              contentType, charset, title: extracted.title,
              sourceVersion: null, redirects,
              capture: { bodyComplete, bytesRetained: bytes.length,
                rawBodySha256, extractionComplete,
                textSha256, extractor: config.extractorVersion, limitations }, text,
            } }
          } finally { await whileActive(response.close(), signal) }
        }
      } catch (error) {
        if (callerSignal.aborted) return { ok: false, failure: { code: 'cancelled', message: 'Source capture cancelled', httpStatus: null, retryable: false } }
        if (deadline.signal.aborted) return { ok: false, failure: { code: 'timeout', message: 'Source capture deadline exceeded', httpStatus: null, retryable: false } }
        const known = error instanceof SourceError
        return { ok: false, failure: { code: known ? error.code : 'read_error', message: known ? error.message : 'Source could not be read', httpStatus: known ? error.httpStatus : null, retryable: false } }
      } finally { clearTimeout(timer) }
    },
  }
}
