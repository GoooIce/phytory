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
import {
  formatWorkspaceDisplayTitle,
  type HostWorkspaceSummary,
} from '../lib/canvas-workspace-selection.ts';
import {
  computePopoverPosition,
  focusPopoverItemOnOpen,
  handlePopoverMenuKeyDown,
  handlePopoverOutsidePointerDown,
  resolvePortalContainer,
  restorePopoverTriggerFocus,
  stepPopoverMenuIndex,
  type FocusableElementLike,
  type PopoverContainerLike,
  type PopoverKeyEventLike,
  type PopoverPointerEventLike,
  type PopoverRectLike,
  type PopoverViewportLike,
} from '../lib/popover-menu.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';

export const WORKSPACE_POPOVER_WIDTH = 328;
const DEFAULT_ESTIMATED_HEIGHT = 300;
const DEFAULT_MARGIN = 12;
const DEFAULT_GAP = 6;

export interface WorkspacePopoverCoords {
  left: number;
  top?: number;
  bottom?: number;
}

export type PopoverAnchorRectLike = PopoverRectLike;
export type {
  FocusableElementLike,
  PopoverContainerLike,
  PopoverKeyEventLike,
  PopoverPointerEventLike,
  PopoverViewportLike,
};

export {
  focusPopoverItemOnOpen,
  handlePopoverMenuKeyDown,
  handlePopoverOutsidePointerDown,
  resolvePortalContainer,
  restorePopoverTriggerFocus,
  stepPopoverMenuIndex,
};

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
  const pos = computePopoverPosition(anchorRect, viewport, {
    panelWidth: options.panelWidth ?? WORKSPACE_POPOVER_WIDTH,
    estimatedHeight: options.estimatedHeight ?? DEFAULT_ESTIMATED_HEIGHT,
    align: 'start',
    margin: options.margin ?? DEFAULT_MARGIN,
    gap: options.gap ?? DEFAULT_GAP,
    flipMode: 'bottom',
    minFlipSpaceRatio: 0.4,
  });
  return pos.bottom !== undefined
    ? { left: pos.left, bottom: pos.bottom }
    : { left: pos.left, top: pos.top ?? (options.margin ?? DEFAULT_MARGIN) };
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
  sectionLabel?: string;
  listAriaLabel: string;
  emptyOptionLabel?: string;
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
  sectionLabel,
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
  const effectivePortalTarget = portalTarget ?? resolvedTarget;
  const effectiveCoords = measuredCoords ?? externalCoords;

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return;
    const target = resolvePortalContainer(triggerRef.current);
    if (target) setResolvedTarget(target);
  }, [triggerRef]);

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const updatePosition = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const target = resolvePortalContainer(trigger);
      if (target && target !== resolvedTarget) setResolvedTarget(target);
      const rect = trigger.getBoundingClientRect();
      const panelEl = panelRef.current;
      const panelInTarget = Boolean(
        panelEl
        && (portalTarget ?? target ?? resolvedTarget)
        && panelEl.getRootNode() === (
          (portalTarget ?? target ?? resolvedTarget) instanceof ShadowRoot
            ? (portalTarget ?? target ?? resolvedTarget)
            : (portalTarget ?? target ?? resolvedTarget)?.ownerDocument
        ),
      );
      const panelRect = panelInTarget ? panelEl?.getBoundingClientRect() : null;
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
  }, [open, triggerRef, workspaces.length, portalTarget, resolvedTarget]);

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

      {sectionLabel ? (
        <div className="wb-workspace-popover-section" data-workspace-popover-section="">
          {sectionLabel}
        </div>
      ) : null}

      <div
        className="wb-workspace-popover-list"
        role="group"
        aria-label={listAriaLabel}
        data-workspace-popover-list=""
      >
        {emptyOptionLabel ? (
          <>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={activeValue === ''}
              className={`wb-workspace-popover-option${activeValue === '' ? ' is-active' : ''}`}
              data-workspace-option=""
              onClick={() => handleOptionClick('')}
            >
              <Icon name="folder" size={14} className="wb-workspace-popover-option-icon" />
              <span className="wb-workspace-popover-option-label">{emptyOptionLabel}</span>
              <span className="wb-workspace-popover-check-slot" aria-hidden="true">
                {activeValue === '' ? <Icon name="check" size={14} /> : null}
              </span>
            </button>

            {renderedWorkspaces.length > 0 ? (
              <hr className="wb-workspace-popover-sep" aria-hidden="true" />
            ) : null}
          </>
        ) : null}

        {renderedWorkspaces.length === 0 ? (
          <div className="wb-workspace-popover-empty">
            {isEn ? 'No local workspaces yet' : '暂无本地工作区'}
          </div>
        ) : null}

        {renderedWorkspaces.map((ws) => {
          const isActive = activeValue === ws.workspaceId;
          const label = formatWorkspaceDisplayTitle(ws, locale) || ws.workspaceId;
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
              <Icon name="folder" size={14} className="wb-workspace-popover-option-icon" />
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
  const hasRealBrowserBody = typeof window !== 'undefined'
    && typeof document !== 'undefined'
    && typeof HTMLElement !== 'undefined'
    && document.body instanceof HTMLElement;
  if (!hasRealBrowserBody) {
    return panelNode;
  }
  return null;
}
