import { useState } from 'react';
import {
  analysisChartStableKey,
  analysisChartTitle,
  analysisChartTypeLabel,
  extractChartsToCanvasViewer,
  extractSingleChartToCanvasNode,
  findChartViewerNode,
  findSingleChartExcerptNode,
} from '../lib/figures/chart-node-projection.ts';
import { resolveNodeActionCapabilities } from '../lib/node-action-policy.ts';
import { canWriteGraph, useWorkbench } from '../store.ts';

const MAX_COLLAPSED_ROWS = 4;

export function AnalysisChartSummaryBar({
  nodeId,
  charts,
  readOnly: readOnlyProp,
  onOpenDrawer,
  onOpenFullscreen,
}: {
  nodeId: string;
  charts: readonly unknown[];
  readOnly?: boolean;
  onOpenDrawer?: () => void;
  onOpenFullscreen?: () => void;
}) {
  const nodes = useWorkbench(state => state.nodes);
  const storeReadOnly = useWorkbench(state => state.readOnly);
  const recordPresentation = useWorkbench(state => state.recordPresentation);
  const switchingProject = useWorkbench(state => state.switchingProject);
  const projectRecovery = useWorkbench(state => state.projectRecovery);
  const tutorialActive = useWorkbench(state => state.tutorialActive);
  const projectId = useWorkbench(state => (state.source === 'project' ? state.projectId : null));
  const phytoryWorkspaceId = useWorkbench(state => state.phytoryWorkspaceId);
  const focusNode = useWorkbench(state => state.focusNode);
  const select = useWorkbench(state => state.select);
  const notify = useWorkbench(state => state.notify);
  const [showAll, setShowAll] = useState(false);

  if (!Array.isArray(charts) || charts.length === 0) return null;

  const viewerNode = findChartViewerNode(nodes, nodeId);
  const sourceNode = nodes.find(n => n.id === nodeId);
  const capabilities = sourceNode
    ? resolveNodeActionCapabilities(sourceNode, {
        readOnly: Boolean(readOnlyProp || storeReadOnly),
        recordPresentation,
        switchingProject,
        projectRecovery,
        tutorialActive,
        projectId,
        workspaceId: phytoryWorkspaceId,
        hasLinkedChartViewer: Boolean(viewerNode),
      })
    : null;
  const canExtract = capabilities
    ? capabilities.canExtractCharts && !readOnlyProp
    : !Boolean(readOnlyProp) && canWriteGraph(
        { readOnly: storeReadOnly, recordPresentation, switchingProject, projectRecovery, tutorialActive },
        'graph-edit',
      ).ok;
  const canLocateViewer = Boolean(viewerNode) && (capabilities ? capabilities.canLocateLinkedChartViewer : true);
  const visibleCharts = showAll ? charts : charts.slice(0, MAX_COLLAPSED_ROWS);
  const hiddenCount = Math.max(0, charts.length - visibleCharts.length);

  const handleOpenOrExtractViewer = () => {
    if (viewerNode) {
      if (!canLocateViewer) return;
      select(viewerNode.id);
      focusNode(viewerNode.id);
      return;
    }
    if (!canExtract) return;
    const res = extractChartsToCanvasViewer(nodeId);
    if (res) {
      notify('success', res.created ? `已将 ${charts.length} 张图表引出为画布查看器` : '已定位画布图表查看器');
    }
  };

  const handleExtractSingle = (index: number, title: string) => {
    const key = analysisChartStableKey(charts[index], index);
    const existing = findSingleChartExcerptNode(nodes, nodeId, key);
    if (existing) {
      select(existing.id);
      focusNode(existing.id);
      return;
    }
    if (!canExtract) return;
    const res = extractSingleChartToCanvasNode(nodeId, index);
    if (res) {
      notify('success', res.created ? `已摘出图表节点：${title}` : `已定位图表节点：${title}`);
    }
  };

  return (
    <section
      className="wb-ac-summary nodrag nopan"
      data-analysis-chart-summary={nodeId}
      aria-label={`统计图表摘要（共 ${charts.length} 张）`}
      onClick={event => event.stopPropagation()}
    >
      <div className="wb-ac-summary-head">
        <span className="wb-ac-summary-title">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 3v18h18" />
            <rect x="7" y="10" width="3" height="7" rx="0.5" />
            <rect x="12" y="6" width="3" height="11" rx="0.5" />
            <rect x="17" y="13" width="3" height="4" rx="0.5" />
          </svg>
          <span>统计图表 · {charts.length} 张</span>
        </span>
        {viewerNode ? (
          <span className="wb-ac-badge" data-chart-viewer-linked="true">已引出到画布</span>
        ) : (
          <span className="wb-ac-meta-pill">可独立查看或摘出</span>
        )}
      </div>

      <div className="wb-ac-summary-list">
        {visibleCharts.map((chart, idx) => {
          const title = analysisChartTitle(chart, idx);
          const typeLabel = analysisChartTypeLabel(chart);
          const key = analysisChartStableKey(chart, idx);
          const extractedNode = findSingleChartExcerptNode(nodes, nodeId, key);
          return (
            <div key={`${key}-${idx}`} className="wb-ac-summary-row" data-chart-summary-row={idx}>
              <span className="wb-ac-summary-row-title" title={title}>{title}</span>
              <span className="wb-ac-type-tag">{typeLabel}</span>
              {extractedNode ? (
                <button
                  type="button"
                  className="wb-toolbar-btn wb-ac-summary-row-btn"
                  data-chart-locate-single-btn={idx}
                  onClick={event => {
                    event.stopPropagation();
                    handleExtractSingle(idx, title);
                  }}
                >
                  定位 ↗
                </button>
              ) : canExtract ? (
                <button
                  type="button"
                  className="wb-toolbar-btn wb-ac-summary-row-btn"
                  data-chart-extract-single-btn={idx}
                  onClick={event => {
                    event.stopPropagation();
                    handleExtractSingle(idx, title);
                  }}
                >
                  摘出
                </button>
              ) : null}
            </div>
          );
        })}
        {hiddenCount > 0 ? (
          <button
            type="button"
            className="wb-excerpt-origin-link"
            style={{ justifySelf: 'start', fontSize: 11.5 }}
            onClick={event => {
              event.stopPropagation();
              setShowAll(true);
            }}
          >
            展开其余 {hiddenCount} 张图表…
          </button>
        ) : showAll && charts.length > MAX_COLLAPSED_ROWS ? (
          <button
            type="button"
            className="wb-excerpt-origin-link"
            style={{ justifySelf: 'start', fontSize: 11.5 }}
            onClick={event => {
              event.stopPropagation();
              setShowAll(false);
            }}
          >
            收起图表列表
          </button>
        ) : null}
      </div>

      <div className="wb-ac-summary-footer">
        {viewerNode && canLocateViewer ? (
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            data-chart-locate-viewer-btn=""
            onClick={event => {
              event.stopPropagation();
              handleOpenOrExtractViewer();
            }}
          >
            定位图表查看器 ↗
          </button>
        ) : !viewerNode && canExtract ? (
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            data-chart-extract-viewer-btn=""
            onClick={event => {
              event.stopPropagation();
              handleOpenOrExtractViewer();
            }}
          >
            {charts.length > 1 ? '引出为图表查看器' : '引出为图表节点'}
          </button>
        ) : null}
        {onOpenDrawer ? (
          <button
            type="button"
            className="wb-toolbar-btn"
            data-ac-open-drawer=""
            onClick={event => {
              event.stopPropagation();
              onOpenDrawer();
            }}
          >
            右侧抽屉 ({charts.length})
          </button>
        ) : null}
        {onOpenFullscreen ? (
          <button
            type="button"
            className="wb-toolbar-btn"
            data-ac-open-fullscreen=""
            onClick={event => {
              event.stopPropagation();
              onOpenFullscreen();
            }}
          >
            全屏
          </button>
        ) : null}
      </div>
    </section>
  );
}
