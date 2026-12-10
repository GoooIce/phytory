/**
 * Reusable submenu shell and inline editor sub-panels for `NodeContextMenu.tsx`.
 * Keeps ARIA menuitem/submenu contracts, IME-safe inline rename panels, and
 * execution-channel override selectors cohesive and free of duplication.
 */
import {
  useRef,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { isImeComposing } from '../lib/a11y.ts';
import type { getCanvasCopy } from '../lib/canvas-i18n.ts';
import type { ContextSubmenuId, SubmenuPlacementSide } from '../lib/context-menu-layout.ts';
import {
  localizePresetLabel,
  localizeReasoningEffortLabel,
  localizeReasoningEffortOption,
  reconcileReasoningEffort,
  resolveModelCatalogEntry,
  shortModelDisplayName,
} from '../lib/execution-channel.ts';
import type { DshPresetOption, HostModelCatalog } from '../lib/host-bridge.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import { Icon, type IconName } from './icons.tsx';

export type ContextMenuCopy = ReturnType<typeof getCanvasCopy>['contextMenu'];

export interface ContextSubmenuProps {
  submenuId: ContextSubmenuId;
  panelId: string;
  icon: IconName;
  label: string;
  submenuAriaLabel: string;
  open: boolean;
  position: { left: number; top: number; side: SubmenuPlacementSide };
  triggerRef: (el: HTMLButtonElement | null) => void;
  panelRef: (el: HTMLDivElement | null) => void;
  onTriggerMouseEnter: () => void;
  onTriggerClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  onPanelMouseEnter: () => void;
  onMouseLeave: () => void;
  children: ReactNode;
}

export function ContextSubmenu({
  submenuId,
  panelId,
  icon,
  label,
  submenuAriaLabel,
  open,
  position,
  triggerRef,
  panelRef,
  onTriggerMouseEnter,
  onTriggerClick,
  onPanelMouseEnter,
  onMouseLeave,
  children,
}: ContextSubmenuProps) {
  return (
    <div
      className="wb-menu-submenu-anchor"
      onMouseLeave={onMouseLeave}
    >
      <button
        ref={triggerRef}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={panelId}
        className="wb-menu-item wb-menu-submenu-trigger"
        data-menu-top-item=""
        data-menu-submenu-trigger={submenuId}
        onMouseEnter={onTriggerMouseEnter}
        onClick={onTriggerClick}
      >
        <Icon name={icon} />
        <span>{label}</span>
        <span className="wb-menu-submenu-caret" aria-hidden="true">
          <Icon name="chevron-right" size={12} />
        </span>
      </button>
      <div
        id={panelId}
        ref={panelRef}
        className="wb-menu wb-menu-submenu"
        role="menu"
        aria-label={submenuAriaLabel}
        data-menu-submenu={submenuId}
        data-submenu-side={open ? position.side : undefined}
        hidden={!open}
        style={open ? { left: position.left, top: position.top } : undefined}
        onMouseEnter={onPanelMouseEnter}
        onMouseLeave={onMouseLeave}
      >
        <div className="wb-menu-submenu-scroll">
          {children}
        </div>
      </div>
    </div>
  );
}

export type InlineTitlePanelVariant = 'thought' | 'alias' | 'frame';

export interface ContextMenuInlineTitlePanelProps {
  variant: InlineTitlePanelVariant;
  value: string;
  onChange: (next: string) => void;
  ariaLabel: string;
  placeholder: string;
  hint?: string;
  saveLabel: string;
  secondaryLabel?: string;
  onSave: () => void;
  onSecondary?: () => void;
  onCancel: () => void;
}

const INLINE_PANEL_ATTRS: Record<
  InlineTitlePanelVariant,
  { panel: string; input: string; save: string; secondary?: string }
> = {
  thought: {
    panel: 'data-node-title-menu-panel',
    input: 'data-node-title-menu-input',
    save: 'data-node-title-menu-save',
    secondary: 'data-node-title-menu-reset',
  },
  alias: {
    panel: 'data-node-alias-menu-panel',
    input: 'data-node-alias-menu-input',
    save: 'data-node-alias-menu-save',
    secondary: 'data-node-alias-menu-clear',
  },
  frame: {
    panel: 'data-frame-title-menu-panel',
    input: 'data-frame-title-menu-input',
    save: 'data-frame-title-menu-save',
  },
};

export function ContextMenuInlineTitlePanel({
  variant,
  value,
  onChange,
  ariaLabel,
  placeholder,
  hint,
  saveLabel,
  secondaryLabel,
  onSave,
  onSecondary,
  onCancel,
}: ContextMenuInlineTitlePanelProps) {
  const composingRef = useRef(false);
  const attrs = INLINE_PANEL_ATTRS[variant];

  return (
    <div
      className="wb-menu-sub wb-menu-title-panel"
      {...{ [attrs.panel]: '' }}
      onClick={(event) => event.stopPropagation()}
    >
      <input
        type="text"
        className="wb-menu-title-input"
        {...{ [attrs.input]: '' }}
        aria-label={ariaLabel}
        placeholder={placeholder}
        autoFocus
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={() => { composingRef.current = false; }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (isImeComposing(event, composingRef.current)) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            onSave();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            onCancel();
          }
        }}
      />
      {hint ? <div className="wb-menu-title-hint">{hint}</div> : null}
      <div className="wb-menu-title-actions">
        <button
          type="button"
          className="wb-toolbar-btn wb-toolbar-btn--primary wb-menu-override-btn"
          {...{ [attrs.save]: '' }}
          onClick={onSave}
        >
          {saveLabel}
        </button>
        {secondaryLabel && onSecondary && attrs.secondary ? (
          <button
            type="button"
            className="wb-toolbar-btn wb-menu-override-btn"
            {...{ [attrs.secondary]: '' }}
            onClick={onSecondary}
          >
            {secondaryLabel}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export interface ContextMenuChannelOverridePanelProps {
  locale: WorkbenchLocale;
  copy: ContextMenuCopy;
  presets: readonly DshPresetOption[];
  catalog: HostModelCatalog;
  presetDraft: string;
  modelDraft: string;
  effortDraft: string;
  onPresetChange: (next: string) => void;
  onModelChange: (nextModel: string, nextEffort: string) => void;
  onEffortChange: (next: string) => void;
  onApply: (resolvedSupportsReasoning: boolean, reconciledEffort: string) => void;
  onReset: () => void;
}

export function ContextMenuChannelOverridePanel({
  locale,
  copy,
  presets,
  catalog,
  presetDraft,
  modelDraft,
  effortDraft,
  onPresetChange,
  onModelChange,
  onEffortChange,
  onApply,
  onReset,
}: ContextMenuChannelOverridePanelProps) {
  const resolvedModel = resolveModelCatalogEntry(modelDraft, catalog);
  const reconciledEffort = reconcileReasoningEffort(effortDraft, resolvedModel);
  const localizedEfforts = resolvedModel.efforts.map((effort) =>
    localizeReasoningEffortOption(effort, locale),
  );
  const hostDefaultResolved = resolveModelCatalogEntry('harness/agent', catalog);
  const hostDefaultLabel = hostDefaultResolved.model
    ? shortModelDisplayName(hostDefaultResolved.model, locale)
    : ((catalog.defaultSelection ?? catalog.default)?.model
      ? shortModelDisplayName((catalog.defaultSelection ?? catalog.default)?.model, locale)
      : '');

  return (
    <div
      className="wb-menu-sub wb-menu-override-panel"
      data-node-override-panel=""
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wb-menu-override-title">{copy.overrideChannelTitle}</div>
      <div className="wb-menu-override-fields">
        {presets.length >= 2 ? (
          <label className="wb-menu-override-field">
            <span>{copy.overrideMode}</span>
            <select
              aria-label={copy.overrideModeAria}
              className="wb-menu-override-select"
              data-node-override-preset-select=""
              value={presetDraft}
              onChange={(event) => onPresetChange(event.target.value)}
            >
              {presets.map((item) => (
                <option key={item.id} value={item.id}>{item.name}</option>
              ))}
              {!presets.some((item) => item.id === presetDraft) ? (
                <option value={presetDraft}>{localizePresetLabel(presetDraft, undefined, locale)}</option>
              ) : null}
            </select>
          </label>
        ) : null}
        <label className="wb-menu-override-field">
          <span>{copy.overrideModel}</span>
          <select
            aria-label={copy.overrideModelAria}
            className="wb-menu-override-select"
            data-node-override-model-select=""
            value={modelDraft}
            onChange={(event) => {
              const nextModel = event.target.value;
              const nextResolved = resolveModelCatalogEntry(nextModel, catalog);
              onModelChange(nextModel, reconcileReasoningEffort(effortDraft, nextResolved));
            }}
          >
            {catalog.models.map((item) => (
              <option key={item.id} value={item.id}>
                {item.id === 'harness/agent' && hostDefaultLabel
                  ? copy.hostDefaultModel(hostDefaultLabel)
                  : (item.name || item.id)}
              </option>
            ))}
            {!catalog.models.some((item) => item.id === modelDraft) ? (
              <option value={modelDraft}>
                {modelDraft === 'harness/agent'
                  ? copy.hostDefaultModel(hostDefaultLabel || undefined)
                  : modelDraft}
              </option>
            ) : null}
          </select>
        </label>
        {resolvedModel.supportsReasoning ? (
          <label className="wb-menu-override-field">
            <span>{copy.overrideEffort}</span>
            <select
              aria-label={copy.overrideEffortAria}
              className="wb-menu-override-select"
              data-node-override-effort-select=""
              value={reconciledEffort}
              onChange={(event) => onEffortChange(event.target.value)}
            >
              <option value="">
                {resolvedModel.defaultEffort
                  ? copy.followDefaultEffort(localizeReasoningEffortLabel(
                    resolvedModel.defaultEffort,
                    resolvedModel.efforts.find((item) => item.id === resolvedModel.defaultEffort)?.name,
                    locale,
                  ))
                  : copy.followDefaultEffort()}
              </option>
              {localizedEfforts.map((effort) => (
                <option key={effort.id} value={effort.id}>{effort.name || effort.id}</option>
              ))}
            </select>
          </label>
        ) : null}
        <div className="wb-menu-override-actions">
          <button
            type="button"
            className="wb-toolbar-btn wb-menu-override-btn"
            data-node-override-apply=""
            onClick={() => onApply(resolvedModel.supportsReasoning, reconciledEffort)}
          >
            {copy.applyOverride}
          </button>
          <button
            type="button"
            className="wb-toolbar-btn wb-menu-override-btn"
            data-node-override-reset=""
            onClick={onReset}
          >
            {copy.resetCanvasDefault}
          </button>
        </div>
      </div>
    </div>
  );
}
