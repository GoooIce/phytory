// Two-tier semantic zoom with hysteresis (work <-> overview).
// Boundaries move in one direction only when crossing them, so a camera
// resting inside the 0.75-0.85 hysteresis band cannot flap.
//
//   work      zoom >= 0.85 (or entered from work above 0.75)  full interactive cards
//   overview  zoom <= 0.75 (or entered from overview below 0.85)  compact overview plaques

export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 2.0;
export const ENTER_OVERVIEW_ZOOM = 0.75; // work -> overview when zoom <= 0.75
export const EXIT_OVERVIEW_ZOOM = 0.85;  // overview -> work when zoom >= 0.85

export type ZoomTier = 'work' | 'overview';
export type ZoomTextLevel = 'takeaway' | 'excerpt';

export function clampZoom(zoom: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

export function normalizeLegacyZoomTier(rawTier: unknown): ZoomTier {
  if (rawTier === 'work') return 'work';
  if (rawTier === 'overview' || rawTier === 'map' || rawTier === 'glyph') return 'overview';
  return 'work';
}

export function computeNextZoomTier(currentTier: unknown, zoom: number): ZoomTier {
  const tier = normalizeLegacyZoomTier(currentTier);
  if (!Number.isFinite(zoom)) return tier;
  const z = clampZoom(zoom);
  if (tier === 'work' && z <= ENTER_OVERVIEW_ZOOM) return 'overview';
  if (tier === 'overview' && z >= EXIT_OVERVIEW_ZOOM) return 'work';
  return tier;
}

export function pickZoomTier(zoom: number, current: unknown = 'work'): ZoomTier {
  return computeNextZoomTier(current, zoom);
}

export function tierLabel(tier: ZoomTier, locale: 'zh' | 'en' = 'zh'): string {
  const isWork = normalizeLegacyZoomTier(tier) === 'work';
  if (locale === 'en') return isWork ? 'Work' : 'Overview';
  return isWork ? '工作' : '概览';
}

export interface ZoomViewportState {
  x: number;
  y: number;
  zoom: number;
}

export interface PendingZoomTarget {
  viewport: ZoomViewportState;
  expiresAt: number;
}

/**
 * Pick the base viewport for a stepped zoom-button click so rapid clicks during a
 * React Flow animation accumulate cleanly instead of overwriting each other.
 */
export function resolveRapidZoomBase(
  liveViewport: ZoomViewportState,
  pendingTarget: PendingZoomTarget | null,
  nowMs: number,
): ZoomViewportState {
  if (pendingTarget !== null && nowMs < pendingTarget.expiresAt) {
    return pendingTarget.viewport;
  }
  return liveViewport;
}

/**
 * Compute the next centered viewport for a discrete zoom step (`factor > 1` zoom in, `< 1` zoom out).
 */
export function computeSteppedZoomViewport(
  current: ZoomViewportState,
  factor: number,
  center: { cx: number; cy: number },
): ZoomViewportState {
  const safeZoom = Number.isFinite(current.zoom) && current.zoom > 0 ? current.zoom : 1;
  const nextZoom = clampZoom(Number((safeZoom * factor).toFixed(2)));
  const scale = nextZoom / safeZoom;
  return {
    x: center.cx - (center.cx - current.x) * scale,
    y: center.cy - (center.cy - current.y) * scale,
    zoom: nextZoom,
  };
}

export function projectZoomText(
  tier: ZoomTier,
  source: { topic: string; summary: string; fallback: string },
): { level: ZoomTextLevel; text: string } {
  const level: ZoomTextLevel = normalizeLegacyZoomTier(tier) === 'overview' ? 'takeaway' : 'excerpt';
  const text = level === 'takeaway'
    ? (source.summary || source.topic || source.fallback)
    : (source.fallback || source.summary || source.topic);
  return { level, text };
}

export function collectResizedNodeIds(
  previousSizes: Map<string, { width: number; height: number }>,
  measurements: ReadonlyArray<{ id: string; width: number; height: number }>,
  epsilon = 0.5,
): string[] {
  const changed: string[] = [];
  for (const item of measurements) {
    if (!Number.isFinite(item.width) || !Number.isFinite(item.height) || item.width <= 0 || item.height <= 0) {
      continue;
    }
    const prior = previousSizes.get(item.id);
    previousSizes.set(item.id, { width: item.width, height: item.height });
    if (prior !== undefined && (Math.abs(prior.width - item.width) >= epsilon || Math.abs(prior.height - item.height) >= epsilon)) {
      changed.push(item.id);
    }
  }
  return changed;
}

export function shouldBlurCanvasEditorOnTierTransition(prevTier: ZoomTier, nextTier: ZoomTier): boolean {
  return prevTier === 'work' && nextTier === 'overview';
}
