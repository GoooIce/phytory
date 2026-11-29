/**
 * Sandboxed Electron preload bridge exposing narrow `window.phytoryDesktop` APIs
 * (CommonJS .cjs required under "type": "module" packages).
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = {
  APP_INFO: 'phytory:app:info',
  RUNTIME_RSCRIPT_STATUS: 'phytory:runtime:rscript-status',
  RUNTIME_SET_RSCRIPT_PATH: 'phytory:runtime:set-rscript-path',
  RUNTIME_REPROBE_RSCRIPT: 'phytory:runtime:reprobe-rscript',
  RUNTIME_PYTHON_INFO: 'phytory:runtime:python-info',
  CREDENTIALS_DESCRIBE: 'phytory:credentials:describe',
  CREDENTIALS_SET: 'phytory:credentials:set',
  CREDENTIALS_UNSET: 'phytory:credentials:unset',
  RECOVERY_STATUS: 'phytory:recovery:status',
  RECOVERY_QUARANTINE_AND_RESTORE: 'phytory:recovery:quarantine-and-restore',
  RECOVERY_OPEN_BACKUP_DIR: 'phytory:recovery:open-backup-dir',
  RECOVERY_RESTART_SAFE_MODE: 'phytory:recovery:restart-safe-mode',
  RECOVERY_OPEN_DOWNLOAD_PAGE: 'phytory:recovery:open-download-page',
  DRAFTS_FLUSH_REQUEST: 'phytory:drafts:flush-request',
  DRAFTS_FLUSH_RESULT: 'phytory:drafts:flush-result',
  DOMAIN_PACKS_LIST: 'phytory:domain-packs:list',
  DOMAIN_PACKS_IMPORT: 'phytory:domain-packs:import',
  DOMAIN_PACKS_CHECK_UPDATE: 'phytory:domain-packs:check-update',
  DOMAIN_PACKS_APPLY_UPDATE: 'phytory:domain-packs:apply-update',
  DOMAIN_PACKS_SET_ENABLED: 'phytory:domain-packs:set-enabled',
  DOMAIN_PACKS_ROLLBACK: 'phytory:domain-packs:rollback',
  DOMAIN_PACKS_BIND_DATASET: 'phytory:domain-packs:bind-dataset',
  DOMAIN_PACKS_RESTART_ENGINE: 'phytory:domain-packs:restart-engine',
  DOMAIN_PACKS_STATUS_CHANGED: 'phytory:domain-packs:status-changed',
  UPDATER_GET_STATE: 'phytory:updater:get-state',
  UPDATER_CHECK: 'phytory:updater:check',
  UPDATER_DOWNLOAD: 'phytory:updater:download',
  UPDATER_REQUEST_INSTALL: 'phytory:updater:request-install',
  UPDATER_CANCEL_SAFE_WINDOW: 'phytory:updater:cancel-safe-window',
  UPDATER_SWITCH_CHANNEL: 'phytory:updater:switch-channel',
  UPDATER_RESPOND_EXPLICIT_QUIT: 'phytory:updater:respond-explicit-quit',
  UPDATER_STATE_CHANGED: 'phytory:updater:state-changed',
  WORKSPACE_OPEN_PATH: 'phytory:workspace:open-path',
  WIZARD_WRITE_SECRET: 'phytory:wizard:write-secret',
  WIZARD_PROBE_KEYS: 'phytory:wizard:probe-keys',
  WIZARD_OPEN_EXTERNAL_URL: 'phytory:wizard:open-external-url',
};

function subscribe(channel, listener) {
  if (typeof listener !== 'function') return () => {};
  const wrapped = (_event, payload) => listener(payload);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

contextBridge.exposeInMainWorld('phytoryDesktop', Object.freeze({
  appInfo: () => ipcRenderer.invoke(CHANNELS.APP_INFO),
  runtime: Object.freeze({
    pythonInfo: () => ipcRenderer.invoke(CHANNELS.RUNTIME_PYTHON_INFO),
    rscriptStatus: () => ipcRenderer.invoke(CHANNELS.RUNTIME_RSCRIPT_STATUS),
    setRscriptPath: (customPath) => ipcRenderer.invoke(CHANNELS.RUNTIME_SET_RSCRIPT_PATH, customPath),
    reprobeRscript: () => ipcRenderer.invoke(CHANNELS.RUNTIME_REPROBE_RSCRIPT),
  }),
  credentials: Object.freeze({
    describe: (ref) => ipcRenderer.invoke(CHANNELS.CREDENTIALS_DESCRIBE, ref),
    set: (ref, value) => ipcRenderer.invoke(CHANNELS.CREDENTIALS_SET, ref, value),
    unset: (ref) => ipcRenderer.invoke(CHANNELS.CREDENTIALS_UNSET, ref),
  }),
  recovery: Object.freeze({
    status: () => ipcRenderer.invoke(CHANNELS.RECOVERY_STATUS),
    quarantineAndRestore: (snapshotId) => ipcRenderer.invoke(CHANNELS.RECOVERY_QUARANTINE_AND_RESTORE, snapshotId),
    openBackupDir: () => ipcRenderer.invoke(CHANNELS.RECOVERY_OPEN_BACKUP_DIR),
    restartSafeMode: () => ipcRenderer.invoke(CHANNELS.RECOVERY_RESTART_SAFE_MODE),
    openDownloadPage: (url) => ipcRenderer.invoke(CHANNELS.RECOVERY_OPEN_DOWNLOAD_PAGE, url),
  }),
  onFlushDirtyDraftsRequest: (handler) => {
    if (typeof handler !== 'function') return () => {};
    const wrapped = async (_event, payload) => {
      const requestId = payload?.requestId;
      try {
        const res = await handler(payload);
        ipcRenderer.send(CHANNELS.DRAFTS_FLUSH_RESULT, {
          requestId,
          ok: res?.ok !== false,
          error: res?.error,
        });
      } catch (error) {
        ipcRenderer.send(CHANNELS.DRAFTS_FLUSH_RESULT, {
          requestId,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };
    ipcRenderer.on(CHANNELS.DRAFTS_FLUSH_REQUEST, wrapped);
    return () => ipcRenderer.removeListener(CHANNELS.DRAFTS_FLUSH_REQUEST, wrapped);
  },
  domainPacks: Object.freeze({
    list: () => ipcRenderer.invoke(CHANNELS.DOMAIN_PACKS_LIST),
    importArchive: (archivePath, confirmed) =>
      ipcRenderer.invoke(CHANNELS.DOMAIN_PACKS_IMPORT, { archivePath, confirmed }),
    checkUpdate: (packId) => ipcRenderer.invoke(CHANNELS.DOMAIN_PACKS_CHECK_UPDATE, { packId }),
    applyUpdate: (packId) => ipcRenderer.invoke(CHANNELS.DOMAIN_PACKS_APPLY_UPDATE, { packId }),
    setEnabled: (packId, enabled) => ipcRenderer.invoke(CHANNELS.DOMAIN_PACKS_SET_ENABLED, { packId, enabled }),
    rollback: (packId) => ipcRenderer.invoke(CHANNELS.DOMAIN_PACKS_ROLLBACK, { packId }),
    bindDataset: (packId, requirementId, directoryPath) =>
      ipcRenderer.invoke(CHANNELS.DOMAIN_PACKS_BIND_DATASET, { packId, requirementId, directoryPath }),
    restartEngine: () => ipcRenderer.invoke(CHANNELS.DOMAIN_PACKS_RESTART_ENGINE),
    onStatusChanged: (listener) => subscribe(CHANNELS.DOMAIN_PACKS_STATUS_CHANGED, listener),
  }),
  updater: Object.freeze({
    getState: () => ipcRenderer.invoke(CHANNELS.UPDATER_GET_STATE),
    check: (options) => ipcRenderer.invoke(CHANNELS.UPDATER_CHECK, options),
    download: () => ipcRenderer.invoke(CHANNELS.UPDATER_DOWNLOAD),
    requestInstall: (options) => ipcRenderer.invoke(CHANNELS.UPDATER_REQUEST_INSTALL, options),
    cancelSafeWindow: () => ipcRenderer.invoke(CHANNELS.UPDATER_CANCEL_SAFE_WINDOW),
    switchChannel: (channel) => ipcRenderer.invoke(CHANNELS.UPDATER_SWITCH_CHANNEL, channel),
    respondExplicitQuit: (choice) => ipcRenderer.invoke(CHANNELS.UPDATER_RESPOND_EXPLICIT_QUIT, choice),
    onStateChanged: (listener) => subscribe(CHANNELS.UPDATER_STATE_CHANGED, listener),
  }),
  workspace: Object.freeze({
    openPath: (targetOrPayload, options) => {
      if (targetOrPayload && typeof targetOrPayload === 'object' && !Array.isArray(targetOrPayload)) {
        return ipcRenderer.invoke(CHANNELS.WORKSPACE_OPEN_PATH, targetOrPayload);
      }
      return ipcRenderer.invoke(CHANNELS.WORKSPACE_OPEN_PATH, {
        targetPath: targetOrPayload,
        ...(options && typeof options === 'object' && !Array.isArray(options) ? options : {}),
      });
    },
  }),
  wizard: Object.freeze({
    writeSecret: (payload) => ipcRenderer.invoke(CHANNELS.WIZARD_WRITE_SECRET, payload),
    probeKeys: (keys) => ipcRenderer.invoke(CHANNELS.WIZARD_PROBE_KEYS, keys),
    openExternalUrl: (url) => ipcRenderer.invoke(CHANNELS.WIZARD_OPEN_EXTERNAL_URL, url),
  }),
}));
