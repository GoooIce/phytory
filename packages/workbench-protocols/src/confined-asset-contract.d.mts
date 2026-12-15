export const CONFINED_ASSET_ROUTE_PREFIX: '/workspace-assets/';
export const CONFINED_ARTIFACT_ID_RE: RegExp;

export const CONFINED_ASSET_ALLOWED_METHODS: readonly ['GET', 'HEAD'];
export const CONFINED_ASSET_SANDBOX_CSP: "default-src 'none'; sandbox";
export const CONFINED_ARTIFACT_OFFLINE_CSP: string;
export const CONFINED_RUNTIME_WORKSPACE_ID: '__runtime__';
export const CONFINED_RUNTIME_ASSETS: Readonly<Record<string, string>>;

export const CONFINED_MEDIA_MAX_BYTES: number;
export const CONFINED_SCENE_JSON_MAX_BYTES: number;

export const PANEL_MIME_TYPES: Readonly<Record<string, string>>;
export const WORKSPACE_MEDIA_MIME_TYPES: Readonly<Record<string, string>>;

export type ConfinedAssetRouteKind =
  | 'workspace-artifact'
  | 'workspace-media'
  | 'workspace-scene'
  | 'runtime-asset';

export interface ParsedConfinedRuntimeAssetRoute {
  ok: true;
  kind: 'runtime-asset';
  workspaceId: '__runtime__';
  assetName: string;
  relPath: string;
  segments: string[];
  extension: string;
  mimeType: string;
  maxBytes: number;
  sandboxCsp: true;
}

export interface ParsedConfinedWorkspaceArtifactRoute {
  ok: true;
  kind: 'workspace-artifact';
  workspaceId: string;
  artifactId: string;
  relPath: string;
  segments: string[];
  extension: string;
  mimeType: string;
  maxBytes: number;
  sandboxCsp: false;
}

export interface ParsedConfinedWorkspaceRoute {
  ok: true;
  kind: 'workspace-media' | 'workspace-scene';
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
  | ParsedConfinedWorkspaceArtifactRoute
  | ParsedConfinedWorkspaceRoute
  | ParsedConfinedRuntimeAssetRoute
  | ParsedConfinedAssetError;

export interface ConfinedAssetSizeCheckResult {
  ok: boolean;
  status: 200 | 400 | 413;
  reason?: string;
  maxBytes?: number;
}

export interface ConfinedAssetBases {
  workspace: string;
  artifact: string | null;
}

export function normalizeConfinedWorkspaceId(raw: unknown): string | null;
export function normalizeConfinedArtifactId(raw: unknown): string | null;
export function isConfinedAssetRoutePathname(rawPathname: unknown): boolean;
export function extractRawUrlPathname(rawUrl: unknown): string | null;
export function parseConfinedAssetPathname(rawPathname: string): ParsedConfinedAssetRoute;
export function checkConfinedAssetSize(byteLength: number, maxBytes?: number): ConfinedAssetSizeCheckResult;
export function isAllowedConfinedAssetOrigin(originHeader: string | null | undefined, expectedSameOrigin: string): boolean;
export function isAllowedConfinedAssetReferer(refererHeader: string | null | undefined, expectedSameOrigin: string): boolean;
export function buildConfinedArtifactOfflineCsp(expectedSameOrigin?: string | null): string;
export function buildConfinedAssetResponseHeaders(params: {
  mimeType: string;
  kind: ConfinedAssetRouteKind;
  byteLength?: number;
  expectedSameOrigin?: string | null;
}): Record<string, string>;
export function buildConfinedAssetBases(params?: {
  workspaceId?: string | null;
  artifactId?: string | null;
}): ConfinedAssetBases | null;
