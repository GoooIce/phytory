import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createPhytoryDomainDocsHandler } from './phytory-domain-docs.mjs'

const INITIAL_GLOSSARY = `# Phytory Test Project

## Language

### 核心概念

**前沿（Frontier）**:
前置条件已全部结案、尚未认领且当前可直接推进的开放项集合。
_Avoid_: 待办列表、活跃任务全集
`

const INITIAL_ADR_0001 = `---
status: accepted
---

# 同画布双层融合与本地真源确定性投影

我们决定在同画布共存思维节点与工作项投影节点。
`

async function startDomainDocsHost(wsDir, workspaceId = 'ws-domain-1') {
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: id => (id === workspaceId ? { id: workspaceId, path: wsDir, title: 'Domain WS' } : undefined),
          list: () => [{ id: workspaceId, path: wsDir, title: 'Domain WS' }],
        }
      }
      return undefined
    },
  }
  const { handler } = createPhytoryDomainDocsHandler(ctx, { mountPrefix: '/thoughtdag' })
  const server = createServer((req, res) => void handler(req, res))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`
  return {
    baseUrl,
    workspaceId,
    async close() {
      server.closeAllConnections?.()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

async function apiJson(baseUrl, path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      origin: baseUrl,
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(options.headers ?? {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  })
  const data = await res.json().catch(() => null)
  return { status: res.status, data }
}

test('atomically appends a new glossary term, returns receipt with diff, and supports one-click undo', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-domain-glossary-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'GLOSSARY.md'), INITIAL_GLOSSARY, 'utf8')

  const host = await startDomainDocsHost(dir)
  t.after(() => host.close())

  const applyRes = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/domain-docs/apply', {
    method: 'POST',
    body: {
      workspaceId: host.workspaceId,
      nodeId: 'n-grill-1',
      sessionId: 'sess-grill-1',
      proposal: {
        target: 'glossary',
        action: 'add',
        section: '核心概念',
        term: '破雾快照（Fog Snapshot）',
        definition: '记录探索地图尚未明确条目与排除范围边界的结构化快照。',
        avoid: ['虚线草稿卡', '待办堆'],
      },
    },
  })

  assert.equal(applyRes.status, 200)
  assert.equal(applyRes.data.receipt.target, 'glossary')
  assert.equal(applyRes.data.receipt.relativePath, 'GLOSSARY.md')
  assert.equal(applyRes.data.receipt.undone, false)
  assert.ok(applyRes.data.receipt.diff.addedCount >= 3)

  const diskAfterAdd = await readFile(join(dir, 'GLOSSARY.md'), 'utf8')
  assert.match(diskAfterAdd, /\*\*破雾快照（Fog Snapshot）\*\*:/)
  assert.match(diskAfterAdd, /_Avoid_: 虚线草稿卡、待办堆/)

  // One-click undo restores exact previous content
  const undoRes = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/domain-docs/undo', {
    method: 'POST',
    body: {
      workspaceId: host.workspaceId,
      receiptId: applyRes.data.receipt.receiptId,
    },
  })
  assert.equal(undoRes.status, 200)
  assert.equal(undoRes.data.receipt.undone, true)

  const diskAfterUndo = await readFile(join(dir, 'GLOSSARY.md'), 'utf8')
  assert.equal(diskAfterUndo, INITIAL_GLOSSARY)
})

test('hard-blocks redefining an existing glossary term with 409 conflict until explicitly authorized', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-domain-conflict-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'GLOSSARY.md'), INITIAL_GLOSSARY, 'utf8')

  const host = await startDomainDocsHost(dir)
  t.after(() => host.close())

  const proposal = {
    target: 'glossary',
    action: 'revise',
    term: '前沿（Frontier）',
    definition: '所有未结案的工作项全集（新口径）。',
    avoid: ['已完成项'],
  }

  // Unauthorized write MUST be hard-blocked with 409 and leave disk completely untouched
  const blocked = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/domain-docs/apply', {
    method: 'POST',
    body: { workspaceId: host.workspaceId, proposal },
  })
  assert.equal(blocked.status, 409)
  assert.equal(blocked.data.code, 'DOMAIN_DOC_CONFLICT')
  assert.equal(blocked.data.conflicts[0].kind, 'glossary_term_conflict')
  assert.equal(blocked.data.conflicts[0].filePath, 'GLOSSARY.md')
  assert.equal(blocked.data.conflicts[0].lineNumber, 7)
  assert.equal(await readFile(join(dir, 'GLOSSARY.md'), 'utf8'), INITIAL_GLOSSARY)

  // Explicit authorization proceeds atomically
  const authorized = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/domain-docs/apply', {
    method: 'POST',
    body: {
      workspaceId: host.workspaceId,
      proposal,
      authorizeRevision: true,
    },
  })
  assert.equal(authorized.status, 200)
  const diskRevised = await readFile(join(dir, 'GLOSSARY.md'), 'utf8')
  assert.match(diskRevised, /所有未结案的工作项全集（新口径）/)
})

test('hard-blocks conflicting ADR until authorized supersede, creates new ADR, marks old ADR superseded, and undo reverts both', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-domain-adr-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'docs', 'adr'), { recursive: true })
  const adr1Path = join(dir, 'docs', 'adr', '0001-dual-layer-canvas-truth-projection.md')
  await writeFile(adr1Path, INITIAL_ADR_0001, 'utf8')

  const host = await startDomainDocsHost(dir)
  t.after(() => host.close())

  const proposal = {
    target: 'adr',
    action: 'supersede',
    adrTitle: '采用双页签分离画布与依赖图',
    adrSlug: 'split-canvas-and-dag',
    adrDecision: '把工作项 DAG 从思维导图画布分离到独立页签。',
    consideredOptions: ['保留同画布融合', '采用双页签分离'],
    consequences: ['需额外维护跨页签跳转'],
    conflictsWithAdr: '0001-dual-layer-canvas-truth-projection.md',
  }

  // Unauthorized write MUST hard block
  const blocked = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/domain-docs/apply', {
    method: 'POST',
    body: { workspaceId: host.workspaceId, proposal },
  })
  assert.equal(blocked.status, 409)
  assert.equal(blocked.data.code, 'DOMAIN_DOC_CONFLICT')
  assert.equal(blocked.data.conflicts[0].adrFileName, '0001-dual-layer-canvas-truth-projection.md')
  assert.equal(await readFile(adr1Path, 'utf8'), INITIAL_ADR_0001)
  assert.equal(existsSync(join(dir, 'docs', 'adr', '0002-split-canvas-and-dag.md')), false)

  // Authorized supersede writes 0002 and marks 0001 superseded
  const applied = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/domain-docs/apply', {
    method: 'POST',
    body: {
      workspaceId: host.workspaceId,
      proposal,
      authorizeSupersede: true,
    },
  })
  assert.equal(applied.status, 200)
  assert.equal(applied.data.receipt.relativePath, 'docs/adr/0002-split-canvas-and-dag.md')
  assert.equal(applied.data.receipt.secondaryPath, 'docs/adr/0001-dual-layer-canvas-truth-projection.md')

  const adr2Content = await readFile(join(dir, 'docs', 'adr', '0002-split-canvas-and-dag.md'), 'utf8')
  const adr1After = await readFile(adr1Path, 'utf8')
  assert.match(adr2Content, /status: accepted/)
  assert.match(adr2Content, /supersedes: 0001-dual-layer-canvas-truth-projection\.md/)
  assert.match(adr1After, /status: superseded/)
  assert.match(adr1After, /superseded_by: 0002-split-canvas-and-dag\.md/)

  // One-click undo deletes 0002 and restores 0001 to accepted
  const undone = await apiJson(host.baseUrl, '/thoughtdag/api/phytory/domain-docs/undo', {
    method: 'POST',
    body: {
      workspaceId: host.workspaceId,
      receiptId: applied.data.receipt.receiptId,
    },
  })
  assert.equal(undone.status, 200)
  assert.equal(existsSync(join(dir, 'docs', 'adr', '0002-split-canvas-and-dag.md')), false)
  assert.equal(await readFile(adr1Path, 'utf8'), INITIAL_ADR_0001)
})
