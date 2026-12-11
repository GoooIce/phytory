import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { BASE_TARGET_PATHS, scanBaseCompliance } from './check_base_compliance.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT_PATH = join(REPO_ROOT, 'scripts', 'check_base_compliance.mjs');

function makeTempFixture(files) {
  const dir = mkdtempSync(join(tmpdir(), 'phytory-compliance-test-'));
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(dir, relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

function withFixture(files, fn) {
  const dir = makeTempFixture(files);
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('exports BASE_TARGET_PATHS covering D1/D2 base surfaces and full .dsh/skills directory', () => {
  assert.ok(BASE_TARGET_PATHS, 'BASE_TARGET_PATHS should be exported');
  const serialized = JSON.stringify(BASE_TARGET_PATHS);
  for (const expected of [
    'packages/workbench-protocols/src',
    'packages/domain-pack-sdk/src',
    'workbench/src',
    'workbench/dsh',
    'pipeline/stat_charts.py',
    'pipeline/dsh_invocation.py',
    'pipeline/workbench_overlay.py',
    'pipeline/workbench_launcher.py',
    '.dsh/skills',
    'workbench/package-lock.json',
  ]) {
    assert.equal(serialized.includes(expected), true, `BASE_TARGET_PATHS missing ${expected}`);
  }
  assert.equal(serialized.includes('.dsh/skills/ask-hl'), false, 'BASE_TARGET_PATHS must not list removed ask-hl');
  for (const target of BASE_TARGET_PATHS.pythonModules) {
    assert.ok(existsSync(join(REPO_ROOT, target)), `Python compliance target must exist: ${target}`);
  }
});

test('scans arbitrary directories under .dsh/skills/ automatically for all compliance rules', () => {
  withFixture(
    {
      '.dsh/skills/new-phytory-skill/SKILL.md': [
        '---',
        'name: new-phytory-skill',
        '---',
        'Uses CC BY-NC 4.0 and calls http://192.168.1.50:8080/api',
      ].join('\n'),
      '.dsh/skills/clean-skill/SKILL.md': [
        '---',
        'name: clean-skill',
        '---',
        '禾络技能（Phytory Skills）说明：严禁写入 `/api/human-records` 或 `/api/human-decisions`。',
      ].join('\n'),
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      assert.equal(res.ok, false);
      const rules = res.violations.map((v) => `${v.file}:${v.rule}`).sort();
      assert.deepEqual(rules, [
        '.dsh/skills/new-phytory-skill/SKILL.md:license-forbidden',
        '.dsh/skills/new-phytory-skill/SKILL.md:network-private-host',
      ]);
    },
  );
});

test('legacy-hl-terminology: blocks HL, HL Skills, /ask-hl, route-step, and removed legacy planning protocols', () => {
  withFixture(
    {
      '.dsh/skills/bad-skill/SKILL.md': [
        '# HL Skills Guide',
        'Run /ask-hl to route with [route-step: /lit-review | title | prompt]',
        'Legacy HL abbreviation in prose',
        'Also mention HL 技能 here',
      ].join('\n'),
      'workbench/src/canvas/BadPlanner.tsx': [
        "const cmd = 'ask-hl';",
        "const tool = 'propose_canvas_drafts';",
        "const p1 = 'research-consultation.v1';",
        "const p2 = 'research-opportunity.v1';",
        "const ok1 = 'Human Ledger and Hypothesis Ledger';",
        "const ok2 = 'highlight text with Phytory Skills';",
      ].join('\n'),
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      assert.equal(res.ok, false);
      const legacy = res.violations.filter((v) => v.rule === 'legacy-hl-terminology');
      assert.equal(legacy.length, 8, `expected 8 legacy-hl-terminology violations, got: ${JSON.stringify(legacy)}`);
      assert.deepEqual(
        legacy.filter((v) => v.file === 'workbench/src/canvas/BadPlanner.tsx').map((v) => v.line),
        [1, 2, 3, 4],
      );
    },
  );
});

test('phytory-skills-ledger-isolation: blocks writes to /api/human-records and /api/human-decisions from skills and canvas planning', () => {
  withFixture(
    {
      '.dsh/skills/bad-ledger/SKILL.md': [
        'POST /api/human-records with planning status',
        'Send decision to /api/human-decisions directly',
        '严禁写入 `/api/human-records` 或 `/api/human-decisions`',
      ].join('\n'),
      '.dsh/skills/bad-ledger/scripts/write.mjs': "fetch('/api/human-records', { method: 'POST' });\n",
      'workbench/src/canvas/BadCanvasLedgerWrite.tsx': [
        "import { submitHumanDecision } from '../lib/hypothesis/human-decisions.ts';",
        "await fetch('/api/human-records', { method: 'POST', body: '{}' });",
        "await fetch('/api/human-decisions', { method: 'POST', body: '{}' });",
      ].join('\n'),
      'workbench/src/lib/canvas-planner.ts': "export const url = '/api/human-decisions';\n",
      'workbench/src/lib/hypothesis/human-records.ts': "export const path = '/api/human-records';\n",
      'workbench/src/lib/hypothesis/human-decisions.ts': "export const endpoint = '/api/human-decisions';\n",
      'packages/workbench-protocols/src/human-ledger-core.mjs': "// /api/human-records and /api/human-decisions\n",
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      assert.equal(res.ok, false);
      const iso = res.violations.filter((v) => v.rule === 'phytory-skills-ledger-isolation');
      const byFile = iso.map((v) => `${v.file}:${v.line}`).sort();
      assert.deepEqual(byFile, [
        '.dsh/skills/bad-ledger/SKILL.md:1',
        '.dsh/skills/bad-ledger/SKILL.md:2',
        '.dsh/skills/bad-ledger/scripts/write.mjs:1',
        'workbench/src/canvas/BadCanvasLedgerWrite.tsx:1',
        'workbench/src/canvas/BadCanvasLedgerWrite.tsx:2',
        'workbench/src/canvas/BadCanvasLedgerWrite.tsx:3',
        'workbench/src/lib/canvas-planner.ts:1',
      ]);
    },
  );
});

test('skips missing target directories/files cleanly and excludes test files', () => {
  withFixture(
    {
      'workbench/src/clean.ts': 'export const ok = true;\n',
      'workbench/src/ignored.test.ts': "const host = '192.168.1.145';\n",
      'workbench/src/ignored.test.tsx': "const k = localStorage.getItem('thoughtdag.providers');\n",
      'workbench/dsh/ignored.test.mjs': "import '../../../relation-plugin/src/plugin.mjs';\n",
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      assert.equal(res.ok, true);
      assert.deepEqual(res.violations, []);
      assert.equal(res.scannedFiles >= 1, true);
    },
  );
});

test('license-forbidden: checks prod npm packages, SPDX OR expressions, and node_modules fallback', () => {
  const lockfile = {
    name: 'workbench',
    lockfileVersion: 3,
    packages: {
      '': { name: 'workbench', license: 'MIT' },
      'node_modules/good-mit': { version: '1.0.0', license: 'MIT' },
      'node_modules/good-unlicense': { version: '1.0.0', license: 'Unlicense' },
      'node_modules/good-or': { version: '1.0.0', license: '(MPL-2.0 OR Apache-2.0)' },
      'node_modules/dev-gpl': { version: '1.0.0', license: 'GPL-3.0-only', dev: true },
      'node_modules/khroma': { version: '2.1.0' },
      'node_modules/bad-gpl': { version: '1.0.0', license: 'GPL-3.0-or-later' },
      'node_modules/bad-gplv3': { version: '1.0.0', license: 'GPLv3' },
      'node_modules/bad-mpl': { version: '1.0.0', license: 'MPL-2.0' },
      'node_modules/bad-see': { version: '1.0.0', license: 'SEE LICENSE IN LICENSE.txt' },
      'node_modules/bad-or': { version: '1.0.0', license: '(GPL-3.0 OR LGPL-3.0)' },
      'node_modules/bad-unlicensed': { version: '1.0.0', license: 'UNLICENSED' },
      'node_modules/bad-fallback': { version: '1.0.0' },
    },
  };

  withFixture(
    {
      'workbench/package-lock.json': JSON.stringify(lockfile, null, 2),
      'workbench/node_modules/khroma/package.json': JSON.stringify({ name: 'khroma', version: '2.1.0' }),
      'workbench/node_modules/khroma/license': 'The MIT License (MIT)\nPermission is hereby granted, free of charge...',
      'workbench/node_modules/bad-fallback/package.json': JSON.stringify({ name: 'bad-fallback', license: 'SSPL-1.0' }),
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      assert.equal(res.ok, false);
      const licViolations = res.violations.filter((v) => v.rule === 'license-forbidden');
      const snippets = licViolations.map((v) => `${v.snippet} ${v.message}`).join('\n');

      assert.equal(licViolations.length, 7, `expected 7 npm license violations, got: ${JSON.stringify(licViolations)}`);
      assert.match(snippets, /bad-gpl/);
      assert.match(snippets, /bad-gplv3/);
      assert.match(snippets, /bad-mpl/);
      assert.match(snippets, /bad-see/);
      assert.match(snippets, /bad-or/);
      assert.match(snippets, /bad-unlicensed/);
      assert.match(snippets, /bad-fallback/);
      assert.doesNotMatch(snippets, /good-mit|good-unlicense|good-or|dev-gpl|khroma/);
    },
  );
});

test('license-forbidden: rejects a non-MIT or missing dsh license declaration without installed packages', () => {
  for (const entry of [{ license: 'GPL-3.0-only' }, {}, undefined]) {
    withFixture(
      {
        'THIRD_PARTY_NOTICES.md': readFileSync(join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8'),
        'packaging/dsh-runtime/package-lock.json': JSON.stringify({
          lockfileVersion: 3,
          packages: {
            'node_modules/@deepseek-ai/dsh': entry,
          },
        }),
      },
      (root) => {
        const report = scanBaseCompliance({ root });
        const violations = report.violations.filter(v => v.rule === 'license-forbidden');
        assert.equal(violations.length, 1);
        assert.ok(violations.every(v => v.file === 'packaging/dsh-runtime/package-lock.json'));
        assert.match(violations[0].snippet, /@deepseek-ai\/dsh/);
      },
    );
  }
});

test('dsh attribution: requires upstream identity, copyright and MIT terms in the notices without installed packages', () => {
  const notices = readFileSync(join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  const runtime = {
    'packaging/dsh-runtime/package-lock.json': JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/@deepseek-ai/dsh': { license: 'MIT' } },
    }),
  };
  withFixture({ ...runtime, 'THIRD_PARTY_NOTICES.md': notices }, root => {
    assert.equal(scanBaseCompliance({ root }).ok, true);
  });
});

test('license-forbidden: scans dsh-runtime transitive deps with explicit allowlist and rejects unexempted copyleft', () => {
  const notices = readFileSync(join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  withFixture(
    {
      'THIRD_PARTY_NOTICES.md': notices,
      'packaging/dsh-runtime/package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          'node_modules/@deepseek-ai/dsh': { license: 'MIT' },
          'node_modules/@deepseek-ai/libreoffice-kit': { license: 'MPL-2.0' },
          'node_modules/@img/sharp-libvips-darwin-arm64': { license: 'LGPL-3.0-or-later' },
          'node_modules/dev-gpl': { license: 'GPL-3.0-only', dev: true },
        },
      }),
    },
    (root) => {
      const report = scanBaseCompliance({ root });
      assert.equal(report.ok, true, JSON.stringify(report.violations));
    },
  );

  // Unexempted package or relicensed exempted package fails closed
  withFixture(
    {
      'THIRD_PARTY_NOTICES.md': notices,
      'packaging/dsh-runtime/package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          'node_modules/@deepseek-ai/dsh': { license: 'MIT' },
          'node_modules/@deepseek-ai/libreoffice-kit': { license: 'GPL-3.0-only' },
          'node_modules/unexpected-lgpl': { license: 'LGPL-3.0-or-later' },
        },
      }),
    },
    (root) => {
      const report = scanBaseCompliance({ root });
      const violations = report.violations.filter(v => v.rule === 'license-forbidden');
      assert.equal(violations.length, 2, JSON.stringify(violations));
      assert.match(violations.map(v => v.snippet).join('\n'), /libreoffice-kit.*GPL-3\.0-only/);
      assert.match(violations.map(v => v.snippet).join('\n'), /unexpected-lgpl.*LGPL-3\.0-or-later/);
    },
  );
});

test('dsh attribution: requires upstream identity, copyright and MIT terms in the notices without installed packages (negative cases)', () => {
  const notices = readFileSync(join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  const runtime = {
    'packaging/dsh-runtime/package-lock.json': JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/@deepseek-ai/dsh': { license: 'MIT' } },
    }),
  };
  const brokenNotices = [
    undefined,
    '',
    ...[
      /@deepseek-ai\/dsh/g,
      /https:\/\/github.com\/deepseek-ai\/deepseek-harness/g,
      /Copyright \(c\) 2026 DeepSeek/g,
      /License: MIT/g,
      /Permission is hereby granted, free of charge/g,
      /The above copyright notice and this permission notice/g,
      /THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY/g,
      /AUTHORS OR COPYRIGHT HOLDERS BE LIABLE/g,
    ].map(pattern => notices.replace(pattern, 'REMOVED')),
  ];
  for (const broken of brokenNotices) {
    withFixture({ ...runtime, ...(broken === undefined ? {} : { 'THIRD_PARTY_NOTICES.md': broken }) }, root => {
      const report = scanBaseCompliance({ root });
      assert.equal(report.ok, false);
      assert.deepEqual(report.violations.map(v => [v.rule, v.file]), [
        ['license-attribution', 'THIRD_PARTY_NOTICES.md'],
      ]);
    });
  }
});

test('license-forbidden: checks base Python METADATA headers only and source CC-BY-NC / ARS', () => {
  withFixture(
    {
      '.venv/lib/python3.13/site-packages/numpy-2.5.5.dist-info/METADATA': [
        'Metadata-Version: 2.1',
        'Name: numpy',
        'License-Expression: BSD-3-Clause AND MIT',
        '',
        'This README body mentions GPL in a historical note and must not trigger.',
      ].join('\n'),
      '.venv/lib/python3.13/site-packages/lxml-5.3.0.dist-info/METADATA': [
        'Metadata-Version: 2.1',
        'Name: lxml',
        'License: GPL-3.0',
        '',
        'lxml',
      ].join('\n'),
      '.venv/lib/python3.13/site-packages/unrelated_pkg-1.0.0.dist-info/METADATA': [
        'Metadata-Version: 2.1',
        'Name: unrelated-pkg',
        'License: GPL-3.0',
        '',
        'not a base runtime dep',
      ].join('\n'),
      '.dsh/skills/paper-draft/SKILL.md': 'Do not use CC BY-NC 4.0 or academic-research-suite here.\n',
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      assert.equal(res.ok, false);
      const lic = res.violations.filter((v) => v.rule === 'license-forbidden');
      assert.equal(lic.length, 2, `expected 2 violations (lxml + SKILL.md), got: ${JSON.stringify(lic)}`);
      assert.equal(lic.some((v) => v.file.includes('lxml-5.3.0.dist-info/METADATA')), true);
      assert.equal(lic.some((v) => v.file === '.dsh/skills/paper-draft/SKILL.md'), true);
    },
  );
});

test('network-private-host: blocks private IPs, local hostnames, and personal home paths while honoring exemptions', () => {
  withFixture(
    {
      'workbench/src/bad-net.ts': [
        "const gitea = 'http://192.168.1.145:7898/org/repo';",
        "const nas = 'http://devnas.local:7898';",
        "const lan = 'dev.local';",
        "const mac = '/Users/alice/code/genieyumi';",
        "const lin = '/home/bob/data';",
        "const win = 'C:\\\\Users\\\\carol\\\\secret.txt';",
        "const safeMac = '/Users/example/private';",
        "const safeLin = '/home/example/private';",
        "const safeWin = 'C:\\\\Users\\\\example\\\\private.txt';",
        "const customExempt = '/Users/alice/test'; // compliance-ignore: redaction-pattern",
      ].join('\n'),
      'workbench/src/lib/evidence/audit.ts': [
        'export const SENSITIVE_PATH_PATTERNS = [',
        "  { label: '/Users/', pattern: /\\/Users\\//i },",
        "  { label: '/home/', pattern: /\\/home\\//i },",
        "  { label: 'win', pattern: /(?:^|[^A-Za-z])[A-Za-z]:[\\\\/]Users[\\\\/]/i },",
        '];',
      ].join('\n'),
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      const net = res.violations.filter((v) => v.rule === 'network-private-host');
      assert.equal(net.length, 6, `expected 6 violations, got: ${JSON.stringify(net)}`);
      assert.deepEqual(
        net.map((v) => v.line),
        [1, 2, 3, 4, 5, 6],
      );
      for (const v of net) {
        assert.equal(v.file, 'workbench/src/bad-net.ts');
        assert.ok(v.snippet.length > 0);
        assert.ok(v.message.length > 0);
      }
    },
  );
});

test('cross-layer-relation-import, maize-domain-hardcode, and secret-browser-storage rules', () => {
  withFixture(
    {
      'packages/workbench-protocols/src/ok.ts': "export const preset = 'standard'; export const count = 8014;\n",
      'workbench/src/coupled.ts': [
        "import { x } from '../../../relation-plugin/src/canvas-view.mjs';",
        "const g = 'Zm00001d047204';",
        "const h = 'ZmHSP40';",
        "const m1 = 'M351T397';",
        "const m2 = 'M166T764';",
        "const m3 = 'M129T231';",
        "const c = 'Norbergenin';",
        "const a = 'PI586719';",
        "const b = 'CHZM10041';",
        "const asv = 'ASV37';",
        "const fig = 'figure-4f';",
        "const p1 = 'relation-research';",
        "const p2 = 'relation-agent';",
        "const p3 = 'relation-investigation';",
        "const p4 = 'relation-comparison';",
        "const u1 = 'http://127.0.0.1:8014/api';",
        "const u2 = 'http://localhost:8014';",
        'const port = 8014;',
        "const api = '/relation-evidence/api/gwas';",
        "const s1 = window.localStorage.getItem('thoughtdag.providers');",
        "window.localStorage.setItem('thoughtdag.judge', '{}');",
        "const sOk = window.localStorage.getItem('phytory.ui');",
      ].join('\n'),
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      const byRule = (rule) => res.violations.filter((v) => v.rule === rule);
      assert.equal(byRule('cross-layer-relation-import').length, 1);
      assert.equal(byRule('maize-domain-hardcode').length, 18);
      assert.equal(byRule('secret-browser-storage').length, 2);
      assert.equal(res.violations.every((v) => v.file === 'workbench/src/coupled.ts'), true);
    },
  );
});

test('domain-neutral-base: rejects retired domain defaults, routes, projections and styles in both base sources', () => {
  const hardcodes = [
    "const reference = 'B73 / AGPv4';",
    'export function GwasRoute() {}',
    'export function RsiRoute() {}',
    'export function ManhattanPlot() {}',
    'rowsFromGwas(payload);',
    'gwasRowsFromVariants(variants);',
    'previewGwas(result);',
    "export const GWAS_TYPES = ['root_trait'] as const;",
    "export const DEFAULT_GWAS_READING = { id: 'TRL' };",
  ];
  const files = {
    'workbench/src/domain-regression.tsx': hardcodes.join('\n'),
    'apps/desktop/src/domain-regression.mjs': hardcodes.join('\n'),
    'workbench/src/domain-regression.css': '.wb-gwas-card {}\n.wb-rsi-empty {}\n.wb-manhattan-stage {}',
  };
  withFixture(files, root => {
    const report = scanBaseCompliance({ root });
    assert.equal(report.ok, false);
    const violations = report.violations.filter(v => v.rule === 'domain-neutral-base');
    assert.deepEqual(
      violations.map(v => `${v.file}:${v.line}`).sort(),
      Object.entries(files).flatMap(([file, source]) => source.split('\n').map((_, i) => `${file}:${i + 1}`)).sort(),
    );
    assert.ok(violations.every(v => v.snippet && v.message.includes('ADR-0008')));
  });
});

test('domain-neutral-base: permits generic evidence metadata, figures and domain-pack content', () => {
  withFixture({
    'workbench/src/evidence.ts': "const genomeVersion = provenance.genomeVersion || 'not_recorded';\nconst statistic = 'lmm_beta';",
    'workbench/src/figures.tsx': 'export function ForestPlot() {}\nexport function MetaForestChart() {}',
    'apps/desktop/src/domain-packs/controller.mjs': 'export function importArchive() {}',
    'fixtures/smoke-fixture-pack/panel/index.html': '<div>GwasRoute B73 / AGPv4</div>',
    'workbench/src/archive.test.ts': "const oldPayload = 'ManhattanPlot';",
    'apps/desktop/tests/archive.test.mjs': "const oldPayload = 'RsiRoute';",
    'docs/adr/0008.md': 'GwasRoute B73 / AGPv4',
  }, root => {
    assert.deepEqual(scanBaseCompliance({ root }).violations, []);
  });
});

test('CLI supports --root, --scope, --json, and --report-only vs strict exit code with clean package-lock.json', () => {
  const cleanLockfile = {
    name: 'workbench',
    lockfileVersion: 3,
    packages: {
      '': { name: 'workbench', license: 'MIT' },
      'node_modules/good-mit': { version: '1.0.0', license: 'MIT' },
      'node_modules/good-apache': { version: '2.0.0', license: 'Apache-2.0' },
      'node_modules/dev-gpl': { version: '1.0.0', license: 'GPL-3.0-only', dev: true },
    },
  };

  withFixture(
    {
      'workbench/src/violating.ts': "export const id = 'ZmHSP40';\n",
      'workbench/src/clean.ts': 'export const id = 1;\n',
      'workbench/package-lock.json': JSON.stringify(cleanLockfile, null, 2),
    },
    (root) => {
      // Strict mode exits 1
      let strictExit = 0;
      let strictStdout = '';
      try {
        execFileSync(process.execPath, [SCRIPT_PATH, '--root', root, '--json'], { encoding: 'utf8' });
      } catch (err) {
        strictExit = err.status;
        strictStdout = err.stdout;
      }
      assert.equal(strictExit, 1);
      const strictReport = JSON.parse(strictStdout);
      assert.equal(strictReport.ok, false);
      assert.equal(strictReport.scannedFiles, 2);
      assert.equal(strictReport.scannedDependencies.npm, 2);
      assert.equal(strictReport.violations.length, 1);
      assert.equal(strictReport.violations[0].rule, 'maize-domain-hardcode');

      // --report-only exits 0 and confirms zero license-forbidden violations on clean lockfile
      const reportOut = execFileSync(
        process.execPath,
        [SCRIPT_PATH, '--root', root, '--report-only', '--json'],
        { encoding: 'utf8' },
      );
      const reportJson = JSON.parse(reportOut);
      assert.equal(typeof reportJson.ok, 'boolean');
      assert.equal(reportJson.ok, false);
      assert.equal(Array.isArray(reportJson.violations), true);
      assert.equal(reportJson.scannedFiles, 2);
      assert.equal(reportJson.scannedDependencies.npm, 2);
      assert.equal(reportJson.violations.length, 1);
      assert.deepEqual(
        reportJson.violations.filter(
          (v) => v.rule === 'license-forbidden' && v.file === 'workbench/package-lock.json',
        ),
        [],
      );

      // --scope targeting clean file exits 0 even in strict mode when lockfile is clean
      const scopedOut = execFileSync(
        process.execPath,
        [SCRIPT_PATH, '--root', root, '--scope', 'workbench/src/clean.ts', '--json'],
        { encoding: 'utf8' },
      );
      const scopedJson = JSON.parse(scopedOut);
      assert.equal(scopedJson.ok, true);
      assert.equal(scopedJson.scannedFiles, 1);
      assert.equal(scopedJson.scannedDependencies.npm, 2);
      assert.equal(scopedJson.violations.length, 0);
    },
  );
});

test('CLI smoke test (--root, --scope, --report-only, --json) reports license-forbidden violations from synthetic package-lock.json', () => {
  const violatingLockfile = {
    name: 'workbench',
    lockfileVersion: 3,
    packages: {
      '': { name: 'workbench', license: 'MIT' },
      'node_modules/good-mit': { version: '1.0.0', license: 'MIT' },
      'node_modules/dev-gpl': { version: '1.0.0', license: 'GPL-3.0-only', dev: true },
      'node_modules/bad-gpl': { version: '1.0.0', license: 'GPL-3.0-only' },
    },
  };

  withFixture(
    {
      'workbench/src/clean.ts': 'export const ok = true;\n',
      'workbench/package-lock.json': JSON.stringify(violatingLockfile, null, 2),
    },
    (root) => {
      // Strict CLI exits 1 on forbidden production npm license even when --scope targets a clean source file
      let strictExit = 0;
      let strictStdout = '';
      try {
        execFileSync(
          process.execPath,
          [SCRIPT_PATH, '--root', root, '--scope', 'workbench/src/clean.ts', '--json'],
          { encoding: 'utf8' },
        );
      } catch (err) {
        strictExit = err.status;
        strictStdout = err.stdout;
      }
      assert.equal(strictExit, 1);
      const strictReport = JSON.parse(strictStdout);
      assert.equal(strictReport.ok, false);
      assert.equal(strictReport.scannedFiles, 1);
      assert.equal(strictReport.scannedDependencies.npm, 2);
      assert.deepEqual(
        strictReport.violations.map((v) => `${v.file}:${v.rule}`),
        ['workbench/package-lock.json:license-forbidden'],
      );
      assert.match(strictReport.violations[0].snippet, /bad-gpl/);

      // --report-only --json exits 0 while preserving the lockfile license violation
      const reportStdout = execFileSync(
        process.execPath,
        [SCRIPT_PATH, '--root', root, '--report-only', '--json'],
        { encoding: 'utf8' },
      );
      const report = JSON.parse(reportStdout);
      assert.equal(report.ok, false);
      assert.equal(report.scannedFiles, 1);
      assert.equal(report.scannedDependencies.npm, 2);
      assert.equal(report.violations.length, 1);
      assert.equal(report.violations[0].rule, 'license-forbidden');
      assert.equal(report.violations[0].file, 'workbench/package-lock.json');
      assert.match(report.violations[0].snippet, /bad-gpl/);
    },
  );
});

test('tracked-symlink: flags git-tracked dependency symlinks (mode 120000)', () => {
  const gitEnv = { ...process.env };
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ]) {
    delete gitEnv[key];
  }
  withFixture({ 'README.md': 'ok\n' }, (root) => {
    execFileSync('git', ['init', '-q'], { cwd: root, env: gitEnv });
    execFileSync('ln', ['-s', '/tmp/nonexistent-venv', join(root, '.venv')]);
    execFileSync('git', ['add', '.venv'], { cwd: root, env: gitEnv });
    const res = scanBaseCompliance({ root });
    assert.equal(res.ok, false);
    const symlinkHits = res.violations.filter((v) => v.rule === 'tracked-symlink');
    assert.equal(symlinkHits.length, 1);
    assert.equal(symlinkHits[0].file, '.venv');
  });
});

test('bio-domain-hardcode: blocks bioinformatics mode, MCP tool, and bio pack identifiers across all MIT base surfaces', () => {
  withFixture(
    {
      'workbench/src/bio-leak.ts': [
        "export const preset = 'bioinformatics-mode';",
        "export const pack = 'phytory-bio-pack';",
        "export const clean = 'neutral-domain-mode';",
      ].join('\n'),
      'workbench/dsh/bio-mcp.mjs': "export const server = 'bio_public_data';\n",
      'apps/desktop/src/bio-pack.mjs': "export const tool = 'bio_gene_lookup';\n",
      'packages/workbench-protocols/src/bio-contract.mjs': "export const q = 'bio_literature_quick_lookup';\n",
      'fixtures/smoke-fixture-pack/manifest.json': '{"id":"smoke-fixture-pack","mode":"bioinformatics-mode"}\n',
      'pipeline/new_helper.py': "PACK_NAME = 'bio_domain_pack'\nMCP = 'bio_mcp_server'\n",
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      assert.equal(res.ok, false);
      const bio = res.violations.filter((v) => v.rule === 'bio-domain-hardcode');
      assert.deepEqual(
        bio.map((v) => `${v.file}:${v.line}`).sort(),
        [
          'apps/desktop/src/bio-pack.mjs:1',
          'fixtures/smoke-fixture-pack/manifest.json:1',
          'packages/workbench-protocols/src/bio-contract.mjs:1',
          'pipeline/new_helper.py:1',
          'pipeline/new_helper.py:2',
          'workbench/dsh/bio-mcp.mjs:1',
          'workbench/src/bio-leak.ts:1',
          'workbench/src/bio-leak.ts:2',
        ],
      );
    },
  );
});

test('private-skill-source: blocks external private skill repository identifiers across MIT base surfaces', () => {
  withFixture(
    {
      'workbench/src/private-skills.ts': [
        "const a = 'codar';",
        "const b = 'SpeedAI';",
        "const c = 'diagram-to-pptx';",
        "const d = 'claude-scientific-skills';",
        "const e = 'k-dense-ai/scientific-skills';",
        "const safe = 'domain-skill-catalog';",
      ].join('\n'),
      'fixtures/smoke-fixture-pack/skills/demo/SKILL.md': 'Imported from codar external skill pack.\n',
      'workbench/dsh/private-ref.mjs': "export const repo = 'diagram-to-pptx';\n",
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      assert.equal(res.ok, false);
      const hits = res.violations.filter((v) => v.rule === 'private-skill-source');
      assert.deepEqual(
        hits.map((v) => `${v.file}:${v.line}`).sort(),
        [
          'fixtures/smoke-fixture-pack/skills/demo/SKILL.md:1',
          'workbench/dsh/private-ref.mjs:1',
          'workbench/src/private-skills.ts:1',
          'workbench/src/private-skills.ts:2',
          'workbench/src/private-skills.ts:3',
          'workbench/src/private-skills.ts:4',
          'workbench/src/private-skills.ts:5',
        ],
      );
    },
  );
});

test('network-private-host: blocks RFC1918 10/172, Tailscale CGNAT, link-local, and private remote endpoints without false positives on JS property access', () => {
  withFixture(
    {
      'workbench/src/remote-endpoints.ts': [
        "const lan10 = 'http://10.24.0.8:8080/mcp';",
        "const lan172 = 'http://172.18.4.9:9000/api';",
        "const tailscaleIp = 'http://100.88.12.34:4100/decide';",
        "const linkLocal = 'http://169.254.169.254/latest/meta-data';",
        "const tsDomain = 'https://lab-node.tail9a2b.ts.net/api';",
        "const internalUrl = 'https://clef.internal/v1/decide';",
        "const lanWs = 'wss://cluster.lan:8443/events';",
        "const localUrl = 'http://lab-gateway.local:9000/mcp';",
        "const internalHost = 'db.cluster.internal';",
        "const safeLoopback = 'http://127.0.0.1:3080/thoughtdag/api/workbench/extensions';",
        "const safeJsProp = Boolean(ctx.get('loader')?.internal);",
        "const safePublic = 'https://api.example.org/v1/health';",
      ].join('\n'),
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      assert.equal(res.ok, false);
      const net = res.violations.filter((v) => v.rule === 'network-private-host');
      assert.deepEqual(
        net.map((v) => v.line),
        [1, 2, 3, 4, 5, 6, 7, 8, 9],
      );
    },
  );
});

test('ADR-0020 report stage, isolated panel, and Python query surfaces enforce ledger isolation and domain neutrality', () => {
  withFixture(
    {
      'workbench/src/session/stage-blocks.tsx': [
        "export const badLedger = () => fetch('/api/human-decisions', { method: 'POST' });",
        "export const clean = 'kpi_strip';",
      ].join('\n'),
      'workbench/src/evidence/IsolatedDomainPanel.tsx': [
        "const forbidden = '/api/human-records';",
      ].join('\n'),
      'workbench/src/lib/session-stage-store.ts': [
        "const badWrite = fetch('/api/human-records', { method: 'POST' });",
      ].join('\n'),
      'workbench/dsh/workspace-reports.py': [
        "BAD_DOMAIN = 'Zm00001d000001'",
        "BAD_HOST = 'http://192.168.1.99:9000/api'",
      ].join('\n'),
      'packages/workbench-protocols/src/workspace-report-stage-contract.mjs': [
        "export const leaked = 'GwasRoute';",
      ].join('\n'),
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      assert.equal(res.ok, false);
      const summary = res.violations.map((v) => `${v.file}:${v.line}:${v.rule}`).sort();
      assert.deepEqual(summary, [
        'packages/workbench-protocols/src/workspace-report-stage-contract.mjs:1:domain-neutral-base',
        'workbench/dsh/workspace-reports.py:1:maize-domain-hardcode',
        'workbench/dsh/workspace-reports.py:2:network-private-host',
        'workbench/src/evidence/IsolatedDomainPanel.tsx:1:phytory-skills-ledger-isolation',
        'workbench/src/lib/session-stage-store.ts:1:phytory-skills-ledger-isolation',
        'workbench/src/session/stage-blocks.tsx:1:phytory-skills-ledger-isolation',
      ]);
    },
  );
});

test('duplicate-adr-prefix: passes when docs/adr/ uses unique 4-digit prefixes and ignores non-ADR markdown files', () => {
  withFixture(
    {
      'docs/adr/0001-alpha.md': '# ADR-0001\n',
      'docs/adr/0002-beta.md': '# ADR-0002\n',
      'docs/adr/0017-gamma.md': '# ADR-0017\n',
      'docs/adr/README.md': '# ADRs\n',
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      assert.equal(res.ok, true);
      assert.deepEqual(res.violations, []);
    },
  );
});

test('duplicate-adr-prefix: flags colliding 4-digit ADR prefixes deterministically', () => {
  withFixture(
    {
      'docs/adr/0016-unique.md': '# ADR-0016\n',
      'docs/adr/0017-foo.md': '# ADR-0017 foo\n',
      'docs/adr/0017-bar.md': '# ADR-0017 bar\n',
      'docs/adr/0018.md': '# ADR-0018\n',
      'docs/adr/0018-extra.md': '# ADR-0018 extra\n',
      'docs/adr/README.md': '# ADRs\n',
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      assert.equal(res.ok, false);
      const dupes = res.violations.filter((v) => v.rule === 'duplicate-adr-prefix');
      assert.equal(dupes.length, 2, JSON.stringify(dupes));
      assert.deepEqual(
        dupes.map((v) => ({ file: v.file, line: v.line, snippet: v.snippet })),
        [
          { file: 'docs/adr', line: 1, snippet: '0017-bar.md, 0017-foo.md' },
          { file: 'docs/adr', line: 1, snippet: '0018-extra.md, 0018.md' },
        ],
      );
      assert.match(dupes[0].message, /0017/);
      assert.match(dupes[1].message, /0018/);
    },
  );
});

const VALID_FORMA_MANIFEST = {
  schemaVersion: 1,
  upstreamRepo: 'wrong-nebula/forma',
  distributionRepo: 'GoooIce/forma',
  version: '0.4.6',
  tag: 'v0.4.6',
  commit: '8d9642ae39773206580db5689ce049fe3597339b',
  license: 'GPL-3.0-or-later',
  distributionBoundary: 'aggregate-standalone-binary',
  source: {
    url: 'https://github.com/GoooIce/forma/archive/8d9642ae39773206580db5689ce049fe3597339b.tar.gz',
    sha256: '30a4965a023214efc23f0b95497d6bcf5dcf02f41d74efc0b64fe62e69bf39ad',
    filename: 'forma-v0.4.6-source.tar.gz',
    licenseEntry: 'LICENSE',
  },
  targets: {
    'darwin-arm64': {
      url: 'https://github.com/GoooIce/forma/releases/download/v0.4.6/forma-macos-arm64.tar.gz',
      sha256: 'e0d304d4601eae3ce17e19274fa3f19cf72788a3aae3ff6c37576dab7e6737c0',
      archiveFormat: 'tar.gz',
      extractOnly: ['forma'],
      executable: 'forma',
      coreIntegrityFiles: ['forma', 'LICENSE'],
    },
    'win32-x64': {
      url: 'https://github.com/GoooIce/forma/releases/download/v0.4.6/forma-windows-x86_64.zip',
      sha256: 'ce534dac92dc9df3cc2b4bd629e0807f55abdecd44de162d87c325776ed00709',
      archiveFormat: 'zip',
      extractOnly: ['forma.exe'],
      executable: 'forma.exe',
      coreIntegrityFiles: ['forma.exe', 'LICENSE'],
    },
  },
};

test('forma-runtime allowlist: accepts exact pinned manifest with complete THIRD_PARTY_NOTICES disclosure', () => {
  assert.equal(BASE_TARGET_PATHS.packagingFormaRuntimeDir, 'packaging/forma-runtime');
  assert.equal(BASE_TARGET_PATHS.formaStandaloneManifest, 'packaging/forma-runtime/forma-standalone.json');

  const notices = readFileSync(join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  withFixture(
    {
      'packaging/forma-runtime/forma-standalone.json': `${JSON.stringify(VALID_FORMA_MANIFEST, null, 2)}\n`,
      'THIRD_PARTY_NOTICES.md': notices,
    },
    (root) => {
      const report = scanBaseCompliance({ root });
      assert.equal(report.ok, true, JSON.stringify(report.violations));
      assert.equal(report.scannedDependencies.forma, 1);
    },
  );
});

test('forma-runtime allowlist: fails closed on any tampered manifest field, forma-mcp entry, or extra directory file', () => {
  const notices = readFileSync(join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  const clone = () => JSON.parse(JSON.stringify(VALID_FORMA_MANIFEST));

  const tamperedManifests = [
    ['wrong license', () => { const m = clone(); m.license = 'GPL-3.0-only'; return m; }],
    ['wrong distributionRepo', () => { const m = clone(); m.distributionRepo = 'evil/forma'; return m; }],
    ['wrong upstreamRepo', () => { const m = clone(); m.upstreamRepo = 'other/forma'; return m; }],
    ['wrong version', () => { const m = clone(); m.version = '0.4.7'; return m; }],
    ['wrong commit', () => { const m = clone(); m.commit = '0'.repeat(40); return m; }],
    ['wrong boundary', () => { const m = clone(); m.distributionBoundary = 'linked-library'; return m; }],
    ['unexpected top-level field', () => { const m = clone(); m.extra = true; return m; }],
    ['forma-mcp in extractOnly', () => { const m = clone(); m.targets['darwin-arm64'].extractOnly = ['forma', 'forma-mcp']; return m; }],
    ['missing LICENSE in coreIntegrityFiles', () => { const m = clone(); m.targets['win32-x64'].coreIntegrityFiles = ['forma.exe']; return m; }],
    ['tampered target sha256', () => { const m = clone(); m.targets['darwin-arm64'].sha256 = 'a'.repeat(64); return m; }],
    ['tampered source sha256', () => { const m = clone(); m.source.sha256 = 'not-a-sha256'; return m; }],
    ['unexpected target platform', () => {
      const m = clone();
      m.targets['linux-x64'] = { ...m.targets['darwin-arm64'] };
      return m;
    }],
  ];

  for (const [label, makeManifest] of tamperedManifests) {
    withFixture(
      {
        'packaging/forma-runtime/forma-standalone.json': JSON.stringify(makeManifest(), null, 2),
        'THIRD_PARTY_NOTICES.md': notices,
      },
      (root) => {
        const report = scanBaseCompliance({ root });
        assert.equal(report.ok, false, `expected failure for tampered manifest: ${label}`);
        const lic = report.violations.filter((v) => v.rule === 'license-forbidden');
        assert.ok(lic.length >= 1, `expected license-forbidden violation for ${label}: ${JSON.stringify(report.violations)}`);
        assert.ok(lic.every((v) => v.file === 'packaging/forma-runtime/forma-standalone.json'));
      },
    );
  }

  // Malformed JSON fails closed
  withFixture(
    {
      'packaging/forma-runtime/forma-standalone.json': '{not-valid-json',
      'THIRD_PARTY_NOTICES.md': notices,
    },
    (root) => {
      const report = scanBaseCompliance({ root });
      assert.equal(report.ok, false);
      assert.ok(report.violations.some((v) => v.rule === 'license-forbidden' && v.file === 'packaging/forma-runtime/forma-standalone.json'));
    },
  );

  // Any extra or source file inside packaging/forma-runtime/ fails closed
  withFixture(
    {
      'packaging/forma-runtime/forma-standalone.json': JSON.stringify(VALID_FORMA_MANIFEST, null, 2),
      'packaging/forma-runtime/unexpected-helper.mjs': 'export const x = 1;\n',
      'THIRD_PARTY_NOTICES.md': notices,
    },
    (root) => {
      const report = scanBaseCompliance({ root });
      assert.equal(report.ok, false);
      assert.ok(
        report.violations.some(
          (v) => v.rule === 'license-forbidden' && v.file === 'packaging/forma-runtime/unexpected-helper.mjs',
        ),
        JSON.stringify(report.violations),
      );
    },
  );
});

test('forma-runtime attribution: requires complete Forma GPL-3.0-or-later disclosure and full text in THIRD_PARTY_NOTICES.md', () => {
  const notices = readFileSync(join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  const baseFiles = {
    'packaging/forma-runtime/forma-standalone.json': `${JSON.stringify(VALID_FORMA_MANIFEST, null, 2)}\n`,
  };

  const brokenNotices = [
    undefined,
    '',
    ...[
      /https:\/\/github\.com\/wrong-nebula\/forma/g,
      /https:\/\/github\.com\/GoooIce\/forma/g,
      /8d9642ae39773206580db5689ce049fe3597339b/g,
      /GPL-3\.0-or-later/g,
      /forma-v0\.4\.6-source\.tar\.gz/g,
      /GNU GENERAL PUBLIC LICENSE/g,
      /Version 3, 29 June 2007/g,
      /END OF TERMS AND CONDITIONS/g,
    ].map((pattern) => notices.replace(pattern, 'REMOVED')),
  ];

  for (const broken of brokenNotices) {
    withFixture(
      { ...baseFiles, ...(broken === undefined ? {} : { 'THIRD_PARTY_NOTICES.md': broken }) },
      (root) => {
        const report = scanBaseCompliance({ root });
        assert.equal(report.ok, false);
        assert.deepEqual(
          report.violations.map((v) => [v.rule, v.file]),
          [['license-attribution', 'THIRD_PARTY_NOTICES.md']],
        );
      },
    );
  }
});

test('forma-runtime exemption never relaxes MIT source, skill, or npm copyleft bans', () => {
  const notices = readFileSync(join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  withFixture(
    {
      'packaging/forma-runtime/forma-standalone.json': `${JSON.stringify(VALID_FORMA_MANIFEST, null, 2)}\n`,
      'THIRD_PARTY_NOTICES.md': notices,
      'apps/desktop/src/forma-leak.mjs': '// Licensed under GPL-3.0-or-later\nexport const x = 1;\n',
      'workbench/dsh/forma-leak.mjs': '// GNU General Public License v3\nexport const y = 2;\n',
      '.dsh/skills/forma/SKILL.md': 'Copied from upstream GPL-3.0-or-later skill.\n',
      'workbench/package-lock.json': JSON.stringify({
        name: 'workbench',
        lockfileVersion: 3,
        packages: {
          '': { name: 'workbench', license: 'MIT' },
          'node_modules/forma-gpl-dep': { version: '1.0.0', license: 'GPL-3.0-or-later' },
        },
      }),
    },
    (root) => {
      const report = scanBaseCompliance({ root });
      assert.equal(report.ok, false);
      const licFiles = report.violations
        .filter((v) => v.rule === 'license-forbidden')
        .map((v) => v.file)
        .sort();
      assert.deepEqual(licFiles, [
        '.dsh/skills/forma/SKILL.md',
        'apps/desktop/src/forma-leak.mjs',
        'workbench/dsh/forma-leak.mjs',
        'workbench/package-lock.json',
      ]);
    },
  );
});

test('scoped compliance check on packaging/forma-runtime routes manifest through scanFormaRuntimeCompliance without false positives while still scanning unexpected files', () => {
  const notices = readFileSync(join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');

  // 1. Clean scoped check on directory and exact manifest path exits with zero violations
  withFixture(
    {
      'packaging/forma-runtime/forma-standalone.json': `${JSON.stringify(VALID_FORMA_MANIFEST, null, 2)}\n`,
      'THIRD_PARTY_NOTICES.md': notices,
    },
    (root) => {
      const dirReport = scanBaseCompliance({ root, scope: ['packaging/forma-runtime'] });
      assert.equal(dirReport.ok, true, JSON.stringify(dirReport.violations));
      assert.deepEqual(dirReport.violations, []);
      assert.equal(dirReport.scannedDependencies.forma, 1);

      const fileReport = scanBaseCompliance({ root, scope: ['packaging/forma-runtime/forma-standalone.json'] });
      assert.equal(fileReport.ok, true, JSON.stringify(fileReport.violations));
      assert.deepEqual(fileReport.violations, []);
      assert.equal(fileReport.scannedDependencies.forma, 1);
    },
  );

  // 2. Tampered manifest under scoped check still fails closed via scanFormaRuntimeCompliance
  withFixture(
    {
      'packaging/forma-runtime/forma-standalone.json': JSON.stringify({ ...VALID_FORMA_MANIFEST, license: 'GPL-3.0-only' }, null, 2),
      'THIRD_PARTY_NOTICES.md': notices,
    },
    (root) => {
      const report = scanBaseCompliance({ root, scope: ['packaging/forma-runtime'] });
      assert.equal(report.ok, false);
      assert.ok(report.violations.some((v) => v.rule === 'license-forbidden' && v.file === 'packaging/forma-runtime/forma-standalone.json'));
    },
  );

  // 3. Unexpected non-manifest file inside packaging/forma-runtime/ still gets scanned by BOTH scanSourceFile and scanFormaRuntimeCompliance
  withFixture(
    {
      'packaging/forma-runtime/forma-standalone.json': `${JSON.stringify(VALID_FORMA_MANIFEST, null, 2)}\n`,
      'packaging/forma-runtime/unexpected.mjs': "const leaked = 'http://192.168.1.99:8000';\n",
      'THIRD_PARTY_NOTICES.md': notices,
    },
    (root) => {
      const report = scanBaseCompliance({ root, scope: ['packaging/forma-runtime'] });
      assert.equal(report.ok, false);
      assert.ok(report.violations.some((v) => v.rule === 'license-forbidden' && v.file === 'packaging/forma-runtime/unexpected.mjs'));
      assert.ok(report.violations.some((v) => v.rule === 'network-private-host' && v.file === 'packaging/forma-runtime/unexpected.mjs'));
    },
  );
});
