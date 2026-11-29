import { clampZoom, normalizeLegacyZoomTier, type ZoomTier } from './zoom.ts';

export type SessionCardMode = 'overview' | 'compact' | 'expanded';

export interface SessionCardLayout {
  mode: SessionCardMode;
  widthPx: number;
  expanded: boolean;
  showBackToMap: boolean;
}

export interface OverviewScaleMetrics {
  flowTitlePx: number;
  flowSummaryPx: number;
  flowBadgePx: number;
  flowFramePx: number;
}

/** Fixed width invariant: every non-frame canvas card stays 408px across both
 *  work and overview tiers so zooming or selecting never causes width jumps. */
export const FIXED_CARD_WIDTH = 408;
export const SESSION_CARD_COMPACT_WIDTH = FIXED_CARD_WIDTH;
export const SESSION_CARD_EXPANDED_WIDTH = FIXED_CARD_WIDTH;
export const SESSION_CARD_OVERVIEW_WIDTH = FIXED_CARD_WIDTH;
export const INLINE_DRAFT_WIDTH = FIXED_CARD_WIDTH;

export function cardRenderWidth(node: { width?: number; data: { kind: string } }, frameDefaultWidth = 480): number {
  if (node.data.kind === 'frame') {
    return node.width !== undefined && node.width > 0 ? node.width : frameDefaultWidth;
  }
  return FIXED_CARD_WIDTH;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Bounded clamp scaling contract for overview cards and Frame spatial landmarks
 *  across zoom ∈ [0.25, 2.0]. Matches CSS clamp() rules in styles.css. */
export function overviewScaleMetrics(rawTier: ZoomTier, zoom: number): OverviewScaleMetrics {
  const tier = normalizeLegacyZoomTier(rawTier);
  if (tier !== 'overview') {
    return {
      flowTitlePx: 13.5,
      flowSummaryPx: 13,
      flowBadgePx: 24,
      flowFramePx: 14,
    };
  }
  const z = clampZoom(Number.isFinite(zoom) ? zoom : 1);
  return {
    flowTitlePx: clamp(12.5 / z, 15, 24),
    flowSummaryPx: clamp(10.0 / z, 12, 15),
    flowBadgePx: clamp(22.0 / z, 26, 40),
    flowFramePx: clamp(16.0 / z, 18, 56),
  };
}

/** Pick a concise 1-line conclusion for overview cards that never duplicates
 *  the header title or emits blank whitespace. */
export function overviewCardSummary(
  title: string,
  candidates: ReadonlyArray<string | null | undefined>,
): string | null {
  const normalizedTitle = title.replace(/\s+/g, ' ').trim();
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const collapsed = raw.replace(/\s+/g, ' ').trim();
    if (collapsed === '' || collapsed === normalizedTitle) continue;
    return collapsed;
  }
  return null;
}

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
