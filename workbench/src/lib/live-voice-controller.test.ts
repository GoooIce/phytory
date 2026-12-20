import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkbenchStore } from '../store.ts';
import { createFloatingSubtitleBridge } from './floating-subtitle-bridge.ts';
import {
  createInMemoryDesktopCapabilitiesBridge,
  createInMemoryHostEnvironmentPort,
} from './host-environment-port.ts';
import { createLiveVoiceController } from './live-voice-controller.ts';
import { createScreenInkStore, type PendingScreenInkSnapshot } from './screen-ink-store.ts';
import { createVoiceOrchestrator } from './voice-orchestrator-store.ts';
import type { VoiceHostClient, VoiceStreamServerEvent } from './voice-stream-client.ts';

function makeInkSnapshot(id = 'ink-voice-auto-1'): PendingScreenInkSnapshot {
  return Object.freeze({
    kind: 'screen-ink-snapshot',
    snapshotId: id,
    source: 'user-capture',
    apps: Object.freeze(['Preview']),
    capturedAt: '2026-12-20T04:00:00.000Z',
    mediaType: 'image/png',
    width: 640,
    height: 480,
    bytes: 512,
    strokeCount: 2,
    dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  });
}

test('createLiveVoiceController starts/stops real capture with configured ASR provider, survives route switches, syncs voiceSubmitMode bidirectionally, and auto-commits active Screen Ink', async () => {
  const wb = createWorkbenchStore();
  wb.store.setState({
    ready: true,
    route: 'session',
    sessionModeSessionId: 'sess-1',
    sessionModeWorkspaceId: 'ws-1',
    phytoryWorkspaceId: 'ws-canvas-1',
    locale: 'zh',
  });

  const cap = createInMemoryDesktopCapabilitiesBridge({
    initialPrefs: {
      experimentalDesktopCapabilitiesEnabled: true,
      voiceListeningEnabled: false,
      voiceAsrProvider: 'deepseek-asr',
      voiceSubmitMode: 'auto-countdown',
    },
  });
  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      capabilities: cap.bridge,
      permissions: {
        getMediaStatus: async () => ({ microphone: 'granted', screen: 'granted' }),
        openSystemSettings: async () => true,
      },
      overlays: {
        ...cap.overlays,
        dispatchScreenInk: async (payload) => {
          const ok = await cap.overlays.dispatchScreenInk!(payload);
          if (payload.action === 'commit-active-capture') {
            queueMicrotask(() => {
              cap.emitScreenInkEvent({ type: 'snapshot-captured', snapshot: makeInkSnapshot('ink-auto-commit-77') });
            });
          }
          return ok;
        },
      },
    },
  });

  const startedProviders: Array<string | undefined> = [];
  const stoppedStreams: string[] = [];
  let audioStartCount = 0;
  let audioStopCount = 0;
  let pushEvent: ((ev: VoiceStreamServerEvent) => void) | null = null;

  const hostClient: VoiceHostClient = {
    async fetchStatus() { throw new Error('unused'); },
    async startPreparation() { return { ok: true }; },
    async cancelPreparation() { return { ok: true, cancelled: true }; },
    async configure() { return { ok: true }; },
    async startStreamSession(input) {
      startedProviders.push(input?.provider);
      return {
        ok: true,
        streamId: `vs-unified-${startedProviders.length}`,
        providerId: input?.provider === 'deepseek-asr' ? 'deepseek-asr' : 'sensevoice-local',
        mode: input?.provider === 'deepseek-asr' ? 'cloud-asr' : 'local-streaming',
      };
    },
    async sendPcm16Chunk() {},
    async flushStream() {},
    async stopStream(sid) { stoppedStreams.push(sid); },
    subscribeStreamEvents(_sid, onEvent) {
      pushEvent = onEvent;
      return () => { pushEvent = null; };
    },
  };

  const sentTurns: Array<Record<string, unknown>> = [];
  const inkStore = createScreenInkStore();
  const stopInkSub = inkStore.startDesktopBridgeSubscription(env);

  const orchestrator = createVoiceOrchestrator({
    countdownMs: 1200,
    sessionTurnPort: {
      getSessionSnapshot: () => ({ sending: false, approvals: [] }),
      sendTurn: async (input) => {
        sentTurns.push(input as unknown as Record<string, unknown>);
        return { ok: true, sessionId: input.sessionId ?? 'sess-1' };
      },
      cancelTurn: async () => {},
    },
    resolveTurnContext: ({ sessionId, workspaceId, text }) => ({
      sessionId,
      workspaceId,
      displayPrompt: text,
      outgoingPrompt: text,
      agentPreset: 'standard',
      model: 'harness/agent',
      screenInkAttachments: inkStore.consumePendingSnapshots(),
    }),
  });
  const subtitleBridge = createFloatingSubtitleBridge({
    orchestrator,
    inkStore,
    workbenchStore: wb,
  });
  const stopSubtitle = subtitleBridge.start(env);

  const controller = createLiveVoiceController({
    orchestrator,
    inkStore,
    subtitleBridge,
    workbenchStore: wb,
    hostClient,
    audioCaptureFactory: async () => {
      audioStartCount += 1;
      return {
        stop() { audioStopCount += 1; },
      };
    },
  });
  const stopController = controller.start(env);

  try {
    // 1. Enabling voice from popover/menu starts REAL mic capture and passes configured ASR provider ('deepseek-asr')
    const res = await controller.setVoiceListeningEnabled(true);
    assert.equal(res.ok, true);
    assert.equal(cap.getSnapshotSync().effective.voiceListeningEnabled, true);
    assert.equal(controller.getSnapshot().capturing, true);
    assert.equal(orchestrator.getSnapshot().listening, true);
    assert.equal(orchestrator.getSnapshot().mode, 'session');
    assert.equal(orchestrator.getSnapshot().boundSessionId, 'sess-1');
    assert.deepEqual(startedProviders, ['deepseek-asr'], 'configured voiceAsrProvider must pass into startStreamSession');
    assert.equal(audioStartCount, 1);

    // 2. Switching route session -> canvas -> session MUST keep live capture alive without stopping mic!
    wb.store.setState({ route: 'canvas' });
    assert.equal(controller.getSnapshot().capturing, true);
    assert.equal(audioStopCount, 0, 'route switch must NOT tear down active mic capture');
    assert.equal(orchestrator.getSnapshot().listening, true);
    assert.equal(orchestrator.getSnapshot().mode, 'canvas');

    wb.store.setState({ route: 'session', sessionModeSessionId: 'sess-2' });
    assert.equal(controller.getSnapshot().capturing, true);
    assert.equal(audioStopCount, 0);
    assert.equal(orchestrator.getSnapshot().mode, 'session');
    assert.equal(orchestrator.getSnapshot().boundSessionId, 'sess-2');

    // 3. Bidirectional voiceSubmitMode sync: controller -> prefs -> orchestrator AND external pref change -> orchestrator
    await controller.setSubmitMode('draft-only');
    assert.equal(orchestrator.getSnapshot().submitMode, 'draft-only');
    assert.equal(cap.getSnapshotSync().prefs.voiceSubmitMode, 'draft-only');

    await cap.bridge.update({ voiceSubmitMode: 'auto-countdown' });
    assert.equal(orchestrator.getSnapshot().submitMode, 'auto-countdown');
    assert.equal(controller.getSnapshot().submitMode, 'auto-countdown');

    // 4. Active Screen Ink capture auto-commits when voice utterance finalizes for submission (P1 #10)
    cap.emitScreenInkEvent({ type: 'state-changed', mode: 'capture' });
    assert.equal(inkStore.getSnapshot().activeMode, 'capture');

    const finalPromise = orchestrator.handleFinalTranscript('解释一下我圈出来的趋势线');
    const finalOutcome = await finalPromise;
    assert.equal(finalOutcome.outcome, 'scheduled_countdown');
    assert.equal(
      cap.screenInkPayloads.some((p) => p.action === 'commit-active-capture'),
      true,
      'finalizing voice utterance during active Screen Ink capture must dispatch commit-active-capture',
    );
    assert.equal(inkStore.getSnapshot().pendingSnapshots.length, 1);
    assert.equal(inkStore.getSnapshot().pendingSnapshots[0].snapshotId, 'ink-auto-commit-77');

    await orchestrator.commitCountdownNow();
    assert.equal(sentTurns.length, 1);
    assert.equal(
      (sentTurns[0].screenInkAttachments as PendingScreenInkSnapshot[])?.[0]?.snapshotId,
      'ink-auto-commit-77',
    );

    // 5. Disabling voice from popover/menu stops real mic capture cleanly
    await controller.setVoiceListeningEnabled(false);
    assert.equal(controller.getSnapshot().capturing, false);
    assert.equal(orchestrator.getSnapshot().listening, false);
    assert.equal(audioStopCount, 1);
    assert.equal(stoppedStreams.length, 1);
    assert.equal(cap.getSnapshotSync().effective.voiceListeningEnabled, false);
    assert.equal(pushEvent, null);
  } finally {
    stopController();
    stopSubtitle();
    stopInkSub();
    orchestrator.reset();
    wb.dispose();
  }
});
