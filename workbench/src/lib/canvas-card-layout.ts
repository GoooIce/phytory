import { normalizeLegacyZoomTier, type ZoomTier } from './zoom.ts';

export type SessionCardMode = 'overview' | 'compact' | 'expanded';

export interface SessionCardLayout {
  mode: SessionCardMode;
  widthPx: number;
  expanded: boolean;
  showBackToMap: boolean;
}

/** ADR 0035: keep canvas card width stable (408px) in both work and overview
 *  tiers so selecting or zooming a card never suddenly expands over neighbors.
 *  Detailed reading moves to the on-demand docked right drawer or fullscreen modal. */
export const SESSION_CARD_COMPACT_WIDTH = 408;
export const SESSION_CARD_EXPANDED_WIDTH = 408;
export const SESSION_CARD_OVERVIEW_WIDTH = 408;
export const INLINE_DRAFT_WIDTH = 408;

export function sessionCardLayoutState(input: {
  tier: ZoomTier;
  selected: boolean;
  collapsed?: boolean;
}): SessionCardLayout {
  const tier = normalizeLegacyZoomTier(input.tier);
  if (tier === 'overview') {
    return { mode: 'overview', widthPx: SESSION_CARD_OVERVIEW_WIDTH, expanded: false, showBackToMap: false };
  }
  if (input.selected && !input.collapsed) {
    return { mode: 'expanded', widthPx: SESSION_CARD_EXPANDED_WIDTH, expanded: true, showBackToMap: false };
  }
  return { mode: 'compact', widthPx: SESSION_CARD_COMPACT_WIDTH, expanded: false, showBackToMap: false };
}
