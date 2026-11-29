import { useEffect, useId, useRef, useState } from 'react';
import { formatBoundaryDeleteDialogContent } from './lib/canvas-delete-protection.ts';
import { useWorkbench, type ToastItem } from './store.ts';

interface TooltipState {
  text: string;
  left: number;
  top: number;
}

function announceToast(toast: ToastItem, fallbackEl: HTMLDivElement | null): void {
  const announcement = toast.undoable ? `${toast.text}，可撤销` : toast.text;
  const doc = document as Document & { ariaNotify?: (message: string, options?: { priority?: string }) => void };
  if (typeof doc.ariaNotify === 'function') {
    try {
      doc.ariaNotify(announcement);
      return;
    } catch {
      // Fall back to live region when ariaNotify throws in restricted contexts.
    }
  }
  if (fallbackEl !== null) {
    fallbackEl.textContent = '';
    requestAnimationFrame(() => {
      fallbackEl.textContent = announcement;
    });
  }
}

function ToastNotice({ toast }: { toast: ToastItem }) {
  const dismissToast = useWorkbench((state) => state.dismissToast);
  const pauseToast = useWorkbench((state) => state.pauseToast);
  const resumeToast = useWorkbench((state) => state.resumeToast);
  const triggerToastUndo = useWorkbench((state) => state.triggerToastUndo);
  const hoveredRef = useRef(false);
  const focusedRef = useRef(false);

  return (
    <div
      className={`wb-toast wb-toast--${toast.kind}${toast.undoable ? ' is-undoable' : ''}`}
      role="status"
      data-wb-toast={toast.kind}
      data-toast-id={toast.id}
      data-toast-undoable={toast.undoable ? 'true' : 'false'}
      onPointerEnter={() => {
        hoveredRef.current = true;
        pauseToast(toast.id);
      }}
      onMouseEnter={() => {
        hoveredRef.current = true;
        pauseToast(toast.id);
      }}
      onPointerLeave={() => {
        hoveredRef.current = false;
        if (!focusedRef.current) resumeToast(toast.id);
      }}
      onMouseLeave={() => {
        hoveredRef.current = false;
        if (!focusedRef.current) resumeToast(toast.id);
      }}
      onFocus={() => {
        focusedRef.current = true;
        pauseToast(toast.id);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          focusedRef.current = false;
          if (!hoveredRef.current) resumeToast(toast.id);
        }
      }}
    >
      <span className="wb-toast-text">{toast.text}</span>
      {toast.undoable ? (
        <button
          type="button"
          className="wb-toast-undo-btn"
          data-toast-undo=""
          onClick={() => triggerToastUndo(toast.id)}
        >
          {toast.actionLabel ?? '撤销'}
        </button>
      ) : null}
      <button
        type="button"
        className="wb-link-btn wb-toast-close-btn"
        data-toast-dismiss=""
        onClick={() => dismissToast(toast.id)}
        aria-label="关闭提示"
      >
        关闭
      </button>
    </div>
  );
}

/**
 * Native feedback layer: actionable toast region, native <dialog> boundary
 * confirmation & generic confirm modal, and a tooltip rendered inside the
 * workbench shadow root.
 */
export function FeedbackLayer() {
  const toasts = useWorkbench((state) => state.toasts);
  const confirmRequest = useWorkbench((state) => state.confirmRequest);
  const resolveConfirm = useWorkbench((state) => state.resolveConfirm);
  const deleteBoundaryConfirm = useWorkbench((state) => state.deleteBoundaryConfirm);
  const confirmDeleteBoundary = useWorkbench((state) => state.confirmDeleteBoundary);
  const cancelDeleteBoundary = useWorkbench((state) => state.cancelDeleteBoundary);

  const hostRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef<HTMLDivElement>(null);
  const toastRegionRef = useRef<HTMLDivElement>(null);
  const boundaryDialogRef = useRef<HTMLDialogElement>(null);
  const boundaryCancelRef = useRef<HTMLButtonElement>(null);
  const confirmDialogRef = useRef<HTMLDialogElement>(null);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const confirmAcceptRef = useRef<HTMLButtonElement>(null);
  const boundaryTitleId = useId();
  const confirmTitleId = useId();
  const [tip, setTip] = useState<TooltipState | null>(null);
  const lastAnnouncedToastIdRef = useRef<string | null>(null);

  const latestToast = toasts[toasts.length - 1] ?? null;
  useEffect(() => {
    if (latestToast === null || latestToast.id === lastAnnouncedToastIdRef.current) return;
    lastAnnouncedToastIdRef.current = latestToast.id;
    announceToast(latestToast, liveRef.current);
  }, [latestToast]);

  // Top Layer `popover="manual"` host for bottom-left notifications (Spec #33 / #35).
  useEffect(() => {
    const region = toastRegionRef.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (!region) return;
    if (toasts.length > 0) {
      try {
        if (typeof region.showPopover === 'function' && !region.matches(':popover-open')) {
          region.showPopover();
        }
      } catch {
        // Fallback cleanly to fixed positioning when Popover API is unavailable.
      }
    } else {
      try {
        if (typeof region.hidePopover === 'function' && region.matches(':popover-open')) {
          region.hidePopover();
        }
      } catch {
        // Ignore when popover is already closed.
      }
    }
  }, [toasts.length]);

  const boundaryOpen = deleteBoundaryConfirm !== null;
  useEffect(() => {
    const dialog = boundaryDialogRef.current;
    if (!dialog) return;
    if (boundaryOpen) {
      if (!dialog.open) dialog.showModal();
      boundaryCancelRef.current?.focus({ preventScroll: true });
    } else if (dialog.open) {
      dialog.close();
      dialog.returnValue = '';
    }
  }, [boundaryOpen]);

  const confirmOpen = confirmRequest !== null && !boundaryOpen;
  useEffect(() => {
    const dialog = confirmDialogRef.current;
    if (!dialog) return;
    if (confirmOpen && confirmRequest !== null) {
      if (!dialog.open) dialog.showModal();
      const target = confirmRequest.defaultFocus === 'cancel'
        ? confirmCancelRef.current
        : confirmAcceptRef.current;
      target?.focus({ preventScroll: true });
    } else if (dialog.open) {
      dialog.close();
      dialog.returnValue = '';
    }
  }, [confirmOpen, confirmRequest]);

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    const root = host.getRootNode();
    const target = root instanceof ShadowRoot ? root : document;
    const show = (event: Event) => {
      const element = event.target instanceof Element ? event.target.closest('[data-tooltip]') as HTMLElement | null : null;
      if (element === null) return;
      const rect = element.getBoundingClientRect();
      setTip({
        text: element.getAttribute('data-tooltip') ?? element.getAttribute('aria-label') ?? '',
        left: Math.max(8, Math.min(window.innerWidth - 8, rect.left + rect.width / 2)),
        top: rect.bottom + 6,
      });
    };
    const hide = (event: Event) => {
      const element = event.target instanceof Element ? event.target.closest('[data-tooltip]') : null;
      if (element !== null) setTip(null);
    };
    target.addEventListener('focusin', show);
    target.addEventListener('focusout', hide);
    target.addEventListener('pointerover', show);
    target.addEventListener('pointerout', hide);
    return () => {
      target.removeEventListener('focusin', show);
      target.removeEventListener('focusout', hide);
      target.removeEventListener('pointerover', show);
      target.removeEventListener('pointerout', hide);
    };
  }, []);

  const boundaryContent = deleteBoundaryConfirm === null
    ? null
    : formatBoundaryDeleteDialogContent(deleteBoundaryConfirm);

  return (
    <div ref={hostRef} className="wb-feedback">
      <p className="wb-sr-only">画布通知播报</p>
      <div ref={liveRef} className="wb-sr-only" aria-live="polite" />

      {tip === null ? null : (
        <div
          className="wb-tooltip"
          role="tooltip"
          data-wb-tooltip=""
          style={{ left: `${tip.left}px`, top: `${tip.top}px` }}
        >
          {tip.text}
        </div>
      )}

      <div
        ref={toastRegionRef}
        className={`wb-toasts${toasts.length === 0 ? ' is-empty' : ''}`}
        popover="manual"
        role="region"
        aria-label="画布操作通知"
        data-wb-toasts-anchor="bottom-left"
      >
        {toasts.map((toast) => (
          <ToastNotice key={toast.id} toast={toast} />
        ))}
      </div>

      <dialog
        ref={boundaryDialogRef}
        className="wb-confirm wb-confirm--boundary"
        aria-labelledby={boundaryTitleId}
        data-confirm-dialog=""
        data-boundary-delete-dialog=""
        data-boundary-running-count={deleteBoundaryConfirm?.runningCount}
        data-boundary-total-count={deleteBoundaryConfirm?.totalCount}
        data-boundary-affected-queued-count={deleteBoundaryConfirm?.affectedQueuedCount ?? 0}
        onKeyDown={(event) => event.stopPropagation()}
        onCancel={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!deleteBoundaryConfirm?.stopping) cancelDeleteBoundary();
        }}
        onClose={(event) => {
          const dialog = event.currentTarget;
          const choice = dialog.returnValue;
          dialog.returnValue = '';
          if (choice === 'cancel' || choice === '') {
            if (!useWorkbench.getState().deleteBoundaryConfirm?.stopping) {
              cancelDeleteBoundary();
            }
          }
        }}
      >
        {deleteBoundaryConfirm && boundaryContent ? (
          <>
            <h1 id={boundaryTitleId} className="wb-confirm-title">{boundaryContent.title}</h1>
            <p className="wb-confirm-summary" data-boundary-summary="">{boundaryContent.summary}</p>
            <ul className="wb-confirm-impact-list">
              {boundaryContent.impacts.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            {deleteBoundaryConfirm.stopping ? (
              <p className="wb-confirm-stopping" role="status" data-boundary-stopping="">
                {boundaryContent.stoppingLabel}
              </p>
            ) : null}
            <form method="dialog" className="wb-confirm-actions">
              <button
                ref={boundaryCancelRef}
                type="submit"
                value="cancel"
                autoFocus
                className="wb-toolbar-btn"
                disabled={deleteBoundaryConfirm.stopping}
                data-confirm-cancel=""
              >
                {boundaryContent.cancelLabel}
              </button>
              <button
                type="button"
                className="wb-toolbar-btn wb-toolbar-btn--danger"
                disabled={deleteBoundaryConfirm.stopping}
                data-confirm-accept=""
                onClick={() => { void confirmDeleteBoundary(); }}
              >
                {deleteBoundaryConfirm.stopping ? boundaryContent.stoppingLabel : boundaryContent.confirmLabel}
              </button>
            </form>
          </>
        ) : null}
      </dialog>

      <dialog
        ref={confirmDialogRef}
        className={`wb-confirm${confirmRequest?.tone === 'danger' ? ' wb-confirm--boundary' : ''}`}
        aria-labelledby={confirmTitleId}
        data-confirm-dialog=""
        onKeyDown={(event) => event.stopPropagation()}
        onCancel={(event) => {
          event.preventDefault();
          event.stopPropagation();
          resolveConfirm(false);
        }}
        onClose={(event) => {
          const dialog = event.currentTarget;
          const choice = dialog.returnValue;
          dialog.returnValue = '';
          if (choice === 'confirm') resolveConfirm(true);
          else resolveConfirm(false);
        }}
      >
        {confirmRequest ? (
          <>
            <h1 id={confirmTitleId} className="wb-confirm-title">{confirmRequest.title}</h1>
            <p>{confirmRequest.message}</p>
            {confirmRequest.details && confirmRequest.details.length > 0 ? (
              <ul className="wb-confirm-impact-list">
                {confirmRequest.details.map((item) => <li key={item}>{item}</li>)}
              </ul>
            ) : null}
            <form method="dialog" className="wb-confirm-actions">
              <button
                ref={confirmCancelRef}
                type="submit"
                value="cancel"
                autoFocus={confirmRequest.defaultFocus === 'cancel'}
                className="wb-toolbar-btn"
                data-confirm-cancel=""
              >
                {confirmRequest.cancelLabel ?? '取消'}
              </button>
              <button
                ref={confirmAcceptRef}
                type="submit"
                value="confirm"
                autoFocus={confirmRequest.defaultFocus !== 'cancel'}
                className={`wb-toolbar-btn ${confirmRequest.tone === 'danger' ? 'wb-toolbar-btn--danger' : 'wb-toolbar-btn--primary'}`}
                data-confirm-accept=""
              >
                {confirmRequest.confirmLabel ?? '确认'}
              </button>
            </form>
          </>
        ) : null}
      </dialog>
    </div>
  );
}
