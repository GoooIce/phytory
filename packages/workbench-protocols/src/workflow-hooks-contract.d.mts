import type { TriageCategory } from './phytory-triage-contract.mjs'
import type { DiagnosticReproKind } from './phytory-diagnostics-contract.mjs'
import type { Brake1CheckStatus } from './phytory-execution-contract.mjs'

export const WORKFLOW_HOOK_SLOTS: readonly ['triageMatchers', 'brake1Validators', 'diagnosticProbes']
export const BRAKE1_VALIDATOR_MODES: readonly ['declarative-check', 'command', 'sidecar']

export interface DomainTriageMatcherHook {
  id: string
  packId: string
  category: TriageCategory
  keywords: string[]
  hint?: string
  label?: string
}

export interface DomainBrake1ValidatorHook {
  id: string
  packId: string
  name: string
  mode: 'declarative-check' | 'command' | 'sidecar'
  kind?: 'file-no-pattern' | 'file-non-empty'
  targets?: string[]
  pattern?: string
  command?: string
  args?: string[]
  endpoint?: string
  method?: 'GET' | 'POST'
  timeoutMs?: number
  readOnly: true
}

export interface DomainDiagnosticProbeHook {
  id: string
  packId: string
  title: string
  phase: 1 | 4
  kind?: DiagnosticReproKind
  probeTag?: string
  commandTemplate: string
  description?: string
  readOnly: true
}

export interface ValidatedWorkflowHooks {
  triageMatchers: DomainTriageMatcherHook[]
  brake1Validators: DomainBrake1ValidatorHook[]
  diagnosticProbes: DomainDiagnosticProbeHook[]
}

export interface NormalizedBrake1ValidatorOutput {
  id: string
  name: string
  source: string
  status: Brake1CheckStatus
  summary: string
  evidence?: string
  logs?: string
  readOnly: true
}

export function validateWorkflowHooks(
  rawHooks: unknown,
  options?: { packId?: string; hasSidecar?: boolean; requireDeclaredSidecar?: boolean },
): { ok: true; hooks: ValidatedWorkflowHooks } | { ok: false; error: string }

export function detectForbiddenLedgerOrTruthWriteAttempt(input?: {
  modifiedPaths?: string[]
  payload?: unknown
}): { forbidden: boolean; code: string | null; reason: string | null }

export function normalizeBrake1ValidatorOutput(
  raw: unknown,
  meta?: { id?: string; name?: string; source?: string },
): NormalizedBrake1ValidatorOutput
