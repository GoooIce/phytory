import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { CONFINED_ARTIFACT_OFFLINE_CSP } from '../../../packages/workbench-protocols/src/confined-asset-contract.mjs';
import { DESKTOP_PRELOAD_CHANNELS } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { CredentialVault, CredentialVaultUnavailableError } from '../src/credential-vault.mjs';
import { apply as applyCredentialsPlugin, createProcessCredentialRpc } from '../src/dsh-credentials-plugin.mjs';
import {
  authenticateHostSession,
  createDesktopProtocolHandler,
  forwardToLoopbackHost,
  normalizeLoopbackDevOrigin,
} from '../src/protocol-proxy.mjs';
import { locateDshNodeModules } from '../src/host-supervisor.mjs';
import {
  buildManagedPythonEnv,
  isSecretEnvVariable,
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

test('CredentialVault refuses symlinked secrets.enc and parent symlinks and enforces 0o600 under permissive umask', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-vault-hardened-'));
  const prevUmask = process.platform === 'win32' ? null : process.umask(0o000);
  try {
    const victim = join(root, 'victim.txt');
    const outsideDir = join(root, 'outside-dir');
    await mkdir(outsideDir, { recursive: true });
    await writeFile(victim, 'DO_NOT_OVERWRITE', 'utf8');

    // 1. Pre-existing symlinked secrets.enc rejected on both initialize() and set()
    const symlinkSecrets = join(root, 'secrets-link.enc');
    await symlink(victim, symlinkSecrets);
    const linkVault = new CredentialVault({
      filePath: symlinkSecrets,
      cryptoAdapter: makeAesCryptoAdapter({ available: true }),
    });
    await assert.rejects(() => linkVault.initialize(), { code: 'ERR_SYMLINK_REJECTED' });
    await assert.rejects(() => linkVault.set('MAGPIE_API_KEY', 'sk-test'), { code: 'ERR_SYMLINK_REJECTED' });
    assert.equal(await readFile(victim, 'utf8'), 'DO_NOT_OVERWRITE');

    // 2. Symlinked parent directory (and nested missing subdir beneath symlink parent) rejected
    const symlinkParent = join(root, 'linked-vault-dir');
    await symlink(outsideDir, symlinkParent);
    const parentLinkVault = new CredentialVault({
      filePath: join(symlinkParent, 'secrets.enc'),
      cryptoAdapter: makeAesCryptoAdapter({ available: true }),
    });
    await assert.rejects(() => parentLinkVault.initialize(), { code: 'ERR_SYMLINK_REJECTED' });
    await assert.rejects(() => parentLinkVault.set('MAGPIE_API_KEY', 'sk-test'), { code: 'ERR_SYMLINK_REJECTED' });
    assert.equal(existsSync(join(outsideDir, 'secrets.enc')), false);

    const nestedParentLinkVault = new CredentialVault({
      filePath: join(symlinkParent, 'nested', 'secrets.enc'),
      cryptoAdapter: makeAesCryptoAdapter({ available: true }),
    });
    await assert.rejects(() => nestedParentLinkVault.set('MAGPIE_API_KEY', 'sk-test'), { code: 'ERR_SYMLINK_REJECTED' });
    assert.equal(existsSync(join(outsideDir, 'nested', 'secrets.enc')), false);

    // 3. Umask-proof 0o600 enforcement under permissive umask(0o000)
    const hardenedSecrets = join(root, 'real-vault', 'secrets.enc');
    const hardenedVault = new CredentialVault({
      filePath: hardenedSecrets,
      cryptoAdapter: makeAesCryptoAdapter({ available: true }),
    });
    await hardenedVault.set('DEEPSEEK_API_KEY', 'sk-umask-proof');
    if (process.platform !== 'win32') {
      const st = await stat(hardenedSecrets);
      assert.equal(st.mode & 0o777, 0o600, 'secrets.enc must remain 0o600 even under umask 0o000');
    }
  } finally {
    if (prevUmask !== null) process.umask(prevUmask);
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

test('python-runtime strips secrets, caps BLAS, tracks tasks, and host-supervisor locates .build/dsh-runtime & worktrees', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-pyrt-'));
  try {
    const env = buildManagedPythonEnv({
      baseEnv: {
        PATH: '/usr/bin:/bin',
        DEEPSEEK_API_KEY: 'secret-ds',
        OPENAI_API_KEY: 'secret-oa',
        MAGPIE_GATEWAY_KEY: 'secret-mg',
        GEMINI_API_KEY: 'secret-gem',
        GOOGLE_API_KEY: 'secret-goog',
        SSH_PRIVATE_KEY: 'secret-priv',
        CUSTOM_TOKEN: 'secret-tok',
      },
    });
    assert.equal(isSecretEnvVariable('MAGPIE_GATEWAY_KEY'), true);
    assert.equal(isSecretEnvVariable('GEMINI_API_KEY'), true);
    assert.equal(isSecretEnvVariable('SSH_PRIVATE_KEY'), true);
    assert.equal(isSecretEnvVariable('PHYTORY_DATASET_BINDINGS'), false);
    assert.equal(env.DEEPSEEK_API_KEY, undefined);
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.MAGPIE_GATEWAY_KEY, undefined);
    assert.equal(env.GEMINI_API_KEY, undefined);
    assert.equal(env.GOOGLE_API_KEY, undefined);
    assert.equal(env.SSH_PRIVATE_KEY, undefined);
    assert.equal(env.CUSTOM_TOKEN, undefined);
    assert.equal(env.PYTHONDONTWRITEBYTECODE, '1');
    assert.equal(env.OMP_NUM_THREADS, '2');

    // host-supervisor locateDshNodeModules discovers local .build/dsh-runtime and secondary worktree copies
    const localDsh = '/wt/.build/dsh-runtime/node_modules';
    const mainDsh = '/main/.build/dsh-runtime/node_modules';
    assert.equal(
      locateDshNodeModules({
        isPackaged: false,
        repoRoot: '/wt',
        homeDir: '',
        env: {},
        existsSyncFn: (p) => p === join(localDsh, '@deepseek-ai', 'dsh', 'package.json'),
      }),
      localDsh,
    );
    assert.equal(
      locateDshNodeModules({
        isPackaged: false,
        repoRoot: '/wt',
        homeDir: '',
        env: {},
        existsSyncFn: (p) => p === join(mainDsh, '@deepseek-ai', 'dsh', 'package.json'),
        gitCommonDirResolver: () => '/main/.git',
      }),
      mainDsh,
    );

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
      'session-telemetry-otel',
      'ui-brand-official',
      'preset-chat',
      'action-cards',
      'client-ui-action-cards',
      'creation-recommendations',
      'client-ui-creation-recommendations',
      'plugin-recommendations',
      'client-ui-plugin-recommendations',
      'deepseek-chat-import',
      'ui-cua',
      'cua-runtime',
      'remote-connection',
      'credentials',
      'hmr',
    ]) {
      assert.ok(disabledIds.includes(id), `Expected ${id} to be disabled`);
    }
    for (const id of ['deepseek-account', 'deepseek-auth', 'llm-deepseek-account']) {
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

test('protocol-proxy routes shell, workspace-assets, and clamps window bounds cleanly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-proto-'));
  try {
    const wsDir = join(root, 'ws-demo');
    await mkdir(join(wsDir, '.phytory', 'artifacts', 'micro-app-1'), { recursive: true });
    await writeFile(join(wsDir, '.phytory', 'artifacts', 'micro-app-1', 'index.html'), '<h1>micro-app</h1>');
    await writeFile(join(root, 'loading.html'), '<html><body>loading</body></html>');
    const handler = createDesktopProtocolHandler({
      shellDir: root,
      getHostSession: () => null,
      resolveWorkspaceRootById: async (wsId) => (wsId === 'ws-demo' ? wsDir : null),
    });
    const shellRes = await handler(new Request('phytory-app://shell/loading.html'));
    assert.equal(shellRes.status, 200);
    const outsideSecret = join(root, 'outside.txt');
    await writeFile(outsideSecret, 'secret');
    await symlink(outsideSecret, join(root, 'escape.txt'));
    const escapeRes = await handler(new Request('phytory-app://shell/escape.txt'));
    assert.equal(escapeRes.status, 403);
    const artifactRes = await handler(
      new Request('phytory-app://app/workspace-assets/ws-demo/.phytory/artifacts/micro-app-1/index.html'),
    );
    assert.equal(artifactRes.status, 200);
    assert.equal(await artifactRes.text(), '<h1>micro-app</h1>');

    const noLookupHandler = createDesktopProtocolHandler({
      shellDir: root,
      getHostSession: () => null,
    });
    const missingResolverRes = await noLookupHandler(
      new Request('phytory-app://app/workspace-assets/ws-demo/.phytory/artifacts/micro-app-1/index.html'),
    );
    assert.equal(missingResolverRes.status, 403);
    assert.equal(missingResolverRes.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(missingResolverRes.headers.get('cache-control'), 'no-store');
    assert.equal(missingResolverRes.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(await missingResolverRes.json(), { error: 'workspace_resolver_unavailable' });

    const missingWsRes = await handler(
      new Request('phytory-app://app/workspace-assets/ws-unknown/.phytory/artifacts/micro-app-1/index.html'),
    );
    assert.equal(missingWsRes.status, 404);
    assert.deepEqual(await missingWsRes.json(), { error: 'workspace_not_found' });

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
    if (url.pathname === '/auth-ok-v030') {
      return new Response(null, {
        status: 303,
        headers: { 'set-cookie': 'dsh-auth-abc123_XYZ-=v030-secret-cookie; HttpOnly; Path=/; SameSite=Lax' },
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

  // 1. authenticateHostSession extracts legacy and 0.3.0 cookie pairs and rejects non-303
  const cookie = await authenticateHostSession(`${baseUrl}/auth-ok`, { fetchFn });
  assert.equal(cookie, 'dsh_session=secret-cookie');
  const v030Cookie = await authenticateHostSession(`${baseUrl}/auth-ok-v030`, { fetchFn });
  assert.equal(v030Cookie, 'dsh-auth-abc123_XYZ-=v030-secret-cookie');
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

test('Confined Workspace Asset Route serves artifact bundles, extended MIME types, and workspace media/scenes for Origin: null while failing closed without loopback fallthrough', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-confined-proto-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const glbBytes = Buffer.from([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]);
  const wasmBytes = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const webpBytes = Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary');

  // Registered workspace directory with generative artifact bundle, media, confined scene JSON, forbidden files, and ledgers
  const wsDir = join(root, 'ws-case-01');
  const artifactDir = join(wsDir, '.phytory', 'artifacts', 'viewer-app');
  await mkdir(join(artifactDir, 'models'), { recursive: true });
  await mkdir(join(artifactDir, 'runtime'), { recursive: true });
  await mkdir(join(artifactDir, 'media'), { recursive: true });
  await writeFile(join(artifactDir, 'index.html'), '<!doctype html><html><body>viewer</body></html>\n', 'utf8');
  await writeFile(join(artifactDir, 'models', 'sample.glb'), glbBytes);
  await writeFile(join(artifactDir, 'models', 'sample.gltf'), '{"asset":{"version":"2.0"}}', 'utf8');
  await writeFile(join(artifactDir, 'models', 'buffer.bin'), Buffer.from([1, 2, 3, 4]));
  await writeFile(join(artifactDir, 'runtime', 'decoder.wasm'), wasmBytes);
  await writeFile(join(artifactDir, 'media', 'preview.jpg'), jpgBytes);
  await writeFile(join(artifactDir, 'media', 'preview.jpeg'), jpgBytes);
  await writeFile(join(artifactDir, 'media', 'thumb.webp'), webpBytes);

  await mkdir(join(wsDir, 'media'), { recursive: true });
  await mkdir(join(wsDir, '.phytory', 'scenes'), { recursive: true });
  await mkdir(join(wsDir, '.phytory', 'human-records'), { recursive: true });
  await mkdir(join(wsDir, '.phytory', 'human-decisions'), { recursive: true });
  await mkdir(join(wsDir, 'node_modules', 'pkg'), { recursive: true });
  await writeFile(join(wsDir, 'media', 'slice.webp'), webpBytes);
  await writeFile(join(wsDir, 'media', 'volume.glb'), glbBytes);
  await writeFile(join(wsDir, '.phytory', 'scenes', 'view-1.json'), '{"camera":[0,1,2]}\n', 'utf8');
  await writeFile(join(wsDir, '.phytory', 'human-records', 'rec.json'), '{"secret":true}\n', 'utf8');
  await writeFile(join(wsDir, '.phytory', 'human-decisions', 'dec.json'), '{"secret":true}\n', 'utf8');
  await writeFile(join(wsDir, 'config.json'), '{"token":"never"}\n', 'utf8');
  await writeFile(join(wsDir, '.env'), 'API_KEY=secret\n', 'utf8');
  await writeFile(join(wsDir, 'page.html'), '<h1>nope</h1>', 'utf8');
  await writeFile(join(wsDir, 'node_modules', 'pkg', 'icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  // Plant symlink escapes in artifact dir and workspace media
  const outsideSecret = join(root, 'outside.glb');
  await writeFile(outsideSecret, glbBytes);
  await symlink(outsideSecret, join(artifactDir, 'models', 'symlink.glb'));
  await symlink(outsideSecret, join(wsDir, 'media', 'symlink.glb'));

  let upstreamForwarded = 0;
  const handler = createDesktopProtocolHandler({
    shellDir: root,
    getHostSession: () => ({ baseUrl: 'http://127.0.0.1:41999', cookie: 'dsh_session=tok' }),
    isSafeMode: () => false,
    resolveWorkspaceRootById: async (wsId) => (wsId === 'ws-case-01' ? wsDir : null),
    fetchFn: async () => {
      upstreamForwarded += 1;
      return new Response('should-not-reach-upstream', { status: 200 });
    },
  });

  // 1. Artifact bundle extended MIME types with Origin: null (opaque sandboxed iframe)
  const expectedArtifactAssets = [
    ['index.html', 'text/html; charset=utf-8'],
    ['models/sample.glb', 'model/gltf-binary'],
    ['models/sample.gltf', 'model/gltf+json'],
    ['models/buffer.bin', 'application/octet-stream'],
    ['runtime/decoder.wasm', 'application/wasm'],
    ['media/preview.jpg', 'image/jpeg'],
    ['media/preview.jpeg', 'image/jpeg'],
    ['media/thumb.webp', 'image/webp'],
  ];
  for (const [relPath, expectedMime] of expectedArtifactAssets) {
    const res = await handler(new Request(`phytory-app://app/workspace-assets/ws-case-01/.phytory/artifacts/viewer-app/${relPath}`, {
      headers: { origin: 'null' },
    }));
    assert.equal(res.status, 200, `Expected 200 for ${relPath}`);
    assert.equal(res.headers.get('content-type'), expectedMime);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('content-security-policy'), CONFINED_ARTIFACT_OFFLINE_CSP);
  }

  // Built-in offline runtime bridge route works over phytory-app://app/workspace-assets/__runtime__/...
  const runtimeBridgeRes = await handler(new Request('phytory-app://app/workspace-assets/__runtime__/phytory-artifact-bridge.js', {
    headers: { origin: 'null' },
  }));
  assert.equal(runtimeBridgeRes.status, 200);
  assert.equal(runtimeBridgeRes.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.match(await runtimeBridgeRes.text(), /PhytoryArtifactBridge/);

  // HEAD returns 200 with empty body and content-length
  const headRes = await handler(new Request('phytory-app://app/workspace-assets/ws-case-01/.phytory/artifacts/viewer-app/models/sample.glb', {
    method: 'HEAD',
    headers: { origin: 'null' },
  }));
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('content-length'), String(glbBytes.length));
  assert.equal((await headRes.arrayBuffer()).byteLength, 0);

  // 2. Workspace whitelisted media & confined `.phytory/scenes/*.json` with sandbox CSP
  const wsMediaRes = await handler(new Request('phytory-app://app/workspace-assets/ws-case-01/media/slice.webp', {
    headers: { origin: 'null' },
  }));
  assert.equal(wsMediaRes.status, 200);
  assert.equal(wsMediaRes.headers.get('content-type'), 'image/webp');
  assert.equal(wsMediaRes.headers.get('access-control-allow-origin'), '*');
  assert.equal(wsMediaRes.headers.get('content-security-policy'), "default-src 'none'; sandbox");

  const wsSceneRes = await handler(new Request('phytory-app://app/workspace-assets/ws-case-01/.phytory/scenes/view-1.json', {
    headers: { origin: 'null' },
  }));
  assert.equal(wsSceneRes.status, 200);
  assert.equal(wsSceneRes.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(wsSceneRes.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.deepEqual(await wsSceneRes.json(), { camera: [0, 1, 2] });

  // 3. Non-GET/HEAD -> 405 with uniform JSON error envelope
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const res = await handler(new Request('phytory-app://app/workspace-assets/ws-case-01/.phytory/artifacts/viewer-app/index.html', { method }));
    assert.equal(res.status, 405, `Expected 405 for ${method}`);
    assert.equal(res.headers.get('allow'), 'GET, HEAD');
    assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(await res.json(), { error: 'method_not_allowed' });
  }

  // 4. Third-party remote Origin -> 403 (JSON body on GET, empty body on HEAD)
  const evilOriginRes = await handler(new Request('phytory-app://app/workspace-assets/ws-case-01/.phytory/artifacts/viewer-app/models/sample.glb', {
    headers: { origin: 'https://evil.example' },
  }));
  assert.equal(evilOriginRes.status, 403);
  assert.equal(evilOriginRes.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(evilOriginRes.headers.get('cache-control'), 'no-store');
  assert.equal(evilOriginRes.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(await evilOriginRes.json(), { error: 'untrusted_origin' });

  const evilOriginHeadRes = await handler(new Request('phytory-app://app/workspace-assets/ws-case-01/.phytory/artifacts/viewer-app/models/sample.glb', {
    method: 'HEAD',
    headers: { origin: 'https://evil.example' },
  }));
  assert.equal(evilOriginHeadRes.status, 403);
  assert.equal(evilOriginHeadRes.headers.get('cache-control'), 'no-store');
  assert.equal(evilOriginHeadRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await evilOriginHeadRes.arrayBuffer()).byteLength, 0);

  // 5. Disallowed types, ledgers, symlinks, traversal, unknown workspace -> fail closed
  const forbiddenOrMissingPaths = [
    ['/workspace-assets/ws-case-01/.phytory/artifacts/viewer-app/models/symlink.glb', 403],
    ['/workspace-assets/ws-case-01/media/symlink.glb', 403],
    ['/workspace-assets/ws-case-01/config.json', 403],
    ['/workspace-assets/ws-case-01/.env', 403],
    ['/workspace-assets/ws-case-01/page.html', 403],
    ['/workspace-assets/ws-case-01/node_modules/pkg/icon.png', 403],
    ['/workspace-assets/ws-case-01/.phytory/human-records/rec.json', 403],
    ['/workspace-assets/ws-case-01/.phytory/human-decisions/dec.json', 403],
    ['/workspace-assets/ws-case-01/sub%2f..%2fconfig.json', 403],
    ['/workspace-assets/ws-case-01/sub%5cindex.html', 403],
    ['/workspace-assets/ws-unknown/media/slice.webp', 404],
  ];
  for (const [pathname, expectedStatus] of forbiddenOrMissingPaths) {
    const res = await handler(new Request(`phytory-app://app${pathname}`, {
      headers: { origin: 'null' },
    }));
    assert.equal(res.status, expectedStatus, `Expected ${expectedStatus} for ${pathname}, got ${res.status}`);
  }

  // Raw unnormalized `%2e%2e`, `..`, and `\` traversal probes (bypassing WHATWG Request normalization) -> 403
  for (const rawBadPath of [
    '/workspace-assets/ws-case-01/%2e%2e/outside.glb',
    '/workspace-assets/ws-case-01/media/%2e%2e/config.json',
    '/workspace-assets/ws-case-01/media\\slice.webp',
  ]) {
    const res = await handler({
      url: `phytory-app://app${rawBadPath}`,
      method: 'GET',
      headers: new Headers({ origin: 'null' }),
    });
    assert.equal(res.status, 403, `Expected 403 for raw ${rawBadPath}, got ${res.status}`);
  }
  // WHATWG-normalized `new Request(.../%2e%2e/...)` still fails closed without loopback fallthrough
  const normalizedEscapeRes = await handler(new Request('phytory-app://app/workspace-assets/ws-case-01/%2e%2e/outside.glb', {
    headers: { origin: 'null' },
  }));
  assert.ok([400, 403, 404].includes(normalizedEscapeRes.status));

  // Zero requests under /workspace-assets/* may ever fall through to loopback host
  assert.equal(upstreamForwarded, 0);
});
