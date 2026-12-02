/**
 * `InteractiveNomogram` — CopilotKit-registered Logistic & Cox nomogram
 * component with live predictor sliders/selectors (ADR 0036).
 */
import { useMemo, useState, type ReactNode } from 'react';
import {
  validateAnalysisChart,
  type AnalysisChartPayload,
} from '../lib/figures/analysis-chart.ts';
import {
  defaultNomogramValues,
  evaluateNomogram,
  type NomogramValues,
} from '../lib/figures/nomogram.ts';
import {
  AnalysisChartFailClosed,
  AnalysisChartProvenanceBanner,
  type AnalysisChartVariant,
} from './FlintChartCard.tsx';

export interface InteractiveNomogramProps {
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

export function InteractiveNomogram({
  payload,
  validation: externalValidation,
  variant = 'compact',
  onOpenDrawer,
  onOpenFullscreen,
  exportSlot,
}: InteractiveNomogramProps) {
  const validation = useMemo(
    () => externalValidation ?? validateAnalysisChart(payload),
    [externalValidation, payload],
  );
  const [svgEl, setSvgEl] = useState<SVGSVGElement | null>(null);
  const compact = variant === 'compact';

  const validModel = validation.ok
    && validation.value.renderer === 'nomogram'
    && validation.value.model_payload?.kind === 'nomogram'
    ? validation.value.model_payload
    : null;

  const initialValues = useMemo<NomogramValues>(
    () => (validModel ? defaultNomogramValues(validModel) : {}),
    [validModel],
  );

  const [values, setValues] = useState<NomogramValues>(initialValues);
  const mergedValues = useMemo<NomogramValues>(
    () => ({ ...initialValues, ...values }),
    [initialValues, values],
  );
  const evaluation = useMemo(
    () => (validModel ? evaluateNomogram(validModel, mergedValues) : null),
    [validModel, mergedValues],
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
  if (!validModel || !evaluation) {
    return (
      <AnalysisChartFailClosed
        title={chart.title}
        errors={['InteractiveNomogram 需要 renderer="nomogram" 与有效的 NomogramPayload']}
        provenance={chart.provenance}
        rawPayload={payload}
        compact={compact}
      />
    );
  }

  const model = validModel;
  const title = chart.title ?? (model.modelType === 'cox' ? 'Cox 比例风险动态列线图' : 'Logistic 回归动态列线图');

  const svgWidth = 680;
  const axisLeft = 175;
  const axisRight = 640;
  const axisSpan = axisRight - axisLeft;
  const rowGap = 32;
  const svgHeight = 56 + (model.predictors.length + 2) * rowGap;
  const pointX = (pts: number) => axisLeft + Math.min(1, Math.max(0, pts / model.maxAxisPoints)) * axisSpan;
  const totalX = (pts: number) => axisLeft + Math.min(1, Math.max(0, pts / Math.max(1, evaluation.maxTotalPoints))) * axisSpan;

  return (
    <article
      className={`wb-ac-card wb-ac-card--nomogram is-${variant} nodrag nopan`}
      data-analysis-chart-card={chart.id ?? 'nomogram'}
      data-analysis-chart-renderer="nomogram"
      data-nomogram-model={model.modelType}
      data-analysis-chart-variant={variant}
    >
      <header className="wb-ac-head">
        <div className="wb-ac-head-text">
          <strong className="wb-ac-title">{title}</strong>
          {chart.subtitle ? <span className="wb-ac-subtitle">{chart.subtitle}</span> : null}
        </div>
        <div className="wb-ac-actions">
          <span className="wb-ac-type-tag">{model.modelType === 'cox' ? 'Cox Nomogram' : 'Logistic Nomogram'}</span>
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

      {/* Static + live-annotated Nomogram SVG scale diagram */}
      <div className="wb-ac-stage">
        <svg
          ref={!compact && exportSlot ? setSvgEl : undefined}
          className="wb-meta-svg"
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          role="img"
          aria-label={`列线图：${title}`}
        >
          <title>{title}</title>
          <rect x={0} y={0} width={svgWidth} height={svgHeight} fill="#ffffff" />

          {/* Top Points Ruler */}
          <text x={12} y={28} fontSize={11.5} fontWeight={700} fill="#1e1b4b">Points (分值)</text>
          <line x1={axisLeft} x2={axisRight} y1={24} y2={24} stroke="#1e1b4b" strokeWidth={1.6} />
          {[0, 20, 40, 60, 80, 100].map(tick => {
            const x = pointX((tick / 100) * model.maxAxisPoints);
            return (
              <g key={`pt-${tick}`}>
                <line x1={x} x2={x} y1={19} y2={24} stroke="#1e1b4b" strokeWidth={1.2} />
                <text x={x} y={14} textAnchor="middle" fontSize={9.5} fill="#44403c">
                  {Math.round((tick / 100) * model.maxAxisPoints)}
                </text>
              </g>
            );
          })}

          {/* Predictor axes */}
          {evaluation.contributions.map((item, index) => {
            const y = 24 + (index + 1) * rowGap;
            const endX = pointX(item.maxPoints);
            const markerX = pointX(item.points);
            return (
              <g key={item.name}>
                <text x={12} y={y + 4} fontSize={11} fill="#1c1917">{item.label}</text>
                <line x1={axisLeft} x2={endX} y1={y} y2={y} stroke="#78716c" strokeWidth={1.3} />
                <line x1={axisLeft} x2={axisLeft} y1={y - 4} y2={y + 4} stroke="#78716c" strokeWidth={1.2} />
                <line x1={endX} x2={endX} y1={y - 4} y2={y + 4} stroke="#78716c" strokeWidth={1.2} />
                <circle cx={markerX} cy={y} r={4.5} fill="#4f46e5" stroke="#ffffff" strokeWidth={1.2} />
                <text x={Math.min(axisRight, markerX + 7)} y={y - 6} fontSize={9.5} fontWeight={600} fill="#3730a3">
                  {item.displayValue} ({item.points.toFixed(1)}分)
                </text>
              </g>
            );
          })}

          {/* Total Points axis */}
          {(() => {
            const y = 24 + (model.predictors.length + 1) * rowGap;
            const markerX = totalX(evaluation.totalPoints);
            return (
              <g>
                <text x={12} y={y + 4} fontSize={11.5} fontWeight={700} fill="#1e1b4b">Total Points</text>
                <line x1={axisLeft} x2={axisRight} y1={y} y2={y} stroke="#4338ca" strokeWidth={1.8} />
                <polygon
                  points={`${markerX - 5},${y - 6} ${markerX + 5},${y - 6} ${markerX},${y + 3}`}
                  fill="#dc2626"
                />
                <text x={axisRight} y={y + 15} textAnchor="end" fontSize={10} fontWeight={700} fill="#1e1b4b">
                  总分 {evaluation.totalPoints.toFixed(1)} / {evaluation.maxTotalPoints.toFixed(1)} · LP = {evaluation.linearPredictor.toFixed(3)}
                </text>
              </g>
            );
          })()}
        </svg>
      </div>

      {/* Live risk / survival readout */}
      <div className="wb-nomogram-summary" data-nomogram-readout="">
        <div className="wb-nomogram-metric">
          <span className="wb-nomogram-metric-label">总分 (Total Points)</span>
          <span className="wb-nomogram-metric-value" data-nomogram-total-points="">
            {evaluation.totalPoints.toFixed(1)}
          </span>
        </div>
        <div className="wb-nomogram-metric">
          <span className="wb-nomogram-metric-label">线性预测值 (LP)</span>
          <span className="wb-nomogram-metric-value" data-nomogram-lp="">
            {evaluation.linearPredictor.toFixed(3)}
          </span>
        </div>
        {evaluation.eventProbability !== null ? (
          <div className="wb-nomogram-metric">
            <span className="wb-nomogram-metric-label">{model.outcomeLabel}</span>
            <span className="wb-nomogram-metric-value" data-nomogram-prob="">
              {(evaluation.eventProbability * 100).toFixed(1)}%
            </span>
          </div>
        ) : (
          evaluation.survivals.map(item => (
            <div key={item.label} className="wb-nomogram-metric">
              <span className="wb-nomogram-metric-label">{item.label}</span>
              <span className="wb-nomogram-metric-value" data-nomogram-survival={item.time}>
                {(item.probability * 100).toFixed(1)}%
              </span>
            </div>
          ))
        )}
      </div>

      {/* Interactive predictor controls (shown in drawer/fullscreen; compact shows first 2 or button) */}
      {!compact ? (
        <div className="wb-nomogram-controls" data-nomogram-controls="">
          {model.predictors.map((pred, idx) => {
            const contrib = evaluation.contributions[idx];
            if (pred.kind === 'continuous') {
              const step = pred.step ?? Number(((pred.max - pred.min) / 100).toPrecision(2));
              const current = Number(mergedValues[pred.name] ?? pred.min);
              return (
                <label key={pred.name} className="wb-nomogram-row">
                  <span className="wb-nomogram-row-head">
                    <span>{pred.label}：{contrib.displayValue}</span>
                    <span className="wb-nomogram-points">{contrib.points.toFixed(1)} 分</span>
                  </span>
                  <input
                    type="range"
                    min={pred.min}
                    max={pred.max}
                    step={step}
                    value={current}
                    data-nomogram-input={pred.name}
                    onChange={event => {
                      const next = Number(event.target.value);
                      setValues(prev => ({ ...prev, [pred.name]: next }));
                    }}
                  />
                </label>
              );
            }
            const current = String(mergedValues[pred.name] ?? pred.levels[0].value);
            return (
              <label key={pred.name} className="wb-nomogram-row">
                <span className="wb-nomogram-row-head">
                  <span>{pred.label}</span>
                  <span className="wb-nomogram-points">{contrib.points.toFixed(1)} 分</span>
                </span>
                <select
                  value={current}
                  data-nomogram-input={pred.name}
                  onChange={event => {
                    const next = event.target.value;
                    setValues(prev => ({ ...prev, [pred.name]: next }));
                  }}
                >
                  {pred.levels.map(level => (
                    <option key={level.value} value={level.value}>
                      {level.label}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
        </div>
      ) : null}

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
