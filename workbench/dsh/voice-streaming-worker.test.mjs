import assert from 'node:assert/strict';
import test from 'node:test';
import { createStreamingSpeechEngine } from './voice-streaming-worker.mjs';

function makeTonePcm16(durationMs, amplitude = 12_000, sampleRate = 16_000) {
  const sampleCount = Math.round((durationMs / 1000) * sampleRate);
  const pcm = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    pcm[i] = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amplitude);
  }
  return pcm;
}

function makeSilencePcm16(durationMs, sampleRate = 16_000) {
  return new Int16Array(Math.round((durationMs / 1000) * sampleRate));
}

function createStrictFakeSherpa({ decodeFn }) {
  const frontArgs = [];
  const circularGetArgs = [];
  let vadQueue = [];
  let currentlyDetected = false;
  let accumulatedSpeech = [];

  class FakeVad {
    constructor() {
      this.resetCount = 0;
    }
    acceptWaveform(frame) {
      let peak = 0;
      for (let i = 0; i < frame.length; i += 1) {
        const abs = Math.abs(frame[i]);
        if (abs > peak) peak = abs;
      }
      if (peak > 0.05) {
        currentlyDetected = true;
        accumulatedSpeech.push(new Float32Array(frame));
      } else {
        if (currentlyDetected && accumulatedSpeech.length > 0) {
          const total = accumulatedSpeech.reduce((acc, arr) => acc + arr.length, 0);
          const merged = new Float32Array(total);
          let off = 0;
          for (const part of accumulatedSpeech) {
            merged.set(part, off);
            off += part.length;
          }
          vadQueue.push({ start: 0, samples: merged });
          accumulatedSpeech = [];
        }
        currentlyDetected = false;
      }
    }
    isDetected() {
      return currentlyDetected;
    }
    isEmpty() {
      return vadQueue.length === 0;
    }
    front(enableExternalBuffer) {
      frontArgs.push(enableExternalBuffer);
      // Enforce Electron V8 Memory Cage rule: MUST explicitly pass `false`!
      if (enableExternalBuffer !== false) {
        throw new Error(`V8_MEMORY_CAGE_VIOLATION: Vad.front must receive explicit false, got ${String(enableExternalBuffer)}`);
      }
      return vadQueue[0];
    }
    pop() {
      vadQueue.shift();
    }
    flush() {
      if (accumulatedSpeech.length > 0) {
        const total = accumulatedSpeech.reduce((acc, arr) => acc + arr.length, 0);
        const merged = new Float32Array(total);
        let off = 0;
        for (const part of accumulatedSpeech) {
          merged.set(part, off);
          off += part.length;
        }
        vadQueue.push({ start: 0, samples: merged });
        accumulatedSpeech = [];
      }
      currentlyDetected = false;
    }
    reset() {
      this.resetCount += 1;
      vadQueue = [];
      accumulatedSpeech = [];
      currentlyDetected = false;
    }
  }

  class FakeCircularBuffer {
    constructor() {
      this.samples = [];
    }
    push(arr) {
      for (let i = 0; i < arr.length; i += 1) this.samples.push(arr[i]);
    }
    size() {
      return this.samples.length;
    }
    head() {
      return 0;
    }
    get(start, n, enableExternalBuffer) {
      circularGetArgs.push(enableExternalBuffer);
      if (enableExternalBuffer !== false) {
        throw new Error(`V8_MEMORY_CAGE_VIOLATION: CircularBuffer.get must receive explicit false, got ${String(enableExternalBuffer)}`);
      }
      return Float32Array.from(this.samples.slice(start, start + n));
    }
    pop(n) {
      this.samples.splice(0, n);
    }
    reset() {
      this.samples = [];
    }
  }

  class FakeOfflineRecognizer {
    createStream() {
      return {
        samples: new Float32Array(0),
        acceptWaveform({ samples }) {
          this.samples = new Float32Array(samples);
        },
      };
    }
    setConfig() {}
    decode(stream) {
      stream.result = decodeFn(stream.samples);
    }
    getResult(stream) {
      return { text: stream.result ?? '' };
    }
  }

  return {
    sherpa: {
      Vad: FakeVad,
      CircularBuffer: FakeCircularBuffer,
      OfflineRecognizer: FakeOfflineRecognizer,
    },
    frontArgs,
    circularGetArgs,
  };
}

test('streaming speech engine passes explicit false to Vad.front & CircularBuffer.get, emits periodic partials + final, and releases RAM audio immediately', () => {
  let fakeNow = 1000;
  const events = [];
  const { sherpa, frontArgs, circularGetArgs } = createStrictFakeSherpa({
    decodeFn: (samples) => {
      const ms = Math.round((samples.length / 16_000) * 1000);
      if (ms < 500) return '帮我分析';
      return '帮我分析这个实验结果';
    },
  });

  const engine = createStreamingSpeechEngine({
    sherpa,
    config: {
      model: '/fake/model.int8.onnx',
      tokens: '/fake/tokens.txt',
      vad: '/fake/silero_vad.onnx',
      minSpeechMs: 300,
      partialIntervalMs: 300,
      silenceFinalizeMs: 500,
      rmsThreshold: 0.012,
    },
    now: () => fakeNow,
    onEvent: (ev) => events.push(ev),
  });

  // 1. Feed 200ms of speech -> below 300ms minSpeechMs, no sustained onset or partial yet
  engine.acceptPcm16(makeTonePcm16(200));
  fakeNow += 200;
  assert.equal(events.some((e) => e.type === 'partial'), false);
  assert.equal(events.some((e) => e.type === 'vad_state' && e.sustained), false);
  assert.ok(engine.getRetainedAudioBytes() > 0);

  // 2. Feed another 160ms of speech (total 360ms >= 300ms) -> sustained vad_state + first partial
  engine.acceptPcm16(makeTonePcm16(160));
  fakeNow += 160;
  assert.ok(events.some((e) => e.type === 'vad_state' && e.speaking === true && e.sustained === true));
  const partialsAfter360 = events.filter((e) => e.type === 'partial');
  assert.equal(partialsAfter360.length, 1);
  assert.equal(partialsAfter360[0].text, '帮我分析');

  // 3. Feed another 320ms of speech (total 680ms) -> second partial after 300ms interval
  fakeNow += 320;
  engine.acceptPcm16(makeTonePcm16(320));
  const partialsAfter680 = events.filter((e) => e.type === 'partial');
  assert.equal(partialsAfter680.length, 2);
  assert.equal(partialsAfter680[1].text, '帮我分析这个实验结果');

  // 4. Feed silence -> VAD finalizes segment using Vad.front(false) and emits final
  fakeNow += 550;
  engine.acceptPcm16(makeSilencePcm16(550));
  const finals = events.filter((e) => e.type === 'final');
  assert.equal(finals.length, 1);
  assert.equal(finals[0].text, '帮我分析这个实验结果');

  // 5. Verify V8 memory cage invariant: every native buffer read explicitly passed `false`
  assert.ok(frontArgs.length >= 1, 'expected at least one Vad.front(false) call');
  assert.ok(frontArgs.every((arg) => arg === false), `all Vad.front calls must pass false, got ${JSON.stringify(frontArgs)}`);
  assert.ok(circularGetArgs.every((arg) => arg === false), `all CircularBuffer.get calls must pass false`);

  // 6. Verify transient RAM release: zero retained audio bytes after final
  assert.equal(engine.getRetainedAudioBytes(), 0, 'raw audio must be released immediately after final');
});

test('streaming speech engine ignores short <300ms noise/cough spikes and immediately releases RAM buffers', () => {
  let fakeNow = 2000;
  const events = [];
  const { sherpa } = createStrictFakeSherpa({
    decodeFn: () => '咳',
  });

  const engine = createStreamingSpeechEngine({
    sherpa,
    config: {
      model: '/fake/model.int8.onnx',
      tokens: '/fake/tokens.txt',
      vad: '/fake/silero_vad.onnx',
      minSpeechMs: 300,
      partialIntervalMs: 300,
      silenceFinalizeMs: 500,
    },
    now: () => fakeNow,
    onEvent: (ev) => events.push(ev),
  });

  // Short 120ms burst (< 300ms threshold) followed by silence
  engine.acceptPcm16(makeTonePcm16(120));
  fakeNow += 120;
  engine.acceptPcm16(makeSilencePcm16(400));
  fakeNow += 400;

  assert.equal(events.some((e) => e.type === 'final'), false, 'short noise <300ms must not produce a final utterance');
  assert.equal(events.some((e) => e.type === 'vad_state' && e.sustained === true), false);
  assert.ok(events.some((e) => e.type === 'vad_state' && e.noiseIgnored === true));
  assert.equal(engine.getRetainedAudioBytes(), 0, 'noise audio must be released immediately');
});

test('streaming speech engine cancel immediately zeroes and releases retained PCM buffers', () => {
  let fakeNow = 5000;
  const events = [];
  const { sherpa } = createStrictFakeSherpa({
    decodeFn: () => '未说完的句子',
  });

  const engine = createStreamingSpeechEngine({
    sherpa,
    config: {
      model: '/fake/model.int8.onnx',
      tokens: '/fake/tokens.txt',
      vad: '/fake/silero_vad.onnx',
      minSpeechMs: 300,
      partialIntervalMs: 300,
    },
    now: () => fakeNow,
    onEvent: (ev) => events.push(ev),
  });

  engine.acceptPcm16(makeTonePcm16(400));
  fakeNow += 400;
  assert.ok(engine.getRetainedAudioBytes() > 0);

  engine.cancel();
  assert.equal(engine.getRetainedAudioBytes(), 0, 'cancel must immediately release retained audio in RAM');
  assert.equal(events.some((e) => e.type === 'final'), false, 'cancel must not emit final transcript');
});

test('streaming speech engine does not allocate unused sherpa CircularBuffer per frame', () => {
  let circularConstructed = 0;
  const { sherpa } = createStrictFakeSherpa({ decodeFn: () => 'ok' });
  const wrappedSherpa = {
    ...sherpa,
    CircularBuffer: class TrackingCircularBuffer {
      constructor() {
        circularConstructed += 1;
      }
    },
  };
  const engine = createStreamingSpeechEngine({
    sherpa: wrappedSherpa,
    config: { model: '/m', tokens: '/t', vad: '/v' },
  });
  engine.acceptPcm16(makeTonePcm16(200));
  engine.close();
  assert.equal(circularConstructed, 0);
});
