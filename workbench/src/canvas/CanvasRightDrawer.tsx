import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useWorkbench } from '../store.ts';
import { InspectorPanel } from '../evidence/InspectorPanel.tsx';
import { CanvasExecutionPanel } from './CanvasExecutionPanel.tsx';
import { EvidenceSpecimen } from '../evidence/EvidenceSpecimen.tsx';
import { AnalysisChartList } from '../figures/AnalysisChartSurface.tsx';
import { AnalysisChartSummaryBar } from '../figures/AnalysisChartSummaryBar.tsx';
import {
  analysisChartStableKey,
  analysisChartTitle,
  extractChartsToCanvasViewer,
  extractSingleChartToCanvasNode,
  findChartViewerNode,
  findSingleChartExcerptNode,
  readAnswerChartExcerpt,
} from '../lib/figures/chart-node-projection.ts';
import { LiteratureAuditList, PeerReviewChecklistList } from '../academic/AcademicCardSurface.tsx';
import { ArtifactPathChips } from '../academic/ArtifactPathChips.tsx';
import { DraftPerspectiveForkBar } from '../academic/DraftPerspectiveForkBar.tsx';
import { RevisionInvarianceBanner } from '../academic/RevisionInvarianceBanner.tsx';
import { SafeMarkdownView } from './materials/SafeMarkdownView.tsx';
import { filterStandaloneAcademicArtifacts } from '../lib/academic/contracts.ts';
import { openDshSession } from '../lib/host-bridge.ts';
import {
  cancelDshTurn,
  getLiveSessionQaState,
  getRunningTurnTrail,
  subscribeLiveSessionQaState,
  subscribeRunningTurnTrail,
  syncDshTurnFromSession,
} from '../lib/dsh-canvas-session.ts';
import { useCanvasExecutions, executionKey } from '../lib/canvas-execution.ts';
import type { WorkbenchNode } from '../lib/model.ts';
import { PhytoryRouterCard } from './PhytoryRouterCard.tsx';
import { SessionQaDrawerHistory } from './InlineSessionQaCard.tsx';
import { SmartZoneBadge } from './SmartZoneBadge.tsx';
import { ArchAuditPanel } from './ArchAuditPanel.tsx';
import { LearningTrackDrawerPanel } from './LearningTrackDrawerPanel.tsx';
import { DeliveryBriefDrawerPanel } from './PhytoryReviewDeliveryPanel.tsx';
import { OfflineSandboxViewer } from './OfflineSandboxViewer.tsx';
import { applySelectedAuditCandidate, shouldShowArchAuditPanel } from '../lib/phytory-arch-audit-flow.ts';

export type RightDrawerTab = 'content' | 'qa' | 'audit' | 'teach' | 'delivery' | 'charts' | 'literature' | 'review' | 'evidence' | 'execution';

interface DrawerTabAvailability {
  hasQa: boolean;
  hasAudit: boolean;
  hasTeach: boolean;
  hasDelivery: boolean;
  hasCharts: boolean;
  hasLiteratureAudits: boolean;
  hasPaperReviews: boolean;
  hasEvidence: boolean;
  hasExecution: boolean;
}

function resolveDrawerTab(
  requestedTab: RightDrawerTab,
  available: DrawerTabAvailability,
): RightDrawerTab {
  if (requestedTab === 'qa' && available.hasQa) return 'qa';
  if (requestedTab === 'audit' && available.hasAudit) return 'audit';
  if (requestedTab === 'teach' && available.hasTeach) return 'teach';
  if (requestedTab === 'delivery' && available.hasDelivery) return 'delivery';
  if (requestedTab === 'charts' && available.hasCharts) return 'charts';
  if (requestedTab === 'literature' && available.hasLiteratureAudits) return 'literature';
  if (requestedTab === 'review' && available.hasPaperReviews) return 'review';
  if (requestedTab === 'evidence' && available.hasEvidence) return 'evidence';
  if (requestedTab === 'execution' && available.hasExecution) return 'execution';
  if (available.hasDelivery && requestedTab === 'content') return 'delivery';
  if (available.hasTeach && requestedTab === 'content') return 'teach';
  return 'content';
}

export function CanvasRightDrawer({
  node,
  initialTab = 'content',
  width = 380,
  onWidthChange,
  onToggleExpand,
  onClose,
  onReturnRequest,
}: {
  node: WorkbenchNode;
  initialTab?: RightDrawerTab;
  width?: number;
  onWidthChange?: (width: number) => void;
  onToggleExpand?: () => void;
  onClose: () => void;
  onReturnRequest?: (nodeId: string) => void;
}) {
  const expanded = width >= 560;
  const [resizing, setResizing] = useState(false);
  const projectId = useWorkbench(state => state.projectId);
  const nodes = useWorkbench(state => state.nodes);
  const readOnly = useWorkbench(state => state.readOnly);
  const notify = useWorkbench(state => state.notify);
  const focusNode = useWorkbench(state => state.focusNode);
  const select = useWorkbench(state => state.select);
  const views = useCanvasExecutions(state => state.views);
  const isChartExcerptNode = readAnswerChartExcerpt(node.data.researchExcerpt) !== null;
  const linkedViewerNode = !isChartExcerptNode ? findChartViewerNode(nodes, node.id) : undefined;
  const [cancelling, setCancelling] = useState(false);
  const toolTrail = useSyncExternalStore(
    subscribeRunningTurnTrail,
    () => getRunningTurnTrail(node.id),
    () => [],
  );
  const liveQaState = useSyncExternalStore(
    subscribeLiveSessionQaState,
    () => getLiveSessionQaState(node.id),
    () => null,
  );
  const qaRounds = liveQaState?.rounds && liveQaState.rounds.length > 0
    ? liveQaState.rounds
    : (node.data.sessionQaRounds ?? []);
  const hasQa = qaRounds.length > 0;
  const hasAudit = Boolean(node.data.archAudit || node.data.sandboxPin || shouldShowArchAuditPanel(node.data));
  const hasTeach = Boolean(node.data.learningTrack);
  const hasDelivery = Boolean(
    node.data.phytoryPinnedArtifact?.category === 'deliveries'
    || (typeof node.data.phytoryPinnedArtifactPath === 'string' && node.data.phytoryPinnedArtifactPath.includes('/deliveries/'))
    || node.data.workItemProjection?.linkedArtifacts.some((a) => a.category === 'deliveries'),
  );
  const phytoryWorkspaceId = useWorkbench(state => state.phytoryWorkspaceId);
  const effectiveWorkspaceId = phytoryWorkspaceId ?? node.data.questionDraft?.workspaceId ?? null;
  const hasCharts = Array.isArray(node.data.analysisCharts) && node.data.analysisCharts.length > 0;
  const hasLiteratureAudits = Array.isArray(node.data.literatureAudits) && node.data.literatureAudits.length > 0;
  const hasPaperReviews = Array.isArray(node.data.paperReviews) && node.data.paperReviews.length > 0;
  const isNativeDshNode = Boolean(node.data.dshTurnState && node.data.dshTurnState !== 'draft');
  const hasEvidence = Boolean(node.data.record || node.data.validationRecord);
  const hasExecution = Boolean((node.data.questionDraft && !isNativeDshNode) || node.data.canvasExecution);
  const standaloneArtifacts = useMemo(() => filterStandaloneAcademicArtifacts(node.data), [node.data]);
  const view = projectId ? views[executionKey(projectId, node.id)] : undefined;
  const sessionId = node.data.canvasExecution?.sessionId
    ?? node.data.importSessionId
    ?? node.data.researchSessionId
    ?? node.data.dshSessionId;

  const [tab, setTab] = useState<RightDrawerTab>(() => resolveDrawerTab(initialTab, {
    hasQa,
    hasAudit,
    hasTeach,
    hasDelivery,
    hasCharts,
    hasLiteratureAudits,
    hasPaperReviews,
    hasEvidence,
    hasExecution,
  }));

  useEffect(() => {
    setTab(resolveDrawerTab(initialTab, {
      hasQa,
      hasAudit,
      hasTeach,
      hasDelivery,
      hasCharts,
      hasLiteratureAudits,
      hasPaperReviews,
      hasEvidence,
      hasExecution,
    }));
  }, [node.id, initialTab, hasQa, hasAudit, hasTeach, hasDelivery, hasCharts, hasLiteratureAudits, hasPaperReviews, hasEvidence, hasExecution]);

  return (
    <aside
      className={`wb-right-drawer nodrag nopan${expanded ? ' is-expanded' : ''}${resizing ? ' is-resizing' : ''}`}
      data-canvas-right-drawer=""
      data-drawer-node={node.id}
      data-drawer-expanded={expanded ? 'true' : 'false'}
      style={{ flexBasis: width, width }}
      aria-label="节点详情抽屉"
    >
      {onWidthChange ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖拽调整详情抽屉宽度"
          aria-valuemin={340}
          aria-valuemax={960}
          aria-valuenow={Math.round(width)}
          tabIndex={0}
          className="wb-right-drawer-resizer"
          data-drawer-resizer=""
          title="左右拖拽调宽，双击快速切换加宽/标准"
          onDoubleClick={() => onToggleExpand?.()}
          onKeyDown={event => {
            if (event.key === 'ArrowLeft') {
              event.preventDefault();
              onWidthChange(width + 48);
            } else if (event.key === 'ArrowRight') {
              event.preventDefault();
              onWidthChange(width - 48);
            } else if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              onToggleExpand?.();
            }
          }}
          onPointerDown={event => {
            event.preventDefault();
            event.stopPropagation();
            const startX = event.clientX;
            const startWidth = width;
            setResizing(true);
            const onMove = (moveEvent: PointerEvent) => {
              onWidthChange(startWidth + (startX - moveEvent.clientX));
            };
            const onUp = () => {
              setResizing(false);
              window.removeEventListener('pointermove', onMove);
              window.removeEventListener('pointerup', onUp);
              window.removeEventListener('pointercancel', onUp);
            };
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
            window.addEventListener('pointercancel', onUp);
          }}
        />
      ) : null}
      <header className="wb-right-drawer-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <strong>节点详情</strong>
          <SmartZoneBadge tokens={node.data.tokenCount} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {onToggleExpand ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-drawer-expand=""
              aria-expanded={expanded}
              title={expanded ? '收窄至标准抽屉宽度' : '二次拉开抽屉以阅读宽表格与长报告'}
              onClick={onToggleExpand}
            >
              {expanded ? '收窄' : '加宽'}
            </button>
          ) : null}
          {typeof sessionId === 'string' && sessionId ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-drawer-open-dsh=""
              onClick={() => openDshSession(sessionId)}
            >
              在 dsh 打开
            </button>
          ) : null}
          <button
            type="button"
            className="wb-toolbar-btn"
            data-drawer-close=""
            aria-label="关闭节点详情"
            onClick={onClose}
          >
            关闭
          </button>
        </div>
      </header>
      <nav className="wb-right-drawer-tabs" role="tablist" aria-label="详情分区">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'content'}
          className={`wb-right-drawer-tab${tab === 'content' ? ' is-active' : ''}`}
          data-drawer-tab="content"
          onClick={() => setTab('content')}
        >
          完整内容
        </button>
        {hasQa ? (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'qa'}
            className={`wb-right-drawer-tab${tab === 'qa' ? ' is-active' : ''}`}
            data-drawer-tab="qa"
            onClick={() => setTab('qa')}
          >
            多轮问答 ({qaRounds.length})
          </button>
        ) : null}
        {hasAudit ? (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'audit'}
            className={`wb-right-drawer-tab${tab === 'audit' ? ' is-active' : ''}`}
            data-drawer-tab="audit"
            onClick={() => setTab('audit')}
          >
            离线审计
          </button>
        ) : null}
        {hasTeach ? (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'teach'}
            className={`wb-right-drawer-tab${tab === 'teach' ? ' is-active' : ''}`}
            data-drawer-tab="teach"
            onClick={() => setTab('teach')}
          >
            学习工作区
          </button>
        ) : null}
        {hasDelivery ? (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'delivery'}
            className={`wb-right-drawer-tab${tab === 'delivery' ? ' is-active' : ''}`}
            data-drawer-tab="delivery"
            onClick={() => setTab('delivery')}
          >
            交付摘要
          </button>
        ) : null}
        {hasCharts ? (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'charts'}
            className={`wb-right-drawer-tab${tab === 'charts' ? ' is-active' : ''}`}
            data-drawer-tab="charts"
            onClick={() => setTab('charts')}
          >
            统计图表 ({node.data.analysisCharts!.length})
          </button>
        ) : null}
        {hasLiteratureAudits ? (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'literature'}
            className={`wb-right-drawer-tab${tab === 'literature' ? ' is-active' : ''}`}
            data-drawer-tab="literature"
            onClick={() => setTab('literature')}
          >
            文献核验 ({node.data.literatureAudits!.length})
          </button>
        ) : null}
        {hasPaperReviews ? (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'review'}
            className={`wb-right-drawer-tab${tab === 'review' ? ' is-active' : ''}`}
            data-drawer-tab="review"
            onClick={() => setTab('review')}
          >
            审稿清单 ({node.data.paperReviews!.length})
          </button>
        ) : null}
        {hasEvidence ? (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'evidence'}
            className={`wb-right-drawer-tab${tab === 'evidence' ? ' is-active' : ''}`}
            data-drawer-tab="evidence"
            onClick={() => setTab('evidence')}
          >
            校验与审计
          </button>
        ) : null}
        {hasExecution ? (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'execution'}
            className={`wb-right-drawer-tab${tab === 'execution' ? ' is-active' : ''}`}
            data-drawer-tab="execution"
            onClick={() => setTab('execution')}
          >
            运行与上下文{view?.host?.interaction?.answerable ? ' · 待处理' : ''}
          </button>
        ) : null}
      </nav>
      <div className="wb-right-drawer-body">
        {tab === 'qa' && hasQa ? (
          <SessionQaDrawerHistory rounds={qaRounds} />
        ) : tab === 'audit' && hasAudit ? (
          node.data.sandboxPin ? (
            <OfflineSandboxViewer
              mode={node.data.sandboxPin.mode}
              title={node.data.sandboxPin.title}
              reportId={node.data.sandboxPin.reportId}
              workspaceId={effectiveWorkspaceId}
              relativePath={node.data.sandboxPin.relativePath}
              assembledHtml={node.data.sandboxPin.assembledHtml}
              bridgeNonce={node.data.sandboxPin.bridgeNonce}
              variant="drawer"
              onSelectCandidate={(message) => {
                const targetId = node.data.sandboxPin?.sourceNodeId ?? node.id;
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
                  notify('info', `已选定候选项「${message.title}」，在触发节点展开深化讨论`);
                }
              }}
            />
          ) : (
            <ArchAuditPanel
              nodeId={node.id}
              workspaceId={effectiveWorkspaceId}
              archAudit={node.data.archAudit}
              variant="drawer"
            />
          )
        ) : tab === 'teach' && hasTeach ? (
          <LearningTrackDrawerPanel
            node={node}
            workspaceId={effectiveWorkspaceId}
          />
        ) : tab === 'delivery' && hasDelivery ? (
          <DeliveryBriefDrawerPanel
            node={node}
            workspaceId={effectiveWorkspaceId}
          />
        ) : tab === 'charts' && hasCharts ? (
          <>
            {!isChartExcerptNode && (!readOnly || linkedViewerNode) ? (
              <div className="wb-drawer-charts-bar">
                <span style={{ fontSize: 12, color: '#57534e' }}>
                  共 {node.data.analysisCharts!.length} 张图表{linkedViewerNode ? ' · 已引出到画布' : ''}
                </span>
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-drawer-extract-viewer-btn=""
                  onClick={() => {
                    if (linkedViewerNode) {
                      select(linkedViewerNode.id);
                      focusNode(linkedViewerNode.id);
                      return;
                    }
                    const res = extractChartsToCanvasViewer(node.id);
                    if (res) {
                      notify('success', res.created ? '已将全部图表引出为画布查看器' : '已定位画布图表查看器');
                    }
                  }}
                >
                  {linkedViewerNode ? '定位画布查看器 ↗' : '引出为画布查看器'}
                </button>
              </div>
            ) : null}
            <AnalysisChartList
              ownerId={`${node.id}:drawer`}
              nodeId={node.id}
              charts={node.data.analysisCharts!}
              variant="drawer"
              {...(!isChartExcerptNode && !readOnly ? {
                onExtractChart: (index: number) => {
                  const res = extractSingleChartToCanvasNode(node.id, index);
                  if (res) {
                    const chartTitle = analysisChartTitle(node.data.analysisCharts![index], index);
                    notify('success', res.created ? `已摘出图表节点：${chartTitle}` : `已定位图表节点：${chartTitle}`);
                  }
                },
                isChartExtracted: (index: number) => Boolean(
                  findSingleChartExcerptNode(
                    nodes,
                    node.id,
                    analysisChartStableKey(node.data.analysisCharts![index], index),
                  ),
                ),
              } : {})}
            />
          </>
        ) : tab === 'literature' && hasLiteratureAudits ? (
          <LiteratureAuditList nodeId={node.id} audits={node.data.literatureAudits!} variant="drawer" />
        ) : tab === 'review' && hasPaperReviews ? (
          <PeerReviewChecklistList nodeId={node.id} reviews={node.data.paperReviews!} variant="drawer" />
        ) : tab === 'evidence' && hasEvidence ? (
          <InspectorPanel onClose={onClose} onReturnRequest={onReturnRequest} />
        ) : tab === 'execution' && hasExecution ? (
          <CanvasExecutionPanel />
        ) : (
          <div style={{ display: 'grid', gap: 12, minWidth: 0 }}>
            {node.data.revisionInvarianceCheck ? (
              <RevisionInvarianceBanner nodeId={node.id} check={node.data.revisionInvarianceCheck} variant="drawer" />
            ) : null}
            {node.data.question ? (
              <section style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: '#78716c', marginBottom: 4 }}>问题</div>
                <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 13.5, color: '#1c1917' }}>{node.data.question}</div>
              </section>
            ) : null}
            {hasCharts && !isChartExcerptNode ? (
              <AnalysisChartSummaryBar
                nodeId={node.id}
                charts={node.data.analysisCharts!}
                onOpenDrawer={() => setTab('charts')}
              />
            ) : hasCharts ? (
              <AnalysisChartList ownerId={`${node.id}:drawer-inline`} nodeId={node.id} charts={node.data.analysisCharts!} variant="drawer" />
            ) : null}
            {hasLiteratureAudits ? (
              <LiteratureAuditList
                nodeId={node.id}
                audits={node.data.literatureAudits!}
                variant="compact"
                onOpenDrawer={() => setTab('literature')}
              />
            ) : null}
            {hasPaperReviews ? (
              <PeerReviewChecklistList
                nodeId={node.id}
                reviews={node.data.paperReviews!}
                variant="compact"
                onOpenDrawer={() => setTab('review')}
              />
            ) : null}
            {node.data.record ? (
              <EvidenceSpecimen record={node.data.record} variant="full" answerNodeId={node.id} />
            ) : null}
            {node.data.dshTurnState === 'running' || node.data.dshTurnState === 'waiting' ? (
              <section
                role="status"
                data-drawer-dsh-running=""
                style={{ padding: '8px 10px', borderRadius: 8, background: '#f5f3ff', border: '1px solid #ddd6fe', color: '#4c1d95', fontSize: 12.5, lineHeight: 1.5, display: 'grid', gap: 6 }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '4px 8px' }}>
                  <strong style={{ whiteSpace: 'nowrap' }}>{node.data.dshTurnState === 'waiting' ? '等待确认或补充' : 'dsh 正在运行'}</strong>
                  {node.data.dshModel ? <span style={{ color: '#6b7280', fontSize: 11.5, wordBreak: 'break-all' }}>{node.data.dshModel}</span> : null}
                </div>
                <div>{node.data.summary || '正在调用模型与工具，请稍候…'}</div>
                {toolTrail.length > 0 ? (
                  <details className="wb-dsh-trail" data-drawer-dsh-trail="" open>
                    <summary>最近工具轨迹（{toolTrail.length}）</summary>
                    <ol className="wb-dsh-trail-list">
                      {toolTrail.map(item => (
                        <li key={`${item.seq}-${item.tool}`} className={`wb-dsh-trail-item is-${item.status}`}>
                          <span className="wb-dsh-trail-step">#{item.step}</span>
                          <code className="wb-dsh-trail-tool">{item.tool}</code>
                          {item.detail ? <span className="wb-dsh-trail-detail">{item.detail}</span> : null}
                          <span className="wb-dsh-trail-state">{item.status === 'running' ? '运行中' : '完成'}</span>
                        </li>
                      ))}
                    </ol>
                  </details>
                ) : null}
                {node.data.dshSessionId ? (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      data-drawer-dsh-sync=""
                      onClick={() => { void syncDshTurnFromSession(node.id); }}
                    >
                      立即同步进度
                    </button>
                    {!readOnly ? (
                      <button
                        type="button"
                        className="wb-toolbar-btn wb-toolbar-btn--danger"
                        data-drawer-dsh-cancel=""
                        disabled={cancelling}
                        onClick={() => {
                          setCancelling(true);
                          void cancelDshTurn(node.id)
                            .then(res => {
                              if (res.ok) notify('info', '已发送停止生成请求');
                              else notify('error', res.error || '停止生成失败');
                            })
                            .finally(() => setCancelling(false));
                        }}
                      >
                        {cancelling ? '停止中…' : '停止生成'}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </section>
            ) : null}
            {node.data.dshTurnState === 'error' && node.data.dshTurnError ? (
              <section role="alert" style={{ padding: '8px 10px', borderRadius: 8, background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontSize: 12.5, lineHeight: 1.5 }}>
                <strong>执行出错</strong>
                {node.data.dshModel ? <span style={{ marginLeft: 8, color: '#78716c' }}>模型：{node.data.dshModel}</span> : null}
                <div style={{ marginTop: 4, wordBreak: 'break-word' }}>{node.data.dshTurnError}</div>
              </section>
            ) : null}
            {node.data.response ? (
              <section style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: '#78716c', marginBottom: 4 }}>回答</div>
                <div className="wb-drawer-markdown" data-drawer-markdown-response="">
                  <SafeMarkdownView text={node.data.response} />
                </div>
              </section>
            ) : null}
            {Array.isArray(node.data.phytoryRouteCards) && node.data.phytoryRouteCards.length > 0 ? (
              node.data.phytoryRouteCards.map((routeCard, idx) => (
                <PhytoryRouterCard key={`${node.id}:drawer-route:${idx}`} nodeId={node.id} card={routeCard} variant="drawer" />
              ))
            ) : null}
            <DraftPerspectiveForkBar nodeId={node.id} data={node.data} variant="drawer" />
            {standaloneArtifacts.length > 0 ? (
              <section>
                <div style={{ fontSize: 12, fontWeight: 600, color: '#78716c', marginBottom: 4 }}>工作区产物</div>
                <ArtifactPathChips sourceNodeId={node.id} artifacts={standaloneArtifacts} variant="drawer" />
              </section>
            ) : null}
            {!node.data.question && !node.data.response && !node.data.record && !hasCharts && !hasLiteratureAudits && !hasPaperReviews ? (
              <p style={{ color: '#78716c', fontSize: 13 }}>当前节点暂无已生成的回答内容。</p>
            ) : null}
          </div>
        )}
      </div>
    </aside>
  );
}
