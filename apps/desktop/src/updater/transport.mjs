/**
 * Multi-source HTTPS generic updater transport (ADR 0042 + ADR 0043).
 * Enforces HTTPS-only (loopback HTTP allowed solely via explicit test flag),
 * rejects https->http downgrade redirects, separates official-only manifest trust
 * from mirror payload downloads in win-unsigned mode, and cleans corrupt temp files immediately.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ERROR_CODES,
  evaluateStaticPolicy,
  feedFileNameFor,
  parseGenericFeedYaml,
  resolvePayloadUrlForSource,
  validateTransportUrl,
} from './state-machine.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_MIRRORS_PATH = resolve(__dirname, '..', '..', 'config', 'mirrors.json');
const MAX_REDIRECTS = 5;

function sha512Base64(buf) {
  return createHash('sha512').update(buf).digest('base64');
}

function targetKeyFor(platform, arch = 'x64') {
  if (platform === 'darwin') return 'darwin-arm64';
  if (platform === 'win32') return 'win32-x64';
  return `${platform}-${arch}`;
}

/**
 * Load versioned build-time public HTTPS sources and allowed external origins from mirrors.json.
 */
export function loadMirrorsConfig({
  configPath = DEFAULT_MIRRORS_PATH,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const raw = JSON.parse(readFileSync(configPath, 'utf8'));
  const targetKey = targetKeyFor(platform, arch);

  const officialFeedBase =
    raw.official?.feedBaseByTarget?.[targetKey] ||
    raw.official?.feedBaseByTarget?.['win32-x64'];
  const official = {
    id: raw.official?.id || 'github-official',
    tier: 'official',
    feedBaseUrl: officialFeedBase,
    policyUrl: raw.official?.policyUrl || null,
    releaseBaseUrl: raw.official?.releaseBaseUrl || null,
  };

  const mirrors = (Array.isArray(raw.mirrors) ? raw.mirrors : []).map((m) => ({
    id: m.id,
    tier: 'mirror',
    feedBaseUrl: m.feedBaseByTarget?.[targetKey] || m.feedBaseByTarget?.['win32-x64'],
    payloadPrefix: m.payloadPrefix || null,
    payloadBaseUrl: m.payloadBaseUrl || null,
  }));

  return {
    schemaVersion: raw.schemaVersion ?? 1,
    official,
    mirrors,
    sources: [official, ...mirrors],
    allowedPageOrigins: Array.isArray(raw.allowedPageOrigins) ? [...raw.allowedPageOrigins] : [],
  };
}

/**
 * Fetch a URL enforcing HTTPS-only (loopback HTTP allowed only under allowLoopbackTest)
 * and blocking any https -> http downgrade on redirect.
 */
export async function strictFetch(
  rawUrl,
  { timeoutMs = 10_000, allowLoopbackTest = false, headers = {}, _redirectDepth = 0 } = {},
) {
  const checked = validateTransportUrl(rawUrl, { allowLoopbackTest });
  if (!checked.ok) {
    return { ok: false, errorCode: checked.errorCode };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetch(checked.url.href, {
      headers,
      redirect: 'manual',
      signal: controller.signal,
    });
    if (res.status >= 300 && res.status < 400) {
      if (_redirectDepth >= MAX_REDIRECTS) {
        return { ok: false, errorCode: ERROR_CODES.ERR_FEED_HTTP, status: res.status };
      }
      const loc = res.headers.get('location');
      if (!loc) {
        return { ok: false, errorCode: ERROR_CODES.ERR_FEED_HTTP, status: res.status };
      }
      const nextUrl = new URL(loc, checked.url.href).href;
      // Never allow https -> http downgrade even when allowLoopbackTest is true.
      const nextCheck = validateTransportUrl(nextUrl, {
        allowLoopbackTest: allowLoopbackTest && checked.url.protocol !== 'https:',
      });
      if (!nextCheck.ok) {
        return { ok: false, errorCode: ERROR_CODES.ERR_INSECURE_FEED };
      }
      return strictFetch(nextUrl, {
        timeoutMs,
        allowLoopbackTest,
        headers,
        _redirectDepth: _redirectDepth + 1,
      });
    }
    const body = Buffer.from(await res.arrayBuffer());
    return { ok: res.ok, status: res.status, headers: res.headers, body };
  } catch (err) {
    const isAbort = err && (err.name === 'AbortError' || String(err).includes('aborted'));
    return {
      ok: false,
      errorCode: isAbort ? ERROR_CODES.ERR_FEED_TIMEOUT : ERROR_CODES.ERR_FEED_HTTP,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch generic YAML manifest with split-trust rules:
 * - win-unsigned: Official GitHub Pages ONLY (ERR_UNSIGNED_MANIFEST_MIRROR_FORBIDDEN if mirrors skipped & official unavailable).
 * - Signed modes (mac-notarized, win-signpath, mac-adhoc): Official -> HTTPS Mirrors fallback.
 */
export async function fetchManifestWithFallback({
  sources,
  channel,
  platform,
  signingMode,
  timeoutMs = 10_000,
  allowLoopbackTest = false,
}) {
  const fileName = feedFileNameFor(channel, platform);
  const attempts = [];
  for (const source of sources) {
    if (signingMode === 'win-unsigned' && source.tier !== 'official') {
      attempts.push({
        sourceId: source.id,
        tier: source.tier,
        skipped: true,
        errorCode: ERROR_CODES.ERR_UNSIGNED_MANIFEST_MIRROR_FORBIDDEN,
      });
      continue;
    }
    const feedUrl = new URL(fileName, source.feedBaseUrl).href;
    const res = await strictFetch(feedUrl, { timeoutMs, allowLoopbackTest });
    if (!res.ok) {
      attempts.push({
        sourceId: source.id,
        tier: source.tier,
        status: res.status ?? null,
        errorCode: res.errorCode || ERROR_CODES.ERR_FEED_HTTP,
      });
      continue;
    }
    const parsed = parseGenericFeedYaml(res.body.toString('utf8'));
    if (!parsed.ok) {
      attempts.push({
        sourceId: source.id,
        tier: source.tier,
        errorCode: parsed.errorCode,
      });
      continue;
    }
    attempts.push({ sourceId: source.id, tier: source.tier, ok: true });
    return { ok: true, manifest: parsed.manifest, source, attempts };
  }

  const forbiddenMirrorFallback =
    signingMode === 'win-unsigned' &&
    attempts.some((a) => a.errorCode === ERROR_CODES.ERR_UNSIGNED_MANIFEST_MIRROR_FORBIDDEN);

  return {
    ok: false,
    errorCode: forbiddenMirrorFallback
      ? ERROR_CODES.ERR_UNSIGNED_MANIFEST_MIRROR_FORBIDDEN
      : attempts[0]?.errorCode === ERROR_CODES.ERR_INSECURE_FEED
        ? ERROR_CODES.ERR_INSECURE_FEED
        : ERROR_CODES.ERR_ALL_SOURCES_FAILED,
    attempts,
  };
}

/**
 * Download payload across Official -> HTTPS Mirrors using the pinned official sha512.
 * Supports .blockmap + Range 206 probe with automatic full-package fallback, and immediately
 * unlinks corrupted/tampered temporary files before advancing to the next source.
 */
export async function downloadPayloadWithFallback({
  manifest,
  officialFeedBaseUrl,
  sources,
  cacheDir,
  preferDifferential = true,
  timeoutMs = 10_000,
  allowLoopbackTest = false,
  onProgress = null,
}) {
  mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  const attempts = [];
  const manifestPayloadUrl = manifest.files?.[0]?.url || manifest.path;

  for (const source of sources) {
    const payloadUrl = resolvePayloadUrlForSource(manifestPayloadUrl, officialFeedBaseUrl, source);
    let differentialUsed = false;
    let blockmapFallback = false;

    if (preferDifferential) {
      const bmRes = await strictFetch(`${payloadUrl}.blockmap`, { timeoutMs, allowLoopbackTest });
      if (bmRes.ok) {
        const rangeRes = await strictFetch(payloadUrl, {
          timeoutMs,
          allowLoopbackTest,
          headers: { Range: 'bytes=0-63' },
        });
        if (rangeRes.status === 206) {
          differentialUsed = true;
        } else {
          blockmapFallback = true;
        }
      } else {
        blockmapFallback = true;
      }
    }

    const tempFile = join(cacheDir, `pending-${manifest.version}-${source.id}.tmp`);
    onProgress?.({ progressPct: 25, sourceTier: source.tier });
    const res = await strictFetch(payloadUrl, { timeoutMs, allowLoopbackTest });
    if (!res.ok) {
      attempts.push({
        sourceId: source.id,
        tier: source.tier,
        status: res.status ?? null,
        errorCode:
          res.errorCode === ERROR_CODES.ERR_INSECURE_FEED
            ? ERROR_CODES.ERR_INSECURE_FEED
            : res.errorCode === ERROR_CODES.ERR_FEED_TIMEOUT
              ? ERROR_CODES.ERR_PAYLOAD_TIMEOUT
              : ERROR_CODES.ERR_PAYLOAD_HTTP,
      });
      continue;
    }

    onProgress?.({ progressPct: 75, sourceTier: source.tier });
    writeFileSync(tempFile, res.body, { mode: 0o600 });
    const actualSha = sha512Base64(readFileSync(tempFile));
    if (actualSha !== manifest.sha512) {
      try {
        unlinkSync(tempFile);
      } catch {
        /* best-effort cleanup */
      }
      attempts.push({
        sourceId: source.id,
        tier: source.tier,
        errorCode: ERROR_CODES.ERR_PAYLOAD_SHA512_MISMATCH,
        tempCleaned: !existsSync(tempFile),
      });
      continue;
    }

    const finalPath = join(cacheDir, `verified-${manifest.version}.bin`);
    renameSync(tempFile, finalPath);
    onProgress?.({ progressPct: 100, sourceTier: source.tier });
    attempts.push({
      sourceId: source.id,
      tier: source.tier,
      ok: true,
      differentialUsed,
      blockmapFallback,
    });
    return { ok: true, filePath: finalPath, source, differentialUsed, blockmapFallback, attempts };
  }

  return { ok: false, errorCode: ERROR_CODES.ERR_ALL_SOURCES_FAILED, attempts };
}

/**
 * Fetch optional static `policy.json` with strict Fail-Open semantics.
 * Network errors, timeouts, non-2xx, or malformed JSON never lock local data.
 */
export async function fetchStaticPolicy({
  policyUrl,
  currentVersion,
  allowedPageOrigins,
  lastFailedUpdateVersion = null,
  timeoutMs = 5_000,
  allowLoopbackTest = false,
}) {
  if (!policyUrl) {
    return {
      reachable: false,
      status: null,
      result: evaluateStaticPolicy({
        currentVersion,
        policyJson: null,
        allowedPageOrigins,
        lastFailedUpdateVersion,
        allowLoopbackTest,
      }),
    };
  }
  const res = await strictFetch(policyUrl, { timeoutMs, allowLoopbackTest });
  if (!res.ok) {
    return {
      reachable: false,
      status: res.status ?? null,
      result: evaluateStaticPolicy({
        currentVersion,
        policyJson: null,
        allowedPageOrigins,
        lastFailedUpdateVersion,
        allowLoopbackTest,
      }),
    };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(res.body.toString('utf8'));
  } catch {
    parsed = null;
  }
  return {
    reachable: true,
    status: res.status,
    result: evaluateStaticPolicy({
      currentVersion,
      policyJson: parsed,
      allowedPageOrigins,
      lastFailedUpdateVersion,
      allowLoopbackTest,
    }),
  };
}
