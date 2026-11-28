import type { EvidenceRecord } from '../evidence/types.ts';
import type { ManhattanBin } from './manhattan.ts';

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

export function linearBins(report: LinearReport): ManhattanBin[] {
  return report.rows.map((r) => ({ chr: r.chr, start: r.bp, end: r.bp,
    bin_id: `${r.snps}:row${r.source_row}`, lead_snp: r.snps, min_p: r.pvalue,
    beta: r.beta, n_bin: 1, n_tested_bin: null }));
}

/** Export only the visible page; scientific columns retain source precision. */
export function linearCsv(report: LinearReport): string {
  const prefix = ['source_id', 'analysis_id', 'source_sha256', 'dataset_version', 'condition', 'gene',
    'coverage', 'reported_total', 'page_offset', 'page_limit', 'missing_metadata'];
  const columns: Array<keyof ReportedVariant> = ['source_row', 'snps', 'chr', 'bp', 'statistic', 'pvalue', 'reported_fdr', 'beta', 'pair_rows'];
  const quote = (value: unknown) => `"${String(value).replaceAll('"', '""')}"`;
  return [prefix.concat(columns).join(','), ...report.rows.map((row) => [report.source_id,
    report.analysis_id, report.source.sha256, report.dataset_version, report.condition, report.phenotype.id,
    report.coverage, report.total, report.offset, report.limit, report.missing.join('|'),
    ...columns.map((key) => row[key])].map(quote).join(','))].join('\r\n') + '\r\n';
}
