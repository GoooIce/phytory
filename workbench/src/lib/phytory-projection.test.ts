import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeGraph, encodeGraph, type WorkbenchEdge, type WorkbenchNode } from './model.ts';
import type { PhytoryWorkspaceSnapshot } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import {
  WORK_ITEM_CARD_WIDTH,
  WORK_ITEM_VERTICAL_STEP,
  computeSpotlightDimmed,
  detectWorkspaceInitGateTrigger,
  isPhytoryRegionFrame,
  isWorkDependencyEdge,
  isWorkItemProjectionNode,
  mergeWorkItemProjection,
  workItemNodeId,
} from './phytory-projection.ts';

function makeThoughtNode(id: string, x: number, y: number, question = '自由探索思考'): WorkbenchNode {
  return {
    id,
    position: { x, y },
    data: {
      kind: 'thought',
      question,
      response: '探索结论',
      summary: '摘要',
      topic: '',
      isCollapsed: false,
      archived: false,
      tokenCount: 0,
      branchContext: '',
      evidence: null,
      evidenceSummary: '',
      instruction: '',
      linkUrl: '',
      linkTitle: '',
      attachmentNames: [],
      frameColor: 'gray',
      frameCarry: true,
      highlights: [],
      highlightCount: 0,
      isRoot: true,
      isBranch: false,
      isEvaluator: false,
      importSource: false,
    },
  };
}

function makeSnapshot(): PhytoryWorkspaceSnapshot {
  return {
    schemaVersion: 1,
    workspaceId: 'ws-demo',
    workspacePath: '/tmp/ws-demo',
    initialized: true,
    isGitRepo: true,
    gitHead: 'abc1234',
    hasGlossary: true,
    hasAdrDir: true,
    revision: 3,
    workItems: [
      {
        id: 'eff-01',
        schemaVersion: 1,
        kind: 'effort',
        domain: 'planning',
        title: '高密度破雾探索地图',
        state: 'open',
        relativePath: '.phytory/work/efforts/high-density/map.md',
        slug: 'high-density',
        parentSlug: null,
        parentId: null,
        blockedBy: [],
        claimedBy: null,
        claimedAt: null,
        destination: '收口 4 个核心决策',
        fogItems: [{ id: 'fog-1', text: '待确认缓存失效窗口' }],
        outOfScopeItems: [{ id: 'oos-1', text: '多机分布式调度' }],
        extensions: { 'pack-a': { lane: 'primary' } },
        body: '探索目标正文',
        etag: 'e0',
        mtimeMs: 100,
      },
      {
        id: 'dec-01',
        schemaVersion: 1,
        kind: 'decision',
        domain: 'planning',
        title: '决策 1：主干数据口径',
        state: 'open',
        relativePath: '.phytory/work/efforts/high-density/issues/01-dec-1.md',
        slug: '01-dec-1',
        parentSlug: 'high-density',
        parentId: 'eff-01',
        blockedBy: [],
        claimedBy: null,
        claimedAt: null,
        extensions: { 'pack-a': { weight: 1 } },
        body: '决策 1 正文',
        etag: 'e1',
        mtimeMs: 101,
      },
      {
        id: 'dec-02',
        schemaVersion: 1,
        kind: 'decision',
        domain: 'planning',
        title: '决策 2：并行对照方案',
        state: 'open',
        relativePath: '.phytory/work/efforts/high-density/issues/02-dec-2.md',
        slug: '02-dec-2',
        parentSlug: 'high-density',
        parentId: 'eff-01',
        blockedBy: [],
        claimedBy: null,
        claimedAt: null,
        extensions: {},
        body: '决策 2 正文',
        etag: 'e2',
        mtimeMs: 102,
      },
      {
        id: 'dec-03',
        schemaVersion: 1,
        kind: 'decision',
        domain: 'planning',
        title: '决策 3：下游汇总策略',
        state: 'open',
        relativePath: '.phytory/work/efforts/high-density/issues/03-dec-3.md',
        slug: '03-dec-3',
        parentSlug: 'high-density',
        parentId: 'eff-01',
        blockedBy: ['dec-01'],
        claimedBy: null,
        claimedAt: null,
        extensions: {},
        body: '决策 3 正文',
        etag: 'e3',
        mtimeMs: 103,
      },
      {
        id: 'tri-01',
        schemaVersion: 1,
        kind: 'triage',
        domain: 'triage',
        title: '接诊线索：异常漂移报告',
        state: 'needs-triage',
        relativePath: '.phytory/work/triage/01-drift.md',
        slug: '01-drift',
        parentSlug: null,
        parentId: null,
        blockedBy: [],
        claimedBy: null,
        claimedAt: null,
        extensions: {},
        body: '原始线索',
        etag: 'e4',
        mtimeMs: 104,
      },
      {
        id: 'dia-01',
        schemaVersion: 1,
        kind: 'diagnostic',
        domain: 'execution',
        title: '故障诊断：空矩阵崩溃',
        state: 'open',
        relativePath: '.phytory/work/diagnostics/01-empty.md',
        slug: '01-empty',
        parentSlug: null,
        parentId: null,
        blockedBy: [],
        claimedBy: null,
        claimedAt: null,
        redReproRecorded: false,
        extensions: {},
        body: '复现步骤',
        etag: 'e5',
        mtimeMs: 105,
      },
    ],
    dependencyEdges: [
      { id: 'dep:dec-01->dec-03', from: 'dec-01', to: 'dec-03' },
    ],
    blockedMap: {
      'dec-03': ['dec-01'],
    },
    frontierIds: ['dec-01', 'dec-02'],
    attentionIds: ['dia-01'],
    wikiPages: [],
    artifacts: [
      {
        id: 'art-1',
        category: 'deliveries',
        packId: null,
        title: '阶段交付摘要',
        relativePath: '.phytory/artifacts/deliveries/phase1.md',
        workItemIds: ['dec-01'],
        mtimeMs: 110,
      },
    ],
    outOfScope: [],
    parseErrors: [],
    activeLeases: {},
    recoverableIds: [],
  };
}

test('dual-layer merge separates thought nodes/edges from work-item projections and enforces >= 370px vertical spacing', () => {
  const thought1 = makeThoughtNode('t-1', 40, 40, '自由思考 1');
  const thought2 = makeThoughtNode('t-2', 520, 40, '自由思考 2');
  const thoughtEdge: WorkbenchEdge = {
    id: 'e-thought',
    source: 't-1',
    target: 't-2',
    data: { isCrossLink: false, isWatch: false },
  };
  const provenanceEdge: WorkbenchEdge = {
    id: 'e-prov',
    source: 't-1',
    target: workItemNodeId('dec-01'),
    data: { isCrossLink: true, edgeRole: 'provenance' },
  };

  const merged = mergeWorkItemProjection([thought1, thought2], [thoughtEdge, provenanceEdge], makeSnapshot());

  // Thought nodes, thought edges, and provenance edges are preserved untouched
  assert.ok(merged.nodes.some(n => n.id === 't-1' && !isWorkItemProjectionNode(n)));
  assert.ok(merged.nodes.some(n => n.id === 't-2' && !isWorkItemProjectionNode(n)));
  assert.ok(merged.edges.some(e => e.id === 'e-thought' && !isWorkDependencyEdge(e)));
  assert.ok(merged.edges.some(e => e.id === 'e-prov' && e.data.edgeRole === 'provenance'));

  // Dependency edge is projected separately
  const depEdges = merged.edges.filter(isWorkDependencyEdge);
  assert.equal(depEdges.length, 1);
  assert.equal(depEdges[0].source, workItemNodeId('dec-01'));
  assert.equal(depEdges[0].target, workItemNodeId('dec-03'));

  // Spatial frames created for effort, triage, diagnostic
  const frames = merged.nodes.filter(isPhytoryRegionFrame);
  assert.ok(frames.some(f => f.data.phytoryRegion?.kind === 'effort'));
  assert.ok(frames.some(f => f.data.phytoryRegion?.kind === 'triage'));
  assert.ok(frames.some(f => f.data.phytoryRegion?.kind === 'diagnostic'));

  // High-density effort map same-column nodes keep 408px width and >= 370px vertical step
  const d1 = merged.nodes.find(n => n.id === workItemNodeId('dec-01'))!;
  const d2 = merged.nodes.find(n => n.id === workItemNodeId('dec-02'))!;
  const d3 = merged.nodes.find(n => n.id === workItemNodeId('dec-03'))!;
  assert.equal(WORK_ITEM_CARD_WIDTH, 408);
  assert.ok(WORK_ITEM_VERTICAL_STEP >= 370);
  assert.equal(d1.position.x, d2.position.x);
  assert.ok(Math.abs(d2.position.y - d1.position.y) >= 370, `vertical spacing ${Math.abs(d2.position.y - d1.position.y)} must be >= 370px`);
  assert.ok(d3.position.x >= d1.position.x + WORK_ITEM_CARD_WIDTH + 60, 'downstream dependent must sit in next column to the right');

  // Linked collaboration artifact attached to dec-01
  assert.equal(d1.data.workItemProjection?.linkedArtifacts.length, 1);
  assert.deepEqual(d1.data.workItemProjection?.item.extensions, { 'pack-a': { weight: 1 } });
});

test('view separation preserves independent canvas layouts and strips truth body/state from persisted graph snapshots', () => {
  const snapshot = makeSnapshot();
  const canvasA = mergeWorkItemProjection([], [], snapshot);
  // User drags dec-01 in Canvas A and collapses it
  const draggedA = canvasA.nodes.map(n => (
    n.id === workItemNodeId('dec-01')
      ? { ...n, position: { x: 999, y: 777 }, data: { ...n.data, isCollapsed: true } }
      : n
  ));

  // Re-project with updated title from disk: Canvas A keeps x=999, y=777, isCollapsed=true while getting new title!
  const updatedSnapshot: PhytoryWorkspaceSnapshot = {
    ...snapshot,
    workItems: snapshot.workItems.map(item => (
      item.id === 'dec-01' ? { ...item, title: '从外部编辑器更新后的标题' } : item
    )),
  };
  const reprojectedA = mergeWorkItemProjection(draggedA, canvasA.edges, updatedSnapshot);
  const d1A = reprojectedA.nodes.find(n => n.id === workItemNodeId('dec-01'))!;
  assert.deepEqual(d1A.position, { x: 999, y: 777 });
  assert.equal(d1A.data.isCollapsed, true);
  assert.equal(d1A.data.workItemProjection?.item.title, '从外部编辑器更新后的标题');

  // Independent Canvas B bound to the same workspace keeps its own default coordinates
  const canvasB = mergeWorkItemProjection([], [], updatedSnapshot);
  const d1B = canvasB.nodes.find(n => n.id === workItemNodeId('dec-01'))!;
  assert.notDeepEqual(d1B.position, { x: 999, y: 777 });

  // Persisted canvas snapshot (encodeGraph) stores ONLY view state (position/dimensions/collapse/workItemId), never truth body/state
  const decoded = decodeGraph({ state: { nodes: [], edges: [] }, version: 1 })!;
  const encoded = encodeGraph({ nodes: reprojectedA.nodes, edges: reprojectedA.edges }, decoded);
  const savedNodes = (encoded.state as { nodes: Array<Record<string, unknown>> }).nodes;
  const savedDec1 = savedNodes.find(n => n.id === workItemNodeId('dec-01'))!;
  const savedData = savedDec1.data as Record<string, unknown>;
  assert.equal(savedData.workItemId, 'dec-01');
  assert.equal(savedData.isCollapsed, true);
  assert.equal(savedData.workItemProjection, undefined);
  assert.equal(savedData.response, '');
  assert.equal(savedData.question, '');
  // Dependency edges are derived from disk truth and not persisted as static thought edges
  const savedEdges = (encoded.state as { edges: Array<Record<string, unknown>> }).edges;
  assert.equal(savedEdges.some(e => (e.data as Record<string, unknown>)?.edgeRole === 'dependency'), false);
});

test('frontier spotlight dims peripheral branches by default and clears dimming in full-coexistence mode', () => {
  const thought = makeThoughtNode('t-peripheral', 40, 40, '旁支自由思考');
  const snapshot = makeSnapshot();
  const merged = mergeWorkItemProjection([thought], [], snapshot);

  const spotlight = computeSpotlightDimmed({
    nodes: merged.nodes,
    edges: merged.edges,
    selectedId: null,
    frontierIds: snapshot.frontierIds,
    attentionIds: snapshot.attentionIds,
    lens: 'frontier',
  });
  assert.equal(spotlight.active, true);
  // Frontier (dec-01, dec-02) and Attention (dia-01) stay 100% highlighted
  assert.equal(spotlight.dimmedNodeIds.has(workItemNodeId('dec-01')), false);
  assert.equal(spotlight.dimmedNodeIds.has(workItemNodeId('dec-02')), false);
  assert.equal(spotlight.dimmedNodeIds.has(workItemNodeId('dia-01')), false);
  // Peripheral thought node & non-frontier triage / blocked node are dimmed
  assert.equal(spotlight.dimmedNodeIds.has('t-peripheral'), true);
  assert.equal(spotlight.dimmedNodeIds.has(workItemNodeId('dec-03')), true);

  // Selecting dec-03 highlights dec-03 AND its direct upstream dec-01
  const spotlightSelected = computeSpotlightDimmed({
    nodes: merged.nodes,
    edges: merged.edges,
    selectedId: workItemNodeId('dec-03'),
    frontierIds: snapshot.frontierIds,
    attentionIds: snapshot.attentionIds,
    lens: 'frontier',
  });
  assert.equal(spotlightSelected.dimmedNodeIds.has(workItemNodeId('dec-03')), false);
  assert.equal(spotlightSelected.dimmedNodeIds.has(workItemNodeId('dec-01')), false);

  // Full coexistence mode ("全量共存") disables all dimming
  const fullMode = computeSpotlightDimmed({
    nodes: merged.nodes,
    edges: merged.edges,
    selectedId: null,
    frontierIds: snapshot.frontierIds,
    attentionIds: snapshot.attentionIds,
    lens: 'all',
  });
  assert.equal(fullMode.active, false);
  assert.equal(fullMode.dimmedNodeIds.size, 0);

  // Pure thought canvas (no work items) is never dimmed even when lens === 'frontier'
  const pureThoughtSpotlight = computeSpotlightDimmed({
    nodes: [thought],
    edges: [],
    selectedId: null,
    frontierIds: [],
    attentionIds: [],
    lens: 'frontier',
  });
  assert.equal(pureThoughtSpotlight.active, false);
  assert.equal(pureThoughtSpotlight.dimmedNodeIds.size, 0);
});

test('workspace init gate blocks all non-empty submissions when unbound, splits truth vs non-truth when bound-uninitialized, and allows all when initialized', () => {
  const states: Array<[string | undefined, boolean]> = [
    [undefined, false],
    ['ws-1', false],
    ['ws-1', true],
  ];

  // Empty or whitespace-only text never triggers the gate in any state
  for (const [wsId, initialized] of states) {
    for (const emptyInput of ['', '   \n\t  ']) {
      const gate = detectWorkspaceInitGateTrigger(emptyInput, wsId, initialized);
      assert.equal(gate.required, false);
      assert.equal(gate.command, null);
      assert.equal(gate.reason, null);
    }
  }

  // 1. Unbound workspace (boundWorkspaceId === undefined): EVERY non-empty submission is gated
  {
    const freePrompt = detectWorkspaceInitGateTrigger('帮我对比这两种归一化方法的优缺点', undefined, false);
    assert.equal(freePrompt.required, true);
    assert.equal(freePrompt.command, null);
    assert.match(freePrompt.reason ?? '', /所属工作区|归属工作区/);

    for (const [cmd, input] of [
      ['ask-phytory', '/ask-phytory'],
      ['ask-phytory', '/ask-phytory 我目前不确定该用哪个技能，先帮我路由'],
      ['lit-review', '/lit-review 总结近期相关文献'],
      ['init-workspace', '/init-workspace'],
      ['triage', '/triage 收到合作者的异常报告'],
      ['grill-with-docs', '/grill-with-docs 明确变量定义与边界'],
      ['wayfinder', '/wayfinder 开启新课题'],
    ] as const) {
      const gate = detectWorkspaceInitGateTrigger(input, undefined, false);
      assert.equal(gate.required, true, `expected ${input} to gate when unbound`);
      assert.equal(gate.command, cmd);
      assert.match(gate.reason ?? '', /所属工作区|归属工作区/);
    }
  }

  // 2. Bound workspace but `.phytory/` uninitialized: free thought, /ask-phytory, and research-action skills pass; truth commands gate
  {
    const freePrompt = detectWorkspaceInitGateTrigger('帮我对比这两种归一化方法的优缺点', 'ws-1', false);
    assert.equal(freePrompt.required, false);
    assert.equal(freePrompt.command, null);
    assert.equal(freePrompt.reason, null);

    for (const [cmd, input] of [
      ['ask-phytory', '/ask-phytory'],
      ['ask-phytory', '/ask-phytory 我目前不确定该用哪个技能，先帮我路由'],
      ['lit-review', '/lit-review 总结近期相关文献'],
    ] as const) {
      const gate = detectWorkspaceInitGateTrigger(input, 'ws-1', false);
      assert.equal(gate.required, false, `expected ${input} not to gate when bound-uninitialized`);
      assert.equal(gate.command, cmd);
      assert.equal(gate.reason, null);
    }

    for (const [cmd, input] of [
      ['init-workspace', '/init-workspace'],
      ['triage', '/triage 收到合作者的异常报告'],
      ['grill-with-docs', '/grill-with-docs 明确变量定义与边界'],
      ['wayfinder', '/wayfinder 开启新课题'],
    ] as const) {
      const gate = detectWorkspaceInitGateTrigger(input, 'ws-1', false);
      assert.equal(gate.required, true, `expected ${cmd} to gate when bound-uninitialized`);
      assert.equal(gate.command, cmd);
      assert.match(gate.reason ?? '', /\.phytory\//);
    }
  }

  // 3. Bound workspace and `.phytory/` initialized: all submissions pass
  {
    const freePrompt = detectWorkspaceInitGateTrigger('帮我对比这两种归一化方法的优缺点', 'ws-1', true);
    assert.equal(freePrompt.required, false);
    assert.equal(freePrompt.command, null);
    assert.equal(freePrompt.reason, null);

    for (const [cmd, input] of [
      ['ask-phytory', '/ask-phytory'],
      ['ask-phytory', '/ask-phytory 我目前不确定该用哪个技能，先帮我路由'],
      ['lit-review', '/lit-review 总结近期相关文献'],
      ['init-workspace', '/init-workspace'],
      ['triage', '/triage 收到合作者的异常报告'],
      ['grill-with-docs', '/grill-with-docs 明确变量定义与边界'],
      ['wayfinder', '/wayfinder 开启新课题'],
    ] as const) {
      const gate = detectWorkspaceInitGateTrigger(input, 'ws-1', true);
      assert.equal(gate.required, false, `expected ${cmd} to pass when bound & initialized`);
      assert.equal(gate.command, cmd);
      assert.equal(gate.reason, null);
    }
  }
});
