/**
 * Pure canvas viewport & right-drawer inset geometry helpers (ADR-0020 / Ticket #173).
 *
 * Ensures `fitView` (`fitAll`), `focusOnNode`, and opening/widening the right Inspector Drawer
 * compensate for the open drawer inset so branching nodes stay cleanly framed in the unobscured
 * canvas area instead of tucking behind the right drawer.
 */

export interface CanvasSafeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface CanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CanvasViewportLike {
  x: number;
  y: number;
  zoom: number;
}

export interface ComputeCanvasSafeRectInput {
  wrapperRect: { left: number; top: number; width: number; height: number; right?: number };
  bodyRect?: { left: number; width: number; right?: number } | null;
  drawerRect?: { left: number; width: number } | null;
  inspectorWidth: number;
  toastOpen: boolean;
  executionPanelLeft?: number | null;
  /** Optional height reserved from wrapper bottom for floating bottom HUD controls (e.g. zoom pill). */
  bottomHudHeight?: number;
}

const DEFAULT_EDGE_PAD = 24;
const DRAWER_RIGHT_GUTTER = 16;

/** Narrow canvas body threshold (ADR-0030 F9): below 760px, drawers float as right-edge overlays. */
export const INSPECTOR_OVERLAY_BREAKPOINT_PX = 760;

/** True once `.wb-canvas-body` has been measured and is narrower than `760px`. */
export function isInspectorOverlayWidth(surfaceWidth: number): boolean {
  return Number.isFinite(surfaceWidth) && surfaceWidth > 0 && surfaceWidth < INSPECTOR_OVERLAY_BREAKPOINT_PX;
}

export function computeCanvasSafeRect(input: ComputeCanvasSafeRectInput): CanvasSafeRect {
  const pad = DEFAULT_EDGE_PAD;
  const topPad = pad;
  const hudBottomPad = typeof input.bottomHudHeight === 'number'
    && Number.isFinite(input.bottomHudHeight)
    && input.bottomHudHeight > 0
    ? Math.ceil(input.bottomHudHeight) + 16
    : pad;
  const bottomPad = Math.max(input.toastOpen ? 96 : pad, hudBottomPad);

  let visibleWidth = input.wrapperRect.width;
  const wrapperRight = input.wrapperRect.right ?? (input.wrapperRect.left + input.wrapperRect.width);
  const drawerActive = input.inspectorWidth > 0 || Boolean(input.drawerRect && input.drawerRect.width > 0);

  if (input.drawerRect && input.drawerRect.width > 0) {
    if (input.drawerRect.left < wrapperRight - 0.5) {
      const unobscured = Math.max(0, input.drawerRect.left - input.wrapperRect.left);
      visibleWidth = Math.min(visibleWidth, unobscured);
    }
  } else if (input.inspectorWidth > 0 && input.bodyRect && input.bodyRect.width > 0) {
    // Handle pre-reflow timing where wrapper still reports full body width while drawer is opening
    const expectedMaxWrapperWidth = Math.max(0, input.bodyRect.width - input.inspectorWidth);
    if (visibleWidth > expectedMaxWrapperWidth + 1) {
      visibleWidth = expectedMaxWrapperWidth;
    }
  }

  const rightPad = drawerActive ? pad + DRAWER_RIGHT_GUTTER : pad;
  let right = Math.max(pad + 120, visibleWidth - rightPad);

  if (typeof input.executionPanelLeft === 'number' && Number.isFinite(input.executionPanelLeft)) {
    const freeRight = input.executionPanelLeft - input.wrapperRect.left - 16;
    if (freeRight > pad + 120) {
      right = Math.min(right, freeRight);
    }
  }

  return {
    left: pad,
    top: topPad,
    right,
    bottom: Math.max(topPad + 120, input.wrapperRect.height - bottomPad),
  };
}

export function computeFitAllViewport(
  rects: readonly CanvasRect[],
  safe: CanvasSafeRect,
  bounds: { minZoom: number; maxZoom?: number; paddingFactor?: number },
): CanvasViewportLike {
  const maxZoom = bounds.maxZoom ?? 1;
  const paddingFactor = bounds.paddingFactor ?? 0.9;
  const minX = Math.min(...rects.map((rect) => rect.x));
  const minY = Math.min(...rects.map((rect) => rect.y));
  const maxX = Math.max(...rects.map((rect) => rect.x + rect.width));
  const maxY = Math.max(...rects.map((rect) => rect.y + rect.height));
  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);
  const availableWidth = Math.max(1, safe.right - safe.left);
  const availableHeight = Math.max(1, safe.bottom - safe.top);
  const zoom = Math.min(
    maxZoom,
    Math.max(bounds.minZoom, Math.min(availableWidth / width, availableHeight / height) * paddingFactor),
  );
  const centerX = minX + width / 2;
  const centerY = minY + height / 2;
  return {
    x: safe.left + availableWidth / 2 - centerX * zoom,
    y: safe.top + availableHeight / 2 - centerY * zoom,
    zoom,
  };
}

export function computeFocusNodeViewport(
  rect: CanvasRect,
  safe: CanvasSafeRect,
  options: {
    currentZoom: number;
    minZoom: number;
    maxZoom: number;
    exitOverviewZoom: number;
    composed: boolean;
    isFrame: boolean;
    targetZoom?: number;
  },
): CanvasViewportLike {
  const clamp = (z: number) => Math.max(options.minZoom, Math.min(options.maxZoom, z));
  const availableWidth = Math.max(1, safe.right - safe.left);
  const availableHeight = Math.max(1, safe.bottom - safe.top);
  const width = Math.max(1, rect.width);
  const height = Math.max(1, rect.height);

  if (options.isFrame) {
    const computedZoom = clamp(Math.min(1.2, Math.min(availableWidth / width, availableHeight / height) * 0.92));
    const zoom = typeof options.targetZoom === 'number' && Number.isFinite(options.targetZoom)
      ? clamp(options.targetZoom)
      : computedZoom;
    return {
      x: safe.left + availableWidth / 2 - (rect.x + width / 2) * zoom,
      y: safe.top + availableHeight / 2 - (rect.y + height / 2) * zoom,
      zoom,
    };
  }

  const fitZoom = Math.min(availableWidth / width, availableHeight / height);
  let zoom = typeof options.targetZoom === 'number' && Number.isFinite(options.targetZoom)
    ? clamp(options.targetZoom)
    : Math.max(1, Math.min(options.currentZoom, options.maxZoom, fitZoom));
  if (options.composed && typeof options.targetZoom !== 'number') {
    zoom = Math.max(options.exitOverviewZoom, Math.min(1, availableWidth / width));
  }
  if (typeof options.targetZoom !== 'number' && width * zoom > availableWidth) {
    zoom = clamp(Math.min(zoom, availableWidth / width));
  }
  if (typeof options.targetZoom !== 'number' && height * zoom > availableHeight) {
    zoom = clamp(Math.min(zoom, availableHeight / height));
  }

  return {
    x: safe.left + availableWidth / 2 - (rect.x + width / 2) * zoom,
    y: options.composed
      ? safe.top - rect.y * zoom
      : safe.top + availableHeight / 2 - (rect.y + height / 2) * zoom,
    zoom,
  };
}

/**
 * When the right Inspector Drawer opens or widens, check whether the inspected node's right edge
 * is now clipped behind `safe.right`. If clipped, return a minimal leftward pan keeping `y` and
 * `zoom` unchanged; otherwise return `null`.
 */
export function computeDrawerRevealPan(
  viewport: CanvasViewportLike,
  nodeRect: CanvasRect,
  safe: CanvasSafeRect,
): CanvasViewportLike | null {
  const screenLeft = nodeRect.x * viewport.zoom + viewport.x;
  const screenRight = (nodeRect.x + nodeRect.width) * viewport.zoom + viewport.x;
  if (screenRight <= safe.right + 0.5) return null;

  const desiredShift = safe.right - screenRight; // negative
  const minLeftShift = safe.left - screenLeft;
  const clampedShift = screenLeft + desiredShift < safe.left ? Math.min(0, minLeftShift) : desiredShift;
  if (Math.abs(clampedShift) < 0.5) return null;

  return {
    x: viewport.x + clampedShift,
    y: viewport.y,
    zoom: viewport.zoom,
  };
}
