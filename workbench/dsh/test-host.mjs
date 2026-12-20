/**
 * Shared in-memory HTTP route harness, workspace fixtures, mock LLM, mock fetch router,
 * and crypto test helpers for `workbench/dsh/*.test.mjs`.
 *
 * Intentionally NOT named `*.test.mjs` so `node --test workbench/dsh/*.test.mjs` does not
 * execute it as a test suite.
 */
import { execFileSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { initPhytoryWorkspace } from './phytory-store.mjs'

export const DEFAULT_TEST_HOST = '127.0.0.1:3080'
export const DEFAULT_TEST_ORIGIN = `http://${DEFAULT_TEST_HOST}`

const CLEAN_GIT_ENV_EXCLUDED_KEYS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_PREFIX',
]

const AES_KEY_CACHE = new Map()
const LIFO_CLEANUPS = new WeakMap()

/**
 * Register a cleanup callback on a `node:test` TestContext in deterministic LIFO
 * order across Node 22 (FIFO `t.after`) and Node 24+ (LIFO `t.after`), ensuring
 * later resources (hosts, SSE streams, watchers) always close before temp dirs are
 * removed and one cleanup error never prevents remaining cleanups from running.
 */
export function registerLifoAfter(t, fn) {
  if (!t || typeof t.after !== 'function' || typeof fn !== 'function') return
  let stack = LIFO_CLEANUPS.get(t)
  if (!stack) {
    stack = []
    LIFO_CLEANUPS.set(t, stack)
    t.after(async () => {
      let firstError = null
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        try {
          await stack[i]()
        } catch (err) {
          if (!firstError) firstError = err
        }
      }
      stack.length = 0
      if (firstError) throw firstError
    })
  }
  stack.push(fn)
}

function normalizeHeaders(headers = {}) {
  const out = {}
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (value === undefined) continue
    out[key.toLowerCase()] = value
  }
  return out
}

function serializeBody(body) {
  if (body === undefined || body === null) return []
  if (Buffer.isBuffer(body)) return [body]
  if (body instanceof Uint8Array) return [Buffer.from(body)]
  if (typeof body === 'string') return [Buffer.from(body, 'utf8')]
  return [Buffer.from(JSON.stringify(body), 'utf8')]
}

/**
 * Create a Node `IncomingMessage`-compatible in-memory request stream.
 */
export function makeNodeReq(method, url, body, headers = {}, options = {}) {
  const upperMethod = String(method || 'GET').toUpperCase()
  const host = options.host ?? DEFAULT_TEST_HOST
  const origin = options.origin ?? `http://${host}`
  const normalized = normalizeHeaders(headers)
  const hasExplicitOrigin = Object.hasOwn(headers ?? {}, 'origin') || Object.hasOwn(headers ?? {}, 'Origin')
  const omitOrigin = options.omitOrigin === true || (hasExplicitOrigin && normalized.origin === undefined)

  const finalHeaders = {
    host,
    ...(!omitOrigin && upperMethod !== 'GET' && upperMethod !== 'HEAD' ? { origin } : {}),
    ...(body !== undefined && typeof body !== 'string' && !Buffer.isBuffer(body) && !(body instanceof Uint8Array)
      ? { 'content-type': 'application/json' }
      : {}),
    ...normalized,
  }
  if (omitOrigin) delete finalHeaders.origin

  const req = Readable.from(serializeBody(body))
  req.method = upperMethod
  req.url = url
  req.headers = finalHeaders
  req.socket = { encrypted: false, ...(options.socket ?? {}) }
  return req
}

/**
 * Create a Web Fetch `Request` object for `create*FetchHandler` tests.
 */
export function makeFetchReq(method, path, body, headers = {}, origin = DEFAULT_TEST_ORIGIN) {
  const init = {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
  }
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body)
  }
  const url = /^https?:\/\//i.test(path) ? path : `${origin}${path}`
  return new Request(url, init)
}

function createBufferedResponseStub() {
  const chunks = []
  const headers = {}
  let status = 200
  let ended = false
  let headersSent = false

  const res = {
    get statusCode() {
      return status
    },
    set statusCode(code) {
      status = code
    },
    get headersSent() {
      return headersSent
    },
    get writableEnded() {
      return ended
    },
    setHeader(name, value) {
      headers[String(name).toLowerCase()] = value
    },
    getHeader(name) {
      return headers[String(name).toLowerCase()]
    },
    removeHeader(name) {
      delete headers[String(name).toLowerCase()]
    },
    writeHead(code, extraHeaders = {}) {
      status = code
      headersSent = true
      for (const [key, value] of Object.entries(extraHeaders ?? {})) {
        if (value !== undefined) headers[key.toLowerCase()] = value
      }
      return res
    },
    flushHeaders() {
      headersSent = true
    },
    write(chunk) {
      headersSent = true
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'))
      }
      return true
    },
    end(chunk) {
      headersSent = true
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'))
      }
      ended = true
      return res
    },
    toResult() {
      const rawBuffer = Buffer.concat(chunks)
      const text = rawBuffer.toString('utf8')
      let parsed = null
      if (text.trim()) {
        try {
          parsed = JSON.parse(text)
        } catch {
          parsed = null
        }
      }
      return {
        status,
        headers,
        rawBuffer,
        text,
        body: parsed,
        data: parsed,
        json: parsed,
      }
    },
  }

  return res
}

/**
 * Invoke a Node `(req, res)` HTTP route handler directly in memory (zero TCP sockets).
 *
 * Accepts either:
 *   - `invokeRoute(handler, req)` where `req` is a `makeNodeReq(...)` stream
 *   - `invokeRoute(handler, { method, url, path, body, headers, host, origin, omitOrigin })`
 *   - `invokeRoute(handler, method, url, body, headers)`
 */
export async function invokeRoute(handler, reqOrOptions, url, body, headers) {
  let req
  if (typeof reqOrOptions === 'string') {
    req = makeNodeReq(reqOrOptions, url, body, headers)
  } else if (reqOrOptions && typeof reqOrOptions.pipe === 'function') {
    req = reqOrOptions
  } else {
    const opts = reqOrOptions ?? {}
    req = makeNodeReq(
      opts.method ?? 'GET',
      opts.url ?? opts.path ?? '/',
      opts.body,
      opts.headers,
      { host: opts.host, origin: opts.origin, omitOrigin: opts.omitOrigin, socket: opts.socket },
    )
  }
  const res = createBufferedResponseStub()
  await handler(req, res)
  return res.toResult()
}

export const callNodeHandler = invokeRoute

/**
 * Create an in-memory HTTP host driving a `(req, res)` route handler directly without
 * binding any TCP ports. Also supports in-memory SSE streams via `openSse(path)`.
 */
export function createInMemoryHost(handler, options = {}) {
  const prefix = typeof options.prefix === 'string' ? options.prefix.replace(/\/+$/, '') : ''
  const host = options.host ?? DEFAULT_TEST_HOST
  const origin = options.origin ?? `http://${host}`
  const dispose = typeof options.dispose === 'function' ? options.dispose : null
  const openStreams = new Set()

  const buildUrl = (path) => {
    const rel = typeof path === 'string' ? path : '/'
    if (!prefix) return rel
    if (rel.startsWith(prefix)) return rel
    return `${prefix}${rel.startsWith('/') ? rel : `/${rel}`}`
  }

  const request = (path, reqOptions = {}) => {
    const method = reqOptions.method ?? 'GET'
    const req = makeNodeReq(method, buildUrl(path), reqOptions.body, reqOptions.headers, {
      host,
      origin,
      omitOrigin: reqOptions.omitOrigin,
      socket: reqOptions.socket,
    })
    return invokeRoute(handler, req)
  }

  const openSse = async (path, headers = {}) => {
    const req = makeNodeReq('GET', buildUrl(path), undefined, headers, { host, origin })
    const headersOut = {}
    let status = 200
    let buffer = ''
    let closed = false
    const waiters = []

    const wakeWaiters = () => {
      while (waiters.length > 0) {
        const next = waiters.shift()
        next()
      }
    }

    const res = {
      get statusCode() {
        return status
      },
      set statusCode(code) {
        status = code
      },
      setHeader(name, value) {
        headersOut[String(name).toLowerCase()] = value
      },
      getHeader(name) {
        return headersOut[String(name).toLowerCase()]
      },
      writeHead(code, extraHeaders = {}) {
        status = code
        for (const [key, value] of Object.entries(extraHeaders ?? {})) {
          if (value !== undefined) headersOut[key.toLowerCase()] = value
        }
        return res
      },
      flushHeaders() {},
      write(chunk) {
        if (closed) return false
        buffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
        wakeWaiters()
        return true
      },
      end(chunk) {
        if (chunk !== undefined && chunk !== null) {
          buffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
        }
        closed = true
        wakeWaiters()
        return res
      },
    }

    const close = () => {
      if (closed) return
      closed = true
      openStreams.delete(close)
      req.emit('close')
      wakeWaiters()
    }
    openStreams.add(close)

    await handler(req, res)

    const readNextEvent = async (timeoutMs = 4000) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const idx = buffer.indexOf('\n\n')
        if (idx >= 0) {
          const frame = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 2)
          const dataLine = frame.split('\n').find(line => line.startsWith('data: '))
          if (dataLine) return JSON.parse(dataLine.slice(6))
          continue
        }
        if (closed) throw new Error('SSE stream closed early')
        await new Promise((resolveWait, rejectWait) => {
          const remaining = Math.max(20, deadline - Date.now())
          const timer = setTimeout(() => {
            const pos = waiters.indexOf(onChunk)
            if (pos >= 0) waiters.splice(pos, 1)
            rejectWait(new Error('SSE timeout'))
          }, remaining)
          const onChunk = () => {
            clearTimeout(timer)
            resolveWait()
          }
          waiters.push(onChunk)
        })
      }
      throw new Error('SSE event deadline exceeded')
    }

    return {
      status,
      headers: headersOut,
      readNextEvent,
      close,
    }
  }

  return {
    baseUrl: origin,
    origin,
    host,
    handler,
    request,
    apiJson: request,
    reqJson(method, path, body, headers) {
      return request(path, { method, body, headers })
    },
    get(path, headers) {
      return request(path, { method: 'GET', headers })
    },
    post(path, body, headers) {
      return request(path, { method: 'POST', body, headers })
    },
    patch(path, body, headers) {
      return request(path, { method: 'PATCH', body, headers })
    },
    delete(path, body, headers) {
      return request(path, { method: 'DELETE', body, headers })
    },
    openSse,
    async close() {
      for (const closeStream of [...openStreams]) {
        closeStream()
      }
      if (dispose) await dispose()
    },
  }
}

/**
 * Convenience wrapper compatible with existing `apiJson(host, path, options)` call sites.
 */
export function apiJson(hostOrHandler, path, options = {}) {
  if (typeof hostOrHandler === 'function') {
    return invokeRoute(hostOrHandler, { path, ...options })
  }
  return hostOrHandler.request(path, options)
}

/**
 * Build a minimal Cordis-like `ctx` providing `workspaceRegistry` plus optional extra services.
 */
export function createWorkspaceCtx(workspaces, extraServices = {}) {
  const map = workspaces instanceof Map
    ? workspaces
    : Array.isArray(workspaces)
      ? new Map([[workspaces[0], { id: workspaces[0], path: workspaces[1], title: workspaces[2] ?? 'Test WS' }]])
      : new Map(Object.entries(workspaces ?? {}))

  const workspaceRegistry = {
    get: id => map.get(id),
    list: () => [...map.values()],
  }

  const services = { workspaceRegistry, ...extraServices }
  return {
    ...services,
    get(name) {
      return Object.hasOwn(services, name) ? services[name] : undefined
    },
  }
}

/**
 * Return a clean environment object for `git` subprocess calls inside temp repos,
 * stripping inherited `GIT_*` variables so host repo state cannot leak into tests.
 */
export function buildCleanGitEnv(extraEnv = {}) {
  const env = { ...process.env }
  for (const key of CLEAN_GIT_ENV_EXCLUDED_KEYS) {
    delete env[key]
  }
  return {
    ...env,
    GIT_AUTHOR_NAME: 'Phytory Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Phytory Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    ...extraEnv,
  }
}

/**
 * Initialize a clean Git repository in `dir` without polluting or reading ambient GIT_* vars.
 */
export function initCleanGitRepo(dir, { branch = 'main', commitMessage = null } = {}) {
  const env = buildCleanGitEnv()
  const initArgs = branch ? ['init', '-b', branch] : ['init']
  execFileSync('git', initArgs, { cwd: dir, stdio: 'ignore', env })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore', env })
  execFileSync('git', ['config', 'user.name', 'Phytory Test'], { cwd: dir, stdio: 'ignore', env })
  if (commitMessage) {
    execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore', env })
    execFileSync('git', ['commit', '-m', commitMessage], { cwd: dir, stdio: 'ignore', env })
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8', env }).trim()
  }
  return null
}

/**
 * Create a temporary workspace directory with optional Git & `.phytory/` initialization.
 *
 * Supports two forms:
 *   1. `const dir = await withTempWorkspace(t, { prefix, initGit, initPhytory, ... })`
 *      (registers automatic cleanup on `t.after`)
 *   2. `await withTempWorkspace({ prefix, initGit, initPhytory, ... }, async (dir) => { ... })`
 *      (cleans up in `finally`)
 */
export async function withTempWorkspace(tOrOptions, optionsOrFn = {}) {
  if (typeof optionsOrFn === 'function') {
    const opts = typeof tOrOptions === 'string' ? { prefix: tOrOptions } : (tOrOptions ?? {})
    const dir = await mkdtemp(join(tmpdir(), opts.prefix ?? 'phytory-test-'))
    try {
      if (opts.initGit) {
        initCleanGitRepo(dir, {
          branch: opts.gitBranch ?? 'main',
          commitMessage: opts.initialCommit ?? null,
        })
      }
      if (opts.initPhytory) {
        await initPhytoryWorkspace(dir)
      }
      return await optionsOrFn(dir)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  const t = tOrOptions
  const opts = typeof optionsOrFn === 'string' ? { prefix: optionsOrFn } : (optionsOrFn ?? {})
  const dir = await mkdtemp(join(tmpdir(), opts.prefix ?? 'phytory-test-'))
  if (t && typeof t.after === 'function') {
    registerLifoAfter(t, () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  }
  if (opts.initGit) {
    initCleanGitRepo(dir, {
      branch: opts.gitBranch ?? 'main',
      commitMessage: opts.initialCommit ?? null,
    })
  }
  if (opts.initPhytory) {
    await initPhytoryWorkspace(dir)
  }
  return dir
}

/**
 * Shared mock `ctx.llm` supporting `listProviders`, `listModels`, and `prepareCall` streaming.
 * Deduplicates the harness previously copied verbatim across `canvas-title.test.mjs` and
 * `dynamic-skill-mounting.test.mjs`.
 */
export function createMockLlm(responder, options = {}) {
  const calls = []
  const providers = options.providers ?? [{ id: 'deepseek', name: 'DeepSeek' }]
  const modelsByProvider = options.modelsByProvider ?? {
    deepseek: [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
    fast: [
      { provider: 'fast', id: 'mini-1', name: 'Mini 1' },
      { provider: 'fast', id: 'mini-router', name: 'Mini Router' },
    ],
  }
  const modelInfoByKey = options.modelInfoByKey ?? {}

  const llm = {
    listProviders() {
      return providers
    },
    async listModels(providerId) {
      return modelsByProvider[providerId] ?? []
    },
    async prepareCall(config, signal, configure) {
      const key = `${config.provider}/${config.model}`
      const modelInfo = modelInfoByKey[key] ?? {
        provider: config.provider,
        id: config.model,
        name: config.model,
        reasoning: {
          efforts: [
            { id: 'minimal', name: 'Minimal' },
            { id: 'low', name: 'Low' },
            { id: 'high', name: 'High' },
          ],
          defaultEffort: 'high',
        },
      }
      const { provider, model, ...controls } = config
      const configured = typeof configure === 'function'
        ? { ...configure({ ...controls }, modelInfo), provider, model }
        : { ...config }
      if (modelInfo.reasoning && configured.reasoningEffort === undefined && modelInfo.reasoning.defaultEffort) {
        configured.reasoningEffort = modelInfo.reasoning.defaultEffort
      }
      const callRecord = {
        prepareConfig: config,
        resolvedConfig: configured,
        modelInfo,
        options: null,
      }
      calls.push(callRecord)

      return {
        config: Object.freeze({ ...configured }),
        stream(streamOptions) {
          callRecord.options = streamOptions
          return (async function* () {
            const scripted = await responder(callRecord, calls.length - 1, signal)
            if (scripted && typeof scripted[Symbol.asyncIterator] === 'function') {
              for await (const chunk of scripted) yield chunk
              return
            }
            if (Array.isArray(scripted?.chunks)) {
              for (const chunk of scripted.chunks) yield chunk
              return
            }
            const text = typeof scripted === 'string' ? scripted : (scripted?.text ?? '')
            if (scripted?.reasoning) {
              yield { type: 'reasoning-delta', index: 0, text: scripted.reasoning }
            }
            if (text) {
              yield { type: 'text-delta', index: 1, text }
            }
            if (scripted?.usage) {
              yield { type: 'usage', usage: scripted.usage }
            }
            yield { type: 'finish', reason: scripted?.finish ?? { kind: 'stop' } }
          })()
        },
      }
    },
  }

  return { llm, calls }
}

/**
 * Proxy that throws immediately if any route accidentally touches `ctx.sessionTitle`.
 */
export function createPoisonSessionTitle() {
  return new Proxy({}, {
    get(_target, prop) {
      throw new Error(`ctx.sessionTitle must never be touched (accessed "${String(prop)}")`)
    },
  })
}

let mockOriginSeq = 0

/**
 * In-memory `fetch` mock with the same `(reqRecord, res)` interface as local HTTP test servers,
 * eliminating ephemeral TCP ports for Magpie / System One / sidecar HTTP tests.
 */
export function createMockJsonFetch(routeHandler, options = {}) {
  mockOriginSeq += 1
  const baseOrigin = options.baseOrigin ?? `http://127.0.0.1:${41000 + mockOriginSeq}`
  const requests = []

  const dispatch = async (input, init = {}) => {
    const urlStr = typeof input === 'string' ? input : (input instanceof URL ? input.toString() : input.url)
    const parsed = new URL(urlStr)
    const method = (init.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase()

    const headers = {}
    const rawHeaders = init.headers ?? (typeof input === 'object' && 'headers' in input ? input.headers : undefined)
    if (rawHeaders instanceof Headers) {
      for (const [k, v] of rawHeaders.entries()) headers[k.toLowerCase()] = v
    } else if (Array.isArray(rawHeaders)) {
      for (const [k, v] of rawHeaders) headers[String(k).toLowerCase()] = String(v)
    } else if (rawHeaders && typeof rawHeaders === 'object') {
      for (const [k, v] of Object.entries(rawHeaders)) {
        if (v !== undefined) headers[k.toLowerCase()] = String(v)
      }
    }

    let rawBody = ''
    if (typeof init.body === 'string') {
      rawBody = init.body
    } else if (Buffer.isBuffer(init.body) || init.body instanceof Uint8Array) {
      rawBody = Buffer.from(init.body).toString('utf8')
    }
    let jsonBody = null
    if (rawBody) {
      try {
        jsonBody = JSON.parse(rawBody)
      } catch {
        jsonBody = null
      }
    }

    const record = {
      method,
      url: `${parsed.pathname}${parsed.search}`,
      origin: parsed.origin,
      headers,
      rawBody,
      jsonBody,
      signal: init.signal,
    }
    requests.push(record)

    const res = createBufferedResponseStub()
    await routeHandler(record, res)
    const out = res.toResult()
    return new Response(out.rawBuffer, {
      status: out.status,
      headers: out.headers,
    })
  }

  return { baseOrigin, requests, fetch: dispatch }
}

/**
 * Combine multiple `createMockJsonFetch` instances into a single `fetch` routed by origin.
 */
export function combineMockJsonFetches(...mocks) {
  const byOrigin = new Map(mocks.map(m => [m.baseOrigin, m.fetch]))
  return async (input, init = {}) => {
    const urlStr = typeof input === 'string' ? input : (input instanceof URL ? input.toString() : input.url)
    const origin = new URL(urlStr).origin
    const target = byOrigin.get(origin)
    if (!target) {
      throw new TypeError(`Unexpected fetch origin in test: ${origin}`)
    }
    return target(input, init)
  }
}

/**
 * Wrap a mock Cordis `ctx` in a strict Proxy mirroring `@deepseek-ai/cordis`'s runtime
 * behavior: reading un-injected service properties (including `ctx.root` or missing
 * plugin services) throws `Error('cannot get property "<name>" without inject')`.
 * Use this in bridge unit tests so unguarded `ctx?.root?.foo` bugs fail in unit tests
 * instead of surfacing only in packaged builds.
 */
export function wrapStrictCordisCtx(baseCtx, { allowedKeys = [] } = {}) {
  const allowed = new Set([
    'on',
    'off',
    'once',
    'emit',
    'effect',
    'get',
    'inject',
    'provide',
    'set',
    'webServer',
    'connection',
    'logger',
    'then',
    ...Object.keys(baseCtx ?? {}),
    ...allowedKeys,
  ])
  return new Proxy(baseCtx, {
    get(target, prop, receiver) {
      if (typeof prop === 'symbol' || allowed.has(prop) || prop in Object.prototype) {
        return Reflect.get(target, prop, receiver)
      }
      throw new Error(`cannot get property "${String(prop)}" without inject`)
    },
  })
}

/**
 * Deterministic AES-256-GCM crypto adapter for `CredentialVault` tests.
 * Caches derived keys per `(passphrase, salt)` so repeated tests skip redundant scrypt work.
 */
export function makeTestCrypto(passphrase = 'wizard-test-passphrase', salt = 'phytory-wizard-salt') {
  const cacheKey = `${passphrase}\0${salt}`
  let key = AES_KEY_CACHE.get(cacheKey)
  if (!key) {
    key = scryptSync(passphrase, salt, 32)
    AES_KEY_CACHE.set(cacheKey, key)
  }
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
      const tag = cipher.getAuthTag()
      return Buffer.concat([iv, tag, encrypted])
    },
    decryptString: (buf) => {
      const iv = buf.subarray(0, 12)
      const tag = buf.subarray(12, 28)
      const data = buf.subarray(28)
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
    },
  }
}
