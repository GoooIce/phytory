#!/usr/bin/env node
/**
 * First-party `phytory-desktop-host` entry launched by Electron main under:
 *   ELECTRON_RUN_AS_NODE=1 <Electron> --expose-internals host-entry.mjs <dshNodeModulesDir> <profileDir> <overlayFile>
 */
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
import { getSharedActiveTasksRegistry } from '../../../workbench/dsh/active-tasks-registry.mjs';

const MAX_FATAL_DIAGNOSTIC_CHARS = 64 * 1024;

export function resolveAuthenticatedEntryUrl(ctx, baseUrl) {
  const entries = [];
  ctx?.emit?.(ctx.webServer, 'webserver/entry-url', baseUrl, entries);
  const authenticatedUrl =
    entries.find((entry) => entry?.open && typeof entry.url === 'string' && entry.url.length > 0)?.url
    ?? entries.find((entry) => typeof entry?.url === 'string' && entry.url.length > 0)?.url
    ?? ctx?.connection?.authenticatedUrl?.(baseUrl);
  if (typeof authenticatedUrl !== 'string' || authenticatedUrl.length === 0) {
    throw new Error('Failed to resolve authenticated web entry URL from dsh host');
  }
  return authenticatedUrl;
}

export function collectHostIndexInjections(ctx) {
  const collect = ctx?.webServer?.collectIndexInjections;
  if (typeof collect !== 'function') return [];
  const injections = collect.call(ctx.webServer, ctx?.connection?.browserPeer);
  return Array.isArray(injections) ? injections : [];
}

function isDirectEntrypoint(argv1 = process.argv[1], moduleUrl = import.meta.url) {
  if (!argv1) return false;
  const entryPath = fileURLToPath(moduleUrl);
  const resolvedArgv = resolve(argv1);
  if (resolvedArgv === entryPath) return true;
  try {
    return realpathSync(resolvedArgv) === realpathSync(entryPath);
  } catch {
    return false;
  }
}

function send(msg) {
  return new Promise((resolve, reject) => {
    if (!process.connected || typeof process.send !== 'function') {
      resolve();
      return;
    }
    process.send(msg, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

export async function applyCuaEnabledVolatile(ctx, enabled) {
  const entries = typeof ctx?.loader?.entries === 'function' ? [...ctx.loader.entries()] : [];
  const entry = entries.find((candidate) => candidate?.options?.id === 'ui-cua');
  if (!entry || typeof entry.update !== 'function') {
    return { ok: false, reason: 'ui-cua-unavailable' };
  }
  const currentConfig = entry.options?.config && typeof entry.options.config === 'object'
    ? entry.options.config
    : {};
  const nextEnabled = Boolean(enabled);
  await entry.update({
    ...entry.options,
    config: {
      ...currentConfig,
      enabled: nextEnabled,
      blockSystemInput: true,
    },
  });
  return {
    ok: true,
    enabled: nextEnabled,
    blockSystemInput: true,
  };
}

export async function revokeAllCuaGrants(ctx) {
  const cuaAccess = typeof ctx?.get === 'function' ? ctx.get('cuaAccess') : null;
  if (
    !cuaAccess
    || typeof cuaAccess.applications !== 'function'
    || typeof cuaAccess.revoke !== 'function'
  ) {
    return { ok: true, revokedIds: [], failedIds: [] };
  }
  const state = await cuaAccess.applications();
  const allowedApps = Array.isArray(state?.allowedApps) ? state.allowedApps : [];
  const revokedIds = [];
  const failedIds = [];
  for (const app of allowedApps) {
    const id = typeof app?.id === 'string' ? app.id.trim() : '';
    if (!id) continue;
    try {
      await cuaAccess.revoke(id);
      revokedIds.push(id);
    } catch {
      failedIds.push(id);
    }
  }
  return {
    ok: failedIds.length === 0,
    revokedIds,
    failedIds,
  };
}

function collectCordisActiveTasks(ctx) {
  const tasks = [];
  try {
    const agents = ctx?.get?.('agents');
    if (agents && typeof agents.list === 'function') {
      for (const agent of agents.list()) {
        if (
          agent.status === 'running' ||
          (agent.inbox?.nextTurn?.length ?? 0) > 0 ||
          (agent.inbox?.nextStep?.length ?? 0) > 0
        ) {
          tasks.push({
            id: `agent-${agent.id}`,
            kind: 'research_turn',
            label: agent.title || agent.id,
            status: 'running',
          });
        }
      }
    }
    const jobs = ctx?.get?.('jobs');
    if (jobs && typeof jobs.list === 'function') {
      for (const job of jobs.list()) {
        if (job.status === 'running' || job.status === 'stopping') {
          tasks.push({
            id: `job-${job.id}`,
            kind: 'research_turn',
            label: job.name || job.id,
            status: 'running',
          });
        }
      }
    }
  } catch {
    /* ignore partial context state */
  }
  return tasks;
}

async function main() {
  const [dshNodeModulesDir, profileDir, overlayFile] = process.argv.slice(2);
  if (!dshNodeModulesDir || !profileDir || !overlayFile) {
    throw new Error('Usage: host-entry.mjs <dshNodeModulesDir> <profileDir> <overlayFile>');
  }

  const taskRegistry = getSharedActiveTasksRegistry();
  const dshPkgJson = join(dshNodeModulesDir, '@deepseek-ai', 'dsh', 'package.json');
  const profileBootUrl = pathToFileURL(
    join(dshNodeModulesDir, '@deepseek-ai', 'dsh', 'lib', 'profile-boot.js'),
  ).href;
  const appBootUrl = pathToFileURL(
    join(dshNodeModulesDir, '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js'),
  ).href;

  const [{ runProfile }, { loadLayeredEnv, loadProfileDirectory, reportSkippedBundles }] = await Promise.all([
    import(profileBootUrl),
    import(appBootUrl),
  ]);

  const profile = loadProfileDirectory('dsh', profileDir, dshPkgJson);
  reportSkippedBundles('dsh', profile);

  const applicationPromise = runProfile({
    environment: loadLayeredEnv('dsh'),
    profile: 'desktop',
    resolvedProfile: { profile, installAnchor: dshPkgJson },
    patchFiles: [overlayFile],
    args: ['--no-open', '--host', '127.0.0.1', '--port', '0'],
  });

  let bootedCtx = null;
  let stopping = null;

  const stop = () => {
    stopping ??= (async () => {
      const running = await applicationPromise.catch(() => undefined);
      await running?.shutdown.shutdown(0);
      await send({ type: 'shutdown-complete' });
      if (process.connected) process.disconnect();
    })();
    return stopping;
  };

  process.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'shutdown') {
      void stop();
      return;
    }
    if (msg.type === 'quit-inspection') {
      const regSnap = taskRegistry.snapshot();
      const cordisTasks = collectCordisActiveTasks(bootedCtx);
      const allTasks = [...regSnap.tasks, ...cordisTasks];
      void send({
        type: 'quit-inspection',
        requestId: msg.requestId,
        activeTasks: allTasks.length > 0,
        scheduledTasks: false,
        tasks: allTasks,
      });
      return;
    }
    if (msg.type === 'set-cua-enabled' && Number.isSafeInteger(msg.requestId)) {
      void applyCuaEnabledVolatile(bootedCtx, msg.enabled)
        .then((res) => send({ type: 'set-cua-enabled-result', requestId: msg.requestId, ...res }))
        .catch((error) => send({
          type: 'set-cua-enabled-result',
          requestId: msg.requestId,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }));
      return;
    }
    if (msg.type === 'revoke-all-cua' && Number.isSafeInteger(msg.requestId)) {
      void revokeAllCuaGrants(bootedCtx)
        .then((res) => send({ type: 'revoke-all-cua-result', requestId: msg.requestId, ...res }))
        .catch((error) => send({
          type: 'revoke-all-cua-result',
          requestId: msg.requestId,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }));
    }
  });

  process.once('disconnect', () => {
    void stop();
  });

  const { ctx } = await applicationPromise;
  bootedCtx = ctx;

  const baseUrl = `${ctx.webServer.protocol}//127.0.0.1:${String(ctx.webServer.port)}`;
  const authenticatedUrl = resolveAuthenticatedEntryUrl(ctx, baseUrl);
  const hmrLoaded = Boolean(ctx.get('hmr'));
  const loaderHasInternal = Boolean(ctx.get('loader')?.internal);

  await send({
    type: 'ready',
    url: authenticatedUrl,
    baseUrl,
    port: ctx.webServer.port,
    hmrLoaded,
    loaderHasInternal,
    injections: collectHostIndexInjections(ctx),
  });
}

if (isDirectEntrypoint()) {
  main().catch(async (error) => {
    const message = error instanceof Error ? error.message : String(error);
    const diagnostic = inspect(error, { depth: 4, maxArrayLength: 50 }).slice(0, MAX_FATAL_DIAGNOSTIC_CHARS);
    try {
      await send({ type: 'fatal', message, diagnostic });
    } catch {}
    console.error('[phytory-desktop-host] FATAL:', error);
    process.exitCode = 1;
    if (process.connected) process.disconnect();
  });
}
