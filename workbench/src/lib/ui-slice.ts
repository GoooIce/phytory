// The workbench's small persisted UI slice: active internal route, selected
// node and canvas viewport. It lives in localStorage (not IndexedDB) because
// it is tiny, synchronous and read before the first paint. Graph data keeps
// its existing IndexedDB keys and is never rewritten by this module.

import { ZOOM_MAX, ZOOM_MIN, normalizeLegacyZoomTier, type ZoomTier } from './zoom.ts';

export const UI_SLICE_KEY = 'thoughtdag.workbench.ui';

export const ROUTES = ['canvas', 'evidence', 'research', 'hypotheses', 'runs', 'gwas', 'review', 'governance', 'recall', 'sessions', 'aux'] as const;
export type WorkbenchRoute = (typeof ROUTES)[number];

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

export interface HypothesisReading {
  id: string | null;
  revision: number | null;
  /** A source selection explicitly omitted its revision; never resolve to current. */
  revisionUnrecorded?: true;
  condition: string;
  dataset: string;
  statuses: string[];
  scope: 'current' | 'all';
  pair: string | null;
  offset: number;
  sort: 'updated_desc' | 'floor_desc';
}

export const GWAS_TYPES = ['root_trait', 'metabolite', 'microbe', 'gene', 'variant'] as const;
export const GWAS_CONDITIONS = ['ln', 'nn', 'paired_response'] as const;
export const GWAS_BINS = ['50kb', '100kb', '1mb'] as const;

export interface GwasReading {
  type: string;
  id: string;
  condition: string;
  bin: (typeof GWAS_BINS)[number];
}

export const DEFAULT_GWAS_READING: GwasReading = { type: 'root_trait', id: 'TRL', condition: 'ln', bin: '100kb' };

export interface WorkbenchReading {
  hypotheses?: HypothesisReading;
  /** Public run lookup id, not an authentication/bearer token. */
  runs?: { locator: string | null; root: string };
  sessions?: { id: string | null };
  gwas?: GwasReading;
}

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const identity = (value: unknown): string | null => typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\\/\r\n]/.test(value) ? value : null;
const runLocator = (value: unknown): string | null => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
const runRootId = (value: unknown): string | null => typeof value === 'string' && value.length <= 128 && /^[A-Za-z0-9_-]+(?::[0-9]+)?$/.test(value) ? value : null;

/** Whitelist reading pointers; never persist full scientific payloads or host data. */
export function parseReading(value: unknown): WorkbenchReading {
  const source = record(value);
  const result: WorkbenchReading = {};
  if (source.hypotheses && typeof source.hypotheses === 'object') {
    const entry = record(source.hypotheses);
    result.hypotheses = {
      id: identity(entry.id),
      revision: typeof entry.revision === 'number' && Number.isInteger(entry.revision) && entry.revision > 0 ? entry.revision : null,
      ...(entry.revision === null && entry.revisionUnrecorded === true ? { revisionUnrecorded: true as const } : {}),
      condition: identity(entry.condition) ?? '',
      dataset: identity(entry.dataset) ?? '',
      statuses: Array.isArray(entry.statuses) ? entry.statuses.filter((status): status is string => typeof status === 'string' && ['supported', 'refuted', 'inconclusive', 'not_run', 'unknown'].includes(status)) : [],
      scope: entry.scope === 'all' ? 'all' : 'current',
      pair: identity(entry.pair),
      offset: typeof entry.offset === 'number' && Number.isInteger(entry.offset) && entry.offset >= 0 ? entry.offset : 0,
      sort: entry.sort === 'floor_desc' ? 'floor_desc' : 'updated_desc',
    };
  }
  if (source.runs && typeof source.runs === 'object') {
    const entry = record(source.runs);
    // v3 called this public lookup id `token`; accept old saved state, but
    // never write that ambiguous name or a URL/path into new navigation state.
    result.runs = {
      locator: runLocator(Object.hasOwn(entry, 'locator') ? entry.locator : entry.token),
      root: runRootId(entry.root) ?? '',
    };
  }
  if (source.sessions && typeof source.sessions === 'object') result.sessions = { id: identity(record(source.sessions).id) };
  if (source.gwas && typeof source.gwas === 'object') {
    const entry = record(source.gwas);
    result.gwas = {
      type: GWAS_TYPES.find(item => item === entry.type) ?? DEFAULT_GWAS_READING.type,
      id: entry.id === '' ? '' : identity(entry.id) ?? DEFAULT_GWAS_READING.id,
      condition: GWAS_CONDITIONS.find(item => item === entry.condition) ?? DEFAULT_GWAS_READING.condition,
      bin: GWAS_BINS.find(item => item === entry.bin) ?? DEFAULT_GWAS_READING.bin,
    };
  }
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
  const route = isWorkbenchRoute(source.route) ? source.route : 'canvas';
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
    restoredRoute: isWorkbenchRoute(source.route),
    restoredSelection: selectedIds.length > 0,
    restoredViewport: viewport !== null,
  };
}

export function serializeUiSlice(slice: WorkbenchUiSlice): string {
  return JSON.stringify({
    version: 4,
    route: slice.route,
    selectedId: slice.selectedId,
    selectedIds: slice.selectedIds,
    viewport: slice.viewport,
    ...(slice.zoomTier === undefined ? {} : { zoomTier: normalizeLegacyZoomTier(slice.zoomTier) }),
    ...(slice.reading === undefined ? {} : { reading: parseReading(slice.reading) }),
  });
}
