export type DomainModeBasePreset = 'standard' | 'ptc';
export type DomainModeSkillMounting = 'dynamic' | 'static';
export type DomainQuickTaskInputMode = 'topic' | 'data';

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
export declare const DOMAIN_QUICK_TASK_MAX_DISPLAY_PROMPT_CHARS: 4000;
export declare const DOMAIN_QUICK_TASK_MAX_WHEN_CHARS: 300;
export declare const DOMAIN_INDEX_MAX_BYTES: number;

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
