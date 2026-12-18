import assert from 'node:assert/strict';
import test from 'node:test';
import type { PhytoryWorkspaceSnapshot, WorkItemRecord } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { HostApiError } from './host-json-transport.ts';
import { decodeGraph, type DecodedGraph, type WorkbenchGraph } from './model.ts';
import type { FlushPipelineHandlers, WorkspaceBindingCoordinatorDeps } from './workspace-binding-coordinator.ts';
import { createInMemoryMaterialsHost } from './materials/host.ts';
import { createInMemoryHostEnvironmentPort } from './host-environment-port.ts';
import { createWorkbenchStore } from '../store.ts';

function makeWorkItem(overrides: Partial<WorkItemRecord> = {}): WorkItemRecord {
  return {
    id: 'WI-1',
    slug: 'wi-1',
    kind: 'slice',
    domain: 'execution',
    state: 'open',
    title: 'Initial Slice',
    body: 'Initial body',
    relativePath: '.phytory/work/WI-1.md',
    etag: 'etag-1',
    mtimeMs: 1,
    parentSlug: null,
    parentId: null,
    blockedBy: [],
    claimedBy: null,
    extensions: {},
    ...overrides,
  } as WorkItemRecord;
}

function makeSnapshot(workspaceId: string, items: WorkItemRecord[] = [makeWorkItem()]): PhytoryWorkspaceSnapshot {
  return {
    schemaVersion: 1,
    workspaceId,
    workspacePath: `/tmp/${workspaceId}`,
    initialized: true,
    isGitRepo: true,
    gitHead: 'abc123',
    hasGlossary: false,
    hasAdrDir: false,
    revision: 1,
    workItems: items,
    dependencyEdges: [],
    blockedMap: {},
    frontierIds: [],
    attentionIds: [],
    wikiPages: [],
    artifacts: [],
    outOfScope: [],
    parseErrors: [],
    activeLeases: {},
    recoverableIds: [],
  };
}

function makeMemoryEnv(
  projects: Record<string, Pick<WorkbenchGraph, 'nodes' | 'edges'>>,
  bindings: Record<string, string | null>,
) {
  const saved = new Map<string, WorkbenchGraph>();
  for (const [id, graph] of Object.entries(projects)) {
    saved.set(id, structuredClone({ nodes: graph.nodes, edges: graph.edges, source: 'project', projectId: id, projectName: id }));
  }

  let fetchCalls: string[] = [];
  let sseSubscriptions: Array<{ workspaceId: string; closed: boolean; push: (s: PhytoryWorkspaceSnapshot) => void }> = [];
  let flushCalls: Array<{ kind: 'excerpt' | 'import' | 'probe'; projectId: string; workspaceId: string }> = [];

  const snapshots = new Map<string, PhytoryWorkspaceSnapshot>();
  let customFetch: ((workspaceId: string) => Promise<PhytoryWorkspaceSnapshot>) | null = null;
  let customFlushHandlers: Partial<FlushPipelineHandlers> = {};

  const persistence = {
    listPersistedProjects: async () => [...saved.keys()].map((id) => ({ id, name: id, updatedAt: 1, archived: false })),
    setActiveProject: async () => {},
    clearActiveProject: async () => {},
    loadProjectById: async (id: string) => {
      const g = saved.get(id);
      if (!g) return { graph: { nodes: [], edges: [], source: 'project' as const, projectId: id }, decoded: null, error: 'missing', recovery: 'missing' as const };
      const decoded = decodeGraph({ nodes: structuredClone(g.nodes), edges: structuredClone(g.edges) })!;
      return { graph: { ...g, nodes: decoded.nodes, edges: decoded.edges }, decoded, error: null };
    },
    saveWorkbenchGraph: async (graph: WorkbenchGraph) => {
      if (graph.projectId) {
        saved.set(graph.projectId, structuredClone(graph));
      }
    },
    updatePersistedProject: async (
      id: string,
      transform: (g: WorkbenchGraph, decoded: DecodedGraph) => WorkbenchGraph | null,
    ) => {
      const cur = saved.get(id);
      if (!cur) return false;
      const cloned = structuredClone(cur);
      const decoded = decodeGraph({ nodes: cloned.nodes, edges: cloned.edges })!;
      const next = transform(cloned, decoded);
      if (!next) return false;
      saved.set(id, structuredClone(next));
      return true;
    },
    createWorkbenchProject: async (name = 'untitled') => {
      saved.set(name, { nodes: [], edges: [], source: 'project', projectId: name, projectName: name });
      return name;
    },
    renameWorkbenchProject: async () => {},
    deleteWorkbenchProject: async (id: string) => { saved.delete(id); },
    setWorkbenchProjectArchived: async () => {},
    updateWorkbenchProjectTitleMeta: async () => {},
  };

  const coordinatorDeps: Partial<WorkspaceBindingCoordinatorDeps> = {
    hasHostBridge: () => true,
    resolveBoundWorkspace: (projectId) => bindings[projectId] ?? null,
    rememberWorkspace: (projectId, workspaceId) => {
      bindings[projectId] = workspaceId;
    },
    fetchSnapshot: async (workspaceId) => {
      fetchCalls.push(workspaceId);
      if (customFetch) return customFetch(workspaceId);
      return snapshots.get(workspaceId) ?? makeSnapshot(workspaceId);
    },
    subscribeEvents: (workspaceId, onSnapshot) => {
      const rec = { workspaceId, closed: false, push: onSnapshot };
      sseSubscriptions.push(rec);
      return () => {
        rec.closed = true;
      };
    },
    getFlushHandlers: async () => ({
      flushExcerpts: async (projectId, workspaceId, options) => {
        flushCalls.push({ kind: 'excerpt', projectId, workspaceId });
        if (customFlushHandlers.flushExcerpts) {
          return customFlushHandlers.flushExcerpts(projectId, workspaceId, options);
        }
        return new Map();
      },
      flushImportedCopies: async (projectId, workspaceId, options) => {
        flushCalls.push({ kind: 'import', projectId, workspaceId });
        if (customFlushHandlers.flushImportedCopies) {
          return customFlushHandlers.flushImportedCopies(projectId, workspaceId, options);
        }
        return new Map();
      },
      probeReferences: async (projectId, workspaceId, options) => {
        flushCalls.push({ kind: 'probe', projectId, workspaceId });
        if (customFlushHandlers.probeReferences) {
          return customFlushHandlers.probeReferences(projectId, workspaceId, options);
        }
        return undefined;
      },
    }),
  };

  const instance = createWorkbenchStore({
    persistence,
    coordinator: coordinatorDeps,
  });

  return {
    instance,
    saved,
    snapshots,
    bindings,
    get fetchCalls() { return fetchCalls; },
    get sseSubscriptions() { return sseSubscriptions; },
    get flushCalls() { return flushCalls; },
    setCustomFetch(fn: ((workspaceId: string) => Promise<PhytoryWorkspaceSnapshot>) | null) {
      customFetch = fn;
    },
    setCustomFlushHandlers(handlers: Partial<FlushPipelineHandlers>) {
      customFlushHandlers = handlers;
    },
    resetCounters() {
      fetchCalls = [];
      sseSubscriptions = [];
      flushCalls = [];
    },
  };
}

function flushMicrotasks(count = 6): Promise<void> {
  let p = Promise.resolve();
  for (let i = 0; i < count; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

test('Q12=A: coordinator resolves workspace binding and runs post-bind flush while on Session route, while scoping SSE strictly to Canvas route', async () => {
  const graphA = decodeGraph({
    nodes: [{ id: 'n-a', position: { x: 0, y: 0 }, data: { stepKind: 'thought', question: 'Session-mode bound canvas' } }],
    edges: [],
  })!;
  const env = makeMemoryEnv({ 'proj-A': graphA }, { 'proj-A': 'ws-1' });
  env.snapshots.set('ws-1', makeSnapshot('ws-1', [makeWorkItem({ id: 'WI-10', title: 'From Session Bind' })]));

  try {
    // Start in Session route (CanvasRoute never mounted!)
    env.instance.store.setState({
      ready: true,
      route: 'session',
      source: 'project',
      projectId: 'proj-A',
      readOnly: false,
      nodes: graphA.nodes,
      edges: graphA.edges,
    });

    env.instance.coordinator.start();
    await flushMicrotasks(10);

    // Binding & post-bind flush ran even on Session route, WITHOUT opening SSE or fetching canvas projection
    assert.equal(env.instance.store.getState().phytoryWorkspaceId, 'ws-1');
    assert.ok(env.instance.coordinator.getBindingEpoch() >= 1);
    assert.equal(env.sseSubscriptions.length, 0, 'projection SSE must NOT subscribe on Session route');
    assert.deepEqual(
      env.flushCalls.map((c) => c.kind),
      ['excerpt', 'import', 'probe'],
      'post-bind flush pipeline must run route-independently',
    );
    assert.equal(env.instance.store.getState().phytorySnapshot, null, 'projection snapshot waits until Canvas route is visible');

    // Entering Canvas route subscribes SSE AND refreshes snapshot
    const fetchesBeforeCanvas = env.fetchCalls.length;
    env.instance.store.getState().setRoute('canvas');
    await flushMicrotasks(8);
    assert.equal(env.sseSubscriptions.length, 1);
    assert.equal(env.sseSubscriptions[0].workspaceId, 'ws-1');
    assert.equal(env.sseSubscriptions[0].closed, false);
    assert.ok(env.fetchCalls.length > fetchesBeforeCanvas, 're-entering Canvas route must fetch a fresh snapshot');
    assert.equal(env.instance.store.getState().phytorySnapshot?.workItems[0]?.title, 'From Session Bind');

    // Leaving Canvas route for Settings ('aux') immediately closes SSE subscription
    env.instance.store.getState().setRoute('aux');
    await flushMicrotasks(4);
    assert.equal(env.sseSubscriptions[0].closed, true, 'leaving Canvas route must close projection SSE');
  } finally {
    env.instance.dispose();
  }
});

test('Q12=A & Q13=A: switchProject immediately resets workspace state and monotonic bindingEpoch drops ABA stale read outcomes', async () => {
  const graphA = decodeGraph({
    nodes: [{ id: 'n-a', position: { x: 0, y: 0 }, data: { stepKind: 'thought', question: 'Canvas A' } }],
    edges: [],
  })!;
  const graphB = decodeGraph({
    nodes: [{ id: 'n-b', position: { x: 0, y: 0 }, data: { stepKind: 'thought', question: 'Canvas B' } }],
    edges: [],
  })!;
  const env = makeMemoryEnv(
    { 'proj-A': graphA, 'proj-B': graphB },
    { 'proj-A': 'ws-A', 'proj-B': 'ws-B' },
  );

  let resolveFirstFetchA!: (snap: PhytoryWorkspaceSnapshot) => void;
  let fetchCountA = 0;
  env.setCustomFetch(async (workspaceId) => {
    if (workspaceId === 'ws-A') {
      fetchCountA += 1;
      if (fetchCountA === 1) {
        return new Promise<PhytoryWorkspaceSnapshot>((resolve) => {
          resolveFirstFetchA = resolve;
        });
      }
      return makeSnapshot('ws-A', [makeWorkItem({ id: 'WI-FRESH', title: 'Fresh A Epoch 3' })]);
    }
    return makeSnapshot('ws-B', [makeWorkItem({ id: 'WI-B', title: 'Snapshot B' })]);
  });

  try {
    env.instance.store.setState({
      ready: true,
      route: 'canvas',
      source: 'project',
      projectId: 'proj-A',
      readOnly: false,
      nodes: graphA.nodes,
      edges: graphA.edges,
      workItemConflicts: {
        'WI-OLD': {
          workItemId: 'WI-OLD',
          relativePath: '.phytory/work/WI-OLD.md',
          localTitle: 'Old',
          localBody: '',
          diskEtag: 'e0',
          diskTitle: 'Disk',
          diskBody: '',
          diskState: 'open',
          diskClaimedBy: null,
          diskContent: '',
          detectedAt: '2026-12-11T00:00:00.000Z',
        },
      },
    });
    env.instance.coordinator.start();
    await flushMicrotasks(6);
    const epoch1 = env.instance.coordinator.getBindingEpoch();

    // Switch A -> B: must immediately reset phytorySnapshot, phytoryWorkspaceId, and workItemConflicts
    const switchPromise = env.instance.store.getState().switchProject('proj-B');
    assert.equal(env.instance.store.getState().phytorySnapshot, null, 'switchProject must immediately reset snapshot');
    assert.equal(env.instance.store.getState().phytoryWorkspaceId, null, 'switchProject must immediately reset workspaceId');
    assert.deepEqual(env.instance.store.getState().workItemConflicts, {}, 'switchProject must immediately reset conflicts');
    await switchPromise;
    await flushMicrotasks(8);
    const epoch2 = env.instance.coordinator.getBindingEpoch();
    assert.ok(epoch2 > epoch1, 'bindingEpoch must strictly increase on switch A -> B');
    assert.equal(env.instance.store.getState().phytoryWorkspaceId, 'ws-B');

    // Switch B -> A (ABA return to same project & workspace!): epoch3 > epoch2 > epoch1
    await env.instance.store.getState().switchProject('proj-A');
    await flushMicrotasks(8);
    const epoch3 = env.instance.coordinator.getBindingEpoch();
    assert.ok(epoch3 > epoch2, 'bindingEpoch must strictly increase on ABA return B -> A');
    assert.equal(env.instance.store.getState().phytorySnapshot?.workItems[0]?.title, 'Fresh A Epoch 3');

    // Now the stale epoch-1 fetch for ws-A resolves late — MUST be dropped silently!
    resolveFirstFetchA(makeSnapshot('ws-A', [makeWorkItem({ id: 'WI-STALE', title: 'Stale Epoch 1' })]));
    await flushMicrotasks(8);
    assert.equal(
      env.instance.store.getState().phytorySnapshot?.workItems[0]?.title,
      'Fresh A Epoch 3',
      'stale ABA epoch-1 snapshot must not overwrite epoch-3 state',
    );
  } finally {
    env.instance.dispose();
  }
});

test('Q13=A: post-bind pipeline deduplicates concurrent flushes and commits completed disk writes back to inactive owning project without leaking into active project', async () => {
  const graphA = decodeGraph({
    nodes: [
      {
        id: 'n-file-a',
        position: { x: 0, y: 0 },
        data: { stepKind: 'file', question: 'paper.pdf', sourceOrigin: 'local-preview' },
      },
    ],
    edges: [],
  })!;
  const graphB = decodeGraph({
    nodes: [
      { id: 'n-b', position: { x: 0, y: 0 }, data: { stepKind: 'thought', question: 'Active Project B' } },
    ],
    edges: [],
  })!;
  const env = makeMemoryEnv(
    { 'proj-A': graphA, 'proj-B': graphB },
    { 'proj-A': 'ws-1', 'proj-B': 'ws-2' },
  );

  let releaseImportWrite!: () => void;
  let shouldContinueAfterSwitch: boolean | null = null;
  let importRuns = 0;

  env.setCustomFlushHandlers({
    flushImportedCopies: async (projectId, _workspaceId, options) => {
      importRuns += 1;
      await new Promise<void>((resolve) => {
        releaseImportWrite = resolve;
      });
      // Disk write already finished for n-file-a before checking whether to continue with next file
      await options.commitPatch?.({
        projectId,
        nodeId: 'n-file-a',
        patch: {
          sourceOrigin: 'imported-copy',
          workspacePath: '.phytory/imports/paper.pdf',
          workspacePathStatus: 'matched',
        },
      });
      // Next unstarted file checks shouldContinue()
      shouldContinueAfterSwitch = options.shouldContinue?.() ?? true;
      return new Map([['n-file-a', '.phytory/imports/paper.pdf']]);
    },
  });

  try {
    env.instance.store.setState({
      ready: true,
      route: 'canvas',
      source: 'project',
      projectId: 'proj-A',
      phytoryWorkspaceId: 'ws-1',
      readOnly: false,
      nodes: graphA.nodes,
      edges: graphA.edges,
    });
    const epochA = env.instance.coordinator.bumpBindingEpoch();

    // Launch two concurrent post-bind pipeline runs for (proj-A, ws-1): must deduplicate!
    const p1 = env.instance.coordinator.runPostBindPipeline('proj-A', 'ws-1', { expectedEpoch: epochA });
    const p2 = env.instance.coordinator.runPostBindPipeline('proj-A', 'ws-1', { expectedEpoch: epochA });
    await flushMicrotasks(6);
    assert.equal(importRuns, 1, 'concurrent post-bind flush for same (projectId, workspaceId) must deduplicate');

    // Switch to proj-B mid-flight while disk write is in progress
    await env.instance.store.getState().switchProject('proj-B');
    assert.equal(env.instance.store.getState().projectId, 'proj-B');

    // Disk write finishes now -> commits back to inactive proj-A persisted graph, NOT proj-B!
    releaseImportWrite();
    await Promise.all([p1, p2]);
    await flushMicrotasks(6);

    assert.equal(shouldContinueAfterSwitch, false, 'shouldContinue must report false for unstarted items after project switch');
    // Active proj-B is completely untouched
    assert.deepEqual(env.instance.store.getState().nodes.map((n) => n.id), ['n-b']);
    // Inactive proj-A received the serialized disk writeback on disk!
    const reloadedA = env.saved.get('proj-A')!;
    const fileNodeA = reloadedA.nodes.find((n) => n.id === 'n-file-a')!;
    assert.equal(fileNodeA.data.sourceOrigin, 'imported-copy');
    assert.equal(fileNodeA.data.workspacePath, '.phytory/imports/paper.pdf');
  } finally {
    env.instance.dispose();
  }
});

test('Q20=A: exclusive projection-refresh preserves archived flags & hiddenWorkItemIds, allows readOnly/recordPresentation, and blocks external callers', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'work-item:WI-1', position: { x: 0, y: 0 }, data: { stepKind: 'thought', question: 'Old Title', archived: true } },
    ],
    edges: [],
  })!;
  graph.nodes[0].data.workItemId = 'WI-1';
  graph.nodes[0].data.workItemProjection = {
    item: makeWorkItem({ id: 'WI-1', title: 'Old Title' }),
    blockers: [],
    isBlocked: false,
    isFrontier: false,
    isAttention: false,
    activeLease: null,
    isRecoverable: false,
    linkedArtifacts: [],
  };
  const env = makeMemoryEnv({ 'proj-P': graph }, { 'proj-P': 'ws-P' });

  try {
    env.instance.store.setState({
      ready: true,
      route: 'canvas',
      source: 'project',
      projectId: 'proj-P',
      phytoryWorkspaceId: 'ws-P',
      readOnly: true,
      recordPresentation: true,
      hiddenWorkItemIds: ['WI-HIDDEN'],
      nodes: graph.nodes,
      edges: graph.edges,
    });
    const epoch = env.instance.coordinator.bumpBindingEpoch();

    // Direct store caller cannot invoke projection-refresh without coordinator's private symbol
    const directRes = env.instance.store.getState().transactGraph(
      'projection-refresh',
      { projectId: 'proj-P', workspaceId: 'ws-P', bindingEpoch: epoch },
      (s) => ({ nodes: s.nodes }),
    );
    assert.equal(directRes.ok, false);
    assert.equal(directRes.reason, 'unauthorized-projection-caller');

    // Coordinator succeeds even with readOnly + recordPresentation active, preserving archived & hiddenWorkItemIds!
    const snap = makeSnapshot('ws-P', [
      makeWorkItem({ id: 'WI-1', title: 'Updated Title On Disk' }),
      makeWorkItem({ id: 'WI-HIDDEN', title: 'Should Stay Hidden' }),
    ]);
    const coordRes = env.instance.coordinator.applyProjectionSnapshot(snap, {
      projectId: 'proj-P',
      workspaceId: 'ws-P',
      bindingEpoch: epoch,
    });
    assert.equal(coordRes.ok, true);
    const updatedNode = env.instance.store.getState().nodes.find((n) => n.id === 'work-item:WI-1')!;
    assert.equal(updatedNode.data.archived, true, 'projection-refresh must preserve per-node archived flag');
    assert.equal(updatedNode.data.workItemProjection?.item.title, 'Updated Title On Disk');
    assert.equal(
      env.instance.store.getState().nodes.some((n) => n.id === 'work-item:WI-HIDDEN'),
      false,
      'projection-refresh must preserve hiddenWorkItemIds filtering',
    );
  } finally {
    env.instance.dispose();
  }
});

test('Q14=A: 3-tier 409 ETAG_CONFLICT adjudication handles intent single-retry, content conflict state, and destructive boundary re-open', async () => {
  const graph = decodeGraph({
    nodes: [{ id: 'work-item:WI-1', position: { x: 0, y: 0 }, data: { stepKind: 'thought', question: 'WI-1' } }],
    edges: [],
  })!;
  const env = makeMemoryEnv({ 'proj-C': graph }, { 'proj-C': 'ws-C' });
  const freshSnapV2 = makeSnapshot('ws-C', [
    makeWorkItem({ id: 'WI-1', title: 'Disk V2 Title', body: 'Disk V2 Body', etag: 'etag-2', claimedBy: 'agent-A' }),
  ]);
  env.snapshots.set('ws-C', freshSnapV2);

  const makeConflictError = () => new HostApiError(
    409,
    'etag mismatch',
    'ETAG_CONFLICT',
    {
      diskEtag: 'etag-2',
      diskTitle: 'Disk V2 Title',
      diskBody: 'Disk V2 Body',
      diskState: 'open',
      diskClaimedBy: 'agent-A',
      relativePath: '.phytory/work/WI-1.md',
    },
  );

  try {
    env.instance.store.setState({
      ready: true,
      route: 'canvas',
      source: 'project',
      projectId: 'proj-C',
      phytoryWorkspaceId: 'ws-C',
      phytorySnapshot: makeSnapshot('ws-C', [makeWorkItem({ id: 'WI-1', etag: 'etag-1' })]),
      readOnly: false,
      nodes: graph.nodes,
      edges: graph.edges,
    });
    env.instance.coordinator.bumpBindingEpoch();

    // Tier 1a — Intent class: precondition holds -> auto-retries ONCE with fresh snapshot & succeeds
    let intentAttempts = 0;
    const intentOk = await env.instance.coordinator.runWorkItemWrite({
      workspaceId: 'ws-C',
      workItemId: 'WI-1',
      conflictClass: 'intent',
      execute: async (ctx) => {
        intentAttempts += 1;
        if (ctx.attempt === 0) throw makeConflictError();
        assert.equal(ctx.freshSnapshot?.workItems[0]?.etag, 'etag-2');
        return { snapshot: makeSnapshot('ws-C', [makeWorkItem({ id: 'WI-1', etag: 'etag-3', title: 'Retried OK' })]) };
      },
      extractSnapshot: (res) => res.snapshot,
      reverifyOnConflict: (fresh) => (
        fresh.workItems[0]?.claimedBy === 'agent-A'
          ? { retry: true }
          : { retry: false, notice: 'holder changed' }
      ),
    });
    assert.equal(intentOk.ok, true);
    assert.equal(intentOk.retried, true);
    assert.equal(intentAttempts, 2);
    assert.equal(env.instance.store.getState().phytorySnapshot?.workItems[0]?.title, 'Retried OK');

    // Tier 1b — Intent class: precondition fails -> zero retry, surfaces clear holder notice
    let blockedAttempts = 0;
    const intentBlocked = await env.instance.coordinator.runWorkItemWrite({
      workspaceId: 'ws-C',
      workItemId: 'WI-1',
      conflictClass: 'intent',
      execute: async () => {
        blockedAttempts += 1;
        throw makeConflictError();
      },
      reverifyOnConflict: () => ({ retry: false, notice: '已被 agent-A 认领，请确认后再试' }),
    });
    assert.equal(intentBlocked.ok, false);
    assert.equal(blockedAttempts, 1);
    assert.match(intentBlocked.error, /agent-A/);

    // Tier 1c — Intent class: retry also returns 409 -> stops after 1 retry (2 total attempts)
    let doubleConflictAttempts = 0;
    const intentDoubleConflict = await env.instance.coordinator.runWorkItemWrite({
      workspaceId: 'ws-C',
      workItemId: 'WI-1',
      conflictClass: 'intent',
      execute: async () => {
        doubleConflictAttempts += 1;
        throw makeConflictError();
      },
      reverifyOnConflict: () => ({ retry: true }),
    });
    assert.equal(intentDoubleConflict.ok, false);
    assert.equal(doubleConflictAttempts, 2, 'intent class must retry at most once');

    // Tier 2 — Content class: never auto-retries; populates workItemConflicts & supports custom overwrite-local handler
    let contentAttempts = 0;
    let overwriteEtagSeen: string | null = null;
    const contentConflict = await env.instance.coordinator.runWorkItemWrite({
      workspaceId: 'ws-C',
      workItemId: 'WI-1',
      conflictClass: 'content',
      execute: async () => {
        contentAttempts += 1;
        throw makeConflictError();
      },
      describeContentConflict: () => ({
        conflictKey: 'spec:SPEC-1:lock',
        origin: 'spec-lock',
        workItemId: 'WI-1',
        localTitle: 'My Local Spec Lock',
        localBody: 'Local verification seam',
        retryOverwrite: async (diskEtag) => {
          overwriteEtagSeen = diskEtag;
          return {
            ok: true,
            snapshot: makeSnapshot('ws-C', [makeWorkItem({ id: 'WI-1', etag: 'etag-4', title: 'Overwritten Spec' })]),
          };
        },
      }),
    });
    assert.equal(contentConflict.ok, false);
    assert.equal(contentConflict.conflict, true);
    assert.equal(contentAttempts, 1, 'content class must never auto-retry');
    assert.ok(env.instance.store.getState().workItemConflicts['spec:SPEC-1:lock']);
    assert.equal(env.instance.store.getState().workItemConflicts['spec:SPEC-1:lock'].diskEtag, 'etag-2');

    // Resolve via store.resolveWorkItemConflict('overwrite-local')
    const resolved = await env.instance.store.getState().resolveWorkItemConflict('spec:SPEC-1:lock', 'overwrite-local');
    assert.equal(resolved, true);
    assert.equal(overwriteEtagSeen, 'etag-2');
    assert.equal(env.instance.store.getState().workItemConflicts['spec:SPEC-1:lock'], undefined);
    assert.equal(env.instance.store.getState().phytorySnapshot?.workItems[0]?.title, 'Overwritten Spec');

    // Tier 3 — Destructive class: NEVER auto-retries; refreshes snapshot & invokes onDestructiveConflict
    let destructiveAttempts = 0;
    let reopenedWithEtag: string | null = null;
    const destructiveConflict = await env.instance.coordinator.runWorkItemWrite({
      workspaceId: 'ws-C',
      workItemId: 'WI-1',
      conflictClass: 'destructive',
      execute: async () => {
        destructiveAttempts += 1;
        throw makeConflictError();
      },
      onDestructiveConflict: (fresh) => {
        reopenedWithEtag = fresh.workItems[0]?.etag ?? null;
      },
    });
    assert.equal(destructiveConflict.ok, false);
    assert.equal(destructiveConflict.conflict, true);
    assert.equal(destructiveAttempts, 1, 'destructive class must NEVER auto-retry');
    assert.equal(reopenedWithEtag, 'etag-2', 'destructive conflict must re-open boundary confirmation with refreshed snapshot');
  } finally {
    env.instance.dispose();
  }
});

test('flushAndReconcileReferences awaits an in-flight post-bind pipeline and adopts committed imported-copy patches without duplicate disk writes', async () => {
  const initialNodes = decodeGraph({
    nodes: [{
      id: 'n-pending-copy',
      data: {
        kind: 'file',
        question: 'notes.md',
        sourceOrigin: 'local-preview',
        workspacePathStatus: 'unmatched',
      },
    }],
    edges: [],
  })!.nodes;
  const env = makeMemoryEnv(
    { 'proj-flush-join': { nodes: initialNodes, edges: [] } },
    { 'proj-flush-join': 'ws-join' },
  );

  let releaseFirstFlush!: () => void;
  let actualDiskWrites = 0;
  env.setCustomFlushHandlers({
    flushImportedCopies: async (projectId, _workspaceId, options) => {
      const pending = (options.nodes ?? []).filter((node) => node.data.sourceOrigin === 'local-preview');
      if (pending.length === 0) return new Map();
      actualDiskWrites += pending.length;
      await new Promise<void>((resolve) => {
        releaseFirstFlush = resolve;
      });
      await options.commitPatch?.({
        projectId,
        nodeId: 'n-pending-copy',
        patch: {
          sourceOrigin: 'imported-copy',
          workspacePath: '.phytory/runtime/imports/notes.md',
          workspacePathStatus: 'matched',
        },
      });
      return new Map([['n-pending-copy', '.phytory/runtime/imports/notes.md']]);
    },
  });

  try {
    env.instance.store.setState({
      ready: true,
      route: 'canvas',
      source: 'project',
      projectId: 'proj-flush-join',
      phytoryWorkspaceId: 'ws-join',
      readOnly: false,
      nodes: initialNodes,
      edges: [],
    });
    const epoch = env.instance.coordinator.bumpBindingEpoch();
    const postBindPromise = env.instance.coordinator.runPostBindPipeline('proj-flush-join', 'ws-join', {
      expectedEpoch: epoch,
      notifyOnImportFlush: false,
    });
    await flushMicrotasks(6);

    const preSubmitPromise = env.instance.coordinator.flushAndReconcileReferences({
      projectId: 'proj-flush-join',
      workspaceId: 'ws-join',
      nodes: initialNodes,
      targetNodeIds: ['n-pending-copy'],
      skipReconcile: true,
    });
    await flushMicrotasks(6);
    assert.equal(actualDiskWrites, 1, 'pre-submit flush must wait on active post-bind pipeline instead of double-writing');

    releaseFirstFlush();
    const [, preSubmitRes] = await Promise.all([postBindPromise, preSubmitPromise]);
    assert.equal(actualDiskWrites, 1);
    assert.equal(preSubmitRes.flushedImports.get('n-pending-copy'), '.phytory/runtime/imports/notes.md');
    assert.equal(
      preSubmitRes.effectiveNodes.find((n) => n.id === 'n-pending-copy')?.data.sourceOrigin,
      'imported-copy',
    );
  } finally {
    env.instance.dispose();
  }
});

test('coordinator startup invokes dsh initializeDefault on empty workspace list without custom workspace-onboarding modal or legacy storage writes (#295)', async () => {
  const host = createInMemoryMaterialsHost({ workspaces: [] });
  const envPort = createInMemoryHostEnvironmentPort();
  const defaultEvents: Array<string | null> = [];
  envPort.events.onDefaultWorkspaceChanged((detail) => {
    defaultEvents.push(detail.defaultWorkspaceId);
  });

  const bindings: Record<string, string | null> = {};
  const instance = createWorkbenchStore({
    coordinator: {
      host,
      hasHostBridge: () => true,
      env: envPort,
      resolveBoundWorkspace: (projectId) => bindings[projectId] ?? null,
      rememberWorkspace: (projectId, workspaceId) => {
        bindings[projectId] = workspaceId;
      },
      fetchSnapshot: async (workspaceId) => makeSnapshot(workspaceId),
      subscribeEvents: () => () => {},
      getFlushHandlers: async () => ({
        flushExcerpts: async () => new Map(),
        flushImportedCopies: async () => new Map(),
        probeReferences: async () => undefined,
      }),
    },
  });

  try {
    instance.store.setState({
      ready: true,
      route: 'canvas',
      source: 'project',
      projectId: 'proj-startup',
      phytoryWorkspaceId: null,
      readOnly: false,
      recordPresentation: false,
      workspaceInitPrompt: null,
      nodes: [],
      edges: [],
    });

    instance.coordinator.start();
    await flushMicrotasks(10);

    assert.equal(host.calls.initializeDefault, 1, 'must invoke dsh native initializeDefault on empty registry');
    assert.equal(host.getDefaultWorkspaceId(), 'ws-default');
    assert.equal(instance.store.getState().workspaceInitPrompt, null, 'must never open custom workspace-onboarding modal');
    assert.equal(envPort.storageMap.has('phytory.default-workspace.v1'), false);
    assert.equal(envPort.storageMap.has('phytory.workspace-onboarding-dismissed.v1'), false);
    assert.deepEqual(defaultEvents, ['ws-default']);
    // Legacy canvas with no binding stays ungrouped (null) rather than silently rebound to ws-default
    assert.equal(instance.store.getState().phytoryWorkspaceId, null);
  } finally {
    instance.dispose();
  }
});

test('coordinator transitions active canvas to ungrouped (null) when its workspace registration is removed without silently rebinding to default (#295)', async () => {
  const host = createInMemoryMaterialsHost({
    workspaces: [
      { workspaceId: 'ws-default', title: 'default-workspace', path: '/mem/default-workspace' },
      { workspaceId: 'ws-project', title: 'Project Repo', path: '/mem/project' },
    ],
    defaultWorkspaceId: 'ws-default',
  });
  const envPort = createInMemoryHostEnvironmentPort();
  const bindings: Record<string, string | null> = {
    'proj-owned': 'ws-project',
  };

  const instance = createWorkbenchStore({
    coordinator: {
      host,
      hasHostBridge: () => true,
      env: envPort,
      resolveBoundWorkspace: (projectId) => {
        const wsId = bindings[projectId];
        if (!wsId) return null;
        const state = host.getWorkspacesState();
        if (state.phase === 'ready' && !state.items.some((item) => item.workspaceId === wsId)) {
          return null;
        }
        return wsId;
      },
      rememberWorkspace: (projectId, workspaceId) => {
        bindings[projectId] = workspaceId;
      },
      fetchSnapshot: async (workspaceId) => makeSnapshot(workspaceId),
      subscribeEvents: () => () => {},
      getFlushHandlers: async () => ({
        flushExcerpts: async () => new Map(),
        flushImportedCopies: async () => new Map(),
        probeReferences: async () => undefined,
      }),
    },
  });

  try {
    instance.store.setState({
      ready: true,
      route: 'canvas',
      source: 'project',
      projectId: 'proj-owned',
      phytoryWorkspaceId: 'ws-project',
      readOnly: false,
      nodes: [],
      edges: [],
    });

    instance.coordinator.start();
    await flushMicrotasks(6);
    assert.equal(instance.store.getState().phytoryWorkspaceId, 'ws-project');

    // Remove ws-project registration from dsh while ws-default remains
    host.setWorkspaces([
      { workspaceId: 'ws-default', title: 'default-workspace', path: '/mem/default-workspace', sessionIds: [] },
    ]);
    await flushMicrotasks(6);

    assert.equal(
      instance.store.getState().phytoryWorkspaceId,
      null,
      'canvas whose workspace registration was removed must become ungrouped (null), not silently rebound to ws-default',
    );
    assert.equal(instance.store.getState().workspaceInitPrompt, null);
  } finally {
    instance.dispose();
  }
});

test('moveCanvasToWorkspace migrates ownership, bumps bindingEpoch, re-subscribes projections, and re-probes relative references without copying disk files (#296)', async () => {
  const { probeWorkspaceReferencePaths } = await import('./materials/workspace-reference.ts');
  const { UNBOUND_WORKSPACE_SENTINEL } = await import('./canvas-workspace-selection.ts');

  const host = createInMemoryMaterialsHost({
    workspaces: [
      { workspaceId: 'ws-a', title: 'Workspace Alpha', path: '/mem/ws-a' },
      { workspaceId: 'ws-b', title: 'Workspace Beta', path: '/mem/ws-b' },
    ],
    defaultWorkspaceId: 'ws-a',
  });
  host.seedFile('ws-a', 'data/shared.csv', 'col\n1\n');
  host.seedFile('ws-a', 'data/only-a.csv', 'only-a\n');
  host.seedFile('ws-b', 'data/shared.csv', 'col\n2\n');

  const envPort = createInMemoryHostEnvironmentPort();
  const bindings: Record<string, string | null> = {
    'proj-move': 'ws-a',
    'proj-other': 'ws-a',
  };
  const boundEvents: Array<{ projectId?: string; workspaceId?: string }> = [];
  envPort.events.onWorkspaceBound((detail) => {
    boundEvents.push(detail);
  });

  const sseSubscriptions: Array<{ workspaceId: string; closed: boolean; push: (s: PhytoryWorkspaceSnapshot) => void }> = [];
  const fetchCalls: string[] = [];

  const graph = decodeGraph({
    nodes: [
      {
        id: 'n-ref-shared',
        position: { x: 0, y: 0 },
        data: {
          kind: 'file',
          question: 'shared.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/shared.csv',
          workspacePathStatus: 'matched',
        },
      },
      {
        id: 'n-ref-only-a',
        position: { x: 260, y: 0 },
        data: {
          kind: 'file',
          question: 'only-a.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/only-a.csv',
          workspacePathStatus: 'matched',
        },
      },
    ],
    edges: [],
  })!;

  const instance = createWorkbenchStore({
    coordinator: {
      host,
      hasHostBridge: () => true,
      env: envPort,
      resolveBoundWorkspace: (projectId) => bindings[projectId] ?? null,
      rememberWorkspace: (projectId, workspaceId) => {
        bindings[projectId] = workspaceId;
        envPort.events.emitWorkspaceBound({ projectId, workspaceId });
      },
      fetchSnapshot: async (workspaceId) => {
        fetchCalls.push(workspaceId);
        return makeSnapshot(workspaceId, [
          makeWorkItem({ id: `WI-${workspaceId}`, slug: `wi-${workspaceId}`, title: `Slice for ${workspaceId}` }),
        ]);
      },
      subscribeEvents: (workspaceId, onSnap) => {
        const sub = { workspaceId, closed: false, push: onSnap };
        sseSubscriptions.push(sub);
        return () => { sub.closed = true; };
      },
      getFlushHandlers: async () => ({
        flushExcerpts: async () => new Map(),
        flushImportedCopies: async () => new Map(),
        probeReferences: (projectId, workspaceId, opts) => probeWorkspaceReferencePaths(projectId, workspaceId, {
          ...opts,
          nodes: instance.store.getState().nodes,
          host,
        }),
      }),
    },
  });

  try {
    instance.store.setState({
      ready: true,
      route: 'canvas',
      source: 'project',
      projectId: 'proj-move',
      phytoryWorkspaceId: 'ws-a',
      readOnly: false,
      recordPresentation: false,
      nodes: graph.nodes,
      edges: graph.edges,
    });

    instance.coordinator.start();
    await flushMicrotasks(10);

    const epochBefore = instance.coordinator.getBindingEpoch();
    assert.equal(instance.store.getState().phytoryWorkspaceId, 'ws-a');
    assert.ok(instance.store.getState().nodes.some((n) => n.data.workItemId === 'WI-ws-a'));

    // Reject unbind / empty / unregistered targets
    const emptyRes = await instance.coordinator.moveCanvasToWorkspace('proj-move', '');
    assert.equal(emptyRes.ok, false);
    const sentinelRes = await instance.coordinator.moveCanvasToWorkspace('proj-move', UNBOUND_WORKSPACE_SENTINEL);
    assert.equal(sentinelRes.ok, false);
    const missingWsRes = await instance.coordinator.moveCanvasToWorkspace('proj-move', 'ws-nonexistent');
    assert.equal(missingWsRes.ok, false);
    assert.equal(bindings['proj-move'], 'ws-a');

    // Explicit move to ws-b
    const moveRes = await instance.coordinator.moveCanvasToWorkspace('proj-move', 'ws-b');
    await flushMicrotasks(10);

    assert.equal(moveRes.ok, true);
    assert.equal(moveRes.changed, true);
    assert.equal(moveRes.workspaceId, 'ws-b');
    assert.equal(moveRes.probed, true);
    assert.ok(moveRes.bindingEpoch > epochBefore, 'moveCanvasToWorkspace must bump bindingEpoch');
    assert.equal(bindings['proj-move'], 'ws-b');
    assert.equal(instance.store.getState().phytoryWorkspaceId, 'ws-b');
    assert.equal(instance.coordinator.getBindingEpoch(), moveRes.bindingEpoch);

    // Projections switched from ws-a to ws-b
    assert.equal(sseSubscriptions[0]?.workspaceId, 'ws-a');
    assert.equal(sseSubscriptions[0]?.closed, true, 'old workspace SSE must close');
    assert.equal(sseSubscriptions.at(-1)?.workspaceId, 'ws-b');
    assert.equal(sseSubscriptions.at(-1)?.closed, false, 'new workspace SSE must stay open');
    assert.ok(fetchCalls.includes('ws-b'));
    assert.ok(!instance.store.getState().nodes.some((n) => n.data.workItemId === 'WI-ws-a'), 'old work items must be replaced');
    assert.ok(instance.store.getState().nodes.some((n) => n.data.workItemId === 'WI-ws-b'), 'new work items must project');

    // Workspace References re-probed against ws-b without copying/moving disk files
    const sharedNode = instance.store.getState().nodes.find((n) => n.id === 'n-ref-shared');
    const onlyANode = instance.store.getState().nodes.find((n) => n.id === 'n-ref-only-a');
    assert.equal(sharedNode?.data.workspacePathStatus, 'matched');
    assert.equal(onlyANode?.data.workspacePathStatus, 'missing', 'unmatched path in ws-b must be marked missing for relocation');
    assert.equal(host.calls.importExternalFile, 0, 'move must not copy files via importExternalFile');
    assert.equal(host.calls.persistExcerpt, 0, 'move must not write excerpts on disk');
    assert.equal(host.calls.saveStagingMaterial, 0, 'move must not write staging files');
    assert.equal(host.getFileBytes('ws-b', 'data/only-a.csv'), undefined, 'only-a.csv must not be copied into ws-b');
    assert.ok(host.getFileBytes('ws-a', 'data/only-a.csv'), 'only-a.csv must remain untouched in ws-a');

    // Moving an inactive canvas updates persisted ownership without disturbing active canvas epoch/SSE
    const activeEpochBeforeInactiveMove = instance.coordinator.getBindingEpoch();
    const inactiveMoveRes = await instance.coordinator.moveCanvasToWorkspace('proj-other', 'ws-b');
    assert.equal(inactiveMoveRes.ok, true);
    assert.equal(inactiveMoveRes.changed, true);
    assert.equal(bindings['proj-other'], 'ws-b');
    assert.equal(instance.coordinator.getBindingEpoch(), activeEpochBeforeInactiveMove);
    assert.equal(instance.store.getState().phytoryWorkspaceId, 'ws-b');
    assert.ok(boundEvents.some((ev) => ev.projectId === 'proj-other' && ev.workspaceId === 'ws-b'));
  } finally {
    instance.dispose();
  }
});

test('ungrouped canvas enters safe read-only mode and immediately restores full editing, projection sync, and path probing upon assignment (#296)', async () => {
  const { probeWorkspaceReferencePaths } = await import('./materials/workspace-reference.ts');
  const host = createInMemoryMaterialsHost({
    workspaces: [
      { workspaceId: 'ws-default', title: 'default-workspace', path: '/mem/default-workspace' },
      { workspaceId: 'ws-removed', title: 'Removed Repo', path: '/mem/removed' },
    ],
    defaultWorkspaceId: 'ws-default',
  });
  host.seedFile('ws-default', 'notes/report.md', '# Hello');

  const envPort = createInMemoryHostEnvironmentPort();
  const bindings: Record<string, string | null> = {
    'proj-ungrouped': 'ws-removed',
  };

  const graph = decodeGraph({
    nodes: [
      {
        id: 'n-note',
        position: { x: 0, y: 0 },
        data: { kind: 'thought', question: 'Legacy thought' },
      },
      {
        id: 'n-ref',
        position: { x: 240, y: 0 },
        data: {
          kind: 'file',
          question: 'report.md',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'notes/report.md',
          workspacePathStatus: 'missing',
        },
      },
    ],
    edges: [],
  })!;

  const instance = createWorkbenchStore({
    coordinator: {
      host,
      hasHostBridge: () => true,
      env: envPort,
      resolveBoundWorkspace: (projectId) => {
        const wsId = bindings[projectId];
        if (!wsId) return null;
        const state = host.getWorkspacesState();
        if (state.phase === 'ready' && !state.items.some((item) => item.workspaceId === wsId)) {
          return null;
        }
        return wsId;
      },
      rememberWorkspace: (projectId, workspaceId) => {
        bindings[projectId] = workspaceId;
        envPort.events.emitWorkspaceBound({ projectId, workspaceId });
      },
      fetchSnapshot: async (workspaceId) => makeSnapshot(workspaceId, [
        makeWorkItem({ id: `WI-${workspaceId}`, slug: `wi-${workspaceId}`, title: `Item ${workspaceId}` }),
      ]),
      subscribeEvents: () => () => {},
      getFlushHandlers: async () => ({
        flushExcerpts: async () => new Map(),
        flushImportedCopies: async () => new Map(),
        probeReferences: (projectId, workspaceId, opts) => probeWorkspaceReferencePaths(projectId, workspaceId, {
          ...opts,
          nodes: instance.store.getState().nodes,
          host,
        }),
      }),
    },
  });

  try {
    instance.store.setState({
      ready: true,
      route: 'canvas',
      source: 'project',
      projectId: 'proj-ungrouped',
      phytoryWorkspaceId: 'ws-removed',
      readOnly: false,
      recordPresentation: false,
      nodes: graph.nodes,
      edges: graph.edges,
    });

    instance.coordinator.start();
    await flushMicrotasks(8);
    assert.equal(instance.store.getState().ungroupedReadOnly, false);

    // Removing ws-removed registration puts the canvas into ungrouped safe read-only mode
    host.setWorkspaces([
      { workspaceId: 'ws-default', title: 'default-workspace', path: '/mem/default-workspace', sessionIds: [] },
    ]);
    await flushMicrotasks(8);

    assert.equal(instance.store.getState().phytoryWorkspaceId, null);
    assert.equal(instance.store.getState().ungroupedReadOnly, true, 'ungrouped canvas must enter safe read-only mode');

    // Graph edits are blocked while ungrouped
    const blockedTx = instance.store.getState().transactGraph('graph-edit', undefined, (s) => ({
      nodes: s.nodes.map((n) => (n.id === 'n-note' ? { ...n, data: { ...n.data, question: 'Should fail' } } : n)),
    }));
    assert.equal(blockedTx.ok, false);
    assert.equal(blockedTx.reason, 'ungrouped-canvas');

    // Assigning to ws-default immediately restores read-write, projection sync, and path probing
    const assignRes = await instance.coordinator.moveCanvasToWorkspace('proj-ungrouped', 'ws-default');
    await flushMicrotasks(8);

    assert.equal(assignRes.ok, true);
    assert.equal(assignRes.probed, true);
    assert.equal(instance.store.getState().phytoryWorkspaceId, 'ws-default');
    assert.equal(instance.store.getState().ungroupedReadOnly, false, 'assignment must immediately restore read-write mode');
    assert.ok(instance.store.getState().nodes.some((n) => n.data.workItemId === 'WI-ws-default'));
    assert.equal(
      instance.store.getState().nodes.find((n) => n.id === 'n-ref')?.data.workspacePathStatus,
      'matched',
      'path probing must restore matched reference after assignment',
    );

    const restoredTx = instance.store.getState().transactGraph('graph-edit', undefined, (s) => ({
      nodes: s.nodes.map((n) => (n.id === 'n-note' ? { ...n, data: { ...n.data, question: 'Editable again' } } : n)),
    }));
    assert.equal(restoredTx.ok, true);
    assert.equal(instance.store.getState().nodes.find((n) => n.id === 'n-note')?.data.question, 'Editable again');
  } finally {
    instance.dispose();
  }
});

test('canceling source excerpt persistence on an uninitialized external directory does not trigger coordinator background auto-flush into .phytory/ (ADR-0038)', async () => {
  const { persistSourceExcerptWithPhytoryGate } = await import('./research-excerpt.ts');
  const { flushPendingExcerptsForProject } = await import('./pending-excerpts.ts');
  const { resetWorkbenchStore, useWorkbench } = await import('../store.ts');
  const { createWorkspaceBindingCoordinator } = await import('./workspace-binding-coordinator.ts');
  const { createProjectionRefreshAuthority } = await import('./canvas-graph-transaction.ts');
  type StorePort = import('./workspace-binding-coordinator.ts').CoordinatorStorePort;

  const host = createInMemoryMaterialsHost({
    workspaces: [
      { workspaceId: 'ws-ext-uninit', title: 'External Repo', path: '/mem/external-repo' },
    ],
  });
  const envPort = createInMemoryHostEnvironmentPort();
  const excerptNode = decodeGraph({
    nodes: [{
      id: 'exc-cancel-1',
      position: { x: 0, y: 0 },
      data: {
        kind: 'note',
        question: 'Quoted external excerpt',
        researchExcerpt: {
          version: 1,
          kind: 'md-text',
          sourceNodeId: 'src-1',
          snapshotText: 'Quoted external excerpt',
        },
      },
    }],
    edges: [],
  })!.nodes;

  let excerptFlushCalls = 0;
  let importFlushCalls = 0;
  let probeCalls = 0;
  const uninitializedSnap: PhytoryWorkspaceSnapshot = {
    ...makeSnapshot('ws-ext-uninit', []),
    initialized: false,
  };

  const coordinator = createWorkspaceBindingCoordinator({
    store: useWorkbench as unknown as StorePort,
    projectionToken: createProjectionRefreshAuthority().token,
    updateCanvasProject: async () => false,
    deps: {
      host,
      hasHostBridge: () => true,
      env: envPort,
      resolveBoundWorkspace: () => 'ws-ext-uninit',
      rememberWorkspace: () => {},
      fetchSnapshot: async () => uninitializedSnap,
      subscribeEvents: () => () => {},
      getFlushHandlers: async () => ({
        flushExcerpts: async (projectId, workspaceId, opts) => {
          excerptFlushCalls += 1;
          return flushPendingExcerptsForProject(projectId, workspaceId, opts);
        },
        flushImportedCopies: async () => {
          importFlushCalls += 1;
          return new Map();
        },
        probeReferences: async () => {
          probeCalls += 1;
        },
      }),
    },
  });

  try {
    resetWorkbenchStore({
      ready: true,
      route: 'canvas',
      source: 'project',
      projectId: 'proj-cancel-exc',
      phytoryWorkspaceId: 'ws-ext-uninit',
      phytorySnapshot: uninitializedSnap,
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      projectRecovery: null,
      nodes: excerptNode,
      edges: [],
    });

    coordinator.start();
    await flushMicrotasks(10);

    const cancelResult = await persistSourceExcerptWithPhytoryGate(
      'proj-cancel-exc',
      'ws-ext-uninit',
      {
        excerptId: 'exc-cancel-1',
        projectId: 'proj-cancel-exc',
        sourceNodeId: 'src-1',
        kind: 'text',
        content: 'Quoted external excerpt',
        provenance: { kind: 'md-text', sourceNodeId: 'src-1' },
        createdAt: new Date().toISOString(),
      },
      {
        ensurePhytoryInitialized: async () => ({ ok: false, status: 'cancelled' }),
      },
    );
    await flushMicrotasks(12);

    assert.equal(cancelResult.status, 'cancelled');
    assert.equal(excerptFlushCalls, 0, 'coordinator auto-flush must NOT run flushExcerpts on uninitialized external directory after cancel');
    assert.equal(importFlushCalls, 0, 'coordinator auto-flush must NOT run flushImportedCopies on uninitialized external directory');
    assert.equal(host.calls.persistExcerpt, 0, 'zero excerpts may be written to disk after cancel');
    assert.ok(probeCalls >= 1, 'read-only reference probe may still run safely');

    // Even if flushPendingExcerptsForProject is invoked later on an initialized workspace, a cancelled excerpt must not silently flush.
    const laterFlushed = await flushPendingExcerptsForProject('proj-cancel-exc', 'ws-ext-uninit', {
      nodes: useWorkbench.getState().nodes,
      host,
    });
    assert.equal(laterFlushed.size, 0, 'cancelled excerpt must not be re-flushed automatically');
    assert.equal(host.calls.persistExcerpt, 0);
  } finally {
    coordinator.dispose();
    resetWorkbenchStore();
  }
});

test('moveCanvasToWorkspace to an uninitialized external directory probes references read-only without flushing pending excerpts or imported copies into .phytory/ (ADR-0038)', async () => {
  const { probeWorkspaceReferencePaths } = await import('./materials/workspace-reference.ts');
  const host = createInMemoryMaterialsHost({
    workspaces: [
      { workspaceId: 'ws-origin-init', title: 'Origin Workspace', path: '/mem/origin' },
      { workspaceId: 'ws-target-uninit', title: 'External Uninit Repo', path: '/mem/target-uninit' },
    ],
  });
  host.seedFile('ws-target-uninit', 'data/sample.csv', 'a,b\n1,2\n');

  const envPort = createInMemoryHostEnvironmentPort();
  const bindings: Record<string, string | null> = { 'proj-move-uninit': 'ws-origin-init' };
  let excerptFlushCalls = 0;
  let importFlushCalls = 0;

  const graph = decodeGraph({
    nodes: [
      {
        id: 'n-ref',
        position: { x: 0, y: 0 },
        data: {
          kind: 'file',
          question: 'sample.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/sample.csv',
          workspacePathStatus: 'missing',
        },
      },
      {
        id: 'n-pending-import',
        position: { x: 240, y: 0 },
        data: {
          kind: 'file',
          question: 'external-drop.pdf',
          sourceOrigin: 'local-preview',
          workspacePathStatus: 'unmatched',
        },
      },
      {
        id: 'n-pending-excerpt',
        position: { x: 480, y: 0 },
        data: {
          kind: 'note',
          question: 'Pending excerpt',
          researchExcerpt: {
            version: 1,
            kind: 'md-text',
            sourceNodeId: 'n-ref',
            snapshotText: 'Pending excerpt',
            persistenceStatus: 'unbound',
          },
        },
      },
    ],
    edges: [],
  })!;

  const instance = createWorkbenchStore({
    coordinator: {
      host,
      hasHostBridge: () => true,
      env: envPort,
      resolveBoundWorkspace: (projectId) => bindings[projectId] ?? null,
      rememberWorkspace: (projectId, workspaceId) => {
        bindings[projectId] = workspaceId;
        envPort.events.emitWorkspaceBound({ projectId, workspaceId });
      },
      fetchSnapshot: async (workspaceId) => ({
        ...makeSnapshot(workspaceId, []),
        initialized: workspaceId === 'ws-origin-init',
      }),
      subscribeEvents: () => () => {},
      getFlushHandlers: async () => ({
        flushExcerpts: async () => {
          excerptFlushCalls += 1;
          return new Map([['n-pending-excerpt', '.phytory/runtime/excerpts/n-pending-excerpt.md']]);
        },
        flushImportedCopies: async () => {
          importFlushCalls += 1;
          return new Map([['n-pending-import', '.phytory/runtime/imports/external-drop.pdf']]);
        },
        probeReferences: (projectId, workspaceId, opts) => probeWorkspaceReferencePaths(projectId, workspaceId, {
          ...opts,
          nodes: instance.store.getState().nodes,
          host,
        }),
      }),
    },
  });

  try {
    instance.store.setState({
      ready: true,
      route: 'canvas',
      source: 'project',
      projectId: 'proj-move-uninit',
      phytoryWorkspaceId: 'ws-origin-init',
      phytorySnapshot: makeSnapshot('ws-origin-init', []),
      readOnly: false,
      recordPresentation: false,
      nodes: graph.nodes,
      edges: graph.edges,
    });

    instance.coordinator.start();
    await flushMicrotasks(10);
    // Reset counters from initial ws-origin-init mount
    excerptFlushCalls = 0;
    importFlushCalls = 0;

    const moveRes = await instance.coordinator.moveCanvasToWorkspace('proj-move-uninit', 'ws-target-uninit');
    await flushMicrotasks(10);

    assert.equal(moveRes.ok, true);
    assert.equal(moveRes.changed, true);
    assert.equal(moveRes.probed, true, 'read-only reference probe must still run on target workspace');
    assert.equal(excerptFlushCalls, 0, 'move to uninitialized external workspace must NOT flush excerpts to .phytory/');
    assert.equal(importFlushCalls, 0, 'move to uninitialized external workspace must NOT flush imported copies to .phytory/');
    assert.equal(host.calls.persistExcerpt, 0);
    assert.equal(host.calls.importExternalFile, 0);
    assert.equal(
      instance.store.getState().nodes.find((n) => n.id === 'n-ref')?.data.workspacePathStatus,
      'matched',
      'read-only reference probe must update matched status without touching disk',
    );
  } finally {
    instance.dispose();
  }
});
