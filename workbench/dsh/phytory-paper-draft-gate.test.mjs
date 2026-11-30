import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createPaperDraftGateHandler, registerPaperDraftGate } from './phytory-paper-draft-gate.mjs'

// Exercise the HTTP handler with real request streams and disk files; no listening socket needed.
function startPaperDraftHost(workspacePath, workspaceId = 'ws-paper-1', config = {}) {
  const routes = new Map()
  const registry = new Map([[workspaceId, { id: workspaceId, path: workspacePath }]])
  const ctx = {
    workspaceRegistry: { get: id => registry.get(id) },
    server: { route: (path, handler) => { routes.set(path, handler); return () => routes.delete(path) } },
  }
  const dispose = registerPaperDraftGate(ctx, config)
  const handler = createPaperDraftGateHandler(ctx, config)
  const jsonFetch = async (subpath, { method = 'GET', body, rawBody, headers = {} } = {}) => {
    const req = Readable.from([rawBody ?? (body === undefined ? '' : JSON.stringify(body))])
    req.method = method
    req.url = (config.mountPrefix ?? '/thoughtdag') + '/api/phytory' + subpath
    req.headers = { host: 'localhost', origin: 'http://localhost', ...headers }
    const response = {}
    await (routes.get(req.url) ?? handler)(req, {
      writeHead(status, responseHeaders) { response.status = status; response.headers = responseHeaders },
      end(value) { response.payload = JSON.parse(value) },
    })
    return response
  }
  return { workspaceId, jsonFetch, routes, close: dispose }
}

test('host /paper-draft-gate verifies disk audits and blocks non-authoritative context', async () => {
  const wsDir = mkdtempSync(join(tmpdir(), 'phytory-paper-gate-'))
  const host = await startPaperDraftHost(wsDir)
  try {
    // 1. Only ordinary context -> blocked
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

    // 3. Real research/paper-audits/study-1.md on disk + ordinary context -> allowed,
    //    ordinary context stays non-authoritative and all 4 academic gates remain active
    mkdirSync(join(wsDir, 'research', 'paper-audits'), { recursive: true })
    writeFileSync(join(wsDir, 'research', 'paper-audits', 'study-1.md'), '# Paper Audit\n\nverdict: supported\n', 'utf8')
    const passed = await host.jsonFetch('/paper-draft-gate', {
      method: 'POST',
      body: {
        workspaceId: host.workspaceId,
        claimSensitive: true,
        upstreamSources: [
          { sourceId: 'n-w1', kind: 'thought', path: 'docs/notes.md', edgeRole: 'provenance' },
          { sourceId: 'n-a1', kind: 'paper-audit', path: 'research/paper-audits/study-1.md' },
        ],
      },
    })
    assert.equal(passed.status, 200)
    assert.equal(passed.payload.gate.allowed, true)
    assert.equal(passed.payload.gate.otherContextSources.length, 1)
    assert.equal(passed.payload.gate.authoritativeEvidenceSources.length, 1)
  } finally {
    await host.close()
    rmSync(wsDir, { recursive: true, force: true })
  }
})

test('academic gate route keeps request fencing, workspace checks and optional deliverable checks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'paper-gate-route-'))
  const host = startPaperDraftHost(dir, 'ws-paper-1', { mountPrefix: '/custom' })
  const request = (body, options = {}) => host.jsonFetch('/paper-draft-gate', { method: 'POST', body, ...options })
  try {
    assert.deepEqual([...host.routes.keys()], ['/custom/api/phytory/paper-draft-gate'])
    assert.equal((await request({ workspaceId: host.workspaceId }, { headers: { origin: undefined } })).status, 403)
    assert.equal((await request({ workspaceId: host.workspaceId }, { headers: { origin: 'https://example.com' } })).status, 403)
    assert.equal((await request({ workspaceId: host.workspaceId }, { headers: { host: 'example.com' } })).status, 403)
    for (const rawBody of ['{', '[]', 'null']) assert.equal((await request(undefined, { rawBody })).status, 400)
    assert.equal((await request(undefined, { rawBody: 'x'.repeat(2 * 1024 * 1024 + 1) })).status, 413)
    assert.equal((await request({ workspaceId: '../escape' })).status, 400)
    assert.equal((await request({ workspaceId: 'missing' })).status, 404)
    assert.equal((await host.jsonFetch('/paper-draft-gate')).status, 404)
    assert.equal((await host.jsonFetch('/unknown', { method: 'POST' })).status, 404)
    const passed = await request({ workspaceId: host.workspaceId, upstreamSources: [{ kind: 'evidence-record', recordId: 'frozen-1', citable: true }] })
    assert.equal(passed.status, 200)
    assert.equal(passed.payload.gate.allowed, true)
    assert.equal(passed.payload.deliverables, null)
    const invalid = await request({ workspaceId: host.workspaceId, draftMarkdown: '# Results', humanizedMarkdown: '' })
    assert.deepEqual(invalid.payload.deliverables.missingGates, ['internal_draft_redline_header', 'non_claims_table', 'six_layer_academic_humanizer'])
  } finally { host.close(); rmSync(dir, { recursive: true, force: true }) }
  assert.equal(host.routes.size, 0)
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
  } finally { host.close(); rmSync(dir, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }) }
})
