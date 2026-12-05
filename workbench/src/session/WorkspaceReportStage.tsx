import { useEffect, useMemo, useRef } from 'react';
import type { ReportStageCard as ReportStageCardModel } from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { Icon } from '../canvas/icons.tsx';
import {
  useDomainExtensions,
  useDomainReportPresets,
} from '../lib/domain-extensions.ts';
import { findExistingReportHandoffNode } from '../lib/session-canvas-handoff.ts';
import {
  EMPTY_WORKSPACE_STAGE_SLICE,
  buildReportCitationChip,
  cardMatchesStageCategory,
  stageWorkspaceKey,
  synthesizeCardFromDomainPreset,
  useSessionStageStore,
  type StageCategory,
} from '../lib/session-stage-store.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import { useWorkbench } from '../store.ts';
import { ReportFocusedView } from './ReportFocusedView.tsx';
import { ReportStageCard, isQueryablePresetCard } from './ReportStageCard.tsx';

export interface WorkspaceReportStageHandoffBanner {
  kind: 'report' | 'turn';
  title: string;
  nodeId: string;
}

export interface WorkspaceReportStageProps {
  workspaceId: string | null;
  locale: WorkbenchLocale;
  canSendToCanvas?: boolean;
  handoffBanner?: WorkspaceReportStageHandoffBanner | null;
  onSendReportToCanvas: (card: ReportStageCardModel) => void;
  onOpenCanvasNode?: (nodeId: string) => void;
  onDismissHandoffBanner?: () => void;
  onEnterCanvasMode: () => void;
  onBindWorkspace: () => void;
}

export function WorkspaceReportStage({
  workspaceId,
  locale,
  canSendToCanvas = true,
  handoffBanner = null,
  onSendReportToCanvas,
  onOpenCanvasNode,
  onDismissHandoffBanner,
  onEnterCanvasMode,
  onBindWorkspace,
}: WorkspaceReportStageProps) {
  const isEn = locale === 'en';
  const wsKey = stageWorkspaceKey(workspaceId);
  const canvasNodes = useWorkbench((state) => state.nodes);
  const slice = useSessionStageStore((state) => state.byWorkspace[wsKey] ?? EMPTY_WORKSPACE_STAGE_SLICE);
  const loadWorkspaceStage = useSessionStageStore((state) => state.loadWorkspaceStage);
  const queryReportCard = useSessionStageStore((state) => state.queryReportCard);
  const setCategory = useSessionStageStore((state) => state.setCategory);
  const focusReport = useSessionStageStore((state) => state.focusReport);
  const togglePinReport = useSessionStageStore((state) => state.togglePinReport);
  const setReportFilters = useSessionStageStore((state) => state.setReportFilters);
  const toggleSelectedRow = useSessionStageStore((state) => state.toggleSelectedRow);
  const clearSelectedRows = useSessionStageStore((state) => state.clearSelectedRows);
  const citeReport = useSessionStageStore((state) => state.citeReport);
  const dismissFallbackNotice = useSessionStageStore((state) => state.dismissFallbackNotice);

  const domainExtensions = useDomainExtensions();
  const domainReportPresets = useDomainReportPresets();

  useEffect(() => {
    void loadWorkspaceStage(workspaceId);
  }, [workspaceId, loadWorkspaceStage]);

  // Synchronously merge registered domain presets so SSR and initial render immediately
  // show domain-pack presets before `/list` settles, while `/list` cards override them cleanly.
  const allCards = useMemo<ReportStageCardModel[]>(() => {
    const pinnedSet = new Set(slice.pinnedReportIds);
    const byId = new Map<string, ReportStageCardModel>();

    for (const card of slice.cards) {
      byId.set(card.id, {
        ...card,
        pinned: pinnedSet.has(card.id) || card.pinned === true,
      });
    }

    if (!slice.loadedOnce) {
      for (const preset of domainReportPresets) {
        if (byId.has(preset.id)) continue;
        const synth = synthesizeCardFromDomainPreset(preset);
        if (synth) {
          byId.set(synth.id, {
            ...synth,
            pinned: pinnedSet.has(synth.id),
          });
        }
      }
    }

    return [...byId.values()];
  }, [slice.cards, slice.loadedOnce, slice.pinnedReportIds, domainReportPresets]);

  const packFilterEntries = useMemo(() => {
    const seen = new Set<string>();
    const entries: Array<{ packId: string; label: string; count: number }> = [];
    for (const card of allCards) {
      if (!card.packId || seen.has(card.packId)) continue;
      seen.add(card.packId);
      const ext = domainExtensions.find((item) => item.id === card.packId);
      entries.push({
        packId: card.packId,
        label: ext?.name?.trim() || card.packId,
        count: allCards.filter((item) => item.packId === card.packId).length,
      });
    }
    return entries;
  }, [allCards, domainExtensions]);

  const visibleCards = useMemo(() => {
    const filtered = allCards.filter((card) => cardMatchesStageCategory(card, slice.category));
    const pinnedOrder = new Map(slice.pinnedReportIds.map((id, idx) => [id, idx]));
    return filtered.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.pinned && b.pinned) {
        const ai = pinnedOrder.get(a.id) ?? 999;
        const bi = pinnedOrder.get(b.id) ?? 999;
        if (ai !== bi) return ai - bi;
      }
      return 0;
    });
  }, [allCards, slice.category, slice.pinnedReportIds]);

  const focusedCard = useMemo(
    () => (slice.focusedReportId ? allCards.find((card) => card.id === slice.focusedReportId) ?? null : null),
    [allCards, slice.focusedReportId],
  );

  const autoQueriedRef = useRef<Set<string>>(new Set());

  // Auto-load initial visible queryable presets once per workspace entry so the overview grid
  // immediately renders live read-only data (never auto-rerunning stale background cards).
  useEffect(() => {
    if (!workspaceId || slice.loading) return;
    let launched = 0;
    for (const card of visibleCards) {
      if (launched >= 4) break;
      const key = `${wsKey}:${card.id}`;
      if (autoQueriedRef.current.has(key)) continue;
      const hasData = Boolean(
        (card.blocks && card.blocks.length > 0)
        || card.chart
        || card.table,
      );
      if (
        isQueryablePresetCard(card)
        && !hasData
        && card.status === 'ready'
        && !card.stale
        && !slice.queryLoadingByReportId[card.id]
      ) {
        autoQueriedRef.current.add(key);
        launched += 1;
        void queryReportCard(workspaceId, card.id);
      }
    }
  }, [workspaceId, wsKey, slice.loading, visibleCards, slice.queryLoadingByReportId, queryReportCard]);

  // Lazy-load queryable preset data when focusing a card that hasn't been queried yet
  useEffect(() => {
    if (!focusedCard) return;
    const hasData = Boolean(
      (focusedCard.blocks && focusedCard.blocks.length > 0)
      || focusedCard.chart
      || focusedCard.table,
    );
    if (
      isQueryablePresetCard(focusedCard)
      && !hasData
      && focusedCard.status === 'ready'
      && !slice.queryLoadingByReportId[focusedCard.id]
    ) {
      void queryReportCard(workspaceId, focusedCard.id);
    }
  }, [focusedCard, workspaceId, queryReportCard, slice.queryLoadingByReportId]);

  const staleCards = useMemo(() => allCards.filter((card) => card.stale), [allCards]);
  const presetCount = useMemo(
    () => allCards.filter((card) => card.kind === 'preset').length,
    [allCards],
  );
  const citedIdSet = useMemo(
    () => new Set(slice.citedReports.map((chip) => chip.reportId)),
    [slice.citedReports],
  );

  const staleBannerTarget = staleCards[0];
  const staleSourceName = typeof staleBannerTarget?.provenance?.sourcePath === 'string'
    ? staleBannerTarget.provenance.sourcePath
    : staleBannerTarget?.title;

  const handleCiteCard = (card: ReportStageCardModel) => {
    const activeFilters = slice.filtersByReportId[card.id] ?? card.activeFilters;
    const selectedRows = slice.selectedRowsByReportId[card.id] ?? [];
    citeReport(
      workspaceId,
      buildReportCitationChip(card, {
        activeFilters,
        selectedRowIndices: selectedRows,
      }),
    );
  };

  const handleFocusCard = (card: ReportStageCardModel) => {
    focusReport(workspaceId, card.id);
  };

  const handleRefreshSingleCard = (card: ReportStageCardModel) => {
    if (isQueryablePresetCard(card)) {
      void queryReportCard(workspaceId, card.id, { forceRefresh: true });
    } else {
      void loadWorkspaceStage(workspaceId, { forceRefresh: true });
    }
  };

  const handleRefreshStaleOrList = () => {
    if (focusedCard && isQueryablePresetCard(focusedCard)) {
      void queryReportCard(workspaceId, focusedCard.id, { forceRefresh: true });
      return;
    }
    if (staleBannerTarget && isQueryablePresetCard(staleBannerTarget)) {
      void queryReportCard(workspaceId, staleBannerTarget.id, { forceRefresh: true });
      return;
    }
    void loadWorkspaceStage(workspaceId, { forceRefresh: true });
  };

  return (
    <section
      className="wb-report-stage"
      data-workspace-report-stage=""
      data-report-stage-mode={focusedCard ? 'focused' : 'grid'}
      aria-label={isEn ? 'Workspace Report Stage' : '工作区报表台'}
    >
      {/* Top stage toolbar */}
      <div className="wb-report-stage-bar">
        <div
          className="wb-report-stage-tabs"
          role="tablist"
          aria-label={isEn ? 'Report stage categories' : '报表台分类'}
        >
          <span className="wb-report-stage-kicker">
            {isEn ? 'Workspace Report Stage' : '工作区报表台'}
          </span>
          {(
            [
              ['overview', isEn ? 'Overview' : '总览'],
              ['presets', isEn ? 'Preset Reports' : '预设报表'],
              ['artifacts', isEn ? 'Session Artifacts' : '会话产物'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={slice.category === key}
              className={`wb-report-stage-tab${slice.category === key ? ' is-active' : ''}`}
              data-report-stage-tab={key}
              onClick={() => setCategory(workspaceId, key)}
            >
              {label}
            </button>
          ))}
          {packFilterEntries.map((pack) => {
            const key: StageCategory = `pack:${pack.packId}`;
            return (
              <button
                key={pack.packId}
                type="button"
                role="tab"
                aria-selected={slice.category === key}
                className={`wb-report-stage-tab${slice.category === key ? ' is-active' : ''}`}
                data-report-stage-tab={key}
                onClick={() => setCategory(workspaceId, key)}
              >
                {pack.label}
              </button>
            );
          })}
        </div>

        <div className="wb-report-stage-actions">
          {staleCards.length > 0 ? (
            <button
              type="button"
              className="wb-report-stale-pill"
              data-report-stage-stale-banner=""
              onClick={handleRefreshStaleOrList}
            >
              {isEn
                ? `${staleSourceName || 'Data'} updated · Refresh`
                : `${staleSourceName || '数据'} 已更新 · 刷新`}
            </button>
          ) : null}
          <span className="wb-report-stage-meta" data-report-stage-preset-count={presetCount}>
            {isEn ? `${presetCount} presets` : `${presetCount} 预设报表`}
          </span>
          <button
            type="button"
            className="wb-toolbar-icon-btn"
            data-report-stage-refresh=""
            aria-label={isEn ? 'Refresh report stage' : '刷新工作区报表台'}
            title={isEn ? 'Refresh report stage' : '刷新工作区报表台'}
            disabled={slice.loading}
            onClick={() => { void loadWorkspaceStage(workspaceId, { forceRefresh: true }); }}
          >
            <Icon name="refresh" size={14} />
          </button>
          <button
            type="button"
            className="wb-toolbar-btn"
            data-session-return-canvas=""
            onClick={onEnterCanvasMode}
          >
            {isEn ? 'Back to Canvas' : '返回画布'}
          </button>
        </div>
      </div>

      {/* Explicit canvas handoff confirmation banner with direct jump-to-canvas button */}
      {handoffBanner ? (
        <div
          className="wb-session-handoff-banner"
          role="status"
          data-session-handoff-banner=""
        >
          <span className="wb-session-handoff-text">
            {isEn
              ? `Sent ${handoffBanner.kind === 'report' ? 'report' : 'turn'} "${handoffBanner.title}" to the canvas.`
              : `已将${handoffBanner.kind === 'report' ? '报表' : '本轮结论'}「${handoffBanner.title}」发送到画布。`}
          </span>
          <div className="wb-session-handoff-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--accent"
              data-handoff-open-canvas={handoffBanner.nodeId}
              onClick={() => {
                if (onOpenCanvasNode) onOpenCanvasNode(handoffBanner.nodeId);
                else onEnterCanvasMode();
              }}
            >
              {isEn ? 'View on Canvas' : '去画布查看'}
            </button>
            {onDismissHandoffBanner ? (
              <button
                type="button"
                className="wb-report-foot-btn"
                data-handoff-dismiss=""
                onClick={onDismissHandoffBanner}
              >
                {isEn ? 'Dismiss' : '知道了'}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Non-blocking fail-closed Stage Action notices */}
      {slice.fallbackNotices.length > 0 ? (
        <div className="wb-report-fallback-notices" role="status" data-stage-fallback-notices="">
          {slice.fallbackNotices.map((notice) => (
            <div key={notice.id} className="wb-report-fallback-notice" data-stage-fallback-notice="">
              <span>{notice.message}</span>
              <button
                type="button"
                className="wb-report-foot-btn"
                onClick={() => dismissFallbackNotice(workspaceId, notice.id)}
              >
                {isEn ? 'Dismiss' : '知道了'}
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {/* Unbound workspace prompt */}
      {!workspaceId ? (
        <div className="wb-report-stage-unbound" role="status" data-session-unbound-banner="">
          <div className="wb-report-stage-unbound-row">
            <div>
              <div className="wb-report-stage-unbound-title">
                {isEn ? 'No workspace bound for Session Mode' : '当前会话模式未绑定工作区'}
              </div>
              <p className="wb-report-stage-unbound-desc">
                {isEn
                  ? 'Bind a local workspace to load read-only preset reports and datasets, or inspect recent session artifacts below and chat on the right.'
                  : '绑定本地工作区即可加载只读预设报表与本地数据概览；未绑定时仍可查看下方近期会话产物，并在右侧直接对话。'}
              </p>
            </div>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--accent"
              data-session-bind-workspace=""
              onClick={onBindWorkspace}
            >
              {isEn ? 'Bind workspace' : '绑定工作区'}
            </button>
          </div>
        </div>
      ) : null}

      {/* Non-blocking load error */}
      {slice.error ? (
        <div className="wb-warning" role="alert" data-report-stage-error="">
          <span>{slice.error}</span>
          <button
            type="button"
            className="wb-toolbar-btn"
            onClick={() => { void loadWorkspaceStage(workspaceId, { forceRefresh: true }); }}
          >
            {isEn ? 'Retry' : '重试'}
          </button>
        </div>
      ) : null}

      {/* Dual state: Single-Card Focused View vs 2-column Overview Grid */}
      {focusedCard ? (() => {
        const focusedFilters = slice.filtersByReportId[focusedCard.id]
          ?? (focusedCard.activeFilters as Record<string, string | number | boolean> | undefined)
          ?? {};
        const focusedSentNodeId = findExistingReportHandoffNode(canvasNodes, focusedCard, {
          workspaceId,
          activeFilters: focusedFilters,
        })?.id ?? null;
        return (
          <ReportFocusedView
            card={focusedCard}
            pinned={focusedCard.pinned}
            cited={citedIdSet.has(focusedCard.id)}
            canSendToCanvas={canSendToCanvas}
            sentCanvasNodeId={focusedSentNodeId}
            loading={slice.queryLoadingByReportId[focusedCard.id] === true}
            error={slice.queryErrorByReportId[focusedCard.id] ?? null}
            activeFilters={focusedFilters}
            updatedByAgent={slice.agentUpdatedFilterReportIds[focusedCard.id] === true}
            selectedRows={slice.selectedRowsByReportId[focusedCard.id] ?? []}
            packAction={
              slice.packActionByReportId[focusedCard.id]
              ?? (focusedCard.packId ? slice.packActionByPackId[focusedCard.packId] : null)
              ?? null
            }
            locale={locale}
            onBack={() => focusReport(workspaceId, null)}
            onTogglePin={() => togglePinReport(workspaceId, focusedCard.id)}
            onCite={() => handleCiteCard(focusedCard)}
            onSendToCanvas={() => onSendReportToCanvas(focusedCard)}
            onOpenCanvasNode={onOpenCanvasNode}
            onRefresh={() => handleRefreshSingleCard(focusedCard)}
            onApplyFilters={(nextFilters) => {
              void setReportFilters(workspaceId, focusedCard.id, nextFilters, {
                byAgent: false,
                refresh: true,
              });
            }}
            onToggleRow={(rowIdx) => toggleSelectedRow(workspaceId, focusedCard.id, rowIdx)}
            onClearRows={() => clearSelectedRows(workspaceId, focusedCard.id)}
          />
        );
      })() : (
        <div className="wb-report-stage-grid" data-report-stage-grid="">
          {visibleCards.map((card) => {
            const cardFilters = slice.filtersByReportId[card.id] ?? card.activeFilters;
            const sentNodeId = findExistingReportHandoffNode(canvasNodes, card, {
              workspaceId,
              activeFilters: cardFilters,
            })?.id ?? null;
            return (
              <ReportStageCard
                key={card.id}
                card={card}
                pinned={card.pinned}
                cited={citedIdSet.has(card.id)}
                canSendToCanvas={canSendToCanvas}
                sentCanvasNodeId={sentNodeId}
                loading={slice.queryLoadingByReportId[card.id] === true}
                error={slice.queryErrorByReportId[card.id] ?? null}
                activeFilters={cardFilters}
                packAction={
                  slice.packActionByReportId[card.id]
                  ?? (card.packId ? slice.packActionByPackId[card.packId] : null)
                  ?? null
                }
                locale={locale}
                onFocus={handleFocusCard}
                onCite={handleCiteCard}
                onTogglePin={(target) => togglePinReport(workspaceId, target.id)}
                onRefresh={handleRefreshSingleCard}
                onSendToCanvas={onSendReportToCanvas}
                onOpenCanvasNode={onOpenCanvasNode}
                onViewInCanvas={onEnterCanvasMode}
              />
            );
          })}

          {visibleCards.length === 0 ? (
            <article className="wb-report-stage-card wb-report-stage-card--empty" data-report-stage-placeholder="">
              <div className="wb-report-stage-card-head">
                <span className="wb-report-stage-chip">
                  {workspaceId
                    ? (isEn ? 'Workspace Stage Ready' : '工作区报表台就绪')
                    : (isEn ? 'MIT Base Stage' : '通用底座视图')}
                </span>
              </div>
              <h2 className="wb-report-stage-card-title">
                {workspaceId
                  ? (isEn ? `Workspace: ${workspaceId}` : `当前工作区：${workspaceId}`)
                  : (isEn ? 'Session artifacts & read-only presets' : '预设报表与会话产物舞台')}
              </h2>
              <p className="wb-report-stage-card-desc">
                {isEn
                  ? 'Domain-pack presets, local .phytory/reports/*.json read-only queries, and live session charts appear here without modifying canvas layout.'
                  : '此处将统一汇聚已启用领域包的预设报表、工作区 .phytory/reports/*.json 只读查询与当前会话产出的受控图表及组合视图。可在右侧让助手起草只读报表配置，经确认后落盘。'}
              </p>
            </article>
          ) : null}
        </div>
      )}
    </section>
  );
}
