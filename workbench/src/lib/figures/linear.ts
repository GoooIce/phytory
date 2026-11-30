import type { EvidenceRecord } from '../evidence/types.ts';

export interface ReportedVariant {
  source_row: number; snps: string; chr: number; bp: number;
  statistic: number; pvalue: number; reported_fdr: number; beta: number; pair_rows: number;
}
export interface LinearReport {
  schema_version: 'linear-reported/1'; source_id: 'linear'; mode: 'reported'; coverage: 'reported_only';
  dataset_version: string; condition: 'ln' | 'nn'; phenotype: { type: 'gene'; id: string };
  analysis_id: string; as_of: string; notice: string;
  source: { filename: string; sha256: string; rows: number; genes: number; bytes: number; condition_basis: 'filename' };
  metadata: Record<string, null>; missing: string[]; duplicate_policy: 'preserve_source_rows';
  total: number; limit: number; offset: number; rows: ReportedVariant[];
}

export function linearFromRecord(record: EvidenceRecord): LinearReport | null {
  const payload = record.payload;
  return record.kind === 'tool_result' && payload.tool === 'query_gwas'
    && payload.data?.schema_version === 'linear-reported/1' && payload.data?.source_id === 'linear'
    ? payload.data as LinearReport : null;
}
