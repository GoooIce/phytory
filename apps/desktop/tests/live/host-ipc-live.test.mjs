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

      const smokePluginPath = join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack', 'dsh', 'plugin.mjs');
      const { profileDir, overlayFile } = await generateDesktopRuntimeConfig({
        dshHomeDir,
        repoRoot: REPO_ROOT,
        dshNodeModulesDir,
        dataDir,
        domainPackBindings: {
          'smoke-fixture-pack': {
            'smoke-knowledge': { path: tempRoot, schemaVersion: '1.0', required: false },
          },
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
