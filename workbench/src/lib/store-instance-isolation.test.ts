import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createWorkbenchStore, useWorkbench } from '../store.ts';
import { convertTriageWorkItemToDiagnostic } from './canvas-node-actions.ts';
import { createCanvasTitleOrchestrator } from './canvas-title-orchestrator.ts';
import { createInMemoryHostTurnPort } from './host-turn-runtime.ts';
import { decodeGraph } from './model.ts';
import { workItemNodeId } from './phytory-projection.ts';
import { setSessionCopyTarget } from './session-copies.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));

function makeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
    map,
  };
}

function makeFakeIntervalPool() {
  let nextId = 1;
  const active = new Map<number, { fn: () => void; ms: number }>();
  const setIntervalImpl = ((fn: () => void, ms: number) => {
    const id = nextId++;
    active.set(id, { fn, ms });
    return id as unknown as ReturnType<typeof globalThis.setInterval>;
  }) as unknown as typeof globalThis.setInterval;
  const clearIntervalImpl = ((handle: ReturnType<typeof globalThis.setInterval>) => {
    active.delete(handle as unknown as number);
  }) as unknown as typeof globalThis.clearInterval;
  return { active, setIntervalImpl, clearIntervalImpl };
}

test('two createWorkbenchStore() instances keep title action handlers completely isolated', async () => {
  const storeA = createWorkbenchStore();
  const storeB = createWorkbenchStore();
  try {
    const callsA: string[] = [];
    const callsB: string[] = [];

    const seedState = (projectId: string) => ({
      ready: true,
      source: 'project' as const,
      readOnly: false,
      switchingProject: false,
      recordPresentation: false,
      projectRecovery: null,
      projectId,
      projectName: '未命名画布',
      nodes: decodeGraph({
        nodes: [{ id: 'n1', data: { kind: 'thought', question: '测试隔离标题问题', response: '回答内容' } }],
        edges: [],
      })!.nodes,
      edges: [],
    });

    storeA.store.setState(seedState('proj-a'));
    storeB.store.setState(seedState('proj-b'));

    const unregA = storeA.registerTitleActionHandlers({
      regenerateCanvasTitle: async (pid) => { callsA.push(`canvas:${pid}`); return true; },
      regenerateNodeTitle: async (nid) => { callsA.push(`node:${nid}`); return true; },
    });
    const unregB = storeB.registerTitleActionHandlers({
      regenerateCanvasTitle: async (pid) => { callsB.push(`canvas:${pid}`); return true; },
      regenerateNodeTitle: async (nid) => { callsB.push(`node:${nid}`); return true; },
    });

    // Triggering on A never invokes B, and vice versa
    assert.equal(await storeA.store.getState().regenerateCanvasTitle('proj-a'), true);
    assert.equal(await storeA.store.getState().regenerateNodeTitle('n1'), true);
    assert.deepEqual(callsA, ['canvas:proj-a', 'node:n1']);
    assert.deepEqual(callsB, []);

    assert.equal(await storeB.store.getState().regenerateCanvasTitle('proj-b'), true);
    assert.deepEqual(callsB, ['canvas:proj-b']);
    assert.deepEqual(callsA, ['canvas:proj-a', 'node:n1']);

    // Unregistering or disposing A does not clobber B's registered handlers
    unregA();
    assert.equal(storeA.getTitleActionHandlers().regenerateCanvasTitle, undefined);
    assert.equal(typeof storeB.getTitleActionHandlers().regenerateCanvasTitle, 'function');

    // Orchestrator attached to storeA binds ONLY to storeA
    const orchestratorA = createCanvasTitleOrchestrator({
      store: storeA.store,
      client: {
        requestCanvasTitle: async () => ({ ok: true, action: 'rename', title: 'A专属标题', source: 'auto', status: 'renamed', reason: 'llm', durationMs: 1 }),
        requestNodeTitle: async () => ({ ok: true, title: '节点A', source: 'auto', status: 'renamed', reason: 'llm', durationMs: 1 }),
        requestFrameTitle: async () => ({ ok: true, title: '区域A', source: 'auto', status: 'renamed', reason: 'llm', durationMs: 1 }),
        fetchAuditSummary: async () => ({ ok: false, offline: false, error: 'stub' }),
      },
      listProjects: async () => [],
      loadProject: async () => ({ graph: { source: 'project', projectId: 'proj-a', nodes: [], edges: [] }, decoded: null, error: null }),
    });
    orchestratorA.start();
    assert.equal(typeof storeA.getTitleActionHandlers().regenerateCanvasTitle, 'function');
    // storeB still invokes its own custom handler, not orchestratorA
    await storeB.store.getState().regenerateCanvasTitle('proj-b');
    assert.deepEqual(callsB, ['canvas:proj-b', 'canvas:proj-b']);

    orchestratorA.stop();
    unregB();
  } finally {
    storeA.dispose();
    storeB.dispose();
  }
});

test('two createWorkbenchStore() instances isolate session-copy state and dispose() stops all setInterval timers cleanly', async () => {
  const poolA = makeFakeIntervalPool();
  const poolB = makeFakeIntervalPool();
  const storageA = makeStorage();
  const storageB = makeStorage();
  const hostPortA = createInMemoryHostTurnPort();
  const hostPortB = createInMemoryHostTurnPort();

  const jsonl = [
    { type: 'user/message', data: { id: 'u1', content: '隔离复制问题' } },
    { type: 'assistant/message', data: { message: { content: '隔离复制回答' } } },
    { type: 'turn/end', data: {} },
  ].map(row => JSON.stringify(row)).join('\n');
  hostPortA.setSessionLog('sess-a', jsonl);
  hostPortB.setSessionLog('sess-b', jsonl);

  setSessionCopyTarget(storageA, 'proj-a', 'sess-a', true);
  setSessionCopyTarget(storageB, 'proj-b', 'sess-b', true);

  const inMemoryPersistence = (projectId: string) => ({
    updatePersistedProject: async (
      pid: string,
      transform: (graph: { source: 'project'; projectId: string; nodes: []; edges: [] }) => unknown,
    ) => {
      if (pid !== projectId) return false;
      const next = transform({ source: 'project', projectId, nodes: [], edges: [] });
      return next !== null;
    },
  });

  const storeA = createWorkbenchStore({
    persistence: inMemoryPersistence('proj-a') as never,
    hostTurnPort: hostPortA,
    sessionCopies: {
      storage: () => storageA,
      setIntervalImpl: poolA.setIntervalImpl,
      clearIntervalImpl: poolA.clearIntervalImpl,
      pollIntervalMs: 2_000,
    },
  });
  const storeB = createWorkbenchStore({
    persistence: inMemoryPersistence('proj-b') as never,
    hostTurnPort: hostPortB,
    sessionCopies: {
      storage: () => storageB,
      setIntervalImpl: poolB.setIntervalImpl,
      clearIntervalImpl: poolB.clearIntervalImpl,
      pollIntervalMs: 2_000,
    },
  });

  storeA.store.setState({
    ready: true,
    source: 'project',
    projectId: 'proj-a',
    readOnly: false,
    projectRecovery: null,
    switchingProject: false,
    nodes: [],
    edges: [],
  });
  storeB.store.setState({
    ready: true,
    source: 'project',
    projectId: 'proj-b',
    readOnly: false,
    projectRecovery: null,
    switchingProject: false,
    nodes: [],
    edges: [],
  });

  // Instance-scoped visit & imported title hints never leak across instances
  storeA.sessionCopies.beginVisit({ projectId: 'proj-a', sessionId: 'sess-a', turn: 1 });
  storeA.store.getState().rememberImportedSessionTitle('proj-a', '外部会话A标题');
  assert.equal(storeA.sessionCopies.currentVisit()?.projectId, 'proj-a');
  assert.equal(storeB.sessionCopies.currentVisit(), null);
  assert.equal(storeA.store.getState().peekImportedSessionTitle('proj-a'), '外部会话A标题');
  assert.equal(storeB.store.getState().peekImportedSessionTitle('proj-a'), undefined);

  // Starting both registers one isolated polling timer per instance
  storeA.startSessionCopies();
  storeB.startSessionCopies();
  assert.equal(poolA.active.size, 1);
  assert.equal(poolB.active.size, 1);
  assert.equal(storeA.sessionCopies.isRunning(), true);
  assert.equal(storeB.sessionCopies.isRunning(), true);

  // Wait for initial refresh tick on A to copy via injected HostTurnRuntimePort
  await storeA.settleSessionCopies('sess-a');
  assert.equal(storeA.store.getState().nodes.length, 1);
  assert.equal(storeA.store.getState().nodes[0].data.question, '隔离复制问题');

  // probeSessionTurns & importSessionById also read strictly through the instance's injected hostTurnPort
  hostPortA.setSessionLog('sess-probe-only-a', [
    { type: 'user/message', data: { id: 'ua1', content: 'A实例探针问题' } },
    { type: 'assistant/message', data: { message: { content: 'A实例探针回答' } } },
    { type: 'turn/end', data: {} },
  ].map(row => JSON.stringify(row)).join('\n'));
  const importedA = await storeA.store.getState().importSessionById('sess-probe-only-a');
  assert.equal(importedA?.added, 1);
  assert.equal(storeA.store.getState().sessionProbe['sess-probe-only-a']?.turns, 1);
  const importedB = await storeB.store.getState().importSessionById('sess-probe-only-a');
  assert.equal(importedB?.added, 0, 'storeB must use its own hostTurnPort and never read storeA logs');
  await storeB.store.getState().probeSessionTurns('sess-probe-only-a');
  assert.equal(storeB.store.getState().sessionProbe['sess-probe-only-a']?.turns, 0);

  // Disposing A stops ONLY A's timer and clears A's state; B keeps running unaffected
  storeA.dispose();
  assert.equal(poolA.active.size, 0, 'dispose() must clear setInterval on storeA');
  assert.equal(storeA.sessionCopies.isRunning(), false);
  assert.equal(storeA.sessionCopies.currentVisit(), null);
  assert.equal(storeA.store.getState().peekImportedSessionTitle('proj-a'), undefined);
  assert.equal(poolB.active.size, 1, 'disposing storeA must not stop storeB polling');

  // Disposing B stops B's timer cleanly -> zero leaked intervals
  storeB.dispose();
  assert.equal(poolB.active.size, 0, 'dispose() must clear setInterval on storeB');
  assert.equal(storeB.sessionCopies.isRunning(), false);
});

test('convertTriageWorkItemToDiagnostic writes provenance edge onto injected storePort instead of global useWorkbench', async () => {
  const isolated = createWorkbenchStore();
  const prevGlobalEdges = useWorkbench.getState().edges;
  try {
    const triageNodeId = workItemNodeId('tri-iso-1');
    isolated.store.setState({
      ready: true,
      source: 'project',
      projectId: 'proj-iso-diag',
      readOnly: false,
      projectRecovery: null,
      switchingProject: false,
      recordPresentation: false,
      phytoryWorkspaceId: 'ws-iso',
      bindingEpoch: 1,
      nodes: decodeGraph({
        nodes: [{ id: triageNodeId, position: { x: 0, y: 0 }, data: { kind: 'thought', question: '接诊单节点' } }],
        edges: [],
      })!.nodes,
      edges: [],
    });

    const diagTargetNodeId = workItemNodeId('diag-iso-1');
    const result = await convertTriageWorkItemToDiagnostic(
      {
        nodeId: triageNodeId,
        item: { id: 'tri-iso-1', title: '异常卡顿', body: '复现步骤' },
        workspaceId: 'ws-iso',
      },
      {
        store: isolated.store,
        adoptWorkItemSnapshot: () => ({ ok: true, changed: false }),
        createDiagnosticLoop: async () => ({
          item: {
            id: 'diag-iso-1',
            schemaVersion: 1,
            kind: 'diagnostic',
            domain: 'execution',
            title: '诊断：异常卡顿',
            state: 'open',
            relativePath: '.phytory/work/diagnostics/diag-iso-1.md',
            slug: 'diag-iso-1',
            parentSlug: null,
            parentId: null,
            blockedBy: [],
            claimedBy: null,
            claimedAt: null,
            extensions: {},
            body: '复现步骤',
            etag: 'etag-d1',
            mtimeMs: 1,
          },
          snapshot: {
            schemaVersion: 1,
            workspaceId: 'ws-iso',
            workspacePath: '/tmp/ws-iso',
            initialized: true,
            isGitRepo: false,
            gitHead: null,
            hasGlossary: false,
            hasAdrDir: false,
            revision: 1,
            workItems: [],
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
          },
          redaction: { redactedCount: 0, matches: [] },
        }),
      },
    );

    assert.equal(result.ok, true);
    assert.equal(
      isolated.store.getState().edges.some(
        (e) => e.source === triageNodeId && e.target === diagTargetNodeId && e.data.edgeRole === 'provenance',
      ),
      true,
      'provenance edge must be written onto the injected store instance',
    );
    assert.deepEqual(useWorkbench.getState().edges, prevGlobalEdges, 'global useWorkbench must remain untouched');
  } finally {
    isolated.dispose();
  }
});

test('architectural invariants: retired shims deleted and session-associations has zero canvas-turn import cycle', () => {
  assert.equal(existsSync(resolve(LIB_DIR, 'session-copy-runtime.ts')), false, 'standalone session-copy-runtime.ts must be deleted');
  assert.equal(existsSync(resolve(LIB_DIR, 'phytory-draft-spawn.ts')), false, 'pass-through phytory-draft-spawn.ts shim must be deleted');
  assert.equal(existsSync(resolve(LIB_DIR, '../session/session-surface-intent.ts')), false, 'zero-importer session-surface-intent.ts shim must be deleted');
  const sessionAssociationsSrc = readFileSync(resolve(LIB_DIR, 'session-associations.ts'), 'utf8');
  assert.doesNotMatch(sessionAssociationsSrc, /from\s+['"]\.\/canvas-turn\b/, 'session-associations.ts must not import from canvas-turn');
  const titleActionsSrc = readFileSync(resolve(LIB_DIR, 'title-actions.ts'), 'utf8');
  assert.doesNotMatch(titleActionsSrc, /\blet\s+registeredHandlers\b/, 'title-actions.ts must not keep module-global registeredHandlers');
  const sessionAssocTestSrc = readFileSync(resolve(LIB_DIR, 'session-associations.test.ts'), 'utf8');
  assert.doesNotMatch(sessionAssocTestSrc, /\?reload=|\?acknowledgement=/, 'session-associations.test.ts must not use cache-busting dynamic import URLs');
});
