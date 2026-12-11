import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TYPE_BADGE } from '../canvas/node-meta.ts';
import { resolveThoughtOverviewStatus } from './canvas-card-layout.ts';
import { buildForestThumbModel } from './composed-view-thumb.ts';
import { computeArrowMarkerSize } from './edge-path.ts';
import { composeShadowStylesheet } from './shadow-tailwind.ts';
import { makeTestNode, resetWorkbenchStore, syncWorkbenchSsrState } from './test-adapters.ts';
import { enableTsxSsrEnvironment } from './test-tsx-ssr.ts';

const restoreTsxEnv = enableTsxSsrEnvironment({ portalInline: true });
after(() => {
  resetWorkbenchStore();
  restoreTsxEnv();
});

test('TYPE_BADGE uses linear IconName identifiers and zero Unicode glyphs', () => {
  const unicodeGlyphRe = /[◉✦·✕⚖↩?]/;
  for (const [key, entry] of Object.entries(TYPE_BADGE)) {
    assert.equal('glyph' in entry, false, `TYPE_BADGE.${key} must not carry a Unicode glyph field`);
    assert.equal(typeof entry.icon, 'string', `TYPE_BADGE.${key} must specify a linear icon name`);
    assert.ok(entry.icon.length > 0, `TYPE_BADGE.${key}.icon must be non-empty`);
    assert.equal(unicodeGlyphRe.test(entry.icon), false, `TYPE_BADGE.${key}.icon must not contain Unicode glyphs`);
  }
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

test('resolveThoughtOverviewStatus preserves cancelled status even with partial response/summary', () => {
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

  assert.equal(resolveThoughtOverviewStatus({ dshTurnState: 'completed', response: '完整回答' }).status, 'done');
  const running = resolveThoughtOverviewStatus({ dshTurnState: 'running', response: '流式生成中' });
  assert.equal(running.status, 'running');
  assert.equal(running.label, '运行中');
});

test('composeShadowStylesheet layers vendor xyflow CSS and computeArrowMarkerSize scales cleanly with zoom', () => {
  const combined = composeShadowStylesheet('.react-flow__node { color: red; }', '.wb-node { color: blue; }');
  assert.match(combined, /@layer\b/);
  assert.ok(combined.includes('.react-flow__node') && combined.includes('.wb-node'));
  const zoomedOut = computeArrowMarkerSize(0.25);
  const zoomedIn = computeArrowMarkerSize(1.5);
  assert.ok(zoomedOut >= zoomedIn, 'overview marker scales inversely with zoom within bounds');
});

test('CanvasRoute renders bottom HUD with zoom pill, localized stats pill, and legend in order and applies semantic zoom tier', async () => {
  const { CanvasRoute } = await import('../canvas/CanvasRoute.tsx');
  try {
    const node = makeTestNode('ov-1', { question: '概览节点问题', response: '概览回答' });
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-ov',
      locale: 'zh',
      nodes: [node],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 0.35 },
      zoomTier: 'overview',
    });
    const html = renderToStaticMarkup(createElement(CanvasRoute));
    const hudIdx = html.indexOf('data-canvas-bottom-hud=""');
    const zoomIdx = html.indexOf('data-workbench-zoom-pill=""');
    const statsIdx = html.indexOf('data-canvas-stats-pill=""');
    const legendIdx = html.indexOf('data-canvas-legend=""');
    assert.ok(hudIdx >= 0, 'CanvasRoute must render .wb-canvas-bottom-hud');
    assert.ok(zoomIdx > hudIdx, 'zoom pill must sit inside bottom HUD');
    assert.ok(statsIdx > zoomIdx && legendIdx > statsIdx, 'stats pill must follow zoom pill and precede canvas legend inside bottom HUD');
    assert.match(html, /class="wb-canvas-stats-pill[^"]*"[^>]*data-workbench-status=""[^>]*data-canvas-stats-pill=""/);
    assert.match(html, />1 节点 · 0 边</);
    assert.match(html, /markerUnits="userSpaceOnUse"/);
    assert.match(html, /data-workbench-zoom-tier="(?:overview|work)"/);
    assert.match(html, /data-workbench-tier="(?:overview|work)"/);

    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-ov',
      locale: 'en',
      nodes: [node],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 0.35 },
      zoomTier: 'overview',
    });
    const enHtml = renderToStaticMarkup(createElement(CanvasRoute));
    assert.match(enHtml, /data-canvas-stats-pill=""/);
    assert.match(enHtml, />1 nodes · 0 edges</);
  } finally {
    resetWorkbenchStore();
  }
});
