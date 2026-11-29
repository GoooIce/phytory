export declare const WIZARD_SCHEMA_VERSION: 'phytory-wizard/1';
export declare const WIZARD_API_BASE: string;
export declare const WIZARD_STEP_KINDS: readonly ['manual', 'secret', 'param', 'command', 'irreversible'];
export declare const WIZARD_SECRET_TARGETS: readonly ['env', 'credential-vault', 'gh-secret'];
export declare const WIZARD_EXTERNAL_EXECUTORS: readonly [
  'docker',
  'snakemake',
  'nextflow',
  'slurm',
  'github-actions',
];
export declare const WIZARD_ENV_KEY_RE: RegExp;
export declare const WIZARD_STEP_ID_RE: RegExp;

export type WizardStepKind = (typeof WIZARD_STEP_KINDS)[number];
export type WizardSecretTargetKind = (typeof WIZARD_SECRET_TARGETS)[number];
export type WizardExternalExecutorKind = (typeof WIZARD_EXTERNAL_EXECUTORS)[number];

export interface WizardSecretTarget {
  target: WizardSecretTargetKind;
  key: string;
  envFile?: string;
  repo?: string;
  hint?: string;
}

export interface WizardParamField {
  key: string;
  label: string;
  defaultValue?: string;
  required?: boolean;
}

export interface WizardStepDefinition {
  id: string;
  title: string;
  kind: WizardStepKind;
  description?: string;
  irreversible?: boolean;
  externalUrl?: string;
  boundaryConfirmNote?: string;
  secretTarget?: WizardSecretTarget;
  paramField?: WizardParamField;
  commandPreview?: string;
}

export interface WizardDefinitionInput {
  slug?: string;
  title: string;
  description?: string;
  workItemId?: string | null;
  reusable?: boolean;
  steps: WizardStepDefinition[];
}

export interface WizardDefinition {
  schemaVersion: 'phytory-wizard/1';
  slug: string;
  title: string;
  description: string;
  workItemId: string | null;
  reusable: boolean;
  steps: Array<Required<Pick<WizardStepDefinition, 'id' | 'title' | 'kind' | 'description' | 'irreversible'>> & Omit<WizardStepDefinition, 'id' | 'title' | 'kind' | 'description' | 'irreversible'>>;
}

export interface WizardResumeState {
  schemaVersion: 'phytory-wizard/1';
  slug: string;
  completedStepIds: string[];
  nonSensitiveParams: Record<string, string>;
  secretKeyNames: string[];
  reusable: boolean;
  archivedScriptPath: string | null;
  updatedAt: string;
}

export interface WizardSecretReceipt {
  ok: boolean;
  stepId: string;
  key: string;
  target: string;
  envFile?: string;
  configured: boolean;
  redactedPreview: '••••••••';
  configuredAt: string;
}

export interface WizardKeyProbeResult {
  stepId: string;
  key: string;
  target: WizardSecretTargetKind;
  envFile?: string;
  configured: boolean;
  autoSkipped: boolean;
  source?: string;
}

export declare function phytoryWizardBasePath(mountPrefix?: string): string;
export declare function isValidWizardExternalUrl(rawUrl: unknown): boolean;
export declare function isSafeEnvFilePath(rawEnvFile: unknown): boolean;
export declare function validateWizardDefinition(
  input: WizardDefinitionInput,
): { ok: true; value: WizardDefinition } | { ok: false; error: string };
export declare function renderWizardTemplateSh(definition: WizardDefinitionInput): string;
export declare function buildRedactedWizardReceipt(input: {
  ok?: boolean;
  stepId: string;
  key: string;
  target: string;
  envFile?: string;
  configured?: boolean;
  configuredAt?: string;
  [extra: string]: unknown;
}): WizardSecretReceipt;
export declare function sanitizeWizardResumeState(raw: unknown): WizardResumeState;
export declare function buildExternalExecutorWizardPreset(
  executorKind: WizardExternalExecutorKind,
  options?: {
    factorySlug?: string;
    idempotencyKey?: string;
    workItemId?: string | null;
  },
): WizardDefinitionInput;
