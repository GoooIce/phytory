#!/usr/bin/env node
/**
 * Concurrent content-addressed macOS codesigning for bundled Python 3.13, Forma CLI, and dsh Mach-O binaries (ADR-0007, ADR-0021).
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  REPO_ROOT,
  scanMachOBinaries,
  setTreeReadOnly,
  setTreeWritable,
  walkTreeEntries,
} from './build_python_runtime.mjs';
import { rehashSingleRuntimeManifest } from './desktop_release_lib.mjs';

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

/**
 * Discover nested macOS `.app` bundles (directories ending in `.app` that contain
 * `Contents/Info.plist` or `Contents/MacOS`), sorted deepest-first so nested-in-nested
 * bundles are always signed inside-out.
 */
export function discoverNestedAppBundles(treeRoot) {
  const entries = walkTreeEntries(treeRoot);
  const bundles = [];
  for (const entry of entries) {
    if (entry.kind !== 'dir') continue;
    if (!basename(entry.full).endsWith('.app')) continue;
    if (
      existsSync(join(entry.full, 'Contents', 'Info.plist'))
      || existsSync(join(entry.full, 'Contents', 'MacOS'))
    ) {
      bundles.push({ full: entry.full, rel: entry.rel });
    }
  }
  bundles.sort((a, b) => {
    const depthDiff = b.rel.split('/').length - a.rel.split('/').length;
    return depthDiff !== 0 ? depthDiff : a.rel.localeCompare(b.rel);
  });
  return bundles;
}

function compareDeepestFirst(a, b) {
  const depthDiff = b.rel.split('/').length - a.rel.split('/').length;
  return depthDiff !== 0 ? depthDiff : a.rel.localeCompare(b.rel);
}

function compareBundleInnerMachO(bundleRel, a, b) {
  const prefix = `${bundleRel}/`;
  const subA = a.rel.startsWith(prefix) ? a.rel.slice(prefix.length) : a.rel;
  const subB = b.rel.startsWith(prefix) ? b.rel.slice(prefix.length) : b.rel;
  const aIsMacOS = subA.startsWith('Contents/MacOS/');
  const bIsMacOS = subB.startsWith('Contents/MacOS/');
  if (aIsMacOS !== bIsMacOS) return aIsMacOS ? 1 : -1;
  const depthDiff = subB.split('/').length - subA.split('/').length;
  return depthDiff !== 0 ? depthDiff : subA.localeCompare(subB);
}

function buildCodesignArgs({ targetPath, identity, identifier, entitlementsPath = null }) {
  const args = ['--force', '--sign', identity, '--options', 'runtime'];
  if (identity !== '-') {
    args.push('--timestamp');
  } else if (identifier) {
    args.push('--identifier', identifier);
  }
  if (entitlementsPath) {
    args.push('--entitlements', entitlementsPath);
  }
  args.push(targetPath);
  return args;
}

/**
 * Parse `CFBundleIdentifier` and `CFBundleExecutable` from a macOS `.app` bundle's
 * `Contents/Info.plist` XML so ad-hoc codesigning preserves the exact bundle identifier
 * required by macOS TCC (`AXIsProcessTrusted` / Screen Recording).
 */
export function readBundleInfoPlistMetadata(bundleDir) {
  const plistPath = join(bundleDir, 'Contents', 'Info.plist');
  if (!existsSync(plistPath)) {
    return { bundleId: null, executableName: null };
  }
  try {
    const xml = readFileSync(plistPath, 'utf8');
    const extract = (key) => {
      const match = new RegExp(`<key>${key}<\\/key>\\s*<string>([^<]+)<\\/string>`, 'i').exec(xml);
      return match ? match[1].trim() || null : null;
    };
    return {
      bundleId: extract('CFBundleIdentifier'),
      executableName: extract('CFBundleExecutable'),
    };
  } catch {
    return { bundleId: null, executableName: null };
  }
}

export function parseCodesignIdentifier(rawOutput) {
  if (typeof rawOutput !== 'string' || !rawOutput) return null;
  const match = /^Identifier=(.+)$/m.exec(rawOutput);
  return match ? match[1].trim() || null : null;
}

export async function verifyMacBundleCodesignIdentifier(
  bundlePath,
  { expectedBundleId = null, execFileFn = execFileAsync } = {},
) {
  const expected = expectedBundleId ?? readBundleInfoPlistMetadata(bundlePath).bundleId;
  if (!expected) {
    return { checked: false, expected: null, actual: null };
  }
  const out = await execFileFn('codesign', ['-dv', '--verbose=1', bundlePath]);
  const combined = `${out?.stdout ?? ''}\n${out?.stderr ?? ''}`;
  const actual = parseCodesignIdentifier(combined);
  if (actual !== expected) {
    throw new Error(
      `Bundle codesign Identifier mismatch for ${bundlePath}: expected CFBundleIdentifier="${expected}", got "${actual ?? 'missing'}"`,
    );
  }
  return { checked: true, expected, actual };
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
  let signedBundles = 0;

  for (const rawTree of trees) {
    const tree = resolve(rawTree);
    if (!existsSync(tree)) continue;
    const scan = scanMachOBinaries(tree);
    if (scan.fatCount !== 0) {
      throw new Error(`Fat Mach-O binary found before codesign in ${tree}: ${scan.fatFiles.map((f) => f.rel).join(', ')}`);
    }
    totalMachO += scan.machOCount;

    const nestedBundles = discoverNestedAppBundles(tree);
    const bundleMachOMap = new Map(nestedBundles.map((b) => [b.rel, []]));
    const standaloneMachO = [];
    for (const entry of scan.machOFiles) {
      // Assign each Mach-O to its deepest enclosing .app bundle (nestedBundles is sorted deepest-first)
      const enclosing = nestedBundles.find((b) => entry.rel.startsWith(`${b.rel}/`));
      if (enclosing) {
        bundleMachOMap.get(enclosing.rel).push(entry);
      } else {
        standaloneMachO.push(entry);
      }
    }

    const manifestPath = join(tree, 'runtime.json');
    const startedReadOnly =
      isPathReadOnly(tree) || (existsSync(manifestPath) && isPathReadOnly(manifestPath));
    if (startedReadOnly) {
      setTreeWritable(tree);
    }

    try {
      // 1. Sign standalone Mach-O binaries (deepest paths first so dylibs/so are signed before top-level executables)
      const sortedStandalone = [...standaloneMachO].sort(compareDeepestFirst);
      await mapLimit(sortedStandalone, concurrency, async (entry) => {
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

          const args = buildCodesignArgs({
            targetPath: entry.full,
            identity,
            identifier: `org.phytory.runtime.${contentHash.slice(0, 16)}`,
            entitlementsPath: needsPyEnt ? PYTHON_ENTITLEMENTS : null,
          });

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

      // 2. Sign nested .app bundles in strict inside-out order (deepest bundle first, inner Mach-Os before bundle)
      for (const bundle of nestedBundles) {
        const innerMachO = [...(bundleMachOMap.get(bundle.rel) || [])].sort((a, b) =>
          compareBundleInnerMachO(bundle.rel, a, b),
        );
        const bundleStartedReadOnly = !startedReadOnly && isPathReadOnly(bundle.full);
        const temporarilyUnlocked = [];
        if (bundleStartedReadOnly) {
          setTreeWritable(bundle.full);
        } else if (!startedReadOnly && process.platform !== 'win32') {
          const unlockIfReadOnly = (targetPath) => {
            if (!existsSync(targetPath)) return;
            const origMode = statSync(targetPath).mode & 0o777;
            if ((origMode & 0o200) === 0) {
              chmodSync(targetPath, origMode | 0o200);
              temporarilyUnlocked.push({ path: targetPath, origMode });
            }
          };
          for (const entry of innerMachO) {
            unlockIfReadOnly(entry.full);
          }
          unlockIfReadOnly(join(bundle.full, 'Contents', '_CodeSignature'));
          unlockIfReadOnly(join(bundle.full, 'Contents', '_CodeSignature', 'CodeResources'));
        }

        try {
          const { bundleId: plistBundleId, executableName } = readBundleInfoPlistMetadata(bundle.full);
          const bundleHash = createHash('sha256').update(bundle.rel).digest('hex').slice(0, 16);
          const effectiveBundleId = plistBundleId || `org.phytory.runtime.bundle.${bundleHash}`;
          const mainExecRel = executableName ? `${bundle.rel}/Contents/MacOS/${executableName}` : null;

          // Skip single-file cache copying for binaries inside .app bundles so bundle signing stays deterministic.
          // Preserve CFBundleIdentifier on the main executable and outer .app so macOS TCC matches AX/Screen grants.
          for (const entry of innerMachO) {
            const contentHash = createHash('sha256').update(readFileSync(entry.full)).digest('hex');
            const isMainExecutable = mainExecRel
              ? entry.rel === mainExecRel
              : entry.rel.startsWith(`${bundle.rel}/Contents/MacOS/`);
            const args = buildCodesignArgs({
              targetPath: entry.full,
              identity,
              identifier: isMainExecutable
                ? effectiveBundleId
                : `org.phytory.runtime.${contentHash.slice(0, 16)}`,
            });
            await execFileFn('codesign', args);
            signed += 1;
          }

          const bundleArgs = buildCodesignArgs({
            targetPath: bundle.full,
            identity,
            identifier: effectiveBundleId,
          });
          await execFileFn('codesign', bundleArgs);
          signedBundles += 1;
        } finally {
          if (bundleStartedReadOnly) {
            setTreeReadOnly(bundle.full);
          } else {
            for (let i = temporarilyUnlocked.length - 1; i >= 0; i -= 1) {
              const item = temporarilyUnlocked[i];
              if (!existsSync(item.path)) continue;
              try {
                chmodSync(item.path, item.origMode);
              } catch {
                /* best effort */
              }
            }
          }
        }
      }

      // 3. Verify standalone Mach-O files and nested .app bundles
      await mapLimit(sortedStandalone, concurrency, async (entry) => {
        await execFileFn('codesign', ['--verify', '--strict', entry.full]);
      });
      for (const bundle of nestedBundles) {
        await execFileFn('codesign', ['--verify', '--deep', '--strict', bundle.full]);
        const { bundleId: expectedBundleId } = readBundleInfoPlistMetadata(bundle.full);
        if (expectedBundleId) {
          await verifyMacBundleCodesignIdentifier(bundle.full, { expectedBundleId, execFileFn });
        }
      }

      rehashSingleRuntimeManifest(tree, { manageReadOnly: false });
    } finally {
      if (startedReadOnly) {
        setTreeReadOnly(tree);
      }
    }
  }

  return { skipped: false, totalMachO, signed, cacheHits, signedBundles };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const unsigned = process.env.PHYTORY_UNSIGNED === '1';
  const identity = unsigned ? '-' : process.env.MACOS_SIGN_IDENTITY || '-';
  signMacOSRuntimeTrees({ identity })
    .then((res) => {
      console.log(
        `[sign-macos-runtime] totalMachO=${res.totalMachO} signed=${res.signed} cacheHits=${res.cacheHits} signedBundles=${res.signedBundles}`,
      );
    })
    .catch((err) => {
      console.error(`[sign-macos-runtime] failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
      process.exit(1);
    });
}
