import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CONFINED_ASSET_ROUTE_CONTRACT_VERSION } from '../packages/workbench-protocols/src/confined-asset-resolver.mjs';
import {
  buildPreviewOverlay,
  inspectPreviewEnvironment,
  parseBindSpec,
  parsePreviewArgs,
  prepareDomainPackPreview,
  resolvePreviewDshCommand,
} from './preview_domain_pack.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SMOKE_PACK_ARCHIVE = join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack.phytorypack');

test('parsePreviewArgs & parseBindSpec parse packs, bindings, and reject malformed flags', () => {
  const parsed = parsePreviewArgs([
    '--pack', 'a.phytorypack',
    '--bind', 'slot-1=/tmp/ds1',
    '--bind', 'pack-b:slot-2=/tmp/ds2',
    '--port', '3099',
    '--default-preset', 'smoke-neutral',
    '--overlay-only',
    '--keep-temp',
  ]);
  assert.equal(parsed.packs.length, 1);
  assert.equal(parsed.port, 3099);
  assert.equal(parsed.defaultPreset, 'smoke-neutral');
  assert.equal(parsed.overlayOnly, true);
  assert.equal(parsed.keepTemp, true);
  assert.deepEqual(
    parsed.bindings.map((b) => ({ packId: b.packId, requirementId: b.requirementId })),
    [
      { packId: null, requirementId: 'slot-1' },
      { packId: 'pack-b', requirementId: 'slot-2' },
    ],
  );

  assert.throws(() => parsePreviewArgs([]), /At least one --pack/);
  assert.throws(() => parseBindSpec('missing-equals'), /Invalid --bind spec/);
  assert.throws(() => parseBindSpec(':slot=/tmp/x'), /must be non-empty/);
  assert.throws(() => parsePreviewArgs(['--pack', 'a.phytorypack', '--port', '99999']), /Invalid --port/);
  assert.throws(() => parsePreviewArgs(['--pack', 'a.phytorypack', '--host', 'localhost']), /IPv4 or IPv6 literal/);
  assert.equal(parsePreviewArgs(['--pack', 'a.phytorypack', '--host', '::1']).host, '::1');
});

test('inspectPreviewEnvironment checks exported ADR-0022 runtime capability contract rather than source strings', async (t) => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'preview-env-check-'));
  t.after(() => rm(tempRoot, { recursive: true, force: true }));

  const extWithPanel = [
    {
      id: 'sample-pack',
      reportPresets: [{ id: 'sample-stage', mode: 'isolated-panel' }],
    },
  ];

  // Missing workbench/dist and runtime without exported contract (even if source mentions confinedAssetHandler) -> 2 warnings
  const missingRoot = join(tempRoot, 'missing-contract');
  await mkdir(join(missingRoot, 'workbench', 'dsh'), { recursive: true });
  await writeFile(
    join(missingRoot, 'workbench', 'dsh', 'domain-pack-runtime.mjs'),
    '// confinedAssetHandler comment must not satisfy capability check\nexport function registerExtensionsRoutes() {}\n',
    'utf8',
  );
  const missingBoth = await inspectPreviewEnvironment({ repoRoot: missingRoot, domainExtensions: extWithPanel });
  assert.equal(missingBoth.hasWorkbenchBundle, false);
  assert.equal(missingBoth.hasConfinedPanelRoutes, false);
  assert.equal(missingBoth.warnings.length, 2);
  assert.ok(missingBoth.warnings.some((w) => /make worktree-deps/.test(w)));
  assert.ok(missingBoth.warnings.some((w) => /ADR-0022/.test(w)));

  // Present workbench/dist and runtime exporting CONFINED_ASSET_ROUTE_CONTRACT_VERSION -> 0 warnings
  const readyRoot = join(tempRoot, 'ready-contract');
  await mkdir(join(readyRoot, 'workbench', 'dist'), { recursive: true });
  await mkdir(join(readyRoot, 'workbench', 'dsh'), { recursive: true });
  await writeFile(join(readyRoot, 'workbench', 'dist', 'workbench.mjs'), '// bundle\n', 'utf8');
  await writeFile(
    join(readyRoot, 'workbench', 'dsh', 'domain-pack-runtime.mjs'),
    `export const CONFINED_ASSET_ROUTE_CONTRACT_VERSION = ${JSON.stringify(CONFINED_ASSET_ROUTE_CONTRACT_VERSION)};\n`,
    'utf8',
  );
  const readyBoth = await inspectPreviewEnvironment({ repoRoot: readyRoot, domainExtensions: extWithPanel });
  assert.equal(readyBoth.hasWorkbenchBundle, true);
  assert.equal(readyBoth.hasConfinedPanelRoutes, true);
  assert.equal(readyBoth.warnings.length, 0);

  // Real repository runtime exports the ADR-0022 capability contract cleanly
  const realEnv = await inspectPreviewEnvironment({ repoRoot: REPO_ROOT, domainExtensions: extWithPanel });
  assert.equal(realEnv.hasConfinedPanelRoutes, true);
});

test('prepareDomainPackPreview imports smoke-fixture-pack, validates Markdown dataset binding, and emits neutral overlay JSON', async (t) => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'preview-domain-pack-test-'));
  t.after(() => rm(tempRoot, { recursive: true, force: true }));

  const dataDir = join(tempRoot, 'phytory-data');
  const datasetDir = join(tempRoot, 'smoke-knowledge');
  await mkdir(join(datasetDir, 'knowledge'), { recursive: true });
  await writeFile(
    join(datasetDir, 'knowledge', 'index.md'),
    '---\nschemaVersion: "1.0"\n---\n\n# Neutral Smoke Knowledge\n',
    'utf8',
  );

  const prepared = await prepareDomainPackPreview({
    packs: [SMOKE_PACK_ARCHIVE],
    bindings: [{ packId: null, requirementId: 'smoke-knowledge', directoryPath: datasetDir }],
    dataDir,
    repoRoot: REPO_ROOT,
    defaultPreset: 'smoke-neutral',
  });

  assert.equal(prepared.createdTempDir, false);
  assert.equal(prepared.importedPacks.length, 1);
  assert.equal(prepared.importedPacks[0].packId, 'smoke-fixture-pack');
  assert.equal(prepared.boundSlots.length, 1);
  assert.equal(prepared.boundSlots[0].requirementId, 'smoke-knowledge');
  assert.equal(existsSync(prepared.overlayFile), true);
  if (process.platform !== 'win32') {
    const overlayStat = await stat(prepared.overlayFile);
    assert.equal(overlayStat.mode & 0o777, 0o600);
  }

  const writtenOverlay = JSON.parse(await readFile(prepared.overlayFile, 'utf8'));
  const disabledIds = writtenOverlay.filter((item) => item.disabled === true).map((item) => item.id);
  for (const id of ['ui-sidebar', 'desktop-product-telemetry', 'product-analytics', 'hmr', 'client-hmr']) {
    assert.ok(disabledIds.includes(id), `preview overlay must disable ${id}`);
  }
  const thoughtdagPatch = writtenOverlay.find(
    (item) => Array.isArray(item.insert) && item.insert.some((entry) => entry.id === 'thoughtdag'),
  );
  assert.ok(thoughtdagPatch, 'overlay must insert thoughtdag host plugin');
  const thoughtdagConfig = thoughtdagPatch.insert.find((entry) => entry.id === 'thoughtdag').config;
  assert.equal(thoughtdagConfig.safeMode, false);
  assert.deepEqual(thoughtdagConfig.pythonArgs, ['-s', '-B', '-E']);
  assert.deepEqual(thoughtdagConfig.disabledDomainPackIds, []);
  assert.equal(thoughtdagConfig.domainExtensions.length, 1);
  assert.equal(thoughtdagConfig.domainExtensions[0].id, 'smoke-fixture-pack');
  assert.equal(thoughtdagConfig.domainExtensions[0].domainMode.presetId, 'smoke-neutral');
  assert.ok(thoughtdagConfig.domainPackBindings['smoke-fixture-pack']?.['smoke-knowledge']);
  assert.equal(
    thoughtdagConfig.domainPackBindings['smoke-fixture-pack']['smoke-knowledge'].schemaVersion,
    '1.0',
  );

  const presetPatch = writtenOverlay.find(
    (item) => Array.isArray(item.insert) && item.insert.some((entry) => entry.id === 'agent-preset-registry'),
  );
  assert.equal(presetPatch.insert[0].config.default, 'smoke-neutral');

  // Verify resolvePreviewDshCommand prefers local .build/dsh-runtime binary when present
  const cmd = resolvePreviewDshCommand({
    repoRoot: REPO_ROOT,
    overlayFile: prepared.overlayFile,
    port: 3098,
  });
  assert.ok(cmd.args.includes('--patch'));
  assert.ok(cmd.args.includes('3098'));

  // Verify injected local-substitutable override, worktree .bin, and npx fallback paths
  const explicitCmd = resolvePreviewDshCommand({
    repoRoot: '/wt',
    dshBin: '/opt/dsh-cli',
    overlayFile: '/tmp/overlay.json',
    port: 3099,
    env: {},
    existsSyncFn: () => false,
    gitCommonDirResolver: () => null,
  });
  assert.equal(explicitCmd.command, '/opt/dsh-cli');

  const worktreeDshDir = '/main/.build/dsh-runtime/node_modules';
  const worktreeCmd = resolvePreviewDshCommand({
    repoRoot: '/wt',
    overlayFile: '/tmp/overlay.json',
    port: 3099,
    platform: 'darwin',
    env: {},
    existsSyncFn: (p) => p === worktreeDshDir || p === join(worktreeDshDir, '.bin', 'dsh'),
    gitCommonDirResolver: () => '/main/.git',
  });
  assert.equal(worktreeCmd.command, join(worktreeDshDir, '.bin', 'dsh'));
  assert.equal(worktreeCmd.dshNodeModules, worktreeDshDir);
});

test('prepareDomainPackPreview fails closed on undeclared dataset slot or missing archive', async (t) => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'preview-domain-pack-err-'));
  t.after(() => rm(tempRoot, { recursive: true, force: true }));

  await assert.rejects(
    () =>
      prepareDomainPackPreview({
        packs: [join(tempRoot, 'missing.phytorypack')],
        dataDir: join(tempRoot, 'd1'),
        repoRoot: REPO_ROOT,
      }),
    /archive not found/i,
  );

  const emptyDatasetDir = join(tempRoot, 'empty-ds');
  await mkdir(emptyDatasetDir, { recursive: true });
  await assert.rejects(
    () =>
      prepareDomainPackPreview({
        packs: [SMOKE_PACK_ARCHIVE],
        bindings: [{ packId: null, requirementId: 'undeclared-slot', directoryPath: emptyDatasetDir }],
        dataDir: join(tempRoot, 'd2'),
        repoRoot: REPO_ROOT,
      }),
    /ERR_DATASET_REQUIREMENT_UNDECLARED/,
  );
});

test('buildPreviewOverlay propagates safeMode and disabledDomainPackIds for 403 parity', () => {
  const normalOverlay = buildPreviewOverlay({
    repoRoot: REPO_ROOT,
    stateDir: '/tmp/preview-state',
    safeMode: false,
    domainExtensions: [{ id: 'active-pack' }],
    domainPackBindings: { 'active-pack': { slotA: { directoryPath: '/tmp/ds' } } },
    disabledDomainPackIds: ['disabled-pack'],
    extraPatches: [{ id: 'extra-patch-1', disabled: true }],
  });
  const normalThoughtdag = normalOverlay
    .flatMap((entry) => (Array.isArray(entry.insert) ? entry.insert : []))
    .find((entry) => entry.id === 'thoughtdag');
  assert.ok(normalThoughtdag);
  assert.equal(normalThoughtdag.config.safeMode, false);
  assert.deepEqual(normalThoughtdag.config.disabledDomainPackIds, ['disabled-pack']);
  assert.deepEqual(normalThoughtdag.config.domainExtensions, [{ id: 'active-pack' }]);
  assert.ok(normalOverlay.some((entry) => entry.id === 'extra-patch-1'));

  const safeOverlay = buildPreviewOverlay({
    repoRoot: REPO_ROOT,
    stateDir: '/tmp/preview-state',
    safeMode: true,
    domainExtensions: [{ id: 'active-pack' }],
    domainPackBindings: { 'active-pack': { slotA: { directoryPath: '/tmp/ds' } } },
    disabledDomainPackIds: ['active-pack', 'disabled-pack'],
    extraPatches: [{ id: 'extra-patch-1', disabled: true }],
  });
  const safeThoughtdag = safeOverlay
    .flatMap((entry) => (Array.isArray(entry.insert) ? entry.insert : []))
    .find((entry) => entry.id === 'thoughtdag');
  assert.ok(safeThoughtdag);
  assert.equal(safeThoughtdag.config.safeMode, true);
  assert.deepEqual(safeThoughtdag.config.disabledDomainPackIds, ['active-pack', 'disabled-pack']);
  assert.deepEqual(safeThoughtdag.config.domainExtensions, []);
  assert.deepEqual(safeThoughtdag.config.domainPackBindings, {});
  assert.equal(safeOverlay.some((entry) => entry.id === 'extra-patch-1'), false);
});

test('parsePreviewArgs and buildPreviewOverlay support --default-model and PHYTORY_TEST_DEFAULT_MODEL override', () => {
  const fromCli = parsePreviewArgs(
    [
      '--pack', 'a.phytorypack',
      '--default-model', 'magpie:group/qwen4un',
      '--default-reasoning-effort', 'high',
    ],
    { PHYTORY_TEST_DEFAULT_MODEL: 'magpie:group/ignored' },
  );
  assert.equal(fromCli.defaultModel, 'magpie:group/qwen4un');
  assert.equal(fromCli.defaultReasoningEffort, 'high');

  const fromEnv = parsePreviewArgs(
    ['--pack', 'a.phytorypack'],
    {
      PHYTORY_TEST_DEFAULT_MODEL: 'magpie:group/qwen4un',
      PHYTORY_TEST_DEFAULT_REASONING_EFFORT: 'low',
    },
  );
  assert.equal(fromEnv.defaultModel, 'magpie:group/qwen4un');
  assert.equal(fromEnv.defaultReasoningEffort, 'low');

  assert.throws(
    () => parsePreviewArgs(['--pack', 'a.phytorypack', '--default-model', 'bad-spec'], {}),
    /Invalid defaultModel spec/,
  );

  const overlay = buildPreviewOverlay({
    repoRoot: REPO_ROOT,
    stateDir: '/tmp/preview-state',
    defaultModel: fromCli.defaultModel,
    defaultReasoningEffort: fromCli.defaultReasoningEffort,
  });
  assert.deepEqual(
    overlay.find((entry) => entry.id === 'agent-default-model'),
    {
      id: 'agent-default-model',
      name: '@deepseek-ai/dsh-agent-default-model',
      config: {
        provider: 'magpie',
        model: 'group/qwen4un',
        reasoningEffort: 'high',
      },
    },
  );
});
