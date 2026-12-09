import { useCallback, useEffect, useRef } from 'react';
import type {
  IsolatedPanelReadOnlyReturnEvent,
  ReportStageCard,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  exportIsolatedPanelPngDataUrl,
  type IsolatedPanelImageExportResult,
} from '../lib/isolated-panel-export.ts';
import type { AgentApproval } from '../lib/host-turn-runtime.ts';
import {
  sendReportCardToCanvas,
  sendSessionTurnToCanvas,
} from '../lib/session-canvas-handoff.ts';
import {
  stageWorkspaceKey,
  useSessionStageStore,
} from '../lib/session-stage-store.ts';
import type { SessionTurn } from '../lib/session-turns.ts';
import { useWorkbench } from '../store.ts';
import { SessionChatPane } from './SessionChatPane.tsx';
import { WorkspaceReportStage } from './WorkspaceReportStage.tsx';

export interface StagePresentationKeyEventLike {
  key: string;
  defaultPrevented: boolean;
  isComposing?: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  target: EventTarget | { closest?: (selector: string) => unknown } | null;
  composedPath?: () => unknown[];
  preventDefault: () => void;
}

export interface StagePresentationKeyOptions {
  root?: { querySelector?: (selector: string) => unknown } | null;
}

/**
 * Returns true if any native modal `<dialog open>` is currently open in the event path,
 * the active workbench Shadow Root, or the document — so Escape closes the modal dialog
 * without prematurely exiting Presentation Mode.
 */
export function hasOpenModalDialog(
  event: Pick<StagePresentationKeyEventLike, 'target' | 'composedPath'>,
  root?: { querySelector?: (selector: string) => unknown } | null,
): boolean {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  for (const node of path) {
    if (
      node
      && typeof node === 'object'
      && 'open' in node
      && (node as { tagName?: string }).tagName?.toUpperCase() === 'DIALOG'
      && (node as { open?: boolean }).open === true
    ) {
      return true;
    }
    if (
      node
      && typeof node === 'object'
      && typeof (node as { querySelector?: unknown }).querySelector === 'function'
      && (node as { host?: unknown }).host !== undefined
      && Boolean((node as { querySelector: (selector: string) => unknown }).querySelector('dialog[open]'))
    ) {
      return true;
    }
  }

  const target = event.target as {
    closest?: (selector: string) => unknown;
    getRootNode?: () => { querySelector?: (selector: string) => unknown } | null;
  } | null;
  if (typeof target?.closest === 'function' && target.closest('dialog[open]')) {
    return true;
  }
  const targetRoot = typeof target?.getRootNode === 'function' ? target.getRootNode() : null;
  if (typeof targetRoot?.querySelector === 'function' && targetRoot.querySelector('dialog[open]')) {
    return true;
  }
  if (typeof root?.querySelector === 'function' && root.querySelector('dialog[open]')) {
    return true;
  }
  if (typeof document !== 'undefined' && typeof document.querySelector === 'function' && document.querySelector('dialog[open]')) {
    return true;
  }
  return false;
}

/**
 * Pure Escape-key handler for Workspace Report Stage Presentation Mode (ADR-0022).
 * Ignores IME composition, modified shortcuts, open modal `<dialog open>` overlays,
 * and already-handled events; if focus sits inside an open `<details>` filter popover,
 * closes that disclosure first before exiting.
 */
export function handleStagePresentationKeyDown(
  event: StagePresentationKeyEventLike,
  onExit: () => void,
  options?: StagePresentationKeyOptions,
): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (hasOpenModalDialog(event, options?.root)) return false;

  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  for (const node of path) {
    if (
      node
      && typeof node === 'object'
      && 'open' in node
      && (node as { tagName?: string }).tagName?.toUpperCase() === 'DETAILS'
      && (node as { open?: boolean }).open === true
    ) {
      (node as { open: boolean }).open = false;
      event.preventDefault();
      return false;
    }
  }

  const target = event.target as { closest?: (selector: string) => { open?: boolean } | null } | null;
  const openDetails = typeof target?.closest === 'function' ? target.closest('details[open]') : null;
  if (openDetails && openDetails.open === true) {
    openDetails.open = false;
    event.preventDefault();
    return false;
  }

  event.preventDefault();
  onExit();
  return true;
}

export interface SessionModeRouteProps {
  /** Optional override for report-to-canvas handoff (defaults to `sendReportCardToCanvas`). */
  onSendReportToCanvas?: (card: ReportStageCard) => void;
  /** Optional override for turn-to-canvas handoff (defaults to `sendSessionTurnToCanvas`). */
  onSendTurnToCanvas?: (turn: SessionTurn, sessionId: string | null) => void;
  /** Optional initial session log JSONL for deterministic SSR/UI testing. */
  initialSessionLog?: string;
  /** Optional initial inline Runtime Host Approval cards for SSR/UI testing. */
  initialApprovals?: readonly AgentApproval[];
  /** Optional initial composer draft text for deterministic SSR/UI testing. */
  initialDraft?: string;
  /** Optional initial expanded state for the Stage Context preview popover (SSR/UI testing). */
  initialStageContextPreviewOpen?: boolean;
}

export function SessionModeRoute({
  onSendReportToCanvas,
  onSendTurnToCanvas,
  initialSessionLog,
  initialApprovals,
  initialDraft,
  initialStageContextPreviewOpen,
}: SessionModeRouteProps = {}) {
  const routeRef = useRef<HTMLDivElement>(null);
  const sessionModeWorkspaceId = useWorkbench((state) => state.sessionModeWorkspaceId);
  const sessionModeSessionId = useWorkbench((state) => state.sessionModeSessionId);
  const enterCanvasMode = useWorkbench((state) => state.enterCanvasMode);
  const focusNode = useWorkbench((state) => state.focusNode);
  const select = useWorkbench((state) => state.select);
  const setSessionModeSession = useWorkbench((state) => state.setSessionModeSession);
  const openWorkspaceInitPrompt = useWorkbench((state) => state.openWorkspaceInitPrompt);
  const notify = useWorkbench((state) => state.notify);
  const locale = useWorkbench((state) => state.locale);
  const readOnly = useWorkbench((state) => state.readOnly);
  const presentation = useWorkbench((state) => state.presentation);
  const switchingProject = useWorkbench((state) => state.switchingProject);
  const canvasNodes = useWorkbench((state) => state.nodes);
  const lastCanvasHandoff = useSessionStageStore((state) => state.lastCanvasHandoff);
  const recordCanvasHandoff = useSessionStageStore((state) => state.recordCanvasHandoff);
  const clearCanvasHandoff = useSessionStageStore((state) => state.clearCanvasHandoff);
  const setPresentationMode = useSessionStageStore((state) => state.setPresentationMode);
  const stageWsKey = stageWorkspaceKey(sessionModeWorkspaceId);
  const stagePresentationMode = useSessionStageStore(
    (state) => state.byWorkspace[stageWsKey]?.presentationMode === true,
  );

  // Auto-exit Presentation Mode cleanly when leaving Session Mode or switching workspace.
  useEffect(() => {
    const activeWorkspaceId = sessionModeWorkspaceId;
    return () => {
      const store = useSessionStageStore.getState();
      if (store.getWorkspaceSlice(activeWorkspaceId).presentationMode) {
        store.setPresentationMode(activeWorkspaceId, false);
      }
    };
  }, [sessionModeWorkspaceId]);

  // Parent-window Escape listener exits Presentation Mode (iframe Escape is bridged via phytory:stage-presentation).
  useEffect(() => {
    if (!stagePresentationMode || typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const rootNode = routeRef.current && typeof routeRef.current.getRootNode === 'function'
        ? routeRef.current.getRootNode()
        : null;
      handleStagePresentationKeyDown(
        event,
        () => {
          setPresentationMode(sessionModeWorkspaceId, false);
        },
        { root: rootNode as { querySelector?: (selector: string) => unknown } | null },
      );
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stagePresentationMode, sessionModeWorkspaceId, setPresentationMode]);

  const isEn = locale === 'en';
  const canSendToCanvas = !readOnly && !presentation && !switchingProject;

  const openCanvasNode = useCallback((nodeId: string) => {
    enterCanvasMode();
    focusNode(nodeId);
  }, [enterCanvasMode, focusNode]);

  const returnToSnapshotNode = useCallback((nodeId: string) => {
    const wb = useWorkbench.getState();
    enterCanvasMode();
    if (wb.selectedId !== nodeId && wb.nodes.some((n) => n.id === nodeId && !n.data.archived)) {
      select(nodeId);
      focusNode(nodeId);
    }
  }, [enterCanvasMode, select, focusNode]);

  const handleSendReportToCanvas = useCallback((card: ReportStageCard) => {
    if (onSendReportToCanvas) {
      onSendReportToCanvas(card);
      return;
    }
    const slice = useSessionStageStore.getState().getWorkspaceSlice(sessionModeWorkspaceId);
    const activeFilters = slice.filtersByReportId[card.id] ?? card.activeFilters;
    const result = sendReportCardToCanvas(card, {
      sessionId: sessionModeSessionId,
      workspaceId: sessionModeWorkspaceId,
      activeFilters,
    });
    if (!result.ok || !result.nodeId) {
      notify(
        'error',
        result.message ?? (isEn
          ? `Could not send report "${card.title}" to canvas.`
          : `无法将报表「${card.title}」发送到画布。`),
      );
      return;
    }

    const nodeId = result.nodeId;
    recordCanvasHandoff({
      kind: 'report',
      workspaceId: sessionModeWorkspaceId,
      id: card.id,
      title: card.title,
      nodeId,
      deduplicated: result.deduplicated === true,
    });

    if (result.deduplicated) {
      openCanvasNode(nodeId);
      return;
    }

    notify(
      'success',
      isEn
        ? `Sent report "${card.title}" to canvas.`
        : `已将报表「${card.title}」发送到画布。`,
      {
        undoable: true,
        actionLabel: isEn ? 'View on Canvas' : '去画布查看',
        onUndo: () => openCanvasNode(nodeId),
      },
    );
  }, [
    onSendReportToCanvas,
    sessionModeWorkspaceId,
    sessionModeSessionId,
    recordCanvasHandoff,
    openCanvasNode,
    notify,
    isEn,
  ]);

  const handleSendTurnToCanvas = useCallback((turn: SessionTurn, sid: string | null) => {
    if (onSendTurnToCanvas) {
      onSendTurnToCanvas(turn, sid);
      return;
    }
    const label = turn.question.trim().split('\n')[0]?.slice(0, 40) || `Turn ${turn.index + 1}`;
    const result = sendSessionTurnToCanvas(turn, sid, {
      workspaceId: sessionModeWorkspaceId,
    });
    if (!result.ok || !result.nodeId) {
      notify(
        'error',
        result.message ?? (isEn
          ? `Could not send turn "${label}" to canvas.`
          : `无法将本轮结论「${label}」发送到画布。`),
      );
      return;
    }

    const nodeId = result.nodeId;
    recordCanvasHandoff({
      kind: 'turn',
      workspaceId: sessionModeWorkspaceId,
      id: `${sid ?? 'session'}:turn-${turn.index}`,
      title: label,
      nodeId,
      deduplicated: result.deduplicated === true,
    });

    if (result.deduplicated) {
      openCanvasNode(nodeId);
      return;
    }

    notify(
      'success',
      isEn
        ? `Sent turn "${label}" to canvas.`
        : `已将本轮结论「${label}」发送到画布。`,
      {
        undoable: true,
        actionLabel: isEn ? 'View on Canvas' : '去画布查看',
        onUndo: () => openCanvasNode(nodeId),
      },
    );
  }, [
    onSendTurnToCanvas,
    sessionModeWorkspaceId,
    recordCanvasHandoff,
    openCanvasNode,
    notify,
    isEn,
  ]);

  const handleExportIsolatedPanelImage = useCallback((
    event: Extract<IsolatedPanelReadOnlyReturnEvent, { type: 'phytory:stage-export-image' }>,
  ): IsolatedPanelImageExportResult => {
    const result = exportIsolatedPanelPngDataUrl(event.filename, event.dataUrl);
    if (result.ok) {
      notify(
        'success',
        isEn ? `Exported ${result.filename}` : `已导出 ${result.filename}`,
      );
    } else {
      notify(
        'error',
        result.error ?? (isEn ? `Could not export ${event.filename}.` : `无法导出 ${event.filename}。`),
      );
    }
    return result;
  }, [notify, isEn]);

  const handleBindWorkspace = useCallback(() => {
    openWorkspaceInitPrompt({
      mode: 'onboarding',
      command: 'workspace-onboarding',
      reason: isEn
        ? 'Select or create a local workspace directory to load read-only preset reports in Session Mode.'
        : '选择或建立本地工作区目录，以在会话模式加载只读预设报表与本地数据概览。',
    });
  }, [openWorkspaceInitPrompt, isEn]);

  const activeHandoffBanner = lastCanvasHandoff?.nodeId
    && canvasNodes.some((node) => node.id === lastCanvasHandoff.nodeId && !node.data.archived)
    ? {
        kind: lastCanvasHandoff.kind,
        title: lastCanvasHandoff.title,
        nodeId: lastCanvasHandoff.nodeId,
      }
    : null;

  return (
    <div
      ref={routeRef}
      className={`wb-session-stage-shell${stagePresentationMode ? ' is-stage-presenting' : ''}`}
      data-session-mode-route=""
      data-stage-presentation={stagePresentationMode ? 'on' : 'off'}
      data-session-workspace-id={sessionModeWorkspaceId ?? ''}
      data-session-active-id={sessionModeSessionId ?? ''}
    >
      <WorkspaceReportStage
        workspaceId={sessionModeWorkspaceId}
        locale={locale}
        canSendToCanvas={canSendToCanvas}
        handoffBanner={activeHandoffBanner}
        onSendReportToCanvas={handleSendReportToCanvas}
        onExportIsolatedPanelImage={handleExportIsolatedPanelImage}
        onOpenCanvasNode={openCanvasNode}
        onReturnToSnapshotNode={returnToSnapshotNode}
        onDismissHandoffBanner={clearCanvasHandoff}
        onEnterCanvasMode={() => enterCanvasMode()}
        onBindWorkspace={handleBindWorkspace}
      />

      <SessionChatPane
        workspaceId={sessionModeWorkspaceId}
        sessionId={sessionModeSessionId}
        locale={locale}
        onSelectSession={(nextId) => setSessionModeSession(nextId)}
        onSendTurnToCanvas={handleSendTurnToCanvas}
        onOpenCanvasNode={openCanvasNode}
        initialLogText={initialSessionLog}
        initialApprovals={initialApprovals}
        initialDraft={initialDraft}
        initialStageContextPreviewOpen={initialStageContextPreviewOpen}
      />
    </div>
  );
}
