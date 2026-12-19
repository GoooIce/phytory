import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createInMemoryHost, registerLifoAfter } from './test-host.mjs';
import { createVoiceRuntime } from './voice-runtime.mjs';

function makePcm16Base64(durationMs, amplitude = 12_000) {
  const sampleCount = Math.round((durationMs / 1000) * 16_000);
  const pcm = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    pcm[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / 16_000) * amplitude);
  }
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64');
}

test('voice runtime enforces host/origin fence, reports noop TTS seam, and runs local offline streaming session with zero disk audio residue', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-voice-rt-'));
  registerLifoAfter(t, () => rm(root, { recursive: true, force: true }));

  const offlineModelDir = join(root, 'offline-sv');
  await mkdir(offlineModelDir, { recursive: true });
  await writeFile(join(offlineModelDir, 'model.int8.onnx'), 'OFFLINE-MODEL');
  await writeFile(join(offlineModelDir, 'tokens.txt'), 'OFFLINE-TOKENS');
  const offlineVadPath = join(root, 'silero_vad.onnx');
  await writeFile(offlineVadPath, 'OFFLINE-VAD');

  let fetchCalls = 0;
  let workerTerminatedCount = 0;
  let workerChunksReceived = 0;

  const runtime = createVoiceRuntime(
    {},
    {
      dataRoot: join(root, 'voice-data'),
      fetchFn: async () => {
        fetchCalls += 1;
        throw new Error('Must not fetch in offline import mode');
      },
      workerFactory: ({ onEvent }) => {
        let bufferBytes = 0;
        return {
          sendChunk(pcmBuf) {
            workerChunksReceived += 1;
            bufferBytes += pcmBuf.byteLength;
            onEvent({ type: 'vad_state', speaking: true, sustained: true, durationMs: 320, utteranceId: 'u-1' });
            onEvent({ type: 'partial', text: '正在识别', utteranceId: 'u-1', durationMs: 320 });
          },
          flush() {
            bufferBytes = 0;
            onEvent({ type: 'final', text: '帮我分析这组数据', utteranceId: 'u-1', durationMs: 640, audioSeconds: 0.64 });
          },
          cancel() {
            bufferBytes = 0;
          },
          async terminate() {
            bufferBytes = 0;
            workerTerminatedCount += 1;
          },
          getRetainedAudioBytes() {
            return bufferBytes;
          },
        };
      },
    },
  );
  registerLifoAfter(t, () => runtime.dispose());

  const host = createInMemoryHost(runtime.nodeHandler, { prefix: '/thoughtdag' });

  // Untrusted Host rejected fail-closed
  const badHost = await host.request('/api/voice/status', {
    method: 'GET',
    headers: { host: 'evil.example.com' },
  });
  assert.equal(badHost.status, 403);

  // Initial status: unprepared, noop TTS seam ready & disabled
  const st0 = await host.get('/api/voice/status');
  assert.equal(st0.status, 200);
  assert.equal(st0.body.preparation.phase, 'unprepared');
  assert.equal(st0.body.tts.enabled, false);
  assert.equal(st0.body.tts.seamReady, true);

  // Offline import preparation (zero network calls)
  const prep = await host.post('/api/voice/prepare', {
    modelDirectory: offlineModelDir,
    vadModelPath: offlineVadPath,
    wait: true,
  });
  assert.equal(prep.status, 200);
  assert.equal(prep.body.ready, true);
  assert.equal(prep.body.offlineImported, true);
  assert.equal(fetchCalls, 0);

  // Start streaming session
  const started = await host.post('/api/voice/session/start', { language: 'zh' });
  assert.equal(started.status, 200);
  assert.equal(started.body.providerId, 'sensevoice-local');
  assert.equal(started.body.mode, 'local-streaming');
  const { streamId } = started.body;

  // Open SSE stream to verify real-time push
  const sse = await host.openSse(`/api/voice/session/${streamId}/events`);
  assert.equal(sse.status, 200);

  // Send PCM16 audio chunk + flush
  const chunkRes = await host.post(`/api/voice/session/${streamId}/chunk`, {
    pcm16Base64: makePcm16Base64(320),
  });
  assert.equal(chunkRes.status, 200);
  assert.equal(workerChunksReceived, 1);

  const flushRes = await host.post(`/api/voice/session/${streamId}/flush`, {});
  assert.equal(flushRes.status, 200);

  // Read live SSE events -> vad_state, partial, final
  const ev1 = await sse.readNextEvent();
  const ev2 = await sse.readNextEvent();
  const ev3 = await sse.readNextEvent();
  assert.equal(ev1.type, 'vad_state');
  assert.equal(ev2.type, 'partial');
  assert.equal(ev2.text, '正在识别');
  assert.equal(ev3.type, 'final');
  assert.equal(ev3.text, '帮我分析这组数据');
  sse.close();

  // Poll events JSON cursor -> verify partial and final arrived
  const eventsRes = await host.get(`/api/voice/session/${streamId}/events?format=json&since=0`);
  assert.equal(eventsRes.status, 200);
  assert.ok(eventsRes.body.events.some((e) => e.type === 'partial' && e.text === '正在识别'));
  assert.ok(eventsRes.body.events.some((e) => e.type === 'final' && e.text === '帮我分析这组数据'));

  // Stop stream -> worker terminated cleanly
  const stopRes = await host.post(`/api/voice/session/${streamId}/stop`, {});
  assert.equal(stopRes.status, 200);
  assert.equal(workerTerminatedCount, 1);

  // Verify ZERO audio files (.wav / .pcm / .raw) written anywhere under dataRoot
  const voiceDataFiles = await readdir(join(root, 'voice-data')).catch(() => []);
  assert.equal(voiceDataFiles.some((f) => /\.(?:wav|pcm|raw|mp3|ogg|webm)$/i.test(f)), false);
});

test('voice runtime supports switching and auto-fallback to cloud ASR (deepseek-asr) with in-memory WAV encoding', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-voice-cloud-'));
  registerLifoAfter(t, () => rm(root, { recursive: true, force: true }));

  const cloudCalls = [];
  const fakeSpeechToText = {
    snapshot() {
      return {
        providers: [
          { id: 'deepseek-asr', name: 'DeepSeek Cloud ASR', location: 'cloud', languages: ['auto', 'zh', 'en'], preparation: { phase: 'ready' } },
        ],
        selection: { mode: 'auto', providerId: 'deepseek-asr', language: 'auto' },
      };
    },
    resolve(req) {
      return {
        provider: {
          info: { id: 'deepseek-asr', location: 'cloud', languages: ['auto', 'zh', 'en'] },
        },
        audio: req.audio,
        language: req.language ?? 'auto',
      };
    },
    async transcribe(spec) {
      cloudCalls.push({
        byteLength: spec.audio.byteLength,
        riffHeader: Buffer.from(spec.audio.subarray(0, 4)).toString('ascii'),
        language: spec.language,
      });
      return { text: '云端识别结果', audioSeconds: 0.4, inferenceSeconds: 0.12 };
    },
  };

  const runtime = createVoiceRuntime(
    { speechToText: fakeSpeechToText },
    { dataRoot: join(root, 'voice-data') },
  );
  registerLifoAfter(t, () => runtime.dispose());

  const host = createInMemoryHost(runtime.nodeHandler, { prefix: '/thoughtdag' });

  // Local model is unprepared; auto mode should fall back to cloud deepseek-asr seamlessly
  const started = await host.post('/api/voice/session/start', { language: 'zh' });
  assert.equal(started.status, 200);
  assert.equal(started.body.providerId, 'deepseek-asr');
  assert.equal(started.body.mode, 'cloud-asr');
  const { streamId } = started.body;

  await host.post(`/api/voice/session/${streamId}/chunk`, {
    pcm16Base64: makePcm16Base64(400),
  });
  await host.post(`/api/voice/session/${streamId}/flush`, {});

  const eventsRes = await host.get(`/api/voice/session/${streamId}/events?format=json&since=0`);
  assert.equal(eventsRes.status, 200);
  assert.equal(cloudCalls.length, 1);
  assert.equal(cloudCalls[0].riffHeader, 'RIFF');
  assert.ok(eventsRes.body.events.some((e) => e.type === 'final' && e.text === '云端识别结果'));

  // Explicit configure switch to sensevoice-local when unprepared returns 503 MODEL_NOT_PREPARED
  await host.post('/api/voice/configure', { provider: 'sensevoice-local' });
  const failedLocal = await host.post('/api/voice/session/start', {});
  assert.equal(failedLocal.status, 503);
  assert.equal(failedLocal.body.code, 'MODEL_NOT_PREPARED');
});

test('POST /api/voice/prepare/cancel immediately terminates active streaming worker and cancels download', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-voice-cancel-rt-'));
  registerLifoAfter(t, () => rm(root, { recursive: true, force: true }));

  let terminated = 0;
  const offlineModelDir = join(root, 'offline-sv');
  await mkdir(offlineModelDir, { recursive: true });
  await writeFile(join(offlineModelDir, 'model.int8.onnx'), 'M');
  await writeFile(join(offlineModelDir, 'tokens.txt'), 'T');
  const offlineVadPath = join(root, 'silero_vad.onnx');
  await writeFile(offlineVadPath, 'V');

  const runtime = createVoiceRuntime(
    {},
    {
      dataRoot: join(root, 'voice-data'),
      workerFactory: () => ({
        sendChunk() {},
        flush() {},
        cancel() {},
        async terminate() {
          terminated += 1;
        },
        getRetainedAudioBytes() {
          return 0;
        },
      }),
    },
  );
  registerLifoAfter(t, () => runtime.dispose());
  const host = createInMemoryHost(runtime.nodeHandler, { prefix: '/thoughtdag' });

  await host.post('/api/voice/prepare', {
    modelDirectory: offlineModelDir,
    vadModelPath: offlineVadPath,
    wait: true,
  });
  const started = await host.post('/api/voice/session/start', {});
  assert.equal(started.status, 200);

  const cancelled = await host.post('/api/voice/prepare/cancel', {});
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.cancelled, true);
  assert.equal(terminated, 1, 'cancel must terminate active streaming worker immediately');
});
