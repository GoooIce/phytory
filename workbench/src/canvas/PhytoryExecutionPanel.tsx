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
  cleanupExecutionRunApi,
  resolveSliceConflictApi,
  resumePausedSliceApi,
  rollbackNonGitSliceApi,
  startSingleSliceExecutionApi,
  startSpecExecutionApi,
  triggerUserOnlySkillApi,
} from '../lib/phytory-execution-client.ts';
import {
  deriveSliceExecutionViewModel,
  deriveSpecExecutionBannerModel,
} from '../lib/phytory-execution-flow.ts';
import { usePhytoryExecutionStore } from '../lib/phytory-execution-store.ts';
import { useWorkbench } from '../store.ts';
import { SpecReviewDeliveryPanel } from './PhytoryReviewDeliveryPanel.tsx';

const CHECK_STATUS_LABEL: Record<string, string> = {
  pass: '通过',
  fail: '失败',
  not_run: '未触发',
};

const CONFLICT_ACTION_LABELS: Record<ConflictResolutionAction, string> = {
  'top-level-session': '顶层会话消解',
  'external-editor-reverify': '外部修改后重验',
  rerun: '清理重跑',
};

export function SpecExecutionBar({
  region,
}: {
  region: PhytoryRegionFrameMeta;
}) {
  const readOnly = useWorkbench((state) => state.readOnly);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const applyPhytorySnapshot = useWorkbench((state) => state.applyPhytorySnapshot);
  const notify = useWorkbench((state) => state.notify);

  const trackInfo = usePhytoryExecutionStore((state) => state.trackInfo);
  const runsById = usePhytoryExecutionStore((state) => state.runsById);
  const latestRunIdBySpec = usePhytoryExecutionStore((state) => state.latestRunIdBySpec);
  const refreshWorkspaceRuns = usePhytoryExecutionStore((state) => state.refreshWorkspaceRuns);
  const upsertRun = usePhytoryExecutionStore((state) => state.upsertRun);

  const specRef = region.workItemId || region.slug;
  const latestRunId = latestRunIdBySpec[specRef] ?? latestRunIdBySpec[region.slug] ?? null;
  const activeRun = latestRunId ? (runsById[latestRunId] ?? null) : null;

  const [trackMode, setTrackMode] = useState<ExecutionTrackMode>('auto');
  const [enableSharedExploration, setEnableSharedExploration] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!phytoryWorkspaceId) return;
    void refreshWorkspaceRuns(phytoryWorkspaceId, specRef);
  }, [phytoryWorkspaceId, specRef, refreshWorkspaceRuns]);

  const banner = useMemo(
    () => deriveSpecExecutionBannerModel(trackInfo, activeRun),
    [trackInfo, activeRun],
  );

  if (region.specState !== 'locked' || region.totalCount <= 0) return null;

  const handleStartSpecExecution = async () => {
    if (!phytoryWorkspaceId || busy) return;
    setBusy(true);
    try {
      const res = await startSpecExecutionApi(phytoryWorkspaceId, specRef, {
        trackMode,
        enableSharedExploration,
      });
      upsertRun(res.run);
      applyPhytorySnapshot(res.snapshot);
      notify(
        'success',
        `已启动 /implement-spec 双轨并发执行（${res.run.track === 'git-worktree' ? `集成分支 ${res.run.integrationBranch}` : '非 Git 沙箱 cwd'}）`,
      );
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleCleanupRun = async () => {
    if (!phytoryWorkspaceId || !banner.runId || busy) return;
    setBusy(true);
    try {
      const res = await cleanupExecutionRunApi(phytoryWorkspaceId, banner.runId);
      upsertRun(res.run);
      applyPhytorySnapshot(res.snapshot);
      notify('info', '已清理临时 worktree/沙箱目录与共享探索笔记');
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
            分支：{banner.integrationBranch}
          </span>
        ) : null}
        <span className="wb-exec-pill wb-exec-pill--cap" data-exec-concurrency-cap={String(banner.concurrencyLimit)}>
          AFK 并发 ≤ {banner.concurrencyLimit}
        </span>
        {banner.sharedExplorationPath ? (
          <span className="wb-exec-pill wb-exec-pill--note" data-exec-exploration-note={banner.sharedExplorationPath}>
            共享笔记：{banner.sharedExplorationCleaned ? '已清理' : '只读复用中'}
          </span>
        ) : null}
      </div>

      {banner.showWindowsAclWarning && banner.windowsAclNotice ? (
        <div className="wb-exec-windows-warning" data-exec-windows-acl-warning="partial" role="alert">
          <strong>Windows 隔离边界（partial）：</strong>
          <span>{banner.windowsAclNotice}</span>
        </div>
      ) : null}

      {!readOnly ? (
        <div className="wb-exec-spec-controls">
          <label className="wb-exec-select-label">
            <span>隔离轨：</span>
            <select
              className="wb-exec-select"
              data-exec-track-select={region.slug}
              value={trackMode}
              onChange={(event) => setTrackMode(event.target.value as ExecutionTrackMode)}
            >
              <option value="auto">自动识别双轨</option>
              {trackInfo?.isGitRepo ? <option value="git-worktree">Git Worktree</option> : null}
              <option value="non-git-sandbox">非 Git 沙箱 cwd</option>
            </select>
          </label>
          <label className="wb-exec-check-label">
            <input
              type="checkbox"
              data-exec-exploration-toggle={region.slug}
              checked={enableSharedExploration}
              onChange={(event) => setEnableSharedExploration(event.target.checked)}
            />
            <span>共享探索笔记</span>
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
            {busy ? '并发执行中…' : '运行 /implement-spec 前沿'}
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
              清理临时目录
            </button>
          ) : null}
        </div>
      ) : null}

      {banner.runId ? (
        <div className="wb-exec-summary-chips" data-exec-run-summary={banner.runId}>
          <span className="wb-exec-stat wb-exec-stat--ok">已合入 {banner.counts.merged}</span>
          {banner.counts.pausedUserSkill > 0 ? (
            <span className="wb-exec-stat wb-exec-stat--amber">待人工触发技能 {banner.counts.pausedUserSkill}</span>
          ) : null}
          {banner.counts.pausedFuse > 0 ? (
            <span className="wb-exec-stat wb-exec-stat--danger">2 轮熔断 {banner.counts.pausedFuse}</span>
          ) : null}
          {banner.counts.pausedConflict > 0 ? (
            <span className="wb-exec-stat wb-exec-stat--danger">局部冲突暂停 {banner.counts.pausedConflict}</span>
          ) : null}
          {banner.counts.pausedTakeover > 0 ? (
            <span className="wb-exec-stat wb-exec-stat--amber">顶层接管 {banner.counts.pausedTakeover}</span>
          ) : null}
        </div>
      ) : null}

      <SpecReviewDeliveryPanel region={region} activeRun={activeRun} />
    </div>
  );
}

export function SliceExecutionStatus({
  item,
  isBlocked,
  readOnly,
}: {
  item: WorkItemRecord;
  isBlocked: boolean;
  readOnly: boolean;
}) {
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const applyPhytorySnapshot = useWorkbench((state) => state.applyPhytorySnapshot);
  const notify = useWorkbench((state) => state.notify);

  const runsById = usePhytoryExecutionStore((state) => state.runsById);
  const latestRunIdBySlice = usePhytoryExecutionStore((state) => state.latestRunIdBySlice);
  const upsertRun = usePhytoryExecutionStore((state) => state.upsertRun);

  const runId = latestRunIdBySlice[item.id] ?? null;
  const run = runId ? (runsById[runId] ?? null) : null;
  const sliceState = run?.slices?.[item.id] ?? null;

  const [useSliceBranch, setUseSliceBranch] = useState(false);
  const [busy, setBusy] = useState(false);

  const vm = useMemo(
    () => deriveSliceExecutionViewModel(item, sliceState, run),
    [item, sliceState, run],
  );

  const handleRunSingleSlice = async () => {
    if (!phytoryWorkspaceId || busy) return;
    setBusy(true);
    try {
      const branchMode: SingleSliceBranchMode = useSliceBranch ? 'slice-branch' : 'current';
      const res = await startSingleSliceExecutionApi(phytoryWorkspaceId, item.id, {
        branchMode,
      });
      upsertRun(res.run);
      applyPhytorySnapshot(res.snapshot);
      notify('success', `切片 ${item.id} 已完成单票 /implement 调度`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleTriggerUserSkill = async () => {
    if (!phytoryWorkspaceId || busy) return;
    setBusy(true);
    try {
      const res = vm.runId
        ? await triggerUserOnlySkillApi(phytoryWorkspaceId, vm.runId, item.id)
        : await startSingleSliceExecutionApi(phytoryWorkspaceId, item.id, {
            userConfirmed: true,
            branchMode: useSliceBranch ? 'slice-branch' : 'current',
          });
      upsertRun(res.run);
      applyPhytorySnapshot(res.snapshot);
      notify('success', `已按人工点击在顶层 Fresh 会话触发 /${vm.awaitingUserSkill ?? vm.boundSkill}`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleResolveConflict = async (action: ConflictResolutionAction) => {
    if (!phytoryWorkspaceId || !vm.runId || busy) return;
    setBusy(true);
    try {
      const res = await resolveSliceConflictApi(phytoryWorkspaceId, vm.runId, item.id, action);
      upsertRun(res.run);
      applyPhytorySnapshot(res.snapshot);
      notify('info', `切片 ${item.id} 已执行冲突处理：${CONFLICT_ACTION_LABELS[action]}`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleResumeFused = async () => {
    if (!phytoryWorkspaceId || !vm.runId || busy) return;
    setBusy(true);
    try {
      const res = await resumePausedSliceApi(phytoryWorkspaceId, vm.runId, item.id);
      upsertRun(res.run);
      applyPhytorySnapshot(res.snapshot);
      notify('info', `切片 ${item.id} 已重新进入顶层验证流程`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleRollback = async () => {
    if (!phytoryWorkspaceId || !vm.runId || busy) return;
    setBusy(true);
    try {
      const res = await rollbackNonGitSliceApi(phytoryWorkspaceId, vm.runId, item.id);
      applyPhytorySnapshot(res.snapshot);
      notify('info', `已从合入前备份回滚切片 ${item.id}（恢复 ${res.restoredCount} 项，清理 ${res.removedCount} 项）`);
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
            /{vm.boundSkill} · {vm.isUserOnlySkill ? '仅人工触发' : '可组合调用'}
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
            沙箱 cwd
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
            <span>单票独立分支</span>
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
            {busy ? '执行中…' : '执行 /implement'}
          </button>
        </div>
      ) : null}

      {vm.showUserOnlyGate && vm.awaitingUserSkill ? (
        <div className="wb-exec-gate-box wb-exec-gate-box--user-skill" data-slice-user-only-gate={vm.awaitingUserSkill}>
          <div className="wb-exec-gate-title">
            人工门禁：等待手动触发 /{vm.awaitingUserSkill}
          </div>
          <div className="wb-exec-gate-desc">
            该技能属于 <code>user-only</code> 科研专项技能，并发执行到达此处时自动停住，不会静默运行。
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
              {busy ? '启动中…' : `点击人工触发 /${vm.awaitingUserSkill}`}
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
            <strong>刹车 1 · 确定性门禁</strong>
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
                  {chk.name} · {CHECK_STATUS_LABEL[chk.status] ?? chk.status}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {vm.showFuseAlert ? (
        <div className="wb-exec-gate-box wb-exec-gate-box--danger" data-slice-fuse-alert={item.id} role="alert">
          <div className="wb-exec-gate-title">待人工介入 · 刹车 1 已达 2 轮熔断上限</div>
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
              人工修复后重跑刹车 1
            </button>
          ) : null}
        </div>
      ) : null}

      {vm.showConflictAlert ? (
        <div className="wb-exec-gate-box wb-exec-gate-box--danger" data-slice-conflict-panel={item.id} role="alert">
          <div className="wb-exec-gate-title">{vm.conflictTitle}</div>
          <div className="wb-exec-gate-desc">
            仅暂停本切片，其余无阻塞依赖的前沿切片继续推进。冲突清单：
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
                  {CONFLICT_ACTION_LABELS[action]}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {vm.showTakeoverBanner ? (
        <div className="wb-exec-gate-box wb-exec-gate-box--takeover" data-slice-takeover-banner={item.id}>
          <div className="wb-exec-gate-title">已切回顶层交互会话等待接管</div>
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
              确认后继续顶层执行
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
            从合入前快照回滚
          </button>
        </div>
      ) : null}
    </div>
  );
}
