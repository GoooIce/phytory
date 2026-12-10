import {
  type KeyboardEvent as ReactKeyboardEvent,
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
  computePopoverPosition,
  handlePopoverOutsidePointerDown,
  isPopoverImeComposing,
  resolvePortalContainer,
  restorePopoverTriggerFocus,
  type PopoverCoords,
} from '../lib/popover-menu.ts';
import {
  filterAndGroupQuickTasks,
  formatDomainModeCapabilityBadges,
} from '../lib/domain-mode-mounting.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';

export type QuickTasksScope = 'toolbar' | 'draft' | 'session';
export type QuickTaskInputModeFilter = 'all' | 'data' | 'topic';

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
  initialGroup?: string;
  initialInputMode?: QuickTaskInputModeFilter;
  initialActiveIndex?: number;
  onSelectQuickTask: (task: DomainQuickTaskDef) => void;
}

export function applyQuickTaskFacetFilters(
  quickTasks: readonly DomainQuickTaskDef[],
  options: {
    query: string;
    group?: string;
    inputMode?: QuickTaskInputModeFilter;
  },
) {
  const targetGroup = options.group && options.group !== 'all' ? options.group : null;
  const targetMode = options.inputMode && options.inputMode !== 'all' ? options.inputMode : null;
  const narrowed = quickTasks.filter((task) => {
    if (!task) return false;
    if (targetGroup && task.group !== targetGroup) return false;
    if (targetMode && task.inputMode !== targetMode) return false;
    return true;
  });
  return filterAndGroupQuickTasks(narrowed, options.query);
}

export function stepQuickTaskKeyboardIndex(
  currentIndex: number,
  key: 'ArrowDown' | 'ArrowUp',
  totalCount: number,
): number {
  if (totalCount <= 0) return -1;
  const safe = currentIndex >= 0 && currentIndex < totalCount ? currentIndex : 0;
  return key === 'ArrowDown'
    ? (safe + 1) % totalCount
    : (safe - 1 + totalCount) % totalCount;
}

const POPOVER_WIDTH = 388;
const POPOVER_ESTIMATED_HEIGHT = 360;

function computePopoverCoords(button: HTMLButtonElement, openUp: boolean): PopoverCoords {
  return computePopoverPosition(
    button.getBoundingClientRect(),
    { width: window.innerWidth, height: window.innerHeight },
    {
      panelWidth: POPOVER_WIDTH,
      estimatedHeight: POPOVER_ESTIMATED_HEIGHT,
      align: 'start',
      flipMode: 'bottom',
      forceOpenUp: openUp,
    },
  );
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
  initialGroup = 'all',
  initialInputMode = 'all',
  initialActiveIndex = 0,
  onSelectQuickTask,
}: DomainQuickTasksPopoverProps) {
  const isEn = locale === 'en';
  const [open, setOpen] = useState(defaultOpen);
  const [query, setQuery] = useState('');
  const [selectedGroup, setSelectedGroup] = useState<string>(initialGroup);
  const [selectedInputMode, setSelectedInputMode] = useState<QuickTaskInputModeFilter>(initialInputMode);
  const [activeIndex, setActiveIndex] = useState<number>(initialActiveIndex);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const [portalTarget, setPortalTarget] = useState<ShadowRoot | HTMLElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const popoverId = useId();
  const listboxId = `${popoverId}-listbox`;

  const allGroups = useMemo(
    () => filterAndGroupQuickTasks(quickTasks, ''),
    [quickTasks],
  );

  const grouped = useMemo(
    () => applyQuickTaskFacetFilters(quickTasks, {
      query,
      group: selectedGroup,
      inputMode: selectedInputMode,
    }),
    [quickTasks, query, selectedGroup, selectedInputMode],
  );

  const flatTasks = useMemo(
    () => grouped.flatMap((grp) => grp.items),
    [grouped],
  );

  const safeActiveIndex = flatTasks.length === 0
    ? -1
    : Math.max(0, Math.min(activeIndex, flatTasks.length - 1));
  const activeTask = safeActiveIndex >= 0 ? flatTasks[safeActiveIndex] : null;
  const activeTaskOptionId = activeTask ? `${popoverId}-task-${activeTask.id}` : undefined;

  const capSummary = useMemo(
    () => (capabilities ? formatDomainModeCapabilityBadges(capabilities, locale) : null),
    [capabilities, locale],
  );

  useEffect(() => {
    if (disabled || quickTasks.length === 0) {
      setOpen(false);
      setQuery('');
      setSelectedGroup('all');
      setSelectedInputMode('all');
      setActiveIndex(0);
    }
  }, [disabled, quickTasks.length]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, selectedGroup, selectedInputMode, open]);

  useEffect(() => {
    if (!open || !activeTaskOptionId) return;
    const optionEl = popoverRef.current?.querySelector<HTMLElement>(
      `[id="${CSS.escape(activeTaskOptionId)}"]`,
    );
    optionEl?.scrollIntoView?.({ block: 'nearest' });
  }, [open, safeActiveIndex, activeTaskOptionId]);

  useEffect(() => {
    if (!open || disabled) return;
    requestAnimationFrame(() => {
      searchRef.current?.focus({ preventScroll: true });
    });
    const onPointerDown = (event: MouseEvent) => {
      handlePopoverOutsidePointerDown(event, {
        panel: popoverRef.current,
        trigger: triggerRef.current,
        onClose: () => setOpen(false),
      });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isPopoverImeComposing(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      restorePopoverTriggerFocus(triggerRef.current);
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

  const closeAndFocusTrigger = () => {
    setOpen(false);
    restorePopoverTriggerFocus(triggerRef.current);
  };

  const handleToggle = () => {
    if (disabled) return;
    if (!open && triggerRef.current) {
      setCoords(computePopoverCoords(triggerRef.current, openUp));
      setPortalTarget(resolvePortalContainer(triggerRef.current));
      setQuery('');
      setSelectedGroup('all');
      setSelectedInputMode('all');
      setActiveIndex(0);
    }
    setOpen((prev) => !prev);
  };

  const handlePick = (task: DomainQuickTaskDef) => {
    setOpen(false);
    setQuery('');
    setSelectedGroup('all');
    setSelectedInputMode('all');
    setActiveIndex(0);
    onSelectQuickTask(task);
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (flatTasks.length === 0) return;
      event.preventDefault();
      setActiveIndex((prev) => stepQuickTaskKeyboardIndex(prev, event.key as 'ArrowDown' | 'ArrowUp', flatTasks.length));
      return;
    }
    if (event.key === 'Enter') {
      if (!activeTask) return;
      event.preventDefault();
      handlePick(activeTask);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    }
  };

  const showFacetFilters = allGroups.length > 1;
  const flatIndexById = new Map<string, number>();
  flatTasks.forEach((task, idx) => {
    flatIndexById.set(task.id, idx);
  });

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
          onClick={closeAndFocusTrigger}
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
            role="combobox"
            aria-expanded={open}
            aria-autocomplete="list"
            aria-controls={listboxId}
            aria-activedescendant={activeTaskOptionId}
            className="wb-qt-search-input"
            data-quick-tasks-search=""
            aria-label={isEn ? 'Filter domain quick tasks' : '筛选领域快捷任务'}
            placeholder={isEn
              ? `Filter ${quickTasks.length} quick tasks by subdomain or keyword…`
              : `按子域或关键词筛选 ${quickTasks.length} 条快捷任务…`}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={handleSearchKeyDown}
          />
        </div>
        {showFacetFilters ? (
          <div className="wb-qt-facets" data-quick-tasks-facets="">
            <div
              className="wb-qt-subdomain-strip"
              role="group"
              aria-label={isEn ? 'Filter by subdomain' : '按子域筛选'}
              data-quick-tasks-subdomain-filters=""
            >
              <button
                type="button"
                className={`wb-qt-filter-chip${selectedGroup === 'all' ? ' is-active' : ''}`}
                aria-pressed={selectedGroup === 'all'}
                data-quick-tasks-subdomain-chip="all"
                onClick={() => setSelectedGroup('all')}
              >
                <span>{isEn ? 'All' : '全部'}</span>
                <span className="wb-qt-filter-count">{quickTasks.length}</span>
              </button>
              {allGroups.map((grp) => (
                <button
                  key={grp.group}
                  type="button"
                  className={`wb-qt-filter-chip${selectedGroup === grp.group ? ' is-active' : ''}`}
                  aria-pressed={selectedGroup === grp.group}
                  data-quick-tasks-subdomain-chip={grp.group}
                  onClick={() => setSelectedGroup(grp.group)}
                >
                  <span>{grp.groupLabel}</span>
                  <span className="wb-qt-filter-count">{grp.items.length}</span>
                </button>
              ))}
            </div>
            <div
              className="wb-qt-mode-toggle"
              role="group"
              aria-label={isEn ? 'Filter by task type' : '按任务类型筛选'}
              data-quick-tasks-mode-filters=""
            >
              {([
                { id: 'all', zh: '全部', en: 'All' },
                { id: 'data', zh: '数据任务', en: 'Data' },
                { id: 'topic', zh: '主题调研', en: 'Topic' },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`wb-qt-mode-chip${selectedInputMode === opt.id ? ' is-active' : ''}`}
                  aria-pressed={selectedInputMode === opt.id}
                  data-quick-tasks-mode-chip={opt.id}
                  onClick={() => setSelectedInputMode(opt.id)}
                >
                  {isEn ? opt.en : opt.zh}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <div className="wb-qt-note">
          {isEn
            ? 'Selecting fills prompt text only (no pre-send skill tag); matching domain skills load automatically on submit.'
            : '点击仅填入模板文本，发送前不预显主技能标签；发送后按需自动匹配对应专业技能。'}
        </div>
      </div>

      <div
        id={listboxId}
        role="listbox"
        aria-label={isEn ? `${modeName} quick tasks list` : `${modeName} 快捷任务列表`}
        className="wb-qt-list"
      >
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
            {grp.items.map((task) => {
              const flatIdx = flatIndexById.get(task.id) ?? -1;
              const isActive = flatIdx === safeActiveIndex;
              return (
                <button
                  key={task.id}
                  id={`${popoverId}-task-${task.id}`}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  className={`wb-qt-item${isActive ? ' is-active' : ''}`}
                  data-quick-task-item={task.id}
                  data-quick-task-active={isActive ? 'true' : undefined}
                  onMouseEnter={() => {
                    if (flatIdx >= 0) setActiveIndex(flatIdx);
                  }}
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
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );

  const triggerLabel = isEn
    ? `${modeName} quick tasks (${quickTasks.length})`
    : `${modeName} · 快捷任务（${quickTasks.length} 条）`;

  return (
    <div className="wb-dm-anchor nodrag nopan">
      <button
        ref={triggerRef}
        type="button"
        className={`wb-qt-trigger${compact ? ' is-compact' : ''}${open ? ' is-open' : ''}`}
        data-quick-tasks-trigger={scope}
        aria-label={triggerLabel}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? popoverId : undefined}
        data-tooltip={open ? undefined : triggerLabel}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation();
          handleToggle();
        }}
      >
        <Icon name="spark" size={12} className="wb-qt-trigger-icon" />
        <span className="wb-qt-trigger-label">{isEn ? 'Quick tasks' : '快捷任务'}</span>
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
