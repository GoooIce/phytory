#!/usr/bin/env node
/**
 * Cross-platform builder for Phytory's single read-only CPython 3.13.x runtime (#331 D4 / ADR-0007).
 *
 * Downloads & verifies Astral python-build-standalone, installs hash-locked wheels via `uv`,
 * performs L1 safe pruning + `.dist-info/RECORD` hygiene, thins universal2/fat Mach-O binaries
 * on macOS arm64 (`fatCount === 0`), and emits `runtime.json` with SHA-256 integrity checksums.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, '..');
export const DEFAULT_STANDALONE_MANIFEST = join(
  REPO_ROOT,
  'packaging',
  'python-runtime',
  'python-standalone.json',
);

export const MACH_O_MAGICS = new Set([
  'cafebabe',
  'cafebabf',
  'cefaedfe',
  'cffaedfe',
  'feedface',
  'feedfacf',
  'bebafeca',
  'bfbafeca',
]);
export const THIN_MACH_O_MAGICS = new Set([
  'cefaedfe',
  'cffaedfe',
  'feedface',
  'feedfacf',
]);

const L1_SITE_PRUNE_EXTS = new Set([
  '.h',
  '.hpp',
  '.pxd',
  '.pxi',
  '.c',
  '.cpp',
  '.cmake',
  '.a',
  '.pyi',
  '.pyc',
  '.pyo',
]);

const MACOS_AUXILIARY_BIN_PREFIXES = [
  'idle3',
  'pydoc3',
  'python3-config',
  'python3.13-config',
  '2to3',
  'pip',
  'wheel',
];

export function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

export function detectMachOMagic(filePath) {
  const fd = openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(4);
    const readBytes = readSync(fd, buf, 0, 4, 0);
    if (readBytes < 4) return { isMachO: false, isThin: false, magic: '' };
    const magic = buf.toString('hex');
    if (!MACH_O_MAGICS.has(magic)) return { isMachO: false, isThin: false, magic };
    return { isMachO: true, isThin: THIN_MACH_O_MAGICS.has(magic), magic };
  } finally {
    closeSync(fd);
  }
}

export function walkTreeEntries(root) {
  const entries = [];
  function visit(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = relative(root, full).split(sep).join('/');
      if (entry.isSymbolicLink()) {
        entries.push({ full, rel, kind: 'symlink', size: 0 });
      } else if (entry.isDirectory()) {
        entries.push({ full, rel, kind: 'dir', size: 0 });
        visit(full);
      } else if (entry.isFile()) {
        entries.push({ full, rel, kind: 'file', size: statSync(full).size });
      }
    }
  }
  if (existsSync(root)) visit(root);
  return entries;
}

export function findPycArtifacts(root) {
  return walkTreeEntries(root).filter(
    (entry) =>
      entry.rel.split('/').includes('__pycache__') ||
      entry.rel.endsWith('.pyc') ||
      entry.rel.endsWith('.pyo'),
  );
}

export function setTreeWritable(root) {
  if (!existsSync(root)) return;
  if (process.platform !== 'win32') {
    try {
      chmodSync(root, 0o755);
    } catch { /* best effort */ }
  }
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      setTreeWritable(full);
    } else if (entry.isFile()) {
      try {
        const mode = statSync(full).mode & 0o777;
        chmodSync(full, mode | 0o200);
      } catch { /* best effort */ }
    }
  }
}

export function setTreeReadOnly(root) {
  if (!existsSync(root)) return;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      setTreeReadOnly(full);
    } else if (entry.isFile()) {
      const mode = statSync(full).mode & 0o777;
      chmodSync(full, mode & ~0o222);
    }
  }
  if (process.platform !== 'win32') {
    const dirMode = statSync(root).mode & 0o777;
    chmodSync(root, dirMode & ~0o222);
  }
}

export function rewriteDistInfoRecord(recordText, entryExistsFn) {
  const lines = String(recordText || '').split(/\r?\n/);
  const kept = lines.filter((line) => {
    const trimmed = line.trim();
    if (!trimmed) return false;
    const firstCol = trimmed.split(',')[0];
    if (!firstCol) return true;
    const normalized = firstCol.split('\\').join('/');
    if (normalized.includes('__pycache__') || normalized.endsWith('.pyc') || normalized.endsWith('.pyo')) {
      return false;
    }
    return entryExistsFn(firstCol);
  });
  return kept.length > 0 ? `${kept.join('\n')}\n` : '';
}

export function planL1Prune({ pyRoot, sitePackagesRel, target }) {
  const sitePackages = resolve(pyRoot, sitePackagesRel);
  const dirsToRemove = [];
  const filesToRemove = [];

  function walk(dir, inSitePackages) {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        if (target === 'darwin-arm64' && dir === join(pyRoot, 'bin')) {
          if (MACOS_AUXILIARY_BIN_PREFIXES.some((prefix) => entry.name.startsWith(prefix))) {
            filesToRemove.push(full);
          }
        }
        continue;
      }
      if (entry.isDirectory()) {
        if (entry.name === '__pycache__' || (inSitePackages && entry.name === 'tests')) {
          dirsToRemove.push(full);
          continue;
        }
        if (target === 'darwin-arm64') {
          const rel = relative(pyRoot, full).split(sep).join('/');
          if (rel === 'lib/pkgconfig' || rel === 'share/man') {
            dirsToRemove.push(full);
            continue;
          }
        }
        walk(full, inSitePackages || resolve(full) === sitePackages);
      } else if (entry.isFile()) {
        const ext = extname(entry.name);
        if (inSitePackages && L1_SITE_PRUNE_EXTS.has(ext)) {
          filesToRemove.push(full);
        } else if (!inSitePackages && (ext === '.pyc' || ext === '.pyo')) {
          filesToRemove.push(full);
        } else if (
          target === 'darwin-arm64' &&
          dir === join(pyRoot, 'bin') &&
          MACOS_AUXILIARY_BIN_PREFIXES.some((prefix) => entry.name.startsWith(prefix))
        ) {
          filesToRemove.push(full);
        }
      }
    }
  }

  walk(pyRoot, false);
  return { dirsToRemove, filesToRemove, sitePackages };
}

export function applyL1Prune({ pyRoot, sitePackagesRel, target }) {
  const plan = planL1Prune({ pyRoot, sitePackagesRel, target });
  for (const dir of plan.dirsToRemove) {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const file of plan.filesToRemove) {
    rmSync(file, { force: true });
  }

  let rewrittenRecords = 0;
  if (existsSync(plan.sitePackages)) {
    for (const entry of readdirSync(plan.sitePackages, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.endsWith('.dist-info')) continue;
      const recordPath = join(plan.sitePackages, entry.name, 'RECORD');
      if (!existsSync(recordPath)) continue;
      const nextContent = rewriteDistInfoRecord(
        readFileSync(recordPath, 'utf8'),
        (relCol) => existsSync(resolve(plan.sitePackages, relCol)),
      );
      writeFileSync(recordPath, nextContent, 'utf8');
      rewrittenRecords += 1;
    }
  }

  return {
    removedDirs: plan.dirsToRemove.length,
    removedFiles: plan.filesToRemove.length,
    rewrittenRecords,
  };
}

export function scanMachOBinaries(pyRoot) {
  const entries = walkTreeEntries(pyRoot);
  const machO = [];
  const fat = [];
  for (const entry of entries) {
    if (entry.kind !== 'file' || entry.size < 4) continue;
    const probe = detectMachOMagic(entry.full);
    if (!probe.isMachO) continue;
    machO.push({ ...entry, ...probe });
    if (!probe.isThin) fat.push({ ...entry, ...probe });
  }
  return {
    machOCount: machO.length,
    fatCount: fat.length,
    fatFiles: fat,
    machOFiles: machO,
  };
}

function thinMacOSFatBinaries(pyRoot) {
  const initial = scanMachOBinaries(pyRoot);
  let thinnedCount = 0;
  for (const entry of initial.fatFiles) {
    const tmpOut = `${entry.full}.thin-arm64`;
    const mode = statSync(entry.full).mode & 0o777;
    try {
      execFileSync('lipo', ['-thin', 'arm64', entry.full, '-output', tmpOut], {
        stdio: 'pipe',
      });
    } catch {
      // Single-arch binary wrapped in a fat header (e.g., scipy libgcc_s)
      const archs = execFileSync('lipo', ['-archs', entry.full], { encoding: 'utf8' }).trim();
      if (!archs.split(/\s+/).includes('arm64')) {
        throw new Error(`Mach-O fat binary missing arm64 slice: ${entry.rel} (${archs})`);
      }
      execFileSync('lipo', ['-extract', 'arm64', entry.full, '-output', tmpOut], {
        stdio: 'pipe',
      });
    }
    chmodSync(tmpOut, mode);
    renameSync(tmpOut, entry.full);
    thinnedCount += 1;
  }

  const verified = scanMachOBinaries(pyRoot);
  if (verified.fatCount !== 0) {
    throw new Error(
      `Expected fatCount === 0 after lipo thinning, found ${verified.fatCount}: ${verified.fatFiles.map((f) => f.rel).join(', ')}`,
    );
  }
  return { thinnedCount, machOCount: verified.machOCount, fatCount: verified.fatCount };
}

export function buildRuntimeManifest({
  pyRoot,
  target,
  standaloneTag,
  pythonMinor,
  pythonVersion,
  executable,
  coreIntegrityFiles = [],
  machOCount = 0,
  fatCount = 0,
  symlinks = [],
  lockSha256,
}) {
  const files = {};
  for (const rel of [executable, ...coreIntegrityFiles]) {
    const normalized = rel.split('\\').join('/');
    if (files[normalized]) continue;
    const abs = resolve(pyRoot, normalized);
    if (existsSync(abs) && statSync(abs).isFile()) {
      files[normalized] = sha256File(abs);
    }
  }
  if (!files[executable.split('\\').join('/')]) {
    throw new Error(`Executable missing when generating runtime.json: ${executable}`);
  }
  return {
    schemaVersion: 1,
    target,
    standaloneTag,
    pythonMinor,
    pythonVersion,
    executable,
    noPyarrow: true,
    machOCount,
    fatCount,
    symlinks,
    lockSha256,
    builtAt: new Date().toISOString(),
    files,
  };
}

async function downloadFileVerified(url, destPath, expectedSha256) {
  if (existsSync(destPath)) {
    const actual = sha256File(destPath);
    if (actual === expectedSha256) {
      return { cached: true, sha256: actual };
    }
    rmSync(destPath, { force: true });
  }
  mkdirSync(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.part`;
  rmSync(tmpPath, { force: true });

  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download ${url}: HTTP ${response.status} ${response.statusText}`);
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(tmpPath));
  const actual = sha256File(tmpPath);
  if (actual !== expectedSha256) {
    rmSync(tmpPath, { force: true });
    throw new Error(`SHA-256 mismatch for ${url}: expected ${expectedSha256}, got ${actual}`);
  }
  renameSync(tmpPath, destPath);
  return { cached: false, sha256: actual };
}

export async function assemblePythonRuntime({
  target = `${process.platform}-${process.arch}`,
  outDir = join(REPO_ROOT, '.build', 'runtime'),
  cacheDir = join(REPO_ROOT, '.cache', 'python-runtime'),
  standaloneManifestPath = DEFAULT_STANDALONE_MANIFEST,
} = {}) {
  const standaloneManifest = JSON.parse(readFileSync(standaloneManifestPath, 'utf8'));
  const targetSpec = standaloneManifest.targets?.[target];
  if (!targetSpec) {
    throw new Error(`Unsupported python runtime target: ${target}`);
  }

  const lockPath = join(
    dirname(standaloneManifestPath),
    `requirements-${target}.lock`,
  );
  if (!existsSync(lockPath)) {
    throw new Error(`Locked wheel manifest missing: ${lockPath}`);
  }
  const lockRaw = readFileSync(lockPath, 'utf8');
  if (/\bpyarrow==/i.test(lockRaw) || /\bpytest==/i.test(lockRaw)) {
    throw new Error(`Forbidden package (pyarrow/pytest) found in ${lockPath}`);
  }

  const resolvedOutDir = resolve(outDir);
  const resolvedCacheDir = resolve(cacheDir);
  const pyRoot = join(resolvedOutDir, 'python');
  const stageDir = join(resolvedOutDir, '.python-stage');

  const archiveFilename = decodeURIComponent(new URL(targetSpec.url).pathname.split('/').pop());
  const cachedArchive = join(resolvedCacheDir, archiveFilename);
  const dl = await downloadFileVerified(targetSpec.url, cachedArchive, targetSpec.sha256);

  if (existsSync(pyRoot)) {
    setTreeWritable(pyRoot);
    rmSync(pyRoot, { recursive: true, force: true });
  }
  if (existsSync(stageDir)) {
    setTreeWritable(stageDir);
    rmSync(stageDir, { recursive: true, force: true });
  }
  mkdirSync(stageDir, { recursive: true });

  // Extract in staging dir with relative archive filename if possible to avoid Windows `C:` colon tar quirk
  const archiveRel = relative(stageDir, cachedArchive);
  execFileSync('tar', ['-xzf', archiveRel], { cwd: stageDir, stdio: 'inherit' });
  const extractedPython = join(stageDir, 'python');
  if (!existsSync(extractedPython)) {
    throw new Error(`Expected extracted python/ directory in ${stageDir}`);
  }
  renameSync(extractedPython, pyRoot);
  rmSync(stageDir, { recursive: true, force: true });

  const pyBin = resolve(pyRoot, targetSpec.executable);
  if (!existsSync(pyBin)) {
    throw new Error(`Python executable missing after extraction: ${pyBin}`);
  }

  execFileSync(
    'uv',
    [
      'pip',
      'install',
      '--python',
      pyBin,
      '--require-hashes',
      '--no-deps',
      '--only-binary',
      ':all:',
      '--break-system-packages',
      '-r',
      lockPath,
    ],
    { stdio: 'inherit' },
  );

  const pruneStats = applyL1Prune({
    pyRoot,
    sitePackagesRel: targetSpec.sitePackages,
    target,
  });

  const allEntriesPostPrune = walkTreeEntries(pyRoot);
  if (allEntriesPostPrune.some((e) => e.rel.endsWith('pyvenv.cfg'))) {
    throw new Error('Unexpected pyvenv.cfg found in standalone runtime');
  }
  const symlinks = allEntriesPostPrune
    .filter((e) => e.kind === 'symlink')
    .map((e) => e.rel)
    .sort();
  if (target === 'darwin-arm64') {
    const expected = [...(targetSpec.symlinks || [])].sort();
    if (JSON.stringify(symlinks) !== JSON.stringify(expected)) {
      throw new Error(`Unexpected macOS symlinks: expected ${JSON.stringify(expected)}, got ${JSON.stringify(symlinks)}`);
    }
  }

  let machOStats = { thinnedCount: 0, machOCount: 0, fatCount: 0 };
  if (target === 'darwin-arm64') {
    machOStats = thinMacOSFatBinaries(pyRoot);
  }

  const pycLeftovers = findPycArtifacts(pyRoot);
  if (pycLeftovers.length > 0) {
    throw new Error(`Found leftover .pyc/__pycache__ entries after L1 prune: ${pycLeftovers.length}`);
  }

  const manifest = buildRuntimeManifest({
    pyRoot,
    target,
    standaloneTag: standaloneManifest.tag,
    pythonMinor: standaloneManifest.pythonMinor,
    pythonVersion: standaloneManifest.pythonVersion,
    executable: targetSpec.executable,
    coreIntegrityFiles: targetSpec.coreIntegrityFiles || [],
    machOCount: machOStats.machOCount,
    fatCount: machOStats.fatCount,
    symlinks,
    lockSha256: sha256File(lockPath),
  });
  writeFileSync(join(pyRoot, 'runtime.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  return {
    ok: true,
    target,
    pyRoot,
    archiveCached: dl.cached,
    pruneStats,
    machOStats,
    manifest,
  };
}

function parseCliArgs(argv) {
  const opts = {
    target: `${process.platform}-${process.arch}`,
    outDir: join(REPO_ROOT, '.build', 'runtime'),
    cacheDir: join(REPO_ROOT, '.cache', 'python-runtime'),
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target') opts.target = argv[++i];
    else if (arg === '--out-dir') opts.outDir = resolve(argv[++i]);
    else if (arg === '--cache-dir') opts.cacheDir = resolve(argv[++i]);
    else if (arg === '--json') opts.json = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseCliArgs(process.argv.slice(2));
  assemblePythonRuntime(opts)
    .then((result) => {
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(
          `[python-runtime] assembled target=${result.target} pyRoot=${result.pyRoot} machO=${result.machOStats.machOCount} fat=${result.machOStats.fatCount} symlinks=${result.manifest.symlinks.length}`,
        );
      }
    })
    .catch((err) => {
      console.error(`[python-runtime] failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
      process.exit(1);
    });
}
