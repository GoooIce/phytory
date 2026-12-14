/**
 * Shared Session Mode generative-surface intent policy & dispatcher (#243).
 *
 * Single source of truth used by both `SessionChatPane` and `ReportStageCard` /
 * `ReportStageBlocksSurface` so entity-citation payloads, read-only intent gating,
 * and prefill gating never drift across Session Mode panes.
 */
import type { SurfaceIntent } from '../lib/generative-surface/index.ts';
import {
  canWriteGraph,
  type GraphWriteLockState,
} from '../lib/canvas-graph-transaction.ts';
import {
  getSessionComposerDraft,
  setSessionComposerDraft,
} from '../lib/session-draft-store.ts';
import { useSessionStageStore } from '../lib/session-stage-store.ts';
import { useWorkbench } from '../store.ts';
import type { StageEntityCitePayload } from './stage-blocks.tsx';

export type ExternalSurfaceIntent = Exclude<SurfaceIntent, { type: 'local_state' }>;

export interface SessionSurfaceIntentPolicyOptions {
  /** Caller-level read-only gate (e.g. Report Stage `presentationMode` or streaming). */
  readOnly?: boolean;
  /** Session Mode composer write-lock override (blocks `prefill_followup` only). */
  writeBlocked?: boolean;
}

export type SessionSurfaceIntentDispatchResult =
  | 'blocked'
  | 'delegated'
  | 'applied'
  | 'queued_prefill';

export interface DispatchSessionSurfaceIntentOptions extends SessionSurfaceIntentPolicyOptions {
  workspaceId?: string | null;
  fallbackWorkspaceId?: string | null;
  /** Source prefix for synthesized entity citations (e.g. `'chat'` or report card ID). */
  citationSourceId: string;
  onSurfaceIntent?: (intent: ExternalSurfaceIntent) => void;
  onCiteEntity?: (chip: StageEntityCitePayload) => void;
  prefillTarget?:
    | {
        mode: 'composer-direct';
        sessionId: string | null;
        onDraftApplied?: (prompt: string) => void;
      }
    | {
        mode: 'stage-queue';
      };
}

/**
 * Build a uniform citation chip payload for `@CiteEntity` intents across both
 * `SessionChatPane` and `ReportStageCard`.
 */
export function buildEntityCitationPayload(
  sourceId: string,
  entity: { key: string; value: string; label?: string },
): StageEntityCitePayload {
  return {
    reportId: `${sourceId}:entity:${entity.key}:${entity.value}`,
    title: entity.label || `${entity.key}=${entity.value}`,
    snapshotSummary: `${entity.key}: ${entity.value}`,
  };
}

/**
 * Session-scoped read-only lock for non-mutating Session Mode intents (`stage_action`,
 * `cite_entity`, `locate_source`). Intentionally decoupled from Canvas-only
 * `recordPresentation`, while strictly honoring caller `readOnly` (including Stage
 * `presentationMode`), global `readOnly`, `switchingProject`, `projectRecovery`,
 * and `tutorialActive`.
 */
export function isSessionReadOnlyLocked(
  state: GraphWriteLockState,
  options?: { readOnly?: boolean },
): boolean {
  if (options?.readOnly) return true;
  if (state.readOnly) return true;
  if (state.switchingProject) return true;
  if (state.projectRecovery !== null && state.projectRecovery !== undefined) return true;
  if (state.tutorialActive) return true;
  return false;
}

/**
 * Write-lock predicate for `prefill_followup` in Session Mode. Strictly blocks
 * whenever caller `readOnly` (including Stage `presentationMode`), caller
 * `writeBlocked`, or the live store write-lock (`canWriteGraph`) is active.
 */
export function isSessionPrefillBlocked(
  state: GraphWriteLockState,
  options?: SessionSurfaceIntentPolicyOptions,
): boolean {
  if (options?.readOnly || options?.writeBlocked) return true;
  return !canWriteGraph(state, 'graph-edit').ok;
}

/**
 * Unified per-intent gating predicate for Session Mode `<GenerativeSurface>` instances
 * and intent dispatchers.
 */
export function canDispatchSessionSurfaceIntent(
  intent: ExternalSurfaceIntent,
  state: GraphWriteLockState,
  options?: SessionSurfaceIntentPolicyOptions,
): boolean {
  if (intent.type === 'prefill_followup') {
    return !isSessionPrefillBlocked(state, options);
  }
  return !isSessionReadOnlyLocked(state, options);
}

/**
 * Single shared Session Mode dispatcher for external `<GenerativeSurface>` intents.
 */
export function dispatchSessionSurfaceIntent(
  intent: ExternalSurfaceIntent,
  options: DispatchSessionSurfaceIntentOptions,
): SessionSurfaceIntentDispatchResult {
  const liveState = useWorkbench.getState();
  if (!canDispatchSessionSurfaceIntent(intent, liveState, options)) {
    return 'blocked';
  }
  if (options.onSurfaceIntent) {
    options.onSurfaceIntent(intent);
    return 'delegated';
  }
  const targetWsId = options.workspaceId ?? options.fallbackWorkspaceId ?? null;
  const store = useSessionStageStore.getState();

  switch (intent.type) {
    case 'stage_action':
      void store.applyStageAction(targetWsId, {
        action: intent.actionName,
        ...intent.params,
      });
      return 'applied';

    case 'cite_entity': {
      const chip = buildEntityCitationPayload(options.citationSourceId, intent.entity);
      if (options.onCiteEntity) {
        options.onCiteEntity(chip);
      } else {
        store.citeReport(targetWsId, chip);
      }
      return 'applied';
    }

    case 'prefill_followup': {
      if (options.prefillTarget?.mode === 'composer-direct') {
        const currentDraft = getSessionComposerDraft(targetWsId, options.prefillTarget.sessionId);
        if (currentDraft.trim() !== '') {
          store.setComposerPrefillDraft(targetWsId, { text: intent.prompt });
          return 'queued_prefill';
        }
        setSessionComposerDraft(targetWsId, options.prefillTarget.sessionId, intent.prompt);
        store.consumeComposerPrefillDraft(targetWsId);
        options.prefillTarget.onDraftApplied?.(intent.prompt);
        return 'applied';
      }
      store.setComposerPrefillDraft(targetWsId, { text: intent.prompt });
      return 'applied';
    }

    case 'locate_source':
      return 'applied';
  }
}
