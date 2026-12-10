/**
 * Shared accessibility, keyboard navigation, IME composition, and motion preference helpers
 * for the Phytory workbench.
 */

export interface ImeKeyEventLike {
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly nativeEvent?: {
    readonly isComposing?: boolean;
    readonly keyCode?: number;
  } | null;
}

/**
 * Guard Enter-to-submit handlers against IME composition confirmation.
 * Pairs native `isComposing` with `keyCode === 229` to also catch Safari's
 * out-of-order confirming Enter keydown (WebKit bug 165004).
 */
export function isImeComposing(
  event: ImeKeyEventLike | null | undefined,
  localComposing = false,
): boolean {
  if (localComposing) return true;
  if (!event) return false;
  return Boolean(
    event.nativeEvent?.isComposing
    || event.isComposing
    || event.nativeEvent?.keyCode === 229
    || event.keyCode === 229,
  );
}

/**
 * Respect `prefers-reduced-motion: reduce` for programmatic `scrollIntoView` calls.
 */
export function preferredScrollBehavior(): ScrollBehavior {
  if (
    typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return 'auto';
  }
  return 'smooth';
}

type ActiveElementRoot = {
  activeElement?: Element | null;
};

type ShadowHostCandidate = Element & {
  shadowRoot?: ShadowRoot | null;
};

/**
 * Resolve the deepest currently focused element across ShadowRoot boundaries.
 */
export function getDeepActiveElement(root?: ActiveElementRoot | null): Element | null {
  let current: Element | null = root?.activeElement
    ?? (typeof document !== 'undefined' ? document.activeElement : null)
    ?? null;
  let depth = 0;
  while (current && depth < 16) {
    const shadow = (current as ShadowHostCandidate).shadowRoot;
    const nested = shadow?.activeElement ?? null;
    if (!nested || nested === current) break;
    current = nested;
    depth += 1;
  }
  return current;
}

/**
 * Determine whether a target/active element is a text or form editing field
 * where global mode-switch shortcuts should be suppressed.
 */
export function isEditableElement(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (el.isContentEditable === true) return true;
  if (typeof el.getAttribute === 'function') {
    const contentEditable = el.getAttribute('contenteditable');
    if (contentEditable === '' || contentEditable?.toLowerCase() === 'true') {
      return true;
    }
    if (el.getAttribute('role') === 'textbox') {
      return true;
    }
  }
  return false;
}

export type ModalDialogQueryRoot = {
  querySelector?: (selector: string) => unknown;
  querySelectorAll?: (selector: string) => Iterable<Element>;
  activeElement?: Element | null;
};

export type ModalDialogTargetLike = {
  closest?: (selector: string) => unknown;
  getRootNode?: () => unknown;
};

export interface ModalDialogEventLike {
  readonly target?: EventTarget | ModalDialogTargetLike | null;
  readonly composedPath?: () => unknown[];
}

function rootHasOpenDialog(root: ModalDialogQueryRoot | null | undefined): boolean {
  if (!root || typeof root.querySelector !== 'function') return false;
  try {
    return Boolean(root.querySelector('dialog[open]'));
  } catch {
    return false;
  }
}

function targetHasOpenDialog(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const targetEl = target as ModalDialogTargetLike;
  if (typeof targetEl.closest === 'function' && targetEl.closest('dialog[open]')) {
    return true;
  }
  if (typeof targetEl.getRootNode === 'function') {
    const targetRoot = targetEl.getRootNode() as ModalDialogQueryRoot | null;
    if (rootHasOpenDialog(targetRoot)) return true;
  }
  return false;
}

/**
 * Detect whether any modal `<dialog open>` is currently open in light DOM,
 * the active ShadowRoot, deep active element ancestry, or an event's `composedPath()`.
 */
export function hasOpenModalDialog(
  root?: ModalDialogQueryRoot | null,
  eventOrTarget?: EventTarget | ModalDialogTargetLike | ModalDialogEventLike | null,
): boolean {
  if (rootHasOpenDialog(root)) return true;

  if (eventOrTarget && typeof eventOrTarget === 'object') {
    const asEvent = eventOrTarget as ModalDialogEventLike;
    if (typeof asEvent.composedPath === 'function') {
      const path = asEvent.composedPath();
      for (const node of path) {
        if (
          node
          && typeof node === 'object'
          && 'open' in node
          && (node as { tagName?: string }).tagName?.toUpperCase() === 'DIALOG'
          && (node as { open?: boolean }).open === true
        ) {
          return true;
        }
        if (
          node
          && typeof node === 'object'
          && 'host' in node
          && (node as { host?: unknown }).host !== undefined
          && rootHasOpenDialog(node as ModalDialogQueryRoot)
        ) {
          return true;
        }
      }
    }
    if ('target' in asEvent) {
      if (targetHasOpenDialog(asEvent.target)) return true;
    } else if (targetHasOpenDialog(eventOrTarget)) {
      return true;
    }
  }

  const active = getDeepActiveElement(root);
  if (targetHasOpenDialog(active)) {
    return true;
  }

  if (typeof document !== 'undefined') {
    if (rootHasOpenDialog(document)) return true;
    if (typeof document.querySelectorAll === 'function') {
      try {
        for (const host of document.querySelectorAll('[data-native-workbench], [data-workbench-root]')) {
          const shadow = (host as ShadowHostCandidate).shadowRoot;
          if (rootHasOpenDialog(shadow)) return true;
        }
      } catch {
        /* ignore query failures in mock DOM */
      }
    }
  }

  return false;
}

/**
 * Determine whether an Escape keydown should dismiss a non-modal inspector drawer
 * (`CanvasRightDrawer` / `SourceReaderPanel`).
 * Ignores IME composition, already-handled events, focused form/text inputs across
 * Shadow DOM boundaries, and open nested `<dialog>` / alertdialog overlays.
 */
export function shouldDismissInspectorOnEscape(
  event: (ImeKeyEventLike & ModalDialogEventLike & {
    readonly key?: string;
    readonly defaultPrevented?: boolean;
  }) | null | undefined,
  root?: ModalDialogQueryRoot | null,
): boolean {
  if (!event || event.key !== 'Escape' || event.defaultPrevented) return false;
  if (isImeComposing(event)) return false;

  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  const origin = path[0] ?? event.target;
  if (isEditableElement(origin) || isEditableElement(event.target)) return false;

  for (const part of path) {
    if (isEditableElement(part)) return false;
    if (part && typeof part === 'object') {
      const el = part as {
        tagName?: string;
        open?: boolean;
        getAttribute?: (name: string) => string | null;
        hasAttribute?: (name: string) => boolean;
      };
      if (el.tagName?.toUpperCase() === 'DIALOG' && el.open === true) return false;
      if (typeof el.getAttribute === 'function') {
        const role = el.getAttribute('role');
        if (role === 'dialog' || role === 'alertdialog') return false;
      }
      if (typeof el.hasAttribute === 'function' && el.hasAttribute('data-confirm-dialog')) {
        return false;
      }
    }
  }

  if (hasOpenModalDialog(root, event)) return false;
  return true;
}

/**
 * Compute the next focused/selected index for horizontal ARIA tablist keyboard navigation.
 * Supports ArrowRight, ArrowLeft (wrapping cleanly), Home, and End.
 */
export function resolveTablistArrowTarget(
  key: string,
  currentIndex: number,
  count: number,
): number | null {
  if (count <= 0 || currentIndex < 0) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowRight') return (currentIndex + 1) % count;
  if (key === 'ArrowLeft') return (currentIndex - 1 + count) % count;
  return null;
}
