/**
 * Desktop shell user preferences persistence (ADR-0031 §3).
 *
 * Persists last synced workbench locale (`zh` | `en`) inside the isolated
 * desktop data directory using hardened atomic JSON writes (0o600 / 0o700,
 * symlink-safe) so cold start, loading.html, and recovery.html render in the
 * researcher's preferred language before the renderer hydrates.
 */
import { lstat, readFile } from 'node:fs/promises';
import {
  DESKTOP_DATA_SCHEMA_VERSION,
  isValidDesktopMenuLocale,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { atomicWriteJsonFile } from '../../../packages/workbench-protocols/src/hardened-local-fs.mjs';

export function resolveOsLocale(osLocale) {
  if (typeof osLocale === 'string' && osLocale.trim().toLowerCase().startsWith('zh')) {
    return 'zh';
  }
  return 'en';
}

export async function loadDesktopPrefs(filePath) {
  if (typeof filePath !== 'string' || !filePath) {
    return { locale: null };
  }
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) {
      return { locale: null };
    }
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    const locale = isValidDesktopMenuLocale(parsed?.locale) ? parsed.locale : null;
    return { locale };
  } catch {
    return { locale: null };
  }
}

export async function resolveColdStartLocale({ prefsFile, osLocale = '' } = {}) {
  const persisted = await loadDesktopPrefs(prefsFile);
  if (persisted.locale !== null) {
    return persisted.locale;
  }
  return resolveOsLocale(osLocale);
}

export async function saveDesktopPrefs(filePath, prefs) {
  if (typeof filePath !== 'string' || !filePath) return false;
  if (!isValidDesktopMenuLocale(prefs?.locale)) return false;
  const payload = {
    schemaVersion: DESKTOP_DATA_SCHEMA_VERSION,
    locale: prefs.locale,
    updatedAt: new Date().toISOString(),
  };
  await atomicWriteJsonFile({ filePath, value: payload, mode: 0o600, dirMode: 0o700 });
  return true;
}
