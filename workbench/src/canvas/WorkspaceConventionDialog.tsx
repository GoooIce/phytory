import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { resolvePortalContainer } from '../lib/popover-menu.ts';
import { readWorkspaceConvention, saveWorkspaceConvention } from '../lib/workspace-conventions.ts';
import {
  clearConventionDraft,
  readConventionDraft,
  writeConventionDraft,
} from '../lib/workspace-conventions.ts';
import { getWorkspaceDialogCopy } from '../lib/canvas-specialty-i18n.ts';
import { canWriteGraph, useWorkbench } from '../store.ts';
import { getDefaultHostEnvironmentPort } from '../lib/host-environment-port.ts';

export interface WorkspaceConventionDialogProps {
  open: boolean;
  workspaceId: string;
  workspaceTitle: string;
  projectId?: string | null;
  readOnly?: boolean;
  portalTarget?: ShadowRoot | HTMLElement | null;
  anchorRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  onSaved?: (version: number) => void;
}

function safeReadDraft(scope: string, workspaceId: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return readConventionDraft(localStorage, scope, workspaceId);
  } catch {
    return null;
  }
}

function safeWriteDraft(scope: string, workspaceId: string, text: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    writeConventionDraft(localStorage, scope, workspaceId, text);
    return true;
  } catch {
    return false;
  }
}

function safeClearDraft(scope: string, workspaceId: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    clearConventionDraft(localStorage, scope, workspaceId);
  } catch {
    /* ignore storage errors */
  }
}

export function WorkspaceConventionDialog({
  open,
  workspaceId,
  workspaceTitle,
  projectId,
  readOnly = false,
  portalTarget,
  anchorRef,
  onClose,
  onSaved,
}: WorkspaceConventionDialogProps) {
  const locale = useWorkbench((state) => state.locale);
  const copy = getWorkspaceDialogCopy(locale).convention;
  const canvasBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const blocked = Boolean(readOnly || canvasBlocked);
  const draftScope = projectId && projectId.trim() ? projectId : 'global';
  const displayTitle = workspaceTitle.trim() || workspaceId;
  const titleId = useId();
  const descId = useId();

  const [text, setText] = useState('');
  const [version, setVersion] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadedFor, setLoadedFor] = useState<{ scope: string; workspaceId: string } | null>(null);
  const generationRef = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [resolvedTarget, setResolvedTarget] = useState<ShadowRoot | HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!open || portalTarget || !anchorRef?.current) return;
    const container = resolvePortalContainer(anchorRef.current);
    if (container) setResolvedTarget(container);
  }, [open, portalTarget, anchorRef]);

  const ready = open
    && Boolean(workspaceId)
    && loadedFor?.scope === draftScope
    && loadedFor.workspaceId === workspaceId;

  useEffect(() => {
    generationRef.current += 1;
    setLoadedFor(null);
    setText('');
    setVersion(null);
    setError('');
    setBusy(false);

    if (!open || !workspaceId) return;
    let cancelled = false;
    void readWorkspaceConvention(workspaceId)
      .then((value) => {
        if (cancelled) return;
        const draft = safeReadDraft(draftScope, workspaceId);
        setText(draft ?? value?.text ?? '');
        setVersion(value?.version ?? null);
        setLoadedFor({ scope: draftScope, workspaceId });
        setError('');
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setError(caught instanceof Error ? caught.message : String(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [open, workspaceId, draftScope]);

  useEffect(() => {
    if (!open || !ready) return;
    const frame = requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, ready]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      if (!busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, busy, onClose]);

  const save = useCallback(async () => {
    const live = useWorkbench.getState();
    if (blocked || !canWriteGraph(live, 'graph-edit').ok || !ready || busy || !workspaceId) return;
    const currentGeneration = generationRef.current;
    setBusy(true);
    try {
      const result = await saveWorkspaceConvention(workspaceId, text);
      if (currentGeneration !== generationRef.current) return;
      safeClearDraft(draftScope, workspaceId);
      setVersion(result.version);
      setError('');
      getDefaultHostEnvironmentPort().events.emitWorkspaceConventionSaved({
        workspaceId,
        version: result.version,
        source: 'dialog',
      });
      onSaved?.(result.version);
    } catch (caught: unknown) {
      if (currentGeneration === generationRef.current) {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    } finally {
      if (currentGeneration === generationRef.current) {
        setBusy(false);
      }
    }
  }, [blocked, ready, busy, workspaceId, text, draftScope, onSaved]);

  if (!open || !workspaceId) return null;
  const target = portalTarget ?? resolvedTarget ?? (typeof document !== 'undefined' ? document.body : null);
  if (!target) return null;

  return createPortal(
    <div
      className="wb-convention-backdrop nodrag nopan nowheel"
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget && !busy) {
          onClose();
        }
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
      }}
    >
      <div
        className="wb-convention-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        data-workspace-convention-dialog=""
        data-workspace-convention-id={workspaceId}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="wb-convention-dialog-head">
          <div className="wb-convention-dialog-title-group">
            <h2 id={titleId} className="wb-convention-dialog-title">
              {copy.title(displayTitle)}
            </h2>
            <p id={descId} className="wb-convention-dialog-scope">
              {copy.scopeDesc}
            </p>
          </div>
          <button
            type="button"
            className="wb-toolbar-btn wb-convention-dialog-close"
            data-workspace-convention-close=""
            disabled={busy}
            onClick={onClose}
          >
            {copy.closeBtn}
          </button>
        </header>

        <div className="wb-convention-dialog-body">
          <label className="wb-convention-dialog-label">
            <span>{copy.fieldLabel}</span>
            <textarea
              ref={textareaRef}
              className="wb-convention-dialog-textarea"
              aria-label={copy.textareaAriaLabel}
              data-workspace-convention-textarea=""
              placeholder={copy.placeholder}
              rows={7}
              value={text}
              readOnly={blocked}
              disabled={!ready || busy || blocked}
              onChange={(event) => {
                if (blocked) return;
                const next = event.currentTarget.value;
                setText(next);
                if (safeWriteDraft(draftScope, workspaceId, next)) {
                  setError('');
                } else {
                  setError(copy.draftSaveError);
                }
              }}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter'
                  && !event.shiftKey
                  && !event.nativeEvent.isComposing
                  && event.nativeEvent.keyCode !== 229
                ) {
                  event.preventDefault();
                  void save();
                }
              }}
            />
          </label>
          {error ? (
            <p role="alert" className="wb-convention-dialog-error">
              {error}
            </p>
          ) : null}
        </div>

        <footer className="wb-convention-dialog-foot">
          <span className="wb-convention-dialog-status" role="status" data-workspace-convention-status="">
            {version ? copy.statusSaved(version) : copy.statusUnsaved}
          </span>
          <div className="wb-convention-dialog-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={busy}
              onClick={onClose}
            >
              {copy.cancelBtn}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-workspace-convention-save=""
              disabled={!ready || busy || blocked}
              onClick={() => { void save(); }}
            >
              {busy ? copy.savingBtn : copy.saveBtn}
            </button>
          </div>
        </footer>
      </div>
    </div>,
    target,
  );
}
