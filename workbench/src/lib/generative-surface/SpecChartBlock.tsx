import { useMemo } from 'react';
import { z } from 'zod';
import {
  isWorkspaceDataBinding,
  type PhytoryUiWorkspaceDataBinding,
} from '../../../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import {
  containsUnsafeHtmlOrScript,
} from '../../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type { WorkbenchLocale } from '../settings.ts';
import type { SurfaceEnv } from './types.ts';
import {
  WorkspaceDataStatusFallback,
  useWorkspaceDataBinding,
  workspaceDataBindingSchema,
} from './workspace-data.tsx';

const ALLOWED_MARK_TYPES = [
  'point',
  'circle',
  'scatter',
  'bar',
  'histogram',
  'boxplot',
  'line',
  'area',
  'rect',
  'heatmap',
  'rule',
] as const;

type SpecMarkType = (typeof ALLOWED_MARK_TYPES)[number];

const SERIES_COLOR_VARS = [
  'var(--wb-gen-series-1, var(--wb-accent))',
  'var(--wb-gen-series-2, var(--wb-warm))',
  'var(--wb-gen-series-3, var(--wb-watch))',
  'var(--wb-gen-series-4, var(--wb-ink-muted))',
  'var(--wb-gen-series-5, var(--wb-accent))',
  'var(--wb-gen-series-6, var(--wb-warm))',
] as const;

const encodingChannelSchema = z.object({
  field: z.string().min(1).max(128).optional(),
  type: z.enum(['quantitative', 'nominal', 'ordinal', 'temporal']).optional(),
  aggregate: z.enum(['count', 'sum', 'mean', 'average', 'median', 'min', 'max']).optional(),
  bin: z.union([z.boolean(), z.object({ maxbins: z.number().int().min(2).max(40).optional() }).strict()]).optional(),
  title: z.string().max(120).optional(),
  datum: z.union([z.number().finite(), z.string().max(120)]).optional(),
}).strict();

const markDefSchema = z.union([
  z.enum(ALLOWED_MARK_TYPES),
  z.object({
    type: z.enum(ALLOWED_MARK_TYPES),
    tooltip: z.boolean().optional(),
    opacity: z.number().min(0.05).max(1).optional(),
    filled: z.boolean().optional(),
    interpolate: z.enum(['linear', 'monotone', 'step']).optional(),
  }).strict(),
]);

const transformStepSchema = z.union([
  z.object({
    filter: z.object({
      field: z.string().min(1).max(128),
      equal: z.union([z.string(), z.number().finite(), z.boolean()]).optional(),
      oneOf: z.array(z.union([z.string(), z.number().finite(), z.boolean()])).max(50).optional(),
      gte: z.number().finite().optional(),
      lte: z.number().finite().optional(),
      gt: z.number().finite().optional(),
      lt: z.number().finite().optional(),
    }).strict(),
  }).strict(),
  z.object({
    regression: z.string().min(1).max(128),
    on: z.string().min(1).max(128),
    groupby: z.array(z.string().min(1).max(128)).max(4).optional(),
  }).strict(),
  z.object({
    bin: z.union([z.boolean(), z.object({ maxbins: z.number().int().min(2).max(40).optional() }).strict()]),
    field: z.string().min(1).max(128),
    as: z.string().min(1).max(128),
  }).strict(),
  z.object({
    aggregate: z.array(
      z.object({
        op: z.enum(['count', 'sum', 'mean', 'average', 'median', 'min', 'max']),
        field: z.string().min(1).max(128).optional(),
        as: z.string().min(1).max(128),
      }).strict(),
    ).min(1).max(8),
    groupby: z.array(z.string().min(1).max(128)).max(6).optional(),
  }).strict(),
]);

const encodingMapSchema = z.object({
  x: encodingChannelSchema.optional(),
  y: encodingChannelSchema.optional(),
  color: encodingChannelSchema.optional(),
  size: encodingChannelSchema.optional(),
  facet: encodingChannelSchema.optional(),
  column: encodingChannelSchema.optional(),
  row: encodingChannelSchema.optional(),
}).strict();

const layerItemSchema = z.object({
  mark: markDefSchema,
  encoding: encodingMapSchema.optional(),
  transform: z.array(transformStepSchema).max(8).optional(),
}).strict();

const inlineDataSourceSchema = z.union([
  z.object({
    values: z.array(z.record(z.unknown())).max(500),
  }).strict(),
  workspaceDataBindingSchema,
]);

export const vegaLiteSubsetSpecSchema = z.object({
  $schema: z.string().max(200).optional(),
  title: z.string().max(160).optional(),
  description: z.string().max(320).optional(),
  data: inlineDataSourceSchema.optional(),
  mark: markDefSchema.optional(),
  regression: z.union([z.boolean(), z.literal('linear')]).optional(),
  encoding: encodingMapSchema.optional(),
  facet: z.object({
    field: z.string().min(1).max(128),
    title: z.string().max(120).optional(),
    columns: z.number().int().min(1).max(4).optional(),
  }).strict().optional(),
  transform: z.array(transformStepSchema).max(8).optional(),
  layer: z.array(layerItemSchema).min(1).max(6).optional(),
  width: z.number().finite().min(120).max(1200).optional(),
  height: z.number().finite().min(80).max(800).optional(),
}).strict().superRefine((val, ctx) => {
  if (val.$schema && /<|javascript:/i.test(val.$schema)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Unsafe $schema string' });
  }
  if (containsUnsafeHtmlOrScript({ ...val, $schema: undefined })) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'SpecChart contains disallowed HTML or script' });
  }
  if (!val.mark && (!val.layer || val.layer.length === 0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'SpecChart requires either "mark" or "layer"' });
  }
  if (val.mark && !val.encoding && (!val.layer || val.layer.length === 0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'SpecChart single-view mark requires "encoding"' });
  }
});

export type VegaLiteSubsetSpec = z.infer<typeof vegaLiteSubsetSpecSchema>;

export const specChartPropsSchema = z.object({
  spec: vegaLiteSubsetSpecSchema,
  data: z.union([z.array(z.record(z.unknown())).max(500), workspaceDataBindingSchema]).optional(),
  title: z.string().max(160).optional(),
});

export type SpecChartProps = z.infer<typeof specChartPropsSchema>;

export function toFiniteChartNumber(value: unknown): number | null {
  if (value === null || value === undefined || typeof value === 'boolean') {
    return null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || /^(?:na|n\/a|nan|null|none|-|—)$/i.test(trimmed)) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function formatTick(val: unknown): string {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '—';
    if (Number.isInteger(val)) return String(val);
    if (Math.abs(val) >= 100) return val.toFixed(1);
    return Number(val.toFixed(2)).toString();
  }
  return String(val);
}

function normalizeMarkType(mark: z.infer<typeof markDefSchema> | undefined): SpecMarkType {
  if (!mark) return 'point';
  return typeof mark === 'string' ? mark : mark.type;
}

function computeLinearRegression(points: ReadonlyArray<{ x: number; y: number }>): {
  slope: number;
  intercept: number;
  r2: number;
} | null {
  if (points.length < 2) return null;
  const n = points.length;
  let sumX = 0;
  let sumY = 0;
  for (const pt of points) {
    sumX += pt.x;
    sumY += pt.y;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const pt of points) {
    const dx = pt.x - meanX;
    const dy = pt.y - meanY;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx <= 1e-12) return null;
  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;
  const r2 = syy <= 1e-12 ? 1 : Math.max(0, Math.min(1, (sxy * sxy) / (sxx * syy)));
  return { slope, intercept, r2 };
}

function applySafeFilters(
  rows: ReadonlyArray<Record<string, unknown>>,
  transforms: VegaLiteSubsetSpec['transform'],
): Array<Record<string, unknown>> {
  if (!transforms || transforms.length === 0) return [...rows];
  let current = [...rows];
  for (const step of transforms) {
    if ('filter' in step) {
      const f = step.filter;
      current = current.filter((row) => {
        const val = row[f.field];
        if (f.equal !== undefined && val !== f.equal && String(val ?? '') !== String(f.equal)) return false;
        if (f.oneOf && !f.oneOf.some((cand) => cand === val || String(cand) === String(val ?? ''))) return false;
        const num = toFiniteChartNumber(val);
        if (f.gte !== undefined && (num === null || num < f.gte)) return false;
        if (f.lte !== undefined && (num === null || num > f.lte)) return false;
        if (f.gt !== undefined && (num === null || num <= f.gt)) return false;
        if (f.lt !== undefined && (num === null || num >= f.lt)) return false;
        return true;
      });
    }
  }
  return current;
}

function aggregateValues(values: readonly number[], op: string): number {
  if (op === 'count') return values.length;
  if (values.length === 0) return 0;
  if (op === 'sum') return values.reduce((a, b) => a + b, 0);
  if (op === 'mean' || op === 'average') return values.reduce((a, b) => a + b, 0) / values.length;
  if (op === 'min') return Math.min(...values);
  if (op === 'max') return Math.max(...values);
  if (op === 'median') {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
  }
  return values[0] ?? 0;
}

interface SinglePanelProps {
  spec: VegaLiteSubsetSpec;
  rows: ReadonlyArray<Record<string, unknown>>;
  captionText: string;
  compactFacet?: boolean;
  locale: WorkbenchLocale;
}

function SpecChartPanelSvg({
  spec,
  rows,
  captionText,
  compactFacet = false,
  locale,
}: SinglePanelProps) {
  const primaryLayer = spec.layer?.[0];
  const baseMark = normalizeMarkType(spec.mark ?? primaryLayer?.mark);
  const enc = useMemo(
    () => ({ ...(primaryLayer?.encoding ?? {}), ...(spec.encoding ?? {}) }),
    [primaryLayer?.encoding, spec.encoding],
  );
  const hasRegressionLayer = Boolean(
    spec.regression
    || spec.transform?.some((t) => 'regression' in t)
    || spec.layer?.some((l) => l.transform?.some((t) => 'regression' in t)),
  );

  const isHistogram = baseMark === 'histogram' || (baseMark === 'bar' && Boolean(enc.x?.bin));
  const isHeatmap = baseMark === 'rect' || baseMark === 'heatmap';
  const isScatter = baseMark === 'point' || baseMark === 'circle' || baseMark === 'scatter';
  const isLineOrArea = baseMark === 'line' || baseMark === 'area';
  const isBoxplot = baseMark === 'boxplot';

  const effectiveMarkLabel = isHistogram
    ? 'histogram'
    : isHeatmap
      ? 'heatmap'
      : isScatter
        ? 'point'
        : baseMark;

  const width = compactFacet ? 240 : 400;
  const height = compactFacet ? 156 : 196;
  const padL = isHeatmap ? 56 : 42;
  const padR = 16;
  const padT = 16;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const xField = enc.x?.field ?? '';
  const yField = enc.y?.field ?? '';
  const colorField = enc.color?.field ?? '';
  const sizeField = enc.size?.field ?? '';

  if (rows.length === 0) {
    return (
      <div className="wb-gen-callout wb-gen-callout--note" data-spec-chart-empty="">
        <span>{locale === 'en' ? 'No records available to plot.' : '当前切片暂无可绘制的数据记录。'}</span>
      </div>
    );
  }

  // 1. 2D Heatmap / Matrix (`rect` / `heatmap`)
  if (isHeatmap && xField && yField && colorField) {
    const xCats: string[] = [];
    const yCats: string[] = [];
    const cellMap = new Map<string, number>();
    let minVal = Infinity;
    let maxVal = -Infinity;

    for (const row of rows) {
      const xv = formatTick(row[xField]);
      const yv = formatTick(row[yField]);
      const cv = toFiniteChartNumber(row[colorField]);
      if (cv === null) continue;
      if (!xCats.includes(xv) && xCats.length < 24) xCats.push(xv);
      if (!yCats.includes(yv) && yCats.length < 24) yCats.push(yv);
      cellMap.set(`${xv}::${yv}`, cv);
      if (cv < minVal) minVal = cv;
      if (cv > maxVal) maxVal = cv;
    }

    if (xCats.length === 0 || yCats.length === 0) {
      return (
        <div className="wb-gen-callout wb-gen-callout--note" data-spec-chart-mark="heatmap">
          <span>{locale === 'en' ? 'No valid matrix values.' : '暂无有效的二维热力数值。'}</span>
        </div>
      );
    }

    const span = maxVal - minVal || 1;
    const cellW = plotW / xCats.length;
    const cellH = plotH / yCats.length;

    return (
      <div className="wb-gen-spec-chart-panel" data-spec-chart-mark="heatmap">
        <svg role="img" aria-label={captionText} viewBox={`0 0 ${width} ${height}`} className="wb-gen-chart-svg">
          <title>{captionText}</title>
          {yCats.map((yc, yi) =>
            xCats.map((xc, xi) => {
              const val = cellMap.get(`${xc}::${yc}`);
              const ratio = val !== undefined ? Math.max(0.08, Math.min(1, (val - minVal) / span)) : 0.04;
              const pct = Math.round(ratio * 88 + 12);
              return (
                <g key={`${xc}-${yc}`}>
                  <rect
                    x={padL + xi * cellW + 1}
                    y={padT + yi * cellH + 1}
                    width={Math.max(2, cellW - 2)}
                    height={Math.max(2, cellH - 2)}
                    rx="2"
                    fill={`color-mix(in srgb, var(--wb-accent) ${pct}%, var(--wb-surface))`}
                    stroke="var(--wb-line)"
                    strokeWidth="0.5"
                  />
                  {val !== undefined && xCats.length <= 6 && yCats.length <= 6 ? (
                    <text
                      x={padL + xi * cellW + cellW / 2}
                      y={padT + yi * cellH + cellH / 2 + 3.5}
                      textAnchor="middle"
                      fontSize="10"
                      fill="var(--wb-ink)"
                    >
                      {formatTick(val)}
                    </text>
                  ) : null}
                </g>
              );
            }),
          )}
          {xCats.map((xc, xi) => (
            <text
              key={`xl-${xc}`}
              x={padL + xi * cellW + cellW / 2}
              y={height - 8}
              textAnchor="middle"
              fontSize="10"
              fill="var(--wb-ink-muted)"
            >
              {xc.slice(0, 8)}
            </text>
          ))}
          {yCats.map((yc, yi) => (
            <text
              key={`yl-${yc}`}
              x={padL - 6}
              y={padT + yi * cellH + cellH / 2 + 3.5}
              textAnchor="end"
              fontSize="10"
              fill="var(--wb-ink-muted)"
            >
              {yc.slice(0, 8)}
            </text>
          ))}
        </svg>
      </div>
    );
  }

  // 2. Quantitative Histogram (`mark: "histogram"` or `bar` with `x.bin`)
  if (isHistogram && xField) {
    const nums = rows
      .map((r) => toFiniteChartNumber(r[xField]))
      .filter((v): v is number => v !== null);
    if (nums.length === 0) {
      return (
        <div className="wb-gen-callout wb-gen-callout--note" data-spec-chart-mark="histogram">
          <span>{locale === 'en' ? 'No numeric values to bin.' : '暂无可分箱的数值数据。'}</span>
        </div>
      );
    }
    const maxBins = typeof enc.x?.bin === 'object' && enc.x.bin.maxbins ? enc.x.bin.maxbins : 10;
    const minX = Math.min(...nums);
    const maxX = Math.max(...nums);
    const spanX = maxX - minX || 1;
    const binCount = Math.max(2, Math.min(maxBins, Math.ceil(Math.sqrt(nums.length)) + 2));
    const counts = new Array<number>(binCount).fill(0);
    for (const v of nums) {
      const idx = Math.min(binCount - 1, Math.max(0, Math.floor(((v - minX) / spanX) * binCount)));
      counts[idx]! += 1;
    }
    const maxCount = Math.max(1, ...counts);
    const slotW = plotW / binCount;

    return (
      <div className="wb-gen-spec-chart-panel" data-spec-chart-mark="histogram">
        <svg role="img" aria-label={captionText} viewBox={`0 0 ${width} ${height}`} className="wb-gen-chart-svg">
          <title>{captionText}</title>
          <line x1={padL} y1={padT + plotH} x2={width - padR} y2={padT + plotH} stroke="var(--wb-line-strong)" strokeWidth="1" />
          {counts.map((cnt, idx) => {
            const barH = (cnt / maxCount) * plotH;
            return (
              <rect
                key={idx}
                x={padL + idx * slotW + 1}
                y={padT + plotH - barH}
                width={Math.max(2, slotW - 2)}
                height={Math.max(1, barH)}
                rx="2"
                fill="var(--wb-accent)"
              />
            );
          })}
          <text x={padL} y={height - 8} fontSize="10" fill="var(--wb-ink-muted)">{formatTick(minX)}</text>
          <text x={width - padR} y={height - 8} textAnchor="end" fontSize="10" fill="var(--wb-ink-muted)">{formatTick(maxX)}</text>
          <text x={padL - 6} y={padT + 8} textAnchor="end" fontSize="10" fill="var(--wb-ink-muted)">{maxCount}</text>
        </svg>
      </div>
    );
  }

  // 3. Boxplot Distribution (`mark: "boxplot"`)
  if (isBoxplot && yField) {
    const groups = new Map<string, number[]>();
    for (const row of rows) {
      const g = xField ? formatTick(row[xField]) : (locale === 'en' ? 'All' : '全组');
      const v = toFiniteChartNumber(row[yField]);
      if (v === null) continue;
      const list = groups.get(g) ?? [];
      list.push(v);
      groups.set(g, list);
    }
    const entries = [...groups.entries()].slice(0, 12).map(([g, vals]) => {
      const sorted = [...vals].sort((a, b) => a - b);
      const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))]!;
      return { g, min: sorted[0]!, q1: q(0.25), med: q(0.5), q3: q(0.75), max: sorted[sorted.length - 1]! };
    });
    if (entries.length === 0) return null;
    const minY = Math.min(...entries.map((e) => e.min));
    const maxY = Math.max(...entries.map((e) => e.max));
    const spanY = maxY - minY || 1;
    const toY = (v: number) => padT + plotH - ((v - minY) / spanY) * plotH;
    const slotW = plotW / entries.length;

    return (
      <div className="wb-gen-spec-chart-panel" data-spec-chart-mark="boxplot">
        <svg role="img" aria-label={captionText} viewBox={`0 0 ${width} ${height}`} className="wb-gen-chart-svg">
          <title>{captionText}</title>
          {entries.map((e, idx) => {
            const cx = padL + idx * slotW + slotW / 2;
            const bw = Math.min(28, slotW * 0.5);
            return (
              <g key={e.g}>
                <line x1={cx} y1={toY(e.min)} x2={cx} y2={toY(e.max)} stroke="var(--wb-ink-muted)" strokeWidth="1.2" />
                <rect
                  x={cx - bw / 2}
                  y={toY(e.q3)}
                  width={bw}
                  height={Math.max(2, toY(e.q1) - toY(e.q3))}
                  fill="var(--wb-accent-tint)"
                  stroke="var(--wb-accent)"
                  strokeWidth="1.2"
                  rx="2"
                />
                <line x1={cx - bw / 2} y1={toY(e.med)} x2={cx + bw / 2} y2={toY(e.med)} stroke="var(--wb-accent)" strokeWidth="2" />
                <text x={cx} y={height - 8} textAnchor="middle" fontSize="10" fill="var(--wb-ink-muted)">{e.g.slice(0, 8)}</text>
              </g>
            );
          })}
        </svg>
      </div>
    );
  }

  // 4. Scatter (+ optional linear regression) OR Multi-series Line / Area (quantitative X)
  const xIsQuant = enc.x?.type === 'quantitative' || (isScatter && rows.some((r) => toFiniteChartNumber(r[xField]) !== null));
  if ((isScatter || (isLineOrArea && xIsQuant)) && xField && (yField || enc.y?.aggregate === 'count')) {
    const seriesNames: string[] = [];
    const seriesMap = new Map<string, Array<{ x: number; y: number; r: number }>>();
    const allNumericPts: Array<{ x: number; y: number }> = [];

    for (const row of rows) {
      const xv = toFiniteChartNumber(row[xField]);
      const yv = enc.y?.aggregate === 'count' ? 1 : toFiniteChartNumber(row[yField]);
      if (xv === null || yv === null) continue;
      const sName = colorField ? formatTick(row[colorField]) : 'default';
      if (!seriesMap.has(sName)) {
        seriesNames.push(sName);
        seriesMap.set(sName, []);
      }
      const rawSize = sizeField ? toFiniteChartNumber(row[sizeField]) : null;
      const rv = rawSize !== null
        ? Math.max(2.5, Math.min(8, 2.5 + rawSize * 0.25))
        : 3.5;
      seriesMap.get(sName)!.push({ x: xv, y: yv, r: rv });
      allNumericPts.push({ x: xv, y: yv });
    }

    if (allNumericPts.length === 0) {
      return (
        <div className="wb-gen-callout wb-gen-callout--note" data-spec-chart-mark={effectiveMarkLabel}>
          <span>{locale === 'en' ? 'No numeric coordinate pairs to plot.' : '暂无可绘制的数值坐标点。'}</span>
        </div>
      );
    }

    const xs = allNumericPts.map((p) => p.x);
    const ys = allNumericPts.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = baseMark === 'area' ? Math.min(0, ...ys) : Math.min(...ys);
    const maxY = Math.max(...ys, minY + 1e-6);
    const spanX = maxX - minX || 1;
    const spanY = maxY - minY || 1;
    const toX = (v: number) => padL + ((v - minX) / spanX) * plotW;
    const toY = (v: number) => padT + plotH - ((v - minY) / spanY) * plotH;
    const baselineY = toY(Math.max(minY, 0));

    const regression = hasRegressionLayer ? computeLinearRegression(allNumericPts) : null;

    return (
      <div className="wb-gen-spec-chart-panel" data-spec-chart-mark={effectiveMarkLabel}>
        <svg role="img" aria-label={captionText} viewBox={`0 0 ${width} ${height}`} className="wb-gen-chart-svg">
          <title>{captionText}</title>
          <line x1={padL} y1={padT + plotH} x2={width - padR} y2={padT + plotH} stroke="var(--wb-line-strong)" strokeWidth="1" />
          <line x1={padL} y1={padT} x2={padL} y2={padT + plotH} stroke="var(--wb-line)" strokeWidth="1" />

          {seriesNames.slice(0, 6).map((sName, sIdx) => {
            const pts = [...(seriesMap.get(sName) ?? [])];
            const strokeColor = SERIES_COLOR_VARS[sIdx % SERIES_COLOR_VARS.length]!;
            if (isLineOrArea) {
              pts.sort((a, b) => a.x - b.x);
              const polyCoords = pts.map((p) => `${toX(p.x).toFixed(1)},${toY(p.y).toFixed(1)}`).join(' ');
              const areaPath = baseMark === 'area' && pts.length >= 2
                ? `M ${toX(pts[0]!.x).toFixed(1)} ${baselineY.toFixed(1)} L ${pts.map((p) => `${toX(p.x).toFixed(1)} ${toY(p.y).toFixed(1)}`).join(' L ')} L ${toX(pts[pts.length - 1]!.x).toFixed(1)} ${baselineY.toFixed(1)} Z`
                : null;
              return (
                <g key={sName} data-spec-series={sName}>
                  {areaPath ? <path d={areaPath} fill={strokeColor} fillOpacity="0.18" /> : null}
                  {pts.length >= 2 ? (
                    <polyline fill="none" stroke={strokeColor} strokeWidth="2" points={polyCoords} />
                  ) : null}
                  {pts.map((p, idx) => (
                    <circle key={idx} cx={toX(p.x)} cy={toY(p.y)} r={3} fill={strokeColor} />
                  ))}
                </g>
              );
            }
            return (
              <g key={sName} data-spec-series={sName}>
                {pts.map((p, idx) => (
                  <circle
                    key={idx}
                    cx={toX(p.x)}
                    cy={toY(p.y)}
                    r={p.r}
                    fill={strokeColor}
                    fillOpacity="0.82"
                  />
                ))}
              </g>
            );
          })}

          {regression ? (
            <line
              data-spec-chart-regression=""
              x1={toX(minX)}
              y1={toY(regression.intercept + regression.slope * minX)}
              x2={toX(maxX)}
              y2={toY(regression.intercept + regression.slope * maxX)}
              stroke="var(--wb-warm)"
              strokeWidth="1.8"
              strokeDasharray="4 3"
            />
          ) : null}

          <text x={padL} y={height - 8} fontSize="10" fill="var(--wb-ink-muted)">{formatTick(minX)}</text>
          <text x={width - padR} y={height - 8} textAnchor="end" fontSize="10" fill="var(--wb-ink-muted)">{formatTick(maxX)}</text>
          <text x={padL - 6} y={padT + 8} textAnchor="end" fontSize="10" fill="var(--wb-ink-muted)">{formatTick(maxY)}</text>
          <text x={padL - 6} y={padT + plotH} textAnchor="end" fontSize="10" fill="var(--wb-ink-muted)">{formatTick(minY)}</text>
        </svg>

        {(colorField && seriesNames.length > 1) || regression ? (
          <div className="wb-gen-chart-legend" data-spec-chart-legend="">
            {colorField
              ? seriesNames.slice(0, 6).map((sName, sIdx) => (
                  <span key={sName} className="wb-gen-chart-legend-item">
                    <span
                      className="wb-gen-chart-legend-swatch"
                      style={{ background: SERIES_COLOR_VARS[sIdx % SERIES_COLOR_VARS.length] }}
                      aria-hidden="true"
                    />
                    <span>{sName}</span>
                  </span>
                ))
              : null}
            {regression ? (
              <span className="wb-gen-chart-regression-stat">
                R² = {regression.r2.toFixed(3)}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  // 5. Categorical Bar / Multi-series Grouped Bar / Categorical Line
  const categories: string[] = [];
  const seriesNames: string[] = [];
  const bucketValues = new Map<string, number[]>();
  const aggOp = enc.y?.aggregate ?? 'mean';

  for (const row of rows) {
    const cat = xField ? formatTick(row[xField]) : 'all';
    const sName = colorField ? formatTick(row[colorField]) : 'default';
    const yv = aggOp === 'count' ? 1 : toFiniteChartNumber(row[yField]);
    if (yv === null) continue;
    if (!categories.includes(cat) && categories.length < 24) categories.push(cat);
    if (!seriesNames.includes(sName) && seriesNames.length < 6) seriesNames.push(sName);
    const key = `${cat}::${sName}`;
    const arr = bucketValues.get(key) ?? [];
    arr.push(yv);
    bucketValues.set(key, arr);
  }

  if (categories.length === 0) {
    return (
      <div className="wb-gen-callout wb-gen-callout--note" data-spec-chart-mark={effectiveMarkLabel}>
        <span>{locale === 'en' ? 'No categorical values to plot.' : '暂无可绘制的分类序列。'}</span>
      </div>
    );
  }

  const resolvedPoints: Array<{ cat: string; sName: string; y: number }> = [];
  for (const cat of categories) {
    for (const sName of seriesNames) {
      const vals = bucketValues.get(`${cat}::${sName}`);
      if (vals && vals.length > 0) {
        resolvedPoints.push({ cat, sName, y: aggregateValues(vals, aggOp) });
      }
    }
  }
  const ys = resolvedPoints.map((p) => p.y);
  const minY = Math.min(0, ...ys);
  const maxY = Math.max(...ys, minY + 1e-6);
  const spanY = maxY - minY || 1;
  const toY = (v: number) => padT + plotH - ((v - minY) / spanY) * plotH;
  const zeroY = toY(0);
  const catSlotW = plotW / categories.length;

  return (
    <div className="wb-gen-spec-chart-panel" data-spec-chart-mark={effectiveMarkLabel}>
      <svg role="img" aria-label={captionText} viewBox={`0 0 ${width} ${height}`} className="wb-gen-chart-svg">
        <title>{captionText}</title>
        <line x1={padL} y1={zeroY} x2={width - padR} y2={zeroY} stroke="var(--wb-line-strong)" strokeWidth="1" />
        {isLineOrArea
          ? seriesNames.map((sName, sIdx) => {
              const strokeColor = SERIES_COLOR_VARS[sIdx % SERIES_COLOR_VARS.length]!;
              const pts = categories
                .map((cat, cIdx) => {
                  const vals = bucketValues.get(`${cat}::${sName}`);
                  if (!vals || vals.length === 0) return null;
                  const x = padL + cIdx * catSlotW + catSlotW / 2;
                  const y = toY(aggregateValues(vals, enc.y?.aggregate ?? 'mean'));
                  return { x, y };
                })
                .filter((item): item is { x: number; y: number } => item !== null);
              return (
                <g key={sName}>
                  {pts.length >= 2 ? (
                    <polyline
                      fill="none"
                      stroke={strokeColor}
                      strokeWidth="2"
                      points={pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
                    />
                  ) : null}
                  {pts.map((p, idx) => (
                    <circle key={idx} cx={p.x} cy={p.y} r="3" fill={strokeColor} />
                  ))}
                </g>
              );
            })
          : categories.map((cat, cIdx) => {
              const groupW = catSlotW * 0.72;
              const subW = Math.max(4, Math.min(26, groupW / Math.max(1, seriesNames.length)));
              const startX = padL + cIdx * catSlotW + (catSlotW - subW * seriesNames.length) / 2;
              return (
                <g key={cat}>
                  {seriesNames.map((sName, sIdx) => {
                    const vals = bucketValues.get(`${cat}::${sName}`);
                    if (!vals || vals.length === 0) return null;
                    const yVal = aggregateValues(vals, enc.y?.aggregate ?? 'mean');
                    const yTop = toY(Math.max(0, yVal));
                    const barH = Math.max(2, Math.abs(toY(yVal) - zeroY));
                    return (
                      <rect
                        key={sName}
                        x={startX + sIdx * subW}
                        y={yVal >= 0 ? yTop : zeroY}
                        width={Math.max(3, subW - 1)}
                        height={barH}
                        rx="2"
                        fill={SERIES_COLOR_VARS[sIdx % SERIES_COLOR_VARS.length]}
                      />
                    );
                  })}
                  {categories.length <= 10 ? (
                    <text
                      x={padL + cIdx * catSlotW + catSlotW / 2}
                      y={height - 8}
                      textAnchor="middle"
                      fontSize="10"
                      fill="var(--wb-ink-muted)"
                    >
                      {cat.slice(0, 8)}
                    </text>
                  ) : null}
                </g>
              );
            })}
      </svg>
    </div>
  );
}

export function GenSpecChartWidget<TContext = unknown>({
  props,
  env,
}: {
  props: SpecChartProps;
  env: SurfaceEnv<TContext>;
}) {
  const { spec, data: externalData, title: explicitTitle } = props;
  const binding: PhytoryUiWorkspaceDataBinding | null = isWorkspaceDataBinding(externalData)
    ? externalData
    : isWorkspaceDataBinding(spec.data)
      ? spec.data
      : null;

  const dataState = useWorkspaceDataBinding(binding, env);

  const rawRows = useMemo<ReadonlyArray<Record<string, unknown>>>(() => {
    if (Array.isArray(externalData)) return externalData;
    if (dataState.status === 'ready') return dataState.slice.rows;
    if (spec.data && !isWorkspaceDataBinding(spec.data) && Array.isArray(spec.data.values)) {
      return spec.data.values;
    }
    return [];
  }, [dataState, externalData, spec.data]);

  const filteredRows = useMemo(
    () => applySafeFilters(rawRows, spec.transform),
    [rawRows, spec.transform],
  );

  if (dataState.status !== 'inline' && dataState.status !== 'ready') {
    return (
      <WorkspaceDataStatusFallback
        state={dataState}
        blockName="SpecChart"
        locale={env.locale}
      />
    );
  }

  const captionText = explicitTitle
    || spec.title
    || (env.locale === 'en' ? 'Exploratory statistical chart' : '探索统计图表');

  const facetField = spec.facet?.field
    ?? spec.encoding?.facet?.field
    ?? spec.encoding?.column?.field
    ?? spec.encoding?.row?.field
    ?? null;

  if (facetField) {
    const groups = new Map<string, Array<Record<string, unknown>>>();
    for (const row of filteredRows) {
      const key = formatTick(row[facetField]);
      if (!groups.has(key) && groups.size < 9) {
        groups.set(key, []);
      }
      groups.get(key)?.push(row);
    }

    return (
      <figure className="wb-gen-chart wb-gen-spec-chart" data-gen-block="SpecChart" data-spec-chart-faceted="true">
        <figcaption className="wb-gen-chart-title">{captionText}</figcaption>
        <div className="wb-gen-spec-facet-grid">
          {[...groups.entries()].map(([facetVal, subRows]) => (
            <div key={facetVal} className="wb-gen-spec-facet-cell" data-spec-chart-facet-panel={facetVal}>
              <div className="wb-gen-spec-facet-head">{`${facetField}: ${facetVal}`}</div>
              <SpecChartPanelSvg
                spec={spec}
                rows={subRows}
                captionText={`${captionText} (${facetField}=${facetVal})`}
                compactFacet
                locale={env.locale}
              />
            </div>
          ))}
        </div>
      </figure>
    );
  }

  return (
    <figure className="wb-gen-chart wb-gen-spec-chart" data-gen-block="SpecChart">
      <figcaption className="wb-gen-chart-title">{captionText}</figcaption>
      <SpecChartPanelSvg
        spec={spec}
        rows={filteredRows}
        captionText={captionText}
        locale={env.locale}
      />
    </figure>
  );
}
