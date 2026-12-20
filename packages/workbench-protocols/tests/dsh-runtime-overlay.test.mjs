import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ALWAYS_DISABLED_PLUGIN_IDS,
  DEFAULT_PYTHON_ARGS,
  DESKTOP_PROFILE_BUNDLES,
  DSH_RUNTIME_MODES,
  HMR_PLUGIN_IDS,
  PHYTORY_CUA_MACOS_APP_NAME,
  PRESERVED_DEEPSEEK_ACCOUNT_PLUGIN_IDS,
  buildDshRuntimeOverlay,
  parseDefaultModelSpec,
  resolvePhytoryMacosCuaHelperPath,
  writeDesktopRuntimeConfig,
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

test('buildDshRuntimeOverlay enforces telemetry, HMR, ADR-0014 OAuth, and pythonArgs without safeMode or extraPatches', () => {
  assert.deepEqual(DSH_RUNTIME_MODES, { DESKTOP: 'desktop' });

  const overlay = buildDshRuntimeOverlay({
    mode: DSH_RUNTIME_MODES.DESKTOP,
    repoRoot: REPO_ROOT,
    dataDir: '/tmp/phytory-state',
    dshNodeModulesDir: '/opt/dsh/node_modules',
    pythonBin: '/usr/bin/python3',
    // Legacy extraPatches / safeMode options must be ignored
    safeMode: true,
    extraPatches: [{ id: 'extra-plugin', disabled: true }],
  });

  const disabledIds = disabledIdsOf(overlay);
  for (const id of [...ALWAYS_DISABLED_PLUGIN_IDS, ...HMR_PLUGIN_IDS]) {
    assert.ok(disabledIds.includes(id), `Desktop overlay must disable ${id}`);
  }
  assert.deepEqual(ALWAYS_DISABLED_PLUGIN_IDS, [
    'ui-sidebar',
    'desktop-product-telemetry',
    'product-analytics',
    'experimental-inspector',
    'ui-voice-input',
  ]);
  assert.deepEqual(PRESERVED_DEEPSEEK_ACCOUNT_PLUGIN_IDS, [
    'deepseek-account',
    'deepseek-auth',
    'llm-deepseek-account',
  ]);
  for (const id of PRESERVED_DEEPSEEK_ACCOUNT_PLUGIN_IDS) {
    assert.ok(!disabledIds.includes(id), `Desktop overlay must preserve ADR-0014 plugin ${id}`);
  }

  const thoughtdag = findInserted(overlay, 'thoughtdag');
  assert.ok(thoughtdag, 'Desktop overlay must insert thoughtdag');
  assert.equal(thoughtdag.config.mountPrefix, '/thoughtdag');
  assert.deepEqual(thoughtdag.config.trustedHosts, ['127.0.0.1', 'localhost']);
  assert.equal(thoughtdag.config.taskControl, true);
  assert.equal(thoughtdag.config.stateDir, '/tmp/phytory-state');
  assert.equal(thoughtdag.config.python, '/usr/bin/python3');
  assert.equal(thoughtdag.config.pythonBin, '/usr/bin/python3');
  assert.deepEqual(thoughtdag.config.pythonArgs, [...DEFAULT_PYTHON_ARGS]);
  assert.equal('safeMode' in thoughtdag.config, false);
  assert.equal('domainExtensions' in thoughtdag.config, false);
  assert.equal('domainPackBindings' in thoughtdag.config, false);
  assert.equal('disabledDomainPackIds' in thoughtdag.config, false);
  assert.equal(overlay.some((entry) => entry.id === 'extra-plugin'), false);
  assert.equal(disabledIds.includes('credentials'), false, 'Desktop overlay must keep native credentials plugin enabled');
  assert.equal(findInserted(overlay, 'phytory-credentials'), null, 'Desktop overlay must not inject phytory-credentials');
  assert.equal(thoughtdag.config.sharedCanvases, true);
  assert.equal(thoughtdag.config.desktopPersistence, true);
});

test('buildDshRuntimeOverlay handles devHmr toggle, custom pythonArgs, requireHostEntry check, and rejects invalid modes', async (t) => {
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

  const missingDir = await mkdtemp(join(tmpdir(), 'dsh-overlay-missing-'));
  t.after(() => rm(missingDir, { recursive: true, force: true }));
  assert.throws(
    () => buildDshRuntimeOverlay({ mode: DSH_RUNTIME_MODES.DESKTOP, repoRoot: missingDir, requireHostEntry: true }),
    /host entry not found/i,
  );
  // Desktop mode defaults requireHostEntry to false for synthetic unit-test repoRoot
  assert.doesNotThrow(() =>
    buildDshRuntimeOverlay({ mode: DSH_RUNTIME_MODES.DESKTOP, repoRoot: missingDir }),
  );
  assert.throws(
    () => buildDshRuntimeOverlay({ mode: 'preview-web', repoRoot: REPO_ROOT }),
    TypeError,
  );
});

test('writeDesktopRuntimeConfig writes 0o600/0o700 atomically and rejects empty dshHomeDir', async (t) => {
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

  if (process.platform !== 'win32') {
    for (const file of [
      desktopOut.overlayFile,
      join(desktopOut.profileDir, 'package.json'),
      join(desktopOut.profileDir, 'cordis.patch.yml'),
    ]) {
      const st = await stat(file);
      assert.equal(st.mode & 0o777, 0o600, `Expected 0o600 for ${file}`);
    }
    const profileDirStat = await stat(desktopOut.profileDir);
    assert.equal(profileDirStat.mode & 0o777, 0o700);
  }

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

  // Subsequent restart must preserve user-persisted model/provider/plugin patches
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

test('parseDefaultModelSpec parses "<provider>:<model>" strings and objects cleanly', () => {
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
});

function lastPatchForId(overlay, id) {
  let matched = null;
  for (const entry of overlay) {
    if (entry && entry.id === id) matched = entry;
  }
  return matched;
}

test('ADR-0040 overlay defaults ui-cua/offerSkill off and hard-locks blockSystemInput: true while preserving agentPreset: ptc', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-overlay-adr0040-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  // 1. Default state: ui-cua disabled, offerSkill false, blockSystemInput hard-locked true, voice bundle omitted
  const defaultOut = await writeDesktopRuntimeConfig({
    dshHomeDir: join(root, 'default-home'),
    repoRoot: REPO_ROOT,
    dataDir: join(root, 'data'),
    timelineMemoryDir: join(root, 'timeline-memory'),
    pythonRuntime: { executable: '/usr/bin/python3', flags: ['-s', '-B', '-E'] },
  });
  const defaultPkg = JSON.parse(await readFile(join(defaultOut.profileDir, 'package.json'), 'utf8'));
  assert.deepEqual(defaultPkg.dsh.profile.bundles, [...DESKTOP_PROFILE_BUNDLES]);
  assert.deepEqual(lastPatchForId(defaultOut.overlay, 'ui-cua'), {
    id: 'ui-cua',
    config: { enabled: false, blockSystemInput: true },
  });
  assert.deepEqual(lastPatchForId(defaultOut.overlay, 'cua-macos'), {
    id: 'cua-macos',
    config: { agentPreset: 'ptc', blockSystemInput: true, offerSkill: true },
  });
  assert.deepEqual(lastPatchForId(defaultOut.overlay, 'cua-windows'), {
    id: 'cua-windows',
    config: { agentPreset: 'ptc', blockSystemInput: true, offerSkill: true },
  });
  assert.ok(disabledIdsOf(defaultOut.overlay).includes('ui-voice-input'));
  assert.equal(findInserted(defaultOut.overlay, 'ui-voice-input'), null);
  assert.deepEqual(findInserted(defaultOut.overlay, 'speech-to-text'), {
    id: 'speech-to-text',
    name: '@deepseek-ai/dsh-experimental-speech-to-text',
    config: {
      defaultProvider: 'auto',
      autoOrder: ['deepseek-asr', 'sensevoice-local'],
    },
  });
  assert.deepEqual(findInserted(defaultOut.overlay, 'speech-to-text-sensevoice'), {
    id: 'speech-to-text-sensevoice',
    name: '@deepseek-ai/dsh-experimental-speech-to-text-sensevoice',
    config: {
      dataRoot: join(root, 'default-home', 'speech-to-text', 'sensevoice'),
    },
  });
  assert.deepEqual(findInserted(defaultOut.overlay, 'speech-to-text-deepseek'), {
    id: 'speech-to-text-deepseek',
    name: '@deepseek-ai/dsh-speech-to-text-deepseek',
  });
  const defaultTd = findInserted(defaultOut.overlay, 'thoughtdag');
  assert.equal('experimentalDesktopCapabilitiesEnabled' in defaultTd.config, false);
  assert.deepEqual(defaultTd.config.desktopCapabilities, {
    voiceListeningEnabled: false,
    timelineMemoryEnabled: false,
    cuaEnabled: false,
    blockSystemInput: true,
  });
  assert.equal(defaultTd.config.timelineMemoryDir, join(root, 'timeline-memory'));
  assert.equal(defaultTd.config.voiceDataRoot, join(root, 'default-home', 'speech-to-text', 'sensevoice'));

  // 2. Opt-in CUA + Voice + Timeline: keeps desktop-profile bundles static (never mounts voice-input-bundle / ui-voice-input),
  // configures native non-UI speech plugins, preserves agentPreset: 'ptc', and refuses unlocking blockSystemInput
  const enabledOut = await writeDesktopRuntimeConfig({
    dshHomeDir: join(root, 'enabled-home'),
    repoRoot: REPO_ROOT,
    dataDir: join(root, 'data'),
    timelineMemoryDir: join(root, 'timeline-memory'),
    cuaEnabled: true,
    voiceListeningEnabled: true,
    timelineMemoryEnabled: true,
    timelineAppWhitelist: ['Zotero', 'Preview'],
    timelineRetentionDays: 5,
    timelineMaxBytes: 512 * 1024 * 1024,
    voiceAsrProvider: 'sensevoice-local',
    voiceModelDirectory: join(root, 'offline-models', 'sensevoice'),
    voiceVadModelPath: join(root, 'offline-models', 'silero_vad.onnx'),
    // Adversarial callers trying to unlock blockSystemInput via top-level option or extraPatches
    blockSystemInput: false,
    extraPatches: [
      { id: 'ui-cua', config: { enabled: true, blockSystemInput: false } },
      { id: 'cua-macos', config: { agentPreset: 'standard', blockSystemInput: false } },
      { id: 'cua-windows', config: { blockSystemInput: false } },
    ],
    pythonRuntime: { executable: '/usr/bin/python3', flags: ['-s', '-B', '-E'] },
  });
  const enabledPkg = JSON.parse(await readFile(join(enabledOut.profileDir, 'package.json'), 'utf8'));
  assert.deepEqual(enabledPkg.dsh.profile.bundles, DESKTOP_PROFILE_BUNDLES);
  assert.equal(
    enabledPkg.dsh.profile.bundles.includes('@deepseek-ai/dsh-experimental-voice-input-bundle'),
    false,
  );
  assert.ok(disabledIdsOf(enabledOut.overlay).includes('ui-voice-input'));
  assert.equal(findInserted(enabledOut.overlay, 'ui-voice-input'), null);
  assert.deepEqual(lastPatchForId(enabledOut.overlay, 'ui-cua'), {
    id: 'ui-cua',
    config: { enabled: true, blockSystemInput: true },
  });
  assert.deepEqual(lastPatchForId(enabledOut.overlay, 'cua-macos'), {
    id: 'cua-macos',
    config: { agentPreset: 'ptc', blockSystemInput: true, offerSkill: true },
  });
  assert.deepEqual(lastPatchForId(enabledOut.overlay, 'cua-windows'), {
    id: 'cua-windows',
    config: { agentPreset: 'ptc', blockSystemInput: true, offerSkill: true },
  });
  assert.deepEqual(findInserted(enabledOut.overlay, 'speech-to-text'), {
    id: 'speech-to-text',
    name: '@deepseek-ai/dsh-experimental-speech-to-text',
    config: {
      defaultProvider: 'sensevoice-local',
      autoOrder: ['deepseek-asr', 'sensevoice-local'],
    },
  });
  assert.deepEqual(findInserted(enabledOut.overlay, 'speech-to-text-sensevoice'), {
    id: 'speech-to-text-sensevoice',
    name: '@deepseek-ai/dsh-experimental-speech-to-text-sensevoice',
    config: {
      dataRoot: join(root, 'enabled-home', 'speech-to-text', 'sensevoice'),
      modelDirectory: join(root, 'offline-models', 'sensevoice'),
      vadModelPath: join(root, 'offline-models', 'silero_vad.onnx'),
    },
  });
  assert.deepEqual(findInserted(enabledOut.overlay, 'speech-to-text-deepseek'), {
    id: 'speech-to-text-deepseek',
    name: '@deepseek-ai/dsh-speech-to-text-deepseek',
  });
  const enabledTd = findInserted(enabledOut.overlay, 'thoughtdag');
  assert.deepEqual(enabledTd.config.desktopCapabilities, {
    voiceListeningEnabled: true,
    timelineMemoryEnabled: true,
    cuaEnabled: true,
    blockSystemInput: true,
  });
  assert.deepEqual(enabledTd.config.timelineMemory, {
    enabled: true,
    whitelist: ['Zotero', 'Preview'],
    retentionDays: 5,
    maxBytes: 512 * 1024 * 1024,
  });
  assert.equal(enabledTd.config.voiceAsrProvider, 'sensevoice-local');
  assert.equal(enabledTd.config.voiceModelDirectory, join(root, 'offline-models', 'sensevoice'));
  assert.equal(enabledTd.config.voiceVadModelPath, join(root, 'offline-models', 'silero_vad.onnx'));

  // 3. Legacy safeMode: true no longer suppresses opt-in capabilities
  const legacySafeOut = await writeDesktopRuntimeConfig({
    dshHomeDir: join(root, 'safe-home'),
    repoRoot: REPO_ROOT,
    dataDir: join(root, 'data'),
    safeMode: true,
    cuaEnabled: true,
    voiceListeningEnabled: true,
    timelineMemoryEnabled: true,
    pythonRuntime: { executable: '/usr/bin/python3', flags: ['-s', '-B', '-E'] },
  });
  const legacySafeTd = findInserted(legacySafeOut.overlay, 'thoughtdag');
  assert.equal('safeMode' in legacySafeTd.config, false);
  assert.deepEqual(legacySafeTd.config.desktopCapabilities, {
    voiceListeningEnabled: true,
    timelineMemoryEnabled: true,
    cuaEnabled: true,
    blockSystemInput: true,
  });
});

test('resolvePhytoryMacosCuaHelperPath and buildDshRuntimeOverlay wire rebranded Phytory Computer Use.app helperPath on macOS', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-overlay-cua-helper-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const bundleKey = 'b'.repeat(64);
  const archDir = process.arch === 'x64' ? 'darwin-x64' : 'darwin-arm64';
  const binDir = join(root, '@deepseek-ai', 'dsh-cua-macos', 'native', 'bin', archDir);
  const helperBin = join(binDir, bundleKey, PHYTORY_CUA_MACOS_APP_NAME, 'Contents', 'MacOS', 'dsh-cua-native');
  await mkdir(dirname(helperBin), { recursive: true });
  await writeFile(join(binDir, 'current.json'), JSON.stringify({ bundle: bundleKey }), 'utf8');
  await writeFile(helperBin, 'bin', 'utf8');

  assert.equal(resolvePhytoryMacosCuaHelperPath(root, { platform: 'darwin' }), helperBin);
  assert.equal(resolvePhytoryMacosCuaHelperPath(root, { platform: 'win32' }), null);

  if (process.platform === 'darwin') {
    const overlay = buildDshRuntimeOverlay({
      mode: DSH_RUNTIME_MODES.DESKTOP,
      repoRoot: REPO_ROOT,
      dataDir: join(root, 'data'),
      dshNodeModulesDir: root,
      cuaEnabled: true,
    });
    const cuaMacos = overlay.filter((entry) => entry.id === 'cua-macos').at(-1);
    assert.deepEqual(cuaMacos, {
      id: 'cua-macos',
      config: {
        agentPreset: 'ptc',
        blockSystemInput: true,
        offerSkill: true,
        helperPath: helperBin,
      },
    });
  }
});
