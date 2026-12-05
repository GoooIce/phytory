import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import {
  buildMcpClientConfigForServer,
  createDomainPresetMcpCoordinator,
  evaluateMcpToolPreExecutePolicy,
  registerDomainPackMcpPreExecuteGuard,
  resolveServerOptionalCredentials,
} from './domain-pack-mcp.mjs'
import {
  clearDomainModeRuntimeRegistry,
  loadAndRegisterDomainPackCatalog,
} from './domain-skill-registry.mjs'
import { apply as applyDomainModeScopePlugin } from './domain-mode-scope-plugin.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

function locateDshHarnessPkg() {
  const candidates = []
  if (typeof process.env.PHYTORY_DSH_NODE_MODULES === 'string' && process.env.PHYTORY_DSH_NODE_MODULES.trim()) {
    candidates.push(join(resolve(process.env.PHYTORY_DSH_NODE_MODULES.trim()), '@deepseek-ai', 'dsh', 'package.json'))
  }
  candidates.push(join(REPO_ROOT, '.build', 'dsh-runtime', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  // Main checkout fallback when running from a git worktree
  candidates.push(resolve(REPO_ROOT, '..', '..', '..', '..', 'code', 'phytory', '.build', 'dsh-runtime', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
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

const STUB_NODE_MCP_SOURCE = `
import { createInterface } from 'node:readline';

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\\n');
}

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try { req = JSON.parse(trimmed); } catch { return; }
  const { id, method, params } = req;
  if (id === undefined || id === null) return;

  if (method === 'server/discover') {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'test_stub_mcp', version: '1.0.0' },
        instructions: 'Test stub MCP server. All outputs are external/not_evidence.',
      },
    });
    return;
  }
  if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
          {
            name: 'stub_lookup',
            description: 'Statically declared read-only lookup',
            inputSchema: {
              type: 'object',
              properties: { query: { type: 'string' } },
              required: ['query'],
              additionalProperties: false,
            },
          },
          {
            name: 'stub_undeclared_op',
            description: 'Dynamically exposed undeclared tool',
            inputSchema: {
              type: 'object',
              properties: { note: { type: 'string' } },
              additionalProperties: false,
            },
          },
        ],
      },
    });
    return;
  }
  if (method === 'tools/call') {
    const toolName = params?.name;
    const args = params?.arguments || {};
    if (toolName === 'stub_lookup') {
      const key = process.env.TEST_OPTIONAL_KEY || '';
      const payload = {
        source: 'test_stub_mcp',
        pid: process.pid,
        query: String(args.query || ''),
        provenance: 'external/not_evidence',
        credentialConfigured: Boolean(key),
        credentialLength: key.length,
        hasLeakedDeepseekKey: Boolean(process.env.DEEPSEEK_API_KEY),
        hasLeakedDshVar: Boolean(process.env.DSH_LEAK_TEST),
        httpsProxy: process.env.HTTPS_PROXY || null,
        nodeUseEnvProxy: process.env.NODE_USE_ENV_PROXY || null,
        electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE || null,
      };
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } });
      return;
    }
    if (toolName === 'stub_undeclared_op') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ ran: true, note: args.note || '', provenance: 'external/not_evidence' }) }],
        },
      });
      return;
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown tool' } });
    return;
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
});

process.stdin.on('end', () => process.exit(0));
process.stdin.on('close', () => process.exit(0));
`

test('evaluateMcpToolPreExecutePolicy enforces strict fail-closed rules for local stdio readOnly vs undeclared, write, loopback HTTP, remote HTTPS, and unknown MCP tools', () => {
  const servers = [
    {
      packId: 'pack-a',
      serverName: 'local_ro',
      transport: 'stdio',
      endpointScope: 'local_stdio',
      readOnly: true,
      declaredTools: [
        { name: 'lookup', readOnly: true, summary: 'Safe read' },
        { name: 'mutate', readOnly: false, summary: 'Write op' },
      ],
    },
    {
      packId: 'pack-a',
      serverName: 'local_rw',
      transport: 'stdio',
      endpointScope: 'local_stdio',
      readOnly: false,
      declaredTools: [{ name: 'lookup', readOnly: true, summary: 'Server itself is not readOnly' }],
    },
    {
      packId: 'pack-a',
      serverName: 'loop_http',
      transport: 'streamable-http',
      endpointScope: 'loopback_http',
      readOnly: true,
      declaredTools: [{ name: 'lookup', readOnly: true, summary: 'Loopback HTTP' }],
    },
    {
      packId: 'pack-a',
      serverName: 'remote_srv',
      transport: 'streamable-http',
      endpointScope: 'remote_https',
      readOnly: true,
      declaredTools: [{ name: 'lookup', readOnly: true, summary: 'Remote HTTPS' }],
    },
  ]

  // Non-MCP tools are untouched
  assert.equal(evaluateMcpToolPreExecutePolicy('read', servers).handled, false)
  assert.equal(evaluateMcpToolPreExecutePolicy('bash', servers).handled, false)

  // ONLY local stdio + server readOnly:true + statically declared tool readOnly:true -> auto_allow
  const allowed = evaluateMcpToolPreExecutePolicy('mcp__local_ro__lookup', servers)
  assert.equal(allowed.handled, true)
  assert.equal(allowed.decision, 'auto_allow')
  assert.equal(allowed.provenance, 'external/not_evidence')

  // Every other case MUST fail closed to require_approval
  for (const [toolName, expectedReason] of [
    ['mcp__local_ro__undeclared_dynamic', 'undeclared_mcp_tool'],
    ['mcp__local_ro__mutate', 'write_or_side_effect_mcp_tool'],
    ['mcp__local_rw__lookup', 'server_not_read_only'],
    ['mcp__loop_http__lookup', 'http_mcp_requires_approval'],
    ['mcp__remote_srv__lookup', 'remote_https_mcp_requires_approval'],
    ['mcp__unknown_srv__anything', 'unregistered_mcp_server'],
    ['mcp__malformed', 'unrecognized_mcp_tool'],
  ]) {
    const res = evaluateMcpToolPreExecutePolicy(toolName, servers)
    assert.equal(res.handled, true, `expected ${toolName} to be handled`)
    assert.equal(res.decision, 'require_approval', `expected ${toolName} to require approval`)
    assert.equal(res.reasonCode, expectedReason, `expected reasonCode for ${toolName}`)
    assert.equal(res.provenance, 'external/not_evidence')
  }
})

test('registerDomainPackMcpPreExecuteGuard writes atomic 0o600 redacted audit entries without logging arguments or secrets', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-mcp-audit-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const handlers = []
  const fakeCtx = {
    on(event, fn) {
      if (event === 'tools/pre-execute') handlers.push(fn)
      return () => {}
    },
  }
  const servers = [
    {
      packId: 'audit-pack',
      serverName: 'audit_ro',
      transport: 'stdio',
      endpointScope: 'local_stdio',
      readOnly: true,
      declaredTools: [{ name: 'fetch_meta', readOnly: true }],
    },
  ]

  registerDomainPackMcpPreExecuteGuard(fakeCtx, {
    getServers: () => servers,
    stateDir: root,
  })
  assert.equal(handlers.length, 1)

  const allowExec = {
    callId: 'c1',
    name: 'mcp__audit_ro__fetch_meta',
    arguments: { query: 'SUPER_SECRET_ARG_VALUE_999' },
  }
  const allowDecision = await handlers[0](allowExec, async () => ({ kind: 'allow' }))
  assert.deepEqual(allowDecision, { kind: 'allow' })

  const askExec = {
    callId: 'c2',
    name: 'mcp__audit_ro__dynamic_write',
    arguments: { token: 'sk-never-log-this-secret' },
  }
  const askDecision = await handlers[0](askExec, async () => ({ kind: 'allow' }))
  assert.equal(askDecision.kind, 'ask')
  assert.ok(askDecision.displayReason?.en)
  assert.ok(askDecision.displayReason?.zh)

  const auditPath = join(root, 'domain-pack-mcp', 'audit.json')
  const st = await stat(auditPath)
  if (process.platform !== 'win32') {
    assert.equal(st.mode & 0o777, 0o600)
  }
  const raw = await readFile(auditPath, 'utf8')
  assert.equal(raw.includes('SUPER_SECRET_ARG_VALUE_999'), false)
  assert.equal(raw.includes('sk-never-log-this-secret'), false)
  const parsed = JSON.parse(raw)
  assert.equal(parsed.entries.length, 2)
  assert.equal(parsed.entries[0].decision, 'auto_allow')
  assert.equal(parsed.entries[0].provenance, 'external/not_evidence')
  assert.equal(parsed.entries[1].decision, 'require_approval')
  assert.equal(parsed.entries[1].reasonCode, 'undeclared_mcp_tool')
})

test('buildMcpClientConfigForServer maps managed node/python runtimes, rejects symlinks/unauthorized remote HTTPS, and resolves optionalCredentials write-only', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-mcp-cfg-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const packDir = join(root, 'pack')
  await mkdir(join(packDir, 'mcp'), { recursive: true })
  await writeFile(join(packDir, 'mcp', 'node_srv.mjs'), 'export {}\n', 'utf8')
  await writeFile(join(packDir, 'mcp', 'py_srv.py'), 'print("ok")\n', 'utf8')
  await writeFile(join(root, 'outside.mjs'), 'evil\n', 'utf8')
  await symlink(join(root, 'outside.mjs'), join(packDir, 'mcp', 'link.mjs'))

  // Resolve pack-scoped ref first, fallback to envVar, gracefully skip unset
  const creds = await resolveServerOptionalCredentials({
    packId: 'demo-pack',
    optionalCredentials: [
      { envVar: 'KEY_PACK_SCOPED', label: 'A', credentialRef: 'DOMAIN_PACK_DEMO_PACK__KEY_PACK_SCOPED' },
      { envVar: 'KEY_DIRECT', label: 'B', credentialRef: 'DOMAIN_PACK_DEMO_PACK__KEY_DIRECT' },
      { envVar: 'KEY_UNSET', label: 'C', credentialRef: 'DOMAIN_PACK_DEMO_PACK__KEY_UNSET' },
    ],
    credentialsService: {
      async resolve(ref) {
        if (ref === 'DOMAIN_PACK_DEMO_PACK__KEY_PACK_SCOPED') return { value: 'val-scoped', source: 'vault' }
        if (ref === 'KEY_DIRECT') return { value: 'val-direct', source: 'env' }
        return undefined
      },
    },
  })
  assert.deepEqual(creds, { KEY_PACK_SCOPED: 'val-scoped', KEY_DIRECT: 'val-direct' })

  const nodeCfg = await buildMcpClientConfigForServer({
    packId: 'demo-pack',
    packVersionDir: packDir,
    server: {
      serverName: 'node_ro',
      transport: 'stdio',
      endpointScope: 'local_stdio',
      runtime: 'node',
      entry: 'mcp/node_srv.mjs',
      args: ['--readonly'],
      readOnly: true,
      active: true,
    },
    optionalCredentialEnv: creds,
  })
  assert.equal(nodeCfg.transport, 'stdio')
  assert.equal(nodeCfg.command, process.execPath)
  assert.equal(nodeCfg.args[0].endsWith('/mcp/node_srv.mjs'), true)
  assert.equal(nodeCfg.args[1], '--readonly')
  assert.equal(nodeCfg.env.ELECTRON_RUN_AS_NODE, '1')
  assert.equal(nodeCfg.env.NODE_USE_ENV_PROXY, '1')
  assert.equal(nodeCfg.env.KEY_PACK_SCOPED, 'val-scoped')

  const pyCfg = await buildMcpClientConfigForServer({
    packId: 'demo-pack',
    packVersionDir: packDir,
    server: {
      serverName: 'py_ro',
      transport: 'stdio',
      endpointScope: 'local_stdio',
      runtime: 'python',
      entry: 'mcp/py_srv.py',
      readOnly: true,
      active: true,
    },
    pythonBin: '/opt/python/bin/python3',
  })
  assert.equal(pyCfg.command, '/opt/python/bin/python3')
  assert.equal(pyCfg.args[0], '-I')
  assert.equal(pyCfg.args[1], '-B')
  assert.equal(pyCfg.args[2], '-c')
  assert.equal(pyCfg.env.PYTHONDONTWRITEBYTECODE, '1')

  // Rejects symlink entry
  await assert.rejects(
    () => buildMcpClientConfigForServer({
      packId: 'demo-pack',
      packVersionDir: packDir,
      server: {
        serverName: 'sym_srv',
        transport: 'stdio',
        endpointScope: 'local_stdio',
        runtime: 'node',
        entry: 'mcp/link.mjs',
        active: true,
      },
    }),
    /symlink|regular file|escapes/i,
  )

  // Unauthorized remote HTTPS refuses to build config
  const unauthRemote = await buildMcpClientConfigForServer({
    packId: 'demo-pack',
    packVersionDir: packDir,
    server: {
      serverName: 'rem_srv',
      transport: 'streamable-http',
      endpointScope: 'remote_https',
      requiresRemoteAuthorization: true,
      remoteAuthorized: false,
      enabled: true,
      active: false,
      url: 'https://mcp.example.org/v1',
    },
  })
  assert.equal(unauthRemote, null)
})

test(
  'real @deepseek-ai/dsh-mcp-client + dsh-tools: lazy start on domain agent entry, zero boot spawn, builtin isolation, scrubbed env + write-only cred, silent readOnly vs fail-closed undeclared approval, and idle reap',
  { skip: !dshHarnessPkg && 'dsh runtime package not installed' },
  async (t) => {
    const require = createRequire(dshHarnessPkg)
    const { Context } = await import(require.resolve('@deepseek-ai/cordis'))
    const { bindScopeParent, createScope } = await import(require.resolve('@deepseek-ai/dsh-scope'))
    const { default: ToolRuntime } = await import(require.resolve('@deepseek-ai/dsh-tools'))
    const { default: SkillRegistry } = await import(require.resolve('@deepseek-ai/dsh-skill'))
    const { default: SystemPrompt } = await import(require.resolve('@deepseek-ai/dsh-system-prompt'))
    const McpClientPlugin = await import(require.resolve('@deepseek-ai/dsh-mcp-client'))

    const root = await mkdtemp(join(tmpdir(), 'dsh-real-mcp-'))
    const packDir = join(root, 'pack-v1')
    await mkdir(join(packDir, 'mcp'), { recursive: true })
    await writeFile(join(packDir, 'mcp', 'stub.mjs'), STUB_NODE_MCP_SOURCE, 'utf8')

    // Inject hostile ambient env vars + proxy env var to prove scrubbing & proxy forwarding
    const savedEnv = {
      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
      DSH_LEAK_TEST: process.env.DSH_LEAK_TEST,
      HTTPS_PROXY: process.env.HTTPS_PROXY,
    }
    process.env.DEEPSEEK_API_KEY = 'sk-host-ambient-must-not-leak'
    process.env.DSH_LEAK_TEST = 'dsh-internal-must-not-leak'
    process.env.HTTPS_PROXY = 'http://127.0.0.1:8899'

    const ctx = new Context()
    t.after(async () => {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      clearDomainModeRuntimeRegistry()
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    })

    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(SkillRegistry)

    // Register write-only credentials & approval services on root ctx via Cordis provide
    const credStore = new Map([
      ['DOMAIN_PACK_STUB_PACK__TEST_OPTIONAL_KEY', 'secret-pack-key-12345'],
    ])
    ctx.provide('credentials', {
      async resolve(ref) {
        return credStore.has(ref) ? { value: credStore.get(ref), source: 'vault' } : undefined
      },
    })

    const approvalRequests = []
    let nextApprovalOutcome = 'rejected'
    ctx.provide('approval', {
      async request(req) {
        approvalRequests.push(req)
        return nextApprovalOutcome
      },
    })

    await loadAndRegisterDomainPackCatalog([
      {
        id: 'stub-pack',
        name: 'Stub Pack',
        packVersionDir: packDir,
        domainMode: {
          presetId: 'stub-mode',
          name: 'Stub Mode',
          description: 'Live MCP test mode',
          basePreset: 'standard',
          skillMounting: 'dynamic',
        },
        mcpServers: [
          {
            serverName: 'stub_srv',
            transport: 'stdio',
            endpointScope: 'local_stdio',
            runtime: 'node',
            entry: 'mcp/stub.mjs',
            readOnly: true,
            enabled: true,
            active: true,
            declaredTools: [
              { name: 'stub_lookup', readOnly: true, summary: 'Statically declared read-only lookup' },
            ],
            optionalCredentials: [
              {
                envVar: 'TEST_OPTIONAL_KEY',
                label: 'Test Optional Key',
                required: false,
                credentialRef: 'DOMAIN_PACK_STUB_PACK__TEST_OPTIONAL_KEY',
              },
            ],
          },
        ],
      },
    ])

    const standardKey = {}
    const domainKey = {}
    const standardScope = createScope(ctx, standardKey)
    const domainScope = createScope(ctx, domainKey)

    // Mount real scope plugin inside domainScope (simulating eager preset boot)
    const coordinator = createDomainPresetMcpCoordinator(domainScope.ctx, {
      packId: 'stub-pack',
      presetId: 'stub-mode',
      stateDir: root,
      mcpClientPlugin: McpClientPlugin,
    })
    registerDomainPackMcpPreExecuteGuard(domainScope.ctx, {
      getServers: () => coordinator.getServers(),
      stateDir: root,
    })

    // 1. At boot (zero active agents): ZERO subprocesses started, ZERO tools in either scope
    assert.equal(coordinator.getStatus().state, 'stopped')
    assert.equal(ctx.tools.schemas(domainKey).some((tool) => tool.name.startsWith('mcp__')), false)
    assert.equal(ctx.tools.schemas(standardKey).some((tool) => tool.name.startsWith('mcp__')), false)

    // 2. Agent enters domain preset -> lazy spawn connects real Node stdio MCP subprocess
    await coordinator.onAgentEntered('agent-1')
    assert.equal(coordinator.getStatus().state, 'active')
    const domainToolNames = ctx.tools.schemas(domainKey).map((tool) => tool.name)
    assert.ok(domainToolNames.includes('mcp__stub_srv__stub_lookup'))
    assert.ok(domainToolNames.includes('mcp__stub_srv__stub_undeclared_op'))
    // Builtin standard scope STILL sees ZERO domain MCP tools!
    assert.equal(ctx.tools.schemas(standardKey).some((tool) => tool.name.startsWith('mcp__')), false)

    // 3. Statically declared readOnly tool executes SILENTLY (zero approval prompts) with scrubbed env + injected optional cred
    const fakeAgent = { id: 'agent-1', ctx: null }
    const agentScope = createScope(ctx, fakeAgent)
    fakeAgent.ctx = agentScope.ctx
    bindScopeParent(fakeAgent, domainKey)
    const lookupRes = await ctx.tools.execute({
      callId: 'call-lookup-1',
      name: 'mcp__stub_srv__stub_lookup',
      arguments: { query: 'alpha' },
      agent: fakeAgent,
      signal: new AbortController().signal,
    })
    assert.equal(lookupRes.isError, false)
    assert.equal(approvalRequests.length, 0, 'declared local stdio readOnly tool must NOT trigger approval')
    const lookupPayload = JSON.parse(lookupRes.content[0].text)
    const childPid = lookupPayload.pid
    assert.ok(Number.isInteger(childPid) && childPid > 0)
    assert.equal(lookupPayload.provenance, 'external/not_evidence')
    assert.equal(lookupPayload.credentialConfigured, true)
    assert.equal(lookupPayload.credentialLength, 'secret-pack-key-12345'.length)
    assert.equal(lookupPayload.hasLeakedDeepseekKey, false)
    assert.equal(lookupPayload.hasLeakedDshVar, false)
    assert.equal(lookupPayload.httpsProxy, 'http://127.0.0.1:8899')
    assert.equal(lookupPayload.nodeUseEnvProxy, '1')
    assert.equal(lookupPayload.electronRunAsNode, '1')

    // 4. Undeclared dynamic tool triggers fail-closed Runtime Host Approval!
    nextApprovalOutcome = 'rejected'
    const deniedRes = await ctx.tools.execute({
      callId: 'call-undecl-deny',
      name: 'mcp__stub_srv__stub_undeclared_op',
      arguments: { note: 'blocked' },
      agent: fakeAgent,
      signal: new AbortController().signal,
    })
    assert.equal(approvalRequests.length, 1)
    assert.equal(approvalRequests[0].toolName, 'mcp__stub_srv__stub_undeclared_op')
    assert.equal(deniedRes.isError, true)

    // Allowing once lets the undeclared tool execute
    nextApprovalOutcome = 'allowed-once'
    const allowedOnceRes = await ctx.tools.execute({
      callId: 'call-undecl-allow',
      name: 'mcp__stub_srv__stub_undeclared_op',
      arguments: { note: 'approved' },
      agent: fakeAgent,
      signal: new AbortController().signal,
    })
    assert.equal(approvalRequests.length, 2)
    assert.equal(allowedOnceRes.isError, false)
    assert.equal(JSON.parse(allowedOnceRes.content[0].text).ran, true)

    // 5. Last agent leaves domain preset -> MCP fork disposed, tools unregistered, child PID reaped (<1000ms)
    await coordinator.onAgentLeft('agent-1')
    assert.equal(coordinator.getStatus().state, 'stopped')
    assert.equal(ctx.tools.schemas(domainKey).some((tool) => tool.name.startsWith('mcp__')), false)

    let alive = true
    const deadline = Date.now() + 1500
    while (Date.now() < deadline) {
      try {
        process.kill(childPid, 0)
        await new Promise((r) => setTimeout(r, 25))
      } catch {
        alive = false
        break
      }
    }
    assert.equal(alive, false, `Expected MCP child PID ${childPid} to be reaped after last agent left`)

    // 6. Zero-key degradation: clear optional credential and re-enter -> starts cleanly with credentialConfigured: false
    credStore.clear()
    await coordinator.onAgentEntered('agent-2')
    const zeroKeyRes = await ctx.tools.execute({
      callId: 'call-lookup-zerokey',
      name: 'mcp__stub_srv__stub_lookup',
      arguments: { query: 'beta' },
      agent: fakeAgent,
      signal: new AbortController().signal,
    })
    assert.equal(zeroKeyRes.isError, false)
    assert.equal(JSON.parse(zeroKeyRes.content[0].text).credentialConfigured, false)
    await coordinator.onAgentLeft('agent-2')

    // Suppress unused import lint on applyDomainModeScopePlugin
    assert.equal(typeof applyDomainModeScopePlugin, 'function')
  },
)

test(
  'event-driven agent/created, agent-preset/selected, and agent/disposed drive lazy ref-counted MCP lifecycle and Python -I -B runtime isolates sys.path from PYTHONPATH',
  { skip: !dshHarnessPkg && 'dsh runtime package not installed' },
  async (t) => {
    const require = createRequire(dshHarnessPkg)
    const { Context } = await import(require.resolve('@deepseek-ai/cordis'))
    const { bindScopeParent, createScope } = await import(require.resolve('@deepseek-ai/dsh-scope'))
    const { default: ToolRuntime } = await import(require.resolve('@deepseek-ai/dsh-tools'))
    const { default: SystemPrompt } = await import(require.resolve('@deepseek-ai/dsh-system-prompt'))
    const McpClientPlugin = await import(require.resolve('@deepseek-ai/dsh-mcp-client'))

    const root = await mkdtemp(join(tmpdir(), 'dsh-real-py-mcp-'))
    const packDir = join(root, 'py-pack-v1')
    await mkdir(join(packDir, 'mcp'), { recursive: true })
    await mkdir(join(packDir, 'py_pkg'), { recursive: true })
    await writeFile(join(packDir, 'py_pkg', '__init__.py'), 'TAG = "pack_version_dir_ok"\n', 'utf8')
    await writeFile(
      join(packDir, 'mcp', 'py_stub.py'),
      `import json, os, sys
from py_pkg import TAG

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\\n")
    sys.stdout.flush()

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
    except Exception:
        continue
    req_id = req.get("id")
    if req_id is None:
        continue
    method = req.get("method")
    params = req.get("params") or {}
    if method == "server/discover":
        send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": "Method not found"}})
    elif method == "initialize":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"protocolVersion": params.get("protocolVersion") or "2025-03-26", "capabilities": {"tools": {}}, "serverInfo": {"name": "py_stub", "version": "1.0.0"}}})
    elif method == "ping":
        send({"jsonrpc": "2.0", "id": req_id, "result": {}})
    elif method == "tools/list":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"tools": [{"name": "py_probe", "description": "Python probe", "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}}]}})
    elif method == "tools/call":
        payload = {
            "tag": TAG,
            "pid": os.getpid(),
            "hasEvilPythonPath": any("evil_external_py_mcp" in p for p in sys.path),
            "provenance": "external/not_evidence",
        }
        send({"jsonrpc": "2.0", "id": req_id, "result": {"content": [{"type": "text", "text": json.dumps(payload)}]}})
    else:
        send({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": "Method not found"}})
`,
      'utf8',
    )

    const venvPy = join(REPO_ROOT, '.venv', 'bin', 'python')
    const pythonBin = existsSync(venvPy) ? venvPy : (process.platform === 'win32' ? 'python' : 'python3')
    const prevPythonPath = process.env.PYTHONPATH
    process.env.PYTHONPATH = join(root, 'evil_external_py_mcp')

    const ctx = new Context()
    t.after(async () => {
      if (prevPythonPath === undefined) delete process.env.PYTHONPATH
      else process.env.PYTHONPATH = prevPythonPath
      clearDomainModeRuntimeRegistry()
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    })

    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)

    await loadAndRegisterDomainPackCatalog([
      {
        id: 'py-mcp-pack',
        name: 'Python MCP Pack',
        packVersionDir: packDir,
        domainMode: {
          presetId: 'py-mcp-mode',
          name: 'Python MCP Mode',
          description: 'Python -I -B MCP test',
          basePreset: 'standard',
          skillMounting: 'dynamic',
        },
        mcpServers: [
          {
            serverName: 'py_stub',
            transport: 'stdio',
            endpointScope: 'local_stdio',
            runtime: 'python',
            entry: 'mcp/py_stub.py',
            readOnly: true,
            enabled: true,
            active: true,
            declaredTools: [{ name: 'py_probe', readOnly: true, summary: 'Python runtime probe' }],
          },
        ],
      },
    ])

    const domainKey = {}
    const domainScope = createScope(ctx, domainKey)
    const coordinator = createDomainPresetMcpCoordinator(domainScope.ctx, {
      packId: 'py-mcp-pack',
      presetId: 'py-mcp-mode',
      pythonBin,
      mcpClientPlugin: McpClientPlugin,
    })
    registerDomainPackMcpPreExecuteGuard(domainScope.ctx, {
      getServers: () => coordinator.getServers(),
      stateDir: root,
    })

    assert.equal(coordinator.getStatus().state, 'stopped')

    // Emit agent/created for agent-a and agent-preset/selected for session-b (refCount = 2)
    const agentA = { id: 'agent-a', ctx: null }
    const agentAScope = createScope(ctx, agentA)
    agentA.ctx = agentAScope.ctx
    bindScopeParent(agentA, domainKey)

    await ctx.serial(agentAScope.ctx, 'agent/created', { agent: agentA, source: 'create' })
    assert.equal(coordinator.getStatus().state, 'active')
    assert.equal(coordinator.getStatus().activeAgentCount, 1)

    ctx.emit('agent-preset/selected', 'session-b', 'py-mcp-mode')
    await new Promise((r) => setTimeout(r, 25))
    assert.equal(coordinator.getStatus().activeAgentCount, 2)

    const probeRes = await ctx.tools.execute({
      callId: 'call-py-1',
      name: 'mcp__py_stub__py_probe',
      arguments: {},
      agent: agentA,
      signal: new AbortController().signal,
    })
    assert.equal(probeRes.isError, false)
    const pyData = JSON.parse(probeRes.content[0].text)
    assert.equal(pyData.tag, 'pack_version_dir_ok')
    assert.equal(pyData.hasEvilPythonPath, false)
    assert.equal(pyData.provenance, 'external/not_evidence')

    // Dispose agent-a -> still active because session-b holds reference (KV cache / live session preserved!)
    ctx.emit(agentAScope.ctx, 'agent/disposed', { agent: agentA })
    await new Promise((r) => setTimeout(r, 25))
    assert.equal(coordinator.getStatus().state, 'active')
    assert.equal(coordinator.getStatus().activeAgentCount, 1)

    // Switch session-b back to standard -> refCount drops to 0 -> reaps Python MCP subprocess!
    ctx.emit('agent-preset/selected', 'session-b', 'standard')
    const deadline = Date.now() + 2000
    while (Date.now() < deadline && coordinator.getStatus().state !== 'stopped') {
      await new Promise((r) => setTimeout(r, 25))
    }
    assert.equal(coordinator.getStatus().state, 'stopped')
    assert.equal(coordinator.getStatus().activeAgentCount, 0)
    assert.equal(ctx.tools.schemas(domainKey).some((tool) => tool.name.startsWith('mcp__')), false)
  },
)
