/**
 * Shared portal, viewport-clamped positioning, keyboard navigation, and
 * Shadow-DOM-safe focus lifecycle helpers for workbench popover menus.
 */

export const POPOVER_MENU_ITEM_SELECTOR =
  '[role="menuitemradio"]:not([disabled]):not([aria-disabled="true"]), [role="menuitemcheckbox"]:not([disabled]):not([aria-disabled="true"]), [role="menuitem"]:not([disabled]):not([aria-disabled="true"])';

const FOCUSABLE_OUTSIDE_TARGET_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const DEFAULT_MARGIN = 12;
const DEFAULT_GAP = 6;
const DEFAULT_ESTIMATED_HEIGHT = 240;

export interface PopoverRectLike {
  readonly left: number;
  readonly right?: number;
  readonly top: number;
  readonly bottom: number;
  readonly width?: number;
}

export interface PopoverViewportLike {
  readonly width: number;
  readonly height: number;
}

export interface PopoverSizeLike {
  readonly width: number;
  readonly height: number;
}

export interface PopoverCoords {
  readonly left: number;
  readonly top?: number;
  readonly bottom?: number;
  readonly flippedUp: boolean;
}

export interface PopoverPositionOptions {
  readonly panelWidth: number;
  readonly estimatedHeight?: number;
  readonly align?: 'start' | 'end';
  readonly margin?: number;
  readonly gap?: number;
  /**
   * 'top' always computes a clamped `top` coordinate (even when flipped up).
   * 'bottom' returns `{ left, bottom }` when flipped up so variable-height
   * panels anchor cleanly above their trigger.
   */
  readonly flipMode?: 'top' | 'bottom';
  readonly forceOpenUp?: boolean;
  readonly minFlipSpaceRatio?: number;
}

export type PopoverMenuKeyAction =
  | { readonly type: 'focus'; readonly index: number }
  | { readonly type: 'close-focus-trigger' }
  | { readonly type: 'close-tab-out' }
  | { readonly type: 'none' };

export interface FocusableElementLike {
  focus: (options?: { preventScroll?: boolean }) => void;
  getAttribute?: (name: string) => string | null;
}

export interface PopoverContainerLike {
  querySelectorAll: (selector: string) => Iterable<unknown>;
  getRootNode?: () => unknown;
}

export interface PopoverKeyEventLike {
  key: string;
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
  preventDefault: () => void;
  stopPropagation: () => void;
}

export interface PopoverPointerEventLike {
  target: unknown;
  composedPath?: () => unknown[];
}

export function isPopoverImeComposing(event: {
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}): boolean {
  return Boolean(
    event.isComposing
    || event.keyCode === 229
    || event.nativeEvent?.isComposing
    || event.nativeEvent?.keyCode === 229,
  );
}

/** Resolve the enclosing ShadowRoot (or document.body in light DOM) for a portal. */
export function resolvePortalContainer(node: Node | null | undefined): ShadowRoot | HTMLElement | null {
  if (!node) return null;
  const root = node.getRootNode();
  if (typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot) return root;
  if (typeof Document !== 'undefined' && root instanceof Document) return root.body;
  return null;
}

/**
 * Compute viewport-clamped fixed coordinates for a trigger-anchored popover.
 * Supports start/end horizontal alignment, clamping within viewport margins,
 * and automatic flip above the trigger when space below is insufficient.
 */
export function computePopoverPosition(
  anchorRect: PopoverRectLike,
  viewport: PopoverViewportLike,
  options: PopoverPositionOptions,
): PopoverCoords {
  const panelWidth = options.panelWidth;
  const estimatedHeight = options.estimatedHeight ?? DEFAULT_ESTIMATED_HEIGHT;
  const margin = options.margin ?? DEFAULT_MARGIN;
  const gap = options.gap ?? DEFAULT_GAP;
  const align = options.align ?? 'start';
  const flipMode = options.flipMode ?? 'bottom';

  const anchorRight = anchorRect.right ?? (anchorRect.left + (anchorRect.width ?? 0));
  const preferredLeft = align === 'end' ? anchorRight - panelWidth : anchorRect.left;
  const maxLeft = Math.max(margin, viewport.width - panelWidth - margin);
  const left = Math.max(margin, Math.min(preferredLeft, maxLeft));

  const belowTop = anchorRect.bottom + gap;
  const spaceBelow = viewport.height - belowTop - margin;
  const spaceAbove = anchorRect.top - gap - margin;
  const minRatio = options.minFlipSpaceRatio;
  const hasEnoughAbove = minRatio === undefined
    ? true
    : spaceAbove >= Math.min(estimatedHeight, viewport.height * minRatio);

  const flippedUp = Boolean(
    options.forceOpenUp
    || (spaceBelow < estimatedHeight && spaceAbove > spaceBelow && hasEnoughAbove),
  );

  if (flippedUp) {
    if (flipMode === 'top') {
      return {
        left,
        top: Math.max(margin, anchorRect.top - estimatedHeight - gap),
        flippedUp: true,
      };
    }
    return {
      left,
      bottom: Math.max(margin, viewport.height - anchorRect.top + gap),
      flippedUp: true,
    };
  }

  const top = flipMode === 'top'
    ? Math.max(margin, Math.min(belowTop, Math.max(margin, viewport.height - estimatedHeight - margin)))
    : Math.max(margin, belowTop);
  return {
    left,
    top,
    flippedUp: false,
  };
}

export function stepPopoverMenuIndex(
  currentIndex: number,
  key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End',
  totalCount: number,
): number {
  if (totalCount <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return totalCount - 1;
  if (currentIndex < 0 || currentIndex >= totalCount) {
    return key === 'ArrowUp' ? totalCount - 1 : 0;
  }
  return key === 'ArrowDown'
    ? (currentIndex + 1) % totalCount
    : (currentIndex - 1 + totalCount) % totalCount;
}

export function resolvePopoverMenuKeyAction(
  key: string,
  currentIndex: number,
  count: number,
  options?: { isComposing?: boolean; keyCode?: number },
): PopoverMenuKeyAction {
  if (options && isPopoverImeComposing(options)) return { type: 'none' };
  if (key === 'Escape') return { type: 'close-focus-trigger' };
  if (key === 'Tab') return { type: 'close-tab-out' };
  if (count <= 0) return { type: 'none' };
  if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
    const safeIdx = currentIndex >= 0 && currentIndex < count ? currentIndex : -1;
    const nextIdx = stepPopoverMenuIndex(safeIdx, key, count);
    return nextIdx >= 0 ? { type: 'focus', index: nextIdx } : { type: 'none' };
  }
  return { type: 'none' };
}

function collectEnabledMenuItems(
  container: PopoverContainerLike | null | undefined,
  selector = POPOVER_MENU_ITEM_SELECTOR,
): FocusableElementLike[] {
  if (!container) return [];
  const raw = Array.from(container.querySelectorAll(selector));
  return raw.filter((node): node is FocusableElementLike => (
    typeof node === 'object'
    && node !== null
    && typeof (node as FocusableElementLike).focus === 'function'
  ));
}

function resolveActiveElement(container: PopoverContainerLike | null | undefined): unknown {
  const root = container?.getRootNode?.();
  if (typeof root === 'object' && root !== null && 'activeElement' in root) {
    const active = (root as { activeElement?: unknown }).activeElement;
    if (active) return active;
  }
  if (typeof document !== 'undefined') return document.activeElement;
  return null;
}

export function restorePopoverTriggerFocus(
  trigger: FocusableElementLike | null | undefined,
): boolean {
  if (!trigger || typeof trigger.focus !== 'function') return false;
  trigger.focus({ preventScroll: true });
  return true;
}

export function focusPopoverItemOnOpen(
  container: PopoverContainerLike | null | undefined,
  selector = POPOVER_MENU_ITEM_SELECTOR,
): FocusableElementLike | null {
  const items = collectEnabledMenuItems(container, selector);
  if (items.length === 0) return null;
  const activeItem = items.find(
    (item) => item.getAttribute?.('aria-checked') === 'true' || item.getAttribute?.('aria-pressed') === 'true',
  );
  const target = activeItem ?? items[0];
  target.focus({ preventScroll: true });
  return target;
}

export function handlePopoverMenuKeyDown(
  event: PopoverKeyEventLike,
  context: {
    container: PopoverContainerLike | null | undefined;
    activeElement?: unknown;
    trigger: FocusableElementLike | null | undefined;
    onClose: () => void;
    selector?: string;
    restoreTriggerOnTab?: boolean;
  },
): boolean {
  if (isPopoverImeComposing(event)) return false;

  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    restorePopoverTriggerFocus(context.trigger);
    context.onClose();
    return true;
  }

  if (event.key === 'Tab') {
    if (context.restoreTriggerOnTab !== false) {
      restorePopoverTriggerFocus(context.trigger);
    }
    context.onClose();
    return true;
  }

  if (
    event.key === 'ArrowDown'
    || event.key === 'ArrowUp'
    || event.key === 'Home'
    || event.key === 'End'
  ) {
    const items = collectEnabledMenuItems(context.container, context.selector);
    if (items.length === 0) return false;
    const active = context.activeElement !== undefined
      ? context.activeElement
      : resolveActiveElement(context.container);
    const currentIndex = items.indexOf(active as FocusableElementLike);
    const nextIndex = stepPopoverMenuIndex(currentIndex, event.key, items.length);
    if (nextIndex < 0) return false;
    event.preventDefault();
    event.stopPropagation();
    items[nextIndex].focus({ preventScroll: true });
    return true;
  }

  return false;
}

function isFocusableOutsideTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const node = target as {
    closest?: (selector: string) => unknown;
    parentElement?: { closest?: (selector: string) => unknown } | null;
  };
  if (typeof node.closest === 'function') {
    return Boolean(node.closest(FOCUSABLE_OUTSIDE_TARGET_SELECTOR));
  }
  if (node.parentElement && typeof node.parentElement.closest === 'function') {
    return Boolean(node.parentElement.closest(FOCUSABLE_OUTSIDE_TARGET_SELECTOR));
  }
  return false;
}

/**
 * Capture-phase outside-pointer-down dismissal that stays Shadow-DOM-safe:
 * inspects `composedPath()[0]` (falling back to `event.target`) instead of the
 * retargeted Shadow Host so clicking another interactive control inside the
 * ShadowRoot closes the popover without stealing focus back to `trigger`.
 */
export function handlePopoverOutsidePointerDown(
  event: PopoverPointerEventLike,
  context: {
    panel: unknown;
    trigger: FocusableElementLike | null | undefined;
    onClose: () => void;
  },
): boolean {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  const effectivePath = path.length > 0 ? path : [event.target];
  if (context.panel && effectivePath.includes(context.panel)) return false;
  if (context.trigger && effectivePath.includes(context.trigger)) return false;
  const actualTarget = path.length > 0 ? path[0] : event.target;
  if (!isFocusableOutsideTarget(actualTarget)) {
    restorePopoverTriggerFocus(context.trigger);
  }
  context.onClose();
  return true;
}
