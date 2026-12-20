/**
 * Dedicated minimal sandboxed preload for the Screen Ink Overlay BrowserWindow (ADR-0040 §4 / #313).
 *
 * Security boundary:
 * - Exposes ONLY `window.phytoryScreenInkOverlay` with 4 narrow Screen Ink overlay channels.
 * - NEVER exposes credentials, wizard secrets, workspace, recovery, capabilities, or menu APIs.
 * - CommonJS `.cjs` required under `"type": "module"` sandboxed Electron preloads.
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const OVERLAY_CHANNELS = Object.freeze({
  STATE_PUSH: 'phytory:screen-ink-overlay:state',
  READY: 'phytory:screen-ink-overlay:ready',
  CANCEL: 'phytory:screen-ink-overlay:cancel',
  SUBMIT: 'phytory:screen-ink-overlay:submit',
});

contextBridge.exposeInMainWorld('phytoryScreenInkOverlay', Object.freeze({
  onState: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, state) => listener(state);
    ipcRenderer.on(OVERLAY_CHANNELS.STATE_PUSH, wrapped);
    return () => ipcRenderer.removeListener(OVERLAY_CHANNELS.STATE_PUSH, wrapped);
  },
  ready: () => ipcRenderer.invoke(OVERLAY_CHANNELS.READY),
  cancel: (reason) => ipcRenderer.invoke(OVERLAY_CHANNELS.CANCEL, typeof reason === 'string' ? reason : 'cancel'),
  submit: (payload) => ipcRenderer.invoke(OVERLAY_CHANNELS.SUBMIT, payload),
}));
