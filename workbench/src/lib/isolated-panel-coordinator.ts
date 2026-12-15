/**
 * Unified Isolated Panel Protocol Engine, Read-Only Return Executor, PNG Export Handoff,
 * Presentation Mode State Machine, and Modal-Aware Escape Coordinator (ADR-0016 / ADR-0020 / ADR-0022 / ADR-0023 / ADR-0034).
 *
 * Designed as one deep module backed directly by concrete Zustand stores
 * (`useWorkbench`, `useSessionStageStore`, `PresentationModeStore`) plus narrow
 * browser-edge hooks (origin, window keydown listeners, PNG download, modal dialog query):
 * - Single Presentation Mode truth shared by Workspace Report Stage (Session Mode)
 *   and `sidebar-bridge.ts`.
 * - Single unified `parseSandboxReturnMessage` return executor serving Session Mode,
 *   Workspace Report Stage, and Canvas-hosted Generative Micro-App Artifacts with
 *   surface-scoped `onPrefillFollowup` and `onCite` hooks (preventing Canvas-to-Session leakage).
 */
import {
  BASE_STAGE_ACTIONS,
  canonicalizeReportFilters,
  containsUnsafeHtmlOrScript,
  normalizeReportStageCard,
  parseSandboxReturnMessage,
  type FocusedEntityRef,
  type IsolatedPanelReadOnlyReturnEvent,
  type ReportFilterDef,
  type ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  GENERATIVE_ARTIFACT_READ_ASSET_RESULT_TYPE,
  GENERATIVE_ARTIFACT_READ_ASSET_TYPE,
  MAX_BRIDGE_READ_ASSET_BYTES,
  WORKBENCH_THEME_TOKEN_MAPS,
  getWorkbenchThemeTokenMap,
  type GenerativeWorkbenchThemeId,
  type WorkbenchThemeTokenMap,
} from '../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import {
  CONFINED_ASSET_ROUTE_PREFIX,
  CONFINED_RUNTIME_WORKSPACE_ID,
  buildConfinedAssetBases,
  normalizeConfinedArtifactId,
  normalizeConfinedWorkspaceId,
  parseConfinedAssetPathname,
} from '../../../packages/workbench-protocols/src/confined-asset-contract.mjs';
import {
  hasOpenModalDialog,
  type ModalDialogQueryRoot,
} from './a11y.ts';
import {
  normalizeWorkbenchTheme,
  type WorkbenchLocale,
  type WorkbenchTheme,
} from './settings.ts';
import {
  isWorkbenchRoute,
  type WorkbenchRoute,
} from './ui-slice.ts';
import {
  asRecord,
  stageWorkspaceKey,
  type CitedReportChip,
  type IsolatedPanelInitPayload,
  type StageFallbackNotice,
  type WorkspaceStageSlice,
} from './session-stage/types.ts';
import {
  areFilterValuesEqual,
  resolveEffectiveSharedFilterDefs,
} from './session-stage/stage-filtering.ts';
import {
  INACTIVE_PRESENTATION_MODE_STATE,
  createPresentationModeStore,
  defaultPresentationModeStore,
  enterStagePresentationForSlice,
  handleStagePresentationKeyDown,
  isPresentationActiveForContext,
  sanitizePresentationNotice,
  selectPrimaryPresentationCardId,
  usePresentationMode,
  type PresentationContextKind,
  type PresentationModeState,
  type PresentationModeStore,
  type StagePresentationKeyEventLike,
  type StagePresentationKeyOptions,
} from './presentation-mode-store.ts';
import { sendReportCardToCanvas } from './session-canvas-handoff.ts';
import {
  useSessionStageStore,
  type SessionStageStoreApi,
} from './session-stage-store.ts';
import { useWorkbench } from '../store.ts';

export {
  INACTIVE_PRESENTATION_MODE_STATE,
  createPresentationModeStore,
  defaultPresentationModeStore,
  enterStagePresentationForSlice,
  handleStagePresentationKeyDown,
  isPresentationActiveForContext,
  sanitizePresentationNotice,
  selectPrimaryPresentationCardId,
  usePresentationMode,
  type IsolatedPanelInitPayload,
  type PresentationContextKind,
  type PresentationModeState,
  type PresentationModeStore,
  type StagePresentationKeyEventLike,
  type StagePresentationKeyOptions,
};

// ── Return Event & Protocol Types ────────────────────────────────────────────

export type IsolatedPanelStageSelectEvent = Extract<
  IsolatedPanelReadOnlyReturnEvent,
  { type: 'phytory:stage-select' }
>;
export type IsolatedPanelStageCiteEvent = Extract<
  IsolatedPanelReadOnlyReturnEvent,
  { type: 'phytory:stage-cite' }
>;
export type IsolatedPanelStagePrefillEvent = Extract<
  IsolatedPanelReadOnlyReturnEvent,
  { type: 'phytory:stage-prefill' }
>;
export type IsolatedPanelStageActionRequestEvent = Extract<
  IsolatedPanelReadOnlyReturnEvent,
  { type: 'phytory:stage-action-request' }
>;
export type IsolatedPanelStageSendCanvasEvent = Extract<
  IsolatedPanelReadOnlyReturnEvent,
  { type: 'phytory:stage-send-canvas' }
>;
export type IsolatedPanelStagePresentationEvent = Extract<
  IsolatedPanelReadOnlyReturnEvent,
  { type: 'phytory:stage-presentation' }
>;
export type IsolatedPanelStageExportImageEvent = Extract<
  IsolatedPanelReadOnlyReturnEvent,
  { type: 'phytory:stage-export-image' }
>;

export interface IsolatedPanelImageExportResult {
  ok: boolean;
  filename: string;
  error?: string;
}

export interface IsolatedPanelExportImageResultMessage {
  type: 'phytory:export-image-result';
  panelId: string;
  ok: boolean;
  filename: string;
  error?: string;
  readOnly: true;
}

export interface IsolatedPanelThemeChangedMessage {
  type: 'phytory:theme-changed';
  panelId: string;
  theme: WorkbenchTheme;
  themeTokens?: WorkbenchThemeTokenMap;
  readOnly: true;
}

export interface IsolatedPanelInitMessage {
  type: 'phytory:panel-init';
  panelId: string;
  locale: WorkbenchLocale;
  theme: WorkbenchTheme;
  themeTokens?: WorkbenchThemeTokenMap;
  allThemeTokens?: Readonly<Record<GenerativeWorkbenchThemeId, WorkbenchThemeTokenMap>>;
  projectId: string | null;
  payload: unknown;
}

export interface IsolatedPanelStageAction {
  id: string;
  action: string;
  params?: Record<string, unknown>;
}

export interface IsolatedPanelStageActionMessage {
  type: 'phytory:stage-action';
  panelId: string;
  action: string;
  params: Record<string, unknown>;
  readOnly: true;
}

export interface IsolatedPanelReturnRejectedInfo {
  panelId: string;
  type: string;
  error: string;
}

export interface IsolatedPanelCanvasHandoffResult {
  ok: boolean;
  nodeId?: string;
  deduplicated?: boolean;
  error?: string;
}

export type IsolatedPanelReturnEvent = IsolatedPanelReadOnlyReturnEvent;

export type IsolatedPanelReturnResult =
  | {
      handled: true;
      event: IsolatedPanelReturnEvent;
      snapshotCard?: ReportStageCard;
      exportResult?: IsolatedPanelImageExportResult;
      handoff?: IsolatedPanelCanvasHandoffResult;
    }
  | {
      handled: false;
      rejected: true;
      type: string;
      error: string;
      notice: StageFallbackNotice;
    };

export type IsolatedPanelStageReturnHandler = (
  rawMessage: unknown,
  transportRejection?: IsolatedPanelReturnRejectedInfo,
) => (Pick<IsolatedPanelReturnResult, 'handled'> & {
  event?: IsolatedPanelReturnEvent;
  exportResult?: IsolatedPanelImageExportResult;
  error?: string;
}) | void;

export interface RuntimeOrigin {
  readonly opaque: boolean;
  isSameOrigin(other: RuntimeOrigin): boolean;
}

export interface RuntimeOriginCtor {
  new (...args: never[]): RuntimeOrigin;
  from(value: unknown): RuntimeOrigin;
}

export interface IsolatedPanelMessageEventLike {
  source: MessageEventSource | null;
  origin: string;
  data: unknown;
}

export interface IsolatedPanelMessageContext {
  panelId: string;
  iframeWindow: Window | null;
  expectedOrigin: string;
  assetScopeId?: string | null;
  artifactId?: string | null;
  fetchAsset?: typeof fetch;
  pinnedOpaqueOriginRef?: { current: RuntimeOrigin | null };
  runtimeOriginCtor?: RuntimeOriginCtor | null;
  onReady: () => void;
  onNavigateRoute: (route: WorkbenchRoute) => void;
  onFocusNode: (nodeId: string) => void;
  onStageReturn?: IsolatedPanelStageReturnHandler;
}

export type IsolatedPanelDispatchResult =
  | {
      handled: true;
      event:
        | IsolatedPanelReturnEvent
        | {
            type:
              | 'phytory:panel-ready'
              | 'phytory:navigate-route'
              | 'phytory:focus-node'
              | 'phytory:stage-read-asset';
          };
    }
  | { handled: false; ignored: true; rejected?: false; reason: string }
  | { handled: false; ignored?: false; rejected: true; error: string };

export interface IsolatedPanelBridgeWindow {
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
}

export interface IsolatedPanelBridgeOptions {
  expectedOrigin: string;
  getIframeWindow: () => Window | null;
  panelIdRef: { current: string };
  assetScopeIdRef?: { current: string | null };
  artifactIdRef?: { current: string | null };
  fetchAsset?: typeof fetch;
  pinnedOpaqueOriginRef: { current: RuntimeOrigin | null };
  runtimeOriginCtor?: RuntimeOriginCtor | null;
  onReady: () => void;
  onNavigateRoute: (route: WorkbenchRoute) => void;
  onFocusNode: (nodeId: string) => void;
  onStageReturnRef: { current?: IsolatedPanelStageReturnHandler };
}

// ── Folded Host-Mediated PNG Export ──────────────────────────────────────────

export type PngDownloadAdapter = (filename: string, bytes: Uint8Array) => { ok: boolean; error?: string };

const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';
const BASE64_BODY_RE = /^[A-Za-z0-9+/=]+$/;

export function decodePngDataUrlToBytes(dataUrl: string): Uint8Array | null {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
    return null;
  }
  const base64 = dataUrl.slice(PNG_DATA_URL_PREFIX.length);
  if (base64.length < 16 || !BASE64_BODY_RE.test(base64)) {
    return null;
  }
  try {
    if (typeof atob === 'function') {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    }
    if (typeof Buffer === 'function') {
      return new Uint8Array(Buffer.from(base64, 'base64'));
    }
  } catch {
    return null;
  }
  return null;
}

function browserDownloadPngBytes(filename: string, bytes: Uint8Array): { ok: boolean; error?: string } {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return { ok: false, error: 'Browser download API is unavailable' };
  }
  let objectUrl: string | null = null;
  let anchor: HTMLAnchorElement | null = null;
  try {
    const blob = new Blob([bytes as BlobPart], { type: 'image/png' });
    objectUrl = URL.createObjectURL(blob);
    anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    const hostContainer = document.body ?? document.documentElement;
    hostContainer?.appendChild?.(anchor);
    anchor.click();
    return { ok: true };
  } catch (caught) {
    return {
      ok: false,
      error: caught instanceof Error ? caught.message : String(caught),
    };
  } finally {
    anchor?.remove?.();
    if (objectUrl && typeof URL.revokeObjectURL === 'function') {
      const toRevoke = objectUrl;
      if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
        window.setTimeout(() => URL.revokeObjectURL(toRevoke), 1000);
      } else {
        URL.revokeObjectURL(toRevoke);
      }
    }
  }
}

/**
 * Host-mediated safe PNG download for sandboxed isolated panels (`sandbox="allow-scripts"`).
 * Decodes validated base64 PNG data into bytes and delegates delivery to the browser or injected adapter.
 */
export function exportIsolatedPanelPngDataUrl(
  filename: string,
  dataUrl: string,
  downloadAdapter?: PngDownloadAdapter,
): IsolatedPanelImageExportResult {
  if (
    !downloadAdapter
    && (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function')
  ) {
    return { ok: false, filename, error: 'Browser download API is unavailable' };
  }
  const bytes = decodePngDataUrlToBytes(dataUrl);
  if (!bytes || bytes.byteLength === 0) {
    return { ok: false, filename, error: 'Invalid PNG base64 data URL' };
  }
  const deliver = downloadAdapter ?? browserDownloadPngBytes;
  const delivered = deliver(filename, bytes);
  if (!delivered.ok) {
    return {
      ok: false,
      filename,
      error: delivered.error ?? 'Failed to export PNG image',
    };
  }
  return { ok: true, filename };
}

export function buildIsolatedPanelExportImageResultMessage(
  panelId: string,
  result: IsolatedPanelImageExportResult,
): IsolatedPanelExportImageResultMessage {
  return {
    type: 'phytory:export-image-result',
    panelId,
    ok: result.ok,
    filename: result.filename,
    ...(result.error ? { error: result.error } : {}),
    readOnly: true,
  };
}

// ── Safe URL & Host -> Iframe Protocol Builders ──────────────────────────────

export function resolveSafeIsolatedPanelUrl(
  url: string,
  windowOrigin?: string | null,
): { src: string | null; origin: string } {
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (!trimmed) return { src: null, origin: '' };
  const effectiveOrigin = windowOrigin === undefined
    ? (typeof window === 'undefined' ? null : window.location.origin)
    : windowOrigin;
  if (!effectiveOrigin) {
    return /^\/(?!\/)/.test(trimmed) ? { src: trimmed, origin: '' } : { src: null, origin: '' };
  }
  try {
    const base = new URL(effectiveOrigin);
    const parsed = new URL(trimmed, base);
    if (parsed.protocol === 'phytory-app:') {
      if (base.protocol === 'phytory-app:' && parsed.host === base.host) {
        const origin = parsed.origin !== 'null' ? parsed.origin : `${parsed.protocol}//${parsed.host}`;
        return { src: parsed.href, origin };
      }
      return { src: null, origin: '' };
    }
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && parsed.origin === base.origin
    ) {
      return { src: parsed.href, origin: parsed.origin };
    }
  } catch {
    /* reject malformed or dangerous schemes */
  }
  return { src: null, origin: '' };
}

const ALLOWED_BASE_STAGE_ACTION_SET = new Set<string>(BASE_STAGE_ACTIONS);

export function isValidReadOnlyStageAction(
  candidate: IsolatedPanelStageAction | null | undefined,
): candidate is IsolatedPanelStageAction {
  if (!candidate || typeof candidate !== 'object') return false;
  const action = typeof candidate.action === 'string' ? candidate.action.trim() : '';
  if (!action) return false;
  if (!ALLOWED_BASE_STAGE_ACTION_SET.has(action)) {
    return false;
  }
  const params = candidate.params ?? {};
  if (params === null || typeof params !== 'object' || Array.isArray(params)) return false;
  if (containsUnsafeHtmlOrScript(params)) return false;
  return true;
}

export function buildIsolatedPanelInitMessage(params: {
  panelId: string;
  locale: WorkbenchLocale;
  theme: WorkbenchTheme;
  projectId: string | null;
  payload?: unknown;
  includeThemeTokens?: boolean;
}): IsolatedPanelInitMessage {
  const normalizedTheme = normalizeWorkbenchTheme(params.theme);
  return {
    type: 'phytory:panel-init',
    panelId: params.panelId,
    locale: params.locale,
    theme: normalizedTheme,
    ...(params.includeThemeTokens
      ? {
          themeTokens: getWorkbenchThemeTokenMap(normalizedTheme),
          allThemeTokens: WORKBENCH_THEME_TOKEN_MAPS,
        }
      : {}),
    projectId: params.projectId,
    payload: params.payload ?? null,
  };
}

export function buildIsolatedPanelThemeMessage(
  panelId: string,
  theme: WorkbenchTheme,
  options?: { includeThemeTokens?: boolean },
): IsolatedPanelThemeChangedMessage {
  const normalizedTheme = normalizeWorkbenchTheme(theme);
  return {
    type: 'phytory:theme-changed',
    panelId,
    theme: normalizedTheme,
    ...(options?.includeThemeTokens
      ? { themeTokens: getWorkbenchThemeTokenMap(normalizedTheme) }
      : {}),
    readOnly: true,
  };
}

export function buildIsolatedPanelStageActionMessage(
  panelId: string,
  action: IsolatedPanelStageAction | null | undefined,
): IsolatedPanelStageActionMessage | null {
  if (!isValidReadOnlyStageAction(action)) return null;
  return {
    type: 'phytory:stage-action',
    panelId,
    action: action.action.trim(),
    params: action.params ?? {},
    readOnly: true,
  };
}

// ── Colocated Init Payload, Citation & Snapshot Builders ────────────────────

const EMPTY_PANEL_FILTER_MAP: Record<string, unknown> = Object.freeze({});

/** Build a strictly read-only, memoizable `phytory:panel-init` payload for sandboxed micro-apps. */
export function buildIsolatedPanelInitPayload(params: {
  reportId: string;
  filters?: Record<string, unknown>;
  sharedFilters?: Record<string, unknown>;
  focusedEntity?: FocusedEntityRef | null;
  excludeSemanticMissing?: boolean;
  focused?: boolean;
  compact?: boolean;
  presentationMode?: boolean;
  workspaceId?: string | null;
  artifactId?: string | null;
  isolatedPanelUrl?: string | null;
}): IsolatedPanelInitPayload {
  const normalizedWorkspaceId = normalizeConfinedWorkspaceId(params.workspaceId);
  const assetBases = normalizedWorkspaceId
    ? buildConfinedAssetBases({
        workspaceId: normalizedWorkspaceId,
        artifactId: params.artifactId ?? null,
      })
    : null;
  return {
    reportId: params.reportId,
    filters: params.filters ?? EMPTY_PANEL_FILTER_MAP,
    sharedFilters: params.sharedFilters ?? EMPTY_PANEL_FILTER_MAP,
    focusedEntity: params.focusedEntity ?? null,
    excludeSemanticMissing: params.excludeSemanticMissing,
    readOnly: true as const,
    ...(params.focused ? { focused: true as const } : {}),
    ...(typeof params.compact === 'boolean' ? { compact: params.compact } : {}),
    ...(typeof params.presentationMode === 'boolean' ? { presentationMode: params.presentationMode } : {}),
    ...(normalizedWorkspaceId !== null ? { workspaceId: normalizedWorkspaceId } : {}),
    ...(assetBases ? { assetBases } : {}),
  };
}

/** Build a `CitedReportChip` from a validated `phytory:stage-cite` sandbox return event. */
export function buildIsolatedPanelCitationChip(
  sourceCard: Pick<ReportStageCard, 'id' | 'title' | 'badge'>,
  event: IsolatedPanelStageCiteEvent,
): Omit<CitedReportChip, 'citedAt'> {
  const cit = event.citation;
  const chipId = cit.entityId
    ? `panel:${event.panelId}:${cit.entityId}`.slice(0, 128)
    : `panel:${event.panelId}`;
  const filterParts: string[] = [];
  if (cit.entityLabel) {
    filterParts.push(`实体=${cit.entityLabel}`);
  } else if (cit.entityId) {
    filterParts.push(`实体=${cit.entityId}`);
  }
  if (cit.fields) {
    for (const [k, v] of Object.entries(cit.fields).slice(0, 6)) {
      filterParts.push(`${k}=${String(v)}`);
    }
  }
  return {
    reportId: chipId,
    title: cit.title || sourceCard.title,
    badge: sourceCard.badge,
    ...(filterParts.length > 0 ? { filterSummary: filterParts.join(' · ') } : {}),
    snapshotSummary: cit.summary,
  };
}

/**
 * Format a validated `phytory:stage-cite` event (with or without `draftPrompt`) into a
 * self-contained follow-up draft prompt for Canvas-hosted micro-app cards so citations
 * stay local to the Canvas node without mutating Session Mode state.
 */
export function formatIsolatedPanelCitationFollowupPrompt(
  event: IsolatedPanelStageCiteEvent,
  locale: WorkbenchLocale = 'zh',
): string {
  const isEn = locale === 'en';
  const cit = event.citation;
  const detailParts: string[] = [];
  if (cit.entityLabel) {
    detailParts.push(isEn ? `Entity=${cit.entityLabel}` : `实体=${cit.entityLabel}`);
  } else if (cit.entityId) {
    detailParts.push(isEn ? `Entity=${cit.entityId}` : `实体=${cit.entityId}`);
  }
  if (cit.fields) {
    for (const [k, v] of Object.entries(cit.fields).slice(0, 6)) {
      detailParts.push(`${k}=${String(v)}`);
    }
  }
  const detailSuffix = detailParts.length > 0 ? ` (${detailParts.join(' · ')})` : '';
  const citationLine = `[${cit.title}]${detailSuffix} — ${cit.summary}`;
  if (event.draftPrompt) {
    return `${citationLine}\n\n${event.draftPrompt}`;
  }
  return citationLine;
}

/**
 * Construct a protocol-normalized read-only `ReportStageCard` snapshot from a validated
 * `phytory:stage-send-canvas` sandbox return event for handoff via `onSendReportToCanvas`.
 */
export function buildCardFromIsolatedPanelSendCanvas(
  sourceCard: Pick<ReportStageCard, 'id' | 'badge' | 'source' | 'fingerprint' | 'activeFilters'>,
  event: IsolatedPanelStageSendCanvasEvent,
  slice: WorkspaceStageSlice,
): ReportStageCard | null {
  const rep = event.report;
  const provKey = canonicalizeReportFilters(rep.provenance ?? {});
  const blocksSig = rep.blocks.map((b) => `${b.id}:${b.kind}`).join(',');
  const fingerprint = sourceCard.fingerprint
    ? `${sourceCard.fingerprint}:${event.panelId}:${rep.id}`
    : `panel:${event.panelId}:${rep.id}:${blocksSig}:${provKey}`.slice(0, 160);
  const effectiveActiveFilters = Object.keys(slice.sharedFilters).length > 0
    ? { ...slice.sharedFilters }
    : sourceCard.activeFilters;

  return normalizeReportStageCard({
    id: rep.id,
    kind: 'preset',
    title: rep.title,
    ...(rep.subtitle ? { subtitle: rep.subtitle } : {}),
    badge: rep.badge || sourceCard.badge || '隔离微面板快照',
    source: sourceCard.source || 'session_artifact',
    status: 'ready',
    pinned: false,
    stale: false,
    fingerprint,
    ...(effectiveActiveFilters ? { activeFilters: effectiveActiveFilters } : {}),
    blocks: rep.blocks,
    provenance: {
      ...(rep.provenance ?? {}),
      panelId: event.panelId,
      sourceCardId: sourceCard.id,
      mode: 'isolated-panel',
    },
    updatedAt: Date.now(),
  });
}

// ── Sandboxed Iframe Origin Pinning & Message Engine ─────────────────────────

function getDefaultRuntimeOriginCtor(): RuntimeOriginCtor | null {
  const ctor = (globalThis as Record<string, unknown>).Origin;
  if (typeof ctor === 'function' && typeof (ctor as unknown as RuntimeOriginCtor).from === 'function') {
    return ctor as RuntimeOriginCtor;
  }
  return null;
}

function isIgnorableNonProtocolBroadcast(rawData: unknown): boolean {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return false;
  const proto = Object.getPrototypeOf(rawData);
  if (proto !== Object.prototype && proto !== null) return false;
  const msg = rawData as Record<string, unknown>;
  const type = typeof msg.type === 'string' ? msg.type.trim() : '';
  if (!type) return false;
  return !type.toLowerCase().startsWith('phytory:');
}

function isAllowedSandboxedPanelOrigin(
  event: IsolatedPanelMessageEventLike,
  expectedOrigin: string,
  pinnedOpaqueOriginRef?: { current: RuntimeOrigin | null },
  injectedOriginCtor?: RuntimeOriginCtor | null,
): boolean {
  const OriginCtor = injectedOriginCtor === undefined ? getDefaultRuntimeOriginCtor() : injectedOriginCtor;
  // With `sandbox="allow-scripts"` (no `allow-same-origin`), child origin serializes to opaque `"null"`.
  // This branch is only reached AFTER verifying `event.source === iframeWindow`.
  if (event.origin === 'null') {
    if (OriginCtor && pinnedOpaqueOriginRef) {
      try {
        const senderOrigin = OriginCtor.from(event);
        if (senderOrigin.opaque) {
          if (!pinnedOpaqueOriginRef.current) {
            pinnedOpaqueOriginRef.current = senderOrigin;
          }
          return senderOrigin.isSameOrigin(pinnedOpaqueOriginRef.current);
        }
      } catch {
        // Synthetic MessageEvent in unit tests lacks an internal browser origin;
        // strict `event.source === iframeWindow` verification already anchors this iframe.
      }
    }
    return true;
  }

  if (!expectedOrigin || expectedOrigin === 'null') return false;

  if (OriginCtor) {
    try {
      const trusted = OriginCtor.from(expectedOrigin);
      let sender: RuntimeOrigin;
      try {
        sender = OriginCtor.from(event);
      } catch {
        sender = OriginCtor.from(event.origin);
      }
      return !sender.opaque && sender.isSameOrigin(trusted);
    } catch {
      return false;
    }
  }

  try {
    const candidateUrl = new URL(event.origin);
    const expectedUrl = new URL(expectedOrigin);
    if (expectedUrl.protocol === 'phytory-app:') {
      return candidateUrl.protocol === expectedUrl.protocol && candidateUrl.host === expectedUrl.host;
    }
    return candidateUrl.origin !== 'null' && candidateUrl.origin === expectedUrl.origin;
  } catch {
    return false;
  }
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer === 'function') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return typeof btoa === 'function' ? btoa(binary) : '';
}

function isTextLikeConfinedMime(mimeType: string): boolean {
  const lower = mimeType.toLowerCase();
  return (
    lower.startsWith('text/')
    || lower.includes('json')
    || lower.includes('xml')
    || lower.startsWith('model/obj')
    || lower.startsWith('chemical/x-pdb')
  );
}

function executeConfinedBridgeAssetRead(
  rawData: Record<string, unknown>,
  context: IsolatedPanelMessageContext,
): IsolatedPanelDispatchResult {
  const iframeWindow = context.iframeWindow;
  const replyToChild = (payload: Record<string, unknown>) => {
    if (iframeWindow && typeof iframeWindow.postMessage === 'function') {
      iframeWindow.postMessage(
        {
          type: GENERATIVE_ARTIFACT_READ_ASSET_RESULT_TYPE,
          panelId: context.panelId,
          readOnly: true,
          ...payload,
        },
        '*',
      );
    }
  };

  const rawRequestId = typeof rawData.requestId === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(rawData.requestId.trim())
    ? rawData.requestId.trim()
    : '';
  const check = parseSandboxReturnMessage(rawData, {
    expectedPanelId: context.panelId,
  });
  if (!check.ok || check.event.type !== GENERATIVE_ARTIFACT_READ_ASSET_TYPE) {
    const error = !check.ok ? check.error : 'Invalid asset read request';
    if (rawRequestId) {
      replyToChild({
        requestId: rawRequestId,
        ok: false,
        status: 400,
        error,
      });
    }
    return { handled: false, rejected: true, error };
  }

  const req = check.event;
  const cleanScopeId = normalizeConfinedWorkspaceId(
    typeof context.assetScopeId === 'string' ? context.assetScopeId.trim() : '',
  );
  if (!cleanScopeId || cleanScopeId === CONFINED_RUNTIME_WORKSPACE_ID) {
    replyToChild({
      panelId: req.panelId,
      requestId: req.requestId,
      ok: false,
      status: 403,
      error: 'workspace_scope_unavailable',
    });
    return { handled: true, event: { type: 'phytory:stage-read-asset' } };
  }

  let candidatePathname: string;
  if (req.scope === 'artifact') {
    const cleanArtifactId = normalizeConfinedArtifactId(
      typeof context.artifactId === 'string' ? context.artifactId.trim() : '',
    );
    if (!cleanArtifactId) {
      replyToChild({
        panelId: req.panelId,
        requestId: req.requestId,
        ok: false,
        status: 404,
        error: 'artifact_scope_unavailable',
      });
      return { handled: true, event: { type: 'phytory:stage-read-asset' } };
    }
    candidatePathname = `${CONFINED_ASSET_ROUTE_PREFIX}${encodeURIComponent(cleanScopeId)}/.phytory/artifacts/${encodeURIComponent(cleanArtifactId)}/${req.relPath}`;
  } else {
    candidatePathname = `${CONFINED_ASSET_ROUTE_PREFIX}${encodeURIComponent(cleanScopeId)}/${req.relPath}`;
  }

  const parsed = parseConfinedAssetPathname(candidatePathname);
  if (!parsed.ok || parsed.workspaceId !== cleanScopeId) {
    replyToChild({
      panelId: req.panelId,
      requestId: req.requestId,
      ok: false,
      status: parsed.ok ? 403 : parsed.status,
      error: parsed.ok ? 'cross_workspace_forbidden' : parsed.reason,
    });
    return { handled: true, event: { type: 'phytory:stage-read-asset' } };
  }

  const fetchFn = context.fetchAsset
    ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  if (!fetchFn) {
    replyToChild({
      panelId: req.panelId,
      requestId: req.requestId,
      ok: false,
      status: 503,
      error: 'fetch_unavailable',
    });
    return { handled: true, event: { type: 'phytory:stage-read-asset' } };
  }

  const baseOrigin = context.expectedOrigin && context.expectedOrigin !== 'null'
    ? context.expectedOrigin.replace(/\/+$/, '')
    : '';
  const fetchUrl = baseOrigin ? `${baseOrigin}${candidatePathname}` : candidatePathname;
  const maxBytes = Math.min(parsed.maxBytes, MAX_BRIDGE_READ_ASSET_BYTES);

  void (async () => {
    try {
      const response = await fetchFn(fetchUrl, {
        method: 'GET',
        credentials: 'same-origin',
      });
      if (!response.ok) {
        replyToChild({
          panelId: req.panelId,
          requestId: req.requestId,
          ok: false,
          status: response.status,
          error: `http_${response.status}`,
        });
        return;
      }
      const ab = await response.arrayBuffer();
      if (ab.byteLength > maxBytes) {
        replyToChild({
          panelId: req.panelId,
          requestId: req.requestId,
          ok: false,
          status: 413,
          error: 'payload_too_large',
        });
        return;
      }
      const bytes = new Uint8Array(ab);
      const mimeType = response.headers.get('content-type') || parsed.mimeType;
      const base64 = encodeBytesToBase64(bytes);
      const text = isTextLikeConfinedMime(mimeType)
        ? new TextDecoder('utf-8').decode(bytes)
        : undefined;
      replyToChild({
        panelId: req.panelId,
        requestId: req.requestId,
        ok: true,
        status: response.status,
        mimeType,
        ...(text !== undefined ? { text } : {}),
        base64,
      });
    } catch (err) {
      replyToChild({
        panelId: req.panelId,
        requestId: req.requestId,
        ok: false,
        status: 500,
        error: err instanceof Error && err.message ? err.message.slice(0, 160) : 'asset_fetch_failed',
      });
    }
  })();

  return { handled: true, event: { type: 'phytory:stage-read-asset' } };
}

/**
 * Fail-closed sandboxed iframe postMessage dispatcher for isolated domain panels (ADR-0016 / ADR-0020 / ADR-0022).
 * Enforces `event.source === iframeWindow` and opaque-or-same-origin pinning, handles host-shell
 * lifecycle messages (`panel-ready`, `navigate-route`, `focus-node`), delegates all stage-return
 * events to `onStageReturn`, and posts deterministic `phytory:export-image-result` acks back.
 */
export function dispatchIsolatedPanelMessage(
  event: IsolatedPanelMessageEventLike,
  context: IsolatedPanelMessageContext,
): IsolatedPanelDispatchResult {
  if (!context.iframeWindow || event.source !== context.iframeWindow) {
    return { handled: false, ignored: true, reason: 'source-mismatch' };
  }

  const rawData = event.data;
  const rawType = rawData && typeof rawData === 'object' && typeof (rawData as Record<string, unknown>).type === 'string'
    ? String((rawData as Record<string, unknown>).type).trim()
    : 'unknown';

  if (
    !isAllowedSandboxedPanelOrigin(
      event,
      context.expectedOrigin,
      context.pinnedOpaqueOriginRef,
      context.runtimeOriginCtor,
    )
  ) {
    const error = `Blocked isolated panel message from unauthorized origin "${String(event.origin)}"`;
    context.onStageReturn?.(rawData, { panelId: context.panelId, type: rawType, error });
    return { handled: false, rejected: true, error };
  }

  // Silently ignore third-party browser/extension broadcasts (non-phytory:* messages)
  // after strict event.source === iframeWindow and origin pinning checks.
  if (isIgnorableNonProtocolBroadcast(rawData)) {
    return { handled: false, ignored: true, reason: 'non-protocol-message' };
  }

  if (rawData && typeof rawData === 'object' && !Array.isArray(rawData)) {
    const msg = rawData as Record<string, unknown>;
    const type = typeof msg.type === 'string' ? msg.type.trim() : '';

    switch (type) {
      case 'phytory:panel-ready':
        context.onReady();
        return { handled: true, event: { type: 'phytory:panel-ready' } };
      case 'phytory:navigate-route':
        if (isWorkbenchRoute(msg.route)) {
          context.onNavigateRoute(msg.route);
          return { handled: true, event: { type: 'phytory:navigate-route' } };
        }
        break;
      case 'phytory:focus-node':
        if (typeof msg.nodeId === 'string' && msg.nodeId.trim()) {
          context.onFocusNode(msg.nodeId.trim());
          return { handled: true, event: { type: 'phytory:focus-node' } };
        }
        break;
      case GENERATIVE_ARTIFACT_READ_ASSET_TYPE:
        return executeConfinedBridgeAssetRead(msg, context);
      default:
        break;
    }
  }

  if (!context.onStageReturn) {
    const error = `Stage return channel is unavailable for isolated panel "${context.panelId}" (${rawType})`;
    return { handled: false, rejected: true, error };
  }

  const outcome = context.onStageReturn(rawData);
  if (outcome && outcome.handled && outcome.event) {
    if (outcome.event.type === 'phytory:stage-export-image' && typeof context.iframeWindow.postMessage === 'function') {
      const exportResult = outcome.exportResult ?? { ok: true, filename: outcome.event.filename };
      context.iframeWindow.postMessage(
        buildIsolatedPanelExportImageResultMessage(outcome.event.panelId, exportResult),
        '*',
      );
    }
    return { handled: true, event: outcome.event };
  }

  const rejectionError = outcome && !outcome.handled && outcome.error
    ? outcome.error
    : `Isolated panel return message "${rawType}" was rejected`;
  if (rawType === 'phytory:stage-export-image' && typeof context.iframeWindow.postMessage === 'function') {
    const rawRec = rawData && typeof rawData === 'object' ? (rawData as Record<string, unknown>) : null;
    const rawFilename = typeof rawRec?.filename === 'string' ? rawRec.filename.slice(0, 128) : '';
    context.iframeWindow.postMessage(
      buildIsolatedPanelExportImageResultMessage(context.panelId, {
        ok: false,
        filename: rawFilename,
        error: rejectionError,
      }),
      '*',
    );
  }
  return {
    handled: false,
    rejected: true,
    error: rejectionError,
  };
}

/**
 * Attach a single window `message` bridge anchored to an iframe origin.
 * Reads changing `panelId` and `onStageReturn` from refs so parent re-renders
 * never tear down the listener, reset `ready`, or drop `pinnedOpaqueOriginRef`.
 */
export function attachIsolatedPanelBridge(
  hostWindow: IsolatedPanelBridgeWindow,
  options: IsolatedPanelBridgeOptions,
): () => void {
  const onMessage = (event: MessageEvent<unknown>) => {
    dispatchIsolatedPanelMessage(event, {
      panelId: options.panelIdRef.current,
      iframeWindow: options.getIframeWindow(),
      expectedOrigin: options.expectedOrigin,
      assetScopeId: options.assetScopeIdRef?.current ?? null,
      artifactId: options.artifactIdRef?.current ?? null,
      fetchAsset: options.fetchAsset,
      pinnedOpaqueOriginRef: options.pinnedOpaqueOriginRef,
      runtimeOriginCtor: options.runtimeOriginCtor,
      onReady: options.onReady,
      onNavigateRoute: options.onNavigateRoute,
      onFocusNode: options.onFocusNode,
      onStageReturn: options.onStageReturnRef.current,
    });
  };
  hostWindow.addEventListener('message', onMessage);
  return () => hostWindow.removeEventListener('message', onMessage);
}

// ── Concrete-Store Deep Coordinator & Narrow Browser-Edge Hooks ──────────────

export interface CreateWorkbenchPanelCoordinatorOptions {
  readonly workbenchStore?: typeof useWorkbench;
  readonly stageStore?: SessionStageStoreApi;
  readonly presentationStore?: PresentationModeStore;
  readonly getRuntimeOriginCtor?: () => RuntimeOriginCtor | null;
  readonly addWindowKeyDownListener?: (listener: (event: StagePresentationKeyEventLike) => void) => () => void;
  readonly downloadPngBytes?: PngDownloadAdapter;
  readonly hasOpenModalDialog?: (
    root: ModalDialogQueryRoot | null,
    event: Pick<StagePresentationKeyEventLike, 'target' | 'composedPath'>,
  ) => boolean;
}

export interface IsolatedPanelReturnTarget {
  readonly kind: 'stage';
  readonly workspaceId: string | null;
  readonly card: ReportStageCard;
  readonly panelId?: string;
  readonly locale?: WorkbenchLocale;
  readonly readOnly?: boolean;
  readonly sharedFilterDefs?: readonly ReportFilterDef[];
  readonly refresh?: boolean;
  readonly onPrefillFollowup?: (
    draftPrompt: string,
    meta: { panelId: string },
  ) => boolean | void;
  readonly onCite?: (
    event: IsolatedPanelStageCiteEvent,
    meta: { panelId: string; formattedFollowupPrompt: string },
  ) => boolean | void;
  readonly onSendReportToCanvas?: (card: ReportStageCard) => IsolatedPanelCanvasHandoffResult | void;
  readonly onExportImage?: (
    event: IsolatedPanelStageExportImageEvent,
  ) => IsolatedPanelImageExportResult;
}

export interface IsolatedPanelCoordinator {
  readonly presentationStore: PresentationModeStore;

  // Presentation Mode state machine
  getPresentationState: () => PresentationModeState;
  subscribePresentation: (listener: () => void) => () => void;
  isPresentationActive: (context?: { route?: string; workspaceId?: string | null }) => boolean;
  enterStagePresentation: (
    workspaceId: string | null,
    options?: { reportId?: string | null; notice?: string | null },
  ) => boolean;
  exitPresentation: () => boolean;
  toggleStagePresentation: (
    workspaceId: string | null,
    options?: { reportId?: string | null; notice?: string | null },
  ) => boolean;
  reconcilePresentationContext: (context?: { route?: string; workspaceId?: string | null }) => boolean;
  resetPresentation: () => void;

  // Modal-aware Escape coordination
  handlePresentationKeyDown: (
    event: StagePresentationKeyEventLike,
    options?: { root?: ModalDialogQueryRoot | null },
  ) => boolean;
  attachPresentationEscapeListener: (
    options?: { getRoot?: () => ModalDialogQueryRoot | null },
  ) => () => void;

  // Unified sandbox return executor & host handoffs
  handlePanelReturn: (
    target: IsolatedPanelReturnTarget,
    rawMessage: unknown,
    transportRejection?: IsolatedPanelReturnRejectedInfo,
  ) => IsolatedPanelReturnResult;
  handoffReportCardToCanvas: (
    card: ReportStageCard,
    options: {
      workspaceId: string | null;
      sessionId?: string | null;
      activeFilters?: Record<string, unknown>;
      locale?: WorkbenchLocale;
    },
  ) => IsolatedPanelCanvasHandoffResult;
  exportPanelImage: (
    filename: string,
    dataUrl: string,
    options?: {
      locale?: WorkbenchLocale;
      exporter?: (filename: string, dataUrl: string) => IsolatedPanelImageExportResult;
      notifyToast?: boolean;
    },
  ) => IsolatedPanelImageExportResult;

  // Sandboxed iframe message dispatch
  dispatchPanelMessage: (
    event: IsolatedPanelMessageEventLike,
    context: Omit<IsolatedPanelMessageContext, 'onNavigateRoute' | 'onFocusNode' | 'runtimeOriginCtor'> & {
      onNavigateRoute?: (route: WorkbenchRoute) => void;
      onFocusNode?: (nodeId: string) => void;
    },
  ) => IsolatedPanelDispatchResult;
}

/**
 * Create an `IsolatedPanelCoordinator` backed directly by concrete Zustand stores
 * (`useWorkbench`, `useSessionStageStore`, `PresentationModeStore`) and narrow
 * browser-edge hooks.
 */
export function createWorkbenchPanelCoordinator(
  options: CreateWorkbenchPanelCoordinatorOptions = {},
): IsolatedPanelCoordinator {
  // Resolve default store bindings lazily so importing `defaultPresentationModeStore`
  // from `store.ts` or `session-stage-store.ts` never hits ESM initialization TDZ.
  const getWorkbenchStore = () => options.workbenchStore ?? useWorkbench;
  const getStageStore = () => options.stageStore ?? useSessionStageStore;
  const presentationStore = options.presentationStore ?? defaultPresentationModeStore;

  const openCanvasNode = (nodeId: string) => {
    const wb = getWorkbenchStore().getState();
    wb.enterCanvasMode();
    wb.focusNode(nodeId);
  };

  const resolveLocale = (override?: WorkbenchLocale): WorkbenchLocale => (
    override ?? getWorkbenchStore().getState().locale
  );

  const handoffReportCardToCanvas: IsolatedPanelCoordinator['handoffReportCardToCanvas'] = (
    card,
    handoffOptions,
  ) => {
    const workbenchStore = getWorkbenchStore();
    const stageStore = getStageStore();
    const wb = workbenchStore.getState();
    const isEn = resolveLocale(handoffOptions.locale) === 'en';
    const sessionId = handoffOptions.sessionId !== undefined
      ? handoffOptions.sessionId
      : wb.sessionModeSessionId;
    const result = sendReportCardToCanvas(card, {
      workspaceId: handoffOptions.workspaceId,
      sessionId,
      activeFilters: handoffOptions.activeFilters ?? card.activeFilters,
      workbenchStore,
      stageStore,
    });
    if (!result.ok || !result.nodeId) {
      const error = result.message ?? (isEn
        ? `Could not send report "${card.title}" to canvas.`
        : `无法将报表「${card.title}」发送到画布。`);
      wb.notify('error', error);
      return { ok: false, error };
    }

    const nodeId = result.nodeId;
    stageStore.getState().recordCanvasHandoff({
      kind: 'report',
      workspaceId: handoffOptions.workspaceId,
      id: card.id,
      title: card.title,
      nodeId,
      deduplicated: result.deduplicated === true,
    });

    if (result.deduplicated) {
      openCanvasNode(nodeId);
      return { ok: true, nodeId, deduplicated: true };
    }

    wb.notify(
      'success',
      isEn
        ? `Sent report "${card.title}" to canvas.`
        : `已将报表「${card.title}」发送到画布。`,
      {
        undoable: true,
        actionLabel: isEn ? 'View on Canvas' : '去画布查看',
        onUndo: () => openCanvasNode(nodeId),
      },
    );
    return { ok: true, nodeId, deduplicated: false };
  };

  const exportPanelImage: IsolatedPanelCoordinator['exportPanelImage'] = (
    filename,
    dataUrl,
    exportOptions = {},
  ) => {
    const wb = getWorkbenchStore().getState();
    const isEn = resolveLocale(exportOptions.locale) === 'en';
    const result = exportOptions.exporter
      ? exportOptions.exporter(filename, dataUrl)
      : exportIsolatedPanelPngDataUrl(filename, dataUrl, options.downloadPngBytes);
    if (exportOptions.notifyToast !== false) {
      if (result.ok) {
        wb.notify(
          'success',
          isEn ? `Exported ${result.filename}` : `已导出 ${result.filename}`,
        );
      } else {
        wb.notify(
          'error',
          result.error ?? (isEn ? `Could not export ${filename}.` : `无法导出 ${filename}。`),
        );
      }
    }
    return result;
  };

  const enterStagePresentation: IsolatedPanelCoordinator['enterStagePresentation'] = (
    workspaceId,
    presentOptions,
  ) => {
    const stage = getStageStore().getState();
    const slice = stage.getWorkspaceSlice(workspaceId);
    const hasNotice = Boolean(presentOptions && Object.prototype.hasOwnProperty.call(presentOptions, 'notice'));
    return enterStagePresentationForSlice(presentationStore, workspaceId, slice, {
      reportId: presentOptions?.reportId,
      ...(hasNotice ? { notice: presentOptions?.notice } : {}),
      focusReport: (reportId) => stage.focusReport(workspaceId, reportId),
    });
  };

  const exitPresentation: IsolatedPanelCoordinator['exitPresentation'] = () => presentationStore.exit();

  const toggleStagePresentation: IsolatedPanelCoordinator['toggleStagePresentation'] = (
    workspaceId,
    presentOptions,
  ) => {
    const current = presentationStore.getSnapshot();
    const isActiveHere = current.active
      && current.kind === 'stage'
      && current.workspaceKey === stageWorkspaceKey(workspaceId);
    if (isActiveHere) {
      return exitPresentation();
    }
    return enterStagePresentation(workspaceId, presentOptions);
  };

  const reconcilePresentationContext: IsolatedPanelCoordinator['reconcilePresentationContext'] = (
    context,
  ) => {
    const wb = getWorkbenchStore().getState();
    return presentationStore.reconcileContext({
      route: context?.route ?? wb.route,
      workspaceId: context && Object.prototype.hasOwnProperty.call(context, 'workspaceId')
        ? (context.workspaceId ?? null)
        : wb.sessionModeWorkspaceId,
    });
  };

  const handlePresentationKeyDown: IsolatedPanelCoordinator['handlePresentationKeyDown'] = (
    event,
    keyOptions,
  ) => {
    if (!presentationStore.getSnapshot().active) return false;
    return handleStagePresentationKeyDown(
      event,
      () => {
        exitPresentation();
      },
      {
        root: keyOptions?.root ?? null,
        checkOpenModalDialog: options.hasOpenModalDialog ?? hasOpenModalDialog,
      },
    );
  };

  const attachPresentationEscapeListener: IsolatedPanelCoordinator['attachPresentationEscapeListener'] = (
    escOptions,
  ) => {
    const listener = (event: StagePresentationKeyEventLike) => {
      handlePresentationKeyDown(event, { root: escOptions?.getRoot?.() ?? null });
    };
    if (options.addWindowKeyDownListener) {
      return options.addWindowKeyDownListener(listener);
    }
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return () => {};
    }
    const domListener = (event: KeyboardEvent) => {
      listener(event as unknown as StagePresentationKeyEventLike);
    };
    window.addEventListener('keydown', domListener);
    return () => window.removeEventListener('keydown', domListener);
  };

  const handlePanelReturn: IsolatedPanelCoordinator['handlePanelReturn'] = (
    target,
    rawMessage,
    transportRejection,
  ) => {
    const stageStore = getStageStore();
    const wb = getWorkbenchStore().getState();
    const locale = resolveLocale(target.locale);
    const isEn = locale === 'en';
    const expectedPanelId = target.panelId?.trim() || target.card.id;
    const noticePanelId = transportRejection?.panelId?.trim() || expectedPanelId;

    const rejectWithNotice = (
      type: string,
      error: string,
      rejectOptions?: { customMessage?: string; notifyToast?: boolean },
    ): IsolatedPanelReturnResult => {
      const message = rejectOptions?.customMessage ?? (
        isEn
          ? `Blocked unsafe isolated panel message (${type}): ${error}`
          : `已按 fail-closed 拦截隔离微面板非法回传（${type}）：${error}`
      );
      const notice = stageStore.getState().recordFallbackNotice(target.workspaceId, {
        action: type,
        panelId: noticePanelId,
        dedupeKey: `${noticePanelId}::${type}::${error}`,
        message,
      });
      if (rejectOptions?.notifyToast) {
        wb.notify('error', notice.message);
      }
      return {
        handled: false,
        rejected: true,
        type,
        error,
        notice,
      };
    };

    if (transportRejection) {
      return rejectWithNotice(transportRejection.type, transportRejection.error, {
        notifyToast: false,
      });
    }

    const slice = stageStore.getState().getWorkspaceSlice(target.workspaceId);
    const effectiveSharedFilterDefs = target.sharedFilterDefs ?? resolveEffectiveSharedFilterDefs(slice);

    // Always pass explicit `sharedFilterDefs` (including `[]`) so undeclared keys fail closed.
    const checked = parseSandboxReturnMessage(rawMessage, {
      expectedPanelId,
      sharedFilterDefs: effectiveSharedFilterDefs,
    });

    if (!checked.ok) {
      const rec = asRecord(rawMessage);
      const rawType = typeof rec?.type === 'string' && rec.type.trim() ? rec.type.trim() : 'unknown';
      return rejectWithNotice(rawType, checked.error, {
        notifyToast: false,
      });
    }

    const verified = checked.event;
    if (verified.type === GENERATIVE_ARTIFACT_READ_ASSET_TYPE) {
      return rejectWithNotice(
        verified.type,
        'phytory:stage-read-asset must be mediated by the iframe message dispatcher',
        { notifyToast: false },
      );
    }

    // 1. phytory:stage-prefill — surface-scoped hook (Canvas / Chat) or Session composer prefill
    if (verified.type === 'phytory:stage-prefill') {
      if (target.readOnly) {
        return rejectWithNotice(verified.type, 'Surface is read-only', { notifyToast: false });
      }
      if (target.onPrefillFollowup) {
        const accepted = target.onPrefillFollowup(verified.draftPrompt, {
          panelId: verified.panelId,
        });
        if (accepted === false) {
          return rejectWithNotice(verified.type, 'Prefill followup blocked by surface permissions', {
            notifyToast: false,
          });
        }
        return { handled: true, event: verified };
      }
      stageStore.getState().setComposerPrefillDraft(target.workspaceId, {
        text: verified.draftPrompt,
        panelId: verified.panelId,
      });
      return { handled: true, event: verified };
    }

    // 2. phytory:stage-action-request — read-only Stage Action routed through session stage store
    if (verified.type === 'phytory:stage-action-request') {
      const appliedRes = stageStore.getState().applyStageAction(
        target.workspaceId,
        verified.stageAction,
        { autoRefresh: target.refresh !== false },
      );
      if (!appliedRes.applied) {
        return rejectWithNotice(
          verified.type,
          appliedRes.fallbackNotice ?? 'Read-only Stage Action rejected',
          { notifyToast: false },
        );
      }
      return { handled: true, event: verified };
    }

    // 3. phytory:stage-select — applies BOTH sharedFilters AND focusEntity with consolidated refresh
    if (verified.type === 'phytory:stage-select') {
      const beforeSlice = stageStore.getState().getWorkspaceSlice(target.workspaceId);
      const beforeSharedFilters = { ...beforeSlice.sharedFilters };
      const beforeFocusedEntity = beforeSlice.focusedEntity;

      if (verified.sharedFilters !== undefined) {
        void stageStore.getState().setSharedFilters(target.workspaceId, verified.sharedFilters, {
          debounceMs: 0,
          refresh: false,
        });
      }
      if (verified.focusEntity !== undefined) {
        void stageStore.getState().setFocusedEntity(target.workspaceId, verified.focusEntity, {
          debounceMs: 0,
          refresh: false,
        });
      }

      const shouldRefresh = target.refresh !== false;
      if (shouldRefresh) {
        const afterSlice = stageStore.getState().getWorkspaceSlice(target.workspaceId);
        const allFilterKeys = new Set([
          ...Object.keys(beforeSharedFilters),
          ...Object.keys(afterSlice.sharedFilters),
        ]);
        const changedKeys = [...allFilterKeys].filter(
          (key) => !areFilterValuesEqual(beforeSharedFilters[key], afterSlice.sharedFilters[key]),
        );
        const focusChanged = beforeFocusedEntity?.key !== afterSlice.focusedEntity?.key
          || beforeFocusedEntity?.value !== afterSlice.focusedEntity?.value;
        const focusKey = afterSlice.focusedEntity?.key ?? beforeFocusedEntity?.key ?? null;

        if (changedKeys.length > 0 && focusChanged) {
          void stageStore.getState().refreshSubscribedVisibleCards(
            target.workspaceId,
            {
              kind: 'reset',
              keys: changedKeys,
              includeSemanticMissing: false,
              includeFocusEntity: true,
              focusEntityKey: focusKey,
            },
            { debounceMs: 0 },
          );
        } else if (changedKeys.length > 0) {
          void stageStore.getState().refreshSubscribedVisibleCards(
            target.workspaceId,
            { kind: 'shared_filter', keys: changedKeys },
            { debounceMs: 0 },
          );
        } else if (focusChanged) {
          void stageStore.getState().refreshSubscribedVisibleCards(
            target.workspaceId,
            { kind: 'focus_entity', key: focusKey },
            { debounceMs: 0 },
          );
        }
      }

      return { handled: true, event: verified };
    }

    // 4. phytory:stage-cite — surface-scoped Canvas citation draft OR Session citation chip + prefill
    if (verified.type === 'phytory:stage-cite') {
      if (target.readOnly) {
        return rejectWithNotice(verified.type, 'Surface is read-only', { notifyToast: false });
      }
      if (target.onCite) {
        const formattedFollowupPrompt = formatIsolatedPanelCitationFollowupPrompt(verified, locale);
        const accepted = target.onCite(verified, {
          panelId: verified.panelId,
          formattedFollowupPrompt,
        });
        if (accepted === false) {
          return rejectWithNotice(verified.type, 'Citation followup blocked by surface permissions', {
            notifyToast: false,
          });
        }
        return { handled: true, event: verified };
      }
      stageStore.getState().citeReport(target.workspaceId, buildIsolatedPanelCitationChip(target.card, verified));
      if (verified.draftPrompt) {
        if (target.onPrefillFollowup) {
          const accepted = target.onPrefillFollowup(verified.draftPrompt, {
            panelId: verified.panelId,
          });
          if (accepted === false) {
            return rejectWithNotice(verified.type, 'Prefill followup blocked by surface permissions', {
              notifyToast: false,
            });
          }
        } else {
          stageStore.getState().setComposerPrefillDraft(target.workspaceId, {
            text: verified.draftPrompt,
            panelId: verified.panelId,
          });
        }
      }
      return { handled: true, event: verified };
    }

    // 5. phytory:stage-presentation — unified single Presentation Mode state machine
    if (verified.type === 'phytory:stage-presentation') {
      if (verified.active) {
        enterStagePresentation(target.workspaceId, {
          reportId: target.card.id,
          notice: verified.notice ?? null,
        });
      } else {
        exitPresentation();
      }
      return { handled: true, event: verified };
    }

    // 6. phytory:stage-export-image — unified PNG download + bilingual toast
    if (verified.type === 'phytory:stage-export-image') {
      const exportResult = exportPanelImage(verified.filename, verified.dataUrl, {
        locale,
        ...(target.onExportImage
          ? { exporter: () => target.onExportImage!(verified) }
          : {}),
      });
      return { handled: true, event: verified, exportResult };
    }

    // 7. phytory:stage-send-canvas — protocol-normalized snapshot card + unified canvas handoff
    const snapshotCard = buildCardFromIsolatedPanelSendCanvas(
      target.card,
      verified,
      stageStore.getState().getWorkspaceSlice(target.workspaceId),
    );
    if (!snapshotCard) {
      const msg = isEn
        ? `Blocked invalid canvas snapshot from isolated panel "${verified.panelId}".`
        : `隔离微面板「${verified.panelId}」提交的画布快照未通过只读契约校验，已拦截。`;
      return rejectWithNotice(verified.type, 'Canvas snapshot failed read-only normalization', {
        customMessage: msg,
        notifyToast: false,
      });
    }

    if (target.onSendReportToCanvas) {
      const overrideResult = target.onSendReportToCanvas(snapshotCard);
      if (overrideResult && !overrideResult.ok) {
        return rejectWithNotice(verified.type, overrideResult.error ?? 'Canvas handoff failed', {
          customMessage: overrideResult.error,
          notifyToast: false,
        });
      }
      return {
        handled: true,
        event: verified,
        snapshotCard,
        ...(overrideResult ? { handoff: overrideResult } : {}),
      };
    }

    const handoff = handoffReportCardToCanvas(snapshotCard, {
      workspaceId: target.workspaceId,
      activeFilters: snapshotCard.activeFilters,
      locale,
    });
    if (!handoff.ok) {
      return rejectWithNotice(verified.type, handoff.error ?? 'Canvas handoff failed', {
        customMessage: handoff.error,
        notifyToast: false, // handoffReportCardToCanvas already emitted the error toast
      });
    }
    return { handled: true, event: verified, snapshotCard, handoff };
  };

  const dispatchPanelMessage: IsolatedPanelCoordinator['dispatchPanelMessage'] = (event, context) => (
    dispatchIsolatedPanelMessage(event, {
      ...context,
      runtimeOriginCtor: options.getRuntimeOriginCtor ? options.getRuntimeOriginCtor() : undefined,
      onNavigateRoute: context.onNavigateRoute ?? ((route) => getWorkbenchStore().getState().setRoute(route)),
      onFocusNode: context.onFocusNode ?? ((nodeId) => openCanvasNode(nodeId)),
    })
  );

  return {
    presentationStore,
    getPresentationState: presentationStore.getSnapshot,
    subscribePresentation: presentationStore.subscribe,
    isPresentationActive: (context) => {
      const wb = getWorkbenchStore().getState();
      return presentationStore.isActiveFor({
        route: context?.route ?? wb.route,
        workspaceId: context && Object.prototype.hasOwnProperty.call(context, 'workspaceId')
          ? (context.workspaceId ?? null)
          : wb.sessionModeWorkspaceId,
      });
    },
    enterStagePresentation,
    exitPresentation,
    toggleStagePresentation,
    reconcilePresentationContext,
    resetPresentation: presentationStore.reset,
    handlePresentationKeyDown,
    attachPresentationEscapeListener,
    handlePanelReturn,
    handoffReportCardToCanvas,
    exportPanelImage,
    dispatchPanelMessage,
  };
}

/** Default production coordinator sharing `defaultPresentationModeStore`. */
export const workbenchPanelCoordinator: IsolatedPanelCoordinator = createWorkbenchPanelCoordinator({
  presentationStore: defaultPresentationModeStore,
});
