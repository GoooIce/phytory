// QQ diagnostic from the precomputed p quantiles. The expected value is
// -log10(q); the observed value is the stored -log10(p) quantile. No p-value
// is recomputed here.
export interface QQQuantiles {
  q: number[];
  neg_log10_p: number[];
}

export function QQPlot({
  quantiles,
  lambdaGc = null,
  height = 170,
}: {
  quantiles?: QQQuantiles | null;
  lambdaGc?: number | null;
  height?: number;
}) {
  // A malformed payload must fall back to the empty state, not throw: the
  // route renders whatever the API returned, and one bad field used to take
  // the whole panel down.
  if (
    !quantiles
    || !Array.isArray(quantiles.q)
    || !Array.isArray(quantiles.neg_log10_p)
    || quantiles.q.length === 0
    || quantiles.q.length !== quantiles.neg_log10_p.length
  ) {
    return (
      <div className="wb-qq-empty" data-figure-qq="empty">
        QQ not_recorded：没有 p 值分位数摘要，不生成示意 QQ。
      </div>
    );
  }
  const points = quantiles.q.map((q, index) => ({
    x: -Math.log10(Math.max(q, 1e-300)),
    y: quantiles.neg_log10_p[index],
  }));
  const max = Math.max(1, ...points.flatMap((point) => [point.x, point.y]));
  const width = 220;
  const padding = 26;
  const plot = width - padding * 2;
  const sx = (value: number) => padding + (value / max) * plot;
  const sy = (value: number) => width - padding - (value / max) * plot;
  const path = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${sx(point.x)},${sy(point.y)}`).join(' ');
  return (
    <figure className="wb-qq" data-figure-qq="qq" style={{ height }}>
      <figcaption>
        QQ · λGC {lambdaGc === null ? 'not_recorded' : lambdaGc.toFixed(3)}
      </figcaption>
      <svg viewBox={`0 0 ${width} ${width}`} role="img" aria-label="QQ 图：期望与观测 -log10 p">
        <title>QQ 图</title>
        <desc>对角线是零假设；观测点偏离尾部时检查膨胀或结构。</desc>
        <line x1={sx(0)} y1={sy(0)} x2={sx(max)} y2={sy(max)} className="wb-qq-diagonal" />
        <path d={path} className="wb-qq-path" />
        <text x={width / 2} y={width - 4} textAnchor="middle" className="wb-qq-axis">expected -log10P</text>
        <text x={8} y={width / 2} transform={`rotate(-90 8 ${width / 2})`} textAnchor="middle" className="wb-qq-axis">observed</text>
      </svg>
    </figure>
  );
}
