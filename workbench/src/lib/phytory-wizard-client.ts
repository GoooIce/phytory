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
import { PhytoryApiError } from './phytory-work-client.ts';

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

export function isEnvGitignoreBlockedError(error: unknown): error is PhytoryApiError {
  return error instanceof PhytoryApiError && error.code === 'ENV_NOT_GITIGNORED';
}

export function isBoundaryConfirmError(error: unknown): error is PhytoryApiError {
  return error instanceof PhytoryApiError && error.code === 'BOUNDARY_CONFIRMATION_REQUIRED';
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${WIZARD_API_BASE}${path}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const message = typeof payload?.error === 'string' ? payload.error : `请求失败（HTTP ${response.status}）`;
    const code = typeof payload?.code === 'string' ? payload.code : undefined;
    throw new PhytoryApiError(response.status, message, code, payload ?? undefined);
  }
  return payload as T;
}

export async function listPhytoryWizards(workspaceId: string): Promise<Array<Omit<WizardBundleResponse, 'templateSh'>>> {
  const qs = new URLSearchParams({ workspaceId }).toString();
  const res = await requestJson<{ wizards: Array<Omit<WizardBundleResponse, 'templateSh'>> }>(`?${qs}`);
  return res.wizards ?? [];
}

export async function fetchPhytoryWizard(workspaceId: string, slug: string): Promise<WizardBundleResponse> {
  const qs = new URLSearchParams({ workspaceId }).toString();
  return requestJson<WizardBundleResponse>(`/${encodeURIComponent(slug)}?${qs}`);
}

export async function savePhytoryWizard(
  workspaceId: string,
  definition: WizardDefinitionInput,
): Promise<WizardBundleResponse> {
  return requestJson<WizardBundleResponse>('', {
    method: 'POST',
    body: JSON.stringify({ workspaceId, ...definition }),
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
    const refreshed = await fetchPhytoryWizard(workspaceId, slug);
    return {
      receipt,
      state: refreshed.state,
      keyProbes: refreshed.keyProbes,
    };
  }

  return requestJson<{ receipt: WizardSecretReceipt; state: WizardResumeState; keyProbes: WizardKeyProbeResult[] }>(
    `/${encodeURIComponent(slug)}/secret`,
    {
      method: 'POST',
      body: JSON.stringify({
        workspaceId,
        stepId: input.stepId,
        value: input.value,
      }),
    },
  );
}

export async function completePhytoryWizardStep(
  workspaceId: string,
  slug: string,
  input: { stepId: string; paramValue?: string; boundaryConfirmed?: boolean },
): Promise<{ state: WizardResumeState; keyProbes: WizardKeyProbeResult[] }> {
  return requestJson<{ state: WizardResumeState; keyProbes: WizardKeyProbeResult[] }>(
    `/${encodeURIComponent(slug)}/step`,
    {
      method: 'POST',
      body: JSON.stringify({ workspaceId, ...input }),
    },
  );
}

export async function patchPhytoryWizardGitignore(
  workspaceId: string,
  envFile = '.env',
): Promise<{ ok: boolean; isGitRepo: boolean; envFile: string; ignored: boolean; gitignorePath: string }> {
  return requestJson('/gitignore-patch', {
    method: 'POST',
    body: JSON.stringify({ workspaceId, envFile }),
  });
}

export async function archivePhytoryWizard(
  workspaceId: string,
  slug: string,
): Promise<{
  archivedScriptPath: string;
  artifactPath: string;
  scriptValidation: { ok: boolean; checker: string };
  state: WizardResumeState;
}> {
  return requestJson(`/${encodeURIComponent(slug)}/archive`, {
    method: 'POST',
    body: JSON.stringify({ workspaceId }),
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
