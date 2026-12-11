import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { registerPaperDraftGate } from './phytory-paper-draft-gate.mjs'
import { createInMemoryHost, createWorkspaceCtx, makeFetchReq } from './test-host.mjs'

// Mount via real dsh dual-transport surfaces (`webServer` + `connection.fetch`) driven by `createInMemoryHost`.
function startPaperDraftHost(workspacePath, workspaceId = 'ws-paper-1', config = {}) {
  const webRoutes = []
  const fetchRoutes = new Map()
  const ctx = createWorkspaceCtx([workspaceId, workspacePath, 'Paper Gate WS'], {
    webServer: {
      register(route) {
        webRoutes.push(route)
        return () => {
          const idx = webRoutes.indexOf(route)
          if (idx >= 0) webRoutes.splice(idx, 1)
        }
      },
    },
    connection: {
      fetch: {
        register(route) {
          fetchRoutes.set(route.path, route)
          return () => fetchRoutes.delete(route.path)
        },
      },
    },
    effect: fn => fn(),
  })

  const dispose = registerPaperDraftGate(ctx, config)
  const mountPrefix = config.mountPrefix ?? '/thoughtdag'
  assert.equal(webRoutes.length, 1, 'registerPaperDraftGate must mount on ctx.webServer')
  assert.equal(fetchRoutes.has('/api/phytory/paper-draft-gate'), true, 'registerPaperDraftGate must mount on ctx.connection.fetch')

  const host = createInMemoryHost(webRoutes[0].handler, {
    prefix: `${mountPrefix}/api/phytory`,
    dispose,
  })

  const jsonFetch = async (subpath, { method = 'GET', body, rawBody, headers = {} } = {}) => {
    const res = await host.request(subpath, {
      method,
      body: rawBody !== undefined ? rawBody : body,
      headers,
    })
    return { status: res.status, headers: res.headers, payload: res.json }
  }

  const connectionFetch = async (path, { method = 'POST', body, headers = {} } = {}) => {
    const route = fetchRoutes.get(path)
    assert.ok(route, `expected connection.fetch route for ${path}`)
    const response = await route.fetch(makeFetchReq(method, path, body, headers))
    return { status: response.status, payload: await response.json() }
  }

  return { workspaceId, jsonFetch, connectionFetch, webRoutes, fetchRoutes, close: () => host.close() }
}

test('host /paper-draft-gate verifies disk audits on both webServer and connection.fetch and blocks non-authoritative context', async () => {
  const wsDir = mkdtempSync(join(tmpdir(), 'phytory-paper-gate-'))
  const host = startPaperDraftHost(wsDir)
  try {
    // 1. Only ordinary context -> blocked (Node webServer)
    const blocked = await host.jsonFetch('/paper-draft-gate', {
      method: 'POST',
      body: {
        workspaceId: host.workspaceId,
        claimSensitive: true,
        upstreamSources: [
          { sourceId: 'n-w1', kind: 'thought', path: 'docs/notes.md', edgeRole: 'provenance' },
        ],
      },
    })
    assert.equal(blocked.status, 200)
    assert.equal(blocked.payload.gate.allowed, false)
    assert.equal(blocked.payload.gate.code, 'MISSING_AUTHORITATIVE_EVIDENCE')

    // 2. Claiming a paper-audit path that does NOT exist on disk -> still blocked (fail-closed)
    const missingAudit = await host.jsonFetch('/paper-draft-gate', {
      method: 'POST',
      body: {
        workspaceId: host.workspaceId,
        claimSensitive: true,
        upstreamSources: [
          { sourceId: 'n-w1', kind: 'thought', path: 'docs/notes.md', edgeRole: 'provenance' },
          { sourceId: 'n-a1', kind: 'paper-audit', path: 'research/paper-audits/nonexistent.md' },
        ],
      },
    })
    assert.equal(missingAudit.status, 200)
    assert.equal(missingAudit.payload.gate.allowed, false)

    // 3. Real research/paper-audits/study-1.md on disk -> allowed on BOTH webServer and connection.fetch
    mkdirSync(join(wsDir, 'research', 'paper-audits'), { recursive: true })
    writeFileSync(join(wsDir, 'research', 'paper-audits', 'study-1.md'), '# Paper Audit\n\nverdict: supported\n', 'utf8')
    const validPayload = {
      workspaceId: host.workspaceId,
      claimSensitive: true,
      upstreamSources: [
        { sourceId: 'n-w1', kind: 'thought', path: 'docs/notes.md', edgeRole: 'provenance' },
        { sourceId: 'n-a1', kind: 'paper-audit', path: 'research/paper-audits/study-1.md' },
      ],
    }
    const passed = await host.jsonFetch('/paper-draft-gate', { method: 'POST', body: validPayload })
    assert.equal(passed.status, 200)
    assert.equal(passed.payload.gate.allowed, true)
    assert.equal(passed.payload.gate.otherContextSources.length, 1)
    assert.equal(passed.payload.gate.authoritativeEvidenceSources.length, 1)

    const passedFetch = await host.connectionFetch('/api/phytory/paper-draft-gate', {
      method: 'POST',
      body: validPayload,
    })
    assert.equal(passedFetch.status, 200)
    assert.equal(passedFetch.payload.gate.allowed, true)
  } finally {
    await host.close()
    rmSync(wsDir, { recursive: true, force: true })
  }
})

test('academic gate route keeps request fencing, workspace checks, optional deliverable checks, and clean disposal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'paper-gate-route-'))
  const host = startPaperDraftHost(dir, 'ws-paper-1', { mountPrefix: '/custom' })
  const request = (body, options = {}) => host.jsonFetch('/paper-draft-gate', { method: 'POST', body, ...options })
  try {
    assert.equal(host.webRoutes[0].path, '/custom/api/phytory')
    assert.equal((await request({ workspaceId: host.workspaceId }, { headers: { origin: undefined } })).status, 403)
    assert.equal((await request({ workspaceId: host.workspaceId }, { headers: { origin: 'https://example.com' } })).status, 403)
    assert.equal((await request({ workspaceId: host.workspaceId }, { headers: { host: 'example.com' } })).status, 403)
    for (const rawBody of ['{', '[]', 'null']) assert.equal((await request(undefined, { rawBody })).status, 400)
    assert.equal((await request(undefined, { rawBody: 'x'.repeat(2 * 1024 * 1024 + 1) })).status, 413)
    assert.equal((await request({ workspaceId: '../escape' })).status, 400)
    assert.equal((await request({ workspaceId: 'missing' })).status, 404)
    assert.equal((await host.jsonFetch('/paper-draft-gate')).status, 405)
    assert.equal((await host.jsonFetch('/unknown', { method: 'POST' })).status, 404)
    const passed = await request({ workspaceId: host.workspaceId, upstreamSources: [{ kind: 'evidence-record', recordId: 'frozen-1', citable: true }] })
    assert.equal(passed.status, 200)
    assert.equal(passed.payload.gate.allowed, true)
    assert.equal(passed.payload.deliverables, null)
    const invalid = await request({ workspaceId: host.workspaceId, draftMarkdown: '# Results', humanizedMarkdown: '' })
    assert.deepEqual(invalid.payload.deliverables.missingGates, ['internal_draft_redline_header', 'non_claims_table', 'six_layer_academic_humanizer'])
  } finally {
    await host.close()
    rmSync(dir, { recursive: true, force: true })
  }
  assert.equal(host.webRoutes.length, 0)
  assert.equal(host.fetchRoutes.size, 0)
})

test('unsafe audit paths and symlinks outside the workspace never satisfy the gate', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'paper-gate-path-'))
  const outside = mkdtempSync(join(tmpdir(), 'paper-gate-outside-'))
  const host = startPaperDraftHost(dir)
  try {
    mkdirSync(join(dir, 'research', 'paper-audits'), { recursive: true })
    const outsideFile = join(outside, 'audit.md')
    writeFileSync(outsideFile, '# External audit')
    symlinkSync(outsideFile, join(dir, 'research', 'paper-audits', 'linked.md'))
    for (const path of ['research/paper-audits/linked.md', '../audit.md', outsideFile, 'research/paper-audits/../audit.md']) {
      const result = await host.jsonFetch('/paper-draft-gate', { method: 'POST', body: { workspaceId: host.workspaceId, upstreamSources: [{ kind: 'paper-audit', path }] } })
      assert.equal(result.status, 200)
      assert.equal(result.payload.gate.code, 'MISSING_AUTHORITATIVE_EVIDENCE')
    }
  } finally {
    await host.close()
    rmSync(dir, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('registerPaperDraftGate falls back to legacy ctx.server.route only when webServer and connection are absent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'paper-gate-legacy-'))
  const legacyRoutes = new Map()
  const legacyCtx = createWorkspaceCtx(['ws-legacy', dir, 'Legacy WS'], {
    server: {
      route(path, handler) {
        legacyRoutes.set(path, handler)
        return () => legacyRoutes.delete(path)
      },
    },
  })
  const dispose = registerPaperDraftGate(legacyCtx, { mountPrefix: '/custom' })
  try {
    assert.deepEqual([...legacyRoutes.keys()], ['/custom/api/phytory/paper-draft-gate'])
    const host = createInMemoryHost(legacyRoutes.get('/custom/api/phytory/paper-draft-gate'))
    const res = await host.post('/custom/api/phytory/paper-draft-gate', {
      workspaceId: 'ws-legacy',
      upstreamSources: [{ kind: 'evidence-record', recordId: 'ev-1', citable: true }],
    })
    assert.equal(res.status, 200)
    assert.equal(res.json.gate.allowed, true)
  } finally {
    dispose()
    rmSync(dir, { recursive: true, force: true })
  }
  assert.equal(legacyRoutes.size, 0)
})
