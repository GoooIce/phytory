#!/usr/bin/env node
/**
 * Base OSS / IP / Domain-Isolation Compliance Gate (#328, D1).
 *
 * Gate membership:
 *   - Runs in `make check-compliance` (and `make check`) as well as `.github/workflows/ci.yml`.
 *   - Enforced strictly (exit 1 on any violation); pass `--report-only` for non-failing diagnostics.
 * Prerequisites:
 *   - `workbench/node_modules` (optional fallback for lockfile entries missing `license`)
 *   - `.venv/lib/python*\/site-packages` (optional METADATA license check)
 *
 * Scans the universal Phytory base target surface for:
 *   1. license-forbidden           - Non-OSI / MIT-incompatible deps (GPL/LGPL/AGPL/CC-BY-NC/SSPL/BSL/etc.),
 *                                    plus CC BY-NC / ARS / copyleft headers in source, skills & vendor LICENSE
 *   2. network-private-host        - RFC1918 (192.168/10/172.16-31), Tailscale CGNAT (100.64-127), link-local (169.254), private remote endpoints (.local/.internal/.corp/.lan/.ts.net/.home.arpa), personal home paths
 *   3. cross-layer-relation-import - references or imports to relation-plugin/
 *   4. maize-domain-hardcode          - maize identifiers, dataset/figure-4f strings, relation presets, :8014, /relation-evidence/api
 *   5. secret-browser-storage         - localStorage reading/writing thoughtdag.providers or thoughtdag.judge
 *   6. legacy-hl-terminology          - retired HL / HL Skills / /ask-hl / [route-step:...] / propose_canvas_drafts / legacy consultation & opportunity protocols
 *   7. phytory-skills-ledger-isolation - Phytory Skills (.dsh/skills/) and canvas planning code must never write to /api/human-records or /api/human-decisions (ADR-0002)
 *   8. license-attribution         - Upstream dsh identity, copyright and MIT terms remain in third-party notices
 *   9. domain-neutral-base         - Retired domain defaults, routes, projections and styles stay out of base UI/desktop source (ADR-0008)
 *  10. tracked-symlink             - Git-tracked symlinks (e.g. accidental `make worktree-deps` `.venv`/`node_modules` symlinks) are disallowed
 *  11. bio-domain-hardcode         - Bioinformatics mode, MCP tool, and private bio pack identifiers stay out of MIT base code & neutral fixtures (#165)
 *  12. private-skill-source        - External private skill repository identifiers (codar, speedai, diagram-to-pptx, scientific-skills) stay out of MIT base (#165)
 *  13. duplicate-adr-prefix        - Architecture decision records in docs/adr/ must have unique 4-digit numeric prefixes
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const BASE_TARGET_PATHS = Object.freeze({
  protocolsDir: 'packages/workbench-protocols/src',
  domainPackSdkDir: 'packages/domain-pack-sdk/src',
  workbenchSrcDir: 'workbench/src',
  workbenchDshDir: 'workbench/dsh',
  desktopSrcDir: 'apps/desktop/src',
  smokePackDir: 'fixtures/smoke-fixture-pack',
  packagingRuntimeDir: 'packaging/python-runtime',
  packagingFormaRuntimeDir: 'packaging/forma-runtime',
  formaStandaloneManifest: 'packaging/forma-runtime/forma-standalone.json',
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
  npmLockfile: 'workbench/package-lock.json',
  npmLockfiles: Object.freeze([
    { lockRel: 'workbench/package-lock.json', packageRootRel: 'workbench' },
    { lockRel: 'apps/desktop/package-lock.json', packageRootRel: 'apps/desktop' },
  ]),
  vendorLicenseFiles: Object.freeze([
    'vendor/thoughtdag/LICENSE',
  ]),
  pythonSitePackagesPattern: '.venv/lib/python*/site-packages',
  basePythonDeps: Object.freeze([
    'duckdb',
    'numpy',
    'pandas',
    'scipy',
    'scikit-learn',
    'fastapi',
    'uvicorn',
    'jsonschema',
    'python-docx',
    'openpyxl',
    'python-pptx',
    'Pillow',
    'lxml',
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

const FORBIDDEN_LICENSE_RE =
  /\b(?:A?GPL|LGPL)(?:v?\d[0-9.+A-Za-z-]*|-[0-9.+A-Za-z-]+)?\b|\b(?:CC-?BY-?NC(?:-[0-9.]+)?|BY-?NC(?:-[0-9.]+)?|SSPL(?:-[0-9.]+)?|BSL(?:-[0-9.]+)?|PROPRIETARY|UNLICENSED)\b/i;

const SOURCE_COPYLEFT_RE =
  /\b(?:A?GPL|LGPL|SSPL|BSL)-[0-9.]+\b|GNU\s+(?:Lesser\s+|Affero\s+)?General\s+Public\s+License/i;

const PERMISSIVE_OSI_LICENSES = new Set([
  'MIT',
  'MIT-CMU',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'BSD-1-Clause',
  'BSD',
  'Apache-2.0',
  '0BSD',
  'BlueOak-1.0.0',
  'Unlicense',
  'CC0-1.0',
  'Zlib',
  'PSF-2.0',
  'Python-2.0',
  'WTFPL',
  'CC-BY-4.0',
]);

const PERMISSIVE_CANONICAL = new Map(
  [...PERMISSIVE_OSI_LICENSES].map((id) => [id.toLowerCase(), id]),
);

// Explicit narrow allowlist for unmodified weak-copyleft transitive runtime
// dependencies pulled in by `@deepseek-ai/dsh` (`packaging/dsh-runtime/package-lock.json`).
// Keyed by exact lockfile package path -> exact approved SPDX expression so any
// new package or license change fails closed. Disclosed in THIRD_PARTY_NOTICES.md.
const DSH_RUNTIME_LICENSE_EXEMPTIONS = Object.freeze(new Map([
  ['node_modules/@deepseek-ai/libreoffice-kit', 'MPL-2.0'],
  ['node_modules/@deepseek-ai/libreoffice-kit-darwin-arm64', 'MPL-2.0'],
  ['node_modules/@deepseek-ai/libreoffice-kit-darwin-x64', 'MPL-2.0'],
  ['node_modules/@deepseek-ai/libreoffice-kit-wasm', 'MPL-2.0'],
  ['node_modules/@deepseek-ai/libreoffice-kit-win32-arm64', 'MPL-2.0'],
  ['node_modules/@deepseek-ai/libreoffice-kit-win32-x64', 'MPL-2.0'],
  ['node_modules/@img/sharp-libvips-darwin-arm64', 'LGPL-3.0-or-later'],
  ['node_modules/@img/sharp-libvips-darwin-x64', 'LGPL-3.0-or-later'],
  ['node_modules/@img/sharp-libvips-linux-arm', 'LGPL-3.0-or-later'],
  ['node_modules/@img/sharp-libvips-linux-arm64', 'LGPL-3.0-or-later'],
  ['node_modules/@img/sharp-libvips-linux-ppc64', 'LGPL-3.0-or-later'],
  ['node_modules/@img/sharp-libvips-linux-riscv64', 'LGPL-3.0-or-later'],
  ['node_modules/@img/sharp-libvips-linux-s390x', 'LGPL-3.0-or-later'],
  ['node_modules/@img/sharp-libvips-linux-x64', 'LGPL-3.0-or-later'],
  ['node_modules/@img/sharp-libvips-linuxmusl-arm64', 'LGPL-3.0-or-later'],
  ['node_modules/@img/sharp-libvips-linuxmusl-x64', 'LGPL-3.0-or-later'],
  ['node_modules/@img/sharp-wasm32', 'Apache-2.0 AND LGPL-3.0-or-later AND MIT'],
  ['node_modules/@img/sharp-win32-arm64', 'Apache-2.0 AND LGPL-3.0-or-later'],
  ['node_modules/@img/sharp-win32-ia32', 'Apache-2.0 AND LGPL-3.0-or-later'],
  ['node_modules/@img/sharp-win32-x64', 'Apache-2.0 AND LGPL-3.0-or-later'],
]));

// Exact pinned allowlist for the unmodified standalone Forma CLI aggregate binary
// (ADR-0021 / GPLv3 §5 process aggregate + §6 corresponding source archive).
// Any change to repository, version, commit, license, extraction list, or hashes
// fails closed until reviewed and updated here together with THIRD_PARTY_NOTICES.md.
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const FORMA_MANIFEST_ALLOWED_KEYS = Object.freeze([
  'schemaVersion',
  'upstreamRepo',
  'distributionRepo',
  'version',
  'tag',
  'commit',
  'license',
  'distributionBoundary',
  'source',
  'targets',
]);
const FORMA_SOURCE_ALLOWED_KEYS = Object.freeze(['url', 'sha256', 'filename', 'licenseEntry']);
const FORMA_TARGET_ALLOWED_KEYS = Object.freeze([
  'url',
  'sha256',
  'archiveFormat',
  'extractOnly',
  'executable',
  'coreIntegrityFiles',
]);
const FORMA_RUNTIME_ALLOWLIST = Object.freeze({
  schemaVersion: 1,
  upstreamRepo: 'wrong-nebula/forma',
  distributionRepo: 'GoooIce/forma',
  version: '0.4.6',
  tag: 'v0.4.6',
  commit: '8d9642ae39773206580db5689ce049fe3597339b',
  license: 'GPL-3.0-or-later',
  distributionBoundary: 'aggregate-standalone-binary',
  source: Object.freeze({
    url: 'https://github.com/GoooIce/forma/archive/8d9642ae39773206580db5689ce049fe3597339b.tar.gz',
    sha256: '30a4965a023214efc23f0b95497d6bcf5dcf02f41d74efc0b64fe62e69bf39ad',
    filename: 'forma-v0.4.6-source.tar.gz',
    licenseEntry: 'LICENSE',
  }),
  targets: Object.freeze({
    'darwin-arm64': Object.freeze({
      url: 'https://github.com/GoooIce/forma/releases/download/v0.4.6/forma-macos-arm64.tar.gz',
      sha256: 'e0d304d4601eae3ce17e19274fa3f19cf72788a3aae3ff6c37576dab7e6737c0',
      archiveFormat: 'tar.gz',
      extractOnly: Object.freeze(['forma']),
      executable: 'forma',
      coreIntegrityFiles: Object.freeze(['forma', 'LICENSE']),
    }),
    'win32-x64': Object.freeze({
      url: 'https://github.com/GoooIce/forma/releases/download/v0.4.6/forma-windows-x86_64.zip',
      sha256: 'ce534dac92dc9df3cc2b4bd629e0807f55abdecd44de162d87c325776ed00709',
      archiveFormat: 'zip',
      extractOnly: Object.freeze(['forma.exe']),
      executable: 'forma.exe',
      coreIntegrityFiles: Object.freeze(['forma.exe', 'LICENSE']),
    }),
  }),
});

const BASE_PYTHON_DEP_SET = new Set(
  BASE_TARGET_PATHS.basePythonDeps.map((name) => normalizePyName(name)),
);

const LICENSE_FILE_CANDIDATES = [
  'LICENSE',
  'license',
  'LICENSE.md',
  'license.md',
  'LICENSE.txt',
  'license.txt',
  'COPYING',
  'copying',
];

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

function normalizePyName(name) {
  return String(name || '').trim().toLowerCase().replace(/[-_.]+/g, '-');
}

function trimSnippet(line) {
  const trimmed = line.trim();
  return trimmed.length > 240 ? `${trimmed.slice(0, 237)}...` : trimmed;
}

function stripOuterParens(expr) {
  let s = expr.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < s.length; i += 1) {
      if (s[i] === '(') depth += 1;
      else if (s[i] === ')') depth -= 1;
      if (depth === 0 && i < s.length - 1) {
        wrapsAll = false;
        break;
      }
    }
    if (!wrapsAll || depth !== 0) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function splitTopLevelOperator(expr, operator) {
  const parts = [];
  let depth = 0;
  let last = 0;
  const token = ` ${operator} `;
  const upper = expr.toUpperCase();
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && upper.startsWith(token, i)) {
      parts.push(expr.slice(last, i).trim());
      last = i + token.length;
      i = last - 1;
    }
  }
  if (parts.length === 0) return null;
  parts.push(expr.slice(last).trim());
  return parts;
}

function isLeafLicenseAllowed(leaf) {
  const clean = stripOuterParens(leaf).replace(/\s+WITH\s+.+$/i, '').trim();
  if (!clean) return false;
  if (FORBIDDEN_LICENSE_RE.test(clean)) return false;
  return PERMISSIVE_CANONICAL.has(clean.toLowerCase());
}

export function evaluateSpdxLicense(rawExpr) {
  if (!rawExpr || typeof rawExpr !== 'string') return { known: false, allowed: true };
  const expr = stripOuterParens(rawExpr.replace(/\s+/g, ' ').trim());
  if (!expr) return { known: false, allowed: true };

  function evalNode(node) {
    const clean = stripOuterParens(node);
    const orParts = splitTopLevelOperator(clean, 'OR');
    if (orParts) {
      // Allow OR expression if at least one MIT-compatible OSI permissive branch exists.
      return orParts.some((part) => evalNode(part));
    }
    const andParts = splitTopLevelOperator(clean, 'AND');
    if (andParts) {
      return andParts.every((part) => evalNode(part));
    }
    return isLeafLicenseAllowed(clean);
  }

  return { known: true, allowed: evalNode(expr) };
}

function extractLicenseFromText(text) {
  if (!text) return null;
  if (/GNU\s+GENERAL\s+PUBLIC\s+LICENSE/i.test(text)) return 'GPL';
  if (/GNU\s+LESSER\s+GENERAL\s+PUBLIC\s+LICENSE/i.test(text)) return 'LGPL';
  if (/GNU\s+AFFERO\s+GENERAL\s+PUBLIC\s+LICENSE/i.test(text)) return 'AGPL';
  if (/Server\s+Side\s+Public\s+License/i.test(text)) return 'SSPL';
  if (/Business\s+Source\s+License/i.test(text)) return 'BSL';
  if (/CC[\s-]*BY[\s-]*NC/i.test(text)) return 'CC-BY-NC';
  if (/Permission is hereby granted,\s*free of charge/i.test(text) || /\bMIT License\b/i.test(text)) {
    return 'MIT';
  }
  if (/Apache License,\s*Version\s*2\.0/i.test(text)) return 'Apache-2.0';
  if (/Redistribution and use in source and binary forms/i.test(text)) return 'BSD-3-Clause';
  if (/Permission to use, copy, modify, and(?:\/or)? distribute this software for any purpose with or without fee/i.test(text)) {
    return 'ISC';
  }
  return null;
}

function extractArrayLicense(licenses) {
  if (!Array.isArray(licenses) || licenses.length === 0) return null;
  const types = licenses.map((item) => item?.type || item).filter(Boolean);
  return types.length > 0 ? types.join(' OR ') : null;
}

function resolveLockEntryLicense(pkgEntry, pkgDir) {
  if (typeof pkgEntry.license === 'string' && pkgEntry.license.trim()) {
    return pkgEntry.license.trim();
  }
  const fromArray = extractArrayLicense(pkgEntry.licenses);
  if (fromArray) return fromArray;
  if (!pkgDir || !existsSync(pkgDir)) return null;

  const pkgJsonPath = join(pkgDir, 'package.json');
  if (existsSync(pkgJsonPath)) {
    try {
      const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
      if (typeof parsed.license === 'string' && parsed.license.trim()) {
        return parsed.license.trim();
      }
      if (parsed.license && typeof parsed.license.type === 'string') {
        return parsed.license.type.trim();
      }
      const parsedArray = extractArrayLicense(parsed.licenses);
      if (parsedArray) return parsedArray;
    } catch {
      /* ignore malformed node_modules package.json */
    }
  }

  for (const candidate of LICENSE_FILE_CANDIDATES) {
    const licPath = join(pkgDir, candidate);
    if (!existsSync(licPath)) continue;
    try {
      const inferred = extractLicenseFromText(readFileSync(licPath, 'utf8'));
      if (inferred) return inferred;
    } catch {
      /* ignore unreadable license file */
    }
  }
  return null;
}

function findLineForNeedle(lines, needle, fallback = 1) {
  const idx = lines.findIndex((line) => line.includes(needle));
  return idx >= 0 ? idx + 1 : fallback;
}

function scanSingleNpmLockfile(root, lockRel, packageRootRel, violations) {
  const lockPath = join(root, lockRel);
  if (!existsSync(lockPath)) return 0;

  const raw = readFileSync(lockPath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const lock = JSON.parse(raw);
  const packages = lock.packages && typeof lock.packages === 'object' ? lock.packages : {};
  let checked = 0;

  for (const [pkgKey, entry] of Object.entries(packages)) {
    if (!pkgKey || !entry || typeof entry !== 'object') continue;
    if (entry.dev === true) continue;
    checked += 1;

    const pkgDir = join(root, packageRootRel, pkgKey);
    const licenseExpr = resolveLockEntryLicense(entry, pkgDir);
    if (!licenseExpr) continue;

    const result = evaluateSpdxLicense(licenseExpr);
    if (!result.allowed) {
      const line = findLineForNeedle(lines, `"${pkgKey}"`);
      violations.push({
        rule: 'license-forbidden',
        file: lockRel,
        line,
        snippet: `${pkgKey}: ${licenseExpr}`,
        message: `Forbidden or incompatible license "${licenseExpr}" on production npm package "${pkgKey}"`,
      });
    }
  }
  return checked;
}

function scanNpmLockfile(root, violations) {
  let checked = 0;
  for (const item of BASE_TARGET_PATHS.npmLockfiles) {
    checked += scanSingleNpmLockfile(root, item.lockRel, item.packageRootRel, violations);
  }
  return checked;
}

function parseMetadataHeaders(raw) {
  const lines = raw.split(/\r?\n/);
  const headers = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') break;
    if ((line.startsWith(' ') || line.startsWith('\t')) && headers.length > 0) {
      headers[headers.length - 1].value += `\n${line.trimStart()}`;
      continue;
    }
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    headers.push({
      key: line.slice(0, colon).trim().toLowerCase(),
      value: line.slice(colon + 1).trim(),
      line: i + 1,
    });
  }
  return headers;
}

function scanPythonDependencies(root, violations) {
  const venvLib = join(root, '.venv', 'lib');
  if (!existsSync(venvLib)) return 0;

  let checked = 0;
  for (const pyDir of readdirSync(venvLib)) {
    if (!pyDir.startsWith('python')) continue;
    const sitePackages = join(venvLib, pyDir, 'site-packages');
    if (!existsSync(sitePackages)) continue;

    for (const entry of readdirSync(sitePackages)) {
      if (!entry.endsWith('.dist-info')) continue;
      const metaPath = join(sitePackages, entry, 'METADATA');
      if (!existsSync(metaPath)) continue;

      const raw = readFileSync(metaPath, 'utf8');
      const headers = parseMetadataHeaders(raw);
      const nameHeader = headers.find((h) => h.key === 'name');
      const pkgName = normalizePyName(nameHeader?.value || entry.replace(/-[^-]+\.dist-info$/, ''));
      if (!BASE_PYTHON_DEP_SET.has(pkgName)) continue;
      checked += 1;

      const relFile = toPosix(relative(root, metaPath));
      const exprHeader = headers.find((h) => h.key === 'license-expression');
      const licHeader = headers.find((h) => h.key === 'license');
      const classifiers = headers.filter(
        (h) => h.key === 'classifier' && h.value.toLowerCase().startsWith('license ::'),
      );

      let violatedHeader = null;
      if (exprHeader && !evaluateSpdxLicense(exprHeader.value).allowed) {
        violatedHeader = exprHeader;
      } else if (licHeader) {
        const val = licHeader.value.trim();
        const inferred = val.includes('\n') ? extractLicenseFromText(val) : null;
        const targetExpr = inferred || (val.includes('\n') ? null : val);
        if (targetExpr && !evaluateSpdxLicense(targetExpr).allowed) {
          violatedHeader = licHeader;
        } else if (FORBIDDEN_LICENSE_RE.test(val)) {
          violatedHeader = licHeader;
        }
      }

      if (!violatedHeader) {
        for (const cls of classifiers) {
          if (FORBIDDEN_LICENSE_RE.test(cls.value) || /GNU\s+(?:Lesser\s+|Affero\s+)?General\s+Public\s+License/i.test(cls.value)) {
            violatedHeader = cls;
            break;
          }
        }
      }

      if (violatedHeader) {
        const firstLine = violatedHeader.value.split('\n')[0];
        violations.push({
          rule: 'license-forbidden',
          file: relFile,
          line: violatedHeader.line,
          snippet: trimSnippet(`${violatedHeader.key}: ${firstLine}`),
          message: `Forbidden license in base Python dependency "${pkgName}"`,
        });
      }
    }
  }
  return checked;
}

function shouldExcludeFile(relFile) {
  const posix = toPosix(relFile);
  const ext = extname(posix).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) return true;

  // Pinned standalone Forma manifest is validated exclusively by `scanFormaRuntimeCompliance`
  // (allowlist, schema, network hosts, and THIRD_PARTY_NOTICES.md), avoiding false positives on
  // its declared GPL-3.0-or-later field while still scanning any unexpected files in the directory.
  if (posix === BASE_TARGET_PATHS.formaStandaloneManifest) {
    return true;
  }

  const inWorkbenchSrc = posix === BASE_TARGET_PATHS.workbenchSrcDir || posix.startsWith(`${BASE_TARGET_PATHS.workbenchSrcDir}/`);
  if (inWorkbenchSrc && (posix.endsWith('.test.ts') || posix.endsWith('.test.tsx'))) {
    return true;
  }
  const inWorkbenchDsh = posix === BASE_TARGET_PATHS.workbenchDshDir || posix.startsWith(`${BASE_TARGET_PATHS.workbenchDshDir}/`);
  if (inWorkbenchDsh && posix.endsWith('.test.mjs')) {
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

function scanVendorLicenseFiles(root, violations) {
  let checked = 0;
  for (const relPath of BASE_TARGET_PATHS.vendorLicenseFiles) {
    const absPath = join(root, relPath);
    if (!existsSync(absPath)) continue;
    checked += 1;
    const text = readFileSync(absPath, 'utf8');
    const inferred = extractLicenseFromText(text);
    if (!inferred || !evaluateSpdxLicense(inferred).allowed) {
      violations.push({
        rule: 'license-forbidden',
        file: relPath,
        line: 1,
        snippet: trimSnippet(text.split(/\r?\n/)[0] || inferred || 'unknown'),
        message: `Vendored LICENSE "${relPath}" is not an allowed OSI permissive license (${inferred || 'unrecognized'})`,
      });
    }
  }
  return checked;
}

function scanDshLicense(root, violations) {
  const lockRel = 'packaging/dsh-runtime/package-lock.json';
  const lockPath = join(root, lockRel);
  if (!existsSync(lockPath) && !existsSync(join(root, 'packaging/dsh-runtime/package.json'))) return 0;
  const lockText = existsSync(lockPath) ? readFileSync(lockPath, 'utf8') : '{}';
  const lines = lockText.split(/\r?\n/);
  const lock = JSON.parse(lockText);
  const packages = lock.packages && typeof lock.packages === 'object' ? lock.packages : {};
  const packageKey = 'node_modules/@deepseek-ai/dsh';
  const license = packages[packageKey]?.license;
  if (license !== 'MIT') {
    violations.push({
      rule: 'license-forbidden',
      file: lockRel,
      line: findLineForNeedle(lines, `"${packageKey}"`),
      snippet: `${packageKey}: ${license || 'missing'}`,
      message: 'The packaged @deepseek-ai/dsh must retain its upstream MIT license declaration',
    });
  }

  let checked = 1;
  let usedExemptions = 0;
  for (const [pkgKey, entry] of Object.entries(packages)) {
    if (!pkgKey || pkgKey === packageKey || !entry || typeof entry !== 'object') continue;
    if (entry.dev === true) continue;
    checked += 1;

    const pkgDir = join(root, 'packaging/dsh-runtime', pkgKey);
    const licenseExpr = resolveLockEntryLicense(entry, pkgDir);
    if (!licenseExpr) continue;

    if (evaluateSpdxLicense(licenseExpr).allowed) continue;
    if (DSH_RUNTIME_LICENSE_EXEMPTIONS.get(pkgKey) === licenseExpr) {
      usedExemptions += 1;
      continue;
    }

    violations.push({
      rule: 'license-forbidden',
      file: lockRel,
      line: findLineForNeedle(lines, `"${pkgKey}"`),
      snippet: `${pkgKey}: ${licenseExpr}`,
      message: `Unexempted non-permissive license "${licenseExpr}" on packaged dsh-runtime dependency "${pkgKey}"`,
    });
  }

  const noticesRel = 'THIRD_PARTY_NOTICES.md';
  const noticesPath = join(root, noticesRel);
  const notices = existsSync(noticesPath) ? readFileSync(noticesPath, 'utf8') : '';
  const section = (notices.split(/^### /m).find(text => text.startsWith('DeepSeek Harness')) || '').replace(/\s+/g, ' ');
  const required = [
    /@deepseek-ai\/dsh\b/,
    /https:\/\/github\.com\/deepseek-ai\/deepseek-harness\b/,
    /License: MIT\b/,
    /Copyright \(c\) \d{4} DeepSeek\b/,
    /Permission is hereby granted, free of charge/,
    /The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software\./,
    /THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND/,
    /IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE/,
  ];
  if (extractLicenseFromText(section) !== 'MIT' || required.some(pattern => !pattern.test(section))) {
    violations.push({
      rule: 'license-attribution',
      file: noticesRel,
      line: findLineForNeedle(notices.split(/\r?\n/), '### DeepSeek Harness'),
      snippet: 'DeepSeek Harness (@deepseek-ai/dsh)',
      message: 'Retain the upstream repository, MIT license, DeepSeek copyright and license terms in the dsh notice',
    });
  }
  if (usedExemptions > 0 && (!/MPL-2\.0/.test(notices) || !/LGPL-3\.0-or-later/.test(notices))) {
    violations.push({
      rule: 'license-attribution',
      file: noticesRel,
      line: findLineForNeedle(notices.split(/\r?\n/), '### DeepSeek Harness'),
      snippet: 'packaging/dsh-runtime/package-lock.json',
      message: 'Disclose explicitly exempted dsh-runtime MPL-2.0 and LGPL-3.0-or-later transitive dependencies in THIRD_PARTY_NOTICES.md',
    });
  }
  return checked;
}

function exactStringArrayEqual(actual, expected) {
  return (
    Array.isArray(actual)
    && actual.length === expected.length
    && actual.every((item, idx) => item === expected[idx])
  );
}

function scanFormaRuntimeCompliance(root, violations) {
  const dirRel = BASE_TARGET_PATHS.packagingFormaRuntimeDir;
  const manifestRel = BASE_TARGET_PATHS.formaStandaloneManifest;
  const dirAbs = join(root, dirRel);
  const manifestAbs = join(root, manifestRel);
  if (!existsSync(dirAbs) && !existsSync(manifestAbs)) return 0;

  if (existsSync(dirAbs) && statSync(dirAbs).isDirectory()) {
    const stack = [dirAbs];
    while (stack.length > 0) {
      const current = stack.pop();
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const full = join(current, entry.name);
        const rel = toPosix(relative(root, full));
        if (entry.isDirectory()) {
          violations.push({
            rule: 'license-forbidden',
            file: rel,
            line: 1,
            snippet: rel,
            message: `Unexpected subdirectory in ${dirRel}/; only ${manifestRel} is permitted`,
          });
          stack.push(full);
          continue;
        }
        if (rel !== manifestRel || entry.isSymbolicLink()) {
          violations.push({
            rule: 'license-forbidden',
            file: rel,
            line: 1,
            snippet: rel,
            message: `Unexpected file or symlink in ${dirRel}/; only ${manifestRel} is permitted`,
          });
        }
      }
    }
  }

  if (!existsSync(manifestAbs)) {
    violations.push({
      rule: 'license-forbidden',
      file: manifestRel,
      line: 1,
      snippet: manifestRel,
      message: `Missing pinned Forma standalone manifest at ${manifestRel}`,
    });
    return 1;
  }

  const raw = readFileSync(manifestAbs, 'utf8');
  const lines = raw.split(/\r?\n/);
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch (error) {
    violations.push({
      rule: 'license-forbidden',
      file: manifestRel,
      line: 1,
      snippet: trimSnippet(raw.split(/\r?\n/)[0] || ''),
      message: `Invalid JSON in Forma standalone manifest: ${error.message}`,
    });
    return 1;
  }

  const pushManifestViolation = (needle, snippet, message) => {
    violations.push({
      rule: 'license-forbidden',
      file: manifestRel,
      line: findLineForNeedle(lines, needle),
      snippet: trimSnippet(String(snippet)),
      message,
    });
  };

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    pushManifestViolation('{', typeof manifest, 'Forma standalone manifest must be a JSON object');
    return 1;
  }

  for (const key of Object.keys(manifest)) {
    if (!FORMA_MANIFEST_ALLOWED_KEYS.includes(key)) {
      pushManifestViolation(`"${key}"`, key, `Unexpected field "${key}" in Forma standalone manifest`);
    }
  }

  for (const field of [
    'schemaVersion',
    'upstreamRepo',
    'distributionRepo',
    'version',
    'tag',
    'commit',
    'license',
    'distributionBoundary',
  ]) {
    if (manifest[field] !== FORMA_RUNTIME_ALLOWLIST[field]) {
      pushManifestViolation(
        `"${field}"`,
        `${field}: ${JSON.stringify(manifest[field])}`,
        `Forma standalone manifest field "${field}" must equal ${JSON.stringify(FORMA_RUNTIME_ALLOWLIST[field])}`,
      );
    }
  }

  if (/forma-mcp/i.test(raw)) {
    pushManifestViolation('forma-mcp', 'forma-mcp', 'Forma standalone manifest must never allow or reference forma-mcp');
  }

  const src = manifest.source;
  const expectedSrc = FORMA_RUNTIME_ALLOWLIST.source;
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    pushManifestViolation('"source"', 'source: missing', 'Forma standalone manifest must declare verified corresponding source metadata');
  } else {
    for (const key of Object.keys(src)) {
      if (!FORMA_SOURCE_ALLOWED_KEYS.includes(key)) {
        pushManifestViolation(`"${key}"`, `source.${key}`, `Unexpected field "source.${key}" in Forma standalone manifest`);
      }
    }
    if (src.url !== expectedSrc.url) {
      pushManifestViolation('"url"', `source.url: ${String(src.url)}`, `Forma corresponding source URL must equal ${expectedSrc.url}`);
    }
    if (typeof src.sha256 !== 'string' || !SHA256_HEX_RE.test(src.sha256) || src.sha256 !== expectedSrc.sha256) {
      pushManifestViolation('"sha256"', `source.sha256: ${String(src.sha256)}`, 'Forma corresponding source SHA-256 must match pinned 64-char hex digest');
    }
    if (src.filename !== expectedSrc.filename) {
      pushManifestViolation('"filename"', `source.filename: ${String(src.filename)}`, `Forma corresponding source filename must equal ${expectedSrc.filename}`);
    }
    if (src.licenseEntry !== expectedSrc.licenseEntry) {
      pushManifestViolation('"licenseEntry"', `source.licenseEntry: ${String(src.licenseEntry)}`, `Forma source licenseEntry must equal ${expectedSrc.licenseEntry}`);
    }
  }

  const targets = manifest.targets;
  const expectedTargetKeys = Object.keys(FORMA_RUNTIME_ALLOWLIST.targets);
  if (!targets || typeof targets !== 'object' || Array.isArray(targets)) {
    pushManifestViolation('"targets"', 'targets: missing', 'Forma standalone manifest must declare pinned platform targets');
  } else {
    for (const targetKey of Object.keys(targets)) {
      if (!expectedTargetKeys.includes(targetKey)) {
        pushManifestViolation(`"${targetKey}"`, targetKey, `Unapproved target "${targetKey}" in Forma standalone manifest`);
      }
    }
    for (const targetKey of expectedTargetKeys) {
      const actualTarget = targets[targetKey];
      const expectedTarget = FORMA_RUNTIME_ALLOWLIST.targets[targetKey];
      if (!actualTarget || typeof actualTarget !== 'object' || Array.isArray(actualTarget)) {
        pushManifestViolation(`"${targetKey}"`, `${targetKey}: missing`, `Missing required Forma target "${targetKey}"`);
        continue;
      }
      for (const key of Object.keys(actualTarget)) {
        if (!FORMA_TARGET_ALLOWED_KEYS.includes(key)) {
          pushManifestViolation(`"${key}"`, `${targetKey}.${key}`, `Unexpected field "${targetKey}.${key}" in Forma standalone manifest`);
        }
      }
      if (actualTarget.url !== expectedTarget.url) {
        pushManifestViolation(`"${targetKey}"`, `${targetKey}.url: ${String(actualTarget.url)}`, `Forma target "${targetKey}" URL does not match pinned release asset`);
      }
      if (
        typeof actualTarget.sha256 !== 'string'
        || !SHA256_HEX_RE.test(actualTarget.sha256)
        || actualTarget.sha256 !== expectedTarget.sha256
      ) {
        pushManifestViolation(`"${targetKey}"`, `${targetKey}.sha256: ${String(actualTarget.sha256)}`, `Forma target "${targetKey}" SHA-256 must match pinned 64-char hex digest`);
      }
      if (actualTarget.archiveFormat !== expectedTarget.archiveFormat) {
        pushManifestViolation(`"${targetKey}"`, `${targetKey}.archiveFormat: ${String(actualTarget.archiveFormat)}`, `Forma target "${targetKey}" archiveFormat must equal "${expectedTarget.archiveFormat}"`);
      }
      if (actualTarget.executable !== expectedTarget.executable) {
        pushManifestViolation(`"${targetKey}"`, `${targetKey}.executable: ${String(actualTarget.executable)}`, `Forma target "${targetKey}" executable must equal "${expectedTarget.executable}"`);
      }
      if (!exactStringArrayEqual(actualTarget.extractOnly, expectedTarget.extractOnly)) {
        pushManifestViolation(`"${targetKey}"`, `${targetKey}.extractOnly: ${JSON.stringify(actualTarget.extractOnly)}`, `Forma target "${targetKey}" extractOnly must strictly equal ${JSON.stringify(expectedTarget.extractOnly)}`);
      }
      if (!exactStringArrayEqual(actualTarget.coreIntegrityFiles, expectedTarget.coreIntegrityFiles)) {
        pushManifestViolation(`"${targetKey}"`, `${targetKey}.coreIntegrityFiles: ${JSON.stringify(actualTarget.coreIntegrityFiles)}`, `Forma target "${targetKey}" coreIntegrityFiles must strictly equal ${JSON.stringify(expectedTarget.coreIntegrityFiles)}`);
      }
    }
  }

  for (const pattern of NETWORK_HOST_PATTERNS) {
    if (pattern.re.test(raw)) {
      pushManifestViolation(pattern.label, pattern.label, `Private network host or personal path detected in Forma manifest (${pattern.label})`);
      break;
    }
  }

  const noticesRel = 'THIRD_PARTY_NOTICES.md';
  const noticesPath = join(root, noticesRel);
  const notices = existsSync(noticesPath) ? readFileSync(noticesPath, 'utf8') : '';
  const rawFormaSection = notices.split(/^### /m).find((text) => text.startsWith('Forma')) || '';
  const formaSectionOnly = rawFormaSection.split(/\r?\n## /)[0] || '';
  const normalizedSection = formaSectionOnly.replace(/\s+/g, ' ');
  const requiredNoticePatterns = [
    /https:\/\/github\.com\/wrong-nebula\/forma\b/,
    /https:\/\/github\.com\/GoooIce\/forma\b/,
    /\bv?0\.4\.6\b/,
    /8d9642ae39773206580db5689ce049fe3597339b\b/,
    /\bGPL-3\.0-or-later\b/,
    /(?:§\s*5|Section\s+5)[\s\S]*aggregate|aggregate[\s\S]*(?:§\s*5|Section\s+5)/i,
    /(?:§\s*6|Section\s+6)[\s\S]*forma-v0\.4\.6-source\.tar\.gz|forma-v0\.4\.6-source\.tar\.gz[\s\S]*(?:§\s*6|Section\s+6)/i,
    /GNU GENERAL PUBLIC LICENSE/,
    /Version 3, 29 June 2007/,
    /Copyright \(C\) 2007 Free Software Foundation, Inc\./,
    /END OF TERMS AND CONDITIONS/,
  ];
  if (!formaSectionOnly || requiredNoticePatterns.some((pattern) => !pattern.test(normalizedSection))) {
    violations.push({
      rule: 'license-attribution',
      file: noticesRel,
      line: findLineForNeedle(notices.split(/\r?\n/), '### Forma'),
      snippet: 'Forma (GoooIce/forma@v0.4.6)',
      message: 'THIRD_PARTY_NOTICES.md must include full Forma upstream/fork attribution, pinned commit, GPL-3.0-or-later, GPLv3 §5/§6 aggregate & corresponding source disclosure, and verbatim GPL-3.0 text',
    });
  }

  return 1;
}

function scanSourceFile(root, absFile, violations) {
  const relFile = toPosix(relative(root, absFile));
  const raw = readFileSync(absFile, 'utf8');
  const lines = raw.split(/\r?\n/);
  const domainNeutralBase = relFile.startsWith(`${BASE_TARGET_PATHS.workbenchSrcDir}/`)
    || relFile.startsWith(`${BASE_TARGET_PATHS.desktopSrcDir}/`)
    || relFile.startsWith(`${BASE_TARGET_PATHS.protocolsDir}/`)
    || relFile.startsWith(`${BASE_TARGET_PATHS.domainPackSdkDir}/`)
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

    // 1. license-forbidden (source / skills)
    if (/CC[\s-]*BY[\s-]*NC/i.test(line) || /academic-research-suite/i.test(line) || SOURCE_COPYLEFT_RE.test(line)) {
      violations.push({
        rule: 'license-forbidden',
        file: relFile,
        line: lineNo,
        snippet,
        message: 'Forbidden non-OSI / copyleft / CC BY-NC / academic-research-suite reference in base source or skills',
      });
    }

    // 2. network-private-host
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
        BASE_TARGET_PATHS.domainPackSdkDir,
        BASE_TARGET_PATHS.workbenchSrcDir,
        BASE_TARGET_PATHS.workbenchDshDir,
        BASE_TARGET_PATHS.desktopSrcDir,
        BASE_TARGET_PATHS.smokePackDir,
        BASE_TARGET_PATHS.packagingRuntimeDir,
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

  const npmCount = scanNpmLockfile(resolvedRoot, violations) + scanDshLicense(resolvedRoot, violations);
  const pythonCount = scanPythonDependencies(resolvedRoot, violations);
  const vendorCount = scanVendorLicenseFiles(resolvedRoot, violations);
  const formaCount = scanFormaRuntimeCompliance(resolvedRoot, violations);

  return {
    ok: violations.length === 0,
    root: resolvedRoot,
    scannedFiles: files.size,
    scannedDependencies: {
      npm: npmCount,
      python: pythonCount,
      vendor: vendorCount,
      forma: formaCount,
    },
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
    `[base-compliance] root=${result.root} files=${result.scannedFiles} npm=${result.scannedDependencies.npm} python=${result.scannedDependencies.python} violations=${result.violations.length}`,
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
