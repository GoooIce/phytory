export type DomainModeBasePreset = 'standard' | 'ptc';
export type DomainModeSkillMounting = 'dynamic' | 'static';
export type DomainQuickTaskInputMode = 'topic' | 'data';
export type DomainMcpTransport = 'stdio' | 'streamable-http';
export type DomainMcpStdioRuntime = 'node' | 'python';
export type DomainMcpEndpointScope = 'local_stdio' | 'loopback_http' | 'remote_https';

export interface DomainPackOptionalCredentialDef {
  readonly envVar: string;
  readonly label: string;
  readonly description?: string;
  readonly required: false;
}

export interface DomainPackMcpDeclaredTool {
  readonly name: string;
  readonly readOnly: boolean;
  readonly summary?: string;
}

export interface DomainPackMcpServerDef {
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
  readonly optionalCredentials?: readonly DomainPackOptionalCredentialDef[];
  readonly toolCallTimeoutMs?: number;
  readonly maxInstructionBytes?: number;
}

export interface DomainPackMcpBudgetWarning {
  readonly code: 'mcp_tool_budget_exceeded';
  readonly totalDeclaredTools: number;
  readonly budget: number;
  readonly message: string;
}

export interface DomainModeConfig {
  readonly presetId: string;
  readonly name: string;
  readonly description: string;
  readonly order?: number;
  readonly basePreset: DomainModeBasePreset;
  readonly skillMounting: DomainModeSkillMounting;
  readonly environmentNote?: string;
}

export interface DomainPackSkillIndexEntry {
  readonly name: string;
  readonly path: string;
  readonly role: 'research-action';
  readonly description: string;
  readonly invocationPolicy: 'user-only' | 'composable';
  readonly disableModelInvocation: boolean;
  readonly group?: string;
  readonly groupLabel?: string;
  readonly routeSummary?: string;
  readonly titleZh?: string;
  readonly requiredDatasetSlots?: readonly string[];
  readonly requiresWorkspaceSignals?: readonly string[];
  readonly keywords?: readonly string[];
  readonly order?: number;
  readonly insertAfter?: string;
}

export interface DomainPackSkillsIndexFile {
  readonly schemaVersion: 1;
  readonly skills: readonly DomainPackSkillIndexEntry[];
}

export interface DomainQuickTaskConditionalSkill {
  readonly skill: string;
  readonly when: string;
}

export interface DomainQuickTaskDef {
  readonly id: string;
  readonly group: string;
  readonly groupLabel: string;
  readonly title: string;
  readonly displayPrompt: string;
  readonly inputMode: DomainQuickTaskInputMode;
  readonly description?: string;
  readonly entrySkill?: string;
  readonly conditionalSkills?: readonly DomainQuickTaskConditionalSkill[];
  readonly dataRequirements?: readonly string[];
  readonly deliverables?: readonly string[];
  readonly stopConditions?: readonly string[];
  readonly redactionGate?: boolean;
}

export interface DomainPackQuickTasksIndexFile {
  readonly schemaVersion: 1;
  readonly quickTasks: readonly DomainQuickTaskDef[];
}

export interface DomainSubdomainSummary {
  readonly group: string;
  readonly groupLabel: string;
  readonly skillCount: number;
}

export interface DomainModeStaticCapabilities {
  readonly subdomainCount: number;
  readonly dynamicSkillCount: number;
  readonly totalSkillCount: number;
  readonly quickTaskCount: number;
  readonly readOnlyToolCount: number;
  readonly subdomains: readonly DomainSubdomainSummary[];
}

export interface SkillDatasetReadiness {
  readonly datasetReady: boolean;
  readonly missingDatasetSlots: readonly string[];
  readonly guidanceRoute: 'settings' | null;
}

export declare const DOMAIN_MODE_SCHEMA_VERSION: 1;
export declare const DOMAIN_MODE_PRESET_ID_RE: RegExp;
export declare const DOMAIN_SKILL_NAME_RE: RegExp;
export declare const DOMAIN_QUICK_TASK_ID_RE: RegExp;
export declare const DOMAIN_SUBDOMAIN_GROUP_RE: RegExp;
export declare const DOMAIN_MODE_BASE_PRESETS: readonly DomainModeBasePreset[];
export declare const DOMAIN_MODE_SKILL_MOUNTING: readonly DomainModeSkillMounting[];
export declare const DOMAIN_QUICK_TASK_INPUT_MODES: readonly DomainQuickTaskInputMode[];
export declare const DOMAIN_MODE_MAX_ENVIRONMENT_NOTE_CHARS: 2000;
export declare const DOMAIN_SKILL_MAX_ROUTE_SUMMARY_CHARS: 240;
export declare const DOMAIN_SKILL_MAX_DESCRIPTION_CHARS: 4000;
export declare const DOMAIN_QUICK_TASK_MAX_GROUP_LABEL_CHARS: 80;
export declare const DOMAIN_QUICK_TASK_MAX_TITLE_CHARS: 120;
export declare const DOMAIN_QUICK_TASK_MAX_DESCRIPTION_CHARS: 300;
export declare const DOMAIN_QUICK_TASK_MAX_DISPLAY_PROMPT_CHARS: 4000;
export declare const DOMAIN_QUICK_TASK_MAX_WHEN_CHARS: 300;
export declare const DOMAIN_MCP_TOOL_MAX_SUMMARY_CHARS: 240;
export declare const DOMAIN_INDEX_MAX_BYTES: number;
export declare const DOMAIN_MCP_SERVER_NAME_RE: RegExp;
export declare const DOMAIN_MCP_TOOL_NAME_RE: RegExp;
export declare const DOMAIN_MCP_PUBLIC_NAME_MAX_CHARS: 64;
export declare const DOMAIN_MCP_TRANSPORTS: readonly DomainMcpTransport[];
export declare const DOMAIN_MCP_STDIO_RUNTIMES: readonly DomainMcpStdioRuntime[];
export declare const DOMAIN_MCP_ENDPOINT_SCOPES: readonly DomainMcpEndpointScope[];
export declare const DOMAIN_MCP_TOOL_BUDGET_WARNING_THRESHOLD: 15;
export declare const DOMAIN_OPTIONAL_CREDENTIAL_ENV_RE: RegExp;
export declare const DOMAIN_MCP_PROVENANCE_TAG: 'external/not_evidence';
export declare const DOMAIN_PACK_PYTHON_ENTRY_BOOTSTRAP: string;

export declare function formatMcpPublicToolName(serverName: string, toolName: string): string;
export declare function isForbiddenOptionalCredentialEnvVar(rawEnvVar: string): boolean;
export declare function buildDomainPackCredentialRef(packId: string, envVar: string): string;
export declare function classifyMcpHttpUrl(
  rawUrl: unknown,
  label?: string,
):
  | {
      ok: true;
      url: string;
      endpointScope: 'loopback_http' | 'remote_https';
      requiresRemoteAuthorization: boolean;
    }
  | { ok: false; error: string };
export declare function validateDomainPackOptionalCredentials(
  rawCreds: unknown,
  label?: string,
):
  | { ok: true; optionalCredentials: DomainPackOptionalCredentialDef[] }
  | { ok: false; error: string };
export declare function validateDomainPackMcpServerEntry(
  raw: unknown,
):
  | { ok: true; server: DomainPackMcpServerDef }
  | { ok: false; error: string };
export declare function validateDomainPackMcpServers(
  rawServers: unknown,
):
  | {
      ok: true;
      mcpServers: DomainPackMcpServerDef[];
      totalDeclaredTools: number;
      readOnlyToolCount: number;
      warnings: DomainPackMcpBudgetWarning[];
    }
  | { ok: false; error: string };

export declare function getReservedSkillNameReason(rawName: string): string | null;

export declare function validateDomainModeConfig(raw: unknown):
  | { ok: true; domainMode: DomainModeConfig }
  | { ok: false; error: string };

export declare function validateDomainPackSkillEntry(
  raw: unknown,
  options?: { declaredDatasetSlots?: readonly string[] | null },
):
  | { ok: true; skill: DomainPackSkillIndexEntry }
  | { ok: false; error: string };

export declare function validateDomainPackSkillsIndex(
  rawIndex: unknown,
  options?: { declaredDatasetSlots?: readonly string[] | null },
):
  | { ok: true; schemaVersion: number; skills: DomainPackSkillIndexEntry[] }
  | { ok: false; error: string };

export declare function validateSkillFrontmatterObject(
  frontmatter: unknown,
  label?: string,
):
  | {
      ok: true;
      name: string;
      description: string;
      disableModelInvocation: boolean;
      invocationPolicy: 'user-only' | 'composable';
    }
  | {
      ok: false;
      errorCode: 'invalid_frontmatter' | 'invalid_skill_name';
      error: string;
    };

export declare function validateSkillFrontmatterConsistency(
  declaredSkill: unknown,
  rawSkillMarkdown: string,
):
  | { ok: true; skill: DomainPackSkillIndexEntry; body: string }
  | { ok: false; error: string };

export declare function validateDomainPackQuickTasksIndex(
  rawIndex: unknown,
  options?: {
    declaredSkillNames?: readonly string[];
    declaredDatasetSlots?: readonly string[] | null;
  },
):
  | { ok: true; schemaVersion: number; quickTasks: DomainQuickTaskDef[] }
  | { ok: false; error: string };

export declare function countStaticReadOnlyMcpTools(mcpServers: unknown): number;

export declare function computeDomainModeStaticCapabilities(input?: {
  skillMounting?: DomainModeSkillMounting;
  skills?: ReadonlyArray<{ group?: string; groupLabel?: string }>;
  quickTasks?: ReadonlyArray<{ group?: string; groupLabel?: string }>;
  mcpServers?: ReadonlyArray<{ declaredTools?: ReadonlyArray<{ readOnly?: boolean }> }>;
}): DomainModeStaticCapabilities;

export declare function evaluateSkillDatasetReadiness(
  skill: { requiredDatasetSlots?: readonly string[] } | null | undefined,
  validatedBindings?: Record<string, { path?: string; schemaVersion?: string | null; required?: boolean }> | null,
): SkillDatasetReadiness;
