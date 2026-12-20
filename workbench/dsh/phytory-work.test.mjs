import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { getWorkspaceGitInfo } from './phytory-store.mjs'
import { createPhytoryWorkHandler } from './phytory-work.mjs'
import {
  apiJson,
  buildCleanGitEnv,
  createInMemoryHost,
  createWorkspaceCtx,
  initCleanGitRepo,
  registerLifoAfter,
  withTempWorkspace,
} from './test-host.mjs'

async function startHostServer(workspaceMap, extraConfig = {}) {
  const ctx = createWorkspaceCtx(workspaceMap)
  const { handler, dispose } = createPhytoryWorkHandler(ctx, {
    mountPrefix: '/thoughtdag',
    ...extraConfig,
  })
  const host = createInMemoryHost(handler, { dispose })
  return {
    baseUrl: host,
    openSse: (path, headers) => host.openSse(path, headers),
    close: () => host.close(),
  }
}

function initGitRepo(dir) {
  return initCleanGitRepo(dir, { branch: 'main', commitMessage: 'init' })
}

test('init creates .phytory/ two-layer layout, .gitignore ignoring runtime/, and preserves root GLOSSARY.md & docs/adr/', async t => {
  const dir = await withTempWorkspace(t, { prefix: 'phytory-git-ws-' })

  await writeFile(join(dir, 'GLOSSARY.md'), '# Existing Glossary\n', 'utf8')
  await mkdir(join(dir, 'docs', 'adr'), { recursive: true })
  await writeFile(join(dir, 'docs', 'adr', '0001-keep.md'), '# Keep ADR\n', 'utf8')
  initGitRepo(dir)

  const workspaces = new Map([['ws-git', { id: 'ws-git', path: dir, title: 'Git WS' }]])
  const host = await startHostServer(workspaces)
  registerLifoAfter(t, () => host.close())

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
    env: buildCleanGitEnv(),
  })
  assert.doesNotMatch(gitStatus, /\.phytory\/runtime\//)
})

test('concurrent creation avoids sequence collisions, title edit keeps filename, extensions.<packId> passes through losslessly, and etag conflict is rejected', async t => {
  const dir = await withTempWorkspace(t, { prefix: 'phytory-nongit-ws-' })

  const workspaces = new Map([['ws-local', { id: 'ws-local', path: dir, title: 'Non-Git WS' }]])
  const host = await startHostServer(workspaces)
  registerLifoAfter(t, () => host.close())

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
  const gitDir = await withTempWorkspace(t, { prefix: 'phytory-rebuild-git-' })
  await writeFile(join(gitDir, 'README.md'), 'v1\n', 'utf8')
  const firstCommit = initGitRepo(gitDir)

  // 2) Non-Git workspace with file hash + work item anchor
  const nonGitDir = await withTempWorkspace(t, { prefix: 'phytory-rebuild-nongit-' })
  await mkdir(join(nonGitDir, 'data'), { recursive: true })
  const initialCsv = 'gene,value\nA,1\n'
  await writeFile(join(nonGitDir, 'data', 'metrics.csv'), initialCsv, 'utf8')
  const initialSha = createHash('sha256').update(initialCsv).digest('hex')

  const workspaces = new Map([
    ['ws-git', { id: 'ws-git', path: gitDir, title: 'Git' }],
    ['ws-nongit', { id: 'ws-nongit', path: nonGitDir, title: 'Non-Git' }],
  ])
  const host = await startHostServer(workspaces)
  registerLifoAfter(t, () => host.close())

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
  const gitEnv = buildCleanGitEnv()
  execFileSync('git', ['add', 'README.md'], { cwd: gitDir, stdio: 'ignore', env: gitEnv })
  execFileSync('git', ['commit', '-m', 'advance'], { cwd: gitDir, stdio: 'ignore', env: gitEnv })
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
  const dir = await withTempWorkspace(t, { prefix: 'phytory-locks-ws-' })

  let fakeNow = Date.now()
  let aliveSessions = new Set(['sess-live'])
  const workspaces = new Map([['ws-lock', { id: 'ws-lock', path: dir, title: 'Lock WS' }]])
  const host = await startHostServer(workspaces, {
    hostInstanceId: 'host-new',
    now: () => fakeNow,
    isSessionAlive: lease => aliveSessions.has(lease.sessionId),
  })
  registerLifoAfter(t, () => host.close())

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
  fakeNow += 100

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
  const dir = await withTempWorkspace(t, { prefix: 'phytory-watch-ws-' })

  const workspaces = new Map([['ws-watch', { id: 'ws-watch', path: dir, title: 'Watch WS' }]])
  const host = await startHostServer(workspaces, { watcherDebounceMs: 40 })
  registerLifoAfter(t, () => host.close())

  await apiJson(host.baseUrl, '/thoughtdag/api/phytory/init', { method: 'POST', body: { workspaceId: 'ws-watch' } })

  // Write a malformed YAML file externally
  const brokenPath = join(dir, '.phytory', 'work', 'triage', '99-broken.md')
  const brokenContent = '---\nid: tri-bad\ntitle: "unclosed\nstate: needs-triage\n---\n\nKeep me intact.\n'
  await writeFile(brokenPath, brokenContent, 'utf8')

  const snapWithBroken = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/snapshot?workspaceId=ws-watch')
  assert.equal(snapWithBroken.data.parseErrors.length, 1)
  assert.equal(snapWithBroken.data.parseErrors[0].line, 3)
  assert.equal(await readFile(brokenPath, 'utf8'), brokenContent)

  // Connect in-memory SSE listener and externally add a deep nested work item
  const sse = await host.openSse('/thoughtdag/api/phytory/events?workspaceId=ws-watch')
  registerLifoAfter(t, () => sse.close())
  assert.equal(sse.status, 200)

  // Initial snapshot event
  const firstEvent = await sse.readNextEvent()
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
    const ev = await sse.readNextEvent()
    if (ev.type === 'snapshot' && ev.snapshot.workItems.some(item => item.id === 'dec-deep01')) {
      observedDeep = true
      break
    }
  }
  assert.equal(observedDeep, true, 'recursive host watcher must push deep subdir file creation via SSE')
})

test('PATCH work-item rejects dependency cycles, supports legal re-parenting/detaching, rejects cross-type parent, and returns rich 409 diff details', async t => {
  const dir = await withTempWorkspace(t, { prefix: 'phytory-writeback-ws-' })

  const workspaces = new Map([['ws-wb', { id: 'ws-wb', path: dir, title: 'Writeback WS' }]])
  const host = await startHostServer(workspaces)
  registerLifoAfter(t, () => host.close())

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
  const dir = await withTempWorkspace(t, { prefix: 'phytory-open-ptr-ws-' })

  const openedCalls = []
  const workspaces = new Map([['ws-op', { id: 'ws-op', path: dir, title: 'Open WS' }]])
  const host = await startHostServer(workspaces, {
    openFile: async (info) => {
      openedCalls.push(info)
      return { opened: true }
    },
  })
  registerLifoAfter(t, () => host.close())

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

test('getWorkspaceGitInfo skips git subprocesses for non-git workspaces and supports execFileFn/gitInfo adapters', async t => {
  const dir = await withTempWorkspace(t, { prefix: 'phytory-gitinfo-seam-' })

  // Non-git temp dir returns isGitRepo: false via .git ancestor check without needing git
  const nonGit = await getWorkspaceGitInfo(dir)
  assert.equal(nonGit.isGitRepo, false)
  assert.equal(nonGit.gitHead, null)

  // Explicit gitInfo override
  const overridden = await getWorkspaceGitInfo(dir, { gitInfo: { isGitRepo: true, gitHead: 'abc1234' } })
  assert.equal(overridden.isGitRepo, true)
  assert.equal(overridden.gitHead, 'abc1234')

  // Injected execFileFn seam
  const calls = []
  const mocked = await getWorkspaceGitInfo(dir, {
    execFileFn: async (cmd, args) => {
      calls.push([cmd, ...args])
      if (args.includes('--is-inside-work-tree')) return { stdout: 'true\n', stderr: '' }
      return { stdout: 'deadbeef\n', stderr: '' }
    },
  })
  assert.equal(mocked.isGitRepo, true)
  assert.equal(mocked.gitHead, 'deadbeef')
  assert.equal(calls.length, 2)
})

test('pure-Chinese and duplicate auto-derived spec/effort titles allocate distinct non-colliding slugs while explicit colliding slug still returns 409', async t => {
  const dir = await withTempWorkspace(t, { prefix: 'phytory-zh-slug-' })
  const workspaces = new Map([['ws-zh', { id: 'ws-zh', path: dir, title: 'ZH WS' }]])
  const host = await startHostServer(workspaces)
  registerLifoAfter(t, () => host.close())

  await apiJson(host.baseUrl, '/thoughtdag/api/phytory/init', {
    method: 'POST',
    body: { workspaceId: 'ws-zh' },
  })

  // 1) Two distinct pure-Chinese specs -> distinct non-'spec' slugs & directories
  const s1 = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-zh', kind: 'spec', title: '介绍一下这个数据 — 规格' },
  })
  const s2 = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-zh', kind: 'spec', title: '数据质量核查 — 规格' },
  })
  assert.equal(s1.status, 201)
  assert.equal(s2.status, 201)
  assert.match(s1.data.item.slug, /^spec-[0-9a-f]{8}$/)
  assert.match(s2.data.item.slug, /^spec-[0-9a-f]{8}$/)
  assert.notEqual(s1.data.item.slug, 'spec')
  assert.notEqual(s2.data.item.slug, 'spec')
  assert.notEqual(s1.data.item.slug, s2.data.item.slug)
  assert.notEqual(s1.data.item.relativePath, s2.data.item.relativePath)

  // 2) Duplicate identical pure-Chinese titles (including concurrent creates) auto-suffix without 409
  const dupCreates = await Promise.all([
    apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
      method: 'POST',
      body: { workspaceId: 'ws-zh', kind: 'spec', title: '介绍一下这个数据 — 规格' },
    }),
    apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
      method: 'POST',
      body: { workspaceId: 'ws-zh', kind: 'spec', title: '介绍一下这个数据 — 规格' },
    }),
  ])
  for (const res of dupCreates) {
    assert.equal(res.status, 201)
  }
  const allSpecSlugs = [s1, s2, ...dupCreates].map(r => r.data.item.slug)
  assert.equal(new Set(allSpecSlugs).size, 4)
  assert.deepEqual(
    dupCreates.map(r => r.data.item.slug).sort(),
    [`${s1.data.item.slug}-2`, `${s1.data.item.slug}-3`],
  )
  const frameIds = allSpecSlugs.map(slug => `work-frame:spec:${slug}`)
  assert.equal(new Set(frameIds).size, 4)

  // 3) Same-prefix mixed-ASCII titles also avoid 409 via auto-suffix
  const mix1 = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-zh', kind: 'spec', title: 'RNA-seq 质控方案' },
  })
  const mix2 = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-zh', kind: 'spec', title: 'RNA-seq 差异分析' },
  })
  assert.equal(mix1.status, 201)
  assert.equal(mix2.status, 201)
  assert.equal(mix1.data.item.slug, 'rna-seq')
  assert.equal(mix2.data.item.slug, 'rna-seq-2')

  // 4) Duplicate pure-Chinese efforts auto-allocate distinct directories
  const eff1 = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-zh', kind: 'effort', title: '样本质量探索' },
  })
  const eff2 = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-zh', kind: 'effort', title: '样本质量探索' },
  })
  assert.equal(eff1.status, 201)
  assert.equal(eff2.status, 201)
  assert.match(eff1.data.item.slug, /^effort-[0-9a-f]{8}$/)
  assert.equal(eff2.data.item.slug, `${eff1.data.item.slug}-2`)

  // 5) Explicit caller-pinned colliding slug MUST preserve 409
  const pinned1 = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-zh', kind: 'spec', title: '显式固定标识一', slug: 'pinned-spec' },
  })
  assert.equal(pinned1.status, 201)
  const pinned2 = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/work-items', {
    method: 'POST',
    body: { workspaceId: 'ws-zh', kind: 'spec', title: '显式固定标识二', slug: 'pinned-spec' },
  })
  assert.equal(pinned2.status, 409)
})

test('retired /thoughtdag/api/phytory/diagnostics/probes route returns 404', async t => {
  const dir = await withTempWorkspace(t, { prefix: 'phytory-probes-retired-' })
  const workspaces = new Map([['ws-p', { id: 'ws-p', path: dir, title: 'P' }]])
  const host = await startHostServer(workspaces)
  registerLifoAfter(t, () => host.close())

  const res = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/diagnostics/probes')
  assert.equal(res.status, 404)
})
