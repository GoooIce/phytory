import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createDomainPackController } from '../../src/domain-packs/controller.mjs';
import { makeTestPackDirs } from '../test-helpers.mjs';
import {
  clearDomainModeRuntimeRegistry,
  loadAndRegisterDomainPackCatalog,
} from '../../../../workbench/dsh/domain-skill-registry.mjs';
import { createDomainModeCapabilitiesHandler } from '../../../../workbench/dsh/domain-presets.mjs';
import { apply as applyDomainModeScopePlugin } from '../../../../workbench/dsh/domain-mode-scope-plugin.mjs';
import { getDomainPresetMcpLifecycleStatus } from '../../../../workbench/dsh/domain-pack-mcp.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(__dirname, '../..');
const REPO_ROOT = resolve(APP_ROOT, '..', '..');

function locateDshNodeModulesDir() {
  const candidates = [];
  if (typeof process.env.PHYTORY_DSH_NODE_MODULES === 'string' && process.env.PHYTORY_DSH_NODE_MODULES.trim()) {
    candidates.push(resolve(process.env.PHYTORY_DSH_NODE_MODULES.trim()));
  }
  candidates.push(join(REPO_ROOT, '.build', 'dsh-runtime', 'node_modules'));
  candidates.push(resolve(REPO_ROOT, '..', '..', '..', '..', 'code', 'phytory', '.build', 'dsh-runtime', 'node_modules'));
  const npx = join(homedir(), '.npm', '_npx');
  if (existsSync(npx)) {
    for (const dir of readdirSync(npx)) {
      candidates.push(join(npx, dir, 'node_modules'));
    }
  }
  for (const dir of candidates) {
    const pkg = join(dir, '@deepseek-ai', 'dsh', 'package.json');
    if (!existsSync(pkg)) continue;
    try {
      if (JSON.parse(readFileSync(pkg, 'utf8')).name === '@deepseek-ai/dsh') return dir;
    } catch { /* ignore */ }
  }
  return null;
}

const dshNodeModulesDir = locateDshNodeModulesDir();

test(
  'built smoke-fixture-pack.phytorypack end-to-end MCP lifecycle: zero-process static readOnlyToolCount, lazy Node stdio handshake, scrubbed env + write-only cred, silent readOnly vs fail-closed undeclared approval, 0o600 redacted audit, and idle PID reap',
  { skip: !dshNodeModulesDir && 'dsh runtime node_modules not installed' },
  async (t) => {
    const builtPackPath = join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack.phytorypack');
    assert.equal(existsSync(builtPackPath), true, 'Expected built fixtures/smoke-fixture-pack.phytorypack');

    const root = await mkdtemp(join(tmpdir(), 'd6-mcp-live-'));
    const dirs = makeTestPackDirs(root);

    const savedEnv = {
      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
      DSH_LIVE_TEST_SECRET: process.env.DSH_LIVE_TEST_SECRET,
      HTTPS_PROXY: process.env.HTTPS_PROXY,
    };
    process.env.DEEPSEEK_API_KEY = 'sk-ambient-deepseek-must-be-scrubbed';
    process.env.DSH_LIVE_TEST_SECRET = 'dsh-internal-must-be-scrubbed';
    process.env.HTTPS_PROXY = 'http://127.0.0.1:8899';

    const require = createRequire(join(dshNodeModulesDir, '@deepseek-ai', 'dsh', 'package.json'));
    const { Context } = await import(require.resolve('@deepseek-ai/cordis'));
    const { bindScopeParent, createScope } = await import(require.resolve('@deepseek-ai/dsh-scope'));
    const { default: ToolRuntime } = await import(require.resolve('@deepseek-ai/dsh-tools'));
    const { default: SkillRegistry } = await import(require.resolve('@deepseek-ai/dsh-skill'));
    const { default: SystemPrompt } = await import(require.resolve('@deepseek-ai/dsh-system-prompt'));

    const ctx = new Context();
    t.after(async () => {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      clearDomainModeRuntimeRegistry();
      await ctx.fiber.dispose();
      await rm(root, { recursive: true, force: true });
    });

    // 1. Import & boot real smoke-fixture-pack.phytorypack through DomainPackController
    const ctrl = createDomainPackController({ dirs });
    await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
    const imported = await ctrl.importArchive({ archivePath: builtPackPath, confirmed: true });
    assert.equal(imported.ok, true);
    assert.equal(imported.summary.capabilities.readOnlyToolCount, 1);
    assert.deepEqual(imported.summary.mcpServers, ['smoke_stub']);

    await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
    const overlay = ctrl.getOverlayContribution();
    await loadAndRegisterDomainPackCatalog(overlay.domainExtensions);

    // 2. GET /thoughtdag/api/domain-extensions computes static readOnlyToolCount === 1 with ZERO processes spawned
    const capsHandler = createDomainModeCapabilitiesHandler({});
    let capsStatus = 0;
    let capsBody = null;
    await capsHandler(
      { method: 'GET', url: '/thoughtdag/api/domain-extensions?presetId=smoke-neutral', headers: { host: '127.0.0.1:3080' } },
      {
        writeHead(s) { capsStatus = s; },
        end(raw) { capsBody = JSON.parse(String(raw)); },
      },
    );
    assert.equal(capsStatus, 200);
    assert.equal(capsBody.isDomainMode, true);
    assert.equal(capsBody.capabilities.readOnlyToolCount, 1);

    // 3. Mount real dsh services + domain-mode-scope-plugin inside isolated smoke-neutral scope
    await ctx.plugin(SystemPrompt);
    await ctx.plugin(ToolRuntime);
    await ctx.plugin(SkillRegistry);

    const credValue = 'smoke-write-only-secret-xyz-987';
    const vaultRefs = new Map([
      ['DOMAIN_PACK_SMOKE_FIXTURE_PACK__SMOKE_OPTIONAL_API_KEY', credValue],
    ]);
    ctx.provide('credentials', {
      async resolve(ref) {
        return vaultRefs.has(ref) ? { value: vaultRefs.get(ref), source: 'vault' } : undefined;
      },
    });

    const approvalCalls = [];
    let approvalOutcome = 'rejected';
    ctx.provide('approval', {
      async request(req) {
        approvalCalls.push(req);
        return approvalOutcome;
      },
    });

    const standardKey = {};
    const domainKey = {};
    createScope(ctx, standardKey);
    const domainScope = createScope(ctx, domainKey);

    applyDomainModeScopePlugin(domainScope.ctx, {
      packId: 'smoke-fixture-pack',
      packName: 'Smoke Fixture Pack',
      presetId: 'smoke-neutral',
      basePreset: 'standard',
      skillMounting: 'dynamic',
      dshNodeModulesDir,
      stateDir: root,
    });

    // Boot state: ZERO child processes spawned, ZERO MCP tools in either scope
    assert.equal(getDomainPresetMcpLifecycleStatus('smoke-neutral')?.state, 'stopped');
    assert.equal(ctx.tools.schemas(domainKey).some((tool) => tool.name.startsWith('mcp__')), false);
    assert.equal(ctx.tools.schemas(standardKey).some((tool) => tool.name.startsWith('mcp__')), false);

    // 4. Enter smoke-neutral via real agent/created event -> lazily spawns unpacked mcp/smoke_stub_mcp.mjs
    const agent = { id: 'live-agent-1', ctx: null };
    const agentScope = createScope(ctx, agent);
    agent.ctx = agentScope.ctx;
    bindScopeParent(agent, domainKey);

    await ctx.serial(agentScope.ctx, 'agent/created', { agent, source: 'create' });
    assert.equal(getDomainPresetMcpLifecycleStatus('smoke-neutral')?.state, 'active');

    const domainTools = ctx.tools.schemas(domainKey).map((tool) => tool.name);
    assert.ok(domainTools.includes('mcp__smoke_stub__smoke_lookup'));
    assert.ok(domainTools.includes('mcp__smoke_stub__smoke_undeclared_op'));
    assert.equal(ctx.tools.schemas(standardKey).some((tool) => tool.name.startsWith('mcp__')), false);

    // 5. Statically declared readOnly tool auto-allows silently with scrubbed env + write-only credential
    const lookupRes = await ctx.tools.execute({
      callId: 'live-call-1',
      name: 'mcp__smoke_stub__smoke_lookup',
      arguments: { query: 'neutral-record-001' },
      agent,
      signal: new AbortController().signal,
    });
    assert.equal(lookupRes.isError, false);
    assert.equal(approvalCalls.length, 0);
    const rawLookupText = lookupRes.content[0].text;
    assert.equal(rawLookupText.includes(credValue), false, 'MCP stub must NEVER echo plaintext secret');
    const lookupJson = JSON.parse(rawLookupText);
    assert.equal(lookupJson.source, 'smoke_stub_mcp');
    assert.equal(lookupJson.query, 'neutral-record-001');
    assert.equal(lookupJson.provenance, 'external/not_evidence');
    assert.equal(lookupJson.truncated, false);
    assert.equal(lookupJson.items[0].credentialConfigured, true);
    assert.equal(lookupJson.items[0].credentialLength, credValue.length);
    assert.equal(lookupJson.items[0].envCheck.hasDeepseekKey, false);
    assert.equal(lookupJson.items[0].envCheck.hasDshVar, false);
    assert.equal(lookupJson.items[0].envCheck.httpsProxy, 'http://127.0.0.1:8899');
    assert.equal(lookupJson.items[0].envCheck.nodeUseEnvProxy, '1');
    assert.equal(lookupJson.items[0].envCheck.electronRunAsNode, '1');
    const childPid = lookupJson.items[0].pid;
    assert.ok(Number.isInteger(childPid) && childPid > 0);

    // 6. Dynamically exposed undeclared tool MUST fail closed into Runtime Host Approval!
    approvalOutcome = 'rejected';
    const undeclDeny = await ctx.tools.execute({
      callId: 'live-call-2',
      name: 'mcp__smoke_stub__smoke_undeclared_op',
      arguments: { action: 'unauthorized-op' },
      agent,
      signal: new AbortController().signal,
    });
    assert.equal(approvalCalls.length, 1);
    assert.equal(approvalCalls[0].toolName, 'mcp__smoke_stub__smoke_undeclared_op');
    assert.equal(undeclDeny.isError, true);

    // 7. Verify 0o600 redacted audit file recorded both calls with zero secret/argument leaks
    const auditFile = join(root, 'domain-pack-mcp', 'audit.json');
    const auditStat = await stat(auditFile);
    if (process.platform !== 'win32') {
      assert.equal(auditStat.mode & 0o777, 0o600);
    }
    const auditRaw = await readFile(auditFile, 'utf8');
    assert.equal(auditRaw.includes(credValue), false);
    assert.equal(auditRaw.includes('neutral-record-001'), false);
    assert.equal(auditRaw.includes('unauthorized-op'), false);
    const auditJson = JSON.parse(auditRaw);
    assert.equal(auditJson.entries.length, 2);
    assert.equal(auditJson.entries[0].decision, 'auto_allow');
    assert.equal(auditJson.entries[0].provenance, 'external/not_evidence');
    assert.equal(auditJson.entries[1].decision, 'require_approval');
    assert.equal(auditJson.entries[1].reasonCode, 'undeclared_mcp_tool');

    // 8. Dispose agent -> MCP child process is reaped cleanly (< 1500ms, zero orphans)
    ctx.emit(agentScope.ctx, 'agent/disposed', { agent });
    let alive = true;
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      if (getDomainPresetMcpLifecycleStatus('smoke-neutral')?.state === 'stopped') {
        try {
          process.kill(childPid, 0);
        } catch {
          alive = false;
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(getDomainPresetMcpLifecycleStatus('smoke-neutral')?.state, 'stopped');
    assert.equal(alive, false, `Expected smoke_stub_mcp.mjs PID ${childPid} to exit on idle teardown`);
  },
);
