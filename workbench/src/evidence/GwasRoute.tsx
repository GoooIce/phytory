import { useEffect, useMemo, useRef, useState } from 'react';

import { CIS_RUN_ID, CIS_OUTPUT_HASH, decodeCisScanProvenance,
  type CisScanProvenance } from '../lib/figures/cis-scan-provenance.ts';
import { getDomainApiBase } from '../lib/domain-extensions.ts';
import { AssociationFigureView, type AssociationSelection } from '../figures/AssociationFigureView.tsx';
import { ForestPlot } from '../figures/ForestPlot.tsx';
import { NegativePanel } from '../figures/NegativePanel.tsx';
import { QQPlot } from '../figures/QQPlot.tsx';
import { AbsenceNote } from './AbsenceNote.tsx';
import { LinearAssociationsView } from './LinearAssociationsView.tsx';
import { gwasRowsFromVariants, negativeSummary } from '../lib/figures/forest.ts';
import { associationOwner, locateAssociationRow, pendingAssociationReading, projectAssociation, receivedScan,
  type AssociationProjection, type AssociationQuery, type AssociationRead } from '../lib/figures/association-plot.ts';
import type { ForestProjection } from '../lib/figures/types.ts';
import { ResearchPreview } from '../canvas/ResearchPreview.tsx';
import { previewGwas } from '../lib/research-preview.ts';
import type { LoadedEvidenceReference } from '../lib/research-evidence-locator.ts';
import { DEFAULT_GWAS_READING, GWAS_TYPES, GWAS_CONDITIONS, GWAS_BINS, type GwasReading } from '../lib/ui-slice.ts';
import { datasetVersion } from '../lib/host-bridge.ts';
import { useWorkbench } from '../store.ts';

type ArchiveReference = Pick<CisScanProvenance, 'run_id' | 'output_sha256'>;

interface SummaryRow {
  condition: string;
  entity_type: string;
  entity_id: string;
  dataset_version: string | null;
  coverage: string | null;
  n_tested: number | null;
  lambda_gc: number | null;
  as_of: string | null;
  provenance: CisScanProvenance | null;
}

interface SummaryIndex {
  generation: number;
  items: SummaryRow[];
  version: string | null;
  available: boolean;
  error: boolean;
}

interface GwasLocus {
  region: { chr: number; start: number; end: number };
  lead_snp: string;
  variants: Array<{ id: string; chr: number; bp: number; maf: number | null; r2: number | null; n: number }>;
  ld_panel: boolean;
  gene_track: 'present' | 'not_recorded';
  gene_track_reason?: string;
  method: string;
  n_materials: number;
  truncated: boolean;
}

function isRecord(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

async function readAssociation(url: string, archived: boolean, signal: AbortSignal): Promise<AssociationRead> {
  try {
    const response = await fetch(url, { credentials: 'same-origin', signal });
    if (response.ok) return receivedScan(await response.json());
    const body: unknown = await response.json().catch(() => null);
    const info = isRecord(body) && isRecord(body.detail) ? body.detail : isRecord(body) ? body : {};
    const code = typeof info.code === 'string' ? info.code : '';
    const detail = typeof info.message === 'string' ? info.message : typeof info.error === 'string' ? info.error : 'HTTP ' + response.status;
    if (response.status === 404) return { kind: 'absent', detail: archived ? '归档缺失 · ' + detail : detail };
    if (response.status === 409 && !archived && code === 'GWAS_SUMMARY_STALE') {
      return { kind: 'stale', detail };
    }
    return { kind: 'failed', detail: archived && response.status === 409 ? '归档身份或输出哈希核对失败 · ' + detail : detail };
  } catch (error) {
    return { kind: 'failed', detail: error instanceof Error ? error.message : String(error) };
  }
}

function LocusPanel({ locus }: { locus: GwasLocus }) {
  const rows = [...locus.variants]
    .sort((a, b) => (b.r2 ?? -1) - (a.r2 ?? -1))
    .slice(0, 10);
  return (
    <div className="wb-gwas-ld" data-gwas-ld="">
      <div className="wb-gwas-ld-head">
        LD r² to {locus.lead_snp} · n {locus.n_materials} · gene track {locus.gene_track}
      </div>
      <ul>
        {rows.map((variant) => (
          <li key={variant.id} data-gwas-ld-row={variant.id}>
            <span className="wb-gwas-ld-name">{variant.id}</span>
            <span className="wb-gwas-ld-track" aria-hidden="true">
              <span
                className="wb-gwas-ld-bar"
                style={{ width: `${Math.round(Math.max(0, Math.min(1, variant.r2 ?? 0)) * 100)}%` }}
              />
            </span>
            <span className="wb-gwas-ld-value">
              {variant.r2 === null ? 'not_recorded' : variant.r2.toFixed(3)}
              {' · '}n {variant.n}
            </span>
          </li>
        ))}
      </ul>
      {locus.truncated ? <div className="wb-gwas-ld-note">区域超过 500 个变异；只加载前 500。</div> : null}
      {locus.gene_track === 'not_recorded' ? (
        <div className="wb-gwas-ld-note">{locus.gene_track_reason ?? 'gene track not_recorded'}</div>
      ) : null}
      <div className="wb-gwas-ld-note">图上只标 r² 最高的 10 个变异。</div>
    </div>
  );
}

export function GwasRoute() {
  const [source, setSource] = useState('registry');
  return <div className="wb-gwas-route" data-gwas-scroll="">
    <div className="wb-gwas wb-gwas-source"><label>分析来源 <select aria-label="分析来源" value={source} onChange={(event) => setSource(event.target.value)}>
      <option value="registry">现有 GCTA 扫描</option><option value="linear">LINEAR 来源报告</option>
    </select></label></div>
    {source === 'linear' ? <LinearAssociationsView /> : <RegistryGwasView />}
  </div>;
}

function RegistryGwasView() {
  const originalPlot = useRef<HTMLDivElement>(null);
  const reading = useWorkbench(state => state.reading.gwas) ?? DEFAULT_GWAS_READING;
  const { type, id, condition, bin } = reading;
  const [archive, setArchive] = useState<ArchiveReference | null>(null);
  const [runInput, setRunInput] = useState('');
  const [hashInput, setHashInput] = useState('');
  const [archiveIssue, setArchiveIssue] = useState('');
  const [reload, setReload] = useState(0);
  const [queryRevision, setQueryRevision] = useState(0);
  const [index, setIndex] = useState<SummaryIndex | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; result: AssociationProjection } | null>(null);
  const [selection, setSelection] = useState<{ owner: string; rowId: string; reveal?: number } | null>(null);
  const [locationIssue, setLocationIssue] = useState<{ key: string; text: string } | null>(null);
  const [locusRead, setLocusRead] = useState<{ key: string; rowId: string; value: GwasLocus | null; pending: boolean } | null>(null);
  const locusController = useRef<AbortController | null>(null);

  const selectReading = (changes: Partial<GwasReading>) => {
    setArchive(null);
    useWorkbench.getState().rememberReading({ gwas: { ...reading, ...changes } });
    setQueryRevision(value => value + 1);
  };
  const indexReady = index?.generation === reload;
  const indexedRun = useMemo(() => {
    if (!indexReady || type !== 'gene' || !id.trim() || !index) return undefined;
    return index.items.filter(row => row.entity_id === id && row.condition === condition
      && row.provenance?.dataset_version === index.version)
      .sort((a, b) => (b.as_of ?? '').localeCompare(a.as_of ?? ''))[0]?.provenance;
  }, [index, indexReady, type, id, condition]);
  const query = useMemo<AssociationQuery>(() => ({
    type, id, condition, bin, datasetVersion: archive ? null : index?.version ?? null,
    ...(archive || indexedRun ? { run: (archive ?? indexedRun)!, analysisSource: 'cis_eqtl' } : {}),
  }), [type, id, condition, bin, index?.version, archive, indexedRun]);
  const key = JSON.stringify([query, queryRevision, reload, archive !== null]);
  const scan = useMemo(() => loaded?.key === key ? loaded.result : pendingAssociationReading(query), [loaded, key, query]);
  const result = scan.state === 'settled' ? scan : null;
  const awaitingInput = scan.state === 'awaiting_input';
  const scope = scan.query;
  const plot = result?.plot;
  const plotOwner = plot ? associationOwner(scope, plot, key) : null;
  const selectedId = selection?.owner === plotOwner ? selection?.rowId ?? null : null;
  const selectedIndex = selectedId && plot ? plot.rowPositions.get(selectedId) : undefined;
  const selected = plot && selectedIndex !== undefined ? plot.bins[selectedIndex] : null;
  const stable = useRef({ plot, plotOwner, key, selectedId });
  stable.current = { plot, plotOwner, key, selectedId };
  const reveal = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    const read = async () => {
      const apiBase = getDomainApiBase();
      if (!apiBase) {
        setIndex({ generation: reload, items: [], version: null, error: false, available: false });
        return;
      }
      const gwasApi = `${apiBase}/gwas`;
      let items: SummaryRow[] = [], version: string | null = null, available = true, error = false;
      try {
        const response = await fetch(gwasApi + '/summaries', { credentials: 'same-origin', signal: controller.signal });
        if (!response.ok) throw new Error('index read failed');
        const payload: unknown = await response.json();
        if (!isRecord(payload)) throw new Error('invalid index');
        available = payload.index_available !== false;
        version = typeof payload.dataset_version === 'string' && payload.dataset_version.trim() ? payload.dataset_version : null;
        items = (Array.isArray(payload.items) ? payload.items : []).filter(isRecord).map(item => ({
          condition: String(item.condition ?? ''), entity_type: String(item.entity_type ?? ''),
          entity_id: String(item.entity_id ?? ''), dataset_version: typeof item.dataset_version === 'string' ? item.dataset_version : null,
          coverage: typeof item.coverage === 'string' ? item.coverage : null,
          n_tested: typeof item.n_tested === 'number' ? item.n_tested : null,
          lambda_gc: typeof item.lambda_gc === 'number' && Number.isFinite(item.lambda_gc) ? item.lambda_gc : null,
          as_of: typeof item.as_of === 'string' ? item.as_of : null,
          provenance: decodeCisScanProvenance(item.provenance),
        }));
      } catch {
        error = true;
      }
      if (controller.signal.aborted) return;
      version ??= await datasetVersion();
      if (!controller.signal.aborted) setIndex({ generation: reload, items, version, error, available });
    };
    void read();
    return () => controller.abort();
  }, [reload]);

  useEffect(() => {
    const apiBase = getDomainApiBase();
    if (!apiBase || awaitingInput || (!indexReady && !archive)) return;
    const gwasApi = `${apiBase}/gwas`;
    const controller = new AbortController();
    const params = new URLSearchParams(archive ? { output_sha256: archive.output_sha256 } : {
      phenotype_type: query.type, phenotype_id: query.id, condition: query.condition,
    });
    const base = archive ? gwasApi + '/runs/' + archive.run_id : gwasApi;
    const read = (mode: string, limit: number) => {
      const parameters = new URLSearchParams(params);
      parameters.set('mode', mode);
      parameters.set('bin', query.bin);
      parameters.set('limit', String(limit));
      return readAssociation(base + '?' + parameters.toString(), Boolean(archive), controller.signal);
    };
    void Promise.all([read('summary', 2000), read('significant', 1000)]).then(([summary, significant]) => {
      if (controller.signal.aborted) return;
      const origin = archive && [summary, significant].flatMap(readback => {
        const run = readback.kind === 'received' && isRecord(readback.value) ? decodeCisScanProvenance(readback.value.provenance) : null;
        return run && run.run_id === archive.run_id && run.output_sha256 === archive.output_sha256 ? [run] : [];
      })[0];
      const bound = origin ? { ...query, type: 'gene', id: origin.gene_id, condition: origin.condition, datasetVersion: origin.dataset_version } : query;
      setLoaded({ key, result: projectAssociation(bound, summary, significant) });
    });
    return () => controller.abort();
  }, [archive, awaitingInput, indexReady, key, query]);

  useEffect(() => () => locusController.current?.abort(), [key, selectedId]);

  const openArchive = (reference: ArchiveReference) => {
    if (!CIS_RUN_ID.test(reference.run_id) || !CIS_OUTPUT_HASH.test(reference.output_sha256)) {
      setArchiveIssue('需要完整运行 ID 和输出 SHA-256。');
      return;
    }
    setArchiveIssue('');
    setRunInput(reference.run_id);
    setHashInput(reference.output_sha256);
    setArchive({ run_id: reference.run_id, output_sha256: reference.output_sha256 });
    setQueryRevision(value => value + 1);
  };
  const navigateRow = (reference: LoadedEvidenceReference, revealOriginal = false) => {
    const current = stable.current;
    if (!current.plot || !current.plotOwner) {
      setLocationIssue({ key: current.key, text: '原运行未加载。可从原生归档入口打开。' });
      return;
    }
    const found = locateAssociationRow(reference, current.plotOwner, current.plot);
    if (!found.ok) {
      setLocationIssue({ key: current.key, text: found.message });
      return;
    }
    setLocationIssue(null);
    if (reference.rowId !== current.selectedId) setLocusRead(null);
    setSelection({ ...reference, reveal: revealOriginal ? ++reveal.current : undefined });
  };
  const clearSelection = () => {
    setSelection(null);
    setLocusRead(null);
  };
  const selectionControls: AssociationSelection | undefined = plotOwner ? {
    id: selectedId,
    onSelect: rowId => navigateRow({ owner: plotOwner, rowId }),
    onClear: clearSelection,
  } : undefined;

  const openLocus = () => {
    const apiBase = getDomainApiBase();
    if (!apiBase || !selected || !plot || archive) return;
    locusController.current?.abort();
    const controller = new AbortController();
    locusController.current = controller;
    const params = new URLSearchParams({
      phenotype_type: scope.type, phenotype_id: scope.id, condition: scope.condition, mode: 'locus',
      chr: String(selected.chr), start: String(Math.max(1, selected.start - 50_000)),
      end: String(selected.end + 50_000), lead: selected.lead_snp, limit: '500',
    });
    setLocusRead({ key, rowId: selected.bin_id, pending: true, value: null });
    void readAssociation(`${apiBase}/gwas?` + params.toString(), false, controller.signal).then(read => {
      if (controller.signal.aborted || stable.current.key !== key || stable.current.selectedId !== selected.bin_id) return;
      const data = read.kind === 'received' && isRecord(read.value) && read.value.dataset_version === plot.datasetVersion
        && read.value.lead_snp === selected.lead_snp && Array.isArray(read.value.variants) ? read.value as unknown as GwasLocus : null;
      setLocusRead({ key, rowId: selected.bin_id, pending: false, value: data });
    });
  };
  const locus = locusRead?.key === key && locusRead.rowId === selectedId ? locusRead : null;
  const summary = result?.summary.record;
  const significant = result?.conflict ? null : result?.significant.record;
  const effects = useMemo(() => gwasRowsFromVariants(significant?.variants ?? [], scope.condition), [significant, scope.condition]);
  const forest: ForestProjection = {
    rows: effects, source: 'query_gwas', coverage: 'significant_only',
    title: '显著位点效应', searched: significant?.total == null ? null : significant.total + ' significant variants',
    missing: summary ? [] : ['scan summary'],
  };
  const preview = useMemo(() => previewGwas(scan), [scan]);
  const issues = result?.issues ?? [];
  const observed = result?.observed;
  const selectedReference = selected && plotOwner ? { owner: plotOwner, rowId: selected.bin_id } : null;

  return <section className="wb-gwas" data-workbench-gwas="" data-gwas-active-run={observed?.provenance?.run_id}>
    <header className="wb-gwas-head">
      <div><h1>GWAS 扫描</h1>
        {archive ? <p data-gwas-archive-version="">已归档运行 {archive.run_id} · 数据版本 {observed?.datasetVersion ?? '未核对'}</p> : null}
      </div>
      <div className="wb-gwas-badges">
        <span data-gwas-coverage="">coverage {observed?.coverage ?? 'not_recorded'}</span>
        {summary ? <span>bin {scope.bin}</span> : null}
        {summary?.nTested != null ? <span>n_tested {summary.nTested.toLocaleString()}</span> : null}
        {summary?.asOf ? <span>as_of {summary.asOf}</span> : null}
        {summary?.lambdaGc != null ? <span>λGC {summary.lambdaGc.toFixed(3)}</span> : null}
      </div>
    </header>

    {index?.error ? <AbsenceNote cause="api_error" subject="scan summary 索引" onRetry={() => setReload(value => value + 1)} /> : null}
    {index && !index.available ? <div className="wb-gwas-state" data-gwas-summaries-unavailable="">
      数据集 API 尚未提供 scan summary 索引。
    </div> : null}
    {index && index.available && !index.error ? <details className="wb-gwas-summaries" data-gwas-summaries={index.items.length}>
      <summary>有 scan summary 的表型：{index.items.length}{index.items.length === 0 ? '（未生成的表型没有索引，不在表里）' : ''}</summary>
      {index.items.length ? <table className="wb-index-table wb-gwas-summary-table">
        <caption>已生成摘要</caption>
        <thead><tr><th>表型</th><th>类型</th><th>条件</th><th>覆盖</th><th>n_tested</th><th>λGC</th><th>数据版本</th><th>原运行</th></tr></thead>
        <tbody>{index.items.map(row => {
          const identity = row.condition + ':' + row.entity_type + ':' + row.entity_id;
          const open = () => selectReading({ type: row.entity_type, id: row.entity_id, condition: row.condition });
          return <tr key={identity + ':' + (row.provenance?.run_id ?? '')} data-gwas-summary-row={identity}
            data-gwas-index-run={row.provenance?.run_id} tabIndex={0} onClick={open}
            onKeyDown={event => { if (event.currentTarget === event.target && event.key === 'Enter') open(); }}>
            <td>{row.entity_id}</td><td>{row.entity_type}</td><td>{row.condition}</td><td>{row.coverage ?? '未记录'}</td>
            <td className="wb-index-num">{row.n_tested?.toLocaleString() ?? '未记录'}</td>
            <td className="wb-index-num">{row.lambda_gc?.toFixed(3) ?? '未记录'}</td>
            <td>{row.dataset_version ?? '未记录'}</td>
            <td>{row.provenance ? <button type="button" className="wb-toolbar-btn" onClick={event => {
              event.stopPropagation();
              if (row.provenance) openArchive(row.provenance);
            }}>打开归档</button> : null}</td>
          </tr>;
        })}</tbody>
      </table> : null}
    </details> : null}

    <div className="wb-gwas-controls" role="search">
      <label>类型<select value={type} onChange={event => selectReading({ type: event.target.value })}>
        {GWAS_TYPES.map(value => <option key={value} value={value}>{value}</option>)}
      </select></label>
      <label>表型 ID<input value={id} onChange={event => selectReading({ id: event.target.value })} /></label>
      <label>条件<select value={condition} onChange={event => selectReading({ condition: event.target.value })}>
        {GWAS_CONDITIONS.map(value => <option key={value} value={value}>{value}</option>)}
      </select></label>
      <label>分箱<select value={bin} onChange={event => {
        useWorkbench.getState().rememberReading({ gwas: { ...reading, bin: event.target.value as GwasReading['bin'] } });
        setQueryRevision(value => value + 1);
      }}>
        {GWAS_BINS.map(value => <option key={value} value={value}>{value}</option>)}
      </select></label>
      <button type="button" onClick={() => setReload(value => value + 1)}>刷新</button>
      {archive ? <button type="button" onClick={() => selectReading({})}>返回当前查询</button> : null}
    </div>
    <details data-gwas-archive-reader="">
      <summary>按原引用打开 cis-eQTL 归档</summary>
      <form className="wb-gwas-controls" onSubmit={event => {
        event.preventDefault();
        openArchive({ run_id: runInput.trim(), output_sha256: hashInput.trim() });
      }}>
        <label>运行 ID<input value={runInput} onChange={event => setRunInput(event.target.value)} /></label>
        <label>输出 SHA-256<input value={hashInput} onChange={event => setHashInput(event.target.value)} /></label>
        <button type="submit">读取归档</button>
      </form>
      {archiveIssue ? <p role="status">{archiveIssue}</p> : null}
    </details>

    {scan.state !== 'settled' ? <div className="wb-gwas-state" data-gwas-read-state={scan.state} role="status">{scan.message}</div> : null}
    {issues.map((issue, index) => <AbsenceNote key={index} cause={issue.cause}
      subject={issue.detail} owner={issue === result?.summary.issue && issue.cause === 'not_generated'
        ? '离线流水线（make gwas-summary）' : undefined} onRetry={() => setReload(value => value + 1)}>
      <span data-gwas-issue="">{issue.detail}</span>
      {issue === result?.summary.issue && plot?.chartType === 'variant_track'
        ? <span data-gwas-notice="">当前显示显著位点轨道。生成扫描摘要需要原始完整扫描。</span> : null}
    </AbsenceNote>)}
    {observed?.truncated ? <div className="wb-gwas-notice" data-gwas-notice="">
      只加载 {observed.bins.length}/{observed.total} {observed.coverage === 'scan_summary' ? '个分箱' : '个位点'}。
    </div> : null}
    {locationIssue?.key === key ? <p role="status" data-gwas-location-issue="">{locationIssue.text}</p> : null}

    <ResearchPreview owner={key} data={preview.data} figures={preview.figures} associationSelection={selectionControls}
      sources={result ? new Map([['gwas-original', () => {
        if (selectedReference) navigateRow(selectedReference, true);
        else originalPlot.current?.focus();
      }]]) : undefined} />

    {result ? <div className="wb-gwas-grid">
      <div className="wb-gwas-main" tabIndex={-1} ref={originalPlot}>
        {plot && selectionControls ? <AssociationFigureView key={key} plot={plot}
          selection={{ ...selectionControls, reveal: selection?.owner === plotOwner ? selection.reveal : undefined }} /> : (
          <div className="wb-gwas-state" data-gwas-empty={observed?.total === 0 ? '' : undefined}
            data-gwas-empty-kind={observed?.total === 0 ? 'generated_nothing_passed' : undefined}>没有可绘制的记录。</div>
        )}
        {selected ? <div className="wb-gwas-region" data-gwas-region="">
          <div className="wb-gwas-region-head"><strong>{selected.bin_id}</strong>
            <button type="button" onClick={clearSelection}>关闭</button></div>
          <dl>
            <dt>lead SNP</dt><dd>{selected.lead_snp}</dd><dt>{plot?.chartType === 'manhattan' ? 'min_p' : 'p'}</dt><dd>{selected.min_p}</dd>
            <dt>beta</dt><dd>{selected.beta ?? '未记录'}</dd><dt>SE</dt><dd>{selected.se ?? '未记录'}</dd>
            <dt>MAF</dt><dd>{selected.maf ?? '未记录'}</dd><dt>n_bin / tested</dt>
            <dd>{selected.n_bin ?? '未记录'} / {selected.n_tested_bin ?? '未记录'}</dd>
          </dl>
          {!archive ? <button type="button" className="wb-toolbar-btn" onClick={openLocus}>读取区域与 LD</button> : null}
          {locus?.pending ? <div className="wb-gwas-state">LD 计算中…</div> : null}
          {locus && !locus.pending && !locus.value ? <div className="wb-gwas-state">区域基因型或 LD panel 未记录。</div> : null}
          {locus?.value ? <LocusPanel locus={locus.value} /> : null}
        </div> : null}
        {observed?.provenance && !archive ? <button type="button" className="wb-toolbar-btn" onClick={() => openArchive(observed.provenance!)}>
          打开此运行的归档
        </button> : null}
      </div>
      <aside className="wb-gwas-side">
        {result.qq.quantiles ? <p data-gwas-qq-origin="">QQ 来源：扫描摘要 · {summary?.datasetVersion}</p>
          : <p data-gwas-qq-reason="">{result.qq.reason}</p>}
        <QQPlot quantiles={result.qq.quantiles} lambdaGc={result.qq.lambdaGc} />
        <ForestPlot rows={effects} title={forest.title} compact />
        <NegativePanel summary={negativeSummary(forest)} compact />
        {observed?.powerNotice && !observed.provenance ? <p className="wb-gwas-power">{observed.powerNotice}</p> : null}
      </aside>
    </div> : null}
  </section>;
}
