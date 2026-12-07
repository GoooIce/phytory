import { useCallback, useState } from 'react';
import {
  evaluateLocalRedactionGate,
  type LocalRedactionGateResult,
  type LocalRedactionWiredSource,
} from '../../../packages/workbench-protocols/src/local-redaction-gate.mjs';

export interface PendingLocalRedactionState<TMeta> {
  sourceText: string;
  workspacePath: string | null;
  wiredSources?: readonly LocalRedactionWiredSource[];
  triggeredByQuickTask: boolean;
  quickTaskTitle: string | null;
  extraTerms: string[];
  evaluation: LocalRedactionGateResult;
  meta: TMeta;
}

export interface OpenLocalRedactionInput<TMeta> {
  sourceText: string;
  workspacePath?: string | null;
  wiredSources?: readonly LocalRedactionWiredSource[];
  triggeredByQuickTask: boolean;
  quickTaskTitle: string | null;
  extraTerms?: readonly string[];
  meta: TMeta;
}

/**
 * Pure state transition adding a custom redaction term and synchronously
 * re-evaluating the local deterministic redaction engine.
 */
export function addPendingRedactionExtraTerm<TMeta>(
  prev: PendingLocalRedactionState<TMeta> | null,
  term: string,
): PendingLocalRedactionState<TMeta> | null {
  if (!prev) return prev;
  const cleaned = term.trim();
  if (!cleaned) return prev;
  const nextTerms = prev.extraTerms.some((item) => item.toLowerCase() === cleaned.toLowerCase())
    ? prev.extraTerms
    : [...prev.extraTerms, cleaned];
  return {
    ...prev,
    extraTerms: nextTerms,
    evaluation: evaluateLocalRedactionGate({
      text: prev.sourceText,
      workspacePath: prev.workspacePath,
      ...(prev.wiredSources ? { wiredSources: prev.wiredSources } : {}),
      extraTerms: nextTerms,
    }),
  };
}

/**
 * Pure state transition removing a custom redaction term and synchronously
 * re-evaluating the local deterministic redaction engine.
 */
export function removePendingRedactionExtraTerm<TMeta>(
  prev: PendingLocalRedactionState<TMeta> | null,
  term: string,
): PendingLocalRedactionState<TMeta> | null {
  if (!prev) return prev;
  const nextTerms = prev.extraTerms.filter((item) => item !== term);
  return {
    ...prev,
    extraTerms: nextTerms,
    evaluation: evaluateLocalRedactionGate({
      text: prev.sourceText,
      workspacePath: prev.workspacePath,
      ...(prev.wiredSources ? { wiredSources: prev.wiredSources } : {}),
      extraTerms: nextTerms,
    }),
  };
}

export function createPendingLocalRedactionState<TMeta>(
  input: OpenLocalRedactionInput<TMeta>,
): PendingLocalRedactionState<TMeta> {
  const extraTerms = input.extraTerms ? [...input.extraTerms] : [];
  const workspacePath = input.workspacePath ?? null;
  return {
    sourceText: input.sourceText,
    workspacePath,
    ...(input.wiredSources ? { wiredSources: input.wiredSources } : {}),
    triggeredByQuickTask: input.triggeredByQuickTask,
    quickTaskTitle: input.quickTaskTitle,
    extraTerms,
    evaluation: evaluateLocalRedactionGate({
      text: input.sourceText,
      workspacePath,
      ...(input.wiredSources ? { wiredSources: input.wiredSources } : {}),
      extraTerms,
    }),
    meta: input.meta,
  };
}

/**
 * Shared Local Redaction Gate UI state hook used by both Session Mode
 * (`SessionChatPane.tsx`) and Canvas Mode (`ResearchCanvasDraftInput.tsx`).
 */
export function useLocalRedactionGate<TMeta>({
  initialPending,
  onAfterCancel,
}: {
  initialPending?: () => PendingLocalRedactionState<TMeta> | null;
  onAfterCancel?: () => void;
} = {}) {
  const [pending, setPending] = useState<PendingLocalRedactionState<TMeta> | null>(
    () => (initialPending ? initialPending() : null),
  );

  const open = useCallback((input: OpenLocalRedactionInput<TMeta>) => {
    setPending(createPendingLocalRedactionState(input));
  }, []);

  const addExtraTerm = useCallback((term: string) => {
    setPending((prev) => addPendingRedactionExtraTerm(prev, term));
  }, []);

  const removeExtraTerm = useCallback((term: string) => {
    setPending((prev) => removePendingRedactionExtraTerm(prev, term));
  }, []);

  const cancel = useCallback(() => {
    setPending(null);
    if (onAfterCancel) {
      requestAnimationFrame(onAfterCancel);
    }
  }, [onAfterCancel]);

  const clear = useCallback(() => {
    setPending(null);
  }, []);

  return {
    pending,
    open,
    addExtraTerm,
    removeExtraTerm,
    cancel,
    clear,
  };
}
