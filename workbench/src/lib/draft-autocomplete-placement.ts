export type DraftAutocompleteSide = 'bottom' | 'top';

export interface DraftAutocompletePlacementInput {
  anchorTop: number;
  anchorBottom: number;
  viewportTop: number;
  viewportBottom: number;
  preferredMaxHeight?: number;
  minHeight?: number;
  viewportMargin?: number;
  scale?: number;
}

export interface DraftAutocompletePlacement {
  placement: DraftAutocompleteSide;
  maxHeightPx: number;
}

export const DEFAULT_AUTOCOMPLETE_MAX_HEIGHT = 240;
const DEFAULT_AUTOCOMPLETE_MIN_HEIGHT = 112;
const DEFAULT_AUTOCOMPLETE_VIEWPORT_MARGIN = 12;
const MIN_CLAMPED_VIEWPORT_HEIGHT = 84;

/**
 * Pure viewport-aware placement calculation for canvas draft `/` and `@` popovers.
 * Opens below the textarea when room suffices; automatically flips above when bottom
 * viewport space is tighter than available space above, converting screen pixels to
 * local CSS pixels across arbitrary ReactFlow zoom scales.
 */
export function computeDraftAutocompletePlacement({
  anchorTop,
  anchorBottom,
  viewportTop,
  viewportBottom,
  preferredMaxHeight = DEFAULT_AUTOCOMPLETE_MAX_HEIGHT,
  minHeight = DEFAULT_AUTOCOMPLETE_MIN_HEIGHT,
  viewportMargin = DEFAULT_AUTOCOMPLETE_VIEWPORT_MARGIN,
  scale = 1,
}: DraftAutocompletePlacementInput): DraftAutocompletePlacement {
  const safeScale = Number.isFinite(scale) && scale > 0.1 ? scale : 1;
  const spaceBelow = Math.max(0, viewportBottom - anchorBottom - viewportMargin);
  const spaceAbove = Math.max(0, anchorTop - viewportTop - viewportMargin);
  const preferredScreen = preferredMaxHeight * safeScale;

  const placement: DraftAutocompleteSide = spaceBelow >= preferredScreen
    ? 'bottom'
    : spaceAbove > spaceBelow
      ? 'top'
      : 'bottom';

  const chosenSpace = placement === 'top' ? spaceAbove : spaceBelow;
  const availableLocal = Math.floor(chosenSpace / safeScale);
  const maxHeightPx = availableLocal >= preferredMaxHeight
    ? preferredMaxHeight
    : availableLocal >= MIN_CLAMPED_VIEWPORT_HEIGHT
      ? availableLocal
      : Math.min(preferredMaxHeight, minHeight);

  return { placement, maxHeightPx };
}

/** Measure an anchor element against both the window viewport and enclosing `.wb-stage`. */
export function measureDraftAutocompletePlacement(
  anchorEl: HTMLElement | null,
  preferredMaxHeight = DEFAULT_AUTOCOMPLETE_MAX_HEIGHT,
): DraftAutocompletePlacement {
  if (!anchorEl || typeof window === 'undefined') {
    return { placement: 'bottom', maxHeightPx: preferredMaxHeight };
  }
  const rect = anchorEl.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    return { placement: 'bottom', maxHeightPx: preferredMaxHeight };
  }
  const stageEl = anchorEl.closest('.wb-stage');
  const stageRect = stageEl ? stageEl.getBoundingClientRect() : null;
  const viewportTop = Math.max(0, stageRect ? stageRect.top : 0);
  const viewportBottom = Math.min(
    window.innerHeight,
    stageRect && stageRect.bottom > 0 ? stageRect.bottom : window.innerHeight,
  );
  const scale = anchorEl.offsetHeight > 0 && rect.height > 0
    ? rect.height / anchorEl.offsetHeight
    : 1;
  return computeDraftAutocompletePlacement({
    anchorTop: rect.top,
    anchorBottom: rect.bottom,
    viewportTop,
    viewportBottom,
    preferredMaxHeight,
    scale,
  });
}
