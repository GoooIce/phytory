import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AGENT_DEFAULT_MODEL_PLUGIN_ID,
  AGENT_DEFAULT_MODEL_PLUGIN_NAME,
  ALWAYS_DISABLED_PLUGIN_IDS,
  DEFAULT_PYTHON_ARGS,
  DESKTOP_PROFILE_BUNDLES,
  DSH_RUNTIME_MODES,
  HMR_PLUGIN_IDS,
  PRESERVED_DEEPSEEK_ACCOUNT_PLUGIN_IDS,
  buildDshRuntimeOverlay,
  parseDefaultModelSpec,
  writeDesktopRuntimeConfig,
  writePreviewRuntimeOverlay,
} from '../src/dsh-runtime-overlay.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function findInserted(overlay, id) {
  return overlay
    .flatMap((entry) => (Array.isArray(entry.insert) ? entry.insert : []))
    .find((entry) => entry.id === id) ?? null;
}

function disabledIdsOf(overlay) {
  return overlay.filter((entry) => entry.disabled === true).map((entry) => entry.id);
}

test('buildDshRuntimeOverlay enforces telemetry, HMR, ADR-0014 OAuth, pythonArgs, and safeMode parity across Desktop and Preview Web', () => {
  for (const mode of [DSH_RUNTIME_MODES.DESKTOP, DSH_RUNTIME_MODES.PREVIEW_WEB]) {
    const overlay = buildDshRuntimeOverlay({
      mode,
      repoRoot: REPO_ROOT,
      dataDir: '/tmp/phytory-state',
      dshNodeModulesDir: '/opt/dsh/node_modules',
      pythonBin: '/usr/bin/python3',
      domainExtensions: [{ id: 'demo-pack' }],
      domainPackBindings: { 'demo-pack': { core: { path: '/tmp/ds' } } },
      disabledDomainPackIds: ['disabled-pack'],
      extraPatches: [{ id: 'extra-plugin', disabled: true }],
      ...(mode === DSH_RUNTIME_MODES.PREVIEW_WEB ? { defaultPreset: 'demo-mode' } : {}),
    });

    const disabledIds = disabledIdsOf(overlay);
    for (const id of [...ALWAYS_DISABLED_PLUGIN_IDS, ...HMR_PLUGIN_IDS]) {
      assert.ok(disabledIds.includes(id), `mode=${mode} must disable ${id}`);
    }
    for (const id of PRESERVED_DEEPSEEK_ACCOUNT_PLUGIN_IDS) {
      assert.ok(!disabledIds.includes(id), `mode=${mode} must preserve ADR-0014 plugin ${id}`);
    }

    const thoughtdag = findInserted(overlay, 'thoughtdag');
    assert.ok(thoughtdag, `mode=${mode} must insert thoughtdag`);
    assert.equal(thoughtdag.config.mountPrefix, '/thoughtdag');
    assert.deepEqual(thoughtdag.config.trustedHosts, ['127.0.0.1', 'localhost']);
    assert.equal(thoughtdag.config.taskControl, true);
    assert.equal(thoughtdag.config.stateDir, '/tmp/phytory-state');
    assert.equal(thoughtdag.config.python, '/usr/bin/python3');
    assert.equal(thoughtdag.config.pythonBin, '/usr/bin/python3');
    assert.deepEqual(thoughtdag.config.pythonArgs, [...DEFAULT_PYTHON_ARGS]);
    assert.equal(thoughtdag.config.safeMode, false);
    assert.deepEqual(thoughtdag.config.domainExtensions, [{ id: 'demo-pack' }]);
    assert.deepEqual(thoughtdag.config.domainPackBindings, { 'demo-pack': { core: { path: '/tmp/ds' } } });
    assert.deepEqual(thoughtdag.config.disabledDomainPackIds, ['disabled-pack']);
    assert.ok(overlay.some((entry) => entry.id === 'extra-plugin'));

    if (mode === DSH_RUNTIME_MODES.DESKTOP) {
      assert.ok(disabledIds.includes('credentials'));
      assert.ok(findInserted(overlay, 'phytory-credentials'));
      assert.equal(thoughtdag.config.sharedCanvases, true);
      assert.equal(thoughtdag.config.desktopPersistence, true);
      assert.equal(findInserted(overlay, 'agent-preset-registry'), null);
    } else {
      assert.equal(disabledIds.includes('credentials'), false);
      assert.equal(findInserted(overlay, 'phytory-credentials'), null);
      assert.equal(thoughtdag.config.sharedCanvases, false);
      assert.equal(thoughtdag.config.desktopPersistence, false);
      const preset = findInserted(overlay, 'agent-preset-registry');
      assert.deepEqual(preset?.config, { default: 'demo-mode' });
    }

    // Safe mode gates extensions, bindings, and extraPatches while preserving disabledDomainPackIds
    const safeOverlay = buildDshRuntimeOverlay({
      mode,
      repoRoot: REPO_ROOT,
      dataDir: '/tmp/phytory-state',
      safeMode: true,
      domainExtensions: [{ id: 'demo-pack' }],
      domainPackBindings: { 'demo-pack': { core: { path: '/tmp/ds' } } },
      disabledDomainPackIds: ['demo-pack', 'disabled-pack'],
      extraPatches: [{ id: 'extra-plugin', disabled: true }],
    });
    const safeThoughtdag = findInserted(safeOverlay, 'thoughtdag');
    assert.equal(safeThoughtdag.config.safeMode, true);
    assert.deepEqual(safeThoughtdag.config.domainExtensions, []);
    assert.deepEqual(safeThoughtdag.config.domainPackBindings, {});
    assert.deepEqual(safeThoughtdag.config.disabledDomainPackIds, ['demo-pack', 'disabled-pack']);
    assert.equal(safeOverlay.some((entry) => entry.id === 'extra-plugin'), false);
  }
});

test('buildDshRuntimeOverlay handles devHmr toggle, custom pythonArgs, omitted defaultPreset, and preview hostEntry check', async (t) => {
  const desktopHmr = buildDshRuntimeOverlay({
    mode: DSH_RUNTIME_MODES.DESKTOP,
    repoRoot: REPO_ROOT,
    devHmr: true,
    pythonRuntime: { executable: '/opt/py', flags: ['-I', '-B'] },
  });
  const hmrDisabled = disabledIdsOf(desktopHmr);
  assert.equal(hmrDisabled.includes('hmr'), false);
  assert.equal(hmrDisabled.includes('client-hmr'), false);
  assert.deepEqual(findInserted(desktopHmr, 'thoughtdag').config.pythonArgs, ['-I', '-B']);

  const previewNoPreset = buildDshRuntimeOverlay({
    mode: DSH_RUNTIME_MODES.PREVIEW_WEB,
    repoRoot: REPO_ROOT,
    defaultPreset: null,
  });
  assert.equal(findInserted(previewNoPreset, 'agent-preset-registry'), null);
  assert.deepEqual(findInserted(previewNoPreset, 'thoughtdag').config.pythonArgs, ['-s', '-B', '-E']);

  const missingDir = await mkdtemp(join(tmpdir(), 'dsh-overlay-missing-'));
  t.after(() => rm(missingDir, { recursive: true, force: true }));
  assert.throws(
    () => buildDshRuntimeOverlay({ mode: DSH_RUNTIME_MODES.PREVIEW_WEB, repoRoot: missingDir }),
    /host entry not found/i,
  );
  // Desktop mode does not require host entry to exist on disk (e.g. unit-test synthetic repoRoot)
  assert.doesNotThrow(() =>
    buildDshRuntimeOverlay({ mode: DSH_RUNTIME_MODES.DESKTOP, repoRoot: missingDir }),
  );
  assert.throws(
    () => buildDshRuntimeOverlay({ mode: 'invalid-mode', repoRoot: REPO_ROOT }),
    TypeError,
  );
});

test('writeDesktopRuntimeConfig and writePreviewRuntimeOverlay write 0o600/0o700 atomically and reject symlink targets', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-overlay-write-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const desktopHome = join(root, 'desktop-home');
  const desktopOut = await writeDesktopRuntimeConfig({
    dshHomeDir: desktopHome,
    repoRoot: REPO_ROOT,
    dataDir: join(root, 'data'),
    pythonRuntime: { executable: '/usr/bin/python3', flags: ['-s', '-B', '-E'] },
  });
  const pkg = JSON.parse(await readFile(join(desktopOut.profileDir, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.dsh.profile.bundles, [...DESKTOP_PROFILE_BUNDLES]);
  assert.equal(await readFile(join(desktopOut.profileDir, 'cordis.patch.yml'), 'utf8'), '[]\n');
  assert.deepEqual(JSON.parse(await readFile(desktopOut.overlayFile, 'utf8')), desktopOut.overlay);

  const previewHome = join(root, 'preview-home');
  const previewOut = await writePreviewRuntimeOverlay({
    dshHomeDir: previewHome,
    repoRoot: REPO_ROOT,
    stateDir: join(root, 'preview-data'),
    pythonBin: '/usr/bin/python3',
    defaultPreset: 'standard',
  });
  assert.deepEqual(JSON.parse(await readFile(previewOut.overlayFile, 'utf8')), previewOut.overlay);

  if (process.platform !== 'win32') {
    for (const file of [
      desktopOut.overlayFile,
      join(desktopOut.profileDir, 'package.json'),
      join(desktopOut.profileDir, 'cordis.patch.yml'),
      previewOut.overlayFile,
    ]) {
      const st = await stat(file);
      assert.equal(st.mode & 0o777, 0o600, `Expected 0o600 for ${file}`);
    }
    const profileDirStat = await stat(desktopOut.profileDir);
    assert.equal(profileDirStat.mode & 0o777, 0o700);
  }

  // Symlink target must be rejected fail-closed in Preview Web writer too
  const victim = join(root, 'victim.json');
  await writeFile(victim, 'DO_NOT_OVERWRITE', 'utf8');
  const patchesDir = join(root, 'sym-preview', 'patches');
  await mkdir(patchesDir, { recursive: true });
  const symlinkOverlay = join(patchesDir, 'domain-pack-preview.overlay.json');
  await symlink(victim, symlinkOverlay);
  await assert.rejects(
    () =>
      writePreviewRuntimeOverlay({
        overlayFile: symlinkOverlay,
        repoRoot: REPO_ROOT,
      }),
    { code: 'ERR_SYMLINK_REJECTED' },
  );
  assert.equal(await readFile(victim, 'utf8'), 'DO_NOT_OVERWRITE');

  // Empty/whitespace dshHomeDir must be rejected rather than resolving to process.cwd()
  await assert.rejects(
    () => writeDesktopRuntimeConfig({ dshHomeDir: '', repoRoot: REPO_ROOT }),
    TypeError,
  );
  await assert.rejects(
    () => writeDesktopRuntimeConfig({ dshHomeDir: '   ', repoRoot: REPO_ROOT }),
    TypeError,
  );
});

test('writeDesktopRuntimeConfig preserves existing user cordis.patch.yml across restarts and rejects symlinked patch files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-overlay-preserve-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const desktopHome = join(root, 'desktop-home');
  const firstOut = await writeDesktopRuntimeConfig({
    dshHomeDir: desktopHome,
    repoRoot: REPO_ROOT,
    dataDir: join(root, 'data'),
    pythonRuntime: { executable: '/usr/bin/python3', flags: ['-s', '-B', '-E'] },
  });
  const patchFile = join(firstOut.profileDir, 'cordis.patch.yml');
  assert.equal(await readFile(patchFile, 'utf8'), '[]\n');

  const userPatch = [
    '- id: llm-pi-ai',
    '  name: "@deepseek-ai/dsh-llm-pi-ai"',
    '  config:',
    '    providers:',
    '      magpie:',
    '        api: openai-completions',
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config:',
    '    provider: magpie',
    '    model: group/never-stuck',
    '',
  ].join('\n');
  await writeFile(patchFile, userPatch, 'utf8');

  // Subsequent restart must preserve user-persisted model/provider patches
  await writeDesktopRuntimeConfig({
    dshHomeDir: desktopHome,
    repoRoot: REPO_ROOT,
    dataDir: join(root, 'data'),
    pythonRuntime: { executable: '/usr/bin/python3', flags: ['-s', '-B', '-E'] },
  });
  assert.equal(await readFile(patchFile, 'utf8'), userPatch);

  // Symlinked cordis.patch.yml must still fail closed
  const symHome = join(root, 'sym-desktop-home');
  const symProfileDir = join(symHome, 'desktop-profile');
  await mkdir(symProfileDir, { recursive: true });
  const victim = join(root, 'victim.yml');
  await writeFile(victim, 'DO_NOT_TOUCH\n', 'utf8');
  await symlink(victim, join(symProfileDir, 'cordis.patch.yml'));
  await assert.rejects(
    () =>
      writeDesktopRuntimeConfig({
        dshHomeDir: symHome,
        repoRoot: REPO_ROOT,
        dataDir: join(root, 'data'),
        pythonRuntime: { executable: '/usr/bin/python3', flags: ['-s', '-B', '-E'] },
      }),
    { code: 'ERR_SYMLINK_REJECTED' },
  );
  assert.equal(await readFile(victim, 'utf8'), 'DO_NOT_TOUCH\n');
});

test('parseDefaultModelSpec and buildDshRuntimeOverlay support Preview Web agent-default-model overrides without mutating Desktop mode', () => {
  assert.equal(parseDefaultModelSpec(null), null);
  assert.equal(parseDefaultModelSpec('  '), null);
  assert.deepEqual(parseDefaultModelSpec('magpie:group/qwen4un'), {
    provider: 'magpie',
    model: 'group/qwen4un',
  });
  assert.deepEqual(parseDefaultModelSpec('magpie:group/qwen4un', 'high'), {
    provider: 'magpie',
    model: 'group/qwen4un',
    reasoningEffort: 'high',
  });
  assert.deepEqual(
    parseDefaultModelSpec({ provider: 'magpie', model: 'group/qwen4un', reasoningEffort: 'low' }),
    { provider: 'magpie', model: 'group/qwen4un', reasoningEffort: 'low' },
  );
  assert.throws(() => parseDefaultModelSpec('missing-colon'), /Invalid defaultModel spec/);
  assert.throws(() => parseDefaultModelSpec(':group/qwen4un'), /Invalid defaultModel spec/);
  assert.throws(() => parseDefaultModelSpec('magpie:'), /Invalid defaultModel spec/);

  const previewOverlay = buildDshRuntimeOverlay({
    mode: DSH_RUNTIME_MODES.PREVIEW_WEB,
    repoRoot: REPO_ROOT,
    stateDir: '/tmp/phytory-state',
    defaultModel: 'magpie:group/qwen4un',
    defaultReasoningEffort: 'high',
  });
  const modelEntry = previewOverlay.find((entry) => entry.id === AGENT_DEFAULT_MODEL_PLUGIN_ID);
  assert.deepEqual(modelEntry, {
    id: AGENT_DEFAULT_MODEL_PLUGIN_ID,
    name: AGENT_DEFAULT_MODEL_PLUGIN_NAME,
    config: {
      provider: 'magpie',
      model: 'group/qwen4un',
      reasoningEffort: 'high',
    },
  });

  // Desktop mode must not inject a test-time default model override
  const desktopOverlay = buildDshRuntimeOverlay({
    mode: DSH_RUNTIME_MODES.DESKTOP,
    repoRoot: REPO_ROOT,
    dataDir: '/tmp/phytory-state',
    defaultModel: 'magpie:group/qwen4un',
  });
  assert.equal(
    desktopOverlay.some((entry) => entry.id === AGENT_DEFAULT_MODEL_PLUGIN_ID),
    false,
  );
});
