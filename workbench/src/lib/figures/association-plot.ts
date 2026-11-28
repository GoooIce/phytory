import { decodeCisScanProvenance, cisProvenanceMatchesResult,
  type CisScanProvenance } from './cis-scan-provenance.ts';
import type { AbsenceCause } from '../evidence/absence.ts';
import type { ManhattanBin } from './manhattan.ts';
import type { QQQuantiles } from '../../figures/QQPlot.tsx';
import { locateLoadedEvidence, type LoadedEvidenceReference } from '../research-evidence-locator.ts';

export interface AssociationQuery {
  type: string;
  id: string;
  condition: string;
  bin: string;
  datasetVersion?: string | null;
  run?: Pick<CisScanProvenance, 'run_id' | 'output_sha256'>;
  analysisSource?: 'registry' | 'cis_eqtl';
}

export type AssociationRead = { kind: 'received'; value: unknown } |
  { kind: 'absent' | 'stale' | 'failed'; detail?: string };

export function receivedScan(value: unknown): AssociationRead {
  return value === null ? { kind: 'absent' } : { kind: 'received', value };
}

export interface AssociationIssue {
  cause: AbsenceCause;
  detail: string;
}

export interface AssociationVariant {
  entity?: { type?: string; id?: string };
  evidence?: Record<string, unknown>;
  confidence?: Record<string, unknown>;
}

interface AssociationRecord {
  coverage: 'scan_summary' | 'significant_only';
  datasetVersion: string;
  provenance: CisScanProvenance | null;
  sourceHash: string | null;
  analysisId: string | null;
  effectiveN: number | null;
  thresholdP: number | null;
  total: number | null;
  truncated: boolean;
  bins: ManhattanBin[];
  rowPositions: ReadonlyMap<string, number>;
  asOf: string | null;
  powerNotice: string | null;
  fixture: boolean;
}

interface VerifiedSummary extends AssociationRecord {
  nTested: number | null;
  lambdaGc: number | null;
  quantiles: QQQuantiles | undefined;
}

interface VerifiedSignificant extends AssociationRecord {
  variants: AssociationVariant[];
}

interface AssociationResult<T> {
  record: T | null;
  issue: AssociationIssue | null;
}

export interface AssociationFigure extends AssociationRecord {
  chartType: 'manhattan' | 'variant_track';
  title: string;
}

export interface AssociationProjection {
  state: 'settled';
  query: AssociationQuery;
  summary: AssociationResult<VerifiedSummary>;
  significant: AssociationResult<VerifiedSignificant>;
  plot: AssociationFigure | null;
  observed: AssociationRecord | null;
  qq: { quantiles: QQQuantiles | undefined; lambdaGc: number | null; reason: string | null };
  conflict: AssociationIssue | null;
  issues: AssociationIssue[];
}

interface PendingAssociationReading {
  state: 'awaiting_input' | 'loading';
  query: AssociationQuery;
  message: string;
}

export type AssociationReading = PendingAssociationReading | AssociationProjection;

export function pendingAssociationReading(query: AssociationQuery): PendingAssociationReading {
  return query.run || query.id.trim()
    ? { state: 'loading', query, message: '正在读取 GWAS 结果' }
    : { state: 'awaiting_input', query, message: '请输入表型 ID' };
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value : null;
const number = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const count = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const pvalue = (value: unknown): value is number => typeof value === 'number' && value >= 0 && value <= 1;
const SNP_ID = /^chr([1-9]|10)_(\d+)$/;
const BIN_WIDTH_BP = new Map([['50kb', 50_000], ['100kb', 100_000], ['1mb', 1_000_000]]);
const issue = (cause: AbsenceCause, detail: string): AssociationIssue => ({ cause, detail });
const invalid = (detail: string) => issue('identity_mismatch', detail);

function validQuantiles(value: unknown): QQQuantiles | undefined {
  if (!isRecord(value)) return;
  const { q, neg_log10_p: p } = value;
  if (!Array.isArray(q) || !Array.isArray(p) || q.length < 2 || q.length !== p.length) return;
  if (!q.every((rank, index) => pvalue(rank) && (index === 0 || rank > q[index - 1]))
    || !p.every((point, index) => number(point) !== undefined && point >= 0 && (index === 0 || point >= p[index - 1]))) return;
  return { q, neg_log10_p: p };
}

function sourceIssue(read: Exclude<AssociationRead, { kind: 'received' }>, summary: boolean) {
  const subject = summary ? '扫描摘要' : '显著位点';
  if (read.kind === 'stale') return issue('version_mismatch', `${subject}与当前数据版本不匹配${read.detail ? ` · ${read.detail}` : ''}`);
  if (read.kind === 'failed') return issue('api_error', `${subject}读取失败${read.detail ? ` · ${read.detail}` : ''}`);
  const missing = summary ? '缺少扫描摘要' : '缺少显著位点记录';
  return issue(summary ? 'not_generated' : 'no_record', read.detail ? `${missing} · ${read.detail}` : missing);
}

function recordIdentity(value: Record<string, unknown>, query: AssociationQuery, provenance: CisScanProvenance | null) {
  if (query.datasetVersion && query.datasetVersion !== value.dataset_version) {
    return issue('version_mismatch', 'GWAS 记录与当前条件、表型、版本或图形覆盖不匹配');
  }
  const phenotype = value.phenotype;
  if (value.condition !== query.condition || !text(value.dataset_version) || !isRecord(phenotype)
    || phenotype.type !== query.type || phenotype.id !== query.id || !cisProvenanceMatchesResult(value, { allowFixture: true })
    || (query.analysisSource && (provenance?.analysis_source ?? 'registry') !== query.analysisSource)) {
    return invalid('GWAS 记录与当前条件、表型、版本或图形覆盖不匹配');
  }
  if (query.run && (query.run.run_id !== provenance?.run_id || query.run.output_sha256 !== provenance.output_sha256)) {
    return invalid('读回记录与原引用的运行 ID 或输出哈希不匹配');
  }
  return null;
}

function variantBin(value: unknown): ManhattanBin | null {
  if (!isRecord(value) || !isRecord(value.entity) || !isRecord(value.evidence)) return null;
  const id = text(value.entity.id);
  const match = id && SNP_ID.exec(id);
  if (!id || !match || value.entity.type !== 'variant' || !pvalue(value.evidence.p_raw)) return null;
  const bp = Number(match[2]);
  if (!Number.isSafeInteger(bp) || bp < 1) return null;
  return { chr: Number(match[1]), start: bp, end: bp, bin_id: id, lead_snp: id,
    min_p: value.evidence.p_raw, beta: number(value.evidence.stat_value), se: number(value.evidence.se),
    maf: number(value.evidence.maf), n_bin: null, n_tested_bin: null };
}

function summaryBin(value: unknown, width: number): ManhattanBin | null {
  if (!isRecord(value)) return null;
  const { chr, start, end, bin_id, lead_snp, min_p } = value;
  if (typeof chr !== 'number' || count(chr) === null || chr < 1 || chr > 10
    || typeof start !== 'number' || count(start) === null || start < 1
    || typeof end !== 'number' || count(end) === null || end - start + 1 !== width || (start - 1) % width !== 0
    || bin_id !== `chr${chr}:${start}-${end}` || typeof lead_snp !== 'string' || !pvalue(min_p)) return null;
  const lead = SNP_ID.exec(lead_snp);
  const bp = Number(lead?.[2]);
  if (Number(lead?.[1]) !== chr || !Number.isSafeInteger(bp) || bp < start || bp > end) return null;
  const beta = number(value.beta), se = number(value.se), maf = number(value.maf);
  // Most large valid reads already have precisely this shape. Reuse their rows.
  if (beta === value.beta && se === value.se && maf === value.maf && count(value.n_bin) === value.n_bin
    && count(value.n_tested_bin) === value.n_tested_bin) return value as unknown as ManhattanBin;
  return { chr, start, end, bin_id, lead_snp, min_p, beta, se, maf,
    n_bin: count(value.n_bin), n_tested_bin: count(value.n_tested_bin) } as ManhattanBin;
}

function runPosition(bin: ManhattanBin, provenance: CisScanProvenance | null): boolean {
  if (!provenance) return true;
  const match = SNP_ID.exec(bin.lead_snp);
  const bp = Number(match?.[2]);
  return bin.chr === provenance.chr && Number(match?.[1]) === bin.chr && bp >= bin.start && bp <= bin.end
    && bp >= provenance.tested_range.start && bp <= provenance.tested_range.end;
}

function verifiedRecord(read: AssociationRead, query: AssociationQuery, summary: true): AssociationResult<VerifiedSummary>;
function verifiedRecord(read: AssociationRead, query: AssociationQuery, summary: false): AssociationResult<VerifiedSignificant>;
function verifiedRecord(read: AssociationRead, query: AssociationQuery, summary: boolean): AssociationResult<VerifiedSummary | VerifiedSignificant> {
  if (read.kind !== 'received') return { record: null, issue: sourceIssue(read, summary) };
  const value = read.value;
  if (!isRecord(value)) return { record: null, issue: invalid('读回记录格式无法核对') };
  const provenance = decodeCisScanProvenance(value.provenance);
  const mismatch = recordIdentity(value, query, provenance);
  if (mismatch) return { record: null, issue: mismatch };
  const width = BIN_WIDTH_BP.get(query.bin);
  if (summary && (value.mode !== 'summary' || value.bin !== query.bin || !width || value.coverage !== 'scan_summary')) {
    return { record: null, issue: invalid('扫描摘要的分箱或覆盖不匹配') };
  }
  if (!summary && value.coverage !== undefined && value.coverage !== 'significant_only') {
    return { record: null, issue: invalid('显著位点记录的覆盖不匹配') };
  }
  const rows = summary ? value.bins : value.variants;
  if (!Array.isArray(rows)) return { record: null, issue: invalid('读回记录没有可核对的行集合') };
  const bins: ManhattanBin[] = [];
  const rowPositions = new Map<string, number>();
  for (const row of rows) {
    const bin = width && summary ? summaryBin(row, width) : variantBin(row);
    if (!bin || !runPosition(bin, provenance)) return { record: null, issue: invalid('记录包含无法核对的位点坐标、行身份或 p 值') };
    if (rowPositions.has(bin.bin_id)) return { record: null, issue: invalid(`记录包含重复的行 ID ${bin.bin_id}`) };
    rowPositions.set(bin.bin_id, bins.length);
    bins.push(bin);
  }
  const total = count(summary ? value.n_bins : value.total);
  if (total !== null && total < bins.length) return { record: null, issue: invalid('已加载行数超过记录总数') };
  const thresholds = value.thresholds as { bonferroni?: { p?: unknown } } | null | undefined;
  const threshold = thresholds?.bonferroni?.p;
  const rowIssue = bins.length ? null : total === 0 ? issue('recorded_empty', summary ? '扫描摘要已记录为空' : '显著位点已记录为空')
    : issue('no_record', summary ? '扫描摘要没有可读回的分箱' : '显著位点没有可读回的行');
  const base: AssociationRecord = {
    coverage: summary ? 'scan_summary' : 'significant_only',
    datasetVersion: value.dataset_version as string,
    provenance,
    sourceHash: text(value.source_sha256),
    analysisId: text(value.analysis_id) ?? provenance?.run_id ?? null,
    effectiveN: count(value.n_eff) || null,
    thresholdP: pvalue(threshold) && threshold !== 0 ? threshold : null,
    total, truncated: total !== null && total > bins.length, bins, rowPositions,
    asOf: text(value.as_of), powerNotice: text(value.power_notice), fixture: isRecord(value.provenance) && value.provenance.fixture === true,
  };
  const record = summary
    ? { ...base, nTested: count(value.n_tested), lambdaGc: number(value.lambda_gc) ?? null, quantiles: validQuantiles(value.p_quantiles) }
    : { ...base, variants: rows as AssociationVariant[] };
  return { record, issue: rowIssue };
}

/** Publishes one result from the two settled reads. Neither renderer chooses a chart. */
export function projectAssociation(query: AssociationQuery, summaryRead: AssociationRead, significantRead: AssociationRead): AssociationProjection {
  const summary = verifiedRecord(summaryRead, query, true);
  let significant = verifiedRecord(significantRead, query, false);
  const scan = summary.record, variants = significant.record;
  const conflict = !query.datasetVersion && scan && variants && scan.datasetVersion !== variants.datasetVersion
    ? issue('version_mismatch', '两路记录的数据版本冲突，请重新读取') : null;
  if (scan && variants && (scan.provenance?.run_id !== variants.provenance?.run_id
    || scan.provenance?.output_sha256 !== variants.provenance?.output_sha256)) {
    significant = { record: null, issue: invalid('显著位点与扫描摘要的运行 ID 或输出哈希不匹配') };
  } else if (summaryRead.kind === 'stale' && !query.datasetVersion && !query.run && variants) {
    significant = { record: null, issue: issue('version_mismatch', '无法核对显著位点版本') };
  }
  const main = conflict ? null : scan?.bins.length ? scan : significant.record?.bins.length ? significant.record : null;
  const chartType = main?.coverage === 'scan_summary' ? 'manhattan' : 'variant_track';
  const plot: AssociationFigure | null = main ? { ...main, chartType,
    title: `${query.id} · ${query.condition} · ${chartType === 'manhattan' ? query.bin : '显著位点'}`,
  } : null;
  const quantiles = conflict ? undefined : scan?.quantiles;
  const qq = { quantiles, lambdaGc: quantiles ? scan?.lambdaGc ?? null : null,
    reason: quantiles ? null : conflict?.detail ?? (scan ? '扫描摘要的有效 p 值分位数未记录' : summary.issue?.detail ?? '缺少扫描摘要') };
  const issues = [conflict, summary.issue, significant.issue].filter((value): value is AssociationIssue => value !== null);
  return { state: 'settled', query, summary, significant, plot, observed: conflict ? null : main ?? scan ?? significant.record, qq, conflict, issues };
}

export function associationOwner(query: AssociationQuery, plot: AssociationFigure, readId: string): string {
  return JSON.stringify([readId, query.type, query.id, query.condition, query.bin, plot.datasetVersion, plot.coverage,
    plot.provenance?.analysis_source ?? 'registry', plot.provenance?.run_id, plot.sourceHash,
  ]);
}

export function locateAssociationRow(reference: LoadedEvidenceReference, owner: string, plot: AssociationFigure) {
  return locateLoadedEvidence(reference, owner, id => {
    const index = plot.rowPositions.get(id);
    return index === undefined ? undefined : plot.bins[index];
  });
}
