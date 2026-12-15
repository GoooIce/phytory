/**
 * Headless Canvas Node Actions module (ADR-0030, ADR-0033, Ticket #268 / Spec #261).
 *
 * Consolidates the 5 duplicated UI action families across Canvas cards, right drawer,
 * and node context menu behind one headless, port-injectable interface:
 *   1. Turn error / cancel / running recovery (`ThoughtNodeCard` & `CanvasRightDrawer`)
 *   2. Card Interactive View 5-step validation, mode toggle, local-state persistence,
 *      and manual re-evaluation (`ThoughtNodeCard` & `NodeContextMenu`)
 *   3. Rejected Exploration toggle-with-undo & reason autosave session (`NodeContextMenu` & `CanvasRightDrawer`)
 *   4. Execution Channel override resolution & diffing (`CanvasDraftNodeCard` & `NodeContextMenu` / `NodeContextMenuPanels`)
 *   5. Answer citation context assembly & 1800ms clipboard copy timer, IME-safe inline rename
 *      state machine, and async host-backed triage->diagnostic + domain-doc proposal conflict
 *      apply/authorize/undo/dismiss workflows.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  isCardInteractiveViewAllowedForNode,
  normalizeCardInteractiveViewRecord,
  sliceMarkdownForCardView,
  validateCardViewDecision,
  type CardInteractiveViewLocalState,
  type CardViewMode,
} from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';
import type {
  DomainDocProposal,
  DomainDocReceipt,
} from '../../../packages/workbench-protocols/src/phytory-domain-docs.mjs';
import type { WorkItemRecord } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { isImeComposing, type ImeKeyEventLike } from './a11y.ts';
import { writeClipboardText } from './browser-compat.ts';
import type { CarriedSessionAncestors } from './canvas-context-topology.ts';
import { canWriteGraph, type GraphWriteExpectation } from './canvas-graph-transaction.ts';
import { classifyTurnError, getCanvasCopy } from './canvas-i18n.ts';
import { findMountedWorkspacePathNode } from './canvas-mention-autocomplete.ts';
import { getWayfinderCopy, getWorkItemCardCopy } from './canvas-specialty-i18n.ts';
import {
  cancelDshTurn,
  reopenFailedDshDraft,
  resumeFailedDshTurn,
  retryThoughtNodeRequest,
  sendDshTurn,
  syncDshTurnFromSession,
  type ResearchQuestionAnswer,
} from './canvas-turn/index.ts';
import { regenerateNodeCardInteractiveView } from './card-interactive-view-orchestrator.ts';
import {
  collectAdoptedDomainProposals,
  markDomainReceiptUndone,
  mergeDomainReceipts,
  type DomainDocConflictBlockState,
  type ScopedDomainDocProposal,
} from './domain-model-session.ts';
import { toCanvasModelId } from './dsh-model-id.ts';
import {
  localizeReasoningEffortOption,
  reconcileReasoningEffort,
  resolveModelCatalogEntry,
  shortModelDisplayName,
  type ResolvedModelCatalogEntry,
} from './execution-channel.ts';
import type { DshPresetOption, HostModelCatalog } from './host-bridge.ts';
import type { InlineCitationContext, ResolvedInlineCitation } from './inline-citations.ts';
import type { SourceExcerptAnchor, SourceHighlightTarget } from './materials/types.ts';
import type { RejectedExplorationState, WorkbenchNode, WorkbenchNodeData } from './model.ts';
import { createPhytoryDiagnosticLoop } from './phytory-diagnostics-client.ts';
import { ensureGuardedProvenanceEdgeOnStore } from './phytory-writeback.ts';
import {
  DomainDocConflictError,
  applyDomainDocProposalApi,
  undoDomainDocReceiptApi,
} from './phytory-planning-client.ts';
import { workItemNodeId } from './phytory-projection.ts';
import type { TurnProvenanceSnapshot, TurnToolReadReceipt } from './provenance-types.ts';
import { buildSourceHighlightFromExcerpt } from './research-excerpt.ts';
import type { WorkbenchLocale } from './settings.ts';
import { researchQuestionIdentityIssues } from './structured-research/index.ts';
import {
  defaultWorkspaceBindingCoordinator,
  useWorkbench,
  type WorkbenchState,
} from '../store.ts';

export type NotifyFn = (
  tone: 'success' | 'info' | 'error',
  message: string,
  options?: {
    undoable?: boolean;
    actionLabel?: string;
    onUndo?: () => void;
  },
) => void;

export interface WorkbenchReadPort<TState = WorkbenchState> {
  getState: () => TState;
}

// ── 1. Turn Error / Cancel / Running Recovery ────────────────────────────────

export type ClassifiedTurnErrorView = ReturnType<typeof classifyTurnError>;

export interface TurnErrorRecoveryView {
  readonly classified: ClassifiedTurnErrorView;
  readonly hasSessionId: boolean;
  readonly primaryAction: 'resume' | 'retry';
}

export function resolveTurnErrorRecoveryView(
  data: Pick<WorkbenchNodeData, 'dshTurnError' | 'dshSessionId'>,
  options?: {
    locale?: WorkbenchLocale;
    fallbackErrorText?: string;
  },
): TurnErrorRecoveryView {
  const locale = options?.locale ?? 'zh';
  const hasSessionId = Boolean(data.dshSessionId);
  const rawError = data.dshTurnError || options?.fallbackErrorText;
  const classified = classifyTurnError(rawError, {
    locale,
    hasSessionId,
  });
  return {
    classified,
    hasSessionId,
    primaryAction: hasSessionId ? 'resume' : 'retry',
  };
}

export interface TurnRecoveryDeps {
  resumeFailedTurn?: typeof resumeFailedDshTurn;
  sendTurn?: typeof sendDshTurn;
  reopenFailedDraft?: typeof reopenFailedDshDraft;
  cancelTurn?: typeof cancelDshTurn;
  syncTurnFromSession?: typeof syncDshTurnFromSession;
  retryStructuredRequest?: typeof retryThoughtNodeRequest;
  notify?: NotifyFn;
}

function defaultNotify(): NotifyFn {
  return (tone, message, options) => {
    useWorkbench.getState().notify(tone, message, options);
  };
}

export async function recoverFailedThoughtTurn(
  nodeId: string,
  data: WorkbenchNodeData,
  deps: TurnRecoveryDeps = {},
): Promise<'resumed' | 'retried' | 'error'> {
  const notify = deps.notify ?? defaultNotify();
  const resumeFn = deps.resumeFailedTurn ?? resumeFailedDshTurn;
  const sendFn = deps.sendTurn ?? sendDshTurn;
  try {
    if (data.dshSessionId) {
      await resumeFn(nodeId, data);
      return 'resumed';
    }
    await sendFn(nodeId, data.question, {
      preset: data.dshPreset,
      model: data.dshModel,
      reasoningEffort: data.dshReasoningEffort,
    });
    return 'retried';
  } catch (caught) {
    notify('error', caught instanceof Error ? caught.message : String(caught));
    return 'error';
  }
}

export function editAndRetryThoughtTurn(
  nodeId: string,
  deps: Pick<TurnRecoveryDeps, 'reopenFailedDraft'> = {},
): void {
  const reopenFn = deps.reopenFailedDraft ?? reopenFailedDshDraft;
  reopenFn(nodeId, { openChannelOverride: true });
}

export async function stopRunningThoughtTurn(
  nodeId: string,
  options?: { locale?: WorkbenchLocale },
  deps: Pick<TurnRecoveryDeps, 'cancelTurn' | 'notify'> = {},
): Promise<{ ok: boolean; error?: string }> {
  const locale = options?.locale ?? useWorkbench.getState().locale;
  const notify = deps.notify ?? defaultNotify();
  const cancelFn = deps.cancelTurn ?? cancelDshTurn;
  try {
    const res = await cancelFn(nodeId);
    if (res.ok) {
      notify('info', locale === 'en' ? 'Stop request sent' : '已发送停止生成请求');
    } else {
      notify('error', res.error || (locale === 'en' ? 'Failed to stop generation' : '停止生成失败'));
    }
    return res;
  } catch (caught) {
    const error = caught instanceof Error ? caught.message : String(caught);
    notify('error', error);
    return { ok: false, error };
  }
}

export async function syncThoughtTurnFromSessionWithToast(
  nodeId: string,
  options?: {
    locale?: WorkbenchLocale;
    toastOnStatus?: boolean;
  },
  deps: Pick<TurnRecoveryDeps, 'syncTurnFromSession' | 'notify'> = {},
): Promise<string> {
  const locale = options?.locale ?? useWorkbench.getState().locale;
  const toastOnStatus = options?.toastOnStatus !== false;
  const notify = deps.notify ?? defaultNotify();
  const syncFn = deps.syncTurnFromSession ?? syncDshTurnFromSession;
  try {
    const status = await syncFn(nodeId);
    if (toastOnStatus) {
      if (status === 'completed') {
        notify('success', locale === 'en' ? 'Synced latest completed result from session' : '已从会话同步最新完成结果');
      } else if (status === 'running') {
        notify('info', locale === 'en' ? 'Session is still running; refreshed latest progress' : '会话仍在运行中，已刷新最新进度');
      } else if (status === 'missing') {
        notify('error', locale === 'en' ? 'Could not find matching turn in session log' : '未在会话日志中找到对应回合');
      }
    }
    return status;
  } catch (caught) {
    notify('error', caught instanceof Error ? caught.message : String(caught));
    return 'error';
  }
}

export async function retryStructuredThoughtNodeRequest(
  nodeId: string,
  question: string,
  deps: Pick<TurnRecoveryDeps, 'retryStructuredRequest' | 'notify'> = {},
): Promise<boolean> {
  if (question.trim() === '') return false;
  const notify = deps.notify ?? defaultNotify();
  const issues = researchQuestionIdentityIssues(question);
  if (issues.length > 0) {
    notify('error', issues.join('\n'));
    return false;
  }
  const retryFn = deps.retryStructuredRequest ?? retryThoughtNodeRequest;
  try {
    const result = await retryFn(nodeId);
    notify(
      result.mode === 'inline-dsh' || result.delivery === 'sent' ? 'success' : 'info',
      result.message,
    );
    return true;
  } catch (caught) {
    notify('error', caught instanceof Error ? caught.message : String(caught));
    return false;
  }
}

// ── 2. Card Interactive View Validation, Toggling & Manual Regeneration ──────

export type SlicedCardMarkdown = ReturnType<typeof sliceMarkdownForCardView>;
export type ValidatedCardInteractiveViewRecord = NonNullable<
  ReturnType<typeof normalizeCardInteractiveViewRecord>
>;

export interface ValidatedCardInteractiveViewResult {
  readonly allowed: boolean;
  readonly canManage: boolean;
  readonly sliced: SlicedCardMarkdown | null;
  readonly activeView: ValidatedCardInteractiveViewRecord | null;
}

/**
 * Single 5-step Card Interactive View validator shared by `ThoughtNodeCard` and `NodeContextMenu`:
 *   1. `isCardInteractiveViewAllowedForNode(data)`
 *   2. Non-streaming & non-empty response (`running` / `waiting` gating)
 *   3. Deterministic `sliceMarkdownForCardView(data.response)`
 *   4. `normalizeCardInteractiveViewRecord(data.cardInteractiveView)`
 *   5. Fingerprint match + `validateCardViewDecision` (`blocks.length > 0`)
 */
export function resolveValidatedCardInteractiveView(
  data: WorkbenchNodeData,
  options?: {
    canMutateNode?: boolean;
    allowWhileWaiting?: boolean;
  },
): ValidatedCardInteractiveViewResult {
  const allowed = isCardInteractiveViewAllowedForNode(data);
  const turnState = data.dshTurnState;
  const isRunningOrWaiting = turnState === 'running'
    || (!options?.allowWhileWaiting && turnState === 'waiting');
  const hasResponse = data.response.trim() !== '';
  const canManage = Boolean((options?.canMutateNode ?? true) && allowed && hasResponse && turnState !== 'running' && turnState !== 'waiting');

  if (!allowed || data.response === '' || turnState === 'running' || (options?.allowWhileWaiting === false && turnState === 'waiting')) {
    return {
      allowed,
      canManage,
      sliced: null,
      activeView: null,
    };
  }

  const sliced = sliceMarkdownForCardView(data.response);
  if (isRunningOrWaiting && options?.allowWhileWaiting !== true) {
    return {
      allowed,
      canManage,
      sliced,
      activeView: null,
    };
  }

  if (!data.cardInteractiveView) {
    return {
      allowed,
      canManage,
      sliced,
      activeView: null,
    };
  }

  const normalized = normalizeCardInteractiveViewRecord(data.cardInteractiveView);
  if (!normalized || normalized.selectedBlocks.length === 0) {
    return {
      allowed,
      canManage,
      sliced,
      activeView: null,
    };
  }
  if (normalized.responseFingerprint !== sliced.responseFingerprint) {
    return {
      allowed,
      canManage,
      sliced,
      activeView: null,
    };
  }
  const validated = validateCardViewDecision(
    { shouldUpgrade: true, blocks: normalized.selectedBlocks },
    sliced,
  );
  if (!validated || !validated.shouldUpgrade || validated.blocks.length === 0) {
    return {
      allowed,
      canManage,
      sliced,
      activeView: null,
    };
  }
  return {
    allowed,
    canManage,
    sliced,
    activeView: normalized,
  };
}

export interface CardInteractiveViewMutationPort {
  updateNodeData: (id: string, patch: Partial<WorkbenchNodeData>, record?: boolean) => void;
}

export function setNodeCardInteractiveViewMode(
  nodeId: string,
  activeView: ValidatedCardInteractiveViewRecord | null | undefined,
  nextMode: CardViewMode,
  port: CardInteractiveViewMutationPort = useWorkbench.getState(),
): boolean {
  if (!activeView || activeView.mode === nextMode) return false;
  port.updateNodeData(
    nodeId,
    {
      cardInteractiveView: {
        ...activeView,
        mode: nextMode,
      },
    },
    false,
  );
  return true;
}

export function toggleNodeCardInteractiveViewMode(
  nodeId: string,
  activeView: ValidatedCardInteractiveViewRecord | null | undefined,
  port: CardInteractiveViewMutationPort = useWorkbench.getState(),
): CardViewMode | null {
  if (!activeView) return null;
  const nextMode: CardViewMode = activeView.mode === 'interactive' ? 'compact_text' : 'interactive';
  setNodeCardInteractiveViewMode(nodeId, activeView, nextMode, port);
  return nextMode;
}

export function updateNodeCardInteractiveViewLocalState(
  nodeId: string,
  activeView: ValidatedCardInteractiveViewRecord | null | undefined,
  nextLocalState: CardInteractiveViewLocalState | undefined,
  port: CardInteractiveViewMutationPort = useWorkbench.getState(),
): boolean {
  if (!activeView) return false;
  const nextRecord: ValidatedCardInteractiveViewRecord = { ...activeView };
  if (nextLocalState) {
    nextRecord.localState = nextLocalState;
  } else {
    delete nextRecord.localState;
  }
  port.updateNodeData(nodeId, { cardInteractiveView: nextRecord }, false);
  return true;
}

export function triggerCardInteractiveViewRegeneration(
  nodeId: string,
  regenerateFn: (id: string) => Promise<boolean> = regenerateNodeCardInteractiveView,
): Promise<boolean> {
  return regenerateFn(nodeId);
}

// ── 3. Rejected Exploration Toggle-with-Undo & Reason Autosave Session ───────

export interface RejectedExplorationStoreSlice {
  readonly nodes: readonly WorkbenchNode[];
  readonly projectId: string | null;
  readonly bindingEpoch: number;
  readonly locale: WorkbenchLocale;
  setNodeRejectedExploration: (id: string, rejected: boolean, reason?: string) => boolean;
  updateNodeRejectedExplorationReason: (id: string, reason?: string) => boolean;
  notify: NotifyFn;
}

export function toggleNodeRejectedExplorationWithUndo(
  nodeId: string,
  locale?: WorkbenchLocale,
  store: WorkbenchReadPort<RejectedExplorationStoreSlice> = useWorkbench,
): { changed: boolean; rejected: boolean } {
  const beforeState = store.getState();
  const effectiveLocale = locale ?? beforeState.locale;
  const beforeNode = beforeState.nodes.find((candidate) => candidate.id === nodeId);
  if (!beforeNode) return { changed: false, rejected: false };
  const wasRejected = Boolean(beforeNode.data.rejectedExploration);
  const nextRejected = !wasRejected;
  const capturedProjectId = beforeState.projectId ?? null;
  const capturedBindingEpoch = beforeState.bindingEpoch;
  const changed = store.getState().setNodeRejectedExploration(nodeId, nextRejected);
  const isNowRejected = Boolean(
    store.getState().nodes.find((candidate) => candidate.id === nodeId)?.data.rejectedExploration,
  );
  if (!changed) {
    return { changed: false, rejected: isNowRejected };
  }
  const copy = getCanvasCopy(effectiveLocale).contextMenu;
  if (isNowRejected) {
    store.getState().notify('info', copy.toastBranchRejected, {
      undoable: true,
      actionLabel: copy.toastUndo,
      onUndo: () => {
        const live = store.getState();
        if (
          (live.projectId ?? null) !== capturedProjectId
          || live.bindingEpoch !== capturedBindingEpoch
        ) {
          return;
        }
        live.setNodeRejectedExploration(nodeId, false);
      },
    });
  } else {
    store.getState().notify('info', copy.toastBranchRestored);
  }
  return { changed: true, rejected: isNowRejected };
}

export function getRejectedExplorationSectionKey(
  nodeId: string,
  rejected: RejectedExplorationState,
): string {
  return `${nodeId}:${rejected.rejectedAt}`;
}

export interface RejectedReasonAutoSaveKeyEvent extends ImeKeyEventLike {
  readonly key: string;
  readonly preventDefault?: () => void;
}

export interface RejectedReasonAutoSaveSession {
  syncContext: (next: { nodeId: string; readOnly: boolean }) => void;
  syncExternalReason: (externalReason: string | undefined) => string;
  setDraft: (nextDraft: string) => void;
  getDraft: () => string;
  flush: () => boolean;
  handleBlur: (options?: { movingToRestoreButton?: boolean }) => boolean;
  handleKeyDown: (event: RejectedReasonAutoSaveKeyEvent, localComposing?: boolean) => boolean;
  restoreBranch: () => boolean;
  unmount: () => boolean;
}

export function createRejectedReasonAutoSaveSession(
  initial: {
    nodeId: string;
    initialReason?: string;
    readOnly: boolean;
  },
  store: WorkbenchReadPort<
    Pick<
      RejectedExplorationStoreSlice,
      'setNodeRejectedExploration' | 'updateNodeRejectedExplorationReason'
    >
  > = useWorkbench,
): RejectedReasonAutoSaveSession {
  let currentNodeId = initial.nodeId;
  let currentReadOnly = initial.readOnly;
  let currentDraft = initial.initialReason ?? '';
  let skipFlushOnUnmount = false;

  const flush = (): boolean => {
    if (currentReadOnly || skipFlushOnUnmount) return false;
    return store.getState().updateNodeRejectedExplorationReason(currentNodeId, currentDraft);
  };

  return {
    syncContext(next) {
      currentNodeId = next.nodeId;
      currentReadOnly = next.readOnly;
    },
    syncExternalReason(externalReason) {
      currentDraft = externalReason ?? '';
      return currentDraft;
    },
    setDraft(nextDraft) {
      currentDraft = nextDraft;
    },
    getDraft() {
      return currentDraft;
    },
    flush,
    handleBlur(options) {
      if (options?.movingToRestoreButton) return false;
      return flush();
    },
    handleKeyDown(event, localComposing = false) {
      if (event.key !== 'Enter' || isImeComposing(event, localComposing)) {
        return false;
      }
      event.preventDefault?.();
      return flush();
    },
    restoreBranch() {
      if (currentReadOnly) return false;
      skipFlushOnUnmount = true;
      const changed = store.getState().setNodeRejectedExploration(currentNodeId, false);
      if (!changed) {
        skipFlushOnUnmount = false;
        return false;
      }
      return true;
    },
    unmount() {
      if (skipFlushOnUnmount) return false;
      return flush();
    },
  };
}

// ── 4. Execution Channel Override Resolution & Diffing ───────────────────────

export interface ExecutionChannelPickerView {
  readonly currentPreset: string;
  readonly currentModel: string;
  readonly currentEffort: string;
  readonly resolvedModel: ResolvedModelCatalogEntry;
  readonly reconciledEffort: string;
  readonly localizedEfforts: ReadonlyArray<{ id: string; name?: string }>;
  readonly hostDefaultLabel: string;
}

export function resolveExecutionChannelPickerView(params: {
  dshPreset?: string;
  dshModel?: string;
  dshReasoningEffort?: string;
  agentPreset: string;
  agentModel: string;
  agentReasoningEffort: string;
  catalog: HostModelCatalog;
  locale: WorkbenchLocale;
}): ExecutionChannelPickerView {
  const {
    dshPreset,
    dshModel,
    dshReasoningEffort,
    agentPreset,
    agentModel,
    agentReasoningEffort,
    catalog,
    locale,
  } = params;
  const currentPreset = dshPreset ?? agentPreset;
  const currentModel = toCanvasModelId(dshModel ?? agentModel);
  const currentEffort = dshReasoningEffort !== undefined ? dshReasoningEffort : agentReasoningEffort;
  const resolvedModel = resolveModelCatalogEntry(currentModel, catalog);
  const reconciledEffort = reconcileReasoningEffort(currentEffort, resolvedModel);
  const localizedEfforts = resolvedModel.efforts.map((effort) =>
    localizeReasoningEffortOption(effort, locale),
  );
  const hostDefaultResolved = resolveModelCatalogEntry('harness/agent', catalog);
  const fallbackDefaultModel = (catalog.defaultSelection ?? catalog.default)?.model;
  const hostDefaultLabel = hostDefaultResolved.model
    ? shortModelDisplayName(hostDefaultResolved.model, locale)
    : (fallbackDefaultModel ? shortModelDisplayName(fallbackDefaultModel, locale) : '');

  return {
    currentPreset,
    currentModel,
    currentEffort,
    resolvedModel,
    reconciledEffort,
    localizedEfforts,
    hostDefaultLabel,
  };
}

export interface ComputeExecutionChannelOverridePatchInput {
  presetDraft?: string;
  modelDraft: string;
  effortDraft: string;
  agentPreset?: string;
  agentModel: string;
  agentReasoningEffort: string;
  catalog: HostModelCatalog;
  presets?: readonly DshPresetOption[];
  includePreset?: boolean;
}

export type ExecutionChannelOverridePatch = Pick<
  Partial<WorkbenchNodeData>,
  'dshPreset' | 'dshModel' | 'dshReasoningEffort'
>;

/**
 * Compute normalized node-level execution channel override fields diffed against
 * global canvas defaults (`undefined` whenever equal to the global default).
 */
export function computeExecutionChannelOverridePatch(
  input: ComputeExecutionChannelOverridePatchInput,
): ExecutionChannelOverridePatch {
  const {
    presetDraft,
    modelDraft,
    effortDraft,
    agentPreset,
    agentModel,
    agentReasoningEffort,
    catalog,
    presets,
    includePreset = true,
  } = input;

  const normalizedCanvasModel = toCanvasModelId(modelDraft);
  const globalCanvasModel = toCanvasModelId(agentModel);
  const nextModel = normalizedCanvasModel !== globalCanvasModel ? normalizedCanvasModel : undefined;

  const resolvedModel = resolveModelCatalogEntry(normalizedCanvasModel, catalog);
  const reconciledEffort = reconcileReasoningEffort(effortDraft, resolvedModel);
  const catalogLoaded = catalog.models.length > 0 || catalog.defaultSelection !== null;
  const normalizedGlobalEffort = agentReasoningEffort.trim();
  const effectiveEffort = !catalogLoaded
    ? effortDraft.trim()
    : (resolvedModel.supportsReasoning ? reconciledEffort : '');
  const nextEffort = effectiveEffort !== normalizedGlobalEffort ? effectiveEffort : undefined;

  if (!includePreset) {
    return {
      dshModel: nextModel,
      dshReasoningEffort: nextEffort,
    };
  }

  const canDiffPreset = (presets?.length ?? 0) >= 2 && typeof presetDraft === 'string' && typeof agentPreset === 'string';
  const nextPreset = canDiffPreset && presetDraft !== agentPreset ? presetDraft : undefined;
  return {
    dshPreset: nextPreset,
    dshModel: nextModel,
    dshReasoningEffort: nextEffort,
  };
}

export function computeExecutionEffortOnlyOverridePatch(params: {
  effortDraft: string;
  agentReasoningEffort: string;
}): Pick<ExecutionChannelOverridePatch, 'dshReasoningEffort'> {
  const normalizedGlobalEffort = params.agentReasoningEffort.trim();
  return {
    dshReasoningEffort: params.effortDraft === normalizedGlobalEffort ? undefined : params.effortDraft,
  };
}

export function resetNodeExecutionChannelOverride(
  nodeId: string,
  options?: {
    clearOverridePrompt?: boolean;
    record?: boolean;
    updateNodeData?: (id: string, patch: Partial<WorkbenchNodeData>, record?: boolean) => void;
  },
): void {
  const updateFn = options?.updateNodeData ?? useWorkbench.getState().updateNodeData;
  const patch: Partial<WorkbenchNodeData> = {
    dshPreset: undefined,
    dshModel: undefined,
    dshReasoningEffort: undefined,
    ...(options?.clearOverridePrompt ? { dshOverridePrompt: undefined } : {}),
  };
  updateFn(nodeId, patch, options?.record ?? true);
}

// ── 5a. Answer Citation Context & 1800ms Clipboard Copy Feedback ─────────────

export type InlineCitationNavigateResult =
  | { navigated: true; action: 'focus-node'; nodeId: string }
  | { navigated: true; action: 'open-reader'; nodeId: string; anchor?: SourceExcerptAnchor }
  | { navigated: false; reason: 'self-annotated' | 'missing-node' | 'unmounted-path' };

export interface NavigateInlineCitationOptions {
  notify?: (tone: 'success' | 'info' | 'error', message: string) => void;
  provenance?: TurnProvenanceSnapshot;
  store?: WorkbenchReadPort<
    Pick<WorkbenchState, 'nodes' | 'select' | 'focusNode' | 'openSourceReader'>
  >;
}

/**
 * Click navigation for inline claim citation pills (ADR-0012 §3 / Ticket #112):
 * - Verified `[N*]` -> focuses and selects the upstream canvas node
 * - Verified `[E*]` -> opens the originating Reference Source at its frozen excerpt anchor (or focuses excerpt card)
 * - Verified `[S*]` / `[M*]` / `@path` -> opens the single-instance Source Reader at the validated anchor
 * - Self-annotated pills NEVER forge a jump target; they only surface an honest verification notice.
 */
export function navigateInlineCitation(
  citation: ResolvedInlineCitation,
  options: NavigateInlineCitationOptions = {},
): InlineCitationNavigateResult {
  const { notify, provenance } = options;
  const storePort = options.store ?? useWorkbench;

  if (citation.tier !== 'verified') {
    notify?.('info', citation.reason);
    return { navigated: false, reason: 'self-annotated' };
  }

  const state = storePort.getState();

  if (citation.targetKind === 'node') {
    const target = citation.targetNodeId
      ? state.nodes.find((n) => n.id === citation.targetNodeId && !n.data.archived)
      : undefined;
    if (!target) {
      notify?.('info', '该上游节点已归档或移出画布');
      return { navigated: false, reason: 'missing-node' };
    }
    state.select(target.id);
    state.focusNode(target.id);
    return { navigated: true, action: 'focus-node', nodeId: target.id };
  }

  if (citation.targetKind === 'excerpt') {
    const originFile = citation.sourceNodeId
      ? state.nodes.find((n) => n.id === citation.sourceNodeId && !n.data.archived && n.data.kind === 'file')
      : undefined;
    if (originFile) {
      const excerptMat = citation.targetNodeId
        ? provenance?.materials.find((m) => m.kind === 'excerpt' && m.nodeId === citation.targetNodeId)
        : undefined;
      const liveExcerpt = citation.targetNodeId
        ? state.nodes.find((n) => n.id === citation.targetNodeId && !n.data.archived)
        : undefined;
      const derivedHighlight = (excerptMat && excerptMat.kind === 'excerpt'
        ? buildSourceHighlightFromExcerpt(excerptMat.nodeId, excerptMat.text, excerptMat.provenance)
        : null)
        ?? (liveExcerpt
          ? buildSourceHighlightFromExcerpt(liveExcerpt.id, liveExcerpt.data.question, liveExcerpt.data.researchExcerpt)
          : null);

      const fallbackHighlight: SourceHighlightTarget | null = citation.anchor
        ? {
            ...(citation.targetNodeId ? { excerptNodeId: citation.targetNodeId } : {}),
            ...(citation.entryId ? { entryId: citation.entryId } : {}),
            ...(citation.sourceKind ? { sourceKind: citation.sourceKind } : {}),
            filename: originFile.data.workspacePath?.split('/').pop() ?? originFile.data.question.split('\n')[0],
            ...(citation.fileVersion ?? originFile.data.fileVersion
              ? { fileVersion: citation.fileVersion ?? originFile.data.fileVersion }
              : {}),
            anchor: citation.anchor,
          }
        : null;

      const highlight = derivedHighlight ?? fallbackHighlight;
      if (highlight) {
        const entryId = highlight.entryId ?? citation.entryId;
        state.openSourceReader(originFile.id, {
          ...(entryId ? { entryId } : {}),
          highlight,
        });
        return { navigated: true, action: 'open-reader', nodeId: originFile.id, anchor: highlight.anchor };
      }
      state.openSourceReader(originFile.id, citation.entryId ? { entryId: citation.entryId } : undefined);
      return { navigated: true, action: 'open-reader', nodeId: originFile.id };
    }

    const excerptCard = citation.targetNodeId
      ? state.nodes.find((n) => n.id === citation.targetNodeId && !n.data.archived)
      : undefined;
    if (excerptCard) {
      state.select(excerptCard.id);
      state.focusNode(excerptCard.id);
      return { navigated: true, action: 'focus-node', nodeId: excerptCard.id };
    }
    const originNode = citation.sourceNodeId
      ? state.nodes.find((n) => n.id === citation.sourceNodeId && !n.data.archived)
      : undefined;
    if (originNode) {
      state.select(originNode.id);
      state.focusNode(originNode.id);
      return { navigated: true, action: 'focus-node', nodeId: originNode.id };
    }
    notify?.('info', '该资料摘录及其原资料已移出画布');
    return { navigated: false, reason: 'missing-node' };
  }

  // source | mention | path
  const directFile = citation.targetNodeId
    ? state.nodes.find((n) => n.id === citation.targetNodeId && !n.data.archived && n.data.kind === 'file')
    : undefined;
  const mountedFile = directFile
    ?? (citation.targetPath ? findMountedWorkspacePathNode(state.nodes, citation.targetPath) : undefined);

  if (mountedFile && !mountedFile.data.archived && mountedFile.data.kind === 'file') {
    if (citation.anchor) {
      const highlight: SourceHighlightTarget = {
        ...(citation.entryId ? { entryId: citation.entryId } : {}),
        ...(citation.sourceKind ? { sourceKind: citation.sourceKind } : {}),
        filename: mountedFile.data.workspacePath?.split('/').pop() ?? citation.targetPath?.split('/').pop(),
        ...(citation.fileVersion ?? mountedFile.data.fileVersion
          ? { fileVersion: citation.fileVersion ?? mountedFile.data.fileVersion }
          : {}),
        anchor: citation.anchor,
      };
      state.openSourceReader(mountedFile.id, {
        ...(citation.entryId ? { entryId: citation.entryId } : {}),
        highlight,
      });
      return { navigated: true, action: 'open-reader', nodeId: mountedFile.id, anchor: citation.anchor };
    }
    state.openSourceReader(mountedFile.id, citation.entryId ? { entryId: citation.entryId } : undefined);
    return { navigated: true, action: 'open-reader', nodeId: mountedFile.id };
  }

  notify?.('info', `${citation.reason}（该文件尚未挂载到画布，可在来源与实读回执中查看）`);
  return { navigated: false, reason: 'unmounted-path' };
}

export interface AnswerCitationContext extends InlineCitationContext {
  onSelectCitation?: (citation: ResolvedInlineCitation) => void;
}

export function resolveAnswerRequestAnchorNode(
  data: Pick<WorkbenchNodeData, 'canvasAnswer'>,
  nodes: readonly WorkbenchNode[],
): WorkbenchNode | undefined {
  const reqId = data.canvasAnswer?.requestNodeId;
  return reqId ? nodes.find((item) => item.id === reqId) : undefined;
}

export function buildAnswerCitationContext(params: {
  data: Pick<WorkbenchNodeData, 'dshTurnState' | 'turnProvenance' | 'toolReadReceipt'>;
  requestAnchorNode?: WorkbenchNode;
  carriedAncestors: CarriedSessionAncestors;
  nodes: readonly WorkbenchNode[];
  notify?: (tone: 'success' | 'info' | 'error', message: string) => void;
  enabled?: true;
}): {
  effectiveProvenance: TurnProvenanceSnapshot | undefined;
  effectiveToolReadReceipt: TurnToolReadReceipt | undefined;
  citationContext: AnswerCitationContext;
};
export function buildAnswerCitationContext(params: {
  data: Pick<WorkbenchNodeData, 'dshTurnState' | 'turnProvenance' | 'toolReadReceipt'>;
  requestAnchorNode?: WorkbenchNode;
  carriedAncestors: CarriedSessionAncestors;
  nodes: readonly WorkbenchNode[];
  notify?: (tone: 'success' | 'info' | 'error', message: string) => void;
  enabled: boolean;
}): {
  effectiveProvenance: TurnProvenanceSnapshot | undefined;
  effectiveToolReadReceipt: TurnToolReadReceipt | undefined;
  citationContext: AnswerCitationContext | undefined;
};
export function buildAnswerCitationContext(params: {
  data: Pick<WorkbenchNodeData, 'dshTurnState' | 'turnProvenance' | 'toolReadReceipt'>;
  requestAnchorNode?: WorkbenchNode;
  carriedAncestors: CarriedSessionAncestors;
  nodes: readonly WorkbenchNode[];
  notify?: (tone: 'success' | 'info' | 'error', message: string) => void;
  enabled?: boolean;
}): {
  effectiveProvenance: TurnProvenanceSnapshot | undefined;
  effectiveToolReadReceipt: TurnToolReadReceipt | undefined;
  citationContext: AnswerCitationContext | undefined;
} {
  const effectiveProvenance = params.data.turnProvenance ?? params.requestAnchorNode?.data.turnProvenance;
  const effectiveToolReadReceipt = params.data.toolReadReceipt ?? params.requestAnchorNode?.data.toolReadReceipt;
  if (params.enabled === false) {
    return {
      effectiveProvenance,
      effectiveToolReadReceipt,
      citationContext: undefined,
    };
  }
  const isStreaming = params.data.dshTurnState === 'running' || params.data.dshTurnState === 'waiting';
  return {
    effectiveProvenance,
    effectiveToolReadReceipt,
    citationContext: {
      provenance: effectiveProvenance,
      toolReadReceipt: effectiveToolReadReceipt,
      carriedAncestorReceipts: params.carriedAncestors.receipts,
      carriedAncestorProvenances: params.carriedAncestors.provenances,
      nodes: [...params.nodes],
      isStreaming,
      onSelectCitation: (citation) => {
        navigateInlineCitation(citation, {
          notify: params.notify,
          provenance: effectiveProvenance,
        });
      },
    },
  };
}

export const DEFAULT_CLIPBOARD_FEEDBACK_MS = 1800;

export interface ClipboardCopyFeedbackController {
  getCopied: () => boolean;
  subscribe: (listener: () => void) => () => void;
  setNotify: (notify: ((tone: 'success' | 'info' | 'error', message: string) => void) | undefined) => void;
  copy: (
    text: string,
    messages: { success: string; error: string },
  ) => Promise<boolean>;
  reset: () => void;
  dispose: () => void;
}

export interface CreateClipboardCopyFeedbackControllerOptions<TTimer = ReturnType<typeof setTimeout>> {
  durationMs?: number;
  writeClipboard?: (text: string) => Promise<void>;
  notify?: (tone: 'success' | 'info' | 'error', message: string) => void;
  setTimer?: (callback: () => void, ms: number) => TTimer;
  clearTimer?: (timer: TTimer) => void;
}

export function createClipboardCopyFeedbackController<TTimer = ReturnType<typeof setTimeout>>(
  options: CreateClipboardCopyFeedbackControllerOptions<TTimer> = {},
): ClipboardCopyFeedbackController {
  const durationMs = options.durationMs ?? DEFAULT_CLIPBOARD_FEEDBACK_MS;
  const writeFn = options.writeClipboard ?? writeClipboardText;
  const setTimerFn = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms) as unknown as TTimer);
  const clearTimerFn = options.clearTimer ?? ((timer) => clearTimeout(timer as unknown as ReturnType<typeof setTimeout>));

  let copied = false;
  let timer: TTimer | null = null;
  let disposed = false;
  let copyEpoch = 0;
  let customNotify = options.notify;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const clearPendingTimer = () => {
    if (timer !== null) {
      clearTimerFn(timer);
      timer = null;
    }
  };

  const setCopiedState = (next: boolean) => {
    if (copied === next) return;
    copied = next;
    emit();
  };

  return {
    getCopied: () => copied,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setNotify(nextNotify) {
      customNotify = nextNotify;
    },
    async copy(text, messages) {
      const myEpoch = ++copyEpoch;
      const notify = customNotify ?? defaultNotify();
      try {
        await writeFn(text);
        if (disposed || myEpoch !== copyEpoch) return true;
        setCopiedState(true);
        notify('success', messages.success);
        clearPendingTimer();
        timer = setTimerFn(() => {
          timer = null;
          if (!disposed) setCopiedState(false);
        }, durationMs);
        return true;
      } catch {
        if (!disposed) {
          notify('error', messages.error);
        }
        return false;
      }
    },
    reset() {
      copyEpoch += 1;
      clearPendingTimer();
      setCopiedState(false);
    },
    dispose() {
      disposed = true;
      copyEpoch += 1;
      clearPendingTimer();
      listeners.clear();
    },
  };
}

export function useClipboardCopyFeedback(options?: {
  resetKey?: unknown;
  durationMs?: number;
  notify?: (tone: 'success' | 'info' | 'error', message: string) => void;
}): {
  copied: boolean;
  copy: (text: string, messages: { success: string; error: string }) => Promise<boolean>;
  reset: () => void;
} {
  const durationMs = options?.durationMs;
  const notifyOption = options?.notify;
  const resetKey = options?.resetKey;

  const [controller] = useState(() =>
    createClipboardCopyFeedbackController({
      durationMs,
    }),
  );

  useEffect(() => {
    controller.setNotify(notifyOption);
  }, [controller, notifyOption]);

  useEffect(() => {
    controller.reset();
  }, [controller, resetKey]);

  useEffect(() => () => {
    controller.dispose();
  }, [controller]);

  const copied = useSyncExternalStore(
    controller.subscribe,
    controller.getCopied,
    controller.getCopied,
  );

  const copy = useCallback(
    (text: string, messages: { success: string; error: string }) => controller.copy(text, messages),
    [controller],
  );
  const reset = useCallback(() => controller.reset(), [controller]);

  return { copied, copy, reset };
}

// ── 5b. Inline Rename State Machine (Thought / Display Alias / Frame) ────────

export type InlineNodeRenameMode = 'thought' | 'alias' | 'frame';

export interface InlineNodeRenameCommitPort {
  setNodeDisplayTitle: WorkbenchState['setNodeDisplayTitle'];
  updateNodeData: WorkbenchState['updateNodeData'];
  notify?: NotifyFn;
}

/**
 * Shared title/alias/frame commit helper used by both inline card editors
 * (`ThoughtNodeCard`, `ContentNodeCard`, `CanvasComposedViewCard`, `FrameNodeCard`)
 * and `NodeContextMenu` inline title panels.
 */
export function commitInlineNodeTitleDraft(params: {
  nodeId: string;
  mode: InlineNodeRenameMode;
  draft: string;
  initialDraft?: string;
  currentAlias?: string | null;
  naturalTitle?: string;
  currentFrameQuestion?: string;
  trimFrame?: boolean;
  skipUnchanged?: boolean;
  emptyClearedToast?: string;
  port?: InlineNodeRenameCommitPort;
}): 'cleared' | 'updated' | 'unchanged' {
  const port = params.port ?? useWorkbench.getState();
  if (params.mode === 'frame') {
    const nextQuestion = params.trimFrame ? params.draft.trim() : params.draft;
    if (nextQuestion === (params.currentFrameQuestion ?? '')) {
      return 'unchanged';
    }
    port.updateNodeData(params.nodeId, { question: nextQuestion }, true);
    return 'updated';
  }

  const trimmed = params.draft.trim();
  const matchesNaturalTitle = params.mode === 'alias'
    && params.naturalTitle !== undefined
    && trimmed === params.naturalTitle;
  if (trimmed === '' || matchesNaturalTitle) {
    if (params.currentAlias === null && trimmed !== '' && matchesNaturalTitle) {
      return 'unchanged';
    }
    if (params.currentAlias !== null) {
      port.setNodeDisplayTitle(params.nodeId, null, { record: true });
    }
    if (params.emptyClearedToast) {
      (port.notify ?? defaultNotify())('info', params.emptyClearedToast);
    }
    return 'cleared';
  }
  if (params.skipUnchanged && params.initialDraft !== undefined && trimmed === params.initialDraft.trim()) {
    return 'unchanged';
  }
  port.setNodeDisplayTitle(params.nodeId, trimmed, {
    source: 'user',
    locked: true,
    record: true,
  });
  return 'updated';
}

export interface InlineNodeRenameSessionSnapshot {
  readonly editing: boolean;
  readonly draft: string;
}

export interface InlineNodeRenameSession {
  getSnapshot: () => InlineNodeRenameSessionSnapshot;
  subscribe: (listener: () => void) => () => void;
  syncContext: (next: {
    nodeId: string;
    mode: InlineNodeRenameMode;
    canEdit: boolean;
    externalValue: string;
    currentAlias?: string | null;
    naturalTitle?: string;
  }) => void;
  start: (initialValue?: string) => boolean;
  setDraft: (nextDraft: string) => void;
  cancel: () => void;
  commit: () => 'cleared' | 'updated' | 'unchanged' | 'blocked';
  handleCompositionStart: () => void;
  handleCompositionEnd: () => void;
  handleKeyDown: (event: RejectedReasonAutoSaveKeyEvent) => 'committed' | 'cancelled' | 'ignored';
}

export function createInlineNodeRenameSession(
  initial: {
    nodeId: string;
    mode: InlineNodeRenameMode;
    canEdit: boolean;
    externalValue: string;
    currentAlias?: string | null;
    naturalTitle?: string;
  },
  port?: InlineNodeRenameCommitPort,
): InlineNodeRenameSession {
  let nodeId = initial.nodeId;
  let mode = initial.mode;
  let canEdit = initial.canEdit;
  let externalValue = initial.externalValue;
  let currentAlias = initial.currentAlias;
  let naturalTitle = initial.naturalTitle;
  let initialDraft = initial.externalValue;
  let commitGuard = false;
  let composing = false;
  let snapshot: InlineNodeRenameSessionSnapshot = Object.freeze({
    editing: false,
    draft: initial.externalValue,
  });
  const listeners = new Set<() => void>();

  const updateSnapshot = (next: InlineNodeRenameSessionSnapshot) => {
    if (next.editing === snapshot.editing && next.draft === snapshot.draft) return;
    snapshot = Object.freeze(next);
    for (const listener of [...listeners]) {
      listener();
    }
  };

  const cancel = () => {
    commitGuard = true;
    composing = false;
    updateSnapshot({
      editing: false,
      draft: externalValue,
    });
  };

  const commit = (): 'cleared' | 'updated' | 'unchanged' | 'blocked' => {
    if (commitGuard) return 'blocked';
    commitGuard = true;
    composing = false;
    const draftToCommit = snapshot.draft;
    updateSnapshot({
      editing: false,
      draft: draftToCommit,
    });
    if (!canEdit) return 'blocked';
    return commitInlineNodeTitleDraft({
      nodeId,
      mode,
      draft: draftToCommit,
      initialDraft,
      currentAlias,
      naturalTitle,
      currentFrameQuestion: externalValue,
      trimFrame: false,
      skipUnchanged: mode !== 'frame',
      port,
    });
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    syncContext(next) {
      nodeId = next.nodeId;
      mode = next.mode;
      canEdit = next.canEdit;
      externalValue = next.externalValue;
      currentAlias = next.currentAlias;
      naturalTitle = next.naturalTitle;
      if (!canEdit && snapshot.editing) {
        updateSnapshot({ editing: false, draft: externalValue });
        return;
      }
      if (!snapshot.editing && mode === 'frame' && snapshot.draft !== externalValue) {
        updateSnapshot({ editing: false, draft: externalValue });
      }
    },
    start(overrideInitial) {
      if (!canEdit) return false;
      const startDraft = overrideInitial !== undefined ? overrideInitial : externalValue;
      initialDraft = startDraft;
      commitGuard = false;
      composing = false;
      updateSnapshot({
        editing: true,
        draft: startDraft,
      });
      return true;
    },
    setDraft(nextDraft) {
      updateSnapshot({
        ...snapshot,
        draft: nextDraft,
      });
    },
    cancel,
    commit,
    handleCompositionStart() {
      composing = true;
    },
    handleCompositionEnd() {
      composing = false;
    },
    handleKeyDown(event) {
      if (isImeComposing(event, composing)) return 'ignored';
      if (event.key === 'Enter') {
        event.preventDefault?.();
        commit();
        return 'committed';
      }
      if (event.key === 'Escape') {
        event.preventDefault?.();
        cancel();
        return 'cancelled';
      }
      return 'ignored';
    },
  };
}

export interface UseInlineNodeRenameControls {
  readonly editing: boolean;
  readonly draft: string;
  bindInput: (element: HTMLInputElement | null) => void;
  start: (overrideInitial?: string) => boolean;
  setDraft: (next: string) => void;
  cancel: () => void;
  commit: () => 'cleared' | 'updated' | 'unchanged' | 'blocked';
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
}

export function useInlineNodeRename(params: {
  nodeId: string;
  mode: InlineNodeRenameMode;
  canEdit: boolean;
  externalValue: string;
  currentAlias?: string | null;
  naturalTitle?: string;
  selectOnFocus?: boolean;
}): UseInlineNodeRenameControls {
  const { nodeId, mode, canEdit, externalValue, currentAlias, naturalTitle, selectOnFocus = true } = params;
  const inputRef = useRef<HTMLInputElement | null>(null);
  const bindInput = useCallback((element: HTMLInputElement | null) => {
    inputRef.current = element;
  }, []);
  const [session] = useState(() =>
    createInlineNodeRenameSession({
      nodeId,
      mode,
      canEdit,
      externalValue,
      currentAlias,
      naturalTitle,
    }),
  );

  useEffect(() => {
    session.syncContext({ nodeId, mode, canEdit, externalValue, currentAlias, naturalTitle });
  }, [session, nodeId, mode, canEdit, externalValue, currentAlias, naturalTitle]);

  const snap = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );

  useEffect(() => {
    if (!snap.editing) return undefined;
    if (typeof requestAnimationFrame !== 'function') return undefined;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      if (selectOnFocus) inputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [snap.editing, selectOnFocus]);

  return useMemo(
    () => ({
      editing: snap.editing,
      draft: snap.draft,
      bindInput,
      start: (overrideInitial?: string) => session.start(overrideInitial),
      setDraft: (next: string) => session.setDraft(next),
      cancel: () => session.cancel(),
      commit: () => session.commit(),
      onCompositionStart: () => session.handleCompositionStart(),
      onCompositionEnd: () => session.handleCompositionEnd(),
      onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => {
        event.stopPropagation();
        session.handleKeyDown({
          key: event.key,
          nativeEvent: event.nativeEvent,
          keyCode: event.nativeEvent.keyCode,
          preventDefault: () => event.preventDefault(),
        });
      },
    }),
    [bindInput, session, snap.draft, snap.editing],
  );
}

// ── 5c. Host-Backed Triage->Diagnostic & Domain-Doc Proposal Workflows ───────

export interface ConvertTriageToDiagnosticDeps {
  store?: WorkbenchReadPort<WorkbenchState>;
  createDiagnosticLoop?: typeof createPhytoryDiagnosticLoop;
  adoptWorkItemSnapshot?: typeof defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot;
  ensureProvenanceEdge?: (
    sourceNodeId: string,
    targetNodeId: string,
    options?: { edgeId?: string; expect?: GraphWriteExpectation },
  ) => boolean;
  notify?: NotifyFn;
}

export async function convertTriageWorkItemToDiagnostic(
  params: {
    nodeId: string;
    item: Pick<WorkItemRecord, 'id' | 'title' | 'body'>;
    workspaceId: string | null | undefined;
    canConvert?: boolean;
    locale?: WorkbenchLocale;
  },
  deps: ConvertTriageToDiagnosticDeps = {},
): Promise<{ ok: true; diagnosticId: string; targetNodeId: string } | { ok: false; reason: string }> {
  const { nodeId, item, workspaceId } = params;
  if (params.canConvert === false || !workspaceId) {
    return { ok: false, reason: 'blocked' };
  }
  const storePort = deps.store ?? useWorkbench;
  const createLoop = deps.createDiagnosticLoop ?? createPhytoryDiagnosticLoop;
  const adoptSnapshot = deps.adoptWorkItemSnapshot
    ?? ((wsId, snapshot, guard) => defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot(wsId, snapshot, guard));
  const ensureEdge = deps.ensureProvenanceEdge
    ?? ((src, dst, opts) => ensureGuardedProvenanceEdgeOnStore(storePort.getState(), src, dst, opts));
  const startState = storePort.getState();
  const locale = params.locale ?? startState.locale;
  const workCopy = getWorkItemCardCopy(locale).drawerEditor;
  const notify = deps.notify ?? ((tone, msg) => storePort.getState().notify(tone, msg));

  const capturedProjectId = startState.projectId;
  const capturedEpoch = startState.bindingEpoch;

  try {
    const res = await createLoop(workspaceId, {
      title: workCopy.diagTitlePrefix(item.title),
      symptom: item.body,
      sourceTriageId: item.id,
    });
    const targetNodeId = workItemNodeId(res.item.id);
    const latestWb = storePort.getState();
    if (
      !canWriteGraph(latestWb, 'graph-edit', {
        targetNodeIds: [nodeId],
        expect: { projectId: capturedProjectId, bindingEpoch: capturedEpoch },
      }).ok
    ) {
      return { ok: false, reason: 'stale-epoch-or-locked' };
    }
    adoptSnapshot(workspaceId, res.snapshot, {
      projectId: capturedProjectId,
      bindingEpoch: capturedEpoch,
    });
    ensureEdge(nodeId, targetNodeId, {
      expect: { projectId: capturedProjectId, bindingEpoch: capturedEpoch },
    });
    latestWb.select(targetNodeId);
    latestWb.focusNode(targetNodeId);
    notify('success', workCopy.notifyConvertedDiag(item.id, res.item.id));
    return { ok: true, diagnosticId: res.item.id, targetNodeId };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notify('error', message);
    return { ok: false, reason: message };
  }
}

export interface DomainDocProposalWorkflowDeps {
  applyProposal?: typeof applyDomainDocProposalApi;
  undoReceipt?: typeof undoDomainDocReceiptApi;
  updateNodeData?: (id: string, patch: Partial<WorkbenchNodeData>, record?: boolean) => void;
  notify?: NotifyFn;
}

export type ApplyQaDomainProposalsResult =
  | { status: 'ok'; receipts: DomainDocReceipt[] }
  | { status: 'conflict'; receipts: DomainDocReceipt[]; conflict: DomainDocConflictBlockState };

export async function applyQaRoundDomainDocProposals(
  params: {
    nodeId: string;
    workspaceId: string | null | undefined;
    sessionId?: string;
    roundKey: string;
    callId: string;
    questions?: ReadonlyArray<{ id: string; domainProposals?: readonly ScopedDomainDocProposal[] }>;
    answers: readonly ResearchQuestionAnswer[];
    existingReceipts: readonly DomainDocReceipt[];
  },
  deps: DomainDocProposalWorkflowDeps = {},
): Promise<ApplyQaDomainProposalsResult> {
  const { nodeId, workspaceId, sessionId, roundKey, callId, questions, answers, existingReceipts } = params;
  if (!workspaceId || !questions || questions.length === 0) {
    return { status: 'ok', receipts: [...existingReceipts] };
  }
  const adopted = collectAdoptedDomainProposals(questions, answers);
  if (adopted.length === 0) {
    return { status: 'ok', receipts: [...existingReceipts] };
  }

  const applyFn = deps.applyProposal ?? applyDomainDocProposalApi;
  const updateFn = deps.updateNodeData ?? useWorkbench.getState().updateNodeData;
  const notify = deps.notify ?? defaultNotify();

  let nextReceipts = [...existingReceipts];
  for (const proposal of adopted) {
    try {
      const res = await applyFn(workspaceId, proposal, {
        nodeId,
        sessionId,
      });
      nextReceipts = mergeDomainReceipts(nextReceipts, [res.receipt]);
      updateFn(nodeId, { domainDocReceipts: nextReceipts, domainDocConflict: null }, false);
    } catch (error) {
      if (error instanceof DomainDocConflictError) {
        const conflict: DomainDocConflictBlockState = {
          proposal: proposal as DomainDocProposal,
          conflicts: error.conflicts,
          requiresAuthorization: error.requiresAuthorization,
          roundKey,
          callId,
          message: error.message,
        };
        updateFn(
          nodeId,
          {
            domainDocReceipts: nextReceipts,
            domainDocConflict: conflict,
          },
          false,
        );
        notify('error', error.message);
        return { status: 'conflict', receipts: nextReceipts, conflict };
      }
      throw error;
    }
  }
  return { status: 'ok', receipts: nextReceipts };
}

export async function authorizeDomainDocProposalConflict(
  params: {
    nodeId: string;
    workspaceId: string | null | undefined;
    sessionId?: string;
    conflict: DomainDocConflictBlockState | null | undefined;
    existingReceipts: readonly DomainDocReceipt[];
    mode: 'authorizeRevision' | 'authorizeSupersede';
    locale?: WorkbenchLocale;
    formatSuccessMessage?: (summary: string) => string;
  },
  deps: DomainDocProposalWorkflowDeps = {},
): Promise<{ receipt: DomainDocReceipt; receipts: DomainDocReceipt[] } | null> {
  const { nodeId, workspaceId, sessionId, conflict, existingReceipts, mode } = params;
  if (!workspaceId || !conflict) return null;

  const applyFn = deps.applyProposal ?? applyDomainDocProposalApi;
  const updateFn = deps.updateNodeData ?? useWorkbench.getState().updateNodeData;
  const notify = deps.notify ?? defaultNotify();
  const locale = params.locale ?? useWorkbench.getState().locale;

  const res = await applyFn(workspaceId, conflict.proposal, {
    ...(mode === 'authorizeRevision' ? { authorizeRevision: true } : { authorizeSupersede: true }),
    nodeId,
    sessionId,
  });
  const nextReceipts = mergeDomainReceipts([...existingReceipts], [res.receipt]);
  updateFn(nodeId, { domainDocReceipts: nextReceipts, domainDocConflict: null }, false);

  const successMessage = params.formatSuccessMessage
    ? params.formatSuccessMessage(res.receipt.summary)
    : getWayfinderCopy(locale).decision.notifyAuthorized(res.receipt.summary);
  notify('success', successMessage);
  return { receipt: res.receipt, receipts: nextReceipts };
}

export async function undoNodeDomainDocReceipt(
  params: {
    nodeId: string;
    workspaceId: string | null | undefined;
    receiptId: string;
    existingReceipts: readonly DomainDocReceipt[];
    locale?: WorkbenchLocale;
    undoneMessage?: string;
  },
  deps: DomainDocProposalWorkflowDeps = {},
): Promise<DomainDocReceipt[] | null> {
  const { nodeId, workspaceId, receiptId, existingReceipts } = params;
  if (!workspaceId) return null;

  const undoFn = deps.undoReceipt ?? undoDomainDocReceiptApi;
  const updateFn = deps.updateNodeData ?? useWorkbench.getState().updateNodeData;
  const notify = deps.notify ?? defaultNotify();
  const locale = params.locale ?? useWorkbench.getState().locale;

  await undoFn(workspaceId, receiptId);
  const nextReceipts = markDomainReceiptUndone([...existingReceipts], receiptId);
  updateFn(nodeId, { domainDocReceipts: nextReceipts }, false);
  notify('info', params.undoneMessage ?? getWayfinderCopy(locale).decision.notifyUndone);
  return nextReceipts;
}

export function dismissNodeDomainDocConflict(
  nodeId: string,
  deps: Pick<DomainDocProposalWorkflowDeps, 'updateNodeData'> = {},
): void {
  const updateFn = deps.updateNodeData ?? useWorkbench.getState().updateNodeData;
  updateFn(nodeId, { domainDocConflict: null }, false);
}
