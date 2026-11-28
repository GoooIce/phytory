/**
 * Disk persistence for D7 updater state (`update-intent.json`, `update-prefs.json`,
 * sanitized `update-trace.jsonl`, and unapplied download cache cleanup).
 */
import { randomUUID } from 'node:crypto';
import {
  appendFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createSanitizedTraceEntry } from './state-machine.mjs';

async function atomicWriteJson(filePath, value) {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  const temp = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temp, filePath);
}

async function readJsonSafe(filePath) {
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    return null;
  }
}

export async function loadUpdateIntent(filePath) {
  if (!filePath) return null;
  const parsed = await readJsonSafe(filePath);
  if (!parsed || typeof parsed.fromVersion !== 'string' || typeof parsed.targetVersion !== 'string') {
    return null;
  }
  return parsed;
}

export async function saveUpdateIntent(filePath, intent) {
  if (!filePath || !intent) return;
  await atomicWriteJson(filePath, intent);
}

export async function clearUpdateIntent(filePath) {
  if (!filePath) return;
  try {
    await unlink(filePath);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

export async function loadUpdatePrefs(filePath, defaultChannel = 'stable') {
  const fallback = {
    schemaVersion: 1,
    channel: defaultChannel === 'beta' ? 'beta' : 'stable',
    lastFailedUpdateVersion: null,
  };
  if (!filePath) return fallback;
  const parsed = await readJsonSafe(filePath);
  if (!parsed) return fallback;
  return {
    schemaVersion: 1,
    channel: parsed.channel === 'beta' ? 'beta' : parsed.channel === 'stable' ? 'stable' : fallback.channel,
    lastFailedUpdateVersion:
      typeof parsed.lastFailedUpdateVersion === 'string' && parsed.lastFailedUpdateVersion.trim()
        ? parsed.lastFailedUpdateVersion.trim()
        : null,
  };
}

export async function saveUpdatePrefs(filePath, prefs) {
  if (!filePath) return;
  await atomicWriteJson(filePath, {
    schemaVersion: 1,
    channel: prefs?.channel === 'beta' ? 'beta' : 'stable',
    lastFailedUpdateVersion: prefs?.lastFailedUpdateVersion ?? null,
    updatedAt: prefs?.updatedAt || new Date().toISOString(),
  });
}

export async function appendUpdateTrace(filePath, entries) {
  if (!filePath || !Array.isArray(entries) || entries.length === 0) return;
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  const lines = entries.map((e) => JSON.stringify(createSanitizedTraceEntry(e))).join('\n') + '\n';
  await appendFile(filePath, lines, { encoding: 'utf8', mode: 0o600 });
}

export async function clearUpdateCache(cacheDir) {
  if (!cacheDir) return;
  let entries;
  try {
    entries = await readdir(cacheDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (/^(pending-.*\.tmp|verified-.*\.bin)$/.test(entry.name)) {
      await unlink(join(cacheDir, entry.name)).catch(() => {});
    }
  }
}
