export const PHYTORY_RETRO_API_BASE: '/thoughtdag/api/phytory-retro'
export const RETRO_ARTIFACT_SCHEMA_VERSION: 'phytory-retro/1'
export const RETRO_SEVERITIES: readonly ['critical', 'high', 'medium', 'low']
export const RETRO_TARGET_KINDS: readonly [
  'agents',
  'coding-standards',
  'glossary',
  'wiki',
  'skill',
  'check',
  'check-entrypoint',
  'git-hook',
  'ci-config',
]
export const RETRO_PROPOSAL_KINDS: readonly [
  'guardrail',
  'rule-add',
  'rule-cleanup',
  'glossary',
  'wiki',
  'skill',
  'git-hook',
  'ci-config',
]

export type RetroSeverity = (typeof RETRO_SEVERITIES)[number]
export type RetroTargetKind = (typeof RETRO_TARGET_KINDS)[number]
export type RetroProposalKind = (typeof RETRO_PROPOSAL_KINDS)[number]

export interface RetroDiffLine {
  kind: 'same' | 'added' | 'removed'
  text: string
}

export interface RetroDiff {
  addedCount: number
  removedCount: number
  lines: RetroDiffLine[]
}

export interface RetroProposalItem {
  id: string
  severity: RetroSeverity
  kind: RetroProposalKind
  targetKind: RetroTargetKind
  targetPath: string
  title: string
  rationale: string
  beforeContent: string
  afterContent: string
  diff: RetroDiff
  checked: boolean
  applied: boolean
  requiresSecondaryConfirmation: boolean
  secondaryConfirmed: boolean
  blockedReason?: string
  glossaryProposal?: {
    term: string
    section?: string
    definition: string
    avoid?: string[]
    action?: 'add' | 'revise'
  }
  wikiDigest?: {
    topicSlug?: string
    topicTitle?: string
    summary: string
    bullets?: string[]
  }
  checkDefinition?: Record<string, unknown>
}

export interface RetroReport {
  schema_version: 'phytory-retro/1'
  id: string
  slug: string
  title: string
  createdAt: string
  freshReadOnly: boolean
  isGitRepo: boolean
  artifactPath: string
  logCount: number
  redaction: {
    redactedCount: number
    matches: Array<{ category: string; count: number }>
  }
  appliedIds: string[]
  proposals: RetroProposalItem[]
  etag?: string
}

export function phytoryRetroBasePath(mountPrefix?: string): string
export function retroNodeId(slug: string): string
export function isRetroNodeId(id: unknown): boolean
export function normalizeRetroSeverity(raw: unknown): RetroSeverity
export function sortRetroProposalsBySeverity<T extends { severity?: unknown; targetKind?: unknown; id?: unknown }>(
  proposals: T[],
): T[]
export function isSecondaryConfirmationRequired(proposal: {
  kind?: string
  targetKind?: string
  targetPath?: string
}): boolean
export function assertRetroTargetPathAllowed(
  targetPath: string,
  targetKind: string,
  options?: { isGitRepo?: boolean; secondaryConfirmed?: boolean },
): { ok: true; normalizedPath: string; targetKind: RetroTargetKind } | { ok: false; code: string; error: string }
export function analyzeRetroSources(input?: {
  slug?: string
  title?: string
  workspacePath?: string
  isGitRepo?: boolean
  logs?: string[]
  workspaceFiles?: Record<string, string>
  existingChecks?: Array<string | { id: string }>
  customProposals?: Array<Record<string, unknown>>
  nowIso?: string
}): RetroReport
export function buildRetroArtifactMarkdown(report: RetroReport): string
export function parseRetroArtifactMarkdown(
  rawMarkdown: string,
  fallbackRelativePath?: string,
): { ok: true; report: RetroReport } | { ok: false; error: string }
