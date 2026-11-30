export declare const WORKBENCH_STATE_SCHEMA_VERSION: 1;
export declare const WORKBENCH_STATE_DEFAULT_MOUNT_PREFIX: '/thoughtdag';
export declare const WORKBENCH_STATE_BASE_SUFFIX: '/api/workbench/state';

export declare const WORKBENCH_STATE_RESOURCES: Readonly<{
  sessionAssociations: '/session-associations';
  workspaceBindings: '/workspace-bindings';
  workspaceOnboarding: '/workspace-onboarding';
  workspaceDirectory: '/workspace-directory';
  roleLibrary: '/role-library';
  stagingMaterials: '/staging-materials';
}>;

export declare const STAGING_MATERIAL_HOST_KINDS: Readonly<{
  markdown: 'markdown';
  png: 'png';
}>;

export declare function normalizeWorkbenchMountPrefix(mountPrefix?: string): string;
export declare function workbenchStateBasePath(mountPrefix?: string): string;
export declare function workbenchStatePath(resource: string, mountPrefix?: string): string;

export declare const WORKBENCH_STATE_PATHS: Readonly<{
  sessionAssociations: string;
  workspaceBindings: string;
  workspaceOnboarding: string;
  workspaceDirectory: string;
  roleLibrary: string;
  stagingMaterials: string;
}>;
