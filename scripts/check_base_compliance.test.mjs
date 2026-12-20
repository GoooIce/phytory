import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
    'workbench/src',
    'workbench/dsh',
    'pipeline/stat_charts.py',
    'pipeline/dsh_invocation.py',
    'pipeline/workbench_overlay.py',
    'pipeline/workbench_launcher.py',
    '.dsh/skills',
  ]) {
    assert.equal(serialized.includes(expected), true, `BASE_TARGET_PATHS missing ${expected}`);
  }
  assert.equal(serialized.includes('packages/domain-pack-sdk'), false, 'BASE_TARGET_PATHS must not list retired domain-pack-sdk');
  assert.equal(serialized.includes('smoke-fixture-pack'), false, 'BASE_TARGET_PATHS must not list retired smoke-fixture-pack');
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

test('license rules removed: non-permissive/unexempted licenses and missing or modified THIRD_PARTY_NOTICES.md produce zero violations', () => {
  const workbenchLockfile = {
    name: 'workbench',
    lockfileVersion: 3,
    packages: {
      '': { name: 'workbench', license: 'MIT' },
      'node_modules/gpl-pkg': { version: '1.0.0', license: 'GPL-3.0-or-later' },
      'node_modules/mpl-pkg': { version: '1.0.0', license: 'MPL-2.0' },
      'node_modules/lgpl-pkg': { version: '1.0.0', license: 'LGPL-3.0-or-later' },
      'node_modules/agpl-pkg': { version: '1.0.0', license: 'AGPL-3.0-only' },
      'node_modules/unlicensed-pkg': { version: '1.0.0', license: 'UNLICENSED' },
    },
  };
  const dshRuntimeLockfile = {
    lockfileVersion: 3,
    packages: {
      'node_modules/@deepseek-ai/dsh': { license: 'GPL-3.0-only' },
      'node_modules/@deepseek-ai/libreoffice-kit': { license: 'GPL-3.0-only' },
      'node_modules/unexpected-lgpl': { license: 'LGPL-3.0-or-later' },
      'node_modules/unexpected-mpl': { license: 'MPL-2.0' },
    },
  };
  const baseFiles = {
    'workbench/package-lock.json': JSON.stringify(workbenchLockfile, null, 2),
    'apps/desktop/package-lock.json': JSON.stringify(workbenchLockfile, null, 2),
    'packaging/dsh-runtime/package-lock.json': JSON.stringify(dshRuntimeLockfile, null, 2),
    'packaging/forma-runtime/forma-standalone.json': JSON.stringify(
      { version: '9.9.9', license: 'GPL-3.0-only', targets: {} },
      null,
      2,
    ),
    'vendor/thoughtdag/LICENSE': 'GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n',
    '.venv/lib/python3.13/site-packages/lxml-5.3.0.dist-info/METADATA': [
      'Metadata-Version: 2.1',
      'Name: lxml',
      'License: GPL-3.0',
      '',
      'lxml',
    ].join('\n'),
    'workbench/src/licensed.ts': '// Licensed under GPL-3.0-or-later and MPL-2.0\nexport const ok = true;\n',
    '.dsh/skills/example/SKILL.md': 'References CC BY-NC 4.0 and GNU General Public License v3.\n',
  };

  // Missing THIRD_PARTY_NOTICES.md produces zero violations
  withFixture(baseFiles, (root) => {
    const res = scanBaseCompliance({ root });
    assert.equal(res.ok, true, `expected zero violations without THIRD_PARTY_NOTICES.md, got: ${JSON.stringify(res.violations)}`);
    assert.deepEqual(res.violations, []);
  });

  // Modified / stripped THIRD_PARTY_NOTICES.md produces zero violations
  withFixture({ ...baseFiles, 'THIRD_PARTY_NOTICES.md': '# Modified notices\n' }, (root) => {
    const res = scanBaseCompliance({ root });
    assert.equal(res.ok, true, `expected zero violations with modified THIRD_PARTY_NOTICES.md, got: ${JSON.stringify(res.violations)}`);
    assert.deepEqual(res.violations, []);
  });

  // Non-license guardrails (e.g. network-private-host) still run on packaging/forma-runtime/
  withFixture(
    {
      'packaging/forma-runtime/forma-standalone.json': JSON.stringify({
        license: 'GPL-3.0-or-later',
        url: 'http://192.168.1.99:8000/forma.tar.gz',
      }),
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      assert.equal(res.ok, false);
      assert.deepEqual(
        res.violations.map((v) => `${v.file}:${v.rule}`),
        ['packaging/forma-runtime/forma-standalone.json:network-private-host'],
      );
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

test('domain-neutral-base: permits generic evidence metadata, figures and historical archive tests', () => {
  withFixture({
    'workbench/src/evidence.ts': "const genomeVersion = provenance.genomeVersion || 'not_recorded';\nconst statistic = 'lmm_beta';",
    'workbench/src/figures.tsx': 'export function ForestPlot() {}\nexport function MetaForestChart() {}',
    'workbench/src/archive.test.ts': "const oldPayload = 'ManhattanPlot';",
    'apps/desktop/tests/archive.test.mjs': "const oldPayload = 'RsiRoute';",
    'docs/adr/0008.md': 'GwasRoute B73 / AGPv4',
  }, root => {
    assert.deepEqual(scanBaseCompliance({ root }).violations, []);
  });
});

test('CLI supports --root, --scope, --json, and --report-only vs strict exit code', () => {
  withFixture(
    {
      'workbench/src/violating.ts': "export const id = 'ZmHSP40';\n",
      'workbench/src/clean.ts': 'export const id = 1;\n',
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
      assert.equal(strictReport.violations.length, 1);
      assert.equal(strictReport.violations[0].rule, 'maize-domain-hardcode');

      // --report-only exits 0 while preserving violation details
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
      assert.equal(reportJson.violations.length, 1);

      // --scope targeting clean file exits 0 even in strict mode
      const scopedOut = execFileSync(
        process.execPath,
        [SCRIPT_PATH, '--root', root, '--scope', 'workbench/src/clean.ts', '--json'],
        { encoding: 'utf8' },
      );
      const scopedJson = JSON.parse(scopedOut);
      assert.equal(scopedJson.ok, true);
      assert.equal(scopedJson.scannedFiles, 1);
      assert.equal(scopedJson.violations.length, 0);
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
      '.dsh/skills/demo/SKILL.md': 'Imported from codar external skill pack.\n',
      'workbench/dsh/private-ref.mjs': "export const repo = 'diagram-to-pptx';\n",
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      assert.equal(res.ok, false);
      const hits = res.violations.filter((v) => v.rule === 'private-skill-source');
      assert.deepEqual(
        hits.map((v) => `${v.file}:${v.line}`).sort(),
        [
          '.dsh/skills/demo/SKILL.md:1',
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

test('upstream-brand-leak: blocks upstream product names on user-facing surfaces while honoring explicit brand-rewrite / attribution exemptions', () => {
  withFixture(
    {
      'workbench/src/components/Banner.tsx': 'export const title = "DSH Computer Use";\n',
      'apps/desktop/shell/guide.html': '<title>DeepSeek Harness Guide</title>\n',
      'apps/desktop/src/menu.mjs': 'export const label = "MiniSkydive Mode";\n',
      'apps/desktop/src/protocol-proxy.mjs':
        'const x = html.replace("DeepSeek Harness", "Phytory"); // compliance-ignore: brand-rewrite\n',
      'apps/desktop/src/about-dialog.mjs':
        'const notice = "Powered by DeepSeek Harness"; // compliance-ignore: upstream-attribution\n',
      'workbench/src/components/Clean.tsx': 'export const title = "Phytory Computer Use";\n',
    },
    (root) => {
      const res = scanBaseCompliance({ root });
      assert.equal(res.ok, false);
      const leaks = res.violations.filter((v) => v.rule === 'upstream-brand-leak');
      assert.deepEqual(
        leaks.map((v) => v.file).sort(),
        [
          'apps/desktop/shell/guide.html',
          'apps/desktop/src/menu.mjs',
          'workbench/src/components/Banner.tsx',
        ],
      );
    },
  );
});
