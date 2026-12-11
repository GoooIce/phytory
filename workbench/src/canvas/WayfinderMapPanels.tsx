/**
 * Wayfinder Exploration Map spatial region header & bottom native `<details>`
 * collapsible Fog (`Not yet specified`) / Out-of-Scope / Decisions-so-far panels
 * (Spec #33, Ticket #39).
 */
import { useState } from 'react';
import type { DecisionTicketType } from '../../../packages/workbench-protocols/src/phytory-wayfinder-contract.mjs';
import type { PhytoryRegionFrameMeta } from '../lib/model.ts';
import {
  graduateFogItemApi,
  moveFogItemToOutOfScopeApi,
} from '../lib/phytory-planning-client.ts';
import { openPhytoryWorkspaceFile } from '../lib/phytory-work-client.ts';
import { phytoryRegionFrameId } from '../lib/phytory-projection.ts';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { getWayfinderCopy } from '../lib/canvas-specialty-i18n.ts';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';
import { WayfinderToSpecInlinePanel } from './PhytorySpecHandoffPanel.tsx';

export function WayfinderOverviewHeader({
  region,
  tier,
  readOnly: readOnlyProp,
}: {
  region: PhytoryRegionFrameMeta;
  tier: 'work' | 'overview';
  readOnly?: boolean;
}) {
  const locale = useWorkbench((state) => state.locale);
  const copy = getWayfinderCopy(locale).map;
  const storeBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const regionArchived = useWorkbench((state) => Boolean(state.nodes.find((n) => n.id === region.regionId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeBlocked || regionArchived);
  const focusNode = useWorkbench((state) => state.focusNode);
  const [toSpecOpen, setToSpecOpen] = useState(false);

  const decisionsCount = region.decisionsSoFar?.length ?? 0;
  const handedOffSpecs = region.handedOffSpecs ?? [];

  if (tier === 'overview') {
    return (
      <div
        className="wb-wf-overview-pill-bar nodrag"
        data-wayfinder-overview-bar={region.slug}
        data-wayfinder-frontier-count={String(region.frontierCount)}
      >
        {region.destination ? (
          <span className="wb-wf-overview-dest" title={region.destination}>
            {copy.overviewDestPrefix}{region.destination}
          </span>
        ) : null}
        <span className="wb-work-chip wb-work-chip--neutral">
          {copy.overviewResolved(Math.max(decisionsCount, region.resolvedCount), region.totalCount)}
        </span>
        <span
          className={`wb-work-chip ${region.frontierCount > 0 ? 'wb-work-chip--frontier wb-wf-frontier-highlight' : 'wb-work-chip--neutral'}`}
          data-wayfinder-frontier-badge="overview"
        >
          {copy.activeFrontier(region.frontierCount)}
        </span>
        {handedOffSpecs.map((ptr) => (
          <span
            key={ptr.specId}
            className="wb-wf-handed-spec-chip"
            data-wayfinder-handed-spec-chip={ptr.specId}
            data-handed-spec-state={ptr.state}
          >
            {copy.handedSpecOverview(ptr.title, ptr.state)}
          </span>
        ))}
      </div>
    );
  }

  return (
    <>
      <div
        className="wb-frame-region-strip wb-wf-top-strip nodrag"
        data-phytory-region-strip="effort"
        data-wayfinder-header={region.slug}
      >
        <div className="wb-frame-region-summary">
          {region.destination ? (
            <span className="wb-wf-destination" data-wayfinder-destination="">
              <strong>{copy.destinationLabel}</strong>
              {region.destination}
            </span>
          ) : null}
          <span className="wb-work-chip wb-work-chip--neutral" data-wayfinder-decisions-count={String(decisionsCount)}>
            {copy.decisionsSummary(decisionsCount, region.resolvedCount, region.totalCount)}
          </span>
          <span
            className={`wb-work-chip ${region.frontierCount > 0 ? 'wb-work-chip--frontier wb-wf-frontier-highlight' : 'wb-work-chip--neutral'}`}
            data-wayfinder-frontier-badge="work"
            data-wayfinder-frontier-count={String(region.frontierCount)}
          >
            {copy.activeFrontier(region.frontierCount)}
          </span>
          {handedOffSpecs.map((ptr) => (
            <button
              key={ptr.specId}
              type="button"
              className="wb-wf-handed-spec-chip nopan"
              data-wayfinder-handed-spec-chip={ptr.specId}
              data-handed-spec-state={ptr.state}
              title={copy.handedSpecTooltip(ptr.relativePath)}
              onClick={(event) => {
                event.stopPropagation();
                focusNode(phytoryRegionFrameId('spec', ptr.specSlug));
              }}
            >
              {copy.handedSpecBtn(ptr.title, ptr.state)}
            </button>
          ))}
          {!readOnly ? (
            <button
              type="button"
              className="wb-work-mini-btn wb-spec-action-btn nopan"
              data-wayfinder-to-spec-open={region.slug}
              onClick={(event) => {
                event.stopPropagation();
                if (readOnly) return;
                setToSpecOpen((prev) => !prev);
              }}
            >
              {toSpecOpen ? copy.closeToSpec : copy.openToSpec}
            </button>
          ) : null}
        </div>
      </div>
      {!readOnly && toSpecOpen ? (
        <WayfinderToSpecInlinePanel region={region} readOnly={readOnly} onClose={() => setToSpecOpen(false)} />
      ) : null}
    </>
  );
}

export function WayfinderBottomPanels({
  region,
  readOnly: readOnlyProp,
}: {
  region: PhytoryRegionFrameMeta;
  readOnly?: boolean;
}) {
  const locale = useWorkbench((state) => state.locale);
  const wfCopy = getWayfinderCopy(locale);
  const copy = wfCopy.map;
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const storeBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const regionArchived = useWorkbench((state) => Boolean(state.nodes.find((n) => n.id === region.regionId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeBlocked || regionArchived);
  const notify = useWorkbench((state) => state.notify);

  const [busyFogId, setBusyFogId] = useState<string | null>(null);
  const [selectedTypeByFog, setSelectedTypeByFog] = useState<Record<string, DecisionTicketType>>({});

  const decisionsSoFar = region.decisionsSoFar ?? [];
  const hasAnyPanel = region.fogItems.length > 0 || region.outOfScopeItems.length > 0 || decisionsSoFar.length > 0;
  if (!hasAnyPanel) return null;

  const effortRef = region.workItemId || region.slug;

  const findEffortEtag = (snapshot: ReturnType<typeof useWorkbench.getState>['phytorySnapshot']) => (
    snapshot?.workItems.find((w) => w.kind === 'effort' && (w.id === effortRef || w.slug === effortRef))?.etag
  );

  const handleGraduate = async (fogItemId: string) => {
    if (!phytoryWorkspaceId || readOnly || busyFogId) return;
    const decisionType = selectedTypeByFog[fogItemId] ?? 'grilling';
    setBusyFogId(fogItemId);
    try {
      const outcome = await defaultWorkspaceBindingCoordinator.runWorkItemWrite({
        workspaceId: phytoryWorkspaceId,
        workItemId: region.workItemId ?? effortRef,
        conflictClass: 'intent',
        execute: (ctx) => {
          const expectedEtag = findEffortEtag(ctx.freshSnapshot ?? useWorkbench.getState().phytorySnapshot);
          return graduateFogItemApi(phytoryWorkspaceId, {
            effortId: effortRef,
            fogItemId,
            decisionType,
            autoDispatch: decisionType === 'research',
            ...(expectedEtag ? { expectedEtag } : {}),
          });
        },
        reverifyOnConflict: (freshSnapshot) => {
          const freshEffort = freshSnapshot.workItems.find(
            (w) => w.kind === 'effort' && (w.id === effortRef || w.slug === effortRef),
          );
          if (!freshEffort) {
            return { retry: false, notice: '探索地图已被外部移除，已同步最新状态' };
          }
          if (!freshEffort.fogItems?.some((f) => f.id === fogItemId)) {
            return { retry: false, notice: '该迷雾条目已在磁盘毕业或移出，已刷新探索地图' };
          }
          return { retry: true };
        },
      });
      if (!outcome.ok) return;
      const res = outcome.value;
      notify(
        'success',
        res.dispatchedJob
          ? copy.notifyGraduatedDispatched(res.ticket.id)
          : copy.notifyGraduated(res.ticket.id, res.ticket.title),
      );
    } finally {
      setBusyFogId(null);
    }
  };

  const handleMoveToOutOfScope = async (fogItemId: string) => {
    if (!phytoryWorkspaceId || readOnly || busyFogId) return;
    setBusyFogId(fogItemId);
    try {
      const outcome = await defaultWorkspaceBindingCoordinator.runWorkItemWrite({
        workspaceId: phytoryWorkspaceId,
        workItemId: region.workItemId ?? effortRef,
        conflictClass: 'intent',
        execute: (ctx) => {
          const expectedEtag = findEffortEtag(ctx.freshSnapshot ?? useWorkbench.getState().phytorySnapshot);
          return moveFogItemToOutOfScopeApi(phytoryWorkspaceId, {
            effortId: effortRef,
            fogItemId,
            ...(expectedEtag ? { expectedEtag } : {}),
          });
        },
        reverifyOnConflict: (freshSnapshot) => {
          const freshEffort = freshSnapshot.workItems.find(
            (w) => w.kind === 'effort' && (w.id === effortRef || w.slug === effortRef),
          );
          if (!freshEffort) {
            return { retry: false, notice: '探索地图已被外部移除，已同步最新状态' };
          }
          if (!freshEffort.fogItems?.some((f) => f.id === fogItemId)) {
            return { retry: false, notice: '该迷雾条目已在磁盘处理或移出，已刷新探索地图' };
          }
          return { retry: true };
        },
      });
      if (outcome.ok) {
        notify('info', copy.notifyMovedOos);
      }
    } finally {
      setBusyFogId(null);
    }
  };

  const handleOpenResearch = async (relativePath: string) => {
    if (!phytoryWorkspaceId) return;
    try {
      const res = await openPhytoryWorkspaceFile(phytoryWorkspaceId, relativePath);
      notify('info', res.opened ? copy.notifyResearchOpened(res.relativePath) : copy.notifyResearchPath(res.absolutePath ?? res.relativePath));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div
      className="wb-wf-bottom-panels nodrag nopan"
      data-wayfinder-bottom-panels={region.slug}
      onClick={(event) => event.stopPropagation()}
    >
      <details
        className="wb-frame-fog-panel wb-wf-panel"
        data-wayfinder-fog-panel={region.slug}
        open={region.fogItems.length > 0}
      >
        <summary>
          <span>{copy.fogSummary(region.fogItems.length)}</span>
        </summary>
        {region.fogItems.length === 0 ? (
          <p className="wb-wf-empty-note">{copy.fogEmpty}</p>
        ) : (
          <ul className="wb-wf-fog-list">
            {region.fogItems.map((item) => {
              const isBusy = busyFogId === item.id;
              const pickedType = selectedTypeByFog[item.id] ?? 'grilling';
              return (
                <li key={item.id} className="wb-wf-fog-row" data-wayfinder-fog-item={item.id}>
                  <span className="wb-wf-fog-text">{item.text}</span>
                  {!readOnly ? (
                    <span className="wb-wf-fog-actions">
                      <select
                        className="wb-wf-type-select"
                        aria-label={copy.fogTypeAria(item.text)}
                        data-fog-type-select={item.id}
                        value={pickedType}
                        disabled={isBusy}
                        onChange={(event) => {
                          setSelectedTypeByFog((prev) => ({
                            ...prev,
                            [item.id]: event.target.value as DecisionTicketType,
                          }));
                        }}
                      >
                        {wfCopy.decisionTypeOptions.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="wb-work-mini-btn wb-wf-graduate-btn"
                        data-fog-graduate={item.id}
                        disabled={isBusy}
                        onClick={() => void handleGraduate(item.id)}
                      >
                        {isBusy ? copy.processing : copy.graduateBtn}
                      </button>
                      <button
                        type="button"
                        className="wb-work-mini-btn"
                        data-fog-out-of-scope={item.id}
                        disabled={isBusy}
                        onClick={() => void handleMoveToOutOfScope(item.id)}
                      >
                        {copy.moveOosBtn}
                      </button>
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </details>

      <details
        className="wb-frame-fog-panel wb-frame-fog-panel--oos wb-wf-panel"
        data-wayfinder-oos-panel={region.slug}
      >
        <summary>
          <span>{copy.oosSummary(region.outOfScopeItems.length)}</span>
        </summary>
        {region.outOfScopeItems.length === 0 ? (
          <p className="wb-wf-empty-note">{copy.oosEmpty}</p>
        ) : (
          <ul className="wb-wf-oos-list">
            {region.outOfScopeItems.map((item) => (
              <li key={item.id} data-wayfinder-oos-item={item.id}>
                {item.text}
              </li>
            ))}
          </ul>
        )}
      </details>

      {decisionsSoFar.length > 0 ? (
        <details
          className="wb-frame-fog-panel wb-wf-panel wb-wf-panel--decisions"
          data-wayfinder-decisions-panel={region.slug}
        >
          <summary>
            <span>{copy.decisionsPanelSummary(decisionsSoFar.length)}</span>
          </summary>
          <ul className="wb-wf-decisions-list">
            {decisionsSoFar.map((entry) => (
              <li key={entry.workItemId} data-wayfinder-decision-pointer={entry.workItemId}>
                <strong>{entry.title}</strong>
                {entry.summary ? <span> — {entry.summary}</span> : null}
                {entry.researchPath ? (
                  <button
                    type="button"
                    className="wb-link-btn wb-wf-research-link"
                    data-wayfinder-research-open={entry.researchPath}
                    onClick={() => void handleOpenResearch(entry.researchPath!)}
                  >
                    {copy.openResearchBtn}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
