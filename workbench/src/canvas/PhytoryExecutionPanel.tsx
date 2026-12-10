/**
 * Dual-track execution control bar (`SpecExecutionBar`) and inline slice execution /
 * Brake 1 / 2-round fuse / isolated conflict / `user-only` manual trigger panel
 * (`SliceExecutionStatus`) (Spec #33, Ticket #41, ADR-0004).
 */
import { useEffect, useMemo, useState } from 'react';
import type {
  ConflictResolutionAction,
  ExecutionTrackMode,
  SingleSliceBranchMode,
} from '../../../packages/workbench-protocols/src/phytory-execution-contract.mjs';
import type { WorkItemRecord } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import type { PhytoryRegionFrameMeta } from '../lib/model.ts';
import {
  deriveSliceExecutionViewModel,
  deriveSpecExecutionBannerModel,
  selectSliceExecutionState,
  selectSliceRun,
  selectSpecLatestRun,
  usePhytoryExecutionStore,
} from '../lib/phytory-execution.ts';
import { workItemNodeId } from '../lib/phytory-projection.ts';
import { getExecutionAndDeliveryCopy } from '../lib/canvas-specialty-i18n.ts';
import { useWorkbench } from '../store.ts';
import { SpecReviewDeliveryPanel } from './PhytoryReviewDeliveryPanel.tsx';

export function SpecExecutionBar({
  region,
  readOnly: readOnlyProp,
}: {
  region: PhytoryRegionFrameMeta;
  readOnly?: boolean;
}) {
  const locale = useWorkbench((state) => state.locale);
  const execCopy = getExecutionAndDeliveryCopy(locale);
  const copy = execCopy.execution;
  const storeBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const regionArchived = useWorkbench((state) => Boolean(state.nodes.find((n) => n.id === region.regionId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeBlocked || regionArchived);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const applyPhytorySnapshot = useWorkbench((state) => state.applyPhytorySnapshot);
  const notify = useWorkbench((state) => state.notify);

  const specRef = region.workItemId || region.slug;
  const trackInfo = usePhytoryExecutionStore((state) => state.trackInfo);
  const activeRun = usePhytoryExecutionStore((state) => selectSpecLatestRun(state, specRef, region.slug));
  const executionError = usePhytoryExecutionStore((state) => state.error);
  const refreshWorkspaceRuns = usePhytoryExecutionStore((state) => state.refreshWorkspaceRuns);
  const startSpecExecution = usePhytoryExecutionStore((state) => state.startSpecExecution);
  const cleanupExecutionRun = usePhytoryExecutionStore((state) => state.cleanupExecutionRun);

  const [trackMode, setTrackMode] = useState<ExecutionTrackMode>('auto');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!phytoryWorkspaceId) return;
    void refreshWorkspaceRuns(phytoryWorkspaceId, specRef);
  }, [phytoryWorkspaceId, specRef, refreshWorkspaceRuns]);

  const banner = useMemo(
    () => deriveSpecExecutionBannerModel(trackInfo, activeRun, locale),
    [trackInfo, activeRun, locale],
  );

  if (region.specState !== 'locked' || region.totalCount <= 0) return null;

  const handleStartSpecExecution = async () => {
    if (readOnly || !phytoryWorkspaceId || busy) return;
    setBusy(true);
    try {
      const res = await startSpecExecution(phytoryWorkspaceId, specRef, {
        trackMode,
      });
      applyPhytorySnapshot(res.snapshot);
      notify('success', copy.notifyStarted(res.run.track, res.run.integrationBranch));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleCleanupRun = async () => {
    if (readOnly || !phytoryWorkspaceId || !banner.runId || busy) return;
    setBusy(true);
    try {
      const res = await cleanupExecutionRun(phytoryWorkspaceId, banner.runId);
      applyPhytorySnapshot(res.snapshot);
      notify('info', copy.notifyCleaned);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="wb-exec-spec-bar nodrag nopan"
      data-exec-spec-bar={region.slug}
      data-exec-track={banner.track}
    >
      <div className="wb-exec-spec-row">
        <span className={`wb-exec-pill wb-exec-pill--${banner.track}`} data-exec-track-badge={banner.track}>
          {banner.trackLabel}
        </span>
        {banner.integrationBranch ? (
          <span className="wb-exec-pill wb-exec-pill--branch" data-exec-integration-branch={banner.integrationBranch}>
            {copy.branchPrefix}{banner.integrationBranch}
          </span>
        ) : null}

      </div>

      {banner.showWindowsAclWarning && banner.windowsAclNotice ? (
        <div className="wb-exec-windows-warning" data-exec-windows-acl-warning="partial" role="alert">
          <strong>{copy.windowsAclHeading}</strong>
          <span>{banner.windowsAclNotice}</span>
        </div>
      ) : null}

      {!readOnly ? (
        <div className="wb-exec-spec-controls">
          <label className="wb-exec-select-label">
            <span>{copy.trackLabel}</span>
            <select
              className="wb-exec-select"
              data-exec-track-select={region.slug}
              value={trackMode}
              onChange={(event) => setTrackMode(event.target.value as ExecutionTrackMode)}
            >
              <option value="auto">{copy.trackAuto}</option>
              {trackInfo?.isGitRepo ? <option value="git-worktree">{copy.trackGit}</option> : null}
              <option value="non-git-sandbox">{copy.trackNonGit}</option>
            </select>
          </label>
          <button
            type="button"
            className="wb-work-mini-btn wb-exec-run-btn"
            data-exec-start-spec={region.slug}
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation();
              void handleStartSpecExecution();
            }}
          >
            {busy ? copy.runningSpec : copy.runSpecBtn}
          </button>
          {banner.runId && banner.runStatus !== 'cleaned_up' ? (
            <button
              type="button"
              className="wb-work-mini-btn"
              data-exec-cleanup-run={banner.runId}
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                void handleCleanupRun();
              }}
            >
              {copy.cleanupBtn}
            </button>
          ) : null}
        </div>
      ) : null}

      {banner.runId ? (
        <div className="wb-exec-summary-chips" data-exec-run-summary={banner.runId}>
          <span className="wb-exec-stat wb-exec-stat--ok">{copy.statMerged(banner.counts.merged)}</span>
          {banner.counts.pausedUserSkill > 0 ? (
            <span className="wb-exec-stat wb-exec-stat--amber">{copy.statUserSkill(banner.counts.pausedUserSkill)}</span>
          ) : null}
          {banner.counts.pausedFuse > 0 ? (
            <span className="wb-exec-stat wb-exec-stat--danger">{copy.statFuse(banner.counts.pausedFuse)}</span>
          ) : null}
          {banner.counts.pausedConflict > 0 ? (
            <span className="wb-exec-stat wb-exec-stat--danger">{copy.statConflict(banner.counts.pausedConflict)}</span>
          ) : null}
          {banner.counts.pausedTakeover > 0 ? (
            <span className="wb-exec-stat wb-exec-stat--amber">{copy.statTakeover(banner.counts.pausedTakeover)}</span>
          ) : null}
        </div>
      ) : null}

      {executionError ? (
        <div className="wb-exec-gate-box wb-exec-gate-box--danger" data-exec-error={region.slug} role="alert">
          {executionError}
        </div>
      ) : null}

      <SpecReviewDeliveryPanel region={region} activeRun={activeRun} readOnly={readOnly} />
    </div>
  );
}

export function SliceExecutionStatus({
  item,
  isBlocked,
  readOnly: readOnlyProp,
}: {
  item: WorkItemRecord;
  isBlocked: boolean;
  readOnly?: boolean;
}) {
  const locale = useWorkbench((state) => state.locale);
  const execCopy = getExecutionAndDeliveryCopy(locale);
  const copy = execCopy.execution;
  const storeBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const nodeArchived = useWorkbench((state) => Boolean(state.nodes.find((n) => n.id === workItemNodeId(item.id))?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeBlocked || nodeArchived);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const applyPhytorySnapshot = useWorkbench((state) => state.applyPhytorySnapshot);
  const notify = useWorkbench((state) => state.notify);

  const run = usePhytoryExecutionStore((state) => selectSliceRun(state, item.id));
  const sliceState = usePhytoryExecutionStore((state) => selectSliceExecutionState(state, item.id));
  const startSingleSliceExecution = usePhytoryExecutionStore((state) => state.startSingleSliceExecution);
  const triggerUserOnlySkill = usePhytoryExecutionStore((state) => state.triggerUserOnlySkill);
  const resolveSliceConflict = usePhytoryExecutionStore((state) => state.resolveSliceConflict);
  const resumePausedSlice = usePhytoryExecutionStore((state) => state.resumePausedSlice);
  const rollbackNonGitSlice = usePhytoryExecutionStore((state) => state.rollbackNonGitSlice);

  const [useSliceBranch, setUseSliceBranch] = useState(false);
  const [busy, setBusy] = useState(false);

  const vm = useMemo(
    () => deriveSliceExecutionViewModel(item, sliceState, run, locale),
    [item, sliceState, run, locale],
  );

  const handleRunSingleSlice = async () => {
    if (readOnly || !phytoryWorkspaceId || busy) return;
    setBusy(true);
    try {
      const branchMode: SingleSliceBranchMode = useSliceBranch ? 'slice-branch' : 'current';
      const res = await startSingleSliceExecution(phytoryWorkspaceId, item.id, {
        branchMode,
      });
      applyPhytorySnapshot(res.snapshot);
      notify('success', copy.notifySingleDispatched(item.id));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleTriggerUserSkill = async () => {
    if (readOnly || !phytoryWorkspaceId || busy) return;
    setBusy(true);
    try {
      const res = vm.runId
        ? await triggerUserOnlySkill(phytoryWorkspaceId, vm.runId, item.id)
        : await startSingleSliceExecution(phytoryWorkspaceId, item.id, {
            userConfirmed: true,
            branchMode: useSliceBranch ? 'slice-branch' : 'current',
          });
      applyPhytorySnapshot(res.snapshot);
      notify('success', copy.notifyUserSkillTriggered(vm.awaitingUserSkill ?? vm.boundSkill ?? ''));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleResolveConflict = async (action: ConflictResolutionAction) => {
    if (readOnly || !phytoryWorkspaceId || !vm.runId || busy) return;
    setBusy(true);
    try {
      const res = await resolveSliceConflict(phytoryWorkspaceId, vm.runId, item.id, action);
      applyPhytorySnapshot(res.snapshot);
      notify('info', copy.notifyConflictResolved(item.id, execCopy.conflictActionLabels[action]));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleResumeFused = async () => {
    if (readOnly || !phytoryWorkspaceId || !vm.runId || busy) return;
    setBusy(true);
    try {
      const res = await resumePausedSlice(phytoryWorkspaceId, vm.runId, item.id);
      applyPhytorySnapshot(res.snapshot);
      notify('info', copy.notifyResumedFused(item.id));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleRollback = async () => {
    if (readOnly || !phytoryWorkspaceId || !vm.runId || busy) return;
    setBusy(true);
    try {
      const res = await rollbackNonGitSlice(phytoryWorkspaceId, vm.runId, item.id);
      applyPhytorySnapshot(res.snapshot);
      notify('info', copy.notifyRolledBack(item.id, res.restoredCount, res.removedCount));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const canRunDirect = !readOnly && item.state === 'open' && !isBlocked && !vm.showUserOnlyGate;

  return (
    <div className="wb-slice-exec-panel nodrag nopan" data-slice-exec-panel={item.id}>
      <div className="wb-slice-exec-meta">
        {vm.boundSkill ? (
          <span
            className={`wb-exec-pill ${vm.isUserOnlySkill ? 'wb-exec-pill--user-only' : 'wb-exec-pill--composable'}`}
            data-slice-bound-skill={vm.boundSkill}
            data-slice-skill-policy={vm.isUserOnlySkill ? 'user-only' : 'composable'}
          >
            /{vm.boundSkill} · {vm.isUserOnlySkill ? copy.skillPolicyUserOnly : copy.skillPolicyComposable}
          </span>
        ) : null}
        {vm.dispatchLabel ? (
          <span className="wb-exec-pill wb-exec-pill--dispatch" data-slice-dispatch-mode={vm.dispatchMode ?? ''}>
            {vm.dispatchLabel}
          </span>
        ) : null}
        {vm.branchName ? (
          <span className="wb-exec-pill wb-exec-pill--branch">{vm.branchName}</span>
        ) : null}
        {vm.sandboxCwd ? (
          <span className="wb-exec-pill wb-exec-pill--non-git-sandbox" title={vm.sandboxCwd}>
            {copy.sandboxCwdPill}
          </span>
        ) : null}
      </div>

      {canRunDirect ? (
        <div className="wb-slice-direct-run">
          <label className="wb-exec-check-label">
            <input
              type="checkbox"
              data-slice-branch-toggle={item.id}
              checked={useSliceBranch}
              onChange={(event) => setUseSliceBranch(event.target.checked)}
            />
            <span>{copy.sliceBranchToggle}</span>
          </label>
          <button
            type="button"
            className="wb-work-mini-btn wb-exec-run-btn"
            data-slice-run-implement={item.id}
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation();
              void handleRunSingleSlice();
            }}
          >
            {busy ? copy.runningSlice : copy.runSliceBtn}
          </button>
        </div>
      ) : null}

      {vm.showUserOnlyGate && vm.awaitingUserSkill ? (
        <div className="wb-exec-gate-box wb-exec-gate-box--user-skill" data-slice-user-only-gate={vm.awaitingUserSkill}>
          <div className="wb-exec-gate-title">
            {copy.userOnlyGateTitle(vm.awaitingUserSkill)}
          </div>
          <div className="wb-exec-gate-desc">
            {copy.userOnlyGateDescBefore}<code>user-only</code>{copy.userOnlyGateDescAfter}
          </div>
          {!readOnly ? (
            <button
              type="button"
              className="wb-work-mini-btn wb-exec-user-trigger-btn"
              data-slice-trigger-user-skill={item.id}
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                void handleTriggerUserSkill();
              }}
            >
              {busy ? copy.startingSkill : copy.triggerSkillBtn(vm.awaitingUserSkill)}
            </button>
          ) : null}
        </div>
      ) : null}

      {vm.brake1Visible ? (
        <div
          className={`wb-exec-brake1-box wb-exec-brake1-box--${vm.brake1Status ?? 'running'}`}
          data-slice-brake1-panel={item.id}
          data-slice-brake1-status={vm.brake1Status ?? 'running'}
        >
          <div className="wb-exec-brake1-header">
            <strong>{copy.brake1Heading}</strong>
            {vm.brake1RoundLabel ? (
              <span className="wb-exec-round-pill" data-slice-brake1-round={vm.brake1RoundLabel}>
                {vm.brake1RoundLabel}
              </span>
            ) : null}
          </div>
          {vm.brake1Summary ? <div className="wb-exec-brake1-summary">{vm.brake1Summary}</div> : null}
          {vm.brake1Checks.length > 0 ? (
            <div className="wb-exec-check-list">
              {vm.brake1Checks.map((chk) => (
                <span
                  key={chk.id}
                  className={`wb-exec-check-chip wb-exec-check-chip--${chk.status}`}
                  data-brake1-check={chk.id}
                  data-brake1-check-status={chk.status}
                  title={chk.summary}
                >
                  {chk.name} · {execCopy.checkStatusLabels[chk.status] ?? chk.status}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {vm.showFuseAlert ? (
        <div className="wb-exec-gate-box wb-exec-gate-box--danger" data-slice-fuse-alert={item.id} role="alert">
          <div className="wb-exec-gate-title">{copy.fuseTitle}</div>
          {vm.failureLogs.length > 0 ? (
            <pre className="wb-exec-log-pre" data-slice-fuse-logs={item.id}>
              {vm.failureLogs.join('\n')}
            </pre>
          ) : null}
          {!readOnly && vm.runId ? (
            <button
              type="button"
              className="wb-work-mini-btn"
              data-slice-resume-fused={item.id}
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                void handleResumeFused();
              }}
            >
              {copy.resumeBrake1Btn}
            </button>
          ) : null}
        </div>
      ) : null}

      {vm.showConflictAlert ? (
        <div className="wb-exec-gate-box wb-exec-gate-box--danger" data-slice-conflict-panel={item.id} role="alert">
          <div className="wb-exec-gate-title">{vm.conflictTitle}</div>
          <div className="wb-exec-gate-desc">
            {copy.conflictDesc}
          </div>
          <ul className="wb-exec-conflict-list" data-slice-conflict-files={vm.conflictFiles.join(',')}>
            {vm.conflictFiles.map((file) => (
              <li key={file}><code>{file}</code></li>
            ))}
          </ul>
          {!readOnly && vm.runId ? (
            <div className="wb-exec-conflict-actions">
              {vm.conflictActions.map((action) => (
                <button
                  key={action}
                  type="button"
                  className="wb-work-mini-btn"
                  data-slice-conflict-action={action}
                  disabled={busy}
                  onClick={(event) => {
                    event.stopPropagation();
                    void handleResolveConflict(action);
                  }}
                >
                  {execCopy.conflictActionLabels[action]}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {vm.showTakeoverBanner ? (
        <div className="wb-exec-gate-box wb-exec-gate-box--takeover" data-slice-takeover-banner={item.id}>
          <div className="wb-exec-gate-title">{copy.takeoverTitle}</div>
          {vm.takeoverReason ? <div className="wb-exec-gate-desc">{vm.takeoverReason}</div> : null}
          {!readOnly && vm.runId ? (
            <button
              type="button"
              className="wb-work-mini-btn"
              data-slice-resume-takeover={item.id}
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                void handleResumeFused();
              }}
            >
              {copy.resumeTakeoverBtn}
            </button>
          ) : null}
        </div>
      ) : null}

      {vm.showRollbackButton && !readOnly ? (
        <div className="wb-slice-rollback-row">
          <button
            type="button"
            className="wb-work-mini-btn"
            data-slice-rollback={item.id}
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation();
              void handleRollback();
            }}
          >
            {copy.rollbackBtn}
          </button>
        </div>
      ) : null}
    </div>
  );
}
