/**
 * Shared constants, regular expressions, allowlists, and foundational safety/path helpers
 * for ADR-0016 / ADR-0020 Workspace Report Stage contracts.
 */
import { COMPOSED_VIEW_BLOCK_KINDS } from '../canvas-view-control.mjs';

export const WORKSPACE_REPORT_STAGE_SCHEMA_VERSION_V1 = 'workspace-report-stage/1';
export const WORKSPACE_REPORT_STAGE_SCHEMA_VERSION = 'workspace-report-stage/2';
export const WORKSPACE_SAVED_VIEW_DECLARATIVE_SCHEMA_VERSION = 'phytory-workspace-view/1';
export const WORKSPACE_SAVED_VIEW_ARTIFACT_SCHEMA_VERSION = 'generative-artifact-view/1';
export const WORKSPACE_REPORT_STAGE_COMPAT_SCHEMA_VERSIONS = Object.freeze([
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION_V1,
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
]);
export const WORKSPACE_SAVED_VIEW_COMPAT_SCHEMA_VERSIONS = Object.freeze([
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION_V1,
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
  WORKSPACE_SAVED_VIEW_DECLARATIVE_SCHEMA_VERSION,
  WORKSPACE_SAVED_VIEW_ARTIFACT_SCHEMA_VERSION,
]);
export const STAGE_ACTION_SCHEMA_VERSION = 'stage-action/1';
export const STAGE_ACTION_TOOL_NAME = 'emit_stage_action';

export const BASE_STAGE_ACTIONS = Object.freeze([
  'focus_report',
  'set_report_filters',
  'emit_composed_report',
  'pin_report',
  'set_shared_filters',
  'switch_stage_view',
  'focus_entity',
]);

export const BASE_STAGE_VIEWS = Object.freeze([
  'overview',
  'presets',
  'artifacts',
]);

export const REPORT_FILTER_TYPES = Object.freeze([
  'select',
  'multiselect',
  'boolean',
  'text',
  'number',
  'range',
]);

export const REPORT_CARD_SPANS = Object.freeze([
  'full',
  'wide',
  'half',
  'compact',
]);

export const REPORT_CARD_SPAN_COLS = Object.freeze({
  full: 12,
  wide: 8,
  half: 6,
  compact: 4,
});

export const REPORT_CARD_KINDS = Object.freeze([
  'preset',
  'artifact',
  'db_probe',
  'workspace_progress',
]);

export const REPORT_CARD_STATUSES = Object.freeze([
  'ready',
  'degraded',
  'unavailable',
  'loading',
  'error',
]);

export const REPORT_STAGE_BLOCK_KINDS = COMPOSED_VIEW_BLOCK_KINDS;

export const REPORT_STAGE_EXTENDED_CHART_TYPES = Object.freeze([
  'heatmap',
  'binned_scatter',
  'longitudinal_trajectory',
]);

export const ISOLATED_PANEL_RETURN_EVENT_TYPES = Object.freeze([
  'phytory:stage-select',
  'phytory:stage-cite',
  'phytory:stage-prefill',
  'phytory:stage-action-request',
  'phytory:stage-send-canvas',
  'phytory:stage-presentation',
  'phytory:stage-export-image',
  'phytory:stage-read-asset',
]);

export const SANDBOX_RETURN_MESSAGE_TYPES = ISOLATED_PANEL_RETURN_EVENT_TYPES;

export const REPORT_LOCAL_DATA_EXTENSIONS = Object.freeze([
  '.sqlite',
  '.sqlite3',
  '.db',
  '.duckdb',
  '.parquet',
  '.csv',
]);

export const MAX_REPORT_QUERY_ROWS = 500;
export const DEFAULT_REPORT_QUERY_ROWS = 200;
export const MAX_REPORT_FILTERS = 16;
export const MAX_STAGE_BLOCKS = 24;
export const MAX_SQL_LENGTH = 16_000;
export const MAX_SQL_IN_LIST_ITEMS = 100;
export const MAX_ISOLATED_PANEL_MESSAGE_BYTES = 128 * 1024;
export const MAX_ISOLATED_PANEL_EXPORT_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_STAGE_CONTEXT_CHIP_BYTES = 8 * 1024;
export const MAX_CANVAS_REPLAY_CONTEXT_BYTES = 16 * 1024;
export const MAX_VARIABLE_DICTIONARY_ENTRIES = 10_000;
export const MAX_STAGE_VIEWS = 32;

export const REPORT_ID_RE = /^[a-z0-9][a-z0-9._:-]{0,127}$/i;
export const REPORT_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const VIEW_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
export const FILTER_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;

export const COMPAT_SCHEMA_VERSION_SET = new Set(WORKSPACE_REPORT_STAGE_COMPAT_SCHEMA_VERSIONS);
export const SAVED_VIEW_SCHEMA_VERSION_SET = new Set(WORKSPACE_SAVED_VIEW_COMPAT_SCHEMA_VERSIONS);
export const CARD_SPAN_SET = new Set(REPORT_CARD_SPANS);
const LOCAL_EXT_SET = new Set(REPORT_LOCAL_DATA_EXTENSIONS);
export const VARIABLE_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/;
export const BLOCK_ID_RE = /^[a-zA-Z0-9._:-]{1,64}$/;
// eslint-disable-next-line no-control-regex
export const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
// eslint-disable-next-line no-control-regex
export const STRICT_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

export const FORBIDDEN_SQL_KEYWORDS = Object.freeze([
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'CREATE',
  'REPLACE',
  'ATTACH',
  'DETACH',
  'PRAGMA',
  'COPY',
  'INSTALL',
  'LOAD',
  'VACUUM',
  'TRUNCATE',
  'MERGE',
  'GRANT',
  'REVOKE',
  'CALL',
  'EXPORT',
  'IMPORT',
  'EXEC',
  'EXECUTE',
  'REINDEX',
  'ANALYZE',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'SAVEPOINT',
  'RELEASE',
  'SET',
  'RESET',
  'USE',
  'PREPARE',
  'DEALLOCATE',
  'LOAD_EXTENSION',
]);

export const FORBIDDEN_DYNAMIC_KEYS = new Set([
  'html',
  'rawHtml',
  'raw_html',
  'innerHTML',
  'outerHTML',
  'dangerouslySetInnerHTML',
  'script',
  'javascript',
  'js',
  'eval',
  'handler',
  'fn',
  'function',
]);

const FORBIDDEN_LEDGER_FRAGMENTS = Object.freeze([
  'human-records',
  'human-decisions',
  'human_records',
  'human_decisions',
]);

const UNSAFE_HTML_TAG_RE = /<\/?(?:script|iframe|object|embed|svg|style|link|meta|base|form|input|button|textarea|select|applet|frame|frameset|img|video|audio|source|canvas|div|span|p|a|table|tr|td|th|h[1-6]|body|html|head|marquee|details|template|dialog|portal)\b[^>]*>/i;
const UNSAFE_HTML_OPEN_PREFIX_RE = /<(?:script|iframe|object|embed|svg|style|link|meta|base|form|applet|frame|frameset)\b/i;
const UNSAFE_EVENT_ATTR_RE = /<[a-z][a-z0-9-]*\b[^>]*\bon[a-z]+\s*=/i;
const UNSAFE_URI_SCHEME_RE = /\b(?:javascript|vbscript)\s*:|\bdata\s*:\s*text\/html\b|\bsrcdoc\s*=/i;

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function hasUnsafeTree(root, { maxDepth = 16, maxNodes = 4000, forbidDynamicKeys = false } = {}) {
  const stack = [{ value: root, depth: 0 }];
  let visited = 0;
  while (stack.length > 0) {
    const { value, depth } = stack.pop();
    visited += 1;
    if (visited > maxNodes || depth > maxDepth) return true;
    if (typeof value === 'number' && !Number.isFinite(value)) return true;
    if (typeof value === 'function' || typeof value === 'symbol') return true;
    if (value && typeof value === 'object') {
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) {
          stack.push({ value: value[i], depth: depth + 1 });
        }
      } else {
        if (!isPlainObject(value)) return true;
        for (const key of Object.getOwnPropertyNames(value)) {
          if (key === '__proto__' || key === 'prototype' || key === 'constructor') return true;
          if (forbidDynamicKeys && FORBIDDEN_DYNAMIC_KEYS.has(key)) return true;
          stack.push({ value: value[key], depth: depth + 1 });
        }
      }
    }
  }
  return false;
}

export function containsUnsafeHtmlOrScript(value, { maxDepth = 16, maxNodes = 4000 } = {}) {
  const stack = [{ value, depth: 0 }];
  let visited = 0;
  while (stack.length > 0) {
    const { value: cur, depth } = stack.pop();
    visited += 1;
    if (visited > maxNodes || depth > maxDepth) return true;
    if (typeof cur === 'string') {
      if (
        UNSAFE_HTML_TAG_RE.test(cur)
        || UNSAFE_HTML_OPEN_PREFIX_RE.test(cur)
        || UNSAFE_EVENT_ATTR_RE.test(cur)
        || UNSAFE_URI_SCHEME_RE.test(cur)
      ) {
        return true;
      }
      continue;
    }
    if (cur && typeof cur === 'object') {
      if (Array.isArray(cur)) {
        for (let i = 0; i < cur.length; i += 1) {
          stack.push({ value: cur[i], depth: depth + 1 });
        }
      } else {
        for (const key of Object.keys(cur)) {
          if (FORBIDDEN_DYNAMIC_KEYS.has(key)) return true;
          stack.push({ value: cur[key], depth: depth + 1 });
        }
      }
    }
  }
  return false;
}

export function cleanShortString(value, maxLength, { allowMultiline = false } = {}) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  if (allowMultiline ? CONTROL_CHAR_RE.test(trimmed) : STRICT_CONTROL_CHAR_RE.test(trimmed)) {
    return null;
  }
  if (containsUnsafeHtmlOrScript(trimmed)) return null;
  return trimmed;
}

function hasForbiddenLedgerFragment(text) {
  const lower = String(text ?? '').toLowerCase();
  return FORBIDDEN_LEDGER_FRAGMENTS.some((frag) => lower.includes(frag));
}

function stableSortValue(value) {
  if (Array.isArray(value)) return value.map(stableSortValue);
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = stableSortValue(value[key]);
    }
    return out;
  }
  return value;
}

export function canonicalizeReportFilters(filters) {
  if (!isPlainObject(filters)) return '{}';
  return JSON.stringify(stableSortValue(filters));
}

export function engineForLocalReportPath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const lower = rawPath.trim().toLowerCase();
  if (lower.endsWith('.sqlite') || lower.endsWith('.sqlite3') || lower.endsWith('.db')) return 'sqlite';
  if (lower.endsWith('.duckdb')) return 'duckdb';
  if (lower.endsWith('.parquet')) return 'parquet';
  if (lower.endsWith('.csv')) return 'csv';
  return null;
}

export function validateWorkspaceRelativeReportPath(rawPath) {
  if (typeof rawPath !== 'string') {
    return { ok: false, error: 'sourcePath must be a workspace-relative string path' };
  }
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 1024) {
    return { ok: false, error: 'sourcePath must be a non-empty path within 1024 characters' };
  }
  if (
    trimmed.includes('\0')
    || trimmed.includes('\\')
    || /^[A-Za-z]:/.test(trimmed)
    || trimmed.startsWith('/')
    || STRICT_CONTROL_CHAR_RE.test(trimmed)
  ) {
    return { ok: false, error: 'sourcePath must be a safe workspace-relative POSIX path' };
  }
  const segments = trimmed.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return { ok: false, error: 'sourcePath must not contain path traversal or empty segments' };
  }
  const fileName = segments[segments.length - 1].toLowerCase();
  const matchedExt = REPORT_LOCAL_DATA_EXTENSIONS.find((ext) => fileName.endsWith(ext));
  if (!matchedExt || !LOCAL_EXT_SET.has(matchedExt)) {
    return {
      ok: false,
      error: `Unsupported data file extension; allowed: ${REPORT_LOCAL_DATA_EXTENSIONS.join(', ')}`,
    };
  }
  const engine = engineForLocalReportPath(fileName);
  return {
    ok: true,
    path: trimmed,
    segments,
    extension: matchedExt,
    engine,
  };
}

export function utf8ByteLength(text) {
  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 3;
}

export function validateSafeWorkspaceRelativePath(rawPath, { label = 'path', allowedExtensions = null } = {}) {
  if (typeof rawPath !== 'string') {
    return { ok: false, error: `${label} must be a workspace-relative string path` };
  }
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 1024) {
    return { ok: false, error: `${label} must be a non-empty path within 1024 characters` };
  }
  if (
    trimmed.includes('\0')
    || trimmed.includes('\\')
    || /^[A-Za-z]:/.test(trimmed)
    || trimmed.startsWith('/')
    || STRICT_CONTROL_CHAR_RE.test(trimmed)
    || containsUnsafeHtmlOrScript(trimmed)
  ) {
    return { ok: false, error: `${label} must be a safe workspace-relative POSIX path` };
  }
  const segments = trimmed.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return { ok: false, error: `${label} must not contain path traversal or empty segments` };
  }
  if (Array.isArray(allowedExtensions) && allowedExtensions.length > 0) {
    const fileName = segments[segments.length - 1].toLowerCase();
    const matched = allowedExtensions.find((ext) => fileName.endsWith(ext));
    if (!matched) {
      return { ok: false, error: `${label} must end with one of: ${allowedExtensions.join(', ')}` };
    }
  }
  return { ok: true, path: trimmed, segments };
}

export function validateSafeRelativeUrl(rawUrl, { requiredPrefix = null } = {}) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null;
  if (trimmed.includes('..') || trimmed.includes('\\') || /\s/.test(trimmed) || STRICT_CONTROL_CHAR_RE.test(trimmed)) {
    return null;
  }
  if (containsUnsafeHtmlOrScript(trimmed) || hasForbiddenLedgerFragment(trimmed)) return null;
  if (requiredPrefix && !trimmed.startsWith(requiredPrefix)) return null;
  return trimmed;
}
