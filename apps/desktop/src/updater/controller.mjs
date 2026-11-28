/**
 * High-level D7 Updater Controller wired into Electron main via extensionHooks.
 * Bridges pure state transitions, HTTPS transport, disk persistence, poll scheduling,
 * and DesktopHostSupervisor Safe Window IPC.
 */
import { createPollScheduler } from './coordinator.mjs';
import {
  appendUpdateTrace,
  clearUpdateCache,
  clearUpdateIntent,
  loadUpdateIntent,
  loadUpdatePrefs,
  saveUpdateIntent,
  saveUpdatePrefs,
} from './persistence.mjs';
import {
  ERROR_CODES,
  appendTrace,
  applyManifestCheckResult,
  cancelSafeWindowUpdate,
  createInitialUpdaterState,
  evaluateBootIntent,
  handleExplicitQuitInSafeWindow,
  onBootFailure,
  onBootReady,
  onTaskEvent,
  requestInstallUpdate,
  switchUpdateChannel,
  validateAllowedPageUrl,
} from './state-machine.mjs';
import {
  downloadPayloadWithFallback,
  fetchManifestWithFallback,
  fetchStaticPolicy,
  loadMirrorsConfig,
} from './transport.mjs';

function defaultSigningModeFor(platform, env = process.env) {
  if (platform === 'darwin') {
    return env.PHYTORY_UNSIGNED === '1' ? 'mac-adhoc' : 'mac-notarized';
  }
  if (platform === 'win32') {
    return env.SIGNPATH_ENABLED === 'true' ? 'win-signpath' : 'win-unsigned';
  }
  return 'win-unsigned';
}

function publicStateSnapshot(state) {
  return {
    currentVersion: state.currentVersion,
    channel: state.channel,
    platform: state.platform,
    signingMode: state.signingMode,
    safeMode: state.safeMode,
    allowDowngrade: state.allowDowngrade,
    autoDownload: state.autoDownload,
    autoInstallOnAppQuit: state.autoInstallOnAppQuit,
    detectUpdateChannel: state.detectUpdateChannel,
    phase: state.phase,
    candidate: state.candidate ? { ...state.candidate } : null,
    downloadedPath: state.downloadedPath,
    progressPct: state.progressPct,
    hostTasksLocked: state.hostTasksLocked,
    activeTasks: state.activeTasks.map((t) => ({ ...t })),
    dirtyDrafts: state.dirtyDrafts,
    updateIntent: state.updateIntent ? { ...state.updateIntent } : null,
    lastFailedUpdateVersion: state.lastFailedUpdateVersion,
    suppressedAutoCheckVersion: state.suppressedAutoCheckVersion,
    recoveryWindow: state.recoveryWindow ? { ...state.recoveryWindow } : null,
    bannerNotice: state.bannerNotice ? { ...state.bannerNotice } : null,
    policyBanner: { ...state.policyBanner },
    localDataAccessible: state.localDataAccessible,
    lastErrorCode: state.lastErrorCode,
    lastTransitionSummary: state.lastTransitionSummary,
  };
}

export function createUpdaterController({
  platform = process.platform,
  arch = process.arch,
  signingMode = defaultSigningModeFor(platform),
  defaultChannel = 'stable',
  mirrorsConfigPath = undefined,
  sources: customSources = null,
  policyUrl: customPolicyUrl = undefined,
  allowedPageOrigins: customAllowedOrigins = null,
  allowLoopbackTest = false,
  preferDifferential = true,
  requestTimeoutMs = 10_000,
  bootHealthTimeoutMs = 30_000,
  pollSchedule = {},
  enablePolling = true,
  openExternal = null,
  onInstallHandoff = null,
  onStateChanged = null,
  now = () => new Date(),
} = {}) {
  const mirrorCfg = loadMirrorsConfig({
    configPath: mirrorsConfigPath,
    platform,
    arch,
  });
  const sources = customSources || mirrorCfg.sources;
  const officialSource = sources.find((s) => s.tier === 'official') || sources[0];
  const policyUrl = customPolicyUrl !== undefined ? customPolicyUrl : mirrorCfg.official.policyUrl;
  const allowedPageOrigins = customAllowedOrigins || mirrorCfg.allowedPageOrigins;

  let dirs = null;
  let state = createInitialUpdaterState({
    currentVersion: '0.1.0',
    channel: defaultChannel,
    platform,
    signingMode,
  });
  let persistedTraceCursor = 0;
  let hostSupervisor = null;
  let hostDetach = null;
  let bootHealthTimer = null;
  let lastFlushDirtyDrafts = null;
  let disposed = false;
  let taskOpChain = Promise.resolve();
  const listeners = new Set();
  if (typeof onStateChanged === 'function') listeners.add(onStateChanged);

  const nowIso = () => now().toISOString();

  function emitState() {
    const snap = publicStateSnapshot(state);
    for (const listener of listeners) {
      try {
        listener(snap);
      } catch {
        /* ignore subscriber failures */
      }
    }
    return snap;
  }

  async function flushNewTraces() {
    if (!dirs?.updateTraceFile) return;
    if (persistedTraceCursor > state.trace.length) {
      persistedTraceCursor = state.trace.length;
    }
    const pending = state.trace.slice(persistedTraceCursor);
    if (pending.length === 0) return;
    persistedTraceCursor = state.trace.length;
    await appendUpdateTrace(dirs.updateTraceFile, pending);
  }

  async function syncIntentDisk(prevIntent, nextIntent) {
    if (!dirs?.updateIntentFile) return;
    if (nextIntent) {
      await saveUpdateIntent(dirs.updateIntentFile, nextIntent);
    } else if (prevIntent) {
      await clearUpdateIntent(dirs.updateIntentFile);
    }
  }

  async function syncPrefsDisk(prevState, nextState) {
    if (!dirs?.updatePrefsFile) return;
    if (
      prevState.channel !== nextState.channel ||
      prevState.lastFailedUpdateVersion !== nextState.lastFailedUpdateVersion
    ) {
      await saveUpdatePrefs(dirs.updatePrefsFile, {
        channel: nextState.channel,
        lastFailedUpdateVersion: nextState.lastFailedUpdateVersion,
        updatedAt: nowIso(),
      });
    }
  }

  function clearBootTimer() {
    if (bootHealthTimer) {
      clearTimeout(bootHealthTimer);
      bootHealthTimer = null;
    }
  }

  function detachHost() {
    if (hostDetach) {
      hostDetach();
      hostDetach = null;
    }
    hostSupervisor = null;
  }

  async function safeHostUpdateTasks(action) {
    if (!hostSupervisor?.isRunning || typeof hostSupervisor.updateTasks !== 'function') {
      return null;
    }
    try {
      return await hostSupervisor.updateTasks(action);
    } catch {
      return null;
    }
  }

  async function executeLockedFlushAndInstall({ strategy = 'auto', flushDirtyDrafts = lastFlushDirtyDrafts } = {}) {
    if (state.signingMode === 'mac-adhoc') {
      state = requestInstallUpdate(state, { strategy, nowIso });
      await flushNewTraces();
      return emitState();
    }

    await safeHostUpdateTasks('lock');
    let flushOk = true;
    if (typeof flushDirtyDrafts === 'function') {
      try {
        const res = await flushDirtyDrafts();
        flushOk = res === true || (res && typeof res === 'object' && res.ok !== false);
      } catch {
        flushOk = false;
      }
    }

    const prev = state;
    state = requestInstallUpdate(state, {
      strategy,
      flushDirtyDraftsOk: flushOk,
      nowIso,
    });

    if (!flushOk) {
      await safeHostUpdateTasks('unlock');
      await flushNewTraces();
      return emitState();
    }

    await syncIntentDisk(prev.updateIntent, state.updateIntent);
    await flushNewTraces();
    const snap = emitState();
    if (state.phase === 'installing' && typeof onInstallHandoff === 'function') {
      await onInstallHandoff({
        state: snap,
        intent: snap.updateIntent,
        downloadedPath: snap.downloadedPath,
      });
    }
    return snap;
  }

  const scheduler = createPollScheduler({
    initialDelayMs: pollSchedule.initialDelayMs,
    baseIntervalMs: pollSchedule.baseIntervalMs,
    maxBackoffMs: pollSchedule.maxBackoffMs,
    jitterRatio: pollSchedule.jitterRatio,
    random: pollSchedule.random,
    onPoll: async () => {
      if (disposed) return true;
      if (['downloading', 'verifying', 'queued_safe_window', 'installing'].includes(state.phase)) {
        return true;
      }
      const res = await controller.check({ manual: false });
      return res.lastErrorCode === null;
    },
  });

  const controller = {
    async evaluateBoot({ dirs: nextDirs, appVersion, safeMode = false }) {
      dirs = nextDirs;
      persistedTraceCursor = 0;
      const prefs = await loadUpdatePrefs(dirs?.updatePrefsFile, defaultChannel);
      const intent = await loadUpdateIntent(dirs?.updateIntentFile);

      const initial = createInitialUpdaterState({
        currentVersion: appVersion,
        channel: prefs.channel,
        platform,
        signingMode,
        safeMode: Boolean(safeMode),
        lastFailedUpdateVersion: prefs.lastFailedUpdateVersion,
        updateIntent: intent,
      });
      state = evaluateBootIntent(initial, { nowIso });
      persistedTraceCursor = 0;

      if (state.updateIntent) {
        await saveUpdateIntent(dirs?.updateIntentFile, state.updateIntent);
      } else if (intent) {
        await clearUpdateIntent(dirs?.updateIntentFile);
      }
      if (initial.lastFailedUpdateVersion !== state.lastFailedUpdateVersion) {
        await saveUpdatePrefs(dirs?.updatePrefsFile, {
          channel: state.channel,
          lastFailedUpdateVersion: state.lastFailedUpdateVersion,
          updatedAt: nowIso(),
        });
      }
      await flushNewTraces();

      clearBootTimer();
      if (state.updateIntent?.status === 'verifying_boot' && bootHealthTimeoutMs > 0) {
        bootHealthTimer = setTimeout(() => {
          void controller.onHostBootFailure('timeout_30s');
        }, bootHealthTimeoutMs);
        bootHealthTimer.unref?.();
      }
      return emitState();
    },

    attachHostSupervisor(nextSupervisor) {
      detachHost();
      if (!nextSupervisor) return;
      hostSupervisor = nextSupervisor;

      const onTask = (msg) => {
        if (!msg || typeof msg !== 'object') return;
        const prevPhase = state.phase;
        if (msg.event === 'completed' && prevPhase === 'queued_safe_window') {
          const remaining = state.activeTasks.filter((t) => t.id !== msg.taskId);
          if (remaining.length === 0) {
            state = { ...state, activeTasks: [] };
            emitState();
            taskOpChain = taskOpChain.then(() => executeLockedFlushAndInstall({ strategy: 'auto' }));
            return;
          }
        }
        state = onTaskEvent(state, {
          taskId: msg.taskId,
          kind: msg.kind,
          label: msg.label,
          event: msg.event,
          flushDirtyDraftsOk: true,
          nowIso,
        });
        const needUnlock = prevPhase === 'queued_safe_window' && state.phase === 'ready' && !state.hostTasksLocked;
        emitState();
        taskOpChain = taskOpChain.then(async () => {
          if (needUnlock) {
            await safeHostUpdateTasks('unlock');
          }
          await flushNewTraces();
        });
      };

      const onFatal = (err) => {
        if (state.updateIntent?.status === 'verifying_boot') {
          const reason = err instanceof Error ? err.message : 'host_fatal';
          void controller.onHostBootFailure(reason);
        }
      };

      nextSupervisor.on('task-event', onTask);
      nextSupervisor.on('fatal', onFatal);
      hostDetach = () => {
        nextSupervisor.off?.('task-event', onTask);
        nextSupervisor.off?.('fatal', onFatal);
        nextSupervisor.removeListener?.('task-event', onTask);
        nextSupervisor.removeListener?.('fatal', onFatal);
      };
    },

    async onHostReady() {
      clearBootTimer();
      const prev = state;
      state = onBootReady(state, { nowIso });
      await syncIntentDisk(prev.updateIntent, state.updateIntent);
      await syncPrefsDisk(prev, state);
      await flushNewTraces();
      if (enablePolling && !disposed) {
        scheduler.start();
      }
      return emitState();
    },

    async onHostBootFailure(reason = 'timeout_30s') {
      clearBootTimer();
      const prev = state;
      state = onBootFailure(state, { reason, nowIso });
      await syncIntentDisk(prev.updateIntent, state.updateIntent);
      await syncPrefsDisk(prev, state);
      await flushNewTraces();
      return emitState();
    },

    isInSafeWindow() {
      return state.phase === 'queued_safe_window';
    },

    async openWhitelistedUrl(rawUrl) {
      const safe = validateAllowedPageUrl(rawUrl, allowedPageOrigins, { allowLoopbackTest });
      if (!safe) {
        state = {
          ...state,
          trace: appendTrace(state, 'external_url_rejected', {
            errorCode: ERROR_CODES.ERR_POLICY_URL_REJECTED,
            ts: nowIso(),
          }),
        };
        await flushNewTraces();
        emitState();
        return false;
      }
      if (typeof openExternal === 'function') {
        await openExternal(safe);
      }
      return true;
    },

    getState() {
      return publicStateSnapshot(state);
    },

    async check({ manual = false } = {}) {
      if (['downloading', 'verifying', 'queued_safe_window', 'installing'].includes(state.phase)) {
        return emitState();
      }
      state = {
        ...state,
        phase: 'checking',
        lastErrorCode: null,
      };
      emitState();

      const [mf, policyRes] = await Promise.all([
        fetchManifestWithFallback({
          sources,
          channel: state.channel,
          platform: state.platform,
          signingMode: state.signingMode,
          timeoutMs: requestTimeoutMs,
          allowLoopbackTest,
        }),
        fetchStaticPolicy({
          policyUrl,
          currentVersion: state.currentVersion,
          allowedPageOrigins,
          lastFailedUpdateVersion: state.lastFailedUpdateVersion,
          timeoutMs: requestTimeoutMs,
          allowLoopbackTest,
        }),
      ]);

      state = { ...state, policyBanner: policyRes.result };
      if (policyRes.result.urlRejected) {
        state = {
          ...state,
          trace: appendTrace(state, 'policy_url_rejected', {
            errorCode: ERROR_CODES.ERR_POLICY_URL_REJECTED,
            ts: nowIso(),
          }),
        };
      }

      if (!mf.ok) {
        state = {
          ...state,
          phase: manual ? 'error' : 'idle',
          lastErrorCode: mf.errorCode,
          lastTransitionSummary: manual
            ? `手动检查更新失败（${mf.errorCode}）`
            : `后台检查更新失败（${mf.errorCode}，已静默）`,
          trace: appendTrace(state, 'check_failed', {
            errorCode: mf.errorCode,
            ts: nowIso(),
          }),
        };
      } else {
        state = applyManifestCheckResult(state, {
          manifest: mf.manifest,
          sourceTier: mf.source.tier,
          manual,
          nowIso,
        });
      }

      await flushNewTraces();
      return emitState();
    },

    async download() {
      if (state.phase !== 'available' || !state.candidate) {
        return emitState();
      }
      state = {
        ...state,
        phase: 'downloading',
        progressPct: 0,
        lastErrorCode: null,
      };
      emitState();

      const manifest = {
        version: state.candidate.version,
        sha512: state.candidate.sha512,
        size: state.candidate.size,
        path: state.candidate.officialPayloadUrl,
        files: [{ url: state.candidate.officialPayloadUrl, sha512: state.candidate.sha512 }],
      };

      const dl = await downloadPayloadWithFallback({
        manifest,
        officialFeedBaseUrl: officialSource.feedBaseUrl,
        sources,
        cacheDir: dirs?.cacheDir || '/tmp/phytory-updater-cache',
        preferDifferential,
        timeoutMs: requestTimeoutMs,
        allowLoopbackTest,
        onProgress: ({ progressPct, sourceTier }) => {
          state = {
            ...state,
            phase: progressPct >= 75 ? 'verifying' : 'downloading',
            progressPct,
            candidate: state.candidate ? { ...state.candidate, downloadSourceTier: sourceTier } : null,
          };
          emitState();
        },
      });

      if (!dl.ok) {
        state = {
          ...state,
          phase: 'error',
          progressPct: 0,
          lastErrorCode: dl.errorCode,
          lastTransitionSummary: `更新下载或校验失败（${dl.errorCode}）`,
          trace: appendTrace(state, 'download_failed', {
            errorCode: dl.errorCode,
            ts: nowIso(),
          }),
        };
        await flushNewTraces();
        return emitState();
      }

      state = {
        ...state,
        phase: 'ready',
        downloadedPath: dl.filePath,
        progressPct: 100,
        candidate: {
          ...state.candidate,
          downloadSourceTier: dl.source.tier,
          differentialUsed: dl.differentialUsed,
        },
        lastErrorCode: null,
        lastTransitionSummary: `v${state.candidate.version} 下载并校验 SHA-512 通过（来源：${dl.source.tier}）`,
        trace: appendTrace(state, dl.blockmapFallback ? 'download_blockmap_fallback' : 'download_ready', {
          sourceTier: dl.source.tier,
          progressPct: 100,
          errorCode: dl.blockmapFallback ? ERROR_CODES.ERR_BLOCKMAP_FALLBACK_FULL : null,
          ts: nowIso(),
        }),
      };
      await flushNewTraces();
      return emitState();
    },

    async requestInstall(options = {}, { flushDirtyDrafts } = {}) {
      await taskOpChain;
      if (typeof flushDirtyDrafts === 'function') {
        lastFlushDirtyDrafts = flushDirtyDrafts;
      }
      if ((state.phase !== 'ready' && state.phase !== 'queued_safe_window') || !state.candidate) {
        return emitState();
      }
      if (state.signingMode === 'mac-adhoc') {
        state = requestInstallUpdate(state, { strategy: options?.strategy, nowIso });
        await flushNewTraces();
        return emitState();
      }

      const inspectRes = await safeHostUpdateTasks('inspect');
      if (inspectRes && Array.isArray(inspectRes.tasks)) {
        state = { ...state, activeTasks: inspectRes.tasks.map((t) => ({ ...t })) };
      }

      const runningTasks = state.activeTasks.filter(
        (t) => t.status === 'running' || t.status === 'awaiting_approval',
      );
      if (runningTasks.length > 0 && options?.strategy !== 'abort_and_install') {
        await safeHostUpdateTasks('lock');
        state = requestInstallUpdate(state, {
          strategy: options?.strategy || 'wait_safe_window',
          nowIso,
        });
        await flushNewTraces();
        return emitState();
      }

      return executeLockedFlushAndInstall({
        strategy: options?.strategy || 'auto',
        flushDirtyDrafts: flushDirtyDrafts || lastFlushDirtyDrafts,
      });
    },

    async cancelSafeWindow() {
      await taskOpChain;
      if (state.phase !== 'queued_safe_window') {
        return emitState();
      }
      await safeHostUpdateTasks('unlock');
      state = cancelSafeWindowUpdate(state, { nowIso });
      await flushNewTraces();
      return emitState();
    },

    async switchChannel(channelArg) {
      const nextChannel = typeof channelArg === 'string' ? channelArg : channelArg?.channel;
      const prev = state;
      state = switchUpdateChannel(state, nextChannel, { nowIso });
      if (prev.channel !== state.channel) {
        await clearUpdateCache(dirs?.cacheDir);
        await syncPrefsDisk(prev, state);
      }
      await flushNewTraces();
      return emitState();
    },

    async respondExplicitQuit(choiceArg, { flushDirtyDrafts } = {}) {
      await taskOpChain;
      if (typeof flushDirtyDrafts === 'function') {
        lastFlushDirtyDrafts = flushDirtyDrafts;
      }
      const choice = typeof choiceArg === 'string' ? choiceArg : choiceArg?.choice;
      if (state.phase !== 'queued_safe_window') {
        return emitState();
      }
      if (choice === 'keep_waiting') {
        state = handleExplicitQuitInSafeWindow(state, 'keep_waiting', { nowIso });
        return emitState();
      }
      if (choice === 'abort_and_quit_only') {
        const prev = state;
        await safeHostUpdateTasks('unlock');
        state = handleExplicitQuitInSafeWindow(state, 'abort_and_quit_only', { nowIso });
        await syncIntentDisk(prev.updateIntent, null);
        await clearUpdateIntent(dirs?.updateIntentFile);
        await flushNewTraces();
        return emitState();
      }
      if (choice === 'abort_and_install') {
        state = { ...state, phase: 'ready' };
        return executeLockedFlushAndInstall({
          strategy: 'abort_and_install',
          flushDirtyDrafts: flushDirtyDrafts || lastFlushDirtyDrafts,
        });
      }
      return emitState();
    },

    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    dispose() {
      disposed = true;
      clearBootTimer();
      scheduler.stop();
      detachHost();
      listeners.clear();
    },
  };

  return controller;
}
