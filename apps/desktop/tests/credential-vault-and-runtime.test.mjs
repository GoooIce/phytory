import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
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
import { locateDshNodeModules } from '../src/host-supervisor.mjs';
import {
  buildManagedPythonEnv,
  isSecretEnvVariable,
  resolveManagedPythonRuntime,
  spawnManagedPython,
} from '../src/python-runtime.mjs';
import { generateDesktopRuntimeConfig } from '../src/runtime-overlay.mjs';
import { createDomainPackController } from '../src/domain-packs/controller.mjs';
import { clampWindowBounds } from '../src/window-state.mjs';
import { buildDomainPackArchive, loadPreloadBridge, makeAesCryptoAdapter, makeTestPackDirs } from './test-helpers.mjs';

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
    const panelDir = join(root, 'smoke-panel');
    await mkdir(panelDir, { recursive: true });
    await writeFile(join(panelDir, 'index.html'), '<h1>panel</h1>');
    await writeFile(join(root, 'loading.html'), '<html><body>loading</body></html>');
    const handler = createDesktopProtocolHandler({
      shellDir: root,
      getHostSession: () => null,
      confinedAssetLookup: {
        lookupPack: (packId) => (packId === 'smoke-fixture-pack' ? { panelRootDir: panelDir } : null),
      },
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

    // Legacy resolveDomainPackAsset panel-only fallback is deleted: omitted lookup fails closed with 404 JSON
    const noLookupHandler = createDesktopProtocolHandler({
      shellDir: root,
      getHostSession: () => null,
      resolveDomainPackAsset: async () => ({ body: Buffer.from('legacy'), mimeType: 'text/html' }),
    });
    const missingRes = await noLookupHandler(new Request('phytory-app://app/domain-packs/smoke-fixture-pack/index.html'));
    assert.equal(missingRes.status, 404);
    assert.equal(missingRes.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(missingRes.headers.get('cache-control'), 'no-store');
    assert.equal(missingRes.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(await missingRes.json(), { error: 'pack_not_found' });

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

test('Confined Asset Route serves extended MIME, validated dataset slots, and workspace media/scenes for Origin: null while failing closed without loopback fallthrough', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-confined-proto-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = makeTestPackDirs(root);

  const manifest = {
    packId: 'viewer-pack',
    name: 'Viewer Pack',
    version: '1.0.0',
    compatibleHostContract: '^2.0.0',
    isolatedPanels: [{ id: 'viewer-panel', entry: 'panel/index.html' }],
    dataRequirements: [
      { id: 'mesh-atlas', required: true, requiredFiles: ['catalog.json'] },
      { id: 'optional-ext', required: false, requiredFiles: ['must-exist.txt'] },
    ],
  };

  const glbBytes = Buffer.from([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]);
  const wasmBytes = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const webpBytes = Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary');
  const archivePath = join(root, 'viewer-1.0.0.phytorypack');
  await writeFile(
    archivePath,
    buildDomainPackArchive(manifest, {
      includeDefaultPlugin: false,
      includeDefaultPanel: true,
      extraFiles: {
        'panel/models/sample.glb': glbBytes,
        'panel/models/sample.gltf': '{"asset":{"version":"2.0"}}',
        'panel/models/buffer.bin': Buffer.from([1, 2, 3, 4]),
        'panel/runtime/decoder.wasm': wasmBytes,
        'panel/media/preview.jpg': jpgBytes,
        'panel/media/preview.jpeg': jpgBytes,
        'panel/media/thumb.webp': webpBytes,
      },
    }),
  );

  // Valid required dataset slot
  const validDatasetDir = join(root, 'dataset-atlas');
  await mkdir(join(validDatasetDir, 'meshes'), { recursive: true });
  await writeFile(join(validDatasetDir, 'catalog.json'), '{"count":1}\n', 'utf8');
  await writeFile(join(validDatasetDir, 'meshes', 'part.glb'), glbBytes);
  await writeFile(join(validDatasetDir, 'evil.html'), '<script>alert(1)</script>', 'utf8');

  // Failed optional dataset slot (missing required file `must-exist.txt`)
  const badOptionalDir = join(root, 'dataset-optional-bad');
  await mkdir(badOptionalDir, { recursive: true });
  await writeFile(join(badOptionalDir, 'unverified.glb'), glbBytes);

  // Registered workspace directory with media, confined scene JSON, forbidden files, and ledgers
  const wsDir = join(root, 'ws-case-01');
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

  // Plant symlink escapes in dataset and workspace
  const outsideSecret = join(root, 'outside.glb');
  await writeFile(outsideSecret, glbBytes);
  await symlink(outsideSecret, join(validDatasetDir, 'meshes', 'symlink.glb'));
  await symlink(outsideSecret, join(wsDir, 'media', 'symlink.glb'));

  const ctrl = createDomainPackController({ dirs });
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  assert.equal((await ctrl.importArchive({ archivePath, confirmed: true })).ok, true);
  assert.equal((await ctrl.bindDataset({ packId: 'viewer-pack', requirementId: 'mesh-atlas', directoryPath: validDatasetDir })).ok, true);
  // Write failed optional binding directly into bindings.json as if dataset broke before boot
  const bindingsPath = join(dirs.packagesDir, 'bindings.json');
  const bindingsState = JSON.parse(await readFile(bindingsPath, 'utf8'));
  bindingsState.bindings['viewer-pack']['optional-ext'] = { directoryPath: badOptionalDir };
  await writeFile(bindingsPath, JSON.stringify(bindingsState, null, 2), 'utf8');
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });

  let upstreamForwarded = 0;
  const handler = createDesktopProtocolHandler({
    shellDir: root,
    getHostSession: () => ({ baseUrl: 'http://127.0.0.1:41999', cookie: 'dsh_session=tok' }),
    confinedAssetLookup: ctrl.confinedAssetLookup,
    resolveWorkspaceRootById: async (wsId) => (wsId === 'ws-case-01' ? wsDir : null),
    fetchFn: async () => {
      upstreamForwarded += 1;
      return new Response('should-not-reach-upstream', { status: 200 });
    },
  });

  // 1. Panel extended MIME types with Origin: null (opaque sandboxed iframe)
  const expectedPanelAssets = [
    ['models/sample.glb', 'model/gltf-binary'],
    ['models/sample.gltf', 'model/gltf+json'],
    ['models/buffer.bin', 'application/octet-stream'],
    ['runtime/decoder.wasm', 'application/wasm'],
    ['media/preview.jpg', 'image/jpeg'],
    ['media/preview.jpeg', 'image/jpeg'],
    ['media/thumb.webp', 'image/webp'],
  ];
  for (const [relPath, expectedMime] of expectedPanelAssets) {
    const res = await handler(new Request(`phytory-app://app/domain-packs/viewer-pack/${relPath}`, {
      headers: { origin: 'null' },
    }));
    assert.equal(res.status, 200, `Expected 200 for ${relPath}`);
    assert.equal(res.headers.get('content-type'), expectedMime);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('content-security-policy'), null);
  }

  // HEAD returns 200 with empty body and content-length
  const headRes = await handler(new Request('phytory-app://app/domain-packs/viewer-pack/models/sample.glb', {
    method: 'HEAD',
    headers: { origin: 'null' },
  }));
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('content-length'), String(glbBytes.length));
  assert.equal((await headRes.arrayBuffer()).byteLength, 0);

  // 2. Validated dataset slot asset with sandbox CSP
  const dsRes = await handler(new Request('phytory-app://app/domain-packs/viewer-pack/datasets/mesh-atlas/meshes/part.glb', {
    headers: { origin: 'null' },
  }));
  assert.equal(dsRes.status, 200);
  assert.equal(dsRes.headers.get('content-type'), 'model/gltf-binary');
  assert.equal(dsRes.headers.get('access-control-allow-origin'), '*');
  assert.equal(dsRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(dsRes.headers.get('cache-control'), 'no-store');
  assert.equal(dsRes.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.deepEqual(Buffer.from(await dsRes.arrayBuffer()), glbBytes);

  // 3. Workspace whitelisted media & confined `.phytory/scenes/*.json` with sandbox CSP
  const wsMediaRes = await handler(new Request('phytory-app://app/domain-packs/viewer-pack/workspace/ws-case-01/media/slice.webp', {
    headers: { origin: 'null' },
  }));
  assert.equal(wsMediaRes.status, 200);
  assert.equal(wsMediaRes.headers.get('content-type'), 'image/webp');
  assert.equal(wsMediaRes.headers.get('access-control-allow-origin'), '*');
  assert.equal(wsMediaRes.headers.get('content-security-policy'), "default-src 'none'; sandbox");

  const wsSceneRes = await handler(new Request('phytory-app://app/domain-packs/viewer-pack/workspace/ws-case-01/.phytory/scenes/view-1.json', {
    headers: { origin: 'null' },
  }));
  assert.equal(wsSceneRes.status, 200);
  assert.equal(wsSceneRes.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(wsSceneRes.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.deepEqual(await wsSceneRes.json(), { camera: [0, 1, 2] });

  // 4. Non-GET/HEAD -> 405 with uniform JSON error envelope
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const res = await handler(new Request('phytory-app://app/domain-packs/viewer-pack/index.html', { method }));
    assert.equal(res.status, 405, `Expected 405 for ${method}`);
    assert.equal(res.headers.get('allow'), 'GET, HEAD');
    assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(await res.json(), { error: 'method_not_allowed' });
  }

  // 5. Third-party remote Origin -> 403 (JSON body on GET, empty body on HEAD)
  const evilOriginRes = await handler(new Request('phytory-app://app/domain-packs/viewer-pack/models/sample.glb', {
    headers: { origin: 'https://evil.example' },
  }));
  assert.equal(evilOriginRes.status, 403);
  assert.equal(evilOriginRes.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(evilOriginRes.headers.get('cache-control'), 'no-store');
  assert.equal(evilOriginRes.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(await evilOriginRes.json(), { error: 'untrusted_origin' });

  const evilOriginHeadRes = await handler(new Request('phytory-app://app/domain-packs/viewer-pack/models/sample.glb', {
    method: 'HEAD',
    headers: { origin: 'https://evil.example' },
  }));
  assert.equal(evilOriginHeadRes.status, 403);
  assert.equal(evilOriginHeadRes.headers.get('cache-control'), 'no-store');
  assert.equal(evilOriginHeadRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await evilOriginHeadRes.arrayBuffer()).byteLength, 0);

  // 6. Undeclared slot, failed optional slot, disallowed types, ledgers, symlinks, traversal -> fail closed
  const forbiddenOrMissingPaths = [
    ['/domain-packs/viewer-pack/datasets/undeclared-slot/catalog.json', 403],
    ['/domain-packs/viewer-pack/datasets/optional-ext/unverified.glb', 403],
    ['/domain-packs/viewer-pack/datasets/mesh-atlas/evil.html', 403],
    ['/domain-packs/viewer-pack/datasets/mesh-atlas/meshes/symlink.glb', 403],
    ['/domain-packs/viewer-pack/workspace/ws-case-01/media/symlink.glb', 403],
    ['/domain-packs/viewer-pack/workspace/ws-case-01/config.json', 403],
    ['/domain-packs/viewer-pack/workspace/ws-case-01/.env', 403],
    ['/domain-packs/viewer-pack/workspace/ws-case-01/page.html', 403],
    ['/domain-packs/viewer-pack/workspace/ws-case-01/node_modules/pkg/icon.png', 403],
    ['/domain-packs/viewer-pack/workspace/ws-case-01/.phytory/human-records/rec.json', 403],
    ['/domain-packs/viewer-pack/workspace/ws-case-01/.phytory/human-decisions/dec.json', 403],
    ['/domain-packs/viewer-pack/sub%2f..%2fmanifest.json', 403],
    ['/domain-packs/viewer-pack/sub%5cindex.html', 403],
    ['/domain-packs/viewer-pack/workspace/ws-unknown/media/slice.webp', 404],
    ['/domain-packs/unknown-pack/index.html', 404],
  ];
  for (const [pathname, expectedStatus] of forbiddenOrMissingPaths) {
    const res = await handler(new Request(`phytory-app://app${pathname}`, {
      headers: { origin: 'null' },
    }));
    assert.equal(res.status, expectedStatus, `Expected ${expectedStatus} for ${pathname}, got ${res.status}`);
  }

  // Raw unnormalized `%2e%2e`, `..`, and `\` traversal probes (bypassing WHATWG Request normalization) -> 403
  for (const rawBadPath of [
    '/domain-packs/viewer-pack/%2e%2e/manifest.json',
    '/domain-packs/viewer-pack/sub/%2e%2e/index.html',
    '/domain-packs/viewer-pack/sub\\index.html',
  ]) {
    const res = await handler({
      url: `phytory-app://app${rawBadPath}`,
      method: 'GET',
      headers: new Headers({ origin: 'null' }),
    });
    assert.equal(res.status, 403, `Expected 403 for raw ${rawBadPath}, got ${res.status}`);
  }
  // WHATWG-normalized `new Request(.../%2e%2e/...)` still fails closed without loopback fallthrough
  const normalizedEscapeRes = await handler(new Request('phytory-app://app/domain-packs/viewer-pack/%2e%2e/manifest.json', {
    headers: { origin: 'null' },
  }));
  assert.ok(normalizedEscapeRes.status === 400 || normalizedEscapeRes.status === 403);

  // Zero requests under /domain-packs/* may ever fall through to loopback host
  assert.equal(upstreamForwarded, 0);
});
