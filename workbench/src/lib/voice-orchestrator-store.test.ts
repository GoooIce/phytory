import assert from 'node:assert/strict';
import test from 'node:test';
import type { CanvasHostSnapshot, HostSession } from './host-bridge.ts';
import { createInMemoryHostTurnPort } from './host-turn-runtime.ts';
import {
  getSessionComposerDraft,
  resetSessionComposerDrafts,
  setSessionComposerDraft,
} from './session-draft-store.ts';
import { createSessionStageStore } from './session-stage-store.ts';
import { createSessionTurnRegistry } from './session-turn-registry.ts';
import { createVoiceOrchestrator } from './voice-orchestrator-store.ts';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

function makeFakeClock(initialNow = 10_000) {
  let current = initialNow;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();

  return {
    now: () => current,
    setTimeout(fn: () => void, ms: number): number {
      const id = nextId++;
      timers.set(id, { at: current + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout(id: number): void {
      timers.delete(id);
    },
    async advance(ms: number): Promise<void> {
      const target = current + ms;
      for (;;) {
        let earliestId: number | null = null;
        let earliestAt = Infinity;
        for (const [id, entry] of timers.entries()) {
          if (entry.at <= target && entry.at < earliestAt) {
            earliestAt = entry.at;
            earliestId = id;
          }
        }
        if (earliestId === null) break;
        const entry = timers.get(earliestId);
        timers.delete(earliestId);
        current = entry!.at;
        entry!.fn();
        await Promise.resolve();
      }
      current = target;
    },
    pendingCount: () => timers.size,
  };
}

function makeHostMeta(id: string, title: string, cwd: string): HostSession {
  return { id, title, cwd, createdAt: null, mtime: null, seq: null, live: true };
}

function liveSnapshot(partial: Partial<CanvasHostSnapshot>): CanvasHostSnapshot {
  return {
    openState: 'open',
    running: true,
    removed: false,
    error: null,
    interaction: null,
    ...partial,
  };
}

function makeCompletedLog(sessionId: string, cwd: string, question: string, answer: string): string {
  return [
    JSON.stringify({ type: 'session', id: sessionId, cwd }),
    JSON.stringify({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
    JSON.stringify({ type: 'user/message', seq: 2, data: { id: `u-${sessionId}`, content: question } }),
    JSON.stringify({ type: 'assistant/message', seq: 3, data: { message: { id: `a-${sessionId}`, content: answer } } }),
    JSON.stringify({ type: 'turn/end', seq: 4, data: { turn: 1, reason: 'completed' } }),
  ].join('\n');
}

function createHarness(t?: test.TestContext) {
  resetSessionComposerDrafts();
  const host = createInMemoryHostTurnPort({
    sessionMeta: {
      'sess-1': makeHostMeta('sess-1', '主实验会话', '/tmp/ws-1'),
      'sess-2': makeHostMeta('sess-2', '对照分析会话', '/tmp/ws-1'),
    },
  });
  const stageStore = createSessionStageStore();
  const registry = createSessionTurnRegistry({
    host,
    stageStore,
    getActiveSelectedSessionId: () => 'sess-1',
  });
  const clock = makeFakeClock();
  const externalActionCalls: Array<unknown> = [];

  const orchestrator = createVoiceOrchestrator({
    sessionTurnPort: registry,
    draftPort: {
      getDraft: (wsId, sId) => getSessionComposerDraft(wsId, sId),
      setDraft: (wsId, sId, text) => setSessionComposerDraft(wsId, sId, text),
    },
    clock,
    resolveTurnContext: ({ sessionId, workspaceId, text }) => ({
      sessionId,
      workspaceId,
      displayPrompt: text,
      outgoingPrompt: text,
      agentPreset: 'standard',
      model: 'harness/agent',
      cwd: '/tmp/ws-1',
      pollDelayMs: () => 20,
    }),
    onExecuteAction: async (action) => {
      externalActionCalls.push(action);
    },
  });

  t?.after(() => {
    orchestrator.reset();
    registry.reset();
  });

  return { host, registry, clock, orchestrator, externalActionCalls };
}

test('AC-3: partial live captions NEVER trigger message send, tool calls, cancel, or graph/external writes', async (t) => {
  const { host, orchestrator, clock, externalActionCalls } = createHarness(t);
  orchestrator.startListening({ mode: 'session', sessionId: 'sess-1', workspaceId: 'ws-1' });

  orchestrator.handleVadEvent({ type: 'speech_sustained', durationMs: 320 });
  orchestrator.handlePartialTranscript('帮我删除');
  orchestrator.handlePartialTranscript('帮我删除所有节点并且执行脚本');
  await clock.advance(5_000);
  await flushMicrotasks();

  const snap = orchestrator.getSnapshot();
  assert.equal(snap.phase, 'listening_partial');
  assert.equal(snap.partialText, '帮我删除所有节点并且执行脚本');
  assert.equal(host.submittedPrompts.length, 0, 'partial transcript must trigger zero sendTurn calls');
  assert.equal(host.cancelCalls.length, 0, 'partial transcript must trigger zero cancelTurn calls');
  assert.equal(host.approvalCalls.length, 0, 'partial transcript must trigger zero approval calls');
  assert.equal(externalActionCalls.length, 0, 'partial transcript must trigger zero canvas/external actions');
  assert.equal(getSessionComposerDraft('ws-1', 'sess-1'), '', 'partial transcript must not overwrite composer draft');
});

test('AC-4: pending Runtime Host Approval (both confirm AND question/cua-app-access) blocks ALL verbal approval utterances with ZERO approval calls', async (t) => {
  const { host, registry, orchestrator, clock } = createHarness(t);
  orchestrator.startListening({ mode: 'session', sessionId: 'sess-1', workspaceId: 'ws-1' });

  // Case 1: Standard `approval` (mapped to kind: 'confirm')
  const turn1 = registry.sendTurn({
    sessionId: 'sess-1',
    workspaceId: 'ws-1',
    displayPrompt: '运行清洗脚本',
    outgoingPrompt: '运行清洗脚本',
    agentPreset: 'standard',
    model: 'harness/agent',
    cwd: '/tmp/ws-1',
    pollDelayMs: () => 25,
  });
  await flushMicrotasks();
  host.emitSnapshot('sess-1', liveSnapshot({
    running: true,
    interaction: {
      key: 'appr-std-1',
      kind: 'approval',
      sessionId: 'sess-1',
      toolName: 'run_python',
      callId: 'call-1',
      reason: '需要写入本地文件',
      answerable: true,
    },
  }));

  for (const phrase of ['同意', '允许', '批准', '确认', 'Allow once', 'approve']) {
    const res = await orchestrator.handleFinalTranscript(phrase);
    assert.equal(res.outcome, 'blocked_pending_approval', `expected blocked for "${phrase}"`);
    await clock.advance(2_000);
  }
  assert.equal(host.approvalCalls.length, 0, 'verbal approval must NEVER answer standard approval');
  assert.equal(host.cancelCalls.length, 0, 'verbal approval must not accidentally cancel turn');
  assert.equal(host.submittedPrompts.length, 1, 'no new turn submitted while approval is pending');
  assert.equal(orchestrator.getSnapshot().approvalBlockedNotice?.approvalCount, 1);
  assert.equal(orchestrator.getSnapshot().approvalBlockedNotice?.includesCuaAppAccess, false);

  // Case 2: Interactive `question` form approval for CUA (`cua-app-access`)
  host.emitSnapshot('sess-1', liveSnapshot({
    running: true,
    interaction: {
      key: 'appr-cua-1',
      kind: 'question',
      sessionId: 'sess-1',
      toolName: 'cua_run_code',
      callId: 'call-cua-1',
      reason: 'Allow Phytory to control Preview?',
      answerable: true,
      questions: [
        {
          id: 'cua-app-access',
          question: 'Allow Phytory to control Preview?',
          options: [
            { label: 'Allow for this session' },
            { label: 'Deny' },
          ],
        },
      ],
    },
  }));

  for (const phrase of ['同意', '允许', '批准', '确认', 'Allow for this session']) {
    const res = await orchestrator.handleFinalTranscript(phrase);
    assert.equal(res.outcome, 'blocked_pending_approval', `expected CUA question approval blocked for "${phrase}"`);
    await clock.advance(2_000);
  }
  assert.equal(host.approvalCalls.length, 0, 'verbal approval must NEVER answer cua-app-access question approval');
  assert.equal(orchestrator.getSnapshot().approvalBlockedNotice?.includesCuaAppAccess, true);

  // Clean up running turn via explicit non-voice host completion
  host.setSessionLog('sess-1', makeCompletedLog('sess-1', '/tmp/ws-1', '运行清洗脚本', '完成'));
  host.emitSnapshot('sess-1', liveSnapshot({ running: false, interaction: null }));
  await turn1;
});

test('AC-5: Session Mode single-session binding, 1.2s auto-submit, send-now, cancel-to-draft, draft-only mode, and race-free countdown superseding', async (t) => {
  const { host, orchestrator, clock } = createHarness(t);
  orchestrator.startListening({ mode: 'session', sessionId: 'sess-1', workspaceId: 'ws-1' });

  // 1. Auto-submit after exact 1200ms countdown
  await orchestrator.handleFinalTranscript('总结核心结论');
  assert.equal(orchestrator.getSnapshot().phase, 'countdown_pending');
  assert.equal(orchestrator.getSnapshot().countdownAction?.text, '总结核心结论');
  assert.equal(host.submittedPrompts.length, 0);

  await clock.advance(1199);
  assert.equal(host.submittedPrompts.length, 0, 'must not submit before 1200ms elapses');

  await clock.advance(1);
  await flushMicrotasks();
  assert.equal(host.submittedPrompts.length, 1);
  assert.equal(host.submittedPrompts[0].sessionId, 'sess-1');
  assert.equal(host.submittedPrompts[0].prompt, '总结核心结论');
  // Complete turn 1
  host.setSessionLog('sess-1', makeCompletedLog('sess-1', '/tmp/ws-1', '总结核心结论', '结论如下'));
  host.emitSnapshot('sess-1', liveSnapshot({ running: false }));
  await flushMicrotasks();

  // 2. Switch bound session manually -> `sess-2` + click "Send now" skips 1.2s wait
  orchestrator.bindSession('sess-2', 'ws-1');
  assert.equal(orchestrator.getSnapshot().boundSessionId, 'sess-2');
  await orchestrator.handleFinalTranscript('对比对照组均值');
  assert.equal(orchestrator.getSnapshot().phase, 'countdown_pending');
  await orchestrator.commitCountdownNow();
  await flushMicrotasks();
  assert.equal(host.submittedPrompts.length, 2);
  assert.equal(host.submittedPrompts[1].sessionId, 'sess-2');
  assert.equal(host.submittedPrompts[1].prompt, '对比对照组均值');
  host.setSessionLog('sess-2', makeCompletedLog('sess-2', '/tmp/ws-1', '对比对照组均值', '对照组均值 4.2'));
  host.emitSnapshot('sess-2', liveSnapshot({ running: false }));
  await flushMicrotasks();

  // 3. Cancel during 1.2s countdown -> zero submit, text preserved in composer draft for editing
  await orchestrator.handleFinalTranscript('先帮我改一下措辞再发');
  await clock.advance(500);
  orchestrator.cancelCountdown();
  await clock.advance(2_000);
  await flushMicrotasks();
  assert.equal(host.submittedPrompts.length, 2, 'cancelled countdown must never submit');
  assert.equal(getSessionComposerDraft('ws-1', 'sess-2'), '先帮我改一下措辞再发');
  assert.equal(orchestrator.getSnapshot().phase, 'idle');

  // 4. Draft-only mode -> writes directly to draft, zero auto-submit
  orchestrator.setSubmitMode('draft-only');
  await orchestrator.handleFinalTranscript('草稿模式下的文本');
  await clock.advance(3_000);
  await flushMicrotasks();
  assert.equal(host.submittedPrompts.length, 2, 'draft-only mode must not auto-submit');
  assert.equal(getSessionComposerDraft('ws-1', 'sess-2'), '草稿模式下的文本');

  // 5. New speech interrupting an unexpired countdown -> ZERO race / double-send
  orchestrator.setSubmitMode('auto-countdown');
  await orchestrator.handleFinalTranscript('第一句旧指令');
  await clock.advance(700);
  // New speech starts at 700ms -> supersedes first countdown safely!
  orchestrator.handleVadEvent({ type: 'speech_sustained', durationMs: 320 });
  orchestrator.handlePartialTranscript('第二句新指令');
  // Advance past the original 1200ms mark -> old instruction must NEVER fire!
  await clock.advance(800);
  await flushMicrotasks();
  assert.equal(host.submittedPrompts.length, 2, 'superseded countdown must not fire during new speech');

  await orchestrator.handleFinalTranscript('第二句新指令');
  await clock.advance(1200);
  await flushMicrotasks();
  assert.equal(host.submittedPrompts.length, 3, 'only the new instruction should execute once');
  assert.equal(host.submittedPrompts[2].prompt, '第二句新指令');

  // Finish turn 3 cleanly
  host.setSessionLog('sess-2', makeCompletedLog('sess-2', '/tmp/ws-1', '第二句新指令', '已处理'));
  host.emitSnapshot('sess-2', liveSnapshot({ running: false }));
  await flushMicrotasks();
});

test('AC-6: Session Mode two-stage safe interrupt ignores short noise (<300ms) and soft-pauses then cancels & dispatches on confirmed final', async (t) => {
  const { host, registry, orchestrator, clock } = createHarness(t);
  orchestrator.startListening({ mode: 'session', sessionId: 'sess-1', workspaceId: 'ws-1' });

  // Start a long-running turn on sess-1
  const runningTurn = registry.sendTurn({
    sessionId: 'sess-1',
    workspaceId: 'ws-1',
    displayPrompt: '执行耗时回归计算',
    outgoingPrompt: '执行耗时回归计算',
    agentPreset: 'standard',
    model: 'harness/agent',
    cwd: '/tmp/ws-1',
    pollDelayMs: () => 25,
  });
  await flushMicrotasks();
  assert.equal(registry.getSessionSnapshot('sess-1').sending, true);

  // Stage A: Short cough / ambient noise (<300ms) -> NO cancelTurn, original turn continues unharmed
  orchestrator.handleVadEvent({ type: 'speech_onset', durationMs: 120 });
  orchestrator.handleVadEvent({ type: 'noise_ignored', durationMs: 120 });
  await clock.advance(1_000);
  assert.equal(host.cancelCalls.length, 0, 'short <300ms noise must never cancel running turn');
  assert.equal(orchestrator.getSnapshot().softPaused, false);
  assert.equal(registry.getSessionSnapshot('sess-1').sending, true);

  // Stage B: Sustained speech onset (>=300ms) -> Stage 1 Soft Pause holds undispatched client steps WITHOUT calling cancelTurn yet
  orchestrator.handleVadEvent({ type: 'speech_sustained', durationMs: 350 });
  assert.equal(orchestrator.getSnapshot().softPaused, true);
  assert.equal(host.cancelCalls.length, 0, 'Stage 1 soft pause must NOT kill running turn before final utterance');

  let followUpStepRan = 0;
  orchestrator.runOrHoldClientStep(() => {
    followUpStepRan += 1;
  });
  assert.equal(followUpStepRan, 0, 'undispatched client step must be held while soft-paused');
  assert.equal(orchestrator.getSnapshot().heldClientStepsCount, 1);

  // If speaker stops without producing valid final (silence recovery) -> soft pause exits, held step resumes, zero cancelTurn!
  orchestrator.handleVadEvent({ type: 'silence', durationMs: 0 });
  await clock.advance(1_000);
  assert.equal(orchestrator.getSnapshot().softPaused, false);
  assert.equal(followUpStepRan, 1, 'held client step must resume when false alarm recovers');
  assert.equal(host.cancelCalls.length, 0, 'false alarm soft-pause recovery must never cancel running turn');

  // Stage C: Real sustained speech + confirmed final -> Stage 1 soft pause -> Stage 2 cancelTurn() + external no-rollback notice + dispatch new turn
  orchestrator.handleVadEvent({ type: 'speech_sustained', durationMs: 420 });
  orchestrator.handlePartialTranscript('停一下，改用稳健标准误');
  assert.equal(orchestrator.getSnapshot().softPaused, true);
  assert.equal(host.cancelCalls.length, 0, 'partial must still NOT call cancelTurn');

  const finalRes = await orchestrator.handleFinalTranscript('停一下，改用稳健标准误');
  await runningTurn;
  await flushMicrotasks();

  assert.equal(finalRes.outcome, 'interrupted_and_scheduled');
  assert.deepEqual(host.cancelCalls, ['sess-1'], 'Stage 2 confirmed final must call sessionTurnRegistry.cancelTurn');
  assert.equal(orchestrator.getSnapshot().softPaused, false);
  assert.equal(orchestrator.getSnapshot().interruptNotice?.kind, 'external-no-rollback');
  assert.equal(orchestrator.getSnapshot().phase, 'countdown_pending');

  // Advance 1.2s countdown -> new instruction dispatches to the SAME bound session!
  await clock.advance(1200);
  await flushMicrotasks();
  assert.equal(host.submittedPrompts.length, 2);
  assert.equal(host.submittedPrompts[1].sessionId, 'sess-1');
  assert.equal(host.submittedPrompts[1].prompt, '停一下，改用稳健标准误');

  // Settle second turn cleanly
  host.setSessionLog('sess-1', makeCompletedLog('sess-1', '/tmp/ws-1', '停一下，改用稳健标准误', '已切换稳健标准误'));
  host.emitSnapshot('sess-1', liveSnapshot({ running: false }));
  await flushMicrotasks();
});

test('Action override hook resets 1.2s countdown cleanly for future Canvas Mode reuse (#310)', async (t) => {
  const { orchestrator, clock, externalActionCalls } = createHarness(t);
  orchestrator.startListening({ mode: 'canvas', sessionId: null, workspaceId: 'ws-1' });

  await orchestrator.handleFinalTranscript('记一条便签：检查样本缺失');
  assert.equal(orchestrator.getSnapshot().phase, 'countdown_pending');
  await clock.advance(900);

  // Override action at 900ms -> resets remaining countdown back to 1200ms
  orchestrator.overrideCountdownAction({
    kind: 'create_note',
    label: '新建便签',
    targetLabel: '当前画布',
    highImpact: false,
  });
  assert.equal(orchestrator.getSnapshot().countdownAction?.kind, 'create_note');

  await clock.advance(600);
  assert.equal(externalActionCalls.length, 0, 'overridden countdown must wait full 1200ms from override');

  await clock.advance(600);
  await flushMicrotasks();
  assert.equal(externalActionCalls.length, 1);
  assert.equal((externalActionCalls[0] as { kind: string }).kind, 'create_note');
});

test('voice orchestrator awaits sendTurn with draft recovery on failure, re-checks state after cancelTurn, and localizes default labels', async () => {
  const clock = makeFakeClock(20_000);
  const drafts = new Map<string, string>();
  const draftAppliedEvents: Array<{ sessionId: string | null; text: string }> = [];
  let sendingState = false;
  let sendOutcome: { ok: boolean; sessionId: string | null; reason?: 'session_busy' | 'error'; error?: string } = {
    ok: false,
    sessionId: 'sess-1',
    reason: 'error',
    error: 'Host rejected turn',
  };
  const cancelBox: { resolve: (() => void) | null } = { resolve: null };

  const orch = createVoiceOrchestrator({
    clock,
    locale: 'en',
    sessionTurnPort: {
      getSessionSnapshot: () => ({ sending: sendingState, approvals: [] }),
      sendTurn: async () => sendOutcome,
      cancelTurn: () => new Promise<void>((resolve) => {
        cancelBox.resolve = resolve;
      }),
    },
    draftPort: {
      getDraft: (ws, sid) => drafts.get(`${ws ?? ''}:${sid ?? ''}`) ?? '',
      setDraft: (ws, sid, text) => { drafts.set(`${ws ?? ''}:${sid ?? ''}`, text); },
    },
    resolveTurnContext: ({ sessionId, workspaceId, text }) => ({
      sessionId,
      workspaceId,
      displayPrompt: text,
      outgoingPrompt: text,
      agentPreset: 'standard',
      model: 'harness/agent',
    }),
    onDraftApplied: (ev) => draftAppliedEvents.push({ sessionId: ev.sessionId, text: ev.text }),
  });

  // 1. Localized English label + await sendTurn failure restores draft & surfaces error
  orch.startListening({ mode: 'session', sessionId: 'sess-1', workspaceId: 'ws-1' });
  await orch.handleFinalTranscript('Check the regression residuals');
  assert.equal(orch.getSnapshot().countdownAction?.label, 'Send to current session');

  await orch.commitCountdownNow();
  assert.equal(drafts.get('ws-1:sess-1'), 'Check the regression residuals');
  assert.equal(orch.getSnapshot().error, 'Host rejected turn');
  assert.ok(draftAppliedEvents.some((e) => e.text === 'Check the regression residuals'));

  // 2. Canvas fallback default label respects English locale
  orch.startListening({ mode: 'canvas', sessionId: null, workspaceId: 'ws-1' });
  await orch.handleFinalTranscript('Explore alternative pathway');
  assert.equal(orch.getSnapshot().countdownAction?.label, 'New thought node');

  // 3. Re-check listening / boundSessionId / epoch after await cancelTurn()
  sendingState = true;
  sendOutcome = { ok: true, sessionId: 'sess-1' };
  orch.startListening({ mode: 'session', sessionId: 'sess-1', workspaceId: 'ws-1' });
  const interruptPromise = orch.handleFinalTranscript('Stop and run cohort B');
  await flushMicrotasks();
  assert.ok(cancelBox.resolve, 'expected cancelTurn to be in-flight');
  // Switch session while cancelTurn is awaiting
  orch.bindSession('sess-2', 'ws-1');
  cancelBox.resolve();
  const interruptOutcome = await interruptPromise;
  assert.equal(interruptOutcome.outcome, 'superseded');
  assert.equal(orch.getSnapshot().phase, 'idle');
  assert.equal(orch.getSnapshot().countdownAction, null);
});
