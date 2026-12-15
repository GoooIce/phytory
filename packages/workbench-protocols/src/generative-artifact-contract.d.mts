import type {
  ReadOnlyStageAction,
  ReportCardSpan,
  ReportCardStatus,
  ReportFilterDef,
  ReportStageCard,
} from './workspace-report-stage-contract.mjs';

export const PHYTORY_ARTIFACT_FENCE_LANG: 'phytory-artifact';
export const GENERATIVE_ARTIFACT_SCHEMA_VERSION: 'generative-artifact/1';
export const GENERATIVE_ARTIFACT_EXTENSION_TYPE: 'phytory.generative-artifact';

export const SESSION_SANDBOX_WORKSPACE_PREFIX: '__session__:';
export const GENERATIVE_ARTIFACT_RUNTIME_WORKSPACE_ID: '__runtime__';
export const GENERATIVE_ARTIFACT_BRIDGE_FILENAME: 'phytory-artifact-bridge.js';
export const GENERATIVE_ARTIFACT_BASE_CSS_FILENAME: 'phytory-artifact-base.css';
export const GENERATIVE_ARTIFACT_OFFLINE_VIZ_FILENAME: 'phytory-offline-viz.js';
export const GENERATIVE_ARTIFACT_BRIDGE_ROUTE: '/workspace-assets/__runtime__/phytory-artifact-bridge.js';
export const GENERATIVE_ARTIFACT_BASE_CSS_ROUTE: '/workspace-assets/__runtime__/phytory-artifact-base.css';
export const GENERATIVE_ARTIFACT_OFFLINE_VIZ_ROUTE: '/workspace-assets/__runtime__/phytory-offline-viz.js';

export const GENERATIVE_ARTIFACT_REVISIONS_DIRNAME: '.revisions';
export const GENERATIVE_ARTIFACT_VIEWS_DIRNAME: 'views';
export const MAX_GENERATIVE_ARTIFACT_REVISIONS: number;
export const MAX_GENERATIVE_ARTIFACT_DESCRIPTOR_BYTES: number;
export const RESERVED_NON_MICROAPP_ARTIFACT_DIRS: readonly [
  'deliveries',
  'retros',
  'wizards',
  'handoffs',
  'packs',
];

export type GenerativeWorkbenchThemeId = 'archival-light' | 'precision-dark' | 'command-dark';

export const WORKBENCH_THEME_IDS: readonly ['archival-light', 'precision-dark', 'command-dark'];

export interface WorkbenchThemeTokenMap {
  readonly theme: GenerativeWorkbenchThemeId;
  readonly colorScheme: 'light' | 'dark';
  readonly variables: Readonly<Record<string, string>>;
}

export const WORKBENCH_THEME_TOKEN_MAPS: Readonly<Record<GenerativeWorkbenchThemeId, WorkbenchThemeTokenMap>>;

export interface GenerativeArtifactMetadata {
  schemaVersion: 'generative-artifact/1';
  artifactId: string;
  viewId: string;
  title: string;
  entry: string;
  subtitle?: string;
  badge?: string;
  description?: string;
}

export interface ArtifactPathTouch {
  artifactId: string;
  files: string[];
  scopeId?: string;
  sessionId?: string;
}

export interface ArtifactHygieneWarning {
  code: 'external_network_url' | 'duplicate_host_chrome';
  message: string;
}

export interface ArtifactHygieneReport {
  clean: boolean;
  warnings: ArtifactHygieneWarning[];
}

export interface GenerativeArtifactStagePrefillEvent {
  type: 'phytory:stage-prefill';
  panelId: string;
  draftPrompt: string;
  readOnly: true;
}

export interface GenerativeArtifactStageActionRequestEvent {
  type: 'phytory:stage-action-request';
  panelId: string;
  stageAction: ReadOnlyStageAction;
  readOnly: true;
}

export type GenerativeArtifactExtraReturnEvent =
  | GenerativeArtifactStagePrefillEvent
  | GenerativeArtifactStageActionRequestEvent;

export const GENERATIVE_ARTIFACT_EXTRA_RETURN_TYPES: readonly [
  'phytory:stage-prefill',
  'phytory:stage-action-request',
];

export function getWorkbenchThemeTokenMap(rawTheme: unknown): WorkbenchThemeTokenMap;
export function buildSessionArtifactScopeId(rawSessionId?: string | null): string;
export function parseSessionArtifactScopeId(rawScopeId: unknown): { sessionId: string } | null;
export function isSessionArtifactScopeId(rawScopeId: unknown): boolean;
export function resolveArtifactScopeId(params?: {
  workspaceId?: string | null;
  sessionId?: string | null;
}): string;

export function normalizeArtifactEntryPath(rawEntry?: unknown): string | null;
export function normalizeGenerativeArtifactMetadata(
  raw: unknown,
  fallbackArtifactId?: string | null,
): { ok: true; metadata: GenerativeArtifactMetadata } | { ok: false; error: string };

export interface BuildReportStageCardFromArtifactInput {
  scopeId?: string | null;
  workspaceId?: string | null;
  sessionId?: string | null;
  artifactId: string;
  viewId?: string | null;
  id?: string | null;
  title?: string | null;
  subtitle?: string | null;
  description?: string | null;
  badge?: string | null;
  source?: string | null;
  span?: ReportCardSpan | null;
  stageViewId?: string | null;
  entry?: string | null;
  artifactPath?: string | null;
  revision?: number | null;
  status?: ReportCardStatus | null;
  statusReason?: string | null;
  pinned?: boolean;
  stale?: boolean;
  fingerprint?: string | null;
  viewPath?: string | null;
  savedRevision?: number | null;
  savedHash?: string | null;
  savedAt?: string | null;
  provenance?: Record<string, unknown> | null;
  updatedAt?: string | number | null;
}

export function buildGenerativeArtifactEntryUrl(params?: {
  scopeId?: string | null;
  artifactId?: string | null;
  entry?: string | null;
  revision?: number | string | null;
}): string | null;

export interface GenerativeArtifactCardRef {
  artifactId: string;
  scopeId: string;
  viewId: string;
  title: string;
  subtitle?: string;
  description?: string;
  entry: string;
  revision?: number;
  isSessionSandbox: boolean;
}

export function buildReportStageCardFromArtifact(
  params: BuildReportStageCardFromArtifactInput,
): ReportStageCard | null;

export function extractGenerativeArtifactRefFromPayload(
  rawPayload: unknown,
): GenerativeArtifactCardRef | null;

export function extractGenerativeArtifactRefFromCard(
  card: ReportStageCard | null | undefined,
): GenerativeArtifactCardRef | null;

export function parsePhytoryArtifactDescriptor(
  rawText: unknown,
): { ok: true; descriptor: GenerativeArtifactMetadata } | { ok: false; error: string };

export function extractArtifactTouchesFromPaths(rawPaths: unknown): ArtifactPathTouch[];
export function inspectArtifactHtmlHygiene(htmlSource: unknown): ArtifactHygieneReport;

export function isGenerativeArtifactExtraReturnType(rawType: unknown): boolean;
export function validateGenerativeArtifactReturnMessage(
  rawMessage: unknown,
  options?: {
    expectedPanelId?: string | null;
    filterDefs?: readonly ReportFilterDef[] | null;
    sharedFilterDefs?: readonly ReportFilterDef[] | null;
  },
): { ok: true; event: GenerativeArtifactExtraReturnEvent } | { ok: false; error: string };

export const GENERATIVE_ARTIFACT_READ_ASSET_TYPE: 'phytory:stage-read-asset';
export const GENERATIVE_ARTIFACT_READ_ASSET_RESULT_TYPE: 'phytory:stage-read-asset-result';
export const MAX_BRIDGE_READ_ASSET_BYTES: number;

export interface GenerativeArtifactReadAssetRequest {
  type: 'phytory:stage-read-asset';
  panelId: string;
  requestId: string;
  relPath: string;
  scope: 'workspace' | 'artifact';
  readOnly: true;
}

export function validateGenerativeArtifactReadAssetRequest(
  rawMessage: unknown,
  options?: { expectedPanelId?: string | null },
): { ok: true; request: GenerativeArtifactReadAssetRequest } | { ok: false; error: string };

export function buildPhytoryArtifactBaseCss(): string;
export function buildPhytoryArtifactBridgeScript(): string;
export function buildPhytoryOfflineVizScript(): string;
export function getConfinedRuntimeAssetSource(assetName: unknown): string | null;
