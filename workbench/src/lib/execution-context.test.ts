import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeGraph, type WorkbenchEdge } from './model.ts';
import { compileExecutionContext, extractNodeWorkspaceArtifactPaths } from './execution-context.ts';

const node = (id: string, data: Record<string, unknown> = {}) => decodeGraph({ nodes: [{
  id, position: { x: 0, y: 0 }, data: { question: `Q-${id}`, response: `A-${id}`, ...data },
}] })!.nodes[0];
const edge = (source: string, target: string, data = {}): WorkbenchEdge => ({ id: `${source}-${target}`, source, target, data });

test('an independent question has no canvas history and appears exactly once', () => {
  const compiled = compileExecutionContext({ projectId: 'project-a', requestId: 'current',
    question: 'CURRENT-QUESTION', intent: 'root', sourceNodeIds: [],
    nodes: [node('unrelated'), node('current', { question: 'CURRENT-QUESTION' })],
    edges: [edge('unrelated', 'current')],
  });
  assert.equal(compiled.text, 'CURRENT-QUESTION');
  assert.deepEqual(compiled.sources, []);
  assert.deepEqual(compiled.issues, []);
});

test('fan-in Output Citation strictly packs direct selected nodes without recursive ancestor walking, archived text, overlays, or siblings', () => {
  const compiled = compileExecutionContext({ projectId: 'p', requestId: 'current', question: 'CURRENT',
    intent: 'fan-in', sourceNodeIds: ['left', 'right', 'left'],
    nodes: ['root', 'archived', 'left', 'right', 'sibling', 'overlay', 'watch', 'lineage', 'current'].map(id => node(id, { archived: id === 'archived' })),
    edges: [edge('root', 'archived'), edge('archived', 'left'), edge('root', 'right'), edge('root', 'sibling'),
      edge('left', 'current'), edge('overlay', 'left', { isRelationOverlay: true }),
      edge('watch', 'left', { isWatch: true }), edge('lineage', 'left', { isEvidenceLineage: true })],
  });
  assert.deepEqual(compiled.sources.map(source => source.nodeId), ['left', 'right']);
  assert.equal(compiled.text.match(/A-left/g)?.length, 1);
  assert.equal(compiled.text.match(/A-right/g)?.length, 1);
  assert.equal(compiled.text.match(/CURRENT/g)?.length, 1);
  assert.doesNotMatch(compiled.text, /Q-root|A-root|Q-archived|A-archived|sibling|overlay|watch|lineage|Q-current|A-current/);
});

test('single-node Output Citation includes 1-line question anchor, own answer, and persisted workspace artifact @path pointers without forwarding ancestors or ancestor references', () => {
  const nodes = [
    node('main', { question: 'MAIN-ANCESTOR-Q', response: 'MAIN-ANCESTOR-A' }),
    node('note', { kind: 'note', question: 'ANCESTOR-MATERIAL', response: '' }),
    node('cross-cited', { question: 'CROSS-CITED-Q', response: 'CROSS-CITED-A' }),
    node('branch', {
      question: '核心标题行\n第二行历史长指令不应被打包',
      branchContext: 'PASSAGE',
      response: 'PASSAGE',
      academicArtifacts: [
        { kind: 'paper-draft', workspace_path: 'reports/final draft.md', label: '初稿' },
      ],
      analysisCharts: [
        {
          title: 'Fig 1',
          publication_asset: { svg_path: 'figures/fig1.svg', pdf_path: 'figures/fig1.pdf' },
          provenance: { script_ref: 'scripts/plot_fig1.py' },
        },
      ],
    }),
  ];
  const compiled = compileExecutionContext({ projectId: 'p', requestId: 'current', question: 'CURRENT',
    intent: 'branch', sourceNodeIds: ['branch'], nodes,
    edges: [
      edge('main', 'branch'),
      edge('note', 'main'),
      edge('cross-cited', 'main', { isCrossLink: true }),
    ],
  });
  assert.deepEqual(compiled.sources.map(source => source.nodeId), ['branch']);
  assert.match(compiled.text, /Q: 核心标题行/);
  assert.doesNotMatch(compiled.text, /第二行历史长指令不应被打包/);
  assert.equal(compiled.text.match(/PASSAGE/g)?.length, 1);
  assert.match(compiled.text, /@"reports\/final draft\.md"/);
  assert.match(compiled.text, /@figures\/fig1\.svg/);
  assert.match(compiled.text, /@figures\/fig1\.pdf/);
  assert.match(compiled.text, /@scripts\/plot_fig1\.py/);
  assert.doesNotMatch(compiled.text, /MAIN-ANCESTOR|ANCESTOR-MATERIAL|CROSS-CITED/);
});

test('invalid source selection fails closed and intentional highlight excerpts retain only selected text', () => {
  const base = { projectId: 'p', requestId: 'current', question: 'CURRENT', intent: 'continue' as const,
    sourceNodeIds: ['filtered'], nodes: [node('filtered', { response: 'KEEP EXCLUDED', highlightMode: 'filter', highlights: [{ id: 'h', text: 'KEEP' }] })], edges: [] };
  const compiled = compileExecutionContext(base);
  assert.match(compiled.text, /KEEP/);
  assert.doesNotMatch(compiled.text, /EXCLUDED/);
  assert.ok(compileExecutionContext({ ...base, intent: 'root' }).issues.length > 0);
  assert.ok(compileExecutionContext({ ...base, sourceNodeIds: ['current'] }).issues.length > 0);
  assert.ok(compileExecutionContext({ ...base, intent: 'fan-in' }).issues.length > 0);
  assert.ok(compileExecutionContext({ ...base, nodes: [node('filtered', { archived: true })] }).issues.length > 0);
});

test('Output Citation on a child node packs only the child and its selection excerpt without pulling parent history', () => {
  const compiled = compileExecutionContext({ projectId: 'p', requestId: 'new', question: 'CURRENT', intent: 'branch',
    sourceNodeIds: ['child'], nodes: [node('parent', { response: 'PARENT-ONLY-OUTPUT' }), node('child', { branchContext: 'UNIQUE-EXCERPT', response: 'CHILD-ANSWER' })],
    edges: [edge('parent', 'child')],
  });
  assert.deepEqual(compiled.sources.map(source => source.nodeId), ['child']);
  assert.equal(compiled.text.match(/UNIQUE-EXCERPT/g)?.length, 1);
  assert.match(compiled.text, /CHILD-ANSWER/);
  assert.doesNotMatch(compiled.text, /PARENT-ONLY-OUTPUT/);
});

test('extractNodeWorkspaceArtifactPaths and Output Citation include deduplicated ok toolReadReceipt artifact-write paths while excluding failed writes and file-reads', () => {
  const produced = node('producer', {
    question: '生成数据清洗脚本与报告',
    response: '已输出清洗脚本和报告。',
    academicArtifacts: [
      { kind: 'paper-draft', workspace_path: 'reports/summary.md', label: '总结报告' },
    ],
    analysisCharts: [
      {
        title: 'Fig 2',
        publication_asset: { svg_path: 'figures/fig2.svg' },
      },
    ],
    toolReadReceipt: {
      version: 1,
      sessionId: 'sess-art-1',
      turn: 1,
      extractedAt: '2026-12-02T09:00:00Z',
      entries: [
        // Duplicate of academicArtifacts -> deduplicated
        { id: 'w-dup', kind: 'artifact-write', tool: 'write', status: 'ok', path: 'reports/summary.md' },
        // Genuine new written workspace artifact -> INCLUDED
        { id: 'w-new', kind: 'artifact-write', tool: 'write_file', status: 'ok', path: 'scripts/clean data.py' },
        // Failed / denied write -> EXCLUDED
        { id: 'w-err', kind: 'artifact-write', tool: 'write', status: 'error', path: 'reports/denied.md', errorDetail: '审批已拒绝' },
        // Read file -> EXCLUDED (not a written output artifact)
        { id: 'r-in', kind: 'file-read', tool: 'read', status: 'ok', path: 'data/raw.csv' },
      ],
    },
  });

  assert.deepEqual(extractNodeWorkspaceArtifactPaths(produced), [
    'reports/summary.md',
    'figures/fig2.svg',
    'scripts/clean data.py',
  ]);

  const compiled = compileExecutionContext({
    projectId: 'p',
    requestId: 'consumer',
    question: '基于输出继续分析',
    intent: 'branch',
    sourceNodeIds: ['producer'],
    nodes: [produced],
    edges: [],
  });
  assert.match(compiled.text, /@reports\/summary\.md/);
  assert.match(compiled.text, /@figures\/fig2\.svg/);
  assert.match(compiled.text, /@"scripts\/clean data\.py"/);
  assert.doesNotMatch(compiled.text, /denied\.md/);
  assert.doesNotMatch(compiled.text, /raw\.csv/);
});

test('#281: compileExecutionContext serializes structured citedEntities into model context without polluting user question', () => {
  const srcNode = node('src-thought', {
    kind: 'thought',
    question: '队列指标汇总',
    response: '含药物队列探索块',
  });

  const citedEntities = [
    { key: 'view', value: 'drug-cohort', label: '药物队列核心指标', viewId: 'drug-cohort', sourceNodeId: 'src-thought' },
    { key: 'drug', value: 'Metformin', label: '二甲双胍', sourceNodeId: 'src-thought' },
  ];

  const branchCompiled = compileExecutionContext({
    projectId: 'p-281',
    requestId: 'req-branch',
    question: '请按年龄分层比较不良反应率',
    intent: 'branch',
    sourceNodeIds: ['src-thought'],
    branchParentNodeId: 'src-thought',
    citedEntities,
    nodes: [srcNode],
    edges: [],
  });
  assert.equal(branchCompiled.issues.length, 0);
  assert.match(branchCompiled.text, /\[本轮引用项/);
  assert.match(branchCompiled.text, /「药物队列核心指标」（view=drug-cohort, viewId=drug-cohort）/);
  assert.match(branchCompiled.text, /「二甲双胍」（drug=Metformin）/);
  assert.match(branchCompiled.text, /\[当前问题\]\n\n请按年龄分层比较不良反应率$/);

  const rootCompiled = compileExecutionContext({
    projectId: 'p-281',
    requestId: 'req-root',
    question: '解释这个视图的异常波动',
    intent: 'root',
    sourceNodeIds: [],
    citedEntities: [citedEntities[0]!],
    nodes: [srcNode],
    edges: [],
  });
  assert.equal(rootCompiled.issues.length, 0);
  assert.match(rootCompiled.text, /viewId=drug-cohort/);
  assert.match(rootCompiled.text, /\[当前问题\]\n\n解释这个视图的异常波动$/);
});
