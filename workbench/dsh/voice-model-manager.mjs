/**
 * On-demand SenseVoice-Small int8 + Silero VAD model cache verifier, multi-origin
 * SHA-256 downloader, cancellation cleanup controller, and offline local directory importer
 * (ADR-0040 §2 / #309).
 *
 * Reuses the exact `$DSH_HOME/speech-to-text/sensevoice` layout from
 * `@deepseek-ai/dsh-experimental-speech-to-text-sensevoice`, adding 0 MB to installers.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, lstat, mkdir, rename, rm } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  HardenedLocalFsError,
  SYMLINK_POLICIES,
  assertNoSymlinkFileTarget,
  resolveConfinedPath,
} from '../../packages/workbench-protocols/src/hardened-local-fs.mjs';
import {
  SENSEVOICE_ASSET_LOCK,
  VOICE_DEFAULT_MODEL_ORIGINS,
  normalizeVoiceDownloadOrigin,
} from '../../packages/workbench-protocols/src/voice-runtime-contract.mjs';

const DEFAULT_PROBE_TIMEOUT_MS = 3_000;
const PROGRESS_EMIT_INTERVAL_MS = 100;

export class VoiceModelDownloadError extends Error {
  constructor({ resource, source, reason, status, code, message }, options = {}) {
    super(
      message
        ?? `Failed to download ${resource} from ${source} (${reason}${status ? ` HTTP ${status}` : ''})`,
      options,
    );
    this.name = 'VoiceModelDownloadError';
    this.download = Object.freeze({
      resource,
      source,
      reason,
      ...(status !== undefined ? { status } : {}),
      ...(code !== undefined ? { code } : {}),
    });
  }
}

function parseOfflinePathInput(raw, label) {
  if (raw === undefined || raw === null) {
    return { specified: false, path: null, error: null };
  }
  if (typeof raw !== 'string') {
    return { specified: true, path: null, error: `Invalid offline ${label}: expected an absolute path string` };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { specified: false, path: null, error: null };
  }
  if (trimmed.includes('\0') || !isAbsolute(trimmed)) {
    return { specified: true, path: null, error: `Invalid offline ${label}: must be an absolute path without null bytes (${trimmed})` };
  }
  return { specified: true, path: resolve(trimmed), error: null };
}

async function isRegularFileNoSymlink(filePath) {
  try {
    const lst = await lstat(filePath);
    if (lst.isSymbolicLink() || !lst.isFile()) return false;
    return true;
  } catch {
    return false;
  }
}

async function isRealDirectoryNoSymlink(dirPath) {
  try {
    const lst = await lstat(dirPath);
    if (lst.isSymbolicLink() || !lst.isDirectory()) return false;
    return true;
  } catch {
    return false;
  }
}

async function matchesPinnedAsset(filePath, asset, signal) {
  signal?.throwIfAborted?.();
  try {
    const info = await lstat(filePath);
    if (info.isSymbolicLink() || !info.isFile()) return false;
    if (info.size !== asset.bytes) return false;
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(filePath, { signal })) {
      digest.update(chunk);
    }
    return digest.digest('hex') === asset.sha256;
  } catch (error) {
    if (error && error.code === 'ENOENT') return false;
    if (signal?.aborted) throw error;
    return false;
  }
}

function classifyFetchError(error) {
  const code = typeof error?.cause?.code === 'string'
    ? error.cause.code
    : (typeof error?.code === 'string' ? error.code : undefined);
  if (code && ['ENOTFOUND', 'EAI_AGAIN'].includes(code)) return { reason: 'dns', code };
  if (code && ['ENOSPC', 'EACCES', 'EPERM', 'EROFS'].includes(code)) return { reason: 'storage', code };
  if (code && ['CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT'].includes(code)) {
    return { reason: 'certificate', code };
  }
  if (code) return { reason: 'network', code };
  return { reason: 'network' };
}

export async function probeAndOrderVoiceOrigins(
  assetUrl,
  origins,
  { timeoutMs = DEFAULT_PROBE_TIMEOUT_MS, signal, fetchFn = globalThis.fetch } = {},
) {
  signal?.throwIfAborted?.();
  const pathname = new URL(assetUrl).pathname;
  const urls = [...new Set(origins.map((origin) => new URL(pathname, origin).href))];
  if (urls.length <= 1) return urls;

  const probeDone = new AbortController();
  const timer = setTimeout(() => {
    probeDone.abort(new Error('Voice source probe timed out'));
  }, timeoutMs);
  timer.unref?.();

  const signals = signal ? [signal, probeDone.signal] : [probeDone.signal];
  const combined = AbortSignal.any(signals);

  const requests = urls.map(async (url) => {
    const response = await fetchFn(url, { method: 'HEAD', signal: combined });
    return { url, response };
  });

  let fastest = null;
  try {
    fastest = await Promise.any(
      requests.map(async (promise) => {
        const { url, response } = await promise;
        if (!response || !response.ok) {
          throw new Error(`Probe failed with HTTP ${response?.status ?? 0}`);
        }
        return url;
      }),
    );
  } catch {
    // Fallback to configured order when HEAD is unsupported or timed out.
  } finally {
    clearTimeout(timer);
    probeDone.abort();
    const settled = await Promise.allSettled(requests);
    await Promise.allSettled(
      settled.map(async (entry) => {
        if (entry.status === 'fulfilled') {
          await entry.value.response?.body?.cancel?.().catch(() => {});
        }
      }),
    );
  }

  signal?.throwIfAborted?.();
  return fastest ? [fastest, ...urls.filter((url) => url !== fastest)] : urls;
}

export function createVoiceModelManager({
  dataRoot,
  assets = SENSEVOICE_ASSET_LOCK,
  origins = VOICE_DEFAULT_MODEL_ORIGINS,
  probeTimeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  fetchFn = globalThis.fetch,
  onCancelTerminateWorker = null,
  now = () => Date.now(),
} = {}) {
  if (typeof dataRoot !== 'string' || !dataRoot.trim()) {
    throw new TypeError('dataRoot must be a non-empty string');
  }
  const resolvedDataRoot = resolve(dataRoot.trim());
  const normalizedOrigins = [...new Set(
    (Array.isArray(origins) ? origins : VOICE_DEFAULT_MODEL_ORIGINS)
      .map(normalizeVoiceDownloadOrigin)
      .filter(Boolean),
  )];
  const downloadSources = Object.freeze(
    normalizedOrigins.length > 0 ? normalizedOrigins : [...VOICE_DEFAULT_MODEL_ORIGINS],
  );

  const listeners = new Set();
  let lastProgressAt = 0;
  let activePrep = null;

  let snapshot = Object.freeze({
    phase: 'unprepared',
    step: null,
    resource: null,
    completedBytes: 0,
    totalBytes: 0,
    downloadSources,
    selectedSource: null,
    offlineImported: false,
    resolvedPaths: null,
    error: null,
    downloadFailure: null,
    updatedAt: now(),
  });

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* isolate subscriber errors */
      }
    }
  };

  const updateSnapshot = (patch, { throttleProgress = false } = {}) => {
    const ts = now();
    const next = Object.freeze({
      ...snapshot,
      ...patch,
      updatedAt: ts,
    });
    const isProgressTick =
      throttleProgress
      && next.phase === 'downloading'
      && snapshot.phase === 'downloading'
      && next.resource === snapshot.resource
      && next.completedBytes < next.totalBytes
      && ts - lastProgressAt < PROGRESS_EMIT_INTERVAL_MS;
    snapshot = next;
    if (isProgressTick) return;
    lastProgressAt = ts;
    emit();
  };

  function resolvePaths({ modelDirectory = null, vadModelPath = null } = {}) {
    const modelDirSpec = parseOfflinePathInput(modelDirectory, 'modelDirectory');
    const vadSpec = parseOfflinePathInput(vadModelPath, 'vadModelPath');
    const customModelDir = modelDirSpec.path;
    const customVadPath = vadSpec.path;
    const modelDir = customModelDir ?? join(resolvedDataRoot, 'models', assets.model.subdir);
    const vadDir = join(resolvedDataRoot, 'models', assets.vad.subdir);
    return {
      modelDirSpec,
      vadSpec,
      customModelDir,
      customVadPath,
      modelDir,
      vadDir,
      paths: Object.freeze({
        model: join(modelDir, assets.model.name),
        tokens: join(modelDir, assets.tokens.name),
        vad: customVadPath ?? join(vadDir, assets.vad.name),
      }),
    };
  }

  async function inspect(options = {}) {
    const signal = options.signal;
    const { modelDirSpec, vadSpec, customModelDir, customVadPath, paths } = resolvePaths(options);
    const missingAssets = [];

    const checkOffline = async (filePath, key) => {
      if (!(await isRegularFileNoSymlink(filePath))) {
        missingAssets.push(key);
        return false;
      }
      return true;
    };
    const checkManaged = async (filePath, asset) => {
      if (!(await matchesPinnedAsset(filePath, asset, signal))) {
        missingAssets.push(asset.key);
        return false;
      }
      return true;
    };

    let modelOk = false;
    let tokensOk = false;
    if (modelDirSpec.specified) {
      if (!customModelDir || !(await isRealDirectoryNoSymlink(customModelDir))) {
        missingAssets.push('model', 'tokens');
      } else {
        modelOk = await checkOffline(paths.model, 'model');
        tokensOk = await checkOffline(paths.tokens, 'tokens');
      }
    } else {
      modelOk = await checkManaged(paths.model, assets.model);
      tokensOk = await checkManaged(paths.tokens, assets.tokens);
    }

    let vadOk = false;
    if (vadSpec.specified) {
      if (!customVadPath) {
        missingAssets.push('vad');
      } else {
        vadOk = await checkOffline(paths.vad, 'vad');
      }
    } else {
      vadOk = await checkManaged(paths.vad, assets.vad);
    }

    const ready = modelOk && tokensOk && vadOk;
    const offlineImported = Boolean(modelDirSpec.specified || vadSpec.specified);

    if (!activePrep) {
      updateSnapshot({
        phase: ready ? 'standby' : 'unprepared',
        step: ready ? 'verify' : null,
        resource: null,
        completedBytes: 0,
        totalBytes: 0,
        offlineImported: ready ? offlineImported : false,
        resolvedPaths: ready ? paths : null,
        error: null,
        downloadFailure: null,
      });
    }

    return Object.freeze({
      ready,
      offlineImported: ready && offlineImported,
      paths: ready ? paths : null,
      missingAssets: Object.freeze(missingAssets),
    });
  }

  async function assertSafeManagedDestDir(asset, destDir) {
    try {
      const rootStat = await lstat(resolvedDataRoot);
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
        throw new HardenedLocalFsError(`Voice model dataRoot must be a real directory (symlink rejected): ${resolvedDataRoot}`, {
          code: 'ERR_SYMLINK_REJECTED',
          status: 403,
          reason: 'symlink',
        });
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    await mkdir(resolvedDataRoot, { recursive: true, mode: 0o700 });
    const dirCheck = await resolveConfinedPath({
      rootDir: resolvedDataRoot,
      segments: ['models', asset.subdir],
      symlinkPolicy: SYMLINK_POLICIES.REJECT_ALL,
      expect: 'directory',
      allowMissing: true,
    });
    if (!dirCheck.ok) {
      throw new HardenedLocalFsError(`Voice model destination directory rejected (${dirCheck.reason}): ${destDir}`, {
        code: dirCheck.code ?? 'ERR_SYMLINK_REJECTED',
        status: 403,
        reason: dirCheck.reason,
      });
    }
    await mkdir(destDir, { recursive: true, mode: 0o700 });
    if (!(await isRealDirectoryNoSymlink(destDir))) {
      throw new HardenedLocalFsError(`Voice model destination directory must not be a symlink: ${destDir}`, {
        code: 'ERR_SYMLINK_REJECTED',
        status: 403,
        reason: 'symlink',
      });
    }
  }

  async function downloadVerifiedAsset(asset, destDir, selectedOrigins, step, signal) {
    signal.throwIfAborted();
    await assertSafeManagedDestDir(asset, destDir);
    const destination = join(destDir, asset.name);
    await assertNoSymlinkFileTarget(destination);

    // Reuse intact verified files across retries without re-fetching.
    if (await matchesPinnedAsset(destination, asset, signal)) {
      return destination;
    }

    const orderedUrls = await probeAndOrderVoiceOrigins(asset.url, selectedOrigins, {
      timeoutMs: probeTimeoutMs,
      signal,
      fetchFn,
    });

    let lastError = null;
    for (let idx = 0; idx < orderedUrls.length; idx += 1) {
      const targetUrl = orderedUrls[idx];
      const sourceOrigin = new URL(targetUrl).origin;
      const partialPath = `${destination}.${randomUUID()}.part`;
      try {
        const response = await fetchFn(targetUrl, { method: 'GET', signal });
        if (!response || !response.ok || !response.body) {
          await response?.body?.cancel?.().catch(() => {});
          throw new VoiceModelDownloadError({
            resource: asset.name,
            source: sourceOrigin,
            reason: 'http',
            status: response?.status ?? 0,
          });
        }

        const digest = createHash('sha256');
        let completedBytes = 0;
        updateSnapshot({
          phase: 'downloading',
          step,
          resource: asset.name,
          completedBytes: 0,
          totalBytes: asset.bytes,
          selectedSource: sourceOrigin,
          error: null,
          downloadFailure: null,
        });

        const verifier = new Transform({
          transform(chunk, _encoding, callback) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            completedBytes += buf.byteLength;
            if (completedBytes > asset.bytes) {
              callback(new VoiceModelDownloadError({
                resource: asset.name,
                source: sourceOrigin,
                reason: 'integrity',
                message: `Integrity check failed for ${asset.name}: payload exceeded ${asset.bytes} bytes`,
              }));
              return;
            }
            digest.update(buf);
            updateSnapshot(
              {
                phase: 'downloading',
                step,
                resource: asset.name,
                completedBytes,
                totalBytes: asset.bytes,
                selectedSource: sourceOrigin,
              },
              { throttleProgress: true },
            );
            callback(null, buf);
          },
        });

        await pipeline(
          response.body,
          verifier,
          createWriteStream(partialPath, { flags: 'wx', mode: 0o600 }),
          { signal },
        );

        const actualSha256 = digest.digest('hex');
        if (completedBytes !== asset.bytes || actualSha256 !== asset.sha256) {
          throw new VoiceModelDownloadError({
            resource: asset.name,
            source: sourceOrigin,
            reason: 'integrity',
            message: `SHA-256 / byte-length integrity mismatch for ${asset.name}`,
          });
        }

        signal.throwIfAborted();
        if (process.platform !== 'win32') {
          await chmod(partialPath, 0o600).catch(() => {});
        }
        await rename(partialPath, destination);
        return destination;
      } catch (error) {
        await rm(partialPath, { force: true }).catch(() => {});
        if (signal.aborted) {
          throw error;
        }
        const wrapped = error instanceof VoiceModelDownloadError
          ? error
          : new VoiceModelDownloadError({
              resource: asset.name,
              source: sourceOrigin,
              ...classifyFetchError(error),
            }, { cause: error });
        lastError = wrapped;
        if (wrapped.download.reason === 'storage' || idx === orderedUrls.length - 1) {
          throw wrapped;
        }
      }
    }

    throw lastError ?? new Error(`Failed to download ${asset.name}`);
  }

  async function prepare(options = {}) {
    if (activePrep) {
      return activePrep.promise;
    }

    const explicitSource = options.downloadSource !== undefined && options.downloadSource !== null
      ? normalizeVoiceDownloadOrigin(options.downloadSource)
      : null;
    if (options.downloadSource !== undefined && options.downloadSource !== null && !explicitSource) {
      throw new Error('Invalid voice model downloadSource origin');
    }
    if (explicitSource && !downloadSources.includes(explicitSource)) {
      throw new Error(`Unsupported voice model downloadSource: ${explicitSource}`);
    }

    const selectedOrigins = explicitSource ? [explicitSource] : [...downloadSources];
    const abortController = new AbortController();
    const { signal } = abortController;

    const { modelDirSpec, vadSpec, customModelDir, customVadPath, modelDir, vadDir, paths } = resolvePaths(options);

    const run = async () => {
      updateSnapshot({
        phase: 'checking',
        step: 'check',
        resource: null,
        completedBytes: 0,
        totalBytes: 0,
        selectedSource: explicitSource,
        offlineImported: Boolean(modelDirSpec.specified || vadSpec.specified),
        error: null,
        downloadFailure: null,
      });

      // Validate ALL explicit offline paths upfront (fail closed, never fall back to online download)
      if (modelDirSpec.specified) {
        if (!customModelDir) {
          throw new Error(modelDirSpec.error ?? 'Invalid offline modelDirectory path');
        }
        if (!(await isRealDirectoryNoSymlink(customModelDir))) {
          throw new Error(`Offline model directory does not exist, is not a directory, or is a symlink: ${customModelDir}`);
        }
        const modelPresent = await isRegularFileNoSymlink(paths.model);
        const tokensPresent = await isRegularFileNoSymlink(paths.tokens);
        if (!modelPresent || !tokensPresent) {
          throw new Error(
            `Offline model directory is missing ${!modelPresent ? assets.model.name : assets.tokens.name}: ${customModelDir}`,
          );
        }
      }
      if (vadSpec.specified) {
        if (!customVadPath) {
          throw new Error(vadSpec.error ?? 'Invalid offline vadModelPath');
        }
        const vadPresent = await isRegularFileNoSymlink(paths.vad);
        if (!vadPresent) {
          throw new Error(`Offline Silero VAD model file not found, not a regular file, or is a symlink: ${customVadPath}`);
        }
      }

      if (!modelDirSpec.specified) {
        await downloadVerifiedAsset(assets.model, modelDir, selectedOrigins, 'model', signal);
        await downloadVerifiedAsset(assets.tokens, modelDir, selectedOrigins, 'model', signal);
      }

      if (!vadSpec.specified) {
        await downloadVerifiedAsset(assets.vad, vadDir, selectedOrigins, 'vad', signal);
      }

      signal.throwIfAborted();
      updateSnapshot({ phase: 'checking', step: 'verify', resource: null });

      // Final full integrity check (managed assets checked by SHA-256; offline assets checked as regular files)
      const verified = await inspect({
        modelDirectory: customModelDir,
        vadModelPath: customVadPath,
        signal,
      });
      if (!verified.ready) {
        throw new Error('Voice model verification failed after preparation');
      }

      const offlineImported = Boolean(customModelDir || customVadPath);
      updateSnapshot({
        phase: 'standby',
        step: 'verify',
        resource: null,
        completedBytes: 0,
        totalBytes: 0,
        offlineImported,
        resolvedPaths: paths,
        error: null,
        downloadFailure: null,
      });

      return Object.freeze({
        ready: true,
        offlineImported,
        paths,
      });
    };

    const promise = run().catch((error) => {
      if (signal.aborted) {
        updateSnapshot({
          phase: 'cancelled',
          resource: null,
          error: null,
          downloadFailure: null,
        });
        const cancelledErr = new Error('Voice model preparation cancelled');
        cancelledErr.name = 'AbortError';
        throw cancelledErr;
      }
      updateSnapshot({
        phase: 'failed',
        resource: null,
        error: error instanceof Error ? error.message : String(error),
        downloadFailure: error instanceof VoiceModelDownloadError ? error.download : null,
      });
      throw error;
    }).finally(() => {
      if (activePrep?.abortController === abortController) {
        activePrep = null;
      }
    });

    activePrep = { abortController, promise };
    return promise;
  }

  async function cancel() {
    const running = activePrep;
    if (running) {
      updateSnapshot({ phase: 'cancelling', resource: null });
      running.abortController.abort(new Error('Voice model preparation cancelled'));
    }
    if (typeof onCancelTerminateWorker === 'function') {
      await Promise.resolve(onCancelTerminateWorker()).catch(() => {});
    }
    if (running) {
      await running.promise.catch(() => {});
    } else if (snapshot.phase !== 'standby' && snapshot.phase !== 'ready') {
      updateSnapshot({ phase: 'cancelled', resource: null, error: null, downloadFailure: null });
    }
  }

  return Object.freeze({
    getSnapshot() {
      return snapshot;
    },
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    inspect,
    prepare,
    cancel,
    resolvePaths,
  });
}
