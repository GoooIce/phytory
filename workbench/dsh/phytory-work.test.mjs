import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createPhytoryWorkHandler } from './phytory-work.mjs'

async function startHostServer(workspaceMap, extraConfig = {}) {
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: id => workspaceMap.get(id),
          list: () => [...workspaceMap.values()],
        }
      }
      return undefined
    },
  }
  const { handler, dispose } = createPhytoryWorkHandler(ctx, {
    mountPrefix: '/thoughtdag',
    ...extraConfig,
  })
  const server = createServer((req, res) => {
    void handler(req, res)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`
  return {
    baseUrl,
    async close() {
      await dispose()
      server.closeAllConnections?.()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

async function apiJson(baseUrl, path, options = {}) {
  const headers = {
    origin: baseUrl,
    ...(options.body ? { 'content-type': 'application/json' } : {}),
    ...(options.headers ?? {}),
  }
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  })
  const data = await res.json().catch(() => null)
  return { status: res.status, data }
}

function initGitRepo(dir) {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Phytory Test'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
}

test('init creates .phytory/ two-layer layout, .gitignore ignoring runtime/, and preserves root GLOSSARY.md & docs/adr/', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-git-ws-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  await writeFile(join(dir, 'GLOSSARY.md'), '# Existing Glossary\n', 'utf8')
  await mkdir(join(dir, 'docs', 'adr'), { recursive: true })
  await writeFile(join(dir, 'docs', 'adr', '0001-keep.md'), '# Keep ADR\n', 'utf8')
  initGitRepo(dir)

  const workspaces = new Map([['ws-git', { id: 'ws-git', path: dir, title: 'Git WS' }]])
  const host = await startHostServer(workspaces)
  t.after(() => host.close())

  const statusBefore = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/status?workspaceId=ws-git')
  assert.equal(statusBefore.status, 200)
  assert.equal(statusBefore.data.initialized, false)
  assert.equal(statusBefore.data.isGitRepo, true)
  assert.equal(statusBefore.data.hasGlossary, true)
  assert.equal(statusBefore.data.hasAdrDir, true)

  const initRes = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/init', {
    method: 'POST',
    body: { workspaceId: 'ws-git' },
  })
  assert.equal(initRes.status, 200)
  assert.equal(initRes.data.initialized, true)
  assert.equal(existsSync(join(dir, '.phytory', '.gitignore')), true)
  assert.equal(existsSync(join(dir, '.phytory', 'runtime', 'index.sqlite')), true)
  assert.equal(existsSync(join(dir, '.phytory', 'work', 'efforts')), true)
  assert.equal(existsSync(join(dir, '.phytory', 'work', 'specs')), true)
  assert.equal(existsSync(join(dir, '.phytory', 'work', 'triage')), true)
  assert.equal(existsSync(join(dir, '.phytory', 'work', 'diagnostics')), true)
  assert.equal(existsSync(join(dir, '.phytory', 'out-of-scope')), true)
  assert.equal(existsSync(join(dir, '.phytory', 'wiki', 'index.md')), true)
  assert.equal(existsSync(join(dir, '.phytory', 'checks')), true)

  // Root GLOSSARY.md and docs/adr/ untouched
  assert.equal(await readFile(join(dir, 'GLOSSARY.md'), 'utf8'), '# Existing Glossary\n')
  assert.equal(await readFile(join(dir, 'docs', 'adr', '0001-keep.md'), 'utf8'), '# Keep ADR\n')

  // Git must ignore .phytory/runtime/
  const gitStatus = execFileSync('git', ['status', '--short', '--untracked-files=all'], {
    cwd: dir,
    encoding: 'utf8',
  })
  assert.doesNotMatch(gitStatus, /\.phytory\/runtime\//)
})

test('concurrent creation avoids sequence collisions, title edit keeps filename, extensions.<packId> passes through losslessly, and etag conflict is rejected', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-nongit-ws-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const workspaces = new Map([['ws-local', { id: 'ws-local', path: dir, title: 'Non-Git WS' }]])
  const host = await startHostServer(workspaces)
  t.after(() => host.close())

  await apiJson(host.baseUrl, '/thoughtdag/api/phytory/init', {
    method: 'POST',
    body: { workspaceId: 'ws-local' },
  })

  // Create 8 triage items concurrently
  const created = await Promise.all(
    Array.from({ length: 8 }, (_, idx) => apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
      method: 'POST',
      body: {
        workspaceId: 'ws-local',
        kind: 'triage',
        title: `Concurrent Signal ${idx + 1}`,
        body: `Body for item ${idx + 1}`,
        extensions: {
          'domain-alpha': {
            priorityScore: idx + 10,
            nested: { tags: ['raw', `k${idx}`] },
          },
        },
      },
    })),
  )

  for (const res of created) {
    assert.equal(res.status, 201)
  }

  const files = (await readdir(join(dir, '.phytory', 'work', 'triage'))).sort()
  assert.equal(files.length, 8)
  const prefixes = files.map(name => name.slice(0, 3))
  assert.deepEqual(prefixes, ['01-', '02-', '03-', '04-', '05-', '06-', '07-', '08-'])

  // Update title -> filename stays identical, immutable id stays identical, extensions preserved
  const target = created[0].data.item
  const originalPath = target.relativePath
  const updated = await apiJson(host.baseUrl, `/thoughtdag/api/phytory/work-items/${encodeURIComponent(target.id)}`, {
    method: 'PATCH',
    body: {
      workspaceId: 'ws-local',
      expectedEtag: target.etag,
      title: 'Renamed Title After Triage',
      state: 'ready-for-agent',
    },
  })
  assert.equal(updated.status, 200)
  assert.equal(updated.data.item.id, target.id)
  assert.equal(updated.data.item.relativePath, originalPath)
  assert.equal(updated.data.item.title, 'Renamed Title After Triage')
  assert.equal(updated.data.item.state, 'ready-for-agent')
  assert.deepEqual(updated.data.item.extensions, {
    'domain-alpha': {
      priorityScore: 10,
      nested: { tags: ['raw', 'k0'] },
    },
  })

  // Stale etag rejected with 409
  const conflict = await apiJson(host.baseUrl, `/thoughtdag/api/phytory/work-items/${encodeURIComponent(target.id)}`, {
    method: 'PATCH',
    body: {
      workspaceId: 'ws-local',
      expectedEtag: target.etag,
      title: 'Should Fail Conflict',
    },
  })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.data.code, 'ETAG_CONFLICT')

  // Cross-domain invalid state rejected with 400
  const badState = await apiJson(host.baseUrl, `/thoughtdag/api/phytory/work-items/${encodeURIComponent(target.id)}`, {
    method: 'PATCH',
    body: {
      workspaceId: 'ws-local',
      state: 'in_progress',
    },
  })
  assert.equal(badState.status, 400)
})

test('deleting .phytory/runtime/index.sqlite rebuilds deterministically; Wiki anchors mark stale without blocking work items', async t => {
  // 1) Git workspace with Git commit anchor
  const gitDir = await mkdtemp(join(tmpdir(), 'phytory-rebuild-git-'))
  t.after(() => rm(gitDir, { recursive: true, force: true }))
  await writeFile(join(gitDir, 'README.md'), 'v1\n', 'utf8')
  const firstCommit = initGitRepo(gitDir)

  // 2) Non-Git workspace with file hash + work item anchor
  const nonGitDir = await mkdtemp(join(tmpdir(), 'phytory-rebuild-nongit-'))
  t.after(() => rm(nonGitDir, { recursive: true, force: true }))
  await mkdir(join(nonGitDir, 'data'), { recursive: true })
  const initialCsv = 'gene,value\nA,1\n'
  await writeFile(join(nonGitDir, 'data', 'metrics.csv'), initialCsv, 'utf8')
  const initialSha = createHash('sha256').update(initialCsv).digest('hex')

  const workspaces = new Map([
    ['ws-git', { id: 'ws-git', path: gitDir, title: 'Git' }],
    ['ws-nongit', { id: 'ws-nongit', path: nonGitDir, title: 'Non-Git' }],
  ])
  const host = await startHostServer(workspaces)
  t.after(() => host.close())

  await apiJson(host.baseUrl, '/thoughtdag/api/phytory/init', { method: 'POST', body: { workspaceId: 'ws-git' } })
  await apiJson(host.baseUrl, '/thoughtdag/api/phytory/init', { method: 'POST', body: { workspaceId: 'ws-nongit' } })

  // Create effort + 2 dependent decisions in Git workspace
  const effort = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-git', kind: 'effort', title: 'Core Pipeline Map', slug: 'core-map' },
  })
  const d1 = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-git', kind: 'decision', title: 'Pick Normalization', parentSlug: 'core-map', parentId: effort.data.item.id },
  })
  const d2 = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: {
      workspaceId: 'ws-git',
      kind: 'decision',
      title: 'Downstream Calibration',
      parentSlug: 'core-map',
      parentId: effort.data.item.id,
      blockedBy: [d1.data.item.id],
    },
  })

  // Write Wiki page anchored to firstCommit
  await writeFile(
    join(gitDir, '.phytory', 'wiki', 'architecture.md'),
    `---\ntitle: 架构事实\nstatus: current\nanchors:\n  git_commit: ${firstCommit}\n---\n\n## 2026-11-29 — 初始基线\n\n已确认口径。\n`,
    'utf8',
  )

  const snapBefore = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/snapshot?workspaceId=ws-git')
  assert.equal(snapBefore.status, 200)
  assert.deepEqual(snapBefore.data.frontierIds, [d1.data.item.id])
  assert.deepEqual(snapBefore.data.blockedMap, { [d2.data.item.id]: [d1.data.item.id] })
  const wikiBefore = snapBefore.data.wikiPages.find(p => p.slug === 'architecture')
  assert.equal(wikiBefore.derivedStale, false)

  // Advance git HEAD and delete entire .phytory/runtime/
  await writeFile(join(gitDir, 'README.md'), 'v2\n', 'utf8')
  execFileSync('git', ['add', 'README.md'], { cwd: gitDir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'advance'], { cwd: gitDir, stdio: 'ignore' })
  await rm(join(gitDir, '.phytory', 'runtime'), { recursive: true, force: true })
  assert.equal(existsSync(join(gitDir, '.phytory', 'runtime', 'index.sqlite')), false)

  const snapAfter = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/snapshot?workspaceId=ws-git')
  assert.equal(snapAfter.status, 200)
  assert.equal(existsSync(join(gitDir, '.phytory', 'runtime', 'index.sqlite')), true)
  assert.deepEqual(snapAfter.data.frontierIds, [d1.data.item.id])
  assert.deepEqual(snapAfter.data.blockedMap, { [d2.data.item.id]: [d1.data.item.id] })
  const wikiAfter = snapAfter.data.wikiPages.find(p => p.slug === 'architecture')
  assert.equal(wikiAfter.derivedStale, true)
  // Stale wiki NEVER blocks any work item
  assert.equal(snapAfter.data.blockedMap[d1.data.item.id], undefined)

  // Non-Git workspace wiki file hash drift
  const slice = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-nongit', kind: 'spec', title: 'Analysis Spec', slug: 'analysis' },
  })
  const s1 = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-nongit', kind: 'slice', title: 'Run QC', parentSlug: 'analysis', parentId: slice.data.item.id },
  })
  await writeFile(
    join(nonGitDir, '.phytory', 'wiki', 'dataset.md'),
    `---\ntitle: 数据集说明\nstatus: current\nanchors:\n  work_item_ids:\n    - ${s1.data.item.id}\n  files:\n    - path: data/metrics.csv\n      sha256: ${initialSha}\n---\n\n## 2026-11-29 — 数据快照\n`,
    'utf8',
  )
  const ngBefore = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/snapshot?workspaceId=ws-nongit')
  assert.equal(ngBefore.data.wikiPages.find(p => p.slug === 'dataset').derivedStale, false)

  // Mutate anchored CSV file
  await writeFile(join(nonGitDir, 'data', 'metrics.csv'), 'gene,value\nA,2\n', 'utf8')
  const ngAfter = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/snapshot?workspaceId=ws-nongit&rebuild=1')
  assert.equal(ngAfter.data.wikiPages.find(p => p.slug === 'dataset').derivedStale, true)
  assert.deepEqual(ngAfter.data.frontierIds, [s1.data.item.id])
})

test('semantic claim is separated from runtime execution lease and expired locks are reclaimed cleanly', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-locks-ws-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  let aliveSessions = new Set(['sess-live'])
  const workspaces = new Map([['ws-lock', { id: 'ws-lock', path: dir, title: 'Lock WS' }]])
  const host = await startHostServer(workspaces, {
    hostInstanceId: 'host-new',
    isSessionAlive: lease => aliveSessions.has(lease.sessionId),
  })
  t.after(() => host.close())

  await apiJson(host.baseUrl, '/thoughtdag/api/phytory/init', { method: 'POST', body: { workspaceId: 'ws-lock' } })
  const spec = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-lock', kind: 'spec', title: 'Lease Spec', slug: 'lease-spec' },
  })
  const slice = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: {
      workspaceId: 'ws-lock',
      kind: 'slice',
      title: 'Worker Slice',
      parentSlug: 'lease-spec',
      parentId: spec.data.item.id,
      claimedBy: 'agent-owner',
    },
  })
  const workItemId = slice.data.item.id
  const truthBefore = await readFile(join(dir, slice.data.item.relativePath), 'utf8')

  // Acquire execution lease
  const acq = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/locks/acquire', {
    method: 'POST',
    body: {
      workspaceId: 'ws-lock',
      workItemId,
      sessionId: 'sess-live',
      runId: 'run-1',
      ttlMs: 50,
    },
  })
  assert.equal(acq.status, 200)
  assert.equal(existsSync(join(dir, '.phytory', 'runtime', 'locks', `${workItemId}.lock`)), true)

  // Re-entry while active must fail with 409
  const dup = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/locks/acquire', {
    method: 'POST',
    body: { workspaceId: 'ws-lock', workItemId, sessionId: 'sess-other', runId: 'run-2' },
  })
  assert.equal(dup.status, 409)

  // Simulate session exit + timeout -> reclaim removes lock and marks recoverable without touching truth file
  aliveSessions = new Set()
  await new Promise(resolve => setTimeout(resolve, 70))

  const reclaimed = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/locks/reclaim', {
    method: 'POST',
    body: { workspaceId: 'ws-lock' },
  })
  assert.equal(reclaimed.status, 200)
  assert.deepEqual(reclaimed.data.reclaimedIds, [workItemId])
  assert.equal(existsSync(join(dir, '.phytory', 'runtime', 'locks', `${workItemId}.lock`)), false)

  const snap = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/snapshot?workspaceId=ws-lock')
  assert.equal(snap.data.recoverableIds.includes(workItemId), true)
  const truthAfter = await readFile(join(dir, slice.data.item.relativePath), 'utf8')
  assert.equal(truthAfter, truthBefore)
})

test('malformed YAML is preserved untouched and recursive watcher pushes deep subdir edits via SSE', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-watch-ws-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const workspaces = new Map([['ws-watch', { id: 'ws-watch', path: dir, title: 'Watch WS' }]])
  const host = await startHostServer(workspaces, { watcherDebounceMs: 40 })
  t.after(() => host.close())

  await apiJson(host.baseUrl, '/thoughtdag/api/phytory/init', { method: 'POST', body: { workspaceId: 'ws-watch' } })

  // Write a malformed YAML file externally
  const brokenPath = join(dir, '.phytory', 'work', 'triage', '99-broken.md')
  const brokenContent = '---\nid: tri-bad\ntitle: "unclosed\nstate: needs-triage\n---\n\nKeep me intact.\n'
  await writeFile(brokenPath, brokenContent, 'utf8')

  const snapWithBroken = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/snapshot?workspaceId=ws-watch')
  assert.equal(snapWithBroken.data.parseErrors.length, 1)
  assert.equal(snapWithBroken.data.parseErrors[0].line, 3)
  assert.equal(await readFile(brokenPath, 'utf8'), brokenContent)

  // Connect SSE listener and externally add a deep nested work item
  const controller = new AbortController()
  let reader
  t.after(async () => {
    await reader?.cancel().catch(() => {})
    controller.abort()
  })
  const sseRes = await fetch(`${host.baseUrl}/thoughtdag/api/phytory/events?workspaceId=ws-watch`, {
    signal: controller.signal,
  })
  assert.equal(sseRes.status, 200)
  reader = sseRes.body.getReader()
  const decoder = new TextDecoder()

  let buffer = ''
  const readNextEvent = async (timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const idx = buffer.indexOf('\n\n')
      if (idx >= 0) {
        const chunk = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 2)
        const dataLine = chunk.split('\n').find(line => line.startsWith('data: '))
        if (dataLine) return JSON.parse(dataLine.slice(6))
        continue
      }
      const { value, done } = await Promise.race([
        reader.read(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('SSE timeout')), Math.max(50, deadline - Date.now()))),
      ])
      if (done) throw new Error('SSE stream closed early')
      buffer += decoder.decode(value, { stream: true })
    }
    throw new Error('SSE event deadline exceeded')
  }

  // Initial snapshot event
  const firstEvent = await readNextEvent()
  assert.equal(firstEvent.type, 'snapshot')

  // Externally create a deeply nested directory & file (3+ levels below .phytory/)
  const deepDir = join(dir, '.phytory', 'work', 'efforts', 'deep-dive', 'issues')
  await mkdir(deepDir, { recursive: true })
  await writeFile(
    join(deepDir, '01-nested-decision.md'),
    '---\nid: dec-deep01\nschema_version: 1\nkind: decision\ntitle: Deep Nested Decision\nstate: open\nblocked_by: []\nclaimed_by: null\n---\n\nCreated externally.\n',
    'utf8',
  )

  let observedDeep = false
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const ev = await readNextEvent()
    if (ev.type === 'snapshot' && ev.snapshot.workItems.some(item => item.id === 'dec-deep01')) {
      observedDeep = true
      break
    }
  }
  assert.equal(observedDeep, true, 'recursive host watcher must push deep subdir file creation via SSE')
})

test('PATCH work-item rejects dependency cycles, supports legal re-parenting/detaching, rejects cross-type parent, and returns rich 409 diff details', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-writeback-ws-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const workspaces = new Map([['ws-wb', { id: 'ws-wb', path: dir, title: 'Writeback WS' }]])
  const host = await startHostServer(workspaces)
  t.after(() => host.close())

  await apiJson(host.baseUrl, '/thoughtdag/api/phytory/init', { method: 'POST', body: { workspaceId: 'ws-wb' } })

  const effA = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-wb', kind: 'effort', title: 'Map Alpha', slug: 'map-alpha' },
  })
  const effB = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-wb', kind: 'effort', title: 'Map Beta', slug: 'map-beta' },
  })
  const d1 = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-wb', kind: 'decision', title: 'Decision One', parentSlug: 'map-alpha', parentId: effA.data.item.id },
  })
  const d2 = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-wb', kind: 'decision', title: 'Decision Two', parentSlug: 'map-alpha', parentId: effA.data.item.id, blockedBy: [d1.data.item.id] },
  })
  const tri = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-wb', kind: 'triage', title: 'Triage Lead' },
  })

  // Cycle: d1 -> d2 exists; adding d2 -> d1 must fail with 400
  const cycleRes = await apiJson(host.baseUrl, `/thoughtdag/api/phytory/work-items/${encodeURIComponent(d1.data.item.id)}`, {
    method: 'PATCH',
    body: { workspaceId: 'ws-wb', expectedEtag: d1.data.item.etag, blockedBy: [d2.data.item.id] },
  })
  assert.equal(cycleRes.status, 400)
  assert.match(cycleRes.data.error, /循环/)

  // Legal re-parent: move d2 from map-alpha to map-beta
  const oldPath = join(dir, d2.data.item.relativePath)
  const reparentRes = await apiJson(host.baseUrl, `/thoughtdag/api/phytory/work-items/${encodeURIComponent(d2.data.item.id)}`, {
    method: 'PATCH',
    body: {
      workspaceId: 'ws-wb',
      expectedEtag: d2.data.item.etag,
      parentSlug: 'map-beta',
      parentId: effB.data.item.id,
    },
  })
  assert.equal(reparentRes.status, 200)
  assert.equal(reparentRes.data.item.parentSlug, 'map-beta')
  assert.equal(reparentRes.data.item.parentId, effB.data.item.id)
  assert.match(reparentRes.data.item.relativePath, /^\.phytory\/work\/efforts\/map-beta\/issues\/\d{2}-/)
  assert.equal(existsSync(oldPath), false, 'old decision file must be moved atomically')
  assert.equal(existsSync(join(dir, reparentRes.data.item.relativePath)), true)

  // Legal detach: drag d2 out of parent effort frame (parentSlug: null, parentId: null)
  const detachRes = await apiJson(host.baseUrl, `/thoughtdag/api/phytory/work-items/${encodeURIComponent(d2.data.item.id)}`, {
    method: 'PATCH',
    body: {
      workspaceId: 'ws-wb',
      expectedEtag: reparentRes.data.item.etag,
      parentSlug: null,
      parentId: null,
    },
  })
  assert.equal(detachRes.status, 200)
  assert.equal(detachRes.data.item.parentSlug, null)
  assert.equal(detachRes.data.item.parentId, null)

  // Illegal cross-type re-parent: triage item cannot set parentSlug
  const crossTypeRes = await apiJson(host.baseUrl, `/thoughtdag/api/phytory/work-items/${encodeURIComponent(tri.data.item.id)}`, {
    method: 'PATCH',
    body: {
      workspaceId: 'ws-wb',
      parentSlug: 'map-alpha',
      parentId: effA.data.item.id,
    },
  })
  assert.equal(crossTypeRes.status, 400)

  // Rich 409 ETAG_CONFLICT details after external disk edit
  const staleEtag = d1.data.item.etag
  const d1DiskPath = join(dir, d1.data.item.relativePath)
  const diskText = await readFile(d1DiskPath, 'utf8')
  await writeFile(d1DiskPath, diskText.replace('Decision One', 'Externally Edited Title') + '\n外部补充段落\n', 'utf8')

  const conflictRes = await apiJson(host.baseUrl, `/thoughtdag/api/phytory/work-items/${encodeURIComponent(d1.data.item.id)}`, {
    method: 'PATCH',
    body: {
      workspaceId: 'ws-wb',
      expectedEtag: staleEtag,
      title: 'Canvas Local Title',
      body: '画布本地正文',
    },
  })
  assert.equal(conflictRes.status, 409)
  assert.equal(conflictRes.data.code, 'ETAG_CONFLICT')
  assert.equal(conflictRes.data.diskTitle, 'Externally Edited Title')
  assert.match(conflictRes.data.diskBody, /外部补充段落/)
  assert.ok(conflictRes.data.diskEtag && conflictRes.data.diskEtag !== staleEtag)
})

test('open-file route validates workspace boundary and context-pointers route creates repeatable non-blocking pointer artifacts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-open-ptr-ws-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const openedCalls = []
  const workspaces = new Map([['ws-op', { id: 'ws-op', path: dir, title: 'Open WS' }]])
  const host = await startHostServer(workspaces, {
    openFile: async (info) => {
      openedCalls.push(info)
      return { opened: true }
    },
  })
  t.after(() => host.close())

  await apiJson(host.baseUrl, '/thoughtdag/api/phytory/init', { method: 'POST', body: { workspaceId: 'ws-op' } })

  // Write a broken YAML file and invoke open-file
  const relBroken = '.phytory/work/triage/99-broken.md'
  await writeFile(join(dir, relBroken), '---\nid: bad\ntitle: "oops\n---\n', 'utf8')

  const openOk = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/open-file', {
    method: 'POST',
    body: { workspaceId: 'ws-op', relativePath: relBroken },
  })
  assert.equal(openOk.status, 200)
  assert.equal(openOk.data.ok, true)
  assert.equal(openOk.data.opened, true)
  assert.equal(openedCalls.length, 1)
  assert.equal(openedCalls[0].relativePath, relBroken)

  // Path traversal rejected with 400/403
  const openEscape = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/open-file', {
    method: 'POST',
    body: { workspaceId: 'ws-op', relativePath: '../etc/passwd' },
  })
  assert.ok(openEscape.status === 400 || openEscape.status === 403)

  // Context pointer promotion creates distinct numbered artifacts in .phytory/artifacts/handoffs/
  const ptr1 = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/context-pointers', {
    method: 'POST',
    body: {
      workspaceId: 'ws-op',
      title: '自由思考上下文指针 1',
      sourceNodeId: 'n-thought-1',
      summary: '核心探索摘录',
      body: '原始问题与结论摘录。',
    },
  })
  assert.equal(ptr1.status, 201)
  assert.match(ptr1.data.artifact.relativePath, /^\.phytory\/artifacts\/handoffs\/\d{2}-/)
  assert.ok(ptr1.data.snapshot.artifacts.some(a => a.relativePath === ptr1.data.artifact.relativePath))

  const ptr2 = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/context-pointers', {
    method: 'POST',
    body: {
      workspaceId: 'ws-op',
      title: '自由思考上下文指针 2',
      sourceNodeId: 'n-thought-1',
      body: '第二次从同一思维节点升格的上下文指针。',
    },
  })
  assert.equal(ptr2.status, 201)
  assert.notEqual(ptr2.data.artifact.relativePath, ptr1.data.artifact.relativePath)
})
