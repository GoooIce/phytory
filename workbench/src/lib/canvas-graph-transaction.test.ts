import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canWriteGraph,
  createProjectionRefreshAuthority,
  executeGraphTransaction,
  isCanvasGraphWritable,
  isRecordPresentationActive,
  type GraphTransactionStateSlice,
  type GraphWriteLockState,
} from './canvas-graph-transaction.ts';
import { emptyHistory } from './history.ts';
import { decodeGraph, type DecodedGraph, type WorkbenchGraph, type WorkbenchNode } from './model.ts';
import { resolveNodeActionCapabilities } from './node-action-policy.ts';
import { createWorkbenchStore } from '../store.ts';

function makeWritableState(overrides: Partial<GraphWriteLockState> = {}): GraphWriteLockState {
  const graph = decodeGraph({
    nodes: [
      { id: 'n-open', position: { x: 0, y: 0 }, data: { stepKind: 'thought', question: 'Open node', archived: false } },
      { id: 'n-arch', position: { x: 200, y: 0 }, data: { stepKind: 'thought', question: 'Archived node', archived: true } },
    ],
    edges: [],
  })!;
  return {
    ready: true,
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    source: 'project',
    projectId: 'proj-1',
    phytoryWorkspaceId: 'ws-1',
    bindingEpoch: 3,
    nodes: graph.nodes,
    ...overrides,
  };
}

test('canWriteGraph matrix covers all 3 intents across every lock flag, source, archive target, and expectation', () => {
  const base = makeWritableState();

  // Writable baseline passes all 3 intents
  assert.equal(canWriteGraph(base, 'graph-edit', { requireReady: true, requireProject: true }).ok, true);
  assert.equal(canWriteGraph(base, 'projection-refresh', { requireProject: true }).ok, true);
  assert.equal(canWriteGraph(base, 'persist').ok, true);
  assert.equal(isCanvasGraphWritable(base), true);

  // readOnly: blocks graph-edit & persist, ALLOWS projection-refresh on project canvas (Q17=A / Q20=A)
  const readOnlyState = makeWritableState({ readOnly: true });
  assert.deepEqual(
    {
      edit: canWriteGraph(readOnlyState, 'graph-edit'),
      proj: canWriteGraph(readOnlyState, 'projection-refresh'),
      persist: canWriteGraph(readOnlyState, 'persist'),
    },
    {
      edit: { ok: false, reason: 'read-only', message: '当前画布处于只读状态' },
      proj: { ok: true },
      persist: { ok: false, reason: 'read-only', message: '当前画布处于只读状态' },
    },
  );

  // recordPresentation (and legacy presentation fallback): blocks graph-edit, ALLOWS projection-refresh & persist
  const recPresState = makeWritableState({ recordPresentation: true });
  assert.equal(isRecordPresentationActive(recPresState), true);
  assert.equal(canWriteGraph(recPresState, 'graph-edit').ok, false);
  assert.equal((canWriteGraph(recPresState, 'graph-edit') as { reason?: string }).reason, 'record-presentation');
  assert.equal(canWriteGraph(recPresState, 'projection-refresh').ok, true);
  assert.equal(canWriteGraph(recPresState, 'persist').ok, true);

  const legacyAliasState: GraphWriteLockState = { ...makeWritableState(), recordPresentation: undefined, presentation: true };
  assert.equal(isRecordPresentationActive(legacyAliasState), true);
  assert.equal((canWriteGraph(legacyAliasState, 'graph-edit') as { reason?: string }).reason, 'record-presentation');

  // Hard locks: switchingProject and projectRecovery reject ALL 3 intents
  for (const [label, patch, expectedReason] of [
    ['switchingProject', { switchingProject: true }, 'switching-project'],
    ['projectRecovery-missing', { projectRecovery: 'missing' as const }, 'project-recovery'],
    ['projectRecovery-unreadable', { projectRecovery: 'unreadable' as const }, 'project-recovery'],
  ] as const) {
    const locked = makeWritableState(patch);
    for (const intent of ['graph-edit', 'projection-refresh', 'persist'] as const) {
      const res = canWriteGraph(locked, intent);
      assert.equal(res.ok, false, `${label} must block ${intent}`);
      assert.equal(res.reason, expectedReason, `${label} ${intent} reason`);
    }
  }

  // !ready: blocks persist & graph-edit (when requireReady: true); allows pure in-memory graph-edit when requireReady is omitted
  const notReady = makeWritableState({ ready: false });
  assert.equal((canWriteGraph(notReady, 'persist') as { reason?: string }).reason, 'not-ready');
  assert.equal((canWriteGraph(notReady, 'graph-edit', { requireReady: true }) as { reason?: string }).reason, 'not-ready');
  assert.equal(canWriteGraph(notReady, 'graph-edit').ok, true);

  // Unbindable sources (corpus / share) block projection-refresh and requireProject graph-edit
  for (const source of ['corpus', 'share'] as const) {
    const unbindable = makeWritableState({ source });
    assert.equal((canWriteGraph(unbindable, 'projection-refresh') as { reason?: string }).reason, 'unbindable-source');
    assert.equal((canWriteGraph(unbindable, 'graph-edit', { requireProject: true }) as { reason?: string }).reason, 'unbindable-source');
  }

  // Target node archive protection
  assert.equal((canWriteGraph(base, 'graph-edit', { targetNodeIds: ['n-arch'] }) as { reason?: string }).reason, 'archived-node');
  assert.equal((canWriteGraph(base, 'graph-edit', { targetArchived: true }) as { reason?: string }).reason, 'archived-node');
  assert.equal(canWriteGraph(base, 'graph-edit', { targetNodeIds: ['n-open'] }).ok, true);

  // Expectation checks: projectId, workspaceId, bindingEpoch
  assert.equal((canWriteGraph(base, 'graph-edit', { expect: { projectId: 'proj-other' } }) as { reason?: string }).reason, 'project-mismatch');
  assert.equal((canWriteGraph(base, 'graph-edit', { expect: { workspaceId: 'ws-other' } }) as { reason?: string }).reason, 'workspace-mismatch');
  assert.equal((canWriteGraph(base, 'graph-edit', { expect: { bindingEpoch: 99 } }) as { reason?: string }).reason, 'epoch-mismatch');
  assert.equal((canWriteGraph(base, 'projection-refresh', { expect: { bindingEpoch: 2 } }) as { reason?: string }).reason, 'epoch-mismatch');
  assert.equal(canWriteGraph(base, 'projection-refresh', { expect: { projectId: 'proj-1', workspaceId: 'ws-1', bindingEpoch: 3 } }).ok, true);

  // ungroupedReadOnly: blocks graph-edit & persist with 'ungrouped-canvas', allows allowUngrouped & projection-refresh (#296)
  const ungroupedState = makeWritableState({ phytoryWorkspaceId: null, ungroupedReadOnly: true });
  assert.equal((canWriteGraph(ungroupedState, 'graph-edit') as { reason?: string }).reason, 'ungrouped-canvas');
  assert.equal((canWriteGraph(ungroupedState, 'persist') as { reason?: string }).reason, 'ungrouped-canvas');
  assert.equal(canWriteGraph(ungroupedState, 'graph-edit', { allowUngrouped: true }).ok, true);
  assert.equal(canWriteGraph(ungroupedState, 'projection-refresh').ok, true);
});

test('node-action-policy derives editability flags from canWriteGraph without divergent lock checks', () => {
  const base = makeWritableState();
  const openNode = base.nodes![0];
  const archNode = base.nodes![1];

  const writablePolicy = resolveNodeActionCapabilities(openNode, {
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
  });
  assert.equal(writablePolicy.canMutateNode, true);
  assert.equal(writablePolicy.canDelete, true);
  assert.equal(writablePolicy.canToggleArchive, true);

  const archPolicy = resolveNodeActionCapabilities(archNode, {
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
  });
  assert.equal(archPolicy.canMutateNode, false);
  assert.equal(archPolicy.canToggleArchive, true);
  assert.equal(archPolicy.canDelete, true);

  for (const lock of [
    { readOnly: true },
    { recordPresentation: true },
    { switchingProject: true },
    { projectRecovery: 'unreadable' as const },
  ]) {
    const lockedPolicy = resolveNodeActionCapabilities(openNode, { readOnly: false, ...lock });
    assert.equal(lockedPolicy.canMutateNode, false);
    assert.equal(lockedPolicy.canDelete, false);
    assert.equal(lockedPolicy.canToggleArchive, false);
  }
});

test('executeGraphTransaction enforces projection authority, archived-node protection, ADR-0013 truth title invariant, and history/revision/dirty tracking', () => {
  const authority = createProjectionRefreshAuthority();
  const graph = decodeGraph({
    nodes: [
      { id: 'n-1', position: { x: 0, y: 0 }, data: { stepKind: 'thought', question: 'Q1', archived: false } },
      { id: 'n-arch', position: { x: 100, y: 0 }, data: { stepKind: 'thought', question: 'Archived', archived: true } },
      {
        id: 'work-item:WI-1',
        position: { x: 200, y: 0 },
        data: {
          stepKind: 'thought',
          question: 'Work item title',
          archived: false,
        },
      },
    ],
    edges: [],
  })!;
  graph.nodes[2].data.workItemProjection = {
    item: {
      schemaVersion: 1,
      id: 'WI-1',
      slug: 'wi-1',
      kind: 'slice',
      domain: 'execution',
      state: 'open',
      title: 'Truth Title',
      body: '',
      relativePath: '.phytory/work/WI-1.md',
      etag: 'e1',
      mtimeMs: 1,
      parentSlug: null,
      parentId: null,
      blockedBy: [],
      claimedBy: null,
      claimedAt: null,
      extensions: {},
    },
    blockers: [],
    isBlocked: false,
    isFrontier: false,
    isAttention: false,
    activeLease: null,
    isRecoverable: false,
    linkedArtifacts: [],
  };

  let state: GraphTransactionStateSlice = {
    ready: true,
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    source: 'project',
    projectId: 'proj-tx',
    phytoryWorkspaceId: 'ws-tx',
    bindingEpoch: 4,
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    revision: 0,
    dirty: false,
    selectedId: null,
    selectedIds: [],
    selectedEdgeId: null,
    fitRequest: 0,
    menu: null,
    sourceReader: null,
    sourceReaderMemory: {},
    relocateSourceNodeId: null,
    focusRequest: null,
    phytorySnapshot: null,
    hiddenWorkItemIds: [],
    promotionPrompt: null,
    deleteBoundaryConfirm: null,
    workItemDeleteConfirm: null,
    workItemConflicts: {},
  };
  const applyPatch = (patch: Partial<GraphTransactionStateSlice>) => {
    state = { ...state, ...patch };
  };

  // 1. Unauthorized projection-refresh is rejected even with valid lock state
  const forged = executeGraphTransaction({
    intent: 'projection-refresh',
    expect: { projectionToken: Symbol('forged') },
    recipe: () => ({ nodes: state.nodes }),
    getState: () => state,
    applyPatch,
    projectionAuthority: authority,
    computeLineageEdges: () => [],
  });
  assert.equal(forged.ok, false);
  assert.equal(forged.reason, 'unauthorized-projection-caller');

  // 2. Authorized projection-refresh succeeds during recordPresentation without bumping revision/dirty
  state = { ...state, recordPresentation: true };
  const authorizedProj = executeGraphTransaction({
    intent: 'projection-refresh',
    expect: { projectionToken: authority.token, projectId: 'proj-tx', bindingEpoch: 4 },
    recipe: (s) => ({
      nodes: s.nodes.map((n) => (n.id === 'work-item:WI-1' ? { ...n, data: { ...n.data, question: 'Updated Truth' } } : n)),
    }),
    getState: () => state,
    applyPatch,
    projectionAuthority: authority,
    computeLineageEdges: () => [],
  });
  assert.equal(authorizedProj.ok, true);
  assert.equal(authorizedProj.changed, true);
  assert.equal(state.revision, 0);
  assert.equal(state.dirty, false);
  assert.equal(state.nodes[2].data.question, 'Updated Truth');

  // Restore editable mode
  state = { ...state, recordPresentation: false };

  // 3. Implicit mutation of an archived node is rejected unless allowArchivedMutation: true
  const implicitArchEdit = executeGraphTransaction({
    intent: 'graph-edit',
    expect: { projectId: 'proj-tx' },
    recipe: (s) => ({
      nodes: s.nodes.map((n) => (n.id === 'n-arch' ? { ...n, data: { ...n.data, question: 'Hacked' } } : n)),
    }),
    getState: () => state,
    applyPatch,
    projectionAuthority: authority,
    computeLineageEdges: () => [],
  });
  assert.equal(implicitArchEdit.ok, false);
  assert.equal(implicitArchEdit.reason, 'archived-node');
  assert.equal(state.nodes[1].data.question, 'Archived');

  // 4. Explicit unarchive with allowArchivedMutation succeeds and bumps history/revision/dirty
  const unarchive = executeGraphTransaction({
    intent: 'graph-edit',
    expect: { allowArchivedMutation: true, projectId: 'proj-tx', bindingEpoch: 4 },
    recipe: (s) => ({
      nodes: s.nodes.map((n) => (n.id === 'n-arch' ? { ...n, data: { ...n.data, archived: false } } : n)),
      recordHistory: true,
    }),
    getState: () => state,
    applyPatch,
    projectionAuthority: authority,
    computeLineageEdges: () => [],
  });
  assert.equal(unarchive.ok, true);
  assert.equal(state.nodes[1].data.archived, false);
  assert.equal(state.revision, 1);
  assert.equal(state.dirty, true);
  assert.equal(state.history.undoStack.length, 1);

  // 5. ADR-0013 invariant: truth-projected work-item nodes cannot receive a displayTitle override
  const truthTitleAttempt = executeGraphTransaction({
    intent: 'graph-edit',
    expect: { projectId: 'proj-tx' },
    recipe: (s) => ({
      nodes: s.nodes.map((n) => (
        n.id === 'work-item:WI-1'
          ? { ...n, data: { ...n.data, displayTitle: 'Should Be Stripped', titleLocked: true } }
          : n
      )),
    }),
    getState: () => state,
    applyPatch,
    projectionAuthority: authority,
    computeLineageEdges: () => [],
  });
  assert.equal(truthTitleAttempt.ok, true);
  assert.equal(state.nodes[2].data.displayTitle, undefined);
  assert.equal(Boolean(state.nodes[2].data.titleLocked), false);

  // 6. Stale bindingEpoch (e.g. post-await) aborts without mutating state
  const staleRes = executeGraphTransaction({
    intent: 'graph-edit',
    expect: { projectId: 'proj-tx', bindingEpoch: 3 },
    recipe: (s) => ({
      nodes: s.nodes.map((n) => (n.id === 'n-1' ? { ...n, data: { ...n.data, question: 'Stale' } } : n)),
    }),
    getState: () => state,
    applyPatch,
    projectionAuthority: authority,
    computeLineageEdges: () => [],
  });
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.reason, 'epoch-mismatch');
  assert.equal(state.nodes[0].data.question, 'Q1');
});

test('Q19=A: createWorkbenchStore isolates mutable runtime state and timers across concurrent instances and disposes cleanly', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

  function makeMemoryPersistence(initialProjectId: string) {
    const graphs = new Map<string, WorkbenchGraph>();
    const initialGraph = decodeGraph({
      nodes: [{ id: `${initialProjectId}-n1`, position: { x: 0, y: 0 }, data: { stepKind: 'thought', question: `Initial ${initialProjectId}` } }],
      edges: [],
    })!;
    graphs.set(initialProjectId, {
      ...initialGraph,
      source: 'project',
      projectId: initialProjectId,
      projectName: initialProjectId,
    });
    const saveCalls: string[] = [];

    return {
      graphs,
      saveCalls,
      adapter: {
        listPersistedProjects: async () => [...graphs.keys()].map((id) => ({ id, name: id, updatedAt: 1, archived: false })),
        setActiveProject: async () => {},
        clearActiveProject: async () => {},
        loadProjectById: async (id: string) => {
          const g = graphs.get(id);
          if (!g) return { graph: { nodes: [], edges: [], source: 'project' as const, projectId: id }, decoded: null, error: 'missing', recovery: 'missing' as const };
          const decoded = decodeGraph({ nodes: structuredClone(g.nodes), edges: structuredClone(g.edges) })!;
          return { graph: { ...g, nodes: decoded.nodes, edges: decoded.edges }, decoded, error: null };
        },
        saveWorkbenchGraph: async (graph: WorkbenchGraph) => {
          if (graph.projectId) {
            saveCalls.push(graph.projectId);
            graphs.set(graph.projectId, structuredClone(graph));
          }
        },
        updatePersistedProject: async (
          id: string,
          transform: (g: WorkbenchGraph, decoded: DecodedGraph) => WorkbenchGraph | null,
        ) => {
          const cur = graphs.get(id);
          if (!cur) return false;
          const cloned = structuredClone(cur);
          const decoded = decodeGraph({ nodes: cloned.nodes, edges: cloned.edges })!;
          const next = transform(cloned, decoded);
          if (!next) return false;
          graphs.set(id, structuredClone(next));
          return true;
        },
        createWorkbenchProject: async (name = 'untitled') => {
          const id = `created-${name}`;
          graphs.set(id, { nodes: [], edges: [], source: 'project', projectId: id, projectName: name });
          return id;
        },
        renameWorkbenchProject: async () => {},
        deleteWorkbenchProject: async (id: string) => { graphs.delete(id); },
        setWorkbenchProjectArchived: async () => {},
        updateWorkbenchProjectTitleMeta: async () => {},
      },
    };
  }

  const memA = makeMemoryPersistence('proj-A');
  const memB = makeMemoryPersistence('proj-B');

  const instA = createWorkbenchStore({
    persistence: memA.adapter,
    saveDelayMs: 50,
    coordinator: { hasHostBridge: () => false },
  });
  const instB = createWorkbenchStore({
    persistence: memB.adapter,
    saveDelayMs: 50,
    coordinator: { hasHostBridge: () => false },
  });

  try {
    const writesA: string[] = [];
    const writesB: string[] = [];
    const unsubA = instA.subscribeCanvasProjectWrites((pid) => writesA.push(pid));
    const unsubB = instB.subscribeCanvasProjectWrites((pid) => writesB.push(pid));

    // Seed both instances independently and start persistence
    const gA = (await memA.adapter.loadProjectById('proj-A'));
    const gB = (await memB.adapter.loadProjectById('proj-B'));
    assert.equal(gA.error, null);
    assert.equal(gB.error, null);

    instA.store.setState({
      ready: true,
      source: 'project',
      projectId: 'proj-A',
      projectName: 'proj-A',
      readOnly: false,
      nodes: gA.graph.nodes,
      edges: gA.graph.edges,
    });
    instB.store.setState({
      ready: true,
      source: 'project',
      projectId: 'proj-B',
      projectName: 'proj-B',
      readOnly: false,
      nodes: gB.graph.nodes,
      edges: gB.graph.edges,
    });

    instA.startPersistence();
    instB.startPersistence();

    // Mutate A only -> autosave timer and card sizes stay isolated to A
    const extraNode: WorkbenchNode = {
      id: 'proj-A-extra',
      position: { x: 100, y: 100 },
      data: gA.graph.nodes[0].data,
    };
    instA.rememberCardSize(extraNode.data, { width: 420, height: 240 });
    instA.store.getState().setRecordPresentation(true);
    assert.equal(instA.store.getState().recordPresentation, true);
    assert.equal(instB.store.getState().recordPresentation, false);
    instA.store.getState().setRecordPresentation(false);

    instA.store.getState().updateNodeData('proj-A-n1', { question: 'Mutated A' });
    assert.equal(instA.store.getState().nodes[0].data.question, 'Mutated A');
    assert.equal(instB.store.getState().nodes[0].data.question, 'Initial proj-B');

    // Advance mock timer to trigger autosave on A only
    t.mock.timers.tick(60);
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(memA.saveCalls, ['proj-A']);
    assert.deepEqual(memB.saveCalls, []);

    // Serialized updateCanvasProject listeners are isolated per instance
    await instA.updateCanvasProject('proj-A', (g) => ({ ...g }));
    assert.deepEqual(writesA, ['proj-A']);
    assert.deepEqual(writesB, []);

    // Dispose instance A -> A stops autosaving, while B continues working normally!
    unsubA();
    instA.dispose();
    instA.store.getState().updateNodeData('proj-A-n1', { question: 'After Dispose A' });
    instB.store.getState().updateNodeData('proj-B-n1', { question: 'Mutated B' });
    t.mock.timers.tick(60);
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(memA.saveCalls.length, 1, 'disposed instance A must not schedule further autosaves');
    assert.deepEqual(memB.saveCalls, ['proj-B'], 'instance B must remain unaffected by instance A dispose');
    unsubB();
  } finally {
    instA.dispose();
    instB.dispose();
  }
});
