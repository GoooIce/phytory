export declare const LITERATURE_AUDIT_SCHEMA_VERSION: 'literature-review/1';
export declare const PAPER_REVIEW_SCHEMA_VERSION: 'paper-review/1';
export declare const LITERATURE_EVIDENCE_BOUNDARY: 'external_not_evidence';

export declare const CITATION_AUDIT_STATUSES: readonly [
  'verified_fulltext',
  'abstract_only',
  'retracted',
  'unverified',
];

export declare const LITERATURE_ARTIFACT_KINDS: readonly ['markdown', 'bibtex', 'json'];

export declare const REVIEW_DIMENSIONS: readonly [
  'evidence_boundary',
  'methods_stats',
  'narrative_structure',
  'prose_humanizer',
];

export declare const REVIEW_SCOPES: readonly [
  'four_dimension',
  'evidence_boundary',
  'methods_stats',
  'narrative_structure',
  'prose_humanizer',
];

export declare const REVIEW_SEVERITIES: readonly ['major', 'minor', 'polish'];
export declare const REVIEW_DECISION_STATES: readonly ['pending', 'accept', 'partial', 'reject'];
export declare const PAPER_REVIEW_ARTIFACT_KINDS: readonly ['review_memo'];
export declare const MAX_ACADEMIC_WORKSPACE_PATH_LENGTH: 1024;

export type CitationAuditStatus = (typeof CITATION_AUDIT_STATUSES)[number];
export type LiteratureArtifactKind = (typeof LITERATURE_ARTIFACT_KINDS)[number];
export type ReviewDimension = (typeof REVIEW_DIMENSIONS)[number];
export type ReviewScope = (typeof REVIEW_SCOPES)[number];
export type ReviewSeverity = (typeof REVIEW_SEVERITIES)[number];
export type ReviewDecisionState = (typeof REVIEW_DECISION_STATES)[number];
export type PaperReviewArtifactKind = (typeof PAPER_REVIEW_ARTIFACT_KINDS)[number];

export interface LiteratureUnavailableSource {
  source: string;
  reason: string;
}

export interface LiteraturePrismaCounts {
  identified: number;
  deduplicated: number;
  screened: number;
  included: number;
}

export interface LiteratureAuditItem {
  id: string;
  title: string;
  authors: string[];
  year: number | null;
  venue?: string;
  doi?: string;
  url?: string;
  source: string;
  status: CitationAuditStatus;
  retraction_note?: string;
  abstract_snippet?: string;
  local_pdf_path?: string;
}

export interface LiteratureAuditArtifact {
  kind: LiteratureArtifactKind;
  workspace_path: string;
}

export interface LiteratureAuditProvenance {
  evidence_boundary: 'external_not_evidence';
  fetched_at: string;
  script_ref: string;
}

export type LiteratureAuditPayload = {
  schema_version: 'literature-review/1';
  topic: string;
  query_summary: string;
  sources_queried: string[];
  sources_unavailable: LiteratureUnavailableSource[];
  prisma: LiteraturePrismaCounts;
  items: LiteratureAuditItem[];
  artifacts: LiteratureAuditArtifact[];
  provenance: LiteratureAuditProvenance;
};

export interface PaperReviewSummary {
  major: number;
  minor: number;
  polish: number;
}

export interface PaperReviewItem {
  id: string;
  dimension: ReviewDimension;
  severity: ReviewSeverity;
  location: string;
  issue: string;
  claim_boundary_flag: boolean;
  suggestion: string;
}

export interface PaperReviewArtifact {
  kind: PaperReviewArtifactKind;
  workspace_path: string;
}

export type PaperReviewPayload = {
  schema_version: 'paper-review/1';
  draft_path: string;
  audit_source_path?: string;
  review_scope: ReviewScope;
  read_only: true;
  summary: PaperReviewSummary;
  items: PaperReviewItem[];
  artifacts: PaperReviewArtifact[];
};

export type LiteratureAuditValidationResult =
  | { ok: true; value: LiteratureAuditPayload }
  | { ok: false; errors: string[]; rawTopic?: string };

export type PaperReviewValidationResult =
  | { ok: true; value: PaperReviewPayload }
  | { ok: false; errors: string[]; rawDraftPath?: string };

export declare function isSafeRelativeWorkspacePath(raw: unknown): boolean;

export declare function validateSafeRelativeWorkspacePath(
  raw: unknown,
  fieldName?: string,
): { ok: true; path: string } | { ok: false; error: string };

export declare function validateLiteratureAuditPayload(
  input: unknown,
): LiteratureAuditValidationResult;

export declare function validatePaperReviewPayload(
  input: unknown,
): PaperReviewValidationResult;
