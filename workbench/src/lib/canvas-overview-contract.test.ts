import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TYPE_BADGE } from '../canvas/node-meta.ts';
import { buildForestThumbModel } from './composed-view-thumb.ts';

const SRC_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readSrc = (rel: string) => readFileSync(resolve(SRC_ROOT, rel), 'utf8');

test('TYPE_BADGE uses linear IconName identifiers and zero Unicode glyphs', () => {
  const unicodeGlyphRe = /[◉✦·✕⚖↩?]/;
  for (const [key, entry] of Object.entries(TYPE_BADGE)) {
    assert.equal('glyph' in entry, false, `TYPE_BADGE.${key} must not carry a Unicode glyph field`);
    assert.equal(typeof entry.icon, 'string', `TYPE_BADGE.${key} must specify a linear icon name`);
    assert.ok(entry.icon.length > 0, `TYPE_BADGE.${key}.icon must be non-empty`);
    assert.equal(unicodeGlyphRe.test(entry.icon), false, `TYPE_BADGE.${key}.icon must not contain Unicode glyphs`);
  }

  const thoughtSource = readSrc('canvas/nodes/ThoughtNodeCard.tsx');
  assert.equal(/[◉✦✕⚖↩]/.test(thoughtSource), false, 'ThoughtNodeCard must not render legacy Unicode symbols');
  assert.equal(/['"`]·['"`]/.test(thoughtSource), false, 'ThoughtNodeCard must not render standalone · glyph');
  assert.equal(thoughtSource.includes('.glyph'), false, 'ThoughtNodeCard must not read badge.glyph');
});

test('CSS removes legacy glyph/seal rules, width transitions, and forced !important card overrides', () => {
  const stylesCss = readSrc('styles.css');
  const redesignCss = readSrc('canvas/canvas-redesign.css');
  const examplesCss = readSrc('canvas/research-canvas-examples.css');
  const opportunityCss = readSrc('canvas/research-opportunity.css');
  const composedCss = readSrc('canvas/canvas-composed-view.css');
  const allCss = [stylesCss, redesignCss, examplesCss, opportunityCss, composedCss].join('\n');

  assert.equal(/\.wb-node--glyph\b/.test(allCss), false, 'legacy .wb-node--glyph rules must be removed');
  assert.equal(/\.wb-glyph\b/.test(allCss), false, 'legacy .wb-glyph rules must be removed');
  assert.equal(/\.wb-seal(?!-chip)\b/.test(allCss), false, 'legacy .wb-seal rules must be removed (keeping .wb-seal-chip)');
  assert.equal(/data-workbench-zoom-tier=['"]glyph['"]/.test(allCss), false, 'legacy glyph tier edge rule must be removed');
  assert.equal(/\.wb-node[^{]*\{[^}]*transition:[^;]*\bwidth\b/s.test(allCss), false, 'cross-tier node width transition must be removed');
  assert.equal(/width:\s*(320|408|240|560)px\s*!important/.test(allCss), false, 'forced !important node widths must be removed');
  assert.equal(/background:\s*#fff\s*!important/.test(examplesCss), false, 'forced !important white excerpt/pdf backgrounds must be removed');
  assert.equal(/top:\s*50%\s*!important/.test(examplesCss), false, 'forced !important horizontal port top override must be removed');
  assert.equal(/bottom:\s*12px\s*!important/.test(examplesCss), false, 'forced !important wire-out bottom override must be removed');
});

test('CSS encodes bounded overview clamp scaling and margin-bottom summary truncation', () => {
  const stylesCss = readSrc('styles.css');
  assert.ok(stylesCss.includes('clamp(15px, calc(12.5px / var(--wb-zoom, 1)), 24px)'), 'missing overview title clamp');
  assert.ok(stylesCss.includes('clamp(12px, calc(10px / var(--wb-zoom, 1)), 15px)'), 'missing overview summary clamp');
  assert.ok(stylesCss.includes('clamp(26px, calc(22px / var(--wb-zoom, 1)), 40px)'), 'missing overview badge clamp');
  assert.ok(stylesCss.includes('clamp(18px, calc(16px / var(--wb-zoom, 1)), 56px)'), 'missing frame landmark clamp');
  assert.match(stylesCss, /\.wb-overview-summary\s*\{[^}]*margin-bottom:\s*\d+px;[^}]*\}/s, 'overview summary must use margin-bottom instead of bottom padding');
});

test('all 8 canvas node renderers wire useZoomTier and expose data-node-tier without work-tier fallback exceptions', () => {
  const cardFiles = [
    'canvas/nodes/ThoughtNodeCard.tsx',
    'canvas/nodes/ContentNodeCard.tsx',
    'canvas/nodes/ParadigmNodeCard.tsx',
    'canvas/nodes/FrameNodeCard.tsx',
    'canvas/CanvasDraftNodeCard.tsx',
    'canvas/ResearchOpportunityNodeCard.tsx',
    'canvas/CanvasComposedViewCard.tsx',
  ];
  for (const rel of cardFiles) {
    const src = readSrc(rel);
    assert.ok(src.includes('useZoomTier('), `${rel} must subscribe to useZoomTier()`);
    assert.ok(src.includes('data-node-tier={tier}'), `${rel} must expose data-node-tier={tier}`);
  }
  const canvasRoute = readSrc('canvas/CanvasRoute.tsx');
  assert.ok(canvasRoute.includes('data-fold-chain=') && canvasRoute.includes('data-node-tier={tier}'), 'FoldChain must expose data-node-tier={tier}');
  const contentCard = readSrc('canvas/nodes/ContentNodeCard.tsx');
  assert.equal(contentCard.includes('cardTier'), false, 'ContentNodeCard must not keep work-tier fallback exception for file/link');
});

test('buildForestThumbModel normalizes real figure rows without fabricating missing values', () => {
  assert.equal(buildForestThumbModel('Empty', []), null);
  const thumb = buildForestThumbModel('Effect Summary', [
    { id: 'r1', candidate: 'A -> B', decision: 'keep', effect: 0.4, ciLow: 0.2, ciHigh: 0.6, unit: 'r', n: 50, maf: null, environment: null, status: null, note: null, thresholdMethod: 'fdr_bh' },
    { id: 'r2', candidate: 'C -> D', decision: 'unknown', effect: null, ciLow: null, ciHigh: null, unit: 'r', n: null, maf: null, environment: null, status: null, note: null, thresholdMethod: null },
  ]);
  assert.ok(thumb);
  assert.equal(thumb.kind, 'forest');
  assert.equal(thumb.title, 'Effect Summary');
  assert.ok(thumb.zeroRatio >= 0 && thumb.zeroRatio <= 1);
  assert.equal(thumb.rows.length, 2);
  assert.ok(thumb.rows[0].effectRatio !== null && thumb.rows[0].effectRatio > thumb.zeroRatio);
  assert.equal(thumb.rows[1].effectRatio, null, 'missing effect must remain null, never zero');
  assert.equal(thumb.rows[1].ciLowRatio, null);
  assert.equal(thumb.rows[1].ciHighRatio, null);
});
