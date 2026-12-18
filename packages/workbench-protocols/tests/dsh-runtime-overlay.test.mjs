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
  PRESERVED_DEEPSEEK_ACCOUNT_PLUGIN_IDS,
  buildDshRuntimeOverlay,
  parseDefaultModelSpec,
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

test('buildDshRuntimeOverlay enforces telemetry, HMR, ADR-0014 OAuth, pythonArgs, and safeMode gating in Desktop mode', () => {
  assert.deepEqual(DSH_RUNTIME_MODES, { DESKTOP: 'desktop' });

  const overlay = buildDshRuntimeOverlay({
    mode: DSH_RUNTIME_MODES.DESKTOP,
    repoRoot: REPO_ROOT,
    dataDir: '/tmp/phytory-state',
    dshNodeModulesDir: '/opt/dsh/node_modules',
    pythonBin: '/usr/bin/python3',
    extraPatches: [{ id: 'extra-plugin', disabled: true }],
  });

  const disabledIds = disabledIdsOf(overlay);
  for (const id of [...ALWAYS_DISABLED_PLUGIN_IDS, ...HMR_PLUGIN_IDS]) {
    assert.ok(disabledIds.includes(id), `Desktop overlay must disable ${id}`);
  }
  for (const id of [
    'ui-sidebar',
    'desktop-product-telemetry',
    'product-analytics',
    'session-telemetry-otel',
    'ui-brand-official',
    'preset-chat',
    'action-cards',
    'client-ui-action-cards',
    'creation-recommendations',
    'client-ui-creation-recommendations',
    'plugin-recommendations',
    'client-ui-plugin-recommendations',
    'deepseek-chat-import',
    'ui-cua',
    'cua-runtime',
    'remote-connection',
  ]) {
    assert.ok(
      ALWAYS_DISABLED_PLUGIN_IDS.includes(id),
      `ALWAYS_DISABLED_PLUGIN_IDS must include ${id}`,
    );
  }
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
  assert.equal(thoughtdag.config.safeMode, false);
  assert.equal('domainExtensions' in thoughtdag.config, false);
  assert.equal('domainPackBindings' in thoughtdag.config, false);
  assert.equal('disabledDomainPackIds' in thoughtdag.config, false);
  assert.ok(overlay.some((entry) => entry.id === 'extra-plugin'));
  assert.ok(disabledIds.includes('credentials'));
  assert.ok(findInserted(overlay, 'phytory-credentials'));
  assert.equal(thoughtdag.config.sharedCanvases, true);
  assert.equal(thoughtdag.config.desktopPersistence, true);

  // Safe mode gates extraPatches cleanly
  const safeOverlay = buildDshRuntimeOverlay({
    mode: DSH_RUNTIME_MODES.DESKTOP,
    repoRoot: REPO_ROOT,
    dataDir: '/tmp/phytory-state',
    safeMode: true,
    extraPatches: [{ id: 'extra-plugin', disabled: true }],
  });
  const safeThoughtdag = findInserted(safeOverlay, 'thoughtdag');
  assert.equal(safeThoughtdag.config.safeMode, true);
  assert.equal(safeOverlay.some((entry) => entry.id === 'extra-plugin'), false);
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
