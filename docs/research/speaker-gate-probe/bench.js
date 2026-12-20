// Local probe: sherpa-onnx-node 1.13.8 speaker embedding / KWS / diarization on this Mac.
// Run with: DYLD_LIBRARY_PATH=<dsh-runtime>/node_modules/sherpa-onnx-darwin-arm64 node bench.js
const path = require('path');
const RT = '/Users/goooice/code/phytory/.build/dsh-runtime/node_modules';
const sherpa = require(path.join(RT, 'sherpa-onnx-node'));
const addon = require(path.join(RT, 'sherpa-onnx-node/addon.js'));
const D = __dirname;
const rssMB = () => (process.memoryUsage().rss / 1048576).toFixed(0);
const threads = Number(process.env.THREADS || 1);
const section = process.argv[2] || 'all';

function embed(ex, samples, sr = 16000) {
  const s = ex.createStream();
  s.acceptWaveform({ sampleRate: sr, samples });
  s.inputFinished();
  if (!ex.isReady(s)) return null;
  return ex.compute(s, false);
}
function cos(a, b) {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return d / Math.sqrt(na * nb);
}
function wav(n) { return sherpa.readWave(path.join(D, n + '.wav'), false); }

if (section === 'all' || section === 'sid') {
  for (const model of ['3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx', '3dspeaker_speech_eres2net_base_200k_sv_zh-cn_16k-common.onnx']) {
    const r0 = rssMB();
    let t = Date.now();
    const ex = new sherpa.SpeakerEmbeddingExtractor({ model: path.join(D, model), numThreads: threads, debug: 0, provider: 'cpu' });
    const loadMs = Date.now() - t;
    console.log(`\n[SID] ${model} dim=${ex.dim} load=${loadMs}ms rss ${r0}->${rssMB()}MB threads=${threads}`);
    // latency vs duration (repeat real speech to target duration)
    const base = wav('leijun-test-sr-1');
    console.log(`  base wav ${(base.samples.length / base.sampleRate).toFixed(2)}s sr=${base.sampleRate}`);
    for (const sec of [1, 2, 3, 5, 10]) {
      const n = sec * base.sampleRate;
      const buf = new Float32Array(n);
      for (let i = 0; i < n; i++) buf[i] = base.samples[i % base.samples.length];
      embed(ex, buf, base.sampleRate); // warm
      const reps = 5; t = process.hrtime.bigint();
      for (let k = 0; k < reps; k++) embed(ex, buf, base.sampleRate);
      const ms = Number(process.hrtime.bigint() - t) / 1e6 / reps;
      console.log(`  ${sec}s audio -> ${ms.toFixed(1)}ms/embedding (RTF ${(ms / 1000 / sec).toFixed(4)})`);
    }
    console.log(`  rss after compute ${rssMB()}MB`);
    // same/different-speaker scores with official sample wavs
    const names = ['fangjun-sr-1', 'fangjun-sr-2', 'fangjun-test-sr-1', 'leijun-sr-1', 'leijun-test-sr-1', 'liudehua-sr-1', 'liudehua-test-sr-1'];
    const E = {};
    for (const nm of names) { const w = wav(nm); E[nm] = { e: embed(ex, w.samples, w.sampleRate), d: (w.samples.length / w.sampleRate).toFixed(1) }; }
    const pairs = [['fangjun-sr-1', 'fangjun-test-sr-1'], ['fangjun-sr-2', 'fangjun-test-sr-1'], ['leijun-sr-1', 'leijun-test-sr-1'], ['liudehua-sr-1', 'liudehua-test-sr-1'], ['fangjun-sr-1', 'leijun-test-sr-1'], ['leijun-sr-1', 'liudehua-test-sr-1'], ['liudehua-sr-1', 'fangjun-test-sr-1']];
    for (const [a, b] of pairs) console.log(`  cos(${a}[${E[a].d}s], ${b}[${E[b].d}s]) = ${cos(E[a].e, E[b].e).toFixed(3)}`);
    const mgr = new sherpa.SpeakerEmbeddingManager(ex.dim);
    mgr.addMulti({ name: 'fangjun', v: [E['fangjun-sr-1'].e, E['fangjun-sr-2'].e] });
    mgr.add({ name: 'leijun', v: E['leijun-sr-1'].e });
    mgr.add({ name: 'liudehua', v: E['liudehua-sr-1'].e });
    for (const nm of ['fangjun-test-sr-1', 'leijun-test-sr-1', 'liudehua-test-sr-1']) {
      console.log(`  search(${nm}, 0.5) -> '${mgr.search({ v: E[nm].e, threshold: 0.5 })}', verify(fangjun)=${mgr.verify({ name: 'fangjun', v: E[nm].e, threshold: 0.5 })}`);
    }
  }
}

if (section === 'all' || section === 'kws') {
  const K = path.join(D, 'sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20');
  const fs = require('fs');
  const kwText = fs.readFileSync(path.join(K, 'test_wavs/keywords.txt'), 'utf8');
  const r0 = rssMB();
  let t = Date.now();
  const config = {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: path.join(K, 'encoder-epoch-13-avg-2-chunk-16-left-64.int8.onnx'),
        decoder: path.join(K, 'decoder-epoch-13-avg-2-chunk-16-left-64.onnx'),
        joiner: path.join(K, 'joiner-epoch-13-avg-2-chunk-16-left-64.int8.onnx'),
      },
      tokens: path.join(K, 'tokens.txt'),
      numThreads: threads, provider: 'cpu', debug: 0,
    },
    // in-memory keywords (no keywords file on disk)
    keywordsBuf: kwText,
    keywordsBufSize: Buffer.byteLength(kwText, 'utf8'),
  };
  const kws = new sherpa.KeywordSpotter(config);
  console.log(`\n[KWS] zh-en-3M int8 chunk-16 load=${Date.now() - t}ms rss ${r0}->${rssMB()}MB (keywordsBuf, no keywordsFile)`);
  function run(wavName, keywordsOverride) {
    const w = sherpa.readWave(path.join(K, 'test_wavs', wavName), false);
    const s = keywordsOverride
      ? new (require(path.join(RT, 'sherpa-onnx-node/streaming-asr.js')).OnlineStream)(addon.createKeywordStream(kws.handle, keywordsOverride))
      : kws.createStream();
    const found = [];
    const t0 = process.hrtime.bigint();
    const chunk = Math.round(w.sampleRate * 0.1);
    for (let off = 0; off < w.samples.length; off += chunk) {
      s.acceptWaveform({ sampleRate: w.sampleRate, samples: w.samples.subarray(off, off + chunk) });
      while (kws.isReady(s)) { kws.decode(s); const r = kws.getResult(s); if (r.keyword) { found.push(r.keyword); kws.reset(s); } }
    }
    s.acceptWaveform({ sampleRate: w.sampleRate, samples: new Float32Array(w.sampleRate * 0.5) });
    while (kws.isReady(s)) { kws.decode(s); const r = kws.getResult(s); if (r.keyword) { found.push(r.keyword); kws.reset(s); } }
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const dur = w.samples.length / w.sampleRate;
    console.log(`  ${wavName} ${dur.toFixed(1)}s -> [${found.join(', ')}] ${ms.toFixed(0)}ms RTF ${(ms / 1000 / dur).toFixed(4)}${keywordsOverride ? ' (per-stream keywords)' : ''}`);
  }
  for (const f of fs.readdirSync(path.join(K, 'test_wavs')).filter((x) => x.endsWith('.wav')).slice(0, 6)) run(f);
  // per-stream custom keyword injected without file: only "落实"
  run('zh_5.wav', 'l uò sh í @落实');
  console.log(`  rss after kws ${rssMB()}MB`);
}

if (section === 'all' || section === 'sd') {
  const r0 = rssMB();
  let t = Date.now();
  const sd = new sherpa.OfflineSpeakerDiarization({
    segmentation: { pyannote: { model: path.join(D, 'sherpa-onnx-pyannote-segmentation-3-0/model.int8.onnx') }, numThreads: threads },
    embedding: { model: path.join(D, '3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx'), numThreads: threads },
    clustering: { numClusters: -1, threshold: 0.9 },
    minDurationOn: 0.3, minDurationOff: 0.5,
  });
  const w = wav('0-four-speakers-zh');
  console.log(`\n[SD] pyannote-seg-3.0 int8 + campplus zh load=${Date.now() - t}ms rss ${r0}->${rssMB()}MB`);
  t = Date.now();
  const segs = sd.process(w.samples);
  const ms = Date.now() - t;
  const dur = w.samples.length / w.sampleRate;
  const spk = new Set(segs.map((s) => s.speaker));
  console.log(`  ${dur.toFixed(1)}s audio -> ${segs.length} segments, ${spk.size} speakers (threshold 0.9), ${ms}ms RTF ${(ms / 1000 / dur).toFixed(3)} rss ${rssMB()}MB`);
}
