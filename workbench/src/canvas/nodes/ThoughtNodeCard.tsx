import { writeClipboardText } from '../../lib/browser-compat.ts';
import { NodePorts } from '../NodePorts.tsx';
import { useRequestConfirmation } from '../../evidence/RequestConfirmation.tsx';
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { nodeFinding, stripMarkdown, type WorkbenchNodeData } from '../../lib/model.ts';
import { openDshSession } from '../../lib/host-bridge.ts';
import { deliveryMessage, handOffQuestion } from '../../lib/request-handoff.ts';
import { useZoomTier } from '../../lib/use-zoom-tier.ts';
import { useWorkbench } from '../../store.ts';
import { EvidenceChip } from '../EvidenceChip.tsx';
import { EvidenceSpecimen } from '../../evidence/EvidenceSpecimen.tsx';
import { MentionText } from '../MentionText.tsx';
import { ZoomText } from '../ZoomText.tsx';
import { Icon } from '../icons.tsx';
import { KIND_LABEL, TYPE_BADGE, VALIDATION_LABEL, statusTitle } from '../node-meta.ts';
import type { WorkbenchCardProps } from '../types.ts';
import { researchQuestionIdentityIssues } from '../../lib/research-identity.ts';
import { useCanvasDraftComposer } from '../canvas-draft-actions.tsx';
import { ConsultationDetails } from '../ResearchConsultationPanel.tsx';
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
import { sessionCardLayoutState } from '../../lib/canvas-card-layout.ts';
import { CardFullscreenModal } from '../CardFullscreenModal.tsx';
import { AnalysisChartList } from '../../figures/AnalysisChartSurface.tsx';
import { AnalysisChartSummaryBar } from '../../figures/AnalysisChartSummaryBar.tsx';
import { LiteratureAuditList, PeerReviewChecklistList } from '../../academic/AcademicCardSurface.tsx';
import { AskHlGuidanceBar } from '../../academic/AskHlGuidanceBar.tsx';
import { ArtifactPathChips } from '../../academic/ArtifactPathChips.tsx';
import { DraftPerspectiveForkBar } from '../../academic/DraftPerspectiveForkBar.tsx';
import { RevisionInvarianceBanner } from '../../academic/RevisionInvarianceBanner.tsx';
import { filterStandaloneAcademicArtifacts } from '../../lib/academic/contracts.ts';
import { cancelDshTurn, reopenFailedDshDraft, sendDshTurn, syncDshTurnFromSession } from '../../lib/dsh-canvas-session.ts';
import { SafeMarkdownView } from '../materials/SafeMarkdownView.tsx';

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
  const markRequestDelivery = useWorkbench((state) => state.markRequestDelivery);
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
  const notify = useWorkbench((state) => state.notify);
  const [retrying, setRetrying] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenRoot, setFullscreenRoot] = useState<ShadowRoot | Document | null>(null);
  const fullscreenTriggerRef = useRef<HTMLButtonElement | null>(null);
  const retryLock = useRef(false);
  const { confirmRequest, requestDialog } = useRequestConfirmation();
  const compose = useCanvasDraftComposer();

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
  const consultation = data.researchConsultation?.receipt.result;
  const consultationLabel = consultation ? '咨询答复 · 未执行方案'
    : data.consultationRecordInvalid ? '咨询记录无法核对 · 不是科学证据' : null;
  const title = example ? '示例演练 · 预设回复，不是科学证据' : consultationLabel ?? statusTitle(validation, evidence?.fixture ?? false, evidence?.staleness);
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
    if (retryLock.current || data.researchDelivery === 'pending' || data.researchDelivery === 'unknown' || question.trim() === '') return;
    if (identityIssues.length) { notify('error', identityIssues.join('\n')); return; }
    retryLock.current = true;
    try {
      const target = await confirmRequest({ question,
        datasetVersion: data.record?.datasetVersion ?? null,
        consequence: '使用现有浏览器请求节点。收到明确回执前不声称已送达；不会自动重试。' });
      if (target === null) return;
      setRetrying(true);
      markRequestDelivery(id, 'pending', target.kind === 'session' ? target.session.id : null);
      const result = await handOffQuestion(question, target);
      markRequestDelivery(id, result.delivery, result.sessionId);
      notify(result.delivery === 'sent' ? 'success' : 'info', deliveryMessage(result));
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
      data-research-consultation-node={data.researchConsultation ? id : undefined}
      data-node-tier={tier}
      data-node-collapsed={collapsed ? 'true' : 'false'}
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
      aria-label={`${consultationLabel ?? KIND_LABEL.thought}：${finding}`}
      aria-current={selected ? 'true' : undefined}
      onKeyDown={onKeyDown}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).closest('button,input,textarea,a,.nodrag')) return;
        focusNode(id);
      }}
      title={title || undefined}
    >
      {requestDialog}
      {handles}
      {tier === 'glyph' ? (
        <div className="wb-glyph drag-handle" data-glyph-node="">
          <span
            className={`wb-seal ${badge?.className ?? 'is-insight'}${stale ? ' is-stale' : ''}${data.researchPending ? ' is-pending' : ''}`}
            data-map-seal={data.summaryType ?? 'insight'}
            aria-hidden="true"
          >
            {data.isEvaluator ? '◉' : badge?.glyph ?? (data.summary || response ? '✦' : '·')}
          </span>
        </div>
      ) : tier === 'map' ? (
        <div className="wb-plaque drag-handle">
          {badge !== undefined ? (
            <span className={`wb-type-badge ${badge.className}`} data-map-badge={badge.label} title={badge.label} aria-hidden="true">
              {badge.glyph}
            </span>
          ) : null}
          <div className="wb-plaque-question">{consultation ? consultationLabel : question || finding}</div>
          <div className="wb-plaque-takeaway">
            <ZoomText topic={data.topic} summary={finding} fallback={response} />
          </div>
          <div className="wb-plaque-status">
            {consultationLabel ? <span className="wb-pill wb-pill--material">{consultation ? '未经科学校验' : consultationLabel}</span> : null}
            <ValidationBadge state={validation} />
            {data.canvasAnswerLive && data.dshTurnState !== 'running' ? <span className="wb-pill wb-pill--pending">回答生成中</span> : null}
            {pendingLabel === null ? null : <span className="wb-pill wb-pill--pending">{pendingLabel}</span>}
            {stale ? <span className="wb-pill wb-pill--stale">stale</span> : null}
            {example ? <span className="wb-pill wb-pill--fixture">示例</span> : evidence !== null ? <EvidenceChip evidence={evidence} compact onOpen={openEvidence} /> : null}
          </div>
        </div>
      ) : (
        <>
          <div className="wb-node-head drag-handle">
            <span className="wb-node-mark" data-tone={consultation ? 'workflow' : 'research'} aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                {example ? (
                  <>
                    <rect x="9" y="3.5" width="6" height="5" rx="1.2" />
                    <rect x="3.5" y="15.5" width="6" height="5" rx="1.2" />
                    <rect x="14.5" y="15.5" width="6" height="5" rx="1.2" />
                    <path d="M12 8.5v3.5M6.5 15.5v-1.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v1.5" />
                  </>
                ) : (
                  <path d="M6 4.5h12a3.5 3.5 0 0 1 3.5 3.5v6.5A3.5 3.5 0 0 1 18 18h-5.8L7.5 21v-3H6a3.5 3.5 0 0 1-3.5-3.5V8A3.5 3.5 0 0 1 6 4.5Z" />
                )}
              </svg>
            </span>
            <span className="wb-node-kind">
              {consultationLabel ?? (data.importTurn ? `第 ${data.importTurn} 轮` : data.isRoot ? '第 1 轮' : example ? '第 1 轮' : KIND_LABEL.thought)}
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
            {badge !== undefined ? <span className={`wb-type-chip ${badge.className}`}>{badge.glyph} {badge.label}</span> : null}
            <span className="wb-spacer" />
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
              {example ? <div className="wb-question wb-question--lead">{question}</div> : consultation ? <>
                <p className="wb-consultation-summary" data-node-response="" data-consultation-summary="">{consultation.summary}</p>
                {consultation.limitations.length || consultation.nextSteps.length ? <details className="wb-consultation-details nodrag nopan">
                  <summary>查看局限与后续建议</summary>
                  <ConsultationDetails result={consultation} />
                </details> : null}
              </> : data.record ? (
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
              {!consultation && response !== '' ? (
                <div className="wb-response" data-node-response="">
                  <MentionText text={response} />
                </div>
              ) : null}
              {!consultation && data.response !== '' && data.dshTurnState !== 'running' ? (
                <AskHlGuidanceBar nodeId={id} markdown={data.response} variant="compact" />
              ) : null}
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
              {expanded && !consultation && data.response !== '' ? <ResearchAnswerExcerpt sourceNodeId={id} response={data.response} /> : null}
              {expanded && data.record ? <ResearchFigureExcerpt sourceNodeId={id} /> : null}
              {expanded ? <ResearchSubmissionSnapshotView value={submissionSnapshot} /> : null}
              {!consultation && !data.record && data.summary !== '' && data.dshTurnState !== 'running' ? (
                <div className="wb-takeaway" data-node-takeaway="">
                  {badge !== undefined ? <span className="wb-takeaway-glyph" aria-hidden="true">{badge.glyph}</span> : null}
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
              {!readOnly && !archived && data.dshTurnState !== 'running' && data.dshTurnState !== 'waiting' && (data.response || data.canvasAnswer || data.researchConsultation || data.dshTurnState === 'completed') ? (
                <button
                  type="button"
                  className="wb-compact-composer nodrag nopan"
                  data-prototype-follow-up-bar={id}
                  data-followup-drop={id}
                  data-citation-input={id}
                  onClick={event => {
                    event.stopPropagation();
                    try { openBranchDraft(id); }
                    catch (error) { notify('error', error instanceof Error ? error.message : String(error)); }
                  }}
                >
                  继续追问…
                </button>
              ) : null}
              {data.researchPending === true && tier === 'work' ? (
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
                      disabled={retrying || data.researchDelivery === 'pending' || data.researchDelivery === 'unknown' || identityIssues.length > 0}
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
          {consultation ? (
            <>
              <p className="wb-consultation-summary">{consultation.summary}</p>
              {consultation.limitations.length || consultation.nextSteps.length ? <ConsultationDetails result={consultation} /> : null}
            </>
          ) : data.response ? (
            <>
              <div className="wb-drawer-markdown" data-fullscreen-markdown-response="">
                <SafeMarkdownView text={data.response} />
              </div>
              {data.dshTurnState !== 'running' ? (
                <AskHlGuidanceBar nodeId={id} markdown={data.response} variant="drawer" />
              ) : null}
            </>
          ) : null}
          <DraftPerspectiveForkBar nodeId={id} data={data} variant="drawer" />
          {standaloneArtifacts.length > 0 ? (
            <ArtifactPathChips sourceNodeId={id} artifacts={standaloneArtifacts} variant="drawer" />
          ) : null}
          {!consultation && data.response !== '' ? <ResearchAnswerExcerpt sourceNodeId={id} response={data.response} /> : null}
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
