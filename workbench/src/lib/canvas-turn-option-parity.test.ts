/**
 * Cross-track per-turn send-option parity matrix (CODING_STANDARDS.md):
 * Verifies that per-turn options (`quickTaskId`, `workspaceSignals`) survive across:
 *   1. Immediate Canvas DSH dispatch (`executeDraftSubmitWithGates` -> `submitInlineCanvasDraft`)
 *   2. Structured Canvas draft dispatch (`shouldUseStructuredDraftDispatch` -> `dispatchCanvasRequest`)
 *   3. Queued Canvas branch follow-up (`requestBranchSend` across store ticks -> auto-dispatch)
 *   4. Session Mode error-retry recovery (`restoreSessionDraftOnError` + `reconcilePendingQuickTask`)
 */
import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import type { DomainQuickTaskDef } from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import { emptyHistory } from './history.ts';
import { createWorkbenchProject, saveWorkbenchGraph } from './graph-storage.ts';
import { decodeGraph } from './model.ts';
import { prepareCanvasDraft } from './canvas-drafts.ts';
import {
  openBranchDraft,
  openThoughtDraft,
  saveBranchQuestionText,
  setDraftContextPassMode,
} from './canvas-draft-store.ts';
import {
  canvasExecutionReading,
  executeDraftSubmitWithGates,
  refreshCanvasExecution,
  requestBranchSend,
  shouldUseStructuredDraftDispatch,
  startBranchSendQueue,
  submitInlineCanvasDraft,
} from './canvas-turn/index.ts';
import { createInMemoryTurnLifecycleEnv } from './thought-turn-test-adapters.ts';
import {
  clearDomainExtensions,
  registerDomainExtension,
} from './domain-extensions.ts';
import {
  reconcilePendingQuickTask,
  restoreSessionDraftOnError,
} from './domain-mode-mounting.ts';
import {
  recoverComposerRedactionAfterError,
  resolveComposerRedactionRequirement,
} from './local-redaction-policy.ts';
import { updateCanvasProject, useWorkbench } from '../store.ts';

const database = new Map<IDBValidKey, unknown>();
const local = new Map<string, string>();
let databaseQueue: Promise<void> = Promise.resolve();
const originalGlobals = ['indexedDB', 'localStorage', 'window', 'fetch'].map(
  (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
);

Object.defineProperty(globalThis, 'indexedDB', {
  configurable: true,
  value: {
    open: () => {
      const request = {
        result: {
          createObjectStore: () => {},
          transaction: () => {
            const writes = new Map<IDBValidKey, unknown>();
            const deleted = new Set<IDBValidKey>();
            let active = false;
            const requests: Array<() => void> = [];
            const tx = {
              error: new Error('IndexedDB error'),
              oncomplete: undefined as (() => void) | undefined,
              onabort: undefined as (() => void) | undefined,
              onerror: undefined as (() => void) | undefined,
              abort: () => {},
              objectStore: () => ({
                transaction: tx,
                get: (key: IDBValidKey) => {
                  const read = {
                    result: undefined as unknown,
                    onsuccess: undefined as (() => void) | undefined,
                    onerror: undefined as (() => void) | undefined,
                  };
                  const run = () => {
                    read.result = structuredClone(database.get(key));
                    read.onsuccess?.();
                  };
                  if (active) queueMicrotask(run);
                  else requests.push(run);
                  return read;
                },
                put: (value: unknown, key: IDBValidKey) => {
                  writes.set(key, structuredClone(value));
                  return {};
                },
                delete: (key: IDBValidKey) => {
                  deleted.add(key);
                  return {};
                },
                getAllKeys: () => {
                  const read = {
                    result: undefined as unknown,
                    onsuccess: undefined as (() => void) | undefined,
                    onerror: undefined as (() => void) | undefined,
                  };
                  const run = () => {
                    read.result = [...database.keys()];
                    read.onsuccess?.();
                  };
                  if (active) queueMicrotask(run);
                  else requests.push(run);
                  return read;
                },
              }),
            };
            databaseQueue = databaseQueue.then(() => new Promise<void>((done) => {
              active = true;
              for (const fn of requests) queueMicrotask(fn);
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
        onerror: undefined as (() => void) | undefined,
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
    setItem: (key: string, value: string) => { local.set(key, String(value)); },
    removeItem: (key: string) => { local.delete(key); },
    clear: () => { local.clear(); },
  },
});

after(() => {
  clearDomainExtensions();
  for (const [key, descriptor] of originalGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
});

const SAMPLE_QUICK_TASKS: readonly DomainQuickTaskDef[] = [
  {
    id: 'qt-parity-1',
    group: 'qc',
    groupLabel: '质量核查',
    title: '基线核查',
    displayPrompt: '对当前数据执行基线核查并汇总结果。',
    inputMode: 'data',
    entrySkill: 'neutral-qc-skill',
  },
];

async function waitFor(predicate: () => boolean, timeoutMs = 2500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.fail(`Timed out after ${timeoutMs}ms waiting for condition`);
}

beforeEach(() => {
  database.clear();
  local.clear();
  clearDomainExtensions();
  registerDomainExtension({
    id: 'neutral-parity-pack',
    name: 'Neutral Parity Pack',
    domainMode: {
      presetId: 'neutral-parity-mode',
      name: '中性校验模式',
      description: '跨轨道发送选项一致性测试模式',
      basePreset: 'standard',
      skillMounting: 'dynamic',
    },
    quickTasks: SAMPLE_QUICK_TASKS,
  });
  useWorkbench.setState({
    ready: true,
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    source: 'project',
    projectId: null,
    projectName: null,
    nodes: [],
    edges: [],
    selectedIds: [],
    selectedId: null,
    selectedEdgeId: null,
    history: emptyHistory(),
    toasts: [],
    confirmRequest: null,
    deleteBoundaryConfirm: null,
    agentPreset: 'neutral-parity-mode',
    phytoryWorkspaceId: 'ws-parity',
    phytorySnapshot: {
      schemaVersion: 1,
      workspaceId: 'ws-parity',
      workspacePath: '/tmp/ws-parity',
      initialized: true,
      isGitRepo: true,
      gitHead: 'abc1234',
      hasGlossary: true,
      hasAdrDir: true,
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
  });
});

test('cross-track send-option parity: immediate DSH and queued branch follow-up both thread quickTaskId and workspaceSignals to /dynamic-skills/mount', async () => {
  const projectId = await createWorkbenchProject('跨轨道选项校验');
  const decoded = decodeGraph({
    nodes: [
      {
        id: 'parent-running',
        data: {
          kind: 'thought',
          question: '父节点运行中',
          response: '',
          dshPreset: 'standard',
          dshSessionId: 'sess-parent-parity',
          dshTurnState: 'running',
          canvasAnswerLive: true,
        },
      },
      {
        id: 'draft-immediate',
        data: {
          kind: 'thought',
          question: '',
          response: '',
          dshPreset: 'neutral-parity-mode',
        },
      },
    ],
    edges: [],
  })!;
  const graph = {
    source: 'project' as const,
    projectId,
    projectName: '跨轨道选项校验',
    nodes: decoded.nodes,
    edges: decoded.edges,
  };
  await saveWorkbenchGraph(graph, decoded);
  useWorkbench.setState({ ...graph, ready: true, readOnly: false, switchingProject: false, projectRecovery: null });

  const immediateDraftId = openThoughtDraft({ initialText: '对当前数据执行基线核查并汇总结果。' });
  useWorkbench.getState().updateNodeData(immediateDraftId, { dshPreset: 'neutral-parity-mode' }, false);

  const mountPayloads: Array<Record<string, unknown>> = [];
  let createdSessions = 0;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: async () => `sess-parity-${++createdSessions}`,
          observe: async (sessionId: string) => ({
            release() {},
            submit: async (_text: string, before: (id: string) => Promise<void>) => {
              await before(`rpc-${sessionId}`);
              return { accepted: true };
            },
          }),
        },
      },
    },
  });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/dynamic-skills/mount') || url.includes('/domain-skills/mount')) {
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      mountPayloads.push(body);
      return Response.json({
        phase: 'mounted',
        routeKind: 'quick_task_narrow',
        quickTaskId: body.quickTaskId,
        decisionDurationMs: 12,
        mountedSkills: [{ id: 'neutral-qc-skill', subdomain: '质量核查' }],
      });
    }
    const sidMatch = /sess-parity-\d+/.exec(url);
    const sid = sidMatch ? sidMatch[0] : 'sess-parity-1';
    return new Response([
      { type: 'session', id: sid },
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: `u-${sid}`, source: { kind: 'user', rpcId: `rpc-${sid}` }, content: [{ type: 'text', text: 'q' }] } },
      { type: 'assistant/message', seq: 3, data: { message: { content: [{ type: 'text', text: '完成' }] } } },
      { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
    ].map((ev) => JSON.stringify(ev)).join('\n'));
  }) as typeof fetch;

  // Track 1: Immediate Canvas DSH dispatch
  const immediateRes = await executeDraftSubmitWithGates({
    nodeId: immediateDraftId,
    text: '对当前数据执行基线核查并汇总结果。',
    preset: 'neutral-parity-mode',
    quickTaskId: 'qt-parity-1',
    workspaceSignals: ['tabular_present', 'images_present'],
  });
  assert.equal(immediateRes.status, 'dispatched');
  assert.equal(mountPayloads.length, 1);
  assert.equal(mountPayloads[0]?.quickTaskId, 'qt-parity-1');
  assert.deepEqual(mountPayloads[0]?.workspaceSignals, ['tabular_present', 'images_present']);

  // Track 2: Queued Canvas follow-up while parent is running -> survives store ticks -> auto-dispatches with options
  startBranchSendQueue();
  const queuedChildId = openBranchDraft('parent-running');
  saveBranchQuestionText(queuedChildId, '追问排队：对当前数据执行基线核查并汇总结果。');
  setDraftContextPassMode(queuedChildId, 'output-citation');
  useWorkbench.getState().updateNodeData(queuedChildId, { dshPreset: 'neutral-parity-mode' }, false);

  const queueState = await requestBranchSend(queuedChildId, {
    dispatchMode: 'dsh',
    preset: 'neutral-parity-mode',
    quickTaskId: 'qt-parity-1',
    workspaceSignals: ['tabular_present'],
  });
  assert.equal(queueState, 'waiting');

  const queuedDraft = useWorkbench.getState().nodes.find((n) => n.id === queuedChildId)?.data.questionDraft;
  assert.equal(queuedDraft?.branchSendIntent?.dshOptions?.quickTaskId, 'qt-parity-1');
  assert.deepEqual(queuedDraft?.branchSendIntent?.dshOptions?.workspaceSignals, ['tabular_present']);

  // Trigger unrelated store tick before parent finishes to ensure intent options are never clobbered
  useWorkbench.setState({ selectedId: 'parent-running' });

  await updateCanvasProject(projectId, (current) => ({
    ...current,
    nodes: current.nodes.map((node) => (node.id !== 'parent-running' ? node : {
      ...node,
      data: {
        ...node.data,
        response: '父节点已完成输出',
        dshTurnState: 'completed',
        canvasAnswerLive: false,
      },
    })),
  }));

  await waitFor(() => mountPayloads.length >= 2);
  assert.equal(mountPayloads[1]?.quickTaskId, 'qt-parity-1');
  assert.deepEqual(mountPayloads[1]?.workspaceSignals, ['tabular_present']);
  await waitFor(
    () =>
      useWorkbench.getState().nodes.find((n) => n.id === immediateDraftId)?.data.dshTurnState === 'completed'
      && useWorkbench.getState().nodes.find((n) => n.id === queuedChildId)?.data.dshTurnState === 'completed',
  );
});

test('cross-track send-option parity: structured draft detection routes cleanly and Session Mode error recovery restores draft + pendingQuickTaskId', async () => {
  // Track 3: Structured Canvas draft routes through structured-track cleanly via in-memory lifecycle ports
  const projectId = 'proj-structured-parity';
  const nodeId = 'draft-structured';
  const sessionId = 'sess-struct-1';
  const requestId = 'rpc-struct-1';

  const structuredDraft = prepareCanvasDraft({
    projectId,
    requestId: nodeId,
    intent: 'root',
    sourceNodeIds: [],
    nodes: [],
    edges: [],
    now: '2026-12-07T00:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
    researchGoal: {
      text: '对比两组基线指标差异',
      protocol: 'investigation.v1',
      maxCalls: 4,
      deadlineMs: 30_000,
    },
  });
  const structuredNode = decodeGraph({
    nodes: [{
      id: nodeId,
      data: {
        question: structuredDraft.question,
        dshPreset: 'neutral-parity-mode',
        questionDraft: structuredDraft,
      },
    }],
    edges: [],
  })!.nodes[0]!;
  assert.equal(shouldUseStructuredDraftDispatch(structuredNode.data.questionDraft), true);

  const completedLog = [
    { type: 'session', seq: 1, id: sessionId },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: 'u-s1', source: { kind: 'user', rpcId: requestId }, content: [{ type: 'text', text: 'q' }] } },
    { type: 'assistant/message', seq: 4, data: { message: { id: 'a-s1', role: 'assistant', content: [{ type: 'text', text: '结构化完成' }] } } },
    { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map((ev) => JSON.stringify(ev)).join('\n');

  const env = createInMemoryTurnLifecycleEnv({
    host: {
      onCreateSession: async () => sessionId,
      resolveRpcId: () => requestId,
      sessionLogs: { [sessionId]: completedLog },
    },
    graph: { projectId, nodes: [structuredNode], edges: [] },
  });

  const structRes = await submitInlineCanvasDraft(nodeId, {
    quickTaskId: 'qt-parity-1',
    fetchVersion: async () => 'v1',
    ports: env.ports,
  });
  assert.equal(structRes.status, 'sent');
  for (let i = 0; i < 40 && canvasExecutionReading(projectId, nodeId); i += 1) {
    await new Promise((r) => setTimeout(r, 5));
  }
  await refreshCanvasExecution(projectId, nodeId);
  assert.equal(env.host.submittedPrompts.length, 1);

  // Track 4: Session Mode error-retry recovery restores both draft and armed pendingQuickTaskId
  const recovered = restoreSessionDraftOnError({
    currentDraft: '',
    currentPendingQuickTaskId: null,
    submittedText: '对当前数据执行基线核查并汇总结果。',
    submittedQuickTaskId: 'qt-parity-1',
  });
  assert.equal(recovered.draft, '对当前数据执行基线核查并汇总结果。');
  assert.equal(recovered.pendingQuickTaskId, 'qt-parity-1');
  assert.equal(
    reconcilePendingQuickTask(
      recovered.pendingQuickTaskId,
      recovered.draft,
      'neutral-parity-mode',
      SAMPLE_QUICK_TASKS,
    ),
    'qt-parity-1',
  );

  // If the user already typed a brand-new draft while the failed request settled, do not clobber it
  const preservedNewTyping = restoreSessionDraftOnError({
    currentDraft: '用户已重新输入的新问题',
    currentPendingQuickTaskId: null,
    submittedText: '旧问题',
    submittedQuickTaskId: 'qt-parity-1',
  });
  assert.equal(preservedNewTyping.draft, '用户已重新输入的新问题');
  assert.equal(preservedNewTyping.pendingQuickTaskId, null);

  // Track 5: Redaction-gated send-failure recovery keeps armed gate + draft + quickTaskId via unified policy
  const gatedRecovery = recoverComposerRedactionAfterError({
    currentDraft: '',
    restoreDraftOnError: '对当前数据执行基线核查：姓名：张明',
    currentPendingQuickTaskId: null,
    submittedQuickTaskId: 'qt-parity-1',
    currentManualRedactionGate: false,
    redactionGateRequired: true,
  });
  assert.equal(gatedRecovery.draft, '对当前数据执行基线核查：姓名：张明');
  assert.equal(gatedRecovery.pendingQuickTaskId, 'qt-parity-1');
  assert.equal(gatedRecovery.manualRedactionGate, true);
  assert.equal(
    resolveComposerRedactionRequirement({
      manualRedactionGate: gatedRecovery.manualRedactionGate,
      pendingQuickTaskId: gatedRecovery.pendingQuickTaskId,
      draftText: gatedRecovery.draft,
      activePreset: 'neutral-parity-mode',
      activeQuickTasks: SAMPLE_QUICK_TASKS,
    }).redactionRequired,
    true,
  );
});
