import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../canvas/icons.tsx';
import type { WorkbenchLocale, WorkbenchTheme } from '../lib/settings.ts';

export interface WorkbenchThemeOption {
  readonly id: WorkbenchTheme;
  readonly titleZh: string;
  readonly titleEn: string;
  readonly descZh: string;
  readonly descEn: string;
}

export const WORKBENCH_THEME_OPTIONS: readonly WorkbenchThemeOption[] = [
  {
    id: 'archival-light',
    titleZh: '档案浅屏',
    titleEn: 'Archival Light',
    descZh: '暖白纸面 · 默认',
    descEn: 'Warm paper · Default',
  },
  {
    id: 'precision-dark',
    titleZh: '精密暗屏',
    titleEn: 'Precision Dark',
    descZh: '暗岩哑光 · 低眩光',
    descEn: 'Matte slate · Low glare',
  },
  {
    id: 'command-dark',
    titleZh: '指挥暗屏',
    titleEn: 'Command Dark',
    descZh: '深海蓝黑 · 高对比演示',
    descEn: 'Deep navy · High contrast',
  },
];

export interface PopoverRectLike {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export interface PopoverViewportLike {
  readonly width: number;
  readonly height: number;
}

export interface PopoverSizeLike {
  readonly width: number;
  readonly height: number;
}

export interface ThemePopoverPosition {
  readonly left: number;
  readonly top: number;
  readonly flippedUp: boolean;
}

export type ThemeMenuKeyAction =
  | { readonly type: 'focus'; readonly index: number }
  | { readonly type: 'close-focus-trigger' }
  | { readonly type: 'close-tab-out' }
  | { readonly type: 'none' };

const MENU_ESTIMATED_WIDTH = 248;
const MENU_ESTIMATED_HEIGHT = 184;
const VIEWPORT_PADDING = 12;
const TRIGGER_GAP = 6;

function resolvePortalContainer(node: Node | null | undefined): ShadowRoot | HTMLElement | null {
  if (!node) return null;
  const root = node.getRootNode();
  if (root instanceof ShadowRoot) return root;
  if (root instanceof Document) return root.body;
  return null;
}

/**
 * Compute viewport-clamped fixed coordinates for the theme popover menu.
 * Aligns right edge with trigger, clamps horizontally within viewport padding,
 * and flips above the trigger when insufficient space remains below.
 */
export function computeThemePopoverPosition(
  triggerRect: PopoverRectLike,
  viewport: PopoverViewportLike,
  menuSize: PopoverSizeLike = { width: MENU_ESTIMATED_WIDTH, height: MENU_ESTIMATED_HEIGHT },
): ThemePopoverPosition {
  const maxLeft = Math.max(VIEWPORT_PADDING, viewport.width - menuSize.width - VIEWPORT_PADDING);
  const preferredLeft = triggerRect.right - menuSize.width;
  const left = Math.max(VIEWPORT_PADDING, Math.min(preferredLeft, maxLeft));

  const belowTop = triggerRect.bottom + TRIGGER_GAP;
  const spaceBelow = viewport.height - belowTop - VIEWPORT_PADDING;
  const spaceAbove = triggerRect.top - TRIGGER_GAP - VIEWPORT_PADDING;
  const flippedUp = spaceBelow < menuSize.height && spaceAbove > spaceBelow;
  const top = flippedUp
    ? Math.max(VIEWPORT_PADDING, triggerRect.top - menuSize.height - TRIGGER_GAP)
    : Math.max(VIEWPORT_PADDING, Math.min(belowTop, Math.max(VIEWPORT_PADDING, viewport.height - menuSize.height - VIEWPORT_PADDING)));

  return { left, top, flippedUp };
}

/** Resolve keyboard navigation commands inside the 3-theme radio menu. */
export function resolveThemeMenuKeyAction(
  key: string,
  currentIndex: number,
  count: number,
): ThemeMenuKeyAction {
  if (key === 'Escape') return { type: 'close-focus-trigger' };
  if (key === 'Tab') return { type: 'close-tab-out' };
  if (count <= 0) return { type: 'none' };
  const safeIdx = currentIndex >= 0 && currentIndex < count ? currentIndex : 0;
  if (key === 'ArrowDown') {
    return { type: 'focus', index: (safeIdx + 1) % count };
  }
  if (key === 'ArrowUp') {
    return { type: 'focus', index: (safeIdx - 1 + count) % count };
  }
  if (key === 'Home') {
    return { type: 'focus', index: 0 };
  }
  if (key === 'End') {
    return { type: 'focus', index: count - 1 };
  }
  return { type: 'none' };
}

export function ThemeSwitcherPopover({
  theme,
  locale,
  onSelectTheme,
  initialOpen = false,
}: {
  theme: WorkbenchTheme;
  locale: WorkbenchLocale;
  onSelectTheme: (next: WorkbenchTheme) => void;
  initialOpen?: boolean;
}) {
  const isEn = locale === 'en';
  const menuId = useId();
  const [open, setOpen] = useState(initialOpen);
  const [portalTarget, setPortalTarget] = useState<ShadowRoot | HTMLElement | null>(null);
  const [position, setPosition] = useState<ThemePopoverPosition>({ left: VIEWPORT_PADDING, top: 56, flippedUp: false });

  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const pendingFocusIndexRef = useRef<number | null>(null);

  const activeIndex = Math.max(0, WORKBENCH_THEME_OPTIONS.findIndex((item) => item.id === theme));
  const activeOption = WORKBENCH_THEME_OPTIONS[activeIndex] ?? WORKBENCH_THEME_OPTIONS[0];
  const activeTitle = isEn ? activeOption.titleEn : activeOption.titleZh;

  const updateAnchorPosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    if (!triggerEl || typeof window === 'undefined') return;
    const rect = triggerEl.getBoundingClientRect();
    const measured = menuRef.current?.getBoundingClientRect();
    const menuSize: PopoverSizeLike = {
      width: measured && measured.width > 0 ? measured.width : MENU_ESTIMATED_WIDTH,
      height: measured && measured.height > 0 ? measured.height : MENU_ESTIMATED_HEIGHT,
    };
    setPosition(
      computeThemePopoverPosition(
        rect,
        { width: window.innerWidth, height: window.innerHeight },
        menuSize,
      ),
    );
  }, []);

  useLayoutEffect(() => {
    const resolved = resolvePortalContainer(wrapRef.current);
    if (resolved) setPortalTarget(resolved);
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const resolved = resolvePortalContainer(wrapRef.current);
    if (resolved) setPortalTarget(resolved);
    updateAnchorPosition();
  }, [open, updateAnchorPosition]);

  useEffect(() => {
    if (!open) return undefined;
    const focusIdx = pendingFocusIndexRef.current ?? activeIndex;
    pendingFocusIndexRef.current = null;
    const rafId = requestAnimationFrame(() => {
      updateAnchorPosition();
      itemRefs.current[focusIdx]?.focus({ preventScroll: true });
    });

    const onPointerDown = (event: MouseEvent) => {
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      if (menuRef.current && path.includes(menuRef.current)) return;
      if (triggerRef.current && path.includes(triggerRef.current)) return;
      setOpen(false);
    };
    const onResize = () => updateAnchorPosition();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        setOpen(false);
        requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
      }
    };

    document.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, activeIndex, updateAnchorPosition]);

  const openMenu = (focusIdx: number) => {
    const resolved = resolvePortalContainer(wrapRef.current);
    if (resolved) setPortalTarget(resolved);
    pendingFocusIndexRef.current = focusIdx;
    updateAnchorPosition();
    setOpen(true);
  };

  const closeAndFocusTrigger = () => {
    setOpen(false);
    requestAnimationFrame(() => {
      triggerRef.current?.focus({ preventScroll: true });
    });
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        openMenu(activeIndex);
      } else {
        itemRefs.current[activeIndex]?.focus({ preventScroll: true });
      }
    }
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = itemRefs.current.filter((el): el is HTMLButtonElement => el !== null);
    const root = menuRef.current?.getRootNode() as ShadowRoot | Document | undefined;
    const focused = (root?.activeElement ?? null) as HTMLButtonElement | null;
    const currentIdx = focused ? items.indexOf(focused) : activeIndex;
    const action = resolveThemeMenuKeyAction(event.key, currentIdx, items.length);

    if (action.type === 'none') return;
    if (action.type === 'close-tab-out') {
      setOpen(false);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (action.type === 'close-focus-trigger') {
      closeAndFocusTrigger();
      return;
    }
    items[action.index]?.focus({ preventScroll: true });
  };

  const menuNode = open ? (
    <div
      ref={menuRef}
      id={menuId}
      className="wb-menu wb-theme-menu nodrag nopan"
      role="menu"
      aria-label={isEn ? 'Workbench theme' : '工作台主题'}
      data-workbench-theme-menu=""
      style={{ left: position.left, top: position.top }}
      onKeyDown={handleMenuKeyDown}
      onClick={(event) => event.stopPropagation()}
    >
      <div
        className="wb-theme-menu-group"
        role="group"
        aria-label={isEn ? 'Select workbench theme' : '选择工作台主题'}
      >
        {WORKBENCH_THEME_OPTIONS.map((option, index) => {
          const active = option.id === theme;
          const title = isEn ? option.titleEn : option.titleZh;
          const desc = isEn ? option.descEn : option.descZh;
          return (
            <button
              key={option.id}
              ref={(node) => {
                itemRefs.current[index] = node;
              }}
              type="button"
              role="menuitemradio"
              aria-checked={active}
              tabIndex={active ? 0 : -1}
              className={`wb-theme-menu-item${active ? ' is-active' : ''}`}
              data-workbench-theme-option={option.id}
              onClick={() => {
                onSelectTheme(option.id);
                closeAndFocusTrigger();
              }}
            >
              <span className={`wb-theme-swatch wb-theme-swatch--${option.id}`} aria-hidden="true" />
              <span className="wb-theme-menu-copy">
                <span className="wb-theme-menu-title">{title}</span>
                <span className="wb-theme-menu-desc">{desc}</span>
              </span>
              <span className="wb-theme-menu-check" aria-hidden="true">
                {active ? <Icon name="check" size={13} /> : null}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  ) : null;

  return (
    <div ref={wrapRef} className="wb-theme-popover-wrap">
      <button
        ref={triggerRef}
        type="button"
        className={`wb-theme-trigger${open ? ' is-open' : ''}`}
        data-workbench-theme-switcher=""
        data-workbench-theme-trigger=""
        data-workbench-active-theme={theme}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={isEn ? `Workbench theme: ${activeTitle}` : `工作台主题：${activeTitle}`}
        data-tooltip={open ? undefined : (isEn ? `Theme: ${activeTitle}` : `主题：${activeTitle}`)}
        onClick={(event) => {
          event.stopPropagation();
          if (open) {
            setOpen(false);
          } else {
            openMenu(activeIndex);
          }
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className={`wb-theme-swatch wb-theme-swatch--${theme}`} aria-hidden="true" />
        <Icon name="chevron-down" size={11} className="wb-theme-trigger-chevron" />
      </button>
      {menuNode ? (portalTarget ? createPortal(menuNode, portalTarget) : (initialOpen ? menuNode : null)) : null}
    </div>
  );
}
