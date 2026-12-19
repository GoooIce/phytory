/**
 * Isomorphic Live Voice Listening Runtime, SenseVoice Asset Lock, Approval Isolation,
 * and Reserved TTS Seam Contracts (ADR-0040 §2 / #309).
 *
 * Pure zero-Node-dependency module safe to import from both Node host (`workbench/dsh/`)
 * and browser/Electron renderer (`workbench/src/`).
 */

export const VOICE_API_BASE_PATH = '/api/voice';
export const VOICE_PCM_SAMPLE_RATE = 16_000;
export const VOICE_PCM_CHANNELS = 1;
export const VOICE_PCM_BYTES_PER_SAMPLE = 2;
export const VOICE_COUNTDOWN_DURATION_MS = 1200;
export const VOICE_DEFAULT_MIN_SPEECH_MS = 300;
export const VOICE_DEFAULT_PARTIAL_INTERVAL_MS = 300;
export const VOICE_DEFAULT_SILENCE_FINALIZE_MS = 650;
export const VOICE_DEFAULT_RMS_THRESHOLD = 0.012;
export const VOICE_SOFT_PAUSE_RECOVERY_MS = 900;

export const VOICE_DEFAULT_MODEL_ORIGINS = Object.freeze([
  'https://huggingface.co',
  'https://hf-mirror.com',
]);

export const VOICE_ORCHESTRATOR_PHASES = Object.freeze([
  'idle',
  'listening_partial',
  'routing',
  'countdown_pending',
  'executing',
]);

/**
 * Release-pinned SenseVoice-Small int8 + Silero VAD asset metadata mirroring
 * `@deepseek-ai/dsh-experimental-speech-to-text-sensevoice/runtime/assets.json`.
 * Never bundled inside desktop installers (0 MB installer delta); downloaded strictly on demand
 * or verified from user-supplied offline paths.
 */
export const SENSEVOICE_ASSET_LOCK = Object.freeze({
  model: Object.freeze({
    key: 'model',
    name: 'model.int8.onnx',
    url: 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.int8.onnx',
    bytes: 239_233_841,
    sha256: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51',
    subdir: 'sensevoice-onnx',
  }),
  tokens: Object.freeze({
    key: 'tokens',
    name: 'tokens.txt',
    url: 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt',
    bytes: 315_894,
    sha256: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc',
    subdir: 'sensevoice-onnx',
  }),
  vad: Object.freeze({
    key: 'vad',
    name: 'silero_vad.onnx',
    url: 'https://huggingface.co/csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad.onnx',
    bytes: 1_807_522,
    sha256: 'a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28',
    subdir: 'silero',
  }),
});

const VERBAL_APPROVAL_ZH_RE = /(?:^|[\s，,。！!？?、；;])(?:好的|好|行|可以)?(?:同意|允许|批准|确认|放行|仅允许本次|允许本次|始终允许|总是允许|通过审批)(?:$|[\s，,。！!？?、；;])/;
const VERBAL_APPROVAL_EN_RE = /\b(?:allow(?:\s+(?:once|always|for\s+this\s+session))?|approve|approved|confirm|confirmed|grant|accept|yes(?:\s*,\s*(?:allow|approve|confirm))?)\b/i;

/**
 * Identify spoken phrases that attempt to verbally approve a Runtime Host Approval.
 * Note: enforcement MUST NEVER rely solely on text matching; the voice pipeline is
 * structurally isolated from approval-answering APIs and blocks all voice submission
 * whenever any Runtime Host Approval is pending.
 */
export function isVoiceVerbalApprovalUtterance(text) {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 80) return false;
  return VERBAL_APPROVAL_ZH_RE.test(trimmed) || VERBAL_APPROVAL_EN_RE.test(trimmed);
}

/**
 * Inspect pending Runtime Host Approvals on a session snapshot.
 * Covers BOTH standard confirmation approvals (`kind: 'confirm' | 'approval' | undefined`)
 * AND interactive question/form approvals (`kind: 'form' | 'question'`), explicitly detecting
 * `cua-app-access` per-app CUA consent prompts.
 */
export function hasPendingRuntimeHostApproval(approvals) {
  if (!Array.isArray(approvals) || approvals.length === 0) {
    return Object.freeze({
      pending: false,
      count: 0,
      includesCuaAppAccess: false,
    });
  }
  let count = 0;
  let includesCuaAppAccess = false;
  for (const item of approvals) {
    if (!item || typeof item !== 'object') continue;
    if (item.auto === true) continue;
    const kind = typeof item.kind === 'string' ? item.kind : 'confirm';
    if (kind !== 'confirm' && kind !== 'approval' && kind !== 'form' && kind !== 'question') {
      continue;
    }
    count += 1;
    if (
      item.id === 'cua-app-access'
      || (Array.isArray(item.questions) && item.questions.some((q) => q && q.id === 'cua-app-access'))
    ) {
      includesCuaAppAccess = true;
    }
  }
  return Object.freeze({
    pending: count > 0,
    count,
    includesCuaAppAccess,
  });
}

/**
 * Compute normalized Root-Mean-Square (RMS) energy in [0, 1] for in-memory PCM16 or Float32 samples.
 */
export function computePcm16Rms(samples) {
  if (!samples || typeof samples.length !== 'number' || samples.length === 0) return 0;
  const isFloat = samples instanceof Float32Array;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = isFloat ? samples[i] : samples[i] / 32768;
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / samples.length);
}

/**
 * Wrap in-memory mono 16-bit PCM bytes into an in-memory RIFF/WAV buffer (zero disk I/O).
 */
export function encodePcm16ToWav(pcm16Bytes, sampleRate = VOICE_PCM_SAMPLE_RATE) {
  const bytes = pcm16Bytes instanceof Uint8Array
    ? pcm16Bytes
    : new Uint8Array(pcm16Bytes?.buffer ?? pcm16Bytes, pcm16Bytes?.byteOffset ?? 0, pcm16Bytes?.byteLength ?? 0);
  const dataLength = bytes.byteLength;
  const wav = new Uint8Array(44 + dataLength);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);

  // RIFF header
  wav.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  view.setUint32(4, 36 + dataLength, true);
  wav.set([0x57, 0x41, 0x56, 0x45], 8); // "WAVE"

  // fmt chunk
  wav.set([0x66, 0x6d, 0x74, 0x20], 12); // "fmt "
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, VOICE_PCM_CHANNELS, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * VOICE_PCM_CHANNELS * VOICE_PCM_BYTES_PER_SAMPLE, true);
  view.setUint16(32, VOICE_PCM_CHANNELS * VOICE_PCM_BYTES_PER_SAMPLE, true);
  view.setUint16(34, VOICE_PCM_BYTES_PER_SAMPLE * 8, true);

  // data chunk
  wav.set([0x64, 0x61, 0x74, 0x61], 36); // "data"
  view.setUint32(40, dataLength, true);
  wav.set(bytes, 44);
  return wav;
}

/**
 * Normalize and validate a download origin (`https://...` or `http://...`, no credentials/path/query/hash).
 */
export function normalizeVoiceDownloadOrigin(rawOrigin) {
  if (typeof rawOrigin !== 'string') return null;
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed.length > 256 || /[\0\r\n\t]/.test(trimmed)) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (parsed.pathname !== '' && parsed.pathname !== '/') return null;
  return parsed.origin;
}

/**
 * Phase-1 zero-side-effect `TtsPlaybackPort` seam aligning with `@deepseek-ai/dsh-text-to-speech`.
 * Keeps voice interaction strictly visual (no audio playback, no AEC requirement) while preserving
 * a clean future playback + mute coordination hook.
 */
export function createNoopTtsPlaybackPort(options = {}) {
  const providerId = typeof options.providerId === 'string' && options.providerId.trim()
    ? options.providerId.trim()
    : null;
  const voice = typeof options.voice === 'string' && options.voice.trim()
    ? options.voice.trim()
    : null;
  const cachedSnapshot = Object.freeze({
    enabled: false,
    speaking: false,
    providerId,
    voice,
    seamReady: true,
  });

  return Object.freeze({
    isEnabled() {
      return false;
    },
    isSpeaking() {
      return false;
    },
    snapshot() {
      return cachedSnapshot;
    },
    async speak(_request) {
      return Object.freeze({ spoken: false, reason: 'disabled' });
    },
    async stop() {
      /* no-op in Phase 1 visual-only mode */
    },
  });
}
