/**
 * Strict read-only SQL tokenizer and validation guard for Workspace Report Stage queries.
 */
import {
  FILTER_KEY_RE,
  FORBIDDEN_SQL_KEYWORDS,
  MAX_SQL_LENGTH,
} from './constants.mjs';

const FORBIDDEN_SQL_KEYWORD_SET = new Set(FORBIDDEN_SQL_KEYWORDS);
const FORBIDDEN_COMMENT_KEYWORD_RE = new RegExp(`\\b(?:${FORBIDDEN_SQL_KEYWORDS.join('|')})\\b`, 'i');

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
