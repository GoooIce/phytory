import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { resolvePortalContainer } from '../lib/popover-menu.ts';
import { readWorkspaceConvention, saveWorkspaceConvention } from '../lib/workspace-conventions.ts';
import {
  clearConventionDraft,
  readConventionDraft,
  writeConventionDraft,
} from '../lib/workspace-conventions.ts';
import { useWorkbench } from '../store.ts';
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
  const canvasBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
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
    if (blocked || live.readOnly || live.presentation || live.switchingProject || !ready || busy || !workspaceId) return;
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
              工作区「{displayTitle}」共享约定
            </h2>
            <p id={descId} className="wb-convention-dialog-scope">
              跨画布共享 · 提交对话时快照注入，与科研存证隔离
            </p>
          </div>
          <button
            type="button"
            className="wb-toolbar-btn wb-convention-dialog-close"
            data-workspace-convention-close=""
            disabled={busy}
            onClick={onClose}
          >
            关闭
          </button>
        </header>

        <div className="wb-convention-dialog-body">
          <label className="wb-convention-dialog-label">
            <span>研究口径与输出规范</span>
            <textarea
              ref={textareaRef}
              className="wb-convention-dialog-textarea"
              aria-label="工作区共享约定内容"
              data-workspace-convention-textarea=""
              placeholder="记录该工作区跨画布共享的数据口径、术语约定与输出要求…（Enter 保存，Shift+Enter 换行）"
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
                  setError('草稿无法保存在本浏览器，请先保存约定再离开');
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
            {version ? `已保存 · 第 ${version} 版` : '尚未保存约定'}
          </span>
          <div className="wb-convention-dialog-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={busy}
              onClick={onClose}
            >
              取消
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-workspace-convention-save=""
              disabled={!ready || busy || blocked}
              onClick={() => { void save(); }}
            >
              {busy ? '保存中…' : '保存约定'}
            </button>
          </div>
        </footer>
      </div>
    </div>,
    target,
  );
}
