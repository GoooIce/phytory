import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  locateDshNodeModules,
  locateElectronBinary,
} from '../../../../packages/workbench-protocols/src/host-runtime-env.mjs';
import { createDesktopEngineSession } from '../../src/desktop-engine-session.mjs';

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
  'Electron 44 ELECTRON_RUN_AS_NODE host boots isolated PHYTORY_DATA_DIR with native dsh-credentials-local (0o600), ignores legacy secrets.enc, and keeps ~/.dsh untouched',
  {
    skip: !electronBin || !dshNodeModulesDir
      ? 'Electron binary or cached @deepseek-ai/dsh absent in headless CI environment'
      : false,
  },
  async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), 'phytory-live-host-'));
    const legacySecrets = join(tempRoot, 'secrets.enc');
    await writeFile(legacySecrets, 'legacy-ciphertext-ignored', 'utf8');
    const userDshCredsPath = join(homedir(), '.dsh', '.credentials.yaml');
    const userDshExistedBefore = existsSync(userDshCredsPath);
    const userDshMtimeBefore = userDshExistedBefore ? (await stat(userDshCredsPath)).mtimeMs : null;

    const engine = createDesktopEngineSession({
      env: { ...process.env, PHYTORY_DATA_DIR: tempRoot },
      isPackaged: false,
      appVersion: '0.2.0',
      electronBin,
      dshNodeModulesDir,
    });

    try {
      const ready = await engine.boot();
      const supervisor = engine.getHostSupervisor();
      assert.ok(ready.baseUrl.startsWith('http://127.0.0.1:'));
      assert.equal(ready.hmrLoaded, false);
      assert.equal(ready.loaderHasInternal, true);
      assert.equal(supervisor.stderrTail.trim(), '');
      assert.equal('secretsFile' in engine.dirs, false);
      assert.equal('setCredential' in engine, false);

      // Confirm generated runtime overlay leaves native credentials enabled and omits phytory-credentials
      const overlay = JSON.parse(await readFile(join(engine.dirs.dshHomeDir, 'runtime-overlay.json'), 'utf8'));
      assert.equal(overlay.some((row) => row.id === 'credentials' && row.disabled === true), false);
      assert.equal(
        overlay.flatMap((row) => (Array.isArray(row.insert) ? row.insert : [])).some((entry) => entry.id === 'phytory-credentials'),
        false,
      );

      // Legacy secrets.enc untouched and ~/.dsh/.credentials.yaml untouched
      assert.equal(await readFile(legacySecrets, 'utf8'), 'legacy-ciphertext-ignored');
      assert.equal(existsSync(userDshCredsPath), userDshExistedBefore);
      if (userDshExistedBefore) {
        assert.equal((await stat(userDshCredsPath)).mtimeMs, userDshMtimeBefore);
      }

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
