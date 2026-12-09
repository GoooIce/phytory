/**
 * Settings Domain Slice 5: Auto-Titling, Card Interactive View & Host Diagnostics Controllers
 * (ADR-0013 / ADR-0015 / ADR-0024).
 *
 * Eliminates test-only `initialAuditResult` and `initialModelsResult` React props by
 * reading diagnostics clients and pre-seeded snapshots cleanly from `HostEnvironmentPort`.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type {
  TitleAuditEvent,
  TitleAuditFetchResult,
  TitleCallStatus,
} from '../canvas-title-client.ts';
import type {
  CardViewAuditEvent,
  CardViewAuditSummary,
  CardViewDecisionModelDescriptor,
  CardViewFetchResult,
  CardViewModelsSnapshot,
} from '../card-interactive-view-client.ts';
import { toCanvasModelId } from '../dsh-model-id.ts';
import { shortModelDisplayName, type ResolvedModelCatalogEntry } from '../execution-channel.ts';
import type { HostModel, HostModelCatalog } from '../host-bridge.ts';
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
  type CardViewDecisionStrategy,
  type WorkbenchLocale,
} from '../settings.ts';

// ── Shared Audit & Strategy Formatters ───────────────────────────────────────

export const CARD_VIEW_STRATEGY_OPTIONS: ReadonlyArray<{
  value: CardViewDecisionStrategy;
  labelZh: string;
  labelEn: string;
}> = [
  { value: 'auto', labelZh: '自动优选（Magpie 优先，自动回退）', labelEn: 'Auto (Magpie first, fallback)' },
  { value: 'magpie_only', labelZh: '仅用 Magpie 决策模型', labelEn: 'Magpie decision model only' },
  { value: 'custom_systemone', labelZh: '独立 System One 端点', labelEn: 'Custom System One endpoint' },
];

export function formatAuditTimestamp(iso: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 19);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatAuditTargetKind(kind: TitleAuditEvent['targetKind'], locale: WorkbenchLocale): string {
  if (locale === 'en') {
    if (kind === 'canvas') return 'Canvas';
    if (kind === 'frame') return 'Frame';
    return 'Node';
  }
  if (kind === 'canvas') return '画布';
  if (kind === 'frame') return '区域框';
  return '节点';
}

export function formatAuditStatusLabel(status: TitleCallStatus, locale: WorkbenchLocale): string {
  if (locale === 'en') {
    switch (status) {
      case 'renamed': return 'Renamed';
      case 'kept': return 'Kept';
      case 'locked': return 'Locked';
      case 'fallback': return 'Fallback';
      case 'error': return 'Error';
    }
  }
  switch (status) {
    case 'renamed': return '已命名';
    case 'kept': return '保持';
    case 'locked': return '已锁定';
    case 'fallback': return '占位回退';
    case 'error': return '异常';
  }
}

export function formatCardViewEndpointOrigin(endpoint: string): string | null {
  const normalized = normalizeCardViewCustomEndpoint(endpoint);
  if (!normalized) return null;
  try {
    return new URL(normalized).origin;
  } catch {
    return null;
  }
}

export function formatCardViewAuditOutcome(ev: CardViewAuditEvent, locale: WorkbenchLocale): string {
  if (ev.status === 'upgraded') {
    const widgets = ev.selectedWidgets.length > 0 ? ev.selectedWidgets.join(' + ') : ev.reason;
    return locale === 'en' ? `Upgraded (${widgets})` : `升级 (${widgets})`;
  }
  if (ev.status === 'kept_compact') {
    return locale === 'en' ? `Compact (${ev.reason})` : `保持精简 (${ev.reason})`;
  }
  if (ev.status === 'fallback') {
    return locale === 'en' ? `Fallback (${ev.reason})` : `兜底回退 (${ev.reason})`;
  }
  return locale === 'en' ? `Error (${ev.reason})` : `异常 (${ev.reason})`;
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

export interface CardViewRoutingDerivedState {
  readonly modelsData: CardViewModelsSnapshot | null;
  readonly magpieConnected: boolean;
  readonly decisionModels: readonly CardViewDecisionModelDescriptor[];
  readonly llmFallbackAvailable: boolean;
  readonly trimmedSelectedDecisionModel: string;
  readonly effectiveSelectedDecisionModel: string;
  readonly hasManualOverrideOutsideCatalog: boolean;
  readonly savedEndpointOrigin: string | null;
  readonly magpieTierState: { tone: 'ready' | 'warn' | 'muted'; label: string };
  readonly llmTierState: { tone: 'active' | 'muted'; label: string };
  readonly auditStatusPill: { tone: 'native' | 'fallback' | 'local'; label: string };
  readonly overrideOptions: readonly HostModel[];
  readonly selectedFallbackCanvasModel: string;
  readonly hasSelectedFallbackInCatalog: boolean;
}

export function deriveCardViewRoutingState(input: {
  enabled: boolean;
  strategy: CardViewDecisionStrategy;
  decisionModel: string;
  fallbackModel: string;
  customEndpoint: string;
  modelsResult: CardViewFetchResult<CardViewModelsSnapshot> | null;
  modelCatalog: HostModelCatalog;
  locale: WorkbenchLocale;
}): CardViewRoutingDerivedState {
  const {
    enabled,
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

  const savedEndpointOrigin = formatCardViewEndpointOrigin(customEndpoint);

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

  const auditStatusPill: { tone: 'native' | 'fallback' | 'local'; label: string } = !enabled
    ? { tone: 'local', label: locale === 'en' ? 'Local compact preview only' : '仅本地限高预览' }
    : strategy === 'custom_systemone'
      ? (savedEndpointOrigin
          ? { tone: 'native', label: locale === 'en' ? 'Native decision active' : '原生决策已激活' }
          : { tone: 'local', label: locale === 'en' ? 'Local compact preview only' : '仅本地限高预览' })
      : magpieReadyForAuto
        ? { tone: 'native', label: locale === 'en' ? 'Native decision active' : '原生决策已激活' }
        : (strategy === 'auto' && llmFallbackAvailable)
          ? { tone: 'fallback', label: locale === 'en' ? 'Lightweight fallback ready' : '轻量兜底待命' }
          : { tone: 'local', label: locale === 'en' ? 'Local compact preview only' : '仅本地限高预览' };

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
    auditStatusPill,
    overrideOptions,
    selectedFallbackCanvasModel,
    hasSelectedFallbackInCatalog,
  };
}

export function validateCardViewCustomEndpointInput(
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

// ── Auto-Titling Diagnostics Controller ──────────────────────────────────────

export interface AutoTitlingDiagnosticsSnapshot {
  readonly result: TitleAuditFetchResult | null;
  readonly loading: boolean;
  readonly recentEvents: readonly TitleAuditEvent[];
}

export interface AutoTitlingDiagnosticsController {
  getSnapshot(): AutoTitlingDiagnosticsSnapshot;
  subscribe(listener: () => void): () => void;
  start(): () => void;
  loadAudit(): Promise<TitleAuditFetchResult>;
}

export function createAutoTitlingDiagnosticsController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): AutoTitlingDiagnosticsController {
  const listeners = new Set<() => void>();
  const seeded = env.runtime.initialTitleAudit;
  let cancelled = false;

  const buildSnapshot = (
    result: TitleAuditFetchResult | null,
    loading: boolean,
  ): AutoTitlingDiagnosticsSnapshot => Object.freeze({
    result,
    loading,
    recentEvents: Object.freeze(
      result && result.ok ? [...result.data.recentEvents].reverse().slice(0, 8) : [],
    ),
  });

  let snapshot = buildSnapshot(seeded, seeded === null);

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* subscriber owns errors */
      }
    }
  };

  const loadAudit = async (): Promise<TitleAuditFetchResult> => {
    snapshot = buildSnapshot(snapshot.result, true);
    emit();
    const res = await env.runtime.titleClient.fetchAuditSummary(16);
    if (!cancelled) {
      snapshot = buildSnapshot(res, false);
      emit();
    }
    return res;
  };

  const start = (): (() => void) => {
    cancelled = false;
    if (seeded === null) {
      void loadAudit();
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
    loadAudit,
  };
}

export function useAutoTitlingDiagnostics(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): {
  snapshot: AutoTitlingDiagnosticsSnapshot;
  loadAudit: () => void;
} {
  const controller = useMemo(() => createAutoTitlingDiagnosticsController(env), [env]);
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  useEffect(() => controller.start(), [controller]);
  return {
    snapshot,
    loadAudit: () => {
      void controller.loadAudit();
    },
  };
}

// ── Card Interactive View Diagnostics & Probe Controller ─────────────────────

export interface CardViewDiagnosticsSnapshot {
  readonly modelsResult: CardViewFetchResult<CardViewModelsSnapshot> | null;
  readonly modelsProbing: boolean;
  readonly auditResult: CardViewFetchResult<CardViewAuditSummary> | null;
  readonly auditLoading: boolean;
  readonly recentEvents: readonly CardViewAuditEvent[];
}

export interface CardViewDiagnosticsController {
  getSnapshot(): CardViewDiagnosticsSnapshot;
  subscribe(listener: () => void): () => void;
  start(): () => void;
  probeModels(refresh: boolean): Promise<CardViewFetchResult<CardViewModelsSnapshot>>;
  loadAudit(): Promise<CardViewFetchResult<CardViewAuditSummary>>;
}

export function createCardViewDiagnosticsController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): CardViewDiagnosticsController {
  const listeners = new Set<() => void>();
  const seededModels = env.runtime.initialCardViewModels;
  const seededAudit = env.runtime.initialCardViewAudit;
  let cancelled = false;

  const buildSnapshot = (
    modelsResult: CardViewFetchResult<CardViewModelsSnapshot> | null,
    modelsProbing: boolean,
    auditResult: CardViewFetchResult<CardViewAuditSummary> | null,
    auditLoading: boolean,
  ): CardViewDiagnosticsSnapshot => Object.freeze({
    modelsResult,
    modelsProbing,
    auditResult,
    auditLoading,
    recentEvents: Object.freeze(
      auditResult && auditResult.ok ? [...auditResult.data.recentEvents].reverse().slice(0, 8) : [],
    ),
  });

  let snapshot = buildSnapshot(
    seededModels,
    seededModels === null,
    seededAudit,
    seededAudit === null,
  );

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* subscriber owns errors */
      }
    }
  };

  const probeModels = async (refresh: boolean): Promise<CardViewFetchResult<CardViewModelsSnapshot>> => {
    snapshot = buildSnapshot(snapshot.modelsResult, true, snapshot.auditResult, snapshot.auditLoading);
    emit();
    const res = await env.runtime.cardViewClient.fetchModels({ refresh });
    if (!cancelled) {
      snapshot = buildSnapshot(res, false, snapshot.auditResult, snapshot.auditLoading);
      emit();
    }
    return res;
  };

  const loadAudit = async (): Promise<CardViewFetchResult<CardViewAuditSummary>> => {
    snapshot = buildSnapshot(snapshot.modelsResult, snapshot.modelsProbing, snapshot.auditResult, true);
    emit();
    const res = await env.runtime.cardViewClient.fetchAudit({ limit: 16 });
    if (!cancelled) {
      snapshot = buildSnapshot(snapshot.modelsResult, snapshot.modelsProbing, res, false);
      emit();
    }
    return res;
  };

  const start = (): (() => void) => {
    cancelled = false;
    if (seededModels === null) {
      void probeModels(false);
    }
    if (seededAudit === null) {
      void loadAudit();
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
    loadAudit,
  };
}

export function useCardViewDiagnostics(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): {
  snapshot: CardViewDiagnosticsSnapshot;
  probeModels: (refresh: boolean) => void;
  loadAudit: () => void;
} {
  const controller = useMemo(() => createCardViewDiagnosticsController(env), [env]);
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
    loadAudit: () => {
      void controller.loadAudit();
    },
  };
}
