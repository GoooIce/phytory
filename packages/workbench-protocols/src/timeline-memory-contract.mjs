/**
 * Isomorphic Desktop Timeline Memory protocol contract (ADR-0040 §3 / ADR-0041).
 *
 * Shared zero-dependency ESM module defining:
 *   - Canonical tool names, route base, and retention/quota/capture constants
 *   - Strict fail-closed application whitelist matching (default empty => zero capture)
 *   - Deterministic lightweight visual change scoring for sparse keyframes
 *   - Query and targeted-clear request validators
 *   - Bounded snippet formatting and Tool-Read Receipt payload builders
 */
import {
  DEFAULT_TIMELINE_MAX_BYTES,
  DEFAULT_TIMELINE_RETENTION_DAYS,
  MAX_TIMELINE_MAX_BYTES,
  MAX_TIMELINE_RETENTION_DAYS,
  MIN_TIMELINE_MAX_BYTES,
  MIN_TIMELINE_RETENTION_DAYS,
} from './desktop-ipc-contract.mjs';

export {
  DEFAULT_TIMELINE_MAX_BYTES,
  DEFAULT_TIMELINE_RETENTION_DAYS,
  MAX_TIMELINE_MAX_BYTES,
  MAX_TIMELINE_RETENTION_DAYS,
  MIN_TIMELINE_MAX_BYTES,
  MIN_TIMELINE_RETENTION_DAYS,
};

export const TIMELINE_MEMORY_SEARCH_TOOL_NAME = 'timeline_memory_search';
export const TIMELINE_MEMORY_GET_FRAME_TOOL_NAME = 'timeline_memory_get_frame';
export const TIMELINE_MEMORY_ROUTE_BASE = '/api/timeline-memory';

export const DEFAULT_TIMELINE_CAPTURE_INTERVAL_MS = 3_000;
export const DEFAULT_TIMELINE_FRAME_DIFF_THRESHOLD = 0.08;
export const DEFAULT_TIMELINE_THUMBNAIL_MAX_WIDTH = 960;
export const DEFAULT_TIMELINE_MAX_FRAME_BYTES = 256 * 1024;
export const DEFAULT_TIMELINE_SAFE_WATERMARK_RATIO = 0.9;
export const DEFAULT_TIMELINE_SEARCH_LIMIT = 15;
export const MAX_TIMELINE_SEARCH_LIMIT = 50;
export const DEFAULT_TIMELINE_SNIPPET_CHARS = 360;

export const TIMELINE_TEXT_SOURCES = Object.freeze(['ax', 'uia', 'ocr', 'ax+ocr', 'uia+ocr']);
export const TIMELINE_CLEAR_SCOPES = Object.freeze(['all', 'app', 'time-range']);
export const TIMELINE_MEMORY_SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const TIMELINE_TEXT_SOURCE_SET = new Set(TIMELINE_TEXT_SOURCES);
const MAX_QUERY_CHARS = 512;
const MAX_APP_LABEL_CHARS = 160;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value, maxChars = MAX_APP_LABEL_CHARS) {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/[\0\r\n]+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.length > maxChars ? cleaned.slice(0, maxChars).trim() : cleaned;
}

export function isValidTimelineSafeId(value) {
  return typeof value === 'string' && TIMELINE_MEMORY_SAFE_ID_RE.test(value);
}

export function isValidTimelineTextSource(value) {
  return typeof value === 'string' && TIMELINE_TEXT_SOURCE_SET.has(value);
}

/**
 * Normalize an application identity (`{ appId, appName }`) for whitelist checks & storage.
 */
export function normalizeTimelineAppIdentity(raw) {
  if (typeof raw === 'string') {
    const label = cleanString(raw);
    if (!label) return null;
    return { appId: label, appName: label };
  }
  if (!isPlainObject(raw)) return null;
  const appName = cleanString(raw.appName ?? raw.name ?? raw.app ?? raw.appId ?? raw.bundleId);
  const appId = cleanString(raw.appId ?? raw.bundleId ?? raw.executable ?? appName);
  if (!appName && !appId) return null;
  return {
    appId: appId || appName,
    appName: appName || appId,
  };
}

/**
 * Fail-closed exact case-insensitive whitelist check against either `appName` or `appId`.
 * Empty or missing whitelist ALWAYS returns `false` (ADR-0040 §3).
 */
export function matchesTimelineAppWhitelist(appInfo, whitelist) {
  if (!Array.isArray(whitelist) || whitelist.length === 0) return false;
  const identity = normalizeTimelineAppIdentity(appInfo);
  if (!identity) return false;
  const targetName = identity.appName.toLowerCase();
  const targetId = identity.appId.toLowerCase();
  for (const item of whitelist) {
    if (typeof item !== 'string') continue;
    const candidate = cleanString(item).toLowerCase();
    if (!candidate) continue;
    if (candidate === targetName || candidate === targetId) {
      return true;
    }
  }
  return false;
}

/**
 * Compute normalized Mean Absolute Difference in `[0, 1]` between two quantized luminance grids.
 * Missing baseline returns `1` so the first frame for a window is saved; missing current frame returns `0`.
 */
export function computeLumaGridDifference(prevGrid, nextGrid) {
  if (!nextGrid || typeof nextGrid.length !== 'number' || nextGrid.length === 0) {
    return 0;
  }
  if (!prevGrid || typeof prevGrid.length !== 'number' || prevGrid.length === 0) {
    return 1;
  }
  if (prevGrid.length !== nextGrid.length) {
    return 1;
  }
  let totalAbsDiff = 0;
  for (let i = 0; i < nextGrid.length; i += 1) {
    const a = Number(prevGrid[i]) || 0;
    const b = Number(nextGrid[i]) || 0;
    totalAbsDiff += Math.abs(a - b);
  }
  return Math.min(1, Math.max(0, totalAbsDiff / (nextGrid.length * 255)));
}

/**
 * Lightweight sampled byte-fingerprint difference in `[0, 1]` used when a platform adapter
 * provides compressed image bytes without a separate pixel luminance grid.
 */
export function computeByteFingerprintDiff(prevBytes, nextBytes, sampleBins = 64) {
  if (!nextBytes || typeof nextBytes.length !== 'number' || nextBytes.length === 0) {
    return 0;
  }
  if (!prevBytes || typeof prevBytes.length !== 'number' || prevBytes.length === 0) {
    return 1;
  }
  const bins = Math.max(8, Math.min(256, Math.trunc(sampleBins) || 64));
  const lengthRatio = Math.abs(prevBytes.length - nextBytes.length) / Math.max(prevBytes.length, nextBytes.length);
  let totalDiff = 0;
  for (let i = 0; i < bins; i += 1) {
    const idxA = Math.min(prevBytes.length - 1, Math.floor((i * prevBytes.length) / bins));
    const idxB = Math.min(nextBytes.length - 1, Math.floor((i * nextBytes.length) / bins));
    totalDiff += Math.abs((prevBytes[idxA] ?? 0) - (nextBytes[idxB] ?? 0)) / 255;
  }
  const byteDiff = totalDiff / bins;
  return Math.min(1, Math.max(byteDiff, lengthRatio));
}

function parseTimestampMs(raw) {
  if (raw === undefined || raw === null || raw === '') return { present: false, ok: true, ms: undefined, iso: undefined };
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    const ms = Math.trunc(raw);
    return { present: true, ok: true, ms, iso: new Date(ms).toISOString() };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { present: false, ok: true, ms: undefined, iso: undefined };
    const parsed = Date.parse(trimmed);
    if (!Number.isFinite(parsed)) {
      return { present: true, ok: false, error: `Invalid timestamp: ${trimmed}` };
    }
    return { present: true, ok: true, ms: parsed, iso: new Date(parsed).toISOString() };
  }
  return { present: true, ok: false, error: 'Timestamp must be an ISO string or epoch milliseconds' };
}

/**
 * Validate and normalize a Desktop Timeline Memory search query.
 */
export function normalizeTimelineQuery(raw) {
  const input = isPlainObject(raw) ? raw : {};
  const query = cleanString(input.query ?? input.q ?? '', MAX_QUERY_CHARS);

  const appSet = new Set();
  const apps = [];
  const pushApp = (item) => {
    const label = cleanString(item, MAX_APP_LABEL_CHARS);
    if (!label) return;
    const key = label.toLowerCase();
    if (appSet.has(key)) return;
    appSet.add(key);
    apps.push(label);
  };
  pushApp(input.appName);
  pushApp(input.app);
  if (Array.isArray(input.apps)) {
    for (const item of input.apps) pushApp(item);
  }

  const startParsed = parseTimestampMs(input.startTime ?? input.from ?? input.since);
  if (!startParsed.ok) return { ok: false, error: startParsed.error };
  const endParsed = parseTimestampMs(input.endTime ?? input.to ?? input.until);
  if (!endParsed.ok) return { ok: false, error: endParsed.error };

  if (
    startParsed.ms !== undefined
    && endParsed.ms !== undefined
    && startParsed.ms > endParsed.ms
  ) {
    return { ok: false, error: 'startTime must not be later than endTime' };
  }

  const rawLimit = input.limit;
  const limit = typeof rawLimit === 'number' && Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(MAX_TIMELINE_SEARCH_LIMIT, Math.trunc(rawLimit)))
    : DEFAULT_TIMELINE_SEARCH_LIMIT;

  return {
    ok: true,
    value: {
      query,
      apps,
      ...(startParsed.ms !== undefined ? { startTimeMs: startParsed.ms, startTimeIso: startParsed.iso } : {}),
      ...(endParsed.ms !== undefined ? { endTimeMs: endParsed.ms, endTimeIso: endParsed.iso } : {}),
      limit,
    },
  };
}

/**
 * Validate and normalize a targeted or full Desktop Timeline Memory clear request.
 */
export function normalizeTimelineClearRequest(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Clear request must be an object' };
  }
  const scope = typeof raw.scope === 'string' ? raw.scope.trim() : '';
  if (scope === 'all') {
    return { ok: true, value: { scope: 'all' } };
  }
  if (scope === 'app') {
    const appName = cleanString(raw.appName ?? raw.app ?? '', MAX_APP_LABEL_CHARS);
    if (!appName) {
      return { ok: false, error: 'appName is required when scope is "app"' };
    }
    return { ok: true, value: { scope: 'app', appName } };
  }
  if (scope === 'time-range') {
    const startParsed = parseTimestampMs(raw.startTime ?? raw.from);
    if (!startParsed.ok) return { ok: false, error: startParsed.error };
    const endParsed = parseTimestampMs(raw.endTime ?? raw.to);
    if (!endParsed.ok) return { ok: false, error: endParsed.error };
    if (!startParsed.present && !endParsed.present) {
      return { ok: false, error: 'At least one of startTime or endTime is required when scope is "time-range"' };
    }
    if (
      startParsed.ms !== undefined
      && endParsed.ms !== undefined
      && startParsed.ms > endParsed.ms
    ) {
      return { ok: false, error: 'startTime must not be later than endTime' };
    }
    return {
      ok: true,
      value: {
        scope: 'time-range',
        ...(startParsed.ms !== undefined ? { startTimeMs: startParsed.ms, startTimeIso: startParsed.iso } : {}),
        ...(endParsed.ms !== undefined ? { endTimeMs: endParsed.ms, endTimeIso: endParsed.iso } : {}),
      },
    };
  }
  return { ok: false, error: `Unsupported clear scope: ${scope || '(empty)'}` };
}

/**
 * Format a bounded single-line snippet centered around the first matched query token.
 */
export function formatTimelineMemorySnippet(rawText, query = '', maxChars = DEFAULT_TIMELINE_SNIPPET_CHARS) {
  const normalized = String(rawText ?? '').replace(/\s+/g, ' ').trim();
  const cap = Math.max(40, Math.min(2000, Math.trunc(maxChars) || DEFAULT_TIMELINE_SNIPPET_CHARS));
  if (!normalized || normalized.length <= cap) return normalized;

  const terms = String(query ?? '')
    .trim()
    .split(/\s+/)
    .map((term) => term.trim())
    .filter((term) => term.length >= 2);

  let matchIndex = -1;
  const lower = normalized.toLowerCase();
  for (const term of terms) {
    const idx = lower.indexOf(term.toLowerCase());
    if (idx >= 0) {
      matchIndex = idx;
      break;
    }
  }

  if (matchIndex < 0) {
    return `${normalized.slice(0, cap - 1).trimEnd()}…`;
  }

  const lead = Math.floor(cap / 3);
  const start = Math.max(0, matchIndex - lead);
  const end = Math.min(normalized.length, start + cap);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < normalized.length ? '…' : '';
  return `${prefix}${normalized.slice(start, end).trim()}${suffix}`;
}

/**
 * Build the canonical `timeline_memory_search` JSON payload guaranteed compatible with
 * `workbench/src/lib/tool-read-receipt.ts` (`memory-read` receipt extraction) and
 * inline citation tokens (`[TM:<id>]`, `[KF:<keyframeId>]`).
 */
export function buildTimelineMemoryReceiptPayload({
  entries = [],
  queryTimeRange = undefined,
  totalMatched = undefined,
} = {}) {
  const apps = [];
  const appSeen = new Set();
  const entryIds = [];
  const keyframeIds = [];
  const keyframeSeen = new Set();
  const normalizedEntries = [];

  let minTime = null;
  let maxTime = null;

  for (const item of Array.isArray(entries) ? entries : []) {
    if (!item || typeof item !== 'object') continue;
    const id = cleanString(item.id, 128);
    if (!id) continue;
    const appName = cleanString(item.appName, MAX_APP_LABEL_CHARS);
    if (appName) {
      const appKey = appName.toLowerCase();
      if (!appSeen.has(appKey)) {
        appSeen.add(appKey);
        apps.push(appName);
      }
    }
    entryIds.push(id);
    const keyframeId = isValidTimelineSafeId(item.keyframeId) ? item.keyframeId : undefined;
    if (keyframeId && !keyframeSeen.has(keyframeId)) {
      keyframeSeen.add(keyframeId);
      keyframeIds.push(keyframeId);
    }
    const capturedAt = typeof item.capturedAt === 'string' && item.capturedAt.trim()
      ? item.capturedAt.trim()
      : undefined;
    if (capturedAt) {
      if (minTime === null || capturedAt < minTime) minTime = capturedAt;
      if (maxTime === null || capturedAt > maxTime) maxTime = capturedAt;
    }

    normalizedEntries.push({
      id,
      citation: `[TM:${id}]`,
      appName,
      ...(typeof item.appId === 'string' && item.appId.trim() ? { appId: item.appId.trim() } : {}),
      ...(typeof item.windowTitle === 'string' ? { windowTitle: item.windowTitle } : {}),
      ...(capturedAt ? { capturedAt } : {}),
      ...(typeof item.textSource === 'string' ? { textSource: item.textSource } : {}),
      ...(typeof item.snippet === 'string' ? { snippet: item.snippet } : {}),
      ...(keyframeId ? { keyframeId, keyframeCitation: `[KF:${keyframeId}]` } : {}),
    });
  }

  const timeRangeStart = queryTimeRange?.start ?? minTime ?? undefined;
  const timeRangeEnd = queryTimeRange?.end ?? maxTime ?? undefined;
  const timeRange = timeRangeStart || timeRangeEnd
    ? {
        ...(timeRangeStart ? { start: timeRangeStart } : {}),
        ...(timeRangeEnd ? { end: timeRangeEnd } : {}),
      }
    : undefined;

  return {
    ok: true,
    apps,
    ...(timeRange ? { timeRange } : {}),
    entryIds,
    keyframeIds,
    entries: normalizedEntries,
    totalMatched: typeof totalMatched === 'number' && Number.isFinite(totalMatched)
      ? totalMatched
      : normalizedEntries.length,
  };
}
