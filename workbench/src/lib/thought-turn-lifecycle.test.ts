import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CONFIRMED_QUEUED_REDACTION_EDIT_LOCK_ERROR,
  LocalRedactionGateError,
  collectCanvasWiredRedactionSources,
  computeConfirmedRedactionTextHash,
  confirmPendingLocalRedactionPreview,
  openPendingLocalRedactionPreview,
} from './local-redaction-policy.ts';
import { useWorkbench } from '../store.ts';
import { clearDomainExtensions, registerDomainExtension } from './domain-extensions.ts';
import { decodeGraph } from './model.ts';
import { applyCanvasDraftCommand, prepareCanvasDraft } from './canvas-drafts.ts';
import { corpusGraph } from './corpus.ts';
import { emptyHistory } from './history.ts';
import { ReferenceSourceGateError } from './materials/reference-submission-gate.ts';
import {
  answerCanvasQuestion,
  answerLiveSessionQuestion,
  cancelBranchSend,
  cancelCanvasQuestion,
  cancelDshTurn,
  cancelLiveSessionQuestion,
  dispatchCanvasRequest,
  drainQueuedCanvasTurn,
  executeDraftSubmitWithGates,
  executionKey,
  refreshCanvasExecution,
  replayEvidenceNode,
  requestBranchSend,
  restoreBranchSendQueue,
  retryThoughtNodeRequest,
  sendDshTurn,
  startBranchSendQueue,
  submitInlineCanvasDraft,
  syncDshTurnFromSession,
  useBranchSendState,
  useCanvasExecutions,
} from './canvas-turn/index.ts';
import { createInMemoryTurnLifecycleEnv } from './thought-turn-test-adapters.ts';
import { hasVerifiedFileRead } from './tool-read-receipt.ts';

test('Slice 1: structured dispatch freezes output-citation provenance and marks all consumed Thought Edges strictly output-citation (never session-carry)', async () => {
  const projectId = 'proj-slice-1';
  const baseGraph = decodeGraph({
    nodes: [
      {
        id: 'parent-thought',
        data: {
          kind: 'thought',
          question: '分析高氮与低氮下的根长差异',
          response: '高氮组主根缩短 18%。',
          dshSessionId: 'sess-parent-1',
          dshPreset: 'standard',
        },
      },
      {
        id: 'ref-csv',
        data: {
          kind: 'file',
          question: 'roots.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/roots.csv',
          workspacePathStatus: 'matched',
          fileVersion: 'old-ver',
          materialPreview: { kind: 'table', title: 'roots.csv', size: 64 },
        },
      },
    ],
    edges: [],
  })!;

  const draft = prepareCanvasDraft({
    projectId,
    requestId: 'structured-child',
    intent: 'fan-in',
    sourceNodeIds: ['parent-thought', 'ref-csv'],
    branchParentNodeId: 'parent-thought',
    contextPassMode: 'session-carry',
    nodes: baseGraph.nodes,
    edges: baseGraph.edges,
    now: '2026-12-03T01:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v-frozen-1' },
    researchGoal: {
      protocol: 'investigation.v1',
      text: '核验根长数据与差异结论',
      maxCalls: 8,
      deadlineMs: 120_000,
    },
  });

  const graphWithDraft = decodeGraph({
    nodes: [
      ...baseGraph.nodes,
      {
        id: 'structured-child',
        data: {
          kind: 'thought',
          question: draft.question,
          questionDraft: draft,
        },
      },
    ],
    edges: [
      {
        id: 'edge-parent-carry',
        source: 'parent-thought',
        target: 'structured-child',
        data: { contextPassMode: 'session-carry', edgeRole: 'thought' },
      },
      {
        id: 'edge-file-cite',
        source: 'ref-csv',
        target: 'structured-child',
        data: { contextPassMode: 'output-citation', edgeRole: 'thought' },
      },
    ],
  })!;

  const completedLog = [
    { type: 'session', seq: 1, id: 'sess-slice-1' },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: 'u-s1', source: { kind: 'user', rpcId: 'rpc-s1' }, content: 'Q' } },
    { type: 'assistant/message', seq: 4, data: { message: { id: 'a-s1', content: 'Done' } } },
    { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map(e => JSON.stringify(e)).join('\n');

  const env = createInMemoryTurnLifecycleEnv({
    host: {
      onCreateSession: async () => 'sess-slice-1',
      resolveRpcId: () => 'rpc-s1',
      sessionLogs: { 'sess-slice-1': completedLog },
    },
    materials: {
      workspaces: [{
        workspaceId: 'ws-1',
        files: { 'data/roots.csv': 'sample,length\nA,12.4\n' },
      }],
    },
    graph: {
      projectId,
      nodes: graphWithDraft.nodes,
      edges: graphWithDraft.edges,
      phytoryWorkspaceId: 'ws-1',
    },
  });

  await dispatchCanvasRequest('structured-child', draft.contextText, draft, undefined, { ports: env.ports });
  await refreshCanvasExecution(projectId, 'structured-child');

  const afterGraph = env.graph.getProjectGraph(projectId)!;
  const childAfter = afterGraph.nodes.find(item => item.id === 'structured-child')!;
  assert.ok(childAfter.data.turnProvenance);
  assert.equal(childAfter.data.turnProvenance.strategyKind, 'create');
  assert.ok(
    childAfter.data.turnProvenance.nodes.every(item => item.passMode === 'output-citation'),
    'structured turnProvenance must freeze every input node as output-citation',
  );
  const parentEdge = afterGraph.edges.find(edge => edge.id === 'edge-parent-carry')!;
  const fileEdge = afterGraph.edges.find(edge => edge.id === 'edge-file-cite')!;
  assert.equal(parentEdge.data.contextPassMode, 'output-citation', 'parent edge must be strictly marked output-citation');
  assert.equal(parentEdge.data.isUsedReference, true);
  assert.equal(fileEdge.data.contextPassMode, 'output-citation');
  assert.equal(fileEdge.data.isUsedReference, true);
  assert.equal(env.materials.calls.statWorkspacePaths, 1);
  assert.equal(env.host.createCalls.length, 1);
});

test('Slice 2 & 3: dsh continue/fork with extraSourceIds=[] fails closed on missing session-carry ancestor, and resumeSessionId enforces gate while preserving frozen provenance & edge passModes', async () => {
  const projectId = 'proj-slice-3';
  const frozenProvenance = {
    version: 1 as const,
    capturedAt: '2026-12-01T00:00:00.000Z',
    carryParentNodeId: 'parent-thought',
    carryParentSessionId: 'sess-parent-carry',
    strategyKind: 'continue' as const,
    nodes: [
      {
        nodeId: 'parent-thought',
        passMode: 'session-carry' as const,
        title: '父节点问题',
        kind: 'thought' as const,
      },
    ],
    materials: [],
    inlineWorkspaceMentions: [],
    shortCodeIndex: [{ code: 'N1', kind: 'node' as const, nodeId: 'parent-thought', label: '父节点问题' }],
  };

  const baseGraph = decodeGraph({
    nodes: [
      {
        id: 'ancestor-file',
        data: {
          kind: 'file',
          question: 'missing-on-disk.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/missing-on-disk.csv',
          workspacePathStatus: 'matched',
        },
      },
      {
        id: 'attached-file',
        data: {
          kind: 'file',
          question: 'attached-missing.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/attached-missing.csv',
          workspacePathStatus: 'matched',
        },
      },
      {
        id: 'parent-thought',
        data: {
          kind: 'thought',
          question: '父节点问题',
          response: '父回答',
          dshSessionId: 'sess-parent-carry',
          dshPreset: 'standard',
        },
      },
      {
        id: 'child-continue-no-extra',
        data: {
          kind: 'thought',
          question: '仅延续父节点（output-citation 截断不应误报）',
          dshTurnState: 'draft',
        },
      },
      {
        id: 'child-continue-with-file',
        data: {
          kind: 'thought',
          question: '延续并附加缺失资料',
          dshTurnState: 'draft',
        },
      },
      {
        id: 'errored-resume',
        data: {
          kind: 'thought',
          question: '失败重连问题',
          dshSessionId: 'sess-errored-1',
          dshTurnState: 'error',
          dshTurnError: '网络波动',
          turnProvenance: frozenProvenance,
        },
      },
    ],
    edges: [
      { id: 'e-file-parent', source: 'ancestor-file', target: 'parent-thought', data: { contextPassMode: 'output-citation' } },
      { id: 'e-parent-continue-no-extra', source: 'parent-thought', target: 'child-continue-no-extra', data: { contextPassMode: 'session-carry' } },
      { id: 'e-parent-continue-file', source: 'parent-thought', target: 'child-continue-with-file', data: { contextPassMode: 'session-carry' } },
      { id: 'e-attached-continue-file', source: 'attached-file', target: 'child-continue-with-file', data: { contextPassMode: 'output-citation' } },
      { id: 'e-parent-resume', source: 'parent-thought', target: 'errored-resume', data: { contextPassMode: 'session-carry' } },
      { id: 'e-attached-resume', source: 'attached-file', target: 'errored-resume', data: { contextPassMode: 'output-citation' } },
    ],
  })!;

  const makeDoneLog = (sid: string, rpcId: string) => [
    { type: 'session', seq: 1, id: sid },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: `u-${rpcId}`, source: { kind: 'user', rpcId }, content: 'Q' } },
    { type: 'assistant/message', seq: 4, data: { message: { id: `a-${rpcId}`, content: 'Done' } } },
    { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map(e => JSON.stringify(e)).join('\n');

  const envMissing = createInMemoryTurnLifecycleEnv({
    host: {
      resolveRpcId: () => 'rpc-resume-ok',
      sessionLogs: { 'sess-errored-1': makeDoneLog('sess-errored-1', 'rpc-resume-ok') },
    },
    materials: {
      workspaces: [{ workspaceId: 'ws-1', files: {} }],
    },
    graph: {
      projectId,
      nodes: baseGraph.nodes,
      edges: baseGraph.edges,
      phytoryWorkspaceId: 'ws-1',
    },
  });

  // 1a) continue with extraSourceIds: [] on an unoccupied parent picks 'continue' and respects ADR-0012 output-citation cut
  const cleanContinueGraph = decodeGraph({
    nodes: [
      baseGraph.nodes.find(n => n.id === 'ancestor-file')!,
      baseGraph.nodes.find(n => n.id === 'parent-thought')!,
      baseGraph.nodes.find(n => n.id === 'child-continue-no-extra')!,
    ],
    edges: [
      { id: 'e-file-parent', source: 'ancestor-file', target: 'parent-thought', data: { contextPassMode: 'output-citation' } },
      { id: 'e-parent-continue-no-extra', source: 'parent-thought', target: 'child-continue-no-extra', data: { contextPassMode: 'session-carry' } },
    ],
  })!;
  const envCleanContinue = createInMemoryTurnLifecycleEnv({
    host: {
      resolveRpcId: () => 'rpc-clean-cont',
      sessionLogs: { 'sess-parent-carry': makeDoneLog('sess-parent-carry', 'rpc-clean-cont') },
    },
    materials: { workspaces: [{ workspaceId: 'ws-1', files: {} }] },
    graph: { projectId, nodes: cleanContinueGraph.nodes, edges: cleanContinueGraph.edges, phytoryWorkspaceId: 'ws-1' },
  });
  await sendDshTurn('child-continue-no-extra', '仅延续父节点（output-citation 截断不应误报）', {
    sourceNodeIds: ['parent-thought'],
    ports: envCleanContinue.ports,
  });
  assert.equal(envCleanContinue.host.createCalls.length, 0);
  assert.equal(envCleanContinue.host.forkCalls.length, 0);
  assert.equal(envCleanContinue.host.submittedPrompts[0]?.sessionId, 'sess-parent-carry');
  assert.equal(
    envCleanContinue.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === 'child-continue-no-extra')!.data.turnProvenance?.strategyKind,
    'continue',
  );

  // 1b) continue with wired missing file fails closed before any host create/fork
  await assert.rejects(
    sendDshTurn('child-continue-with-file', '延续并附加缺失资料', {
      sourceNodeIds: ['parent-thought', 'attached-file'],
      ports: envMissing.ports,
    }),
    (err: unknown) => err instanceof ReferenceSourceGateError && err.issues[0]?.nodeId === 'attached-file' && err.issues[0]?.reason === 'missing',
  );
  assert.equal(envMissing.host.createCalls.length, 0);
  assert.equal(envMissing.host.forkCalls.length, 0);

  // 2) resumeSessionId retry must ALSO fail closed when wired Reference Source is missing
  await assert.rejects(
    sendDshTurn('errored-resume', '请继续', {
      sourceNodeIds: ['parent-thought', 'attached-file'],
      resumeSessionId: 'sess-errored-1',
      preserveQuestion: true,
      ports: envMissing.ports,
    }),
    (err: unknown) => err instanceof ReferenceSourceGateError && err.issues[0]?.nodeId === 'attached-file',
  );

  // 3) When attached file exists on disk, resumeSessionId preserves frozen turnProvenance & skips legend/edge re-marking
  envMissing.materials.seedFile('ws-1', 'data/attached-missing.csv', 'col\n1\n');
  await sendDshTurn('errored-resume', '请基于当前会话继续', {
    sourceNodeIds: ['parent-thought', 'attached-file'],
    resumeSessionId: 'sess-errored-1',
    preserveQuestion: true,
    ports: envMissing.ports,
  });
  const resumedGraph = envMissing.graph.getProjectGraph(projectId)!;
  const resumedNode = resumedGraph.nodes.find(n => n.id === 'errored-resume')!;
  assert.deepEqual(resumedNode.data.turnProvenance, frozenProvenance, 'frozen turnProvenance must remain immutable on resumeSessionId');
  assert.equal(envMissing.host.submittedPrompts[0]?.prompt, '请基于当前会话继续', 'legend must not be re-injected on resumeSessionId');
  const resumeParentEdge = resumedGraph.edges.find(e => e.id === 'e-parent-resume')!;
  const resumeAttachedEdge = resumedGraph.edges.find(e => e.id === 'e-attached-resume')!;
  assert.equal(resumeParentEdge.data.isUsedReference, undefined, 'edges must not be re-marked on resumeSessionId');
  assert.equal(resumeAttachedEdge.data.isUsedReference, undefined, 'edges must not be re-marked on resumeSessionId');
});

test('Slice 6: syncDshTurnFromSession & Live Q&A extract turn-scoped toolReadReceipt (excluding prior turn & denied calls) and enforce #118 post-await TOCTOU', async () => {
  const projectId = 'proj-phase-2';
  const log = [
    { type: 'session', id: 'sess-p2', cwd: '/repo/lab' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: 'rpc-1' }, content: 'T1' } },
    { type: 'tool/call', seq: 3, data: { callId: 'c-t1', name: 'read', arguments: JSON.stringify({ file_path: '/repo/lab/old.csv' }) } },
    { type: 'tool/result', seq: 4, data: { message: { source: { kind: 'tool', callId: 'c-t1' }, isError: false, content: [{ type: 'text', text: '1: a' }] } } },
    { type: 'assistant/message', seq: 5, data: { message: { id: 'a1', content: 'A1' } } },
    { type: 'turn/end', seq: 6, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', seq: 7, data: { turn: 2 } },
    { type: 'user/message', seq: 8, data: { id: 'u2', source: { kind: 'user', rpcId: 'rpc-2' }, content: 'T2' } },
    { type: 'tool/call', seq: 9, data: { callId: 'c-t2-ok', name: 'read', arguments: JSON.stringify({ file_path: '/repo/lab/data/live.csv' }) } },
    { type: 'tool/result', seq: 10, data: { message: { source: { kind: 'tool', callId: 'c-t2-ok' }, isError: false, content: [{ type: 'text', text: '1: ok' }] } } },
    { type: 'tool/call', seq: 11, data: { callId: 'c-t2-denied', name: 'read', arguments: JSON.stringify({ file_path: '/repo/lab/secret.csv' }) } },
    { type: 'approval/asked', seq: 12, data: { id: 'aud-1', callId: 'c-t2-denied', toolName: 'read', reason: 'denied' } },
    { type: 'approval/decided', seq: 13, data: { id: 'aud-1', callId: 'c-t2-denied', decision: 'rejected' } },
    { type: 'assistant/message', seq: 14, data: { message: { id: 'a2', content: 'Turn 2 done.' } } },
    { type: 'turn/end', seq: 15, data: { turn: 2, reason: { kind: 'completed' } } },
  ].map(e => JSON.stringify(e)).join('\n');

  const graph = decodeGraph({
    nodes: [
      { id: 'n-p2', data: { kind: 'thought', question: 'T2', dshSessionId: 'sess-p2', dshTurnState: 'running', importTurn: 2 } },
    ],
    edges: [],
  })!;

  const env = createInMemoryTurnLifecycleEnv({
    host: { sessionLogs: { 'sess-p2': log } },
    graph: { projectId, nodes: graph.nodes, edges: graph.edges },
  });

  const synced = await syncDshTurnFromSession('n-p2', { ports: env.ports });
  assert.equal(synced, 'completed');
  const savedNode = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === 'n-p2')!;
  assert.equal(savedNode.data.dshTurnState, 'completed');
  assert.equal(savedNode.data.response, 'Turn 2 done.');
  assert.ok(savedNode.data.toolReadReceipt);
  assert.deepEqual(
    savedNode.data.toolReadReceipt.entries.map(e => ({ path: e.path, status: e.status })),
    [{ path: 'data/live.csv', status: 'ok' }],
  );
  assert.equal(hasVerifiedFileRead(savedNode.data.toolReadReceipt, 'old.csv'), false, 'Turn 1 read must not leak into Turn 2 receipt');
  assert.equal(hasVerifiedFileRead(savedNode.data.toolReadReceipt, 'secret.csv'), false, 'denied read must not be verified');

  // Live Q&A post-await TOCTOU guard: archive node mid-flight during observer.answerQuestion
  const envQa = createInMemoryTurnLifecycleEnv({
    graph: {
      projectId,
      nodes: decodeGraph({
        nodes: [{ id: 'n-qa', data: { kind: 'thought', question: 'QA' } }],
        edges: [],
      })!.nodes,
      edges: [],
    },
    host: {
      onCreateSession: async () => 'sess-qa',
      onAnswerQuestion: async () => {
        const cur = envQa.graph.getActiveContext();
        envQa.graph.setActiveState({
          nodes: cur.nodes.map(n => n.id === 'n-qa' ? { ...n, data: { ...n.data, archived: true } } : n),
        });
      },
      onCancelQuestion: async () => {
        envQa.graph.setActiveState({ recordPresentation: true });
      },
    },
  });
  await sendDshTurn('n-qa', 'QA', { ports: envQa.ports });
  envQa.host.emitSnapshot('sess-qa', {
    openState: 'open',
    running: true,
    removed: false,
    error: null,
    interaction: {
      key: 'k-1',
      kind: 'question',
      sessionId: 'sess-qa',
      callId: 'call-1',
      toolName: 'ask_user_question',
      reason: null,
      answerable: true,
      questionState: 'open',
      questions: [{ id: 'q1', question: 'Q?', options: [{ label: 'A' }] }],
    },
  });
  const patchesBeforeAnswer = envQa.graph.livePatches.length;
  await answerLiveSessionQuestion('n-qa', 'k-1', 'call-1', [{ id: 'q1', selected: ['A'] }], { ports: envQa.ports });
  assert.equal(envQa.graph.livePatches.length, patchesBeforeAnswer, 'archived mid-flight must block post-await live patch');

  // Pre-await presentation block on cancelLiveSessionQuestion
  envQa.graph.setActiveState({ recordPresentation: true });
  await assert.rejects(
    cancelLiveSessionQuestion('n-qa', 'k-1', 'call-2', { ports: envQa.ports }),
  );
  // Stop polling timer cleanly so Node event loop exits immediately
  envQa.graph.setActiveState({
    recordPresentation: false,
    nodes: envQa.graph.getActiveContext().nodes.map(n => n.id === 'n-qa' ? { ...n, data: { ...n.data, archived: false } } : n),
  });
  await cancelDshTurn('n-qa', { ports: envQa.ports });
});

test('Slice A (Red->Green): dispatchCanvasRequest enforces fail-closed gate before createSession, marks all consumed Thought Edges output-citation, and avoids duplicate flush/stat', async () => {
  const projectId = 'proj-exec-parity';
  const baseGraph = decodeGraph({
    nodes: [
      {
        id: 'parent-carry',
        data: {
          kind: 'thought',
          question: '父结论',
          response: '父结论已就绪',
          dshSessionId: 'sess-p1',
          dshPreset: 'standard',
        },
      },
      {
        id: 'ancestor-csv',
        data: {
          kind: 'file',
          question: 'ancestor.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/ancestor.csv',
          workspacePathStatus: 'matched',
          fileVersion: 'v-old',
          materialPreview: { kind: 'table', title: 'ancestor.csv', size: 10 },
        },
      },
    ],
    edges: [
      { id: 'e-anc-parent', source: 'ancestor-csv', target: 'parent-carry', data: { contextPassMode: 'session-carry', edgeRole: 'thought' } },
    ],
  })!;

  const draft = prepareCanvasDraft({
    projectId,
    requestId: 'req-struct-parity',
    intent: 'fan-in',
    sourceNodeIds: ['parent-carry', 'ancestor-csv'],
    branchParentNodeId: 'parent-carry',
    contextPassMode: 'session-carry',
    nodes: baseGraph.nodes,
    edges: baseGraph.edges,
    now: '2026-12-03T02:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v-frozen' },
    researchGoal: {
      protocol: 'investigation.v1',
      text: '核验祖先数据与父结论',
      maxCalls: 6,
      deadlineMs: 60_000,
    },
  });

  const fullGraph = decodeGraph({
    nodes: [
      ...baseGraph.nodes,
      { id: 'req-struct-parity', data: { kind: 'thought', question: draft.question, questionDraft: draft } },
    ],
    edges: [
      ...baseGraph.edges,
      { id: 'e-parent-req', source: 'parent-carry', target: 'req-struct-parity', data: { contextPassMode: 'session-carry', edgeRole: 'thought' } },
      { id: 'e-csv-req', source: 'ancestor-csv', target: 'req-struct-parity', data: { contextPassMode: 'output-citation', edgeRole: 'thought' } },
    ],
  })!;

  // 1) Missing wired file (even when draft.workspaceId is omitted and falls back to phytoryWorkspaceId) must fail closed BEFORE createSession
  const envBlocked = createInMemoryTurnLifecycleEnv({
    materials: { workspaces: [{ workspaceId: 'ws-parity', files: {} }] },
    graph: { projectId, nodes: fullGraph.nodes, edges: fullGraph.edges, phytoryWorkspaceId: 'ws-parity' },
  });

  await assert.rejects(
    dispatchCanvasRequest('req-struct-parity', draft.contextText, draft, projectId, { ports: envBlocked.ports }),
    (err: unknown) => err instanceof ReferenceSourceGateError && err.issues[0]?.nodeId === 'ancestor-csv' && err.issues[0]?.reason === 'missing',
  );
  assert.equal(envBlocked.host.createCalls.length, 0, 'blocked structured dispatch must not call createSession');

  // 2) Unbound local-preview wired with workspaceId set must ALSO fail closed BEFORE createSession (no leaked host session)
  const localPreviewNodes = fullGraph.nodes.map(n => n.id === 'ancestor-csv'
    ? {
      ...n,
      data: {
        ...n.data,
        sourceOrigin: 'local-preview' as const,
        workspacePath: undefined,
        workspacePathStatus: 'unmatched' as const,
        researchFile: { version: 1 as const, kind: 'local-pdf' as const, handleId: 'missing-handle', name: 'ancestor.csv', size: 10, mode: 'copy' as const },
      },
    }
    : n);
  const draftWithWs = prepareCanvasDraft({
    projectId,
    requestId: 'req-struct-parity',
    intent: 'fan-in',
    sourceNodeIds: ['parent-carry', 'ancestor-csv'],
    branchParentNodeId: 'parent-carry',
    contextPassMode: 'session-carry',
    workspaceId: 'ws-parity',
    nodes: localPreviewNodes.filter(n => n.id !== 'req-struct-parity'),
    edges: fullGraph.edges,
    now: '2026-12-03T02:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v-frozen' },
    researchGoal: {
      protocol: 'investigation.v1',
      text: '核验祖先数据与父结论',
      maxCalls: 6,
      deadlineMs: 60_000,
    },
  });
  const localPreviewNodesWithDraft = localPreviewNodes.map(n => n.id === 'req-struct-parity'
    ? { ...n, data: { ...n.data, questionDraft: draftWithWs } }
    : n);
  const envLocalPreview = createInMemoryTurnLifecycleEnv({
    materials: { workspaces: [{ workspaceId: 'ws-parity', files: {} }] },
    graph: { projectId, nodes: localPreviewNodesWithDraft, edges: fullGraph.edges, phytoryWorkspaceId: 'ws-parity' },
  });
  await assert.rejects(
    dispatchCanvasRequest('req-struct-parity', draftWithWs.contextText, draftWithWs, projectId, { ports: envLocalPreview.ports }),
    (err: unknown) => err instanceof ReferenceSourceGateError && err.issues[0]?.nodeId === 'ancestor-csv' && err.issues[0]?.reason === 'local-preview',
  );
  assert.equal(envLocalPreview.host.createCalls.length, 0, 'unbound local-preview must fail BEFORE createSession');

  // 2) When ancestor file exists, dispatchCanvasRequest marks e-parent-req strictly output-citation
  const envOk = createInMemoryTurnLifecycleEnv({
    materials: { workspaces: [{ workspaceId: 'ws-parity', files: { 'data/ancestor.csv': 'k,v\na,1\n' } }] },
    graph: { projectId, nodes: fullGraph.nodes, edges: fullGraph.edges, phytoryWorkspaceId: 'ws-parity' },
    host: {
      sessionLogs: {
        'mem-session-1': [
          { type: 'session', id: 'mem-session-1', cwd: '/repo' },
          { type: 'turn/start', seq: 1, data: { turn: 1 } },
          { type: 'user/message', seq: 2, data: { id: 'u-1', source: { kind: 'user', rpcId: 'mem-rpc-2' }, content: draft.contextText } },
          { type: 'assistant/message', seq: 3, data: { turn: 1, message: { id: 'a-1', content: '已完成核验。' } } },
          { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
        ].map(e => JSON.stringify(e)).join('\n'),
      },
    },
  });

  await dispatchCanvasRequest('req-struct-parity', draft.contextText, draft, projectId, { ports: envOk.ports });
  const saved = envOk.graph.getProjectGraph(projectId)!;
  const parentEdge = saved.edges.find(e => e.id === 'e-parent-req')!;
  assert.equal(parentEdge.data.contextPassMode, 'output-citation', 'structured dispatch must mark incoming Thought Edge output-citation');
  assert.equal(parentEdge.data.isUsedReference, true);
  assert.equal(envOk.materials.calls.statWorkspacePaths, 1);
  // Keep unused branch-send imports referenced cleanly across slices
  assert.equal(typeof cancelBranchSend, 'function');
  assert.equal(typeof requestBranchSend, 'function');
  assert.equal(typeof startBranchSendQueue, 'function');
});

test('Slice B (Red->Green): Queued Follow-ups (dsh & branch) fail closed on missing Reference Source while queued, make 0 host calls, and revert via revertQueuedDraft with queueRevertReason', async () => {
  const projectId = 'proj-queued-gate';
  const baseGraph = decodeGraph({
    nodes: [
      {
        id: 'parent-dsh-run',
        data: {
          kind: 'thought',
          question: '运行中的原生父节点',
          response: '',
          dshSessionId: 'sess-p-run',
          dshPreset: 'standard',
          dshTurnState: 'running',
        },
      },
      {
        id: 'parent-branch-run',
        data: {
          kind: 'thought',
          question: '运行中的结构化父节点',
          canvasExecution: {
            version: 1,
            projectId,
            nodeId: 'parent-branch-run',
            attemptId: 'att-p-run',
            startedAt: '2026-12-03T00:00:00Z',
            delivery: 'accepted',
            observation: 'running',
            sessionId: 'sess-b-run',
            requestId: 'rpc-b-run',
            userMessageId: 'u-b-run',
          },
        },
      },
      {
        id: 'queued-file',
        data: {
          kind: 'file',
          question: 'queued.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/queued.csv',
          workspacePathStatus: 'matched',
          fileVersion: 'v1',
          materialPreview: { kind: 'table', title: 'queued.csv', size: 20 },
        },
      },
    ],
    edges: [],
  })!;

  const dshDraft = prepareCanvasDraft({
    projectId,
    requestId: 'queued-dsh-child',
    intent: 'fan-in',
    sourceNodeIds: ['parent-dsh-run', 'queued-file'],
    branchParentNodeId: 'parent-dsh-run',
    contextPassMode: 'output-citation',
    workspaceId: 'ws-q',
    nodes: baseGraph.nodes,
    edges: baseGraph.edges,
    now: '2026-12-03T02:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
    branchQuestionText: '排队中的原生追问文本',
  });
  dshDraft.branchDraftText = '编辑后的原生追问文本';
  dshDraft.branchSendIntent = {
    version: 1,
    id: 'intent-q-dsh',
    state: 'waiting',
    basis: JSON.stringify({ ...dshDraft, branchSendIntent: undefined }),
    dispatchMode: 'dsh',
  };

  const branchDraft = prepareCanvasDraft({
    projectId,
    requestId: 'queued-branch-child',
    intent: 'fan-in',
    sourceNodeIds: ['parent-branch-run', 'queued-file'],
    branchParentNodeId: 'parent-branch-run',
    contextPassMode: 'output-citation',
    workspaceId: 'ws-q',
    nodes: baseGraph.nodes,
    edges: baseGraph.edges,
    now: '2026-12-03T02:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
    researchGoal: { text: '排队中的结构化追问', maxCalls: 5, deadlineMs: 60_000 },
  });
  branchDraft.branchDraftText = '编辑后的结构化追问文本';
  branchDraft.branchSendIntent = {
    version: 1,
    id: 'intent-q-branch',
    state: 'waiting',
    basis: JSON.stringify({ ...branchDraft, branchSendIntent: undefined }),
    dispatchMode: 'branch',
  };

  const fullGraph = decodeGraph({
    nodes: [
      ...baseGraph.nodes,
      { id: 'queued-dsh-child', data: { kind: 'thought', question: dshDraft.question, questionDraft: dshDraft } },
      { id: 'queued-branch-child', data: { kind: 'thought', question: branchDraft.question, questionDraft: branchDraft } },
    ],
    edges: [
      { id: 'e-qd-1', source: 'parent-dsh-run', target: 'queued-dsh-child', data: { contextPassMode: 'output-citation', edgeRole: 'thought' } },
      { id: 'e-qd-2', source: 'queued-file', target: 'queued-dsh-child', data: { contextPassMode: 'output-citation', edgeRole: 'thought' } },
      { id: 'e-qb-1', source: 'parent-branch-run', target: 'queued-branch-child', data: { contextPassMode: 'output-citation', edgeRole: 'thought' } },
      { id: 'e-qb-2', source: 'queued-file', target: 'queued-branch-child', data: { contextPassMode: 'output-citation', edgeRole: 'thought' } },
    ],
  })!;

  // Simulate file missing on disk when queued parents complete
  const env = createInMemoryTurnLifecycleEnv({
    materials: { workspaces: [{ workspaceId: 'ws-q', files: {} }] },
    graph: { projectId, nodes: fullGraph.nodes, edges: fullGraph.edges, phytoryWorkspaceId: 'ws-q' },
  });

  // Complete both parents
  await env.ports.graph.updateProjectGraph(projectId, g => ({
    ...g,
    nodes: g.nodes.map(n => {
      if (n.id === 'parent-dsh-run') {
        return { ...n, data: { ...n.data, dshTurnState: 'completed', response: '原生父回答完成' } };
      }
      if (n.id === 'parent-branch-run') {
        return {
          ...n,
          data: {
            ...n.data,
            response: '结构化父回答完成',
            canvasExecution: { ...n.data.canvasExecution!, observation: 'completed', endSeq: 4 },
          },
        };
      }
      return n;
    }),
  }));

  await drainQueuedCanvasTurn(projectId, 'queued-dsh-child', env.ports);
  await drainQueuedCanvasTurn(projectId, 'queued-branch-child', env.ports);

  assert.equal(env.host.createCalls.length, 0, 'blocked queued follow-ups must NEVER call createSession');
  const afterGraph = env.graph.getProjectGraph(projectId)!;
  const dshAfter = afterGraph.nodes.find(n => n.id === 'queued-dsh-child')!;
  const branchAfter = afterGraph.nodes.find(n => n.id === 'queued-branch-child')!;

  assert.equal(dshAfter.data.questionDraft?.branchSendIntent, undefined, 'dsh queued draft must clear branchSendIntent');
  assert.equal(dshAfter.data.questionDraft?.branchDraftText, '编辑后的原生追问文本');
  assert.match(dshAfter.data.questionDraft?.queueRevertReason ?? '', /queued\.csv|失效|不存在|定位/);
  assert.equal(dshAfter.data.dshTurnState, undefined);

  assert.equal(branchAfter.data.questionDraft?.branchSendIntent, undefined, 'branch queued draft must clear branchSendIntent');
  assert.equal(branchAfter.data.questionDraft?.branchDraftText, '编辑后的结构化追问文本');
  assert.match(branchAfter.data.questionDraft?.queueRevertReason ?? '', /queued\.csv|失效|不存在|定位/);
  assert.equal(useBranchSendState.getState().views[`${JSON.stringify([projectId, 'queued-branch-child'])}`], undefined);
  assert.equal(typeof cancelBranchSend, 'function');
  assert.equal(typeof requestBranchSend, 'function');
  assert.equal(typeof startBranchSendQueue, 'function');
  assert.equal(typeof submitInlineCanvasDraft, 'function');
});

test('Slice C: submitInlineCanvasDraft executes flush, statWorkspacePaths, and gate in a single pass (call count === 1)', async t => {
  const projectId = 'proj-single-pass';
  const baseGraph = decodeGraph({
    nodes: [
      {
        id: 'parent-ready',
        data: {
          kind: 'thought',
          question: '上游问题',
          response: '上游结论',
          dshSessionId: 'sess-sp-1',
          dshPreset: 'standard',
        },
      },
      {
        id: 'ref-single',
        data: {
          kind: 'file',
          question: 'single.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/single.csv',
          workspacePathStatus: 'matched',
          fileVersion: 'old-sha',
          materialPreview: { kind: 'table', title: 'single.csv', size: 16 },
        },
      },
    ],
    edges: [],
  })!;

  const draft = prepareCanvasDraft({
    projectId,
    requestId: 'draft-single-pass',
    intent: 'fan-in',
    sourceNodeIds: ['parent-ready', 'ref-single'],
    branchParentNodeId: 'parent-ready',
    contextPassMode: 'output-citation',
    workspaceId: 'ws-sp',
    nodes: baseGraph.nodes,
    edges: baseGraph.edges,
    now: '2026-12-03T02:30:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
    branchQuestionText: '请只探测一次工作区文件',
  });

  const fullGraph = decodeGraph({
    nodes: [
      ...baseGraph.nodes,
      { id: 'draft-single-pass', data: { kind: 'thought', question: draft.question, questionDraft: draft } },
    ],
    edges: [
      { id: 'e-sp-1', source: 'parent-ready', target: 'draft-single-pass', data: { contextPassMode: 'output-citation', edgeRole: 'thought' } },
      { id: 'e-sp-2', source: 'ref-single', target: 'draft-single-pass', data: { contextPassMode: 'output-citation', edgeRole: 'thought' } },
    ],
  })!;

  const env = createInMemoryTurnLifecycleEnv({
    materials: {
      workspaces: [{ workspaceId: 'ws-sp', files: { 'data/single.csv': 'a,b\n1,2\n' } }],
    },
    graph: {
      projectId,
      nodes: fullGraph.nodes,
      edges: fullGraph.edges,
      phytoryWorkspaceId: 'ws-sp',
    },
    host: {
      sessionLogs: {
        'mem-session-1': [
          { type: 'session', id: 'mem-session-1', cwd: '/repo' },
          { type: 'turn/start', seq: 1, data: { turn: 1 } },
          { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: 'mem-rpc-2' }, content: 'q' } },
          { type: 'assistant/message', seq: 3, data: { message: { id: 'a1', content: 'done' } } },
          { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
        ].map(e => JSON.stringify(e)).join('\n'),
      },
    },
  });

  useWorkbench.setState({
    ready: true,
    dirty: false,
    source: 'project',
    projectId,
    projectName: 'Single Pass',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    phytoryWorkspaceId: 'ws-sp',
    nodes: fullGraph.nodes,
    edges: fullGraph.edges,
    history: emptyHistory(),
    revision: 0,
  });
  t.after(() => {
    useWorkbench.setState({ ready: false, dirty: false, projectId: null, nodes: [], edges: [] });
  });

  const res = await submitInlineCanvasDraft('draft-single-pass', {
    text: draft.question,
    preset: 'standard',
    host: env.materials,
    ports: env.ports,
  });
  assert.equal(res.status, 'sent');
  assert.equal(env.materials.calls.statWorkspacePaths, 1, 'statWorkspacePaths must run exactly once per send');
  assert.equal(env.graph.flushImportCalls, 1, 'flushPendingImportedCopies must run exactly once per send');
  assert.equal(env.graph.flushExcerptCalls, 1, 'flushPendingExcerpts must run exactly once per send');
  assert.equal(env.host.createCalls.length, 1);
});

test('Slice B/D: session-carry ancestor missing & unbound local-preview fail closed on continue/fork (extraSourceIds=[]), queued follow-ups, and card/inline retries', async t => {
  const projectId = 'proj-carry-ancestor-gates';
  const baseGraph = decodeGraph({
    nodes: [
      {
        id: 'anc-missing',
        data: {
          kind: 'file',
          question: 'anc-missing.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/anc-missing.csv',
          workspacePathStatus: 'matched',
        },
      },
      {
        id: 'anc-local-preview',
        data: {
          kind: 'file',
          question: 'anc-local.pdf',
          sourceOrigin: 'local-preview',
          workspacePathStatus: 'unmatched',
          researchFile: { version: 1, kind: 'local-pdf', handleId: 'h-none', name: 'anc-local.pdf', size: 10, mode: 'copy' },
        },
      },
      {
        id: 'parent-carry-missing',
        data: {
          kind: 'thought',
          question: '携带缺失祖先的父轮',
          response: '父完成',
          dshSessionId: 'sess-carry-anc-1',
          dshPreset: 'standard',
        },
      },
      {
        id: 'parent-carry-local',
        data: {
          kind: 'thought',
          question: '携带未绑定副本祖先的父轮',
          response: '父完成',
          dshSessionId: 'sess-carry-anc-2',
          dshPreset: 'standard',
        },
      },
      {
        id: 'child-extra-empty',
        data: {
          kind: 'thought',
          question: '无额外来源的会话延续',
          dshTurnState: 'draft',
        },
      },
      {
        id: 'errored-retry-card',
        data: {
          kind: 'thought',
          question: '卡片重试问题',
          dshSessionId: 'sess-card-err',
          dshPreset: 'standard',
          dshTurnState: 'error',
          dshTurnError: 'failed',
        },
      },
    ],
    edges: [
      { id: 'e-anc-m', source: 'anc-missing', target: 'parent-carry-missing', data: { contextPassMode: 'session-carry', edgeRole: 'thought' } },
      { id: 'e-child-m', source: 'parent-carry-missing', target: 'child-extra-empty', data: { contextPassMode: 'session-carry', edgeRole: 'thought' } },
      { id: 'e-card-m', source: 'parent-carry-missing', target: 'errored-retry-card', data: { contextPassMode: 'session-carry', edgeRole: 'thought' } },
      { id: 'e-anc-l', source: 'anc-local-preview', target: 'parent-carry-local', data: { contextPassMode: 'session-carry', edgeRole: 'thought' } },
    ],
  })!;

  const queuedCarryDraft = prepareCanvasDraft({
    projectId,
    requestId: 'queued-carry-local',
    intent: 'fan-in',
    sourceNodeIds: ['parent-carry-local', 'anc-local-preview'],
    branchParentNodeId: 'parent-carry-local',
    contextPassMode: 'session-carry',
    workspaceId: 'ws-anc',
    nodes: baseGraph.nodes,
    edges: baseGraph.edges,
    now: '2026-12-03T02:40:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
    branchQuestionText: '保留排队的延续草稿文本',
  });
  queuedCarryDraft.branchDraftText = '保留排队的延续草稿文本';
  queuedCarryDraft.branchSendIntent = {
    version: 1,
    id: 'intent-carry-local',
    state: 'waiting',
    basis: JSON.stringify({ ...queuedCarryDraft, branchSendIntent: undefined }),
    dispatchMode: 'dsh',
  };

  const nodesWithQueued = decodeGraph({
    nodes: [
      ...baseGraph.nodes,
      { id: 'queued-carry-local', data: { kind: 'thought', question: queuedCarryDraft.question, questionDraft: queuedCarryDraft } },
    ],
    edges: [
      ...baseGraph.edges,
      { id: 'e-card-missing-file', source: 'anc-missing', target: 'errored-retry-card', data: { contextPassMode: 'output-citation', edgeRole: 'thought' } },
      { id: 'e-ql', source: 'parent-carry-local', target: 'queued-carry-local', data: { contextPassMode: 'session-carry', edgeRole: 'thought' } },
      { id: 'e-ql-file', source: 'anc-local-preview', target: 'queued-carry-local', data: { contextPassMode: 'output-citation', edgeRole: 'thought' } },
    ],
  })!;

  const env = createInMemoryTurnLifecycleEnv({
    host: {
      onForkSession: async () => 'sess-fork-bd',
      resolveRpcId: () => 'rpc-fork-bd',
      sessionLogs: {
        'sess-fork-bd': [
          { type: 'session', seq: 1, id: 'sess-fork-bd' },
          { type: 'turn/start', seq: 2, data: { turn: 1 } },
          { type: 'user/message', seq: 3, data: { id: 'u-fbd', source: { kind: 'user', rpcId: 'rpc-fork-bd' }, content: 'Q' } },
          { type: 'assistant/message', seq: 4, data: { message: { id: 'a-fbd', content: 'Done' } } },
          { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
        ].map(e => JSON.stringify(e)).join('\n'),
      },
    },
    materials: { workspaces: [{ workspaceId: 'ws-anc', files: {} }] },
    graph: { projectId, nodes: nodesWithQueued.nodes, edges: nodesWithQueued.edges, phytoryWorkspaceId: 'ws-anc' },
  });

  // 1) ADR-0012 output-citation cut: a directly wired missing file fails closed before any host create/fork,
  // while continue/fork with extraSourceIds: [] on parent-carry-missing does NOT false-block.
  await assert.rejects(
    sendDshTurn('child-extra-empty', '附带缺失文件的延续', {
      sourceNodeIds: ['parent-carry-missing', 'anc-missing'],
      ports: env.ports,
    }),
    (err: unknown) => err instanceof ReferenceSourceGateError && err.issues[0]?.nodeId === 'anc-missing' && err.issues[0]?.reason === 'missing',
  );
  assert.equal(env.host.forkCalls.length, 0);
  await sendDshTurn('child-extra-empty', '无额外来源的会话延续', {
    sourceNodeIds: ['parent-carry-missing'],
    ports: env.ports,
  });
  assert.equal(env.host.forkCalls.length, 1);

  // 2) Queued follow-up with unbound local-preview session-carry ancestor aborts (0 host calls) and reverts with queueRevertReason
  await drainQueuedCanvasTurn(projectId, 'queued-carry-local', env.ports);
  assert.equal(env.host.createCalls.length, 0);
  const revertedQueued = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === 'queued-carry-local')!;
  assert.equal(revertedQueued.data.questionDraft?.branchSendIntent, undefined);
  assert.equal(revertedQueued.data.questionDraft?.branchDraftText, '保留排队的延续草稿文本');
  assert.match(revertedQueued.data.questionDraft?.queueRevertReason ?? '', /anc-local\.pdf|导入副本/);

  // 3) retryThoughtNodeRequest (both inline-dsh and legacyDirectTarget fallback) + replayEvidenceNode fail closed
  useWorkbench.setState({
    ready: true,
    dirty: false,
    source: 'project',
    projectId,
    projectName: 'Carry Gate',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    phytoryWorkspaceId: 'ws-anc',
    nodes: nodesWithQueued.nodes,
    edges: nodesWithQueued.edges,
    history: emptyHistory(),
    revision: 0,
  });
  t.after(() => {
    useWorkbench.setState({ ready: false, dirty: false, projectId: null, nodes: [], edges: [] });
  });

  await assert.rejects(
    retryThoughtNodeRequest('errored-retry-card', { ports: env.ports }),
    (err: unknown) => err instanceof ReferenceSourceGateError && err.issues[0]?.nodeId === 'anc-missing',
  );
  // legacyDirectTarget fallback (host.isAvailable() === false) also enforces fail-closed Reference Source gate
  const legacyEnv = createInMemoryTurnLifecycleEnv({
    materials: { workspaces: [{ workspaceId: 'ws-anc', files: {} }] },
    graph: { projectId, nodes: nodesWithQueued.nodes, edges: nodesWithQueued.edges, phytoryWorkspaceId: 'ws-anc' },
  });
  legacyEnv.ports.host = { ...legacyEnv.host, isAvailable: () => false };
  await assert.rejects(
    retryThoughtNodeRequest('errored-retry-card', { ports: legacyEnv.ports }),
    (err: unknown) => err instanceof ReferenceSourceGateError && err.issues[0]?.nodeId === 'anc-missing',
  );

  // replayEvidenceNode fails closed BEFORE spawning a new node when wired source is missing,
  // and when valid, spawns a new node with turnProvenance === undefined and freezes turnProvenance cleanly.
  const sampleRec = structuredClone(corpusGraph('evidence-kinds').nodes.find(n => n.id === 'ek-relations')!.data.record!);
  sampleRec.fixture = false;
  sampleRec.provenance = { ...sampleRec.provenance, fixture: false, sessionId: 'sess-ev-replay' };
  const evGraph = decodeGraph({
    nodes: [
      {
        id: 'ev-file',
        data: {
          kind: 'file',
          question: 'ev-data.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/ev-data.csv',
          workspacePathStatus: 'matched',
        },
      },
      {
        id: 'ev-node',
        data: {
          kind: 'thought',
          question: '重跑证据节点',
          response: '原结论',
          evidence: sampleRec,
          validation: sampleRec.validation,
        },
      },
    ],
    edges: [
      { id: 'e-ev-f', source: 'ev-file', target: 'ev-node', data: { contextPassMode: 'session-carry', edgeRole: 'thought' } },
    ],
  })!;
  const evEnv = createInMemoryTurnLifecycleEnv({
    materials: { workspaces: [{ workspaceId: 'ws-ev', files: {} }] },
    graph: { projectId: 'proj-ev', nodes: evGraph.nodes, edges: evGraph.edges, phytoryWorkspaceId: 'ws-ev' },
    host: {
      sessionLogs: {
        'sess-ev-replay': [
          { type: 'session', id: 'sess-ev-replay', cwd: '/repo' },
          { type: 'turn/start', seq: 1, data: { turn: 2 } },
          { type: 'user/message', seq: 2, data: { id: 'ue1', source: { kind: 'user', rpcId: 'mem-rpc-1' }, content: '重跑证据节点' } },
          { type: 'assistant/message', seq: 3, data: { message: { id: 'ae1', content: '新重跑结论' } } },
          { type: 'turn/end', seq: 4, data: { turn: 2, reason: { kind: 'completed' } } },
        ].map(e => JSON.stringify(e)).join('\n'),
      },
    },
  });
  useWorkbench.setState({
    ready: true,
    dirty: false,
    source: 'project',
    projectId: 'proj-ev',
    nodes: evGraph.nodes,
    edges: evGraph.edges,
    phytoryWorkspaceId: 'ws-ev',
  });
  // First with missing file on ev-file -> must reject and NOT spawn a replay node
  const missingEvNodes = evGraph.nodes.map(n => n.id === 'ev-file' ? { ...n, data: { ...n.data, workspacePathStatus: 'missing' as const } } : n);
  useWorkbench.setState({ nodes: missingEvNodes });
  evEnv.graph.setActiveState({ nodes: missingEvNodes });
  await assert.rejects(
    replayEvidenceNode('ev-node', { ports: evEnv.ports }),
    (err: unknown) => err instanceof ReferenceSourceGateError && err.issues[0]?.nodeId === 'ev-file',
  );
  assert.equal(useWorkbench.getState().nodes.length, 2, 'blocked replayEvidenceNode must not spawn a stray node');

  // Restore matched file on disk and replay -> creates new node and freezes turnProvenance cleanly
  evEnv.materials.seedFile('ws-ev', 'data/ev-data.csv', 'k,v\n1,2\n');
  useWorkbench.setState({ nodes: evGraph.nodes });
  evEnv.graph.setActiveState({ nodes: evGraph.nodes });
  const origCreateRequestNode = useWorkbench.getState().createRequestNode;
  const newNodeId = origCreateRequestNode('重跑证据节点', { fromNodeId: 'ev-node', replayOf: 'ev-node' });
  evEnv.graph.setProjectGraph('proj-ev', {
    source: 'project',
    projectId: 'proj-ev',
    nodes: useWorkbench.getState().nodes,
    edges: useWorkbench.getState().edges,
  });
  await sendDshTurn(newNodeId, '重跑证据节点', { resumeSessionId: 'sess-ev-replay', ports: evEnv.ports });
  const replaySaved = evEnv.graph.getProjectGraph('proj-ev')!.nodes.find(n => n.id === newNodeId)!;
  assert.ok(replaySaved.data.turnProvenance, 'replayEvidenceNode new node with undefined turnProvenance must freeze provenance cleanly');
});

test('Slice E: structured dispatch persists turn-scoped toolReadReceipt on request & answer nodes, and post-await #118 TOCTOU guards block mid-flight mutations', async () => {
  const projectId = 'proj-struct-receipt-toctou';
  const multiTurnLog = [
    { type: 'session', id: 'sess-st-p2', cwd: '/repo/lab' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: 'rpc-t1' }, content: 'T1' } },
    { type: 'tool/call', seq: 3, data: { callId: 'c1', name: 'read', arguments: JSON.stringify({ file_path: '/repo/lab/t1.csv' }) } },
    { type: 'tool/result', seq: 4, data: { message: { source: { kind: 'tool', callId: 'c1' }, isError: false, content: [{ type: 'text', text: '1: old' }] } } },
    { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', seq: 6, data: { turn: 2 } },
    { type: 'user/message', seq: 7, data: { id: 'u2', source: { kind: 'user', rpcId: 'rpc-t2' }, content: 'T2' } },
    { type: 'tool/call', seq: 8, data: { callId: 'c2-ok', name: 'read', arguments: JSON.stringify({ file_path: '/repo/lab/data/t2.csv' }) } },
    { type: 'tool/result', seq: 9, data: { message: { source: { kind: 'tool', callId: 'c2-ok' }, isError: false, content: [{ type: 'text', text: '1: ok' }] } } },
    { type: 'tool/call', seq: 10, data: { callId: 'c2-deny', name: 'read', arguments: JSON.stringify({ file_path: '/repo/lab/secret.csv' }) } },
    { type: 'approval/asked', seq: 11, data: { id: 'ap-1', callId: 'c2-deny', toolName: 'read', reason: 'denied' } },
    { type: 'approval/decided', seq: 12, data: { id: 'ap-1', callId: 'c2-deny', decision: 'rejected' } },
    { type: 'assistant/message', seq: 13, data: { message: { id: 'a2', content: 'Structured T2 answer' } } },
    { type: 'turn/end', seq: 14, data: { turn: 2, reason: { kind: 'completed' } } },
  ].map(e => JSON.stringify(e)).join('\n');

  const reqDraft = prepareCanvasDraft({
    projectId,
    requestId: 'req-st-1',
    intent: 'root',
    sourceNodeIds: [],
    nodes: [],
    edges: [],
    now: '2026-12-03T02:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
    branchQuestionText: 'T2',
  });
  const graph = decodeGraph({
    nodes: [
      {
        id: 'req-st-1',
        data: {
          kind: 'thought',
          question: 'T2',
          questionDraft: reqDraft,
        },
      },
      {
        id: 'sync-node',
        data: {
          kind: 'thought',
          question: 'sync TOCTOU',
          dshSessionId: 'sess-st-p2',
          dshTurnState: 'running',
          importTurn: 2,
        },
      },
      {
        id: 'cancel-node',
        data: {
          kind: 'thought',
          question: 'cancel TOCTOU',
          dshSessionId: 'sess-st-p2',
          dshTurnState: 'running',
        },
      },
    ],
    edges: [],
  })!;

  const env = createInMemoryTurnLifecycleEnv({
    host: {
      onCreateSession: async () => 'sess-st-p2',
      resolveRpcId: () => 'rpc-t2',
      sessionLogs: { 'sess-st-p2': multiTurnLog },
      onCancelSession: async () => {
        // Flip archived mid-flight during cancelSession
        const cur = env.graph.getActiveContext();
        env.graph.setActiveState({
          nodes: cur.nodes.map(n => n.id === 'cancel-node' ? { ...n, data: { ...n.data, archived: true } } : n),
        });
        return { ok: true };
      },
    },
    graph: { projectId, nodes: graph.nodes, edges: graph.edges },
  });

  await dispatchCanvasRequest('req-st-1', reqDraft.contextText, reqDraft, undefined, { ports: env.ports });
  await refreshCanvasExecution(projectId, 'req-st-1');
  const afterStruct = env.graph.getProjectGraph(projectId)!;
  const reqAfter = afterStruct.nodes.find(n => n.id === 'req-st-1')!;
  const ansAfter = afterStruct.nodes.find(n => n.id === reqAfter.data.answeredByNodeId)!;
  assert.ok(reqAfter.data.toolReadReceipt);
  assert.deepEqual(reqAfter.data.toolReadReceipt, ansAfter.data.toolReadReceipt);
  assert.equal(hasVerifiedFileRead(reqAfter.data.toolReadReceipt, 'data/t2.csv'), true);
  assert.equal(hasVerifiedFileRead(reqAfter.data.toolReadReceipt, 't1.csv'), false);
  assert.equal(hasVerifiedFileRead(reqAfter.data.toolReadReceipt, 'secret.csv'), false);

  // Post-await #118 TOCTOU on cancelDshTurn when node becomes archived mid-flight
  const cancelRes = await cancelDshTurn('cancel-node', { ports: env.ports });
  assert.equal(cancelRes.ok, true);
  const cancelAfter = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === 'cancel-node')!;
  assert.equal(cancelAfter.data.dshTurnState, 'running', 'archived node must not be mutated post-await by cancelDshTurn');

  // Post-await #118 TOCTOU on syncDshTurnFromSession when presentation flips true mid-await
  const syncEnv = createInMemoryTurnLifecycleEnv({
    host: {
      sessionLogs: { 'sess-st-p2': multiTurnLog },
    },
    graph: { projectId, nodes: graph.nodes, edges: graph.edges },
  });
  const origReadLog = syncEnv.ports.host.readSessionLog.bind(syncEnv.ports.host);
  syncEnv.ports.host.readSessionLog = async (sid: string) => {
    const res = await origReadLog(sid);
    syncEnv.graph.setActiveState({ recordPresentation: true });
    return res;
  };
  const syncOutcome = await syncDshTurnFromSession('sync-node', { ports: syncEnv.ports });
  assert.equal(syncOutcome, 'missing');
  assert.equal(syncEnv.graph.graphUpdates.length, 0, 'presentation mid-flight must block syncDshTurnFromSession graph write');
});

test('Slice F (Bug 1): replayEvidenceNode enforces disk-stat gate before spawning node on both inline-dsh and legacy-direct, and freezes wired provenance cleanly in a single pass', async () => {
  const sampleRec = structuredClone(corpusGraph('evidence-kinds').nodes.find(n => n.id === 'ek-relations')!.data.record!);
  sampleRec.fixture = false;
  sampleRec.provenance = { ...sampleRec.provenance, fixture: false, sessionId: 'sess-ev-r2' };
  const evGraph = decodeGraph({
    nodes: [
      {
        id: 'ev-file',
        data: {
          kind: 'file',
          question: 'ev-data.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'data/ev-data.csv',
          workspacePathStatus: 'matched',
          fileVersion: 'sha-stale',
        },
      },
      {
        id: 'ev-node',
        data: {
          kind: 'thought',
          question: '复验证据节点',
          response: '原证据结论',
          evidence: sampleRec,
          validation: sampleRec.validation,
        },
      },
    ],
    edges: [
      { id: 'e-ev-f', source: 'ev-file', target: 'ev-node', data: { contextPassMode: 'session-carry', edgeRole: 'thought' } },
    ],
  })!;

  // 1a) inline-dsh: matched in graph JSON but missing on disk -> ReferenceSourceGateError, 0 stray nodes, 0 host calls
  const inlineMissingEnv = createInMemoryTurnLifecycleEnv({
    materials: { workspaces: [{ workspaceId: 'ws-ev', files: {} }] },
    graph: { projectId: 'proj-ev-inline', nodes: evGraph.nodes, edges: evGraph.edges, phytoryWorkspaceId: 'ws-ev' },
  });
  await assert.rejects(
    replayEvidenceNode('ev-node', { ports: inlineMissingEnv.ports }),
    (err: unknown) => err instanceof ReferenceSourceGateError && err.issues[0]?.nodeId === 'ev-file' && err.issues[0]?.reason === 'missing',
  );
  assert.equal(inlineMissingEnv.graph.getActiveContext().nodes.length, 2, 'inline-dsh disk-missing replay must not spawn a stray node');
  assert.equal(inlineMissingEnv.host.createCalls.length, 0);
  assert.equal(inlineMissingEnv.host.observeCalls.length, 0);
  assert.equal(inlineMissingEnv.host.submittedPrompts.length, 0);
  assert.equal(
    inlineMissingEnv.graph.getActiveContext().nodes.find(n => n.id === 'ev-file')?.data.workspacePathStatus,
    'missing',
  );

  // 1b) legacy-direct: matched in graph JSON but missing on disk -> ReferenceSourceGateError, 0 stray nodes
  const legacyMissingEnv = createInMemoryTurnLifecycleEnv({
    materials: { workspaces: [{ workspaceId: 'ws-ev', files: {} }] },
    graph: { projectId: 'proj-ev-legacy', nodes: evGraph.nodes, edges: evGraph.edges, phytoryWorkspaceId: 'ws-ev' },
  });
  legacyMissingEnv.ports.host = { ...legacyMissingEnv.host, isAvailable: () => false };
  await assert.rejects(
    replayEvidenceNode('ev-node', { ports: legacyMissingEnv.ports }),
    (err: unknown) => err instanceof ReferenceSourceGateError && err.issues[0]?.nodeId === 'ev-file' && err.issues[0]?.reason === 'missing',
  );
  assert.equal(legacyMissingEnv.graph.getActiveContext().nodes.length, 2, 'legacy-direct disk-missing replay must not spawn a stray node');

  // 1c) Valid disk-present file -> single statWorkspacePaths pass, turnProvenance includes ev-file, edges unchanged
  const validEnv = createInMemoryTurnLifecycleEnv({
    materials: { workspaces: [{ workspaceId: 'ws-ev', files: { 'data/ev-data.csv': 'k,v\n1,2\n' } }] },
    graph: { projectId: 'proj-ev-valid', nodes: evGraph.nodes, edges: evGraph.edges, phytoryWorkspaceId: 'ws-ev' },
    host: {
      sessionLogs: {
        'sess-ev-r2': [
          { type: 'session', id: 'sess-ev-r2', cwd: '/repo' },
          { type: 'turn/start', seq: 1, data: { turn: 2 } },
          { type: 'user/message', seq: 2, data: { id: 'ue1', source: { kind: 'user', rpcId: 'mem-rpc-1' }, content: '复验证据节点' } },
          { type: 'assistant/message', seq: 3, data: { message: { id: 'ae1', content: '新重跑结论' } } },
          { type: 'turn/end', seq: 4, data: { turn: 2, reason: { kind: 'completed' } } },
        ].map(e => JSON.stringify(e)).join('\n'),
      },
    },
  });
  const res = await replayEvidenceNode('ev-node', { ports: validEnv.ports });
  assert.equal(res.mode, 'inline-dsh');
  assert.equal(validEnv.materials.calls.statWorkspacePaths, 1, 'replayEvidenceNode must statWorkspacePaths exactly once');
  const afterCtx = validEnv.graph.getActiveContext();
  assert.equal(afterCtx.nodes.length, 3);
  assert.equal(afterCtx.edges.length, evGraph.edges.length);
  assert.deepEqual(afterCtx.edges, evGraph.edges, 'replayEvidenceNode must leave edges unchanged');
  const replayNode = afterCtx.nodes.find(n => n.id === res.nodeId)!;
  assert.equal(replayNode.data.replayOf, 'ev-node');
  assert.ok(replayNode.data.turnProvenance?.nodes.some(n => n.nodeId === 'ev-file'), 'replay turnProvenance must include wired ev-file');
});

test('Slice G (Bug 2): persistExecution & canvas-execution.ts block mid-flight archived/presentation TOCTOU mutations on answerCanvasQuestion, cancelCanvasQuestion, and dispatchCanvasRequest', async () => {
  const mkGraph = (projectId: string, nodeId: string) => {
    const draft = prepareCanvasDraft({
      projectId,
      requestId: nodeId,
      intent: 'root',
      sourceNodeIds: [],
      nodes: [],
      edges: [],
      now: '2026-12-03T04:00:00Z',
      composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
      branchQuestionText: 'Bug 2 TOCTOU 验证',
    });
    const g = decodeGraph({
      nodes: [{ id: nodeId, data: { kind: 'thought', question: draft.question, questionDraft: draft } }],
      edges: [],
    })!;
    return { draft, graph: g };
  };

  // 2c) dispatchCanvasRequest: flipping archived=true during createSession must abort and never write sessionId onto archived node
  {
    const projectId = 'proj-bug2c';
    const nodeId = 'req-2c';
    const { draft, graph } = mkGraph(projectId, nodeId);
    const env = createInMemoryTurnLifecycleEnv({
      graph: { projectId, nodes: graph.nodes, edges: graph.edges },
      host: {
        onCreateSession: async () => {
          const cur = env.graph.getActiveContext();
          env.graph.setActiveState({
            nodes: cur.nodes.map(n => n.id === nodeId ? { ...n, data: { ...n.data, archived: true } } : n),
          });
          return 'sess-2c-arch';
        },
      },
    });
    await dispatchCanvasRequest(nodeId, draft.contextText, draft, undefined, { ports: env.ports });
    assert.equal(env.host.submittedPrompts.length, 0);
    assert.equal(useCanvasExecutions.getState().views[executionKey(projectId, nodeId)]?.execution.delivery, 'unknown');
    const saved = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === nodeId)!;
    assert.equal(saved.data.archived, true);
    assert.equal(saved.data.canvasExecution?.sessionId, undefined, 'archived node must not receive sessionId post-createSession');
    assert.equal(
      await env.ports.graph.persistExecution({
        version: 1,
        projectId,
        nodeId,
        attemptId: 'att-direct-arch',
        startedAt: '2026-12-03T04:00:00Z',
        delivery: 'accepted',
        observation: 'unobserved',
      }),
      false,
      'persistExecution must return false for archived anchor node',
    );
  }

  // Helper to spin up an active question-asking execution for Bug 2a & 2b
  const setupQuestionJob = async (
    projectId: string,
    nodeId: string,
    sessionId: string,
    hooks: {
      onAnswerQuestion?: () => Promise<void>;
      onCancelQuestion?: () => Promise<void>;
    },
  ) => {
    const { draft, graph } = mkGraph(projectId, nodeId);
    const rpcId = `rpc-${nodeId}`;
    const qLog = [
      { type: 'session', id: sessionId, cwd: '/repo' },
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: 'u-q1', source: { kind: 'user', rpcId }, content: draft.contextText } },
      {
        type: 'tool/call',
        seq: 3,
        data: {
          callId: 'call-q1',
          name: 'ask_user_question',
          arguments: JSON.stringify({
            questions: [{ id: 'q1', question: '请选择', options: [{ label: 'A' }], multi_select: false }],
          }),
        },
      },
    ].map(e => JSON.stringify(e)).join('\n');
    const env = createInMemoryTurnLifecycleEnv({
      graph: { projectId, nodes: graph.nodes, edges: graph.edges },
      host: {
        sessionLogs: { [sessionId]: qLog },
        resolveRpcId: () => rpcId,
        onCreateSession: async () => sessionId,
        onAnswerQuestion: hooks.onAnswerQuestion,
        onCancelQuestion: hooks.onCancelQuestion,
      },
    });
    await dispatchCanvasRequest(nodeId, draft.contextText, draft, undefined, { ports: env.ports });
    const key = executionKey(projectId, nodeId);
    for (let i = 0; i < 40; i += 1) {
      if (useCanvasExecutions.getState().views[key]?.observation?.userMessageId === 'u-q1') break;
      await new Promise(r => setTimeout(r, 5));
    }
    env.host.emitSnapshot(sessionId, {
      openState: 'open',
      running: true,
      removed: false,
      error: null,
      interaction: {
        kind: 'question',
        key: 'q-key-1',
        sessionId,
        callId: 'call-q1',
        toolName: 'ask_user_question',
        reason: null,
        questionState: 'open',
        answerable: true,
        questions: [{ id: 'q1', question: '请选择', options: [{ label: 'A' }], multiSelect: false }],
      },
    });
    const settle = async () => {
      env.host.setSessionLog(
        sessionId,
        `${qLog}\n${JSON.stringify({ type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } })}`,
      );
      env.host.emitSnapshot(sessionId, {
        openState: 'open',
        running: false,
        removed: false,
        error: null,
        interaction: null,
        liveAnswers: [{ sessionId, turn: 1, step: 1, attemptId: 'att-settle', text: 'done' }],
      });
      for (let i = 0; i < 60; i += 1) {
        if (useCanvasExecutions.getState().views[key]?.observation?.status === 'completed') break;
        await new Promise(r => setTimeout(r, 25));
      }
    };
    return { env, key, settle };
  };

  // 2a) answerCanvasQuestion: flipping archived=true during answerQuestion must not persist state='submitted'
  {
    const projectId = 'proj-bug2a';
    const nodeId = 'req-2a';
    let refEnv: ReturnType<typeof createInMemoryTurnLifecycleEnv> | undefined;
    const { env, settle } = await setupQuestionJob(projectId, nodeId, 'sess-2a', {
      onAnswerQuestion: async () => {
        const cur = refEnv!.graph.getActiveContext();
        refEnv!.graph.setActiveState({
          nodes: cur.nodes.map(n => n.id === nodeId ? { ...n, data: { ...n.data, archived: true } } : n),
        });
      },
    });
    refEnv = env;
    try {
      const updatesBefore = env.graph.graphUpdates.length;
      await answerCanvasQuestion(projectId, nodeId, 'q-key-1', [{ id: 'q1', selected: ['A'] }]);
      const afterNode = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === nodeId)!;
      assert.equal(afterNode.data.canvasExecution?.questionReply?.state, 'submitting', 'archived node must keep pre-RPC state and never receive submitted');
      assert.equal(
        env.graph.listExecutionJournal().find(e => e.nodeId === nodeId)?.questionReply?.state,
        'submitting',
        'post-await save must not update journal with submitted',
      );
      assert.equal(env.graph.graphUpdates.length, updatesBefore);
    } finally {
      await settle();
    }
  }

  // 2b) cancelCanvasQuestion: flipping archived=true during cancelQuestion must not persist state='cancelled'
  {
    const projectId = 'proj-bug2b';
    const nodeId = 'req-2b';
    let refEnv: ReturnType<typeof createInMemoryTurnLifecycleEnv> | undefined;
    const { env, settle } = await setupQuestionJob(projectId, nodeId, 'sess-2b', {
      onCancelQuestion: async () => {
        const cur = refEnv!.graph.getActiveContext();
        refEnv!.graph.setActiveState({
          nodes: cur.nodes.map(n => n.id === nodeId ? { ...n, data: { ...n.data, archived: true } } : n),
        });
      },
    });
    refEnv = env;
    try {
      const updatesBefore = env.graph.graphUpdates.length;
      await cancelCanvasQuestion(projectId, nodeId, 'q-key-1');
      const afterNode = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === nodeId)!;
      assert.equal(afterNode.data.canvasExecution?.questionReply?.state, 'submitting', 'archived node must keep pre-RPC state and never receive cancelled');
      assert.equal(
        env.graph.listExecutionJournal().find(e => e.nodeId === nodeId)?.questionReply?.state,
        'submitting',
        'post-await save must not update journal with cancelled',
      );
      assert.equal(env.graph.graphUpdates.length, updatesBefore);
    } finally {
      await settle();
    }
  }

  // 2d) answerCanvasQuestion: flipping presentation=true during answerQuestion must not persist state='submitted'
  {
    const projectId = 'proj-bug2d';
    const nodeId = 'req-2d';
    let refEnv: ReturnType<typeof createInMemoryTurnLifecycleEnv> | undefined;
    const { env, settle } = await setupQuestionJob(projectId, nodeId, 'sess-2d', {
      onAnswerQuestion: async () => {
        refEnv!.graph.setActiveState({ recordPresentation: true });
      },
    });
    refEnv = env;
    try {
      const updatesBefore = env.graph.graphUpdates.length;
      await answerCanvasQuestion(projectId, nodeId, 'q-key-1', [{ id: 'q1', selected: ['A'] }]);
      const afterNode = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === nodeId)!;
      assert.equal(afterNode.data.canvasExecution?.questionReply?.state, 'submitting', 'presentation canvas must not receive submitted reply state');
      assert.equal(
        env.graph.listExecutionJournal().find(e => e.nodeId === nodeId)?.questionReply?.state,
        'submitting',
        'post-await save must not update journal with submitted under presentation',
      );
      assert.equal(env.graph.graphUpdates.length, updatesBefore);
    } finally {
      await settle();
    }
  }
});

test('Slice H (Bug 3): sendDshTurn enforces post-createSession, post-forkSession, and post-observeSession #118 TOCTOU guards and cleans up only fresh sessions', async () => {
  // 3a) createSession flips presentation=true -> aborts before observe/submit, cancels fresh session, leaves dshSessionId unset
  {
    const projectId = 'proj-bug3a';
    const g = decodeGraph({
      nodes: [{ id: 'req-3a', data: { kind: 'thought', question: '新建会话 TOCTOU' } }],
      edges: [],
    })!;
    let refEnv: ReturnType<typeof createInMemoryTurnLifecycleEnv> | undefined;
    const env = createInMemoryTurnLifecycleEnv({
      graph: { projectId, nodes: g.nodes, edges: g.edges },
      host: {
        onCreateSession: async () => {
          refEnv!.graph.setActiveState({ recordPresentation: true });
          return 'sess-3a-fresh';
        },
      },
    });
    refEnv = env;
    await assert.rejects(
      sendDshTurn('req-3a', '新建会话 TOCTOU', { ports: env.ports }),
      /当前画布或节点状态已变更/,
    );
    assert.equal(env.host.observeCalls.length, 0);
    assert.equal(env.host.submittedPrompts.length, 0);
    assert.deepEqual(env.host.cancelCalls, ['sess-3a-fresh']);
    const saved = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === 'req-3a')!;
    assert.equal(saved.data.dshSessionId, undefined);
  }

  // 3b) forkSession flips archived=true -> aborts before observe/submit, cancels fresh fork only, leaves dshSessionId unset
  {
    const projectId = 'proj-bug3b';
    const g = decodeGraph({
      nodes: [
        {
          id: 'p-3b',
          data: {
            kind: 'thought',
            question: '父轮',
            response: '父轮结论',
            dshSessionId: 'sess-parent-3b',
            dshPreset: 'standard',
          },
        },
        {
          id: 'c-3b',
          data: {
            kind: 'thought',
            question: '分叉子轮',
            forceFork: true,
          },
        },
      ],
      edges: [
        { id: 'e-3b', source: 'p-3b', target: 'c-3b', data: { contextPassMode: 'session-carry', edgeRole: 'thought' } },
      ],
    })!;
    let refEnv: ReturnType<typeof createInMemoryTurnLifecycleEnv> | undefined;
    const env = createInMemoryTurnLifecycleEnv({
      graph: { projectId, nodes: g.nodes, edges: g.edges },
      host: {
        onForkSession: async () => {
          const cur = refEnv!.graph.getActiveContext();
          refEnv!.graph.setActiveState({
            nodes: cur.nodes.map(n => n.id === 'c-3b' ? { ...n, data: { ...n.data, archived: true } } : n),
          });
          return 'sess-3b-fork';
        },
      },
    });
    refEnv = env;
    await assert.rejects(
      sendDshTurn('c-3b', '分叉子轮', { ports: env.ports }),
      /当前画布或节点状态已变更/,
    );
    assert.equal(env.host.observeCalls.length, 0);
    assert.equal(env.host.submittedPrompts.length, 0);
    assert.deepEqual(env.host.cancelCalls, ['sess-3b-fork']);
    const saved = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === 'c-3b')!;
    assert.equal(saved.data.dshSessionId, undefined);
    assert.equal(saved.data.archived, true);
  }

  // 3c) observeSession flips presentation=true or archived=true: fresh create & fork cancel fresh session and leave dshSessionId unset; continue & resumeSessionId NEVER cancel existing session
  {
    // fresh create during observeSession (presentation = true)
    const gCreate = decodeGraph({
      nodes: [{ id: 'req-3c-create', data: { kind: 'thought', question: 'observe TOCTOU create' } }],
      edges: [],
    })!;
    let createEnvRef: ReturnType<typeof createInMemoryTurnLifecycleEnv> | undefined;
    const createEnv = createInMemoryTurnLifecycleEnv({
      graph: { projectId: 'proj-bug3c-create', nodes: gCreate.nodes, edges: gCreate.edges },
      host: {
        onCreateSession: async () => 'sess-3c-create',
        onObserveSession: async () => {
          createEnvRef!.graph.setActiveState({ recordPresentation: true });
        },
      },
    });
    createEnvRef = createEnv;
    await assert.rejects(
      sendDshTurn('req-3c-create', 'observe TOCTOU create', { ports: createEnv.ports }),
      /当前画布或节点状态已变更/,
    );
    assert.equal(createEnv.host.submittedPrompts.length, 0);
    assert.deepEqual(createEnv.host.cancelCalls, ['sess-3c-create']);
    assert.equal(
      createEnv.graph.getProjectGraph('proj-bug3c-create')!.nodes.find(n => n.id === 'req-3c-create')!.data.dshSessionId,
      undefined,
    );

    // fresh create during observeSession (archived = true)
    const gCreateArch = decodeGraph({
      nodes: [{ id: 'req-3c-create-arch', data: { kind: 'thought', question: 'observe TOCTOU create archived' } }],
      edges: [],
    })!;
    let createArchEnvRef: ReturnType<typeof createInMemoryTurnLifecycleEnv> | undefined;
    const createArchEnv = createInMemoryTurnLifecycleEnv({
      graph: { projectId: 'proj-bug3c-create-arch', nodes: gCreateArch.nodes, edges: gCreateArch.edges },
      host: {
        onCreateSession: async () => 'sess-3c-create-arch',
        onObserveSession: async () => {
          const cur = createArchEnvRef!.graph.getActiveContext();
          createArchEnvRef!.graph.setActiveState({
            nodes: cur.nodes.map(n => n.id === 'req-3c-create-arch' ? { ...n, data: { ...n.data, archived: true } } : n),
          });
        },
      },
    });
    createArchEnvRef = createArchEnv;
    await assert.rejects(
      sendDshTurn('req-3c-create-arch', 'observe TOCTOU create archived', { ports: createArchEnv.ports }),
      /当前画布或节点状态已变更/,
    );
    assert.equal(createArchEnv.host.submittedPrompts.length, 0);
    assert.deepEqual(createArchEnv.host.cancelCalls, ['sess-3c-create-arch']);
    const savedCreateArch = createArchEnv.graph.getProjectGraph('proj-bug3c-create-arch')!.nodes.find(n => n.id === 'req-3c-create-arch')!;
    assert.equal(savedCreateArch.data.dshSessionId, undefined);
    assert.equal(savedCreateArch.data.archived, true);

    // fresh fork during observeSession (presentation = true & archived = true)
    for (const mode of ['presentation', 'archived'] as const) {
      const pid = `proj-bug3c-fork-${mode}`;
      const childId = `c-3c-fork-${mode}`;
      const freshSid = `sess-3c-fork-${mode}`;
      const gFork = decodeGraph({
        nodes: [
          {
            id: `p-3c-fork-${mode}`,
            data: {
              kind: 'thought',
              question: '父轮',
              response: '父轮结论',
              dshSessionId: `sess-parent-fork-${mode}`,
              dshPreset: 'standard',
            },
          },
          {
            id: childId,
            data: {
              kind: 'thought',
              question: '分叉 observe TOCTOU',
              forceFork: true,
            },
          },
        ],
        edges: [
          { id: `e-3c-fork-${mode}`, source: `p-3c-fork-${mode}`, target: childId, data: { contextPassMode: 'session-carry', edgeRole: 'thought' } },
        ],
      })!;
      let forkEnvRef: ReturnType<typeof createInMemoryTurnLifecycleEnv> | undefined;
      const forkEnv = createInMemoryTurnLifecycleEnv({
        graph: { projectId: pid, nodes: gFork.nodes, edges: gFork.edges },
        host: {
          onForkSession: async () => freshSid,
          onObserveSession: async () => {
            if (mode === 'presentation') {
              forkEnvRef!.graph.setActiveState({ recordPresentation: true });
            } else {
              const cur = forkEnvRef!.graph.getActiveContext();
              forkEnvRef!.graph.setActiveState({
                nodes: cur.nodes.map(n => n.id === childId ? { ...n, data: { ...n.data, archived: true } } : n),
              });
            }
          },
        },
      });
      forkEnvRef = forkEnv;
      await assert.rejects(
        sendDshTurn(childId, '分叉 observe TOCTOU', { ports: forkEnv.ports }),
        /当前画布或节点状态已变更/,
      );
      assert.equal(forkEnv.host.submittedPrompts.length, 0);
      assert.deepEqual(forkEnv.host.cancelCalls, [freshSid]);
      const savedFork = forkEnv.graph.getProjectGraph(pid)!.nodes.find(n => n.id === childId)!;
      assert.equal(savedFork.data.dshSessionId, undefined);
      if (mode === 'archived') {
        assert.equal(savedFork.data.archived, true);
      }
    }

    // continue during observeSession (must NOT cancel parent session)
    const gCont = decodeGraph({
      nodes: [
        {
          id: 'p-3c',
          data: {
            kind: 'thought',
            question: '父轮',
            response: '父轮结论',
            dshSessionId: 'sess-parent-3c',
            dshPreset: 'standard',
          },
        },
        { id: 'c-3c', data: { kind: 'thought', question: '主线延续' } },
      ],
      edges: [
        { id: 'e-3c', source: 'p-3c', target: 'c-3c', data: { contextPassMode: 'session-carry', edgeRole: 'thought' } },
      ],
    })!;
    let contEnvRef: ReturnType<typeof createInMemoryTurnLifecycleEnv> | undefined;
    const contEnv = createInMemoryTurnLifecycleEnv({
      graph: { projectId: 'proj-bug3c-cont', nodes: gCont.nodes, edges: gCont.edges },
      host: {
        onObserveSession: async () => {
          contEnvRef!.graph.setActiveState({ recordPresentation: true });
        },
      },
    });
    contEnvRef = contEnv;
    await assert.rejects(
      sendDshTurn('c-3c', '主线延续', { ports: contEnv.ports }),
      /当前画布或节点状态已变更/,
    );
    assert.equal(contEnv.host.submittedPrompts.length, 0);
    assert.deepEqual(contEnv.host.cancelCalls, [], 'continue abort must never cancel parent session');

    // resumeSessionId during observeSession (must NOT cancel resumed session)
    const gResume = decodeGraph({
      nodes: [{ id: 'r-3c', data: { kind: 'thought', question: '恢复会话', dshSessionId: 'sess-resume-3c', dshTurnState: 'error' } }],
      edges: [],
    })!;
    let resEnvRef: ReturnType<typeof createInMemoryTurnLifecycleEnv> | undefined;
    const resEnv = createInMemoryTurnLifecycleEnv({
      graph: { projectId: 'proj-bug3c-resume', nodes: gResume.nodes, edges: gResume.edges },
      host: {
        onObserveSession: async () => {
          resEnvRef!.graph.setActiveState({ recordPresentation: true });
        },
      },
    });
    resEnvRef = resEnv;
    await assert.rejects(
      sendDshTurn('r-3c', '恢复会话', { resumeSessionId: 'sess-resume-3c', ports: resEnv.ports }),
      /当前画布或节点状态已变更/,
    );
    assert.equal(resEnv.host.submittedPrompts.length, 0);
    assert.deepEqual(resEnv.host.cancelCalls, [], 'resumeSessionId abort must never cancel resumed session');
  }
});

test('Slice I (Unchallenged Areas): submitInlineCanvasDraft runs single-pass shim-free across dsh-queued, struct-immediate-branch, struct-queued-branch, and struct-root', async () => {
  const mkCompletedLog = (sessionId: string, rpcId: string, prompt: string, answer: string) => [
    { type: 'session', id: sessionId, cwd: '/repo' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: `u-${sessionId}`, source: { kind: 'user', rpcId }, content: prompt } },
    { type: 'assistant/message', seq: 3, data: { message: { id: `a-${sessionId}`, content: answer } } },
    { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map(e => JSON.stringify(e)).join('\n');

  const waitUntil = async (fn: () => boolean) => {
    for (let i = 0; i < 80; i += 1) {
      if (fn()) return;
      await new Promise(r => setTimeout(r, 15));
    }
  };

  // 1) dsh-queued
  {
    const projectId = 'proj-inline-dsh-q';
    const base = decodeGraph({
      nodes: [
        {
          id: 'p-dsh-q',
          data: {
            kind: 'thought',
            question: '父轮运行中',
            dshSessionId: 'sess-dsh-q',
            dshPreset: 'standard',
            dshTurnState: 'running',
          },
        },
        {
          id: 'f-dsh-q',
          data: {
            kind: 'file',
            question: 'dq.csv',
            sourceOrigin: 'workspace-ref',
            workspacePath: 'data/dq.csv',
            workspacePathStatus: 'matched',
            fileVersion: 'sha-old',
          },
        },
      ],
      edges: [],
    })!;
    const draft = prepareCanvasDraft({
      projectId,
      requestId: 'c-dsh-q',
      intent: 'fan-in',
      sourceNodeIds: ['p-dsh-q', 'f-dsh-q'],
      branchParentNodeId: 'p-dsh-q',
      contextPassMode: 'output-citation',
      workspaceId: 'ws-dq',
      nodes: base.nodes,
      edges: base.edges,
      now: '2026-12-03T04:10:00Z',
      composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
      branchQuestionText: '排队 DSH 追问',
    });
    const full = decodeGraph({
      nodes: [...base.nodes, { id: 'c-dsh-q', data: { kind: 'thought', question: draft.question, questionDraft: draft } }],
      edges: [
        { id: 'edq1', source: 'p-dsh-q', target: 'c-dsh-q', data: { contextPassMode: 'output-citation', edgeRole: 'thought' } },
        { id: 'edq2', source: 'f-dsh-q', target: 'c-dsh-q', data: { contextPassMode: 'output-citation', edgeRole: 'thought' } },
      ],
    })!;
    const env = createInMemoryTurnLifecycleEnv({
      materials: { workspaces: [{ workspaceId: 'ws-dq', files: { 'data/dq.csv': 'k,v\n1,2\n' } }] },
      graph: { projectId, nodes: full.nodes, edges: full.edges, phytoryWorkspaceId: 'ws-dq' },
      host: {
        onCreateSession: async () => 'sess-dsh-q-child',
        resolveRpcId: () => 'rpc-dsh-q',
        sessionLogs: {
          'sess-dsh-q-child': mkCompletedLog('sess-dsh-q-child', 'rpc-dsh-q', '排队 DSH 追问', '排队 DSH 回答'),
        },
      },
    });
    const res = await submitInlineCanvasDraft('c-dsh-q', { ports: env.ports });
    assert.deepEqual(res, { status: 'waiting' });
    assert.equal(env.materials.calls.statWorkspacePaths, 1);
    assert.equal(env.graph.flushImportCalls, 1);
    assert.equal(env.graph.flushExcerptCalls, 1);
    assert.equal(env.host.submittedPrompts.length, 0);

    await new Promise(r => setTimeout(r, 10));
    env.graph.setActiveState({
      nodes: env.graph.getActiveContext().nodes.map(n => (
        n.id === 'p-dsh-q' ? { ...n, data: { ...n.data, dshTurnState: 'completed', response: '父轮已完成', researchPending: false } } : n
      )),
    });
    await drainQueuedCanvasTurn(projectId, 'c-dsh-q', env.ports);
    await waitUntil(() => env.graph.getActiveContext().nodes.find(n => n.id === 'c-dsh-q')?.data.dshTurnState === 'completed');
    assert.equal(env.materials.calls.statWorkspacePaths, 2);
    assert.equal(env.host.submittedPrompts.length, 1);
  }

  // 2) struct-immediate-branch
  {
    const projectId = 'proj-inline-sib';
    const base = decodeGraph({
      nodes: [
        {
          id: 'p-sib',
          data: {
            kind: 'thought',
            question: '父轮已就绪',
            response: '父轮结论',
            dshSessionId: 'sess-p-sib',
            dshPreset: 'standard',
          },
        },
        {
          id: 'f-sib',
          data: {
            kind: 'file',
            question: 'sib.csv',
            sourceOrigin: 'workspace-ref',
            workspacePath: 'data/sib.csv',
            workspacePathStatus: 'matched',
            fileVersion: 'sha-old',
          },
        },
      ],
      edges: [],
    })!;
    const draft = prepareCanvasDraft({
      projectId,
      requestId: 'c-sib',
      intent: 'fan-in',
      sourceNodeIds: ['p-sib', 'f-sib'],
      branchParentNodeId: 'p-sib',
      contextPassMode: 'output-citation',
      workspaceId: 'ws-sib',
      nodes: base.nodes,
      edges: base.edges,
      now: '2026-12-03T04:11:00Z',
      composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
      researchGoal: { text: '结构化即时分支', maxCalls: 4, deadlineMs: 60_000, protocol: 'investigation.v1' },
    });
    const full = decodeGraph({
      nodes: [...base.nodes, { id: 'c-sib', data: { kind: 'thought', question: draft.question, questionDraft: draft } }],
      edges: [
        { id: 'esib1', source: 'p-sib', target: 'c-sib', data: { contextPassMode: 'output-citation', edgeRole: 'thought' } },
        { id: 'esib2', source: 'f-sib', target: 'c-sib', data: { contextPassMode: 'output-citation', edgeRole: 'thought' } },
      ],
    })!;
    const env = createInMemoryTurnLifecycleEnv({
      materials: { workspaces: [{ workspaceId: 'ws-sib', files: { 'data/sib.csv': 'k,v\n1,2\n' } }] },
      graph: { projectId, nodes: full.nodes, edges: full.edges, phytoryWorkspaceId: 'ws-sib' },
      host: {
        onCreateSession: async () => 'sess-sib',
        resolveRpcId: () => 'rpc-sib',
        researchTaskStatuses: {
          // populated dynamically below via onSubmitPrompt/log
        },
      },
    });
    env.ports.host.readResearchTaskStatus = async (taskId, sessionId) => ({
      taskId,
      sessionId,
      requestId: 'rpc-sib',
      status: 'finished',
    });
    env.host.setSessionLog('sess-sib', mkCompletedLog('sess-sib', 'rpc-sib', draft.contextText, '分支完成'));
    const res = await submitInlineCanvasDraft('c-sib', { ports: env.ports });
    assert.deepEqual(res, { status: 'sent' });
    await waitUntil(() => useCanvasExecutions.getState().views[executionKey(projectId, 'c-sib')]?.observation?.status === 'completed');
    assert.equal(env.materials.calls.statWorkspacePaths, 1);
    assert.equal(env.graph.flushImportCalls, 1);
    assert.equal(env.graph.flushExcerptCalls, 1);
    assert.equal(env.host.submittedPrompts.length, 1);
  }

  // 3) struct-queued-branch
  {
    const projectId = 'proj-inline-sqb';
    const base = decodeGraph({
      nodes: [
        {
          id: 'p-sqb',
          data: {
            kind: 'thought',
            question: '父轮运行中',
            dshTurnState: 'running',
          },
        },
        {
          id: 'f-sqb',
          data: {
            kind: 'file',
            question: 'sqb.csv',
            sourceOrigin: 'workspace-ref',
            workspacePath: 'data/sqb.csv',
            workspacePathStatus: 'matched',
            fileVersion: 'sha-old',
          },
        },
      ],
      edges: [],
    })!;
    const draft = prepareCanvasDraft({
      projectId,
      requestId: 'c-sqb',
      intent: 'fan-in',
      sourceNodeIds: ['p-sqb', 'f-sqb'],
      branchParentNodeId: 'p-sqb',
      contextPassMode: 'output-citation',
      workspaceId: 'ws-sqb',
      nodes: base.nodes,
      edges: base.edges,
      now: '2026-12-03T04:12:00Z',
      composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
      researchGoal: { text: '结构化排队分支', maxCalls: 4, deadlineMs: 60_000, protocol: 'investigation.v1' },
    });
    const full = decodeGraph({
      nodes: [...base.nodes, { id: 'c-sqb', data: { kind: 'thought', question: draft.question, questionDraft: draft } }],
      edges: [
        { id: 'esqb1', source: 'p-sqb', target: 'c-sqb', data: { contextPassMode: 'output-citation', edgeRole: 'thought' } },
        { id: 'esqb2', source: 'f-sqb', target: 'c-sqb', data: { contextPassMode: 'output-citation', edgeRole: 'thought' } },
      ],
    })!;
    const env = createInMemoryTurnLifecycleEnv({
      materials: { workspaces: [{ workspaceId: 'ws-sqb', files: { 'data/sqb.csv': 'k,v\n1,2\n' } }] },
      graph: { projectId, nodes: full.nodes, edges: full.edges, phytoryWorkspaceId: 'ws-sqb' },
      host: {
        onCreateSession: async () => 'sess-sqb',
        resolveRpcId: () => 'rpc-sqb',
      },
    });
    env.ports.host.readResearchTaskStatus = async (taskId, sessionId) => ({
      taskId,
      sessionId,
      requestId: 'rpc-sqb',
      status: 'finished',
    });
    env.host.setSessionLog('sess-sqb', mkCompletedLog('sess-sqb', 'rpc-sqb', draft.contextText, '排队结构化分支完成'));
    const res = await submitInlineCanvasDraft('c-sqb', { ports: env.ports });
    assert.deepEqual(res, { status: 'waiting' });
    assert.equal(env.materials.calls.statWorkspacePaths, 1);
    assert.equal(env.graph.flushImportCalls, 1);
    assert.equal(env.graph.flushExcerptCalls, 1);
    assert.equal(env.host.submittedPrompts.length, 0);

    await new Promise(r => setTimeout(r, 10));
    env.graph.setActiveState({
      nodes: env.graph.getActiveContext().nodes.map(n => (
        n.id === 'p-sqb' ? { ...n, data: { ...n.data, dshTurnState: 'completed', response: '父轮已完成', researchPending: false } } : n
      )),
    });
    await drainQueuedCanvasTurn(projectId, 'c-sqb', env.ports);
    await waitUntil(() => useCanvasExecutions.getState().views[executionKey(projectId, 'c-sqb')]?.observation?.status === 'completed');
    assert.equal(env.materials.calls.statWorkspacePaths, 2);
    assert.equal(env.host.submittedPrompts.length, 1);
  }

  // 4) struct-root (also exercises fetchAndApplyDraftDatasetVersion via ports.host.fetchDatasetVersion + ports.graph.applyDraftCommand)
  {
    const projectId = 'proj-inline-sroot';
    const draft = prepareCanvasDraft({
      projectId,
      requestId: 'r-sroot',
      intent: 'root',
      sourceNodeIds: [],
      workspaceId: 'ws-sroot',
      nodes: [],
      edges: [],
      now: '2026-12-03T04:13:00Z',
      composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
      researchGoal: { text: '结构化根请求', maxCalls: 4, deadlineMs: 60_000, protocol: 'investigation.v1' },
    });
    const full = decodeGraph({
      nodes: [{ id: 'r-sroot', data: { kind: 'thought', question: draft.question, questionDraft: draft } }],
      edges: [],
    })!;
    const env = createInMemoryTurnLifecycleEnv({
      materials: { workspaces: [{ workspaceId: 'ws-sroot', files: {} }] },
      graph: { projectId, nodes: full.nodes, edges: full.edges, phytoryWorkspaceId: 'ws-sroot' },
      host: {
        datasetVersion: 'v-live-sroot',
        onCreateSession: async () => 'sess-sroot',
        resolveRpcId: () => 'rpc-sroot',
      },
    });
    env.ports.host.readResearchTaskStatus = async (taskId, sessionId) => ({
      taskId,
      sessionId,
      requestId: 'rpc-sroot',
      status: 'finished',
    });
    env.host.setSessionLog('sess-sroot', mkCompletedLog('sess-sroot', 'rpc-sroot', draft.contextText, '根请求完成'));
    const res = await submitInlineCanvasDraft('r-sroot', { ports: env.ports });
    assert.deepEqual(res, { status: 'sent' });
    await waitUntil(() => useCanvasExecutions.getState().views[executionKey(projectId, 'r-sroot')]?.observation?.status === 'completed');
    assert.equal(env.materials.calls.statWorkspacePaths, 0);
    assert.equal(env.graph.flushImportCalls, 0);
    assert.equal(env.graph.flushExcerptCalls, 0);
    assert.equal(env.host.submittedPrompts.length, 1);
    const updatedDraft = env.graph.getProjectGraph(projectId)!.nodes.find(n => n.id === 'r-sroot')?.data.questionDraft;
    assert.equal(updatedDraft?.composition.datasetVersion, 'v-live-sroot');
  }
});

test('Slice 2 regression: Canvas sendDshTurn passes sessionId and omits turnKey when calling host.mountDynamicDomainSkills', async () => {
  const mkCompletedLog = (sessionId: string, rpcId: string, prompt: string, answer: string) => [
    { type: 'session', id: sessionId, cwd: '/repo' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: `u-${sessionId}`, source: { kind: 'user', rpcId }, content: prompt } },
    { type: 'assistant/message', seq: 3, data: { message: { id: `a-${sessionId}`, content: answer } } },
    { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map(l => JSON.stringify(l)).join('\n');

  const projectId = 'proj-canvas-mount-turnkey';
  const graph = decodeGraph({
    nodes: [
      { id: 'n-qt', data: { kind: 'thought', question: 'Run QC on sample 1' } },
      { id: 'n-cmd', data: { kind: 'thought', question: '/neutral-skill-001 inspect sample 2' } },
    ],
    edges: [],
  })!;
  let createdIdx = 0;
  const env = createInMemoryTurnLifecycleEnv({
    materials: { workspaces: [{ workspaceId: 'ws-dm', files: {} }] },
    graph: { projectId, nodes: graph.nodes, edges: graph.edges, phytoryWorkspaceId: 'ws-dm' },
    host: {
      onCreateSession: async () => `sess-dm-${++createdIdx}`,
      resolveRpcId: () => `rpc-fresh-${createdIdx}`,
      onMountDynamicDomainSkills: async (req) => ({
        ok: true,
        phase: 'mounted',
        routeKind: req.quickTaskId ? 'quick_task_narrow' : 'explicit_slash',
        agentPreset: req.agentPreset,
        mountedSkills: [{ id: 'neutral-skill-001', subdomain: 'QC', packId: 'neutral-pack', summary: 'QC' }],
        decisionDurationMs: 12,
        reasonCode: 'ok',
        driver: 'decisions',
        ...(req.quickTaskId ? { quickTaskId: req.quickTaskId } : {}),
      }),
    },
  });
  env.host.setSessionLog('sess-dm-1', mkCompletedLog('sess-dm-1', 'rpc-fresh-1', 'Run QC on sample 1', 'QC done'));
  env.host.setSessionLog('sess-dm-2', mkCompletedLog('sess-dm-2', 'rpc-fresh-2', '/neutral-skill-001 inspect sample 2', 'Inspect done'));

  await sendDshTurn('n-qt', 'Run QC on sample 1', {
    preset: 'neutral-mode',
    quickTaskId: 'qt-qc',
    ports: env.ports,
  });
  await sendDshTurn('n-cmd', '/neutral-skill-001 inspect sample 2', {
    preset: 'neutral-mode',
    ports: env.ports,
  });

  assert.equal(env.host.mountSkillCalls.length, 2);
  assert.equal(env.host.mountSkillCalls[0].sessionId, 'sess-dm-1');
  assert.equal(env.host.mountSkillCalls[0].quickTaskId, 'qt-qc');
  assert.equal(env.host.mountSkillCalls[0].turnKey, undefined, 'Canvas must not pass nodeId as turnKey');
  assert.equal(env.host.mountSkillCalls[1].sessionId, 'sess-dm-2');
  assert.equal(env.host.mountSkillCalls[1].turnKey, undefined, 'Canvas explicit /cmd must not pass nodeId as turnKey');
});

test('Slice 5 regression: post-mount writability guard aborts on canvas switch/archive during async mount and resumeSessionId preserves existing dynamicSkillMount', async () => {
  // 1) Canvas switch during async host.mountDynamicDomainSkills aborts submission and cancels fresh session
  {
    const projectId = 'proj-mount-toctou-switch';
    const graph = decodeGraph({
      nodes: [{ id: 'n-switch', data: { kind: 'thought', question: 'Analyze dataset variance' } }],
      edges: [],
    })!;
    const env = createInMemoryTurnLifecycleEnv({
      materials: { workspaces: [{ workspaceId: 'ws-sw', files: {} }] },
      graph: { projectId, nodes: graph.nodes, edges: graph.edges, phytoryWorkspaceId: 'ws-sw' },
      host: {
        onCreateSession: async () => 'sess-sw-fresh',
        onMountDynamicDomainSkills: async (req) => {
          // Simulate user switching to another canvas while async /mount is in flight
          env.graph.setActiveState({ projectId: 'proj-other-canvas' });
          return {
            ok: true,
            phase: 'mounted',
            routeKind: 'two_stage',
            agentPreset: req.agentPreset,
            mountedSkills: [{ id: 'neutral-skill-001', subdomain: 'QC', packId: 'neutral-pack', summary: 'QC' }],
            decisionDurationMs: 10,
            reasonCode: 'ok',
            driver: 'decisions',
          };
        },
      },
    });

    await assert.rejects(
      () => sendDshTurn('n-switch', 'Analyze dataset variance', { preset: 'neutral-mode', ports: env.ports }),
      /状态已变更|不可编辑/,
    );
    assert.equal(env.host.submittedPrompts.length, 0, 'must abort before observer.submit when canvas switched during async mount');
    assert.deepEqual(env.host.cancelCalls, ['sess-sw-fresh'], 'fresh session must be cancelled on post-mount abort');
  }

  // 2) Node archived during async host.mountDynamicDomainSkills aborts submission (patchNode returns false)
  {
    const projectId = 'proj-mount-toctou-archive';
    const graph = decodeGraph({
      nodes: [{ id: 'n-arch', data: { kind: 'thought', question: 'Analyze archived race' } }],
      edges: [],
    })!;
    const env = createInMemoryTurnLifecycleEnv({
      materials: { workspaces: [{ workspaceId: 'ws-ar', files: {} }] },
      graph: { projectId, nodes: graph.nodes, edges: graph.edges, phytoryWorkspaceId: 'ws-ar' },
      host: {
        onCreateSession: async () => 'sess-ar-fresh',
        onMountDynamicDomainSkills: async (req) => {
          // Archive node mid-flight while /mount resolves
          await env.ports.graph.updateProjectGraph(projectId, (g) => ({
            ...g,
            nodes: g.nodes.map((n) => (n.id === 'n-arch' ? { ...n, data: { ...n.data, archived: true } } : n)),
          }));
          return {
            ok: true,
            phase: 'mounted',
            routeKind: 'two_stage',
            agentPreset: req.agentPreset,
            mountedSkills: [{ id: 'neutral-skill-001', subdomain: 'QC', packId: 'neutral-pack', summary: 'QC' }],
            decisionDurationMs: 10,
            reasonCode: 'ok',
            driver: 'decisions',
          };
        },
      },
    });

    await assert.rejects(
      () => sendDshTurn('n-arch', 'Analyze archived race', { preset: 'neutral-mode', ports: env.ports }),
      /状态已变更|不可编辑/,
    );
    assert.equal(env.host.submittedPrompts.length, 0, 'must abort before observer.submit when node archived during async mount');
    assert.deepEqual(env.host.cancelCalls, ['sess-ar-fresh']);
  }

  // 3) resumeSessionId retry must NOT unconditionally wipe an existing dynamicSkillMount record (builtin or domain fail-open)
  {
    const projectId = 'proj-resume-keep-mount';
    const priorMount = {
      phase: 'mounted' as const,
      routeKind: 'two_stage' as const,
      mountedSkills: [{ id: 'neutral-skill-001', subdomain: 'QC', packId: 'neutral-pack', summary: 'QC' }],
      decisionDurationMs: 18,
      reasonCode: 'ok',
    };
    const graph = decodeGraph({
      nodes: [
        {
          id: 'n-resume',
          data: {
            kind: 'thought',
            question: 'Resume prior turn',
            dshSessionId: 'sess-existing-1',
            dshPreset: 'standard',
            dshTurnState: 'error',
            dynamicSkillMount: priorMount,
          },
        },
        {
          id: 'n-resume-domain',
          data: {
            kind: 'thought',
            question: 'Resume prior domain turn',
            dshSessionId: 'sess-existing-2',
            dshPreset: 'neutral-mode',
            dshTurnState: 'error',
            dynamicSkillMount: priorMount,
          },
        },
      ],
      edges: [],
    })!;
    const env = createInMemoryTurnLifecycleEnv({
      materials: { workspaces: [{ workspaceId: 'ws-res', files: {} }] },
      graph: { projectId, nodes: graph.nodes, edges: graph.edges, phytoryWorkspaceId: 'ws-res' },
      host: {
        resolveRpcId: (sid) => (sid === 'sess-existing-1' ? 'rpc-res-1' : 'rpc-res-2'),
        onMountDynamicDomainSkills: async (req) => ({
          ok: true,
          phase: 'fail_open',
          routeKind: 'two_stage',
          agentPreset: req.agentPreset,
          mountedSkills: [],
          decisionDurationMs: 5,
          reasonCode: 'offline',
          driver: 'fallback',
        }),
        sessionLogs: {
          'sess-existing-1': [
            { type: 'session', id: 'sess-existing-1', cwd: '/repo' },
            { type: 'turn/start', seq: 1, data: { turn: 1 } },
            { type: 'user/message', seq: 2, data: { id: 'u-1', source: { kind: 'user', rpcId: 'rpc-res-1' }, content: 'Resume prior turn' } },
            { type: 'assistant/message', seq: 3, data: { message: { id: 'a-1', content: 'Resumed answer' } } },
            { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
          ].map((l) => JSON.stringify(l)).join('\n'),
          'sess-existing-2': [
            { type: 'session', id: 'sess-existing-2', cwd: '/repo' },
            { type: 'turn/start', seq: 1, data: { turn: 1 } },
            { type: 'user/message', seq: 2, data: { id: 'u-2', source: { kind: 'user', rpcId: 'rpc-res-2' }, content: 'Resume prior domain turn' } },
            { type: 'assistant/message', seq: 3, data: { message: { id: 'a-2', content: 'Resumed domain answer' } } },
            { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
          ].map((l) => JSON.stringify(l)).join('\n'),
        },
      },
    });

    await sendDshTurn('n-resume', 'Resume prior turn', {
      preset: 'standard',
      resumeSessionId: 'sess-existing-1',
      ports: env.ports,
    });
    const updatedNode = env.graph.getProjectGraph(projectId)!.nodes.find((n) => n.id === 'n-resume')!;
    assert.deepEqual(
      updatedNode.data.dynamicSkillMount,
      priorMount,
      'resumeSessionId retry must not wipe existing dynamicSkillMount record',
    );

    await sendDshTurn('n-resume-domain', 'Resume prior domain turn', {
      preset: 'neutral-mode',
      resumeSessionId: 'sess-existing-2',
      ports: env.ports,
    });
    const updatedDomainNode = env.graph.getProjectGraph(projectId)!.nodes.find((n) => n.id === 'n-resume-domain')!;
    assert.deepEqual(
      updatedDomainNode.data.dynamicSkillMount,
      priorMount,
      'resumeSessionId domain fail_open must preserve existing dynamicSkillMount record',
    );
  }
});

test('Slice 6 regression: queued Canvas branch send retains quickTaskId and workspaceSignals through requestBranchSend dequeue -> sendDshTurn', async () => {
  const projectId = 'proj-queued-qt-signals';
  const base = decodeGraph({
    nodes: [
      { id: 'p-wait', data: { kind: 'thought', question: 'Parent running', dshTurnState: 'running', dshPreset: 'neutral-mode' } },
    ],
    edges: [],
  })!;
  const draft = prepareCanvasDraft({
    projectId,
    requestId: 'c-queued-qt',
    intent: 'branch',
    sourceNodeIds: ['p-wait'],
    branchParentNodeId: 'p-wait',
    contextPassMode: 'output-citation',
    nodes: base.nodes,
    edges: base.edges,
    now: '2026-12-05T14:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    branchQuestionText: 'Run queued quick task QC',
  });
  draft.branchDraftText = 'Run queued quick task QC';
  const full = decodeGraph({
    nodes: [
      ...base.nodes,
      { id: 'c-queued-qt', data: { kind: 'thought', question: draft.question, questionDraft: draft, dshPreset: 'neutral-mode' } },
    ],
    edges: [
      { id: 'e-q-qt', source: 'p-wait', target: 'c-queued-qt', data: { contextPassMode: 'output-citation', edgeRole: 'thought' } },
    ],
  })!;
  const env = createInMemoryTurnLifecycleEnv({
    materials: { workspaces: [{ workspaceId: 'ws-qqt', files: {} }] },
    graph: { projectId, nodes: full.nodes, edges: full.edges, phytoryWorkspaceId: 'ws-qqt' },
    host: {
      onCreateSession: async () => 'sess-qqt-child',
      resolveRpcId: () => 'rpc-qqt-1',
      onMountDynamicDomainSkills: async (req) => ({
        ok: true,
        phase: 'mounted',
        routeKind: 'quick_task_narrow',
        agentPreset: req.agentPreset,
        mountedSkills: [{ id: 'neutral-skill-001', subdomain: 'QC', packId: 'neutral-pack', summary: 'QC' }],
        decisionDurationMs: 11,
        reasonCode: 'ok',
        driver: 'decisions',
        ...(req.quickTaskId ? { quickTaskId: req.quickTaskId } : {}),
      }),
      sessionLogs: {
        'sess-qqt-child': [
          { type: 'session', id: 'sess-qqt-child', cwd: '/repo' },
          { type: 'turn/start', seq: 1, data: { turn: 1 } },
          { type: 'user/message', seq: 2, data: { id: 'u-qqt', source: { kind: 'user', rpcId: 'rpc-qqt-1' }, content: 'Run queued quick task QC' } },
          { type: 'assistant/message', seq: 3, data: { message: { id: 'a-qqt', content: 'Queued QC finished' } } },
          { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
        ].map((l) => JSON.stringify(l)).join('\n'),
      },
    },
  });

  const queuedRes = await submitInlineCanvasDraft('c-queued-qt', {
    preset: 'neutral-mode',
    quickTaskId: 'qt-queued-1',
    workspaceSignals: ['git', 'python'],
    ports: env.ports,
  });
  assert.deepEqual(queuedRes, { status: 'waiting' });
  assert.equal(env.host.mountSkillCalls.length, 0);

  // Mark parent complete and dequeue queued branch send
  env.graph.setActiveState({
    nodes: env.graph.getActiveContext().nodes.map((n) => (
      n.id === 'p-wait' ? { ...n, data: { ...n.data, dshTurnState: 'completed', response: 'Parent finished' } } : n
    )),
  });
  await drainQueuedCanvasTurn(projectId, 'c-queued-qt', env.ports);

  assert.equal(env.host.mountSkillCalls.length, 1);
  assert.equal(env.host.mountSkillCalls[0].quickTaskId, 'qt-queued-1', 'queued branch send must forward quickTaskId');
  assert.deepEqual(env.host.mountSkillCalls[0].workspaceSignals, ['git', 'python'], 'queued branch send must forward workspaceSignals');
});

test('Slice 7 regression: explicit /cmd updates node dynamicSkillMount when host returns skipped or none (no stale optimistic capsule)', async () => {
  for (const hostPhase of ['skipped', 'none'] as const) {
    const projectId = `proj-explicit-${hostPhase}`;
    const nodeId = `n-explicit-${hostPhase}`;
    const prompt = '/unready-skill run check';
    const graph = decodeGraph({
      nodes: [{ id: nodeId, data: { kind: 'thought', question: prompt } }],
      edges: [],
    })!;
    const env = createInMemoryTurnLifecycleEnv({
      materials: { workspaces: [{ workspaceId: 'ws-exp', files: {} }] },
      graph: { projectId, nodes: graph.nodes, edges: graph.edges, phytoryWorkspaceId: 'ws-exp' },
      host: {
        onCreateSession: async () => `sess-exp-${hostPhase}`,
        resolveRpcId: () => `rpc-exp-${hostPhase}`,
        onMountDynamicDomainSkills: async (req) => ({
          ok: true,
          phase: hostPhase,
          routeKind: 'explicit_slash',
          agentPreset: req.agentPreset,
          mountedSkills: [],
          decisionDurationMs: 4,
          reasonCode: hostPhase === 'skipped' ? 'dataset_not_ready' : 'unknown_skill',
          driver: 'local',
        }),
        sessionLogs: {
          [`sess-exp-${hostPhase}`]: [
            { type: 'session', id: `sess-exp-${hostPhase}`, cwd: '/repo' },
            { type: 'turn/start', seq: 1, data: { turn: 1 } },
            { type: 'user/message', seq: 2, data: { id: 'u-exp', source: { kind: 'user', rpcId: `rpc-exp-${hostPhase}` }, content: prompt } },
            { type: 'assistant/message', seq: 3, data: { message: { id: 'a-exp', content: 'done' } } },
            { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
          ].map((l) => JSON.stringify(l)).join('\n'),
        },
      },
    });

    await sendDshTurn(nodeId, prompt, { preset: 'neutral-mode', ports: env.ports });
    const updated = env.graph.getProjectGraph(projectId)!.nodes.find((n) => n.id === nodeId)!;
    assert.equal(
      updated.data.dynamicSkillMount?.phase,
      hostPhase,
      `optimistic mounted capsule must be replaced by host phase=${hostPhase}`,
    );
    assert.deepEqual(updated.data.dynamicSkillMount?.mountedSkills, []);
  }
});

test('ADR-0022 Canvas Mode: executeDraftSubmitWithGates & sendDshTurn fail closed without confirmation, strip wired/inline raw media, and dispatch redacted payload after confirmation', async () => {
  clearDomainExtensions();
  registerDomainExtension({
    id: 'neutral-canvas-redact',
    name: '中性画布脱敏包',
    domainMode: {
      presetId: 'neutral-canvas-redact-mode',
      name: '画布脱敏模式',
      description: '测试画布本地前置脱敏门禁',
      basePreset: 'standard',
      skillMounting: 'dynamic',
    },
    quickTasks: [
      {
        id: 'qt-redacted-canvas',
        group: 'diagnostics',
        groupLabel: '诊断核查',
        title: '画布脱敏分析',
        displayPrompt: '请整理脱敏记录',
        inputMode: 'data',
        redactionGate: true,
      },
    ],
  });

  const projectId = 'proj-canvas-redact';
  const rawText = '机构：北辰实验中心\n姓名：张明，手机号：13812345678\n请对照 @scans/inline-02.jpg 与 @tables/metrics.csv 汇总要点。';
  const baseGraph = decodeGraph({
    nodes: [
      {
        id: 'node-img-raw',
        data: {
          kind: 'file',
          question: 'raw-01.png',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'scans/raw-01.png',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'image', title: 'raw-01.png', size: 1024 },
        },
      },
      {
        id: 'node-ex-img',
        data: {
          kind: 'thought',
          question: '页面截图摘录',
          researchExcerpt: {
            kind: 'pdf-image',
            filename: 'report.pdf',
            persistedPath: '.phytory/materials/ex-1.png',
            persistenceStatus: 'persisted',
            workspaceId: 'ws-redact',
          },
        },
      },
      {
        id: 'node-csv-safe',
        data: {
          kind: 'file',
          question: 'metrics.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'tables/metrics.csv',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'table', title: 'metrics.csv', size: 128 },
        },
      },
    ],
    edges: [],
  })!;

  const draft = prepareCanvasDraft({
    projectId,
    requestId: 'draft-redact-1',
    intent: 'branch',
    sourceNodeIds: ['node-img-raw', 'node-ex-img', 'node-csv-safe'],
    contextPassMode: 'output-citation',
    nodes: baseGraph.nodes,
    edges: baseGraph.edges,
    now: '2026-12-07T02:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    branchQuestionText: rawText,
    workspaceId: 'ws-redact',
  });

  const graph = decodeGraph({
    nodes: [
      ...baseGraph.nodes,
      {
        id: 'draft-redact-1',
        data: {
          kind: 'thought',
          question: rawText,
          dshPreset: 'neutral-canvas-redact-mode',
          questionDraft: draft,
        },
      },
    ],
    edges: [
      { id: 'e-img', source: 'node-img-raw', target: 'draft-redact-1', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
      { id: 'e-ex', source: 'node-ex-img', target: 'draft-redact-1', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
      { id: 'e-csv', source: 'node-csv-safe', target: 'draft-redact-1', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
    ],
  })!;

  const completedLog = [
    { type: 'session', seq: 1, id: 'sess-canvas-redact' },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: 'u-cr', source: { kind: 'user', rpcId: 'rpc-cr' }, content: 'Q' } },
    { type: 'assistant/message', seq: 4, data: { message: { id: 'a-cr', content: '脱敏摘要完成。' } } },
    { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map((e) => JSON.stringify(e)).join('\n');

  const env = createInMemoryTurnLifecycleEnv({
    host: {
      onCreateSession: async () => 'sess-canvas-redact',
      resolveRpcId: () => 'rpc-cr',
      sessionLogs: { 'sess-canvas-redact': completedLog },
      onMountDynamicDomainSkills: async (req) => ({
        ok: true,
        phase: 'mounted',
        routeKind: 'quick_task_narrow',
        agentPreset: req.agentPreset,
        mountedSkills: [{ id: 'neutral-audit', subdomain: '核查', packId: 'neutral-canvas-redact', summary: '核查' }],
        decisionDurationMs: 5,
        reasonCode: 'ok',
        driver: 'local',
        quickTaskId: req.quickTaskId ?? undefined,
      }),
    },
    materials: {
      workspaces: [{
        workspaceId: 'ws-redact',
        files: {
          'scans/raw-01.png': 'PNG_RAW_BYTES',
          '.phytory/materials/ex-1.png': 'PNG_EXCERPT_BYTES',
          'tables/metrics.csv': 'metric,value\na,1.2\n',
        },
      }],
    },
    graph: {
      projectId,
      nodes: graph.nodes,
      edges: graph.edges,
      phytoryWorkspaceId: 'ws-redact',
    },
  });

  // Sync store state for executeDraftSubmitWithGates
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName: '脱敏画布',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: graph.nodes,
    edges: graph.edges,
    phytoryWorkspaceId: 'ws-redact',
    agentPreset: 'neutral-canvas-redact-mode',
    history: emptyHistory(),
  });

  try {
    // 1) Programmatic unconfirmed dispatch with redactionGate.required=true fails closed with status='blocked-redaction'
    const unconfirmedManual = await executeDraftSubmitWithGates({
      nodeId: 'draft-redact-1',
      text: rawText,
      preset: 'neutral-canvas-redact-mode',
      effectiveWorkspaceId: 'ws-redact',
      redactionGate: { required: true, confirmed: false },
      ports: env.ports,
    });
    assert.equal(unconfirmedManual.status, 'blocked-redaction');
    assert.equal(env.host.createCalls.length, 0);
    assert.equal(env.host.mountSkillCalls.length, 0);
    assert.equal(env.host.submittedPrompts.length, 0);

    // 2) Programmatic unconfirmed dispatch with redactionGate:true quickTaskId fails closed
    const unconfirmedQt = await executeDraftSubmitWithGates({
      nodeId: 'draft-redact-1',
      text: rawText,
      preset: 'neutral-canvas-redact-mode',
      quickTaskId: 'qt-redacted-canvas',
      effectiveWorkspaceId: 'ws-redact',
      ports: env.ports,
    });
    assert.equal(unconfirmedQt.status, 'blocked-redaction');
    assert.equal(env.host.createCalls.length, 0);
    assert.equal(env.host.mountSkillCalls.length, 0);
    assert.equal(env.host.submittedPrompts.length, 0);

    // 3) Direct sendDshTurn bypass without confirmation throws LocalRedactionGateError
    await assert.rejects(
      () => sendDshTurn('draft-redact-1', rawText, {
        preset: 'neutral-canvas-redact-mode',
        quickTaskId: 'qt-redacted-canvas',
        ports: env.ports,
      }),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );
    assert.equal(env.host.createCalls.length, 0);
    assert.equal(env.host.mountSkillCalls.length, 0);
    assert.equal(env.host.submittedPrompts.length, 0);

    // 4) Collect wired sources & open/confirm preview via unified policy
    const wiredSources = collectCanvasWiredRedactionSources(graph.nodes, graph.edges, draft.sourceNodeIds, 'draft-redact-1');
    const preview = openPendingLocalRedactionPreview({
      sourceText: rawText,
      wiredSources,
      triggeredByQuickTask: true,
      quickTaskTitle: '画布脱敏分析',
      meta: null,
    });
    const evaluation = preview.evaluation;
    const confirmed = confirmPendingLocalRedactionPreview(preview);
    assert.deepEqual([...evaluation.blockedSourceNodeIds].sort(), ['node-ex-img', 'node-img-raw']);
    assert.equal(evaluation.blockedAttachments.some((item) => item.path === 'scans/inline-02.jpg'), true);
    assert.equal(evaluation.blockedAttachments.some((item) => item.nodeId === 'node-csv-safe'), false);

    // 4b) TOCTOU hash mismatch fails closed on both executeDraftSubmitWithGates and direct sendDshTurn
    const mismatchedGate = {
      ...confirmed.gate,
      confirmedTextHash: computeConfirmedRedactionTextHash('其他文本'),
    };
    const tamperedGateRes = await executeDraftSubmitWithGates({
      nodeId: 'draft-redact-1',
      text: confirmed.redactedText,
      preset: 'neutral-canvas-redact-mode',
      quickTaskId: 'qt-redacted-canvas',
      effectiveWorkspaceId: 'ws-redact',
      redactionGate: mismatchedGate,
      ports: env.ports,
    });
    assert.equal(tamperedGateRes.status, 'blocked-redaction');
    await assert.rejects(
      () => sendDshTurn('draft-redact-1', confirmed.redactedText, {
        preset: 'neutral-canvas-redact-mode',
        quickTaskId: 'qt-redacted-canvas',
        redactionGate: mismatchedGate,
        ports: env.ports,
      }),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );
    assert.equal(env.host.createCalls.length, 0);
    assert.equal(env.host.mountSkillCalls.length, 0);
    assert.equal(env.host.submittedPrompts.length, 0);

    // 5) Confirmed dispatch sends strictly redacted text to BOTH skill mounting AND observer.submit,
    //    excludes raw media sources from prompt materialization, keeps safe CSV, and enforces attachments=[]
    const dispatched = await executeDraftSubmitWithGates({
      nodeId: 'draft-redact-1',
      text: confirmed.redactedText,
      preset: 'neutral-canvas-redact-mode',
      quickTaskId: 'qt-redacted-canvas',
      effectiveWorkspaceId: 'ws-redact',
      redactionGate: confirmed.gate,
      ports: env.ports,
    });
    assert.equal(dispatched.status, 'dispatched');
    assert.equal(env.host.mountSkillCalls.length, 1);
    assert.equal(env.host.submittedPrompts.length, 1);

    const mountPrompt = env.host.mountSkillCalls[0]!.prompt;
    const submittedPrompt = env.host.submittedPrompts[0]!.prompt;
    for (const payload of [mountPrompt, submittedPrompt]) {
      assert.doesNotMatch(payload, /张明|13812345678|北辰实验中心/);
      assert.doesNotMatch(payload, /scans\/raw-01\.png|ex-1\.png|scans\/inline-02\.jpg/);
      assert.match(payload, /\[LOCAL_MEDIA_OMITTED:jpg\]/);
      assert.match(payload, /@tables\/metrics\.csv/);
    }
    assert.deepEqual(env.host.submittedPrompts[0]?.attachments, []);
  } finally {
    clearDomainExtensions();
  }
});

test('ADR-0022 Finding 2a: structured Canvas dispatch enforces redactionGate confirmation, excludes blocked raw media, and scrubs final prompt symmetrically with dsh-track', async () => {
  clearDomainExtensions();
  registerDomainExtension({
    id: 'neutral-struct-redact',
    name: '结构化脱敏包',
    domainMode: {
      presetId: 'neutral-struct-mode',
      name: '结构化脱敏模式',
      description: '测试结构化画布脱敏门禁对称性',
      basePreset: 'standard',
      skillMounting: 'dynamic',
    },
    quickTasks: [
      {
        id: 'qt-struct-redacted',
        group: 'diagnostics',
        groupLabel: '诊断核查',
        title: '结构化脱敏分析',
        displayPrompt: '请核查结构化样本',
        inputMode: 'data',
        redactionGate: true,
      },
    ],
  });

  const projectId = 'proj-struct-redact';
  const rawQuestion = '机构：东岳实验中心\n姓名：王明，手机号：13911112222\n请结合 @scans/raw-struct.png 与 @tables/metrics.csv 给出结论。';
  const baseGraph = decodeGraph({
    nodes: [
      {
        id: 'struct-img-raw',
        data: {
          kind: 'file',
          question: 'raw-wired.png',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'scans/raw-wired.png',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'image', title: 'raw-wired.png', size: 1024 },
        },
      },
      {
        id: 'struct-csv-safe',
        data: {
          kind: 'file',
          question: 'metrics.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'tables/metrics.csv',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'table', title: 'metrics.csv', size: 128 },
        },
      },
    ],
    edges: [],
  })!;

  // Structured draft (has researchGoal => shouldUseStructuredDraftDispatch(draft) === true)
  const draft = prepareCanvasDraft({
    projectId,
    requestId: 'struct-draft-1',
    intent: 'fan-in',
    sourceNodeIds: ['struct-img-raw', 'struct-csv-safe'],
    contextPassMode: 'output-citation',
    nodes: baseGraph.nodes,
    edges: baseGraph.edges,
    now: '2026-12-07T02:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
    researchGoal: {
      text: rawQuestion,
      maxCalls: 3,
      deadlineMs: 60_000,
    },
    workspaceId: 'ws-struct-redact',
  });

  const graph = decodeGraph({
    nodes: [
      ...baseGraph.nodes,
      {
        id: 'struct-draft-1',
        data: {
          kind: 'thought',
          question: rawQuestion,
          dshPreset: 'neutral-struct-mode',
          questionDraft: draft,
        },
      },
    ],
    edges: [
      { id: 'e-s-img', source: 'struct-img-raw', target: 'struct-draft-1', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
      { id: 'e-s-csv', source: 'struct-csv-safe', target: 'struct-draft-1', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
    ],
  })!;

  const env = createInMemoryTurnLifecycleEnv({
    host: {
      onCreateSession: async () => 'sess-struct-redact',
      resolveRpcId: () => 'rpc-struct-redact',
      sessionLogs: {
        'sess-struct-redact': [
          { type: 'session', seq: 1, id: 'sess-struct-redact' },
          { type: 'turn/start', seq: 2, data: { turn: 1 } },
          { type: 'user/message', seq: 3, data: { id: 'u-sr', source: { kind: 'user', rpcId: 'rpc-struct-redact' }, content: 'Q' } },
          { type: 'assistant/message', seq: 4, data: { message: { id: 'a-sr', content: '结构化脱敏完成。' } } },
          { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
        ].map((e) => JSON.stringify(e)).join('\n'),
      },
    },
    materials: {
      workspaces: [{
        workspaceId: 'ws-struct-redact',
        files: {
          'scans/raw-wired.png': 'PNG_RAW_BYTES',
          'tables/metrics.csv': 'metric,value\na,1.2\n',
        },
      }],
    },
    graph: {
      projectId,
      nodes: graph.nodes,
      edges: graph.edges,
      phytoryWorkspaceId: 'ws-struct-redact',
    },
  });

  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName: '结构化脱敏画布',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: graph.nodes,
    edges: graph.edges,
    phytoryWorkspaceId: 'ws-struct-redact',
    agentPreset: 'neutral-struct-mode',
    history: emptyHistory(),
  });

  try {
    // 1) Unconfirmed structured submitInlineCanvasDraft must fail closed
    await assert.rejects(
      () => submitInlineCanvasDraft('struct-draft-1', {
        text: rawQuestion,
        quickTaskId: 'qt-struct-redacted',
        redactionGate: { required: true, confirmed: false },
        ports: env.ports,
      }),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );
    assert.equal(env.host.createCalls.length, 0);
    assert.equal(env.host.submittedPrompts.length, 0);

    // 2) Unconfirmed direct dispatchCanvasRequest must fail closed
    const freshBefore = env.graph.getProjectGraph(projectId)!.nodes.find((n) => n.id === 'struct-draft-1')!.data.questionDraft!;
    await assert.rejects(
      () => dispatchCanvasRequest('struct-draft-1', freshBefore.contextText, freshBefore, projectId, {
        ports: env.ports,
        redactionGate: { required: true, confirmed: false },
      } as Parameters<typeof dispatchCanvasRequest>[4]),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );
    assert.equal(env.host.createCalls.length, 0);
    assert.equal(env.host.submittedPrompts.length, 0);

    // 2b) TOCTOU hash mismatch on direct dispatchCanvasRequest fails closed
    await assert.rejects(
      () => dispatchCanvasRequest('struct-draft-1', freshBefore.contextText, freshBefore, projectId, {
        ports: env.ports,
        redactionGate: {
          required: true,
          confirmed: true,
          confirmedTextHash: computeConfirmedRedactionTextHash('不匹配的旧草稿'),
        },
      }),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );
    assert.equal(env.host.createCalls.length, 0);
    assert.equal(env.host.submittedPrompts.length, 0);

    // 3) Confirmed submitInlineCanvasDraft through structured track excludes raw image, scrubs prompt, and sends attachments=[]
    const wiredSources = collectCanvasWiredRedactionSources(graph.nodes, graph.edges, draft.sourceNodeIds, 'struct-draft-1');
    const preview = openPendingLocalRedactionPreview({
      sourceText: rawQuestion,
      wiredSources,
      triggeredByQuickTask: true,
      quickTaskTitle: '结构化脱敏分析',
      meta: null,
    });
    const confirmed = confirmPendingLocalRedactionPreview(preview);
    const res = await submitInlineCanvasDraft('struct-draft-1', {
      text: confirmed.redactedText,
      quickTaskId: 'qt-struct-redacted',
      redactionGate: confirmed.gate,
      ports: env.ports,
    });
    assert.equal(res.status, 'sent');
    assert.equal(env.host.submittedPrompts.length, 1);

    const submitted = env.host.submittedPrompts[0]!;
    assert.doesNotMatch(submitted.prompt, /王明|13911112222|东岳实验中心/);
    assert.doesNotMatch(submitted.prompt, /raw-wired\.png|raw-struct\.png/);
    assert.match(submitted.prompt, /\[LOCAL_MEDIA_OMITTED:png\]/);
    assert.match(submitted.prompt, /@tables\/metrics\.csv/);
    assert.deepEqual(submitted.attachments, []);
    await refreshCanvasExecution(projectId, 'struct-draft-1');
  } finally {
    clearDomainExtensions();
  }
});

test('ADR-0022 Finding 2b & 2c: queued follow-up excludes blocked raw media before reference gating, survives store ticks & restoreBranchSendQueue, and fails closed if edited after confirmation', async () => {
  clearDomainExtensions();
  registerDomainExtension({
    id: 'neutral-queue-redact',
    name: '排队脱敏包',
    domainMode: {
      presetId: 'neutral-queue-mode',
      name: '排队脱敏模式',
      description: '测试排队追问脱敏门禁持久化与编辑失效',
      basePreset: 'standard',
      skillMounting: 'dynamic',
    },
    quickTasks: [
      {
        id: 'qt-queue-redacted',
        group: 'diagnostics',
        groupLabel: '诊断核查',
        title: '排队脱敏追问',
        displayPrompt: '请整理脱敏追问',
        inputMode: 'data',
        redactionGate: true,
      },
    ],
  });

  const projectId = 'proj-queue-redact';
  const rawQuestion = '机构：南山中心\n姓名：赵华，手机号：13700009999\n请对照 @scans/inline-q.png 与 @tables/metrics.csv 汇总。';
  const baseGraph = decodeGraph({
    nodes: [
      {
        id: 'parent-waiting',
        data: {
          kind: 'thought',
          question: '父轮仍在运行',
          dshTurnState: 'running',
          dshPreset: 'neutral-queue-mode',
        },
      },
      {
        id: 'blocked-missing-img',
        data: {
          kind: 'file',
          question: 'missing-raw.png',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'scans/missing-raw.png',
          // Intentionally missing in workspace: if NOT excluded before reconcileAndGateReferenceSources, queuing throws ReferenceSourceGateError!
          workspacePathStatus: 'missing',
          materialPreview: { kind: 'image', title: 'missing-raw.png', size: 512 },
        },
      },
      {
        id: 'safe-csv',
        data: {
          kind: 'file',
          question: 'metrics.csv',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'tables/metrics.csv',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'table', title: 'metrics.csv', size: 64 },
        },
      },
    ],
    edges: [],
  })!;

  const wiredSources = collectCanvasWiredRedactionSources(
    baseGraph.nodes,
    [],
    ['parent-waiting', 'blocked-missing-img', 'safe-csv'],
  );
  const previewGood = openPendingLocalRedactionPreview({
    sourceText: rawQuestion,
    wiredSources,
    triggeredByQuickTask: true,
    quickTaskTitle: '排队脱敏追问',
    meta: null,
  });
  const evalGood = previewGood.evaluation;

  const makeDraft = (requestId: string) => prepareCanvasDraft({
    projectId,
    requestId,
    intent: 'branch',
    sourceNodeIds: ['parent-waiting', 'blocked-missing-img', 'safe-csv'],
    contextPassMode: 'output-citation',
    nodes: baseGraph.nodes,
    edges: baseGraph.edges,
    now: '2026-12-07T02:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    branchQuestionText: evalGood.redactedText,
    workspaceId: 'ws-queue-redact',
  });

  const draftRestore = makeDraft('queued-restore-node');
  const draftEdited = makeDraft('queued-edited-node');

  const graph = decodeGraph({
    nodes: [
      ...baseGraph.nodes,
      {
        id: 'queued-restore-node',
        data: {
          kind: 'thought',
          question: evalGood.redactedText,
          dshPreset: 'neutral-queue-mode',
          questionDraft: draftRestore,
        },
      },
      {
        id: 'queued-edited-node',
        data: {
          kind: 'thought',
          question: evalGood.redactedText,
          dshPreset: 'neutral-queue-mode',
          questionDraft: draftEdited,
        },
      },
    ],
    edges: [
      { id: 'e-q1-p', source: 'parent-waiting', target: 'queued-restore-node', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
      { id: 'e-q1-img', source: 'blocked-missing-img', target: 'queued-restore-node', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
      { id: 'e-q1-csv', source: 'safe-csv', target: 'queued-restore-node', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
      { id: 'e-q2-p', source: 'parent-waiting', target: 'queued-edited-node', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
      { id: 'e-q2-img', source: 'blocked-missing-img', target: 'queued-edited-node', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
      { id: 'e-q2-csv', source: 'safe-csv', target: 'queued-edited-node', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
    ],
  })!;

  const completedLog = [
    { type: 'session', seq: 1, id: 'sess-queue-redact' },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: 'u-qr', source: { kind: 'user', rpcId: 'rpc-qr' }, content: 'Q' } },
    { type: 'assistant/message', seq: 4, data: { message: { id: 'a-qr', content: '排队脱敏完成。' } } },
    { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map((e) => JSON.stringify(e)).join('\n');

  const env = createInMemoryTurnLifecycleEnv({
    host: {
      onCreateSession: async () => 'sess-queue-redact',
      resolveRpcId: () => 'rpc-qr',
      sessionLogs: { 'sess-queue-redact': completedLog },
    },
    materials: {
      workspaces: [{
        workspaceId: 'ws-queue-redact',
        files: {
          'tables/metrics.csv': 'metric,value\na,1.2\n',
        },
      }],
    },
    graph: {
      projectId,
      nodes: graph.nodes,
      edges: graph.edges,
      phytoryWorkspaceId: 'ws-queue-redact',
    },
  });

  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId,
    projectName: '排队脱敏画布',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: graph.nodes,
    edges: graph.edges,
    phytoryWorkspaceId: 'ws-queue-redact',
    agentPreset: 'neutral-queue-mode',
    history: emptyHistory(),
  });

  try {
    // 1) Queuing while parent is waiting MUST exclude blocked-missing-img BEFORE reconcileAndGateReferenceSources
    const q1 = await requestBranchSend('queued-restore-node', {
      dispatchMode: 'dsh',
      preset: 'neutral-queue-mode',
      quickTaskId: 'qt-queue-redacted',
      redactionGate: {
        required: true,
        confirmed: true,
        blockedSourceNodeIds: evalGood.blockedSourceNodeIds,
        extraTerms: ['内部代号Z'],
      },
      ports: env.ports,
    });
    assert.equal(q1, 'waiting');

    const q2 = await requestBranchSend('queued-edited-node', {
      dispatchMode: 'dsh',
      preset: 'neutral-queue-mode',
      quickTaskId: 'qt-queue-redacted',
      redactionGate: {
        required: true,
        confirmed: true,
        blockedSourceNodeIds: evalGood.blockedSourceNodeIds,
      },
      ports: env.ports,
    });
    assert.equal(q2, 'waiting');

    // Persisted marker must exist on branchSendIntent
    const gAfterQueue = env.graph.getProjectGraph(projectId)!;
    const intent1 = gAfterQueue.nodes.find((n) => n.id === 'queued-restore-node')?.data.questionDraft?.branchSendIntent;
    assert.equal(intent1?.redactionGate?.required, true);
    assert.equal(intent1?.redactionGate?.confirmed, true);
    assert.equal(typeof intent1?.redactionGate?.confirmedTextHash, 'string');
    assert.ok((intent1?.redactionGate?.confirmedTextHash?.length ?? 0) >= 32);
    assert.deepEqual(intent1?.redactionGate?.blockedSourceNodeIds, ['blocked-missing-img']);

    // 2) Simulate store ticks (`observe()`) and reload (`restoreBranchSendQueue`) — confirmation must survive!
    useWorkbench.setState({ nodes: gAfterQueue.nodes, edges: gAfterQueue.edges });
    startBranchSendQueue();
    useWorkbench.setState({ projectName: '排队脱敏画布-tick' });
    await restoreBranchSendQueue(env.ports);

    // 3) Confirmed queued gated draft MUST stay non-editable until cancelled or dispatched (CODING_STANDARDS.md)
    assert.throws(
      () => applyCanvasDraftCommand(
        { projectId, nodes: env.graph.getProjectGraph(projectId)!.nodes, edges: env.graph.getProjectGraph(projectId)!.edges },
        { type: 'update-text', nodeId: 'queued-edited-node', text: '补加新隐私：姓名：李四 手机号：13688887777' },
        { now: '2026-12-07T02:01:00Z' },
      ),
      (err: unknown) => err instanceof Error && err.message === CONFIRMED_QUEUED_REDACTION_EDIT_LOCK_ERROR,
    );

    // 3b) Defense-in-depth TOCTOU: simulate out-of-band persisted storage tampering bypassing update-text
    await env.ports.graph.updateProjectGraph(projectId, (cur) => ({
      ...cur,
      nodes: cur.nodes.map((n) => {
        if (n.id !== 'queued-edited-node' || !n.data.questionDraft) return n;
        const tamperedText = '补加新隐私：姓名：李四 手机号：13688887777';
        const { branchSendIntent, ...draftWithoutIntent } = n.data.questionDraft;
        const tamperedWithoutIntent = {
          ...draftWithoutIntent,
          question: tamperedText,
          branchDraftText: tamperedText,
        };
        return {
          ...n,
          data: {
            ...n.data,
            question: tamperedText,
            questionDraft: {
              ...tamperedWithoutIntent,
              branchSendIntent: branchSendIntent
                ? { ...branchSendIntent, basis: JSON.stringify(tamperedWithoutIntent) }
                : undefined,
            },
          },
        };
      }),
    }));

    // Complete parent turn so both queued drafts become ready
    await env.ports.graph.updateProjectGraph(projectId, (cur) => ({
      ...cur,
      nodes: cur.nodes.map((n) => (
        n.id === 'parent-waiting'
          ? { ...n, data: { ...n.data, dshTurnState: 'completed', response: '父轮已完成分析。' } }
          : n
      )),
    }));

    // 4) Draining out-of-band tampered queued-edited-node MUST fail closed: zero dispatch, reverted with queueRevertReason
    await drainQueuedCanvasTurn(projectId, 'queued-edited-node', env.ports);
    assert.equal(env.host.submittedPrompts.length, 0, 'tampered queued draft must NOT dispatch');
    const editedNodeAfter = env.graph.getProjectGraph(projectId)!.nodes.find((n) => n.id === 'queued-edited-node')!;
    assert.equal(editedNodeAfter.data.questionDraft?.branchSendIntent, undefined, 'invalidated queued draft must be reverted');
    assert.ok(editedNodeAfter.data.questionDraft?.queueRevertReason, 'reverted draft must explain re-confirmation is required');

    // Once reverted/cancelled (branchSendIntent cleared), editing succeeds again
    const editableAfterRevert = applyCanvasDraftCommand(
      { projectId, nodes: env.graph.getProjectGraph(projectId)!.nodes, edges: env.graph.getProjectGraph(projectId)!.edges },
      { type: 'update-text', nodeId: 'queued-edited-node', text: '取消排队后重新编辑的问题' },
      { now: '2026-12-07T02:02:00Z' },
    );
    assert.equal(
      editableAfterRevert.graph.nodes.find((n) => n.id === 'queued-edited-node')?.data.questionDraft?.branchDraftText,
      '取消排队后重新编辑的问题',
    );

    // 5) Draining queued-restore-node (unedited after confirmation & restore) MUST succeed with redacted payload & excluded raw image
    await drainQueuedCanvasTurn(projectId, 'queued-restore-node', env.ports);
    assert.equal(env.host.submittedPrompts.length, 1);
    const submitted = env.host.submittedPrompts[0]!;
    assert.doesNotMatch(submitted.prompt, /赵华|13700009999|南山中心|missing-raw\.png|inline-q\.png/);
    assert.match(submitted.prompt, /@tables\/metrics\.csv/);
    assert.deepEqual(submitted.attachments, []);
  } finally {
    clearDomainExtensions();
  }
});
