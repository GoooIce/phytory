/**
 * Strict read-only SQL tokenizer, validation guard, named-parameter binder, and
 * column-type Semantic Missing Code filter for Workspace Report Stage queries.
 *
 * Validation and parameter binding share ONE JS SQL lexer (`tokenizeAndValidateReadOnlyReportSql`)
 * so comments, string literals, quoted/bracketed identifiers, casts (`::`), and `IN (:param)`
 * slots cannot drift between static validation and host query execution.
 */
import {
  FILTER_KEY_RE,
  FORBIDDEN_SQL_KEYWORDS,
  MAX_SQL_IN_LIST_ITEMS,
  MAX_SQL_LENGTH,
  hasUnsafeTree,
  isPlainObject,
} from './constants.mjs';

const FORBIDDEN_SQL_KEYWORD_SET = new Set(FORBIDDEN_SQL_KEYWORDS);
const FORBIDDEN_COMMENT_KEYWORD_RE = new RegExp(`\\b(?:${FORBIDDEN_SQL_KEYWORDS.join('|')})\\b`, 'i');
const NUMERIC_SQL_TYPE_RE = /(?:HUGEINT|INT|DOUBLE|DOUB|FLOAT|FLOA|REAL|DEC|NUM)/;
const TEXT_SQL_TYPE_RE = /(?:CHAR|TEXT|STRING|CLOB)/;

/**
 * Single-pass SQL lexer and read-only guard.
 * Returns both structured executable tokens and exact output pieces so callers
 * can either emit cleaned SQL or rewrite `:key`/`$key` parameters without re-lexing.
 */
function tokenizeAndValidateReadOnlyReportSql(sql) {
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
  const pieces = [];
  const params = [];
  const seenParams = new Set();
  let hasPositionalParams = false;
  let parenDepth = 0;
  let i = 0;
  const len = trimmed.length;

  while (i < len) {
    const ch = trimmed[i];
    const next = i + 1 < len ? trimmed[i + 1] : '';

    // Whitespace
    if (/\s/.test(ch)) {
      pieces.push({ kind: 'raw', text: ch });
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
      pieces.push({ kind: 'raw', text: ' ' });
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
      pieces.push({ kind: 'raw', text: ' ' });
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
      pieces.push({ kind: 'raw', text: raw });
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
      pieces.push({ kind: 'raw', text: raw });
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
      pieces.push({ kind: 'raw', text: raw });
      i = closeIdx + 1;
      continue;
    }

    // Semicolon (omitted from cleaned pieces so a single trailing `;` is stripped)
    if (ch === ';') {
      tokens.push({ type: 'semi', raw: ';', depth: parenDepth });
      i += 1;
      continue;
    }

    // Parentheses
    if (ch === '(') {
      parenDepth += 1;
      tokens.push({ type: 'lparen', raw: '(', depth: parenDepth });
      pieces.push({ kind: 'raw', text: '(' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth < 0) {
        return { ok: false, error: 'Unbalanced closing parenthesis in SQL query' };
      }
      tokens.push({ type: 'rparen', raw: ')', depth: parenDepth });
      pieces.push({ kind: 'raw', text: ')' });
      i += 1;
      continue;
    }

    // Cast operator `::`
    if (ch === ':' && next === ':') {
      tokens.push({ type: 'op', raw: '::', depth: parenDepth });
      pieces.push({ kind: 'raw', text: '::' });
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
      const tokenIndex = tokens.length;
      tokens.push({ type: 'param', raw, name: paramName, depth: parenDepth });
      pieces.push({ kind: 'param', raw, name: paramName, tokenIndex });
      i = end;
      continue;
    }

    // Positional parameter `?`
    if (ch === '?') {
      hasPositionalParams = true;
      tokens.push({ type: 'positional_param', raw: '?', depth: parenDepth });
      pieces.push({ kind: 'raw', text: '?' });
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
      pieces.push({ kind: 'raw', text: raw });
      i = end;
      continue;
    }

    // Number or operator / punctuation
    tokens.push({ type: 'punct', raw: ch, depth: parenDepth });
    pieces.push({ kind: 'raw', text: ch });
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
    effectiveTokens,
    pieces,
    params,
    hasPositionalParams,
  };
}

/**
 * Strict read-only single-statement SQL validator allowing only `SELECT` or `WITH ... SELECT`.
 * Rejects multi-statement semicolons, comments hiding writes, unclosed literals/comments,
 * and any mutating or privileged SQL keywords.
 */
export function validateReadOnlyReportSql(sql) {
  const res = tokenizeAndValidateReadOnlyReportSql(sql);
  if (!res.ok) return res;

  let cleanedSql = '';
  for (const piece of res.pieces) {
    cleanedSql += piece.kind === 'param' ? piece.raw : piece.text;
  }

  return {
    ok: true,
    sql: cleanedSql.trim(),
    params: res.params,
    hasPositionalParams: res.hasPositionalParams,
  };
}

/**
 * Validate read-only report SQL and rewrite named `:key` / `$key` parameters (outside SQL
 * string literals, quoted/bracketed identifiers, and comments) into positional `?`
 * placeholders, safely expanding `IN (:key)` for validated array parameters (max 100 items,
 * primitive finite elements only — matching `workbench/dsh/workspace-reports.py`).
 */
export function bindReadOnlyReportSql(sql, paramsMap = {}, options = {}) {
  const res = tokenizeAndValidateReadOnlyReportSql(sql);
  if (!res.ok) return res;

  if (res.hasPositionalParams) {
    return {
      ok: false,
      error: 'Positional ? parameters are not allowed; use named :filterKey parameters',
    };
  }

  if (paramsMap !== undefined && paramsMap !== null && !isPlainObject(paramsMap)) {
    return { ok: false, error: 'SQL parameters must be a plain object' };
  }
  const values = paramsMap ?? {};

  const dialect = options?.dialect === 'sqlite' ? 'sqlite' : 'generic';
  const coerceBooleansToInt = dialect === 'sqlite';
  const requestedCap = options?.maxListItems;
  const maxListItems = Number.isInteger(requestedCap) && requestedCap > 0
    ? Math.min(requestedCap, MAX_SQL_IN_LIST_ITEMS)
    : MAX_SQL_IN_LIST_ITEMS;

  let out = '';
  const boundValues = [];
  const { effectiveTokens, pieces } = res;

  for (const piece of pieces) {
    if (piece.kind !== 'param') {
      out += piece.text;
      continue;
    }

    const { name: paramName, tokenIndex } = piece;
    const prev1 = effectiveTokens[tokenIndex - 1];
    const prev2 = effectiveTokens[tokenIndex - 2];
    const next1 = effectiveTokens[tokenIndex + 1];
    const isInListSlot = (
      prev1?.type === 'lparen'
      && prev2?.type === 'word'
      && prev2?.upper === 'IN'
      && next1?.type === 'rparen'
    );

    const rawVal = Object.hasOwn(values, paramName) ? values[paramName] : null;
    if (Array.isArray(rawVal)) {
      if (rawVal.length > maxListItems) {
        return {
          ok: false,
          error: `Parameter "${paramName}" exceeds max ${maxListItems} list values`,
        };
      }
      for (const elem of rawVal) {
        const validElem = (
          typeof elem === 'string'
          || typeof elem === 'boolean'
          || (typeof elem === 'number' && Number.isFinite(elem))
        );
        if (!validElem) {
          return {
            ok: false,
            error: `Parameter "${paramName}" list contains invalid element type`,
          };
        }
      }
      if (isInListSlot) {
        if (rawVal.length === 0) {
          out += '?';
          boundValues.push(null);
        } else {
          out += rawVal.map(() => '?').join(', ');
          for (const elem of rawVal) {
            boundValues.push(coerceBooleansToInt && typeof elem === 'boolean' ? (elem ? 1 : 0) : elem);
          }
        }
      } else {
        out += '?';
        boundValues.push(rawVal.length > 0 ? JSON.stringify(rawVal) : null);
      }
      continue;
    }

    if (isPlainObject(rawVal)) {
      if (hasUnsafeTree(rawVal)) {
        return { ok: false, error: `Parameter "${paramName}" contains unsupported object values` };
      }
      out += '?';
      boundValues.push(JSON.stringify(rawVal));
      continue;
    }

    if (rawVal === undefined || rawVal === null) {
      out += '?';
      boundValues.push(null);
      continue;
    }

    if (typeof rawVal === 'boolean') {
      out += '?';
      boundValues.push(coerceBooleansToInt ? (rawVal ? 1 : 0) : rawVal);
      continue;
    }

    if (typeof rawVal === 'number') {
      if (!Number.isFinite(rawVal)) {
        return { ok: false, error: `Parameter "${paramName}" must be a finite number` };
      }
      out += '?';
      boundValues.push(rawVal);
      continue;
    }

    if (typeof rawVal === 'string') {
      out += '?';
      boundValues.push(rawVal);
      continue;
    }

    return { ok: false, error: `Parameter "${paramName}" has unsupported value type` };
  }

  return {
    ok: true,
    sql: out.trim(),
    boundValues,
    params: res.params,
  };
}

/**
 * Filter Semantic Missing Codes to those compatible with a declared SQL column type.
 * Reconciled with `filter_codes_for_col_type` in `workbench/dsh/workspace-reports.py`
 * across SQLite and DuckDB type families (`HUGEINT`, `INT`, `DOUBLE`/`DOUB`, `FLOAT`/`FLOA`,
 * `REAL`, `DEC`, `NUM`; `CHAR`, `TEXT`, `STRING`, `CLOB`).
 */
export function filterMissingCodesForSqlColType(codes, colType, { strictTyped = false } = {}) {
  if (!Array.isArray(codes) || codes.length === 0) return [];
  const upper = String(colType || '').toUpperCase();
  const isNumeric = !upper.includes('INTERVAL') && NUMERIC_SQL_TYPE_RE.test(upper);
  const isText = TEXT_SQL_TYPE_RE.test(upper);
  if (isNumeric) {
    return codes.filter((c) => typeof c === 'number' && Number.isFinite(c));
  }
  if (isText) {
    return codes.filter((c) => typeof c === 'string' && !c.includes('\0'));
  }
  if (strictTyped) {
    return [];
  }
  return codes.filter(
    (c) => (typeof c === 'number' && Number.isFinite(c))
      || (typeof c === 'string' && !c.includes('\0')),
  );
}
