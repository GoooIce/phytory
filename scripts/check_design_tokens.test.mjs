import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { computeContrastRatio, extractTransitionProperties, scanDesignTokens } from './check_design_tokens.mjs';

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
      'workbench/dsh/client-src/client.css': [
        '.dsh-btn { transition: background-color 140ms ease, color 140ms ease; }',
        '@media (prefers-reduced-motion: reduce) { .dsh-btn { transition: none !important; } }',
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
        'workbench/dsh/client-src/client.css:1:design-transition-allowlist',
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
      'workbench/dsh/client-src/client.css': '.dsh-ok { transition: transform 140ms ease; }\n',
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, false);
      const guards = res.violations.filter((v) => v.rule === 'design-reduced-motion-guard').map((v) => v.file).sort();
      assert.deepEqual(guards, ['workbench/dsh/client-src/client.css', 'workbench/src/styles/workbench.css']);
    },
  );
});

test('enforces explicit fill attribute on canvas edge SVG <path> elements', () => {
  withFixture(
    {
      'workbench/src/canvas/ThoughtEdgeView.tsx': [
        'export function Edge({ d, selected }: { d: string; selected: boolean }) {',
        '  return (',
        '    <g>',
        '      <path',
        '        className={`wb-wire-ok${selected ? " is-selected" : ""}`}',
        '        d={d}',
        '        fill="none"',
        '      />',
        '      <path d={d} fill={\'none\'} />',
        '      <path d={d} fill="#1f5e4b" />',
        '      <path d={d} /> // design-token-ignore',
        '      <path d={d} stroke="#1f5e4b" />',
        '      <path',
        '        d={d}',
        '        data-fill="none"',
        '      />',
        '      <path d={d} fill="" />',
        '    </g>',
        '  );',
        '}',
      ].join('\n'),
      'workbench/src/canvas/IconGlyph.tsx': 'export const Icon = () => <svg><path d="M0 0L4 4" /></svg>;\n',
      'workbench/src/canvas/ThoughtEdgeView.test.tsx': 'export const fixture = "<path d=\\"M0 0\\" />";\n',
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, false);
      const edgeViolations = res.violations
        .filter((v) => v.rule === 'design-edge-svg-fill-none')
        .map((v) => `${v.file}:${v.line}`);
      assert.deepEqual(edgeViolations, [
        'workbench/src/canvas/ThoughtEdgeView.tsx:12',
        'workbench/src/canvas/ThoughtEdgeView.tsx:13',
        'workbench/src/canvas/ThoughtEdgeView.tsx:17',
      ]);
    },
  );
});

test('passes design-edge-svg-fill-none when all edge <path> elements declare explicit fill', () => {
  withFixture(
    {
      'workbench/src/canvas/CustomEdge.tsx': [
        'export const CustomEdge = ({ d }: { d: string }) => (',
        '  <g>',
        '    <path d={d} fill="none" stroke="#71717a" />',
        '    {/* <path d="commented-out" /> */}',
        '  </g>',
        ');',
      ].join('\n'),
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, true, JSON.stringify(res.violations, null, 2));
    },
  );
});

test('enforces runtime Shadow DOM chrome CSS selectors when referencing components exist', () => {
  withFixture(
    {
      'workbench/src/FeedbackLayer.tsx': 'export const Tip = () => <div className="wb-tooltip" />;\n',
      'workbench/src/canvas/ThoughtEdgeView.tsx': [
        'export const Edge = ({ d, selected }: { d: string; selected: boolean }) => (',
        '  <path className={`wb-wire-motion-path${selected ? " is-selected" : ""}`} d={d} fill="none" />',
        ');',
      ].join('\n'),
      'workbench/src/styles/workbench.css': [
        '/* .wb-tooltip { position: fixed; } */',
        '.wb-tooltip-arrow { opacity: 1; }',
        '@media (prefers-reduced-motion: reduce) { .wb-root * { transition: none; } }',
      ].join('\n'),
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, false);
      const chromeViolations = res.violations
        .filter((v) => v.rule === 'design-runtime-chrome-css')
        .map((v) => v.snippet)
        .sort();
      assert.deepEqual(chromeViolations, [
        '.wb-tooltip (referenced in workbench/src/FeedbackLayer.tsx)',
        '.wb-wire-motion-path (referenced in workbench/src/canvas/ThoughtEdgeView.tsx)',
      ]);
    },
  );

  withFixture(
    {
      'workbench/src/FeedbackLayer.tsx': 'export const Tip = () => <div className="wb-tooltip" />;\n',
      'workbench/src/canvas/ThoughtEdgeView.tsx': [
        'export const Edge = ({ d }: { d: string }) => (',
        '  <path className="wb-wire-motion-path" d={d} fill="none" />',
        ');',
      ].join('\n'),
      'workbench/src/styles/workbench.css': [
        '.wb-tooltip { position: fixed; }',
        '.wb-wire-motion-path { fill: none; }',
        '@media (prefers-reduced-motion: reduce) { .wb-root * { transition: none; } }',
      ].join('\n'),
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, true, JSON.stringify(res.violations, null, 2));
    },
  );
});

test('enforces composeShadowStylesheet when main.tsx imports xyflow and workbench CSS together', () => {
  withFixture(
    {
      'workbench/src/main.tsx': [
        "import xyflowCss from '@xyflow/react/dist/style.css?inline';",
        "import workbenchCss from './styles/workbench.css?inline';",
        "import { composeShadowStylesheet, hoistShadowProperties } from './lib/shadow-tailwind.ts';",
        '// composeShadowStylesheet(xyflowCss, workbenchCss)',
        'export const css = hoistShadowProperties(`${xyflowCss}\\n${workbenchCss}`);',
      ].join('\n'),
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, false);
      const layerViolations = res.violations.filter((v) => v.rule === 'design-shadow-vendor-layer');
      assert.equal(layerViolations.length, 1);
      assert.equal(layerViolations[0].file, 'workbench/src/main.tsx');
      assert.equal(layerViolations[0].line, 1);
    },
  );

  withFixture(
    {
      'workbench/src/main.tsx': [
        "import xyflowCss from '@xyflow/react/dist/style.css?inline';",
        "import workbenchCss from './styles/workbench.css?inline';",
        "import { composeShadowStylesheet, hoistShadowProperties } from './lib/shadow-tailwind.ts';",
        'export const css = hoistShadowProperties(composeShadowStylesheet(xyflowCss, workbenchCss));',
      ].join('\n'),
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, true, JSON.stringify(res.violations, null, 2));
    },
  );
});

test('clean multi-surface fixture passes all design-token guardrails and supports scope filtering', () => {
  withFixture(
    {
      'workbench/src/main.tsx': [
        "import xyflowCss from '@xyflow/react/dist/style.css?inline';",
        "import workbenchCss from './styles/workbench.css?inline';",
        "import { composeShadowStylesheet, hoistShadowProperties } from './lib/shadow-tailwind.ts';",
        'export const css = hoistShadowProperties(composeShadowStylesheet(xyflowCss, workbenchCss));',
      ].join('\n'),
      'workbench/src/FeedbackLayer.tsx': 'export const Tip = () => <div className="wb-tooltip text-[11px]" />;\n',
      'workbench/src/canvas/ThoughtEdgeView.tsx':
        'export const Edge = ({ d }: { d: string }) => <path className="wb-wire-motion-path" d={d} fill="none" />;\n',
      'workbench/src/styles/workbench.css': [
        '.wb-tooltip { position: fixed; color: #1f5e4b; transition: opacity 120ms ease; }',
        '.wb-wire-motion-path { fill: none; }',
        '@media (prefers-reduced-motion: reduce) { .wb-root * { transition-duration: 0.01ms !important; } }',
      ].join('\n'),
      'apps/desktop/shell/loading.html': '<style>.accent { color: #1f5e4b; }</style>\n',
      'workbench/dsh/client-src/client.css': [
        '.dsh-btn { transition: transform 140ms ease, opacity 120ms ease; }',
        '@media (prefers-reduced-motion: reduce) { .dsh-btn { transition: none !important; } }',
      ].join('\n'),
    },
    (root) => {
      const full = scanDesignTokens({ root });
      assert.equal(full.ok, true, JSON.stringify(full.violations, null, 2));
      assert.equal(full.scannedFiles, 6);

      const scoped = scanDesignTokens({ root, scope: ['apps/desktop/shell/loading.html'] });
      assert.equal(scoped.ok, true, JSON.stringify(scoped.violations, null, 2));
      assert.equal(scoped.scannedFiles, 1);
    },
  );
});

test('covers ADR-0020 report stage blocks and isolated domain panel surfaces against token regressions', () => {
  withFixture(
    {
      'workbench/src/session/stage-blocks.tsx': [
        'export const KpiTile = () => <span className="text-[9px]" style={{ color: "#7c3aed" }} />;',
      ].join('\n'),
      'workbench/src/evidence/IsolatedDomainPanel.tsx': [
        'export const Panel = () => <div className="text-[8.5px]" style={{ background: "#4f46e5" }} />;',
      ].join('\n'),
      'workbench/src/styles/workbench.css': [
        '.wb-report-replay-banner { transition: all 140ms ease; }',
        '@media (prefers-reduced-motion: reduce) { .wb-root * { transition: none; } }',
      ].join('\n'),
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, false);
      const summary = res.violations.map((v) => `${v.file}:${v.line}:${v.rule}`).sort();
      assert.deepEqual(summary, [
        'workbench/src/evidence/IsolatedDomainPanel.tsx:1:design-forbidden-purple-neon',
        'workbench/src/evidence/IsolatedDomainPanel.tsx:1:design-sub-10px-font',
        'workbench/src/session/stage-blocks.tsx:1:design-forbidden-purple-neon',
        'workbench/src/session/stage-blocks.tsx:1:design-sub-10px-font',
        'workbench/src/styles/workbench.css:1:design-transition-allowlist',
      ]);
    },
  );
});

test('flags unbalanced braces, unclosed block comments, and unclosed string quotes in CSS files', () => {
  withFixture(
    {
      'workbench/src/styles/unclosed-brace.css': [
        '.wb-card {',
        '  color: #18181b;',
        '  /* { ignored brace inside comment */',
      ].join('\n'),
      'workbench/src/styles/extra-close.css': [
        '.wb-card { content: "}"; }',
        '}',
      ].join('\n'),
      'workbench/src/styles/unclosed-comment.css': [
        '.wb-ok { opacity: 1; }',
        '/* forgotten comment close',
        '.wb-after { opacity: 0; }',
      ].join('\n'),
      'workbench/src/styles/unclosed-quote.css': [
        '.wb-quoted {',
        '  content: "missing end quote;',
        '  opacity: 1;',
        '}',
      ].join('\n'),
      'workbench/src/styles/valid-syntax.css': [
        '/* balanced { and " inside comment */',
        '@media (prefers-reduced-motion: reduce) {',
        '  .wb-ok {',
        '    content: "escaped \\"quote\\" and } brace";',
        "    font-family: 'Geist', sans-serif;",
        '  }',
        '}',
      ].join('\n'),
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, false);
      const syntaxViolations = res.violations
        .filter((v) => v.rule === 'design-css-brace-syntax')
        .map((v) => `${v.file}:${v.line}`)
        .sort();
      assert.deepEqual(syntaxViolations, [
        'workbench/src/styles/extra-close.css:2',
        'workbench/src/styles/unclosed-brace.css:1',
        'workbench/src/styles/unclosed-comment.css:2',
        'workbench/src/styles/unclosed-quote.css:2',
      ]);
    },
  );
});

test('flags CSS-wide keywords combined with other tokens inside CSS shorthands while allowing standalone values', () => {
  withFixture(
    {
      'workbench/dsh/client-src/client.css': [
        '.dsh-ok {',
        '  font: inherit;',
        '  border: initial !important;',
        '  margin: /* reset */ unset;',
        '  background: revert;',
        '  outline: revert-layer;',
        '  font-family: inherit;',
        '  --custom-font: 13px inherit;',
        '  font: 13px/1.5 "Inherit", sans-serif;',
        '  animation: wb-initial-fade 150ms ease;',
        '  /* font: 500 13px/1 inherit; */',
        '  font: 500 13px/1 inherit; /* design-token-ignore */',
        '}',
        '.dsh-bad {',
        '  font: 500 13px/1 inherit;',
        '  border: 1px solid initial;',
        '  margin: 0 unset;',
        '  padding: 4px 8px revert !important;',
        '  background: #faf9f6 revert-layer;',
        '  outline: 2px solid inherit;',
        '  animation: fade-in 200ms initial;',
        '  transition: opacity 140ms ease, inherit;',
        '}',
        '.dsh-multiline {',
        '  font:',
        '    600 12px/1.2',
        '    inherit;',
        '}',
        '@media (prefers-reduced-motion: reduce) { .dsh-ok { transition: none; } }',
      ].join('\n'),
      'apps/desktop/shell/custom.css': '.shell-bad { margin: 4px initial }\n',
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, false);
      const shorthandViolations = res.violations
        .filter((v) => v.rule === 'design-css-shorthand-wide-keyword')
        .map((v) => `${v.file}:${v.line}`)
        .sort();
      assert.deepEqual(shorthandViolations, [
        'apps/desktop/shell/custom.css:1',
        'workbench/dsh/client-src/client.css:15',
        'workbench/dsh/client-src/client.css:16',
        'workbench/dsh/client-src/client.css:17',
        'workbench/dsh/client-src/client.css:18',
        'workbench/dsh/client-src/client.css:19',
        'workbench/dsh/client-src/client.css:20',
        'workbench/dsh/client-src/client.css:21',
        'workbench/dsh/client-src/client.css:22',
        'workbench/dsh/client-src/client.css:25',
      ]);
    },
  );
});

test('computeContrastRatio matches WCAG 2.1 reference luminance ratios', () => {
  assert.equal(Number(computeContrastRatio('#000000', '#ffffff').toFixed(2)), 21);
  assert.equal(Number(computeContrastRatio('#fff', '#000').toFixed(2)), 21);
  assert.equal(Number(computeContrastRatio('#ffffff', '#ffffff').toFixed(2)), 1);
  // WCAG 2.1 AA boundary reference grays on white: #767676 passes (~4.54), #777777 fails (~4.48)
  assert.ok(computeContrastRatio('#767676', '#ffffff') >= 4.5);
  assert.ok(computeContrastRatio('#777777', '#ffffff') < 4.5);
  assert.equal(computeContrastRatio('var(--td-ink)', '#ffffff'), null);
});

test('enforces WCAG 2.1 AA (>= 4.5:1) contrast for paired tokens across themes in client.css and tailwind-tokens.css', () => {
  withFixture(
    {
      'workbench/dsh/client-src/client.css': [
        '.dsh-td-sidebar {',
        '  --td-accent: #1f5e4b;',
        '  --td-accent-hover: #17493a;',
        '  --td-on-accent: #ffffff;',
        '  --td-badge-bg: #eef5f2;',
        '  --td-badge-ink: #17493a;',
        '  --td-danger: #a62626;',
        '  --td-danger-bg: #a62626;',
        '  --td-on-danger: #ffffff;',
        '}',
        '[data-phytory-theme="precision-dark"] .dsh-td-sidebar {',
        '  --td-accent: #22c58b;',
        '  --td-accent-hover: #38d69d;',
        '  --td-badge-bg: #122a24;',
        '  --td-badge-ink: #1f4f41;',
        '  --td-danger: #ef6b6b;',
        '  --td-danger-bg: #e55353;',
        '  --td-on-danger: #ffffff;',
        '}',
        '[data-phytory-theme="command-dark"] .dsh-td-sidebar {',
        '  --td-danger: #f87171;',
        '  --td-danger-bg: #ef6b6b;',
        '  --td-on-danger: #ffffff; /* design-token-ignore */',
        '}',
        '@media (prefers-reduced-motion: reduce) { .dsh-td-sidebar { transition: none; } }',
      ].join('\n'),
      'workbench/src/styles/tailwind-tokens.css': [
        '@theme {',
        '  --color-paper: #faf9f6;',
        '  --color-surface: #ffffff;',
        '  --color-ink: #18181b;',
        '  --color-ink-muted: #52525b;',
        '  --color-ink-faint: #71717a;',
        '  --color-botanical: #22c58b;',
        '  --color-botanical-hover: #17493a;',
        '  --color-botanical-tint: #eef5f2;',
        '  --color-on-botanical: #ffffff;',
        '  --color-status-ok: #1f6e50;',
        '  --color-status-warn: #9a5b13;',
        '  --color-status-warn-hover: #78440c;',
        '  --color-status-warn-tint: #fdf6ec;',
        '  --color-status-danger: #a62626;',
        '  --color-status-danger-tint: #fdf2f2;',
        '  --color-on-status: #ffffff;',
        '}',
      ].join('\n'),
      'workbench/src/styles/workbench.css': [
        '.wb-root[data-theme="precision-dark"] {',
        '  --color-status-danger: #ef6b6b;',
        '}',
        '@media (prefers-reduced-motion: reduce) { .wb-root * { transition: none; } }',
      ].join('\n'),
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, false);
      const contrastViolations = res.violations
        .filter((v) => v.rule === 'design-token-contrast')
        .map((v) => {
          const pair = /for (--[a-z-]+) \([^)]+\) on (--[a-z-]+)/.exec(v.message);
          return `${v.file}:${v.line}:${pair ? `${pair[1]}/${pair[2]}` : v.snippet}`;
        })
        .sort();
      assert.deepEqual(contrastViolations, [
        'workbench/dsh/client-src/client.css:12:--td-on-accent/--td-accent',
        'workbench/dsh/client-src/client.css:13:--td-on-accent/--td-accent-hover',
        'workbench/dsh/client-src/client.css:15:--td-badge-ink/--td-badge-bg',
        'workbench/dsh/client-src/client.css:18:--td-on-danger/--td-danger',
        'workbench/dsh/client-src/client.css:18:--td-on-danger/--td-danger-bg',
        'workbench/src/styles/tailwind-tokens.css:10:--color-on-botanical/--color-botanical',
        'workbench/src/styles/tailwind-tokens.css:7:--color-botanical/--color-botanical-tint',
        'workbench/src/styles/workbench.css:2:--color-on-status/--color-status-danger',
        'workbench/src/styles/workbench.css:2:--color-status-danger/--color-status-danger-tint',
      ]);
    },
  );

  withFixture(
    {
      'workbench/dsh/client-src/client.css': [
        '.dsh-td-sidebar {',
        '  --td-accent: #1f5e4b;',
        '  --td-accent-hover: #17493a;',
        '  --td-on-accent: #ffffff;',
        '  --td-badge-bg: #eef5f2;',
        '  --td-badge-ink: #17493a;',
        '  --td-danger: #a62626;',
        '  --td-danger-bg: #a62626;',
        '  --td-on-danger: #ffffff;',
        '}',
        '[data-phytory-theme="precision-dark"] .dsh-td-sidebar {',
        '  --td-accent: #22c58b;',
        '  --td-accent-hover: #38d69d;',
        '  --td-on-accent: #04150f;',
        '  --td-badge-bg: #122a24;',
        '  --td-badge-ink: #38d69d;',
        '  --td-danger: #ef6b6b;',
        '  --td-danger-bg: #e55353;',
        '  --td-on-danger: #081016;',
        '}',
        '@media (prefers-reduced-motion: reduce) { .dsh-td-sidebar { transition: none; } }',
      ].join('\n'),
      'workbench/src/styles/tailwind-tokens.css': [
        '@theme {',
        '  --color-paper: #faf9f6;',
        '  --color-surface: #ffffff;',
        '  --color-ink: #18181b;',
        '  --color-ink-muted: #52525b;',
        '  --color-ink-faint: #71717a;',
        '  --color-botanical: #1f5e4b;',
        '  --color-botanical-hover: #17493a;',
        '  --color-botanical-tint: #eef5f2;',
        '  --color-on-botanical: #ffffff;',
        '  --color-status-ok: #1f6e50;',
        '  --color-status-warn: #9a5b13;',
        '  --color-status-warn-hover: #78440c;',
        '  --color-status-warn-tint: #fdf6ec;',
        '  --color-status-danger: #a62626;',
        '  --color-status-danger-tint: #fdf2f2;',
        '  --color-on-status: #ffffff;',
        '}',
      ].join('\n'),
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, true, JSON.stringify(res.violations, null, 2));
    },
  );
});

test('design-shadow-host-theme-parity rejects .wb-root[data-theme] token blocks missing :host parity', () => {
  withFixture(
    {
      'workbench/src/styles/workbench.css': [
        '.wb-root[data-theme="precision-dark"] {',
        '  --color-paper: #0a0f14;',
        '  --color-ink: #eef4f8;',
        '}',
        '@media (prefers-reduced-motion: reduce) {}',
      ].join('\n'),
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, false);
      assert.ok(
        res.violations.some((v) => v.rule === 'design-shadow-host-theme-parity' && v.message.includes('precision-dark')),
        JSON.stringify(res.violations, null, 2),
      );
    },
  );
});

test('design-shadow-host-theme-parity passes when :host([data-theme]) mirrors .wb-root[data-theme]', () => {
  withFixture(
    {
      'workbench/src/styles/workbench.css': [
        ':host([data-theme="precision-dark"]),',
        '.wb-root[data-theme="precision-dark"] {',
        '  --color-paper: #0a0f14;',
        '  --color-ink: #eef4f8;',
        '}',
        '@media (prefers-reduced-motion: reduce) {}',
      ].join('\n'),
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, true, JSON.stringify(res.violations, null, 2));
    },
  );
});

test('design-shadow-portal-chrome catches missing portal font-family, reduced-motion omission, and unguarded animation', () => {
  withFixture(
    {
      'workbench/src/styles/workbench.css': [
        '.wb-menu {',
        '  position: fixed;',
        '}',
        '.wb-pulse-badge {',
        '  animation: wb-pulse 1.5s infinite;',
        '}',
        '@media (prefers-reduced-motion: reduce) {',
        '  .wb-root * { animation-duration: 0.01ms !important; }',
        '}',
      ].join('\n'),
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, false);
      const portalViolations = res.violations.filter((v) => v.rule === 'design-shadow-portal-chrome');
      assert.equal(portalViolations.length, 3, JSON.stringify(portalViolations, null, 2));
      assert.ok(portalViolations.some((v) => v.message.includes('font-family')));
      assert.ok(portalViolations.some((v) => v.message.includes('prefers-reduced-motion: reduce') && v.message.includes('.wb-menu')));
      assert.ok(portalViolations.some((v) => v.message.includes('wb-pulse-badge')));
    },
  );
});

test('design-shadow-portal-chrome passes when portals declare font-family and motion rules respect prefers-reduced-motion', () => {
  withFixture(
    {
      'workbench/src/styles/workbench.css': [
        '.wb-menu {',
        '  font-family: var(--font-sans);',
        '}',
        '@media (prefers-reduced-motion: no-preference) {',
        '  .wb-pulse-badge { animation: wb-pulse 1.5s infinite; }',
        '}',
        '.wb-wire-motion-path {',
        '  animation: wbWirePass 960ms ease-in-out infinite;',
        '}',
        '@media (prefers-reduced-motion: reduce) {',
        '  .wb-menu { animation-duration: 0.01ms !important; }',
        '  .wb-wire-motion-path { animation: none; }',
        '}',
      ].join('\n'),
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, true, JSON.stringify(res.violations, null, 2));
    },
  );
});

test('design-muted-text-opacity flags active muted/faint text dimmed by opacity while allowing disabled states', () => {
  withFixture(
    {
      'workbench/src/styles/workbench.css': [
        '.wb-tab-kbd {',
        '  @apply text-ink-muted opacity-70;',
        '}',
        '.wb-subtle-note {',
        '  color: var(--color-ink-faint);',
        '  opacity: 0.65;',
        '}',
        '.wb-btn-ok {',
        '  @apply text-ink-muted disabled:opacity-50;',
        '}',
        '.wb-btn-disabled:disabled {',
        '  color: var(--color-ink-muted);',
        '  opacity: 0.5;',
        '}',
        '@media (prefers-reduced-motion: reduce) {}',
      ].join('\n'),
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, false);
      const opacityViolations = res.violations.filter((v) => v.rule === 'design-muted-text-opacity');
      assert.equal(opacityViolations.length, 2, JSON.stringify(opacityViolations, null, 2));
      assert.ok(opacityViolations.some((v) => v.message.includes('.wb-tab-kbd')));
      assert.ok(opacityViolations.some((v) => v.message.includes('.wb-subtle-note')));
    },
  );
});

test('enforces canvas inline panel and undo toast CSS selectors in workbench.css (Ticket #240)', () => {
  const fixtureComponents = {
    'workbench/src/FeedbackLayer.tsx': [
      'export const Toast = () => (',
      '  <div className="wb-toasts"><button className="wb-toast-undo-btn">Undo</button></div>',
      ');',
    ].join('\n'),
    'workbench/src/canvas/PhytorySpecHandoffPanel.tsx':
      'export const Panel = () => <section className="wb-spec-handoff-panel" />;\n',
    'workbench/src/canvas/PhytorySpecTicketsPanel.tsx': [
      'export const Spec = () => (',
      '  <section className="wb-spec-workflow-panel"><button className="wb-work-mini-btn">Act</button></section>',
      ');',
    ].join('\n'),
    'workbench/src/canvas/HandoffPanel.tsx':
      'export const Handoff = () => <section className="wb-handoff-panel" />;\n',
    'workbench/src/canvas/WaitWhatInlineBox.tsx':
      'export const WaitWhat = () => <section className="wb-wait-what-box" />;\n',
  };

  withFixture(
    {
      ...fixtureComponents,
      'workbench/src/styles/workbench.css':
        '@media (prefers-reduced-motion: reduce) { .wb-root * { transition: none; } }\n',
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, false);
      const chromeViolations = res.violations
        .filter((v) => v.rule === 'design-runtime-chrome-css')
        .map((v) => v.snippet)
        .sort();
      assert.deepEqual(chromeViolations, [
        '.wb-handoff-panel (referenced in workbench/src/canvas/HandoffPanel.tsx)',
        '.wb-spec-handoff-panel (referenced in workbench/src/canvas/PhytorySpecHandoffPanel.tsx)',
        '.wb-spec-workflow-panel (referenced in workbench/src/canvas/PhytorySpecTicketsPanel.tsx)',
        '.wb-toast-undo-btn (referenced in workbench/src/FeedbackLayer.tsx)',
        '.wb-toasts (referenced in workbench/src/FeedbackLayer.tsx)',
        '.wb-wait-what-box (referenced in workbench/src/canvas/WaitWhatInlineBox.tsx)',
        '.wb-work-mini-btn (referenced in workbench/src/canvas/PhytorySpecTicketsPanel.tsx)',
      ]);
    },
  );

  withFixture(
    {
      ...fixtureComponents,
      'workbench/src/styles/workbench.css': [
        '.wb-toasts { position: fixed; }',
        '.wb-toast-undo-btn { display: inline-flex; }',
        '.wb-spec-handoff-panel { display: flex; }',
        '.wb-spec-workflow-panel { display: flex; }',
        '.wb-work-mini-btn { display: inline-flex; }',
        '.wb-handoff-panel { display: flex; }',
        '.wb-wait-what-box { display: flex; }',
        '@media (prefers-reduced-motion: reduce) { .wb-root * { transition: none; } }',
      ].join('\n'),
    },
    (root) => {
      const res = scanDesignTokens({ root });
      assert.equal(res.ok, true, JSON.stringify(res.violations, null, 2));
    },
  );
});
