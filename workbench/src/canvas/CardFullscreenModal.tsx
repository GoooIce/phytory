import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

export type FocusReturnTarget = HTMLElement | RefObject<HTMLElement | null> | null | undefined;

export function resolveFocusReturnTarget(target: FocusReturnTarget): HTMLElement | null {
  if (!target) return null;
  return 'current' in target ? target.current : target;
}

/** Unified prototype fullscreen <dialog> surface (bc) usable by all canvas cards. */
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
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    if (!dialog.open) {
      try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); }
    }
    return () => {
      if (dialog.open) dialog.close();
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
      aria-label={`全屏查看 ${title}`}
      onCancel={event => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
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
          <strong>{title}</strong>
          <button
            type="button"
            className="wb-toolbar-btn"
            data-card-fullscreen-close=""
            onClick={onClose}
          >
            退出全屏
          </button>
        </header>
        <div className="wb-card-fullscreen-body">{children}</div>
      </div>
    </dialog>,
    target,
  );
}
