import { useId, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useWorkbench } from '../store.ts';
import { getCanvasCopy } from '../lib/canvas-i18n.ts';
import {
  isClickOutsideDialog,
  resolveDialogPortalTarget,
  resolveFocusReturnTarget,
  useShadowModalDialog,
  type FocusReturnTarget,
} from '../lib/use-shadow-modal-dialog.ts';

export { isClickOutsideDialog, resolveFocusReturnTarget, type FocusReturnTarget };

/** Unified fullscreen <dialog> surface usable by Thought, Content, and Composed View cards. */
export function CardFullscreenModal({
  open,
  title,
  root,
  onClose,
  returnFocusTo,
  headerActions,
  children,
}: {
  open: boolean;
  title: string;
  root: ShadowRoot | Document | null;
  onClose: () => void;
  returnFocusTo?: FocusReturnTarget;
  headerActions?: ReactNode;
  children: ReactNode;
}) {
  const theme = useWorkbench(state => state.theme);
  const locale = useWorkbench(state => state.locale);
  const copy = getCanvasCopy(locale).fullscreen;
  const titleId = useId();

  const { dialogProps } = useShadowModalDialog({
    open,
    theme,
    onClose,
    closedBy: 'any',
    returnFocusTo,
    stopCancelPropagation: true,
    stopKeyDownPropagation: true,
    handleEscapeKeyDown: true,
  });

  const target = open ? resolveDialogPortalTarget(root) : null;
  if (!open || !target) return null;

  return createPortal(
    <dialog
      {...dialogProps}
      className="wb-root wb-card-fullscreen-dialog nodrag nopan nowheel"
      data-card-fullscreen-dialog=""
      aria-labelledby={titleId}
    >
      <div className="wb-card-fullscreen-inner">
        <header className="wb-card-fullscreen-head">
          <h1 id={titleId} className="wb-card-fullscreen-title">{title}</h1>
          <div className="wb-card-fullscreen-actions">
            {headerActions}
            <button
              type="button"
              className="wb-toolbar-btn"
              data-card-fullscreen-close=""
              onClick={onClose}
            >
              {copy.exit}
            </button>
          </div>
        </header>
        <div className="wb-card-fullscreen-body">{children}</div>
      </div>
    </dialog>,
    target,
  );
}
