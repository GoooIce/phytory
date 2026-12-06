import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { CredentialVault } from '../../src/credential-vault.mjs';
import { DesktopHostSupervisor, locateDshNodeModules } from '../../src/host-supervisor.mjs';
import { authenticateHostSession } from '../../src/protocol-proxy.mjs';
import { generateDesktopRuntimeConfig } from '../../src/runtime-overlay.mjs';
import { makeAesCryptoAdapter } from '../test-helpers.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(__dirname, '../..');
const REPO_ROOT = resolve(APP_ROOT, '..', '..');

function locateElectronBinary() {
  if (typeof process.env.PHYTORY_ELECTRON_BIN === 'string' && existsSync(process.env.PHYTORY_ELECTRON_BIN)) {
    return process.env.PHYTORY_ELECTRON_BIN;
  }
  const macApp = join(APP_ROOT, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  if (existsSync(macApp)) return macApp;
  const winExe = join(APP_ROOT, 'node_modules/electron/dist/electron.exe');
  if (existsSync(winExe)) return winExe;
  const linuxBin = join(APP_ROOT, 'node_modules/electron/dist/electron');
  if (existsSync(linuxBin)) return linuxBin;
  return null;
}

const electronBin = locateElectronBinary();
const dshNodeModulesDir = locateDshNodeModules({ homeDir: homedir() });

test(
  'Electron 44 ELECTRON_RUN_AS_NODE host boots isolated PHYTORY_DATA_DIR with vault IPC & routes',
  {
    skip: !electronBin || !dshNodeModulesDir
      ? 'Electron binary or cached @deepseek-ai/dsh absent in headless CI environment'
      : false,
  },
  async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), 'phytory-live-host-'));
    let supervisor = null;
    try {
      const dshHomeDir = join(tempRoot, 'dsh-home');
      const dataDir = join(tempRoot, 'data');
      await mkdir(dshHomeDir, { recursive: true });
      await mkdir(dataDir, { recursive: true });

      const vault = new CredentialVault({
        filePath: join(tempRoot, 'secrets.enc'),
        cryptoAdapter: makeAesCryptoAdapter({ passphrase: 'live-ipc-test' }),
      });
      await vault.set('DEEPSEEK_API_KEY', 'sk-live-ipc-verified');

      const smokePackDir = join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack');
      const smokePluginPath = join(smokePackDir, 'dsh', 'plugin.mjs');
      const { profileDir, overlayFile } = await generateDesktopRuntimeConfig({
        dshHomeDir,
        repoRoot: REPO_ROOT,
        dshNodeModulesDir,
        dataDir,
        domainExtensions: [
          {
            id: 'smoke-fixture-pack',
            name: 'Smoke Fixture Pack',
            packVersionDir: smokePackDir,
            presets: ['smoke-neutral'],
            domainMode: {
              presetId: 'smoke-neutral',
              name: '中性冒烟模式',
              description: '用于验证可插拔领域包契约的最小中性模式',
              order: 100,
              basePreset: 'standard',
              skillMounting: 'dynamic',
              environmentNote: 'Neutral live boot note preserving {{literal}} tokens.',
            },
            skillsIndexPath: 'indexes/skills.json',
            quickTasksIndexPath: 'indexes/quick-tasks.json',
            mcpServers: [
              {
                serverName: 'smoke_stub',
                transport: 'stdio',
                endpointScope: 'local_stdio',
                runtime: 'node',
                entry: 'mcp/smoke_stub_mcp.mjs',
                readOnly: true,
                enabled: true,
                active: true,
                declaredTools: [
                  { name: 'smoke_lookup', readOnly: true, summary: 'Read-only neutral lookup' },
                ],
              },
            ],
          },
        ],
        domainPackBindings: {
          'smoke-fixture-pack': {},
        },
        extraPatches: [
          {
            insert: [
              {
                id: 'domain-pack-smoke-fixture-pack',
                name: pathToFileURL(smokePluginPath).href,
                config: { packId: 'smoke-fixture-pack' },
              },
            ],
          },
        ],
      });

      supervisor = new DesktopHostSupervisor({
        electronBin,
        hostEntryPath: join(APP_ROOT, 'src', 'host-entry.mjs'),
        dshNodeModulesDir,
        profileDir,
        overlayFile,
        dshHomeDir,
        dataDir,
        credentialVault: vault,
      });

      const ready = await supervisor.start();
      assert.ok(ready.baseUrl.startsWith('http://127.0.0.1:'));
      assert.equal(ready.hmrLoaded, false);
      assert.equal(ready.loaderHasInternal, true);
      assert.equal(supervisor.stderrTail.trim(), '');

      // Exchange auth cookie just like protocol-proxy does
      const cookie = await authenticateHostSession(ready.url);
      const headers = { cookie, origin: ready.baseUrl };

      const skillsRes = await fetch(`${ready.baseUrl}/thoughtdag/api/skills`, { headers });
      assert.equal(skillsRes.status, 200);
      const stdSkillsPayload = await skillsRes.json();
      assert.equal(
        stdSkillsPayload.skills.some((s) => s.domainPackId === 'smoke-fixture-pack'),
        false,
        'standard preset must have zero domain-mode skill residue',
      );

      // Verify Domain Mode agentPreset registered cleanly with zero-copy skills & dual-tier dataset gating
      const dmSkillsRes = await fetch(`${ready.baseUrl}/thoughtdag/api/skills?agentPreset=smoke-neutral`, { headers });
      assert.equal(dmSkillsRes.status, 200);
      const dmSkillsPayload = await dmSkillsRes.json();
      const dmByName = new Map(dmSkillsPayload.skills.map((s) => [s.name, s]));
      assert.equal(dmByName.get('smoke-check')?.source, 'domain-pack:smoke-fixture-pack');
      assert.ok(dmByName.get('smoke-check')?.path?.includes('smoke-fixture-pack'));
      assert.equal(dmByName.get('smoke-check')?.datasetReady, true);
      assert.equal(dmByName.get('smoke-check')?.modelInvocable, false);
      assert.equal(dmByName.get('smoke-summary-brief')?.datasetReady, true);
      assert.equal(dmByName.get('smoke-release-gate')?.invocationPolicy, 'user-only');
      assert.equal(dmByName.get('smoke-knowledge-audit')?.datasetReady, false);
      assert.equal(dmByName.get('smoke-knowledge-audit')?.disabled, true);
      assert.deepEqual(dmByName.get('smoke-knowledge-audit')?.missingDatasetSlots, ['smoke-knowledge']);
      assert.equal(dmByName.get('smoke-knowledge-audit')?.guidanceRoute, 'settings');

      // Verify user-only invocation guard on domain pack skill
      const checkGateRes = await fetch(`${ready.baseUrl}/thoughtdag/api/skills/check-invocation`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ targetSkill: 'smoke-release-gate', callerSkill: 'smoke-check', invokedBy: 'skill' }),
      });
      assert.equal(checkGateRes.status, 403);
      const checkGatePayload = await checkGateRes.json();
      assert.equal(checkGatePayload.code, 'USER_ONLY_SKILL_FORBIDDEN');

      // Verify zero-process static domain capabilities & quick-tasks via canonical /api/workbench/extensions endpoint
      const domExtRes = await fetch(`${ready.baseUrl}/thoughtdag/api/workbench/extensions`, { headers });
      assert.equal(domExtRes.status, 200);
      const domExtPayload = await domExtRes.json();
      assert.equal(domExtPayload.extensions.length, 1);
      assert.equal(domExtPayload.domainModes.length, 1);
      assert.equal(domExtPayload.domainModes[0].presetId, 'smoke-neutral');
      assert.equal(domExtPayload.domainModes[0].subdomainCount, 2);
      assert.equal(domExtPayload.domainModes[0].dynamicSkillCount, 4);
      assert.equal(domExtPayload.domainModes[0].quickTaskCount, 2);
      assert.equal(domExtPayload.domainModes[0].readOnlyToolCount, 1);

      const stdDomExtRes = await fetch(`${ready.baseUrl}/thoughtdag/api/workbench/extensions?presetId=standard`, { headers });
      assert.equal(stdDomExtRes.status, 200);
      const stdDomExtPayload = await stdDomExtRes.json();
      assert.equal(stdDomExtPayload.isDomainMode, false);
      assert.deepEqual(stdDomExtPayload.quickTasks, []);

      const canvasesRes = await fetch(`${ready.baseUrl}/api/workbench/canvases`, { headers });
      assert.equal(canvasesRes.status, 200);
      const wbRes = await fetch(`${ready.baseUrl}/thoughtdag/workbench.mjs`, { headers });
      assert.equal(wbRes.status, 200);

      // Verify frozen control IPC round-trips across all 5 sidecar states
      const quitRes = await supervisor.quitInspection();
      assert.equal(quitRes.activeTasks, false);
      for (const [status, baseUrl] of [
        ['starting', null],
        ['ready', 'http://127.0.0.1:49999'],
        ['restarting', null],
        ['degraded', null],
        ['stopped', null],
      ]) {
        const sidecarAck = await supervisor.updateSidecarEndpoint({
          packId: 'smoke-fixture-pack',
          baseUrl,
          status,
        });
        assert.equal(sidecarAck.ok, true);
        assert.equal(sidecarAck.baseUrl, baseUrl);
      }

      await supervisor.stop();
      supervisor = null;
    } finally {
      if (supervisor) {
        await supervisor.stop().catch(() => {});
      }
      await rm(tempRoot, { recursive: true, force: true });
    }
  },
);
