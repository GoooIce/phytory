/**
 * Cross-platform On-Demand Focus-Free Floating Subtitle Bar Contract (ADR-0040 §5 / #314).
 *
 * Pure isomorphic ESM module defining:
 * - Isolated overlay IPC channels strictly disjoint from main-window preload channels
 * - Authoritative visibility state machine (`evaluateFloatingSubtitleVisibility`):
 *   ONLY visible when Live Voice Listening is actively enabled & running (not `safeMode`,
 *   on `'app'` surface, not capturing Screen Ink) AND the main window is unfocused or hidden;
 *   Timeline Memory alone (with or without CUA) NEVER spawns or displays a floating window.
 * - Strict allowlisted action codec (`FLOATING_SUBTITLE_ACTION_KINDS`) structurally
 *   incapable of verbal/remote Runtime Host Approval answering.
 * - Sanitized state sync payload & multi-monitor bottom-centered workArea geometry helpers.
 */

export const FLOATING_SUBTITLE_URL = 'phytory-app://shell/subtitle-bar.html';
export const FLOATING_SUBTITLE_PATHNAME = '/subtitle-bar.html';

/**
 * Isolated Floating Subtitle Bar overlay BrowserWindow IPC channels.
 * Never merged into main-window `DESKTOP_PRELOAD_CHANNELS` and never paired with `preload.cjs`.
 */
export const FLOATING_SUBTITLE_OVERLAY_CHANNELS = Object.freeze({
  STATE_PUSH: 'phytory:subtitle-bar-overlay:state',
  READY: 'phytory:subtitle-bar-overlay:ready',
  ACTION: 'phytory:subtitle-bar-overlay:action',
});

/**
 * Strict allowlist of user-initiated actions emitted from the floating subtitle bar.
 * Deliberately omits any Runtime Host Approval confirm/allow/answer action (ADR-0040 §1).
 */
export const FLOATING_SUBTITLE_ACTION_KINDS = Object.freeze([
  'cancel-countdown',
  'send-now',
  'toggle-submit-mode',
  'mute-voice',
  'switch-session',
  'override-target-node',
  'override-create-thought',
  'override-create-note',
  'start-screen-ink',
  'focus-main-window',
  'dismiss-notices',
]);

export const FLOATING_SUBTITLE_THEMES = Object.freeze([
  'archival-light',
  'precision-dark',
  'command-dark',
]);

export const FLOATING_SUBTITLE_DEFAULT_WIDTH = 608;
export const FLOATING_SUBTITLE_MIN_WIDTH = 340;
export const FLOATING_SUBTITLE_MIN_HEIGHT = 76;
export const FLOATING_SUBTITLE_MAX_HEIGHT = 276;
export const FLOATING_SUBTITLE_MARGIN_BOTTOM = 20;
export const FLOATING_SUBTITLE_MARGIN_X = 8;

const ACTION_KIND_SET = new Set(FLOATING_SUBTITLE_ACTION_KINDS);
const THEME_SET = new Set(FLOATING_SUBTITLE_THEMES);
const VALID_PHASES = new Set(['idle', 'listening_partial', 'routing', 'countdown_pending', 'executing']);
const VALID_MODES = new Set(['session', 'canvas']);
const VALID_SUBMIT_MODES = new Set(['auto-countdown', 'draft-only']);

const MAX_SHORT_TEXT = 160;
const MAX_CAPTION_TEXT = 420;
const MAX_CANVAS_TARGETS = 24;
const MAX_SESSION_TARGETS = 24;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value, fallback = null) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(value, min), max);
}

function sanitizeText(value, maxChars = MAX_SHORT_TEXT) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\0\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxChars);
}

export function normalizeFloatingSubtitleTheme(raw) {
  if (typeof raw === 'string' && THEME_SET.has(raw.trim())) {
    return raw.trim();
  }
  return 'archival-light';
}

export function normalizeFloatingSubtitleLocale(raw) {
  return raw === 'en' ? 'en' : 'zh';
}

/**
 * Authoritative ADR-0040 §5 visibility truth table for the focus-free floating subtitle bar.
 *
 * Returns `{ visible: true, reason }` ONLY when ALL conditions hold:
 *   1. `!safeMode`
 *   2. `surface === 'app'`
 *   3. `voiceCapabilityEnabled === true` (Timeline Memory / CUA alone NEVER enable it)
 *   4. `voiceListeningActive === true`
 *   5. `!screenInkCapturing` (temporarily yields while user draws on Screen Ink so bar isn't baked into screenshot)
 *   6. `!mainWindowFocused || !mainWindowVisible` (main window unfocused or hidden; focused main window uses InlineVoiceBar)
 */
export function evaluateFloatingSubtitleVisibility({
  safeMode = false,
  surface = 'app',
  voiceCapabilityEnabled = false,
  voiceListeningActive = false,
  mainWindowFocused = true,
  mainWindowVisible = true,
  screenInkCapturing = false,
  timelineMemoryEnabled = false,
  cuaEnabled = false,
} = {}) {
  void cuaEnabled;
  if (safeMode === true) {
    return Object.freeze({ visible: false, reason: 'safe-mode' });
  }
  if (surface !== 'app') {
    return Object.freeze({ visible: false, reason: 'non-app-surface' });
  }
  if (voiceCapabilityEnabled !== true) {
    return Object.freeze({
      visible: false,
      reason: timelineMemoryEnabled === true ? 'timeline-only-no-floating-bar' : 'voice-capability-off',
    });
  }
  if (voiceListeningActive !== true) {
    return Object.freeze({ visible: false, reason: 'voice-not-listening' });
  }
  if (screenInkCapturing === true) {
    return Object.freeze({ visible: false, reason: 'screen-ink-capturing' });
  }
  if (mainWindowVisible === true && mainWindowFocused === true) {
    return Object.freeze({ visible: false, reason: 'main-window-focused' });
  }
  return Object.freeze({
    visible: true,
    reason: mainWindowVisible === true ? 'main-window-blurred' : 'main-window-hidden',
  });
}

function normalizeCountdownAction(raw) {
  if (!isPlainObject(raw)) return null;
  const kind = sanitizeText(raw.kind, 64);
  const label = sanitizeText(raw.label, 120);
  const text = sanitizeText(raw.text, MAX_CAPTION_TEXT);
  if (!kind && !label && !text) return null;
  const id = sanitizeText(raw.id, 64) || 'countdown';
  const targetLabel = sanitizeText(raw.targetLabel, 120) || null;
  const targetNodeId = sanitizeText(raw.targetNodeId, 128) || null;
  return Object.freeze({
    id,
    kind: kind || 'session_submit',
    label: label || kind || 'Submit',
    targetLabel,
    targetNodeId,
    text,
    highImpact: Boolean(raw.highImpact),
  });
}

function normalizeApprovalBlocked(raw) {
  if (!isPlainObject(raw)) return null;
  const count = Math.max(1, Math.trunc(finiteNumber(raw.approvalCount, 1)));
  return Object.freeze({
    approvalCount: count,
    includesCuaAppAccess: Boolean(raw.includesCuaAppAccess),
    verbalApprovalAttempt: Boolean(raw.verbalApprovalAttempt),
  });
}

function normalizeCanvasTargets(rawList) {
  if (!Array.isArray(rawList)) return Object.freeze([]);
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    if (out.length >= MAX_CANVAS_TARGETS) break;
    if (!isPlainObject(item)) continue;
    const nodeId = sanitizeText(item.nodeId, 128);
    if (!nodeId || seen.has(nodeId)) continue;
    seen.add(nodeId);
    const title = sanitizeText(item.title, 120) || nodeId;
    out.push(Object.freeze({ nodeId, title }));
  }
  return Object.freeze(out);
}

function normalizeAvailableSessions(rawList) {
  if (!Array.isArray(rawList)) return Object.freeze([]);
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    if (out.length >= MAX_SESSION_TARGETS) break;
    if (!isPlainObject(item)) continue;
    const id = sanitizeText(item.id, 128);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const title = sanitizeText(item.title, 120) || id;
    out.push(Object.freeze({ id, title }));
  }
  return Object.freeze(out);
}

export function createDefaultSubtitleBarState({ theme = 'archival-light', locale = 'zh' } = {}) {
  return Object.freeze({
    listening: false,
    mode: 'session',
    phase: 'idle',
    submitMode: 'auto-countdown',
    boundTargetLabel: '',
    boundSessionId: null,
    availableSessions: Object.freeze([]),
    providerId: 'sensevoice-local',
    partialText: '',
    finalText: null,
    countdownAction: null,
    countdownTotalMs: 1200,
    countdownRemainingMs: 0,
    countdownStartedAt: null,
    softPaused: false,
    hasInterruptNotice: false,
    approvalBlocked: null,
    pendingApprovalCount: 0,
    pendingApprovalIncludesCua: false,
    pendingInkCount: 0,
    screenInkActive: false,
    canvasTargets: Object.freeze([]),
    error: null,
    theme: normalizeFloatingSubtitleTheme(theme),
    locale: normalizeFloatingSubtitleLocale(locale),
  });
}

/**
 * Sanitize and normalize a renderer -> main `SUBTITLE_BAR_SYNC` payload.
 * Accepts both full structured snapshots and compact `{ visible: false, reason }` hide payloads.
 */
export function normalizeSubtitleBarSyncPayload(raw, fallbackState = null) {
  const base = fallbackState && isPlainObject(fallbackState)
    ? fallbackState
    : createDefaultSubtitleBarState();
  if (!isPlainObject(raw)) return base;

  // Compact explicit hide payload (e.g. emergency stop `{ visible: false, reason }`)
  if (raw.visible === false && raw.listening !== true) {
    return Object.freeze({
      ...createDefaultSubtitleBarState({
        theme: typeof raw.theme === 'string' ? raw.theme : base.theme,
        locale: raw.locale === 'en' || raw.locale === 'zh' ? raw.locale : base.locale,
      }),
      listening: false,
    });
  }

  const listening = typeof raw.listening === 'boolean'
    ? raw.listening
    : (typeof raw.visible === 'boolean' ? raw.visible : Boolean(base.listening));
  const mode = typeof raw.mode === 'string' && VALID_MODES.has(raw.mode)
    ? raw.mode
    : (VALID_MODES.has(base.mode) ? base.mode : 'session');
  const phase = typeof raw.phase === 'string' && VALID_PHASES.has(raw.phase)
    ? raw.phase
    : (listening ? (VALID_PHASES.has(base.phase) ? base.phase : 'idle') : 'idle');
  const submitMode = typeof raw.submitMode === 'string' && VALID_SUBMIT_MODES.has(raw.submitMode)
    ? raw.submitMode
    : (VALID_SUBMIT_MODES.has(base.submitMode) ? base.submitMode : 'auto-countdown');

  const boundTargetLabel = Object.hasOwn(raw, 'boundTargetLabel')
    ? sanitizeText(raw.boundTargetLabel, 120)
    : sanitizeText(base.boundTargetLabel, 120);
  const boundSessionId = Object.hasOwn(raw, 'boundSessionId')
    ? (sanitizeText(raw.boundSessionId, 128) || null)
    : (typeof base.boundSessionId === 'string' ? base.boundSessionId : null);
  const providerId = Object.hasOwn(raw, 'providerId')
    ? (sanitizeText(raw.providerId, 64) || 'sensevoice-local')
    : (sanitizeText(base.providerId, 64) || 'sensevoice-local');
  const partialText = Object.hasOwn(raw, 'partialText')
    ? sanitizeText(raw.partialText, MAX_CAPTION_TEXT)
    : (listening ? sanitizeText(base.partialText, MAX_CAPTION_TEXT) : '');
  const finalText = Object.hasOwn(raw, 'finalText')
    ? (sanitizeText(raw.finalText, MAX_CAPTION_TEXT) || null)
    : (typeof base.finalText === 'string' ? base.finalText : null);

  const countdownAction = Object.hasOwn(raw, 'countdownAction')
    ? normalizeCountdownAction(raw.countdownAction)
    : (phase === 'countdown_pending' ? base.countdownAction : null);
  const countdownTotalMs = clamp(
    Math.round(finiteNumber(raw.countdownTotalMs, base.countdownTotalMs ?? 1200)),
    100,
    30_000,
  );
  const countdownRemainingMs = countdownAction
    ? clamp(Math.round(finiteNumber(raw.countdownRemainingMs, countdownTotalMs)), 0, countdownTotalMs)
    : 0;
  const countdownStartedAt = countdownAction && finiteNumber(raw.countdownStartedAt) !== null
    ? Math.trunc(raw.countdownStartedAt)
    : (countdownAction ? (base.countdownStartedAt ?? null) : null);

  const softPaused = Object.hasOwn(raw, 'softPaused') ? Boolean(raw.softPaused) : Boolean(base.softPaused);
  const hasInterruptNotice = Object.hasOwn(raw, 'hasInterruptNotice')
    ? Boolean(raw.hasInterruptNotice)
    : (Object.hasOwn(raw, 'interruptNotice') ? Boolean(raw.interruptNotice) : Boolean(base.hasInterruptNotice));

  const approvalBlocked = Object.hasOwn(raw, 'approvalBlocked')
    ? normalizeApprovalBlocked(raw.approvalBlocked)
    : (Object.hasOwn(raw, 'approvalBlockedNotice')
      ? normalizeApprovalBlocked(raw.approvalBlockedNotice)
      : base.approvalBlocked);

  const rawPendingCount = Object.hasOwn(raw, 'pendingApprovalCount')
    ? Math.max(0, Math.trunc(finiteNumber(raw.pendingApprovalCount, 0)))
    : Math.max(0, Math.trunc(finiteNumber(base.pendingApprovalCount, 0)));
  const pendingApprovalCount = Math.max(rawPendingCount, approvalBlocked?.approvalCount ?? 0);
  const pendingApprovalIncludesCua = Object.hasOwn(raw, 'pendingApprovalIncludesCua')
    ? Boolean(raw.pendingApprovalIncludesCua) || Boolean(approvalBlocked?.includesCuaAppAccess)
    : Boolean(base.pendingApprovalIncludesCua) || Boolean(approvalBlocked?.includesCuaAppAccess);

  const pendingInkCount = Object.hasOwn(raw, 'pendingInkCount')
    ? clamp(Math.trunc(finiteNumber(raw.pendingInkCount, 0)), 0, 16)
    : clamp(Math.trunc(finiteNumber(base.pendingInkCount, 0)), 0, 16);
  const screenInkActive = Object.hasOwn(raw, 'screenInkActive')
    ? Boolean(raw.screenInkActive)
    : Boolean(base.screenInkActive);

  const canvasTargets = Object.hasOwn(raw, 'canvasTargets')
    ? normalizeCanvasTargets(raw.canvasTargets)
    : (Array.isArray(base.canvasTargets) ? base.canvasTargets : Object.freeze([]));
  const availableSessions = Object.hasOwn(raw, 'availableSessions')
    ? normalizeAvailableSessions(raw.availableSessions)
    : (Array.isArray(base.availableSessions) ? base.availableSessions : Object.freeze([]));

  const error = Object.hasOwn(raw, 'error')
    ? (sanitizeText(raw.error, 240) || null)
    : (typeof base.error === 'string' ? base.error : null);

  const theme = Object.hasOwn(raw, 'theme')
    ? normalizeFloatingSubtitleTheme(raw.theme)
    : normalizeFloatingSubtitleTheme(base.theme);
  const locale = Object.hasOwn(raw, 'locale')
    ? normalizeFloatingSubtitleLocale(raw.locale)
    : normalizeFloatingSubtitleLocale(base.locale);

  return Object.freeze({
    listening,
    mode,
    phase: listening ? phase : 'idle',
    submitMode,
    boundTargetLabel,
    boundSessionId,
    availableSessions,
    providerId,
    partialText: listening ? partialText : '',
    finalText,
    countdownAction: listening ? countdownAction : null,
    countdownTotalMs,
    countdownRemainingMs: listening ? countdownRemainingMs : 0,
    countdownStartedAt: listening ? countdownStartedAt : null,
    softPaused: listening ? softPaused : false,
    hasInterruptNotice,
    approvalBlocked,
    pendingApprovalCount,
    pendingApprovalIncludesCua,
    pendingInkCount,
    screenInkActive,
    canvasTargets,
    error,
    theme,
    locale,
  });
}

/**
 * Validate and normalize an action sent from the isolated floating subtitle overlay window.
 * Returns `null` for any non-allowlisted or malformed action.
 */
export function normalizeFloatingSubtitleAction(raw) {
  if (!isPlainObject(raw)) return null;
  const kind = typeof raw.kind === 'string' ? raw.kind.trim() : '';
  if (!ACTION_KIND_SET.has(kind)) return null;
  if (kind === 'override-target-node') {
    const nodeId = sanitizeText(raw.nodeId, 128);
    if (!nodeId) return null;
    return Object.freeze({ kind, nodeId });
  }
  if (kind === 'switch-session') {
    const sessionId = sanitizeText(raw.sessionId, 128);
    if (!sessionId) return null;
    return Object.freeze({ kind, sessionId });
  }
  return Object.freeze({ kind });
}

/**
 * Deterministically estimate tight floating subtitle bar window height from active rows
 * so transparent padding never intercepts clicks over external research applications.
 */
export function estimateFloatingSubtitleHeight(rawState) {
  const state = isPlainObject(rawState) ? rawState : createDefaultSubtitleBarState();
  // Base shell: top status/toolbar row + single/double-line caption area + outer padding/shadow margin
  let height = 84;
  if (state.softPaused) height += 34;
  if (state.hasInterruptNotice) height += 34;
  if (state.pendingApprovalCount > 0 || state.approvalBlocked) height += 42;
  if (state.error) height += 34;
  if (state.phase === 'countdown_pending' && state.countdownAction) {
    height += 86;
    if (state.mode === 'canvas') {
      height += 36;
    }
  }
  return clamp(Math.round(height), FLOATING_SUBTITLE_MIN_HEIGHT, FLOATING_SUBTITLE_MAX_HEIGHT);
}

/**
 * Compute bottom-centered floating subtitle bounds within the target display's `workArea`
 * (above macOS Dock / Windows Taskbar, supporting negative multi-monitor coordinates).
 */
export function computeFloatingSubtitleBounds(display, options = {}) {
  const workArea = isPlainObject(display?.workArea)
    ? display.workArea
    : (isPlainObject(display?.bounds) ? display.bounds : { x: 0, y: 0, width: 1440, height: 900 });

  const waX = finiteNumber(workArea.x, 0);
  const waY = finiteNumber(workArea.y, 0);
  const waW = Math.max(320, finiteNumber(workArea.width, 1440));
  const waH = Math.max(200, finiteNumber(workArea.height, 900));

  const marginX = clamp(finiteNumber(options.marginX, FLOATING_SUBTITLE_MARGIN_X), 0, 64);
  const marginBottom = clamp(finiteNumber(options.marginBottom, FLOATING_SUBTITLE_MARGIN_BOTTOM), 0, 120);
  const maxWidth = Math.max(240, waW - marginX * 2);
  const desiredWidth = finiteNumber(options.width, FLOATING_SUBTITLE_DEFAULT_WIDTH);
  const width = Math.round(clamp(desiredWidth, Math.min(FLOATING_SUBTITLE_MIN_WIDTH, maxWidth), maxWidth));

  const maxHeight = Math.max(FLOATING_SUBTITLE_MIN_HEIGHT, waH - marginBottom - 12);
  const desiredHeight = finiteNumber(options.height, FLOATING_SUBTITLE_MIN_HEIGHT);
  const height = Math.round(clamp(desiredHeight, FLOATING_SUBTITLE_MIN_HEIGHT, Math.min(FLOATING_SUBTITLE_MAX_HEIGHT, maxHeight)));

  const x = Math.round(waX + (waW - width) / 2);
  const y = Math.round(clamp(waY + waH - height - marginBottom, waY, waY + waH - height));

  return Object.freeze({ x, y, width, height });
}
