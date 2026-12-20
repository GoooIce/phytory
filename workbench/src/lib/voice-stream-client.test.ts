import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInMemoryDesktopCapabilitiesBridge,
  createInMemoryHostEnvironmentPort,
} from './host-environment-port.ts';
import { createInMemoryHostTurnPort } from './host-turn-runtime.ts';
import { createSessionStageStore } from './session-stage-store.ts';
import { createSessionTurnRegistry } from './session-turn-registry.ts';
import { createVoiceOrchestrator } from './voice-orchestrator-store.ts';
import {
  createLiveVoiceCaptureSession,
  createVoiceHostClient,
  downsampleFloat32ToPcm16,
  encodePcm16ToBase64,
  type VoiceHostClient,
  type VoiceStreamServerEvent,
} from './voice-stream-client.ts';

test('downsampleFloat32ToPcm16 accurately converts 48kHz audio to 16kHz PCM16 and encodes base64 in memory', () => {
  const input48k = new Float32Array(4800).fill(0.5); // 100ms @ 48kHz
  const out16k = downsampleFloat32ToPcm16(input48k, 48_000, 16_000);
  assert.equal(out16k.length, 1600);
  assert.ok(out16k[0] > 16_000 && out16k[0] < 16_500);
  const b64 = encodePcm16ToBase64(out16k);
  assert.equal(Buffer.from(b64, 'base64').byteLength, out16k.byteLength);
});

test('createLiveVoiceCaptureSession blocks cleanly when macOS microphone permission is denied without calling getUserMedia', async () => {
  const cap = createInMemoryDesktopCapabilitiesBridge({
    initialPrefs: {
      experimentalDesktopCapabilitiesEnabled: true,
      voiceListeningEnabled: true,
    },
  });
  let openSettingsCalls: string[] = [];
  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      capabilities: cap.bridge,
      permissions: {
        getMediaStatus: async () => ({ microphone: 'denied', screen: 'not-determined' }),
        openSystemSettings: async (target) => {
          openSettingsCalls.push(target);
          return true;
        },
      },
    },
  });

  let audioCaptureCalled = false;
  const orchestrator = createVoiceOrchestrator();
  const hostClient = createVoiceHostClient({
    fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
  });

  const session = createLiveVoiceCaptureSession({
    orchestrator,
    hostClient,
    env,
    mode: 'session',
    sessionId: 'sess-1',
    workspaceId: 'ws-1',
    audioCaptureFactory: async () => {
      audioCaptureCalled = true;
      return { stop() {} };
    },
  });

  const started = await session.start();
  assert.equal(started.ok, false);
  assert.equal(started.code, 'MICROPHONE_PERMISSION_DENIED');
  assert.equal(audioCaptureCalled, false, 'denied mic status must not invoke getUserMedia/audio capture');
  assert.equal(orchestrator.getSnapshot().listening, false);
  assert.deepEqual(openSettingsCalls, []);
});

test('createLiveVoiceCaptureSession pipes in-memory audio chunks and host events into voiceOrchestrator and releases all resources on stop', async (t) => {
  const host = createInMemoryHostTurnPort();
  const registry = createSessionTurnRegistry({ host, stageStore: createSessionStageStore() });
  const orchestrator = createVoiceOrchestrator({
    sessionTurnPort: registry,
    countdownMs: 1200,
    resolveTurnContext: ({ sessionId, workspaceId, text }) => ({
      sessionId,
      workspaceId,
      displayPrompt: text,
      outgoingPrompt: text,
      agentPreset: 'standard',
      model: 'harness/agent',
      cwd: '/tmp/ws-1',
    }),
  });
  t.after(() => {
    orchestrator.reset();
    registry.reset();
  });

  const chunksPosted: string[] = [];
  let stopPosted = false;
  let audioStopped = false;
  const hooks: {
    pushEvent: ((ev: VoiceStreamServerEvent) => void) | null;
    emitChunkFromMic: ((pcm: Int16Array) => void) | null;
  } = { pushEvent: null, emitChunkFromMic: null };

  const hostClient: VoiceHostClient = {
    async fetchStatus() {
      return {
        enabled: true,
        activeProvider: 'sensevoice-local' as const,
        configuredProvider: 'auto' as const,
        language: 'auto',
        downloadSources: ['https://huggingface.co', 'https://hf-mirror.com'],
        preferredDownloadSource: null,
        offlinePaths: { modelDirectory: null, vadModelPath: null },
        preparation: {
          phase: 'standby' as const,
          step: 'verify',
          resource: null,
          completedBytes: 0,
          totalBytes: 0,
          downloadSources: ['https://huggingface.co', 'https://hf-mirror.com'],
          selectedSource: null,
          offlineImported: false,
          error: null,
          downloadFailure: null,
        },
        providers: [],
        activeStreamsCount: 0,
        tts: { enabled: false, speaking: false, providerId: null, voice: null, seamReady: true },
      };
    },
    async startPreparation() {
      return { ok: true };
    },
    async cancelPreparation() {
      return { ok: true, cancelled: true };
    },
    async configure() {
      return { ok: true };
    },
    async startStreamSession() {
      return { ok: true, streamId: 'vs-test-1', providerId: 'sensevoice-local', mode: 'local-streaming' as const };
    },
    async sendPcm16Chunk(_streamId: string, pcm: Int16Array) {
      chunksPosted.push(encodePcm16ToBase64(pcm));
    },
    async flushStream() {},
    async stopStream() {
      stopPosted = true;
    },
    subscribeStreamEvents(_streamId: string, onEvent: (ev: VoiceStreamServerEvent) => void) {
      hooks.pushEvent = onEvent;
      return () => {
        hooks.pushEvent = null;
      };
    },
  };

  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      permissions: {
        getMediaStatus: async () => ({ microphone: 'granted', screen: 'not-determined' }),
        openSystemSettings: async () => true,
      },
    },
  });

  const session = createLiveVoiceCaptureSession({
    orchestrator,
    hostClient,
    env,
    mode: 'session',
    sessionId: 'sess-1',
    workspaceId: 'ws-1',
    audioCaptureFactory: async ({ onPcm16Chunk }) => {
      hooks.emitChunkFromMic = onPcm16Chunk;
      return {
        stop() {
          audioStopped = true;
        },
      };
    },
  });

  const started = await session.start();
  assert.equal(started.ok, true);
  assert.equal(orchestrator.getSnapshot().listening, true);

  // Feed simulated microphone PCM16 frame
  hooks.emitChunkFromMic?.(new Int16Array(512).fill(4000));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(chunksPosted.length, 1);

  // Simulate host SSE partial -> zero submission
  hooks.pushEvent?.({ type: 'partial', text: '正在说话中' });
  assert.equal(orchestrator.getSnapshot().phase, 'listening_partial');
  assert.equal(orchestrator.getSnapshot().partialText, '正在说话中');
  assert.equal(host.submittedPrompts.length, 0);

  // Stop session -> releases audio capture, stops host stream, clears listening state
  await session.stop();
  assert.equal(audioStopped, true);
  assert.equal(stopPosted, true);
  assert.equal(orchestrator.getSnapshot().listening, false);
});

test('createLiveVoiceCaptureSession aborts cleanly when stop() arrives during async start(), bounds queued PCM frames, and closes on server closed event', async (t) => {
  const orchestrator = createVoiceOrchestrator();
  t.after(() => orchestrator.reset());

  // 1. stop() arriving while startStreamSession is in-flight aborts and tears down stream cleanly
  let resolveStartStream: ((val: { ok: boolean; streamId: string; providerId: string; mode: 'local-streaming' }) => void) | null = null;
  const stoppedStreams: string[] = [];
  let audioCaptureCreated = 0;

  const abortHostClient: VoiceHostClient = {
    async fetchStatus() { throw new Error('unused'); },
    async startPreparation() { return { ok: true }; },
    async cancelPreparation() { return { ok: true, cancelled: true }; },
    async configure() { return { ok: true }; },
    startStreamSession() {
      return new Promise((resolve) => {
        resolveStartStream = resolve;
      });
    },
    async sendPcm16Chunk() {},
    async flushStream() {},
    async stopStream(sid) { stoppedStreams.push(sid); },
    subscribeStreamEvents() { return () => {}; },
  };

  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      permissions: {
        getMediaStatus: async () => ({ microphone: 'granted', screen: 'not-determined' }),
        openSystemSettings: async () => true,
      },
    },
  });

  const abortSession = createLiveVoiceCaptureSession({
    orchestrator,
    hostClient: abortHostClient,
    env,
    mode: 'session',
    sessionId: 'sess-abort',
    workspaceId: 'ws-abort',
    audioCaptureFactory: async () => {
      audioCaptureCreated += 1;
      return { stop() {} };
    },
  });

  const startPromise = abortSession.start();
  await new Promise((r) => setTimeout(r, 10));
  const stopPromise = abortSession.stop();
  resolveStartStream!({ ok: true, streamId: 'vs-aborted-1', providerId: 'sensevoice-local', mode: 'local-streaming' });
  const [startRes] = await Promise.all([startPromise, stopPromise]);
  assert.equal(startRes.ok, false);
  assert.equal(abortSession.isActive(), false);
  assert.equal(audioCaptureCreated, 0, 'aborted start must never start microphone capture');
  assert.deepEqual(stoppedStreams, ['vs-aborted-1']);
  assert.equal(orchestrator.getSnapshot().listening, false);

  // 2. Bounded sendQueue drops oldest frames under backpressure & server 'closed' event stops local capture
  let emitMic: ((pcm: Int16Array) => void) | null = null;
  let emitServerEvent: ((ev: VoiceStreamServerEvent) => void) | null = null;
  let releaseFirstChunk: (() => void) | null = null;
  let unsubscribed = false;
  let micStopped = false;
  const sentFirstSampleValues: number[] = [];

  const boundedHostClient: VoiceHostClient = {
    async fetchStatus() { throw new Error('unused'); },
    async startPreparation() { return { ok: true }; },
    async cancelPreparation() { return { ok: true, cancelled: true }; },
    async configure() { return { ok: true }; },
    async startStreamSession() {
      return { ok: true, streamId: 'vs-bounded-2', providerId: 'sensevoice-local', mode: 'local-streaming' };
    },
    async sendPcm16Chunk(_sid, pcm) {
      sentFirstSampleValues.push(pcm[0]);
      if (sentFirstSampleValues.length === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstChunk = resolve;
        });
      }
    },
    async flushStream() {},
    async stopStream(sid) { stoppedStreams.push(sid); },
    subscribeStreamEvents(_sid, onEvent) {
      emitServerEvent = onEvent;
      return () => { unsubscribed = true; };
    },
  };

  const boundedSession = createLiveVoiceCaptureSession({
    orchestrator,
    hostClient: boundedHostClient,
    env,
    mode: 'session',
    sessionId: 'sess-bounded',
    workspaceId: 'ws-bounded',
    maxQueuedChunks: 2,
    audioCaptureFactory: async ({ onPcm16Chunk }) => {
      emitMic = onPcm16Chunk;
      return {
        stop() { micStopped = true; },
      };
    },
  });

  const startedBounded = await boundedSession.start();
  assert.equal(startedBounded.ok, true);
  // Emit 8 chunks while chunk #1 is stalled in-flight: queue bound=2 must drop oldest frames (2..6) and retain newest (7, 8)
  for (let i = 1; i <= 8; i += 1) {
    emitMic!(new Int16Array([i, i]));
  }
  await new Promise((r) => setTimeout(r, 15));
  releaseFirstChunk!();
  await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(sentFirstSampleValues, [1, 7, 8], 'bounded queue must drop oldest frames and keep freshest chunks');

  // Server emits 'closed' -> capture & subscription tear down automatically
  emitServerEvent!({ type: 'closed' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(boundedSession.isActive(), false);
  assert.equal(micStopped, true);
  assert.equal(unsubscribed, true);
  assert.equal(orchestrator.getSnapshot().listening, false);
});
