import assert from 'node:assert/strict';
import test from 'node:test';
import type { PhytoryWorkspaceSnapshot, WorkItemRecord } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { connectionProblem } from './graph.ts';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';
import {
  mergeWorkItemProjection,
  phytoryRegionFrameId,
  workItemNodeId,
} from './phytory-projection.ts';
import {
  buildPromotionDraftFromNode,
  computeLineDiff,
  createProvenanceEdge,
  createWorkItemCanvasWritebackController,
  defaultCloseStateForWorkItem,
  evaluateWorkItemFrameDrop,
  planDependencyEdgeAdd,
  planDependencyEdgeRemove,
  planWorkItemDeleteBoundary,
  type WorkItemWritebackCoordinatorPort,
  type WorkItemWritebackStoreSlice,
} from './phytory-writeback.ts';
import {
  createProjectionRefreshAuthority,
  executeGraphTransaction,
} from './canvas-graph-transaction.ts';
import { emptyHistory } from './history.ts';
import { HostApiError } from './host-json-transport.ts';

function makeThoughtNode(id: string, x: number, y: number, question = '自由探索思考', response = '探索正文内容'): WorkbenchNode {
  return {
    id,
    position: { x, y },
    data: {
      kind: 'thought',
      question,
      response,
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
  const items: WorkItemRecord[] = [
    {
      id: 'eff-a',
      schemaVersion: 1,
      kind: 'effort',
      domain: 'planning',
      title: '地图 A',
      state: 'open',
      relativePath: '.phytory/work/efforts/map-a/map.md',
      slug: 'map-a',
      parentSlug: null,
      parentId: null,
      blockedBy: [],
      claimedBy: null,
      claimedAt: null,
      extensions: {},
      body: '',
      etag: 'etag-eff-a',
      mtimeMs: 1,
    },
    {
      id: 'eff-b',
      schemaVersion: 1,
      kind: 'effort',
      domain: 'planning',
      title: '地图 B',
      state: 'open',
      relativePath: '.phytory/work/efforts/map-b/map.md',
      slug: 'map-b',
      parentSlug: null,
      parentId: null,
      blockedBy: [],
      claimedBy: null,
      claimedAt: null,
      extensions: {},
      body: '',
      etag: 'etag-eff-b',
      mtimeMs: 2,
    },
    {
      id: 'spc-1',
      schemaVersion: 1,
      kind: 'spec',
      domain: 'execution',
      title: '规格 1',
      state: 'locked',
      relativePath: '.phytory/work/specs/spec-1/spec.md',
      slug: 'spec-1',
      parentSlug: null,
      parentId: null,
      blockedBy: [],
      claimedBy: null,
      claimedAt: null,
      extensions: {},
      body: '',
      etag: 'etag-spc-1',
      mtimeMs: 3,
    },
    {
      id: 'dec-1',
      schemaVersion: 1,
      kind: 'decision',
      domain: 'planning',
      title: '决策 1',
      state: 'open',
      relativePath: '.phytory/work/efforts/map-a/issues/01-d1.md',
      slug: '01-d1',
      parentSlug: 'map-a',
      parentId: 'eff-a',
      blockedBy: [],
      claimedBy: null,
      claimedAt: null,
      extensions: {},
      body: '决策 1 正文',
      etag: 'etag-dec-1',
      mtimeMs: 4,
    },
    {
      id: 'dec-2',
      schemaVersion: 1,
      kind: 'decision',
      domain: 'planning',
      title: '决策 2',
      state: 'open',
      relativePath: '.phytory/work/efforts/map-a/issues/02-d2.md',
      slug: '02-d2',
      parentSlug: 'map-a',
      parentId: 'eff-a',
      blockedBy: ['dec-1'],
      claimedBy: null,
      claimedAt: null,
      extensions: {},
      body: '决策 2 正文',
      etag: 'etag-dec-2',
      mtimeMs: 5,
    },
    {
      id: 'tri-1',
      schemaVersion: 1,
      kind: 'triage',
      domain: 'triage',
      title: '接诊 1',
      state: 'needs-triage',
      relativePath: '.phytory/work/triage/01-t1.md',
      slug: '01-t1',
      parentSlug: null,
      parentId: null,
      blockedBy: [],
      claimedBy: null,
      claimedAt: null,
      extensions: {},
      body: '线索正文',
      etag: 'etag-tri-1',
      mtimeMs: 6,
    },
  ];
  return {
    schemaVersion: 1,
    workspaceId: 'ws-test',
    workspacePath: '/tmp/ws-test',
    initialized: true,
    isGitRepo: true,
    gitHead: 'abc',
    hasGlossary: true,
    hasAdrDir: true,
    revision: 1,
    workItems: items,
    dependencyEdges: [{ id: 'dep:dec-1->dec-2', from: 'dec-1', to: 'dec-2' }],
    blockedMap: { 'dec-2': ['dec-1'] },
    frontierIds: ['dec-1'],
    attentionIds: [],
    wikiPages: [],
    artifacts: [],
    outOfScope: [],
    parseErrors: [
      {
        relativePath: '.phytory/work/triage/99-broken.md',
        fileName: '99-broken.md',
        line: 3,
        message: 'YAML 引号未闭合',
        rawPreview: '---\nid: bad\ntitle: "oops\n---',
      },
    ],
    activeLeases: {},
    recoverableIds: [],
  };
}

test('dependency edge writeback plans valid additions, rejects cycles and cross-layer or parse-error wires, and removes cleanly', () => {
  const thought = makeThoughtNode('t-1', 20, 20);
  const snapshot = makeSnapshot();
  const merged = mergeWorkItemProjection([thought], [], snapshot);

  // Cycle: dec-1 -> dec-2 already exists; dec-2 -> dec-1 must be rejected
  const cyclePlan = planDependencyEdgeAdd(merged.nodes, merged.edges, workItemNodeId('dec-2'), workItemNodeId('dec-1'));
  assert.equal(cyclePlan.ok, false);
  if (!cyclePlan.ok) assert.match(cyclePlan.reason, /循环/);

  // Cross-layer: thought -> dec-1 must be rejected
  const crossPlan = planDependencyEdgeAdd(merged.nodes, merged.edges, 't-1', workItemNodeId('dec-1'));
  assert.equal(crossPlan.ok, false);
  if (!crossPlan.ok) {
    assert.match(crossPlan.reason, /转为工作项/);
    assert.doesNotMatch(crossPlan.reason, /显式升格/);
  }

  // Parse-error card is strictly read-only
  const errNode = merged.nodes.find(n => n.data.workItemParseError)!;
  const errProblem = connectionProblem({ source: errNode.id, target: workItemNodeId('dec-1') }, merged.nodes, merged.edges);
  assert.ok(errProblem && /只读|解析异常/.test(errProblem));

  // Valid addition: tri-1 -> dec-1
  const validPlan = planDependencyEdgeAdd(merged.nodes, merged.edges, workItemNodeId('tri-1'), workItemNodeId('dec-1'));
  assert.equal(validPlan.ok, true);
  if (validPlan.ok) {
    assert.equal(validPlan.targetWorkItemId, 'dec-1');
    assert.deepEqual(validPlan.nextBlockedBy, ['tri-1']);
    assert.equal(validPlan.expectedEtag, 'etag-dec-1');
  }

  // Removal of dec-1 -> dec-2
  const depEdge = merged.edges.find(e => e.data.edgeRole === 'dependency')!;
  const removePlan = planDependencyEdgeRemove(merged.nodes, depEdge);
  assert.equal(removePlan.ok, true);
  if (removePlan.ok) {
    assert.equal(removePlan.targetWorkItemId, 'dec-2');
    assert.deepEqual(removePlan.nextBlockedBy, []);
    assert.equal(removePlan.expectedEtag, 'etag-dec-2');
  }
});

test('frame drag-in/out legality allows compatible reparent & detach, preserves same-frame noop, and rejects cross-type drops', () => {
  const thought = makeThoughtNode('t-1', 20, 20);
  const snapshot = makeSnapshot();
  const merged = mergeWorkItemProjection([thought], [], snapshot);

  const effAFrame = merged.nodes.find(n => n.id === phytoryRegionFrameId('effort', 'map-a'))!;
  const effBFrame = merged.nodes.find(n => n.id === phytoryRegionFrameId('effort', 'map-b'))!;
  const spec1Frame = merged.nodes.find(n => n.id === phytoryRegionFrameId('spec', 'spec-1'))!;
  const dec1 = merged.nodes.find(n => n.id === workItemNodeId('dec-1'))!;

  // 1. Reposition inside same parent frame -> noop (must not write .phytory/)
  const movedInsideSame: WorkbenchNode = {
    ...dec1,
    position: { x: effAFrame.position.x + 60, y: effAFrame.position.y + 150 },
  };
  assert.deepEqual(evaluateWorkItemFrameDrop(movedInsideSame, merged.nodes), { action: 'noop' });

  // 2. Legal reparent: decision dropped inside another effort frame (map-b)
  const movedToEffB: WorkbenchNode = {
    ...dec1,
    position: { x: effBFrame.position.x + 60, y: effBFrame.position.y + 150 },
  };
  const reparentResult = evaluateWorkItemFrameDrop(movedToEffB, merged.nodes);
  assert.equal(reparentResult.action, 'reparent');
  if (reparentResult.action === 'reparent') {
    assert.equal(reparentResult.workItemId, 'dec-1');
    assert.equal(reparentResult.parentSlug, 'map-b');
    assert.equal(reparentResult.parentId, 'eff-b');
  }

  // 3. Legal detach: decision dragged out to open canvas
  const movedOutside: WorkbenchNode = {
    ...dec1,
    position: { x: -800, y: -800 },
  };
  const detachResult = evaluateWorkItemFrameDrop(movedOutside, merged.nodes);
  assert.equal(detachResult.action, 'detach');

  // 4. Illegal cross-type drop: decision dropped inside spec frame -> reject
  const movedToSpec: WorkbenchNode = {
    ...dec1,
    position: { x: spec1Frame.position.x + 60, y: spec1Frame.position.y + 150 },
  };
  const crossReject = evaluateWorkItemFrameDrop(movedToSpec, merged.nodes);
  assert.equal(crossReject.action, 'reject');
  if (crossReject.action === 'reject') {
    assert.match(crossReject.reason, /转为工作项|立案/);
    assert.doesNotMatch(crossReject.reason, /显式升格/);
  }

  // 5. Illegal thought node drop into work-item region frame -> reject
  const thoughtInEff: WorkbenchNode = {
    ...thought,
    position: { x: effAFrame.position.x + 60, y: effAFrame.position.y + 150 },
  };
  const thoughtReject = evaluateWorkItemFrameDrop(thoughtInEff, merged.nodes);
  assert.equal(thoughtReject.action, 'reject');
  if (thoughtReject.action === 'reject') {
    assert.match(thoughtReject.reason, /转为工作项/);
    assert.doesNotMatch(thoughtReject.reason, /显式升格/);
  }
});

test('3-tier work-item delete boundary collects affected dependency edges and domain close states, and hiddenWorkItemIds hides view without mutating disk', () => {
  const snapshot = makeSnapshot();
  const merged = mergeWorkItemProjection([], [], snapshot);

  assert.equal(defaultCloseStateForWorkItem('decision'), 'out_of_scope');
  assert.equal(defaultCloseStateForWorkItem('triage'), 'wontfix');
  assert.equal(defaultCloseStateForWorkItem('slice'), 'cancelled');
  assert.equal(defaultCloseStateForWorkItem('spec'), 'superseded');

  const plan = planWorkItemDeleteBoundary({
    nodes: merged.nodes,
    targetIds: [workItemNodeId('dec-1')],
    snapshot,
  });
  assert.ok(plan);
  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0].workItemId, 'dec-1');
  assert.equal(plan.items[0].closeState, 'out_of_scope');
  assert.equal(plan.affectedDependencies.length, 1);
  assert.equal(plan.affectedDependencies[0].fromId, 'dec-1');
  assert.equal(plan.affectedDependencies[0].toId, 'dec-2');
  assert.equal(plan.affectedDependencies[0].direction, 'downstream');

  // Hidden view filtering in mergeWorkItemProjection hides dec-1 without altering dec-2
  const hiddenMerged = mergeWorkItemProjection([], [], snapshot, {
    hiddenWorkItemIds: new Set(['dec-1']),
  });
  assert.equal(hiddenMerged.nodes.some(n => n.id === workItemNodeId('dec-1')), false);
  assert.equal(hiddenMerged.nodes.some(n => n.id === workItemNodeId('dec-2')), true);

  // Detached decision (parentSlug=null, parentId=null) still projects cleanly onto canvas
  const detachedSnap: PhytoryWorkspaceSnapshot = {
    ...snapshot,
    workItems: snapshot.workItems.map(item => (
      item.id === 'dec-2' ? { ...item, parentSlug: null, parentId: null } : item
    )),
  };
  const detachedMerged = mergeWorkItemProjection(merged.nodes, merged.edges, detachedSnap);
  assert.equal(detachedMerged.nodes.some(n => n.id === workItemNodeId('dec-2')), true);
});

test('explicit promotion builds non-destructive draft and provenance edge, and line diff highlights disk vs local edits', () => {
  const thought = makeThoughtNode('t-src', 100, 100, '如何设计缓存失效窗口？', '建议按数据哈希与过期阈值双条件失效。');
  const draft = buildPromotionDraftFromNode(thought);
  assert.equal(draft.title, '如何设计缓存失效窗口？');
  assert.match(draft.body, /数据哈希/);

  const provEdge: WorkbenchEdge = createProvenanceEdge('t-src', workItemNodeId('tri-1'));
  assert.equal(provEdge.data.edgeRole, 'provenance');
  assert.equal(provEdge.data.isCrossLink, true);
  assert.equal(provEdge.source, 't-src');
  assert.equal(provEdge.target, workItemNodeId('tri-1'));

  const diff = computeLineDiff('第一行\n旧磁盘行\n结尾行', '第一行\n画布本地行\n结尾行');
  assert.deepEqual(diff, [
    { kind: 'same', text: '第一行' },
    { kind: 'removed', text: '旧磁盘行' },
    { kind: 'added', text: '画布本地行' },
    { kind: 'same', text: '结尾行' },
  ]);
});

test('createWorkItemCanvasWritebackController runs standalone over transactGraph + coordinator without global useWorkbench', async () => {
  const snapshot = makeSnapshot();
  const initialMerged = mergeWorkItemProjection([makeThoughtNode('t-idea', 40, 40, '探索假设', '验证细节')], [], snapshot);
  const projectionAuthority = createProjectionRefreshAuthority();
  const notifications: Array<{ kind: string; text: string }> = [];
  const focused: string[] = [];
  const persistedHidden: Array<{ projectId: string | null; ids: string[] }> = [];
  const adoptedSnapshots: PhytoryWorkspaceSnapshot[] = [];
  const clearedConflicts: string[] = [];
  const updateCalls: Array<{ wsId: string; id: string; patch: unknown }> = [];

  let state!: WorkItemWritebackStoreSlice;
  state = {
    ready: true,
    source: 'project',
    projectId: 'proj-standalone',
    readOnly: false,
    projectRecovery: null,
    switchingProject: false,
    recordPresentation: false,
    phytoryWorkspaceId: 'ws-standalone',
    bindingEpoch: 1,
    phytorySnapshot: snapshot,
    hiddenWorkItemIds: [],
    workItemConflicts: {},
    nodes: initialMerged.nodes,
    edges: initialMerged.edges,
    selectedIds: [],
    selectedId: null,
    selectedEdgeId: null,
    history: emptyHistory(),
    dirty: false,
    revision: 0,
    fitRequest: 0,
    menu: null,
    sourceReader: null,
    sourceReaderMemory: {},
    relocateSourceNodeId: null,
    deleteBoundaryConfirm: null,
    focusRequest: null,
    focusHandledNonce: 0,
    workItemDeleteConfirm: null,
    promotionPrompt: null,
    triageCreatePromptOpen: false,
    notify: (kind, text) => notifications.push({ kind, text }),
    focusNode: (id) => focused.push(id),
    openWorkspaceInitPrompt: () => {},
    transactGraph: (intent, expect, recipe) => executeGraphTransaction({
      intent,
      expect,
      recipe,
      getState: () => state,
      applyPatch: (patch) => { state = { ...state, ...patch }; },
      projectionAuthority,
      computeLineageEdges: () => [],
    }),
  };

  let nextUpdateShouldConflict = false;
  const coordinator: WorkItemWritebackCoordinatorPort = {
    runWorkItemWrite: async (opts) => {
      try {
        const value = await opts.execute({
          attempt: 1,
          projectId: state.projectId,
          workspaceId: opts.workspaceId,
          bindingEpoch: state.bindingEpoch,
          freshSnapshot: null,
        });
        if (value && typeof value === 'object' && 'snapshot' in value && value.snapshot) {
          adoptedSnapshots.push(value.snapshot as PhytoryWorkspaceSnapshot);
        }
        return { ok: true, value, retried: false };
      } catch (error) {
        if (error instanceof HostApiError && error.status === 409 && opts.conflictClass === 'content' && opts.describeContentConflict) {
          const desc = opts.describeContentConflict(error, snapshot.workItems.find(w => w.id === opts.workItemId));
          const conflictId = desc.workItemId ?? opts.workItemId ?? 'dec-1';
          state = {
            ...state,
            workItemConflicts: {
              ...state.workItemConflicts,
              [desc.conflictKey]: {
                workItemId: conflictId,
                relativePath: '.phytory/work/efforts/map-a/issues/01-d1.md',
                origin: desc.origin,
                localTitle: desc.localTitle ?? '',
                localBody: desc.localBody ?? '',
                diskEtag: 'etag-disk-2',
                diskTitle: '磁盘新版标题',
                diskBody: '磁盘新版正文',
                diskState: 'open',
                diskClaimedBy: null,
                diskContent: '磁盘新版正文',
                detectedAt: '2026-12-15T00:00:00Z',
              },
            },
          };
          return { ok: false, conflict: true, error: 'etag conflict' };
        }
        return { ok: false, conflict: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    clearContentConflict: (key) => {
      clearedConflicts.push(key);
      const next = { ...state.workItemConflicts };
      delete next[key];
      state = { ...state, workItemConflicts: next };
    },
    adoptWorkItemSnapshot: (_wsId, snap) => {
      if (snap) {
        adoptedSnapshots.push(snap);
        const merged = mergeWorkItemProjection(state.nodes, state.edges, snap, {
          hiddenWorkItemIds: new Set(state.hiddenWorkItemIds),
        });
        state = { ...state, phytorySnapshot: snap, nodes: merged.nodes, edges: merged.edges };
        return { ok: true, changed: true };
      }
      return { ok: true, changed: false };
    },
    getContentConflictRetryHandler: () => undefined,
    isBindingCurrent: (projectId, workspaceId, epoch) =>
      state.projectId === projectId && state.phytoryWorkspaceId === workspaceId && state.bindingEpoch === epoch,
  };

  const controller = createWorkItemCanvasWritebackController({
    getState: () => state,
    setState: (partial) => { state = { ...state, ...partial }; },
    getCoordinator: () => coordinator,
    removeNodes: (prev, targets) => ({
      nodes: prev.nodes.filter(n => !targets.has(n.id)),
      edges: prev.edges.filter(e => !targets.has(e.source) && !targets.has(e.target)),
    }),
    nextFocusNonce: (s) => Math.max(s.focusRequest?.nonce ?? 0, s.focusHandledNonce) + 1,
    writeHiddenWorkItemIds: (projectId, ids) => persistedHidden.push({ projectId, ids }),
    client: {
      updatePhytoryWorkItem: async (wsId, id, patch) => {
        updateCalls.push({ wsId, id, patch });
        if (nextUpdateShouldConflict) {
          nextUpdateShouldConflict = false;
          throw new HostApiError(409, 'ETAG_CONFLICT', 'ETAG_CONFLICT');
        }
        return { item: snapshot.workItems[0], snapshot };
      },
      fetchPhytorySnapshot: async () => snapshot,
      createPhytoryWorkItem: async (_wsId, payload) => {
        const created: WorkItemRecord = {
          id: 'tri-99',
          schemaVersion: 1,
          kind: payload.kind,
          domain: 'triage',
          title: payload.title,
          state: 'needs-triage',
          relativePath: '.phytory/work/triage/tri-99.md',
          slug: 'tri-99',
          parentSlug: null,
          parentId: null,
          blockedBy: [],
          claimedBy: null,
          claimedAt: null,
          extensions: {},
          body: payload.body ?? '',
          etag: 'etag-tri-99',
          mtimeMs: 99,
        };
        return { item: created, snapshot: { ...snapshot, workItems: [...snapshot.workItems, created] } };
      },
      createPhytoryContextPointer: async (_wsId, payload) => ({
        artifact: {
          id: 'art-pointer-1',
          packId: null,
          workItemIds: [],
          relativePath: '.phytory/context/pointer-1.md',
          title: payload.title,
          category: 'packs',
          mtimeMs: 100,
        },
        snapshot,
      }),
    },
  });

  // 1. Hide & restore hidden work items in view
  controller.hideWorkItemsInView(['dec-1']);
  assert.deepEqual(state.hiddenWorkItemIds, ['dec-1']);
  assert.equal(state.nodes.some(n => n.id === workItemNodeId('dec-1')), false);
  assert.deepEqual(persistedHidden.at(-1), { projectId: 'proj-standalone', ids: ['dec-1'] });
  controller.restoreHiddenWorkItems();
  assert.deepEqual(state.hiddenWorkItemIds, []);
  assert.equal(state.nodes.some(n => n.id === workItemNodeId('dec-1')), true);

  // 2. Content conflict -> overwrite-local resolution uses fresh diskEtag
  nextUpdateShouldConflict = true;
  const conflictRes = await controller.updateWorkItemTruth('dec-1', { expectedEtag: 'etag-old', title: '画布新标题', body: '画布新正文' });
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.conflict, true);
  assert.ok(state.workItemConflicts['dec-1']);
  const overwriteOk = await controller.resolveWorkItemConflict('dec-1', 'overwrite-local');
  assert.equal(overwriteOk, true);
  assert.equal((updateCalls.at(-1)?.patch as { expectedEtag?: string }).expectedEtag, 'etag-disk-2');

  // 3. Adopt-disk conflict resolution clears conflict and refreshes snapshot
  nextUpdateShouldConflict = true;
  await controller.updateWorkItemTruth('dec-1', { expectedEtag: 'etag-old', title: '冲突2' });
  const adoptOk = await controller.resolveWorkItemConflict('dec-1', 'adopt-disk');
  assert.equal(adoptOk, true);
  assert.equal(clearedConflicts.includes('dec-1'), true);
  assert.equal(state.workItemConflicts['dec-1'], undefined);

  // 4. Illegal cross-type drag-drop reverts node position via transactGraph
  const decNodeId = workItemNodeId('dec-1');
  const specFrame = state.nodes.find(n => n.id === phytoryRegionFrameId('spec', 'spec-1'))!;
  const origPos = { ...state.nodes.find(n => n.id === decNodeId)!.position };
  state = {
    ...state,
    nodes: state.nodes.map(n => n.id === decNodeId ? { ...n, position: { x: specFrame.position.x + 60, y: specFrame.position.y + 120 } } : n),
  };
  await controller.handleNodeDragDrop(decNodeId, origPos);
  assert.deepEqual(state.nodes.find(n => n.id === decNodeId)!.position, origPos);

  // 5. Promote thought node to triage preserves original thought node and attaches provenance edge
  const promoted = await controller.promoteThoughtNode({
    sourceNodeId: 't-idea',
    targetKind: 'triage',
    title: '升格接诊单',
    body: '详细说明',
  });
  assert.equal(promoted.ok, true);
  assert.equal(promoted.targetNodeId, workItemNodeId('tri-99'));
  assert.ok(state.nodes.some(n => n.id === 't-idea'));
  assert.ok(state.edges.some(e => e.source === 't-idea' && e.target === workItemNodeId('tri-99') && e.data.edgeRole === 'provenance'));

  // 6. Spawn prefilled thought draft & focus on standalone store
  const spawnedId = controller.spawnPrefilledThoughtDraft({
    idPrefix: 'thought-test',
    sourceNodeId: 't-idea',
    question: '进一步验证',
    summary: '测试摘要',
    topic: 'test',
    edgeRole: 'thought',
    edgeIdPrefix: 'e-test',
  });
  assert.ok(spawnedId);
  assert.ok(state.nodes.some(n => n.id === spawnedId));
  assert.equal(focused.at(-1), spawnedId);
  assert.ok(notifications.length > 0);
});
