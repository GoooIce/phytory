import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDomainPackController } from '../src/domain-packs/controller.mjs';
import { buildIntegrityManifest } from '../src/domain-packs/manifest-validator.mjs';
import { createZipArchive } from '../src/domain-packs/zip-archive.mjs';

function buildPackBuffer(manifestObj, extraFiles = {}) {
  const rawFiles = {
    'manifest.json': Buffer.from(`${JSON.stringify(manifestObj, null, 2)}\n`, 'utf8'),
    'dsh/plugin.mjs': Buffer.from(
      `export const name = ${JSON.stringify(manifestObj.packId)};\nexport function apply() {}\n`,
      'utf8',
    ),
    'panel/index.html': Buffer.from(
      `<!doctype html><html><body><h1>${manifestObj.packId}@${manifestObj.version}</h1></body></html>`,
      'utf8',
    ),
    ...extraFiles,
  };
  const integrity = buildIntegrityManifest(
    Object.entries(rawFiles).map(([path, content]) => ({ path, content })),
  );
  return createZipArchive([
    ...Object.entries(rawFiles).map(([path, content]) => ({ path, content })),
    { path: 'integrity.sha256', content: Buffer.from(integrity, 'utf8') },
  ]);
}

function makeTestDirs(root) {
  return {
    packagesDir: join(root, 'packages'),
    cacheDir: join(root, 'cache'),
    dataDir: join(root, 'data'),
    logsDir: join(root, 'logs'),
  };
}

test('importArchive dry-run vs confirmed install, overlay contribution, isolated panel serving, and traversal guards', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'd6-lifecycle-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = makeTestDirs(root);

  const manifest = {
    packId: 'alpha-pack',
    name: 'Alpha Pack',
    version: '1.0.0',
    compatibleHostContract: '^1.0.0',
    pythonMinor: '3.13',
    dshPlugin: { entry: 'dsh/plugin.mjs', tools: ['alpha_tool'] },
    workbenchExtensions: {
      presets: [{ id: 'alpha-preset', name: 'Alpha', scientific: false }],
      protocolPresets: { 'alpha.v1': 'alpha-preset' },
      slashSkills: [{ name: 'alpha-skill' }],
      ledgerRoutes: [
        {
          id: 'alpha-panel',
          labelZh: 'Alpha 面板',
          labelEn: 'Alpha Panel',
          isolatedPanelUrl: '/domain-packs/alpha-pack/index.html',
        },
      ],
    },
    isolatedPanels: [{ id: 'alpha-panel', entry: 'panel/index.html', routeId: 'alpha-panel' }],
  };
  const archivePath = join(root, 'alpha-1.0.0.phytorypack');
  await writeFile(archivePath, buildPackBuffer(manifest));

  const ctrl = createDomainPackController({ dirs });
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });

  // Dry-run does not write to packages/
  const dryRun = await ctrl.importArchive({ archivePath, confirmed: false });
  assert.equal(dryRun.ok, true);
  assert.equal(dryRun.confirmed, false);
  assert.equal(dryRun.summary.packId, 'alpha-pack');
  assert.deepEqual(dryRun.summary.tools, ['alpha_tool']);
  assert.equal(existsSync(join(dirs.packagesDir, 'alpha-pack')), false);

  // Confirmed install extracts atomically to packages/<packId>/versions/<semver>/
  const installed = await ctrl.importArchive({ archivePath, confirmed: true });
  assert.equal(installed.ok, true);
  assert.equal(installed.confirmed, true);
  assert.equal(installed.pendingRestart, true);
  assert.equal(
    existsSync(join(dirs.packagesDir, 'alpha-pack', 'versions', '1.0.0', 'manifest.json')),
    true,
  );

  // Overlay is NOT mutated mid-flight until next boot
  assert.deepEqual(ctrl.getOverlayContribution(), { domainExtensions: [], extraPatches: [] });

  // Boot picks up installed pack
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  const overlay = ctrl.getOverlayContribution();
  assert.equal(overlay.domainExtensions.length, 1);
  assert.equal(overlay.domainExtensions[0].id, 'alpha-pack');
  assert.equal(overlay.extraPatches.length, 1);

  // Isolated panel asset serving + path traversal / symlink guards
  const panelAsset = await ctrl.resolvePanelAsset('alpha-pack', 'index.html');
  assert.ok(panelAsset);
  assert.match(panelAsset.mimeType, /text\/html/);
  assert.match(panelAsset.body.toString('utf8'), /alpha-pack@1\.0\.0/);

  assert.equal(await ctrl.resolvePanelAsset('alpha-pack', '../manifest.json'), null);
  assert.equal(await ctrl.resolvePanelAsset('alpha-pack', 'sub\\index.html'), null);
  assert.equal(await ctrl.resolvePanelAsset('alpha-pack', 'missing.html'), null);

  // Symlink planted inside panel directory must be rejected
  await writeFile(join(root, 'secret.txt'), 'secret');
  await symlink(
    join(root, 'secret.txt'),
    join(dirs.packagesDir, 'alpha-pack', 'versions', '1.0.0', 'panel', 'leak.html'),
  );
  assert.equal(await ctrl.resolvePanelAsset('alpha-pack', 'leak.html'), null);

  // Disabling marks pendingRestart: true without half-hot-swapping
  const disabled = await ctrl.setEnabled({ packId: 'alpha-pack', enabled: false });
  assert.equal(disabled.ok, true);
  assert.equal(disabled.pendingRestart, true);
  assert.equal(ctrl.getOverlayContribution().domainExtensions.length, 1);
});

test('local archive reimport upgrades and downgrades while preserving dataset bindings until restart', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'd6-reimport-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = makeTestDirs(root);
  const ctrl = createDomainPackController({ dirs });
  const manifest = {
    packId: 'beta-pack', name: 'Beta Pack', version: '1.0.0',
    compatibleHostContract: '^1.0.0', pythonMinor: '3.13',
    isolatedPanels: [{ id: 'beta-panel', entry: 'panel/index.html' }],
    dataRequirements: [{ id: 'core-db', required: true, requiredFiles: ['data.txt'] }],
  };
  const archivePath = join(root, 'beta.phytorypack');
  const datasetDir = join(root, 'dataset');
  await mkdir(datasetDir);
  await writeFile(join(datasetDir, 'data.txt'), 'ok');
  await writeFile(archivePath, buildPackBuffer(manifest));
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0' });
  assert.equal((await ctrl.importArchive({ archivePath, confirmed: true })).ok, true);
  assert.equal((await ctrl.bindDataset({ packId: 'beta-pack', requirementId: 'core-db', directoryPath: datasetDir })).ok, true);
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0' });

  let runningVersion = '1.0.0';
  for (const version of ['1.1.0', '1.0.0']) {
    await writeFile(archivePath, buildPackBuffer({ ...manifest, version }));
    const imported = await ctrl.importArchive({ archivePath, confirmed: true });
    assert.equal(imported.ok, true);
    assert.equal(imported.activeVersion, version);
    assert.equal(imported.pendingRestart, true);
    const beforeRestart = await ctrl.resolvePanelAsset('beta-pack', 'index.html');
    assert.ok(beforeRestart.body.toString().includes(`beta-pack@${runningVersion}`));
    const listed = (await ctrl.list()).packs.find(pack => pack.packId === 'beta-pack');
    assert.equal(listed.bindings['core-db'].directoryPath, datasetDir);

    const boot = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0' });
    assert.equal(boot.packs.find(pack => pack.packId === 'beta-pack').status, 'ready');
    const afterRestart = await ctrl.resolvePanelAsset('beta-pack', 'index.html');
    assert.ok(afterRestart.body.toString().includes(`beta-pack@${version}`));
    runningVersion = version;
  }
});

test('boot precheck degrades incompatible packs, data_missing/data_mismatch packs, and safeMode cleanly', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'd6-degrade-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = makeTestDirs(root);

  const incompatPath = join(root, 'incompat.phytorypack');
  await writeFile(
    incompatPath,
    buildPackBuffer({
      packId: 'incompat-pack',
      name: 'Incompat Pack',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      pythonMinor: '3.13',
    }),
  );

  const dataPackPath = join(root, 'datapack.phytorypack');
  await writeFile(
    dataPackPath,
    buildPackBuffer({
      packId: 'data-pack',
      name: 'Data Pack',
      version: '1.0.0',
      compatibleHostContract: '^1.0.0',
      pythonMinor: '3.13',
      dataRequirements: [
        {
          id: 'main-data',
          required: true,
          requiredFiles: ['meta.json'],
          versionFile: 'meta.json',
          expectedSchemaVersion: 2,
        },
      ],
    }),
  );

  const ctrl = createDomainPackController({ dirs, hostContractVersion: '1.0.0', pythonMinor: '3.13' });
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });

  // Importing incompatible pack with confirmed: true installs or rejects?Wait: if already installed from an older host version:
  // Install while hostContract was ^2.0.0, then reboot on 1.0.0!
  const oldHostCtrl = createDomainPackController({ dirs, hostContractVersion: '2.0.0', pythonMinor: '3.13' });
  await oldHostCtrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.equal((await oldHostCtrl.importArchive({ archivePath: incompatPath, confirmed: true })).ok, true);

  assert.equal((await ctrl.importArchive({ archivePath: dataPackPath, confirmed: true })).ok, true);

  // Boot on 1.0.0 with missing dataset:
  const boot1 = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  const incompatState = boot1.packs.find((p) => p.packId === 'incompat-pack');
  const dataState = boot1.packs.find((p) => p.packId === 'data-pack');
  assert.equal(incompatState.status, 'incompatible_disabled');
  assert.equal(dataState.status, 'data_missing');
  assert.ok(boot1.banners.some((b) => b.packId === 'incompat-pack' && b.code === 'incompatible_disabled'));
  assert.ok(boot1.banners.some((b) => b.packId === 'data-pack' && b.code === 'data_missing'));
  assert.equal(existsSync(join(dirs.packagesDir, 'incompat-pack', 'versions', '1.0.0')), true);

  // Bind dataset with mismatched schemaVersion -> data_mismatch
  const dsDir = join(root, 'ds');
  await mkdir(dsDir, { recursive: true });
  await writeFile(join(dsDir, 'meta.json'), JSON.stringify({ schemaVersion: 1 }));
  await ctrl.bindDataset({ packId: 'data-pack', requirementId: 'main-data', directoryPath: dsDir });
  const boot2 = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.equal(boot2.packs.find((p) => p.packId === 'data-pack').status, 'data_mismatch');

  // Fix schemaVersion -> ready
  await writeFile(join(dsDir, 'meta.json'), JSON.stringify({ schemaVersion: 2 }));
  const boot3 = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.equal(boot3.packs.find((p) => p.packId === 'data-pack').status, 'ready');

  // safeMode disables all packs cleanly without deleting state or bindings
  const bootSafe = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: true });
  assert.equal(bootSafe.safeMode, true);
  assert.deepEqual(ctrl.getOverlayContribution(), { domainExtensions: [], extraPatches: [] });
});
