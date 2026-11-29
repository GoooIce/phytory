import type { DecisionBrief } from './phytory-chief-contract.mjs';
import type { WizardDefinitionInput, WizardExternalExecutorKind } from './phytory-wizard-contract.mjs';

export type FactoryLifecycleStatus = 'draft' | 'validated' | 'active' | 'paused';
export type FactoryActivationStage = 'draft' | 'readonly_or_draft_branch' | 'gated_write_brake3';
export type FactoryExecutorKind = 'local' | WizardExternalExecutorKind;
export type FactorySensitiveWriteTarget = 'base_branch' | 'raw_data' | 'external_submission';
export type FactoryWriteTarget = 'readonly' | 'draft_branch' | FactorySensitiveWriteTarget;

export interface FactoryLocalSlots {
  tracker: string;
  repository: string;
  runner: string;
  observability: string;
}

export interface FactoryFiveQuestions {
  trigger_source: string;
  read_write_boundary: string;
  downstream_outputs: string;
  human_reentry_point: string;
  idempotency_key: string;
}

export interface FactoryEntrySourceSpec {
  id: string;
  kind: string;
  source: string;
  dedup_key: string;
  duplicate_prevention: string;
}

export interface FactoryThreeBrakesSpec {
  brake1: {
    enabled: boolean;
    profile: 'code' | 'research';
    checks: string[];
  };
  brake2: {
    enabled: boolean;
    dual_axis_review: boolean;
  };
  brake3: {
    enabled: boolean;
    human_reentry_brief: boolean;
  };
}

export interface FactoryExternalExecutorBinding {
  kind: WizardExternalExecutorKind;
  declarative_only: true;
  idempotency_key: string;
  entrypoint?: string;
  exported_template_path?: string;
}

export interface FactoryBlueprintSpec {
  id: string;
  slug: string;
  title: string;
  status: FactoryLifecycleStatus;
  activation_stage: FactoryActivationStage;
  executor_kind: FactoryExecutorKind;
  local_slots: FactoryLocalSlots;
  external_executors: FactoryExternalExecutorBinding[];
  five_questions: FactoryFiveQuestions;
  entry_sources: FactoryEntrySourceSpec[];
  three_brakes: FactoryThreeBrakesSpec;
  retry_limit: number;
  target_skills?: string[];
  linked_loop_id?: string;
  source_pack_id?: string;
  extensions?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  [extraKey: string]: unknown;
}

export interface FactoryFiveQuestionsGateResult {
  passed: boolean;
  canMarkValidated: boolean;
  canActivate: boolean;
  missingQuestions: string[];
  missingEntryDedup: string[];
  missingBrakes: string[];
  retryLimitViolation: boolean;
  userOnlyViolations: string[];
  reasons: string[];
}

export interface FactoryStartSlowTransitionResult {
  allowed: boolean;
  code: string;
  nextStage?: FactoryActivationStage;
  nextStatus?: FactoryLifecycleStatus;
  message: string;
  gate?: FactoryFiveQuestionsGateResult;
}

export interface FactoryRunWriteGateResult {
  allowed: boolean;
  code: string;
  mustPauseAtBrake3: boolean;
  directWritePermitted: boolean;
  message: string;
}

export interface FactoryActivationBoundarySummary {
  factoryId: string;
  slug: string;
  title: string;
  targetStage: FactoryActivationStage;
  stageLabel: string;
  lockPath: string;
  items: string[];
}

export interface FactoryPipelineGraphNode {
  id: 'trigger' | 'stateless_run' | 'brake1' | 'brake2' | 'brake3';
  label: string;
  detail: string;
  status: string;
}

export interface FactoryPipelineGraph {
  isolatedFromWorkItemDag: true;
  nodes: FactoryPipelineGraphNode[];
  edges: Array<{ from: string; to: string; label: string }>;
}

export interface FactoryRunRecord {
  runId: string;
  factoryId: string;
  stage: FactoryActivationStage;
  writeTarget: FactoryWriteTarget;
  entrySourceId: string | null;
  dedupKey: string | null;
  sandboxDir: string;
  status: 'running' | 'completed' | 'awaiting_brake3' | 'approved' | 'rejected' | 'failed' | 'deduplicated';
  brakes: {
    brake1: { status: string; summary: string };
    brake2: { status: string; summary: string; standards?: string; spec?: string };
    brake3: { status: string; summary: string; decision?: 'approve' | 'reject' | null; decidedAt?: string | null };
  };
  brief: DecisionBrief | null;
  error?: string | null;
  startedAt: string;
  finishedAt?: string | null;
}

export interface FactoryBlueprintCardState {
  id: string;
  slug: string;
  nodeId: string;
  workspaceId: string;
  relativePath: string;
  spec: FactoryBlueprintSpec;
  body: string;
  gate: FactoryFiveQuestionsGateResult;
  pipelineGraph: FactoryPipelineGraph;
  completedReadonlyRuns: number;
  consecutiveFailures: number;
  circuitBreakerOpen: boolean;
  lockHeld: boolean;
  lockPath: string;
  pendingBrake3Run: FactoryRunRecord | null;
  latestRun: FactoryRunRecord | null;
  runs: FactoryRunRecord[];
  exportedTemplates: Array<{
    executorKind: WizardExternalExecutorKind;
    filename: string;
    relativePath: string;
    exportedAt: string;
  }>;
  updatedAt: string;
}

export interface DomainPackFactoryTemplate {
  id: string;
  title: string;
  executor_kind?: FactoryExecutorKind;
  five_questions?: Partial<FactoryFiveQuestions>;
  entry_sources?: Array<Partial<FactoryEntrySourceSpec>>;
  three_brakes?: Partial<FactoryThreeBrakesSpec>;
  retry_limit?: number;
  target_skills?: string[];
  extensions?: Record<string, unknown>;
  packConfig?: Record<string, unknown>;
  [extraKey: string]: unknown;
}

export interface ExportedExternalExecutorTemplate {
  executorKind: WizardExternalExecutorKind;
  declarativeOnly: true;
  hostActsAsClusterScheduler: false;
  filename: string;
  language: string;
  content: string;
  idempotencyKey: string;
  wizardPreset: WizardDefinitionInput;
}

export declare const PHYTORY_FACTORY_API_BASE: string;
export declare const FACTORY_ARTIFACTS_DIR: string;
export declare const FACTORY_LOCKS_DIR: string;
export declare const FACTORY_RUNS_DIR: string;
export declare const FACTORY_NODE_PREFIX: string;
export declare const DEFAULT_FACTORY_MAX_RETRY_ROUNDS: number;
export declare const FACTORY_LIFECYCLE_STATUSES: readonly FactoryLifecycleStatus[];
export declare const FACTORY_ACTIVATION_STAGES: readonly FactoryActivationStage[];
export declare const FACTORY_EXTERNAL_EXECUTORS: readonly WizardExternalExecutorKind[];
export declare const FACTORY_EXECUTOR_KINDS: readonly FactoryExecutorKind[];
export declare const FACTORY_SENSITIVE_WRITE_TARGETS: readonly FactorySensitiveWriteTarget[];
export declare const FACTORY_SAFE_STAGE1_TARGETS: readonly ('readonly' | 'draft_branch')[];
export declare const FACTORY_FIVE_QUESTION_KEYS: readonly (keyof FactoryFiveQuestions)[];
export declare const FACTORY_FIVE_QUESTION_LABELS: Readonly<Record<keyof FactoryFiveQuestions, string>>;

export declare function phytoryFactoryBasePath(mountPrefix?: string): string;
export declare function factoryBlueprintNodeId(workspaceId: string, slug: string): string;
export declare function isFactoryBlueprintNodeId(nodeId: unknown): boolean;
export declare function factoryLockFileName(factoryId: string): string;
export declare function factoryLockRelativePath(factoryId: string): string;
export declare function buildDefaultLocalFactorySlots(overrides?: Partial<FactoryLocalSlots>): FactoryLocalSlots;
export declare function normalizeFactoryBlueprint(
  input?: Record<string, unknown>,
  options?: { forceDraft?: boolean },
): FactoryBlueprintSpec;
export declare function validateFactoryFrontmatter(fm: unknown): { ok: boolean; error?: string };
export declare function evaluateFactoryFiveQuestionsGate(blueprint?: Record<string, unknown>): FactoryFiveQuestionsGateResult;
export declare function evaluateStartSlowTransition(
  blueprint: Record<string, unknown>,
  targetStage: FactoryActivationStage,
  options?: {
    boundaryConfirmed?: boolean;
    humanConfirmed?: boolean;
    completedReadonlyRuns?: number;
    emergencyStopped?: boolean;
  },
): FactoryStartSlowTransitionResult;
export declare function evaluateFactoryRunWriteGate(
  blueprint: Record<string, unknown>,
  options?: { writeTarget?: FactoryWriteTarget; skipBrakes?: boolean },
): FactoryRunWriteGateResult;
export declare function buildFactoryActivationBoundarySummary(
  blueprint: Record<string, unknown>,
  targetStage?: FactoryActivationStage,
): FactoryActivationBoundarySummary;
export declare function buildFactoryPipelineGraph(
  blueprint: Record<string, unknown>,
  runtimeSummary?: { latestRun?: FactoryRunRecord | null },
): FactoryPipelineGraph;
export declare function renderExternalExecutorTemplate(
  executorKind: WizardExternalExecutorKind,
  blueprint?: Record<string, unknown>,
): ExportedExternalExecutorTemplate;
export declare function validateDomainPackFactoryTemplate(
  template: unknown,
  packId: string,
): { ok: boolean; code?: string; error?: string; blockedSkill?: string };
export declare function instantiateDomainPackFactoryTemplate(
  template: DomainPackFactoryTemplate,
  packId: string,
  overrides?: Record<string, unknown>,
): FactoryBlueprintSpec;
