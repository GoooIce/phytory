import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ENTER_OVERVIEW_ZOOM,
  EXIT_OVERVIEW_ZOOM,
  ZOOM_MAX,
  ZOOM_MIN,
  clampZoom,
  collectResizedNodeIds,
  computeNextZoomTier,
  normalizeLegacyZoomTier,
  pickZoomTier,
  projectZoomText,
  shouldBlurCanvasEditorOnTierTransition,
  tierLabel,
} from './zoom.ts';

test('zoom bounds and hysteresis constants match the two-tier desktop contract', () => {
  assert.equal(ZOOM_MIN, 0.25);
  assert.equal(ZOOM_MAX, 2.0);
  assert.equal(ENTER_OVERVIEW_ZOOM, 0.75);
  assert.equal(EXIT_OVERVIEW_ZOOM, 0.85);
  assert.equal(clampZoom(0.1), 0.25);
  assert.equal(clampZoom(0.25), 0.25);
  assert.equal(clampZoom(1.2), 1.2);
  assert.equal(clampZoom(2.0), 2.0);
  assert.equal(clampZoom(4.5), 2.0);
});

test('normalizeLegacyZoomTier maps map and glyph to overview and falls back invalid values to work', () => {
  assert.equal(normalizeLegacyZoomTier('work'), 'work');
  assert.equal(normalizeLegacyZoomTier('overview'), 'overview');
  assert.equal(normalizeLegacyZoomTier('map'), 'overview');
  assert.equal(normalizeLegacyZoomTier('glyph'), 'overview');
  assert.equal(normalizeLegacyZoomTier('detail'), 'work');
  assert.equal(normalizeLegacyZoomTier(undefined), 'work');
  assert.equal(normalizeLegacyZoomTier(null), 'work');
  assert.equal(normalizeLegacyZoomTier(42), 'work');
});

test('work enters overview at zoom <= 0.75 and stays work inside the 0.75-0.85 hysteresis band', () => {
  assert.equal(computeNextZoomTier('work', 2.5), 'work');
  assert.equal(computeNextZoomTier('work', 1.0), 'work');
  assert.equal(computeNextZoomTier('work', 0.85), 'work');
  assert.equal(computeNextZoomTier('work', 0.80), 'work');
  assert.equal(computeNextZoomTier('work', 0.751), 'work');
  assert.equal(computeNextZoomTier('work', 0.75), 'overview');
  assert.equal(computeNextZoomTier('work', 0.5), 'overview');
  assert.equal(computeNextZoomTier('work', 0.25), 'overview');
  assert.equal(computeNextZoomTier('work', 0.1), 'overview');
});

test('overview exits to work at zoom >= 0.85 and stays overview inside the 0.75-0.85 hysteresis band', () => {
  assert.equal(computeNextZoomTier('overview', 0.1), 'overview');
  assert.equal(computeNextZoomTier('overview', 0.25), 'overview');
  assert.equal(computeNextZoomTier('overview', 0.75), 'overview');
  assert.equal(computeNextZoomTier('overview', 0.80), 'overview');
  assert.equal(computeNextZoomTier('overview', 0.849), 'overview');
  assert.equal(computeNextZoomTier('overview', 0.85), 'work');
  assert.equal(computeNextZoomTier('overview', 1.5), 'work');
  assert.equal(computeNextZoomTier('overview', 3.0), 'work');
});

test('pickZoomTier normalizes legacy tiers and preserves tier on non-finite zoom', () => {
  assert.equal(pickZoomTier(0.80, 'map'), 'overview');
  assert.equal(pickZoomTier(0.80, 'glyph'), 'overview');
  assert.equal(pickZoomTier(0.85, 'glyph'), 'work');
  assert.equal(pickZoomTier(0.80, 'unknown'), 'work');
  assert.equal(pickZoomTier(Number.NaN, 'map'), 'overview');
  assert.equal(pickZoomTier(Number.POSITIVE_INFINITY, 'glyph'), 'overview');
  assert.equal(pickZoomTier(Number.NaN, 'invalid'), 'work');
});

test('tierLabel and projectZoomText reflect only work and overview tiers', () => {
  assert.equal(tierLabel('work'), '工作');
  assert.equal(tierLabel('overview'), '概览');
  assert.equal(tierLabel('work', 'en'), 'Work');
  assert.equal(tierLabel('overview', 'en'), 'Overview');
  assert.deepEqual(projectZoomText('overview', { topic: '主题', summary: '核心结论', fallback: '完整正文' }), {
    level: 'takeaway',
    text: '核心结论',
  });
  assert.deepEqual(projectZoomText('overview', { topic: '主题', summary: '', fallback: '完整正文' }), {
    level: 'takeaway',
    text: '主题',
  });
  assert.deepEqual(projectZoomText('work', { topic: '主题', summary: '核心结论', fallback: '完整正文' }), {
    level: 'excerpt',
    text: '完整正文',
  });
});

test('collectResizedNodeIds returns only nodes whose measured size materially changed', () => {
  const sizes = new Map<string, { width: number; height: number }>();
  assert.deepEqual(collectResizedNodeIds(sizes, [
    { id: 'n1', width: 408, height: 220 },
    { id: 'n2', width: 408, height: 180 },
  ]), []);
  assert.deepEqual(collectResizedNodeIds(sizes, [
    { id: 'n1', width: 408.2, height: 220.1 },
    { id: 'n2', width: 408, height: 240 },
  ]), ['n2']);
  assert.deepEqual(collectResizedNodeIds(sizes, [
    { id: 'n2', width: 408, height: 240 },
  ]), []);
});

test('shouldBlurCanvasEditorOnTierTransition triggers only when crossing from work to overview', () => {
  assert.equal(shouldBlurCanvasEditorOnTierTransition('work', 'overview'), true);
  assert.equal(shouldBlurCanvasEditorOnTierTransition('work', 'work'), false);
  assert.equal(shouldBlurCanvasEditorOnTierTransition('overview', 'overview'), false);
  assert.equal(shouldBlurCanvasEditorOnTierTransition('overview', 'work'), false);
});
