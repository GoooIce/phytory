// The workbench's small persisted UI slice: active internal route, selected
// node and canvas viewport. It lives in localStorage (not IndexedDB) because
// it is tiny, synchronous and read before the first paint. Graph data keeps
// its existing IndexedDB keys and is never rewritten by this module.

import { ZOOM_MAX, ZOOM_MIN, normalizeLegacyZoomTier, type ZoomTier } from './zoom.ts';

export const UI_SLICE_KEY = 'thoughtdag.workbench.ui';

export const ROUTES = ['canvas', 'session', 'aux'] as const;
export type WorkbenchRoute = (typeof ROUTES)[number];

export const SETTINGS_CATEGORIES = [
  'all',
  'models-workspace',
  'packs',
  'appearance',
  'advanced',
] as const;
export type SettingsCategory = (typeof SETTINGS_CATEGORIES)[number];

export const SETTINGS_SECTION_CATEGORY: Readonly<Record<string, Exclude<SettingsCategory, 'all'>>> = Object.freeze({
  models: 'models-workspace',
  keys: 'models-workspace',
  'workspace-conventions': 'models-workspace',
  roles: 'models-workspace',
  'execution-budget': 'models-workspace',
  'auto-titling': 'models-workspace',
  'desktop-domain-packs': 'packs',
  'desktop-release': 'packs',
  appearance: 'appearance',
  notifications: 'appearance',
  presentation: 'appearance',
  tutorial: 'appearance',
  data: 'appearance',
  operations: 'appearance',
  brand: 'appearance',
  'card-interactive-view': 'advanced',
  diagnostics: 'advanced',
});

export function isSettingsCategory(value: unknown): value is SettingsCategory {
  return typeof value === 'string' && (SETTINGS_CATEGORIES as readonly string[]).includes(value);
}

export function resolveSettingsSectionCategory(section: string): SettingsCategory {
  return SETTINGS_SECTION_CATEGORY[section] ?? 'all';
}

export interface WorkbenchViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface WorkbenchUiSlice {
  route: WorkbenchRoute;
  selectedId: string | null;
  selectedIds: string[];
  viewport: WorkbenchViewport;
  zoomTier?: ZoomTier;
  reading?: WorkbenchReading;
}

export interface WorkbenchReading {
  session?: { id: string | null };
  /** Legacy alias tolerated on input/migration; normalized to `session`. */
  sessions?: { id: string | null };
}

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const identity = (value: unknown): string | null => typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\\/\r\n]/.test(value) ? value : null;

/** Whitelist reading pointers; never persist full scientific payloads or host data. */
export function parseReading(value: unknown): WorkbenchReading {
  const source = record(value);
  const result: WorkbenchReading = {};
  const sessionEntry = source.session && typeof source.session === 'object'
    ? source.session
    : source.sessions && typeof source.sessions === 'object'
      ? source.sessions
      : null;
  if (sessionEntry !== null) result.session = { id: identity(record(sessionEntry).id) };
  return result;
}

export interface ParsedUiSlice {
  slice: WorkbenchUiSlice;
  restoredRoute: boolean;
  restoredSelection: boolean;
  restoredViewport: boolean;
}

export const DEFAULT_VIEWPORT: WorkbenchViewport = { x: 0, y: 0, zoom: 1 };
export const MIN_ZOOM = ZOOM_MIN;
export const MAX_ZOOM = ZOOM_MAX;

export function isWorkbenchRoute(value: unknown): value is WorkbenchRoute {
  return typeof value === 'string' && (ROUTES as readonly string[]).includes(value);
}

/** Normalize persisted or dynamic route names, migrating legacy `'sessions'` to `'session'`. */
export function normalizeWorkbenchRoute(value: unknown): WorkbenchRoute | null {
  if (value === 'sessions') return 'session';
  return isWorkbenchRoute(value) ? value : null;
}

/** True when `route` targets a dynamically registered domain extension panel (ledger route). */
export function isLedgerWorkbenchRoute(route: unknown): boolean {
  return (
    typeof route === 'string'
    && route.trim() !== ''
    && route !== 'canvas'
    && route !== 'session'
    && route !== 'sessions'
    && route !== 'aux'
  );
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** A valid viewport needs finite x/y and a positive zoom inside the canvas's
 *  own zoom bounds. Anything else is treated as "never persisted" so the
 *  canvas can fit the graph instead of restoring a broken camera. */
export function parseViewport(value: unknown): WorkbenchViewport | null {
  if (value === null || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  const x = finiteNumber(candidate.x);
  const y = finiteNumber(candidate.y);
  const zoom = finiteNumber(candidate.zoom);
  if (x === null || y === null || zoom === null || zoom <= 0) return null;
  return { x, y, zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom)) };
}

function decode(raw: unknown): unknown {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/** Tolerant reader: a missing/corrupt slice falls back to the canvas route,
 *  no selection and the default camera. The flags let the canvas distinguish
 *  "restore this camera" from "fit the graph on first paint". */
export function parseUiSlice(raw: unknown): ParsedUiSlice {
  const value = decode(raw);
  const source = value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
  const viewport = parseViewport(source.viewport);
  const normalizedRoute = normalizeWorkbenchRoute(source.route);
  const route = normalizedRoute ?? 'canvas';
  const rawIds = Array.isArray(source.selectedIds)
    ? source.selectedIds.filter((value): value is string => typeof value === 'string' && value !== '')
    : [];
  const primary = typeof source.selectedId === 'string' && source.selectedId !== ''
    ? source.selectedId
    : null;
  const selectedIds = [...new Set(primary === null ? rawIds : [primary, ...rawIds])];
  const hasTier = Object.hasOwn(source, 'zoomTier') || Object.hasOwn(source, 'tier');
  const zoomTier = hasTier
    ? normalizeLegacyZoomTier(Object.hasOwn(source, 'zoomTier') ? source.zoomTier : source.tier)
    : undefined;
  return {
    slice: {
      route,
      selectedId: primary ?? selectedIds[0] ?? null,
      selectedIds,
      viewport: viewport ?? { ...DEFAULT_VIEWPORT },
      ...(zoomTier === undefined ? {} : { zoomTier }),
      ...(source.reading === undefined ? {} : { reading: parseReading(source.reading) }),
    },
    restoredRoute: normalizedRoute !== null,
    restoredSelection: selectedIds.length > 0,
    restoredViewport: viewport !== null,
  };
}

export function serializeUiSlice(slice: WorkbenchUiSlice): string {
  return JSON.stringify({
    version: 4,
    route: normalizeWorkbenchRoute(slice.route) ?? 'canvas',
    selectedId: slice.selectedId,
    selectedIds: slice.selectedIds,
    viewport: slice.viewport,
    ...(slice.zoomTier === undefined ? {} : { zoomTier: normalizeLegacyZoomTier(slice.zoomTier) }),
    ...(slice.reading === undefined ? {} : { reading: parseReading(slice.reading) }),
  });
}
