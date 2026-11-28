import type { AssociationFigure } from '../lib/figures/association-plot.ts';
import { FigureReadings } from './FigureReadings.tsx';
import { ManhattanPlot } from './three/ManhattanPlot.tsx';

export interface AssociationSelection {
  id: string | null;
  onSelect: (id: string) => void;
  onClear: () => void;
  reveal?: number;
}

export function AssociationFigureView({ plot, selection, height }: {
  plot: AssociationFigure;
  selection?: AssociationSelection;
  height?: number;
}) {
  const { provenance: run, bins } = plot;
  const selectedIndex = selection?.id ? plot.rowPositions.get(selection.id) : undefined;
  const selected = selectedIndex !== undefined ? bins[selectedIndex] : null;
  const region = run?.window;
  return <div data-association-figure="" data-plot-run={run?.run_id}
    data-plot-output-sha256={run?.output_sha256} data-plot-version={plot.datasetVersion}>
    <ManhattanPlot bins={bins} chartType={plot.chartType} thresholdP={plot.thresholdP}
      title={plot.title} coverage={plot.coverage} height={height}
      region={region} selectedId={selected?.bin_id}
      onSelect={selection ? bin => selection.onSelect(bin.bin_id) : undefined}
      caption={<>
        <span data-plot-effective-n="">有效 n {plot.effectiveN ?? '未记录'}</span>
        <span data-plot-counts="">已加载 {bins.length} / {plot.total ?? '未记录'}</span>
        {plot.chartType === 'manhattan' ? <span>分箱聚合 min_p</span> : null}
        {plot.fixture ? <span>受控记录</span> : null}
        {run ? <>
          <span data-plot-assembly="">cis-eQTL · {run.reference_assembly}</span>
          <span data-plot-window="">chr{run.chr}:{run.window.start}–{run.window.end} bp · 设定窗口</span>
          <span data-plot-tested-range="">chr{run.chr}:{run.tested_range.start}–{run.tested_range.end} bp · 实际检验</span>
          <span data-plot-tested-count="">检验 {run.tested_range.count} 个 SNP</span>
        </> : null}
      </>}
    />
    {run ? <p data-plot-method="">{run.method}</p> : null}
    {selection ? <FigureReadings rows={bins} rowId={row => row.bin_id} rowPositions={plot.rowPositions}
      selectedId={selection.id} onSelect={selection.onSelect} reveal={selection.reveal}
      columns={['lead SNP', plot.chartType === 'manhattan' ? 'min_p' : 'p', 'beta', 'MAF', 'n_bin']}>
      {row => <><td data-figure-lead="">{row.lead_snp}</td><td data-figure-p="">{row.min_p}</td>
        <td>{row.beta ?? '未记录'}</td><td>{row.maf ?? '未记录'}</td><td>{row.n_bin ?? '未记录'}</td></>}
    </FigureReadings> : null}
    {selected && selection ? <div data-figure-selected-reading={selected.bin_id}>
      <span>{selected.lead_snp} · {plot.chartType === 'manhattan' ? 'min_p' : 'p'} {selected.min_p}</span>
      <button className="wb-toolbar-btn" type="button" onClick={selection.onClear}>清除选择</button>
    </div> : null}
  </div>;
}
