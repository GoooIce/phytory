#!/usr/bin/env node
/**
 * Concurrent content-addressed macOS codesigning for bundled Python 3.13, Forma CLI, and dsh Mach-O binaries (ADR-0007, ADR-0021).
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  REPO_ROOT,
  scanMachOBinaries,
  setTreeReadOnly,
  setTreeWritable,
  sha256File,
} from './build_python_runtime.mjs';

const execFileAsync = promisify(execFile);

const CACHE_DIR = join(REPO_ROOT, '.cache', 'macos-codesign');
const PYTHON_ENTITLEMENTS = join(REPO_ROOT, 'packaging', 'macos', 'python-entitlements.plist');

export const DEFAULT_MACOS_RUNTIME_TREES = Object.freeze([
  join(REPO_ROOT, '.build', 'runtime', 'python'),
  join(REPO_ROOT, '.build', 'runtime', 'forma'),
  join(REPO_ROOT, '.build', 'dsh-runtime'),
]);

async function mapLimit(items, concurrency, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

function isPythonMainBinary(relPath) {
  return relPath === 'bin/python3.13' || relPath.endsWith('/bin/python3.13');
}

function isPathReadOnly(targetPath) {
  if (process.platform === 'win32') return false;
  return (statSync(targetPath).mode & 0o200) === 0;
}

export async function signMacOSRuntimeTrees({
  trees = [...DEFAULT_MACOS_RUNTIME_TREES],
  identity = process.env.MACOS_SIGN_IDENTITY || '-',
  useCache = identity !== '-',
  concurrency = 8,
  cacheDir = CACHE_DIR,
  platform = process.platform,
  execFileFn = execFileAsync,
} = {}) {
  if (platform !== 'darwin') {
    return { skipped: true, reason: 'non-darwin host' };
  }

  const pyEntBytes = existsSync(PYTHON_ENTITLEMENTS) ? readFileSync(PYTHON_ENTITLEMENTS) : Buffer.alloc(0);
  const pyEntHash = createHash('sha256').update(pyEntBytes).digest('hex').slice(0, 12);
  const idHash = createHash('sha256').update(String(identity)).digest('hex').slice(0, 12);
  if (useCache) mkdirSync(cacheDir, { recursive: true });

  let signed = 0;
  let cacheHits = 0;
  let totalMachO = 0;

  for (const rawTree of trees) {
    const tree = resolve(rawTree);
    if (!existsSync(tree)) continue;
    const scan = scanMachOBinaries(tree);
    if (scan.fatCount !== 0) {
      throw new Error(`Fat Mach-O binary found before codesign in ${tree}: ${scan.fatFiles.map((f) => f.rel).join(', ')}`);
    }
    totalMachO += scan.machOCount;

    const manifestPath = join(tree, 'runtime.json');
    const startedReadOnly =
      isPathReadOnly(tree) || (existsSync(manifestPath) && isPathReadOnly(manifestPath));
    if (startedReadOnly) {
      setTreeWritable(tree);
    }

    try {
      // Sign deeper paths first so dylibs/so files are signed before top-level executables
      const sorted = [...scan.machOFiles].sort((a, b) => b.rel.split('/').length - a.rel.split('/').length);
      await mapLimit(sorted, concurrency, async (entry) => {
        const needsPyEnt = isPythonMainBinary(entry.rel);
        const origMode = statSync(entry.full).mode & 0o777;
        const entryWasReadOnly = !startedReadOnly && process.platform !== 'win32' && (origMode & 0o200) === 0;
        if (entryWasReadOnly) {
          chmodSync(entry.full, origMode | 0o200);
        }

        try {
          const rawBytes = readFileSync(entry.full);
          const contentHash = createHash('sha256').update(rawBytes).digest('hex');
          const cacheKey = `${contentHash}-${idHash}-${needsPyEnt ? pyEntHash : 'none'}`;
          const cachedPath = join(cacheDir, cacheKey);

          if (useCache && existsSync(cachedPath)) {
            const mode = statSync(entry.full).mode & 0o777;
            copyFileSync(cachedPath, entry.full);
            try {
              chmodSync(entry.full, mode);
            } catch {
              /* best effort */
            }
            cacheHits += 1;
            return;
          }

          const args = ['--force', '--sign', identity, '--options', 'runtime'];
          if (identity !== '-') {
            args.push('--timestamp');
          } else {
            args.push('--identifier', `org.phytory.runtime.${contentHash.slice(0, 16)}`);
          }
          if (needsPyEnt) {
            args.push('--entitlements', PYTHON_ENTITLEMENTS);
          }
          args.push(entry.full);

          await execFileFn('codesign', args);
          if (useCache) {
            writeFileSync(cachedPath, readFileSync(entry.full));
          }
          signed += 1;
        } finally {
          if (entryWasReadOnly) {
            try {
              chmodSync(entry.full, origMode);
            } catch {
              /* best effort */
            }
          }
        }
      });

      await mapLimit(sorted, concurrency, async (entry) => {
        await execFileFn('codesign', ['--verify', '--strict', entry.full]);
      });

      if (existsSync(manifestPath)) {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        if (manifest.files && typeof manifest.files === 'object') {
          for (const rel of Object.keys(manifest.files)) {
            const targetFile = resolve(tree, rel);
            if (existsSync(targetFile) && statSync(targetFile).isFile()) {
              manifest.files[rel] = sha256File(targetFile);
            }
          }
          manifest.codesignedAt = new Date().toISOString();
          writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
        }
      }
    } finally {
      if (startedReadOnly) {
        setTreeReadOnly(tree);
      }
    }
  }

  return { skipped: false, totalMachO, signed, cacheHits };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const unsigned = process.env.PHYTORY_UNSIGNED === '1';
  const identity = unsigned ? '-' : process.env.MACOS_SIGN_IDENTITY || '-';
  signMacOSRuntimeTrees({ identity })
    .then((res) => {
      console.log(`[sign-macos-runtime] totalMachO=${res.totalMachO} signed=${res.signed} cacheHits=${res.cacheHits}`);
    })
    .catch((err) => {
      console.error(`[sign-macos-runtime] failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
      process.exit(1);
    });
}
