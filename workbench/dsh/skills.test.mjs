import assert from 'node:assert/strict'
import test from 'node:test'
import { createSkillsHandler, registerSkillsRoutes } from './skills.mjs'

function makeRes() {
  return {
    status: 0,
    headers: {},
    body: null,
    writeHead(status, hdrs) {
      this.status = status
      this.headers = hdrs
    },
    end(raw) {
      this.body = raw ? JSON.parse(raw) : null
    },
  }
}

async function callSkills(handler, query = '', headers = { host: 'localhost:3080' }, method = 'GET') {
  const req = {
    method,
    url: `/thoughtdag/api/skills${query ? `?${query}` : ''}`,
    headers,
  }
  const res = makeRes()
  await handler(req, res)
  return res
}

test('GET /thoughtdag/api/skills resolves blank root node via workspaceId, preserves source/path/modelInvocable, and filters userInvocable: false', async () => {
  const calls = []
  const skillRegistry = {
    async list({ cwd }) {
      calls.push(cwd)
      return [
        {
          name: 'ask-phytory',
          description: '禾络技能入口路由',
          source: 'project-dsh',
          path: '/ws/alpha/.dsh/skills/ask-phytory/SKILL.md',
          invocation: { modelInvocable: false, userInvocable: true },
        },
        {
          name: 'internal-only',
          description: 'Model only helper',
          source: 'project-dsh',
          path: '/ws/alpha/.dsh/skills/internal-only/SKILL.md',
          invocation: { modelInvocable: true, userInvocable: false },
        },
        {
          name: 'global-tool',
          description: 'User global skill',
          source: 'user-agents',
          path: '/Users/dev/.agents/skills/global-tool/SKILL.md',
          invocation: { modelInvocable: true, userInvocable: true },
        },
      ]
    },
  }

  const handler = createSkillsHandler({
    workspaceRegistry: {
      get: id => (id === 'ws-alpha' ? { id: 'ws-alpha', path: '/ws/alpha' } : undefined),
    },
    get(name) {
      if (name === 'skills') return skillRegistry
      return undefined
    },
  })

  const res = await callSkills(handler, 'workspaceId=ws-alpha')
  assert.equal(res.status, 200)
  assert.deepEqual(calls, ['/ws/alpha'])
  assert.equal(res.body.skills.length, 2)
  assert.equal(res.body.skills[0].name, 'ask-phytory')
  assert.equal(res.body.skills[0].role, 'methodology')
  assert.equal(res.body.skills[0].invocationPolicy, 'user-only')
  assert.equal(res.body.skills[0].modelInvocable, false)
  assert.equal(res.body.skills[1].name, 'global-tool')
  assert.equal(res.body.skills[1].source, 'user-agents')
  assert.equal(res.body.catalog.length, 32) // TypeScript-only skill is hidden without its workspace signal.
  assert.ok(Array.isArray(res.body.workspaceSignals))
})

test('GET /thoughtdag/api/skills gates setup-ts-deep-modules on typescript signal and POST /check-invocation blocks user-only silent calls', async () => {
  const skillRegistry = {
    async list() {
      return [
        { name: 'setup-ts-deep-modules', description: 'TS deep modules', source: 'project-dsh', invocation: { modelInvocable: false, userInvocable: true } },
        { name: 'ask-phytory', description: 'Router', source: 'project-dsh', invocation: { modelInvocable: false, userInvocable: true } },
      ]
    },
  }

  let signals = ['git']
  const handler = createSkillsHandler({}, {
    defaultCwd: '/ws/no-ts',
    skillRegistry,
    detectWorkspaceSignals: () => signals,
  })

  const noTs = await callSkills(handler, '')
  assert.equal(noTs.status, 200)
  assert.equal(noTs.body.skills.some(s => s.name === 'setup-ts-deep-modules'), false)
  assert.equal(noTs.body.catalog.some(s => s.name === 'setup-ts-deep-modules'), false)

  signals = ['git', 'typescript']
  const withTs = await callSkills(handler, '')
  assert.equal(withTs.status, 200)
  assert.equal(withTs.body.skills.some(s => s.name === 'setup-ts-deep-modules'), true)
  assert.equal(withTs.body.catalog.some(s => s.name === 'setup-ts-deep-modules'), true)

  // POST /thoughtdag/api/skills/check-invocation blocks silent invocation of user-only skill
  const postCheck = async (body) => {
    const payload = Buffer.from(JSON.stringify(body), 'utf8')
    const req = {
      method: 'POST',
      url: '/thoughtdag/api/skills/check-invocation',
      headers: { host: 'localhost:3080', origin: 'http://localhost:3080' },
      async *[Symbol.asyncIterator]() { yield payload },
    }
    const res = makeRes()
    await handler(req, res)
    return res
  }

  const denied = await postCheck({ targetSkill: 'paper-draft', callerSkill: 'implement-spec', invokedBy: 'skill' })
  assert.equal(denied.status, 403)
  assert.equal(denied.body.allowed, false)
  assert.equal(denied.body.code, 'USER_ONLY_SKILL_FORBIDDEN')

  const allowedComposable = await postCheck({ targetSkill: 'flint-charts', callerSkill: 'implement-spec', invokedBy: 'subagent' })
  assert.equal(allowedComposable.status, 200)
  assert.equal(allowedComposable.body.allowed, true)
})

test('GET /thoughtdag/api/skills prefers sessionId cwd over workspaceId and falls back to workingDirectory / defaultCwd', async () => {
  const seenCwds = []
  const skillRegistry = {
    async list({ cwd }) {
      seenCwds.push(cwd)
      return [{ name: 'flint-charts', description: '图表', source: 'project-dsh', invocation: { modelInvocable: true, userInvocable: true } }]
    },
  }

  const handler = createSkillsHandler({
    sessions: {
      get: id => (id === 'sess-1' ? { id: 'sess-1', cwd: '/ws/from-session' } : undefined),
    },
    workspaceRegistry: {
      get: id => (id === 'ws-1' ? { id: 'ws-1', path: '/ws/from-workspace' } : undefined),
    },
    get(name) {
      if (name === 'skills') return skillRegistry
      if (name === 'workingDirectory') return { defaultDirectory: '/ws/default-dir' }
      return undefined
    },
  })

  const withSession = await callSkills(handler, 'workspaceId=ws-1&sessionId=sess-1')
  assert.equal(withSession.status, 200)
  assert.equal(seenCwds[0], '/ws/from-session')

  const fallbackDefault = await callSkills(handler, '')
  assert.equal(fallbackDefault.status, 200)
  assert.equal(seenCwds[1], '/ws/default-dir')
})

test('GET /thoughtdag/api/skills enforces Host/Origin CSRF fence and rejects non-GET methods', async () => {
  const handler = createSkillsHandler({}, {
    defaultCwd: '/ws/default',
    skillRegistry: { async list() { return [] } },
  })

  assert.equal((await callSkills(handler, '', { host: 'evil.example' })).status, 403)
  assert.equal((await callSkills(handler, '', { host: 'localhost:3080?x=1' })).status, 403)
  assert.equal((await callSkills(handler, '', { host: 'localhost:3080', origin: 'http://evil.example' })).status, 403)
  assert.equal((await callSkills(handler, '', { host: 'localhost:3080', 'sec-fetch-site': 'cross-site' })).status, 403)
  assert.equal((await callSkills(handler, '', { host: 'localhost:3080', origin: 'http://localhost:3080' }, 'POST')).status, 405)
})

test('GET /thoughtdag/api/skills works safely under strict Cordis Proxy and registerSkillsRoutes mounts exact route', async () => {
  const registered = []
  const strictCtx = new Proxy({
    get(name) {
      if (name === 'skills') {
        return {
          async list({ cwd }) {
            return [{ name: 'lit-review', description: '文献综述', source: 'project-dsh', path: `${cwd}/.dsh/skills/lit-review/SKILL.md`, invocation: { modelInvocable: false, userInvocable: true } }]
          },
        }
      }
      if (name === 'workspaceRegistry') {
        return { get: id => (id === 'ws-proxy' ? { id: 'ws-proxy', path: '/ws/proxy' } : undefined) }
      }
      if (name === 'webServer') {
        return { register(route) { registered.push(route); return () => {} } }
      }
      return undefined
    },
    effect(fn) { return fn() },
  }, {
    get(target, prop) {
      if (prop === 'get' || prop === 'effect') return target[prop]
      throw new Error(`cannot get property "${String(prop)}" without inject`)
    },
  })

  registerSkillsRoutes(strictCtx, { mountPrefix: '/thoughtdag' })
  assert.equal(registered.length, 2)
  assert.equal(registered[0].path, '/thoughtdag/api/skills')
  assert.equal(registered[1].path, '/thoughtdag/api/skills/check-invocation')

  const res = await callSkills(registered[0].handler, 'workspaceId=ws-proxy')
  assert.equal(res.status, 200)
  assert.equal(res.body.skills[0].name, 'lit-review')
  assert.equal(res.body.skills[0].source, 'project-dsh')
  assert.equal(res.body.skills[0].modelInvocable, false)
})

test('GET /thoughtdag/api/skills acquires standing preset scope for blank root nodes and disposes lease', async () => {
  const scopeCalls = []
  let disposedCount = 0
  const standardScopeKey = Symbol('standard-preset-scope')
  const defaultScopeKey = Symbol('default-preset-scope')

  const handler = createSkillsHandler({
    get(name) {
      if (name === 'agentPresets') {
        return {
          async acquireScope(id) {
            scopeCalls.push(id)
            return {
              key: id === 'standard' ? standardScopeKey : defaultScopeKey,
              async [Symbol.asyncDispose]() {
                disposedCount += 1
              },
            }
          },
        }
      }
      if (name === 'skills') {
        return {
          async list({ cwd, scope }) {
            if (scope !== standardScopeKey) return []
            return [
              {
                name: 'ask-phytory',
                description: '禾络技能入口路由',
                source: 'project-dsh',
                path: `${cwd}/.dsh/skills/ask-phytory/SKILL.md`,
                invocation: { modelInvocable: false, userInvocable: true },
              },
            ]
          },
        }
      }
      return undefined
    },
  }, { defaultCwd: '/repo/root' })

  const res = await callSkills(handler, '')
  assert.equal(res.status, 200)
  assert.deepEqual(scopeCalls, [undefined, 'standard'])
  assert.equal(disposedCount, 2)
  assert.equal(res.body.skills.length, 1)
  assert.equal(res.body.skills[0].name, 'ask-phytory')
  assert.equal(res.body.skills[0].source, 'project-dsh')
})
