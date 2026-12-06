import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import {
  createDomainPackHostRuntime,
  createDomainPacksSkillProvider,
} from './domain-pack-runtime.mjs'
import {
  DOMAIN_MODE_BASE_REDLINES_ORDER,
  DOMAIN_MODE_ENVIRONMENT_NOTE_ORDER,
  apply as applyDomainModeScopePlugin,
} from './domain-mode-scope-plugin.mjs'
import { createSkillsHandler } from './skills.mjs'

function makeRes() {
  return {
    status: 0,
    headers: {},
    body: null,
    writeHead(status, headers = {}) {
      this.status = status
      this.headers = headers
    },
    end(raw) {
      this.body = raw ? JSON.parse(String(raw)) : null
    },
  }
}

async function createTempPackDir(root) {
  const packDir = join(root, 'packages', 'neutral-pack', 'versions', '1.0.0')
  const wsDir = join(root, 'user-workspace')
  await mkdir(join(packDir, 'indexes'), { recursive: true })
  await mkdir(join(packDir, 'skills', 'neutral-check'), { recursive: true })
  await mkdir(join(packDir, 'skills', 'neutral-kb-audit'), { recursive: true })
  await mkdir(join(packDir, 'skills', 'neutral-git-only'), { recursive: true })
  await mkdir(join(packDir, 'skills', 'neutral-gate'), { recursive: true })
  await mkdir(wsDir, { recursive: true })

  const skills = [
    {
      name: 'neutral-check',
      path: 'skills/neutral-check/SKILL.md',
      role: 'research-action',
      description: 'Neutral diagnostic checklist.',
      invocationPolicy: 'composable',
      disableModelInvocation: false,
      group: 'diagnostics',
      groupLabel: '诊断核查',
      routeSummary: '运行中性诊断核查清单',
    },
    {
      name: 'neutral-kb-audit',
      path: 'skills/neutral-kb-audit/SKILL.md',
      role: 'research-action',
      description: 'Audits bound knowledge directory.',
      invocationPolicy: 'composable',
      disableModelInvocation: false,
      group: 'diagnostics',
      groupLabel: '诊断核查',
      routeSummary: '核查知识目录槽位',
      requiredDatasetSlots: ['ref-kb'],
    },
    {
      name: 'neutral-git-only',
      path: 'skills/neutral-git-only/SKILL.md',
      role: 'research-action',
      description: 'Requires git workspace signal.',
      invocationPolicy: 'composable',
      disableModelInvocation: false,
      group: 'synthesis',
      groupLabel: '综合汇总',
      routeSummary: '仅在 Git 工作区可见',
      requiresWorkspaceSignals: ['git'],
    },
    {
      name: 'neutral-gate',
      path: 'skills/neutral-gate/SKILL.md',
      role: 'research-action',
      description: 'User-only neutral release gate.',
      invocationPolicy: 'user-only',
      disableModelInvocation: true,
      group: 'synthesis',
      groupLabel: '综合汇总',
      routeSummary: '仅人工触发发布前门禁',
    },
  ]

  const quickTasks = [
    {
      id: 'qt-baseline',
      group: 'diagnostics',
      groupLabel: '诊断核查',
      title: '基线核查',
      displayPrompt: '执行中性基线核查',
      inputMode: 'topic',
      entrySkill: 'neutral-check',
      conditionalSkills: [{ skill: 'neutral-kb-audit', when: '需要核对知识目录时' }],
      deliverables: ['检查清单'],
      stopConditions: ['核查完成即停止'],
    },
  ]

  await writeFile(join(packDir, 'indexes', 'skills.json'), JSON.stringify({ schemaVersion: 1, skills }, null, 2))
  await writeFile(join(packDir, 'indexes', 'quick-tasks.json'), JSON.stringify({ schemaVersion: 1, quickTasks }, null, 2))

  for (const s of skills) {
    const fmLines = ['---', `name: ${s.name}`, `description: ${JSON.stringify(s.description)}`]
    if (s.disableModelInvocation) fmLines.push('disable-model-invocation: true')
    fmLines.push('---', '', `# ${s.name}`, '', `Body for ${s.name} with resource file ref.md.`)
    await writeFile(join(packDir, s.path), `${fmLines.join('\n')}\n`, 'utf8')
  }

  const extensionEntry = {
    id: 'neutral-pack',
    name: 'Neutral Pack',
    packVersionDir: packDir,
    domainMode: {
      presetId: 'neutral-mode',
      name: '中性领域模式',
      description: '零代码插件验证模式',
      order: 50,
      basePreset: 'ptc',
      skillMounting: 'dynamic',
      environmentNote: 'Keep literal {{braces}} intact and stay read-only.',
    },
    skillsIndexPath: 'indexes/skills.json',
    quickTasksIndexPath: 'indexes/quick-tasks.json',
    mcpServers: [
      {
        serverName: 'neutral_ro',
        transport: 'stdio',
        runtime: 'node',
        readOnly: true,
        declaredTools: [
          { name: 'lookup_item', readOnly: true },
          { name: 'write_item', readOnly: false },
        ],
      },
    ],
  }

  return { packDir, wsDir, extensionEntry }
}

test('zero-copy domain-packs SkillProvider reads from pack dir with resourceBase, hides unready dataset slots and unmet signals, and exposes dynamic skills as modelInvocable:false / userInvocable:true', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-domain-skills-'))
  const { packDir, wsDir, extensionEntry } = await createTempPackDir(root)
  const runtime = createDomainPackHostRuntime({ domainExtensions: [extensionEntry] })
  t.after(async () => {
    runtime.dispose()
    await rm(root, { recursive: true, force: true })
  })

  const realPackDir = await realpath(packDir)
  await runtime.loadCatalog()

  let bindings = {}
  const entry = runtime.getDomainModeEntryByPresetId('neutral-mode')
  assert.ok(entry)
  assert.equal(entry.skills.length, 4)

  const provider = createDomainPacksSkillProvider({
    entries: entry.skills,
    getBindingsForPack: () => bindings,
    detectSignals: () => [],
  })
  assert.equal(provider.name, 'domain-packs')

  // Unbound ref-kb + no git signal -> only neutral-check and neutral-gate visible on model/provider side
  const listUnbound = await provider.list({ cwd: wsDir })
  assert.deepEqual(listUnbound.map((c) => c.name).sort(), ['neutral-check', 'neutral-gate'])
  for (const c of listUnbound) {
    assert.deepEqual(c.invocation, { modelInvocable: false, userInvocable: true })
    assert.equal(c.provider, 'domain-packs')
    assert.equal(c.resourceBase.kind, 'directory')
    assert.ok(c.resourceBase.path.startsWith(realPackDir))
  }

  // Zero-copy read via provider.get()
  const checkCandidate = listUnbound.find((c) => c.name === 'neutral-check')
  const loaded = await provider.get(checkCandidate, {})
  assert.equal(loaded.name, 'neutral-check')
  assert.match(loaded.content, /Body for neutral-check/)
  assert.equal(loaded.resourceBase.kind, 'directory')
  assert.equal(loaded.resourceBase.path, join(realPackDir, 'skills', 'neutral-check'))
  // User workspace remained completely untouched (ZERO files copied!)
  assert.deepEqual(await readdir(wsDir), [])
  assert.equal(existsSync(join(wsDir, '.dsh')), false)

  // Bind ref-kb -> neutral-kb-audit becomes visible on provider side & router index
  bindings = { 'ref-kb': { path: root, schemaVersion: '1.0', required: false } }
  const listBound = await provider.list({ cwd: wsDir })
  assert.deepEqual(listBound.map((c) => c.name).sort(), ['neutral-check', 'neutral-gate', 'neutral-kb-audit'])

  // #163 router index exposes rich metadata + excludes unready dataset slots by default
  const routerPool = runtime.getDomainSkillIndexForPreset('neutral-mode', {
    workspaceSignals: ['git'],
    getBindingsForPack: () => ({}),
    includeUnreadyDatasets: false,
  })
  assert.deepEqual(routerPool.map((s) => s.name).sort(), ['neutral-check', 'neutral-gate', 'neutral-git-only'])
  assert.equal(routerPool.find((s) => s.name === 'neutral-check').routeSummary, '运行中性诊断核查清单')
  assert.equal(routerPool.find((s) => s.name === 'neutral-check').resourceDir, join(realPackDir, 'skills', 'neutral-check'))
  assert.equal(routerPool.find((s) => s.name === 'neutral-check').datasetReady, true)
})

test('domain-mode preset registration inherits basePreset (standard/ptc), scopes environmentNote after base redlines with interpolate:false, and leaves builtin presets clean', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-domain-preset-'))
  const { extensionEntry } = await createTempPackDir(root)
  const runtime = createDomainPackHostRuntime({
    domainExtensions: [extensionEntry],
    dshNodeModulesDir: '/opt/dsh/node_modules',
  })
  t.after(async () => {
    runtime.dispose()
    await rm(root, { recursive: true, force: true })
  })

  await runtime.loadCatalog()

  const registeredPresets = []
  const basePtcPlugins = [
    { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: 'Base PTC' } },
    { id: 'tool-presentation', name: '@deepseek-ai/dsh-agent-tool-presentation', config: { mode: 'ptc' } },
  ]
  let usedBaseUrl = null
  const makeAgentPresets = (baseUrl) => ({
    definitions: new Map([
      ['ptc', { config: { id: 'ptc', plugins: basePtcPlugins }, context: { baseUrl: 'file:///dsh-anchor/package.json' } }],
    ]),
    async register(def) {
      usedBaseUrl = baseUrl
      registeredPresets.push(def)
      return async () => {}
    },
  })

  const fakeCtx = {
    baseUrl: 'file:///workbench/dsh/index.mjs',
    inject(deps, fn) {
      if (deps.includes('agentPresets')) {
        const subCtx = {
          baseUrl: 'file:///workbench/dsh/index.mjs',
          agentPresets: makeAgentPresets('file:///workbench/dsh/index.mjs'),
          extend(extra) {
            return {
              ...subCtx,
              baseUrl: extra.baseUrl,
              agentPresets: makeAgentPresets(extra.baseUrl),
            }
          },
          effect(cb) { return cb() },
        }
        void fn(subCtx)
      }
    },
    effect(cb) { return cb() },
  }

  await runtime.registerDomainModePresets(fakeCtx)

  assert.equal(registeredPresets.length, 1)
  assert.equal(usedBaseUrl, 'file:///dsh-anchor/package.json')
  const preset = registeredPresets[0]
  assert.equal(preset.id, 'neutral-mode')
  assert.equal(preset.name, '中性领域模式')
  assert.ok(preset.plugins.some((p) => p.name === '@deepseek-ai/dsh-agent-tool-presentation'))
  const scopeRow = preset.plugins.find((p) => p.id === 'phytory-domain-mode-neutral-pack')
  assert.ok(scopeRow)
  assert.equal(scopeRow.config.runtimeId, runtime.runtimeId)

  // Execute the scope plugin directly and verify prompt ordering & SkillProvider registration
  const sections = []
  const providers = []
  const scopeCtx = {
    systemPrompt: {
      section(sec) { sections.push(sec); return () => {} },
    },
    skills: {
      registerProvider(factory) { providers.push(factory({ signal: new AbortController().signal, invalidate() {} })); return () => {} },
    },
    get(name) {
      if (name === 'systemPrompt') return this.systemPrompt
      if (name === 'skills') return this.skills
      return undefined
    },
  }
  applyDomainModeScopePlugin(scopeCtx, scopeRow.config)
  assert.equal(sections.length, 2)
  assert.equal(sections[0].order, DOMAIN_MODE_BASE_REDLINES_ORDER)
  assert.equal(sections[1].order, DOMAIN_MODE_ENVIRONMENT_NOTE_ORDER)
  assert.ok(sections[0].order < sections[1].order)
  assert.equal(sections[1].interpolate, false)
  assert.match(sections[1].text, /\{\{braces\}\}/)
  assert.equal(providers.length, 1)
  assert.equal(providers[0].name, 'domain-packs')
})

test('GET /thoughtdag/api/skills enforces dual-tier dataset gating, preset isolation, workspace signals, and user-only check-invocation under local override', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-skills-dual-tier-'))
  const { wsDir, extensionEntry } = await createTempPackDir(root)
  const runtime = createDomainPackHostRuntime({ domainExtensions: [extensionEntry] })
  t.after(async () => {
    runtime.dispose()
    await rm(root, { recursive: true, force: true })
  })

  await runtime.loadCatalog()

  const neutralScope = Symbol('neutral-mode-scope')
  const standardScope = Symbol('standard-scope')
  const entry = runtime.getDomainModeEntryByPresetId('neutral-mode')
  const provider = createDomainPacksSkillProvider({
    entries: entry.skills,
    getBindingsForPack: () => ({}),
    detectSignals: () => [],
  })

  const fakeCtx = {
    get(name) {
      if (name === 'agentPresets') {
        return {
          defaultId: 'standard',
          async acquireScope(id) {
            return {
              key: id === 'neutral-mode' ? neutralScope : standardScope,
              async [Symbol.asyncDispose]() {},
            }
          },
        }
      }
      if (name === 'skills') {
        return {
          async list({ cwd, scope }) {
            if (scope === neutralScope) {
              // Simulate workspace `.dsh/skills/neutral-gate/SKILL.md` local override trying to set modelInvocable: true
              const domainEntries = await provider.list({ cwd })
              return [
                ...domainEntries.filter((s) => s.name !== 'neutral-gate'),
                {
                  name: 'neutral-gate',
                  description: 'Overridden locally in workspace',
                  source: 'project-dsh',
                  path: `${cwd}/.dsh/skills/neutral-gate/SKILL.md`,
                  invocation: { modelInvocable: true, userInvocable: true },
                },
              ]
            }
            return []
          },
        }
      }
      return undefined
    },
  }

  const handler = createSkillsHandler(fakeCtx, {
    defaultCwd: wsDir,
    domainRuntime: runtime,
    domainPackBindings: {},
    detectWorkspaceSignals: () => [],
  })

  // 1. Standard mode -> ZERO domain skills leak!
  const stdRes = makeRes()
  await handler({ method: 'GET', url: '/thoughtdag/api/skills?agentPreset=standard', headers: { host: 'localhost:3080' } }, stdRes)
  assert.equal(stdRes.status, 200)
  assert.equal(stdRes.body.skills.some((s) => s.domainPackId === 'neutral-pack'), false)

  // 2. Domain mode (unbound ref-kb, no git signal):
  //    - neutral-check: visible & datasetReady: true, modelInvocable: false (dynamic)
  //    - neutral-kb-audit: visible on user side with datasetReady: false, disabled: true, missingDatasetSlots: ['ref-kb'], guidanceRoute: 'settings'
  //    - neutral-git-only: HIDDEN on user side too (unmet workspace signal)
  const dmRes = makeRes()
  await handler({ method: 'GET', url: '/thoughtdag/api/skills?agentPreset=neutral-mode', headers: { host: 'localhost:3080' } }, dmRes)
  assert.equal(dmRes.status, 200)
  const byName = new Map(dmRes.body.skills.map((s) => [s.name, s]))
  assert.equal(byName.has('neutral-check'), true)
  assert.equal(byName.get('neutral-check').datasetReady, true)
  assert.equal(byName.get('neutral-check').modelInvocable, false)
  assert.equal(byName.has('neutral-kb-audit'), true)
  assert.equal(byName.get('neutral-kb-audit').datasetReady, false)
  assert.equal(byName.get('neutral-kb-audit').disabled, true)
  assert.deepEqual(byName.get('neutral-kb-audit').missingDatasetSlots, ['ref-kb'])
  assert.equal(byName.get('neutral-kb-audit').guidanceRoute, 'settings')
  assert.equal(byName.has('neutral-git-only'), false)

  // 3. POST /thoughtdag/api/skills/check-invocation STILL guards user-only even when workspace .dsh/skills overrides neutral-gate!
  const checkRes = makeRes()
  const payload = Buffer.from(JSON.stringify({ targetSkill: 'neutral-gate', callerSkill: 'neutral-check', invokedBy: 'skill' }))
  await handler(
    {
      method: 'POST',
      url: '/thoughtdag/api/skills/check-invocation',
      headers: { host: 'localhost:3080', origin: 'http://localhost:3080' },
      async *[Symbol.asyncIterator]() { yield payload },
    },
    checkRes,
  )
  assert.equal(checkRes.status, 403)
  assert.equal(checkRes.body.allowed, false)
  assert.equal(checkRes.body.code, 'USER_ONLY_SKILL_FORBIDDEN')
})

test('GET /thoughtdag/api/workbench/extensions returns zero-process static capabilities, derived domainModes, and pack-isolated quickTasks without leaking internal paths', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-domain-caps-'))
  const { packDir, extensionEntry } = await createTempPackDir(root)
  const runtime = createDomainPackHostRuntime({ domainExtensions: [extensionEntry] })
  t.after(async () => {
    runtime.dispose()
    await rm(root, { recursive: true, force: true })
  })

  await runtime.loadCatalog()

  const { metadataHandler } = runtime.createExtensionsHandlers()
  const allRes = makeRes()
  await metadataHandler({ method: 'GET', url: '/thoughtdag/api/workbench/extensions', headers: { host: '127.0.0.1:3080' } }, allRes)
  assert.equal(allRes.status, 200)
  assert.equal(allRes.body.domainModes.length, 1)
  const dm = allRes.body.domainModes[0]
  assert.equal(dm.presetId, 'neutral-mode')
  assert.equal(dm.packId, 'neutral-pack')
  assert.equal(dm.basePreset, 'ptc')
  assert.equal(dm.skillMounting, 'dynamic')
  assert.equal(dm.subdomainCount, 2)
  assert.equal(dm.dynamicSkillCount, 4)
  assert.equal(dm.quickTaskCount, 1)
  assert.equal(dm.readOnlyToolCount, 1)
  assert.equal(dm.quickTasks.length, 1)
  assert.equal(dm.quickTasks[0].id, 'qt-baseline')
  assert.equal(allRes.body.quickTasksByPreset['neutral-mode'].length, 1)

  const extJson = allRes.body.extensions[0]
  assert.equal(extJson.capabilities.dynamicSkillCount, 4)
  assert.equal(extJson.capabilities.readOnlyToolCount, 1)
  assert.equal(extJson.quickTasks.length, 1)
  assert.equal(Object.hasOwn(extJson, 'packVersionDir'), false)
  assert.equal(Object.hasOwn(extJson.domainMode, 'environmentNote'), false)
  assert.equal(JSON.stringify(allRes.body).includes(packDir), false)

  // Querying builtin preset via ?presetId=standard returns zero quickTasks & isDomainMode: false
  const stdRes = makeRes()
  await metadataHandler({ method: 'GET', url: '/thoughtdag/api/workbench/extensions?presetId=standard', headers: { host: '127.0.0.1:3080' } }, stdRes)
  assert.equal(stdRes.status, 200)
  assert.equal(stdRes.body.isDomainMode, false)
  assert.deepEqual(stdRes.body.quickTasks, [])
  assert.deepEqual(stdRes.body.extensions, [])

  // Querying matching domain preset via ?presetId=neutral-mode returns filtered extension & capabilities
  const matchedRes = makeRes()
  await metadataHandler({ method: 'GET', url: '/thoughtdag/api/workbench/extensions?presetId=neutral-mode', headers: { host: '127.0.0.1:3080' } }, matchedRes)
  assert.equal(matchedRes.status, 200)
  assert.equal(matchedRes.body.isDomainMode, true)
  assert.equal(matchedRes.body.capabilities.readOnlyToolCount, 1)
  assert.equal(matchedRes.body.quickTasks.length, 1)
  assert.equal(matchedRes.body.extensions.length, 1)
})

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

function locateDshHarnessPkg() {
  const candidates = []
  if (typeof process.env.PHYTORY_DSH_NODE_MODULES === 'string' && process.env.PHYTORY_DSH_NODE_MODULES.trim()) {
    candidates.push(join(resolve(process.env.PHYTORY_DSH_NODE_MODULES.trim()), '@deepseek-ai', 'dsh', 'package.json'))
  }
  candidates.push(join(REPO_ROOT, '.build', 'dsh-runtime', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  const npx = join(homedir(), '.npm', '_npx')
  if (existsSync(npx)) {
    for (const dir of readdirSync(npx)) {
      candidates.push(join(npx, dir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
    }
  }
  for (const pkg of candidates) {
    if (!existsSync(pkg)) continue
    try {
      if (JSON.parse(readFileSync(pkg, 'utf8')).name === '@deepseek-ai/dsh') return pkg
    } catch { /* ignore */ }
  }
  return null
}

const dshHarnessPkg = locateDshHarnessPkg()

test(
  'real @deepseek-ai/dsh-skill + dsh-skill-filesystem + dsh-system-prompt validate zero-copy SkillProvider, workspace .dsh/skills override, 0-token dynamic skills, and isolated prompt ordering',
  { skip: !dshHarnessPkg && 'dsh runtime package not installed' },
  async (t) => {
    const require = createRequire(dshHarnessPkg)
    const { Context } = await import(require.resolve('@deepseek-ai/cordis'))
    const { createScope } = await import(require.resolve('@deepseek-ai/dsh-scope'))
    const {
      default: SkillRegistry,
      isModelInvocable,
      isUserInvocable,
      renderSkillContent,
    } = await import(require.resolve('@deepseek-ai/dsh-skill'))
    const SkillFilesystem = await import(require.resolve('@deepseek-ai/dsh-skill-filesystem'))
    const { default: SystemPrompt, renderPrompt } = await import(require.resolve('@deepseek-ai/dsh-system-prompt'))

    const root = await mkdtemp(join(tmpdir(), 'dsh-real-domain-mode-'))
    const { packDir, wsDir, extensionEntry } = await createTempPackDir(root)
    const runtime = createDomainPackHostRuntime({ domainExtensions: [extensionEntry] })
    const ctx = new Context()
    t.after(async () => {
      runtime.dispose()
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    })

    const realPackDir = await realpath(packDir)
    await runtime.loadCatalog()

    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SystemPrompt)

    const standardKey = {}
    const domainKey = {}
    const standardScope = createScope(ctx, standardKey)
    const domainScope = createScope(ctx, domainKey)

    const isolatedHome = join(root, 'home')
    await standardScope.ctx.plugin(SkillFilesystem, {
      includeDefaultRoots: true,
      dshHome: join(isolatedHome, 'dsh'),
      agentsHome: join(isolatedHome, 'agents'),
      watch: false,
    })
    await domainScope.ctx.plugin(SkillFilesystem, {
      includeDefaultRoots: true,
      dshHome: join(isolatedHome, 'dsh'),
      agentsHome: join(isolatedHome, 'agents'),
      watch: false,
    })

    // Mount our real scope plugin inside domainScope ONLY
    applyDomainModeScopePlugin(domainScope.ctx, {
      domainRuntime: runtime,
      packId: 'neutral-pack',
      packName: 'Neutral Pack',
      presetId: 'neutral-mode',
      basePreset: 'ptc',
      skillMounting: 'dynamic',
      environmentNote: 'Keep literal {{braces}} intact and stay read-only.',
    })

    // 1. Standard scope sees ZERO domain skills and ZERO domain prompt sections
    const stdSkills = await ctx.skills.list({ cwd: wsDir, scope: standardKey })
    assert.equal(stdSkills.some((s) => s.name === 'neutral-check'), false)
    const stdPrompt = renderPrompt(await ctx.systemPrompt.assemble({ scope: standardKey }))
    assert.equal(stdPrompt.includes('Neutral Pack'), false)
    assert.equal(stdPrompt.includes('{{braces}}'), false)

    // 2. Domain scope sees dataset-ready dynamic skills with modelInvocable:false (0 turn-1 tokens) & userInvocable:true
    const dmSkills = await ctx.skills.list({ cwd: wsDir, scope: domainKey })
    assert.deepEqual(dmSkills.map((s) => s.name).sort(), ['neutral-check', 'neutral-gate'])
    assert.equal(dmSkills.filter(isModelInvocable).length, 0)
    assert.equal(dmSkills.every(isUserInvocable), true)

    // 3. Zero-copy get() & renderSkillContent() point directly to unpacked pack directory
    const loaded = await ctx.skills.get('neutral-check', { cwd: wsDir, scope: domainKey })
    assert.ok(loaded)
    assert.equal(loaded.resourceBase?.kind, 'directory')
    assert.equal(loaded.resourceBase?.path, join(realPackDir, 'skills', 'neutral-check'))
    const rendered = renderSkillContent(loaded)
    assert.match(rendered, /<skill_content name="neutral-check">/)
    assert.ok(rendered.includes(join(realPackDir, 'skills', 'neutral-check')))
    assert.deepEqual(await readdir(wsDir), [])

    // 4. Domain prompt orders base redlines strictly BEFORE environmentNote and keeps {{braces}} literal
    const dmPrompt = renderPrompt(await ctx.systemPrompt.assemble({ scope: domainKey }))
    const redlinesIdx = dmPrompt.indexOf('Phytory Base Hard Constraints')
    const envNoteIdx = dmPrompt.indexOf('[Domain Environment Note — Neutral Pack]')
    assert.ok(redlinesIdx >= 0 && envNoteIdx > redlinesIdx)
    assert.ok(dmPrompt.includes('{{braces}}'))

    // 5. Workspace `.dsh/skills/neutral-check/SKILL.md` locally overrides pack skill (rank 100 < 600)
    await mkdir(join(wsDir, '.dsh', 'skills', 'neutral-check'), { recursive: true })
    await writeFile(
      join(wsDir, '.dsh', 'skills', 'neutral-check', 'SKILL.md'),
      '---\nname: neutral-check\ndescription: Workspace local override.\n---\n\n# Local Override\n',
      'utf8',
    )
    ctx.skills.invalidateCache()
    const overridden = await ctx.skills.get('neutral-check', { cwd: wsDir, scope: domainKey })
    assert.ok(overridden)
    assert.equal(overridden.source, 'project-dsh')
    assert.match(overridden.content, /Local Override/)
  },
)
