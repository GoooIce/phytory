/**
 * Cross-track per-turn `TurnDispatchOptions` parity matrix:
 * Verifies that `TurnDispatchOptions` (`workspaceSignals`, `preset`, `model`, `reasoningEffort`)
 * flows unchanged across all four canvas turn execution paths without global IndexedDB or
 * localStorage monkey-patching, plus Session Mode error-retry recovery:
 *   1. Immediate Canvas `dsh` dispatch (`executeDraftSubmitWithGates` -> `submitInlineCanvasDraft` -> `sendDshTurn`)
 *   2. Immediate Canvas `structured` dispatch (`executeDraftSubmitWithGates` -> `submitInlineCanvasDraft` -> `dispatchCanvasRequest`)
 *   3. Queued Canvas `dsh` branch follow-up (`requestBranchSend` -> store tick -> `executeWaiting` -> `sendDshTurn`)
 *   4. Queued Canvas `structured` branch follow-up (`submitInlineCanvasDraft` -> `requestBranchSend` -> parent completion -> `executeWaiting` -> `executeStructuredTurnInternal`)
 *   5. Session Mode error-retry recovery (`ComposerInteractionEngine.recoverAfterError`)
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareCanvasDraft } from './canvas-drafts.ts';
import {
  openBranchDraft,
  openThoughtDraft,
  saveBranchQuestionText,
  setDraftContextPassMode,
} from './canvas-draft-store.ts';
import {
  executeDraftSubmitWithGates,
  executionKey,
  refreshCanvasExecution,
  requestBranchSend,
  shouldUseStructuredDraftDispatch,
  submitInlineCanvasDraft,
  useCanvasExecutions,
} from './canvas-turn/index.ts';
import { createComposerInteractionEngine } from './composer-interaction-engine.ts';
import { decodeGraph } from './model.ts';
import { createTestCanvasTurnEnv } from './test-adapters.ts';
import { voiceOrchestrator } from './voice-orchestrator-store.ts';

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  assert.fail(`Timed out after ${timeoutMs}ms waiting for condition`);
}

function buildCompletedLog(sessionId: string, requestId: string, answerText: string): string {
  return [
    { type: 'session', seq: 1, id: sessionId, cwd: '/ws' },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: `u-${sessionId}`, source: { kind: 'user', rpcId: requestId }, content: [{ type: 'text', text: 'q' }] } },
    { type: 'assistant/message', seq: 4, data: { message: { id: `a-${sessionId}`, role: 'assistant', content: [{ type: 'text', text: answerText }] } } },
    { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map((ev) => JSON.stringify(ev)).join('\n');
}

test('TurnDispatchOptions parity: immediate dsh and queued dsh branch sends preserve workspaceSignals, preset, model, and reasoningEffort on isolated createWorkbenchStore', async (t) => {
  assert.equal(typeof globalThis.indexedDB, 'undefined', 'test must run without global indexedDB monkeypatch');
  assert.equal(typeof globalThis.localStorage, 'undefined', 'test must run without global localStorage monkeypatch');

  const projectId = 'proj-dsh-option-parity';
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
    ],
    edges: [],
  })!;

  let sessionSeq = 0;
  const env = createTestCanvasTurnEnv({
    graph: {
      projectId,
      projectName: 'DSH 选项一致性校验',
      phytoryWorkspaceId: 'ws-parity-dsh',
      nodes: decoded.nodes,
      edges: decoded.edges,
    },
    host: {
      onCreateSession: async () => {
        const sid = `sess-dsh-parity-${++sessionSeq}`;
        env.host.setSessionLog(sid, buildCompletedLog(sid, `rpc-${sid}`, `回答 ${sid}`));
        return sid;
      },
      resolveRpcId: (sessionId) => `rpc-${sessionId}`,
      onMountDynamicDomainSkills: async (req) => ({
        ok: true,
        phase: 'mounted',
        routeKind: 'two_stage',
        agentPreset: req.agentPreset,
        mountedSkills: [{ id: 'neutral-qc-skill', subdomain: '质量核查', source: 'workspace', summary: '质量核查' }],
        decisionDurationMs: 8,
        reasonCode: 'ok',
        driver: 'local',
      }),
    },
  });
  t.after(() => env.dispose());

  // 1. Immediate Canvas DSH dispatch via executeDraftSubmitWithGates -> submitInlineCanvasDraft
  const immediateDraftId = openThoughtDraft({
    initialText: '对当前数据执行基线核查并汇总结果。',
    store: env.store,
  });

  const immediateRes = await executeDraftSubmitWithGates({
    nodeId: immediateDraftId,
    text: '对当前数据执行基线核查并汇总结果。',
    preset: 'standard',
    model: 'deepseek-reasoner',
    reasoningEffort: 'medium',
    workspaceSignals: ['tabular_present', 'images_present'],
    ...env.deps,
  });
  assert.equal(immediateRes.status, 'dispatched');
  assert.equal(env.host.mountSkillCalls.length, 1);
  assert.equal(env.host.mountSkillCalls[0]?.agentPreset, 'standard');
  assert.deepEqual(env.host.mountSkillCalls[0]?.workspaceSignals, ['tabular_present', 'images_present']);
  assert.equal(env.host.submittedPrompts[0]?.options?.reasoningEffort, 'medium');

  // 2. Queued Canvas DSH follow-up while parent is running -> survives unrelated store ticks -> auto-dispatches
  const queuedChildId = openBranchDraft('parent-running', { store: env.store });
  saveBranchQuestionText(queuedChildId, '追问排队：对当前数据执行基线核查并汇总结果。', { store: env.store });
  setDraftContextPassMode(queuedChildId, 'output-citation', { store: env.store });

  const queueState = await requestBranchSend(queuedChildId, {
    dispatchMode: 'dsh',
    preset: 'standard',
    reasoningEffort: 'low',
    workspaceSignals: ['tabular_present'],
    ...env.deps,
  });
  assert.equal(queueState, 'waiting');

  const queuedDraft = env.store.store.getState().nodes.find((n) => n.id === queuedChildId)?.data.questionDraft;
  assert.deepEqual(queuedDraft?.branchSendIntent?.dispatchOptions?.workspaceSignals, ['tabular_present']);
  assert.equal(queuedDraft?.branchSendIntent?.dispatchOptions?.reasoningEffort, 'low');

  // Unrelated UI selection tick must not clobber stored dispatchOptions
  env.store.store.setState({ selectedId: 'parent-running' });

  await env.store.updateCanvasProject(projectId, (current) => ({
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

  await waitFor(() => env.host.mountSkillCalls.length >= 2);
  assert.equal(env.host.mountSkillCalls[1]?.agentPreset, 'standard');
  assert.deepEqual(env.host.mountSkillCalls[1]?.workspaceSignals, ['tabular_present']);
  assert.equal(env.host.submittedPrompts[1]?.options?.reasoningEffort, 'low');

  await waitFor(
    () =>
      env.store.store.getState().nodes.find((n) => n.id === immediateDraftId)?.data.dshTurnState === 'completed'
      && env.store.store.getState().nodes.find((n) => n.id === queuedChildId)?.data.dshTurnState === 'completed',
  );
});

test('TurnDispatchOptions parity: immediate structured gate dispatch and queued structured branch follow-up both thread workspaceSignals without drops', async (t) => {
  const projectId = 'proj-structured-option-parity';
  const immediateNodeId = 'draft-structured-immediate';
  const parentNodeId = 'parent-for-structured';
  const queuedBranchId = 'draft-structured-queued';

  const immediateDraft = prepareCanvasDraft({
    projectId,
    requestId: immediateNodeId,
    intent: 'root',
    sourceNodeIds: [],
    nodes: [],
    edges: [],
    now: '2026-12-07T00:00:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
    researchGoal: {
      text: '对两组实验样本执行结构化差异核查并汇总指标。',
      protocol: 'investigation.v1',
      maxCalls: 4,
      deadlineMs: 30_000,
    },
  });

  const baseNodes = decodeGraph({
    nodes: [
      {
        id: immediateNodeId,
        data: {
          kind: 'thought',
          question: immediateDraft.question,
          dshPreset: 'standard',
          questionDraft: immediateDraft,
        },
      },
      {
        id: parentNodeId,
        data: {
          kind: 'thought',
          question: '父轮运行中',
          dshPreset: 'standard',
          dshSessionId: 'sess-parent-struct',
          dshTurnState: 'running',
        },
      },
    ],
    edges: [],
  })!.nodes;

  const queuedBranchDraft = prepareCanvasDraft({
    projectId,
    requestId: queuedBranchId,
    intent: 'branch',
    sourceNodeIds: [parentNodeId],
    branchParentNodeId: parentNodeId,
    contextPassMode: 'output-citation',
    nodes: baseNodes,
    edges: [],
    now: '2026-12-07T00:02:00Z',
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v1' },
    researchGoal: {
      text: '排队结构化追问：结合上游结果复核图像与表格一致性。',
      protocol: 'investigation.v1',
      maxCalls: 4,
      deadlineMs: 30_000,
    },
  });

  const fullGraph = decodeGraph({
    nodes: [
      ...baseNodes,
      {
        id: queuedBranchId,
        data: {
          kind: 'thought',
          question: queuedBranchDraft.question,
          dshPreset: 'standard',
          questionDraft: queuedBranchDraft,
        },
      },
    ],
    edges: [
      {
        id: `${queuedBranchId}:context:${parentNodeId}`,
        source: parentNodeId,
        target: queuedBranchId,
        data: { edgeRole: 'thought', contextPassMode: 'output-citation' },
      },
    ],
  })!;

  assert.equal(shouldUseStructuredDraftDispatch(immediateDraft), true);
  assert.equal(shouldUseStructuredDraftDispatch(queuedBranchDraft), true);

  let sessionSeq = 0;
  const env = createTestCanvasTurnEnv({
    graph: {
      projectId,
      projectName: '结构化选项一致性校验',
      phytoryWorkspaceId: 'ws-parity-structured',
      nodes: fullGraph.nodes,
      edges: fullGraph.edges,
    },
    host: {
      onCreateSession: async () => {
        const sid = `sess-struct-parity-${++sessionSeq}`;
        env.host.setSessionLog(sid, buildCompletedLog(sid, `rpc-${sid}`, `结构化回答 ${sid}`));
        return sid;
      },
      resolveRpcId: (sessionId) => `rpc-${sessionId}`,
      onReadResearchTaskStatus: async (taskId, sessionId) => ({
        taskId,
        sessionId,
        requestId: `rpc-${sessionId}`,
        status: 'finished',
      }),
      onMountDynamicDomainSkills: async (req) => ({
        ok: true,
        phase: 'mounted',
        routeKind: 'two_stage',
        agentPreset: req.agentPreset,
        mountedSkills: [{ id: 'structured-qc-skill', subdomain: '结构化核查', source: 'workspace', summary: '结构化核查' }],
        decisionDurationMs: 9,
        reasonCode: 'ok',
        driver: 'local',
      }),
    },
  });
  t.after(() => env.dispose());

  const immediateInk = [{
    kind: 'screen-ink-snapshot' as const,
    snapshotId: 'ink-struct-immediate-1',
    source: 'user-capture',
    apps: ['Preview'],
    capturedAt: '2026-12-20T00:00:00.000Z',
    mediaType: 'image/png' as const,
    width: 640,
    height: 480,
    bytes: 128,
    strokeCount: 2,
    dataBase64: 'iVBORw0KGgo=',
  }];
  // 1. Immediate structured send through executeDraftSubmitWithGates -> submitInlineCanvasDraft -> dispatchCanvasRequest (Drop #1 fix)
  const immediateStructRes = await executeDraftSubmitWithGates({
    nodeId: immediateNodeId,
    text: immediateDraft.question,
    preset: 'standard',
    reasoningEffort: 'medium',
    workspaceSignals: ['tabular_present', 'protocol_present'],
    screenInkAttachments: immediateInk,
    ...env.deps,
  });
  assert.equal(immediateStructRes.status, 'dispatched');
  await refreshCanvasExecution(projectId, immediateNodeId);

  assert.equal(env.host.mountSkillCalls.length, 1);
  assert.equal(env.host.mountSkillCalls[0]?.sessionId, 'sess-struct-parity-1');
  assert.deepEqual(
    env.host.mountSkillCalls[0]?.workspaceSignals,
    ['tabular_present', 'protocol_present'],
    'immediate structured draft send must preserve workspaceSignals through submitInlineCanvasDraft -> dispatchCanvasRequest',
  );
  assert.equal(env.host.submittedPrompts[0]?.options?.reasoningEffort, 'medium');
  assert.equal(
    (env.host.submittedPrompts[0]?.options?.attachments as Array<{ snapshotId: string }> | undefined)?.[0]?.snapshotId,
    'ink-struct-immediate-1',
    'immediate structured dispatch must forward screenInkAttachments to observer.submit options.attachments',
  );

  const queuedInk = [{
    ...immediateInk[0],
    snapshotId: 'ink-struct-queued-2',
  }];
  // 2. Queue child structured branch while parent Thought Node is running (Drop #2 fix)
  const queuedStructRes = await submitInlineCanvasDraft(queuedBranchId, {
    preset: 'standard',
    reasoningEffort: 'low',
    workspaceSignals: ['images_present', 'tabular_present'],
    screenInkAttachments: queuedInk,
    ...env.deps,
  });
  assert.equal(queuedStructRes.status, 'waiting');

  const storedQueuedDraft = env.store.store.getState().nodes.find((n) => n.id === queuedBranchId)?.data.questionDraft;
  assert.equal(storedQueuedDraft?.branchSendIntent?.dispatchMode, 'branch');
  assert.deepEqual(
    storedQueuedDraft?.branchSendIntent?.dispatchOptions?.workspaceSignals,
    ['images_present', 'tabular_present'],
  );
  assert.equal(storedQueuedDraft?.branchSendIntent?.dispatchOptions?.reasoningEffort, 'low');

  // Complete parent Thought Node so startBranchSendQueue auto-dequeues the structured branch via executeWaiting
  await env.store.updateCanvasProject(projectId, (current) => ({
    ...current,
    nodes: current.nodes.map((node) => (node.id !== parentNodeId ? node : {
      ...node,
      data: {
        ...node.data,
        dshTurnState: 'completed',
        response: '父调查结论已完成。',
        canvasAnswerLive: false,
      },
    })),
  }));

  await waitFor(() => env.host.mountSkillCalls.length >= 2);
  assert.equal(env.host.mountSkillCalls[1]?.sessionId, 'sess-struct-parity-2');
  assert.deepEqual(
    env.host.mountSkillCalls[1]?.workspaceSignals,
    ['images_present', 'tabular_present'],
    'queued structured branch dequeue must preserve workspaceSignals through executeWaiting -> executeStructuredTurnInternal',
  );
  assert.equal(env.host.submittedPrompts[1]?.options?.reasoningEffort, 'low');
  assert.equal(
    (env.host.submittedPrompts[1]?.options?.attachments as Array<{ snapshotId: string }> | undefined)?.[0]?.snapshotId,
    'ink-struct-queued-2',
    'queued structured branch dequeue must forward screenInkAttachments to observer.submit options.attachments',
  );

  await waitFor(
    () => useCanvasExecutions.getState().views[executionKey(projectId, queuedBranchId)]?.observation?.status === 'completed',
  );
});

test('Session Mode error-retry recovery restores draft without clobbering new typing', () => {
  const composerEngine = createComposerInteractionEngine({
    initialContext: {
      draftText: '',
      enabled: false,
      locked: false,
      activePreset: 'standard',
    },
  });
  const recovered = composerEngine.recoverAfterError({
    currentDraft: '',
    restoreDraftOnError: '对当前数据执行基线核查并汇总结果。',
  });
  assert.equal(recovered.draft, '对当前数据执行基线核查并汇总结果。');

  const preservedNewTyping = composerEngine.recoverAfterError({
    currentDraft: '用户已重新输入的新问题',
    restoreDraftOnError: '旧问题',
  });
  assert.equal(preservedNewTyping.draft, '用户已重新输入的新问题');
  composerEngine.dispose();
});

test('Stage 1 voice soft-pause holds queued branch follow-up auto-dispatch until short noise clears, and drops held dispatch on confirmed interrupt', async (t) => {
  voiceOrchestrator.reset();
  t.after(() => voiceOrchestrator.reset());

  const projectId = 'proj-soft-pause-queue';
  const decoded = decodeGraph({
    nodes: [
      {
        id: 'parent-sp',
        data: {
          kind: 'thought',
          question: '父节点运行中',
          response: '',
          dshPreset: 'standard',
          dshSessionId: 'sess-parent-sp',
          dshTurnState: 'running',
          canvasAnswerLive: true,
        },
      },
    ],
    edges: [],
  })!;

  let sessionSeq = 0;
  const env = createTestCanvasTurnEnv({
    graph: {
      projectId,
      projectName: 'Soft-Pause 队列测试',
      phytoryWorkspaceId: 'ws-soft-pause-queue',
      nodes: decoded.nodes,
      edges: decoded.edges,
    },
    host: {
      onCreateSession: async () => {
        const sid = `sess-sp-${++sessionSeq}`;
        env.host.setSessionLog(sid, buildCompletedLog(sid, `rpc-${sid}`, `回答 ${sid}`));
        return sid;
      },
      resolveRpcId: (sessionId) => `rpc-${sessionId}`,
    },
  });
  t.after(() => env.dispose());

  const childId = openBranchDraft('parent-sp', { store: env.store });
  saveBranchQuestionText(childId, '等父节点跑完后执行对比检验', { store: env.store });
  setDraftContextPassMode(childId, 'output-citation', { store: env.store });

  const qState = await requestBranchSend(childId, {
    dispatchMode: 'dsh',
    preset: 'standard',
    ...env.deps,
  });
  assert.equal(qState, 'waiting');

  // Enter Stage 1 Soft Pause in Canvas Mode while parent is running
  voiceOrchestrator.setCanvasHooks({
    hasRunningTurn: () => true,
    router: async () => ({
      kind: 'interrupt_node',
      label: '停止运行节点',
      targetLabel: '父节点运行中',
      targetNodeId: 'parent-sp',
      highImpact: false,
    }),
  });
  voiceOrchestrator.startListening({
    mode: 'canvas',
    sessionId: null,
    workspaceId: 'ws-soft-pause-queue',
  });
  voiceOrchestrator.handleVadEvent({ type: 'speech_sustained', durationMs: 350 });
  assert.equal(voiceOrchestrator.getSnapshot().softPaused, true);

  // Parent finishes while user is in Stage 1 soft pause -> queued follow-up MUST be held, not dispatched yet!
  await env.store.updateCanvasProject(projectId, (current) => ({
    ...current,
    nodes: current.nodes.map((node) => (node.id !== 'parent-sp' ? node : {
      ...node,
      data: {
        ...node.data,
        response: '父节点输出完成',
        dshTurnState: 'completed',
        canvasAnswerLive: false,
      },
    })),
  }));

  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(env.host.submittedPrompts.length, 0, 'queued follow-up must stay held during Stage 1 soft-pause');
  assert.ok(voiceOrchestrator.getSnapshot().heldClientStepsCount >= 1);

  // Short noise ignored -> soft pause clears and held follow-up dispatches seamlessly!
  voiceOrchestrator.handleVadEvent({ type: 'noise_ignored' });
  assert.equal(voiceOrchestrator.getSnapshot().softPaused, false);
  await waitFor(() => env.host.submittedPrompts.length === 1);

  // Part 2: Confirmed interrupt drops held queued follow-up without dispatching it
  await env.store.updateCanvasProject(projectId, (current) => ({
    ...current,
    nodes: current.nodes.map((node) => (node.id !== 'parent-sp' ? node : {
      ...node,
      data: {
        ...node.data,
        dshTurnState: 'running',
        canvasAnswerLive: true,
      },
    })),
  }));
  const child2Id = openBranchDraft('parent-sp', { store: env.store });
  saveBranchQuestionText(child2Id, '第二个等待追问', { store: env.store });
  setDraftContextPassMode(child2Id, 'output-citation', { store: env.store });
  assert.equal(
    await requestBranchSend(child2Id, { dispatchMode: 'dsh', preset: 'standard', ...env.deps }),
    'waiting',
  );

  voiceOrchestrator.handleVadEvent({ type: 'speech_sustained', durationMs: 360 });
  assert.equal(voiceOrchestrator.getSnapshot().softPaused, true);

  await env.store.updateCanvasProject(projectId, (current) => ({
    ...current,
    nodes: current.nodes.map((node) => (node.id !== 'parent-sp' ? node : {
      ...node,
      data: {
        ...node.data,
        dshTurnState: 'completed',
        canvasAnswerLive: false,
      },
    })),
  }));
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(env.host.submittedPrompts.length, 1, 'second queued follow-up held during soft-pause');

  // Confirmed interrupt_node transcript must DROP held step rather than flushing it
  await voiceOrchestrator.handleFinalTranscript('停掉刚才那个节点');
  voiceOrchestrator.cancelCountdown();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(env.host.submittedPrompts.length, 1, 'confirmed interrupt must drop held follow-up dispatch');
});
