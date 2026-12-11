import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { Readable } from 'node:stream'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'
import { discoverWorkspaceChecks, runBrake1Guardrails } from './phytory-brake1.mjs'
import { createPhytoryRetroHandler } from './phytory-retro.mjs'
import { initPhytoryWorkspace } from './phytory-store.mjs'
import { readWorkspaceWikiIndex } from './phytory-wiki.mjs'

const execFileAsync = promisify(execFile)
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

async function git(cwd, args) {
  return execFileAsync('git', args, { cwd, timeout: 10_000 })
}

async function startRetroServer(wsDir, workspaceId = 'ws-retro') {
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return { get: (id) => (id === workspaceId ? { id: workspaceId, path: wsDir } : undefined) }
      }
      return undefined
    },
  }
  const { handler } = createPhytoryRetroHandler(ctx, { mountPrefix: '/thoughtdag' })
  return {
    async reqJson(method, path, body) {
      const req = Object.assign(Readable.from(body === undefined ? [] : [JSON.stringify(body)]), {
        method,
        url: `/thoughtdag/api/phytory-retro${path}`,
        headers: { host: 'localhost', origin: 'http://localhost' },
      })
      let status
      let data
      await handler(req, {
        writeHead(code) { status = code },
        end(text) { data = JSON.parse(text) },
      })
      return { status, data }
    },
    async close() {},
  }
}

test('Fresh read-only /retro redacts logs, persists artifact, writes ONLY checked items, wires .phytory/checks into Brake 1, and gates .git/hooks with secondary confirmation', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-retro-git-'))
  try {
    // Initialize a real Git repo
    await git(wsDir, ['init', '-b', 'main'])
    await git(wsDir, ['config', 'user.email', 'retro@example.com'])
    await git(wsDir, ['config', 'user.name', 'Retro Test'])
    await initPhytoryWorkspace(wsDir)

    await writeFile(
      join(wsDir, 'AGENTS.md'),
      '# Agents\n\n- 请尽量注意代码质量，不要犯错。\n- 运行测试前先核对验证接缝。\n',
      'utf8',
    )
    await writeFile(
      join(wsDir, 'CODING_STANDARDS.md'),
      '# Coding Standards\n\n- Keep modules clean.\n',
      'utf8',
    )
    await writeFile(
      join(wsDir, 'GLOSSARY.md'),
      '# Glossary\n\n## Language\n\n### 核心术语\n\n**已存在术语**:\n这是既有定义。\n',
      'utf8',
    )
    await mkdir(join(wsDir, 'results'), { recursive: true })
    await writeFile(join(wsDir, 'results', 'summary.csv'), 'metric,val\nacc,0.95\n', 'utf8')
    await git(wsDir, ['add', '-A'])
    await git(wsDir, ['commit', '-m', 'init'])

    const srv = await startRetroServer(wsDir)
    try {
      // 1. Run Fresh read-only /retro
      const runRes = await srv.reqJson('POST', '/run', {
        workspaceId: 'ws-retro',
        slug: 'phase-retro',
        title: '阶段复盘与门禁沉淀',
        sessionLogs: [
          `Path ${wsDir}/results/summary.csv failed with Authorization: Bearer sk-live-99998888777766665555`,
          'Detected MOCK_PLACEHOLDER inside results/summary.csv during review.',
        ],
        customProposals: [
          {
            id: 'add-glossary-term',
            severity: 'medium',
            kind: 'glossary',
            targetKind: 'glossary',
            targetPath: 'GLOSSARY.md',
            title: '补充复盘新术语：确定性回写契约',
            rationale: '明确只有经用户勾选批准的提案才能落盘。',
            glossaryProposal: {
              term: '确定性回写契约',
              section: '核心术语',
              definition: '仅对用户逐条勾选批准的复盘提案执行原子写盘的约束。',
              avoid: ['自动回写'],
            },
          },
          {
            id: 'conflict-glossary-term',
            severity: 'low',
            kind: 'glossary',
            targetKind: 'glossary',
            targetPath: 'GLOSSARY.md',
            title: '尝试修改既有术语：已存在术语',
            rationale: '验证术语表冲突拦截。',
            glossaryProposal: {
              term: '已存在术语',
              section: '核心术语',
              definition: '试图覆盖的新定义。',
            },
          },
          {
            id: 'unchecked-standards-note',
            severity: 'low',
            kind: 'rule-add',
            targetKind: 'coding-standards',
            targetPath: 'CODING_STANDARDS.md',
            title: '未勾选的规范补充（绝不应写盘）',
            rationale: '用户未勾选此项时 CODING_STANDARDS.md 必须保持原样。',
            beforeContent: '# Coding Standards\n\n- Keep modules clean.\n',
            afterContent: '# Coding Standards\n\n- Keep modules clean.\n- UNCHECKED_SHOULD_NOT_WRITE\n',
          },
          {
            id: 'wiki-retro-note',
            severity: 'medium',
            kind: 'wiki',
            targetKind: 'wiki',
            targetPath: '.phytory/wiki/retro-lessons.md',
            title: '沉淀阶段经验到工作区百科',
            rationale: '将本次复盘结论记入工作区百科供后续会话复用。',
            wikiDigest: {
              topicSlug: 'retro-lessons',
              topicTitle: '复盘经验沉淀',
              summary: '优先把占位符校验落成刹车 1 确定性门禁',
              bullets: ['机械性问题落盘 .phytory/checks/'],
            },
          },
          {
            id: 'optional-pre-commit-hook',
            severity: 'low',
            kind: 'git-hook',
            targetKind: 'git-hook',
            targetPath: '.git/hooks/pre-commit',
            title: '可选：安装本地 Git pre-commit 钩子（需二次勾选）',
            rationale: '仅在用户明确二次勾选后才允许写入本地 .git/hooks/pre-commit。',
            beforeContent: '',
            afterContent: '#!/usr/bin/env sh\n# phytory-retro-pre-commit\nexit 0\n',
          },
        ],
      })

      assert.equal(runRes.status, 201)
      const retro = runRes.data.retro
      assert.equal(retro.freshReadOnly, true)
      assert.equal(retro.isGitRepo, true)
      assert.ok(retro.redaction.redactedCount >= 2)
      assert.match(retro.artifactPath, /^\.phytory\/artifacts\/retros\/\d{4}-\d{2}-\d{2}-phase-retro\.md$/)
      assert.equal(existsSync(join(wsDir, retro.artifactPath)), true)
      const artifactRaw = await readFile(join(wsDir, retro.artifactPath), 'utf8')
      assert.doesNotMatch(artifactRaw, /sk-live-99998888777766665555/)
      assert.equal(artifactRaw.includes(wsDir), false)

      // Verify zero silent writes occurred during read-only /retro run
      assert.equal(existsSync(join(wsDir, '.phytory', 'checks', 'retro-no-mock-placeholder.json')), false)
      assert.equal(existsSync(join(wsDir, '.git', 'hooks', 'pre-commit')), false)
      const agentsBefore = await readFile(join(wsDir, 'AGENTS.md'), 'utf8')
      assert.match(agentsBefore, /不要犯错/)

      // Verify severity sorting: critical first
      assert.equal(retro.proposals[0].severity, 'critical')
      assert.equal(retro.proposals[0].id, 'guardrail-no-mock-placeholder')

      // 2. Apply ONLY selected proposals; include conflict-glossary-term WITHOUT auth and pre-commit WITHOUT secondary confirm
      const applyRes = await srv.reqJson('POST', `/${encodeURIComponent(retro.slug)}/apply`, {
        workspaceId: 'ws-retro',
        approvedIds: [
          'guardrail-no-mock-placeholder',
          'cleanup-noop-agents',
          'add-glossary-term',
          'conflict-glossary-term',
          'wiki-retro-note',
          'optional-pre-commit-hook',
        ],
        secondaryConfirmedIds: [],
      })
      assert.equal(applyRes.status, 200)
      assert.deepEqual(
        applyRes.data.applied.map(a => a.id).sort(),
        ['add-glossary-term', 'cleanup-noop-agents', 'guardrail-no-mock-placeholder', 'wiki-retro-note'],
      )
      // Pre-commit blocked because secondaryConfirmedIds did not include it; conflict-glossary-term blocked by #39 guard
      assert.ok(applyRes.data.blocked.some(b => b.id === 'optional-pre-commit-hook' && b.code === 'RETRO_SECONDARY_CONFIRM_REQUIRED'))
      assert.ok(applyRes.data.blocked.some(b => b.id === 'conflict-glossary-term' && b.code === 'DOMAIN_DOC_CONFLICT'))

      // Verify disk state: checked items written, unchecked & blocked items UNTOUCHED
      assert.equal(existsSync(join(wsDir, '.phytory', 'checks', 'retro-no-mock-placeholder.json')), true)
      assert.equal(existsSync(join(wsDir, '.git', 'hooks', 'pre-commit')), false)
      const agentsAfter = await readFile(join(wsDir, 'AGENTS.md'), 'utf8')
      assert.doesNotMatch(agentsAfter, /不要犯错/)
      const standardsAfter = await readFile(join(wsDir, 'CODING_STANDARDS.md'), 'utf8')
      assert.doesNotMatch(standardsAfter, /UNCHECKED_SHOULD_NOT_WRITE/)
      const glossaryAfter = await readFile(join(wsDir, 'GLOSSARY.md'), 'utf8')
      assert.match(glossaryAfter, /确定性回写契约/)
      assert.doesNotMatch(glossaryAfter, /试图覆盖的新定义/)
      assert.equal(existsSync(join(wsDir, '.phytory', 'wiki', 'retro-lessons.md')), true)
      const wiki = await readWorkspaceWikiIndex(wsDir)
      assert.match(wiki.content, /retro-lessons\.md/)
      assert.ok(wiki.pages.some(page => page.relativePath === '.phytory/wiki/retro-lessons.md'))

      // 3. Verify the persisted `.phytory/checks/` guardrail runs automatically in Brake 1 read-only sandbox
      const discovered = await discoverWorkspaceChecks(wsDir)
      assert.ok(discovered.some(c => c.id === 'retro-no-mock-placeholder'))

      const verifyPass = await srv.reqJson('POST', '/verify-brake1', { workspaceId: 'ws-retro' })
      assert.equal(verifyPass.status, 200)
      assert.equal(verifyPass.data.passed, true)
      assert.ok(verifyPass.data.checks.some(c => c.id === 'retro-no-mock-placeholder' && c.status === 'pass'))

      // Introduce MOCK_PLACEHOLDER into results/summary.csv -> Brake 1 MUST fail!
      await writeFile(join(wsDir, 'results', 'summary.csv'), 'metric,val\nacc,MOCK_PLACEHOLDER\n', 'utf8')
      const directBrake1 = await runBrake1Guardrails({
        workspaceRoot: wsDir,
        sliceCwd: wsDir,
        profile: 'code',
        codeChecks: [{ id: 'base', name: 'Base', run: async () => ({ status: 'pass', summary: 'ok' }) }],
      })
      assert.equal(directBrake1.passed, false)
      assert.ok(directBrake1.checks.some(c => c.id === 'retro-no-mock-placeholder' && c.status === 'fail'))

      // 4. Explicitly supply secondaryConfirmedIds for `.git/hooks/pre-commit` -> NOW permitted in Git repo!
      const applyHookRes = await srv.reqJson('POST', `/${encodeURIComponent(retro.slug)}/apply`, {
        workspaceId: 'ws-retro',
        approvedIds: ['optional-pre-commit-hook'],
        secondaryConfirmedIds: ['optional-pre-commit-hook'],
      })
      assert.equal(applyHookRes.status, 200)
      assert.equal(applyHookRes.data.applied.length, 1)
      assert.equal(existsSync(join(wsDir, '.git', 'hooks', 'pre-commit')), true)
      const hookBody = await readFile(join(wsDir, '.git', 'hooks', 'pre-commit'), 'utf8')
      assert.match(hookBody, /phytory-retro-pre-commit/)
    } finally {
      await srv.close()
    }
  } finally {
    await rm(wsDir, { recursive: true, force: true })
  }
})

test('Non-Git workspace rejects .git/hooks/ and global config writes unconditionally even if secondaryConfirmedIds is set', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-retro-nongit-'))
  try {
    await initPhytoryWorkspace(wsDir)
    const srv = await startRetroServer(wsDir)
    try {
      const runRes = await srv.reqJson('POST', '/run', {
        workspaceId: 'ws-retro',
        slug: 'nongit-guard',
        customProposals: [
          {
            id: 'hook-in-nongit',
            severity: 'low',
            kind: 'git-hook',
            targetKind: 'git-hook',
            targetPath: '.git/hooks/pre-commit',
            title: '非 Git 仓尝试写 hook',
            afterContent: '#!/bin/sh\nexit 0\n',
          },
          {
            id: 'global-config-attempt',
            severity: 'critical',
            kind: 'rule-add',
            targetKind: 'agents',
            targetPath: '~/.gitconfig',
            title: '越界写全局配置',
            afterContent: '[user]\nname=hack\n',
          },
        ],
      })
      assert.equal(runRes.status, 201)
      const slug = runRes.data.retro.slug

      const applyRes = await srv.reqJson('POST', `/${encodeURIComponent(slug)}/apply`, {
        workspaceId: 'ws-retro',
        approvedIds: ['hook-in-nongit', 'global-config-attempt'],
        secondaryConfirmedIds: ['hook-in-nongit', 'global-config-attempt'],
      })
      assert.equal(applyRes.status, 200)
      assert.equal(applyRes.data.applied.length, 0)
      assert.ok(applyRes.data.blocked.some(b => b.id === 'hook-in-nongit' && b.code === 'RETRO_GIT_REPO_REQUIRED'))
      assert.ok(applyRes.data.blocked.some(b => b.id === 'global-config-attempt' && b.code === 'RETRO_FORBIDDEN_GLOBAL_PATH'))
      assert.equal(existsSync(join(wsDir, '.git', 'hooks', 'pre-commit')), false)
    } finally {
      await srv.close()
    }
  } finally {
    await rm(wsDir, { recursive: true, force: true })
  }
})

test('.dsh/skills/retro/SKILL.md exists, disables model invocation, and documents Fresh read-only retro & Brake 1 guardrail boundaries', async () => {
  const skillPath = join(REPO_ROOT, '.dsh', 'skills', 'retro', 'SKILL.md')
  assert.equal(existsSync(skillPath), true, '.dsh/skills/retro/SKILL.md must exist')
  const raw = await readFile(skillPath, 'utf8')
  assert.match(raw, /^---[\s\S]*name:\s*retro[\s\S]*disable-model-invocation:\s*true[\s\S]*---/)
  assert.match(raw, /\.phytory\/artifacts\/retros\//)
  assert.match(raw, /\.phytory\/checks\//)
  assert.match(raw, /\.git\/hooks\//)
  assert.match(raw, /刹车 1/)
})

test('Q14=A: retro apply enforces optional expectedEtag with 409 ETAG_CONFLICT before modifying workspace files', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-retro-etag-'))
  try {
    await initPhytoryWorkspace(wsDir)
    const srv = await startRetroServer(wsDir)
    try {
      const runRes = await srv.reqJson('POST', '/run', {
        workspaceId: 'ws-retro',
        slug: 'etag-guard',
        customProposals: [
          {
            id: 'rule-etag-1',
            severity: 'low',
            kind: 'rule-add',
            targetKind: 'coding-standards',
            targetPath: 'CODING_STANDARDS.md',
            title: 'ETag 校验规则',
            beforeContent: '',
            afterContent: '# Coding Standards\n\n- ETag guarded rule.\n',
          },
        ],
      })
      assert.equal(runRes.status, 201)
      const slug = runRes.data.retro.slug

      const staleApply = await srv.reqJson('POST', `/${encodeURIComponent(slug)}/apply`, {
        workspaceId: 'ws-retro',
        approvedIds: ['rule-etag-1'],
        expectedEtag: 'stale-retro-etag',
      })
      assert.equal(staleApply.status, 409)
      assert.equal(staleApply.data.code, 'ETAG_CONFLICT')
      assert.ok(staleApply.data.diskEtag)
      assert.equal(existsSync(join(wsDir, 'CODING_STANDARDS.md')), false)

      const okApply = await srv.reqJson('POST', `/${encodeURIComponent(slug)}/apply`, {
        workspaceId: 'ws-retro',
        approvedIds: ['rule-etag-1'],
        expectedEtag: staleApply.data.diskEtag,
      })
      assert.equal(okApply.status, 200)
      assert.equal(okApply.data.applied.length, 1)
      assert.equal(existsSync(join(wsDir, 'CODING_STANDARDS.md')), true)
    } finally {
      await srv.close()
    }
  } finally {
    await rm(wsDir, { recursive: true, force: true })
  }
})
