/**
 * Workbench-wide Generative Surface Host (#260, extending ADR-0032 & ADR-0034).
 *
 * Single source of truth across all 5 generative host surfaces:
 *   - `SessionChatPane` (`session-chat`)
 *   - `ReportStageCard` / `ReportStageBlocksSurface` (`stage-card`)
 *   - `CanvasRightDrawer` & `ThoughtNodeCard` (`canvas-node`)
 *   - `CanvasComposedViewCard` (`canvas-composed`)
 *
 * Owns:
 *   1. Canonical `sessionId` (6-field Thought/Answer/Request-anchor chain) and `workspaceId` resolution.
 *   2. Live `canWriteGraph` / read-only gating per target kind.
 *   3. Unified `prefill_followup` / `cite_entity` / `stage_action` / `locate_source` dispatch,
 *      plus Canvas-local `stage-prefill` & `stage-cite` follow-up draft routing (#256 parity).
 *   4. Unified `pinToStage` / `sendToCanvas` actions for both `phytory-ui` and `phytory-artifact` fences.
 */
import {
  buildReportStageCardFromArtifact,
  type GenerativeArtifactMetadata,
} from '../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import {
  buildComposedReportArtifactCard,
  type ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  citeEntityToCanvasDraft,
  openBranchDraft,
  openThoughtDraft,
} from './canvas-draft-store.ts';
import { normalizeCanvasCitedEntity } from './execution-context.ts';
import {
  canWriteGraph,
  type GraphWriteLockState,
} from './canvas-graph-transaction.ts';
import { emitGenerativeArtifactToStage } from './generative-artifacts-client.ts';
import { resolveDefaultGenerativeExplorationBadge } from './session-stage/stage-badges.ts';
import type {
  GenerativeContainerSurface,
  SurfaceIntent,
} from './generative-surface/types.ts';
import {
  workbenchPanelCoordinator,
  type IsolatedPanelCoordinator,
  type IsolatedPanelReturnTarget,
} from './isolated-panel-coordinator.ts';
import type { WorkbenchNode } from './model.ts';
import {
  getSessionComposerDraft,
  setSessionComposerDraft,
} from './session-draft-store.ts';
import {
  useSessionStageStore,
  type SessionStageStoreApi,
} from './session-stage-store.ts';
import type { WorkbenchLocale } from './settings.ts';
import { useWorkbench } from '../store.ts';

export type ExternalSurfaceIntent = Exclude<SurfaceIntent, { type: 'local_state' }>;

export interface GenerativeEntityCitationPayload {
  reportId: string;
  title: string;
  badge?: string;
  filterSummary?: string;
  snapshotSummary?: string;
}

export interface PhytoryUiFenceActionPayload {
  code: string;
  blockIndex: number;
  viewId?: string;
  title?: string;
  span?: 'full' | 'wide' | 'half' | 'compact';
}

export interface PhytoryArtifactFenceActionPayload {
  descriptor: GenerativeArtifactMetadata;
  blockIndex: number;
}

export interface SessionChatHostTarget {
  readonly kind: 'session-chat';
  readonly workspaceId?: string | null;
  readonly sessionId?: string | null;
  readonly turnIndex?: number;
  readonly turnQuestion?: string;
  readonly locale?: WorkbenchLocale;
  readonly readOnly?: boolean;
  readonly writeBlocked?: boolean;
  readonly onDraftApplied?: (prompt: string) => void;
}

export interface StageCardHostTarget {
  readonly kind: 'stage-card';
  readonly cardId: string;
  readonly workspaceId?: string | null;
  readonly fallbackWorkspaceId?: string | null;
  readonly locale?: WorkbenchLocale;
  readonly readOnly?: boolean;
  readonly onCiteEntity?: (chip: GenerativeEntityCitationPayload) => void;
  readonly onSurfaceIntent?: (intent: ExternalSurfaceIntent) => void;
}

export interface CanvasNodeHostTarget {
  readonly kind: 'canvas-node';
  readonly nodeId: string;
  readonly node?: Pick<WorkbenchNode, 'data'> | null;
  readonly requestAnchorNode?: Pick<WorkbenchNode, 'data'> | null;
  readonly workspaceId?: string | null;
  readonly sessionId?: string | null;
  readonly containerSurface: 'drawer' | 'fullscreen';
  readonly locale?: WorkbenchLocale;
  readonly readOnly?: boolean;
  readonly canMutate?: boolean;
  readonly cardArchived?: boolean;
  readonly onOpenFullscreen?: (triggerEl?: HTMLElement) => void;
  readonly onCloseFullscreen?: () => void;
}

export interface CanvasComposedHostTarget {
  readonly kind: 'canvas-composed';
  readonly nodeId: string;
  readonly handoffWorkspaceId?: string | null;
  readonly workspaceId?: string | null;
  readonly sessionId?: string | null;
  readonly containerSurface: 'canvas-card' | 'drawer' | 'fullscreen';
  readonly locale?: WorkbenchLocale;
  readonly readOnly?: boolean;
  readonly canMutate?: boolean;
  readonly cardArchived?: boolean;
  readonly onCloseFullscreen?: () => void;
}

export type GenerativeSurfaceHostTarget =
  | SessionChatHostTarget
  | StageCardHostTarget
  | CanvasNodeHostTarget
  | CanvasComposedHostTarget;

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

export type GenerativeSurfaceIntentDispatchResult =
  | { status: 'blocked' | 'delegated' | 'applied' | 'queued_prefill' | 'ignored' | 'error' }
  | { status: 'spawned'; draftId: string };

export interface DispatchSessionSurfaceIntentOptions extends SessionSurfaceIntentPolicyOptions {
  workspaceId?: string | null;
  fallbackWorkspaceId?: string | null;
  /** Source prefix for synthesized entity citations (e.g. `'chat'` or report card ID). */
  citationSourceId: string;
  onSurfaceIntent?: (intent: ExternalSurfaceIntent) => void;
  onCiteEntity?: (chip: GenerativeEntityCitationPayload) => void;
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

export interface GenerativeSurfaceHostDeps {
  workbenchStore?: typeof useWorkbench;
  stageStore?: SessionStageStoreApi;
  coordinator?: Pick<IsolatedPanelCoordinator, 'handoffReportCardToCanvas'>;
}

export interface ResolvedGenerativeSurfaceHostBinding {
  readonly target: GenerativeSurfaceHostTarget;
  readonly workspaceId: string | null;
  readonly sessionId: string | null;
  readonly locale: WorkbenchLocale;
  readonly containerSurface: GenerativeContainerSurface;
  readonly readOnly: boolean;
  readonly canDispatchIntent: (intent: ExternalSurfaceIntent) => boolean;
  readonly onIntent: (intent: ExternalSurfaceIntent) => void;
  readonly onArtifactPrefillFollowup?: (draftPrompt: string) => boolean;
  readonly onArtifactCite?: IsolatedPanelReturnTarget['onCite'];
  readonly onPinUiFence?: (payload: PhytoryUiFenceActionPayload) => void;
  readonly onSendUiFenceToCanvas?: (payload: PhytoryUiFenceActionPayload) => void;
  readonly onPinArtifactFence?: (payload: PhytoryArtifactFenceActionPayload) => void;
  readonly onSendArtifactFenceToCanvas?: (payload: PhytoryArtifactFenceActionPayload) => void;
  readonly onOpenFullscreenFence?: (triggerEl?: HTMLElement) => void;
  readonly onCiteUiFence?: (payload: PhytoryUiFenceActionPayload) => void;
  readonly onCiteArtifactFence?: (payload: PhytoryArtifactFenceActionPayload) => void;
  readonly onSendUiFenceToExplorationStage?: (payload: PhytoryUiFenceActionPayload) => void;
  readonly onDetachUiFenceToComposedNode?: (payload: PhytoryUiFenceActionPayload) => void;
  readonly onSendArtifactFenceToExplorationStage?: (payload: PhytoryArtifactFenceActionPayload) => void;
  readonly onDetachArtifactFenceToComposedNode?: (payload: PhytoryArtifactFenceActionPayload) => void;
}

type WorkbenchSnapshotState = ReturnType<typeof useWorkbench.getState>;

function normalizeNonEmpty(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Canonical 6-field `sessionId` resolution for Canvas Thought / Answer nodes.
 * Shared across `CanvasRightDrawer` and `ThoughtNodeCard` (eliminating 4-vs-6 field drift).
 */
export function resolveCanvasNodeSessionId(
  node: Pick<WorkbenchNode, 'data'> | null | undefined,
  requestAnchorNode?: Pick<WorkbenchNode, 'data'> | null,
  allNodes?: readonly WorkbenchNode[],
): string | null {
  if (!node) return null;
  const direct =
    normalizeNonEmpty(node.data.dshSessionId)
    ?? normalizeNonEmpty(node.data.importSessionId)
    ?? normalizeNonEmpty(node.data.researchSessionId)
    ?? normalizeNonEmpty(node.data.canvasAnswer?.sessionId);
  if (direct) return direct;

  const anchor = requestAnchorNode
    ?? (node.data.canvasAnswer?.requestNodeId && allNodes
      ? allNodes.find((item) => item.id === node.data.canvasAnswer?.requestNodeId) ?? null
      : null);
  return (
    normalizeNonEmpty(anchor?.data.dshSessionId)
    ?? normalizeNonEmpty(anchor?.data.canvasExecution?.sessionId)
    ?? null
  );
}

/**
 * Canonical `workspaceId` resolution across all 4 generative surface target kinds.
 */
export function resolveGenerativeSurfaceWorkspaceId(
  target: GenerativeSurfaceHostTarget,
  state: Pick<WorkbenchSnapshotState, 'phytoryWorkspaceId' | 'sessionModeWorkspaceId'> = useWorkbench.getState(),
): string | null {
  switch (target.kind) {
    case 'session-chat':
      return normalizeNonEmpty(target.workspaceId)
        ?? (target.workspaceId === null ? null : normalizeNonEmpty(state.sessionModeWorkspaceId));
    case 'stage-card':
      return normalizeNonEmpty(target.workspaceId)
        ?? normalizeNonEmpty(target.fallbackWorkspaceId)
        ?? normalizeNonEmpty(state.sessionModeWorkspaceId);
    case 'canvas-node':
      return normalizeNonEmpty(target.workspaceId)
        ?? (target.workspaceId === null ? null : (
          normalizeNonEmpty(state.phytoryWorkspaceId)
          ?? normalizeNonEmpty(state.sessionModeWorkspaceId)
        ));
    case 'canvas-composed':
      return normalizeNonEmpty(target.handoffWorkspaceId)
        ?? normalizeNonEmpty(target.workspaceId)
        ?? normalizeNonEmpty(state.phytoryWorkspaceId)
        ?? normalizeNonEmpty(state.sessionModeWorkspaceId);
  }
}

/**
 * Canonical `sessionId` resolution across all 4 generative surface target kinds.
 */
export function resolveGenerativeSurfaceSessionId(
  target: GenerativeSurfaceHostTarget,
  state: Pick<WorkbenchSnapshotState, 'nodes' | 'sessionModeSessionId'> = useWorkbench.getState(),
): string | null {
  switch (target.kind) {
    case 'session-chat':
      return normalizeNonEmpty(target.sessionId)
        ?? (target.sessionId === null ? null : normalizeNonEmpty(state.sessionModeSessionId));
    case 'stage-card':
      return normalizeNonEmpty(state.sessionModeSessionId);
    case 'canvas-node': {
      const explicit = normalizeNonEmpty(target.sessionId);
      if (explicit) return explicit;
      const liveNode = target.node ?? state.nodes.find((item) => item.id === target.nodeId) ?? null;
      return resolveCanvasNodeSessionId(liveNode, target.requestAnchorNode, state.nodes);
    }
    case 'canvas-composed':
      return normalizeNonEmpty(target.sessionId);
  }
}

/**
 * Build a uniform citation chip payload for `@CiteEntity` intents across Session Mode surfaces.
 */
export function buildEntityCitationPayload(
  sourceId: string,
  entity: { key: string; value: string; label?: string },
): GenerativeEntityCitationPayload {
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
 * `presentationMode`), global `readOnly`, `switchingProject`, and `projectRecovery`.
 */
export function isSessionReadOnlyLocked(
  state: GraphWriteLockState,
  options?: { readOnly?: boolean },
): boolean {
  if (options?.readOnly) return true;
  if (state.readOnly) return true;
  if (state.switchingProject) return true;
  if (state.projectRecovery !== null && state.projectRecovery !== undefined) return true;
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
 * Live `canWriteGraph`-backed mutation lock for Canvas Mode generative targets
 * (`canvas-node` and `canvas-composed`).
 */
export function isCanvasGenerativeTargetBlocked(
  target: CanvasNodeHostTarget | CanvasComposedHostTarget,
  state: WorkbenchSnapshotState = useWorkbench.getState(),
  options?: { requireLiveNode?: boolean },
): boolean {
  if (target.readOnly || target.canMutate === false || target.cardArchived) return true;
  const liveNode = state.nodes.find((item) => item.id === target.nodeId)
    ?? (target.kind === 'canvas-node' ? (target.node ?? null) : null);
  if (options?.requireLiveNode && !liveNode) return true;
  if (liveNode?.data.archived) return true;
  return !canWriteGraph(state, 'graph-edit', {
    requireReady: true,
    requireProject: true,
    targetNodeIds: [target.nodeId],
    targetArchived: Boolean(target.cardArchived || liveNode?.data.archived),
  }).ok;
}

/**
 * Unified per-intent capability predicate across all 4 generative surface target kinds.
 */
export function canDispatchGenerativeSurfaceIntent(
  intent: ExternalSurfaceIntent,
  target: GenerativeSurfaceHostTarget,
  state: WorkbenchSnapshotState = useWorkbench.getState(),
): boolean {
  if (target.kind === 'session-chat') {
    return canDispatchSessionSurfaceIntent(intent, state, {
      readOnly: target.readOnly,
      writeBlocked: target.writeBlocked,
    });
  }
  if (target.kind === 'stage-card') {
    return canDispatchSessionSurfaceIntent(intent, state, {
      readOnly: target.readOnly,
    });
  }
  if (intent.type !== 'prefill_followup' && intent.type !== 'cite_entity') return false;
  return !isCanvasGenerativeTargetBlocked(target, state);
}

/**
 * Format an editable Canvas follow-up prompt derived from a `@CiteEntity` intent (Route B parity).
 */
export function formatCanvasEntityCitationFollowupPrompt(
  entity: { key: string; value: string; label?: string },
  locale: WorkbenchLocale = 'zh',
): string {
  const refText = `${entity.key}=${entity.value}`;
  const cleanLabel = entity.label?.trim();
  if (locale === 'en') {
    return cleanLabel && cleanLabel !== refText
      ? `Continue analyzing "${cleanLabel}" (${refText}): `
      : `Continue analyzing ${refText}: `;
  }
  return cleanLabel && cleanLabel !== refText
    ? `围绕「${cleanLabel}」（${refText}）继续分析：`
    : `围绕 ${refText} 继续分析：`;
}

/**
 * Single shared Session Mode dispatcher for external `<GenerativeSurface>` intents.
 * Preserved as a thin facade over `dispatchGenerativeSurfaceIntent`.
 */
export function dispatchSessionSurfaceIntent(
  intent: ExternalSurfaceIntent,
  options: DispatchSessionSurfaceIntentOptions,
  deps?: GenerativeSurfaceHostDeps,
): SessionSurfaceIntentDispatchResult {
  const wbStore = deps?.workbenchStore ?? useWorkbench;
  const stageStore = deps?.stageStore ?? useSessionStageStore;
  const liveState = wbStore.getState();
  if (!canDispatchSessionSurfaceIntent(intent, liveState, options)) {
    return 'blocked';
  }
  if (options.onSurfaceIntent) {
    options.onSurfaceIntent(intent);
    return 'delegated';
  }
  const targetWsId = options.workspaceId ?? options.fallbackWorkspaceId ?? null;
  const store = stageStore.getState();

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

/**
 * Single workbench-wide dispatcher for external `<GenerativeSurface>` and micro-app
 * intents across `session-chat`, `stage-card`, `canvas-node`, and `canvas-composed`.
 */
export function dispatchGenerativeSurfaceIntent(
  intent: ExternalSurfaceIntent,
  target: GenerativeSurfaceHostTarget,
  deps?: GenerativeSurfaceHostDeps,
): GenerativeSurfaceIntentDispatchResult {
  const wbStore = deps?.workbenchStore ?? useWorkbench;
  const liveState = wbStore.getState();

  if (target.kind === 'session-chat') {
    const resolvedWorkspaceId = resolveGenerativeSurfaceWorkspaceId(target, liveState);
    const resolvedSessionId = resolveGenerativeSurfaceSessionId(target, liveState);
    const status = dispatchSessionSurfaceIntent(
      intent,
      {
        workspaceId: resolvedWorkspaceId,
        citationSourceId: 'chat',
        readOnly: target.readOnly,
        writeBlocked: target.writeBlocked,
        prefillTarget: {
          mode: 'composer-direct',
          sessionId: resolvedSessionId,
          onDraftApplied: target.onDraftApplied,
        },
      },
      deps,
    );
    return { status: status === 'delegated' ? 'applied' : status };
  }

  if (target.kind === 'stage-card') {
    const status = dispatchSessionSurfaceIntent(
      intent,
      {
        workspaceId: target.workspaceId,
        fallbackWorkspaceId: target.fallbackWorkspaceId ?? liveState.sessionModeWorkspaceId,
        citationSourceId: target.cardId,
        readOnly: target.readOnly,
        onCiteEntity: target.onCiteEntity,
        onSurfaceIntent: target.onSurfaceIntent,
        prefillTarget: { mode: 'stage-queue' },
      },
      deps,
    );
    return { status: status === 'queued_prefill' ? 'applied' : status };
  }

  // Canvas Mode surfaces (`canvas-node` and `canvas-composed`)
  if (intent.type !== 'prefill_followup' && intent.type !== 'cite_entity') return { status: 'ignored' };
  if (isCanvasGenerativeTargetBlocked(target, liveState, { requireLiveNode: true })) {
    return { status: 'blocked' };
  }
  const selfNode = liveState.nodes.find((item) => item.id === target.nodeId);
  if (!selfNode || selfNode.data.archived) {
    return { status: 'blocked' };
  }

  const locale = target.locale ?? liveState.locale;

  if (intent.type === 'cite_entity') {
    const citedEntity = normalizeCanvasCitedEntity(
      {
        key: intent.entity.key,
        value: intent.entity.value,
        label: intent.entity.label,
        ...(intent.entity.key === 'view' ? { viewId: intent.entity.value } : {}),
        sourceNodeId: target.nodeId,
      },
      locale,
    );
    if (!citedEntity) return { status: 'ignored' };
    try {
      const { draftId } = citeEntityToCanvasDraft(target.nodeId, citedEntity, {
        selectDraft: false,
      });
      target.onCloseFullscreen?.();
      return { status: 'spawned', draftId };
    } catch (err) {
      wbStore.getState().notify('error', err instanceof Error ? err.message : String(err));
      return { status: 'error' };
    }
  }

  const draftPrompt = intent.prompt;

  try {
    if (selfNode.data.canvasResearchView === undefined) {
      const draftId = openBranchDraft(target.nodeId, { initialGoal: draftPrompt });
      target.onCloseFullscreen?.();
      return { status: 'spawned', draftId };
    }
    const draftId = openThoughtDraft({
      initialText: draftPrompt,
      position: {
        x: Math.round(selfNode.position.x + 480),
        y: Math.round(selfNode.position.y),
      },
    });
    wbStore.getState().addProvenanceEdge(target.nodeId, draftId);
    target.onCloseFullscreen?.();
    return { status: 'spawned', draftId };
  } catch (err) {
    wbStore.getState().notify('error', err instanceof Error ? err.message : String(err));
    return { status: 'error' };
  }
}

function buildExplorationCardFromSessionFence(
  payload: PhytoryUiFenceActionPayload,
  target: SessionChatHostTarget,
  effectiveSessionId: string | null,
  locale: WorkbenchLocale,
) {
  const isEn = locale === 'en';
  const turnIndex = target.turnIndex ?? 0;
  const titleSeed = payload.title?.trim()
    || target.turnQuestion?.trim().split('\n')[0]?.slice(0, 48)
    || (isEn ? `Exploration View #${turnIndex + 1}` : `探索视图 #${turnIndex + 1}`);
  const cleanViewId = payload.viewId?.trim() || undefined;
  const reportId = cleanViewId
    || `gen-${(effectiveSessionId ?? 'local').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}-t${turnIndex}-b${payload.blockIndex}`;
  return {
    reportId,
    viewId: cleanViewId,
    title: titleSeed,
    span: payload.span,
    card: buildComposedReportArtifactCard(
      {
        id: reportId,
        ...(cleanViewId ? { viewId: cleanViewId } : {}),
        title: titleSeed,
        ...(payload.span ? { span: payload.span } : {}),
        badge: resolveDefaultGenerativeExplorationBadge(locale),
        blocks: [
          {
            id: 'gen-1',
            kind: 'generative_layout',
            title: titleSeed,
            payload: { code: payload.code },
          },
        ],
      },
      { sessionId: effectiveSessionId },
    ),
  };
}

function upsertOrEmitStageView(params: {
  stageStore: SessionStageStoreApi;
  workspaceId: string | null;
  sessionId: string | null;
  built: {
    reportId: string;
    viewId?: string;
    title: string;
    span?: 'full' | 'wide' | 'half' | 'compact';
  };
  code: string;
  isEn: boolean;
  fallbackEmitError: string;
}): { applied: true; reportId: string; usedViewId: boolean } | { applied: false; error: string } {
  const { stageStore, workspaceId, sessionId, built, code, isEn, fallbackEmitError } = params;
  const badge = resolveDefaultGenerativeExplorationBadge(isEn ? 'en' : 'zh');

  if (built.viewId) {
    const upserted = stageStore.getState().upsertGenerativeStageView(workspaceId, {
      viewId: built.viewId,
      title: built.title,
      ...(built.span ? { span: built.span } : {}),
      code,
      badge,
      sessionId,
      focus: true,
    });
    if (upserted.applied) {
      stageStore.getState().focusReport(workspaceId, built.viewId);
      return { applied: true, reportId: built.viewId, usedViewId: true };
    }
    return {
      applied: false,
      error: upserted.error || (isEn ? 'Could not update exploration view.' : '无法更新该探索视图。'),
    };
  }

  const res = stageStore.getState().applyStageAction(workspaceId, {
    action: 'emit_composed_report',
    id: built.reportId,
    title: built.title,
    ...(built.span ? { span: built.span } : {}),
    badge,
    blocks: [
      {
        id: 'gen-1',
        kind: 'generative_layout',
        title: built.title,
        payload: { code },
      },
    ],
  });
  if (res.applied && res.reportId) {
    stageStore.getState().focusReport(workspaceId, res.reportId);
    return { applied: true, reportId: res.reportId, usedViewId: false };
  }
  return { applied: false, error: res.fallbackNotice || fallbackEmitError };
}

function detachBuiltCardToCanvas(params: {
  target: CanvasNodeHostTarget;
  deps?: GenerativeSurfaceHostDeps;
  buildCard: (ctx: {
    workspaceId: string | null;
    sessionId: string | null;
    locale: WorkbenchLocale;
  }) => ReportStageCard | null;
  invalidCardError: { zh: string; en: string };
}) {
  const { target, deps, buildCard, invalidCardError } = params;
  const wbStore = deps?.workbenchStore ?? useWorkbench;
  const coordinator = deps?.coordinator ?? workbenchPanelCoordinator;
  const wb = wbStore.getState();
  const locale = target.locale ?? wb.locale;
  const isEn = locale === 'en';
  if (isCanvasGenerativeTargetBlocked(target, wb)) {
    const err = isEn ? 'Canvas is read-only.' : '当前画布处于只读状态。';
    wb.notify('error', err);
    return { ok: false, error: err };
  }
  const workspaceId = resolveGenerativeSurfaceWorkspaceId(target, wb);
  const effectiveSessionId = resolveGenerativeSurfaceSessionId(target, wb);
  const card = buildCard({ workspaceId, sessionId: effectiveSessionId, locale });
  if (!card) {
    const err = isEn ? invalidCardError.en : invalidCardError.zh;
    wb.notify('error', err);
    return { ok: false, error: err };
  }
  const res = coordinator.handoffReportCardToCanvas(card, {
    sessionId: effectiveSessionId,
    workspaceId,
    locale,
  });
  if (res.ok && res.nodeId) {
    const latest = wbStore.getState();
    const hasEdge = latest.edges.some((e) => e.source === target.nodeId && e.target === res.nodeId);
    if (!hasEdge && latest.nodes.some((n) => n.id === target.nodeId)) {
      latest.addProvenanceEdge(target.nodeId, res.nodeId);
    }
    target.onCloseFullscreen?.();
  }
  return res;
}

/**
 * Pin or focus a `phytory-ui` exploration fence onto Workspace Report Stage.
 */
export function pinGenerativeUiFenceToStage(
  payload: PhytoryUiFenceActionPayload,
  target: SessionChatHostTarget,
  deps?: GenerativeSurfaceHostDeps,
): { applied: boolean; reportId?: string; error?: string } {
  const wbStore = deps?.workbenchStore ?? useWorkbench;
  const stageStore = deps?.stageStore ?? useSessionStageStore;
  const wb = wbStore.getState();
  const locale = target.locale ?? wb.locale;
  const isEn = locale === 'en';
  const workspaceId = resolveGenerativeSurfaceWorkspaceId(target, wb);
  const effectiveSessionId = resolveGenerativeSurfaceSessionId(target, wb);
  const built = buildExplorationCardFromSessionFence(payload, target, effectiveSessionId, locale);

  const outcome = upsertOrEmitStageView({
    stageStore,
    workspaceId,
    sessionId: effectiveSessionId,
    built,
    code: payload.code,
    isEn,
    fallbackEmitError: isEn ? 'Could not pin exploration block.' : '无法固定该生成式探索块。',
  });
  if (outcome.applied) {
    wb.notify(
      'success',
      outcome.usedViewId
        ? (isEn ? 'Focused exploration view on Exploration Stage.' : '已在探索舞台聚焦该探索视图。')
        : (isEn ? 'Pinned exploration block to Exploration Stage.' : '已将生成式探索块固定到探索舞台。'),
    );
    return { applied: true, reportId: outcome.reportId };
  }
  wb.notify('error', outcome.error);
  return { applied: false, error: outcome.error };
}

/**
 * Send a `phytory-ui` exploration fence to the active 2D Canvas as a Composed View Node.
 */
export function sendGenerativeUiFenceToCanvas(
  payload: PhytoryUiFenceActionPayload,
  target: SessionChatHostTarget,
  deps?: GenerativeSurfaceHostDeps,
) {
  const wbStore = deps?.workbenchStore ?? useWorkbench;
  const stageStore = deps?.stageStore ?? useSessionStageStore;
  const coordinator = deps?.coordinator ?? workbenchPanelCoordinator;
  const wb = wbStore.getState();
  const locale = target.locale ?? wb.locale;
  const isEn = locale === 'en';
  const workspaceId = resolveGenerativeSurfaceWorkspaceId(target, wb);
  const effectiveSessionId = resolveGenerativeSurfaceSessionId(target, wb);
  const stageSlice = stageStore.getState().getWorkspaceSlice(workspaceId);
  const existingStageCard = payload.viewId
    ? stageSlice.cards.find((c) => c.viewId === payload.viewId || c.id === payload.viewId)
    : undefined;
  const built = buildExplorationCardFromSessionFence(payload, target, effectiveSessionId, locale);
  const cardToSend = existingStageCard ?? built.card;
  if (!cardToSend) {
    const err = isEn ? 'Invalid exploration block.' : '探索块未通过校验，无法发送到画布。';
    wb.notify('error', err);
    return { ok: false, error: err };
  }
  return coordinator.handoffReportCardToCanvas(cardToSend, {
    sessionId: effectiveSessionId,
    workspaceId,
    locale,
  });
}

/**
 * Pin and focus a `phytory-artifact` micro-app fence onto Workspace Report Stage.
 */
export function pinGenerativeArtifactFenceToStage(
  payload: PhytoryArtifactFenceActionPayload,
  target: SessionChatHostTarget,
  deps?: GenerativeSurfaceHostDeps,
): { applied: boolean; reportId?: string; error?: string } {
  const wbStore = deps?.workbenchStore ?? useWorkbench;
  const stageStore = deps?.stageStore ?? useSessionStageStore;
  const wb = wbStore.getState();
  const locale = target.locale ?? wb.locale;
  const isEn = locale === 'en';
  const workspaceId = resolveGenerativeSurfaceWorkspaceId(target, wb);
  const effectiveSessionId = resolveGenerativeSurfaceSessionId(target, wb);
  const res = emitGenerativeArtifactToStage({
    workspaceId,
    sessionId: effectiveSessionId,
    descriptor: payload.descriptor,
    stageStore,
    pin: true,
    focus: true,
  });
  if (res.applied && res.reportId) {
    stageStore.getState().focusReport(workspaceId, res.reportId);
    wb.notify(
      'success',
      isEn ? 'Pinned micro-app artifact to Exploration Stage.' : '已将生成式微应用固定到探索舞台。',
    );
    return { applied: true, reportId: res.reportId };
  }
  const err = res.fallbackNotice || (isEn ? 'Could not pin micro-app artifact.' : '无法固定该生成式微应用。');
  wb.notify('error', err);
  return { applied: false, error: err };
}

/**
 * Send a `phytory-artifact` micro-app fence to the active 2D Canvas as a Composed View Node.
 */
export function sendGenerativeArtifactFenceToCanvas(
  payload: PhytoryArtifactFenceActionPayload,
  target: SessionChatHostTarget,
  deps?: GenerativeSurfaceHostDeps,
) {
  const wbStore = deps?.workbenchStore ?? useWorkbench;
  const coordinator = deps?.coordinator ?? workbenchPanelCoordinator;
  const wb = wbStore.getState();
  const locale = target.locale ?? wb.locale;
  const isEn = locale === 'en';
  const workspaceId = resolveGenerativeSurfaceWorkspaceId(target, wb);
  const effectiveSessionId = resolveGenerativeSurfaceSessionId(target, wb);
  const card = buildReportStageCardFromArtifact({
    workspaceId,
    sessionId: effectiveSessionId,
    artifactId: payload.descriptor.artifactId,
    viewId: payload.descriptor.viewId,
    title: payload.descriptor.title,
    subtitle: payload.descriptor.subtitle,
    description: payload.descriptor.description,
    entry: payload.descriptor.entry,
  });
  if (!card) {
    const err = isEn ? 'Invalid micro-app descriptor.' : '微应用引用未通过校验，无法发送到画布。';
    wb.notify('error', err);
    return { ok: false, error: err };
  }
  return coordinator.handoffReportCardToCanvas(card, {
    sessionId: effectiveSessionId,
    workspaceId,
    locale,
  });
}

function buildExplorationCardFromCanvasFence(
  payload: PhytoryUiFenceActionPayload,
  target: CanvasNodeHostTarget,
  effectiveSessionId: string | null,
  locale: WorkbenchLocale,
) {
  const isEn = locale === 'en';
  const nodeData = target.node?.data;
  const titleSeed = payload.title?.trim()
    || nodeData?.displayTitle?.trim()
    || nodeData?.summary?.trim()
    || nodeData?.question?.trim().split('\n')[0]?.slice(0, 48)
    || (isEn ? 'Exploration View' : '探索视图');
  const cleanViewId = payload.viewId?.trim() || undefined;
  const safeNodeScope = target.nodeId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'node';
  const reportId = cleanViewId || `gen-${safeNodeScope}-b${payload.blockIndex}`;
  return {
    reportId,
    viewId: cleanViewId,
    title: titleSeed,
    span: payload.span,
    card: buildComposedReportArtifactCard(
      {
        id: reportId,
        ...(cleanViewId ? { viewId: cleanViewId } : {}),
        title: titleSeed,
        ...(payload.span ? { span: payload.span } : {}),
        badge: resolveDefaultGenerativeExplorationBadge(locale),
        blocks: [
          {
            id: 'gen-1',
            kind: 'generative_layout',
            title: titleSeed,
            payload: { code: payload.code },
          },
        ],
      },
      { sessionId: effectiveSessionId },
    ),
  };
}

/**
 * Cite a Canvas Drawer `phytory-ui` block into an editable Canvas follow-up draft (ADR-0037 #275 × #277).
 */
export function citeCanvasUiFence(
  payload: PhytoryUiFenceActionPayload,
  target: CanvasNodeHostTarget,
  deps?: GenerativeSurfaceHostDeps,
): GenerativeSurfaceIntentDispatchResult {
  const wbStore = deps?.workbenchStore ?? useWorkbench;
  const locale = target.locale ?? wbStore.getState().locale;
  const cleanViewId = normalizeNonEmpty(payload.viewId);
  const cleanTitle = normalizeNonEmpty(payload.title);
  const fallbackLabel = locale === 'en' ? 'Exploration View' : '生成式探索块';
  return dispatchGenerativeSurfaceIntent(
    {
      type: 'cite_entity',
      entity: {
        key: cleanViewId ? 'view' : 'block',
        value: cleanViewId ?? `#${payload.blockIndex + 1}`,
        label: cleanTitle ?? fallbackLabel,
      },
    },
    target,
    deps,
  );
}

/**
 * Cite a Canvas Drawer `phytory-artifact` micro-app into an editable Canvas follow-up draft (ADR-0037 #275 × #277).
 */
export function citeCanvasArtifactFence(
  payload: PhytoryArtifactFenceActionPayload,
  target: CanvasNodeHostTarget,
  deps?: GenerativeSurfaceHostDeps,
): GenerativeSurfaceIntentDispatchResult {
  const wbStore = deps?.workbenchStore ?? useWorkbench;
  const locale = target.locale ?? wbStore.getState().locale;
  const cleanViewId = normalizeNonEmpty(payload.descriptor.viewId);
  const cleanArtifactId = normalizeNonEmpty(payload.descriptor.artifactId) ?? `artifact-${payload.blockIndex + 1}`;
  const cleanTitle = normalizeNonEmpty(payload.descriptor.title);
  const fallbackLabel = locale === 'en' ? 'Micro-App' : '生成式微应用';
  return dispatchGenerativeSurfaceIntent(
    {
      type: 'cite_entity',
      entity: {
        key: cleanViewId ? 'view' : 'artifact',
        value: cleanViewId ?? cleanArtifactId,
        label: cleanTitle ?? fallbackLabel,
      },
    },
    target,
    deps,
  );
}

/**
 * Send a Canvas Drawer `phytory-ui` exploration block into the Session Mode Exploration Stage (ADR-0037 T2 / #275).
 */
export function sendCanvasUiFenceToExplorationStage(
  payload: PhytoryUiFenceActionPayload,
  target: CanvasNodeHostTarget,
  deps?: GenerativeSurfaceHostDeps,
): { applied: boolean; reportId?: string; error?: string } {
  const wbStore = deps?.workbenchStore ?? useWorkbench;
  const stageStore = deps?.stageStore ?? useSessionStageStore;
  const wb = wbStore.getState();
  const locale = target.locale ?? wb.locale;
  const isEn = locale === 'en';
  if (isCanvasGenerativeTargetBlocked(target, wb)) {
    return { applied: false, error: isEn ? 'Canvas is read-only.' : '当前画布处于只读状态。' };
  }
  const workspaceId = resolveGenerativeSurfaceWorkspaceId(target, wb);
  const effectiveSessionId = resolveGenerativeSurfaceSessionId(target, wb);
  const built = buildExplorationCardFromCanvasFence(payload, target, effectiveSessionId, locale);

  const outcome = upsertOrEmitStageView({
    stageStore,
    workspaceId,
    sessionId: effectiveSessionId,
    built,
    code: payload.code,
    isEn,
    fallbackEmitError: isEn ? 'Could not send exploration block.' : '无法将该探索块发送到探索舞台。',
  });
  if (!outcome.applied) {
    wb.notify('error', outcome.error);
    return { applied: false, error: outcome.error };
  }

  wb.enterSessionMode({
    workspaceId,
    ...(effectiveSessionId ? { sessionId: effectiveSessionId } : {}),
    ...(workspaceId === null ? { explicitUnbound: true } : {}),
  });
  target.onCloseFullscreen?.();
  wbStore.getState().notify(
    'success',
    isEn ? 'Sent exploration block to Exploration Stage.' : '已将生成式探索块发送到探索舞台。',
  );
  return { applied: true, reportId: outcome.reportId };
}

/**
 * Detach a Canvas Drawer `phytory-ui` exploration block into an independent Canvas Composed View Node
 * while preserving a provenance edge from the source Thought Node (ADR-0037 T2 / #275).
 */
export function detachCanvasUiFenceToComposedNode(
  payload: PhytoryUiFenceActionPayload,
  target: CanvasNodeHostTarget,
  deps?: GenerativeSurfaceHostDeps,
) {
  return detachBuiltCardToCanvas({
    target,
    deps,
    buildCard: ({ sessionId, locale }) =>
      buildExplorationCardFromCanvasFence(payload, target, sessionId, locale).card,
    invalidCardError: {
      en: 'Invalid exploration block.',
      zh: '探索块未通过校验，无法拆为组合视图。',
    },
  });
}

/**
 * Send a Canvas Drawer `phytory-artifact` micro-app block into the Session Mode Exploration Stage.
 */
export function sendCanvasArtifactFenceToExplorationStage(
  payload: PhytoryArtifactFenceActionPayload,
  target: CanvasNodeHostTarget,
  deps?: GenerativeSurfaceHostDeps,
): { applied: boolean; reportId?: string; error?: string } {
  const wbStore = deps?.workbenchStore ?? useWorkbench;
  const stageStore = deps?.stageStore ?? useSessionStageStore;
  const wb = wbStore.getState();
  const locale = target.locale ?? wb.locale;
  const isEn = locale === 'en';
  if (isCanvasGenerativeTargetBlocked(target, wb)) {
    return { applied: false, error: isEn ? 'Canvas is read-only.' : '当前画布处于只读状态。' };
  }
  const workspaceId = resolveGenerativeSurfaceWorkspaceId(target, wb);
  const effectiveSessionId = resolveGenerativeSurfaceSessionId(target, wb);
  const res = emitGenerativeArtifactToStage({
    workspaceId,
    sessionId: effectiveSessionId,
    descriptor: payload.descriptor,
    stageStore,
    pin: true,
    focus: true,
  });
  if (res.applied && res.reportId) {
    stageStore.getState().focusReport(workspaceId, res.reportId);
    wb.enterSessionMode({
      workspaceId,
      ...(effectiveSessionId ? { sessionId: effectiveSessionId } : {}),
      ...(workspaceId === null ? { explicitUnbound: true } : {}),
    });
    target.onCloseFullscreen?.();
    wbStore.getState().notify(
      'success',
      isEn ? 'Sent micro-app to Exploration Stage.' : '已将生成式微应用发送到探索舞台。',
    );
    return { applied: true, reportId: res.reportId };
  }
  const err = res.fallbackNotice || (isEn ? 'Could not send micro-app.' : '无法将该生成式微应用发送到探索舞台。');
  wb.notify('error', err);
  return { applied: false, error: err };
}

/**
 * Detach a Canvas Drawer `phytory-artifact` micro-app into an independent Canvas Composed View Node.
 */
export function detachCanvasArtifactFenceToComposedNode(
  payload: PhytoryArtifactFenceActionPayload,
  target: CanvasNodeHostTarget,
  deps?: GenerativeSurfaceHostDeps,
) {
  return detachBuiltCardToCanvas({
    target,
    deps,
    buildCard: ({ workspaceId, sessionId }) =>
      buildReportStageCardFromArtifact({
        workspaceId,
        sessionId,
        artifactId: payload.descriptor.artifactId,
        viewId: payload.descriptor.viewId,
        title: payload.descriptor.title,
        subtitle: payload.descriptor.subtitle,
        description: payload.descriptor.description,
        entry: payload.descriptor.entry,
      }),
    invalidCardError: {
      en: 'Invalid micro-app descriptor.',
      zh: '微应用引用未通过校验，无法拆为组合视图。',
    },
  });
}

/**
 * Resolve one cohesive Generative Surface Host binding for any of the 4 workbench surface targets.
 * Consumed by `SafeMarkdownView`, `ReportStageCard`, `CanvasComposedViewCard`, `CanvasRightDrawer`,
 * `ThoughtNodeCard`, and `SessionChatPane`.
 */
export function resolveGenerativeSurfaceHostBinding(
  target: GenerativeSurfaceHostTarget,
  deps?: GenerativeSurfaceHostDeps,
): ResolvedGenerativeSurfaceHostBinding {
  const wbStore = deps?.workbenchStore ?? useWorkbench;
  const state = wbStore.getState();
  const workspaceId = resolveGenerativeSurfaceWorkspaceId(target, state);
  const sessionId = resolveGenerativeSurfaceSessionId(target, state);
  const locale = target.locale ?? state.locale;

  const containerSurface: GenerativeContainerSurface =
    target.kind === 'session-chat'
      ? 'chat'
      : target.kind === 'stage-card'
        ? 'stage'
        : target.containerSurface;

  const readOnly =
    target.kind === 'session-chat'
      ? isSessionPrefillBlocked(state, { readOnly: target.readOnly, writeBlocked: target.writeBlocked })
      : target.kind === 'stage-card'
        ? isSessionPrefillBlocked(state, { readOnly: target.readOnly })
        : isCanvasGenerativeTargetBlocked(target, state);

  const canDispatchIntent = (intent: ExternalSurfaceIntent) =>
    canDispatchGenerativeSurfaceIntent(intent, target, wbStore.getState());

  const onIntent = (intent: ExternalSurfaceIntent) => {
    dispatchGenerativeSurfaceIntent(intent, target, deps);
  };

  const dispatchArtifactPrefill = (draftPrompt: string): boolean => {
    const intent: ExternalSurfaceIntent = { type: 'prefill_followup', prompt: draftPrompt };
    const result = dispatchGenerativeSurfaceIntent(intent, target, deps);
    return result.status === 'spawned' || result.status === 'applied' || result.status === 'queued_prefill';
  };

  const isCanvasTarget = target.kind === 'canvas-node' || target.kind === 'canvas-composed';

  return {
    target,
    workspaceId,
    sessionId,
    locale,
    containerSurface,
    readOnly,
    canDispatchIntent,
    onIntent,
    onArtifactPrefillFollowup: dispatchArtifactPrefill,
    // Canvas targets intercept phytory:stage-cite locally into a Canvas follow-up draft;
    // Session Mode surfaces leave onArtifactCite undefined so stageStore attaches citation chips.
    onArtifactCite: isCanvasTarget
      ? (_event, { formattedFollowupPrompt }) => dispatchArtifactPrefill(formattedFollowupPrompt)
      : undefined,
    onPinUiFence:
      target.kind === 'session-chat' && !readOnly
        ? (payload) => {
            pinGenerativeUiFenceToStage(payload, target, deps);
          }
        : undefined,
    onSendUiFenceToCanvas:
      target.kind === 'session-chat' && !readOnly
        ? (payload) => {
            sendGenerativeUiFenceToCanvas(payload, target, deps);
          }
        : undefined,
    onPinArtifactFence:
      target.kind === 'session-chat' && !readOnly
        ? (payload) => {
            pinGenerativeArtifactFenceToStage(payload, target, deps);
          }
        : undefined,
    onSendArtifactFenceToCanvas:
      target.kind === 'session-chat' && !readOnly
        ? (payload) => {
            sendGenerativeArtifactFenceToCanvas(payload, target, deps);
          }
        : undefined,
    onOpenFullscreenFence:
      target.kind === 'canvas-node' && target.onOpenFullscreen
        ? (triggerEl) => {
            target.onOpenFullscreen?.(triggerEl);
          }
        : undefined,
    onCiteUiFence:
      target.kind === 'canvas-node' && !readOnly
        ? (payload) => {
            citeCanvasUiFence(payload, target, deps);
          }
        : undefined,
    onCiteArtifactFence:
      target.kind === 'canvas-node' && !readOnly
        ? (payload) => {
            citeCanvasArtifactFence(payload, target, deps);
          }
        : undefined,
    onSendUiFenceToExplorationStage:
      target.kind === 'canvas-node' && !readOnly
        ? (payload) => {
            sendCanvasUiFenceToExplorationStage(payload, target, deps);
          }
        : undefined,
    onDetachUiFenceToComposedNode:
      target.kind === 'canvas-node' && !readOnly
        ? (payload) => {
            detachCanvasUiFenceToComposedNode(payload, target, deps);
          }
        : undefined,
    onSendArtifactFenceToExplorationStage:
      target.kind === 'canvas-node' && !readOnly
        ? (payload) => {
            sendCanvasArtifactFenceToExplorationStage(payload, target, deps);
          }
        : undefined,
    onDetachArtifactFenceToComposedNode:
      target.kind === 'canvas-node' && !readOnly
        ? (payload) => {
            detachCanvasArtifactFenceToComposedNode(payload, target, deps);
          }
        : undefined,
  };
}
