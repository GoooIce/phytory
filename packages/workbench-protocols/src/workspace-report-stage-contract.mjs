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

export const WORKSPACE_REPORT_STAGE_SCHEMA_VERSION = 'workspace-report-stage/1';
export const STAGE_ACTION_SCHEMA_VERSION = 'stage-action/1';
export const STAGE_ACTION_TOOL_NAME = 'emit_stage_action';

export const BASE_STAGE_ACTIONS = Object.freeze([
  'focus_report',
  'set_report_filters',
  'emit_composed_report',
  'pin_report',
]);

export const REPORT_FILTER_TYPES = Object.freeze([
  'select',
  'boolean',
  'text',
  'number',
]);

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

export const PACK_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const REPORT_ID_RE = /^[a-z0-9][a-z0-9._:-]{0,127}$/i;
export const REPORT_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const FILTER_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;
export const PACK_STAGE_ACTION_NAME_RE = /^([a-z0-9][a-z0-9-]{0,63}):([a-z][a-z0-9_]{0,63})$/;

const BASE_STAGE_ACTION_SET = new Set(BASE_STAGE_ACTIONS);
const FILTER_TYPE_SET = new Set(REPORT_FILTER_TYPES);
const CARD_KIND_SET = new Set(REPORT_CARD_KINDS);
const CARD_STATUS_SET = new Set(REPORT_CARD_STATUSES);
const BLOCK_KIND_SET = new Set(REPORT_STAGE_BLOCK_KINDS);
const LOCAL_EXT_SET = new Set(REPORT_LOCAL_DATA_EXTENSIONS);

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
  'id',
  'title',
  'description',
  'badge',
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
        for (const key of Object.keys(value)) {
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

    if (type === 'select') {
      if (!Array.isArray(raw.options) || raw.options.length === 0 || raw.options.length > 100) {
        return { ok: false, error: `Select filter "${key}" requires 1..100 options` };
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
              return { ok: false, error: `Select filter "${key}" option has unknown field "${okKey}"` };
            }
          }
          optVal = cleanShortString(opt.value, 128);
          optLabel = opt.label !== undefined ? cleanShortString(opt.label, 128) : optVal;
        } else {
          return { ok: false, error: `Select filter "${key}" option must be a string or { value, label }` };
        }
        if (!optVal || !optLabel) {
          return { ok: false, error: `Select filter "${key}" contains invalid option value or label` };
        }
        if (seenValues.has(optVal)) {
          return { ok: false, error: `Select filter "${key}" has duplicate option "${optVal}"` };
        }
        seenValues.add(optVal);
        options.push({ value: optVal, label: optLabel });
      }
      def.options = options;
    } else if (raw.options !== undefined) {
      return { ok: false, error: `Filter "${key}" of type "${type}" cannot declare options` };
    }

    if (type === 'number') {
      if (raw.min !== undefined) {
        if (typeof raw.min !== 'number' || !Number.isFinite(raw.min)) {
          return { ok: false, error: `Number filter "${key}".min must be a finite number` };
        }
        def.min = raw.min;
      }
      if (raw.max !== undefined) {
        if (typeof raw.max !== 'number' || !Number.isFinite(raw.max)) {
          return { ok: false, error: `Number filter "${key}".max must be a finite number` };
        }
        def.max = raw.max;
      }
      if (typeof def.min === 'number' && typeof def.max === 'number' && def.min > def.max) {
        return { ok: false, error: `Number filter "${key}" min (${def.min}) cannot exceed max (${def.max})` };
      }
      if (raw.step !== undefined) {
        if (typeof raw.step !== 'number' || !Number.isFinite(raw.step) || raw.step <= 0) {
          return { ok: false, error: `Number filter "${key}".step must be a positive finite number` };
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

    if (candidate === undefined || candidate === null || (def.type === 'text' && candidate === '')) {
      if (def.required) {
        return { ok: false, error: `Missing required filter "${def.key}"` };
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

  const declaredFilterKeys = new Set(filtersCheck.filters.map((f) => f.key));
  for (const paramName of sqlCheck.params) {
    if (!declaredFilterKeys.has(paramName)) {
      return {
        ok: false,
        error: `Local report preset "${id}": SQL parameter ":${paramName}" is not declared in filters`,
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
      id,
      title,
      ...(description ? { description } : {}),
      ...(badge ? { badge } : {}),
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
    payload = rawBlock.payload;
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

  return {
    id,
    kind,
    title,
    badge,
    source,
    ...(packId ? { packId } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(description ? { description } : {}),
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
