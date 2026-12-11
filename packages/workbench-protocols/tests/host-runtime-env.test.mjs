import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DEFAULT_DSH_PACKAGE_FALLBACK,
  ESSENTIAL_SUBPROCESS_ENV_KEYS,
  PYTHON_BUNDLED_FLAGS,
  PYTHON_DEV_FLAGS,
  PYTHON_READONLY_WORKER_FLAGS,
  PYTHON_SUBPROCESS_ENV_DEFAULTS,
  SECRET_ENV_EXACT_KEYS,
  buildManagedPythonEnv,
  buildSanitizedPythonEnv,
  isSecretEnvKey,
  locateDshNodeModules,
  locateDshPackageJson,
  locateElectronBinary,
  resolveDshCliCommand,
  resolveMainWorktreeRoot,
  resolveManagedPythonBin,
  resolveManagedPythonRuntime,
  resolveNodeBinary,
  scrubSubprocessEnv,
} from '../src/host-runtime-env.mjs';

function makeFsMock(files = {}, dirs = []) {
  const fileMap = new Map(Object.entries(files));
  const dirSet = new Set(dirs);
  return {
    existsSyncFn: (p) => fileMap.has(p) || dirSet.has(p),
    readFileSyncFn: (p, encoding) => {
      if (!fileMap.has(p)) {
        const err = new Error(`ENOENT: ${p}`);
        err.code = 'ENOENT';
        throw err;
      }
      const raw = fileMap.get(p);
      if (encoding) return Buffer.isBuffer(raw) ? raw.toString(encoding) : String(raw);
      return Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8');
    },
  };
}

test('isSecretEnvKey covers all authoritative model keys, pattern suffixes, case-insensitivity, and rejects malformed inputs', () => {
  for (const key of SECRET_ENV_EXACT_KEYS) {
    assert.equal(isSecretEnvKey(key), true, `expected ${key} to be classified as secret`);
    assert.equal(isSecretEnvKey(key.toLowerCase()), true, `expected lowercase ${key} to be classified as secret`);
  }
  for (const key of [
    'MAGPIE_GATEWAY_KEY',
    'GEMINI_API_KEY',
    'GOOGLE_API_KEY',
    'CUSTOM_API_KEY',
    'AWS_SECRET',
    'AWS_SECRET_KEY',
    'GITHUB_ACCESS_TOKEN',
    'SERVICE_AUTH_TOKEN',
    'NPM_TOKEN',
    'SSH_PRIVATE_KEY',
    'custom_private_key',
  ]) {
    assert.equal(isSecretEnvKey(key), true, `expected ${key} to match secret policy`);
  }

  for (const safe of [
    'PATH',
    'HOME',
    'HTTPS_PROXY',
    'PHYTORY_DATASET_BINDINGS',
    'PHYTORY_DATASET_READONLY',
    'PHYTORY_DATA_DIR',
    'ELECTRON_RUN_AS_NODE',
    'KEEP_ME',
    '',
    null,
    undefined,
    123,
    'DEEPSEEK_API_KEY\0',
  ]) {
    assert.equal(isSecretEnvKey(safe), false, `expected ${JSON.stringify(safe)} not to be classified as secret`);
  }
});

test('scrubSubprocessEnv strips all secrets, supports DSH_* stripping, allowlistedKeys, and ADR-0019 explicitCredentials', () => {
  const ambient = {
    PATH: '/usr/bin',
    KEEP_ME: 'yes',
    HTTPS_PROXY: 'http://127.0.0.1:8899',
    DSH_INTERNAL_FLAG: 'drop-when-requested',
    DEEPSEEK_API_KEY: 'sk-ds',
    OPENAI_API_KEY: 'sk-oa',
    ANTHROPIC_API_KEY: 'sk-an',
    MAGPIE_API_KEY: 'sk-mp',
    MAGPIE_GATEWAY_KEY: 'sk-mg',
    GEMINI_API_KEY: 'sk-gem',
    GOOGLE_API_KEY: 'sk-goog',
    CUSTOM_TOKEN: 'tok',
    SIGNING_PRIVATE_KEY: 'pem',
    ALLOWLISTED_TOKEN: 'kept-by-allowlist',
  };

  const scrubbed = scrubSubprocessEnv({
    baseEnv: ambient,
    stripDshEnv: true,
    allowlistedKeys: ['ALLOWLISTED_TOKEN'],
    extraEnv: {
      PHYTORY_PACK_ID: 'demo-pack',
      KEEP_ME: undefined,
      LEAKED_EXTRA_API_KEY: 'must-be-dropped',
    },
    explicitCredentials: {
      NCBI_API_KEY: 'explicit-write-only-cred',
      EMPTY_CRED: '',
      INVALID_CRED: 'bad\0value',
    },
  });

  assert.equal(scrubbed.PATH, '/usr/bin');
  assert.equal(scrubbed.HTTPS_PROXY, 'http://127.0.0.1:8899');
  assert.equal(scrubbed.PHYTORY_PACK_ID, 'demo-pack');
  assert.equal(scrubbed.KEEP_ME, undefined);
  assert.equal(scrubbed.DSH_INTERNAL_FLAG, undefined);
  assert.equal(scrubbed.ALLOWLISTED_TOKEN, 'kept-by-allowlist');
  assert.equal(scrubbed.NCBI_API_KEY, 'explicit-write-only-cred');
  assert.equal(scrubbed.EMPTY_CRED, undefined);
  assert.equal(scrubbed.INVALID_CRED, undefined);
  for (const key of [
    ...SECRET_ENV_EXACT_KEYS,
    'CUSTOM_TOKEN',
    'SIGNING_PRIVATE_KEY',
    'LEAKED_EXTRA_API_KEY',
  ]) {
    assert.equal(scrubbed[key], undefined, `expected ${key} to be scrubbed`);
  }
});

test('buildManagedPythonEnv & buildSanitizedPythonEnv centralize BLAS/bytecode caps, close MAGPIE_GATEWAY_KEY leak, and preserve cross-platform OS/TLS/proxy vars', () => {
  const baseEnv = {
    PATH: '/usr/local/bin:/usr/bin',
    HOME: '/home/example',
    USERPROFILE: 'C:\\Users\\example',
    SYSTEMROOT: 'C:\\Windows',
    WINDIR: 'C:\\Windows',
    TMPDIR: '/tmp/custom',
    TEMP: 'C:\\Temp',
    TMP: 'C:\\Temp',
    SSL_CERT_FILE: '/etc/ssl/cert.pem',
    SSL_CERT_DIR: '/etc/ssl/certs',
    HTTPS_PROXY: 'http://127.0.0.1:8080',
    HTTP_PROXY: 'http://127.0.0.1:8080',
    NO_PROXY: '127.0.0.1,localhost',
    RANDOM_UNRELATED_VAR: 'dropped-in-minimal',
    OMP_NUM_THREADS: '32',
    PYTHONDONTWRITEBYTECODE: '0',
    MAGPIE_GATEWAY_KEY: 'sk-gateway-leak',
    GEMINI_API_KEY: 'sk-gemini-leak',
    SSH_PRIVATE_KEY: 'sk-priv-leak',
  };

  // Full managed Python env keeps non-secret custom vars, strips all secrets, clamps BLAS/bytecode
  const managed = buildManagedPythonEnv({
    baseEnv,
    extraEnv: {
      PHYTORY_DATASET_READONLY: '1',
      MAGPIE_GATEWAY_KEY: 'override-must-also-scrub',
    },
  });
  assert.equal(managed.RANDOM_UNRELATED_VAR, 'dropped-in-minimal');
  assert.equal(managed.PHYTORY_DATASET_READONLY, '1');
  assert.equal(managed.MAGPIE_GATEWAY_KEY, undefined);
  assert.equal(managed.GEMINI_API_KEY, undefined);
  assert.equal(managed.SSH_PRIVATE_KEY, undefined);
  for (const [k, v] of Object.entries(PYTHON_SUBPROCESS_ENV_DEFAULTS)) {
    assert.equal(managed[k], v);
  }

  // Minimal sanitized Python env drops unrelated vars & secrets while preserving OS/TLS/proxy vars
  const minimal = buildSanitizedPythonEnv(
    {
      PHYTORY_BRAKE1_READONLY: '1',
      MAGPIE_GATEWAY_KEY: 'must-never-leak-via-override',
      GOOGLE_API_KEY: 'must-never-leak',
    },
    { baseEnv },
  );
  assert.equal(minimal.RANDOM_UNRELATED_VAR, undefined);
  assert.equal(minimal.MAGPIE_GATEWAY_KEY, undefined);
  assert.equal(minimal.GOOGLE_API_KEY, undefined);
  assert.equal(minimal.GEMINI_API_KEY, undefined);
  assert.equal(minimal.SSH_PRIVATE_KEY, undefined);
  assert.equal(minimal.PHYTORY_BRAKE1_READONLY, '1');
  assert.equal(minimal.USERPROFILE, 'C:\\Users\\example');
  assert.equal(minimal.SYSTEMROOT, 'C:\\Windows');
  assert.equal(minimal.WINDIR, 'C:\\Windows');
  assert.equal(minimal.TMPDIR, '/tmp/custom');
  assert.equal(minimal.TEMP, 'C:\\Temp');
  assert.equal(minimal.TMP, 'C:\\Temp');
  assert.equal(minimal.SSL_CERT_FILE, '/etc/ssl/cert.pem');
  assert.equal(minimal.SSL_CERT_DIR, '/etc/ssl/certs');
  assert.equal(minimal.HTTPS_PROXY, 'http://127.0.0.1:8080');
  assert.equal(minimal.HTTP_PROXY, 'http://127.0.0.1:8080');
  assert.equal(minimal.NO_PROXY, '127.0.0.1,localhost');
  assert.equal(minimal.LANG, 'C.UTF-8');
  assert.equal(minimal.LC_ALL, 'C.UTF-8');
  for (const [k, v] of Object.entries(PYTHON_SUBPROCESS_ENV_DEFAULTS)) {
    assert.equal(minimal[k], v);
  }
  assert.ok(ESSENTIAL_SUBPROCESS_ENV_KEYS.includes('SSL_CERT_FILE'));
  assert.ok(ESSENTIAL_SUBPROCESS_ENV_KEYS.includes('USERPROFILE'));
});

test('resolveMainWorktreeRoot resolves secondary worktrees via gitCommonDirResolver, execGitFn, and .git fallback, and handles failures', () => {
  assert.equal(
    resolveMainWorktreeRoot({
      repoRoot: '/worktrees/wt-1',
      gitCommonDirResolver: () => '/repos/main/.git',
    }),
    '/repos/main',
  );
  assert.equal(
    resolveMainWorktreeRoot({
      repoRoot: '/worktrees/wt-1',
      execGitFn: (args) => {
        assert.deepEqual(args, ['rev-parse', '--git-common-dir']);
        return '../../repos/main/.git';
      },
    }),
    '/repos/main',
  );
  assert.equal(
    resolveMainWorktreeRoot({
      repoRoot: '/worktrees/wt-1',
      execGitFn: () => {
        throw new Error('git missing');
      },
    }),
    null,
  );
  assert.equal(resolveMainWorktreeRoot({ repoRoot: '' }), null);
  assert.equal(resolveMainWorktreeRoot({ repoRoot: 'bad\0path' }), null);

  // Pure-fs .git + commondir fallback when execFileSyncFn fails
  const fsMock = makeFsMock({
    '/wt/.git': 'gitdir: /main/.git/worktrees/wt\n',
    '/main/.git/worktrees/wt/commondir': '../..\n',
  });
  assert.equal(
    resolveMainWorktreeRoot({
      repoRoot: '/wt',
      execFileSyncFn: () => {
        throw new Error('git unavailable');
      },
      ...fsMock,
    }),
    '/main',
  );
});

test('locateDshNodeModules & locateDshPackageJson enforce deterministic precedence across packaged, env, local, worktree, and npx', () => {
  const explicitDir = '/explicit/dsh/node_modules';
  const packagedDir = '/app/resources/dsh/node_modules';
  const envDir = '/env/dsh/node_modules';
  const localDir = '/wt/.build/dsh-runtime/node_modules';
  const mainDir = '/main/.build/dsh-runtime/node_modules';
  const npxRoot = '/home/example/.npm/_npx';
  const npxDir = join(npxRoot, 'hash-1', 'node_modules');

  const dshPkgJson = JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.1' });
  const wrongPkgJson = JSON.stringify({ name: '@other/pkg' });

  const allFiles = {
    [join(explicitDir, '@deepseek-ai', 'dsh', 'package.json')]: dshPkgJson,
    [join(packagedDir, '@deepseek-ai', 'dsh', 'package.json')]: dshPkgJson,
    [join(envDir, '@deepseek-ai', 'dsh', 'package.json')]: dshPkgJson,
    [join(localDir, '@deepseek-ai', 'dsh', 'package.json')]: dshPkgJson,
    [join(mainDir, '@deepseek-ai', 'dsh', 'package.json')]: dshPkgJson,
    [join(npxDir, '@deepseek-ai', 'dsh', 'lib', 'profile-boot.js')]: 'export {}',
    [join(npxDir, '@deepseek-ai', 'dsh', 'package.json')]: dshPkgJson,
  };

  // 1. explicitDir wins over everything
  assert.equal(
    locateDshNodeModules({
      explicitDir,
      isPackaged: true,
      resourcesPath: '/app/resources',
      repoRoot: '/wt',
      homeDir: '/home/example',
      includeNpxCache: true,
      env: { PHYTORY_DSH_NODE_MODULES: envDir },
      ...makeFsMock(allFiles, [npxRoot]),
      readdirSyncFn: () => ['hash-1'],
      gitCommonDirResolver: () => '/main/.git',
    }),
    explicitDir,
  );

  // 2. packaged resourcesPath wins over PHYTORY_DSH_NODE_MODULES
  assert.equal(
    locateDshNodeModules({
      isPackaged: true,
      resourcesPath: '/app/resources',
      repoRoot: '/wt',
      env: { PHYTORY_DSH_NODE_MODULES: envDir },
      ...makeFsMock(allFiles, [npxRoot]),
    }),
    packagedDir,
  );

  // 3. PHYTORY_DSH_NODE_MODULES wins over local .build/dsh-runtime when unpackaged
  assert.equal(
    locateDshNodeModules({
      isPackaged: false,
      resourcesPath: '/app/resources',
      repoRoot: '/wt',
      env: { PHYTORY_DSH_NODE_MODULES: envDir },
      ...makeFsMock(allFiles, [npxRoot]),
    }),
    envDir,
  );

  // 4. Local <repoRoot>/.build/dsh-runtime/node_modules wins over worktree main
  assert.equal(
    locateDshNodeModules({
      repoRoot: '/wt',
      env: {},
      ...makeFsMock(allFiles, [npxRoot]),
      gitCommonDirResolver: () => '/main/.git',
    }),
    localDir,
  );

  // 5. Secondary git worktree <mainWorktree>/.build/dsh-runtime/node_modules wins over npx
  const worktreeOnlyFs = makeFsMock(
    {
      [join(mainDir, '@deepseek-ai', 'dsh', 'package.json')]: dshPkgJson,
      [join(npxDir, '@deepseek-ai', 'dsh', 'package.json')]: dshPkgJson,
    },
    [npxRoot],
  );
  assert.equal(
    locateDshNodeModules({
      repoRoot: '/wt',
      homeDir: '/home/example',
      includeNpxCache: true,
      env: {},
      ...worktreeOnlyFs,
      readdirSyncFn: () => ['hash-1'],
      gitCommonDirResolver: () => '/main/.git',
    }),
    mainDir,
  );

  // 6. ~/.npm/_npx fallback works when includeNpxCache: true (including profile-boot.js marker)
  const npxOnlyFs = makeFsMock(
    { [join(npxDir, '@deepseek-ai', 'dsh', 'lib', 'profile-boot.js')]: 'export {}' },
    [npxRoot],
  );
  assert.equal(
    locateDshNodeModules({
      repoRoot: '/wt',
      homeDir: '/home/example',
      includeNpxCache: true,
      env: {},
      ...npxOnlyFs,
      readdirSyncFn: () => ['hash-1'],
      gitCommonDirResolver: () => null,
    }),
    npxDir,
  );

  // 7. verifyPackageName rejects malformed / mismatched package.json and falls through cleanly
  const badPkgFs = makeFsMock({
    [join(localDir, '@deepseek-ai', 'dsh', 'package.json')]: wrongPkgJson,
    [join(mainDir, '@deepseek-ai', 'dsh', 'package.json')]: '{broken json',
    [join(npxDir, '@deepseek-ai', 'dsh', 'package.json')]: dshPkgJson,
  }, [npxRoot]);
  assert.equal(
    locateDshPackageJson({
      repoRoot: '/wt',
      homeDir: '/home/example',
      includeNpxCache: true,
      env: {},
      ...badPkgFs,
      readdirSyncFn: () => ['hash-1'],
      gitCommonDirResolver: () => '/main/.git',
    }),
    join(npxDir, '@deepseek-ai', 'dsh', 'package.json'),
  );

  // 8. requiredSubpath skips directories missing the requested subpackage and falls through
  const mcpSubpath = join('@deepseek-ai', 'dsh-mcp-client', 'lib', 'index.js');
  const subpathFs = makeFsMock({
    [join(localDir, '@deepseek-ai', 'dsh', 'package.json')]: dshPkgJson,
    [join(mainDir, mcpSubpath)]: 'export {}',
  });
  assert.equal(
    locateDshNodeModules({
      repoRoot: '/wt',
      env: {},
      requirePackageMarker: false,
      requiredSubpath: mcpSubpath,
      ...subpathFs,
      gitCommonDirResolver: () => '/main/.git',
    }),
    mainDir,
  );

  // 9. Directory-only mode (verify.mjs contract) trusts explicit env and checks directory existence
  assert.equal(
    locateDshNodeModules({
      repoRoot: '/wt',
      env: { PHYTORY_DSH_NODE_MODULES: '/custom/dir' },
      requirePackageMarker: false,
      verifyExplicitEnv: false,
      existsSyncFn: () => false,
    }),
    '/custom/dir',
  );
  assert.equal(
    locateDshNodeModules({
      repoRoot: '/wt',
      env: {},
      requirePackageMarker: false,
      existsSyncFn: (p) => p === mainDir,
      gitCommonDirResolver: () => '/main/.git',
    }),
    mainDir,
  );
});

test('resolveDshCliCommand resolves explicit dshBin, platform local .bin, and npx fallback', () => {
  const modulesDir = '/repo/.build/dsh-runtime/node_modules';
  const baseArgs = ['--profile', 'web', '--port', '3095'];

  // Explicit dshBin
  const explicit = resolveDshCliCommand({
    repoRoot: '/repo',
    dshBin: '/custom/bin/dsh',
    args: baseArgs,
    env: {},
    existsSyncFn: () => false,
  });
  assert.equal(explicit.command, '/custom/bin/dsh');
  assert.equal(explicit.source, 'explicit');
  assert.deepEqual(explicit.args, baseArgs);

  // Local POSIX .bin/dsh
  const posixLocal = resolveDshCliCommand({
    repoRoot: '/repo',
    args: baseArgs,
    platform: 'darwin',
    env: {},
    existsSyncFn: (p) => p === modulesDir || p === join(modulesDir, '.bin', 'dsh'),
    gitCommonDirResolver: () => null,
  });
  assert.equal(posixLocal.command, join(modulesDir, '.bin', 'dsh'));
  assert.equal(posixLocal.source, 'local-bin');
  assert.equal(posixLocal.dshNodeModules, modulesDir);

  // Local Windows .bin/dsh.cmd
  const winLocal = resolveDshCliCommand({
    repoRoot: '/repo',
    args: baseArgs,
    platform: 'win32',
    env: {},
    existsSyncFn: (p) => p === modulesDir || p === join(modulesDir, '.bin', 'dsh.cmd'),
    gitCommonDirResolver: () => null,
  });
  assert.equal(winLocal.command, join(modulesDir, '.bin', 'dsh.cmd'));
  assert.equal(winLocal.source, 'local-bin');

  // npx fallback on POSIX and Windows
  const winFallback = resolveDshCliCommand({
    repoRoot: '/repo',
    args: baseArgs,
    platform: 'win32',
    env: {},
    existsSyncFn: () => false,
    gitCommonDirResolver: () => null,
  });
  assert.equal(winFallback.command, 'npx.cmd');
  assert.equal(winFallback.source, 'npx-fallback');
  assert.deepEqual(winFallback.args, ['--yes', DEFAULT_DSH_PACKAGE_FALLBACK, ...baseArgs]);
});

test('locateElectronBinary & resolveNodeBinary handle overrides, platform paths, and secondary worktrees', () => {
  const macCandidate = '/main/apps/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron';
  const winCandidate = '/repo/apps/desktop/node_modules/electron/dist/electron.exe';
  const linuxCandidate = '/repo/apps/desktop/node_modules/electron/dist/electron';

  assert.equal(
    locateElectronBinary({
      env: { PHYTORY_ELECTRON_BIN: '/opt/electron' },
      existsSyncFn: (p) => p === '/opt/electron',
    }),
    '/opt/electron',
  );
  assert.equal(
    locateElectronBinary({
      repoRoot: '/wt',
      platform: 'darwin',
      env: {},
      existsSyncFn: (p) => p === macCandidate,
      gitCommonDirResolver: () => '/main/.git',
    }),
    macCandidate,
  );
  assert.equal(
    locateElectronBinary({
      repoRoot: '/repo',
      platform: 'win32',
      env: {},
      existsSyncFn: (p) => p === winCandidate,
      gitCommonDirResolver: () => null,
    }),
    winCandidate,
  );
  assert.equal(
    locateElectronBinary({
      repoRoot: '/repo',
      platform: 'linux',
      env: {},
      existsSyncFn: (p) => p === linuxCandidate,
      gitCommonDirResolver: () => null,
    }),
    linuxCandidate,
  );
  assert.equal(
    locateElectronBinary({ repoRoot: '/repo', env: {}, existsSyncFn: () => false, gitCommonDirResolver: () => null }),
    null,
  );

  assert.equal(resolveNodeBinary({ explicitBin: '/opt/node', env: { PHYTORY_NODE_BIN: '/env/node' } }), '/opt/node');
  assert.equal(resolveNodeBinary({ env: { PHYTORY_NODE_BIN: '/env/node' }, execPath: '/fallback/node' }), '/env/node');
  assert.equal(resolveNodeBinary({ env: {}, execPath: '/fallback/node' }), '/fallback/node');
});

test('resolveManagedPythonRuntime & resolveManagedPythonBin cover bundled runtime.json validation, checksums, dev overrides, worktree .venv, Windows Scripts, and malformed rejection', async (t) => {
  const tmpRoot = await mkdtemp(join(tmpdir(), 'phytory-host-runtime-env-'));
  t.after(() => rm(tmpRoot, { recursive: true, force: true }));

  // 1. Valid bundled runtime.json with checksum verification via real temp dir & resourcesPath
  const resourcesPath = join(tmpRoot, 'resources');
  const pyDir = join(resourcesPath, 'runtime', 'python');
  await mkdir(join(pyDir, 'bin'), { recursive: true });
  const exePath = join(pyDir, 'bin', 'python3.13');
  const exeContent = '#!/bin/sh\necho ok\n';
  await writeFile(exePath, exeContent, 'utf8');
  const exeSha = createHash('sha256').update(exeContent).digest('hex');
  await writeFile(
    join(pyDir, 'runtime.json'),
    JSON.stringify({
      pythonMinor: '3.13',
      pythonVersion: '3.13.9',
      executable: 'bin/python3.13',
      files: { 'bin/python3.13': exeSha },
    }),
    'utf8',
  );

  const bundled = resolveManagedPythonRuntime({
    resourcesPath,
    allowDevFallback: false,
    verifyChecksums: true,
  });
  assert.equal(bundled.mode, 'bundled');
  assert.equal(bundled.source, 'bundled');
  assert.equal(bundled.pythonMinor, '3.13');
  assert.equal(bundled.pythonVersion, '3.13.9');
  assert.equal(bundled.executable, exePath);
  assert.deepEqual(bundled.flags, [...PYTHON_BUNDLED_FLAGS]);

  // 2. Malformed runtime.json cases fail closed
  const badMinorFs = makeFsMock({
    '/rt/python/runtime.json': JSON.stringify({ pythonMinor: '3.11', executable: 'bin/python' }),
    '/rt/python/bin/python': 'bin',
  });
  assert.throws(
    () => resolveManagedPythonRuntime({ runtimeDir: '/rt', allowDevFallback: false, ...badMinorFs }),
    /runtimeMinor mismatch/,
  );

  const escapeFs = makeFsMock({
    '/rt/python/runtime.json': JSON.stringify({ pythonMinor: '3.13', executable: '../../outside/python' }),
  });
  assert.throws(
    () => resolveManagedPythonRuntime({ runtimeDir: '/rt', allowDevFallback: false, ...escapeFs }),
    /escapes runtime root/,
  );

  const absExecFs = makeFsMock({
    '/rt/python/runtime.json': JSON.stringify({ pythonMinor: '3.13', executable: '/usr/bin/python3' }),
  });
  assert.throws(
    () => resolveManagedPythonRuntime({ runtimeDir: '/rt', allowDevFallback: false, ...absExecFs }),
    /missing executable relative path/,
  );

  const corruptJsonFs = makeFsMock({
    '/rt/python/runtime.json': '{not-json',
  });
  assert.throws(
    () => resolveManagedPythonRuntime({ runtimeDir: '/rt', allowDevFallback: false, ...corruptJsonFs }),
    /Invalid bundled Python runtime\.json/,
  );

  const tamperFs = makeFsMock({
    '/rt/python/runtime.json': JSON.stringify({
      pythonMinor: '3.13',
      executable: 'bin/python',
      files: { 'bin/python': '0000deadbeef' },
    }),
    '/rt/python/bin/python': 'tampered-bytes',
  });
  assert.throws(
    () => resolveManagedPythonRuntime({ runtimeDir: '/rt', allowDevFallback: false, verifyChecksums: true, ...tamperFs }),
    /integrity mismatch/,
  );

  assert.throws(
    () => resolveManagedPythonRuntime({ runtimeDir: '/missing-rt', allowDevFallback: false, existsSyncFn: () => false }),
    /Bundled Python runtime\.json missing/,
  );

  // 3. Dev precedence: explicitBin > PHYTORY_PYTHON_BIN > PYTHON (when opted in) > local .venv > worktree .venv > system fallback
  assert.equal(
    resolveManagedPythonBin({
      explicitBin: '/explicit/py',
      env: { PHYTORY_PYTHON_BIN: '/env/py', PYTHON: '/generic/py' },
      allowGenericPythonEnv: true,
    }),
    '/explicit/py',
  );
  assert.equal(
    resolveManagedPythonBin({
      env: { PHYTORY_PYTHON_BIN: '/env/py', PYTHON: '/generic/py' },
      allowGenericPythonEnv: true,
    }),
    '/env/py',
  );
  assert.equal(
    resolveManagedPythonBin({
      repoRoot: '/repo',
      env: { PYTHON: '.venv/bin/python' },
      allowGenericPythonEnv: true,
    }),
    '/repo/.venv/bin/python',
  );
  // Generic PYTHON ignored unless allowGenericPythonEnv: true
  assert.equal(
    resolveManagedPythonBin({
      repoRoot: '/repo',
      env: { PYTHON: '/should-be-ignored/py' },
      existsSyncFn: () => false,
      gitCommonDirResolver: () => null,
      platform: 'darwin',
    }),
    'python3',
  );

  // Local .venv on POSIX and Windows
  const localWin = resolveManagedPythonRuntime({
    repoRoot: '/repo',
    env: {},
    platform: 'win32',
    existsSyncFn: (p) => p === join('/repo', '.venv', 'Scripts', 'python.exe'),
    gitCommonDirResolver: () => null,
  });
  assert.equal(localWin.mode, 'dev-venv');
  assert.equal(localWin.source, 'local-venv');
  assert.equal(localWin.executable, join('/repo', '.venv', 'Scripts', 'python.exe'));
  assert.deepEqual(localWin.flags, [...PYTHON_DEV_FLAGS]);

  // Secondary worktree .venv fallback
  const worktreePy = resolveManagedPythonRuntime({
    repoRoot: '/wt',
    env: {},
    platform: 'darwin',
    existsSyncFn: (p) => p === '/main/.venv/bin/python',
    gitCommonDirResolver: () => '/main/.git',
  });
  assert.equal(worktreePy.mode, 'dev-venv');
  assert.equal(worktreePy.source, 'worktree-venv');
  assert.equal(worktreePy.executable, '/main/.venv/bin/python');

  // System fallback on POSIX vs Windows
  const winSys = resolveManagedPythonRuntime({
    repoRoot: '/repo',
    env: {},
    platform: 'win32',
    existsSyncFn: () => false,
    gitCommonDirResolver: () => null,
  });
  assert.equal(winSys.mode, 'system-fallback');
  assert.equal(winSys.executable, 'python');
  assert.deepEqual(PYTHON_READONLY_WORKER_FLAGS, ['-E', '-s']);
});
