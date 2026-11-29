import type { DiagnosticLoopState } from './phytory-diagnostics-contract.mjs';
import type { TriageItemMeta } from './phytory-triage-contract.mjs';
import type { HandedOffSpecPointer } from './phytory-spec-tickets-contract.mjs';

export const PHYTORY_WORK_SCHEMA_VERSION: 1;
export const PHYTORY_WORK_API_BASE: '/thoughtdag/api/phytory';
export const PHYTORY_GITIGNORE_CONTENT: string;

export type WorkItemKind = 'effort' | 'decision' | 'triage' | 'spec' | 'slice' | 'diagnostic';
export type WorkItemDomain = 'planning' | 'triage' | 'execution';

export type PlanningState = 'open' | 'resolved' | 'out_of_scope';
export type TriageState = 'needs-triage' | 'needs-info' | 'ready-for-agent' | 'ready-for-human' | 'wontfix';
export type SpecState = 'draft' | 'locked' | 'completed' | 'superseded';
export type ExecutionState = 'open' | 'in_progress' | 'verifying' | 'done' | 'cancelled';
export type WorkItemState = PlanningState | TriageState | SpecState | ExecutionState;

export type ArtifactCategory =
  | 'deliveries'
  | 'audits'
  | 'retros'
  | 'learning'
  | 'questionnaires'
  | 'wizards'
  | 'handoffs'
  | 'loops'
  | 'factories';

export const WORK_ITEM_KINDS: readonly WorkItemKind[];
export const PLANNING_STATES: readonly PlanningState[];
export const TRIAGE_STATES: readonly TriageState[];
export const SPEC_STATES: readonly SpecState[];
export const EXECUTION_STATES: readonly ExecutionState[];
export const ARTIFACT_CATEGORIES: readonly ArtifactCategory[];
export const PHYTORY_TRUTH_DIRS: readonly string[];
export const PHYTORY_RUNTIME_DIRS: readonly string[];
export const WORK_ITEM_ID_RE: RegExp;
export const SLUG_RE: RegExp;

export interface WorkItemRecord {
  id: string;
  schemaVersion: number;
  kind: WorkItemKind;
  domain: WorkItemDomain;
  title: string;
  state: WorkItemState;
  relativePath: string;
  slug: string;
  parentSlug: string | null;
  parentId: string | null;
  blockedBy: string[];
  claimedBy: string | null;
  claimedAt: string | null;
  slicePattern?: 'vertical' | 'expand' | 'migrate' | 'contract' | string | null;
  boundSkill?: string | null;
  sliceProfile?: 'code' | 'research' | 'hybrid' | null;
  requireHumanGate?: boolean;
  pauseReason?: string | null;
  brakeStage?: string | null;
  redReproRecorded?: boolean;
  diagnostic?: DiagnosticLoopState;
  destination?: string | null;
  verificationSeam?: string | null;
  verificationSeamConfirmed?: boolean;
  verificationSeamConfirmedAt?: string | null;
  verificationSeamRounds?: number;
  sourceMode?: 'session' | 'map' | null;
  sourceEffortId?: string | null;
  sourceEffortSlug?: string | null;
  sourceNodeId?: string | null;
  partialSpec?: boolean;
  sourceDecisionIds?: string[];
  sourceResearchPaths?: string[];
  sourcePrototypeRefs?: string[];
  handedOffSpecs?: HandedOffSpecPointer[];
  decisionType?: 'grilling' | 'research' | 'prototype' | 'task' | null;
  executionMode?: 'hitl' | 'afk' | null;
  researchPath?: string | null;
  decisionsSoFar?: Array<{
    workItemId: string;
    title: string;
    decisionType: 'grilling' | 'research' | 'prototype' | 'task';
    summary: string;
    researchPath?: string;
    resolvedAt: string;
  }>;
  fogItems?: Array<{ id: string; text: string }>;
  outOfScopeItems?: Array<{ id: string; text: string }>;
  triageMeta?: TriageItemMeta | null;
  extensions: Record<string, unknown>;
  body: string;
  etag: string;
  mtimeMs: number;
}

export interface WorkDependencyEdge {
  id: string;
  from: string;
  to: string;
}

export interface WikiPageRecord {
  slug: string;
  title: string;
  relativePath: string;
  status: 'current' | 'stale' | 'archived';
  derivedStale: boolean;
  staleReasons: string[];
  anchors: {
    gitCommit?: string | null;
    workItemIds?: string[];
    files?: Array<{ path: string; sha256: string }>;
  };
  updatedAt: string | null;
  etag: string;
}

export interface CollaborationArtifactRecord {
  id: string;
  category: ArtifactCategory | 'packs';
  packId: string | null;
  title: string;
  relativePath: string;
  workItemIds: string[];
  mtimeMs: number;
}

export interface OutOfScopeRecord {
  slug: string;
  title: string;
  relativePath: string;
  mtimeMs: number;
}

export interface WorkItemParseError {
  relativePath: string;
  fileName: string;
  line: number;
  message: string;
  rawPreview: string;
}

export interface ExecutionLeaseRecord {
  workItemId: string;
  sessionId: string;
  runId: string;
  pid: number;
  hostInstanceId: string;
  acquiredAt: string;
  heartbeatAt: string;
  ttlMs: number;
}

export interface PhytoryWorkspaceSnapshot {
  schemaVersion: 1;
  workspaceId: string;
  workspacePath: string;
  initialized: boolean;
  isGitRepo: boolean;
  gitHead: string | null;
  hasGlossary: boolean;
  hasAdrDir: boolean;
  revision: number;
  workItems: WorkItemRecord[];
  dependencyEdges: WorkDependencyEdge[];
  blockedMap: Record<string, string[]>;
  frontierIds: string[];
  attentionIds: string[];
  wikiPages: WikiPageRecord[];
  artifacts: CollaborationArtifactRecord[];
  outOfScope: OutOfScopeRecord[];
  parseErrors: WorkItemParseError[];
  activeLeases: Record<string, ExecutionLeaseRecord>;
  recoverableIds: string[];
}

export function phytoryWorkBasePath(mountPrefix?: string): string;
export function isWorkItemKind(kind: unknown): kind is WorkItemKind;
export function getWorkItemDomain(kind: string): WorkItemDomain | null;
export function getDefaultWorkItemState(kind: WorkItemKind): WorkItemState | null;
export function getValidWorkItemStates(kind: WorkItemKind): WorkItemState[];
export function isValidWorkItemState(kind: string, state: string): boolean;
export function getIdPrefixForKind(kind: string): string;
export function slugifyWorkItemTitle(title: string, fallback?: string): string;
export function validateWorkItemFrontmatter(fm: unknown): { ok: true } | { ok: false; error: string };
export function deriveDependencyEdges(workItems: readonly Pick<WorkItemRecord, 'id' | 'blockedBy'>[] | Record<string, Pick<WorkItemRecord, 'id' | 'blockedBy'>>): WorkDependencyEdge[];
export function computeBlockedMap(
  workItems: readonly Pick<WorkItemRecord, 'id' | 'kind' | 'state'>[] | Record<string, Pick<WorkItemRecord, 'id' | 'kind' | 'state'>>,
  dependencyEdges: readonly WorkDependencyEdge[],
): Record<string, string[]>;
export function computeFrontierIds(
  workItems: readonly Pick<WorkItemRecord, 'id' | 'kind' | 'state' | 'claimedBy'>[] | Record<string, Pick<WorkItemRecord, 'id' | 'kind' | 'state' | 'claimedBy'>>,
  blockedBy: Record<string, string[]>,
): string[];
export function computeAttentionIds(
  workItems: readonly Pick<WorkItemRecord, 'id' | 'kind' | 'state' | 'pauseReason' | 'brakeStage' | 'redReproRecorded'>[] | Record<string, Pick<WorkItemRecord, 'id' | 'kind' | 'state' | 'pauseReason' | 'brakeStage' | 'redReproRecorded'>>,
): string[];
export function detectDependencyCycle(
  workItems: readonly Pick<WorkItemRecord, 'id' | 'blockedBy'>[] | Record<string, Pick<WorkItemRecord, 'id' | 'blockedBy'>>,
  fromId: string,
  toId: string,
): boolean;
