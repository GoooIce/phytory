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
import { fileURLToPath } from 'node:url';

import {
  DOMAIN_MCP_PUBLIC_NAME_MAX_CHARS,
  DOMAIN_MCP_SERVER_NAME_RE,
  DOMAIN_MCP_TOOL_BUDGET_WARNING_THRESHOLD,
  DOMAIN_MCP_TOOL_MAX_SUMMARY_CHARS,
  DOMAIN_MCP_TOOL_NAME_RE,
  DOMAIN_MODE_MAX_ENVIRONMENT_NOTE_CHARS,
  DOMAIN_QUICK_TASK_ID_RE,
  DOMAIN_QUICK_TASK_INPUT_MODES,
  DOMAIN_QUICK_TASK_MAX_DESCRIPTION_CHARS,
  DOMAIN_QUICK_TASK_MAX_DISPLAY_PROMPT_CHARS,
  DOMAIN_QUICK_TASK_MAX_TITLE_CHARS,
  DOMAIN_QUICK_TASK_MAX_WHEN_CHARS,
  DOMAIN_SKILL_MAX_DESCRIPTION_CHARS,
  DOMAIN_SKILL_MAX_ROUTE_SUMMARY_CHARS,
  DOMAIN_SKILL_NAME_RE,
  DOMAIN_SUBDOMAIN_GROUP_RE,
  formatMcpPublicToolName,
  getReservedSkillNameReason,
  validateDomainModeConfig,
  validateDomainPackMcpServers,
  validateDomainPackOptionalCredentials,
  validateDomainPackQuickTasksIndex,
  validateDomainPackSkillsIndex,
  validateSkillFrontmatterConsistency,
  validateSkillFrontmatterObject,
} from './domain-mode-contract.mjs';
import { parseMarkdownFrontmatter } from './frontmatter.mjs';
import {
  PANEL_CLIENT_BRIDGE_ASSET_FILENAME,
  PANEL_CLIENT_BRIDGE_SOURCE_PATH,
  readPanelClientBridgeBuffer,
} from './panel-client-bridge.mjs';
import { detectBaseSymbolCollisions } from './reserved-symbols.mjs';
import {
  SEMVER_RE,
  isValidSemverRange,
  manifestRequiresPython,
  parseSemver,
} from './semver-contract.mjs';
import {
  buildIntegrityManifest,
  comparePosixCodePoint,
  createDeterministicZip,
  isNativeBinaryPath,
  sha256Hex,
  validateArchiveEntryPath,
} from './zip-writer.mjs';

export { SEMVER_RE };
export const PACK_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const SKILL_NAME_RE = DOMAIN_SKILL_NAME_RE;
export const QUICK_TASK_ID_RE = DOMAIN_QUICK_TASK_ID_RE;
export const SUBDOMAIN_GROUP_RE = DOMAIN_SUBDOMAIN_GROUP_RE;
export const INVOCATION_POLICY_SET = Object.freeze(new Set(['user-only', 'composable']));
export const INPUT_MODE_SET = Object.freeze(new Set(DOMAIN_QUICK_TASK_INPUT_MODES));

export const MAX_SKILL_DESCRIPTION_CHARS = DOMAIN_SKILL_MAX_DESCRIPTION_CHARS;
export const MAX_ROUTE_SUMMARY_CHARS = DOMAIN_SKILL_MAX_ROUTE_SUMMARY_CHARS;
export const MAX_TITLE_ZH_CHARS = 120;
export const MAX_QUICK_TASK_TITLE_CHARS = DOMAIN_QUICK_TASK_MAX_TITLE_CHARS;
export const MAX_QUICK_TASK_DESCRIPTION_CHARS = DOMAIN_QUICK_TASK_MAX_DESCRIPTION_CHARS;
export const MAX_QUICK_TASK_PROMPT_CHARS = DOMAIN_QUICK_TASK_MAX_DISPLAY_PROMPT_CHARS;
export const MAX_QUICK_TASK_WHEN_CHARS = DOMAIN_QUICK_TASK_MAX_WHEN_CHARS;
export const MAX_QUICK_TASK_LIST_ITEM_CHARS = 240;
export const MAX_QUICK_TASK_LIST_ITEMS = 16;
export const MAX_DECLARED_TOOL_SUMMARY_CHARS = DOMAIN_MCP_TOOL_MAX_SUMMARY_CHARS;
export const MAX_ENVIRONMENT_NOTE_CHARS = DOMAIN_MODE_MAX_ENVIRONMENT_NOTE_CHARS;
export const MCP_TOOL_BUDGET_WARNING_THRESHOLD = DOMAIN_MCP_TOOL_BUDGET_WARNING_THRESHOLD;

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
export const DEFAULT_VENDOR_SDK_REL_DIR = 'vendor/phytory-pack-sdk';
export const DEFAULT_MCP_RUNTIME_REL_PATH = 'src/mcp/mcp-stdio-runtime.mjs';
export const SDK_MCP_RUNTIME_DEV_STUB_RE =
  /^\s*export\s+\*\s+from\s+['"](?:\.\.\/)+[^'"\r\n]*\/mcp-stdio-runtime\.mjs['"]\s*;?\s*$/;

/**
 * Render the canonical single-line dev re-export stub for
 * `src/mcp/mcp-stdio-runtime.mjs` pointing to `vendor/phytory-pack-sdk/mcp-stdio-runtime.mjs`.
 * During packaging, `collectMcpServerFiles` skips this dev stub so
 * `ensureSdkMcpRuntimeSibling` injects the canonical runtime bytes into the archive.
 */
export function renderSdkMcpRuntimeDevStub({
  vendorRelDir = DEFAULT_VENDOR_SDK_REL_DIR,
  mcpRuntimeRelPath = DEFAULT_MCP_RUNTIME_REL_PATH,
} = {}) {
  const normVendor = String(vendorRelDir).split('\\').join('/').replace(/^\/+|\/+$/g, '');
  const normRuntime = String(mcpRuntimeRelPath).split('\\').join('/').replace(/^\/+/, '');
  const fromDir = pathPosix.dirname(normRuntime);
  const targetPath = `${normVendor}/${SDK_MCP_STDIO_RUNTIME_FILENAME}`;
  let relSpec = pathPosix.relative(fromDir === '.' ? '' : fromDir, targetPath);
  if (!relSpec.startsWith('./') && !relSpec.startsWith('../')) {
    relSpec = `./${relSpec}`;
  }
  return `export * from '${relSpec}';\n`;
}

export function isSdkMcpRuntimeDevStub(content) {
  const text = Buffer.isBuffer(content) ? content.toString('utf8') : String(content ?? '');
  return SDK_MCP_RUNTIME_DEV_STUB_RE.test(text);
}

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
    serverName = null,
    maxSummaryChars = MAX_DECLARED_TOOL_SUMMARY_CHARS,
  } = {},
) {
  if (!Array.isArray(rawTools) || rawTools.length === 0) {
    throw new PackagerError('ERR_MCP_METADATA_INVALID', `${serverLabel} declaredTools must be non-empty`);
  }
  const effectiveServerName =
    typeof serverName === 'string' && serverName.trim()
      ? serverName.trim()
      : DOMAIN_MCP_SERVER_NAME_RE.test(String(serverLabel).trim())
        ? String(serverLabel).trim()
        : null;
  const seenNames = new Set();
  return rawTools.map((tool) => {
    const name = typeof tool?.name === 'string' ? tool.name.trim() : '';
    const summary = typeof tool?.summary === 'string' ? tool.summary.trim() : '';
    if (!name || !DOMAIN_MCP_TOOL_NAME_RE.test(name)) {
      throw new PackagerError(
        'ERR_MCP_METADATA_INVALID',
        `${serverLabel} declaredTools[].name "${String(tool?.name)}" must match ${DOMAIN_MCP_TOOL_NAME_RE.source}`,
      );
    }
    if (seenNames.has(name)) {
      throw new PackagerError('ERR_MCP_METADATA_INVALID', `${serverLabel} declaredTools has duplicate tool "${name}"`);
    }
    seenNames.add(name);
    if (effectiveServerName) {
      const publicName = formatMcpPublicToolName(effectiveServerName, name);
      if (publicName.length > DOMAIN_MCP_PUBLIC_NAME_MAX_CHARS) {
        throw new PackagerError(
          'ERR_MCP_PUBLIC_NAME_TOO_LONG',
          `${serverLabel} declaredTools[${name}] public name "${publicName}" exceeds ${DOMAIN_MCP_PUBLIC_NAME_MAX_CHARS} characters`,
        );
      }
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
  const fmCheck = validateSkillFrontmatterObject(frontmatter, contextLabel);
  if (!fmCheck.ok) {
    return {
      ok: false,
      code: fmCheck.errorCode === 'invalid_skill_name' ? 'ERR_INVALID_SKILL_NAME' : 'ERR_INVALID_FRONTMATTER',
      error: fmCheck.error,
    };
  }
  const reservedReason = getReservedSkillNameReason(fmCheck.name);
  if (reservedReason !== null) {
    return {
      ok: false,
      code: 'ERR_RESERVED_SKILL_NAME',
      error: `${contextLabel}: ${reservedReason}`,
    };
  }
  return {
    ok: true,
    name: fmCheck.name,
    description: fmCheck.description,
    disableModelInvocation: fmCheck.disableModelInvocation,
    invocationPolicy: fmCheck.invocationPolicy,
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
      if (
        f.relativePath === SDK_MCP_STDIO_RUNTIME_FILENAME &&
        includeSdkMcpRuntime !== false &&
        isSdkMcpRuntimeDevStub(f.content)
      ) {
        continue;
      }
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
    if (
      cleanRel === SDK_MCP_STDIO_RUNTIME_FILENAME &&
      includeSdkMcpRuntime !== false &&
      isSdkMcpRuntimeDevStub(content)
    ) {
      continue;
    }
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

function classifyQuickTaskValidationError(errorMessage) {
  if (/references undeclared dataset slot/i.test(errorMessage)) {
    return 'ERR_DANGLING_DATASET_SLOT';
  }
  if (/references undeclared skill|\.(?:entrySkill|conditionalSkills)/i.test(errorMessage)) {
    return 'ERR_DANGLING_QUICK_TASK_REF';
  }
  if (/duplicate quickTask id/i.test(errorMessage)) {
    return 'ERR_DUPLICATE_QUICK_TASK';
  }
  return 'ERR_INVALID_QUICK_TASK';
}

/**
 * Validate and normalize `quickTasks[]` entries via MIT Base's canonical
 * `validateDomainPackQuickTasksIndex` (`domain-mode-contract.mjs`):
 *   - Enforces identical host limits (including `description <= 300`, `title <= 120`,
 *     `groupLabel <= 80`, `displayPrompt <= 4000`, `when <= 300`).
 *   - Allows omitting optional `entrySkill` just like the host, emitting a non-blocking
 *     `WARN_QUICK_TASK_MISSING_ENTRY_SKILL` lint warning; provided `entrySkill` values
 *     must still exist in `packagedSkillNames` (fail-closed `ERR_DANGLING_QUICK_TASK_REF`).
 *   - Applies fail-closed additive group `redactionGate` (tasks in a `redactionGate: true`
 *     group cannot disable it with `redactionGate: false`).
 */
export function validateAndNormalizeQuickTasks(
  rawList,
  {
    packagedSkillNames,
    declaredDatasetSlots = [],
    preserveFalseRedactionGate = false,
    resolveRedactionGate = null,
    redactionGatedGroups = null,
    forceRedactionGate = false,
    defaultGroup = null,
    defaultGroupLabel = null,
    deduplicateConditionalSkills = false,
    seenIds = null,
    meta = null,
  } = {},
) {
  const skillList = packagedSkillNames instanceof Set
    ? [...packagedSkillNames]
    : Array.isArray(packagedSkillNames)
      ? [...packagedSkillNames]
      : [];
  const skillSet = new Set(skillList);
  const slotList = declaredDatasetSlots instanceof Set
    ? [...declaredDatasetSlots]
    : Array.isArray(declaredDatasetSlots)
      ? [...declaredDatasetSlots]
      : [];
  const gatedGroupSet = redactionGatedGroups instanceof Set
    ? redactionGatedGroups
    : new Set(Array.isArray(redactionGatedGroups) ? redactionGatedGroups : []);
  const activeSeenIds = seenIds instanceof Set ? seenIds : new Set();
  const quickTasks = [];
  const errors = [];
  const warnings = [];

  if (!Array.isArray(rawList)) {
    errors.push({
      ...(meta || {}),
      code: 'ERR_QUICK_TASKS_INVALID',
      message: 'quick-tasks.json must contain a "quickTasks" array',
    });
    return { quickTasks, errors, warnings };
  }

  for (const raw of rawList) {
    if (!isPlainObject(raw)) {
      errors.push({
        ...(meta || {}),
        code: 'ERR_INVALID_QUICK_TASK',
        message: 'Each quickTask entry must be a JSON object',
      });
      continue;
    }

    const candidateId = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (candidateId && activeSeenIds.has(candidateId)) {
      errors.push({
        ...(meta || {}),
        code: 'ERR_DUPLICATE_QUICK_TASK',
        taskId: candidateId,
        message: `Duplicate quickTask id "${candidateId}"`,
      });
      continue;
    }

    const candidate = {
      ...raw,
      ...(raw.group === undefined && defaultGroup ? { group: defaultGroup } : {}),
      ...(raw.groupLabel === undefined && defaultGroupLabel ? { groupLabel: defaultGroupLabel } : {}),
    };

    if (deduplicateConditionalSkills && Array.isArray(candidate.conditionalSkills)) {
      const entrySkillName = typeof candidate.entrySkill === 'string' ? candidate.entrySkill.trim() : '';
      const seenCond = new Set();
      const deduped = [];
      for (const rawCond of candidate.conditionalSkills) {
        const condSkill = isPlainObject(rawCond) && typeof rawCond.skill === 'string' ? rawCond.skill.trim() : '';
        const condWhen = isPlainObject(rawCond) && typeof rawCond.when === 'string' ? rawCond.when.trim() : '';
        if (
          condSkill &&
          skillSet.has(condSkill) &&
          condWhen &&
          !condWhen.includes('\0') &&
          condWhen.length <= MAX_QUICK_TASK_WHEN_CHARS &&
          (condSkill === entrySkillName || seenCond.has(condSkill))
        ) {
          warnings.push({
            ...(meta || {}),
            code: 'WARN_DUPLICATE_CONDITIONAL_SKILL',
            taskId: candidateId,
            skill: condSkill,
            message: `Deduplicated repeated conditionalSkill "${condSkill}" on quick task "${candidateId}"`,
          });
          continue;
        }
        if (condSkill) seenCond.add(condSkill);
        deduped.push(rawCond);
      }
      candidate.conditionalSkills = deduped;
    }

    const check = validateDomainPackQuickTasksIndex([candidate], {
      declaredSkillNames: skillList,
      declaredDatasetSlots: slotList,
    });
    if (!check.ok) {
      errors.push({
        ...(meta || {}),
        ...(candidateId ? { taskId: candidateId } : {}),
        code: classifyQuickTaskValidationError(check.error),
        message: check.error,
      });
      continue;
    }

    const normalized = check.quickTasks[0];
    if (normalized.entrySkill === undefined) {
      warnings.push({
        ...(meta || {}),
        code: 'WARN_QUICK_TASK_MISSING_ENTRY_SKILL',
        taskId: normalized.id,
        message: `QuickTask "${normalized.id}" omits optional entrySkill (will rely on ADR-0018 two-stage dynamic mounting)`,
      });
    }

    const groupEnforcesGate = Boolean(forceRedactionGate) || gatedGroupSet.has(normalized.group);
    const taskRequestedGate = typeof resolveRedactionGate === 'function'
      ? Boolean(resolveRedactionGate(raw, normalized))
      : normalized.redactionGate === true;
    const effectiveRedactionGate = groupEnforcesGate || taskRequestedGate;
    if (groupEnforcesGate && raw.redactionGate === false) {
      warnings.push({
        ...(meta || {}),
        code: 'WARN_REDACTION_GATE_FORCED_BY_GROUP',
        taskId: normalized.id,
        group: normalized.group,
        message: `QuickTask "${normalized.id}" in redaction-gated group "${normalized.group}" cannot disable redactionGate (enforced as true)`,
      });
    }

    const finalTask = { ...normalized };
    if (effectiveRedactionGate) {
      finalTask.redactionGate = true;
    } else if (preserveFalseRedactionGate) {
      finalTask.redactionGate = false;
    } else {
      delete finalTask.redactionGate;
    }

    activeSeenIds.add(finalTask.id);
    quickTasks.push(finalTask);
  }

  if (errors.length === 0 && quickTasks.length > 0) {
    const wholeCheck = validateDomainPackQuickTasksIndex(quickTasks, {
      declaredSkillNames: skillList,
      declaredDatasetSlots: slotList,
    });
    if (!wholeCheck.ok) {
      errors.push({
        ...(meta || {}),
        code: classifyQuickTaskValidationError(wholeCheck.error),
        message: wholeCheck.error,
      });
    }
  }

  return { quickTasks, errors, warnings };
}

export async function writeReportIfRequested(reportPath, payload) {
  if (!reportPath) return null;
  const absReport = resolve(reportPath);
  await mkdir(dirname(absReport), { recursive: true });
  await writeFile(absReport, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return absReport;
}

function assertArchiveEntryPresent(entryMap, rawPath, label) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new PackagerError('ERR_MANIFEST_INVALID', `${label} must be a non-empty relative path`);
  }
  const clean = validateArchiveEntryPath(rawPath.trim());
  if (!entryMap.has(clean)) {
    throw new PackagerError('ERR_MANIFEST_INVALID', `${label} references missing archive file: ${clean}`);
  }
  return clean;
}

/**
 * Validate a domain pack manifest and archive entries directly against MIT Base's
 * authoritative `domain-mode-contract.mjs`, `semver-contract.mjs`, and
 * `reserved-symbols.mjs` (Q1–Q3 single source of truth; works identically in
 * MIT Base and offline vendored snapshots with zero external dependencies).
 */
export function validateManifestContractForPackaging({
  manifest,
  entries = [],
  skills = null,
  quickTasks = null,
  strictBudget = false,
} = {}) {
  if (!isPlainObject(manifest)) {
    throw new PackagerError('ERR_MANIFEST_INVALID', 'manifest.json must be a JSON object');
  }
  if (typeof manifest.packId !== 'string' || !PACK_ID_RE.test(manifest.packId)) {
    throw new PackagerError(
      'ERR_MANIFEST_INVALID',
      `Invalid packId "${String(manifest.packId)}": must match ${PACK_ID_RE.source}`,
    );
  }
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
    throw new PackagerError('ERR_MANIFEST_INVALID', 'manifest.name must be a non-empty string');
  }
  if (typeof manifest.version !== 'string' || !parseSemver(manifest.version)) {
    throw new PackagerError('ERR_INVALID_VERSION', `Invalid SemVer pack version "${String(manifest.version)}"`);
  }
  if (
    typeof manifest.compatibleHostContract !== 'string' ||
    !isValidSemverRange(manifest.compatibleHostContract)
  ) {
    throw new PackagerError(
      'ERR_MANIFEST_INVALID',
      `Invalid compatibleHostContract range "${String(manifest.compatibleHostContract)}"`,
    );
  }

  if (manifest.pythonMinor !== undefined && manifest.pythonMinor !== null) {
    if (typeof manifest.pythonMinor !== 'string' || !/^\d+\.\d+$/.test(manifest.pythonMinor.trim())) {
      throw new PackagerError('ERR_MANIFEST_INVALID', `Invalid pythonMinor "${String(manifest.pythonMinor)}"`);
    }
  } else if (manifestRequiresPython(manifest)) {
    throw new PackagerError(
      'ERR_MANIFEST_INVALID',
      'pythonMinor is required when manifest declares a sidecar or a runtime="python" MCP server',
    );
  }

  if (manifest.minAppVersion !== undefined && manifest.minAppVersion !== null) {
    if (typeof manifest.minAppVersion !== 'string' || !parseSemver(manifest.minAppVersion)) {
      throw new PackagerError('ERR_MANIFEST_INVALID', `Invalid minAppVersion "${String(manifest.minAppVersion)}"`);
    }
  }

  if (manifest.domainMode !== undefined && manifest.domainMode !== null) {
    if (
      typeof manifest.domainMode.environmentNote === 'string' &&
      manifest.domainMode.environmentNote.length > MAX_ENVIRONMENT_NOTE_CHARS
    ) {
      throw new PackagerError(
        'ERR_ENV_NOTE_TOO_LONG',
        `domainMode.environmentNote exceeds ${MAX_ENVIRONMENT_NOTE_CHARS} chars`,
      );
    }
    const dmCheck = validateDomainModeConfig(manifest.domainMode);
    if (!dmCheck.ok) {
      throw new PackagerError('ERR_MANIFEST_INVALID', dmCheck.error);
    }
  }

  const entryMap = new Map();
  for (const entry of entries) {
    entryMap.set(entry.path, entry);
  }

  if (manifest.dshPlugin !== undefined && manifest.dshPlugin !== null) {
    if (!isPlainObject(manifest.dshPlugin)) {
      throw new PackagerError('ERR_MANIFEST_INVALID', 'dshPlugin must be an object');
    }
    if (entryMap.size > 0) {
      assertArchiveEntryPresent(entryMap, manifest.dshPlugin.entry, 'dshPlugin.entry');
    }
  }

  if (manifest.sidecar !== undefined && manifest.sidecar !== null) {
    if (!isPlainObject(manifest.sidecar)) {
      throw new PackagerError('ERR_MANIFEST_INVALID', 'sidecar must be an object');
    }
    if (!manifest.sidecar.entry && !manifest.sidecar.module) {
      throw new PackagerError('ERR_MANIFEST_INVALID', 'sidecar must declare either entry or module');
    }
    if (manifest.sidecar.entry && entryMap.size > 0) {
      assertArchiveEntryPresent(entryMap, manifest.sidecar.entry, 'sidecar.entry');
    }
  }

  if (manifest.isolatedPanels !== undefined && manifest.isolatedPanels !== null) {
    if (!Array.isArray(manifest.isolatedPanels)) {
      throw new PackagerError('ERR_MANIFEST_INVALID', 'isolatedPanels must be an array');
    }
    for (const panel of manifest.isolatedPanels) {
      if (!isPlainObject(panel) || typeof panel.id !== 'string' || !panel.id.trim()) {
        throw new PackagerError('ERR_MANIFEST_INVALID', 'Each isolatedPanel requires an id');
      }
      if (panel.entry && entryMap.size > 0) {
        assertArchiveEntryPresent(entryMap, panel.entry, `isolatedPanels[${panel.id}].entry`);
      }
    }
  }

  if (manifest.examples !== undefined && manifest.examples !== null) {
    if (!Array.isArray(manifest.examples)) {
      throw new PackagerError('ERR_MANIFEST_INVALID', 'examples must be an array');
    }
    for (const ex of manifest.examples) {
      if (!isPlainObject(ex) || typeof ex.id !== 'string' || !ex.id.trim()) {
        throw new PackagerError('ERR_MANIFEST_INVALID', 'Each example requires an id');
      }
      if (ex.path && entryMap.size > 0) {
        assertArchiveEntryPresent(entryMap, ex.path, `examples[${ex.id}].path`);
      }
    }
  }

  const declaredDatasetSlots = [];
  if (manifest.dataRequirements !== undefined && manifest.dataRequirements !== null) {
    if (!Array.isArray(manifest.dataRequirements)) {
      throw new PackagerError('ERR_MANIFEST_INVALID', 'dataRequirements must be an array');
    }
    const seenSlots = new Set();
    for (const req of manifest.dataRequirements) {
      if (!isPlainObject(req) || typeof req.id !== 'string' || !req.id.trim()) {
        throw new PackagerError('ERR_MANIFEST_INVALID', 'Each dataRequirement must declare a non-empty id');
      }
      const cleanId = req.id.trim();
      if (seenSlots.has(cleanId)) {
        throw new PackagerError('ERR_MANIFEST_INVALID', `Duplicate dataRequirement id "${cleanId}"`);
      }
      seenSlots.add(cleanId);
      declaredDatasetSlots.push(cleanId);
    }
  }

  if (manifest.workbenchExtensions !== undefined && manifest.workbenchExtensions !== null) {
    if (!isPlainObject(manifest.workbenchExtensions)) {
      throw new PackagerError('ERR_MANIFEST_INVALID', 'workbenchExtensions must be an object');
    }
    if (
      Object.hasOwn(manifest.workbenchExtensions, 'presets') &&
      manifest.workbenchExtensions.presets !== undefined
    ) {
      throw new PackagerError(
        'ERR_MANIFEST_INVALID',
        'workbenchExtensions.presets is removed in hostContractVersion 2.0.0; declare top-level manifest.domainMode instead',
      );
    }
    if (manifest.workbenchExtensions.extensionModule && entryMap.size > 0) {
      assertArchiveEntryPresent(
        entryMap,
        manifest.workbenchExtensions.extensionModule,
        'workbenchExtensions.extensionModule',
      );
    }
  }

  const hasSkillsIndex = manifest.skillsIndex !== undefined && manifest.skillsIndex !== null;
  const hasInlineSkills = manifest.skills !== undefined && manifest.skills !== null;
  if (hasSkillsIndex && hasInlineSkills) {
    throw new PackagerError('ERR_MANIFEST_INVALID', 'manifest cannot declare both skillsIndex and inline skills[]');
  }

  let resolvedSkills = [];
  if (hasSkillsIndex) {
    let rawSkillsPayload = skills;
    if (entryMap.size > 0) {
      const cleanPath = assertArchiveEntryPresent(entryMap, manifest.skillsIndex, 'skillsIndex');
      const idxEntry = entryMap.get(cleanPath);
      rawSkillsPayload = JSON.parse(
        Buffer.isBuffer(idxEntry.content) ? idxEntry.content.toString('utf8') : String(idxEntry.content ?? ''),
      );
    }
    if (rawSkillsPayload !== undefined && rawSkillsPayload !== null) {
      const idxCheck = validateDomainPackSkillsIndex(rawSkillsPayload, { declaredDatasetSlots });
      if (!idxCheck.ok) {
        throw new PackagerError('ERR_MANIFEST_INVALID', idxCheck.error);
      }
      resolvedSkills = idxCheck.skills;
    }
  } else if (hasInlineSkills) {
    const idxCheck = validateDomainPackSkillsIndex(manifest.skills, { declaredDatasetSlots });
    if (!idxCheck.ok) {
      throw new PackagerError('ERR_MANIFEST_INVALID', idxCheck.error);
    }
    resolvedSkills = idxCheck.skills;
  } else if (Array.isArray(skills)) {
    const idxCheck = validateDomainPackSkillsIndex(skills, { declaredDatasetSlots });
    if (!idxCheck.ok) {
      throw new PackagerError('ERR_MANIFEST_INVALID', idxCheck.error);
    }
    resolvedSkills = idxCheck.skills;
  }

  if (entryMap.size > 0 && resolvedSkills.length > 0) {
    for (const skill of resolvedSkills) {
      const cleanPath = assertArchiveEntryPresent(entryMap, skill.path, `skills[${skill.name}].path`);
      const skillEntry = entryMap.get(cleanPath);
      const mdText = Buffer.isBuffer(skillEntry.content)
        ? skillEntry.content.toString('utf8')
        : String(skillEntry.content ?? '');
      const mdCheck = validateSkillFrontmatterConsistency(skill, mdText);
      if (!mdCheck.ok) {
        throw new PackagerError('ERR_MANIFEST_INVALID', mdCheck.error);
      }
    }
  }

  const hasQuickTasksIndex = manifest.quickTasksIndex !== undefined && manifest.quickTasksIndex !== null;
  const hasInlineQuickTasks = manifest.quickTasks !== undefined && manifest.quickTasks !== null;
  if (hasQuickTasksIndex && hasInlineQuickTasks) {
    throw new PackagerError(
      'ERR_MANIFEST_INVALID',
      'manifest cannot declare both quickTasksIndex and inline quickTasks[]',
    );
  }

  const declaredSkillNames = resolvedSkills.map((s) => s.name);
  if (hasQuickTasksIndex) {
    let rawQtPayload = quickTasks;
    if (entryMap.size > 0) {
      const cleanPath = assertArchiveEntryPresent(entryMap, manifest.quickTasksIndex, 'quickTasksIndex');
      const qtEntry = entryMap.get(cleanPath);
      rawQtPayload = JSON.parse(
        Buffer.isBuffer(qtEntry.content) ? qtEntry.content.toString('utf8') : String(qtEntry.content ?? ''),
      );
    }
    if (rawQtPayload !== undefined && rawQtPayload !== null) {
      const qtCheck = validateDomainPackQuickTasksIndex(rawQtPayload, {
        declaredSkillNames,
        declaredDatasetSlots,
      });
      if (!qtCheck.ok) {
        throw new PackagerError(classifyQuickTaskValidationError(qtCheck.error), qtCheck.error);
      }
    }
  } else if (hasInlineQuickTasks) {
    const qtCheck = validateDomainPackQuickTasksIndex(manifest.quickTasks, {
      declaredSkillNames,
      declaredDatasetSlots,
    });
    if (!qtCheck.ok) {
      throw new PackagerError(classifyQuickTaskValidationError(qtCheck.error), qtCheck.error);
    }
  }

  const warnings = [];
  let totalDeclaredMcpTools = 0;
  let readOnlyMcpToolCount = 0;
  if (manifest.mcpServers !== undefined && manifest.mcpServers !== null) {
    const mcpCheck = validateDomainPackMcpServers(manifest.mcpServers);
    if (!mcpCheck.ok) {
      const errCode = /exceeds\s+64\s+characters/i.test(mcpCheck.error)
        ? 'ERR_MCP_PUBLIC_NAME_TOO_LONG'
        : 'ERR_MANIFEST_INVALID';
      throw new PackagerError(errCode, mcpCheck.error);
    }
    totalDeclaredMcpTools = mcpCheck.totalDeclaredTools;
    readOnlyMcpToolCount = mcpCheck.readOnlyToolCount;
    warnings.push(...mcpCheck.warnings);
    if (entryMap.size > 0) {
      for (const srv of mcpCheck.mcpServers) {
        if (srv.transport === 'stdio' && srv.entry) {
          assertArchiveEntryPresent(entryMap, srv.entry, `mcpServers[${srv.serverName}].entry`);
        }
      }
    }
    if (strictBudget === true) {
      const budgetWarn = mcpCheck.warnings.find((w) => w.code === 'mcp_tool_budget_exceeded');
      if (budgetWarn) {
        throw new PackagerError('ERR_MCP_TOOL_BUDGET', budgetWarn.message, {
          errors: [{ code: 'ERR_MCP_TOOL_BUDGET', message: budgetWarn.message }],
          warnings: mcpCheck.warnings,
        });
      }
    }
  }

  if (manifest.optionalCredentials !== undefined && manifest.optionalCredentials !== null) {
    const credCheck = validateDomainPackOptionalCredentials(
      manifest.optionalCredentials,
      'manifest.optionalCredentials',
    );
    if (!credCheck.ok) {
      throw new PackagerError('ERR_MANIFEST_INVALID', credCheck.error);
    }
  }

  const collisions = detectBaseSymbolCollisions({
    manifest,
    skills: resolvedSkills,
  });
  if (!collisions.ok) {
    const first = collisions.collisions[0];
    throw new PackagerError(
      'ERR_RESERVED_SYMBOL_COLLISION',
      `Pack declares reserved MIT Base symbol (${first.kind}: "${first.symbol}")`,
      { errors: collisions.collisions, warnings },
    );
  }

  return {
    ok: true,
    resolvedSkills,
    totalDeclaredMcpTools,
    readOnlyMcpToolCount,
    warnings,
  };
}

/**
 * Assemble deterministic archive entries (`manifest.json`, optional indexes,
 * `integrity.sha256`), verify admission contract via vendored MIT Base
 * `domain-mode-contract.mjs` & `semver-contract.mjs`, and write the `.phytorypack`
 * + optional report.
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
  strictBudget = false,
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
  let effectiveQuickTasks = quickTasksIndex?.quickTasks ?? null;
  if (!effectiveQuickTasks) {
    const qtEntry = nonIntegrity.find((e) => e.path === 'indexes/quick-tasks.json');
    if (qtEntry) {
      const parsedQt = JSON.parse(qtEntry.content.toString('utf8'));
      if (Array.isArray(parsedQt?.quickTasks)) effectiveQuickTasks = parsedQt.quickTasks;
    }
  }

  let contractWarnings = [];
  if (effectiveManifest) {
    const contractCheck = validateManifestContractForPackaging({
      manifest: effectiveManifest,
      entries: nonIntegrity,
      skills: effectiveSkills,
      quickTasks: effectiveQuickTasks,
      strictBudget,
    });
    contractWarnings = contractCheck.warnings;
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
  const report = typeof buildReport === 'function'
    ? buildReport({ archiveMeta, finalEntries, manifest: effectiveManifest, warnings: contractWarnings })
    : null;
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
    warnings: contractWarnings,
    reportPath: resolvedReportPath,
    report,
  };
}

/**
 * High-level builder for Domain Packs supporting BOTH:
 *   - Single `packDir` layout (`pack/skills/*`, `pack/quick-tasks.json`, `pack/panel/**`)
 *   - Declarative multi-source `skillSources[]` & `quickTaskSources[]` layout (Q4=A)
 *     with per-source group metadata, exclusion filters, additive group-level
 *     `redactionGate: true`, and cross-source `ERR_DUPLICATE_SKILL` detection.
 */
export async function buildStandardDomainPack({
  packId,
  compatibleHostContract = '^2.0.0',
  version = '1.0.0',
  packDir = null,
  panelDir = undefined,
  skillSources = null,
  quickTaskSources = null,
  excludedSkills = [],
  excludedSkillReasons = {},
  requireSkillDirNameMatch = true,
  mcpDir = null,
  mcpFiles = null,
  mcpEntry = null,
  includeSdkMcpRuntime = 'auto',
  outDir = null,
  reportPath = null,
  skillGroupMap = {},
  defaultSkillGroup = { group: 'core', groupLabel: 'Core' },
  skillRequiredDatasetSlots = null,
  declaredDatasetSlots = [],
  requiredPanelFiles = [{ path: 'panel/index.html', code: 'ERR_PANEL_ENTRY_MISSING', message: 'Missing required isolated panel entry: panel/index.html' }],
  bundlePanelClientBridge = 'auto',
  preserveFalseRedactionGate = false,
  resolveRedactionGate = null,
  skipInvalid = false,
  strictBudget = false,
  initialDiagnostics = null,
  buildManifest,
  buildReport = null,
  buildFailReport = null,
  checkSyntax = true,
  nodeBin = process.execPath,
} = {}) {
  const absPackDir = packDir ? resolve(packDir) : null;
  if (absPackDir && !existsSync(absPackDir)) {
    throw new PackagerError('ERR_PACK_DIR_MISSING', `Pack source directory does not exist: ${absPackDir}`);
  }
  if (!absPackDir && !Array.isArray(skillSources)) {
    throw new PackagerError('ERR_PACK_DIR_MISSING', 'Either packDir or skillSources[] must be provided');
  }

  const cleanVersion = typeof version === 'string' ? version.trim() : '';
  if (!parseSemver(cleanVersion)) {
    throw new PackagerError('ERR_INVALID_VERSION', `Invalid SemVer pack version "${String(version)}"`);
  }
  if (!isValidSemverRange(compatibleHostContract)) {
    throw new PackagerError(
      'ERR_MANIFEST_INVALID',
      `Invalid compatibleHostContract range "${String(compatibleHostContract)}"`,
    );
  }

  const diagnostics = {
    errors: [...(initialDiagnostics?.errors || [])],
    warnings: [...(initialDiagnostics?.warnings || [])],
    ...(skipInvalid || initialDiagnostics?.skipped ? { skipped: [...(initialDiagnostics?.skipped || [])] } : {}),
  };
  const recordSkippableError = (diag) => {
    diagnostics.errors.push(diag);
    if (skipInvalid && Array.isArray(diagnostics.skipped)) {
      diagnostics.skipped.push(diag);
    }
  };

  const counters = {
    rawSkillsDiscovered: 0,
    duplicateSkills: 0,
    invalidSkills: 0,
    invalidQuickTasks: 0,
    danglingQuickTaskRefs: 0,
    symlinksDetected: 0,
    nativeBinariesDetected: 0,
    utf8NonAsciiSkillFiles: 0,
  };
  const strippedJunk = [];
  const excludedSkillsLog = [];
  const archiveEntries = [];
  const panelArchiveEntries = [];

  const effectiveSkillSources = Array.isArray(skillSources)
    ? skillSources
    : [
        {
          dir: join(absPackDir, 'skills'),
          requireDirNameMatch: requireSkillDirNameMatch,
          allowEmpty: false,
        },
      ];
  const effectiveQuickTaskSources = Array.isArray(quickTaskSources)
    ? quickTaskSources
    : absPackDir
      ? [{ path: join(absPackDir, 'quick-tasks.json') }]
      : [];
  const effectivePanelDir = panelDir !== undefined ? panelDir : absPackDir ? join(absPackDir, 'panel') : null;

  const topExcludedSkillSet = new Set(Array.isArray(excludedSkills) ? excludedSkills : []);
  const redactionGatedGroups = new Set();
  for (const src of effectiveSkillSources) {
    if (src?.redactionGate === true && typeof src.group === 'string' && src.group.trim()) {
      redactionGatedGroups.add(src.group.trim());
    }
  }
  for (const qSrc of effectiveQuickTaskSources) {
    if (qSrc?.redactionGate === true && typeof qSrc.group === 'string' && qSrc.group.trim()) {
      redactionGatedGroups.add(qSrc.group.trim());
    }
  }

  // Stage 1: Skills across all `skillSources[]` (single `packDir` is the 1-source default)
  const seenSkills = new Map();
  const packagedSkills = [];
  const sourceReports = [];
  const sourceReportByGroup = new Map();

  for (const src of effectiveSkillSources) {
    if (src.group !== undefined && src.group !== null && !DOMAIN_SUBDOMAIN_GROUP_RE.test(String(src.group))) {
      throw new PackagerError('ERR_INVALID_SUBDOMAIN', `Invalid subdomain group slug: "${String(src.group)}"`);
    }
    const sourceReport = {
      id: src.id ?? null,
      group: src.group ?? null,
      groupLabel: src.groupLabel ?? null,
      rawSkillCount: 0,
      packagedSkillCount: 0,
      quickTaskCount: 0,
    };
    sourceReports.push(sourceReport);
    if (src.group) {
      sourceReportByGroup.set(src.group, sourceReport);
    }

    if (src.sourceRootDir) {
      if (!existsSync(src.sourceRootDir)) {
        recordSkippableError({
          ...(src.meta || {}),
          code: src.missingCode || 'ERR_MISSING_SOURCE_DIR',
          message: src.missingMessage || `Configured source directory not found: ${src.sourceRootDir}`,
        });
        continue;
      }
      const rootLst = await lstat(src.sourceRootDir);
      if (rootLst.isSymbolicLink() || !rootLst.isDirectory()) {
        if (rootLst.isSymbolicLink()) counters.symlinksDetected += 1;
        recordSkippableError({
          ...(src.meta || {}),
          code: rootLst.isSymbolicLink() ? 'ERR_SYMLINK' : (src.notDirCode || 'ERR_SOURCE_NOT_DIR'),
          message: `Source entry must be a regular directory: ${src.sourceRootDir}`,
        });
        continue;
      }
    }

    const skillsRoot = resolve(src.dir);
    if (!existsSync(skillsRoot)) {
      if (src.allowEmpty !== true) {
        recordSkippableError({
          ...(src.meta || {}),
          code: src.missingCode || 'ERR_SKILLS_MISSING',
          message: `Missing skills directory: ${skillsRoot}`,
        });
      }
      continue;
    }

    const sourceExcludeSet = new Set([
      ...topExcludedSkillSet,
      ...(Array.isArray(src.exclude) || src.exclude instanceof Set ? src.exclude : []),
    ]);
    const mustMatchDirName = src.requireDirNameMatch !== undefined
      ? Boolean(src.requireDirNameMatch)
      : Boolean(requireSkillDirNameMatch);
    const sourceSkillRecords = [];

    const skillDirNames = (await readdir(skillsRoot)).sort(comparePosixCodePoint);
    for (const dirName of skillDirNames) {
      if (DEFAULT_STRIPPED_FILE_NAMES.has(dirName)) {
        strippedJunk.push({
          ...(src.meta || {}),
          relativePath: `skills/${dirName}`,
          reason: 'OS/editor junk file stripped during packaging',
        });
        continue;
      }
      if (DEFAULT_STRIPPED_DIR_NAMES.has(dirName) || dirName.startsWith('.')) continue;

      const skillDirPath = join(skillsRoot, dirName);
      const dirLst = await lstat(skillDirPath);
      if (dirLst.isSymbolicLink()) {
        counters.symlinksDetected += 1;
        counters.invalidSkills += 1;
        recordSkippableError({
          ...(src.meta || {}),
          code: 'ERR_SYMLINK',
          sourceDir: dirName,
          message: `Skill directory is a symlink: skills/${dirName}`,
        });
        continue;
      }
      if (!dirLst.isDirectory()) continue;

      sourceReport.rawSkillCount += 1;
      counters.rawSkillsDiscovered += 1;

      const skillMdPath = join(skillDirPath, 'SKILL.md');
      if (!existsSync(skillMdPath)) {
        counters.invalidSkills += 1;
        recordSkippableError({
          ...(src.meta || {}),
          code: 'ERR_MISSING_SKILL_MD',
          sourceDir: dirName,
          message: `Missing SKILL.md in skills/${dirName}`,
        });
        continue;
      }
      const skillMdLst = await lstat(skillMdPath);
      if (skillMdLst.isSymbolicLink() || !skillMdLst.isFile()) {
        if (skillMdLst.isSymbolicLink()) counters.symlinksDetected += 1;
        counters.invalidSkills += 1;
        recordSkippableError({
          ...(src.meta || {}),
          code: skillMdLst.isSymbolicLink() ? 'ERR_SYMLINK' : 'ERR_INVALID_SKILL_MD',
          sourceDir: dirName,
          message: `SKILL.md must be a regular file: skills/${dirName}/SKILL.md`,
        });
        continue;
      }

      const rawSkillMd = await readFile(skillMdPath, 'utf8');
      const parsed = parseMarkdownFrontmatter(rawSkillMd);
      if (!parsed.ok) {
        counters.invalidSkills += 1;
        recordSkippableError({
          ...(src.meta || {}),
          code: 'ERR_INVALID_FRONTMATTER',
          sourceDir: dirName,
          message: `Invalid YAML frontmatter in skills/${dirName}/SKILL.md (line ${parsed.error?.line ?? 1}): ${parsed.error?.message}`,
        });
        continue;
      }

      const rawName = typeof parsed.frontmatter?.name === 'string' ? parsed.frontmatter.name.trim() : '';
      if (rawName && sourceExcludeSet.has(rawName)) {
        excludedSkillsLog.push({
          name: rawName,
          ...(src.meta || {}),
          sourceDir: dirName,
          reason:
            (src.excludeReasons && src.excludeReasons[rawName]) ||
            excludedSkillReasons[rawName] ||
            'Excluded by explicit exclusion list',
        });
        continue;
      }

      const contextLabel = src.id ? `${src.id}/skills/${dirName}/SKILL.md` : `skills/${dirName}/SKILL.md`;
      const fmCheck = validateSkillFrontmatter(parsed.frontmatter, contextLabel);
      if (!fmCheck.ok) {
        counters.invalidSkills += 1;
        recordSkippableError({
          ...(src.meta || {}),
          code: fmCheck.code,
          sourceDir: dirName,
          message: fmCheck.error,
        });
        continue;
      }
      if (mustMatchDirName && fmCheck.name !== dirName) {
        counters.invalidSkills += 1;
        recordSkippableError({
          ...(src.meta || {}),
          code: 'ERR_SKILL_DIR_MISMATCH',
          sourceDir: dirName,
          message: `Skill directory "${dirName}" does not match frontmatter name "${fmCheck.name}"`,
        });
        continue;
      }
      if (seenSkills.has(fmCheck.name)) {
        const prev = seenSkills.get(fmCheck.name);
        counters.duplicateSkills += 1;
        counters.invalidSkills += 1;
        recordSkippableError({
          ...(src.meta || {}),
          code: 'ERR_DUPLICATE_SKILL',
          skill: fmCheck.name,
          sourceDir: dirName,
          firstSeen: prev,
          message: `Duplicate skill name "${fmCheck.name}" (first seen in ${prev.sourceId ? `${prev.sourceId}/` : ''}skills/${prev.sourceDir})`,
        });
        continue;
      }

      const strippedForSkill = [];
      const collected = await collectSkillDirectoryFiles({
        skillDirPath,
        skillName: fmCheck.name,
        strippedJunk: strippedForSkill,
        meta: src.meta ? { ...src.meta, skill: fmCheck.name } : null,
      });
      if (collected.errors.length > 0) {
        counters.invalidSkills += 1;
        for (const err of collected.errors) {
          if (err.code === 'ERR_SYMLINK') counters.symlinksDetected += 1;
          if (err.code === 'ERR_NATIVE_BINARY') counters.nativeBinariesDetected += 1;
          recordSkippableError(err);
        }
        continue;
      }

      strippedJunk.push(...strippedForSkill);
      seenSkills.set(fmCheck.name, { sourceId: src.id ?? null, sourceDir: dirName, group: src.group ?? null });

      for (const f of collected.files) {
        if (/[^\x00-\x7f]/.test(f.path)) {
          counters.utf8NonAsciiSkillFiles += 1;
        }
      }

      const groupInfo = src.group
        ? { group: src.group, groupLabel: src.groupLabel || src.group }
        : (skillGroupMap[fmCheck.name] || defaultSkillGroup);
      const customTitleZh = typeof src.resolveTitleZh === 'function'
        ? src.resolveTitleZh(fmCheck.name, parsed.body, src)
        : undefined;
      const titleZh = customTitleZh || extractHeadingTitle(parsed.body);
      const reqSlotResolver = src.requiredDatasetSlots !== undefined ? src.requiredDatasetSlots : skillRequiredDatasetSlots;
      const reqSlots = typeof reqSlotResolver === 'function'
        ? reqSlotResolver(fmCheck.name)
        : Array.isArray(reqSlotResolver)
          ? reqSlotResolver
          : null;

      sourceSkillRecords.push({
        entry: {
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
        },
        files: collected.files,
      });
    }

    sourceSkillRecords.sort((a, b) => comparePosixCodePoint(a.entry.name, b.entry.name));
    for (const rec of sourceSkillRecords) {
      packagedSkills.push(rec.entry);
      for (const f of rec.files) {
        archiveEntries.push({ path: f.path, content: f.content, mode: f.mode });
      }
    }
    sourceReport.packagedSkillCount = sourceSkillRecords.length;
  }

  // Stage 2: Offline isolated panel (`panelDir` or `pack/panel/**`)
  const fatalErrors = [];
  if (effectivePanelDir) {
    const collectedPanel = await collectPanelAssets({
      panelDirPath: resolve(effectivePanelDir),
      strippedJunk,
      requiredFiles: requiredPanelFiles,
      bundlePanelClientBridge,
      checkSyntax,
      nodeBin,
    });
    if (collectedPanel.errors.length > 0) {
      for (const err of collectedPanel.errors) {
        if (err.code === 'ERR_SYMLINK') counters.symlinksDetected += 1;
        if (err.code === 'ERR_NATIVE_BINARY') counters.nativeBinariesDetected += 1;
        diagnostics.errors.push(err);
        fatalErrors.push(err);
      }
    } else {
      for (const f of collectedPanel.files) {
        const entry = { path: f.path, content: f.content, mode: f.mode };
        panelArchiveEntries.push(entry);
        archiveEntries.push(entry);
      }
    }
  }

  // Stage 3: Quick tasks across `quickTaskSources[]` (single `pack/quick-tasks.json` is the 1-source default)
  const seenSkillNameSet = new Set(seenSkills.keys());
  const seenQuickTaskIds = new Set();
  const packagedQuickTasks = [];

  for (const qSrc of effectiveQuickTaskSources) {
    if (Array.isArray(qSrc.preErrors)) {
      for (const preErr of qSrc.preErrors) {
        counters.invalidQuickTasks += 1;
        recordSkippableError(preErr);
      }
    }
    if (Array.isArray(qSrc.preWarnings)) {
      diagnostics.warnings.push(...qSrc.preWarnings);
    }

    let rawList = null;
    if (Array.isArray(qSrc.quickTasks)) {
      rawList = qSrc.quickTasks;
    } else if (typeof qSrc.path === 'string') {
      const quickTasksPath = resolve(qSrc.path);
      if (!existsSync(quickTasksPath)) {
        if (qSrc.optional !== true) {
          counters.invalidQuickTasks += 1;
          recordSkippableError({
            ...(qSrc.meta || {}),
            code: 'ERR_QUICK_TASKS_MISSING',
            message: `Missing quick-tasks.json: ${quickTasksPath}`,
          });
        }
        continue;
      }
      try {
        const parsedQt = JSON.parse(await readFile(quickTasksPath, 'utf8'));
        rawList = Array.isArray(parsedQt) ? parsedQt : parsedQt?.quickTasks;
      } catch (err) {
        counters.invalidQuickTasks += 1;
        recordSkippableError({
          ...(qSrc.meta || {}),
          code: 'ERR_QUICK_TASKS_INVALID',
          message: `Failed to parse quick-tasks.json: ${err.message}`,
        });
        continue;
      }
    } else {
      continue;
    }

    const qtRes = validateAndNormalizeQuickTasks(rawList, {
      packagedSkillNames: seenSkillNameSet,
      declaredDatasetSlots,
      preserveFalseRedactionGate,
      resolveRedactionGate: qSrc.resolveRedactionGate ?? resolveRedactionGate,
      redactionGatedGroups,
      forceRedactionGate: qSrc.redactionGate === true,
      defaultGroup: qSrc.group ?? null,
      defaultGroupLabel: qSrc.groupLabel ?? null,
      deduplicateConditionalSkills: qSrc.deduplicateConditionalSkills === true,
      seenIds: seenQuickTaskIds,
      meta: qSrc.meta ?? null,
    });
    for (const qt of qtRes.quickTasks) {
      packagedQuickTasks.push(qt);
      const reportTarget = sourceReportByGroup.get(qt.group);
      if (reportTarget) reportTarget.quickTaskCount += 1;
    }
    diagnostics.warnings.push(...qtRes.warnings);
    for (const err of qtRes.errors) {
      counters.invalidQuickTasks += 1;
      if (err.code === 'ERR_DANGLING_QUICK_TASK_REF') {
        counters.danglingQuickTaskRefs += 1;
      }
      recordSkippableError(err);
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
      for (const err of mcpRes.errors) {
        diagnostics.errors.push(err);
        fatalErrors.push(err);
      }
    } else {
      archiveEntries.push(...mcpRes.files);
    }
  }

  const shouldFailClosed = fatalErrors.length > 0 || (!skipInvalid && diagnostics.errors.length > 0);
  if (shouldFailClosed) {
    const defaultFailReport = {
      schemaVersion: 1,
      status: 'failed',
      packId,
      version: cleanVersion,
      compatibleHostContract,
      builtAt: new Date().toISOString(),
      archive: null,
      diagnostics,
    };
    const failReport = typeof buildFailReport === 'function'
      ? buildFailReport({
          version: cleanVersion,
          counters,
          sourceReports,
          excludedSkills: excludedSkillsLog,
          strippedJunk,
          diagnostics,
        })
      : defaultFailReport;
    await writeReportIfRequested(reportPath, failReport);
    const first = fatalErrors[0] || diagnostics.errors[0];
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
    counters,
    sourceReports,
    excludedSkills: excludedSkillsLog,
    strippedJunk,
  });

  const archiveFilename = `${manifest.packId}-${cleanVersion}.phytorypack`;
  const defaultBuildReport = ({ archiveMeta, warnings: contractWarnings = [] }) => {
    const mergedWarnings = [...diagnostics.warnings];
    for (const w of contractWarnings) {
      if (!mergedWarnings.some((existing) => existing.code === w.code && existing.message === w.message)) {
        mergedWarnings.push(w);
      }
    }
    return {
      schemaVersion: 1,
      status: skipInvalid && diagnostics.errors.length > 0 ? 'ok_with_skipped' : 'ok',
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
      diagnostics: {
        ...diagnostics,
        warnings: mergedWarnings,
      },
    };
  };

  try {
    return await assembleDeterministicPack({
      entries: archiveEntries,
      manifest,
      skillsIndex,
      quickTasksIndex,
      outDir,
      archiveFilename,
      reportPath,
      strictBudget,
      buildReport: ({ archiveMeta, finalEntries, warnings: contractWarnings = [] }) => {
        for (const w of contractWarnings) {
          if (!diagnostics.warnings.some((existing) => existing.code === w.code && existing.message === w.message)) {
            diagnostics.warnings.push(w);
          }
        }
        return typeof buildReport === 'function'
          ? buildReport({
              archiveMeta,
              finalEntries,
              manifest,
              packagedSkills,
              packagedQuickTasks,
              panelArchiveEntries,
              sourceReports,
              counters,
              excludedSkills: excludedSkillsLog,
              strippedJunk,
              diagnostics,
              warnings: contractWarnings,
            })
          : defaultBuildReport({ archiveMeta, warnings: contractWarnings });
      },
    });
  } catch (err) {
    if (reportPath && err instanceof PackagerError) {
      const failDiagnostics = {
        ...diagnostics,
        errors: [...diagnostics.errors, { code: err.code, message: err.message }],
        warnings: [...diagnostics.warnings, ...(err.diagnostics?.warnings || [])],
      };
      const failReport = typeof buildFailReport === 'function'
        ? buildFailReport({
            version: cleanVersion,
            counters,
            sourceReports,
            excludedSkills: excludedSkillsLog,
            strippedJunk,
            diagnostics: failDiagnostics,
          })
        : {
            schemaVersion: 1,
            status: 'failed',
            packId: manifest?.packId || packId,
            version: cleanVersion,
            compatibleHostContract,
            builtAt: new Date().toISOString(),
            archive: null,
            diagnostics: failDiagnostics,
          };
      await writeReportIfRequested(reportPath, failReport);
    }
    throw err;
  }
}

/**
 * Package an already laid-out `.phytorypack` source directory (such as MIT Base's
 * `fixtures/smoke-fixture-pack/`) with full hygiene, panel, skill, MCP-import,
 * host-contract admission, and deterministic ZIP assembly.
 */
export async function packageExistingPackDirectory({
  sourceDir,
  outputPath,
  includeSdkMcpRuntime = 'auto',
  bundlePanelClientBridge = 'auto',
  checkSyntax = true,
  strictBudget = false,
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

  const filteredFiles = collected.files.filter(
    (f) =>
      !(
        f.path === `mcp/${SDK_MCP_STDIO_RUNTIME_FILENAME}` &&
        includeSdkMcpRuntime !== false &&
        isSdkMcpRuntimeDevStub(f.content)
      ),
  );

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
    const collectedPaths = new Set(filteredFiles.map((f) => f.path));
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
  for (const f of filteredFiles) {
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
  const mcpEntries = filteredFiles.filter((f) => f.path.startsWith('mcp/'));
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
    ...filteredFiles.map((f) => ({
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
    strictBudget,
  });
}
