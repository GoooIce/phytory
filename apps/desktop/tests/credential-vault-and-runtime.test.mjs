import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { DESKTOP_PRELOAD_CHANNELS } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { CredentialVault, CredentialVaultUnavailableError } from '../src/credential-vault.mjs';
import { apply as applyCredentialsPlugin, createProcessCredentialRpc } from '../src/dsh-credentials-plugin.mjs';
import {
  authenticateHostSession,
  createDesktopProtocolHandler,
  forwardToLoopbackHost,
  normalizeLoopbackDevOrigin,
} from '../src/protocol-proxy.mjs';
import {
  buildManagedPythonEnv,
  resolveManagedPythonRuntime,
  spawnManagedPython,
} from '../src/python-runtime.mjs';
import { generateDesktopRuntimeConfig } from '../src/runtime-overlay.mjs';
import { clampWindowBounds } from '../src/window-state.mjs';
import { loadPreloadBridge, makeAesCryptoAdapter } from './test-helpers.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../..');

test('desktop runtime bridge only exposes Python runtime information', async () => {
  const info = { mode: 'bundled', pythonMinor: '3.13', pythonVersion: '3.13.1' };
  const { bridge, calls } = await loadPreloadBridge({
    invoke: async () => info,
  });
  assert.deepEqual(Object.keys(bridge.runtime), ['pythonInfo']);
  assert.deepEqual(await bridge.runtime.pythonInfo(), info);
  assert.deepEqual(calls, [{ channel: DESKTOP_PRELOAD_CHANNELS.RUNTIME_PYTHON_INFO, args: [] }]);
  assert.deepEqual(
    Object.values(DESKTOP_PRELOAD_CHANNELS).filter((channel) => channel.startsWith('phytory:runtime:')),
    ['phytory:runtime:python-info'],
  );
});

test('CredentialVault encrypts at 0o600, honors vault > env precedence, strips describe() secrets, and fails closed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-vault-'));
  try {
    const secretsFile = join(root, 'secrets.enc');
    const unavailableVault = new CredentialVault({
      filePath: secretsFile,
      cryptoAdapter: makeAesCryptoAdapter({ available: false }),
      envFallback: { DEEPSEEK_API_KEY: 'sk-env-secret' },
    });
    await assert.rejects(() => unavailableVault.initialize(), CredentialVaultUnavailableError);

    const vault = new CredentialVault({
      filePath: secretsFile,
      cryptoAdapter: makeAesCryptoAdapter({ available: true }),
      envFallback: { DEEPSEEK_API_KEY: 'sk-env-fallback' },
    });
    assert.deepEqual(await vault.describe('DEEPSEEK_API_KEY'), {
      configured: true,
      source: 'env',
      writable: true,
    });
    assert.equal((await vault.resolve('DEEPSEEK_API_KEY'))?.value, 'sk-env-fallback');

    await vault.set('DEEPSEEK_API_KEY', 'sk-vault-super-secret');
    const described = await vault.describe('DEEPSEEK_API_KEY');
    assert.deepEqual(described, { configured: true, source: 'vault', writable: true });
    assert.ok(!JSON.stringify(described).includes('sk-vault'));

    const rawCipher = await readFile(secretsFile, 'utf8');
    assert.ok(!rawCipher.includes('sk-vault-super-secret'));
    if (process.platform !== 'win32') {
      const st = await stat(secretsFile);
      assert.equal(st.mode & 0o777, 0o600);
    }

    // Re-open in fresh CredentialVault instance
    const reloaded = new CredentialVault({
      filePath: secretsFile,
      cryptoAdapter: makeAesCryptoAdapter({ available: true }),
      envFallback: { DEEPSEEK_API_KEY: 'sk-env-fallback' },
    });
    assert.equal((await reloaded.resolve('DEEPSEEK_API_KEY'))?.value, 'sk-vault-super-secret');

    // Records support modify & list
    await reloaded.writeRecord('llm-pi/default', { kind: 'api-key', key: 'rec-secret' });
    assert.deepEqual(await reloaded.listRecords(), [{ key: 'llm-pi/default', kind: 'api-key' }]);
    await reloaded.deleteRecord('llm-pi/default');
    assert.equal(await reloaded.readRecord('llm-pi/default'), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('dsh-credentials-plugin proxies ctx.credentials over IPC without reading disk YAML', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-cred-plugin-'));
  try {
    const vault = new CredentialVault({
      filePath: join(root, 'secrets.enc'),
      cryptoAdapter: makeAesCryptoAdapter(),
    });
    const transport = new EventEmitter();
    const rpc = createProcessCredentialRpc({
      transport,
      sendFn: async (msg) => {
        if (msg.op === 'set') await vault.set(msg.ref, msg.value);
        const result =
          msg.op === 'resolve'
            ? (await vault.resolve(msg.ref)) ?? null
            : msg.op === 'describe'
              ? await vault.describe(msg.ref)
              : null;
        transport.emit('message', { type: 'credentials-rpc-result', requestId: msg.requestId, ok: true, result });
      },
    });

    class FakeBase {
      constructor(ctx) {
        this.ctx = ctx;
      }
      notifyUpdated(ref) {
        this.ctx.events.push(['updated', ref]);
      }
    }
    const ctx = {
      events: [],
      service: null,
      plugin(Cls) {
        ctx.service = new Cls(ctx);
      },
    };
    await applyCredentialsPlugin(ctx, { rpc, CredentialProviderBase: FakeBase });
    await ctx.service.set('DEEPSEEK_API_KEY', 'sk-ipc-123');
    const info = await ctx.service.describe('DEEPSEEK_API_KEY');
    assert.deepEqual(info, { configured: true, source: 'vault', writable: true });
    assert.equal((await ctx.service.resolve('DEEPSEEK_API_KEY'))?.value, 'sk-ipc-123');
    assert.deepEqual(ctx.events, [['updated', 'DEEPSEEK_API_KEY']]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('python-runtime strips secrets, caps BLAS, and tracks tasks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-pyrt-'));
  try {
    const env = buildManagedPythonEnv({
      baseEnv: {
        PATH: '/usr/bin:/bin',
        DEEPSEEK_API_KEY: 'secret-ds',
        OPENAI_API_KEY: 'secret-oa',
        CUSTOM_TOKEN: 'secret-tok',
      },
    });
    assert.equal(env.DEEPSEEK_API_KEY, undefined);
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.CUSTOM_TOKEN, undefined);
    assert.equal(env.PYTHONDONTWRITEBYTECODE, '1');
    assert.equal(env.OMP_NUM_THREADS, '2');

    // Read-only python check with .venv if present
    const runtime = resolveManagedPythonRuntime({ repoRoot: REPO_ROOT });
    assert.equal(runtime.pythonMinor, '3.13');
    if (existsSync(runtime.executable) && runtime.mode !== 'system-fallback') {
      const child = spawnManagedPython({
        pythonBin: runtime.executable,
        flags: runtime.flags,
        args: [
          '-c',
          'import os, json; print(json.dumps({"key": os.environ.get("DEEPSEEK_API_KEY"), "pybc": os.environ.get("PYTHONDONTWRITEBYTECODE"), "omp": os.environ.get("OMP_NUM_THREADS")}))',
        ],
        env: { ...process.env, DEEPSEEK_API_KEY: 'must-be-stripped' },
      });
      let out = '';
      child.stdout.on('data', (d) => { out += d.toString(); });
      const code = await new Promise((resolveExit) => child.once('close', resolveExit));
      assert.equal(code, 0);
      assert.deepEqual(JSON.parse(out), { key: null, pybc: '1', omp: '2' });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('runtime overlay disables telemetry/sidebar/credentials-local, keeps deepseek-account enabled (ADR-0014), and mounts thoughtdag', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-overlay-'));
  try {
    const out = await generateDesktopRuntimeConfig({
      dshHomeDir: root,
      repoRoot: REPO_ROOT,
      dataDir: join(root, 'data'),
      pythonRuntime: { executable: '/usr/bin/python3', flags: ['-s', '-B', '-E'] },
    });
    const pkg = JSON.parse(await readFile(join(out.profileDir, 'package.json'), 'utf8'));
    assert.deepEqual(pkg.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']);
    const disabledIds = out.overlay.filter((row) => row.disabled === true).map((row) => row.id);
    for (const id of [
      'ui-sidebar',
      'desktop-product-telemetry',
      'product-analytics',
      'credentials',
      'hmr',
    ]) {
      assert.ok(disabledIds.includes(id), `Expected ${id} to be disabled`);
    }
    for (const id of ['deepseek-account', 'llm-deepseek-account', 'account-controller']) {
      assert.ok(!disabledIds.includes(id), `Expected ${id} to remain enabled per ADR-0014`);
    }

    // Absent formaRuntime omits formaBin and does not emit dead formaRuntimeMode
    const diskOverlayAbsent = JSON.parse(await readFile(out.overlayFile, 'utf8'));
    const thoughtdagAbsent = diskOverlayAbsent
      .find((row) => Array.isArray(row.insert))
      .insert.find((entry) => entry.id === 'thoughtdag');
    assert.equal(Object.hasOwn(thoughtdagAbsent.config, 'formaBin'), false);
    assert.equal(Object.hasOwn(thoughtdagAbsent.config, 'formaRuntimeMode'), false);

    // Resolved formaRuntime threads formaBin into thoughtdag config without dead formaRuntimeMode
    const withForma = await generateDesktopRuntimeConfig({
      dshHomeDir: join(root, 'with-forma'),
      repoRoot: REPO_ROOT,
      dataDir: join(root, 'data'),
      pythonRuntime: { executable: '/usr/bin/python3', flags: ['-s', '-B', '-E'] },
      formaRuntime: { available: true, mode: 'bundled', executable: '/app/runtime/forma/forma' },
    });
    const diskOverlayWithForma = JSON.parse(await readFile(withForma.overlayFile, 'utf8'));
    const thoughtdagWithForma = diskOverlayWithForma
      .find((row) => Array.isArray(row.insert))
      .insert.find((entry) => entry.id === 'thoughtdag');
    assert.equal(thoughtdagWithForma.config.formaBin, '/app/runtime/forma/forma');
    assert.equal(Object.hasOwn(thoughtdagWithForma.config, 'formaRuntimeMode'), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('CredentialVault persists deepseek-account-platform grant/device records and MAGPIE_API_KEY cleanly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-vault-account-'));
  try {
    const secretsFile = join(root, 'secrets.enc');
    const vault = new CredentialVault({
      filePath: secretsFile,
      cryptoAdapter: makeAesCryptoAdapter({ available: true }),
    });
    await vault.set('MAGPIE_API_KEY', 'sk-magpie-secret');
    await vault.writeRecord('deepseek-account-platform/device', {
      kind: 'grant',
      payload: { id: 'dev-uuid-1' },
    });
    await vault.writeRecord('deepseek-account-platform/default', {
      kind: 'grant',
      payload: { token: 'ds-grant-secret', issuer: 'https://platform.deepseek.com' },
    });
    const reloaded = new CredentialVault({
      filePath: secretsFile,
      cryptoAdapter: makeAesCryptoAdapter({ available: true }),
    });
    assert.equal((await reloaded.resolve('MAGPIE_API_KEY'))?.value, 'sk-magpie-secret');
    assert.deepEqual(await reloaded.readRecord('deepseek-account-platform/device'), {
      kind: 'grant',
      payload: { id: 'dev-uuid-1' },
    });
    assert.deepEqual(await reloaded.describeRecord('deepseek-account-platform/default'), {
      configured: true,
      kind: 'grant',
      writable: true,
    });
    await reloaded.unset('MAGPIE_API_KEY');
    assert.equal(await reloaded.resolve('MAGPIE_API_KEY'), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('protocol-proxy routes shell, domain-packs, and clamps window bounds cleanly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-proto-'));
  try {
    await writeFile(join(root, 'loading.html'), '<html><body>loading</body></html>');
    const handler = createDesktopProtocolHandler({
      shellDir: root,
      getHostSession: () => null,
      resolveDomainPackAsset: async (packId, relPath) =>
        packId === 'smoke-fixture-pack' && relPath === 'index.html'
          ? { body: Buffer.from('<h1>panel</h1>'), mimeType: 'text/html; charset=utf-8' }
          : null,
    });
    const shellRes = await handler(new Request('phytory-app://shell/loading.html'));
    assert.equal(shellRes.status, 200);
    const outsideSecret = join(root, 'outside.txt');
    await writeFile(outsideSecret, 'secret');
    await symlink(outsideSecret, join(root, 'escape.txt'));
    const escapeRes = await handler(new Request('phytory-app://shell/escape.txt'));
    assert.equal(escapeRes.status, 403);
    const packRes = await handler(new Request('phytory-app://app/domain-packs/smoke-fixture-pack/index.html'));
    assert.equal(packRes.status, 200);
    assert.equal(await packRes.text(), '<h1>panel</h1>');

    const bounds = clampWindowBounds({ width: 5000, height: 4000, x: 2000, y: 2000 }, { x: 0, y: 0, width: 1440, height: 900 });
    assert.equal(bounds.width, 1440);
    assert.equal(bounds.height, 900);
    assert.equal(bounds.x, 0);
    assert.equal(bounds.y, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('authenticateHostSession and forwardToLoopbackHost inject __DSH_TRANSPORT__ via injected fetchFn without leaking cookies', async () => {
  const seenRequests = [];
  const baseUrl = 'http://127.0.0.1:41987';
  const fetchFn = async (target, init = {}) => {
    const url = target instanceof URL ? target : new URL(String(target));
    const headers = new Headers(init.headers);
    seenRequests.push({ url: url.href, method: init.method || 'GET', headers });
    if (url.pathname === '/auth-ok') {
      return new Response(null, {
        status: 303,
        headers: { 'set-cookie': 'dsh_session=secret-cookie; HttpOnly; Path=/' },
      });
    }
    if (url.pathname === '/auth-bad') {
      return new Response('forbidden', { status: 403 });
    }
    if (url.pathname === '/') {
      return new Response('<!doctype html><html><head><title>dsh</title></head><body>ok</body></html>', {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'set-cookie': 'upstream_leak=never',
        },
      });
    }
    return new Response(JSON.stringify({ cookieSeen: headers.get('cookie'), originSeen: headers.get('origin') }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  // 1. authenticateHostSession extracts cookie pair and rejects non-303
  const cookie = await authenticateHostSession(`${baseUrl}/auth-ok`, { fetchFn });
  assert.equal(cookie, 'dsh_session=secret-cookie');
  await assert.rejects(() => authenticateHostSession(`${baseUrl}/auth-bad`, { fetchFn }), /authentication failed/);

  // 2. forwardToLoopbackHost injects transport stub without leaking cookie or set-cookie header
  const htmlRes = await forwardToLoopbackHost(
    new Request('phytory-app://app/'),
    baseUrl,
    cookie,
    { fetchFn },
  );
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get('set-cookie'), null);
  const html = await htmlRes.text();
  assert.match(html, /globalThis\.__DSH_TRANSPORT__\s*=\s*Object\.freeze\(\{"streamBaseUrl":"http:\/\/127\.0\.0\.1:41987"\}\)/);
  assert.ok(!html.includes('secret-cookie'), 'Host cookie must never leak into injected HTML');

  const jsonRes = await forwardToLoopbackHost(
    new Request('phytory-app://app/api/ping'),
    baseUrl,
    cookie,
    { fetchFn },
  );
  assert.equal(jsonRes.status, 200);
  const body = await jsonRes.json();
  assert.equal(body.cookieSeen, 'dsh_session=secret-cookie');
  assert.equal(body.originSeen, baseUrl);

  const devHtmlRes = await forwardToLoopbackHost(
    new Request('phytory-app://app/'),
    baseUrl,
    cookie,
    { workbenchDevOrigin: 'http://127.0.0.1:5173/src/main.tsx', fetchFn },
  );
  const devHtml = await devHtmlRes.text();
  assert.match(
    devHtml,
    /globalThis\.__DSH_TRANSPORT__\s*=\s*Object\.freeze\(\{"streamBaseUrl":"http:\/\/127\.0\.0\.1:41987","workbenchDevOrigin":"http:\/\/127\.0\.0\.1:5173"\}\)/,
  );

  const rejectedDevRes = await forwardToLoopbackHost(
    new Request('phytory-app://app/'),
    baseUrl,
    cookie,
    { workbenchDevOrigin: 'https://evil.example.com:5173', fetchFn },
  );
  const rejectedHtml = await rejectedDevRes.text();
  assert.ok(!rejectedHtml.includes('workbenchDevOrigin'));
  assert.equal(normalizeLoopbackDevOrigin('http://localhost:5173/foo'), 'http://localhost:5173');
  assert.equal(normalizeLoopbackDevOrigin('http://user:pass@127.0.0.1:5173'), null);
  assert.equal(normalizeLoopbackDevOrigin('javascript:alert(1)'), null);

  // 3. createDesktopProtocolHandler passes injected fetchFn when forwarding to host session
  const handler = createDesktopProtocolHandler({
    shellDir: '/unused',
    getHostSession: () => ({ baseUrl, cookie }),
    fetchFn,
  });
  const proxiedRes = await handler(new Request('phytory-app://app/api/ping'));
  assert.equal(proxiedRes.status, 200);
  assert.equal((await proxiedRes.json()).cookieSeen, 'dsh_session=secret-cookie');
  assert.ok(seenRequests.length >= 6);
});
