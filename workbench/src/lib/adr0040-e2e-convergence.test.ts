import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveScreenInkPalette } from '../../../packages/workbench-protocols/src/screen-ink-contract.mjs';
import { createWorkbenchStore } from '../store.ts';
import { bindCanvasVoiceToOrchestrator } from './canvas-voice-router.ts';
import { createCuaActivityStore } from './cua-activity-slice.ts';
import { createFloatingSubtitleBridge } from './floating-subtitle-bridge.ts';
import type { HostCuaBridge } from './host-bridge.ts';
import {
  createInMemoryDesktopCapabilitiesBridge,
  createInMemoryHostEnvironmentPort,
} from './host-environment-port.ts';
import { executeEmergencyPauseAllPerception } from './perception-emergency-stop.ts';
import { createScreenInkStore, type PendingScreenInkSnapshot } from './screen-ink-store.ts';
import { createInMemoryHostTurnPort } from './host-turn-runtime.ts';
import { createSessionStageStore } from './session-stage-store.ts';
import { createSessionTurnRegistry } from './session-turn-registry.ts';
import { createTestCanvasTurnEnv } from './test-adapters.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';
import { createVoiceOrchestrator } from './voice-orchestrator-store.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));

const FORBIDDEN_GLOSSARY_TERMS = [
  '全双工语音通话',
  '后台常驻听写',
  '半句抢跑',
  '语音口头放行',
  '全局鼠键接管',
  '无确认 CUA',
  '自动点屏幕',
  'Computer Memory',
  '全盘后台录屏',
  '工作区历史',
  '全屏涂鸦板',
  '永久桌面贴纸',
  '截屏编辑器',
  '画布预测',
  '动作预测',
  '引用芯片',
  '引用标签条',
  '筹码',
  '二次确认',
  '前置执行弹窗',
  '通用确认框',
  '备忘节点',
  '自由便条',
  '全部工作区',
  '工作区视角',
  '大屏专属皮肤',
  'modelDirectory',
  'vadModelPath',
];

interface ConvergenceUiHarness {
  renderAllAdr0040Surfaces: (locale: 'zh' | 'en') => Record<string, string>;
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const uiHarnessPromise = (async () => {
  const harness = await loadTsxHarness<ConvergenceUiHarness>({
    resolveDir: LIB_DIR,
    sourcefile: 'adr0040-convergence-ui-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { InlineVoiceBar } from '../components/InlineVoiceBar.tsx';
      import { PerceptionControlPopover } from '../components/PerceptionControlPopover.tsx';
      import { ScreenInkAttachmentChips } from '../components/ScreenInkAttachmentChips.tsx';
      import { DesktopCapabilitiesSection } from '../evidence/settings/DesktopCapabilitiesSection.tsx';
      import { DesktopTimelineMemorySection } from '../evidence/settings/DesktopTimelineMemorySection.tsx';
      import { VoiceModelSettingsSection } from '../evidence/settings/VoiceModelSettingsSection.tsx';
      import {
        createInMemoryDesktopCapabilitiesBridge,
        createInMemoryHostEnvironmentPort,
      } from './host-environment-port.ts';

      export function renderAllAdr0040Surfaces(locale: 'zh' | 'en'): Record<string, string> {
        const cap = createInMemoryDesktopCapabilitiesBridge({
          initialPrefs: {
            experimentalDesktopCapabilitiesEnabled: true,
            voiceListeningEnabled: true,
            timelineMemoryEnabled: true,
            cuaEnabled: true,
            timelineAppWhitelist: ['Zotero'],
          },
        });
        const env = createInMemoryHostEnvironmentPort({
          desktop: {
            capabilities: cap.bridge,
            permissions: cap.permissions,
            overlays: cap.overlays,
          },
        });
        const capSnap = cap.getSnapshotSync();
        const desktopCapsHtml = renderToStaticMarkup(
          React.createElement(DesktopCapabilitiesSection, {
            locale,
            env,
            initialSnapshot: capSnap,
          }),
        );
        const timelineHtml = renderToStaticMarkup(
          React.createElement(DesktopTimelineMemorySection, {
            locale,
            env,
            initialStatus: {
              enabled: true,
              capturing: true,
              paused: false,
              safeMode: false,
              retentionDays: 7,
              maxBytes: 2 * 1024 * 1024 * 1024,
              whitelist: ['Zotero'],
              platform: 'darwin',
              privateDir: '/tmp/phytory-private',
              stats: { entryCount: 3, keyframeCount: 1, totalBytes: 4096, apps: [{ appName: 'Zotero', count: 3 }] },
            },
          }),
        );
        const voiceModelHtml = renderToStaticMarkup(
          React.createElement(VoiceModelSettingsSection, {
            locale,
            env,
            initialState: {
              micStatus: 'denied',
              canOpenMicSettings: true,
              provider: 'sensevoice-local',
              submitMode: 'auto-countdown',
              downloadSource: null,
              offlineModelDirectory: '',
              offlineVadModelPath: '',
              busy: false,
              error: null,
              runtimeStatus: {
                enabled: true,
                activeProvider: 'sensevoice-local',
                configuredProvider: 'sensevoice-local',
                language: 'auto',
                downloadSources: ['https://huggingface.co'],
                preferredDownloadSource: null,
                offlinePaths: { modelDirectory: null, vadModelPath: null },
                preparation: {
                  phase: 'unprepared',
                  step: null,
                  resource: null,
                  completedBytes: 0,
                  totalBytes: 0,
                  downloadSources: ['https://huggingface.co'],
                  selectedSource: null,
                  offlineImported: false,
                  error: null,
                  downloadFailure: null,
                },
                providers: [],
                activeStreamsCount: 0,
                tts: { enabled: false, speaking: false, providerId: null, voice: null, seamReady: true },
              },
            },
          }),
        );
        const popoverHtml = renderToStaticMarkup(
          React.createElement(PerceptionControlPopover, {
            locale,
            route: 'canvas',
            readOnly: false,
            bindingTargetLabel: '主画布',
            env,
            initialCapabilitiesSnapshot: capSnap,
            initialOpen: true,
          }),
        );
        const inlineVoiceHtml = renderToStaticMarkup(
          React.createElement(InlineVoiceBar, {
            locale,
            boundSessionTitle: '统计实验',
            micPermissionDenied: true,
            snapshot: {
              listening: true,
              mode: 'canvas',
              phase: 'countdown_pending',
              submitMode: 'auto-countdown',
              boundSessionId: 'sess-1',
              boundWorkspaceId: 'ws-1',
              providerId: 'sensevoice-local',
              partialText: '删除当前节点',
              finalText: '删除当前节点',
              countdownAction: {
                id: 'cd-1',
                kind: 'delete_node',
                label: locale === 'en' ? 'Delete node' : '删除节点',
                targetLabel: '实验方案：草案',
                targetNodeId: 'n1',
                text: '删除当前节点',
                highImpact: true,
              },
              countdownTotalMs: 1200,
              countdownRemainingMs: 900,
              countdownStartedAt: 1000,
              softPaused: true,
              interruptNotice: { sessionId: 'sess-1', at: 1000, reason: 'voice-barge-in' },
              approvalBlockedNotice: {
                sessionId: 'sess-1',
                at: 1000,
                approvalCount: 1,
                includesCuaAppAccess: true,
                verbalApprovalAttempt: true,
              },
              error: null,
            },
            onToggleListening: () => {},
            onCancelCountdown: () => {},
            onSendNow: () => {},
            onToggleSubmitMode: () => {},
            onDismissNotices: () => {},
          }),
        );
        const inkChipsHtml = renderToStaticMarkup(
          React.createElement(ScreenInkAttachmentChips, {
            locale,
            snapshots: [{
              kind: 'screen-ink-snapshot',
              snapshotId: 'snap-1',
              source: 'user-capture',
              apps: ['Zotero'],
              capturedAt: '2026-12-20T00:00:00.000Z',
              mediaType: 'image/png',
              width: 800,
              height: 600,
              bytes: 1024,
              strokeCount: 2,
              dataBase64: 'iVBORw0KGgo=',
            }],
            onRemove: () => {},
          }),
        );
        return {
          desktopCapsHtml,
          timelineHtml,
          voiceModelHtml,
          popoverHtml,
          inlineVoiceHtml,
          inkChipsHtml,
        };
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

function makeSampleSnapshot(id = 'ink-conv-1'): PendingScreenInkSnapshot {
  return Object.freeze({
    kind: 'screen-ink-snapshot',
    snapshotId: id,
    source: 'user-capture',
    apps: ['Zotero'],
    capturedAt: '2026-12-20T01:00:00.000Z',
    mediaType: 'image/png',
    width: 1280,
    height: 720,
    bytes: 2048,
    strokeCount: 2,
    dataBase64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'),
  });
}

function makeFakeCuaBridge() {
  let allowedApps = [{ id: 'app-zotero', name: 'Zotero', executablePath: '/Applications/Zotero.app' }];
  let activeApps: Array<{
    sessionId: string;
    appId: string;
    appName: string;
    status: 'running' | 'inactive';
    lastUsedAt: number;
  }> = [{
    sessionId: 'sess-cua-1',
    appId: 'app-zotero',
    appName: 'Zotero',
    status: 'running',
    lastUsedAt: Date.now(),
  }];
  const listeners = new Set<() => void>();
  const emit = () => { for (const fn of [...listeners]) fn(); };
  const bridge: HostCuaBridge = {
    getSnapshot: () => ({
      available: true,
      blockSystemInput: true,
      systemInputWritable: false,
      activeApps: [...activeApps],
      pendingApprovals: [],
      allowedApps: [...allowedApps],
      blockedApps: [],
      persistentAvailable: true,
      systemStatus: { platform: 'darwin', accessibility: true, screenRecording: true },
      loading: false,
      error: null,
    }),
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    refresh: async () => bridge.getSnapshot(),
    revoke: async (id) => {
      allowedApps = allowedApps.filter((a) => a.id !== id);
      activeApps = activeApps.map((a) => (a.appId === id ? { ...a, status: 'inactive' as const } : a));
      emit();
      return { ok: true, revokedIds: [id] };
    },
    revokeAll: async () => {
      const ids = [...new Set([...allowedApps.map((a) => a.id), ...activeApps.map((a) => a.appId)])];
      allowedApps = [];
      activeApps = activeApps.map((a) => ({ ...a, status: 'inactive' as const }));
      emit();
      return { ok: true, revokedIds: ids, failedIds: [] };
    },
    openSettings: async () => true,
    requestPermission: async () => ({ platform: 'darwin', accessibility: true, screenRecording: true }),
    watchSessionApps: () => () => {},
  };
  return bridge;
}

test('ADR-0040 terminology & theme convergence: zero GLOSSARY _Avoid_ terms or internal key leaks across all zh/en UI surfaces and 3 workbench themes', async () => {
  const ui = await uiHarnessPromise;
  for (const locale of ['zh', 'en'] as const) {
    const surfaces = ui.renderAllAdr0040Surfaces(locale);
    for (const [name, html] of Object.entries(surfaces)) {
      for (const forbidden of FORBIDDEN_GLOSSARY_TERMS) {
        assert.equal(
          html.includes(forbidden),
          false,
          `Forbidden GLOSSARY term or internal key "${forbidden}" leaked in ${name} (${locale})`,
        );
      }
    }
    if (locale === 'zh') {
      assert.match(surfaces.desktopCapsHtml, /语音口头批准/);
      assert.match(surfaces.inlineVoiceHtml, /语音口头批准/);
    }
  }

  const subtitleBarViewMod = (await import(
    new URL('../../../apps/desktop/shell/subtitle-bar-view.mjs', import.meta.url).href
  )) as {
    buildSubtitleBarViewModel: (input: Record<string, unknown>) => {
      theme: string;
      locale: string;
      approvalAlertText: string;
    };
  };

  for (const theme of ['archival-light', 'precision-dark', 'command-dark'] as const) {
    const palette = resolveScreenInkPalette(theme);
    assert.ok(palette.accent && palette.toolbarBg && palette.toolbarInk);
    for (const locale of ['zh', 'en'] as const) {
      const vm = subtitleBarViewMod.buildSubtitleBarViewModel({
        listening: true,
        mode: 'session',
        phase: 'listening_partial',
        partialText: '测试字幕',
        pendingApprovalCount: 1,
        pendingApprovalIncludesCua: true,
        theme,
        locale,
      });
      assert.equal(vm.theme, theme);
      assert.equal(vm.locale, locale);
      for (const forbidden of FORBIDDEN_GLOSSARY_TERMS) {
        assert.equal(
          vm.approvalAlertText.includes(forbidden),
          false,
          `Forbidden term "${forbidden}" leaked in subtitle-bar-view (${locale}, ${theme})`,
        );
      }
      if (locale === 'zh') {
        assert.match(vm.approvalAlertText, /语音口头批准/);
      }
    }
  }
});

test('ADR-0040 cross-surface convergence: emergency stop synchronously resets Screen Ink store, halts voice countdown, hides floating subtitle bar, and revokes CUA', async (t) => {
  const cap = createInMemoryDesktopCapabilitiesBridge({
    initialPrefs: {
      experimentalDesktopCapabilitiesEnabled: true,
      voiceListeningEnabled: true,
      timelineMemoryEnabled: true,
      cuaEnabled: true,
    },
  });
  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      capabilities: cap.bridge,
      permissions: cap.permissions,
      overlays: cap.overlays,
    },
  });

  const wb = createWorkbenchStore();
  t.after(() => wb.dispose());
  const orchestrator = createVoiceOrchestrator({ countdownMs: 1200 });
  const inkStore = createScreenInkStore();
  const cuaStore = createCuaActivityStore({ getHostCuaBridge: () => makeFakeCuaBridge() });
  const floatingBridge = createFloatingSubtitleBridge({
    orchestrator,
    inkStore,
    cuaStore,
    workbenchStore: wb,
  });

  await cuaStore.refresh();
  const stopInk = inkStore.startDesktopBridgeSubscription(env);
  const stopFloating = floatingBridge.start(env);

  try {
    orchestrator.startListening({ mode: 'session', sessionId: 'sess-1', workspaceId: 'ws-1' });
    orchestrator.handleFinalTranscript('等待提交的语音指令');
    assert.equal(orchestrator.getSnapshot().phase, 'countdown_pending');

    cap.emitScreenInkEvent({ type: 'state-changed', mode: 'capture' });
    assert.equal(inkStore.getSnapshot().activeMode, 'capture');

    cap.emitSubtitleBarEvent({ type: 'visibility-changed', visible: true, reason: 'main-window-blurred' });
    assert.equal(floatingBridge.getSnapshot().floatingVisible, true);

    const cancelledSessions: string[] = [];
    const result = await executeEmergencyPauseAllPerception({
      env,
      cuaStore,
      cancelSession: async (sid) => { cancelledSessions.push(sid); },
      reason: 'e2e-convergence',
    });

    assert.equal(result.capabilitiesPaused, true);
    assert.equal(result.screenInkCleared, true);
    assert.equal(result.subtitleHidden, true);
    assert.deepEqual(result.cuaRevokedAppIds, ['app-zotero']);
    assert.deepEqual(cancelledSessions, ['sess-cua-1']);

    assert.equal(orchestrator.getSnapshot().listening, false);
    assert.equal(orchestrator.getSnapshot().phase, 'idle');
    assert.equal(orchestrator.getSnapshot().countdownAction, null);
    assert.equal(floatingBridge.getSnapshot().floatingVisible, false);
    assert.equal(inkStore.getSnapshot().activeMode, 'idle', 'screenInkStore must synchronously return to idle on emergency stop');
    assert.equal(cuaStore.getSnapshot().allowedApps.length, 0);
  } finally {
    stopFloating();
    stopInk();
    orchestrator.reset();
  }
});

test('ADR-0040 dual-mode convergence: Screen Ink snapshot syncs to Floating Subtitle Bar and attaches cleanly across both Canvas Mode and Session Mode voice turns', async (t) => {
  const cap = createInMemoryDesktopCapabilitiesBridge({
    initialPrefs: {
      experimentalDesktopCapabilitiesEnabled: true,
      voiceListeningEnabled: true,
    },
  });
  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      capabilities: cap.bridge,
      permissions: cap.permissions,
      overlays: cap.overlays,
    },
  });

  const buildCompletedLog = (sid: string, rpcId: string, answer: string) => [
    { type: 'session', seq: 1, id: sid, cwd: '/tmp/ws-conv' },
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: `u-${sid}`, source: { kind: 'user', rpcId }, content: [{ type: 'text', text: '分析圈出的异常波形' }] } },
    { type: 'assistant/message', seq: 4, data: { message: { id: `a-${sid}`, role: 'assistant', content: [{ type: 'text', text: answer }] } } },
    { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
  ].map((ev) => JSON.stringify(ev)).join('\n');

  let canvasSeq = 0;
  const canvasEnv = createTestCanvasTurnEnv({
    graph: {
      projectId: 'proj-conv-1',
      phytoryWorkspaceId: 'ws-conv',
      nodes: [],
      edges: [],
    },
    host: {
      onCreateSession: async () => {
        const sid = `sess-canvas-ink-${++canvasSeq}`;
        canvasEnv.host.setSessionLog(sid, buildCompletedLog(sid, `rpc-${sid}`, '已根据圈选快照定位异常波峰。'));
        return sid;
      },
      resolveRpcId: (sid) => `rpc-${sid}`,
    },
  });
  t.after(() => canvasEnv.dispose());
  canvasEnv.store.store.setState({ projectName: '跨面联调画布' });

  const turnPort = createInMemoryHostTurnPort({
    sessionMeta: {
      'sess-live-1': { id: 'sess-live-1', title: '实时会话', cwd: '/tmp/ws-conv', createdAt: null, mtime: null, seq: null, live: true },
    },
    resolveRpcId: () => 'rpc-live-1',
  });
  const turnRegistry = createSessionTurnRegistry({
    host: turnPort,
    stageStore: createSessionStageStore(),
    getActiveSelectedSessionId: () => 'sess-live-1',
  });
  t.after(() => {
    void turnRegistry.cancelTurn('sess-live-1');
    turnRegistry.reset();
  });
  const orchestrator = createVoiceOrchestrator({
    countdownMs: 1200,
    sessionTurnPort: turnRegistry,
  });
  const inkStore = createScreenInkStore();
  const cuaStore = createCuaActivityStore({ getHostCuaBridge: () => null });
  const floatingBridge = createFloatingSubtitleBridge({
    orchestrator,
    inkStore,
    cuaStore,
    workbenchStore: canvasEnv.store,
    getSessionApprovals: (sid) => turnRegistry.getSessionSnapshot(sid).approvals,
    subscribeSessionTurns: (listener) => turnRegistry.subscribe(listener),
  });

  const stopInk = inkStore.startDesktopBridgeSubscription(env);
  const stopFloating = floatingBridge.start(env);
  const unbindCanvas = bindCanvasVoiceToOrchestrator(orchestrator, {
    ...canvasEnv.deps,
    inkStore,
    env,
    fetchImpl: (async () => new Response(JSON.stringify({
      ok: true,
      tier: 'fast_decision',
      driver: 'decisions',
      model: 'fast-test',
      reasonCode: 'ok',
      durationMs: 12,
      decision: {
        command: 'create_thought',
        targetNodeId: null,
        highImpact: false,
        reasonCode: 'fast_decision',
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch,
  });

  try {
    // 1. Capture Screen Ink snapshot -> floating subtitle bar sync reflects pendingInkCount = 1
    orchestrator.startListening({ mode: 'canvas', sessionId: null, workspaceId: 'ws-conv' });
    cap.emitScreenInkEvent({ type: 'snapshot-captured', snapshot: makeSampleSnapshot('ink-canvas-1') });
    assert.equal(inkStore.getSnapshot().pendingSnapshots.length, 1);
    assert.equal(cap.subtitleBarPayloads.at(-1)?.pendingInkCount, 1);

    // 2. Canvas Mode final utterance -> enters 1.2s countdown -> floating bar 'send-now' commits with attached ink snapshot
    await orchestrator.handleFinalTranscript('分析圈出的异常波形');
    assert.equal(orchestrator.getSnapshot().phase, 'countdown_pending');
    assert.equal(cap.subtitleBarPayloads.at(-1)?.phase, 'countdown_pending');

    cap.emitSubtitleBarEvent({ type: 'action', action: { kind: 'send-now' } });
    // Wait for async canvas execution + settle
    for (let i = 0; i < 40 && canvasEnv.host.submittedPrompts.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 15));
    }

    assert.equal(inkStore.getSnapshot().pendingSnapshots.length, 0, 'canvas voice submit must consume pending ink snapshot');
    assert.equal(cap.subtitleBarPayloads.at(-1)?.pendingInkCount, 0);
    assert.equal(
      cap.screenInkPayloads.some((p) => p.action === 'clear' && p.reason === 'voice-submitted'),
      true,
      'canvas voice submit must clear screen ink overlay',
    );
    assert.ok(canvasEnv.store.store.getState().nodes.length >= 1, 'canvas create_thought must create a Thought Node');
    assert.equal(canvasEnv.host.submittedPrompts.length, 1);
    const submittedOpts = canvasEnv.host.submittedPrompts[0].options as { attachments?: unknown[] } | undefined;
    assert.equal(submittedOpts?.attachments?.length, 1);

    // 3. Session Mode: partial transcript never dispatches; verbal approval blocked when Runtime Host Approval pending
    unbindCanvas();
    orchestrator.stopListening();
    const dispatchedSessionPrompts: Array<{ text: string; inkCount: number }> = [];
    orchestrator.setTurnContextResolver(({ sessionId, text }) => {
      const ink = inkStore.consumePendingSnapshots();
      dispatchedSessionPrompts.push({ text, inkCount: ink.length });
      return {
        sessionId: sessionId ?? 'sess-live-1',
        workspaceId: 'ws-conv',
        displayPrompt: text,
        outgoingPrompt: text,
        agentPreset: 'standard',
        model: 'harness/agent',
        cwd: '/tmp/ws-conv',
        ...(ink.length > 0 ? { screenInkAttachments: ink } : {}),
      };
    });

    orchestrator.startListening({ mode: 'session', sessionId: 'sess-live-1', workspaceId: 'ws-conv' });
    orchestrator.handlePartialTranscript('只说了一半的话');
    assert.equal(dispatchedSessionPrompts.length, 0, 'partial transcript must never trigger dispatch');

    // Attach pending approval on sess-live-1 -> verbal "允许" must NEVER approve or dispatch
    const pendingTurn = turnRegistry.sendTurn({
      sessionId: 'sess-live-1',
      workspaceId: 'ws-conv',
      displayPrompt: '查看外部软件曲线',
      outgoingPrompt: '查看外部软件曲线',
      agentPreset: 'standard',
      model: 'harness/agent',
      cwd: '/tmp/ws-conv',
      pollDelayMs: () => 25,
    });
    await new Promise((r) => setTimeout(r, 10));
    turnPort.emitSnapshot('sess-live-1', {
      openState: 'open',
      running: true,
      removed: false,
      error: null,
      interaction: {
        key: 'apr-cua-conv',
        kind: 'question',
        sessionId: 'sess-live-1',
        toolName: 'cua_run_code',
        callId: 'call-conv-1',
        reason: 'Allow Phytory to control Preview?',
        answerable: true,
        questions: [{ id: 'cua-app-access', question: 'Allow Preview?', options: [{ label: 'Allow' }, { label: 'Deny' }] }],
      },
    } as never);
    await orchestrator.handleFinalTranscript('允许');
    assert.equal(orchestrator.getSnapshot().approvalBlockedNotice !== null, true);
    assert.equal(dispatchedSessionPrompts.length, 0, 'verbal approval must never dispatch or confirm approval');
    assert.equal(cap.subtitleBarPayloads.at(-1)?.pendingApprovalIncludesCua, true);
    turnPort.setSessionLog('sess-live-1', buildCompletedLog('sess-live-1', 'rpc-live-1', '已处理完成。'));
    turnPort.emitSnapshot('sess-live-1', { openState: 'open', running: false, removed: false, error: null, interaction: null } as never);
    await pendingTurn;
  } finally {
    unbindCanvas();
    stopFloating();
    stopInk();
    orchestrator.reset();
  }
});
