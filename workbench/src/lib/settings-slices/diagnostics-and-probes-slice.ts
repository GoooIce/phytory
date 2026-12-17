/**
 * Settings Domain Slice 5: Auto-Titling Selection, Fast Decision Engine Probes
 * & Host Diagnostics Controllers (ADR-0013 / ADR-0024 / ADR-0037).
 *
 * Redacted `/audit` ledgers are retired under ADR-0037; only live Magpie
 * decision-model discovery probing and host diagnostics remain.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { toCanvasModelId } from '../dsh-model-id.ts';
import { shortModelDisplayName, type ResolvedModelCatalogEntry } from '../execution-channel.ts';
import type {
  FastDecisionFetchResult,
  FastDecisionModelDescriptor,
  FastDecisionModelsSnapshot,
  HostModel,
  HostModelCatalog,
} from '../host-bridge.ts';
import {
  getDefaultHostEnvironmentPort,
  type HostDiagnosticsSnapshot,
  type HostEnvironmentPort,
} from '../host-environment-port.ts';
import {
  DEFAULT_AGENT_MODEL,
  DEFAULT_AUTO_TITLE_MODEL,
  DEFAULT_CARD_VIEW_FALLBACK_MODEL,
  normalizeAutoTitleModel,
  normalizeCardViewCustomEndpoint,
  normalizeCardViewFallbackModel,
  type FastDecisionStrategy,
  type WorkbenchLocale,
} from '../settings.ts';

// ── Strategy Options & Endpoint Formatting ───────────────────────────────────

export const FAST_DECISION_STRATEGY_OPTIONS: ReadonlyArray<{
  value: FastDecisionStrategy;
  labelZh: string;
  labelEn: string;
}> = [
  { value: 'auto', labelZh: '自动优选（Magpie 优先，自动回退）', labelEn: 'Auto (Magpie first, fallback)' },
  { value: 'magpie_only', labelZh: '仅用 Magpie 决策模型', labelEn: 'Magpie decision model only' },
  { value: 'custom_systemone', labelZh: '独立 System One 端点', labelEn: 'Custom System One endpoint' },
];

export function formatFastDecisionEndpointOrigin(endpoint: string): string | null {
  const normalized = normalizeCardViewCustomEndpoint(endpoint);
  if (!normalized) return null;
  try {
    return new URL(normalized).origin;
  } catch {
    return null;
  }
}

// ── Pure Derivations ─────────────────────────────────────────────────────────

export function deriveAutoTitlingSelection(input: {
  autoTitleModel: string;
  modelCatalog: HostModelCatalog;
  resolvedHostDefault: ResolvedModelCatalogEntry;
  locale: WorkbenchLocale;
}): {
  overrideOptions: readonly HostModel[];
  selectedCanvasModel: string;
  hasSelectedInCatalog: boolean;
  defaultOptionLabel: string;
} {
  const { autoTitleModel, modelCatalog, resolvedHostDefault, locale } = input;
  const overrideOptions = modelCatalog.models.filter((entry) => entry.id !== DEFAULT_AGENT_MODEL);
  const normalized = normalizeAutoTitleModel(autoTitleModel);
  const selectedCanvasModel = !normalized
    ? DEFAULT_AUTO_TITLE_MODEL
    : (() => {
        const canvasId = toCanvasModelId(normalized);
        return canvasId === DEFAULT_AGENT_MODEL ? DEFAULT_AUTO_TITLE_MODEL : canvasId;
      })();
  const hasSelectedInCatalog = selectedCanvasModel === DEFAULT_AUTO_TITLE_MODEL
    || overrideOptions.some((entry) => entry.id === selectedCanvasModel);
  const defaultShortName = resolvedHostDefault.model
    ? shortModelDisplayName(resolvedHostDefault.model, locale)
    : (modelCatalog.defaultSelection?.model ? shortModelDisplayName(modelCatalog.defaultSelection.model, locale) : null);
  const defaultOptionLabel = locale === 'en'
    ? (defaultShortName ? `Follow host default model (lowest effort · ${defaultShortName})` : 'Follow host default model (lowest effort)')
    : (defaultShortName ? `跟随宿主默认模型（最低推理强度 · ${defaultShortName}）` : '跟随宿主默认模型（最低推理强度）');

  return {
    overrideOptions,
    selectedCanvasModel,
    hasSelectedInCatalog,
    defaultOptionLabel,
  };
}

export interface FastDecisionRoutingDerivedState {
  readonly modelsData: FastDecisionModelsSnapshot | null;
  readonly magpieConnected: boolean;
  readonly decisionModels: readonly FastDecisionModelDescriptor[];
  readonly llmFallbackAvailable: boolean;
  readonly trimmedSelectedDecisionModel: string;
  readonly effectiveSelectedDecisionModel: string;
  readonly hasManualOverrideOutsideCatalog: boolean;
  readonly savedEndpointOrigin: string | null;
  readonly magpieTierState: { tone: 'ready' | 'warn' | 'muted'; label: string };
  readonly llmTierState: { tone: 'active' | 'muted'; label: string };
  readonly statusPill: { tone: 'native' | 'fallback' | 'local'; label: string };
  readonly overrideOptions: readonly HostModel[];
  readonly selectedFallbackCanvasModel: string;
  readonly hasSelectedFallbackInCatalog: boolean;
}

export function deriveFastDecisionRoutingState(input: {
  strategy: FastDecisionStrategy;
  decisionModel: string;
  fallbackModel: string;
  customEndpoint: string;
  modelsResult: FastDecisionFetchResult<FastDecisionModelsSnapshot> | null;
  modelCatalog: HostModelCatalog;
  locale: WorkbenchLocale;
}): FastDecisionRoutingDerivedState {
  const {
    strategy,
    decisionModel,
    fallbackModel,
    customEndpoint,
    modelsResult,
    modelCatalog,
    locale,
  } = input;

  const modelsData = modelsResult?.ok ? modelsResult.data : null;
  const magpieConnected = Boolean(modelsData?.magpieConnected);
  const decisionModels = modelsData?.decisionModels ?? [];
  const llmFallbackAvailable = Boolean(modelsData?.llmFallbackAvailable);

  const trimmedSelectedDecisionModel = decisionModel.trim();
  const effectiveSelectedDecisionModel = trimmedSelectedDecisionModel !== ''
    ? trimmedSelectedDecisionModel
    : (decisionModels[0]?.id ?? '');
  const hasManualOverrideOutsideCatalog = trimmedSelectedDecisionModel !== ''
    && !decisionModels.some((entry) => entry.id === trimmedSelectedDecisionModel);

  const savedEndpointOrigin = formatFastDecisionEndpointOrigin(customEndpoint);

  const magpieTierState: { tone: 'ready' | 'warn' | 'muted'; label: string } = decisionModels.length > 0
    ? {
        tone: 'ready',
        label: locale === 'en'
          ? `Ready · ${decisionModels.length} models`
          : `已就绪 · ${decisionModels.length} 个模型`,
      }
    : magpieConnected
      ? {
          tone: 'warn',
          label: locale === 'en' ? 'No decision models found' : '未探测到决策模型',
        }
      : {
          tone: 'muted',
          label: locale === 'en' ? 'Disconnected' : '未连接',
        };

  const magpieReadyForAuto = magpieConnected && (decisionModels.length > 0 || trimmedSelectedDecisionModel !== '');
  const llmTierState: { tone: 'active' | 'muted'; label: string } = (
    strategy === 'magpie_only' || strategy === 'custom_systemone'
  )
    ? { tone: 'muted', label: locale === 'en' ? 'Disabled' : '未启用' }
    : !magpieReadyForAuto && llmFallbackAvailable
      ? { tone: 'active', label: locale === 'en' ? 'Active' : '当前生效' }
      : { tone: 'muted', label: locale === 'en' ? 'Standby' : '待命' };

  const statusPill: { tone: 'native' | 'fallback' | 'local'; label: string } = strategy === 'custom_systemone'
    ? (savedEndpointOrigin
        ? { tone: 'native', label: locale === 'en' ? 'Standalone endpoint active' : '独立端点已激活' }
        : { tone: 'local', label: locale === 'en' ? 'Endpoint not configured' : '未配置端点' })
    : magpieReadyForAuto
      ? { tone: 'native', label: locale === 'en' ? 'Native decision active' : '原生快决策已激活' }
      : (strategy === 'auto' && llmFallbackAvailable)
        ? { tone: 'fallback', label: locale === 'en' ? 'Lightweight fallback ready' : '轻量兜底待命' }
        : { tone: 'local', label: locale === 'en' ? 'Fail-open standby' : '无阻断直通待命' };

  const overrideOptions = modelCatalog.models.filter((entry) => entry.id !== DEFAULT_AGENT_MODEL);
  const normalizedFallback = normalizeCardViewFallbackModel(fallbackModel);
  const selectedFallbackCanvasModel = !normalizedFallback
    ? DEFAULT_CARD_VIEW_FALLBACK_MODEL
    : (() => {
        const canvasId = toCanvasModelId(normalizedFallback);
        return canvasId === DEFAULT_AGENT_MODEL ? DEFAULT_CARD_VIEW_FALLBACK_MODEL : canvasId;
      })();
  const hasSelectedFallbackInCatalog = selectedFallbackCanvasModel === DEFAULT_CARD_VIEW_FALLBACK_MODEL
    || overrideOptions.some((entry) => entry.id === selectedFallbackCanvasModel);

  return {
    modelsData,
    magpieConnected,
    decisionModels,
    llmFallbackAvailable,
    trimmedSelectedDecisionModel,
    effectiveSelectedDecisionModel,
    hasManualOverrideOutsideCatalog,
    savedEndpointOrigin,
    magpieTierState,
    llmTierState,
    statusPill,
    overrideOptions,
    selectedFallbackCanvasModel,
    hasSelectedFallbackInCatalog,
  };
}

export function validateFastDecisionCustomEndpointInput(
  draft: string,
  locale: WorkbenchLocale,
): { ok: true; normalized: string } | { ok: false; error: string } {
  const trimmed = draft.trim();
  if (trimmed === '') {
    return { ok: true, normalized: '' };
  }
  const normalized = normalizeCardViewCustomEndpoint(trimmed);
  if (!normalized) {
    return {
      ok: false,
      error: locale === 'en'
        ? 'Enter a valid http(s) URL without embedded credentials or query strings (e.g. http://127.0.0.1:8094).'
        : '仅支持不含账号密码与查询参数的 http(s) 地址（例如 http://127.0.0.1:8094）。',
    };
  }
  return { ok: true, normalized };
}

// ── Host Diagnostics Controller ──────────────────────────────────────────────

export interface HostDiagnosticsController {
  getSnapshot(): HostDiagnosticsSnapshot;
  subscribe(listener: () => void): () => void;
  loadDiagnostics(): Promise<HostDiagnosticsSnapshot>;
}

export function createHostDiagnosticsController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): HostDiagnosticsController {
  const listeners = new Set<() => void>();
  let snapshot: HostDiagnosticsSnapshot = Object.freeze({
    version: null,
    sessionCount: null,
    error: null,
  });

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* subscriber owns errors */
      }
    }
  };

  const loadDiagnostics = async (): Promise<HostDiagnosticsSnapshot> => {
    snapshot = Object.freeze({ ...snapshot, error: null });
    emit();
    const next = await env.runtime.readHostDiagnostics();
    snapshot = Object.freeze(next);
    emit();
    return snapshot;
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    loadDiagnostics,
  };
}

export function useHostDiagnosticsController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): {
  snapshot: HostDiagnosticsSnapshot;
  loadDiagnostics: () => void;
} {
  const controller = useMemo(() => createHostDiagnosticsController(env), [env]);
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  useEffect(() => {
    void controller.loadDiagnostics();
  }, [controller]);
  return {
    snapshot,
    loadDiagnostics: () => {
      void controller.loadDiagnostics();
    },
  };
}

// ── Fast Decision Engine Model Probe Controller ──────────────────────────────

export interface FastDecisionProbesSnapshot {
  readonly modelsResult: FastDecisionFetchResult<FastDecisionModelsSnapshot> | null;
  readonly modelsProbing: boolean;
}

export interface FastDecisionProbesController {
  getSnapshot(): FastDecisionProbesSnapshot;
  subscribe(listener: () => void): () => void;
  start(): () => void;
  probeModels(refresh: boolean): Promise<FastDecisionFetchResult<FastDecisionModelsSnapshot>>;
}

export function createFastDecisionProbesController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): FastDecisionProbesController {
  const listeners = new Set<() => void>();
  const seededModels = env.runtime.initialFastDecisionModels;
  let cancelled = false;

  const buildSnapshot = (
    modelsResult: FastDecisionFetchResult<FastDecisionModelsSnapshot> | null,
    modelsProbing: boolean,
  ): FastDecisionProbesSnapshot => Object.freeze({
    modelsResult,
    modelsProbing,
  });

  let snapshot = buildSnapshot(seededModels, seededModels === null);

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* subscriber owns errors */
      }
    }
  };

  const probeModels = async (refresh: boolean): Promise<FastDecisionFetchResult<FastDecisionModelsSnapshot>> => {
    snapshot = buildSnapshot(snapshot.modelsResult, true);
    emit();
    const res = await env.runtime.fastDecisionClient.fetchModels({ refresh });
    if (!cancelled) {
      snapshot = buildSnapshot(res, false);
      emit();
    }
    return res;
  };

  const start = (): (() => void) => {
    cancelled = false;
    if (seededModels === null) {
      void probeModels(false);
    }
    return () => {
      cancelled = true;
    };
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start,
    probeModels,
  };
}

export function useFastDecisionProbes(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): {
  snapshot: FastDecisionProbesSnapshot;
  probeModels: (refresh: boolean) => void;
} {
  const controller = useMemo(() => createFastDecisionProbesController(env), [env]);
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  useEffect(() => controller.start(), [controller]);
  return {
    snapshot,
    probeModels: (refresh) => {
      void controller.probeModels(refresh);
    },
  };
}
