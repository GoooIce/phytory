import type {
  DomainMcpEndpointScope,
  DomainMcpStdioRuntime,
  DomainMcpTransport,
  DomainModeBasePreset,
  DomainModeConfig,
  DomainModeSkillMounting,
  DomainModeStaticCapabilities,
  DomainPackMcpDeclaredTool,
  DomainPackMcpServerDef,
  DomainPackOptionalCredentialDef,
  DomainPackSkillIndexEntry,
  DomainQuickTaskDef,
} from './domain-mode-contract.mjs';
import type {
  DomainReportPresetDef,
  DomainStageActionDef,
  StageViewDef,
} from './workspace-report-stage-contract.mjs';

export declare const DOMAIN_PACK_ID_RE: RegExp;
export declare const SAFE_RELATIVE_URL_RE: RegExp;
export declare const BUILTIN_DOMAIN_PRESET_IDS: readonly string[];

export interface PublicDomainModeConfig {
  readonly presetId: string;
  readonly name: string;
  readonly description: string;
  readonly order?: number;
  readonly basePreset: DomainModeBasePreset;
  readonly skillMounting: DomainModeSkillMounting;
}

export interface PublicDomainModeSummary extends PublicDomainModeConfig {
  readonly packId: string;
  readonly packName?: string;
  readonly subdomainCount: number;
  readonly dynamicSkillCount: number;
  readonly totalSkillCount: number;
  readonly quickTaskCount: number;
  readonly readOnlyToolCount: number;
  readonly capabilities: DomainModeStaticCapabilities;
  readonly quickTasks: readonly DomainQuickTaskDef[];
}

export interface PersistedMcpServerState {
  readonly enabled?: boolean;
  readonly remoteAuthorized?: boolean;
  readonly authorizedUrl?: string | null;
  readonly updatedAt?: string;
}

export interface ResolvedMcpServerActivationState {
  readonly transport: DomainMcpTransport;
  readonly endpointScope: DomainMcpEndpointScope;
  readonly requiresRemoteAuthorization: boolean;
  readonly enabled: boolean;
  readonly remoteAuthorized: boolean;
  readonly authorizedUrl: string | null;
  readonly active: boolean;
}

export interface ProjectedOptionalCredential extends DomainPackOptionalCredentialDef {
  readonly credentialRef?: string;
}

export interface ProjectedRuntimeMcpServer {
  readonly packId?: string;
  readonly presetId?: string | null;
  readonly packVersionDir?: string | null;
  readonly serverName: string;
  readonly transport: DomainMcpTransport;
  readonly endpointScope: DomainMcpEndpointScope;
  readonly requiresRemoteAuthorization: boolean;
  readonly readOnly: boolean;
  readonly description?: string;
  readonly runtime?: DomainMcpStdioRuntime;
  readonly entry?: string;
  readonly args?: readonly string[];
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly declaredTools?: readonly DomainPackMcpDeclaredTool[];
  readonly optionalCredentials?: readonly ProjectedOptionalCredential[];
  readonly toolCallTimeoutMs?: number;
  readonly maxInstructionBytes?: number;
  readonly enabled: boolean;
  readonly remoteAuthorized: boolean;
  readonly active: boolean;
}

export interface DeclaredAndRequiredDatasetSlots {
  readonly declaredDatasetSlots: string[];
  readonly requiredDatasetSlots: string[];
}

export interface DatasetSlotStatus {
  readonly requiredDatasetSlots: string[];
  readonly boundDatasetSlots: string[];
  readonly missingDatasetSlots: string[];
}

export interface PublicExtensionMetadata {
  readonly id: string;
  readonly name?: string;
  readonly extensionModuleUrl?: string;
  readonly ledgerRoutes?: readonly (string | Record<string, unknown>)[];
  readonly presets?: readonly string[];
  readonly domainMode?: PublicDomainModeConfig;
  readonly capabilities?: DomainModeStaticCapabilities;
  readonly quickTasks?: readonly DomainQuickTaskDef[];
  readonly slashSkills?: readonly (string | Record<string, unknown>)[];
  readonly reportPresets?: readonly DomainReportPresetDef[];
  readonly stageActions?: readonly DomainStageActionDef[];
  readonly stageViews?: readonly StageViewDef[];
  readonly workflowHooks?: Record<string, unknown>;
  readonly protocolPresets?: Readonly<Record<string, string>>;
  readonly requiredDatasetSlots?: readonly string[];
  readonly boundDatasetSlots?: readonly string[];
  readonly missingDatasetSlots?: readonly string[];
}

export declare function normalizeDatasetSlotList(raw: unknown): string[];

export declare function extractDeclaredAndRequiredDatasetSlots(
  source: unknown,
): DeclaredAndRequiredDatasetSlots;

export declare function computeDatasetSlotStatus(input?: {
  requiredDatasetSlots?: Iterable<string> | null;
  reportPresets?: readonly { datasetRequirements?: readonly string[] }[] | null;
  bindings?: Readonly<Record<string, unknown>> | null;
}): DatasetSlotStatus;

export declare function enrichPublicExtensionDatasetStatus<T extends Record<string, unknown>>(
  publicExtension: T,
  status: DatasetSlotStatus,
): T & Partial<DatasetSlotStatus>;

export declare function resolveMcpServerActivationState(
  server: unknown,
  options?: {
    savedStateMap?: Readonly<Record<string, PersistedMcpServerState>> | null;
    persistedState?: PersistedMcpServerState | null;
  },
): ResolvedMcpServerActivationState;

export declare function projectRuntimeMcpServer(
  rawServer: unknown,
  options?: {
    packId?: string | null;
    presetId?: string | null;
    packVersionDir?: string | null;
    packOptionalCredentials?: readonly DomainPackOptionalCredentialDef[];
    savedStateMap?: Readonly<Record<string, PersistedMcpServerState>> | null;
    persistedState?: PersistedMcpServerState | null;
    includeHostContext?: boolean;
  },
): ProjectedRuntimeMcpServer | null;

export declare function extractValidatedReportPresets(
  rawPresets: unknown,
  packId: string,
): DomainReportPresetDef[];

export declare function extractValidatedStageActions(
  rawActions: unknown,
  packId: string,
): DomainStageActionDef[];

export declare function extractValidatedStageViews(
  rawViews: unknown,
): StageViewDef[];

export declare function normalizePublicLedgerRoutes(
  rawRoutes: unknown,
  options?: { objectsOnly?: boolean },
): Array<string | Record<string, unknown>>;

export declare function normalizePublicSlashSkills(
  rawSlashSkills: unknown,
  options?: {
    validatedSkills?: readonly DomainPackSkillIndexEntry[] | null;
    packId?: string | null;
  },
): Array<string | Record<string, unknown>>;

export declare function projectPublicDomainMode(
  rawDomainMode: unknown,
  options?: { strict?: boolean },
): PublicDomainModeConfig | null;

export declare function projectPublicDomainModeSummary(input?: {
  packId?: string;
  packName?: string | null;
  domainMode?: unknown;
  capabilities?: DomainModeStaticCapabilities | null;
  quickTasks?: readonly DomainQuickTaskDef[] | null;
  strict?: boolean;
}): PublicDomainModeSummary | null;

export declare function projectOverlayExtensionEntry(input: {
  packId: string;
  manifest: Record<string, unknown>;
  versionDir?: string | null;
  extensionBundlePath?: string;
  resolvedSkills?: readonly DomainPackSkillIndexEntry[];
  resolvedQuickTasks?: readonly DomainQuickTaskDef[];
  resolvedMcpServers?: readonly DomainPackMcpServerDef[];
  resolvedOptionalCredentials?: readonly DomainPackOptionalCredentialDef[];
  resolvedReportPresets?: readonly DomainReportPresetDef[];
  resolvedStageActions?: readonly DomainStageActionDef[];
  resolvedStageViews?: readonly StageViewDef[];
  resolvedWorkflowHooks?: Record<string, unknown> | null;
  mcpServerState?: Readonly<Record<string, PersistedMcpServerState>>;
}): Record<string, unknown>;

export declare function projectPublicExtensionMetadata(
  rawEntry: unknown,
  options?: {
    packId?: string | null;
    requirePackIdPattern?: boolean;
    validatedDomainMode?: DomainModeConfig | PublicDomainModeConfig | null;
    strictDomainMode?: boolean;
    validatedSkills?: readonly DomainPackSkillIndexEntry[] | null;
    validatedQuickTasks?: readonly DomainQuickTaskDef[] | null;
    mcpServers?: readonly ProjectedRuntimeMcpServer[] | null;
    validatedReportPresets?: readonly DomainReportPresetDef[] | null;
    validatedStageActions?: readonly DomainStageActionDef[] | null;
    validatedStageViews?: readonly StageViewDef[] | null;
    validatedWorkflowHooks?: Record<string, unknown> | null;
    ledgerRoutesObjectsOnly?: boolean;
    includeEmptyBaseFields?: boolean;
    includeDatasetSlots?: boolean;
  },
): PublicExtensionMetadata | null;
