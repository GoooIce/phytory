import type { ConfinedAssetRouteKind } from './confined-asset-contract.mjs';
import type { ReadConfinedRootAssetInput, ReadConfinedRootAssetResult } from './confined-asset-fs.mjs';

export const CONFINED_ASSET_ROUTE_CONTRACT_VERSION: '3.0.0';

export interface ConfinedAssetLookupAdapter {
  lookupWorkspaceRoot?: (
    workspaceId: string,
  ) => Promise<string | null | undefined> | string | null | undefined;
  isSafeMode?: () => Promise<boolean> | boolean;
  safeMode?: boolean;
  readRootAsset?: (input: ReadConfinedRootAssetInput) => Promise<ReadConfinedRootAssetResult>;
}

export interface ConfinedAssetResolveRequest {
  method: string;
  rawUrl?: string | null;
  rawPathname?: string | null;
  origin?: string | null;
  referer?: string | null;
  expectedSameOrigin?: string | null;
  lookupWorkspaceRoot?: (
    workspaceId: string,
  ) => Promise<string | null | undefined> | string | null | undefined;
}

export interface ConfinedAssetSuccessResponse {
  ok: true;
  status: 200;
  kind: ConfinedAssetRouteKind;
  mimeType: string;
  byteLength: number;
  sandboxCsp: boolean;
  headers: Record<string, string>;
  body: Buffer | null;
}

export interface ConfinedAssetErrorResponse {
  ok: false;
  status: number;
  reason: string;
  error: string;
  headers: Record<string, string>;
  body: Buffer | null;
  byteLength: number;
}

export type ConfinedAssetResponse =
  | ConfinedAssetSuccessResponse
  | ConfinedAssetErrorResponse;

export interface ConfinedAssetErrorResponseInput {
  status?: number;
  reason?: string;
  error?: string;
  headOnly?: boolean;
  extraHeaders?: Readonly<Record<string, string | number | undefined | null>>;
}

export interface ConfinedAssetResolver {
  readonly resolve: (request?: ConfinedAssetResolveRequest | null) => Promise<ConfinedAssetResponse>;
}

export function hasConfinedAssetRouteCapability(runtimeModule: unknown): boolean;

export function buildConfinedAssetErrorResponse(
  input?: ConfinedAssetErrorResponseInput,
): ConfinedAssetErrorResponse;

export function createConfinedAssetResolver(
  adapter?: ConfinedAssetLookupAdapter,
): ConfinedAssetResolver;
