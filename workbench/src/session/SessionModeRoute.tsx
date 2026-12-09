import { useCallback, useEffect } from 'react';
import type { ReportStageCard } from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type { AgentApproval } from '../lib/host-turn-runtime.ts';
import {
  usePresentationMode,
  type IsolatedPanelCanvasHandoffResult,
} from '../lib/isolated-panel-coordinator.ts';
import { sendSessionTurnToCanvas } from '../lib/session-canvas-handoff.ts';
import {
  stageWorkspaceKey,
  useSessionStageStore,
} from '../lib/session-stage-store.ts';
import type { SessionTurn } from '../lib/session-turns.ts';
import { workbenchPanelCoordinator } from '../lib/workbench-panel-coordinator.ts';
import { useWorkbench } from '../store.ts';
import { SessionChatPane } from './SessionChatPane.tsx';
import { WorkspaceReportStage } from './WorkspaceReportStage.tsx';

export interface SessionModeRouteProps {
  /** Optional override for report-to-canvas handoff (defaults to `workbenchPanelCoordinator.handoffReportCardToCanvas`). */
  onSendReportToCanvas?: (card: ReportStageCard) => IsolatedPanelCanvasHandoffResult | void;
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
  const stageWsKey = stageWorkspaceKey(sessionModeWorkspaceId);
  const presentationState = usePresentationMode();
  const stagePresentationMode = presentationState.active
    && presentationState.kind === 'stage'
    && presentationState.workspaceKey === stageWsKey;

  // Defensive cleanup if SessionModeRoute unmounts or workspace switches while presenting.
  useEffect(() => {
    const activeKey = stageWsKey;
    return () => {
      const current = workbenchPanelCoordinator.getPresentationState();
      if (current.active && current.kind === 'stage' && current.workspaceKey === activeKey) {
        workbenchPanelCoordinator.exitPresentation();
      }
    };
  }, [stageWsKey]);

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

  const handleSendReportToCanvas = useCallback((card: ReportStageCard): IsolatedPanelCanvasHandoffResult | void => {
    if (onSendReportToCanvas) {
      return onSendReportToCanvas(card);
    }
    const slice = useSessionStageStore.getState().getWorkspaceSlice(sessionModeWorkspaceId);
    const activeFilters = slice.filtersByReportId[card.id] ?? card.activeFilters;
    return workbenchPanelCoordinator.handoffReportCardToCanvas(card, {
      sessionId: sessionModeSessionId,
      workspaceId: sessionModeWorkspaceId,
      activeFilters,
      locale,
    });
  }, [
    onSendReportToCanvas,
    sessionModeWorkspaceId,
    sessionModeSessionId,
    locale,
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
