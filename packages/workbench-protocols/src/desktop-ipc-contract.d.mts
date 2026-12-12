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
export type DesktopSidecarStatus = 'starting' | 'ready' | 'restarting' | 'degraded' | 'stopped';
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
  | 'import-domain-pack'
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
  | 'toggle-presentation'
  | 'open-guided-tutorial';

export type DesktopMenuLocale = 'zh' | 'en';
export type DesktopMenuRoute = 'canvas' | 'session' | 'aux' | 'ledger';
export type DesktopMenuSurface = 'app' | 'shell';
export type DesktopMenuFallbackEditAction = 'undo' | 'redo';
export type DesktopMenuPresentationKind = 'canvas-record' | 'stage' | 'none';

export interface DesktopMenuCheckedState {
  readonly canvasMode: boolean;
  readonly sessionMode: boolean;
  readonly presentation: boolean;
}

export interface DesktopMenuEnablement {
  readonly isApp: boolean;
  readonly tutorialActive: boolean;
  readonly effectiveReadOnly: boolean;
  readonly presenting: boolean;
  readonly presentationKind: DesktopMenuPresentationKind;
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
  readonly recordPresentation: boolean;
  readonly stagePresentation: boolean;
  readonly tutorialActive: boolean;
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
export declare const DESKTOP_SIDECAR_STATUSES: readonly DesktopSidecarStatus[];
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
  DOMAIN_PACKS_LIST: 'phytory:domain-packs:list';
  DOMAIN_PACKS_IMPORT: 'phytory:domain-packs:import';
  DOMAIN_PACKS_SET_ENABLED: 'phytory:domain-packs:set-enabled';
  DOMAIN_PACKS_BIND_DATASET: 'phytory:domain-packs:bind-dataset';
  DOMAIN_PACKS_SET_MCP_SERVER_STATE: 'phytory:domain-packs:set-mcp-server-state';
  DOMAIN_PACKS_RESTART_ENGINE: 'phytory:domain-packs:restart-engine';
  DOMAIN_PACKS_STATUS_CHANGED: 'phytory:domain-packs:status-changed';
  WORKSPACE_OPEN_PATH: 'phytory:workspace:open-path';
  WORKSPACE_RESOLVE_DROPPED_PATH: 'phytory:workspace:resolve-dropped-path';
  WIZARD_WRITE_SECRET: 'phytory:wizard:write-secret';
  WIZARD_PROBE_KEYS: 'phytory:wizard:probe-keys';
  WIZARD_OPEN_EXTERNAL_URL: 'phytory:wizard:open-external-url';
  MENU_COMMAND: 'phytory:menu:command';
  MENU_SYNC_STATE: 'phytory:menu:sync-state';
  MENU_FALLBACK_EDIT_ACTION: 'phytory:menu:fallback-edit-action';
}>;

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
