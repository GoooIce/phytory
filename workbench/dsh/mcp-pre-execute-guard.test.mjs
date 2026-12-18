import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { locateDshPackageJson } from '../../packages/workbench-protocols/src/host-runtime-env.mjs'
import {
  MCP_PROVENANCE_TAG,
  appendMcpPreExecuteAuditEntry,
  evaluateMcpToolPreExecutePolicy,
  formatMcpPublicToolName,
  registerMcpPreExecuteGuard,
} from './mcp-pre-execute-guard.mjs'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const dshHarnessPkg = locateDshPackageJson({ repoRoot: REPO_ROOT })

test('evaluateMcpToolPreExecutePolicy enforces fail-closed read-only policy for all mcp__* tools', () => {
  assert.deepEqual(evaluateMcpToolPreExecutePolicy('bash', []), { handled: false })
  assert.deepEqual(evaluateMcpToolPreExecutePolicy('read_file', []), { handled: false })

  const servers = [
    {
      serverName: 'local_ro',
      transport: 'stdio',
      endpointScope: 'local_stdio',
      readOnly: true,
      enabled: true,
      active: true,
      declaredTools: [
        { name: 'lookup', readOnly: true },
        { name: 'mutate_row', readOnly: false },
      ],
    },
    {
      serverName: 'remote_srv',
      transport: 'streamable-http',
      endpointScope: 'remote_https',
      readOnly: true,
      enabled: true,
      active: true,
      remoteAuthorized: true,
      declaredTools: [{ name: 'fetch_item', readOnly: true }],
    },
    {
      serverName: 'disabled_srv',
      transport: 'stdio',
      endpointScope: 'local_stdio',
      readOnly: true,
      enabled: false,
      active: false,
      declaredTools: [{ name: 'ping', readOnly: true }],
    },
    {
      serverName: 'rw_srv',
      transport: 'stdio',
      endpointScope: 'local_stdio',
      readOnly: false,
      enabled: true,
      active: true,
      declaredTools: [{ name: 'inspect', readOnly: true }],
    },
  ]

  const allowed = evaluateMcpToolPreExecutePolicy(formatMcpPublicToolName('local_ro', 'lookup'), servers)
  assert.equal(allowed.handled, true)
  assert.equal(allowed.decision, 'auto_allow')
  assert.equal(allowed.reasonCode, 'declared_local_stdio_readonly')
  assert.equal(allowed.provenance, MCP_PROVENANCE_TAG)

  const writeTool = evaluateMcpToolPreExecutePolicy('mcp__local_ro__mutate_row', servers)
  assert.equal(writeTool.decision, 'require_approval')
  assert.equal(writeTool.reasonCode, 'write_or_side_effect_mcp_tool')

  const undeclared = evaluateMcpToolPreExecutePolicy('mcp__local_ro__sneaky_tool', servers)
  assert.equal(undeclared.decision, 'require_approval')
  assert.equal(undeclared.reasonCode, 'undeclared_mcp_tool')

  const unregistered = evaluateMcpToolPreExecutePolicy('mcp__unknown_srv__query', servers)
  assert.equal(unregistered.decision, 'require_approval')
  assert.equal(unregistered.reasonCode, 'unregistered_mcp_server')

  const malformed = evaluateMcpToolPreExecutePolicy('mcp__bad-format-without-separator', servers)
  assert.equal(malformed.decision, 'require_approval')
  assert.equal(malformed.reasonCode, 'unrecognized_mcp_tool')

  const remoteHttps = evaluateMcpToolPreExecutePolicy('mcp__remote_srv__fetch_item', servers)
  assert.equal(remoteHttps.decision, 'require_approval')
  assert.equal(remoteHttps.reasonCode, 'remote_https_mcp_requires_approval')

  const disabled = evaluateMcpToolPreExecutePolicy('mcp__disabled_srv__ping', servers)
  assert.equal(disabled.decision, 'require_approval')
  assert.equal(disabled.reasonCode, 'mcp_server_disabled')

  const rwServer = evaluateMcpToolPreExecutePolicy('mcp__rw_srv__inspect', servers)
  assert.equal(rwServer.decision, 'require_approval')
  assert.equal(rwServer.reasonCode, 'server_not_read_only')
})

test('appendMcpPreExecuteAuditEntry writes 0o600 redacted JSON without arguments or secrets and rejects symlinks', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-mcp-guard-audit-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const auditPath = join(root, 'mcp-guard', 'audit.json')
  const secretCanary = 'sk-secret-canary-argument-999'

  await appendMcpPreExecuteAuditEntry({
    auditFilePath: auditPath,
    entry: {
      timestamp: '2026-12-14T12:00:00.000Z',
      serverName: 'local_ro',
      toolName: 'mcp__local_ro__lookup',
      rawToolName: 'lookup',
      transport: 'stdio',
      endpointScope: 'local_stdio',
      decision: 'auto_allow',
      reasonCode: 'declared_local_stdio_readonly',
      arguments: { apiKey: secretCanary, query: 'PRIVATE_QUERY_TEXT' },
      output: secretCanary,
    },
  })

  const st = await stat(auditPath)
  assert.equal(st.mode & 0o777, 0o600)
  const raw = await readFile(auditPath, 'utf8')
  assert.equal(raw.includes(secretCanary), false)
  assert.equal(raw.includes('PRIVATE_QUERY_TEXT'), false)
  const parsed = JSON.parse(raw)
  assert.equal(parsed.schemaVersion, 1)
  assert.equal(parsed.entries.length, 1)
  assert.deepEqual(Object.keys(parsed.entries[0]).sort(), [
    'decision',
    'endpointScope',
    'provenance',
    'rawToolName',
    'reasonCode',
    'serverName',
    'timestamp',
    'toolName',
    'transport',
  ])

  const targetFile = join(root, 'outside.json')
  await writeFile(targetFile, '{}', 'utf8')
  const symAudit = join(root, 'symlink-audit.json')
  await symlink(targetFile, symAudit)
  await assert.rejects(() => appendMcpPreExecuteAuditEntry({
    auditFilePath: symAudit,
    entry: { toolName: 'mcp__x__y', decision: 'require_approval', reasonCode: 'unregistered_mcp_server' },
  }))
})

test(
  'real Cordis + @deepseek-ai/dsh-tools: registerMcpPreExecuteGuard auto-allows declared local stdio readOnly tools, fails closed on undeclared/external MCP tools, and preserves downstream deny',
  { skip: !dshHarnessPkg && 'dsh runtime package not installed' },
  async (t) => {
    const require = createRequire(dshHarnessPkg)
    const { Context } = await import(require.resolve('@deepseek-ai/cordis'))
    const { default: SystemPrompt } = await import(require.resolve('@deepseek-ai/dsh-system-prompt'))
    const { default: ToolRuntime } = await import(require.resolve('@deepseek-ai/dsh-tools'))
    const NativeToolRegistryPlugin = await import(require.resolve('@deepseek-ai/dsh-tool-registry-native'))

    const root = await mkdtemp(join(tmpdir(), 'dsh-mcp-guard-real-'))
    const ctx = new Context()
    t.after(async () => {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    })

    ctx.provide('sessionProjections')
    ctx.set('sessionProjections', {
      async register() {
        return { stateOf: () => undefined, release() {} }
      },
    })
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistryPlugin)
    const approvalRequests = []
    ctx.provide('approval')
    ctx.set('approval', {
      async request(req) {
        approvalRequests.push(req)
        return 'rejected'
      },
    })

    const stubOutput = {
      schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
      render: (data) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] }),
    }
    ctx.tools.register({
      name: 'native_read_only',
      description: 'Non-MCP tool',
      parameters: { type: 'object', properties: {} },
      output: stubOutput,
      async execute() { return { ok: true } },
    })
    ctx.tools.register({
      name: 'mcp__ref_srv__search_index',
      description: 'Declared read-only MCP tool',
      parameters: { type: 'object', properties: { q: { type: 'string' } } },
      output: stubOutput,
      async execute() { return { ok: true } },
    })
    ctx.tools.register({
      name: 'mcp__ref_srv__drop_index',
      description: 'Undeclared MCP tool',
      parameters: { type: 'object', properties: {} },
      output: stubOutput,
      async execute() { return { ok: true } },
    })

    registerMcpPreExecuteGuard(ctx, {
      stateDir: root,
      servers: [
        {
          serverName: 'ref_srv',
          transport: 'stdio',
          endpointScope: 'local_stdio',
          readOnly: true,
          enabled: true,
          active: true,
          declaredTools: [{ name: 'search_index', readOnly: true }],
        },
      ],
    })

    const nativeBatch = await ctx.tools.execute({
      calls: [{ type: 'tool_call', id: 'c-1', name: 'native_read_only', arguments: '{}' }],
      signal: new AbortController().signal,
    })
    const nativeRes = nativeBatch.results[0].result
    assert.equal(nativeRes.isError, false)
    assert.equal(approvalRequests.length, 0)

    const roMcpBatch = await ctx.tools.execute({
      calls: [{ type: 'tool_call', id: 'c-2', name: 'mcp__ref_srv__search_index', arguments: JSON.stringify({ q: 'CANARY_DO_NOT_AUDIT' }) }],
      signal: new AbortController().signal,
    })
    const roMcpRes = roMcpBatch.results[0].result
    assert.equal(roMcpRes.isError, false)
    assert.equal(approvalRequests.length, 0)

    const blockedBatch = await ctx.tools.execute({
      calls: [{ type: 'tool_call', id: 'c-3', name: 'mcp__ref_srv__drop_index', arguments: '{}' }],
      agent: { id: 'sess-mcp-guard-1' },
      signal: new AbortController().signal,
    })
    const blockedRes = blockedBatch.results[0].result
    assert.equal(blockedRes.isError, true)
    assert.equal(approvalRequests.length, 1)

    const auditJson = await readFile(join(root, 'mcp-guard', 'audit.json'), 'utf8')
    assert.equal(auditJson.includes('CANARY_DO_NOT_AUDIT'), false)
    const parsedAudit = JSON.parse(auditJson)
    assert.equal(parsedAudit.entries.length, 2)
    assert.deepEqual(
      parsedAudit.entries.map((e) => [e.toolName, e.decision]),
      [
        ['mcp__ref_srv__search_index', 'auto_allow'],
        ['mcp__ref_srv__drop_index', 'require_approval'],
      ],
    )
  },
)
