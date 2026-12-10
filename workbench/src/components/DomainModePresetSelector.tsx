import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../canvas/icons.tsx';
import {
  formatDomainModeCapabilityBadges,
  isBuiltinPresetId,
  partitionExecutionModePresets,
  type DomainModeSummary,
} from '../lib/domain-mode-mounting.ts';
import { localizePresetLabel } from '../lib/execution-channel.ts';
import type { DshPresetOption } from '../lib/host-bridge.ts';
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
import type { WorkbenchLocale } from '../lib/settings.ts';

export type DomainModeSelectorScope = 'toolbar' | 'draft' | 'session';

export interface DomainModePresetSelectorProps {
  scope: DomainModeSelectorScope;
  value: string;
  defaultPreset?: string;
  presets: readonly DshPresetOption[];
  domainModes: readonly DomainModeSummary[];
  locale: WorkbenchLocale;
  disabled?: boolean;
  locked?: boolean;
  compact?: boolean;
  openUp?: boolean;
  defaultOpen?: boolean;
  onSelect: (presetId: string) => void;
  onStartNewSession?: () => void;
}

const POPOVER_WIDTH = 388;
const POPOVER_ESTIMATED_HEIGHT = 360;
const MODE_MENU_ITEM_SELECTOR = '[role="menuitemradio"]:not([disabled]):not([aria-disabled="true"])';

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

export function DomainModePresetSelector({
  scope,
  value,
  defaultPreset,
  presets,
  domainModes,
  locale,
  disabled = false,
  locked = false,
  compact = false,
  openUp = false,
  defaultOpen = false,
  onSelect,
  onStartNewSession,
}: DomainModePresetSelectorProps) {
  const isEn = locale === 'en';
  const [open, setOpen] = useState(defaultOpen);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const [portalTarget, setPortalTarget] = useState<ShadowRoot | HTMLElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const triggerId = useId();

  const grouped = useMemo(
    () => partitionExecutionModePresets(presets, domainModes, locale),
    [presets, domainModes, locale],
  );

  const activeBuiltin = grouped.builtinOptions.find((item) => item.id === value) ?? null;
  const activeDomain = grouped.domainOptions.find((item) => item.presetId === value) ?? null;
  const isDomainActive = !isBuiltinPresetId(value);
  const isDraftOverridden = scope === 'draft' && Boolean(defaultPreset && value !== defaultPreset);
  const activeName = activeDomain?.name
    ?? activeBuiltin?.name
    ?? localizePresetLabel(value, undefined, locale);
  const activeDescription = activeDomain?.description ?? activeBuiltin?.description ?? '';
  const activeSkillCount = activeDomain
    ? (activeDomain.capabilities.dynamicSkillCount || activeDomain.capabilities.totalSkillCount)
    : 0;

  useEffect(() => {
    if (disabled || locked) {
      setOpen(false);
    }
  }, [disabled, locked]);

  useEffect(() => {
    if (!open || disabled || locked) return;
    const rafId = requestAnimationFrame(() => {
      focusPopoverItemOnOpen(popoverRef.current, MODE_MENU_ITEM_SELECTOR);
    });
    const onPointerDown = (event: MouseEvent) => {
      handlePopoverOutsidePointerDown(event, {
        panel: popoverRef.current,
        trigger: triggerRef.current,
        onClose: () => setOpen(false),
      });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      handlePopoverMenuKeyDown(event, {
        container: popoverRef.current,
        trigger: triggerRef.current,
        onClose: () => setOpen(false),
        selector: MODE_MENU_ITEM_SELECTOR,
      });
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
      cancelAnimationFrame(rafId);
      document.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, disabled, locked, openUp]);

  const scopeHint = scope === 'draft'
    ? (isEn
        ? 'Overrides this draft card only without changing canvas default mode'
        : '仅覆盖当前草稿卡，不影响画布默认模式')
    : scope === 'session'
      ? (isEn
          ? 'Switch freely on a blank session; locked after the first turn to preserve KV Cache'
          : '空白会话可自由切换，首轮发送后锁定以保护缓存')
      : (isEn
          ? 'Sets the default execution mode and isolated tool scope for new cards & sessions'
          : '决定新对话节点与新会话的默认模式与工具作用域');

  const triggerTooltip = activeDescription
    ? (isEn ? `${activeName}: ${activeDescription}` : `${activeName}：${activeDescription}`)
    : (isEn ? `Execution mode: ${activeName}` : `执行模式：${activeName}`);

  const closeAndFocusTrigger = () => {
    setOpen(false);
    restorePopoverTriggerFocus(triggerRef.current);
  };

  const openFromTrigger = () => {
    if (disabled || locked) return;
    if (triggerRef.current) {
      setCoords(computePopoverCoords(triggerRef.current, openUp));
      setPortalTarget(resolvePortalContainer(triggerRef.current));
    }
    setOpen(true);
  };

  const handleToggle = () => {
    if (disabled || locked) return;
    if (!open) {
      openFromTrigger();
    } else {
      closeAndFocusTrigger();
    }
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled || locked || isPopoverImeComposing(event)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        openFromTrigger();
      } else {
        focusPopoverItemOnOpen(popoverRef.current, MODE_MENU_ITEM_SELECTOR);
      }
    }
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    handlePopoverMenuKeyDown(event, {
      container: popoverRef.current,
      trigger: triggerRef.current,
      onClose: () => setOpen(false),
      selector: MODE_MENU_ITEM_SELECTOR,
    });
  };

  const handlePickPreset = (nextPresetId: string) => {
    onSelect(nextPresetId);
    closeAndFocusTrigger();
  };

  if (locked) {
    const lockTooltip = isEn
      ? `Locked to "${activeName}" after the first turn to preserve KV Cache; start a new session to switch modes.`
      : `首轮对话后已锁定执行模式为「${activeName}」以保护 KV Cache；请新建会话切换模式。`;
    return (
      <div
        className={`wb-dm-lock-wrap nodrag nopan${compact ? ' is-compact' : ''}`}
        data-domain-mode-scope={scope}
        data-session-preset-locked="true"
        data-session-locked-preset={value}
      >
        <span
          className={`wb-dm-lock-pill${isDomainActive ? ' is-domain' : ''}`}
          data-tooltip={lockTooltip}
          aria-label={lockTooltip}
        >
          {isDomainActive ? <span className="wb-dm-dot is-on" aria-hidden="true" /> : null}
          <Icon name="lock" size={11} />
          <span className="wb-dm-lock-name">{activeName}</span>
          <span className="wb-dm-lock-tag">{isEn ? 'Locked' : '已锁定'}</span>
        </span>
        {onStartNewSession && !disabled ? (
          <button
            type="button"
            className="wb-dm-lock-switch-btn"
            data-session-new-to-switch-mode=""
            onClick={(event) => {
              event.stopPropagation();
              onStartNewSession();
            }}
          >
            {isEn ? 'New session to switch' : '新建会话切换模式'}
          </button>
        ) : null}
      </div>
    );
  }

  const hasInstalledDomainModes = grouped.domainOptions.length > 0;

  const builtinGroupNode = (
    <div
      className="wb-dm-group"
      role="group"
      aria-label={isEn ? 'Built-in general modes' : '内置通用模式'}
      data-domain-mode-group="builtin"
    >
      <div className="wb-dm-group-title">{isEn ? 'Built-in general modes' : '内置通用模式'}</div>
      {grouped.builtinOptions.map((item) => {
        const isSelected = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="menuitemradio"
            aria-checked={isSelected}
            className={`wb-dm-option${isSelected ? ' is-selected' : ''}`}
            data-domain-mode-option={item.id}
            data-domain-mode-kind="builtin"
            onClick={() => handlePickPreset(item.id)}
          >
            <div className="wb-dm-option-top">
              <span className="wb-dm-option-name">{item.name}</span>
              {isSelected ? (
                <span className="wb-dm-option-current">{isEn ? 'Active' : '当前'}</span>
              ) : null}
            </div>
            {item.description ? (
              <div className="wb-dm-option-desc is-single-line" data-tooltip={item.description}>
                {item.description}
              </div>
            ) : null}
          </button>
        );
      })}
    </div>
  );

  const domainGroupNode = (
    <div
      className="wb-dm-group"
      role="group"
      aria-label={isEn ? 'Installed domain pack modes' : '已安装领域包模式'}
      data-domain-mode-group="domain"
    >
      <div className="wb-dm-group-title">{isEn ? 'Installed domain pack modes' : '已安装领域包模式'}</div>
      {hasInstalledDomainModes ? grouped.domainOptions.map((dm) => {
        const isSelected = dm.presetId === value;
        const capSummary = formatDomainModeCapabilityBadges(dm.capabilities, locale);
        const baseLabel = dm.basePreset === 'ptc'
          ? (isEn ? 'Based on PTC' : '基于 PTC 模式')
          : (isEn ? 'Based on Standard' : '基于标准模式');
        return (
          <button
            key={dm.presetId}
            type="button"
            role="menuitemradio"
            aria-checked={isSelected}
            className={`wb-dm-option is-domain${isSelected ? ' is-selected' : ''}`}
            data-domain-mode-option={dm.presetId}
            data-domain-mode-kind="domain"
            onClick={() => handlePickPreset(dm.presetId)}
          >
            <div className="wb-dm-option-top">
              <span className="wb-dm-option-name">
                <span className="wb-dm-dot is-on" aria-hidden="true" />
                <span>{dm.name}</span>
              </span>
              {isSelected ? (
                <span className="wb-dm-option-current">{isEn ? 'Active' : '当前'}</span>
              ) : (
                <span className="wb-dm-option-base">{baseLabel}</span>
              )}
            </div>
            {dm.description ? (
              <div className="wb-dm-option-desc">{dm.description}</div>
            ) : null}
            <div
              className="wb-dm-metrics"
              data-domain-mode-capabilities={dm.presetId}
              aria-label={capSummary.inlineSummary}
            >
              {capSummary.pills.map((pill) => (
                <span key={pill} className="wb-dm-metric-pill">{pill}</span>
              ))}
            </div>
          </button>
        );
      }) : (
        <div className="wb-dm-empty" data-domain-mode-empty="">
          {isEn
            ? 'No domain pack modes installed. Import a local .phytorypack in Settings.'
            : '暂未安装领域包模式；可在「设置」导入本地 .phytorypack。'}
        </div>
      )}
    </div>
  );

  const popoverBody = (
    <div
      ref={popoverRef}
      id={menuId}
      className={`wb-portal-popover wb-dm-popover nodrag nopan nowheel${openUp ? ' is-open-up' : ''}`}
      data-domain-mode-popover={scope}
      role="menu"
      aria-labelledby={triggerId}
      style={coords ? {
        left: coords.left,
        ...(coords.top !== undefined ? { top: coords.top } : {}),
        ...(coords.bottom !== undefined ? { bottom: coords.bottom } : {}),
      } : undefined}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={handleMenuKeyDown}
    >
      <div className="wb-dm-pop-head">
        <div className="min-w-0">
          <div className="wb-dm-pop-title">{isEn ? 'Execution Mode' : '执行模式'}</div>
          <div className="wb-dm-pop-sub">{scopeHint}</div>
        </div>
        <button
          type="button"
          className="wb-dm-pop-close"
          aria-label={isEn ? 'Close mode menu' : '关闭模式菜单'}
          onClick={closeAndFocusTrigger}
        >
          ×
        </button>
      </div>

      <div className="wb-dm-pop-scroll">
        {hasInstalledDomainModes ? (
          <>
            {domainGroupNode}
            <hr className="wb-dm-sep" />
            {builtinGroupNode}
          </>
        ) : (
          <>
            {builtinGroupNode}
            <hr className="wb-dm-sep" />
            {domainGroupNode}
          </>
        )}
      </div>

      {isDraftOverridden && defaultPreset ? (
        <div className="wb-dm-pop-foot">
          <button
            type="button"
            className="wb-dm-reset-btn"
            data-draft-preset-reset=""
            onClick={() => handlePickPreset(defaultPreset)}
          >
            {isEn
              ? `Follow canvas default (${localizePresetLabel(defaultPreset, undefined, locale)})`
              : `恢复跟随画布默认（${localizePresetLabel(defaultPreset, undefined, locale)}）`}
          </button>
        </div>
      ) : null}
    </div>
  );

  const triggerDataAttrs: Record<string, string | undefined> = {
    'data-domain-mode-trigger': scope,
    'data-domain-mode-active': value,
    ...(scope === 'toolbar' ? { 'data-toolbar-preset-select': '' } : {}),
    ...(scope === 'draft' ? { 'data-draft-preset-select': '' } : {}),
    ...(scope === 'session' ? { 'data-session-preset-select': '', 'data-session-preset-locked': 'false' } : {}),
  };

  return (
    <div className="wb-dm-anchor nodrag nopan" data-domain-mode-scope={scope}>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className={`wb-dm-trigger${isDomainActive ? ' is-domain' : ''}${compact ? ' is-compact' : ''}${open ? ' is-open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={isEn ? `Execution mode: ${activeName}` : `执行模式：${activeName}`}
        data-tooltip={open ? undefined : triggerTooltip}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation();
          handleToggle();
        }}
        onKeyDown={handleTriggerKeyDown}
        {...triggerDataAttrs}
      >
        {isDomainActive ? <span className="wb-dm-dot is-on" aria-hidden="true" /> : null}
        <span className="wb-dm-trigger-label">{activeName}</span>
        {isDomainActive && activeSkillCount > 0 ? (
          <span className="wb-dm-count-chip" data-domain-mode-skill-count={activeSkillCount}>
            {isEn ? `${activeSkillCount} skills` : `${activeSkillCount} 技能`}
          </span>
        ) : null}
        {isDraftOverridden ? (
          <span className="wb-dm-override-tag" data-draft-preset-override-tag="">
            {isEn ? 'Card' : '单卡'}
          </span>
        ) : null}
        <Icon name="chevron-down" size={11} className="wb-dm-trigger-chevron" />
      </button>

      {open && !disabled
        ? (portalTarget && coords ? createPortal(popoverBody, portalTarget) : popoverBody)
        : null}
    </div>
  );
}
