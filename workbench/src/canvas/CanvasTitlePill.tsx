import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  computePopoverPosition,
  focusPopoverItemOnOpen,
  handlePopoverMenuKeyDown,
  handlePopoverOutsidePointerDown,
  isPopoverImeComposing,
  resolvePortalContainer,
  restorePopoverTriggerFocus,
  type PopoverCoords,
} from '../lib/popover-menu.ts';
import { canWriteGraph, useWorkbench } from '../store.ts';
import { Icon } from './icons.tsx';

const MENU_WIDTH = 228;
const MENU_ESTIMATED_HEIGHT = 160;

export function CanvasTitlePill({ currentTitle }: { currentTitle: string }) {
  const projectId = useWorkbench((state) => state.projectId);
  const projectName = useWorkbench((state) => state.projectName);
  const projectTitleSource = useWorkbench((state) => state.projectTitleSource);
  const projectTitleLocked = useWorkbench((state) => state.projectTitleLocked);
  const source = useWorkbench((state) => state.source);
  const readOnly = useWorkbench((state) => state.readOnly);
  const tutorialActive = useWorkbench((state) => state.tutorialActive);
  const recordPresentation = useWorkbench((state) => state.recordPresentation);
  const projectRecovery = useWorkbench((state) => state.projectRecovery);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const locale = useWorkbench((state) => state.locale);
  const renameCanvas = useWorkbench((state) => state.renameCanvas);
  const unlockCanvasTitle = useWorkbench((state) => state.unlockCanvasTitle);
  const regenerateCanvasTitle = useWorkbench((state) => state.regenerateCanvasTitle);
  const notify = useWorkbench((state) => state.notify);

  const editable = canWriteGraph(
    { source, projectId, readOnly, recordPresentation, switchingProject, projectRecovery, tutorialActive },
    'graph-edit',
    { requireProject: true },
  ).ok;

  const isEn = locale === 'en';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(currentTitle);
  const [inputError, setInputError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<PopoverCoords | null>(null);
  const [portalTarget, setPortalTarget] = useState<ShadowRoot | HTMLElement | null>(null);

  const wrapRef = useRef<HTMLDivElement>(null);
  const titleBtnRef = useRef<HTMLButtonElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const composingRef = useRef(false);
  const commitGuardRef = useRef(false);

  useLayoutEffect(() => {
    const resolved = resolvePortalContainer(wrapRef.current);
    if (resolved) setPortalTarget(resolved);
  }, [editable, projectId]);

  useEffect(() => {
    setEditing(false);
    setMenuOpen(false);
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

  useEffect(() => {
    if (!menuOpen) return undefined;
    const rafId = requestAnimationFrame(() => {
      focusPopoverItemOnOpen(menuRef.current);
    });
    const onPointerDown = (event: MouseEvent) => {
      handlePopoverOutsidePointerDown(event, {
        panel: menuRef.current,
        trigger: menuTriggerRef.current,
        onClose: () => setMenuOpen(false),
      });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      handlePopoverMenuKeyDown(event, {
        container: menuRef.current,
        trigger: menuTriggerRef.current,
        onClose: () => setMenuOpen(false),
      });
    };
    const onResize = () => {
      const rect = wrapRef.current?.getBoundingClientRect();
      if (rect) {
        setMenuAnchor(computePopoverPosition(
          rect,
          { width: window.innerWidth, height: window.innerHeight },
          { panelWidth: MENU_WIDTH, estimatedHeight: MENU_ESTIMATED_HEIGHT, align: 'start', flipMode: 'bottom' },
        ));
      }
    };
    document.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [menuOpen]);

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
    setMenuOpen(false);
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

  const computeAnchorFromRect = (rect: DOMRect): PopoverCoords => computePopoverPosition(
    rect,
    { width: window.innerWidth, height: window.innerHeight },
    { panelWidth: MENU_WIDTH, estimatedHeight: MENU_ESTIMATED_HEIGHT, align: 'start', flipMode: 'bottom' },
  );

  const closeMenuAndFocusTrigger = () => {
    setMenuOpen(false);
    requestAnimationFrame(() => {
      restorePopoverTriggerFocus(menuTriggerRef.current ?? titleBtnRef.current);
    });
  };

  const openMenuAtTrigger = () => {
    if (menuOpen) {
      setMenuOpen(false);
      restorePopoverTriggerFocus(menuTriggerRef.current);
      return;
    }
    const resolved = resolvePortalContainer(wrapRef.current);
    if (resolved) setPortalTarget(resolved);
    const rect = wrapRef.current?.getBoundingClientRect();
    if (rect) setMenuAnchor(computeAnchorFromRect(rect));
    setMenuOpen(true);
  };

  const openMenuAtContext = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const resolved = resolvePortalContainer(wrapRef.current);
    if (resolved) setPortalTarget(resolved);
    setMenuAnchor(computePopoverPosition(
      { left: event.clientX, right: event.clientX, top: event.clientY, bottom: event.clientY },
      { width: window.innerWidth, height: window.innerHeight },
      { panelWidth: MENU_WIDTH, estimatedHeight: 180, align: 'start', gap: 4, flipMode: 'top' },
    ));
    setMenuOpen(true);
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    handlePopoverMenuKeyDown(event, {
      container: menuRef.current,
      trigger: menuTriggerRef.current,
      onClose: () => setMenuOpen(false),
    });
  };

  const statusText = projectTitleLocked
    ? (isEn ? 'Title locked (manual)' : '标题已锁定 · 手动命名')
    : projectTitleSource === 'auto'
      ? (isEn ? 'Auto-titling active (auto)' : '自动命名已启用 · 已自动生成')
      : (isEn ? 'Auto-titling active' : '自动命名已启用');

  return (
    <div ref={wrapRef} className="wb-canvas-title-wrap nodrag nopan">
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
          className={`wb-canvas-title-pill is-editable${projectTitleLocked ? ' is-locked' : ''}${menuOpen ? ' is-menu-open' : ''}`}
          data-workbench-canvas-title=""
          data-canvas-title-editable="true"
          data-canvas-title-locked={projectTitleLocked ? 'true' : 'false'}
          data-canvas-title-source={projectTitleSource ?? ''}
          onContextMenu={openMenuAtContext}
        >
          <button
            ref={titleBtnRef}
            type="button"
            className="wb-canvas-title-btn"
            data-canvas-title-edit-trigger=""
            data-tooltip={menuOpen
              ? undefined
              : (projectTitleLocked
                ? (isEn ? `${currentTitle} (locked · click to rename)` : `${currentTitle}（已锁定 · 点击重命名）`)
                : (isEn ? `${currentTitle} (click to rename)` : `${currentTitle}（点击重命名）`))}
            aria-label={isEn ? `Canvas title: ${currentTitle}. Click to rename` : `画布标题：${currentTitle}，点击原地重命名`}
            onClick={startEdit}
            onDoubleClick={startEdit}
          >
            <span className="wb-canvas-title-text">{currentTitle}</span>
            {projectTitleLocked ? (
              <span
                className="wb-canvas-title-lock"
                data-canvas-title-lock-indicator=""
                aria-label={isEn ? 'Title locked' : '标题已锁定'}
              >
                <Icon name="lock" size={11} />
              </span>
            ) : null}
          </button>
          <button
            ref={menuTriggerRef}
            type="button"
            className="wb-canvas-title-menu-trigger"
            data-canvas-title-menu-trigger=""
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={isEn ? 'Canvas title menu' : '画布标题菜单'}
            data-tooltip={menuOpen ? undefined : (isEn ? 'Canvas title options' : '画布标题选项')}
            onClick={(event) => {
              event.stopPropagation();
              openMenuAtTrigger();
            }}
            onKeyDown={(event) => {
              if (isPopoverImeComposing(event)) return;
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                if (!menuOpen) openMenuAtTrigger();
                else focusPopoverItemOnOpen(menuRef.current);
              }
            }}
          >
            <Icon name="chevron-down" size={12} />
          </button>
        </div>
      )}

      {menuOpen && menuAnchor && portalTarget ? createPortal(
        <div
          ref={menuRef}
          className="wb-menu wb-canvas-title-menu nodrag nopan"
          role="menu"
          aria-label={isEn ? 'Canvas title menu' : '画布标题菜单'}
          data-canvas-title-menu=""
          style={{
            left: menuAnchor.left,
            ...(menuAnchor.top !== undefined ? { top: menuAnchor.top } : {}),
            ...(menuAnchor.bottom !== undefined ? { bottom: menuAnchor.bottom } : {}),
          }}
          onKeyDown={onMenuKeyDown}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="wb-canvas-title-menu-status" data-canvas-title-menu-status="">
            <Icon name={projectTitleLocked ? 'lock' : 'spark'} size={12} />
            <span>{statusText}</span>
          </div>
          <hr className="wb-menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="wb-menu-item"
            data-canvas-title-action="rename"
            onClick={() => startEdit()}
          >
            <Icon name="edit" />
            <span>{isEn ? 'Rename canvas' : '重命名画布'}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="wb-menu-item"
            data-canvas-title-action="regenerate"
            disabled={regenerating}
            onClick={() => {
              setRegenerating(true);
              void regenerateCanvasTitle(projectId).finally(() => {
                setRegenerating(false);
                closeMenuAndFocusTrigger();
              });
            }}
          >
            <Icon name="refresh" />
            <span>{regenerating ? (isEn ? 'Regenerating…' : '正在重新生成…') : (isEn ? 'Regenerate title' : '重新生成标题')}</span>
          </button>
          {projectTitleLocked ? (
            <button
              type="button"
              role="menuitem"
              className="wb-menu-item"
              data-canvas-title-action="unlock"
              onClick={() => {
                closeMenuAndFocusTrigger();
                void unlockCanvasTitle(projectId);
              }}
            >
              <Icon name="unlock" />
              <span>{isEn ? 'Unlock auto-titling' : '解锁自动命名'}</span>
            </button>
          ) : null}
        </div>,
        portalTarget,
      ) : null}
    </div>
  );
}
