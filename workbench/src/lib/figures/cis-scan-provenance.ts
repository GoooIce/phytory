import { getDomainCisProvenanceValidator } from '../domain-extensions.ts';

export const CIS_RUN_ID = /^cis-[0-9a-f]{32}$/;
export const CIS_OUTPUT_HASH = /^[0-9a-f]{64}$/;

export interface CisScanWindow {
  start: number;
  end: number;
}

export interface CisScanTestedRange extends CisScanWindow {
  count: number;
}

export interface CisScanProvenance {
  run_id: string;
  analysis_source: 'cis_eqtl';
  gene_id: string;
  condition: string;
  dataset_version: string;
  reference_assembly: string;
  method: string;
  chr: number;
  tss: number;
  window: CisScanWindow;
  tested_range: CisScanTestedRange;
  n_eff: number;
  output_sha256: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const integer = (value: unknown, min = 1): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min;

const span = (value: unknown): value is CisScanWindow =>
  isRecord(value) && integer(value.start) && integer(value.end) && value.start <= value.end;

export function decodeCisScanProvenance(value: unknown): CisScanProvenance | null {
  if (!isRecord(value)) return null;
  const {
    run_id,
    analysis_source,
    gene_id,
    condition,
    dataset_version,
    reference_assembly,
    method,
    chr,
    tss,
    window: win,
    tested_range,
    n_eff,
    output_sha256,
  } = value;
  if (
    typeof run_id !== 'string' || !CIS_RUN_ID.test(run_id)
    || typeof output_sha256 !== 'string' || !CIS_OUTPUT_HASH.test(output_sha256)
    || analysis_source !== 'cis_eqtl'
    || typeof reference_assembly !== 'string' || !reference_assembly.trim()
    || typeof gene_id !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(gene_id)
    || typeof condition !== 'string' || !condition.trim()
    || typeof dataset_version !== 'string' || !dataset_version.trim()
    || typeof method !== 'string' || !method.trim()
    || !integer(chr)
    || !integer(tss)
    || !span(win)
    || !span(tested_range)
    || tss < win.start || tss > win.end
    || tested_range.start < win.start || tested_range.end > win.end
    || !isRecord(tested_range) || !integer(tested_range.count)
    || !integer(n_eff)
  ) {
    return null;
  }

  const validator = getDomainCisProvenanceValidator();
  if (validator && !validator(value)) {
    return null;
  }

  return {
    run_id,
    analysis_source,
    gene_id,
    condition,
    dataset_version,
    reference_assembly,
    method,
    chr,
    tss,
    window: { start: win.start, end: win.end },
    tested_range: { start: tested_range.start, end: tested_range.end, count: tested_range.count },
    n_eff,
    output_sha256,
  };
}

/** The provenance is optional on older results. When present it binds the envelope. */
export function cisProvenanceMatchesResult(
  result: unknown,
  { allowFixture = false }: { allowFixture?: boolean } = {},
): boolean {
  if (result == null || !isRecord(result) || !Object.hasOwn(result, 'provenance')) return true;
  const run = decodeCisScanProvenance(result.provenance);
  const rawProv = isRecord(result.provenance) ? result.provenance : null;
  const phenotype = isRecord(result.phenotype) ? result.phenotype : null;
  return !!run
    && !!rawProv
    && (!Object.hasOwn(rawProv, 'fixture') || (allowFixture && rawProv.fixture === true))
    && phenotype?.type === 'gene'
    && phenotype?.id === run.gene_id
    && result.condition === run.condition
    && result.dataset_version === run.dataset_version
    && result.n_eff === run.n_eff
    && result.source_sha256 === run.output_sha256
    && (!Object.hasOwn(result, 'analysis_id') || result.analysis_id === run.run_id)
    && (result.mode !== 'summary' || result.n_tested === run.tested_range.count);
}
