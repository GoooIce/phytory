export const REVIEW_DELIVERY_API_BASE: '/thoughtdag/api/phytory/review-delivery';
export const DELIVERY_BRIEF_SCHEMA_VERSION: 'delivery-brief/1';
export const DELIVERY_BRIEF_TOOL_NAME: 'emit_delivery_brief';
export const BRAKE2_MAX_REPAIR_ROUNDS: 2;

export type DeliverySummaryViewKind =
  | 'file_tree'
  | 'call_tree'
  | 'component_tree'
  | 'mermaid'
  | 'diff'
  | 'pseudocode';

export type DeliveryDoorType = 'one-way' | 'two-way';
export type DeliveryEvidenceGrade = 'S' | 'A';
export type DeliveryPointerKind = 'evidence_record' | 'analysis_chart' | 'workspace_file' | 'external_url';
export type DeliveryDomainMode = 'engineering' | 'research' | 'hybrid';
export type PaperReviewMode = 'off' | 'overlay' | 'switch';
export type Brake3SignoffAction = 'keep_branch_copy_pr' | 'merge_to_base' | 'signoff_non_git';
export type Brake2FindingSeverity = 'blocking' | 'warning' | 'note';
export type BrakeOutcome = 'pass' | 'fail' | 'not_run';

export const DELIVERY_SUMMARY_VIEW_KINDS: readonly DeliverySummaryViewKind[];
export const DELIVERY_DOOR_TYPES: readonly DeliveryDoorType[];
export const DELIVERY_EVIDENCE_GRADES: readonly DeliveryEvidenceGrade[];
export const DELIVERY_POINTER_KINDS: readonly DeliveryPointerKind[];
export const DELIVERY_DOMAIN_MODES: readonly DeliveryDomainMode[];
export const PAPER_REVIEW_MODES: readonly PaperReviewMode[];
export const BRAKE3_SIGNOFF_ACTIONS: readonly Brake3SignoffAction[];
export const DUAL_AXIS_COLUMN_ORDER: readonly ['standards', 'spec'];
export const BRAKE2_FINDING_SEVERITIES: readonly Brake2FindingSeverity[];
export const BRAKE_OUTCOMES: readonly ['pass', 'fail', 'not_run'];

export interface Brake2Finding {
  id: string;
  severity: Brake2FindingSeverity;
  location: string;
  title: string;
  detail: string;
  suggestion?: string;
}

export interface Brake2AxisColumn {
  axis: 'standards' | 'spec';
  freshContext: true;
  inheritedImplementationContext: false;
  sessionId?: string;
  status: 'pass' | 'fail';
  summary: string;
  findings: Brake2Finding[];
}

export interface DualAxisCodeReviewColumns {
  columnOrder: ['standards', 'spec'];
  merged: false;
  standardsAxis: Brake2AxisColumn;
  specAxis: Brake2AxisColumn;
}

export interface Brake2PaperReviewSummary {
  mode: PaperReviewMode;
  readOnly: true;
  userExplicitlyEnabled: true;
  draftPath?: string;
  summary: { major: number; minor: number; polish: number };
  items: Array<{
    id: string;
    dimension: string;
    severity: 'major' | 'minor' | 'polish';
    location: string;
    issue: string;
    claim_boundary_flag: boolean;
    suggestion: string;
  }>;
}

export interface Brake2DecisionResult {
  passed: boolean;
  status: 'pass' | 'repair_available' | 'fused_human_intervention';
  readyForBrake3: boolean;
  round: number;
  maxRounds: number;
  nextRound: number | null;
  repairAgentMode: 'single-fresh-repair' | null;
  fused: boolean;
  pauseReason: 'retry_fuse' | null;
  standardsBlockingCount: number;
  specBlockingCount: number;
  paperReviewMajorCount: number;
  summary: string;
}

export interface Brake2RoundReport {
  round: number;
  columns: DualAxisCodeReviewColumns;
  paperReview: Brake2PaperReviewSummary | null;
  decision: Brake2DecisionResult;
  repairSummary?: string | null;
  repairSessionId?: string | null;
  finishedAt: string;
}

export interface Brake2ReviewRecord {
  reviewId: string;
  runId: string | null;
  targetKind: 'spec' | 'slice';
  targetId: string;
  slug: string;
  status: 'pass' | 'fused_human_intervention' | 'early_brake3_human_gate';
  round: number;
  maxRounds: number;
  fused: boolean;
  pauseReason: 'retry_fuse' | 'awaiting_human_gate' | null;
  paperReviewMode: PaperReviewMode;
  paperReview: Brake2PaperReviewSummary | null;
  columns: DualAxisCodeReviewColumns | null;
  rounds: Brake2RoundReport[];
  deliveryBriefSlug: string | null;
  deliveryBriefPath: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DeliveryEvidenceItem {
  id: string;
  label: string;
  detail: string;
  workspace_path?: string;
  before_path?: string;
  after_path?: string;
  command?: string;
}

export interface DeliveryEvidencePointer {
  kind: DeliveryPointerKind;
  id: string;
  label: string;
  ref: string;
  read_only: true;
  frozen?: boolean;
  sha256?: string;
}

export interface DeliveryResearchComparison {
  metric_changes: Array<{
    metric: string;
    before: string;
    after: string;
    delta: string;
  }>;
  chart_before_after: Array<{
    label: string;
    before_ref: string;
    after_ref: string;
  }>;
}

export interface DeliveryBriefPayload {
  schema_version: 'delivery-brief/1';
  slug: string;
  title: string;
  target_kind: 'spec' | 'slice';
  target_id: string;
  domain_mode: DeliveryDomainMode;
  summary: {
    view_kind: DeliverySummaryViewKind;
    headline: string;
    content: string;
    key_points: string[];
  };
  evidence: {
    grade_s: DeliveryEvidenceItem[];
    grade_a: DeliveryEvidenceItem[];
    research_comparison?: DeliveryResearchComparison;
    pointers: DeliveryEvidencePointer[];
  };
  merge_danger: {
    door_type: DeliveryDoorType;
    rationale: string;
    rollback_plan: string;
    blast_radius: {
      scope: DeliveryDomainMode;
      engineering_consumers: string[];
      downstream_claims: string[];
      downstream_charts: string[];
      analysis_scripts: string[];
      summary: string;
    };
  };
  brake_status: {
    brake1: 'pass' | 'fail' | 'not_run';
    brake2: 'pass' | 'fail' | 'not_run';
    brake2_rounds: number;
    paper_review_mode: PaperReviewMode;
  };
  git_delivery: {
    is_git_repo: boolean;
    base_branch: string | null;
    integration_branch: string | null;
    slice_branch: string | null;
    head_sha: string | null;
    base_branch_untouched: boolean;
  };
}

export interface PersistedDeliveryBriefRecord {
  slug: string;
  relativePath: string;
  frontmatter: Record<string, unknown>;
  rawMarkdown: string;
  payload: DeliveryBriefPayload | null;
  rawPayload: unknown;
  parseError: string | null;
  signedOff: boolean;
  signoffAction?: Brake3SignoffAction | null;
  signedOffAt?: string | null;
}

export function validateDualAxisCodeReviewColumns(
  raw: unknown,
): { ok: true; value: DualAxisCodeReviewColumns } | { ok: false; error: string };

export function validateBrake2PaperReviewOption(options?: {
  mode?: PaperReviewMode;
  userExplicitlyEnabled?: boolean;
}): {
  allowed: boolean;
  mode: PaperReviewMode;
  readOnly: true;
  code?: 'USER_ONLY_PAPER_REVIEW_REQUIRED';
  error?: string;
};

export function evaluateBrake2Decision(options: {
  round?: number;
  maxRounds?: number;
  standardsAxis: unknown;
  specAxis: unknown;
  paperReviewOverlay?: Brake2PaperReviewSummary | null;
}): Brake2DecisionResult;

export function shouldAutoTriggerBrake2(options?: {
  entrypoint?: 'implement' | 'implement-spec';
  slice?: { id?: string; status?: string; requireHumanGate?: boolean } | null;
  allSlicesIntegrated?: boolean;
}): {
  triggerBrake2: boolean;
  earlyBrake3HumanGate: boolean;
  brakeStage: 'brake1' | 'brake2' | 'brake3';
  pauseReason: 'awaiting_human_gate' | null;
  reason: string;
};

export function validateDeliveryBriefPayload(
  raw: unknown,
): { ok: true; value: DeliveryBriefPayload } | { ok: false; errors: string[] };

export function renderExternalPrBodyMarkdown(brief: DeliveryBriefPayload): string;

export function renderDeliveryBriefMarkdown(
  brief: DeliveryBriefPayload,
  options?: {
    signedOff?: boolean;
    signoffAction?: Brake3SignoffAction;
    signedOffAt?: string;
    updatedAt?: string;
  },
): string;

export function parseDeliveryBriefMarkdown(rawText: string): {
  frontmatter: Record<string, unknown>;
  rawMarkdown: string;
  payload: DeliveryBriefPayload | null;
  rawPayload: unknown;
  parseError: string | null;
};
