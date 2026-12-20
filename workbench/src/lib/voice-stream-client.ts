/**
 * Renderer-side Web Audio 16 kHz Mono PCM16 Capture & Authenticated Loopback
 * Voice Runtime Client (ADR-0040 §2 / #309).
 *
 * Strictly audio-only (`video: false`), zero disk writes, immediate track/context/RAM
 * release on stop, and explicit macOS microphone permission status pre-check so denied
 * state surfaces bilingual system settings recovery rather than silent failure.
 */
import type { DesktopVoiceAsrProvider } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  VOICE_API_BASE_PATH,
  VOICE_PCM_SAMPLE_RATE,
  type TtsPlaybackSnapshot,
} from '../../../packages/workbench-protocols/src/voice-runtime-contract.mjs';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
} from './host-environment-port.ts';
import type {
  VoiceListeningMode,
  VoiceOrchestrator,
} from './voice-orchestrator-store.ts';

const DEFAULT_VOICE_API_URL = `/thoughtdag${VOICE_API_BASE_PATH}`;

export type VoicePreparationPhase =
  | 'unprepared'
  | 'checking'
  | 'downloading'
  | 'cancelling'
  | 'standby'
  | 'ready'
  | 'cancelled'
  | 'failed';

export interface VoicePreparationSnapshot {
  readonly phase: VoicePreparationPhase;
  readonly step: string | null;
  readonly resource: string | null;
  readonly completedBytes: number;
  readonly totalBytes: number;
  readonly downloadSources: readonly string[];
  readonly selectedSource: string | null;
  readonly offlineImported: boolean;
  readonly error: string | null;
  readonly downloadFailure: {
    readonly resource: string;
    readonly source: string;
    readonly reason: string;
    readonly status?: number;
    readonly code?: string;
  } | null;
}

export interface VoiceProviderStatusItem {
  readonly id: 'sensevoice-local' | 'deepseek-asr' | string;
  readonly name: string;
  readonly location: 'host-local' | 'cloud';
  readonly ready: boolean;
  readonly phase: string;
  readonly offlineImported: boolean;
}

export interface VoiceRuntimeStatusSnapshot {
  readonly enabled: boolean;
  readonly activeProvider: DesktopVoiceAsrProvider;
  readonly configuredProvider: DesktopVoiceAsrProvider;
  readonly language: string;
  readonly downloadSources: readonly string[];
  readonly preferredDownloadSource: string | null;
  readonly offlinePaths: {
    readonly modelDirectory: string | null;
    readonly vadModelPath: string | null;
  };
  readonly preparation: VoicePreparationSnapshot;
  readonly providers: readonly VoiceProviderStatusItem[];
  readonly activeStreamsCount: number;
  readonly tts: TtsPlaybackSnapshot;
}

export interface VoiceStreamServerEvent {
  readonly seq?: number;
  readonly type: 'vad_state' | 'partial' | 'final' | 'provider_fallback' | 'error' | 'closed' | string;
  readonly text?: string;
  readonly speaking?: boolean;
  readonly sustained?: boolean;
  readonly noiseIgnored?: boolean;
  readonly durationMs?: number;
  readonly utteranceId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly message?: string;
}

export interface VoiceHostClient {
  fetchStatus(): Promise<VoiceRuntimeStatusSnapshot>;
  startPreparation(input?: {
    downloadSource?: string | null;
    modelDirectory?: string | null;
    vadModelPath?: string | null;
    wait?: boolean;
  }): Promise<{ ok: boolean; started?: boolean; ready?: boolean; offlineImported?: boolean; status?: VoiceRuntimeStatusSnapshot }>;
  cancelPreparation(): Promise<{ ok: boolean; cancelled: boolean; status?: VoiceRuntimeStatusSnapshot }>;
  configure(patch: {
    provider?: DesktopVoiceAsrProvider;
    language?: string;
    modelDirectory?: string | null;
    vadModelPath?: string | null;
    downloadSource?: string | null;
  }): Promise<{ ok: boolean; status?: VoiceRuntimeStatusSnapshot }>;
  startStreamSession(input?: {
    provider?: DesktopVoiceAsrProvider;
    language?: string;
  }): Promise<{ ok: boolean; streamId: string; providerId: string; mode: 'local-streaming' | 'cloud-asr' }>;
  sendPcm16Chunk(streamId: string, pcm16: Int16Array): Promise<void>;
  flushStream(streamId: string): Promise<void>;
  stopStream(streamId: string): Promise<void>;
  subscribeStreamEvents(streamId: string, onEvent: (ev: VoiceStreamServerEvent) => void): () => void;
}

export interface VoiceAudioCaptureHandle {
  stop(): void;
}

export type VoiceAudioCaptureFactory = (input: {
  onPcm16Chunk: (pcm: Int16Array) => void;
}) => Promise<VoiceAudioCaptureHandle>;

/**
 * Downsample mono Float32 audio frames into 16 kHz signed 16-bit PCM purely in RAM.
 */
export function downsampleFloat32ToPcm16(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate = VOICE_PCM_SAMPLE_RATE,
): Int16Array {
  if (input.length === 0) return new Int16Array(0);
  const srcRate = inputSampleRate > 0 ? inputSampleRate : targetSampleRate;
  const ratio = srcRate / targetSampleRate;
  const outputLength = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outputLength);

  for (let i = 0; i < outputLength; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j += 1) {
      sum += input[j];
    }
    const avg = sum / (end - start);
    const clamped = Math.max(-1, Math.min(1, avg));
    out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  }
  return out;
}

/**
 * Encode an in-memory PCM16 buffer to base64 without touching disk.
 */
export function encodePcm16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + step)));
  }
  return btoa(binary);
}

async function parseJsonOrThrow(response: Response, fallbackMsg: string): Promise<Record<string, unknown>> {
  let payload: Record<string, unknown> = {};
  try {
    payload = (await response.json()) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const err = new Error(typeof payload.error === 'string' ? payload.error : `${fallbackMsg} (HTTP ${response.status})`) as Error & {
      status?: number;
      code?: string;
    };
    err.status = response.status;
    if (typeof payload.code === 'string') err.code = payload.code;
    throw err;
  }
  return payload;
}

export function createVoiceHostClient(options: {
  fetchImpl?: typeof fetch;
  baseUrl?: string;
} = {}): VoiceHostClient {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const baseUrl = (options.baseUrl ?? DEFAULT_VOICE_API_URL).replace(/\/+$/, '');

  const postJson = async (path: string, body: unknown) => {
    const res = await fetchFn(`${baseUrl}${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    return parseJsonOrThrow(res, `POST ${path} failed`);
  };

  return {
    async fetchStatus() {
      const res = await fetchFn(`${baseUrl}/status`, {
        method: 'GET',
        credentials: 'same-origin',
      });
      return (await parseJsonOrThrow(res, 'GET /status failed')) as unknown as VoiceRuntimeStatusSnapshot;
    },
    async startPreparation(input = {}) {
      return (await postJson('/prepare', input)) as {
        ok: boolean;
        started?: boolean;
        ready?: boolean;
        offlineImported?: boolean;
        status?: VoiceRuntimeStatusSnapshot;
      };
    },
    async cancelPreparation() {
      return (await postJson('/prepare/cancel', {})) as {
        ok: boolean;
        cancelled: boolean;
        status?: VoiceRuntimeStatusSnapshot;
      };
    },
    async configure(patch) {
      return (await postJson('/configure', patch)) as {
        ok: boolean;
        status?: VoiceRuntimeStatusSnapshot;
      };
    },
    async startStreamSession(input = {}) {
      return (await postJson('/session/start', input)) as {
        ok: boolean;
        streamId: string;
        providerId: string;
        mode: 'local-streaming' | 'cloud-asr';
      };
    },
    async sendPcm16Chunk(streamId, pcm16) {
      const pcm16Base64 = encodePcm16ToBase64(pcm16);
      await postJson(`/session/${encodeURIComponent(streamId)}/chunk`, { pcm16Base64 });
    },
    async flushStream(streamId) {
      await postJson(`/session/${encodeURIComponent(streamId)}/flush`, {});
    },
    async stopStream(streamId) {
      await postJson(`/session/${encodeURIComponent(streamId)}/stop`, {});
    },
    subscribeStreamEvents(streamId, onEvent) {
      const encodedId = encodeURIComponent(streamId);
      if (typeof EventSource !== 'undefined') {
        const es = new EventSource(`${baseUrl}/session/${encodedId}/events`, {
          withCredentials: true,
        });
        es.onmessage = (msg) => {
          try {
            const parsed = JSON.parse(msg.data) as VoiceStreamServerEvent;
            if (parsed && typeof parsed === 'object') {
              onEvent(parsed);
              if (parsed.type === 'closed') {
                es.close();
              }
            }
          } catch {
            /* ignore malformed SSE frame */
          }
        };
        es.onerror = () => {
          /* browser EventSource reconnects or stops on close */
        };
        return () => {
          es.close();
        };
      }

      // Polling fallback when EventSource is unavailable (e.g. non-DOM environments)
      let stopped = false;
      let cursor = 0;
      let pollTimer: ReturnType<typeof setTimeout> | null = null;
      const poll = async () => {
        if (stopped) return;
        try {
          const res = await fetchFn(`${baseUrl}/session/${encodedId}/events?format=json&since=${cursor}`, {
            method: 'GET',
            credentials: 'same-origin',
          });
          if (res.ok) {
            const payload = (await res.json()) as { events?: VoiceStreamServerEvent[]; nextSeq?: number };
            if (Array.isArray(payload.events)) {
              for (const ev of payload.events) {
                if (stopped) break;
                onEvent(ev);
                if (ev?.type === 'closed') {
                  stopped = true;
                  break;
                }
              }
            }
            if (typeof payload.nextSeq === 'number') cursor = payload.nextSeq;
          }
        } catch {
          /* ignore transient poll failures */
        }
        if (!stopped) {
          pollTimer = setTimeout(() => {
            pollTimer = null;
            void poll();
          }, 250);
          (pollTimer as { unref?: () => void }).unref?.();
        }
      };
      void poll();
      return () => {
        stopped = true;
        if (pollTimer !== null) {
          clearTimeout(pollTimer);
          pollTimer = null;
        }
      };
    },
  };
}

/**
 * Default browser Web Audio microphone capture strictly requesting audio only (`video: false`).
 * Releases tracks, nodes, and AudioContext immediately on `stop()`.
 */
async function startBrowserAudioCapture({
  onPcm16Chunk,
}: {
  onPcm16Chunk: (pcm: Int16Array) => void;
}): Promise<VoiceAudioCaptureHandle> {
  if (
    typeof navigator === 'undefined'
    || !navigator.mediaDevices
    || typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    throw new Error('Microphone capture API (navigator.mediaDevices.getUserMedia) is unavailable');
  }

  // Strictly audio-only (NEVER request video).
  const mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: false,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });

  const AudioCtx = (globalThis as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  }).AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

  if (!AudioCtx) {
    for (const track of mediaStream.getTracks()) track.stop();
    throw new Error('Web Audio AudioContext is unavailable');
  }

  const audioCtx = new AudioCtx();
  const source = audioCtx.createMediaStreamSource(mediaStream);
  const processor = audioCtx.createScriptProcessor(4096, 1, 1);
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;

  let stopped = false;
  processor.onaudioprocess = (event: AudioProcessingEvent) => {
    if (stopped) return;
    const channel = event.inputBuffer.getChannelData(0);
    const pcm16 = downsampleFloat32ToPcm16(channel, audioCtx.sampleRate, VOICE_PCM_SAMPLE_RATE);
    try {
      onPcm16Chunk(pcm16);
    } finally {
      pcm16.fill(0);
    }
  };

  source.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(audioCtx.destination);

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      try { processor.disconnect(); } catch { /* ignore */ }
      try { source.disconnect(); } catch { /* ignore */ }
      try { silentGain.disconnect(); } catch { /* ignore */ }
      for (const track of mediaStream.getTracks()) {
        try { track.stop(); } catch { /* ignore */ }
      }
      void audioCtx.close().catch(() => {});
    },
  };
}

export interface LiveVoiceStartResult {
  readonly ok: boolean;
  readonly code?: 'MICROPHONE_PERMISSION_DENIED' | 'MODEL_NOT_PREPARED' | 'START_FAILED';
  readonly message?: string;
  readonly streamId?: string;
  readonly providerId?: string;
}

export interface LiveVoiceCaptureSession {
  start(): Promise<LiveVoiceStartResult>;
  stop(): Promise<void>;
  isActive(): boolean;
}

export function createLiveVoiceCaptureSession(options: {
  orchestrator: VoiceOrchestrator;
  hostClient?: VoiceHostClient;
  env?: HostEnvironmentPort;
  mode: VoiceListeningMode;
  sessionId: string | null;
  workspaceId: string | null;
  provider?: DesktopVoiceAsrProvider;
  language?: string;
  maxQueuedChunks?: number;
  audioCaptureFactory?: VoiceAudioCaptureFactory;
}): LiveVoiceCaptureSession {
  const env = options.env ?? getDefaultHostEnvironmentPort();
  const hostClient = options.hostClient ?? createVoiceHostClient({
    fetchImpl: env.runtime.fetch ?? globalThis.fetch,
  });
  const captureFactory = options.audioCaptureFactory ?? startBrowserAudioCapture;
  const maxQueuedChunks = Math.max(1, Math.trunc(options.maxQueuedChunks ?? 16));

  let active = false;
  let streamId: string | null = null;
  let unsubscribeEvents: (() => void) | null = null;
  let captureHandle: VoiceAudioCaptureHandle | null = null;
  let startEpoch = 0;
  let startInFlight: Promise<LiveVoiceStartResult> | null = null;
  const pendingChunks: Int16Array[] = [];
  let drainingChunks = false;

  const clearPendingChunks = () => {
    while (pendingChunks.length > 0) {
      const chunk = pendingChunks.shift();
      chunk?.fill(0);
    }
  };

  const drainPendingChunks = () => {
    if (drainingChunks) return;
    drainingChunks = true;
    void (async () => {
      try {
        while (active && streamId && pendingChunks.length > 0) {
          const next = pendingChunks.shift();
          if (!next) continue;
          const targetStreamId = streamId;
          try {
            await hostClient.sendPcm16Chunk(targetStreamId, next);
          } catch {
            /* isolate transient chunk upload error */
          } finally {
            next.fill(0);
          }
        }
      } finally {
        drainingChunks = false;
        if (!active) {
          clearPendingChunks();
        } else if (pendingChunks.length > 0 && streamId) {
          drainPendingChunks();
        }
      }
    })();
  };

  const cleanup = async () => {
    const sid = streamId;
    active = false;
    streamId = null;
    clearPendingChunks();

    if (captureHandle) {
      try { captureHandle.stop(); } catch { /* ignore */ }
      captureHandle = null;
    }
    if (unsubscribeEvents) {
      try { unsubscribeEvents(); } catch { /* ignore */ }
      unsubscribeEvents = null;
    }
    if (sid) {
      await hostClient.stopStream(sid).catch(() => {});
    }
    options.orchestrator.stopListening();
  };

  return {
    async start() {
      if (active) {
        return { ok: true, streamId: streamId ?? undefined };
      }
      if (startInFlight) {
        return startInFlight;
      }

      const myEpoch = ++startEpoch;
      const runStart = (async (): Promise<LiveVoiceStartResult> => {
        // Check macOS/OS microphone permission BEFORE requesting getUserMedia
        const permBridge = env.getDesktopBridge()?.permissions;
        if (permBridge && typeof permBridge.getMediaStatus === 'function') {
          try {
            const mediaStatus = await permBridge.getMediaStatus();
            if (myEpoch !== startEpoch) {
              return { ok: false, code: 'START_FAILED', message: 'Voice capture start aborted' };
            }
            if (mediaStatus?.microphone === 'denied' || mediaStatus?.microphone === 'restricted') {
              return {
                ok: false,
                code: 'MICROPHONE_PERMISSION_DENIED',
                message: 'Microphone permission is denied in OS settings',
              };
            }
          } catch {
            /* continue if status probe unsupported */
          }
        }

        if (myEpoch !== startEpoch) {
          return { ok: false, code: 'START_FAILED', message: 'Voice capture start aborted' };
        }

        try {
          const started = await hostClient.startStreamSession({
            provider: options.provider,
            language: options.language,
          });
          if (myEpoch !== startEpoch) {
            await hostClient.stopStream(started.streamId).catch(() => {});
            return { ok: false, code: 'START_FAILED', message: 'Voice capture start aborted' };
          }
          streamId = started.streamId;
          active = true;

          options.orchestrator.startListening({
            mode: options.mode,
            sessionId: options.sessionId,
            workspaceId: options.workspaceId,
            providerId: started.providerId,
          });

          unsubscribeEvents = hostClient.subscribeStreamEvents(started.streamId, (ev) => {
            if (!active) return;
            if (ev.type === 'closed') {
              void cleanup();
              return;
            }
            if (ev.type === 'vad_state') {
              if (ev.noiseIgnored) {
                options.orchestrator.handleVadEvent({
                  type: 'noise_ignored',
                  durationMs: ev.durationMs,
                  utteranceId: ev.utteranceId,
                });
              } else if (ev.speaking && ev.sustained) {
                options.orchestrator.handleVadEvent({
                  type: 'speech_sustained',
                  durationMs: ev.durationMs,
                  utteranceId: ev.utteranceId,
                });
              } else if (ev.speaking) {
                options.orchestrator.handleVadEvent({
                  type: 'speech_onset',
                  durationMs: ev.durationMs,
                  utteranceId: ev.utteranceId,
                });
              } else {
                options.orchestrator.handleVadEvent({
                  type: 'silence',
                  durationMs: ev.durationMs,
                  utteranceId: ev.utteranceId,
                });
              }
            } else if (ev.type === 'partial' && typeof ev.text === 'string') {
              options.orchestrator.handlePartialTranscript(ev.text);
            } else if (ev.type === 'final' && typeof ev.text === 'string') {
              void options.orchestrator.handleFinalTranscript(ev.text);
            } else if (ev.type === 'provider_fallback' && typeof ev.to === 'string') {
              options.orchestrator.setProviderId(ev.to);
            } else if (ev.type === 'error' && typeof ev.message === 'string') {
              options.orchestrator.setError(ev.message);
            }
          });

          const handle = await captureFactory({
            onPcm16Chunk: (pcm) => {
              if (!active || !streamId) return;
              const copy = new Int16Array(pcm);
              while (pendingChunks.length >= maxQueuedChunks) {
                const dropped = pendingChunks.shift();
                dropped?.fill(0);
              }
              pendingChunks.push(copy);
              drainPendingChunks();
            },
          });

          if (myEpoch !== startEpoch || !active) {
            try { handle.stop(); } catch { /* ignore */ }
            await cleanup();
            return { ok: false, code: 'START_FAILED', message: 'Voice capture start aborted' };
          }
          captureHandle = handle;

          return {
            ok: true,
            streamId: started.streamId,
            providerId: started.providerId,
          };
        } catch (error) {
          await cleanup();
          const err = error as Error & { code?: string; name?: string };
          if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
            return {
              ok: false,
              code: 'MICROPHONE_PERMISSION_DENIED',
              message: err.message,
            };
          }
          if (err?.code === 'MODEL_NOT_PREPARED') {
            return {
              ok: false,
              code: 'MODEL_NOT_PREPARED',
              message: err.message,
            };
          }
          return {
            ok: false,
            code: 'START_FAILED',
            message: err instanceof Error ? err.message : String(error),
          };
        }
      })();

      startInFlight = runStart.finally(() => {
        if (startInFlight === runStart) {
          startInFlight = null;
        }
      });
      return runStart;
    },
    async stop() {
      startEpoch += 1;
      await cleanup();
    },
    isActive() {
      return active;
    },
  };
}
