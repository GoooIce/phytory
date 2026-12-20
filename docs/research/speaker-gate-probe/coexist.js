// Coexistence probe: SenseVoice int8 + Silero VAD + CAM++ + KWS zh-en in ONE node process.
const path = require('path');
const RT = '/Users/goooice/code/phytory/.build/dsh-runtime/node_modules';
const sherpa = require(path.join(RT, 'sherpa-onnx-node'));
const D = __dirname;
const SV = '/Users/goooice/Library/Application Support/Phytory/dsh-home/speech-to-text/sensevoice/models/sensevoice-onnx';
const fs = require('fs');
const rss = () => (process.memoryUsage().rss / 1048576).toFixed(0);
const T = 2;
const r = [];
r.push(`baseline rss ${rss()}MB`);
const rec = new sherpa.OfflineRecognizer({ featConfig: { sampleRate: 16000, featureDim: 80 }, modelConfig: { senseVoice: { model: path.join(SV, 'model.int8.onnx'), language: 'auto', useInverseTextNormalization: 1 }, tokens: path.join(SV, 'tokens.txt'), numThreads: T, provider: 'cpu', debug: 0 } });
const vadPath = fs.existsSync(path.join(SV, 'silero_vad.onnx')) ? path.join(SV, 'silero_vad.onnx') : null;
const vad = vadPath ? new sherpa.Vad({ sileroVad: { model: vadPath, threshold: 0.5, minSilenceDuration: 0.5, minSpeechDuration: 0.25, maxSpeechDuration: 30, windowSize: 512 }, sampleRate: 16000, numThreads: T, provider: 'cpu', debug: 0 }, 60) : null;
r.push(`after SenseVoice+VAD(${!!vad}) load rss ${rss()}MB`);
const w = sherpa.readWave(path.join(D, 'leijun-test-sr-1.wav'), false);
const s5 = w.samples.subarray(0, 5 * 16000);
function asr(x) { const s = rec.createStream(); s.acceptWaveform({ sampleRate: 16000, samples: x }); rec.decode(s); return rec.getResult(s).text; }
asr(s5);
let t = process.hrtime.bigint(); let txt; for (let i = 0; i < 3; i++) txt = asr(s5);
r.push(`SenseVoice 5s decode ${(Number(process.hrtime.bigint() - t) / 3e6).toFixed(0)}ms text='${txt.slice(0, 20)}...' rss ${rss()}MB`);
const ex = new sherpa.SpeakerEmbeddingExtractor({ model: path.join(D, '3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx'), numThreads: T, provider: 'cpu', debug: 0 });
function emb(x) { const s = ex.createStream(); s.acceptWaveform({ sampleRate: 16000, samples: x }); s.inputFinished(); return ex.compute(s, false); }
emb(s5);
t = process.hrtime.bigint(); for (let i = 0; i < 3; i++) emb(s5);
r.push(`+CAM++ 5s embedding ${(Number(process.hrtime.bigint() - t) / 3e6).toFixed(0)}ms rss ${rss()}MB`);
const K = path.join(D, 'sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20');
const kw = fs.readFileSync(path.join(K, 'test_wavs/keywords.txt'), 'utf8');
const kws = new sherpa.KeywordSpotter({ featConfig: { sampleRate: 16000, featureDim: 80 }, modelConfig: { transducer: { encoder: path.join(K, 'encoder-epoch-13-avg-2-chunk-16-left-64.int8.onnx'), decoder: path.join(K, 'decoder-epoch-13-avg-2-chunk-16-left-64.onnx'), joiner: path.join(K, 'joiner-epoch-13-avg-2-chunk-16-left-64.int8.onnx') }, tokens: path.join(K, 'tokens.txt'), numThreads: 1, provider: 'cpu', debug: 0 }, keywordsBuf: kw, keywordsBufSize: Buffer.byteLength(kw) });
const ks = kws.createStream();
t = process.hrtime.bigint();
for (let off = 0; off < w.samples.length; off += 1600) { ks.acceptWaveform({ sampleRate: 16000, samples: w.samples.subarray(off, off + 1600) }); while (kws.isReady(ks)) kws.decode(ks); }
r.push(`+KWS streamed ${(w.samples.length / 16000).toFixed(1)}s in ${(Number(process.hrtime.bigint() - t) / 1e6).toFixed(0)}ms rss ${rss()}MB`);
console.log(r.join('\n'));
