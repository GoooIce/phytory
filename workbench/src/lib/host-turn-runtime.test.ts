import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { HostHttpError } from './host-bridge.ts';
import type { DynamicSkillMountRecord } from './pre-turn-routing.ts';
import {
  createInMemoryHostTurnPort,
  createIncrementalSessionPoller,
  createProductionHostTurnPort,
  parseSessionEventsFromLogText,
  readSessionLog,
  runDynamicSkillMountForTurn,
} from './host-turn-runtime.ts';

const originalFetch = globalThis.fetch;
const originalWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalWindowDesc) {
    Object.defineProperty(globalThis, 'window', originalWindowDesc);
  } else {
    Reflect.deleteProperty(globalThis, 'window');
  }
});

test('runDynamicSkillMountForTurn skips greetings and methodology workflow slash commands in 0ms with zero host calls', async () => {
  const host = createInMemoryHostTurnPort({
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
    const host = createInMemoryHostTurnPort({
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
    const host = createInMemoryHostTurnPort({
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
    const host = createInMemoryHostTurnPort({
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
    const host = createInMemoryHostTurnPort({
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
    agentPreset: 'ptc',
    reasoningEffort: 'high',
  });

  assert.equal(result.sessionId, 'sess-http-1');
  assert.equal(result.text, 'hello world');
  assert.ok(capturedBody);
  const body = capturedBody as Record<string, unknown>;
  const harness = body.harness as Record<string, unknown>;
  assert.equal(body.model, 'harness/agent/deepseek/deepseek-reasoner');
  assert.equal(body.agentPreset, 'ptc');
  assert.equal(body.reasoningEffort, 'high');
  assert.equal(harness.agentPreset, 'ptc');
  assert.equal(harness.reasoningEffort, 'high');
});

test('createIncrementalSessionPoller advances cursor incrementally and falls back cleanly to full log read on 404', async () => {
  const host = createInMemoryHostTurnPort({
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
  const fullOnlyHost = createInMemoryHostTurnPort({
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

test('canonical readSessionLog & production readSessionLogWithMeta unify /sessions -> /disksessions fallback, disk-first routing, timeout signals, and non-404 error propagation', async () => {
  const seenRequests: Array<{ url: string; hasSignal: boolean }> = [];
  const routes = new Map<string, { status: number; body: string }>();

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    seenRequests.push({ url, hasSignal: Boolean(init?.signal) });
    const match = routes.get(url);
    if (!match) return new Response('not found', { status: 404 });
    return new Response(match.body, { status: match.status });
  }) as typeof fetch;

  // 1) Live session hits /sessions/:id/log in 1 request with AbortSignal
  routes.set('/thoughtdag/api/sessions/s-live/log', {
    status: 200,
    body: JSON.stringify({ type: 'session', id: 's-live', cwd: '/ws' }),
  });
  const liveText = await readSessionLog('s-live', { fetchImpl: mockFetch });
  assert.equal(parseSessionEventsFromLogText(liveText, 's-live').parsed.cwd, '/ws');
  assert.deepEqual(seenRequests, [{ url: '/thoughtdag/api/sessions/s-live/log', hasSignal: true }]);

  // 2) Live 404 falls back cleanly to /disksessions/:id/log (even if HostSession had live=true right before flush!)
  seenRequests.length = 0;
  routes.set('/thoughtdag/api/disksessions/s-flushed/log', {
    status: 200,
    body: JSON.stringify({ type: 'session', id: 's-flushed', cwd: '/disk' }),
  });
  const flushedText = await readSessionLog({ id: 's-flushed', live: true }, { fetchImpl: mockFetch });
  assert.equal(parseSessionEventsFromLogText(flushedText, 's-flushed').parsed.cwd, '/disk');
  assert.deepEqual(seenRequests.map((r) => r.url), [
    '/thoughtdag/api/sessions/s-flushed/log',
    '/thoughtdag/api/disksessions/s-flushed/log',
  ]);

  // 3) Known disk session (`live: false`) probes /disksessions/:id/log FIRST in 1 request
  seenRequests.length = 0;
  const diskFirstText = await readSessionLog({ id: 's-flushed', live: false }, { fetchImpl: mockFetch });
  assert.equal(diskFirstText, flushedText);
  assert.deepEqual(seenRequests.map((r) => r.url), ['/thoughtdag/api/disksessions/s-flushed/log']);

  // 4) Non-404 HTTP error propagates HostHttpError immediately without masking behind /disksessions
  seenRequests.length = 0;
  routes.set('/thoughtdag/api/sessions/s-500/log', { status: 500, body: 'boom' });
  await assert.rejects(
    () => readSessionLog('s-500', { fetchImpl: mockFetch }),
    (err: unknown) => err instanceof HostHttpError && err.status === 500,
  );
  assert.deepEqual(seenRequests.map((r) => r.url), ['/thoughtdag/api/sessions/s-500/log']);

  // 5) Production port readSessionLogWithMeta reuses readSessionLog fallback and handles brand-new empty sessions
  globalThis.fetch = mockFetch;
  routes.set('/thoughtdag/api/sessions', {
    status: 200,
    body: JSON.stringify({
      sessions: [{ id: 's-flushed', title: 'Flushed Session', cwd: '/disk', createdAt: 1 }],
    }),
  });
  routes.set('/thoughtdag/api/disksessions', {
    status: 200,
    body: JSON.stringify({ sessions: [] }),
  });
  const prodPort = createProductionHostTurnPort();
  const withMeta = await prodPort.readSessionLogWithMeta!('s-flushed');
  assert.equal(withMeta.session?.title, 'Flushed Session');
  assert.equal(parseSessionEventsFromLogText(withMeta.logText, 's-flushed').parsed.cwd, '/disk');

  const unindexedEmpty = await prodPort.readSessionLogWithMeta!('s-unindexed-new');
  assert.equal(unindexedEmpty.logText, '');
  assert.equal(unindexedEmpty.session, null);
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

  const host = createInMemoryHostTurnPort({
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
