import { useMemo, useState } from 'react';
import { ManhattanPlot } from '../figures/three/ManhattanPlot.tsx';
import { linearBins, linearCsv, type LinearReport, type ReportedVariant } from '../lib/figures/linear.ts';
import { fmtStat, fmtValue } from '../lib/evidence/record.ts';
import { downloadCsv } from '../lib/runs/download.ts';

/** One reported-source renderer for the GWAS reader and validated answer cards. */
export function ReportedVariants({ report, compact = false, selectable = true, exportable = true }: {
  report: LinearReport; compact?: boolean; selectable?: boolean; exportable?: boolean;
}) {
  const bins = useMemo(() => linearBins(report), [report]);
  const [selected, setSelected] = useState<ReportedVariant | null>(null);
  const detail = selectable && selected && report.rows.find((row) => row.source_row === selected.source_row);
  return <div className="wb-reported" data-linear-report={report.condition} data-linear-total={report.total}>
    <p>LINEAR · {report.phenotype.id} · {report.condition.toUpperCase()} · 报告 {report.total.toLocaleString()} 行</p>
    <p className="wb-linear-scope">当前页 {report.rows.length ? report.offset + 1 : 0}–{report.offset + report.rows.length}，按来源 p 值排序；图仅覆盖当前页。</p>
    {!compact ? <ManhattanPlot bins={bins} chartType="variant_track" coverage="reported_only"
      thresholdP={null} title={`${report.condition.toUpperCase()} · 来源报告位点`} height={250}
      onSelect={selectable ? (bin) => setSelected(report.rows.find((row) => bin.bin_id === `${row.snps}:row${row.source_row}`) ?? null) : undefined} /> : null}
    {report.rows.length === 0 ? <p>该基因在此来源中没有报告行；不代表没有关联。</p> : null}
    {!compact ? <>
      <details className="wb-linear-table">
        <summary>来源结果表（当前页 {report.rows.length} 行）</summary>
        <div className="wb-gwas-table-wrap">
          <table className="wb-gwas-table">
            <caption>原始 statistic、p、FDR、beta；FDR 校正方法与家族未记录</caption>
            <thead><tr><th>位点 / 来源行</th><th>statistic</th><th>p</th><th>来源 FDR</th><th>beta</th></tr></thead>
            <tbody>{report.rows.map((row) => <tr key={row.source_row}>
              <td>{selectable ? <button type="button" onClick={() => setSelected(row)} data-linear-variant={row.source_row}>{row.snps}</button> : row.snps}<br />#{row.source_row}{row.pair_rows > 1 ? ` · 同键 ${row.pair_rows} 行` : ''}</td>
              <td>{fmtStat(row.statistic)}</td><td>{fmtValue(row.pvalue)}</td><td>{fmtValue(row.reported_fdr)}</td><td>{fmtStat(row.beta)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </details>
      {detail ? <section className="wb-gwas-region" data-linear-detail="">
        <div className="wb-gwas-region-head"><strong>{detail.snps} · 来源行 {detail.source_row}</strong><button type="button" onClick={() => setSelected(null)}>关闭详情</button></div>
        <dl className="wb-linear-detail-values">{(['statistic', 'pvalue', 'reported_fdr', 'beta', 'pair_rows'] as const).map((key) => <div key={key}><dt>{key}</dt><dd>{String(detail[key])}</dd></div>)}</dl>
        <p>效应等位基因、参考版本、样本量和 SE 未记录；beta 的符号不能直接解释为增益或损失。</p>
      </section> : null}
      {exportable && <button type="button" className="wb-linear-export" onClick={() => downloadCsv(
        `linear-${report.phenotype.id}-${report.condition}-page-${report.offset}.csv`, linearCsv(report),
      )}>导出当前页 CSV</button>}
    </> : null}
    <details className="wb-linear-provenance"><summary>来源与缺失信息</summary>
      <p>{report.source.filename} · {report.dataset_version} · 条件来自文件名</p>
      <p>SHA-256：{report.source.sha256}</p><p>analysis：{report.analysis_id}</p>
      <p>未记录：{report.missing.join('、')}</p>
      <p>{report.notice}</p><p>重复键按原始行保留，不合并为独立重复验证。</p>
    </details>
  </div>;
}
