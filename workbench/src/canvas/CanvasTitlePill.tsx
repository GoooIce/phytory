import { useEffect, useRef, useState } from 'react';
import { canWriteGraph, useWorkbench } from '../store.ts';
import { Icon } from './icons.tsx';

export function CanvasTitlePill({ currentTitle }: { currentTitle: string }) {
  const projectId = useWorkbench((state) => state.projectId);
  const projectName = useWorkbench((state) => state.projectName);
  const projectTitleSource = useWorkbench((state) => state.projectTitleSource);
  const source = useWorkbench((state) => state.source);
  const readOnly = useWorkbench((state) => state.readOnly);
  const projectRecovery = useWorkbench((state) => state.projectRecovery);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const locale = useWorkbench((state) => state.locale);
  const renameCanvas = useWorkbench((state) => state.renameCanvas);
  const regenerateCanvasTitle = useWorkbench((state) => state.regenerateCanvasTitle);
  const notify = useWorkbench((state) => state.notify);

  const editable = canWriteGraph(
    { source, projectId, readOnly, switchingProject, projectRecovery },
    'graph-edit',
    { requireProject: true },
  ).ok;

  const isEn = locale === 'en';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(currentTitle);
  const [inputError, setInputError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [regenerating, setRegenerating] = useState(false);

  const titleBtnRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);
  const commitGuardRef = useRef(false);

  useEffect(() => {
    setEditing(false);
    setInputError(null);
  }, [projectId, editable]);

  useEffect(() => {
    if (!editing) {
      setDraft(currentTitle);
    }
  }, [currentTitle, editing]);

  useEffect(() => {
    if (!editing) return;
    commitGuardRef.current = false;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [editing]);

  if (!editable || projectId === null) {
    return (
      <span
        className="wb-canvas-title-pill"
        data-workbench-canvas-title=""
        data-canvas-title-editable="false"
        data-tooltip={currentTitle}
      >
        {currentTitle}
      </span>
    );
  }

  const startEdit = () => {
    setInputError(null);
    setDraft(projectName ?? currentTitle);
    setEditing(true);
  };

  const cancelEdit = () => {
    commitGuardRef.current = true;
    setEditing(false);
    setInputError(null);
    setDraft(projectName ?? currentTitle);
    requestAnimationFrame(() => {
      titleBtnRef.current?.focus({ preventScroll: true });
    });
  };

  const commitEdit = async (trigger: 'enter' | 'blur') => {
    if (commitGuardRef.current || saving) return;
    const trimmed = draft.trim();
    if (trimmed === '') {
      const msg = isEn ? 'Canvas title cannot be empty' : '画布名称不能为空';
      if (trigger === 'enter') {
        setInputError(msg);
        requestAnimationFrame(() => inputRef.current?.focus());
        return;
      }
      commitGuardRef.current = true;
      setEditing(false);
      setInputError(null);
      setDraft(projectName ?? currentTitle);
      notify('error', isEn ? 'Canvas title cannot be empty; previous title restored' : '画布名称不能为空，已恢复原名称');
      return;
    }

    const original = (projectName ?? currentTitle).trim();
    if (trimmed === original) {
      commitGuardRef.current = true;
      setEditing(false);
      setInputError(null);
      return;
    }

    commitGuardRef.current = true;
    setSaving(true);
    setInputError(null);
    try {
      const ok = await renameCanvas(projectId, trimmed, { source: 'user', locked: true });
      if (ok) {
        setEditing(false);
      } else {
        commitGuardRef.current = false;
        setInputError(isEn ? 'Failed to rename canvas' : '画布重命名失败，请重试');
      }
    } finally {
      setSaving(false);
    }
  };

  const regenerateLabel = regenerating
    ? (isEn ? 'Regenerating title…' : '正在重新生成标题…')
    : (isEn ? 'Regenerate title' : '重新生成标题');

  return (
    <div className="wb-canvas-title-wrap nodrag nopan">
      {editing ? (
        <div className="wb-canvas-title-editor">
          <input
            ref={inputRef}
            type="text"
            className={`wb-canvas-title-input${inputError ? ' is-invalid' : ''}`}
            data-workbench-canvas-title=""
            data-canvas-title-input=""
            aria-label={isEn ? 'Rename canvas' : '重命名画布'}
            aria-invalid={Boolean(inputError)}
            aria-describedby={inputError ? 'wb-canvas-title-error' : undefined}
            value={draft}
            disabled={saving}
            onChange={(event) => {
              setDraft(event.currentTarget.value);
              if (inputError) setInputError(null);
            }}
            onCompositionStart={() => { composingRef.current = true; }}
            onCompositionEnd={() => { composingRef.current = false; }}
            onBlur={() => { void commitEdit('blur'); }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || composingRef.current || event.nativeEvent.keyCode === 229) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                void commitEdit('enter');
              } else if (event.key === 'Escape') {
                event.preventDefault();
                cancelEdit();
              }
            }}
          />
          {inputError ? (
            <span
              id="wb-canvas-title-error"
              role="alert"
              className="wb-canvas-title-error"
              data-canvas-title-error=""
            >
              {inputError}
            </span>
          ) : null}
        </div>
      ) : (
        <div
          className="wb-canvas-title-pill is-editable"
          data-workbench-canvas-title=""
          data-canvas-title-editable="true"
          data-canvas-title-source={projectTitleSource ?? ''}
        >
          <button
            ref={titleBtnRef}
            type="button"
            className="wb-canvas-title-btn"
            data-canvas-title-edit-trigger=""
            data-tooltip={isEn ? `${currentTitle} (click to rename)` : `${currentTitle}（点击重命名）`}
            aria-label={isEn ? `Canvas title: ${currentTitle}. Click to rename` : `画布标题：${currentTitle}，点击原地重命名`}
            onClick={startEdit}
          >
            <span className="wb-canvas-title-text">{currentTitle}</span>
          </button>
          <button
            type="button"
            className="wb-canvas-title-regen-btn"
            data-canvas-title-action="regenerate"
            disabled={regenerating}
            aria-label={regenerateLabel}
            data-tooltip={regenerateLabel}
            onClick={(event) => {
              event.stopPropagation();
              setRegenerating(true);
              void regenerateCanvasTitle(projectId).finally(() => {
                setRegenerating(false);
              });
            }}
          >
            <Icon name="refresh" size={12} />
          </button>
        </div>
      )}
    </div>
  );
}
