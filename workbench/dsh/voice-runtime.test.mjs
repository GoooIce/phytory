import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInMemoryHost, registerLifoAfter } from './test-host.mjs';
import { createCloudAsrStreamAdapter, createVoiceRuntime, spawnIsolatedVoiceWorker } from './voice-runtime.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');

function makePcm16Base64(durationMs, amplitude = 12_000) {
  const sampleCount = Math.round((durationMs / 1000) * 16_000);
  const pcm = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    pcm[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / 16_000) * amplitude);
  }
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64');
}

function createFakeSpeechHostContext({
  dataRoot,
  initialModelDirectory = null,
  initialVadModelPath = null,
  downloadSources = ['https://huggingface.co', 'https://hf-mirror.com'],
  extraProviders = [],
  onPrepare = null,
  onCancel = null,
  onConfigure = null,
} = {}) {
  let modelDirectory = initialModelDirectory;
  let vadModelPath = initialVadModelPath;
  let phase = 'unprepared';
  let errorMessage = null;
  let downloadFailure = null;
  let step = null;
  let resource = null;
  let completedBytes = 0;
  let totalBytes = 0;
  let loaderUpdates = 0;
  let prepareCalls = 0;
  let cancelCalls = 0;
  const listeners = new Set();

  const notify = () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const inspectDisk = () => {
    const hasOfflineDir = Boolean(modelDirectory);
    const hasOfflineVad = Boolean(vadModelPath);
    if (!hasOfflineDir && !hasOfflineVad) {
      phase = 'unprepared';
      errorMessage = null;
      downloadFailure = null;
      return false;
    }
    const modelDir = modelDirectory ?? join(dataRoot, 'models', 'sensevoice-onnx');
    const vadPath = vadModelPath ?? join(dataRoot, 'models', 'silero', 'silero_vad.onnx');
    const ok = existsSync(join(modelDir, 'model.int8.onnx'))
      && existsSync(join(modelDir, 'tokens.txt'))
      && existsSync(vadPath);
    phase = ok ? 'standby' : 'unprepared';
    step = ok ? 'verify' : null;
    errorMessage = null;
    downloadFailure = null;
    return ok;
  };

  inspectDisk();

  const buildSnapshot = () => {
    const svPrep = phase === 'failed'
      ? {
          phase: 'failed',
          message: errorMessage ?? 'Preparation failed',
          ...(downloadFailure ? { download: downloadFailure } : {}),
          ...(step ? { step } : {}),
        }
      : phase === 'downloading'
        ? { phase: 'downloading', resource: resource ?? 'model.int8.onnx', completedBytes, totalBytes, ...(step ? { step } : {}) }
        : { phase, ...(step ? { step } : {}) };
    const effectiveSources = modelDirectory && vadModelPath ? [] : downloadSources;
    return {
      providers: [
        {
          id: 'sensevoice-local',
          name: 'SenseVoiceSmall (INT8)',
          location: 'host-local',
          languages: ['auto', 'zh', 'en'],
          downloadSources: effectiveSources,
          preparation: svPrep,
        },
        ...extraProviders,
      ],
      selection: { mode: 'auto', providerId: 'sensevoice-local', language: 'auto' },
    };
  };

  const speechToText = {
    snapshot: buildSnapshot,
    async *follow(signal) {
      let dirty = true;
      let wake = Promise.withResolvers();
      const listener = () => {
        dirty = true;
        wake.resolve();
      };
      listeners.add(listener);
      signal?.addEventListener('abort', listener, { once: true });
      try {
        while (!signal?.aborted) {
          if (!dirty) await wake.promise;
          if (signal?.aborted) break;
          dirty = false;
          wake = Promise.withResolvers();
          yield buildSnapshot();
        }
      } finally {
        listeners.delete(listener);
        signal?.removeEventListener('abort', listener);
      }
    },
    prepare(providerId, options = {}) {
      assert.equal(providerId, 'sensevoice-local');
      prepareCalls += 1;
      const effectiveSources = modelDirectory && vadModelPath ? [] : downloadSources;
      if (options.downloadSource !== undefined && !effectiveSources.includes(options.downloadSource)) {
        throw new Error('Speech download source is unavailable');
      }
      if (typeof onPrepare === 'function') {
        onPrepare({
          options,
          setState(next) {
            phase = next.phase ?? phase;
            step = next.step ?? step;
            resource = next.resource ?? resource;
            completedBytes = next.completedBytes ?? completedBytes;
            totalBytes = next.totalBytes ?? totalBytes;
            errorMessage = next.message ?? null;
            downloadFailure = next.download ?? null;
            notify();
          },
        });
        return;
      }
      if (!inspectDisk()) {
        phase = 'failed';
        errorMessage = 'Speech model verification failed: missing or corrupted model files';
        notify();
        return;
      }
      notify();
    },
    async cancelPreparation(providerId) {
      assert.equal(providerId, 'sensevoice-local');
      cancelCalls += 1;
      if (typeof onCancel === 'function') {
        await onCancel();
      }
      if (phase !== 'standby' && phase !== 'ready') {
        phase = 'cancelled';
        notify();
      }
    },
    async configure(patch) {
      if (typeof onConfigure === 'function') {
        await onConfigure(patch);
      }
    },
    resolve(req) {
      return {
        provider: {
          info: { id: req.providerId ?? 'deepseek-asr', location: 'cloud', languages: ['auto', 'zh', 'en'] },
        },
        audio: req.audio,
        language: req.language ?? 'auto',
      };
    },
    async transcribe() {
      return { text: '', audioSeconds: 0, inferenceSeconds: 0 };
    },
  };

  const loaderEntry = {
    options: {
      id: 'speech-to-text-sensevoice',
      config: {
        dataRoot,
        ...(modelDirectory ? { modelDirectory } : {}),
        ...(vadModelPath ? { vadModelPath } : {}),
      },
    },
    async update(nextOptions) {
      loaderUpdates += 1;
      loaderEntry.options = nextOptions;
      modelDirectory = nextOptions.config?.modelDirectory ?? null;
      vadModelPath = nextOptions.config?.vadModelPath ?? null;
      inspectDisk();
      notify();
    },
  };

  const ctx = {
    speechToText,
    loader: {
      entries: () => [loaderEntry],
    },
    get(name) {
      if (name === 'speechToText') return speechToText;
      if (name === 'loader') return ctx.loader;
      return undefined;
    },
  };

  return {
    ctx,
    speechToText,
    getStats: () => ({ loaderUpdates, prepareCalls, cancelCalls }),
    getEntryConfig: () => loaderEntry.options.config,
  };
}

test('voice runtime delegates SenseVoice model management to ctx.speechToText without duplicate modelManager', async (t) => {
  assert.equal(existsSync(join(__dirname, 'voice-model-manager.mjs')), false, 'voice-model-manager.mjs must be deleted');

  const root = await mkdtemp(join(tmpdir(), 'phytory-voice-rt-'));
  registerLifoAfter(t, () => rm(root, { recursive: true, force: true }));

  const offlineModelDir = join(root, 'offline-sv');
  await mkdir(offlineModelDir, { recursive: true });
  await writeFile(join(offlineModelDir, 'model.int8.onnx'), 'OFFLINE-MODEL');
  await writeFile(join(offlineModelDir, 'tokens.txt'), 'OFFLINE-TOKENS');
  const offlineVadPath = join(root, 'silero_vad.onnx');
  await writeFile(offlineVadPath, 'OFFLINE-VAD');

  const dataRoot = join(root, 'voice-data');
  const fake = createFakeSpeechHostContext({ dataRoot });
  let workerTerminatedCount = 0;
  let workerChunksReceived = 0;
  let spawnedPaths = null;

  const runtime = createVoiceRuntime(
    fake.ctx,
    {
      dataRoot,
      workerFactory: ({ paths, onEvent }) => {
        spawnedPaths = paths;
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
  assert.equal('modelManager' in runtime, false, 'createVoiceRuntime must not expose duplicate modelManager');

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

  // Offline import preparation delegates to native speech-to-text-sensevoice entry via loader.update
  const prep = await host.post('/api/voice/prepare', {
    modelDirectory: offlineModelDir,
    vadModelPath: offlineVadPath,
    wait: true,
  });
  assert.equal(prep.status, 200);
  assert.equal(prep.body.ready, true);
  assert.equal(prep.body.offlineImported, true);
  assert.equal(fake.getStats().loaderUpdates, 1);
  assert.equal(fake.getEntryConfig().modelDirectory, offlineModelDir);
  assert.equal(fake.getEntryConfig().vadModelPath, offlineVadPath);
  assert.equal(fake.getStats().prepareCalls, 0, 'verified offline inspect should not spawn upstream worker');

  // Start streaming session -> passes native-verified paths into Phytory streaming worker
  const started = await host.post('/api/voice/session/start', { language: 'zh' });
  assert.equal(started.status, 200);
  assert.equal(started.body.providerId, 'sensevoice-local');
  assert.equal(started.body.mode, 'local-streaming');
  assert.deepEqual(spawnedPaths, {
    model: join(offlineModelDir, 'model.int8.onnx'),
    tokens: join(offlineModelDir, 'tokens.txt'),
    vad: offlineVadPath,
  });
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
  const voiceDataFiles = await readdir(dataRoot).catch(() => []);
  assert.equal(voiceDataFiles.some((f) => /\.(?:wav|pcm|raw|mp3|ogg|webm)$/i.test(f)), false);
});

test('voice runtime fails closed with 503 VOICE_PROVIDER_UNAVAILABLE when ctx.speechToText is absent', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-voice-no-stt-'));
  registerLifoAfter(t, () => rm(root, { recursive: true, force: true }));

  const runtime = createVoiceRuntime({}, { dataRoot: join(root, 'voice-data') });
  registerLifoAfter(t, () => runtime.dispose());
  const host = createInMemoryHost(runtime.nodeHandler, { prefix: '/thoughtdag' });

  const status = await host.get('/api/voice/status');
  assert.equal(status.status, 200);
  assert.equal(status.body.preparation.phase, 'unprepared');

  const prep = await host.post('/api/voice/prepare', { downloadSource: 'https://hf-mirror.com' });
  assert.equal(prep.status, 503);
  assert.equal(prep.body.code, 'VOICE_PROVIDER_UNAVAILABLE');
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

test('POST /api/voice/prepare/cancel immediately terminates active streaming worker and delegates cancelPreparation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-voice-cancel-rt-'));
  registerLifoAfter(t, () => rm(root, { recursive: true, force: true }));

  let terminated = 0;
  const offlineModelDir = join(root, 'offline-sv');
  await mkdir(offlineModelDir, { recursive: true });
  await writeFile(join(offlineModelDir, 'model.int8.onnx'), 'M');
  await writeFile(join(offlineModelDir, 'tokens.txt'), 'T');
  const offlineVadPath = join(root, 'silero_vad.onnx');
  await writeFile(offlineVadPath, 'V');

  const dataRoot = join(root, 'voice-data');
  const fake = createFakeSpeechHostContext({ dataRoot });

  const runtime = createVoiceRuntime(
    fake.ctx,
    {
      dataRoot,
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
  assert.equal(fake.getStats().cancelCalls, 1, 'cancel must delegate to ctx.speechToText.cancelPreparation');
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
  const dataRoot = join(root, 'voice-data');
  const fake = createFakeSpeechHostContext({ dataRoot });
  const runtime = createVoiceRuntime(
    fake.ctx,
    {
      dataRoot,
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

  const dataRoot = join(root, 'voice-data');
  const fake = createFakeSpeechHostContext({
    dataRoot,
    initialModelDirectory: tdInsert.config.voiceModelDirectory,
    initialVadModelPath: tdInsert.config.voiceVadModelPath,
  });
  const runtime = createVoiceRuntime(fake.ctx, {
    ...tdInsert.config,
    dataRoot,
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

test('voice runtime integrates directly with real @deepseek-ai/dsh-experimental-speech-to-text-sensevoice provider (offline inspect, missing fail-closed, download reuse)', async (t) => {
  const dshModulesDir = process.env.PHYTORY_DSH_NODE_MODULES || resolve(REPO_ROOT, '.build/dsh-runtime/node_modules');
  const cordisEntry = join(dshModulesDir, '@deepseek-ai', 'cordis', 'lib', 'index.js');
  const sttEntry = join(dshModulesDir, '@deepseek-ai', 'dsh-experimental-speech-to-text', 'lib', 'index.js');
  const svEntry = join(dshModulesDir, '@deepseek-ai', 'dsh-experimental-speech-to-text-sensevoice', 'lib', 'index.js');
  if (!existsSync(cordisEntry) || !existsSync(sttEntry) || !existsSync(svEntry)) {
    t.skip('dsh runtime speech packages not staged');
    return;
  }

  const [{ Context }, sttMod, svMod] = await Promise.all([
    import(pathToFileURL(cordisEntry).href),
    import(pathToFileURL(sttEntry).href),
    import(pathToFileURL(svEntry).href),
  ]);

  const root = await mkdtemp(join(tmpdir(), 'phytory-voice-real-dsh-'));
  registerLifoAfter(t, () => rm(root, { recursive: true, force: true }));
  const dataRoot = join(root, 'dsh-home', 'speech-to-text', 'sensevoice');
  const offlineModelDir = join(root, 'offline-sv');
  await mkdir(offlineModelDir, { recursive: true });
  await writeFile(join(offlineModelDir, 'model.int8.onnx'), 'REAL-DSH-MODEL');
  await writeFile(join(offlineModelDir, 'tokens.txt'), 'REAL-DSH-TOKENS');
  const offlineVadPath = join(root, 'silero_vad.onnx');
  await writeFile(offlineVadPath, 'REAL-DSH-VAD');

  const ctx = new Context();
  ctx.provide('subprocess', {
    spawn() {
      throw new Error('Must not spawn upstream worker during offline inspect');
    },
  });
  await ctx.plugin(sttMod.default, {
    defaultProvider: 'auto',
    autoOrder: ['deepseek-asr', 'sensevoice-local'],
  });
  let svFiber = await ctx.plugin(svMod, { dataRoot });

  // Wire a minimal loader facade that swaps the real SenseVoice fiber on entry.update()
  let currentEntry = {
    options: { id: 'speech-to-text-sensevoice', config: { dataRoot } },
    async update(nextOptions) {
      currentEntry.options = nextOptions;
      await svFiber.dispose();
      svFiber = await ctx.plugin(svMod, nextOptions.config);
    },
  };
  ctx.provide('loader', {
    entries: () => [currentEntry],
  });
  registerLifoAfter(t, async () => {
    await svFiber.dispose().catch(() => {});
    await ctx.stop?.().catch(() => {});
  });

  const runtime = createVoiceRuntime(ctx, {
    dataRoot,
    workerFactory: ({ paths }) => ({
      sendChunk() {},
      flush() {},
      cancel() {},
      async terminate() {},
      getRetainedAudioBytes() { return 0; },
      paths,
    }),
  });
  registerLifoAfter(t, () => runtime.dispose());
  const host = createInMemoryHost(runtime.nodeHandler, { prefix: '/thoughtdag' });

  // Initially real SenseVoice provider inspects disk cache asynchronously (checking -> unprepared)
  let initial = await host.get('/api/voice/status');
  assert.equal(initial.status, 200);
  const settleDeadline = Date.now() + 2000;
  while (initial.body.preparation.phase === 'checking' && Date.now() < settleDeadline) {
    await new Promise((r) => setTimeout(r, 10));
    initial = await host.get('/api/voice/status');
  }
  assert.equal(initial.body.preparation.phase, 'unprepared');

  // Missing offline path fails closed without network fetch
  const origFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    throw new Error('Offline validation must never fetch');
  };
  t.after(() => { globalThis.fetch = origFetch; });

  const missing = await host.post('/api/voice/prepare', {
    modelDirectory: join(root, 'does-not-exist'),
    vadModelPath: offlineVadPath,
    wait: true,
  });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, 'VOICE_PREPARE_FAILED');
  assert.equal(fetchCount, 0);

  // Valid offline import transitions real SenseVoice provider to standby and unlocks local streaming
  const valid = await host.post('/api/voice/prepare', {
    modelDirectory: offlineModelDir,
    vadModelPath: offlineVadPath,
    wait: true,
  });
  assert.equal(valid.status, 200);
  assert.equal(valid.body.ready, true);
  assert.equal(valid.body.offlineImported, true);
  assert.equal(valid.body.status.preparation.phase, 'standby');
  assert.equal(fetchCount, 0);

  const started = await host.post('/api/voice/session/start', { provider: 'sensevoice-local' });
  assert.equal(started.status, 200);
  assert.equal(started.body.providerId, 'sensevoice-local');
  assert.equal(started.body.mode, 'local-streaming');

  // Clearing offline paths resets to real SenseVoice online mode and delegates downloadSource + SHA-256 failure cleanly
  let fetchedUrls = [];
  globalThis.fetch = async (url, init = {}) => {
    fetchedUrls.push({ url: String(url), method: init.method ?? 'GET' });
    if (init.method === 'HEAD') return new Response(null, { status: 200 });
    return new Response(Buffer.from('CORRUPT-SHORT-PAYLOAD'), { status: 200 });
  };
  const cleared = await host.post('/api/voice/configure', {
    modelDirectory: null,
    vadModelPath: null,
  });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.status.preparation.phase, 'unprepared');

  const badDownload = await host.post('/api/voice/prepare', {
    downloadSource: 'https://hf-mirror.com',
    wait: true,
  });
  assert.equal(badDownload.status, 400);
  assert.equal(badDownload.body.code, 'VOICE_PREPARE_FAILED');
  assert.equal(badDownload.body.status.preparation.phase, 'failed');
  assert.equal(badDownload.body.status.preparation.downloadFailure?.reason, 'integrity');
  assert.ok(fetchedUrls.some((r) => r.url.startsWith('https://hf-mirror.com/')));
  assert.ok(fetchedUrls.every((r) => r.url.startsWith('https://hf-mirror.com/')), 'explicit mirror must bypass fallback');
});

test('voice runtime POST /api/voice/configure hot-toggles enabled status on GET /api/voice/status without restart (#336)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-voice-hot-toggle-'));
  registerLifoAfter(t, () => rm(root, { recursive: true, force: true }));
  const dataRoot = join(root, 'voice-data');
  const fake = createFakeSpeechHostContext({ dataRoot });
  const runtime = createVoiceRuntime(fake.ctx, {
    dataRoot,
    desktopCapabilities: { voiceListeningEnabled: true },
  });
  registerLifoAfter(t, () => runtime.dispose());
  const host = createInMemoryHost(runtime.nodeHandler, { prefix: '/thoughtdag' });

  const initial = await host.get('/api/voice/status');
  assert.equal(initial.status, 200);
  assert.equal(initial.body.enabled, true);

  const badToggle = await host.post('/api/voice/configure', { enabled: 'nope' });
  assert.equal(badToggle.status, 400);
  assert.equal((await host.get('/api/voice/status')).body.enabled, true);

  const disabled = await host.post('/api/voice/configure', { enabled: false });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.status.enabled, false);
  assert.equal((await host.get('/api/voice/status')).body.enabled, false);

  const reenabled = await host.post('/api/voice/configure', { enabled: true });
  assert.equal(reenabled.status, 200);
  assert.equal(reenabled.body.status.enabled, true);
  assert.equal((await host.get('/api/voice/status')).body.enabled, true);
});
