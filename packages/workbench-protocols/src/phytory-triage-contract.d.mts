import type { TriageState, WorkItemKind } from './phytory-work-contract.mjs';

export const PHYTORY_TRIAGE_API_BASE: '/thoughtdag/api/phytory-triage';

export type TriageCategory = 'bug' | 'enhancement' | 'research-lead';
export type TriageStep = 'collect-dedup' | 'classify' | 'verify' | 'refine' | 'finalize';
export type TriageWontfixReason = 'out-of-scope' | 'already-implemented' | 'duplicate' | 'cannot-reproduce';
export type TriageExitTarget = 'implement' | 'diagnosing-bugs' | 'wayfinder' | 'grill-with-docs';
export type TriageVerificationStatus = 'verified' | 'not-reproduced' | 'needs-repro' | 'not-needed';

export const TRIAGE_CATEGORIES: readonly TriageCategory[];
export const TRIAGE_STEPS: readonly TriageStep[];
export const TRIAGE_WONTFIX_REASONS: readonly TriageWontfixReason[];
export const TRIAGE_EXIT_TARGETS: readonly TriageExitTarget[];

export interface TriageDedupWorkItemHit {
  id: string;
  kind: WorkItemKind;
  state: string;
  title: string;
  relativePath: string;
  score: number;
  matchedTerms?: string[];
}

export interface TriageDedupOutOfScopeHit {
  slug: string;
  title: string;
  relativePath: string;
  category?: string | null;
  rationale?: string | null;
  priorRequestCount?: number;
  score: number;
  matchedTerms?: string[];
}

export interface TriageDedupCodebaseHit {
  relativePath: string;
  snippet: string;
  score: number;
  matchedTerms?: string[];
}

export interface TriageDedupHits {
  workItems: TriageDedupWorkItemHit[];
  outOfScopeMemory: TriageDedupOutOfScopeHit[];
  outOfScopeDecisions: TriageDedupWorkItemHit[];
  codebase: TriageDedupCodebaseHit[];
}

export interface TriageClassificationResult {
  category: TriageCategory;
  recommendedState: TriageState;
  recommendedWontfixReason: TriageWontfixReason | null;
  recommendedExitTarget: TriageExitTarget | null;
  suggestedConceptSlug: string | null;
  existingRef: string | null;
  rationale: string;
}

export interface TriageItemMeta {
  category?: TriageCategory | null;
  step?: TriageStep | null;
  briefComplete?: boolean;
  closed?: boolean;
  closedAt?: string | null;
  exitTarget?: TriageExitTarget | null;
  exitRef?: string | null;
  wontfixReason?: TriageWontfixReason | null;
  existingImplementationRef?: string | null;
  outOfScopeRef?: string | null;
  verificationStatus?: TriageVerificationStatus | null;
  verificationSummary?: string | null;
}

export function phytoryTriageBasePath(mountPrefix?: string): string;
export function isTriageCategory(value: unknown): value is TriageCategory;
export function isTriageWontfixReason(value: unknown): value is TriageWontfixReason;
export function isTriageExitTarget(value: unknown): value is TriageExitTarget;
export function hasStructuredTriageBrief(item: { body?: string; triageMeta?: TriageItemMeta | null } | null | undefined): boolean;
export function classifyTriageLead(input?: {
  title?: string;
  body?: string;
  dedupHits?: Partial<TriageDedupHits> | null;
  extraMatchers?: Array<{ category: TriageCategory; keywords: string[] }>;
}): TriageClassificationResult;
export function shouldWriteOutOfScopeMemory(input: {
  category?: string | null;
  state?: string | null;
  wontfixReason?: string | null;
}): boolean;
export function buildOutOfScopeConceptMarkdown(input: {
  existingContent?: string | null;
  conceptSlug: string;
  conceptTitle: string;
  category?: TriageCategory;
  rationale?: string;
  request?: {
    triageId?: string;
    title?: string;
    relativePath?: string;
    summary?: string;
    recordedAt?: string;
  };
}): string;
export function buildStructuredTriageBriefMarkdown(input?: {
  category?: TriageCategory | string;
  state?: TriageState | string;
  background?: string;
  verification?: string;
  nextStep?: string;
  existingRef?: string | null;
  outOfScopeRef?: string | null;
}): string;
export function appendTriageNotesMarkdown(existingBody?: string, input?: {
  confirmedFacts?: string[];
  openQuestions?: string[];
  recordedAt?: string;
}): string;
export function buildTriageClosureNoteMarkdown(input?: {
  reason?: TriageWontfixReason | string | null;
  existingRef?: string | null;
  outOfScopeRef?: string | null;
  exitTarget?: TriageExitTarget | null;
  exitRef?: string | null;
  summary?: string;
  recordedAt?: string;
}): string;
export function buildDiscoveryQuestionnaireMarkdown(input?: {
  triageItem?: { id?: string; title?: string; relativePath?: string };
  title?: string;
  confirmedFacts?: string[];
  openQuestions?: string[];
  createdAt?: string;
}): string;
