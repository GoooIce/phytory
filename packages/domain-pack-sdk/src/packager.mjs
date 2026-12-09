/**
 * Deep generic `.phytorypack` packager for the Phytory Domain Pack SDK (ADR-0024).
 *
 * Zero external dependencies and strictly domain-neutral. Shared by MIT Base's
 * smoke fixture pack and all external Domain Pack repositories (via synced
 * `vendor/phytory-pack-sdk/` snapshot):
 *   - Skill frontmatter & live MIT Base reserved-symbol validation
 *   - Quick-task validation preserving `redactionGate` and checking dataset slots
 *   - Offline isolated panel validation (CDN incl. fonts.googleapis.com, `localStorage`,
 *     opaque-origin bugs, strict classic deferred `<script defer src="...">` enforcement
 *     rejecting `type="module"`, inline `<script>` bodies, and non-deferred scripts, and
 *     `node --check` syntax checks on `.js` and `.mjs`)
 *   - Node `stdio` MCP server collection allowing archive-scoped sibling `mcp/*.mjs`
 *     modules while rejecting out-of-archive escapes, missing siblings, and external deps
 *   - Symlink & native binary rejection, `.git`/OS-junk stripping, deterministic ZIP +
 *     `integrity.sha256`, optional build-time MIT Base self-verification, and report output
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  writeFile,
} from 'node:fs/promises';
import { dirname, extname, join, posix as pathPosix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parseMarkdownFrontmatter } from './frontmatter.mjs';
import {
  PANEL_CLIENT_BRIDGE_ASSET_FILENAME,
  PANEL_CLIENT_BRIDGE_SOURCE_PATH,
  readPanelClientBridgeBuffer,
} from './panel-client-bridge.mjs';
import {
  detectBaseSymbolCollisions,
  isReservedBaseSkillName,
} from './reserved-symbols.mjs';
import {
  buildIntegrityManifest,
  comparePosixCodePoint,
  createDeterministicZip,
  isNativeBinaryPath,
  sha256Hex,
  validateArchiveEntryPath,
} from './zip-writer.mjs';

export const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
export const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const QUICK_TASK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const SUBDOMAIN_GROUP_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const INVOCATION_POLICY_SET = Object.freeze(new Set(['user-only', 'composable']));
export const INPUT_MODE_SET = Object.freeze(new Set(['topic', 'data']));

export const MAX_SKILL_DESCRIPTION_CHARS = 4000;
export const MAX_ROUTE_SUMMARY_CHARS = 240;
export const MAX_TITLE_ZH_CHARS = 120;
export const MAX_QUICK_TASK_TITLE_CHARS = 120;
export const MAX_QUICK_TASK_PROMPT_CHARS = 4000;
export const MAX_QUICK_TASK_WHEN_CHARS = 300;
export const MAX_QUICK_TASK_LIST_ITEM_CHARS = 240;
export const MAX_QUICK_TASK_LIST_ITEMS = 16;
export const MAX_DECLARED_TOOL_SUMMARY_CHARS = 240;
export const MAX_ENVIRONMENT_NOTE_CHARS = 2000;

export const PANEL_CDN_RE =
  /https?:\/\/(?:cdn\.|unpkg\.com|esm\.sh|jsdelivr\.net|cdnjs\.|fonts\.googleapis\.com|fonts\.gstatic\.com)/i;
export const PANEL_OPAQUE_ORIGIN_BUG_RE = /event\.origin\s*!==\s*window\.location\.origin/;
export const PANEL_MODULE_SCRIPT_RE = /<script\b[^>]*\btype\s*=\s*["']module["']/i;
export const PANEL_LOCALSTORAGE_RE = /\blocalStorage\b/;
export const PANEL_BRIDGE_SCRIPT_REF_RE = /<script\b[^>]*\bsrc\s*=\s*["'](?:\.\/)?phytory-panel-bridge\.js["']/i;
export const PANEL_TEXT_EXT_RE = /\.(?:html|htm|css|js|mjs|json|svg)$/i;

const PANEL_HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const PANEL_SCRIPT_TAG_RE = /<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>(?:([\s\S]*?)<\/script>)?/gi;
const PANEL_SCRIPT_TYPE_MODULE_RE = /\btype\s*=\s*(?:["']\s*module\s*["']|module(?=\s|$|\/))/i;
const PANEL_SCRIPT_SRC_ATTR_RE = /\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/i;
const PANEL_SCRIPT_DEFER_ATTR_RE = /(?:^|\s)defer(?:\s*=\s*(?:""|''|"defer"|'defer'|defer))?(?=\s|$|\/)/i;

function lineNumberAtOffset(text, offset) {
  let line = 1;
  for (let i = 0; i < offset; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * Validate `<script>` elements inside offline isolated panel HTML documents:
 *   - Rejects `<script type="module">` (`ERR_PANEL_MODULE_SCRIPT_FORBIDDEN`)
 *   - Rejects inline `<script>...</script>` blocks with non-empty body (`ERR_PANEL_INLINE_SCRIPT_FORBIDDEN`)
 *   - Requires `defer` on every external `<script src="...">` tag (`ERR_PANEL_SCRIPT_DEFER_REQUIRED`)
 */
export function validatePanelHtmlScripts(htmlText) {
  const text = String(htmlText ?? '');
  const masked = text.replace(PANEL_HTML_COMMENT_RE, (match) => match.replace(/[^\n]/g, ' '));
  const violations = [];
  PANEL_SCRIPT_TAG_RE.lastIndex = 0;
  let match;
  while ((match = PANEL_SCRIPT_TAG_RE.exec(masked)) !== null) {
    const attrs = match[1] || '';
    const body = match[2] || '';
    const line = lineNumberAtOffset(masked, match.index);
    if (PANEL_SCRIPT_TYPE_MODULE_RE.test(attrs)) {
      violations.push({
        code: 'ERR_PANEL_MODULE_SCRIPT_FORBIDDEN',
        rule: 'panel-module-script-forbidden',
        line,
        message: 'Isolated panel HTML must use offline classic deferred scripts instead of type="module"',
      });
      continue;
    }
    if (body.trim().length > 0) {
      violations.push({
        code: 'ERR_PANEL_INLINE_SCRIPT_FORBIDDEN',
        rule: 'panel-inline-script-forbidden',
        line,
        message: 'Isolated panel HTML must not contain inline <script> blocks (move script logic to classic deferred .js files)',
      });
    }
    if (PANEL_SCRIPT_SRC_ATTR_RE.test(attrs) && !PANEL_SCRIPT_DEFER_ATTR_RE.test(attrs)) {
      violations.push({
        code: 'ERR_PANEL_SCRIPT_DEFER_REQUIRED',
        rule: 'panel-script-defer-required',
        line,
        message: 'Isolated panel HTML <script src="..."> tags must include the defer attribute',
      });
    }
  }
  return violations;
}

export const DEFAULT_STRIPPED_FILE_NAMES = Object.freeze(new Set(['.DS_Store', 'Thumbs.db']));
export const DEFAULT_STRIPPED_DIR_NAMES = Object.freeze(new Set(['.git', '.omc', '__pycache__']));
export const SDK_MCP_STDIO_RUNTIME_FILENAME = 'mcp-stdio-runtime.mjs';

async function loadCanonicalSdkMcpRuntimeBuffer() {
  const runtimePath = fileURLToPath(new URL(`./${SDK_MCP_STDIO_RUNTIME_FILENAME}`, import.meta.url));
  if (!existsSync(runtimePath)) {
    throw new PackagerError(
      'ERR_MCP_RUNTIME_MISSING',
      `Canonical Domain Pack SDK MCP runtime not found alongside packager: ${runtimePath}`,
    );
  }
  return readFile(runtimePath);
}

async function ensureSdkMcpRuntimeSibling(
  mcpEntries,
  { archivePrefix = 'mcp', includeSdkMcpRuntime = 'auto' } = {},
) {
  if (includeSdkMcpRuntime === false) {
    return { injected: null, errors: [] };
  }
  const cleanPrefix = archivePrefix.replace(/^\/+|\/+$/g, '');
  const runtimeArchivePath = `${cleanPrefix}/${SDK_MCP_STDIO_RUNTIME_FILENAME}`;

  let referencesRuntime = false;
  for (const entry of mcpEntries) {
    if (!/\.(?:mjs|js)$/i.test(entry.path)) continue;
    const text = Buffer.isBuffer(entry.content) ? entry.content.toString('utf8') : String(entry.content ?? '');
    const specs = extractEsmImportSpecifiers(text);
    const entryDir = pathPosix.dirname(entry.path);
    for (const rawSpec of specs) {
      const spec = rawSpec.trim();
      if (!spec.startsWith('./') && !spec.startsWith('../')) continue;
      const cleanSpec = spec.split(/[?#]/, 1)[0];
      const resolved = pathPosix.normalize(pathPosix.join(entryDir, cleanSpec));
      if (resolved === runtimeArchivePath) {
        referencesRuntime = true;
        break;
      }
    }
    if (referencesRuntime) break;
  }

  const existing = mcpEntries.find((entry) => entry.path === runtimeArchivePath);
  if (includeSdkMcpRuntime !== true && !referencesRuntime && !existing) {
    return { injected: null, errors: [] };
  }

  const canonicalBuf = await loadCanonicalSdkMcpRuntimeBuffer();
  if (existing) {
    const existingBuf = Buffer.isBuffer(existing.content)
      ? existing.content
      : Buffer.from(String(existing.content ?? ''), 'utf8');
    if (Buffer.compare(existingBuf, canonicalBuf) !== 0) {
      return {
        injected: null,
        errors: [
          {
            code: 'ERR_MCP_RUNTIME_DRIFT',
            relativePath: runtimeArchivePath,
            message: `Packaged ${runtimeArchivePath} does not match canonical Domain Pack SDK mcp-stdio-runtime.mjs (re-sync via sync-sdk.mjs)`,
          },
        ],
      };
    }
    return { injected: null, errors: [] };
  }

  const injected = {
    path: runtimeArchivePath,
    content: canonicalBuf,
    mode: 0o644,
  };
  mcpEntries.push(injected);
  return { injected, errors: [] };
}

export class PackagerError extends Error {
  constructor(code, message, diagnostics = undefined) {
    super(message);
    this.name = 'PackagerError';
    this.code = code;
    if (diagnostics !== undefined) this.diagnostics = diagnostics;
  }
}

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function buildRouteSummary(description) {
  const collapsed = String(description ?? '').replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_ROUTE_SUMMARY_CHARS) return collapsed;
  const slice = collapsed.slice(0, MAX_ROUTE_SUMMARY_CHARS - 1);
  const lastBreak = Math.max(
    slice.lastIndexOf('。'),
    slice.lastIndexOf('. '),
    slice.lastIndexOf('；'),
    slice.lastIndexOf('; '),
    slice.lastIndexOf(' '),
  );
  const base =
    lastBreak >= Math.floor(MAX_ROUTE_SUMMARY_CHARS * 0.65)
      ? slice
          .slice(0, lastBreak + (slice[lastBreak] === '。' || slice[lastBreak] === '；' ? 1 : 0))
          .trimEnd()
      : slice.trimEnd();
  return `${base}…`.slice(0, MAX_ROUTE_SUMMARY_CHARS);
}

export function extractHeadingTitle(body) {
  if (typeof body !== 'string') return undefined;
  for (const line of body.split(/\r?\n/)) {
    const m = /^#\s+(.+?)\s*$/.exec(line);
    if (m && m[1] && !m[1].includes('\0')) {
      const candidate = m[1].trim();
      if (candidate.length > 0 && candidate.length <= MAX_TITLE_ZH_CHARS) {
        return candidate;
      }
      break;
    }
  }
  return undefined;
}

export function normalizeStringList(
  raw,
  label,
  { maxItemChars = MAX_QUICK_TASK_LIST_ITEM_CHARS, maxItems = MAX_QUICK_TASK_LIST_ITEMS } = {},
) {
  if (raw === undefined || raw === null) return { ok: true, values: [] };
  if (!Array.isArray(raw)) return { ok: false, error: `${label} must be an array of strings` };
  if (raw.length > maxItems) return { ok: false, error: `${label} exceeds max items (${maxItems})` };
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim() || item.includes('\0')) {
      return { ok: false, error: `${label} entries must be non-empty plain strings` };
    }
    const clean = item.trim();
    if (clean.length > maxItemChars) {
      return { ok: false, error: `${label} entry exceeds max length (${maxItemChars})` };
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return { ok: true, values: out };
}

export function normalizeDeclaredMcpTools(
  rawTools,
  {
    serverLabel = 'MCP server',
    maxTools = 15,
    maxSummaryChars = MAX_DECLARED_TOOL_SUMMARY_CHARS,
  } = {},
) {
  if (!Array.isArray(rawTools) || rawTools.length === 0) {
    throw new PackagerError('ERR_MCP_METADATA_INVALID', `${serverLabel} declaredTools must be non-empty`);
  }
  if (maxTools > 0 && rawTools.length > maxTools) {
    throw new PackagerError(
      'ERR_MCP_TOOL_BUDGET',
      `${serverLabel} declaredTools count (${rawTools.length}) exceeds budget (${maxTools})`,
    );
  }
  return rawTools.map((tool) => {
    const name = typeof tool?.name === 'string' ? tool.name.trim() : '';
    const summary = typeof tool?.summary === 'string' ? tool.summary.trim() : '';
    if (!name || name.includes('\0')) {
      throw new PackagerError('ERR_MCP_METADATA_INVALID', `${serverLabel} contains tool with invalid name`);
    }
    if (!summary || summary.includes('\0') || summary.length > maxSummaryChars) {
      throw new PackagerError(
        'ERR_MCP_METADATA_INVALID',
        `Declared MCP tool "${name}" summary must be 1..${maxSummaryChars} chars (got ${summary.length})`,
      );
    }
    return {
      name,
      readOnly: tool.readOnly === true,
      summary,
    };
  });
}

export function validateSkillFrontmatter(frontmatter, contextLabel) {
  if (!isPlainObject(frontmatter)) {
    return { ok: false, code: 'ERR_INVALID_FRONTMATTER', error: `${contextLabel}: frontmatter must be a YAML mapping` };
  }

  for (const [legacyKey, canonicalKey] of [
    ['disableModelInvocation', 'disable-model-invocation'],
    ['modelInvocable', 'disable-model-invocation'],
    ['userInvocable', 'user-invocable'],
  ]) {
    if (Object.hasOwn(frontmatter, legacyKey)) {
      return {
        ok: false,
        code: 'ERR_INVALID_FRONTMATTER',
        error: `${contextLabel}: unsupported frontmatter key "${legacyKey}" (use "${canonicalKey}")`,
      };
    }
  }

  if (typeof frontmatter.name !== 'string') {
    return { ok: false, code: 'ERR_INVALID_SKILL_NAME', error: `${contextLabel}: frontmatter.name must be a string` };
  }
  const name = frontmatter.name.trim();
  if (!name || name.length > 64 || !SKILL_NAME_RE.test(name)) {
    return {
      ok: false,
      code: 'ERR_INVALID_SKILL_NAME',
      error: `${contextLabel}: invalid skill name "${name}" (must be kebab-case <= 64 chars matching ${SKILL_NAME_RE.source})`,
    };
  }

  if (isReservedBaseSkillName(name)) {
    return {
      ok: false,
      code: 'ERR_RESERVED_SKILL_NAME',
      error: `${contextLabel}: skill name "${name}" collides with reserved base Phytory namespace`,
    };
  }

  if (
    typeof frontmatter.description !== 'string' ||
    !frontmatter.description.trim() ||
    frontmatter.description.includes('\0') ||
    frontmatter.description.trim().length > MAX_SKILL_DESCRIPTION_CHARS
  ) {
    return {
      ok: false,
      code: 'ERR_INVALID_FRONTMATTER',
      error: `${contextLabel}: frontmatter.description must be a non-empty plain string (<= ${MAX_SKILL_DESCRIPTION_CHARS} chars)`,
    };
  }
  const description = frontmatter.description.trim();

  let disableModelInvocation = false;
  if (
    Object.hasOwn(frontmatter, 'disable-model-invocation') &&
    frontmatter['disable-model-invocation'] !== undefined &&
    frontmatter['disable-model-invocation'] !== null
  ) {
    if (typeof frontmatter['disable-model-invocation'] !== 'boolean') {
      return {
        ok: false,
        code: 'ERR_INVALID_FRONTMATTER',
        error: `${contextLabel}: frontmatter "disable-model-invocation" must be boolean`,
      };
    }
    disableModelInvocation = frontmatter['disable-model-invocation'];
  }

  if (
    Object.hasOwn(frontmatter, 'user-invocable') &&
    frontmatter['user-invocable'] !== undefined &&
    frontmatter['user-invocable'] !== null
  ) {
    if (typeof frontmatter['user-invocable'] !== 'boolean') {
      return {
        ok: false,
        code: 'ERR_INVALID_FRONTMATTER',
        error: `${contextLabel}: frontmatter "user-invocable" must be boolean`,
      };
    }
    if (frontmatter['user-invocable'] === false) {
      return {
        ok: false,
        code: 'ERR_INVALID_FRONTMATTER',
        error: `${contextLabel}: frontmatter "user-invocable" cannot be false for domain pack skills`,
      };
    }
  }

  const expectedPolicy = disableModelInvocation ? 'user-only' : 'composable';
  if (
    Object.hasOwn(frontmatter, 'invocationPolicy') &&
    frontmatter.invocationPolicy !== undefined &&
    frontmatter.invocationPolicy !== null
  ) {
    if (typeof frontmatter.invocationPolicy !== 'string' || !INVOCATION_POLICY_SET.has(frontmatter.invocationPolicy)) {
      return {
        ok: false,
        code: 'ERR_INVALID_FRONTMATTER',
        error: `${contextLabel}: frontmatter invocationPolicy must be "user-only" or "composable"`,
      };
    }
    if (frontmatter.invocationPolicy !== expectedPolicy) {
      return {
        ok: false,
        code: 'ERR_INVALID_FRONTMATTER',
        error: `${contextLabel}: frontmatter invocationPolicy ("${frontmatter.invocationPolicy}") conflicts with disable-model-invocation (${disableModelInvocation})`,
      };
    }
  }

  return {
    ok: true,
    name,
    description,
    disableModelInvocation,
    invocationPolicy: expectedPolicy,
  };
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return', 'throw', 'case', 'delete', 'void', 'typeof', 'yield', 'await', 'in', 'of', 'new', 'else', 'do',
]);
const REGEX_PRECEDING_PUNCTS = new Set([
  '(', '[', '{', ',', ';', '=', ':', '!', '?', '&', '|', '^', '+', '-', '*', '%', '~', '<', '>', '=>',
]);

function tokenizeJsForImports(source) {
  const tokens = [];
  const len = source.length;
  const templateBraceDepths = [];
  let i = 0;

  const canStartRegex = () => {
    if (tokens.length === 0) return true;
    const prev = tokens[tokens.length - 1];
    if (prev.type === 'punct') return REGEX_PRECEDING_PUNCTS.has(prev.value);
    if (prev.type === 'ident') return REGEX_PRECEDING_KEYWORDS.has(prev.value);
    return false;
  };

  const skipTemplateTail = () => {
    while (i < len) {
      const ch = source[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '`') {
        i += 1;
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        i += 2;
        templateBraceDepths.push(0);
        return;
      }
      i += 1;
    }
  };

  while (i < len) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }

    // Comments
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    // Regex literal
    if (ch === '/' && canStartRegex()) {
      i += 1;
      let inClass = false;
      while (i < len) {
        const rc = source[i];
        if (rc === '\\') {
          i += 2;
          continue;
        }
        if (rc === '[') inClass = true;
        else if (rc === ']') inClass = false;
        else if (rc === '/' && !inClass) {
          i += 1;
          while (i < len && /[a-z]/i.test(source[i])) i += 1;
          break;
        } else if (rc === '\n') {
          break;
        }
        i += 1;
      }
      tokens.push({ type: 'regex', value: '' });
      continue;
    }

    // String literals
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      let val = '';
      while (i < len && source[i] !== quote) {
        if (source[i] === '\\' && i + 1 < len) {
          val += source[i + 1];
          i += 2;
          continue;
        }
        val += source[i];
        i += 1;
      }
      if (i < len && source[i] === quote) i += 1;
      tokens.push({ type: 'string', value: val });
      continue;
    }

    // Template literals (skip raw text chunks; resume JS scanning inside ${...})
    if (ch === '`') {
      i += 1;
      tokens.push({ type: 'template', value: '' });
      skipTemplateTail();
      continue;
    }

    if (ch === '{' && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1] += 1;
      tokens.push({ type: 'punct', value: '{' });
      i += 1;
      continue;
    }
    if (ch === '}' && templateBraceDepths.length > 0) {
      const top = templateBraceDepths[templateBraceDepths.length - 1];
      if (top === 0) {
        templateBraceDepths.pop();
        i += 1;
        skipTemplateTail();
        continue;
      }
      templateBraceDepths[templateBraceDepths.length - 1] = top - 1;
      tokens.push({ type: 'punct', value: '}' });
      i += 1;
      continue;
    }

    // Identifiers / keywords
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < len && /[A-Za-z0-9_$]/.test(source[i])) i += 1;
      tokens.push({ type: 'ident', value: source.slice(start, i) });
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      i += 1;
      while (i < len && /[0-9A-Za-z_.]/.test(source[i])) i += 1;
      tokens.push({ type: 'number', value: '' });
      continue;
    }

    // Two-char arrow
    if (ch === '=' && source[i + 1] === '>') {
      tokens.push({ type: 'punct', value: '=>' });
      i += 2;
      continue;
    }

    tokens.push({ type: 'punct', value: ch });
    i += 1;
  }

  return tokens;
}

/**
 * Extract static ESM `import`/`export ... from`, dynamic `import('...')`, and
 * literal `require('...')` module specifiers while ignoring comments, strings,
 * regex literals, and template literal text chunks.
 */
export function extractEsmImportSpecifiers(sourceText) {
  const tokens = tokenizeJsForImports(String(sourceText ?? ''));
  const specs = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;
    if (prev && prev.type === 'punct' && prev.value === '.') continue;

    if (tok.type === 'ident' && tok.value === 'import') {
      const next = tokens[i + 1];
      if (!next) continue;
      // import 'side-effect'
      if (next.type === 'string') {
        specs.push(next.value);
        i += 1;
        continue;
      }
      // dynamic import('spec')
      if (next.type === 'punct' && next.value === '(') {
        const arg = tokens[i + 2];
        if (arg && arg.type === 'string') {
          specs.push(arg.value);
          i += 2;
        }
        continue;
      }
      // import ... from 'spec'
      let j = i + 1;
      let braceDepth = 0;
      while (j < tokens.length) {
        const t = tokens[j];
        if (t.type === 'punct' && t.value === '{') braceDepth += 1;
        else if (t.type === 'punct' && t.value === '}') braceDepth = Math.max(0, braceDepth - 1);
        else if (braceDepth === 0 && t.type === 'punct' && t.value === ';') break;
        else if (braceDepth === 0 && t.type === 'ident' && t.value === 'from') {
          const target = tokens[j + 1];
          if (target && target.type === 'string') {
            specs.push(target.value);
            i = j + 1;
          }
          break;
        }
        j += 1;
      }
      continue;
    }

    if (tok.type === 'ident' && tok.value === 'export') {
      let j = i + 1;
      let braceDepth = 0;
      while (j < tokens.length) {
        const t = tokens[j];
        if (t.type === 'punct' && t.value === '{') braceDepth += 1;
        else if (t.type === 'punct' && t.value === '}') braceDepth = Math.max(0, braceDepth - 1);
        else if (braceDepth === 0 && t.type === 'punct' && (t.value === ';' || t.value === '=')) break;
        else if (
          braceDepth === 0 &&
          t.type === 'ident' &&
          (t.value === 'function' || t.value === 'class' || t.value === 'const' || t.value === 'let' || t.value === 'var' || t.value === 'default' || t.value === 'async')
        ) {
          break;
        } else if (braceDepth === 0 && t.type === 'ident' && t.value === 'from') {
          const target = tokens[j + 1];
          if (target && target.type === 'string') {
            specs.push(target.value);
            i = j + 1;
          }
          break;
        }
        j += 1;
      }
      continue;
    }

    if (tok.type === 'ident' && tok.value === 'require') {
      const open = tokens[i + 1];
      const arg = tokens[i + 2];
      if (open && open.type === 'punct' && open.value === '(' && arg && arg.type === 'string') {
        specs.push(arg.value);
        i += 2;
      }
    }
  }

  return specs;
}

/**
 * Validate all ESM imports across packaged `mcp/**` modules:
 *   - `node:*` built-ins are allowed
 *   - Archive-scoped relative imports resolving inside `<scopePrefix>/**` AND present
 *     in `mcpEntries` are allowed (sibling `mcp/*.mjs` modules verified by `integrity.sha256`)
 *   - Relative escapes outside `<scopePrefix>/**` fail with `ERR_MCP_ESCAPE_IMPORT`
 *   - Missing sibling targets fail with `ERR_MCP_MISSING_IMPORT`
 *   - External package dependencies / absolute URLs fail with `ERR_MCP_EXTERNAL_DEPENDENCY`
 */
export function validateMcpModuleImports(mcpEntries, { scopePrefix = 'mcp' } = {}) {
  const errors = [];
  const cleanPrefix = scopePrefix.replace(/^\/+|\/+$/g, '');
  const packagedSet = new Set(mcpEntries.map((entry) => entry.path));

  for (const entry of mcpEntries) {
    if (!/\.(?:mjs|js)$/i.test(entry.path)) continue;
    const text = Buffer.isBuffer(entry.content) ? entry.content.toString('utf8') : String(entry.content ?? '');
    const specs = extractEsmImportSpecifiers(text);
    const entryDir = pathPosix.dirname(entry.path);

    for (const rawSpec of specs) {
      const spec = rawSpec.trim();
      if (!spec) continue;
      if (spec.startsWith('node:')) continue;

      if (spec.startsWith('./') || spec.startsWith('../')) {
        const cleanSpec = spec.split(/[?#]/, 1)[0];
        const joined = pathPosix.normalize(pathPosix.join(entryDir, cleanSpec));
        if (
          joined === '..' ||
          joined.startsWith('../') ||
          joined.startsWith('/') ||
          (cleanPrefix && joined !== cleanPrefix && !joined.startsWith(`${cleanPrefix}/`))
        ) {
          errors.push({
            code: 'ERR_MCP_ESCAPE_IMPORT',
            relativePath: entry.path,
            specifier: spec,
            message: `MCP module "${entry.path}" imports out-of-archive/out-of-scope path "${spec}" (resolved: "${joined}")`,
          });
          continue;
        }
        if (!packagedSet.has(joined)) {
          errors.push({
            code: 'ERR_MCP_MISSING_IMPORT',
            relativePath: entry.path,
            specifier: spec,
            message: `MCP module "${entry.path}" imports missing sibling module "${spec}" (expected archive entry "${joined}")`,
          });
        }
        continue;
      }

      errors.push({
        code: 'ERR_MCP_EXTERNAL_DEPENDENCY',
        relativePath: entry.path,
        specifier: spec,
        message: `MCP module "${entry.path}" imports forbidden external package or non-relative specifier "${spec}"`,
      });
    }
  }

  return errors;
}

export function checkScriptSyntax(absFilePath, { nodeBin = process.execPath } = {}) {
  try {
    execFileSync(nodeBin, ['--check', absFilePath], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
    return { ok: true, message: '' };
  } catch (err) {
    const detail = String(err?.stderr || err?.message || 'node --check failed')
      .trim()
      .split(/\r?\n/)[0];
    return { ok: false, message: detail };
  }
}

/**
 * Recursively collect regular files under `rootDir` without following symlinks.
 * Strips OS/VCS/agent junk directories & files, and flags symlinks, non-regular files,
 * native binaries, and unsafe paths.
 */
export async function collectDirectoryFiles({
  rootDir,
  archivePrefix = '',
  strippedJunk = [],
  strippedFileNames = DEFAULT_STRIPPED_FILE_NAMES,
  strippedDirNames = DEFAULT_STRIPPED_DIR_NAMES,
  skipRootNames = null,
  stripHiddenFiles = false,
  meta = null,
} = {}) {
  const files = [];
  const errors = [];
  const cleanPrefix = archivePrefix.replace(/^\/+|\/+$/g, '');
  const prefixLabel = cleanPrefix || '.';

  async function recordStrippedDir(absDir, relPrefix) {
    const names = (await readdir(absDir)).sort(comparePosixCodePoint);
    for (const name of names) {
      const absPath = join(absDir, name);
      const relPath = `${relPrefix}/${name}`;
      const lst = await lstat(absPath);
      if (lst.isSymbolicLink()) {
        strippedJunk.push({
          ...(meta || {}),
          relativePath: relPath,
          reason: 'Junk directory symlink entry stripped during packaging',
        });
      } else if (lst.isDirectory()) {
        await recordStrippedDir(absPath, relPath);
      } else {
        strippedJunk.push({
          ...(meta || {}),
          relativePath: relPath,
          reason: 'Junk directory file stripped during packaging',
        });
      }
    }
  }

  async function walk(absDir, relPrefix) {
    const names = (await readdir(absDir)).sort(comparePosixCodePoint);
    for (const name of names) {
      if (!relPrefix && skipRootNames && skipRootNames.has(name)) continue;

      const absPath = join(absDir, name);
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      const archivePath = cleanPrefix ? `${cleanPrefix}/${relPath}` : relPath;
      const lst = await lstat(absPath);

      if (lst.isSymbolicLink()) {
        errors.push({
          ...(meta || {}),
          code: 'ERR_SYMLINK',
          relativePath: relPath,
          archivePath,
          message: `Symlink rejected under ${prefixLabel}: ${archivePath}`,
        });
        continue;
      }

      if (lst.isDirectory()) {
        if (strippedDirNames.has(name) || (stripHiddenFiles && name.startsWith('.'))) {
          await recordStrippedDir(absPath, relPath);
          continue;
        }
        await walk(absPath, relPath);
        continue;
      }

      if (!lst.isFile()) {
        errors.push({
          ...(meta || {}),
          code: 'ERR_NON_REGULAR_FILE',
          relativePath: relPath,
          archivePath,
          message: `Non-regular file rejected under ${prefixLabel}: ${archivePath}`,
        });
        continue;
      }

      if (strippedFileNames.has(name) || (stripHiddenFiles && name.startsWith('.'))) {
        strippedJunk.push({
          ...(meta || {}),
          relativePath: relPath,
          reason: 'OS/editor junk file stripped during packaging',
        });
        continue;
      }

      if (isNativeBinaryPath(archivePath)) {
        errors.push({
          ...(meta || {}),
          code: 'ERR_NATIVE_BINARY',
          relativePath: relPath,
          archivePath,
          message: `Compiled native binary rejected: ${archivePath}`,
        });
        continue;
      }

      try {
        validateArchiveEntryPath(archivePath);
      } catch (err) {
        errors.push({
          ...(meta || {}),
          code: 'ERR_UNSAFE_PATH',
          relativePath: relPath,
          archivePath,
          message: err.message,
        });
        continue;
      }

      const content = await readFile(absPath);
      const mode = (lst.mode & 0o111) !== 0 ? 0o755 : 0o644;
      files.push({
        path: archivePath,
        relativePath: relPath,
        absPath,
        content,
        mode,
      });
    }
  }

  await walk(rootDir, '');
  return { files, errors };
}

export async function collectSkillDirectoryFiles({
  skillDirPath,
  skillName,
  strippedJunk = [],
  meta = null,
} = {}) {
  return collectDirectoryFiles({
    rootDir: skillDirPath,
    archivePrefix: `skills/${skillName}`,
    strippedJunk,
    meta,
  });
}

/**
 * Collect and validate offline isolated panel assets under `panelDirPath`:
 *   - Rejects symlinks, non-regular files, native binaries, external CDN URLs
 *     (including `fonts.googleapis.com` and `vendor/**`), opaque-origin bugs,
 *     `localStorage`, `<script type="module">`, inline `<script>` bodies,
 *     non-deferred `<script src="...">` tags, and broken `.js` / `.mjs` syntax
 *     via `node --check`.
 */
export async function collectPanelAssets({
  panelDirPath,
  archivePrefix = 'panel',
  strippedJunk = [],
  requiredFiles = [{ path: 'panel/index.html', code: 'ERR_PANEL_ENTRY_MISSING', message: 'Missing required isolated panel entry: panel/index.html' }],
  bundlePanelClientBridge = 'auto',
  checkSyntax = true,
  nodeBin = process.execPath,
} = {}) {
  const files = [];
  const errors = [];

  if (!existsSync(panelDirPath)) {
    errors.push({
      code: 'ERR_PANEL_MISSING',
      relativePath: archivePrefix,
      message: `Isolated panel directory not found: ${panelDirPath}`,
    });
    return { files, errors };
  }

  const rootLst = await lstat(panelDirPath);
  if (rootLst.isSymbolicLink() || !rootLst.isDirectory()) {
    errors.push({
      code: rootLst.isSymbolicLink() ? 'ERR_SYMLINK' : 'ERR_PANEL_INVALID',
      relativePath: archivePrefix,
      message: `Isolated panel path must be a regular directory: ${panelDirPath}`,
    });
    return { files, errors };
  }

  const collected = await collectDirectoryFiles({
    rootDir: panelDirPath,
    archivePrefix,
    strippedJunk,
  });
  errors.push(...collected.errors);

  let htmlReferencesBridge = false;
  for (const f of collected.files) {
    const ext = extname(f.relativePath).toLowerCase();
    if (PANEL_TEXT_EXT_RE.test(f.relativePath)) {
      const text = f.content.toString('utf8');
      if ((ext === '.html' || ext === '.htm') && PANEL_BRIDGE_SCRIPT_REF_RE.test(text)) {
        htmlReferencesBridge = true;
      }
      if (PANEL_CDN_RE.test(text)) {
        errors.push({
          code: 'ERR_PANEL_CDN_FORBIDDEN',
          relativePath: f.path,
          message: `External CDN URL is forbidden in offline panel file: ${f.path}`,
        });
        continue;
      }
      if (PANEL_OPAQUE_ORIGIN_BUG_RE.test(text)) {
        errors.push({
          code: 'ERR_PANEL_OPAQUE_ORIGIN_BUG',
          relativePath: f.path,
          message: `Opaque-origin rejection pattern detected in ${f.path}`,
        });
        continue;
      }
      if (PANEL_LOCALSTORAGE_RE.test(text)) {
        errors.push({
          code: 'ERR_PANEL_LOCALSTORAGE_FORBIDDEN',
          relativePath: f.path,
          message: `localStorage is forbidden under opaque iframe sandbox in ${f.path}`,
        });
        continue;
      }
      if (ext === '.html' || ext === '.htm') {
        const scriptViolations = validatePanelHtmlScripts(text);
        if (scriptViolations.length > 0) {
          for (const sv of scriptViolations) {
            errors.push({
              code: sv.code,
              relativePath: f.path,
              message: `${sv.message} in ${f.path}:${sv.line}`,
            });
          }
          continue;
        }
      }
    }

    if (checkSyntax && (ext === '.js' || ext === '.mjs')) {
      const syn = checkScriptSyntax(f.absPath, { nodeBin });
      if (!syn.ok) {
        errors.push({
          code: 'ERR_PANEL_SYNTAX_ERROR',
          relativePath: f.path,
          message: `Syntax error in packaged panel script ${f.path}: ${syn.message}`,
        });
        continue;
      }
    }

    files.push({
      path: f.path,
      relativePath: f.relativePath,
      content: f.content,
      mode: f.mode,
    });
  }

  const cleanPrefix = archivePrefix.replace(/^\/+|\/+$/g, '');
  const bridgeArchivePath = cleanPrefix
    ? `${cleanPrefix}/${PANEL_CLIENT_BRIDGE_ASSET_FILENAME}`
    : PANEL_CLIENT_BRIDGE_ASSET_FILENAME;
  const shouldBundleBridge =
    bundlePanelClientBridge === true ||
    (bundlePanelClientBridge === 'auto' && htmlReferencesBridge);
  const existingBridgeEntry = files.find((f) => f.path === bridgeArchivePath);
  if (existingBridgeEntry || shouldBundleBridge) {
    const canonicalBridgeBuf = readPanelClientBridgeBuffer();
    if (existingBridgeEntry) {
      if (Buffer.compare(existingBridgeEntry.content, canonicalBridgeBuf) !== 0) {
        errors.push({
          code: 'ERR_PANEL_BRIDGE_DRIFT',
          relativePath: bridgeArchivePath,
          message: `Packaged ${bridgeArchivePath} differs from canonical Domain Pack SDK panel-client-bridge.js`,
        });
      }
    } else if (errors.length === 0) {
      if (checkSyntax) {
        const syn = checkScriptSyntax(PANEL_CLIENT_BRIDGE_SOURCE_PATH, { nodeBin });
        if (!syn.ok) {
          errors.push({
            code: 'ERR_PANEL_SYNTAX_ERROR',
            relativePath: bridgeArchivePath,
            message: `Syntax error in SDK panel client bridge ${bridgeArchivePath}: ${syn.message}`,
          });
        }
      }
      if (errors.length === 0) {
        files.push({
          path: bridgeArchivePath,
          relativePath: PANEL_CLIENT_BRIDGE_ASSET_FILENAME,
          content: canonicalBridgeBuf,
          mode: 0o644,
        });
      }
    }
  }

  const pathSet = new Set(files.map((f) => f.path));
  if (errors.length === 0) {
    for (const req of requiredFiles) {
      const spec = typeof req === 'string'
        ? { path: req, code: 'ERR_PANEL_ENTRY_MISSING', message: `Missing required panel asset: ${req}` }
        : req;
      if (!pathSet.has(spec.path)) {
        errors.push({
          code: spec.code || 'ERR_PANEL_ENTRY_MISSING',
          relativePath: spec.path,
          message: spec.message || `Missing required panel asset: ${spec.path}`,
        });
      }
    }
  }

  return { files, errors };
}

/**
 * Collect Node `stdio` MCP server entry and sibling modules under `mcpDir`,
 * run syntax checks, and validate archive-scoped sibling imports (retiring
 * the single-file `ERR_MCP_NOT_SELF_CONTAINED` restriction per ADR-0024).
 */
export async function collectMcpServerFiles({
  mcpDir,
  files: explicitFiles = null,
  entryFile = null,
  archivePrefix = 'mcp',
  includeSdkMcpRuntime = 'auto',
  checkSyntax = true,
  nodeBin = process.execPath,
} = {}) {
  const collected = [];
  const errors = [];
  const cleanPrefix = archivePrefix.replace(/^\/+|\/+$/g, '');

  let fileNames = [];
  if (Array.isArray(explicitFiles) && explicitFiles.length > 0) {
    fileNames = [...explicitFiles];
  } else if (mcpDir && existsSync(mcpDir)) {
    const dirWalk = await collectDirectoryFiles({
      rootDir: mcpDir,
      archivePrefix: cleanPrefix,
    });
    errors.push(...dirWalk.errors);
    for (const f of dirWalk.files) {
      if (checkSyntax && /\.(?:mjs|js)$/i.test(f.relativePath)) {
        const syn = checkScriptSyntax(f.absPath, { nodeBin });
        if (!syn.ok) {
          errors.push({
            code: 'ERR_MCP_SYNTAX_ERROR',
            relativePath: f.path,
            message: `Syntax error in MCP module ${f.path}: ${syn.message}`,
          });
          continue;
        }
      }
      const mode = entryFile && f.relativePath === entryFile ? 0o755 : f.mode;
      collected.push({ path: f.path, content: f.content, mode });
    }
    const rtCheck = await ensureSdkMcpRuntimeSibling(collected, {
      archivePrefix: cleanPrefix,
      includeSdkMcpRuntime,
    });
    errors.push(...rtCheck.errors);
    const importErrors = validateMcpModuleImports(collected, { scopePrefix: cleanPrefix });
    errors.push(...importErrors);
    return { files: collected, errors };
  }

  for (const relName of fileNames) {
    const cleanRel = String(relName).replace(/^\/+/, '');
    const absPath = join(mcpDir, cleanRel);
    const archivePath = `${cleanPrefix}/${cleanRel}`;
    if (!existsSync(absPath)) {
      errors.push({
        code: 'ERR_MCP_MISSING',
        relativePath: archivePath,
        message: `Bundled MCP file not found: ${absPath}`,
      });
      continue;
    }
    const lst = await lstat(absPath);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      errors.push({
        code: lst.isSymbolicLink() ? 'ERR_SYMLINK' : 'ERR_MCP_INVALID',
        relativePath: archivePath,
        message: `Bundled MCP module must be a regular file: ${absPath}`,
      });
      continue;
    }
    if (isNativeBinaryPath(archivePath)) {
      errors.push({
        code: 'ERR_NATIVE_BINARY',
        relativePath: archivePath,
        message: `Native binary forbidden in MCP directory: ${archivePath}`,
      });
      continue;
    }
    validateArchiveEntryPath(archivePath);
    if (checkSyntax && /\.(?:mjs|js)$/i.test(cleanRel)) {
      const syn = checkScriptSyntax(absPath, { nodeBin });
      if (!syn.ok) {
        errors.push({
          code: 'ERR_MCP_SYNTAX_ERROR',
          relativePath: archivePath,
          message: `Syntax error in MCP module ${archivePath}: ${syn.message}`,
        });
        continue;
      }
    }
    const content = await readFile(absPath);
    const mode = entryFile && cleanRel === entryFile ? 0o755 : (lst.mode & 0o111) !== 0 ? 0o755 : 0o644;
    collected.push({ path: archivePath, content, mode });
  }

  const rtCheck = await ensureSdkMcpRuntimeSibling(collected, {
    archivePrefix: cleanPrefix,
    includeSdkMcpRuntime,
  });
  errors.push(...rtCheck.errors);
  const importErrors = validateMcpModuleImports(collected, { scopePrefix: cleanPrefix });
  errors.push(...importErrors);
  return { files: collected, errors };
}

/**
 * Validate and normalize `quickTasks[]` entries, checking skill and dataset-slot
 * references and preserving `redactionGate` consistently.
 */
export function validateAndNormalizeQuickTasks(
  rawList,
  {
    packagedSkillNames,
    declaredDatasetSlots = [],
    preserveFalseRedactionGate = false,
    resolveRedactionGate = null,
  } = {},
) {
  const skillSet = packagedSkillNames instanceof Set ? packagedSkillNames : new Set(packagedSkillNames || []);
  const slotSet = declaredDatasetSlots instanceof Set ? declaredDatasetSlots : new Set(declaredDatasetSlots || []);
  const seenIds = new Set();
  const quickTasks = [];
  const errors = [];

  if (!Array.isArray(rawList)) {
    errors.push({ code: 'ERR_QUICK_TASKS_INVALID', message: 'quick-tasks.json must contain a "quickTasks" array' });
    return { quickTasks, errors };
  }

  for (const raw of rawList) {
    const id = typeof raw?.id === 'string' ? raw.id.trim() : '';
    if (!id || !QUICK_TASK_ID_RE.test(id) || seenIds.has(id)) {
      errors.push({ code: 'ERR_INVALID_QUICK_TASK', message: `Invalid or duplicate quickTask id "${String(raw?.id)}"` });
      continue;
    }
    const group = typeof raw.group === 'string' ? raw.group.trim() : '';
    const groupLabel = typeof raw.groupLabel === 'string' ? raw.groupLabel.trim() : '';
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    const displayPrompt = typeof raw.displayPrompt === 'string' ? raw.displayPrompt.trim() : '';
    const inputMode = raw.inputMode;
    if (
      !SUBDOMAIN_GROUP_RE.test(group) ||
      !groupLabel ||
      !title ||
      title.includes('\0') ||
      title.length > MAX_QUICK_TASK_TITLE_CHARS ||
      !displayPrompt ||
      displayPrompt.includes('\0') ||
      displayPrompt.length > MAX_QUICK_TASK_PROMPT_CHARS ||
      !INPUT_MODE_SET.has(inputMode)
    ) {
      errors.push({ code: 'ERR_INVALID_QUICK_TASK', message: `QuickTask "${id}" has invalid core metadata` });
      continue;
    }

    const entrySkill = typeof raw.entrySkill === 'string' ? raw.entrySkill.trim() : '';
    if (!entrySkill || !skillSet.has(entrySkill)) {
      errors.push({
        code: 'ERR_DANGLING_QUICK_TASK_REF',
        message: `QuickTask "${id}".entrySkill "${entrySkill}" does not exist in packaged skills`,
      });
      continue;
    }

    const conditionalSkills = [];
    let condOk = true;
    for (const cond of Array.isArray(raw.conditionalSkills) ? raw.conditionalSkills : []) {
      const cSkill = typeof cond?.skill === 'string' ? cond.skill.trim() : '';
      const cWhen = typeof cond?.when === 'string' ? cond.when.trim() : '';
      if (!cSkill || !skillSet.has(cSkill) || cSkill === entrySkill || !cWhen || cWhen.length > MAX_QUICK_TASK_WHEN_CHARS) {
        errors.push({
          code: 'ERR_DANGLING_QUICK_TASK_REF',
          message: `QuickTask "${id}" has invalid or dangling conditionalSkill "${cSkill}"`,
        });
        condOk = false;
        break;
      }
      conditionalSkills.push({ skill: cSkill, when: cWhen });
    }
    if (!condOk) continue;

    const dataReqs = normalizeStringList(raw.dataRequirements, `quickTasks[${id}].dataRequirements`);
    const deliverables = normalizeStringList(raw.deliverables, `quickTasks[${id}].deliverables`);
    const stopConditions = normalizeStringList(raw.stopConditions, `quickTasks[${id}].stopConditions`);
    if (!dataReqs.ok || !deliverables.ok || !stopConditions.ok) {
      errors.push({
        code: 'ERR_INVALID_QUICK_TASK',
        message: dataReqs.error || deliverables.error || stopConditions.error,
      });
      continue;
    }
    for (const slotId of dataReqs.values) {
      if (!slotSet.has(slotId)) {
        errors.push({
          code: 'ERR_DANGLING_DATASET_SLOT',
          message: `QuickTask "${id}" references undeclared dataset slot "${slotId}"`,
        });
        condOk = false;
        break;
      }
    }
    if (!condOk) continue;

    const redactionGate = typeof resolveRedactionGate === 'function'
      ? Boolean(resolveRedactionGate(raw))
      : raw.redactionGate === true;

    seenIds.add(id);
    quickTasks.push({
      id,
      group,
      groupLabel,
      title,
      ...(typeof raw.description === 'string' && raw.description.trim() ? { description: raw.description.trim() } : {}),
      displayPrompt,
      inputMode,
      entrySkill,
      ...(conditionalSkills.length > 0 ? { conditionalSkills } : {}),
      ...(dataReqs.values.length > 0 ? { dataRequirements: dataReqs.values } : {}),
      ...(deliverables.values.length > 0 ? { deliverables: deliverables.values } : {}),
      ...(stopConditions.values.length > 0 ? { stopConditions: stopConditions.values } : {}),
      ...(redactionGate ? { redactionGate: true } : preserveFalseRedactionGate ? { redactionGate: false } : {}),
    });
  }

  return { quickTasks, errors };
}

export async function writeReportIfRequested(reportPath, payload) {
  if (!reportPath) return null;
  const absReport = resolve(reportPath);
  await mkdir(dirname(absReport), { recursive: true });
  await writeFile(absReport, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return absReport;
}

async function resolveMitBaseValidator(selfVerifyWithBase) {
  if (!selfVerifyWithBase) return null;
  if (typeof selfVerifyWithBase === 'function') return selfVerifyWithBase;

  let validatorPath = null;
  if (selfVerifyWithBase === true) {
    const candidate = resolve(dirname(fileURLToPath(import.meta.url)), '../../../apps/desktop/src/domain-packs/manifest-validator.mjs');
    if (existsSync(candidate)) validatorPath = candidate;
  } else if (isPlainObject(selfVerifyWithBase) && typeof selfVerifyWithBase.baseDir === 'string') {
    const candidate = join(resolve(selfVerifyWithBase.baseDir), 'apps/desktop/src/domain-packs/manifest-validator.mjs');
    if (existsSync(candidate)) validatorPath = candidate;
  }
  if (!validatorPath) return null;
  const mod = await import(pathToFileURL(validatorPath).href);
  return typeof mod.validateAndVerifyPackEntries === 'function' ? mod.validateAndVerifyPackEntries : null;
}

/**
 * Assemble deterministic archive entries (`manifest.json`, optional indexes,
 * `integrity.sha256`), verify reserved-symbol compliance & optional MIT Base
 * `validateAndVerifyPackEntries`, and write the `.phytorypack` + optional report.
 */
export async function assembleDeterministicPack({
  entries,
  manifest = null,
  skillsIndex = null,
  quickTasksIndex = null,
  outDir = null,
  archiveFilename = null,
  outputPath = null,
  reportPath = null,
  buildReport = null,
  compress = true,
  selfVerifyWithBase = false,
} = {}) {
  const nonIntegrity = [...entries].filter((e) => e.path !== 'integrity.sha256');
  const existingPaths = new Set(nonIntegrity.map((e) => e.path));

  if (skillsIndex && !existingPaths.has('indexes/skills.json')) {
    nonIntegrity.push({
      path: 'indexes/skills.json',
      content: Buffer.from(`${JSON.stringify(skillsIndex, null, 2)}\n`, 'utf8'),
      mode: 0o644,
    });
    existingPaths.add('indexes/skills.json');
  }
  if (quickTasksIndex && !existingPaths.has('indexes/quick-tasks.json')) {
    nonIntegrity.push({
      path: 'indexes/quick-tasks.json',
      content: Buffer.from(`${JSON.stringify(quickTasksIndex, null, 2)}\n`, 'utf8'),
      mode: 0o644,
    });
    existingPaths.add('indexes/quick-tasks.json');
  }
  if (manifest && !existingPaths.has('manifest.json')) {
    nonIntegrity.push({
      path: 'manifest.json',
      content: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'),
      mode: 0o644,
    });
    existingPaths.add('manifest.json');
  }

  let effectiveManifest = manifest;
  if (!effectiveManifest) {
    const manifestEntry = nonIntegrity.find((e) => e.path === 'manifest.json');
    if (manifestEntry) {
      effectiveManifest = JSON.parse(manifestEntry.content.toString('utf8'));
    }
  }
  let effectiveSkills = skillsIndex?.skills ?? null;
  if (!effectiveSkills) {
    const skillsEntry = nonIntegrity.find((e) => e.path === 'indexes/skills.json');
    if (skillsEntry) {
      const parsedIdx = JSON.parse(skillsEntry.content.toString('utf8'));
      if (Array.isArray(parsedIdx?.skills)) effectiveSkills = parsedIdx.skills;
    }
  }
  if (effectiveManifest) {
    const collisions = detectBaseSymbolCollisions({
      manifest: effectiveManifest,
      skills: effectiveSkills,
    });
    if (!collisions.ok) {
      const first = collisions.collisions[0];
      throw new PackagerError(
        'ERR_RESERVED_SYMBOL_COLLISION',
        `Pack declares reserved MIT Base symbol (${first.kind}: "${first.symbol}")`,
        { errors: collisions.collisions, warnings: [] },
      );
    }
  }

  const integrityContent = buildIntegrityManifest(nonIntegrity);
  const finalEntries = [
    ...nonIntegrity,
    {
      path: 'integrity.sha256',
      content: Buffer.from(integrityContent, 'utf8'),
      mode: 0o644,
    },
  ];

  const validatorFn = await resolveMitBaseValidator(selfVerifyWithBase);
  if (validatorFn) {
    validatorFn(finalEntries);
  }

  const uncompressedBytes = finalEntries.reduce(
    (sum, e) => sum + (Buffer.isBuffer(e.content) ? e.content.length : Buffer.byteLength(String(e.content ?? ''), 'utf8')),
    0,
  );
  const archiveBuffer = createDeterministicZip(finalEntries, { compress });
  const archiveSha256 = sha256Hex(archiveBuffer);

  let resolvedArchivePath = null;
  if (outputPath) {
    resolvedArchivePath = resolve(outputPath);
    await mkdir(dirname(resolvedArchivePath), { recursive: true });
    await writeFile(resolvedArchivePath, archiveBuffer);
  } else if (outDir && archiveFilename) {
    const absOutDir = resolve(outDir);
    await mkdir(absOutDir, { recursive: true });
    resolvedArchivePath = join(absOutDir, archiveFilename);
    await writeFile(resolvedArchivePath, archiveBuffer);
  }

  const archiveMeta = {
    filename: archiveFilename || (resolvedArchivePath ? pathPosix.basename(resolvedArchivePath.split('\\').join('/')) : null),
    sha256: archiveSha256,
    bytes: archiveBuffer.length,
    entryCount: finalEntries.length,
    uncompressedBytes,
  };
  const report = typeof buildReport === 'function' ? buildReport({ archiveMeta, finalEntries, manifest: effectiveManifest }) : null;
  const resolvedReportPath = report ? await writeReportIfRequested(reportPath, report) : null;

  return {
    archivePath: resolvedArchivePath,
    archiveBuffer,
    archiveSha256,
    archiveBytes: archiveBuffer.length,
    entryCount: finalEntries.length,
    uncompressedBytes,
    manifest: effectiveManifest,
    skillsIndex,
    quickTasksIndex,
    reportPath: resolvedReportPath,
    report,
  };
}

/**
 * High-level builder for standard `pack/`-layout Domain Packs (`pack/skills/*`,
 * `pack/quick-tasks.json`, `pack/panel/**`, and `src/mcp/*.mjs`).
 */
export async function buildStandardDomainPack({
  packId,
  compatibleHostContract = '^2.0.0',
  version = '1.0.0',
  packDir,
  mcpDir = null,
  mcpFiles = null,
  mcpEntry = null,
  includeSdkMcpRuntime = 'auto',
  outDir,
  reportPath = null,
  skillGroupMap = {},
  defaultSkillGroup = { group: 'core', groupLabel: 'Core' },
  skillRequiredDatasetSlots = null,
  declaredDatasetSlots = [],
  requiredPanelFiles = [{ path: 'panel/index.html', code: 'ERR_PANEL_ENTRY_MISSING', message: 'Missing required isolated panel entry: panel/index.html' }],
  bundlePanelClientBridge = 'auto',
  preserveFalseRedactionGate = false,
  buildManifest,
  buildReport = null,
  selfVerifyWithBase = false,
  checkSyntax = true,
  nodeBin = process.execPath,
} = {}) {
  const absPackDir = resolve(packDir);
  if (!existsSync(absPackDir)) {
    throw new PackagerError('ERR_PACK_DIR_MISSING', `Pack source directory does not exist: ${absPackDir}`);
  }
  const cleanVersion = typeof version === 'string' ? version.trim() : '';
  if (!SEMVER_RE.test(cleanVersion)) {
    throw new PackagerError('ERR_INVALID_VERSION', `Invalid SemVer pack version "${String(version)}"`);
  }

  const diagnostics = { errors: [], warnings: [] };
  const strippedJunk = [];
  const archiveEntries = [];

  // Stage 1: Skills (`pack/skills/*/SKILL.md`)
  const skillsRoot = join(absPackDir, 'skills');
  const seenSkills = new Set();
  const packagedSkills = [];

  if (!existsSync(skillsRoot)) {
    diagnostics.errors.push({ code: 'ERR_SKILLS_MISSING', message: `Missing skills directory: ${skillsRoot}` });
  } else {
    const skillDirNames = (await readdir(skillsRoot)).sort(comparePosixCodePoint);
    for (const dirName of skillDirNames) {
      if (DEFAULT_STRIPPED_FILE_NAMES.has(dirName)) {
        strippedJunk.push({ relativePath: `skills/${dirName}`, reason: 'OS metadata stripped' });
        continue;
      }
      if (DEFAULT_STRIPPED_DIR_NAMES.has(dirName) || dirName.startsWith('.')) continue;

      const skillDirPath = join(skillsRoot, dirName);
      const dirLst = await lstat(skillDirPath);
      if (dirLst.isSymbolicLink()) {
        diagnostics.errors.push({ code: 'ERR_SYMLINK', message: `Skill directory is a symlink: skills/${dirName}` });
        continue;
      }
      if (!dirLst.isDirectory()) continue;

      const skillMdPath = join(skillDirPath, 'SKILL.md');
      if (!existsSync(skillMdPath)) {
        diagnostics.errors.push({ code: 'ERR_MISSING_SKILL_MD', message: `Missing SKILL.md in skills/${dirName}` });
        continue;
      }
      const rawSkillMd = await readFile(skillMdPath, 'utf8');
      const parsed = parseMarkdownFrontmatter(rawSkillMd);
      if (!parsed.ok) {
        diagnostics.errors.push({
          code: 'ERR_INVALID_FRONTMATTER',
          message: `Invalid YAML frontmatter in skills/${dirName}/SKILL.md (line ${parsed.error?.line ?? 1}): ${parsed.error?.message}`,
        });
        continue;
      }
      const fmCheck = validateSkillFrontmatter(parsed.frontmatter, `skills/${dirName}/SKILL.md`);
      if (!fmCheck.ok) {
        diagnostics.errors.push({ code: fmCheck.code, message: fmCheck.error });
        continue;
      }
      if (fmCheck.name !== dirName) {
        diagnostics.errors.push({
          code: 'ERR_SKILL_DIR_MISMATCH',
          message: `Skill directory "${dirName}" does not match frontmatter name "${fmCheck.name}"`,
        });
        continue;
      }
      if (seenSkills.has(fmCheck.name)) {
        diagnostics.errors.push({ code: 'ERR_DUPLICATE_SKILL', message: `Duplicate skill "${fmCheck.name}"` });
        continue;
      }

      const collected = await collectSkillDirectoryFiles({
        skillDirPath,
        skillName: fmCheck.name,
        strippedJunk,
      });
      if (collected.errors.length > 0) {
        diagnostics.errors.push(...collected.errors);
        continue;
      }

      seenSkills.add(fmCheck.name);
      for (const f of collected.files) {
        archiveEntries.push({ path: f.path, content: f.content, mode: f.mode });
      }

      const groupInfo = skillGroupMap[fmCheck.name] || defaultSkillGroup;
      const titleZh = extractHeadingTitle(parsed.body);
      const reqSlots = typeof skillRequiredDatasetSlots === 'function'
        ? skillRequiredDatasetSlots(fmCheck.name)
        : Array.isArray(skillRequiredDatasetSlots)
          ? skillRequiredDatasetSlots
          : null;

      packagedSkills.push({
        name: fmCheck.name,
        path: `skills/${fmCheck.name}/SKILL.md`,
        role: 'research-action',
        description: fmCheck.description,
        invocationPolicy: fmCheck.invocationPolicy,
        disableModelInvocation: fmCheck.disableModelInvocation,
        group: groupInfo.group,
        groupLabel: groupInfo.groupLabel,
        routeSummary: buildRouteSummary(fmCheck.description),
        ...(titleZh ? { titleZh } : {}),
        ...(Array.isArray(reqSlots) && reqSlots.length > 0 ? { requiredDatasetSlots: reqSlots } : {}),
      });
    }
  }
  packagedSkills.sort((a, b) => comparePosixCodePoint(a.name, b.name));

  // Stage 2: Offline isolated panel (`pack/panel/**`)
  const panelRoot = join(absPackDir, 'panel');
  const collectedPanel = await collectPanelAssets({
    panelDirPath: panelRoot,
    strippedJunk,
    requiredFiles: requiredPanelFiles,
    bundlePanelClientBridge,
    checkSyntax,
    nodeBin,
  });
  if (collectedPanel.errors.length > 0) {
    diagnostics.errors.push(...collectedPanel.errors);
  } else {
    for (const f of collectedPanel.files) {
      archiveEntries.push({ path: f.path, content: f.content, mode: f.mode });
    }
  }

  // Stage 3: Quick tasks (`pack/quick-tasks.json`)
  const quickTasksPath = join(absPackDir, 'quick-tasks.json');
  let packagedQuickTasks = [];
  if (!existsSync(quickTasksPath)) {
    diagnostics.errors.push({ code: 'ERR_QUICK_TASKS_MISSING', message: `Missing quick-tasks.json: ${quickTasksPath}` });
  } else {
    let rawQt = null;
    try {
      rawQt = JSON.parse(await readFile(quickTasksPath, 'utf8'));
    } catch (err) {
      diagnostics.errors.push({ code: 'ERR_QUICK_TASKS_INVALID', message: `Failed to parse quick-tasks.json: ${err.message}` });
    }
    if (rawQt !== null) {
      const qtRes = validateAndNormalizeQuickTasks(rawQt?.quickTasks, {
        packagedSkillNames: seenSkills,
        declaredDatasetSlots,
        preserveFalseRedactionGate,
      });
      packagedQuickTasks = qtRes.quickTasks;
      diagnostics.errors.push(...qtRes.errors);
    }
  }

  // Stage 4: MCP server files (`src/mcp/*.mjs` -> `mcp/*.mjs`)
  if (mcpDir) {
    const mcpRes = await collectMcpServerFiles({
      mcpDir,
      files: mcpFiles,
      entryFile: mcpEntry,
      includeSdkMcpRuntime,
      checkSyntax,
      nodeBin,
    });
    if (mcpRes.errors.length > 0) {
      diagnostics.errors.push(...mcpRes.errors);
    } else {
      archiveEntries.push(...mcpRes.files);
    }
  }

  if (diagnostics.errors.length > 0) {
    const failReport = {
      schemaVersion: 1,
      status: 'failed',
      packId,
      version: cleanVersion,
      compatibleHostContract,
      builtAt: new Date().toISOString(),
      archive: null,
      diagnostics,
    };
    await writeReportIfRequested(reportPath, failReport);
    const first = diagnostics.errors[0];
    throw new PackagerError(
      first.code || 'ERR_PACKAGING_FAILED',
      `Packaging failed closed with ${diagnostics.errors.length} error(s): ${first.message}`,
      diagnostics,
    );
  }

  const skillsIndex = { schemaVersion: 1, skills: packagedSkills };
  const quickTasksIndex = { schemaVersion: 1, quickTasks: packagedQuickTasks };
  const manifest = buildManifest({
    version: cleanVersion,
    packagedSkills,
    packagedQuickTasks,
    diagnostics,
  });

  if (
    typeof manifest?.domainMode?.environmentNote === 'string' &&
    manifest.domainMode.environmentNote.length > MAX_ENVIRONMENT_NOTE_CHARS
  ) {
    throw new PackagerError(
      'ERR_ENV_NOTE_TOO_LONG',
      `domainMode.environmentNote exceeds ${MAX_ENVIRONMENT_NOTE_CHARS} chars`,
    );
  }

  const archiveFilename = `${manifest.packId}-${cleanVersion}.phytorypack`;
  const defaultBuildReport = ({ archiveMeta }) => ({
    schemaVersion: 1,
    status: 'ok',
    packId: manifest.packId,
    version: cleanVersion,
    compatibleHostContract: manifest.compatibleHostContract || compatibleHostContract,
    builtAt: new Date().toISOString(),
    archive: archiveMeta,
    counts: {
      skillsPackaged: packagedSkills.length,
      quickTasksPackaged: packagedQuickTasks.length,
      redactionGatedQuickTasks: packagedQuickTasks.filter((t) => t.redactionGate === true).length,
      declaredMcpServers: Array.isArray(manifest.mcpServers) ? manifest.mcpServers.length : 0,
      declaredMcpTools: Array.isArray(manifest.mcpServers)
        ? manifest.mcpServers.reduce((n, s) => n + (Array.isArray(s.declaredTools) ? s.declaredTools.length : 0), 0)
        : 0,
      isolatedPanels: Array.isArray(manifest.isolatedPanels) ? manifest.isolatedPanels.length : 0,
      reportPresets: Array.isArray(manifest.workbenchExtensions?.reportPresets)
        ? manifest.workbenchExtensions.reportPresets.length
        : 0,
      stageActions: Array.isArray(manifest.workbenchExtensions?.stageActions)
        ? manifest.workbenchExtensions.stageActions.length
        : 0,
      dataRequirements: Array.isArray(manifest.dataRequirements) ? manifest.dataRequirements.length : 0,
      strippedJunkArtifacts: strippedJunk.length,
    },
    strippedJunk,
    diagnostics,
  });

  return assembleDeterministicPack({
    entries: archiveEntries,
    manifest,
    skillsIndex,
    quickTasksIndex,
    outDir,
    archiveFilename,
    reportPath,
    buildReport: ({ archiveMeta, finalEntries }) =>
      typeof buildReport === 'function'
        ? buildReport({
            archiveMeta,
            finalEntries,
            manifest,
            packagedSkills,
            packagedQuickTasks,
            strippedJunk,
            diagnostics,
          })
        : defaultBuildReport({ archiveMeta }),
    selfVerifyWithBase,
  });
}

/**
 * Package an already laid-out `.phytorypack` source directory (such as MIT Base's
 * `fixtures/smoke-fixture-pack/`) with full hygiene, panel, skill, MCP-import,
 * deterministic ZIP, and optional MIT Base self-verification.
 */
export async function packageExistingPackDirectory({
  sourceDir,
  outputPath,
  includeSdkMcpRuntime = 'auto',
  bundlePanelClientBridge = 'auto',
  checkSyntax = true,
  selfVerifyWithBase = true,
  nodeBin = process.execPath,
} = {}) {
  const absSource = resolve(sourceDir);
  if (!existsSync(absSource)) {
    throw new PackagerError('ERR_PACK_DIR_MISSING', `Pack source directory does not exist: ${absSource}`);
  }

  const strippedJunk = [];
  const collected = await collectDirectoryFiles({
    rootDir: absSource,
    archivePrefix: '',
    strippedJunk,
    skipRootNames: new Set(['integrity.sha256']),
    stripHiddenFiles: true,
  });
  const errors = [...collected.errors];

  // Validate panel files (and auto-bundle SDK offline panel bridge when referenced) if `panel/` exists
  const panelDir = join(absSource, 'panel');
  const injectedPanelEntries = [];
  if (existsSync(panelDir)) {
    const panelCheck = await collectPanelAssets({
      panelDirPath: panelDir,
      bundlePanelClientBridge,
      checkSyntax,
      nodeBin,
    });
    errors.push(...panelCheck.errors);
    const collectedPaths = new Set(collected.files.map((f) => f.path));
    for (const pf of panelCheck.files) {
      if (!collectedPaths.has(pf.path)) {
        injectedPanelEntries.push({
          path: pf.path,
          content: pf.content,
          mode: pf.mode,
        });
      }
    }
  }

  // Validate packaged skills frontmatter & reserved names if `skills/` exists
  for (const f of collected.files) {
    if (/^skills\/[^/]+\/SKILL\.md$/.test(f.path)) {
      const parsed = parseMarkdownFrontmatter(f.content.toString('utf8'));
      if (!parsed.ok) {
        errors.push({
          code: 'ERR_INVALID_FRONTMATTER',
          relativePath: f.path,
          message: `Invalid YAML frontmatter in ${f.path}: ${parsed.error?.message}`,
        });
      } else {
        const fm = validateSkillFrontmatter(parsed.frontmatter, f.path);
        if (!fm.ok) {
          errors.push({ code: fm.code, relativePath: f.path, message: fm.error });
        }
      }
    }
  }

  // Validate packaged `mcp/**` sibling imports & syntax (auto-bundling canonical SDK mcp-stdio-runtime.mjs if referenced)
  const mcpEntries = collected.files.filter((f) => f.path.startsWith('mcp/'));
  const extraEntries = [];
  if (mcpEntries.length > 0) {
    if (checkSyntax) {
      for (const f of mcpEntries) {
        if (/\.(?:mjs|js)$/i.test(f.path)) {
          const syn = checkScriptSyntax(f.absPath, { nodeBin });
          if (!syn.ok) {
            errors.push({
              code: 'ERR_MCP_SYNTAX_ERROR',
              relativePath: f.path,
              message: `Syntax error in MCP module ${f.path}: ${syn.message}`,
            });
          }
        }
      }
    }
    const rtCheck = await ensureSdkMcpRuntimeSibling(mcpEntries, {
      archivePrefix: 'mcp',
      includeSdkMcpRuntime,
    });
    if (rtCheck.injected) {
      extraEntries.push(rtCheck.injected);
    }
    errors.push(...rtCheck.errors);
    errors.push(...validateMcpModuleImports(mcpEntries, { scopePrefix: 'mcp' }));
  }

  if (errors.length > 0) {
    const first = errors[0];
    throw new PackagerError(
      first.code || 'ERR_PACKAGING_FAILED',
      `Packaging failed closed with ${errors.length} error(s): ${first.message}`,
      { errors, warnings: [] },
    );
  }

  const entries = [
    ...collected.files.map((f) => ({
      path: f.path,
      content: f.content,
      mode: f.mode,
    })),
    ...extraEntries,
    ...injectedPanelEntries,
  ];

  return assembleDeterministicPack({
    entries,
    outputPath,
    selfVerifyWithBase,
  });
}
