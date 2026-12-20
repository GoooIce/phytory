#!/usr/bin/env node
/**
 * Base Domain-Isolation & Safety Compliance Gate (#328, D1; #289).
 *
 * Gate membership:
 *   - Runs in `make check-compliance` (and `make check`) as well as `.github/workflows/ci.yml`.
 *   - Enforced strictly (exit 1 on any violation); pass `--report-only` for non-failing diagnostics.
 *
 * Scans the universal Phytory base target surface for:
 *   1. network-private-host           - RFC1918 (192.168/10/172.16-31), Tailscale CGNAT (100.64-127), link-local (169.254), private remote endpoints (.local/.internal/.corp/.lan/.ts.net/.home.arpa), personal home paths
 *   2. cross-layer-relation-import    - references or imports to relation-plugin/
 *   3. maize-domain-hardcode          - maize identifiers, dataset/figure-4f strings, relation presets, :8014, /relation-evidence/api
 *   4. secret-browser-storage         - localStorage reading/writing thoughtdag.providers or thoughtdag.judge
 *   5. legacy-hl-terminology          - retired HL / HL Skills / /ask-hl / [route-step:...] / propose_canvas_drafts / legacy consultation & opportunity protocols
 *   6. phytory-skills-ledger-isolation - Phytory Skills (.dsh/skills/) and canvas planning code must never write to /api/human-records or /api/human-decisions (ADR-0002)
 *   7. domain-neutral-base            - Retired domain defaults, routes, projections and styles stay out of base UI/desktop source (ADR-0008)
 *   8. tracked-symlink                - Git-tracked symlinks (e.g. accidental `make worktree-deps` `.venv`/`node_modules` symlinks) are disallowed
 *   9. bio-domain-hardcode            - Bioinformatics mode, MCP tool, and private bio pack identifiers stay out of base code & neutral fixtures (#165)
 *  10. private-skill-source           - External private skill repository identifiers (codar, speedai, diagram-to-pptx, scientific-skills) stay out of base (#165)
 *  11. duplicate-adr-prefix           - Architecture decision records in docs/adr/ must have unique 4-digit numeric prefixes
 *  12. upstream-brand-leak            - User-facing first-party UI and desktop shell surfaces stay under Phytory branding (no DeepSeek Harness / DSH Computer Use / MiniSkydive leaks)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const BASE_TARGET_PATHS = Object.freeze({
  protocolsDir: 'packages/workbench-protocols/src',
  workbenchSrcDir: 'workbench/src',
  workbenchDshDir: 'workbench/dsh',
  desktopSrcDir: 'apps/desktop/src',
  desktopShellDir: 'apps/desktop/shell',
  packagingRuntimeDir: 'packaging/python-runtime',
  packagingFormaRuntimeDir: 'packaging/forma-runtime',
  adrDir: 'docs/adr',
  pipelineDir: 'pipeline',
  pythonModules: Object.freeze([
    'pipeline/stat_charts.py',
    'pipeline/dsh_invocation.py',
    'pipeline/workbench_overlay.py',
    'pipeline/workbench_launcher.py',
  ]),
  skillsDir: '.dsh/skills',
  skillDirs: Object.freeze([
    '.dsh/skills',
  ]),
});

const SKIP_DIRS = new Set([
  'node_modules',
  '__pycache__',
  '.git',
  '.pytest_cache',
  '.venv',
  'dist',
  'build',
]);

const BINARY_EXTENSIONS = new Set([
  '.pyc', '.pyo', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.svgz',
  '.woff', '.woff2', '.ttf', '.eot', '.pdf', '.zip', '.gz', '.tar', '.xz',
  '.glb', '.wasm', '.bin',
  '.duckdb', '.sqlite', '.sqlite3', '.so', '.dylib', '.dll', '.pyd', '.exe', '.node',
]);

const DOMAIN_NEUTRAL_BASE_RE = /\b(?:B73\s*\/\s*AGPv4|GwasRoute|RsiRoute|ManhattanPlot|rowsFromGwas|gwasRowsFromVariants|previewGwas|DEFAULT_GWAS_READING|GWAS_TYPES)\b|\bwb-(?:gwas|rsi|manhattan)(?:-[a-z0-9-]+)?\b/i;

const MAIZE_HARDCODE_PATTERNS = [
  { label: 'Zm00001d', re: /Zm00001d/ },
  { label: 'ZmHSP40', re: /ZmHSP40/ },
  { label: 'M351T397', re: /M351T397/ },
  { label: 'M166T764', re: /M166T764/ },
  { label: 'M129T231', re: /M129T231/ },
  { label: 'Norbergenin', re: /Norbergenin/ },
  { label: 'PI586719', re: /PI586719/ },
  { label: 'CHZM10041', re: /CHZM10041/ },
  { label: 'ASV37', re: /ASV37/ },
  { label: 'figure-4f', re: /figure-4f/ },
  { label: 'relation-research', re: /relation-research/ },
  { label: 'relation-agent', re: /relation-agent/ },
  { label: 'relation-investigation', re: /relation-investigation/ },
  { label: 'relation-comparison', re: /relation-comparison/ },
  { label: '127.0.0.1:8014', re: /127\.0\.0\.1:8014/ },
  { label: ':8014', re: /:8014\b|(?:port|PORT)\s*[:=]\s*8014\b/ },
  { label: '/relation-evidence/api', re: /\/relation-evidence\/api/ },
];

const BIO_HARDCODE_PATTERNS = [
  { label: 'bioinformatics-mode', re: /\bbioinformatics[-_]mode\b/i },
  { label: 'bio_public_data', re: /\bbio[-_]public[-_]data\b/i },
  { label: 'bio_gene_lookup', re: /\bbio[-_]gene[-_]lookup\b/i },
  { label: 'bio_literature_quick_lookup', re: /\bbio[-_]literature[-_]quick[-_]lookup\b/i },
  { label: 'phytory-bio-pack', re: /\bphytory[-_]bio[-_]pack\b/i },
  { label: 'bio_domain_pack', re: /\bbio[-_]domain[-_]pack\b/i },
  { label: 'bio_mcp_server', re: /\bbio[-_]mcp[-_]server\b/i },
  { label: 'bio_quick_tasks', re: /\bbio[-_]quick[-_]tasks\b/i },
];

const PRIVATE_SKILL_SOURCE_PATTERNS = [
  { label: 'codar', re: /\bcodar\b/i },
  { label: 'speedai', re: /\bspeedai\b/i },
  { label: 'diagram-to-pptx', re: /\bdiagram[-_]to[-_]pptx\b/i },
  { label: 'claude-scientific-skills', re: /\bclaude[-_]scientific[-_]skills\b/i },
  { label: 'k-dense-ai', re: /\bk-dense-ai\b/i },
  { label: 'scientific-skills', re: /\bscientific[-_]skills\b/i },
];

const UPSTREAM_BRAND_LEAK_PATTERNS = [
  { label: 'DeepSeek Harness', re: /\bDeepSeek\s+Harness\b/i },
  { label: 'DSH Computer Use', re: /\bDSH\s+Computer\s+Use\b/i },
  { label: 'MiniSkydive', re: /\bMiniSkydive\b/i },
];

const NETWORK_HOST_PATTERNS = [
  { label: 'private IP 192.168.x.x', re: /192\.168\.\d+\.\d+/ },
  { label: 'private IP 10.x.x.x', re: /(?<![0-9.])10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/ },
  { label: 'private IP 172.16-31.x.x', re: /(?<![0-9.])172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}\b/ },
  { label: 'Tailscale / CGNAT IP 100.64-127.x.x', re: /(?<![0-9.])100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/ },
  { label: 'link-local IP 169.254.x.x', re: /(?<![0-9.])169\.254\.\d{1,3}\.\d{1,3}\b/ },
  { label: 'devnas.local', re: /\bdevnas\.local\b/i },
  { label: 'dev.local', re: /\bdev\.local\b/i },
  {
    label: 'private remote endpoint URL',
    re: /\b(?:https?|wss?|ssh):\/\/(?:[^/\s:@"'`]+@)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:local|internal|corp|lan|ts\.net|home\.arpa)(?::\d+)?(?:\/|\b)/i,
  },
  {
    label: 'private Tailscale/home.arpa host',
    re: /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:ts\.net|home\.arpa)\b/i,
  },
  {
    label: 'private internal hostname',
    re: /\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\.(?:internal|corp|lan)\b/i,
  },
  { label: '/Users/<user>/', re: /\/Users\/(?!example\b)[A-Za-z0-9._-]+\// },
  { label: '/home/<user>/', re: /\/home\/(?!example\b)[A-Za-z0-9._-]+\// },
  { label: 'Windows C:\\Users\\<user>\\', re: /C:\\{1,2}Users\\{1,2}(?!example(?:\\|$))[A-Za-z0-9._-]+\\{1,2}/i },
];

const LEGACY_HL_PATTERNS = [
  { label: '/ask-hl', re: /\/ask-hl\b|\bask-hl\b/i },
  { label: 'HL Skills', re: /\bHL\s+Skills?\b|HL\s*技能/i },
  { label: 'HL abbreviation', re: /\bHL\b/ },
  { label: '[route-step: ...]', re: /\[route-step:/i },
  { label: 'propose_canvas_drafts', re: /\bpropose_canvas_drafts\b/ },
  { label: 'research-consultation.v1', re: /research-consultation\.v1/ },
  { label: 'research-opportunity.v1', re: /research-opportunity\.v1/ },
];

const LEDGER_API_RE = /\/api\/human-(?:records|decisions)\b/;
const LEDGER_CLIENT_IMPORT_RE = /(?:^|[\s'"])(?:\.{1,2}\/)+(?:lib\/)?hypothesis\/human-(?:records|decisions)(?:\.[cm]?[jt]s)?\b/;
const LEDGER_PROHIBITION_RE = /(?:严禁|禁止|绝不|不得|never|must\s+not|do\s+not|forbid|prohibit)/i;
const LEDGER_WRITE_INVOCATION_RE = /\b(?:POST|PUT|PATCH|curl|fetch)\b|\bendpoint\b|=\s*['"`]\/api\/human-(?:records|decisions)/i;

function isLedgerIsolatedSurface(relFile) {
  if (
    relFile === 'workbench/src/lib/hypothesis/human-records.ts'
    || relFile === 'workbench/src/lib/hypothesis/human-decisions.ts'
    || relFile === 'packages/workbench-protocols/src/human-ledger-core.mjs'
  ) {
    return false;
  }
  return (
    relFile.startsWith('.dsh/skills/')
    || relFile.startsWith('workbench/src/canvas/')
    || relFile.startsWith('workbench/src/session/')
    || relFile.startsWith('workbench/src/evidence/')
    || relFile.startsWith('workbench/src/academic/')
    || relFile.startsWith('workbench/src/lib/academic/')
    || relFile.startsWith('workbench/src/lib/canvas-')
    || relFile.startsWith('workbench/src/lib/session-')
    || relFile === 'workbench/src/store.ts'
    || relFile.startsWith('workbench/dsh/')
    || relFile.startsWith('apps/desktop/src/')
  );
}

function isAllowedLedgerProhibitionLine(relFile, line, prevLine = '') {
  const trimmed = line.trim();
  if (LEDGER_WRITE_INVOCATION_RE.test(trimmed)) return false;
  const isCommentLine = trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*');
  const prevTrimmed = prevLine.trim();
  const prevIsCommentLine = prevTrimmed.startsWith('//') || prevTrimmed.startsWith('*') || prevTrimmed.startsWith('/*');
  const combined = isCommentLine && prevIsCommentLine ? `${prevTrimmed} ${trimmed}` : trimmed;
  if (!LEDGER_PROHIBITION_RE.test(combined)) return false;
  if (relFile.endsWith('.md')) return true;
  if (isCommentLine) return true;
  if (relFile.startsWith('workbench/src/lib/academic/') && /^['"`].*(?:严禁|禁止|绝不)/.test(trimmed)) return true;
  return false;
}

function toPosix(relPath) {
  return relPath.split('\\').join('/');
}

function trimSnippet(line) {
  const trimmed = line.trim();
  return trimmed.length > 240 ? `${trimmed.slice(0, 237)}...` : trimmed;
}

function shouldExcludeFile(relFile) {
  const posix = toPosix(relFile);
  const ext = extname(posix).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) return true;

  const inWorkbenchSrc = posix === BASE_TARGET_PATHS.workbenchSrcDir || posix.startsWith(`${BASE_TARGET_PATHS.workbenchSrcDir}/`);
  if (inWorkbenchSrc && (posix.endsWith('.test.ts') || posix.endsWith('.test.tsx'))) {
    return true;
  }
  const inWorkbenchDsh = posix === BASE_TARGET_PATHS.workbenchDshDir || posix.startsWith(`${BASE_TARGET_PATHS.workbenchDshDir}/`);
  if (inWorkbenchDsh && posix.endsWith('.test.mjs')) {
    return true;
  }
  if (posix === 'apps/desktop/shell/shell.css') {
    return true;
  }
  return false;
}

function collectFilesFromTarget(root, targetRel, outFiles) {
  const abs = resolve(root, targetRel);
  if (!existsSync(abs)) return;
  const st = statSync(abs);
  if (st.isFile()) {
    const rel = toPosix(relative(root, abs));
    if (!shouldExcludeFile(rel)) outFiles.add(abs);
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
        if (!shouldExcludeFile(rel)) outFiles.add(full);
      }
    }
  }
}

function isRedactionExempt(relFile, line) {
  if (line.includes('compliance-ignore: redaction-pattern')) return true;
  if (/\/\\\/(?:Users|home)\\\//.test(line)) return true;
  if (relFile === 'workbench/src/lib/evidence/audit.ts' && /Users\[\\\\\/\]/i.test(line)) return true;
  return false;
}

function isUserFacingBrandSurface(relFile) {
  return (
    relFile.startsWith(`${BASE_TARGET_PATHS.workbenchSrcDir}/`)
    || relFile.startsWith(`${BASE_TARGET_PATHS.desktopSrcDir}/`)
    || relFile.startsWith(`${BASE_TARGET_PATHS.desktopShellDir}/`)
  );
}

function isBrandLeakExempt(line) {
  return (
    line.includes('compliance-ignore: brand-rewrite')
    || line.includes('compliance-ignore: upstream-attribution')
  );
}

function scanSourceFile(root, absFile, violations) {
  const relFile = toPosix(relative(root, absFile));
  const raw = readFileSync(absFile, 'utf8');
  const lines = raw.split(/\r?\n/);
  const domainNeutralBase = relFile.startsWith(`${BASE_TARGET_PATHS.workbenchSrcDir}/`)
    || relFile.startsWith(`${BASE_TARGET_PATHS.desktopSrcDir}/`)
    || relFile.startsWith(`${BASE_TARGET_PATHS.protocolsDir}/`)
    || relFile.startsWith(`${BASE_TARGET_PATHS.workbenchDshDir}/`);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNo = i + 1;
    const snippet = trimSnippet(line);

    if (domainNeutralBase && DOMAIN_NEUTRAL_BASE_RE.test(line)) {
      violations.push({
        rule: 'domain-neutral-base',
        file: relFile,
        line: lineNo,
        snippet,
        message: 'ADR-0008: domain-specific defaults, routes, projections and styles belong in local domain packs',
      });
    }

    // 1. network-private-host
    if (!isRedactionExempt(relFile, line)) {
      for (const pattern of NETWORK_HOST_PATTERNS) {
        if (pattern.re.test(line)) {
          violations.push({
            rule: 'network-private-host',
            file: relFile,
            line: lineNo,
            snippet,
            message: `Private network host or personal path detected (${pattern.label})`,
          });
          break;
        }
      }
    }

    // 3. cross-layer-relation-import
    if (line.includes('relation-plugin/')) {
      violations.push({
        rule: 'cross-layer-relation-import',
        file: relFile,
        line: lineNo,
        snippet,
        message: 'Cross-layer reference or import to relation-plugin/ in base source',
      });
    }

    // 4. maize-domain-hardcode
    for (const pattern of MAIZE_HARDCODE_PATTERNS) {
      if (pattern.re.test(line)) {
        violations.push({
          rule: 'maize-domain-hardcode',
          file: relFile,
          line: lineNo,
          snippet,
          message: `Maize domain hardcode detected (${pattern.label})`,
        });
        break;
      }
    }

    // 5. secret-browser-storage
    const singleLineSecret = /\blocalStorage\b.*thoughtdag\.(?:providers|judge)\b/.test(line);
    const twoLineSecret =
      !singleLineSecret &&
      /\blocalStorage\b/.test(line) &&
      i + 1 < lines.length &&
      /\blocalStorage\b[\s\S]{0,120}?thoughtdag\.(?:providers|judge)\b/.test(`${line}\n${lines[i + 1]}`);
    if (singleLineSecret || twoLineSecret) {
      violations.push({
        rule: 'secret-browser-storage',
        file: relFile,
        line: lineNo,
        snippet,
        message: 'Browser localStorage reads or writes thoughtdag.providers or thoughtdag.judge',
      });
    }

    // 6. legacy-hl-terminology
    for (const pattern of LEGACY_HL_PATTERNS) {
      if (pattern.re.test(line)) {
        violations.push({
          rule: 'legacy-hl-terminology',
          file: relFile,
          line: lineNo,
          snippet,
          message: `Retired HL / /ask-hl or legacy planning reference detected (${pattern.label})`,
        });
        break;
      }
    }

    // 7. phytory-skills-ledger-isolation (ADR-0002)
    if (isLedgerIsolatedSurface(relFile)) {
      const mentionsLedgerApi = LEDGER_API_RE.test(line);
      const importsLedgerClient = LEDGER_CLIENT_IMPORT_RE.test(line);
      const prevLine = i > 0 ? lines[i - 1] : '';
      if (importsLedgerClient || (mentionsLedgerApi && !isAllowedLedgerProhibitionLine(relFile, line, prevLine))) {
        violations.push({
          rule: 'phytory-skills-ledger-isolation',
          file: relFile,
          line: lineNo,
          snippet,
          message: 'Phytory Skills and canvas planning code must not write to /api/human-records or /api/human-decisions (ADR-0002)',
        });
      }
    }

    // 11. bio-domain-hardcode (#165)
    for (const pattern of BIO_HARDCODE_PATTERNS) {
      if (pattern.re.test(line)) {
        violations.push({
          rule: 'bio-domain-hardcode',
          file: relFile,
          line: lineNo,
          snippet,
          message: `Bioinformatics domain hardcode detected in MIT base (${pattern.label})`,
        });
        break;
      }
    }

    // 12. private-skill-source (#165)
    for (const pattern of PRIVATE_SKILL_SOURCE_PATTERNS) {
      if (pattern.re.test(line)) {
        violations.push({
          rule: 'private-skill-source',
          file: relFile,
          line: lineNo,
          snippet,
          message: `External private skill repository identifier detected in MIT base (${pattern.label})`,
        });
        break;
      }
    }

    // 13. upstream-brand-leak (user-facing brand consistency)
    if (isUserFacingBrandSurface(relFile) && !isBrandLeakExempt(line)) {
      for (const pattern of UPSTREAM_BRAND_LEAK_PATTERNS) {
        if (pattern.re.test(line)) {
          violations.push({
            rule: 'upstream-brand-leak',
            file: relFile,
            line: lineNo,
            snippet,
            message: `Upstream brand name exposed on first-party surface (${pattern.label}); rebrand to Phytory / 禾络 or mark explicit attribution`,
          });
          break;
        }
      }
    }
  }
}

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

function scanTrackedSymlinks(root, violations) {
  if (!existsSync(join(root, '.git'))) return;
  try {
    const out = execFileSync('git', ['ls-files', '-s'], {
      cwd: root,
      env: cleanGitEnv(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const line of out.split(/\r?\n/)) {
      if (!line.startsWith('120000 ')) continue;
      const tabIdx = line.indexOf('\t');
      const relFile = tabIdx >= 0 ? line.slice(tabIdx + 1).trim() : line.trim();
      violations.push({
        rule: 'tracked-symlink',
        file: relFile,
        line: 1,
        snippet: line.trim(),
        message: 'Git-tracked symlink detected (never commit worktree dependency symlinks like .venv or node_modules)',
      });
    }
  } catch {
    /* ignore when git is unavailable or root is not a git worktree */
  }
}

const ADR_PREFIX_RE = /^(\d{4})(?=[-.])/;

function scanDuplicateAdrPrefixes(root, violations) {
  const adrDir = join(root, BASE_TARGET_PATHS.adrDir);
  if (!existsSync(adrDir)) return 0;

  let entries;
  try {
    entries = readdirSync(adrDir, { withFileTypes: true });
  } catch {
    return 0;
  }

  const byPrefix = new Map();
  let checked = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const match = ADR_PREFIX_RE.exec(entry.name);
    if (!match) continue;
    checked += 1;
    const prefix = match[1];
    const list = byPrefix.get(prefix) || [];
    list.push(entry.name);
    byPrefix.set(prefix, list);
  }

  for (const [prefix, files] of [...byPrefix.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (files.length <= 1) continue;
    files.sort();
    violations.push({
      rule: 'duplicate-adr-prefix',
      file: BASE_TARGET_PATHS.adrDir,
      line: 1,
      snippet: files.join(', '),
      message: `Duplicate 4-digit ADR prefix "${prefix}" in ${BASE_TARGET_PATHS.adrDir}/; assign unique sequential ADR numbers`,
    });
  }
  return checked;
}

export function scanBaseCompliance({ root = SCRIPT_REPO_ROOT, scope } = {}) {
  const resolvedRoot = resolve(root);
  const sourceTargets = Array.isArray(scope) && scope.length > 0
    ? scope
    : [
        BASE_TARGET_PATHS.protocolsDir,
        BASE_TARGET_PATHS.workbenchSrcDir,
        BASE_TARGET_PATHS.workbenchDshDir,
        BASE_TARGET_PATHS.desktopSrcDir,
        BASE_TARGET_PATHS.desktopShellDir,
        BASE_TARGET_PATHS.packagingRuntimeDir,
        BASE_TARGET_PATHS.packagingFormaRuntimeDir,
        BASE_TARGET_PATHS.pipelineDir,
        ...BASE_TARGET_PATHS.pythonModules,
        ...BASE_TARGET_PATHS.skillDirs,
      ];

  const files = new Set();
  for (const target of sourceTargets) {
    collectFilesFromTarget(resolvedRoot, target, files);
  }

  const violations = [];
  for (const absFile of [...files].sort()) {
    scanSourceFile(resolvedRoot, absFile, violations);
  }
  if (!Array.isArray(scope) || scope.length === 0) {
    scanTrackedSymlinks(resolvedRoot, violations);
    scanDuplicateAdrPrefixes(resolvedRoot, violations);
  } else if (
    scope.some((item) => {
      const normalized = toPosix(item);
      return normalized === BASE_TARGET_PATHS.adrDir || normalized.startsWith(`${BASE_TARGET_PATHS.adrDir}/`);
    })
  ) {
    scanDuplicateAdrPrefixes(resolvedRoot, violations);
  }

  return {
    ok: violations.length === 0,
    root: resolvedRoot,
    scannedFiles: files.size,
    violations,
  };
}

function parseCliArgs(argv) {
  const options = {
    root: SCRIPT_REPO_ROOT,
    scope: undefined,
    json: false,
    reportOnly: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      options.json = true;
    } else if (arg === '--report-only') {
      options.reportOnly = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--root') {
      options.root = resolve(argv[++i] || '.');
    } else if (arg.startsWith('--root=')) {
      options.root = resolve(arg.slice('--root='.length));
    } else if (arg === '--scope') {
      const val = argv[++i] || '';
      options.scope = val.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg.startsWith('--scope=')) {
      options.scope = arg.slice('--scope='.length).split(',').map((s) => s.trim()).filter(Boolean);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  return options;
}

function formatTextReport(result) {
  const counts = {};
  for (const v of result.violations) {
    counts[v.rule] = (counts[v.rule] || 0) + 1;
  }
  const lines = [
    `[base-compliance] root=${result.root} files=${result.scannedFiles} violations=${result.violations.length}`,
  ];
  for (const [rule, count] of Object.entries(counts)) {
    lines.push(`  - ${rule}: ${count}`);
  }
  for (const v of result.violations) {
    lines.push(`  ${v.file}:${v.line} [${v.rule}] ${v.message} | ${v.snippet}`);
  }
  return lines.join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    if (args.help) {
      console.log('Usage: node scripts/check_base_compliance.mjs [--root <dir>] [--scope <p1,p2>] [--json] [--report-only]');
      process.exit(0);
    }
    const result = scanBaseCompliance({ root: args.root, scope: args.scope });
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(formatTextReport(result));
    }
    if (!result.ok && !args.reportOnly) {
      process.exit(1);
    }
    process.exit(0);
  } catch (error) {
    console.error(`[base-compliance] error: ${error.message}`);
    process.exit(2);
  }
}
