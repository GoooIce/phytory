/**
 * Unified Isolated Panel Protocol Engine, Read-Only Return Executor, PNG Export Handoff,
 * Presentation Mode State Machine, and Modal-Aware Escape Coordinator (ADR-0016 / ADR-0020 / ADR-0022 / ADR-0023).
 *
 * Designed as one deep module behind an injectable `IsolatedPanelHostAdapter` seam:
 * - Zero direct dependency on React component trees or global Zustand stores; production
 *   binds a thin browser/store adapter while tests inject a pure in-memory adapter.
 * - Single Presentation Mode truth shared by Workspace Report Stage (Session Mode),
 *   Extension Panel (ledger routes), and `sidebar-bridge.ts`.
 * - Single unified 5-event `phytory:stage-*` return executor serving BOTH Session Mode
 *   and Extension Panel routes with full `focusEntity` + `sharedFilters` + rejection-notice parity.
 */
import { useSyncExternalStore } from 'react';
import {
  BASE_STAGE_ACTIONS,
  PACK_STAGE_ACTION_NAME_RE,
  containsUnsafeHtmlOrScript,
  validateIsolatedPanelReturnMessage,
  type FocusedEntityRef,
  type IsolatedPanelReadOnlyReturnEvent,
  type ReportFilterDef,
  type ReportFilterValue,
  type ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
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
  isLedgerWorkbenchRoute,
  isWorkbenchRoute,
  type WorkbenchRoute,
} from './ui-slice.ts';
import {
  asRecord,
  stageWorkspaceKey,
  type CitedReportChip,
  type StageFallbackNotice,
  type StageRefreshChange,
  type WorkspaceStageSlice,
} from './session-stage/types.ts';
import {
  areFilterValuesEqual,
  isIsolatedPanelCard,
  resolveEffectiveSharedFilterDefs,
  resolveVisibleStageCards,
} from './session-stage/stage-filtering.ts';
import {
  buildCardFromIsolatedPanelSendCanvas,
  buildIsolatedPanelCitationChip,
} from './session-stage/stage-context.ts';

// ── Return Event & Protocol Types ────────────────────────────────────────────

export type IsolatedPanelStageSelectEvent = Extract<
  IsolatedPanelReadOnlyReturnEvent,
  { type: 'phytory:stage-select' }
>;
export type IsolatedPanelStageCiteEvent = Extract<
  IsolatedPanelReadOnlyReturnEvent,
  { type: 'phytory:stage-cite' }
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
  readOnly: true;
}

export interface IsolatedPanelInitMessage {
  type: 'phytory:panel-init';
  panelId: string;
  locale: WorkbenchLocale;
  theme: WorkbenchTheme;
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

export type IsolatedPanelReturnResult =
  | {
      handled: true;
      event: IsolatedPanelReadOnlyReturnEvent;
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
  event?: IsolatedPanelReadOnlyReturnEvent;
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
        | IsolatedPanelReadOnlyReturnEvent
        | { type: 'phytory:panel-ready' | 'phytory:navigate-route' | 'phytory:focus-node' };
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
  pinnedOpaqueOriginRef: { current: RuntimeOrigin | null };
  runtimeOriginCtor?: RuntimeOriginCtor | null;
  onReady: () => void;
  onNavigateRoute: (route: WorkbenchRoute) => void;
  onFocusNode: (nodeId: string) => void;
  onStageReturnRef: { current?: IsolatedPanelStageReturnHandler };
}

export interface StagePresentationKeyEventLike {
  key: string;
  defaultPrevented: boolean;
  isComposing?: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  target: EventTarget | { closest?: (selector: string) => unknown; getRootNode?: () => unknown } | null;
  composedPath?: () => unknown[];
  preventDefault: () => void;
}

export interface StagePresentationKeyOptions {
  root?: ModalDialogQueryRoot | null;
  checkOpenModalDialog?: (
    root: ModalDialogQueryRoot | null,
    event: Pick<StagePresentationKeyEventLike, 'target' | 'composedPath'>,
  ) => boolean;
}

// ── Presentation Mode State Machine ──────────────────────────────────────────

export type PresentationContextKind = 'stage' | 'ledger';

export interface PresentationModeState {
  readonly active: boolean;
  readonly kind: PresentationContextKind | null;
  readonly workspaceKey: string | null;
  readonly route: string | null;
  readonly reportId: string | null;
  readonly notice: string | null;
}

export const INACTIVE_PRESENTATION_MODE_STATE: PresentationModeState = Object.freeze({
  active: false,
  kind: null,
  workspaceKey: null,
  route: null,
  reportId: null,
  notice: null,
});

// eslint-disable-next-line no-control-regex
const PRESENTATION_NOTICE_CTRL_RE = /[\u0000-\u001F\u007F]/;

export function sanitizePresentationNotice(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 200) return null;
  if (PRESENTATION_NOTICE_CTRL_RE.test(trimmed)) return null;
  if (containsUnsafeHtmlOrScript(trimmed)) return null;
  return trimmed;
}

export function selectPrimaryPresentationCardId(cards: readonly ReportStageCard[]): string | null {
  if (cards.length === 0) return null;
  const readyIsolated = cards.find((card) => isIsolatedPanelCard(card) && card.status === 'ready');
  if (readyIsolated) return readyIsolated.id;
  const anyIsolated = cards.find((card) => isIsolatedPanelCard(card));
  if (anyIsolated) return anyIsolated.id;
  const firstReady = cards.find((card) => card.status === 'ready');
  return (firstReady ?? cards[0])?.id ?? null;
}

export function isPresentationActiveForContext(
  state: PresentationModeState,
  context: { route: string; workspaceId?: string | null },
): boolean {
  if (!state.active) return false;
  if (state.kind === 'stage') {
    return (
      context.route === 'session'
      && state.workspaceKey === stageWorkspaceKey(context.workspaceId ?? null)
    );
  }
  if (state.kind === 'ledger') {
    return isLedgerWorkbenchRoute(context.route) && state.route === context.route;
  }
  return false;
}

export interface PresentationModeStore {
  getSnapshot: () => PresentationModeState;
  subscribe: (listener: () => void) => () => void;
  isActiveFor: (context: { route: string; workspaceId?: string | null }) => boolean;
  enterStage: (
    workspaceId: string | null,
    reportId: string,
    options?: { notice?: string | null },
  ) => boolean;
  enterLedger: (
    route: string,
    options?: { panelId?: string | null; notice?: string | null },
  ) => boolean;
  exit: () => boolean;
  reconcileContext: (context: { route: string; workspaceId?: string | null }) => boolean;
  reset: () => void;
}

function presentationStateEquals(a: PresentationModeState, b: PresentationModeState): boolean {
  return (
    a.active === b.active
    && a.kind === b.kind
    && a.workspaceKey === b.workspaceKey
    && a.route === b.route
    && a.reportId === b.reportId
    && a.notice === b.notice
  );
}

/**
 * Create a single coherent Presentation Mode external store with referentially stable snapshots
 * suitable for React 19 `useSyncExternalStore` (CODING_STANDARDS.md).
 */
export function createPresentationModeStore(): PresentationModeStore {
  let snapshot: PresentationModeState = INACTIVE_PRESENTATION_MODE_STATE;
  const listeners = new Set<() => void>();

  const commit = (next: PresentationModeState): boolean => {
    if (presentationStateEquals(snapshot, next)) return false;
    snapshot = Object.freeze(next);
    for (const listener of [...listeners]) {
      listener();
    }
    return true;
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    isActiveFor: (context) => isPresentationActiveForContext(snapshot, context),
    enterStage: (workspaceId, reportId, options) => {
      const cleanReportId = typeof reportId === 'string' ? reportId.trim() : '';
      if (!cleanReportId) return false;
      const wsKey = stageWorkspaceKey(workspaceId);
      const hasNoticeOption = Boolean(options && Object.prototype.hasOwnProperty.call(options, 'notice'));
      const sameScope = snapshot.active && snapshot.kind === 'stage' && snapshot.workspaceKey === wsKey;
      const nextNotice = hasNoticeOption
        ? sanitizePresentationNotice(options?.notice)
        : (sameScope ? snapshot.notice : null);
      commit({
        active: true,
        kind: 'stage',
        workspaceKey: wsKey,
        route: 'session',
        reportId: cleanReportId,
        notice: nextNotice,
      });
      return true;
    },
    enterLedger: (route, options) => {
      const cleanRoute = typeof route === 'string' ? route.trim() : '';
      if (!isLedgerWorkbenchRoute(cleanRoute)) return false;
      const cleanPanelId = typeof options?.panelId === 'string' && options.panelId.trim()
        ? options.panelId.trim()
        : cleanRoute;
      const hasNoticeOption = Boolean(options && Object.prototype.hasOwnProperty.call(options, 'notice'));
      const sameScope = snapshot.active && snapshot.kind === 'ledger' && snapshot.route === cleanRoute;
      const nextNotice = hasNoticeOption
        ? sanitizePresentationNotice(options?.notice)
        : (sameScope ? snapshot.notice : null);
      commit({
        active: true,
        kind: 'ledger',
        workspaceKey: null,
        route: cleanRoute,
        reportId: cleanPanelId,
        notice: nextNotice,
      });
      return true;
    },
    exit: () => commit(INACTIVE_PRESENTATION_MODE_STATE),
    reconcileContext: (context) => {
      if (!snapshot.active) return false;
      if (isPresentationActiveForContext(snapshot, context)) return false;
      return commit(INACTIVE_PRESENTATION_MODE_STATE);
    },
    reset: () => {
      commit(INACTIVE_PRESENTATION_MODE_STATE);
    },
  };
}

/** Single workbench-wide Presentation Mode truth shared across Session Mode, Extension Panels, and sidebar-bridge. */
export const defaultPresentationModeStore: PresentationModeStore = createPresentationModeStore();

/**
 * Subscribe a React component to the unified Presentation Mode state machine.
 * Uses `getSnapshot` for both client and server snapshots so SSR renders live state deterministically.
 */
export function usePresentationMode(
  store: PresentationModeStore = defaultPresentationModeStore,
): PresentationModeState {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/**
 * Resolve the target report card from a workspace slice, focus it, and enter stage Presentation Mode.
 * Enforces the empty-stage guard: refuses to enter if no card exists and no explicit `reportId` was given.
 */
export function enterStagePresentationForSlice(
  presentationStore: PresentationModeStore,
  workspaceId: string | null,
  slice: WorkspaceStageSlice,
  options?: {
    reportId?: string | null;
    notice?: string | null;
    focusReport?: (reportId: string) => void;
  },
): boolean {
  const explicitId = typeof options?.reportId === 'string' && options.reportId.trim()
    ? options.reportId.trim()
    : null;
  const validFocusedId = slice.focusedReportId && slice.cards.some((c) => c.id === slice.focusedReportId)
    ? slice.focusedReportId
    : null;
  let nextFocusedId = explicitId ?? validFocusedId;
  if (!nextFocusedId) {
    const visible = resolveVisibleStageCards(slice);
    nextFocusedId = selectPrimaryPresentationCardId(visible);
  }
  if (!nextFocusedId) {
    return false;
  }
  options?.focusReport?.(nextFocusedId);
  const hasNotice = Boolean(options && Object.prototype.hasOwnProperty.call(options, 'notice'));
  return presentationStore.enterStage(
    workspaceId,
    nextFocusedId,
    hasNotice ? { notice: options?.notice } : undefined,
  );
}

// ── Modal-Aware Presentation Escape Handler ──────────────────────────────────

/**
 * Pure Escape-key handler for unified Presentation Mode (ADR-0022).
 * Ignores IME composition, modified shortcuts, open modal `<dialog open>` overlays
 * (via unified `hasOpenModalDialog`), and already-handled events; if focus sits inside
 * an open `<details>` filter popover, closes that disclosure first before exiting.
 */
export function handleStagePresentationKeyDown(
  event: StagePresentationKeyEventLike,
  onExit: () => void,
  options?: StagePresentationKeyOptions,
): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;

  const modalCheck = options?.checkOpenModalDialog ?? hasOpenModalDialog;
  if (modalCheck(options?.root ?? null, event)) return false;

  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  for (const node of path) {
    if (
      node
      && typeof node === 'object'
      && 'open' in node
      && (node as { tagName?: string }).tagName?.toUpperCase() === 'DETAILS'
      && (node as { open?: boolean }).open === true
    ) {
      (node as { open: boolean }).open = false;
      event.preventDefault();
      return false;
    }
  }

  const target = event.target as { closest?: (selector: string) => { open?: boolean } | null } | null;
  const openDetails = typeof target?.closest === 'function' ? target.closest('details[open]') : null;
  if (openDetails && openDetails.open === true) {
    openDetails.open = false;
    event.preventDefault();
    return false;
  }

  event.preventDefault();
  onExit();
  return true;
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
  if (!ALLOWED_BASE_STAGE_ACTION_SET.has(action) && !PACK_STAGE_ACTION_NAME_RE.test(action)) {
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
}): IsolatedPanelInitMessage {
  return {
    type: 'phytory:panel-init',
    panelId: params.panelId,
    locale: params.locale,
    theme: normalizeWorkbenchTheme(params.theme),
    projectId: params.projectId,
    payload: params.payload ?? null,
  };
}

export function buildIsolatedPanelThemeMessage(
  panelId: string,
  theme: WorkbenchTheme,
): IsolatedPanelThemeChangedMessage {
  return {
    type: 'phytory:theme-changed',
    panelId,
    theme: normalizeWorkbenchTheme(theme),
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

// ── Sandboxed Iframe Origin Pinning & Message Engine ─────────────────────────

const HOST_SHELL_ALLOWED_KEYS: Record<string, ReadonlySet<string>> = {
  'phytory:panel-ready': new Set(['type', 'panelId', 'readOnly']),
  'phytory:navigate-route': new Set(['type', 'route', 'panelId', 'readOnly']),
  'phytory:focus-node': new Set(['type', 'nodeId', 'panelId', 'readOnly']),
};

const SUSPICIOUS_WRITE_FLAG_KEYS = new Set<string>([
  'writesTruth',
  'writesLedger',
  'mutatesWorkspace',
  'autoSend',
  'autoSubmit',
  'submit',
]);

const FORBIDDEN_PROTO_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

function getDefaultRuntimeOriginCtor(): RuntimeOriginCtor | null {
  const ctor = (globalThis as Record<string, unknown>).Origin;
  if (typeof ctor === 'function' && typeof (ctor as unknown as RuntimeOriginCtor).from === 'function') {
    return ctor as RuntimeOriginCtor;
  }
  return null;
}

function hasSuspiciousProtocolFlagsOrProto(value: unknown, depth = 0): boolean {
  if (depth > 6 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasSuspiciousProtocolFlagsOrProto(item, depth + 1));
  }
  const rec = value as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) return true;
    if (SUSPICIOUS_WRITE_FLAG_KEYS.has(key) && rec[key] !== undefined) return true;
    if (hasSuspiciousProtocolFlagsOrProto(rec[key], depth + 1)) return true;
  }
  return false;
}

function isIgnorableNonProtocolBroadcast(rawData: unknown): boolean {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return false;
  const proto = Object.getPrototypeOf(rawData);
  if (proto !== Object.prototype && proto !== null) return false;
  const msg = rawData as Record<string, unknown>;
  const type = typeof msg.type === 'string' ? msg.type.trim() : '';
  if (!type) return false;
  if (type.toLowerCase().startsWith('phytory:')) return false;
  if (hasSuspiciousProtocolFlagsOrProto(msg)) return false;
  return true;
}

function isSafeHostShellMessage(msg: Record<string, unknown>, type: string): boolean {
  const allowedKeys = HOST_SHELL_ALLOWED_KEYS[type];
  if (!allowedKeys) return false;
  if (msg.readOnly !== undefined && msg.readOnly !== true) return false;
  for (const key of Object.keys(msg)) {
    if (!allowedKeys.has(key)) return false;
  }
  return !containsUnsafeHtmlOrScript(msg);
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

  // Silently ignore third-party browser/extension broadcasts (non-phytory:* messages without
  // hostile write/autoSend flags or prototype pollution keys) after source & origin validation.
  if (isIgnorableNonProtocolBroadcast(rawData)) {
    return { handled: false, ignored: true, reason: 'non-protocol-message' };
  }

  if (rawData && typeof rawData === 'object' && !Array.isArray(rawData)) {
    const msg = rawData as Record<string, unknown>;
    const type = typeof msg.type === 'string' ? msg.type.trim() : '';

    if (isSafeHostShellMessage(msg, type)) {
      if (type === 'phytory:panel-ready') {
        context.onReady();
        return { handled: true, event: { type: 'phytory:panel-ready' } };
      }
      if (type === 'phytory:navigate-route' && isWorkbenchRoute(msg.route)) {
        context.onNavigateRoute(msg.route);
        return { handled: true, event: { type: 'phytory:navigate-route' } };
      }
      if (type === 'phytory:focus-node' && typeof msg.nodeId === 'string' && msg.nodeId.trim()) {
        context.onFocusNode(msg.nodeId.trim());
        return { handled: true, event: { type: 'phytory:focus-node' } };
      }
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

// ── Host / Browser Adapter Seam & Deep Coordinator ───────────────────────────

export interface IsolatedPanelHostAdapter {
  readonly getRuntimeOriginCtor?: () => RuntimeOriginCtor | null;
  readonly getWindowOrigin?: () => string | null;
  readonly addWindowMessageListener?: (listener: (event: IsolatedPanelMessageEventLike) => void) => () => void;
  readonly addWindowKeyDownListener?: (listener: (event: StagePresentationKeyEventLike) => void) => () => void;
  readonly downloadPngBytes?: PngDownloadAdapter;
  readonly hasOpenModalDialog?: (
    root: ModalDialogQueryRoot | null,
    event: Pick<StagePresentationKeyEventLike, 'target' | 'composedPath'>,
  ) => boolean;

  readonly getWorkbenchContext: () => {
    route: string;
    locale: WorkbenchLocale;
    theme: WorkbenchTheme;
    projectId: string | null;
    sessionModeWorkspaceId: string | null;
    sessionModeSessionId: string | null;
    phytoryWorkspaceId: string | null;
  };
  readonly setRoute: (route: WorkbenchRoute) => void;
  readonly enterSessionMode: () => void;
  readonly enterCanvasMode: () => void;
  readonly focusNode: (nodeId: string) => void;
  readonly notify: (
    kind: 'success' | 'error' | 'info',
    text: string,
    options?: { undoable?: boolean; actionLabel?: string; onUndo?: () => void },
  ) => void;
  readonly sendReportCardToCanvas: (
    card: ReportStageCard,
    options: {
      workspaceId: string | null;
      sessionId: string | null;
      activeFilters?: Record<string, unknown>;
    },
  ) => { ok: boolean; nodeId?: string; deduplicated?: boolean; message?: string };

  readonly getStageSlice: (workspaceId: string | null) => WorkspaceStageSlice;
  readonly setSharedFilters: (
    workspaceId: string | null,
    patch: Record<string, ReportFilterValue | null | undefined>,
    options?: { debounceMs?: number; refresh?: boolean },
  ) => Promise<void> | void;
  readonly setFocusedEntity: (
    workspaceId: string | null,
    entity: FocusedEntityRef | null,
    options?: { debounceMs?: number; refresh?: boolean },
  ) => Promise<void> | void;
  readonly refreshSubscribedVisibleCards: (
    workspaceId: string | null,
    change: StageRefreshChange,
    options?: { debounceMs?: number },
  ) => Promise<string[]> | void;
  readonly citeReport: (workspaceId: string | null, chip: Omit<CitedReportChip, 'citedAt'>) => void;
  readonly setComposerPrefillDraft: (
    workspaceId: string | null,
    draft: { text: string; panelId?: string } | null,
  ) => void;
  readonly recordFallbackNotice: (
    workspaceId: string | null,
    notice: { message: string; action?: string; panelId?: string; dedupeKey?: string },
  ) => StageFallbackNotice;
  readonly recordCanvasHandoff: (handoff: {
    kind: 'report' | 'turn';
    workspaceId: string | null;
    id: string;
    title: string;
    nodeId?: string;
    deduplicated?: boolean;
  }) => void;
  readonly focusStageReport: (workspaceId: string | null, reportId: string | null) => void;
}

export type IsolatedPanelReturnTarget =
  | {
      readonly kind: 'stage';
      readonly workspaceId: string | null;
      readonly card: ReportStageCard;
      readonly panelId?: string;
      readonly locale?: WorkbenchLocale;
      readonly sharedFilterDefs?: readonly ReportFilterDef[];
      readonly refresh?: boolean;
      readonly onSendReportToCanvas?: (card: ReportStageCard) => IsolatedPanelCanvasHandoffResult | void;
      readonly onExportImage?: (
        event: IsolatedPanelStageExportImageEvent,
      ) => IsolatedPanelImageExportResult;
    }
  | {
      readonly kind: 'ledger';
      readonly route: string;
      readonly panelId: string;
      readonly title: string;
      readonly workspaceId: string | null;
      readonly locale?: WorkbenchLocale;
      readonly sharedFilterDefs?: readonly ReportFilterDef[];
      readonly refresh?: boolean;
      readonly onSendReportToCanvas?: (card: ReportStageCard) => IsolatedPanelCanvasHandoffResult | void;
      readonly onExportImage?: (
        event: IsolatedPanelStageExportImageEvent,
      ) => IsolatedPanelImageExportResult;
    };

export interface AttachCoordinatorBridgeOptions {
  expectedOrigin: string;
  getIframeWindow: () => Window | null;
  panelIdRef: { current: string };
  pinnedOpaqueOriginRef: { current: RuntimeOrigin | null };
  onReady: () => void;
  onStageReturnRef: { current?: IsolatedPanelStageReturnHandler };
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
  enterLedgerPresentation: (
    route: string,
    options?: { panelId?: string | null; notice?: string | null },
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

  // Unified 5-event return executor & host handoffs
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

  // Sandboxed iframe bridge wiring
  dispatchPanelMessage: (
    event: IsolatedPanelMessageEventLike,
    context: Omit<IsolatedPanelMessageContext, 'onNavigateRoute' | 'onFocusNode' | 'runtimeOriginCtor'> & {
      onNavigateRoute?: (route: WorkbenchRoute) => void;
      onFocusNode?: (nodeId: string) => void;
    },
  ) => IsolatedPanelDispatchResult;
  attachPanelBridge: (options: AttachCoordinatorBridgeOptions) => () => void;
}

/**
 * Instantiate a deep Isolated Panel Return & Presentation Mode Coordinator over an injectable
 * host/browser adapter seam.
 */
export function createIsolatedPanelCoordinator(
  adapter: IsolatedPanelHostAdapter,
  presentationStore: PresentationModeStore = createPresentationModeStore(),
): IsolatedPanelCoordinator {
  const openCanvasNode = (nodeId: string) => {
    adapter.enterCanvasMode();
    adapter.focusNode(nodeId);
  };

  const resolveLocale = (override?: WorkbenchLocale): WorkbenchLocale => (
    override ?? adapter.getWorkbenchContext().locale
  );

  const handoffReportCardToCanvas: IsolatedPanelCoordinator['handoffReportCardToCanvas'] = (
    card,
    options,
  ) => {
    const ctx = adapter.getWorkbenchContext();
    const isEn = resolveLocale(options.locale) === 'en';
    const sessionId = options.sessionId !== undefined ? options.sessionId : ctx.sessionModeSessionId;
    const result = adapter.sendReportCardToCanvas(card, {
      workspaceId: options.workspaceId,
      sessionId,
      activeFilters: options.activeFilters ?? card.activeFilters,
    });
    if (!result.ok || !result.nodeId) {
      const error = result.message ?? (isEn
        ? `Could not send report "${card.title}" to canvas.`
        : `无法将报表「${card.title}」发送到画布。`);
      adapter.notify('error', error);
      return { ok: false, error };
    }

    const nodeId = result.nodeId;
    adapter.recordCanvasHandoff({
      kind: 'report',
      workspaceId: options.workspaceId,
      id: card.id,
      title: card.title,
      nodeId,
      deduplicated: result.deduplicated === true,
    });

    if (result.deduplicated) {
      openCanvasNode(nodeId);
      return { ok: true, nodeId, deduplicated: true };
    }

    adapter.notify(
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
    options = {},
  ) => {
    const isEn = resolveLocale(options.locale) === 'en';
    const result = options.exporter
      ? options.exporter(filename, dataUrl)
      : exportIsolatedPanelPngDataUrl(filename, dataUrl, adapter.downloadPngBytes);
    if (options.notifyToast !== false) {
      if (result.ok) {
        adapter.notify(
          'success',
          isEn ? `Exported ${result.filename}` : `已导出 ${result.filename}`,
        );
      } else {
        adapter.notify(
          'error',
          result.error ?? (isEn ? `Could not export ${filename}.` : `无法导出 ${filename}。`),
        );
      }
    }
    return result;
  };

  const enterStagePresentation: IsolatedPanelCoordinator['enterStagePresentation'] = (
    workspaceId,
    options,
  ) => {
    const slice = adapter.getStageSlice(workspaceId);
    const hasNotice = Boolean(options && Object.prototype.hasOwnProperty.call(options, 'notice'));
    return enterStagePresentationForSlice(presentationStore, workspaceId, slice, {
      reportId: options?.reportId,
      ...(hasNotice ? { notice: options?.notice } : {}),
      focusReport: (reportId) => adapter.focusStageReport(workspaceId, reportId),
    });
  };

  const enterLedgerPresentation: IsolatedPanelCoordinator['enterLedgerPresentation'] = (
    route,
    options,
  ) => presentationStore.enterLedger(route, options);

  const exitPresentation: IsolatedPanelCoordinator['exitPresentation'] = () => presentationStore.exit();

  const toggleStagePresentation: IsolatedPanelCoordinator['toggleStagePresentation'] = (
    workspaceId,
    options,
  ) => {
    const current = presentationStore.getSnapshot();
    const isActiveHere = current.active
      && current.kind === 'stage'
      && current.workspaceKey === stageWorkspaceKey(workspaceId);
    if (isActiveHere) {
      return exitPresentation();
    }
    return enterStagePresentation(workspaceId, options);
  };

  const reconcilePresentationContext: IsolatedPanelCoordinator['reconcilePresentationContext'] = (
    context,
  ) => {
    const wb = adapter.getWorkbenchContext();
    return presentationStore.reconcileContext({
      route: context?.route ?? wb.route,
      workspaceId: context && Object.prototype.hasOwnProperty.call(context, 'workspaceId')
        ? (context.workspaceId ?? null)
        : wb.sessionModeWorkspaceId,
    });
  };

  const handlePresentationKeyDown: IsolatedPanelCoordinator['handlePresentationKeyDown'] = (
    event,
    options,
  ) => {
    if (!presentationStore.getSnapshot().active) return false;
    return handleStagePresentationKeyDown(
      event,
      () => {
        exitPresentation();
      },
      {
        root: options?.root ?? null,
        checkOpenModalDialog: adapter.hasOpenModalDialog ?? hasOpenModalDialog,
      },
    );
  };

  const attachPresentationEscapeListener: IsolatedPanelCoordinator['attachPresentationEscapeListener'] = (
    options,
  ) => {
    const listener = (event: StagePresentationKeyEventLike) => {
      handlePresentationKeyDown(event, { root: options?.getRoot?.() ?? null });
    };
    if (adapter.addWindowKeyDownListener) {
      return adapter.addWindowKeyDownListener(listener);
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
    const locale = resolveLocale(target.locale);
    const isEn = locale === 'en';
    const expectedPanelId = target.kind === 'stage'
      ? (target.panelId?.trim() || target.card.id)
      : target.panelId.trim();
    const noticePanelId = transportRejection?.panelId?.trim() || expectedPanelId;

    const rejectWithNotice = (
      type: string,
      error: string,
      options?: { customMessage?: string; notifyToast?: boolean },
    ): IsolatedPanelReturnResult => {
      const message = options?.customMessage ?? (
        isEn
          ? `Blocked unsafe isolated panel message (${type}): ${error}`
          : `已按 fail-closed 拦截隔离微面板非法回传（${type}）：${error}`
      );
      const notice = adapter.recordFallbackNotice(target.workspaceId, {
        action: type,
        panelId: noticePanelId,
        dedupeKey: `${noticePanelId}::${type}::${error}`,
        message,
      });
      if (options?.notifyToast) {
        adapter.notify('error', notice.message);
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
        notifyToast: target.kind === 'ledger',
      });
    }

    const slice = adapter.getStageSlice(target.workspaceId);
    const effectiveSharedFilterDefs = target.sharedFilterDefs ?? resolveEffectiveSharedFilterDefs(slice);

    // Always pass explicit `sharedFilterDefs` (including `[]`) so undeclared keys fail closed across BOTH modes.
    const checked = validateIsolatedPanelReturnMessage(rawMessage, {
      expectedPanelId,
      sharedFilterDefs: effectiveSharedFilterDefs,
    });

    if (!checked.ok) {
      const rec = asRecord(rawMessage);
      const rawType = typeof rec?.type === 'string' && rec.type.trim() ? rec.type.trim() : 'unknown';
      return rejectWithNotice(rawType, checked.error, {
        notifyToast: target.kind === 'ledger',
      });
    }

    const verified = checked.event;

    // 1. phytory:stage-select — applies BOTH sharedFilters AND focusEntity in BOTH Session Mode and Extension Panel
    if (verified.type === 'phytory:stage-select') {
      const beforeSlice = adapter.getStageSlice(target.workspaceId);
      const beforeSharedFilters = { ...beforeSlice.sharedFilters };
      const beforeFocusedEntity = beforeSlice.focusedEntity;

      if (verified.sharedFilters !== undefined) {
        void adapter.setSharedFilters(target.workspaceId, verified.sharedFilters, {
          debounceMs: 0,
          refresh: false,
        });
      }
      if (verified.focusEntity !== undefined) {
        void adapter.setFocusedEntity(target.workspaceId, verified.focusEntity, {
          debounceMs: 0,
          refresh: false,
        });
      }

      const shouldRefresh = target.kind === 'stage'
        ? target.refresh !== false
        : target.refresh === true;

      if (shouldRefresh) {
        const afterSlice = adapter.getStageSlice(target.workspaceId);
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
          void adapter.refreshSubscribedVisibleCards(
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
          void adapter.refreshSubscribedVisibleCards(
            target.workspaceId,
            { kind: 'shared_filter', keys: changedKeys },
            { debounceMs: 0 },
          );
        } else if (focusChanged) {
          void adapter.refreshSubscribedVisibleCards(
            target.workspaceId,
            { kind: 'focus_entity', key: focusKey },
            { debounceMs: 0 },
          );
        }
      }

      return { handled: true, event: verified };
    }

    // 2. phytory:stage-cite — attaches citation chip + draft-only prefill (NEVER auto-submits)
    if (verified.type === 'phytory:stage-cite') {
      const sourceMeta = target.kind === 'stage'
        ? target.card
        : { id: target.panelId, title: target.title, badge: isEn ? 'Extension Panel' : '扩展面板' };
      adapter.citeReport(target.workspaceId, buildIsolatedPanelCitationChip(sourceMeta, verified));
      if (verified.draftPrompt) {
        adapter.setComposerPrefillDraft(target.workspaceId, {
          text: verified.draftPrompt,
          panelId: verified.panelId,
        });
      }
      if (target.kind === 'ledger') {
        adapter.enterSessionMode();
      }
      return { handled: true, event: verified };
    }

    // 3. phytory:stage-presentation — unified single Presentation Mode state machine
    if (verified.type === 'phytory:stage-presentation') {
      if (verified.active) {
        if (target.kind === 'stage') {
          enterStagePresentation(target.workspaceId, {
            reportId: target.card.id,
            notice: verified.notice ?? null,
          });
        } else {
          enterLedgerPresentation(target.route, {
            panelId: target.panelId,
            notice: verified.notice ?? null,
          });
        }
      } else {
        exitPresentation();
      }
      return { handled: true, event: verified };
    }

    // 4. phytory:stage-export-image — unified PNG download + bilingual toast
    if (verified.type === 'phytory:stage-export-image') {
      const exportResult = exportPanelImage(verified.filename, verified.dataUrl, {
        locale,
        ...(target.onExportImage
          ? { exporter: () => target.onExportImage!(verified) }
          : {}),
      });
      return { handled: true, event: verified, exportResult };
    }

    // 5. phytory:stage-send-canvas — protocol-normalized snapshot card + unified canvas handoff
    const sourceCardMeta = target.kind === 'stage'
      ? target.card
      : {
          id: target.panelId,
          badge: isEn ? 'Extension Panel' : '扩展面板',
          source: 'domain_pack' as const,
        };
    const snapshotCard = buildCardFromIsolatedPanelSendCanvas(
      sourceCardMeta,
      verified,
      adapter.getStageSlice(target.workspaceId),
    );
    if (!snapshotCard) {
      const msg = isEn
        ? `Blocked invalid canvas snapshot from isolated panel "${verified.panelId}".`
        : `隔离微面板「${verified.panelId}」提交的画布快照未通过只读契约校验，已拦截。`;
      return rejectWithNotice(verified.type, 'Canvas snapshot failed read-only normalization', {
        customMessage: msg,
        notifyToast: target.kind === 'ledger',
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
      runtimeOriginCtor: adapter.getRuntimeOriginCtor ? adapter.getRuntimeOriginCtor() : undefined,
      onNavigateRoute: context.onNavigateRoute ?? ((route) => adapter.setRoute(route)),
      onFocusNode: context.onFocusNode ?? ((nodeId) => openCanvasNode(nodeId)),
    })
  );

  const attachPanelBridge: IsolatedPanelCoordinator['attachPanelBridge'] = (options) => {
    const onMessage = (event: IsolatedPanelMessageEventLike) => {
      dispatchPanelMessage(event, {
        panelId: options.panelIdRef.current,
        iframeWindow: options.getIframeWindow(),
        expectedOrigin: options.expectedOrigin,
        pinnedOpaqueOriginRef: options.pinnedOpaqueOriginRef,
        onReady: options.onReady,
        onStageReturn: options.onStageReturnRef.current,
      });
    };
    if (adapter.addWindowMessageListener) {
      return adapter.addWindowMessageListener(onMessage);
    }
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return () => {};
    }
    const domListener = (event: MessageEvent<unknown>) => onMessage(event);
    window.addEventListener('message', domListener);
    return () => window.removeEventListener('message', domListener);
  };

  return {
    presentationStore,
    getPresentationState: presentationStore.getSnapshot,
    subscribePresentation: presentationStore.subscribe,
    isPresentationActive: (context) => {
      const wb = adapter.getWorkbenchContext();
      return presentationStore.isActiveFor({
        route: context?.route ?? wb.route,
        workspaceId: context && Object.prototype.hasOwnProperty.call(context, 'workspaceId')
          ? (context.workspaceId ?? null)
          : wb.sessionModeWorkspaceId,
      });
    },
    enterStagePresentation,
    enterLedgerPresentation,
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
    attachPanelBridge,
  };
}
