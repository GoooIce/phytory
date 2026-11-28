/**
 * Pure geometry & summary projection for `MetaForestChart` (ADR 0036).
 *
 * Extends the existing genomics `ForestPlot` pattern to support stratified
 * regression and 4 Meta-analysis modes (single-arm rate, two-arm rate,
 * single-arm mean, two-arm mean) with subgroup diamonds, weight squares,
 * and heterogeneity footer readouts.
 */
import type { MetaForestPayload, MetaForestPooled, MetaForestStudyRow } from './analysis-chart.ts';

export type MetaForestEntry =
  | { kind: 'subgroup-header'; id: string; label: string; y: number }
  | { kind: 'study'; id: string; row: MetaForestStudyRow; y: number; squareSize: number }
  | { kind: 'subgroup-pooled'; id: string; pooled: MetaForestPooled; label: string; y: number }
  | { kind: 'overall-pooled'; id: string; pooled: MetaForestPooled; label: string; y: number };

export interface MetaForestLayout {
  width: number;
  height: number;
  top: number;
  plotLeft: number;
  plotRight: number;
  rowHeight: number;
  domainMin: number;
  domainMax: number;
  ticks: number[];
  xOf: (value: number) => number;
  entries: MetaForestEntry[];
}

function toAxisValue(value: number, logScale: boolean): number {
  if (!logScale) return value;
  return Math.log(Math.max(1e-6, value));
}

function fromAxisValue(axis: number, logScale: boolean): number {
  return logScale ? Math.exp(axis) : axis;
}

export function formatMetaNumber(value: number, digits = 3): string {
  if (!Number.isFinite(value)) return 'missing';
  if (Math.abs(value) > 0 && Math.abs(value) < 0.001) return value.toExponential(2);
  return String(Number(value.toPrecision(digits)));
}

export function formatHeterogeneitySummary(pooled: MetaForestPooled): string {
  const modelLabel = pooled.model === 'random' ? '随机效应模型 (Random)' : '固定效应模型 (Fixed)';
  const parts = [
    modelLabel,
    `I² = ${pooled.i2.toFixed(1)}%`,
    `Q = ${pooled.qStat.toFixed(2)}`,
    `p(Q) = ${pooled.qP < 0.001 ? '<0.001' : pooled.qP.toFixed(3)}`,
  ];
  if (pooled.tau2 !== undefined) {
    parts.push(`τ² = ${pooled.tau2.toFixed(3)}`);
  }
  if (pooled.pValue !== undefined) {
    parts.push(`总体检验 p = ${pooled.pValue < 0.001 ? '<0.001' : pooled.pValue.toFixed(3)}`);
  }
  return parts.join(' · ');
}

export function buildMetaForestLayout(
  payload: MetaForestPayload,
  options: { width?: number; compact?: boolean } = {},
): MetaForestLayout {
  const compact = options.compact ?? false;
  const width = options.width ?? 720;
  const rowHeight = compact ? 24 : 28;
  const top = 34;
  const plotLeft = compact ? 150 : 230;
  const plotRight = width - (compact ? 128 : 196);
  const plotWidth = Math.max(80, plotRight - plotLeft);

  const rawValues: number[] = [payload.nullValue, payload.pooled.effect, payload.pooled.ciLow, payload.pooled.ciHigh];
  for (const row of payload.rows) {
    rawValues.push(row.effect, row.ciLow, row.ciHigh);
  }
  for (const sub of payload.subgroups ?? []) {
    rawValues.push(sub.effect, sub.ciLow, sub.ciHigh);
  }

  const axisValues = rawValues.map(v => toAxisValue(v, payload.logScale));
  const minAxis = Math.min(...axisValues);
  const maxAxis = Math.max(...axisValues);
  const span = maxAxis - minAxis || 1;
  const axisMin = minAxis - span * 0.1;
  const axisMax = maxAxis + span * 0.1;

  const xOf = (value: number) => {
    const mapped = toAxisValue(value, payload.logScale);
    return plotLeft + ((mapped - axisMin) / (axisMax - axisMin)) * plotWidth;
  };

  const maxWeight = Math.max(1, ...payload.rows.map(row => row.weight));
  const squareSizeFor = (weight: number) => {
    const ratio = Math.sqrt(Math.max(0.05, weight / maxWeight));
    return compact ? 4 + ratio * 5 : 5 + ratio * 7;
  };

  const entries: MetaForestEntry[] = [];
  let cursorY = top;
  const nextY = () => {
    const y = cursorY + rowHeight / 2;
    cursorY += rowHeight;
    return y;
  };

  const hasSubgroups = payload.rows.some(row => Boolean(row.subgroup));
  if (hasSubgroups) {
    const groupOrder: string[] = [];
    const byGroup = new Map<string, MetaForestStudyRow[]>();
    for (const row of payload.rows) {
      const groupName = row.subgroup ?? '未分组';
      if (!byGroup.has(groupName)) {
        groupOrder.push(groupName);
        byGroup.set(groupName, []);
      }
      byGroup.get(groupName)!.push(row);
    }
    for (const groupName of groupOrder) {
      entries.push({ kind: 'subgroup-header', id: `hdr:${groupName}`, label: groupName, y: nextY() });
      const groupRows = byGroup.get(groupName)!;
      groupRows.forEach((row, idx) => {
        entries.push({
          kind: 'study',
          id: row.id ?? `${groupName}:${idx}:${row.label}`,
          row,
          y: nextY(),
          squareSize: squareSizeFor(row.weight),
        });
      });
      const subPooled = payload.subgroups?.find(item => item.subgroup === groupName);
      if (subPooled) {
        entries.push({
          kind: 'subgroup-pooled',
          id: `sub:${groupName}`,
          pooled: subPooled,
          label: subPooled.label ?? `${groupName} 小计`,
          y: nextY(),
        });
      }
    }
  } else {
    payload.rows.forEach((row, idx) => {
      entries.push({
        kind: 'study',
        id: row.id ?? `study:${idx}:${row.label}`,
        row,
        y: nextY(),
        squareSize: squareSizeFor(row.weight),
      });
    });
  }

  entries.push({
    kind: 'overall-pooled',
    id: 'overall-pooled',
    pooled: payload.pooled,
    label: payload.pooled.label ?? `合并效应 (${payload.pooled.model === 'random' ? 'Random' : 'Fixed'})`,
    y: nextY(),
  });

  const ticks = [
    fromAxisValue(axisMin, payload.logScale),
    payload.nullValue,
    fromAxisValue(axisMax, payload.logScale),
  ];

  return {
    width,
    height: cursorY + 20,
    top,
    plotLeft,
    plotRight,
    rowHeight,
    domainMin: fromAxisValue(axisMin, payload.logScale),
    domainMax: fromAxisValue(axisMax, payload.logScale),
    ticks,
    xOf,
    entries,
  };
}
