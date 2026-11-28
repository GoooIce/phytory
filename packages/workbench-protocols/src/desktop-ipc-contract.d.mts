export declare const DESKTOP_HOST_CONTRACT_VERSION: '1.0.0';
export declare const DESKTOP_PYTHON_MINOR: '3.13';
export declare const DESKTOP_APP_NAME: 'Phytory';
export declare const DESKTOP_APP_DISPLAY_NAME_ZH: '禾络（Phytory）';
export declare const DESKTOP_BUNDLE_ID: 'org.phytory.desktop';
export declare const DESKTOP_APP_SCHEME: 'phytory-app';
export declare const DESKTOP_APP_ORIGIN: 'phytory-app://app';
export declare const DESKTOP_SHELL_ORIGIN: 'phytory-app://shell';
export declare const DESKTOP_DATA_SCHEMA_VERSION: 1;

export type DesktopTaskKind = 'research_turn' | 'queued_draft' | 'python_tool';
export type DesktopTaskEventName =
  | 'started'
  | 'awaiting_approval'
  | 'resumed'
  | 'completed'
  | 'failed'
  | 'aborted';
export type DesktopUpdateTaskAction = 'inspect' | 'lock' | 'unlock';
export type DesktopSidecarStatus = 'ready' | 'degraded' | 'stopped';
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

export interface SafeCredentialInfo {
  readonly configured: boolean;
  readonly source?: string;
  readonly writable: boolean;
}

export declare const DESKTOP_TASK_KINDS: readonly DesktopTaskKind[];
export declare const DESKTOP_TASK_EVENTS: readonly DesktopTaskEventName[];
export declare const DESKTOP_UPDATE_TASK_ACTIONS: readonly DesktopUpdateTaskAction[];
export declare const DESKTOP_SIDECAR_STATUSES: readonly DesktopSidecarStatus[];
export declare const DESKTOP_CREDENTIAL_RPC_OPS: readonly DesktopCredentialRpcOp[];

export declare const DESKTOP_PRELOAD_CHANNELS: Readonly<Record<string, string>>;

export declare function isValidActiveTaskSummary(task: unknown): task is ActiveTaskSummary;
export declare function isValidMainToHostMessage(msg: unknown): boolean;
export declare function isValidHostToMainMessage(msg: unknown): boolean;
export declare function toSafeCredentialInfo(info: {
  configured?: boolean;
  source?: string;
  writable?: boolean;
}): SafeCredentialInfo;
