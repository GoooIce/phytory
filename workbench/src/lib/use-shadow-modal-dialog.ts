import {
  useEffect,
  useRef,
  type DialogHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import { isImeComposing } from './a11y.ts';
import type { WorkbenchTheme } from './settings.ts';

export type FocusReturnTarget = HTMLElement | RefObject<HTMLElement | null> | null | undefined;
export type DialogClosedBy = 'any' | 'closerequest' | 'none';

export function resolveFocusReturnTarget(target: FocusReturnTarget): HTMLElement | null {
  if (!target) return null;
  return 'current' in target ? target.current : target;
}

/**
 * Light-dismiss fallback coordinate guard (for browsers without native `closedby="any"`,
 * e.g. Safari): clicks inside a `<dialog>`'s own padding/border have `target === currentTarget`
 * and must NOT dismiss the modal; only clicks outside its bounding rect dismiss.
 */
export function isClickOutsideDialog(
  point: { clientX: number; clientY: number },
  rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom' | 'width' | 'height'>,
): boolean {
  if (rect.width === 0 && rect.height === 0) return true;
  return (
    point.clientX < rect.left
    || point.clientX > rect.right
    || point.clientY < rect.top
    || point.clientY > rect.bottom
  );
}

/** Resolve the portal mount target for a `<dialog>` rendered inside a ShadowRoot or Document. */
export function resolveDialogPortalTarget(
  root: ShadowRoot | Document | null | undefined,
): Element | ShadowRoot | null {
  if (!root) return null;
  return root instanceof Document ? root.body : root;
}

export interface UseShadowModalDialogOptions {
  open: boolean;
  onClose: () => void;
  theme?: WorkbenchTheme;
  closedBy?: DialogClosedBy;
  /** Override whether clicking the backdrop dismisses the dialog (defaults to `closedBy === 'any'`). */
  allowLightDismiss?: boolean;
  /** Optional override for cancel/Escape close requests (e.g. closing an inner confirmation first). */
  onCancelRequest?: () => void;
  /** Stop propagation on native `cancel` events. */
  stopCancelPropagation?: boolean;
  /** Stop propagation on `keydown` events so canvas shortcuts never fire behind the modal. */
  stopKeyDownPropagation?: boolean;
  /** Also intercept Escape in `onKeyDown` (fallback for environments without native `showModal()`). */
  handleEscapeKeyDown?: boolean;
  /** Additional dialog `keydown` handler invoked after Escape/stopPropagation handling. */
  onKeyDown?: (event: ReactKeyboardEvent<HTMLDialogElement>) => void;
  /** Element or ref that receives focus when the dialog closes. */
  returnFocusTo?: FocusReturnTarget;
  /** Element ref focused on the animation frame after opening. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Extra dependency that re-synchronizes `showModal()` when switching inline vs. portal mount. */
  reopenDep?: unknown;
}

export type ShadowModalDialogProps = DialogHTMLAttributes<HTMLDialogElement> & {
  ref: RefObject<HTMLDialogElement | null>;
  'data-theme'?: WorkbenchTheme;
};

/**
 * Shared Shadow DOM `<dialog>` modal lifecycle hook.
 *
 * Centralizes `showModal()` / fallback `open` synchronization, programmatic-close
 * guard (`onClose` sync), declarative `closedby` with Safari outside-click +
 * drag-from-inside protection, `returnValue` reset, initial focus, and focus return.
 */
export function useShadowModalDialog({
  open,
  onClose,
  theme,
  closedBy = 'any',
  allowLightDismiss,
  onCancelRequest,
  stopCancelPropagation = false,
  stopKeyDownPropagation = false,
  handleEscapeKeyDown = false,
  onKeyDown,
  returnFocusTo,
  initialFocusRef,
  reopenDep,
}: UseShadowModalDialogOptions): {
  dialogRef: RefObject<HTMLDialogElement | null>;
  dialogProps: ShadowModalDialogProps;
} {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closingProgrammaticallyRef = useRef(false);
  const pressedInsideRef = useRef(false);

  const returnFocusToRef = useRef(returnFocusTo);
  const initialFocusRefRef = useRef(initialFocusRef);

  useEffect(() => {
    returnFocusToRef.current = returnFocusTo;
    initialFocusRefRef.current = initialFocusRef;
  });

  const canLightDismiss = allowLightDismiss ?? (closedBy === 'any');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return undefined;
    closingProgrammaticallyRef.current = false;
    pressedInsideRef.current = false;
    if (!dialog.open) {
      try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); }
    }
    const focusOnOpen = initialFocusRefRef.current;
    if (focusOnOpen && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => focusOnOpen.current?.focus());
    }
    return () => {
      if (dialog.open) {
        closingProgrammaticallyRef.current = true;
        dialog.close();
      }
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          const focusTarget = resolveFocusReturnTarget(returnFocusToRef.current);
          if (focusTarget && focusTarget.isConnected) {
            focusTarget.focus({ preventScroll: true });
          }
        });
      }
    };
  }, [open, reopenDep]);

  const requestDismiss = () => {
    if (onCancelRequest) {
      onCancelRequest();
    } else if (closedBy !== 'none') {
      onClose();
    }
  };

  const handleCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    event.preventDefault();
    if (stopCancelPropagation) event.stopPropagation();
    requestDismiss();
  };

  const handleNativeClose = (event: SyntheticEvent<HTMLDialogElement>) => {
    event.currentTarget.returnValue = '';
    if (closingProgrammaticallyRef.current) {
      closingProgrammaticallyRef.current = false;
      return;
    }
    if (open) {
      requestDismiss();
    }
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDialogElement>) => {
    if (event.target !== event.currentTarget) {
      pressedInsideRef.current = true;
      return;
    }
    pressedInsideRef.current = !isClickOutsideDialog(
      event,
      event.currentTarget.getBoundingClientRect(),
    );
  };

  const handleClick = (event: ReactMouseEvent<HTMLDialogElement>) => {
    const startedInside = pressedInsideRef.current;
    pressedInsideRef.current = false;
    if (!canLightDismiss || startedInside) return;
    if (event.target !== event.currentTarget) return;
    if (isClickOutsideDialog(event, event.currentTarget.getBoundingClientRect())) {
      onClose();
    }
  };

  const needsKeyDown = stopKeyDownPropagation || handleEscapeKeyDown || Boolean(onKeyDown);
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    if (stopKeyDownPropagation) event.stopPropagation();
    if (handleEscapeKeyDown && event.key === 'Escape' && !isImeComposing(event)) {
      event.preventDefault();
      requestDismiss();
      return;
    }
    onKeyDown?.(event);
  };

  const dialogProps: ShadowModalDialogProps = {
    ...({ closedby: closedBy } as DialogHTMLAttributes<HTMLDialogElement>),
    ref: dialogRef,
    ...(theme !== undefined ? { 'data-theme': theme } : {}),
    onCancel: handleCancel,
    onClose: handleNativeClose,
    onPointerDown: handlePointerDown,
    onClick: handleClick,
    ...(needsKeyDown ? { onKeyDown: handleKeyDown } : {}),
  };

  return { dialogRef, dialogProps };
}
