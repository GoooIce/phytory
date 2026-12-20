/**
 * ADR 0039 desktop directory isolation & optional data directory redirection.
 * Never reads or writes ~/.dsh or ~/.genieyumi.
 */
import { lstatSync } from 'node:fs';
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

/**
 * Resolve desktop directory classes cleanly.
 */
export function resolveDesktopPaths({
  platform = process.platform,
  env = process.env,
  home = homedir(),
  resourcesPath,
  appPath,
} = {}) {
  const defaultRootDir = resolveDefaultRootDir({ platform, env, home });

  const envDataDir = typeof env.PHYTORY_DATA_DIR === 'string' && env.PHYTORY_DATA_DIR.trim()
    ? assertSafeConfiguredDir(env.PHYTORY_DATA_DIR, 'PHYTORY_DATA_DIR')
    : null;

  const userCoreDir = envDataDir || defaultRootDir;

  let logsDir;
  if (envDataDir) {
    logsDir = join(userCoreDir, 'logs');
  } else if (platform === 'darwin') {
    logsDir = join(home, 'Library', 'Logs', DESKTOP_APP_NAME);
  } else if (platform === 'win32') {
    logsDir = join(defaultRootDir, 'logs');
  } else {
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
    timelineMemoryDir: join(userCoreDir, 'timeline-memory'),
    logsDir,
    windowStateFile: join(dataDir, 'window-state.json'),
    desktopPrefsFile: join(dataDir, 'desktop-prefs.json'),
    redirectsSource: envDataDir ? 'env' : 'default',
  };
}
