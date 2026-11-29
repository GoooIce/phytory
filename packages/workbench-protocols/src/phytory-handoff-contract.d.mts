export const PHYTORY_HANDOFF_API_BASE: '/thoughtdag/api/phytory-handoff'
export const HANDOFF_PACKET_SCHEMA_VERSION: 'phytory-handoff/1'

export type HandoffStorageTier = 'runtime' | 'artifact' | 'tmpdir'
export type HandoffPointerKind = 'work-item' | 'wiki' | 'file' | 'node' | 'session' | 'artifact'

export const HANDOFF_STORAGE_TIERS: readonly HandoffStorageTier[]
export const HANDOFF_POINTER_KINDS: readonly HandoffPointerKind[]

export interface RedactionCategoryCount {
  category: string
  count: number
}

export interface RedactionResult {
  text: string
  redactions: RedactionCategoryCount[]
  totalRedacted: number
  matches?: RedactionCategoryCount[]
  redactedCount?: number
}

export interface HandoffContextPointer {
  label: string
  ref: string
  kind: HandoffPointerKind
}

export interface HandoffSuggestedSkill {
  skill: string
  reason: string
}

export interface HandoffPacket {
  id: string
  schemaVersion: 'phytory-handoff/1'
  title: string
  createdAt: string
  sourceNodeId: string | null
  sourceSessionId: string | null
  workspaceId: string | null
  storageTier: HandoffStorageTier
  relativePath: string | null
  exportPath: string | null
  summary: string
  currentState: string[]
  nextSteps: string[]
  pointers: HandoffContextPointer[]
  suggestedSkills: HandoffSuggestedSkill[]
  redactionSummary: {
    totalRedacted: number
    categories: string[]
  }
}

export interface GlossaryTermEntry {
  label: string
  termZh: string
  termEn: string
  definition: string
  avoid: string[]
}

export interface WaitWhatMatchedTerm extends GlossaryTermEntry {
  source: 'root-glossary' | 'learning-glossary'
  differsFromRoot: boolean
}

export interface WaitWhatGlossaryDiff {
  term: string
  localDefinition: string
  rootDefinition: string
}

export interface WaitWhatExplanationResult {
  zeroDiskWrite: true
  zeroNewNode: true
  learningTrackSlug: string | null
  matchedTerms: WaitWhatMatchedTerm[]
  localDiffs: WaitWhatGlossaryDiff[]
  explanation: string
}

export function phytoryHandoffBasePath(mountPrefix?: string): string
export function redactSensitiveText(input: string, options?: { workspacePath?: string }): RedactionResult
export function buildHandoffPacket(input?: Partial<HandoffPacket> & { workspacePath?: string; suggestedSkills?: Array<string | HandoffSuggestedSkill> }): HandoffPacket
export function validateHandoffPacket(packet: unknown): { ok: true } | { ok: false; error: string }
export function renderHandoffMarkdown(packet: HandoffPacket): string
export function parseHandoffMarkdown(markdown: string): { ok: true; packet: HandoffPacket } | { ok: false; error: string }
export function parseGlossaryMarkdown(markdown: string): GlossaryTermEntry[]
export function buildWaitWhatExplanation(input?: {
  query?: string
  contextText?: string
  rootGlossaryMarkdown?: string
  localGlossaryMarkdown?: string
  learningTrackSlug?: string | null
}): WaitWhatExplanationResult
