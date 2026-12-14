import type { TriageCategory } from './phytory-triage-contract.mjs'
import type { DiagnosticReproKind } from './phytory-diagnostics-contract.mjs'
import type { Brake1CheckStatus } from './phytory-execution-contract.mjs'

export const WORKFLOW_HOOK_SLOTS: readonly ['triageMatchers', 'brake1Validators', 'diagnosticProbes']
export const BRAKE1_VALIDATOR_MODES: readonly ['declarative-check', 'command']

export interface WorkflowTriageMatcherHook {
  id: string
  sourceId: string
  category: TriageCategory
  keywords: string[]
  hint?: string
  label?: string
}

export interface WorkflowBrake1ValidatorHook {
  id: string
  sourceId: string
  name: string
  mode: 'declarative-check' | 'command'
  kind?: 'file-no-pattern' | 'file-non-empty'
  targets?: string[]
  pattern?: string
  command?: string
  args?: string[]
  timeoutMs?: number
  readOnly: true
}

export interface WorkflowDiagnosticProbeHook {
  id: string
  sourceId: string
  title: string
  phase: 1 | 4
  kind?: DiagnosticReproKind
  probeTag?: string
  commandTemplate: string
  description?: string
  readOnly: true
}

export interface ValidatedWorkflowHooks {
  triageMatchers: WorkflowTriageMatcherHook[]
  brake1Validators: WorkflowBrake1ValidatorHook[]
  diagnosticProbes: WorkflowDiagnosticProbeHook[]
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
  options?: { sourceId?: string },
): { ok: true; hooks: ValidatedWorkflowHooks } | { ok: false; error: string }

export function detectForbiddenLedgerOrTruthWriteAttempt(input?: {
  modifiedPaths?: string[]
  payload?: unknown
}): { forbidden: boolean; code: string | null; reason: string | null }

export function normalizeBrake1ValidatorOutput(
  raw: unknown,
  meta?: { id?: string; name?: string; source?: string },
): NormalizedBrake1ValidatorOutput
