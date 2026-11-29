import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { initPhytoryWorkspace } from './phytory-store.mjs'
import { createPhytoryHandoffHandler } from './phytory-handoff.mjs'

async function snapshotDirTree(dir) {
  const out = []
  async function walk(current, prefix = '') {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => [])
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const full = join(current, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        out.push(`D:${rel}`)
        await walk(full, rel)
      } else {
        const st = await stat(full)
        out.push(`F:${rel}:${st.size}:${Math.floor(st.mtimeMs)}`)
      }
    }
  }
  await walk(dir)
  return out
}

async function startHandoffTestServer(wsDir, extra = {}) {
  const createdSessions = []
  const promptedTurns = []
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: (id) => (id === 'ws-handoff' ? { id: 'ws-handoff', path: wsDir, title: 'Handoff WS' } : undefined),
          list: () => [{ id: 'ws-handoff', path: wsDir, title: 'Handoff WS' }],
        }
      }
      if (name === 'sessionController') {
        return {
          async create(opts) {
            const sessionId = `fresh-sess-${createdSessions.length + 1}`
            createdSessions.push({ sessionId, ...opts })
            return { sessionId }
          },
          async prompt(sessionId, blocks, mode) {
            promptedTurns.push({ sessionId, blocks, mode })
            return { accepted: true }
          },
        }
      }
      return undefined
    },
  }

  const { handler } = createPhytoryHandoffHandler(ctx, extra)
  const server = createServer((req, res) => handler(req, res))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}/thoughtdag/api/phytory-handoff`

  async function reqJson(method, path, body) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        origin: `http://127.0.0.1:${port}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    return { status: res.status, data: await res.json() }
  }

  return {
    server,
    reqJson,
    createdSessions,
    promptedTurns,
    async close() {
      await new Promise(resolve => server.close(resolve))
    },
  }
}

test('POST /wait-what aligns with root GLOSSARY.md and Learning Track local glossary with ZERO disk writes', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-waitwhat-'))
  try {
    await initPhytoryWorkspace(wsDir)
    await writeFile(join(wsDir, 'GLOSSARY.md'), [
      '# Phytory',
      '',
      '**前沿（Frontier）**:',
      '前置条件已全部结案、尚未认领且当前可直接推进的开放项集合。',
      '_Avoid_: 待办列表',
    ].join('\n'), 'utf8')
    await mkdir(join(wsDir, '.phytory', 'artifacts', 'learning', 'stats-101'), { recursive: true })
    await writeFile(join(wsDir, '.phytory', 'artifacts', 'learning', 'stats-101', 'glossary.md'), [
      '# Stats 101 Glossary',
      '',
      '**前沿（Frontier）**:',
      '本课程里特指已经完成清洗、等待显著性检验的数据批次。',
    ].join('\n'), 'utf8')

    const beforeTree = await snapshotDirTree(wsDir)
    const srv = await startHandoffTestServer(wsDir)
    try {
      const rootRes = await srv.reqJson('POST', '/wait-what', {
        workspaceId: 'ws-handoff',
        query: '前沿是什么意思？',
        contextText: '这张切片目前在前沿中。',
      })
      assert.equal(rootRes.status, 200)
      assert.equal(rootRes.data.zeroDiskWrite, true)
      assert.equal(rootRes.data.zeroNewNode, true)
      assert.equal(rootRes.data.matchedTerms[0].source, 'root-glossary')
      assert.match(rootRes.data.explanation, /前置条件已全部结案/)

      const learningRes = await srv.reqJson('POST', '/wait-what', {
        workspaceId: 'ws-handoff',
        learningTrackSlug: 'stats-101',
        query: '请解释一下前沿',
        contextText: '请检查当前前沿。',
      })
      assert.equal(learningRes.status, 200)
      assert.equal(learningRes.data.zeroDiskWrite, true)
      assert.equal(learningRes.data.matchedTerms[0].source, 'learning-glossary')
      assert.equal(learningRes.data.localDiffs.length, 1)
      assert.match(learningRes.data.explanation, /与项目术语表.*差异/)

      const afterTree = await snapshotDirTree(wsDir)
      assert.deepEqual(afterTree, beforeTree, '/wait-what MUST NOT create or modify any file on disk')
    } finally {
      await srv.close()
    }
  } finally {
    await rm(wsDir, { recursive: true, force: true })
  }
})

test('/handoff creates redacted pointer packet in .phytory/runtime/handoffs, supports one-click archive, Fresh continue, and $TMPDIR export', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-handoff-ws-'))
  const exportRoot = await mkdtemp(join(tmpdir(), 'phytory-handoff-tmp-'))
  try {
    await initPhytoryWorkspace(wsDir)
    const srv = await startHandoffTestServer(wsDir, { exportTmpDir: exportRoot })
    try {
      // 1. Create runtime handoff packet (redacted, default .phytory/runtime/handoffs/)
      const created = await srv.reqJson('POST', '/create', {
        workspaceId: 'ws-handoff',
        sourceNodeId: 'thought-99',
        sourceSessionId: 'sess-old-1',
        title: '交接：阶段收口准备进规格',
        summary: '完成调研，注意移除 /Users/alice/dev/.env 中的 sk-live-secret9999999999999 和 http://10.1.2.3:8080。',
        currentState: ['决策票 dec-a1 已结案'],
        nextSteps: ['阅读 .phytory/wiki/index.md 并启动 /to-spec'],
        pointers: [
          { label: '百科索引', ref: '.phytory/wiki/index.md', kind: 'wiki' },
        ],
        suggestedSkills: [
          { skill: 'to-spec', reason: '冻结规格与验证接缝' },
        ],
      })
      assert.equal(created.status, 201)
      assert.equal(created.data.storageTier, 'runtime')
      assert.match(created.data.relativePath, /^\.phytory\/runtime\/handoffs\/.+\.md$/)
      assert.ok(created.data.packet.redactionSummary.totalRedacted >= 3)
      assert.doesNotMatch(created.data.markdown, /sk-live-secret/)
      assert.doesNotMatch(created.data.markdown, /10\.1\.2\.3/)
      assert.doesNotMatch(created.data.markdown, /\/Users\/alice\//)

      const diskRuntimeFile = join(wsDir, created.data.relativePath)
      assert.equal(existsSync(diskRuntimeFile), true)
      const diskContent = await readFile(diskRuntimeFile, 'utf8')
      assert.doesNotMatch(diskContent, /sk-live-secret/)

      // 2. Exit 1: In-app Fresh top-level session launch with provenance metadata
      const continued = await srv.reqJson('POST', '/continue', {
        workspaceId: 'ws-handoff',
        relativePath: created.data.relativePath,
        sourceNodeId: 'thought-99',
      })
      assert.equal(continued.status, 201)
      assert.equal(continued.data.sessionId, 'fresh-sess-1')
      assert.equal(continued.data.provenance.edgeRole, 'provenance')
      assert.equal(continued.data.provenance.sourceNodeId, 'thought-99')
      assert.equal(srv.createdSessions.length, 1)
      assert.equal(srv.createdSessions[0].cwd, wsDir)
      assert.equal(srv.promptedTurns.length, 1)
      assert.match(srv.promptedTurns[0].blocks[0].text, /## Suggested skills/)

      // 3. Exit 2: Export redacted Markdown to $TMPDIR
      const exported = await srv.reqJson('POST', '/export', {
        workspaceId: 'ws-handoff',
        relativePath: created.data.relativePath,
      })
      assert.equal(exported.status, 200)
      assert.ok(exported.data.exportPath.startsWith(exportRoot))
      assert.equal(existsSync(exported.data.exportPath), true)
      const exportedText = await readFile(exported.data.exportPath, 'utf8')
      assert.doesNotMatch(exportedText, /sk-live-secret/)
      assert.match(exportedText, /## Suggested skills/)

      // 4. One-click archive from .phytory/runtime/handoffs/ -> .phytory/artifacts/handoffs/
      const archived = await srv.reqJson('POST', '/archive', {
        workspaceId: 'ws-handoff',
        relativePath: created.data.relativePath,
      })
      assert.equal(archived.status, 200)
      assert.equal(archived.data.storageTier, 'artifact')
      assert.match(archived.data.relativePath, /^\.phytory\/artifacts\/handoffs\/.+\.md$/)
      assert.equal(existsSync(join(wsDir, archived.data.relativePath)), true)

      // 5. Unbound workspace handoff falls back cleanly to $TMPDIR
      const unbound = await srv.reqJson('POST', '/create', {
        title: '无工作区临时交接',
        summary: '仅导出给合作者，token ghp_abcdefghijklmnopqrstuvwxyz123456 必须脱敏',
        suggestedSkills: ['ask-phytory'],
      })
      assert.equal(unbound.status, 201)
      assert.equal(unbound.data.storageTier, 'tmpdir')
      assert.ok(unbound.data.exportPath.startsWith(exportRoot))
      assert.doesNotMatch(unbound.data.markdown, /ghp_abcdef/)
    } finally {
      await srv.close()
    }
  } finally {
    await rm(wsDir, { recursive: true, force: true })
    await rm(exportRoot, { recursive: true, force: true })
  }
})
