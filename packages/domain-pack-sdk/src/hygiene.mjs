/**
 * Unified syntax, tracked-artifact, symlink, native-binary, panel-offline,
 * reserved-symbol, archive-scoped MCP import, and vendored-SDK integrity guardrail
 * for Phytory Domain Pack repositories (ADR-0024).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';

import { parseMarkdownFrontmatter } from './frontmatter.mjs';
import {
  DEFAULT_VENDOR_SDK_REL_DIR,
  PANEL_CDN_RE,
  PANEL_LOCALSTORAGE_RE,
  PANEL_OPAQUE_ORIGIN_BUG_RE,
  SDK_MCP_STDIO_RUNTIME_FILENAME,
  checkScriptSyntax,
  renderSdkMcpRuntimeDevStub,
  validateMcpModuleImports,
  validatePanelHtmlScripts,
} from './packager.mjs';
import { getReservedSkillNameReason } from './reserved-symbols.mjs';
import {
  NATIVE_BINARY_EXT_RE,
  comparePosixCodePoint,
  sha256Hex,
} from './zip-writer.mjs';

export { DEFAULT_VENDOR_SDK_REL_DIR };

export const DEFAULT_HYGIENE_CONFIG = Object.freeze({
  syntaxScanDirs: Object.freeze(['src', 'scripts', 'tests', 'pack', DEFAULT_VENDOR_SDK_REL_DIR]),
  textHygieneDirs: Object.freeze(['src', 'scripts', 'tests', 'pack', 'examples', 'docs', 'datasets']),
  binaryScanDirs: Object.freeze(['src', 'pack', 'datasets', 'scripts', DEFAULT_VENDOR_SDK_REL_DIR]),
  mcpScanDirs: Object.freeze(['src/mcp', 'mcp']),
  skillsDir: 'pack/skills',
  panelDir: 'pack/panel',
  vendorSdkDir: DEFAULT_VENDOR_SDK_REL_DIR,
});

const SKIP_WALK_DIRS = new Set(['node_modules', '.git', 'dist']);

const TEXT_EXTENSIONS = new Set([
  '.mjs',
  '.js',
  '.json',
  '.md',
  '.html',
  '.htm',
  '.css',
  '.csv',
  '.yml',
  '.yaml',
  '.toml',
]);

const FORBIDDEN_TRACKED_PATTERNS = Object.freeze([
  { label: 'dist artifact', re: /^dist\// },
  { label: 'node_modules', re: /(?:^|\/)node_modules\// },
  { label: 'packaged archive', re: /\.phytorypack$/i },
  { label: 'local packaging report', re: /^packaging-report\.json$/ },
  { label: 'macOS metadata', re: /(?:^|\/)\.DS_Store$/ },
  { label: 'internal agent metadata', re: /(?:^|\/)\.omc\// },
]);

const DEFAULT_LINE_HYGIENE_PATTERNS = Object.freeze([
  { label: 'private RFC1918 IP', re: /192\.168\.\d+\.\d+/ },
  {
    label: 'private remote endpoint URL',
    re: /\b(?:https?|wss?|ssh):\/\/(?:[^/\s:@"'`]+@)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:local|internal|corp|lan|ts\.net|home\.arpa)(?::\d+)?(?:\/|\b)/i,
  },
  {
    label: 'private mesh/LAN hostname',
    re: /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:ts\.net|home\.arpa)\b/i,
  },
  {
    label: 'personal macOS home path',
    re: /\/Users\/(?!example\b|alice\b|bob\b|test\b|user\b)[A-Za-z0-9._-]+\//,
  },
  {
    label: 'personal Linux home path',
    re: /\/home\/(?!example\b|alice\b|bob\b|test\b|user\b)[A-Za-z0-9._-]+\//,
  },
  {
    label: 'personal Windows home path',
    re: /C:\\{1,2}Users\\{1,2}(?!example(?:\\|$)|user(?:\\|$))[A-Za-z0-9._-]+\\{1,2}/i,
  },
]);

function cleanGitEnv() {
  const env = { ...process.env };
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ]) {
    delete env[key];
  }
  return env;
}

function toPosix(relPath) {
  return relPath.split('\\').join('/');
}

function listTrackedFiles(root) {
  if (!existsSync(join(root, '.git'))) return null;
  try {
    const out = execFileSync('git', ['ls-files', '-z'], {
      cwd: root,
      env: cleanGitEnv(),
      encoding: 'utf8',
    });
    return out.split('\0').filter(Boolean).map(toPosix);
  } catch {
    return null;
  }
}

function listTrackedSymlinks(root) {
  if (!existsSync(join(root, '.git'))) return [];
  try {
    const out = execFileSync('git', ['ls-files', '-s'], {
      cwd: root,
      env: cleanGitEnv(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const symlinks = [];
    for (const line of out.split(/\r?\n/)) {
      if (!line.startsWith('120000 ')) continue;
      const tabIdx = line.indexOf('\t');
      const relFile = tabIdx >= 0 ? toPosix(line.slice(tabIdx + 1).trim()) : toPosix(line.trim());
      symlinks.push(relFile);
    }
    return symlinks;
  } catch {
    return [];
  }
}

function collectFilesByPredicate(root, dirs, predicate) {
  const seen = new Set();
  const files = [];
  for (const relDir of dirs) {
    const absDir = join(root, relDir);
    if (!existsSync(absDir)) continue;
    const rootLst = lstatSync(absDir);
    if (rootLst.isSymbolicLink() || !rootLst.isDirectory()) continue;
    const stack = [absDir];
    while (stack.length > 0) {
      const current = stack.pop();
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const full = join(current, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (!SKIP_WALK_DIRS.has(entry.name)) stack.push(full);
        } else if (entry.isFile()) {
          const rel = toPosix(relative(root, full));
          if (seen.has(rel)) continue;
          if (predicate(entry.name, rel, full)) {
            seen.add(rel);
            files.push({ rel, full });
          }
        }
      }
    }
  }
  return files.sort((a, b) => comparePosixCodePoint(a.rel, b.rel));
}

function isLineHygieneExempt(relFile, line, vendorSdkDir) {
  if (line.includes('hygiene-ignore')) return true;
  if (relFile === 'scripts/check_hygiene.mjs') return true;
  if (relFile === 'tests/hygiene.test.mjs') return true;
  if (vendorSdkDir && (relFile === vendorSdkDir || relFile.startsWith(`${vendorSdkDir}/`))) return true;
  if (/\/\\\/(?:Users|home)\\\//.test(line)) return true;
  return false;
}

/**
 * Offline integrity verification of a vendored SDK snapshot directory against
 * its own `sdk-manifest.sha256` lockfile (catches local edits, missing files,
 * unlisted files, or symlinks inside `vendor/phytory-pack-sdk/`).
 */
export function verifyVendoredSdkIntegrity(vendorDir) {
  const absDir = resolve(vendorDir);
  const errors = [];
  if (!existsSync(absDir)) {
    return { ok: false, fileCount: 0, errors: [`Vendored SDK directory not found: ${absDir}`] };
  }
  const manifestPath = join(absDir, 'sdk-manifest.sha256');
  if (!existsSync(manifestPath)) {
    return { ok: false, fileCount: 0, errors: ['Missing sdk-manifest.sha256 in vendored SDK snapshot'] };
  }

  const rawManifest = readFileSync(manifestPath, 'utf8');
  const expected = new Map();
  const lines = rawManifest.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const m = /^([a-f0-9]{64})  (.+)$/.exec(trimmed);
    if (!m) {
      errors.push(`Malformed sdk-manifest.sha256 line ${i + 1}`);
      continue;
    }
    const [, digest, relPath] = m;
    if (relPath === 'sdk-manifest.sha256' || relPath.includes('..') || relPath.startsWith('/')) {
      errors.push(`Invalid sdk-manifest.sha256 entry path: ${relPath}`);
      continue;
    }
    if (expected.has(relPath)) {
      errors.push(`Duplicate sdk-manifest.sha256 entry: ${relPath}`);
      continue;
    }
    expected.set(relPath, digest);
  }

  const actualFiles = new Set();
  const walk = (dir, prefix) => {
    const names = readdirSync(dir).sort(comparePosixCodePoint);
    for (const name of names) {
      const full = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const lst = lstatSync(full);
      if (lst.isSymbolicLink()) {
        errors.push(`Symlink forbidden inside vendored SDK snapshot: ${rel}`);
        continue;
      }
      if (lst.isDirectory()) {
        walk(full, rel);
      } else if (lst.isFile()) {
        if (rel === 'sdk-manifest.sha256') continue;
        actualFiles.add(rel);
      }
    }
  };
  walk(absDir, '');

  for (const [relPath, expectedHex] of expected.entries()) {
    if (!actualFiles.has(relPath)) {
      errors.push(`Vendored SDK snapshot missing file listed in sdk-manifest.sha256: ${relPath}`);
      continue;
    }
    const actualHex = sha256Hex(readFileSync(join(absDir, relPath)));
    if (actualHex !== expectedHex) {
      errors.push(`Vendored SDK snapshot SHA-256 mismatch for ${relPath}`);
    }
  }

  for (const relPath of actualFiles) {
    if (!expected.has(relPath)) {
      errors.push(`Vendored SDK snapshot contains unlisted file: ${relPath}`);
    }
  }

  return {
    ok: errors.length === 0 && expected.size > 0,
    fileCount: expected.size,
    errors: expected.size === 0 && errors.length === 0 ? ['sdk-manifest.sha256 lists zero files'] : errors,
  };
}

/**
 * Run unified hygiene verification for a Phytory Domain Pack repository.
 */
export function runPackHygieneCheck({
  repoRoot,
  nodeBin = process.execPath,
  requiredFiles = [],
  syntaxScanDirs = DEFAULT_HYGIENE_CONFIG.syntaxScanDirs,
  textHygieneDirs = DEFAULT_HYGIENE_CONFIG.textHygieneDirs,
  binaryScanDirs = DEFAULT_HYGIENE_CONFIG.binaryScanDirs,
  mcpScanDirs = DEFAULT_HYGIENE_CONFIG.mcpScanDirs,
  skillsDir = DEFAULT_HYGIENE_CONFIG.skillsDir,
  panelDir = DEFAULT_HYGIENE_CONFIG.panelDir,
  vendorSdkDir = DEFAULT_HYGIENE_CONFIG.vendorSdkDir,
  requireVendoredSdk = false,
  checkPackageJson = true,
  extraForbiddenBinaryPattern = null,
  extraLinePatterns = [],
} = {}) {
  const root = resolve(repoRoot || process.cwd());
  const violations = [];
  const normPanelPrefix = panelDir ? `${toPosix(panelDir).replace(/^\/+|\/+$/g, '')}/` : 'pack/panel/';
  const normVendorSdkDir = vendorSdkDir ? toPosix(vendorSdkDir).replace(/^\/+|\/+$/g, '') : '';

  // 1. Required guardrail files
  for (const relGuardrail of requiredFiles) {
    if (!existsSync(join(root, relGuardrail))) {
      violations.push({
        rule: 'missing-guardrail',
        file: relGuardrail,
        line: 1,
        message: `Required repository guardrail file is missing: ${relGuardrail}`,
      });
    }
  }

  // 2. package.json zero-dependency (runtime + dev) & export integrity
  if (checkPackageJson) {
    const pkgPath = join(root, 'package.json');
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
        const depCount =
          pkg?.dependencies && typeof pkg.dependencies === 'object'
            ? Object.keys(pkg.dependencies).length
            : 0;
        const devDepCount =
          pkg?.devDependencies && typeof pkg.devDependencies === 'object'
            ? Object.keys(pkg.devDependencies).length
            : 0;
        if (depCount > 0 || devDepCount > 0) {
          violations.push({
            rule: 'zero-dep-violation',
            file: 'package.json',
            line: 1,
            message: `Domain pack must remain zero-dependency (dependencies=${depCount}, devDependencies=${devDepCount})`,
          });
        }
        if (pkg?.exports && typeof pkg.exports === 'object') {
          const inspectExport = (key, target) => {
            if (typeof target === 'string') {
              const absTarget = resolve(root, target);
              if (!existsSync(absTarget)) {
                violations.push({
                  rule: 'broken-package-export',
                  file: 'package.json',
                  line: 1,
                  message: `package.json exports["${key}"] target does not exist: ${target}`,
                });
              }
            } else if (target && typeof target === 'object') {
              for (const [subKey, subVal] of Object.entries(target)) {
                inspectExport(`${key}.${subKey}`, subVal);
              }
            }
          };
          for (const [k, v] of Object.entries(pkg.exports)) {
            inspectExport(k, v);
          }
        }
      } catch (err) {
        violations.push({
          rule: 'invalid-package-json',
          file: 'package.json',
          line: 1,
          message: `Invalid package.json: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
  }

  // 3. Syntax check BOTH .mjs and .js across src/scripts/tests/pack/vendor-sdk
  const scriptFiles = collectFilesByPredicate(root, syntaxScanDirs, (name) => {
    const ext = extname(name).toLowerCase();
    return ext === '.mjs' || ext === '.js';
  });
  let checkedMjs = 0;
  let checkedJs = 0;
  for (const { rel, full } of scriptFiles) {
    const ext = extname(rel).toLowerCase();
    if (ext === '.mjs') checkedMjs += 1;
    else checkedJs += 1;
    const syn = checkScriptSyntax(full, { nodeBin });
    if (!syn.ok) {
      violations.push({
        rule: 'syntax-error',
        file: rel,
        line: 1,
        message: syn.message,
      });
    }
  }

  // 4. Native binaries (+ optional extra binary/source pattern e.g. GPL isolation)
  const forbiddenBinaries = collectFilesByPredicate(
    root,
    binaryScanDirs,
    (name, rel) =>
      NATIVE_BINARY_EXT_RE.test(rel) ||
      (extraForbiddenBinaryPattern instanceof RegExp && extraForbiddenBinaryPattern.test(name)),
  );
  for (const { rel } of forbiddenBinaries) {
    violations.push({
      rule: 'forbidden-native-binary',
      file: rel,
      line: 1,
      message: `Forbidden native binary or disallowed compiled asset inside pure-asset pack repo: ${rel}`,
    });
  }

  // 5. Git tracked artifacts & tracked symlinks
  const trackedSymlinks = listTrackedSymlinks(root);
  for (const relFile of trackedSymlinks) {
    violations.push({
      rule: 'tracked-symlink',
      file: relFile,
      line: 1,
      message: `Git-tracked symlink is forbidden in domain pack repository: ${relFile}`,
    });
  }

  const tracked = listTrackedFiles(root);
  if (tracked) {
    for (const relFile of tracked) {
      for (const pat of FORBIDDEN_TRACKED_PATTERNS) {
        if (pat.re.test(relFile)) {
          violations.push({
            rule: 'forbidden-tracked-file',
            file: relFile,
            line: 1,
            message: `Forbidden tracked file (${pat.label}): ${relFile}`,
          });
          break;
        }
      }
    }
  }

  // 6. Text hygiene + full isolated panel offline/sandbox checks (including pack/panel/vendor/**)
  const linePatterns = [...DEFAULT_LINE_HYGIENE_PATTERNS, ...extraLinePatterns];
  const textFiles = collectFilesByPredicate(root, textHygieneDirs, (name) =>
    TEXT_EXTENSIONS.has(extname(name).toLowerCase()),
  );
  if (existsSync(join(root, 'README.md'))) {
    textFiles.unshift({ rel: 'README.md', full: join(root, 'README.md') });
  }

  for (const { rel, full } of textFiles) {
    if (!existsSync(full) || !statSync(full).isFile()) continue;
    const rawText = readFileSync(full, 'utf8');
    const lines = rawText.split(/\r?\n/);
    const isPanelFile = rel.startsWith(normPanelPrefix);
    const ext = extname(rel).toLowerCase();

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!isLineHygieneExempt(rel, line, normVendorSdkDir)) {
        for (const pat of linePatterns) {
          if (pat.re.test(line)) {
            violations.push({
              rule: 'path-or-host-hygiene',
              file: rel,
              line: i + 1,
              message: `Disallowed host or personal path (${pat.label})`,
            });
            break;
          }
        }
      }

      if (isPanelFile) {
        if (PANEL_CDN_RE.test(line)) {
          violations.push({
            rule: 'panel-offline-cdn',
            file: rel,
            line: i + 1,
            message: 'Isolated panel must remain 100% offline with zero external CDN URLs',
          });
        }
        if (PANEL_OPAQUE_ORIGIN_BUG_RE.test(line)) {
          violations.push({
            rule: 'panel-opaque-origin-bug',
            file: rel,
            line: i + 1,
            message: 'Isolated panel must check event.source === window.parent, not event.origin !== window.location.origin',
          });
        }
        if (PANEL_LOCALSTORAGE_RE.test(line)) {
          violations.push({
            rule: 'panel-localstorage-forbidden',
            file: rel,
            line: i + 1,
            message: 'Isolated panel must not use localStorage under opaque iframe origin',
          });
        }
      }
    }

    if (isPanelFile && (ext === '.html' || ext === '.htm')) {
      for (const sv of validatePanelHtmlScripts(rawText)) {
        violations.push({
          rule: sv.rule,
          file: rel,
          line: sv.line,
          message: sv.message,
        });
      }
    }
  }

  // 7. Reserved MIT Base symbol check on pack/skills/*/SKILL.md
  if (skillsDir) {
    const absSkillsDir = join(root, skillsDir);
    if (existsSync(absSkillsDir) && statSync(absSkillsDir).isDirectory()) {
      const skillMdFiles = collectFilesByPredicate(root, [skillsDir], (name) => name === 'SKILL.md');
      for (const { rel, full } of skillMdFiles) {
        const parsed = parseMarkdownFrontmatter(readFileSync(full, 'utf8'));
        if (!parsed.ok) {
          violations.push({
            rule: 'invalid-skill-frontmatter',
            file: rel,
            line: parsed.error?.line ?? 1,
            message: `Invalid YAML frontmatter: ${parsed.error?.message}`,
          });
          continue;
        }
        const skillName = typeof parsed.frontmatter?.name === 'string' ? parsed.frontmatter.name.trim() : '';
        if (skillName) {
          const reservedReason = getReservedSkillNameReason(skillName);
          if (reservedReason) {
            violations.push({
              rule: 'reserved-skill-name',
              file: rel,
              line: 1,
              message: reservedReason,
            });
          }
        }
      }
    }
  }

  // 8. Archive-scoped sibling MCP import check (rejects escapes & external npm deps;
  //    exempts the canonical 1-line dev re-export stub for `mcp-stdio-runtime.mjs`
  //    which is replaced by canonical runtime bytes at packaging time per ADR-0024)
  for (const relMcpDir of mcpScanDirs) {
    const absMcpDir = join(root, relMcpDir);
    if (!existsSync(absMcpDir) || !statSync(absMcpDir).isDirectory()) continue;
    const mcpFiles = collectFilesByPredicate(root, [relMcpDir], (name) => {
      const ext = extname(name).toLowerCase();
      return ext === '.mjs' || ext === '.js';
    });
    const normMcpDir = toPosix(relMcpDir).replace(/^\/+|\/+$/g, '');
    const runtimeRelPath = `${normMcpDir}/${SDK_MCP_STDIO_RUNTIME_FILENAME}`;
    const expectedStubBuf = normVendorSdkDir
      ? Buffer.from(
          renderSdkMcpRuntimeDevStub({
            vendorRelDir: normVendorSdkDir,
            mcpRuntimeRelPath: runtimeRelPath,
          }),
          'utf8',
        )
      : null;
    const entries = mcpFiles.map(({ rel, full }) => {
      const rawBuf = readFileSync(full);
      const isExpectedDevStub =
        rel === runtimeRelPath &&
        expectedStubBuf !== null &&
        Buffer.compare(rawBuf, expectedStubBuf) === 0;
      return {
        path: `mcp/${rel.slice(normMcpDir.length + 1)}`,
        repoRel: rel,
        content: isExpectedDevStub ? Buffer.alloc(0) : rawBuf,
      };
    });
    const repoRelByArchive = new Map(entries.map((e) => [e.path, e.repoRel]));
    const importErrors = validateMcpModuleImports(entries, { scopePrefix: 'mcp' });
    for (const err of importErrors) {
      violations.push({
        rule: 'mcp-import-violation',
        file: repoRelByArchive.get(err.relativePath) || err.relativePath,
        line: 1,
        code: err.code,
        message: err.message,
      });
    }
  }

  // 9. Vendored SDK snapshot manifest self-consistency check + sibling MCP runtime dev stub parity
  let checkedVendoredSdkFiles = 0;
  if (normVendorSdkDir) {
    const absVendorSdkDir = join(root, normVendorSdkDir);
    if (requireVendoredSdk || existsSync(absVendorSdkDir)) {
      const sdkCheck = verifyVendoredSdkIntegrity(absVendorSdkDir);
      checkedVendoredSdkFiles = sdkCheck.fileCount;
      if (!sdkCheck.ok) {
        for (const msg of sdkCheck.errors) {
          violations.push({
            rule: 'sdk-snapshot-tampered',
            file: `${normVendorSdkDir}/sdk-manifest.sha256`,
            line: 1,
            message: msg,
          });
        }
      }
      const vendoredMcpRuntimePath = join(absVendorSdkDir, SDK_MCP_STDIO_RUNTIME_FILENAME);
      if (existsSync(vendoredMcpRuntimePath) && statSync(vendoredMcpRuntimePath).isFile()) {
        for (const relMcpDir of mcpScanDirs) {
          const normMcpDir = toPosix(relMcpDir).replace(/^\/+|\/+$/g, '');
          const runtimeRelPath = `${normMcpDir}/${SDK_MCP_STDIO_RUNTIME_FILENAME}`;
          const siblingRuntimePath = join(root, runtimeRelPath);
          if (!existsSync(siblingRuntimePath)) continue;
          const siblingLst = lstatSync(siblingRuntimePath);
          if (siblingLst.isSymbolicLink() || !siblingLst.isFile()) {
            violations.push({
              rule: 'mcp-runtime-drift',
              file: runtimeRelPath,
              line: 1,
              message: `Sibling MCP runtime must be a regular dev stub file re-exporting ${normVendorSdkDir}/${SDK_MCP_STDIO_RUNTIME_FILENAME}`,
            });
            continue;
          }
          const expectedStubText = renderSdkMcpRuntimeDevStub({
            vendorRelDir: normVendorSdkDir,
            mcpRuntimeRelPath: runtimeRelPath,
          });
          const expectedSha = sha256Hex(Buffer.from(expectedStubText, 'utf8'));
          const actualSha = sha256Hex(readFileSync(siblingRuntimePath));
          if (actualSha !== expectedSha) {
            violations.push({
              rule: 'mcp-runtime-drift',
              file: runtimeRelPath,
              line: 1,
              message: `Sibling ${runtimeRelPath} must match the canonical 1-line dev re-export stub pointing to ${normVendorSdkDir}/${SDK_MCP_STDIO_RUNTIME_FILENAME} (re-sync via sync-sdk.mjs)`,
            });
          }
        }
      }
    }
  }

  return {
    ok: violations.length === 0,
    checkedMjs,
    checkedJs,
    checkedScriptFiles: scriptFiles.length,
    checkedTextFiles: textFiles.length,
    checkedTracked: tracked ? tracked.length : 0,
    checkedVendoredSdkFiles,
    violations,
  };
}
