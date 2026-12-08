import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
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

test('inspectPreviewEnvironment warns when workbench bundle or ADR-0022 panel route is missing', async (t) => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'preview-env-check-'));
  t.after(() => rm(tempRoot, { recursive: true, force: true }));

  const extWithPanel = [
    {
      id: 'sample-pack',
      reportPresets: [{ id: 'sample-stage', mode: 'isolated-panel' }],
    },
  ];

  // Missing workbench/dist and missing confinedAssetHandler -> 2 warnings
  await mkdir(join(tempRoot, 'workbench', 'dsh'), { recursive: true });
  await writeFile(join(tempRoot, 'workbench', 'dsh', 'domain-pack-runtime.mjs'), 'export function registerExtensionsRoutes() {}\n', 'utf8');
  const missingBoth = inspectPreviewEnvironment({ repoRoot: tempRoot, domainExtensions: extWithPanel });
  assert.equal(missingBoth.hasWorkbenchBundle, false);
  assert.equal(missingBoth.hasConfinedPanelRoutes, false);
  assert.equal(missingBoth.warnings.length, 2);
  assert.ok(missingBoth.warnings.some((w) => /make worktree-deps/.test(w)));
  assert.ok(missingBoth.warnings.some((w) => /ADR-0022/.test(w)));

  // Present workbench/dist and present confinedAssetHandler -> 0 warnings
  await mkdir(join(tempRoot, 'workbench', 'dist'), { recursive: true });
  await writeFile(join(tempRoot, 'workbench', 'dist', 'workbench.mjs'), '// bundle\n', 'utf8');
  await writeFile(
    join(tempRoot, 'workbench', 'dsh', 'domain-pack-runtime.mjs'),
    'const confinedAssetHandler = () => {}; export { confinedAssetHandler };\n',
    'utf8',
  );
  const readyBoth = inspectPreviewEnvironment({ repoRoot: tempRoot, domainExtensions: extWithPanel });
  assert.equal(readyBoth.hasWorkbenchBundle, true);
  assert.equal(readyBoth.hasConfinedPanelRoutes, true);
  assert.equal(readyBoth.warnings.length, 0);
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

  const writtenOverlay = JSON.parse(await readFile(prepared.overlayFile, 'utf8'));
  const thoughtdagPatch = writtenOverlay.find(
    (item) => Array.isArray(item.insert) && item.insert.some((entry) => entry.id === 'thoughtdag'),
  );
  assert.ok(thoughtdagPatch, 'overlay must insert thoughtdag host plugin');
  const thoughtdagConfig = thoughtdagPatch.insert.find((entry) => entry.id === 'thoughtdag').config;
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
