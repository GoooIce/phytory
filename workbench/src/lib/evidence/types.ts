import type { ResearchExplanationChoice } from '../structured-research/index.ts';

// Evidence contract types, ported from vendor/thoughtdag/src/types.ts at
// ThoughtDAG 0.5.22 (MIT). The workbench owns this projection now; the vendor
// tree stays a read-only reference.

export type EvidenceKind =
  | 'evidence_bundle'
  | 'entity_relations'
  | 'entity_neighborhood'
  | 'tool_result'
  | 'module_stability'
  | (string & {});

/** Where the query looked, not which way the effect points. */
export type EvidenceQueryDirection = 'in' | 'out' | 'both';

/** One relation's position relative to the queried root. `indirect` means the
 *  edge does not touch the root (a 2-hop neighbourhood edge). */
export type EvidenceRelationDirection = 'in' | 'out' | 'indirect';

/** The UI's only statistical projection for one association. The wire payload
 *  remains authoritative; `confidence` is copied from the dataset API, never
 *  inferred here. */
export interface EvidenceStats {
  statName: string;
  estimate: number | null;
  /** Effect sign (`+`/`-`), separate from `queryDirection`. */
  direction: '+' | '-' | null;
  nEff: number | null;
  nDenominator?: number | null;
  pRaw: number | null;
  pAdj: number | null;
  q?: number | null;
  family?: {
    unit?: string;
    size?: number | null;
    batch?: string | null;
    outcome?: string | null;
  } | null;
  ci?: { low: number | null; high: number | null } | null;
  method?: string | null;
  fdrLayer?: string | null;
  analysisId?: string | null;
  confidence: { level: 'normal' | 'degraded' | 'unknown'; reasons: string[] };
}

/** What an entity/neighbourhood query actually searched. A zero result may
 *  only be called "no relation" when this block says both directions and the
 *  target modalities were covered. */
export interface EvidenceSearched {
  direction: EvidenceQueryDirection;
  modalities: string[];
  total: number | null;
  returned: number | null;
  limit: number | null;
  offset: number | null;
}

/** Read-only coverage of this published card, independently of its selected
 * relations. Unknown native counts remain null; zero remains a real count. */
export interface RelationCoverageReading {
  matched: number | null;
  returned: number | null;
  published: number | null;
  reason: string | null;
  source: { queryCallId: string; publicationCallId: string; datasetVersion: string; params: Record<string, unknown> } | null;
}

/** Phase 1 keeps only the id/revision/three-state placeholder; the full ledger
 *  is Phase 3. */
export interface EvidenceHypothesisRef {
  id: string;
  revision: number | null;
  status: 'supported' | 'refuted' | 'inconclusive' | 'not_run';
}

export interface EvidenceDiffEntry {
  path: string;
  before: unknown;
  after: unknown;
}

export type EvidenceStaleness = 'current' | 'stale' | 'unknown';

export interface EvidenceSubject {
  type?: string;
  id?: string;
  label?: string | null;
}

export interface EvidencePair {
  src?: EvidenceSubject;
  dst?: EvidenceSubject;
}

/** Where a validated evidence record came from. Kept with the snapshot so a
 *  later deterministic check can compare it with the current dataset. */
export interface EvidenceProvenance {
  /** Explicit archived provenance only; the base never infers a reference genome. */
  genomeVersion?: string | null;
  /** Native investigation publication; separate from the scientific envelope. */
  research?: {
    protocol: 'investigation.v1'; taskId: string; requestId: string; userMessageId: string;
    stepId: string; publicationCallId: string; inputCallIds: string[]; scopeDigest: string;
    turnSeq: number; publicationCallSeq: number; publicationResultSeq: number; explanation?: ResearchExplanationChoice;
  };
  datasetVersion?: string;
  condition?: string | null;
  analysisId?: string | null;
  hypothesisId?: string | null;
  hypothesisRevision?: number | null;
  split?: string | null;
  pair?: EvidencePair;
  tool?: string;
  sessionId?: string;
  turn?: number | null;
  /** Which branch produced the turn, when it was not the session's main line
   *  (a delegated subagent run). */
  branch?: string | null;
  itemIds?: string[];
  staleness?: EvidenceStaleness;
  /** Static sample loaded from a committed fixture, not a validated agent
   *  answer. The validation inspector hides freshness checks and replays. */
  fixture?: boolean;
}

export type EvidenceValidationState = 'validated' | 'repaired' | 'failed';

export interface EvidenceAttempt {
  index: number;
  ok: boolean;
  code?: string | null;
  message?: string | null;
  raw: string;
  /** The rejected answer, parsed from the `submit_answer` tool-call input.
   *  Without it a repaired turn cannot be audited. */
  attemptedAnswer?: Record<string, any> | null;
  /** JSON-path edits between this attempt and the first accepted answer. */
  diff?: EvidenceDiffEntry[];
}

export interface EvidenceValidation {
  state: EvidenceValidationState;
  attempts: EvidenceAttempt[];
}

/** UI-level evidence envelope. The wire answer contract stays unchanged;
 *  the adapter maps a validated envelope into this shape and a renderer
 *  registry selects the panel by `kind`. */
export interface EvidenceRecord {
  id: string;
  kind: EvidenceKind;
  schemaVersion: number;
  datasetVersion?: string;
  condition?: string | null;
  subject?: EvidenceSubject;
  payload: Record<string, any>;
  provenance: EvidenceProvenance;
  validation?: EvidenceValidation;
  summary: string;
  narration?: string;
  caveats?: string[];
  raw?: string;
  /** Statistical projection (see EvidenceStats); renders read this, never the
   *  raw payload, so a new answer shape cannot silently change a label. */
  stats?: EvidenceStats;
  /** Content identity of the finding, shared by every turn that re-answers the
   *  same subject/condition/analysis. Never used as a React key: distinct
   *  turns keep distinct `id`s and are grouped by this key in the UI. */
  findingKey?: string;
  /** 1-based turn index inside the source session, when known. */
  turn?: number | null;
  /** Non-turn branch identity (e.g. the delegated subagent run). */
  branch?: string | null;
  /** How many native answer submission attempts this capture recorded (0 for fixtures and
   *  records without validation metadata). */
  attemptCount?: number;
  /** Readable names; an absent label shows the ID plus `label missing`. */
  labels?: { src?: string | null; dst?: string | null };
  queryDirection?: EvidenceQueryDirection | null;
  searched?: EvidenceSearched;
  hypothesis?: EvidenceHypothesisRef | null;
  /** Derived from provenance.fixture only; never guessed from the payload. */
  fixture?: boolean;
  /** When the adapter captured this record (ISO). */
  capturedAt?: string | null;
  /** Additive answer-envelope figure declaration (ADR 0015); absent on
   *  fixtures and old records. The Workbench renders it deterministically. */
  figureSpec?: import('../figures/types.ts').FigureSpec | null;
}

/** Ticket-55 payloads. Fields are optional because a live answer may omit a
 *  run that never happened; the panel renders those as `not_run`. */
export interface ModuleStabilityPairPayload {
  scope: 'pair';
  pair?: EvidencePair;
  pair_id?: string;
  condition?: string | null;
  module_label?: string;
  selection?: string;
  hub_excluded?: boolean | null;
  split?: string | null;
  discovery_rho?: number | null;
  holdout_rho?: number | null;
  ci_low?: number | null;
  ci_high?: number | null;
  holdout_p?: number | null;
  q_value?: number | null;
  status?: 'stable' | 'inconclusive' | 'unstable' | null;
  reason?: string | null;
  missing?: string[];
  n_discovery?: number | null;
  n_holdout?: number | null;
  family_unit?: string;
  /** The pre-registered decision rule, copied from the report. Absent
   *  means the report did not record it. */
  decision?: { alpha?: number | null; min_effect?: number | null; min_n?: number | null } | null;
}

export interface ModuleStabilityPairRow {
  pair_id?: string;
  src_id?: string;
  dst_id?: string;
  selection?: string;
  discovery_rho?: number | null;
  holdout_rho?: number | null;
  q_value?: number | null;
  status?: string | null;
  reason?: string | null;
}

export interface ModuleStabilityModulePayload {
  scope: 'module';
  condition?: string | null;
  module_label?: string;
  dataset_version?: string | null;
  tested?: number;
  stable?: number;
  inconclusive?: number;
  unstable?: number;
  stable_rate?: number | null;
  core_stable?: number;
  random_stable?: number;
  gate?: 'pass' | 'fail' | 'not_run';
  gate_arm?: string;
  gate_detail?: Record<string, unknown>;
  control_false_positive_rate?: number | null;
  control_n?: number | null;
  q_range?: [number | null, number | null] | null;
  family_label?: string;
  family_unit?: string;
  family_size?: number;
  missing?: string[];
  pairs?: ModuleStabilityPairRow[];
  decision?: { alpha?: number | null; min_effect?: number | null; min_n?: number | null } | null;
}

export type ModuleStabilityPayload = ModuleStabilityPairPayload | ModuleStabilityModulePayload;
