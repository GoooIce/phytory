/**
 * CopilotKit Generative UI catalog & surface host for `analysis-chart/1` charts (ADR 0036).
 *
 * Registers all four validated React chart components inside one CopilotKit
 * `SurfaceCatalog` (`urn:genieyumi:analysis-chart:1`) rendered via `<CopilotSurface>`,
 * validating each chart payload once per surface update.
 */
import { createContext, Fragment, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { z } from 'zod';
import {
  CopilotSurface,
  createCopilotCatalogComponent,
  useSurfaceValue,
  type CopilotCatalogComponent,
} from '../lib/copilotkit-bridge.tsx';
import {
  ChildListSchema,
  SurfaceCatalog,
  SurfaceProcessor,
  researchPreviewVersion,
  type SurfaceModel,
} from '../lib/structured-research/index.ts';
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

const ChartHostContext = createContext<AnalysisChartHostCallbacks>({
  variant: 'compact',
  validations: [],
});

const chartItemSchema = z.object({
  index: z.number().int().nonnegative(),
}).strict();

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

function makeChartItemComponent(
  name: string,
  renderChart: (args: {
    payload: unknown;
    validation?: AnalysisChartValidationResult;
    host: AnalysisChartHostCallbacks;
  }) => ReactNode,
  wrapDualView = true,
): CopilotCatalogComponent {
  return createCopilotCatalogComponent({ name, schema: chartItemSchema }, ({ context }) => {
    const index = context.componentModel.properties.index as number;
    const payload = useSurfaceValue<unknown>(context.dataModel, `/charts/${index}`);
    const host = useContext(ChartHostContext);
    const validation = host.validations[index];
    const primary = renderChart({ payload, validation, host });
    const rendered = wrapDualView
      ? (
        <DualViewWrapper
          payload={payload}
          validation={validation}
          variant={host.variant}
          host={host}
          primary={primary}
        />
      )
      : primary;
    if (!host.onExtractChart) return rendered;
    const extracted = host.isChartExtracted ? host.isChartExtracted(index) : false;
    return (
      <div style={{ display: 'grid', gap: 6, minWidth: 0 }}>
        <div className="wb-ac-item-bar nodrag nopan">
          <button
            type="button"
            className="wb-toolbar-btn"
            data-ac-extract-chart={index}
            onClick={event => {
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
  });
}

function makeAnalysisChartCatalog(extraComponents: readonly CopilotCatalogComponent[] = []) {
  return new SurfaceCatalog<CopilotCatalogComponent>(ANALYSIS_CHART_CATALOG_ID, researchPreviewVersion, [
    createCopilotCatalogComponent(
      { name: 'AnalysisChartStack', schema: z.object({ children: ChildListSchema }).strict() },
      ({ context, buildChild }) => (
        <div className="wb-ac-stack" data-analysis-chart-surface="">
          {(context.componentModel.properties.children as string[]).map(id => (
            <Fragment key={id}>{buildChild(id)}</Fragment>
          ))}
        </div>
      ),
    ),
    makeChartItemComponent('FlintChartCard', ({ payload, validation, host }) => (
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
    )),
    makeChartItemComponent('MetaForestChart', ({ payload, validation, host }) => (
      <MetaForestChart
        payload={payload}
        validation={validation}
        variant={host.variant}
        onOpenDrawer={host.onOpenDrawer}
        onOpenFullscreen={host.onOpenFullscreen}
        exportSlot={host.exportSlot ?? defaultExportSlot}
      />
    )),
    makeChartItemComponent('InteractiveNomogram', ({ payload, validation, host }) => (
      <InteractiveNomogram
        payload={payload}
        validation={validation}
        variant={host.variant}
        onOpenDrawer={host.onOpenDrawer}
        onOpenFullscreen={host.onOpenFullscreen}
        exportSlot={host.exportSlot ?? defaultExportSlot}
      />
    )),
    makeChartItemComponent('PublicationFigureViewer', ({ payload, validation, host }) => (
      <PublicationFigureViewer
        nodeId={host.nodeId}
        payload={payload}
        validation={validation}
        variant={host.variant}
        onOpenDrawer={host.onOpenDrawer}
        onOpenFullscreen={host.onOpenFullscreen}
        exportSlot={host.exportSlot ?? defaultExportSlot}
      />
    ), false),
    makeChartItemComponent('InvalidAnalysisChart', ({ payload, validation, host }) => {
      const resolved = validation ?? validateAnalysisChart(payload);
      if (resolved.ok) return null;
      return (
        <AnalysisChartFailClosed
          title={resolved.rawTitle}
          errors={resolved.errors}
          provenance={resolved.provenance}
          rawPayload={payload}
          compact={host.variant === 'compact'}
        />
      );
    }, false),
    ...extraComponents,
  ]);
}

function componentNameForValidation(validation: AnalysisChartValidationResult): string {
  if (!validation.ok) return 'InvalidAnalysisChart';
  switch (validation.value.renderer) {
    case 'flint': return 'FlintChartCard';
    case 'meta_forest': return 'MetaForestChart';
    case 'nomogram': return 'InteractiveNomogram';
    case 'publication_asset': return 'PublicationFigureViewer';
    default: return 'InvalidAnalysisChart';
  }
}

export function AnalysisChartList({
  ownerId,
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
  extraComponents,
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
  extraComponents?: readonly CopilotCatalogComponent[];
}) {
  const validations = useMemo(
    () => charts.map(chart => validateAnalysisChart(chart)),
    [charts],
  );
  const componentKinds = useMemo(
    () => validations.map(res => componentNameForValidation(res)),
    [validations],
  );
  const layoutKey = `${ownerId}:${componentKinds.join(',')}`;

  const [surface, setSurface] = useState<SurfaceModel<CopilotCatalogComponent> | null>(null);
  const [surfaceError, setSurfaceError] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (charts.length === 0) {
      setSurface(null);
      return;
    }
    const catalog = makeAnalysisChartCatalog(extraComponents);
    const processor = new SurfaceProcessor([catalog]);
    const surfaceId = `analysis-chart:${ownerId}`;
    try {
      const childIds = charts.map((_, index) => `chart-${index}`);
      processor.processMessages([
        {
          version: researchPreviewVersion,
          createSurface: {
            surfaceId,
            catalogId: ANALYSIS_CHART_CATALOG_ID,
            components: [
              { id: 'root', component: 'AnalysisChartStack', children: childIds },
              ...charts.map((_, index) => ({
                id: `chart-${index}`,
                component: componentKinds[index],
                index,
              })),
            ],
          },
        },
        {
          version: researchPreviewVersion,
          updateDataModel: {
            surfaceId,
            path: '/charts',
            value: [...charts],
          },
        },
      ]);
      setSurface(processor.getSurface(surfaceId) ?? null);
      setSurfaceError(null);
    } catch (error) {
      setSurface(null);
      setSurfaceError(error instanceof Error ? error.message : String(error));
    }
    return () => processor.dispose();
  }, [layoutKey, charts, ownerId, extraComponents, componentKinds]);

  const hostValue = useMemo<AnalysisChartHostCallbacks>(
    () => ({ nodeId, variant, validations, onOpenDrawer, onOpenFullscreen, onExtractChart, isChartExtracted, onSelectDatum, specTransform, exportSlot }),
    [nodeId, variant, validations, onOpenDrawer, onOpenFullscreen, onExtractChart, isChartExtracted, onSelectDatum, specTransform, exportSlot],
  );

  if (charts.length === 0) return null;
  if (surfaceError) {
    return (
      <AnalysisChartFailClosed
        title="分析图表视图初始化失败"
        errors={[surfaceError]}
        compact={variant === 'compact'}
      />
    );
  }
  if (!surface) return null;

  return (
    <ChartHostContext.Provider value={hostValue}>
      <CopilotSurface surface={surface} />
    </ChartHostContext.Provider>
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
