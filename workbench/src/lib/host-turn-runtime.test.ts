import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import {
  LocalRedactionGateError,
  computeConfirmedRedactionTextHash,
  confirmPendingLocalRedactionPreview,
  openPendingLocalRedactionPreview,
} from './local-redaction-policy.ts';
import { clearDomainExtensions, registerDomainExtension } from './domain-extensions.ts';
import { getHostDriftState, resetHostDriftForTests } from './dsh-host-drift.ts';
import type { DynamicSkillMountRecord } from './domain-mode-mounting.ts';
import {
  answerRuntimeApproval,
  createIncrementalSessionPoller,
  createProductionHostTurnPort,
  createSkillCatalogCache,
  forkRuntimeSession,
  getAvailableHostModelCatalog,
  listAvailableHostPresets,
  loadHostSkillsCatalog,
  loadSessionLogWithMeta,
  parseSessionEventsFromLogText,
  renameRuntimeSession,
  runDynamicSkillMountForTurn,
  runSessionModeTurn,
  type AgentApproval,
  type SessionTurnController,
} from './host-turn-runtime.ts';
import { createInMemoryTurnExecutionPort } from './thought-turn-test-adapters.ts';

const originalFetch = globalThis.fetch;
const originalWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalWindowDesc) {
    Object.defineProperty(globalThis, 'window', originalWindowDesc);
  } else {
    Reflect.deleteProperty(globalThis, 'window');
  }
  resetHostDriftForTests();
});

test('runDynamicSkillMountForTurn skips builtin presets and greetings in 0ms with zero host calls', async () => {
  const host = createInMemoryTurnExecutionPort({
    onMountDynamicDomainSkills: async () => {
      throw new Error('must not call host mount');
    },
  });

  const builtinStages: string[] = [];
  for (const preset of ['standard', 'ptc', 'minimal', 'cordis']) {
    const out = await runDynamicSkillMountForTurn({
      agentPreset: preset,
      displayPrompt: '请执行多变量方差分析',
      quickTaskId: 'qt-ignored',
      host,
      onStateChange: (_state, meta) => { builtinStages.push(meta.stage); },
    });
    assert.equal(out.didCallHost, false);
    assert.equal(out.resolved.phase, 'idle');
    assert.equal(out.resolved.routeKind, 'none');
    assert.equal(out.resolved.decisionDurationMs, 0);
  }
  assert.equal(host.mountSkillCalls.length, 0);
  assert.deepEqual(builtinStages, []);

  const greetingStages: Array<{ stage: string; phase: string }> = [];
  const greeting = await runDynamicSkillMountForTurn({
    agentPreset: 'neutral-lab-mode',
    displayPrompt: '谢谢！',
    host,
    onStateChange: (state, meta) => { greetingStages.push({ stage: meta.stage, phase: state.phase }); },
  });
  assert.equal(greeting.didCallHost, false);
  assert.equal(greeting.resolved.phase, 'skipped');
  assert.equal(greeting.resolved.routeKind, 'local_skip');
  assert.deepEqual(greetingStages, [{ stage: 'immediate', phase: 'skipped' }]);
  assert.equal(host.mountSkillCalls.length, 0);
});

test('runDynamicSkillMountForTurn performs explicit-slash optimistic mount then reconciles host outcome', async () => {
  for (const hostPhase of ['mounted', 'skipped', 'none'] as const) {
    const host = createInMemoryTurnExecutionPort({
      onMountDynamicDomainSkills: async (req) => ({
        ok: true,
        phase: hostPhase,
        routeKind: 'explicit_slash',
        agentPreset: req.agentPreset,
        mountedSkills: hostPhase === 'mounted'
          ? [{ id: 'batch-qc-audit', subdomain: '质量核查', packId: 'neutral-pack', summary: '权威描述' }]
          : [],
        decisionDurationMs: 5,
        reasonCode: hostPhase === 'mounted' ? 'explicit_slash' : 'dataset_not_ready',
        driver: 'local',
      }),
    });

    const transitions: Array<{ stage: string; phase: string; skillCount: number }> = [];
    const out = await runDynamicSkillMountForTurn({
      agentPreset: 'neutral-lab-mode',
      displayPrompt: '/batch-qc-audit 检查样本',
      mountPrompt: '[ctx]\n/batch-qc-audit 检查样本',
      sessionId: 'sess-slash-1',
      workspaceId: 'ws-1',
      workspaceSignals: ['python'],
      knownSkills: [{ name: 'batch-qc-audit', description: '本地缓存描述', groupLabel: '质量核查', domainPackId: 'neutral-pack' }],
      host,
      onStateChange: (state, meta) => {
        transitions.push({ stage: meta.stage, phase: state.phase, skillCount: state.mountedSkills.length });
      },
    });

    assert.equal(out.didCallHost, true);
    assert.deepEqual(transitions, [
      { stage: 'immediate', phase: 'mounted', skillCount: 1 },
      { stage: 'resolved', phase: hostPhase, skillCount: hostPhase === 'mounted' ? 1 : 0 },
    ]);
    assert.equal(host.mountSkillCalls.length, 1);
    assert.equal(host.mountSkillCalls[0]?.sessionId, 'sess-slash-1');
    assert.equal(host.mountSkillCalls[0]?.turnKey, undefined);
    assert.equal(host.mountSkillCalls[0]?.prompt, '[ctx]\n/batch-qc-audit 检查样本');
    assert.deepEqual(host.mountSkillCalls[0]?.workspaceSignals, ['python']);
  }
});

test('runDynamicSkillMountForTurn handles quick-task narrow pool, fail-open offline/timeout, resume preservation, and mid-flight abort guard', async () => {
  // 1) Quick-task narrow pool
  {
    const host = createInMemoryTurnExecutionPort({
      onMountDynamicDomainSkills: async (req) => ({
        ok: true,
        phase: 'mounted',
        routeKind: 'quick_task_narrow',
        agentPreset: req.agentPreset,
        mountedSkills: [{ id: 'batch-qc-audit', subdomain: '质量核查', packId: 'neutral-pack', summary: '质控' }],
        deliverables: ['质量摘要表'],
        stopConditions: ['核查完成即停'],
        decisionDurationMs: 28,
        reasonCode: 'ok',
        driver: 'decisions',
        quickTaskId: req.quickTaskId ?? undefined,
      }),
    });
    const stages: string[] = [];
    const out = await runDynamicSkillMountForTurn({
      agentPreset: 'neutral-lab-mode',
      displayPrompt: '执行批次基线质控',
      quickTaskId: 'qt-qc-baseline',
      sessionId: 'sess-qt-1',
      workspaceId: 'ws-qt',
      workspaceSignals: ['git'],
      host,
      onStateChange: (state, meta) => { stages.push(`${meta.stage}:${state.phase}:${state.routeKind}`); },
    });
    assert.deepEqual(stages, [
      'deciding:deciding:quick_task_narrow',
      'resolved:mounted:quick_task_narrow',
    ]);
    assert.equal(host.mountSkillCalls[0]?.quickTaskId, 'qt-qc-baseline');
    assert.deepEqual(out.resolved.deliverables, ['质量摘要表']);
  }

  // 2) Fail-open on host error / timeout + preserveOnFailOpen for Canvas resumeSessionId
  {
    const priorRecord: DynamicSkillMountRecord = {
      phase: 'mounted',
      routeKind: 'two_stage',
      mountedSkills: [{ id: 'prior-skill', subdomain: '统计', packId: 'neutral-pack', summary: '既有技能' }],
      decisionDurationMs: 19,
      reasonCode: 'ok',
    };
    const timeoutErr = new Error('timed out');
    timeoutErr.name = 'TimeoutError';
    const host = createInMemoryTurnExecutionPort({
      onMountDynamicDomainSkills: async () => { throw timeoutErr; },
    });

    const plainFailOpen = await runDynamicSkillMountForTurn({
      agentPreset: 'neutral-lab-mode',
      displayPrompt: '分析队列偏移',
      host,
    });
    assert.equal(plainFailOpen.resolved.phase, 'fail_open');
    assert.equal(plainFailOpen.resolved.reasonCode, 'timeout');
    assert.deepEqual(plainFailOpen.resolved.mountedSkills, []);

    const preserved = await runDynamicSkillMountForTurn({
      agentPreset: 'neutral-lab-mode',
      displayPrompt: '继续分析队列偏移',
      preserveOnFailOpen: priorRecord,
      host,
    });
    assert.equal(preserved.resolved.phase, 'mounted');
    assert.deepEqual(preserved.record, priorRecord);
  }

  // 3) Mid-flight unwritable/abort guard blocks resolved commit
  {
    let writable = true;
    const host = createInMemoryTurnExecutionPort({
      onMountDynamicDomainSkills: async (req) => {
        writable = false;
        return {
          ok: true,
          phase: 'mounted',
          routeKind: 'two_stage',
          agentPreset: req.agentPreset,
          mountedSkills: [{ id: 'late-skill', subdomain: 'QC', packId: 'neutral-pack', summary: 'late' }],
          decisionDurationMs: 10,
          reasonCode: 'ok',
          driver: 'decisions',
        };
      },
    });
    const emittedStages: string[] = [];
    await assert.rejects(
      () => runDynamicSkillMountForTurn({
        agentPreset: 'neutral-lab-mode',
        displayPrompt: '检查异常样本',
        host,
        checkAbort: () => {
          if (!writable) throw new Error('target unwritable');
        },
        onStateChange: (_state, meta) => { emittedStages.push(meta.stage); },
      }),
      /target unwritable/,
    );
    assert.deepEqual(emittedStages, ['deciding']);
  }
});

test('runSessionModeTurn drives native observer transport with incremental readSessionEventsSince polling, reasoningEffort, and observer approvals', async () => {
  let controllerRef: SessionTurnController | null = null;
  const host = createInMemoryTurnExecutionPort({
    available: true,
    onCreateSession: async () => 'sess-obs-1',
    onMountDynamicDomainSkills: async (req) => ({
      ok: true,
      phase: 'mounted',
      routeKind: 'two_stage',
      agentPreset: req.agentPreset,
      mountedSkills: [{ id: 'cohort-audit', subdomain: '队列', packId: 'neutral-pack', summary: '队列质控' }],
      decisionDurationMs: 14,
      reasonCode: 'ok',
      driver: 'decisions',
    }),
    onSubmitPrompt: async ({ sessionId, requestId }) => {
      host.setSessionEvents(
        sessionId,
        [
          { type: 'turn/start', seq: 1, data: { turn: 1 } },
          { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: requestId }, content: '检查异常值' } },
        ],
        { type: 'session', id: sessionId, cwd: '/repo', agentPreset: 'neutral-lab-mode' },
      );

      setTimeout(() => {
        host.emitSnapshot(sessionId, {
          openState: 'open',
          running: true,
          removed: false,
          error: null,
          liveAnswers: [{ sessionId, turn: 1, step: 1, attemptId: 'a1', text: '正在检查' }],
          interaction: {
            key: 'appr-live-1',
            kind: 'approval',
            sessionId,
            toolName: 'bash',
            callId: 'call-1',
            reason: 'Run readonly query',
            answerable: true,
          },
        });
      }, 5);

      setTimeout(() => {
        host.appendSessionEvents(sessionId, [
          { type: 'assistant/message', seq: 3, data: { message: { id: 'm1', content: [{ type: 'text', text: '检查完成，共 2 条异常。' }] } } },
          { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
        ]);
        host.emitSnapshot(sessionId, {
          openState: 'open',
          running: false,
          removed: false,
          error: null,
          liveAnswers: [{ sessionId, turn: 1, step: 1, attemptId: 'a1', text: '检查完成，共 2 条异常。' }],
          interaction: null,
        });
      }, 35);

      return { accepted: true };
    },
  });

  const streamChunks: string[] = [];
  const snapshots: Array<{ turnCount: number; nextSeq: number }> = [];
  let approvalAnswered = false;
  let currentApprovals: AgentApproval[] = [];

  const result = await runSessionModeTurn({
    sessionId: null,
    turnsCount: 0,
    displayPrompt: '检查异常值',
    outgoingPrompt: '检查异常值',
    agentPreset: 'neutral-lab-mode',
    model: 'harness/agent/deepseek/deepseek-reasoner',
    reasoningEffort: 'high',
    workspaceId: 'ws-obs',
    cwd: '/repo',
    pollDelayMs: () => 12,
    host,
    onControllerReady: (ctrl) => { controllerRef = ctrl; },
    onStreamText: (text) => { streamChunks.push(text); },
    onApprovalsChange: (updater) => {
      currentApprovals = updater(currentApprovals);
      if (currentApprovals.length > 0 && !approvalAnswered && controllerRef) {
        approvalAnswered = true;
        void controllerRef.answerApproval(currentApprovals[0], 'allowed-once');
      }
    },
    onSessionSnapshot: (snap) => {
      snapshots.push({ turnCount: snap.parsedSession.turns.length, nextSeq: snap.nextSeq });
    },
  });

  assert.equal(result.transport, 'observer');
  assert.equal(result.cancelled, false);
  assert.equal(result.sessionId, 'sess-obs-1');
  assert.equal(result.resolvedMount.phase, 'mounted');
  assert.equal(host.submittedPrompts.length, 1);
  assert.equal(host.submittedPrompts[0]?.options?.model, 'deepseek::deepseek-reasoner');
  assert.equal(host.submittedPrompts[0]?.options?.reasoningEffort, 'high');
  assert.equal(host.submittedPrompts[0]?.options?.agentPreset, 'neutral-lab-mode');
  assert.ok(streamChunks.includes('正在检查'));
  assert.ok(host.eventsSinceCalls.length >= 1, 'must poll incrementally via readSessionEventsSince');
  assert.equal(host.logReads.length, 0, 'must NOT fall back to full-JSONL readSessionLog when incremental completes the turn');
  assert.ok(snapshots.some((s) => s.turnCount === 1 && s.nextSeq === 4));
  assert.equal(host.approvalCalls.length, 1);
  assert.equal(host.approvalCalls[0]?.via, 'observer');
  assert.equal(host.approvalCalls[0]?.outcome, 'allowed-once');
});

test('runSessionModeTurn supports mid-flight cancellation during dynamic mount and active observer streaming', async () => {
  // 1) Cancel while async dynamic skill mount is in flight
  {
    let ctrl: SessionTurnController | null = null;
    const host = createInMemoryTurnExecutionPort({
      available: true,
      onCreateSession: async () => 'sess-cancel-mount',
      onMountDynamicDomainSkills: async (req) => {
        await ctrl?.cancel();
        return {
          ok: true,
          phase: 'mounted',
          routeKind: 'two_stage',
          agentPreset: req.agentPreset,
          mountedSkills: [],
          decisionDurationMs: 5,
          reasonCode: 'ok',
          driver: 'decisions',
        };
      },
    });
    const res = await runSessionModeTurn({
      sessionId: null,
      turnsCount: 0,
      displayPrompt: '长时间任务',
      outgoingPrompt: '长时间任务',
      agentPreset: 'neutral-lab-mode',
      model: 'harness/agent',
      host,
      onControllerReady: (c) => { ctrl = c; },
    });
    assert.equal(res.cancelled, true);
    assert.equal(host.submittedPrompts.length, 0, 'cancelled turn must not submit prompt');
  }

  // 2) Cancel while observer is running
  {
    let ctrl: SessionTurnController | null = null;
    const host = createInMemoryTurnExecutionPort({
      available: true,
      onCreateSession: async () => 'sess-cancel-stream',
      onSubmitPrompt: async ({ sessionId }) => {
        setTimeout(() => {
          host.emitSnapshot(sessionId, {
            openState: 'open',
            running: true,
            removed: false,
            error: null,
            interaction: null,
          });
          void ctrl?.cancel();
        }, 10);
        return { accepted: true };
      },
    });
    const res = await runSessionModeTurn({
      sessionId: null,
      turnsCount: 0,
      displayPrompt: '运行中取消',
      outgoingPrompt: '运行中取消',
      agentPreset: 'standard',
      model: 'harness/agent',
      pollDelayMs: () => 50,
      host,
      onControllerReady: (c) => { ctrl = c; },
    });
    assert.equal(res.cancelled, true);
    assert.deepEqual(host.cancelCalls, ['sess-cancel-stream']);
  }
});

test('runSessionModeTurn /stream fallback forwards ADR-0010 reasoningEffort, canonical model ID, agentPreset, and handles HTTP approvals', async () => {
  const completedLog = [
    { type: 'session', id: 'sess-stream-fb', cwd: '/repo', agentPreset: 'neutral-lab-mode' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'u-fb', source: { kind: 'user', rpcId: 'rpc-fb' }, content: '执行回归检验' } },
    { type: 'assistant/message', seq: 3, data: { message: { id: 'a-fb', content: [{ type: 'text', text: '回归检验已完成。' }] } } },
    { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map((line) => JSON.stringify(line)).join('\n');

  let ctrl: SessionTurnController | null = null;
  const host = createInMemoryTurnExecutionPort({
    available: false,
    sessionLogs: { 'sess-stream-fb': completedLog },
    onStreamTurnFallback: async (req) => {
      req.handlers?.onSession?.('sess-stream-fb', false);
      req.handlers?.onTool?.({ name: 'bash', query: 'python3 check.py' });
      req.handlers?.onApproval?.({
        id: 'appr-http-1',
        kind: 'confirm',
        toolName: 'bash',
        callId: 'c-http',
        reason: 'Run script',
        name: 'bash',
        query: 'python3 check.py',
        arguments: null,
      });
      req.handlers?.onText?.('回归检验已完成。', '回归检验已完成。');
      return { text: '回归检验已完成。', sessionId: 'sess-stream-fb', turn: null };
    },
  });

  const toolHints: Array<string | null> = [];
  let approvals: AgentApproval[] = [];
  const res = await runSessionModeTurn({
    sessionId: null,
    turnsCount: 0,
    displayPrompt: '执行回归检验',
    outgoingPrompt: '执行回归检验',
    agentPreset: 'neutral-lab-mode',
    model: 'deepseek::deepseek-reasoner',
    reasoningEffort: 'xhigh',
    cwd: '/repo',
    host,
    onControllerReady: (c) => { ctrl = c; },
    onToolHint: (hint) => { toolHints.push(hint); },
    onApprovalsChange: (updater) => { approvals = updater(approvals); },
  });

  assert.equal(res.transport, 'stream');
  assert.equal(res.sessionId, 'sess-stream-fb');
  assert.equal(host.streamFallbackCalls.length, 1);
  assert.equal(host.streamFallbackCalls[0]?.model, 'harness/agent/deepseek/deepseek-reasoner');
  assert.equal(host.streamFallbackCalls[0]?.agentPreset, 'neutral-lab-mode');
  assert.equal(host.streamFallbackCalls[0]?.reasoningEffort, 'xhigh');
  assert.deepEqual(toolHints, ['bash: python3 check.py']);
  assert.equal(approvals.length, 1);
  assert.equal(host.logReads.length, 1, 'stream fallback should read completed session log exactly once');

  await ctrl!.answerApproval(approvals[0], 'allowed-once');
  assert.equal(host.approvalCalls.length, 1);
  assert.equal(host.approvalCalls[0]?.via, 'fallback');
  assert.equal(host.approvalCalls[0]?.id, 'appr-http-1');
  assert.equal(host.approvalCalls[0]?.outcome, 'allowed-once');
});

test('production host adapter streamTurnFallback sends reasoningEffort & agentPreset in /stream payload and parses SSE frames', async () => {
  let capturedBody: Record<string, unknown> | null = null;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"harnessSession":"sess-http-1","continued":false}\n\n'));
        controller.enqueue(encoder.encode('data: {"text":"hello "}\n\n'));
        controller.enqueue(encoder.encode('data: {"text":"world"}\n\n'));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;

  const prodPort = createProductionHostTurnPort();
  const result = await prodPort.streamTurnFallback!({
    question: 'Check effort forwarding',
    sessionId: null,
    cwd: '/repo',
    model: 'deepseek::deepseek-reasoner',
    agentPreset: 'neutral-lab-mode',
    reasoningEffort: 'high',
  });

  assert.equal(result.sessionId, 'sess-http-1');
  assert.equal(result.text, 'hello world');
  assert.ok(capturedBody);
  const body = capturedBody as Record<string, unknown>;
  const harness = body.harness as Record<string, unknown>;
  assert.equal(body.model, 'harness/agent/deepseek/deepseek-reasoner');
  assert.equal(body.agentPreset, 'neutral-lab-mode');
  assert.equal(body.reasoningEffort, 'high');
  assert.equal(harness.agentPreset, 'neutral-lab-mode');
  assert.equal(harness.reasoningEffort, 'high');
});

test('createIncrementalSessionPoller advances cursor incrementally and falls back cleanly to full log read on 404', async () => {
  const host = createInMemoryTurnExecutionPort({
    sessionEvents: {
      'sess-inc': [
        { type: 'turn/start', seq: 1, data: { turn: 1 } },
        { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: 'rpc-1' }, content: 'Q1' } },
      ],
    },
    sessionHeaders: {
      'sess-inc': { type: 'session', id: 'sess-inc', cwd: '/repo' },
    },
  });

  const poller = createIncrementalSessionPoller({ sessionId: 'sess-inc', host });
  const first = await poller.pollOnce();
  assert.equal(first.usedIncremental, true);
  assert.equal(first.nextSeq, 2);
  assert.equal(first.parsedSession.turns.length, 1);

  host.appendSessionEvents('sess-inc', [
    { type: 'assistant/message', seq: 3, data: { message: { id: 'a1', content: [{ type: 'text', text: 'A1' }] } } },
    { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
  ]);
  const second = await poller.pollOnce();
  assert.equal(second.usedIncremental, true);
  assert.equal(second.nextSeq, 4);
  assert.equal(second.deltaEvents.length, 2);
  assert.equal(second.parsedSession.turns[0]?.response, 'A1');
  assert.deepEqual(host.eventsSinceCalls, [
    { sessionId: 'sess-inc', sinceSeq: 0 },
    { sessionId: 'sess-inc', sinceSeq: 2 },
  ]);

  // Fallback path when incremental endpoint returns 404
  const fullOnlyHost = createInMemoryTurnExecutionPort({
    sessionLogs: {
      'sess-disk': [
        { type: 'session', id: 'sess-disk', cwd: '/repo' },
        { type: 'turn/start', seq: 1, data: { turn: 1 } },
        { type: 'user/message', seq: 2, data: { id: 'u2', source: { kind: 'user', rpcId: 'rpc-2' }, content: 'Q2' } },
        { type: 'assistant/message', seq: 3, data: { message: { id: 'a2', content: [{ type: 'text', text: 'A2' }] } } },
        { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
      ].map((line) => JSON.stringify(line)).join('\n'),
    },
  });
  const fallbackPoller = createIncrementalSessionPoller({ sessionId: 'sess-disk', host: fullOnlyHost });
  const fb = await fallbackPoller.pollOnce();
  assert.equal(fb.usedIncremental, false);
  assert.equal(fb.parsedSession.turns[0]?.response, 'A2');
  assert.equal(fullOnlyHost.logReads.length, 1);
});

test('createSkillCatalogCache enforces 30s TTL, forceRefresh, stale-on-unavailable, and production route-drift reporting', async () => {
  let clock = 10_000;
  let fetchCount = 0;
  let nextUnavailable = false;
  const host = createInMemoryTurnExecutionPort({
    skills: () => {
      fetchCount += 1;
      if (nextUnavailable) {
        return { skills: [], workspaceSignals: [], status: 'unavailable' };
      }
      return {
        skills: [{ name: `skill-${fetchCount}`, description: 'desc' }],
        workspaceSignals: ['python'],
        status: 'ok',
        cacheable: true,
      };
    },
  });

  const cache = createSkillCatalogCache({ ttlMs: 30_000, now: () => clock });
  const r1 = await loadHostSkillsCatalog({ sessionId: 's1', workspaceId: 'w1', agentPreset: 'standard' }, { host, cache });
  assert.equal(r1.status, 'ok');
  assert.equal(r1.skills[0]?.name, 'skill-1');
  assert.equal(fetchCount, 1);

  // Within TTL -> cache hit
  clock += 15_000;
  const r2 = await loadHostSkillsCatalog({ sessionId: 's1', workspaceId: 'w1', agentPreset: 'standard' }, { host, cache });
  assert.equal(r2.skills[0]?.name, 'skill-1');
  assert.equal(fetchCount, 1);

  // forceRefresh bypasses TTL
  const r3 = await loadHostSkillsCatalog(
    { sessionId: 's1', workspaceId: 'w1', agentPreset: 'standard', forceRefresh: true },
    { host, cache },
  );
  assert.equal(r3.skills[0]?.name, 'skill-2');
  assert.equal(fetchCount, 2);

  // After TTL expires, transient unavailable preserves stale cached skills
  clock += 31_000;
  nextUnavailable = true;
  const r4 = await loadHostSkillsCatalog({ sessionId: 's1', workspaceId: 'w1', agentPreset: 'standard' }, { host, cache });
  assert.equal(r4.status, 'ok');
  assert.equal(r4.skills[0]?.name, 'skill-2');

  // Production route-drift reporting on HTTP 404 + legacy string bridge fallback + clear on HTTP 200
  const bridgeCalls: unknown[] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        researchMaterials: {
          listWorkspaces: () => [{ workspaceId: 'ws-drift', title: 'WS', path: '/tmp/ws', sessionIds: ['sess-fb-1'] }],
        },
        canvasExecution: {
          listSkills: async (arg: unknown) => {
            bridgeCalls.push(arg);
            return [{ name: 'legacy-skill', description: 'from bridge' }];
          },
        },
      },
    },
  });

  globalThis.fetch = (async () => new Response('not found', { status: 404 })) as typeof fetch;
  const prodPort = createProductionHostTurnPort();
  const drifted = await prodPort.listSkills!({ workspaceId: 'ws-drift' });
  assert.equal(drifted.status, 'ok');
  assert.equal(drifted.skills[0]?.name, 'legacy-skill');
  assert.deepEqual(bridgeCalls, ['sess-fb-1']);
  assert.equal(getHostDriftState().drifted, true);
  assert.deepEqual(getHostDriftState().missingRoutes, ['/thoughtdag/api/skills']);

  // HTTP 200 clears drift
  globalThis.fetch = (async () => Response.json({
    skills: [{ name: 'fresh-skill', description: 'from route' }],
    workspaceSignals: ['git'],
  })) as typeof fetch;
  const recovered = await prodPort.listSkills!({ workspaceId: 'ws-drift', agentPreset: 'neutral-mode' });
  assert.equal(recovered.status, 'ok');
  assert.equal(recovered.skills[0]?.name, 'fresh-skill');
  assert.deepEqual(recovered.workspaceSignals, ['git']);
  assert.equal(getHostDriftState().drifted, false);
});

test('runtime helpers coordinate fork fallback, session rename, log-with-meta, approvals, and preset/model catalogs', async () => {
  const host = createInMemoryTurnExecutionPort({
    supportsFork: false,
    presets: [
      { id: 'neutral-lab-mode', name: '中性模式' },
      { id: 'standard', name: '标准模式', isDefault: true },
    ],
    modelCatalog: {
      models: [{ id: 'deepseek::deepseek-reasoner', name: 'DeepSeek Reasoner', provider: 'deepseek' }],
      defaultSelection: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' },
    },
    sessionLogs: { 's-meta': JSON.stringify({ type: 'session', id: 's-meta', cwd: '/ws' }) },
    sessionMeta: {
      's-meta': { id: 's-meta', title: 'My Session', cwd: '/ws', createdAt: 1, mtime: null, seq: 1, live: true },
    },
  });

  const forked = await forkRuntimeSession('s-meta', undefined, host);
  assert.equal(forked, 'mem-http-fork-1');
  assert.equal(host.forkFallbackCalls.length, 1);

  await renameRuntimeSession('s-meta', 'Renamed', host);
  assert.deepEqual(host.renameCalls, [{ sessionId: 's-meta', title: 'Renamed' }]);

  const loaded = await loadSessionLogWithMeta('s-meta', host);
  assert.equal(loaded.session?.title, 'My Session');
  const parsed = parseSessionEventsFromLogText(loaded.logText, 's-meta');
  assert.equal(parsed.events.length, 1);
  assert.equal(parsed.parsed.cwd, '/ws');

  await answerRuntimeApproval(
    {
      approval: {
        id: 'appr-form-1',
        kind: 'form',
        toolName: 'ask_user_question',
        callId: null,
        reason: null,
        name: 'ask_user_question',
        query: 'Pick',
        arguments: null,
      },
      answers: [{ id: 'q1', selected: ['A'] }],
    },
    host,
  );
  assert.equal(host.approvalCalls.length, 1);
  assert.equal(host.approvalCalls[0]?.via, 'fallback');
  assert.deepEqual(host.approvalCalls[0]?.answers, [{ id: 'q1', selected: ['A'] }]);

  const presets = await listAvailableHostPresets('zh', host);
  assert.equal(presets[0]?.id, 'standard');
  assert.equal(presets[1]?.id, 'neutral-lab-mode');

  const catalog = await getAvailableHostModelCatalog(host);
  assert.equal(catalog.models[0]?.id, 'harness/agent');
  assert.equal(catalog.models[1]?.id, 'deepseek::deepseek-reasoner');
  assert.equal(catalog.defaultSelection?.reasoningEffort, 'high');
});

test('ADR-0022 Session Mode: runSessionModeTurn fails closed without confirmation (manual or quickTask redactionGate) and dispatches strictly redacted payload after confirmation', async () => {
  clearDomainExtensions();
  registerDomainExtension({
    id: 'neutral-redact-pack',
    name: '中性脱敏测试包',
    domainMode: {
      presetId: 'neutral-redact-mode',
      name: '中性脱敏模式',
      description: '用于验证本地前置脱敏门禁',
      basePreset: 'standard',
      skillMounting: 'dynamic',
    },
    quickTasks: [
      {
        id: 'qt-redacted-brief',
        group: 'diagnostics',
        groupLabel: '诊断核查',
        title: '脱敏摘要核查',
        displayPrompt: '请基于脱敏文本整理核查摘要',
        inputMode: 'data',
        redactionGate: true,
      },
    ],
  });

  try {
    // 1) Programmatic bypass with explicit redactionGateRequired=true and unconfirmed fails closed with 0 host/mount calls
    const blockedHost = createInMemoryTurnExecutionPort({
      available: true,
      onCreateSession: async () => 'sess-must-not-create',
      onMountDynamicDomainSkills: async () => {
        throw new Error('must not mount skills before confirmation');
      },
      onSubmitPrompt: async () => {
        throw new Error('must not submit prompt before confirmation');
      },
    });
    await assert.rejects(
      () => runSessionModeTurn({
        sessionId: null,
        turnsCount: 0,
        displayPrompt: '姓名：张明 手机号：13812345678 @scans/raw.png',
        outgoingPrompt: '姓名：张明 手机号：13812345678 @scans/raw.png',
        agentPreset: 'neutral-redact-mode',
        model: 'harness/agent',
        redactionGateRequired: true,
        redactionConfirmed: false,
        host: blockedHost,
      }),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );
    assert.equal(blockedHost.createCalls.length, 0);
    assert.equal(blockedHost.mountSkillCalls.length, 0);
    assert.equal(blockedHost.submittedPrompts.length, 0);

    // 2) Programmatic bypass via redactionGate:true quickTaskId (even without redactionGateRequired flag) fails closed
    await assert.rejects(
      () => runSessionModeTurn({
        sessionId: null,
        turnsCount: 0,
        displayPrompt: '姓名：李华 证件号：ID88442211',
        outgoingPrompt: '姓名：李华 证件号：ID88442211',
        agentPreset: 'neutral-redact-mode',
        quickTaskId: 'qt-redacted-brief',
        model: 'harness/agent',
        host: blockedHost,
      }),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );
    assert.equal(blockedHost.createCalls.length, 0);
    assert.equal(blockedHost.mountSkillCalls.length, 0);
    assert.equal(blockedHost.submittedPrompts.length, 0);

    // 3) Stream fallback path also fails closed before confirmation
    const streamBlockedHost = createInMemoryTurnExecutionPort({
      available: false,
      onStreamTurnFallback: async () => {
        throw new Error('must not stream before confirmation');
      },
    });
    await assert.rejects(
      () => runSessionModeTurn({
        sessionId: null,
        turnsCount: 0,
        displayPrompt: '姓名：张明',
        outgoingPrompt: '姓名：张明',
        agentPreset: 'standard',
        model: 'harness/agent',
        redactionGateRequired: true,
        host: streamBlockedHost,
      }),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );
    assert.equal(streamBlockedHost.streamFallbackCalls.length, 0);
    assert.equal(streamBlockedHost.mountSkillCalls.length, 0);

    // 3b) Explicit non-empty attachments fail closed even when confirmed
    await assert.rejects(
      () => runSessionModeTurn({
        sessionId: null,
        turnsCount: 0,
        displayPrompt: '脱敏摘要',
        outgoingPrompt: '脱敏摘要',
        agentPreset: 'neutral-redact-mode',
        quickTaskId: 'qt-redacted-brief',
        model: 'harness/agent',
        redactionGateRequired: true,
        redactionConfirmed: true,
        attachments: [{ path: 'scans/raw.png', kind: 'image' }],
        host: blockedHost,
      }),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_ATTACHMENTS_FORBIDDEN',
    );
    assert.equal(blockedHost.createCalls.length, 0);
    assert.equal(blockedHost.mountSkillCalls.length, 0);
    assert.equal(blockedHost.submittedPrompts.length, 0);

    // 3c) TOCTOU confirmedTextHash mismatch fails closed before any host/mount call
    await assert.rejects(
      () => runSessionModeTurn({
        sessionId: null,
        turnsCount: 0,
        displayPrompt: '篡改后文本：姓名：李华',
        outgoingPrompt: '篡改后文本：姓名：李华',
        agentPreset: 'neutral-redact-mode',
        quickTaskId: 'qt-redacted-brief',
        model: 'harness/agent',
        redactionGate: {
          required: true,
          confirmed: true,
          confirmedTextHash: computeConfirmedRedactionTextHash('原始确认文本'),
        },
        host: blockedHost,
      }),
      (err: unknown) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
    );
    assert.equal(blockedHost.createCalls.length, 0);
    assert.equal(blockedHost.mountSkillCalls.length, 0);
    assert.equal(blockedHost.submittedPrompts.length, 0);

    // 4) After confirmation, BOTH dynamic skill mounting AND observer.submit receive strictly redacted text and attachments=[]
    const rawText = '机构：北辰中心\n姓名：张明，手机号：13812345678，请查看 @scans/raw-01.png 与表格 @data/metrics.csv';
    const pendingPreview = openPendingLocalRedactionPreview({
      sourceText: rawText,
      triggeredByQuickTask: true,
      quickTaskTitle: '脱敏摘要核查',
      meta: null,
    });
    const confirmed = confirmPendingLocalRedactionPreview(pendingPreview);
    const evaluated = pendingPreview.evaluation;
    const confirmedHost = createInMemoryTurnExecutionPort({
      available: true,
      onCreateSession: async () => 'sess-redacted-ok',
      onMountDynamicDomainSkills: async (req) => ({
        ok: true,
        phase: 'mounted',
        routeKind: 'quick_task_narrow',
        agentPreset: req.agentPreset,
        mountedSkills: [{ id: 'neutral-brief', subdomain: '核查', packId: 'neutral-redact-pack', summary: '摘要' }],
        decisionDurationMs: 6,
        reasonCode: 'ok',
        driver: 'local',
        quickTaskId: req.quickTaskId ?? undefined,
      }),
      onSubmitPrompt: async ({ sessionId }) => {
        confirmedHost.setSessionEvents(
          sessionId,
          [
            { type: 'turn/start', seq: 1, data: { turn: 1 } },
            { type: 'user/message', seq: 2, data: { id: 'u-red', content: evaluated.redactedText } },
            { type: 'assistant/message', seq: 3, data: { message: { id: 'a-red', content: [{ type: 'text', text: '已收到脱敏摘要。' }] } } },
            { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
          ],
          { type: 'session', id: sessionId, cwd: '/ws', agentPreset: 'neutral-redact-mode' },
        );
        setTimeout(() => {
          confirmedHost.emitSnapshot(sessionId, {
            openState: 'open',
            running: true,
            removed: false,
            error: null,
            interaction: null,
          });
          confirmedHost.emitSnapshot(sessionId, {
            openState: 'open',
            running: false,
            removed: false,
            error: null,
            interaction: null,
          });
        }, 5);
        return { accepted: true };
      },
    });

    const res = await runSessionModeTurn({
      sessionId: null,
      turnsCount: 0,
      displayPrompt: confirmed.redactedDisplayText,
      outgoingPrompt: confirmed.redactedText,
      agentPreset: 'neutral-redact-mode',
      quickTaskId: 'qt-redacted-brief',
      model: 'harness/agent',
      redactionGate: confirmed.gate,
      attachments: [],
      pollDelayMs: () => 10,
      host: confirmedHost,
    });
    assert.equal(res.cancelled, false);
    assert.equal(confirmedHost.mountSkillCalls.length, 1);
    assert.equal(confirmedHost.submittedPrompts.length, 1);
    const mountPrompt = confirmedHost.mountSkillCalls[0]!.prompt;
    const submittedPrompt = confirmedHost.submittedPrompts[0]!.prompt;
    for (const payload of [mountPrompt, submittedPrompt]) {
      assert.doesNotMatch(payload, /张明|13812345678|北辰中心|@scans\/raw-01\.png/);
      assert.match(payload, /\[LOCAL_MEDIA_OMITTED:png\]/);
      assert.match(payload, /@data\/metrics\.csv/);
    }
    assert.deepEqual(confirmedHost.submittedPrompts[0]?.attachments, []);

    // 5) Stream fallback with confirmed gate also idempotently scrubs unredacted programmatic input before /stream & skill mount
    const streamScrubHost = createInMemoryTurnExecutionPort({
      available: false,
      onMountDynamicDomainSkills: async (req) => ({
        ok: true,
        phase: 'mounted',
        routeKind: 'quick_task_narrow',
        agentPreset: req.agentPreset,
        mountedSkills: [],
        decisionDurationMs: 2,
        reasonCode: 'ok',
        driver: 'local',
      }),
      onStreamTurnFallback: async () => ({
        text: 'ok',
        sessionId: 'sess-stream-redacted',
        turn: null,
      }),
    });
    await runSessionModeTurn({
      sessionId: null,
      turnsCount: 0,
      displayPrompt: rawText,
      outgoingPrompt: rawText,
      agentPreset: 'neutral-redact-mode',
      quickTaskId: 'qt-redacted-brief',
      model: 'harness/agent',
      redactionGateRequired: true,
      redactionConfirmed: true,
      attachments: [],
      host: streamScrubHost,
    });
    assert.equal(streamScrubHost.mountSkillCalls.length, 1);
    assert.equal(streamScrubHost.streamFallbackCalls.length, 1);
    for (const payload of [
      streamScrubHost.mountSkillCalls[0]!.prompt,
      streamScrubHost.streamFallbackCalls[0]!.question,
    ]) {
      assert.doesNotMatch(payload, /张明|13812345678|北辰中心|@scans\/raw-01\.png/);
      assert.match(payload, /\[LOCAL_MEDIA_OMITTED:png\]/);
    }
  } finally {
    clearDomainExtensions();
  }
});
