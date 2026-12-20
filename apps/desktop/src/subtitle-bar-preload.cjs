/**
 * Dedicated minimal sandboxed preload for the Floating Subtitle Bar BrowserWindow
 * (ADR-0040 §5 / #314).
 *
 * Security boundary:
 * - Exposes ONLY `window.phytorySubtitleBar` with 3 narrow overlay channels.
 * - NEVER exposes main desktop bridge, credentials, wizard secrets, workspace, recovery,
 *   capabilities, permissions, or Runtime Host Approval answering APIs.
 * - CommonJS `.cjs` required under `"type": "module"` sandboxed Electron preloads.
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const OVERLAY_CHANNELS = Object.freeze({
  STATE_PUSH: 'phytory:subtitle-bar-overlay:state',
  READY: 'phytory:subtitle-bar-overlay:ready',
  ACTION: 'phytory:subtitle-bar-overlay:action',
});

const ALLOWED_ACTION_KINDS = new Set([
  'cancel-countdown',
  'send-now',
  'toggle-submit-mode',
  'mute-voice',
  'override-target-node',
  'override-create-thought',
  'override-create-note',
  'start-screen-ink',
  'focus-main-window',
  'dismiss-notices',
]);

function sanitizeAction(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const kind = typeof raw.kind === 'string' ? raw.kind.trim() : '';
  if (!ALLOWED_ACTION_KINDS.has(kind)) return null;
  if (kind === 'override-target-node') {
    const nodeId = typeof raw.nodeId === 'string' ? raw.nodeId.trim().slice(0, 128) : '';
    if (!nodeId) return null;
    return { kind, nodeId };
  }
  return { kind };
}

contextBridge.exposeInMainWorld('phytorySubtitleBar', Object.freeze({
  onState: (listener) => {
    if (typeof listener !== 'function') return () => {};
    const wrapped = (_event, state) => listener(state);
    ipcRenderer.on(OVERLAY_CHANNELS.STATE_PUSH, wrapped);
    return () => ipcRenderer.removeListener(OVERLAY_CHANNELS.STATE_PUSH, wrapped);
  },
  ready: () => ipcRenderer.invoke(OVERLAY_CHANNELS.READY),
  dispatchAction: (rawAction) => {
    const action = sanitizeAction(rawAction);
    if (!action) {
      return Promise.resolve({ ok: false, error: 'invalid_action' });
    }
    return ipcRenderer.invoke(OVERLAY_CHANNELS.ACTION, action);
  },
}));
