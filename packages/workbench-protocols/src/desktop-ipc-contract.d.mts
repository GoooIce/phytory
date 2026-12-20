export declare const DESKTOP_HOST_CONTRACT_VERSION: '2.0.0';
export declare const DESKTOP_PYTHON_MINOR: '3.13';
export declare const DESKTOP_APP_NAME: 'Phytory';
export declare const DESKTOP_APP_DISPLAY_NAME_ZH: '禾络（Phytory）';
export declare const DESKTOP_BUNDLE_ID: 'org.phytory.desktop';
export declare const DESKTOP_APP_SCHEME: 'phytory-app';
export declare const DESKTOP_APP_ORIGIN: 'phytory-app://app';
export declare const DESKTOP_SHELL_ORIGIN: 'phytory-app://shell';
export declare const DESKTOP_DATA_SCHEMA_VERSION: 1;

export type DesktopTaskKind = 'research_turn' | 'queued_draft' | 'python_tool' | 'forma_tool';
export type DesktopCredentialRpcOp =
  | 'resolve'
  | 'describe'
  | 'set'
  | 'unset'
  | 'readRecord'
  | 'describeRecord'
  | 'listRecords'
  | 'writeRecord'
  | 'deleteRecord';

export interface ActiveTaskSummary {
  readonly id: string;
  readonly kind: DesktopTaskKind;
  readonly label: string;
  readonly status: 'running' | 'awaiting_approval';
}

export interface DesktopReleaseInfo {
  readonly currentVersion: string;
  readonly releasesUrl: 'https://github.com/GoooIce/phytory/releases';
}

export interface DesktopReleaseInfoBridge {
  readonly get: () => Promise<DesktopReleaseInfo>;
  readonly openReleasesPage: () => Promise<boolean>;
}

export interface SafeCredentialInfo {
  readonly configured: boolean;
  readonly source?: string;
  readonly writable: boolean;
}

export type DesktopMenuCommandId =
  | 'new-canvas'
  | 'new-session'
  | 'import-reference-sources'
  | 'export-canvas-json'
  | 'export-canvas-html'
  | 'open-settings'
  | 'undo'
  | 'redo'
  | 'quick-search'
  | 'toggle-sidebar'
  | 'switch-canvas-mode'
  | 'switch-session-mode'
  | 'fit-canvas-view'
  | 'toggle-voice-listening'
  | 'start-screen-ink'
  | 'pause-all-perception';

export type DesktopVoiceSubmitMode = 'auto-countdown' | 'draft-only';
export type DesktopVoiceAsrProvider = 'auto' | 'sensevoice-local' | 'deepseek-asr';
export type DesktopPermissionSettingsTarget = 'microphone' | 'screen' | 'accessibility';
export type DesktopMediaAccessStatus = 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown' | 'unsupported';

export interface DesktopCapabilitiesPrefs {
  readonly experimentalDesktopCapabilitiesEnabled: boolean;
  readonly voiceListeningEnabled: boolean;
  readonly timelineMemoryEnabled: boolean;
  readonly cuaEnabled: boolean;
  readonly voiceSubmitMode: DesktopVoiceSubmitMode;
  readonly voiceAsrProvider: DesktopVoiceAsrProvider;
  readonly voiceModelDirectory: string | null;
  readonly voiceVadModelPath: string | null;
  readonly timelineAppWhitelist: readonly string[];
  readonly timelineRetentionDays: number;
  readonly timelineMaxBytes: number;
  readonly screenInkShortcut: string | null;
}

export type DesktopCapabilitiesPrefsPatch = Partial<DesktopCapabilitiesPrefs>;

export interface EffectiveDesktopCapabilities {
  readonly experimentalDesktopCapabilitiesEnabled: boolean;
  readonly voiceListeningEnabled: boolean;
  readonly timelineMemoryEnabled: boolean;
  readonly cuaEnabled: boolean;
  readonly blockSystemInput: true;
}

export interface DesktopCapabilitiesSnapshot {
  readonly prefs: DesktopCapabilitiesPrefs;
  readonly effective: EffectiveDesktopCapabilities;
  readonly safeMode: boolean;
  readonly blockSystemInput: true;
  readonly restartRequired: boolean;
}

export interface DesktopMediaPermissionSnapshot {
  readonly microphone: DesktopMediaAccessStatus;
  readonly screen: DesktopMediaAccessStatus;
  readonly accessibility?: DesktopMediaAccessStatus;
}

export interface DesktopCapabilitiesBridge {
  readonly get: () => Promise<DesktopCapabilitiesSnapshot>;
  readonly update: (patch: DesktopCapabilitiesPrefsPatch) => Promise<DesktopCapabilitiesSnapshot>;
  readonly pauseAll: () => Promise<DesktopCapabilitiesSnapshot>;
  readonly onChange: (listener: (snapshot: DesktopCapabilitiesSnapshot) => void) => () => void;
}

export interface DesktopPermissionSettingsOpenOptions {
  readonly locale?: DesktopMenuLocale;
  readonly theme?: 'archival-light' | 'precision-dark' | 'command-dark';
  readonly showDragGuide?: boolean;
}

export interface DesktopPermissionsBridge {
  readonly getMediaStatus: () => Promise<DesktopMediaPermissionSnapshot>;
  readonly openSystemSettings: (
    target: DesktopPermissionSettingsTarget,
    options?: DesktopPermissionSettingsOpenOptions,
  ) => Promise<boolean>;
}

export interface DesktopOverlaysBridge {
  readonly syncSubtitleBar: (payload: Record<string, unknown>) => Promise<boolean>;
  readonly onSubtitleBarEvent?: (listener: (event: Record<string, unknown>) => void) => () => void;
  readonly dispatchScreenInk: (payload: Record<string, unknown>) => Promise<boolean>;
  readonly onScreenInkEvent?: (listener: (event: Record<string, unknown>) => void) => () => void;
}

export type DesktopMenuLocale = 'zh' | 'en';
export type DesktopMenuRoute = 'canvas' | 'session' | 'aux';
export type DesktopMenuSurface = 'app' | 'shell';
export type DesktopMenuFallbackEditAction = 'undo' | 'redo';

export interface DesktopMenuCheckedState {
  readonly canvasMode: boolean;
  readonly sessionMode: boolean;
}

export interface DesktopMenuEnablement {
  readonly isApp: boolean;
  readonly effectiveReadOnly: boolean;
  readonly commands: Readonly<Record<DesktopMenuCommandId, boolean>>;
  readonly checked: DesktopMenuCheckedState;
}

export interface ResolveDesktopMenuEnablementOptions {
  readonly surface?: DesktopMenuSurface;
  readonly menuState?: DesktopMenuState;
}

export interface DesktopMenuState {
  readonly locale: DesktopMenuLocale;
  readonly route: DesktopMenuRoute;
  readonly readOnly: boolean;
  readonly hasActiveCanvas: boolean;
  readonly canWriteCanvas: boolean;
  readonly sidebarCollapsed: boolean;
}

export interface DesktopMenuBridge {
  readonly onCommand: (listener: (commandId: DesktopMenuCommandId) => void) => () => void;
  readonly syncState: (state: DesktopMenuState) => Promise<boolean>;
  readonly fallbackEditAction: (action: DesktopMenuFallbackEditAction) => Promise<boolean>;
}

export declare const DESKTOP_TASK_KINDS: readonly DesktopTaskKind[];
export declare const DESKTOP_CREDENTIAL_RPC_OPS: readonly DesktopCredentialRpcOp[];

export declare const DESKTOP_PRELOAD_CHANNELS: Readonly<{
  APP_INFO: 'phytory:app:info';
  RELEASE_INFO: 'phytory:release:info';
  RELEASE_OPEN_PAGE: 'phytory:release:open-page';
  RUNTIME_PYTHON_INFO: 'phytory:runtime:python-info';
  CREDENTIALS_DESCRIBE: 'phytory:credentials:describe';
  CREDENTIALS_SET: 'phytory:credentials:set';
  CREDENTIALS_UNSET: 'phytory:credentials:unset';
  RECOVERY_STATUS: 'phytory:recovery:status';
  RECOVERY_QUARANTINE_AND_RESTORE: 'phytory:recovery:quarantine-and-restore';
  RECOVERY_OPEN_BACKUP_DIR: 'phytory:recovery:open-backup-dir';
  RECOVERY_RESTART_SAFE_MODE: 'phytory:recovery:restart-safe-mode';
  WORKSPACE_OPEN_PATH: 'phytory:workspace:open-path';
  WORKSPACE_RESOLVE_DROPPED_PATH: 'phytory:workspace:resolve-dropped-path';
  WIZARD_WRITE_SECRET: 'phytory:wizard:write-secret';
  WIZARD_PROBE_KEYS: 'phytory:wizard:probe-keys';
  WIZARD_OPEN_EXTERNAL_URL: 'phytory:wizard:open-external-url';
  MENU_COMMAND: 'phytory:menu:command';
  MENU_SYNC_STATE: 'phytory:menu:sync-state';
  MENU_FALLBACK_EDIT_ACTION: 'phytory:menu:fallback-edit-action';
  CAPABILITIES_GET: 'phytory:capabilities:get';
  CAPABILITIES_UPDATE: 'phytory:capabilities:update';
  CAPABILITIES_PAUSE_ALL: 'phytory:capabilities:pause-all';
  CAPABILITIES_ON_CHANGE: 'phytory:capabilities:on-change';
  PERMISSIONS_MEDIA_STATUS: 'phytory:permissions:media-status';
  PERMISSIONS_OPEN_SYSTEM_SETTINGS: 'phytory:permissions:open-system-settings';
  SUBTITLE_BAR_SYNC: 'phytory:subtitle-bar:sync';
  SUBTITLE_BAR_ON_EVENT: 'phytory:subtitle-bar:on-event';
  SCREEN_INK_DISPATCH: 'phytory:screen-ink:dispatch';
  SCREEN_INK_ON_EVENT: 'phytory:screen-ink:on-event';
}>;

export declare const FLOATING_SUBTITLE_OVERLAY_CHANNELS: Readonly<{
  STATE_PUSH: 'phytory:subtitle-bar-overlay:state';
  READY: 'phytory:subtitle-bar-overlay:ready';
  ACTION: 'phytory:subtitle-bar-overlay:action';
}>;

export declare const FLOATING_SUBTITLE_ACTION_KINDS: readonly (
  | 'cancel-countdown'
  | 'send-now'
  | 'toggle-submit-mode'
  | 'mute-voice'
  | 'switch-session'
  | 'override-target-node'
  | 'override-create-thought'
  | 'override-create-note'
  | 'start-screen-ink'
  | 'focus-main-window'
  | 'dismiss-notices'
)[];

export declare const SCREEN_INK_OVERLAY_CHANNELS: Readonly<{
  STATE_PUSH: 'phytory:screen-ink-overlay:state';
  READY: 'phytory:screen-ink-overlay:ready';
  CANCEL: 'phytory:screen-ink-overlay:cancel';
  SUBMIT: 'phytory:screen-ink-overlay:submit';
}>;

export declare const PERMISSION_GUIDE_OVERLAY_CHANNELS: Readonly<{
  STATE_PUSH: 'phytory:permission-guide-overlay:state';
  READY: 'phytory:permission-guide-overlay:ready';
  START_DRAG: 'phytory:permission-guide-overlay:start-drag';
  REVEAL_IN_FINDER: 'phytory:permission-guide-overlay:reveal-in-finder';
  FOCUS_MAIN: 'phytory:permission-guide-overlay:focus-main';
  CLOSE: 'phytory:permission-guide-overlay:close';
}>;

export declare const DESKTOP_CUA_BLOCK_SYSTEM_INPUT: true;
export declare const DESKTOP_VOICE_SUBMIT_MODES: readonly DesktopVoiceSubmitMode[];
export declare const DESKTOP_VOICE_ASR_PROVIDERS: readonly DesktopVoiceAsrProvider[];
export declare const DESKTOP_PERMISSION_SETTINGS_TARGETS: readonly DesktopPermissionSettingsTarget[];
export declare const DEFAULT_TIMELINE_RETENTION_DAYS: 7;
export declare const MIN_TIMELINE_RETENTION_DAYS: 1;
export declare const MAX_TIMELINE_RETENTION_DAYS: 90;
export declare const DEFAULT_TIMELINE_MAX_BYTES: number;
export declare const MIN_TIMELINE_MAX_BYTES: number;
export declare const MAX_TIMELINE_MAX_BYTES: number;
export declare const DEFAULT_DESKTOP_CAPABILITIES_PREFS: DesktopCapabilitiesPrefs;

export declare const DESKTOP_MENU_COMMAND_IDS: readonly DesktopMenuCommandId[];
export declare const DESKTOP_MENU_LOCALES: readonly DesktopMenuLocale[];
export declare const DESKTOP_MENU_ROUTES: readonly DesktopMenuRoute[];
export declare const DESKTOP_MENU_SURFACES: readonly DesktopMenuSurface[];
export declare const DESKTOP_MENU_FALLBACK_EDIT_ACTIONS: readonly DesktopMenuFallbackEditAction[];
export declare const DESKTOP_MENU_STATE_KEYS: readonly (keyof DesktopMenuState)[];
export declare const DEFAULT_DESKTOP_MENU_STATE: DesktopMenuState;

export declare function isValidActiveTaskSummary(task: unknown): task is ActiveTaskSummary;
export declare function isValidMainToHostMessage(msg: unknown): boolean;
export declare function isValidHostToMainMessage(msg: unknown): boolean;
export declare function toSafeCredentialInfo(info: {
  configured?: boolean;
  source?: string;
  writable?: boolean;
}): SafeCredentialInfo;
export declare function isValidDesktopMenuCommandId(value: unknown): value is DesktopMenuCommandId;
export declare function isValidDesktopMenuLocale(value: unknown): value is DesktopMenuLocale;
export declare function isValidDesktopMenuRoute(value: unknown): value is DesktopMenuRoute;
export declare function isValidDesktopMenuSurface(value: unknown): value is DesktopMenuSurface;
export declare function isValidDesktopMenuFallbackEditAction(value: unknown): value is DesktopMenuFallbackEditAction;
export declare function isValidDesktopMenuState(value: unknown): value is DesktopMenuState;
export declare function parseDesktopMenuState(value: unknown): DesktopMenuState | null;
export declare function areDesktopMenuStatesEqual(a: unknown, b: unknown): boolean;
export declare function resolveDesktopMenuEnablement(
  options?: ResolveDesktopMenuEnablementOptions,
): DesktopMenuEnablement;
export declare function isValidDesktopPermissionSettingsTarget(
  value: unknown,
): value is DesktopPermissionSettingsTarget;
export declare function isValidScreenInkShortcut(value: unknown): boolean;
export declare function validateScreenInkShortcut(value: unknown): Readonly<{
  valid: boolean;
  normalized: string | null;
  reason?: string;
}>;
export declare function sanitizeDesktopCapabilitiesPatch(
  rawPatch: unknown,
): DesktopCapabilitiesPrefsPatch;
export declare function normalizeDesktopCapabilitiesPrefs(
  raw: unknown,
): DesktopCapabilitiesPrefs;
export declare function resolveEffectiveDesktopCapabilities(
  rawPrefs: unknown,
  options?: { safeMode?: boolean },
): EffectiveDesktopCapabilities;
