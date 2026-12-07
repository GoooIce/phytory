export const CONFINED_ASSET_ROUTE_PREFIX: '/domain-packs/';
export const CONFINED_PACK_ID_RE: RegExp;
export const CONFINED_SLOT_ID_RE: RegExp;

export const CONFINED_ASSET_ALLOWED_METHODS: readonly ['GET', 'HEAD'];
export const CONFINED_ASSET_SANDBOX_CSP: "default-src 'none'; sandbox";

export const CONFINED_MEDIA_MAX_BYTES: number;
export const CONFINED_SCENE_JSON_MAX_BYTES: number;

export const PANEL_MIME_TYPES: Readonly<Record<string, string>>;
export const DATASET_ASSET_MIME_TYPES: Readonly<Record<string, string>>;
export const WORKSPACE_MEDIA_MIME_TYPES: Readonly<Record<string, string>>;

export type ConfinedAssetRouteKind = 'panel' | 'dataset' | 'workspace-media' | 'workspace-scene';

export interface ParsedConfinedPanelRoute {
  ok: true;
  kind: 'panel';
  packId: string;
  relPath: string;
  segments: string[];
  extension: string;
  mimeType: string;
  maxBytes: number;
  sandboxCsp: false;
}

export interface ParsedConfinedDatasetRoute {
  ok: true;
  kind: 'dataset';
  packId: string;
  slotId: string;
  relPath: string;
  segments: string[];
  extension: string;
  mimeType: string;
  maxBytes: number;
  sandboxCsp: true;
}

export interface ParsedConfinedWorkspaceRoute {
  ok: true;
  kind: 'workspace-media' | 'workspace-scene';
  packId: string;
  workspaceId: string;
  relPath: string;
  segments: string[];
  extension: string;
  mimeType: string;
  maxBytes: number;
  sandboxCsp: true;
}

export interface ParsedConfinedAssetError {
  ok: false;
  status: 400 | 403 | 404;
  reason: string;
}

export type ParsedConfinedAssetRoute =
  | ParsedConfinedPanelRoute
  | ParsedConfinedDatasetRoute
  | ParsedConfinedWorkspaceRoute
  | ParsedConfinedAssetError;

export interface ConfinedAssetSizeCheckResult {
  ok: boolean;
  status: 200 | 400 | 413;
  reason?: string;
  maxBytes?: number;
}

export interface ConfinedAssetBases {
  panel: string;
  datasets: string;
  workspace: string | null;
}

export function normalizeConfinedWorkspaceId(raw: unknown): string | null;
export function isConfinedAssetRoutePathname(rawPathname: unknown): boolean;
export function extractRawUrlPathname(rawUrl: unknown): string | null;
export function parseConfinedAssetPathname(rawPathname: string): ParsedConfinedAssetRoute;
export function checkConfinedAssetSize(byteLength: number, maxBytes?: number): ConfinedAssetSizeCheckResult;
export function isAllowedConfinedAssetOrigin(originHeader: string | null | undefined, expectedSameOrigin: string): boolean;
export function isAllowedConfinedAssetReferer(refererHeader: string | null | undefined, expectedSameOrigin: string): boolean;
export function buildConfinedAssetResponseHeaders(params: {
  mimeType: string;
  kind: ConfinedAssetRouteKind;
  byteLength?: number;
}): Record<string, string>;
export function extractPackIdFromIsolatedPanelUrl(rawUrl: unknown): string | null;
export function buildConfinedAssetBases(params: {
  packId: string | null | undefined;
  workspaceId?: string | null;
}): ConfinedAssetBases | null;
