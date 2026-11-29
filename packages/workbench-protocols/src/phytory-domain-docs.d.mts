export const DOMAIN_DOC_API_BASE: '/thoughtdag/api/phytory/domain-docs';
export const DOMAIN_DOC_PROPOSAL_SCHEMA: 'domain-doc-proposal/1';
export const DOMAIN_DOC_RECEIPT_SCHEMA: 'domain-doc-receipt/1';
export const DOMAIN_DOC_TOOL_NAME: 'apply_domain_doc_update';
export const ADR_STATUSES: readonly ('proposed' | 'accepted' | 'superseded' | 'deprecated')[];

export interface GlossaryTermEntry {
  term: string;
  keys: string[];
  section: string;
  definition: string;
  avoid: string[];
  lineNumber: number;
  endLineNumber: number;
}

export interface AdrDocumentRecord {
  fileName: string;
  relativePath: string;
  number: number | null;
  slug: string;
  title: string;
  status: string;
  supersedes: string | null;
  supersededBy: string | null;
  body: string;
  raw: string;
}

export interface DomainDocProposal {
  schema_version?: 'domain-doc-proposal/1';
  id?: string;
  target: 'glossary' | 'adr';
  action?: 'add' | 'revise' | 'supersede';
  term?: string;
  section?: string;
  definition?: string;
  avoid?: string[] | string;
  adrTitle?: string;
  adrSlug?: string;
  adrDecision?: string;
  consideredOptions?: string[];
  consequences?: string[];
  conflictsWithAdr?: string;
  supersedesAdr?: string;
  rationale?: string;
}

export interface DomainDocConflict {
  kind: 'glossary_term_conflict' | 'adr_conflict';
  filePath: string;
  lineNumber?: number;
  endLineNumber?: number;
  existingTerm?: string;
  existingDefinition?: string;
  existingAvoid?: string[];
  proposedTerm?: string;
  proposedDefinition?: string;
  proposedAvoid?: string[];
  adrFileName?: string;
  adrNumber?: number | null;
  adrTitle?: string;
  adrStatus?: string;
  proposedTitle?: string;
  message: string;
}

export interface DomainDocDiffLine {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

export interface DomainDocDiff {
  addedCount: number;
  removedCount: number;
  lines: DomainDocDiffLine[];
}

export interface DomainDocReceipt {
  schema_version: 'domain-doc-receipt/1';
  receiptId: string;
  appliedAt: string;
  target: 'glossary' | 'adr';
  action: 'add' | 'revise' | 'supersede';
  summary: string;
  relativePath: string;
  secondaryPath?: string | null;
  supersededAdr?: string | null;
  diff: DomainDocDiff;
  nodeId?: string | null;
  sessionId?: string | null;
  undone: boolean;
}

export function extractTermCanonicalKeys(rawTerm: string): string[];
export function normalizeAvoidList(avoid: unknown): string[];
export function parseGlossaryMarkdown(markdown: string): GlossaryTermEntry[];
export function formatGlossaryEntry(input: { term: string; definition: string; avoid?: string[] | string }): string;
export function validateDomainDocProposal(proposal: unknown): { ok: true; proposal: Required<Pick<DomainDocProposal, 'id' | 'target' | 'action'>> & DomainDocProposal } | { ok: false; error: string };
export function evaluateGlossaryProposal(glossaryMarkdown: string, proposal: DomainDocProposal): { hasConflict: boolean; conflicts: DomainDocConflict[] };
export function applyGlossaryProposalToMarkdown(glossaryMarkdown: string, proposal: DomainDocProposal, options?: { authorizeRevision?: boolean }): string;
export function parseAdrDocument(fileName: string, rawContent: string): AdrDocumentRecord;
export function allocateNextAdrFileName(existingAdrs: readonly AdrDocumentRecord[], adrSlugOrTitle: string): string;
export function evaluateAdrProposal(existingAdrs: readonly AdrDocumentRecord[], proposal: DomainDocProposal): { hasConflict: boolean; conflicts: DomainDocConflict[] };
export function buildAdrDocument(input: { title: string; decision: string; consideredOptions?: string[]; consequences?: string[]; supersedes?: string | null }): string;
export function markAdrAsSuperseded(existingRaw: string, supersededByFileName: string): string;
export function computeDomainDocDiff(beforeText: string, afterText: string): DomainDocDiff;
