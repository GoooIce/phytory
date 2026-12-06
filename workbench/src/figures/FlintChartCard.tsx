/**
 * `FlintChartCard` — CopilotKit-registered scientific chart card using ONLY the
 * single Vega-Lite subpath (`flint-chart/react/vegalite`, ADR 0036).
 */
import { Component, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  FlintChart,
  type ChartChange,
  type FlintChartHandle,
  type FlintInteractionEventDetail,
} from 'flint-chart/react/vegalite';
import {
  analysisChartProvenanceLabel,
  extractSelectedDatumFromFlintEvent,
  normalizeFlintSpecAliases,
  validateAnalysisChart,
  type AnalysisChartPayload,
  type AnalysisChartProvenance,
  type AnalysisChartValidationResult,
} from '../lib/figures/analysis-chart.ts';

export type AnalysisChartVariant = 'compact' | 'drawer' | 'fullscreen';

export interface FlintChartCardProps {
  payload: unknown;
  /** Optional pre-computed validation result from parent surface to avoid re-validating. */
  validation?: AnalysisChartValidationResult;
  variant?: AnalysisChartVariant;
  specTransform?: (spec: Record<string, unknown>, payload: AnalysisChartPayload) => {
    ok: true;
    spec: Record<string, unknown>;
    attribution?: string;
  } | {
    ok: false;
    error: string;
  };
  onOpenDrawer?: () => void;
  onOpenFullscreen?: () => void;
  onSelectDatum?: (datum: Record<string, unknown>, detail: FlintInteractionEventDetail) => void;
  exportSlot?: (args: {
    payload: AnalysisChartPayload;
    getSvgElement: () => SVGSVGElement | null;
    getCanvasElement: () => HTMLCanvasElement | null;
  }) => ReactNode;
}

class ChartRenderBoundary extends Component<
  { fallback: (message: string) => ReactNode; children: ReactNode },
  { error: string | null }
> {
  state: { error: string | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }

  render() {
    if (this.state.error !== null) return this.props.fallback(this.state.error);
    return this.props.children;
  }
}

export function AnalysisChartProvenanceBanner({
  provenance,
  compact = false,
  mapAttribution,
}: {
  provenance?: AnalysisChartProvenance;
  compact?: boolean;
  mapAttribution?: string;
}) {
  if (!provenance) {
    return (
      <div className="wb-ac-provenance" data-analysis-chart-provenance="missing">
        <span className="wb-ac-badge wb-ac-badge--warn">统计分析图表 · 来源元数据缺失</span>
      </div>
    );
  }
  const display = analysisChartProvenanceLabel(provenance);
  return (
    <div className="wb-ac-provenance" data-analysis-chart-provenance={provenance.dataset_source}>
      <span className="wb-ac-badge" data-analysis-chart-disclaimer="">
        {display.badge}
      </span>
      <span className="wb-ac-meta-pill" data-analysis-chart-engine={provenance.stat_engine}>
        {display.engineLabel}
      </span>
      <span className="wb-ac-meta-pill">{display.sourceLabel}</span>
      {!compact ? (
        <span className="wb-ac-meta-code" title={`data_sha256: ${provenance.data_sha256}`}>
          sha256:{display.shortHash}
        </span>
      ) : null}
      {mapAttribution ? (
        <span className="wb-ac-meta-pill wb-ac-meta-pill--map" data-china-map-attribution="">
          {mapAttribution}
        </span>
      ) : null}
    </div>
  );
}

export function AnalysisChartFailClosed({
  title,
  errors,
  provenance,
  rawPayload,
  compact = false,
}: {
  title?: string;
  errors: string[];
  provenance?: AnalysisChartProvenance;
  rawPayload?: unknown;
  compact?: boolean;
}) {
  return (
    <section
      className={`wb-ac-card wb-ac-card--error${compact ? ' is-compact' : ''}`}
      data-analysis-chart-error=""
      role="status"
      aria-label={title ? `图表校验失败：${title}` : '图表校验失败'}
    >
      <header className="wb-ac-head">
        <strong className="wb-ac-title">{title ?? '统计图表校验未通过'}</strong>
        <span className="wb-ac-badge wb-ac-badge--error">Fail-Closed</span>
      </header>
      <AnalysisChartProvenanceBanner provenance={provenance} compact={compact} />
      <ul className="wb-ac-error-list">
        {errors.map((err, idx) => (
          <li key={idx}>{err}</li>
        ))}
      </ul>
      {!compact && rawPayload !== undefined ? (
        <details className="wb-ac-spec-details nodrag nopan">
          <summary>查看原始图表载荷</summary>
          <pre className="wb-ac-spec-pre">{JSON.stringify(rawPayload, null, 2)}</pre>
        </details>
      ) : null}
    </section>
  );
}

export function FlintChartCard({
  payload,
  validation: externalValidation,
  variant = 'compact',
  specTransform,
  onOpenDrawer,
  onOpenFullscreen,
  onSelectDatum,
  exportSlot,
}: FlintChartCardProps) {
  const internalValidation = useMemo(
    () => externalValidation ?? validateAnalysisChart(payload),
    [externalValidation, payload],
  );
  const chartRef = useRef<FlintChartHandle | null>(null);
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [interactionNote, setInteractionNote] = useState<string | null>(null);
  const [specOpen, setSpecOpen] = useState(false);

  const compact = variant === 'compact';
  const targetWidth = variant === 'compact' ? 320 : variant === 'drawer' ? 316 : 840;
  const targetHeight = variant === 'compact' ? 200 : variant === 'drawer' ? 260 : 520;

  const validFlintChart = internalValidation.ok
    && internalValidation.value.renderer === 'flint'
    && Boolean(internalValidation.value.flint_spec)
    ? internalValidation.value
    : null;

  const transformed = useMemo(() => {
    if (!validFlintChart || !validFlintChart.flint_spec) return null;
    const rawSpec = validFlintChart.flint_spec as Record<string, unknown>;
    if (!specTransform) {
      return {
        ok: true as const,
        spec: rawSpec,
        attribution: validFlintChart.map_attribution
          ? `${validFlintChart.map_attribution.mapApprovalNo} · ${validFlintChart.map_attribution.source}`
          : undefined,
      };
    }
    return specTransform(rawSpec, validFlintChart);
  }, [validFlintChart, specTransform]);

  const preparedSpec = useMemo(() => {
    if (!transformed || !transformed.ok) return null;
    const base = normalizeFlintSpecAliases(transformed.spec);
    const rawChartSpec = (base.chart_spec ?? {}) as Record<string, unknown>;
    const rawOptions = (base.options ?? {}) as Record<string, unknown>;
    return {
      ...base,
      chart_spec: {
        ...rawChartSpec,
        canvasSize: {
          width: targetWidth,
          height: targetHeight,
        },
      },
      options: {
        addTooltips: true,
        ...rawOptions,
      },
    };
  }, [transformed, targetWidth, targetHeight]);

  if (!internalValidation.ok) {
    return (
      <AnalysisChartFailClosed
        title={internalValidation.rawTitle}
        errors={internalValidation.errors}
        provenance={internalValidation.provenance}
        rawPayload={payload}
        compact={compact}
      />
    );
  }

  const chart = internalValidation.value;
  if (!validFlintChart || !chart.flint_spec) {
    return (
      <AnalysisChartFailClosed
        title={chart.title}
        errors={[`FlintChartCard 仅支持 renderer='flint'，收到 '${chart.renderer}'`]}
        provenance={chart.provenance}
        rawPayload={payload}
        compact={compact}
      />
    );
  }

  if (!transformed || !transformed.ok || !preparedSpec) {
    return (
      <AnalysisChartFailClosed
        title={chart.title ?? chart.flint_spec.chart_spec.title}
        errors={[transformed && !transformed.ok ? transformed.error : 'Flint 图表规格转换失败']}
        provenance={chart.provenance}
        rawPayload={payload}
        compact={compact}
      />
    );
  }

  const title = chart.title ?? chart.flint_spec.chart_spec.title ?? chart.flint_spec.chart_spec.chartType;
  const chartType = chart.flint_spec.chart_spec.chartType;

  const handleInteraction = (detail: FlintInteractionEventDetail) => {
    const datum = extractSelectedDatumFromFlintEvent(detail);
    if (datum && onSelectDatum) {
      onSelectDatum(datum, detail);
    }
    if (compact) return;
    const summary = typeof detail === 'object' && detail !== null
      ? `交互事件：${String((detail as { interactionId?: unknown }).interactionId ?? 'select')}`
      : '已选中图表元素';
    setInteractionNote(summary);
  };

  const handleChange = (change: ChartChange) => {
    if (compact) return;
    const raw = change as unknown as Record<string, unknown>;
    const count = Array.isArray(raw.updates) ? raw.updates.length : 0;
    if (count > 0) setInteractionNote(`已刷选/高亮 ${count} 项视图状态`);
    else if (typeof raw.kind === 'string') setInteractionNote(`视图状态变更：${raw.kind}`);
  };

  const getSvgElement = () => hostEl?.querySelector('svg') ?? null;
  const getCanvasElement = () => hostEl?.querySelector('canvas') ?? null;

  return (
    <article
      className={`wb-ac-card wb-ac-card--flint is-${variant} nodrag nopan`}
      data-analysis-chart-card={chart.id ?? 'flint'}
      data-analysis-chart-renderer="flint"
      data-flint-chart-type={chartType}
      data-analysis-chart-variant={variant}
    >
      <header className="wb-ac-head">
        <div className="wb-ac-head-text">
          <strong className="wb-ac-title">{title}</strong>
          {chart.subtitle ? <span className="wb-ac-subtitle">{chart.subtitle}</span> : null}
        </div>
        <div className="wb-ac-actions">
          <span className="wb-ac-type-tag">{chartType}</span>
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

      <AnalysisChartProvenanceBanner
        provenance={chart.provenance}
        compact={compact}
        mapAttribution={transformed.attribution}
      />

      {runtimeError ? (
        <div className="wb-ac-runtime-error" role="status" data-analysis-chart-error="">
          Flint 渲染失败：{runtimeError}
        </div>
      ) : (
        <div
          ref={!compact && exportSlot ? setHostEl : undefined}
          className="wb-ac-stage"
          data-flint-chart-stage=""
          style={{ maxWidth: '100%', overflow: 'hidden' }}
        >
          <ChartRenderBoundary
            fallback={message => (
              <div className="wb-ac-runtime-error" role="status" data-analysis-chart-error="">
                Flint 图表组件异常：{message}
              </div>
            )}
          >
            <FlintChart
              ref={chartRef}
              spec={preparedSpec as Parameters<typeof FlintChart>[0]['spec']}
              backend="vegalite"
              renderer="svg"
              width={targetWidth}
              height={targetHeight}
              fit="scale-down"
              ariaLabel={title}
              onInteraction={handleInteraction}
              onChange={handleChange}
              onError={err => setRuntimeError(err.message)}
              fallback={<div className="wb-ac-loading">正在编译 Flint Vega-Lite 图表…</div>}
            />
          </ChartRenderBoundary>
        </div>
      )}

      {!compact && interactionNote ? (
        <div className="wb-ac-readout" role="status" data-flint-readout="">
          {interactionNote}
        </div>
      ) : null}

      {!compact && exportSlot ? (
        <div className="wb-ac-export-row">
          {exportSlot({ payload: chart, getSvgElement, getCanvasElement })}
        </div>
      ) : null}

      {!compact ? (
        <footer className="wb-ac-foot">
          <div className="wb-ac-prov-grid">
            <span>脚本：<code>{chart.provenance.script_ref}</code></span>
            {chart.provenance.packages.length > 0 ? (
              <span>依赖：{chart.provenance.packages.join(', ')}</span>
            ) : null}
            {chart.provenance.runtime_note ? (
              <span>运行说明：{chart.provenance.runtime_note}</span>
            ) : null}
          </div>
          <details
            className="wb-ac-spec-details"
            open={specOpen}
            onToggle={event => setSpecOpen(event.currentTarget.open)}
            data-flint-raw-spec=""
          >
            <summary>查看 Flint 原始规格 JSON</summary>
            {specOpen ? (
              <pre className="wb-ac-spec-pre">{JSON.stringify(chart.flint_spec, null, 2)}</pre>
            ) : null}
          </details>
        </footer>
      ) : null}
    </article>
  );
}
