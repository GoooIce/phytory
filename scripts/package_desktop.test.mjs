import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { REPO_ROOT } from './build_python_runtime.mjs';
import {
  collectWindowsCorePeRelPaths,
  createElectronBuilderConfig,
  MAC_SIGN_IGNORE_PATTERNS,
  WINDOWS_CORE_PE_CANDIDATES,
} from './package_desktop.mjs';

test('mac.signIgnore explicitly excludes pre-signed Contents/Resources/runtime/forma tree', () => {
  assert.ok(MAC_SIGN_IGNORE_PATTERNS.includes('/Contents/Resources/runtime/python(?:/|$)'));
  assert.ok(MAC_SIGN_IGNORE_PATTERNS.includes('/Contents/Resources/runtime/forma(?:/|$)'));
  assert.ok(MAC_SIGN_IGNORE_PATTERNS.includes('/Contents/Resources/dsh(?:/|$)'));

  const cfg = createElectronBuilderConfig({
    mode: 'mac-all',
    unsigned: false,
    identity: 'Developer ID Application: Phytory Test',
    electronVersion: '35.0.0',
    paths: {
      appStageDir: '/tmp/app-stage',
      dshStageDir: '/tmp/dsh-runtime',
      pyRuntimeDir: '/tmp/runtime',
      outputDir: '/tmp/dist',
    },
  });

  const patterns = cfg.mac.signIgnore.map((p) => new RegExp(p));
  assert.equal(
    patterns.some((re) => re.test('/Phytory.app/Contents/Resources/runtime/forma/forma')),
    true,
    'forma executable must match mac.signIgnore',
  );
  assert.equal(
    patterns.some((re) => re.test('/Phytory.app/Contents/Resources/runtime/forma/runtime.json')),
    true,
    'forma runtime.json must match mac.signIgnore',
  );
  assert.equal(
    patterns.some((re) => re.test('/Phytory.app/Contents/MacOS/Phytory')),
    false,
    'main Electron executable must NOT match mac.signIgnore',
  );
});

test('collectWindowsCorePeRelPaths includes resources/runtime/forma/forma.exe within 1..9 PE budget and fails closed if missing', (t) => {
  const unpackedDir = mkdtempSync(join(tmpdir(), 'phytory-win-core-pe-'));
  t.after(() => rmSync(unpackedDir, { recursive: true, force: true }));

  assert.equal(WINDOWS_CORE_PE_CANDIDATES.length, 5);
  assert.ok(WINDOWS_CORE_PE_CANDIDATES.includes('resources/runtime/forma/forma.exe'));

  const allFive = [
    'Phytory.exe',
    'resources/runtime/python/python.exe',
    'resources/runtime/python/python313.dll',
    'resources/runtime/python/python3.dll',
    'resources/runtime/forma/forma.exe',
  ];
  for (const rel of allFive) {
    const abs = join(unpackedDir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, 'MZ-fixture');
  }

  const collected = collectWindowsCorePeRelPaths(unpackedDir);
  assert.deepEqual(collected, allFive);
  assert.ok(collected.length >= 1 && collected.length < 10);

  // Missing forma.exe fails closed
  rmSync(join(unpackedDir, 'resources/runtime/forma/forma.exe'));
  assert.throws(
    () => collectWindowsCorePeRelPaths(unpackedDir),
    /forma\.exe/i,
  );
});

test('forma-runtime.yml and release.yml wire dual-platform Forma assembly, SignPath rehash, and GPLv3 source distribution', () => {
  const formaWorkflowPath = join(REPO_ROOT, '.github', 'workflows', 'forma-runtime.yml');
  assert.equal(existsSync(formaWorkflowPath), true, 'forma-runtime.yml must exist');
  const formaWf = readFileSync(formaWorkflowPath, 'utf8');
  assert.match(formaWf, /os:\s*macos-15[\s\S]*target:\s*darwin-arm64/);
  assert.match(formaWf, /os:\s*windows-latest[\s\S]*target:\s*win32-x64/);
  assert.match(formaWf, /\.cache\/forma-runtime/);
  assert.match(formaWf, /node scripts\/build_forma_runtime\.mjs --target \$\{\{ matrix\.target \}\} --out-dir \.build\/runtime/);
  assert.match(formaWf, /node scripts\/smoke_forma_runtime\.mjs --runtime-dir \.build\/runtime --restore-writable/);

  const releaseWf = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  // build-mac & build-win Forma caching & assembly
  assert.match(releaseWf, /\.cache\/forma-runtime/);
  assert.match(releaseWf, /node scripts\/build_forma_runtime\.mjs --target darwin-arm64 --out-dir \.build\/runtime/);
  assert.match(releaseWf, /node scripts\/build_forma_runtime\.mjs --target win32-x64 --out-dir \.build\/runtime --writable/);

  // Both package-win-installer and verify-win rehash both python + forma runtime.json after SignPath overlay
  const rehashMatches = releaseWf.match(/rehashRuntimeManifests\(["']\.build\/dist\/win-unpacked\/resources\/runtime["']\)/g) || [];
  assert.equal(rehashMatches.length, 2, 'both package-win-installer and verify-win must rehash python & forma runtime.json');

  // draft-release downloads verified source tarball, classifies via classifyReleaseArtifactPlatform, and records Forma toolchain metadata
  assert.match(releaseWf, /downloadFormaSourceArchive\(\{\s*destDir:\s*["']\.build\/release-assets["']\s*\}\)/);
  assert.match(releaseWf, /classifyReleaseArtifactPlatform\(name\)/);
  assert.equal(
    releaseWf.includes('name.includes("-mac") ? "darwin-arm64" : "win32-x64"'),
    false,
    'release.yml must not fallback-misclassify source archives as win32-x64',
  );
  assert.match(releaseWf, /formaVersion:\s*formaStandalone\.version/);
  assert.match(releaseWf, /formaCommit:\s*formaStandalone\.commit/);
  assert.match(releaseWf, /formaSourceArchive:\s*formaStandalone\.source\.filename/);
  assert.match(releaseWf, /FORMA_SOURCE_ARCHIVE/);
});

test('ADR-0040 macOS entitlements declare audio-input and electron-builder extendInfo includes bilingual microphone & screen usage descriptions within Windows SignPath PE budget', () => {
  const entitlementsPath = join(REPO_ROOT, 'packaging', 'macos', 'entitlements.mac.plist');
  const plist = readFileSync(entitlementsPath, 'utf8');
  assert.match(
    plist,
    /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/,
    'macOS entitlements.mac.plist must include com.apple.security.device.audio-input',
  );

  const cfg = createElectronBuilderConfig({
    mode: 'mac-all',
    unsigned: false,
    identity: 'Developer ID Application: Phytory Test',
    electronVersion: '44.0.0',
    paths: {
      appStageDir: '/tmp/app-stage',
      dshStageDir: '/tmp/dsh-runtime',
      pyRuntimeDir: '/tmp/runtime',
      outputDir: '/tmp/dist',
    },
  });

  assert.equal(typeof cfg.mac.extendInfo.NSMicrophoneUsageDescription, 'string');
  assert.match(cfg.mac.extendInfo.NSMicrophoneUsageDescription, /Phytory/);
  assert.match(cfg.mac.extendInfo.NSMicrophoneUsageDescription, /实时语音监听/);
  assert.equal(typeof cfg.mac.extendInfo.NSScreenCaptureUsageDescription, 'string');
  assert.match(cfg.mac.extendInfo.NSScreenCaptureUsageDescription, /桌面时间轴记忆/);

  assert.ok(
    WINDOWS_CORE_PE_CANDIDATES.length >= 1 && WINDOWS_CORE_PE_CANDIDATES.length < 10,
    'Windows SignPath core PE candidate list must stay strictly < 10',
  );
  // Headroom check: even after Windows CUA native helper is added (projected 6/9), core PEs stay strictly < 10
  assert.ok(
    WINDOWS_CORE_PE_CANDIDATES.length + 1 < 10,
    'Windows SignPath core PE budget must retain headroom for dsh-cua-windows helper (< 10)',
  );

  // Verify THIRD_PARTY_NOTICES.md covers sherpa-onnx (Apache-2.0), dsh-cua (MIT), and on-demand SenseVoice-Small int8 / Silero VAD
  const notices = readFileSync(join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  assert.match(notices, /sherpa-onnx-node[\s\S]*Apache-2\.0/);
  assert.match(notices, /@deepseek-ai\/dsh-cua[\s\S]*MIT/);
  assert.match(notices, /SenseVoice-Small int8/);
  assert.match(notices, /Silero VAD[\s\S]*MIT/);

  // Fast local mac-dir mode builds valid config with mac dir target
  const macDirCfg = createElectronBuilderConfig({
    mode: 'mac-dir',
    unsigned: true,
    identity: '-',
    electronVersion: '44.0.0',
    paths: {
      appStageDir: '/tmp/app-stage',
      dshStageDir: '/tmp/dsh-runtime',
      pyRuntimeDir: '/tmp/runtime',
      outputDir: '/tmp/dist-unsigned',
    },
  });
  assert.deepEqual(macDirCfg.mac.target, ['dir']);
  assert.equal(macDirCfg.mac.identity, '-');
});
