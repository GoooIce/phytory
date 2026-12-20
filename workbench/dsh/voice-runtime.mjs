/**
 * Host Live Voice Listening Runtime, On-Demand Model Preparation API, Isolated Streaming
 * Worker Supervisor, Cloud ASR Fallback, and Reserved TTS Seam (ADR-0040 §2 / #309).
 *
 * Mounts authenticated dual-transport routes under `/thoughtdag/api/voice/*`:
 *   - GET  /api/voice/status
 *   - POST /api/voice/prepare
 *   - POST /api/voice/prepare/cancel
 *   - POST /api/voice/configure
 *   - POST /api/voice/session/start
 *   - GET  /api/voice/session/:streamId/events   (SSE or `?format=json&since=<seq>`)
 *   - POST /api/voice/session/:streamId/chunk
 *   - POST /api/voice/session/:streamId/flush
 *   - POST /api/voice/session/:streamId/stop
 *
 * All PCM audio frames stay strictly in RAM and are zeroed/released immediately after
 * utterance finalization, cancel, or stream stop.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  VOICE_API_BASE_PATH,
  VOICE_DEFAULT_MIN_SPEECH_MS,
  VOICE_DEFAULT_RMS_THRESHOLD,
  VOICE_DEFAULT_SILENCE_FINALIZE_MS,
  VOICE_PCM_SAMPLE_RATE,
  computePcm16Rms,
  createNoopTtsPlaybackPort,
  encodePcm16ToWav,
  normalizeVoiceDownloadOrigin,
} from '../../packages/workbench-protocols/src/voice-runtime-contract.mjs';
import {
  HOST_ROUTE_RAW_HANDLED,
  createDualTransportHandlers,
  failHostRoute,
  mountDualTransportRoutes,
  safeService,
} from './host-utils.mjs';
import { createVoiceModelManager } from './voice-model-manager.mjs';

const ALLOWED_PROVIDERS = new Set(['auto', 'sensevoice-local', 'deepseek-asr']);
const MAX_VOICE_CHUNK_BODY_BYTES = 512 * 1024;
const MAX_STORED_STREAM_EVENTS = 256;
const MAX_CLOUD_UTTERANCE_BYTES = 4 * 1024 * 1024;
const WORKER_SCRIPT_PATH = fileURLToPath(new URL('./voice-streaming-worker.mjs', import.meta.url));

function resolveVoiceDataRoot(config = {}) {
  const candidates = [
    config.dataRoot,
    config.voiceDataRoot,
    process.env.PHYTORY_DSH_HOME ? join(process.env.PHYTORY_DSH_HOME, 'speech-to-text', 'sensevoice') : null,
    process.env.DSH_HOME ? join(process.env.DSH_HOME, 'speech-to-text', 'sensevoice') : null,
    config.stateDir ? join(config.stateDir, 'speech-to-text', 'sensevoice') : null,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return resolve(candidate.trim());
    }
  }
  return join(tmpdir(), 'phytory-voice-cache');
}

function sanitizeOptionalAbsPath(raw) {
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes('\0') || trimmed.length > 1024 || !isAbsolute(trimmed)) {
    failHostRoute(400, 'Offline model path must be an absolute filesystem path');
  }
  return resolve(trimmed);
}

function spawnIsolatedVoiceWorker({ paths, language, dshNodeModulesDir, onEvent, onError }) {
  const workerConfig = {
    model: paths.model,
    tokens: paths.tokens,
    vad: paths.vad,
    language: language || 'auto',
    dshNodeModulesDir: dshNodeModulesDir || '',
  };

  const child = spawn(
    process.execPath,
    [WORKER_SCRIPT_PATH, JSON.stringify(workerConfig)],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
      },
    },
  );

  let closed = false;
  let stderrTail = '';
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const ev = JSON.parse(trimmed);
      if (ev && typeof ev === 'object' && ev.type !== 'ready') {
        onEvent(ev);
      }
    } catch {
      /* ignore non-JSON stdout lines */
    }
  });

  child.stderr?.on('data', (chunk) => {
    stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-4096);
  });

  child.once('exit', (code, signal) => {
    if (!closed && code !== 0 && signal !== 'SIGTERM' && signal !== 'SIGKILL') {
      onError?.(new Error(stderrTail.trim() || `Voice worker exited unexpectedly (code=${code})`));
    }
    closed = true;
    rl.close();
  });

  const sendLine = (obj) => {
    if (closed || !child.stdin || child.stdin.destroyed) return;
    try {
      child.stdin.write(`${JSON.stringify(obj)}\n`);
    } catch {
      /* ignore broken pipe */
    }
  };

  return {
    sendChunk(pcmBuf) {
      sendLine({ type: 'chunk', pcm16Base64: pcmBuf.toString('base64') });
    },
    flush() {
      sendLine({ type: 'flush' });
    },
    cancel() {
      sendLine({ type: 'cancel' });
    },
    async terminate() {
      if (closed) return;
      closed = true;
      sendLine({ type: 'close' });
      rl.close();
      try {
        child.kill('SIGTERM');
      } catch {
        /* already exited */
      }
      await new Promise((resolveExit) => {
        const forceTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            /* ignore */
          }
          resolveExit();
        }, 500);
        forceTimer.unref?.();
        child.once('exit', () => {
          clearTimeout(forceTimer);
          resolveExit();
        });
      });
    },
    getRetainedAudioBytes() {
      return 0;
    },
  };
}

function createCloudAsrStreamAdapter({ speechToText, cloudTranscriber, language, onEvent }) {
  const chunks = [];
  let totalBytes = 0;
  let speechMs = 0;
  let silenceMs = 0;
  let sustainedEmitted = false;
  let utteranceSeq = 0;
  let activeUtteranceId = null;
  let abortController = new AbortController();
  let closed = false;

  const zeroAndClear = () => {
    for (const buf of chunks) buf.fill(0);
    chunks.length = 0;
    totalBytes = 0;
    speechMs = 0;
    silenceMs = 0;
    sustainedEmitted = false;
    activeUtteranceId = null;
  };

  const transcribeBuffered = async () => {
    if (closed || totalBytes === 0) {
      zeroAndClear();
      return;
    }
    const utteranceId = activeUtteranceId ?? `cloud-utt-${++utteranceSeq}`;
    const durationMs = Math.round(speechMs);
    const mergedPcm = Buffer.concat(chunks, totalBytes);
    zeroAndClear();

    if (durationMs < VOICE_DEFAULT_MIN_SPEECH_MS) {
      mergedPcm.fill(0);
      onEvent({
        type: 'vad_state',
        speaking: false,
        sustained: false,
        noiseIgnored: true,
        durationMs,
        utteranceId,
      });
      return;
    }

    const wav = encodePcm16ToWav(mergedPcm, VOICE_PCM_SAMPLE_RATE);
    mergedPcm.fill(0);

    try {
      let transcript;
      if (typeof cloudTranscriber === 'function') {
        transcript = await cloudTranscriber({ audio: wav, language }, abortController.signal);
      } else if (speechToText && typeof speechToText.resolve === 'function' && typeof speechToText.transcribe === 'function') {
        const spec = speechToText.resolve({
          audio: wav,
          providerId: 'deepseek-asr',
          language,
        });
        transcript = await speechToText.transcribe(spec, abortController.signal);
      } else {
        throw new Error('Cloud ASR provider is unavailable');
      }
      const text = typeof transcript?.text === 'string' ? transcript.text.trim() : '';
      if (text) {
        onEvent({
          type: 'final',
          text,
          utteranceId,
          durationMs,
          audioSeconds: transcript?.audioSeconds ?? Number((durationMs / 1000).toFixed(3)),
        });
      }
    } catch (error) {
      if (!abortController.signal.aborted) {
        onEvent({
          type: 'error',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      wav.fill(0);
    }
  };

  return {
    sendChunk(pcmBuf) {
      if (closed || pcmBuf.byteLength === 0) return;
      const sampleCount = Math.floor(pcmBuf.byteLength / 2);
      const samples = new Int16Array(pcmBuf.buffer, pcmBuf.byteOffset, sampleCount);
      const rms = computePcm16Rms(samples);
      const chunkMs = (sampleCount / VOICE_PCM_SAMPLE_RATE) * 1000;

      if (rms >= VOICE_DEFAULT_RMS_THRESHOLD) {
        if (!activeUtteranceId) activeUtteranceId = `cloud-utt-${++utteranceSeq}`;
        silenceMs = 0;
        speechMs += chunkMs;
        if (totalBytes + pcmBuf.byteLength <= MAX_CLOUD_UTTERANCE_BYTES) {
          chunks.push(Buffer.from(pcmBuf));
          totalBytes += pcmBuf.byteLength;
        }
        if (!sustainedEmitted && speechMs >= VOICE_DEFAULT_MIN_SPEECH_MS) {
          sustainedEmitted = true;
          onEvent({
            type: 'vad_state',
            speaking: true,
            sustained: true,
            durationMs: Math.round(speechMs),
            utteranceId: activeUtteranceId,
          });
        }
      } else if (activeUtteranceId) {
        silenceMs += chunkMs;
        if (silenceMs >= VOICE_DEFAULT_SILENCE_FINALIZE_MS) {
          void transcribeBuffered();
        }
      }
    },
    async flush() {
      await transcribeBuffered();
    },
    cancel() {
      abortController.abort(new Error('Cloud ASR utterance cancelled'));
      abortController = new AbortController();
      zeroAndClear();
    },
    async terminate() {
      closed = true;
      abortController.abort(new Error('Cloud ASR stream closed'));
      zeroAndClear();
    },
    getRetainedAudioBytes() {
      return totalBytes;
    },
  };
}

export function createVoiceRuntime(ctx, config = {}) {
  const safeMode = Boolean(config?.safeMode);
  const dataRoot = resolveVoiceDataRoot(config);
  const dshNodeModulesDir = typeof config.dshNodeModulesDir === 'string' ? config.dshNodeModulesDir : '';
  const workerFactory = typeof config.workerFactory === 'function' ? config.workerFactory : null;
  const cloudTranscriber = typeof config.cloudTranscriber === 'function' ? config.cloudTranscriber : null;
  const ttsPort = config.ttsPort ?? createNoopTtsPlaybackPort();

  let configuredProvider = ALLOWED_PROVIDERS.has(config.voiceAsrProvider) ? config.voiceAsrProvider : 'auto';
  let configuredLanguage = typeof config.language === 'string' && config.language.trim() ? config.language.trim() : 'auto';
  let offlineModelDirectory = typeof config.voiceModelDirectory === 'string' && config.voiceModelDirectory.trim()
    ? resolve(config.voiceModelDirectory.trim())
    : null;
  let offlineVadModelPath = typeof config.voiceVadModelPath === 'string' && config.voiceVadModelPath.trim()
    ? resolve(config.voiceVadModelPath.trim())
    : null;
  let preferredDownloadSource = normalizeVoiceDownloadOrigin(config.downloadSource);

  const streams = new Map();

  async function terminateAllActiveStreams() {
    const active = [...streams.values()];
    streams.clear();
    await Promise.allSettled(
      active.map(async (stream) => {
        stream.pushEvent({ type: 'closed', reason: 'cancelled' });
        stream.closeSseSubscribers();
        await stream.adapter.terminate();
      }),
    );
  }

  const modelManager = createVoiceModelManager({
    dataRoot,
    ...(config.assets ? { assets: config.assets } : {}),
    ...(config.origins ? { origins: config.origins } : {}),
    ...(config.fetchFn ? { fetchFn: config.fetchFn } : {}),
    onCancelTerminateWorker: terminateAllActiveStreams,
  });

  function isCloudAsrAvailable() {
    if (cloudTranscriber) return true;
    const stt = safeService(ctx, 'speechToText');
    if (!stt || typeof stt.snapshot !== 'function') return false;
    try {
      const snap = stt.snapshot();
      const cloud = snap?.providers?.find((p) => p?.id === 'deepseek-asr' || p?.location === 'cloud');
      if (!cloud) return false;
      const phase = cloud.preparation?.phase ?? 'ready';
      return phase === 'ready' || phase === 'standby';
    } catch {
      return false;
    }
  }

  function buildStatusSnapshot() {
    const prep = modelManager.getSnapshot();
    const localReady = prep.phase === 'standby' || prep.phase === 'ready';
    const cloudAvailable = isCloudAsrAvailable();

    let resolvedProvider = configuredProvider;
    if (configuredProvider === 'auto') {
      resolvedProvider = localReady ? 'sensevoice-local' : (cloudAvailable ? 'deepseek-asr' : 'sensevoice-local');
    }

    return {
      safeMode,
      enabled: !safeMode && config.desktopCapabilities?.voiceListeningEnabled !== false,
      activeProvider: resolvedProvider,
      configuredProvider,
      language: configuredLanguage,
      downloadSources: prep.downloadSources,
      preferredDownloadSource,
      offlinePaths: {
        modelDirectory: offlineModelDirectory,
        vadModelPath: offlineVadModelPath,
      },
      preparation: prep,
      providers: [
        {
          id: 'sensevoice-local',
          name: 'SenseVoice-Small (INT8)',
          location: 'host-local',
          ready: localReady,
          phase: prep.phase,
          offlineImported: prep.offlineImported,
        },
        {
          id: 'deepseek-asr',
          name: 'DeepSeek Cloud ASR',
          location: 'cloud',
          ready: cloudAvailable,
          phase: cloudAvailable ? 'ready' : 'unavailable',
          offlineImported: false,
        },
      ],
      activeStreamsCount: streams.size,
      tts: ttsPort.snapshot(),
    };
  }

  function createStreamRecord({ streamId, providerId, mode, adapter }) {
    let seq = 0;
    const events = [];
    const sseListeners = new Set();

    const pushEvent = (payload) => {
      const event = {
        seq: ++seq,
        at: Date.now(),
        ...payload,
      };
      events.push(event);
      if (events.length > MAX_STORED_STREAM_EVENTS) {
        events.splice(0, events.length - MAX_STORED_STREAM_EVENTS);
      }
      for (const listener of [...sseListeners]) {
        try {
          listener(event);
        } catch {
          /* ignore closed sse */
        }
      }
      return event;
    };

    const closeSseSubscribers = () => {
      for (const listener of [...sseListeners]) {
        try {
          listener(null);
        } catch {
          /* ignore */
        }
      }
      sseListeners.clear();
    };

    return {
      streamId,
      providerId,
      mode,
      adapter,
      pushEvent,
      eventsSince(sinceSeq) {
        return events.filter((ev) => ev.seq > sinceSeq);
      },
      subscribe(listener) {
        sseListeners.add(listener);
        return () => {
          sseListeners.delete(listener);
        };
      },
      closeSseSubscribers,
    };
  }

  async function resolveAdapterForSession({ requestedProvider, language, onEvent }) {
    const choice = ALLOWED_PROVIDERS.has(requestedProvider) ? requestedProvider : configuredProvider;
    const inspected = await modelManager.inspect({
      modelDirectory: offlineModelDirectory,
      vadModelPath: offlineVadModelPath,
    });
    const cloudAvailable = isCloudAsrAvailable();

    const makeLocalAdapter = () => {
      if (!inspected.ready || !inspected.paths) {
        failHostRoute(503, 'Local SenseVoice model is not prepared yet', {
          code: 'MODEL_NOT_PREPARED',
        });
      }
      if (workerFactory) {
        return workerFactory({ paths: inspected.paths, language, onEvent });
      }
      return spawnIsolatedVoiceWorker({
        paths: inspected.paths,
        language,
        dshNodeModulesDir,
        onEvent,
        onError: (err) => onEvent({ type: 'error', message: err.message }),
      });
    };

    const makeCloudAdapter = () => {
      if (!cloudAvailable) {
        failHostRoute(503, 'Cloud ASR provider is unavailable', {
          code: 'CLOUD_ASR_UNAVAILABLE',
        });
      }
      return createCloudAsrStreamAdapter({
        speechToText: safeService(ctx, 'speechToText'),
        cloudTranscriber,
        language,
        onEvent,
      });
    };

    if (choice === 'sensevoice-local') {
      return {
        providerId: 'sensevoice-local',
        mode: 'local-streaming',
        fallbackFrom: null,
        adapter: makeLocalAdapter(),
      };
    }

    if (choice === 'deepseek-asr') {
      return {
        providerId: 'deepseek-asr',
        mode: 'cloud-asr',
        fallbackFrom: null,
        adapter: makeCloudAdapter(),
      };
    }

    // `auto`: prefer local verified streaming; seamlessly fall back to cloud ASR when available.
    if (inspected.ready && inspected.paths) {
      return {
        providerId: 'sensevoice-local',
        mode: 'local-streaming',
        fallbackFrom: null,
        adapter: makeLocalAdapter(),
      };
    }
    if (cloudAvailable) {
      return {
        providerId: 'deepseek-asr',
        mode: 'cloud-asr',
        fallbackFrom: 'sensevoice-local',
        adapter: makeCloudAdapter(),
      };
    }
    failHostRoute(503, 'Local SenseVoice model is not prepared and no cloud ASR is configured', {
      code: 'MODEL_NOT_PREPARED',
    });
  }

  const routes = [
    {
      path: '/status',
      methods: ['GET'],
      handle: async () => {
        if (modelManager.getSnapshot().phase === 'unprepared') {
          await modelManager.inspect({
            modelDirectory: offlineModelDirectory,
            vadModelPath: offlineVadModelPath,
          });
        }
        return buildStatusSnapshot();
      },
    },
    {
      path: '/prepare',
      methods: ['POST'],
      handle: async ({ readBody }) => {
        if (safeMode) {
          failHostRoute(403, 'Live Voice Listening is disabled in Safe Mode', {
            code: 'SAFE_MODE_DISABLED',
          });
        }
        const body = await readBody();
        const nextModelDir = Object.hasOwn(body, 'modelDirectory')
          ? sanitizeOptionalAbsPath(body.modelDirectory)
          : offlineModelDirectory;
        const nextVadPath = Object.hasOwn(body, 'vadModelPath')
          ? sanitizeOptionalAbsPath(body.vadModelPath)
          : offlineVadModelPath;
        if (nextModelDir !== undefined) offlineModelDirectory = nextModelDir;
        if (nextVadPath !== undefined) offlineVadModelPath = nextVadPath;

        const explicitSource = Object.hasOwn(body, 'downloadSource')
          ? (body.downloadSource === null || body.downloadSource === ''
            ? null
            : normalizeVoiceDownloadOrigin(body.downloadSource))
          : preferredDownloadSource;
        if (
          Object.hasOwn(body, 'downloadSource')
          && body.downloadSource !== null
          && body.downloadSource !== ''
          && !explicitSource
        ) {
          failHostRoute(400, 'Invalid downloadSource origin');
        }
        preferredDownloadSource = explicitSource;

        const prepPromise = modelManager.prepare({
          downloadSource: explicitSource,
          modelDirectory: offlineModelDirectory,
          vadModelPath: offlineVadModelPath,
        });

        const isOffline = Boolean(offlineModelDirectory && offlineVadModelPath);
        if (body.wait === true || isOffline) {
          try {
            const result = await prepPromise;
            return {
              ok: true,
              ready: result.ready,
              offlineImported: result.offlineImported,
              status: buildStatusSnapshot(),
            };
          } catch (error) {
            failHostRoute(400, error instanceof Error ? error.message : 'Voice model preparation failed', {
              code: 'VOICE_PREPARE_FAILED',
              details: { status: buildStatusSnapshot() },
            });
          }
        }

        void prepPromise.catch(() => {});
        return {
          ok: true,
          started: true,
          status: buildStatusSnapshot(),
        };
      },
    },
    {
      path: '/prepare/cancel',
      methods: ['POST'],
      handle: async () => {
        await modelManager.cancel();
        return {
          ok: true,
          cancelled: true,
          status: buildStatusSnapshot(),
        };
      },
    },
    {
      path: '/configure',
      methods: ['POST'],
      handle: async ({ readBody }) => {
        const body = await readBody();
        if (Object.hasOwn(body, 'provider')) {
          if (!ALLOWED_PROVIDERS.has(body.provider)) {
            failHostRoute(400, `Invalid voice provider: ${String(body.provider)}`);
          }
          configuredProvider = body.provider;
        }
        if (Object.hasOwn(body, 'language') && typeof body.language === 'string' && body.language.trim()) {
          configuredLanguage = body.language.trim().slice(0, 32);
        }
        let offlineChanged = false;
        if (Object.hasOwn(body, 'modelDirectory')) {
          offlineModelDirectory = sanitizeOptionalAbsPath(body.modelDirectory);
          offlineChanged = true;
        }
        if (Object.hasOwn(body, 'vadModelPath')) {
          offlineVadModelPath = sanitizeOptionalAbsPath(body.vadModelPath);
          offlineChanged = true;
        }
        if (Object.hasOwn(body, 'downloadSource')) {
          if (body.downloadSource === null || body.downloadSource === '') {
            preferredDownloadSource = null;
          } else {
            const cleanOrigin = normalizeVoiceDownloadOrigin(body.downloadSource);
            if (!cleanOrigin) failHostRoute(400, 'Invalid downloadSource origin');
            preferredDownloadSource = cleanOrigin;
          }
        }
        if (offlineChanged) {
          await modelManager.inspect({
            modelDirectory: offlineModelDirectory,
            vadModelPath: offlineVadModelPath,
          });
        }
        return {
          ok: true,
          status: buildStatusSnapshot(),
        };
      },
    },
    {
      path: '/session/start',
      methods: ['POST'],
      handle: async ({ readBody }) => {
        if (safeMode) {
          failHostRoute(403, 'Live Voice Listening is disabled in Safe Mode', {
            code: 'SAFE_MODE_DISABLED',
          });
        }
        const body = await readBody();
        const language = typeof body.language === 'string' && body.language.trim()
          ? body.language.trim()
          : configuredLanguage;
        const streamId = `vs-${randomUUID()}`;
        let record = null;
        const resolved = await resolveAdapterForSession({
          requestedProvider: body.provider,
          language,
          onEvent: (ev) => {
            record?.pushEvent(ev);
          },
        });
        record = createStreamRecord({
          streamId,
          providerId: resolved.providerId,
          mode: resolved.mode,
          adapter: resolved.adapter,
        });
        streams.set(streamId, record);
        if (resolved.fallbackFrom) {
          record.pushEvent({
            type: 'provider_fallback',
            from: resolved.fallbackFrom,
            to: resolved.providerId,
          });
        }
        return {
          ok: true,
          streamId,
          providerId: resolved.providerId,
          mode: resolved.mode,
          tts: ttsPort.snapshot(),
        };
      },
    },
    {
      path: '/session/:streamId/chunk',
      methods: ['POST'],
      handle: async ({ params, readBody }) => {
        const record = streams.get(params.streamId);
        if (!record) failHostRoute(404, 'Voice streaming session not found');
        const body = await readBody({ maxBytes: MAX_VOICE_CHUNK_BODY_BYTES });
        if (typeof body.pcm16Base64 !== 'string' || !body.pcm16Base64) {
          failHostRoute(400, 'pcm16Base64 is required');
        }
        const pcmBuf = Buffer.from(body.pcm16Base64, 'base64');
        try {
          record.adapter.sendChunk(pcmBuf);
        } finally {
          pcmBuf.fill(0);
        }
        return { ok: true };
      },
    },
    {
      path: '/session/:streamId/flush',
      methods: ['POST'],
      handle: async ({ params }) => {
        const record = streams.get(params.streamId);
        if (!record) failHostRoute(404, 'Voice streaming session not found');
        await Promise.resolve(record.adapter.flush());
        return { ok: true };
      },
    },
    {
      path: '/stop-all',
      methods: ['POST'],
      handle: async () => {
        const stoppedCount = streams.size;
        await modelManager.cancel();
        await terminateAllActiveStreams();
        return {
          ok: true,
          stoppedCount,
        };
      },
    },
    {
      path: '/session/:streamId/stop',
      methods: ['POST'],
      handle: async ({ params }) => {
        const record = streams.get(params.streamId);
        if (!record) return { ok: true, alreadyStopped: true };
        streams.delete(params.streamId);
        record.pushEvent({ type: 'closed', reason: 'stopped' });
        record.closeSseSubscribers();
        await Promise.resolve(record.adapter.terminate());
        return { ok: true };
      },
    },
    {
      path: '/session/:streamId/events',
      methods: ['GET'],
      handle: async ({ params, searchParams, req, res, transport }) => {
        const record = streams.get(params.streamId);
        if (!record) failHostRoute(404, 'Voice streaming session not found');
        const rawSince = searchParams.get('since');
        const since = rawSince ? Number(rawSince) : 0;
        if (!Number.isFinite(since) || since < 0) {
          failHostRoute(400, 'Invalid since cursor');
        }

        const wantJson = searchParams.get('format') === 'json' || transport === 'fetch';
        if (wantJson) {
          const slice = record.eventsSince(since);
          const nextSeq = slice.length > 0 ? slice[slice.length - 1].seq : since;
          return {
            streamId: record.streamId,
            providerId: record.providerId,
            events: slice,
            nextSeq,
          };
        }

        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });

        for (const existing of record.eventsSince(since)) {
          res.write(`data: ${JSON.stringify(existing)}\n\n`);
        }

        const unsubscribe = record.subscribe((event) => {
          if (event === null) {
            try {
              res.end();
            } catch {
              /* ignore */
            }
            return;
          }
          try {
            res.write(`data: ${JSON.stringify(event)}\n\n`);
          } catch {
            unsubscribe();
          }
        });

        const keepAlive = setInterval(() => {
          try {
            res.write(': keepalive\n\n');
          } catch {
            clearInterval(keepAlive);
          }
        }, 20_000);
        keepAlive.unref?.();

        req?.on?.('close', () => {
          clearInterval(keepAlive);
          unsubscribe();
        });

        return HOST_ROUTE_RAW_HANDLED;
      },
    },
  ];

  const handlers = createDualTransportHandlers({
    routes,
    basePath: VOICE_API_BASE_PATH,
    mountPrefix: config.mountPrefix,
    trustedHosts: config.trustedHosts,
    maxBodyBytes: MAX_VOICE_CHUNK_BODY_BYTES,
  });

  async function dispose() {
    await modelManager.cancel();
    await terminateAllActiveStreams();
  }

  return Object.freeze({
    routes,
    nodeHandler: handlers.nodeHandler,
    fetchHandler: handlers.fetchHandler,
    modelManager,
    ttsPort,
    getStatus: buildStatusSnapshot,
    dispose,
  });
}

export function registerVoiceRuntime(ctx, config = {}) {
  const runtime = createVoiceRuntime(ctx, config);
  const unmount = mountDualTransportRoutes(ctx, {
    basePath: VOICE_API_BASE_PATH,
    webServerKind: 'prefix',
    webServerLabel: 'workbench live voice runtime',
    routes: runtime.routes,
    mountPrefix: config.mountPrefix,
    trustedHosts: config.trustedHosts,
    maxBodyBytes: MAX_VOICE_CHUNK_BODY_BYTES,
    nodeHandler: runtime.nodeHandler,
    fetchHandler: runtime.fetchHandler,
  });

  const teardown = () => {
    unmount();
    void runtime.dispose();
  };

  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => teardown, 'workbench live voice runtime lifecycle');
  }

  return teardown;
}
