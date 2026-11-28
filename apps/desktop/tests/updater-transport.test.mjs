import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  ERROR_CODES,
  validateTransportUrl,
} from '../src/updater/state-machine.mjs';
import {
  downloadPayloadWithFallback,
  fetchManifestWithFallback,
  loadMirrorsConfig,
  strictFetch,
} from '../src/updater/transport.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(__dirname, '..');

function sha512Base64(buf) {
  return createHash('sha512').update(buf).digest('base64');
}

function makeYaml({ version, payloadUrl, sha512, size }) {
  return [
    `version: ${version}`,
    'files:',
    `  - url: ${payloadUrl}`,
    `    sha512: ${sha512}`,
    `    size: ${size}`,
    `path: ${payloadUrl}`,
    `sha512: ${sha512}`,
    `releaseDate: '2026-11-28T13:30:00.000Z'`,
    '',
  ].join('\n');
}

function startServer(handler) {
  return new Promise((resolveServer) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveServer({ server, port: addr.port, origin: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server) {
  return new Promise((resolveClose) => server.close(() => resolveClose()));
}

test('mirrors.json contains only public HTTPS mirrors, allowed origins, and zero private IPs or LAN hosts', () => {
  const cfg = loadMirrorsConfig({
    configPath: join(APP_ROOT, 'config', 'mirrors.json'),
    platform: 'win32',
    arch: 'x64',
  });
  assert.equal(cfg.official.tier, 'official');
  assert.ok(cfg.official.feedBaseUrl.startsWith('https://'));
  assert.ok(cfg.official.policyUrl.startsWith('https://'));
  assert.ok(Array.isArray(cfg.mirrors) && cfg.mirrors.length >= 1);
  assert.ok(Array.isArray(cfg.allowedPageOrigins) && cfg.allowedPageOrigins.includes('https://github.com'));

  const rawText = readFileSync(join(APP_ROOT, 'config', 'mirrors.json'), 'utf8');
  assert.ok(!/192\.168\.|10\.\d+\.|172\.(1[6-9]|2\d|3[01])\.|\.local\b|http:\/\//i.test(rawText));
  for (const source of cfg.sources) {
    assert.equal(validateTransportUrl(source.feedBaseUrl, { allowLoopbackTest: false }).ok, true);
  }
});

test('validateTransportUrl & strictFetch enforce HTTPS-only in production and reject https->http redirects', async () => {
  assert.equal(validateTransportUrl('http://192.168.1.145:7898/feeds/latest.yml').ok, false);
  assert.equal(validateTransportUrl('http://updates.example.com/latest.yml').ok, false);
  assert.equal(validateTransportUrl('https://user:pass@github.com/latest.yml').ok, false);
  assert.equal(validateTransportUrl('https://goooice.github.io/phytory/feeds/win-x64/latest.yml').ok, true);
  assert.equal(validateTransportUrl('http://127.0.0.1:8080/latest.yml', { allowLoopbackTest: false }).ok, false);
  assert.equal(validateTransportUrl('http://127.0.0.1:8080/latest.yml', { allowLoopbackTest: true }).ok, true);

  // Even when allowLoopbackTest=true, an http server redirecting to another non-loopback http host must fail
  const redirectSrv = await startServer((_req, res) => {
    res.writeHead(302, { location: 'http://updates.example.com/evil.exe' });
    res.end();
  });
  try {
    const res = await strictFetch(`${redirectSrv.origin}/latest.yml`, { allowLoopbackTest: true, timeoutMs: 500 });
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, ERROR_CODES.ERR_INSECURE_FEED);
  } finally {
    await closeServer(redirectSrv.server);
  }
});

test('split-trust manifest & payload fallback handles win-unsigned tampering, official 503 block, and signed fallback', async () => {
  const workRoot = await mkdtemp(join(tmpdir(), 'phytory-d7-transport-'));
  const goodPayload = Buffer.from('PHYTORY-BIN-v0.2.0-' + 'A'.repeat(2048));
  const goodSha = sha512Base64(goodPayload);
  const badPayload = Buffer.from('EVIL-BIN-v0.2.0-' + 'X'.repeat(2048));
  const badSha = sha512Base64(badPayload);

  const mode = {
    officialPages: 'healthy',
    officialReleases: 'timeout',
    mirror1: 'tampered-payload',
    mirror2: 'no-range',
  };

  const officialReleases = await startServer((req, res) => {
    if (mode.officialReleases === 'timeout') {
      setTimeout(() => {
        if (!res.writableEnded) res.end();
      }, 1500);
      return;
    }
    res.writeHead(200);
    res.end(goodPayload);
  });

  const officialPages = await startServer((_req, res) => {
    if (mode.officialPages === '503') {
      res.writeHead(503);
      res.end('down');
      return;
    }
    const payloadUrl = `${officialReleases.origin}/goooice/phytory/releases/download/v0.2.0/Phytory-0.2.0-win-x64-setup.exe`;
    res.writeHead(200, { 'content-type': 'text/yaml' });
    res.end(makeYaml({ version: '0.2.0', payloadUrl, sha512: goodSha, size: goodPayload.length }));
  });

  const mirror1 = await startServer((req, res) => {
    if (mode.mirror1 === '503') {
      res.writeHead(503);
      res.end('down');
      return;
    }
    if (req.url.endsWith('.yml')) {
      const poisoned = mode.mirror1 === 'tampered-both';
      const payloadUrl = `${officialReleases.origin}/goooice/phytory/releases/download/v0.2.0/Phytory-0.2.0-win-x64-setup.exe`;
      res.writeHead(200, { 'content-type': 'text/yaml' });
      res.end(
        makeYaml({
          version: '0.2.0',
          payloadUrl,
          sha512: poisoned ? badSha : goodSha,
          size: poisoned ? badPayload.length : goodPayload.length,
        }),
      );
      return;
    }
    if (req.url.endsWith('.blockmap')) {
      res.writeHead(200);
      res.end('BM');
      return;
    }
    res.writeHead(200);
    res.end(mode.mirror1 === 'tampered-payload' || mode.mirror1 === 'tampered-both' ? badPayload : goodPayload);
  });

  const mirror2 = await startServer((req, res) => {
    if (req.url.endsWith('.yml')) {
      const payloadUrl = `${officialReleases.origin}/goooice/phytory/releases/download/v0.2.0/Phytory-0.2.0-win-x64-setup.exe`;
      res.writeHead(200, { 'content-type': 'text/yaml' });
      res.end(makeYaml({ version: '0.2.0', payloadUrl, sha512: goodSha, size: goodPayload.length }));
      return;
    }
    if (req.url.endsWith('.blockmap')) {
      res.writeHead(mode.mirror2 === 'no-range' ? 404 : 200);
      res.end(mode.mirror2 === 'no-range' ? '404' : 'BM');
      return;
    }
    res.writeHead(200);
    res.end(goodPayload);
  });

  const sources = [
    { id: 'github-official', tier: 'official', feedBaseUrl: `${officialPages.origin}/feeds/win-x64/` },
    {
      id: 'https-mirror-1',
      tier: 'mirror',
      feedBaseUrl: `${mirror1.origin}/feeds/win-x64/`,
      payloadBaseUrl: `${mirror1.origin}/mirror-releases/v0.2.0/`,
    },
    {
      id: 'https-mirror-2',
      tier: 'mirror',
      feedBaseUrl: `${mirror2.origin}/feeds/win-x64/`,
      payloadBaseUrl: `${mirror2.origin}/mirror-releases/v0.2.0/`,
    },
  ];

  try {
    // C02: win-unsigned official manifest + official payload timeout + mirror1 tampered rejected & cleaned + mirror2 full fallback succeeds
    const mf = await fetchManifestWithFallback({
      sources,
      channel: 'stable',
      platform: 'win32',
      signingMode: 'win-unsigned',
      timeoutMs: 300,
      allowLoopbackTest: true,
    });
    assert.equal(mf.ok, true);
    assert.equal(mf.source.tier, 'official');

    const cacheDir = join(workRoot, 'cache');
    mkdirSync(cacheDir, { recursive: true });
    const dl = await downloadPayloadWithFallback({
      manifest: mf.manifest,
      officialFeedBaseUrl: sources[0].feedBaseUrl,
      sources,
      cacheDir,
      preferDifferential: true,
      timeoutMs: 300,
      allowLoopbackTest: true,
    });
    assert.equal(dl.ok, true);
    assert.equal(dl.source.id, 'https-mirror-2');
    assert.equal(dl.attempts[0].errorCode, ERROR_CODES.ERR_PAYLOAD_TIMEOUT);
    assert.equal(dl.attempts[1].errorCode, ERROR_CODES.ERR_PAYLOAD_SHA512_MISMATCH);
    assert.equal(dl.attempts[1].tempCleaned, true);
    assert.equal(dl.blockmapFallback, true);
    assert.equal(existsSync(join(cacheDir, 'pending-0.2.0-https-mirror-1.tmp')), false);
    assert.deepEqual(readFileSync(dl.filePath), goodPayload);

    // C03: win-unsigned official Pages 503 MUST forbid mirror manifest fallback
    mode.officialPages = '503';
    mode.mirror1 = 'tampered-both';
    const blocked = await fetchManifestWithFallback({
      sources,
      channel: 'stable',
      platform: 'win32',
      signingMode: 'win-unsigned',
      timeoutMs: 300,
      allowLoopbackTest: true,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.errorCode, ERROR_CODES.ERR_UNSIGNED_MANIFEST_MIRROR_FORBIDDEN);

    // C04: signed mode allows fallback to mirror2 when official & mirror1 return 503
    mode.mirror1 = '503';
    const signedFallback = await fetchManifestWithFallback({
      sources,
      channel: 'stable',
      platform: 'darwin',
      signingMode: 'mac-notarized',
      timeoutMs: 300,
      allowLoopbackTest: true,
    });
    assert.equal(signedFallback.ok, true);
    assert.equal(signedFallback.source.id, 'https-mirror-2');
  } finally {
    await Promise.all([
      closeServer(officialPages.server),
      closeServer(officialReleases.server),
      closeServer(mirror1.server),
      closeServer(mirror2.server),
    ]);
    rmSync(workRoot, { recursive: true, force: true });
  }
});
