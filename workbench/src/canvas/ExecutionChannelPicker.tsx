import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  formatExecutionChannelTrigger,
  localizeReasoningEffortLabel,
  localizeReasoningEffortOption,
  reconcileReasoningEffort,
  resolveModelCatalogEntry,
  shortModelDisplayName,
} from '../lib/execution-channel.ts';
import { toCanvasModelId } from '../lib/dsh-model-id.ts';
import { getModelHealth, subscribeModelHealth } from '../lib/dsh-model-health.ts';
import type { HostModel, HostModelCatalog } from '../lib/host-bridge.ts';
import {
  computePopoverPosition,
  handlePopoverOutsidePointerDown,
  isPopoverImeComposing,
  resolvePortalContainer,
  restorePopoverTriggerFocus,
  type FocusableElementLike,
  type PopoverCoords,
} from '../lib/popover-menu.ts';
import { DEFAULT_AGENT_MODEL, type WorkbenchLocale } from '../lib/settings.ts';
import { Icon } from './icons.tsx';

export interface ExecutionChannelPickerProps {
  catalog: HostModelCatalog;
  modelId: string;
  reasoningEffort: string;
  locale: WorkbenchLocale;
  disabled?: boolean;
  onSelectModel: (modelId: string, nextEffort: string) => void;
  onSelectReasoningEffort: (effort: string) => void;
}

const POPOVER_WIDTH = 320;
const POPOVER_ESTIMATED_HEIGHT = 340;

export interface ExecutionChannelFocusContainerLike {
  querySelector: (selector: string) => unknown;
}

/**
 * Focus the search input when shown, otherwise the currently active model
 * option, falling back to the first enabled model or reasoning effort option.
 */
export function focusExecutionChannelPopoverOnOpen(
  container: ExecutionChannelFocusContainerLike | null | undefined,
): FocusableElementLike | null {
  if (!container) return null;
  const selectors = [
    'input[data-channel-model-search]:not([disabled])',
    '.wb-channel-model-item[aria-pressed="true"]:not([disabled])',
    '.wb-channel-model-item:not([disabled])',
    '.wb-channel-effort-pill[aria-pressed="true"]:not([disabled])',
    '.wb-channel-effort-pill:not([disabled])',
  ];
  for (const selector of selectors) {
    const candidate = container.querySelector(selector);
    if (
      typeof candidate === 'object'
      && candidate !== null
      && typeof (candidate as FocusableElementLike).focus === 'function'
    ) {
      const target = candidate as FocusableElementLike;
      target.focus({ preventScroll: true });
      return target;
    }
  }
  return null;
}

let modelHealthVersion = 0;
let modelHealthVersionSubscribed = false;

function subscribeModelHealthVersion(listener: () => void): () => void {
  if (!modelHealthVersionSubscribed) {
    modelHealthVersionSubscribed = true;
    subscribeModelHealth(() => {
      modelHealthVersion += 1;
    });
  }
  return subscribeModelHealth(listener);
}

function getModelHealthVersion(): number {
  return modelHealthVersion;
}

function computePopoverAnchor(button: HTMLButtonElement): PopoverCoords {
  return computePopoverPosition(
    button.getBoundingClientRect(),
    { width: window.innerWidth, height: window.innerHeight },
    {
      panelWidth: POPOVER_WIDTH,
      estimatedHeight: POPOVER_ESTIMATED_HEIGHT,
      align: 'start',
      flipMode: 'bottom',
    },
  );
}

export function ExecutionChannelPicker({
  catalog,
  modelId,
  reasoningEffort,
  locale,
  disabled = false,
  onSelectModel,
  onSelectReasoningEffort,
}: ExecutionChannelPickerProps) {
  const [open, setOpen] = useState(false);
  const [anchorRect, setAnchorRect] = useState<PopoverCoords | null>(null);
  const [portalTarget, setPortalTarget] = useState<ShadowRoot | HTMLElement | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const normalizedModelId = toCanvasModelId(modelId);
  const resolvedEntry = useMemo(
    () => resolveModelCatalogEntry(normalizedModelId, catalog),
    [normalizedModelId, catalog],
  );
  const hostDefaultEntry = useMemo(
    () => resolveModelCatalogEntry(DEFAULT_AGENT_MODEL, catalog),
    [catalog],
  );
  const defaultSelection = catalog.defaultSelection ?? catalog.default ?? null;
  const reconciledEffort = useMemo(
    () => reconcileReasoningEffort(reasoningEffort, resolvedEntry),
    [reasoningEffort, resolvedEntry],
  );
  const localizedEfforts = useMemo(
    () => resolvedEntry.efforts.map((effort) => localizeReasoningEffortOption(effort, locale)),
    [resolvedEntry.efforts, locale],
  );

  const healthVersion = useSyncExternalStore(
    subscribeModelHealthVersion,
    getModelHealthVersion,
    () => 0,
  );
  const healthTargetId = resolvedEntry.model?.id ?? normalizedModelId;
  const activeModelHealth = healthVersion >= 0 ? getModelHealth(healthTargetId) : null;

  useEffect(() => {
    if (disabled) {
      setOpen(false);
      setSearchQuery('');
    }
  }, [disabled]);

  useEffect(() => {
    if (!open || disabled) return;
    const rafId = requestAnimationFrame(() => {
      focusExecutionChannelPopoverOnOpen(popoverRef.current);
    });
    const onPointerDown = (event: MouseEvent) => {
      handlePopoverOutsidePointerDown(event, {
        panel: popoverRef.current,
        trigger: triggerRef.current,
        onClose: () => {
          setOpen(false);
          setSearchQuery('');
        },
      });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isPopoverImeComposing(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      setSearchQuery('');
      restorePopoverTriggerFocus(triggerRef.current);
    };
    const onResize = () => {
      if (triggerRef.current) {
        setAnchorRect(computePopoverAnchor(triggerRef.current));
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
  }, [open, disabled]);

  const nonDefaultModels = useMemo(
    () => catalog.models.filter((item) => item && item.id !== DEFAULT_AGENT_MODEL),
    [catalog.models],
  );

  const defaultSubtitle = useMemo(() => {
    if (hostDefaultEntry.model) {
      const name = shortModelDisplayName(hostDefaultEntry.model, locale);
      const provider = (hostDefaultEntry.model.providerName || hostDefaultEntry.model.provider || '').trim();
      return provider ? `${name} · ${provider}` : name;
    }
    if (defaultSelection?.model) {
      const name = shortModelDisplayName(defaultSelection.model, locale);
      const provider = (defaultSelection.provider || '').trim();
      return provider ? `${name} · ${provider}` : name;
    }
    return '';
  }, [hostDefaultEntry.model, defaultSelection, locale]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const showSearch = nonDefaultModels.length > 4;

  const showHostDefaultOption = useMemo(() => {
    if (!normalizedQuery) return true;
    const haystack = [
      '宿主默认模型',
      'host default model',
      DEFAULT_AGENT_MODEL,
      defaultSubtitle,
    ].join(' ').toLowerCase();
    return haystack.includes(normalizedQuery);
  }, [normalizedQuery, defaultSubtitle]);

  const groupedModels = useMemo(() => {
    const groups = new Map<string, HostModel[]>();
    const fallbackProvider = locale === 'en' ? 'Other' : '其他';
    for (const model of nonDefaultModels) {
      const shortName = shortModelDisplayName(model, locale);
      if (normalizedQuery) {
        const haystack = [
          model.name,
          shortName,
          model.providerName ?? '',
          model.provider,
          model.id,
        ].join(' ').toLowerCase();
        if (!haystack.includes(normalizedQuery)) continue;
      }
      const groupName = (model.providerName || model.provider || fallbackProvider).trim() || fallbackProvider;
      const bucket = groups.get(groupName);
      if (bucket) bucket.push(model);
      else groups.set(groupName, [model]);
    }
    return [...groups.entries()];
  }, [nonDefaultModels, normalizedQuery, locale]);

  const hasCustomUnlistedSelection = normalizedModelId !== DEFAULT_AGENT_MODEL
    && !nonDefaultModels.some((item) => toCanvasModelId(item.id) === normalizedModelId)
    && (!normalizedQuery || normalizedModelId.toLowerCase().includes(normalizedQuery));

  const triggerLabel = formatExecutionChannelTrigger({
    modelId: normalizedModelId,
    reasoningEffort,
    catalog,
    locale,
  });

  const defaultEffortLabel = useMemo(() => {
    if (!resolvedEntry.defaultEffort) {
      return locale === 'en' ? 'Model default' : '模型默认';
    }
    const defaultEffortEntry = resolvedEntry.efforts.find(
      (item) => item.id === resolvedEntry.defaultEffort,
    );
    const localizedDefault = localizeReasoningEffortLabel(
      resolvedEntry.defaultEffort,
      defaultEffortEntry?.name,
      locale,
    );
    return locale === 'en' ? `Default (${localizedDefault})` : `默认（${localizedDefault}）`;
  }, [resolvedEntry.defaultEffort, resolvedEntry.efforts, locale]);

  const fullTooltipText = useMemo(() => {
    const parts: string[] = [];
    if (resolvedEntry.isHostDefault) {
      parts.push(
        defaultSubtitle
          ? (locale === 'en' ? `Host default model (${defaultSubtitle})` : `宿主默认模型（${defaultSubtitle}）`)
          : (locale === 'en' ? 'Host default model' : '宿主默认模型'),
      );
    } else if (resolvedEntry.model) {
      const name = shortModelDisplayName(resolvedEntry.model, locale);
      const provider = (resolvedEntry.model.providerName || resolvedEntry.model.provider || '').trim();
      parts.push(provider ? `${name} · ${provider}` : name);
    } else {
      parts.push(normalizedModelId);
    }
    if (resolvedEntry.supportsReasoning) {
      if (reconciledEffort) {
        const effortEntry = resolvedEntry.efforts.find((item) => item.id === reconciledEffort);
        const effortLabel = localizeReasoningEffortLabel(reconciledEffort, effortEntry?.name, locale);
        parts.push(locale === 'en' ? `Reasoning: ${effortLabel}` : `推理强度：${effortLabel}`);
      } else {
        parts.push(locale === 'en' ? `Reasoning: ${defaultEffortLabel}` : `推理强度：${defaultEffortLabel}`);
      }
    }
    if (activeModelHealth && activeModelHealth.status !== 'ok') {
      parts.push(
        activeModelHealth.reason
          ?? (activeModelHealth.status === 'rate_limited'
            ? (locale === 'en' ? 'Recently rate limited' : '近期限流')
            : (locale === 'en' ? 'Recent error' : '近期异常')),
      );
    }
    return parts.join(' · ');
  }, [
    resolvedEntry,
    defaultSubtitle,
    normalizedModelId,
    reconciledEffort,
    defaultEffortLabel,
    activeModelHealth,
    locale,
  ]);

  const closeAndFocusTrigger = () => {
    setOpen(false);
    setSearchQuery('');
    restorePopoverTriggerFocus(triggerRef.current);
  };

  const openFromTrigger = () => {
    if (disabled) return;
    if (triggerRef.current) {
      setAnchorRect(computePopoverAnchor(triggerRef.current));
      setPortalTarget(resolvePortalContainer(triggerRef.current));
      setSearchQuery('');
    }
    setOpen(true);
  };

  const handleToggle = () => {
    if (disabled) return;
    if (!open) {
      openFromTrigger();
    } else {
      closeAndFocusTrigger();
    }
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled || isPopoverImeComposing(event)) return;
    if (event.key === 'ArrowDown' && !open) {
      event.preventDefault();
      openFromTrigger();
    }
  };

  const handlePickModel = (nextModelId: string) => {
    const nextResolved = resolveModelCatalogEntry(nextModelId, catalog);
    const nextEffort = reconcileReasoningEffort(reasoningEffort, nextResolved);
    onSelectModel(nextModelId, nextEffort);
    closeAndFocusTrigger();
  };

  const handlePickEffort = (nextEffort: string) => {
    onSelectReasoningEffort(nextEffort);
    closeAndFocusTrigger();
  };

  const hasVisibleModelResults = showHostDefaultOption || groupedModels.length > 0 || hasCustomUnlistedSelection;

  return (
    <div className="wb-channel-picker nodrag nopan">
      <button
        ref={triggerRef}
        type="button"
        className={`wb-channel-trigger${open ? ' is-open' : ''}`}
        data-toolbar-channel-trigger=""
        data-toolbar-model-trigger=""
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={locale === 'en' ? `Default model and reasoning effort: ${triggerLabel}` : `默认模型与推理强度：${triggerLabel}`}
        data-tooltip={open ? undefined : fullTooltipText}
        disabled={disabled}
        onClick={handleToggle}
        onKeyDown={handleTriggerKeyDown}
      >
        {activeModelHealth && activeModelHealth.status !== 'ok' ? (
          <span
            className={`wb-channel-health-dot is-${activeModelHealth.status === 'rate_limited' ? 'rate-limited' : 'error'}`}
            aria-hidden="true"
          />
        ) : null}
        <span className="wb-channel-trigger-label">{triggerLabel}</span>
        <Icon name="chevron-down" size={12} className="wb-channel-trigger-chevron" />
      </button>
      {open && !disabled && anchorRect && portalTarget ? createPortal(
        <div
          ref={popoverRef}
          className="wb-portal-popover wb-channel-popover nodrag nopan nowheel"
          data-toolbar-channel-popover=""
          role="dialog"
          aria-label={locale === 'en' ? 'Default model and reasoning effort' : '默认模型与推理强度'}
          style={{
            left: anchorRect.left,
            ...(anchorRect.top !== undefined ? { top: anchorRect.top } : {}),
            ...(anchorRect.bottom !== undefined ? { bottom: anchorRect.bottom } : {}),
          }}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="wb-channel-section wb-channel-effort-section" data-channel-effort-section="">
            <div className="wb-channel-section-title">
              <Icon name="sliders" size={12} />
              <span>{locale === 'en' ? 'Reasoning effort' : '推理强度'}</span>
            </div>
            {resolvedEntry.supportsReasoning ? (
              <div
                className="wb-channel-effort-pills"
                role="group"
                aria-label={locale === 'en' ? 'Reasoning effort' : '推理强度'}
              >
                <button
                  type="button"
                  className={`wb-channel-effort-pill${reconciledEffort === '' ? ' is-active' : ''}`}
                  data-channel-effort-option=""
                  aria-pressed={reconciledEffort === ''}
                  disabled={disabled}
                  onClick={() => handlePickEffort('')}
                >
                  {defaultEffortLabel}
                </button>
                {localizedEfforts.map((effort) => (
                  <button
                    key={effort.id}
                    type="button"
                    className={`wb-channel-effort-pill${reconciledEffort === effort.id ? ' is-active' : ''}`}
                    data-channel-effort-option={effort.id}
                    aria-pressed={reconciledEffort === effort.id}
                    data-tooltip={effort.description || undefined}
                    disabled={disabled}
                    onClick={() => handlePickEffort(effort.id)}
                  >
                    {effort.name || effort.id}
                  </button>
                ))}
              </div>
            ) : (
              <div className="wb-channel-effort-hint" data-channel-effort-unsupported="">
                {locale === 'en' ? 'Current model does not support adjusting reasoning effort' : '当前模型不支持调节推理强度'}
              </div>
            )}
          </div>
          <div className="wb-channel-section wb-channel-model-section" data-channel-model-section="">
            {showSearch ? (
              <div className="wb-channel-search-wrap">
                <Icon name="search" size={13} />
                <input
                  type="search"
                  className="wb-channel-search-input"
                  data-channel-model-search=""
                  aria-label={locale === 'en' ? 'Search models' : '搜索模型'}
                  placeholder={locale === 'en' ? 'Filter by model or provider…' : '按模型名或 Provider 筛选…'}
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                />
              </div>
            ) : null}
            <div className="wb-channel-model-list">
              {showHostDefaultOption ? (
                <button
                  type="button"
                  className={`wb-channel-model-item wb-channel-model-item--default${normalizedModelId === DEFAULT_AGENT_MODEL ? ' is-active' : ''}`}
                  data-channel-model-option={DEFAULT_AGENT_MODEL}
                  aria-pressed={normalizedModelId === DEFAULT_AGENT_MODEL}
                  disabled={disabled}
                  onClick={() => handlePickModel(DEFAULT_AGENT_MODEL)}
                >
                  <span className="wb-channel-model-main">
                    <span className="wb-channel-model-name">
                      {locale === 'en' ? 'Host default model' : '宿主默认模型'}
                    </span>
                    {defaultSubtitle ? (
                      <span className="wb-channel-model-sub">{defaultSubtitle}</span>
                    ) : null}
                  </span>
                  <span className="wb-channel-model-badges">
                    {hostDefaultEntry.supportsReasoning ? (
                      <span className="wb-channel-reasoning-badge">
                        {locale === 'en' ? 'Reasoning' : '推理'}
                      </span>
                    ) : null}
                    {normalizedModelId === DEFAULT_AGENT_MODEL ? (
                      <Icon name="check" size={13} className="wb-channel-check-icon" />
                    ) : null}
                  </span>
                </button>
              ) : null}
              {groupedModels.map(([groupName, items]) => (
                <div
                  key={groupName}
                  className="wb-channel-provider-group"
                  data-channel-provider-group={groupName}
                >
                  <div className="wb-channel-provider-label">{groupName}</div>
                  {items.map((model) => {
                    const modelCanvasId = toCanvasModelId(model.id);
                    const isSelected = normalizedModelId === modelCanvasId;
                    const health = healthVersion >= 0 ? getModelHealth(model.id) : null;
                    const hasReasoning = Boolean(
                      (Array.isArray(model.reasoning?.efforts) && model.reasoning.efforts.length > 0)
                      || (Array.isArray(model.efforts) && model.efforts.length > 0),
                    );
                    return (
                      <button
                        key={model.id}
                        type="button"
                        className={`wb-channel-model-item${isSelected ? ' is-active' : ''}`}
                        data-channel-model-option={model.id}
                        aria-pressed={isSelected}
                        disabled={disabled}
                        onClick={() => handlePickModel(model.id)}
                      >
                        <span className="wb-channel-model-main">
                          <span className="wb-channel-model-name">
                            {shortModelDisplayName(model, locale)}
                          </span>
                        </span>
                        <span className="wb-channel-model-badges">
                          {hasReasoning ? (
                            <span className="wb-channel-reasoning-badge">
                              {locale === 'en' ? 'Reasoning' : '推理'}
                            </span>
                          ) : null}
                          {health && health.status !== 'ok' ? (
                            <span
                              className={`wb-channel-health-badge is-${health.status === 'rate_limited' ? 'rate-limited' : 'error'}`}
                            >
                              {health.status === 'rate_limited'
                                ? (locale === 'en' ? 'Rate limited' : '近期限流')
                                : (locale === 'en' ? 'Error' : '近期异常')}
                            </span>
                          ) : null}
                          {isSelected ? (
                            <Icon name="check" size={13} className="wb-channel-check-icon" />
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))}
              {hasCustomUnlistedSelection ? (
                <div className="wb-channel-provider-group">
                  <div className="wb-channel-provider-label">
                    {locale === 'en' ? 'Current selection' : '当前已选'}
                  </div>
                  <button
                    type="button"
                    className="wb-channel-model-item is-active"
                    data-channel-model-option={normalizedModelId}
                    aria-pressed="true"
                    disabled={disabled}
                    onClick={() => handlePickModel(normalizedModelId)}
                  >
                    <span className="wb-channel-model-main">
                      <span className="wb-channel-model-name">{normalizedModelId}</span>
                    </span>
                    <span className="wb-channel-model-badges">
                      <Icon name="check" size={13} className="wb-channel-check-icon" />
                    </span>
                  </button>
                </div>
              ) : null}
              {!hasVisibleModelResults ? (
                <div className="wb-channel-empty">
                  {locale === 'en' ? 'No matching models' : '未找到匹配的模型'}
                </div>
              ) : null}
            </div>
          </div>
        </div>,
        portalTarget,
      ) : null}
    </div>
  );
}
