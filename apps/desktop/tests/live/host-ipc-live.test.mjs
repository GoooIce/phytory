import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  locateDshNodeModules,
  locateElectronBinary,
} from '../../../../packages/workbench-protocols/src/host-runtime-env.mjs';
import { createDesktopEngineSession } from '../../src/desktop-engine-session.mjs';
import { makeAesCryptoAdapter } from '../test-helpers.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(__dirname, '../..');
const REPO_ROOT = resolve(APP_ROOT, '..', '..');

const electronBin = locateElectronBinary({ appRoot: APP_ROOT, repoRoot: REPO_ROOT });
const dshNodeModulesDir = locateDshNodeModules({
  repoRoot: REPO_ROOT,
  homeDir: homedir(),
  includeNpxCache: true,
});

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
      assert.ok(Array.isArray(stdSkillsPayload.catalog));
      assert.ok(stdSkillsPayload.catalog.some((s) => s.name === 'forma'));

      const canvasesRes = await engine.fetchHost('/api/workbench/canvases');
      assert.equal(canvasesRes.status, 200);
      const wbRes = await engine.fetchHost('/thoughtdag/workbench.mjs');
      assert.equal(wbRes.status, 200);

      // Verify Confined Workspace Asset Route fails closed on unknown workspace without loopback fallthrough
      const handleProtocol = engine.createProtocolHandler();
      const missingAssetRes = await handleProtocol(
        new Request('phytory-app://app/workspace-assets/missing-ws/media/probe.png'),
      );
      assert.equal(missingAssetRes.status, 404);
      await missingAssetRes.body?.cancel?.().catch(() => {});

      const quitRes = await engine.inspectActiveTasks();
      assert.equal(quitRes.activeTasks, false);

      await engine.stop();
      assert.equal(engine.getHostSupervisor(), null);
      assert.equal(engine.getHostSession(), null);
    } finally {
      await engine.stop().catch(() => {});
      await rm(tempRoot, { recursive: true, force: true });
    }
  },
);
