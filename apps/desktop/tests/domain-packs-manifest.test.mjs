import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  buildIntegrityManifest,
  detectSymbolCollisions,
  summarizePackCapabilities,
  validateAndVerifyPackEntries,
} from '../src/domain-packs/manifest-validator.mjs';

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function makePackEntries(manifestObj, extraFiles = {}) {
  const rawFiles = {
    'manifest.json': Buffer.from(`${JSON.stringify(manifestObj, null, 2)}\n`, 'utf8'),
    'dsh/plugin.mjs': Buffer.from('export const name = "demo";\nexport function apply() {}\n', 'utf8'),
    'panel/index.html': Buffer.from('<!doctype html><html><body>demo</body></html>', 'utf8'),
    ...extraFiles,
  };
  const integrity = buildIntegrityManifest(
    Object.entries(rawFiles).map(([path, content]) => ({ path, content })),
  );
  return [
    ...Object.entries(rawFiles).map(([path, content]) => ({ path, content })),
    { path: 'integrity.sha256', content: Buffer.from(integrity, 'utf8') },
  ];
}

const VALID_MANIFEST = {
  packId: 'smoke-fixture-pack',
  name: 'Smoke Fixture Pack',
  version: '1.0.0',
  compatibleHostContract: '^1.0.0',
  pythonMinor: '3.13',
  dshPlugin: {
    entry: 'dsh/plugin.mjs',
    tools: ['smoke_echo'],
  },
  workbenchExtensions: {
    presets: [{ id: 'smoke-neutral', name: 'Smoke Neutral', scientific: false }],
    protocolPresets: { 'smoke.v1': 'smoke-neutral' },
    slashSkills: [{ name: 'smoke-check' }],
    ledgerRoutes: [{ id: 'smoke-panel', labelZh: '冒烟面板', labelEn: 'Smoke Panel', isolatedPanelUrl: '/domain-packs/smoke-fixture-pack/index.html' }],
  },
  isolatedPanels: [{ id: 'smoke-panel', entry: 'panel/index.html', routeId: 'smoke-panel' }],
};

test('validateAndVerifyPackEntries accepts valid manifest + complete integrity.sha256 and produces capability summary', () => {
  const entries = makePackEntries(VALID_MANIFEST);
  const validated = validateAndVerifyPackEntries(entries);
  assert.equal(validated.manifest.packId, 'smoke-fixture-pack');
  assert.equal(validated.verifiedFileCount, 3);

  const summary = summarizePackCapabilities(validated.manifest, validated.sha256Map);
  assert.equal(summary.packId, 'smoke-fixture-pack');
  assert.equal(summary.version, '1.0.0');
  assert.deepEqual(summary.tools, ['smoke_echo']);
  assert.deepEqual(summary.presets, ['smoke-neutral']);
  assert.deepEqual(summary.slashCommands, ['smoke-check']);
  assert.deepEqual(summary.navSlots, ['smoke-panel']);
  assert.equal(summary.fileCount, 3);
});

test('validateAndVerifyPackEntries rejects missing integrity.sha256, tampered hashes, and unlisted files', () => {
  const noIntegrity = makePackEntries(VALID_MANIFEST).filter((e) => e.path !== 'integrity.sha256');
  assert.throws(
    () => validateAndVerifyPackEntries(noIntegrity),
    (err) => err && err.code === 'ERR_INTEGRITY_MISSING',
  );

  const tampered = makePackEntries(VALID_MANIFEST).map((e) =>
    e.path === 'dsh/plugin.mjs' ? { ...e, content: Buffer.from('tampered!') } : e,
  );
  assert.throws(
    () => validateAndVerifyPackEntries(tampered),
    (err) => err && err.code === 'ERR_INTEGRITY_MISMATCH',
  );

  const withUnlisted = [
    ...makePackEntries(VALID_MANIFEST),
    { path: 'extra/sneaky.txt', content: Buffer.from('unlisted') },
  ];
  assert.throws(
    () => validateAndVerifyPackEntries(withUnlisted),
    (err) => err && err.code === 'ERR_INTEGRITY_UNLISTED_FILE',
  );

  const entries = makePackEntries(VALID_MANIFEST);
  const extraShaLine = `${sha256(Buffer.from('ghost'))}  ghost/missing.txt\n`;
  const withGhost = entries.map((e) =>
    e.path === 'integrity.sha256'
      ? { ...e, content: Buffer.from(e.content.toString('utf8') + extraShaLine, 'utf8') }
      : e,
  );
  assert.throws(
    () => validateAndVerifyPackEntries(withGhost),
    (err) => err && err.code === 'ERR_INTEGRITY_MISSING_FILE',
  );
});

test('validateAndVerifyPackEntries rejects invalid packId, missing declared entrypoints, and bad updateFeedUrl', () => {
  assert.throws(
    () => validateAndVerifyPackEntries(makePackEntries({ ...VALID_MANIFEST, packId: 'Bad_Pack' })),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID',
  );
  assert.throws(
    () =>
      validateAndVerifyPackEntries(
        makePackEntries({ ...VALID_MANIFEST, dshPlugin: { entry: 'dsh/missing.mjs' } }),
      ),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID',
  );
  assert.throws(
    () =>
      validateAndVerifyPackEntries(
        makePackEntries({ ...VALID_MANIFEST, updateFeedUrl: 'ftp://example.com/feed.json' }),
      ),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID',
  );
});

test('detectSymbolCollisions rejects dsh tool, preset, slash command, and nav slot collisions with base or other packs', () => {
  const existingPack = {
    ...VALID_MANIFEST,
    packId: 'existing-pack',
  };

  // Colliding tool with existing pack
  const toolClash = detectSymbolCollisions({
    candidateManifest: {
      ...VALID_MANIFEST,
      packId: 'other-pack',
      workbenchExtensions: {},
      isolatedPanels: [],
    },
    enabledManifests: [existingPack],
  });
  assert.equal(toolClash.ok, false);
  assert.equal(toolClash.collisions[0].kind, 'dsh_tool');
  assert.equal(toolClash.collisions[0].symbol, 'smoke_echo');

  // Colliding preset with base
  const basePresetClash = detectSymbolCollisions({
    candidateManifest: {
      packId: 'other-pack',
      name: 'Other',
      version: '1.0.0',
      compatibleHostContract: '^1.0.0',
      pythonMinor: '3.13',
      workbenchExtensions: { presets: ['standard'] },
    },
    enabledManifests: [],
  });
  assert.equal(basePresetClash.ok, false);
  assert.equal(basePresetClash.collisions[0].kind, 'preset');

  // Colliding slash command with base
  const baseSkillClash = detectSymbolCollisions({
    candidateManifest: {
      packId: 'other-pack',
      name: 'Other',
      version: '1.0.0',
      compatibleHostContract: '^1.0.0',
      pythonMinor: '3.13',
      workbenchExtensions: { slashSkills: ['paper-plot'] },
    },
    enabledManifests: [],
  });
  assert.equal(baseSkillClash.ok, false);
  assert.equal(baseSkillClash.collisions[0].kind, 'slash_command');

  // Colliding nav slot with existing pack and with base
  const navClash = detectSymbolCollisions({
    candidateManifest: {
      packId: 'other-pack',
      name: 'Other',
      version: '1.0.0',
      compatibleHostContract: '^1.0.0',
      pythonMinor: '3.13',
      workbenchExtensions: { ledgerRoutes: [{ id: 'smoke-panel', labelZh: 'X', labelEn: 'X' }] },
    },
    enabledManifests: [existingPack],
  });
  assert.equal(navClash.ok, false);
  assert.equal(navClash.collisions[0].kind, 'nav_slot');

  const baseNavClash = detectSymbolCollisions({
    candidateManifest: {
      packId: 'other-pack',
      name: 'Other',
      version: '1.0.0',
      compatibleHostContract: '^1.0.0',
      pythonMinor: '3.13',
      workbenchExtensions: { navSlots: ['canvas'] },
    },
    enabledManifests: [],
  });
  assert.equal(baseNavClash.ok, false);
  assert.equal(baseNavClash.collisions[0].kind, 'nav_slot');
});
