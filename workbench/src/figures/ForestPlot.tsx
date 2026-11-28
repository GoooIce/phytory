import type { FigureDecision, FigureRow } from '../lib/figures/types.ts';

const DECISION_LABEL: Record<FigureDecision, string> = {
  keep: '入选',
  verify: '待验证',
  drop: '未通过',
  unknown: '判定未记录',
};

function fmt(value: number | null, digits = 3): string {
  if (value === null) return 'not_recorded';
  if (Number.isInteger(value)) return String(value);
  if (value !== 0 && Math.abs(value) < 0.001) return value.toExponential(2);
  return String(Number(value.toPrecision(digits)));
}

function effectText(row: FigureRow): string {
  const effect = fmt(row.effect);
  if (row.ciLow === null || row.ciHigh === null) {
    return `${effect} ${row.unit} · CI 未记录`;
  }
  return `${effect} [${fmt(row.ciLow)}, ${fmt(row.ciHigh)}] ${row.unit}`;
}

/**
 * A zero-centered forest plot. Position encodes the effect; the zero line and
 * CI caps are the falsification surface. p is never encoded by color or size.
 * The hidden table is the keyboard/screen-reader path.
 */
export function ForestPlot({
  rows,
  title,
  compact = false,
  onSelect,
  selectedId,
  focusOriginal = false,
}: {
  rows: FigureRow[];
  title: string;
  compact?: boolean;
  onSelect?: (row: FigureRow) => void;
  selectedId?: string | null;
  focusOriginal?: boolean;
}) {
  if (rows.length === 0) return null;
  const values = rows.flatMap((row) => [row.effect, row.ciLow, row.ciHigh])
    .filter((value): value is number => value !== null && Number.isFinite(value));
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min || 1;
  const domainMin = min - span * 0.08;
  const domainMax = max + span * 0.08;
  const rowHeight = compact ? 24 : 30;
  const top = 30;
  const left = compact ? 132 : 220;
  const right = compact ? 76 : 110;
  const width = 720;
  const height = top + rows.length * rowHeight + 18;
  const plotWidth = width - left - right;
  const x = (value: number) => left + ((value - domainMin) / (domainMax - domainMin)) * plotWidth;
  const ticks = [domainMin, 0, domainMax];
  const label = `森林图：${title}`;

  return (
    <figure className="wb-figure" data-figure="forest" data-figure-rows={rows.length} data-figure-selected-id={selectedId ?? undefined}>
      <figcaption className="wb-figure-caption">
        <span>{title}</span>
        <span className="wb-figure-caption-note">点为效应量，线段为已记录的置信区间。</span>
      </figcaption>
      <svg
        className="wb-figure-svg"
        viewBox={`0 0 ${width} ${height}`}
        role={onSelect ? 'group' : 'img'}
        aria-label={label}
        preserveAspectRatio="xMinYMin meet"
      >
        <title>{label}</title>
        <desc>左侧为候选，右侧显示效应量和置信区间。每行可查看对应的判定状态。</desc>
        {ticks.map((tick) => (
          <g key={`tick-${tick}`}>
            <line
              x1={x(tick)}
              x2={x(tick)}
              y1={top - 8}
              y2={height - 14}
              className={tick === 0 ? 'wb-figure-zero' : 'wb-figure-grid'}
            />
            <text x={x(tick)} y={top - 14} textAnchor="middle" className="wb-figure-tick">
              {fmt(tick, 2)}
            </text>
          </g>
        ))}
        {rows.map((row, index) => {
          const y = top + index * rowHeight + rowHeight / 2;
          const tone = `is-${row.decision}`;
          const hasEffect = row.effect !== null;
          const hasCi = row.ciLow !== null && row.ciHigh !== null;
          const labelText = `${row.candidate} ${DECISION_LABEL[row.decision]} ${effectText(row)}`;
          return (
            <g
              key={row.id}
              className={`wb-figure-row ${tone}`}
              data-figure-row={row.id}
              data-figure-decision={row.decision}
              role={onSelect ? 'button' : undefined}
              tabIndex={onSelect ? 0 : focusOriginal && selectedId === row.id ? -1 : undefined}
              data-research-located={focusOriginal && selectedId === row.id ? 'effect-row' : undefined}
              aria-label={labelText}
              onClick={onSelect ? () => onSelect(row) : undefined}
              onKeyDown={onSelect ? (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onSelect(row);
                }
              } : undefined}
            >
              {selectedId === row.id ? <rect x={2} y={y - rowHeight / 2 + 1} width={width - 4} height={rowHeight - 2}
                className="wb-figure-row-selection" /> : null}
              <text x={8} y={y + 4} className="wb-figure-label">{row.candidate}</text>
              <line x1={left} x2={width - right} y1={y} y2={y} className="wb-figure-rowline" />
              {hasCi ? (
                <g className="wb-figure-ci">
                  <line x1={x(row.ciLow!)} x2={x(row.ciHigh!)} y1={y} y2={y} />
                  <line x1={x(row.ciLow!)} x2={x(row.ciLow!)} y1={y - 4} y2={y + 4} />
                  <line x1={x(row.ciHigh!)} x2={x(row.ciHigh!)} y1={y - 4} y2={y + 4} />
                </g>
              ) : null}
              {hasEffect ? (
                <circle cx={x(row.effect!)} cy={y} r={compact ? 3.2 : 4} className="wb-figure-point" />
              ) : (
                <text x={left + 8} y={y + 4} className="wb-figure-missing">effect not_recorded</text>
              )}
              <text x={width - 8} y={y + 4} textAnchor="end" className="wb-figure-effect">
                {effectText(row)}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="wb-figure-sr"><table>
        <caption>{label}</caption>
        <thead>
          <tr>
            <th scope="col">候选</th>
            <th scope="col">效应</th>
            <th scope="col">CI</th>
            <th scope="col">n</th>
            <th scope="col">threshold</th>
            <th scope="col">判定</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`table-${row.id}`}>
              <td>{row.candidate}</td>
              <td>{fmt(row.effect)} {row.unit}</td>
              <td>{row.ciLow === null || row.ciHigh === null
                ? 'not_recorded'
                : `${fmt(row.ciLow)} to ${fmt(row.ciHigh)}`}</td>
              <td>{row.n ?? 'not_recorded'}</td>
              <td>{row.thresholdMethod ?? 'not_recorded'}</td>
              <td>{DECISION_LABEL[row.decision]}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
    </figure>
  );
}
