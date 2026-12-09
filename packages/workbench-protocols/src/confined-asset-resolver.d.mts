import type { ConfinedAssetRouteKind } from './confined-asset-contract.mjs';
import type { ReadConfinedRootAssetInput, ReadConfinedRootAssetResult } from './confined-asset-fs.mjs';

export const CONFINED_ASSET_ROUTE_CONTRACT_VERSION: '2.0.0';

export type ConfinedAssetDisabledPackStatus =
  | 'disabled'
  | 'incompatible_disabled'
  | 'conflict_disabled'
  | 'corrupt_disabled'
  | 'safe_mode_disabled';

export const CONFINED_ASSET_DISABLED_PACK_STATUSES: readonly ConfinedAssetDisabledPackStatus[];

export type ConfinedAssetDatasetSlotBinding =
  | string
  | {
      path?: string | null;
    }
  | null
  | undefined;

export interface ConfinedAssetPackRecord {
  safeMode?: boolean;
  disabled?: boolean;
  enabled?: boolean;
  status?: string | null;
  panelRootDir?: string | null;
  versionDir?: string | null;
  declaredDatasetSlots?: ReadonlySet<string> | readonly string[] | null;
  datasetBindings?: Readonly<Record<string, ConfinedAssetDatasetSlotBinding>> | null;
  lookupDatasetSlot?: (
    slotId: string,
  ) => Promise<ConfinedAssetDatasetSlotBinding> | ConfinedAssetDatasetSlotBinding;
}

export interface ConfinedAssetLookupAdapter {
  lookupPack?: (
    packId: string,
  ) => Promise<ConfinedAssetPackRecord | null | undefined> | ConfinedAssetPackRecord | null | undefined;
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
