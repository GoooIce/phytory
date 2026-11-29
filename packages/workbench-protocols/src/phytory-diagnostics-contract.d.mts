import type { RedactionMatch, RedactionOptions } from './redaction.mjs';

export type DiagnosticPhaseNumber = 1 | 2 | 3 | 4 | 5 | 6;
export type DiagnosticReproKind = 'unit-test' | 'cli-http' | 'numeric-drift' | 'hitl-script';
export type DiagnosticHypothesisStatus = 'pending' | 'testing' | 'falsified' | 'confirmed' | 'excluded';
export type DiagnosticProbeVerdict = 'falsified' | 'supported' | 'inconclusive';

export interface DiagnosticPhaseDescriptor {
  readonly phase: DiagnosticPhaseNumber;
  readonly key: string;
  readonly label: string;
  readonly shortLabel: string;
}

export interface DiagnosticRedReproRecord {
  id: string;
  kind: DiagnosticReproKind;
  command: string;
  exitCode: number;
  status: 'failed';
  output: string;
  recordedAt: string;
}

export interface DiagnosticMinimizationRecord {
  command: string;
  inputSummary: string;
  notes: string;
  updatedAt: string | null;
}

export interface DiagnosticHypothesisRecord {
  id: string;
  rank: number;
  statement: string;
  falsificationTest: string;
  status: DiagnosticHypothesisStatus;
  excluded: boolean;
}

export interface DiagnosticProbeRecord {
  id: string;
  tag: string;
  hypothesisId: string | null;
  variable: string;
  observation: string;
  verdict: DiagnosticProbeVerdict;
  recordedAt: string;
}

export interface DiagnosticRegressionFixRecord {
  command: string;
  exitCode: number | null;
  status: 'not_run' | 'passed' | 'failed';
  output: string;
  summary: string;
  recordedAt: string | null;
}

export interface DiagnosticMissingSeamFinding {
  recorded: boolean;
  summary: string;
  targetPath: string;
  recordedAt: string | null;
}

export interface DiagnosticCleanupChecklistItem {
  id: string;
  label: string;
  required: boolean;
  checked: boolean;
}

export interface DiagnosticLoopState {
  phase: DiagnosticPhaseNumber;
  redRepros: DiagnosticRedReproRecord[];
  minimization: DiagnosticMinimizationRecord;
  hypotheses: DiagnosticHypothesisRecord[];
  probes: DiagnosticProbeRecord[];
  regressionFix: DiagnosticRegressionFixRecord;
  missingSeamFinding: DiagnosticMissingSeamFinding;
  cleanupChecklist: DiagnosticCleanupChecklistItem[];
  redactionCount: number;
}

export const DIAGNOSTIC_PHASES: readonly DiagnosticPhaseDescriptor[];
export const DIAGNOSTIC_REPRO_KINDS: readonly DiagnosticReproKind[];
export const DIAGNOSTIC_REPRO_KIND_LABELS: Readonly<Record<DiagnosticReproKind, string>>;
export const DIAGNOSTIC_HYPOTHESIS_STATUSES: readonly DiagnosticHypothesisStatus[];
export const DIAGNOSTIC_PROBE_VERDICTS: readonly DiagnosticProbeVerdict[];
export const DEBUG_PROBE_TAG_RE: RegExp;
export const DEFAULT_CLEANUP_CHECKLIST: readonly DiagnosticCleanupChecklistItem[];

export function createInitialDiagnosticState(): DiagnosticLoopState;
export function normalizeDiagnosticState(raw: unknown): DiagnosticLoopState;
export function hasRecordedRedRepro(state: DiagnosticLoopState | unknown): boolean;
export function isPhase5Satisfied(state: DiagnosticLoopState | unknown): boolean;
export function canAdvanceDiagnosticPhase(
  state: DiagnosticLoopState | unknown,
  targetPhase: DiagnosticPhaseNumber | number,
): { ok: true; phase: DiagnosticPhaseNumber } | { ok: false; code: string; error: string };
export function validateDebugProbeTag(tag: unknown): { ok: true; tag: string } | { ok: false; code: string; error: string };
export function recordRedRepro(
  state: DiagnosticLoopState | unknown,
  input: { id?: string; kind?: DiagnosticReproKind; command: string; exitCode: number; output: string },
  nowIso?: string,
): { ok: true; entry: DiagnosticRedReproRecord; state: DiagnosticLoopState } | { ok: false; code: string; error: string };
export function updateMinimization(
  state: DiagnosticLoopState | unknown,
  input: { command?: string; inputSummary?: string; notes?: string },
  nowIso?: string,
): { ok: true; state: DiagnosticLoopState };
export function setHypotheses(
  state: DiagnosticLoopState | unknown,
  rawHypotheses: Array<{ id?: string; statement: string; falsificationTest?: string; status?: DiagnosticHypothesisStatus; excluded?: boolean }>,
): { ok: true; state: DiagnosticLoopState } | { ok: false; code: string; error: string };
export function reorderHypotheses(
  state: DiagnosticLoopState | unknown,
  fromIndex: number,
  toIndex: number,
): { ok: true; state: DiagnosticLoopState } | { ok: false; code: string; error: string };
export function reorderHypothesesByIds(
  state: DiagnosticLoopState | unknown,
  orderedIds: readonly string[],
): { ok: true; state: DiagnosticLoopState } | { ok: false; code: string; error: string };
export function toggleHypothesisExcluded(
  state: DiagnosticLoopState | unknown,
  hypothesisId: string,
  excluded?: boolean,
): { ok: true; state: DiagnosticLoopState } | { ok: false; code: string; error: string };
export function recordSingleVariableProbe(
  state: DiagnosticLoopState | unknown,
  input: { id?: string; tag: string; hypothesisId?: string | null; variable: string; observation: string; verdict?: DiagnosticProbeVerdict },
  nowIso?: string,
): { ok: true; entry: DiagnosticProbeRecord; state: DiagnosticLoopState } | { ok: false; code: string; error: string };
export function recordRegressionVerification(
  state: DiagnosticLoopState | unknown,
  input: { command: string; exitCode: number; output?: string; summary?: string },
  nowIso?: string,
): { ok: true; state: DiagnosticLoopState } | { ok: false; code: string; error: string };
export function recordMissingSeamFinding(
  state: DiagnosticLoopState | unknown,
  input: { summary: string; targetPath?: string },
  nowIso?: string,
): { ok: true; state: DiagnosticLoopState } | { ok: false; code: string; error: string };
export function toggleCleanupItem(
  state: DiagnosticLoopState | unknown,
  itemId: string,
  checked?: boolean,
): { ok: true; state: DiagnosticLoopState } | { ok: false; code: string; error: string };
export function canCompleteDiagnosticLoop(
  state: DiagnosticLoopState | unknown,
): { ok: true; missingItems: string[] } | { ok: false; code: string; error: string; missingItems: string[] };
export function redactDiagnosticState(
  state: DiagnosticLoopState | unknown,
  options?: RedactionOptions,
): { state: DiagnosticLoopState; redactedCount: number; matches: RedactionMatch[] };
export function renderDiagnosticMarkdownBody(state: DiagnosticLoopState | unknown): string;
