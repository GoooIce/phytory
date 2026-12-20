/**
 * Dedicated minimal sandboxed preload for the macOS Permission Drag Guide BrowserWindow.
 *
 * Security boundary:
 * - Exposes ONLY `window.phytoryPermissionGuide` with narrow overlay channels.
 * - NEVER exposes main desktop bridge, credentials, wizard secrets, workspace, recovery,
 *   capabilities, or Runtime Host Approval answering APIs.
 * - CommonJS `.cjs` required under `"type": "module"` sandboxed Electron preloads.
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const OVERLAY_CHANNELS = Object.freeze({
  STATE_PUSH: 'phytory:permission-guide-overlay:state',
  READY: 'phytory:permission-guide-overlay:ready',
  START_DRAG: 'phytory:permission-guide-overlay:start-drag',
  REVEAL_IN_FINDER: 'phytory:permission-guide-overlay:reveal-in-finder',
  FOCUS_MAIN: 'phytory:permission-guide-overlay:focus-main',
  CLOSE: 'phytory:permission-guide-overlay:close',
});

contextBridge.exposeInMainWorld('phytoryPermissionGuide', Object.freeze({
  onState: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, state) => listener(state);
    ipcRenderer.on(OVERLAY_CHANNELS.STATE_PUSH, wrapped);
    return () => ipcRenderer.removeListener(OVERLAY_CHANNELS.STATE_PUSH, wrapped);
  },
  ready: () => ipcRenderer.invoke(OVERLAY_CHANNELS.READY),
  startDrag: () => {
    ipcRenderer.send(OVERLAY_CHANNELS.START_DRAG);
  },
  revealInFinder: () => ipcRenderer.invoke(OVERLAY_CHANNELS.REVEAL_IN_FINDER),
  focusMainWindow: () => ipcRenderer.invoke(OVERLAY_CHANNELS.FOCUS_MAIN),
  close: () => ipcRenderer.invoke(OVERLAY_CHANNELS.CLOSE),
}));
