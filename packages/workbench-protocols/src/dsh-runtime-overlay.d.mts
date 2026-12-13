/**
 * IMPORTANT: Node-only module (`node:fs`, `node:path`, `node:url`).
 * Do NOT import from browser-bundled `workbench/src/` UI code.
 */
export type DshRuntimeMode = 'desktop' | 'preview-web';

export declare const DSH_RUNTIME_MODES: Readonly<{
  DESKTOP: 'desktop';
  PREVIEW_WEB: 'preview-web';
}>;

export declare const DEFAULT_MOUNT_PREFIX: '/thoughtdag';
export declare const DEFAULT_TRUSTED_HOSTS: readonly string[];
export declare const DEFAULT_PYTHON_ARGS: readonly string[];
export declare const DESKTOP_PROFILE_BUNDLES: readonly string[];
export declare const ALWAYS_DISABLED_PLUGIN_IDS: readonly string[];
export declare const HMR_PLUGIN_IDS: readonly string[];
export declare const PRESERVED_DEEPSEEK_ACCOUNT_PLUGIN_IDS: readonly string[];
export declare const AGENT_DEFAULT_MODEL_PLUGIN_ID: 'agent-default-model';
export declare const AGENT_DEFAULT_MODEL_PLUGIN_NAME: '@deepseek-ai/dsh-agent-default-model';

export interface DshDefaultModelSpec {
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: string;
}

export declare function parseDefaultModelSpec(
  spec: string | DshDefaultModelSpec | null | undefined,
  reasoningEffort?: string | null,
): DshDefaultModelSpec | null;

export interface DshPythonRuntimeSpec {
  readonly executable?: string;
  readonly flags?: readonly string[];
}

export interface DshFormaRuntimeSpec {
  readonly executable?: string | null;
}

export interface BuildDshRuntimeOverlayOptions {
  readonly mode?: DshRuntimeMode;
  readonly repoRoot?: string;
  readonly dshPluginPath?: string;
  readonly credentialsPluginPath?: string;
  readonly requireHostEntry?: boolean;
  readonly dshNodeModulesDir?: string | null;
  readonly dataDir?: string | null;
  readonly stateDir?: string | null;
  readonly mountPrefix?: string;
  readonly trustedHosts?: readonly string[];
  readonly taskControl?: boolean;
  readonly sharedCanvases?: boolean;
  readonly desktopPersistence?: boolean;
  readonly pythonRuntime?: DshPythonRuntimeSpec | null;
  readonly python?: string | null;
  readonly pythonBin?: string | null;
  readonly pythonArgs?: readonly string[] | null;
  readonly formaRuntime?: DshFormaRuntimeSpec | null;
  readonly formaBin?: string | null;
  readonly safeMode?: boolean;
  readonly devHmr?: boolean;
  readonly domainExtensions?: readonly Record<string, unknown>[];
  readonly domainPackBindings?: Readonly<Record<string, unknown>>;
  readonly disabledDomainPackIds?: readonly string[];
  readonly extraPatches?: readonly Record<string, unknown>[];
  readonly defaultPreset?: string | null;
  readonly defaultModel?: string | DshDefaultModelSpec | null;
  readonly defaultReasoningEffort?: string | null;
}

export type DshOverlayEntry = Record<string, unknown>;

export declare function buildDshRuntimeOverlay(
  options?: BuildDshRuntimeOverlayOptions,
): DshOverlayEntry[];

export interface WriteDesktopRuntimeConfigOptions
  extends Omit<
    BuildDshRuntimeOverlayOptions,
    | 'mode'
    | 'requireHostEntry'
    | 'defaultPreset'
    | 'defaultModel'
    | 'defaultReasoningEffort'
    | 'stateDir'
    | 'mountPrefix'
    | 'trustedHosts'
    | 'taskControl'
    | 'sharedCanvases'
    | 'desktopPersistence'
  > {
  readonly dshHomeDir: string;
}

export interface WriteDesktopRuntimeConfigResult {
  readonly profileDir: string;
  readonly overlayFile: string;
  readonly overlay: DshOverlayEntry[];
}

export declare function writeDesktopRuntimeConfig(
  options: WriteDesktopRuntimeConfigOptions,
): Promise<WriteDesktopRuntimeConfigResult>;

export interface WritePreviewRuntimeOverlayOptions
  extends Omit<BuildDshRuntimeOverlayOptions, 'mode' | 'credentialsPluginPath'> {
  readonly overlayFile?: string;
  readonly dshHomeDir?: string;
  readonly overlay?: readonly DshOverlayEntry[];
}

export interface WritePreviewRuntimeOverlayResult {
  readonly overlayFile: string;
  readonly overlay: DshOverlayEntry[];
}

export declare function writePreviewRuntimeOverlay(
  options: WritePreviewRuntimeOverlayOptions,
): Promise<WritePreviewRuntimeOverlayResult>;
