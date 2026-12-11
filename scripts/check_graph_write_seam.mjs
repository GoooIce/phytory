#!/usr/bin/env node
/**
 * Guardrail enforcing the Guarded Canvas Graph Transaction Seam & Coordinator Exclusivity
 * (ADR-0027 / ADR-0028, Q15–Q17 & Q20):
 *   1. Zero direct `nodes` / `edges` writes via `useWorkbench.setState` outside `workbench/src/store.ts`.
 *   2. Ratcheted ceiling on non-test external `useWorkbench.setState` calls (baseline: 2 non-graph UI calls in App.tsx).
 *   3. Zero `applyPhytorySnapshot` calls in production code (all projection refreshes flow through WorkspaceBindingCoordinator).
 *   4. Zero `transactGraph('projection-refresh', ...)` calls outside `workspace-binding-coordinator.ts` & `store.ts`.
 *   5. Zero legacy private write-lock helpers (`writableCanvas`, `isWritableProjectCanvas`, `isEditableProjectState`).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const DEFAULT_REPO_ROOT = resolve(__dirname, '..');

export const MAX_EXTERNAL_SET_STATE_CALLS = 2;

const TEST_OR_ADAPTER_RE = /(?:\.test\.tsx?$|\/(?:test-adapters|thought-turn-test-adapters)\.ts$)/;
const LEGACY_LOCK_HELPER_RE = /\bfunction\s+(writableCanvas|isWritableProjectCanvas|isEditableProjectState)\s*\(/g;
const PROJECTION_REFRESH_RE = /\btransactGraph\s*\(\s*['"]projection-refresh['"]/g;
const APPLY_SNAPSHOT_RE = /\bapplyPhytorySnapshot\b/g;

function normalizeRel(repoRoot, absPath) {
  return relative(repoRoot, absPath).split('\\').join('/');
}

function walkTsFiles(dirPath, out = []) {
  let entries;
  try {
    entries = readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue;
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      walkTsFiles(full, out);
    } else if (entry.isFile() && /\.(?:ts|tsx|mts|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * Extract the balanced argument slice for `useWorkbench.setState(...)` starting at the `(`.
 */
function extractCallSlice(source, openParenIndex) {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  for (let i = openParenIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && (inSingle || inDouble || inTemplate)) {
      escaped = true;
      continue;
    }
    if (!inDouble && !inTemplate && ch === "'") {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && !inTemplate && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === '`') {
      inTemplate = !inTemplate;
      continue;
    }
    if (inSingle || inDouble || inTemplate) continue;
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openParenIndex, i + 1);
      }
    }
  }
  return source.slice(openParenIndex, Math.min(source.length, openParenIndex + 400));
}

/**
 * Strip single-line and block comments so comment mentions never trigger false positives.
 */
function stripCommentsPreservingNewlines(source) {
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (escaped) {
      out += ch;
      escaped = false;
      i += 1;
      continue;
    }
    if (ch === '\\' && (inSingle || inDouble || inTemplate)) {
      out += ch;
      escaped = true;
      i += 1;
      continue;
    }
    if (!inDouble && !inTemplate && ch === "'") {
      inSingle = !inSingle;
      out += ch;
      i += 1;
      continue;
    }
    if (!inSingle && !inTemplate && ch === '"') {
      inDouble = !inDouble;
      out += ch;
      i += 1;
      continue;
    }
    if (!inSingle && !inDouble && ch === '`') {
      inTemplate = !inTemplate;
      out += ch;
      i += 1;
      continue;
    }
    if (!inSingle && !inDouble && !inTemplate) {
      if (ch === '/' && next === '/') {
        while (i < source.length && source[i] !== '\n') i += 1;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
          if (source[i] === '\n') out += '\n';
          i += 1;
        }
        i += 2;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function scanGraphWriteSeam(repoRoot = DEFAULT_REPO_ROOT, options = {}) {
  const maxExternalSetState = options.maxExternalSetState ?? MAX_EXTERNAL_SET_STATE_CALLS;
  const srcRoot = join(repoRoot, 'workbench', 'src');
  const files = statSync(srcRoot, { throwIfNoEntry: false })?.isDirectory()
    ? walkTsFiles(srcRoot).sort()
    : [];

  const externalSetStateCalls = [];
  const directGraphWrites = [];
  const forbiddenApplySnapshots = [];
  const unauthorizedProjectionRefreshes = [];
  const legacyLockHelpers = [];

  for (const absPath of files) {
    const relPath = normalizeRel(repoRoot, absPath);
    if (TEST_OR_ADAPTER_RE.test(relPath)) continue;

    const raw = readFileSync(absPath, 'utf8');
    const code = stripCommentsPreservingNewlines(raw);

    // 1. Check `useWorkbench.setState(...)` outside `workbench/src/store.ts`
    if (relPath !== 'workbench/src/store.ts') {
      const setStateRe = /\buseWorkbench\.setState\s*\(/g;
      let match;
      while ((match = setStateRe.exec(code)) !== null) {
        const line = lineNumberAt(code, match.index);
        const openIdx = code.indexOf('(', match.index);
        const callSlice = extractCallSlice(code, openIdx);
        const entry = { file: relPath, line };
        externalSetStateCalls.push(entry);
        // Detect object keys `nodes:` / `edges:` or shorthand `{ nodes,` / `{ edges,`
        if (/(?:[{,]\s*(?:nodes|edges)\s*(?::|,|\}))/.test(callSlice)) {
          directGraphWrites.push({ ...entry, snippet: callSlice.slice(0, 140).replace(/\s+/g, ' ') });
        }
      }
    }

    // 2. Check legacy `applyPhytorySnapshot`
    APPLY_SNAPSHOT_RE.lastIndex = 0;
    let snapMatch;
    while ((snapMatch = APPLY_SNAPSHOT_RE.exec(code)) !== null) {
      forbiddenApplySnapshots.push({ file: relPath, line: lineNumberAt(code, snapMatch.index) });
    }

    // 3. Check `transactGraph('projection-refresh', ...)` exclusivity
    if (
      relPath !== 'workbench/src/lib/workspace-binding-coordinator.ts'
      && relPath !== 'workbench/src/store.ts'
    ) {
      PROJECTION_REFRESH_RE.lastIndex = 0;
      let projMatch;
      while ((projMatch = PROJECTION_REFRESH_RE.exec(code)) !== null) {
        unauthorizedProjectionRefreshes.push({ file: relPath, line: lineNumberAt(code, projMatch.index) });
      }
    }

    // 4. Check legacy private write-lock helpers
    LEGACY_LOCK_HELPER_RE.lastIndex = 0;
    let lockMatch;
    while ((lockMatch = LEGACY_LOCK_HELPER_RE.exec(code)) !== null) {
      legacyLockHelpers.push({
        file: relPath,
        line: lineNumberAt(code, lockMatch.index),
        name: lockMatch[1],
      });
    }
  }

  const violations = [];
  for (const item of directGraphWrites) {
    violations.push(`direct graph write via useWorkbench.setState at ${item.file}:${item.line} (${item.snippet})`);
  }
  if (externalSetStateCalls.length > maxExternalSetState) {
    violations.push(
      `external non-test useWorkbench.setState ceiling exceeded: found ${externalSetStateCalls.length} > max ${maxExternalSetState} (${externalSetStateCalls.map((c) => `${c.file}:${c.line}`).join(', ')})`,
    );
  }
  for (const item of forbiddenApplySnapshots) {
    violations.push(`removed applyPhytorySnapshot referenced at ${item.file}:${item.line}`);
  }
  for (const item of unauthorizedProjectionRefreshes) {
    violations.push(`unauthorized transactGraph('projection-refresh') outside coordinator at ${item.file}:${item.line}`);
  }
  for (const item of legacyLockHelpers) {
    violations.push(`legacy private write-lock helper '${item.name}' at ${item.file}:${item.line} (use canWriteGraph instead)`);
  }

  return {
    ok: violations.length === 0,
    scannedFiles: files.length,
    maxExternalSetState,
    externalSetStateCalls,
    directGraphWrites,
    forbiddenApplySnapshots,
    unauthorizedProjectionRefreshes,
    legacyLockHelpers,
    violations,
  };
}

function main() {
  const reportOnly = process.argv.includes('--report-only');
  const report = scanGraphWriteSeam(DEFAULT_REPO_ROOT);

  if (report.ok) {
    console.log(
      `[check_graph_write_seam] OK: ${report.directGraphWrites.length} external graph writes, `
      + `${report.externalSetStateCalls.length}/${report.maxExternalSetState} external non-graph useWorkbench.setState calls, `
      + `0 applyPhytorySnapshot, 0 unauthorized projection-refresh, 0 legacy lock helpers.`,
    );
    return;
  }

  console.error('[check_graph_write_seam] FAILED:');
  for (const issue of report.violations) {
    console.error(`  - ${issue}`);
  }
  if (!reportOnly) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  main();
}
