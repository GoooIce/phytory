/**
 * IMPORTANT: Node-only module (`node:fs`, `node:path`, `node:url`).
 * Do NOT import from browser-bundled `workbench/src/` UI code.
 */
export type DshRuntimeMode = 'desktop';

export declare const DSH_RUNTIME_MODES: Readonly<{
  DESKTOP: 'desktop';
}>;

export declare const DEFAULT_MOUNT_PREFIX: '/thoughtdag';
export declare const DEFAULT_TRUSTED_HOSTS: readonly string[];
export declare const DEFAULT_PYTHON_ARGS: readonly string[];
export declare const DESKTOP_PROFILE_BUNDLES: readonly string[];
export declare const VOICE_INPUT_PROFILE_BUNDLE: '@deepseek-ai/dsh-experimental-voice-input-bundle';
export declare const CUA_LOCKED_PROVIDER_IDS: readonly ('cua-macos' | 'cua-windows')[];
export declare const CUA_DEFAULT_AGENT_PRESET: 'ptc';
export declare const PHYTORY_CUA_MACOS_APP_NAME: 'Phytory Computer Use.app';
export declare const PHYTORY_CUA_MACOS_DISPLAY_NAME: 'Phytory Computer Use';
export declare const PHYTORY_CUA_MACOS_BUNDLE_ID: 'org.phytory.computer-use';
export declare const VOICE_DEFAULT_AUTO_ORDER: readonly string[];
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
  readonly dshHomeDir?: string | null;
  readonly dataDir?: string | null;
  readonly stateDir?: string | null;
  readonly timelineMemoryDir?: string | null;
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
  readonly experimentalDesktopCapabilitiesEnabled?: boolean;
  readonly cuaEnabled?: boolean;
  readonly voiceListeningEnabled?: boolean;
  readonly timelineMemoryEnabled?: boolean;
  readonly timelineAppWhitelist?: readonly string[];
  readonly timelineRetentionDays?: number;
  readonly timelineMaxBytes?: number;
  readonly voiceAsrProvider?: 'auto' | 'sensevoice-local' | 'deepseek-asr' | null;
  readonly voiceModelDirectory?: string | null;
  readonly voiceVadModelPath?: string | null;
  readonly cuaMacosHelperPath?: string | null;
  readonly extraPatches?: readonly Record<string, unknown>[];
}

export declare function resolvePhytoryMacosCuaHelperPath(
  dshNodeModulesDir: string | null | undefined,
  options?: { platform?: string; arch?: string },
): string | null;

export type DshOverlayEntry = Record<string, unknown>;

export declare function buildDshRuntimeOverlay(
  options?: BuildDshRuntimeOverlayOptions,
): DshOverlayEntry[];

export interface WriteDesktopRuntimeConfigOptions
  extends Omit<
    BuildDshRuntimeOverlayOptions,
    | 'mode'
    | 'requireHostEntry'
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
