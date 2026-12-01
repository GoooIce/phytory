import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TYPE_BADGE } from '../canvas/node-meta.ts';
import { resolveThoughtOverviewStatus } from './canvas-card-layout.ts';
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
  const allCss = readSrc('styles/workbench.css');

  assert.equal(/\.wb-node--glyph\b/.test(allCss), false, 'legacy .wb-node--glyph rules must be removed');
  assert.equal(/\.wb-glyph\b/.test(allCss), false, 'legacy .wb-glyph rules must be removed');
  assert.equal(/\.wb-seal(?!-chip)\b/.test(allCss), false, 'legacy .wb-seal rules must be removed (keeping .wb-seal-chip)');
  assert.equal(/data-workbench-zoom-tier=['"]glyph['"]/.test(allCss), false, 'legacy glyph tier edge rule must be removed');
  assert.equal(/\.wb-node[^{]*\{[^}]*transition:[^;]*\bwidth\b/s.test(allCss), false, 'cross-tier node width transition must be removed');
  assert.equal(/width:\s*(320|408|240|560)px\s*!important/.test(allCss), false, 'forced !important node widths must be removed');
  assert.equal(/background:\s*#fff\s*!important/.test(allCss), false, 'forced !important white excerpt/pdf backgrounds must be removed');
  assert.equal(/top:\s*50%\s*!important/.test(allCss), false, 'forced !important horizontal port top override must be removed');
  assert.equal(/bottom:\s*12px\s*!important/.test(allCss), false, 'forced !important wire-out bottom override must be removed');
});

test('CSS encodes bounded overview clamp scaling and margin-bottom summary truncation', () => {
  const stylesCss = readSrc('styles/workbench.css');
  assert.ok(stylesCss.includes('clamp(15px, calc(12.5px / var(--wb-zoom, 1)), 24px)'), 'missing overview title clamp');
  assert.ok(stylesCss.includes('clamp(12px, calc(10px / var(--wb-zoom, 1)), 15px)'), 'missing overview summary clamp');
  assert.ok(stylesCss.includes('clamp(26px, calc(22px / var(--wb-zoom, 1)), 40px)'), 'missing overview badge clamp');
  assert.ok(stylesCss.includes('clamp(18px, calc(16px / var(--wb-zoom, 1)), 56px)'), 'missing frame landmark clamp');
  assert.match(stylesCss, /\.wb-overview-summary\s*\{[^}]*margin-bottom:\s*\d+px;[^}]*\}/s, 'overview summary must use margin-bottom instead of bottom padding');
});

test('all 7 canvas node renderers wire useZoomTier and expose data-node-tier without work-tier fallback exceptions', () => {
  const cardFiles = [
    'canvas/nodes/ThoughtNodeCard.tsx',
    'canvas/nodes/ContentNodeCard.tsx',
    'canvas/nodes/ParadigmNodeCard.tsx',
    'canvas/nodes/FrameNodeCard.tsx',
    'canvas/CanvasDraftNodeCard.tsx',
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

test('port handles are decoupled from --wb-zoom, coaxially aligned at top: 50%, and reveal on demand in overview', () => {
  const allCss = readSrc('styles/workbench.css');
  const nodePortsSrc = readSrc('canvas/NodePorts.tsx');

  // Handle itself must stay fixed in flow coordinates (no zoom-scaled width/height on .react-flow__handle.wb-port)
  assert.equal(
    /\.react-flow__handle\.wb-port\s*\{[^}]*--wb-zoom/s.test(allCss),
    false,
    '.react-flow__handle.wb-port must not scale its own box with --wb-zoom',
  );
  // No legacy bottom-offset right port
  assert.equal(
    /\.wb-handle--out[^{]*\{[^}]*bottom:\s*12px/s.test(allCss),
    false,
    'legacy bottom: 12px on wb-handle--out must be removed in favor of top: 50% coaxial alignment',
  );
  // Inner hit target & visible port dot rendered inside Handle
  assert.ok(nodePortsSrc.includes('wb-port-hit'), 'NodePorts must render inner .wb-port-hit target');
  assert.ok(nodePortsSrc.includes('wb-port-dot'), 'NodePorts must render inner .wb-port-dot visual indicator');
  // Overview hides port dots by default and reveals on hover/selected/wiring
  assert.match(
    allCss,
    /data-workbench-zoom-tier=['"]overview['"][^{]*\.wb-port-dot[^{]*\{[^}]*opacity:\s*0/s,
    'overview tier must hide port dots by default',
  );
  assert.match(
    allCss,
    /\.wb-stage\.is-wiring[^{]*\.wb-port-dot/s,
    'active wire drag must reveal port dots in overview',
  );
});

test('edges use continuous screen-pixel stroke, userSpaceOnUse markers, measured rects, and hide passive labels in overview', () => {
  const canvasRouteSrc = readSrc('canvas/CanvasRoute.tsx');
  const edgeViewSrc = readSrc('canvas/ThoughtEdgeView.tsx');
  const stylesCss = readSrc('styles/workbench.css');

  assert.ok(
    canvasRouteSrc.includes('markerUnits="userSpaceOnUse"'),
    'SVG arrow markers must use markerUnits="userSpaceOnUse"',
  );
  assert.ok(
    canvasRouteSrc.includes('computeArrowMarkerSize'),
    'SVG arrow markers must apply bounded inverse-zoom sizing via computeArrowMarkerSize',
  );
  assert.ok(
    stylesCss.includes('clamp(0.9px, calc(1.7px / var(--wb-zoom, 1)), 6.8px)'),
    'edge paths must use continuous screen-pixel stroke width clamp(0.9px, 1.7px / zoom, 6.8px)',
  );
  assert.ok(
    edgeViewSrc.includes('useInternalNode'),
    'ThoughtEdgeView must read real measured node rectangles via useInternalNode',
  );
  assert.ok(
    edgeViewSrc.includes('useZoomTier'),
    'ThoughtEdgeView must subscribe to useZoomTier to hide passive labels in overview',
  );
  // Regression guard: motion pulse <path> must never fall back to SVG default fill: black.
  assert.match(
    edgeViewSrc,
    /className=\{`wb-wire-motion-path[^`]*`\}[\s\S]*?fill="none"/,
    'ThoughtEdgeView .wb-wire-motion-path must declare explicit fill="none"',
  );
  assert.match(
    stylesCss,
    /\.wb-wire-motion-path\s*\{[^}]*fill:\s*none;[^}]*pointer-events:\s*none;[^}]*opacity:\s*0;/s,
    'workbench.css must style .wb-wire-motion-path with fill: none, pointer-events: none, and default opacity: 0',
  );
  assert.match(stylesCss, /@keyframes\s+wbWirePass\b/, 'workbench.css must define @keyframes wbWirePass');
  assert.match(stylesCss, /\.wb-edge-chip\s*\{/, 'workbench.css must define .wb-edge-chip');
  assert.match(stylesCss, /\.wb-edge-scissors\s*\{/, 'workbench.css must define .wb-edge-scissors');
  assert.match(stylesCss, /\.wb-edge-merge\s*\{/, 'workbench.css must define .wb-edge-merge');
  assert.match(stylesCss, /\.react-flow__edgeupdater\s*\{/, 'workbench.css must define .react-flow__edgeupdater');

  const mainSrc = readSrc('main.tsx');
  assert.ok(
    mainSrc.includes('composeShadowStylesheet(xyflowCss, workbenchCss)'),
    'main.tsx must layer xyflowCss via composeShadowStylesheet so unlayered vendor rules cannot override @layer components',
  );
});

test('all overview node cards support double-click focus-to-work and FrameNodeCard title fits frame viewport', () => {
  const cardFiles = [
    'canvas/nodes/ThoughtNodeCard.tsx',
    'canvas/nodes/ContentNodeCard.tsx',
    'canvas/nodes/ParadigmNodeCard.tsx',
    'canvas/CanvasDraftNodeCard.tsx',
    'canvas/CanvasComposedViewCard.tsx',
  ];
  for (const rel of cardFiles) {
    const src = readSrc(rel);
    assert.ok(src.includes('onDoubleClick'), `${rel} must support double-click to focus back to work tier`);
  }
  const frameSrc = readSrc('canvas/nodes/FrameNodeCard.tsx');
  assert.ok(
    frameSrc.includes('focusNode(id)'),
    'FrameNodeCard overview title double-click must trigger frame viewport fit',
  );
});

test('Finding 7: cancelled ThoughtNode snapshot renders cancelled (已取消) overview status even with partial response/summary', () => {
  const cancelledDsh = resolveThoughtOverviewStatus({
    dshTurnState: 'cancelled',
    response: '中途截断的部分回答',
    summary: '部分摘要',
  });
  assert.equal(cancelledDsh.status, 'cancelled');
  assert.equal(cancelledDsh.label, '已取消');

  const cancelledExec = resolveThoughtOverviewStatus({
    canvasExecutionEndReason: 'cancelled',
    response: '受管任务被停止前的部分文本',
  });
  assert.equal(cancelledExec.status, 'cancelled');
  assert.equal(cancelledExec.label, '已取消');

  const completed = resolveThoughtOverviewStatus({
    dshTurnState: 'completed',
    response: '完整回答',
  });
  assert.equal(completed.status, 'done');

  const running = resolveThoughtOverviewStatus({
    dshTurnState: 'running',
    response: '流式生成中',
  });
  assert.equal(running.status, 'running');
  assert.equal(running.label, '运行中');

  const thoughtSrc = readSrc('canvas/nodes/ThoughtNodeCard.tsx');
  assert.ok(
    thoughtSrc.includes('resolveThoughtOverviewStatus('),
    'ThoughtNodeCard must resolve overview status through resolveThoughtOverviewStatus',
  );
});

test('canvas bottom HUD co-locates zoom pill and legend in a single flex bar without overlapping absolute anchors', () => {
  const canvasRouteSrc = readSrc('canvas/CanvasRoute.tsx');
  const stylesCss = readSrc('styles/workbench.css');
  const examplesCss = stylesCss;

  // Both pills must live inside a single shared bottom HUD container in DOM order (zoom first, legend second).
  const hudMatch = canvasRouteSrc.match(
    /<div className="wb-canvas-bottom-hud[^"]*"[^>]*data-canvas-bottom-hud=""[^>]*>([\s\S]*?)<\/div>\s*\{nodes\.length === 0/,
  );
  assert.ok(hudMatch, 'CanvasRoute must wrap zoom pill and legend inside .wb-canvas-bottom-hud[data-canvas-bottom-hud]');
  const hudMarkup = hudMatch[1];
  const zoomIdx = hudMarkup.indexOf('data-workbench-zoom-pill=');
  const legendIdx = hudMarkup.indexOf('data-canvas-legend=');
  assert.ok(zoomIdx >= 0 && legendIdx > zoomIdx, 'zoom pill must precede canvas legend inside .wb-canvas-bottom-hud');

  // The shared HUD container uses wrapping flexbox with pass-through pointer events.
  assert.match(
    stylesCss,
    /\.wb-canvas-bottom-hud\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap;[^}]*pointer-events:\s*none;/s,
    '.wb-canvas-bottom-hud must be a wrapping flex container with pointer-events: none',
  );

  // Neither pill may independently claim position: absolute (which caused .wb-canvas-legend to cover .wb-zoom-pill).
  const legendRule = stylesCss.match(/\.wb-canvas-legend\s*\{([^}]*)\}/s)?.[1] ?? '';
  assert.ok(legendRule.length > 0, 'missing .wb-canvas-legend CSS rule');
  assert.equal(/position:\s*absolute/.test(legendRule), false, '.wb-canvas-legend must not use independent position: absolute');
  assert.match(legendRule, /pointer-events:\s*auto;/, '.wb-canvas-legend must re-enable pointer-events: auto');

  const zoomRule = examplesCss.match(/\.wb-zoom-pill\s*\{([^}]*)\}/s)?.[1] ?? '';
  assert.ok(zoomRule.length > 0, 'missing .wb-zoom-pill CSS rule');
  assert.equal(/position:\s*absolute/.test(zoomRule), false, '.wb-zoom-pill must not use independent position: absolute');
  assert.match(zoomRule, /pointer-events:\s*auto;/, '.wb-zoom-pill must re-enable pointer-events: auto');
});
