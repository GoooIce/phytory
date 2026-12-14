export const MENU_WIDTH = 220;
export const MENU_HEIGHT = 340;
export const MENU_VIEWPORT_MARGIN = 8;
export const SUBMENU_WIDTH = 216;
export const SUBMENU_HEIGHT = 240;
export const SUBMENU_GAP = 4;

export type ContextSubmenuId = 'copy' | 'more';
export type SubmenuPlacementSide = 'right' | 'left' | 'below';

export interface ViewportRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export function intersectBoundsWithViewport(
  rect: ViewportRect | null | undefined,
  viewportWidth: number,
  viewportHeight: number,
): ViewportRect {
  const full: ViewportRect = { left: 0, top: 0, right: viewportWidth, bottom: viewportHeight };
  if (!rect) return full;
  const left = Math.max(0, Math.min(viewportWidth, rect.left));
  const right = Math.max(0, Math.min(viewportWidth, rect.right));
  const top = Math.max(0, Math.min(viewportHeight, rect.top));
  const bottom = Math.max(0, Math.min(viewportHeight, rect.bottom));
  if (right - left <= 0 || bottom - top <= 0) return full;
  return { left, top, right, bottom };
}

export function clampContextMenuPosition(
  x: number,
  y: number,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = MENU_VIEWPORT_MARGIN,
  bounds?: ViewportRect,
): { left: number; top: number } {
  const safeW = menuWidth > 0 ? menuWidth : MENU_WIDTH;
  const safeH = menuHeight > 0 ? menuHeight : MENU_HEIGHT;
  const container = bounds ?? { left: 0, top: 0, right: viewportWidth, bottom: viewportHeight };
  const minLeft = container.left + margin;
  const minTop = container.top + margin;
  const maxLeft = Math.max(minLeft, container.right - safeW - margin);
  const maxTop = Math.max(minTop, container.bottom - safeH - margin);
  return {
    left: Math.max(minLeft, Math.min(x, maxLeft)),
    top: Math.max(minTop, Math.min(y, maxTop)),
  };
}

/**
 * Compute viewport-safe coordinates for a fixed-position submenu anchored to a trigger row.
 * Prefers opening to the right, flips to the left when overflowing the right edge, and
 * falls back to opening indented below the trigger on narrow viewports so it never covers it.
 */
export function computeSubmenuPosition(
  triggerRect: ViewportRect,
  submenuWidth: number,
  submenuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  options?: { margin?: number; gap?: number; bounds?: ViewportRect },
): { left: number; top: number; side: SubmenuPlacementSide } {
  const margin = options?.margin ?? MENU_VIEWPORT_MARGIN;
  const gap = options?.gap ?? SUBMENU_GAP;
  const safeW = submenuWidth > 0 ? submenuWidth : SUBMENU_WIDTH;
  const safeH = submenuHeight > 0 ? submenuHeight : SUBMENU_HEIGHT;
  const container = options?.bounds ?? { left: 0, top: 0, right: viewportWidth, bottom: viewportHeight };
  const minLeft = container.left + margin;
  const maxRight = container.right - margin;
  const minTop = container.top + margin;

  const rightX = triggerRect.right + gap;
  const leftX = triggerRect.left - gap - safeW;
  const maxTop = Math.max(minTop, container.bottom - safeH - margin);
  const alignedTop = Math.max(minTop, Math.min(triggerRect.top - 6, maxTop));

  if (rightX + safeW <= maxRight) {
    return { left: Math.round(Math.max(minLeft, rightX)), top: Math.round(alignedTop), side: 'right' };
  }
  if (leftX >= minLeft) {
    return { left: Math.round(leftX), top: Math.round(alignedTop), side: 'left' };
  }

  const maxLeft = Math.max(minLeft, container.right - safeW - margin);
  const belowLeft = Math.max(minLeft, Math.min(triggerRect.left + 16, maxLeft));
  const preferredBelowTop = triggerRect.bottom + gap;
  const belowTop = preferredBelowTop + safeH <= container.bottom - margin
    ? preferredBelowTop
    : Math.max(minTop, Math.min(preferredBelowTop, maxTop));
  return {
    left: Math.round(belowLeft),
    top: Math.round(belowTop),
    side: 'below',
  };
}

export type ContextMenuKeyAction =
  | { type: 'ignore' }
  | { type: 'close-inline-panel' }
  | { type: 'close-submenu'; focusTrigger: ContextSubmenuId | null }
  | { type: 'close-menu' }
  | { type: 'close-menu-no-focus' }
  | { type: 'open-submenu'; submenu: ContextSubmenuId; focusFirst: boolean }
  | { type: 'move-focus'; direction: 'next' | 'prev' | 'first' | 'last'; scope: 'root' | 'submenu' };

export function resolveContextMenuKeyAction(
  state: {
    activeSubmenu: ContextSubmenuId | null;
    inSubmenu: boolean;
    hasInlinePanel: boolean;
    isSubmenuTrigger: ContextSubmenuId | null;
  },
  key: string,
): ContextMenuKeyAction {
  if (key === 'Escape') {
    if (state.hasInlinePanel) return { type: 'close-inline-panel' };
    if (state.inSubmenu || state.activeSubmenu !== null) {
      return { type: 'close-submenu', focusTrigger: state.activeSubmenu };
    }
    return { type: 'close-menu' };
  }

  if (state.hasInlinePanel) return { type: 'ignore' };

  if (key === 'Tab') {
    return { type: 'close-menu-no-focus' };
  }

  if (key === 'ArrowLeft') {
    if (state.inSubmenu) {
      return { type: 'close-submenu', focusTrigger: state.activeSubmenu };
    }
    return { type: 'ignore' };
  }

  if (key === 'ArrowRight') {
    if (!state.inSubmenu && state.isSubmenuTrigger !== null) {
      return { type: 'open-submenu', submenu: state.isSubmenuTrigger, focusFirst: true };
    }
    return { type: 'ignore' };
  }

  if (key === 'Enter' || key === ' ') {
    if (!state.inSubmenu && state.isSubmenuTrigger !== null) {
      return { type: 'open-submenu', submenu: state.isSubmenuTrigger, focusFirst: true };
    }
    return { type: 'ignore' };
  }

  if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
    const direction = key === 'ArrowDown'
      ? 'next'
      : key === 'ArrowUp'
        ? 'prev'
        : key === 'Home'
          ? 'first'
          : 'last';
    return { type: 'move-focus', direction, scope: state.inSubmenu ? 'submenu' : 'root' };
  }

  return { type: 'ignore' };
}
