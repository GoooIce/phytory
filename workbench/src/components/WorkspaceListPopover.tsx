import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../canvas/icons.tsx';
import type { HostWorkspaceSummary } from '../lib/canvas-workspace-selection.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';

export const WORKSPACE_POPOVER_WIDTH = 328;
const DEFAULT_ESTIMATED_HEIGHT = 300;
const DEFAULT_MARGIN = 12;
const DEFAULT_GAP = 6;
const MENU_ITEM_SELECTOR = '[role="menuitemradio"]:not([disabled]):not([aria-disabled="true"]), [role="menuitem"]:not([disabled]):not([aria-disabled="true"])';
const FOCUSABLE_TARGET_SELECTOR = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface WorkspacePopoverCoords {
  left: number;
  top?: number;
  bottom?: number;
}

export interface PopoverAnchorRectLike {
  left: number;
  top: number;
  bottom: number;
  width?: number;
}

export interface PopoverViewportLike {
  width: number;
  height: number;
}

export interface FocusableElementLike {
  focus: (options?: { preventScroll?: boolean }) => void;
  getAttribute?: (name: string) => string | null;
}

export interface PopoverContainerLike {
  querySelectorAll: (selector: string) => Iterable<unknown>;
  getRootNode?: () => unknown;
}

export interface PopoverKeyEventLike {
  key: string;
  isComposing?: boolean;
  keyCode?: number;
  preventDefault: () => void;
  stopPropagation: () => void;
}

export interface PopoverPointerEventLike {
  target: unknown;
  composedPath?: () => unknown[];
}

export function resolvePortalContainer(node: Node | null | undefined): ShadowRoot | HTMLElement | null {
  if (!node) return null;
  const root = node.getRootNode();
  if (typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot) return root;
  if (typeof Document !== 'undefined' && root instanceof Document) return root.body;
  return null;
}

export function computeWorkspacePopoverPosition(
  anchorRect: PopoverAnchorRectLike,
  viewport: PopoverViewportLike,
  options: {
    panelWidth?: number;
    estimatedHeight?: number;
    margin?: number;
    gap?: number;
  } = {},
): WorkspacePopoverCoords {
  const panelWidth = options.panelWidth ?? WORKSPACE_POPOVER_WIDTH;
  const estimatedHeight = options.estimatedHeight ?? DEFAULT_ESTIMATED_HEIGHT;
  const margin = options.margin ?? DEFAULT_MARGIN;
  const gap = options.gap ?? DEFAULT_GAP;

  const maxLeft = Math.max(margin, viewport.width - panelWidth - margin);
  const left = Math.max(margin, Math.min(anchorRect.left, maxLeft));

  const spaceBelow = viewport.height - anchorRect.bottom - gap - margin;
  const spaceAbove = anchorRect.top - gap - margin;
  if (spaceBelow < estimatedHeight && spaceAbove > spaceBelow && spaceAbove >= Math.min(estimatedHeight, viewport.height * 0.4)) {
    return {
      left,
      bottom: Math.max(margin, viewport.height - anchorRect.top + gap),
    };
  }
  return {
    left,
    top: Math.max(margin, anchorRect.bottom + gap),
  };
}

export function stepPopoverMenuIndex(
  currentIndex: number,
  key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End',
  totalCount: number,
): number {
  if (totalCount <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return totalCount - 1;
  if (currentIndex < 0 || currentIndex >= totalCount) {
    return key === 'ArrowUp' ? totalCount - 1 : 0;
  }
  return key === 'ArrowDown'
    ? (currentIndex + 1) % totalCount
    : (currentIndex - 1 + totalCount) % totalCount;
}

function collectEnabledMenuItems(container: PopoverContainerLike | null | undefined): FocusableElementLike[] {
  if (!container) return [];
  const raw = Array.from(container.querySelectorAll(MENU_ITEM_SELECTOR));
  return raw.filter((node): node is FocusableElementLike => (
    typeof node === 'object'
    && node !== null
    && typeof (node as FocusableElementLike).focus === 'function'
  ));
}

function resolveActiveElement(container: PopoverContainerLike | null | undefined): unknown {
  const root = container?.getRootNode?.();
  if (typeof root === 'object' && root !== null && 'activeElement' in root) {
    const active = (root as { activeElement?: unknown }).activeElement;
    if (active) return active;
  }
  if (typeof document !== 'undefined') return document.activeElement;
  return null;
}

export function restorePopoverTriggerFocus(
  trigger: FocusableElementLike | null | undefined,
): boolean {
  if (!trigger || typeof trigger.focus !== 'function') return false;
  trigger.focus({ preventScroll: true });
  return true;
}

export function focusPopoverItemOnOpen(
  container: PopoverContainerLike | null | undefined,
): FocusableElementLike | null {
  const items = collectEnabledMenuItems(container);
  if (items.length === 0) return null;
  const checkedItem = items.find((item) => item.getAttribute?.('aria-checked') === 'true');
  const target = checkedItem ?? items[0];
  target.focus({ preventScroll: true });
  return target;
}

export function handlePopoverMenuKeyDown(
  event: PopoverKeyEventLike,
  context: {
    container: PopoverContainerLike | null | undefined;
    activeElement?: unknown;
    trigger: FocusableElementLike | null | undefined;
    onClose: () => void;
  },
): boolean {
  if (event.isComposing || event.keyCode === 229) return false;

  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    restorePopoverTriggerFocus(context.trigger);
    context.onClose();
    return true;
  }

  if (event.key === 'Tab') {
    restorePopoverTriggerFocus(context.trigger);
    context.onClose();
    return true;
  }

  if (
    event.key === 'ArrowDown'
    || event.key === 'ArrowUp'
    || event.key === 'Home'
    || event.key === 'End'
  ) {
    const items = collectEnabledMenuItems(context.container);
    if (items.length === 0) return false;
    const active = context.activeElement !== undefined
      ? context.activeElement
      : resolveActiveElement(context.container);
    const currentIndex = items.indexOf(active as FocusableElementLike);
    const nextIndex = stepPopoverMenuIndex(currentIndex, event.key, items.length);
    if (nextIndex < 0) return false;
    event.preventDefault();
    items[nextIndex].focus({ preventScroll: true });
    return true;
  }

  return false;
}

function isFocusableOutsideTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { closest?: (selector: string) => unknown };
  if (typeof el.closest !== 'function') return false;
  return Boolean(el.closest(FOCUSABLE_TARGET_SELECTOR));
}

export function handlePopoverOutsidePointerDown(
  event: PopoverPointerEventLike,
  context: {
    panel: unknown;
    trigger: FocusableElementLike | null | undefined;
    onClose: () => void;
  },
): boolean {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
  if (context.panel && path.includes(context.panel)) return false;
  if (context.trigger && path.includes(context.trigger)) return false;
  if (!isFocusableOutsideTarget(event.target)) {
    restorePopoverTriggerFocus(context.trigger);
  }
  context.onClose();
  return true;
}

function FolderGlyph({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M2.25 4.25A1.25 1.25 0 0 1 3.5 3h3l1.35 1.5h4.65a1.25 1.25 0 0 1 1.25 1.25v6A1.25 1.25 0 0 1 12.5 13h-9a1.25 1.25 0 0 1-1.25-1.25v-7.5Z" />
    </svg>
  );
}

export interface WorkspaceListPopoverProps {
  open: boolean;
  locale: WorkbenchLocale;
  triggerRef: RefObject<HTMLButtonElement | null>;
  portalTarget?: ShadowRoot | HTMLElement | null;
  coords?: WorkspacePopoverCoords | null;
  id?: string;
  popoverDataAttr?: 'binding' | 'session';
  title: string;
  description: string;
  listAriaLabel: string;
  emptyOptionLabel: string;
  activeValue: string;
  workspaces: readonly HostWorkspaceSummary[];
  fallbackActiveLabel?: string;
  createLabel: string;
  createDataAttr?: 'binding' | 'session';
  error?: string;
  footer?: ReactNode;
  className?: string;
  onSelect: (value: string) => boolean | void;
  onCreate: () => void;
  onClose: () => void;
}

export function WorkspaceListPopover({
  open,
  locale,
  triggerRef,
  portalTarget,
  coords: externalCoords = null,
  id,
  popoverDataAttr,
  title,
  description,
  listAriaLabel,
  emptyOptionLabel,
  activeValue,
  workspaces,
  fallbackActiveLabel,
  createLabel,
  createDataAttr,
  error,
  footer,
  className,
  onSelect,
  onCreate,
  onClose,
}: WorkspaceListPopoverProps) {
  const generatedId = useId();
  const popoverId = id ?? `${generatedId}-workspace-popover`;
  const titleId = `${popoverId}-title`;
  const descId = `${popoverId}-desc`;
  const panelRef = useRef<HTMLDivElement>(null);
  const [measuredCoords, setMeasuredCoords] = useState<WorkspacePopoverCoords | null>(null);
  const [resolvedTarget, setResolvedTarget] = useState<ShadowRoot | HTMLElement | null>(null);

  const isEn = locale === 'en';
  const fallbackBody = typeof document !== 'undefined' && document.body ? document.body : null;
  const effectivePortalTarget = portalTarget ?? resolvedTarget ?? fallbackBody;
  const effectiveCoords = measuredCoords ?? externalCoords;

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const updatePosition = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const target = resolvePortalContainer(trigger);
      if (target) setResolvedTarget(target);
      const rect = trigger.getBoundingClientRect();
      const panelRect = panelRef.current?.getBoundingClientRect();
      setMeasuredCoords(
        computeWorkspacePopoverPosition(
          rect,
          { width: window.innerWidth, height: window.innerHeight },
          {
            panelWidth: panelRect && panelRect.width > 0 ? panelRect.width : WORKSPACE_POPOVER_WIDTH,
            estimatedHeight: panelRect && panelRect.height > 0 ? panelRect.height : DEFAULT_ESTIMATED_HEIGHT,
          },
        ),
      );
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, triggerRef, workspaces.length]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const frame = requestAnimationFrame(() => {
      focusPopoverItemOnOpen(panelRef.current);
    });
    const onMouseDown = (event: MouseEvent) => {
      handlePopoverOutsidePointerDown(event, {
        panel: panelRef.current,
        trigger: triggerRef.current,
        onClose,
      });
    };
    const onWindowKeyDown = (event: KeyboardEvent) => {
      handlePopoverMenuKeyDown(event, {
        container: panelRef.current,
        trigger: triggerRef.current,
        onClose,
      });
    };
    document.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('keydown', onWindowKeyDown, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('keydown', onWindowKeyDown, true);
    };
  }, [open, triggerRef, onClose]);

  if (!open) return null;

  const hasCurrentInList = !activeValue || workspaces.some((item) => item.workspaceId === activeValue);
  const renderedWorkspaces: HostWorkspaceSummary[] = hasCurrentInList
    ? [...workspaces]
    : [
        ...workspaces,
        {
          workspaceId: activeValue,
          title: fallbackActiveLabel || activeValue,
          sessionIds: [],
        },
      ];

  const handleOptionClick = (nextValue: string) => {
    const result = onSelect(nextValue);
    if (result === false) return;
    restorePopoverTriggerFocus(triggerRef.current);
    onClose();
  };

  const handleCreateClick = () => {
    onClose();
    onCreate();
  };

  const popoverDataProps = popoverDataAttr === 'binding'
    ? { 'data-workspace-binding-popover': '' }
    : popoverDataAttr === 'session'
      ? { 'data-session-workspace-popover': '' }
      : {};

  const createDataProps = createDataAttr === 'binding'
    ? { 'data-workspace-binding-create': '' }
    : createDataAttr === 'session'
      ? { 'data-session-workspace-create': '' }
      : {};

  const style: React.CSSProperties | undefined = effectiveCoords
    ? {
        left: effectiveCoords.left,
        ...(effectiveCoords.top !== undefined ? { top: effectiveCoords.top } : {}),
        ...(effectiveCoords.bottom !== undefined ? { bottom: effectiveCoords.bottom } : {}),
      }
    : undefined;

  const panelNode = (
    <div
      ref={panelRef}
      id={popoverId}
      className={`wb-portal-popover wb-portal-popover--workspace${className ? ` ${className}` : ''}`}
      role="menu"
      aria-labelledby={titleId}
      aria-describedby={descId}
      data-workspace-list-popover=""
      {...popoverDataProps}
      style={style}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wb-workspace-popover-head">
        <div id={titleId} className="wb-workspace-popover-title">
          {title}
        </div>
        <p id={descId} className="wb-workspace-popover-desc">
          {description}
        </p>
      </div>

      <div
        className="wb-workspace-popover-list"
        role="group"
        aria-label={listAriaLabel}
        data-workspace-popover-list=""
      >
        <button
          type="button"
          role="menuitemradio"
          aria-checked={activeValue === ''}
          className={`wb-workspace-popover-option${activeValue === '' ? ' is-active' : ''}`}
          data-workspace-option=""
          onClick={() => handleOptionClick('')}
        >
          <FolderGlyph className="wb-workspace-popover-option-icon" />
          <span className="wb-workspace-popover-option-label">{emptyOptionLabel}</span>
          <span className="wb-workspace-popover-check-slot" aria-hidden="true">
            {activeValue === '' ? <Icon name="check" size={14} /> : null}
          </span>
        </button>

        {renderedWorkspaces.length > 0 ? (
          <hr className="wb-workspace-popover-sep" aria-hidden="true" />
        ) : (
          <div className="wb-workspace-popover-empty">
            {isEn ? 'No local workspaces yet' : '暂无本地工作区'}
          </div>
        )}

        {renderedWorkspaces.map((ws) => {
          const isActive = activeValue === ws.workspaceId;
          const label = ws.title?.trim() || ws.workspaceId;
          return (
            <button
              key={ws.workspaceId}
              type="button"
              role="menuitemradio"
              aria-checked={isActive}
              className={`wb-workspace-popover-option${isActive ? ' is-active' : ''}`}
              data-workspace-option={ws.workspaceId}
              onClick={() => handleOptionClick(ws.workspaceId)}
            >
              <FolderGlyph className="wb-workspace-popover-option-icon" />
              <span className="wb-workspace-popover-option-label">{label}</span>
              <span className="wb-workspace-popover-check-slot" aria-hidden="true">
                {isActive ? <Icon name="check" size={14} /> : null}
              </span>
            </button>
          );
        })}
      </div>

      <hr className="wb-workspace-popover-sep" aria-hidden="true" />

      <button
        type="button"
        role="menuitem"
        className="wb-toolbar-btn wb-workspace-popover-create"
        {...createDataProps}
        onClick={handleCreateClick}
      >
        {createLabel}
      </button>

      {error ? (
        <p role="alert" className="wb-workspace-popover-error">
          {error}
        </p>
      ) : null}

      {footer ? (
        <>
          <hr className="wb-workspace-popover-sep" aria-hidden="true" />
          <div className="wb-workspace-popover-foot">{footer}</div>
        </>
      ) : null}
    </div>
  );

  if (effectivePortalTarget) {
    return createPortal(panelNode, effectivePortalTarget);
  }
  if (typeof window === 'undefined') {
    return panelNode;
  }
  return null;
}
