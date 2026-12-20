/**
 * Typed Host & Desktop Environment Port (ADR-0008 / ADR-0014 / ADR-0024).
 *
 * Single injectable boundary between Phytory workbench UI/domain slices and the
 * host/browser/Electron environment:
 * - Typed `phytoryDesktop` preload bridge access (domain packs, release info,
 *   write-only credentials, workspace path helpers, wizard secrets)
 * - Cached Host Model & Preset Catalog + Model Connection summary/trigger seam
 *   with referentially stable `useSyncExternalStore` snapshots
 * - Typed Workbench Event Bus (`wb-open-drawer`, `wb-workspace-bound`,
 *   `wb-workspace-convention-saved`, `wb-default-workspace-changed`,
 *   `phytory-model-connection-changed`) with bidirectional cross-shell window
 *   bridging inside the browser adapter for `wb-default-workspace-changed`
 *   and inbound bridging for `phytory-model-connection-changed`
 * - Injectable browser runtime primitives (storage, fetch, materialsHost,
 *   canvas snapshot reads, Blob downloads, clipboard, notifications, diagnostics)
 */
import { useEffect, useSyncExternalStore } from 'react';
import {
  DEFAULT_DESKTOP_CAPABILITIES_PREFS,
  DESKTOP_CUA_BLOCK_SYSTEM_INPUT,
  normalizeDesktopCapabilitiesPrefs,
  resolveEffectiveDesktopCapabilities,
  sanitizeDesktopCapabilitiesPatch,
  type DesktopCapabilitiesBridge,
  type DesktopCapabilitiesPrefs,
  type DesktopCapabilitiesPrefsPatch,
  type DesktopCapabilitiesSnapshot,
  type DesktopMediaAccessStatus,
  type DesktopMediaPermissionSnapshot,
  type DesktopMenuBridge,
  type DesktopMenuCommandId,
  type DesktopMenuFallbackEditAction,
  type DesktopMenuLocale,
  type DesktopMenuRoute,
  type DesktopMenuState,
  type DesktopOverlaysBridge,
  type DesktopPermissionSettingsOpenOptions,
  type DesktopPermissionSettingsTarget,
  type DesktopPermissionsBridge,
  type DesktopReleaseInfo,
  type DesktopReleaseInfoBridge,
  type DesktopVoiceAsrProvider,
  type DesktopVoiceSubmitMode,
  type EffectiveDesktopCapabilities,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import type { WizardSecretReceipt } from '../../../packages/workbench-protocols/src/phytory-wizard-contract.mjs';
import { writeClipboardText } from './browser-compat.ts';
import { clearHostRouteDrift, reportHostRouteDrift } from './dsh-host-drift.ts';
import { toCanvasModelId } from './dsh-model-id.ts';
import {
  localizePresetOption,
  reconcileReasoningEffort,
  resolveModelCatalogEntry,
} from './execution-channel.ts';
import {
  defaultMaterialsHost,
  fetchFastDecisionModels,
  getHostModelConnectionSummary,
  hostVersion,
  listModels,
  listSessions,
  openHostDshSettings,
  openHostModelConnection,
  type DshPresetOption,
  type DshSkillOption,
  type FastDecisionFetchResult,
  type FastDecisionModelsSnapshot,
  type HostModel,
  type HostModelCatalog,
  type HostModelConnectionSummary,
  type HostModelDefault,
  type ThoughtDagHost,
} from './host-bridge.ts';
import { createInMemoryMaterialsHost, type MaterialsHost } from './materials/host.ts';
import { DEFAULT_AGENT_MODEL, type WorkbenchLocale } from './settings.ts';
import { readCanvasStorage } from './shared-canvas-client.ts';

export { reconcileReasoningEffort, resolveModelCatalogEntry };
export type {
  DesktopCapabilitiesBridge,
  DesktopCapabilitiesPrefs,
  DesktopCapabilitiesPrefsPatch,
  DesktopCapabilitiesSnapshot,
  DesktopMediaAccessStatus,
  DesktopMediaPermissionSnapshot,
  DesktopMenuBridge,
  DesktopMenuCommandId,
  DesktopMenuFallbackEditAction,
  DesktopMenuLocale,
  DesktopMenuRoute,
  DesktopMenuState,
  DesktopOverlaysBridge,
  DesktopPermissionSettingsOpenOptions,
  DesktopPermissionSettingsTarget,
  DesktopPermissionsBridge,
  DesktopReleaseInfo,
  DesktopReleaseInfoBridge,
  DesktopVoiceAsrProvider,
  DesktopVoiceSubmitMode,
  EffectiveDesktopCapabilities,
};

// ── Typed Desktop Preload Bridge Contracts ───────────────────────────────────

export interface DesktopCredentialStatusInfo {
  configured?: boolean;
  source?: string;
  writable?: boolean;
}

export interface DesktopDroppedPathResult {
  ok: boolean;
  insideWorkspace: boolean;
  relativePath?: string;
  kind?: 'file' | 'directory';
  size?: number;
  mtimeMs?: number;
}

export interface DesktopCredentialsBridge {
  describe?: (ref: string) => Promise<DesktopCredentialStatusInfo>;
  set?: (ref: string, value: string) => Promise<DesktopCredentialStatusInfo>;
  unset?: (ref: string) => Promise<DesktopCredentialStatusInfo>;
}

export interface DesktopWorkspaceBridge {
  openPath?: (payload: {
    workspaceId: string;
    relativePath: string;
    workspaceRoot?: string;
  }) => Promise<{ ok?: boolean; opened?: boolean; path?: string; absolutePath?: string }>;
  resolveDroppedPath?: (
    file: File,
    scope?: { workspaceId?: string; workspaceRoot?: string },
  ) => Promise<DesktopDroppedPathResult>;
}

export interface DesktopWizardBridge {
  writeSecret?: (payload: {
    stepId: string;
    key: string;
    value: string;
  }) => Promise<WizardSecretReceipt>;
  probeKeys?: (keys: string[]) => Promise<unknown>;
  openExternalUrl?: (targetUrl: string) => Promise<{ ok: boolean }>;
}

export interface DesktopBridge {
  credentials?: DesktopCredentialsBridge;
  releaseInfo?: DesktopReleaseInfoBridge;
  workspace?: DesktopWorkspaceBridge;
  wizard?: DesktopWizardBridge;
  menu?: DesktopMenuBridge;
  capabilities?: DesktopCapabilitiesBridge;
  permissions?: DesktopPermissionsBridge;
  overlays?: DesktopOverlaysBridge;
}

// ── Typed Workbench Events ───────────────────────────────────────────────────

export type WorkbenchDrawerTab =
  | 'content'
  | 'qa'
  | 'delivery'
  | 'charts'
  | 'literature'
  | 'review'
  | 'evidence'
  | 'execution';

export interface OpenDrawerEventDetail {
  nodeId?: string;
  deliverySlug?: string;
  tab?: WorkbenchDrawerTab;
  section?: 'premise-drift';
  anchorId?: string;
}

export interface OpenImportMaterialsEventDetail {
  position?: { x: number; y: number };
}

export interface WorkspaceBoundEventDetail {
  projectId?: string;
  workspaceId?: string;
}

export interface WorkspaceConventionSavedEventDetail {
  workspaceId: string;
  version: number;
  source?: 'settings' | 'dialog';
}

export interface DefaultWorkspaceChangedEventDetail {
  defaultWorkspaceId: string | null;
}

export interface HostEnvironmentEventsPort {
  emitOpenDrawer(detail: OpenDrawerEventDetail): void;
  onOpenDrawer(listener: (detail: OpenDrawerEventDetail) => void): () => void;
  emitOpenImportMaterials(detail?: OpenImportMaterialsEventDetail): void;
  onOpenImportMaterials(listener: (detail: OpenImportMaterialsEventDetail) => void): () => void;
  emitWorkspaceBound(detail: WorkspaceBoundEventDetail): void;
  onWorkspaceBound(listener: (detail: WorkspaceBoundEventDetail) => void): () => void;
  emitWorkspaceConventionSaved(detail: WorkspaceConventionSavedEventDetail): void;
  onWorkspaceConventionSaved(listener: (detail: WorkspaceConventionSavedEventDetail) => void): () => void;
  emitDefaultWorkspaceChanged(detail: DefaultWorkspaceChangedEventDetail): void;
  onDefaultWorkspaceChanged(listener: (detail: DefaultWorkspaceChangedEventDetail) => void): () => void;
  emitModelConnectionChanged(): void;
  onModelConnectionChanged(listener: () => void): () => void;
}

// ── Cached Model, Preset & Skill Catalog Seam ────────────────────────────────

export const SKILL_CACHE_TTL_MS = 30_000;
const SKILLS_ROUTE = '/thoughtdag/api/skills';
const SKILL_FETCH_TIMEOUT_MS = 4_000;

export const FALLBACK_DSH_PRESETS: ReadonlyArray<DshPresetOption> = Object.freeze([
  Object.freeze({
    id: 'standard',
    name: '标准模式',
    description: '处理代码、文件和资料，适合大多数任务。Agent 会按需使用检索、编辑和终端等工具。',
    isDefault: true,
  }),
  Object.freeze({
    id: 'ptc',
    name: 'PTC 模式',
    description: '包含标准模式的所有能力，更适合批量调用工具，并对结果进行筛选、整理、去重、统计或汇总的任务。',
  }),
  Object.freeze({
    id: 'minimal',
    name: '极简模式',
    description: 'Agent 使用终端和图片读取工具，并支持上下文压缩，适合测试和对比其基础表现。',
  }),
  Object.freeze({
    id: 'cordis',
    name: '创造模式',
    description: '用对话定制 DSH：让 Agent 编写插件，添加新功能或界面；也能组合工具和提示词，创建自己的模式。',
  }),
]);

export type HostSkillsFetchStatus = 'idle' | 'loading' | 'ok' | 'unavailable';

export interface HostSkillsFetchResult {
  skills: DshSkillOption[];
  workspaceSignals: string[];
  status: 'ok' | 'unavailable';
  /** Internal hint allowing empty fallback bridge responses to skip caching. */
  cacheable?: boolean;
}

export interface SkillCatalogLookupInput {
  sessionId?: string | null;
  workspaceId?: string | null;
  agentPreset?: string | null;
}

export const HOST_DEFAULT_MODEL_OPTION: HostModel = Object.freeze({
  id: DEFAULT_AGENT_MODEL,
  name: '宿主默认模型',
  provider: 'dsh',
});

export interface HttpModelsPayload {
  models: HostModel[];
  default: string | null;
  defaultSelection: HostModelDefault | null;
  capabilities: Record<string, unknown> | null;
}

export interface UnifiedModelCatalogResult {
  catalog: HostModelCatalog;
  routableCount: number;
  apiModelCount: number;
  totalCount: number;
  defaultLabel: string | null;
}

export interface HostModelCatalogSnapshot {
  readonly catalog: HostModelCatalog;
  readonly defaultLabel: string | null;
  readonly routableCount: number;
  readonly apiModelCount: number;
  readonly totalCount: number;
  readonly capabilities: Record<string, unknown> | null;
  readonly loading: boolean;
  readonly loaded: boolean;
  readonly error: string | null;
  readonly connectionSummary: HostModelConnectionSummary | null;
  readonly canOpenModelConnection: boolean;
}

export interface HostCatalogPort {
  getModelCatalogSnapshot(): HostModelCatalogSnapshot;
  subscribeModelCatalog(listener: () => void): () => void;
  ensureModelCatalogLoaded(): Promise<HostModelCatalogSnapshot>;
  refreshModelCatalog(): Promise<HostModelCatalogSnapshot>;
  getPresetsSnapshot(locale: WorkbenchLocale): readonly DshPresetOption[];
  subscribePresets(listener: () => void): () => void;
  ensurePresetsLoaded(locale: WorkbenchLocale): Promise<readonly DshPresetOption[]>;
  refreshPresets(locale?: WorkbenchLocale): Promise<readonly DshPresetOption[]>;
  loadSkills(input?: SkillCatalogLookupInput & { forceRefresh?: boolean }): Promise<HostSkillsFetchResult>;
  peekSkills(input?: SkillCatalogLookupInput): HostSkillsFetchResult | null;
  clearSkillsCache(): void;
  openModelConnection(options?: { tab?: 'magpie' | 'deepseek' }): boolean;
  getModelConnectionSummary(): HostModelConnectionSummary | null;
  canOpenModelConnection(): boolean;
  openDshSettings?(sectionId?: string): boolean;
  canOpenDshSettings?(): boolean;
}

// ── Runtime Primitives & Diagnostics Seam ────────────────────────────────────

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length?: number;
  key?(index: number): string | null;
}

export type NotificationPermissionState = 'default' | 'granted' | 'denied' | 'unavailable';

export interface HostDiagnosticsSnapshot {
  readonly version: { version: string | null; latest: string | null } | null;
  readonly sessionCount: number | null;
  readonly error: string | null;
}

export interface FastDecisionModelsReader {
  fetchModels(options?: { refresh?: boolean }): Promise<FastDecisionFetchResult<FastDecisionModelsSnapshot>>;
}

export interface HostEnvironmentRuntimePort {
  readonly storage: StorageLike | null;
  readonly fetch: typeof fetch | null;
  readonly materialsHost: MaterialsHost;
  readonly fastDecisionClient: FastDecisionModelsReader;
  readonly initialFastDecisionModels: FastDecisionFetchResult<FastDecisionModelsSnapshot> | null;
  canSyncHostState(): boolean;
  downloadText(filename: string, text: string, mimeType?: string): void;
  writeClipboard(text: string): Promise<void>;
  readCanvasSnapshot(storageKey: string): Promise<unknown>;
  openExternalUrl(url: string): Promise<void>;
  getNotificationPermission(): NotificationPermissionState;
  requestNotificationPermission(): Promise<NotificationPermissionState>;
  readHostDiagnostics(): Promise<HostDiagnosticsSnapshot>;
  clearLegacySecretStorage(): void;
  now(): Date;
}

export interface HostEnvironmentPort {
  getDesktopBridge(): DesktopBridge | null;
  readonly events: HostEnvironmentEventsPort;
  readonly catalog: HostCatalogPort;
  readonly runtime: HostEnvironmentRuntimePort;
}

// ── Pure Catalog & Preset Helpers ────────────────────────────────────────────

const LEGACY_SECRET_KEYS = [`thoughtdag.${'providers'}`, `thoughtdag.${'judge'}`] as const;
const BUILTIN_PRESET_ORDER = ['standard', 'ptc', 'minimal', 'cordis'];

export function isRoutableHostModel(model: HostModel): boolean {
  return model.id === DEFAULT_AGENT_MODEL || model.id.includes('::') || model.id.startsWith('harness/');
}

export function mergeUnifiedModelCatalog(
  catalog: HostModelCatalog | null,
  httpPayload: HttpModelsPayload | null,
): UnifiedModelCatalogResult {
  const byId = new Map<string, HostModel>();
  byId.set(DEFAULT_AGENT_MODEL, HOST_DEFAULT_MODEL_OPTION);

  const ingest = (list: readonly HostModel[] | undefined) => {
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      if (!entry || !isRoutableHostModel(entry)) continue;
      const canonicalId = toCanvasModelId(entry.id);
      if (canonicalId === DEFAULT_AGENT_MODEL) continue;
      if (!byId.has(canonicalId)) {
        byId.set(canonicalId, { ...entry, id: canonicalId });
      }
    }
  };

  ingest(catalog?.models);
  ingest(httpPayload?.models);

  const models = [...byId.values()];
  const defaultSelection = catalog?.defaultSelection ?? catalog?.default ?? httpPayload?.defaultSelection ?? null;
  const apiModelCount = (httpPayload?.models ?? []).filter((entry) => !isRoutableHostModel(entry)).length;
  const routableCount = Math.max(0, models.length - 1);
  const totalCount = Math.max(routableCount, httpPayload?.models.length ?? 0);
  const defaultLabel = defaultSelection?.provider && defaultSelection?.model
    ? `${defaultSelection.provider}::${defaultSelection.model}`
    : (httpPayload?.default ?? null);

  return {
    catalog: { models, defaultSelection },
    routableCount,
    apiModelCount,
    totalCount,
    defaultLabel,
  };
}

function buildLocalizedPresetList(
  basePresets: readonly DshPresetOption[],
  locale: WorkbenchLocale,
): readonly DshPresetOption[] {
  const seen = new Set<string>();
  const merged: DshPresetOption[] = [];
  for (const preset of basePresets) {
    if (!preset || typeof preset.id !== 'string' || !preset.id.trim()) continue;
    const id = preset.id.trim();
    if (!BUILTIN_PRESET_ORDER.includes(id) || seen.has(id)) continue;
    seen.add(id);
    merged.push(localizePresetOption({ ...preset, id }, locale));
  }
  for (const fallback of FALLBACK_DSH_PRESETS) {
    if (seen.has(fallback.id)) continue;
    seen.add(fallback.id);
    merged.push(localizePresetOption(fallback, locale));
  }
  merged.sort((a, b) => BUILTIN_PRESET_ORDER.indexOf(a.id) - BUILTIN_PRESET_ORDER.indexOf(b.id));
  return Object.freeze(merged);
}

export function getFallbackDshPresets(locale: WorkbenchLocale = 'zh'): DshPresetOption[] {
  return [...buildLocalizedPresetList(FALLBACK_DSH_PRESETS, locale)];
}

interface NormalizedSkillLookup {
  sessionId?: string;
  workspaceId?: string;
  agentPreset?: string;
  cacheKey: string;
}

function normalizeSkillCatalogLookup(input: SkillCatalogLookupInput = {}): NormalizedSkillLookup {
  const sessionId = typeof input.sessionId === 'string' && input.sessionId.trim()
    ? input.sessionId.trim()
    : undefined;
  const workspaceId = typeof input.workspaceId === 'string' && input.workspaceId.trim()
    ? input.workspaceId.trim()
    : undefined;
  const agentPreset = typeof input.agentPreset === 'string' && input.agentPreset.trim()
    ? input.agentPreset.trim()
    : undefined;
  return {
    ...(sessionId ? { sessionId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(agentPreset ? { agentPreset } : {}),
    cacheKey: `${sessionId ?? ''}|${workspaceId ?? ''}|${agentPreset ?? ''}`,
  };
}

function areConnectionSummariesEqual(
  a: HostModelConnectionSummary | null,
  b: HostModelConnectionSummary | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.loaded === b.loaded
    && a.hasAnyAvailableModel === b.hasAnyAvailableModel
    && a.magpie.connected === b.magpie.connected
    && a.magpie.baseURL === b.magpie.baseURL
    && a.magpie.api === b.magpie.api
    && a.magpie.modelCount === b.magpie.modelCount
    && a.magpie.keyConfigured === b.magpie.keyConfigured
    && a.deepseek.available === b.deepseek.available
    && a.deepseek.signedIn === b.deepseek.signedIn
    && a.deepseek.label === b.deepseek.label;
}

// ── Shared Core Catalog & Event Factory ──────────────────────────────────────

interface CachedSkillEntry {
  skills: DshSkillOption[];
  workspaceSignals: string[];
  fetchedAt: number;
}

interface PortCoreDeps {
  getDesktopBridge: () => DesktopBridge | null;
  events: HostEnvironmentEventsPort;
  runtime: HostEnvironmentRuntimePort;
  fetchHostModelCatalog: () => Promise<HostModelCatalog>;
  fetchHttpModels: () => Promise<HttpModelsPayload>;
  fetchHostPresets: (locale: WorkbenchLocale) => Promise<DshPresetOption[]>;
  fetchHostSkills: (input: {
    sessionId?: string;
    workspaceId?: string;
    agentPreset?: string;
  }) => Promise<HostSkillsFetchResult>;
  skillCacheTtlMs?: number;
  readConnectionSummary: () => HostModelConnectionSummary | null;
  canOpenModelConnection: () => boolean;
  openModelConnection: (options?: { tab?: 'magpie' | 'deepseek' }) => boolean;
  canOpenDshSettings?: () => boolean;
  openDshSettings?: (sectionId?: string) => boolean;
  initialModelCatalog?: HostModelCatalog | null;
  initialHttpModels?: HttpModelsPayload | null;
  initialPresets?: readonly DshPresetOption[] | null;
}

function createHostEnvironmentPortCore(deps: PortCoreDeps): HostEnvironmentPort {
  const initialMerged = deps.initialModelCatalog || deps.initialHttpModels
    ? mergeUnifiedModelCatalog(deps.initialModelCatalog ?? null, deps.initialHttpModels ?? null)
    : null;

  let modelSnapshot: HostModelCatalogSnapshot = Object.freeze({
    catalog: initialMerged?.catalog ?? { models: [HOST_DEFAULT_MODEL_OPTION], defaultSelection: null },
    defaultLabel: initialMerged?.defaultLabel ?? null,
    routableCount: initialMerged?.routableCount ?? 0,
    apiModelCount: initialMerged?.apiModelCount ?? 0,
    totalCount: initialMerged?.totalCount ?? 0,
    capabilities: deps.initialHttpModels?.capabilities ?? null,
    loading: initialMerged === null,
    loaded: initialMerged !== null,
    error: null,
    connectionSummary: deps.readConnectionSummary(),
    canOpenModelConnection: deps.canOpenModelConnection(),
  });

  const catalogListeners = new Set<() => void>();
  let offModelConnectionBridge: (() => void) | null = null;
  let inFlightCatalog: Promise<HostModelCatalogSnapshot> | null = null;
  let catalogGeneration = 0;

  const notifyCatalogListeners = () => {
    for (const listener of [...catalogListeners]) {
      try {
        listener();
      } catch {
        /* subscriber owns errors */
      }
    }
  };

  const setModelSnapshot = (next: HostModelCatalogSnapshot) => {
    modelSnapshot = Object.freeze(next);
    notifyCatalogListeners();
  };

  const refreshModelCatalog = (): Promise<HostModelCatalogSnapshot> => {
    const gen = ++catalogGeneration;
    setModelSnapshot({
      ...modelSnapshot,
      loading: true,
      error: null,
      connectionSummary: deps.readConnectionSummary(),
      canOpenModelConnection: deps.canOpenModelConnection(),
    });

    const task = Promise.allSettled([deps.fetchHostModelCatalog(), deps.fetchHttpModels()])
      .then(([catalogRes, httpRes]) => {
        if (gen !== catalogGeneration) return modelSnapshot;
        const catalogPayload = catalogRes.status === 'fulfilled' ? catalogRes.value : null;
        const httpPayload = httpRes.status === 'fulfilled' ? httpRes.value : null;
        const merged = mergeUnifiedModelCatalog(catalogPayload, httpPayload);
        const error = httpRes.status === 'rejected' && merged.routableCount === 0
          ? (httpRes.reason instanceof Error ? httpRes.reason.message : String(httpRes.reason))
          : null;
        setModelSnapshot({
          catalog: merged.catalog,
          defaultLabel: merged.defaultLabel,
          routableCount: merged.routableCount,
          apiModelCount: merged.apiModelCount,
          totalCount: merged.totalCount,
          capabilities: httpPayload?.capabilities ?? null,
          loading: false,
          loaded: true,
          error,
          connectionSummary: deps.readConnectionSummary(),
          canOpenModelConnection: deps.canOpenModelConnection(),
        });
        return modelSnapshot;
      })
      .finally(() => {
        if (inFlightCatalog === task) {
          inFlightCatalog = null;
        }
      });

    inFlightCatalog = task;
    return task;
  };

  const ensureModelCatalogLoaded = (): Promise<HostModelCatalogSnapshot> => {
    if (modelSnapshot.loaded && !modelSnapshot.loading) {
      return Promise.resolve(modelSnapshot);
    }
    if (inFlightCatalog) {
      return inFlightCatalog;
    }
    return refreshModelCatalog();
  };

  const getModelCatalogSnapshot = (): HostModelCatalogSnapshot => {
    const liveSummary = deps.readConnectionSummary();
    const liveCanOpen = deps.canOpenModelConnection();
    if (
      liveCanOpen !== modelSnapshot.canOpenModelConnection
      || !areConnectionSummariesEqual(liveSummary, modelSnapshot.connectionSummary)
    ) {
      modelSnapshot = Object.freeze({
        ...modelSnapshot,
        connectionSummary: liveSummary,
        canOpenModelConnection: liveCanOpen,
      });
    }
    return modelSnapshot;
  };

  const subscribeModelCatalog = (listener: () => void): () => void => {
    catalogListeners.add(listener);
    if (catalogListeners.size === 1 && !offModelConnectionBridge) {
      offModelConnectionBridge = deps.events.onModelConnectionChanged(() => {
        void refreshModelCatalog();
      });
    }
    return () => {
      catalogListeners.delete(listener);
      if (catalogListeners.size === 0 && offModelConnectionBridge) {
        offModelConnectionBridge();
        offModelConnectionBridge = null;
      }
    };
  };

  // Cached built-in preset snapshots (stable per locale)
  let rawHostPresets: readonly DshPresetOption[] | null = deps.initialPresets ? [...deps.initialPresets] : null;
  let presetsLoaded = deps.initialPresets !== undefined && deps.initialPresets !== null;
  let inFlightPresets: Promise<void> | null = null;
  let presetSnapshots: Record<WorkbenchLocale, readonly DshPresetOption[]> = {
    zh: buildLocalizedPresetList(rawHostPresets ?? FALLBACK_DSH_PRESETS, 'zh'),
    en: buildLocalizedPresetList(rawHostPresets ?? FALLBACK_DSH_PRESETS, 'en'),
  };

  const presetListeners = new Set<() => void>();

  const rebuildPresetSnapshots = () => {
    const base = rawHostPresets && rawHostPresets.length > 0 ? rawHostPresets : FALLBACK_DSH_PRESETS;
    presetSnapshots = {
      zh: buildLocalizedPresetList(base, 'zh'),
      en: buildLocalizedPresetList(base, 'en'),
    };
  };

  const notifyPresetListeners = () => {
    for (const listener of [...presetListeners]) {
      try {
        listener();
      } catch {
        /* subscriber owns errors */
      }
    }
  };

  const getPresetsSnapshot = (locale: WorkbenchLocale): readonly DshPresetOption[] => presetSnapshots[locale];

  const refreshPresets = (locale: WorkbenchLocale = 'zh'): Promise<readonly DshPresetOption[]> => {
    const task = deps.fetchHostPresets(locale)
      .then((list) => {
        if (Array.isArray(list) && list.length > 0) {
          rawHostPresets = [...list];
        }
        presetsLoaded = true;
        rebuildPresetSnapshots();
        notifyPresetListeners();
      })
      .catch(() => {
        presetsLoaded = true;
        rebuildPresetSnapshots();
        notifyPresetListeners();
      })
      .finally(() => {
        if (inFlightPresets === task) {
          inFlightPresets = null;
        }
      });
    inFlightPresets = task;
    return task.then(() => getPresetsSnapshot(locale));
  };

  const ensurePresetsLoaded = (locale: WorkbenchLocale): Promise<readonly DshPresetOption[]> => {
    if (presetsLoaded) {
      return Promise.resolve(getPresetsSnapshot(locale));
    }
    if (inFlightPresets) {
      return inFlightPresets.then(() => getPresetsSnapshot(locale));
    }
    return refreshPresets(locale);
  };

  const subscribePresets = (listener: () => void): () => void => {
    presetListeners.add(listener);
    return () => {
      presetListeners.delete(listener);
    };
  };

  // 30s TTL skill catalog cache with per-key in-flight deduplication & stale fallback
  const skillCacheTtlMs = deps.skillCacheTtlMs ?? SKILL_CACHE_TTL_MS;
  const skillCache = new Map<string, CachedSkillEntry>();
  const inFlightSkills = new Map<string, Promise<HostSkillsFetchResult>>();

  const loadSkills = (
    input: SkillCatalogLookupInput & { forceRefresh?: boolean } = {},
  ): Promise<HostSkillsFetchResult> => {
    const { sessionId, workspaceId, agentPreset, cacheKey } = normalizeSkillCatalogLookup(input);
    const nowMs = deps.runtime.now().getTime();
    const cached = skillCache.get(cacheKey);
    if (!input.forceRefresh && cached && nowMs - cached.fetchedAt < skillCacheTtlMs) {
      return Promise.resolve({
        skills: cached.skills,
        workspaceSignals: cached.workspaceSignals,
        status: 'ok',
      });
    }
    if (!input.forceRefresh) {
      const active = inFlightSkills.get(cacheKey);
      if (active) return active;
    }

    const task = (async (): Promise<HostSkillsFetchResult> => {
      try {
        const result = await deps.fetchHostSkills({
          ...(sessionId ? { sessionId } : {}),
          ...(workspaceId ? { workspaceId } : {}),
          ...(agentPreset ? { agentPreset } : {}),
        });
        if (result.status === 'ok') {
          if (result.cacheable !== false) {
            skillCache.set(cacheKey, {
              skills: result.skills,
              workspaceSignals: result.workspaceSignals,
              fetchedAt: deps.runtime.now().getTime(),
            });
          }
          return {
            skills: result.skills,
            workspaceSignals: result.workspaceSignals,
            status: 'ok',
          };
        }
      } catch {
        /* fall through to stale cache or unavailable */
      }
      const fallbackCached = skillCache.get(cacheKey) ?? cached;
      return fallbackCached
        ? { skills: fallbackCached.skills, workspaceSignals: fallbackCached.workspaceSignals, status: 'ok' }
        : { skills: [], workspaceSignals: [], status: 'unavailable' };
    })().finally(() => {
      if (inFlightSkills.get(cacheKey) === task) {
        inFlightSkills.delete(cacheKey);
      }
    });

    inFlightSkills.set(cacheKey, task);
    return task;
  };

  const peekSkills = (input: SkillCatalogLookupInput = {}): HostSkillsFetchResult | null => {
    const { cacheKey } = normalizeSkillCatalogLookup(input);
    const cached = skillCache.get(cacheKey);
    if (!cached || deps.runtime.now().getTime() - cached.fetchedAt >= skillCacheTtlMs) {
      return null;
    }
    return {
      skills: cached.skills,
      workspaceSignals: cached.workspaceSignals,
      status: 'ok',
    };
  };

  const clearSkillsCache = (): void => {
    skillCache.clear();
    inFlightSkills.clear();
  };

  return {
    getDesktopBridge: deps.getDesktopBridge,
    events: deps.events,
    catalog: {
      getModelCatalogSnapshot,
      subscribeModelCatalog,
      ensureModelCatalogLoaded,
      refreshModelCatalog,
      getPresetsSnapshot,
      subscribePresets,
      ensurePresetsLoaded,
      refreshPresets,
      loadSkills,
      peekSkills,
      clearSkillsCache,
      openModelConnection: deps.openModelConnection,
      getModelConnectionSummary: deps.readConnectionSummary,
      canOpenModelConnection: deps.canOpenModelConnection,
      openDshSettings: deps.openDshSettings ?? (() => false),
      canOpenDshSettings: deps.canOpenDshSettings ?? (() => false),
    },
    runtime: deps.runtime,
  };
}

// ── Browser / Production Adapter ─────────────────────────────────────────────

export interface BrowserWindowLike {
  phytoryDesktop?: DesktopBridge;
  __dshThoughtDagHost?: ThoughtDagHost;
  localStorage?: StorageLike;
  addEventListener?: (type: string, listener: EventListener) => void;
  removeEventListener?: (type: string, listener: EventListener) => void;
  dispatchEvent?: (event: Event) => boolean;
  open?: (url: string, target?: string, features?: string) => unknown;
  setTimeout?: typeof setTimeout;
}

export interface BrowserHostEnvironmentOptions {
  window?: BrowserWindowLike | null;
  fetch?: typeof fetch | null;
  fetchHostModelCatalog?: () => Promise<HostModelCatalog>;
  fetchHttpModels?: () => Promise<HttpModelsPayload>;
  fetchHostPresets?: (locale: WorkbenchLocale) => Promise<DshPresetOption[]>;
  fetchHostSkills?: (input: {
    sessionId?: string;
    workspaceId?: string;
    agentPreset?: string;
  }) => Promise<HostSkillsFetchResult>;
  skillCacheTtlMs?: number;
  materialsHost?: MaterialsHost;
  fastDecisionClient?: FastDecisionModelsReader;
  readHostDiagnostics?: () => Promise<HostDiagnosticsSnapshot>;
  now?: () => Date;
}

function createBrowserEventBus(getWindow: () => BrowserWindowLike | undefined): HostEnvironmentEventsPort {
  const openDrawerListeners = new Set<(detail: OpenDrawerEventDetail) => void>();
  const openImportMaterialsListeners = new Set<(detail: OpenImportMaterialsEventDetail) => void>();
  const workspaceBoundListeners = new Set<(detail: WorkspaceBoundEventDetail) => void>();
  const conventionSavedListeners = new Set<(detail: WorkspaceConventionSavedEventDetail) => void>();
  const defaultWorkspaceListeners = new Set<(detail: DefaultWorkspaceChangedEventDetail) => void>();
  const modelConnectionListeners = new Set<() => void>();

  let dispatchingDefaultWorkspace = false;
  let dispatchingModelConnection = false;
  let defaultWorkspaceWindowBridge: { win: BrowserWindowLike; handler: EventListener } | null = null;
  let modelConnectionWindowBridge: { win: BrowserWindowLike; handler: EventListener } | null = null;

  const ensureDefaultWorkspaceBridge = () => {
    if (defaultWorkspaceWindowBridge || defaultWorkspaceListeners.size === 0) return;
    const win = getWindow();
    if (!win || typeof win.addEventListener !== 'function') return;
    const handler: EventListener = (event: Event) => {
      if (dispatchingDefaultWorkspace) return;
      const raw = (event as CustomEvent<{ defaultWorkspaceId?: unknown }>).detail?.defaultWorkspaceId;
      const defaultWorkspaceId = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
      for (const listener of [...defaultWorkspaceListeners]) {
        try {
          listener({ defaultWorkspaceId });
        } catch {
          /* subscriber owns errors */
        }
      }
    };
    win.addEventListener('wb-default-workspace-changed', handler);
    defaultWorkspaceWindowBridge = { win, handler };
  };

  const teardownDefaultWorkspaceBridge = () => {
    if (!defaultWorkspaceWindowBridge || defaultWorkspaceListeners.size > 0) return;
    defaultWorkspaceWindowBridge.win.removeEventListener?.(
      'wb-default-workspace-changed',
      defaultWorkspaceWindowBridge.handler,
    );
    defaultWorkspaceWindowBridge = null;
  };

  const ensureModelConnectionBridge = () => {
    if (modelConnectionWindowBridge || modelConnectionListeners.size === 0) return;
    const win = getWindow();
    if (!win || typeof win.addEventListener !== 'function') return;
    const handler: EventListener = () => {
      if (dispatchingModelConnection) return;
      for (const listener of [...modelConnectionListeners]) {
        try {
          listener();
        } catch {
          /* subscriber owns errors */
        }
      }
    };
    win.addEventListener('phytory-model-connection-changed', handler);
    modelConnectionWindowBridge = { win, handler };
  };

  const teardownModelConnectionBridge = () => {
    if (!modelConnectionWindowBridge || modelConnectionListeners.size > 0) return;
    modelConnectionWindowBridge.win.removeEventListener?.(
      'phytory-model-connection-changed',
      modelConnectionWindowBridge.handler,
    );
    modelConnectionWindowBridge = null;
  };

  return {
    emitOpenDrawer(detail) {
      for (const listener of [...openDrawerListeners]) {
        try {
          listener(detail);
        } catch {
          /* subscriber owns errors */
        }
      }
    },
    onOpenDrawer(listener) {
      openDrawerListeners.add(listener);
      return () => {
        openDrawerListeners.delete(listener);
      };
    },
    emitOpenImportMaterials(detail = {}) {
      for (const listener of [...openImportMaterialsListeners]) {
        try {
          listener(detail);
        } catch {
          /* subscriber owns errors */
        }
      }
    },
    onOpenImportMaterials(listener) {
      openImportMaterialsListeners.add(listener);
      return () => {
        openImportMaterialsListeners.delete(listener);
      };
    },
    emitWorkspaceBound(detail) {
      for (const listener of [...workspaceBoundListeners]) {
        try {
          listener(detail);
        } catch {
          /* subscriber owns errors */
        }
      }
    },
    onWorkspaceBound(listener) {
      workspaceBoundListeners.add(listener);
      return () => {
        workspaceBoundListeners.delete(listener);
      };
    },
    emitWorkspaceConventionSaved(detail) {
      for (const listener of [...conventionSavedListeners]) {
        try {
          listener(detail);
        } catch {
          /* subscriber owns errors */
        }
      }
    },
    onWorkspaceConventionSaved(listener) {
      conventionSavedListeners.add(listener);
      return () => {
        conventionSavedListeners.delete(listener);
      };
    },
    emitDefaultWorkspaceChanged(detail) {
      const normalized: DefaultWorkspaceChangedEventDetail = {
        defaultWorkspaceId: typeof detail.defaultWorkspaceId === 'string' && detail.defaultWorkspaceId.trim()
          ? detail.defaultWorkspaceId.trim()
          : null,
      };
      for (const listener of [...defaultWorkspaceListeners]) {
        try {
          listener(normalized);
        } catch {
          /* subscriber owns errors */
        }
      }
      // Cross-shell invariant: notify outer workbench/dsh/client.js via window CustomEvent.
      const win = getWindow();
      if (win && typeof win.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        dispatchingDefaultWorkspace = true;
        try {
          win.dispatchEvent(new CustomEvent('wb-default-workspace-changed', { detail: normalized }));
        } finally {
          dispatchingDefaultWorkspace = false;
        }
      }
    },
    onDefaultWorkspaceChanged(listener) {
      defaultWorkspaceListeners.add(listener);
      ensureDefaultWorkspaceBridge();
      return () => {
        defaultWorkspaceListeners.delete(listener);
        teardownDefaultWorkspaceBridge();
      };
    },
    emitModelConnectionChanged() {
      for (const listener of [...modelConnectionListeners]) {
        try {
          listener();
        } catch {
          /* subscriber owns errors */
        }
      }
      const win = getWindow();
      if (win && typeof win.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        dispatchingModelConnection = true;
        try {
          win.dispatchEvent(new CustomEvent('phytory-model-connection-changed'));
        } finally {
          dispatchingModelConnection = false;
        }
      }
    },
    onModelConnectionChanged(listener) {
      modelConnectionListeners.add(listener);
      ensureModelConnectionBridge();
      return () => {
        modelConnectionListeners.delete(listener);
        teardownModelConnectionBridge();
      };
    },
  };
}

function resolveFallbackWorkspaceSessionId(
  materialsHost: MaterialsHost,
  workspaceId?: string,
): string | undefined {
  try {
    const items = materialsHost.listWorkspaces();
    if (!Array.isArray(items) || items.length === 0) return undefined;
    if (workspaceId) {
      const matched = items.find(
        (item) => item.workspaceId === workspaceId && Array.isArray(item.sessionIds) && item.sessionIds.length > 0,
      );
      if (matched?.sessionIds?.[0]) return matched.sessionIds[0];
    }
    const anyWithSession = items.find((item) => Array.isArray(item.sessionIds) && item.sessionIds.length > 0);
    return anyWithSession?.sessionIds?.[0];
  } catch {
    return undefined;
  }
}

export function createBrowserHostEnvironmentPort(
  options: BrowserHostEnvironmentOptions = {},
): HostEnvironmentPort {
  const hasExplicitWindow = Object.prototype.hasOwnProperty.call(options, 'window');
  const hasExplicitFetch = Object.prototype.hasOwnProperty.call(options, 'fetch');
  const getWindow = (): BrowserWindowLike | undefined => {
    if (hasExplicitWindow) return options.window ?? undefined;
    return typeof window !== 'undefined' ? (window as unknown as BrowserWindowLike) : undefined;
  };
  const getFetch = (): typeof fetch | null => {
    if (hasExplicitFetch) return options.fetch ?? null;
    return typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;
  };

  const getDesktopBridge = (): DesktopBridge | null => {
    return getWindow()?.phytoryDesktop ?? null;
  };

  const readLiveStorage = (): StorageLike | null => {
    try {
      const winStorage = getWindow()?.localStorage;
      if (winStorage) return winStorage;
      if (!hasExplicitWindow && typeof globalThis.localStorage !== 'undefined') {
        return globalThis.localStorage;
      }
      return null;
    } catch {
      return null;
    }
  };

  const dynamicStorage: StorageLike = {
    getItem(key) {
      return readLiveStorage()?.getItem(key) ?? null;
    },
    setItem(key, value) {
      const target = readLiveStorage();
      if (!target) throw new Error('localStorage unavailable');
      target.setItem(key, value);
    },
    removeItem(key) {
      readLiveStorage()?.removeItem(key);
    },
    get length() {
      return readLiveStorage()?.length ?? 0;
    },
    key(index) {
      return readLiveStorage()?.key?.(index) ?? null;
    },
  };

  const events = createBrowserEventBus(getWindow);

  const readConnectionSummary = (): HostModelConnectionSummary | null => {
    if (hasExplicitWindow) {
      const read = getWindow()?.__dshThoughtDagHost?.getModelConnectionSummary;
      return typeof read === 'function' ? read() : null;
    }
    return getHostModelConnectionSummary();
  };

  const canOpenModelConnection = (): boolean => {
    return typeof getWindow()?.__dshThoughtDagHost?.openModelConnection === 'function';
  };

  const openModelConnection = (opts?: { tab?: 'magpie' | 'deepseek' }): boolean => {
    if (hasExplicitWindow) {
      const open = getWindow()?.__dshThoughtDagHost?.openModelConnection;
      return typeof open === 'function' ? Boolean(open(opts)) : false;
    }
    return openHostModelConnection(opts);
  };

  const canOpenDshSettings = (): boolean => {
    const host = getWindow()?.__dshThoughtDagHost;
    if (typeof host?.canOpenDshSettings === 'function') return Boolean(host.canOpenDshSettings());
    return typeof host?.openDshSettings === 'function';
  };

  const openDshSettings = (sectionId?: string): boolean => {
    if (hasExplicitWindow) {
      const open = getWindow()?.__dshThoughtDagHost?.openDshSettings;
      return typeof open === 'function' ? Boolean(open(sectionId)) : false;
    }
    return openHostDshSettings(sectionId);
  };

  const readHostDiagnostics = options.readHostDiagnostics ?? (async (): Promise<HostDiagnosticsSnapshot> => {
    const [verRes, sessRes] = await Promise.allSettled([hostVersion(), listSessions()]);
    const errors: string[] = [];
    let version: { version: string | null; latest: string | null } | null = null;
    let sessionCount: number | null = null;
    if (verRes.status === 'fulfilled') {
      version = { version: verRes.value.version, latest: verRes.value.latest };
    } else {
      errors.push(verRes.reason instanceof Error ? verRes.reason.message : String(verRes.reason));
    }
    if (sessRes.status === 'fulfilled') {
      sessionCount = sessRes.value.sessions.length;
      if (sessRes.value.error) errors.push(sessRes.value.error);
    } else {
      errors.push(sessRes.reason instanceof Error ? sessRes.reason.message : String(sessRes.reason));
    }
    return {
      version,
      sessionCount,
      error: errors.length > 0 ? errors.join('；') : null,
    };
  });

  const runtime: HostEnvironmentRuntimePort = {
    get storage() {
      return readLiveStorage() ? dynamicStorage : null;
    },
    get fetch() {
      return getFetch();
    },
    materialsHost: options.materialsHost ?? defaultMaterialsHost,
    fastDecisionClient: options.fastDecisionClient ?? {
      fetchModels: (probeOptions) => fetchFastDecisionModels(probeOptions, { fetchImpl: getFetch() ?? undefined }),
    },
    initialFastDecisionModels: null,
    canSyncHostState() {
      return typeof window !== 'undefined' && typeof document !== 'undefined' && typeof globalThis.fetch === 'function';
    },
    downloadText(filename, text, mimeType = 'application/json') {
      if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        return;
      }
      const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.click();
      const schedule = getWindow()?.setTimeout ?? globalThis.setTimeout;
      schedule(() => URL.revokeObjectURL(url), 1_000);
    },
    writeClipboard(text) {
      return writeClipboardText(text);
    },
    readCanvasSnapshot(storageKey) {
      return readCanvasStorage(storageKey);
    },
    async openExternalUrl(url) {
      const desktopWizard = getDesktopBridge()?.wizard;
      if (typeof desktopWizard?.openExternalUrl === 'function') {
        await desktopWizard.openExternalUrl(url);
        return;
      }
      getWindow()?.open?.(url, '_blank', 'noopener,noreferrer');
    },
    getNotificationPermission() {
      if (typeof Notification === 'undefined') return 'unavailable';
      return Notification.permission;
    },
    async requestNotificationPermission() {
      if (typeof Notification === 'undefined' || typeof Notification.requestPermission !== 'function') {
        return 'unavailable';
      }
      try {
        return await Notification.requestPermission();
      } catch {
        return 'unavailable';
      }
    },
    readHostDiagnostics,
    clearLegacySecretStorage() {
      const storage = readLiveStorage();
      if (!storage) return;
      try {
        for (const key of LEGACY_SECRET_KEYS) {
          storage.removeItem(key);
        }
      } catch {
        /* private mode */
      }
    },
    now: options.now ?? (() => new Date()),
  };

  const defaultFetchHostModelCatalog = async (): Promise<HostModelCatalog> => {
    const adapter = getWindow()?.__dshThoughtDagHost?.canvasExecution;
    if (typeof adapter?.getModelCatalog === 'function') {
      try {
        const catalog = await adapter.getModelCatalog();
        if (catalog && Array.isArray(catalog.models)) {
          const defaultSelection = catalog.defaultSelection ?? catalog.default ?? null;
          if (catalog.models.length > 0 || defaultSelection !== null) {
            return { models: catalog.models, defaultSelection };
          }
        }
      } catch {
        /* try listModels below */
      }
    }
    if (typeof adapter?.listModels === 'function') {
      try {
        const list = await adapter.listModels();
        if (Array.isArray(list) && list.length > 0) {
          return { models: list, defaultSelection: null };
        }
      } catch {
        /* ignore in-page bridge error; single HTTP /models runs in parallel */
      }
    }
    return { models: [], defaultSelection: null };
  };

  const defaultFetchHostPresets = async (_locale: WorkbenchLocale): Promise<DshPresetOption[]> => {
    const adapter = getWindow()?.__dshThoughtDagHost?.canvasExecution;
    if (typeof adapter?.listPresets === 'function') {
      try {
        const list = await adapter.listPresets();
        if (Array.isArray(list) && list.length > 0) return list;
      } catch {
        /* fallback handled by catalog core */
      }
    }
    return [];
  };

  const defaultFetchHostSkills = async (input: {
    sessionId?: string;
    workspaceId?: string;
    agentPreset?: string;
  }): Promise<HostSkillsFetchResult> => {
    const { sessionId, workspaceId, agentPreset } = input;
    let routeMissing = false;
    const fetchFn = getFetch();
    if (typeof fetchFn === 'function') {
      try {
        const params = new URLSearchParams();
        if (workspaceId) params.set('workspaceId', workspaceId);
        if (sessionId) params.set('sessionId', sessionId);
        if (agentPreset) params.set('agentPreset', agentPreset);
        const qs = params.toString();
        const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(SKILL_FETCH_TIMEOUT_MS)
          : undefined;
        const res = await fetchFn(`${SKILLS_ROUTE}${qs ? `?${qs}` : ''}`, {
          method: 'GET',
          credentials: 'same-origin',
          ...(signal ? { signal } : {}),
        });
        if (res.ok) {
          clearHostRouteDrift(SKILLS_ROUTE);
          const payload = await res.json().catch(() => null) as {
            skills?: DshSkillOption[];
            workspaceSignals?: string[];
          } | null;
          if (Array.isArray(payload?.skills)) {
            const signals = Array.isArray(payload.workspaceSignals) ? payload.workspaceSignals : [];
            return { skills: payload.skills, workspaceSignals: signals, status: 'ok', cacheable: true };
          }
        } else if (res.status === 404) {
          routeMissing = true;
          reportHostRouteDrift(SKILLS_ROUTE, {
            hasLiveHost: Boolean(getWindow()?.__dshThoughtDagHost),
          });
        }
      } catch {
        /* fall back to in-page host bridge */
      }
    }

    const listSkills = getWindow()?.__dshThoughtDagHost?.canvasExecution?.listSkills;
    if (typeof listSkills === 'function') {
      try {
        const effectiveSessionId = sessionId || resolveFallbackWorkspaceSessionId(runtime.materialsHost, workspaceId);
        const raw = routeMissing
          ? (effectiveSessionId ? await listSkills(effectiveSessionId) : [])
          : await listSkills({
            ...(effectiveSessionId ? { sessionId: effectiveSessionId } : {}),
            ...(workspaceId ? { workspaceId } : {}),
            ...(agentPreset ? { agentPreset } : {}),
          });
        const normalized = Array.isArray(raw) ? raw : [];
        if (normalized.length > 0 || !routeMissing) {
          return {
            skills: normalized,
            workspaceSignals: [],
            status: 'ok',
            cacheable: normalized.length > 0,
          };
        }
      } catch {
        /* fall through to unavailable */
      }
    }

    return { skills: [], workspaceSignals: [], status: 'unavailable', cacheable: false };
  };

  return createHostEnvironmentPortCore({
    getDesktopBridge,
    events,
    runtime,
    fetchHostModelCatalog: options.fetchHostModelCatalog ?? defaultFetchHostModelCatalog,
    fetchHttpModels: options.fetchHttpModels ?? (() => listModels(getFetch() ?? undefined)),
    fetchHostPresets: options.fetchHostPresets ?? defaultFetchHostPresets,
    fetchHostSkills: options.fetchHostSkills ?? defaultFetchHostSkills,
    skillCacheTtlMs: options.skillCacheTtlMs,
    readConnectionSummary,
    canOpenModelConnection,
    openModelConnection,
    canOpenDshSettings,
    openDshSettings,
  });
}

// ── In-Memory Fake Adapter (Zero Global Window Patching) ─────────────────────

export interface RecordedDownload {
  filename: string;
  text: string;
  mimeType: string;
}

export interface InMemoryHostEnvironmentOptions {
  desktop?: DesktopBridge | null;
  storage?: StorageLike | null | Record<string, string>;
  fetch?: typeof fetch | null;
  materialsHost?: MaterialsHost;
  canvasSnapshots?: Record<string, unknown>;
  clipboardHandler?: (text: string) => Promise<void> | void;
  notificationPermission?: NotificationPermissionState;
  requestNotificationPermission?: () => Promise<NotificationPermissionState>;
  fetchHostModelCatalog?: () => Promise<HostModelCatalog>;
  fetchHttpModels?: () => Promise<HttpModelsPayload>;
  fetchHostPresets?: (locale: WorkbenchLocale) => Promise<DshPresetOption[]>;
  skills?:
    | HostSkillsFetchResult
    | readonly DshSkillOption[]
    | ((input: {
      sessionId?: string;
      workspaceId?: string;
      agentPreset?: string;
    }) => Promise<HostSkillsFetchResult> | HostSkillsFetchResult);
  skillCacheTtlMs?: number;
  initialModelCatalog?: HostModelCatalog | null;
  initialHttpModels?: HttpModelsPayload | null;
  initialPresets?: readonly DshPresetOption[] | null;
  readConnectionSummary?: () => HostModelConnectionSummary | null;
  canOpenModelConnection?: () => boolean;
  openModelConnection?: (options?: { tab?: 'magpie' | 'deepseek' }) => boolean;
  canOpenDshSettings?: () => boolean;
  openDshSettings?: (sectionId?: string) => boolean;
  fastDecisionClient?: FastDecisionModelsReader;
  initialFastDecisionModels?: FastDecisionFetchResult<FastDecisionModelsSnapshot> | null;
  readHostDiagnostics?: () => Promise<HostDiagnosticsSnapshot>;
  now?: () => Date;
}

export interface InMemoryHostEnvironmentPort extends HostEnvironmentPort {
  setDesktopBridge(desktop: DesktopBridge | null): void;
  readonly storageMap: Map<string, string>;
  readonly downloads: RecordedDownload[];
  readonly clipboardWrites: string[];
  readonly openedExternalUrls: string[];
  readonly openModelConnectionCalls: Array<{ tab?: 'magpie' | 'deepseek' } | undefined>;
  readonly openDshSettingsCalls: Array<string | undefined>;
}

export interface InMemoryDesktopCapabilitiesBridgeHandle {
  readonly bridge: DesktopCapabilitiesBridge;
  readonly permissions: DesktopPermissionsBridge;
  readonly overlays: DesktopOverlaysBridge;
  getSnapshotSync(): DesktopCapabilitiesSnapshot;
  readonly openedPermissionTargets: DesktopPermissionSettingsTarget[];
  readonly subtitleBarPayloads: Record<string, unknown>[];
  readonly screenInkPayloads: Record<string, unknown>[];
  emitSubtitleBarEvent(event: Record<string, unknown>): void;
  emitScreenInkEvent(event: Record<string, unknown>): void;
}

export function createInMemoryDesktopCapabilitiesBridge(options: {
  initialPrefs?: Record<string, unknown>;
  safeMode?: boolean;
  mediaStatus?: Partial<DesktopMediaPermissionSnapshot>;
} = {}): InMemoryDesktopCapabilitiesBridgeHandle {
  const safeMode = Boolean(options.safeMode);
  let prefs = normalizeDesktopCapabilitiesPrefs({
    ...DEFAULT_DESKTOP_CAPABILITIES_PREFS,
    ...(options.initialPrefs ?? {}),
  });
  const booted = resolveEffectiveDesktopCapabilities(prefs, { safeMode });
  const listeners = new Set<(snapshot: DesktopCapabilitiesSnapshot) => void>();
  const openedPermissionTargets: DesktopPermissionSettingsTarget[] = [];
  const subtitleBarPayloads: Record<string, unknown>[] = [];
  const subtitleBarListeners = new Set<(event: Record<string, unknown>) => void>();
  const screenInkPayloads: Record<string, unknown>[] = [];
  const screenInkListeners = new Set<(event: Record<string, unknown>) => void>();

  const getSnapshotSync = (): DesktopCapabilitiesSnapshot => {
    const effective = resolveEffectiveDesktopCapabilities(prefs, { safeMode });
    const restartRequired =
      effective.cuaEnabled !== booted.cuaEnabled
      || effective.voiceListeningEnabled !== booted.voiceListeningEnabled;
    return Object.freeze({
      prefs,
      effective,
      safeMode,
      blockSystemInput: DESKTOP_CUA_BLOCK_SYSTEM_INPUT,
      restartRequired,
    });
  };

  const emit = (snap: DesktopCapabilitiesSnapshot) => {
    for (const listener of [...listeners]) {
      try {
        listener(snap);
      } catch {
        /* subscriber owns errors */
      }
    }
  };

  const applyPatch = (rawPatch: DesktopCapabilitiesPrefsPatch): DesktopCapabilitiesSnapshot => {
    const clean = sanitizeDesktopCapabilitiesPatch(rawPatch);
    if (Object.keys(clean).length > 0) {
      prefs = normalizeDesktopCapabilitiesPrefs({ ...prefs, ...clean });
    }
    const snap = getSnapshotSync();
    emit(snap);
    return snap;
  };

  const bridge: DesktopCapabilitiesBridge = Object.freeze({
    get: async () => getSnapshotSync(),
    update: async (patch: DesktopCapabilitiesPrefsPatch) => applyPatch(patch),
    pauseAll: async () => applyPatch({
      voiceListeningEnabled: false,
      timelineMemoryEnabled: false,
      cuaEnabled: false,
    }),
    onChange: (listener: (snapshot: DesktopCapabilitiesSnapshot) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });

  const permissions: DesktopPermissionsBridge = Object.freeze({
    getMediaStatus: async () => Object.freeze({
      microphone: options.mediaStatus?.microphone ?? 'not-determined',
      screen: options.mediaStatus?.screen ?? 'not-determined',
    }),
    openSystemSettings: async (
      target: DesktopPermissionSettingsTarget,
      _options?: DesktopPermissionSettingsOpenOptions,
    ) => {
      openedPermissionTargets.push(target);
      return true;
    },
  });

  const overlays: DesktopOverlaysBridge = Object.freeze({
    syncSubtitleBar: async (payload: Record<string, unknown>) => {
      subtitleBarPayloads.push(payload);
      return true;
    },
    onSubtitleBarEvent: (listener: (event: Record<string, unknown>) => void) => {
      subtitleBarListeners.add(listener);
      return () => {
        subtitleBarListeners.delete(listener);
      };
    },
    dispatchScreenInk: async (payload: Record<string, unknown>) => {
      screenInkPayloads.push(payload);
      return true;
    },
    onScreenInkEvent: (listener: (event: Record<string, unknown>) => void) => {
      screenInkListeners.add(listener);
      return () => {
        screenInkListeners.delete(listener);
      };
    },
  });

  const emitSubtitleBarEvent = (event: Record<string, unknown>): void => {
    for (const listener of [...subtitleBarListeners]) {
      try {
        listener(event);
      } catch {
        /* isolate listener errors */
      }
    }
  };

  const emitScreenInkEvent = (event: Record<string, unknown>): void => {
    for (const listener of [...screenInkListeners]) {
      try {
        listener(event);
      } catch {
        /* isolate listener errors */
      }
    }
  };

  return {
    bridge,
    permissions,
    overlays,
    getSnapshotSync,
    openedPermissionTargets,
    subtitleBarPayloads,
    screenInkPayloads,
    emitSubtitleBarEvent,
    emitScreenInkEvent,
  };
}

export function createInMemoryStorage(initial?: Record<string, string>): {
  storage: StorageLike;
  map: Map<string, string>;
} {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  const storage: StorageLike = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
  };
  return { storage, map };
}

export function createInMemoryHostEnvironmentPort(
  options: InMemoryHostEnvironmentOptions = {},
): InMemoryHostEnvironmentPort {
  let desktopBridge: DesktopBridge | null = options.desktop ?? null;
  const downloads: RecordedDownload[] = [];
  const clipboardWrites: string[] = [];
  const openedExternalUrls: string[] = [];
  const openModelConnectionCalls: Array<{ tab?: 'magpie' | 'deepseek' } | undefined> = [];
  const openDshSettingsCalls: Array<string | undefined> = [];
  const snapshots = new Map<string, unknown>(Object.entries(options.canvasSnapshots ?? {}));

  const storageInit = options.storage === null
    ? { storage: null as StorageLike | null, map: new Map<string, string>() }
    : (options.storage && typeof (options.storage as StorageLike).getItem === 'function')
      ? { storage: options.storage as StorageLike, map: new Map<string, string>() }
      : createInMemoryStorage(options.storage as Record<string, string> | undefined);

  const openDrawerListeners = new Set<(detail: OpenDrawerEventDetail) => void>();
  const openImportMaterialsListeners = new Set<(detail: OpenImportMaterialsEventDetail) => void>();
  const workspaceBoundListeners = new Set<(detail: WorkspaceBoundEventDetail) => void>();
  const conventionSavedListeners = new Set<(detail: WorkspaceConventionSavedEventDetail) => void>();
  const defaultWorkspaceListeners = new Set<(detail: DefaultWorkspaceChangedEventDetail) => void>();
  const modelConnectionListeners = new Set<() => void>();

  const events: HostEnvironmentEventsPort = {
    emitOpenDrawer(detail) {
      for (const listener of [...openDrawerListeners]) listener(detail);
    },
    onOpenDrawer(listener) {
      openDrawerListeners.add(listener);
      return () => { openDrawerListeners.delete(listener); };
    },
    emitOpenImportMaterials(detail = {}) {
      for (const listener of [...openImportMaterialsListeners]) listener(detail);
    },
    onOpenImportMaterials(listener) {
      openImportMaterialsListeners.add(listener);
      return () => { openImportMaterialsListeners.delete(listener); };
    },
    emitWorkspaceBound(detail) {
      for (const listener of [...workspaceBoundListeners]) listener(detail);
    },
    onWorkspaceBound(listener) {
      workspaceBoundListeners.add(listener);
      return () => { workspaceBoundListeners.delete(listener); };
    },
    emitWorkspaceConventionSaved(detail) {
      for (const listener of [...conventionSavedListeners]) listener(detail);
    },
    onWorkspaceConventionSaved(listener) {
      conventionSavedListeners.add(listener);
      return () => { conventionSavedListeners.delete(listener); };
    },
    emitDefaultWorkspaceChanged(detail) {
      const normalized: DefaultWorkspaceChangedEventDetail = {
        defaultWorkspaceId: typeof detail.defaultWorkspaceId === 'string' && detail.defaultWorkspaceId.trim()
          ? detail.defaultWorkspaceId.trim()
          : null,
      };
      for (const listener of [...defaultWorkspaceListeners]) listener(normalized);
    },
    onDefaultWorkspaceChanged(listener) {
      defaultWorkspaceListeners.add(listener);
      return () => { defaultWorkspaceListeners.delete(listener); };
    },
    emitModelConnectionChanged() {
      for (const listener of [...modelConnectionListeners]) listener();
    },
    onModelConnectionChanged(listener) {
      modelConnectionListeners.add(listener);
      return () => { modelConnectionListeners.delete(listener); };
    },
  };

  let permission: NotificationPermissionState = options.notificationPermission ?? 'unavailable';

  const runtime: HostEnvironmentRuntimePort = {
    storage: storageInit.storage,
    fetch: options.fetch ?? null,
    materialsHost: options.materialsHost ?? createInMemoryMaterialsHost(),
    fastDecisionClient: options.fastDecisionClient ?? {
      fetchModels: async () => options.initialFastDecisionModels ?? { ok: false, offline: true, error: 'offline' },
    },
    initialFastDecisionModels: options.initialFastDecisionModels ?? null,
    canSyncHostState() {
      return typeof options.fetch === 'function';
    },
    downloadText(filename, text, mimeType = 'application/json') {
      downloads.push({ filename, text, mimeType });
    },
    async writeClipboard(text) {
      if (options.clipboardHandler) {
        await options.clipboardHandler(text);
      }
      clipboardWrites.push(text);
    },
    async readCanvasSnapshot(storageKey) {
      return snapshots.get(storageKey);
    },
    async openExternalUrl(url) {
      if (typeof desktopBridge?.wizard?.openExternalUrl === 'function') {
        await desktopBridge.wizard.openExternalUrl(url);
      }
      openedExternalUrls.push(url);
    },
    getNotificationPermission() {
      return permission;
    },
    async requestNotificationPermission() {
      if (options.requestNotificationPermission) {
        permission = await options.requestNotificationPermission();
      }
      return permission;
    },
    readHostDiagnostics: options.readHostDiagnostics ?? (async () => ({
      version: null,
      sessionCount: null,
      error: null,
    })),
    clearLegacySecretStorage() {
      if (!storageInit.storage) return;
      for (const key of LEGACY_SECRET_KEYS) {
        storageInit.storage.removeItem(key);
      }
    },
    now: options.now ?? (() => new Date()),
  };

  const core = createHostEnvironmentPortCore({
    getDesktopBridge: () => desktopBridge,
    events,
    runtime,
    fetchHostModelCatalog: options.fetchHostModelCatalog ?? (async () => (
      options.initialModelCatalog ?? { models: [HOST_DEFAULT_MODEL_OPTION], defaultSelection: null }
    )),
    fetchHttpModels: options.fetchHttpModels ?? (async () => (
      options.initialHttpModels ?? { models: [], default: null, defaultSelection: null, capabilities: null }
    )),
    fetchHostPresets: options.fetchHostPresets ?? (async (locale) => (
      options.initialPresets ? [...options.initialPresets] : [...buildLocalizedPresetList(FALLBACK_DSH_PRESETS, locale)]
    )),
    fetchHostSkills: async (input) => {
      if (typeof options.skills === 'function') {
        return options.skills(input);
      }
      if (Array.isArray(options.skills)) {
        return {
          skills: [...options.skills],
          workspaceSignals: [],
          status: 'ok',
          cacheable: true,
        };
      }
      if (options.skills) {
        return options.skills as HostSkillsFetchResult;
      }
      return { skills: [], workspaceSignals: [], status: 'ok', cacheable: true };
    },
    skillCacheTtlMs: options.skillCacheTtlMs,
    readConnectionSummary: options.readConnectionSummary ?? (() => null),
    canOpenModelConnection: options.canOpenModelConnection ?? (() => typeof options.openModelConnection === 'function'),
    openModelConnection: (opts) => {
      openModelConnectionCalls.push(opts);
      return options.openModelConnection ? options.openModelConnection(opts) : false;
    },
    canOpenDshSettings: options.canOpenDshSettings ?? (() => typeof options.openDshSettings === 'function'),
    openDshSettings: (sectionId) => {
      openDshSettingsCalls.push(sectionId);
      return options.openDshSettings ? options.openDshSettings(sectionId) : false;
    },
    initialModelCatalog: options.initialModelCatalog,
    initialHttpModels: options.initialHttpModels,
    initialPresets: options.initialPresets,
  });

  return {
    ...core,
    setDesktopBridge(next) {
      desktopBridge = next;
    },
    storageMap: storageInit.map,
    downloads,
    clipboardWrites,
    openedExternalUrls,
    openModelConnectionCalls,
    openDshSettingsCalls,
  };
}

// ── Default Port Singleton & Test Scoping Seam ───────────────────────────────

let defaultPort: HostEnvironmentPort | null = null;

export function getDefaultHostEnvironmentPort(): HostEnvironmentPort {
  if (!defaultPort) {
    defaultPort = createBrowserHostEnvironmentPort();
  }
  return defaultPort;
}

export function setDefaultHostEnvironmentPort(port: HostEnvironmentPort): void {
  defaultPort = port;
}

export function resetDefaultHostEnvironmentPort(): void {
  defaultPort = null;
}

export function withHostEnvironmentPort<T>(port: HostEnvironmentPort, fn: () => T): T {
  const previous = defaultPort;
  defaultPort = port;
  try {
    return fn();
  } finally {
    defaultPort = previous;
  }
}

export async function withHostEnvironmentPortAsync<T>(
  port: HostEnvironmentPort,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = defaultPort;
  defaultPort = port;
  try {
    return await fn();
  } finally {
    defaultPort = previous;
  }
}

// ── Convenience Event Helper & React Hooks (Stable Snapshots) ────────────────

export function emitOpenDrawer(
  detail: OpenDrawerEventDetail,
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): void {
  env.events.emitOpenDrawer(detail);
}

export function useHostModelCatalog(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
  options: { enabled?: boolean } = {},
): HostModelCatalogSnapshot {
  const enabled = options.enabled !== false;
  const snapshot = useSyncExternalStore(
    env.catalog.subscribeModelCatalog,
    env.catalog.getModelCatalogSnapshot,
    env.catalog.getModelCatalogSnapshot,
  );

  useEffect(() => {
    if (!enabled) return;
    void env.catalog.ensureModelCatalogLoaded();
  }, [env, enabled]);

  return snapshot;
}
