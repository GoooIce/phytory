/**
 * Dedicated minimal sandboxed preload for the Floating Subtitle Bar BrowserWindow
 * (ADR-0040 §5 / #314).
 *
 * Security boundary:
 * - Exposes ONLY `window.phytorySubtitleBar` with 3 narrow overlay channels.
 * - NEVER exposes main desktop bridge, credentials, wizard secrets, workspace, recovery,
 *   capabilities, permissions, or Runtime Host Approval answering APIs.
 * - Action allowlist validation lives strictly in the main-process single contract
 *   (`normalizeFloatingSubtitleAction`); this sandboxed preload never forks a copy.
 * - CommonJS `.cjs` required under `"type": "module"` sandboxed Electron preloads.
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const OVERLAY_CHANNELS = Object.freeze({
  STATE_PUSH: 'phytory:subtitle-bar-overlay:state',
  READY: 'phytory:subtitle-bar-overlay:ready',
  ACTION: 'phytory:subtitle-bar-overlay:action',
});

contextBridge.exposeInMainWorld('phytorySubtitleBar', Object.freeze({
  onState: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, state) => listener(state);
    ipcRenderer.on(OVERLAY_CHANNELS.STATE_PUSH, wrapped);
    return () => ipcRenderer.removeListener(OVERLAY_CHANNELS.STATE_PUSH, wrapped);
  },
  ready: () => ipcRenderer.invoke(OVERLAY_CHANNELS.READY),
  dispatchAction: (rawAction) => {
    if (!rawAction || typeof rawAction !== 'object' || Array.isArray(rawAction)) {
      return Promise.resolve({ ok: false, error: 'invalid_action' });
    }
    return ipcRenderer.invoke(OVERLAY_CHANNELS.ACTION, rawAction);
  },
}));
