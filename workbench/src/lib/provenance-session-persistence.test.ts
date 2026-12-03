import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyCanvasDraftCommand } from './canvas-drafts.ts';
import {
  sendDshTurn,
  SessionCarryBlockedError,
  syncDshTurnFromSession,
} from './dsh-canvas-session.ts';
import { decodeGraph } from './model.ts';
import { createInMemoryTurnLifecycleEnv, type InMemoryTurnLifecycleEnv } from './thought-turn-test-adapters.ts';

async function waitForTurnState(
  env: InMemoryTurnLifecycleEnv,
  projectId: string,
  nodeId: string,
  expected: string,
): Promise<void> {
  for (let i = 0; i < 120; i += 1) {
    if (env.graph.getProjectGraph(projectId)?.nodes.find(n => n.id === nodeId)?.data.dshTurnState === expected) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(`Timed out waiting for ${nodeId} dshTurnState=${expected}`);
}

test('sendDshTurn freezes turnProvenance (with fresh fileVersion + inline @path) and persists turn-scoped toolReadReceipt on completion', async () => {
  const multiTurnLog = [
    { type: 'session', id: 'sess-carry-persist', cwd: '/repo/lab' },
    // Turn 1 (parent) read parent-only.csv — MUST NOT leak into Turn 2 receipt!
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'm1', source: { kind: 'user', rpcId: 'rpc-parent' }, content: '父问题' } },
    { type: 'tool/call', seq: 3, data: { callId: 'c-parent', name: 'read', arguments: JSON.stringify({ file_path: '/repo/lab/data/parent-only.csv' }) } },
    { type: 'tool/result', seq: 4, data: { message: { source: { kind: 'tool', callId: 'c-parent' }, isError: false, content: [{ type: 'text', text: '1: x' }] } } },
    { type: 'assistant/message', seq: 5, data: { message: { id: 'a1', content: '父回答' } } },
    { type: 'turn/end', seq: 6, data: { turn: 1, reason: { kind: 'completed' } } },
    // Turn 2 (child) reads docs/protocol.md, fails bash, writes reports/check.md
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

  const projectId = 'proj-slice2-persist';
  const baseGraph = decodeGraph({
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

  const branchRes = applyCanvasDraftCommand(
    { projectId, nodes: baseGraph.nodes, edges: baseGraph.edges },
    {
      type: 'create-branch',
      sourceId: 'parent',
      draftId: 'child-draft-1',
      initialGoal: '请结合 @docs/protocol.md 和 @scripts/verify.py 复核对照节点',
    },
    { now: '2026-12-03T01:00:00Z' },
  );
  const wiredRes = applyCanvasDraftCommand(
    branchRes.graph,
    {
      type: 'reconcile-sources',
      nodeId: branchRes.draftId!,
      sourceNodeIds: ['parent', 'cite-node', 'doc-proto'],
      branchParentNodeId: 'parent',
    },
    { now: '2026-12-03T01:00:01Z' },
  );

  const env = createInMemoryTurnLifecycleEnv({
    host: {
      sessionLogs: { 'sess-carry-persist': multiTurnLog },
      resolveRpcId: () => 'rpc-child-2',
    },
    materials: {
      workspaces: [{
        workspaceId: 'ws-slice2',
        files: { 'docs/protocol.md': '# Protocol\nStep 1\n' },
      }],
    },
    graph: {
      projectId,
      projectName: 'Slice2 持久化测试',
      nodes: [...wiredRes.graph.nodes],
      edges: [...wiredRes.graph.edges],
      phytoryWorkspaceId: 'ws-slice2',
    },
  });

  const statRes = await env.materials.statWorkspacePaths('ws-slice2', ['docs/protocol.md'], { includeHash: true });
  const freshSha = statRes.items[0]!.sha256!;

  await sendDshTurn(
    branchRes.draftId!,
    '请结合 @docs/protocol.md 和 @scripts/verify.py 复核对照节点',
    { preset: 'standard', ports: env.ports },
  );
  await waitForTurnState(env, projectId, branchRes.draftId!, 'completed');

  const reloaded = await env.ports.graph.loadProjectGraph(projectId);
  assert.equal(reloaded.error, null);
  const child = reloaded.graph.nodes.find(n => n.id === branchRes.draftId)!;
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
  // Freshly probed sha256 from preparation must be frozen in snapshot!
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

test('output-citation fan-in with zero tools persists empty receipt, syncDshTurnFromSession persists receipt, and blocked fork clears stale provenance', async () => {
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

  const projectId = 'proj-fanin-sync';
  const baseGraph = decodeGraph({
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

  const fanInRes = applyCanvasDraftCommand(
    { projectId, nodes: baseGraph.nodes, edges: baseGraph.edges },
    { type: 'create-fan-in', sourceIds: ['n-a', 'n-b'], draftId: 'fanin-1' },
    { now: '2026-12-03T01:10:00Z' },
  );
  const blockedRes = applyCanvasDraftCommand(
    fanInRes.graph,
    { type: 'create-branch', sourceId: 'n-a', draftId: 'blocked-fork-1', initialGoal: '分叉失败草稿' },
    { now: '2026-12-03T01:10:01Z' },
  );

  const env = createInMemoryTurnLifecycleEnv({
    host: {
      sessionLogs: {
        'sess-fanin-1': noToolLog,
        'sess-sync-1': syncLog,
      },
      onCreateSession: async () => 'sess-fanin-1',
      onForkSession: async () => { throw new Error('fork unavailable'); },
      resolveRpcId: () => 'rpc-fanin',
    },
    graph: {
      projectId,
      projectName: 'Slice2 汇聚与同步测试',
      nodes: [...blockedRes.graph.nodes],
      edges: [...blockedRes.graph.edges],
    },
  });

  // 1) Output Citation fan-in with zero tools -> honest empty receipt entries
  await sendDshTurn('fanin-1', '请对比假说 A 与 B', { preset: 'standard', ports: env.ports });
  await waitForTurnState(env, projectId, 'fanin-1', 'completed');

  const fanInNode = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === 'fanin-1')!;
  assert.equal(fanInNode.data.turnProvenance?.strategyKind, 'create');
  assert.equal(fanInNode.data.turnProvenance?.carryParentNodeId, undefined);
  assert.deepEqual(fanInNode.data.turnProvenance?.nodes.map(n => n.nodeId), ['n-a', 'n-b']);
  assert.ok(fanInNode.data.toolReadReceipt);
  assert.deepEqual(fanInNode.data.toolReadReceipt.entries, []);

  // 2) Manual syncDshTurnFromSession persists turn-2 scoped receipt (no turn-1 old.csv leak)
  const syncStatus = await syncDshTurnFromSession('n-sync', { ports: env.ports });
  assert.equal(syncStatus, 'completed');
  const syncedNode = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === 'n-sync')!;
  assert.ok(syncedNode.data.toolReadReceipt);
  assert.equal(syncedNode.data.toolReadReceipt.turn, 2);
  assert.deepEqual(
    syncedNode.data.toolReadReceipt.entries.map(e => ({ kind: e.kind, path: e.path, status: e.status })),
    [{ kind: 'file-read', path: 'data/fresh.csv', status: 'ok' }],
  );

  // 3) Blocked fork failure must clear turnProvenance back to undefined
  await assert.rejects(
    sendDshTurn('blocked-fork-1', '分叉失败草稿', { preset: 'standard', ports: env.ports }),
    (err: unknown) => err instanceof SessionCarryBlockedError,
  );
  const blockedNode = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === 'blocked-fork-1')!;
  assert.equal(blockedNode.data.turnProvenance, undefined);
});

test('sendDshTurn with resumeSessionId preserves frozen turnProvenance, shortCodeIndex, and existing edge contextPassMode on output-citation fan-in and file-wired turns', async () => {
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

  const projectId = 'proj-resume-guard';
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

  const env = createInMemoryTurnLifecycleEnv({
    host: {
      sessionLogs: { 'sess-err-fanin': resumeLog },
      resolveRpcId: () => 'rpc-resume-ok',
    },
    materials: {
      workspaces: [{
        workspaceId: 'ws-resume',
        files: { 'docs/assay.pdf': '%PDF-1.4\n' },
      }],
    },
    graph: {
      projectId,
      projectName: 'Resume Provenance Guard',
      nodes: graph.nodes,
      edges: graph.edges,
      phytoryWorkspaceId: 'ws-resume',
    },
  });

  await sendDshTurn(
    'n-errored-fanin',
    '请基于当前会话已完成的工具调用与中间结果直接继续并给出完整结论。',
    {
      preset: 'standard',
      resumeSessionId: 'sess-err-fanin',
      preserveQuestion: true,
      ports: env.ports,
    },
  );
  await waitForTurnState(env, projectId, 'n-errored-fanin', 'completed');

  const reloaded = await env.ports.graph.loadProjectGraph(projectId);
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

test('pollCompletion decodes incremental streamEvents batches (including header-only first tick) and resets cleanly on fallback to full log', async () => {
  let streamTick = 0;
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
  const projectId = 'proj-inc-poll';
  const graph = decodeGraph({
    nodes: [
      { id: 'n-inc-1', data: { kind: 'thought', question: '增量读取', response: '', dshPreset: 'standard', dshTurnState: 'draft' } },
      { id: 'n-fb-1', data: { kind: 'thought', question: '回退读取', response: '', dshPreset: 'standard', dshTurnState: 'draft' } },
    ],
    edges: [],
  })!;

  const env = createInMemoryTurnLifecycleEnv({
    host: {
      sessionLogs: {
        'sess-inc-fallback': fallbackEvents.map(e => JSON.stringify(e)).join('\n'),
      },
      onCreateSession: async () => nextCreateId,
      resolveRpcId: () => activeRpc,
      onReadSessionEventsSince: async (sid) => {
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
    },
    graph: {
      projectId,
      projectName: 'Incremental Poll',
      nodes: graph.nodes,
      edges: graph.edges,
    },
  });

  await sendDshTurn('n-inc-1', '增量读取', { preset: 'standard', ports: env.ports });
  await waitForTurnState(env, projectId, 'n-inc-1', 'completed');
  const n1 = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === 'n-inc-1')!;
  assert.equal(env.host.logReads.length, 0);
  assert.equal(n1.data.response, '增量流完成。');
  assert.equal(n1.data.tokenCount, 1650);
  assert.equal(n1.data.toolReadReceipt?.entries.length, 1);
  assert.equal(n1.data.toolReadReceipt?.entries[0].path, 'data/inc.csv');

  // Now run fallback session: tick 1 incremental -> tick 2 404 fallback to full log
  nextCreateId = 'sess-inc-fallback';
  activeRpc = 'rpc-fb-1';
  await sendDshTurn('n-fb-1', '回退读取', { preset: 'standard', ports: env.ports });
  await waitForTurnState(env, projectId, 'n-fb-1', 'completed');
  const nFb = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === 'n-fb-1')!;
  assert.ok(env.host.logReads.includes('sess-inc-fallback'));
  assert.equal(nFb.data.response, '回退完成。');
  assert.equal(nFb.data.toolReadReceipt?.entries.length, 1);
  assert.equal(nFb.data.toolReadReceipt?.entries[0].path, 'data/fb.csv');
});
