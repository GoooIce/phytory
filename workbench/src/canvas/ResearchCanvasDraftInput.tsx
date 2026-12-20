import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { canWriteGraph, defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';
import { Icon } from './icons.tsx';
import {
  nodeDisplayTitle,
  type ContextPassMode,
  type WorkbenchEdge,
  type WorkbenchNode,
} from '../lib/model.ts';
import { canvasCitedEntityDedupeKey } from '../lib/execution-context.ts';
import {
  inspectCanvasDraft,
  isInlineThoughtDraft,
  laterBranchAnswers,
  resolveDraftPassModeState,
  supportsBranchFollowUp,
  type CanvasQuestionDraft,
} from '../lib/canvas-drafts.ts';
import {
  cancelBranchSend,
  classifySourceStatus,
  DEFAULT_DSH_PRESET,
  editResearchCanvasDraft,
  executeDraftSubmitWithGates,
  executionKey,
  getSessionCarryBlock,
  resolveTurnSessionStrategy,
  SessionCarryBlockedError,
  subscribeSessionCarryBlock,
  useBranchSendState,
  type SessionCarryBlockedInfo,
  type TurnSessionStrategy,
} from '../lib/canvas-turn/index.ts';
import {
  addBranchReference,
  chooseLaterBranchAnswer,
  clearQueueRevertReason,
  removeBranchReference,
  removeDraftCitedEntity,
  setDraftContextPassMode,
} from '../lib/canvas-draft-store.ts';
import {
  buildWorkspaceMentionItems,
  collectCanvasMentionItems,
  extractMentionedWorkspacePaths,
  findMountedWorkspacePathNode,
  pinWorkspaceMentionToCanvas,
  type MentionAutocompleteOption,
} from '../lib/canvas-mention-autocomplete.ts';
import { convertExampleToLive, researchCanvasExample } from '../lib/research-canvas-examples.ts';
import { summarizeMaterialContext } from '../lib/materials/context-summary.ts';
import {
  inspectReferenceSourcesForSubmission,
} from '../lib/materials/reference-submission-gate.ts';
import { inheritedCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
import { ResearchCanvasSourceReturns } from './ResearchCanvasSourceReturns.tsx';
import { computeSmartZoneStatus, formatTokenCountCompact } from '../lib/smart-zone.ts';
import { toCanvasModelId } from '../lib/dsh-model-id.ts';
import {
  countRunningNodesForModel,
  getModelHealth,
  subscribeModelHealth,
} from '../lib/dsh-model-health.ts';
import type { WorkspaceTreeEntry } from '../lib/host-bridge.ts';
import {
  ComposerMentionPopup,
  ComposerSlashSkillPopup,
} from '../lib/ComposerAutocompletePopups.tsx';
import {
  DEFAULT_AUTOCOMPLETE_MAX_HEIGHT,
  measureDraftAutocompletePlacement,
  type DraftAutocompletePlacement,
} from '../lib/draft-autocomplete-placement.ts';
import { useDualModeComposer } from '../lib/useDualModeComposer.ts';
import { getCanvasCopy } from '../lib/canvas-i18n.ts';
import { screenInkStore, useScreenInkSnapshot } from '../lib/screen-ink-store.ts';
import { ScreenInkAttachmentChips } from '../components/ScreenInkAttachmentChips.tsx';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function compactParentLabel(parent: WorkbenchNode | undefined): string {
  if (!parent) return '';
  const raw = (nodeDisplayTitle(parent.data) || parent.data.topic || parent.data.question || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return '';
  return raw.length > 20 ? `${raw.slice(0, 19)}…` : raw;
}

/**
 * Unified pre-dispatch submission gate state shared by the Send button,
 * keyboard submission (`Enter` / `Cmd+Enter` / `Ctrl+Enter`), and Output Citation fallback.
 */
export interface DraftSubmitGateSnapshot {
  readonly canSubmit: boolean;
  readonly activeCarryBlock: SessionCarryBlockedInfo | null;
  readonly hasBlockingReference: boolean;
}

/**
 * Single source of truth for whether a canvas draft submission is blocked before dispatch.
 * - Standard submit (`forceOutputCitation: false`): blocks on `!canSubmit`, `activeCarryBlock`
 *   (both static and runtime), or `hasBlockingReference`.
 * - Output Citation fallback (`forceOutputCitation: true`): bypasses `activeCarryBlock`
 *   while still honoring `canSubmit` and `hasBlockingReference`.
 */
export function isDraftSubmitBlocked(
  gate: DraftSubmitGateSnapshot,
  options: { readonly forceOutputCitation?: boolean } = {},
): boolean {
  if (!gate.canSubmit) return true;
  if (gate.hasBlockingReference) return true;
  if (!options.forceOutputCitation && gate.activeCarryBlock !== null) return true;
  return false;
}

export interface ResolveDraftSubmitGateInput {
  readonly nodeId: string;
  readonly projectId?: string;
  readonly draft: CanvasQuestionDraft;
  readonly nodes: WorkbenchNode[];
  readonly edges: WorkbenchEdge[];
  readonly activePreset: string;
  readonly canSubmit: boolean;
  readonly hasBlockingReference: boolean;
  readonly forceFork?: boolean;
  readonly strategy?: TurnSessionStrategy;
  readonly effectivePassMode?: ContextPassMode | null;
  readonly parentWaiting?: boolean;
  readonly runtimeCarryBlock?: SessionCarryBlockedInfo | null;
}

export interface ResolvedDraftSubmitGate extends DraftSubmitGateSnapshot {
  readonly staticCarryBlock: SessionCarryBlockedInfo | null;
  readonly standardSubmitBlocked: boolean;
  readonly fallbackSubmitBlocked: boolean;
}

/**
 * Derive unified static + runtime carry block and standard/fallback submit block predicates
 * for `ResearchCanvasDraftInput`.
 */
export function resolveDraftSubmitGateState(
  input: ResolveDraftSubmitGateInput,
): ResolvedDraftSubmitGate {
  const passModeState = input.effectivePassMode !== undefined && input.parentWaiting !== undefined
    ? null
    : resolveDraftPassModeState(input.draft, input.nodes);
  const effectivePassMode = input.effectivePassMode !== undefined
    ? input.effectivePassMode
    : (passModeState?.effectivePassMode ?? null);
  const parentId = passModeState?.primaryParentId;
  const parentWaiting = input.parentWaiting !== undefined
    ? input.parentWaiting
    : (parentId ? classifySourceStatus(parentId, input.nodes) === 'waiting' : false);
  const strategy = input.strategy ?? resolveTurnSessionStrategy({
    nodeId: input.nodeId,
    targetPreset: input.activePreset,
    sourceNodeIds: input.draft.sourceNodeIds,
    nodes: input.nodes,
    edges: input.edges,
    forceFork: input.forceFork,
    branchParentNodeId: input.draft.branchParentNodeId,
    contextPassMode: input.draft.contextPassMode,
  });
  const runtimeCarryBlock = input.runtimeCarryBlock !== undefined
    ? input.runtimeCarryBlock
    : getSessionCarryBlock(input.nodeId, input.projectId);

  const staticCarryBlock: SessionCarryBlockedInfo | null =
    strategy.kind === 'blocked' && !(parentWaiting && strategy.reasonCode === 'parent-session-missing')
      ? {
          reasonCode: strategy.reasonCode,
          reason: strategy.reason,
          carryParentId: strategy.carryParentId,
          canFallbackToOutputCitation: true,
        }
      : null;
  const activeCarryBlock: SessionCarryBlockedInfo | null = staticCarryBlock
    ?? (effectivePassMode === 'session-carry' ? runtimeCarryBlock : null);
  const gate: DraftSubmitGateSnapshot = {
    canSubmit: input.canSubmit,
    activeCarryBlock,
    hasBlockingReference: input.hasBlockingReference,
  };
  return {
    ...gate,
    staticCarryBlock,
    standardSubmitBlocked: isDraftSubmitBlocked(gate, { forceOutputCitation: false }),
    fallbackSubmitBlocked: isDraftSubmitBlocked(gate, { forceOutputCitation: true }),
  };
}

export interface RunDraftSubmitWithPrecheckInput {
  readonly gate: DraftSubmitGateSnapshot;
  readonly inFlight: boolean;
  readonly forceOutputCitation: boolean;
  readonly text: string;
  readonly validateSlashInvocation: (draftText: string) => string | null;
  readonly onSlashError: (message: string) => void;
  readonly dispatch: (input: { submitText: string; forceOutputCitation: boolean }) => Promise<void>;
}

/**
 * Unified pre-dispatch submission runner shared by Send button clicks, keyboard submission
 * (`Enter` / `Cmd+Enter` / `Ctrl+Enter`), and Output Citation fallback submission.
 */
export async function runDraftSubmitWithPrecheck(
  input: RunDraftSubmitWithPrecheckInput,
): Promise<'blocked' | 'slash-error' | 'dispatched'> {
  if (
    input.inFlight
    || isDraftSubmitBlocked(input.gate, { forceOutputCitation: input.forceOutputCitation })
  ) {
    return 'blocked';
  }
  const invocationError = input.validateSlashInvocation(input.text);
  if (invocationError) {
    input.onSlashError(invocationError);
    return 'slash-error';
  }
  await input.dispatch({
    submitText: input.text,
    forceOutputCitation: input.forceOutputCitation,
  });
  return 'dispatched';
}

/** Focus a draft textarea and place the caret at the end of its current value. */
export function focusDraftTextareaAtEnd(el: HTMLTextAreaElement): number {
  const end = el.value.length;
  if (!el.disabled) {
    el.focus({ preventScroll: true });
    if (typeof el.setSelectionRange === 'function') {
      el.setSelectionRange(end, end);
    }
  }
  return end;
}

/** ADR 0035: Native dsh single-card draft input.
 *  - Dynamically consumes all dsh host presets & models (wired to Settings).
 *  - One-step Enter submission (no forced draft→execute→confirm 7-step maze).
 *  - Removes hardcoded 4 fake prompt-prefix skills; "/" forwards native dsh skills. */
export function ResearchCanvasDraftInput({
  nodeId,
}: {
  nodeId: string;
}) {
  const node = useWorkbench(state => state.nodes.find(item => item.id === nodeId));
  const nodes = useWorkbench(state => state.nodes);
  const edges = useWorkbench(state => state.edges);
  const projectId = useWorkbench(state => state.projectId);
  const agentModel = useWorkbench(state => state.agentModel);
  const locale = useWorkbench(state => state.locale);
  const copy = getCanvasCopy(locale).draft;
  const selected = useWorkbench(state => state.selectedId === nodeId);
  const focusRequestMatches = useWorkbench(
    state => state.focusRequest?.id === nodeId && Boolean(state.focusRequest.draftInput),
  );
  const focusNonce = useWorkbench(state => state.focusRequest?.id === nodeId ? state.focusRequest.nonce : 0);
  const storeReadOnly = useWorkbench(state => !canWriteGraph(state, 'graph-edit').ok);
  const readOnly = storeReadOnly || Boolean(node?.data.archived);
  const view = useBranchSendState(state => projectId ? state.views[executionKey(projectId, nodeId)] : undefined);
  const input = useRef<HTMLTextAreaElement>(null);
  const autocompleteAnchorRef = useRef<HTMLDivElement>(null);
  const [popoverPlacement, setPopoverPlacement] = useState<DraftAutocompletePlacement>({
    placement: 'bottom',
    maxHeightPx: DEFAULT_AUTOCOMPLETE_MAX_HEIGHT,
  });
  const flight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [convertingLive, setConvertingLive] = useState(false);
  const [liveVersionError, setLiveVersionError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const draft = node?.data.questionDraft;
  const rawDraftText = draft
    ? (draft.branchDraftText ?? (node?.data.researchCanvasFollowUp as { draftText?: string } | undefined)?.draftText ?? draft.question)
    : '';
  const [pinningPath, setPinningPath] = useState<string | null>(null);
  const [recheckingNodeId, setRecheckingNodeId] = useState<string | null>(null);
  const [syncingLocalPreview, setSyncingLocalPreview] = useState(false);
  const screenInkSnap = useScreenInkSnapshot();
  const autoSyncAttemptedRef = useRef<Set<string>>(new Set());
  const gateBannerId = useId();
  const carryBlockBannerId = useId();
  const runtimeCarryBlock = useSyncExternalStore(
    subscribeSessionCarryBlock,
    () => getSessionCarryBlock(nodeId, projectId ?? undefined),
    () => getSessionCarryBlock(nodeId, projectId ?? undefined),
  );

  const example = researchCanvasExample(node);
  const inlineThought = isInlineThoughtDraft(draft);
  const eligible = !!draft && draft.requestId === nodeId && (
    inlineThought
    || draft.branchDraftText !== undefined
    || (supportsBranchFollowUp(draft) && (draft.intent === 'branch' || draft.intent === 'continue' || !!draft.branchParentNodeId
      || !!node?.data.researchCanvasFollowUp))
  );

  const passModeState = draft ? resolveDraftPassModeState(draft, nodes) : null;
  const parentId = passModeState?.primaryParentId;
  const parent = passModeState?.primaryParent;
  const activePreset = DEFAULT_DSH_PRESET;
  const activeModel = toCanvasModelId(node?.data.dshModel ?? agentModel ?? 'harness/agent');
  const activeModelHealth = useSyncExternalStore(
    subscribeModelHealth,
    () => getModelHealth(activeModel),
    () => null,
  );
  const runningSameModelCount = useMemo(
    () => countRunningNodesForModel(nodes, activeModel, nodeId),
    [nodes, activeModel, nodeId],
  );
  const parentSessionId = parent?.data.dshSessionId
    ?? parent?.data.canvasExecution?.sessionId
    ?? parent?.data.importSessionId
    ?? parent?.data.researchSessionId;
  const sourceNodeIds = useMemo(() => draft?.sourceNodeIds ?? [], [draft?.sourceNodeIds]);
  const phytoryWorkspaceId = useWorkbench(state => state.phytoryWorkspaceId);
  const skillWorkspaceId = draft?.workspaceId
    ?? (projectId ? inheritedCanvasWorkspace(projectId, sourceNodeIds, nodes) : undefined)
    ?? (phytoryWorkspaceId || undefined);

  const intent = draft?.branchSendIntent;
  const cancelable = intent?.state === 'waiting' && view?.state !== 'sending';
  const dispatching = view?.state === 'sending' || intent?.state === 'dispatching';
  const waiting = (view?.state === 'waiting' || cancelable) && view?.state !== 'error' && !dispatching;
  const parentStatus = parentId ? classifySourceStatus(parentId, nodes) : 'ready';
  const extraWaiting = sourceNodeIds.some(id => id !== parentId && classifySourceStatus(id, nodes) === 'waiting');
  const parentWaiting = parentStatus === 'waiting';
  const anySourceWaiting = parentWaiting || extraWaiting;
  // While queued ('waiting'), drafts stay editable in-place (#21).
  const locked = readOnly || busy || dispatching;
  const wireLocked = locked || waiting || !!intent;

  const action = useCallback((run: () => void) => {
    try { run(); setError(null); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  }, []);

  const handleDraftTextChange = useCallback((nextVal: string) => {
    action(() => editResearchCanvasDraft(nodeId, nextVal));
  }, [action, nodeId]);

  const getCanvasExtraMentions = useCallback(
    (query: string) => collectCanvasMentionItems(nodes, query, { excludeNodeId: nodeId, limit: 12, locale }),
    [nodes, nodeId, locale],
  );

  const buildCanvasWorkspaceMentions = useCallback(
    (entries: readonly WorkspaceTreeEntry[]) => buildWorkspaceMentionItems(entries, nodes, 20),
    [nodes],
  );

  const handleSelectCanvasMention = useCallback((option: MentionAutocompleteOption) => {
    if (option.source === 'canvas' && !wireLocked) {
      try { addBranchReference(nodeId, option.nodeId); } catch { /* text mention still inserted cleanly */ }
    }
  }, [nodeId, wireLocked]);

  const composer = useDualModeComposer({
    draftText: rawDraftText,
    onDraftTextChange: handleDraftTextChange,
    textareaRef: input,
    enabled: eligible,
    locked,
    workspaceId: skillWorkspaceId,
    sessionId: parentSessionId,
    activePreset,
    getExtraMentionItems: getCanvasExtraMentions,
    buildWorkspaceMentions: buildCanvasWorkspaceMentions,
    onSelectMentionOption: handleSelectCanvasMention,
    focusPreventScroll: true,
    locale,
  });

  const { syncCursor: syncComposerCursor } = composer;
  const autocompleteOpen = composer.view.slashMenuOpen || composer.view.mentionMenuOpen;

  useIsomorphicLayoutEffect(() => {
    if (!eligible || !autocompleteOpen) return undefined;
    const anchorEl = autocompleteAnchorRef.current;
    if (!anchorEl) return undefined;

    const updatePlacement = () => {
      const next = measureDraftAutocompletePlacement(anchorEl, DEFAULT_AUTOCOMPLETE_MAX_HEIGHT);
      setPopoverPlacement((prev) => (
        prev.placement === next.placement && prev.maxHeightPx === next.maxHeightPx ? prev : next
      ));
    };

    updatePlacement();
    window.addEventListener('resize', updatePlacement);
    window.addEventListener('scroll', updatePlacement, { capture: true, passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(updatePlacement);
      resizeObserver.observe(anchorEl);
    }

    let viewportObserver: MutationObserver | null = null;
    const viewportEl = anchorEl.closest('.react-flow__viewport');
    if (viewportEl && typeof MutationObserver !== 'undefined') {
      viewportObserver = new MutationObserver(updatePlacement);
      viewportObserver.observe(viewportEl, { attributes: true, attributeFilter: ['style'] });
    }

    return () => {
      window.removeEventListener('resize', updatePlacement);
      window.removeEventListener('scroll', updatePlacement, true);
      resizeObserver?.disconnect();
      viewportObserver?.disconnect();
    };
  }, [
    eligible,
    autocompleteOpen,
    composer.view.slashMenuOpen,
    composer.view.mentionMenuOpen,
    composer.view.groupedSkills.totalCount,
    composer.view.extraMentionOptions.length,
    composer.view.workspaceMentionOptions.length,
  ]);

  useEffect(() => {
    if (!eligible || (!selected && !focusRequestMatches) || locked || !input.current) return;
    syncComposerCursor(focusDraftTextareaAtEnd(input.current));
  }, [eligible, selected, focusRequestMatches, focusNonce, locked, projectId, nodeId, syncComposerCursor]);

  const forceFork = Boolean(
    node?.data.forceFork
    || (draft as { forceFork?: boolean } | undefined)?.forceFork,
  );
  const strategy = useMemo(() => resolveTurnSessionStrategy({
    nodeId,
    targetPreset: activePreset,
    sourceNodeIds,
    nodes,
    edges,
    forceFork,
    branchParentNodeId: draft?.branchParentNodeId,
    contextPassMode: draft?.contextPassMode,
  }), [nodeId, activePreset, sourceNodeIds, nodes, edges, forceFork, draft?.branchParentNodeId, draft?.contextPassMode]);

  const referenceGate = useMemo(
    () => (draft
      ? inspectReferenceSourcesForSubmission(nodes, draft.sourceNodeIds, {
          edges,
          requestId: nodeId,
          workspaceId: skillWorkspaceId,
        })
      : { blocking: [], warnings: [], hasBlocking: false, hasWarnings: false }),
    [draft, nodes, edges, nodeId, skillWorkspaceId],
  );
  const localPreviewGateKey = useMemo(
    () => referenceGate.blocking
      .filter((issue) => issue.reason === 'local-preview')
      .map((issue) => issue.nodeId)
      .sort()
      .join(','),
    [referenceGate.blocking],
  );

  // When a bound workspace already exists and wired local-preview copies are still pending flush,
  // trigger automatic sync once per (project, workspace, pendingSet) so Send unblocks seamlessly.
  useEffect(() => {
    if (!eligible || readOnly || !projectId || !skillWorkspaceId || !localPreviewGateKey) return undefined;
    const attemptKey = `${projectId}:${skillWorkspaceId}:${localPreviewGateKey}`;
    if (autoSyncAttemptedRef.current.has(attemptKey)) return undefined;
    autoSyncAttemptedRef.current.add(attemptKey);
    let cancelled = false;
    setSyncingLocalPreview(true);
    void defaultWorkspaceBindingCoordinator.flushAndReconcileReferences({
      projectId,
      workspaceId: skillWorkspaceId,
      notifyOnImportFlush: true,
    })
      .then((res) => {
        if (!cancelled && res.flushedImports.size > 0) {
          setError(null);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setSyncingLocalPreview(false);
      });
    return () => { cancelled = true; };
  }, [eligible, readOnly, projectId, skillWorkspaceId, localPreviewGateKey]);

  if (!node || !draft || !eligible || example?.completed || node.data.canvasExecution || node.data.researchDelivery) return null;

  const text = rawDraftText;
  const draftInspection = projectId
    ? inspectCanvasDraft(draft, { projectId, requestId: nodeId, nodes, edges })
    : null;
  const upstreamStale = Boolean(draftInspection?.upstreamUpdated && draftInspection.blockingIssues.length === 0);
  const unmountedWorkspaceMentions = skillWorkspaceId && projectId && !readOnly
    ? extractMentionedWorkspacePaths(text, composer.view.knownWorkspacePaths).filter(
      item => !findMountedWorkspacePathNode(nodes, item.path),
    )
    : [];
  const canSubmit = !locked && !waiting && text.trim().length > 0;
  const revertReason = !waiting && !dispatching ? draft.queueRevertReason : undefined;
  const citedEntities = draft.citedEntities ?? [];
  const canToggleContextPassMode = passModeState?.canSessionCarry ?? false;
  const parentStaticallyMissingSession = passModeState?.parentStaticallyMissingSession ?? false;
  const canSelectSessionCarry = passModeState?.canSelectSessionCarry ?? false;
  const effectivePassMode = passModeState?.effectivePassMode ?? null;
  const hasHistory = effectivePassMode === 'session-carry';
  const pendingRefIds = hasHistory && parentId
    ? draft.sourceNodeIds.filter(id => id !== parentId)
    : draft.sourceNodeIds;
  const nextSummary = summarizeMaterialContext({
    scope: 'next',
    sourceIds: pendingRefIds,
    nodes,
    hasHistory,
    ...(effectivePassMode ? { contextPassMode: effectivePassMode } : {}),
    locale,
  });

  const submitGate = resolveDraftSubmitGateState({
    nodeId,
    ...(projectId ? { projectId } : {}),
    draft,
    nodes,
    edges,
    activePreset,
    canSubmit,
    hasBlockingReference: referenceGate.hasBlocking,
    forceFork,
    strategy,
    effectivePassMode,
    parentWaiting,
    runtimeCarryBlock,
  });
  const {
    activeCarryBlock,
    standardSubmitBlocked,
    fallbackSubmitBlocked,
  } = submitGate;
  const parentTokenCount = parent?.data.tokenCount ?? 0;
  const parentSmartZoneOver = Boolean(
    effectivePassMode === 'session-carry'
    && !activeCarryBlock
    && computeSmartZoneStatus(parentTokenCount) === 'over',
  );

  const parentLabel = compactParentLabel(parent);
  const extraCount = (strategy.kind === 'continue' || strategy.kind === 'fork') ? strategy.extraSourceIds.length : 0;
  const showStaticMissingSessionHint = Boolean(
    parentStaticallyMissingSession
    && effectivePassMode === 'output-citation'
    && !activeCarryBlock,
  );
  const strategyLabel = showStaticMissingSessionHint
    ? copy.strategyStaticMissingSession
    : strategy.kind === 'continue'
      ? (parentLabel
        ? copy.strategyContinueNamed(parentLabel, extraCount)
        : copy.strategyContinueAnon(extraCount))
      : strategy.kind === 'fork'
        ? (parentLabel
          ? copy.strategyForkNamed(parentLabel, extraCount)
          : copy.strategyForkAnon(extraCount))
        : strategy.kind === 'blocked'
          ? (parentWaiting && strategy.reasonCode === 'parent-session-missing'
            ? copy.strategyWaitingParent
            : (strategy.reasonCode === 'preset-mismatch' ? copy.strategyBlockedPreset : copy.strategyBlockedMissing))
          : sourceNodeIds.length > 0
            ? (parentLabel && sourceNodeIds.length === 1
              ? copy.strategyOutputSingle(parentLabel)
              : copy.strategyOutputMulti(sourceNodeIds.length))
            : copy.strategyNewSession;

  const isEmptyDropTarget = canToggleContextPassMode
    ? nextSummary.total === 0
    : (nextSummary.total === 0 && !hasHistory);
  const dropCaption = canToggleContextPassMode
    ? (nextSummary.total === 0
      ? (locale === 'en' ? 'Drop reference sources to attach' : '可拖入附加引用资料')
      : effectivePassMode === 'session-carry'
        ? (locale === 'en' ? `Attached: ${nextSummary.description}` : `已附加 ${nextSummary.description}`)
        : (locale === 'en' ? `Cited: ${nextSummary.description}` : `已引用 ${nextSummary.description}`))
    : (isEmptyDropTarget
      ? (locale === 'en' ? 'Drop reference sources here' : '可拖入引用资料')
      : nextSummary.caption);

  const confirmedExampleLiveVersion = example?.native
    && draft.composition.datasetVersion
    && draft.exampleConfirmedDatasetVersion === draft.composition.datasetVersion
    ? draft.composition.datasetVersion
    : null;

  const convertToLive = async () => {
    if (locked || convertingLive) return false;
    setConvertingLive(true);
    setLiveVersionError(null);
    try {
      const result = await convertExampleToLive(nodeId);
      if (!result.ok) {
        setLiveVersionError(result.error);
        return false;
      }
      return true;
    } finally {
      setConvertingLive(false);
    }
  };

  const readLiveDraftText = () => {
    const liveNode = useWorkbench.getState().nodes.find((item) => item.id === nodeId);
    const liveDraft = liveNode?.data.questionDraft;
    if (liveDraft) {
      return liveDraft.branchDraftText
        ?? (liveNode?.data.researchCanvasFollowUp as { draftText?: string } | undefined)?.draftText
        ?? liveDraft.question;
    }
    return input.current?.value ?? '';
  };

  const dispatchDraftSubmit = async ({
    submitText,
    forceOutputCitation,
  }: {
    submitText: string;
    forceOutputCitation: boolean;
  }) => {
    if (flight.current) return;
    flight.current = true;
    setBusy(true);
    setError(null);
    const pendingInkSnapshots = screenInkStore.consumePendingSnapshots();
    try {
      const result = await executeDraftSubmitWithGates({
        nodeId,
        text: submitText,
        preset: activePreset,
        model: activeModel,
        workspaceSignals: [...composer.view.workspaceSignals],
        effectiveWorkspaceId: skillWorkspaceId || useWorkbench.getState().phytoryWorkspaceId || undefined,
        referenceGate,
        forceOutputCitation,
        ...(pendingInkSnapshots.length > 0 ? { screenInkAttachments: pendingInkSnapshots } : {}),
      });
      if (
        result.status === 'blocked-slash'
        || result.status === 'blocked-reference'
        || result.status === 'blocked-workspace'
      ) {
        if (pendingInkSnapshots.length > 0) {
          screenInkStore.restorePendingSnapshots(pendingInkSnapshots);
        }
        if (result.error) setError(result.error);
        return;
      }
      if (result.status === 'dispatched' && result.submitResult?.status === 'version-error') {
        if (pendingInkSnapshots.length > 0) {
          screenInkStore.restorePendingSnapshots(pendingInkSnapshots);
        }
        setLiveVersionError(result.submitResult.error);
      } else if (result.status === 'dispatched') {
        composer.resetTransientAfterSubmit();
        setLiveVersionError(null);
      }
    } catch (caught) {
      if (pendingInkSnapshots.length > 0) {
        screenInkStore.restorePendingSnapshots(pendingInkSnapshots);
      }
      if (caught instanceof SessionCarryBlockedError && !forceOutputCitation) {
        setError(null);
      } else {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
      composer.recoverAfterError({
        currentDraft: readLiveDraftText(),
        restoreDraftOnError: text,
      });
    } finally {
      flight.current = false;
      setBusy(false);
    }
  };

  const runSubmit = async (forceOutputCitation: boolean) => {
    await runDraftSubmitWithPrecheck({
      gate: submitGate,
      inFlight: flight.current,
      forceOutputCitation,
      text,
      validateSlashInvocation: composer.validateSlashInvocation,
      onSlashError: setError,
      dispatch: dispatchDraftSubmit,
    });
  };

  const submit = async () => runSubmit(false);

  const fallbackToOutputCitationAndSend = async () => runSubmit(true);

  const modify = async () => {
    if (flight.current) return;
    flight.current = true; setBusy(true); setError(null);
    try {
      await cancelBranchSend(nodeId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      flight.current = false; setBusy(false);
    }
  };

  const handlePinWorkspacePath = async (target: { path: string; kind: 'file' | 'directory'; size?: number; name?: string }) => {
    if (!projectId || !skillWorkspaceId || readOnly || pinningPath) return;
    setPinningPath(target.path);
    try {
      const anchor = {
        x: Math.round(node.position.x + (node.width ?? 420) + 48),
        y: Math.round(node.position.y),
      };
      const res = await pinWorkspaceMentionToCanvas(projectId, skillWorkspaceId, target, anchor);
      const wb = useWorkbench.getState();
      if (res.status === 'mounted') {
        wb.notify('success', `已固定为画布资料卡：@${target.path}`);
      } else if (res.status === 'already-mounted') {
        wb.notify('info', `画布上已有此引用资料卡：@${target.path}`);
      } else {
        wb.notify('error', `未能固定引用资料卡：@${target.path}`);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setPinningPath(null);
    }
  };

  const handleRecheckMissingNode = async (targetNodeId: string) => {
    if (readOnly || !projectId || !skillWorkspaceId || recheckingNodeId) return;
    setRecheckingNodeId(targetNodeId);
    try {
      const res = await defaultWorkspaceBindingCoordinator.flushAndReconcileReferences({
        projectId,
        workspaceId: skillWorkspaceId,
        targetNodeIds: [targetNodeId],
        skipFlush: true,
      });
      const wb = useWorkbench.getState();
      if (res.restoredNodeIds.includes(targetNodeId)) {
        wb.notify('success', '原路径已恢复可用，可继续发送');
        setError(null);
      } else {
        wb.notify('info', '原路径仍不可用，请点击「重新定位路径」选择新位置');
      }
    } finally {
      setRecheckingNodeId(null);
    }
  };

  const handleSyncLocalPreviewCopies = async () => {
    if (readOnly || !projectId || !skillWorkspaceId || syncingLocalPreview) return;
    setSyncingLocalPreview(true);
    setError(null);
    try {
      const res = await defaultWorkspaceBindingCoordinator.flushAndReconcileReferences({
        projectId,
        workspaceId: skillWorkspaceId,
        notifyOnImportFlush: true,
      });
      if (res.flushedImports.size === 0) {
        useWorkbench.getState().notify('info', '未能找到可同步的本地副本，可重新导入文件或移除此引用');
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSyncingLocalPreview(false);
    }
  };

  return (
    <section
      className="research-canvas-draft-input nodrag nopan nowheel"
      data-research-canvas-follow-up={nodeId}
      onClick={event => event.stopPropagation()}
    >
      {example ? (
        <div className="wb-example-version-row">
          <p className="wb-research-note">
            {example.native ? '实际研究 · 按当前数据版本运行。' : '示例演练 · 发送将播放本场景预设回复。'}
          </p>
          {confirmedExampleLiveVersion ? (
            <span className="wb-pill wb-pill--validated" data-example-live-version-badge={confirmedExampleLiveVersion}>
              实测版本 · {confirmedExampleLiveVersion}
            </span>
          ) : example.native ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={locked || convertingLive}
              data-example-version-retry={nodeId}
              onClick={() => void convertToLive()}
            >
              {convertingLive ? '读取版本中…' : '读取实测版本'}
            </button>
          ) : null}
        </div>
      ) : null}
      {example && liveVersionError ? (
        <div className="wb-example-version-error" role="alert" data-example-version-error={nodeId}>
          <span>{liveVersionError}</span>
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={locked || convertingLive}
            data-example-version-retry={nodeId}
            onClick={() => void convertToLive()}
          >
            {convertingLive ? '读取版本中…' : '重试读取版本'}
          </button>
        </div>
      ) : null}
      <ResearchCanvasSourceReturns nodeId={nodeId} />
      <ScreenInkAttachmentChips
        snapshots={screenInkSnap.pendingSnapshots}
        locale={locale}
        disabled={wireLocked}
        error={screenInkSnap.lastError}
        onRemove={(snapshotId) => screenInkStore.removePendingSnapshot(snapshotId)}
        onDismissError={() => screenInkStore.dismissError()}
      />
      {citedEntities.length > 0 ? (
        <div
          className="wb-draft-cited-items"
          data-draft-cited-items={nodeId}
          role="list"
          aria-label={copy.citedItemsAria}
        >
          {citedEntities.map((item) => (
            <span
              key={canvasCitedEntityDedupeKey(item)}
              className="wb-draft-cited-item"
              role="listitem"
              data-draft-cited-item=""
              data-draft-cited-key={item.key}
              data-draft-cited-value={item.value}
              data-draft-cited-view-id={item.viewId || undefined}
            >
              <span className="wb-draft-cited-item-label" title={item.label}>
                {item.label}
              </span>
              {!wireLocked ? (
                <button
                  type="button"
                  className="wb-draft-cited-item-remove"
                  data-draft-cited-remove={`${item.key}:${item.value}`}
                  aria-label={copy.removeCitedItemAria(item.label)}
                  title={copy.removeCitedItemAria(item.label)}
                  onClick={() => action(() => removeDraftCitedEntity(nodeId, item.key, item.value))}
                >
                  ×
                </button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
      <div
        ref={autocompleteAnchorRef}
        className="wb-draft-input-anchor"
        data-draft-autocomplete-anchor={nodeId}
        data-draft-autocomplete-open={autocompleteOpen ? 'true' : 'false'}
      >
        <label className="wb-draft-input-field">
          <textarea
            ref={input}
            data-research-canvas-draft-input={nodeId}
            aria-label={copy.promptAria}
            {...composer.comboboxAria}
            aria-describedby={referenceGate.hasBlocking ? gateBannerId : undefined}
            rows={3}
            value={text}
            disabled={locked}
            maxLength={24000}
            placeholder={citedEntities.length > 0 ? copy.citedPromptPlaceholder : copy.promptPlaceholder}
            {...composer.textareaHandlers}
            onKeyDown={(event) => composer.handleTextareaKeyDown(event, submit)}
          />
        </label>

        {composer.view.slashMenuOpen ? (
          <div
            className={`wb-draft-autocomplete-popover wb-draft-autocomplete-popover--${popoverPlacement.placement} nodrag nopan nowheel`}
            data-draft-autocomplete-popover="slash"
            data-draft-autocomplete-placement={popoverPlacement.placement}
          >
            <ComposerSlashSkillPopup
              scope="canvas"
              ownerId={nodeId}
              menuId={composer.slashMenuId}
              locale={locale}
              floating
              maxHeightPx={popoverPlacement.maxHeightPx}
              groupedSkills={composer.view.groupedSkills}
              skillsCount={composer.view.skills.length}
              skillsStatus={composer.view.skillsStatus}
              slashQuery={composer.view.slashMatch?.query ?? ''}
              globalExpanded={composer.view.globalExpanded}
              safeActiveSkillIndex={composer.view.safeActiveSkillIndex}
              onHoverIndex={composer.hoverSlashSkill}
              onSelectSkill={composer.selectSlashSkill}
              onToggleGlobal={composer.toggleGlobalSkills}
              onRetryLoad={composer.retryLoadSkills}
            />
          </div>
        ) : null}

        {composer.view.mentionMenuOpen ? (
          <div
            className={`wb-draft-autocomplete-popover wb-draft-autocomplete-popover--${popoverPlacement.placement} nodrag nopan nowheel`}
            data-draft-autocomplete-popover="mention"
            data-draft-autocomplete-placement={popoverPlacement.placement}
          >
            <ComposerMentionPopup
              scope="canvas"
              ownerId={nodeId}
              menuId={composer.mentionMenuId}
              locale={locale}
              floating
              maxHeightPx={popoverPlacement.maxHeightPx}
              workspaceId={skillWorkspaceId}
              mentionQuery={composer.view.mentionMatch?.query ?? ''}
              extraMentionOptions={composer.view.extraMentionOptions}
              workspaceMentionOptions={composer.view.workspaceMentionOptions}
              workspaceLoading={composer.view.workspaceMentionLoading}
              safeActiveMentionIndex={composer.view.safeActiveMentionIndex}
              onHoverIndex={composer.hoverMentionOption}
              onSelectOption={composer.selectMentionOption}
              renderWorkspaceItemAccessory={(item) => (
                item.mountedNodeId ? (
                  <span className="wb-mention-mounted-tag">{copy.onCanvasTag}</span>
                ) : !readOnly && projectId ? (
                  <button
                    type="button"
                    className="wb-mention-pin-btn"
                    disabled={pinningPath === item.path}
                    data-mention-pin-card={item.path}
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => void handlePinWorkspacePath({
                      path: item.path,
                      kind: item.kind,
                      size: item.size,
                      name: item.name,
                    })}
                  >
                    {pinningPath === item.path ? copy.pinning : copy.pinToCanvas}
                  </button>
                ) : null
              )}
            />
          </div>
        ) : null}
      </div>

      {unmountedWorkspaceMentions.length > 0 ? (
        <div
          className="wb-draft-unmounted-mentions"
          data-draft-unmounted-mentions={nodeId}
        >
          <span className="wb-draft-unmounted-label">{copy.unmountedMentionsLabel}</span>
          {unmountedWorkspaceMentions.map(item => (
            <span key={item.path} className="wb-draft-unmounted-chip">
              <code title={item.path}>{item.rawMention}</code>
              <button
                type="button"
                className="wb-mention-pin-btn"
                disabled={pinningPath === item.path}
                data-inline-pin-mention={item.path}
                onClick={() => void handlePinWorkspacePath({
                  path: item.path,
                  kind: item.isDirectory ? 'directory' : 'file',
                })}
              >
                {pinningPath === item.path ? copy.pinning : copy.pinToCanvas}
              </button>
            </span>
          ))}
        </div>
      ) : null}

      <p
        className={`wb-context-caption contextCaption refDrop${isEmptyDropTarget ? ' wb-context-caption--drop-empty' : ''}`}
        data-context-anchor="next"
        data-context-drop-empty={isEmptyDropTarget ? 'true' : undefined}
      >
        {isEmptyDropTarget ? <Icon name="link" size={12} className="wb-context-drop-icon" /> : null}
        <span>{dropCaption}</span>
      </p>

      {pendingRefIds.map(sourceId => {
        const source = nodes.find(item => item.id === sourceId);
        const owner = source?.data.canvasAnswer ? nodes.find(item => item.id === source.data.canvasAnswer?.requestNodeId) : source;
        const pending = owner?.data.canvasExecution && owner.data.canvasExecution.observation !== 'completed';
        const later = laterBranchAnswers(sourceId, nodes, edges);
        return (
          <div className="research-branch-reference" key={sourceId} data-branch-reference={sourceId}>
            <p>{copy.citationPrefix}{source?.data.question || copy.sourceUnavailable}{pending ? copy.waitingAnswerSuffix : ''}</p>
            <button type="button" className="wb-toolbar-btn" data-branch-reference-open={sourceId}
              onClick={() => useWorkbench.getState().focusNode(sourceId)}>{copy.view}</button>
            <button type="button" className="wb-toolbar-btn" data-branch-reference-remove={sourceId} title={copy.removeRefTitle} disabled={wireLocked}
              onClick={() => action(() => removeBranchReference(nodeId, sourceId))}>{copy.remove}</button>
            {later.length ? (
              <details data-branch-reference-later={sourceId}>
                <summary>{locale === 'en' ? 'Later answers available' : '有后续回答'}</summary>
                {later.map(laterId => (
                  <div key={laterId} data-branch-reference-later-answer={laterId}>
                    <p>{nodes.find(item => item.id === laterId)?.data.response}</p>
                    <button type="button" className="wb-toolbar-btn" disabled={wireLocked}
                      onClick={() => action(() => chooseLaterBranchAnswer(nodeId, sourceId, laterId, 'replace'))}>{locale === 'en' ? 'Use later turn' : '换用后续轮'}</button>
                    <button type="button" className="wb-toolbar-btn" disabled={wireLocked}
                      onClick={() => action(() => chooseLaterBranchAnswer(nodeId, sourceId, laterId, 'both'))}>{locale === 'en' ? 'Cite both' : '并列引用'}</button>
                  </div>
                ))}
              </details>
            ) : null}
          </div>
        );
      })}

      {referenceGate.hasBlocking ? (
        <div
          id={gateBannerId}
          className="wb-draft-ref-gate-banner"
          role="alert"
          data-draft-reference-gate={nodeId}
        >
          {referenceGate.blocking.map(issue => (
            <div key={`${issue.reason}:${issue.nodeId}`} className="wb-draft-ref-gate-item">
              <p className="wb-draft-ref-gate-msg">{issue.message}</p>
              <div className="wb-draft-ref-gate-actions">
                {issue.reason === 'local-preview' ? (
                  skillWorkspaceId && projectId ? (
                    <button
                      type="button"
                      className="wb-toolbar-btn wb-toolbar-btn--primary"
                      disabled={locked || syncingLocalPreview}
                      data-draft-gate-sync={issue.nodeId}
                      onClick={() => {
                        if (locked || syncingLocalPreview) return;
                        void handleSyncLocalPreviewCopies();
                      }}
                    >
                      {syncingLocalPreview ? copy.syncingCopies : copy.syncCopiesToWorkspace}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="wb-toolbar-btn wb-toolbar-btn--primary"
                      disabled={locked}
                      data-draft-gate-bind={issue.nodeId}
                      onClick={() => {
                        if (locked) return;
                        useWorkbench.getState().openWorkspaceInitPrompt({
                          mode: 'bind',
                          command: 'reference-source-bind',
                          reason: issue.message,
                          pendingText: text,
                          sourceNodeId: nodeId,
                        });
                      }}
                    >
                      {copy.bindWorkspace}
                    </button>
                  )
                ) : (
                  <>
                    <button
                      type="button"
                      className="wb-toolbar-btn wb-toolbar-btn--primary"
                      disabled={locked}
                      data-draft-gate-relocate={issue.nodeId}
                      onClick={() => {
                        if (locked) return;
                        useWorkbench.getState().openSourceRelocateDialog(issue.nodeId);
                      }}
                    >
                      {copy.relocatePath}
                    </button>
                    {skillWorkspaceId && projectId ? (
                      <button
                        type="button"
                        className="wb-toolbar-btn"
                        disabled={locked || recheckingNodeId === issue.nodeId}
                        data-draft-gate-recheck={issue.nodeId}
                        onClick={() => {
                          if (locked) return;
                          void handleRecheckMissingNode(issue.nodeId);
                        }}
                      >
                        {recheckingNodeId === issue.nodeId ? copy.checking : copy.recheck}
                      </button>
                    ) : null}
                  </>
                )}
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  disabled={wireLocked}
                  data-draft-gate-remove={issue.nodeId}
                  onClick={() => {
                    if (wireLocked) return;
                    action(() => removeBranchReference(nodeId, issue.nodeId));
                  }}
                >
                  {copy.removeRefAndSend}
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {referenceGate.hasWarnings ? (
        <div
          className="wb-draft-stale-warning"
          role="status"
          data-draft-stale-columns-warning={nodeId}
        >
          {referenceGate.warnings.map(warn => (
            <div key={warn.nodeId} className="wb-draft-stale-warning-item">
              <span>
                {locale === 'en'
                  ? `${warn.title}: ${warn.summary} (shifted column indices are never cited silently; send as-is or reselect columns)`
                  : `${warn.title}：${warn.summary}（不会静默按位移列号引用，可直接发送或重选列）`}
              </span>
              <button
                type="button"
                className="wb-toolbar-btn"
                data-draft-stale-open-reader={warn.nodeId}
                onClick={() => useWorkbench.getState().openSourceReader(warn.nodeId)}
              >
                {locale === 'en' ? 'Open reader to reselect' : '打开阅读器重选列'}
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {upstreamStale && !waiting ? (
        <p className="wb-draft-upstream-hint" role="status" data-draft-upstream-stale={nodeId}>
          {copy.upstreamStaleHint}
        </p>
      ) : null}
      {waiting ? (
        <p
          className="wb-queue-waiting-banner"
          role="status"
          data-branch-send-waiting=""
          data-queue-waiting-banner={nodeId}
        >
          {copy.queuedWaitingBanner}
        </p>
      ) : null}
      {!waiting && anySourceWaiting ? (
        <p className="wb-queue-hint" role="status" data-branch-parent-waiting="">
          {copy.parentRunningHint}
        </p>
      ) : null}
      {revertReason ? (
        <div className="wb-queue-revert-banner" role="alert" data-queue-revert-reason={nodeId}>
          <span>{revertReason}</span>
          {!readOnly ? (
            <button
              type="button"
              className="wb-link-btn"
              data-queue-revert-dismiss={nodeId}
              onClick={() => clearQueueRevertReason(nodeId)}
            >
              {copy.dismiss}
            </button>
          ) : null}
        </div>
      ) : null}
      {activeCarryBlock ? (
        <div
          id={carryBlockBannerId}
          className="wb-draft-carry-blocked"
          role="alert"
          data-session-carry-blocked={activeCarryBlock.reasonCode}
        >
          <p className="wb-draft-carry-blocked-msg">{activeCarryBlock.reason}</p>
          <div className="wb-draft-carry-blocked-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              disabled={wireLocked || fallbackSubmitBlocked}
              data-session-carry-fallback-send={nodeId}
              onClick={() => void fallbackToOutputCitationAndSend()}
            >
              {copy.fallbackSendCitation}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={wireLocked}
              data-session-carry-switch-only={nodeId}
              onClick={() => action(() => setDraftContextPassMode(nodeId, 'output-citation'))}
            >
              {copy.switchToCitation}
            </button>
          </div>
        </div>
      ) : null}

      {parentSmartZoneOver ? (
        <div
          className="wb-draft-smart-zone-advisory"
          role="status"
          data-smart-zone-carry-advisory="over"
        >
          <span>
            {locale === 'en'
              ? `Parent session is over Smart Zone (~${formatTokenCountCompact(parentTokenCount)} tokens); switch to Output citation to isolate history or create a handoff.`
              : `父会话已进入超区（约 ${formatTokenCountCompact(parentTokenCount)} tokens），不会自动切断或压缩；建议切至「仅引输出」隔离历史，或使用 /handoff 交接续跑。`}
          </span>
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={wireLocked}
            data-smart-zone-switch-citation={nodeId}
            onClick={() => action(() => setDraftContextPassMode(nodeId, 'output-citation'))}
          >
            {locale === 'en' ? 'Switch to output citation' : '切至「仅引输出」'}
          </button>
        </div>
      ) : null}

      {(error || view?.error) ? <p role="alert" style={{ color: 'var(--color-status-danger)', margin: '4px 0' }}>{error || view?.error}</p> : null}

      <div className="wb-dsh-capability-bar" data-dsh-capability-bar="">
        {canToggleContextPassMode ? (
          <div
            className="wb-context-pass-toggle"
            role="group"
            aria-label={copy.passModeGroupAria}
            data-context-pass-group={nodeId}
          >
            <button
              type="button"
              className={`wb-context-pass-btn${effectivePassMode === 'session-carry' ? ' is-active is-carry' : ''}`}
              disabled={wireLocked || !canSelectSessionCarry}
              data-context-pass-toggle="session-carry"
              aria-pressed={effectivePassMode === 'session-carry'}
              title={parentStaticallyMissingSession ? copy.sessionCarryDisabledMissingSession : copy.sessionCarryTitle}
              onClick={() => action(() => setDraftContextPassMode(nodeId, 'session-carry'))}
            >
              {copy.sessionCarry}
            </button>
            <button
              type="button"
              className={`wb-context-pass-btn${effectivePassMode === 'output-citation' ? ' is-active is-citation' : ''}`}
              disabled={wireLocked}
              data-context-pass-toggle="output-citation"
              aria-pressed={effectivePassMode === 'output-citation'}
              title={copy.outputCitationTitle}
              onClick={() => action(() => setDraftContextPassMode(nodeId, 'output-citation'))}
            >
              {copy.outputCitation}
            </button>
          </div>
        ) : null}

        <span className="wb-spacer" />

        {example && !example.native ? (
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={wireLocked || convertingLive}
            data-research-canvas-convert-native={nodeId}
            onClick={() => void convertToLive()}
          >
            {convertingLive ? copy.readingVersion : copy.convertLive}
          </button>
        ) : null}

        {cancelable && !dispatching ? (
          <button type="button" className="wb-toolbar-btn" disabled={readOnly || busy}
            data-branch-send-modify={nodeId} data-queue-cancel={nodeId} onClick={() => void modify()}>{copy.cancelQueue}</button>
        ) : (
          <button
            type="button"
            className={`wb-toolbar-btn ${anySourceWaiting ? 'wb-toolbar-btn--queued' : 'wb-toolbar-btn--primary'}`}
            disabled={standardSubmitBlocked}
            aria-describedby={referenceGate.hasBlocking ? gateBannerId : activeCarryBlock ? carryBlockBannerId : undefined}
            data-branch-send={nodeId}
            data-queue-submit={anySourceWaiting ? nodeId : undefined}
            data-research-canvas-draft-send={example ? nodeId : undefined}
            onClick={() => void submit()}
          >
            {busy ? copy.sendingBtn : anySourceWaiting ? copy.queueSend : upstreamStale ? copy.syncAndSend : copy.send}
          </button>
        )}
      </div>

      <div
        className="wb-dsh-strategy-hint"
        data-dsh-strategy-hint={strategy.kind}
        data-dsh-static-missing-session={showStaticMissingSessionHint ? 'true' : undefined}
      >
        {strategyLabel}
      </div>
      {activeModelHealth && activeModelHealth.status !== 'ok' ? (
        <div
          role="status"
          data-dsh-model-health-hint={activeModelHealth.status}
          style={{ fontSize: 11.5, color: activeModelHealth.status === 'rate_limited' ? 'var(--color-status-warn)' : 'var(--color-status-danger)', marginTop: 3 }}
        >
          {copy.channelHintPrefix}{activeModelHealth.reason}
        </div>
      ) : null}
      {runningSameModelCount > 0 ? (
        <div
          role="status"
          data-dsh-concurrency-hint=""
          style={{ fontSize: 11.5, color: 'var(--color-status-warn)', marginTop: 3 }}
        >
          {copy.concurrencyHint(runningSameModelCount)}
        </div>
      ) : null}
    </section>
  );
}
