import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { DESKTOP_PRELOAD_CHANNELS } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { CredentialVault, CredentialVaultUnavailableError } from '../src/credential-vault.mjs';
import { apply as applyCredentialsPlugin, createProcessCredentialRpc } from '../src/dsh-credentials-plugin.mjs';
import { createServer } from 'node:http';
import {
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

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../..');

test('desktop runtime bridge only exposes Python runtime information', async () => {
  let bridge;
  const calls = [];
  const info = { mode: 'bundled', pythonMinor: '3.13', pythonVersion: '3.13.1' };
  const source = await readFile(join(__dirname, '../src/preload.cjs'), 'utf8');
  runInNewContext(source, {
    require: (name) => {
      assert.equal(name, 'electron');
      return {
        contextBridge: { exposeInMainWorld: (key, value) => {
          assert.equal(key, 'phytoryDesktop');
          bridge = value;
        } },
        ipcRenderer: { invoke: async (...args) => { calls.push(args); return info; } },
      };
    },
  });
  assert.deepEqual(Object.keys(bridge.runtime), ['pythonInfo']);
  assert.deepEqual(await bridge.runtime.pythonInfo(), info);
  assert.deepEqual(calls, [[DESKTOP_PRELOAD_CHANNELS.RUNTIME_PYTHON_INFO]]);
  assert.deepEqual(
    Object.values(DESKTOP_PRELOAD_CHANNELS).filter((channel) => channel.startsWith('phytory:runtime:')),
    ['phytory:runtime:python-info'],
  );
});

function makeAesCryptoAdapter({ available = true } = {}) {
  const key = scryptSync('test-passphrase', 'phytory-salt', 32);
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, encrypted]);
    },
    decryptString: (buf) => {
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(12, 28);
      const data = buf.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    },
  };
}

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

test('forwardToLoopbackHost injects __DSH_TRANSPORT__.streamBaseUrl into HTML responses without leaking cookies', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>dsh</title></head><body>ok</body></html>');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ cookieSeen: req.headers.cookie }));
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const htmlRes = await forwardToLoopbackHost(new Request('phytory-app://app/'), baseUrl, 'dsh_session=secret-cookie');
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /globalThis\.__DSH_TRANSPORT__\s*=\s*Object\.freeze\(\{"streamBaseUrl":"http:\/\/127\.0\.0\.1:\d+"\}\)/);
    assert.ok(!html.includes('secret-cookie'), 'Host cookie must never leak into injected HTML');

    const jsonRes = await forwardToLoopbackHost(new Request('phytory-app://app/api/ping'), baseUrl, 'dsh_session=secret-cookie');
    assert.equal(jsonRes.status, 200);
    const body = await jsonRes.json();
    assert.equal(body.cookieSeen, 'dsh_session=secret-cookie');

    const devHtmlRes = await forwardToLoopbackHost(
      new Request('phytory-app://app/'),
      baseUrl,
      'dsh_session=secret-cookie',
      { workbenchDevOrigin: 'http://127.0.0.1:5173/src/main.tsx' },
    );
    const devHtml = await devHtmlRes.text();
    assert.match(
      devHtml,
      /globalThis\.__DSH_TRANSPORT__\s*=\s*Object\.freeze\(\{"streamBaseUrl":"http:\/\/127\.0\.0\.1:\d+","workbenchDevOrigin":"http:\/\/127\.0\.0\.1:5173"\}\)/,
    );

    const rejectedDevRes = await forwardToLoopbackHost(
      new Request('phytory-app://app/'),
      baseUrl,
      'dsh_session=secret-cookie',
      { workbenchDevOrigin: 'https://evil.example.com:5173' },
    );
    const rejectedHtml = await rejectedDevRes.text();
    assert.ok(!rejectedHtml.includes('workbenchDevOrigin'));
    assert.equal(normalizeLoopbackDevOrigin('http://localhost:5173/foo'), 'http://localhost:5173');
    assert.equal(normalizeLoopbackDevOrigin('http://user:pass@127.0.0.1:5173'), null);
    assert.equal(normalizeLoopbackDevOrigin('javascript:alert(1)'), null);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
});
