/**
 * ADR 0039 desktop directory isolation & optional data directory redirection.
 * Never reads or writes ~/.dsh or ~/.genieyumi.
 */
import { lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { DESKTOP_APP_NAME } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';

function assertSafeConfiguredDir(rawPath, label) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error(`${label} must be a non-empty path`);
  }
  if (rawPath.includes('\0')) {
    throw new Error(`${label} must not contain null bytes`);
  }
  const trimmed = rawPath.trim();
  if (!isAbsolute(trimmed)) {
    throw new Error(`${label} must be an absolute path: ${trimmed}`);
  }
  const resolved = resolve(trimmed);
  try {
    const st = lstatSync(resolved);
    if (st.isSymbolicLink()) {
      throw new Error(`${label} must not be a symbolic link: ${resolved}`);
    }
    if (!st.isDirectory()) {
      throw new Error(`${label} must resolve to a directory: ${resolved}`);
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  return resolved;
}

export function resolveDefaultRootDir({
  platform = process.platform,
  env = process.env,
  home = homedir(),
  appDataDir,
  localAppDataDir,
} = {}) {
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', DESKTOP_APP_NAME);
  }
  if (platform === 'win32') {
    const base =
      localAppDataDir ||
      env.LOCALAPPDATA ||
      join(home, 'AppData', 'Local');
    return join(base, DESKTOP_APP_NAME);
  }
  const xdgData = env.XDG_DATA_HOME || appDataDir || join(home, '.local', 'share');
  return join(xdgData, DESKTOP_APP_NAME);
}

function readBootstrapConfig(defaultRootDir) {
  const bootstrapPath = join(defaultRootDir, 'bootstrap.json');
  let raw;
  try {
    const st = lstatSync(bootstrapPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`bootstrap.json must be a regular non-symlink file: ${bootstrapPath}`);
    }
    raw = readFileSync(bootstrapPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Invalid JSON in ${bootstrapPath}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`bootstrap.json must be a JSON object: ${bootstrapPath}`);
  }
  return {
    dataDir: typeof parsed.dataDir === 'string' && parsed.dataDir.trim()
      ? assertSafeConfiguredDir(parsed.dataDir, 'bootstrap.json dataDir')
      : null,
    packagesDir: typeof parsed.packagesDir === 'string' && parsed.packagesDir.trim()
      ? assertSafeConfiguredDir(parsed.packagesDir, 'bootstrap.json packagesDir')
      : null,
  };
}

/**
 * Resolve all four ADR 0039 directory classes cleanly.
 */
export function resolveDesktopPaths({
  platform = process.platform,
  env = process.env,
  home = homedir(),
  resourcesPath,
  appPath,
  tempBaseDir = env.TMPDIR || env.TEMP || env.TMP || '/tmp',
} = {}) {
  const defaultRootDir = resolveDefaultRootDir({ platform, env, home });
  const bootstrap = readBootstrapConfig(defaultRootDir);

  const envDataDir = typeof env.PHYTORY_DATA_DIR === 'string' && env.PHYTORY_DATA_DIR.trim()
    ? assertSafeConfiguredDir(env.PHYTORY_DATA_DIR, 'PHYTORY_DATA_DIR')
    : null;

  const userCoreDir = envDataDir || bootstrap?.dataDir || defaultRootDir;
  const packagesDir = bootstrap?.packagesDir || join(userCoreDir, 'packages');

  let cacheDir;
  let logsDir;
  if (envDataDir) {
    cacheDir = join(userCoreDir, 'cache');
    logsDir = join(userCoreDir, 'logs');
  } else if (platform === 'darwin') {
    cacheDir = join(home, 'Library', 'Caches', DESKTOP_APP_NAME);
    logsDir = join(home, 'Library', 'Logs', DESKTOP_APP_NAME);
  } else if (platform === 'win32') {
    cacheDir = join(defaultRootDir, 'cache');
    logsDir = join(defaultRootDir, 'logs');
  } else {
    cacheDir = join(env.XDG_CACHE_HOME || join(home, '.cache'), DESKTOP_APP_NAME);
    logsDir = join(env.XDG_STATE_HOME || join(home, '.local', 'state'), DESKTOP_APP_NAME, 'logs');
  }

  const appResourcesDir = resourcesPath
    ? resolve(resourcesPath)
    : resolve(appPath || process.cwd());

  const dshHomeDir = join(userCoreDir, 'dsh-home');
  const dataDir = join(userCoreDir, 'data');

  return {
    appResourcesDir,
    runtimeDir: join(appResourcesDir, 'runtime'),
    defaultRootDir,
    userCoreDir,
    dshHomeDir,
    dataDir,
    stagingMaterialsDir: join(dataDir, 'staging-materials'),
    packagesDir,
    cacheDir,
    logsDir,
    backupsDir: join(userCoreDir, 'backups'),
    quarantineDir: join(userCoreDir, 'quarantine'),
    tempDir: join(resolve(tempBaseDir), 'phytory-runtime'),
    secretsFile: join(userCoreDir, 'secrets.enc'),
    desktopSettingsFile: join(dataDir, 'desktop-settings.json'),
    windowStateFile: join(dataDir, 'window-state.json'),
    updateIntentFile: join(dataDir, 'update-intent.json'),
    updatePrefsFile: join(dataDir, 'update-prefs.json'),
    updateTraceFile: join(logsDir, 'update-trace.jsonl'),
    versionMarkerFile: join(dataDir, 'app-version.json'),
    redirectsSource: envDataDir ? 'env' : bootstrap?.dataDir ? 'bootstrap' : 'default',
  };
}
