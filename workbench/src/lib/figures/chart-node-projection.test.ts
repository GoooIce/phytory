import test from 'node:test';
import assert from 'node:assert/strict';
import { ANALYSIS_CHART_SCHEMA_VERSION } from './analysis-chart.ts';
import {
  analysisChartStableKey,
  detectChartExtractionIntent,
  findChartViewerNode,
  findSingleChartExcerptNode,
  projectAnswerChartsToGraph,
  readAnswerChartExcerpt,
} from './chart-node-projection.ts';
import { decodeGraph, encodeGraph, type WorkbenchNode } from '../model.ts';
import { isDerivationEdge } from '../lineage-path.ts';

function sampleProvenance() {
  return {
    stat_engine: 'python',
    script_ref: '.artifacts/nacc75-allergy/compute_chart_data.py',
    data_sha256: '861b98e02ebe1234567890',
    dataset_source: 'user_file',
    packages: ['pandas==2.3.3'],
  };
}

function sampleFlintChart(id = 'chart-1', title = '过敏亚型重叠组合分布') {
  return {
    schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
    id,
    title,
    renderer: 'flint',
    flint_spec: {
      data: { values: [{ combo: '无过敏', n: 1648 }, { combo: 'NSAID', n: 120 }] },
      chart_spec: {
        chartType: 'Bar Chart',
        title,
        encodings: { x: 'combo', y: 'n' },
      },
    },
    provenance: sampleProvenance(),
  };
}

function samplePublicationFigure(id = 'pub-1', title = '药物过敏与 AD / 痴呆的校正 OR（森林图）') {
  return {
    schema_version: ANALYSIS_CHART_SCHEMA_VERSION,
    id,
    title,
    renderer: 'publication_asset',
    publication_asset: {
      svg_path: '.artifacts/nacc75-allergy/figures/fig1_forest.svg',
      dpi: 300,
      width_mm: 190,
      height_mm: 103,
    },
    provenance: sampleProvenance(),
  };
}

function makeAnswerNode(overrides: Partial<WorkbenchNode['data']> = {}): WorkbenchNode {
  return {
    id: 'ans-1',
    position: { x: 100, y: 80 },
    width: 408,
    height: 360,
    data: {
      kind: 'thought',
      question: '请绘制药物过敏亚型分布柱状图和 AD 校正 OR 森林图',
      response: '已完成绘图分析。',
      summary: '',
      topic: '',
      isCollapsed: false,
      archived: false,
      tokenCount: 10,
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
      isRoot: true,
      isBranch: false,
      isEvaluator: false,
      importSource: false,
      createdAt: '2026-11-28T00:00:00Z',
      modifiedAt: '2026-11-28T00:00:00Z',
      analysisCharts: [sampleFlintChart(), samplePublicationFigure()],
      ...overrides,
    },
  };
}

test('detectChartExtractionIntent recognizes Chinese and English chart requests', () => {
  const cn = detectChartExtractionIntent({
    question: '请帮我画一个药物过敏与 AD 的森林图和分布柱状图',
    charts: [sampleFlintChart()],
  });
  assert.equal(cn.shouldExtract, true);
  assert.equal(cn.reason, 'question_chart_intent');

  const en = detectChartExtractionIntent({
    question: 'Plot the calibration curve and ROC figure for this cohort',
    charts: [sampleFlintChart()],
  });
  assert.equal(en.shouldExtract, true);
  assert.equal(en.reason, 'question_chart_intent');
});

test('detectChartExtractionIntent skips when no chart intent or explicitly text-only', () => {
  const noIntent = detectChartExtractionIntent({
    question: '统计一下 NACC75 数据里总共有多少条样本记录',
    charts: [sampleFlintChart()],
  });
  assert.equal(noIntent.shouldExtract, false);
  assert.equal(noIntent.reason, 'no_chart_intent');

  const suppressed = detectChartExtractionIntent({
    question: '请总结药物过敏与 AD 的关系，仅文字结论，不要画图',
    charts: [samplePublicationFigure()],
  });
  assert.equal(suppressed.shouldExtract, false);
  assert.equal(suppressed.reason, 'explicit_no_chart_intent');
});

test('detectChartExtractionIntent recognizes short follow-up confirmations after a figure question', () => {
  const followUp = detectChartExtractionIntent({
    question: '好按建议都出一份',
    parentQuestion: '这个过程有哪些可以做成生物信息图的？',
    response: '明白。我按 1–11 逐张出图。',
    charts: [sampleFlintChart()],
  });
  assert.equal(followUp.shouldExtract, true);
  assert.equal(followUp.reason, 'question_chart_intent');
});

test('detectChartExtractionIntent extracts dedicated publication_asset deliverables automatically', () => {
  const pub = detectChartExtractionIntent({
    question: '对 NACC75 药物过敏队列执行 TabFM 闭环实测并输出成果',
    charts: [sampleFlintChart(), samplePublicationFigure()],
  });
  assert.equal(pub.shouldExtract, true);
  assert.equal(pub.reason, 'publication_figure_output');
  assert.equal(pub.validChartCount, 2);
});

test('projectAnswerChartsToGraph spawns viewer node with derivation edge and stays idempotent', () => {
  const answer = makeAnswerNode();
  const first = projectAnswerChartsToGraph(
    { nodes: [answer], edges: [] },
    answer.id,
    { mode: 'viewer', origin: 'auto-intent', intentReason: 'question_chart_intent', id: 'viewer-1' },
  );
  assert.equal(first.created, true);
  assert.equal(first.nodeId, 'viewer-1');
  assert.equal(first.nodes.length, 2);
  assert.equal(first.edges.length, 1);

  const viewer = findChartViewerNode(first.nodes, answer.id);
  assert.ok(viewer);
  assert.equal(viewer.width, 540);
  assert.ok(viewer.position.x > answer.position.x + 408);
  assert.equal(viewer.data.analysisCharts?.length, 2);
  const meta = readAnswerChartExcerpt(viewer.data.researchExcerpt);
  assert.equal(meta?.kind, 'answer-chart');
  assert.equal(meta?.mode, 'viewer');
  assert.equal(meta?.sourceNodeId, answer.id);
  assert.equal(isDerivationEdge(first.edges[0], first.nodes), true);

  // Re-running auto-intent projection updates in place instead of creating a duplicate
  const second = projectAnswerChartsToGraph(
    { nodes: first.nodes, edges: first.edges },
    answer.id,
    { mode: 'viewer', origin: 'auto-intent', intentReason: 'question_chart_intent' },
  );
  assert.equal(second.created, false);
  assert.equal(second.nodeId, 'viewer-1');
  assert.equal(second.nodes.length, 2);
  assert.equal(second.edges.length, 1);
});

test('projectAnswerChartsToGraph extracts single chart excerpt and survives model round-trip', () => {
  const answer = makeAnswerNode();
  const projected = projectAnswerChartsToGraph(
    { nodes: [answer], edges: [] },
    answer.id,
    { mode: 'single', chartIndex: 1, origin: 'manual', id: 'fig-single-1' },
  );
  assert.equal(projected.created, true);
  assert.equal(projected.nodeId, 'fig-single-1');

  const key = analysisChartStableKey(answer.data.analysisCharts![1], 1);
  const found = findSingleChartExcerptNode(projected.nodes, answer.id, key);
  assert.ok(found);
  assert.equal(found.data.analysisCharts?.length, 1);

  // Round-trip through encodeGraph / decodeGraph preserves excerpt metadata and charts
  const baseDecoded = decodeGraph({ state: { nodes: [], edges: [] } });
  assert.ok(baseDecoded);
  const raw = encodeGraph({ nodes: projected.nodes, edges: projected.edges }, baseDecoded);
  const decoded = decodeGraph(raw);
  assert.ok(decoded);
  const roundTripped = decoded.nodes.find(n => n.id === 'fig-single-1');
  assert.ok(roundTripped);
  assert.equal(readAnswerChartExcerpt(roundTripped.data.researchExcerpt)?.chartKey, key);
  assert.equal(roundTripped.data.analysisCharts?.length, 1);
});
