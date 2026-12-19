/**
 * Isolated Always-On Local Streaming Speech Engine & Child Process Entrypoint
 * (`SenseVoice-Small int8` + `Silero VAD` via `sherpa-onnx-node`, ADR-0040 §2 / #309).
 *
 * Hard invariants:
 * - Electron V8 Memory Cage safety: EVERY native buffer extraction (`Vad.front(false)` and
 *   `CircularBuffer.get(start, n, false)`) MUST pass explicit `false` so native external
 *   ArrayBuffers are never handed to V8.
 * - Strictly RAM-only transient audio: zero filesystem writes; every PCM buffer is zeroed
 *   and released immediately after utterance finalization, noise discard, cancel, or close.
 * - Noise/cough debounce (`minSpeechMs`, default 300ms) + RMS energy gate prevent transient
 *   clicks or coughs from emitting sustained onset or final transcripts.
 */
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  VOICE_DEFAULT_MIN_SPEECH_MS,
  VOICE_DEFAULT_PARTIAL_INTERVAL_MS,
  VOICE_DEFAULT_RMS_THRESHOLD,
  VOICE_DEFAULT_SILENCE_FINALIZE_MS,
  VOICE_PCM_SAMPLE_RATE,
  computePcm16Rms,
} from '../../packages/workbench-protocols/src/voice-runtime-contract.mjs';

const SILERO_WINDOW_SAMPLES = 512;
const DEFAULT_MAX_UTTERANCE_SECONDS = 30;
const DEFAULT_THREADS = 2;

function toFloat32Samples(pcmInput) {
  if (pcmInput instanceof Float32Array) {
    return new Float32Array(pcmInput);
  }
  if (pcmInput instanceof Int16Array) {
    const out = new Float32Array(pcmInput.length);
    for (let i = 0; i < pcmInput.length; i += 1) {
      out[i] = pcmInput[i] / 32768;
    }
    return out;
  }
  const bytes = pcmInput instanceof Uint8Array
    ? pcmInput
    : new Uint8Array(pcmInput.buffer, pcmInput.byteOffset ?? 0, pcmInput.byteLength);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = view.getInt16(i * 2, true) / 32768;
  }
  return out;
}

function mergeFloat32Chunks(chunks) {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const merged = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

function zeroFloat32Chunks(chunks) {
  for (const chunk of chunks) {
    chunk.fill(0);
  }
  chunks.length = 0;
}

/**
 * Create a streaming speech engine backed by `sherpa-onnx-node` (or an injected fake in tests).
 */
export function createStreamingSpeechEngine({
  sherpa,
  config = {},
  onEvent = () => {},
  now = () => Date.now(),
} = {}) {
  if (!sherpa || typeof sherpa.OfflineRecognizer !== 'function' || typeof sherpa.Vad !== 'function') {
    throw new TypeError('sherpa-onnx-node binding with OfflineRecognizer and Vad is required');
  }

  const sampleRate = Number(config.sampleRate) > 0 ? Number(config.sampleRate) : VOICE_PCM_SAMPLE_RATE;
  const minSpeechMs = Number.isFinite(config.minSpeechMs) ? Number(config.minSpeechMs) : VOICE_DEFAULT_MIN_SPEECH_MS;
  const partialIntervalMs = Number.isFinite(config.partialIntervalMs)
    ? Math.max(100, Number(config.partialIntervalMs))
    : VOICE_DEFAULT_PARTIAL_INTERVAL_MS;
  const silenceFinalizeMs = Number.isFinite(config.silenceFinalizeMs)
    ? Math.max(100, Number(config.silenceFinalizeMs))
    : VOICE_DEFAULT_SILENCE_FINALIZE_MS;
  const rmsThreshold = Number.isFinite(config.rmsThreshold) ? Number(config.rmsThreshold) : VOICE_DEFAULT_RMS_THRESHOLD;
  const maxUtteranceSeconds = Number.isFinite(config.maxUtteranceSeconds)
    ? Math.max(2, Number(config.maxUtteranceSeconds))
    : DEFAULT_MAX_UTTERANCE_SECONDS;
  const maxUtteranceSamples = Math.round(maxUtteranceSeconds * sampleRate);
  const threads = Number.isInteger(config.threads) && config.threads > 0 ? config.threads : DEFAULT_THREADS;
  const language = typeof config.language === 'string' && config.language.trim() ? config.language.trim() : 'auto';

  const nativeConfig = {
    featConfig: { sampleRate, featureDim: 80 },
    modelConfig: {
      senseVoice: {
        model: config.model,
        language,
        useInverseTextNormalization: 1,
      },
      tokens: config.tokens,
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
  };

  const recognizer = new sherpa.OfflineRecognizer(nativeConfig);
  const detector = new sherpa.Vad(
    {
      sileroVad: {
        model: config.vad,
        threshold: Number.isFinite(config.vadThreshold) ? Number(config.vadThreshold) : 0.5,
        minSilenceDuration: silenceFinalizeMs / 1000,
        minSpeechDuration: minSpeechMs / 1000,
        maxSpeechDuration: maxUtteranceSeconds,
        windowSize: SILERO_WINDOW_SAMPLES,
      },
      sampleRate,
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
    maxUtteranceSeconds + silenceFinalizeMs / 1000 + 2,
  );

  // Optional CircularBuffer for pre-roll framing; whenever read, MUST pass explicit `false`.
  const ringBuffer = typeof sherpa.CircularBuffer === 'function'
    ? new sherpa.CircularBuffer(Math.round(sampleRate * 2))
    : null;

  let utteranceSeq = 0;
  let activeUtteranceId = null;
  let speechChunks = [];
  let retainedSamples = 0;
  let speechDurationMs = 0;
  let silenceDurationMs = 0;
  let speechSustainedEmitted = false;
  let lastPartialAt = 0;
  let lastPartialText = '';
  let frameRemainder = new Float32Array(0);
  let closed = false;

  function emit(event) {
    try {
      onEvent(event);
    } catch {
      /* isolate consumer errors */
    }
  }

  function decodeSamples(samples) {
    if (!samples || samples.length === 0) return '';
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate, samples });
    recognizer.decode(stream);
    const result = recognizer.getResult(stream);
    return typeof result?.text === 'string' ? result.text.trim() : '';
  }

  function releaseTransientAudio() {
    zeroFloat32Chunks(speechChunks);
    retainedSamples = 0;
    frameRemainder.fill(0);
    frameRemainder = new Float32Array(0);
    if (ringBuffer && typeof ringBuffer.reset === 'function') {
      ringBuffer.reset();
    }
    speechDurationMs = 0;
    silenceDurationMs = 0;
    speechSustainedEmitted = false;
    lastPartialAt = 0;
    lastPartialText = '';
    activeUtteranceId = null;
  }

  function drainVadSegments() {
    while (!detector.isEmpty()) {
      // CRITICAL (Electron V8 Memory Cage): MUST pass explicit `false`!
      const segment = detector.front(false);
      detector.pop();
      const segmentSamples = segment?.samples instanceof Float32Array
        ? segment.samples
        : new Float32Array(0);
      const segmentDurationMs = Math.max(
        speechDurationMs,
        Math.round((segmentSamples.length / sampleRate) * 1000),
      );
      const utteranceId = activeUtteranceId ?? `utt-${++utteranceSeq}`;

      if (segmentDurationMs < minSpeechMs) {
        releaseTransientAudio();
        if (segmentSamples.length > 0) segmentSamples.fill(0);
        emit({
          type: 'vad_state',
          speaking: false,
          sustained: false,
          noiseIgnored: true,
          durationMs: segmentDurationMs,
          utteranceId,
        });
        continue;
      }

      const text = decodeSamples(segmentSamples);
      if (segmentSamples.length > 0) segmentSamples.fill(0);
      releaseTransientAudio();
      if (text) {
        emit({
          type: 'final',
          text,
          utteranceId,
          durationMs: segmentDurationMs,
          audioSeconds: Number((segmentDurationMs / 1000).toFixed(3)),
        });
      } else {
        emit({
          type: 'vad_state',
          speaking: false,
          sustained: false,
          noiseIgnored: true,
          durationMs: segmentDurationMs,
          utteranceId,
        });
      }
    }
  }

  function finalizeFromRamBuffer() {
    if (retainedSamples === 0) {
      releaseTransientAudio();
      return;
    }
    const utteranceId = activeUtteranceId ?? `utt-${++utteranceSeq}`;
    const durationMs = speechDurationMs;
    if (durationMs < minSpeechMs) {
      releaseTransientAudio();
      detector.reset();
      emit({
        type: 'vad_state',
        speaking: false,
        sustained: false,
        noiseIgnored: true,
        durationMs,
        utteranceId,
      });
      return;
    }
    const merged = mergeFloat32Chunks(speechChunks);
    const text = decodeSamples(merged);
    merged.fill(0);
    releaseTransientAudio();
    detector.reset();
    if (text) {
      emit({
        type: 'final',
        text,
        utteranceId,
        durationMs,
        audioSeconds: Number((durationMs / 1000).toFixed(3)),
      });
    } else {
      emit({
        type: 'vad_state',
        speaking: false,
        sustained: false,
        noiseIgnored: true,
        durationMs,
        utteranceId,
      });
    }
  }

  function maybeEmitPartial() {
    if (!speechSustainedEmitted || retainedSamples === 0) return;
    const ts = now();
    if (lastPartialAt > 0 && ts - lastPartialAt < partialIntervalMs) return;
    const merged = mergeFloat32Chunks(speechChunks);
    const text = decodeSamples(merged);
    merged.fill(0);
    lastPartialAt = ts;
    if (text && text !== lastPartialText) {
      lastPartialText = text;
      emit({
        type: 'partial',
        text,
        utteranceId: activeUtteranceId,
        durationMs: speechDurationMs,
      });
    }
  }

  function processFrame(frame) {
    const frameMs = (frame.length / sampleRate) * 1000;
    const rms = computePcm16Rms(frame);
    if (ringBuffer && typeof ringBuffer.push === 'function') {
      ringBuffer.push(frame);
      if (typeof ringBuffer.size === 'function' && ringBuffer.size() > sampleRate) {
        // Explicit `false` even for ring inspection
        const excess = ringBuffer.size() - sampleRate;
        if (typeof ringBuffer.get === 'function' && typeof ringBuffer.head === 'function') {
          ringBuffer.get(ringBuffer.head(), Math.min(excess, SILERO_WINDOW_SAMPLES), false);
        }
        ringBuffer.pop(excess);
      }
    }

    detector.acceptWaveform(frame);
    const vadDetected = typeof detector.isDetected === 'function'
      ? Boolean(detector.isDetected())
      : rms >= rmsThreshold;
    const isActiveSpeech = vadDetected && rms >= rmsThreshold;

    if (isActiveSpeech) {
      if (!activeUtteranceId) {
        activeUtteranceId = `utt-${++utteranceSeq}`;
      }
      silenceDurationMs = 0;
      speechDurationMs += frameMs;
      if (retainedSamples + frame.length <= maxUtteranceSamples) {
        speechChunks.push(new Float32Array(frame));
        retainedSamples += frame.length;
      }
      if (!speechSustainedEmitted && speechDurationMs >= minSpeechMs) {
        speechSustainedEmitted = true;
        emit({
          type: 'vad_state',
          speaking: true,
          sustained: true,
          durationMs: Math.round(speechDurationMs),
          utteranceId: activeUtteranceId,
        });
      }
    } else if (retainedSamples > 0 || activeUtteranceId) {
      silenceDurationMs += frameMs;
    }

    // Drain any VAD-completed segments immediately
    drainVadSegments();

    // If VAD hasn't emitted a segment after trailing silence or noise ended
    if (activeUtteranceId && !isActiveSpeech) {
      if (!speechSustainedEmitted && silenceDurationMs >= Math.min(250, silenceFinalizeMs)) {
        const noiseMs = Math.round(speechDurationMs);
        const utteranceId = activeUtteranceId;
        releaseTransientAudio();
        detector.reset();
        emit({
          type: 'vad_state',
          speaking: false,
          sustained: false,
          noiseIgnored: true,
          durationMs: noiseMs,
          utteranceId,
        });
      } else if (speechSustainedEmitted && silenceDurationMs >= silenceFinalizeMs) {
        detector.flush();
        drainVadSegments();
        if (retainedSamples > 0) {
          finalizeFromRamBuffer();
        }
      }
    }
  }

  function acceptPcm16(pcmInput) {
    if (closed) return;
    const samples = toFloat32Samples(pcmInput);
    if (samples.length === 0) return;

    const combined = frameRemainder.length > 0
      ? mergeFloat32Chunks([frameRemainder, samples])
      : samples;
    frameRemainder.fill(0);

    let offset = 0;
    while (offset + SILERO_WINDOW_SAMPLES <= combined.length) {
      const frame = combined.subarray(offset, offset + SILERO_WINDOW_SAMPLES);
      processFrame(frame);
      offset += SILERO_WINDOW_SAMPLES;
    }

    if (offset < combined.length) {
      const tail = combined.subarray(offset);
      if (activeUtteranceId !== null || computePcm16Rms(tail) >= rmsThreshold) {
        frameRemainder = new Float32Array(tail);
      } else {
        frameRemainder = new Float32Array(0);
      }
    } else {
      frameRemainder = new Float32Array(0);
    }
    combined.fill(0);
    samples.fill(0);

    maybeEmitPartial();
  }

  function flush() {
    if (closed) return;
    if (frameRemainder.length > 0) {
      const padded = new Float32Array(SILERO_WINDOW_SAMPLES);
      padded.set(frameRemainder);
      processFrame(padded);
      padded.fill(0);
      frameRemainder.fill(0);
      frameRemainder = new Float32Array(0);
    }
    detector.flush();
    drainVadSegments();
    if (retainedSamples > 0) {
      finalizeFromRamBuffer();
    }
  }

  function cancel() {
    releaseTransientAudio();
    detector.reset();
  }

  function close() {
    closed = true;
    releaseTransientAudio();
    detector.reset();
  }

  function setLanguage(nextLang) {
    if (typeof nextLang !== 'string' || !nextLang.trim()) return;
    nativeConfig.modelConfig.senseVoice.language = nextLang.trim();
    if (typeof recognizer.setConfig === 'function') {
      recognizer.setConfig(nativeConfig);
    }
  }

  return Object.freeze({
    acceptPcm16,
    flush,
    cancel,
    close,
    setLanguage,
    getRetainedAudioBytes() {
      return (retainedSamples + frameRemainder.length) * 4;
    },
  });
}

function loadSherpaBinding(dshNodeModulesDir) {
  const candidates = [];
  if (typeof dshNodeModulesDir === 'string' && dshNodeModulesDir.trim()) {
    candidates.push(join(resolve(dshNodeModulesDir.trim()), 'sherpa-onnx-node'));
    candidates.push(
      join(
        resolve(dshNodeModulesDir.trim()),
        '@deepseek-ai',
        'dsh-experimental-speech-to-text-sensevoice',
        'package.json',
      ),
    );
  }
  const localReq = createRequire(import.meta.url);
  for (const candidate of candidates) {
    try {
      const req = candidate.endsWith('.json') ? createRequire(candidate) : localReq;
      return req(candidate.endsWith('.json') ? 'sherpa-onnx-node' : candidate);
    } catch {
      /* try next candidate */
    }
  }
  return localReq('sherpa-onnx-node');
}

function isDirectEntrypoint() {
  if (!process.argv[1]) return false;
  return resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
}

if (isDirectEntrypoint()) {
  const rawArg = process.argv[2];
  let cfg;
  try {
    cfg = JSON.parse(rawArg || '{}');
  } catch {
    process.stderr.write('Invalid JSON configuration for voice streaming worker\n');
    process.exit(1);
  }

  const writeEvent = (ev) => {
    try {
      process.stdout.write(`${JSON.stringify(ev)}\n`);
    } catch {
      /* parent closed stdout */
    }
  };

  try {
    const sherpa = loadSherpaBinding(cfg.dshNodeModulesDir);
    const engine = createStreamingSpeechEngine({
      sherpa,
      config: cfg,
      onEvent: writeEvent,
    });

    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (msg.type === 'chunk' && typeof msg.pcm16Base64 === 'string') {
        const buf = Buffer.from(msg.pcm16Base64, 'base64');
        engine.acceptPcm16(buf);
        buf.fill(0);
      } else if (msg.type === 'flush') {
        engine.flush();
      } else if (msg.type === 'cancel') {
        engine.cancel();
      } else if (msg.type === 'language' && typeof msg.language === 'string') {
        engine.setLanguage(msg.language);
      } else if (msg.type === 'close') {
        engine.close();
        rl.close();
        process.exit(0);
      }
    });

    const shutdown = () => {
      engine.close();
      process.exit(0);
    };
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
    rl.once('close', shutdown);

    writeEvent({ type: 'ready', cwd: dirname(fileURLToPath(import.meta.url)) });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`, () => {
      process.exit(1);
    });
  }
}
