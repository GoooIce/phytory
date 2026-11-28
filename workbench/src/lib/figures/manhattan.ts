// Pure Manhattan geometry. The three.js renderer consumes this projection; it
// contains no WebGL so it can be tested in Node. x is a cumulative genomic
// coordinate with a fixed gap between chromosomes; y is -log10(p).
export interface ManhattanBin {
  chr: number;
  start: number;
  end: number;
  bin_id: string;
  min_p: number;
  lead_snp: string;
  beta?: number;
  se?: number;
  maf?: number;
  n_bin: number | null;
  n_tested_bin: number | null;
}

export interface ManhattanPoint {
  x: number;
  y: number;
  bin: ManhattanBin;
}

export interface ChromosomeSpan {
  chr: number;
  offset: number;
  length: number;
  labelX: number;
}

export interface ManhattanProjection {
  points: ManhattanPoint[];
  chromosomes: ChromosomeSpan[];
  xDomain: [number, number];
  yDomain: [number, number];
  thresholdY: number | null;
  lead: ManhattanPoint[];
  pointsByChr: Map<number, ManhattanPoint[]>;
}

export interface ManhattanOptions {
  gapFraction?: number;
  thresholdP?: number | null;
  region?: { start: number; end: number };
}

const MIN_P = 1e-300;

function safeY(p: number): number {
  return -Math.log10(Math.max(Number.isFinite(p) ? p : 1, MIN_P));
}

export function projectManhattan(
  bins: ManhattanBin[],
  options: ManhattanOptions = {},
): ManhattanProjection {
  const gapFraction = options.gapFraction ?? 0.02;
  const thresholdP = options.thresholdP ?? null;
  const thresholdY = thresholdP === null || thresholdP <= 0 ? null : safeY(thresholdP);
  // `filter` already allocates the working array; copying first would double
  // the peak for a million-bin scan.
  const sorted = bins
    .filter((bin) => Number.isFinite(bin.min_p) && Number.isFinite(bin.start))
    .sort((a, b) => a.chr - b.chr || a.start - b.start);
  if (sorted.length === 0) {
    return {
      points: [],
      chromosomes: [],
      xDomain: [0, 1],
      yDomain: [0, 1],
      thresholdY,
      lead: [],
      pointsByChr: new Map(),
    };
  }
  const byChr = new Map<number, ManhattanBin[]>();
  for (const bin of sorted) {
    const list = byChr.get(bin.chr) ?? [];
    list.push(bin);
    byChr.set(bin.chr, list);
  }
  const region = options.region;
  const chromosomeLengths = [...byChr.entries()].map(([chr, list]) => ({
    chr,
    length: Math.max(1, region ? region.end - region.start : list[list.length - 1].end - list[0].start),
    start: region?.start ?? list[0].start,
  }));
  const totalLength = chromosomeLengths.reduce((sum, item) => sum + item.length, 0);
  const gap = totalLength * gapFraction;
  let offset = 0;
  const chromosomes: ChromosomeSpan[] = [];
  const points: ManhattanPoint[] = [];
  const pointsByChr = new Map<number, ManhattanPoint[]>();
  for (const item of chromosomeLengths) {
    const list = byChr.get(item.chr) ?? [];
    const local: ManhattanPoint[] = [];
    for (const bin of list) {
      const point = {
        x: offset + ((region ? Number(bin.lead_snp.split('_').at(-1)) : bin.start) - item.start),
        y: safeY(bin.min_p),
        bin,
      };
      points.push(point);
      local.push(point);
    }
    pointsByChr.set(item.chr, local);
    chromosomes.push({
      chr: item.chr,
      offset,
      length: item.length,
      labelX: offset + item.length / 2,
    });
    offset += item.length + gap;
  }
  const xMax = Math.max(1, offset - gap);
  // A spread `Math.max(...points)` overflows the stack past a few hundred
  // thousand bins, and sorting a million points to show five is wasted work.
  // One pass gives both the y maximum and the lead list.
  let yMax = 1;
  if (thresholdY !== null && thresholdY > yMax) yMax = thresholdY;
  const lead: ManhattanPoint[] = [];
  for (const point of points) {
    if (point.y > yMax) yMax = point.y;
    if (lead.length === 5 && point.y <= lead[4].y) continue;
    let index = lead.length;
    while (index > 0 && point.y > lead[index - 1].y) index -= 1;
    lead.splice(index, 0, point);
    if (lead.length > 5) lead.pop();
  }
  return {
    points,
    chromosomes,
    xDomain: [0, xMax],
    yDomain: [0, yMax * 1.04],
    thresholdY,
    lead,
    pointsByChr,
  };
}

/** NDC x/y for one point; the renderer and the HTML overlay share this map. */
export function toNdc(
  projection: ManhattanProjection,
  point: { x: number; y: number },
): { x: number; y: number } {
  const [x0, x1] = projection.xDomain;
  const [y0, y1] = projection.yDomain;
  return {
    x: ((point.x - x0) / (x1 - x0 || 1)) * 2 - 1,
    y: ((point.y - y0) / (y1 - y0 || 1)) * 2 - 1,
  };
}
