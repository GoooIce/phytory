import type { FigureDecision, FigureRow } from './figures/types.ts';

export interface OverviewThumbForestRow {
  id: string;
  decision: FigureDecision;
  effectRatio: number | null;
  ciLowRatio: number | null;
  ciHighRatio: number | null;
}

export interface OverviewThumbForest {
  kind: 'forest';
  title: string;
  zeroRatio: number;
  rows: OverviewThumbForestRow[];
}

export interface OverviewThumbSlots {
  kind: 'slots';
  slotCount: number;
  layout: 'row' | 'column';
  firstBlockTitle?: string;
  firstBlockKind?: string;
  firstBlockSummary?: string;
  blockKinds?: string[];
}

export type ComposedViewOverviewThumbModel = OverviewThumbForest | OverviewThumbSlots;

/** Project real ForestPlot rows into normalized [0, 1] coordinates for a
 *  lightweight overview-tier SVG thumbnail without fabricating missing values. */
export function buildForestThumbModel(
  title: string,
  rows: ReadonlyArray<FigureRow>,
  maxRows = 4,
): OverviewThumbForest | null {
  if (rows.length === 0) return null;
  const visible = rows.slice(0, maxRows);
  const values = visible
    .flatMap((row) => [row.effect, row.ciLow, row.ciHigh])
    .filter((value): value is number => value !== null && Number.isFinite(value));
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min || 1;
  const domainMin = min - span * 0.1;
  const domainMax = max + span * 0.1;
  const ratio = (v: number) => Math.min(1, Math.max(0, (v - domainMin) / (domainMax - domainMin)));

  return {
    kind: 'forest',
    title,
    zeroRatio: ratio(0),
    rows: visible.map((row) => ({
      id: row.id,
      decision: row.decision,
      effectRatio: row.effect !== null && Number.isFinite(row.effect) ? ratio(row.effect) : null,
      ciLowRatio: row.ciLow !== null && Number.isFinite(row.ciLow) ? ratio(row.ciLow) : null,
      ciHighRatio: row.ciHigh !== null && Number.isFinite(row.ciHigh) ? ratio(row.ciHigh) : null,
    })),
  };
}
