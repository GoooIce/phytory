/**
 * Validated typed React chart surface host for `analysis-chart/1` charts (ADR 0036 / ADR-0032).
 *
 * Validates each chart payload once via Zod and renders its corresponding typed
 * chart card or fail-closed fallback without message-bus loopback.
 */
import { Fragment, useMemo, useState, type ReactNode } from 'react';
import {
  validateAnalysisChart,
  type AnalysisChartPayload,
  type AnalysisChartValidationResult,
} from '../lib/figures/analysis-chart.ts';
import { applyChinaMapBoundaries } from '../lib/figures/china-map-registry.ts';
import {
  exportAnalysisChart,
  triggerLocalDownload,
  type AnalysisChartExportFormat,
} from '../lib/figures/export-analysis-chart.ts';
import {
  AnalysisChartFailClosed,
  FlintChartCard,
  type AnalysisChartVariant,
} from './FlintChartCard.tsx';
import { MetaForestChart } from './MetaForestChart.tsx';
import { InteractiveNomogram } from './InteractiveNomogram.tsx';
import { PublicationFigureViewer } from './PublicationFigureViewer.tsx';

export const ANALYSIS_CHART_CATALOG_ID = 'urn:genieyumi:analysis-chart:1';

export interface AnalysisChartHostCallbacks {
  nodeId?: string;
  variant: AnalysisChartVariant;
  validations: readonly AnalysisChartValidationResult[];
  onOpenDrawer?: () => void;
  onOpenFullscreen?: () => void;
  onExtractChart?: (index: number) => void;
  isChartExtracted?: (index: number) => boolean;
  onSelectDatum?: (datum: Record<string, unknown>) => void;
  specTransform?: Parameters<typeof FlintChartCard>[0]['specTransform'];
  exportSlot?: Parameters<typeof FlintChartCard>[0]['exportSlot'];
}

function ChartExportControls({
  payload,
  getSvgElement,
  getCanvasElement,
}: {
  payload: AnalysisChartPayload;
  getSvgElement: () => SVGSVGElement | null;
  getCanvasElement: () => HTMLCanvasElement | null;
}) {
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const runExport = async (format: AnalysisChartExportFormat) => {
    setBusy(true);
    setStatus(null);
    try {
      const result = await exportAnalysisChart(payload, format, {
        svgElement: getSvgElement(),
        canvasElement: getCanvasElement(),
      });
      if (!result.ok) {
        setStatus(result.error);
        return;
      }
      triggerLocalDownload(result.blob, result.filename);
      setStatus(
        result.widthPx && result.heightPx
          ? `已导出 ${result.filename} (${result.widthPx}×${result.heightPx}${result.dpi ? ` @ ${result.dpi} DPI` : ''})`
          : `已导出 ${result.filename}`,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'grid', gap: 4, width: '100%' }} data-analysis-chart-export-controls="">
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        <button type="button" className="wb-toolbar-btn" disabled={busy} data-ac-export="svg" onClick={() => void runExport('svg')}>
          导出 SVG
        </button>
        <button type="button" className="wb-toolbar-btn" disabled={busy} data-ac-export="png300" onClick={() => void runExport('png300')}>
          300 DPI PNG
        </button>
        <button type="button" className="wb-toolbar-btn" disabled={busy} data-ac-export="png600" onClick={() => void runExport('png600')}>
          600 DPI PNG
        </button>
        {payload.publication_asset?.pdf_data_base64 || payload.publication_asset?.pdf_path ? (
          <button type="button" className="wb-toolbar-btn" disabled={busy} data-ac-export="pdf" onClick={() => void runExport('pdf')}>
            PDF
          </button>
        ) : null}
        <button type="button" className="wb-toolbar-btn" disabled={busy} data-ac-export="bundle" onClick={() => void runExport('bundle')}>
          脚本与规格包
        </button>
      </div>
      {status ? <span role="status" className="wb-ac-subtitle" data-ac-export-status="">{status}</span> : null}
    </div>
  );
}

function DualViewWrapper({
  payload,
  validation,
  variant,
  primary,
  host,
}: {
  payload: unknown;
  validation?: AnalysisChartValidationResult;
  variant: AnalysisChartVariant;
  primary: ReactNode;
  host: AnalysisChartHostCallbacks;
}) {
  const [viewMode, setViewMode] = useState<'interactive' | 'publication'>('interactive');
  const hasPubAsset = Boolean(
    validation?.ok
    && validation.value.publication_asset
    && validation.value.renderer !== 'publication_asset',
  );

  if (variant === 'compact' || !hasPubAsset) {
    return <>{primary}</>;
  }

  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <div className="wb-pub-tabs" role="tablist" aria-label="图表视图切换">
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === 'interactive'}
          className={`wb-right-drawer-tab${viewMode === 'interactive' ? ' is-active' : ''}`}
          data-ac-view-tab="interactive"
          onClick={() => setViewMode('interactive')}
        >
          交互视图
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === 'publication'}
          className={`wb-right-drawer-tab${viewMode === 'publication' ? ' is-active' : ''}`}
          data-ac-view-tab="publication"
          onClick={() => setViewMode('publication')}
        >
          期刊矢量图
        </button>
      </div>
      {viewMode === 'publication' ? (
        <PublicationFigureViewer
          nodeId={host.nodeId}
          payload={payload}
          validation={validation}
          variant={variant}
          onOpenDrawer={host.onOpenDrawer}
          onOpenFullscreen={host.onOpenFullscreen}
          exportSlot={host.exportSlot ?? defaultExportSlot}
        />
      ) : primary}
    </div>
  );
}

const defaultSpecTransform: NonNullable<AnalysisChartHostCallbacks['specTransform']> = (spec, payload) => {
  const adapted = applyChinaMapBoundaries(spec);
  if (!adapted.ok) return adapted;
  const fallbackAttribution = payload.map_attribution
    ? `${payload.map_attribution.mapApprovalNo} · ${payload.map_attribution.source}`
    : undefined;
  return {
    ok: true,
    spec: adapted.spec,
    attribution: adapted.attribution ?? fallbackAttribution,
  };
};

const defaultExportSlot: NonNullable<AnalysisChartHostCallbacks['exportSlot']> = args => (
  <ChartExportControls {...args} />
);

function renderChartEntry(args: {
  index: number;
  payload: unknown;
  validation: AnalysisChartValidationResult;
  host: AnalysisChartHostCallbacks;
}): ReactNode {
  const { index, payload, validation, host } = args;
  let primary: ReactNode;
  let wrapDualView = true;

  if (!validation.ok) {
    wrapDualView = false;
    primary = (
      <AnalysisChartFailClosed
        title={validation.rawTitle}
        errors={validation.errors}
        provenance={validation.provenance}
        rawPayload={payload}
        compact={host.variant === 'compact'}
      />
    );
  } else {
    switch (validation.value.renderer) {
      case 'flint':
        primary = (
          <FlintChartCard
            payload={payload}
            validation={validation}
            variant={host.variant}
            specTransform={host.specTransform ?? defaultSpecTransform}
            onOpenDrawer={host.onOpenDrawer}
            onOpenFullscreen={host.onOpenFullscreen}
            onSelectDatum={host.onSelectDatum ? (datum) => host.onSelectDatum?.(datum) : undefined}
            exportSlot={host.exportSlot ?? defaultExportSlot}
          />
        );
        break;
      case 'meta_forest':
        primary = (
          <MetaForestChart
            payload={payload}
            validation={validation}
            variant={host.variant}
            onOpenDrawer={host.onOpenDrawer}
            onOpenFullscreen={host.onOpenFullscreen}
            exportSlot={host.exportSlot ?? defaultExportSlot}
          />
        );
        break;
      case 'nomogram':
        primary = (
          <InteractiveNomogram
            payload={payload}
            validation={validation}
            variant={host.variant}
            onOpenDrawer={host.onOpenDrawer}
            onOpenFullscreen={host.onOpenFullscreen}
            exportSlot={host.exportSlot ?? defaultExportSlot}
          />
        );
        break;
      case 'publication_asset':
        wrapDualView = false;
        primary = (
          <PublicationFigureViewer
            nodeId={host.nodeId}
            payload={payload}
            validation={validation}
            variant={host.variant}
            onOpenDrawer={host.onOpenDrawer}
            onOpenFullscreen={host.onOpenFullscreen}
            exportSlot={host.exportSlot ?? defaultExportSlot}
          />
        );
        break;
      default:
        wrapDualView = false;
        primary = null;
        break;
    }
  }

  const rendered = wrapDualView ? (
    <DualViewWrapper
      payload={payload}
      validation={validation}
      variant={host.variant}
      host={host}
      primary={primary}
    />
  ) : (
    primary
  );

  if (!host.onExtractChart) return rendered;
  const extracted = host.isChartExtracted ? host.isChartExtracted(index) : false;
  return (
    <div style={{ display: 'grid', gap: 6, minWidth: 0 }}>
      <div className="wb-ac-item-bar nodrag nopan">
        <button
          type="button"
          className="wb-toolbar-btn"
          data-ac-extract-chart={index}
          onClick={(event) => {
            event.stopPropagation();
            host.onExtractChart?.(index);
          }}
        >
          {extracted ? '定位画布图表卡 ↗' : '摘出为画布节点'}
        </button>
      </div>
      {rendered}
    </div>
  );
}

export function AnalysisChartList({
  ownerId: _ownerId,
  nodeId,
  charts,
  variant = 'compact',
  onOpenDrawer,
  onOpenFullscreen,
  onExtractChart,
  isChartExtracted,
  onSelectDatum,
  specTransform,
  exportSlot,
}: {
  ownerId: string;
  nodeId?: string;
  charts: readonly unknown[];
  variant?: AnalysisChartVariant;
  onOpenDrawer?: () => void;
  onOpenFullscreen?: () => void;
  onExtractChart?: (index: number) => void;
  isChartExtracted?: (index: number) => boolean;
  onSelectDatum?: (datum: Record<string, unknown>) => void;
  specTransform?: Parameters<typeof FlintChartCard>[0]['specTransform'];
  exportSlot?: Parameters<typeof FlintChartCard>[0]['exportSlot'];
}) {
  const validations = useMemo(
    () => charts.map((chart) => validateAnalysisChart(chart)),
    [charts],
  );

  const hostValue = useMemo<AnalysisChartHostCallbacks>(
    () => ({
      nodeId,
      variant,
      validations,
      onOpenDrawer,
      onOpenFullscreen,
      onExtractChart,
      isChartExtracted,
      onSelectDatum,
      specTransform,
      exportSlot,
    }),
    [
      nodeId,
      variant,
      validations,
      onOpenDrawer,
      onOpenFullscreen,
      onExtractChart,
      isChartExtracted,
      onSelectDatum,
      specTransform,
      exportSlot,
    ],
  );

  if (charts.length === 0) return null;

  return (
    <div className="wb-ac-stack" data-analysis-chart-surface="">
      {charts.map((payload, index) => (
        <Fragment key={`chart-${index}`}>
          {renderChartEntry({
            index,
            payload,
            validation: validations[index],
            host: hostValue,
          })}
        </Fragment>
      ))}
    </div>
  );
}

export function validAnalysisChartPayloads(charts: readonly unknown[] | undefined): AnalysisChartPayload[] {
  if (!charts?.length) return [];
  const valid: AnalysisChartPayload[] = [];
  for (const item of charts) {
    const res = validateAnalysisChart(item);
    if (res.ok) valid.push(res.value);
  }
  return valid;
}
