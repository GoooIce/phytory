/** Shared HTTP route & schema constants for ADR 0039 host-local workbench state. */

export const WORKBENCH_STATE_SCHEMA_VERSION = 1;
export const WORKBENCH_STATE_DEFAULT_MOUNT_PREFIX = '/thoughtdag';
export const WORKBENCH_STATE_BASE_SUFFIX = '/api/workbench/state';

export const WORKBENCH_STATE_RESOURCES = Object.freeze({
  sessionAssociations: '/session-associations',
  workspaceBindings: '/workspace-bindings',
  workspaceOnboarding: '/workspace-onboarding',
  workspaceDirectory: '/workspace-directory',
  roleLibrary: '/role-library',
  stagingMaterials: '/staging-materials',
});

export const STAGING_MATERIAL_HOST_KINDS = Object.freeze({
  markdown: 'markdown',
  png: 'png',
});

export function normalizeWorkbenchMountPrefix(mountPrefix) {
  return typeof mountPrefix === 'string' && mountPrefix.startsWith('/') && mountPrefix.length > 1
    ? mountPrefix.replace(/\/+$/, '')
    : WORKBENCH_STATE_DEFAULT_MOUNT_PREFIX;
}

export function workbenchStateBasePath(mountPrefix = WORKBENCH_STATE_DEFAULT_MOUNT_PREFIX) {
  return `${normalizeWorkbenchMountPrefix(mountPrefix)}${WORKBENCH_STATE_BASE_SUFFIX}`;
}

export function workbenchStatePath(resource, mountPrefix = WORKBENCH_STATE_DEFAULT_MOUNT_PREFIX) {
  const normalized = resource.startsWith('/') ? resource : `/${resource}`;
  return `${workbenchStateBasePath(mountPrefix)}${normalized}`;
}

export const WORKBENCH_STATE_PATHS = Object.freeze({
  sessionAssociations: workbenchStatePath(WORKBENCH_STATE_RESOURCES.sessionAssociations),
  workspaceBindings: workbenchStatePath(WORKBENCH_STATE_RESOURCES.workspaceBindings),
  workspaceOnboarding: workbenchStatePath(WORKBENCH_STATE_RESOURCES.workspaceOnboarding),
  workspaceDirectory: workbenchStatePath(WORKBENCH_STATE_RESOURCES.workspaceDirectory),
  roleLibrary: workbenchStatePath(WORKBENCH_STATE_RESOURCES.roleLibrary),
  stagingMaterials: workbenchStatePath(WORKBENCH_STATE_RESOURCES.stagingMaterials),
});
