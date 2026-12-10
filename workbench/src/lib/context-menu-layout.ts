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

export function clampContextMenuPosition(
  x: number,
  y: number,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = MENU_VIEWPORT_MARGIN,
): { left: number; top: number } {
  const safeW = menuWidth > 0 ? menuWidth : MENU_WIDTH;
  const safeH = menuHeight > 0 ? menuHeight : MENU_HEIGHT;
  const maxLeft = Math.max(margin, viewportWidth - safeW - margin);
  const maxTop = Math.max(margin, viewportHeight - safeH - margin);
  return {
    left: Math.max(margin, Math.min(x, maxLeft)),
    top: Math.max(margin, Math.min(y, maxTop)),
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
  options?: { margin?: number; gap?: number },
): { left: number; top: number; side: SubmenuPlacementSide } {
  const margin = options?.margin ?? MENU_VIEWPORT_MARGIN;
  const gap = options?.gap ?? SUBMENU_GAP;
  const safeW = submenuWidth > 0 ? submenuWidth : SUBMENU_WIDTH;
  const safeH = submenuHeight > 0 ? submenuHeight : SUBMENU_HEIGHT;

  const rightX = triggerRect.right + gap;
  const leftX = triggerRect.left - gap - safeW;
  const maxTop = Math.max(margin, viewportHeight - safeH - margin);
  const alignedTop = Math.max(margin, Math.min(triggerRect.top - 6, maxTop));

  if (rightX + safeW <= viewportWidth - margin) {
    return { left: Math.round(rightX), top: Math.round(alignedTop), side: 'right' };
  }
  if (leftX >= margin) {
    return { left: Math.round(leftX), top: Math.round(alignedTop), side: 'left' };
  }

  const maxLeft = Math.max(margin, viewportWidth - safeW - margin);
  const belowLeft = Math.max(margin, Math.min(triggerRect.left + 16, maxLeft));
  const preferredBelowTop = triggerRect.bottom + gap;
  const belowTop = preferredBelowTop + safeH <= viewportHeight - margin
    ? preferredBelowTop
    : Math.max(margin, Math.min(preferredBelowTop, maxTop));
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
