import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeGraph, type WorkbenchEdge } from './model.ts';
import { compileExecutionContext } from './execution-context.ts';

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
