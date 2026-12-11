/**
 * IMPORTANT: Node-only module (`node:child_process`, `node:crypto`, `node:fs`,
 * `node:os`, `node:path`). Do NOT import from browser-bundled `workbench/src/` UI code.
 */
import type { ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';

export declare const DEFAULT_DSH_PACKAGE_FALLBACK: '@deepseek-ai/dsh@0.2.1-rc.2';

export declare const SECRET_ENV_EXACT_KEYS: readonly [
  'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'MAGPIE_API_KEY',
  'MAGPIE_GATEWAY_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
];

export declare const SECRET_ENV_KEY_PATTERN: RegExp;

export declare const PYTHON_SUBPROCESS_ENV_DEFAULTS: Readonly<{
  PYTHONDONTWRITEBYTECODE: '1';
  OMP_NUM_THREADS: '2';
  OPENBLAS_NUM_THREADS: '2';
  MKL_NUM_THREADS: '2';
  VECLIB_MAXIMUM_THREADS: '2';
  NUMEXPR_NUM_THREADS: '2';
}>;

export declare const ESSENTIAL_SUBPROCESS_ENV_KEYS: readonly string[];

export declare const PYTHON_BUNDLED_FLAGS: readonly ['-I', '-B'];
export declare const PYTHON_DEV_FLAGS: readonly ['-s', '-B', '-E'];
export declare const PYTHON_READONLY_WORKER_FLAGS: readonly ['-E', '-s'];

export type EnvRecord = Readonly<Record<string, string | undefined>>;
export type ExistsSyncFn = (path: string) => boolean;
export type ReaddirSyncFn = (path: string) => readonly string[];
export type ReadFileSyncFn = {
  (path: string, encoding: BufferEncoding): string;
  (path: string): Buffer;
};
export type GitCommonDirResolver = (repoRoot: string) => string | null | undefined;
export type ExecGitFn = (args: readonly string[], cwd: string) => string | null | undefined;
export type ExecFileSyncFn = (
  file: string,
  args: readonly string[],
  options: ExecFileSyncOptionsWithStringEncoding,
) => string;

export declare function isSecretEnvKey(name: unknown): boolean;

export interface ScrubSubprocessEnvOptions {
  readonly baseEnv?: EnvRecord | null;
  readonly extraEnv?: Readonly<Record<string, string | number | boolean | undefined>> | null;
  readonly explicitCredentials?: Readonly<Record<string, string | undefined>> | null;
  readonly allowlistedKeys?: ReadonlySet<string> | readonly string[] | null;
  readonly stripDshEnv?: boolean;
  readonly scrubExtraEnv?: boolean;
}

export declare function scrubSubprocessEnv(
  options?: ScrubSubprocessEnvOptions,
): Record<string, string>;

export interface BuildManagedPythonEnvOptions extends Omit<ScrubSubprocessEnvOptions, 'scrubExtraEnv'> {
  readonly minimal?: boolean;
  readonly localeFallback?: string;
}

export declare function buildManagedPythonEnv(
  options?: BuildManagedPythonEnvOptions,
): Record<string, string>;

export interface BuildSanitizedPythonEnvOptions {
  readonly baseEnv?: EnvRecord | null;
  readonly explicitCredentials?: Readonly<Record<string, string | undefined>> | null;
  readonly allowlistedKeys?: ReadonlySet<string> | readonly string[] | null;
  readonly stripDshEnv?: boolean;
  readonly localeFallback?: string;
}

export declare function buildSanitizedPythonEnv(
  envOverride?: Readonly<Record<string, string | number | boolean | undefined>> | null,
  options?: BuildSanitizedPythonEnvOptions,
): Record<string, string>;

export interface ResolveMainWorktreeRootOptions {
  readonly repoRoot?: string | null;
  readonly gitCommonDirResolver?: GitCommonDirResolver | null;
  readonly execGitFn?: ExecGitFn | null;
  readonly execFileSyncFn?: ExecFileSyncFn;
  readonly existsSyncFn?: ExistsSyncFn;
  readonly readFileSyncFn?: ReadFileSyncFn;
}

export declare function resolveMainWorktreeRoot(
  options?: ResolveMainWorktreeRootOptions,
): string | null;

export interface LocateDshNodeModulesOptions {
  readonly explicitDir?: string | null;
  readonly resourcesPath?: string | null;
  readonly isPackaged?: boolean;
  readonly repoRoot?: string | null;
  readonly homeDir?: string | null;
  readonly includeNpxCache?: boolean;
  readonly requirePackageMarker?: boolean;
  readonly verifyExplicitEnv?: boolean;
  readonly verifyPackageName?: boolean;
  readonly requiredSubpath?: string | null;
  readonly env?: EnvRecord | null;
  readonly existsSyncFn?: ExistsSyncFn;
  readonly readdirSyncFn?: ReaddirSyncFn;
  readonly readFileSyncFn?: ReadFileSyncFn;
  readonly gitCommonDirResolver?: GitCommonDirResolver | null;
  readonly execGitFn?: ExecGitFn | null;
  readonly execFileSyncFn?: ExecFileSyncFn;
}

export declare function locateDshNodeModules(
  options?: LocateDshNodeModulesOptions,
): string | null;

export type LocateDshPackageJsonOptions = Omit<
  LocateDshNodeModulesOptions,
  'requirePackageMarker' | 'verifyExplicitEnv'
>;

export declare function locateDshPackageJson(
  options?: LocateDshPackageJsonOptions,
): string | null;

export interface ResolveDshCliCommandOptions {
  readonly repoRoot?: string | null;
  readonly dshBin?: string | null;
  readonly dshNodeModules?: string | null;
  readonly args?: readonly string[];
  readonly fallbackPackage?: string;
  readonly platform?: NodeJS.Platform | string;
  readonly env?: EnvRecord | null;
  readonly existsSyncFn?: ExistsSyncFn;
  readonly readdirSyncFn?: ReaddirSyncFn;
  readonly readFileSyncFn?: ReadFileSyncFn;
  readonly gitCommonDirResolver?: GitCommonDirResolver | null;
  readonly execGitFn?: ExecGitFn | null;
  readonly execFileSyncFn?: ExecFileSyncFn;
}

export interface ResolvedDshCliCommand {
  readonly command: string;
  readonly args: string[];
  readonly dshNodeModules: string | null;
  readonly source: 'explicit' | 'local-bin' | 'npx-fallback';
}

export declare function resolveDshCliCommand(
  options?: ResolveDshCliCommandOptions,
): ResolvedDshCliCommand;

export interface LocateElectronBinaryOptions {
  readonly explicitBin?: string | null;
  readonly appRoot?: string | null;
  readonly repoRoot?: string | null;
  readonly platform?: NodeJS.Platform | string;
  readonly env?: EnvRecord | null;
  readonly existsSyncFn?: ExistsSyncFn;
  readonly readFileSyncFn?: ReadFileSyncFn;
  readonly gitCommonDirResolver?: GitCommonDirResolver | null;
  readonly execGitFn?: ExecGitFn | null;
  readonly execFileSyncFn?: ExecFileSyncFn;
}

export declare function locateElectronBinary(
  options?: LocateElectronBinaryOptions,
): string | null;

export interface ResolveNodeBinaryOptions {
  readonly explicitBin?: string | null;
  readonly env?: EnvRecord | null;
  readonly execPath?: string | null;
}

export declare function resolveNodeBinary(
  options?: ResolveNodeBinaryOptions,
): string;

export interface BundledPythonRuntimeManifest {
  readonly pythonMinor: string;
  readonly pythonVersion?: string;
  readonly executable: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly [key: string]: unknown;
}

export type ManagedPythonMode = 'bundled' | 'dev-env' | 'dev-venv' | 'system-fallback';
export type ManagedPythonSource =
  | 'bundled'
  | 'explicit'
  | 'env:PHYTORY_PYTHON_BIN'
  | 'env:PYTHON'
  | 'local-venv'
  | 'worktree-venv'
  | 'system-fallback';

export interface ResolveManagedPythonRuntimeOptions {
  readonly runtimeDir?: string | null;
  readonly resourcesPath?: string | null;
  readonly repoRoot?: string | null;
  readonly explicitBin?: string | null;
  readonly env?: EnvRecord | null;
  readonly platform?: NodeJS.Platform | string;
  readonly allowDevFallback?: boolean;
  readonly allowGenericPythonEnv?: boolean;
  readonly verifyChecksums?: boolean;
  readonly expectedPythonMinor?: string;
  readonly existsSyncFn?: ExistsSyncFn;
  readonly readFileSyncFn?: ReadFileSyncFn;
  readonly gitCommonDirResolver?: GitCommonDirResolver | null;
  readonly execGitFn?: ExecGitFn | null;
  readonly execFileSyncFn?: ExecFileSyncFn;
}

export interface ManagedPythonRuntimeInfo {
  readonly mode: ManagedPythonMode;
  readonly source: ManagedPythonSource;
  readonly pythonMinor: string;
  readonly pythonVersion: string;
  readonly executable: string;
  readonly runtimeRoot: string | null;
  readonly flags: string[];
  readonly manifest: BundledPythonRuntimeManifest | null;
}

export declare function resolveManagedPythonRuntime(
  options?: ResolveManagedPythonRuntimeOptions,
): ManagedPythonRuntimeInfo;

export declare function resolveManagedPythonBin(
  options?: ResolveManagedPythonRuntimeOptions,
): string;
