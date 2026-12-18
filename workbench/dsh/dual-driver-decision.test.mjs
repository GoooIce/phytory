import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import {
  MAGPIE_DECIDERS_HEADER,
  createDecisionBudget,
  createDualDriverDecisionClient,
  createLightweightLlmRunner,
  filterMagpieDecisionModels,
  guardLightweightLlmResponse,
  normalizeMagpieDecisionsUrl,
  normalizeMagpieModelsUrl,
  normalizeSystemOneUrl,
  normalizeUsage,
  parseModelOverride,
  parseStrictJsonObject,
  resolveDefaultRoute,
  selectLowestReasoningEffort,
  tryParseJsonObjectFromOutput,
  validateDecisionControlParams,
} from './dual-driver-decision.mjs'
import { createMockLlm } from './test-host.mjs'

async function startMockHttpServer(t, handler) {
  const requests = []
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8')
      let jsonBody = null
      if (rawBody) {
        try {
          jsonBody = JSON.parse(rawBody)
        } catch {
          jsonBody = null
        }
      }
      const record = {
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
        rawBody,
        jsonBody,
      }
      requests.push(record)
      Promise.resolve(handler(record, res, req)).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: String(err?.message || err) }))
        }
      })
    })
  })

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', rejectListen)
      resolveListen()
    })
  })

  const addr = server.address()
  const baseOrigin = `http://127.0.0.1:${addr.port}`
  t.after(async () => {
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections()
    }
    await new Promise(resolveClose => server.close(() => resolveClose()))
  })

  return { server, baseOrigin, requests }
}

function createSettingsWithMagpie(magpieProfile) {
  return {
    describe() {
      return [
        {
          ns: 'llm-pi-ai',
          revision: 1,
          value: {
            providers: magpieProfile ? { magpie: magpieProfile } : {},
          },
        },
      ]
    },
  }
}

function createCredentialsMap(entries = {}) {
  const resolvedRefs = []
  return {
    resolvedRefs,
    async resolve(ref) {
      resolvedRefs.push(ref)
      if (Object.hasOwn(entries, ref) && entries[ref] !== undefined) {
        return { value: entries[ref], source: 'file' }
      }
      return undefined
    },
  }
}

test('URL normalizers and filterMagpieDecisionModels handle safe /v1 variants and reject unsafe URLs', () => {
  assert.equal(normalizeMagpieModelsUrl('http://127.0.0.1:3425/v1'), 'http://127.0.0.1:3425/v1/models')
  assert.equal(normalizeMagpieModelsUrl('http://127.0.0.1:3425/'), 'http://127.0.0.1:3425/v1/models')
  assert.equal(normalizeMagpieModelsUrl('http://127.0.0.1:3425/gw/v1'), 'http://127.0.0.1:3425/gw/v1/models')
  assert.equal(normalizeMagpieDecisionsUrl('http://127.0.0.1:3425/v1'), 'http://127.0.0.1:3425/v1/decisions')
  assert.equal(normalizeMagpieDecisionsUrl('http://127.0.0.1:3425'), 'http://127.0.0.1:3425/v1/decisions')
  assert.equal(normalizeSystemOneUrl('http://127.0.0.1:8787'), 'http://127.0.0.1:8787/v1/systemone')
  assert.equal(normalizeSystemOneUrl('http://127.0.0.1:8787/v1'), 'http://127.0.0.1:8787/v1/systemone')

  assert.equal(normalizeMagpieModelsUrl('https://alice:secret@127.0.0.1:3425/v1'), null)
  assert.equal(normalizeMagpieDecisionsUrl('ftp://127.0.0.1:3425/v1'), null)
  assert.equal(normalizeSystemOneUrl('http://127.0.0.1:8787?token=secret'), null)
  assert.equal(normalizeSystemOneUrl('file:///etc/passwd'), null)

  const filtered = filterMagpieDecisionModels({
    data: [
      { id: 'chat-only', kind: 'chat', owned_by: 'openai' },
      {
        id: 'router-fast',
        kind: 'decision',
        name: 'Router Fast',
        provider: 'magpie',
        is_group: false,
        native_endpoints: ['/v1/decisions'],
        internal_secret: 'drop-me',
      },
      {
        id: 'deciders-auto',
        owned_by: 'magpie',
        is_group: true,
        native_endpoints: ['/v1/decisions'],
      },
    ],
  })
  assert.deepEqual(filtered, [
    {
      id: 'router-fast',
      name: 'Router Fast',
      provider: 'magpie',
      isGroup: false,
      endpoints: ['/v1/decisions'],
    },
    {
      id: 'deciders-auto',
      name: 'deciders-auto',
      provider: 'magpie',
      isGroup: true,
      endpoints: ['/v1/decisions'],
    },
  ])
})

test('Magpie primary driver discovers models with X-Magpie-Deciders, resolves write-only credentials, supports loopback fallback key, and posts /v1/decisions', async (t) => {
  const secretKey = 'sk-magpie-shared-canary-10293'
  let listVersion = 1

  const { baseOrigin, requests } = await startMockHttpServer(t, (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [
          { id: 'chat-model', kind: 'chat' },
          {
            id: listVersion === 1 ? 'decider-v1' : 'decider-v2',
            kind: 'decision',
            name: listVersion === 1 ? 'Decider V1' : 'Decider V2',
            native_endpoints: ['/v1/decisions'],
          },
        ],
      }))
      return
    }
    if (req.method === 'POST' && req.url === '/v1/decisions') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        answers: [{ name: 'pick', choice: 'route_alpha' }],
        usage: { input_tokens: 64, output_tokens: 6 },
      }))
      return
    }
    res.writeHead(404)
    res.end('{}')
  })

  const credentials = createCredentialsMap({ SHARED_MAGPIE_KEY: secretKey })
  const client = createDualDriverDecisionClient({
    settings: createSettingsWithMagpie({
      baseURL: `${baseOrigin}/v1`,
      apiKeyEnv: 'SHARED_MAGPIE_KEY',
      headers: {
        'X-Custom-Trace': 'ok',
        Authorization: 'Bearer forged-header-must-be-dropped',
      },
    }),
    credentials,
  })

  const models = await client.getModels()
  assert.equal(models.ok, true)
  assert.equal(models.magpieConnected, true)
  assert.equal(models.magpieOrigin, baseOrigin)
  assert.deepEqual(models.decisionModels.map(m => m.id), ['decider-v1'])
  assert.equal(requests.length, 1)
  assert.equal(requests[0].headers[MAGPIE_DECIDERS_HEADER.toLowerCase()], '1')
  assert.equal(requests[0].headers.authorization, `Bearer ${secretKey}`)
  assert.equal(requests[0].headers['x-custom-trace'], 'ok')
  assert.deepEqual(credentials.resolvedRefs, ['SHARED_MAGPIE_KEY'])
  assert.equal(JSON.stringify(models).includes(secretKey), false)

  // Cached discovery is reused during decide()
  const outcome = await client.decide({
    strategy: 'auto',
    decisions: {
      buildRequest: ({ model }) => ({
        model,
        input: JSON.stringify({ prompt: 'classify item' }),
        questions: [{ type: 'choice', name: 'pick', choices: [{ value: 'route_alpha', description: 'Alpha' }] }],
      }),
      validate: (json) => {
        const hit = Array.isArray(json?.answers) ? json.answers.find(a => a.name === 'pick') : null
        if (!hit || hit.choice !== 'route_alpha') {
          return { ok: false, reason_code: 'validation_failed' }
        }
        return { ok: true, value: { selected: hit.choice }, meta: { confidence: 0.9 } }
      },
    },
  })

  assert.equal(outcome.ok, true)
  assert.equal(outcome.driver, 'decisions')
  assert.equal(outcome.model, 'decider-v1')
  assert.equal(outcome.reason_code, 'ok')
  assert.deepEqual(outcome.value, { selected: 'route_alpha' })
  assert.deepEqual(outcome.meta, { confidence: 0.9 })
  assert.deepEqual(outcome.usage, { inputTokens: 64, outputTokens: 6 })
  assert.equal(requests.length, 2)
  assert.equal(requests[1].url, '/v1/decisions')
  assert.equal(requests[1].headers.authorization, `Bearer ${secretKey}`)
  assert.equal(requests[1].jsonBody.model, 'decider-v1')
  assert.equal(JSON.stringify(outcome).includes(secretKey), false)

  // refresh=true bypasses cache
  listVersion = 2
  const refreshed = await client.getModels({ refresh: true })
  assert.deepEqual(refreshed.decisionModels.map(m => m.id), ['decider-v2'])
  assert.equal(requests.length, 3)

  // Loopback default key when ctx.credentials returns undefined
  const loopbackClient = createDualDriverDecisionClient({
    settings: createSettingsWithMagpie({ baseURL: baseOrigin }),
    credentials: createCredentialsMap({}),
  })
  const loopbackModels = await loopbackClient.getModels()
  assert.equal(loopbackModels.magpieConnected, true)
  assert.equal(requests[3].headers.authorization, 'Bearer magpie-phytory')
})

test('custom_systemone posts /v1/systemone strictly without host credentials, never falls back to ctx.llm, and fails safely on unsafe endpoints', async (t) => {
  let mode = 'ok'
  const { baseOrigin, requests } = await startMockHttpServer(t, (req, res) => {
    assert.equal(req.method, 'POST')
    assert.equal(req.url, '/v1/systemone')
    assert.equal(req.headers.authorization, undefined, 'host Authorization must never be sent to custom /v1/systemone')
    if (mode === 'error') {
      res.writeHead(503, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'service unavailable' }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      answers: { selected: { choice: 'skill-a' } },
      usage: { prompt_tokens: 42, completion_tokens: 4 },
    }))
  })

  const { llm, calls: llmCalls } = createMockLlm(() => {
    throw new Error('ctx.llm must never be called for custom_systemone')
  })

  const client = createDualDriverDecisionClient({
    settings: createSettingsWithMagpie({ baseURL: 'http://127.0.0.1:9999/v1', apiKeyEnv: 'MAGPIE_API_KEY' }),
    credentials: createCredentialsMap({ MAGPIE_API_KEY: 'sk-must-not-leak-to-systemone' }),
    llm,
  })

  const okOutcome = await client.decide({
    strategy: 'custom_systemone',
    customEndpoint: baseOrigin,
    systemone: {
      buildRequest: ({ model }) => ({
        model,
        state: '{"query":"test"}',
        questions: { selected: { type: 'choice', criteria: { 'skill-a': 'A' } } },
      }),
      validate: (json) => ({ ok: true, value: json?.answers?.selected?.choice }),
    },
  })
  assert.equal(okOutcome.ok, true)
  assert.equal(okOutcome.driver, 'systemone')
  assert.equal(okOutcome.model, 'clef-flash')
  assert.equal(okOutcome.value, 'skill-a')
  assert.deepEqual(okOutcome.usage, { inputTokens: 42, outputTokens: 4 })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].jsonBody.model, 'clef-flash')
  assert.equal(llmCalls.length, 0)

  // HTTP 503 returns structured bounded reason_code and does NOT fall back to ctx.llm
  mode = 'error'
  const failOutcome = await client.decide({
    strategy: 'custom_systemone',
    customEndpoint: baseOrigin,
    systemone: {
      buildRequest: ({ model }) => ({ model, state: '{}', questions: {} }),
      validate: (json) => ({ ok: true, value: json }),
    },
  })
  assert.equal(failOutcome.ok, false)
  assert.equal(failOutcome.driver, 'fallback')
  assert.equal(failOutcome.failedDriver, 'systemone')
  assert.equal(failOutcome.reason_code, 'upstream_http_503')
  assert.equal(failOutcome.auditStatus, 'error')
  assert.equal(llmCalls.length, 0)

  // Credentialed URL fails safely with bounded reason_code and never leaks embedded secret
  const badUrlOutcome = await client.decide({
    strategy: 'custom_systemone',
    customEndpoint: 'http://user:embedded_pw_9981@127.0.0.1:8787',
    systemone: {
      buildRequest: ({ model }) => ({ model, state: '{}', questions: {} }),
    },
  })
  assert.equal(badUrlOutcome.ok, false)
  assert.equal(badUrlOutcome.reason_code, 'invalid_endpoint')
  assert.equal(JSON.stringify(badUrlOutcome).includes('embedded_pw_9981'), false)
})

test('ctx.llm lightweight fallback runs on unconfigured/failing Magpie with zero tools, lowest effort, strict caps, and validates strictly', async (t) => {
  let serverStatus = 200
  let hasDecisionModels = false
  const { baseOrigin } = await startMockHttpServer(t, (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: hasDecisionModels
          ? [{ id: 'broken-decider', kind: 'decision' }]
          : [{ id: 'chat-only', kind: 'chat' }],
      }))
      return
    }
    res.writeHead(serverStatus, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'rate limited or down' }))
  })

  const replies = [
    {
      reasoning: 'internal reasoning ignored',
      text: '```json\n{"picked":["skill-1"]}\n```',
      usage: { inputTokens: 90, cacheReadTokens: 10, outputTokens: 15 },
    },
    { text: '{"picked":["skill-2"]}', usage: { inputTokens: 50, outputTokens: 10 } },
    { text: '{"picked":["skill-3"]}', usage: { inputTokens: 60, outputTokens: 12 } },
    {
      chunks: [
        { type: 'tool-call-delta', index: 0, text: '{"name":"bash"}' },
        { type: 'finish', reason: { kind: 'tool-calls' } },
      ],
    },
    { text: '{"picked":["skill-4"]}', finish: { kind: 'max-tokens' } },
    { text: '   ' },
    { text: '{not-valid-json' },
    { text: '{"__proto__":{"polluted":true}}' },
    { text: '{"picked":["forbidden-skill"]}' },
    { text: '{"picked":["triggers-throw"]}' },
  ]
  let replyIdx = 0
  const { llm, calls } = createMockLlm(() => replies[replyIdx++])

  // 1. Magpie unconfigured -> auto fallback to ctx.llm with UTF-8 input cap, zero tools, lowest effort
  const unconfiguredClient = createDualDriverDecisionClient({
    llm,
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' }),
    },
  }, { maxInputBytes: 64, maxOutputTokens: 128 })

  const longPrompt = '测'.repeat(50) // 150 UTF-8 bytes > 64 bytes
  const res1 = await unconfiguredClient.decide({
    strategy: 'auto',
    llm: {
      buildPrompt: () => ({ system: 'Return strict JSON only.', userPrompt: longPrompt }),
      validate: (parsed) => {
        if (!Array.isArray(parsed.picked)) return { ok: false, reason_code: 'missing_picked' }
        return { ok: true, value: parsed.picked }
      },
    },
  })
  assert.equal(res1.ok, true)
  assert.equal(res1.driver, 'llm')
  assert.equal(res1.model, 'deepseek/deepseek-chat')
  assert.deepEqual(res1.value, ['skill-1'])
  assert.deepEqual(res1.usage, { inputTokens: 100, outputTokens: 15 })
  assert.equal(calls[0].resolvedConfig.reasoningEffort, 'minimal')
  assert.equal(calls[0].resolvedConfig.maxTokens, 128)
  assert.equal(calls[0].options.tools, undefined)
  assert.ok(Buffer.byteLength(calls[0].options.messages[0].content[0].text, 'utf8') <= 64)

  // 2. Magpie has 0 decision models -> falls back to ctx.llm with fallbackModelOverride
  const magpieClient = createDualDriverDecisionClient({
    settings: createSettingsWithMagpie({ baseURL: `${baseOrigin}/v1` }),
    llm,
  }, { discoveryCacheTtlMs: 1 })

  const res2 = await magpieClient.decide({
    strategy: 'auto',
    fallbackModelOverride: { provider: 'fast', model: 'mini-router' },
    decisions: { buildRequest: ({ model }) => ({ model, input: '{}', questions: [] }) },
    llm: {
      buildPrompt: () => ({ system: 'sys', userPrompt: 'u' }),
      validate: (parsed) => ({ ok: true, value: parsed.picked }),
    },
  })
  assert.equal(res2.ok, true)
  assert.equal(res2.driver, 'llm')
  assert.equal(res2.model, 'fast/mini-router')
  assert.deepEqual(res2.value, ['skill-2'])
  assert.equal(res2.attempts.length, 2)
  assert.equal(res2.attempts[0].reason_code, 'no_decision_model')
  assert.equal(res2.attempts[1].ok, true)

  // 3. Magpie returns HTTP 429 -> auto falls back to ctx.llm; magpie_only does NOT fall back
  hasDecisionModels = true
  serverStatus = 429
  const res3 = await magpieClient.decide({
    strategy: 'auto',
    decisionModel: 'broken-decider',
    decisions: { buildRequest: ({ model }) => ({ model, input: '{}', questions: [] }) },
    llm: {
      buildPrompt: () => ({ system: 'sys', userPrompt: 'u' }),
      validate: (parsed) => ({ ok: true, value: parsed.picked }),
    },
  })
  assert.equal(res3.ok, true)
  assert.equal(res3.driver, 'llm')
  assert.deepEqual(res3.value, ['skill-3'])
  assert.equal(res3.attempts[0].reason_code, 'upstream_http_429')

  const callsBeforeMagpieOnly = calls.length
  const magpieOnly429 = await magpieClient.decide({
    strategy: 'magpie_only',
    decisionModel: 'broken-decider',
    decisions: { buildRequest: ({ model }) => ({ model, input: '{}', questions: [] }) },
    llm: { buildPrompt: () => ({ system: 'sys', userPrompt: 'u' }) },
  })
  assert.equal(magpieOnly429.ok, false)
  assert.equal(magpieOnly429.reason_code, 'upstream_http_429')
  assert.equal(magpieOnly429.auditStatus, 'error')
  assert.equal(calls.length, callsBeforeMagpieOnly)

  // 4. Strict LLM rejection modes & validator throw containment
  const expectedReasons = [
    'tool_calls_rejected',
    'max_tokens_truncated',
    'empty_output',
    'invalid_json',
    'invalid_json',
    'unknown_skill_id',
    'validation_failed',
  ]
  for (const expected of expectedReasons) {
    const out = await unconfiguredClient.decide({
      strategy: 'auto',
      llm: {
        buildPrompt: () => ({ system: 'sys', userPrompt: 'u' }),
        validate: (parsed) => {
          if (parsed.picked?.[0] === 'triggers-throw') {
            throw new Error('validator exploded with sk-secret-leak-888')
          }
          if (parsed.picked?.[0] === 'forbidden-skill') {
            return { ok: false, reason_code: 'unknown_skill_id' }
          }
          return { ok: true, value: parsed.picked }
        },
      },
    })
    assert.equal(out.ok, false)
    assert.equal(out.reason_code, expected)
    assert.equal(JSON.stringify(out).includes('sk-secret-leak-888'), false)
  }

  assert.equal(parseStrictJsonObject('{"a":1}')?.a, 1)
  assert.equal(parseStrictJsonObject('{"__proto__":{"x":1}}'), null)
})

test('enforces single-call timeout with fallback AND end-to-end totalTimeoutMs / createDecisionBudget / external AbortSignal', async (t) => {
  const { baseOrigin } = await startMockHttpServer(t, async (req, res) => {
    if (req.url === '/v1/decisions') {
      // Simulate slow Magpie upstream (400ms)
      await new Promise(r => setTimeout(r, 400))
      if (!res.writableEnded) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ answers: [] }))
      }
      return
    }
    res.writeHead(404)
    res.end('{}')
  })

  const { llm, calls } = createMockLlm(async () => ({
    text: '{"picked":["fallback-ok"]}',
    usage: { inputTokens: 20, outputTokens: 5 },
  }))

  const client = createDualDriverDecisionClient({
    settings: createSettingsWithMagpie({ baseURL: `${baseOrigin}/v1` }),
    llm,
  })

  // Case A: Single-call timeout (60ms) aborts Magpie, leaving room inside totalTimeoutMs (500ms) for ctx.llm fallback
  const fallbackRes = await client.decide({
    strategy: 'auto',
    decisionModel: 'slow-decider',
    callTimeoutMs: 60,
    totalTimeoutMs: 500,
    decisions: { buildRequest: ({ model }) => ({ model, input: '{}', questions: [] }) },
    llm: {
      buildPrompt: () => ({ system: 'sys', userPrompt: 'u' }),
      validate: (parsed) => ({ ok: true, value: parsed.picked }),
    },
  })
  assert.equal(fallbackRes.ok, true)
  assert.equal(fallbackRes.driver, 'llm')
  assert.deepEqual(fallbackRes.value, ['fallback-ok'])
  assert.equal(fallbackRes.attempts.length, 2)
  assert.equal(fallbackRes.attempts[0].reason_code, 'timeout')
  assert.equal(fallbackRes.attempts[1].ok, true)

  // Case B: End-to-end totalTimeoutMs (70ms) expires during Magpie -> aborts without invoking ctx.llm
  const llmCallsBeforeEndToEnd = calls.length
  const e2eTimeoutRes = await client.decide({
    strategy: 'auto',
    decisionModel: 'slow-decider',
    callTimeoutMs: 300,
    totalTimeoutMs: 70,
    decisions: { buildRequest: ({ model }) => ({ model, input: '{}', questions: [] }) },
    llm: {
      buildPrompt: () => ({ system: 'sys', userPrompt: 'u' }),
      validate: (parsed) => ({ ok: true, value: parsed.picked }),
    },
  })
  assert.equal(e2eTimeoutRes.ok, false)
  assert.equal(e2eTimeoutRes.reason_code, 'timeout')
  assert.equal(e2eTimeoutRes.auditStatus, 'error')
  assert.equal(calls.length, llmCallsBeforeEndToEnd, 'must not start ctx.llm after end-to-end timeout expires')

  // Case C: Shared createDecisionBudget expires across staged calls -> returns timeout (not aborted)
  const budget = createDecisionBudget(55)
  try {
    const stagedRes = await client.decide({
      strategy: 'magpie_only',
      decisionModel: 'slow-decider',
      callTimeoutMs: 300,
      signal: budget.signal,
      decisions: { buildRequest: ({ model }) => ({ model, input: '{}', questions: [] }) },
    })
    assert.equal(stagedRes.ok, false)
    assert.equal(stagedRes.reason_code, 'timeout')
    assert.equal(budget.isTimedOut(), true)
    assert.equal(budget.remainingMs(), 0)
  } finally {
    budget.dispose()
  }

  // Case D: External caller AbortSignal cancellation -> reason_code 'aborted'
  const externalAc = new AbortController()
  setTimeout(() => externalAc.abort(), 45)
  const abortedRes = await client.decide({
    strategy: 'magpie_only',
    decisionModel: 'slow-decider',
    callTimeoutMs: 500,
    signal: externalAc.signal,
    decisions: { buildRequest: ({ model }) => ({ model, input: '{}', questions: [] }) },
  })
  assert.equal(abortedRes.ok, false)
  assert.equal(abortedRes.reason_code, 'aborted')
  assert.equal(abortedRes.auditStatus, 'error')
})

test('enforces maxConcurrent (reject vs queue) and runs decideBatch with bounded parallelism, single discovery pre-warm, and partial timeout preservation', async (t) => {
  let modelsRequests = 0
  let inFlight = 0
  let maxInFlight = 0

  const { baseOrigin } = await startMockHttpServer(t, async (req, res) => {
    if (req.url === '/v1/models') {
      modelsRequests += 1
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        data: [{ id: 'batch-decider', kind: 'decision', native_endpoints: ['/v1/decisions'] }],
      }))
      return
    }
    if (req.url === '/v1/decisions') {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      const batchId = req.jsonBody?.batchId ?? 0
      const delayMs = req.jsonBody?.delayMs ?? 30
      await new Promise(r => setTimeout(r, delayMs))
      inFlight -= 1
      if (!res.writableEnded) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          answers: [{ name: 'batch', choice: `ok-${batchId}` }],
          usage: { input_tokens: 10, output_tokens: 2 },
        }))
      }
      return
    }
    res.writeHead(404)
    res.end('{}')
  })

  // 1. Fail-fast reject concurrency policy
  const rejectClient = createDualDriverDecisionClient({
    settings: createSettingsWithMagpie({ baseURL: `${baseOrigin}/v1` }),
  }, { maxConcurrent: 2, concurrencyPolicy: 'reject' })

  const p1 = rejectClient.decide({
    strategy: 'magpie_only',
    decisionModel: 'batch-decider',
    decisions: { buildRequest: ({ model }) => ({ model, batchId: 1, delayMs: 80 }), validate: j => ({ ok: true, value: j.answers[0].choice }) },
  })
  const p2 = rejectClient.decide({
    strategy: 'magpie_only',
    decisionModel: 'batch-decider',
    decisions: { buildRequest: ({ model }) => ({ model, batchId: 2, delayMs: 80 }), validate: j => ({ ok: true, value: j.answers[0].choice }) },
  })
  await new Promise(r => setTimeout(r, 15))
  assert.equal(rejectClient.getActiveCallCount(), 2)
  const p3 = await rejectClient.decide({
    strategy: 'magpie_only',
    decisionModel: 'batch-decider',
    decisions: { buildRequest: ({ model }) => ({ model, batchId: 3, delayMs: 10 }), validate: j => ({ ok: true, value: j.answers[0].choice }) },
  })
  assert.equal(p3.ok, false)
  assert.equal(p3.reason_code, 'concurrency_limit')
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(r1.ok, true)
  assert.equal(r2.ok, true)
  assert.equal(rejectClient.getActiveCallCount(), 0)

  // 2. decideBatch: 5 parallel batches capped at concurrency=2, single GET /v1/models pre-warm, order preserved
  modelsRequests = 0
  inFlight = 0
  maxInFlight = 0
  const batchClient = createDualDriverDecisionClient({
    settings: createSettingsWithMagpie({ baseURL: `${baseOrigin}/v1` }),
  }, { maxConcurrent: 6 })

  const batchItems = [0, 1, 2, 3, 4].map(idx => ({
    strategy: 'magpie_only',
    decisions: {
      buildRequest: ({ model }) => ({ model, batchId: idx, delayMs: 25 }),
      validate: (j) => ({ ok: true, value: j.answers[0].choice }),
    },
  }))
  const batchOut = await batchClient.decideBatch(batchItems, {
    concurrency: 2,
    totalTimeoutMs: 2_000,
    callTimeoutMs: 500,
  })
  assert.equal(batchOut.ok, true)
  assert.equal(batchOut.allOk, true)
  assert.equal(batchOut.succeededCount, 5)
  assert.equal(batchOut.failedCount, 0)
  assert.equal(batchOut.timedOut, false)
  assert.equal(modelsRequests, 1, 'decideBatch must pre-warm discovery once instead of 5 duplicate /v1/models calls')
  assert.ok(maxInFlight <= 2, `maxInFlight (${maxInFlight}) must respect concurrency cap of 2`)
  assert.deepEqual(batchOut.results.map(r => r.value), ['ok-0', 'ok-1', 'ok-2', 'ok-3', 'ok-4'])
  assert.deepEqual(batchOut.usage, { inputTokens: 50, outputTokens: 10 })

  // 3. decideBatch with tight end-to-end timeout preserves completed items and fails remaining cleanly with 'timeout'
  const mixedItems = [
    { strategy: 'magpie_only', decisionModel: 'batch-decider', decisions: { buildRequest: ({ model }) => ({ model, batchId: 'fast', delayMs: 15 }), validate: j => ({ ok: true, value: j.answers[0].choice }) } },
    { strategy: 'magpie_only', decisionModel: 'batch-decider', decisions: { buildRequest: ({ model }) => ({ model, batchId: 'slow-1', delayMs: 350 }), validate: j => ({ ok: true, value: j.answers[0].choice }) } },
    { strategy: 'magpie_only', decisionModel: 'batch-decider', decisions: { buildRequest: ({ model }) => ({ model, batchId: 'slow-2', delayMs: 350 }), validate: j => ({ ok: true, value: j.answers[0].choice }) } },
  ]
  const partialOut = await batchClient.decideBatch(mixedItems, {
    concurrency: 2,
    totalTimeoutMs: 90,
    callTimeoutMs: 400,
  })
  assert.equal(partialOut.ok, true)
  assert.equal(partialOut.allOk, false)
  assert.equal(partialOut.timedOut, true)
  assert.equal(partialOut.succeededCount, 1)
  assert.equal(partialOut.failedCount, 2)
  assert.equal(partialOut.results[0].ok, true)
  assert.equal(partialOut.results[0].value, 'ok-fast')
  assert.equal(partialOut.results[1].ok, false)
  assert.equal(partialOut.results[1].reason_code, 'timeout')
  assert.equal(partialOut.results[2].ok, false)
  assert.equal(partialOut.results[2].reason_code, 'timeout')
  assert.equal(batchClient.getActiveCallCount(), 0)
})

test('returns bounded reason_code for HTTP 429/5xx, invalid JSON, oversized body, unreachable host, and guarantees zero secret/prompt/answer leakage', async (t) => {
  const secretApiKey = 'sk-secret-canary-zero-leak-44119'
  const rawPromptCanary = 'CANARY_USER_PROMPT_PRIVATE_90123'
  const rawAnswerCanary = 'CANARY_FULL_ANSWER_PRIVATE_77412'
  const upstreamErrorCanary = 'CANARY_UPSTREAM_BODY_SECRET_66109'

  let responseMode = '429'
  const { baseOrigin } = await startMockHttpServer(t, (_req, res) => {
    if (responseMode === '429') {
      res.writeHead(429, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: `${upstreamErrorCanary} key=${secretApiKey}` }))
      return
    }
    if (responseMode === '502') {
      res.writeHead(502, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: upstreamErrorCanary }))
      return
    }
    if (responseMode === 'invalid_json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(`{broken ${upstreamErrorCanary}`)
      return
    }
    if (responseMode === 'too_large') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ pad: 'x'.repeat(2048) }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      answers: [{ name: 'bad', text: `${rawAnswerCanary} ${secretApiKey}` }],
    }))
  })

  const consoleLogs = []
  const origLog = console.log
  const origWarn = console.warn
  const origError = console.error
  console.log = (...args) => consoleLogs.push(args.join(' '))
  console.warn = (...args) => consoleLogs.push(args.join(' '))
  console.error = (...args) => consoleLogs.push(args.join(' '))
  t.after(() => {
    console.log = origLog
    console.warn = origWarn
    console.error = origError
  })

  const client = createDualDriverDecisionClient({
    settings: createSettingsWithMagpie({ baseURL: `${baseOrigin}/v1`, apiKeyEnv: 'MAGPIE_API_KEY' }),
    credentials: createCredentialsMap({ MAGPIE_API_KEY: secretApiKey }),
  }, { maxResponseBytes: 512 })

  const assertZeroCanaries = (value) => {
    const serialized = JSON.stringify(value)
    const logged = consoleLogs.join('\n')
    for (const canary of [secretApiKey, rawPromptCanary, rawAnswerCanary, upstreamErrorCanary, baseOrigin]) {
      assert.equal(serialized.includes(canary), false, `result must not leak "${canary}"`)
      assert.equal(logged.includes(canary), false, `console logs must not leak "${canary}"`)
    }
  }

  const cases = [
    ['429', 'upstream_http_429', 'error'],
    ['502', 'upstream_http_502', 'error'],
    ['invalid_json', 'invalid_json', 'fallback'],
    ['too_large', 'response_too_large', 'error'],
    ['bad_validator_reason', 'validation_failed', 'fallback'],
  ]

  for (const [modeName, expectedReason, expectedAuditStatus] of cases) {
    responseMode = modeName
    const out = await client.decide({
      strategy: 'magpie_only',
      decisionModel: 'test-decider',
      decisions: {
        buildRequest: ({ model }) => ({
          model,
          input: JSON.stringify({ prompt: rawPromptCanary, answer: rawAnswerCanary }),
          questions: [],
        }),
        validate: () => ({
          ok: false,
          // Simulate buggy validator attempting to put secret/prompt inside reason_code
          reason_code: `failed on ${rawPromptCanary} ${secretApiKey}`,
        }),
      },
    })
    assert.equal(out.ok, false)
    assert.equal(out.reason_code, expectedReason)
    assert.equal(out.auditStatus, expectedAuditStatus)
    assert.match(out.reason_code, /^[a-z][a-z0-9_:-]{0,63}$/)
    assertZeroCanaries(out)
  }

  // Network unreachable (closed port on loopback)
  const unreachableClient = createDualDriverDecisionClient({
    settings: createSettingsWithMagpie({ baseURL: 'http://127.0.0.1:1/v1', apiKeyEnv: 'MAGPIE_API_KEY' }),
    credentials: createCredentialsMap({ MAGPIE_API_KEY: secretApiKey }),
  }, { timeoutMs: 1_000 })
  const unreachableOut = await unreachableClient.decide({
    strategy: 'magpie_only',
    decisionModel: 'test-decider',
    decisions: {
      buildRequest: ({ model }) => ({ model, input: rawPromptCanary, questions: [] }),
    },
  })
  assert.equal(unreachableOut.ok, false)
  assert.equal(unreachableOut.reason_code, 'unreachable')
  assert.equal(unreachableOut.auditStatus, 'error')
  assertZeroCanaries(unreachableOut)

  // Non-loopback Magpie host without credential MUST NOT send localhost fallback key
  let capturedRemoteAuth = 'UNSET'
  const remoteClient = createDualDriverDecisionClient({
    settings: createSettingsWithMagpie({ baseURL: 'https://magpie.example.test/v1' }),
    credentials: createCredentialsMap({}),
  }, {
    fetch: async (_url, init) => {
      capturedRemoteAuth = init?.headers?.authorization ?? null
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  const remoteModels = await remoteClient.getModels()
  assert.equal(remoteModels.magpieConnected, true)
  assert.equal(capturedRemoteAuth, null, 'non-loopback host must never receive localhost fallback bearer key')

  // Queue concurrency policy queues excess calls and times out waiting callers cleanly
  let queueInFlight = 0
  let queueMaxInFlight = 0
  const { llm: slowLlm } = createMockLlm(async () => {
    queueInFlight += 1
    queueMaxInFlight = Math.max(queueMaxInFlight, queueInFlight)
    await new Promise(r => setTimeout(r, 50))
    queueInFlight -= 1
    return { text: '{"ok":true}', usage: { inputTokens: 5, outputTokens: 2 } }
  })
  const queueClient = createDualDriverDecisionClient({ llm: slowLlm }, {
    maxConcurrent: 2,
    concurrencyPolicy: 'queue',
  })
  const makeLlmReq = (extra = {}) => ({
    strategy: 'auto',
    llm: {
      buildPrompt: () => ({ system: 's', userPrompt: 'u' }),
      validate: (p) => ({ ok: true, value: p.ok }),
    },
    ...extra,
  })
  const [q1, q2, q3, qTimeout] = await Promise.all([
    queueClient.decide(makeLlmReq()),
    queueClient.decide(makeLlmReq()),
    queueClient.decide(makeLlmReq()),
    queueClient.decide(makeLlmReq({ totalTimeoutMs: 15 })),
  ])
  assert.equal(q1.ok, true)
  assert.equal(q2.ok, true)
  assert.equal(q3.ok, true)
  assert.equal(qTimeout.ok, false)
  assert.equal(qTimeout.reason_code, 'timeout')
  assert.ok(queueMaxInFlight <= 2)
  assert.equal(queueClient.getActiveCallCount(), 0)

  // Explicit zero remaining totalTimeoutMs immediately fails with timeout without calling upstream
  const zeroBudgetOut = await queueClient.decide(makeLlmReq({ totalTimeoutMs: 0 }))
  assert.equal(zeroBudgetOut.ok, false)
  assert.equal(zeroBudgetOut.reason_code, 'timeout')
})

test('createDecisionBudget treats elapsed deadline before timer firing as timed out and decide never slips into fallback LLM on budget exhaustion', async () => {
  // 1. Synchronous clock exhaustion before setTimeout callback runs must report isTimedOut() === true
  const budget = createDecisionBudget(5)
  try {
    const waitUntil = budget.deadlineMs + 2
    while (Date.now() < waitUntil) {
      // keep event loop occupied so setTimeout cannot run yet
    }
    assert.equal(budget.remainingMs(), 0)
    assert.equal(budget.isAborted(), false)
    assert.equal(budget.isTimedOut(), true)
  } finally {
    budget.dispose()
  }

  // 2. Repeated tight-budget timeouts must deterministically return 'timeout' and never invoke fallback LLM
  const { llm, calls } = createMockLlm(async () => ({
    text: '{"picked":["fallback"]}',
    usage: { inputTokens: 10, outputTokens: 2 },
  }))
  const client = createDualDriverDecisionClient(
    {
      settings: createSettingsWithMagpie({ baseURL: 'http://127.0.0.1:18080/v1' }),
      llm,
    },
    {
      fetch: (_url, init) => new Promise((_resolve, reject) => {
        const sig = init?.signal
        if (sig?.aborted) {
          reject(sig.reason ?? new Error('aborted'))
          return
        }
        sig?.addEventListener('abort', () => {
          reject(sig.reason ?? new Error('aborted'))
        }, { once: true })
      }),
    },
  )

  for (let i = 0; i < 8; i += 1) {
    const res = await client.decide({
      strategy: 'auto',
      decisionModel: 'slow-decider',
      callTimeoutMs: i % 2 === 0 ? 300 : 20,
      totalTimeoutMs: 20,
      decisions: { buildRequest: ({ model }) => ({ model, input: '{}', questions: [] }) },
      llm: {
        buildPrompt: () => ({ system: 's', userPrompt: 'u' }),
        validate: (parsed) => ({ ok: true, value: parsed.picked }),
      },
    })
    assert.equal(res.ok, false, `iteration ${i}: expected failure`)
    assert.equal(res.reason_code, 'timeout', `iteration ${i}: expected timeout`)
    assert.equal(res.auditStatus, 'error', `iteration ${i}: expected error auditStatus`)
  }
  assert.equal(calls.length, 0, 'fallback LLM must never be invoked after totalTimeoutMs expires')
})

test('shared lightweight ctx.llm runner & control-parameter validator enforce guards, concurrency, and custom field names', async () => {
  assert.equal(selectLowestReasoningEffort({ reasoning: { efforts: [{ id: 'minimal' }, { id: 'high' }] } }), 'minimal')
  assert.equal(selectLowestReasoningEffort({ reasoning: { efforts: ['low', 'high'] } }), 'low')
  assert.deepEqual(normalizeUsage({ inputTokens: 10, cacheReadTokens: 5, cacheWriteTokens: 2, outputTokens: 8 }), {
    inputTokens: 17,
    outputTokens: 8,
  })
  assert.deepEqual(tryParseJsonObjectFromOutput('```json\n{"ok":true}\n```'), { ok: true })
  assert.equal(tryParseJsonObjectFromOutput('{"__proto__":{"polluted":true}}'), null)

  const badOverride = parseModelOverride({ provider: 'deepseek' }, { fieldName: 'modelOverride' })
  assert.equal(badOverride.ok, false)
  assert.match(badOverride.error, /^modelOverride requires/)

  assert.equal(validateDecisionControlParams({ strategy: 'bad' }).reason_code, 'invalid_strategy')
  assert.equal(validateDecisionControlParams({ decisionModel: 42 }).reason_code, 'invalid_request')
  assert.equal(
    validateDecisionControlParams({ strategy: 'auto', customEndpoint: 'file:///etc/passwd' }, { validateOptionalEndpoint: true }).reason_code,
    'invalid_endpoint',
  )
  assert.equal(guardLightweightLlmResponse({ sawToolCall: true, finish: { kind: 'stop' } }).reason_code, 'tool_calls_rejected')
  assert.equal(guardLightweightLlmResponse({ sawToolCall: false, finish: { kind: 'max-tokens' } }).reason_code, 'max_tokens_truncated')

  const { llm } = createMockLlm((_rec, idx) => {
    if (idx === 0) return { text: '{"ok":true}', usage: { inputTokens: 20, outputTokens: 4 } }
    return { text: '{"partial":', finish: { kind: 'max-tokens' }, usage: { inputTokens: 15, outputTokens: 256 } }
  })
  const runner = createLightweightLlmRunner({ llm }, { maxConcurrent: 1 })
  const r1 = await runner.runWithSlot({}, async ({ call }) => call({ system: 's', userPrompt: 'u' }))
  assert.equal(r1.ok, true)
  assert.equal(r1.value.ok, true)
  assert.equal(r1.value.text, '{"ok":true}')
  assert.deepEqual(r1.usage, { inputTokens: 20, outputTokens: 4 })

  const r2 = await runner.runWithSlot({}, async ({ call }) => call({ system: 's', userPrompt: 'u' }))
  assert.equal(r2.ok, true)
  assert.equal(r2.value.ok, false)
  assert.equal(r2.value.reason, 'max_tokens_truncated')
  assert.equal(runner.getActiveCallCount(), 0)
})

test('resolveDefaultRoute prefers modelController.catalog() in dsh 0.3.0 and falls back to sessionController.modelCatalog() in dsh 0.2.1 (#292)', async () => {
  const calls = []
  const llm = { listProviders: async () => ['deepseek', 'openai'] }

  // 1) dsh 0.3.0: only modelController.catalog() exists
  const route30 = await resolveDefaultRoute({
    modelController: {
      catalog: async () => {
        calls.push('mc-only')
        return { default: { provider: 'deepseek', model: 'deepseek-chat' }, groups: [] }
      },
    },
    sessionController: {},
  }, llm)
  assert.deepEqual(route30, { provider: 'deepseek', model: 'deepseek-chat' })

  // 2) Dual contract: prefers modelController.catalog() over sessionController.modelCatalog()
  const routeBoth = await resolveDefaultRoute({
    get(name) {
      if (name === 'modelController') {
        return {
          catalog: async () => {
            calls.push('mc-prefer')
            return { default: { provider: 'deepseek', model: 'deepseek-reasoner' }, groups: [] }
          },
        }
      }
      if (name === 'sessionController') {
        return {
          modelCatalog: async () => {
            calls.push('sc-should-not-run')
            return { default: { provider: 'openai', model: 'gpt-4o' }, groups: [] }
          },
        }
      }
      return undefined
    },
  }, llm)
  assert.deepEqual(routeBoth, { provider: 'deepseek', model: 'deepseek-reasoner' })

  // 3) dsh 0.2.1 legacy fallback: modelController absent, uses sessionController.modelCatalog()
  const route21 = await resolveDefaultRoute({
    sessionController: {
      modelCatalog: async () => {
        calls.push('sc-legacy')
        return {
          groups: [{ id: 'openai', models: [{ id: 'gpt-4o-mini' }] }],
        }
      },
    },
  }, llm)
  assert.deepEqual(route21, { provider: 'openai', model: 'gpt-4o-mini' })
  assert.deepEqual(calls, ['mc-only', 'mc-prefer', 'sc-legacy'])
})
