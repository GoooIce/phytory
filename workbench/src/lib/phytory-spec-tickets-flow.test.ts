import assert from 'node:assert/strict';
import test from 'node:test';
import type { PhytoryWorkspaceSnapshot, WorkItemRecord } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import {
  mergeWorkItemProjection,
  phytoryRegionFrameId,
  workItemNodeId,
  WORK_ITEM_VERTICAL_STEP,
} from './phytory-projection.ts';
import {
  buildDefaultVerticalSliceDrafts,
  buildDefaultWideRefactorSliceDrafts,
  buildSingleSliceImplementPrompt,
  buildSpecImplementAllPrompt,
  evaluateSliceQuizPreview,
} from './phytory-spec-tickets-flow.ts';

function makeWorkItem(overrides: Partial<WorkItemRecord> & Pick<WorkItemRecord, 'id' | 'kind' | 'title' | 'state' | 'slug' | 'relativePath'>): WorkItemRecord {
  return {
    schemaVersion: 1,
    domain: overrides.kind === 'effort' || overrides.kind === 'decision' ? 'planning' : overrides.kind === 'triage' ? 'triage' : 'execution',
    parentSlug: null,
    parentId: null,
    blockedBy: [],
    claimedBy: null,
    claimedAt: null,
    extensions: {},
    body: '',
    etag: 'etag-1',
    mtimeMs: 1,
    ...overrides,
  };
}

test('buildDefaultVerticalSliceDrafts and buildDefaultWideRefactorSliceDrafts produce valid Quiz previews and catch cycles', () => {
  const verticalDrafts = buildDefaultVerticalSliceDrafts('批次校准规格', '通过宿主路由验证');
  const verticalPreview = evaluateSliceQuizPreview(verticalDrafts, 'vertical');
  assert.equal(verticalPreview.ok, true);
  assert.ok(verticalPreview.orderedSlices.length >= 2);
  assert.equal(verticalPreview.orderedSlices[0].slicePattern, 'vertical');

  const wideDrafts = buildDefaultWideRefactorSliceDrafts('共享契约重构');
  const widePreview = evaluateSliceQuizPreview(wideDrafts, 'wide-refactor');
  assert.equal(widePreview.ok, true);
  assert.deepEqual(
    widePreview.orderedSlices.map((s) => s.slicePattern),
    ['expand', 'migrate', 'migrate', 'contract'],
  );
  assert.equal(widePreview.orderedSlices[0].layer, 0);
  assert.equal(widePreview.orderedSlices[1].layer, 1);
  assert.equal(widePreview.orderedSlices[2].layer, 1);
  assert.equal(widePreview.orderedSlices[3].layer, 2);

  // Introduce a cycle -> preview rejects immediately before disk write
  const cyclicDrafts = wideDrafts.map((d) =>
    d.draftKey === 'expand' ? { ...d, blockedByDraftKeys: ['contract'] } : d,
  );
  const cyclicPreview = evaluateSliceQuizPreview(cyclicDrafts, 'wide-refactor');
  assert.equal(cyclicPreview.ok, false);
  assert.equal(cyclicPreview.code, 'DEPENDENCY_CYCLE');
});

test('mergeWorkItemProjection projects spec slices left-to-right by topological layer, keeps effort handedOffSpecs chip, and adds non-blocking provenance edge', () => {
  const effort = makeWorkItem({
    id: 'eff-1',
    kind: 'effort',
    title: '批次校准探索',
    state: 'open',
    slug: 'batch-cal',
    relativePath: '.phytory/work/efforts/batch-cal/map.md',
    handedOffSpecs: [
      {
        specId: 'spc-1',
        specSlug: 'batch-cal-spec',
        title: '批次校准规格',
        relativePath: '.phytory/work/specs/batch-cal-spec/spec.md',
        state: 'locked',
        handedOffAt: '2026-11-30T00:00:00.000Z',
      },
    ],
  });

  const spec = makeWorkItem({
    id: 'spc-1',
    kind: 'spec',
    title: '批次校准规格',
    state: 'locked',
    slug: 'batch-cal-spec',
    relativePath: '.phytory/work/specs/batch-cal-spec/spec.md',
    sourceMode: 'map',
    sourceEffortId: 'eff-1',
    sourceEffortSlug: 'batch-cal',
    verificationSeam: '宿主路由 + 1440x900 CDP',
    verificationSeamConfirmed: true,
  });

  const s1 = makeWorkItem({
    id: 'slc-1',
    kind: 'slice',
    title: '扩展共享契约',
    state: 'open',
    slug: '01-expand',
    parentId: 'spc-1',
    parentSlug: 'batch-cal-spec',
    slicePattern: 'expand',
    blockedBy: [],
    relativePath: '.phytory/work/specs/batch-cal-spec/issues/01-expand.md',
  });
  const s2 = makeWorkItem({
    id: 'slc-2',
    kind: 'slice',
    title: '迁移宿主存储',
    state: 'open',
    slug: '02-migrate-host',
    parentId: 'spc-1',
    parentSlug: 'batch-cal-spec',
    slicePattern: 'migrate',
    blockedBy: ['slc-1'],
    relativePath: '.phytory/work/specs/batch-cal-spec/issues/02-migrate-host.md',
  });
  const s3 = makeWorkItem({
    id: 'slc-3',
    kind: 'slice',
    title: '迁移画布组件',
    state: 'open',
    slug: '03-migrate-ui',
    parentId: 'spc-1',
    parentSlug: 'batch-cal-spec',
    slicePattern: 'migrate',
    blockedBy: ['slc-1'],
    relativePath: '.phytory/work/specs/batch-cal-spec/issues/03-migrate-ui.md',
  });
  const s4 = makeWorkItem({
    id: 'slc-4',
    kind: 'slice',
    title: '收缩移除旧契约',
    state: 'open',
    slug: '04-contract',
    parentId: 'spc-1',
    parentSlug: 'batch-cal-spec',
    slicePattern: 'contract',
    blockedBy: ['slc-2', 'slc-3'],
    relativePath: '.phytory/work/specs/batch-cal-spec/issues/04-contract.md',
  });

  const snapshot: PhytoryWorkspaceSnapshot = {
    schemaVersion: 1,
    workspaceId: 'ws-1',
    workspacePath: '/tmp/ws-1',
    initialized: true,
    isGitRepo: false,
    gitHead: null,
    hasGlossary: false,
    hasAdrDir: false,
    revision: 1,
    workItems: [effort, spec, s1, s2, s3, s4],
    dependencyEdges: [
      { id: 'dep:slc-1->slc-2', from: 'slc-1', to: 'slc-2' },
      { id: 'dep:slc-1->slc-3', from: 'slc-1', to: 'slc-3' },
      { id: 'dep:slc-2->slc-4', from: 'slc-2', to: 'slc-4' },
      { id: 'dep:slc-3->slc-4', from: 'slc-3', to: 'slc-4' },
    ],
    blockedMap: {
      'slc-2': ['slc-1'],
      'slc-3': ['slc-1'],
      'slc-4': ['slc-2', 'slc-3'],
    },
    frontierIds: ['slc-1'],
    attentionIds: [],
    wikiPages: [],
    artifacts: [],
    outOfScope: [],
    parseErrors: [],
    activeLeases: {},
    recoverableIds: [],
  };

  const merged = mergeWorkItemProjection([], [], snapshot);

  // Effort frame retains handedOffSpecs chip
  const effortFrame = merged.nodes.find((n) => n.id === phytoryRegionFrameId('effort', 'batch-cal'));
  assert.ok(effortFrame?.data.phytoryRegion);
  assert.equal(effortFrame.data.phytoryRegion.handedOffSpecs?.length, 1);
  assert.equal(effortFrame.data.phytoryRegion.handedOffSpecs?.[0].specId, 'spc-1');

  // Spec frame carries provenance & seam metadata
  const specFrame = merged.nodes.find((n) => n.id === phytoryRegionFrameId('spec', 'batch-cal-spec'));
  assert.ok(specFrame?.data.phytoryRegion);
  assert.equal(specFrame.data.phytoryRegion.specState, 'locked');
  assert.equal(specFrame.data.phytoryRegion.verificationSeamConfirmed, true);
  assert.equal(specFrame.data.phytoryRegion.frontierCount, 1);

  // Non-blocking provenance reference edge from Effort frame -> Spec frame
  const provEdge = merged.edges.find(
    (e) => e.source === effortFrame.id && e.target === specFrame.id && e.data.edgeRole === 'provenance',
  );
  assert.ok(provEdge, 'Expected non-blocking provenance edge from Effort frame to Spec frame');

  // Left-to-right topological DAG X ordering: layer 0 < layer 1 < layer 2
  const n1 = merged.nodes.find((n) => n.id === workItemNodeId('slc-1'))!;
  const n2 = merged.nodes.find((n) => n.id === workItemNodeId('slc-2'))!;
  const n3 = merged.nodes.find((n) => n.id === workItemNodeId('slc-3'))!;
  const n4 = merged.nodes.find((n) => n.id === workItemNodeId('slc-4'))!;
  assert.ok(n1.position.x < n2.position.x, 'expand (col 0) must sit left of migrate (col 1)');
  assert.equal(n2.position.x, n3.position.x, 'parallel migrate slices must align in col 1');
  assert.ok(Math.abs(n3.position.y - n2.position.y) >= WORK_ITEM_VERTICAL_STEP, 'same-column slices must have >= 370px vertical spacing');
  assert.ok(n2.position.x < n4.position.x, 'migrate (col 1) must sit left of contract (col 2)');

  // Live blocked & frontier payloads
  assert.equal(n1.data.workItemProjection?.isFrontier, true);
  assert.equal(n1.data.workItemProjection?.isBlocked, false);
  assert.equal(n2.data.workItemProjection?.isBlocked, true);
  assert.equal(n4.data.workItemProjection?.blockers.length, 2);

  // Two-phase watcher reflow: if an intermediate Phase-1 snapshot placed s2/s3 in col 0 before blockedBy wired,
  // Phase-2 snapshot must reflow un-dragged slices cleanly into col 1 & col 2 while keeping manually dragged positions intact.
  const phase1Snap: PhytoryWorkspaceSnapshot = {
    ...snapshot,
    workItems: [effort, spec, s1, { ...s2, blockedBy: [] }, { ...s3, blockedBy: [] }, { ...s4, blockedBy: [] }],
    dependencyEdges: [],
    blockedMap: {},
    frontierIds: ['slc-1', 'slc-2', 'slc-3', 'slc-4'],
  };
  const afterPhase1 = mergeWorkItemProjection([], [], phase1Snap);
  const afterPhase2 = mergeWorkItemProjection(afterPhase1.nodes, afterPhase1.edges, snapshot);
  const p2n1 = afterPhase2.nodes.find((n) => n.id === workItemNodeId('slc-1'))!;
  const p2n2 = afterPhase2.nodes.find((n) => n.id === workItemNodeId('slc-2'))!;
  const p2n3 = afterPhase2.nodes.find((n) => n.id === workItemNodeId('slc-3'))!;
  const p2n4 = afterPhase2.nodes.find((n) => n.id === workItemNodeId('slc-4'))!;
  assert.ok(p2n1.position.x < p2n2.position.x);
  assert.equal(p2n2.position.x, p2n3.position.x);
  assert.ok(p2n2.position.x < p2n4.position.x);
});

test('implement & implement-spec prompt builders format clean Fresh session commands', () => {
  const singlePrompt = buildSingleSliceImplementPrompt(
    makeWorkItem({
      id: 'slc-1',
      kind: 'slice',
      title: '扩展共享契约',
      state: 'open',
      slug: '01-expand',
      parentSlug: 'batch-cal-spec',
      slicePattern: 'expand',
      relativePath: '.phytory/work/specs/batch-cal-spec/issues/01-expand.md',
    }),
    { title: '批次校准规格', verificationSeam: '宿主路由端到端验收' },
  );
  assert.match(singlePrompt, /^\/implement\s+slc-1/);
  assert.match(singlePrompt, /expand/);
  assert.match(singlePrompt, /宿主路由端到端验收/);

  const specPrompt = buildSpecImplementAllPrompt(
    { slug: 'batch-cal-spec', title: '批次校准规格', verificationSeam: '宿主路由端到端验收' },
    [{ id: 'slc-1', title: '扩展共享契约' }],
  );
  assert.match(specPrompt, /^\/implement-spec\s+batch-cal-spec/);
  assert.match(specPrompt, /slc-1/);
});
