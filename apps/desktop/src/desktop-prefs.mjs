/**
 * Desktop shell user preferences persistence (ADR-0031 §3 / ADR-0040 / ADR-0041).
 *
 * Persists synced workbench locale (`zh` | `en`) and opt-in ADR-0040 desktop
 * capability preferences inside the isolated desktop data directory using
 * hardened atomic JSON writes (0o600 / 0o700, symlink-safe) with merge-save
 * semantics so partial updates (e.g. locale sync) never clobber existing fields.
 * Never persists or exposes any writable `blockSystemInput` field.
 */
import { lstat, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  DEFAULT_DESKTOP_CAPABILITIES_PREFS,
  DESKTOP_DATA_SCHEMA_VERSION,
  isValidDesktopMenuLocale,
  normalizeDesktopCapabilitiesPrefs,
  sanitizeDesktopCapabilitiesPatch,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  assertNoSymlinkFileTarget,
  atomicWriteJsonFile,
  createSerialPathLock,
} from '../../../packages/workbench-protocols/src/hardened-local-fs.mjs';

const prefsSaveLock = createSerialPathLock();

function buildDefaultPrefs() {
  return {
    locale: null,
    ...normalizeDesktopCapabilitiesPrefs(DEFAULT_DESKTOP_CAPABILITIES_PREFS),
  };
}

export function resolveOsLocale(osLocale) {
  if (typeof osLocale === 'string' && osLocale.trim().toLowerCase().startsWith('zh')) {
    return 'zh';
  }
  return 'en';
}

export async function loadDesktopPrefs(filePath) {
  if (typeof filePath !== 'string' || !filePath) {
    return buildDefaultPrefs();
  }
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) {
      return buildDefaultPrefs();
    }
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    const locale = isValidDesktopMenuLocale(parsed?.locale) ? parsed.locale : null;
    return {
      locale,
      ...normalizeDesktopCapabilitiesPrefs(parsed),
    };
  } catch {
    return buildDefaultPrefs();
  }
}

export async function resolveColdStartLocale({ prefsFile, osLocale = '' } = {}) {
  const persisted = await loadDesktopPrefs(prefsFile);
  if (persisted.locale !== null) {
    return persisted.locale;
  }
  return resolveOsLocale(osLocale);
}

/**
 * Merge-save partial desktop preference updates atomically (0o600 / 0o700, symlink-safe).
 * Preserves existing persisted locale and capability fields that are not present in `prefs`.
 * Never accepts or writes `blockSystemInput`.
 */
export async function saveDesktopPrefs(filePath, prefs) {
  if (typeof filePath !== 'string' || !filePath) return false;
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return false;

  const hasValidLocale = Object.hasOwn(prefs, 'locale') && isValidDesktopMenuLocale(prefs.locale);
  const capabilityPatch = sanitizeDesktopCapabilitiesPatch(prefs);
  const hasCapabilityPatch = Object.keys(capabilityPatch).length > 0;
  if (!hasValidLocale && !hasCapabilityPatch) {
    return false;
  }

  return prefsSaveLock.withLock(resolve(filePath), async () => {
    // Fail closed on symlink targets before reading or writing
    await assertNoSymlinkFileTarget(filePath);

    const existing = await loadDesktopPrefs(filePath);
    const mergedLocale = hasValidLocale ? prefs.locale : existing.locale;
    const mergedCapabilities = normalizeDesktopCapabilitiesPrefs({
      ...existing,
      ...capabilityPatch,
    });

    const payload = {
      schemaVersion: DESKTOP_DATA_SCHEMA_VERSION,
      ...(mergedLocale !== null ? { locale: mergedLocale } : {}),
      ...mergedCapabilities,
      timelineAppWhitelist: [...mergedCapabilities.timelineAppWhitelist],
      updatedAt: new Date().toISOString(),
    };

    await atomicWriteJsonFile({ filePath, value: payload, mode: 0o600, dirMode: 0o700 });
    return true;
  });
}
