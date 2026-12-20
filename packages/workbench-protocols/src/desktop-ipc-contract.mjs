/**
 * Frozen desktop IPC, preload bridge, and host identity constants shared across
 * host/vault and manual release information (ADR-0007 / ADR-0034).
 * Changes here require cross-slice coordination (ADR 0039–0042).
 */

import {
  FLOATING_SUBTITLE_ACTION_KINDS,
  FLOATING_SUBTITLE_OVERLAY_CHANNELS,
} from './floating-subtitle-contract.mjs';
import {
  PERMISSION_GUIDE_OVERLAY_CHANNELS,
} from './permission-guide-contract.mjs';
import {
  SCREEN_INK_OVERLAY_CHANNELS,
  validateScreenInkShortcut,
} from './screen-ink-contract.mjs';

export {
  FLOATING_SUBTITLE_ACTION_KINDS,
  FLOATING_SUBTITLE_OVERLAY_CHANNELS,
  PERMISSION_GUIDE_OVERLAY_CHANNELS,
  SCREEN_INK_OVERLAY_CHANNELS,
  validateScreenInkShortcut,
};

export const DESKTOP_HOST_CONTRACT_VERSION = '2.0.0';
export const DESKTOP_PYTHON_MINOR = '3.13';

export const DESKTOP_APP_NAME = 'Phytory';
export const DESKTOP_APP_DISPLAY_NAME_ZH = '禾络（Phytory）';
export const DESKTOP_BUNDLE_ID = 'org.phytory.desktop';

export const DESKTOP_APP_SCHEME = 'phytory-app';
export const DESKTOP_APP_ORIGIN = 'phytory-app://app';
export const DESKTOP_SHELL_ORIGIN = 'phytory-app://shell';

export const DESKTOP_DATA_SCHEMA_VERSION = 1;

export const DESKTOP_TASK_KINDS = Object.freeze(['research_turn', 'queued_draft', 'python_tool', 'forma_tool']);
export const DESKTOP_CREDENTIAL_RPC_OPS = Object.freeze([
  'resolve',
  'describe',
  'set',
  'unset',
  'readRecord',
  'describeRecord',
  'listRecords',
  'writeRecord',
  'deleteRecord',
]);

export const DESKTOP_PRELOAD_CHANNELS = Object.freeze({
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
});

export const DESKTOP_CUA_BLOCK_SYSTEM_INPUT = true;
export const DESKTOP_VOICE_SUBMIT_MODES = Object.freeze(['auto-countdown', 'draft-only']);
export const DESKTOP_VOICE_ASR_PROVIDERS = Object.freeze(['auto', 'sensevoice-local', 'deepseek-asr']);
export const DESKTOP_PERMISSION_SETTINGS_TARGETS = Object.freeze(['microphone', 'screen', 'accessibility']);
export const DEFAULT_TIMELINE_RETENTION_DAYS = 7;
export const MIN_TIMELINE_RETENTION_DAYS = 1;
export const MAX_TIMELINE_RETENTION_DAYS = 90;
export const DEFAULT_TIMELINE_MAX_BYTES = 2 * 1024 * 1024 * 1024;
export const MIN_TIMELINE_MAX_BYTES = 64 * 1024 * 1024;
export const MAX_TIMELINE_MAX_BYTES = 20 * 1024 * 1024 * 1024;

export const DEFAULT_DESKTOP_CAPABILITIES_PREFS = Object.freeze({
  experimentalDesktopCapabilitiesEnabled: false,
  voiceListeningEnabled: false,
  timelineMemoryEnabled: false,
  cuaEnabled: false,
  voiceSubmitMode: 'auto-countdown',
  voiceAsrProvider: 'auto',
  voiceModelDirectory: null,
  voiceVadModelPath: null,
  timelineAppWhitelist: Object.freeze([]),
  timelineRetentionDays: DEFAULT_TIMELINE_RETENTION_DAYS,
  timelineMaxBytes: DEFAULT_TIMELINE_MAX_BYTES,
  screenInkShortcut: null,
});

export const DESKTOP_MENU_COMMAND_IDS = Object.freeze([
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

export const DESKTOP_MENU_LOCALES = Object.freeze(['zh', 'en']);
export const DESKTOP_MENU_ROUTES = Object.freeze(['canvas', 'session', 'aux']);
export const DESKTOP_MENU_SURFACES = Object.freeze(['app', 'shell']);
export const DESKTOP_MENU_FALLBACK_EDIT_ACTIONS = Object.freeze(['undo', 'redo']);
export const DESKTOP_MENU_STATE_KEYS = Object.freeze([
  'locale',
  'route',
  'readOnly',
  'hasActiveCanvas',
  'canWriteCanvas',
  'sidebarCollapsed',
]);

export const DEFAULT_DESKTOP_MENU_STATE = Object.freeze({
  locale: 'zh',
  route: 'canvas',
  readOnly: false,
  hasActiveCanvas: false,
  canWriteCanvas: false,
  sidebarCollapsed: false,
});

const DESKTOP_MENU_COMMAND_ID_SET = new Set(DESKTOP_MENU_COMMAND_IDS);
const DESKTOP_MENU_STATE_KEY_SET = new Set(DESKTOP_MENU_STATE_KEYS);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isValidActiveTaskSummary(task) {
  return (
    isPlainObject(task) &&
    typeof task.id === 'string' &&
    task.id.length > 0 &&
    DESKTOP_TASK_KINDS.includes(task.kind) &&
    typeof task.label === 'string' &&
    (task.status === 'running' || task.status === 'awaiting_approval')
  );
}

/** Validate Main -> Host IPC messages. */
export function isValidMainToHostMessage(msg) {
  if (!isPlainObject(msg) || typeof msg.type !== 'string') return false;
  switch (msg.type) {
    case 'shutdown':
      return true;
    case 'quit-inspection':
      return Number.isSafeInteger(msg.requestId);
    case 'credentials-rpc-result':
      return (
        Number.isSafeInteger(msg.requestId) &&
        typeof msg.ok === 'boolean' &&
        (msg.error === undefined || typeof msg.error === 'string')
      );
    default:
      return false;
  }
}

/** Validate Host -> Main IPC messages. */
export function isValidHostToMainMessage(msg) {
  if (!isPlainObject(msg) || typeof msg.type !== 'string') return false;
  switch (msg.type) {
    case 'ready':
      return typeof msg.url === 'string' && msg.url.length > 0;
    case 'fatal':
      return (
        typeof msg.message === 'string' &&
        (msg.diagnostic === undefined || typeof msg.diagnostic === 'string')
      );
    case 'shutdown-complete':
      return true;
    case 'quit-inspection':
      return (
        Number.isSafeInteger(msg.requestId) &&
        typeof msg.activeTasks === 'boolean' &&
        typeof msg.scheduledTasks === 'boolean' &&
        (msg.tasks === undefined || (Array.isArray(msg.tasks) && msg.tasks.every(isValidActiveTaskSummary))) &&
        (msg.error === undefined || typeof msg.error === 'string')
      );
    case 'credentials-rpc':
      return (
        Number.isSafeInteger(msg.requestId) &&
        DESKTOP_CREDENTIAL_RPC_OPS.includes(msg.op)
      );
    case 'screen-ink-command':
      return isPlainObject(msg.command) && typeof msg.command.action === 'string';
    default:
      return false;
  }
}

/**
 * Strip any secret value and normalize a safe CredentialInfo shape for renderer / logs.
 */
export function toSafeCredentialInfo(info) {
  const configured = Boolean(info?.configured);
  const writable = Boolean(info?.writable);
  if (configured && typeof info?.source === 'string' && info.source.length > 0) {
    return { configured: true, source: info.source, writable };
  }
  return { configured, writable };
}

export function isValidDesktopMenuCommandId(value) {
  return typeof value === 'string' && DESKTOP_MENU_COMMAND_ID_SET.has(value);
}

export function isValidDesktopMenuLocale(value) {
  return value === 'zh' || value === 'en';
}

export function isValidDesktopMenuRoute(value) {
  return typeof value === 'string' && DESKTOP_MENU_ROUTES.includes(value);
}

export function isValidDesktopMenuSurface(value) {
  return value === 'app' || value === 'shell';
}

export function isValidDesktopMenuFallbackEditAction(value) {
  return value === 'undo' || value === 'redo';
}

export function isValidDesktopMenuState(value) {
  if (!isPlainObject(value)) return false;
  if (Object.hasOwn(value, 'presentation')) return false;
  const keys = Object.keys(value);
  if (keys.length !== DESKTOP_MENU_STATE_KEYS.length) return false;
  for (const key of keys) {
    if (!DESKTOP_MENU_STATE_KEY_SET.has(key)) return false;
  }
  return (
    isValidDesktopMenuLocale(value.locale) &&
    isValidDesktopMenuRoute(value.route) &&
    typeof value.readOnly === 'boolean' &&
    typeof value.hasActiveCanvas === 'boolean' &&
    typeof value.canWriteCanvas === 'boolean' &&
    typeof value.sidebarCollapsed === 'boolean'
  );
}

export function parseDesktopMenuState(value) {
  if (!isValidDesktopMenuState(value)) return null;
  return Object.freeze({
    locale: value.locale,
    route: value.route,
    readOnly: value.readOnly,
    hasActiveCanvas: value.hasActiveCanvas,
    canWriteCanvas: value.canWriteCanvas,
    sidebarCollapsed: value.sidebarCollapsed,
  });
}

export function areDesktopMenuStatesEqual(a, b) {
  if (a === b) return true;
  if (!isValidDesktopMenuState(a) || !isValidDesktopMenuState(b)) return false;
  for (const key of DESKTOP_MENU_STATE_KEYS) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/**
 * Derive dynamic enablement and check states for all 13 allowlisted workbench
 * commands from `{ surface, menuState }` (ADR-0031 §3–§4, ADR-0034, ADR-0035, ADR-0039).
 *
 * Shared single source of truth for Electron main menu builders and the
 * renderer desktop menu command controller.
 */
export function resolveDesktopMenuEnablement(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const isApp = opts.surface === undefined ? true : opts.surface === 'app';
  const state = parseDesktopMenuState(opts.menuState) ?? DEFAULT_DESKTOP_MENU_STATE;
  const effectiveReadOnly = state.readOnly;
  const isCanvas = state.route === 'canvas';
  const isSession = state.route === 'session';

  const commands = Object.freeze({
    'new-canvas': isApp && !effectiveReadOnly,
    'new-session': isApp && !effectiveReadOnly,
    'import-reference-sources': isApp
      && isCanvas
      && state.canWriteCanvas
      && !state.readOnly,
    'export-canvas-json': isApp && state.hasActiveCanvas,
    'export-canvas-html': isApp && state.hasActiveCanvas,
    'open-settings': isApp && !effectiveReadOnly,
    undo: isApp,
    redo: isApp,
    'quick-search': isApp,
    'toggle-sidebar': isApp,
    'switch-canvas-mode': isApp,
    'switch-session-mode': isApp && !effectiveReadOnly,
    'fit-canvas-view': isApp && isCanvas,
    'toggle-voice-listening': isApp && !effectiveReadOnly,
    'start-screen-ink': isApp && !effectiveReadOnly,
    'pause-all-perception': isApp && !effectiveReadOnly,
  });

  const checked = Object.freeze({
    canvasMode: isApp && isCanvas,
    sessionMode: isApp && isSession,
  });

  return Object.freeze({
    isApp,
    effectiveReadOnly,
    commands,
    checked,
  });
}

const VOICE_SUBMIT_MODE_SET = new Set(DESKTOP_VOICE_SUBMIT_MODES);
const VOICE_ASR_PROVIDER_SET = new Set(DESKTOP_VOICE_ASR_PROVIDERS);
const PERMISSION_SETTINGS_TARGET_SET = new Set(DESKTOP_PERMISSION_SETTINGS_TARGETS);
const MAX_WHITELIST_ENTRIES = 128;
const MAX_PATH_CHARS = 1024;

export function isValidDesktopPermissionSettingsTarget(value) {
  return typeof value === 'string' && PERMISSION_SETTINGS_TARGET_SET.has(value);
}

/**
 * Validate custom Screen Ink shortcut string under ADR-0031 zero-conflict rules:
 * never hard-grab bare Esc, unmodified keys, macOS Alt/Option+D, OS/IME switches,
 * or reserved workbench shortcuts.
 */
export function isValidScreenInkShortcut(value) {
  return validateScreenInkShortcut(value).valid;
}

function sanitizeOptionalFilePath(value) {
  if (value === null) return { valid: true, value: null };
  if (typeof value !== 'string') return { valid: false, value: null };
  if (value.includes('\0') || value.length > MAX_PATH_CHARS) return { valid: false, value: null };
  const trimmed = value.trim();
  return { valid: true, value: trimmed === '' ? null : trimmed };
}

function sanitizeTimelineAppWhitelist(value) {
  if (!Array.isArray(value)) return null;
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 160 || /[\0\r\n]/.test(trimmed)) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_WHITELIST_ENTRIES) break;
  }
  return out;
}

/**
 * Sanitize a partial desktop capabilities update patch.
 * Strictly drops unknown keys and NEVER exposes `blockSystemInput` as a writable field (ADR-0040 §1).
 */
export function sanitizeDesktopCapabilitiesPatch(rawPatch) {
  if (!isPlainObject(rawPatch)) return {};
  const patch = {};

  for (const boolKey of [
    'experimentalDesktopCapabilitiesEnabled',
    'voiceListeningEnabled',
    'timelineMemoryEnabled',
    'cuaEnabled',
  ]) {
    if (typeof rawPatch[boolKey] === 'boolean') {
      patch[boolKey] = rawPatch[boolKey];
    }
  }

  if (typeof rawPatch.voiceSubmitMode === 'string' && VOICE_SUBMIT_MODE_SET.has(rawPatch.voiceSubmitMode)) {
    patch.voiceSubmitMode = rawPatch.voiceSubmitMode;
  }

  if (typeof rawPatch.voiceAsrProvider === 'string' && VOICE_ASR_PROVIDER_SET.has(rawPatch.voiceAsrProvider)) {
    patch.voiceAsrProvider = rawPatch.voiceAsrProvider;
  }

  if (Object.hasOwn(rawPatch, 'voiceModelDirectory')) {
    const parsed = sanitizeOptionalFilePath(rawPatch.voiceModelDirectory);
    if (parsed.valid) patch.voiceModelDirectory = parsed.value;
  }

  if (Object.hasOwn(rawPatch, 'voiceVadModelPath')) {
    const parsed = sanitizeOptionalFilePath(rawPatch.voiceVadModelPath);
    if (parsed.valid) patch.voiceVadModelPath = parsed.value;
  }

  if (Object.hasOwn(rawPatch, 'timelineAppWhitelist')) {
    const cleaned = sanitizeTimelineAppWhitelist(rawPatch.timelineAppWhitelist);
    if (cleaned !== null) patch.timelineAppWhitelist = cleaned;
  }

  if (
    typeof rawPatch.timelineRetentionDays === 'number'
    && Number.isInteger(rawPatch.timelineRetentionDays)
    && rawPatch.timelineRetentionDays >= MIN_TIMELINE_RETENTION_DAYS
    && rawPatch.timelineRetentionDays <= MAX_TIMELINE_RETENTION_DAYS
  ) {
    patch.timelineRetentionDays = rawPatch.timelineRetentionDays;
  }

  if (
    typeof rawPatch.timelineMaxBytes === 'number'
    && Number.isSafeInteger(rawPatch.timelineMaxBytes)
    && rawPatch.timelineMaxBytes >= MIN_TIMELINE_MAX_BYTES
    && rawPatch.timelineMaxBytes <= MAX_TIMELINE_MAX_BYTES
  ) {
    patch.timelineMaxBytes = rawPatch.timelineMaxBytes;
  }

  if (Object.hasOwn(rawPatch, 'screenInkShortcut')) {
    const shortcutCheck = validateScreenInkShortcut(rawPatch.screenInkShortcut);
    if (shortcutCheck.valid) {
      patch.screenInkShortcut = shortcutCheck.normalized;
    }
  }

  return patch;
}

/**
 * Normalize a persisted desktop capabilities object onto `DEFAULT_DESKTOP_CAPABILITIES_PREFS`.
 */
export function normalizeDesktopCapabilitiesPrefs(raw) {
  const sanitized = sanitizeDesktopCapabilitiesPatch(raw);
  const whitelist = sanitized.timelineAppWhitelist ?? [...DEFAULT_DESKTOP_CAPABILITIES_PREFS.timelineAppWhitelist];
  return Object.freeze({
    ...DEFAULT_DESKTOP_CAPABILITIES_PREFS,
    ...sanitized,
    timelineAppWhitelist: Object.freeze([...whitelist]),
  });
}

/**
 * Resolve effective runtime desktop capability switches given persisted prefs and `safeMode`.
 * Enforces opt-in gating behind the experimental master switch, forces all switches off in
 * `safeMode`, and permanently locks `blockSystemInput: true` (ADR-0040 §1).
 */
export function resolveEffectiveDesktopCapabilities(rawPrefs, { safeMode = false } = {}) {
  const normalized = normalizeDesktopCapabilitiesPrefs(rawPrefs);
  const masterOn = !Boolean(safeMode) && normalized.experimentalDesktopCapabilitiesEnabled === true;
  return Object.freeze({
    experimentalDesktopCapabilitiesEnabled: masterOn,
    voiceListeningEnabled: masterOn && normalized.voiceListeningEnabled === true,
    timelineMemoryEnabled: masterOn && normalized.timelineMemoryEnabled === true,
    cuaEnabled: masterOn && normalized.cuaEnabled === true,
    blockSystemInput: DESKTOP_CUA_BLOCK_SYSTEM_INPUT,
  });
}
