import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  classifyDesktopSurface,
  isAllowedAppOriginSender,
  isAllowedOriginSender,
  isRecoveryShellUrl,
  shouldAutoStartDesktopApp,
} from '../src/main.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(__dirname, '..');
const REPO_ROOT = resolve(APP_ROOT, '..', '..');
const ENTRY_PATH = resolve(APP_ROOT, 'src', 'main.mjs');

test('shouldAutoStartDesktopApp returns false when imported in plain Node.js', () => {
  assert.equal(
    shouldAutoStartDesktopApp({
      argv: ['node', ENTRY_PATH],
      env: {},
      versions: { node: process.versions.node },
      defaultApp: false,
      cwd: APP_ROOT,
      entryPath: ENTRY_PATH,
      appRoot: APP_ROOT,
      repoRoot: REPO_ROOT,
    }),
    false,
  );
});

test('shouldAutoStartDesktopApp returns false when ELECTRON_RUN_AS_NODE=1 or autostart is disabled', () => {
  assert.equal(
    shouldAutoStartDesktopApp({
      argv: ['/Applications/Phytory.app/Contents/MacOS/Phytory'],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      versions: { electron: '44.7.0' },
      defaultApp: false,
    }),
    false,
  );
  assert.equal(
    shouldAutoStartDesktopApp({
      argv: ['/Applications/Phytory.app/Contents/MacOS/Phytory'],
      env: { PHYTORY_DISABLE_AUTOSTART: '1' },
      versions: { electron: '44.7.0' },
      defaultApp: false,
    }),
    false,
  );
});

test('shouldAutoStartDesktopApp returns true for packaged macOS and Windows launches', () => {
  // macOS Finder launch (no argv[1])
  assert.equal(
    shouldAutoStartDesktopApp({
      argv: ['/Applications/Phytory.app/Contents/MacOS/Phytory'],
      env: {},
      versions: { electron: '44.7.0' },
      defaultApp: false,
    }),
    true,
  );
  // macOS LaunchServices -psn flag
  assert.equal(
    shouldAutoStartDesktopApp({
      argv: ['/Applications/Phytory.app/Contents/MacOS/Phytory', '-psn_0_123456'],
      env: {},
      versions: { electron: '44.7.0' },
      defaultApp: false,
    }),
    true,
  );
  // Windows packaged launch with --safe-mode
  assert.equal(
    shouldAutoStartDesktopApp({
      argv: ['C:\\Program Files\\Phytory\\Phytory.exe', '--safe-mode'],
      env: {},
      versions: { electron: '44.7.0' },
      defaultApp: false,
    }),
    true,
  );
});

test('shouldAutoStartDesktopApp handles unpackaged Electron directory, direct script, and foreign script launches', () => {
  // npm start (`electron .` in apps/desktop)
  assert.equal(
    shouldAutoStartDesktopApp({
      argv: ['electron', '.'],
      env: {},
      versions: { electron: '44.7.0' },
      defaultApp: true,
      cwd: APP_ROOT,
      entryPath: ENTRY_PATH,
      appRoot: APP_ROOT,
      repoRoot: REPO_ROOT,
    }),
    true,
  );
  // `electron --safe-mode apps/desktop` from repo root
  assert.equal(
    shouldAutoStartDesktopApp({
      argv: ['electron', '--safe-mode', 'apps/desktop'],
      env: {},
      versions: { electron: '44.7.0' },
      defaultApp: true,
      cwd: REPO_ROOT,
      entryPath: ENTRY_PATH,
      appRoot: APP_ROOT,
      repoRoot: REPO_ROOT,
    }),
    true,
  );
  // Direct script invocation (`electron apps/desktop/src/main.mjs`)
  assert.equal(
    shouldAutoStartDesktopApp({
      argv: ['electron', ENTRY_PATH],
      env: {},
      versions: { electron: '44.7.0' },
      defaultApp: true,
      cwd: REPO_ROOT,
      entryPath: ENTRY_PATH,
      appRoot: APP_ROOT,
      repoRoot: REPO_ROOT,
    }),
    true,
  );
  // Importing main.mjs from a different Electron script should not auto-start
  assert.equal(
    shouldAutoStartDesktopApp({
      argv: ['electron', resolve(APP_ROOT, 'tests', 'other.mjs')],
      env: {},
      versions: { electron: '44.7.0' },
      defaultApp: true,
      cwd: APP_ROOT,
      entryPath: ENTRY_PATH,
      appRoot: APP_ROOT,
      repoRoot: REPO_ROOT,
    }),
    false,
  );
});

test('isAllowedOriginSender accepts phytory-app://app and phytory-app://shell main frames and rejects others', () => {
  const makeFixture = (url, { sameSender = true, sameFrame = true, destroyed = false } = {}) => {
    const mainFrame = { url };
    const webContents = { mainFrame };
    const mainWindow = {
      isDestroyed: () => destroyed,
      webContents,
    };
    const event = {
      sender: sameSender ? webContents : {},
      senderFrame: sameFrame ? mainFrame : { url },
    };
    return { event, mainWindow };
  };

  for (const okUrl of ['phytory-app://app/', 'phytory-app://app/thoughtdag', 'phytory-app://shell/loading.html']) {
    const { event, mainWindow } = makeFixture(okUrl);
    assert.equal(isAllowedOriginSender(event, mainWindow), true, `Expected ${okUrl} to be allowed`);
  }

  for (const badUrl of [
    'phytory-app://evil/',
    'phytory-app://app:8080/',
    'phytory-app://user@app/',
    'https://app/',
    'http://127.0.0.1:3080/',
    'file:///etc/passwd',
    'about:blank',
  ]) {
    const { event, mainWindow } = makeFixture(badUrl);
    assert.equal(isAllowedOriginSender(event, mainWindow), false, `Expected ${badUrl} to be rejected`);
  }

  const subFrame = makeFixture('phytory-app://app/', { sameFrame: false });
  assert.equal(isAllowedOriginSender(subFrame.event, subFrame.mainWindow), false);
  const wrongSender = makeFixture('phytory-app://app/', { sameSender: false });
  assert.equal(isAllowedOriginSender(wrongSender.event, wrongSender.mainWindow), false);

  // isAllowedAppOriginSender narrows to phytory-app://app only
  const appSender = makeFixture('phytory-app://app/thoughtdag');
  assert.equal(isAllowedAppOriginSender(appSender.event, appSender.mainWindow), true);
  const shellSender = makeFixture('phytory-app://shell/recovery.html');
  assert.equal(isAllowedAppOriginSender(shellSender.event, shellSender.mainWindow), false);
  assert.equal(isAllowedAppOriginSender(subFrame.event, subFrame.mainWindow), false);

  // classifyDesktopSurface and isRecoveryShellUrl share canonical origin validation
  assert.equal(classifyDesktopSurface('phytory-app://app/'), 'app');
  assert.equal(classifyDesktopSurface('phytory-app://user@app/'), 'shell');
  assert.equal(classifyDesktopSurface('phytory-app://shell/recovery.html'), 'shell');
  assert.equal(isRecoveryShellUrl('phytory-app://shell/recovery.html'), true);
  assert.equal(isRecoveryShellUrl('phytory-app://shell/recovery.html#err'), true);
  assert.equal(isRecoveryShellUrl('phytory-app://shell/loading.html'), false);
  assert.equal(isRecoveryShellUrl('phytory-app://user@shell/recovery.html'), false);
  assert.equal(isRecoveryShellUrl('phytory-app://app/recovery.html'), false);
});

test('buildLoadingShellUrl encodes resolved locale and theme query params for loading.html (#321)', async () => {
  const { buildLoadingShellUrl } = await import('../src/menu-shell-controller.mjs');
  assert.equal(
    buildLoadingShellUrl({ locale: 'zh', shouldUseDarkColors: false }),
    'phytory-app://shell/loading.html?locale=zh&theme=archival-light',
  );
  assert.equal(
    buildLoadingShellUrl({ locale: 'en', shouldUseDarkColors: true }),
    'phytory-app://shell/loading.html?locale=en&theme=precision-dark',
  );
  assert.equal(
    buildLoadingShellUrl({ locale: 'zh', theme: 'command-dark', shouldUseDarkColors: false }),
    'phytory-app://shell/loading.html?locale=zh&theme=command-dark',
  );
  assert.equal(
    buildLoadingShellUrl({ locale: 'fr', theme: 'invalid-theme', shouldUseDarkColors: false }),
    'phytory-app://shell/loading.html?theme=archival-light',
  );
});
