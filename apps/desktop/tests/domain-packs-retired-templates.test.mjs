import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildIntegrityManifest, summarizePackCapabilities, validateManifestObject, validateAndVerifyPackEntries } from '../src/domain-packs/manifest-validator.mjs';
import { createDomainPackController } from '../src/domain-packs/controller.mjs';
import { createZipArchive } from '../src/domain-packs/zip-archive.mjs';

const base = { packId: 'legacy-pack', name: 'Legacy Pack', version: '1.0.0', compatibleHostContract: '^1.0.0', pythonMinor: '3.13' };
const legacy = { ...base, loopTemplates: [{ id: 'old-loop', autoActivate: true }], factoryTemplates: [{ id: 'old-factory', skipBrakes: true }] };

function entriesFor(manifest) {
  const entries = [{ path: 'manifest.json', content: Buffer.from(JSON.stringify(manifest)) }];
  return [...entries, { path: 'integrity.sha256', content: Buffer.from(buildIntegrityManifest(entries)) }];
}

for (const fields of [
  { loopTemplates: legacy.loopTemplates },
  { factoryTemplates: legacy.factoryTemplates },
  { loopTemplates: null, factoryTemplates: 'invalid legacy value' },
  { loopTemplates: [], factoryTemplates: [] },
]) {
  test('retired manifest templates are ignored with one warning: ' + JSON.stringify(fields), t => {
    const warn = t.mock.method(console, 'warn', () => {});
    const input = { ...base, ...fields, extensions: { 'legacy-pack': { keep: 42 } } };
    const original = structuredClone(input);
    const normalized = validateManifestObject(input);
    assert.equal(warn.mock.callCount(), 1);
    const message = warn.mock.calls[0].arguments.join(' ');
    for (const key of Object.keys(fields)) assert.match(message, new RegExp(key));
    assert.match(message, /ignor|忽略/i);
    for (const key of ['loopTemplates', 'factoryTemplates']) {
      assert.equal(Object.hasOwn(normalized, key), false);
      assert.equal(Object.hasOwn(summarizePackCapabilities(input), key), false);
    }
    assert.deepEqual(normalized, { ...base, extensions: { 'legacy-pack': { keep: 42 } } });
    assert.deepEqual(input, original);
  });
}

test('verified archives and installed legacy packs omit retired templates from capabilities and overlays', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const verified = validateAndVerifyPackEntries(entriesFor(legacy));
  assert.deepEqual(verified.manifest, base);
  assert.equal(warn.mock.callCount(), 1);
  const dir = await mkdtemp(join(tmpdir(), 'phytory-pack-retired-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dirs = { packagesDir: join(dir, 'packages'), cacheDir: join(dir, 'cache'), dataDir: join(dir, 'data'), logsDir: join(dir, 'logs') };
  const controller = createDomainPackController({ dirs });
  await controller.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  const archivePath = join(dir, 'legacy.phytorypack');
  await writeFile(archivePath, createZipArchive(entriesFor(legacy)));
  const imported = await controller.importArchive({ archivePath, confirmed: true });
  assert.equal(imported.ok, true);
  await controller.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.deepEqual(controller.getOverlayContribution().domainExtensions, []);
});
