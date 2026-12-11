import { canWriteGraph } from '../canvas-graph-transaction.ts';
import {
  type AnalysisChartCandidate,
  type WorkbenchEdge,
  type WorkbenchNode,
} from '../model.ts';
import { validateAnalysisChart, type AnalysisChartPayload } from './analysis-chart.ts';
import { useWorkbench } from '../../store.ts';

export type ChartExtractionIntentReason =
  | 'no_valid_charts'
  | 'explicit_no_chart_intent'
  | 'question_chart_intent'
  | 'skill_chart_intent'
  | 'publication_figure_output'
  | 'no_chart_intent';

export interface ChartExtractionIntent {
  shouldExtract: boolean;
  reason: ChartExtractionIntentReason;
  validChartCount: number;
}

export interface AnswerChartExcerptMeta {
  version: 1;
  kind: 'answer-chart';
  sourceNodeId: string;
  mode: 'viewer' | 'single';
  origin: 'auto-intent' | 'manual';
  intentReason?: string;
  chartKey?: string;
  chartCount: number;
  activeIndex?: number;
}

export interface ChartProjectionGraph {
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
}

export interface ChartProjectionResult extends ChartProjectionGraph {
  nodeId: string | null;
  created: boolean;
}

const EXPLICIT_NO_CHART_RE = /(?:不要|不用|无需|别|切勿|不必|无需生成|不画|不出)\s*(?:画|作|出|生成|附带|展示|显示)?\s*(?:图|图表|可视化|图像|图形|森林图|柱状图|条形图|折线图|散点图|箱线图|小提琴图|热图|热力图|曲线)|(?:仅|只)(?:要|给|输出|返回)?\s*(?:文字|文本|摘要|结论)|\b(?:no\s+(?:charts?|plots?|figures?|graphs?|visuali[sz]ations?)|text[\s-]only|without\s+(?:charts?|plots?|figures?|graphs?))\b/i;

const QUESTION_CHART_INTENT_RE = /(?:画图|作图|出图|制图|绘图|配图|图表|统计图|可视化|森林图|柱状图|条形图|折线图|散点图|箱线图|小提琴图|热图|热力图|生存曲线|KM\s*曲线|ROC\s*曲线|DCA\s*曲线|校准曲线|哑铃图|流程图|列线图|诺莫图|漏斗图|火山图|气泡图|分布图|对比图|趋势图|关系图|示意图|矢量图|期刊图|插图|附图|图\s*[0-9一二三四五六七八九十]+|出\s*[0-9一二三四五六七八九十两几]+\s*张图)|\b(?:plot|plots|plotting|chart|charts|figure|figures|fig\.?\s*\d*|visuali[sz]\w*|diagram|forest\s*plot|bar\s*chart|scatter\s*plot|boxplot|box\s*plot|violin\s*plot|heatmap|nomogram|roc|dca|calibration\s*curve|kaplan[- ]?meier|funnel\s*plot|volcano\s*plot|svg|publication\s+figure)\b/i;

const SKILL_CHART_INTENT_RE = /(?:chart|plot|figure|viz|visual|forest|nomogram|publication)/i;

const SHORT_FOLLOWUP_CONFIRM_RE = /(?:好|行|可以|按建议|都出|来一份|继续|执行|开始|全部|逐张|出吧|画吧|ok|yes|sure|go\s+ahead|do\s+it|all\s+of\s+them)/i;

const RESPONSE_CHART_DELIVERY_RE = /(?:逐张出图|已(?:生成|绘制|产出).{0,12}图|为您(?:绘制|生成).{0,12}图|下面(?:是|为).{0,12}图|\b(?:generated|plotted|rendered)\s+(?:the\s+)?(?:charts?|figures?|plots?)\b)/i;

export function readAnswerChartExcerpt(value: unknown): AnswerChartExcerptMeta | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.kind !== 'answer-chart' || typeof raw.sourceNodeId !== 'string' || !raw.sourceNodeId.trim()) {
    return null;
  }
  return {
    version: 1,
    kind: 'answer-chart',
    sourceNodeId: raw.sourceNodeId,
    mode: raw.mode === 'single' ? 'single' : 'viewer',
    origin: raw.origin === 'auto-intent' ? 'auto-intent' : 'manual',
    ...(typeof raw.intentReason === 'string' && raw.intentReason ? { intentReason: raw.intentReason } : {}),
    ...(typeof raw.chartKey === 'string' && raw.chartKey ? { chartKey: raw.chartKey } : {}),
    chartCount: typeof raw.chartCount === 'number' && Number.isFinite(raw.chartCount) && raw.chartCount > 0
      ? Math.floor(raw.chartCount)
      : 1,
    ...(typeof raw.activeIndex === 'number' && Number.isFinite(raw.activeIndex) && raw.activeIndex >= 0
      ? { activeIndex: Math.floor(raw.activeIndex) }
      : {}),
  };
}

export function analysisChartTitle(candidate: unknown, index: number): string {
  const validated = validateAnalysisChart(candidate);
  if (validated.ok) {
    const chart = validated.value;
    if (chart.title?.trim()) return chart.title.trim();
    if (chart.flint_spec?.chart_spec?.title?.trim()) return chart.flint_spec.chart_spec.title.trim();
    if (chart.publication_asset?.svg_path) {
      const base = chart.publication_asset.svg_path.split('/').pop();
      if (base) return base;
    }
    return `图表 ${index + 1}`;
  }
  return validated.rawTitle?.trim() || `图表 ${index + 1}`;
}

export function analysisChartTypeLabel(candidate: unknown): string {
  const validated = validateAnalysisChart(candidate);
  if (!validated.ok) return '未通过校验';
  const chart = validated.value;
  switch (chart.renderer) {
    case 'flint':
      return chart.flint_spec?.chart_spec?.chartType || '统计图';
    case 'meta_forest':
      return '森林图';
    case 'nomogram':
      return '列线图';
    case 'publication_asset':
      return chart.publication_asset?.pdf_path && !chart.publication_asset?.svg_path ? 'PDF 矢量图' : '期刊矢量图';
  }
}

export function analysisChartStableKey(candidate: unknown, index: number): string {
  const validated = validateAnalysisChart(candidate);
  if (validated.ok) {
    const chart = validated.value;
    if (chart.id?.trim()) return `id:${chart.id.trim()}`;
    if (chart.publication_asset?.svg_path?.trim()) return `svg:${chart.publication_asset.svg_path.trim()}`;
    if (chart.publication_asset?.pdf_path?.trim()) return `pdf:${chart.publication_asset.pdf_path.trim()}`;
    const title = analysisChartTitle(candidate, index);
    return `${chart.renderer}:${title}:${index}`;
  }
  return `raw:${index}:${validated.rawTitle ?? ''}`;
}

export function validAnalysisCharts(charts: readonly unknown[] | undefined): AnalysisChartPayload[] {
  if (!Array.isArray(charts) || charts.length === 0) return [];
  const out: AnalysisChartPayload[] = [];
  for (const item of charts) {
    const res = validateAnalysisChart(item);
    if (res.ok) out.push(res.value);
  }
  return out;
}

/**
 * Determine whether a completed turn's generated charts should be automatically
 * projected onto the canvas as a standalone figure viewer / excerpt node.
 */
export function detectChartExtractionIntent(input: {
  question?: string;
  parentQuestion?: string;
  response?: string;
  draftSkill?: string;
  charts: readonly unknown[];
}): ChartExtractionIntent {
  const valid = validAnalysisCharts(input.charts);
  if (valid.length === 0) {
    return { shouldExtract: false, reason: 'no_valid_charts', validChartCount: 0 };
  }
  const question = (input.question ?? '').trim();
  if (question && EXPLICIT_NO_CHART_RE.test(question)) {
    return { shouldExtract: false, reason: 'explicit_no_chart_intent', validChartCount: valid.length };
  }
  if (question && QUESTION_CHART_INTENT_RE.test(question)) {
    return { shouldExtract: true, reason: 'question_chart_intent', validChartCount: valid.length };
  }
  const parentQuestion = (input.parentQuestion ?? '').trim();
  const response = (input.response ?? '').trim();
  const isShortConfirmation = question.length > 0 && question.length <= 28 && SHORT_FOLLOWUP_CONFIRM_RE.test(question);
  if (isShortConfirmation && ((parentQuestion && QUESTION_CHART_INTENT_RE.test(parentQuestion)) || (response && RESPONSE_CHART_DELIVERY_RE.test(response)))) {
    return { shouldExtract: true, reason: 'question_chart_intent', validChartCount: valid.length };
  }
  const skill = (input.draftSkill ?? '').trim();
  if (skill && SKILL_CHART_INTENT_RE.test(skill)) {
    return { shouldExtract: true, reason: 'skill_chart_intent', validChartCount: valid.length };
  }
  const hasDedicatedFigureOutput = valid.some(
    chart => chart.renderer === 'publication_asset' || chart.renderer === 'meta_forest' || chart.renderer === 'nomogram',
  );
  if (hasDedicatedFigureOutput) {
    return { shouldExtract: true, reason: 'publication_figure_output', validChartCount: valid.length };
  }
  return { shouldExtract: false, reason: 'no_chart_intent', validChartCount: valid.length };
}

export function findChartViewerNode(
  nodes: readonly WorkbenchNode[],
  sourceNodeId: string,
): WorkbenchNode | undefined {
  return nodes.find(node => {
    if (node.data.archived) return false;
    const excerpt = readAnswerChartExcerpt(node.data.researchExcerpt);
    return excerpt !== null && excerpt.sourceNodeId === sourceNodeId && excerpt.mode === 'viewer';
  });
}

export function findSingleChartExcerptNode(
  nodes: readonly WorkbenchNode[],
  sourceNodeId: string,
  chartKey: string,
): WorkbenchNode | undefined {
  return nodes.find(node => {
    if (node.data.archived) return false;
    const excerpt = readAnswerChartExcerpt(node.data.researchExcerpt);
    return excerpt !== null
      && excerpt.sourceNodeId === sourceNodeId
      && excerpt.mode === 'single'
      && excerpt.chartKey === chartKey;
  });
}

function computeChartNodePosition(
  sourceNode: WorkbenchNode,
  existingNodes: readonly WorkbenchNode[],
  cardWidth: number,
  cardHeight: number,
): { x: number; y: number } {
  const sourceWidth = typeof sourceNode.width === 'number' && Number.isFinite(sourceNode.width) && sourceNode.width > 0
    ? sourceNode.width
    : 408;
  const baseX = Math.round(sourceNode.position.x + sourceWidth + 72);
  const baseY = Math.round(sourceNode.position.y);

  const overlaps = (x: number, y: number) => existingNodes.some(node => {
    if (node.data.archived) return false;
    const nw = typeof node.width === 'number' && Number.isFinite(node.width) && node.width > 0 ? node.width : 408;
    const nh = typeof node.height === 'number' && Number.isFinite(node.height) && node.height > 0 ? node.height : 280;
    return x < node.position.x + nw + 24
      && x + cardWidth + 24 > node.position.x
      && y < node.position.y + nh + 24
      && y + cardHeight + 24 > node.position.y;
  });

  for (let col = 0; col < 3; col++) {
    for (let row = 0; row < 8; row++) {
      const candidateX = baseX + col * (cardWidth + 36);
      const candidateY = baseY + row * (cardHeight + 32);
      if (!overlaps(candidateX, candidateY)) {
        return { x: candidateX, y: candidateY };
      }
    }
  }
  return { x: baseX, y: baseY };
}

function summarizeChartNodeText(charts: readonly AnalysisChartCandidate[], mode: 'viewer' | 'single'): string {
  if (charts.length === 0) return '统计图表';
  if (mode === 'single' || charts.length === 1) {
    return analysisChartTitle(charts[0], 0);
  }
  const firstTitle = analysisChartTitle(charts[0], 0);
  return `${firstTitle} 等 ${charts.length} 张图表`;
}

/**
 * Pure graph projection: create or reuse a standalone figure attachment viewer
 * or single-chart excerpt card connected from `sourceNodeId` by a derivation edge.
 */
export function projectAnswerChartsToGraph(
  graph: ChartProjectionGraph,
  sourceNodeId: string,
  options: {
    mode: 'viewer' | 'single';
    chartIndex?: number;
    origin: 'auto-intent' | 'manual';
    intentReason?: string;
    chartsOverride?: readonly AnalysisChartCandidate[];
    id?: string;
    now?: string;
  },
): ChartProjectionResult {
  const sourceNode = graph.nodes.find(item => item.id === sourceNodeId && !item.data.archived);
  if (!sourceNode) {
    return { ...graph, nodeId: null, created: false };
  }
  const allCharts = options.chartsOverride ?? sourceNode.data.analysisCharts ?? [];
  if (!Array.isArray(allCharts) || allCharts.length === 0) {
    return { ...graph, nodeId: null, created: false };
  }

  const now = options.now ?? new Date().toISOString();

  if (options.mode === 'single') {
    const idx = Math.max(0, Math.min(allCharts.length - 1, options.chartIndex ?? 0));
    const chart = allCharts[idx];
    const chartKey = analysisChartStableKey(chart, idx);
    const existing = findSingleChartExcerptNode(graph.nodes, sourceNodeId, chartKey);
    if (existing) {
      return { ...graph, nodeId: existing.id, created: false };
    }
    const cardWidth = 500;
    const cardHeight = 420;
    const id = options.id ?? `chart-excerpt-${crypto.randomUUID()}`;
    const title = analysisChartTitle(chart, idx);
    const excerptMeta: AnswerChartExcerptMeta = {
      version: 1,
      kind: 'answer-chart',
      sourceNodeId,
      mode: 'single',
      origin: options.origin,
      ...(options.intentReason ? { intentReason: options.intentReason } : {}),
      chartKey,
      chartCount: 1,
      activeIndex: 0,
    };
    const position = computeChartNodePosition(sourceNode, graph.nodes, cardWidth, cardHeight);
    const node: WorkbenchNode = {
      id,
      position,
      width: cardWidth,
      data: {
        kind: 'note',
        question: title,
        response: '',
        summary: '',
        topic: '',
        isCollapsed: false,
        archived: false,
        tokenCount: 0,
        branchContext: '',
        evidence: null,
        record: null,
        validationRecord: null,
        evidenceSummary: '',
        instruction: '',
        linkUrl: '',
        linkTitle: '',
        attachmentNames: [],
        frameColor: 'gray',
        frameCarry: false,
        highlights: [],
        highlightCount: 0,
        isRoot: false,
        isBranch: false,
        isEvaluator: false,
        importSource: false,
        createdAt: now,
        modifiedAt: now,
        researchExcerpt: excerptMeta,
        analysisCharts: [chart],
      },
    };
    const edge: WorkbenchEdge = {
      id: `chart-excerpt-origin-${id}`,
      source: sourceNodeId,
      target: id,
      data: {
        kind: 'derivation',
        isCrossLink: true,
        isEvidenceLineage: true,
        createdAt: now,
      },
    };
    return {
      nodes: [...graph.nodes, node],
      edges: [...graph.edges, edge],
      nodeId: id,
      created: true,
    };
  }

  // mode === 'viewer'
  const existingViewer = findChartViewerNode(graph.nodes, sourceNodeId);
  if (existingViewer) {
    if (options.origin === 'auto-intent') {
      const prevExcerpt = readAnswerChartExcerpt(existingViewer.data.researchExcerpt);
      const nextExcerpt: AnswerChartExcerptMeta = {
        version: 1,
        kind: 'answer-chart',
        sourceNodeId,
        mode: 'viewer',
        origin: prevExcerpt?.origin ?? options.origin,
        ...(options.intentReason ? { intentReason: options.intentReason } : prevExcerpt?.intentReason ? { intentReason: prevExcerpt.intentReason } : {}),
        chartCount: allCharts.length,
        activeIndex: Math.min(prevExcerpt?.activeIndex ?? 0, Math.max(0, allCharts.length - 1)),
      };
      const updatedNodes = graph.nodes.map(item =>
        item.id === existingViewer.id
          ? {
              ...item,
              data: {
                ...item.data,
                question: summarizeChartNodeText(allCharts, 'viewer'),
                analysisCharts: [...allCharts],
                researchExcerpt: nextExcerpt,
                modifiedAt: now,
              },
            }
          : item,
      );
      return { nodes: updatedNodes, edges: graph.edges, nodeId: existingViewer.id, created: false };
    }
    return { ...graph, nodeId: existingViewer.id, created: false };
  }

  const cardWidth = allCharts.length > 1 ? 540 : 500;
  const cardHeight = allCharts.length > 1 ? 470 : 420;
  const id = options.id ?? `chart-viewer-${crypto.randomUUID()}`;
  const excerptMeta: AnswerChartExcerptMeta = {
    version: 1,
    kind: 'answer-chart',
    sourceNodeId,
    mode: 'viewer',
    origin: options.origin,
    ...(options.intentReason ? { intentReason: options.intentReason } : {}),
    chartCount: allCharts.length,
    activeIndex: 0,
  };
  const position = computeChartNodePosition(sourceNode, graph.nodes, cardWidth, cardHeight);
  const node: WorkbenchNode = {
    id,
    position,
    width: cardWidth,
    data: {
      kind: 'note',
      question: summarizeChartNodeText(allCharts, 'viewer'),
      response: '',
      summary: '',
      topic: '',
      isCollapsed: false,
      archived: false,
      tokenCount: 0,
      branchContext: '',
      evidence: null,
      record: null,
      validationRecord: null,
      evidenceSummary: '',
      instruction: '',
      linkUrl: '',
      linkTitle: '',
      attachmentNames: [],
      frameColor: 'gray',
      frameCarry: false,
      highlights: [],
      highlightCount: 0,
      isRoot: false,
      isBranch: false,
      isEvaluator: false,
      importSource: false,
      createdAt: now,
      modifiedAt: now,
      researchExcerpt: excerptMeta,
      analysisCharts: [...allCharts],
    },
  };
  const edge: WorkbenchEdge = {
    id: `chart-excerpt-origin-${id}`,
    source: sourceNodeId,
    target: id,
    data: {
      kind: 'derivation',
      isCrossLink: true,
      isEvidenceLineage: true,
      createdAt: now,
    },
  };
  return {
    nodes: [...graph.nodes, node],
    edges: [...graph.edges, edge],
    nodeId: id,
    created: true,
  };
}

/** Interactive UI helper: extract all charts of a node into a canvas figure viewer card (or focus existing). */
export function extractChartsToCanvasViewer(sourceNodeId: string): { nodeId: string; created: boolean } | null {
  const state = useWorkbench.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireReady: true, targetNodeIds: [sourceNodeId] }).ok) return null;
  const result = projectAnswerChartsToGraph(
    { nodes: state.nodes, edges: state.edges },
    sourceNodeId,
    { mode: 'viewer', origin: 'manual' },
  );
  if (!result.nodeId) return null;
  if (result.created) {
    const tx = state.transactGraph(
      'graph-edit',
      { requireReady: true, targetNodeIds: [sourceNodeId] },
      () => ({
        nodes: result.nodes,
        edges: result.edges,
        selectedId: result.nodeId,
        recordHistory: true,
        markDirty: true,
        bumpRevision: true,
      }),
    );
    if (!tx.ok) return null;
  } else {
    state.select(result.nodeId);
  }
  state.focusNode(result.nodeId);
  return { nodeId: result.nodeId, created: result.created };
}

/** Interactive UI helper: extract one specific chart from a node (answer or viewer) into a standalone excerpt card. */
export function extractSingleChartToCanvasNode(
  sourceNodeId: string,
  chartIndex: number,
  chartsOverride?: readonly AnalysisChartCandidate[],
): { nodeId: string; created: boolean } | null {
  const state = useWorkbench.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireReady: true, targetNodeIds: [sourceNodeId] }).ok) return null;
  const result = projectAnswerChartsToGraph(
    { nodes: state.nodes, edges: state.edges },
    sourceNodeId,
    { mode: 'single', chartIndex, origin: 'manual', ...(chartsOverride ? { chartsOverride } : {}) },
  );
  if (!result.nodeId) return null;
  if (result.created) {
    const tx = state.transactGraph(
      'graph-edit',
      { requireReady: true, targetNodeIds: [sourceNodeId] },
      () => ({
        nodes: result.nodes,
        edges: result.edges,
        selectedId: result.nodeId,
        recordHistory: true,
        markDirty: true,
        bumpRevision: true,
      }),
    );
    if (!tx.ok) return null;
  } else {
    state.select(result.nodeId);
  }
  state.focusNode(result.nodeId);
  return { nodeId: result.nodeId, created: result.created };
}
