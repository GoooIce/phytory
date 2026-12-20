import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkbenchStore } from '../store.ts';
import {
  bindCanvasVoiceToOrchestrator,
  executeCanvasVoiceAction,
  routeCanvasVoiceUtterance,
} from './canvas-voice-router.ts';
import { createCuaActivityStore } from './cua-activity-slice.ts';
import { createFloatingSubtitleBridge } from './floating-subtitle-bridge.ts';
import { emptyHistory } from './history.ts';
import { createInMemoryDesktopCapabilitiesBridge, createInMemoryHostEnvironmentPort } from './host-environment-port.ts';
import { decodeGraph } from './model.ts';
import { executeEmergencyPauseAllPerception } from './perception-emergency-stop.ts';
import { createScreenInkStore, type PendingScreenInkSnapshot } from './screen-ink-store.ts';
import { createTestCanvasTurnEnv } from './test-adapters.ts';
import { createVoiceOrchestrator } from './voice-orchestrator-store.ts';

function makeClock() {
  let now = 10_000;
  let nextId = 1;
  const timers = new Map<number, { fn: () => void; at: number }>();
  return {
    now: () => now,
    setTimeout(fn: () => void, ms: number) {
      const id = nextId++;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimeout(id: ReturnType<typeof setTimeout> | number) {
      timers.delete(Number(id));
    },
    advance(ms: number) {
      now += ms;
      for (const [id, entry] of [...timers.entries()]) {
        if (entry.at <= now) {
          timers.delete(id);
          entry.fn();
        }
      }
    },
    pendingCount: () => timers.size,
  };
}

function makeInkSnapshot(id = 'ink-voice-1'): PendingScreenInkSnapshot {
  return Object.freeze({
    kind: 'screen-ink-snapshot',
    snapshotId: id,
    source: 'floating-subtitle-bar',
    apps: Object.freeze(['Preview']),
    capturedAt: '2026-12-20T03:00:00.000Z',
    mediaType: 'image/png',
    width: 120,
    height: 80,
    bytes: 512,
    strokeCount: 2,
    dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  });
}

function buildCompletedLog(sessionId: string, requestId: string, answer: string): string {
  return [
    { type: 'session', seq: 1, id: sessionId, cwd: '/ws' },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: `u-${sessionId}`, source: { kind: 'user', rpcId: requestId }, content: [{ type: 'text', text: 'q' }] } },
    { type: 'assistant/message', seq: 4, data: { message: { id: `a-${sessionId}`, role: 'assistant', content: [{ type: 'text', text: answer }] } } },
    { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map((ev) => JSON.stringify(ev)).join('\n');
}

function seedNodes(entries: Array<{ id: string; title: string; sessionId?: string }>) {
  return decodeGraph({
    nodes: entries.map((entry, idx) => ({
      id: entry.id,
      position: { x: 100 + idx * 240, y: 120 },
      data: {
        kind: 'thought',
        question: entry.title,
        response: `${entry.title} response`,
        displayTitle: entry.title,
        ...(entry.sessionId ? { dshSessionId: entry.sessionId, dshTurnState: 'completed' } : {}),
      },
    })),
    edges: [],
  })!;
}

test('FloatingSubtitleBridge syncs Session & Canvas voice state, 3 themes, zh/en locale, pending Screen Ink count, and Runtime Host Approvals (including cua-app-access)', async () => {
  const clock = makeClock();
  const capHandle = createInMemoryDesktopCapabilitiesBridge({
    initialPrefs: {
      experimentalDesktopCapabilitiesEnabled: true,
      voiceListeningEnabled: true,
    },
  });
  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      capabilities: capHandle.bridge,
      permissions: capHandle.permissions,
      overlays: capHandle.overlays,
    },
  });
  const wb = createWorkbenchStore();
  const seeded = seedNodes([
    { id: 'n-base', title: '基线队列统计' },
    { id: 'n-outlier', title: '异常样本离群分支' },
  ]);
  wb.store.setState({
    ready: true,
    source: 'project',
    projectId: 'proj-sub',
    projectName: '肿瘤免疫灵敏度分析',
    phytoryWorkspaceId: 'ws-sub',
    locale: 'zh',
    theme: 'archival-light',
    nodes: seeded.nodes,
    edges: seeded.edges,
    history: emptyHistory(),
  });
  const inkStore = createScreenInkStore();
  const cuaStore = createCuaActivityStore();
  const sentTurns: Array<Record<string, unknown>> = [];
  let sessionApprovals: Array<Record<string, unknown>> = [];

  const orchestrator = createVoiceOrchestrator({
    clock,
    sessionTurnPort: {
      getSessionSnapshot: () => ({ sending: false, approvals: sessionApprovals as never }),
      sendTurn: async (input) => {
        sentTurns.push(input as unknown as Record<string, unknown>);
        return { ok: true, sessionId: input.sessionId ?? 'sess-1' } as never;
      },
      cancelTurn: async () => {},
    },
    resolveTurnContext: ({ sessionId, workspaceId, text }) => ({
      sessionId,
      workspaceId,
      displayPrompt: text,
      outgoingPrompt: text,
      agentPreset: 'standard',
      model: 'deepseek/deepseek-chat',
      screenInkAttachments: inkStore.consumePendingSnapshots(),
    }),
  });

  let muteStopCalls = 0;
  const bridge = createFloatingSubtitleBridge({
    orchestrator,
    inkStore,
    cuaStore,
    workbenchStore: wb,
    getSessionApprovals: () => sessionApprovals as never,
    onStopVoiceCapture: () => {
      muteStopCalls += 1;
      orchestrator.stopListening();
    },
  });
  bridge.setBoundSessionTitleResolver((sid) => (sid === 'sess-1' ? '主实验讨论会话' : '当前会话'));
  const stopBridge = bridge.start(env);

  try {
    // 1. Start Session listening + streaming partial caption -> synced to desktop overlay bridge
    orchestrator.startListening({ mode: 'session', sessionId: 'sess-1', workspaceId: 'ws-sub' });
    orchestrator.handlePartialTranscript('请帮我对比两组置信区间');

    const lastSync = capHandle.subtitleBarPayloads.at(-1);
    assert.equal(lastSync?.listening, true);
    assert.equal(lastSync?.mode, 'session');
    assert.equal(lastSync?.boundTargetLabel, '主实验讨论会话');
    assert.equal(lastSync?.partialText, '请帮我对比两组置信区间');
    assert.equal(lastSync?.theme, 'archival-light');
    assert.equal(lastSync?.locale, 'zh');

    // 2. Theme & locale changes propagate immediately to floating subtitle bar
    wb.store.getState().setTheme('command-dark');
    wb.store.getState().setLocale('en');
    const themedSync = capHandle.subtitleBarPayloads.at(-1);
    assert.equal(themedSync?.theme, 'command-dark');
    assert.equal(themedSync?.locale, 'en');

    // 3. Authoritative visibility event toggles `floatingVisible` (suppressing duplicate InlineVoiceBar)
    assert.equal(bridge.getSnapshot().floatingVisible, false);
    capHandle.emitSubtitleBarEvent({ type: 'visibility-changed', visible: true, reason: 'main-window-blurred' });
    assert.equal(bridge.getSnapshot().floatingVisible, true);
    capHandle.emitSubtitleBarEvent({ type: 'visibility-changed', visible: false, reason: 'main-window-focused' });
    assert.equal(bridge.getSnapshot().floatingVisible, false);

    // 4. Screen Ink snapshot captured while floating bar is open -> pendingInkCount synced -> voice final submits WITH snapshot
    inkStore.addPendingSnapshot(makeInkSnapshot('ink-sess-1'));
    assert.equal(capHandle.subtitleBarPayloads.at(-1)?.pendingInkCount, 1);

    await orchestrator.handleFinalTranscript('解释圈出来的 p 值差异');
    assert.equal(orchestrator.getSnapshot().phase, 'countdown_pending');
    // Click "Send now" from floating subtitle bar
    capHandle.emitSubtitleBarEvent({ type: 'action', action: { kind: 'send-now' } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(sentTurns.length, 1);
    assert.equal((sentTurns[0].screenInkAttachments as PendingScreenInkSnapshot[])?.length, 1);
    assert.equal((sentTurns[0].screenInkAttachments as PendingScreenInkSnapshot[])[0].snapshotId, 'ink-sess-1');
    assert.equal(inkStore.getSnapshot().pendingSnapshots.length, 0);

    // 5. Pending Runtime Host Approval (cua-app-access question) surfaces manual-only count & NEVER verbally approves
    sessionApprovals = [
      {
        kind: 'form',
        id: 'req-cua-1',
        toolName: 'cua-app-access',
        questions: [{ id: 'cua-app-access', prompt: 'Allow Zotero?' }],
      },
    ];
    const blockedRes = await orchestrator.handleFinalTranscript('同意授权');
    assert.equal(blockedRes.outcome, 'blocked_pending_approval');
    assert.equal(sentTurns.length, 1, 'verbal approval must NEVER dispatch a turn');
    const blockedSync = capHandle.subtitleBarPayloads.at(-1);
    assert.equal(blockedSync?.pendingApprovalCount, 1);
    assert.equal(blockedSync?.pendingApprovalIncludesCua, true);

    // 6. Mute action from floating subtitle bar halts active voice capture
    capHandle.emitSubtitleBarEvent({ type: 'action', action: { kind: 'mute-voice' } });
    assert.equal(muteStopCalls, 1);
    assert.equal(orchestrator.getSnapshot().listening, false);

    // 7. Global Emergency Pause-All immediately halts active voice listening too
    orchestrator.startListening({ mode: 'session', sessionId: 'sess-1', workspaceId: 'ws-sub' });
    assert.equal(orchestrator.getSnapshot().listening, true);
    await executeEmergencyPauseAllPerception({ env, cuaStore, reason: 'test-emergency' });
    assert.equal(orchestrator.getSnapshot().listening, false);
    assert.equal(muteStopCalls, 2);
  } finally {
    stopBridge();
    orchestrator.reset();
    wb.dispose();
    assert.equal(clock.pendingCount(), 0);
  }
});

test('Canvas Mode voice submission from floating subtitle bar supports target/action overrides AND attaches pending Screen Ink snapshot then clears overlay', async (t) => {
  const clock = makeClock();
  const capHandle = createInMemoryDesktopCapabilitiesBridge({
    initialPrefs: {
      experimentalDesktopCapabilitiesEnabled: true,
      voiceListeningEnabled: true,
    },
  });
  const desktopEnv = createInMemoryHostEnvironmentPort({
    desktop: {
      capabilities: capHandle.bridge,
      permissions: capHandle.permissions,
      overlays: capHandle.overlays,
    },
  });

  const seeded = seedNodes([
    { id: 'n-base', title: '基线样本统计', sessionId: 'sess-base' },
    { id: 'n-outlier', title: '异常样本离群分支', sessionId: 'sess-outlier' },
  ]);
  let sessionSeq = 0;
  const submittedAttachments: Array<readonly unknown[] | undefined> = [];

  const turnEnv = createTestCanvasTurnEnv({
    graph: {
      projectId: 'proj-canvas-ink',
      phytoryWorkspaceId: 'ws-canvas-ink',
      nodes: seeded.nodes,
      edges: seeded.edges,
    },
    host: {
      sessionLogs: {
        'sess-base': buildCompletedLog('sess-base', 'rpc-sess-base', '基线分析结果'),
        'sess-outlier': buildCompletedLog('sess-outlier', 'rpc-sess-outlier', '离群分析结果'),
      },
      onCreateSession: async () => {
        const sid = `sess-voice-new-${++sessionSeq}`;
        turnEnv.host.setSessionLog(sid, buildCompletedLog(sid, `rpc-${sid}`, `回答 ${sid}`));
        return sid;
      },
      onForkSession: async () => {
        const sid = `sess-voice-fork-${++sessionSeq}`;
        turnEnv.host.setSessionLog(sid, buildCompletedLog(sid, `rpc-${sid}`, `分叉回答 ${sid}`));
        return sid;
      },
      resolveRpcId: (sid) => `rpc-${sid}`,
    },
  });
  t.after(() => turnEnv.dispose());

  // Wrap host.observeSession to capture forwarded `options.attachments`
  const baseHost = turnEnv.host;
  const capturingHost = {
    ...baseHost,
    async observeSession(sessionId: string, listener: Parameters<typeof baseHost.observeSession>[1]) {
      const obs = await baseHost.observeSession(sessionId, listener);
      return {
        ...obs,
        async submit(text: string, beforePrompt: (reqId: string) => Promise<void>, task?: never, materials?: never[], options?: Record<string, unknown>) {
          submittedAttachments.push(options?.attachments as readonly unknown[] | undefined);
          return obs.submit(text, beforePrompt, task, materials, options);
        },
      };
    },
  };

  turnEnv.store.store.setState({
    projectName: '队列对比分析画布',
    locale: 'zh',
    theme: 'precision-dark',
  });

  const inkStore = createScreenInkStore();
  const orchestrator = createVoiceOrchestrator({ clock });
  const unbindCanvas = bindCanvasVoiceToOrchestrator(orchestrator, {
    ...turnEnv.deps,
    host: capturingHost,
    inkStore,
    env: desktopEnv,
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          ok: true,
          tier: 'fast_decision',
          driver: 'decisions',
          reasonCode: 'matched_node',
          decision: {
            command: 'followup_node',
            targetNodeId: 'n-base',
            highImpact: false,
            reasonCode: 'matched_node',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch,
  });

  const bridge = createFloatingSubtitleBridge({
    orchestrator,
    inkStore,
    workbenchStore: turnEnv.store,
  });
  const stopBridge = bridge.start(desktopEnv);

  try {
    orchestrator.startListening({ mode: 'canvas', sessionId: null, workspaceId: 'ws-canvas-ink' });
    // User completes Screen Ink circling while main window is blurred
    inkStore.addPendingSnapshot(makeInkSnapshot('ink-canvas-99'));

    // Final voice utterance routes to n-base -> enters 1.2s countdown synced to floating bar
    const routed = await orchestrator.handleFinalTranscript('结合我圈出的曲线重算敏感性');
    assert.equal(routed.outcome, 'scheduled_countdown');
    const countdownSync = capHandle.subtitleBarPayloads.at(-1);
    assert.equal(countdownSync?.mode, 'canvas');
    assert.equal(countdownSync?.phase, 'countdown_pending');
    assert.equal(countdownSync?.pendingInkCount, 1);
    assert.equal((countdownSync?.countdownAction as { targetNodeId?: string })?.targetNodeId, 'n-base');
    assert.equal((countdownSync?.canvasTargets as Array<{ nodeId: string }>)?.length, 2);

    // User switches target node right on the floating subtitle bar (`override-target-node` -> n-outlier)
    capHandle.emitSubtitleBarEvent({
      type: 'action',
      action: { kind: 'override-target-node', nodeId: 'n-outlier' },
    });
    assert.equal(orchestrator.getSnapshot().countdownAction?.targetNodeId, 'n-outlier');
    assert.equal(orchestrator.getSnapshot().countdownAction?.targetLabel, '异常样本离群分支');

    // User clicks "Run now" on floating subtitle bar -> dispatches follow-up onto n-outlier WITH Screen Ink attachment and clears Screen Ink!
    capHandle.emitSubtitleBarEvent({ type: 'action', action: { kind: 'send-now' } });
    await new Promise((resolve) => setTimeout(resolve, 40));

    assert.equal(submittedAttachments.length, 1, 'Canvas Mode voice turn must submit to host');
    assert.equal(submittedAttachments[0]?.length, 1, 'Screen Ink composite snapshot must attach to Canvas Mode voice turn');
    assert.equal(inkStore.getSnapshot().pendingSnapshots.length, 0, 'Pending Screen Ink snapshots consumed on submit');
    assert.equal(
      capHandle.screenInkPayloads.some((p) => p.action === 'clear'),
      true,
      'Screen Ink overlay cleared after Canvas Mode voice submission',
    );
  } finally {
    stopBridge();
    unbindCanvas();
    orchestrator.reset();
    assert.equal(clock.pendingCount(), 0);
  }
});

test('Direct executeCanvasVoiceAction preserves pending Screen Ink snapshots if canvas write is blocked', async () => {
  const wb = createWorkbenchStore();
  const seeded = seedNodes([{ id: 'n-1', title: '测试节点' }]);
  wb.store.setState({
    ready: true,
    source: 'project',
    projectId: 'proj-err',
    projectName: '错误恢复画布',
    phytoryWorkspaceId: 'ws-err',
    nodes: seeded.nodes,
    edges: seeded.edges,
    history: emptyHistory(),
  });
  const inkStore = createScreenInkStore();
  inkStore.addPendingSnapshot(makeInkSnapshot('ink-restore-1'));

  const routed = await routeCanvasVoiceUtterance(
    { utterance: '基于圈图新建思维分析' },
    { store: wb },
  );

    // Force read-only so writeGuard blocks cleanly without losing the pending ink snapshot
  try {
    wb.store.setState({ readOnly: true });
    const res = await executeCanvasVoiceAction(routed.pendingAction, {
      store: wb,
      inkStore,
    });
    assert.equal(res.ok, false);
    assert.equal(inkStore.getSnapshot().pendingSnapshots.length, 1, 'blocked canvas write must preserve pending Screen Ink snapshot');
    assert.equal(inkStore.getSnapshot().pendingSnapshots[0].snapshotId, 'ink-restore-1');
  } finally {
    wb.dispose();
  }
});

test('FloatingSubtitleBridge supports availableSessions + switch-session action and skips idle workbench store ticks', () => {
  const capHandle = createInMemoryDesktopCapabilitiesBridge({
    initialPrefs: {
      experimentalDesktopCapabilitiesEnabled: true,
      voiceListeningEnabled: true,
    },
  });
  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      capabilities: capHandle.bridge,
      permissions: capHandle.permissions,
      overlays: capHandle.overlays,
    },
  });
  const wb = createWorkbenchStore();
  wb.store.setState({
    ready: true,
    source: 'project',
    projectId: 'proj-idle',
    projectName: '空闲画布',
    nodes: seedNodes([{ id: 'n-1', title: '节点一' }]).nodes,
    edges: [],
    history: emptyHistory(),
  });
  const orchestrator = createVoiceOrchestrator();
  const switchedSessions: string[] = [];
  const bridge = createFloatingSubtitleBridge({
    orchestrator,
    workbenchStore: wb,
  });
  const stopBridge = bridge.start(env);

  try {
    // 1. Idle perf guard: unrelated wb.store mutations while voice is NOT listening must NOT trigger syncSubtitleBar!
    const syncCountBeforeIdleTicks = capHandle.subtitleBarPayloads.length;
    wb.store.setState({ selectedId: 'n-1' });
    wb.store.setState({ projectName: '重命名空闲画布' });
    assert.equal(
      capHandle.subtitleBarPayloads.length,
      syncCountBeforeIdleTicks,
      'idle workbench store mutations must not build/sync floating subtitle payloads',
    );

    // 2. Session target switching via availableSessions + switch-session action
    bridge.setAvailableSessions([
      { id: 'sess-alpha', title: '主实验讨论' },
      { id: 'sess-beta', title: '对照灵敏度' },
    ]);
    bridge.setSessionSwitchHandler((sid) => switchedSessions.push(sid));
    orchestrator.startListening({ mode: 'session', sessionId: 'sess-alpha', workspaceId: 'ws-1' });

    const synced = capHandle.subtitleBarPayloads.at(-1);
    assert.equal(synced?.boundTargetLabel, '主实验讨论');
    assert.deepEqual(synced?.availableSessions, [
      { id: 'sess-alpha', title: '主实验讨论' },
      { id: 'sess-beta', title: '对照灵敏度' },
    ]);

    capHandle.emitSubtitleBarEvent({
      type: 'action',
      action: { kind: 'switch-session', sessionId: 'sess-beta' },
    });
    assert.equal(orchestrator.getSnapshot().boundSessionId, 'sess-beta');
    assert.deepEqual(switchedSessions, ['sess-beta']);
    assert.equal(capHandle.subtitleBarPayloads.at(-1)?.boundTargetLabel, '对照灵敏度');
  } finally {
    stopBridge();
    orchestrator.reset();
    wb.dispose();
  }
});
