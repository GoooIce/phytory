import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import {
  computePopoverPosition,
  resolvePopoverMenuKeyAction,
} from '../lib/popover-menu.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';

export interface StageActionLabels {
  cite: (options?: { cited?: boolean; selectedRowsCount?: number }) => string;
  focus: string;
  overview: string;
  more: string;
  moreAriaLabel: string;
  pin: (pinned: boolean) => string;
  saveView: (options?: { saving?: boolean; isSaved?: boolean; hasSavedBefore?: boolean }) => string;
  sendToCanvas: (sent: boolean) => string;
  viewOnCanvas: string;
  rollback: (busy?: boolean) => string;
  redo: string;
  viewSource: (showing: boolean) => string;
  presentation: (active: boolean) => string;
  exportBrief: string;
}

export function getStageActionLabels(locale: WorkbenchLocale): StageActionLabels {
  const isEn = locale === 'en';
  return {
    cite: ({ cited = false, selectedRowsCount = 0 } = {}) => {
      if (selectedRowsCount > 0) {
        return isEn ? `Cite in chat (${selectedRowsCount})` : `引用到对话（${selectedRowsCount} 行）`;
      }
      if (cited) {
        return isEn ? 'Cited' : '已引用';
      }
      return isEn ? 'Cite in chat' : '引用到对话';
    },
    focus: isEn ? 'Focus' : '聚焦展开',
    overview: isEn ? 'Overview' : '返回总览',
    more: isEn ? 'More ⋯' : '更多 ⋯',
    moreAriaLabel: isEn ? 'More actions' : '更多操作',
    pin: (pinned) => (pinned
      ? (isEn ? 'Unpin' : '取消置顶')
      : (isEn ? 'Pin to stage' : '置顶到探索舞台')),
    saveView: ({ saving = false, isSaved = false, hasSavedBefore = false } = {}) => {
      if (saving) return isEn ? 'Saving…' : '保存中…';
      if (isSaved) return isEn ? 'Saved View' : '已保存视图';
      if (hasSavedBefore) return isEn ? 'Update Workspace View' : '更新工作区视图';
      return isEn ? 'Save to Workspace Views' : '保存为工作区视图';
    },
    sendToCanvas: (sent) => (sent
      ? (isEn ? 'On Canvas · View' : '已在画布 · 查看')
      : (isEn ? 'Send to Canvas' : '发送到画布')),
    viewOnCanvas: isEn ? 'View on Canvas' : '在画布查看',
    rollback: (busy = false) => (busy
      ? (isEn ? 'Rolling back…' : '回退中…')
      : (isEn ? 'Rollback version' : '回退上一版')),
    redo: isEn ? 'Redo version' : '恢复下一版',
    viewSource: (showing) => (showing
      ? (isEn ? 'Hide Source' : '收起源码')
      : (isEn ? 'View Source' : '查看源码')),
    presentation: (active) => (active
      ? (isEn ? 'Exit Presentation' : '退出演示态')
      : (isEn ? 'Presentation Mode' : '进入演示态')),
    exportBrief: isEn ? 'Export Brief' : '导出受众摘要',
  };
}

function supportsNativeFocusGroup(): boolean {
  return typeof HTMLElement !== 'undefined' && 'focusGroup' in HTMLElement.prototype;
}

function supportsCommandInvoker(): boolean {
  return typeof HTMLButtonElement !== 'undefined' && 'commandForElement' in HTMLButtonElement.prototype;
}

function supportsNativePopover(el: HTMLElement | null): boolean {
  return Boolean(el && typeof el.showPopover === 'function' && typeof el.hidePopover === 'function');
}

function supportsAnchorPositioningWithToggleSource(): boolean {
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return false;
  if (!CSS.supports('position-area', 'block-end')) return false;
  return typeof ToggleEvent !== 'undefined' && 'source' in ToggleEvent.prototype;
}

function focusFirstEnabledMenuItem(container: HTMLElement | null): void {
  const first = container?.querySelector<HTMLButtonElement>(
    'button:not([disabled]):not([aria-disabled="true"])',
  );
  first?.focus({ preventScroll: true });
}

export function getStageOverflowItemRole(): 'menuitem' | undefined {
  return supportsNativeFocusGroup() ? undefined : 'menuitem';
}

export interface StageActionOverflowMenuProps {
  menuKey: string;
  locale: WorkbenchLocale;
  triggerClassName?: string;
  triggerDataProps?: Record<string, string | undefined>;
  children: ReactNode;
}

/**
 * Shared 3rd-slot ("更多 ⋯") overflow menu for Exploration Stage cards, focused views,
 * and micro-app artifact headers.
 *
 * Uses Top Layer native `popover="auto"` placed directly after its trigger button so
 * menus are never clipped by `overflow: hidden` card containers, with CSS Anchor
 * Positioning (`position-area`) + viewport-clamped fixed fallback (`computePopoverPosition`),
 * `focusgroup="menu nomemory"` + ARIA menu keyboard fallback, and light dismiss.
 */
export function StageActionOverflowMenu({
  menuKey,
  locale,
  triggerClassName = 'wb-report-foot-btn wb-report-foot-more',
  triggerDataProps,
  children,
}: StageActionOverflowMenuProps) {
  const reactId = useId();
  const triggerId = `${reactId}-trigger`;
  const menuId = `${reactId}-menu`;
  const labels = getStageActionLabels(locale);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const enterOnOpenRef = useRef(false);
  const [open, setOpen] = useState(false);

  const hasNativeFocusGroup = supportsNativeFocusGroup();

  const applyFallbackPosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    const popoverEl = popoverRef.current;
    if (!triggerEl || !popoverEl || typeof window === 'undefined') return;
    if (supportsAnchorPositioningWithToggleSource()) {
      popoverEl.style.left = '';
      popoverEl.style.top = '';
      return;
    }
    const rect = triggerEl.getBoundingClientRect();
    const measuredWidth = popoverEl.getBoundingClientRect().width || 196;
    const measuredHeight = popoverEl.getBoundingClientRect().height || 220;
    const coords = computePopoverPosition(
      rect,
      { width: window.innerWidth, height: window.innerHeight },
      {
        panelWidth: measuredWidth,
        estimatedHeight: measuredHeight,
        align: 'end',
        flipMode: 'top',
      },
    );
    popoverEl.style.left = `${coords.left}px`;
    if (coords.top !== undefined) {
      popoverEl.style.top = `${coords.top}px`;
    }
  }, []);

  const hidePopoverMenu = useCallback((restoreFocus = false) => {
    const popoverEl = popoverRef.current;
    if (supportsNativePopover(popoverEl)) {
      try {
        if (popoverEl?.matches(':popover-open')) {
          popoverEl.hidePopover();
        }
      } catch { /* ignore already-closed popover */ }
    } else {
      setOpen(false);
    }
    if (restoreFocus) {
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, []);

  const openPopoverMenu = useCallback((enterFirstItem: boolean) => {
    const popoverEl = popoverRef.current;
    const triggerEl = triggerRef.current;
    enterOnOpenRef.current = enterFirstItem;
    if (supportsNativePopover(popoverEl)) {
      try {
        const showWithSource = popoverEl as HTMLDivElement & {
          showPopover: (options?: { source?: HTMLElement }) => void;
        };
        if (triggerEl) {
          showWithSource.showPopover({ source: triggerEl });
        } else {
          popoverEl?.showPopover();
        }
      } catch {
        try {
          popoverEl?.showPopover();
        } catch { /* ignore */ }
      }
      return;
    }
    setOpen(true);
    applyFallbackPosition();
    if (enterFirstItem) {
      focusFirstEnabledMenuItem(menuRef.current);
    }
  }, [applyFallbackPosition]);

  const togglePopoverMenu = useCallback((enterFirstItem: boolean) => {
    const popoverEl = popoverRef.current;
    const currentlyOpen = supportsNativePopover(popoverEl)
      ? Boolean(popoverEl?.matches(':popover-open'))
      : open;
    if (currentlyOpen) {
      hidePopoverMenu(false);
    } else {
      openPopoverMenu(enterFirstItem);
    }
  }, [hidePopoverMenu, open, openPopoverMenu]);

  useEffect(() => {
    const popoverEl = popoverRef.current;
    if (!popoverEl) return undefined;
    const handleToggle = (event: Event) => {
      const toggleEvent = event as ToggleEvent;
      const nextOpen = toggleEvent.newState === 'open';
      setOpen(nextOpen);
      if (nextOpen) {
        applyFallbackPosition();
        if (enterOnOpenRef.current) {
          enterOnOpenRef.current = false;
          focusFirstEnabledMenuItem(menuRef.current);
        }
      } else {
        enterOnOpenRef.current = false;
      }
    };
    popoverEl.addEventListener('toggle', handleToggle);
    return () => {
      popoverEl.removeEventListener('toggle', handleToggle);
    };
  }, [applyFallbackPosition]);

  const handleTriggerClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    // Keyboard Enter/Space generates a click with detail === 0 -> enter first item.
    const isKeyboardActivation = event.detail === 0;
    if (supportsCommandInvoker() && supportsNativePopover(popoverRef.current)) {
      enterOnOpenRef.current = isKeyboardActivation;
      return;
    }
    togglePopoverMenu(isKeyboardActivation);
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      const popoverEl = popoverRef.current;
      const currentlyOpen = supportsNativePopover(popoverEl)
        ? Boolean(popoverEl?.matches(':popover-open'))
        : open;
      if (currentlyOpen) {
        focusFirstEnabledMenuItem(menuRef.current);
      } else {
        openPopoverMenu(true);
      }
    }
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      hidePopoverMenu(true);
      return;
    }
    if (event.key === 'Tab') {
      hidePopoverMenu(false);
      return;
    }
    if (hasNativeFocusGroup) return;
    const menuEl = menuRef.current;
    if (!menuEl) return;
    const items = Array.from(
      menuEl.querySelectorAll<HTMLButtonElement>('button:not([disabled]):not([aria-disabled="true"])'),
    );
    const root = menuEl.getRootNode?.();
    const active = root && 'activeElement' in root
      ? (root as Document | ShadowRoot).activeElement
      : (typeof document !== 'undefined' ? document.activeElement : null);
    const currentIdx = items.indexOf(active as HTMLButtonElement);
    const action = resolvePopoverMenuKeyAction(event.key, currentIdx, items.length, {
      isComposing: event.nativeEvent?.isComposing,
    });
    if (action.type === 'focus') {
      event.preventDefault();
      event.stopPropagation();
      items[action.index]?.focus({ preventScroll: true });
    }
  };

  const handleMenuClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    const target = event.target as HTMLElement | null;
    const itemBtn = target?.closest?.('button:not([disabled])');
    if (itemBtn && menuRef.current?.contains(itemBtn)) {
      hidePopoverMenu(event.detail === 0);
    }
  };

  const invokerProps = {
    commandfor: menuId,
    command: 'toggle-popover',
  } as Record<string, unknown>;

  const focusGroupProps = {
    focusgroup: 'menu nomemory',
  } as Record<string, unknown>;

  return (
    <span className="wb-stage-overflow-wrap">
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className={triggerClassName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={labels.moreAriaLabel}
        data-stage-primary-action="more"
        {...triggerDataProps}
        {...invokerProps}
        onClick={handleTriggerClick}
        onKeyDown={handleTriggerKeyDown}
      >
        {labels.more}
      </button>
      <div
        ref={popoverRef}
        id={menuId}
        popover="auto"
        className={`wb-stage-overflow-popover${open ? ' is-open' : ''}`}
      >
        <div
          ref={menuRef}
          className="wb-stage-overflow-menu"
          role={hasNativeFocusGroup ? undefined : 'menu'}
          aria-labelledby={triggerId}
          data-stage-overflow-menu={menuKey}
          {...focusGroupProps}
          onKeyDown={handleMenuKeyDown}
          onClick={handleMenuClick}
        >
          {children}
        </div>
      </div>
    </span>
  );
}
