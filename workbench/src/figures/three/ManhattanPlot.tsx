import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Line,
  LineBasicMaterial,
  LineSegments,
  OrthographicCamera,
  Points,
  PointsMaterial,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three';

import {
  projectManhattan,
  toNdc,
  type ManhattanBin,
  type ManhattanPoint,
  type ManhattanProjection,
} from '../../lib/figures/manhattan.ts';

const CHR_COLORS = [0x6b5ce7, 0xb45309];
const THRESHOLD_COLOR = 0xb91c1c;

function ndcY(projection: ManhattanProjection, y: number): number {
  return toNdc(projection, { x: projection.xDomain[0], y }).y;
}

function yPercent(projection: ManhattanProjection, y: number): number {
  return (1 - (ndcY(projection, y) + 1) / 2) * 100;
}

function screenPoint(projection: ManhattanProjection, point: ManhattanPoint) {
  const ndc = toNdc(projection, point);
  return { x: (ndc.x + 1) / 2, y: (1 - ndc.y) / 2 };
}

/**
 * three.js Manhattan / variant-track renderer. It uses an orthographic 2D
 * camera and one `Points` draw call; axes, chromosome labels, the threshold
 * label, and the tooltip are HTML. No text is drawn in WebGL, and the agent
 * never sends three.js code.
 */
export function ManhattanPlot({
  bins,
  chartType = 'manhattan',
  thresholdP = null,
  title = '全基因组扫描',
  coverage = 'scan_summary',
  height = 320,
  onSelect,
  selectedId,
  region,
  caption,
}: {
  bins: ManhattanBin[];
  chartType?: 'manhattan' | 'variant_track';
  thresholdP?: number | null;
  title?: string;
  coverage?: string;
  height?: number;
  onSelect?: (bin: ManhattanBin) => void;
  selectedId?: string | null;
  region?: { start: number; end: number };
  caption?: ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const [hover, setHover] = useState<{ point: ManhattanPoint; x: number; y: number } | null>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const projection = useMemo(
    () => projectManhattan(bins, { thresholdP, region }),
    [bins, thresholdP, region],
  );
  const points = projection.points;
  const screen = useMemo(
    () => points.map((point) => ({ point, ...screenPoint(projection, point) })),
    [points, projection],
  );
  const top = projection.lead;
  const selection = useMemo(() => selectedId ? screen.find(({ point }) => point.bin.bin_id === selectedId) : undefined,
    [screen, selectedId]);
  const chartLabel = chartType === 'variant_track'
    ? (coverage === 'reported_only' ? '来源报告位点轨道图' : '显著位点轨道图')
    : '曼哈顿索引图';

  useEffect(() => {
    const host = hostRef.current;
    if (!host || points.length === 0) return;
    const renderer = new WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.domElement.setAttribute('aria-hidden', 'true');
    host.appendChild(renderer.domElement);
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    camera.position.z = 5;

    const positions = new Float32Array(points.length * 3);
    const colors = new Float32Array(points.length * 3);
    const color = new Color();
    points.forEach((point, index) => {
      const ndc = toNdc(projection, point);
      positions[index * 3] = ndc.x;
      positions[index * 3 + 1] = ndc.y;
      positions[index * 3 + 2] = 0;
      color.setHex(CHR_COLORS[point.bin.chr % CHR_COLORS.length]);
      colors[index * 3] = color.r;
      colors[index * 3 + 1] = color.g;
      colors[index * 3 + 2] = color.b;
    });
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setAttribute('color', new BufferAttribute(colors, 3));
    const material = new PointsMaterial({
      size: 3,
      vertexColors: true,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0.85,
    });
    const pointCloud = new Points(geometry, material);
    scene.add(pointCloud);

    const disposables: Array<{ dispose: () => void }> = [geometry, material];
    if (projection.thresholdY !== null) {
      const y = ndcY(projection, projection.thresholdY);
      const thresholdGeometry = new BufferGeometry().setFromPoints([
        new Vector3(-1, y, 0),
        new Vector3(1, y, 0),
      ]);
      const thresholdMaterial = new LineBasicMaterial({
        color: THRESHOLD_COLOR,
        transparent: true,
        opacity: 0.8,
      });
      scene.add(new Line(thresholdGeometry, thresholdMaterial));
      disposables.push(thresholdGeometry, thresholdMaterial);
    }
    const separators: number[] = [];
    for (const span of projection.chromosomes.slice(1)) {
      const x = toNdc(projection, { x: span.offset - (projection.xDomain[1] - projection.xDomain[0]) * 0.001, y: 0 }).x;
      separators.push(x, -1, 0, x, 1, 0);
    }
    if (separators.length > 0) {
      const separatorGeometry = new BufferGeometry();
      separatorGeometry.setAttribute('position', new Float32BufferAttribute(separators, 3));
      const separatorMaterial = new LineBasicMaterial({
        color: 0xd4cfc7,
        transparent: true,
        opacity: 0.9,
      });
      scene.add(new LineSegments(separatorGeometry, separatorMaterial));
      disposables.push(separatorGeometry, separatorMaterial);
    }

    const render = () => {
      const width = Math.max(1, host.clientWidth);
      renderer.setSize(width, height, false);
      renderer.render(scene, camera);
    };
    render();
    const observer = new ResizeObserver(render);
    observer.observe(host);

    const canvas = renderer.domElement;
    const nearest = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      const x = (clientX - rect.left) / rect.width;
      const y = (clientY - rect.top) / rect.height;
      let best: { point: ManhattanPoint; x: number; y: number; distance: number } | null = null;
      for (const candidate of screen) {
        const distance = Math.hypot((candidate.x - x) * rect.width, (candidate.y - y) * rect.height);
        if (distance <= 12 && (best === null || distance < best.distance)) {
          best = { ...candidate, distance };
        }
      }
      return best;
    };
    const onPointerMove = (event: PointerEvent) => {
      const found = nearest(event.clientX, event.clientY);
      setHover(found ? { point: found.point, x: found.x * 100, y: found.y * 100 } : null);
    };
    const onPointerLeave = () => setHover(null);
    const onClick = (event: PointerEvent) => {
      const found = nearest(event.clientX, event.clientY);
      if (found) onSelectRef.current?.(found.point.bin);
    };
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('click', onClick);

    return () => {
      observer.disconnect();
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('click', onClick);
      for (const item of disposables) item.dispose();
      renderer.dispose();
      if (canvas.parentNode === host) host.removeChild(canvas);
    };
  }, [projection, points, screen, height]);

  if (points.length === 0) {
    return (
      <div className="wb-manhattan-empty" data-figure-manhattan="empty">
        {coverage === 'reported_only' ? '当前查询未返回报告行；不代表没有关联。' : `没有可绘制的扫描分箱。coverage ${coverage}；不生成示意性 Manhattan。`}
      </div>
    );
  }

  const thresholdLabel = projection.thresholdY === null
    ? null
    : `阈值 -log10P=${projection.thresholdY.toFixed(2)}`;
  const focused = top[focusIndex % top.length];

  return (
    <figure
      className="wb-manhattan"
      data-figure-manhattan={chartType}
      data-figure-points={points.length}
      data-figure-coverage={coverage}
      data-figure-selected-id={selection?.point.bin.bin_id}
      aria-label={`${chartLabel}：${title}`}
    >
      <figcaption className="wb-manhattan-caption">
        <span>{title}</span>
        <span className="wb-manhattan-badge">{chartLabel}</span>
        <span className="wb-manhattan-badge">coverage {coverage}</span>
        <span className="wb-manhattan-badge">{points.length} {coverage === 'scan_summary' ? '分箱' : coverage === 'reported_only' ? '报告行' : '位点'}</span>
        {caption}
      </figcaption>
      <div
        className="wb-manhattan-stage"
        style={{ height }}
        ref={hostRef}
        tabIndex={0}
        role="application"
        aria-label={`${chartLabel}。左右方向键切换顶部位点，Enter 选择。`}
        onKeyDown={(event) => {
          if (top.length === 0) return;
          if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
            event.preventDefault();
            setFocusIndex((index) => (index + 1) % top.length);
          } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
            event.preventDefault();
            setFocusIndex((index) => (index - 1 + top.length) % top.length);
          } else if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onSelect?.(top[focusIndex % top.length].bin);
          }
        }}
      >
        <div className="wb-manhattan-ticks" aria-hidden="true">
          {region ? <>
            <span className="wb-manhattan-coordinate" style={{ left: '0%' }}>{region.start.toLocaleString()} bp</span>
            <span className="wb-manhattan-coordinate" style={{ right: '0%' }}>{region.end.toLocaleString()} bp</span>
          </> : projection.chromosomes.map((span) => {
            const x = toNdc(projection, { x: span.labelX, y: 0 }).x;
            return (
              <span
                key={`chr-${span.chr}`}
                className="wb-manhattan-chr"
                style={{ left: `${((x + 1) / 2) * 100}%` }}
              >
                {span.chr}
              </span>
            );
          })}
        </div>
        <div className="wb-manhattan-yaxis" aria-hidden="true">
          <span style={{ top: '0%' }}>{projection.yDomain[1].toFixed(1)}</span>
          <span style={{ top: '50%' }}>{(projection.yDomain[1] / 2).toFixed(1)}</span>
          <span style={{ bottom: '0%' }}>0</span>
        </div>
        {thresholdLabel ? (
          <div
            className="wb-manhattan-threshold"
            style={{ top: `${yPercent(projection, projection.thresholdY!)}%` }}
            aria-hidden="true"
          >
            {thresholdLabel}
          </div>
        ) : null}
        {selection ? <span aria-hidden="true" className="wb-manhattan-selection"
          style={{ left: `${selection.x * 100}%`, top: `${selection.y * 100}%` }} /> : null}
        {hover ? (
          <div
            className="wb-manhattan-tooltip"
            data-figure-tooltip=""
            style={{
              left: `min(calc(${hover.x}% + 10px), calc(100% - 190px))`,
              top: `min(calc(${hover.y}% + 10px), calc(100% - 84px))`,
            }}
          >
            <strong>{hover.point.bin.lead_snp}</strong>
            <span>{hover.point.bin.bin_id}</span>
            <span>-log10P {hover.point.y.toFixed(2)}</span>
            <span>n_bin {hover.point.bin.n_bin ?? '未记录'} · tested {hover.point.bin.n_tested_bin ?? '未记录'}</span>
          </div>
        ) : null}
        {focused ? (
          <div className="wb-manhattan-focus" data-figure-focus="">
            焦点 {focused.bin.lead_snp} · -log10P {focused.y.toFixed(2)}
          </div>
        ) : null}
      </div>
      <div className="wb-figure-sr"><table>
        <caption>{chartLabel}顶部位点</caption>
        <thead>
          <tr>
            <th scope="col">位点</th><th scope="col">bin</th><th scope="col">-log10P</th>
            <th scope="col">n_bin</th><th scope="col">tested</th>
          </tr>
        </thead>
        <tbody>
          {top.map((point) => (
            <tr key={point.bin.bin_id}>
              <td>{point.bin.lead_snp}</td>
              <td>{point.bin.bin_id}</td>
              <td>{point.y.toFixed(2)}</td>
              <td>{point.bin.n_bin ?? '未记录'}</td>
              <td>{point.bin.n_tested_bin ?? 'not_recorded'}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
    </figure>
  );
}
