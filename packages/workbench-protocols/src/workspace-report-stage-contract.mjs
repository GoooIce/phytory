/**
 * Shared pure protocol contract for ADR-0016 Workspace Report Stage (`工作区报表台`),
 * Preset Reports (`预设报表`), and Read-Only Stage Actions (`舞台动作`).
 *
 * Guarantees:
 * - Pure zero-dependency ESM module shared across browser workbench, host `workbench/dsh/`,
 *   desktop `apps/desktop/src/domain-packs/`, and Node protocol tests.
 * - Strictly domain-neutral MIT base (ADR-0008); zero third-party UI framework brand strings.
 * - Strictly read-only & fail-closed on mutating SQL, multi-statement injection, comments hiding
 *   writes, undeclared filters, unregistered stage actions, or raw HTML/script payloads.
 */
import { COMPOSED_VIEW_BLOCK_KINDS } from './canvas-view-control.mjs';

export const WORKSPACE_REPORT_STAGE_SCHEMA_VERSION_V1 = 'workspace-report-stage/1';
export const WORKSPACE_REPORT_STAGE_SCHEMA_VERSION = 'workspace-report-stage/2';
export const WORKSPACE_REPORT_STAGE_COMPAT_SCHEMA_VERSIONS = Object.freeze([
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION_V1,
  WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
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
  'phytory:stage-send-canvas',
]);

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
export const MAX_ISOLATED_PANEL_MESSAGE_BYTES = 128 * 1024;
export const MAX_STAGE_CONTEXT_CHIP_BYTES = 8 * 1024;
export const MAX_CANVAS_REPLAY_CONTEXT_BYTES = 16 * 1024;
export const MAX_VARIABLE_DICTIONARY_ENTRIES = 10_000;
export const MAX_STAGE_VIEWS = 32;

export const PACK_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const REPORT_ID_RE = /^[a-z0-9][a-z0-9._:-]{0,127}$/i;
export const REPORT_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const FILTER_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;
export const PACK_STAGE_ACTION_NAME_RE = /^([a-z0-9][a-z0-9-]{0,63}):([a-z][a-z0-9_]{0,63})$/;

const COMPAT_SCHEMA_VERSION_SET = new Set(WORKSPACE_REPORT_STAGE_COMPAT_SCHEMA_VERSIONS);
const BASE_STAGE_ACTION_SET = new Set(BASE_STAGE_ACTIONS);
const FILTER_TYPE_SET = new Set(REPORT_FILTER_TYPES);
const CARD_SPAN_SET = new Set(REPORT_CARD_SPANS);
const CARD_KIND_SET = new Set(REPORT_CARD_KINDS);
const CARD_STATUS_SET = new Set(REPORT_CARD_STATUSES);
const BLOCK_KIND_SET = new Set(REPORT_STAGE_BLOCK_KINDS);
const LOCAL_EXT_SET = new Set(REPORT_LOCAL_DATA_EXTENSIONS);
const ISOLATED_PANEL_EVENT_SET = new Set(ISOLATED_PANEL_RETURN_EVENT_TYPES);
const VARIABLE_DATA_TYPE_SET = new Set([
  'string',
  'number',
  'integer',
  'boolean',
  'categorical',
  'ordinal',
  'date',
  'datetime',
  'id',
  'unknown',
]);
const KPI_TONE_SET = new Set(['neutral', 'ok', 'warn', 'danger']);
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const VARIABLE_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/;

const EXTENSION_TYPE_RE = /^[a-z0-9][a-z0-9._:-]{0,127}$/i;
const BLOCK_ID_RE = /^[a-zA-Z0-9._:-]{1,64}$/;
const PARAM_PROP_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
// eslint-disable-next-line no-control-regex
const STRICT_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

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

const FORBIDDEN_SQL_KEYWORD_SET = new Set(FORBIDDEN_SQL_KEYWORDS);
const FORBIDDEN_COMMENT_KEYWORD_RE = new RegExp(`\\b(?:${FORBIDDEN_SQL_KEYWORDS.join('|')})\\b`, 'i');

const FORBIDDEN_DYNAMIC_KEYS = new Set([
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

const FILTER_DEF_ALLOWED_KEYS = new Set([
  'key',
  'label',
  'type',
  'required',
  'defaultValue',
  'options',
  'min',
  'max',
  'step',
  'maxItems',
  'maxLength',
  'placeholder',
  'description',
]);

const DOMAIN_PRESET_ALLOWED_KEYS = new Set([
  'id',
  'packId',
  'title',
  'description',
  'badge',
  'category',
  'span',
  'stageViewId',
  'subscribesTo',
  'mode',
  'endpoint',
  'method',
  'timeoutMs',
  'isolatedPanelUrl',
  'panelId',
  'workspaceSignals',
  'datasetRequirements',
  'requiredDatasets',
  'filters',
  'readOnly',
  'writesTruth',
  'writesLedger',
]);

const LOCAL_PRESET_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'id',
  'title',
  'description',
  'badge',
  'span',
  'stageViewId',
  'subscribesTo',
  'analysisIndexId',
  'source',
  'sourcePath',
  'engine',
  'sql',
  'sqlParams',
  'filters',
  'maxRows',
  'view',
  'chart',
  'table',
  'readOnly',
  'writesTruth',
  'writesLedger',
]);

const SUBSCRIBES_TO_ALLOWED_KEYS = new Set([
  'sharedFilters',
  'focusEntity',
  'focusEntityKey',
  'respectsSemanticMissing',
  'missingCodeColumns',
]);

const STAGE_VIEW_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'id',
  'title',
  'description',
  'order',
  'sharedFilters',
  'focusEntityKey',
  'focusEntityLabel',
  'excludeSemanticMissingDefault',
  'kpiStrip',
  'cards',
  'analysisIndexId',
  'variableDictionaryId',
  'workspaceSignals',
  'readOnly',
  'writesTruth',
  'writesLedger',
]);

const WORKSPACE_STAGE_CONFIG_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'defaultViewId',
  'sharedFilters',
  'focusEntityKey',
  'focusEntityLabel',
  'excludeSemanticMissingDefault',
  'stageViews',
  'analysisIndex',
  'analysisIndexes',
  'variableDictionary',
  'variableDictionaries',
  'readOnly',
  'writesTruth',
  'writesLedger',
]);

const ANALYSIS_INDEX_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'id',
  'title',
  'description',
  'indexPath',
  'path',
  'engine',
  'indexFingerprint',
  'fingerprint',
  'builtAt',
  'builderScript',
  'sourceFiles',
  'tables',
  'variableDictionaryPath',
  'readOnly',
  'writesTruth',
  'writesLedger',
]);

const VARIABLE_DICT_ALLOWED_KEYS = new Set([
  'schemaVersion',
  'id',
  'title',
  'description',
  'version',
  'defaultMissingCodes',
  'variables',
  'readOnly',
  'writesTruth',
  'writesLedger',
]);

const VARIABLE_ENTRY_ALLOWED_KEYS = new Set([
  'name',
  'label',
  'labelEn',
  'group',
  'form',
  'dataType',
  'unit',
  'description',
  'valueLabels',
  'missingCodes',
  'useDefaultMissingCodes',
  'table',
]);

const MISSING_CODE_DEF_ALLOWED_KEYS = new Set([
  'code',
  'label',
  'description',
  'category',
]);

const STAGE_ACTION_DEF_ALLOWED_KEYS = new Set([
  'name',
  'packId',
  'actionName',
  'title',
  'label',
  'description',
  'targetReportId',
  'targetPanelId',
  'parameters',
  'readOnly',
  'writesTruth',
  'writesLedger',
  'mutatesWorkspace',
]);

const ALLOWED_FLAT_PARAM_TYPES = new Set([
  'string',
  'number',
  'integer',
  'boolean',
  'array',
]);

const ALLOWED_PRIMITIVE_PARAM_TYPES = new Set([
  'string',
  'number',
  'integer',
  'boolean',
]);

const ALLOWED_PARAM_SCHEMA_KEYS = new Set([
  'type',
  'description',
  'enum',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'maxItems',
  'items',
]);

const BLOCK_ALLOWED_KEYS = new Set([
  'id',
  'kind',
  'title',
  'markdown',
  'payload',
  'source',
  'extensionType',
  'extension_type',
]);

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasUnsafeTree(root, { maxDepth = 16, maxNodes = 4000, forbidDynamicKeys = false } = {}) {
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

function cleanShortString(value, maxLength, { allowMultiline = false } = {}) {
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

export function validateReportSlug(slug) {
  if (typeof slug !== 'string') {
    return { ok: false, error: 'Report preset slug must be a string' };
  }
  const trimmed = slug.trim();
  if (!trimmed || !REPORT_SLUG_RE.test(trimmed)) {
    return {
      ok: false,
      error: `Invalid report preset slug "${String(slug)}": must match ${REPORT_SLUG_RE.source}`,
    };
  }
  return { ok: true, slug: trimmed };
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

/**
 * Strict read-only single-statement SQL validator allowing only `SELECT` or `WITH ... SELECT`.
 * Rejects multi-statement semicolons, comments hiding writes, unclosed literals/comments,
 * and any mutating or privileged SQL keywords.
 */
export function validateReadOnlyReportSql(sql) {
  if (typeof sql !== 'string') {
    return { ok: false, error: 'SQL query must be a string' };
  }
  if (sql.includes('\0')) {
    return { ok: false, error: 'SQL query must not contain NUL bytes' };
  }
  const trimmed = sql.trim();
  if (!trimmed) {
    return { ok: false, error: 'SQL query must be non-empty' };
  }
  if (trimmed.length > MAX_SQL_LENGTH) {
    return { ok: false, error: `SQL query exceeds maximum length of ${MAX_SQL_LENGTH} characters` };
  }

  const tokens = [];
  const params = [];
  const seenParams = new Set();
  let hasPositionalParams = false;
  let parenDepth = 0;
  let i = 0;
  const len = trimmed.length;
  let cleanedSql = '';

  while (i < len) {
    const ch = trimmed[i];
    const next = i + 1 < len ? trimmed[i + 1] : '';

    // Whitespace
    if (/\s/.test(ch)) {
      cleanedSql += ch;
      i += 1;
      continue;
    }

    // Line comment `-- ...`
    if (ch === '-' && next === '-') {
      const start = i + 2;
      let end = start;
      while (end < len && trimmed[end] !== '\n' && trimmed[end] !== '\r') end += 1;
      const commentBody = trimmed.slice(start, end);
      if (commentBody.includes(';') || FORBIDDEN_COMMENT_KEYWORD_RE.test(commentBody)) {
        return { ok: false, error: 'SQL comment must not contain mutating keywords or statement separators' };
      }
      cleanedSql += ' ';
      i = end;
      continue;
    }

    // Block comment `/* ... */`
    if (ch === '/' && next === '*') {
      if (trimmed[i + 2] === '!') {
        return { ok: false, error: 'Executable SQL conditional comments are not permitted' };
      }
      const closeIdx = trimmed.indexOf('*/', i + 2);
      if (closeIdx === -1) {
        return { ok: false, error: 'Unclosed SQL block comment' };
      }
      const commentBody = trimmed.slice(i + 2, closeIdx);
      if (commentBody.includes(';') || FORBIDDEN_COMMENT_KEYWORD_RE.test(commentBody)) {
        return { ok: false, error: 'SQL comment must not contain mutating keywords or statement separators' };
      }
      cleanedSql += ' ';
      i = closeIdx + 2;
      continue;
    }

    // Single-quoted string literal `'...'`
    if (ch === '\'') {
      let end = i + 1;
      let closed = false;
      while (end < len) {
        if (trimmed[end] === '\'') {
          if (trimmed[end + 1] === '\'') {
            end += 2;
            continue;
          }
          closed = true;
          end += 1;
          break;
        }
        end += 1;
      }
      if (!closed) {
        return { ok: false, error: 'Unclosed SQL string literal' };
      }
      const raw = trimmed.slice(i, end);
      tokens.push({ type: 'string', raw, depth: parenDepth });
      cleanedSql += raw;
      i = end;
      continue;
    }

    // Double-quoted or backtick identifier
    if (ch === '"' || ch === '`') {
      const quote = ch;
      let end = i + 1;
      let closed = false;
      while (end < len) {
        if (trimmed[end] === quote) {
          if (trimmed[end + 1] === quote) {
            end += 2;
            continue;
          }
          closed = true;
          end += 1;
          break;
        }
        end += 1;
      }
      if (!closed) {
        return { ok: false, error: 'Unclosed quoted SQL identifier' };
      }
      const raw = trimmed.slice(i, end);
      tokens.push({ type: 'ident', raw, depth: parenDepth });
      cleanedSql += raw;
      i = end;
      continue;
    }

    // Bracket-quoted identifier `[...]` (SQLite compatibility)
    if (ch === '[') {
      const closeIdx = trimmed.indexOf(']', i + 1);
      if (closeIdx === -1) {
        return { ok: false, error: 'Unclosed bracketed SQL identifier' };
      }
      const raw = trimmed.slice(i, closeIdx + 1);
      tokens.push({ type: 'ident', raw, depth: parenDepth });
      cleanedSql += raw;
      i = closeIdx + 1;
      continue;
    }

    // Semicolon
    if (ch === ';') {
      tokens.push({ type: 'semi', raw: ';', depth: parenDepth });
      i += 1;
      continue;
    }

    // Parentheses
    if (ch === '(') {
      parenDepth += 1;
      tokens.push({ type: 'lparen', raw: '(', depth: parenDepth });
      cleanedSql += '(';
      i += 1;
      continue;
    }
    if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth < 0) {
        return { ok: false, error: 'Unbalanced closing parenthesis in SQL query' };
      }
      tokens.push({ type: 'rparen', raw: ')', depth: parenDepth });
      cleanedSql += ')';
      i += 1;
      continue;
    }

    // Cast operator `::`
    if (ch === ':' && next === ':') {
      tokens.push({ type: 'op', raw: '::', depth: parenDepth });
      cleanedSql += '::';
      i += 2;
      continue;
    }

    // Named parameter `:name` or `$name`
    if ((ch === ':' || ch === '$') && /[A-Za-z_]/.test(next)) {
      let end = i + 2;
      while (end < len && /[A-Za-z0-9_]/.test(trimmed[end])) end += 1;
      const raw = trimmed.slice(i, end);
      const paramName = raw.slice(1);
      if (!FILTER_KEY_RE.test(paramName)) {
        return { ok: false, error: `Invalid SQL parameter name: ${raw}` };
      }
      if (!seenParams.has(paramName)) {
        seenParams.add(paramName);
        params.push(paramName);
      }
      tokens.push({ type: 'param', raw, name: paramName, depth: parenDepth });
      cleanedSql += raw;
      i = end;
      continue;
    }

    // Positional parameter `?`
    if (ch === '?') {
      hasPositionalParams = true;
      tokens.push({ type: 'positional_param', raw: '?', depth: parenDepth });
      cleanedSql += '?';
      i += 1;
      continue;
    }

    // Identifier / Keyword word
    if (/[A-Za-z_]/.test(ch)) {
      let end = i + 1;
      while (end < len && /[A-Za-z0-9_]/.test(trimmed[end])) end += 1;
      const raw = trimmed.slice(i, end);
      const upper = raw.toUpperCase();
      tokens.push({ type: 'word', raw, upper, depth: parenDepth });
      cleanedSql += raw;
      i = end;
      continue;
    }

    // Number or operator / punctuation
    tokens.push({ type: 'punct', raw: ch, depth: parenDepth });
    cleanedSql += ch;
    i += 1;
  }

  if (parenDepth !== 0) {
    return { ok: false, error: 'Unbalanced parentheses in SQL query' };
  }
  if (tokens.length === 0) {
    return { ok: false, error: 'SQL query contains no executable tokens' };
  }

  // Semicolon rule: at most one optional trailing semicolon at the very end
  let semiCount = 0;
  for (let idx = 0; idx < tokens.length; idx += 1) {
    if (tokens[idx].type === 'semi') {
      semiCount += 1;
      if (semiCount > 1 || idx !== tokens.length - 1) {
        return { ok: false, error: 'Multiple SQL statements (semicolons) are not allowed' };
      }
    }
  }

  const effectiveTokens = semiCount === 1 ? tokens.slice(0, -1) : tokens;
  if (effectiveTokens.length === 0) {
    return { ok: false, error: 'SQL query must be a non-empty SELECT statement' };
  }

  // Reject any forbidden mutating or privileged keyword anywhere in the statement
  for (const tok of effectiveTokens) {
    if (tok.type === 'word' && FORBIDDEN_SQL_KEYWORD_SET.has(tok.upper)) {
      return { ok: false, error: `Forbidden SQL keyword "${tok.upper}" in read-only report query` };
    }
  }

  // Leading keyword must be SELECT or WITH (... SELECT)
  const first = effectiveTokens[0];
  if (first.type !== 'word' || (first.upper !== 'SELECT' && first.upper !== 'WITH')) {
    return {
      ok: false,
      error: 'Read-only report SQL must start with SELECT or WITH ... SELECT',
    };
  }

  if (first.upper === 'WITH') {
    const hasTopLevelSelect = effectiveTokens.some(
      (tok, idx) => idx > 0 && tok.depth === 0 && tok.type === 'word' && tok.upper === 'SELECT',
    );
    if (!hasTopLevelSelect) {
      return {
        ok: false,
        error: 'WITH statement must terminate in a top-level SELECT query',
      };
    }
  }

  return {
    ok: true,
    sql: cleanedSql.trim(),
    params,
    hasPositionalParams,
  };
}

function utf8ByteLength(text) {
  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 3;
}

function validateSafeWorkspaceRelativePath(rawPath, { label = 'path', allowedExtensions = null } = {}) {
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

function validateFocusEntityObject(raw, { label = 'focusedEntity', allowNull = true } = {}) {
  if (raw === null) {
    return allowNull
      ? { ok: true, entity: null }
      : { ok: false, error: `${label} cannot be null` };
  }
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { maxDepth: 4, maxNodes: 32, forbidDynamicKeys: true })) {
    return { ok: false, error: `${label} must be a safe plain object` };
  }
  for (const k of Object.keys(raw)) {
    if (k !== 'key' && k !== 'value' && k !== 'label') {
      return { ok: false, error: `${label} contains unsupported field "${k}"` };
    }
  }
  const key = typeof raw.key === 'string' ? raw.key.trim() : '';
  if (!key || !FILTER_KEY_RE.test(key)) {
    return { ok: false, error: `${label}.key must match ${FILTER_KEY_RE.source}` };
  }
  let value;
  if (typeof raw.value === 'string') {
    value = cleanShortString(raw.value, 128);
  } else if (typeof raw.value === 'number' && Number.isFinite(raw.value)) {
    value = String(raw.value);
  }
  if (!value) {
    return { ok: false, error: `${label}.value must be a safe non-empty string or finite number` };
  }
  let entityLabel;
  if (raw.label !== undefined) {
    entityLabel = cleanShortString(raw.label, 160);
    if (!entityLabel) {
      return { ok: false, error: `${label}.label is invalid` };
    }
  }
  return {
    ok: true,
    entity: {
      key,
      value,
      ...(entityLabel ? { label: entityLabel } : {}),
    },
  };
}

function validateSharedFilterValueLoose(key, val) {
  if (val === null) return { ok: true, value: null };
  if (typeof val === 'boolean') return { ok: true, value: val };
  if (typeof val === 'number' && Number.isFinite(val)) return { ok: true, value: val };
  if (typeof val === 'string') {
    if (val.length > 256 || STRICT_CONTROL_CHAR_RE.test(val) || containsUnsafeHtmlOrScript(val)) {
      return { ok: false, error: `Filter "${key}" contains unsafe or oversized string value` };
    }
    return { ok: true, value: val.trim() };
  }
  if (Array.isArray(val)) {
    if (val.length === 2 && typeof val[0] === 'number' && typeof val[1] === 'number') {
      if (!Number.isFinite(val[0]) || !Number.isFinite(val[1]) || val[0] > val[1]) {
        return { ok: false, error: `Range filter "${key}" bounds must be finite with min <= max` };
      }
      return { ok: true, value: { min: val[0], max: val[1] } };
    }
    if (val.length > 100) {
      return { ok: false, error: `Filter "${key}" array exceeds max 100 items` };
    }
    const out = [];
    const seen = new Set();
    for (const item of val) {
      if (typeof item !== 'string') {
        return { ok: false, error: `Filter "${key}" multiselect values must be strings` };
      }
      const clean = cleanShortString(item, 128);
      if (!clean) {
        return { ok: false, error: `Filter "${key}" contains unsafe string option` };
      }
      if (seen.has(clean)) {
        return { ok: false, error: `Filter "${key}" contains duplicate value "${clean}"` };
      }
      seen.add(clean);
      out.push(clean);
    }
    return { ok: true, value: out };
  }
  if (isPlainObject(val)) {
    for (const rk of Object.keys(val)) {
      if (rk !== 'min' && rk !== 'max') {
        return { ok: false, error: `Range filter "${key}" contains unsupported field "${rk}"` };
      }
    }
    const hasMin = val.min !== undefined && val.min !== null;
    const hasMax = val.max !== undefined && val.max !== null;
    if (!hasMin && !hasMax) {
      return { ok: false, error: `Range filter "${key}" must specify min and/or max` };
    }
    const out = {};
    if (hasMin) {
      if (typeof val.min !== 'number' || !Number.isFinite(val.min)) {
        return { ok: false, error: `Range filter "${key}".min must be a finite number` };
      }
      out.min = val.min;
    }
    if (hasMax) {
      if (typeof val.max !== 'number' || !Number.isFinite(val.max)) {
        return { ok: false, error: `Range filter "${key}".max must be a finite number` };
      }
      out.max = val.max;
    }
    if (out.min !== undefined && out.max !== undefined && out.min > out.max) {
      return { ok: false, error: `Range filter "${key}" min (${out.min}) cannot exceed max (${out.max})` };
    }
    return { ok: true, value: out };
  }
  return { ok: false, error: `Filter "${key}" has unsupported value type` };
}

function validateSharedFiltersMap(rawFilters, { label = 'sharedFilters', filterDefs = null } = {}) {
  if (!isPlainObject(rawFilters) || hasUnsafeTree(rawFilters, { maxDepth: 6, maxNodes: 512, forbidDynamicKeys: true })) {
    return { ok: false, error: `${label} must be a safe plain object` };
  }
  if (containsUnsafeHtmlOrScript(rawFilters)) {
    return { ok: false, error: `${label} contains unsafe HTML or script content` };
  }
  const entries = Object.entries(rawFilters);
  if (entries.length > MAX_REPORT_FILTERS) {
    return { ok: false, error: `${label} supports at most ${MAX_REPORT_FILTERS} filter entries` };
  }
  if (Array.isArray(filterDefs) && filterDefs.length > 0) {
    const checked = validateReportFilterValues(filterDefs, rawFilters);
    if (!checked.ok) return { ok: false, error: checked.error };
    return { ok: true, filters: checked.values };
  }
  const normalized = {};
  for (const [k, v] of entries) {
    if (!FILTER_KEY_RE.test(k)) {
      return { ok: false, error: `Invalid filter key "${k}" in ${label}` };
    }
    const valCheck = validateSharedFilterValueLoose(k, v);
    if (!valCheck.ok) return { ok: false, error: valCheck.error };
    normalized[k] = valCheck.value;
  }
  return { ok: true, filters: normalized };
}

export function validateReportSubscribesTo(raw) {
  if (raw === undefined || raw === null) {
    return { ok: true, subscribesTo: undefined };
  }
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { maxDepth: 6, maxNodes: 256, forbidDynamicKeys: true })) {
    return { ok: false, error: 'subscribesTo must be a safe plain object' };
  }
  for (const k of Object.keys(raw)) {
    if (!SUBSCRIBES_TO_ALLOWED_KEYS.has(k)) {
      return { ok: false, error: `subscribesTo contains unsupported field "${k}"` };
    }
  }
  const out = {};
  if (raw.sharedFilters !== undefined) {
    if (!Array.isArray(raw.sharedFilters) || raw.sharedFilters.length > MAX_REPORT_FILTERS) {
      return { ok: false, error: `subscribesTo.sharedFilters must be an array (<= ${MAX_REPORT_FILTERS})` };
    }
    const keys = [];
    const seen = new Set();
    for (const item of raw.sharedFilters) {
      const clean = typeof item === 'string' ? item.trim() : '';
      if (!clean || !FILTER_KEY_RE.test(clean)) {
        return { ok: false, error: `subscribesTo.sharedFilters contains invalid key "${String(item)}"` };
      }
      if (!seen.has(clean)) {
        seen.add(clean);
        keys.push(clean);
      }
    }
    out.sharedFilters = keys;
  }
  if (raw.focusEntity !== undefined) {
    if (typeof raw.focusEntity !== 'boolean') {
      return { ok: false, error: 'subscribesTo.focusEntity must be a boolean' };
    }
    out.focusEntity = raw.focusEntity;
  }
  if (raw.focusEntityKey !== undefined) {
    const cleanKey = typeof raw.focusEntityKey === 'string' ? raw.focusEntityKey.trim() : '';
    if (!cleanKey || !FILTER_KEY_RE.test(cleanKey)) {
      return { ok: false, error: `subscribesTo.focusEntityKey "${String(raw.focusEntityKey)}" is invalid` };
    }
    out.focusEntityKey = cleanKey;
    if (out.focusEntity === undefined) out.focusEntity = true;
  }
  if (raw.respectsSemanticMissing !== undefined) {
    if (typeof raw.respectsSemanticMissing !== 'boolean') {
      return { ok: false, error: 'subscribesTo.respectsSemanticMissing must be a boolean' };
    }
    out.respectsSemanticMissing = raw.respectsSemanticMissing;
  } else {
    out.respectsSemanticMissing = true;
  }
  if (raw.missingCodeColumns !== undefined) {
    if (!Array.isArray(raw.missingCodeColumns) || raw.missingCodeColumns.length > 64) {
      return { ok: false, error: 'subscribesTo.missingCodeColumns must be an array (<= 64)' };
    }
    const cols = [];
    const seen = new Set();
    for (const col of raw.missingCodeColumns) {
      const cleanCol = typeof col === 'string' ? col.trim() : '';
      if (!cleanCol || !VARIABLE_NAME_RE.test(cleanCol)) {
        return { ok: false, error: `subscribesTo.missingCodeColumns contains invalid column "${String(col)}"` };
      }
      if (!seen.has(cleanCol)) {
        seen.add(cleanCol);
        cols.push(cleanCol);
      }
    }
    out.missingCodeColumns = cols;
  }
  return { ok: true, subscribesTo: out };
}

function validateSemanticMissingCodeEntry(raw, label) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return { ok: false, error: `${label} must be a finite number` };
    }
    return { ok: true, entry: { code: raw } };
  }
  if (typeof raw === 'string') {
    const clean = cleanShortString(raw, 64);
    if (!clean) return { ok: false, error: `${label} string code is invalid` };
    return { ok: true, entry: { code: clean } };
  }
  if (isPlainObject(raw)) {
    if (hasUnsafeTree(raw, { maxDepth: 4, maxNodes: 32, forbidDynamicKeys: true })) {
      return { ok: false, error: `${label} contains unsafe keys` };
    }
    for (const k of Object.keys(raw)) {
      if (!MISSING_CODE_DEF_ALLOWED_KEYS.has(k)) {
        return { ok: false, error: `${label} contains unsupported field "${k}"` };
      }
    }
    let code;
    if (typeof raw.code === 'number' && Number.isFinite(raw.code)) {
      code = raw.code;
    } else if (typeof raw.code === 'string') {
      code = cleanShortString(raw.code, 64);
    }
    if (code === undefined || code === null) {
      return { ok: false, error: `${label}.code must be a finite number or safe non-empty string` };
    }
    const out = { code };
    if (raw.label !== undefined) {
      const cleanLabel = cleanShortString(raw.label, 120);
      if (!cleanLabel) return { ok: false, error: `${label}.label is invalid` };
      out.label = cleanLabel;
    }
    if (raw.description !== undefined) {
      const desc = cleanShortString(raw.description, 240);
      if (!desc) return { ok: false, error: `${label}.description is invalid` };
      out.description = desc;
    }
    if (raw.category !== undefined) {
      const cat = cleanShortString(raw.category, 64);
      if (!cat) return { ok: false, error: `${label}.category is invalid` };
      out.category = cat;
    }
    return { ok: true, entry: out };
  }
  return { ok: false, error: `${label} must be a finite number, string, or { code, label? } object` };
}

function validateMissingCodesList(rawList, label) {
  if (rawList === undefined || rawList === null) return { ok: true, codes: [] };
  if (!Array.isArray(rawList) || rawList.length > 64) {
    return { ok: false, error: `${label} must be an array (<= 64)` };
  }
  const codes = [];
  const seen = new Set();
  for (let i = 0; i < rawList.length; i += 1) {
    const check = validateSemanticMissingCodeEntry(rawList[i], `${label}[${i}]`);
    if (!check.ok) return { ok: false, error: check.error };
    const dedupeKey = `${typeof check.entry.code}:${String(check.entry.code)}`;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      codes.push(check.entry);
    }
  }
  return { ok: true, codes };
}

function validateVariableDictionaryEntry(raw, index) {
  const labelPrefix = `variables[${index}]`;
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { maxDepth: 6, maxNodes: 600, forbidDynamicKeys: true })) {
    return { ok: false, error: `${labelPrefix} must be a safe plain object` };
  }
  for (const k of Object.keys(raw)) {
    if (!VARIABLE_ENTRY_ALLOWED_KEYS.has(k)) {
      return { ok: false, error: `${labelPrefix} contains unsupported field "${k}"` };
    }
  }
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || !VARIABLE_NAME_RE.test(name)) {
    return { ok: false, error: `${labelPrefix}.name "${String(raw.name)}" is invalid` };
  }
  const label = cleanShortString(raw.label ?? name, 200);
  if (!label) {
    return { ok: false, error: `${labelPrefix} ("${name}") has invalid label` };
  }
  const out = { name, label };
  if (raw.labelEn !== undefined && raw.labelEn !== null && raw.labelEn !== '') {
    const labelEn = cleanShortString(raw.labelEn, 200);
    if (!labelEn) return { ok: false, error: `${labelPrefix} ("${name}").labelEn is invalid` };
    out.labelEn = labelEn;
  }
  if (raw.group !== undefined && raw.group !== null && raw.group !== '') {
    const group = cleanShortString(raw.group, 120);
    if (!group) return { ok: false, error: `${labelPrefix} ("${name}").group is invalid` };
    out.group = group;
  }
  if (raw.form !== undefined && raw.form !== null && raw.form !== '') {
    const form = cleanShortString(raw.form, 120);
    if (!form) return { ok: false, error: `${labelPrefix} ("${name}").form is invalid` };
    out.form = form;
  }
  if (raw.dataType !== undefined && raw.dataType !== null) {
    const dt = typeof raw.dataType === 'string' ? raw.dataType.trim().toLowerCase() : '';
    if (!VARIABLE_DATA_TYPE_SET.has(dt)) {
      return { ok: false, error: `${labelPrefix} ("${name}").dataType "${String(raw.dataType)}" is unsupported` };
    }
    out.dataType = dt;
  }
  if (raw.unit !== undefined && raw.unit !== null && raw.unit !== '') {
    const unit = cleanShortString(raw.unit, 64);
    if (!unit) return { ok: false, error: `${labelPrefix} ("${name}").unit is invalid` };
    out.unit = unit;
  }
  if (raw.description !== undefined && raw.description !== null && raw.description !== '') {
    const desc = cleanShortString(raw.description, 500, { allowMultiline: true });
    if (!desc) return { ok: false, error: `${labelPrefix} ("${name}").description is invalid` };
    out.description = desc;
  }
  if (raw.table !== undefined && raw.table !== null && raw.table !== '') {
    const tbl = typeof raw.table === 'string' ? raw.table.trim() : '';
    if (!tbl || !VARIABLE_NAME_RE.test(tbl)) {
      return { ok: false, error: `${labelPrefix} ("${name}").table is invalid` };
    }
    out.table = tbl;
  }
  if (raw.valueLabels !== undefined && raw.valueLabels !== null) {
    if (!isPlainObject(raw.valueLabels)) {
      return { ok: false, error: `${labelPrefix} ("${name}").valueLabels must be a plain object` };
    }
    const entries = Object.entries(raw.valueLabels);
    if (entries.length > 256) {
      return { ok: false, error: `${labelPrefix} ("${name}").valueLabels exceeds max 256 entries` };
    }
    const cleanLabels = {};
    for (const [vk, vv] of entries) {
      const cleanKey = cleanShortString(vk, 64);
      const cleanVal = cleanShortString(typeof vv === 'number' && Number.isFinite(vv) ? String(vv) : vv, 200);
      if (!cleanKey || !cleanVal) {
        return { ok: false, error: `${labelPrefix} ("${name}").valueLabels contains invalid key/value` };
      }
      cleanLabels[cleanKey] = cleanVal;
    }
    out.valueLabels = cleanLabels;
  }
  if (raw.missingCodes !== undefined) {
    const mcCheck = validateMissingCodesList(raw.missingCodes, `${labelPrefix} ("${name}").missingCodes`);
    if (!mcCheck.ok) return { ok: false, error: mcCheck.error };
    out.missingCodes = mcCheck.codes;
  }
  if (raw.useDefaultMissingCodes !== undefined) {
    if (typeof raw.useDefaultMissingCodes !== 'boolean') {
      return { ok: false, error: `${labelPrefix} ("${name}").useDefaultMissingCodes must be a boolean` };
    }
    out.useDefaultMissingCodes = raw.useDefaultMissingCodes;
  }
  return { ok: true, entry: out };
}

/**
 * Validate a domain-neutral Variable Dictionary with value labels and Semantic Missing Codes (ADR-0020).
 */
export function validateVariableDictionary(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Variable dictionary must be a JSON object' };
  }
  for (const k of Object.getOwnPropertyNames(raw)) {
    if (k === '__proto__' || k === 'prototype' || k === 'constructor' || FORBIDDEN_DYNAMIC_KEYS.has(k)) {
      return { ok: false, error: 'Variable dictionary contains forbidden keys' };
    }
    if (!VARIABLE_DICT_ALLOWED_KEYS.has(k)) {
      return { ok: false, error: `Variable dictionary contains unsupported field "${k}"` };
    }
  }
  if (raw.readOnly === false || raw.writesTruth === true || raw.writesLedger === true) {
    return { ok: false, error: 'Variable dictionary must be strictly read-only' };
  }
  if (raw.schemaVersion !== undefined) {
    if (typeof raw.schemaVersion !== 'string' || !COMPAT_SCHEMA_VERSION_SET.has(raw.schemaVersion.trim())) {
      return { ok: false, error: `Unsupported variable dictionary schemaVersion "${String(raw.schemaVersion)}"` };
    }
  }
  const id = raw.id !== undefined ? (typeof raw.id === 'string' ? raw.id.trim() : '') : 'default';
  if (!id || !REPORT_ID_RE.test(id)) {
    return { ok: false, error: `Invalid variable dictionary id "${String(raw.id)}"` };
  }
  const title = raw.title !== undefined ? cleanShortString(raw.title, 160) : id;
  if (!title) {
    return { ok: false, error: `Variable dictionary "${id}" has invalid title` };
  }
  let description;
  if (raw.description !== undefined) {
    description = cleanShortString(raw.description, 500, { allowMultiline: true });
    if (!description) return { ok: false, error: `Variable dictionary "${id}" has invalid description` };
  }
  let version;
  if (raw.version !== undefined) {
    version = cleanShortString(String(raw.version), 64);
    if (!version) return { ok: false, error: `Variable dictionary "${id}" has invalid version` };
  }
  const defaultMcCheck = validateMissingCodesList(raw.defaultMissingCodes, 'defaultMissingCodes');
  if (!defaultMcCheck.ok) return { ok: false, error: defaultMcCheck.error };

  if (!Array.isArray(raw.variables)) {
    return { ok: false, error: 'Variable dictionary requires a variables array' };
  }
  if (raw.variables.length > MAX_VARIABLE_DICTIONARY_ENTRIES) {
    return { ok: false, error: `Variable dictionary exceeds max ${MAX_VARIABLE_DICTIONARY_ENTRIES} variables` };
  }
  const variables = [];
  const seenNames = new Set();
  for (let i = 0; i < raw.variables.length; i += 1) {
    const entryCheck = validateVariableDictionaryEntry(raw.variables[i], i);
    if (!entryCheck.ok) return { ok: false, error: entryCheck.error };
    const lowerName = entryCheck.entry.name.toLowerCase();
    if (seenNames.has(lowerName)) {
      return { ok: false, error: `Duplicate variable name "${entryCheck.entry.name}" in variable dictionary` };
    }
    seenNames.add(lowerName);
    variables.push(entryCheck.entry);
  }
  return {
    ok: true,
    dictionary: {
      schemaVersion: raw.schemaVersion ? raw.schemaVersion.trim() : WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
      id,
      title,
      ...(description ? { description } : {}),
      ...(version ? { version } : {}),
      defaultMissingCodes: defaultMcCheck.codes,
      variables,
      readOnly: true,
    },
  };
}

/**
 * Resolve effective semantic missing code primitives for a given column name from a Variable Dictionary.
 */
export function resolveVariableMissingCodes(dictionary, columnName) {
  if (!dictionary || typeof columnName !== 'string' || !columnName.trim()) return [];
  const target = columnName.trim().toLowerCase();
  const vars = Array.isArray(dictionary.variables) ? dictionary.variables : [];
  const found = vars.find((v) => typeof v?.name === 'string' && v.name.toLowerCase() === target);
  if (!found) return [];
  const defaults = Array.isArray(dictionary.defaultMissingCodes) ? dictionary.defaultMissingCodes : [];
  const explicit = Array.isArray(found.missingCodes) ? found.missingCodes : [];
  const includeDefaults = found.useDefaultMissingCodes !== undefined
    ? found.useDefaultMissingCodes
    : (explicit.length === 0 && found.dataType !== 'id' && found.dataType !== 'boolean' && found.dataType !== 'date' && found.dataType !== 'datetime');
  const combined = [...(includeDefaults ? defaults : []), ...explicit];
  const out = [];
  const seen = new Set();
  for (const item of combined) {
    const code = isPlainObject(item) ? item.code : item;
    if (typeof code !== 'number' && typeof code !== 'string') continue;
    if (typeof code === 'number' && !Number.isFinite(code)) continue;
    const key = `${typeof code}:${String(code)}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(code);
    }
  }
  return out;
}

/**
 * Validate an explicit read-only Analysis Index manifest (ADR-0020).
 */
export function validateAnalysisIndexManifest(raw) {
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { maxDepth: 8, maxNodes: 4000, forbidDynamicKeys: true })) {
    return { ok: false, error: 'Analysis index manifest must be a safe JSON object' };
  }
  for (const k of Object.keys(raw)) {
    if (!ANALYSIS_INDEX_ALLOWED_KEYS.has(k)) {
      return { ok: false, error: `Analysis index manifest contains unsupported field "${k}"` };
    }
  }
  if (raw.readOnly === false || raw.writesTruth === true || raw.writesLedger === true) {
    return { ok: false, error: 'Analysis index manifest must be strictly read-only' };
  }
  if (raw.schemaVersion !== undefined) {
    if (typeof raw.schemaVersion !== 'string' || !COMPAT_SCHEMA_VERSION_SET.has(raw.schemaVersion.trim())) {
      return { ok: false, error: `Unsupported analysis index schemaVersion "${String(raw.schemaVersion)}"` };
    }
  }
  const id = raw.id !== undefined ? (typeof raw.id === 'string' ? raw.id.trim() : '') : 'default';
  if (!id || !REPORT_ID_RE.test(id)) {
    return { ok: false, error: `Invalid analysis index id "${String(raw.id)}"` };
  }
  const rawIndexPath = raw.indexPath ?? raw.path;
  const pathCheck = validateWorkspaceRelativeReportPath(rawIndexPath);
  if (!pathCheck.ok) {
    return { ok: false, error: `Analysis index "${id}": ${pathCheck.error}` };
  }
  if (raw.engine !== undefined && raw.engine !== pathCheck.engine) {
    return { ok: false, error: `Analysis index "${id}": engine "${String(raw.engine)}" does not match indexPath (${pathCheck.engine})` };
  }
  const rawFp = raw.indexFingerprint ?? raw.fingerprint;
  const indexFingerprint = cleanShortString(rawFp, 160);
  if (!indexFingerprint) {
    return { ok: false, error: `Analysis index "${id}" requires a safe non-empty indexFingerprint` };
  }
  let title;
  if (raw.title !== undefined) {
    title = cleanShortString(raw.title, 160);
    if (!title) return { ok: false, error: `Analysis index "${id}" has invalid title` };
  }
  let description;
  if (raw.description !== undefined) {
    description = cleanShortString(raw.description, 500, { allowMultiline: true });
    if (!description) return { ok: false, error: `Analysis index "${id}" has invalid description` };
  }
  let builtAt;
  if (raw.builtAt !== undefined) {
    builtAt = cleanShortString(raw.builtAt, 64);
    if (!builtAt) return { ok: false, error: `Analysis index "${id}" has invalid builtAt` };
  }
  let builderScript;
  if (raw.builderScript !== undefined) {
    const bsCheck = validateSafeWorkspaceRelativePath(raw.builderScript, { label: 'builderScript' });
    if (!bsCheck.ok) return { ok: false, error: `Analysis index "${id}": ${bsCheck.error}` };
    builderScript = bsCheck.path;
  }
  let variableDictionaryPath;
  if (raw.variableDictionaryPath !== undefined) {
    const vdCheck = validateSafeWorkspaceRelativePath(raw.variableDictionaryPath, {
      label: 'variableDictionaryPath',
      allowedExtensions: ['.json'],
    });
    if (!vdCheck.ok) return { ok: false, error: `Analysis index "${id}": ${vdCheck.error}` };
    variableDictionaryPath = vdCheck.path;
  }

  let sourceFiles;
  if (raw.sourceFiles !== undefined) {
    if (!Array.isArray(raw.sourceFiles) || raw.sourceFiles.length > 128) {
      return { ok: false, error: `Analysis index "${id}".sourceFiles must be an array (<= 128)` };
    }
    sourceFiles = [];
    for (let i = 0; i < raw.sourceFiles.length; i += 1) {
      const sf = raw.sourceFiles[i];
      if (!isPlainObject(sf)) {
        return { ok: false, error: `Analysis index "${id}".sourceFiles[${i}] must be a plain object` };
      }
      for (const sk of Object.keys(sf)) {
        if (!['path', 'sha256', 'fingerprint', 'sizeBytes', 'mtimeMs', 'role'].includes(sk)) {
          return { ok: false, error: `Analysis index "${id}".sourceFiles[${i}] has unsupported field "${sk}"` };
        }
      }
      const spCheck = validateSafeWorkspaceRelativePath(sf.path, { label: `sourceFiles[${i}].path` });
      if (!spCheck.ok) return { ok: false, error: `Analysis index "${id}": ${spCheck.error}` };
      const entry = { path: spCheck.path };
      if (sf.sha256 !== undefined) {
        const hex = typeof sf.sha256 === 'string' ? sf.sha256.trim().toLowerCase() : '';
        if (!SHA256_HEX_RE.test(hex)) {
          return { ok: false, error: `Analysis index "${id}".sourceFiles[${i}].sha256 must be a 64-char hex digest` };
        }
        entry.sha256 = hex;
      }
      if (sf.fingerprint !== undefined) {
        const fp = cleanShortString(sf.fingerprint, 128);
        if (!fp) return { ok: false, error: `Analysis index "${id}".sourceFiles[${i}].fingerprint is invalid` };
        entry.fingerprint = fp;
      }
      if (sf.sizeBytes !== undefined) {
        if (!Number.isInteger(sf.sizeBytes) || sf.sizeBytes < 0) {
          return { ok: false, error: `Analysis index "${id}".sourceFiles[${i}].sizeBytes must be a non-negative integer` };
        }
        entry.sizeBytes = sf.sizeBytes;
      }
      if (sf.mtimeMs !== undefined) {
        if (typeof sf.mtimeMs !== 'number' || !Number.isFinite(sf.mtimeMs) || sf.mtimeMs < 0) {
          return { ok: false, error: `Analysis index "${id}".sourceFiles[${i}].mtimeMs must be a non-negative finite number` };
        }
        entry.mtimeMs = sf.mtimeMs;
      }
      if (sf.role !== undefined) {
        const role = cleanShortString(sf.role, 64);
        if (!role) return { ok: false, error: `Analysis index "${id}".sourceFiles[${i}].role is invalid` };
        entry.role = role;
      }
      sourceFiles.push(entry);
    }
  }

  let tables;
  if (raw.tables !== undefined) {
    if (!Array.isArray(raw.tables) || raw.tables.length > 128) {
      return { ok: false, error: `Analysis index "${id}".tables must be an array (<= 128)` };
    }
    tables = [];
    const seenTables = new Set();
    for (let i = 0; i < raw.tables.length; i += 1) {
      const t = raw.tables[i];
      if (typeof t === 'string') {
        const name = t.trim();
        if (!name || !VARIABLE_NAME_RE.test(name)) {
          return { ok: false, error: `Analysis index "${id}".tables[${i}] invalid table name` };
        }
        if (!seenTables.has(name)) {
          seenTables.add(name);
          tables.push({ name, kind: 'table' });
        }
      } else if (isPlainObject(t)) {
        for (const tk of Object.keys(t)) {
          if (!['name', 'kind', 'description', 'rowCount', 'primaryKey'].includes(tk)) {
            return { ok: false, error: `Analysis index "${id}".tables[${i}] has unsupported field "${tk}"` };
          }
        }
        const name = typeof t.name === 'string' ? t.name.trim() : '';
        if (!name || !VARIABLE_NAME_RE.test(name)) {
          return { ok: false, error: `Analysis index "${id}".tables[${i}].name is invalid` };
        }
        const kind = t.kind !== undefined ? String(t.kind).trim() : 'table';
        if (!['table', 'view', 'summary', 'binned'].includes(kind)) {
          return { ok: false, error: `Analysis index "${id}".tables[${i}].kind "${kind}" is unsupported` };
        }
        const outT = { name, kind };
        if (t.description !== undefined) {
          const td = cleanShortString(t.description, 240);
          if (!td) return { ok: false, error: `Analysis index "${id}".tables[${i}].description is invalid` };
          outT.description = td;
        }
        if (t.rowCount !== undefined) {
          if (!Number.isInteger(t.rowCount) || t.rowCount < 0) {
            return { ok: false, error: `Analysis index "${id}".tables[${i}].rowCount must be a non-negative integer` };
          }
          outT.rowCount = t.rowCount;
        }
        if (t.primaryKey !== undefined) {
          const pk = typeof t.primaryKey === 'string' ? t.primaryKey.trim() : '';
          if (!pk || !VARIABLE_NAME_RE.test(pk)) {
            return { ok: false, error: `Analysis index "${id}".tables[${i}].primaryKey is invalid` };
          }
          outT.primaryKey = pk;
        }
        if (!seenTables.has(name)) {
          seenTables.add(name);
          tables.push(outT);
        }
      } else {
        return { ok: false, error: `Analysis index "${id}".tables[${i}] must be a string or object` };
      }
    }
  }

  return {
    ok: true,
    index: {
      schemaVersion: raw.schemaVersion ? raw.schemaVersion.trim() : WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
      id,
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      indexPath: pathCheck.path,
      engine: pathCheck.engine,
      indexFingerprint,
      ...(builtAt ? { builtAt } : {}),
      ...(builderScript ? { builderScript } : {}),
      ...(sourceFiles ? { sourceFiles } : {}),
      ...(tables ? { tables } : {}),
      ...(variableDictionaryPath ? { variableDictionaryPath } : {}),
      readOnly: true,
    },
  };
}

/**
 * Validate a declarative Workspace Report Stage view (`stageViews[]`, ADR-0020).
 */
export function validateStageViewDef(raw) {
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { maxDepth: 8, maxNodes: 2000, forbidDynamicKeys: true })) {
    return { ok: false, error: 'Stage view definition must be a safe JSON object' };
  }
  for (const k of Object.keys(raw)) {
    if (!STAGE_VIEW_ALLOWED_KEYS.has(k)) {
      return { ok: false, error: `Stage view definition contains unsupported field "${k}"` };
    }
  }
  if (raw.readOnly === false || raw.writesTruth === true || raw.writesLedger === true) {
    return { ok: false, error: 'Stage views must be strictly read-only' };
  }
  if (raw.schemaVersion !== undefined) {
    if (typeof raw.schemaVersion !== 'string' || !COMPAT_SCHEMA_VERSION_SET.has(raw.schemaVersion.trim())) {
      return { ok: false, error: `Unsupported stage view schemaVersion "${String(raw.schemaVersion)}"` };
    }
  }
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || !REPORT_ID_RE.test(id)) {
    return { ok: false, error: `Invalid stage view id "${String(raw.id)}"` };
  }
  const title = cleanShortString(raw.title, 120);
  if (!title) {
    return { ok: false, error: `Stage view "${id}" requires a safe non-empty title` };
  }
  let description;
  if (raw.description !== undefined) {
    description = cleanShortString(raw.description, 400, { allowMultiline: true });
    if (!description) return { ok: false, error: `Stage view "${id}" has invalid description` };
  }
  let order;
  if (raw.order !== undefined) {
    if (!Number.isInteger(raw.order) || raw.order < -1000 || raw.order > 1000) {
      return { ok: false, error: `Stage view "${id}".order must be an integer between -1000 and 1000` };
    }
    order = raw.order;
  }
  const sharedFiltersCheck = validateReportFilterDefs(raw.sharedFilters);
  if (!sharedFiltersCheck.ok) {
    return { ok: false, error: `Stage view "${id}".sharedFilters: ${sharedFiltersCheck.error}` };
  }
  let focusEntityKey;
  if (raw.focusEntityKey !== undefined) {
    const cleanKey = typeof raw.focusEntityKey === 'string' ? raw.focusEntityKey.trim() : '';
    if (!cleanKey || !FILTER_KEY_RE.test(cleanKey)) {
      return { ok: false, error: `Stage view "${id}".focusEntityKey is invalid` };
    }
    focusEntityKey = cleanKey;
  }
  let focusEntityLabel;
  if (raw.focusEntityLabel !== undefined) {
    focusEntityLabel = cleanShortString(raw.focusEntityLabel, 80);
    if (!focusEntityLabel) return { ok: false, error: `Stage view "${id}".focusEntityLabel is invalid` };
  }
  let excludeSemanticMissingDefault;
  if (raw.excludeSemanticMissingDefault !== undefined) {
    if (typeof raw.excludeSemanticMissingDefault !== 'boolean') {
      return { ok: false, error: `Stage view "${id}".excludeSemanticMissingDefault must be a boolean` };
    }
    excludeSemanticMissingDefault = raw.excludeSemanticMissingDefault;
  }
  let kpiStrip;
  if (raw.kpiStrip !== undefined && raw.kpiStrip !== null) {
    if (!isPlainObject(raw.kpiStrip)) {
      return { ok: false, error: `Stage view "${id}".kpiStrip must be a plain object` };
    }
    for (const kk of Object.keys(raw.kpiStrip)) {
      if (kk !== 'reportId' && kk !== 'items' && kk !== 'title') {
        return { ok: false, error: `Stage view "${id}".kpiStrip contains unsupported field "${kk}"` };
      }
    }
    const ks = {};
    if (raw.kpiStrip.reportId !== undefined) {
      const rId = typeof raw.kpiStrip.reportId === 'string' ? raw.kpiStrip.reportId.trim() : '';
      if (!rId || !REPORT_ID_RE.test(rId)) {
        return { ok: false, error: `Stage view "${id}".kpiStrip.reportId is invalid` };
      }
      ks.reportId = rId;
    }
    if (raw.kpiStrip.title !== undefined) {
      const kt = cleanShortString(raw.kpiStrip.title, 120);
      if (!kt) return { ok: false, error: `Stage view "${id}".kpiStrip.title is invalid` };
      ks.title = kt;
    }
    if (raw.kpiStrip.items !== undefined) {
      if (!Array.isArray(raw.kpiStrip.items) || raw.kpiStrip.items.length > 12) {
        return { ok: false, error: `Stage view "${id}".kpiStrip.items must be an array (<= 12)` };
      }
      ks.items = [];
      for (let i = 0; i < raw.kpiStrip.items.length; i += 1) {
        const it = raw.kpiStrip.items[i];
        if (!isPlainObject(it)) {
          return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}] must be a plain object` };
        }
        for (const ik of Object.keys(it)) {
          if (!['id', 'label', 'reportId', 'field', 'unit', 'format', 'note'].includes(ik)) {
            return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}] has unsupported field "${ik}"` };
          }
        }
        const itemId = it.id !== undefined ? String(it.id).trim() : `kpi-${i + 1}`;
        if (!BLOCK_ID_RE.test(itemId)) {
          return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}].id is invalid` };
        }
        const itemLabel = cleanShortString(it.label, 120);
        if (!itemLabel) {
          return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}].label is invalid` };
        }
        const outItem = { id: itemId, label: itemLabel };
        if (it.reportId !== undefined) {
          const ir = typeof it.reportId === 'string' ? it.reportId.trim() : '';
          if (!ir || !REPORT_ID_RE.test(ir)) {
            return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}].reportId is invalid` };
          }
          outItem.reportId = ir;
        }
        if (it.field !== undefined) {
          const fld = typeof it.field === 'string' ? it.field.trim() : '';
          if (!fld || !VARIABLE_NAME_RE.test(fld)) {
            return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}].field is invalid` };
          }
          outItem.field = fld;
        }
        if (it.unit !== undefined) {
          const unit = cleanShortString(it.unit, 32);
          if (!unit) return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}].unit is invalid` };
          outItem.unit = unit;
        }
        if (it.format !== undefined) {
          const fmt = cleanShortString(it.format, 32);
          if (!fmt) return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}].format is invalid` };
          outItem.format = fmt;
        }
        if (it.note !== undefined) {
          const note = cleanShortString(it.note, 160);
          if (!note) return { ok: false, error: `Stage view "${id}".kpiStrip.items[${i}].note is invalid` };
          outItem.note = note;
        }
        ks.items.push(outItem);
      }
    }
    kpiStrip = ks;
  }

  let cards;
  if (raw.cards !== undefined) {
    if (!Array.isArray(raw.cards) || raw.cards.length > 64) {
      return { ok: false, error: `Stage view "${id}".cards must be an array (<= 64)` };
    }
    cards = [];
    const seenCardIds = new Set();
    for (let i = 0; i < raw.cards.length; i += 1) {
      const c = raw.cards[i];
      if (!isPlainObject(c)) {
        return { ok: false, error: `Stage view "${id}".cards[${i}] must be a plain object` };
      }
      for (const ck of Object.keys(c)) {
        if (!['reportId', 'span', 'order', 'hidden'].includes(ck)) {
          return { ok: false, error: `Stage view "${id}".cards[${i}] contains unsupported field "${ck}"` };
        }
      }
      const reportId = typeof c.reportId === 'string' ? c.reportId.trim() : '';
      if (!reportId || !REPORT_ID_RE.test(reportId)) {
        return { ok: false, error: `Stage view "${id}".cards[${i}].reportId is invalid` };
      }
      if (seenCardIds.has(reportId)) {
        return { ok: false, error: `Stage view "${id}" has duplicate card "${reportId}"` };
      }
      seenCardIds.add(reportId);
      const outCard = { reportId };
      if (c.span !== undefined) {
        const sp = typeof c.span === 'string' ? c.span.trim() : '';
        if (!CARD_SPAN_SET.has(sp)) {
          return { ok: false, error: `Stage view "${id}".cards[${i}].span "${String(c.span)}" is invalid` };
        }
        outCard.span = sp;
      }
      if (c.order !== undefined) {
        if (!Number.isInteger(c.order) || c.order < -1000 || c.order > 1000) {
          return { ok: false, error: `Stage view "${id}".cards[${i}].order must be an integer` };
        }
        outCard.order = c.order;
      }
      if (c.hidden !== undefined) {
        if (typeof c.hidden !== 'boolean') {
          return { ok: false, error: `Stage view "${id}".cards[${i}].hidden must be a boolean` };
        }
        outCard.hidden = c.hidden;
      }
      cards.push(outCard);
    }
  }

  let analysisIndexId;
  if (raw.analysisIndexId !== undefined) {
    const clean = typeof raw.analysisIndexId === 'string' ? raw.analysisIndexId.trim() : '';
    if (!clean || !REPORT_ID_RE.test(clean)) {
      return { ok: false, error: `Stage view "${id}".analysisIndexId is invalid` };
    }
    analysisIndexId = clean;
  }
  let variableDictionaryId;
  if (raw.variableDictionaryId !== undefined) {
    const clean = typeof raw.variableDictionaryId === 'string' ? raw.variableDictionaryId.trim() : '';
    if (!clean || !REPORT_ID_RE.test(clean)) {
      return { ok: false, error: `Stage view "${id}".variableDictionaryId is invalid` };
    }
    variableDictionaryId = clean;
  }
  let workspaceSignals;
  if (raw.workspaceSignals !== undefined) {
    if (!Array.isArray(raw.workspaceSignals) || raw.workspaceSignals.length > 32) {
      return { ok: false, error: `Stage view "${id}".workspaceSignals must be an array (<= 32)` };
    }
    workspaceSignals = [];
    for (const sig of raw.workspaceSignals) {
      const clean = cleanShortString(sig, 128);
      if (!clean) return { ok: false, error: `Stage view "${id}" has invalid workspaceSignal` };
      workspaceSignals.push(clean);
    }
  }

  return {
    ok: true,
    stageView: {
      id,
      title,
      ...(description ? { description } : {}),
      ...(order !== undefined ? { order } : {}),
      sharedFilters: sharedFiltersCheck.filters,
      ...(focusEntityKey ? { focusEntityKey } : {}),
      ...(focusEntityLabel ? { focusEntityLabel } : {}),
      ...(excludeSemanticMissingDefault !== undefined ? { excludeSemanticMissingDefault } : {}),
      ...(kpiStrip ? { kpiStrip } : {}),
      ...(cards ? { cards } : {}),
      ...(analysisIndexId ? { analysisIndexId } : {}),
      ...(variableDictionaryId ? { variableDictionaryId } : {}),
      ...(workspaceSignals ? { workspaceSignals } : {}),
      readOnly: true,
    },
  };
}

/**
 * Validate a workspace stage orchestration config (`.phytory/reports/stage.json`, ADR-0020).
 */
export function validateWorkspaceStageConfig(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Workspace stage config must be a JSON object' };
  }
  for (const k of Object.getOwnPropertyNames(raw)) {
    if (k === '__proto__' || k === 'prototype' || k === 'constructor' || FORBIDDEN_DYNAMIC_KEYS.has(k)) {
      return { ok: false, error: 'Workspace stage config contains forbidden keys' };
    }
    if (!WORKSPACE_STAGE_CONFIG_ALLOWED_KEYS.has(k)) {
      return { ok: false, error: `Workspace stage config contains unsupported field "${k}"` };
    }
  }
  if (raw.readOnly === false || raw.writesTruth === true || raw.writesLedger === true) {
    return { ok: false, error: 'Workspace stage config must be strictly read-only' };
  }
  if (raw.schemaVersion !== undefined) {
    if (typeof raw.schemaVersion !== 'string' || !COMPAT_SCHEMA_VERSION_SET.has(raw.schemaVersion.trim())) {
      return { ok: false, error: `Unsupported stage config schemaVersion "${String(raw.schemaVersion)}"` };
    }
  }
  let defaultViewId;
  if (raw.defaultViewId !== undefined && raw.defaultViewId !== null) {
    const clean = typeof raw.defaultViewId === 'string' ? raw.defaultViewId.trim() : '';
    if (!clean || !REPORT_ID_RE.test(clean)) {
      return { ok: false, error: `Invalid defaultViewId "${String(raw.defaultViewId)}"` };
    }
    defaultViewId = clean;
  }
  const sharedFiltersCheck = validateReportFilterDefs(raw.sharedFilters);
  if (!sharedFiltersCheck.ok) {
    return { ok: false, error: `Workspace stage config sharedFilters: ${sharedFiltersCheck.error}` };
  }
  let focusEntityKey;
  if (raw.focusEntityKey !== undefined && raw.focusEntityKey !== null) {
    const cleanKey = typeof raw.focusEntityKey === 'string' ? raw.focusEntityKey.trim() : '';
    if (!cleanKey || !FILTER_KEY_RE.test(cleanKey)) {
      return { ok: false, error: 'Workspace stage config focusEntityKey is invalid' };
    }
    focusEntityKey = cleanKey;
  }
  let focusEntityLabel;
  if (raw.focusEntityLabel !== undefined && raw.focusEntityLabel !== null) {
    focusEntityLabel = cleanShortString(raw.focusEntityLabel, 80);
    if (!focusEntityLabel) return { ok: false, error: 'Workspace stage config focusEntityLabel is invalid' };
  }
  let excludeSemanticMissingDefault = true;
  if (raw.excludeSemanticMissingDefault !== undefined) {
    if (typeof raw.excludeSemanticMissingDefault !== 'boolean') {
      return { ok: false, error: 'Workspace stage config excludeSemanticMissingDefault must be a boolean' };
    }
    excludeSemanticMissingDefault = raw.excludeSemanticMissingDefault;
  }

  const stageViews = [];
  if (raw.stageViews !== undefined) {
    if (!Array.isArray(raw.stageViews) || raw.stageViews.length > MAX_STAGE_VIEWS) {
      return { ok: false, error: `stageViews must be an array (<= ${MAX_STAGE_VIEWS})` };
    }
    const seenViewIds = new Set();
    for (const v of raw.stageViews) {
      const check = validateStageViewDef(v);
      if (!check.ok) return { ok: false, error: check.error };
      if (seenViewIds.has(check.stageView.id)) {
        return { ok: false, error: `Duplicate stageView id "${check.stageView.id}"` };
      }
      seenViewIds.add(check.stageView.id);
      stageViews.push(check.stageView);
    }
  }

  const analysisIndexes = [];
  if (raw.analysisIndex !== undefined && raw.analysisIndex !== null) {
    const check = validateAnalysisIndexManifest(raw.analysisIndex);
    if (!check.ok) return { ok: false, error: check.error };
    analysisIndexes.push(check.index);
  }
  if (raw.analysisIndexes !== undefined) {
    if (!Array.isArray(raw.analysisIndexes) || raw.analysisIndexes.length > 16) {
      return { ok: false, error: 'analysisIndexes must be an array (<= 16)' };
    }
    for (const idx of raw.analysisIndexes) {
      const check = validateAnalysisIndexManifest(idx);
      if (!check.ok) return { ok: false, error: check.error };
      analysisIndexes.push(check.index);
    }
  }

  const variableDictionaries = [];
  if (raw.variableDictionary !== undefined && raw.variableDictionary !== null) {
    const check = validateVariableDictionary(raw.variableDictionary);
    if (!check.ok) return { ok: false, error: check.error };
    variableDictionaries.push(check.dictionary);
  }
  if (raw.variableDictionaries !== undefined) {
    if (!Array.isArray(raw.variableDictionaries) || raw.variableDictionaries.length > 16) {
      return { ok: false, error: 'variableDictionaries must be an array (<= 16)' };
    }
    for (const dict of raw.variableDictionaries) {
      const check = validateVariableDictionary(dict);
      if (!check.ok) return { ok: false, error: check.error };
      variableDictionaries.push(check.dictionary);
    }
  }

  return {
    ok: true,
    config: {
      schemaVersion: raw.schemaVersion ? raw.schemaVersion.trim() : WORKSPACE_REPORT_STAGE_SCHEMA_VERSION,
      ...(defaultViewId ? { defaultViewId } : {}),
      sharedFilters: sharedFiltersCheck.filters,
      ...(focusEntityKey ? { focusEntityKey } : {}),
      ...(focusEntityLabel ? { focusEntityLabel } : {}),
      excludeSemanticMissingDefault,
      stageViews,
      ...(analysisIndexes.length > 0 ? { analysisIndexes } : {}),
      ...(variableDictionaries.length > 0 ? { variableDictionaries } : {}),
      readOnly: true,
    },
  };
}

function validateTypedFilterValue(def, value) {
  if (def.type === 'select') {
    if (typeof value !== 'string') {
      return { ok: false, error: `Filter "${def.key}" expects a string option value` };
    }
    const allowed = def.options.some((opt) => opt.value === value);
    if (!allowed) {
      return { ok: false, error: `Filter "${def.key}" value "${value}" is not in allowed options` };
    }
    return { ok: true, value };
  }

  if (def.type === 'multiselect') {
    if (!Array.isArray(value)) {
      return { ok: false, error: `Filter "${def.key}" expects an array of option strings` };
    }
    const maxItems = typeof def.maxItems === 'number' ? def.maxItems : 100;
    if (value.length > maxItems) {
      return { ok: false, error: `Filter "${def.key}" exceeds maxItems (${maxItems})` };
    }
    const allowedSet = new Set(def.options.map((opt) => opt.value));
    const seen = new Set();
    const out = [];
    for (const item of value) {
      if (typeof item !== 'string' || !allowedSet.has(item)) {
        return { ok: false, error: `Filter "${def.key}" value "${String(item)}" is not in allowed options` };
      }
      if (seen.has(item)) {
        return { ok: false, error: `Filter "${def.key}" contains duplicate option "${item}"` };
      }
      seen.add(item);
      out.push(item);
    }
    return { ok: true, value: out };
  }

  if (def.type === 'boolean') {
    if (typeof value !== 'boolean') {
      return { ok: false, error: `Filter "${def.key}" expects a boolean value` };
    }
    return { ok: true, value };
  }

  if (def.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false, error: `Filter "${def.key}" expects a finite number` };
    }
    if (typeof def.min === 'number' && value < def.min) {
      return { ok: false, error: `Filter "${def.key}" must be >= ${def.min}` };
    }
    if (typeof def.max === 'number' && value > def.max) {
      return { ok: false, error: `Filter "${def.key}" must be <= ${def.max}` };
    }
    return { ok: true, value };
  }

  if (def.type === 'range') {
    let minVal;
    let maxVal;
    if (Array.isArray(value)) {
      if (value.length !== 2 || typeof value[0] !== 'number' || typeof value[1] !== 'number') {
        return { ok: false, error: `Range filter "${def.key}" tuple must be [min, max] finite numbers` };
      }
      minVal = value[0];
      maxVal = value[1];
    } else if (isPlainObject(value)) {
      for (const rk of Object.keys(value)) {
        if (rk !== 'min' && rk !== 'max') {
          return { ok: false, error: `Range filter "${def.key}" has unsupported field "${rk}"` };
        }
      }
      if (value.min !== undefined && value.min !== null) {
        if (typeof value.min !== 'number' || !Number.isFinite(value.min)) {
          return { ok: false, error: `Range filter "${def.key}".min must be a finite number` };
        }
        minVal = value.min;
      }
      if (value.max !== undefined && value.max !== null) {
        if (typeof value.max !== 'number' || !Number.isFinite(value.max)) {
          return { ok: false, error: `Range filter "${def.key}".max must be a finite number` };
        }
        maxVal = value.max;
      }
      if (minVal === undefined && maxVal === undefined) {
        return { ok: false, error: `Range filter "${def.key}" must include min and/or max` };
      }
    } else {
      return { ok: false, error: `Range filter "${def.key}" expects { min?, max? } or [min, max]` };
    }
    if ((minVal !== undefined && !Number.isFinite(minVal)) || (maxVal !== undefined && !Number.isFinite(maxVal))) {
      return { ok: false, error: `Range filter "${def.key}" bounds must be finite numbers` };
    }
    if (minVal !== undefined && maxVal !== undefined && minVal > maxVal) {
      return { ok: false, error: `Range filter "${def.key}" min (${minVal}) cannot exceed max (${maxVal})` };
    }
    if (typeof def.min === 'number' && ((minVal !== undefined && minVal < def.min) || (maxVal !== undefined && maxVal < def.min))) {
      return { ok: false, error: `Range filter "${def.key}" bounds must be >= ${def.min}` };
    }
    if (typeof def.max === 'number' && ((minVal !== undefined && minVal > def.max) || (maxVal !== undefined && maxVal > def.max))) {
      return { ok: false, error: `Range filter "${def.key}" bounds must be <= ${def.max}` };
    }
    return {
      ok: true,
      value: {
        ...(minVal !== undefined ? { min: minVal } : {}),
        ...(maxVal !== undefined ? { max: maxVal } : {}),
      },
    };
  }

  if (def.type === 'text') {
    if (typeof value !== 'string') {
      return { ok: false, error: `Filter "${def.key}" expects a string` };
    }
    const trimmed = value.trim();
    const maxLen = typeof def.maxLength === 'number' ? def.maxLength : 128;
    if (trimmed.length > maxLen) {
      return { ok: false, error: `Filter "${def.key}" exceeds max length of ${maxLen}` };
    }
    if (STRICT_CONTROL_CHAR_RE.test(trimmed) || containsUnsafeHtmlOrScript(trimmed)) {
      return { ok: false, error: `Filter "${def.key}" contains unsafe characters or markup` };
    }
    return { ok: true, value: trimmed };
  }

  return { ok: false, error: `Unsupported filter type "${String(def.type)}"` };
}

/**
 * Validate declarative report filter definitions (`select` | `boolean` | `text` | `number`).
 */
export function validateReportFilterDefs(filters) {
  if (filters === undefined || filters === null) {
    return { ok: true, filters: [] };
  }
  if (!Array.isArray(filters)) {
    return { ok: false, error: 'filters must be an array' };
  }
  if (filters.length > MAX_REPORT_FILTERS) {
    return { ok: false, error: `Too many report filters (max ${MAX_REPORT_FILTERS})` };
  }
  if (hasUnsafeTree(filters, { forbidDynamicKeys: true })) {
    return { ok: false, error: 'filters contain unsafe keys or non-finite values' };
  }

  const normalized = [];
  const seenKeys = new Set();

  for (const raw of filters) {
    if (!isPlainObject(raw)) {
      return { ok: false, error: 'Each filter definition must be a plain object' };
    }
    for (const k of Object.keys(raw)) {
      if (!FILTER_DEF_ALLOWED_KEYS.has(k)) {
        return { ok: false, error: `Unknown filter definition field "${k}"` };
      }
    }
    const key = typeof raw.key === 'string' ? raw.key.trim() : '';
    if (!key || !FILTER_KEY_RE.test(key)) {
      return { ok: false, error: `Invalid filter key "${String(raw.key)}"` };
    }
    if (seenKeys.has(key)) {
      return { ok: false, error: `Duplicate filter key "${key}"` };
    }
    seenKeys.add(key);

    const label = cleanShortString(raw.label ?? key, 120);
    if (!label) {
      return { ok: false, error: `Filter "${key}" requires a safe non-empty label` };
    }

    const type = typeof raw.type === 'string' ? raw.type.trim() : '';
    if (!FILTER_TYPE_SET.has(type)) {
      return { ok: false, error: `Filter "${key}" has unsupported type "${String(raw.type)}"` };
    }

    if (raw.required !== undefined && typeof raw.required !== 'boolean') {
      return { ok: false, error: `Filter "${key}".required must be a boolean` };
    }
    const required = raw.required === true;

    const def = { key, label, type, required };

    if (raw.description !== undefined) {
      const desc = cleanShortString(raw.description, 240);
      if (!desc) return { ok: false, error: `Filter "${key}".description is invalid` };
      def.description = desc;
    }

    if (type === 'select' || type === 'multiselect') {
      if (!Array.isArray(raw.options) || raw.options.length === 0 || raw.options.length > 100) {
        return { ok: false, error: `${type} filter "${key}" requires 1..100 options` };
      }
      const seenValues = new Set();
      const options = [];
      for (const opt of raw.options) {
        let optVal;
        let optLabel;
        if (typeof opt === 'string') {
          optVal = cleanShortString(opt, 128);
          optLabel = optVal;
        } else if (isPlainObject(opt)) {
          for (const okKey of Object.keys(opt)) {
            if (okKey !== 'value' && okKey !== 'label') {
              return { ok: false, error: `${type} filter "${key}" option has unknown field "${okKey}"` };
            }
          }
          optVal = cleanShortString(opt.value, 128);
          optLabel = opt.label !== undefined ? cleanShortString(opt.label, 128) : optVal;
        } else {
          return { ok: false, error: `${type} filter "${key}" option must be a string or { value, label }` };
        }
        if (!optVal || !optLabel) {
          return { ok: false, error: `${type} filter "${key}" contains invalid option value or label` };
        }
        if (seenValues.has(optVal)) {
          return { ok: false, error: `${type} filter "${key}" has duplicate option "${optVal}"` };
        }
        seenValues.add(optVal);
        options.push({ value: optVal, label: optLabel });
      }
      def.options = options;
      if (type === 'multiselect' && raw.maxItems !== undefined) {
        if (!Number.isInteger(raw.maxItems) || raw.maxItems < 1 || raw.maxItems > 100) {
          return { ok: false, error: `Multiselect filter "${key}".maxItems must be an integer between 1 and 100` };
        }
        def.maxItems = raw.maxItems;
      } else if (type === 'select' && raw.maxItems !== undefined) {
        return { ok: false, error: `Filter "${key}" of type "select" cannot declare maxItems` };
      }
    } else if (raw.options !== undefined || raw.maxItems !== undefined) {
      return { ok: false, error: `Filter "${key}" of type "${type}" cannot declare options` };
    }

    if (type === 'number' || type === 'range') {
      if (raw.min !== undefined) {
        if (typeof raw.min !== 'number' || !Number.isFinite(raw.min)) {
          return { ok: false, error: `${type} filter "${key}".min must be a finite number` };
        }
        def.min = raw.min;
      }
      if (raw.max !== undefined) {
        if (typeof raw.max !== 'number' || !Number.isFinite(raw.max)) {
          return { ok: false, error: `${type} filter "${key}".max must be a finite number` };
        }
        def.max = raw.max;
      }
      if (typeof def.min === 'number' && typeof def.max === 'number' && def.min > def.max) {
        return { ok: false, error: `${type} filter "${key}" min (${def.min}) cannot exceed max (${def.max})` };
      }
      if (raw.step !== undefined) {
        if (typeof raw.step !== 'number' || !Number.isFinite(raw.step) || raw.step <= 0) {
          return { ok: false, error: `${type} filter "${key}".step must be a positive finite number` };
        }
        def.step = raw.step;
      }
    } else if (raw.min !== undefined || raw.max !== undefined || raw.step !== undefined) {
      return { ok: false, error: `Filter "${key}" of type "${type}" cannot declare numeric bounds` };
    }

    if (type === 'text') {
      if (raw.maxLength !== undefined) {
        if (!Number.isInteger(raw.maxLength) || raw.maxLength < 1 || raw.maxLength > 256) {
          return { ok: false, error: `Text filter "${key}".maxLength must be an integer between 1 and 256` };
        }
        def.maxLength = raw.maxLength;
      }
      if (raw.placeholder !== undefined) {
        const placeholder = cleanShortString(raw.placeholder, 120);
        if (!placeholder) return { ok: false, error: `Text filter "${key}".placeholder is invalid` };
        def.placeholder = placeholder;
      }
    } else if (raw.maxLength !== undefined || raw.placeholder !== undefined) {
      return { ok: false, error: `Filter "${key}" of type "${type}" cannot declare text constraints` };
    }

    if (raw.defaultValue !== undefined && raw.defaultValue !== null) {
      const defaultCheck = validateTypedFilterValue(def, raw.defaultValue);
      if (!defaultCheck.ok) {
        return { ok: false, error: `Invalid defaultValue for filter "${key}": ${defaultCheck.error}` };
      }
      def.defaultValue = defaultCheck.value;
    }

    normalized.push(def);
  }

  return { ok: true, filters: normalized };
}

/**
 * Fail-closed validation and normalization of runtime filter values against filter definitions.
 */
export function validateReportFilterValues(filterDefs, rawValues) {
  const defsCheck = validateReportFilterDefs(filterDefs);
  if (!defsCheck.ok) {
    return { ok: false, error: defsCheck.error };
  }
  const defs = defsCheck.filters;
  const defByKey = new Map(defs.map((d) => [d.key, d]));

  let input = {};
  if (rawValues !== undefined && rawValues !== null) {
    if (!isPlainObject(rawValues) || hasUnsafeTree(rawValues, { forbidDynamicKeys: true })) {
      return { ok: false, error: 'Filter values must be a safe plain object' };
    }
    input = rawValues;
  }

  for (const key of Object.keys(input)) {
    if (!defByKey.has(key)) {
      return { ok: false, error: `Unknown filter key "${key}"` };
    }
  }

  const values = {};
  for (const def of defs) {
    const hasExplicit = Object.hasOwn(input, def.key) && input[def.key] !== undefined;
    const candidate = hasExplicit ? input[def.key] : def.defaultValue;

    if (
      candidate === undefined
      || candidate === null
      || (def.type === 'text' && candidate === '')
      || (def.type === 'multiselect' && Array.isArray(candidate) && candidate.length === 0)
    ) {
      if (def.required) {
        return { ok: false, error: `Missing required filter "${def.key}"` };
      }
      if (def.type === 'multiselect' && Array.isArray(candidate) && candidate.length === 0) {
        values[def.key] = [];
      }
      continue;
    }

    const check = validateTypedFilterValue(def, candidate);
    if (!check.ok) {
      return { ok: false, error: check.error };
    }
    if (def.type === 'text' && def.required && check.value === '') {
      return { ok: false, error: `Missing required filter "${def.key}"` };
    }
    values[def.key] = check.value;
  }

  return {
    ok: true,
    values,
    canonicalJson: canonicalizeReportFilters(values),
  };
}

function validateSafeRelativeUrl(rawUrl, { requiredPrefix = null } = {}) {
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

/**
 * Validate a domain pack `workbenchExtensions.reportPresets[]` item.
 */
export function validateDomainReportPreset(preset, {
  packId = '',
  hasSidecar = true,
  requireDeclaredSidecar = false,
} = {}) {
  if (!isPlainObject(preset)) {
    return { ok: false, error: 'Domain report preset must be a JSON object' };
  }
  if (hasUnsafeTree(preset, { forbidDynamicKeys: true })) {
    return { ok: false, error: 'Domain report preset contains forbidden or unsafe keys' };
  }
  for (const key of Object.keys(preset)) {
    if (!DOMAIN_PRESET_ALLOWED_KEYS.has(key)) {
      return { ok: false, error: `Domain report preset contains unsupported field "${key}"` };
    }
  }
  if (preset.readOnly === false || preset.writesTruth === true || preset.writesLedger === true) {
    return { ok: false, error: 'Domain report presets must be strictly read-only (readOnly: true)' };
  }

  const normalizedPackId = typeof packId === 'string' && packId.trim()
    ? packId.trim()
    : (typeof preset.packId === 'string' && preset.packId.trim() ? preset.packId.trim() : '');
  if (normalizedPackId && !PACK_ID_RE.test(normalizedPackId)) {
    return { ok: false, error: `Invalid packId "${normalizedPackId}"` };
  }
  if (
    typeof packId === 'string' && packId.trim()
    && typeof preset.packId === 'string' && preset.packId.trim()
    && packId.trim() !== preset.packId.trim()
  ) {
    return { ok: false, error: `Preset packId "${preset.packId}" does not match "${packId}"` };
  }

  const id = typeof preset.id === 'string' ? preset.id.trim() : '';
  if (!id || !REPORT_ID_RE.test(id)) {
    return { ok: false, error: `Invalid domain report preset id "${String(preset.id)}"` };
  }
  const title = cleanShortString(preset.title, 160);
  if (!title) {
    return { ok: false, error: `Domain report preset "${id}" requires a safe non-empty title` };
  }

  let description;
  if (preset.description !== undefined) {
    description = cleanShortString(preset.description, 500, { allowMultiline: true });
    if (!description) {
      return { ok: false, error: `Domain report preset "${id}" has an invalid description` };
    }
  }
  let badge;
  if (preset.badge !== undefined) {
    badge = cleanShortString(preset.badge, 64);
    if (!badge) return { ok: false, error: `Domain report preset "${id}" has an invalid badge` };
  }
  let category;
  if (preset.category !== undefined) {
    category = cleanShortString(preset.category, 64);
    if (!category) return { ok: false, error: `Domain report preset "${id}" has an invalid category` };
  }
  let span;
  if (preset.span !== undefined) {
    const cleanSpan = typeof preset.span === 'string' ? preset.span.trim() : '';
    if (!CARD_SPAN_SET.has(cleanSpan)) {
      return { ok: false, error: `Domain report preset "${id}" has unsupported span "${String(preset.span)}"` };
    }
    span = cleanSpan;
  }
  let stageViewId;
  if (preset.stageViewId !== undefined) {
    const cleanView = typeof preset.stageViewId === 'string' ? preset.stageViewId.trim() : '';
    if (!cleanView || !REPORT_ID_RE.test(cleanView)) {
      return { ok: false, error: `Domain report preset "${id}" has invalid stageViewId` };
    }
    stageViewId = cleanView;
  }
  const subCheck = validateReportSubscribesTo(preset.subscribesTo);
  if (!subCheck.ok) {
    return { ok: false, error: `Domain report preset "${id}": ${subCheck.error}` };
  }

  let workspaceSignals;
  if (preset.workspaceSignals !== undefined) {
    if (!Array.isArray(preset.workspaceSignals) || preset.workspaceSignals.length > 32) {
      return { ok: false, error: `Domain report preset "${id}".workspaceSignals must be an array (<= 32)` };
    }
    workspaceSignals = [];
    for (const sig of preset.workspaceSignals) {
      const clean = cleanShortString(sig, 128);
      if (!clean) return { ok: false, error: `Domain report preset "${id}" has invalid workspaceSignal` };
      workspaceSignals.push(clean);
    }
  }

  const rawDatasetReqs = preset.datasetRequirements ?? preset.requiredDatasets;
  let datasetRequirements;
  if (rawDatasetReqs !== undefined) {
    if (!Array.isArray(rawDatasetReqs) || rawDatasetReqs.length > 16) {
      return { ok: false, error: `Domain report preset "${id}".datasetRequirements must be an array (<= 16)` };
    }
    datasetRequirements = [];
    for (const reqId of rawDatasetReqs) {
      const clean = cleanShortString(reqId, 128);
      if (!clean) return { ok: false, error: `Domain report preset "${id}" has invalid dataset requirement id` };
      datasetRequirements.push(clean);
    }
  }

  const filtersCheck = validateReportFilterDefs(preset.filters);
  if (!filtersCheck.ok) {
    return { ok: false, error: `Domain report preset "${id}": ${filtersCheck.error}` };
  }

  const inferredMode = typeof preset.mode === 'string' && preset.mode.trim()
    ? preset.mode.trim()
    : (preset.isolatedPanelUrl || preset.panelId ? 'isolated-panel' : 'sidecar');

  if (inferredMode !== 'sidecar' && inferredMode !== 'isolated-panel') {
    return { ok: false, error: `Domain report preset "${id}" has unsupported mode "${inferredMode}"` };
  }

  if (inferredMode === 'sidecar') {
    const endpoint = validateSafeRelativeUrl(preset.endpoint);
    if (!endpoint) {
      return {
        ok: false,
        error: `Domain report preset "${id}" sidecar endpoint must be a safe relative path starting with /`,
      };
    }
    if (requireDeclaredSidecar && !hasSidecar) {
      return {
        ok: false,
        error: `Domain report preset "${id}" uses sidecar mode, but manifest declares no sidecar`,
      };
    }
    const method = preset.method === undefined ? 'POST' : String(preset.method).toUpperCase();
    if (method !== 'GET' && method !== 'POST') {
      return { ok: false, error: `Domain report preset "${id}" sidecar method must be GET or POST` };
    }
    const timeoutMs = preset.timeoutMs === undefined
      ? 10_000
      : (Number.isInteger(preset.timeoutMs) && preset.timeoutMs >= 500 && preset.timeoutMs <= 30_000
        ? preset.timeoutMs
        : null);
    if (timeoutMs === null) {
      return { ok: false, error: `Domain report preset "${id}".timeoutMs must be an integer between 500 and 30000` };
    }
    return {
      ok: true,
      preset: {
        id,
        ...(normalizedPackId ? { packId: normalizedPackId } : {}),
        title,
        ...(description ? { description } : {}),
        ...(badge ? { badge } : {}),
        ...(category ? { category } : {}),
        ...(span ? { span } : {}),
        ...(stageViewId ? { stageViewId } : {}),
        ...(subCheck.subscribesTo ? { subscribesTo: subCheck.subscribesTo } : {}),
        mode: 'sidecar',
        endpoint,
        method,
        timeoutMs,
        ...(workspaceSignals ? { workspaceSignals } : {}),
        ...(datasetRequirements ? { datasetRequirements } : {}),
        filters: filtersCheck.filters,
        readOnly: true,
      },
    };
  }

  // isolated-panel mode
  const panelPrefix = normalizedPackId ? `/domain-packs/${normalizedPackId}/` : '/';
  let isolatedPanelUrl = null;
  if (preset.isolatedPanelUrl !== undefined) {
    isolatedPanelUrl = validateSafeRelativeUrl(preset.isolatedPanelUrl, { requiredPrefix: panelPrefix });
    if (!isolatedPanelUrl) {
      return {
        ok: false,
        error: `Domain report preset "${id}".isolatedPanelUrl must be a safe path under ${panelPrefix}`,
      };
    }
  }
  let panelId = null;
  if (preset.panelId !== undefined) {
    panelId = cleanShortString(preset.panelId, 64);
    if (!panelId || !REPORT_ID_RE.test(panelId)) {
      return { ok: false, error: `Domain report preset "${id}".panelId is invalid` };
    }
  }
  if (!isolatedPanelUrl && !panelId) {
    return {
      ok: false,
      error: `Domain report preset "${id}" in isolated-panel mode requires isolatedPanelUrl or panelId`,
    };
  }
  if (!isolatedPanelUrl && normalizedPackId && panelId) {
    isolatedPanelUrl = `/domain-packs/${normalizedPackId}/index.html`;
  }

  return {
    ok: true,
    preset: {
      id,
      ...(normalizedPackId ? { packId: normalizedPackId } : {}),
      title,
      ...(description ? { description } : {}),
      ...(badge ? { badge } : {}),
      ...(category ? { category } : {}),
      ...(span ? { span } : {}),
      ...(stageViewId ? { stageViewId } : {}),
      ...(subCheck.subscribesTo ? { subscribesTo: subCheck.subscribesTo } : {}),
      mode: 'isolated-panel',
      ...(isolatedPanelUrl ? { isolatedPanelUrl } : {}),
      ...(panelId ? { panelId } : {}),
      ...(workspaceSignals ? { workspaceSignals } : {}),
      ...(datasetRequirements ? { datasetRequirements } : {}),
      filters: filtersCheck.filters,
      readOnly: true,
    },
  };
}

function validateChartMapping(rawChart) {
  if (rawChart === undefined || rawChart === null) return { ok: true, chart: undefined };
  if (!isPlainObject(rawChart) || hasUnsafeTree(rawChart, { forbidDynamicKeys: true }) || containsUnsafeHtmlOrScript(rawChart)) {
    return { ok: false, error: 'chart mapping must be a safe plain object' };
  }
  const chartType = cleanShortString(rawChart.chartType, 64);
  if (!chartType) {
    return { ok: false, error: 'chart.chartType must be a non-empty string' };
  }
  if (!isPlainObject(rawChart.encodings) || Object.keys(rawChart.encodings).length === 0) {
    return { ok: false, error: 'chart.encodings must be a non-empty plain object' };
  }
  const encodings = {};
  for (const [channel, spec] of Object.entries(rawChart.encodings)) {
    if (!FILTER_KEY_RE.test(channel)) {
      return { ok: false, error: `Invalid chart encoding channel "${channel}"` };
    }
    if (typeof spec === 'string') {
      const field = cleanShortString(spec, 128);
      if (!field) return { ok: false, error: `Invalid chart encoding field for "${channel}"` };
      encodings[channel] = field;
    } else if (isPlainObject(spec)) {
      const field = cleanShortString(spec.field, 128);
      if (!field) return { ok: false, error: `Invalid chart encoding object for "${channel}"` };
      encodings[channel] = {
        field,
        ...(typeof spec.type === 'string' && spec.type.trim() ? { type: spec.type.trim().slice(0, 32) } : {}),
        ...(typeof spec.title === 'string' && cleanShortString(spec.title, 120) ? { title: cleanShortString(spec.title, 120) } : {}),
      };
    } else {
      return { ok: false, error: `Invalid chart encoding spec for "${channel}"` };
    }
  }
  return {
    ok: true,
    chart: {
      chartType,
      encodings,
      ...(rawChart.title && cleanShortString(rawChart.title, 160) ? { title: cleanShortString(rawChart.title, 160) } : {}),
      ...(rawChart.subtitle && cleanShortString(rawChart.subtitle, 240) ? { subtitle: cleanShortString(rawChart.subtitle, 240) } : {}),
      ...(isPlainObject(rawChart.fieldDisplayNames) ? { fieldDisplayNames: { ...rawChart.fieldDisplayNames } } : {}),
      ...(isPlainObject(rawChart.options) ? { options: { ...rawChart.options } } : {}),
    },
  };
}

/**
 * Validate a workspace-local `.phytory/reports/*.json` read-only SQL/table/Flint chart preset.
 */
export function validateWorkspaceLocalReportPreset(preset) {
  if (!isPlainObject(preset)) {
    return { ok: false, error: 'Workspace local report preset must be a JSON object' };
  }
  if (hasUnsafeTree(preset, { forbidDynamicKeys: true })) {
    return { ok: false, error: 'Workspace local report preset contains forbidden or unsafe keys' };
  }
  for (const key of Object.keys(preset)) {
    if (!LOCAL_PRESET_ALLOWED_KEYS.has(key)) {
      return { ok: false, error: `Workspace local report preset contains unsupported field "${key}"` };
    }
  }
  if (preset.readOnly === false || preset.writesTruth === true || preset.writesLedger === true) {
    return { ok: false, error: 'Workspace local report presets must be strictly read-only' };
  }
  if (preset.schemaVersion !== undefined) {
    if (typeof preset.schemaVersion !== 'string' || !COMPAT_SCHEMA_VERSION_SET.has(preset.schemaVersion.trim())) {
      return { ok: false, error: `Local report preset has unsupported schemaVersion "${String(preset.schemaVersion)}"` };
    }
  }

  const id = typeof preset.id === 'string' ? preset.id.trim() : '';
  if (!id || !REPORT_ID_RE.test(id)) {
    return { ok: false, error: `Invalid local report preset id "${String(preset.id)}"` };
  }
  const title = cleanShortString(preset.title, 160);
  if (!title) {
    return { ok: false, error: `Local report preset "${id}" requires a safe non-empty title` };
  }

  let description;
  if (preset.description !== undefined) {
    description = cleanShortString(preset.description, 500, { allowMultiline: true });
    if (!description) return { ok: false, error: `Local report preset "${id}" has an invalid description` };
  }
  let badge;
  if (preset.badge !== undefined) {
    badge = cleanShortString(preset.badge, 64);
    if (!badge) return { ok: false, error: `Local report preset "${id}" has an invalid badge` };
  }
  let span;
  if (preset.span !== undefined) {
    const cleanSpan = typeof preset.span === 'string' ? preset.span.trim() : '';
    if (!CARD_SPAN_SET.has(cleanSpan)) {
      return { ok: false, error: `Local report preset "${id}" has unsupported span "${String(preset.span)}"` };
    }
    span = cleanSpan;
  }
  let stageViewId;
  if (preset.stageViewId !== undefined) {
    const cleanView = typeof preset.stageViewId === 'string' ? preset.stageViewId.trim() : '';
    if (!cleanView || !REPORT_ID_RE.test(cleanView)) {
      return { ok: false, error: `Local report preset "${id}" has invalid stageViewId` };
    }
    stageViewId = cleanView;
  }
  let analysisIndexId;
  if (preset.analysisIndexId !== undefined) {
    const cleanIdx = typeof preset.analysisIndexId === 'string' ? preset.analysisIndexId.trim() : '';
    if (!cleanIdx || !REPORT_ID_RE.test(cleanIdx)) {
      return { ok: false, error: `Local report preset "${id}" has invalid analysisIndexId` };
    }
    analysisIndexId = cleanIdx;
  }
  const subCheck = validateReportSubscribesTo(preset.subscribesTo);
  if (!subCheck.ok) {
    return { ok: false, error: `Local report preset "${id}": ${subCheck.error}` };
  }

  const pathCheck = validateWorkspaceRelativeReportPath(preset.sourcePath);
  if (!pathCheck.ok) {
    return { ok: false, error: `Local report preset "${id}": ${pathCheck.error}` };
  }

  const sqlCheck = validateReadOnlyReportSql(preset.sql);
  if (!sqlCheck.ok) {
    return { ok: false, error: `Local report preset "${id}": ${sqlCheck.error}` };
  }
  if (sqlCheck.hasPositionalParams) {
    return {
      ok: false,
      error: `Local report preset "${id}": positional ? parameters are not allowed; use named :filterKey parameters`,
    };
  }

  const filtersCheck = validateReportFilterDefs(preset.filters);
  if (!filtersCheck.ok) {
    return { ok: false, error: `Local report preset "${id}": ${filtersCheck.error}` };
  }

  const declaredFilterKeys = new Set();
  for (const f of filtersCheck.filters) {
    declaredFilterKeys.add(f.key);
    if (f.type === 'range') {
      declaredFilterKeys.add(`${f.key}_min`);
      declaredFilterKeys.add(`${f.key}_max`);
    }
  }
  if (subCheck.subscribesTo) {
    for (const sk of subCheck.subscribesTo.sharedFilters ?? []) {
      declaredFilterKeys.add(sk);
      declaredFilterKeys.add(`${sk}_min`);
      declaredFilterKeys.add(`${sk}_max`);
    }
    if (subCheck.subscribesTo.focusEntity) {
      declaredFilterKeys.add('focused_entity');
      declaredFilterKeys.add('focus_entity');
      if (subCheck.subscribesTo.focusEntityKey) {
        declaredFilterKeys.add(subCheck.subscribesTo.focusEntityKey);
      }
    }
    if (subCheck.subscribesTo.respectsSemanticMissing) {
      declaredFilterKeys.add('exclude_semantic_missing');
    }
  }
  for (const paramName of sqlCheck.params) {
    if (!declaredFilterKeys.has(paramName)) {
      return {
        ok: false,
        error: `Local report preset "${id}": SQL parameter ":${paramName}" is not declared in filters or subscribesTo`,
      };
    }
  }

  let maxRows = DEFAULT_REPORT_QUERY_ROWS;
  if (preset.maxRows !== undefined) {
    if (!Number.isInteger(preset.maxRows) || preset.maxRows < 1 || preset.maxRows > MAX_REPORT_QUERY_ROWS) {
      return {
        ok: false,
        error: `Local report preset "${id}": maxRows must be an integer between 1 and ${MAX_REPORT_QUERY_ROWS}`,
      };
    }
    maxRows = preset.maxRows;
  }

  const chartCheck = validateChartMapping(preset.chart);
  if (!chartCheck.ok) {
    return { ok: false, error: `Local report preset "${id}": ${chartCheck.error}` };
  }

  let table;
  if (preset.table !== undefined && preset.table !== null) {
    if (!isPlainObject(preset.table)) {
      return { ok: false, error: `Local report preset "${id}": table config must be a plain object` };
    }
    if (preset.table.columns !== undefined) {
      if (!Array.isArray(preset.table.columns) || preset.table.columns.length > 64) {
        return { ok: false, error: `Local report preset "${id}": table.columns must be an array (<= 64)` };
      }
      const cols = [];
      for (const col of preset.table.columns) {
        const cleanCol = cleanShortString(col, 128);
        if (!cleanCol) return { ok: false, error: `Local report preset "${id}": invalid table column name` };
        cols.push(cleanCol);
      }
      table = { columns: cols };
    }
  }

  const view = preset.view === undefined
    ? (chartCheck.chart ? 'chart' : 'table')
    : String(preset.view).trim();
  if (view !== 'table' && view !== 'chart' && view !== 'table_and_chart') {
    return { ok: false, error: `Local report preset "${id}": view must be table, chart, or table_and_chart` };
  }

  return {
    ok: true,
    preset: {
      ...(preset.schemaVersion ? { schemaVersion: preset.schemaVersion.trim() } : {}),
      id,
      title,
      ...(description ? { description } : {}),
      ...(badge ? { badge } : {}),
      ...(span ? { span } : {}),
      ...(stageViewId ? { stageViewId } : {}),
      ...(subCheck.subscribesTo ? { subscribesTo: subCheck.subscribesTo } : {}),
      ...(analysisIndexId ? { analysisIndexId } : {}),
      source: 'workspace_local',
      sourcePath: pathCheck.path,
      engine: pathCheck.engine,
      sql: sqlCheck.sql,
      sqlParams: sqlCheck.params,
      filters: filtersCheck.filters,
      maxRows,
      view,
      ...(chartCheck.chart ? { chart: chartCheck.chart } : {}),
      ...(table ? { table } : {}),
      readOnly: true,
    },
  };
}

function validateFlatParameterSchema(schema) {
  if (!isPlainObject(schema) || hasUnsafeTree(schema, { forbidDynamicKeys: true })) {
    return { ok: false, error: 'parameters must be a safe flat JSON Schema object' };
  }
  if (schema.type !== 'object') {
    return { ok: false, error: 'parameters.type must be "object"' };
  }
  if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) {
    return { ok: false, error: 'parameters.additionalProperties must be false (fail-closed)' };
  }
  for (const topKey of Object.keys(schema)) {
    if (!['type', 'properties', 'required', 'additionalProperties'].includes(topKey)) {
      return { ok: false, error: `parameters schema contains unsupported keyword "${topKey}"` };
    }
  }
  if (!isPlainObject(schema.properties)) {
    return { ok: false, error: 'parameters.properties must be a plain object' };
  }
  const propEntries = Object.entries(schema.properties);
  if (propEntries.length > 24) {
    return { ok: false, error: 'parameters.properties supports at most 24 fields' };
  }

  const normalizedProps = {};
  for (const [propKey, propSchema] of propEntries) {
    if (!PARAM_PROP_KEY_RE.test(propKey)) {
      return { ok: false, error: `Invalid parameter property key "${propKey}"` };
    }
    if (!isPlainObject(propSchema)) {
      return { ok: false, error: `Parameter "${propKey}" schema must be a plain object` };
    }
    for (const sk of Object.keys(propSchema)) {
      if (!ALLOWED_PARAM_SCHEMA_KEYS.has(sk)) {
        return { ok: false, error: `Parameter "${propKey}" uses unsupported schema keyword "${sk}"` };
      }
    }
    const pType = propSchema.type;
    if (!ALLOWED_FLAT_PARAM_TYPES.has(pType)) {
      return {
        ok: false,
        error: `Parameter "${propKey}" must use a flat primitive or array type (got "${String(pType)}")`,
      };
    }

    const outProp = { type: pType };
    if (propSchema.description !== undefined) {
      const desc = cleanShortString(propSchema.description, 200);
      if (!desc) return { ok: false, error: `Parameter "${propKey}".description is invalid` };
      outProp.description = desc;
    }

    if (pType === 'string') {
      if (propSchema.minLength !== undefined) {
        if (!Number.isInteger(propSchema.minLength) || propSchema.minLength < 0 || propSchema.minLength > 500) {
          return { ok: false, error: `Parameter "${propKey}".minLength is invalid` };
        }
        outProp.minLength = propSchema.minLength;
      }
      if (propSchema.maxLength !== undefined) {
        if (!Number.isInteger(propSchema.maxLength) || propSchema.maxLength < 1 || propSchema.maxLength > 500) {
          return { ok: false, error: `Parameter "${propKey}".maxLength must be 1..500` };
        }
        outProp.maxLength = propSchema.maxLength;
      }
    } else if (pType === 'number' || pType === 'integer') {
      if (propSchema.minimum !== undefined) {
        if (typeof propSchema.minimum !== 'number' || !Number.isFinite(propSchema.minimum)) {
          return { ok: false, error: `Parameter "${propKey}".minimum must be a finite number` };
        }
        outProp.minimum = propSchema.minimum;
      }
      if (propSchema.maximum !== undefined) {
        if (typeof propSchema.maximum !== 'number' || !Number.isFinite(propSchema.maximum)) {
          return { ok: false, error: `Parameter "${propKey}".maximum must be a finite number` };
        }
        outProp.maximum = propSchema.maximum;
      }
    } else if (pType === 'array') {
      if (!isPlainObject(propSchema.items) || !ALLOWED_PRIMITIVE_PARAM_TYPES.has(propSchema.items.type)) {
        return { ok: false, error: `Array parameter "${propKey}" requires primitive items schema` };
      }
      const itemOut = { type: propSchema.items.type };
      if (propSchema.items.maxLength !== undefined) {
        if (!Number.isInteger(propSchema.items.maxLength) || propSchema.items.maxLength < 1 || propSchema.items.maxLength > 256) {
          return { ok: false, error: `Array parameter "${propKey}".items.maxLength is invalid` };
        }
        itemOut.maxLength = propSchema.items.maxLength;
      }
      if (propSchema.items.enum !== undefined) {
        if (!Array.isArray(propSchema.items.enum) || propSchema.items.enum.length === 0 || propSchema.items.enum.length > 100) {
          return { ok: false, error: `Array parameter "${propKey}".items.enum is invalid` };
        }
        itemOut.enum = [...propSchema.items.enum];
      }
      outProp.items = itemOut;
      const maxItems = propSchema.maxItems === undefined ? 50 : propSchema.maxItems;
      if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 100) {
        return { ok: false, error: `Array parameter "${propKey}".maxItems must be 1..100` };
      }
      outProp.maxItems = maxItems;
    }

    if (propSchema.enum !== undefined) {
      if (!Array.isArray(propSchema.enum) || propSchema.enum.length === 0 || propSchema.enum.length > 100) {
        return { ok: false, error: `Parameter "${propKey}".enum must be a non-empty array (<= 100)` };
      }
      if (pType === 'array') {
        return { ok: false, error: `Array parameter "${propKey}" cannot declare top-level enum` };
      }
      for (const val of propSchema.enum) {
        if (!matchesPrimitiveType(pType, val)) {
          return { ok: false, error: `Parameter "${propKey}".enum contains value not matching type "${pType}"` };
        }
      }
      outProp.enum = [...propSchema.enum];
    }

    normalizedProps[propKey] = outProp;
  }

  let required = [];
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) {
      return { ok: false, error: 'parameters.required must be an array of property names' };
    }
    const seenReq = new Set();
    for (const reqKey of schema.required) {
      if (typeof reqKey !== 'string' || !Object.hasOwn(normalizedProps, reqKey)) {
        return { ok: false, error: `parameters.required references unknown property "${String(reqKey)}"` };
      }
      if (!seenReq.has(reqKey)) {
        seenReq.add(reqKey);
        required.push(reqKey);
      }
    }
  }

  return {
    ok: true,
    schema: {
      type: 'object',
      properties: normalizedProps,
      ...(required.length > 0 ? { required } : {}),
      additionalProperties: false,
    },
  };
}

function matchesPrimitiveType(type, value) {
  if (type === 'string') return typeof value === 'string';
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  return false;
}

/**
 * Validate a domain pack `workbenchExtensions.stageActions[]` declaration.
 * Requires namespaced `<packId>:<actionName>`, read-only enforcement, and a safe flat JSON Schema.
 */
export function validateDomainStageActionDef(def, { packId = '' } = {}) {
  if (!isPlainObject(def)) {
    return { ok: false, error: 'Domain stage action definition must be a JSON object' };
  }
  if (hasUnsafeTree(def, { forbidDynamicKeys: true })) {
    return { ok: false, error: 'Domain stage action definition contains forbidden or unsafe keys' };
  }
  for (const key of Object.keys(def)) {
    if (!STAGE_ACTION_DEF_ALLOWED_KEYS.has(key)) {
      return { ok: false, error: `Domain stage action definition contains unsupported field "${key}"` };
    }
  }
  if (
    def.readOnly === false
    || def.writesTruth === true
    || def.writesLedger === true
    || def.mutatesWorkspace === true
  ) {
    return { ok: false, error: 'Domain stage actions must be strictly read-only (readOnly: true)' };
  }

  const name = typeof def.name === 'string' ? def.name.trim() : '';
  const match = PACK_STAGE_ACTION_NAME_RE.exec(name);
  if (!match) {
    return {
      ok: false,
      error: `Invalid stage action name "${String(def.name)}": must match <packId>:<actionName>`,
    };
  }
  const [, declaredPackId, actionName] = match;
  const expectedPackId = typeof packId === 'string' && packId.trim() ? packId.trim() : '';
  if (expectedPackId && declaredPackId !== expectedPackId) {
    return {
      ok: false,
      error: `Stage action "${name}" namespace "${declaredPackId}" does not match packId "${expectedPackId}"`,
    };
  }
  if (typeof def.packId === 'string' && def.packId.trim() && def.packId.trim() !== declaredPackId) {
    return {
      ok: false,
      error: `Stage action "${name}" packId "${def.packId}" does not match namespace "${declaredPackId}"`,
    };
  }
  if (typeof def.actionName === 'string' && def.actionName.trim() && def.actionName.trim() !== actionName) {
    return {
      ok: false,
      error: `Stage action "${name}" actionName "${def.actionName}" does not match "${actionName}"`,
    };
  }
  if (BASE_STAGE_ACTION_SET.has(name) || BASE_STAGE_ACTION_SET.has(actionName)) {
    return { ok: false, error: `Stage action "${name}" conflicts with a reserved base stage action` };
  }

  const description = cleanShortString(def.description ?? def.title ?? def.label, 400);
  if (!description) {
    return { ok: false, error: `Stage action "${name}" requires a safe non-empty description` };
  }
  let title;
  if (def.title !== undefined || def.label !== undefined) {
    title = cleanShortString(def.title ?? def.label, 120);
    if (!title) return { ok: false, error: `Stage action "${name}" has an invalid title/label` };
  }

  let targetReportId;
  if (def.targetReportId !== undefined) {
    const clean = typeof def.targetReportId === 'string' ? def.targetReportId.trim() : '';
    if (!clean || !REPORT_ID_RE.test(clean)) {
      return { ok: false, error: `Stage action "${name}".targetReportId is invalid` };
    }
    targetReportId = clean;
  }
  let targetPanelId;
  if (def.targetPanelId !== undefined) {
    const clean = typeof def.targetPanelId === 'string' ? def.targetPanelId.trim() : '';
    if (!clean || !REPORT_ID_RE.test(clean)) {
      return { ok: false, error: `Stage action "${name}".targetPanelId is invalid` };
    }
    targetPanelId = clean;
  }

  const paramsCheck = validateFlatParameterSchema(def.parameters);
  if (!paramsCheck.ok) {
    return { ok: false, error: `Stage action "${name}": ${paramsCheck.error}` };
  }

  return {
    ok: true,
    actionDef: {
      name,
      packId: declaredPackId,
      actionName,
      ...(title ? { title } : {}),
      description,
      ...(targetReportId ? { targetReportId } : {}),
      ...(targetPanelId ? { targetPanelId } : {}),
      parameters: paramsCheck.schema,
      readOnly: true,
    },
  };
}

function validateValueAgainstFlatSchema(schema, rawParams) {
  const input = rawParams === undefined || rawParams === null ? {} : rawParams;
  if (!isPlainObject(input) || hasUnsafeTree(input, { forbidDynamicKeys: true })) {
    return { ok: false, error: 'Stage action params must be a safe plain object' };
  }
  if (containsUnsafeHtmlOrScript(input)) {
    return { ok: false, error: 'Stage action params must not contain raw HTML or script payloads' };
  }

  const props = schema.properties ?? {};
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(props, key)) {
      return { ok: false, error: `Unknown stage action parameter "${key}"` };
    }
  }

  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const reqKey of required) {
    if (!Object.hasOwn(input, reqKey) || input[reqKey] === undefined || input[reqKey] === null) {
      return { ok: false, error: `Missing required stage action parameter "${reqKey}"` };
    }
  }

  const normalized = {};
  for (const [key, propSchema] of Object.entries(props)) {
    if (!Object.hasOwn(input, key) || input[key] === undefined) continue;
    const val = input[key];
    if (propSchema.type === 'array') {
      if (!Array.isArray(val)) {
        return { ok: false, error: `Parameter "${key}" must be an array` };
      }
      const maxItems = propSchema.maxItems ?? 50;
      if (val.length > maxItems) {
        return { ok: false, error: `Parameter "${key}" exceeds maxItems (${maxItems})` };
      }
      const itemType = propSchema.items.type;
      const outItems = [];
      for (const item of val) {
        if (!matchesPrimitiveType(itemType, item)) {
          return { ok: false, error: `Parameter "${key}" array element does not match type "${itemType}"` };
        }
        if (itemType === 'string') {
          const maxLen = propSchema.items.maxLength ?? 256;
          if (item.length > maxLen || STRICT_CONTROL_CHAR_RE.test(item)) {
            return { ok: false, error: `Parameter "${key}" contains invalid string element` };
          }
        }
        if (Array.isArray(propSchema.items.enum) && !propSchema.items.enum.includes(item)) {
          return { ok: false, error: `Parameter "${key}" contains disallowed enum element` };
        }
        outItems.push(item);
      }
      normalized[key] = outItems;
      continue;
    }

    if (!matchesPrimitiveType(propSchema.type, val)) {
      return { ok: false, error: `Parameter "${key}" must match type "${propSchema.type}"` };
    }
    if (propSchema.type === 'string') {
      const maxLen = propSchema.maxLength ?? 500;
      const minLen = propSchema.minLength ?? 0;
      if (val.length < minLen || val.length > maxLen || STRICT_CONTROL_CHAR_RE.test(val)) {
        return { ok: false, error: `Parameter "${key}" string length or characters invalid` };
      }
    }
    if (propSchema.type === 'number' || propSchema.type === 'integer') {
      if (typeof propSchema.minimum === 'number' && val < propSchema.minimum) {
        return { ok: false, error: `Parameter "${key}" must be >= ${propSchema.minimum}` };
      }
      if (typeof propSchema.maximum === 'number' && val > propSchema.maximum) {
        return { ok: false, error: `Parameter "${key}" must be <= ${propSchema.maximum}` };
      }
    }
    if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(val)) {
      return { ok: false, error: `Parameter "${key}" value is not in allowed enum` };
    }
    normalized[key] = val;
  }

  return { ok: true, params: normalized };
}

function validateKpiStripPayload(rawPayload, blockId) {
  const rawItems = Array.isArray(rawPayload)
    ? rawPayload
    : (isPlainObject(rawPayload) ? rawPayload.items : null);
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 12) {
    return { ok: false, error: `kpi_strip block "${blockId}" requires 1..12 items` };
  }
  if (isPlainObject(rawPayload)) {
    for (const k of Object.keys(rawPayload)) {
      if (!['items', 'subtitle', 'excludesSemanticMissing'].includes(k)) {
        return { ok: false, error: `kpi_strip block "${blockId}" contains unsupported payload field "${k}"` };
      }
    }
  }
  const items = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const it = rawItems[i];
    if (!isPlainObject(it)) {
      return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} must be an object` };
    }
    for (const k of Object.keys(it)) {
      if (!['id', 'label', 'value', 'unit', 'delta', 'deltaLabel', 'tone', 'excludesSemanticMissing', 'note'].includes(k)) {
        return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has unsupported field "${k}"` };
      }
    }
    const label = cleanShortString(it.label, 120);
    if (!label) {
      return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} requires a safe label` };
    }
    let value;
    if (typeof it.value === 'number' && Number.isFinite(it.value)) {
      value = it.value;
    } else if (typeof it.value === 'string') {
      value = cleanShortString(it.value, 64);
    }
    if (value === undefined || value === null) {
      return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} requires a finite number or safe string value` };
    }
    const outItem = {
      ...(it.id !== undefined ? { id: String(it.id).trim() } : { id: `kpi-${i + 1}` }),
      label,
      value,
    };
    if (!BLOCK_ID_RE.test(outItem.id)) {
      return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid id` };
    }
    if (it.unit !== undefined) {
      const unit = cleanShortString(it.unit, 32);
      if (!unit) return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid unit` };
      outItem.unit = unit;
    }
    if (it.delta !== undefined) {
      if (typeof it.delta === 'number' && Number.isFinite(it.delta)) {
        outItem.delta = it.delta;
      } else if (typeof it.delta === 'string') {
        const delta = cleanShortString(it.delta, 64);
        if (!delta) return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid delta` };
        outItem.delta = delta;
      } else {
        return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid delta` };
      }
    }
    if (it.deltaLabel !== undefined) {
      const dl = cleanShortString(it.deltaLabel, 80);
      if (!dl) return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid deltaLabel` };
      outItem.deltaLabel = dl;
    }
    if (it.tone !== undefined) {
      if (typeof it.tone !== 'string' || !KPI_TONE_SET.has(it.tone)) {
        return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid tone` };
      }
      outItem.tone = it.tone;
    }
    if (it.excludesSemanticMissing !== undefined) {
      if (typeof it.excludesSemanticMissing !== 'boolean') {
        return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1}.excludesSemanticMissing must be a boolean` };
      }
      outItem.excludesSemanticMissing = it.excludesSemanticMissing;
    }
    if (it.note !== undefined) {
      const note = cleanShortString(it.note, 160);
      if (!note) return { ok: false, error: `kpi_strip block "${blockId}" item #${i + 1} has invalid note` };
      outItem.note = note;
    }
    items.push(outItem);
  }
  if (isPlainObject(rawPayload)) {
    const out = { items };
    if (rawPayload.subtitle !== undefined) {
      const sub = cleanShortString(rawPayload.subtitle, 200);
      if (!sub) return { ok: false, error: `kpi_strip block "${blockId}" has invalid subtitle` };
      out.subtitle = sub;
    }
    if (rawPayload.excludesSemanticMissing !== undefined) {
      if (typeof rawPayload.excludesSemanticMissing !== 'boolean') {
        return { ok: false, error: `kpi_strip block "${blockId}".excludesSemanticMissing must be a boolean` };
      }
      out.excludesSemanticMissing = rawPayload.excludesSemanticMissing;
    }
    return { ok: true, payload: out };
  }
  return { ok: true, payload: { items } };
}

function validateRankedCandidatesPayload(rawPayload, blockId) {
  if (!isPlainObject(rawPayload)) {
    return { ok: false, error: `ranked_candidates block "${blockId}".payload must be a plain object` };
  }
  for (const k of Object.keys(rawPayload)) {
    if (!['entityKey', 'items', 'metrics', 'defaultWeights', 'thresholdMetric', 'minThreshold', 'maxThreshold', 'deterministic'].includes(k)) {
      return { ok: false, error: `ranked_candidates block "${blockId}" contains unsupported payload field "${k}"` };
    }
  }
  if (!Array.isArray(rawPayload.items) || rawPayload.items.length > MAX_REPORT_QUERY_ROWS) {
    return { ok: false, error: `ranked_candidates block "${blockId}".items must be an array (<= ${MAX_REPORT_QUERY_ROWS})` };
  }
  const out = {};
  if (rawPayload.entityKey !== undefined) {
    const ek = typeof rawPayload.entityKey === 'string' ? rawPayload.entityKey.trim() : '';
    if (!ek || !FILTER_KEY_RE.test(ek)) {
      return { ok: false, error: `ranked_candidates block "${blockId}".entityKey is invalid` };
    }
    out.entityKey = ek;
  }
  if (rawPayload.metrics !== undefined) {
    if (!Array.isArray(rawPayload.metrics) || rawPayload.metrics.length > 16) {
      return { ok: false, error: `ranked_candidates block "${blockId}".metrics must be an array (<= 16)` };
    }
    out.metrics = [];
    for (let i = 0; i < rawPayload.metrics.length; i += 1) {
      const m = rawPayload.metrics[i];
      if (!isPlainObject(m)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}] must be a plain object` };
      }
      for (const mk of Object.keys(m)) {
        if (!['key', 'label', 'weight', 'direction', 'min', 'max', 'unit'].includes(mk)) {
          return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}] has unsupported field "${mk}"` };
        }
      }
      const mKey = typeof m.key === 'string' ? m.key.trim() : '';
      const mLabel = cleanShortString(m.label ?? mKey, 120);
      if (!mKey || !FILTER_KEY_RE.test(mKey) || !mLabel) {
        return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}] has invalid key/label` };
      }
      const mOut = { key: mKey, label: mLabel };
      if (m.weight !== undefined) {
        if (typeof m.weight !== 'number' || !Number.isFinite(m.weight) || m.weight < 0 || m.weight > 100) {
          return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}].weight must be 0..100` };
        }
        mOut.weight = m.weight;
      }
      if (m.direction !== undefined) {
        if (m.direction !== 'asc' && m.direction !== 'desc') {
          return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}].direction must be asc or desc` };
        }
        mOut.direction = m.direction;
      }
      if (m.min !== undefined) {
        if (typeof m.min !== 'number' || !Number.isFinite(m.min)) {
          return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}].min must be finite` };
        }
        mOut.min = m.min;
      }
      if (m.max !== undefined) {
        if (typeof m.max !== 'number' || !Number.isFinite(m.max)) {
          return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}].max must be finite` };
        }
        mOut.max = m.max;
      }
      if (m.unit !== undefined) {
        const unit = cleanShortString(m.unit, 32);
        if (!unit) return { ok: false, error: `ranked_candidates block "${blockId}".metrics[${i}].unit is invalid` };
        mOut.unit = unit;
      }
      out.metrics.push(mOut);
    }
  }
  if (rawPayload.defaultWeights !== undefined) {
    if (!isPlainObject(rawPayload.defaultWeights)) {
      return { ok: false, error: `ranked_candidates block "${blockId}".defaultWeights must be a plain object` };
    }
    const weights = {};
    for (const [wk, wv] of Object.entries(rawPayload.defaultWeights)) {
      if (!FILTER_KEY_RE.test(wk) || typeof wv !== 'number' || !Number.isFinite(wv) || wv < 0 || wv > 100) {
        return { ok: false, error: `ranked_candidates block "${blockId}".defaultWeights["${wk}"] is invalid` };
      }
      weights[wk] = wv;
    }
    out.defaultWeights = weights;
  }
  if (rawPayload.thresholdMetric !== undefined) {
    const tm = typeof rawPayload.thresholdMetric === 'string' ? rawPayload.thresholdMetric.trim() : '';
    if (!tm || !FILTER_KEY_RE.test(tm)) {
      return { ok: false, error: `ranked_candidates block "${blockId}".thresholdMetric is invalid` };
    }
    out.thresholdMetric = tm;
  }
  if (rawPayload.minThreshold !== undefined) {
    if (typeof rawPayload.minThreshold !== 'number' || !Number.isFinite(rawPayload.minThreshold)) {
      return { ok: false, error: `ranked_candidates block "${blockId}".minThreshold must be finite` };
    }
    out.minThreshold = rawPayload.minThreshold;
  }
  if (rawPayload.maxThreshold !== undefined) {
    if (typeof rawPayload.maxThreshold !== 'number' || !Number.isFinite(rawPayload.maxThreshold)) {
      return { ok: false, error: `ranked_candidates block "${blockId}".maxThreshold must be finite` };
    }
    out.maxThreshold = rawPayload.maxThreshold;
  }
  const items = [];
  for (let i = 0; i < rawPayload.items.length; i += 1) {
    const it = rawPayload.items[i];
    if (!isPlainObject(it)) {
      return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}] must be a plain object` };
    }
    for (const ik of Object.keys(it)) {
      if (!['id', 'label', 'subtitle', 'score', 'scores', 'badge', 'metadata'].includes(ik)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}] has unsupported field "${ik}"` };
      }
    }
    const id = cleanShortString(typeof it.id === 'number' && Number.isFinite(it.id) ? String(it.id) : it.id, 128);
    if (!id) {
      return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].id is invalid` };
    }
    const label = cleanShortString(it.label ?? id, 160);
    if (!label) {
      return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].label is invalid` };
    }
    const outItem = { id, label };
    if (it.subtitle !== undefined) {
      const sub = cleanShortString(it.subtitle, 200);
      if (!sub) return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].subtitle is invalid` };
      outItem.subtitle = sub;
    }
    if (it.badge !== undefined) {
      const badge = cleanShortString(it.badge, 64);
      if (!badge) return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].badge is invalid` };
      outItem.badge = badge;
    }
    if (it.score !== undefined) {
      if (typeof it.score !== 'number' || !Number.isFinite(it.score)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].score must be finite` };
      }
      outItem.score = it.score;
    }
    if (it.scores !== undefined) {
      if (!isPlainObject(it.scores)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].scores must be a plain object` };
      }
      const scores = {};
      for (const [sk, sv] of Object.entries(it.scores)) {
        if (!FILTER_KEY_RE.test(sk) || typeof sv !== 'number' || !Number.isFinite(sv)) {
          return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].scores["${sk}"] must be finite` };
        }
        scores[sk] = sv;
      }
      outItem.scores = scores;
    }
    if (it.metadata !== undefined) {
      if (!isPlainObject(it.metadata)) {
        return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].metadata must be a plain object` };
      }
      const metaEntries = Object.entries(it.metadata);
      if (metaEntries.length > 16) {
        return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].metadata exceeds max 16 entries` };
      }
      const meta = {};
      for (const [mk, mv] of metaEntries) {
        const cleanKey = cleanShortString(mk, 64);
        if (!cleanKey) return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].metadata key is invalid` };
        if (typeof mv === 'boolean' || (typeof mv === 'number' && Number.isFinite(mv))) {
          meta[cleanKey] = mv;
        } else if (typeof mv === 'string') {
          const cleanVal = cleanShortString(mv, 160);
          if (!cleanVal) return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].metadata["${mk}"] is invalid` };
          meta[cleanKey] = cleanVal;
        } else {
          return { ok: false, error: `ranked_candidates block "${blockId}".items[${i}].metadata["${mk}"] must be primitive` };
        }
      }
      outItem.metadata = meta;
    }
    items.push(outItem);
  }
  out.items = items;
  out.deterministic = true;
  return { ok: true, payload: out };
}

function validateVariableDictionaryBlockPayload(rawPayload, blockId) {
  if (!isPlainObject(rawPayload)) {
    return { ok: false, error: `variable_dictionary block "${blockId}".payload must be a plain object` };
  }
  for (const k of Object.keys(rawPayload)) {
    if (!['id', 'title', 'defaultMissingCodes', 'variables', 'totalCount', 'offset', 'limit', 'truncated', 'groups'].includes(k)) {
      return { ok: false, error: `variable_dictionary block "${blockId}" contains unsupported payload field "${k}"` };
    }
  }
  const defaultMcCheck = validateMissingCodesList(rawPayload.defaultMissingCodes, `variable_dictionary "${blockId}".defaultMissingCodes`);
  if (!defaultMcCheck.ok) return { ok: false, error: defaultMcCheck.error };
  if (!Array.isArray(rawPayload.variables) || rawPayload.variables.length > MAX_REPORT_QUERY_ROWS) {
    return { ok: false, error: `variable_dictionary block "${blockId}".variables must be an array (<= ${MAX_REPORT_QUERY_ROWS})` };
  }
  const variables = [];
  for (let i = 0; i < rawPayload.variables.length; i += 1) {
    const check = validateVariableDictionaryEntry(rawPayload.variables[i], i);
    if (!check.ok) return { ok: false, error: `variable_dictionary block "${blockId}": ${check.error}` };
    variables.push(check.entry);
  }
  const out = {
    ...(typeof rawPayload.id === 'string' && REPORT_ID_RE.test(rawPayload.id.trim()) ? { id: rawPayload.id.trim() } : {}),
    ...(rawPayload.title !== undefined && cleanShortString(rawPayload.title, 160) ? { title: cleanShortString(rawPayload.title, 160) } : {}),
    defaultMissingCodes: defaultMcCheck.codes,
    variables,
    ...(Number.isInteger(rawPayload.totalCount) && rawPayload.totalCount >= 0 ? { totalCount: rawPayload.totalCount } : { totalCount: variables.length }),
    ...(Number.isInteger(rawPayload.offset) && rawPayload.offset >= 0 ? { offset: rawPayload.offset } : {}),
    ...(Number.isInteger(rawPayload.limit) && rawPayload.limit >= 1 ? { limit: rawPayload.limit } : {}),
    ...(typeof rawPayload.truncated === 'boolean' ? { truncated: rawPayload.truncated } : {}),
  };
  if (Array.isArray(rawPayload.groups)) {
    const groups = [];
    for (const g of rawPayload.groups.slice(0, 128)) {
      const clean = cleanShortString(g, 120);
      if (clean) groups.push(clean);
    }
    out.groups = groups;
  }
  return { ok: true, payload: out };
}

function validateStageBlock(rawBlock, index) {
  if (!isPlainObject(rawBlock) || hasUnsafeTree(rawBlock, { forbidDynamicKeys: true })) {
    return { ok: false, error: `Block #${index + 1} must be a safe plain object` };
  }
  for (const key of Object.keys(rawBlock)) {
    if (!BLOCK_ALLOWED_KEYS.has(key)) {
      return { ok: false, error: `Block #${index + 1} contains unsupported field "${key}"` };
    }
  }
  if (containsUnsafeHtmlOrScript(rawBlock)) {
    return { ok: false, error: `Block #${index + 1} contains disallowed raw HTML or script content` };
  }

  const kind = typeof rawBlock.kind === 'string' ? rawBlock.kind.trim() : '';
  if (!BLOCK_KIND_SET.has(kind)) {
    return {
      ok: false,
      error: `Block #${index + 1} has unsupported kind "${String(rawBlock.kind)}"; allowed: ${REPORT_STAGE_BLOCK_KINDS.join(', ')}`,
    };
  }

  const rawId = rawBlock.id !== undefined ? String(rawBlock.id).trim() : `block-${index + 1}`;
  if (!BLOCK_ID_RE.test(rawId)) {
    return { ok: false, error: `Block #${index + 1} has invalid id "${rawId}"` };
  }

  let extensionType;
  if (kind === 'extension') {
    const rawExtType = rawBlock.extensionType ?? rawBlock.extension_type;
    if (typeof rawExtType !== 'string' || !EXTENSION_TYPE_RE.test(rawExtType.trim())) {
      return { ok: false, error: `Extension block "${rawId}" requires a valid extensionType` };
    }
    extensionType = rawExtType.trim();
  } else if (rawBlock.extensionType !== undefined || rawBlock.extension_type !== undefined) {
    return { ok: false, error: `Non-extension block "${rawId}" cannot set extensionType` };
  }

  let title;
  if (rawBlock.title !== undefined) {
    title = cleanShortString(rawBlock.title, 160);
    if (!title) return { ok: false, error: `Block "${rawId}" has an invalid title` };
  }

  let markdown;
  if (rawBlock.markdown !== undefined) {
    if (typeof rawBlock.markdown !== 'string' || rawBlock.markdown.length > 16_000 || CONTROL_CHAR_RE.test(rawBlock.markdown)) {
      return { ok: false, error: `Block "${rawId}" has invalid markdown` };
    }
    markdown = rawBlock.markdown;
  }

  let payload;
  if (rawBlock.payload !== undefined) {
    if (!isPlainObject(rawBlock.payload) && !Array.isArray(rawBlock.payload)) {
      return { ok: false, error: `Block "${rawId}".payload must be an object or array` };
    }
    if (kind === 'kpi_strip') {
      const kpiCheck = validateKpiStripPayload(rawBlock.payload, rawId);
      if (!kpiCheck.ok) return { ok: false, error: kpiCheck.error };
      payload = kpiCheck.payload;
    } else if (kind === 'ranked_candidates') {
      const rankCheck = validateRankedCandidatesPayload(rawBlock.payload, rawId);
      if (!rankCheck.ok) return { ok: false, error: rankCheck.error };
      payload = rankCheck.payload;
    } else if (kind === 'variable_dictionary') {
      const dictCheck = validateVariableDictionaryBlockPayload(rawBlock.payload, rawId);
      if (!dictCheck.ok) return { ok: false, error: dictCheck.error };
      payload = dictCheck.payload;
    } else {
      payload = rawBlock.payload;
    }
  }

  let source;
  if (rawBlock.source !== undefined) {
    if (!isPlainObject(rawBlock.source)) {
      return { ok: false, error: `Block "${rawId}".source must be a plain object` };
    }
    source = rawBlock.source;
  }

  return {
    ok: true,
    block: {
      id: rawId,
      kind,
      ...(extensionType ? { extensionType } : {}),
      ...(title ? { title } : {}),
      ...(markdown !== undefined ? { markdown } : {}),
      ...(payload !== undefined ? { payload } : {}),
      ...(source ? { source } : {}),
    },
  };
}

function validateSafeTablePayload(rawTable) {
  if (rawTable === undefined || rawTable === null) return { ok: true, table: undefined };
  if (!isPlainObject(rawTable) || hasUnsafeTree(rawTable, { forbidDynamicKeys: true }) || containsUnsafeHtmlOrScript(rawTable)) {
    return { ok: false, error: 'table must be a safe plain object' };
  }
  if (!Array.isArray(rawTable.columns) || rawTable.columns.length > 100) {
    return { ok: false, error: 'table.columns must be an array (<= 100)' };
  }
  const columns = [];
  for (const col of rawTable.columns) {
    const clean = cleanShortString(col, 128);
    if (!clean) return { ok: false, error: 'table.columns contains invalid column name' };
    columns.push(clean);
  }
  if (!Array.isArray(rawTable.rows)) {
    return { ok: false, error: 'table.rows must be an array' };
  }
  if (rawTable.rows.length > MAX_REPORT_QUERY_ROWS) {
    return { ok: false, error: `table.rows exceeds maximum of ${MAX_REPORT_QUERY_ROWS} rows` };
  }
  return {
    ok: true,
    table: {
      columns,
      rows: rawTable.rows,
      ...(typeof rawTable.totalRows === 'number' && Number.isInteger(rawTable.totalRows) && rawTable.totalRows >= 0
        ? { totalRows: rawTable.totalRows }
        : { totalRows: rawTable.rows.length }),
      ...(typeof rawTable.truncated === 'boolean' ? { truncated: rawTable.truncated } : { truncated: false }),
    },
  };
}

function validateSafeChartPayload(rawChart) {
  if (rawChart === undefined || rawChart === null) return { ok: true, chart: undefined };
  if (!isPlainObject(rawChart) || hasUnsafeTree(rawChart, { forbidDynamicKeys: true }) || containsUnsafeHtmlOrScript(rawChart)) {
    return { ok: false, error: 'chart payload must be a safe plain object without HTML/script' };
  }
  const spec = rawChart.flint_spec;
  if (!isPlainObject(spec) || !isPlainObject(spec.data) || !Array.isArray(spec.data.values)) {
    return { ok: false, error: 'chart.flint_spec.data.values must be an array' };
  }
  if (!isPlainObject(spec.chart_spec) || typeof spec.chart_spec.chartType !== 'string' || !spec.chart_spec.chartType.trim()) {
    return { ok: false, error: 'chart.flint_spec.chart_spec.chartType must be a non-empty string' };
  }
  return { ok: true, chart: rawChart };
}

function normalizeRegisteredActionMap(registeredPackActions) {
  const map = new Map();
  if (!registeredPackActions) return map;
  const iterable = registeredPackActions instanceof Map
    ? registeredPackActions.values()
    : Array.isArray(registeredPackActions)
      ? registeredPackActions
      : [];
  for (const item of iterable) {
    const check = validateDomainStageActionDef(item);
    if (check.ok) {
      map.set(check.actionDef.name, check.actionDef);
    }
  }
  return map;
}

/**
 * Fail-closed validator for all Stage Actions:
 * - 4 base actions (`focus_report`, `set_report_filters`, `emit_composed_report`, `pin_report`)
 * - Registered namespaced domain-pack actions (`<packId>:<actionName>`)
 */
export function validateStageAction(rawAction, optionsOrRegistered = {}) {
  const options = Array.isArray(optionsOrRegistered) || optionsOrRegistered instanceof Map
    ? { registeredPackActions: optionsOrRegistered }
    : (optionsOrRegistered ?? {});

  if (!isPlainObject(rawAction) || hasUnsafeTree(rawAction, { forbidDynamicKeys: true })) {
    return { ok: false, error: 'Stage action must be a safe plain object' };
  }
  if (
    rawAction.readOnly === false
    || rawAction.read_only === false
    || rawAction.writesTruth === true
    || rawAction.writesLedger === true
    || rawAction.mutatesWorkspace === true
  ) {
    return { ok: false, error: 'Stage actions are strictly read-only and cannot mutate state' };
  }

  const actionName = typeof rawAction.action === 'string' ? rawAction.action.trim() : '';
  if (!actionName) {
    return { ok: false, error: 'Stage action requires a non-empty action name' };
  }

  let reason;
  if (rawAction.reason !== undefined) {
    reason = cleanShortString(rawAction.reason, 240);
    if (!reason) return { ok: false, error: 'Stage action reason is invalid' };
  }

  if (actionName === 'focus_report') {
    for (const k of Object.keys(rawAction)) {
      if (!['action', 'reportId', 'reason', 'readOnly', 'read_only'].includes(k)) {
        return { ok: false, error: `focus_report received unsupported field "${k}"` };
      }
    }
    const reportId = typeof rawAction.reportId === 'string' ? rawAction.reportId.trim() : '';
    if (!reportId || !REPORT_ID_RE.test(reportId)) {
      return { ok: false, error: 'focus_report requires a valid reportId' };
    }
    return {
      ok: true,
      action: {
        action: 'focus_report',
        reportId,
        ...(reason ? { reason } : {}),
        readOnly: true,
      },
    };
  }

  if (actionName === 'pin_report') {
    for (const k of Object.keys(rawAction)) {
      if (!['action', 'reportId', 'pinned', 'reason', 'readOnly', 'read_only'].includes(k)) {
        return { ok: false, error: `pin_report received unsupported field "${k}"` };
      }
    }
    const reportId = typeof rawAction.reportId === 'string' ? rawAction.reportId.trim() : '';
    if (!reportId || !REPORT_ID_RE.test(reportId)) {
      return { ok: false, error: 'pin_report requires a valid reportId' };
    }
    if (rawAction.pinned !== undefined && typeof rawAction.pinned !== 'boolean') {
      return { ok: false, error: 'pin_report.pinned must be a boolean' };
    }
    return {
      ok: true,
      action: {
        action: 'pin_report',
        reportId,
        pinned: rawAction.pinned !== false,
        ...(reason ? { reason } : {}),
        readOnly: true,
      },
    };
  }

  if (actionName === 'set_report_filters') {
    for (const k of Object.keys(rawAction)) {
      if (!['action', 'reportId', 'filters', 'reason', 'readOnly', 'read_only'].includes(k)) {
        return { ok: false, error: `set_report_filters received unsupported field "${k}"` };
      }
    }
    const reportId = typeof rawAction.reportId === 'string' ? rawAction.reportId.trim() : '';
    if (!reportId || !REPORT_ID_RE.test(reportId)) {
      return { ok: false, error: 'set_report_filters requires a valid reportId' };
    }
    if (!isPlainObject(rawAction.filters)) {
      return { ok: false, error: 'set_report_filters.filters must be a plain object' };
    }
    const filterEntries = Object.entries(rawAction.filters);
    if (filterEntries.length > MAX_REPORT_FILTERS) {
      return { ok: false, error: `set_report_filters supports at most ${MAX_REPORT_FILTERS} filter entries` };
    }

    let normalizedFilters = {};
    if (Array.isArray(options.filterDefs)) {
      const checked = validateReportFilterValues(options.filterDefs, rawAction.filters);
      if (!checked.ok) return { ok: false, error: checked.error };
      normalizedFilters = checked.values;
    } else {
      for (const [k, v] of filterEntries) {
        if (!FILTER_KEY_RE.test(k)) {
          return { ok: false, error: `Invalid filter key "${k}" in set_report_filters` };
        }
        if (v === null) {
          normalizedFilters[k] = null;
        } else if (typeof v === 'boolean') {
          normalizedFilters[k] = v;
        } else if (typeof v === 'number' && Number.isFinite(v)) {
          normalizedFilters[k] = v;
        } else if (typeof v === 'string') {
          if (v.length > 256 || STRICT_CONTROL_CHAR_RE.test(v) || containsUnsafeHtmlOrScript(v)) {
            return { ok: false, error: `Filter "${k}" contains unsafe or oversized string value` };
          }
          normalizedFilters[k] = v.trim();
        } else {
          return { ok: false, error: `Filter "${k}" must be a primitive string, number, boolean, or null` };
        }
      }
    }

    return {
      ok: true,
      action: {
        action: 'set_report_filters',
        reportId,
        filters: normalizedFilters,
        ...(reason ? { reason } : {}),
        readOnly: true,
      },
    };
  }

  if (actionName === 'set_shared_filters') {
    for (const k of Object.keys(rawAction)) {
      if (!['action', 'filters', 'sharedFilters', 'excludeSemanticMissing', 'exclude_semantic_missing', 'replace', 'reason', 'readOnly', 'read_only'].includes(k)) {
        return { ok: false, error: `set_shared_filters received unsupported field "${k}"` };
      }
    }
    const rawFiltersInput = rawAction.filters !== undefined ? rawAction.filters : rawAction.sharedFilters;
    const rawExclude = rawAction.excludeSemanticMissing !== undefined
      ? rawAction.excludeSemanticMissing
      : rawAction.exclude_semantic_missing;
    if (rawExclude !== undefined && typeof rawExclude !== 'boolean') {
      return { ok: false, error: 'set_shared_filters.excludeSemanticMissing must be a boolean' };
    }
    if (rawAction.replace !== undefined && typeof rawAction.replace !== 'boolean') {
      return { ok: false, error: 'set_shared_filters.replace must be a boolean' };
    }
    if (rawFiltersInput === undefined && rawExclude === undefined) {
      return { ok: false, error: 'set_shared_filters requires filters/sharedFilters and/or excludeSemanticMissing' };
    }
    let normalizedFilters = {};
    if (rawFiltersInput !== undefined) {
      const filtersCheck = validateSharedFiltersMap(rawFiltersInput, {
        label: 'set_shared_filters.filters',
        filterDefs: options.sharedFilterDefs ?? options.filterDefs ?? null,
      });
      if (!filtersCheck.ok) return { ok: false, error: filtersCheck.error };
      normalizedFilters = filtersCheck.filters;
    }
    return {
      ok: true,
      action: {
        action: 'set_shared_filters',
        filters: normalizedFilters,
        ...(rawExclude !== undefined ? { excludeSemanticMissing: rawExclude } : {}),
        ...(rawAction.replace === true ? { replace: true } : {}),
        ...(reason ? { reason } : {}),
        readOnly: true,
      },
    };
  }

  if (actionName === 'switch_stage_view') {
    for (const k of Object.keys(rawAction)) {
      if (!['action', 'stageViewId', 'viewId', 'reason', 'readOnly', 'read_only'].includes(k)) {
        return { ok: false, error: `switch_stage_view received unsupported field "${k}"` };
      }
    }
    const rawViewId = rawAction.stageViewId !== undefined ? rawAction.stageViewId : rawAction.viewId;
    const stageViewId = typeof rawViewId === 'string' ? rawViewId.trim() : '';
    if (!stageViewId || !REPORT_ID_RE.test(stageViewId)) {
      return { ok: false, error: 'switch_stage_view requires a valid stageViewId' };
    }
    return {
      ok: true,
      action: {
        action: 'switch_stage_view',
        stageViewId,
        ...(reason ? { reason } : {}),
        readOnly: true,
      },
    };
  }

  if (actionName === 'focus_entity') {
    for (const k of Object.keys(rawAction)) {
      if (!['action', 'entity', 'key', 'entityKey', 'value', 'entityValue', 'label', 'entityLabel', 'clear', 'reason', 'readOnly', 'read_only'].includes(k)) {
        return { ok: false, error: `focus_entity received unsupported field "${k}"` };
      }
    }
    if (rawAction.clear !== undefined && typeof rawAction.clear !== 'boolean') {
      return { ok: false, error: 'focus_entity.clear must be a boolean' };
    }
    let entity;
    if (rawAction.clear === true || rawAction.entity === null) {
      entity = null;
    } else if (rawAction.entity !== undefined) {
      const entityCheck = validateFocusEntityObject(rawAction.entity, { label: 'focus_entity.entity', allowNull: true });
      if (!entityCheck.ok) return { ok: false, error: entityCheck.error };
      entity = entityCheck.entity;
    } else {
      const candidate = {
        key: rawAction.key ?? rawAction.entityKey,
        value: rawAction.value ?? rawAction.entityValue,
        ...(rawAction.label !== undefined || rawAction.entityLabel !== undefined
          ? { label: rawAction.label ?? rawAction.entityLabel }
          : {}),
      };
      const entityCheck = validateFocusEntityObject(candidate, { label: 'focus_entity', allowNull: false });
      if (!entityCheck.ok) return { ok: false, error: entityCheck.error };
      entity = entityCheck.entity;
    }
    return {
      ok: true,
      action: {
        action: 'focus_entity',
        entity,
        ...(reason ? { reason } : {}),
        readOnly: true,
      },
    };
  }

  if (actionName === 'emit_composed_report') {
    const allowedWrapperKeys = new Set([
      'action',
      'report',
      'id',
      'reportId',
      'title',
      'badge',
      'subtitle',
      'blocks',
      'chart',
      'table',
      'provenance',
      'reason',
      'readOnly',
      'read_only',
    ]);
    for (const k of Object.keys(rawAction)) {
      if (!allowedWrapperKeys.has(k)) {
        return { ok: false, error: `emit_composed_report received unsupported field "${k}"` };
      }
    }

    const reportInput = rawAction.report !== undefined ? rawAction.report : rawAction;
    if (!isPlainObject(reportInput)) {
      return { ok: false, error: 'emit_composed_report.report must be a plain object' };
    }
    const allowedReportKeys = new Set([
      'id',
      'reportId',
      'title',
      'badge',
      'subtitle',
      'blocks',
      'chart',
      'table',
      'provenance',
      'action',
      'reason',
      'readOnly',
      'read_only',
    ]);
    for (const k of Object.keys(reportInput)) {
      if (!allowedReportKeys.has(k)) {
        return { ok: false, error: `emit_composed_report report contains unsupported field "${k}"` };
      }
    }

    const title = cleanShortString(reportInput.title, 160);
    if (!title) {
      return { ok: false, error: 'emit_composed_report requires a safe non-empty title' };
    }

    const rawId = reportInput.id ?? reportInput.reportId;
    let id;
    if (rawId !== undefined) {
      const cleanId = typeof rawId === 'string' ? rawId.trim() : '';
      if (!cleanId || !REPORT_ID_RE.test(cleanId)) {
        return { ok: false, error: `emit_composed_report has invalid report id "${String(rawId)}"` };
      }
      id = cleanId;
    }

    let badge;
    if (reportInput.badge !== undefined) {
      badge = cleanShortString(reportInput.badge, 64);
      if (!badge) return { ok: false, error: 'emit_composed_report has invalid badge' };
    }
    let subtitle;
    if (reportInput.subtitle !== undefined) {
      subtitle = cleanShortString(reportInput.subtitle, 240);
      if (!subtitle) return { ok: false, error: 'emit_composed_report has invalid subtitle' };
    }

    const blocks = [];
    if (reportInput.blocks !== undefined) {
      if (!Array.isArray(reportInput.blocks) || reportInput.blocks.length > MAX_STAGE_BLOCKS) {
        return { ok: false, error: `emit_composed_report.blocks must be an array (<= ${MAX_STAGE_BLOCKS})` };
      }
      const seenBlockIds = new Set();
      for (let idx = 0; idx < reportInput.blocks.length; idx += 1) {
        const blockCheck = validateStageBlock(reportInput.blocks[idx], idx);
        if (!blockCheck.ok) return { ok: false, error: blockCheck.error };
        if (seenBlockIds.has(blockCheck.block.id)) {
          return { ok: false, error: `Duplicate block id "${blockCheck.block.id}" in emit_composed_report` };
        }
        seenBlockIds.add(blockCheck.block.id);
        blocks.push(blockCheck.block);
      }
    }

    const chartCheck = validateSafeChartPayload(reportInput.chart);
    if (!chartCheck.ok) return { ok: false, error: chartCheck.error };

    const tableCheck = validateSafeTablePayload(reportInput.table);
    if (!tableCheck.ok) return { ok: false, error: tableCheck.error };

    if (blocks.length === 0 && !chartCheck.chart && !tableCheck.table) {
      return {
        ok: false,
        error: 'emit_composed_report requires at least one block, chart, or table',
      };
    }

    let provenance;
    if (reportInput.provenance !== undefined) {
      if (!isPlainObject(reportInput.provenance) || containsUnsafeHtmlOrScript(reportInput.provenance)) {
        return { ok: false, error: 'emit_composed_report.provenance must be a safe plain object' };
      }
      provenance = reportInput.provenance;
    }

    return {
      ok: true,
      action: {
        action: 'emit_composed_report',
        report: {
          ...(id ? { id } : {}),
          title,
          ...(badge ? { badge } : {}),
          ...(subtitle ? { subtitle } : {}),
          blocks,
          ...(chartCheck.chart ? { chart: chartCheck.chart } : {}),
          ...(tableCheck.table ? { table: tableCheck.table } : {}),
          ...(provenance ? { provenance } : {}),
        },
        ...(reason ? { reason } : {}),
        readOnly: true,
      },
    };
  }

  // Domain-pack namespaced action `<packId>:<actionName>`
  const packMatch = PACK_STAGE_ACTION_NAME_RE.exec(actionName);
  if (!packMatch) {
    return { ok: false, error: `Unknown stage action "${actionName}"` };
  }
  const registeredMap = normalizeRegisteredActionMap(options.registeredPackActions);
  const actionDef = registeredMap.get(actionName);
  if (!actionDef) {
    return { ok: false, error: `Unregistered domain pack stage action "${actionName}"` };
  }

  for (const k of Object.keys(rawAction)) {
    if (!['action', 'params', 'reportId', 'reason', 'readOnly', 'read_only'].includes(k)) {
      return { ok: false, error: `Stage action "${actionName}" received unsupported field "${k}"` };
    }
  }

  let reportId;
  if (rawAction.reportId !== undefined) {
    const clean = typeof rawAction.reportId === 'string' ? rawAction.reportId.trim() : '';
    if (!clean || !REPORT_ID_RE.test(clean)) {
      return { ok: false, error: `Stage action "${actionName}" has invalid reportId` };
    }
    reportId = clean;
  }

  const paramsCheck = validateValueAgainstFlatSchema(actionDef.parameters, rawAction.params);
  if (!paramsCheck.ok) {
    return { ok: false, error: `Stage action "${actionName}": ${paramsCheck.error}` };
  }

  return {
    ok: true,
    action: {
      action: actionName,
      packId: actionDef.packId,
      actionName: actionDef.actionName,
      ...(reportId ? { reportId } : {}),
      params: paramsCheck.params,
      ...(reason ? { reason } : {}),
      readOnly: true,
    },
  };
}

const DEFAULT_BADGE_BY_KIND = Object.freeze({
  preset: '预设报表',
  artifact: '会话产物',
  db_probe: '数据概览',
  workspace_progress: '工作区进度',
});

/**
 * Fail-closed normalization for Workspace Report Stage cards.
 * Returns normalized card object or `null` if malformed or unsafe.
 */
export function normalizeReportStageCard(raw) {
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { forbidDynamicKeys: true })) {
    return null;
  }
  if (containsUnsafeHtmlOrScript(raw)) {
    return null;
  }

  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || !REPORT_ID_RE.test(id)) return null;

  const kind = typeof raw.kind === 'string' ? raw.kind.trim() : '';
  if (!CARD_KIND_SET.has(kind)) return null;

  const title = cleanShortString(raw.title, 160);
  if (!title) return null;

  const badge = raw.badge !== undefined && raw.badge !== null
    ? cleanShortString(raw.badge, 64)
    : DEFAULT_BADGE_BY_KIND[kind];
  if (!badge) return null;

  const source = cleanShortString(raw.source, 128);
  if (!source) return null;

  let packId;
  if (raw.packId !== undefined && raw.packId !== null) {
    const cleanPack = typeof raw.packId === 'string' ? raw.packId.trim() : '';
    if (!PACK_ID_RE.test(cleanPack)) return null;
    packId = cleanPack;
  }

  let subtitle;
  if (raw.subtitle !== undefined && raw.subtitle !== null) {
    subtitle = cleanShortString(raw.subtitle, 240);
    if (!subtitle) return null;
  }

  let description;
  if (raw.description !== undefined && raw.description !== null) {
    description = cleanShortString(raw.description, 500, { allowMultiline: true });
    if (!description) return null;
  }

  let status = 'ready';
  if (raw.status !== undefined && raw.status !== null) {
    const cleanStatus = typeof raw.status === 'string' ? raw.status.trim() : '';
    if (!CARD_STATUS_SET.has(cleanStatus)) return null;
    status = cleanStatus;
  }

  let statusReason;
  if (raw.statusReason !== undefined && raw.statusReason !== null) {
    statusReason = cleanShortString(raw.statusReason, 240);
    if (!statusReason) return null;
  }

  const pinned = raw.pinned === true;
  const stale = raw.stale === true;

  let fingerprint;
  if (raw.fingerprint !== undefined && raw.fingerprint !== null) {
    fingerprint = cleanShortString(String(raw.fingerprint), 160);
    if (!fingerprint) return null;
  }

  let filters;
  if (raw.filters !== undefined && raw.filters !== null) {
    const filterCheck = validateReportFilterDefs(raw.filters);
    if (!filterCheck.ok) return null;
    filters = filterCheck.filters;
  }

  let activeFilters;
  if (raw.activeFilters !== undefined && raw.activeFilters !== null) {
    if (!isPlainObject(raw.activeFilters)) return null;
    activeFilters = raw.activeFilters;
  }

  let blocks;
  if (raw.blocks !== undefined && raw.blocks !== null) {
    if (!Array.isArray(raw.blocks) || raw.blocks.length > MAX_STAGE_BLOCKS) return null;
    blocks = [];
    for (let idx = 0; idx < raw.blocks.length; idx += 1) {
      const check = validateStageBlock(raw.blocks[idx], idx);
      if (!check.ok) return null;
      blocks.push(check.block);
    }
  }

  let chart;
  if (raw.chart !== undefined && raw.chart !== null) {
    const chartCheck = validateSafeChartPayload(raw.chart);
    if (!chartCheck.ok) return null;
    chart = chartCheck.chart;
  }

  let table;
  if (raw.table !== undefined && raw.table !== null) {
    const tableCheck = validateSafeTablePayload(raw.table);
    if (!tableCheck.ok) return null;
    table = tableCheck.table;
  }

  let isolatedPanelUrl;
  if (raw.isolatedPanelUrl !== undefined && raw.isolatedPanelUrl !== null) {
    isolatedPanelUrl = validateSafeRelativeUrl(raw.isolatedPanelUrl);
    if (!isolatedPanelUrl) return null;
  }

  let provenance;
  if (raw.provenance !== undefined && raw.provenance !== null) {
    if (!isPlainObject(raw.provenance)) return null;
    provenance = raw.provenance;
  }

  let updatedAt;
  if (typeof raw.updatedAt === 'string' && raw.updatedAt.trim()) {
    updatedAt = raw.updatedAt.trim().slice(0, 64);
  } else if (typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)) {
    updatedAt = raw.updatedAt;
  }

  let span;
  if (raw.span !== undefined && raw.span !== null) {
    const cleanSpan = typeof raw.span === 'string' ? raw.span.trim() : '';
    if (!CARD_SPAN_SET.has(cleanSpan)) return null;
    span = cleanSpan;
  }

  let stageViewId;
  if (raw.stageViewId !== undefined && raw.stageViewId !== null) {
    const cleanView = typeof raw.stageViewId === 'string' ? raw.stageViewId.trim() : '';
    if (!cleanView || !REPORT_ID_RE.test(cleanView)) return null;
    stageViewId = cleanView;
  }

  let subscribesTo;
  if (raw.subscribesTo !== undefined && raw.subscribesTo !== null) {
    const subCheck = validateReportSubscribesTo(raw.subscribesTo);
    if (!subCheck.ok) return null;
    subscribesTo = subCheck.subscribesTo;
  }

  let analysisIndexId;
  if (raw.analysisIndexId !== undefined && raw.analysisIndexId !== null) {
    const cleanIdx = typeof raw.analysisIndexId === 'string' ? raw.analysisIndexId.trim() : '';
    if (!cleanIdx || !REPORT_ID_RE.test(cleanIdx)) return null;
    analysisIndexId = cleanIdx;
  }

  let analysisIndexFingerprint;
  if (raw.analysisIndexFingerprint !== undefined && raw.analysisIndexFingerprint !== null) {
    analysisIndexFingerprint = cleanShortString(String(raw.analysisIndexFingerprint), 160);
    if (!analysisIndexFingerprint) return null;
  }

  let excludeSemanticMissing;
  if (raw.excludeSemanticMissing !== undefined && raw.excludeSemanticMissing !== null) {
    if (typeof raw.excludeSemanticMissing !== 'boolean') return null;
    excludeSemanticMissing = raw.excludeSemanticMissing;
  }

  let focusedEntity;
  if (raw.focusedEntity !== undefined) {
    const entCheck = validateFocusEntityObject(raw.focusedEntity, { label: 'focusedEntity', allowNull: true });
    if (!entCheck.ok) return null;
    focusedEntity = entCheck.entity;
  }

  return {
    id,
    kind,
    title,
    badge,
    source,
    ...(packId ? { packId } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(description ? { description } : {}),
    ...(span ? { span } : {}),
    ...(stageViewId ? { stageViewId } : {}),
    ...(subscribesTo ? { subscribesTo } : {}),
    ...(analysisIndexId ? { analysisIndexId } : {}),
    ...(analysisIndexFingerprint ? { analysisIndexFingerprint } : {}),
    ...(excludeSemanticMissing !== undefined ? { excludeSemanticMissing } : {}),
    ...(focusedEntity !== undefined ? { focusedEntity } : {}),
    status,
    ...(statusReason ? { statusReason } : {}),
    pinned,
    stale,
    ...(fingerprint ? { fingerprint } : {}),
    ...(filters ? { filters } : {}),
    ...(activeFilters ? { activeFilters } : {}),
    ...(blocks ? { blocks } : {}),
    ...(chart ? { chart } : {}),
    ...(table ? { table } : {}),
    ...(isolatedPanelUrl ? { isolatedPanelUrl } : {}),
    ...(provenance ? { provenance } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  };
}

/**
 * Fail-closed validator for IsolatedDomainPanel read-only return postMessages (ADR-0020).
 * Whitelists ONLY `phytory:stage-select`, `phytory:stage-cite`, `phytory:stage-send-canvas`.
 * Rejects `phytory:send-prompt`, write flags, auto-send flags, HTML/JS, prototype pollution,
 * and oversized payloads.
 */
export function validateIsolatedPanelReturnMessage(rawMessage, options = {}) {
  const maxBytes = Number.isInteger(options?.maxBytes) && options.maxBytes > 0
    ? Math.min(options.maxBytes, MAX_ISOLATED_PANEL_MESSAGE_BYTES)
    : MAX_ISOLATED_PANEL_MESSAGE_BYTES;

  if (!isPlainObject(rawMessage)) {
    return { ok: false, error: 'Isolated panel message must be a plain object' };
  }
  if (hasUnsafeTree(rawMessage, { maxDepth: 12, maxNodes: 2000, forbidDynamicKeys: true })) {
    return { ok: false, error: 'Isolated panel message contains forbidden keys, unsafe structure, or prototype pollution' };
  }
  if (containsUnsafeHtmlOrScript(rawMessage, { maxDepth: 12, maxNodes: 2000 })) {
    return { ok: false, error: 'Isolated panel message must not contain raw HTML or script payloads' };
  }

  let serialized;
  try {
    serialized = JSON.stringify(rawMessage);
  } catch {
    return { ok: false, error: 'Isolated panel message is not JSON-serializable' };
  }
  if (typeof serialized !== 'string' || utf8ByteLength(serialized) > maxBytes) {
    return { ok: false, error: `Isolated panel message exceeds max size of ${maxBytes} bytes` };
  }

  if (
    rawMessage.readOnly === false
    || rawMessage.read_only === false
    || rawMessage.writesTruth === true
    || rawMessage.writesLedger === true
    || rawMessage.mutatesWorkspace === true
    || rawMessage.autoSend === true
    || rawMessage.autoSubmit === true
    || rawMessage.submit === true
  ) {
    return { ok: false, error: 'Isolated panel return events must be strictly read-only and never auto-send prompts' };
  }

  const type = typeof rawMessage.type === 'string' ? rawMessage.type.trim() : '';
  if (type === 'phytory:send-prompt') {
    return { ok: false, error: 'phytory:send-prompt is explicitly forbidden; isolated panels cannot auto-submit prompts' };
  }
  if (!ISOLATED_PANEL_EVENT_SET.has(type)) {
    return {
      ok: false,
      error: `Unsupported isolated panel return event "${String(rawMessage.type)}"; allowed: ${ISOLATED_PANEL_RETURN_EVENT_TYPES.join(', ')}`,
    };
  }

  const panelId = typeof rawMessage.panelId === 'string' ? rawMessage.panelId.trim() : '';
  if (!panelId || panelId.length > 64 || !REPORT_ID_RE.test(panelId)) {
    return { ok: false, error: 'Isolated panel return event requires a valid panelId' };
  }
  if (typeof options?.expectedPanelId === 'string' && options.expectedPanelId.trim() && panelId !== options.expectedPanelId.trim()) {
    return { ok: false, error: `Isolated panel return event panelId "${panelId}" does not match expected "${options.expectedPanelId.trim()}"` };
  }

  if (type === 'phytory:stage-select') {
    for (const k of Object.keys(rawMessage)) {
      if (!['type', 'panelId', 'focusEntity', 'sharedFilters', 'readOnly'].includes(k)) {
        return { ok: false, error: `phytory:stage-select contains unsupported field "${k}"` };
      }
    }
    if (rawMessage.focusEntity === undefined && rawMessage.sharedFilters === undefined) {
      return { ok: false, error: 'phytory:stage-select requires focusEntity and/or sharedFilters' };
    }
    let focusEntity;
    if (rawMessage.focusEntity !== undefined) {
      const feCheck = validateFocusEntityObject(rawMessage.focusEntity, { label: 'focusEntity', allowNull: true });
      if (!feCheck.ok) return { ok: false, error: feCheck.error };
      focusEntity = feCheck.entity;
    }
    let sharedFilters;
    if (rawMessage.sharedFilters !== undefined) {
      const sfCheck = validateSharedFiltersMap(rawMessage.sharedFilters, {
        label: 'sharedFilters',
        filterDefs: options?.sharedFilterDefs ?? null,
      });
      if (!sfCheck.ok) return { ok: false, error: sfCheck.error };
      sharedFilters = sfCheck.filters;
    }
    return {
      ok: true,
      event: {
        type: 'phytory:stage-select',
        panelId,
        ...(focusEntity !== undefined ? { focusEntity } : {}),
        ...(sharedFilters !== undefined ? { sharedFilters } : {}),
        readOnly: true,
      },
    };
  }

  if (type === 'phytory:stage-cite') {
    for (const k of Object.keys(rawMessage)) {
      if (!['type', 'panelId', 'citation', 'draftPrompt', 'readOnly'].includes(k)) {
        return { ok: false, error: `phytory:stage-cite contains unsupported field "${k}"` };
      }
    }
    if (!isPlainObject(rawMessage.citation)) {
      return { ok: false, error: 'phytory:stage-cite requires a citation object' };
    }
    for (const ck of Object.keys(rawMessage.citation)) {
      if (!['title', 'summary', 'entityId', 'entityLabel', 'fields'].includes(ck)) {
        return { ok: false, error: `phytory:stage-cite.citation contains unsupported field "${ck}"` };
      }
    }
    const title = cleanShortString(rawMessage.citation.title, 160);
    if (!title) return { ok: false, error: 'phytory:stage-cite.citation requires a safe non-empty title' };
    const summary = cleanShortString(rawMessage.citation.summary, 1000, { allowMultiline: true });
    if (!summary) return { ok: false, error: 'phytory:stage-cite.citation requires a safe non-empty summary' };

    const citation = { title, summary };
    if (rawMessage.citation.entityId !== undefined) {
      const entityId = cleanShortString(String(rawMessage.citation.entityId), 128);
      if (!entityId) return { ok: false, error: 'phytory:stage-cite.citation.entityId is invalid' };
      citation.entityId = entityId;
    }
    if (rawMessage.citation.entityLabel !== undefined) {
      const entityLabel = cleanShortString(rawMessage.citation.entityLabel, 160);
      if (!entityLabel) return { ok: false, error: 'phytory:stage-cite.citation.entityLabel is invalid' };
      citation.entityLabel = entityLabel;
    }
    if (rawMessage.citation.fields !== undefined) {
      if (!isPlainObject(rawMessage.citation.fields)) {
        return { ok: false, error: 'phytory:stage-cite.citation.fields must be a flat plain object' };
      }
      const fieldEntries = Object.entries(rawMessage.citation.fields);
      if (fieldEntries.length > 24) {
        return { ok: false, error: 'phytory:stage-cite.citation.fields supports at most 24 entries' };
      }
      const fields = {};
      for (const [fk, fv] of fieldEntries) {
        const cleanKey = cleanShortString(fk, 64);
        if (!cleanKey) return { ok: false, error: `phytory:stage-cite.citation.fields invalid key "${fk}"` };
        if (typeof fv === 'boolean' || (typeof fv === 'number' && Number.isFinite(fv))) {
          fields[cleanKey] = fv;
        } else if (typeof fv === 'string') {
          const cleanVal = cleanShortString(fv, 256);
          if (!cleanVal) return { ok: false, error: `phytory:stage-cite.citation.fields["${fk}"] is invalid` };
          fields[cleanKey] = cleanVal;
        } else {
          return { ok: false, error: `phytory:stage-cite.citation.fields["${fk}"] must be primitive (string/number/boolean)` };
        }
      }
      citation.fields = fields;
    }

    let draftPrompt;
    if (rawMessage.draftPrompt !== undefined) {
      draftPrompt = cleanShortString(rawMessage.draftPrompt, 1000, { allowMultiline: true });
      if (!draftPrompt) return { ok: false, error: 'phytory:stage-cite.draftPrompt is invalid' };
    }

    return {
      ok: true,
      event: {
        type: 'phytory:stage-cite',
        panelId,
        citation,
        ...(draftPrompt ? { draftPrompt } : {}),
        readOnly: true,
      },
    };
  }

  // phytory:stage-send-canvas
  for (const k of Object.keys(rawMessage)) {
    if (!['type', 'panelId', 'report', 'readOnly'].includes(k)) {
      return { ok: false, error: `phytory:stage-send-canvas contains unsupported field "${k}"` };
    }
  }
  if (!isPlainObject(rawMessage.report)) {
    return { ok: false, error: 'phytory:stage-send-canvas requires a report object' };
  }
  for (const rk of Object.keys(rawMessage.report)) {
    if (!['id', 'title', 'subtitle', 'badge', 'blocks', 'provenance'].includes(rk)) {
      return { ok: false, error: `phytory:stage-send-canvas.report contains unsupported field "${rk}"` };
    }
  }
  const id = typeof rawMessage.report.id === 'string' ? rawMessage.report.id.trim() : '';
  if (!id || !REPORT_ID_RE.test(id)) {
    return { ok: false, error: 'phytory:stage-send-canvas.report requires a valid id' };
  }
  const title = cleanShortString(rawMessage.report.title, 160);
  if (!title) {
    return { ok: false, error: 'phytory:stage-send-canvas.report requires a safe non-empty title' };
  }
  let subtitle;
  if (rawMessage.report.subtitle !== undefined) {
    subtitle = cleanShortString(rawMessage.report.subtitle, 240);
    if (!subtitle) return { ok: false, error: 'phytory:stage-send-canvas.report.subtitle is invalid' };
  }
  let badge;
  if (rawMessage.report.badge !== undefined) {
    badge = cleanShortString(rawMessage.report.badge, 64);
    if (!badge) return { ok: false, error: 'phytory:stage-send-canvas.report.badge is invalid' };
  }
  if (!Array.isArray(rawMessage.report.blocks) || rawMessage.report.blocks.length === 0 || rawMessage.report.blocks.length > MAX_STAGE_BLOCKS) {
    return { ok: false, error: `phytory:stage-send-canvas.report.blocks must be an array of 1..${MAX_STAGE_BLOCKS} blocks` };
  }
  const blocks = [];
  const seenBlockIds = new Set();
  for (let i = 0; i < rawMessage.report.blocks.length; i += 1) {
    const check = validateStageBlock(rawMessage.report.blocks[i], i);
    if (!check.ok) return { ok: false, error: check.error };
    if (seenBlockIds.has(check.block.id)) {
      return { ok: false, error: `Duplicate block id "${check.block.id}" in phytory:stage-send-canvas` };
    }
    seenBlockIds.add(check.block.id);
    blocks.push(check.block);
  }
  let provenance;
  if (rawMessage.report.provenance !== undefined) {
    if (!isPlainObject(rawMessage.report.provenance)) {
      return { ok: false, error: 'phytory:stage-send-canvas.report.provenance must be a flat plain object' };
    }
    const provEntries = Object.entries(rawMessage.report.provenance);
    if (provEntries.length > 24) {
      return { ok: false, error: 'phytory:stage-send-canvas.report.provenance supports at most 24 entries' };
    }
    provenance = {};
    for (const [pk, pv] of provEntries) {
      const cleanKey = cleanShortString(pk, 64);
      if (!cleanKey) return { ok: false, error: `Invalid provenance key "${pk}"` };
      if (typeof pv === 'boolean' || (typeof pv === 'number' && Number.isFinite(pv))) {
        provenance[cleanKey] = pv;
      } else if (typeof pv === 'string') {
        const cleanVal = cleanShortString(pv, 256);
        if (!cleanVal) return { ok: false, error: `Invalid provenance value for "${pk}"` };
        provenance[cleanKey] = cleanVal;
      } else {
        return { ok: false, error: `Provenance "${pk}" must be a primitive value` };
      }
    }
  }
  return {
    ok: true,
    event: {
      type: 'phytory:stage-send-canvas',
      panelId,
      report: {
        id,
        title,
        ...(subtitle ? { subtitle } : {}),
        ...(badge ? { badge } : {}),
        blocks,
        ...(provenance ? { provenance } : {}),
      },
      readOnly: true,
    },
  };
}

/**
 * Validate lightweight explicit Stage Context chip metadata (ADR-0020).
 * Strictly forbids raw data table rows or uncontrolled blobs.
 */
export function validateStageContextChipPayload(raw) {
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { maxDepth: 6, maxNodes: 400, forbidDynamicKeys: true })) {
    return { ok: false, error: 'StageContextChipPayload must be a safe plain object' };
  }
  if (containsUnsafeHtmlOrScript(raw, { maxDepth: 6, maxNodes: 400 })) {
    return { ok: false, error: 'StageContextChipPayload must not contain raw HTML or script' };
  }
  const allowedKeys = new Set([
    'workspaceId',
    'stageViewId',
    'stageViewTitle',
    'analysisIndexFingerprint',
    'excludeSemanticMissing',
    'sharedFilters',
    'focusedEntity',
    'selectedVariable',
    'activeReportId',
  ]);
  for (const k of Object.keys(raw)) {
    if (!allowedKeys.has(k)) {
      return { ok: false, error: `StageContextChipPayload contains unsupported field "${k}" (raw data tables are forbidden)` };
    }
  }
  const serialized = JSON.stringify(raw);
  if (utf8ByteLength(serialized) > MAX_STAGE_CONTEXT_CHIP_BYTES) {
    return { ok: false, error: `StageContextChipPayload exceeds max size of ${MAX_STAGE_CONTEXT_CHIP_BYTES} bytes` };
  }
  const workspaceId = cleanShortString(raw.workspaceId, 128);
  if (!workspaceId) {
    return { ok: false, error: 'StageContextChipPayload requires a safe non-empty workspaceId' };
  }
  if (typeof raw.excludeSemanticMissing !== 'boolean') {
    return { ok: false, error: 'StageContextChipPayload.excludeSemanticMissing must be a boolean' };
  }
  const filtersCheck = validateSharedFiltersMap(raw.sharedFilters ?? {}, { label: 'StageContextChipPayload.sharedFilters' });
  if (!filtersCheck.ok) return { ok: false, error: filtersCheck.error };

  const out = {
    workspaceId,
    excludeSemanticMissing: raw.excludeSemanticMissing,
    sharedFilters: filtersCheck.filters,
  };
  if (raw.stageViewId !== undefined && raw.stageViewId !== null) {
    const viewId = typeof raw.stageViewId === 'string' ? raw.stageViewId.trim() : '';
    if (!viewId || !REPORT_ID_RE.test(viewId)) {
      return { ok: false, error: 'StageContextChipPayload.stageViewId is invalid' };
    }
    out.stageViewId = viewId;
  }
  if (raw.stageViewTitle !== undefined && raw.stageViewTitle !== null) {
    const vt = cleanShortString(raw.stageViewTitle, 120);
    if (!vt) return { ok: false, error: 'StageContextChipPayload.stageViewTitle is invalid' };
    out.stageViewTitle = vt;
  }
  if (raw.analysisIndexFingerprint !== undefined && raw.analysisIndexFingerprint !== null) {
    const fp = cleanShortString(raw.analysisIndexFingerprint, 160);
    if (!fp) return { ok: false, error: 'StageContextChipPayload.analysisIndexFingerprint is invalid' };
    out.analysisIndexFingerprint = fp;
  }
  if (raw.focusedEntity !== undefined) {
    const feCheck = validateFocusEntityObject(raw.focusedEntity, { label: 'StageContextChipPayload.focusedEntity', allowNull: true });
    if (!feCheck.ok) return { ok: false, error: feCheck.error };
    out.focusedEntity = feCheck.entity;
  }
  if (raw.selectedVariable !== undefined) {
    if (raw.selectedVariable === null) {
      out.selectedVariable = null;
    } else if (isPlainObject(raw.selectedVariable)) {
      for (const vk of Object.keys(raw.selectedVariable)) {
        if (!['name', 'label', 'group', 'missingCodes'].includes(vk)) {
          return { ok: false, error: `StageContextChipPayload.selectedVariable has unsupported field "${vk}"` };
        }
      }
      const name = typeof raw.selectedVariable.name === 'string' ? raw.selectedVariable.name.trim() : '';
      if (!name || !VARIABLE_NAME_RE.test(name)) {
        return { ok: false, error: 'StageContextChipPayload.selectedVariable.name is invalid' };
      }
      const label = cleanShortString(raw.selectedVariable.label ?? name, 200);
      if (!label) return { ok: false, error: 'StageContextChipPayload.selectedVariable.label is invalid' };
      const sv = { name, label };
      if (raw.selectedVariable.group !== undefined) {
        const g = cleanShortString(raw.selectedVariable.group, 120);
        if (!g) return { ok: false, error: 'StageContextChipPayload.selectedVariable.group is invalid' };
        sv.group = g;
      }
      if (raw.selectedVariable.missingCodes !== undefined) {
        if (!Array.isArray(raw.selectedVariable.missingCodes) || raw.selectedVariable.missingCodes.length > 32) {
          return { ok: false, error: 'StageContextChipPayload.selectedVariable.missingCodes must be an array (<= 32)' };
        }
        const mcs = [];
        for (const c of raw.selectedVariable.missingCodes) {
          if (typeof c === 'number' && Number.isFinite(c)) {
            mcs.push(c);
          } else if (typeof c === 'string') {
            const cleanC = cleanShortString(c, 64);
            if (!cleanC) return { ok: false, error: 'StageContextChipPayload.selectedVariable.missingCodes contains invalid string' };
            mcs.push(cleanC);
          } else {
            return { ok: false, error: 'StageContextChipPayload.selectedVariable.missingCodes entries must be string or finite number' };
          }
        }
        sv.missingCodes = mcs;
      }
      out.selectedVariable = sv;
    } else {
      return { ok: false, error: 'StageContextChipPayload.selectedVariable must be null or plain object' };
    }
  }
  if (raw.activeReportId !== undefined) {
    if (raw.activeReportId === null) {
      out.activeReportId = null;
    } else {
      const rid = typeof raw.activeReportId === 'string' ? raw.activeReportId.trim() : '';
      if (!rid || !REPORT_ID_RE.test(rid)) {
        return { ok: false, error: 'StageContextChipPayload.activeReportId is invalid' };
      }
      out.activeReportId = rid;
    }
  }
  return { ok: true, payload: out };
}

/**
 * Validate Canvas snapshot / View Replay provenance context (ADR-0020).
 */
export function validateCanvasReplayContext(raw) {
  if (!isPlainObject(raw) || hasUnsafeTree(raw, { maxDepth: 6, maxNodes: 500, forbidDynamicKeys: true })) {
    return { ok: false, error: 'CanvasReplayContext must be a safe plain object' };
  }
  if (containsUnsafeHtmlOrScript(raw, { maxDepth: 6, maxNodes: 500 })) {
    return { ok: false, error: 'CanvasReplayContext must not contain raw HTML or script' };
  }
  const allowedKeys = new Set([
    'version',
    'workspaceId',
    'stageViewId',
    'reportId',
    'packId',
    'analysisIndexFingerprint',
    'excludeSemanticMissing',
    'sharedFilters',
    'cardFilters',
    'focusedEntity',
    'sourceSessionId',
    'capturedAt',
  ]);
  for (const k of Object.keys(raw)) {
    if (!allowedKeys.has(k)) {
      return { ok: false, error: `CanvasReplayContext contains unsupported field "${k}"` };
    }
  }
  const serialized = JSON.stringify(raw);
  if (utf8ByteLength(serialized) > MAX_CANVAS_REPLAY_CONTEXT_BYTES) {
    return { ok: false, error: `CanvasReplayContext exceeds max size of ${MAX_CANVAS_REPLAY_CONTEXT_BYTES} bytes` };
  }
  if (raw.version !== 1) {
    return { ok: false, error: `CanvasReplayContext.version must be 1 (got "${String(raw.version)}")` };
  }
  const workspaceId = cleanShortString(raw.workspaceId, 128);
  if (!workspaceId) {
    return { ok: false, error: 'CanvasReplayContext requires a safe non-empty workspaceId' };
  }
  const capturedAt = cleanShortString(raw.capturedAt, 64);
  if (!capturedAt) {
    return { ok: false, error: 'CanvasReplayContext requires a valid capturedAt timestamp string' };
  }

  const out = { version: 1, workspaceId, capturedAt };
  if (raw.stageViewId !== undefined && raw.stageViewId !== null) {
    const vid = typeof raw.stageViewId === 'string' ? raw.stageViewId.trim() : '';
    if (!vid || !REPORT_ID_RE.test(vid)) return { ok: false, error: 'CanvasReplayContext.stageViewId is invalid' };
    out.stageViewId = vid;
  }
  if (raw.reportId !== undefined && raw.reportId !== null) {
    const rid = typeof raw.reportId === 'string' ? raw.reportId.trim() : '';
    if (!rid || !REPORT_ID_RE.test(rid)) return { ok: false, error: 'CanvasReplayContext.reportId is invalid' };
    out.reportId = rid;
  }
  if (raw.packId !== undefined && raw.packId !== null) {
    const pid = typeof raw.packId === 'string' ? raw.packId.trim() : '';
    if (!pid || !PACK_ID_RE.test(pid)) return { ok: false, error: 'CanvasReplayContext.packId is invalid' };
    out.packId = pid;
  }
  if (raw.analysisIndexFingerprint !== undefined && raw.analysisIndexFingerprint !== null) {
    const fp = cleanShortString(raw.analysisIndexFingerprint, 160);
    if (!fp) return { ok: false, error: 'CanvasReplayContext.analysisIndexFingerprint is invalid' };
    out.analysisIndexFingerprint = fp;
  }
  if (raw.excludeSemanticMissing !== undefined) {
    if (typeof raw.excludeSemanticMissing !== 'boolean') {
      return { ok: false, error: 'CanvasReplayContext.excludeSemanticMissing must be a boolean' };
    }
    out.excludeSemanticMissing = raw.excludeSemanticMissing;
  }
  if (raw.sharedFilters !== undefined && raw.sharedFilters !== null) {
    const sfCheck = validateSharedFiltersMap(raw.sharedFilters, { label: 'CanvasReplayContext.sharedFilters' });
    if (!sfCheck.ok) return { ok: false, error: sfCheck.error };
    out.sharedFilters = sfCheck.filters;
  }
  if (raw.cardFilters !== undefined && raw.cardFilters !== null) {
    const cfCheck = validateSharedFiltersMap(raw.cardFilters, { label: 'CanvasReplayContext.cardFilters' });
    if (!cfCheck.ok) return { ok: false, error: cfCheck.error };
    out.cardFilters = cfCheck.filters;
  }
  if (raw.focusedEntity !== undefined) {
    const feCheck = validateFocusEntityObject(raw.focusedEntity, { label: 'CanvasReplayContext.focusedEntity', allowNull: true });
    if (!feCheck.ok) return { ok: false, error: feCheck.error };
    out.focusedEntity = feCheck.entity;
  }
  if (raw.sourceSessionId !== undefined && raw.sourceSessionId !== null) {
    const sid = cleanShortString(raw.sourceSessionId, 128);
    if (!sid) return { ok: false, error: 'CanvasReplayContext.sourceSessionId is invalid' };
    out.sourceSessionId = sid;
  }
  return { ok: true, context: out };
}
