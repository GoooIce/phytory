/**
 * Shared dev/test-time Tier-2 verification harness and framed JSON-RPC `stdio`
 * MCP test client for the Phytory Domain Pack SDK (ADR-0019, ADR-0024).
 *
 * Zero external dependencies and strictly domain-neutral. Reused by MIT Base's
 * smoke fixture pack and all external Domain Pack repositories (via synced
 * `vendor/phytory-pack-sdk/tier2-smoke-harness.mjs`):
 *  - Dual-framing (`ndjson` and `content-length`) JSON-RPC 2.0 MCP client over
 *    in-process streams (`createInProcessMcpClient`) or spawned subprocesses
 *    (`spawnStdioMcpClient`), with clean EOF draining and timeout handling.
 *  - Canonical MCP contract verification (`verifyStdioMcpContract`): `server/discover`
 *    -> `-32601`, `initialize` + `notifications/initialized`, `ping`, `tools/list`,
 *    unknown tool -> `-32602`, unknown method -> `-32601`.
 *  - Isolated MIT Base host helpers (`resolvePhytoryBaseDir`, `locateDshNodeModulesDir`,
 *    `resolveElectronOrNodeBinary`, `verifyVendoredSdkParityWithBase`,
 *    `loadMitBaseHostModules`, `createIsolatedMitBaseHost`) covering archive
 *    admission, symbol-collision checks, dataset bindings, Desktop/dsh Confined
 *    Asset Route parity, panel return-bridge readiness, and unpacked MCP
 *    `tools/pre-execute` policy + live framing checks.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

import {
  JSONRPC_ERRORS,
  createStdioMcpServer,
  encodeFramedMessage,
} from './mcp-stdio-runtime.mjs';

function findHeaderSep(buf) {
  const crlf = buf.indexOf('\r\n\r\n');
  const lf = buf.indexOf('\n\n');
  if (crlf >= 0 && (lf < 0 || crlf < lf)) return { index: crlf, length: 4 };
  if (lf >= 0) return { index: lf, length: 2 };
  return null;
}

/**
 * Create a framed JSON-RPC 2.0 MCP client bound to arbitrary `input` (writable
 * to server) and `output` (readable from server) Node streams.
 */
export function createMcpStreamClient({
  input,
  output,
  framing = 'ndjson',
  defaultTimeoutMs = 5000,
  onClose = null,
  getStderr = () => '',
} = {}) {
  if (!input || !output) {
    throw new TypeError('createMcpStreamClient requires input and output streams');
  }

  let rawBuf = Buffer.alloc(0);
  let nextId = 1;
  const pending = new Map();
  const unsolicited = [];
  const rawFrames = [];

  function dispatchParsed(msg, rawText) {
    rawFrames.push(rawText);
    if (msg && typeof msg === 'object' && Object.hasOwn(msg, 'id') && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      entry.resolve(msg);
    } else {
      unsolicited.push(msg);
    }
  }

  function drain() {
    while (rawBuf.length > 0) {
      let start = 0;
      while (start < rawBuf.length && (rawBuf[start] === 0x0d || rawBuf[start] === 0x0a || rawBuf[start] === 0x20 || rawBuf[start] === 0x09)) {
        start += 1;
      }
      if (start > 0) rawBuf = rawBuf.subarray(start);
      if (rawBuf.length === 0) break;

      const head = rawBuf.subarray(0, Math.min(rawBuf.length, 32)).toString('ascii');
      const isContentLength = framing === 'content-length' || /^content-length\s*:/i.test(head);
      if (isContentLength) {
        const sep = findHeaderSep(rawBuf);
        if (!sep) break;
        const header = rawBuf.subarray(0, sep.index).toString('ascii');
        const match = /content-length\s*:\s*(\d+)/i.exec(header);
        if (!match) break;
        const len = Number.parseInt(match[1], 10);
        const bodyStart = sep.index + sep.length;
        if (rawBuf.length < bodyStart + len) break;
        const bodyText = rawBuf.subarray(bodyStart, bodyStart + len).toString('utf8');
        rawBuf = rawBuf.subarray(bodyStart + len);
        dispatchParsed(JSON.parse(bodyText), bodyText);
        continue;
      }

      const nl = rawBuf.indexOf(0x0a);
      if (nl < 0) break;
      const line = rawBuf.subarray(0, nl).toString('utf8').replace(/\r$/, '').trim();
      rawBuf = rawBuf.subarray(nl + 1);
      if (!line) continue;
      dispatchParsed(JSON.parse(line), line);
    }
  }

  function onData(chunk) {
    const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    rawBuf = rawBuf.length === 0 ? bufChunk : Buffer.concat([rawBuf, bufChunk]);
    drain();
  }

  output.on('data', onData);

  function rejectAllPending(reason) {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    pending.clear();
  }

  function sendRaw(rawPayload) {
    input.write(rawPayload);
  }

  function request(method, params, opts = {}) {
    const id = Object.hasOwn(opts, 'id') ? opts.id : nextId++;
    const timeoutMs = opts.timeoutMs ?? defaultTimeoutMs;
    const reqFraming = opts.framing ?? framing;
    const payload =
      params === undefined
        ? { jsonrpc: '2.0', id, method }
        : { jsonrpc: '2.0', id, method, params };
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        const stderrText = getStderr();
        rejectReq(
          new Error(
            `Timed out waiting for MCP response to ${method} (id=${String(id)})${stderrText ? `; stderr=${stderrText}` : ''}`,
          ),
        );
      }, timeoutMs);
      timer.unref?.();
      pending.set(id, { resolve: resolveReq, reject: rejectReq, timer });
      input.write(encodeFramedMessage(payload, reqFraming));
    });
  }

  function notify(method, params, opts = {}) {
    const reqFraming = opts.framing ?? framing;
    const payload =
      params === undefined
        ? { jsonrpc: '2.0', method }
        : { jsonrpc: '2.0', method, params };
    input.write(encodeFramedMessage(payload, reqFraming));
  }

  async function handshake({
    protocolVersion = '2025-11-25',
    capabilities = {},
    clientInfo = { name: 'phytory-tier2-harness', version: '1.0.0' },
    timeoutMs = defaultTimeoutMs,
  } = {}) {
    const init = await request(
      'initialize',
      { protocolVersion, capabilities, clientInfo },
      { timeoutMs },
    );
    assert.ok(init.result, `initialize failed: ${JSON.stringify(init)}`);
    notify('notifications/initialized', {});
    return init.result;
  }

  function listTools(opts = {}) {
    return request('tools/list', {}, opts);
  }

  function callTool(name, toolArgs = {}, opts = {}) {
    return request('tools/call', { name, arguments: toolArgs }, opts);
  }

  async function close() {
    output.off?.('data', onData);
    if (!input.destroyed && !input.writableEnded) {
      input.end();
    }
    if (typeof onClose === 'function') {
      return onClose();
    }
    return { code: 0, signal: null };
  }

  return {
    request,
    notify,
    sendRaw,
    handshake,
    listTools,
    callTool,
    close,
    rejectAllPending,
    getStderr,
    getRawFrames: () => rawFrames,
    getRawStdoutLines: () => rawFrames,
    getUnsolicited: () => unsolicited,
  };
}

/**
 * Connect a framed JSON-RPC MCP client directly to an in-process
 * `createStdioMcpServer` instance via `PassThrough` streams (zero child spawns).
 */
export function createInProcessMcpClient({
  serverOptions = null,
  createServer = null,
  framing = 'ndjson',
  defaultTimeoutMs = 5000,
} = {}) {
  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();
  const stderrStream = new PassThrough();
  const stderrChunks = [];
  stderrStream.on('data', (c) => stderrChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c, 'utf8')));

  let exitCode = null;
  const streamArgs = {
    input: clientToServer,
    output: serverToClient,
    stderr: stderrStream,
    installSignalHandlers: false,
    onExit: (code) => {
      exitCode = code;
    },
  };

  const server =
    typeof createServer === 'function'
      ? createServer(streamArgs)
      : createStdioMcpServer({ ...(serverOptions || {}), ...streamArgs });
  server.start();

  const client = createMcpStreamClient({
    input: clientToServer,
    output: serverToClient,
    framing,
    defaultTimeoutMs,
    getStderr: () => Buffer.concat(stderrChunks).toString('utf8'),
    onClose: async () => {
      const closed = await server.closed;
      return {
        exitCode: closed?.exitCode ?? exitCode ?? 0,
        code: closed?.exitCode ?? exitCode ?? 0,
        signal: null,
      };
    },
  });

  return {
    client,
    server,
    getStderr: () => Buffer.concat(stderrChunks).toString('utf8'),
    close: () => client.close(),
  };
}

/**
 * Spawn a local Node `stdio` MCP server subprocess and wrap it with a framed
 * JSON-RPC client supporting both `ndjson` and `content-length` modes.
 */
export function spawnStdioMcpClient({
  scriptPath = null,
  command = process.execPath,
  args = null,
  env = null,
  inheritEnv = false,
  framing = 'ndjson',
  defaultTimeoutMs = 5000,
  closeTimeoutMs = 3000,
} = {}) {
  const resolvedArgs = Array.isArray(args) ? args : scriptPath ? [scriptPath] : [];
  if (resolvedArgs.length === 0) {
    throw new TypeError('spawnStdioMcpClient requires scriptPath or args');
  }

  const spawnEnv = inheritEnv
    ? { ...process.env, ...(env || {}) }
    : {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        ...(env || {}),
      };

  const child = spawn(command, resolvedArgs, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: spawnEnv,
  });

  let stderrText = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderrText += chunk;
  });

  const exitPromise = new Promise((resolveExit) => {
    child.on('exit', (code, signal) => resolveExit({ code, signal }));
  });

  const client = createMcpStreamClient({
    input: child.stdin,
    output: child.stdout,
    framing,
    defaultTimeoutMs,
    getStderr: () => stderrText,
    onClose: async () => {
      let timer;
      try {
        return await Promise.race([
          exitPromise,
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`MCP server did not exit cleanly within ${closeTimeoutMs}ms on stdin EOF`)),
              closeTimeoutMs,
            );
            timer.unref?.();
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
  });

  child.on('exit', (code, signal) => {
    client.rejectAllPending(
      new Error(`MCP server exited (code=${String(code)}, signal=${String(signal)}); stderr=${stderrText}`),
    );
  });

  function kill(signal = 'SIGTERM') {
    if (!child.killed) {
      child.kill(signal);
    }
  }

  return {
    ...client,
    child,
    exitPromise,
    kill,
  };
}

/**
 * Assert the canonical Phytory ADR-0019 / ADR-0024 MCP stdio wire contract on
 * any connected client (in-process or subprocess, NDJSON or Content-Length).
 */
export async function verifyStdioMcpContract({
  client,
  expectedServerName,
  expectedToolNames = null,
  protocolVersion = '2025-03-26',
  checkDiscover = true,
  checkPing = true,
  checkUnknownTool = true,
  checkUnknownMethod = true,
} = {}) {
  if (checkDiscover) {
    const disc = await client.request('server/discover', {}, { id: 'contract-discover' });
    assert.equal(
      disc.error?.code,
      JSONRPC_ERRORS.METHOD_NOT_FOUND,
      `server/discover must return -32601, got ${JSON.stringify(disc)}`,
    );
  }

  const initResult = await client.handshake({ protocolVersion });
  if (expectedServerName) {
    assert.equal(
      initResult.serverInfo?.name,
      expectedServerName,
      `Expected serverInfo.name="${expectedServerName}", got ${JSON.stringify(initResult.serverInfo)}`,
    );
  }
  assert.equal(typeof initResult.protocolVersion, 'string');

  if (checkPing) {
    const ping = await client.request('ping', {});
    assert.deepEqual(ping.result, {});
  }

  const listResp = await client.listTools();
  const tools = listResp.result?.tools;
  assert.ok(Array.isArray(tools), `tools/list must return tools array: ${JSON.stringify(listResp)}`);
  if (Array.isArray(expectedToolNames)) {
    assert.deepEqual(
      tools.map((t) => t.name),
      expectedToolNames,
    );
  }

  if (checkUnknownTool) {
    const unkTool = await client.callTool('__phytory_nonexistent_tool__', {});
    assert.equal(
      unkTool.error?.code,
      JSONRPC_ERRORS.INVALID_PARAMS,
      `Unknown tools/call name MUST return canonical JSON-RPC -32602 (Invalid params), got ${JSON.stringify(unkTool)}`,
    );
  }

  if (checkUnknownMethod) {
    const unkMethod = await client.request('__phytory/nonexistent_method', {});
    assert.equal(
      unkMethod.error?.code,
      JSONRPC_ERRORS.METHOD_NOT_FOUND,
      `Unknown RPC method MUST return JSON-RPC -32601 (Method not found), got ${JSON.stringify(unkMethod)}`,
    );
  }

  assert.equal(
    client.getUnsolicited().length,
    0,
    `Notifications must not produce unsolicited replies: ${JSON.stringify(client.getUnsolicited())}`,
  );

  return { initResult, tools };
}

/**
 * Resolve and validate a local Phytory MIT Base checkout directory from explicit
 * argument or `PHYTORY_BASE_DIR`.
 */
export function resolvePhytoryBaseDir(explicitDir = '', env = process.env) {
  const raw = (typeof explicitDir === 'string' && explicitDir.trim()
    ? explicitDir.trim()
    : typeof env?.PHYTORY_BASE_DIR === 'string'
      ? env.PHYTORY_BASE_DIR.trim()
      : '');
  if (!raw) {
    return {
      ok: false,
      baseRoot: '',
      reason: 'PHYTORY_BASE_DIR is not set',
    };
  }
  const baseRoot = resolve(raw);
  const controllerPath = join(baseRoot, 'apps', 'desktop', 'src', 'domain-packs', 'controller.mjs');
  if (!existsSync(controllerPath)) {
    return {
      ok: false,
      baseRoot,
      reason: `Invalid Phytory MIT Base directory (missing apps/desktop/src/domain-packs/controller.mjs): ${baseRoot}`,
    };
  }
  return { ok: true, baseRoot, reason: '' };
}

/**
 * Locate `@deepseek-ai/dsh` `node_modules` directory from `PHYTORY_DSH_NODE_MODULES`,
 * `<baseRoot>/.build/dsh-runtime/node_modules`, or `~/.npm/_npx`.
 */
export function locateDshNodeModulesDir(baseRoot = '', env = process.env) {
  const candidates = [];
  if (typeof env?.PHYTORY_DSH_NODE_MODULES === 'string' && env.PHYTORY_DSH_NODE_MODULES.trim()) {
    candidates.push(resolve(env.PHYTORY_DSH_NODE_MODULES.trim()));
  }
  if (baseRoot) {
    candidates.push(join(resolve(baseRoot), '.build', 'dsh-runtime', 'node_modules'));
  }
  const npx = join(homedir(), '.npm', '_npx');
  if (existsSync(npx)) {
    for (const dir of readdirSync(npx)) {
      candidates.push(join(npx, dir, 'node_modules'));
    }
  }
  for (const dir of candidates) {
    const pkg = join(dir, '@deepseek-ai', 'dsh', 'package.json');
    if (!existsSync(pkg)) continue;
    try {
      if (JSON.parse(readFileSync(pkg, 'utf8')).name === '@deepseek-ai/dsh') {
        return dir;
      }
    } catch {
      /* ignore unreadable candidate */
    }
  }
  return null;
}

/**
 * Resolve optional Electron binary (for `ELECTRON_RUN_AS_NODE=1` verification)
 * with fallback to current `process.execPath`.
 */
export function resolveElectronOrNodeBinary(baseRoot = '', { electronBinEnv = '' } = {}) {
  if (electronBinEnv && existsSync(electronBinEnv)) {
    return { bin: resolve(electronBinEnv), isElectron: true };
  }
  if (baseRoot) {
    const absBase = resolve(baseRoot);
    for (const rel of [
      'apps/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron',
      'apps/desktop/node_modules/electron/dist/electron.exe',
      'apps/desktop/node_modules/electron/dist/electron',
    ]) {
      const candidate = join(absBase, rel);
      if (existsSync(candidate)) {
        return { bin: candidate, isElectron: true };
      }
    }
  }
  return { bin: process.execPath, isElectron: false };
}

/**
 * Create a lightweight mock Node HTTP `IncomingMessage` for calling `dsh` route handlers.
 */
export function createMockDshRequest(method, url, headers = {}) {
  const req = Readable.from([]);
  req.method = method;
  req.url = url;
  req.headers = {
    host: '127.0.0.1:3080',
    ...headers,
  };
  return req;
}

/**
 * Invoke a `dsh` HTTP route handler in-process and capture status, lowercased
 * headers, and raw response `Buffer`.
 */
export async function invokeDshHandler(handler, req) {
  const res = {
    status: 0,
    headers: {},
    body: Buffer.alloc(0),
    writeHead(status, headers = {}) {
      this.status = status;
      this.headers = Object.fromEntries(
        Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
      );
    },
    end(chunk) {
      if (chunk !== undefined) {
        this.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      }
    },
  };
  await handler(req, res);
  return res;
}

/**
 * Verify byte-for-byte parity between a pack repository's vendored SDK snapshot
 * (and optional synced sibling `src/mcp/mcp-stdio-runtime.mjs`) and MIT Base.
 */
export async function verifyVendoredSdkParityWithBase({
  targetPackDir,
  baseRoot,
  vendorRelDir = undefined,
} = {}) {
  const absBase = resolve(baseRoot);
  const syncPath = join(absBase, 'packages', 'domain-pack-sdk', 'src', 'sync-sdk.mjs');
  const { checkVendoredSdk } = await import(pathToFileURL(syncPath).href);
  return checkVendoredSdk({
    targetPackDir: resolve(targetPackDir),
    baseRoot: absBase,
    ...(vendorRelDir ? { vendorRelDir } : {}),
  });
}

/**
 * Dynamically import canonical MIT Base host modules from `baseRoot`.
 */
export async function loadMitBaseHostModules(baseRoot, { extra = {} } = {}) {
  const absBase = resolve(baseRoot);
  const load = (rel) => import(pathToFileURL(join(absBase, rel)).href);

  const [
    zipArchive,
    manifestValidator,
    controller,
    paths,
    protocolProxy,
    domainPackRuntime,
    domainPackMcp,
    workspaceReports,
    actionsAndBridge,
    testHelpers,
  ] = await Promise.all([
    load('apps/desktop/src/domain-packs/zip-archive.mjs'),
    load('apps/desktop/src/domain-packs/manifest-validator.mjs'),
    load('apps/desktop/src/domain-packs/controller.mjs'),
    load('apps/desktop/src/paths.mjs'),
    load('apps/desktop/src/protocol-proxy.mjs'),
    load('workbench/dsh/domain-pack-runtime.mjs'),
    load('workbench/dsh/domain-pack-mcp.mjs'),
    load('workbench/dsh/workspace-reports.mjs'),
    load('packages/workbench-protocols/src/report-stage/actions-and-bridge.mjs'),
    load('apps/desktop/tests/test-helpers.mjs'),
  ]);

  const extraLoaded = {};
  const extraEntries = Object.entries(extra || {});
  if (extraEntries.length > 0) {
    const resolvedExtras = await Promise.all(extraEntries.map(([, rel]) => load(rel)));
    for (let i = 0; i < extraEntries.length; i += 1) {
      extraLoaded[extraEntries[i][0]] = resolvedExtras[i];
    }
  }

  return {
    zipArchive,
    manifestValidator,
    controller,
    paths,
    protocolProxy,
    domainPackRuntime,
    domainPackMcp,
    workspaceReports,
    actionsAndBridge,
    testHelpers,
    ...extraLoaded,
  };
}

/**
 * Create an isolated temporary MIT Base host environment for Tier-2 Domain Pack
 * verification (archive admission, symbol-collision check, dataset bindings,
 * Confined Asset Route Desktop/dsh parity, panel return-bridge readiness, and
 * unpacked MCP server policy + dual-framing verification).
 */
export async function createIsolatedMitBaseHost({
  baseRoot,
  tempRoot = null,
  prefix = 'phytory-tier2-',
  appVersion = '0.1.0',
  safeMode = false,
  extraModules = {},
} = {}) {
  const resolved = resolvePhytoryBaseDir(baseRoot);
  if (!resolved.ok) {
    throw new Error(resolved.reason);
  }
  const absBase = resolved.baseRoot;
  const ownsTempRoot = !tempRoot;
  const workRoot = tempRoot ? resolve(tempRoot) : await mkdtemp(join(tmpdir(), prefix));
  const modules = await loadMitBaseHostModules(absBase, { extra: extraModules });
  const dataDir = join(workRoot, 'data');
  const dirs = modules.paths.resolveDesktopPaths({
    env: { ...process.env, PHYTORY_DATA_DIR: dataDir },
  });
  const ctrl = modules.controller.createDomainPackController({ dirs });
  const disposableRuntimes = [];

  async function verifyArchive(archivePathOrBuffer) {
    const buf = Buffer.isBuffer(archivePathOrBuffer)
      ? archivePathOrBuffer
      : await readFile(archivePathOrBuffer);
    const entries = modules.zipArchive.parseZipArchive(buf);
    const verified = modules.manifestValidator.validateAndVerifyPackEntries(entries);
    const collisions = modules.manifestValidator.detectSymbolCollisions({
      candidateManifest: verified.manifest,
      candidateSkills: verified.resolvedSkills,
    });
    return { entries, verified, collisions };
  }

  async function importAndBootArchive({
    archivePath,
    datasetBindings = [],
    checkDryRun = false,
  } = {}) {
    await ctrl.prepareForBoot({ dirs, appVersion, safeMode });
    let dryRun = null;
    if (checkDryRun) {
      dryRun = await ctrl.importArchive({ archivePath, confirmed: false });
    }
    const imported = await ctrl.importArchive({ archivePath, confirmed: true });
    const bindings = [];
    if (imported.ok) {
      for (const binding of datasetBindings) {
        const res = await ctrl.bindDataset({
          packId: imported.packId,
          requirementId: binding.requirementId,
          directoryPath: binding.directoryPath,
        });
        bindings.push({ requirementId: binding.requirementId, result: res });
      }
    }
    const boot = await ctrl.prepareForBoot({ dirs, appVersion, safeMode });
    const overlay = ctrl.getOverlayContribution();
    const packVersionDir =
      imported.ok && imported.packId && imported.activeVersion
        ? join(dirs.packagesDir, imported.packId, 'versions', imported.activeVersion)
        : overlay.domainExtensions?.[0]?.packVersionDir || null;

    return {
      dryRun,
      imported,
      bindings,
      boot,
      overlay,
      packVersionDir,
    };
  }

  async function verifyPanelReadiness({
    packVersionDir,
    entry = 'panel/index.html',
    expectedPanelId = null,
    sampleReturnEvents = [],
  } = {}) {
    const entryPath = join(packVersionDir, entry);
    const exists = existsSync(entryPath);
    const eventResults = [];
    for (const ev of sampleReturnEvents) {
      const check = modules.actionsAndBridge.validateIsolatedPanelReturnMessage(ev, {
        ...(expectedPanelId ? { expectedPanelId } : {}),
      });
      eventResults.push({ type: ev?.type || '', ok: check.ok, error: check.error || null, event: check.event || null });
    }
    const ok = exists && eventResults.every((r) => r.ok);
    return { ok, entryPath, exists, eventResults };
  }

  async function createConfinedAssetPair({
    overlay,
    shellDir = join(workRoot, 'shell'),
    resolveWorkspaceRootById,
    mockCtx = null,
  } = {}) {
    await mkdir(shellDir, { recursive: true });
    const dshRuntime = modules.domainPackRuntime.createDomainPackHostRuntime({
      domainExtensions: overlay.domainExtensions,
      domainPackBindings: overlay.domainPackBindings,
      safeMode: overlay.safeMode === true,
      disabledDomainPackIds: overlay.disabledDomainPackIds ?? [],
    });
    disposableRuntimes.push(dshRuntime);

    const { metadataHandler, confinedAssetHandler } = dshRuntime.createExtensionsHandlers({
      ctx: mockCtx,
      resolveWorkspaceRootById,
    });
    const protocolHandler = modules.protocolProxy.createDesktopProtocolHandler({
      shellDir,
      getHostSession: () => null,
      confinedAssetLookup: ctrl.confinedAssetLookup,
      resolveWorkspaceRootById,
    });

    async function fetchBoth(pathname, { method = 'GET', origin = 'null', rawUrl = false } = {}) {
      const reqHeaders = origin !== undefined ? { origin } : {};
      const desktopReq = rawUrl
        ? { url: `phytory-app://app${pathname}`, method, headers: new Headers(reqHeaders) }
        : new Request(`phytory-app://app${pathname}`, { method, headers: reqHeaders });
      const desktopRes = await protocolHandler(desktopReq);
      const desktopBody = Buffer.from(await desktopRes.arrayBuffer());
      const dshRes = await invokeDshHandler(
        confinedAssetHandler,
        createMockDshRequest(method, pathname, reqHeaders),
      );
      return {
        desktop: {
          status: desktopRes.status,
          headers: Object.fromEntries(desktopRes.headers.entries()),
          body: desktopBody,
        },
        dsh: {
          status: dshRes.status,
          headers: dshRes.headers,
          body: dshRes.body,
        },
      };
    }

    return {
      dshRuntime,
      metadataHandler,
      confinedAssetHandler,
      protocolHandler,
      callDshHandler: invokeDshHandler,
      fetchBoth,
    };
  }

  async function verifyUnpackedMcpServer({
    packId,
    packVersionDir,
    serverSpec,
    activePresetId = null,
    expectedServerInfoName = null,
    expectedToolNames = null,
    extraEnv = {},
    checkBothFramings = true,
    checkPreExecutePolicy = true,
    onClient = null,
  } = {}) {
    const resolvedPackId = packId || serverSpec.packId;
    const presetId = activePresetId || serverSpec.presetId || resolvedPackId;
    const normalizedSpec = {
      ...serverSpec,
      packId: resolvedPackId,
      presetId,
    };

    const clientCfg = await modules.domainPackMcp.buildMcpClientConfigForServer({
      packId: resolvedPackId,
      packVersionDir,
      server: normalizedSpec,
    });
    assert.ok(clientCfg, 'buildMcpClientConfigForServer must return a client config');
    assert.equal(clientCfg.transport, 'stdio');
    assert.equal(clientCfg.env.ELECTRON_RUN_AS_NODE, '1');

    if (checkPreExecutePolicy && normalizedSpec.readOnly === true && Array.isArray(normalizedSpec.declaredTools)) {
      for (const tool of normalizedSpec.declaredTools) {
        if (tool.readOnly !== true) continue;
        const pol = modules.domainPackMcp.evaluateMcpToolPreExecutePolicy(
          `mcp__${normalizedSpec.serverName}__${tool.name}`,
          [normalizedSpec],
          { activePresetId: presetId },
        );
        assert.equal(pol.handled, true);
        assert.equal(pol.decision, 'auto_allow', `Declared readOnly tool ${tool.name} should auto-allow`);
        assert.equal(pol.reasonCode, 'declared_local_stdio_readonly');
      }

      if (normalizedSpec.declaredTools.length > 0) {
        const firstTool = normalizedSpec.declaredTools[0].name;
        const crossPreset = modules.domainPackMcp.evaluateMcpToolPreExecutePolicy(
          `mcp__${normalizedSpec.serverName}__${firstTool}`,
          [normalizedSpec],
          { activePresetId: 'standard' },
        );
        assert.equal(crossPreset.decision, 'require_approval');
        assert.equal(crossPreset.reasonCode, 'mcp_preset_scope_mismatch');
      }

      const undeclared = modules.domainPackMcp.evaluateMcpToolPreExecutePolicy(
        `mcp__${normalizedSpec.serverName}____phytory_undeclared_tool__`,
        [normalizedSpec],
        { activePresetId: presetId },
      );
      assert.equal(undeclared.decision, 'require_approval');
    }

    const framings = checkBothFramings ? ['ndjson', 'content-length'] : ['ndjson'];
    const contractResults = {};
    for (const framing of framings) {
      const client = spawnStdioMcpClient({
        command: process.execPath,
        args: clientCfg.args,
        env: { ...clientCfg.env, ...extraEnv },
        inheritEnv: false,
        framing,
      });
      try {
        const contract = await verifyStdioMcpContract({
          client,
          expectedServerName: expectedServerInfoName || normalizedSpec.serverName,
          expectedToolNames,
        });
        contractResults[framing] = contract;
        if (typeof onClient === 'function') {
          await onClient(client, { framing, contract, clientCfg });
        }
      } finally {
        const exitInfo = await client.close();
        assert.equal(
          exitInfo.code,
          0,
          `Unpacked MCP server (${framing}) must exit 0 cleanly on stdin EOF`,
        );
      }
    }

    return { clientCfg, contractResults };
  }

  async function dispose() {
    for (const rt of disposableRuntimes) {
      try {
        rt.dispose?.();
      } catch {
        /* ignore */
      }
    }
    disposableRuntimes.length = 0;
    try {
      await ctrl.stopAllSidecars?.();
    } catch {
      /* ignore */
    }
    if (ownsTempRoot) {
      await rm(workRoot, { recursive: true, force: true });
    }
  }

  return {
    baseRoot: absBase,
    tempRoot: workRoot,
    dirs,
    modules,
    ctrl,
    verifyArchive,
    importAndBootArchive,
    verifyPanelReadiness,
    createConfinedAssetPair,
    verifyUnpackedMcpServer,
    dispose,
  };
}
