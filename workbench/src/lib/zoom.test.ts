import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickZoomTier } from './zoom.ts';

test('work folds to map at 0.8 and glyph at 0.32', () => {
  assert.equal(pickZoomTier(1, 'work'), 'work');
  assert.equal(pickZoomTier(0.9, 'work'), 'work');
  assert.equal(pickZoomTier(0.8, 'work'), 'map');
  assert.equal(pickZoomTier(0.33, 'work'), 'map');
  assert.equal(pickZoomTier(0.32, 'work'), 'glyph');
});

test('map unfolds at 0.9 and folds to glyph at 0.32', () => {
  assert.equal(pickZoomTier(0.89, 'map'), 'map');
  assert.equal(pickZoomTier(0.9, 'map'), 'work');
  assert.equal(pickZoomTier(0.4, 'map'), 'map');
  assert.equal(pickZoomTier(0.32, 'map'), 'glyph');
});

test('glyph requires 0.4 to return to map and 0.9 to reach work', () => {
  assert.equal(pickZoomTier(0.2, 'glyph'), 'glyph');
  assert.equal(pickZoomTier(0.39, 'glyph'), 'glyph');
  assert.equal(pickZoomTier(0.4, 'glyph'), 'map');
  assert.equal(pickZoomTier(0.9, 'glyph'), 'work');
});

test('an invalid zoom keeps the current tier', () => {
  assert.equal(pickZoomTier(Number.NaN, 'map'), 'map');
});
