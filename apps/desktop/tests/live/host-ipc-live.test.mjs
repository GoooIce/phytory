import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createDesktopEngineSession } from '../../src/desktop-engine-session.mjs';
import { locateDshNodeModules } from '../../src/host-supervisor.mjs';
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
  'Electron 44 ELECTRON_RUN_AS_NODE host boots isolated PHYTORY_DATA_DIR via DesktopEngineSession with vault IPC & routes',
  {
    skip: !electronBin || !dshNodeModulesDir
      ? 'Electron binary or cached @deepseek-ai/dsh absent in headless CI environment'
      : false,
  },
  async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), 'phytory-live-host-'));
    const engine = createDesktopEngineSession({
      env: { ...process.env, PHYTORY_DATA_DIR: tempRoot },
      isPackaged: false,
      appVersion: '0.2.0',
      electronBin,
      dshNodeModulesDir,
      envFallback: {},
      cryptoAdapter: makeAesCryptoAdapter({ passphrase: 'live-ipc-test' }),
    });

    try {
      // Mount the real verified smoke-fixture-pack archive through DomainPackController
      const smokePackPath = join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack.phytorypack');
      const installed = await engine.importDomainPack({ archivePath: smokePackPath, confirmed: true });
      assert.equal(installed.ok, true, `Failed to import smoke-fixture-pack: ${installed.error}`);

      const ready = await engine.boot();
      const supervisor = engine.getHostSupervisor();
      assert.ok(ready.baseUrl.startsWith('http://127.0.0.1:'));
      assert.equal(ready.hmrLoaded, false);
      assert.equal(ready.loaderHasInternal, true);
      assert.equal(supervisor.stderrTail.trim(), '');

      // Write credential into OS-backed CredentialVault and verify redacted describe receipt
      const credInfo = await engine.setCredential('DEEPSEEK_API_KEY', 'sk-live-ipc-verified');
      assert.equal(credInfo.configured, true);
      assert.equal(credInfo.source, 'vault');
      assert.equal('value' in credInfo, false);

      const skillsRes = await engine.fetchHost('/thoughtdag/api/skills');
      assert.equal(skillsRes.status, 200);
      const stdSkillsPayload = await skillsRes.json();
      assert.equal(
        stdSkillsPayload.skills.some((s) => s.domainPackId === 'smoke-fixture-pack'),
        false,
        'standard preset must have zero domain-mode skill residue',
      );

      // Verify Domain Mode agentPreset registered cleanly with zero-copy skills & dual-tier dataset gating
      const dmSkillsRes = await engine.fetchHost('/thoughtdag/api/skills?agentPreset=smoke-neutral');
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
      const checkGateRes = await engine.fetchHost('/thoughtdag/api/skills/check-invocation', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ targetSkill: 'smoke-release-gate', callerSkill: 'smoke-check', invokedBy: 'skill' }),
      });
      assert.equal(checkGateRes.status, 403);
      const checkGatePayload = await checkGateRes.json();
      assert.equal(checkGatePayload.code, 'USER_ONLY_SKILL_FORBIDDEN');

      // Verify zero-process static domain capabilities & quick-tasks via canonical /api/workbench/extensions endpoint
      const domExtRes = await engine.fetchHost('/thoughtdag/api/workbench/extensions');
      assert.equal(domExtRes.status, 200);
      const domExtPayload = await domExtRes.json();
      assert.equal(domExtPayload.extensions.length, 1);
      assert.equal(domExtPayload.domainModes.length, 1);
      assert.equal(domExtPayload.domainModes[0].presetId, 'smoke-neutral');
      assert.equal(domExtPayload.domainModes[0].subdomainCount, 2);
      assert.equal(domExtPayload.domainModes[0].dynamicSkillCount, 4);
      assert.equal(domExtPayload.domainModes[0].quickTaskCount, 3);
      assert.equal(domExtPayload.domainModes[0].readOnlyToolCount, 1);

      const stdDomExtRes = await engine.fetchHost('/thoughtdag/api/workbench/extensions?presetId=standard');
      assert.equal(stdDomExtRes.status, 200);
      const stdDomExtPayload = await stdDomExtRes.json();
      assert.equal(stdDomExtPayload.isDomainMode, false);
      assert.deepEqual(stdDomExtPayload.quickTasks, []);

      const canvasesRes = await engine.fetchHost('/api/workbench/canvases');
      assert.equal(canvasesRes.status, 200);
      const wbRes = await engine.fetchHost('/thoughtdag/workbench.mjs');
      assert.equal(wbRes.status, 200);

      // Verify Confined Asset Route serves the installed pack's isolated panel
      const handleProtocol = engine.createProtocolHandler();
      const panelRes = await handleProtocol(
        new Request('phytory-app://app/domain-packs/smoke-fixture-pack/index.html'),
      );
      assert.equal(panelRes.status, 200);
      await panelRes.body?.cancel?.().catch(() => {});

      // Verify frozen control IPC round-trips across all 5 sidecar states
      const quitRes = await engine.inspectActiveTasks();
      assert.equal(quitRes.activeTasks, false);
      await engine.domainPackController.stopAllSidecars();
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

      await engine.stop();
      assert.equal(engine.getHostSupervisor(), null);
      assert.equal(engine.getHostSession(), null);
    } finally {
      await engine.stop().catch(() => {});
      await rm(tempRoot, { recursive: true, force: true });
    }
  },
);
