import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createInMemoryHost, registerLifoAfter } from './test-host.mjs';
import { createCloudAsrStreamAdapter, createVoiceRuntime, spawnIsolatedVoiceWorker } from './voice-runtime.mjs';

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

test('voice runtime: Cloud ASR handles odd byteOffset PCM buffers without RangeError, terminate sends close line first, SSE cleans up, stream cap & allowlist enforced', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-voice-hardening-'));
  registerLifoAfter(t, () => rm(root, { recursive: true, force: true }));

  // 1. Odd byteOffset Buffer must not throw RangeError in Cloud ASR adapter
  const cloudEvents = [];
  const cloudAdapter = createCloudAsrStreamAdapter({
    language: 'zh',
    cloudTranscriber: async () => ({ text: '对齐测试通过', audioSeconds: 0.4 }),
    onEvent: (ev) => cloudEvents.push(ev),
  });
  const pcmRaw = Buffer.from(makePcm16Base64(350), 'base64');
  const backing = Buffer.alloc(pcmRaw.byteLength + 3);
  pcmRaw.copy(backing, 1); // odd byteOffset = 1!
  const oddSlice = backing.subarray(1, 1 + pcmRaw.byteLength);
  assert.equal(oddSlice.byteOffset % 2, 1);
  assert.doesNotThrow(() => cloudAdapter.sendChunk(oddSlice));
  await cloudAdapter.flush();
  assert.ok(cloudEvents.some((e) => e.type === 'final' && e.text === '对齐测试通过'));
  await cloudAdapter.terminate();

  // 2. spawnIsolatedVoiceWorker.terminate() must send `{ type: "close" }` BEFORE setting closed = true
  const echoScript = join(root, 'fake-worker.mjs');
  const receivedFile = join(root, 'worker-stdin.txt');
  await writeFile(
    echoScript,
    [
      'import { writeFileSync } from "node:fs";',
      'import { createInterface } from "node:readline";',
      'const rl = createInterface({ input: process.stdin });',
      'rl.on("line", (line) => {',
      `  writeFileSync(${JSON.stringify(receivedFile)}, line + "\\n", { flag: "a" });`,
      '  if (line.includes("\\"close\\"")) process.exit(0);',
      '});',
      'process.stdout.write(JSON.stringify({ type: "ready" }) + "\\n");',
    ].join('\n'),
  );
  const worker = spawnIsolatedVoiceWorker({
    paths: { model: '/m', tokens: '/t', vad: '/v' },
    language: 'zh',
    workerScriptPath: echoScript,
    onEvent: () => {},
  });
  await new Promise((r) => setTimeout(r, 80));
  await worker.terminate();
  const { readFile } = await import('node:fs/promises');
  const stdinLines = await readFile(receivedFile, 'utf8').catch(() => '');
  assert.match(stdinLines, /"type":"close"/);

  // 3. /configure and /prepare validate downloadSource allowlist BEFORE mutating state; /session/start enforces concurrency cap & idle TTL; SSE cleans up keepAlive
  const offlineModelDir = join(root, 'offline-sv');
  await mkdir(offlineModelDir, { recursive: true });
  await writeFile(join(offlineModelDir, 'model.int8.onnx'), 'M');
  await writeFile(join(offlineModelDir, 'tokens.txt'), 'T');
  const offlineVadPath = join(root, 'silero_vad.onnx');
  await writeFile(offlineVadPath, 'V');

  let fakeNow = 10_000;
  let idleTerminated = 0;
  const runtime = createVoiceRuntime(
    {},
    {
      dataRoot: join(root, 'voice-data'),
      origins: ['https://huggingface.co', 'https://hf-mirror.com'],
      maxConcurrentStreams: 2,
      streamIdleTtlMs: 1_000,
      sseKeepAliveMs: 20,
      nowFn: () => fakeNow,
      workerFactory: () => ({
        sendChunk() {},
        flush() {},
        cancel() {},
        async terminate() { idleTerminated += 1; },
        getRetainedAudioBytes() { return 0; },
      }),
    },
  );
  registerLifoAfter(t, () => runtime.dispose());
  const host = createInMemoryHost(runtime.nodeHandler, { prefix: '/thoughtdag' });

  // /configure rejects unallowed downloadSource origin AND does not mutate provider/paths
  const badCfg = await host.post('/api/voice/configure', {
    provider: 'deepseek-asr',
    modelDirectory: offlineModelDir,
    downloadSource: 'https://evil-mirror.example.com',
  });
  assert.equal(badCfg.status, 400);
  const stAfterBadCfg = await host.get('/api/voice/status');
  assert.equal(stAfterBadCfg.body.configuredProvider, 'auto');
  assert.equal(stAfterBadCfg.body.offlinePaths.modelDirectory, null);

  // /prepare rejects unallowed downloadSource BEFORE mutating offlineModelDirectory
  const badPrep = await host.post('/api/voice/prepare', {
    modelDirectory: offlineModelDir,
    vadModelPath: offlineVadPath,
    downloadSource: 'https://evil-mirror.example.com',
  });
  assert.equal(badPrep.status, 400);
  const stAfterBadPrep = await host.get('/api/voice/status');
  assert.equal(stAfterBadPrep.body.offlinePaths.modelDirectory, null);

  // Valid offline prepare
  const okPrep = await host.post('/api/voice/prepare', {
    modelDirectory: offlineModelDir,
    vadModelPath: offlineVadPath,
    wait: true,
  });
  assert.equal(okPrep.status, 200);

  // Concurrency cap (maxConcurrentStreams = 2)
  const s1 = await host.post('/api/voice/session/start', {});
  assert.equal(s1.status, 200);
  const s2 = await host.post('/api/voice/session/start', {});
  assert.equal(s2.status, 200);
  const s3 = await host.post('/api/voice/session/start', {});
  assert.equal(s3.status, 429);

  // SSE cleanup when stream stops (no further keepalive writes after stop!)
  let writesAfterEnd = 0;
  let resEnded = false;
  const fakeReq = { method: 'GET', url: `/thoughtdag/api/voice/session/${s1.body.streamId}/events`, headers: { host: '127.0.0.1' }, on() {} };
  const fakeRes = {
    headersSent: false,
    writableEnded: false,
    writeHead() { this.headersSent = true; },
    write() {
      if (resEnded) writesAfterEnd += 1;
    },
    end() { resEnded = true; this.writableEnded = true; },
    on() {},
  };
  await runtime.nodeHandler(fakeReq, fakeRes);
  await host.post(`/api/voice/session/${s1.body.streamId}/stop`, {});
  assert.equal(resEnded, true);
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(writesAfterEnd, 0, 'SSE keepAlive timer must be cleared immediately when stream closes');

  // Idle TTL cleanup prunes s2 when clock advances past streamIdleTtlMs, allowing a new stream to start
  fakeNow += 2_000;
  const s4 = await host.post('/api/voice/session/start', {});
  assert.equal(s4.status, 200);
  assert.ok(idleTerminated >= 2, 'idle stream must be terminated on TTL expiry');
});

test('voice runtime preserves offline model paths and ASR provider across restart from buildDshRuntimeOverlay hostConfig', async (t) => {
  const { buildDshRuntimeOverlay } = await import('../../packages/workbench-protocols/src/dsh-runtime-overlay.mjs');
  const root = await mkdtemp(join(tmpdir(), 'phytory-voice-restart-'));
  registerLifoAfter(t, () => rm(root, { recursive: true, force: true }));

  const offlineModelDir = join(root, 'offline-sv');
  await mkdir(offlineModelDir, { recursive: true });
  await writeFile(join(offlineModelDir, 'model.int8.onnx'), 'M');
  await writeFile(join(offlineModelDir, 'tokens.txt'), 'T');
  const offlineVadPath = join(root, 'silero_vad.onnx');
  await writeFile(offlineVadPath, 'V');

  const overlay = buildDshRuntimeOverlay({
    dshPluginPath: join(root, 'index.mjs'),
    credentialsPluginPath: join(root, 'cred.mjs'),
    dataDir: join(root, 'data'),
    voiceListeningEnabled: true,
    voiceAsrProvider: 'sensevoice-local',
    voiceModelDirectory: offlineModelDir,
    voiceVadModelPath: offlineVadPath,
  });
  const tdInsert = overlay.find((p) => Array.isArray(p.insert))?.insert.find((i) => i.id === 'thoughtdag');
  assert.ok(tdInsert?.config);

  const runtime = createVoiceRuntime({}, {
    ...tdInsert.config,
    dataRoot: join(root, 'voice-data'),
  });
  registerLifoAfter(t, () => runtime.dispose());
  const host = createInMemoryHost(runtime.nodeHandler, { prefix: '/thoughtdag' });
  const status = await host.get('/api/voice/status');
  assert.equal(status.status, 200);
  assert.equal(status.body.configuredProvider, 'sensevoice-local');
  assert.equal(status.body.offlinePaths.modelDirectory, offlineModelDir);
  assert.equal(status.body.offlinePaths.vadModelPath, offlineVadPath);
  assert.equal(status.body.preparation.phase, 'standby');
  assert.equal(status.body.preparation.offlineImported, true);
});
