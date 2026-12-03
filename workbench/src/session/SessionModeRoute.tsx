import { useCallback } from 'react';
import type { ReportStageCard } from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import type { AgentApproval } from '../lib/agent-stream.ts';
import { useSessionStageStore } from '../lib/session-stage-store.ts';
import type { SessionTurn } from '../lib/session-turns.ts';
import { useWorkbench } from '../store.ts';
import { SessionChatPane } from './SessionChatPane.tsx';
import { WorkspaceReportStage } from './WorkspaceReportStage.tsx';

export interface SessionModeRouteProps {
  /** Seam for Slice 4 to connect deduplicated ComposedViewNode creation + jump toast. */
  onSendReportToCanvas?: (card: ReportStageCard) => void;
  /** Seam for Slice 4 to connect deduplicated ThoughtNode creation + jump toast. */
  onSendTurnToCanvas?: (turn: SessionTurn, sessionId: string | null) => void;
  /** Optional initial session log JSONL for deterministic SSR/UI testing. */
  initialSessionLog?: string;
  /** Optional initial inline Runtime Host Approval cards for SSR/UI testing. */
  initialApprovals?: readonly AgentApproval[];
}

export function SessionModeRoute({
  onSendReportToCanvas,
  onSendTurnToCanvas,
  initialSessionLog,
  initialApprovals,
}: SessionModeRouteProps = {}) {
  const sessionModeWorkspaceId = useWorkbench((state) => state.sessionModeWorkspaceId);
  const sessionModeSessionId = useWorkbench((state) => state.sessionModeSessionId);
  const enterCanvasMode = useWorkbench((state) => state.enterCanvasMode);
  const setSessionModeSession = useWorkbench((state) => state.setSessionModeSession);
  const openWorkspaceInitPrompt = useWorkbench((state) => state.openWorkspaceInitPrompt);
  const notify = useWorkbench((state) => state.notify);
  const locale = useWorkbench((state) => state.locale);
  const recordCanvasHandoff = useSessionStageStore((state) => state.recordCanvasHandoff);

  const isEn = locale === 'en';

  const handleSendReportToCanvas = useCallback((card: ReportStageCard) => {
    if (onSendReportToCanvas) {
      onSendReportToCanvas(card);
      return;
    }
    recordCanvasHandoff({
      kind: 'report',
      workspaceId: sessionModeWorkspaceId,
      id: card.id,
      title: card.title,
    });
    notify(
      'info',
      isEn
        ? `Prepared report "${card.title}" for canvas handoff.`
        : `已准备将报表「${card.title}」发送到画布。`,
    );
  }, [onSendReportToCanvas, recordCanvasHandoff, sessionModeWorkspaceId, notify, isEn]);

  const handleSendTurnToCanvas = useCallback((turn: SessionTurn, sid: string | null) => {
    if (onSendTurnToCanvas) {
      onSendTurnToCanvas(turn, sid);
      return;
    }
    const label = turn.question.trim().split('\n')[0]?.slice(0, 40) || `Turn ${turn.index + 1}`;
    recordCanvasHandoff({
      kind: 'turn',
      workspaceId: sessionModeWorkspaceId,
      id: `${sid ?? 'session'}:turn-${turn.index}`,
      title: label,
    });
    notify(
      'info',
      isEn
        ? `Prepared turn "${label}" for canvas handoff.`
        : `已准备将本轮结论「${label}」发送到画布。`,
    );
  }, [onSendTurnToCanvas, recordCanvasHandoff, sessionModeWorkspaceId, notify, isEn]);

  const handleBindWorkspace = useCallback(() => {
    openWorkspaceInitPrompt({
      mode: 'onboarding',
      command: 'workspace-onboarding',
      reason: isEn
        ? 'Select or create a local workspace directory to load read-only preset reports in Session Mode.'
        : '选择或建立本地工作区目录，以在会话模式加载只读预设报表与本地数据概览。',
    });
  }, [openWorkspaceInitPrompt, isEn]);

  return (
    <div
      className="wb-session-stage-shell"
      data-session-mode-route=""
      data-session-workspace-id={sessionModeWorkspaceId ?? ''}
      data-session-active-id={sessionModeSessionId ?? ''}
    >
      <WorkspaceReportStage
        workspaceId={sessionModeWorkspaceId}
        locale={locale}
        onSendReportToCanvas={handleSendReportToCanvas}
        onEnterCanvasMode={() => enterCanvasMode()}
        onBindWorkspace={handleBindWorkspace}
      />

      <SessionChatPane
        workspaceId={sessionModeWorkspaceId}
        sessionId={sessionModeSessionId}
        locale={locale}
        onSelectSession={(nextId) => setSessionModeSession(nextId)}
        onSendTurnToCanvas={handleSendTurnToCanvas}
        initialLogText={initialSessionLog}
        initialApprovals={initialApprovals}
      />
    </div>
  );
}
