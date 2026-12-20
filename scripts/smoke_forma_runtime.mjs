#!/usr/bin/env node
/**
 * Standalone read-only Forma CLI Base Managed Runtime smoke verifier (ADR-0021).
 *
 * Verifies `runtime/forma/runtime.json` SHA-256 integrity, single-binary invariant (zero
 * `forma-mcp`, zero symlinks, `LICENSE` present, macOS arm64 thin Mach-O `fatCount === 0`),
 * locks the runtime directory read-only, runs real `forma --version` and `forma eval`
 * exporting `.glb` and `.png` into a temp directory, validates binary `glTF` / PNG magic
 * headers, and asserts zero writes into the read-only runtime directory.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveManagedFormaRuntime } from '../apps/desktop/src/forma-runtime.mjs';
import {
  REPO_ROOT,
  verifyAssembledFormaRuntime,
} from './build_forma_runtime.mjs';
import {
  setTreeReadOnly,
  setTreeWritable,
  sha256File,
  walkTreeEntries,
} from './build_python_runtime.mjs';

export const SMOKE_FORMA_SCRIPT = 'cube = box(1, 1, 1)\n';
export const GLB_MAGIC = Buffer.from('glTF', 'ascii');
export const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function validateGlbFile(filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`Expected GLB output missing: ${filePath}`);
  }
  const buf = readFileSync(filePath);
  if (buf.length < 12) {
    throw new Error(`GLB output too small (${buf.length} bytes): ${filePath}`);
  }
  if (!buf.subarray(0, 4).equals(GLB_MAGIC)) {
    throw new Error(`Invalid GLB glTF magic header: 0x${buf.subarray(0, 4).toString('hex')}`);
  }
  const gltfVersion = buf.readUInt32LE(4);
  if (gltfVersion !== 2) {
    throw new Error(`Unexpected GLB glTF version ${gltfVersion} (expected 2)`);
  }
  return buf.length;
}

export function validatePngFile(filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`Expected PNG output missing: ${filePath}`);
  }
  const buf = readFileSync(filePath);
  if (buf.length < PNG_MAGIC.length) {
    throw new Error(`PNG output too small (${buf.length} bytes): ${filePath}`);
  }
  if (!buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    throw new Error(`Invalid PNG magic header: 0x${buf.subarray(0, PNG_MAGIC.length).toString('hex')}`);
  }
  return buf.length;
}

function snapshotRuntimeTree(rootDir) {
  return walkTreeEntries(rootDir)
    .sort((a, b) => a.rel.localeCompare(b.rel))
    .map((entry) => ({
      rel: entry.rel,
      kind: entry.kind,
      size: entry.size,
      sha256: entry.kind === 'file' ? sha256File(entry.full) : null,
    }));
}

function buildMinimalSmokeEnv() {
  if (process.platform === 'win32') {
    const sysRoot = process.env.SYSTEMROOT || 'C:\\Windows';
    return {
      SYSTEMROOT: sysRoot,
      COMSPEC: process.env.COMSPEC || `${sysRoot}\\System32\\cmd.exe`,
      TEMP: process.env.TEMP || tmpdir(),
      TMP: process.env.TMP || tmpdir(),
      PATH: `${sysRoot}\\System32;${sysRoot}`,
    };
  }
  return {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    TMPDIR: tmpdir(),
  };
}

export function runFormaRuntimeSmoke({
  runtimeDir = join(REPO_ROOT, '.build', 'runtime'),
  restoreWritable = false,
  execFileSyncFn = execFileSync,
} = {}) {
  const resolvedRuntimeDir = resolve(runtimeDir);
  const resolved = resolveManagedFormaRuntime({
    runtimeDir: resolvedRuntimeDir,
    allowDevFallback: false,
    verifyChecksums: true,
    strict: true,
  });

  const machOStats = verifyAssembledFormaRuntime({
    formaRoot: resolved.runtimeRoot,
    target: resolved.manifest.target,
    executable: resolved.manifest.executable,
    coreIntegrityFiles: Object.keys(resolved.manifest.files),
  });

  const preSnapshot = snapshotRuntimeTree(resolved.runtimeRoot);
  const workTmpDir = mkdtempSync(join(tmpdir(), 'phytory-forma-smoke-'));

  setTreeReadOnly(resolved.runtimeRoot);
  try {
    const cleanEnv = buildMinimalSmokeEnv();
    const versionOut = String(
      execFileSyncFn(resolved.executable, ['--version'], {
        cwd: workTmpDir,
        env: cleanEnv,
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
      }),
    ).trim();
    if (resolved.version && !versionOut.includes(resolved.version)) {
      throw new Error(`Forma --version output "${versionOut}" does not match expected version ${resolved.version}`);
    }

    const glbPath = join(workTmpDir, 'smoke.glb');
    const pngPath = join(workTmpDir, 'smoke.png');
    const evalStdout = String(
      execFileSyncFn(
        resolved.executable,
        ['eval', '--out', glbPath, '--render', pngPath, '--size', '128', '--json', '-'],
        {
          cwd: workTmpDir,
          env: cleanEnv,
          input: SMOKE_FORMA_SCRIPT,
          encoding: 'utf8',
          maxBuffer: 8 * 1024 * 1024,
        },
      ),
    ).trim();

    let evalReport = null;
    if (evalStdout) {
      evalReport = JSON.parse(evalStdout);
      if (evalReport.ok !== true) {
        throw new Error(`Forma eval reported ok=${String(evalReport.ok)}: ${evalStdout}`);
      }
    }

    const glbBytes = validateGlbFile(glbPath);
    const pngBytes = validatePngFile(pngPath);

    const postSnapshot = snapshotRuntimeTree(resolved.runtimeRoot);
    if (JSON.stringify(postSnapshot) !== JSON.stringify(preSnapshot)) {
      throw new Error('Forma smoke run mutated the read-only runtime directory (zero-write invariant violated)');
    }

    return {
      ok: true,
      executable: resolved.executable,
      runtimeRoot: resolved.runtimeRoot,
      target: resolved.manifest.target,
      version: resolved.version,
      commit: resolved.commit,
      cliVersionOutput: versionOut,
      evalReport,
      glbBytes,
      pngBytes,
      machOCount: machOStats.machOCount,
      fatCount: machOStats.fatCount,
      zeroWrites: true,
    };
  } finally {
    rmSync(workTmpDir, { recursive: true, force: true });
    if (restoreWritable) {
      setTreeWritable(resolved.runtimeRoot);
    }
  }
}

function parseCliArgs(argv) {
  const opts = {
    runtimeDir: join(REPO_ROOT, '.build', 'runtime'),
    restoreWritable: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--runtime-dir') opts.runtimeDir = resolve(argv[++i]);
    else if (arg === '--restore-writable') opts.restoreWritable = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const result = runFormaRuntimeSmoke(opts);
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(`[forma-runtime-smoke] failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
    process.exit(1);
  }
}
