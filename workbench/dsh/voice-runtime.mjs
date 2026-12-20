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
  SENSEVOICE_ASSET_LOCK,
  VOICE_API_BASE_PATH,
  VOICE_DEFAULT_MIN_SPEECH_MS,
  VOICE_DEFAULT_MODEL_ORIGINS,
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

const ALLOWED_PROVIDERS = new Set(['auto', 'sensevoice-local', 'deepseek-asr']);
const MAX_VOICE_CHUNK_BODY_BYTES = 512 * 1024;
const MAX_STORED_STREAM_EVENTS = 256;
const MAX_CLOUD_UTTERANCE_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_CONCURRENT_STREAMS = 4;
const DEFAULT_STREAM_IDLE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_SSE_KEEPALIVE_MS = 20_000;
const SENSEVOICE_PROVIDER_ID = 'sensevoice-local';
const DEFAULT_PREPARE_WAIT_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_INSPECT_WAIT_TIMEOUT_MS = 10_000;
const WORKER_SCRIPT_PATH = fileURLToPath(new URL('./voice-streaming-worker.mjs', import.meta.url));

function isLocalPhaseReady(phase) {
  return phase === 'standby' || phase === 'ready' || phase === 'waking';
}

function isLocalPhaseTerminal(phase) {
  return phase === 'standby'
    || phase === 'ready'
    || phase === 'waking'
    || phase === 'failed'
    || phase === 'cancelled';
}

function normalizeUiPreparationPhase(phase) {
  if (phase === 'waking' || phase === 'loading') return 'checking';
  if (phase === 'unavailable') return 'unprepared';
  if (
    phase === 'unprepared'
    || phase === 'checking'
    || phase === 'downloading'
    || phase === 'cancelling'
    || phase === 'standby'
    || phase === 'ready'
    || phase === 'cancelled'
    || phase === 'failed'
  ) {
    return phase;
  }
  return 'unprepared';
}

function resolveLocalModelPaths({ dataRoot, modelDirectory, vadModelPath }) {
  const modelDir = modelDirectory ?? join(dataRoot, 'models', SENSEVOICE_ASSET_LOCK.model.subdir);
  return Object.freeze({
    model: join(modelDir, SENSEVOICE_ASSET_LOCK.model.name),
    tokens: join(modelDir, SENSEVOICE_ASSET_LOCK.tokens.name),
    vad: vadModelPath ?? join(dataRoot, 'models', SENSEVOICE_ASSET_LOCK.vad.subdir, SENSEVOICE_ASSET_LOCK.vad.name),
  });
}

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

export function spawnIsolatedVoiceWorker({
  paths,
  language,
  dshNodeModulesDir,
  workerScriptPath = WORKER_SCRIPT_PATH,
  onEvent,
  onError,
}) {
  const workerConfig = {
    model: paths.model,
    tokens: paths.tokens,
    vad: paths.vad,
    language: language || 'auto',
    dshNodeModulesDir: dshNodeModulesDir || '',
  };

  const child = spawn(
    process.execPath,
    [workerScriptPath, JSON.stringify(workerConfig)],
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
      sendLine({ type: 'close' });
      closed = true;
      rl.close();
      try {
        child.stdin?.end?.();
      } catch {
        /* ignore */
      }
      await new Promise((resolveExit) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(termTimer);
          clearTimeout(forceTimer);
          resolveExit();
        };
        const termTimer = setTimeout(() => {
          try {
            child.kill('SIGTERM');
          } catch {
            /* already exited */
          }
        }, 50);
        termTimer.unref?.();
        const forceTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            /* ignore */
          }
          finish();
        }, 500);
        forceTimer.unref?.();
        child.once('exit', finish);
        if (child.exitCode !== null || child.signalCode !== null) {
          finish();
        }
      });
    },
    getRetainedAudioBytes() {
      return 0;
    },
  };
}

export function createCloudAsrStreamAdapter({ speechToText, cloudTranscriber, language, onEvent }) {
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
      if (sampleCount === 0) return;
      const samples = new Int16Array(sampleCount);
      const view = new DataView(pcmBuf.buffer, pcmBuf.byteOffset, sampleCount * 2);
      for (let i = 0; i < sampleCount; i += 1) {
        samples[i] = view.getInt16(i * 2, true);
      }
      const rms = computePcm16Rms(samples);
      samples.fill(0);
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
  const dataRoot = resolveVoiceDataRoot(config);
  const dshNodeModulesDir = typeof config.dshNodeModulesDir === 'string' ? config.dshNodeModulesDir : '';
  const workerFactory = typeof config.workerFactory === 'function' ? config.workerFactory : null;
  const cloudTranscriber = typeof config.cloudTranscriber === 'function' ? config.cloudTranscriber : null;
  const ttsPort = config.ttsPort ?? createNoopTtsPlaybackPort();
  const nowFn = typeof config.nowFn === 'function' ? config.nowFn : () => Date.now();
  const maxConcurrentStreams = Number.isInteger(config.maxConcurrentStreams) && config.maxConcurrentStreams > 0
    ? config.maxConcurrentStreams
    : DEFAULT_MAX_CONCURRENT_STREAMS;
  const streamIdleTtlMs = Number.isFinite(config.streamIdleTtlMs) && config.streamIdleTtlMs >= 100
    ? Math.trunc(config.streamIdleTtlMs)
    : DEFAULT_STREAM_IDLE_TTL_MS;
  const sseKeepAliveMs = Number.isFinite(config.sseKeepAliveMs) && config.sseKeepAliveMs >= 10
    ? Math.trunc(config.sseKeepAliveMs)
    : DEFAULT_SSE_KEEPALIVE_MS;

  let configuredProvider = ALLOWED_PROVIDERS.has(config.voiceAsrProvider) ? config.voiceAsrProvider : 'auto';
  let voiceListeningEnabled = config.desktopCapabilities?.voiceListeningEnabled !== false;
  let configuredLanguage = typeof config.language === 'string' && config.language.trim() ? config.language.trim() : 'auto';
  let offlineModelDirectory = typeof config.voiceModelDirectory === 'string' && config.voiceModelDirectory.trim()
    ? resolve(config.voiceModelDirectory.trim())
    : null;
  let offlineVadModelPath = typeof config.voiceVadModelPath === 'string' && config.voiceVadModelPath.trim()
    ? resolve(config.voiceVadModelPath.trim())
    : null;
  let preferredDownloadSource = normalizeVoiceDownloadOrigin(config.downloadSource);

  const streams = new Map();
  let idleSweepTimer = null;

  function stopIdleSweepTimer() {
    if (idleSweepTimer !== null) {
      clearInterval(idleSweepTimer);
      idleSweepTimer = null;
    }
  }

  async function pruneIdleStreams() {
    const nowMs = nowFn();
    const expired = [];
    for (const [id, rec] of streams.entries()) {
      if (nowMs - rec.getLastActivityAt() >= streamIdleTtlMs) {
        expired.push([id, rec]);
      }
    }
    for (const [id] of expired) {
      streams.delete(id);
    }
    if (streams.size === 0) {
      stopIdleSweepTimer();
    }
    await Promise.allSettled(
      expired.map(async ([, rec]) => {
        rec.pushEvent({ type: 'closed', reason: 'idle_timeout' });
        rec.closeSseSubscribers();
        await Promise.resolve(rec.adapter.terminate());
      }),
    );
  }

  function ensureIdleSweepTimer() {
    if (idleSweepTimer !== null || streams.size === 0) return;
    const interval = Math.max(50, Math.min(30_000, Math.floor(streamIdleTtlMs / 2)));
    idleSweepTimer = setInterval(() => {
      void pruneIdleStreams().catch(() => {});
    }, interval);
    idleSweepTimer.unref?.();
  }

  async function terminateAllActiveStreams() {
    stopIdleSweepTimer();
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

  const configuredOrigins = Object.freeze(
    [...new Set(
      (Array.isArray(config.origins) ? config.origins : VOICE_DEFAULT_MODEL_ORIGINS)
        .map(normalizeVoiceDownloadOrigin)
        .filter(Boolean),
    )],
  );
  const defaultOrigins = configuredOrigins.length > 0 ? configuredOrigins : VOICE_DEFAULT_MODEL_ORIGINS;

  function getSpeechToText() {
    return safeService(ctx, 'speechToText');
  }

  function getSenseVoiceProvider(stt = getSpeechToText()) {
    if (!stt || typeof stt.snapshot !== 'function') return null;
    try {
      const snap = stt.snapshot();
      return snap?.providers?.find((p) => p?.id === SENSEVOICE_PROVIDER_ID) ?? null;
    } catch {
      return null;
    }
  }

  function getDownloadSources(svProvider = getSenseVoiceProvider()) {
    if (Array.isArray(svProvider?.downloadSources) && svProvider.downloadSources.length > 0) {
      return svProvider.downloadSources;
    }
    return defaultOrigins;
  }

  function validateAllowedDownloadSource(raw) {
    if (raw === null || raw === '') return null;
    const cleanOrigin = normalizeVoiceDownloadOrigin(raw);
    if (!cleanOrigin) {
      failHostRoute(400, 'Invalid downloadSource origin');
    }
    const allowedSources = getDownloadSources();
    if (!allowedSources.includes(cleanOrigin)) {
      failHostRoute(400, `Unsupported downloadSource origin: ${cleanOrigin}`);
    }
    return cleanOrigin;
  }

  function mapNativePreparation(svProvider = getSenseVoiceProvider()) {
    const rawPrep = svProvider?.preparation ?? { phase: 'unprepared' };
    const phase = normalizeUiPreparationPhase(rawPrep.phase);
    const offlineImported = Boolean(
      isLocalPhaseReady(rawPrep.phase) && (offlineModelDirectory || offlineVadModelPath),
    );
    const downloadSources = Array.isArray(svProvider?.downloadSources)
      ? svProvider.downloadSources
      : defaultOrigins;
    return Object.freeze({
      phase,
      step: typeof rawPrep.step === 'string' ? rawPrep.step : null,
      resource: rawPrep.phase === 'downloading' && typeof rawPrep.resource === 'string' ? rawPrep.resource : null,
      completedBytes: rawPrep.phase === 'downloading' && Number.isFinite(rawPrep.completedBytes)
        ? rawPrep.completedBytes
        : 0,
      totalBytes: rawPrep.phase === 'downloading' && Number.isFinite(rawPrep.totalBytes)
        ? rawPrep.totalBytes
        : 0,
      downloadSources,
      selectedSource: preferredDownloadSource,
      offlineImported,
      error: rawPrep.phase === 'failed' && typeof rawPrep.message === 'string' ? rawPrep.message : null,
      downloadFailure: rawPrep.phase === 'failed' && rawPrep.download ? rawPrep.download : null,
    });
  }

  async function reconfigureSenseVoiceEntry({ modelDirectory, vadModelPath }) {
    const loader = safeService(ctx, 'loader');
    const entries = typeof loader?.entries === 'function' ? [...loader.entries()] : [];
    const entry = entries.find((candidate) => candidate?.options?.id === 'speech-to-text-sensevoice');
    if (!entry || typeof entry.update !== 'function') {
      return false;
    }
    const currentConfig = entry.options?.config && typeof entry.options.config === 'object'
      ? { ...entry.options.config }
      : {};
    currentConfig.dataRoot = currentConfig.dataRoot || dataRoot;
    if (modelDirectory) currentConfig.modelDirectory = modelDirectory;
    else delete currentConfig.modelDirectory;
    if (vadModelPath) currentConfig.vadModelPath = vadModelPath;
    else delete currentConfig.vadModelPath;
    await entry.update({
      ...entry.options,
      config: currentConfig,
    });
    return true;
  }

  async function waitForNativeSenseVoice(stt, predicate, timeoutMs) {
    const readNow = () => getSenseVoiceProvider(stt)?.preparation ?? { phase: 'unprepared' };
    if (predicate(readNow())) return readNow();

    const ac = new AbortController();
    const timer = setTimeout(() => {
      ac.abort(new Error('Timed out waiting for native SenseVoice provider'));
    }, timeoutMs);
    timer.unref?.();

    try {
      if (typeof stt?.follow === 'function') {
        try {
          for await (const snap of stt.follow(ac.signal)) {
            const prep = snap?.providers?.find((p) => p?.id === SENSEVOICE_PROVIDER_ID)?.preparation
              ?? { phase: 'unprepared' };
            if (predicate(prep)) return prep;
          }
        } catch {
          /* aborted or stream ended; fall through to readNow() */
        }
        return readNow();
      }

      while (!ac.signal.aborted) {
        const current = readNow();
        if (predicate(current)) return current;
        await new Promise((resolveTick) => {
          const tick = setTimeout(resolveTick, 15);
          tick.unref?.();
        });
      }
      return readNow();
    } finally {
      clearTimeout(timer);
      ac.abort();
    }
  }

  async function cancelNativePreparation() {
    const stt = getSpeechToText();
    if (stt && typeof stt.cancelPreparation === 'function' && getSenseVoiceProvider(stt)) {
      await stt.cancelPreparation(SENSEVOICE_PROVIDER_ID).catch(() => {});
    }
  }

  function isCloudAsrAvailable() {
    if (cloudTranscriber) return true;
    const stt = getSpeechToText();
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
    const svProvider = getSenseVoiceProvider();
    const prep = mapNativePreparation(svProvider);
    const localReady = isLocalPhaseReady(svProvider?.preparation?.phase);
    const cloudAvailable = isCloudAsrAvailable();

    let resolvedProvider = configuredProvider;
    if (configuredProvider === 'auto') {
      resolvedProvider = localReady ? SENSEVOICE_PROVIDER_ID : (cloudAvailable ? 'deepseek-asr' : SENSEVOICE_PROVIDER_ID);
    }

    return {
      enabled: voiceListeningEnabled,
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
          id: SENSEVOICE_PROVIDER_ID,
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
    let lastActivityAt = nowFn();
    const events = [];
    const sseListeners = new Set();

    const touch = () => {
      lastActivityAt = nowFn();
    };

    const pushEvent = (payload) => {
      touch();
      const event = {
        seq: ++seq,
        at: nowFn(),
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
      touch,
      getLastActivityAt: () => lastActivityAt,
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
    const stt = getSpeechToText();
    const svProvider = getSenseVoiceProvider(stt);
    const localReady = isLocalPhaseReady(svProvider?.preparation?.phase);
    const localPaths = localReady
      ? resolveLocalModelPaths({
          dataRoot,
          modelDirectory: offlineModelDirectory,
          vadModelPath: offlineVadModelPath,
        })
      : null;
    const cloudAvailable = isCloudAsrAvailable();

    const makeLocalAdapter = () => {
      if (!localReady || !localPaths) {
        failHostRoute(503, 'Local SenseVoice model is not prepared yet', {
          code: 'MODEL_NOT_PREPARED',
        });
      }
      if (workerFactory) {
        return workerFactory({ paths: localPaths, language, onEvent });
      }
      return spawnIsolatedVoiceWorker({
        paths: localPaths,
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
        speechToText: stt,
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
    if (localReady && localPaths) {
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
      handle: async () => buildStatusSnapshot(),
    },
    {
      path: '/prepare',
      methods: ['POST'],
      handle: async ({ readBody }) => {
        const body = await readBody();
        // Validate ALL inputs before mutating any runtime state
        const nextModelDir = Object.hasOwn(body, 'modelDirectory')
          ? sanitizeOptionalAbsPath(body.modelDirectory)
          : offlineModelDirectory;
        const nextVadPath = Object.hasOwn(body, 'vadModelPath')
          ? sanitizeOptionalAbsPath(body.vadModelPath)
          : offlineVadModelPath;
        const explicitSource = Object.hasOwn(body, 'downloadSource')
          ? validateAllowedDownloadSource(body.downloadSource)
          : preferredDownloadSource;

        const stt = getSpeechToText();
        const svProvider = getSenseVoiceProvider(stt);
        if (!stt || !svProvider || typeof stt.prepare !== 'function') {
          failHostRoute(503, 'Native SenseVoice speech provider is unavailable', {
            code: 'VOICE_PROVIDER_UNAVAILABLE',
            details: { status: buildStatusSnapshot() },
          });
        }

        const offlineChanged = nextModelDir !== offlineModelDirectory || nextVadPath !== offlineVadModelPath;
        if (nextModelDir !== undefined) offlineModelDirectory = nextModelDir;
        if (nextVadPath !== undefined) offlineVadModelPath = nextVadPath;
        preferredDownloadSource = explicitSource;

        const isOffline = Boolean(offlineModelDirectory && offlineVadModelPath);
        let loaderUpdated = false;
        if (offlineChanged) {
          loaderUpdated = await reconfigureSenseVoiceEntry({
            modelDirectory: offlineModelDirectory,
            vadModelPath: offlineVadModelPath,
          });
          if (loaderUpdated) {
            await waitForNativeSenseVoice(
              stt,
              (prep) => prep.phase !== 'checking',
              DEFAULT_INSPECT_WAIT_TIMEOUT_MS,
            );
          }
        }

        const currentPhase = getSenseVoiceProvider(stt)?.preparation?.phase;
        if (isOffline && isLocalPhaseReady(currentPhase)) {
          return {
            ok: true,
            ready: true,
            offlineImported: true,
            status: buildStatusSnapshot(),
          };
        }
        if (isOffline && loaderUpdated && !isLocalPhaseReady(currentPhase)) {
          const message = getSenseVoiceProvider(stt)?.preparation?.message
            ?? 'Offline SenseVoice model or Silero VAD files are missing or invalid';
          failHostRoute(400, message, {
            code: 'VOICE_PREPARE_FAILED',
            details: { status: buildStatusSnapshot() },
          });
        }

        try {
          stt.prepare(
            SENSEVOICE_PROVIDER_ID,
            explicitSource ? { downloadSource: explicitSource } : undefined,
          );
        } catch (error) {
          failHostRoute(400, error instanceof Error ? error.message : 'Voice model preparation failed', {
            code: 'VOICE_PREPARE_FAILED',
            details: { status: buildStatusSnapshot() },
          });
        }

        if (body.wait === true || isOffline) {
          let sawActive = false;
          const settled = await waitForNativeSenseVoice(
            stt,
            (prep) => {
              if (prep.phase === 'checking' || prep.phase === 'downloading' || prep.phase === 'loading' || prep.phase === 'cancelling') {
                sawActive = true;
                return false;
              }
              return isLocalPhaseTerminal(prep.phase) || (sawActive && prep.phase === 'unprepared');
            },
            DEFAULT_PREPARE_WAIT_TIMEOUT_MS,
          );
          if (isLocalPhaseReady(settled.phase)) {
            return {
              ok: true,
              ready: true,
              offlineImported: Boolean(offlineModelDirectory || offlineVadModelPath),
              status: buildStatusSnapshot(),
            };
          }
          failHostRoute(400, settled.message ?? 'Voice model preparation failed', {
            code: 'VOICE_PREPARE_FAILED',
            details: { status: buildStatusSnapshot() },
          });
        }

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
        await terminateAllActiveStreams();
        await cancelNativePreparation();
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
        // Validate ALL fields before mutating any state
        let nextProvider = configuredProvider;
        const providerChanged = Object.hasOwn(body, 'provider');
        if (providerChanged) {
          if (!ALLOWED_PROVIDERS.has(body.provider)) {
            failHostRoute(400, `Invalid voice provider: ${String(body.provider)}`);
          }
          nextProvider = body.provider;
        }
        let nextLanguage = configuredLanguage;
        const languageChanged = Object.hasOwn(body, 'language')
          && typeof body.language === 'string'
          && body.language.trim() !== '';
        if (languageChanged) {
          nextLanguage = body.language.trim().slice(0, 32);
        }
        let offlineChanged = false;
        let nextModelDir = offlineModelDirectory;
        if (Object.hasOwn(body, 'modelDirectory')) {
          nextModelDir = sanitizeOptionalAbsPath(body.modelDirectory);
          offlineChanged = nextModelDir !== offlineModelDirectory;
        }
        let nextVadPath = offlineVadModelPath;
        if (Object.hasOwn(body, 'vadModelPath')) {
          nextVadPath = sanitizeOptionalAbsPath(body.vadModelPath);
          offlineChanged = offlineChanged || nextVadPath !== offlineVadModelPath;
        }
        let nextDownloadSource = preferredDownloadSource;
        if (Object.hasOwn(body, 'downloadSource')) {
          nextDownloadSource = validateAllowedDownloadSource(body.downloadSource);
        }
        let nextEnabled = voiceListeningEnabled;
        if (Object.hasOwn(body, 'enabled')) {
          if (typeof body.enabled !== 'boolean') {
            failHostRoute(400, 'enabled must be a boolean');
          }
          nextEnabled = body.enabled;
        }

        voiceListeningEnabled = nextEnabled;
        configuredProvider = nextProvider;
        configuredLanguage = nextLanguage;
        offlineModelDirectory = nextModelDir;
        offlineVadModelPath = nextVadPath;
        preferredDownloadSource = nextDownloadSource;

        const stt = getSpeechToText();
        if (offlineChanged) {
          const updated = await reconfigureSenseVoiceEntry({
            modelDirectory: offlineModelDirectory,
            vadModelPath: offlineVadModelPath,
          });
          if (updated && stt) {
            await waitForNativeSenseVoice(
              stt,
              (prep) => prep.phase !== 'checking',
              DEFAULT_INSPECT_WAIT_TIMEOUT_MS,
            );
          }
        }
        if ((providerChanged || languageChanged) && stt && typeof stt.configure === 'function') {
          const registeredIds = new Set(
            (typeof stt.snapshot === 'function' ? stt.snapshot()?.providers ?? [] : []).map((p) => p?.id),
          );
          const patch = {};
          if (providerChanged && (configuredProvider === 'auto' || registeredIds.has(configuredProvider))) {
            patch.providerId = configuredProvider;
          }
          if (languageChanged) {
            patch.language = configuredLanguage;
          }
          if (Object.keys(patch).length > 0) {
            await stt.configure(patch).catch(() => {});
          }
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
        await pruneIdleStreams();
        if (streams.size >= maxConcurrentStreams) {
          failHostRoute(429, `Maximum concurrent voice streams (${maxConcurrentStreams}) exceeded`, {
            code: 'MAX_STREAMS_EXCEEDED',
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
        ensureIdleSweepTimer();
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
        record.touch();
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
        record.touch();
        await Promise.resolve(record.adapter.flush());
        return { ok: true };
      },
    },
    {
      path: '/stop-all',
      methods: ['POST'],
      handle: async () => {
        const stoppedCount = streams.size;
        await cancelNativePreparation();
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
        if (streams.size === 0) {
          stopIdleSweepTimer();
        }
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
        record.touch();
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

        let cleaned = false;
        let keepAlive = null;
        let unsubscribe = () => {};
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          if (keepAlive !== null) {
            clearInterval(keepAlive);
            keepAlive = null;
          }
          unsubscribe();
        };

        try {
          for (const existing of record.eventsSince(since)) {
            res.write(`data: ${JSON.stringify(existing)}\n\n`);
          }
        } catch {
          cleanup();
          return HOST_ROUTE_RAW_HANDLED;
        }

        unsubscribe = record.subscribe((event) => {
          if (event === null) {
            cleanup();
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
            cleanup();
          }
        });

        keepAlive = setInterval(() => {
          try {
            res.write(': keepalive\n\n');
          } catch {
            cleanup();
          }
        }, sseKeepAliveMs);
        keepAlive.unref?.();

        req?.on?.('close', cleanup);
        res?.on?.('close', cleanup);
        res?.on?.('error', cleanup);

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
    await cancelNativePreparation();
    await terminateAllActiveStreams();
  }

  return Object.freeze({
    routes,
    nodeHandler: handlers.nodeHandler,
    fetchHandler: handlers.fetchHandler,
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
