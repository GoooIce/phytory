import type { DecisionBrief, DecisionBriefPointer } from './phytory-chief-contract.mjs';

export type BackgroundJobKind = 'periodic-loop' | 'factory-run';
export type BackgroundCircuitState = 'closed' | 'open';

export interface BackgroundGuardEvaluation {
  allowed: boolean;
  shouldTripCircuitBreaker: boolean;
  code: 'ALLOWED' | 'EMERGENCY_STOP_ACTIVE' | 'CONCURRENCY_LIMIT_REACHED' | 'CIRCUIT_BREAKER_OPEN' | 'BUDGET_OR_TIMEOUT_TRIP';
  message: string;
}

export interface BackgroundActiveRunSummary {
  runId: string;
  kind: BackgroundJobKind;
  sourceId: string;
  workspaceId: string | null;
  label: string;
  startedAt: string;
}

export interface BackgroundCircuitBreakerRecord {
  sourceId: string;
  kind: BackgroundJobKind;
  consecutiveFailures: number;
  tripped: boolean;
  trippedAt: string | null;
  lastError: string | null;
  lastBriefId: string | null;
}

export interface BackgroundAlertRecord {
  id: string;
  kind: 'circuit-breaker' | 'emergency-stop';
  source: 'periodic-loop' | 'factory-blueprint';
  sourceId: string | null;
  workspaceId: string | null;
  brief: DecisionBrief;
  dismissed: boolean;
  createdAt: string;
}

export interface BackgroundGuardState {
  emergencyStopped: boolean;
  emergencyStoppedAt: string | null;
  emergencyReason: string | null;
  concurrencyLimit: number;
  failureThreshold: number;
  activeCount: number;
  queuedCount: number;
  activeRuns: BackgroundActiveRunSummary[];
  circuitBreakers: Record<string, BackgroundCircuitBreakerRecord>;
  alerts: BackgroundAlertRecord[];
}

export const PHYTORY_BG_GUARD_API_BASE: '/thoughtdag/api/phytory-bg-guard';
export const DEFAULT_BACKGROUND_CONCURRENCY_LIMIT: 2;
export const DEFAULT_CIRCUIT_BREAKER_FAILURES: 2;
export const BACKGROUND_JOB_KINDS: readonly BackgroundJobKind[];
export const BACKGROUND_CIRCUIT_STATES: readonly BackgroundCircuitState[];

export function phytoryBgGuardBasePath(mountPrefix?: string): string;
export function evaluateBackgroundRunGuard(input?: {
  emergencyStopped?: boolean;
  activeBackgroundCount?: number;
  concurrencyLimit?: number;
  consecutiveFailures?: number;
  failureThreshold?: number;
  timedOut?: boolean;
  overBudget?: boolean;
}): BackgroundGuardEvaluation;
export function createBackgroundAlertDecisionBrief(input?: {
  source?: 'periodic-loop' | 'factory-blueprint';
  sourceId?: string | null;
  title?: string;
  reason?: string;
  consecutiveFailures?: number;
  findings?: string[];
  pointers?: DecisionBriefPointer[];
  decisionsNeeded?: Array<{
    id?: string;
    prompt: string;
    recommended?: string;
    options?: string[];
    targetSkill?: string | null;
    actionKind?: string;
  }>;
  createdAt?: string | null;
}): DecisionBrief;
