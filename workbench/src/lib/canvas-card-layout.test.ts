import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  INLINE_DRAFT_WIDTH,
  SESSION_CARD_COMPACT_WIDTH,
  SESSION_CARD_EXPANDED_WIDTH,
  SESSION_CARD_OVERVIEW_WIDTH,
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
  assert.equal(SESSION_CARD_OVERVIEW_WIDTH, 408);
  assert.equal(INLINE_DRAFT_WIDTH, 408);
});

test('sessionCardLayoutState keeps fixed 408px width across work, overview, legacy tiers, and collapsed states', () => {
  assert.deepEqual(sessionCardLayoutState({ tier: 'overview', selected: true }), {
    mode: 'overview',
    widthPx: 408,
    expanded: false,
    showBackToMap: false,
  });
  assert.deepEqual(sessionCardLayoutState({ tier: 'overview', selected: false }), {
    mode: 'overview',
    widthPx: 408,
    expanded: false,
    showBackToMap: false,
  });
  assert.deepEqual(sessionCardLayoutState({ tier: 'map' as 'overview', selected: true }), {
    mode: 'overview',
    widthPx: 408,
    expanded: false,
    showBackToMap: false,
  });
  assert.deepEqual(sessionCardLayoutState({ tier: 'glyph' as 'overview', selected: false }), {
    mode: 'overview',
    widthPx: 408,
    expanded: false,
    showBackToMap: false,
  });
  assert.equal(sessionCardLayoutState({ tier: 'work', selected: true, collapsed: true }).expanded, false);
  assert.equal(sessionCardLayoutState({ tier: 'work', selected: true, collapsed: true }).widthPx, 408);
});
