import type { DecisionBrief } from './phytory-chief-contract.mjs';

export type PeriodicLoopStatus = 'draft' | 'active' | 'paused';
export type PeriodicLoopTriggerType = 'event' | 'schedule' | 'manual';
export type PeriodicLoopCheckpointPolicy = 'push-right-brief' | 'on-anomaly-only' | 'always-brief';

export interface PeriodicLoopSpec {
  id: string;
  slug: string;
  title: string;
  trigger_type: PeriodicLoopTriggerType;
  event_source?: string;
  schedule_expr?: string;
  interval_minutes?: number;
  debounce_ms: number;
  max_runs_per_hour: number;
  checkpoint_policy: PeriodicLoopCheckpointPolicy;
  status: PeriodicLoopStatus;
  read_only: true;
  check_kind: string;
  pre_steps: string[];
  target_skills?: string[];
  linked_factory_id?: string;
  source_pack_id?: string;
  extensions?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

export interface LoopMissedScheduleDigest {
  loopId: string;
  slug: string;
  missedCount: number;
  singleDigest: true;
  autoCatchUpCount: 0;
  sinceAt: string;
  detectedAt: string;
  summary: string;
}

export interface LoopActivationBoundarySummary {
  loopId: string;
  slug: string;
  title: string;
  triggerSummary: string;
  permissionScope: string;
  frequencyCap: string;
  circuitBreakerPolicy: string;
  lockPath: string;
  items: string[];
}

export interface PeriodicLoopCardState {
  id: string;
  slug: string;
  nodeId: string;
  workspaceId: string;
  relativePath: string;
  spec: PeriodicLoopSpec;
  body: string;
  lastRunAt: string | null;
  lastRunStatus: 'idle' | 'running' | 'completed' | 'failed' | 'blocked';
  consecutiveFailures: number;
  circuitBreakerOpen: boolean;
  lockHeld: boolean;
  lockPath: string;
  missedDigest: LoopMissedScheduleDigest | null;
  latestBrief: DecisionBrief | null;
  briefs: DecisionBrief[];
  updatedAt: string;
}

export interface DomainPackLoopTemplate {
  id: string;
  title: string;
  description?: string;
  trigger_type?: PeriodicLoopTriggerType;
  event_source?: string;
  schedule_expr?: string;
  interval_minutes?: number;
  checkpoint_policy?: PeriodicLoopCheckpointPolicy;
  pre_steps?: string[];
  target_skills?: string[];
  extensions?: Record<string, unknown>;
  [key: string]: unknown;
}

export const PHYTORY_LOOPS_API_BASE: '/thoughtdag/api/phytory-loops';
export const LOOP_ARTIFACTS_DIR: '.phytory/artifacts/loops';
export const LOOP_CONTEXT_WIKI_PATH: '.phytory/wiki/loop-context.md';
export const LOOP_LOCKS_DIR: '.phytory/runtime/locks';
export const LOOP_NODE_PREFIX: 'periodic-loop:';
export const LOOP_STATUSES: readonly PeriodicLoopStatus[];
export const LOOP_TRIGGER_TYPES: readonly PeriodicLoopTriggerType[];
export const LOOP_CHECKPOINT_POLICIES: readonly PeriodicLoopCheckpointPolicy[];
export const DEFAULT_EVENT_DEBOUNCE_MS: 1500;
export const DEFAULT_MAX_RUNS_PER_HOUR: 6;
export const DEFAULT_SCHEDULE_INTERVAL_MINUTES: 60;

export function phytoryLoopsBasePath(mountPrefix?: string): string;
export function periodicLoopNodeId(workspaceId: string, slug: string): string;
export function isPeriodicLoopNodeId(nodeId: string): boolean;
export function loopLockFileName(loopId: string): string;
export function loopLockRelativePath(loopId: string): string;

export function detectWriteOrBatchIntent(input?: Record<string, unknown>): {
  requiresFactoryPromotion: boolean;
  reasons: string[];
  targetSkill: 'software-factory' | null;
  guidance: string | null;
};

export function assertLoopReadonlyBoundary(input?: Record<string, unknown>): {
  allowed: boolean;
  code: 'READONLY_ALLOWED' | 'WRITE_OR_BATCH_REQUIRES_FACTORY' | 'USER_ONLY_SKILL_FORBIDDEN';
  message: string;
  reasons?: string[];
  blockedSkill?: string;
  routeSuggestion: { targetSkill: string; reason: string } | null;
};

export function normalizeLoopSpec(
  input?: Record<string, unknown>,
  options?: { forceDraft?: boolean },
): PeriodicLoopSpec;

export function validateLoopFrontmatter(fm: unknown): { ok: true } | { ok: false; error: string };
export function buildActivationBoundarySummary(loop: PeriodicLoopSpec): LoopActivationBoundarySummary;
export function computeMissedScheduleDigest(
  loop: Partial<PeriodicLoopSpec> & { id: string; title: string; slug?: string; lastRunAt?: string | null },
  options?: { nowMs?: number; appClosedAtMs?: number | null },
): LoopMissedScheduleDigest | null;

export function validateDomainPackLoopTemplate(
  template: unknown,
  packId: string,
): { ok: true } | { ok: false; code: string; error: string };

export function instantiateDomainPackLoopTemplate(
  template: DomainPackLoopTemplate,
  packId: string,
  overrides?: Record<string, unknown>,
): PeriodicLoopSpec;
