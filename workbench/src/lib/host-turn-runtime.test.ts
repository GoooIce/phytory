import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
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

test('runDynamicSkillMountForTurn skips greetings and methodology workflow slash commands in 0ms with zero host calls', async () => {
  const host = createInMemoryTurnExecutionPort({
    onMountDynamicDomainSkills: async () => {
      throw new Error('must not call host mount');
    },
  });

  for (const preset of ['standard', 'ptc', 'minimal', 'cordis']) {
    const greetingStages: Array<{ stage: string; phase: string }> = [];
    const greeting = await runDynamicSkillMountForTurn({
      agentPreset: preset,
      displayPrompt: '谢谢！',
      host,
      onStateChange: (state, meta) => { greetingStages.push({ stage: meta.stage, phase: state.phase }); },
    });
    assert.equal(greeting.didCallHost, false);
    assert.equal(greeting.resolved.phase, 'skipped');
    assert.equal(greeting.resolved.routeKind, 'local_skip');
    assert.equal(greeting.resolved.decisionDurationMs, 0);
    assert.deepEqual(greetingStages, [{ stage: 'immediate', phase: 'skipped' }]);
  }

  const methodologyStages: Array<{ stage: string; phase: string; reasonCode: string | null }> = [];
  const methodology = await runDynamicSkillMountForTurn({
    agentPreset: 'standard',
    displayPrompt: '/triage 梳理当前问题',
    knownSkills: [{ name: 'triage', description: 'Issue triage workflow', role: 'methodology' }],
    host,
    onStateChange: (state, meta) => {
      methodologyStages.push({ stage: meta.stage, phase: state.phase, reasonCode: state.reasonCode });
    },
  });
  assert.equal(methodology.didCallHost, false);
  assert.equal(methodology.resolved.phase, 'skipped');
  assert.equal(methodology.resolved.routeKind, 'explicit_slash');
  assert.equal(methodology.resolved.reasonCode, 'explicit_slash_passthrough');
  assert.deepEqual(methodologyStages, [
    { stage: 'immediate', phase: 'skipped', reasonCode: 'explicit_slash_passthrough' },
  ]);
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
          ? [{ id: 'batch-qc-audit', subdomain: '质量核查', source: 'workspace', summary: '权威描述' }]
          : [],
        decisionDurationMs: 5,
        reasonCode: hostPhase === 'mounted' ? 'explicit_slash' : 'unknown_skill',
        driver: 'local',
      }),
    });

    const transitions: Array<{ stage: string; phase: string; skillCount: number }> = [];
    const out = await runDynamicSkillMountForTurn({
      agentPreset: 'standard',
      displayPrompt: '/batch-qc-audit 检查样本',
      mountPrompt: '[ctx]\n/batch-qc-audit 检查样本',
      sessionId: 'sess-slash-1',
      workspaceId: 'ws-1',
      workspaceSignals: ['python'],
      knownSkills: [{ name: 'batch-qc-audit', description: '本地缓存描述', groupLabel: '质量核查', source: 'workspace' }],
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

test('runDynamicSkillMountForTurn handles free-form two-stage mounting under built-in presets, fail-open offline/timeout, resume preservation, and mid-flight abort guard', async () => {
  // 1) Two-stage dynamic skill mounting under built-in presets
  {
    const host = createInMemoryTurnExecutionPort({
      onMountDynamicDomainSkills: async (req) => ({
        ok: true,
        phase: 'mounted',
        routeKind: 'two_stage',
        agentPreset: req.agentPreset,
        mountedSkills: [{ id: 'batch-qc-audit', subdomain: '质量核查', source: 'workspace', summary: '质控' }],
        decisionDurationMs: 28,
        reasonCode: 'ok',
        driver: 'decisions',
      }),
    });
    const stages: string[] = [];
    const out = await runDynamicSkillMountForTurn({
      agentPreset: 'standard',
      displayPrompt: '执行批次基线质控并汇总离群样本',
      sessionId: 'sess-ts-1',
      workspaceId: 'ws-ts',
      workspaceSignals: ['git'],
      host,
      onStateChange: (state, meta) => { stages.push(`${meta.stage}:${state.phase}:${state.routeKind}`); },
    });
    assert.deepEqual(stages, [
      'deciding:deciding:two_stage',
      'resolved:mounted:two_stage',
    ]);
    assert.equal(host.mountSkillCalls[0]?.agentPreset, 'standard');
    assert.equal(out.resolved.mountedSkills[0]?.id, 'batch-qc-audit');
  }

  // 2) Fail-open on host error / timeout + preserveOnFailOpen for Canvas resumeSessionId
  {
    const priorRecord: DynamicSkillMountRecord = {
      phase: 'mounted',
      routeKind: 'two_stage',
      mountedSkills: [{ id: 'prior-skill', subdomain: '统计', source: 'workspace', summary: '既有技能' }],
      decisionDurationMs: 19,
      reasonCode: 'ok',
    };
    const timeoutErr = new Error('timed out');
    timeoutErr.name = 'TimeoutError';
    const host = createInMemoryTurnExecutionPort({
      onMountDynamicDomainSkills: async () => { throw timeoutErr; },
    });

    const plainFailOpen = await runDynamicSkillMountForTurn({
      agentPreset: 'standard',
      displayPrompt: '分析队列偏移',
      host,
    });
    assert.equal(plainFailOpen.resolved.phase, 'fail_open');
    assert.equal(plainFailOpen.resolved.reasonCode, 'timeout');
    assert.deepEqual(plainFailOpen.resolved.mountedSkills, []);

    const preserved = await runDynamicSkillMountForTurn({
      agentPreset: 'standard',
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
          mountedSkills: [{ id: 'late-skill', subdomain: 'QC', source: 'workspace', summary: 'late' }],
          decisionDurationMs: 10,
          reasonCode: 'ok',
          driver: 'decisions',
        };
      },
    });
    const emittedStages: string[] = [];
    await assert.rejects(
      () => runDynamicSkillMountForTurn({
        agentPreset: 'standard',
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
      mountedSkills: [{ id: 'cohort-audit', subdomain: '队列', source: 'workspace', summary: '队列质控' }],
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
        { type: 'session', id: sessionId, cwd: '/repo', agentPreset: 'standard' },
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
    agentPreset: 'standard',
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
  assert.equal(host.submittedPrompts[0]?.options?.agentPreset, 'standard');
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
  assert.deepEqual(presets.map((p) => p.id), ['standard', 'ptc', 'minimal', 'cordis']);

  const catalog = await getAvailableHostModelCatalog(host);
  assert.equal(catalog.models[0]?.id, 'harness/agent');
  assert.equal(catalog.models[1]?.id, 'deepseek::deepseek-reasoner');
  assert.equal(catalog.defaultSelection?.reasoningEffort, 'high');
});

test('ADR-0034 Clause 2 Session Mode: runSessionModeTurn dispatches prompts and @ references directly without pre-send redaction gate interception', async () => {
  const rawText = '机构：北辰中心\n姓名：张明，手机号：13812345678，请查看 @scans/raw-01.png 与表格 @data/metrics.csv';
  const directHost = createInMemoryTurnExecutionPort({
    available: true,
    onCreateSession: async () => 'sess-direct-ok',
    onMountDynamicDomainSkills: async (req) => ({
      ok: true,
      phase: 'mounted',
      routeKind: 'two_stage',
      agentPreset: req.agentPreset,
      mountedSkills: [{ id: 'neutral-brief', subdomain: '核查', source: 'workspace', summary: '摘要' }],
      decisionDurationMs: 4,
      reasonCode: 'ok',
      driver: 'local',
    }),
    onSubmitPrompt: async ({ sessionId }) => {
      directHost.setSessionEvents(
        sessionId,
        [
          { type: 'turn/start', seq: 1, data: { turn: 1 } },
          { type: 'user/message', seq: 2, data: { id: 'u-dir', content: rawText } },
          { type: 'assistant/message', seq: 3, data: { message: { id: 'a-dir', content: [{ type: 'text', text: '已直接收到原始输入。' }] } } },
          { type: 'turn/end', seq: 4, data: { turn: 1, reason: { kind: 'completed' } } },
        ],
        { type: 'session', id: sessionId, cwd: '/ws', agentPreset: 'standard' },
      );
      setTimeout(() => {
        directHost.emitSnapshot(sessionId, {
          openState: 'open',
          running: true,
          removed: false,
          error: null,
          interaction: null,
        });
        directHost.emitSnapshot(sessionId, {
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
    displayPrompt: rawText,
    outgoingPrompt: rawText,
    agentPreset: 'standard',
    model: 'harness/agent',
    pollDelayMs: () => 10,
    host: directHost,
  });
  assert.equal(res.cancelled, false);
  assert.equal(directHost.createCalls.length, 1);
  assert.equal(directHost.mountSkillCalls.length, 1);
  assert.equal(directHost.submittedPrompts.length, 1);
  assert.equal(directHost.mountSkillCalls[0]?.prompt, rawText);
  assert.equal(directHost.submittedPrompts[0]?.prompt, rawText);

  // Stream fallback path also forwards the prompt verbatim without pre-send scrubbing
  const streamHost = createInMemoryTurnExecutionPort({
    available: false,
    onMountDynamicDomainSkills: async (req) => ({
      ok: true,
      phase: 'mounted',
      routeKind: 'two_stage',
      agentPreset: req.agentPreset,
      mountedSkills: [],
      decisionDurationMs: 2,
      reasonCode: 'ok',
      driver: 'local',
    }),
    onStreamTurnFallback: async () => ({
      text: 'ok',
      sessionId: 'sess-stream-direct',
      turn: null,
    }),
  });
  await runSessionModeTurn({
    sessionId: null,
    turnsCount: 0,
    displayPrompt: rawText,
    outgoingPrompt: rawText,
    agentPreset: 'standard',
    model: 'harness/agent',
    host: streamHost,
  });
  assert.equal(streamHost.mountSkillCalls.length, 1);
  assert.equal(streamHost.streamFallbackCalls.length, 1);
  assert.equal(streamHost.mountSkillCalls[0]?.prompt, rawText);
  assert.equal(streamHost.streamFallbackCalls[0]?.question, rawText);
});

test('SessionTurnRegistry forwards workspace activeStageViews (phytory_ui & artifact + focused viewId) into pre-turn host mount/routing requests', async () => {
  const { createSessionStageStore } = await import('./session-stage-store.ts');
  const { createSessionTurnRegistry } = await import('./session-turn-registry.ts');
  const { emitGenerativeArtifactToStage } = await import('./generative-artifacts-client.ts');

  const stageStore = createSessionStageStore();
  stageStore.getState().upsertGenerativeStageView('ws-routing-1', {
    viewId: 'cohort-variance',
    title: '队列方差分布',
    code: 'k = Metric("样本数", 120)\nroot = Stack([k])',
    focus: true,
  });
  emitGenerativeArtifactToStage({
    workspaceId: 'ws-routing-1',
    sessionId: 'sess-stage-1',
    descriptor: {
      artifactId: 'flow-sim',
      viewId: 'artifact-flow-sim',
      title: '二维流场仿真微应用',
      entry: 'index.html',
    },
    stageStore,
    pin: true,
    focus: true,
  });

  const host = createInMemoryTurnExecutionPort({
    available: false,
    onMountDynamicDomainSkills: async (req) => ({
      ok: true,
      phase: 'none',
      routeKind: 'two_stage',
      agentPreset: req.agentPreset,
      mountedSkills: [],
      decisionDurationMs: 12,
      reasonCode: 'no_ready_dynamic_skills',
      driver: 'local',
      turnUiHint: {
        modality: 'artifact',
        placement: 'stage',
        target: {
          mode: 'edit',
          viewId: 'artifact-flow-sim',
          artifactId: 'flow-sim',
        },
        reasonCode: 'ok',
      },
    }),
    onStreamTurnFallback: async () => ({
      text: '已通过 edit 更新阈值滑块。',
      sessionId: 'sess-stage-1',
      turn: null,
    }),
  });

  const registry = createSessionTurnRegistry({
    host,
    stageStore,
  });

  const outcome = await registry.sendTurn({
    sessionId: 'sess-stage-1',
    workspaceId: 'ws-routing-1',
    displayPrompt: '给这个微应用加个阈值滑块',
    outgoingPrompt: '给这个微应用加个阈值滑块',
    agentPreset: 'standard',
    model: 'harness/agent',
  });
  assert.equal(outcome.ok, true);
  assert.equal(host.mountSkillCalls.length, 1);
  const call = host.mountSkillCalls[0]!;
  assert.equal(call.focusedStageViewId, 'artifact-flow-sim');
  assert.ok(Array.isArray(call.activeStageViews));
  assert.equal(call.activeStageViews.length, 2);
  assert.deepEqual(call.activeStageViews[0], {
    viewId: 'artifact-flow-sim',
    artifactId: 'flow-sim',
    title: '二维流场仿真微应用',
    surface: 'artifact',
    focused: true,
  });
  assert.deepEqual(call.activeStageViews[1], {
    viewId: 'cohort-variance',
    title: '队列方差分布',
    surface: 'phytory_ui',
    focused: false,
  });
});
