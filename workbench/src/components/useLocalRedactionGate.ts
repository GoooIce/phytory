import { useCallback, useState } from 'react';
import {
  confirmPendingLocalRedactionPreview,
  openPendingLocalRedactionPreview,
  updatePendingLocalRedactionExtraTerms,
  type ConfirmedLocalRedactionSubmission,
  type OpenPendingLocalRedactionInput,
  type PendingLocalRedactionPreview,
} from '../lib/local-redaction-policy.ts';

export type {
  ConfirmedLocalRedactionSubmission,
  OpenPendingLocalRedactionInput,
  PendingLocalRedactionPreview,
};

/**
 * Thin React binding over `local-redaction-policy.ts` shared by both Session Mode
 * (`SessionChatPane.tsx`) and Canvas Mode (`ResearchCanvasDraftInput.tsx`).
 */
export function useLocalRedactionGate<TMeta>({
  onAfterCancel,
}: {
  onAfterCancel?: () => void;
} = {}) {
  const [pending, setPending] = useState<PendingLocalRedactionPreview<TMeta> | null>(null);

  const open = useCallback((input: OpenPendingLocalRedactionInput<TMeta>) => {
    setPending(openPendingLocalRedactionPreview(input));
  }, []);

  const addExtraTerm = useCallback((term: string) => {
    setPending((prev) => updatePendingLocalRedactionExtraTerms(prev, { type: 'add', term }));
  }, []);

  const removeExtraTerm = useCallback((term: string) => {
    setPending((prev) => updatePendingLocalRedactionExtraTerms(prev, { type: 'remove', term }));
  }, []);

  const confirm = useCallback(
    (options?: { displaySourceText?: string }): ConfirmedLocalRedactionSubmission<TMeta> | null => {
      if (!pending) return null;
      const submission = confirmPendingLocalRedactionPreview(pending, options);
      setPending(null);
      return submission;
    },
    [pending],
  );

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
    confirm,
    cancel,
    clear,
  };
}
