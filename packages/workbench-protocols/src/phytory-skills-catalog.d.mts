export type SkillRole = 'methodology' | 'research-action';
export type SkillInvocationPolicy = 'user-only' | 'composable';
export type WorkspaceSignal = 'typescript' | 'git';
export type SkillCategory =
  | 'router'
  | 'planning'
  | 'execution'
  | 'diagnosis'
  | 'architecture'
  | 'collaboration'
  | 'automation'
  | 'research-action';

export interface SkillConfusableNote {
  readonly withSkill: string;
  readonly distinction: string;
}

export interface PhytorySkillMetadata {
  readonly name: string;
  readonly role: SkillRole;
  readonly invocationPolicy: SkillInvocationPolicy;
  readonly category: SkillCategory;
  readonly titleZh: string;
  readonly description: string;
  readonly order: number;
  readonly requiresInitializedWorkspace?: boolean;
  readonly requiresWorkspaceSignals?: readonly string[];
  readonly requiredDatasetSlots?: readonly string[];
  readonly datasetReady?: boolean;
  readonly disabled?: boolean;
  readonly missingDatasetSlots?: readonly string[];
  readonly guidanceRoute?: string;
  readonly workItemTargetKind?: 'triage' | 'effort' | 'decision' | 'spec' | 'slice' | 'diagnostic' | null;
  readonly absorbedInto?: string;
  readonly hiddenFromMenu?: boolean;
  readonly domainPackId?: string;
  readonly presetId?: string;
  readonly skillMounting?: 'dynamic' | 'static' | string;
  readonly group?: string;
  readonly groupLabel?: string;
  readonly routeSummary?: string;
  readonly insertAfter?: string;
  readonly keywords?: readonly string[];
  readonly confusables?: readonly SkillConfusableNote[];
  readonly modelInvocable?: boolean;
}

export declare const EXCLUDED_UPSTREAM_MISC_SKILLS: readonly string[];
export declare const RETIRED_SKILL_NAMES: readonly string[];
export declare const SKILL_ROLES: readonly SkillRole[];
export declare const SKILL_INVOCATION_POLICIES: readonly SkillInvocationPolicy[];
export declare const WORKSPACE_SIGNALS: readonly WorkspaceSignal[];
export declare const PHYTORY_METHODOLOGY_SKILLS: readonly PhytorySkillMetadata[];
export declare const PHYTORY_RESEARCH_ACTION_SKILLS: readonly PhytorySkillMetadata[];
export declare const PHYTORY_SKILLS_CATALOG: readonly PhytorySkillMetadata[];
export declare const BASE_PHYTORY_SLASH_COMMANDS: readonly string[];
export declare const METHODOLOGY_TRUTH_SKILL_NAMES: readonly string[];

export declare function getPhytorySkillMetadata(rawName: string): PhytorySkillMetadata | undefined;

export declare function filterVisibleCatalogSkills<T extends {
  name: string;
  hiddenFromMenu?: boolean;
  requiresWorkspaceSignals?: readonly string[];
}>(
  skills: readonly T[],
  options?: { workspaceSignals?: readonly string[]; includeHidden?: boolean },
): T[];

export declare function buildEffectiveSkillsCatalog(options?: {
  workspaceSignals?: readonly string[];
  domainSkills?: ReadonlyArray<Partial<PhytorySkillMetadata> & { name: string }>;
  includeHidden?: boolean;
}): PhytorySkillMetadata[];

export declare class SkillInvocationGuardError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;
  constructor(code: string, message: string, details?: Record<string, unknown>);
}

export interface SkillInvocationCheckResult {
  allowed: boolean;
  code?: string;
  message?: string;
  skill?: PhytorySkillMetadata | null;
}

export declare function assertSkillInvocationAllowed(input: {
  targetSkill: string;
  callerSkill?: string | null;
  invokedBy?: 'user' | 'skill' | 'subagent' | 'model';
  catalog?: readonly PhytorySkillMetadata[];
}): SkillInvocationCheckResult;

export declare function guardSkillInvocation(input: {
  targetSkill: string;
  callerSkill?: string | null;
  invokedBy?: 'user' | 'skill' | 'subagent' | 'model';
  catalog?: readonly PhytorySkillMetadata[];
}): SkillInvocationCheckResult;
