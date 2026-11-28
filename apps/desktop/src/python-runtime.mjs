/**
 * ADR 0040 single read-only CPython 3.13.x validation, managed subprocess spawning,
 * secret stripping, BLAS thread capping, and async Rscript discovery.
 */
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { DESKTOP_PYTHON_MINOR } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';

const execFileAsync = promisify(execFile);

const SECRET_ENV_EXACT = new Set([
  'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
]);
const SECRET_ENV_PATTERN = /(?:_API_KEY|_SECRET(?:_KEY)?|_ACCESS_TOKEN|_AUTH_TOKEN|_TOKEN)$/i;

export function isSecretEnvVariable(name) {
  return SECRET_ENV_EXACT.has(name) || SECRET_ENV_PATTERN.test(name);
}

/**
 * Strip model/provider secrets, enforce non-writing Python bytecode, and cap BLAS threads.
 */
export function buildManagedPythonEnv({
  baseEnv = process.env,
  extraEnv = {},
  rscriptPath = null,
} = {}) {
  const clean = {};
  for (const [key, val] of Object.entries(baseEnv)) {
    if (val === undefined || isSecretEnvVariable(key)) continue;
    clean[key] = String(val);
  }
  for (const [key, val] of Object.entries(extraEnv)) {
    if (isSecretEnvVariable(key)) continue;
    if (val === undefined) delete clean[key];
    else clean[key] = String(val);
  }
  clean.PYTHONDONTWRITEBYTECODE = '1';
  clean.OMP_NUM_THREADS = '2';
  clean.OPENBLAS_NUM_THREADS = '2';
  clean.MKL_NUM_THREADS = '2';
  clean.VECLIB_MAXIMUM_THREADS = '2';
  clean.NUMEXPR_NUM_THREADS = '2';
  if (typeof rscriptPath === 'string' && rscriptPath.trim()) {
    clean.PHYTORY_RSCRIPT_BIN = rscriptPath.trim();
  }
  return clean;
}

function sha256FileSync(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

/**
 * Resolve & validate bundled read-only CPython 3.13.x runtime (`runtime.json`),
 * with clean dev fallback (`PHYTORY_PYTHON_BIN` or `.venv/bin/python`) when unpackaged.
 */
export function resolveManagedPythonRuntime({
  runtimeDir,
  repoRoot,
  env = process.env,
  allowDevFallback = true,
  verifyChecksums = false,
} = {}) {
  const pyDir = runtimeDir ? join(resolve(runtimeDir), 'python') : null;
  const manifestPath = pyDir ? join(pyDir, 'runtime.json') : null;

  if (manifestPath && existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (manifest.pythonMinor !== DESKTOP_PYTHON_MINOR) {
      throw new Error(
        `Managed Python runtimeMinor mismatch: expected ${DESKTOP_PYTHON_MINOR}, got ${String(manifest.pythonMinor)}`,
      );
    }
    if (typeof manifest.executable !== 'string' || !manifest.executable.trim()) {
      throw new Error('runtime.json missing executable relative path');
    }
    const exePath = resolve(pyDir, manifest.executable);
    if (!exePath.startsWith(resolve(pyDir) + sep) && exePath !== resolve(pyDir)) {
      throw new Error(`runtime.json executable escapes runtime root: ${manifest.executable}`);
    }
    if (!existsSync(exePath)) {
      throw new Error(`Managed Python executable missing: ${exePath}`);
    }
    if (verifyChecksums && manifest.files && typeof manifest.files === 'object') {
      for (const [relFile, expectedSha] of Object.entries(manifest.files)) {
        const target = resolve(pyDir, relFile);
        if (!target.startsWith(resolve(pyDir) + sep) || !existsSync(target)) {
          throw new Error(`Missing runtime file for integrity check: ${relFile}`);
        }
        const actualSha = sha256FileSync(target);
        if (actualSha !== expectedSha) {
          throw new Error(`Python runtime integrity mismatch for ${relFile}`);
        }
      }
    }
    return {
      mode: 'bundled',
      pythonMinor: manifest.pythonMinor,
      pythonVersion: manifest.pythonVersion || manifest.pythonMinor,
      executable: exePath,
      runtimeRoot: resolve(pyDir),
      flags: ['-I', '-B'],
      manifest,
    };
  }

  if (!allowDevFallback) {
    throw new Error(`Bundled Python runtime.json missing at ${String(manifestPath)}`);
  }

  if (typeof env.PHYTORY_PYTHON_BIN === 'string' && env.PHYTORY_PYTHON_BIN.trim()) {
    const candidate = env.PHYTORY_PYTHON_BIN.trim();
    return {
      mode: 'dev-env',
      pythonMinor: DESKTOP_PYTHON_MINOR,
      pythonVersion: DESKTOP_PYTHON_MINOR,
      executable: candidate,
      runtimeRoot: null,
      flags: ['-s', '-B', '-E'],
      manifest: null,
    };
  }

  if (repoRoot) {
    const venvBin = process.platform === 'win32'
      ? join(resolve(repoRoot), '.venv', 'Scripts', 'python.exe')
      : join(resolve(repoRoot), '.venv', 'bin', 'python');
    if (existsSync(venvBin)) {
      return {
        mode: 'dev-venv',
        pythonMinor: DESKTOP_PYTHON_MINOR,
        pythonVersion: DESKTOP_PYTHON_MINOR,
        executable: venvBin,
        runtimeRoot: null,
        flags: ['-s', '-B', '-E'],
        manifest: null,
      };
    }
  }

  return {
    mode: 'system-fallback',
    pythonMinor: DESKTOP_PYTHON_MINOR,
    pythonVersion: DESKTOP_PYTHON_MINOR,
    executable: process.platform === 'win32' ? 'python' : 'python3',
    runtimeRoot: null,
    flags: ['-s', '-B', '-E'],
    manifest: null,
  };
}

/**
 * Spawn a short-lived or sidecar Python subprocess using read-only interpreter flags,
 * sanitized environment (no model keys), BLAS limits, and optional active-task tracking.
 */
export function spawnManagedPython({
  pythonBin,
  flags = ['-s', '-B', '-E'],
  args = [],
  cwd,
  env = process.env,
  extraEnv = {},
  rscriptPath = null,
  stdio = ['pipe', 'pipe', 'pipe'],
  taskTracker = null,
  taskLabel = 'python',
  taskKind = 'python_tool',
}) {
  if (taskTracker?.isLocked?.()) {
    const err = new Error('Desktop tasks are locked for update safe window');
    err.code = 'ERR_UPDATE_TASKS_LOCKED';
    throw err;
  }
  const child = spawn(pythonBin, [...flags, ...args], {
    cwd,
    env: buildManagedPythonEnv({ baseEnv: env, extraEnv, rscriptPath }),
    stdio,
    shell: false,
    windowsHide: true,
  });

  if (taskTracker && typeof taskTracker.begin === 'function') {
    const taskId = `py-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    taskTracker.begin({ id: taskId, kind: taskKind, label: taskLabel });
    child.once('close', (code) => {
      taskTracker.finish(taskId, code === 0 ? 'completed' : 'failed');
    });
    child.once('error', () => {
      taskTracker.finish(taskId, 'failed');
    });
  }

  return child;
}

function isRunnableFile(candidate) {
  if (!candidate || typeof candidate !== 'string') return false;
  try {
    const st = lstatSync(candidate);
    return st.isFile() || st.isSymbolicLink();
  } catch {
    return false;
  }
}

export class RscriptDetector {
  #settingsFile;
  #platform;
  #env;
  #execFile;
  #customPath = null;
  #status = {
    probed: false,
    available: false,
    executable: null,
    source: null,
    version: null,
    customPath: null,
  };

  constructor({
    settingsFile,
    platform = process.platform,
    env = process.env,
    execFileFn = execFileAsync,
  } = {}) {
    this.#settingsFile = settingsFile;
    this.#platform = platform;
    this.#env = env;
    this.#execFile = execFileFn;
  }

  async #loadSettings() {
    if (!this.#settingsFile || !existsSync(this.#settingsFile)) return;
    try {
      const parsed = JSON.parse(await readFile(this.#settingsFile, 'utf8'));
      if (typeof parsed?.rscriptPath === 'string' && parsed.rscriptPath.trim()) {
        this.#customPath = parsed.rscriptPath.trim();
      } else {
        this.#customPath = null;
      }
    } catch {
      this.#customPath = null;
    }
  }

  async setCustomPath(rawPath) {
    const next = typeof rawPath === 'string' && rawPath.trim() ? rawPath.trim() : null;
    if (next && !isAbsolute(next)) {
      throw new Error('Rscript path must be absolute');
    }
    this.#customPath = next;
    if (this.#settingsFile) {
      let existing = {};
      if (existsSync(this.#settingsFile)) {
        try {
          existing = JSON.parse(await readFile(this.#settingsFile, 'utf8')) || {};
        } catch {
          existing = {};
        }
      }
      const updated = { ...existing, schemaVersion: 1, rscriptPath: next };
      await mkdir(dirname(this.#settingsFile), { recursive: true, mode: 0o700 });
      const tmp = `${this.#settingsFile}.tmp`;
      await writeFile(tmp, `${JSON.stringify(updated, null, 2)}\n`, { mode: 0o600 });
      await rename(tmp, this.#settingsFile);
    }
    return this.reprobe();
  }

  getStatus() {
    return { ...this.#status };
  }

  async probeOnce() {
    if (this.#status.probed) return this.getStatus();
    return this.reprobe();
  }

  async reprobe() {
    await this.#loadSettings();
    const candidates = [];
    if (this.#customPath) {
      candidates.push({ path: this.#customPath, source: 'custom' });
    }
    if (typeof this.#env.PHYTORY_RSCRIPT_BIN === 'string' && this.#env.PHYTORY_RSCRIPT_BIN.trim()) {
      candidates.push({ path: this.#env.PHYTORY_RSCRIPT_BIN.trim(), source: 'env' });
    }

    // Standard platform paths + login-shell lookup
    if (this.#platform === 'darwin') {
      candidates.push(
        { path: '/Library/Frameworks/R.framework/Resources/bin/Rscript', source: 'standard' },
        { path: '/opt/homebrew/bin/Rscript', source: 'standard' },
        { path: '/usr/local/bin/Rscript', source: 'standard' },
      );
    } else if (this.#platform === 'win32') {
      const pf = this.#env['ProgramFiles'] || 'C:\\Program Files';
      candidates.push({ path: join(pf, 'R', 'Rscript.exe'), source: 'standard' });
    } else {
      candidates.push({ path: '/usr/bin/Rscript', source: 'standard' });
    }

    // Attempt login-shell / PATH lookup
    try {
      const cmd = this.#platform === 'win32' ? 'where.exe' : 'which';
      const { stdout } = await this.#execFile(cmd, ['Rscript'], { timeout: 2500 });
      const found = String(stdout).split(/\r?\n/)[0]?.trim();
      if (found) candidates.push({ path: found, source: 'path' });
    } catch {
      /* ignore missing Rscript on PATH */
    }

    for (const candidate of candidates) {
      if (!isRunnableFile(candidate.path)) continue;
      try {
        const { stdout, stderr } = await this.#execFile(candidate.path, ['--version'], {
          timeout: 3000,
        });
        const versionText = String(stdout || stderr || '').trim().split(/\r?\n/)[0] || 'Rscript';
        this.#status = {
          probed: true,
          available: true,
          executable: candidate.path,
          source: candidate.source,
          version: versionText,
          customPath: this.#customPath,
        };
        return this.getStatus();
      } catch {
        /* try next candidate */
      }
    }

    this.#status = {
      probed: true,
      available: false,
      executable: null,
      source: null,
      version: null,
      customPath: this.#customPath,
    };
    return this.getStatus();
  }
}
