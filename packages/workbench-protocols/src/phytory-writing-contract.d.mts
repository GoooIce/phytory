export const PHYTORY_WRITING_SCHEMA_VERSION: 1;
export const PHYTORY_WRITING_API_BASE: '/thoughtdag/api/phytory/writing';
export const WRITING_TRILOGY_SKILLS: readonly ['writing-fragments', 'writing-beats', 'writing-shape'];
export const PAPER_DRAFT_REDLINE_HEADER: string;
export const PAPER_DRAFT_ENFORCED_GATES: readonly [
  'authoritative_evidence',
  'non_claims_table',
  'internal_draft_redline_header',
  'six_layer_academic_humanizer',
];
export const WRITING_SLUG_RE: RegExp;

export type WritingTrilogySkill = 'writing-fragments' | 'writing-beats' | 'writing-shape';

export interface WritingParagraph {
  index: number;
  text: string;
}

export interface ConceptGroundingLedger {
  prerequisites: string[];
  introduced: string[];
}

export interface CandidateBeat {
  id: string;
  title: string;
  summary: string;
  requiredConcepts: string[];
  introducesConcepts: string[];
  unlocksDirections: string[];
  markdownAppend: string;
  status: 'candidate' | 'selected' | 'dimmed';
  collapsed: boolean;
}

export interface CandidateBeatRound {
  roundId: string;
  createdAt?: string;
  selectedBeatId: string | null;
  candidates: CandidateBeat[];
}

export interface WritingRuntimeState {
  schemaVersion: number;
  slug: string;
  title: string;
  fragmentsPath: string;
  draftPath: string;
  pathCustomized: boolean;
  hasWritten: boolean;
  conceptGrounding: ConceptGroundingLedger;
  leadingWord: string;
  fragmentCount: number;
  gatheredSourceNodeIds: string[];
  activeBeatRoundId: string | null;
  beatRounds: CandidateBeatRound[];
  updatedAt: string;
}

export interface PaperDraftUpstreamSource {
  sourceId?: string;
  kind?: string;
  skill?: string;
  path?: string;
  recordId?: string;
  citable?: boolean;
  fixture?: boolean;
  edgeRole?: string;
}

export interface PaperDraftGateVerdict {
  allowed: boolean;
  code: string;
  reason: string;
  authoritativeEvidenceSources: Array<{
    sourceId: string;
    kind: 'evidence-record' | 'paper-audit';
    recordId?: string;
    path?: string;
  }>;
  writingBackgroundSources: Array<{
    sourceId: string;
    kind: string;
    path?: string;
    fanInRole: 'background-reference';
    countsAsAuthoritativeEvidence: false;
  }>;
  otherContextSources: Array<{
    sourceId: string;
    kind: string;
    path?: string;
  }>;
  invalidEdgeSources: Array<{ sourceId: string; reason: string }>;
  enforcedGates: string[];
}

export function phytoryWritingBasePath(mountPrefix?: string): string;
export function slugifyWritingTitle(raw: string, fallback?: string): string;
export function defaultFragmentsPath(slug: string): string;
export function defaultDraftPath(slug: string): string;
export function validateWritingDocumentPath(
  rawPath: string,
): { ok: true; normalizedPath: string; segments: string[] } | { ok: false; code: string; error: string };
export function assertPureWritingMarkdown(
  markdown: string,
): { ok: true } | { ok: false; code: string; error: string };
export function splitMarkdownParagraphs(markdown: string): WritingParagraph[];
export function extractLeadingWord(markdown: string): string;
export function parseWritingFragments(markdown: string): {
  fragmentCount: number;
  leadingWord: string;
  paragraphs: WritingParagraph[];
};
export function applyPureMarkdownWrite(
  diskContent: string,
  operation: {
    mode: 'create' | 'append' | 'replace_paragraph';
    content: string;
    paragraphIndex?: number;
    expectedParagraphText?: string;
  },
):
  | { ok: true; mode: string; content: string }
  | { ok: false; code: string; error: string; diskParagraphText?: string };
export function normalizeConceptGrounding(ledger?: Partial<ConceptGroundingLedger>): ConceptGroundingLedger;
export function groundedConceptKeySet(ledger?: Partial<ConceptGroundingLedger>): Set<string>;
export function evaluateCandidateBeatReachability(
  rawBeat: Partial<CandidateBeat>,
  ledger?: Partial<ConceptGroundingLedger>,
): { reachable: boolean; missingConcepts: string[]; beat: CandidateBeat };
export function validateCandidateBeatSet(
  rawCandidates: Array<Partial<CandidateBeat>>,
  ledger?: Partial<ConceptGroundingLedger>,
): { ok: true; candidates: CandidateBeat[] } | { ok: false; code: string; error: string; missingConcepts?: string[]; beatId?: string };
export function selectCandidateBeat(input: {
  ledger?: Partial<ConceptGroundingLedger>;
  round: CandidateBeatRound;
  beatId: string;
}):
  | { ok: true; selectedBeat: CandidateBeat; ledger: ConceptGroundingLedger; round: CandidateBeatRound }
  | { ok: false; code: string; error: string; missingConcepts?: string[] };
export function evaluatePaperDraftAcademicGate(input?: {
  claimSensitive?: boolean;
  upstreamSources?: PaperDraftUpstreamSource[];
}): PaperDraftGateVerdict;
export function validatePaperDraftDeliverables(input?: {
  draftMarkdown?: string;
  humanizedMarkdown?: string;
}): { ok: boolean; missingGates: string[]; enforcedGates: string[] };
