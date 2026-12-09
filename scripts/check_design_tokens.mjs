#!/usr/bin/env node
/**
 * Deterministic Design-System Guardrail (.stitch/DESIGN.md).
 *
 * Enforces mechanical rules from `.stitch/DESIGN.md` across Phytory base UI sources:
 *   1. design-sub-10px-font        - No arbitrary Tailwind font sizes below 10px (e.g. text-[9px], text-[9.5px])
 *   2. design-forbidden-purple-neon - No purple, indigo, violet, fuchsia, or neon hex accents in UI surfaces
 *   3. design-transition-allowlist - Raw CSS `transition:` / `transition-property:` declarations stay within
 *                                    approved visual properties (no `all`, `color`, or layout-thrashing properties)
 *   4. design-reduced-motion-guard - Base stylesheets (`workbench.css`, `workbench/dsh/client-src/client.css`) retain
 *                                    `prefers-reduced-motion: reduce` protection
 *   5. design-edge-svg-fill-none   - Canvas edge `<path>` elements (`workbench/src/canvas/*Edge*.tsx`) declare
 *                                    an explicit `fill` attribute (e.g. `fill="none"`) to prevent SVG black fills
 *   6. design-runtime-chrome-css   - Critical runtime Shadow DOM classes (`wb-tooltip`, `wb-wire-motion-path`)
 *                                    referenced in components have matching selectors in `workbench.css`
 *   7. design-shadow-vendor-layer  - `workbench/src/main.tsx` composes `@xyflow/react/dist/style.css` with
 *                                    `workbench.css` via `composeShadowStylesheet(` so vendor CSS stays layered
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const DESIGN_TARGET_PATHS = Object.freeze({
  workbenchSrcDir: 'workbench/src',
  desktopShellDir: 'apps/desktop/shell',
  dshClientCssFile: 'workbench/dsh/client-src/client.css',
});

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git', '__pycache__']);
const UI_EXTENSIONS = new Set(['.css', '.ts', '.tsx', '.html', '.js', '.mjs']);

const SUB_10PX_FONT_RE = /\btext-\[([0-9]+(?:\.[0-9]+)?)px\]/g;

// Known purple / indigo / violet / fuchsia / magenta / neon hex literals banned by .stitch/DESIGN.md §2 & §7.
const FORBIDDEN_HEX_RE =
  /#(?:7c3aed|8b5cf6|a855f7|9333ea|6d28d9|5b21b6|4c1d95|c084fc|d8b4fe|a78bfa|c4b5fd|e879f9|d946ef|c026d3|a21caf|6366f1|4f46e5|4338ca|3730a3|818cf8|a5b4fc|5b4ce2|4d3ed1|eeebf2|efedf5|f5f3ff|e9d5ff|ddd6fe|ff00ff|00ff00|00ffff|39ff14)\b/gi;

const ALLOWED_TRANSITION_PROPS = new Set([
  'none',
  'transform',
  'opacity',
  'background-color',
  'background',
  'border-color',
  'box-shadow',
  'fill',
  'stroke',
]);

// Match raw CSS `transition:` or `transition-property:` declarations (not JS keys or `transition-duration`).
const RAW_TRANSITION_RE = /(?:^|[;{\s])(transition(?:-property)?)\s*:\s*([^;}{]+?)(?=[;}]|$)/gi;

const CANVAS_EDGE_FILE_RE = /^workbench\/src\/canvas\/(?:.+\/)?[^/]*Edge[^/]*\.tsx$/;

const RUNTIME_CHROME_CSS_CONTRACTS = Object.freeze([
  {
    componentFile: 'workbench/src/FeedbackLayer.tsx',
    className: 'wb-tooltip',
    stylesheetFile: 'workbench/src/styles/workbench.css',
  },
  {
    componentFile: 'workbench/src/canvas/ThoughtEdgeView.tsx',
    className: 'wb-wire-motion-path',
    stylesheetFile: 'workbench/src/styles/workbench.css',
  },
]);

function toPosix(relPath) {
  return relPath.split('\\').join('/');
}

function trimSnippet(line) {
  const trimmed = line.trim();
  return trimmed.length > 200 ? `${trimmed.slice(0, 197)}...` : trimmed;
}

function shouldSkipFile(relPosix) {
  const ext = extname(relPosix).toLowerCase();
  if (!UI_EXTENSIONS.has(ext)) return true;
  if (relPosix.endsWith('.test.ts') || relPosix.endsWith('.test.tsx') || relPosix.endsWith('.test.mjs')) {
    return true;
  }
  // Ignore compiled minified Tailwind bundle for desktop shell (source is workbench/src/styles/shell-tailwind.css).
  if (relPosix === 'apps/desktop/shell/shell.css') return true;
  return false;
}

function collectFiles(root, targetRel, outFiles) {
  const abs = resolve(root, targetRel);
  if (!existsSync(abs)) return;
  const st = statSync(abs);
  if (st.isFile()) {
    const rel = toPosix(relative(root, abs));
    if (!shouldSkipFile(rel)) outFiles.add(abs);
    return;
  }
  if (!st.isDirectory()) return;
  const stack = [abs];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) stack.push(join(current, entry.name));
      } else if (entry.isFile()) {
        const full = join(current, entry.name);
        const rel = toPosix(relative(root, full));
        if (!shouldSkipFile(rel)) outFiles.add(full);
      }
    }
  }
}

export function extractTransitionProperties(value) {
  const props = [];
  // Strip cubic-bezier(...) or steps(...) so internal commas don't split segments.
  const cleaned = value.replace(/\([^)]*\)/g, '').replace(/!important/gi, '').trim();
  if (!cleaned) return props;
  for (const part of cleaned.split(',')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const first = tokens[0].toLowerCase();
    // Skip pure timing values (e.g. `150ms ease`) which shouldn't happen in valid transition lists without property.
    if (/^[0-9.]+m?s$/.test(first)) continue;
    props.push(first);
  }
  return props;
}

function lineNumberAt(raw, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (raw.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function isCommentedOffset(raw, index) {
  const prevNewline = raw.lastIndexOf('\n', index);
  const linePrefix = raw.slice(prevNewline + 1, index);
  if (/(?:^|[^:])\/\//.test(linePrefix)) return true;
  const lastBlockOpen = raw.lastIndexOf('/*', index);
  const lastBlockClose = raw.lastIndexOf('*/', index);
  return lastBlockOpen !== -1 && lastBlockOpen > lastBlockClose;
}

function scanEdgeSvgPaths(relFile, raw, lines, violations) {
  const pathRe = /<path(?=[\s/>])/g;
  let match;
  while ((match = pathRe.exec(raw)) !== null) {
    const startIndex = match.index;
    if (isCommentedOffset(raw, startIndex)) continue;

    const stack = [];
    let topLevel = '';
    let valueStart = -1;
    let endIndex = -1;

    for (let i = startIndex + 5; i < raw.length; i += 1) {
      const ch = raw[i];
      const top = stack[stack.length - 1];

      if (top === '"' || top === "'") {
        if (ch === '\\') {
          i += 1;
        } else if (ch === top) {
          stack.pop();
          if (stack.length === 0) {
            const inner = raw.slice(valueStart, i).trim();
            topLevel += inner.length > 0 ? `X${ch}` : ch;
          }
        }
        continue;
      }

      if (top === '`') {
        if (ch === '\\') {
          i += 1;
        } else if (ch === '`') {
          stack.pop();
        } else if (ch === '$' && raw[i + 1] === '{') {
          stack.push('{');
          i += 1;
        }
        continue;
      }

      if (top === '{') {
        if (ch === '"' || ch === "'" || ch === '`') {
          stack.push(ch);
        } else if (ch === '{') {
          stack.push('{');
        } else if (ch === '}') {
          stack.pop();
          if (stack.length === 0) {
            const inner = raw.slice(valueStart, i).trim();
            const isEmptyLiteral = /^['"`]\s*['"`]$/.test(inner);
            topLevel += inner.length > 0 && !isEmptyLiteral ? 'X}' : '}';
          }
        }
        continue;
      }

      if (ch === '>') {
        endIndex = i;
        break;
      }

      if (ch === '"' || ch === "'" || ch === '{') {
        topLevel += ch;
        stack.push(ch);
        valueStart = i + 1;
        continue;
      }

      topLevel += ch;
    }

    if (endIndex === -1) continue;

    const startLine = lineNumberAt(raw, startIndex);
    const endLine = lineNumberAt(raw, endIndex);
    if (lines.slice(startLine - 1, endLine).some((line) => line.includes('design-token-ignore'))) {
      continue;
    }

    const hasExplicitFill = /(?:^|\s)fill\s*=\s*(?:"X"|'X'|\{X\})/.test(topLevel);
    if (!hasExplicitFill) {
      violations.push({
        rule: 'design-edge-svg-fill-none',
        file: relFile,
        line: startLine,
        snippet: trimSnippet(lines[startLine - 1] ?? '<path'),
        message: 'Canvas edge <path> must declare an explicit fill attribute (e.g. fill="none") so Shadow DOM SVG strokes never fall back to solid black fills',
      });
    }
  }
}

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function scanShadowVendorLayer(relFile, raw, lines, violations) {
  const activeCode = stripJsComments(raw);
  const importsXyflowCss = /\bimport\s+[^;\n]*['"]@xyflow\/react\/dist\/style\.css(?:\?inline)?['"]/.test(activeCode);
  const importsWorkbenchCss = /\bimport\s+[^;\n]*['"][^'"]*workbench\.css(?:\?inline)?['"]/.test(activeCode);
  if (importsXyflowCss && importsWorkbenchCss && !/\bcomposeShadowStylesheet\s*\(/.test(activeCode)) {
    const importLineIdx = lines.findIndex((line) => line.includes('@xyflow/react/dist/style.css'));
    const lineNo = importLineIdx >= 0 ? importLineIdx + 1 : 1;
    violations.push({
      rule: 'design-shadow-vendor-layer',
      file: relFile,
      line: lineNo,
      snippet: trimSnippet(lines[lineNo - 1] ?? relFile),
      message: 'workbench/src/main.tsx imports @xyflow/react/dist/style.css alongside workbench.css and must compose them via composeShadowStylesheet(...) so vendor CSS stays inside @layer xyflow below @layer components',
    });
  }
}

function hasCssClassSelector(css, className) {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\.${escaped}(?![A-Za-z0-9_-])[^{};]*\\{`).test(stripped);
}

function componentReferencesClass(raw, className) {
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`);
  return raw
    .split(/\r?\n/)
    .some((line) => !line.includes('design-token-ignore') && re.test(line));
}

function scanRuntimeChromeCss(resolvedRoot, files, violations) {
  const cssCache = new Map();
  for (const contract of RUNTIME_CHROME_CSS_CONTRACTS) {
    const componentAbs = resolve(resolvedRoot, contract.componentFile);
    const stylesheetAbs = resolve(resolvedRoot, contract.stylesheetFile);
    if (!files.has(componentAbs) && !files.has(stylesheetAbs)) continue;
    if (!existsSync(componentAbs)) continue;

    const componentRaw = readFileSync(componentAbs, 'utf8');
    if (!componentReferencesClass(componentRaw, contract.className)) continue;

    let stylesheetRaw = cssCache.get(stylesheetAbs);
    if (stylesheetRaw === undefined) {
      stylesheetRaw = existsSync(stylesheetAbs) ? readFileSync(stylesheetAbs, 'utf8') : null;
      cssCache.set(stylesheetAbs, stylesheetRaw);
    }
    if (stylesheetRaw === null || !hasCssClassSelector(stylesheetRaw, contract.className)) {
      violations.push({
        rule: 'design-runtime-chrome-css',
        file: contract.stylesheetFile,
        line: 1,
        snippet: `.${contract.className} (referenced in ${contract.componentFile})`,
        message: `Runtime Shadow DOM class ".${contract.className}" referenced in ${contract.componentFile} must define a matching selector in ${contract.stylesheetFile}`,
      });
    }
  }
}

function scanFile(root, absFile, violations) {
  const relFile = toPosix(relative(root, absFile));
  const raw = readFileSync(absFile, 'utf8');
  const lines = raw.split(/\r?\n/);
  const isDshClientCss = relFile === DESIGN_TARGET_PATHS.dshClientCssFile;
  const isCssLike = relFile.endsWith('.css');

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNo = i + 1;
    if (line.includes('design-token-ignore')) continue;
    const snippet = trimSnippet(line);

    // 1. Sub-10px arbitrary font sizes
    SUB_10PX_FONT_RE.lastIndex = 0;
    let fontMatch;
    while ((fontMatch = SUB_10PX_FONT_RE.exec(line)) !== null) {
      const px = Number.parseFloat(fontMatch[1]);
      if (Number.isFinite(px) && px < 10) {
        violations.push({
          rule: 'design-sub-10px-font',
          file: relFile,
          line: lineNo,
          snippet,
          message: `Arbitrary font size "${fontMatch[0]}" drops below the 10px minimum floor (.stitch/DESIGN.md §3)`,
        });
      }
    }

    // 2. Banned purple / indigo / violet / fuchsia / neon hexes on UI stylesheets, shell HTML, dsh chrome, and JSX inline styles
    const isUiStyleSurface =
      relFile.startsWith('workbench/src/styles/')
      || relFile.startsWith('apps/desktop/shell/')
      || isDshClientCss
      || (relFile.endsWith('.tsx') && /\bstyle=\{\{/.test(line));
    if (isUiStyleSurface) {
      FORBIDDEN_HEX_RE.lastIndex = 0;
      const hexMatch = FORBIDDEN_HEX_RE.exec(line);
      if (hexMatch) {
        violations.push({
          rule: 'design-forbidden-purple-neon',
          file: relFile,
          line: lineNo,
          snippet,
          message: `Forbidden purple/indigo/neon hex "${hexMatch[0]}" violates .stitch/DESIGN.md palette`,
        });
      }
    }

    // 3. CSS transition property allowlist
    if (isCssLike) {
      // Skip JS comments / string definitions that aren't CSS declarations
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
      RAW_TRANSITION_RE.lastIndex = 0;
      let trMatch;
      while ((trMatch = RAW_TRANSITION_RE.exec(line)) !== null) {
        const value = trMatch[2];
        // Skip JS template/object property patterns like `transition: value` containing quotes or variables
        if (/['"`]/.test(value)) continue;
        const props = extractTransitionProperties(value);
        const disallowed = props.filter((p) => !ALLOWED_TRANSITION_PROPS.has(p));
        if (disallowed.length > 0) {
          violations.push({
            rule: 'design-transition-allowlist',
            file: relFile,
            line: lineNo,
            snippet,
            message: `Disallowed CSS transition propert${disallowed.length > 1 ? 'ies' : 'y'} (${disallowed.join(', ')}); keep transitions within transform, opacity, background-color, border-color, box-shadow, fill, stroke (.stitch/DESIGN.md §6)`,
          });
        }
      }
    }
  }

  // 4. Reduced-motion guard on primary stylesheets
  if (relFile === 'workbench/src/styles/workbench.css' || isDshClientCss) {
    if (!/prefers-reduced-motion\s*:\s*reduce/.test(raw)) {
      violations.push({
        rule: 'design-reduced-motion-guard',
        file: relFile,
        line: 1,
        snippet: relFile,
        message: 'Primary stylesheet must include a @media (prefers-reduced-motion: reduce) guard (.stitch/DESIGN.md §6)',
      });
    }
  }

  // 5. Explicit fill attribute on canvas edge SVG <path> elements
  if (CANVAS_EDGE_FILE_RE.test(relFile) && !relFile.endsWith('.test.tsx')) {
    scanEdgeSvgPaths(relFile, raw, lines, violations);
  }

  // 7. Shadow DOM vendor stylesheet layering in main.tsx
  if (relFile === 'workbench/src/main.tsx') {
    scanShadowVendorLayer(relFile, raw, lines, violations);
  }
}

export function scanDesignTokens({ root = SCRIPT_REPO_ROOT, scope } = {}) {
  const resolvedRoot = resolve(root);
  const targets = Array.isArray(scope) && scope.length > 0
    ? scope
    : [
        DESIGN_TARGET_PATHS.workbenchSrcDir,
        DESIGN_TARGET_PATHS.desktopShellDir,
        DESIGN_TARGET_PATHS.dshClientCssFile,
      ];

  const files = new Set();
  for (const target of targets) {
    collectFiles(resolvedRoot, target, files);
  }

  const violations = [];
  for (const absFile of [...files].sort()) {
    scanFile(resolvedRoot, absFile, violations);
  }

  // 6. Critical runtime Shadow DOM chrome classes must exist in workbench.css
  scanRuntimeChromeCss(resolvedRoot, files, violations);

  return {
    ok: violations.length === 0,
    root: resolvedRoot,
    scannedFiles: files.size,
    violations,
  };
}

function parseCliArgs(argv) {
  const options = { root: SCRIPT_REPO_ROOT, scope: undefined, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') options.json = true;
    else if (arg === '--root') options.root = resolve(argv[++i] || '.');
    else if (arg.startsWith('--root=')) options.root = resolve(arg.slice('--root='.length));
    else if (arg === '--scope') options.scope = (argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg.startsWith('--scope=')) options.scope = arg.slice('--scope='.length).split(',').map((s) => s.trim()).filter(Boolean);
    else throw new Error(`Unknown CLI argument: ${arg}`);
  }
  return options;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    const result = scanDesignTokens({ root: args.root, scope: args.scope });
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`[design-tokens] root=${result.root} files=${result.scannedFiles} violations=${result.violations.length}`);
      for (const v of result.violations) {
        console.log(`  ${v.file}:${v.line} [${v.rule}] ${v.message} | ${v.snippet}`);
      }
    }
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    console.error(`[design-tokens] error: ${error.message}`);
    process.exit(2);
  }
}
