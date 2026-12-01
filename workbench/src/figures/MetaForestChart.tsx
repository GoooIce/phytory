/**
 * `MetaForestChart` — CopilotKit-registered Meta-analysis & stratified regression
 * forest plot component (ADR 0036).
 */
import { useMemo, useState, type ReactNode } from 'react';
import {
  validateAnalysisChart,
  type AnalysisChartPayload,
  type MetaForestPayload,
} from '../lib/figures/analysis-chart.ts';
import {
  buildMetaForestLayout,
  formatHeterogeneitySummary,
  formatMetaNumber,
} from '../lib/figures/meta-forest.ts';
import {
  AnalysisChartFailClosed,
  AnalysisChartProvenanceBanner,
  type AnalysisChartVariant,
} from './FlintChartCard.tsx';

export interface MetaForestChartProps {
  payload: unknown;
  validation?: ReturnType<typeof validateAnalysisChart>;
  variant?: AnalysisChartVariant;
  onOpenDrawer?: () => void;
  onOpenFullscreen?: () => void;
  exportSlot?: (args: {
    payload: AnalysisChartPayload;
    getSvgElement: () => SVGSVGElement | null;
    getCanvasElement: () => HTMLCanvasElement | null;
  }) => ReactNode;
}

const MODE_LABELS: Record<MetaForestPayload['mode'], string> = {
  stratified_regression: '分层回归森林图',
  single_rate: '单臂率 Meta 分析',
  two_arm_rate: '两臂二分类 Meta 分析',
  single_arm_mean: '单臂均数 Meta 分析',
  two_arm_mean: '两臂连续变量 Meta 分析',
};

export function MetaForestChart({
  payload,
  validation: externalValidation,
  variant = 'compact',
  onOpenDrawer,
  onOpenFullscreen,
  exportSlot,
}: MetaForestChartProps) {
  const validation = useMemo(
    () => externalValidation ?? validateAnalysisChart(payload),
    [externalValidation, payload],
  );
  const [svgEl, setSvgEl] = useState<SVGSVGElement | null>(null);
  const compact = variant === 'compact';

  const validModel = validation.ok
    && validation.value.renderer === 'meta_forest'
    && validation.value.model_payload?.kind === 'meta_forest'
    ? validation.value.model_payload
    : null;

  const layout = useMemo(
    () => (validModel ? buildMetaForestLayout(validModel, { width: compact ? 600 : 760, compact }) : null),
    [validModel, compact],
  );

  if (!validation.ok) {
    return (
      <AnalysisChartFailClosed
        title={validation.rawTitle}
        errors={validation.errors}
        provenance={validation.provenance}
        rawPayload={payload}
        compact={compact}
      />
    );
  }

  const chart = validation.value;
  if (!validModel || !layout) {
    return (
      <AnalysisChartFailClosed
        title={chart.title}
        errors={['MetaForestChart 需要 renderer="meta_forest" 与有效的 MetaForestPayload']}
        provenance={chart.provenance}
        rawPayload={payload}
        compact={compact}
      />
    );
  }

  const model = validModel;
  const title = chart.title ?? MODE_LABELS[model.mode];
  const heterogeneity = formatHeterogeneitySummary(model.pooled);
  const nullX = layout.xOf(model.nullValue);

  return (
    <article
      className={`wb-ac-card wb-ac-card--meta is-${variant} nodrag nopan`}
      data-analysis-chart-card={chart.id ?? 'meta_forest'}
      data-analysis-chart-renderer="meta_forest"
      data-meta-forest-mode={model.mode}
      data-analysis-chart-variant={variant}
    >
      <header className="wb-ac-head">
        <div className="wb-ac-head-text">
          <strong className="wb-ac-title">{title}</strong>
          {chart.subtitle ? <span className="wb-ac-subtitle">{chart.subtitle}</span> : null}
        </div>
        <div className="wb-ac-actions">
          <span className="wb-ac-type-tag">{model.effectMeasure}</span>
          {compact && onOpenDrawer ? (
            <button type="button" className="wb-toolbar-btn" data-ac-open-drawer="" onClick={event => { event.stopPropagation(); onOpenDrawer(); }}>
              抽屉交互
            </button>
          ) : null}
          {compact && onOpenFullscreen ? (
            <button type="button" className="wb-toolbar-btn" data-ac-open-fullscreen="" onClick={event => { event.stopPropagation(); onOpenFullscreen(); }}>
              放大
            </button>
          ) : null}
        </div>
      </header>

      <AnalysisChartProvenanceBanner provenance={chart.provenance} compact={compact} />

      <div className="wb-ac-stage">
        <svg
          ref={!compact && exportSlot ? setSvgEl : undefined}
          className="wb-meta-svg"
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          role="img"
          aria-label={`Meta 森林图：${title}`}
        >
          <title>{title}</title>
          <desc>{heterogeneity}</desc>
          <rect x={0} y={0} width={layout.width} height={layout.height} fill="#ffffff" />

          {/* Column headers */}
          <text x={10} y={18} fontSize={11} fontWeight={600} fill="#44403c">研究 / 亚组</text>
          <text x={(layout.plotLeft + layout.plotRight) / 2} y={18} textAnchor="middle" fontSize={11} fontWeight={600} fill="#44403c">
            {model.effectMeasure} (95% CI){model.logScale ? ' [log]' : ''}
          </text>
          <text x={layout.width - 10} y={18} textAnchor="end" fontSize={11} fontWeight={600} fill="#44403c">
            效应 [95% CI] · 权重
          </text>

          {/* Reference ticks & null line */}
          {layout.ticks.map((tick, idx) => {
            const tx = layout.xOf(tick);
            const isNull = Math.abs(tick - model.nullValue) < 1e-9;
            return (
              <g key={`tick-${idx}`}>
                <line
                  x1={tx}
                  x2={tx}
                  y1={layout.top - 6}
                  y2={layout.height - 14}
                  stroke={isNull ? '#78716c' : '#e7e5e4'}
                  strokeWidth={isNull ? 1.4 : 1}
                  strokeDasharray={isNull ? '4 3' : undefined}
                />
                <text x={tx} y={layout.height - 3} textAnchor="middle" fontSize={10} fill="#78716c">
                  {formatMetaNumber(tick, 2)}
                </text>
              </g>
            );
          })}
          <line x1={nullX} x2={nullX} y1={layout.top - 6} y2={layout.height - 14} stroke="#57534e" strokeWidth={1.3} strokeDasharray="4 3" />

          {layout.entries.map(entry => {
            if (entry.kind === 'subgroup-header') {
              return (
                <g key={entry.id} data-meta-subgroup-header={entry.label}>
                  <rect x={4} y={entry.y - layout.rowHeight / 2 + 2} width={layout.width - 8} height={layout.rowHeight - 4} rx={3} fill="#f5f3ef" />
                  <text x={10} y={entry.y + 4} fontSize={11.5} fontWeight={700} fill="#292524">
                    亚组：{entry.label}
                  </text>
                </g>
              );
            }
            if (entry.kind === 'study') {
              const { row, y, squareSize } = entry;
              const cx = layout.xOf(row.effect);
              const xLow = layout.xOf(row.ciLow);
              const xHigh = layout.xOf(row.ciHigh);
              const half = squareSize / 2;
              return (
                <g key={entry.id} data-meta-study={row.label}>
                  <text x={12} y={y + 4} fontSize={11} fill="#1c1917">{row.label}</text>
                  <line x1={xLow} x2={xHigh} y1={y} y2={y} stroke="#1d4ed8" strokeWidth={1.6} />
                  <line x1={xLow} x2={xLow} y1={y - 3.5} y2={y + 3.5} stroke="#1d4ed8" strokeWidth={1.4} />
                  <line x1={xHigh} x2={xHigh} y1={y - 3.5} y2={y + 3.5} stroke="#1d4ed8" strokeWidth={1.4} />
                  <rect x={cx - half} y={y - half} width={squareSize} height={squareSize} fill="#2563eb" stroke="#1e3a8a" strokeWidth={0.8} />
                  <text x={layout.width - 10} y={y + 4} textAnchor="end" fontSize={10.5} fill="#292524">
                    {formatMetaNumber(row.effect)} [{formatMetaNumber(row.ciLow)}, {formatMetaNumber(row.ciHigh)}] · {row.weight.toFixed(1)}%
                  </text>
                </g>
              );
            }
            const { pooled, label, y } = entry;
            const isOverall = entry.kind === 'overall-pooled';
            const cx = layout.xOf(pooled.effect);
            const xLow = layout.xOf(pooled.ciLow);
            const xHigh = layout.xOf(pooled.ciHigh);
            const dy = isOverall ? 7 : 5.5;
            const points = `${xLow},${y} ${cx},${y - dy} ${xHigh},${y} ${cx},${y + dy}`;
            return (
              <g key={entry.id} data-meta-pooled={isOverall ? 'overall' : 'subgroup'}>
                {isOverall ? (
                  <line x1={8} x2={layout.width - 8} y1={y - layout.rowHeight / 2} y2={y - layout.rowHeight / 2} stroke="#d6d3cb" strokeWidth={1} />
                ) : null}
                <text x={10} y={y + 4} fontSize={11} fontWeight={700} fill={isOverall ? '#1e1b4b' : '#3730a3'}>
                  {label}
                </text>
                <polygon points={points} fill={isOverall ? '#4338ca' : '#6366f1'} stroke="#1e1b4b" strokeWidth={1} />
                <text x={layout.width - 10} y={y + 4} textAnchor="end" fontSize={10.5} fontWeight={700} fill="#1e1b4b">
                  {formatMetaNumber(pooled.effect)} [{formatMetaNumber(pooled.ciLow)}, {formatMetaNumber(pooled.ciHigh)}]
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <div className="wb-meta-footer" data-meta-heterogeneity="">
        <span>{heterogeneity}</span>
      </div>

      {!compact && exportSlot ? (
        <div className="wb-ac-export-row">
          {exportSlot({
            payload: chart,
            getSvgElement: () => svgEl,
            getCanvasElement: () => null,
          })}
        </div>
      ) : null}

      {!compact ? (
        <footer className="wb-ac-foot">
          <div className="wb-ac-prov-grid">
            <span>脚本：<code>{chart.provenance.script_ref}</code></span>
            {chart.provenance.packages.length > 0 ? <span>依赖：{chart.provenance.packages.join(', ')}</span> : null}
          </div>
        </footer>
      ) : null}
    </article>
  );
}
