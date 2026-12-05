export type DynamicSkillMountPhase =
  | 'idle'
  | 'deciding'
  | 'mounted'
  | 'none'
  | 'skipped'
  | 'fail_open';

export type DynamicSkillRouteKind =
  | 'none'
  | 'explicit_slash'
  | 'local_skip'
  | 'quick_task_narrow'
  | 'two_stage';

export type DynamicSkillDriver =
  | 'local'
  | 'decisions'
  | 'systemone'
  | 'llm'
  | 'fallback';

export type DynamicSkillBuiltinPreset = 'standard' | 'ptc' | 'minimal' | 'cordis';

export interface MountedSkillSummary {
  readonly id: string;
  readonly subdomain: string;
  readonly packId: string;
  readonly summary: string;
  readonly group?: string;
  readonly titleZh?: string;
}

export interface DynamicSkillMountResult {
  readonly ok: true;
  readonly phase: DynamicSkillMountPhase;
  readonly routeKind: DynamicSkillRouteKind;
  readonly agentPreset: string;
  readonly mountedSkills: readonly MountedSkillSummary[];
  readonly deliverables?: readonly string[];
  readonly stopConditions?: readonly string[];
  readonly decisionDurationMs: number;
  readonly reasonCode: string;
  readonly driver: DynamicSkillDriver;
  readonly injectionToken?: string;
  readonly quickTaskId?: string;
}

export interface DynamicSkillAuditEntry {
  readonly timestamp: string;
  readonly agentPreset: string;
  readonly routeKind: DynamicSkillRouteKind;
  readonly driver: DynamicSkillDriver;
  readonly durationMs: number;
  readonly mountedSkillIds: readonly string[];
  readonly phase: DynamicSkillMountPhase;
  readonly reasonCode: string;
}

export interface Stage1CandidateSkill {
  readonly name: string;
  readonly group?: string | null;
  readonly groupLabel?: string | null;
  readonly routeSummary?: string;
  readonly description?: string;
}

export interface Stage1RecalledCandidate {
  readonly name: string;
  readonly score: number;
}

export interface QuickTaskConditionalCandidate {
  readonly skill: string;
  readonly when: string;
  readonly groupLabel?: string | null;
  readonly description?: string;
}

export declare const DYNAMIC_SKILL_MOUNT_PHASES: readonly DynamicSkillMountPhase[];
export declare const DYNAMIC_SKILL_ROUTE_KINDS: readonly DynamicSkillRouteKind[];
export declare const DYNAMIC_SKILL_DRIVERS: readonly DynamicSkillDriver[];
export declare const DYNAMIC_SKILL_BUILTIN_PRESETS: readonly DynamicSkillBuiltinPreset[];
export declare const DYNAMIC_SKILL_MOUNT_PATH: '/api/domain-skills/mount';
export declare const DYNAMIC_SKILL_AUDIT_PATH: '/api/domain-skills/audit';
export declare const DYNAMIC_SKILL_MAX_MOUNTED: 3;
export declare const DYNAMIC_SKILL_STAGE1_BATCH_SIZE: 120;
export declare const DYNAMIC_SKILL_STAGE1_TOP_K: 5;
export declare const DYNAMIC_SKILL_STAGE1_TIMEOUT_MS: 2500;
export declare const DYNAMIC_SKILL_STAGE2_TIMEOUT_MS: 2000;
export declare const DYNAMIC_SKILL_TOTAL_TIMEOUT_MS: 4500;
export declare const DYNAMIC_SKILL_QUICK_TASK_TIMEOUT_MS: 2500;
export declare const DYNAMIC_SKILL_MAX_ROUTE_SUMMARY_CHARS: 240;
export declare const DYNAMIC_SKILL_STAGE1_MAX_INPUT_BYTES: number;
export declare const DYNAMIC_SKILL_STAGE2_MAX_INPUT_BYTES: number;
export declare const DYNAMIC_SKILL_QUICK_TASK_MAX_INPUT_BYTES: number;

export declare function isValidDynamicSkillMountPhase(value: unknown): value is DynamicSkillMountPhase;
export declare function isValidDynamicSkillRouteKind(value: unknown): value is DynamicSkillRouteKind;
export declare function isValidDynamicSkillDriver(value: unknown): value is DynamicSkillDriver;
export declare function isBuiltinGeneralPreset(presetId: unknown): boolean;
export declare function extractExplicitSlashSkillNames(prompt: unknown): string[];
export declare function isGreetingOrUltraShortAck(prompt: unknown): boolean;
export declare function formatStage1SkillLine(skill: Stage1CandidateSkill): string;
export declare function partitionSkillCatalogIntoBatches<T>(skills: readonly T[], batchSize?: number): T[][];

export declare function buildStage1DecisionsRequest(params: {
  model: string;
  prompt: string;
  batch: readonly Stage1CandidateSkill[];
  batchIndex?: number;
  batchCount?: number;
  maxInputBytes?: number;
}): Record<string, unknown>;

export declare function buildStage1SystemOneRequest(params: {
  model: string;
  prompt: string;
  batch: readonly Stage1CandidateSkill[];
  batchIndex?: number;
  batchCount?: number;
  maxInputBytes?: number;
}): Record<string, unknown>;

export declare function buildStage1LlmPrompt(params: {
  prompt: string;
  batch: readonly Stage1CandidateSkill[];
  batchIndex?: number;
  batchCount?: number;
  maxInputBytes?: number;
}): { system: string; userPrompt: string };

export declare function parseStage1DecisionResponse(
  payload: unknown,
  allowedNames: ReadonlySet<string> | readonly string[],
  options?: { predicateThreshold?: number },
): { ok: true; value: { candidates: Stage1RecalledCandidate[] } } | { ok: false; reason_code: string };

export declare function parseStage1LlmResponse(
  parsedObj: unknown,
  allowedNames: ReadonlySet<string> | readonly string[],
): { ok: true; value: { candidates: Stage1RecalledCandidate[] } } | { ok: false; reason_code: string };

export declare function aggregateStage1Candidates(
  batchCandidateLists: readonly (readonly Stage1RecalledCandidate[])[],
  topK?: number,
): Stage1RecalledCandidate[];

export declare function buildStage2DecisionsRequest(params: {
  model: string;
  prompt: string;
  candidates: readonly Stage1CandidateSkill[];
  maxInputBytes?: number;
}): Record<string, unknown>;

export declare function buildStage2SystemOneRequest(params: {
  model: string;
  prompt: string;
  candidates: readonly Stage1CandidateSkill[];
  maxInputBytes?: number;
}): Record<string, unknown>;

export declare function buildStage2LlmPrompt(params: {
  prompt: string;
  candidates: readonly Stage1CandidateSkill[];
  maxInputBytes?: number;
}): { system: string; userPrompt: string };

export declare function parseStage2DecisionResponse(
  payload: unknown,
  allowedNames: ReadonlySet<string> | readonly string[],
  options?: { mountThreshold?: number },
):
  | { ok: true; value: { shouldMount: boolean; skills: string[]; hadUnrecognizedSelection: boolean } }
  | { ok: false; reason_code: string };

export declare function parseStage2LlmResponse(
  parsedObj: unknown,
  allowedNames: ReadonlySet<string> | readonly string[],
):
  | { ok: true; value: { shouldMount: boolean; skills: string[]; hadUnrecognizedSelection: boolean } }
  | { ok: false; reason_code: string };

export declare function buildQuickTaskDecisionsRequest(params: {
  model: string;
  prompt: string;
  quickTask: { id: string; title?: string; entrySkill?: string };
  conditionalSkills: readonly QuickTaskConditionalCandidate[];
  maxInputBytes?: number;
}): Record<string, unknown>;

export declare function buildQuickTaskSystemOneRequest(params: {
  model: string;
  prompt: string;
  quickTask: { id: string; title?: string; entrySkill?: string };
  conditionalSkills: readonly QuickTaskConditionalCandidate[];
  maxInputBytes?: number;
}): Record<string, unknown>;

export declare function buildQuickTaskLlmPrompt(params: {
  prompt: string;
  quickTask: { id: string; title?: string; entrySkill?: string };
  conditionalSkills: readonly QuickTaskConditionalCandidate[];
  maxAdditional?: number;
  maxInputBytes?: number;
}): { system: string; userPrompt: string };

export declare function parseQuickTaskConditionalResponse(
  payload: unknown,
  conditionalSkills: readonly QuickTaskConditionalCandidate[],
  maxAdditional?: number,
  options?: { threshold?: number },
): { ok: true; value: { skills: string[] } } | { ok: false; reason_code: string };

export declare function parseQuickTaskLlmResponse(
  parsedObj: unknown,
  conditionalSkills: readonly QuickTaskConditionalCandidate[],
  maxAdditional?: number,
): { ok: true; value: { skills: string[] } } | { ok: false; reason_code: string };

export declare function renderDynamicSkillContent(skill: {
  name: string;
  provider?: string;
  resourceBase?:
    | { kind: 'directory'; path: string }
    | { kind: 'url'; url: string }
    | { kind: 'opaque'; description: string };
  content: string;
}): string;

export declare function renderQuickTaskGuidance(params: {
  quickTaskId: string;
  title?: string;
  deliverables?: readonly string[];
  stopConditions?: readonly string[];
}): string;

export declare function sanitizeDynamicSkillAuditEntry(raw?: Record<string, unknown>): DynamicSkillAuditEntry;
