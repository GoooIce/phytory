export const WAYFINDER_API_BASE: '/thoughtdag/api/phytory/wayfinder';
export const DECISION_TYPES: readonly ('grilling' | 'research' | 'prototype' | 'task')[];
export const DECISION_EXECUTION_MODES: readonly ('hitl' | 'afk')[];
export const MAX_NON_RESEARCH_TICKETS_PER_SESSION: 1;

export type DecisionTicketType = 'grilling' | 'research' | 'prototype' | 'task';
export type DecisionExecutionMode = 'hitl' | 'afk';

export interface DecisionSoFarEntry {
  workItemId: string;
  title: string;
  decisionType: DecisionTicketType;
  summary: string;
  researchPath?: string;
  resolvedAt: string;
}

export function isValidDecisionType(value: unknown): value is DecisionTicketType;
export function isValidDecisionExecutionMode(value: unknown): value is DecisionExecutionMode;
export function defaultExecutionModeForDecisionType(decisionType: DecisionTicketType): DecisionExecutionMode;
export function resolveDecisionExecutionMode(decisionType: DecisionTicketType, explicitMode?: unknown): DecisionExecutionMode;
export function canDispatchDecisionViaSubagent(decisionType: unknown, explicitMode?: unknown): boolean;
export function requiresFreshTopLevelSession(decisionType: unknown, explicitMode?: unknown): boolean;
export function normalizeDecisionsSoFar(raw: unknown): DecisionSoFarEntry[];
export function syncWayfinderMapBodySections(
  body: string,
  input?: {
    destination?: string | null;
    decisionsSoFar?: readonly DecisionSoFarEntry[];
    fogItems?: ReadonlyArray<{ id: string; text: string }>;
    outOfScopeItems?: ReadonlyArray<{ id: string; text: string }>;
  },
): string;
