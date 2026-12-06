/**
 * Frozen desktop IPC, preload bridge, and host identity constants shared across
 * host/vault, domain packs/sidecar, and manual release information (ADR-0007).
 * Changes here require cross-slice coordination (ADR 0039–0042).
 */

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
export const DESKTOP_SIDECAR_STATUSES = Object.freeze([
  'starting',
  'ready',
  'restarting',
  'degraded',
  'stopped',
]);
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
  DOMAIN_PACKS_LIST: 'phytory:domain-packs:list',
  DOMAIN_PACKS_IMPORT: 'phytory:domain-packs:import',
  DOMAIN_PACKS_SET_ENABLED: 'phytory:domain-packs:set-enabled',
  DOMAIN_PACKS_BIND_DATASET: 'phytory:domain-packs:bind-dataset',
  DOMAIN_PACKS_SET_MCP_SERVER_STATE: 'phytory:domain-packs:set-mcp-server-state',
  DOMAIN_PACKS_RESTART_ENGINE: 'phytory:domain-packs:restart-engine',
  DOMAIN_PACKS_STATUS_CHANGED: 'phytory:domain-packs:status-changed',
  WORKSPACE_OPEN_PATH: 'phytory:workspace:open-path',
  WORKSPACE_RESOLVE_DROPPED_PATH: 'phytory:workspace:resolve-dropped-path',
  WIZARD_WRITE_SECRET: 'phytory:wizard:write-secret',
  WIZARD_PROBE_KEYS: 'phytory:wizard:probe-keys',
  WIZARD_OPEN_EXTERNAL_URL: 'phytory:wizard:open-external-url',
});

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
    case 'sidecar-endpoint-update':
      return (
        Number.isSafeInteger(msg.requestId) &&
        typeof msg.packId === 'string' &&
        msg.packId.length > 0 &&
        (msg.baseUrl === null || typeof msg.baseUrl === 'string') &&
        DESKTOP_SIDECAR_STATUSES.includes(msg.status)
      );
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
    case 'sidecar-endpoint-ack':
      return (
        Number.isSafeInteger(msg.requestId) &&
        typeof msg.packId === 'string' &&
        msg.packId.length > 0 &&
        (msg.baseUrl === null || typeof msg.baseUrl === 'string') &&
        typeof msg.ok === 'boolean'
      );
    case 'credentials-rpc':
      return (
        Number.isSafeInteger(msg.requestId) &&
        DESKTOP_CREDENTIAL_RPC_OPS.includes(msg.op)
      );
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
