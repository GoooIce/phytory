import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { createWorkbenchProject, loadProjectById, saveWorkbenchGraph } from './graph-storage.ts';
import { decodeGraph } from './model.ts';
import { useWorkbench } from '../store.ts';
import {
  replayEvidenceNode,
  resolveNodeOriginalSessionId,
  retryThoughtNodeRequest,
} from './canvas-inline-retry.ts';
import { prepareCanvasDraft } from './canvas-drafts.ts';
import { saveCanvasQuestionDraft } from './canvas-draft-store.ts';
import {
  answerCanvasApproval,
  answerCanvasQuestion,
  dispatchCanvasRequest,
  executionKey,
  useCanvasExecutions,
} from './canvas-execution.ts';
import { listCanvasExecutions } from './canvas-execution-store.ts';
import { canvasApprovalCard } from './canvas-approval.ts';
import { canvasQuestionCard } from './canvas-question.ts';
import { corpusGraph } from './corpus.ts';
import { assertAuditExportAllowed, buildAuditBundle, SensitiveAuditError } from './evidence/audit.ts';
import type { EvidenceRecord } from './evidence/types.ts';
import {
  LITERATURE_AUDIT_SCHEMA_VERSION,
  RETRACTED_RISK_TAG,
  compileSelectedLiteraturePrompt,
  validateLiteratureSelectionForTarget,
  type LiteratureAuditPayload,
} from './academic/contracts.ts';

const database = new Map<IDBValidKey, unknown>();
const local = new Map<string, string>();
let databaseQueue: Promise<void> = Promise.resolve();
const originalGlobals = ['indexedDB', 'localStorage', 'window'].map(
  key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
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
            let aborted = false;
            let active = false;
            const requests: Array<() => void> = [];
            const tx = {
              error: new Error('IndexedDB unavailable'),
              oncomplete: undefined as (() => void) | undefined,
              onabort: undefined as (() => void) | undefined,
              onerror: undefined as (() => void) | undefined,
              abort: () => { aborted = true; },
              objectStore: () => ({
                transaction: tx,
                get: (key: IDBValidKey) => {
                  const read = {
                    result: undefined as unknown,
                    error: new Error('IndexedDB read denied'),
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
                },
                delete: (key: IDBValidKey) => {
                  deleted.add(key);
                },
              }),
            };
            databaseQueue = databaseQueue.then(() => new Promise<void>(done => {
              active = true;
              for (const req of requests) queueMicrotask(req);
              setImmediate(() => {
                if (aborted) tx.onabort?.();
                else {
                  for (const [key, value] of writes) database.set(key, value);
                  for (const key of deleted) database.delete(key);
                  tx.oncomplete?.();
                }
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

beforeEach(() => {
  database.clear();
  local.clear();
  Reflect.deleteProperty(globalThis, 'window');
});

after(() => {
  for (const [key, old] of originalGlobals) {
    if (old) Object.defineProperty(globalThis, key, old);
    else Reflect.deleteProperty(globalThis, key);
  }
});

async function waitForCondition(predicate: () => boolean, label: string) {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`timed out: ${label}`);
}

async function mountProject(name: string, nodes: Record<string, unknown>[], edges: Record<string, unknown>[] = []) {
  const projectId = await createWorkbenchProject(name);
  const graph = decodeGraph({ nodes, edges })!;
  await saveWorkbenchGraph({ source: 'project', projectId, projectName: name, ...graph }, graph);
  useWorkbench.setState({
    ...graph,
    source: 'project',
    projectId,
    projectName: name,
    ready: true,
    readOnly: false,
    presentation: false,
    projectRecovery: null,
    switchingProject: false,
    selectedId: null,
    selectedIds: [],
  });
  return projectId;
}

test('M2: ThoughtNode 重试收敛至内联 sendDshTurn，预填原会话并清除旧 pending 状态', async t => {
  const projectId = await mountProject('M2 内联重试', [
    {
      id: 'legacy-retry',
      data: {
        kind: 'thought',
        question: '核对基因表达差异统计摘要',
        response: '',
        researchPending: true,
        researchDelivery: 'failed',
        researchSessionId: 'sess-orig-m2',
      },
    },
  ]);

  let createdSessions = 0;
  const observedSessions: string[] = [];
  const submittedTexts: string[] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: async () => {
            createdSessions += 1;
            return 'sess-unexpected';
          },
          observe: async (sessionId: string) => {
            observedSessions.push(sessionId);
            return {
              release() {},
              submit: async (text: string, before: (id: string) => Promise<void>) => {
                await before('rpc-m2-retry');
                submittedTexts.push(text);
                return { accepted: true };
              },
            };
          },
        },
      },
    },
  });

  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response([
    { type: 'session', id: 'sess-orig-m2' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    {
      type: 'user/message',
      seq: 2,
      data: {
        id: 'u-m2',
        source: { kind: 'user', rpcId: 'rpc-m2-retry' },
        content: [{ type: 'text', text: '核对基因表达差异统计摘要' }],
      },
    },
    {
      type: 'assistant/message',
      seq: 3,
      data: { message: { id: 'a-m2', content: [{ type: 'text', text: '已完成统计核对并输出摘要。' }] } },
    },
    { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map(item => JSON.stringify(item)).join('\n'));
  t.after(() => { globalThis.fetch = oldFetch; });

  const targetNode = useWorkbench.getState().nodes.find(n => n.id === 'legacy-retry');
  assert.equal(resolveNodeOriginalSessionId(targetNode), 'sess-orig-m2');

  const result = await retryThoughtNodeRequest('legacy-retry');
  assert.equal(result.mode, 'inline-dsh');
  assert.equal(result.nodeId, 'legacy-retry');
  assert.equal(result.sessionId, 'sess-orig-m2');
  assert.equal(createdSessions, 0, '已有原会话时应直达复用原会话而不新建');
  assert.deepEqual(observedSessions, ['sess-orig-m2']);
  assert.deepEqual(submittedTexts, ['核对基因表达差异统计摘要']);

  await waitForCondition(
    () => useWorkbench.getState().nodes.find(n => n.id === 'legacy-retry')?.data.dshTurnState === 'completed',
    'M2 inline retry completes',
  );

  const updated = useWorkbench.getState().nodes.find(n => n.id === 'legacy-retry')!;
  assert.equal(updated.data.researchPending, undefined);
  assert.equal(updated.data.researchDelivery, undefined);
  assert.equal(updated.data.dshSessionId, 'sess-orig-m2');
  assert.equal(updated.data.response, '已完成统计核对并输出摘要。');

  const reloaded = await loadProjectById(projectId);
  const persisted = reloaded?.graph.nodes.find(n => n.id === 'legacy-retry')!;
  assert.equal(persisted.data.researchPending, undefined, '重载后不应恢复旧 pending 态');
  assert.equal(persisted.data.researchDelivery, undefined);
  assert.equal(persisted.data.dshTurnState, 'completed');
});

test('M2: 无原会话的旧草稿节点重试时自动新建内联会话直达', async t => {
  await mountProject('M2 无原会话重试', [
    {
      id: 'legacy-no-session',
      data: {
        kind: 'thought',
        question: '整理实验条件对照表',
        response: '',
        researchPending: true,
        researchDelivery: 'manual',
      },
    },
  ]);

  const created: string[] = [];
  const submitted: string[] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: async () => {
            created.push('sess-fresh-m2');
            return 'sess-fresh-m2';
          },
          observe: async () => ({
            release() {},
            submit: async (text: string, before: (id: string) => Promise<void>) => {
              await before('rpc-m2-fresh');
              submitted.push(text);
              return { accepted: true };
            },
          }),
        },
      },
    },
  });

  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response([
    { type: 'session', id: 'sess-fresh-m2' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    {
      type: 'user/message',
      seq: 2,
      data: {
        id: 'u-m2-fresh',
        source: { kind: 'user', rpcId: 'rpc-m2-fresh' },
        content: [{ type: 'text', text: '整理实验条件对照表' }],
      },
    },
    { type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map(item => JSON.stringify(item)).join('\n'));
  t.after(() => { globalThis.fetch = oldFetch; });

  const result = await retryThoughtNodeRequest('legacy-no-session');
  assert.equal(result.mode, 'inline-dsh');
  assert.equal(result.sessionId, 'sess-fresh-m2');
  assert.deepEqual(created, ['sess-fresh-m2']);
  assert.deepEqual(submitted, ['整理实验条件对照表']);

  await waitForCondition(
    () => useWorkbench.getState().nodes.find(n => n.id === 'legacy-no-session')?.data.dshTurnState === 'completed',
    'M2 fresh inline retry completes',
  );
});

test('M2: 历史只读旧宿主（无 canvasExecution）重试时预填原目标会话单步直达', async t => {
  await mountProject('M2 历史旧宿主兼容', [
    {
      id: 'legacy-readonly-host',
      data: {
        kind: 'thought',
        question: '核查旧版只读节点的原始会话投递',
        response: '',
        researchPending: true,
        researchDelivery: 'failed',
        researchSessionId: 'sess-legacy-direct',
      },
    },
  ]);

  const openedSessions: string[] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        openSession: (sid: string) => {
          openedSessions.push(sid);
          return true;
        },
      },
    },
  });

  const followupCalls: Array<{ url: string; body: string }> = [];
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    followupCalls.push({ url: String(input), body: String(init?.body ?? '') });
    return Response.json({ accepted: true });
  };
  t.after(() => { globalThis.fetch = oldFetch; });

  const result = await retryThoughtNodeRequest('legacy-readonly-host');
  assert.equal(result.mode, 'legacy-direct');
  assert.equal(result.delivery, 'sent');
  assert.equal(result.sessionId, 'sess-legacy-direct');
  assert.equal(followupCalls.length, 1);
  assert.match(followupCalls[0].url, /\/sessions\/sess-legacy-direct\/followup$/);
  assert.deepEqual(openedSessions, ['sess-legacy-direct']);
  assert.equal(useWorkbench.getState().nodes.find(n => n.id === 'legacy-readonly-host')?.data.researchDelivery, 'sent');
});

function sampleValidatedEvidenceRecord(sessionId = 'sess-evidence-orig'): EvidenceRecord {
  const sample = corpusGraph('evidence-kinds').nodes.find(n => n.id === 'ek-relations')?.data.record;
  assert.ok(sample);
  const cloned = structuredClone(sample);
  cloned.fixture = false;
  cloned.provenance = { ...cloned.provenance, fixture: false, sessionId };
  return cloned;
}

test('M3: Inspector 证据重跑收敛至内联 sendDshTurn，保留只读原证据并预填原会话', async t => {
  const originalRecord = sampleValidatedEvidenceRecord('sess-ev-m3');
  await mountProject('M3 内联重跑', [
    {
      id: 'ev-source',
      data: {
        kind: 'thought',
        question: '复验样本组 A 与 B 的表型相关性',
        response: '原证据回答文本',
        evidence: originalRecord,
        validation: originalRecord.validation,
      },
    },
  ]);

  const observedSessions: string[] = [];
  const submittedTexts: string[] = [];
  let createdSessions = 0;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: async () => {
            createdSessions += 1;
            return 'sess-unexpected';
          },
          observe: async (sessionId: string) => {
            observedSessions.push(sessionId);
            return {
              release() {},
              submit: async (text: string, before: (id: string) => Promise<void>) => {
                await before('rpc-m3-replay');
                submittedTexts.push(text);
                return { accepted: true };
              },
            };
          },
        },
      },
    },
  });

  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response([
    { type: 'session', id: 'sess-ev-m3' },
    { type: 'turn/start', seq: 1, data: { turn: 2 } },
    {
      type: 'user/message',
      seq: 2,
      data: {
        id: 'u-m3',
        source: { kind: 'user', rpcId: 'rpc-m3-replay' },
        content: [{ type: 'text', text: '复验样本组 A 与 B 的表型相关性' }],
      },
    },
    {
      type: 'assistant/message',
      seq: 3,
      data: { message: { id: 'a-m3', content: [{ type: 'text', text: '重跑已完成。' }] } },
    },
    { type: 'turn/end', seq: 4, data: { turn: 2, reason: { kind: 'completed' } } },
  ].map(item => JSON.stringify(item)).join('\n'));
  t.after(() => { globalThis.fetch = oldFetch; });

  const result = await replayEvidenceNode('ev-source');
  assert.equal(result.mode, 'inline-dsh');
  assert.notEqual(result.nodeId, 'ev-source', '重跑必须新建请求节点，不覆盖原证据');
  assert.equal(result.sessionId, 'sess-ev-m3');
  assert.equal(createdSessions, 0);
  assert.deepEqual(observedSessions, ['sess-ev-m3']);
  assert.deepEqual(submittedTexts, ['复验样本组 A 与 B 的表型相关性']);

  await waitForCondition(
    () => useWorkbench.getState().nodes.find(n => n.id === result.nodeId)?.data.dshTurnState === 'completed',
    'M3 inline replay completes',
  );

  const state = useWorkbench.getState();
  const sourceAfter = state.nodes.find(n => n.id === 'ev-source')!;
  const replayNode = state.nodes.find(n => n.id === result.nodeId)!;
  assert.equal(sourceAfter.data.response, '原证据回答文本', '原证据节点必须保持只读不变');
  assert.equal(sourceAfter.data.record?.id, originalRecord.id);
  assert.equal(replayNode.data.replayOf, 'ev-source');
  assert.equal(replayNode.data.researchPending, undefined);
  assert.equal(replayNode.data.dshSessionId, 'sess-ev-m3');
  assert.equal(state.selectedId, 'ev-source', '焦点留在原证据节点以便检验面板展示重跑状态');
});

test('M3: 无 canvasExecution 的旧宿主重跑证据时预填原会话单步直达', async t => {
  const originalRecord = sampleValidatedEvidenceRecord('sess-ev-legacy');
  await mountProject('M3 旧宿主重跑', [
    {
      id: 'ev-legacy',
      data: {
        kind: 'thought',
        question: '旧版只读证据重跑问题',
        response: '旧证据',
        evidence: originalRecord,
        validation: originalRecord.validation,
      },
    },
  ]);

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        openSession: () => true,
      },
    },
  });

  const followupCalls: string[] = [];
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    followupCalls.push(String(input));
    return Response.json({ accepted: true });
  };
  t.after(() => { globalThis.fetch = oldFetch; });

  const result = await replayEvidenceNode('ev-legacy');
  assert.equal(result.mode, 'legacy-direct');
  assert.equal(result.delivery, 'sent');
  assert.equal(result.sessionId, 'sess-ev-legacy');
  assert.equal(followupCalls.length, 1);
  assert.match(followupCalls[0], /\/sessions\/sess-ev-legacy\/followup$/);
  const replayNode = useWorkbench.getState().nodes.find(n => n.id === result.nodeId)!;
  assert.equal(replayNode.data.replayOf, 'ev-legacy');
  assert.equal(replayNode.data.researchDelivery, 'sent');
});

test('M1 + Runtime Host Approval & Clarification: 执行面板直发常规与机会任务，宿主审批与澄清保持独立', async t => {
  const projectId = await mountProject('M1 直发与宿主审批', []);
  const draft = prepareCanvasDraft({
    projectId,
    requestId: 'req-direct-1',
    intent: 'root',
    sourceNodeIds: [],
    nodes: [],
    edges: [],
    now: '2026-11-29T00:00:00Z',
    composition: {
      mode: 'entity',
      src: { type: 'gene', id: 'G001', label: 'GeneA' },
      condition: 'ln',
      direction: 'both',
      datasetVersion: 'v1',
    },
  });
  saveCanvasQuestionDraft(draft);

  const oppDraft = prepareCanvasDraft({
    projectId,
    requestId: 'req-opp-1',
    intent: 'root',
    sourceNodeIds: [],
    nodes: useWorkbench.getState().nodes,
    edges: useWorkbench.getState().edges,
    now: '2026-11-29T00:00:01Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
    researchGoal: {
      protocol: 'research-opportunity.v1',
      text: '评估公开方法论文',
      sourceUrl: 'https://example.org/paper',
      maxCalls: 8,
      deadlineMs: 120000,
    },
  });
  saveCanvasQuestionDraft(oppDraft);

  const listeners = new Map<string, (snapshot: {
    openState: string;
    running: boolean;
    removed: boolean;
    error: string | null;
    interaction: {
      key: string;
      kind: string;
      sessionId: string;
      toolName: string | null;
      callId: string | null;
      reason: string | null;
      answerable: boolean;
      questions?: Array<{ id: string; question: string; options?: Array<{ label: string }> }>;
      questionState?: string;
    } | null;
  }) => void>();
  const approvalAnswers: Array<{ key: string; callId: string; decision: string }> = [];
  const questionAnswers: Array<{ key: string; callId: string; answers: unknown[] }> = [];
  const createdSessions: string[] = [];
  let seq = 0;

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: async () => {
            seq += 1;
            const sid = `sess-m1-${seq}`;
            createdSessions.push(sid);
            return sid;
          },
          observe: async (sessionId: string, listener: (snapshot: never) => void) => {
            listeners.set(sessionId, listener as never);
            return {
              release() {},
              submit: async (_text: string, before: (id: string) => Promise<void>) => {
                await before(`rpc-${sessionId}`);
                return { accepted: true };
              },
              answerApproval: async (key: string, callId: string, decision: 'allowed-once' | 'rejected') => {
                approvalAnswers.push({ key, callId, decision });
              },
              answerQuestion: async (key: string, callId: string, answers: unknown[]) => {
                questionAnswers.push({ key, callId, answers });
              },
            };
          },
        },
      },
    },
  });

  const clarificationQuestions = [{ id: 'scope-confirm:1', question: '请确认分析范围', options: [{ label: '继续当前范围' }] }];
  let endTurns = false;
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes('research-tasks')) {
      const receipt = listCanvasExecutions().find(item => item.nodeId === 'req-opp-1');
      return Response.json({
        taskId: receipt?.task?.taskId ?? 'task-opp',
        sessionId: 'sess-m1-2',
        requestId: 'rpc-sess-m1-2',
        status: endTurns ? 'finished' : 'active',
        calls: 1,
      });
    }
    if (url.includes('sess-m1-1')) {
      return new Response([
        { type: 'session', id: 'sess-m1-1' },
        { type: 'turn/start', seq: 1, data: { turn: 1 } },
        {
          type: 'user/message',
          seq: 2,
          data: { id: 'um-1', source: { kind: 'user', rpcId: 'rpc-sess-m1-1' }, content: [{ type: 'text', text: draft.contextText }] },
        },
        {
          type: 'tool/call',
          seq: 3,
          data: { callId: 'call-shell-1', name: 'bash', arguments: '{"cmd":"ls"}' },
        },
        {
          type: 'approval/asked',
          seq: 4,
          data: { id: 'audit-1', callId: 'call-shell-1', toolName: 'bash', reason: '需要宿主单次授权运行命令' },
        },
        ...(endTurns ? [{ type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } }] : []),
      ].map(item => JSON.stringify(item)).join('\n'));
    }
    return new Response([
      { type: 'session', id: 'sess-m1-2' },
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      {
        type: 'user/message',
        seq: 2,
        data: { id: 'um-2', source: { kind: 'user', rpcId: 'rpc-sess-m1-2' }, content: [{ type: 'text', text: oppDraft.contextText }] },
      },
      {
        type: 'tool/call',
        seq: 3,
        data: { callId: 'call-q-1', name: 'ask_user_question', arguments: JSON.stringify({ questions: clarificationQuestions }) },
      },
      ...(endTurns ? [{ type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } }] : []),
    ].map(item => JSON.stringify(item)).join('\n'));
  };
  t.after(() => { globalThis.fetch = oldFetch; });

  await dispatchCanvasRequest('req-direct-1', draft.contextText, draft);
  await dispatchCanvasRequest('req-opp-1', oppDraft.contextText, oppDraft);
  assert.deepEqual(createdSessions, ['sess-m1-1', 'sess-m1-2']);

  // Trigger Runtime Host Approval on sess-m1-1
  listeners.get('sess-m1-1')?.({
    openState: 'open',
    running: true,
    removed: false,
    error: null,
    interaction: {
      key: 'appr-key-1',
      kind: 'approval',
      sessionId: 'sess-m1-1',
      toolName: 'bash',
      callId: 'call-shell-1',
      reason: '需要宿主单次授权运行命令',
      answerable: true,
    },
  });

  await waitForCondition(
    () => Boolean(canvasApprovalCard(useCanvasExecutions.getState().views[executionKey(projectId, 'req-direct-1')])?.answerable),
    'runtime host approval card becomes answerable',
  );
  const approvalCard = canvasApprovalCard(useCanvasExecutions.getState().views[executionKey(projectId, 'req-direct-1')])!;
  assert.equal(approvalCard.toolName, 'bash');
  assert.equal(approvalCard.auditId, 'audit-1');

  await answerCanvasApproval(projectId, 'req-direct-1', 'appr-key-1', 'audit-1', 'allowed-once');
  assert.deepEqual(approvalAnswers, [{ key: 'appr-key-1', callId: 'call-shell-1', decision: 'allowed-once' }]);

  // Trigger Runtime Clarification Question on sess-m1-2
  listeners.get('sess-m1-2')?.({
    openState: 'open',
    running: true,
    removed: false,
    error: null,
    interaction: {
      key: 'q-key-1',
      kind: 'question',
      sessionId: 'sess-m1-2',
      toolName: 'ask_user_question',
      callId: 'call-q-1',
      reason: null,
      answerable: true,
      questionState: 'open',
      questions: clarificationQuestions,
    },
  });

  await waitForCondition(
    () => Boolean(canvasQuestionCard(useCanvasExecutions.getState().views[executionKey(projectId, 'req-opp-1')])?.answerable),
    'runtime clarification question card becomes answerable',
  );
  await answerCanvasQuestion(projectId, 'req-opp-1', 'q-key-1', [{ id: 'scope-confirm:1', selected: ['继续当前范围'] }]);
  assert.equal(questionAnswers.length, 1);
  assert.equal(questionAnswers[0].callId, 'call-q-1');

  // Settle both sessions cleanly so no polling timers linger after the test.
  endTurns = true;
  listeners.get('sess-m1-1')?.({ openState: 'open', running: false, removed: false, error: null, interaction: null });
  listeners.get('sess-m1-2')?.({ openState: 'open', running: false, removed: false, error: null, interaction: null });
  await waitForCondition(
    () => useCanvasExecutions.getState().views[executionKey(projectId, 'req-direct-1')]?.execution.observation === 'completed'
      && useCanvasExecutions.getState().views[executionKey(projectId, 'req-opp-1')]?.execution.observation === 'completed',
    'M1 executions settle cleanly',
  );
});

test('M4: 敏感路径审计导出继续要求边界确认，取消阻止导出，确认后放行', async () => {
  const record = sampleValidatedEvidenceRecord('sess-m4');
  record.raw = 'exported from /Users/researcher/private/dataset.csv';

  const first = await buildAuditBundle(record, { createdAt: '2026-11-29T00:00:00.000Z' });
  assert.equal(first.privacy.sensitivePathScan.status, 'found');
  assert.throws(() => assertAuditExportAllowed(first), SensitiveAuditError);

  // Cancel path via store boundary confirmation
  const cancelPromise = useWorkbench.getState().requestConfirm({
    title: '审计包包含疑似绝对路径',
    message: '发现疑似本机路径',
    confirmLabel: '仍然导出',
    cancelLabel: '取消',
  });
  assert.equal(useWorkbench.getState().confirmRequest?.title, '审计包包含疑似绝对路径');
  useWorkbench.getState().resolveConfirm(false);
  assert.equal(await cancelPromise, false);

  // Confirm path acknowledges sensitive paths and allows export
  const confirmPromise = useWorkbench.getState().requestConfirm({
    title: '审计包包含疑似绝对路径',
    message: '发现疑似本机路径',
    confirmLabel: '仍然导出',
    cancelLabel: '取消',
  });
  useWorkbench.getState().resolveConfirm(true);
  assert.equal(await confirmPromise, true);

  const acknowledged = await buildAuditBundle(record, {
    createdAt: '2026-11-29T00:00:00.000Z',
    acknowledgeSensitivePaths: true,
  });
  assert.equal(acknowledged.privacy.sensitivePathScan.status, 'acknowledged');
  assert.doesNotThrow(() => assertAuditExportAllowed(acknowledged));
});

test('M5: 撤稿文献勾选继续要求边界确认并强制注入 [RETRACTED] 硬标签', () => {
  const audit: LiteratureAuditPayload = {
    schema_version: LITERATURE_AUDIT_SCHEMA_VERSION,
    topic: 'Retraction boundary regression',
    query_summary: 'retraction check',
    sources_queried: ['crossref'],
    sources_unavailable: [],
    prisma: { identified: 2, deduplicated: 2, screened: 2, included: 1 },
    items: [
      {
        id: 'lit-retracted-1',
        title: 'Retracted finding example',
        authors: ['Smith J'],
        year: 2021,
        doi: '10.1000/retracted-test',
        source: 'crossref',
        status: 'retracted',
        retraction_note: 'Retracted due to data fabrication.',
      },
    ],
    artifacts: [],
    provenance: {
      evidence_boundary: 'external_not_evidence',
      fetched_at: '2026-11-29T00:00:00Z',
      script_ref: '.dsh/skills/lit-review/scripts/lit_search.py',
    },
  };

  const unconfirmed = validateLiteratureSelectionForTarget(audit, ['lit-retracted-1'], [], '/paper-draft');
  assert.equal(unconfirmed.ok, false, '未经二次确认的撤稿文献不得通过校验');
  assert.equal(unconfirmed.acceptedItems.length, 0, '未经二次确认的撤稿文献不得进入已选集合');
  assert.deepEqual(unconfirmed.unconfirmedRetractedIds, ['lit-retracted-1']);

  const confirmed = validateLiteratureSelectionForTarget(audit, ['lit-retracted-1'], ['lit-retracted-1'], '/paper-draft');
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.acceptedItems.length, 1);
  assert.deepEqual(confirmed.unconfirmedRetractedIds, []);

  const prompt = compileSelectedLiteraturePrompt(audit, ['lit-retracted-1'], ['lit-retracted-1'], {
    targetSkill: '/paper-draft',
  });
  assert.equal(prompt.includes(RETRACTED_RISK_TAG), true, '确认后必须强制注入 [RETRACTED] 硬标签');
});

test('M2: 送达状态为 pending/unknown 时拒绝自动重试，不重复派发', async () => {
  await mountProject('M2 状态防重', [
    {
      id: 'legacy-unknown',
      data: {
        kind: 'thought',
        question: '核查送达未知的旧请求',
        response: '',
        researchPending: true,
        researchDelivery: 'unknown',
        researchSessionId: 'sess-unknown',
      },
    },
  ]);

  let calls = 0;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        canvasExecution: {
          create: async () => { calls += 1; return 'x'; },
          observe: async () => { calls += 1; throw new Error('should not observe'); },
        },
      },
    },
  });

  await assert.rejects(retryThoughtNodeRequest('legacy-unknown'), /不能自动重试/);
  assert.equal(calls, 0);
});
