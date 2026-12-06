#!/usr/bin/env node
/**
 * Stages clean app bundle tree (.build/app-stage), @deepseek-ai/dsh production runtime
 * (.build/dsh-runtime), and verifies read-only CPython 3.13.x & Forma CLI runtimes (.build/runtime).
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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

export async function prepareDesktopStaging({
  target = `${process.platform}-${process.arch}`,
  version = normalizeBuildVersion(process.env.PHYTORY_BUILD_VERSION || process.env.GITHUB_REF_NAME),
  unsigned = process.env.PHYTORY_UNSIGNED === '1',
  signpathEnabled = process.env.SIGNPATH_ENABLED === 'true',
  skipRuntimeAssembly = false,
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
    description: 'Local-first scientific research canvas and agent workbench with pluggable domain packs.',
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

  // Stage locked @deepseek-ai/dsh runtime into .build/dsh-runtime
  rmSync(DSH_STAGE_DIR, { recursive: true, force: true });
  mkdirSync(DSH_STAGE_DIR, { recursive: true });
  cpSync(join(REPO_ROOT, 'packaging', 'dsh-runtime', 'package.json'), join(DSH_STAGE_DIR, 'package.json'));
  cpSync(join(REPO_ROOT, 'packaging', 'dsh-runtime', 'package-lock.json'), join(DSH_STAGE_DIR, 'package-lock.json'));
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(npmCmd, ['ci', '--omit=dev', '--no-audit', '--no-fund'], {
    cwd: DSH_STAGE_DIR,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });

  if (target === 'darwin-arm64') {
    thinMachOInTree(DSH_STAGE_DIR);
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
  }
  prepareDesktopStaging(opts)
    .then((res) => {
      console.log(`[prepare-desktop] staged version=${res.version} target=${res.target} signingMode=${res.signingMode}`);
    })
    .catch((err) => {
      console.error(`[prepare-desktop] failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
      process.exit(1);
    });
}
