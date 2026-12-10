import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useWorkbench } from '../store.ts';
import { getCanvasCopy } from '../lib/canvas-i18n.ts';

export type FocusReturnTarget = HTMLElement | RefObject<HTMLElement | null> | null | undefined;

export function resolveFocusReturnTarget(target: FocusReturnTarget): HTMLElement | null {
  if (!target) return null;
  return 'current' in target ? target.current : target;
}

/**
 * Light-dismiss fallback coordinate guard (for browsers without native `closedby="any"`):
 * clicks inside a `<dialog>`'s own padding/border have `target === currentTarget` and
 * must NOT dismiss the modal; only clicks outside its bounding rect dismiss.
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

/** Unified fullscreen <dialog> surface usable by Thought, Content, and Composed View cards. */
export function CardFullscreenModal({
  open,
  title,
  root,
  onClose,
  returnFocusTo,
  children,
}: {
  open: boolean;
  title: string;
  root: ShadowRoot | Document | null;
  onClose: () => void;
  returnFocusTo?: FocusReturnTarget;
  children: ReactNode;
}) {
  const theme = useWorkbench(state => state.theme);
  const locale = useWorkbench(state => state.locale);
  const copy = getCanvasCopy(locale).fullscreen;
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closingProgrammaticallyRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    closingProgrammaticallyRef.current = false;
    if (!dialog.open) {
      try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); }
    }
    return () => {
      if (dialog.open) {
        closingProgrammaticallyRef.current = true;
        dialog.close();
      }
      const focusTarget = resolveFocusReturnTarget(returnFocusTo);
      if (focusTarget && focusTarget.isConnected) {
        requestAnimationFrame(() => focusTarget.focus({ preventScroll: true }));
      }
    };
  }, [open, returnFocusTo]);

  if (!open || !root) return null;
  const target = root instanceof Document ? root.body : root;

  return createPortal(
    <dialog
      ref={dialogRef}
      className="wb-root wb-card-fullscreen-dialog nodrag nopan nowheel"
      data-card-fullscreen-dialog=""
      data-theme={theme}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      onCancel={event => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onClose={() => {
        if (closingProgrammaticallyRef.current) {
          closingProgrammaticallyRef.current = false;
          return;
        }
        if (open) onClose();
      }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        if (isClickOutsideDialog(event, event.currentTarget.getBoundingClientRect())) {
          onClose();
        }
      }}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <div className="wb-card-fullscreen-inner">
        <header className="wb-card-fullscreen-head">
          <h1 id={titleId} className="wb-card-fullscreen-title">{title}</h1>
          <button
            type="button"
            className="wb-toolbar-btn"
            data-card-fullscreen-close=""
            onClick={onClose}
          >
            {copy.exit}
          </button>
        </header>
        <div className="wb-card-fullscreen-body">{children}</div>
      </div>
    </dialog>,
    target,
  );
}
