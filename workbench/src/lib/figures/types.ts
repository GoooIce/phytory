// Figure declaration types shared by the Workbench projections and the two
// renderers. This mirrors the answer-envelope contract in ADR 0015; it is not
// a second contract. The Python and JavaScript adapters remain authoritative.

export type FigureChartType =
  | 'forest'
  | 'variant_track'
  | 'manhattan'
  | 'locuszoom'
  | 'qq'
  | 'evidence_matrix'
  | 'distribution'
  | 'heatmap'
  | 'dotplot'
  | 'evidence_graph';

export type FigureCoverage =
  | 'full_scan'
  | 'scan_summary'
  | 'significant_only'
  | 'reported_only'
  | 'not_recorded';

export interface FigureDataRef {
  dataset_version: string;
  evidence_ids?: string[] | null;
  analysis_id?: string | null;
  as_of: string;
  coverage: FigureCoverage;
  content_sha256: string;
  p_distribution?: boolean;
  ld_panel?: boolean;
  gene_track?: 'present' | 'not_recorded';
  node_count?: number;
}

export interface FigureEncoding {
  x?: string;
  x2?: string;
  y?: string;
  y2?: string;
  color?: string;
  size?: string;
  shape?: string;
  alpha?: string;
  line_width?: string;
  label?: string;
  facet?: string;
  order?: string;
  aggregation?: string;
  scale?: string;
}

export interface FigureEffect {
  value: number;
  ci_low: number;
  ci_high: number;
  unit: string;
}

export interface FigureStat {
  n: number | null;
  threshold: number | null;
  threshold_method:
    | 'bonferroni_meff'
    | 'permutation'
    | 'fdr_bh'
    | 'none'
    | 'not_applicable';
  effect?: FigureEffect;
  environment_count?: number;
  maf?: number;
}

export interface FigureUncertainty {
  status: 'supported' | 'refuted' | 'inconclusive' | 'not_recorded';
  level: 'high' | 'medium' | 'low' | 'not_recorded';
  reason: string;
  missing: string[];
}

export interface FigureSpec {
  schema_version: 'figure-spec/1';
  fig_id: string;
  chart_type: FigureChartType;
  data_ref: FigureDataRef;
  encoding: FigureEncoding;
  stat: FigureStat;
  uncertainty: FigureUncertainty;
  read_hint: string;
  alt_text: string;
  spec_hash: string;
  caveats: string[];
}

export type FigureDecision = 'keep' | 'drop' | 'verify' | 'unknown';

export interface FigureRow {
  id: string;
  recordedId?: string | null;
  candidate: string;
  effect: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  unit: string;
  n: number | null;
  maf: number | null;
  environment: string | null;
  decision: FigureDecision;
  status: string | null;
  note: string | null;
  thresholdMethod: string | null;
}

export interface ForestProjection {
  rows: FigureRow[];
  source: 'entity_relations' | 'evidence_bundle' | 'query_gwas' | 'figure_spec' | 'none';
  coverage: FigureCoverage;
  title: string;
  searched: string | null;
  missing: string[];
}

export interface FigureValidation {
  ok: boolean;
  errors: string[];
}
