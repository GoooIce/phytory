import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createPhytoryWritingHandler } from './phytory-writing.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SKILLS_ROOT = join(REPO_ROOT, '.dsh', 'skills')
const WRITING_SKILLS = ['writing-fragments', 'writing-beats', 'writing-shape']
const MAX_SKILL_BYTES = 5120
const MAX_DESCRIPTION_CHARS = 500

async function startWritingHost(workspacePath, workspaceId = 'ws-writing-1') {
  const registry = new Map([[workspaceId, { id: workspaceId, path: workspacePath }]])
  const ctx = {
    workspaceRegistry: { get: (id) => registry.get(id) },
  }
  const handler = createPhytoryWritingHandler(ctx, {})
  const server = createServer((req, res) => {
    void handler(req, res)
  })
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}/thoughtdag/api/phytory/writing`
  const origin = `http://127.0.0.1:${port}`

  const jsonFetch = async (subpath, { method = 'GET', body } = {}) => {
    const res = await fetch(`${baseUrl}${subpath}`, {
      method,
      headers: {
        origin,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const payload = await res.json().catch(() => null)
    return { status: res.status, payload }
  }

  return {
    workspaceId,
    baseUrl,
    jsonFetch,
    close: async () => {
      await new Promise((resolveClose) => server.close(resolveClose))
    },
  }
}

test('writing trilogy skills and paper-draft isolation docs satisfy dsh catalog and MIT boundaries', () => {
  for (const name of WRITING_SKILLS) {
    const dir = join(SKILLS_ROOT, name)
    const skillPath = join(dir, 'SKILL.md')
    assert.equal(existsSync(skillPath), true, `missing ${skillPath}`)
    const size = statSync(skillPath).size
    assert.ok(size < MAX_SKILL_BYTES, `${name} SKILL.md is ${size} bytes (must be < ${MAX_SKILL_BYTES})`)

    const raw = readFileSync(skillPath, 'utf8')
    assert.match(raw, /^---\r?\nname:\s*/m)
    assert.match(raw, /disable-model-invocation:\s*true/)
    assert.match(raw, /license:\s*MIT/)
    const descMatch = raw.match(/^description:\s*(.+)$/m)
    assert.ok(descMatch && descMatch[1], `${name} must declare description`)
    assert.ok(descMatch[1].length <= MAX_DESCRIPTION_CHARS)
    assert.match(descMatch[1], /[\u4e00-\u9fff]/)
    assert.match(descMatch[1], /[A-Za-z]/)

    // Progressive disclosure reference file must exist
    const pointers = [...raw.matchAll(/references\/[A-Za-z0-9._/-]+/g)].map((m) => m[0].replace(/[),.;:`'"]+$/, ''))
    assert.ok(pointers.length > 0, `${name} should disclose progressive references`)
    for (const rel of pointers) {
      assert.equal(existsSync(join(dir, rel)), true, `${name} missing referenced file ${rel}`)
    }

    // Must never invoke append-only ledgers
    assert.doesNotMatch(raw, /\/api\/human-records|\/api\/human-decisions/)
  }

  const paperDraftPath = join(SKILLS_ROOT, 'paper-draft', 'SKILL.md')
  assert.ok(statSync(paperDraftPath).size < MAX_SKILL_BYTES)
  const paperDraftRaw = readFileSync(paperDraftPath, 'utf8')
  assert.match(paperDraftRaw, /writing-fragments|写作三部曲/)
})

test('host writing facade persists pure Markdown in user dir, rejects .phytory/work/, and isolates runtime state', async () => {
  const wsDir = mkdtempSync(join(tmpdir(), 'phytory-writing-host-'))
  const host = await startWritingHost(wsDir)
  try {
    // Reject .phytory/work/ immediately
    const forbidden = await host.jsonFetch('/init', {
      method: 'POST',
      body: {
        workspaceId: host.workspaceId,
        slug: 'bad-path',
        title: '非法路径测试',
        fragmentsPath: '.phytory/work/writing/fragments.md',
      },
    })
    assert.equal(forbidden.status, 400)
    assert.equal(forbidden.payload.code, 'PHYTORY_WORK_FORBIDDEN')
    assert.equal(existsSync(join(wsDir, '.phytory', 'work')), false)

    // Allow custom user content directory on first round
    const init = await host.jsonFetch('/init', {
      method: 'POST',
      body: {
        workspaceId: host.workspaceId,
        slug: 'field-essay',
        title: '田间实验长文',
        fragmentsPath: 'essays/field/fragments.md',
        draftPath: 'essays/field/article.md',
        prerequisites: ['对照组', '样本批次'],
        initialFragment: '起点：先讲清为什么读者容易在实验背景里迷路。',
      },
    })
    assert.equal(init.status, 200)
    assert.equal(init.payload.runtimeState.fragmentsPath, 'essays/field/fragments.md')
    assert.equal(init.payload.runtimeState.draftPath, 'essays/field/article.md')
    assert.equal(init.payload.fragments.fragmentCount, 1)
    assert.equal(init.payload.fragments.leadingWord, '起点')

    // Disk file is pure Markdown (zero YAML Frontmatter)
    const fragDisk = readFileSync(join(wsDir, 'essays/field/fragments.md'), 'utf8')
    assert.doesNotMatch(fragDisk, /^---\r?\n/)
    assert.match(fragDisk, /起点：先讲清为什么读者容易在实验背景里迷路。/)

    // Sidecar runtime state is strictly isolated under .phytory/runtime/writing/
    const runtimeFile = join(wsDir, '.phytory', 'runtime', 'writing', 'field-essay.json')
    assert.equal(existsSync(runtimeFile), true)
    assert.equal(existsSync(join(wsDir, '.phytory', 'work')), false)
    const gitignore = readFileSync(join(wsDir, '.phytory', '.gitignore'), 'utf8')
    assert.match(gitignore, /runtime\//)

    // Gather nearby Thought Nodes into fragments pool
    const gathered = await host.jsonFetch('/gather', {
      method: 'POST',
      body: {
        workspaceId: host.workspaceId,
        slug: 'field-essay',
        expectedEtag: init.payload.fragments.etag,
        fragments: [
          { sourceNodeId: 'thought-1', title: '温度异常', text: '第三批温室夜间降温导致生长滞后。' },
          { sourceNodeId: 'thought-2', title: '样本复核', text: '复测后确认对照组的读数依然稳定。' },
        ],
      },
    })
    assert.equal(gathered.status, 200)
    assert.equal(gathered.payload.fragments.fragmentCount, 3)
    assert.deepEqual(gathered.payload.runtimeState.gatheredSourceNodeIds, ['thought-1', 'thought-2'])
  } finally {
    await host.close()
    rmSync(wsDir, { recursive: true, force: true })
  }
})

test('pre-write disk re-read and etag check protects external manual edits and supports targeted paragraph replacement', async () => {
  const wsDir = mkdtempSync(join(tmpdir(), 'phytory-writing-etag-'))
  const host = await startWritingHost(wsDir)
  try {
    const init = await host.jsonFetch('/init', {
      method: 'POST',
      body: {
        workspaceId: host.workspaceId,
        slug: 'manual-guard',
        title: '外部手改保护',
        initialDraft: '第一段：初版导语。\n\n第二段：需要润色的旧段落。',
      },
    })
    assert.equal(init.status, 200)
    const staleEtag = init.payload.draft.etag
    const draftFullPath = join(wsDir, 'docs/writing/manual-guard/draft.md')

    // Author edits the file directly in an external Markdown editor!
    const externalEdited = [
      '第一段：作者在外部编辑器亲手改好的导语。',
      '',
      '第二段：需要润色的旧段落。',
      '',
      '第三段：作者在外部编辑器手写的新感悟。',
    ].join('\n') + '\n'
    writeFileSync(draftFullPath, externalEdited, 'utf8')

    // Host write with stale etag MUST return 409 and NOT overwrite external edit
    const collision = await host.jsonFetch('/write', {
      method: 'POST',
      body: {
        workspaceId: host.workspaceId,
        slug: 'manual-guard',
        target: 'draft',
        mode: 'append',
        expectedEtag: staleEtag,
        content: '尝试追加的新段落。',
      },
    })
    assert.equal(collision.status, 409)
    assert.equal(collision.payload.code, 'WRITING_ETAG_CONFLICT')
    assert.equal(collision.payload.diskContent, externalEdited)
    assert.equal(readFileSync(draftFullPath, 'utf8'), externalEdited)

    // Using fresh diskEtag, targeted paragraph replacement ONLY updates paragraph 1 and preserves paragraphs 0 & 2
    const targeted = await host.jsonFetch('/write', {
      method: 'POST',
      body: {
        workspaceId: host.workspaceId,
        slug: 'manual-guard',
        target: 'draft',
        mode: 'replace_paragraph',
        expectedEtag: collision.payload.diskEtag,
        paragraphIndex: 1,
        expectedParagraphText: '第二段：需要润色的旧段落。',
        content: '第二段：已原地改写完成的段落。',
      },
    })
    assert.equal(targeted.status, 200)
    const afterDisk = readFileSync(draftFullPath, 'utf8')
    assert.match(afterDisk, /第一段：作者在外部编辑器亲手改好的导语。/)
    assert.match(afterDisk, /第二段：已原地改写完成的段落。/)
    assert.match(afterDisk, /第三段：作者在外部编辑器手写的新感悟。/)

    // Writing YAML frontmatter is refused even with valid etag
    const badFm = await host.jsonFetch('/write', {
      method: 'POST',
      body: {
        workspaceId: host.workspaceId,
        slug: 'manual-guard',
        target: 'draft',
        mode: 'append',
        expectedEtag: targeted.payload.document.etag,
        content: '---\nauthor: test\n---\n\n正文。',
      },
    })
    assert.equal(badFm.status, 400)
    assert.equal(badFm.payload.code, 'FRONTMATTER_FORBIDDEN')
  } finally {
    await host.close()
    rmSync(wsDir, { recursive: true, force: true })
  }
})

test('candidate beats enforce Concept Grounding reachability, append on select, and dim unselected branches', async () => {
  const wsDir = mkdtempSync(join(tmpdir(), 'phytory-writing-beats-'))
  const host = await startWritingHost(wsDir)
  try {
    const init = await host.jsonFetch('/init', {
      method: 'POST',
      body: {
        workspaceId: host.workspaceId,
        slug: 'beats-flow',
        title: '节拍编排测试',
        prerequisites: ['对照组', '基线漂移'],
        initialDraft: '先用对照组把背景问题交代清楚。',
      },
    })
    assert.equal(init.status, 200)

    // Unreachable concept must be rejected
    const badRound = await host.jsonFetch('/beats/propose', {
      method: 'POST',
      body: {
        workspaceId: host.workspaceId,
        slug: 'beats-flow',
        candidates: [
          {
            id: 'b-1',
            title: '跳步讲未知概念',
            summary: '未接地概念',
            requiredConcepts: ['未接地的高级概念'],
            introducesConcepts: ['新概念A'],
            unlocksDirections: ['方向A'],
            markdownAppend: '直接展开未接地概念。',
          },
          {
            id: 'b-2',
            title: '正常节拍',
            summary: '已知概念',
            requiredConcepts: ['对照组'],
            introducesConcepts: ['新概念B'],
            unlocksDirections: ['方向B'],
            markdownAppend: '从对照组出发。',
          },
        ],
      },
    })
    assert.equal(badRound.status, 400)
    assert.equal(badRound.payload.code, 'CONCEPT_UNREACHABLE')

    // Valid 2-beat reachable round
    const proposed = await host.jsonFetch('/beats/propose', {
      method: 'POST',
      body: {
        workspaceId: host.workspaceId,
        slug: 'beats-flow',
        candidates: [
          {
            id: 'beat-a',
            title: '拆解基线漂移的成因',
            summary: '沿对照组和基线漂移推进，引出校正窗。',
            requiredConcepts: ['对照组', '基线漂移'],
            introducesConcepts: ['校正窗'],
            unlocksDirections: ['对比不同窗口宽度'],
            markdownAppend: '对照组的基线漂移说明，在比较样本之前必须先选定校正窗。',
          },
          {
            id: 'beat-b',
            title: '先举一个误判案例',
            summary: '以对照组反例引出误差归因。',
            requiredConcepts: ['对照组'],
            introducesConcepts: ['误差归因'],
            unlocksDirections: ['展示排查清单'],
            markdownAppend: '不看对照组而直接做差值，往往会把仪器偏移当成真实变化。',
          },
        ],
      },
    })
    assert.equal(proposed.status, 200)
    assert.equal(proposed.payload.round.candidates.length, 2)

    // Select beat-a with valid etag -> appends to draft.md, updates introduced concepts, dims beat-b
    const selected = await host.jsonFetch('/beats/select', {
      method: 'POST',
      body: {
        workspaceId: host.workspaceId,
        slug: 'beats-flow',
        roundId: proposed.payload.round.roundId,
        beatId: 'beat-a',
        expectedEtag: init.payload.draft.etag,
      },
    })
    assert.equal(selected.status, 200)
    assert.ok(selected.payload.runtimeState.conceptGrounding.introduced.includes('校正窗'))
    assert.equal(selected.payload.round.selectedBeatId, 'beat-a')
    assert.equal(selected.payload.round.candidates.find((c) => c.id === 'beat-b')?.status, 'dimmed')
    assert.equal(selected.payload.round.candidates.find((c) => c.id === 'beat-b')?.collapsed, true)

    const diskDraft = readFileSync(join(wsDir, 'docs/writing/beats-flow/draft.md'), 'utf8')
    assert.match(diskDraft, /必须先选定校正窗/)
    assert.doesNotMatch(diskDraft, /^---\r?\n/)
  } finally {
    await host.close()
    rmSync(wsDir, { recursive: true, force: true })
  }
})

test('host /paper-draft-gate verifies disk audits and blocks writing-trilogy-only fan-in', async () => {
  const wsDir = mkdtempSync(join(tmpdir(), 'phytory-writing-gate-'))
  const host = await startWritingHost(wsDir)
  try {
    // 1. Only writing-trilogy fan-in -> blocked
    const blocked = await host.jsonFetch('/paper-draft-gate', {
      method: 'POST',
      body: {
        workspaceId: host.workspaceId,
        claimSensitive: true,
        upstreamSources: [
          { sourceId: 'n-w1', kind: 'writing-shape', path: 'docs/writing/essay/draft.md', edgeRole: 'provenance' },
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
          { sourceId: 'n-w1', kind: 'writing-shape', path: 'docs/writing/essay/draft.md', edgeRole: 'provenance' },
          { sourceId: 'n-a1', kind: 'paper-audit', path: 'research/paper-audits/nonexistent.md' },
        ],
      },
    })
    assert.equal(missingAudit.status, 200)
    assert.equal(missingAudit.payload.gate.allowed, false)

    // 3. Real research/paper-audits/study-1.md on disk + writing-trilogy fan-in -> allowed,
    //    writing source stays background-only and all 4 academic gates remain active
    mkdirSync(join(wsDir, 'research', 'paper-audits'), { recursive: true })
    writeFileSync(join(wsDir, 'research', 'paper-audits', 'study-1.md'), '# Paper Audit\n\nverdict: supported\n', 'utf8')
    const passed = await host.jsonFetch('/paper-draft-gate', {
      method: 'POST',
      body: {
        workspaceId: host.workspaceId,
        claimSensitive: true,
        upstreamSources: [
          { sourceId: 'n-w1', kind: 'writing-shape', path: 'docs/writing/essay/draft.md', edgeRole: 'provenance' },
          { sourceId: 'n-a1', kind: 'paper-audit', path: 'research/paper-audits/study-1.md' },
        ],
      },
    })
    assert.equal(passed.status, 200)
    assert.equal(passed.payload.gate.allowed, true)
    assert.equal(passed.payload.gate.writingBackgroundSources.length, 1)
    assert.equal(passed.payload.gate.writingBackgroundSources[0].countsAsAuthoritativeEvidence, false)
    assert.equal(passed.payload.gate.authoritativeEvidenceSources.length, 1)
  } finally {
    await host.close()
    rmSync(wsDir, { recursive: true, force: true })
  }
})
