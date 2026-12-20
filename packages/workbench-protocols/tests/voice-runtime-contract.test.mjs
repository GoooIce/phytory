import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  VOICE_API_BASE_PATH,
  VOICE_COUNTDOWN_DURATION_MS,
  VOICE_DEFAULT_MIN_SPEECH_MS,
  VOICE_DEFAULT_MODEL_ORIGINS,
  VOICE_DEFAULT_PARTIAL_INTERVAL_MS,
  VOICE_DEFAULT_RMS_THRESHOLD,
  VOICE_DEFAULT_SILENCE_FINALIZE_MS,
  VOICE_ORCHESTRATOR_PHASES,
  VOICE_PCM_BYTES_PER_SAMPLE,
  VOICE_PCM_CHANNELS,
  VOICE_PCM_SAMPLE_RATE,
  VOICE_SOFT_PAUSE_RECOVERY_MS,
  SENSEVOICE_ASSET_LOCK,
  computePcm16Rms,
  createNoopTtsPlaybackPort,
  encodePcm16ToWav,
  hasPendingRuntimeHostApproval,
  isVoiceVerbalApprovalUtterance,
  normalizeVoiceDownloadOrigin,
} from '../src/voice-runtime-contract.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..', '..');

test('voice runtime constants and SenseVoice asset lock match dsh upstream assets.json', () => {
  assert.equal(VOICE_API_BASE_PATH, '/api/voice');
  assert.equal(VOICE_PCM_SAMPLE_RATE, 16_000);
  assert.equal(VOICE_PCM_CHANNELS, 1);
  assert.equal(VOICE_PCM_BYTES_PER_SAMPLE, 2);
  assert.equal(VOICE_COUNTDOWN_DURATION_MS, 1200);
  assert.equal(VOICE_DEFAULT_MIN_SPEECH_MS, 300);
  assert.ok(VOICE_DEFAULT_PARTIAL_INTERVAL_MS >= 250 && VOICE_DEFAULT_PARTIAL_INTERVAL_MS <= 400);
  assert.ok(VOICE_DEFAULT_SILENCE_FINALIZE_MS >= 400);
  assert.ok(VOICE_DEFAULT_RMS_THRESHOLD > 0 && VOICE_DEFAULT_RMS_THRESHOLD < 0.2);
  assert.ok(VOICE_SOFT_PAUSE_RECOVERY_MS >= 500);
  assert.deepEqual(VOICE_DEFAULT_MODEL_ORIGINS, ['https://huggingface.co', 'https://hf-mirror.com']);
  assert.deepEqual(VOICE_ORCHESTRATOR_PHASES, [
    'idle',
    'listening_partial',
    'routing',
    'countdown_pending',
    'executing',
  ]);

  // Always verify structural integrity of pinned SenseVoice & Silero VAD asset lock
  for (const asset of [SENSEVOICE_ASSET_LOCK.model, SENSEVOICE_ASSET_LOCK.tokens, SENSEVOICE_ASSET_LOCK.vad]) {
    assert.ok(typeof asset.name === 'string' && asset.name.length > 0);
    assert.ok(Number.isInteger(asset.bytes) && asset.bytes > 0);
    assert.match(asset.sha256, /^[a-f0-9]{64}$/);
    assert.match(asset.url, /^https:\/\/huggingface\.co\//);
  }

  // When staged/installed dsh runtime is present locally, also cross-check exact parity against upstream assets.json
  const dshModulesDir = process.env.PHYTORY_DSH_NODE_MODULES || resolve(REPO_ROOT, '.build/dsh-runtime/node_modules');
  const upstreamLockPath = resolve(
    dshModulesDir,
    '@deepseek-ai/dsh-experimental-speech-to-text-sensevoice/runtime/assets.json',
  );
  if (existsSync(upstreamLockPath)) {
    const upstream = JSON.parse(readFileSync(upstreamLockPath, 'utf8'));
    assert.equal(SENSEVOICE_ASSET_LOCK.model.name, upstream.models.int8.name);
    assert.equal(SENSEVOICE_ASSET_LOCK.model.bytes, upstream.models.int8.bytes);
    assert.equal(SENSEVOICE_ASSET_LOCK.model.sha256, upstream.models.int8.sha256);
    assert.equal(SENSEVOICE_ASSET_LOCK.model.url, upstream.models.int8.url);
    assert.equal(SENSEVOICE_ASSET_LOCK.tokens.name, upstream.tokens.name);
    assert.equal(SENSEVOICE_ASSET_LOCK.tokens.bytes, upstream.tokens.bytes);
    assert.equal(SENSEVOICE_ASSET_LOCK.tokens.sha256, upstream.tokens.sha256);
    assert.equal(SENSEVOICE_ASSET_LOCK.vad.name, upstream.vad.name);
    assert.equal(SENSEVOICE_ASSET_LOCK.vad.bytes, upstream.vad.bytes);
    assert.equal(SENSEVOICE_ASSET_LOCK.vad.sha256, upstream.vad.sha256);
  }
});

test('hasPendingRuntimeHostApproval covers confirm approvals and form/question approvals including cua-app-access', () => {
  assert.deepEqual(hasPendingRuntimeHostApproval([]), {
    pending: false,
    count: 0,
    includesCuaAppAccess: false,
  });

  // Standard confirmation approval (kind: 'confirm' or undefined)
  assert.deepEqual(
    hasPendingRuntimeHostApproval([
      { id: 'appr-1', kind: 'confirm', toolName: 'run_python' },
    ]),
    { pending: true, count: 1, includesCuaAppAccess: false },
  );

  // Interactive question/form approval including CUA per-app consent (`cua-app-access`)
  assert.deepEqual(
    hasPendingRuntimeHostApproval([
      {
        id: 'q-cua-1',
        kind: 'form',
        toolName: 'cua_run_code',
        questions: [
          {
            id: 'cua-app-access',
            question: 'Allow Phytory to control Preview?',
            options: [{ label: 'Allow for this session' }, { label: 'Deny' }],
          },
        ],
      },
    ]),
    { pending: true, count: 1, includesCuaAppAccess: true },
  );

  // Raw dsh interaction kind `'question'` or `'approval'` is also recognized
  assert.deepEqual(
    hasPendingRuntimeHostApproval([
      { id: 'q-raw', kind: 'question', questions: [{ id: 'cua-app-access' }] },
    ]),
    { pending: true, count: 1, includesCuaAppAccess: true },
  );

  // Read-only auto policy events do not count as pending interactive approvals
  assert.deepEqual(
    hasPendingRuntimeHostApproval([
      { id: 'auto-1', kind: 'confirm', auto: true },
    ]),
    { pending: false, count: 0, includesCuaAppAccess: false },
  );
});

test('isVoiceVerbalApprovalUtterance recognizes Chinese and English approval utterances', () => {
  for (const phrase of ['同意', '允许', '批准', '确认', '放行', '仅允许本次', '好的，允许', 'Allow', 'approve', 'confirm', 'Yes, allow once']) {
    assert.equal(isVoiceVerbalApprovalUtterance(phrase), true, `expected verbal approval match for: ${phrase}`);
  }
  for (const normal of ['请帮我总结这篇论文的方法部分', 'Analyze the p-value distribution', '']) {
    assert.equal(isVoiceVerbalApprovalUtterance(normal), false, `unexpected verbal approval match for: ${normal}`);
  }
});

test('computePcm16Rms and encodePcm16ToWav operate purely in memory with valid WAV headers', () => {
  const silence = new Int16Array(512);
  assert.equal(computePcm16Rms(silence), 0);

  const loud = new Int16Array(512).fill(16384);
  const rms = computePcm16Rms(loud);
  assert.ok(rms > 0.49 && rms < 0.51, `expected ~0.5 RMS, got ${rms}`);

  const floatBuf = new Float32Array(256).fill(0.25);
  const floatRms = computePcm16Rms(floatBuf);
  assert.ok(floatRms > 0.24 && floatRms < 0.26);

  const pcmBytes = new Uint8Array(loud.buffer, loud.byteOffset, loud.byteLength);
  const wav = encodePcm16ToWav(pcmBytes, 16_000);
  assert.equal(wav.byteLength, 44 + pcmBytes.byteLength);
  assert.equal(Buffer.from(wav.subarray(0, 4)).toString('ascii'), 'RIFF');
  assert.equal(Buffer.from(wav.subarray(8, 12)).toString('ascii'), 'WAVE');
  assert.equal(Buffer.from(wav.subarray(12, 16)).toString('ascii'), 'fmt ');
  assert.equal(Buffer.from(wav.subarray(36, 40)).toString('ascii'), 'data');
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 1); // mono
  assert.equal(view.getUint32(24, true), 16_000); // sample rate
  assert.equal(view.getUint16(34, true), 16); // bits per sample
  assert.equal(view.getUint32(40, true), pcmBytes.byteLength);
});

test('normalizeVoiceDownloadOrigin validates safe http/https origins and rejects credentials/paths', () => {
  assert.equal(normalizeVoiceDownloadOrigin('https://hf-mirror.com/'), 'https://hf-mirror.com');
  assert.equal(normalizeVoiceDownloadOrigin('https://huggingface.co'), 'https://huggingface.co');
  assert.equal(normalizeVoiceDownloadOrigin('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
  assert.equal(normalizeVoiceDownloadOrigin('file:///etc/passwd'), null);
  assert.equal(normalizeVoiceDownloadOrigin('https://user:pass@hf-mirror.com'), null);
  assert.equal(normalizeVoiceDownloadOrigin('https://hf-mirror.com/custom/path'), null);
  assert.equal(normalizeVoiceDownloadOrigin('not-a-url'), null);
});

test('createNoopTtsPlaybackPort preserves dsh-text-to-speech seam with zero side effects', async () => {
  const port = createNoopTtsPlaybackPort();
  assert.equal(port.isEnabled(), false);
  assert.equal(port.isSpeaking(), false);
  assert.deepEqual(port.snapshot(), {
    enabled: false,
    speaking: false,
    providerId: null,
    voice: null,
    seamReady: true,
  });
  const outcome = await port.speak({ text: 'Hello world' });
  assert.deepEqual(outcome, { spoken: false, reason: 'disabled' });
  assert.equal(port.isSpeaking(), false);
  await assert.doesNotReject(() => port.stop());
});
