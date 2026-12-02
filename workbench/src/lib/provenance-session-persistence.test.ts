import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { updateCanvasProject, useWorkbench } from '../store.ts';
import { addBranchReference, openBranchDraft, openFanInDraft } from './canvas-branch-references.ts';
import {
  sendDshTurn,
  SessionCarryBlockedError,
  syncDshTurnFromSession,
} from './dsh-canvas-session.ts';
import { createWorkbenchProject, loadProjectById, saveWorkbenchGraph } from './graph-storage.ts';
import { emptyHistory } from './history.ts';
import { decodeGraph } from './model.ts';

function installHostEnv(
  t: TestContext,
  options: {
    logBySession: Record<string, string>;
    onCreate?: () => Promise<string>;
    onFork?: (args: { sessionId: string; atSeq?: number }) => Promise<string>;
    submitRpcId?: string;
    statByPath?: Record<string, { exists: boolean; sha256?: string; size?: number }>;
    streamEvents?: (sessionId: string, opts?: { since?: number }) => Promise<unknown>;
    onLogFetch?: (sessionId: string) => void;
  },
) {
  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['indexedDB', 'localStorage', 'window', 'fetch']) {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const database = new Map<string, unknown>();
  const local = new Map<string, string>();
  let queue: Promise<void> = Promise.resolve();

  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {
      open: () => {
        const request = {
          result: {
            objectStoreNames: { contains: () => true },
            createObjectStore: () => ({}),
            transaction: () => {
              const writes = new Map<string, unknown>();
              const deleted = new Set<string>();
              const reqs: Array<() => void> = [];
              let active = false;
              const tx: Record<string, any> = {
                oncomplete: undefined,
                onerror: undefined,
                onabort: undefined,
                abort: () => {},
                objectStore: () => ({
                  transaction: tx,
                  get: (key: string) => {
                    const read: Record<string, any> = {};
                    const run = () => {
                      read.result = deleted.has(key)
                        ? undefined
                        : (writes.has(key) ? structuredClone(writes.get(key)) : structuredClone(database.get(key)));
                      read.onsuccess?.();
                    };
                    if (active) queueMicrotask(run);
                    else reqs.push(run);
                    return read;
                  },
                  put: (value: unknown, key: string) => {
                    deleted.delete(key);
                    writes.set(key, structuredClone(value));
                  },
                  delete: (key: string) => {
                    writes.delete(key);
                    deleted.add(key);
                  },
                }),
              };
              queue = queue.then(() => new Promise<void>(done => {
                active = true;
                for (const fn of reqs) queueMicrotask(fn);
                setImmediate(() => {
                  for (const [k, v] of writes) database.set(k, v);
                  for (const k of deleted) database.delete(k);
                  tx.oncomplete?.();
                  active = false;
                  done();
                });
              }));
              return tx;
            },
          },
          onsuccess: undefined as (() => void) | undefined,
          onupgradeneeded: undefined as (() => void) | undefined,
        };
        queueMicrotask(() => {
          request.onupgradeneeded?.();
          request.onsuccess?.();
        });
        return request;
      },
    },
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => { local.set(key, value); },
      removeItem: (key: string) => { local.delete(key); },
    },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: options.onCreate ?? (async () => 'sess-created-1'),
          ...(options.onFork ? { fork: options.onFork } : {}),
          ...(options.streamEvents ? { streamEvents: options.streamEvents } : {}),
          observe: async () => ({
            release: () => {},
            submit: async (_prompt: string, before: (id: string) => Promise<void>) => {
              await before(options.submitRpcId ?? 'rpc-1');
              return { accepted: true };
            },
          }),
        },
      },
    },
  });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : (input instanceof URL ? input.toString() : input.url);
    if (url.includes('/thoughtdag/api/materials/stat')) {
      const body = init?.body ? JSON.parse(String(init.body)) as { workspaceId?: string; paths?: string[] } : {};
      const paths = Array.isArray(body.paths) ? body.paths : [];
      return new Response(JSON.stringify({
        ok: true,
        workspaceId: body.workspaceId ?? 'ws-1',
        items: paths.map(p => ({
          path: p,
          exists: options.statByPath?.[p]?.exists ?? true,
          ...(options.statByPath?.[p]?.sha256 ? { sha256: options.statByPath[p].sha256 } : {}),
          ...(options.statByPath?.[p]?.size ? { size: options.statByPath[p].size } : {}),
        })),
      }), { status: 200 });
    }
    if (url.includes('/thoughtdag/api/materials/')) {
      return new Response(JSON.stringify({ ok: false, error: 'not mocked in test' }), { status: 404 });
    }
    // Reject incremental events route so polling falls back cleanly to full JSONL log fetch
    if (url.includes('/events')) {
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    }
    const matchedSession = Object.keys(options.logBySession).find(sid => url.includes(encodeURIComponent(sid)) || url.includes(sid));
    if (matchedSession) options.onLogFetch?.(matchedSession);
    const body = matchedSession ? options.logBySession[matchedSession] : '';
    return new Response(body, { status: 200 });
  }) as typeof fetch;

  t.after(() => {
    for (const [key, desc] of savedGlobals) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
}

async function waitForTurnState(nodeId: string, expected: string): Promise<void> {
  for (let i = 0; i < 120; i += 1) {
    if (useWorkbench.getState().nodes.find(n => n.id === nodeId)?.data.dshTurnState === expected) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test('sendDshTurn freezes turnProvenance (with fresh fileVersion + inline @path) and persists turn-scoped toolReadReceipt on completion', async t => {
  const multiTurnLog = [
    { type: 'session', id: 'sess-carry-persist', cwd: '/repo/lab' },
    // Turn 1 (parent) read parent-only.csv — MUST NOT leak into Turn 2 receipt!
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'm1', source: { kind: 'user', rpcId: 'rpc-parent' }, content: '父问题' } },
    { type: 'tool/call', seq: 3, data: { callId: 'c-parent', name: 'read', arguments: JSON.stringify({ file_path: '/repo/lab/data/parent-only.csv' }) } },
    { type: 'tool/result', seq: 4, data: { message: { source: { kind: 'tool', callId: 'c-parent' }, isError: false, content: [{ type: 'text', text: '1: x' }] } } },
    { type: 'assistant/message', seq: 5, data: { message: { id: 'a1', content: '父回答' } } },
    { type: 'turn/end', seq: 6, data: { turn: 1, reason: { kind: 'completed' } } },
    // Turn 2 (child) reads docs/protocol.pdf, fails bash, writes reports/check.md
    { type: 'turn/start', seq: 7, data: { turn: 2 } },
    { type: 'user/message', seq: 8, data: { id: 'm2', source: { kind: 'user', rpcId: 'rpc-child-2' }, content: '子问题' } },
    { type: 'tool/call', seq: 9, data: { callId: 'c-read-proto', name: 'read', arguments: JSON.stringify({ file_path: '/repo/lab/docs/protocol.md', offset: 5, limit: 20 }) } },
    { type: 'tool/result', seq: 10, data: { message: { source: { kind: 'tool', callId: 'c-read-proto' }, isError: false, content: [{ type: 'text', text: '5: # Protocol\n24: end' }] }, meta: { path: '/repo/lab/docs/protocol.md', offset: 5, lines: [{ number: 5, text: '# Protocol' }, { number: 24, text: 'end' }], totalLines: 100 } } },
    { type: 'tool/call', seq: 11, data: { callId: 'c-bash-err', name: 'bash', arguments: JSON.stringify({ command: 'python3 scripts/verify.py' }) } },
    { type: 'tool/result', seq: 12, data: { message: { source: { kind: 'tool', callId: 'c-bash-err' }, isError: true, content: [{ type: 'text', text: 'ModuleNotFoundError' }] } } },
    { type: 'tool/call', seq: 13, data: { callId: 'c-write-out', name: 'write', arguments: JSON.stringify({ file_path: '/repo/lab/reports/check.md', content: 'ok' }) } },
    { type: 'tool/result', seq: 14, data: { message: { source: { kind: 'tool', callId: 'c-write-out' }, isError: false, content: [{ type: 'text', text: 'Wrote file' }] } } },
    { type: 'assistant/message', seq: 15, data: { message: { id: 'a2', content: '已核对，无内联角标输出。' } } },
    { type: 'turn/end', seq: 16, data: { turn: 2, reason: { kind: 'completed' } } },
  ].map(ev => JSON.stringify(ev)).join('\n');

  const freshSha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
  installHostEnv(t, {
    logBySession: { 'sess-carry-persist': multiTurnLog },
    submitRpcId: 'rpc-child-2',
    statByPath: { 'docs/protocol.md': { exists: true, sha256: freshSha, size: 1024 } },
  });

  const projectId = await createWorkbenchProject('Slice2 持久化测试');
  const graph = decodeGraph({
    nodes: [
      {
        id: 'parent',
        data: {
          kind: 'thought',
          question: '父主线问题',
          response: '父结论',
          dshSessionId: 'sess-carry-persist',
          dshPreset: 'standard',
          dshTurnSeq: 6,
        },
      },
      {
        id: 'cite-node',
        data: {
          kind: 'thought',
          question: '对照节点问题',
          response: '对照节点输出',
          academicArtifacts: [{ kind: 'report', workspace_path: 'reports/baseline.md' }],
        },
      },
      {
        id: 'doc-proto',
        data: {
          kind: 'file',
          question: 'protocol.md',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'docs/protocol.md',
          workspacePathStatus: 'matched',
          fileVersion: 'old-version-0000',
          structuralRange: { pageRanges: [{ start: 1, end: 3 }] },
          materialPreview: { kind: 'markdown', title: 'protocol.md', size: 1024 },
        },
      },
    ],
    edges: [],
  })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Slice2 持久化测试', ...graph }, graph);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName: 'Slice2 持久化测试',
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    phytoryWorkspaceId: 'ws-slice2',
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    revision: 0,
  });

  const childId = openBranchDraft('parent', { initialGoal: '请结合 @docs/protocol.md 和 @scripts/verify.py 复核对照节点' });
  addBranchReference(childId, 'cite-node');
  addBranchReference(childId, 'doc-proto');
  const cur = useWorkbench.getState();
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Slice2 持久化测试', nodes: cur.nodes, edges: cur.edges }, graph);

  await sendDshTurn(childId, '请结合 @docs/protocol.md 和 @scripts/verify.py 复核对照节点', { preset: 'standard' });
  await waitForTurnState(childId, 'completed');

  const reloaded = await loadProjectById(projectId);
  assert.equal(reloaded.error, null);
  const child = reloaded.graph.nodes.find(n => n.id === childId)!;
  assert.ok(child.data.turnProvenance, 'turnProvenance must be persisted');
  assert.equal(child.data.turnProvenance.strategyKind, 'continue');
  assert.equal(child.data.turnProvenance.carryParentNodeId, 'parent');
  assert.equal(child.data.turnProvenance.carryParentSessionId, 'sess-carry-persist');
  assert.deepEqual(
    child.data.turnProvenance.nodes.map(n => [n.nodeId, n.passMode]),
    [
      ['parent', 'session-carry'],
      ['cite-node', 'output-citation'],
      ['doc-proto', 'output-citation'],
    ],
  );
  // Freshly probed sha256 from prepareResearchSubmission must be frozen in snapshot!
  const docNodeSnap = child.data.turnProvenance.nodes.find(n => n.nodeId === 'doc-proto')!;
  assert.equal(docNodeSnap.fileVersion, freshSha);
  const docMatSnap = child.data.turnProvenance.materials.find(m => m.nodeId === 'doc-proto')!;
  assert.equal(docMatSnap.kind, 'file-ref');
  if (docMatSnap.kind === 'file-ref') {
    assert.equal(docMatSnap.version, freshSha);
    assert.deepEqual(docMatSnap.structuralRange, { pageRanges: [{ start: 1, end: 3 }] });
  }
  assert.deepEqual(child.data.turnProvenance.inlineWorkspaceMentions, [
    { path: 'docs/protocol.md', isDirectory: false, shortCode: 'S1', mountedNodeId: 'doc-proto', fileVersion: freshSha },
    { path: 'scripts/verify.py', isDirectory: false, shortCode: 'M1' },
  ]);

  // Tool-Read Receipt persisted and strictly scoped to Turn 2 (no parent-only.csv leak!)
  assert.ok(child.data.toolReadReceipt, 'toolReadReceipt must be persisted on completion');
  assert.equal(child.data.toolReadReceipt.sessionId, 'sess-carry-persist');
  assert.equal(child.data.toolReadReceipt.turn, 2);
  assert.equal(child.data.toolReadReceipt.entries.length, 3);
  assert.equal(child.data.toolReadReceipt.entries[0].kind, 'file-read');
  assert.equal(child.data.toolReadReceipt.entries[0].path, 'docs/protocol.md');
  assert.equal(child.data.toolReadReceipt.entries[0].status, 'ok');
  assert.deepEqual(child.data.toolReadReceipt.entries[0].lineRange, { start: 5, end: 24 });
  assert.equal(child.data.toolReadReceipt.entries[1].kind, 'command');
  assert.equal(child.data.toolReadReceipt.entries[1].status, 'error');
  assert.equal(child.data.toolReadReceipt.entries[2].kind, 'artifact-write');
  assert.equal(child.data.toolReadReceipt.entries[2].path, 'reports/check.md');
  assert.equal(child.data.toolReadReceipt.entries[2].status, 'ok');
});

test('output-citation fan-in with zero tools persists empty receipt, syncDshTurnFromSession persists receipt, and blocked fork clears stale provenance', async t => {
  const noToolLog = [
    { type: 'session', id: 'sess-fanin-1', cwd: '/repo/lab' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'm1', source: { kind: 'user', rpcId: 'rpc-fanin' }, content: '综合对比' } },
    { type: 'assistant/message', seq: 3, data: { message: { id: 'a1', content: '纯推理对比回答，无任何工具调用。' } } },
    { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map(ev => JSON.stringify(ev)).join('\n');

  const syncLog = [
    { type: 'session', id: 'sess-sync-1', cwd: '/repo/lab' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'ms1', source: { kind: 'user', rpcId: 'rpc-sync-old' }, content: '旧回合' } },
    { type: 'tool/call', seq: 3, data: { callId: 'c-old', name: 'read', arguments: JSON.stringify({ file_path: 'data/old.csv' }) } },
    { type: 'tool/result', seq: 4, data: { message: { source: { kind: 'tool', callId: 'c-old' }, isError: false, content: [{ type: 'text', text: '1: old' }] } } },
    { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', seq: 6, data: { turn: 2 } },
    { type: 'user/message', seq: 7, data: { id: 'ms2', source: { kind: 'user', rpcId: 'rpc-sync-2' }, content: '手动同步回合' } },
    { type: 'tool/call', seq: 8, data: { callId: 'c-sync-read', name: 'read', arguments: JSON.stringify({ file_path: '/repo/lab/data/fresh.csv' }) } },
    { type: 'tool/result', seq: 9, data: { message: { source: { kind: 'tool', callId: 'c-sync-read' }, isError: false, content: [{ type: 'text', text: '1: fresh' }] } } },
    { type: 'assistant/message', seq: 10, data: { message: { id: 'as2', content: '同步完成的回答' } } },
    { type: 'turn/end', seq: 11, data: { turn: 2, reason: { kind: 'completed' } } },
  ].map(ev => JSON.stringify(ev)).join('\n');

  installHostEnv(t, {
    logBySession: {
      'sess-fanin-1': noToolLog,
      'sess-sync-1': syncLog,
    },
    onCreate: async () => 'sess-fanin-1',
    onFork: async () => { throw new Error('fork unavailable'); },
    submitRpcId: 'rpc-fanin',
  });

  const projectId = await createWorkbenchProject('Slice2 汇聚与同步测试');
  const graph = decodeGraph({
    nodes: [
      { id: 'n-a', data: { kind: 'thought', question: '假说 A', response: '结果 A', dshSessionId: 'sess-a', dshPreset: 'standard', dshTurnSeq: 4 } },
      { id: 'n-b', data: { kind: 'thought', question: '假说 B', response: '结果 B', dshSessionId: 'sess-b', dshPreset: 'standard', dshTurnSeq: 4 } },
      { id: 'n-sib', data: { kind: 'thought', question: '占用首子', response: '已完成', dshSessionId: 'sess-a', dshPreset: 'standard', dshTurnState: 'completed' } },
      {
        id: 'n-sync',
        data: {
          kind: 'thought',
          question: '待手动同步节点',
          response: '',
          dshSessionId: 'sess-sync-1',
          dshPreset: 'standard',
          dshTurnState: 'error',
          dshTurnError: '轮询超时',
          importTurn: 2,
        },
      },
    ],
    edges: [
      { id: 'e-a-sib', source: 'n-a', target: 'n-sib', data: { contextPassMode: 'session-carry' } },
    ],
  })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Slice2 汇聚与同步测试', ...graph }, graph);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName: 'Slice2 汇聚与同步测试',
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    revision: 0,
  });

  // 1) Output Citation fan-in with zero tools -> honest empty receipt entries
  const fanInId = openFanInDraft(['n-a', 'n-b']);
  const cur1 = useWorkbench.getState();
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Slice2 汇聚与同步测试', nodes: cur1.nodes, edges: cur1.edges }, graph);
  await sendDshTurn(fanInId, '请对比假说 A 与 B', { preset: 'standard' });
  await waitForTurnState(fanInId, 'completed');

  const fanInNode = useWorkbench.getState().nodes.find(n => n.id === fanInId)!;
  assert.equal(fanInNode.data.turnProvenance?.strategyKind, 'create');
  assert.equal(fanInNode.data.turnProvenance?.carryParentNodeId, undefined);
  assert.deepEqual(fanInNode.data.turnProvenance?.nodes.map(n => n.nodeId), ['n-a', 'n-b']);
  assert.ok(fanInNode.data.toolReadReceipt);
  assert.deepEqual(fanInNode.data.toolReadReceipt.entries, []);

  // 2) Manual syncDshTurnFromSession persists turn-2 scoped receipt (no turn-1 old.csv leak)
  const syncStatus = await syncDshTurnFromSession('n-sync');
  assert.equal(syncStatus, 'completed');
  const syncedNode = useWorkbench.getState().nodes.find(n => n.id === 'n-sync')!;
  assert.ok(syncedNode.data.toolReadReceipt);
  assert.equal(syncedNode.data.toolReadReceipt.turn, 2);
  assert.deepEqual(
    syncedNode.data.toolReadReceipt.entries.map(e => ({ kind: e.kind, path: e.path, status: e.status })),
    [{ kind: 'file-read', path: 'data/fresh.csv', status: 'ok' }],
  );

  // 3) Blocked fork failure must clear turnProvenance back to undefined
  const blockedId = openBranchDraft('n-a', { initialGoal: '分叉失败草稿' });
  const cur2 = useWorkbench.getState();
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Slice2 汇聚与同步测试', nodes: cur2.nodes, edges: cur2.edges }, graph);
  await assert.rejects(
    sendDshTurn(blockedId, '分叉失败草稿', { preset: 'standard' }),
    (err: unknown) => err instanceof SessionCarryBlockedError,
  );
  const blockedNode = useWorkbench.getState().nodes.find(n => n.id === blockedId)!;
  assert.equal(blockedNode.data.turnProvenance, undefined);
});

test('sendDshTurn with resumeSessionId preserves frozen turnProvenance, shortCodeIndex, and existing edge contextPassMode on output-citation fan-in and file-wired turns', async t => {
  const resumeLog = [
    { type: 'session', id: 'sess-err-fanin', cwd: '/repo/lab' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'm1', source: { kind: 'user', rpcId: 'rpc-orig-failed' }, content: '初始提问' } },
    { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'error', message: 'rate_limit' } } },
    { type: 'turn/start', seq: 4, data: { turn: 2 } },
    { type: 'user/message', seq: 5, data: { id: 'm2', source: { kind: 'user', rpcId: 'rpc-resume-ok' }, content: '继续' } },
    { type: 'tool/call', seq: 6, data: { callId: 'c-res-read', name: 'read', arguments: JSON.stringify({ file_path: 'docs/assay.pdf' }) } },
    { type: 'tool/result', seq: 7, data: { message: { source: { kind: 'tool', callId: 'c-res-read' }, isError: false, content: [{ type: 'text', text: '1: ok' }] } } },
    { type: 'assistant/message', seq: 8, data: { message: { id: 'a2', content: '接续完成，引用 [N1]、[N2] 和 [S1]。' } } },
    { type: 'turn/end', seq: 9, data: { turn: 2, reason: { kind: 'completed' } } },
  ].map(ev => JSON.stringify(ev)).join('\n');

  installHostEnv(t, {
    logBySession: { 'sess-err-fanin': resumeLog },
    submitRpcId: 'rpc-resume-ok',
  });

  const frozenProvenance = {
    version: 1 as const,
    capturedAt: '2026-12-02T06:00:00.000Z',
    strategyKind: 'create' as const,
    nodes: [
      { nodeId: 'src-a', passMode: 'output-citation' as const, title: '来源 A', kind: 'thought' as const, shortCode: 'N1' },
      { nodeId: 'src-b', passMode: 'output-citation' as const, title: '来源 B', kind: 'thought' as const, shortCode: 'N2' },
      { nodeId: 'doc-1', passMode: 'output-citation' as const, title: 'assay.pdf', kind: 'file' as const, fileVersion: 'sha-assay-v1', shortCode: 'S1' },
    ],
    materials: [
      {
        kind: 'file-ref' as const,
        nodeId: 'doc-1',
        name: 'assay.pdf',
        mention: '@docs/assay.pdf',
        summary: 'PDF (8 pages)',
        resolvedPath: 'docs/assay.pdf',
        pathStatus: 'matched' as const,
        isDirectory: false,
        selectedColumns: [],
        materialKind: 'pdf' as const,
        pageCount: 8,
        version: 'sha-assay-v1',
      },
    ],
    inlineWorkspaceMentions: [
      { path: 'data/raw.csv', isDirectory: false, shortCode: 'M1' },
    ],
    shortCodeIndex: [
      { code: 'N1', kind: 'node' as const, nodeId: 'src-a', label: '来源 A' },
      { code: 'N2', kind: 'node' as const, nodeId: 'src-b', label: '来源 B' },
      { code: 'S1', kind: 'source' as const, nodeId: 'doc-1', label: 'assay.pdf', workspacePath: 'docs/assay.pdf', bounds: { pageCount: 8 }, fileVersion: 'sha-assay-v1', sourceKind: 'pdf' as const },
      { code: 'M1', kind: 'mention' as const, label: 'data/raw.csv', workspacePath: 'data/raw.csv' },
    ],
  };

  const projectId = await createWorkbenchProject('Resume Provenance Guard');
  const graph = decodeGraph({
    nodes: [
      { id: 'src-a', data: { kind: 'thought', question: '来源 A', response: '回答 A', dshSessionId: 'sess-src-a', dshPreset: 'standard' } },
      { id: 'src-b', data: { kind: 'thought', question: '来源 B', response: '回答 B', dshSessionId: 'sess-src-b', dshPreset: 'standard' } },
      { id: 'doc-1', data: { kind: 'file', question: 'assay.pdf', workspacePath: 'docs/assay.pdf', sourceOrigin: 'workspace-ref', workspacePathStatus: 'matched', fileVersion: 'sha-assay-v1' } },
      {
        id: 'n-errored-fanin',
        data: {
          kind: 'thought',
          question: '综合比较来源 A、来源 B 与 @data/raw.csv',
          response: '',
          dshSessionId: 'sess-err-fanin',
          dshPreset: 'standard',
          dshTurnState: 'error',
          dshTurnError: 'rate_limit',
          turnProvenance: frozenProvenance,
        },
      },
    ],
    edges: [
      // Even without isCrossLink: true, an output-citation edge (and any existing edge on resume) MUST NOT be rewritten to session-carry
      { id: 'e-src-a', source: 'src-a', target: 'n-errored-fanin', data: { contextOrder: 0, contextPassMode: 'output-citation' } },
      { id: 'e-src-b', source: 'src-b', target: 'n-errored-fanin', data: { contextOrder: 1, contextPassMode: 'output-citation' } },
      { id: 'e-doc-1', source: 'doc-1', target: 'n-errored-fanin', data: { contextOrder: 2, contextPassMode: 'output-citation' } },
    ],
  })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Resume Provenance Guard', ...graph }, graph);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName: 'Resume Provenance Guard',
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    revision: 0,
  });

  await sendDshTurn(
    'n-errored-fanin',
    '请基于当前会话已完成的工具调用与中间结果直接继续并给出完整结论。',
    {
      preset: 'standard',
      resumeSessionId: 'sess-err-fanin',
      preserveQuestion: true,
    },
  );
  await waitForTurnState('n-errored-fanin', 'completed');

  const reloaded = await loadProjectById(projectId);
  assert.equal(reloaded.error, null);
  const resumedNode = reloaded.graph.nodes.find(n => n.id === 'n-errored-fanin')!;
  assert.equal(resumedNode.data.question, '综合比较来源 A、来源 B 与 @data/raw.csv');
  assert.deepEqual(resumedNode.data.turnProvenance, frozenProvenance);
  assert.equal((resumedNode.data.turnProvenance as { carryParentNodeId?: string } | undefined)?.carryParentNodeId, undefined);
  assert.equal(resumedNode.data.turnProvenance?.strategyKind, 'create');

  // Every incoming edge keeps its original contextPassMode ('output-citation')
  const edgeA = reloaded.graph.edges.find(e => e.id === 'e-src-a')!;
  const edgeB = reloaded.graph.edges.find(e => e.id === 'e-src-b')!;
  const edgeDoc = reloaded.graph.edges.find(e => e.id === 'e-doc-1')!;
  assert.equal(edgeA.data.contextPassMode, 'output-citation');
  assert.equal(edgeB.data.contextPassMode, 'output-citation');
  assert.equal(edgeDoc.data.contextPassMode, 'output-citation');

  // Tool-read receipt from the resumed completed turn is persisted
  assert.ok(resumedNode.data.toolReadReceipt);
  assert.equal(resumedNode.data.toolReadReceipt.entries.length, 1);
  assert.equal(resumedNode.data.toolReadReceipt.entries[0].path, 'docs/assay.pdf');
});

test('pollCompletion decodes incremental streamEvents batches (including header-only first tick) and resets cleanly on fallback to full log', async t => {
  let streamTick = 0;
  let logFetches = 0;
  const header = { type: 'session', id: 'sess-inc-stream', cwd: '/repo/lab' };
  const batch1 = [
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'mu1', source: { kind: 'user', rpcId: 'rpc-inc-1' }, content: '增量读取' } },
    { type: 'step/start', seq: 3, data: {} },
    { type: 'tool/call', seq: 4, data: { callId: 'c-inc-1', name: 'read', arguments: JSON.stringify({ file_path: '/repo/lab/data/inc.csv' }) } },
  ];
  const batch2 = [
    { type: 'tool/result', seq: 5, data: { message: { toolCallId: 'c-inc-1', isError: false, content: [{ type: 'text', text: '1: ok' }] } } },
    { type: 'assistant/message', seq: 6, data: { message: { id: 'ma1', content: '增量流完成。' } } },
    { type: 'turn/end', seq: 7, data: { turn: 1, reason: { kind: 'completed' } } },
  ];

  // Second session tests fallback after initial incremental tick
  let fallbackTick = 0;
  const fallbackEvents = [
    { type: 'session', id: 'sess-inc-fallback', cwd: '/repo/lab' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'mf1', source: { kind: 'user', rpcId: 'rpc-fb-1' }, content: '回退读取' } },
    { type: 'tool/call', seq: 3, data: { callId: 'c-fb-1', name: 'read', arguments: JSON.stringify({ file_path: '/repo/lab/data/fb.csv' }) } },
    { type: 'tool/result', seq: 4, data: { message: { source: { kind: 'tool', callId: 'c-fb-1' }, isError: false, content: [{ type: 'text', text: '1: fb' }] } } },
    { type: 'assistant/message', seq: 5, data: { message: { id: 'maf1', content: '回退完成。' } } },
    { type: 'turn/end', seq: 6, data: { turn: 1, reason: { kind: 'completed' } } },
  ];

  let nextCreateId = 'sess-inc-stream';
  let activeRpc = 'rpc-inc-1';
  installHostEnv(t, {
    logBySession: {
      'sess-inc-fallback': fallbackEvents.map((e) => JSON.stringify(e)).join('\n'),
    },
    onCreate: async () => nextCreateId,
    submitRpcId: activeRpc,
    onLogFetch: () => { logFetches += 1; },
    streamEvents: async (sid) => {
      if (sid === 'sess-inc-stream') {
        streamTick += 1;
        if (streamTick === 1) {
          return { ok: true, sessionId: sid, header, events: [], nextSeq: 0, totalTokens: 0, smartZone: 'normal' };
        }
        if (streamTick === 2) {
          return { ok: true, sessionId: sid, events: batch1, nextSeq: 4, totalTokens: 400, smartZone: 'normal' };
        }
        return { ok: true, sessionId: sid, events: batch2, nextSeq: 7, totalTokens: 1650, smartZone: 'normal' };
      }
      fallbackTick += 1;
      if (fallbackTick === 1) {
        return { ok: true, sessionId: sid, header: fallbackEvents[0], events: fallbackEvents.slice(1, 4), nextSeq: 3, totalTokens: 0, smartZone: 'normal' };
      }
      return { ok: false, status: 404, events: [], nextSeq: 3, totalTokens: 0, smartZone: 'normal' };
    },
  });

  const projectId = await createWorkbenchProject('Incremental Poll');
  const graph = decodeGraph({ nodes: [], edges: [] })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: 'Incremental Poll', ...graph }, graph);
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName: 'Incremental Poll',
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    revision: 0,
  });

  const n1Id = 'n-inc-1';
  await updateCanvasProject(projectId, (g) => ({
    ...g,
    nodes: [
      ...g.nodes,
      ...decodeGraph({
        nodes: [
          { id: n1Id, data: { kind: 'thought', question: '增量读取', response: '', dshPreset: 'standard', dshTurnState: 'draft' } },
          { id: 'n-fb-1', data: { kind: 'thought', question: '回退读取', response: '', dshPreset: 'standard', dshTurnState: 'draft' } },
        ],
        edges: [],
      })!.nodes,
    ],
  }));

  await sendDshTurn(n1Id, '增量读取', { preset: 'standard' });
  await waitForTurnState(n1Id, 'completed');
  const n1 = useWorkbench.getState().nodes.find((n) => n.id === n1Id)!;
  assert.equal(logFetches, 0);
  assert.equal(n1.data.response, '增量流完成。');
  assert.equal(n1.data.tokenCount, 1650);
  assert.equal(n1.data.toolReadReceipt?.entries.length, 1);
  assert.equal(n1.data.toolReadReceipt?.entries[0].path, 'data/inc.csv');

  // Now run fallback session: tick 1 incremental -> tick 2 404 fallback to full log
  nextCreateId = 'sess-inc-fallback';
  activeRpc = 'rpc-fb-1';
  // Update submitRpcId via window hook directly for second turn
  const host = (globalThis as { window: { __dshThoughtDagHost: { canvasExecution: { observe: unknown } } } }).window.__dshThoughtDagHost;
  host.canvasExecution.observe = async () => ({
    release: () => {},
    submit: async (_prompt: string, before: (id: string) => Promise<void>) => {
      await before('rpc-fb-1');
      return { accepted: true };
    },
  });
  await sendDshTurn('n-fb-1', '回退读取', { preset: 'standard' });
  await waitForTurnState('n-fb-1', 'completed');
  const nFb = useWorkbench.getState().nodes.find((n) => n.id === 'n-fb-1')!;
  assert.ok(logFetches >= 1);
  assert.equal(nFb.data.response, '回退完成。');
  assert.equal(nFb.data.toolReadReceipt?.entries.length, 1);
  assert.equal(nFb.data.toolReadReceipt?.entries[0].path, 'data/fb.csv');
});
