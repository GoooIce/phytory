import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { extractTransitionProperties, scanDesignTokens } from './check_design_tokens.mjs';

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
