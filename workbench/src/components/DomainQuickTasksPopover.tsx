import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import type {
  DomainModeStaticCapabilities,
  DomainQuickTaskDef,
} from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import { Icon } from '../canvas/icons.tsx';
import {
  filterAndGroupQuickTasks,
  formatDomainModeCapabilityBadges,
} from '../lib/domain-mode-mounting.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';

export type QuickTasksScope = 'toolbar' | 'draft' | 'session';

export interface DomainQuickTasksPopoverProps {
  scope: QuickTasksScope;
  modeName: string;
  capabilities?: DomainModeStaticCapabilities | null;
  quickTasks: readonly DomainQuickTaskDef[];
  locale: WorkbenchLocale;
  disabled?: boolean;
  compact?: boolean;
  openUp?: boolean;
  defaultOpen?: boolean;
  onSelectQuickTask: (task: DomainQuickTaskDef) => void;
}

const POPOVER_WIDTH = 388;

interface PopoverCoords {
  left: number;
  top?: number;
  bottom?: number;
}

function computePopoverCoords(button: HTMLButtonElement, openUp: boolean): PopoverCoords {
  const rect = button.getBoundingClientRect();
  const maxLeft = Math.max(12, window.innerWidth - POPOVER_WIDTH - 12);
  const left = Math.max(12, Math.min(rect.left, maxLeft));
  const shouldFlipUp = openUp || (rect.bottom + 360 > window.innerHeight && rect.top > 280);
  if (shouldFlipUp) {
    return {
      left,
      bottom: Math.max(12, window.innerHeight - rect.top + 6),
    };
  }
  return {
    left,
    top: rect.bottom + 6,
  };
}

export function DomainQuickTasksPopover({
  scope,
  modeName,
  capabilities,
  quickTasks,
  locale,
  disabled = false,
  compact = false,
  openUp = false,
  defaultOpen = false,
  onSelectQuickTask,
}: DomainQuickTasksPopoverProps) {
  const isEn = locale === 'en';
  const [open, setOpen] = useState(defaultOpen);
  const [query, setQuery] = useState('');
  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const [portalRoot, setPortalRoot] = useState<ShadowRoot | Document | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const popoverId = useId();

  const grouped = useMemo(
    () => filterAndGroupQuickTasks(quickTasks, query),
    [quickTasks, query],
  );

  const capSummary = useMemo(
    () => (capabilities ? formatDomainModeCapabilityBadges(capabilities, locale) : null),
    [capabilities, locale],
  );

  useEffect(() => {
    if (disabled || quickTasks.length === 0) {
      setOpen(false);
      setQuery('');
    }
  }, [disabled, quickTasks.length]);

  useEffect(() => {
    if (!open || disabled) return;
    requestAnimationFrame(() => {
      searchRef.current?.focus({ preventScroll: true });
    });
    const onPointerDown = (event: MouseEvent) => {
      const path = event.composedPath();
      if (popoverRef.current && path.includes(popoverRef.current)) return;
      if (triggerRef.current && path.includes(triggerRef.current)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    const onResize = () => {
      if (triggerRef.current) {
        setCoords(computePopoverCoords(triggerRef.current, openUp));
      }
    };
    document.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, disabled, openUp]);

  if (quickTasks.length === 0) return null;

  const handleToggle = () => {
    if (disabled) return;
    if (!open && triggerRef.current) {
      setCoords(computePopoverCoords(triggerRef.current, openUp));
      setPortalRoot(triggerRef.current.getRootNode() as ShadowRoot | Document);
      setQuery('');
    }
    setOpen((prev) => !prev);
  };

  const handlePick = (task: DomainQuickTaskDef) => {
    setOpen(false);
    setQuery('');
    onSelectQuickTask(task);
  };

  const popoverBody = (
    <div
      ref={popoverRef}
      id={popoverId}
      className={`wb-portal-popover wb-dm-popover wb-qt-popover nodrag nopan nowheel${openUp ? ' is-open-up' : ''}`}
      data-quick-tasks-popover={scope}
      role="dialog"
      aria-label={isEn ? `${modeName} quick tasks` : `${modeName} · 领域快捷任务`}
      style={coords ? {
        left: coords.left,
        ...(coords.top !== undefined ? { top: coords.top } : {}),
        ...(coords.bottom !== undefined ? { bottom: coords.bottom } : {}),
      } : undefined}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wb-dm-pop-head">
        <div className="min-w-0">
          <div className="wb-dm-pop-title">
            {isEn ? `${modeName} · Quick Tasks` : `${modeName} · 领域快捷任务`}
          </div>
          {capSummary ? (
            <div className="wb-dm-pop-sub">{capSummary.inlineSummary}</div>
          ) : null}
        </div>
        <button
          type="button"
          className="wb-dm-pop-close"
          aria-label={isEn ? 'Close quick tasks' : '关闭快捷任务'}
          onClick={() => setOpen(false)}
        >
          ×
        </button>
      </div>

      <div className="wb-qt-search-row">
        <div className="wb-qt-search-wrap">
          <Icon name="search" size={12} />
          <input
            ref={searchRef}
            type="search"
            className="wb-qt-search-input"
            data-quick-tasks-search=""
            aria-label={isEn ? 'Filter domain quick tasks' : '筛选领域快捷任务'}
            placeholder={isEn
              ? `Filter ${quickTasks.length} quick tasks by subdomain or keyword…`
              : `按子域或关键词筛选 ${quickTasks.length} 条快捷任务…`}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </div>
        <div className="wb-qt-note">
          {isEn
            ? 'Selecting fills prompt text only (no pre-send skill tag); narrow-pool mounting runs after submit.'
            : '点击仅填入模板文本，发送前不预显主技能标签；发送后按窄池精判挂载。'}
        </div>
      </div>

      <div className="wb-qt-list">
        {grouped.length === 0 ? (
          <div className="wb-dm-empty" data-quick-tasks-empty="">
            {isEn ? 'No matching quick tasks' : '未匹配到快捷任务'}
          </div>
        ) : grouped.map((grp) => (
          <div key={grp.group} className="wb-qt-group" data-quick-tasks-group={grp.group}>
            <div className="wb-qt-group-head">
              <span>{grp.groupLabel}</span>
              <span className="wb-qt-group-count">{grp.items.length}</span>
            </div>
            {grp.items.map((task) => (
              <button
                key={task.id}
                type="button"
                className="wb-qt-item"
                data-quick-task-item={task.id}
                onClick={() => handlePick(task)}
              >
                <div className="wb-qt-item-top">
                  <span className="wb-qt-item-title">{task.title}</span>
                  <span className="wb-qt-mode-tag">
                    {task.inputMode === 'data'
                      ? (isEn ? 'Data' : '数据任务')
                      : (isEn ? 'Topic' : '主题调研')}
                  </span>
                </div>
                <div className="wb-qt-item-prompt">{task.displayPrompt}</div>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );

  const portalTarget = portalRoot instanceof Document ? portalRoot.body : portalRoot;

  return (
    <div className="wb-dm-anchor nodrag nopan">
      <button
        ref={triggerRef}
        type="button"
        className={`wb-qt-trigger${compact ? ' is-compact' : ''}${open ? ' is-open' : ''}`}
        data-quick-tasks-trigger={scope}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? popoverId : undefined}
        data-tooltip={open
          ? undefined
          : (isEn ? `${modeName} quick tasks (${quickTasks.length})` : `${modeName} · 快捷任务（${quickTasks.length} 条）`)}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation();
          handleToggle();
        }}
      >
        <span>{isEn ? 'Quick tasks' : '快捷任务'}</span>
        <span className="wb-dm-count-chip" data-quick-tasks-count={quickTasks.length}>
          {quickTasks.length}
        </span>
      </button>

      {open && !disabled
        ? (portalTarget && coords ? createPortal(popoverBody, portalTarget) : popoverBody)
        : null}
    </div>
  );
}
