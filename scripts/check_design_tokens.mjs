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
 *   8. design-css-brace-syntax     - `.css` files maintain balanced `{`/`}` braces and closed `/*` comments and strings
 *   9. design-css-shorthand-wide-keyword - CSS shorthands (`font`, `border`, `margin`, `padding`, `background`,
 *                                    `outline`, `animation`, `transition`) reject CSS-wide keywords combined with other tokens
 *  10. design-token-contrast       - Paired foreground/background hex custom properties across themes in `client.css`
 *                                    and Tailwind token stylesheets meet WCAG 2.1 AA contrast (`>= 4.5:1`)
 *  11. design-shadow-host-theme-parity - Theme `--color-*` blocks targeting `.wb-root[data-theme="..."]` in `workbench.css`
 *                                    must also target `:host([data-theme="..."])` so direct ShadowRoot portals inherit themes
 *  12. design-shadow-portal-chrome - Direct ShadowRoot portal roots (`.wb-menu`, `.wb-context-menu`, `.wb-portal-popover`,
 *                                    `.wb-convention-backdrop`) declare `font-family` and appear in `prefers-reduced-motion: reduce`;
 *                                    unconditional `animation:` rules in `workbench.css` have reduced-motion coverage
 *  13. design-muted-text-opacity   - Non-disabled rules in `workbench.css` do not dim `--color-ink-muted` / `--color-ink-faint`
 *                                    (or `text-ink-muted` / `text-ink-faint`) with active `opacity < 1`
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

const CSS_WIDE_KEYWORDS = new Set([
  'inherit',
  'initial',
  'unset',
  'revert',
  'revert-layer',
]);

const CSS_SHORTHAND_PROPS = new Set([
  'font',
  'border',
  'margin',
  'padding',
  'background',
  'outline',
  'animation',
  'transition',
]);

const WCAG_AA_MIN_CONTRAST = 4.5;

const DSH_CONTRAST_PAIRS = Object.freeze([
  ['--td-on-danger', '--td-danger'],
  ['--td-on-danger', '--td-danger-bg'],
  ['--td-on-accent', '--td-accent'],
  ['--td-on-accent', '--td-accent-hover'],
  ['--td-badge-ink', '--td-badge-bg'],
]);

const TAILWIND_CONTRAST_PAIRS = Object.freeze([
  ['--color-ink', '--color-paper'],
  ['--color-ink', '--color-surface'],
  ['--color-ink-muted', '--color-paper'],
  ['--color-ink-muted', '--color-surface'],
  ['--color-ink-faint', '--color-paper'],
  ['--color-ink-faint', '--color-surface'],
  ['--color-on-botanical', '--color-botanical'],
  ['--color-on-botanical', '--color-botanical-hover'],
  ['--color-botanical', '--color-botanical-tint'],
  ['--color-on-status', '--color-status-ok'],
  ['--color-on-status', '--color-status-warn'],
  ['--color-on-status', '--color-status-warn-hover'],
  ['--color-on-status', '--color-status-danger'],
  ['--color-status-warn', '--color-status-warn-tint'],
  ['--color-status-danger', '--color-status-danger-tint'],
]);

const TAILWIND_TOKENS_REL_FILE = 'workbench/src/styles/tailwind-tokens.css';
const TAILWIND_THEME_FILES = Object.freeze([
  TAILWIND_TOKENS_REL_FILE,
  'workbench/src/styles/workbench.css',
  'workbench/src/styles/shell-tailwind.css',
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
    componentFile: 'workbench/src/FeedbackLayer.tsx',
    className: 'wb-toasts',
    stylesheetFile: 'workbench/src/styles/workbench.css',
  },
  {
    componentFile: 'workbench/src/FeedbackLayer.tsx',
    className: 'wb-toast-undo-btn',
    stylesheetFile: 'workbench/src/styles/workbench.css',
  },
  {
    componentFile: 'workbench/src/canvas/ThoughtEdgeView.tsx',
    className: 'wb-wire-motion-path',
    stylesheetFile: 'workbench/src/styles/workbench.css',
  },
  {
    componentFile: 'workbench/src/canvas/PhytorySpecHandoffPanel.tsx',
    className: 'wb-spec-handoff-panel',
    stylesheetFile: 'workbench/src/styles/workbench.css',
  },
  {
    componentFile: 'workbench/src/canvas/PhytorySpecTicketsPanel.tsx',
    className: 'wb-spec-workflow-panel',
    stylesheetFile: 'workbench/src/styles/workbench.css',
  },
  {
    componentFile: 'workbench/src/canvas/PhytorySpecTicketsPanel.tsx',
    className: 'wb-work-mini-btn',
    stylesheetFile: 'workbench/src/styles/workbench.css',
  },
  {
    componentFile: 'workbench/src/canvas/HandoffPanel.tsx',
    className: 'wb-handoff-panel',
    stylesheetFile: 'workbench/src/styles/workbench.css',
  },
  {
    componentFile: 'workbench/src/canvas/WaitWhatInlineBox.tsx',
    className: 'wb-wait-what-box',
    stylesheetFile: 'workbench/src/styles/workbench.css',
  },
]);

const SHADOW_PORTAL_ROOT_CLASSES = Object.freeze([
  'wb-menu',
  'wb-context-menu',
  'wb-portal-popover',
  'wb-convention-backdrop',
]);

const MUTED_INK_VAR_RE = /var\(\s*--(?:color|wb)-ink-(?:muted|faint)\b/i;
const MUTED_INK_APPLY_TOKENS = new Set(['text-ink-muted', 'text-ink-faint']);
const ACTIVE_SUB_ONE_OPACITY_TOKEN_RE = /^opacity-(?:([1-9][0-9]?)|\[(0?\.[0-9]+)\])$/;
const DISABLED_OR_HIDDEN_SELECTOR_RE = /(?::disabled\b|\[disabled\b|\[aria-disabled=["']true["']\]|\.is-disabled\b)/i;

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

function scanCssBraceSyntax(relFile, raw, lines, violations) {
  const braceStack = [];
  let line = 1;
  let inComment = false;
  let commentStartLine = 0;
  let quote = null;
  let quoteStartLine = 0;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inComment) {
      if (ch === '\n') {
        line += 1;
      } else if (ch === '*' && next === '/') {
        inComment = false;
        i += 1;
      }
      continue;
    }

    if (quote !== null) {
      if (ch === '\\') {
        if (next === '\r' && raw[i + 2] === '\n') {
          line += 1;
          i += 2;
        } else if (next === '\n' || next === '\r') {
          line += 1;
          i += 1;
        } else if (next !== undefined) {
          i += 1;
        }
        continue;
      }
      if (ch === quote) {
        quote = null;
        continue;
      }
      if (ch === '\n' || ch === '\r') {
        violations.push({
          rule: 'design-css-brace-syntax',
          file: relFile,
          line: quoteStartLine,
          snippet: trimSnippet(lines[quoteStartLine - 1] ?? relFile),
          message: `Unclosed CSS string literal (${quote})`,
        });
        quote = null;
        if (ch === '\r' && next === '\n') {
          i += 1;
        }
        line += 1;
        continue;
      }
      continue;
    }

    if (ch === '\n') {
      line += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inComment = true;
      commentStartLine = line;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      quoteStartLine = line;
      continue;
    }
    if (ch === '\\') {
      if (next === '\r' && raw[i + 2] === '\n') {
        line += 1;
        i += 2;
      } else if (next === '\n' || next === '\r') {
        line += 1;
        i += 1;
      } else if (next !== undefined) {
        i += 1;
      }
      continue;
    }
    if (ch === '{') {
      braceStack.push(line);
      continue;
    }
    if (ch === '}') {
      if (braceStack.length === 0) {
        violations.push({
          rule: 'design-css-brace-syntax',
          file: relFile,
          line,
          snippet: trimSnippet(lines[line - 1] ?? '}'),
          message: 'Unmatched closing brace "}" in CSS stylesheet',
        });
      } else {
        braceStack.pop();
      }
    }
  }

  if (inComment) {
    violations.push({
      rule: 'design-css-brace-syntax',
      file: relFile,
      line: commentStartLine,
      snippet: trimSnippet(lines[commentStartLine - 1] ?? '/*'),
      message: 'Unclosed CSS block comment "/*"',
    });
  }
  if (quote !== null) {
    violations.push({
      rule: 'design-css-brace-syntax',
      file: relFile,
      line: quoteStartLine,
      snippet: trimSnippet(lines[quoteStartLine - 1] ?? quote),
      message: `Unclosed CSS string literal (${quote})`,
    });
  }
  for (const openLine of braceStack) {
    violations.push({
      rule: 'design-css-brace-syntax',
      file: relFile,
      line: openLine,
      snippet: trimSnippet(lines[openLine - 1] ?? '{'),
      message: 'Unclosed opening brace "{" in CSS stylesheet',
    });
  }
}

function parseCssBlocks(raw) {
  const blockStack = [];
  const completedBlocks = [];
  let line = 1;
  let inComment = false;
  let quote = null;
  let parenDepth = 0;
  let segText = '';
  let segStartLine = 1;
  let segHasNonWs = false;

  const pushDeclaration = (endLine) => {
    const trimmed = segText.trim();
    if (!trimmed || blockStack.length === 0) return;
    if (/^@apply\s+/i.test(trimmed)) {
      blockStack[blockStack.length - 1].atApplies.push({
        value: trimmed.replace(/^@apply\s+/i, '').trim(),
        startLine: segStartLine,
        endLine,
      });
      return;
    }
    if (trimmed.startsWith('@')) return;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) return;
    const property = trimmed.slice(0, colonIdx).trim();
    const value = trimmed.slice(colonIdx + 1).trim();
    if (!/^(?:--[A-Za-z0-9_-]+|[A-Za-z-]+)$/.test(property)) return;
    blockStack[blockStack.length - 1].declarations.push({
      property,
      value,
      startLine: segStartLine,
      endLine,
    });
  };

  const resetSegment = () => {
    segText = '';
    segHasNonWs = false;
  };

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inComment) {
      if (ch === '\n') {
        line += 1;
      } else if (ch === '*' && next === '/') {
        inComment = false;
        if (segHasNonWs) segText += ' ';
        i += 1;
      }
      continue;
    }

    if (quote !== null) {
      segText += ch;
      if (ch === '\\') {
        if (next === '\r' && raw[i + 2] === '\n') {
          segText += '\r\n';
          line += 1;
          i += 2;
        } else if (next === '\n' || next === '\r') {
          segText += next;
          line += 1;
          i += 1;
        } else if (next !== undefined) {
          segText += next;
          i += 1;
        }
        continue;
      }
      if (ch === quote) {
        quote = null;
      } else if (ch === '\n' || ch === '\r') {
        quote = null;
        if (ch === '\r' && next === '\n') {
          segText += '\n';
          i += 1;
        }
        line += 1;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      inComment = true;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (!segHasNonWs) {
        segStartLine = line;
        segHasNonWs = true;
      }
      quote = ch;
      segText += ch;
      continue;
    }
    if (ch === '\\') {
      if (!segHasNonWs) {
        segStartLine = line;
        segHasNonWs = true;
      }
      segText += ch;
      if (next === '\r' && raw[i + 2] === '\n') {
        segText += '\r\n';
        line += 1;
        i += 2;
      } else if (next === '\n' || next === '\r') {
        segText += next;
        line += 1;
        i += 1;
      } else if (next !== undefined) {
        segText += next;
        i += 1;
      }
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      if (!segHasNonWs) {
        segStartLine = line;
        segHasNonWs = true;
      }
      segText += ch;
      continue;
    }
    if (ch === ')') {
      if (parenDepth > 0) parenDepth -= 1;
      segText += ch;
      continue;
    }
    if (ch === '{' && parenDepth === 0) {
      const parentAtRules = blockStack
        .map((b) => b.selector)
        .filter((s) => s.startsWith('@'));
      blockStack.push({
        selector: segText.trim(),
        startLine: segHasNonWs ? segStartLine : line,
        parentAtRules,
        declarations: [],
        atApplies: [],
      });
      resetSegment();
      continue;
    }
    if (ch === ';' && parenDepth === 0) {
      pushDeclaration(line);
      resetSegment();
      continue;
    }
    if (ch === '}' && parenDepth === 0) {
      pushDeclaration(line);
      if (blockStack.length > 0) {
        completedBlocks.push(blockStack.pop());
      }
      resetSegment();
      continue;
    }

    if (ch === '\n') {
      line += 1;
      if (segHasNonWs) segText += ' ';
      continue;
    }
    if (!segHasNonWs && !/\s/.test(ch)) {
      segStartLine = line;
      segHasNonWs = true;
    }
    if (segHasNonWs) {
      segText += ch;
    }
  }

  while (blockStack.length > 0) {
    completedBlocks.push(blockStack.pop());
  }
  return completedBlocks;
}

function tokenizeCssValue(value) {
  const stripped = value.replace(/!\s*important\s*$/i, '').trim();
  const tokens = [];
  let i = 0;

  while (i < stripped.length) {
    const ch = stripped[i];
    if (/[\s,/]/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      let j = i + 1;
      while (j < stripped.length) {
        if (stripped[j] === '\\') {
          j += 2;
          continue;
        }
        if (stripped[j] === q) {
          j += 1;
          break;
        }
        j += 1;
      }
      tokens.push({ kind: 'string', text: stripped.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === '(') {
      let depth = 1;
      let j = i + 1;
      let q = null;
      while (j < stripped.length && depth > 0) {
        const c = stripped[j];
        if (q !== null) {
          if (c === '\\') j += 1;
          else if (c === q) q = null;
        } else if (c === '"' || c === "'") {
          q = c;
        } else if (c === '(') {
          depth += 1;
        } else if (c === ')') {
          depth -= 1;
        }
        j += 1;
      }
      tokens.push({ kind: 'paren', text: stripped.slice(i, j) });
      i = j;
      continue;
    }

    let j = i;
    while (j < stripped.length && !/[\s,/"'()]/.test(stripped[j])) {
      j += 1;
    }
    if (j < stripped.length && stripped[j] === '(') {
      let depth = 1;
      j += 1;
      let q = null;
      while (j < stripped.length && depth > 0) {
        const c = stripped[j];
        if (q !== null) {
          if (c === '\\') j += 1;
          else if (c === q) q = null;
        } else if (c === '"' || c === "'") {
          q = c;
        } else if (c === '(') {
          depth += 1;
        } else if (c === ')') {
          depth -= 1;
        }
        j += 1;
      }
      tokens.push({ kind: 'function', text: stripped.slice(i, j) });
      i = j;
      continue;
    }

    tokens.push({ kind: 'atom', text: stripped.slice(i, j) });
    i = j;
  }

  return tokens;
}

function scanCssShorthandWideKeywords(relFile, blocks, lines, violations) {
  for (const block of blocks) {
    for (const decl of block.declarations) {
      const prop = decl.property.toLowerCase();
      if (!CSS_SHORTHAND_PROPS.has(prop)) continue;
      if (lines.slice(decl.startLine - 1, decl.endLine).some((l) => l.includes('design-token-ignore'))) {
        continue;
      }
      const tokens = tokenizeCssValue(decl.value);
      if (tokens.length <= 1) continue;
      const offending = tokens.find(
        (t) => t.kind === 'atom' && CSS_WIDE_KEYWORDS.has(t.text.toLowerCase()),
      );
      if (offending) {
        violations.push({
          rule: 'design-css-shorthand-wide-keyword',
          file: relFile,
          line: decl.startLine,
          snippet: trimSnippet(lines[decl.startLine - 1] ?? `${decl.property}: ${decl.value}`),
          message: `CSS shorthand "${prop}" combines CSS-wide keyword "${offending.text.toLowerCase()}" with other tokens (invalid CSS; use standalone "${prop}: ${offending.text.toLowerCase()};" or longhand properties)`,
        });
      }
    }
  }
}

function parseHexColor(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/!\s*important\s*$/i, '').trim();
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(cleaned);
  if (!match) return null;
  let hex = match[1];
  if (hex.length === 3) {
    hex = `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
  }
  return [
    Number.parseInt(hex.slice(0, 2), 16) / 255,
    Number.parseInt(hex.slice(2, 4), 16) / 255,
    Number.parseInt(hex.slice(4, 6), 16) / 255,
  ];
}

function relativeLuminance([r, g, b]) {
  const linearize = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

export function computeContrastRatio(fgValue, bgValue) {
  const fgRgb = parseHexColor(fgValue);
  const bgRgb = parseHexColor(bgValue);
  if (!fgRgb || !bgRgb) return null;
  const lumFg = relativeLuminance(fgRgb);
  const lumBg = relativeLuminance(bgRgb);
  const lighter = Math.max(lumFg, lumBg);
  const darker = Math.min(lumFg, lumBg);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractBlockCustomProps(block, lines) {
  const props = new Map();
  for (const decl of block.declarations) {
    if (!decl.property.startsWith('--')) continue;
    const ignored = lines
      .slice(decl.startLine - 1, decl.endLine)
      .some((l) => l.includes('design-token-ignore'));
    props.set(decl.property, {
      value: decl.value,
      startLine: decl.startLine,
      endLine: decl.endLine,
      ignored,
    });
  }
  return props;
}

function checkBlocksContrast({ relFile, blocks, lines, pairs, baseTokens, violations }) {
  const ordered = [...blocks].sort((a, b) => a.startLine - b.startLine);
  for (const block of ordered) {
    const props = extractBlockCustomProps(block, lines);
    if (props.size === 0) continue;
    for (const [fgProp, bgProp] of pairs) {
      const localFg = props.get(fgProp);
      const localBg = props.get(bgProp);
      if (!localFg && !localBg) continue;
      const fg = localFg ?? baseTokens.get(fgProp);
      const bg = localBg ?? baseTokens.get(bgProp);
      if (!fg || !bg) continue;
      if (fg.ignored || bg.ignored) continue;
      const ratio = computeContrastRatio(fg.value, bg.value);
      if (ratio !== null && ratio < WCAG_AA_MIN_CONTRAST) {
        const reportLine = (localFg ?? localBg).startLine;
        const scopeLabel = block.selector ? ` in "${trimSnippet(block.selector)}"` : '';
        violations.push({
          rule: 'design-token-contrast',
          file: relFile,
          line: reportLine,
          snippet: trimSnippet(lines[reportLine - 1] ?? `${fgProp}: ${fg.value}`),
          message: `Contrast ratio ${ratio.toFixed(2)}:1 for ${fgProp} (${fg.value}) on ${bgProp} (${bg.value})${scopeLabel} falls below WCAG 2.1 AA ${WCAG_AA_MIN_CONTRAST}:1`,
        });
      }
    }
  }
}

function splitSelectorList(selector) {
  if (!selector) return [];
  const items = [];
  let current = '';
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote = null;

  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (quote !== null) {
      current += ch;
      if (ch === '\\' && i + 1 < selector.length) {
        current += selector[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;

    if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
      const trimmed = current.trim();
      if (trimmed) items.push(trimmed);
      current = '';
      continue;
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail) items.push(tail);
  return items;
}

function hasIgnoreComment(lines, startLine, endLine = startLine) {
  return lines
    .slice(Math.max(0, startLine - 1), Math.max(startLine, endLine))
    .some((line) => line.includes('design-token-ignore'));
}

function blockHasAtRule(block, regex) {
  if (regex.test(block.selector)) return true;
  return (block.parentAtRules ?? []).some((rule) => regex.test(rule));
}

function extractCssClasses(selector) {
  const classes = new Set();
  const re = /\.([A-Za-z_-][A-Za-z0-9_-]*)/g;
  let match;
  while ((match = re.exec(selector)) !== null) {
    classes.add(match[1]);
  }
  return classes;
}

function scanShadowHostThemeParity(relFile, blocks, lines, violations) {
  const wbRootThemeRe = /^\.wb-root\[data-theme=(['"])([^'"]+)\1\]$/;
  const hostThemeRe = /^:host\(\[data-theme=(['"])([^'"]+)\1\]\)$/;

  for (const block of blocks) {
    if (!block.selector || block.selector.startsWith('@')) continue;
    const definesColorTokens = block.declarations.some((decl) => decl.property.startsWith('--color-'));
    if (!definesColorTokens) continue;
    if (hasIgnoreComment(lines, block.startLine, block.startLine)) continue;

    const selectors = splitSelectorList(block.selector);
    const rootThemes = [];
    const hostThemes = new Set();
    for (const sel of selectors) {
      const rootMatch = wbRootThemeRe.exec(sel);
      if (rootMatch) rootThemes.push(rootMatch[2]);
      const hostMatch = hostThemeRe.exec(sel);
      if (hostMatch) hostThemes.add(hostMatch[2]);
    }
    for (const theme of rootThemes) {
      if (!hostThemes.has(theme)) {
        violations.push({
          rule: 'design-shadow-host-theme-parity',
          file: relFile,
          line: block.startLine,
          snippet: trimSnippet(lines[block.startLine - 1] ?? block.selector),
          message: `Theme token block for .wb-root[data-theme="${theme}"] must also target :host([data-theme="${theme}"]) so direct ShadowRoot portals inherit theme variables (CODING_STANDARDS.md)`,
        });
      }
    }
  }
}

function scanShadowPortalChromeAndMotion(relFile, blocks, lines, violations) {
  const reducedMotionRe = /@media\b[^{]*prefers-reduced-motion\s*:\s*reduce\b/i;
  const noPrefMotionRe = /@media\b[^{]*prefers-reduced-motion\s*:\s*no-preference\b/i;
  const keyframesRe = /@keyframes\b/i;

  const reducedMotionExactSelectors = new Set();
  const reducedMotionClasses = new Set();
  for (const block of blocks) {
    if (block.selector.startsWith('@')) continue;
    if (!blockHasAtRule(block, reducedMotionRe)) continue;
    for (const sel of splitSelectorList(block.selector)) {
      reducedMotionExactSelectors.add(sel);
      for (const cls of extractCssClasses(sel)) {
        reducedMotionClasses.add(cls);
      }
    }
  }

  for (const className of SHADOW_PORTAL_ROOT_CLASSES) {
    const exactSelector = `.${className}`;
    const baseBlocks = blocks.filter(
      (block) =>
        !block.selector.startsWith('@')
        && !blockHasAtRule(block, reducedMotionRe)
        && !blockHasAtRule(block, keyframesRe)
        && splitSelectorList(block.selector).includes(exactSelector),
    );
    if (baseBlocks.length === 0) continue;

    const firstBlock = baseBlocks[0];
    const hasFontFamily = baseBlocks.some(
      (block) =>
        hasIgnoreComment(lines, block.startLine, block.startLine)
        || block.declarations.some(
          (decl) => decl.property.toLowerCase() === 'font-family' || hasIgnoreComment(lines, decl.startLine, decl.endLine),
        ),
    );
    if (!hasFontFamily) {
      violations.push({
        rule: 'design-shadow-portal-chrome',
        file: relFile,
        line: firstBlock.startLine,
        snippet: trimSnippet(lines[firstBlock.startLine - 1] ?? exactSelector),
        message: `ShadowRoot portal root "${exactSelector}" sits outside .wb-root and must explicitly declare font-family (CODING_STANDARDS.md)`,
      });
    }

    const portalIgnored = baseBlocks.some((block) => hasIgnoreComment(lines, block.startLine, block.startLine));
    if (!portalIgnored && !reducedMotionExactSelectors.has(exactSelector)) {
      violations.push({
        rule: 'design-shadow-portal-chrome',
        file: relFile,
        line: firstBlock.startLine,
        snippet: trimSnippet(lines[firstBlock.startLine - 1] ?? exactSelector),
        message: `ShadowRoot portal root "${exactSelector}" must be covered inside @media (prefers-reduced-motion: reduce)`,
      });
    }
  }

  for (const block of blocks) {
    if (block.selector.startsWith('@')) continue;
    if (
      blockHasAtRule(block, keyframesRe)
      || blockHasAtRule(block, reducedMotionRe)
      || blockHasAtRule(block, noPrefMotionRe)
    ) {
      continue;
    }
    for (const decl of block.declarations) {
      const prop = decl.property.toLowerCase();
      if (prop !== 'animation' && prop !== 'animation-name') continue;
      if (hasIgnoreComment(lines, decl.startLine, decl.endLine)) continue;
      const cleaned = decl.value.replace(/!\s*important\s*$/i, '').trim().toLowerCase();
      if (!cleaned || cleaned === 'none' || cleaned.startsWith('none ')) continue;

      const blockClasses = extractCssClasses(block.selector);
      const covered = [...blockClasses].some((cls) => reducedMotionClasses.has(cls));
      if (!covered) {
        violations.push({
          rule: 'design-shadow-portal-chrome',
          file: relFile,
          line: decl.startLine,
          snippet: trimSnippet(lines[decl.startLine - 1] ?? `${decl.property}: ${decl.value}`),
          message: `Unconditional "${decl.property}" on "${trimSnippet(block.selector)}" must either live inside @media (prefers-reduced-motion: no-preference) or be overridden in @media (prefers-reduced-motion: reduce)`,
        });
      }
    }
  }
}

function scanMutedTextOpacity(relFile, blocks, lines, violations) {
  const reducedMotionRe = /@media\b[^{]*prefers-reduced-motion\s*:\s*reduce\b/i;
  const keyframesRe = /@keyframes\b/i;

  for (const block of blocks) {
    if (!block.selector || block.selector.startsWith('@')) continue;
    if (blockHasAtRule(block, keyframesRe) || blockHasAtRule(block, reducedMotionRe)) continue;
    if (DISABLED_OR_HIDDEN_SELECTOR_RE.test(block.selector)) continue;
    if (hasIgnoreComment(lines, block.startLine, block.startLine)) continue;

    const hasMutedColorDecl = block.declarations.some(
      (decl) =>
        decl.property.toLowerCase() === 'color'
        && MUTED_INK_VAR_RE.test(decl.value)
        && !hasIgnoreComment(lines, decl.startLine, decl.endLine),
    );
    const hasMutedApply = (block.atApplies ?? []).some(
      (apply) =>
        !hasIgnoreComment(lines, apply.startLine, apply.endLine)
        && apply.value.split(/\s+/).some((tok) => MUTED_INK_APPLY_TOKENS.has(tok)),
    );
    if (!hasMutedColorDecl && !hasMutedApply) continue;

    for (const decl of block.declarations) {
      if (decl.property.toLowerCase() !== 'opacity') continue;
      if (hasIgnoreComment(lines, decl.startLine, decl.endLine)) continue;
      const numeric = Number.parseFloat(decl.value.replace(/!\s*important\s*$/i, '').trim());
      if (Number.isFinite(numeric) && numeric > 0 && numeric < 1) {
        violations.push({
          rule: 'design-muted-text-opacity',
          file: relFile,
          line: decl.startLine,
          snippet: trimSnippet(lines[decl.startLine - 1] ?? `${decl.property}: ${decl.value}`),
          message: `Active rule "${trimSnippet(block.selector)}" dims muted/faint ink with opacity ${numeric}, bypassing WCAG AA token contrast checks`,
        });
      }
    }

    for (const apply of block.atApplies ?? []) {
      if (hasIgnoreComment(lines, apply.startLine, apply.endLine)) continue;
      const subOneToken = apply.value.split(/\s+/).find((tok) => ACTIVE_SUB_ONE_OPACITY_TOKEN_RE.test(tok));
      if (subOneToken) {
        violations.push({
          rule: 'design-muted-text-opacity',
          file: relFile,
          line: apply.startLine,
          snippet: trimSnippet(lines[apply.startLine - 1] ?? `@apply ${apply.value}`),
          message: `Active rule "${trimSnippet(block.selector)}" pairs muted/faint ink with "${subOneToken}", bypassing WCAG AA token contrast checks`,
        });
      }
    }
  }
}

function scanTokenContrast(resolvedRoot, files, violations) {
  const dshCssAbs = resolve(resolvedRoot, DESIGN_TARGET_PATHS.dshClientCssFile);
  if (files.has(dshCssAbs) && existsSync(dshCssAbs)) {
    const raw = readFileSync(dshCssAbs, 'utf8');
    const lines = raw.split(/\r?\n/);
    const blocks = parseCssBlocks(raw).sort((a, b) => a.startLine - b.startLine);
    const dshTokenNames = new Set(DSH_CONTRAST_PAIRS.flat());
    let baseTokens = new Map();
    for (const block of blocks) {
      const props = extractBlockCustomProps(block, lines);
      if ([...props.keys()].some((k) => dshTokenNames.has(k))) {
        baseTokens = props;
        break;
      }
    }
    checkBlocksContrast({
      relFile: DESIGN_TARGET_PATHS.dshClientCssFile,
      blocks,
      lines,
      pairs: DSH_CONTRAST_PAIRS,
      baseTokens,
      violations,
    });
  }

  const presentTailwindFiles = TAILWIND_THEME_FILES.filter((rel) =>
    files.has(resolve(resolvedRoot, rel)),
  );
  if (presentTailwindFiles.length === 0) return;

  const tailwindBaseTokens = new Map();
  const tailwindTokensAbs = resolve(resolvedRoot, TAILWIND_TOKENS_REL_FILE);
  if (existsSync(tailwindTokensAbs)) {
    const baseRaw = readFileSync(tailwindTokensAbs, 'utf8');
    const baseLines = baseRaw.split(/\r?\n/);
    for (const block of parseCssBlocks(baseRaw).sort((a, b) => a.startLine - b.startLine)) {
      for (const [key, entry] of extractBlockCustomProps(block, baseLines)) {
        tailwindBaseTokens.set(key, entry);
      }
    }
  }

  for (const relFile of presentTailwindFiles) {
    const abs = resolve(resolvedRoot, relFile);
    if (!existsSync(abs)) continue;
    const raw = readFileSync(abs, 'utf8');
    const lines = raw.split(/\r?\n/);
    const blocks = parseCssBlocks(raw);
    checkBlocksContrast({
      relFile,
      blocks,
      lines,
      pairs: TAILWIND_CONTRAST_PAIRS,
      baseTokens: relFile === TAILWIND_TOKENS_REL_FILE ? new Map() : tailwindBaseTokens,
      violations,
    });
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

  // 8 & 9. Pure-JS CSS brace/comment/string check and shorthand wide-keyword check
  if (isCssLike) {
    scanCssBraceSyntax(relFile, raw, lines, violations);
    const cssBlocks = parseCssBlocks(raw);
    scanCssShorthandWideKeywords(relFile, cssBlocks, lines, violations);
    if (relFile === 'workbench/src/styles/workbench.css') {
      scanShadowHostThemeParity(relFile, cssBlocks, lines, violations);
      scanShadowPortalChromeAndMotion(relFile, cssBlocks, lines, violations);
      scanMutedTextOpacity(relFile, cssBlocks, lines, violations);
    }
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

  // 10. WCAG 2.1 AA contrast check across themed token pairs
  scanTokenContrast(resolvedRoot, files, violations);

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
