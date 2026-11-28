import { useEffect, useRef, useState } from 'react';
import { useWorkbench } from './store.ts';

interface TooltipState {
  text: string;
  left: number;
  top: number;
}

/**
 * Native feedback layer: one toast slot, one modal confirm, and a tooltip
 * rendered inside the workbench shadow root. It replaces window.confirm and
 * browser-native title bubbles for the workbench's own controls.
 */
export function FeedbackLayer() {
  const toasts = useWorkbench((state) => state.toasts);
  const confirmRequest = useWorkbench((state) => state.confirmRequest);
  const resolveConfirm = useWorkbench((state) => state.resolveConfirm);
  const dismissToast = useWorkbench((state) => state.dismissToast);
  const hostRef = useRef<HTMLDivElement>(null);
  const acceptRef = useRef<HTMLButtonElement>(null);
  const [tip, setTip] = useState<TooltipState | null>(null);

  useEffect(() => {
    if (confirmRequest === null) return;
    acceptRef.current?.focus();
  }, [confirmRequest]);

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

  useEffect(() => {
    if (confirmRequest === null) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      resolveConfirm(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [confirmRequest, resolveConfirm]);

  return (
    <div ref={hostRef} className="wb-feedback">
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
      {toasts.length === 0 ? null : (
        <div className="wb-toasts" aria-live="polite">
          {toasts.map((toast) => (
            <div key={toast.id} className={`wb-toast wb-toast--${toast.kind}`} role="status" data-wb-toast={toast.kind}>
              <span>{toast.text}</span>
              <button type="button" className="wb-link-btn" onClick={() => dismissToast(toast.id)} aria-label="关闭提示">关闭</button>
            </div>
          ))}
        </div>
      )}
      {confirmRequest === null ? null : (
        <div className="wb-confirm-backdrop" onClick={() => resolveConfirm(false)} data-confirm-backdrop="">
          <div
            className="wb-confirm"
            role="dialog"
            aria-modal="true"
            aria-labelledby="wb-confirm-title"
            data-confirm-dialog=""
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="wb-confirm-title">{confirmRequest.title}</h2>
            <p>{confirmRequest.message}</p>
            <div className="wb-confirm-actions">
              <button type="button" className="wb-toolbar-btn" onClick={() => resolveConfirm(false)} data-confirm-cancel="">
                {confirmRequest.cancelLabel ?? '取消'}
              </button>
              <button ref={acceptRef} type="button" className="wb-toolbar-btn wb-toolbar-btn--primary" onClick={() => resolveConfirm(true)} data-confirm-accept="">
                {confirmRequest.confirmLabel ?? '确认'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
