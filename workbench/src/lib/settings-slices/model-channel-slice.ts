/**
 * Settings Domain Slice 2: Model Catalog, Execution Channel & Model Connection (ADR-0010 / ADR-0014).
 *
 * Consumes `HostEnvironmentPort.catalog` and preserves the single canonical
 * model-ID boundary (`toCanvasModelId` / `toSettingsModelId`).
 */
import { useEffect, useMemo } from 'react';
import { toCanvasModelId, toSettingsModelId } from '../dsh-model-id.ts';
import {
  localizeReasoningEffortLabel,
  localizeReasoningEffortOption,
  reconcileReasoningEffort,
  resolveModelCatalogEntry,
  shortModelDisplayName,
  type ResolvedModelCatalogEntry,
} from '../execution-channel.ts';
import type { HostModel, HostModelCatalog, HostModelReasoningEffort } from '../host-bridge.ts';
import {
  getDefaultHostEnvironmentPort,
  useHostModelCatalog,
  type HostEnvironmentPort,
  type HostModelCatalogSnapshot,
} from '../host-environment-port.ts';
import { DEFAULT_AGENT_MODEL, type WorkbenchLocale } from '../settings.ts';

export interface ModelChannelViewModel {
  readonly modelCatalog: HostModelCatalog;
  readonly modelOptions: readonly HostModel[];
  readonly overrideOptions: readonly HostModel[];
  readonly selectedModel: string;
  readonly hasSelectedInCatalog: boolean;
  readonly resolvedHostDefault: ResolvedModelCatalogEntry;
  readonly resolvedEntry: ResolvedModelCatalogEntry;
  readonly localizedEfforts: readonly HostModelReasoningEffort[];
  readonly effectiveReasoningEffort: string;
  readonly defaultEffortLabel: string | null;
}

export interface ModelChannelSelectionChange {
  readonly nextCanvasId: string;
  readonly settingsModelId: string;
  readonly nextReasoningEffort: string;
  readonly shouldUpdateReasoningEffort: boolean;
}

export function formatSettingsModelOptionLabel(
  model: HostModel,
  resolvedDefault: ResolvedModelCatalogEntry,
  catalog: HostModelCatalog,
  locale: WorkbenchLocale,
): string {
  if (model.id === DEFAULT_AGENT_MODEL) {
    const base = locale === 'en' ? 'Host default model' : '宿主默认模型';
    const defaultName = resolvedDefault.model
      ? shortModelDisplayName(resolvedDefault.model, locale)
      : (catalog.defaultSelection?.model ? shortModelDisplayName(catalog.defaultSelection.model, locale) : null);
    if (!defaultName) return base;
    return locale === 'en' ? `${base} (${defaultName})` : `${base}（${defaultName}）`;
  }
  const trimmedName = model.name.trim();
  if (!trimmedName || trimmedName === model.id) return model.id;
  if (model.providerName && !trimmedName.includes(model.providerName)) {
    return `${trimmedName} · ${model.providerName}`;
  }
  return trimmedName;
}

export function deriveModelChannelViewModel(input: {
  snapshot: HostModelCatalogSnapshot;
  agentModel: string;
  agentReasoningEffort: string;
  locale: WorkbenchLocale;
}): ModelChannelViewModel {
  const { snapshot, agentModel, agentReasoningEffort, locale } = input;
  const modelCatalog = snapshot.catalog;
  const modelOptions = modelCatalog.models;
  const selectedModel = toCanvasModelId(agentModel);
  const hasSelectedInCatalog = modelOptions.some((model) => model.id === selectedModel);
  const resolvedHostDefault = resolveModelCatalogEntry(DEFAULT_AGENT_MODEL, modelCatalog);
  const resolvedEntry = resolveModelCatalogEntry(selectedModel, modelCatalog);
  const localizedEfforts = resolvedEntry.efforts.map((effort) => localizeReasoningEffortOption(effort, locale));
  const effectiveReasoningEffort = reconcileReasoningEffort(agentReasoningEffort, resolvedEntry);
  const defaultEffortFallbackName = resolvedEntry.defaultEffort
    ? resolvedEntry.efforts.find((item) => item.id === resolvedEntry.defaultEffort)?.name
    : undefined;
  const defaultEffortLabel = resolvedEntry.defaultEffort
    ? localizeReasoningEffortLabel(resolvedEntry.defaultEffort, defaultEffortFallbackName, locale)
    : null;
  const overrideOptions = modelCatalog.models.filter((entry) => entry.id !== DEFAULT_AGENT_MODEL);

  return {
    modelCatalog,
    modelOptions,
    overrideOptions,
    selectedModel,
    hasSelectedInCatalog,
    resolvedHostDefault,
    resolvedEntry,
    localizedEfforts,
    effectiveReasoningEffort,
    defaultEffortLabel,
  };
}

export function computeModelChannelSelection(input: {
  nextValue: string;
  currentEffort: string;
  catalog: HostModelCatalog;
}): ModelChannelSelectionChange {
  const nextCanvasId = toCanvasModelId(input.nextValue);
  const settingsModelId = toSettingsModelId(nextCanvasId);
  const nextResolved = resolveModelCatalogEntry(nextCanvasId, input.catalog);
  const nextReasoningEffort = reconcileReasoningEffort(input.currentEffort, nextResolved);
  return {
    nextCanvasId,
    settingsModelId,
    nextReasoningEffort,
    shouldUpdateReasoningEffort: nextReasoningEffort !== input.currentEffort,
  };
}

export function useModelChannelSettings(input: {
  agentModel: string;
  agentReasoningEffort: string;
  locale: WorkbenchLocale;
  env?: HostEnvironmentPort;
}): {
  snapshot: HostModelCatalogSnapshot;
  viewModel: ModelChannelViewModel;
  refreshModels: () => void;
  openModelConnection: (options?: { tab?: 'magpie' | 'deepseek' }) => boolean;
} {
  const env = input.env ?? getDefaultHostEnvironmentPort();
  const snapshot = useHostModelCatalog(env);

  useEffect(() => {
    env.runtime.clearLegacySecretStorage();
  }, [env]);

  const viewModel = useMemo(
    () => deriveModelChannelViewModel({
      snapshot,
      agentModel: input.agentModel,
      agentReasoningEffort: input.agentReasoningEffort,
      locale: input.locale,
    }),
    [snapshot, input.agentModel, input.agentReasoningEffort, input.locale],
  );

  return {
    snapshot,
    viewModel,
    refreshModels: () => {
      void env.catalog.refreshModelCatalog();
    },
    openModelConnection: (options) => env.catalog.openModelConnection(options),
  };
}
