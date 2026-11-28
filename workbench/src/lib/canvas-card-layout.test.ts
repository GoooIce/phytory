import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  INLINE_DRAFT_WIDTH,
  SESSION_CARD_COMPACT_WIDTH,
  SESSION_CARD_EXPANDED_WIDTH,
  sessionCardLayoutState,
} from './canvas-card-layout.ts';

test('sessionCardLayoutState keeps work-tier session cards at stable 408px width (ADR 0035)', () => {
  assert.deepEqual(sessionCardLayoutState({ tier: 'work', selected: false }), {
    mode: 'compact',
    widthPx: SESSION_CARD_COMPACT_WIDTH,
    expanded: false,
    showBackToMap: false,
  });
  assert.deepEqual(sessionCardLayoutState({ tier: 'work', selected: true }), {
    mode: 'expanded',
    widthPx: SESSION_CARD_EXPANDED_WIDTH,
    expanded: true,
    showBackToMap: false,
  });
  assert.equal(SESSION_CARD_COMPACT_WIDTH, 408);
  assert.equal(SESSION_CARD_EXPANDED_WIDTH, 408);
  assert.equal(INLINE_DRAFT_WIDTH, 408);
});

test('sessionCardLayoutState respects glyph, map, and collapsed states', () => {
  assert.equal(sessionCardLayoutState({ tier: 'glyph', selected: true }).mode, 'glyph');
  assert.equal(sessionCardLayoutState({ tier: 'map', selected: true }).mode, 'map');
  assert.equal(sessionCardLayoutState({ tier: 'work', selected: true, collapsed: true }).expanded, false);
});
