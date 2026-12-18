import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DESKTOP_APP_DISPLAY_NAME_ZH,
  DESKTOP_APP_NAME,
  DESKTOP_HOST_CONTRACT_VERSION,
  DESKTOP_PYTHON_MINOR,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  ABOUT_DIALOG_BUTTONS,
  buildDesktopAboutDialogContent,
} from '../src/about-dialog.mjs';

test('buildDesktopAboutDialogContent renders bilingual bundled runtimes, Regular Mode, license notices, and 3 action buttons', () => {
  const input = {
    appVersion: '0.2.0',
    hostContractVersion: DESKTOP_HOST_CONTRACT_VERSION,
    pythonMinor: DESKTOP_PYTHON_MINOR,
    pythonRuntime: { mode: 'bundled', pythonMinor: '3.13', pythonVersion: '3.13.1' },
    formaRuntime: {
      available: true,
      mode: 'bundled',
      version: '0.4.6',
      commit: '8d9642ae39773206580db5689ce049fe3597339b',
    },
    safeMode: false,
    platform: 'darwin',
    arch: 'arm64',
    electronVersion: '44.0.0',
  };

  assert.deepEqual(ABOUT_DIALOG_BUTTONS, {
    OK: 0,
    COPY_DIAGNOSTICS: 1,
    OPEN_RELEASES: 2,
  });

  const zh = buildDesktopAboutDialogContent({ ...input, locale: 'zh' });
  assert.equal(zh.releasesUrl, 'https://github.com/GoooIce/phytory/releases');
  assert.equal(zh.messageBoxOptions.type, 'info');
  assert.equal(zh.messageBoxOptions.title, `关于 ${DESKTOP_APP_DISPLAY_NAME_ZH}`);
  assert.equal(zh.messageBoxOptions.message, `${DESKTOP_APP_DISPLAY_NAME_ZH} v0.2.0`);
  assert.deepEqual(zh.messageBoxOptions.buttons, ['确定', '复制诊断信息', '打开 GitHub Releases']);
  assert.equal(zh.messageBoxOptions.defaultId, 0);
  assert.equal(zh.messageBoxOptions.cancelId, 0);
  assert.match(zh.messageBoxOptions.detail, /hostContractVersion 2\.0\.0/);
  assert.match(zh.messageBoxOptions.detail, /常规模式/);
  assert.match(zh.messageBoxOptions.detail, /Python.*3\.13\.1/);
  assert.match(zh.messageBoxOptions.detail, /Forma CLI.*0\.4\.6/);
  assert.match(zh.messageBoxOptions.detail, /MIT/);
  assert.match(zh.messageBoxOptions.detail, /THIRD_PARTY_NOTICES\.md/);
  assert.doesNotMatch(zh.messageBoxOptions.detail, /\bnull\b|\bundefined\b/);

  const en = buildDesktopAboutDialogContent({ ...input, locale: 'en' });
  assert.equal(en.messageBoxOptions.title, `About ${DESKTOP_APP_NAME}`);
  assert.equal(en.messageBoxOptions.message, `${DESKTOP_APP_NAME} v0.2.0`);
  assert.deepEqual(en.messageBoxOptions.buttons, ['OK', 'Copy Diagnostic Info', 'Open GitHub Releases']);
  assert.match(en.messageBoxOptions.detail, /hostContractVersion 2\.0\.0/);
  assert.match(en.messageBoxOptions.detail, /Regular Mode/);
  assert.match(en.messageBoxOptions.detail, /Python.*3\.13\.1.*bundled/i);
  assert.match(en.messageBoxOptions.detail, /Forma CLI.*0\.4\.6.*bundled/i);
  assert.match(en.messageBoxOptions.detail, /MIT/);
  assert.match(en.messageBoxOptions.detail, /THIRD_PARTY_NOTICES\.md/);

  // Diagnostic text contains structured plain-text details
  assert.match(en.diagnosticText, /Phytory.*0\.2\.0/);
  assert.match(en.diagnosticText, /hostContractVersion 2\.0\.0/);
  assert.match(en.diagnosticText, /Run Mode: regular/i);
  assert.match(en.diagnosticText, /Python.*3\.13\.1.*bundled/i);
  assert.match(en.diagnosticText, /Forma CLI.*available=true.*0\.4\.6.*bundled/i);
  assert.match(en.diagnosticText, /THIRD_PARTY_NOTICES\.md/);
});

test('buildDesktopAboutDialogContent handles Safe Mode, uninitialized shell states, unavailable Forma, and dev-env without null strings', () => {
  const uninitializedZh = buildDesktopAboutDialogContent({
    locale: 'zh',
    appVersion: '0.2.0',
    pythonRuntime: null,
    formaRuntime: null,
    safeMode: true,
    platform: 'win32',
    arch: 'x64',
  });
  assert.match(uninitializedZh.messageBoxOptions.detail, /安全模式/);
  assert.match(uninitializedZh.messageBoxOptions.detail, /Python 3\.13/);
  assert.match(uninitializedZh.messageBoxOptions.detail, /Forma CLI/);
  assert.doesNotMatch(uninitializedZh.messageBoxOptions.detail, /\bnull\b|\bundefined\b/);
  assert.match(uninitializedZh.diagnosticText, /Run Mode: safe-mode/i);
  assert.doesNotMatch(uninitializedZh.diagnosticText, /\bnull\b|\bundefined\b/);

  const unavailableEn = buildDesktopAboutDialogContent({
    locale: 'en',
    appVersion: '0.2.0',
    pythonRuntime: { mode: 'dev-venv', pythonMinor: '3.13', pythonVersion: '3.13.2' },
    formaRuntime: { available: false, mode: 'unavailable', version: null, commit: null },
    safeMode: false,
    platform: 'linux',
    arch: 'x64',
  });
  assert.match(unavailableEn.messageBoxOptions.detail, /Unavailable/i);
  assert.match(unavailableEn.diagnosticText, /Forma CLI.*available=false.*unavailable/i);
  assert.doesNotMatch(unavailableEn.messageBoxOptions.detail, /\bnull\b|\bundefined\b/);

  const devEnvEn = buildDesktopAboutDialogContent({
    locale: 'en',
    appVersion: '0.2.0',
    pythonRuntime: { mode: 'dev-env', pythonMinor: '3.13', pythonVersion: '3.13.0' },
    formaRuntime: { available: true, mode: 'dev-env', version: null, commit: null },
    safeMode: false,
  });
  assert.match(devEnvEn.messageBoxOptions.detail, /Available.*dev-env/i);
  assert.doesNotMatch(devEnvEn.messageBoxOptions.detail, /\bnull\b|\bundefined\b/);
});

test('buildDesktopAboutDialogContent strips secrets and private filesystem paths from detail and diagnosticText', () => {
  const dirty = buildDesktopAboutDialogContent({
    locale: 'en',
    appVersion: '0.2.0',
    pythonRuntime: {
      mode: '/Users/researcher/private/.venv/bin/python3',
      pythonMinor: '3.13',
      pythonVersion: '3.13.1',
      executable: '/Users/researcher/private/.venv/bin/python3',
    },
    formaRuntime: {
      available: true,
      mode: 'C:\\Users\\researcher\\secret\\forma.exe',
      version: 'sk-live-secret-token-999999',
      commit: 'dsh_session=super-secret-cookie',
      executable: '/Users/researcher/forma',
    },
    dirs: {
      dataDir: '/Users/researcher/Library/Application Support/Phytory',
      logsDir: '/Users/researcher/Library/Logs/Phytory',
    },
    safeMode: false,
    platform: 'darwin',
    arch: 'arm64',
  });

  const dirtyDshAuth = buildDesktopAboutDialogContent({
    locale: 'en',
    appVersion: 'dsh-auth-abc123_XYZ-=v030-secret-cookie',
    formaRuntime: {
      available: true,
      mode: 'bundled',
      version: 'dsh-auth-a1B2_c3-D4=forma-secret-cookie',
      commit: 'dsh-auth-a1B2_c3-D4=commit-secret-cookie',
    },
    safeMode: false,
    platform: 'darwin',
    arch: 'arm64',
  });

  for (const output of [
    dirty.messageBoxOptions.detail,
    dirty.diagnosticText,
    dirtyDshAuth.messageBoxOptions.detail,
    dirtyDshAuth.diagnosticText,
  ]) {
    assert.doesNotMatch(output, /\/Users\/researcher/i);
    assert.doesNotMatch(output, /C:\\Users\\researcher/i);
    assert.doesNotMatch(output, /sk-live-secret/i);
    assert.doesNotMatch(output, /dsh_session=/i);
    assert.doesNotMatch(output, /dsh-auth-[A-Za-z0-9_-]+=/i);
    assert.doesNotMatch(output, /secret-cookie/i);
    assert.doesNotMatch(output, /Application Support/i);
  }
});
