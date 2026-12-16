/**
 * Shared zero-dependency decision-codec primitives for pre-turn Dual-Driver
 * contracts (`dynamic-skill-mounting-contract.mjs` & `turn-ui-routing-contract.mjs`).
 *
 * Centralizes untrusted-text sanitization, strict reason-code normalization,
 * XML attribute/text escaping, bounded UTF-8 JSON serialization, SystemOne
 * criteria mapping, and `/v1/decisions` + `/v1/systemone` answer extraction.
 */

export const STRICT_REASON_CODE_RE = /^[a-z][a-z0-9_:-]{0,63}$/;
export const SAFE_REASON_CHAR_RE = /[^a-z0-9_:-]/g;
// eslint-disable-next-line no-control-regex
export const CONTROL_CHAR_GLOBAL_RE = /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function utf8ByteLength(text) {
  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 3;
}

export function sanitizeDecisionText(value, maxChars = 4000) {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .replace(CONTROL_CHAR_GLOBAL_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length <= maxChars ? cleaned : cleaned.slice(0, maxChars);
}

export function sanitizeDecisionReasonCode(
  raw,
  { fallback = 'ok', coerce = true } = {},
) {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!coerce) {
    return STRICT_REASON_CODE_RE.test(trimmed) ? trimmed : fallback;
  }
  const lower = trimmed.toLowerCase();
  if (STRICT_REASON_CODE_RE.test(lower)) return lower;
  const cleaned = lower
    .replace(SAFE_REASON_CHAR_RE, '_')
    .replace(/_+/g, '_')
    .replace(/^[^a-z]+/, '')
    .slice(0, 64);
  return cleaned && STRICT_REASON_CODE_RE.test(cleaned) ? cleaned : fallback;
}

export function escapeXmlAttr(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function escapeXmlText(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function buildBoundedJsonString(
  builder,
  maxBytes,
  {
    defaultMaxBytes = 24 * 1024,
    initialPromptLimit = 1200,
    minPromptLimit = 120,
  } = {},
) {
  const budget = Number.isInteger(maxBytes) && maxBytes > 512 ? maxBytes : defaultMaxBytes;
  let promptLimit = initialPromptLimit;
  let text = builder(promptLimit);
  while (utf8ByteLength(text) > budget && promptLimit > minPromptLimit) {
    promptLimit = Math.max(minPromptLimit, Math.floor(promptLimit * 0.6));
    text = builder(promptLimit);
  }
  return text;
}

export function choicesToCriteriaMap(entries) {
  const criteria = {};
  for (const entry of entries) {
    criteria[entry.value] = entry.description;
  }
  return criteria;
}

export function extractAnswersMap(payload) {
  if (!isPlainObject(payload)) return null;
  const rawAnswers = payload.answers ?? payload.decisions ?? payload.results ?? payload.output;
  if (Array.isArray(rawAnswers)) {
    const map = new Map();
    for (const item of rawAnswers) {
      if (!isPlainObject(item)) continue;
      const name = typeof item.name === 'string'
        ? item.name.trim()
        : (typeof item.id === 'string' ? item.id.trim() : '');
      if (name) map.set(name, item);
    }
    return map;
  }
  if (isPlainObject(rawAnswers)) {
    const map = new Map();
    for (const [key, val] of Object.entries(rawAnswers)) {
      map.set(key, val);
    }
    return map;
  }
  return null;
}

export function extractProbability(entry) {
  if (typeof entry === 'number' && Number.isFinite(entry) && entry >= 0 && entry <= 1) return entry;
  if (typeof entry === 'boolean') return entry ? 1 : 0;
  if (!isPlainObject(entry)) return null;
  for (const field of ['probability', 'noul', 'p', 'score', 'value']) {
    const val = entry[field];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 1) return val;
    if (typeof val === 'boolean') return val ? 1 : 0;
  }
  if (typeof entry.result === 'boolean') return entry.result ? 1 : 0;
  return null;
}

export function extractChoice(entry, { emptyChoice = 'none' } = {}) {
  if (entry === null || entry === undefined) {
    return emptyChoice === null ? null : { choice: emptyChoice, score: null };
  }
  if (typeof entry === 'string') {
    const trimmed = entry.trim();
    if (!trimmed) {
      return emptyChoice === null ? null : { choice: emptyChoice, score: null };
    }
    return { choice: trimmed, score: null };
  }
  if (!isPlainObject(entry)) return null;
  const score = extractProbability(entry);
  for (const field of ['choice', 'value', 'selected', 'name']) {
    if (typeof entry[field] === 'string') {
      const trimmed = entry[field].trim();
      if (!trimmed) {
        if (emptyChoice === null) continue;
        return { choice: emptyChoice, score };
      }
      return { choice: trimmed, score };
    }
  }
  return null;
}

export function extractChoiceValue(entry) {
  const extracted = extractChoice(entry, { emptyChoice: null });
  return extracted ? extracted.choice : null;
}
