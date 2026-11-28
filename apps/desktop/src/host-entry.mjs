#!/usr/bin/env node
/**
 * First-party `phytory-desktop-host` entry launched by Electron main under:
 *   ELECTRON_RUN_AS_NODE=1 <Electron> --expose-internals host-entry.mjs <dshNodeModulesDir> <profileDir> <overlayFile>
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
import {
  getSharedActiveTasksRegistry,
  getSharedSidecarEndpoints,
} from '../../../workbench/dsh/active-tasks-registry.mjs';

const MAX_FATAL_DIAGNOSTIC_CHARS = 64 * 1024;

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
  const sidecarEndpoints = getSharedSidecarEndpoints();
  taskRegistry.subscribe((eventPayload) => {
    void send(eventPayload).catch(() => {});
  });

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
    if (msg.type === 'update-tasks') {
      let snap;
      if (msg.action === 'lock') {
        snap = taskRegistry.lock();
      } else if (msg.action === 'unlock') {
        snap = taskRegistry.unlock();
      } else {
        snap = taskRegistry.snapshot();
      }
      const cordisTasks = collectCordisActiveTasks(bootedCtx);
      const allTasks = [...snap.tasks, ...cordisTasks];
      void send({
        type: 'update-tasks',
        requestId: msg.requestId,
        action: msg.action,
        locked: snap.locked,
        active: allTasks.length > 0,
        tasks: allTasks,
      });
      return;
    }
    if (msg.type === 'sidecar-endpoint-update') {
      if (msg.baseUrl) {
        sidecarEndpoints.set(msg.packId, {
          baseUrl: msg.baseUrl,
          status: msg.status || 'ready',
          updatedAt: new Date().toISOString(),
        });
      } else {
        sidecarEndpoints.delete(msg.packId);
      }
      bootedCtx?.emit?.('phytory/sidecar-endpoint-updated', {
        packId: msg.packId,
        baseUrl: msg.baseUrl ?? null,
        status: msg.status || 'stopped',
      });
      void send({
        type: 'sidecar-endpoint-ack',
        requestId: msg.requestId,
        packId: msg.packId,
        baseUrl: msg.baseUrl ?? null,
        ok: true,
      });
    }
  });

  process.once('disconnect', () => {
    void stop();
  });

  const { ctx } = await applicationPromise;
  bootedCtx = ctx;

  const baseUrl = `${ctx.webServer.protocol}//127.0.0.1:${String(ctx.webServer.port)}`;
  const authenticatedUrl = ctx.connection.authenticatedUrl(baseUrl);
  const hmrLoaded = Boolean(ctx.get('hmr'));
  const loaderHasInternal = Boolean(ctx.get('loader')?.internal);

  await send({
    type: 'ready',
    url: authenticatedUrl,
    baseUrl,
    port: ctx.webServer.port,
    hmrLoaded,
    loaderHasInternal,
    injections: ctx.webServer.collectIndexInjections?.() || [],
  });
}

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
