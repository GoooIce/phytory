import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { ReportStageCard } from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  useStageFullscreen,
  workbenchPanelCoordinator,
  type IsolatedPanelCanvasHandoffResult,
} from '../lib/isolated-panel-coordinator.ts';
import { sendSessionTurnToCanvas } from '../lib/session-canvas-handoff.ts';
import {
  clampSessionChatWidth,
  computeSessionChatWidthBounds,
  readPersistedSessionChatCollapsed,
  readPersistedSessionChatWidth,
  resolveSessionSplitterKeyWidth,
  writePersistedSessionChatCollapsed,
  writePersistedSessionChatWidth,
} from '../lib/session-pane-layout.ts';
import {
  stageWorkspaceKey,
  useSessionStageStore,
} from '../lib/session-stage-store.ts';
import type { SessionTurn } from '../lib/session-turns.ts';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { useWorkbench } from '../store.ts';
import { SessionChatPane } from './SessionChatPane.tsx';
import { WorkspaceReportStage } from './WorkspaceReportStage.tsx';

export interface SessionModeRouteProps {
  /** Optional override for report-to-canvas handoff (defaults to `workbenchPanelCoordinator.handoffReportCardToCanvas`). */
  onSendReportToCanvas?: (card: ReportStageCard) => IsolatedPanelCanvasHandoffResult | void;
  /** Optional override for turn-to-canvas handoff (defaults to `sendSessionTurnToCanvas`). */
  onSendTurnToCanvas?: (turn: SessionTurn, sessionId: string | null) => void;
  /** Optional initial normal-mode chat collapse override (primarily for SSR/tests; defaults to persisted localStorage). */
  initialChatCollapsed?: boolean;
  /** Optional initial chat width override in px (primarily for SSR/tests; defaults to persisted localStorage). */
  initialChatWidth?: number | null;
}

export function SessionModeRoute({
  onSendReportToCanvas,
  onSendTurnToCanvas,
  initialChatCollapsed,
  initialChatWidth,
}: SessionModeRouteProps) {
  const sessionModeWorkspaceId = useWorkbench((state) => state.sessionModeWorkspaceId);
  const sessionModeSessionId = useWorkbench((state) => state.sessionModeSessionId);
  const enterCanvasMode = useWorkbench((state) => state.enterCanvasMode);
  const focusNode = useWorkbench((state) => state.focusNode);
  const select = useWorkbench((state) => state.select);
  const setSessionModeSession = useWorkbench((state) => state.setSessionModeSession);
  const openWorkspaceInitPrompt = useWorkbench((state) => state.openWorkspaceInitPrompt);
  const notify = useWorkbench((state) => state.notify);
  const locale = useWorkbench((state) => state.locale);
  const canSendToCanvas = useWorkbench((state) => canWriteGraph(state, 'graph-edit').ok);
  const canvasNodes = useWorkbench((state) => state.nodes);
  const lastCanvasHandoff = useSessionStageStore((state) => state.lastCanvasHandoff);
  const recordCanvasHandoff = useSessionStageStore((state) => state.recordCanvasHandoff);
  const clearCanvasHandoff = useSessionStageStore((state) => state.clearCanvasHandoff);
  const stageWsKey = stageWorkspaceKey(sessionModeWorkspaceId);
  const fullscreenState = useStageFullscreen();
  const stageFullscreenMode = fullscreenState.active
    && fullscreenState.workspaceKey === stageWsKey;

  const chatPaneId = useId();
  const shellRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState<number | null>(null);
  const [savedChatWidth, setSavedChatWidth] = useState<number | null>(() => (
    initialChatWidth !== undefined ? initialChatWidth : readPersistedSessionChatWidth()
  ));
  const [chatCollapsed, setChatCollapsed] = useState<boolean>(() => (
    initialChatCollapsed !== undefined ? initialChatCollapsed : readPersistedSessionChatCollapsed()
  ));
  const [draggingSplitter, setDraggingSplitter] = useState(false);

  const bounds = computeSessionChatWidthBounds(containerWidth);
  const effectiveChatWidth = savedChatWidth !== null
    ? clampSessionChatWidth(savedChatWidth, containerWidth)
    : bounds.defaultChatWidth;

  const updateChatCollapsed = useCallback((nextCollapsed: boolean) => {
    setChatCollapsed(nextCollapsed);
    writePersistedSessionChatCollapsed(nextCollapsed);
  }, []);

  const ensureChatExpanded = useCallback(() => {
    setChatCollapsed((prev) => {
      if (!prev) return prev;
      writePersistedSessionChatCollapsed(false);
      return false;
    });
  }, []);

  const commitChatWidth = useCallback((nextWidth: number) => {
    const clamped = clampSessionChatWidth(nextWidth, containerWidth);
    setSavedChatWidth(clamped);
    writePersistedSessionChatWidth(clamped);
  }, [containerWidth]);

  useEffect(() => {
    const shellEl = shellRef.current;
    if (!shellEl) return undefined;
    const measure = () => {
      const nextWidth = shellEl.getBoundingClientRect().width;
      if (Number.isFinite(nextWidth) && nextWidth > 0) {
        setContainerWidth(Math.round(nextWidth));
      }
    };
    measure();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(measure);
      observer.observe(shellEl);
      return () => observer.disconnect();
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    return undefined;
  }, []);

  const handleSplitterPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || stageFullscreenMode || chatCollapsed) return;
    event.preventDefault();
    const startX = event.clientX;
    const measuredShellWidth = shellRef.current?.getBoundingClientRect().width || containerWidth;
    const startWidth = savedChatWidth !== null
      ? clampSessionChatWidth(savedChatWidth, measuredShellWidth)
      : computeSessionChatWidthBounds(measuredShellWidth).defaultChatWidth;

    const target = event.currentTarget;
    try {
      target.setPointerCapture?.(event.pointerId);
    } catch { /* ignore unsupported capture */ }

    setDraggingSplitter(true);
    let latestWidth = startWidth;

    const onPointerMove = (moveEvent: PointerEvent) => {
      const deltaX = moveEvent.clientX - startX;
      latestWidth = clampSessionChatWidth(startWidth - deltaX, measuredShellWidth);
      setSavedChatWidth(latestWidth);
    };

    const finishDrag = () => {
      setDraggingSplitter(false);
      writePersistedSessionChatWidth(latestWidth);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      try {
        if (target.hasPointerCapture?.(event.pointerId)) {
          target.releasePointerCapture(event.pointerId);
        }
      } catch { /* ignore */ }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
  }, [stageFullscreenMode, chatCollapsed, containerWidth, savedChatWidth]);

  const handleSplitterKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (stageFullscreenMode || chatCollapsed) return;
    const nextWidth = resolveSessionSplitterKeyWidth(
      event.key,
      effectiveChatWidth,
      containerWidth,
      { shiftKey: event.shiftKey },
    );
    if (nextWidth === null) return;
    event.preventDefault();
    commitChatWidth(nextWidth);
  }, [stageFullscreenMode, chatCollapsed, effectiveChatWidth, containerWidth, commitChatWidth]);

  const handleSplitterReset = useCallback(() => {
    commitChatWidth(bounds.defaultChatWidth);
  }, [bounds.defaultChatWidth, commitChatWidth]);

  // Defensive cleanup if SessionModeRoute unmounts, workspace switches, or session switches while in fullscreen.
  useEffect(() => {
    const activeKey = stageWsKey;
    return () => {
      const current = workbenchPanelCoordinator.getFullscreenState();
      if (current.active && current.workspaceKey === activeKey) {
        workbenchPanelCoordinator.exitStageFullscreen({ restoreFocus: false });
      }
    };
  }, [stageWsKey, sessionModeSessionId]);

  const isEn = locale === 'en';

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
    const activeFilters = card.activeFilters;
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
        ? 'Select or create a local workspace directory to use the Exploration Stage and local datasets in Session Mode.'
        : '选择或建立本地工作区目录，以在会话模式使用探索舞台与本地数据概览。',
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

  const shellStyle: CSSProperties | undefined = savedChatWidth !== null || containerWidth !== null
    ? ({ '--wb-session-chat-width': `${effectiveChatWidth}px` } as CSSProperties)
    : undefined;

  return (
    <div
      ref={shellRef}
      className={[
        'wb-session-stage-shell',
        stageFullscreenMode ? 'is-stage-fullscreen' : '',
        chatCollapsed ? 'is-chat-collapsed' : '',
        draggingSplitter ? 'is-resizing-panes' : '',
      ].filter(Boolean).join(' ')}
      style={shellStyle}
      data-session-mode-route=""
      data-stage-fullscreen={stageFullscreenMode ? 'on' : 'off'}
      data-session-chat-collapsed={chatCollapsed ? 'true' : 'false'}
      data-session-workspace-id={sessionModeWorkspaceId ?? ''}
      data-session-active-id={sessionModeSessionId ?? ''}
    >
      <WorkspaceReportStage
        workspaceId={sessionModeWorkspaceId}
        sessionId={sessionModeSessionId}
        locale={locale}
        canSendToCanvas={canSendToCanvas}
        chatCollapsed={chatCollapsed}
        onExpandChat={() => updateChatCollapsed(false)}
        onEnsureChatExpanded={ensureChatExpanded}
        onSelectStarterPrompt={ensureChatExpanded}
        handoffBanner={activeHandoffBanner}
        onSendReportToCanvas={handleSendReportToCanvas}
        onOpenCanvasNode={openCanvasNode}
        onReturnToSnapshotNode={returnToSnapshotNode}
        onDismissHandoffBanner={clearCanvasHandoff}
        onEnterCanvasMode={() => enterCanvasMode()}
        onBindWorkspace={handleBindWorkspace}
      />

      {!stageFullscreenMode && !chatCollapsed ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={isEn ? 'Resize exploration stage and chat pane' : '拖拽调整探索舞台与对话栏宽度'}
          aria-controls={chatPaneId}
          aria-valuemin={bounds.minChatWidth}
          aria-valuemax={bounds.maxChatWidth}
          aria-valuenow={effectiveChatWidth}
          tabIndex={0}
          className={`wb-session-pane-splitter${draggingSplitter ? ' is-dragging' : ''}`}
          data-session-pane-splitter=""
          onPointerDown={handleSplitterPointerDown}
          onKeyDown={handleSplitterKeyDown}
          onDoubleClick={handleSplitterReset}
        />
      ) : null}

      <SessionChatPane
        id={chatPaneId}
        workspaceId={sessionModeWorkspaceId}
        sessionId={sessionModeSessionId}
        locale={locale}
        collapsed={chatCollapsed || stageFullscreenMode}
        onCollapseChat={() => updateChatCollapsed(true)}
        onSelectSession={(nextId) => setSessionModeSession(nextId)}
        onSendTurnToCanvas={handleSendTurnToCanvas}
        onOpenCanvasNode={openCanvasNode}
      />
    </div>
  );
}
