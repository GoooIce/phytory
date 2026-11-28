// Semantic zoom tiers with hysteresis. Boundaries move in one direction only
// when crossing them, so a camera resting near 0.9 or 0.32 cannot flap.
//
//   work  zoom >= 0.9   full cards
//   map   0.32–0.9      takeaway plaques
//   glyph < 0.32        one seal per node

export type ZoomTier = 'work' | 'map' | 'glyph';

export const WORK_MIN_ZOOM = 0.9;
export const GLYPH_MAX_ZOOM = 0.32;

export function pickZoomTier(zoom: number, current: ZoomTier = 'work'): ZoomTier {
  if (!Number.isFinite(zoom)) return current;
  const value = zoom;
  if (current === 'work') {
    if (value <= 0.8) return value <= GLYPH_MAX_ZOOM ? 'glyph' : 'map';
    return 'work';
  }
  if (current === 'map') {
    if (value >= WORK_MIN_ZOOM) return 'work';
    if (value <= GLYPH_MAX_ZOOM) return 'glyph';
    return 'map';
  }
  if (value >= WORK_MIN_ZOOM) return 'work';
  if (value >= 0.4) return 'map';
  return 'glyph';
}

export function tierLabel(tier: ZoomTier): string {
  if (tier === 'work') return '工作';
  if (tier === 'map') return '地图';
  return '符号';
}
