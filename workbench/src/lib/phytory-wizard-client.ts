/**
 * Browser-side HTTP + Desktop IPC client for `/wizard` Human Wizard (Spec #33, Ticket #47, ADR-0005).
 *
 * Security Redlines:
 * - Secret values are sent ONLY to the host direct-write route or desktop IPC `phytoryDesktop.wizard.writeSecret`.
 * - NEVER persists secrets to `localStorage`, `IndexedDB`, or session logs.
 */
import {
  WIZARD_API_BASE,
  type WizardDefinition,
  type WizardDefinitionInput,
  type WizardKeyProbeResult,
  type WizardResumeState,
  type WizardSecretReceipt,
  type WizardStepDefinition,
} from '../../../packages/workbench-protocols/src/phytory-wizard-contract.mjs';
import {
  HostApiError,
  hostRequestJson,
  type HostTransportOption,
} from './host-json-transport.ts';

export interface GitEnvIgnoreStatus {
  isGitRepo: boolean;
  envFile: string;
  ignored: boolean;
}

export interface WizardBundleResponse {
  definition: WizardDefinition;
  state: WizardResumeState;
  keyProbes: WizardKeyProbeResult[];
  gitEnvChecks?: GitEnvIgnoreStatus[];
  templateSh: string;
  scriptRelPath: string;
  scriptValidation?: { ok: boolean; checker: string; error?: string };
  storageScope: 'runtime' | 'archived';
  archivedScriptPath: string | null;
}

export interface ComputedWizardStepState {
  step: WizardStepDefinition;
  done: boolean;
  autoSkipped: boolean;
  probe: WizardKeyProbeResult | null;
}

export function computeWizardStepStates(
  steps: readonly WizardStepDefinition[],
  completedStepIds: readonly string[],
  keyProbes: readonly WizardKeyProbeResult[],
): ComputedWizardStepState[] {
  const completedSet = new Set(completedStepIds);
  const probeByStep = new Map(keyProbes.map((probe) => [probe.stepId, probe]));
  return steps.map((step) => {
    const probe = probeByStep.get(step.id) ?? null;
    const autoSkipped = Boolean(probe?.configured && probe?.autoSkipped);
    const done = completedSet.has(step.id) || autoSkipped;
    return { step, done, autoSkipped, probe };
  });
}

export function isEnvGitignoreBlockedError(error: unknown): error is HostApiError {
  return error instanceof HostApiError && error.code === 'ENV_NOT_GITIGNORED';
}

export function isBoundaryConfirmError(error: unknown): error is HostApiError {
  return error instanceof HostApiError && error.code === 'BOUNDARY_CONFIRMATION_REQUIRED';
}

export async function listPhytoryWizards(
  workspaceId: string,
  options?: HostTransportOption,
): Promise<Array<Omit<WizardBundleResponse, 'templateSh'>>> {
  const qs = new URLSearchParams({ workspaceId }).toString();
  const res = await hostRequestJson<{ wizards: Array<Omit<WizardBundleResponse, 'templateSh'>> }>(
    `${WIZARD_API_BASE}?${qs}`,
    { transport: options?.transport },
  );
  return res.wizards ?? [];
}

export async function fetchPhytoryWizard(
  workspaceId: string,
  slug: string,
  options?: HostTransportOption,
): Promise<WizardBundleResponse> {
  const qs = new URLSearchParams({ workspaceId }).toString();
  return hostRequestJson<WizardBundleResponse>(
    `${WIZARD_API_BASE}/${encodeURIComponent(slug)}?${qs}`,
    { transport: options?.transport },
  );
}

export async function savePhytoryWizard(
  workspaceId: string,
  definition: WizardDefinitionInput,
  options?: HostTransportOption,
): Promise<WizardBundleResponse> {
  return hostRequestJson<WizardBundleResponse>(WIZARD_API_BASE, {
    method: 'POST',
    json: { workspaceId, ...definition },
    transport: options?.transport,
  });
}

/**
 * Host-only direct secret write. Plaintext value goes ONLY to host HTTP route (or desktop IPC for
 * `credential-vault` when Electron preload bridge is present) and returns ONLY a redacted receipt.
 */
export async function submitPhytoryWizardSecret(
  workspaceId: string,
  slug: string,
  input: { stepId: string; key: string; target: 'env' | 'credential-vault' | 'gh-secret'; value: string },
  options?: HostTransportOption,
): Promise<{ receipt: WizardSecretReceipt; state?: WizardResumeState; keyProbes?: WizardKeyProbeResult[] }> {
  const desktopWizard = typeof window !== 'undefined'
    ? (window as unknown as {
        phytoryDesktop?: {
          wizard?: {
            writeSecret?: (payload: { stepId: string; key: string; value: string }) => Promise<WizardSecretReceipt>;
          };
        };
      }).phytoryDesktop?.wizard
    : undefined;

  if (input.target === 'credential-vault' && typeof desktopWizard?.writeSecret === 'function') {
    const receipt = await desktopWizard.writeSecret({
      stepId: input.stepId,
      key: input.key,
      value: input.value,
    });
    const refreshed = await fetchPhytoryWizard(workspaceId, slug, options);
    return {
      receipt,
      state: refreshed.state,
      keyProbes: refreshed.keyProbes,
    };
  }

  return hostRequestJson<{ receipt: WizardSecretReceipt; state: WizardResumeState; keyProbes: WizardKeyProbeResult[] }>(
    `${WIZARD_API_BASE}/${encodeURIComponent(slug)}/secret`,
    {
      method: 'POST',
      json: {
        workspaceId,
        stepId: input.stepId,
        value: input.value,
      },
      transport: options?.transport,
    },
  );
}

export async function completePhytoryWizardStep(
  workspaceId: string,
  slug: string,
  input: { stepId: string; paramValue?: string; boundaryConfirmed?: boolean },
  options?: HostTransportOption,
): Promise<{ state: WizardResumeState; keyProbes: WizardKeyProbeResult[] }> {
  return hostRequestJson<{ state: WizardResumeState; keyProbes: WizardKeyProbeResult[] }>(
    `${WIZARD_API_BASE}/${encodeURIComponent(slug)}/step`,
    {
      method: 'POST',
      json: { workspaceId, ...input },
      transport: options?.transport,
    },
  );
}

export async function patchPhytoryWizardGitignore(
  workspaceId: string,
  envFile = '.env',
  options?: HostTransportOption,
): Promise<{ ok: boolean; isGitRepo: boolean; envFile: string; ignored: boolean; gitignorePath: string }> {
  return hostRequestJson(`${WIZARD_API_BASE}/gitignore-patch`, {
    method: 'POST',
    json: { workspaceId, envFile },
    transport: options?.transport,
  });
}

export async function archivePhytoryWizard(
  workspaceId: string,
  slug: string,
  options?: HostTransportOption,
): Promise<{
  archivedScriptPath: string;
  artifactPath: string;
  scriptValidation: { ok: boolean; checker: string };
  state: WizardResumeState;
}> {
  return hostRequestJson(`${WIZARD_API_BASE}/${encodeURIComponent(slug)}/archive`, {
    method: 'POST',
    json: { workspaceId },
    transport: options?.transport,
  });
}

export async function openWizardExternalUrl(url: string): Promise<void> {
  const desktopWizard = typeof window !== 'undefined'
    ? (window as unknown as {
        phytoryDesktop?: {
          wizard?: {
            openExternalUrl?: (targetUrl: string) => Promise<{ ok: boolean }>;
          };
        };
      }).phytoryDesktop?.wizard
    : undefined;
  if (typeof desktopWizard?.openExternalUrl === 'function') {
    await desktopWizard.openExternalUrl(url);
    return;
  }
  if (typeof window !== 'undefined') {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}
