#!/usr/bin/env node
/**
 * Stages clean app bundle tree (.build/app-stage), @deepseek-ai/dsh production runtime
 * (.build/dsh-runtime), and verifies read-only CPython 3.13.x & Forma CLI runtimes (.build/runtime).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PHYTORY_CUA_MACOS_APP_NAME,
  PHYTORY_CUA_MACOS_BUNDLE_ID,
  PHYTORY_CUA_MACOS_DISPLAY_NAME,
} from '../packages/workbench-protocols/src/dsh-runtime-overlay.mjs';
import { resolveManagedFormaRuntime } from '../apps/desktop/src/forma-runtime.mjs';
import { assembleFormaRuntime } from './build_forma_runtime.mjs';
import { assemblePythonRuntime, REPO_ROOT, scanMachOBinaries } from './build_python_runtime.mjs';
import { normalizeBuildVersion } from './desktop_release_lib.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_STAGE_DIR = join(REPO_ROOT, '.build', 'app-stage');
const DSH_STAGE_DIR = join(REPO_ROOT, '.build', 'dsh-runtime');
const PY_RUNTIME_DIR = join(REPO_ROOT, '.build', 'runtime');

export function shouldCopyDesktopAsset(src) {
  return !src.includes('__pycache__') && !src.endsWith('.pyc');
}

function gitCommitSha() {
  try {
    return execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

const FOREIGN_DARWIN_ARM64_DIR_NAMES = new Set([
  'darwin-x64',
  'win32-x64',
  'win32-arm64',
  'win32-ia32',
  'linux-x64',
  'linux-arm64',
  'linux-arm',
  'linux-x64-glibc',
  'linux-arm64-glibc',
  'linux-x64-musl',
  'linux-arm64-musl',
  'linux-arm-gnueabihf',
]);

const NATIVE_CONTAINER_PARENTS = new Set([
  'prebuilds',
  'prebuild',
  'prebuilt',
  'native',
  'bin',
  'binaries',
]);

const FOREIGN_DARWIN_ARM64_PKG_SUFFIX_RE =
  /-(?:darwin-x64|win32-(?:x64|arm64|ia32)|linux-(?:x64|arm64|arm)(?:-(?:glibc|musl|gnu|gnueabihf))?)$/;

function isForeignDarwinArm64Package(pkgDir, pkgName, inScopeDir) {
  const nameMatches =
    FOREIGN_DARWIN_ARM64_PKG_SUFFIX_RE.test(pkgName)
    || (inScopeDir && FOREIGN_DARWIN_ARM64_DIR_NAMES.has(pkgName));
  if (!nameMatches) return false;
  const pkgJsonPath = join(pkgDir, 'package.json');
  if (!existsSync(pkgJsonPath)) return true;
  try {
    const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
    const osList = Array.isArray(pkg.os) ? pkg.os : null;
    const cpuList = Array.isArray(pkg.cpu) ? pkg.cpu : null;
    if (osList && cpuList && osList.includes('darwin') && cpuList.includes('arm64')) {
      return false;
    }
    if ((osList && !osList.includes('darwin')) || (cpuList && !cpuList.includes('arm64'))) {
      return true;
    }
  } catch {
    /* unreadable package.json falls back to suffix match */
  }
  return true;
}

/**
 * Prune foreign-platform / foreign-arch native binary directories and optional platform
 * packages under `node_modules/` for `darwin-arm64` staging while keeping `darwin-arm64`
 * binaries and unconditionally-imported pure-JS packages intact.
 */
export function pruneNonTargetNativeDirs(treeDir, target) {
  const resolvedRoot = resolve(treeDir);
  if (target !== 'darwin-arm64') {
    return { target, removedDirs: [], removedCount: 0 };
  }
  const nodeModulesRoot = join(resolvedRoot, 'node_modules');
  if (!existsSync(nodeModulesRoot)) {
    return { target, removedDirs: [], removedCount: 0 };
  }

  const removedDirs = [];

  function pruneDir(fullPath) {
    rmSync(fullPath, { recursive: true, force: true });
    removedDirs.push(relative(resolvedRoot, fullPath).split(sep).join('/'));
  }

  function walkPackageContents(dir, parentName) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const full = join(dir, entry.name);
      if (entry.name === 'node_modules') {
        walkNodeModules(full);
        continue;
      }
      if (NATIVE_CONTAINER_PARENTS.has(parentName) && FOREIGN_DARWIN_ARM64_DIR_NAMES.has(entry.name)) {
        pruneDir(full);
        continue;
      }
      walkPackageContents(full, entry.name);
    }
  }

  function walkNodeModules(nmDir) {
    for (const entry of readdirSync(nmDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const full = join(nmDir, entry.name);
      if (entry.name.startsWith('@')) {
        for (const scoped of readdirSync(full, { withFileTypes: true })) {
          if (scoped.isSymbolicLink() || !scoped.isDirectory()) continue;
          const pkgFull = join(full, scoped.name);
          if (isForeignDarwinArm64Package(pkgFull, scoped.name, true)) {
            pruneDir(pkgFull);
            continue;
          }
          walkPackageContents(pkgFull, scoped.name);
        }
        continue;
      }
      if (isForeignDarwinArm64Package(full, entry.name, false)) {
        pruneDir(full);
        continue;
      }
      walkPackageContents(full, entry.name);
    }
  }

  walkNodeModules(nodeModulesRoot);
  removedDirs.sort();
  return { target, removedDirs, removedCount: removedDirs.length };
}

function thinMachOInTree(rootDir) {
  const initial = scanMachOBinaries(rootDir);
  for (const entry of initial.fatFiles) {
    const tmp = `${entry.full}.thin-arm64`;
    try {
      execFileSync('lipo', ['-thin', 'arm64', entry.full, '-output', tmp], { stdio: 'pipe' });
    } catch {
      execFileSync('lipo', ['-extract', 'arm64', entry.full, '-output', tmp], { stdio: 'pipe' });
    }
    execFileSync('mv', [tmp, entry.full], { stdio: 'pipe' });
  }
  const post = scanMachOBinaries(rootDir);
  if (post.fatCount !== 0) {
    throw new Error(`Expected fatCount === 0 in ${rootDir}, got ${post.fatCount}`);
  }
  return post.machOCount;
}

const UPSTREAM_CUA_MACOS_APP_NAME = 'DSH Computer Use.app';
const PHYTORY_CUA_ICON_FILENAME = 'PhytoryComputerUse.icns';

function replacePlistStringValue(xml, key, value) {
  const pattern = new RegExp(`(<key>${key}<\\/key>\\s*<string>)([^<]*)(<\\/string>)`, 'i');
  if (pattern.test(xml)) {
    return xml.replace(pattern, `$1${value}$3`);
  }
  return xml.replace(/<\/dict>/i, `    <key>${key}</key>\n    <string>${value}</string>\n</dict>`);
}

function generatePhytoryIcnsFromPng(pngPath, outIcnsPath, { execFileSyncFn = execFileSync } = {}) {
  if (process.platform !== 'darwin' || !existsSync(pngPath)) return false;
  const workDir = mkdtempSync(join(tmpdir(), 'phytory-cua-icns-'));
  const iconsetDir = join(workDir, 'PhytoryComputerUse.iconset');
  try {
    mkdirSync(iconsetDir, { recursive: true });
    const sizes = [
      [16, 'icon_16x16.png'],
      [32, 'icon_16x16@2x.png'],
      [32, 'icon_32x32.png'],
      [64, 'icon_32x32@2x.png'],
      [128, 'icon_128x128.png'],
      [256, 'icon_128x128@2x.png'],
      [256, 'icon_256x256.png'],
      [512, 'icon_256x256@2x.png'],
      [512, 'icon_512x512.png'],
      [1024, 'icon_512x512@2x.png'],
    ];
    for (const [px, filename] of sizes) {
      execFileSyncFn('/usr/bin/sips', ['-z', String(px), String(px), pngPath, '--out', join(iconsetDir, filename)], {
        stdio: 'pipe',
      });
    }
    execFileSyncFn('/usr/bin/iconutil', ['-c', 'icns', iconsetDir, '-o', outIcnsPath], { stdio: 'pipe' });
    return existsSync(outIcnsPath);
  } catch {
    return false;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

/**
 * Rebrand the staged macOS CUA helper bundle from `DSH Computer Use.app` to
 * `Phytory Computer Use.app` (`org.phytory.computer-use`), stripping stale upstream
 * signature / notarization ticket files before `sign_macos_runtime.mjs` signs it.
 * Keeps `Contents/MacOS/dsh-cua-native` intact so `StandaloneApplication.validate()` passes.
 */
export function rebrandMacosCuaHelperBundle(
  dshStageDir,
  {
    target = `${process.platform}-${process.arch}`,
    iconPngPath = join(REPO_ROOT, 'packaging', 'icons', 'icon.png'),
    execFileSyncFn = execFileSync,
  } = {},
) {
  if (!String(target).startsWith('darwin-')) {
    return { rebranded: false, reason: 'non-darwin-target', appDir: null };
  }
  const binDir = join(
    resolve(dshStageDir),
    'node_modules',
    '@deepseek-ai',
    'dsh-cua-macos',
    'native',
    'bin',
    target,
  );
  const receiptPath = join(binDir, 'current.json');
  if (!existsSync(receiptPath)) {
    return { rebranded: false, reason: 'missing-receipt', appDir: null };
  }

  let bundleKey = '';
  try {
    const parsed = JSON.parse(readFileSync(receiptPath, 'utf8'));
    if (typeof parsed?.bundle === 'string' && /^[a-f0-9]{64}$/.test(parsed.bundle)) {
      bundleKey = parsed.bundle;
    }
  } catch {
    return { rebranded: false, reason: 'invalid-receipt', appDir: null };
  }
  if (!bundleKey) {
    return { rebranded: false, reason: 'invalid-receipt', appDir: null };
  }

  const generationDir = join(binDir, bundleKey);
  const upstreamAppDir = join(generationDir, UPSTREAM_CUA_MACOS_APP_NAME);
  const phytoryAppDir = join(generationDir, PHYTORY_CUA_MACOS_APP_NAME);

  if (existsSync(upstreamAppDir)) {
    if (existsSync(phytoryAppDir)) {
      rmSync(phytoryAppDir, { recursive: true, force: true });
    }
    renameSync(upstreamAppDir, phytoryAppDir);
  }
  if (!existsSync(phytoryAppDir)) {
    return { rebranded: false, reason: 'missing-app-bundle', appDir: null };
  }

  // Strip stale upstream signature & notarization ticket before Phytory re-signing
  rmSync(join(phytoryAppDir, 'Contents', '_CodeSignature'), { recursive: true, force: true });
  rmSync(join(phytoryAppDir, 'Contents', 'CodeResources'), { force: true });

  const resourcesDir = join(phytoryAppDir, 'Contents', 'Resources');
  mkdirSync(resourcesDir, { recursive: true });
  const iconTarget = join(resourcesDir, PHYTORY_CUA_ICON_FILENAME);
  const generatedIcon = generatePhytoryIcnsFromPng(iconPngPath, iconTarget, { execFileSyncFn });
  if (generatedIcon) {
    rmSync(join(resourcesDir, 'DSHComputerUse.icns'), { force: true });
  }

  const infoPlistPath = join(phytoryAppDir, 'Contents', 'Info.plist');
  if (existsSync(infoPlistPath)) {
    let plistXml = readFileSync(infoPlistPath, 'utf8');
    plistXml = replacePlistStringValue(plistXml, 'CFBundleIdentifier', PHYTORY_CUA_MACOS_BUNDLE_ID);
    plistXml = replacePlistStringValue(plistXml, 'CFBundleName', PHYTORY_CUA_MACOS_DISPLAY_NAME);
    plistXml = replacePlistStringValue(plistXml, 'CFBundleDisplayName', PHYTORY_CUA_MACOS_DISPLAY_NAME);
    if (generatedIcon) {
      plistXml = replacePlistStringValue(plistXml, 'CFBundleIconFile', PHYTORY_CUA_ICON_FILENAME);
    }
    writeFileSync(infoPlistPath, plistXml, 'utf8');
  }

  return {
    rebranded: true,
    appDir: phytoryAppDir,
    bundleId: PHYTORY_CUA_MACOS_BUNDLE_ID,
    displayName: PHYTORY_CUA_MACOS_DISPLAY_NAME,
    iconReplaced: generatedIcon,
  };
}

/** Copy runtime sources without depending on removed distribution configuration. */
export function stageDesktopSources({ repoRoot = REPO_ROOT, appStageDir = APP_STAGE_DIR } = {}) {
  const copyDir = (rel, filterFn = undefined) => {
    const src = join(repoRoot, rel);
    const dst = join(appStageDir, rel);
    if (!existsSync(src)) {
      throw new Error(`Missing required runtime directory: ${rel}`);
    }
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(src, dst, { recursive: true, filter: filterFn });
  };

  copyDir('apps/desktop/src');
  copyDir('apps/desktop/shell');
  // Stage apps/desktop production dependency (`ws`) at app-stage root node_modules
  // so electron-builder collector and Node ESM ancestor lookup both resolve it cleanly.
  const desktopWsSrc = join(repoRoot, 'apps', 'desktop', 'node_modules', 'ws');
  if (!existsSync(desktopWsSrc)) {
    throw new Error('apps/desktop/node_modules/ws missing; run npm --prefix apps/desktop ci first');
  }
  cpSync(desktopWsSrc, join(appStageDir, 'node_modules', 'ws'), { recursive: true });

  copyDir('packages/workbench-protocols/src');
  copyDir('workbench/dist');
  copyDir('workbench/assets');
  copyDir('workbench/dsh', (src) => shouldCopyDesktopAsset(src) && !src.endsWith('.test.mjs'));
  copyDir('vendor/thoughtdag', (src) => !src.endsWith('.git'));
  copyDir('pipeline', (src) => shouldCopyDesktopAsset(src) && !src.endsWith('_test.py'));
  copyDir('.dsh/skills', shouldCopyDesktopAsset);
  copyDir('packaging/icons');

  cpSync(join(repoRoot, 'apps', 'desktop', 'package.json'), join(appStageDir, 'apps', 'desktop', 'package.json'));
  cpSync(join(repoRoot, 'workbench', 'brand.json'), join(appStageDir, 'workbench', 'brand.json'));
  cpSync(join(repoRoot, 'workbench', 'package.json'), join(appStageDir, 'workbench', 'package.json'));
}

export async function ensureManagedRuntimes({
  target = `${process.platform}-${process.arch}`,
  runtimeDir = PY_RUNTIME_DIR,
  skipRuntimeAssembly = false,
  assemblePythonFn = assemblePythonRuntime,
  assembleFormaFn = assembleFormaRuntime,
  verifyFormaFn = resolveManagedFormaRuntime,
} = {}) {
  const pythonManifestPath = join(runtimeDir, 'python', 'runtime.json');
  const formaManifestPath = join(runtimeDir, 'forma', 'runtime.json');
  let pythonAssembled = false;
  let formaAssembled = false;

  if (!existsSync(pythonManifestPath)) {
    if (skipRuntimeAssembly) {
      throw new Error(
        `Pre-assembled Python runtime.json missing at ${pythonManifestPath} (--skip-runtime-assembly requires pre-assembled runtimes)`,
      );
    }
    await assemblePythonFn({ target, outDir: runtimeDir });
    pythonAssembled = true;
  }

  let needsFormaAssembly = !existsSync(formaManifestPath);
  if (!needsFormaAssembly && !skipRuntimeAssembly) {
    try {
      const existing = JSON.parse(readFileSync(formaManifestPath, 'utf8'));
      if (existing?.target && existing.target !== target) {
        needsFormaAssembly = true;
      }
    } catch {
      needsFormaAssembly = true;
    }
  }

  if (needsFormaAssembly) {
    if (skipRuntimeAssembly) {
      throw new Error(
        `Pre-assembled Forma runtime.json missing at ${formaManifestPath} (--skip-runtime-assembly requires pre-assembled runtimes)`,
      );
    }
    await assembleFormaFn({ target, outDir: runtimeDir });
    formaAssembled = true;
  }

  const verifiedForma = verifyFormaFn({
    runtimeDir,
    allowDevFallback: false,
    verifyChecksums: true,
    strict: true,
  });
  if (verifiedForma?.manifest?.target && verifiedForma.manifest.target !== target) {
    throw new Error(
      `Pre-assembled Forma runtime target mismatch: expected ${target}, found ${verifiedForma.manifest.target}`,
    );
  }

  return {
    runtimeDir,
    pythonManifestPath,
    formaManifestPath,
    pythonAssembled,
    formaAssembled,
    formaManifest: verifiedForma?.manifest ?? null,
  };
}

const DSH_STAGE_STAMP_FILENAME = '.phytory-dsh-stage.json';

export function computeDshLockfileHash(lockfilePath) {
  return createHash('sha256').update(readFileSync(lockfilePath)).digest('hex');
}

export function canReuseStagedDshRuntime(
  dshStageDir,
  { lockfilePath = join(REPO_ROOT, 'packaging', 'dsh-runtime', 'package-lock.json'), target = `${process.platform}-${process.arch}` } = {},
) {
  const stampPath = join(resolve(dshStageDir), DSH_STAGE_STAMP_FILENAME);
  const dshMarker = join(resolve(dshStageDir), 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
  if (!existsSync(stampPath) || !existsSync(dshMarker) || !existsSync(lockfilePath)) {
    return false;
  }
  try {
    const stamp = JSON.parse(readFileSync(stampPath, 'utf8'));
    return stamp?.target === target && stamp?.lockfileSha256 === computeDshLockfileHash(lockfilePath);
  } catch {
    return false;
  }
}

export async function prepareDesktopStaging({
  target = `${process.platform}-${process.arch}`,
  version = normalizeBuildVersion(process.env.PHYTORY_BUILD_VERSION || process.env.GITHUB_REF_NAME),
  unsigned = process.env.PHYTORY_UNSIGNED === '1',
  signpathEnabled = process.env.SIGNPATH_ENABLED === 'true',
  skipRuntimeAssembly = false,
  reuseDsh = false,
} = {}) {
  const isWin = target.startsWith('win32');
  const signingMode = isWin
    ? signpathEnabled
      ? 'win-signpath'
      : 'win-unsigned'
    : unsigned
      ? 'mac-adhoc'
      : 'mac-notarized';

  const workbenchBundle = join(REPO_ROOT, 'workbench', 'dist', 'workbench.mjs');
  if (!existsSync(workbenchBundle)) {
    throw new Error(`workbench/dist/workbench.mjs missing; run workbench build first`);
  }

  rmSync(APP_STAGE_DIR, { recursive: true, force: true });
  mkdirSync(APP_STAGE_DIR, { recursive: true });

  stageDesktopSources({ repoRoot: REPO_ROOT, appStageDir: APP_STAGE_DIR });

  const stagedRootPkg = {
    name: 'phytory-desktop',
    productName: 'Phytory',
    version,
    description: 'Local-first scientific research canvas and agent workbench.',
    author: 'Phytory Contributors',
    private: true,
    license: 'MIT',
    type: 'module',
    main: 'apps/desktop/src/main.mjs',
    dependencies: {
      ws: '^8.21.3',
    },
    phytorySigningMode: signingMode,
    phytoryBuildCommit: gitCommitSha(),
  };
  writeFileSync(join(APP_STAGE_DIR, 'package.json'), `${JSON.stringify(stagedRootPkg, null, 2)}\n`, 'utf8');

  // Stage locked @deepseek-ai/dsh runtime into .build/dsh-runtime (or reuse when --reuse-dsh matches lockfile & target)
  const dshLockfileSrc = join(REPO_ROOT, 'packaging', 'dsh-runtime', 'package-lock.json');
  const dshReused = Boolean(reuseDsh) && canReuseStagedDshRuntime(DSH_STAGE_DIR, { lockfilePath: dshLockfileSrc, target });
  if (!dshReused) {
    rmSync(DSH_STAGE_DIR, { recursive: true, force: true });
    mkdirSync(DSH_STAGE_DIR, { recursive: true });
    cpSync(join(REPO_ROOT, 'packaging', 'dsh-runtime', 'package.json'), join(DSH_STAGE_DIR, 'package.json'));
    cpSync(dshLockfileSrc, join(DSH_STAGE_DIR, 'package-lock.json'));
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    execFileSync(npmCmd, ['ci', '--omit=dev', '--no-audit', '--no-fund'], {
      cwd: DSH_STAGE_DIR,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });

    if (target === 'darwin-arm64') {
      pruneNonTargetNativeDirs(DSH_STAGE_DIR, target);
      rebrandMacosCuaHelperBundle(DSH_STAGE_DIR, { target });
      thinMachOInTree(DSH_STAGE_DIR);
    }

    writeFileSync(
      join(DSH_STAGE_DIR, DSH_STAGE_STAMP_FILENAME),
      `${JSON.stringify({ target, lockfileSha256: computeDshLockfileHash(dshLockfileSrc) }, null, 2)}\n`,
      'utf8',
    );
  } else if (target === 'darwin-arm64') {
    rebrandMacosCuaHelperBundle(DSH_STAGE_DIR, { target });
  }

  // Ensure read-only CPython 3.13 & Forma CLI runtimes exist and pass integrity checks
  await ensureManagedRuntimes({
    target,
    runtimeDir: PY_RUNTIME_DIR,
    skipRuntimeAssembly,
  });

  return {
    target,
    version,
    signingMode,
    dshReused,
    appStageDir: APP_STAGE_DIR,
    dshStageDir: DSH_STAGE_DIR,
    pyRuntimeDir: PY_RUNTIME_DIR,
    formaRuntimeDir: join(PY_RUNTIME_DIR, 'forma'),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opts = {};
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--target') opts.target = args[++i];
    else if (args[i] === '--version') opts.version = normalizeBuildVersion(args[++i]);
    else if (args[i] === '--skip-runtime-assembly') opts.skipRuntimeAssembly = true;
    else if (args[i] === '--reuse-dsh') opts.reuseDsh = true;
  }
  prepareDesktopStaging(opts)
    .then((res) => {
      console.log(
        `[prepare-desktop] staged version=${res.version} target=${res.target} signingMode=${res.signingMode} dshReused=${res.dshReused}`,
      );
    })
    .catch((err) => {
      console.error(`[prepare-desktop] failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
      process.exit(1);
    });
}
