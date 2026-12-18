import { useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { getWorkspaceDialogCopy } from '../lib/canvas-specialty-i18n.ts';
import { usePhytoryInitConfirmStore } from '../lib/phytory-init-gate.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import { useWorkbench } from '../store.ts';

const subscribePhytoryInitConfirm = (listener: () => void) => usePhytoryInitConfirmStore.subscribe(listener);
const getPhytoryInitConfirmPending = () => usePhytoryInitConfirmStore.getState().pending;

/**
 * Lightweight native `<dialog>.showModal()` confirmation for initializing `.phytory/`
 * on an adopted external local directory prior to an explicit persistence action
 * (ADR-0038 Clause 4, Ticket #297).
 */
export function PhytoryInitConfirmDialog({ locale: propLocale }: { locale?: WorkbenchLocale }) {
  const storeLocale = useWorkbench((state) => state.locale);
  const locale = propLocale ?? storeLocale;
  const copy = getWorkspaceDialogCopy(locale).phytoryConfirm;
  const pending = useSyncExternalStore(
    subscribePhytoryInitConfirm,
    getPhytoryInitConfirmPending,
    getPhytoryInitConfirmPending,
  );
  const confirmPending = usePhytoryInitConfirmStore.getState().confirmPending;
  const cancelPending = usePhytoryInitConfirmStore.getState().cancelPending;

  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const open = pending !== null;
  const busy = pending?.busy === true;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
      dialog.returnValue = '';
    }
  }, [open]);

  const handleCancel = () => {
    if (busy) return;
    cancelPending();
  };

  return (
    <dialog
      ref={dialogRef}
      className="wb-confirm wb-phytory-init-confirm-dialog"
      aria-labelledby={titleId}
      data-phytory-init-confirm-dialog=""
      data-phytory-init-action={pending?.action ?? undefined}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        handleCancel();
      }}
      onClose={(event) => {
        event.currentTarget.returnValue = '';
        if (!busy && usePhytoryInitConfirmStore.getState().pending !== null) {
          handleCancel();
        }
      }}
    >
      {pending ? (
        <>
          <h1 id={titleId} className="wb-confirm-title">
            {copy.title}
          </h1>
          <p className="wb-confirm-summary">{pending.reason}</p>
          <div className="wb-work-init-preview" data-phytory-init-target-path="">
            <span>{copy.targetDirLabel}</span>
            <code>{pending.workspacePath}</code>
          </div>
          <p className="wb-work-init-note">
            {copy.detailBefore}
            <code>.phytory/</code>
            {copy.detailBetween}
            <code>.phytory/.gitignore</code>
            {copy.detailAfter}
          </p>
          {pending.error ? (
            <p className="wb-work-init-error" role="alert" data-phytory-init-error="">
              {pending.error}
            </p>
          ) : null}
          <div className="wb-confirm-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={busy}
              data-phytory-init-cancel=""
              onClick={handleCancel}
            >
              {copy.cancelBtn}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              disabled={busy}
              data-phytory-init-confirm=""
              onClick={() => { void confirmPending(); }}
            >
              {busy ? copy.busyBtn : copy.confirmBtn}
            </button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}
