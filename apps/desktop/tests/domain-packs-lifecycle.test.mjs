import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createConfinedAssetResolver } from '../../../packages/workbench-protocols/src/confined-asset-resolver.mjs';
import { createDomainPackController } from '../src/domain-packs/controller.mjs';
import * as packManager from '../src/domain-packs/pack-manager.mjs';
import { validateDatasetRequirement } from '../src/domain-packs/pack-manager.mjs';
import { buildDomainPackArchive, makeTestPackDirs } from './test-helpers.mjs';

function buildPackBuffer(manifestObj, extraFiles = {}) {
  return buildDomainPackArchive(manifestObj, {
    extraFiles,
    includeDefaultPlugin: true,
    includeDefaultPanel: true,
  });
}

test('importArchive dry-run vs confirmed install, overlay contribution, isolated panel serving, and traversal guards', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'd6-lifecycle-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = makeTestPackDirs(root);

  const manifest = {
    packId: 'alpha-pack',
    name: 'Alpha Pack',
    version: '1.0.0',
    compatibleHostContract: '^2.0.0',
    domainMode: {
      presetId: 'alpha-preset',
      name: 'Alpha',
      description: 'Alpha domain mode',
      basePreset: 'standard',
      skillMounting: 'dynamic',
    },
    dshPlugin: { entry: 'dsh/plugin.mjs', tools: ['alpha_tool'] },
    workbenchExtensions: {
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

  // Dry-run does not write to packages/ and returns packId + archivePath for confirmation
  const dryRun = await ctrl.importArchive({ archivePath, confirmed: false });
  assert.equal(dryRun.ok, true);
  assert.equal(dryRun.confirmed, false);
  assert.equal(dryRun.packId, 'alpha-pack');
  assert.equal(dryRun.archivePath, archivePath);
  assert.equal(dryRun.summary.packId, 'alpha-pack');
  assert.deepEqual(dryRun.summary.tools, ['alpha_tool']);
  assert.equal(existsSync(join(dirs.packagesDir, 'alpha-pack')), false);

  // Confirmed install extracts atomically to packages/<packId>/versions/<semver>/
  const installed = await ctrl.importArchive({ archivePath, confirmed: true });
  assert.equal(installed.ok, true);
  assert.equal(installed.confirmed, true);
  assert.equal(installed.packId, 'alpha-pack');
  assert.equal(installed.pendingRestart, true);
  assert.equal(
    existsSync(join(dirs.packagesDir, 'alpha-pack', 'versions', '1.0.0', 'manifest.json')),
    true,
  );

  // Overlay is NOT mutated mid-flight until next boot
  const beforeBootOverlay = ctrl.getOverlayContribution();
  assert.deepEqual(beforeBootOverlay.domainExtensions, []);
  assert.deepEqual(beforeBootOverlay.extraPatches, []);

  // Boot picks up installed pack including top-level domainMode
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  const overlay = ctrl.getOverlayContribution();
  assert.equal(overlay.domainExtensions.length, 1);
  assert.equal(overlay.domainExtensions[0].id, 'alpha-pack');
  assert.deepEqual(overlay.domainExtensions[0].presets, ['alpha-preset']);
  assert.equal(overlay.domainExtensions[0].domainMode.presetId, 'alpha-preset');
  assert.equal(Object.hasOwn(overlay.domainExtensions[0], 'descriptor'), false);
  assert.equal(overlay.extraPatches.length, 1);

  // Legacy panel-only / duplicated controller helpers are removed in favor of confinedAssetLookup seam
  assert.equal(ctrl.resolvePanelAsset, undefined);
  assert.equal(ctrl.resolveConfinedAsset, undefined);
  assert.equal(packManager.resolveSafePackAsset, undefined);

  // Isolated panel asset serving + path traversal / symlink guards through the unified resolver seam
  const resolver = createConfinedAssetResolver(ctrl.confinedAssetLookup);
  const panelAsset = await resolver.resolve({
    method: 'GET',
    rawPathname: '/domain-packs/alpha-pack/index.html',
  });
  assert.equal(panelAsset.ok, true);
  assert.equal(panelAsset.status, 200);
  assert.match(panelAsset.mimeType, /text\/html/);
  assert.match(panelAsset.body.toString('utf8'), /alpha-pack@1\.0\.0/);

  assert.equal((await resolver.resolve({ method: 'GET', rawPathname: '/domain-packs/alpha-pack/../manifest.json' })).status, 403);
  assert.equal((await resolver.resolve({ method: 'GET', rawPathname: '/domain-packs/alpha-pack/sub\\index.html' })).status, 403);
  assert.equal((await resolver.resolve({ method: 'GET', rawPathname: '/domain-packs/alpha-pack/missing.html' })).status, 404);

  // Symlink planted inside panel directory must be rejected
  await writeFile(join(root, 'secret.txt'), 'secret');
  await symlink(
    join(root, 'secret.txt'),
    join(dirs.packagesDir, 'alpha-pack', 'versions', '1.0.0', 'panel', 'leak.html'),
  );
  assert.equal((await resolver.resolve({ method: 'GET', rawPathname: '/domain-packs/alpha-pack/leak.html' })).status, 403);

  // Disabling marks pendingRestart: true without half-hot-swapping
  const disabled = await ctrl.setEnabled({ packId: 'alpha-pack', enabled: false });
  assert.equal(disabled.ok, true);
  assert.equal(disabled.pendingRestart, true);
  assert.equal(ctrl.getOverlayContribution().domainExtensions.length, 1);
});

test('local archive reimport upgrades and downgrades while preserving dataset bindings until restart', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'd6-reimport-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = makeTestPackDirs(root);
  const ctrl = createDomainPackController({ dirs });
  const manifest = {
    packId: 'beta-pack', name: 'Beta Pack', version: '1.0.0',
    compatibleHostContract: '^2.0.0',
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

  const resolver = createConfinedAssetResolver(ctrl.confinedAssetLookup);
  let runningVersion = '1.0.0';
  for (const version of ['1.1.0', '1.0.0']) {
    await writeFile(archivePath, buildPackBuffer({ ...manifest, version }));
    const imported = await ctrl.importArchive({ archivePath, confirmed: true });
    assert.equal(imported.ok, true);
    assert.equal(imported.activeVersion, version);
    assert.equal(imported.pendingRestart, true);
    const beforeRestart = await resolver.resolve({ method: 'GET', rawPathname: '/domain-packs/beta-pack/index.html' });
    assert.equal(beforeRestart.ok, true);
    assert.ok(beforeRestart.body.toString().includes(`beta-pack@${runningVersion}`));
    const listed = (await ctrl.list()).packs.find(pack => pack.packId === 'beta-pack');
    assert.equal(listed.bindings['core-db'].directoryPath, datasetDir);

    const boot = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0' });
    assert.equal(boot.packs.find(pack => pack.packId === 'beta-pack').status, 'ready');
    const afterRestart = await resolver.resolve({ method: 'GET', rawPathname: '/domain-packs/beta-pack/index.html' });
    assert.equal(afterRestart.ok, true);
    assert.ok(afterRestart.body.toString().includes(`beta-pack@${version}`));
    runningVersion = version;
  }
});

test('boot precheck degrades incompatible packs, Markdown frontmatter data_missing/data_mismatch, optional slots, and safeMode cleanly', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'd6-degrade-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = makeTestPackDirs(root);

  const legacyPath = join(root, 'legacy-v1.phytorypack');
  await writeFile(
    legacyPath,
    buildPackBuffer({
      packId: 'legacy-v1-pack',
      name: 'Legacy v1 Pack',
      version: '1.0.0',
      compatibleHostContract: '^1.0.0',
    }),
  );

  const incompatPath = join(root, 'incompat.phytorypack');
  await writeFile(
    incompatPath,
    buildPackBuffer({
      packId: 'incompat-pack',
      name: 'Incompat Pack',
      version: '1.0.0',
      compatibleHostContract: '^3.0.0',
    }),
  );

  const payloadBytes = Buffer.from('streaming-checksum-sample-data\n', 'utf8');
  const payloadSha = createHash('sha256').update(payloadBytes).digest('hex');

  const dataPackPath = join(root, 'datapack.phytorypack');
  await writeFile(
    dataPackPath,
    buildPackBuffer({
      packId: 'data-pack',
      name: 'Data Pack',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      pythonMinor: '3.13',
      sidecar: { entry: 'sidecar/app.py', healthPath: '/health' },
      dataRequirements: [
        {
          id: 'main-data',
          required: true,
          requiredFiles: ['payload.txt'],
          expectedSchemaVersion: '2.0',
          checksums: { 'payload.txt': payloadSha },
        },
        {
          id: 'extra-data',
          required: false,
          versionFile: 'docs/catalog.md',
          expectedSchemaVersion: '1.1',
        },
      ],
    }, { 'sidecar/app.py': 'print("ok")\n' }),
  );

  const ctrl = createDomainPackController({ dirs, hostContractVersion: '2.0.0', pythonMinor: '3.13' });
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });

  // 1. Legacy ^1.0.0 archive is fail-closed rejected on confirmed import under 2.0.0
  const legacyImport = await ctrl.importArchive({ archivePath: legacyPath, confirmed: true });
  assert.equal(legacyImport.ok, false);
  assert.equal(legacyImport.code, 'ERR_INCOMPATIBLE_PACK');
  assert.equal(existsSync(join(dirs.packagesDir, 'legacy-v1-pack')), false);

  // Install a ^3.0.0 pack via a 3.0.0 host controller, then reboot on 2.0.0 to test incompatible_disabled
  const futureHostCtrl = createDomainPackController({ dirs, hostContractVersion: '3.0.0', pythonMinor: '3.13' });
  await futureHostCtrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.equal((await futureHostCtrl.importArchive({ archivePath: incompatPath, confirmed: true })).ok, true);

  assert.equal((await ctrl.importArchive({ archivePath: dataPackPath, confirmed: true })).ok, true);

  // Boot on 2.0.0 with missing required dataset
  const boot1 = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  const incompatState = boot1.packs.find((p) => p.packId === 'incompat-pack');
  const dataState = boot1.packs.find((p) => p.packId === 'data-pack');
  assert.equal(incompatState.status, 'incompatible_disabled');
  assert.equal(dataState.status, 'data_missing');
  assert.ok(boot1.banners.some((b) => b.packId === 'incompat-pack' && b.code === 'incompatible_disabled'));
  assert.ok(boot1.banners.some((b) => b.packId === 'data-pack' && b.code === 'data_missing'));
  assert.equal(existsSync(join(dirs.packagesDir, 'incompat-pack', 'versions', '1.0.0')), true);

  // 2. Reject undeclared requirementId without mutating bindings.json
  const dsDir = join(root, 'ds');
  await mkdir(join(dsDir, 'knowledge'), { recursive: true });
  await writeFile(join(dsDir, 'payload.txt'), payloadBytes);
  await writeFile(join(dsDir, 'knowledge', 'index.md'), '---\nschemaVersion: "2.0"\n---\n# Index\n');
  const undeclared = await ctrl.bindDataset({ packId: 'data-pack', requirementId: 'ghost-slot', directoryPath: dsDir });
  assert.equal(undeclared.ok, false);
  assert.equal(undeclared.code, 'ERR_DATASET_REQUIREMENT_UNDECLARED');

  // 3. Reject binding with invalid schemaVersion without persisting to bindings.json
  const badDsDir = join(root, 'bad-ds');
  await mkdir(join(badDsDir, 'knowledge'), { recursive: true });
  await writeFile(join(badDsDir, 'payload.txt'), payloadBytes);
  // Exact string comparison: "2" must not match "2.0"
  await writeFile(join(badDsDir, 'knowledge', 'index.md'), '---\nschemaVersion: "2"\n---\n# Wrong\n');
  const rejectedBind = await ctrl.bindDataset({ packId: 'data-pack', requirementId: 'main-data', directoryPath: badDsDir });
  assert.equal(rejectedBind.ok, false);
  assert.equal(rejectedBind.validation.status, 'data_mismatch');
  assert.equal(existsSync(join(dirs.packagesDir, 'bindings.json')), false);

  // 4. Reject legacy .json versionFile completely
  const jsonVerRes = await validateDatasetRequirement(
    { id: 'legacy-json', versionFile: 'dataset.json', expectedSchemaVersion: '1.0' },
    { directoryPath: dsDir },
  );
  assert.equal(jsonVerRes.ok, false);
  assert.equal(jsonVerRes.status, 'data_mismatch');

  // 5. Valid Markdown frontmatter (default knowledge/index.md) + streaming SHA-256 passes
  const goodBind = await ctrl.bindDataset({ packId: 'data-pack', requirementId: 'main-data', directoryPath: dsDir });
  assert.equal(goodBind.ok, true);
  assert.equal(goodBind.pendingRestart, true);
  assert.equal(goodBind.validation.schemaVersion, '2.0');

  // Bind optional slot cleanly first, then corrupt it on disk to simulate post-bind drift
  const optDir = join(root, 'opt-ds');
  await mkdir(join(optDir, 'docs'), { recursive: true });
  await writeFile(join(optDir, 'docs', 'catalog.md'), '---\nschemaVersion: "1.1"\n---\n# Opt\n');
  const optBind = await ctrl.bindDataset({ packId: 'data-pack', requirementId: 'extra-data', directoryPath: optDir });
  assert.equal(optBind.ok, true);

  const bootValidOpt = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.equal(bootValidOpt.packs.find((p) => p.packId === 'data-pack').status, 'ready');
  const realDsDir = await realpath(dsDir);
  const realOptDir = await realpath(optDir);
  assert.deepEqual(ctrl.getOverlayContribution().domainPackBindings['data-pack'], {
    'main-data': { path: realDsDir, schemaVersion: '2.0', required: true },
    'extra-data': { path: realOptDir, schemaVersion: '1.1', required: false },
  });

  // Drift optional slot schemaVersion -> boot stays ready (does NOT block sidecar), excludes invalid slot, emits optional_data_mismatch banner
  await writeFile(join(optDir, 'docs', 'catalog.md'), '---\nschemaVersion: "9.9"\n---\n# Drifted\n');
  const bootOptDrift = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.equal(bootOptDrift.packs.find((p) => p.packId === 'data-pack').status, 'ready');
  assert.ok(bootOptDrift.banners.some((b) => b.packId === 'data-pack' && b.code === 'optional_data_mismatch'));
  assert.deepEqual(ctrl.getOverlayContribution().domainPackBindings['data-pack'], {
    'main-data': { path: realDsDir, schemaVersion: '2.0', required: true },
  });

  // 6. Explicit unbind via directoryPath: null removes slot and marks pendingRestart: true
  const unbindRes = await ctrl.bindDataset({ packId: 'data-pack', requirementId: 'extra-data', directoryPath: null });
  assert.equal(unbindRes.ok, true);
  assert.equal(unbindRes.unbound, true);
  assert.equal(unbindRes.pendingRestart, true);
  const persistedBindings = JSON.parse(await readFile(join(dirs.packagesDir, 'bindings.json'), 'utf8'));
  assert.equal(persistedBindings.bindings['data-pack']['extra-data'], undefined);
  assert.equal(persistedBindings.bindings['data-pack']['main-data'].directoryPath, dsDir);

  // safeMode disables all packs cleanly without deleting state or bindings
  const bootSafe = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: true });
  assert.equal(bootSafe.safeMode, true);
  assert.deepEqual(ctrl.getOverlayContribution().domainExtensions, []);
  assert.deepEqual(ctrl.getOverlayContribution().extraPatches, []);
});

test('controller defaults remote https MCP servers to inactive/unauthorized, persists per-server toggles, resets auth on URL change, and forwards overlay MCP metadata', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'd6-mcp-ctrl-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = makeTestPackDirs(root);

  const manifestV1 = {
    packId: 'mcp-ctrl-pack',
    name: 'MCP Ctrl Pack',
    version: '1.0.0',
    compatibleHostContract: '^2.0.0',
    domainMode: {
      presetId: 'mcp-ctrl-mode',
      name: 'MCP Ctrl Mode',
      description: 'Validates MCP state persistence',
      basePreset: 'standard',
      skillMounting: 'dynamic',
    },
    mcpServers: [
      {
        serverName: 'local_stub',
        transport: 'stdio',
        runtime: 'node',
        entry: 'mcp/stub.mjs',
        readOnly: true,
        declaredTools: [{ name: 'lookup', readOnly: true, summary: 'Lookup' }],
        optionalCredentials: [
          { envVar: 'PUBLIC_DATA_API_KEY', label: 'Public Data API Key', required: false },
        ],
      },
      {
        serverName: 'remote_db',
        transport: 'streamable-http',
        url: 'https://mcp.example.org/v1',
        readOnly: true,
        declaredTools: [{ name: 'remote_search', readOnly: true, summary: 'Remote search' }],
      },
    ],
  };

  const archivePath = join(root, 'mcp-ctrl-1.0.0.phytorypack');
  await writeFile(
    archivePath,
    buildDomainPackArchive(manifestV1, {
      includeDefaultPlugin: false,
      includeDefaultPanel: false,
      extraFiles: { 'mcp/stub.mjs': 'process.stdin.resume();\n' },
    }),
  );

  const ctrl = createDomainPackController({ dirs });
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });

  const installed = await ctrl.importArchive({ archivePath, confirmed: true });
  assert.equal(installed.ok, true);

  // Immediately after import: local_stub enabled=true, remote_db enabled=false & remoteAuthorized=false
  const listed1 = await ctrl.list();
  const pack1 = listed1.packs.find((p) => p.packId === 'mcp-ctrl-pack');
  assert.ok(pack1);
  assert.equal(pack1.mcpServers.length, 2);
  const local1 = pack1.mcpServers.find((s) => s.serverName === 'local_stub');
  const remote1 = pack1.mcpServers.find((s) => s.serverName === 'remote_db');
  assert.equal(local1.enabled, true);
  assert.equal(local1.requiresRemoteAuthorization, false);
  assert.equal(remote1.enabled, false);
  assert.equal(remote1.remoteAuthorized, false);
  assert.equal(remote1.requiresRemoteAuthorization, true);
  assert.equal(pack1.optionalCredentials.length, 1);
  assert.equal(pack1.optionalCredentials[0].envVar, 'PUBLIC_DATA_API_KEY');
  assert.equal(pack1.optionalCredentials[0].credentialRef, 'DOMAIN_PACK_MCP_CTRL_PACK__PUBLIC_DATA_API_KEY');

  // Trying to enable remote_db without remoteAuthorized must fail closed
  const blockedEnable = await ctrl.setMcpServerState({
    packId: 'mcp-ctrl-pack',
    serverName: 'remote_db',
    enabled: true,
  });
  assert.equal(blockedEnable.ok, false);
  assert.equal(blockedEnable.code, 'ERR_MCP_REMOTE_AUTHORIZATION_REQUIRED');

  // Undeclared serverName must fail closed
  const undeclared = await ctrl.setMcpServerState({
    packId: 'mcp-ctrl-pack',
    serverName: 'ghost_srv',
    enabled: true,
  });
  assert.equal(undeclared.ok, false);
  assert.equal(undeclared.code, 'ERR_MCP_SERVER_UNDECLARED');

  // Boot before remote authorization -> overlay marks local_stub active=true and remote_db active=false
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  const overlay1 = ctrl.getOverlayContribution();
  assert.equal(overlay1.domainExtensions.length, 1);
  const ext1 = overlay1.domainExtensions[0];
  assert.equal(ext1.mcpServers.find((s) => s.serverName === 'local_stub').active, true);
  assert.equal(ext1.mcpServers.find((s) => s.serverName === 'remote_db').active, false);

  // Explicit secondary authorization + enable for remote_db, and disable local_stub
  const authRes = await ctrl.setMcpServerState({
    packId: 'mcp-ctrl-pack',
    serverName: 'remote_db',
    remoteAuthorized: true,
    enabled: true,
  });
  assert.equal(authRes.ok, true);
  assert.equal(authRes.pendingRestart, true);
  assert.equal(authRes.state.remoteAuthorized, true);
  assert.equal(authRes.state.enabled, true);

  const disableLocal = await ctrl.setMcpServerState({
    packId: 'mcp-ctrl-pack',
    serverName: 'local_stub',
    enabled: false,
  });
  assert.equal(disableLocal.ok, true);

  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  const ext2 = ctrl.getOverlayContribution().domainExtensions[0];
  assert.equal(ext2.mcpServers.find((s) => s.serverName === 'local_stub').active, false);
  assert.equal(ext2.mcpServers.find((s) => s.serverName === 'remote_db').active, true);
  assert.equal(ext2.mcpServers.find((s) => s.serverName === 'remote_db').remoteAuthorized, true);

  // Upgrade with changed remote URL MUST reset remoteAuthorized & enabled back to false
  const manifestV2 = {
    ...manifestV1,
    version: '1.1.0',
    mcpServers: [
      manifestV1.mcpServers[0],
      { ...manifestV1.mcpServers[1], url: 'https://new-host.example.org/v2' },
    ],
  };
  await writeFile(
    archivePath,
    buildDomainPackArchive(manifestV2, {
      includeDefaultPlugin: false,
      includeDefaultPanel: false,
      extraFiles: { 'mcp/stub.mjs': 'process.stdin.resume();\n' },
    }),
  );
  assert.equal((await ctrl.importArchive({ archivePath, confirmed: true })).ok, true);
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  const ext3 = ctrl.getOverlayContribution().domainExtensions[0];
  assert.equal(ext3.mcpServers.find((s) => s.serverName === 'remote_db').remoteAuthorized, false);
  assert.equal(ext3.mcpServers.find((s) => s.serverName === 'remote_db').active, false);
  // Preserved local_stub enabled=false across upgrade
  assert.equal(ext3.mcpServers.find((s) => s.serverName === 'local_stub').active, false);

  // Revoking remoteAuthorized forces enabled=false too
  await ctrl.setMcpServerState({ packId: 'mcp-ctrl-pack', serverName: 'remote_db', remoteAuthorized: true, enabled: true });
  const revokeRes = await ctrl.setMcpServerState({ packId: 'mcp-ctrl-pack', serverName: 'remote_db', remoteAuthorized: false });
  assert.equal(revokeRes.ok, true);
  assert.equal(revokeRes.state.remoteAuthorized, false);
  assert.equal(revokeRes.state.enabled, false);
});

test('bindDataset, setMcpServerState, and setEnabled fail closed when an installed pack with integrity.sha256 is tampered on disk', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'd6-tamper-failclosed-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = makeTestPackDirs(root);

  const manifest = {
    packId: 'tamper-pack',
    name: 'Tamper Guard Pack',
    version: '1.0.0',
    compatibleHostContract: '^2.0.0',
    dataRequirements: [
      { id: 'ref-data', required: false, requiredFiles: ['ready.txt'] },
    ],
    mcpServers: [
      {
        serverName: 'tamper_stub',
        transport: 'stdio',
        runtime: 'node',
        entry: 'mcp/stub.mjs',
        readOnly: true,
        declaredTools: [{ name: 'lookup', readOnly: true, summary: 'Lookup' }],
      },
    ],
  };

  const archivePath = join(root, 'tamper-1.0.0.phytorypack');
  await writeFile(
    archivePath,
    buildDomainPackArchive(manifest, {
      includeDefaultPlugin: false,
      includeDefaultPanel: false,
      extraFiles: { 'mcp/stub.mjs': 'process.stdin.resume();\n' },
    }),
  );

  const dsDir = join(root, 'valid-ds');
  await mkdir(dsDir, { recursive: true });
  await writeFile(join(dsDir, 'ready.txt'), 'ok\n', 'utf8');

  const ctrl = createDomainPackController({ dirs });
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.equal((await ctrl.importArchive({ archivePath, confirmed: true })).ok, true);
  // Disable pack cleanly first so we can verify re-enabling after tamper fails closed
  assert.equal((await ctrl.setEnabled({ packId: 'tamper-pack', enabled: false })).ok, true);

  const versionDir = join(dirs.packagesDir, 'tamper-pack', 'versions', '1.0.0');
  const statePath = join(dirs.packagesDir, 'state.json');
  const bindingsPath = join(dirs.packagesDir, 'bindings.json');
  const stateBeforeTamper = await readFile(statePath, 'utf8');

  // 1. Tamper with verified MCP entry file on disk -> all lifecycle mutations must fail closed
  await writeFile(join(versionDir, 'mcp', 'stub.mjs'), 'console.error("tampered");\n', 'utf8');

  const bindAfterEntryTamper = await ctrl.bindDataset({
    packId: 'tamper-pack',
    requirementId: 'ref-data',
    directoryPath: dsDir,
  });
  assert.equal(bindAfterEntryTamper.ok, false);
  assert.equal(bindAfterEntryTamper.code, 'ERR_INTEGRITY_MISMATCH');
  assert.equal(existsSync(bindingsPath), false);

  const mcpAfterEntryTamper = await ctrl.setMcpServerState({
    packId: 'tamper-pack',
    serverName: 'tamper_stub',
    enabled: false,
  });
  assert.equal(mcpAfterEntryTamper.ok, false);
  assert.equal(mcpAfterEntryTamper.code, 'ERR_INTEGRITY_MISMATCH');

  const enableAfterEntryTamper = await ctrl.setEnabled({ packId: 'tamper-pack', enabled: true });
  assert.equal(enableAfterEntryTamper.ok, false);
  assert.equal(enableAfterEntryTamper.code, 'ERR_INTEGRITY_MISMATCH');
  assert.equal(await readFile(statePath, 'utf8'), stateBeforeTamper);

  // 2. Restore MCP entry and tamper manifest.json directly -> all three still fail closed
  await writeFile(join(versionDir, 'mcp', 'stub.mjs'), 'process.stdin.resume();\n', 'utf8');
  await writeFile(
    join(versionDir, 'manifest.json'),
    `${JSON.stringify({ ...manifest, name: 'Tampered Name' }, null, 2)}\n`,
    'utf8',
  );

  const bindAfterManifestTamper = await ctrl.bindDataset({
    packId: 'tamper-pack',
    requirementId: 'ref-data',
    directoryPath: dsDir,
  });
  assert.equal(bindAfterManifestTamper.ok, false);
  assert.equal(bindAfterManifestTamper.code, 'ERR_INTEGRITY_MISMATCH');
  assert.equal(existsSync(bindingsPath), false);

  const mcpAfterManifestTamper = await ctrl.setMcpServerState({
    packId: 'tamper-pack',
    serverName: 'tamper_stub',
    enabled: false,
  });
  assert.equal(mcpAfterManifestTamper.ok, false);
  assert.equal(mcpAfterManifestTamper.code, 'ERR_INTEGRITY_MISMATCH');

  const enableAfterManifestTamper = await ctrl.setEnabled({ packId: 'tamper-pack', enabled: true });
  assert.equal(enableAfterManifestTamper.ok, false);
  assert.equal(enableAfterManifestTamper.code, 'ERR_INTEGRITY_MISMATCH');
  assert.equal(await readFile(statePath, 'utf8'), stateBeforeTamper);
});

test('fixtures/smoke-fixture-pack panel emitted panelId and report.id stay aligned with manifest declarations', async () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const fixtureDir = join(repoRoot, 'fixtures', 'smoke-fixture-pack');
  const manifest = JSON.parse(await readFile(join(fixtureDir, 'manifest.json'), 'utf8'));
  const panelHtml = await readFile(join(fixtureDir, 'panel', 'index.html'), 'utf8');
  const panelJs = await readFile(join(fixtureDir, 'panel', 'panel.js'), 'utf8');
  const combinedPanelSource = `${panelHtml}\n${panelJs}`;

  assert.doesNotMatch(panelHtml, /<script\b[^>]*\btype\s*=\s*["']module["']/i, 'smoke panel HTML must use classic deferred scripts');
  assert.match(panelHtml, /<script\s+defer\s+src="\.\/phytory-panel-bridge\.js"\s*><\/script>/);
  assert.match(panelHtml, /<script\s+defer\s+src="\.\/panel\.js"\s*><\/script>/);

  const declaredIds = new Set([
    ...(Array.isArray(manifest.isolatedPanels) ? manifest.isolatedPanels.map((p) => p?.id).filter(Boolean) : []),
    ...(Array.isArray(manifest.reportPresets) ? manifest.reportPresets.map((p) => p?.id).filter(Boolean) : []),
    ...(Array.isArray(manifest.workbenchExtensions?.reportPresets)
      ? manifest.workbenchExtensions.reportPresets.map((p) => p?.id).filter(Boolean)
      : []),
    ...(Array.isArray(manifest.workbenchExtensions?.ledgerRoutes)
      ? manifest.workbenchExtensions.ledgerRoutes.map((r) => (typeof r === 'object' ? r?.id : r)).filter(Boolean)
      : []),
  ]);
  assert.ok(declaredIds.size > 0, 'smoke-fixture-pack manifest must declare at least one panel or reportPreset id');

  const emittedPanelIds = [...combinedPanelSource.matchAll(/panelId\s*:\s*['"]([a-z0-9][a-z0-9_-]*)['"]/gi)].map((m) => m[1]);
  assert.ok(emittedPanelIds.length > 0, 'smoke-fixture-pack panel must declare at least one panelId');
  for (const id of emittedPanelIds) {
    assert.ok(
      declaredIds.has(id),
      `smoke-fixture-pack panel emits panelId "${id}" which is missing from manifest.json (${[...declaredIds].join(', ')})`,
    );
  }

  const emittedReportIds = [
    ...combinedPanelSource.matchAll(/(?:report\s*:\s*\{|sendStageSendCanvas\s*\(\s*\{)[\s\S]{0,200}?\bid\s*:\s*['"]([a-z0-9][a-z0-9_-]*)['"]/gi),
  ].map((m) => m[1]);
  assert.ok(emittedReportIds.length > 0, 'smoke-fixture-pack panel must emit at least one canvas snapshot report.id');
  for (const id of emittedReportIds) {
    assert.ok(
      declaredIds.has(id),
      `smoke-fixture-pack panel emits report.id "${id}" which is missing from manifest.json (${[...declaredIds].join(', ')})`,
    );
  }
});

test('confinedAssetLookup fails closed with 403 in safeMode and when a pack is disabled on boot', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'd6-confined-state-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = makeTestPackDirs(root);

  const manifest = {
    packId: 'gated-viewer',
    name: 'Gated Viewer',
    version: '1.0.0',
    compatibleHostContract: '^2.0.0',
    isolatedPanels: [{ id: 'p1', entry: 'panel/index.html' }],
    dataRequirements: [{ id: 'ref-slot', required: true, requiredFiles: ['info.json'] }],
  };
  const archivePath = join(root, 'gated-1.0.0.phytorypack');
  await writeFile(
    archivePath,
    buildPackBuffer(manifest, { 'panel/mesh.glb': Buffer.from([1, 2, 3, 4]) }),
  );
  const dsDir = join(root, 'ds');
  await mkdir(dsDir, { recursive: true });
  await writeFile(join(dsDir, 'info.json'), '{"ok":true}\n', 'utf8');

  const ctrl = createDomainPackController({ dirs });
  const resolver = createConfinedAssetResolver(ctrl.confinedAssetLookup);
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.equal((await ctrl.importArchive({ archivePath, confirmed: true })).ok, true);
  assert.equal((await ctrl.bindDataset({ packId: 'gated-viewer', requirementId: 'ref-slot', directoryPath: dsDir })).ok, true);

  // Safe mode rejects panel & dataset confined routes (GET JSON error + HEAD empty body) and propagates safeMode in overlay
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: true });
  assert.equal(ctrl.getOverlayContribution().safeMode, true);
  assert.deepEqual(ctrl.getOverlayContribution().disabledDomainPackIds, ['gated-viewer']);
  const safePanel = await resolver.resolve({ method: 'GET', rawPathname: '/domain-packs/gated-viewer/mesh.glb' });
  assert.equal(safePanel.ok, false);
  assert.equal(safePanel.status, 403);
  assert.deepEqual(JSON.parse(safePanel.body.toString('utf8')), { error: 'safe_mode_active' });
  const safePanelHead = await resolver.resolve({ method: 'HEAD', rawPathname: '/domain-packs/gated-viewer/mesh.glb' });
  assert.equal(safePanelHead.status, 403);
  assert.equal(safePanelHead.body, null);
  const safeDs = await resolver.resolve({ method: 'GET', rawPathname: '/domain-packs/gated-viewer/datasets/ref-slot/info.json' });
  assert.equal(safeDs.ok, false);
  assert.equal(safeDs.status, 403);

  // Disabled pack rejects panel & dataset confined routes after boot and propagates disabledDomainPackIds in overlay
  await ctrl.setEnabled({ packId: 'gated-viewer', enabled: false });
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.equal(ctrl.getOverlayContribution().safeMode, false);
  assert.deepEqual(ctrl.getOverlayContribution().disabledDomainPackIds, ['gated-viewer']);
  const disabledPanel = await resolver.resolve({ method: 'GET', rawPathname: '/domain-packs/gated-viewer/mesh.glb' });
  assert.equal(disabledPanel.ok, false);
  assert.equal(disabledPanel.status, 403);
  assert.deepEqual(JSON.parse(disabledPanel.body.toString('utf8')), { error: 'pack_disabled' });
  const disabledDs = await resolver.resolve({ method: 'GET', rawPathname: '/domain-packs/gated-viewer/datasets/ref-slot/info.json' });
  assert.equal(disabledDs.ok, false);
  assert.equal(disabledDs.status, 403);
});

test('getOverlayContribution propagates declaredDatasetSlots from manifest.dataRequirements (defaulting to [])', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'd6-overlay-slots-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = makeTestPackDirs(root);

  const packWithSlotsArchive = join(root, 'with-slots-1.0.0.phytorypack');
  await writeFile(
    packWithSlotsArchive,
    buildPackBuffer({
      packId: 'with-slots-pack',
      name: 'With Slots Pack',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      isolatedPanels: [{ id: 'with-slots-panel', entry: 'panel/index.html' }],
      dataRequirements: [
        { id: 'primary-atlas', required: true, requiredFiles: ['info.json'] },
        { id: 'optional-ref', required: false },
      ],
    }),
  );

  const packNoSlotsArchive = join(root, 'no-slots-1.0.0.phytorypack');
  await writeFile(
    packNoSlotsArchive,
    buildPackBuffer({
      packId: 'no-slots-pack',
      name: 'No Slots Pack',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      isolatedPanels: [{ id: 'no-slots-panel', entry: 'panel/index.html' }],
    }),
  );

  const dsDir = join(root, 'ds');
  await mkdir(dsDir, { recursive: true });
  await writeFile(join(dsDir, 'info.json'), '{"ok":true}\n', 'utf8');

  const ctrl = createDomainPackController({ dirs });
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.equal((await ctrl.importArchive({ archivePath: packWithSlotsArchive, confirmed: true })).ok, true);
  assert.equal((await ctrl.importArchive({ archivePath: packNoSlotsArchive, confirmed: true })).ok, true);
  assert.equal(
    (await ctrl.bindDataset({ packId: 'with-slots-pack', requirementId: 'primary-atlas', directoryPath: dsDir })).ok,
    true,
  );
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });

  const overlay = ctrl.getOverlayContribution();
  const withSlotsEntry = overlay.domainExtensions.find((entry) => entry.id === 'with-slots-pack');
  const noSlotsEntry = overlay.domainExtensions.find((entry) => entry.id === 'no-slots-pack');
  assert.ok(withSlotsEntry, 'with-slots-pack must be present in overlay.domainExtensions');
  assert.ok(noSlotsEntry, 'no-slots-pack must be present in overlay.domainExtensions');
  assert.deepEqual(withSlotsEntry.declaredDatasetSlots, ['primary-atlas', 'optional-ref']);
  assert.deepEqual(noSlotsEntry.declaredDatasetSlots, []);
});

test('DomainPackController persists and surfaces mcp_tool_budget_exceeded warnings across import, list, and boot', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'd6-budget-warn-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = makeTestPackDirs(root);

  const makeTools = (prefix, count) =>
    Array.from({ length: count }, (_, idx) => ({
      name: `${prefix}_${idx + 1}`,
      readOnly: true,
      summary: `Tool ${idx + 1}`,
    }));

  const manifest = {
    packId: 'multi-mcp-warn-pack',
    name: 'Multi MCP Warn Pack',
    version: '1.0.0',
    compatibleHostContract: '^2.0.0',
    mcpServers: [
      {
        serverName: 'srv_a',
        transport: 'stdio',
        runtime: 'node',
        entry: 'mcp/a.mjs',
        readOnly: true,
        declaredTools: makeTools('alpha', 9),
      },
      {
        serverName: 'srv_b',
        transport: 'stdio',
        runtime: 'node',
        entry: 'mcp/b.mjs',
        readOnly: true,
        declaredTools: makeTools('beta', 9),
      },
    ],
  };

  const archivePath = join(root, 'multi-mcp-warn-1.0.0.phytorypack');
  await writeFile(
    archivePath,
    buildDomainPackArchive(manifest, {
      includeDefaultPlugin: false,
      includeDefaultPanel: false,
      extraFiles: {
        'mcp/a.mjs': 'process.stdin.resume();\n',
        'mcp/b.mjs': 'process.stdin.resume();\n',
      },
    }),
  );

  const ctrl = createDomainPackController({ dirs });
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });

  const dryRun = await ctrl.importArchive({ archivePath, confirmed: false });
  assert.equal(dryRun.ok, true);
  assert.equal(dryRun.warnings.length, 1);
  assert.equal(dryRun.warnings[0].code, 'mcp_tool_budget_exceeded');
  assert.equal(dryRun.warnings[0].totalDeclaredTools, 18);

  const imported = await ctrl.importArchive({ archivePath, confirmed: true });
  assert.equal(imported.ok, true);
  assert.equal(imported.warnings.length, 1);
  assert.equal(imported.warnings[0].code, 'mcp_tool_budget_exceeded');

  // Persisted immediately in list() before restart
  const preBootList = await ctrl.list();
  const preBootPack = preBootList.packs.find((p) => p.packId === 'multi-mcp-warn-pack');
  assert.ok(preBootPack);
  assert.equal(preBootPack.warnings.length, 1);
  assert.equal(preBootPack.warnings[0].code, 'mcp_tool_budget_exceeded');

  // Re-derived on boot in both pack summary and boot banners
  const boot = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  const bootedPack = boot.packs.find((p) => p.packId === 'multi-mcp-warn-pack');
  assert.equal(bootedPack.status, 'ready');
  assert.equal(bootedPack.warnings.length, 1);
  assert.equal(bootedPack.warnings[0].code, 'mcp_tool_budget_exceeded');
  assert.equal(
    boot.banners.some((b) => b.packId === 'multi-mcp-warn-pack' && b.code === 'mcp_tool_budget_exceeded'),
    true,
  );
});
