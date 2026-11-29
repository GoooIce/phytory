import { writeClipboardText } from '../../lib/browser-compat.ts';
import { NodePorts } from '../NodePorts.tsx';
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { nodeFinding, stripMarkdown, type WorkbenchNodeData } from '../../lib/model.ts';
import { openDshSession } from '../../lib/host-bridge.ts';
import { retryThoughtNodeRequest } from '../../lib/canvas-inline-retry.ts';
import { useZoomTier } from '../../lib/use-zoom-tier.ts';
import { useWorkbench } from '../../store.ts';
import { EvidenceChip } from '../EvidenceChip.tsx';
import { EvidenceSpecimen } from '../../evidence/EvidenceSpecimen.tsx';
import { MentionText } from '../MentionText.tsx';
import { Icon } from '../icons.tsx';
import { KIND_LABEL, TYPE_BADGE, VALIDATION_LABEL, statusTitle } from '../node-meta.ts';
import { OverviewCardShell } from './OverviewCardShell.tsx';
import type { WorkbenchCardProps } from '../types.ts';
import { researchQuestionIdentityIssues } from '../../lib/research-identity.ts';
import { useCanvasDraftComposer } from '../canvas-draft-actions.tsx';
import { ResearchCanvasQuestions } from '../ResearchCanvasQuestions.tsx';
import { ResearchCanvasSourceReturns } from '../ResearchCanvasSourceReturns.tsx';
import { researchCanvasExample } from '../../lib/research-canvas-examples.ts';
import { getDomainCanvasExamples, isScientificPreset, useDomainExtensions } from '../../lib/domain-extensions.ts';
import { ResearchCanvasExamplePanel } from '../ResearchCanvasExamplePanel.tsx';
import { removeSessionCopyTurn } from '../../lib/session-copy-actions.ts';
import { beginSessionCopyVisit } from '../../lib/session-copy-navigation.ts';
import { ResearchAnswerExcerpt } from '../ResearchAnswerExcerpt.tsx';
import { FrozenTableCitationsView, ResearchSubmissionSnapshotView } from '../ResearchSubmissionSnapshot.tsx';
import { ResearchFigureExcerpt } from '../ResearchFigureExcerpt.tsx';
import { openBranchDraft } from '../../lib/canvas-branch-references.ts';
import { summarizeMaterialContext } from '../../lib/materials/context-summary.ts';
import type { ResearchSubmissionSnapshot } from '../../lib/research-submission.ts';
import { overviewCardSummary, resolveThoughtOverviewStatus, sessionCardLayoutState } from '../../lib/canvas-card-layout.ts';
import { CardFullscreenModal } from '../CardFullscreenModal.tsx';
import { AnalysisChartList } from '../../figures/AnalysisChartSurface.tsx';
import { AnalysisChartSummaryBar } from '../../figures/AnalysisChartSummaryBar.tsx';
import { LiteratureAuditList, PeerReviewChecklistList } from '../../academic/AcademicCardSurface.tsx';
import { ArtifactPathChips } from '../../academic/ArtifactPathChips.tsx';
import { DraftPerspectiveForkBar } from '../../academic/DraftPerspectiveForkBar.tsx';
import { RevisionInvarianceBanner } from '../../academic/RevisionInvarianceBanner.tsx';
import { filterStandaloneAcademicArtifacts } from '../../lib/academic/contracts.ts';
import {
  answerLiveSessionQuestion,
  cancelDshTurn,
  cancelLiveSessionQuestion,
  getLiveSessionQaState,
  reopenFailedDshDraft,
  sendDshTurn,
  subscribeLiveSessionQaState,
  syncDshTurnFromSession,
} from '../../lib/dsh-canvas-session.ts';
import { SafeMarkdownView } from '../materials/SafeMarkdownView.tsx';
import { PhytoryRouterCard } from '../PhytoryRouterCard.tsx';
import { InlineSessionQaCard } from '../InlineSessionQaCard.tsx';
import { DomainModelReceiptStrip } from '../DomainModelReceiptStrip.tsx';
import { ArchAuditPanel } from '../ArchAuditPanel.tsx';
import { OfflineSandboxViewer } from '../OfflineSandboxViewer.tsx';
import { applySelectedAuditCandidate, shouldShowArchAuditPanel } from '../../lib/phytory-arch-audit-flow.ts';
import { SmartZoneBadge } from '../SmartZoneBadge.tsx';
import { PhaseBoundaryBar } from '../PhaseBoundaryBar.tsx';
import { SessionToSpecInlineTrigger } from '../PhytorySpecHandoffPanel.tsx';
import { PaperDraftIsolationGateBanner, PhytoryWritingPanel } from '../PhytoryWritingPanel.tsx';
import { WaitWhatInlineBox } from '../WaitWhatInlineBox.tsx';
import { HandoffPanel } from '../HandoffPanel.tsx';
import { createHandoffPacketApi, requestWaitWhat } from '../../lib/phytory-handoff-client.ts';
import { inheritedCanvasWorkspace } from '../../lib/canvas-workspace-selection.ts';
import {
  collectAdoptedDomainProposals,
  markDomainReceiptUndone,
  mergeDomainReceipts,
} from '../../lib/domain-model-session.ts';
import {
  DomainDocConflictError,
  applyDomainDocProposalApi,
  undoDomainDocReceiptApi,
} from '../../lib/phytory-planning-client.ts';
import type { ResearchQuestionAnswer } from '../../lib/canvas-question.ts';

function ValidationBadge({ state }: { state: WorkbenchNodeData['validation'] }) {
  if (state === undefined) return null;
  return (
    <span className={`wb-pill wb-pill--${state}`} data-validation-badge={state}>
      {VALIDATION_LABEL[state]}
    </span>
  );
}

export function ThoughtNodeCard({ id, data, selected }: WorkbenchCardProps) {
  useDomainExtensions();
  const tier = useZoomTier();
  const toggleCollapse = useWorkbench((state) => state.toggleCollapse);
  const deleteNodes = useWorkbench((state) => state.deleteNodes);
  const readOnly = useWorkbench((state) => state.readOnly);
  const focusNode = useWorkbench((state) => state.focusNode);
  const openHypothesis = useWorkbench((state) => state.openHypothesis);
  const probeSessionTurns = useWorkbench((state) => state.probeSessionTurns);
  const importSessionById = useWorkbench((state) => state.importSessionById);
  const linkRequestAnswer = useWorkbench((state) => state.linkRequestAnswer);
  const nodes = useWorkbench(state => state.nodes);
  const edges = useWorkbench(state => state.edges);
  const submissionSnapshot = useWorkbench(state => data.researchSendSnapshot ?? (data.canvasAnswer
    ? state.nodes.find(node => node.id === data.canvasAnswer?.requestNodeId)?.data.researchSendSnapshot : undefined)) as ResearchSubmissionSnapshot | undefined;
  const usedSourceIds = edges
    .filter(edge => edge.target === id && !edge.data.isWatch && !edge.data.isEvidenceLineage
      && (edge.data.isUsedReference === true || Boolean(edge.data.usedRefKind) || edge.data.isCrossLink === true))
    .map(edge => edge.source);
  const usedSummary = summarizeMaterialContext({
    scope: 'used',
    sourceIds: usedSourceIds,
    nodes,
    snapshot: submissionSnapshot?.version === 1 ? submissionSnapshot.materials : undefined,
  });
  const sessionId = data.researchSessionId;
  const probe = useWorkbench((state) => (sessionId === undefined ? null : state.sessionProbe[sessionId] ?? null));
  const [importing, setImporting] = useState(false);
  const [waitWhatBusy, setWaitWhatBusy] = useState(false);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const notify = useWorkbench((state) => state.notify);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const effectiveWorkspaceId = phytoryWorkspaceId ?? data.questionDraft?.workspaceId ?? null;
  const domainReceipts = data.domainDocReceipts ?? [];
  const domainConflict = data.domainDocConflict ?? null;
  const pendingQaAnswersRef = useRef<{ key: string; callId: string; answers: ResearchQuestionAnswer[] } | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenRoot, setFullscreenRoot] = useState<ShadowRoot | Document | null>(null);
  const fullscreenTriggerRef = useRef<HTMLButtonElement | null>(null);
  const retryLock = useRef(false);
  const compose = useCanvasDraftComposer();
  const liveQaState = useSyncExternalStore(
    subscribeLiveSessionQaState,
    () => getLiveSessionQaState(id),
    () => null,
  );
  const effectiveQaRounds = liveQaState?.rounds && liveQaState.rounds.length > 0
    ? liveQaState.rounds
    : (data.sessionQaRounds ?? []);
  const showPhaseBoundary = Boolean(
    data.phaseBoundaryReady === true
    && data.phaseBoundaryDismissed !== true
    && data.dshTurnState !== 'running'
    && data.dshTurnState !== 'waiting',
  );

  // A delivered request reads its session once so "waiting for dsh" and "the
  // session has turns the canvas has not imported" stop looking the same.
  useEffect(() => {
    if (data.researchPending !== true || data.researchDelivery !== 'sent') return;
    if (sessionId === undefined) return;
    void probeSessionTurns(sessionId);
  }, [data.researchDelivery, data.researchPending, probeSessionTurns, sessionId]);

  useEffect(() => {
    if (readOnly || data.dshTurnState !== 'running' || !data.dshSessionId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (cancelled) return;
      try {
        const status = await syncDshTurnFromSession(id);
        if (cancelled || status !== 'running') return;
      } catch {
        /* retry transiently */
      }
      if (!cancelled) timer = setTimeout(() => void tick(), 2500);
    };
    timer = setTimeout(() => void tick(), 2000);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [readOnly, data.dshTurnState, data.dshSessionId, id]);

  const finding = nodeFinding(data);
  const standaloneArtifacts = filterStandaloneAcademicArtifacts(data);
  const question = data.question;
  const identityIssues = researchQuestionIdentityIssues(question);
  const repairable = !data.researchDelivery || data.researchDelivery === 'failed' || data.researchDelivery === 'manual';
  const response = stripMarkdown(data.response);
  const evidence = data.evidence;
  const example = researchCanvasExample({ data });
  const validation = data.validation ?? evidence?.validation;
  const stale = evidence?.staleness === 'stale';
  const badge = data.summaryType === undefined ? undefined : TYPE_BADGE[data.summaryType];
  const archived = data.archived;
  const collapsed = data.isCollapsed;
  const title = example ? '示例演练 · 预设回复，不是科学证据' : statusTitle(validation, evidence?.fixture ?? false, evidence?.staleness);
  // A pending request may only claim it is waiting when a session accepted it;
  // a draft that never left the browser says so instead.
  const turnsAhead = probe !== null && probe.turns > probe.imported;
  const answerImported = data.answeredByNodeId !== undefined;
  const pendingLabel = data.researchPending !== true
    ? null
    : data.researchDelivery === 'sent'
      ? (turnsAhead
        ? '会话有新回合，未导入'
        : (answerImported ? '已导入回答' : (data.replayOf ? '重跑待回答' : '待 dsh 回答')))
      : data.researchDelivery === 'pending' ? '正在等待送达回执'
      : data.researchDelivery === 'unknown' ? '送达未知；先核对会话'
      : data.researchDelivery === 'manual' ? '待在 dsh 手动发送'
      : data.researchDelivery === 'failed'
        ? 'dsh 拒绝了请求'
        : '草稿未发送';

  const retrySend = async () => {
    if (retryLock.current || readOnly || data.researchDelivery === 'pending' || data.researchDelivery === 'unknown' || question.trim() === '') return;
    if (identityIssues.length) { notify('error', identityIssues.join('\n')); return; }
    retryLock.current = true;
    setRetrying(true);
    try {
      const result = await retryThoughtNodeRequest(id);
      notify(result.mode === 'inline-dsh' || result.delivery === 'sent' ? 'success' : 'info', result.message);
    } catch (caught) {
      notify('error', caught instanceof Error ? caught.message : String(caught));
    } finally {
      retryLock.current = false;
      setRetrying(false);
    }
  };

  const selectSelf = () => useWorkbench.getState().select(id);
  const openEvidence = () => {
    // Selecting alone is not enough after the inspector was dismissed; a
    // focus request clears the dismissal and asks for a work-tier camera.
    useWorkbench.getState().focusNode(id);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      selectSelf();
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      event.stopPropagation();
      const state = useWorkbench.getState();
      if (state.selectedIds.includes(id)) state.deleteSelection();
      else deleteNodes([id]);
    }
  };

  const handles = <NodePorts />;
  const layout = sessionCardLayoutState({ tier, selected, collapsed });
  const expanded = layout.expanded;
  const overviewIcon = badge?.icon ?? (example ? 'layout' : 'thought');
  const overviewTone = 'thought';
  const overviewTitle = question || finding || KIND_LABEL.thought;
  const overviewSummary = overviewCardSummary(overviewTitle, [
    data.summary,
    finding,
    response,
  ]);
  const { status: overviewStatus, label: overviewStatusLabel } = resolveThoughtOverviewStatus({
    dshTurnState: data.dshTurnState,
    canvasAnswerLive: data.canvasAnswerLive,
    canvasExecutionEndReason: data.canvasExecution?.endReason,
    canvasExecutionTaskStatus: data.canvasExecution?.taskStatus?.status,
    validation,
    validationLabel: validation ? VALIDATION_LABEL[validation] : undefined,
    stale,
    researchPending: data.researchPending,
    pendingLabel: pendingLabel ?? undefined,
    fixture: evidence?.fixture,
    example: Boolean(example),
    response: data.response,
    summary: data.summary,
  });

  const rootClass = [
    'wb-node',
    'wb-node--thought',
    `wb-node--${tier}`,
    tier === 'work' ? (expanded ? 'is-expanded-topic' : 'is-compact-topic') : '',
    selected ? 'is-selected' : '',
    archived ? 'is-archived' : '',
    collapsed && tier === 'work' ? 'is-collapsed' : '',
    stale ? 'is-stale' : '',
    validation === 'failed' ? 'is-failed' : '',
  ].filter(Boolean).join(' ');

  return (
    <div
      className={rootClass}
      data-workbench-node-id={id}
      data-node-kind="thought"
      data-dsh-turn-state={data.dshTurnState}
      data-expanded={tier === 'work' ? (expanded ? 'true' : 'false') : undefined}
      data-node-tier={tier}
      data-node-collapsed={collapsed ? 'true' : 'false'}
      data-writing-beat-dimmed={data.writingTrilogy?.candidateBeat?.status === 'dimmed' ? 'true' : undefined}
      data-node-archived={archived ? 'true' : 'false'}
      data-node-validation={validation ?? 'none'}
      data-node-evidence={data.record ? 'true' : 'false'}
      data-canvas-answer-live={data.canvasAnswerLive ? 'true' : undefined}
      data-node-fixture={data.evidence?.fixture ? 'true' : 'false'}
      data-node-root={data.isRoot ? 'true' : 'false'}
      data-node-branch={data.isBranch ? 'true' : 'false'}
      data-research-pending={data.researchPending ? 'true' : undefined}
      data-research-delivery={data.researchPending ? data.researchDelivery ?? 'draft' : undefined}
      data-replay-pending={data.replayOf ? 'true' : undefined}
      data-import-session={data.importSessionId}
      data-import-turn={data.importTurnIndex}
      data-node-hypothesis={data.hypothesisId}
      role="group"
      tabIndex={0}
      aria-label={`${KIND_LABEL.thought}：${finding}`}
      aria-current={selected ? 'true' : undefined}
      onKeyDown={onKeyDown}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest('button,input,textarea,a,.nodrag')) return;
        focusNode(id);
      }}
      title={title || undefined}
    >
      {handles}
      {tier === 'overview' ? (
        <OverviewCardShell
          icon={overviewIcon}
          tone={overviewTone}
          title={overviewTitle}
          summary={overviewSummary}
          status={overviewStatus}
          statusLabel={overviewStatusLabel}
        />
      ) : (
        <>
          <div className="wb-node-head drag-handle">
            <span className="wb-node-mark" data-tone="research" aria-hidden="true">
              <Icon name={example ? 'layout' : 'thought'} size={16} />
            </span>
            <span className="wb-node-kind">
              {data.importTurn ? `第 ${data.importTurn} 轮` : data.isRoot ? '第 1 轮' : example ? '第 1 轮' : KIND_LABEL.thought}
            </span>
            {data.dshPreset ? (
              <span className={`wb-dsh-mode-tag${isScientificPreset(data.dshPreset) ? ' is-research' : ''}`}>
                {isScientificPreset(data.dshPreset) ? '科研证据' : data.dshPreset === 'standard' ? 'dsh 通用' : data.dshPreset}
              </span>
            ) : null}
            {data.dshTurnState === 'running' ? <span className="wb-dsh-status-pill is-running">运行中</span> : null}
            {data.dshTurnState === 'waiting' ? <span className="wb-dsh-status-pill is-waiting">待你确认</span> : null}
            {data.dshTurnState === 'cancelled' ? <span className="wb-dsh-status-pill is-cancelled" data-dsh-cancelled-badge="">已取消</span> : null}
            {data.dshTurnState === 'error' ? <span className="wb-dsh-status-pill is-error">出错</span> : null}
            <SmartZoneBadge tokens={data.tokenCount} />
            {data.importSessionId ? <>
              <button type="button" className="wb-toolbar-btn nodrag" data-session-copy-origin="" onClick={event => {
                event.stopPropagation();
                const state = useWorkbench.getState();
                if (!state.projectId || !data.importSessionId) return;
                beginSessionCopyVisit({ projectId: state.projectId, sessionId: data.importSessionId, turn: data.importTurn });
                state.rememberReading({ sessions: { id: data.importSessionId } });
                state.setRoute('sessions');
              }}>查看原会话 · 第 {data.importTurn ?? (data.importTurnIndex ?? 0) + 1} 轮</button>
              <button type="button" className="wb-toolbar-btn nodrag" data-session-copy-remove="" disabled={readOnly} onClick={event => {
                event.stopPropagation(); removeSessionCopyTurn(id);
              }}>从当前副本移除</button>
            </> : null}
            <ValidationBadge state={validation} />
            {data.canvasAnswerLive && data.dshTurnState !== 'running' ? <span className="wb-pill wb-pill--pending">回答生成中</span> : null}
            {stale ? <span className="wb-pill wb-pill--stale" data-stale-badge="">stale</span> : null}
            {evidence?.fixture ? <span className="wb-pill wb-pill--fixture" data-research-canvas-example-answer={example ? '' : undefined}>{example ? '示例' : 'fixture'}</span> : null}
            {archived ? <span className="wb-pill wb-pill--archived">已归档</span> : null}
            {pendingLabel === null ? null : (
              <span
                className={`wb-pill wb-pill--pending${data.researchDelivery === 'sent' ? '' : ' is-undelivered'}`}
                data-research-pending=""
                data-research-delivery={data.researchDelivery ?? 'draft'}
              >
                {pendingLabel}
              </span>
            )}
            {badge !== undefined ? <span className={`wb-type-chip ${badge.className}`}><Icon name={badge.icon} size={12} /> {badge.label}</span> : null}
            <span className="wb-spacer" />
            {!archived && !readOnly ? (
              <button
                type="button"
                className="wb-toolbar-btn nodrag nopan"
                data-thought-promote-btn={id}
                aria-label="显式升格为工作项"
                title="显式升格为工作项（保留原思维节点）"
                onClick={(event) => {
                  event.stopPropagation();
                  useWorkbench.getState().openPromotionPrompt(id);
                }}
              >
                升格
              </button>
            ) : null}
            <button
              type="button"
              className="wb-toolbar-btn nodrag nopan"
              data-card-open-drawer={id}
              aria-label="在右侧查看详情"
              onClick={event => {
                event.stopPropagation();
                useWorkbench.getState().select(id);
                window.dispatchEvent(new CustomEvent('wb-open-drawer', {
                  detail: { nodeId: id, tab: data.record ? 'evidence' : 'content' },
                }));
              }}
            >
              详情
            </button>
            <button
              ref={fullscreenTriggerRef}
              type="button"
              className="wb-toolbar-btn wb-card-fullscreen-btn nodrag nopan"
              data-card-fullscreen=""
              aria-label="全屏查看"
              onClick={event => {
                event.stopPropagation();
                setFullscreenRoot(event.currentTarget.getRootNode() as ShadowRoot | Document);
                setFullscreen(true);
              }}
            >
              全屏
            </button>
            <button
              type="button"
              className="wb-icon-btn nodrag"
              aria-expanded={!collapsed}
              aria-label={collapsed ? '展开节点' : '折叠节点'}
              title={collapsed ? '展开节点' : '折叠节点'}
              onClick={(event) => {
                event.stopPropagation();
                toggleCollapse(id);
              }}
            >
              <Icon name={collapsed ? 'chevron-right' : 'chevron-down'} />
            </button>
          </div>
          {collapsed ? null : (
            <div className="wb-node-body">
              {data.revisionInvarianceCheck ? (
                <RevisionInvarianceBanner nodeId={id} check={data.revisionInvarianceCheck} variant="compact" />
              ) : null}
              {data.branchContext !== '' ? (
                <div className="wb-branch-context" data-branch-context="">
                  <Icon name="chevron-right" size={11} />
                  <span><MentionText text={data.branchContext} /></span>
                </div>
              ) : null}
              {example ? <div className="wb-question wb-question--lead">{question}</div> : data.record ? (
                <EvidenceSpecimen record={data.record} variant="compact" answerNodeId={id} />
              ) : evidence !== null ? (
                <div className="wb-finding" data-evidence-finding-title="">
                  {finding}
                </div>
              ) : (
                <div className="wb-question wb-question--lead">{question || finding}</div>
              )}
              {!example && evidence !== null && question !== '' ? (
                <div className="wb-question" data-node-question="">{question}</div>
              ) : null}
              {response !== '' ? (
                <div className="wb-response" data-node-response="">
                  <MentionText text={response} />
                  {!archived && !readOnly ? (
                    <div className="wb-reply-quick-actions nodrag nopan" onClick={(event) => event.stopPropagation()}>
                      <button
                        type="button"
                        className="wb-toolbar-btn"
                        data-wait-what-trigger={id}
                        disabled={waitWhatBusy}
                        title="在原会话原地用白话讲清生词，不新建节点也不写盘（/wait-what）"
                        onClick={() => {
                          if (waitWhatBusy) return;
                          setWaitWhatBusy(true);
                          const wb = useWorkbench.getState();
                          const wsId = wb.phytoryWorkspaceId
                            || (wb.projectId ? inheritedCanvasWorkspace(wb.projectId, [id], wb.nodes) : null);
                          void requestWaitWhat({
                            workspaceId: wsId,
                            query: question || response.slice(0, 120),
                            contextText: `${question}\n${response}`,
                            learningTrackSlug: data.learningTrackSlug ?? null,
                          })
                            .then((res) => {
                              wb.updateNodeData(id, { waitWhatResult: res }, false);
                            })
                            .catch((error) => {
                              notify('error', error instanceof Error ? error.message : '白话解释失败');
                            })
                            .finally(() => setWaitWhatBusy(false));
                        }}
                      >
                        {waitWhatBusy ? '解释中…' : '白话解释 /wait-what'}
                      </button>
                      <button
                        type="button"
                        className="wb-toolbar-btn"
                        data-handoff-trigger={id}
                        disabled={handoffBusy}
                        title="生成脱敏便携交接包，支持拉起 Fresh 会话续跑或导出 Markdown（/handoff）"
                        onClick={() => {
                          if (handoffBusy) return;
                          setHandoffBusy(true);
                          const wb = useWorkbench.getState();
                          const wsId = wb.phytoryWorkspaceId
                            || (wb.projectId ? inheritedCanvasWorkspace(wb.projectId, [id], wb.nodes) : null);
                          void createHandoffPacketApi({
                            workspaceId: wsId,
                            sourceNodeId: id,
                            sourceSessionId: data.dshSessionId ?? data.researchSessionId ?? null,
                            title: `交接：${(question || data.summary || '当前会话').slice(0, 48)}`,
                            summary: response.slice(0, 600),
                            currentState: [question ? `原问题：${question.slice(0, 120)}` : '当前节点已完成本轮讨论'],
                            nextSteps: ['在干净的 Fresh 窗口对照上下文指针继续下一步'],
                            pointers: [
                              { label: '来源思维节点', ref: id, kind: 'node' },
                              ...(wsId ? [{ label: '工作区百科索引', ref: '.phytory/wiki/index.md', kind: 'wiki' as const }] : []),
                            ],
                            suggestedSkills: [{ skill: 'ask-phytory', reason: '进入干净窗口后按阶段选择下一步入口' }],
                          })
                            .then((res) => {
                              wb.updateNodeData(id, {
                                handoffPacket: res.packet,
                                handoffMarkdown: res.markdown,
                              }, false);
                              notify('success', `已生成脱敏交接包（${res.relativePath ?? res.exportPath}）。`);
                            })
                            .catch((error) => {
                              notify('error', error instanceof Error ? error.message : '生成交接包失败');
                            })
                            .finally(() => setHandoffBusy(false));
                        }}
                      >
                        {handoffBusy ? '生成中…' : '交接续跑 /handoff'}
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {data.waitWhatResult ? (
                <WaitWhatInlineBox
                  nodeId={id}
                  result={data.waitWhatResult}
                  contextText={`${question}\n${response}`}
                  workspaceId={useWorkbench.getState().phytoryWorkspaceId}
                  learningTrackSlug={data.learningTrackSlug ?? null}
                  onClose={() => useWorkbench.getState().updateNodeData(id, { waitWhatResult: undefined }, false)}
                />
              ) : null}
              {data.handoffPacket ? (
                <HandoffPanel
                  nodeId={id}
                  packet={data.handoffPacket}
                  markdown={data.handoffMarkdown}
                  workspaceId={useWorkbench.getState().phytoryWorkspaceId}
                  onClose={() => useWorkbench.getState().updateNodeData(id, { handoffPacket: undefined, handoffMarkdown: undefined }, false)}
                />
              ) : null}
              {Array.isArray(data.phytoryRouteCards) && data.phytoryRouteCards.length > 0 ? (
                data.phytoryRouteCards.map((routeCard, idx) => (
                  <PhytoryRouterCard key={`${id}:route:${idx}`} nodeId={id} card={routeCard} variant="compact" />
                ))
              ) : null}
              {effectiveQaRounds.length > 0 ? (
                <InlineSessionQaCard
                  nodeId={id}
                  rounds={effectiveQaRounds}
                  onSubmitAnswer={async (key, callId, answers) => {
                    const activeRound = effectiveQaRounds.find((r) => r.callId === callId);
                    const adopted = activeRound
                      ? collectAdoptedDomainProposals(activeRound.questions, answers)
                      : [];
                    if (adopted.length > 0 && effectiveWorkspaceId) {
                      let nextReceipts = [...domainReceipts];
                      for (const proposal of adopted) {
                        try {
                          const res = await applyDomainDocProposalApi(effectiveWorkspaceId, proposal, {
                            nodeId: id,
                            sessionId: data.dshSessionId ?? liveQaState?.sessionId,
                          });
                          nextReceipts = mergeDomainReceipts(nextReceipts, [res.receipt]);
                          updateNodeData(id, { domainDocReceipts: nextReceipts, domainDocConflict: null }, false);
                        } catch (error) {
                          if (error instanceof DomainDocConflictError) {
                            pendingQaAnswersRef.current = { key, callId, answers };
                            updateNodeData(
                              id,
                              {
                                domainDocReceipts: nextReceipts,
                                domainDocConflict: {
                                  proposal,
                                  conflicts: error.conflicts,
                                  requiresAuthorization: error.requiresAuthorization,
                                  roundKey: key,
                                  callId,
                                  message: error.message,
                                },
                              },
                              false,
                            );
                            notify('error', error.message);
                            return;
                          }
                          throw error;
                        }
                      }
                    }
                    await answerLiveSessionQuestion(id, key, callId, answers);
                  }}
                  onCancelQuestion={(key, callId) => cancelLiveSessionQuestion(id, key, callId)}
                />
              ) : null}
              <DomainModelReceiptStrip
                nodeId={id}
                workspaceId={effectiveWorkspaceId}
                receipts={domainReceipts}
                conflict={domainConflict}
                onUndoReceipt={async (receiptId) => {
                  if (!effectiveWorkspaceId) return;
                  await undoDomainDocReceiptApi(effectiveWorkspaceId, receiptId);
                  updateNodeData(id, { domainDocReceipts: markDomainReceiptUndone(domainReceipts, receiptId) }, false);
                  notify('info', '已一键撤回该次领域模型写入');
                }}
                onAuthorizeConflict={async (mode) => {
                  if (!effectiveWorkspaceId || !domainConflict) return;
                  const res = await applyDomainDocProposalApi(effectiveWorkspaceId, domainConflict.proposal, {
                    ...(mode === 'authorizeRevision' ? { authorizeRevision: true } : { authorizeSupersede: true }),
                    nodeId: id,
                    sessionId: data.dshSessionId ?? liveQaState?.sessionId,
                  });
                  const nextReceipts = mergeDomainReceipts(domainReceipts, [res.receipt]);
                  updateNodeData(id, { domainDocReceipts: nextReceipts, domainDocConflict: null }, false);
                  notify('success', `已按授权落盘：${res.receipt.summary}`);
                  const pending = pendingQaAnswersRef.current;
                  pendingQaAnswersRef.current = null;
                  if (pending && liveQaState?.rounds.some((r) => r.callId === pending.callId && r.answerable)) {
                    await answerLiveSessionQuestion(id, pending.key, pending.callId, pending.answers);
                  }
                }}
                onDismissConflict={() => {
                  pendingQaAnswersRef.current = null;
                  updateNodeData(id, { domainDocConflict: null }, false);
                }}
              />
              {data.sandboxPin ? (
                <OfflineSandboxViewer
                  mode={data.sandboxPin.mode}
                  title={data.sandboxPin.title}
                  reportId={data.sandboxPin.reportId}
                  workspaceId={effectiveWorkspaceId}
                  relativePath={data.sandboxPin.relativePath}
                  assembledHtml={data.sandboxPin.assembledHtml}
                  bridgeNonce={data.sandboxPin.bridgeNonce}
                  variant="pinned"
                  onOpenInDrawer={() => {
                    const targetId = data.sandboxPin?.sourceNodeId ?? id;
                    useWorkbench.getState().select(targetId);
                    window.dispatchEvent(new CustomEvent('wb-open-drawer', { detail: { nodeId: targetId, tab: 'audit' } }));
                  }}
                  onSelectCandidate={(message) => {
                    const targetId = data.sandboxPin?.sourceNodeId ?? id;
                    const wb = useWorkbench.getState();
                    const sourceNode = wb.nodes.find((n) => n.id === targetId);
                    if (sourceNode?.data.archAudit) {
                      wb.updateNodeData(
                        targetId,
                        { archAudit: applySelectedAuditCandidate(sourceNode.data.archAudit, message) },
                        false,
                      );
                      wb.select(targetId);
                      wb.focusNode(targetId);
                      notify('info', `已从钉选报告选定候选项「${message.title}」，在触发节点展开深化讨论`);
                    }
                  }}
                />
              ) : null}
              {!data.sandboxPin && shouldShowArchAuditPanel(data) ? (
                <ArchAuditPanel
                  nodeId={id}
                  workspaceId={effectiveWorkspaceId}
                  archAudit={data.archAudit}
                  variant="compact"
                  onOpenDrawer={() => {
                    useWorkbench.getState().select(id);
                    window.dispatchEvent(new CustomEvent('wb-open-drawer', { detail: { nodeId: id, tab: 'audit' } }));
                  }}
                />
              ) : null}
              <PhaseBoundaryBar
                nodeId={id}
                tokens={data.tokenCount}
                visible={showPhaseBoundary}
              />
              {data.writingTrilogy ? <PhytoryWritingPanel nodeId={id} data={data} /> : null}
              <PaperDraftIsolationGateBanner nodeId={id} data={data} />
              <DraftPerspectiveForkBar nodeId={id} data={data} variant="compact" />
              {standaloneArtifacts.length > 0 ? (
                <ArtifactPathChips sourceNodeId={id} artifacts={standaloneArtifacts} variant="compact" />
              ) : null}
              {usedSummary.caption ? (
                <p className="wb-context-caption contextCaption" data-context-anchor="used">{usedSummary.caption}</p>
              ) : null}
              <FrozenTableCitationsView value={submissionSnapshot} />
              {Array.isArray(data.literatureAudits) && data.literatureAudits.length > 0 ? (
                <LiteratureAuditList
                  nodeId={id}
                  audits={data.literatureAudits}
                  variant="compact"
                  onOpenDrawer={() => {
                    useWorkbench.getState().select(id);
                    window.dispatchEvent(new CustomEvent('wb-open-drawer', {
                      detail: { nodeId: id, tab: 'literature' },
                    }));
                  }}
                  onOpenFullscreen={() => {
                    const rootNode = fullscreenTriggerRef.current?.getRootNode();
                    setFullscreenRoot((rootNode instanceof ShadowRoot || rootNode instanceof Document) ? rootNode : document);
                    setFullscreen(true);
                  }}
                />
              ) : null}
              {Array.isArray(data.paperReviews) && data.paperReviews.length > 0 ? (
                <PeerReviewChecklistList
                  nodeId={id}
                  reviews={data.paperReviews}
                  variant="compact"
                  onOpenDrawer={() => {
                    useWorkbench.getState().select(id);
                    window.dispatchEvent(new CustomEvent('wb-open-drawer', {
                      detail: { nodeId: id, tab: 'review' },
                    }));
                  }}
                  onOpenFullscreen={() => {
                    const rootNode = fullscreenTriggerRef.current?.getRootNode();
                    setFullscreenRoot((rootNode instanceof ShadowRoot || rootNode instanceof Document) ? rootNode : document);
                    setFullscreen(true);
                  }}
                />
              ) : null}
              {Array.isArray(data.analysisCharts) && data.analysisCharts.length > 0 ? (
                <AnalysisChartSummaryBar
                  nodeId={id}
                  charts={data.analysisCharts}
                  onOpenDrawer={() => {
                    useWorkbench.getState().select(id);
                    window.dispatchEvent(new CustomEvent('wb-open-drawer', {
                      detail: { nodeId: id, tab: 'charts' },
                    }));
                  }}
                  onOpenFullscreen={() => {
                    const rootNode = fullscreenTriggerRef.current?.getRootNode();
                    setFullscreenRoot((rootNode instanceof ShadowRoot || rootNode instanceof Document) ? rootNode : document);
                    setFullscreen(true);
                  }}
                />
              ) : null}
              {expanded && example ? (() => {
                const signalPanel = getDomainCanvasExamples().find((entry) => entry.id === example.id)?.signalPanel?.(example.step) ?? null;
                return signalPanel ? <ResearchCanvasExamplePanel nodeId={id} panel={signalPanel} /> : null;
              })() : null}
              {expanded ? <ResearchCanvasSourceReturns nodeId={id} /> : null}
              {expanded && data.response !== '' ? <ResearchAnswerExcerpt sourceNodeId={id} response={data.response} /> : null}
              {expanded && data.record ? <ResearchFigureExcerpt sourceNodeId={id} /> : null}
              {expanded ? <ResearchSubmissionSnapshotView value={submissionSnapshot} /> : null}
              {!data.record && data.summary !== '' && data.dshTurnState !== 'running' ? (
                <div className="wb-takeaway" data-node-takeaway="">
                  {badge !== undefined ? <span className="wb-takeaway-glyph" aria-hidden="true"><Icon name={badge.icon} size={13} /></span> : null}
                  <span>{data.summary}</span>
                </div>
              ) : null}
              {data.dshTurnState === 'running' ? (
                <div
                  role="status"
                  className="wb-dsh-running-hint nodrag nopan"
                  data-dsh-running-hint=""
                  style={{ margin: '6px 0 4px', padding: '5px 8px', borderRadius: 7, background: '#f5f3ff', border: '1px solid #e9d5ff', color: '#5b21b6', fontSize: 12, lineHeight: 1.4, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
                >
                  <span style={{ minWidth: 0, flex: 1 }}>{data.summary || '正在调用模型与工具，请稍候…'}</span>
                  {!readOnly && data.dshSessionId ? (
                    <button
                      type="button"
                      className="wb-toolbar-btn wb-toolbar-btn--danger"
                      data-dsh-cancel-btn=""
                      style={{ flexShrink: 0, height: 22, padding: '0 7px', fontSize: 11 }}
                      onClick={event => {
                        event.stopPropagation();
                        void cancelDshTurn(id).then(res => {
                          if (res.ok) notify('info', '已发送停止生成请求');
                          else notify('error', res.error || '停止生成失败');
                        });
                      }}
                    >
                      停止
                    </button>
                  ) : null}
                </div>
              ) : null}
              {data.dshTurnState === 'waiting' ? (
                <div className="wb-turn-inline-status is-waiting nodrag nopan">
                  <span>Agent 正在等待你确认或补充</span>
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-toolbar-btn--primary"
                    onClick={event => {
                      event.stopPropagation();
                      useWorkbench.getState().select(id);
                      if (data.dshSessionId) openDshSession(data.dshSessionId);
                      else window.dispatchEvent(new CustomEvent('wb-open-drawer', { detail: { nodeId: id, tab: 'execution' } }));
                    }}
                  >
                    立即处理
                  </button>
                </div>
              ) : null}
              {data.dshTurnState === 'error' ? (
                <div className="wb-dsh-error-panel nodrag nopan" data-dsh-error-panel="" style={{ margin: '6px 0', padding: '8px 10px', borderRadius: 8, background: '#fef2f2', border: '1px solid #fecaca' }}>
                  <p role="alert" style={{ margin: '0 0 6px', color: '#991b1b', fontSize: 12, lineHeight: 1.45, wordBreak: 'break-word' }}>
                    {data.dshTurnError || '执行异常结束'}
                  </p>
                  {!readOnly && !archived ? (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {data.dshSessionId ? (
                        <>
                          <button
                            type="button"
                            className="wb-toolbar-btn wb-toolbar-btn--primary"
                            data-dsh-resume-btn=""
                            title="沿用当前会话已完成的工具调用与中间产物继续生成结论"
                            onClick={event => {
                              event.stopPropagation();
                              void sendDshTurn(
                                id,
                                '请基于当前会话已完成的工具调用与中间结果直接继续并给出完整结论，不要重复已经成功的耗时步骤。',
                                {
                                  preset: data.dshPreset,
                                  model: data.dshModel,
                                  resumeSessionId: data.dshSessionId,
                                  preserveQuestion: true,
                                },
                              ).catch(caught => notify('error', caught instanceof Error ? caught.message : String(caught)));
                            }}
                          >
                            继续当前会话
                          </button>
                          <button
                            type="button"
                            className="wb-toolbar-btn"
                            data-dsh-sync-btn=""
                            onClick={event => {
                              event.stopPropagation();
                              void syncDshTurnFromSession(id)
                                .then(status => {
                                  if (status === 'completed') notify('success', '已从 dsh 会话同步最新完成结果');
                                  else if (status === 'running') notify('info', 'dsh 会话仍在运行中，已刷新最新进度');
                                  else if (status === 'missing') notify('error', '未在 dsh 会话日志中找到对应回合');
                                })
                                .catch(caught => notify('error', caught instanceof Error ? caught.message : String(caught)));
                            }}
                          >
                            同步会话结果
                          </button>
                        </>
                      ) : null}
                      <button
                        type="button"
                        className={`wb-toolbar-btn${data.dshSessionId ? '' : ' wb-toolbar-btn--primary'}`}
                        data-dsh-retry-btn=""
                        onClick={event => {
                          event.stopPropagation();
                          void sendDshTurn(id, data.question, { preset: data.dshPreset, model: data.dshModel })
                            .catch(caught => notify('error', caught instanceof Error ? caught.message : String(caught)));
                        }}
                      >
                        {data.dshSessionId ? '重开新会话' : '重试'}
                      </button>
                      <button
                        type="button"
                        className="wb-toolbar-btn"
                        data-dsh-edit-retry-btn=""
                        onClick={event => {
                          event.stopPropagation();
                          reopenFailedDshDraft(id);
                        }}
                      >
                        编辑 / 换模型
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {!readOnly && !archived && (
                data.dshTurnState === 'running'
                || data.dshTurnState === 'waiting'
                || data.response
                || data.canvasAnswer
                || data.dshTurnState === 'completed'
              ) ? (
                <button
                  type="button"
                  className="wb-compact-composer nodrag nopan"
                  data-prototype-follow-up-bar={id}
                  data-queued-follow-up-trigger={data.dshTurnState === 'running' || data.dshTurnState === 'waiting' ? id : undefined}
                  data-followup-drop={id}
                  data-citation-input={id}
                  onClick={event => {
                    event.stopPropagation();
                    try { openBranchDraft(id); }
                    catch (error) { notify('error', error instanceof Error ? error.message : String(error)); }
                  }}
                >
                  {data.dshTurnState === 'running' || data.dshTurnState === 'waiting' ? '排队追问…' : '继续追问…'}
                </button>
              ) : null}
              {data.researchPending === true && data.dshTurnState !== 'running' && tier === 'work' ? (
                <div className="wb-request-handoff nodrag" data-request-handoff="">
                  {repairable && identityIssues.length > 0 ? <>
                    <p role="alert" className="wb-index-warning" data-request-identity-error="">{identityIssues.join(' ')}</p>
                    <button type="button" className="wb-toolbar-btn" data-request-reselect="" onClick={() => compose({})}>重新选择实体，另存草稿</button>
                  </> : null}
                  {data.researchDelivery === 'sent' && data.researchSessionId !== undefined ? (
                    <>
                      <button
                        type="button"
                        className="wb-toolbar-btn"
                        onClick={() => {
                          if (!openDshSession(data.researchSessionId as string)) {
                            notify('error', '没有找到那个 dsh 会话；它可能已关闭。');
                          }
                        }}
                        data-request-open-session=""
                      >
                        <Icon name="book" />打开 dsh 会话
                      </button>
                      {turnsAhead ? (
                        <button
                          type="button"
                          className="wb-toolbar-btn"
                          disabled={importing}
                          onClick={() => {
                            setImporting(true);
                            void importSessionById(data.researchSessionId as string)
                              .then((result) => {
                                if (result === null) {
                                  notify('error', '读取会话日志失败；回答仍在 dsh 会话里。');
                                  return;
                                }
                                if (result.latestNodeId !== null) linkRequestAnswer(id, result.latestNodeId);
                                notify('success', result.evidence > 0
                                  ? `已导入 ${result.added} 个回合、${result.evidence} 条证据记录。`
                                  : `已导入 ${result.added} 个回合；其中没有证据记录，只是会话文本。`);
                              })
                              .finally(() => setImporting(false));
                          }}
                          data-request-import=""
                        >
                          <Icon name="file" />{importing ? '导入中…' : '导入回合'}
                        </button>
                      ) : null}
                      {answerImported ? (
                        <button
                          type="button"
                          className="wb-toolbar-btn"
                          onClick={() => focusNode(data.answeredByNodeId as string)}
                          data-request-answer-node=""
                        >
                          <Icon name="fit" />查看回答节点
                        </button>
                      ) : null}
                    </>
                  ) : (
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      onClick={() => { void retrySend(); }}
                      disabled={readOnly || retrying || data.researchDelivery === 'pending' || data.researchDelivery === 'unknown' || identityIssues.length > 0}
                      data-request-retry=""
                    >
                      <Icon name="refresh" />{retrying ? '发送中…' : '重试发送'}
                    </button>
                  )}
                  {data.researchDelivery === 'unknown' && sessionId ? <button type="button" className="wb-toolbar-btn" data-request-check-target="" onClick={() => openDshSession(sessionId)}>打开原目标会话核对</button> : null}
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    onClick={() => {
                      void writeClipboardText(question)
                        .then(() => notify('success', '问题已复制。'))
                        .catch(() => notify('error', '复制失败；请手动选择问题文本。'));
                    }}
                    data-request-copy=""
                  >
                    <Icon name="copy-clipboard" />复制问题
                  </button>
                  <span className="wb-request-note">
                    {data.researchDelivery !== 'sent'
                      ? data.researchDelivery === 'unknown' ? '可能已执行；请先打开原目标会话核对，禁止自动重试。' : data.researchDelivery === 'pending' ? '正在等待回执；请勿重复发送。' : '尚未收到 dsh 接收回执。'
                      : turnsAhead
                        ? 'dsh 会话里已有未导入的回合；导入后才会出现证据节点。'
                        : (answerImported ? '回答已导入画布。' : '证据要等 dsh 回答并校验后才出现。')}
                  </span>
                </div>
              ) : null}
              {!readOnly && !archived && (data.dshTurnState === 'completed' || Boolean(data.response) || Boolean(data.domainDocReceipts?.length)) ? (
                <SessionToSpecInlineTrigger
                  nodeId={id}
                  question={data.question}
                  summary={data.summary}
                  response={data.response}
                  readOnly={readOnly}
                />
              ) : null}
              <div className="wb-node-foot">
                {!example && evidence !== null ? <EvidenceChip evidence={evidence} onOpen={openEvidence} /> : null}
                {data.topic !== '' ? <span className="wb-topic">{data.topic}</span> : null}
                {data.highlightCount > 0 ? <span className="wb-highlights">{data.highlightCount} 高亮</span> : null}
                {data.importSource ? <span className="wb-imported">导入</span> : null}
                {data.hypothesisId === undefined ? null : (
                  <button
                    type="button"
                    className="wb-link-btn nodrag"
                    title="在假设账本中打开这条假设"
                    data-node-hypothesis-link={data.hypothesisId}
                    onClick={(event) => {
                      event.stopPropagation();
                      openHypothesis(data.hypothesisId as string);
                    }}
                  >
                    来自 {data.hypothesisId}
                  </button>
                )}
              </div>
            </div>
          )}
          <ResearchCanvasQuestions nodeId={id} />
        </>
      )}
      <CardFullscreenModal
        open={fullscreen}
        title={question || finding || KIND_LABEL.thought}
        root={fullscreenRoot}
        returnFocusTo={fullscreenTriggerRef.current}
        onClose={() => setFullscreen(false)}
      >
        <div className="wb-node-body">
          {data.revisionInvarianceCheck ? (
            <RevisionInvarianceBanner nodeId={id} check={data.revisionInvarianceCheck} variant="fullscreen" />
          ) : null}
          {question ? <div className="wb-question wb-question--lead">{question}</div> : null}
          {data.response ? (
            <div className="wb-drawer-markdown" data-fullscreen-markdown-response="">
              <SafeMarkdownView text={data.response} />
            </div>
          ) : null}
          <DraftPerspectiveForkBar nodeId={id} data={data} variant="drawer" />
          {standaloneArtifacts.length > 0 ? (
            <ArtifactPathChips sourceNodeId={id} artifacts={standaloneArtifacts} variant="drawer" />
          ) : null}
          {data.response !== '' ? <ResearchAnswerExcerpt sourceNodeId={id} response={data.response} /> : null}
          {Array.isArray(data.literatureAudits) && data.literatureAudits.length > 0 ? (
            <LiteratureAuditList nodeId={id} audits={data.literatureAudits} variant="fullscreen" />
          ) : null}
          {Array.isArray(data.paperReviews) && data.paperReviews.length > 0 ? (
            <PeerReviewChecklistList nodeId={id} reviews={data.paperReviews} variant="fullscreen" />
          ) : null}
          {Array.isArray(data.analysisCharts) && data.analysisCharts.length > 0 ? (
            <AnalysisChartList ownerId={`${id}:fullscreen`} nodeId={id} charts={data.analysisCharts} variant="fullscreen" />
          ) : null}
          {data.record ? <EvidenceSpecimen record={data.record} variant="compact" answerNodeId={id} /> : null}
        </div>
      </CardFullscreenModal>
    </div>
  );
}
