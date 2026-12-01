import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { extractTransitionProperties, scanDesignTokens } from './check_design_tokens.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function withFixture(files, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'phytory-design-tokens-test-'));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const abs = join(dir, relPath);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, 'utf8');
    }
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('extractTransitionProperties parses multi-property declarations and cubic-bezier curves', () => {
  assert.deepEqual(
    extractTransitionProperties('transform 140ms cubic-bezier(0.22, 1, 0.36, 1), opacity 120ms ease, color 140ms ease'),
    ['transform', 'opacity', 'color'],
  );
  assert.deepEqual(extractTransitionProperties('none !important'), ['none']);
});

test('flags sub-10px arbitrary font classes, forbidden purple/neon hexes, and disallowed transitions', () => {
  withFixture(
    {
      'workbench/src/styles/workbench.css': [
        '.wb-cue { @apply text-[9.5px] text-[9px] text-[10px] text-[11px]; }',
        '.wb-bad { color: #7c3aed; transition: all 150ms ease; }',
        '.wb-ok { color: #1f5e4b; transition: transform 140ms ease, opacity 120ms ease; }',
        '@media (prefers-reduced-motion: reduce) { .wb-root * { transition-duration: 0.01ms !important; } }',
      ].join('\n'),
      'workbench/dsh/client.js': [
        'const css = `.dsh-btn{transition:background-color 140ms ease,color 140ms ease}`;',
        'const rm = `@media(prefers-reduced-motion:reduce){.dsh-btn{transition:none!important}}`;',
      ].join('\n'),
      'workbench/src/canvas/Widget.tsx': [
        'export const A = () => <span className="text-[8px]" />;',
        'export const B = () => <span className="text-[11px]" />; // design-token-ignore',
        'export const C = () => <div style={{ background: "#f5f3ff", color: "#5b21b6" }} />;',
      ].join('\n'),
      'apps/desktop/shell/loading.html': '<style>.accent { color: #5b4ce2; }</style>\n',
      'workbench/src/canvas/Widget.test.tsx': 'export const fixture = "text-[8px] #7c3aed";\n',
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, false);
      const summary = res.violations.map((v) => `${v.file}:${v.line}:${v.rule}`).sort();
      assert.deepEqual(summary, [
        'apps/desktop/shell/loading.html:1:design-forbidden-purple-neon',
        'workbench/dsh/client.js:1:design-transition-allowlist',
        'workbench/src/canvas/Widget.tsx:1:design-sub-10px-font',
        'workbench/src/canvas/Widget.tsx:3:design-forbidden-purple-neon',
        'workbench/src/styles/workbench.css:1:design-sub-10px-font',
        'workbench/src/styles/workbench.css:1:design-sub-10px-font',
        'workbench/src/styles/workbench.css:2:design-forbidden-purple-neon',
        'workbench/src/styles/workbench.css:2:design-transition-allowlist',
      ]);
    },
  );
});

test('flags missing prefers-reduced-motion guard on primary stylesheets', () => {
  withFixture(
    {
      'workbench/src/styles/workbench.css': '.wb-ok { transition: opacity 120ms ease; }\n',
      'workbench/dsh/client.js': 'const css = `.dsh-ok{transition:transform 140ms ease}`;\n',
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, false);
      const guards = res.violations.filter((v) => v.rule === 'design-reduced-motion-guard').map((v) => v.file).sort();
      assert.deepEqual(guards, ['workbench/dsh/client.js', 'workbench/src/styles/workbench.css']);
    },
  );
});

test('real repository passes design-tokens guardrail cleanly', () => {
  const res = scanDesignTokens({ root: REPO_ROOT });
  assert.equal(res.ok, true, JSON.stringify(res.violations, null, 2));
  assert.ok(res.scannedFiles > 0);
});
