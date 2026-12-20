import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, symlink, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createVoiceModelManager } from './voice-model-manager.mjs';

function makeAssetFixtures() {
  const modelBytes = Buffer.from('FAKE-SENSEVOICE-INT8-ONNX-WEIGHTS-V1');
  const tokensBytes = Buffer.from('<blk> 0\nhello 1\nworld 2\n');
  const vadBytes = Buffer.from('FAKE-SILERO-VAD-ONNX-V1');
  const hashOf = (buf) => createHash('sha256').update(buf).digest('hex');
  return {
    buffers: {
      'model.int8.onnx': modelBytes,
      'tokens.txt': tokensBytes,
      'silero_vad.onnx': vadBytes,
    },
    assets: {
      model: {
        key: 'model',
        name: 'model.int8.onnx',
        url: 'https://huggingface.co/test/repo/resolve/abc/model.int8.onnx',
        bytes: modelBytes.byteLength,
        sha256: hashOf(modelBytes),
        subdir: 'sensevoice-onnx',
      },
      tokens: {
        key: 'tokens',
        name: 'tokens.txt',
        url: 'https://huggingface.co/test/repo/resolve/abc/tokens.txt',
        bytes: tokensBytes.byteLength,
        sha256: hashOf(tokensBytes),
        subdir: 'sensevoice-onnx',
      },
      vad: {
        key: 'vad',
        name: 'silero_vad.onnx',
        url: 'https://huggingface.co/test/vad/resolve/def/silero_vad.onnx',
        bytes: vadBytes.byteLength,
        sha256: hashOf(vadBytes),
        subdir: 'silero',
      },
    },
  };
}

function makeStreamingResponse(buffer, { chunkSize = 8, delayMs = 0, signal } = {}) {
  let offset = 0;
  const stream = new ReadableStream({
    async pull(controller) {
      if (signal?.aborted) {
        controller.error(signal.reason ?? new Error('aborted'));
        return;
      }
      if (delayMs > 0) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, delayMs);
          signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(signal.reason ?? new Error('aborted'));
          }, { once: true });
        });
      }
      if (offset >= buffer.byteLength) {
        controller.close();
        return;
      }
      const next = buffer.subarray(offset, Math.min(buffer.byteLength, offset + chunkSize));
      offset += next.byteLength;
      controller.enqueue(new Uint8Array(next));
    },
  });
  return new Response(stream, { status: 200 });
}

test('VoiceModelManager probes mirrors, downloads with SHA-256 & byte-length checks, and saves 0o600 files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-voice-mm-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const { assets, buffers } = makeAssetFixtures();
  const requests = [];
  const fetchFn = async (url, init = {}) => {
    const parsed = new URL(url);
    requests.push({ method: init.method ?? 'GET', origin: parsed.origin, pathname: parsed.pathname });
    const fileName = parsed.pathname.split('/').pop();
    if (init.method === 'HEAD') {
      // Simulate hf-mirror responding faster than huggingface.co
      const delay = parsed.origin === 'https://hf-mirror.com' ? 5 : 40;
      await new Promise((resolve) => setTimeout(resolve, delay));
      return new Response(null, { status: 200 });
    }
    return makeStreamingResponse(buffers[fileName], { signal: init.signal });
  };

  const manager = createVoiceModelManager({
    dataRoot: root,
    assets,
    origins: ['https://huggingface.co', 'https://hf-mirror.com'],
    fetchFn,
  });

  const before = await manager.inspect();
  assert.equal(before.ready, false);
  assert.equal(manager.getSnapshot().phase, 'unprepared');

  const result = await manager.prepare();
  assert.equal(result.ready, true);
  assert.equal(result.offlineImported, false);
  assert.equal(manager.getSnapshot().phase, 'standby');

  // Verify mirror probe preferred hf-mirror.com for GET downloads
  const getOrigins = requests.filter((r) => r.method === 'GET').map((r) => r.origin);
  assert.equal(getOrigins.length, 3);
  assert.ok(getOrigins.every((o) => o === 'https://hf-mirror.com'), `expected hf-mirror.com, got ${JSON.stringify(getOrigins)}`);

  // Verify files exist with exact content and owner-only permissions on POSIX
  const modelContent = await readFile(result.paths.model);
  assert.deepEqual(modelContent, buffers['model.int8.onnx']);
  if (process.platform !== 'win32') {
    const mode = (await stat(result.paths.model)).mode & 0o777;
    assert.equal(mode, 0o600);
  }
  const leftoverParts = (await readdir(join(root, 'models', 'sensevoice-onnx'))).filter((n) => n.endsWith('.part'));
  assert.deepEqual(leftoverParts, []);
});

test('VoiceModelManager rejects SHA-256 / size corruption and leaves zero partial or corrupted target files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-voice-corrupt-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const { assets } = makeAssetFixtures();
  const corruptPayload = Buffer.from('CORRUPTED-WRONG-SHA256-BYTES-0000000'); // exact length 36

  const fetchFn = async (_url, init = {}) => {
    if (init.method === 'HEAD') return new Response(null, { status: 200 });
    return makeStreamingResponse(corruptPayload, { signal: init.signal });
  };

  const manager = createVoiceModelManager({
    dataRoot: root,
    assets,
    origins: ['https://hf-mirror.com'],
    fetchFn,
  });

  await assert.rejects(
    () => manager.prepare({ downloadSource: 'https://hf-mirror.com' }),
    /integrity|checksum|sha-?256/i,
  );
  const snap = manager.getSnapshot();
  assert.equal(snap.phase, 'failed');
  assert.equal(snap.downloadFailure?.reason, 'integrity');

  const dirEntries = await readdir(join(root, 'models', 'sensevoice-onnx')).catch(() => []);
  assert.deepEqual(dirEntries, []);
});

test('VoiceModelManager cancel immediately aborts download & terminates worker; retry reuses already-verified intact files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-voice-cancel-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const { assets, buffers } = makeAssetFixtures();
  let terminateWorkerCalls = 0;
  let stallOnTokens = true;
  const getCalls = [];

  const fetchFn = async (url, init = {}) => {
    const fileName = new URL(url).pathname.split('/').pop();
    if (init.method === 'HEAD') return new Response(null, { status: 200 });
    getCalls.push(fileName);
    if (fileName === 'tokens.txt' && stallOnTokens) {
      // Stall until aborted
      return makeStreamingResponse(buffers[fileName], { chunkSize: 4, delayMs: 250, signal: init.signal });
    }
    return makeStreamingResponse(buffers[fileName], { signal: init.signal });
  };

  const manager = createVoiceModelManager({
    dataRoot: root,
    assets,
    origins: ['https://huggingface.co'],
    fetchFn,
    onCancelTerminateWorker: async () => {
      terminateWorkerCalls += 1;
    },
  });

  // First attempt: model.int8.onnx finishes and passes SHA-256, then tokens.txt stalls -> cancel
  const firstRun = manager.prepare({ downloadSource: 'https://huggingface.co' });
  await new Promise((resolve) => setTimeout(resolve, 60));
  await manager.cancel();
  await assert.rejects(firstRun, /cancel/i);

  assert.equal(terminateWorkerCalls, 1, 'cancel must terminate active worker subprocess');
  assert.equal(manager.getSnapshot().phase, 'cancelled');

  // Verify no leftover .part files exist after cancel
  const sensevoiceEntries = await readdir(join(root, 'models', 'sensevoice-onnx'));
  assert.ok(sensevoiceEntries.includes('model.int8.onnx'), 'verified first asset must remain cached');
  assert.equal(sensevoiceEntries.some((name) => name.endsWith('.part')), false, 'partial file must be cleaned on cancel');

  // Second attempt (retry): must REUSE verified model.int8.onnx without re-downloading it!
  stallOnTokens = false;
  getCalls.length = 0;
  const retryResult = await manager.prepare({ downloadSource: 'https://huggingface.co' });
  assert.equal(retryResult.ready, true);
  assert.equal(getCalls.includes('model.int8.onnx'), false, 'retry must reuse verified model.int8.onnx without re-fetching');
  assert.deepEqual(getCalls, ['tokens.txt', 'silero_vad.onnx']);
});

test('VoiceModelManager offline import uses user local modelDirectory & vadModelPath with ZERO network requests', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-voice-offline-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const offlineModelDir = join(root, 'offline-models');
  const offlineVadDir = join(root, 'offline-vad');
  await mkdir(offlineModelDir, { recursive: true });
  await mkdir(offlineVadDir, { recursive: true });
  const offlineModelPath = join(offlineModelDir, 'model.int8.onnx');
  const offlineTokensPath = join(offlineModelDir, 'tokens.txt');
  const offlineVadPath = join(offlineVadDir, 'silero_vad.onnx');
  await writeFile(offlineModelPath, 'LOCAL-CUSTOM-MODEL');
  await writeFile(offlineTokensPath, 'LOCAL-CUSTOM-TOKENS');
  await writeFile(offlineVadPath, 'LOCAL-CUSTOM-VAD');

  let fetchCalls = 0;
  const fetchFn = async () => {
    fetchCalls += 1;
    throw new Error('Offline import must NEVER issue network requests');
  };

  const manager = createVoiceModelManager({
    dataRoot: join(root, 'cache'),
    fetchFn,
  });

  const inspected = await manager.inspect({
    modelDirectory: offlineModelDir,
    vadModelPath: offlineVadPath,
  });
  assert.equal(inspected.ready, true);
  assert.equal(inspected.offlineImported, true);
  assert.equal(fetchCalls, 0);

  const prepared = await manager.prepare({
    modelDirectory: offlineModelDir,
    vadModelPath: offlineVadPath,
  });
  assert.equal(prepared.ready, true);
  assert.equal(prepared.offlineImported, true);
  assert.equal(prepared.paths.model, offlineModelPath);
  assert.equal(prepared.paths.tokens, offlineTokensPath);
  assert.equal(prepared.paths.vad, offlineVadPath);
  assert.equal(fetchCalls, 0, 'offline preparation must perform zero external network calls');
  assert.equal(manager.getSnapshot().phase, 'standby');
  assert.equal(manager.getSnapshot().offlineImported, true);
});

test('VoiceModelManager rejects symlinks in managed assets/destDir and fails closed on invalid offline paths without falling back to online download', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-voice-sec-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const { assets, buffers } = makeAssetFixtures();
  let fetchCalls = 0;
  const fetchFn = async () => {
    fetchCalls += 1;
    throw new Error('Network download must not run when offline path is invalid or symlinked');
  };

  // 1. Symlinked managed asset file must NOT pass matchesPinnedAsset (lstat rejects symlinks)
  const dataRoot1 = join(root, 'cache-sym-file');
  const modelSubdir1 = join(dataRoot1, 'models', 'sensevoice-onnx');
  const vadSubdir1 = join(dataRoot1, 'models', 'silero');
  await mkdir(modelSubdir1, { recursive: true });
  await mkdir(vadSubdir1, { recursive: true });
  const outsideModel = join(root, 'outside-model.onnx');
  await writeFile(outsideModel, buffers['model.int8.onnx']);
  await symlink(outsideModel, join(modelSubdir1, 'model.int8.onnx'));
  await writeFile(join(modelSubdir1, 'tokens.txt'), buffers['tokens.txt']);
  await writeFile(join(vadSubdir1, 'silero_vad.onnx'), buffers['silero_vad.onnx']);

  const mgr1 = createVoiceModelManager({ dataRoot: dataRoot1, assets, fetchFn });
  const symInspect = await mgr1.inspect();
  assert.equal(symInspect.ready, false);
  assert.ok(symInspect.missingAssets.includes('model'));

  // 2. Symlinked parent destDir must fail closed before downloading
  const dataRoot2 = join(root, 'cache-sym-dir');
  const realOutsideDir = join(root, 'outside-dir');
  await mkdir(join(dataRoot2, 'models'), { recursive: true });
  await mkdir(realOutsideDir, { recursive: true });
  await symlink(realOutsideDir, join(dataRoot2, 'models', 'sensevoice-onnx'));

  const mgr2 = createVoiceModelManager({ dataRoot: dataRoot2, assets, fetchFn });
  await assert.rejects(
    () => mgr2.prepare(),
    /symlink|symbolic link/i,
  );
  assert.equal(fetchCalls, 0);

  // 3. Explicit non-empty invalid offline paths (relative path / symlinked offline dir) must fail closed, NEVER download online!
  const mgr3 = createVoiceModelManager({ dataRoot: join(root, 'cache-invalid-offline'), assets, fetchFn });
  await assert.rejects(
    () => mgr3.prepare({ modelDirectory: 'relative/not-abs', vadModelPath: null }),
    /absolute|invalid|offline/i,
  );
  assert.equal(fetchCalls, 0, 'invalid modelDirectory must never fall back to online download');

  await assert.rejects(
    () => mgr3.prepare({ modelDirectory: null, vadModelPath: 'relative/vad.onnx' }),
    /absolute|invalid|offline/i,
  );
  assert.equal(fetchCalls, 0, 'invalid vadModelPath must never fall back to online download');

  const symOfflineDir = join(root, 'sym-offline-dir');
  const realOfflineDir = join(root, 'real-offline-dir');
  await mkdir(realOfflineDir, { recursive: true });
  await writeFile(join(realOfflineDir, 'model.int8.onnx'), 'M');
  await writeFile(join(realOfflineDir, 'tokens.txt'), 'T');
  await symlink(realOfflineDir, symOfflineDir);
  await assert.rejects(
    () => mgr3.prepare({ modelDirectory: symOfflineDir, vadModelPath: null }),
    /symlink|invalid|offline|missing/i,
  );
  assert.equal(fetchCalls, 0);
});
