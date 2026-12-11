import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORPORA, corpusGraph } from './corpus.ts';
import { autoLayout, graphBounds, placeNewNodes } from './layout.ts';
import { frameMembers, nodeRect } from './graph.ts';
import { isContentKind, isStructuralEdge, type WorkbenchEdge, type WorkbenchNode } from './model.ts';
import type { CardSize } from './layout.ts';
import { rememberCanvasCardSize, resetWorkbenchStore, useWorkbench } from '../store.ts';
import { emptyHistory } from './history.ts';

function overlaps(a: { x: number; y: number; width: number; height: number }, b: typeof a): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

test('a chain lays out left-to-right without overlaps', () => {
  const graph = corpusGraph('imported-session');
  const laid = autoLayout(graph.nodes, graph.edges);
  const chain = ['i-1', 'i-2', 'i-3', 'i-4', 'i-5', 'i-6', 'i-7', 'i-8']
    .map((id) => laid.find((node) => node.id === id));
  for (let index = 1; index < chain.length; index += 1) {
    const previous = chain[index - 1];
    const current = chain[index];
    assert.ok(previous && current);
    assert.ok(current.position.x >= previous.position.x + nodeRect(previous).width, `${current.id} should sit to the right of ${previous.id}`);
    assert.equal(current.position.y, previous.position.y, `${current.id} should continue on the same row as ${previous.id}`);
    assert.equal(overlaps(nodeRect(previous), nodeRect(current)), false, `${previous.id} overlaps ${current.id}`);
  }
});

test('non-overlapping content and non-carry frames keep hand-placed positions while frameCarry free frames refit moved members', () => {
  const graph = corpusGraph('frames');
  const before = new Map(graph.nodes.map((node) => [node.id, nodeRect(node)]));
  const laid = autoLayout(graph.nodes, graph.edges);
  const byId = new Map(laid.map((node) => [node.id, node]));

  // Non-overlapping note and frameCarry=false frame must not move or resize.
  assert.deepEqual(nodeRect(byId.get('n-note')!), before.get('n-note'));
  assert.deepEqual(nodeRect(byId.get('f-right')!), before.get('f-right'));

  // frameCarry=true free frame f-left encloses moved members n-left & n-middle and must refit around them with padding.
  const fLeft = byId.get('f-left')!;
  const fLeftRect = nodeRect(fLeft);
  const leftRect = nodeRect(byId.get('n-left')!);
  const middleRect = nodeRect(byId.get('n-middle')!);
  assert.ok(fLeftRect.x <= leftRect.x - 24, 'refitted frame must pad left edge of members');
  assert.ok(fLeftRect.y <= leftRect.y - 56, 'refitted frame must reserve top header clearance above members');
  assert.ok(fLeftRect.x + fLeftRect.width >= middleRect.x + middleRect.width + 24, 'refitted frame must pad right edge of members');
  assert.ok(fLeftRect.y + fLeftRect.height >= Math.max(leftRect.y + leftRect.height, middleRect.y + middleRect.height) + 24, 'refitted frame must pad bottom edge of members');
  const postMembers = frameMembers(fLeft, laid).map((member) => member.id);
  assert.ok(postMembers.includes('n-left') && postMembers.includes('n-middle'), 'refitted frame must continue to own its moved members');
});

test('a merge sits to the right of every structural parent', () => {
  const graph = corpusGraph('multi-branch');
  const laid = autoLayout(graph.nodes, graph.edges);
  const byId = new Map(laid.map((node) => [node.id, node]));
  const merge = byId.get('n-merge');
  assert.ok(merge);
  for (const parentId of ['n-a', 'n-b', 'n-c']) {
    const parent = byId.get(parentId);
    assert.ok(parent);
    assert.ok(
      merge.position.x >= parent.position.x + nodeRect(parent).width,
      `${parentId} must clear the merge horizontally`,
    );
  }
});

test('sibling and explore branches stack vertically in the column right of their root', () => {
  const graph = corpusGraph('multi-branch');
  const laid = autoLayout(graph.nodes, graph.edges);
  const byId = new Map(laid.map((node) => [node.id, node]));
  const root = byId.get('n-root');
  const a = byId.get('n-a');
  const b = byId.get('n-b');
  const c = byId.get('n-c');
  assert.ok(root && a && b && c);
  assert.ok(a.position.x >= root.position.x + nodeRect(root).width);
  assert.equal(a.position.x, b.position.x);
  assert.equal(b.position.x, c.position.x);
  assert.equal(a.position.y, root.position.y);
  assert.ok(b.position.y > a.position.y);
  assert.ok(c.position.y > b.position.y);
});

test('a follow-up shifts down past an occupied seat in the right column and leaves hand-placed nodes untouched', () => {
  const [sample] = corpusGraph('three-node').nodes;
  const parent = { ...sample, id: 'parent', position: { x: 100, y: 80 }, width: 408, height: 180 };
  const blocker = { ...sample, id: 'blocker', position: { x: 604, y: 80 }, width: 408, height: 220 };
  const followup = {
    ...sample,
    id: 'followup',
    position: { x: 0, y: 0 },
    width: 408,
    data: { ...sample.data, response: '', researchPending: true },
  };
  const input = [parent, blocker, followup];
  const placed = placeNewNodes(input, [{ id: 'continuation', source: parent.id, target: followup.id, data: {} }], [followup.id]);

  assert.deepEqual(placed.slice(0, 2).map((node) => node.position), [
    { x: 100, y: 80 }, { x: 604, y: 80 },
  ]);
  assert.equal(placed[2].position.x, 604);
  assert.ok(placed[2].position.y >= blocker.position.y + blocker.height + 28);
  assert.deepEqual(followup.position, { x: 0, y: 0 });
});

test('a merge clears every parent horizontally even when supplied before one of its parents', () => {
  const [sample] = corpusGraph('three-node').nodes;
  const card = (id: string, x: number, y: number) => ({ ...sample, id, position: { x, y }, width: 408, height: 180 });
  const nodes = [card('parent', 100, 80), card('first', 604, 80), card('merge', 0, 0), card('other-parent', 0, 0)];
  const edges: WorkbenchEdge[] = [
    { id: 'first-edge', source: 'parent', target: 'first', data: {} },
    { id: 'merge-first', source: 'parent', target: 'merge', data: {} },
    { id: 'other-edge', source: 'parent', target: 'other-parent', data: { isBranchFromSelection: true } },
    { id: 'merge-other', source: 'other-parent', target: 'merge', data: {} },
  ];
  const placed = placeNewNodes(nodes, edges, ['merge', 'other-parent']);

  assert.equal(placed[3].position.x, 604);
  assert.ok(placed[3].position.y >= placed[1].position.y + 180);
  assert.ok(placed[2].position.x >= placed[3].position.x + 408);
  assert.deepEqual(placed.slice(0, 2), nodes.slice(0, 2));
});

test('a follow-up clears the rendered width of a wide parent card horizontally', () => {
  const [sample] = corpusGraph('three-node').nodes;
  const parent = { ...sample, id: 'parent', position: { x: 40, y: 40 } };
  const child = { ...sample, id: 'follow-up', position: { x: 0, y: 0 } };
  const sizes = new WeakMap([[parent.data, { width: 640, height: 320 }]]);
  const placed = placeNewNodes([parent, child], [
    { id: 'follow-up-edge', source: parent.id, target: child.id, data: {} },
  ], [child.id], sizes);

  assert.equal(placed[1].position.y, 40);
  assert.ok(placed[1].position.x >= 40 + 640 + 96);
  assert.deepEqual(placed[0].position, { x: 40, y: 40 });
});

test('a mixed merge clears a file that sits further right than its thought parent', () => {
  const [sample] = corpusGraph('three-node').nodes;
  const parent = { ...sample, id: 'parent', position: { x: 40, y: 40 }, width: 408, height: 180 };
  const file = { ...sample, id: 'file', position: { x: 760, y: 320 }, width: 360, height: 240, data: { ...sample.data, kind: 'file' as const } };
  const child = { ...sample, id: 'merge', position: { x: 0, y: 0 }, width: 408 };
  const placed = placeNewNodes([parent, file, child], [
    { id: 'thought-edge', source: parent.id, target: child.id, data: {} },
    { id: 'file-edge', source: file.id, target: child.id, data: {} },
  ], [child.id]);

  assert.ok(placed[2].position.x >= file.position.x + file.width + 96);
});

test('re-seating corpus leaves preserves positions, left-to-right direction and clear space', (t) => {
  let checked = 0;
  for (const { id } of CORPORA) {
    const { nodes, edges } = corpusGraph(id);
    const structural = edges.filter(isStructuralEdge);
    const leaves = nodes.filter((node) =>
      node.data.kind === 'thought' && structural.some((edge) => edge.target === node.id)
      && !structural.some((edge) => edge.source === node.id));
    for (const leaf of leaves.slice(0, 6)) {
      const rest = nodes.filter((node) => node.id !== leaf.id);
      const before = rest.map((node) => ({ ...node.position }));
      const placed = placeNewNodes([...rest, { ...leaf, position: { x: 0, y: 0 } }], edges, [leaf.id]);
      const seat = placed[rest.length];
      const label = `${id}/${leaf.id}`;
      assert.deepEqual(placed.slice(0, -1).map((node) => node.position), before, `${label} moved another node`);
      for (const node of rest) {
        if (node.data.kind === 'frame') continue;
        const parent = structural.find((edge) => edge.source === node.id && edge.target === leaf.id);
        if (parent !== undefined && !isContentKind(node.data.kind)) {
          const rect = nodeRect(node);
          assert.ok(seat.position.x >= rect.x + rect.width, `${label} sits left of ${node.id}`);
        }
        if (!node.data.isCollapsed) assert.equal(overlaps(nodeRect(seat), nodeRect(node)), false, `${label} overlaps ${node.id}`);
      }
      checked += 1;
    }
  }
  assert.ok(checked > 0, 'the corpus contains connected leaves');
  t.diagnostic(`Re-seated ${checked} leaves across ${CORPORA.length} corpora`);
});

test('graphBounds covers every non-frame node', () => {
  const graph = corpusGraph('three-node');
  const bounds = graphBounds(graph.nodes);
  assert.ok(bounds);
  for (const node of graph.nodes.filter((entry) => entry.data.kind !== 'frame')) {
    const rect = nodeRect(node);
    assert.ok(rect.x >= bounds.x);
    assert.ok(rect.y >= bounds.y);
    assert.ok(rect.x + rect.width <= bounds.x + bounds.width + 0.001);
    assert.ok(rect.y + rect.height <= bounds.y + bounds.height + 0.001);
  }
});

test('autoLayout untangles strictly overlapping file cards while keeping non-overlapping content fixed', () => {
  const [sample] = corpusGraph('three-node').nodes;
  const fileA = {
    ...sample,
    id: 'file-a',
    position: { x: 100, y: 100 },
    width: 360,
    height: 320,
    data: { ...sample.data, kind: 'file' as const },
  };
  const fileB = {
    ...sample,
    id: 'file-b',
    position: { x: 136, y: 128 },
    width: 360,
    height: 320,
    data: { ...sample.data, kind: 'file' as const },
  };
  const untouchedNote = {
    ...sample,
    id: 'note-far',
    position: { x: 900, y: 80 },
    width: 360,
    height: 220,
    data: { ...sample.data, kind: 'note' as const },
  };
  const laid = autoLayout([fileA, fileB, untouchedNote], []);
  const outA = laid.find((n) => n.id === 'file-a')!;
  const outB = laid.find((n) => n.id === 'file-b')!;
  const outNote = laid.find((n) => n.id === 'note-far')!;

  assert.deepEqual(outA.position, { x: 100, y: 100 }, 'top overlapping card anchors in place');
  assert.equal(overlaps(nodeRect(outA), nodeRect(outB)), false, 'colliding file cards must no longer overlap');
  assert.ok(outB.position.y >= outA.position.y + 320, 'lower colliding card shifts cleanly below upper card');
  assert.deepEqual(outNote.position, { x: 900, y: 80 }, 'non-overlapping content card must keep its position');

  // Unanchored thought root must not be placed on top of material cards near x=0..500
  const thoughtRoot = {
    ...sample,
    id: 'thought-root',
    position: { x: 40, y: 40 },
    width: 408,
    height: 220,
    data: { ...sample.data, kind: 'thought' as const },
  };
  const laidWithThought = autoLayout([fileA, fileB, thoughtRoot], []);
  const outThought = laidWithThought.find((n) => n.id === 'thought-root')!;
  const outFileA = laidWithThought.find((n) => n.id === 'file-a')!;
  assert.equal(overlaps(nodeRect(outThought), nodeRect(outFileA)), false, 'thought root must clear material cards');
});

test('autoLayout keeps fixed content cards in place while all branching thought descendants avoid overlapping them', () => {
  const [sample] = corpusGraph('three-node').nodes;
  const thought = (id: string, x: number, y: number, height = 220) => ({
    ...sample,
    id,
    position: { x, y },
    width: 408,
    height,
    data: { ...sample.data, kind: 'thought' as const, question: `问题 ${id}`, response: `回答 ${id}` },
  });
  const root = thought('t-root', 0, 0, 220);
  const childA = thought('t-a', 200, 100, 220);
  const childB = thought('t-b', 200, 200, 220);
  const grandB = thought('t-b1', 300, 300, 220);

  // Hand-placed reference source directly in column 1 where childB lands, and note directly in column 2 where grandB lands.
  const fixedFile = {
    ...sample,
    id: 'ref-col1',
    position: { x: 504, y: 240 },
    width: 408,
    height: 360,
    data: { ...sample.data, kind: 'file' as const, question: 'protocol.pdf' },
  };
  const fixedNote = {
    ...sample,
    id: 'note-col2',
    position: { x: 1008, y: 600 },
    width: 408,
    height: 240,
    data: { ...sample.data, kind: 'note' as const, question: '实验记录' },
  };

  const edges: WorkbenchEdge[] = [
    { id: 'e-r-a', source: 't-root', target: 't-a', data: {} },
    { id: 'e-r-b', source: 't-root', target: 't-b', data: { isBranchFromSelection: true } },
    { id: 'e-b-b1', source: 't-b', target: 't-b1', data: {} },
  ];

  const laid = autoLayout([root, childA, childB, grandB, fixedFile, fixedNote], edges);
  const byId = new Map(laid.map((node) => [node.id, node]));

  // Non-overlapping content cards must stay at exact user positions.
  assert.deepEqual(byId.get('ref-col1')!.position, { x: 504, y: 240 });
  assert.deepEqual(byId.get('note-col2')!.position, { x: 1008, y: 600 });

  // Left-to-right topological ordering holds for every structural edge.
  for (const edge of edges) {
    const src = byId.get(edge.source)!;
    const dst = byId.get(edge.target)!;
    assert.ok(dst.position.x >= src.position.x + nodeRect(src).width, `${edge.target} must sit right of ${edge.source}`);
  }

  // Zero pairwise overlaps across ALL non-frame cards (thoughts + fixed content).
  for (let i = 0; i < laid.length; i += 1) {
    for (let j = i + 1; j < laid.length; j += 1) {
      assert.equal(
        overlaps(nodeRect(laid[i]), nodeRect(laid[j])),
        false,
        `${laid[i].id} must not overlap ${laid[j].id}`,
      );
    }
  }
});

test('autoLayout uses measured work-tier dimensions to prevent overlaps when persisted heights are absent', () => {
  const [sample] = corpusGraph('three-node').nodes;
  const root = {
    ...sample,
    id: 'm-root',
    position: { x: 0, y: 0 },
    width: undefined,
    height: undefined,
    data: { ...sample.data, kind: 'thought' as const, question: '短问题', response: '短答复' },
  };
  const branchA = {
    ...sample,
    id: 'm-a',
    position: { x: 0, y: 0 },
    width: undefined,
    height: undefined,
    data: { ...sample.data, kind: 'thought' as const, question: '分支 A', response: '短答复' },
  };
  const branchB = {
    ...sample,
    id: 'm-b',
    position: { x: 0, y: 0 },
    width: undefined,
    height: undefined,
    data: { ...sample.data, kind: 'thought' as const, question: '分支 B', response: '短答复' },
  };
  const fixedRef = {
    ...sample,
    id: 'm-ref',
    position: { x: 504, y: 400 },
    width: undefined,
    height: undefined,
    data: { ...sample.data, kind: 'file' as const, question: 'tall-table.csv' },
  };

  // Work-tier measured heights are much taller than the default 220px estimate.
  const measurements = new WeakMap<WorkbenchNode['data'], CardSize>([
    [root.data, { width: 408, height: 420 }],
    [branchA.data, { width: 408, height: 460 }],
    [branchB.data, { width: 408, height: 340 }],
    [fixedRef.data, { width: 408, height: 520 }],
  ]);

  const edges: WorkbenchEdge[] = [
    { id: 'e-ma', source: 'm-root', target: 'm-a', data: {} },
    { id: 'e-mb', source: 'm-root', target: 'm-b', data: { isBranchFromSelection: true } },
  ];

  const laid = autoLayout([root, branchA, branchB, fixedRef], edges, measurements);
  const rectOf = (id: string) => {
    const n = laid.find((item) => item.id === id)!;
    const m = measurements.get(n.data)!;
    return { x: n.position.x, y: n.position.y, width: m.width, height: m.height };
  };

  // Fixed ref stays fixed while both branchA (460px tall at y=0 -> overlaps y=400!) and branchB clear it cleanly.
  assert.deepEqual(laid.find((item) => item.id === 'm-ref')!.position, { x: 504, y: 400 });
  const ids = ['m-root', 'm-a', 'm-b', 'm-ref'];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      assert.equal(
        overlaps(rectOf(ids[i]), rectOf(ids[j])),
        false,
        `measured ${ids[i]} must not overlap measured ${ids[j]}`,
      );
    }
  }
});

test('autoLayout refits nested frameCarry free frames using measured sizes while leaving truth-projected regions and empty frames untouched', () => {
  const [sample] = corpusGraph('three-node').nodes;
  const memberA = {
    ...sample,
    id: 'fm-a',
    position: { x: 100, y: 120 },
    width: undefined,
    height: undefined,
    data: { ...sample.data, kind: 'thought' as const, question: '节点 A', response: '简短回复' },
  };
  const memberB = {
    ...sample,
    id: 'fm-b',
    position: { x: 120, y: 140 },
    width: undefined,
    height: undefined,
    data: { ...sample.data, kind: 'thought' as const, question: '节点 B', response: '简短回复' },
  };
  const regionMember = {
    ...sample,
    id: 'reg-item',
    position: { x: 1520, y: 120 },
    width: 408,
    height: 200,
    data: { ...sample.data, kind: 'thought' as const, question: '工作项节点', response: '' },
  };
  const innerFreeFrame = {
    ...sample,
    id: 'frame-inner',
    position: { x: 60, y: 60 },
    width: 520,
    height: 360,
    data: { ...sample.data, kind: 'frame' as const, frameCarry: true, question: '子区域' },
  };
  const outerFreeFrame = {
    ...sample,
    id: 'frame-outer',
    position: { x: 20, y: 10 },
    width: 640,
    height: 460,
    data: { ...sample.data, kind: 'frame' as const, frameCarry: true, question: '外区域' },
  };
  const emptyFreeFrame = {
    ...sample,
    id: 'frame-empty',
    position: { x: 2400, y: 80 },
    width: 320,
    height: 220,
    data: { ...sample.data, kind: 'frame' as const, frameCarry: true, question: '空区域' },
  };
  const truthRegionFrame = {
    ...sample,
    id: 'frame-spec-region',
    position: { x: 1460, y: 40 },
    width: 540,
    height: 380,
    data: {
      ...sample.data,
      kind: 'frame' as const,
      frameCarry: true,
      question: '规格区域',
      phytoryRegionId: 'region-spec-1',
      phytoryRegion: {
        regionId: 'region-spec-1',
        kind: 'spec' as const,
        slug: 'spec-1',
        title: '规格区域',
        totalCount: 1,
        frontierCount: 1,
        resolvedCount: 0,
        fogItems: [],
        outOfScopeItems: [],
      },
    },
  };

  const measurements = new WeakMap([
    [memberA.data, { width: 408, height: 390 }],
    [memberB.data, { width: 408, height: 420 }],
  ]);
  const edges: WorkbenchEdge[] = [
    { id: 'e-ab', source: 'fm-a', target: 'fm-b', data: {} },
  ];

  const laid = autoLayout(
    [outerFreeFrame, innerFreeFrame, emptyFreeFrame, truthRegionFrame, memberA, memberB, regionMember],
    edges,
    measurements,
  );
  const byId = new Map(laid.map((node) => [node.id, node]));

  // Truth-projected region and empty frame must stay untouched.
  assert.deepEqual(nodeRect(byId.get('frame-spec-region')!), { x: 1460, y: 40, width: 540, height: 380 });
  assert.deepEqual(nodeRect(byId.get('frame-empty')!), { x: 2400, y: 80, width: 320, height: 220 });

  // Inner free frame wraps measured memberA & memberB cleanly.
  const innerRect = nodeRect(byId.get('frame-inner')!);
  const aPos = byId.get('fm-a')!.position;
  const bPos = byId.get('fm-b')!.position;
  assert.ok(innerRect.width >= 280 && innerRect.height >= 180);
  assert.ok(innerRect.x <= Math.min(aPos.x, bPos.x) - 24);
  assert.ok(innerRect.y <= Math.min(aPos.y, bPos.y) - 56);
  assert.ok(innerRect.x + innerRect.width >= Math.max(aPos.x + 408, bPos.x + 408) + 24);
  assert.ok(innerRect.y + innerRect.height >= Math.max(aPos.y + 390, bPos.y + 420) + 24);

  // Outer free frame wraps the refitted inner free frame cleanly.
  const outerRect = nodeRect(byId.get('frame-outer')!);
  assert.ok(outerRect.x <= innerRect.x - 24);
  assert.ok(outerRect.y <= innerRect.y - 56);
  assert.ok(outerRect.x + outerRect.width >= innerRect.x + innerRect.width + 24);
  assert.ok(outerRect.y + outerRect.height >= innerRect.y + innerRect.height + 24);
});

test('autoLayoutGraph refits free frames and avoids fixed content in a single undoable history step', () => {
  const [sample] = corpusGraph('three-node').nodes;
  const root = {
    ...sample,
    id: 'u-root',
    position: { x: 80, y: 120 },
    width: undefined,
    height: undefined,
    data: { ...sample.data, kind: 'thought' as const, question: '根问题', response: '根答复' },
  };
  const branch = {
    ...sample,
    id: 'u-branch',
    position: { x: 140, y: 160 },
    width: undefined,
    height: undefined,
    data: { ...sample.data, kind: 'thought' as const, question: '分支追问', response: '分支答复' },
  };
  const fixedRef = {
    ...sample,
    id: 'u-ref',
    position: { x: 504, y: 0 },
    width: 408,
    height: 360,
    data: { ...sample.data, kind: 'file' as const, question: 'fixed-source.pdf' },
  };
  const freeFrame = {
    ...sample,
    id: 'u-frame',
    position: { x: 40, y: 40 },
    width: 560,
    height: 380,
    data: { ...sample.data, kind: 'frame' as const, frameCarry: true, question: '自由探索区' },
  };

  rememberCanvasCardSize(root.data, { width: 408, height: 340 });
  rememberCanvasCardSize(branch.data, { width: 408, height: 340 });
  rememberCanvasCardSize(fixedRef.data, { width: 408, height: 360 });

  const edges: WorkbenchEdge[] = [{ id: 'e-ub', source: 'u-root', target: 'u-branch', data: {} }];
  const initialNodes = [freeFrame, root, branch, fixedRef];

  resetWorkbenchStore({
    ready: true,
    source: 'project',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectId: 'proj-layout-undo',
    nodes: initialNodes,
    edges,
    history: emptyHistory(),
  });

  try {
    useWorkbench.getState().autoLayoutGraph();
    const after = useWorkbench.getState();
    assert.equal(after.history.undoStack.length, 1, 'autoLayoutGraph must record exactly one undo step');

    const laidRoot = after.nodes.find((n) => n.id === 'u-root')!;
    const laidBranch = after.nodes.find((n) => n.id === 'u-branch')!;
    const laidRef = after.nodes.find((n) => n.id === 'u-ref')!;
    const laidFrame = after.nodes.find((n) => n.id === 'u-frame')!;

    assert.deepEqual(laidRef.position, { x: 504, y: 0 }, 'fixed ref must stay anchored');
    assert.equal(
      overlaps(
        { x: laidBranch.position.x, y: laidBranch.position.y, width: 408, height: 340 },
        { x: laidRef.position.x, y: laidRef.position.y, width: 408, height: 360 },
      ),
      false,
      'branch must clear fixed ref using measured height',
    );
    assert.ok(
      laidFrame.position.x <= Math.min(laidRoot.position.x, laidBranch.position.x) - 24
      && laidFrame.position.x + (laidFrame.width ?? 0) >= Math.max(laidRoot.position.x, laidBranch.position.x) + 408 + 24
      && laidFrame.position.y + (laidFrame.height ?? 0) >= Math.max(laidRoot.position.y, laidBranch.position.y) + 340 + 24,
      'free frame must refit around both moved members',
    );

    // Single Cmd+Z restores exact pre-layout positions and frame dimensions.
    useWorkbench.getState().undo();
    const restored = useWorkbench.getState();
    assert.equal(restored.history.undoStack.length, 0);
    assert.deepEqual(
      restored.nodes.map((n) => ({ id: n.id, position: n.position, width: n.width, height: n.height })),
      initialNodes.map((n) => ({ id: n.id, position: n.position, width: n.width, height: n.height })),
      'single undo must restore exact pre-layout positions and frame dimensions',
    );
  } finally {
    resetWorkbenchStore();
  }
});

test('autoLayout resolves stacked content blockers, cross-depth material-anchored roots, and tall unmoved members spilling past frame borders', () => {
  const [sample] = corpusGraph('three-node').nodes;
  const root1 = {
    ...sample,
    id: 'r1',
    position: { x: 0, y: 0 },
    width: 408,
    height: undefined,
    data: { ...sample.data, kind: 'thought' as const, question: '主线 1', response: '较长回复' },
  };
  const child1 = {
    ...sample,
    id: 'c1',
    position: { x: 504, y: 0 },
    width: 408,
    height: 220,
    data: { ...sample.data, kind: 'thought' as const, question: '主线 1 子卡', response: '' },
  };
  const leftFile = {
    ...sample,
    id: 'f-left-anchor',
    position: { x: 0, y: 500 },
    width: 408,
    height: 240,
    data: { ...sample.data, kind: 'file' as const, question: 'anchor.pdf' },
  };
  const root2 = {
    ...sample,
    id: 'r2',
    position: { x: 504, y: 500 },
    width: 408,
    height: 220,
    data: { ...sample.data, kind: 'thought' as const, question: '锚定根 2', response: '' },
  };
  const blockerTop = {
    ...sample,
    id: 'f-block-1',
    position: { x: 504, y: 0 },
    width: 408,
    height: 240,
    data: { ...sample.data, kind: 'file' as const, question: 'block1.pdf' },
  };
  const blockerMid = {
    ...sample,
    id: 'f-block-2',
    position: { x: 504, y: 268 },
    width: 408,
    height: 240,
    data: { ...sample.data, kind: 'file' as const, question: 'block2.pdf' },
  };
  // Free frame wraps root1 (which stays at x=0, y=0) but its height (240) is too short for root1's measured 420px work-tier height.
  const tightFrame = {
    ...sample,
    id: 'frame-tight',
    position: { x: -20, y: -40 },
    width: 460,
    height: 240,
    data: { ...sample.data, kind: 'frame' as const, frameCarry: true, question: '紧贴区域' },
  };

  const measurements = new WeakMap<WorkbenchNode['data'], CardSize>([[root1.data, { width: 408, height: 420 }]]);
  const edges: WorkbenchEdge[] = [
    { id: 'e-r1-c1', source: 'r1', target: 'c1', data: {} },
    { id: 'e-f-r2', source: 'f-left-anchor', target: 'r2', data: { isCrossLink: true } },
  ];

  const laid = autoLayout([tightFrame, root1, child1, leftFile, root2, blockerTop, blockerMid], edges, measurements);
  const nonFrames = laid.filter((n) => n.data.kind !== 'frame');
  const rectOf = (n: WorkbenchNode) => {
    const m = measurements.get(n.data);
    return {
      x: n.position.x,
      y: n.position.y,
      width: m?.width ?? nodeRect(n).width,
      height: m?.height ?? nodeRect(n).height,
    };
  };

  for (let i = 0; i < nonFrames.length; i += 1) {
    for (let j = i + 1; j < nonFrames.length; j += 1) {
      assert.equal(
        overlaps(rectOf(nonFrames[i]), rectOf(nonFrames[j])),
        false,
        `${nonFrames[i].id} must not overlap ${nonFrames[j].id}`,
      );
    }
  }

  const outFrame = laid.find((n) => n.id === 'frame-tight')!;
  const outRoot1 = laid.find((n) => n.id === 'r1')!;
  assert.ok(
    outFrame.position.y + (outFrame.height ?? 0) >= outRoot1.position.y + 420 + 24,
    'frameCarry free frame must refit when an enclosed movable node spills past its border at measured height',
  );
});
