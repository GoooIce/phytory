export const PHYTORY_CHIEF_API_BASE: '/thoughtdag/api/phytory-chief'
export const DECISION_BRIEF_SCHEMA_VERSION: 'decision-brief/1'
export const WORKSPACE_CHIEF_NODE_PREFIX: 'chief-of-staff:workspace:'
export const MAP_CHIEF_NODE_PREFIX: 'chief-of-staff:map:'
export const RETRO_SAMPLE_INTERVAL: 5

export type DecisionBriefSource = 'chief-of-staff' | 'periodic-loop' | 'factory-blueprint' | 'brake3'
export type DecisionBriefStatus = 'info' | 'needs_decision' | 'alert'
export type ChiefAutonomousTaskKind = 'fact-research' | 'wiki-lint' | 'retro-readonly'
export type ChiefProposalKind = 'after-friction' | 'retro-writeback' | 'workflow-advance' | 'schedule-loop' | 'schedule-factory'

export const DECISION_BRIEF_SOURCES: readonly DecisionBriefSource[]
export const DECISION_BRIEF_STATUSES: readonly DecisionBriefStatus[]
export const CHIEF_AUTONOMOUS_TASK_KINDS: readonly ChiefAutonomousTaskKind[]
export const CHIEF_PROPOSAL_KINDS: readonly ChiefProposalKind[]

export interface DecisionBriefItem {
  id: string
  prompt: string
  recommended: string
  options?: string[]
  targetSkill: string | null
  actionKind?: string
}

export interface DecisionBriefPointer {
  label: string
  ref: string
  kind: string
}

export interface DecisionBrief {
  id: string
  schemaVersion: 'decision-brief/1'
  source: DecisionBriefSource
  sourceId: string | null
  title: string
  status: DecisionBriefStatus
  headline: string
  findings: string[]
  decisionsNeeded: DecisionBriefItem[]
  pointers: DecisionBriefPointer[]
  wikiIndexReadAt: string | null
  createdAt: string
}

export interface ChiefActionPolicyResult {
  allowedAutonomous: boolean
  requiresHumanApproval: boolean
  code: string
  blockedReason: string | null
  routeSuggestion: { targetSkill: string; reason: string } | null
}

export interface ChiefApprovalProposal {
  id: string
  kind: ChiefProposalKind | string
  title: string
  rationale: string
  blockedReason: string
  targetSkill: string | null
  routeSuggestion: { targetSkill: string; reason: string } | null
  payload?: Record<string, unknown>
  status: 'pending' | 'approved' | 'rejected'
  createdAt: string
  decidedAt?: string | null
}

export interface ChiefArchivedSessionPointer {
  sessionId: string
  archivedAt: string
  tokensAtRollover: number
  handoffPath: string
  wikiAnchorPath: string
  summary: string
}

export interface ChiefOfStaffState {
  chiefId: string
  nodeId: string
  scope: 'workspace' | 'map'
  workspaceId: string
  effortSlug: string | null
  title: string
  sessionId: string | null
  tokenCount: number
  wikiIndexPath: string
  wikiIndexReadAt: string | null
  wikiPageCount: number
  staleWikiCount: number
  completedSubagentCount: number
  briefs: DecisionBrief[]
  proposals: ChiefApprovalProposal[]
  sessionHistory: ChiefArchivedSessionPointer[]
  updatedAt: string
}

export function phytoryChiefBasePath(mountPrefix?: string): string
export function workspaceChiefNodeId(workspaceId: string): string
export function mapChiefNodeId(workspaceId: string, effortSlug: string): string
export function isChiefOfStaffNodeId(nodeId: string): boolean
export function shouldAutoTriggerReadonlyRetro(input?: { sessionFailed?: boolean; completedSubagentCount?: number }): boolean
export function evaluateChiefActionPolicy(action?: {
  kind?: string
  targetSkill?: string | null
  readOnly?: boolean
  mutatesFiles?: boolean
  recurring?: boolean
  batch?: boolean
}): ChiefActionPolicyResult
export function createDecisionBrief(input?: Partial<DecisionBrief>): DecisionBrief
export function validateDecisionBrief(brief: unknown): { ok: true } | { ok: false; error: string }
export function formatDecisionBriefMarkdown(brief: DecisionBrief): string
export function buildWikiDigestEntry(input?: {
  date?: string
  summary?: string
  bullets?: string[]
  workItemIds?: string[]
  gitCommit?: string | null
  fileAnchors?: Array<{ path: string; sha256: string }>
  supersededBy?: string | null
}): string
