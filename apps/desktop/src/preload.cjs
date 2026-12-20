/**
 * Sandboxed Electron preload bridge exposing narrow `window.phytoryDesktop` APIs
 * (CommonJS .cjs required under "type": "module" packages).
 */
'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const CHANNELS = {
  APP_INFO: 'phytory:app:info',
  RELEASE_INFO: 'phytory:release:info',
  RELEASE_OPEN_PAGE: 'phytory:release:open-page',
  RUNTIME_PYTHON_INFO: 'phytory:runtime:python-info',
  CREDENTIALS_DESCRIBE: 'phytory:credentials:describe',
  CREDENTIALS_SET: 'phytory:credentials:set',
  CREDENTIALS_UNSET: 'phytory:credentials:unset',
  RECOVERY_STATUS: 'phytory:recovery:status',
  RECOVERY_QUARANTINE_AND_RESTORE: 'phytory:recovery:quarantine-and-restore',
  RECOVERY_OPEN_BACKUP_DIR: 'phytory:recovery:open-backup-dir',
  RECOVERY_RESTART_SAFE_MODE: 'phytory:recovery:restart-safe-mode',
  WORKSPACE_OPEN_PATH: 'phytory:workspace:open-path',
  WORKSPACE_RESOLVE_DROPPED_PATH: 'phytory:workspace:resolve-dropped-path',
  WIZARD_WRITE_SECRET: 'phytory:wizard:write-secret',
  WIZARD_PROBE_KEYS: 'phytory:wizard:probe-keys',
  WIZARD_OPEN_EXTERNAL_URL: 'phytory:wizard:open-external-url',
  MENU_COMMAND: 'phytory:menu:command',
  MENU_SYNC_STATE: 'phytory:menu:sync-state',
  MENU_FALLBACK_EDIT_ACTION: 'phytory:menu:fallback-edit-action',
  CAPABILITIES_GET: 'phytory:capabilities:get',
  CAPABILITIES_UPDATE: 'phytory:capabilities:update',
  CAPABILITIES_PAUSE_ALL: 'phytory:capabilities:pause-all',
  CAPABILITIES_ON_CHANGE: 'phytory:capabilities:on-change',
  PERMISSIONS_MEDIA_STATUS: 'phytory:permissions:media-status',
  PERMISSIONS_OPEN_SYSTEM_SETTINGS: 'phytory:permissions:open-system-settings',
  SUBTITLE_BAR_SYNC: 'phytory:subtitle-bar:sync',
  SUBTITLE_BAR_ON_EVENT: 'phytory:subtitle-bar:on-event',
  SCREEN_INK_DISPATCH: 'phytory:screen-ink:dispatch',
  SCREEN_INK_ON_EVENT: 'phytory:screen-ink:on-event',
};

const ALLOWED_MENU_COMMANDS = new Set([
  'new-canvas',
  'new-session',
  'import-reference-sources',
  'export-canvas-json',
  'export-canvas-html',
  'open-settings',
  'undo',
  'redo',
  'quick-search',
  'toggle-sidebar',
  'switch-canvas-mode',
  'switch-session-mode',
  'fit-canvas-view',
  'toggle-voice-listening',
  'start-screen-ink',
  'pause-all-perception',
]);

function subscribe(channel, listener) {
  if (typeof listener !== 'function') return () => {};
  const wrapped = (_event, payload) => listener(payload);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

contextBridge.exposeInMainWorld('phytoryDesktop', Object.freeze({
  appInfo: () => ipcRenderer.invoke(CHANNELS.APP_INFO),
  releaseInfo: Object.freeze({
    get: async () => Object.freeze(await ipcRenderer.invoke(CHANNELS.RELEASE_INFO)),
    openReleasesPage: () => ipcRenderer.invoke(CHANNELS.RELEASE_OPEN_PAGE, 'https://github.com/GoooIce/phytory/releases'),
  }),
  runtime: Object.freeze({
    pythonInfo: () => ipcRenderer.invoke(CHANNELS.RUNTIME_PYTHON_INFO),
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
    resolveDroppedPath: (file, scope) => {
      if (!file || typeof file !== 'object' || typeof webUtils?.getPathForFile !== 'function') {
        return Promise.resolve({ ok: false, insideWorkspace: false });
      }
      let targetPath = '';
      try {
        targetPath = webUtils.getPathForFile(file);
      } catch {
        return Promise.resolve({ ok: false, insideWorkspace: false });
      }
      if (typeof targetPath !== 'string' || !targetPath.trim()) {
        return Promise.resolve({ ok: false, insideWorkspace: false });
      }
      const options = scope && typeof scope === 'object' && !Array.isArray(scope) ? scope : {};
      return ipcRenderer.invoke(CHANNELS.WORKSPACE_RESOLVE_DROPPED_PATH, {
        targetPath: targetPath.trim(),
        ...(typeof options.workspaceId === 'string' && options.workspaceId.trim() ? { workspaceId: options.workspaceId.trim() } : {}),
        ...(typeof options.workspaceRoot === 'string' && options.workspaceRoot.trim() ? { workspaceRoot: options.workspaceRoot.trim() } : {}),
      });
    },
  }),
  wizard: Object.freeze({
    writeSecret: (payload) => ipcRenderer.invoke(CHANNELS.WIZARD_WRITE_SECRET, payload),
    probeKeys: (keys) => ipcRenderer.invoke(CHANNELS.WIZARD_PROBE_KEYS, keys),
    openExternalUrl: (url) => ipcRenderer.invoke(CHANNELS.WIZARD_OPEN_EXTERNAL_URL, url),
  }),
  menu: Object.freeze({
    onCommand: (listener) => {
      if (typeof listener !== 'function') return () => {};
      return subscribe(CHANNELS.MENU_COMMAND, (commandId) => {
        if (typeof commandId === 'string' && ALLOWED_MENU_COMMANDS.has(commandId)) {
          listener(commandId);
        }
      });
    },
    syncState: (state) => ipcRenderer.invoke(CHANNELS.MENU_SYNC_STATE, state),
    fallbackEditAction: (action) => ipcRenderer.invoke(CHANNELS.MENU_FALLBACK_EDIT_ACTION, action),
  }),
  capabilities: Object.freeze({
    get: () => ipcRenderer.invoke(CHANNELS.CAPABILITIES_GET),
    update: (patch) => ipcRenderer.invoke(CHANNELS.CAPABILITIES_UPDATE, patch),
    pauseAll: () => ipcRenderer.invoke(CHANNELS.CAPABILITIES_PAUSE_ALL),
    onChange: (listener) => subscribe(CHANNELS.CAPABILITIES_ON_CHANGE, listener),
  }),
  permissions: Object.freeze({
    getMediaStatus: () => ipcRenderer.invoke(CHANNELS.PERMISSIONS_MEDIA_STATUS),
    openSystemSettings: (target, options) => (
      options !== undefined
        ? ipcRenderer.invoke(CHANNELS.PERMISSIONS_OPEN_SYSTEM_SETTINGS, target, options)
        : ipcRenderer.invoke(CHANNELS.PERMISSIONS_OPEN_SYSTEM_SETTINGS, target)
    ),
  }),
  overlays: Object.freeze({
    syncSubtitleBar: (payload) => ipcRenderer.invoke(CHANNELS.SUBTITLE_BAR_SYNC, payload),
    onSubtitleBarEvent: (listener) => subscribe(CHANNELS.SUBTITLE_BAR_ON_EVENT, listener),
    dispatchScreenInk: (payload) => ipcRenderer.invoke(CHANNELS.SCREEN_INK_DISPATCH, payload),
    onScreenInkEvent: (listener) => subscribe(CHANNELS.SCREEN_INK_ON_EVENT, listener),
  }),
}));
