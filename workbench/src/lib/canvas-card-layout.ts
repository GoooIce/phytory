export type SessionCardMode = 'glyph' | 'map' | 'compact' | 'expanded';

export interface SessionCardLayout {
  mode: SessionCardMode;
  widthPx: number;
  expanded: boolean;
  showBackToMap: boolean;
}

/** ADR 0035: keep canvas card width stable (408px) so selecting a card never
 *  suddenly expands over neighboring cards. Detailed reading moves to the
 *  on-demand docked right drawer or fullscreen modal. */
export const SESSION_CARD_COMPACT_WIDTH = 408;
export const SESSION_CARD_EXPANDED_WIDTH = 408;
export const INLINE_DRAFT_WIDTH = 408;

export function sessionCardLayoutState(input: {
  tier: 'glyph' | 'map' | 'work';
  selected: boolean;
  collapsed?: boolean;
}): SessionCardLayout {
  if (input.tier === 'glyph') {
    return { mode: 'glyph', widthPx: 72, expanded: false, showBackToMap: false };
  }
  if (input.tier === 'map') {
    return { mode: 'map', widthPx: 320, expanded: false, showBackToMap: false };
  }
  if (input.selected && !input.collapsed) {
    return { mode: 'expanded', widthPx: SESSION_CARD_EXPANDED_WIDTH, expanded: true, showBackToMap: false };
  }
  return { mode: 'compact', widthPx: SESSION_CARD_COMPACT_WIDTH, expanded: false, showBackToMap: false };
}
