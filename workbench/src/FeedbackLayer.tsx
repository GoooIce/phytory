import { useEffect, useId, useRef, useState } from 'react';
import { formatBoundaryDeleteDialogContent } from './lib/canvas-delete-protection.ts';
import type { WorkItemDeleteTier } from './lib/phytory-writeback.ts';
import {
  defaultPresentationModeStore,
  isPresentationActiveForContext,
  usePresentationMode,
  type PresentationModeStore,
} from './lib/presentation-mode-store.ts';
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
  const locale = useWorkbench((state) => state.locale);
  const dismissToast = useWorkbench((state) => state.dismissToast);
  const pauseToast = useWorkbench((state) => state.pauseToast);
  const resumeToast = useWorkbench((state) => state.resumeToast);
  const triggerToastUndo = useWorkbench((state) => state.triggerToastUndo);
  const hoveredRef = useRef(false);
  const focusedRef = useRef(false);
  const isEn = locale === 'en';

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
          {toast.actionLabel ?? (isEn ? 'Undo' : '撤销')}
        </button>
      ) : null}
      <button
        type="button"
        className="wb-link-btn wb-toast-close-btn"
        data-toast-dismiss=""
        onClick={() => dismissToast(toast.id)}
        aria-label={isEn ? 'Dismiss notice' : '关闭提示'}
      >
        {isEn ? 'Close' : '关闭'}
      </button>
    </div>
  );
}

/**
 * Native feedback layer: actionable toast region, native <dialog> boundary
 * confirmation & generic confirm modal, and a tooltip rendered inside the
 * workbench shadow root.
 */
export function FeedbackLayer({
  presentationStore = defaultPresentationModeStore,
}: {
  presentationStore?: PresentationModeStore;
} = {}) {
  const locale = useWorkbench((state) => state.locale);
  const isEn = locale === 'en';
  const route = useWorkbench((state) => state.route);
  const sessionModeWorkspaceId = useWorkbench((state) => state.sessionModeWorkspaceId);
  const toasts = useWorkbench((state) => state.toasts);
  const dismissTransientToasts = useWorkbench((state) => state.dismissTransientToasts);
  const presentationState = usePresentationMode(presentationStore);
  const toastsSuppressed = isPresentationActiveForContext(presentationState, {
    route,
    workspaceId: sessionModeWorkspaceId,
  });
  const confirmRequest = useWorkbench((state) => state.confirmRequest);
  const resolveConfirm = useWorkbench((state) => state.resolveConfirm);
  const deleteBoundaryConfirm = useWorkbench((state) => state.deleteBoundaryConfirm);
  const confirmDeleteBoundary = useWorkbench((state) => state.confirmDeleteBoundary);
  const cancelDeleteBoundary = useWorkbench((state) => state.cancelDeleteBoundary);
  const workItemDeleteConfirm = useWorkbench((state) => state.workItemDeleteConfirm);
  const confirmWorkItemDeleteBoundary = useWorkbench((state) => state.confirmWorkItemDeleteBoundary);
  const cancelWorkItemDeleteBoundary = useWorkbench((state) => state.cancelWorkItemDeleteBoundary);

  const hostRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef<HTMLDivElement>(null);
  const toastRegionRef = useRef<HTMLDivElement>(null);
  const boundaryDialogRef = useRef<HTMLDialogElement>(null);
  const boundaryCancelRef = useRef<HTMLButtonElement>(null);
  const workItemDeleteDialogRef = useRef<HTMLDialogElement>(null);
  const confirmDialogRef = useRef<HTMLDialogElement>(null);
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const confirmAcceptRef = useRef<HTMLButtonElement>(null);
  const boundaryTitleId = useId();
  const workItemDeleteTitleId = useId();
  const confirmTitleId = useId();
  const [tip, setTip] = useState<TooltipState | null>(null);
  const [workDeleteTier, setWorkDeleteTier] = useState<WorkItemDeleteTier>('close');
  const [physicalDeleteConfirmed, setPhysicalDeleteConfirmed] = useState(false);
  const lastAnnouncedToastIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (toastsSuppressed) {
      dismissTransientToasts();
    }
  }, [toastsSuppressed, dismissTransientToasts]);

  const latestToast = toasts[toasts.length - 1] ?? null;
  useEffect(() => {
    if (toastsSuppressed || latestToast === null || latestToast.id === lastAnnouncedToastIdRef.current) return;
    lastAnnouncedToastIdRef.current = latestToast.id;
    announceToast(latestToast, liveRef.current);
  }, [latestToast, toastsSuppressed]);

  // Top Layer `popover="manual"` host for bottom-left notifications (Spec #33 / #35).
  // Suppressed while Presentation Mode is active so notices never overlap Presentation Mode controls.
  useEffect(() => {
    const region = toastRegionRef.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (!region) return;
    const shouldShowPopover = toasts.length > 0 && !toastsSuppressed;
    if (shouldShowPopover) {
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
  }, [toasts.length, toastsSuppressed]);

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

  const workDeleteOpen = workItemDeleteConfirm !== null;
  useEffect(() => {
    const dialog = workItemDeleteDialogRef.current;
    if (!dialog) return;
    if (workDeleteOpen) {
      setWorkDeleteTier('close');
      setPhysicalDeleteConfirmed(false);
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
      dialog.returnValue = '';
    }
  }, [workDeleteOpen]);

  const confirmOpen = confirmRequest !== null && !boundaryOpen && !workDeleteOpen;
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
      if (element.getAttribute('aria-expanded') === 'true') {
        setTip(null);
        return;
      }
      if (event.type === 'focusin' && typeof element.matches === 'function') {
        try {
          if (!element.matches(':focus-visible')) return;
        } catch { /* fallback for environments without :focus-visible */ }
      }
      const text = (element.getAttribute('data-tooltip') ?? element.getAttribute('aria-label') ?? '').trim();
      if (!text) {
        setTip(null);
        return;
      }
      const rect = element.getBoundingClientRect();
      let estimatedWidth = 18;
      for (const ch of text) {
        estimatedWidth += ch.charCodeAt(0) > 255 ? 11.5 : 6.5;
      }
      const maxHalfWidth = Math.max(8, window.innerWidth / 2 - 8);
      const halfWidth = Math.min(maxHalfWidth, Math.ceil(estimatedWidth / 2));
      const minLeft = halfWidth + 8;
      const maxLeft = Math.max(minLeft, window.innerWidth - halfWidth - 8);
      const left = Math.max(minLeft, Math.min(maxLeft, rect.left + rect.width / 2));
      const top = rect.bottom + 36 > window.innerHeight
        ? Math.max(8, rect.top - 34)
        : rect.bottom + 6;
      setTip({ text, left, top });
    };
    const hide = (event: Event) => {
      const element = event.target instanceof Element ? event.target.closest('[data-tooltip]') : null;
      if (element === null) return;
      const related = 'relatedTarget' in event ? (event as MouseEvent | FocusEvent).relatedTarget : null;
      if (related instanceof Node && element.contains(related)) return;
      setTip(null);
    };
    const clear = () => setTip(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTip(null);
    };
    target.addEventListener('focusin', show);
    target.addEventListener('focusout', hide);
    target.addEventListener('pointerover', show);
    target.addEventListener('pointerout', hide);
    target.addEventListener('pointerdown', clear, true);
    target.addEventListener('click', clear, true);
    target.addEventListener('scroll', clear, true);
    window.addEventListener('scroll', clear, true);
    window.addEventListener('wheel', clear, { passive: true });
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      target.removeEventListener('focusin', show);
      target.removeEventListener('focusout', hide);
      target.removeEventListener('pointerover', show);
      target.removeEventListener('pointerout', hide);
      target.removeEventListener('pointerdown', clear, true);
      target.removeEventListener('click', clear, true);
      target.removeEventListener('scroll', clear, true);
      window.removeEventListener('scroll', clear, true);
      window.removeEventListener('wheel', clear);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  const boundaryContent = deleteBoundaryConfirm === null
    ? null
    : formatBoundaryDeleteDialogContent(deleteBoundaryConfirm);

  return (
    <div ref={hostRef} className="wb-feedback">
      <p className="wb-sr-only">{isEn ? 'Canvas notifications' : '画布通知播报'}</p>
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
        className={`wb-toasts${toasts.length === 0 ? ' is-empty' : ''}${toastsSuppressed ? ' is-suppressed' : ''}`}
        popover="manual"
        role="region"
        aria-label={isEn ? 'Canvas action notifications' : '画布操作通知'}
        aria-hidden={toastsSuppressed ? true : undefined}
        data-wb-toasts-anchor="bottom-left"
        data-wb-toasts-suppressed={toastsSuppressed ? 'true' : 'false'}
      >
        {toastsSuppressed ? null : toasts.map((toast) => (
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
        ref={workItemDeleteDialogRef}
        className="wb-confirm wb-confirm--work-delete"
        aria-labelledby={workItemDeleteTitleId}
        data-confirm-dialog=""
        data-work-item-delete-dialog=""
        onKeyDown={(event) => event.stopPropagation()}
        onCancel={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!workItemDeleteConfirm?.busy) cancelWorkItemDeleteBoundary();
        }}
      >
        {workItemDeleteConfirm ? (
          <>
            <h1 id={workItemDeleteTitleId} className="wb-confirm-title">
              删除工作项投影节点（{workItemDeleteConfirm.items.length} 项）
            </h1>
            <p className="wb-confirm-summary">
              所选节点对应本地 <code>.phytory/</code> 真源 Markdown 文件。请选择处理边界：
            </p>

            <div className="wb-delete-tiers" role="radiogroup" aria-label="选择工作项删除边界">
              <label className={`wb-delete-tier${workDeleteTier === 'close' ? ' is-selected' : ''}`}>
                <input
                  type="radio"
                  name="work-delete-tier"
                  value="close"
                  checked={workDeleteTier === 'close'}
                  data-work-delete-tier="close"
                  disabled={workItemDeleteConfirm.busy}
                  onChange={() => {
                    setWorkDeleteTier('close');
                    setPhysicalDeleteConfirmed(false);
                  }}
                />
                <span>
                  <strong>关闭或取消该工作项（默认 · 保留磁盘真源历史）</strong>
                  <small>
                    将状态写回为关闭/取消（
                    {workItemDeleteConfirm.items.map((item) => `${item.workItemId} → ${item.closeState}`).join('，')}
                    ），保留磁盘 <code>.md</code> 历史文件并移出活跃画布。
                  </small>
                </span>
              </label>

              <label className={`wb-delete-tier${workDeleteTier === 'hide' ? ' is-selected' : ''}`}>
                <input
                  type="radio"
                  name="work-delete-tier"
                  value="hide"
                  checked={workDeleteTier === 'hide'}
                  data-work-delete-tier="hide"
                  disabled={workItemDeleteConfirm.busy}
                  onChange={() => {
                    setWorkDeleteTier('hide');
                    setPhysicalDeleteConfirmed(false);
                  }}
                />
                <span>
                  <strong>仅从当前画布隐藏此视图</strong>
                  <small>不改动任何磁盘文件与状态，仅在当前画布工程中隐藏，可随时从顶栏恢复显示。</small>
                </span>
              </label>

              <label className={`wb-delete-tier wb-delete-tier--danger${workDeleteTier === 'physical' ? ' is-selected' : ''}`}>
                <input
                  type="radio"
                  name="work-delete-tier"
                  value="physical"
                  checked={workDeleteTier === 'physical'}
                  data-work-delete-tier="physical"
                  disabled={workItemDeleteConfirm.busy}
                  onChange={() => setWorkDeleteTier('physical')}
                />
                <span>
                  <strong>物理删除磁盘 .md 文件（不可恢复）</strong>
                  <small>永久删除本地工作区中的 Markdown 真源文件，请先核对下方受影响文件与依赖边清单。</small>
                </span>
              </label>
            </div>

            {workDeleteTier === 'physical' ? (
              <div className="wb-delete-danger-box" data-work-delete-danger-box="">
                <div className="wb-delete-danger-heading">将被永久删除的磁盘文件：</div>
                <ul className="wb-confirm-impact-list" data-delete-files-list="">
                  {workItemDeleteConfirm.items.map((item) => (
                    <li key={item.workItemId}>
                      <code>{item.relativePath}</code>（{item.workItemId} · {item.title}）
                    </li>
                  ))}
                </ul>

                <div className="wb-delete-danger-heading">受影响的依赖边清单：</div>
                {workItemDeleteConfirm.affectedDependencies.length > 0 ? (
                  <ul className="wb-confirm-impact-list" data-delete-affected-deps="">
                    {workItemDeleteConfirm.affectedDependencies.map((dep) => (
                      <li key={dep.edgeId}>
                        {dep.direction === 'downstream' ? '阻塞下游：' : '依赖上游：'}
                        {dep.fromId}（{dep.fromTitle}） → {dep.toId}（{dep.toTitle}）
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="wb-delete-no-deps" data-delete-affected-deps="">当前没有受影响的依赖边。</p>
                )}

                <label className="wb-delete-physical-check">
                  <input
                    type="checkbox"
                    checked={physicalDeleteConfirmed}
                    data-delete-physical-checkbox=""
                    disabled={workItemDeleteConfirm.busy}
                    onChange={(event) => setPhysicalDeleteConfirmed(event.target.checked)}
                  />
                  <span>我已核对受影响的依赖边清单，确认永久物理删除磁盘 .md 文件</span>
                </label>
              </div>
            ) : null}

            <div className="wb-confirm-actions">
              <button
                type="button"
                className="wb-toolbar-btn"
                disabled={workItemDeleteConfirm.busy}
                data-work-delete-cancel=""
                onClick={cancelWorkItemDeleteBoundary}
              >
                取消
              </button>
              <button
                type="button"
                className={`wb-toolbar-btn ${workDeleteTier === 'physical' ? 'wb-toolbar-btn--danger' : 'wb-toolbar-btn--primary'}`}
                disabled={workItemDeleteConfirm.busy || (workDeleteTier === 'physical' && !physicalDeleteConfirmed)}
                data-work-delete-confirm=""
                onClick={() => {
                  void confirmWorkItemDeleteBoundary(workDeleteTier, physicalDeleteConfirmed);
                }}
              >
                {workItemDeleteConfirm.busy
                  ? '处理中…'
                  : workDeleteTier === 'close'
                    ? '关闭工作项并保留 .md'
                    : workDeleteTier === 'hide'
                      ? '仅隐藏视图'
                      : '永久删除磁盘 .md'}
              </button>
            </div>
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
