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
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';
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
  readOnly: readOnlyProp,
}: {
  region: PhytoryRegionFrameMeta;
  readOnly?: boolean;
}) {
  const storeBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const regionArchived = useWorkbench((state) => Boolean(state.nodes.find((n) => n.id === region.regionId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeBlocked || regionArchived);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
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
    () => deriveSpecExecutionBannerModel(trackInfo, activeRun),
    [trackInfo, activeRun],
  );

  if (region.specState !== 'locked' || region.totalCount <= 0) return null;

  const handleStartSpecExecution = async () => {
    if (readOnly || !phytoryWorkspaceId || busy) return;
    setBusy(true);
    try {
      const outcome = await defaultWorkspaceBindingCoordinator.runWorkItemWrite({
        workspaceId: phytoryWorkspaceId,
        workItemId: region.workItemId ?? specRef,
        conflictClass: 'intent',
        execute: (ctx) => {
          const snap = ctx.freshSnapshot ?? useWorkbench.getState().phytorySnapshot;
          const spec = snap?.workItems.find((w) => w.kind === 'spec' && (w.id === specRef || w.slug === specRef));
          return startSpecExecution(phytoryWorkspaceId, specRef, {
            trackMode,
            ...(spec?.etag ? { expectedEtag: spec.etag } : {}),
          });
        },
        reverifyOnConflict: (freshSnapshot) => {
          const spec = freshSnapshot.workItems.find((w) => w.kind === 'spec' && (w.id === specRef || w.slug === specRef));
          if (!spec) {
            return { retry: false, notice: '规格已不存在，已同步最新工作区快照' };
          }
          if (spec.state !== 'locked') {
            return { retry: false, notice: `规格状态已变为 ${spec.state}，已中止自动重试` };
          }
          return { retry: true };
        },
      });
      if (outcome.ok) {
        const res = outcome.value;
        notify(
          'success',
          `已启动 /implement-spec 按前沿顺序执行（${res.run.track === 'git-worktree' ? `集成分支 ${res.run.integrationBranch}` : '非 Git 沙箱 cwd'}）`,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCleanupRun = async () => {
    if (readOnly || !phytoryWorkspaceId || !banner.runId || busy) return;
    const startState = useWorkbench.getState();
    const capturedProjectId = startState.projectId;
    const capturedEpoch = startState.bindingEpoch;
    setBusy(true);
    try {
      const res = await cleanupExecutionRun(phytoryWorkspaceId, banner.runId);
      defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot(phytoryWorkspaceId, res.snapshot, {
        projectId: capturedProjectId,
        bindingEpoch: capturedEpoch,
      });
      notify('info', '已清理临时 worktree/沙箱目录');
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
            {busy ? '顺序执行中…' : '运行 /implement-spec 前沿'}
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
  const storeBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const nodeArchived = useWorkbench((state) => Boolean(state.nodes.find((n) => n.id === workItemNodeId(item.id))?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeBlocked || nodeArchived);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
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
    () => deriveSliceExecutionViewModel(item, sliceState, run),
    [item, sliceState, run],
  );

  const verifySliceLockHolder = (
    freshSnapshot: NonNullable<ReturnType<typeof useWorkbench.getState>['phytorySnapshot']>,
    expectedHolder: string | null,
    expectedLeaseRunId: string | null,
    requireOpen = false,
  ): { retry: true } | { retry: false; notice: string } => {
    const freshSlice = freshSnapshot.workItems.find((w) => w.id === item.id);
    if (!freshSlice) {
      return { retry: false, notice: `执行切片 ${item.id} 已被外部移除，已刷新画布` };
    }
    if (requireOpen && freshSlice.state !== 'open') {
      return { retry: false, notice: `执行切片 ${item.id} 状态已变为 ${freshSlice.state}，已中止重试` };
    }
    if ((freshSlice.claimedBy ?? null) !== expectedHolder) {
      return { retry: false, notice: `执行切片 ${item.id} 锁持有者已变更为 ${freshSlice.claimedBy ?? '无'}，已取消自动重试` };
    }
    const freshLease = freshSnapshot.activeLeases?.[item.id];
    const freshLeaseHolder = freshLease?.runId ?? null;
    if (expectedLeaseRunId !== freshLeaseHolder) {
      return { retry: false, notice: `执行切片 ${item.id} 租约已变更（${freshLeaseHolder ?? '已释放'}），已取消自动重试` };
    }
    return { retry: true };
  };

  const currentLeaseRunId = () => (
    useWorkbench.getState().phytorySnapshot?.activeLeases?.[item.id]?.runId ?? null
  );

  const handleRunSingleSlice = async () => {
    if (readOnly || !phytoryWorkspaceId || busy) return;
    const expectedHolder = item.claimedBy ?? null;
    const expectedLease = currentLeaseRunId();
    setBusy(true);
    try {
      const branchMode: SingleSliceBranchMode = useSliceBranch ? 'slice-branch' : 'current';
      const outcome = await defaultWorkspaceBindingCoordinator.runWorkItemWrite({
        workspaceId: phytoryWorkspaceId,
        workItemId: item.id,
        conflictClass: 'intent',
        execute: (ctx) => {
          const freshSlice = ctx.freshSnapshot?.workItems.find((w) => w.id === item.id);
          return startSingleSliceExecution(phytoryWorkspaceId, item.id, {
            branchMode,
            expectedEtag: freshSlice?.etag ?? item.etag,
          });
        },
        reverifyOnConflict: (freshSnapshot) => verifySliceLockHolder(freshSnapshot, expectedHolder, expectedLease, true),
      });
      if (outcome.ok) {
        notify('success', `切片 ${item.id} 已完成单票 /implement 调度`);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleTriggerUserSkill = async () => {
    if (readOnly || !phytoryWorkspaceId || busy) return;
    const expectedHolder = item.claimedBy ?? null;
    const expectedLease = currentLeaseRunId();
    setBusy(true);
    try {
      const outcome = await defaultWorkspaceBindingCoordinator.runWorkItemWrite({
        workspaceId: phytoryWorkspaceId,
        workItemId: item.id,
        conflictClass: 'intent',
        execute: (ctx) => {
          const freshSlice = ctx.freshSnapshot?.workItems.find((w) => w.id === item.id);
          const expectedEtag = freshSlice?.etag ?? item.etag;
          return vm.runId
            ? triggerUserOnlySkill(phytoryWorkspaceId, vm.runId, item.id, { expectedEtag })
            : startSingleSliceExecution(phytoryWorkspaceId, item.id, {
                userConfirmed: true,
                branchMode: useSliceBranch ? 'slice-branch' : 'current',
                expectedEtag,
              });
        },
        reverifyOnConflict: (freshSnapshot) => verifySliceLockHolder(freshSnapshot, expectedHolder, expectedLease),
      });
      if (outcome.ok) {
        notify('success', `已按人工点击在顶层 Fresh 会话触发 /${vm.awaitingUserSkill ?? vm.boundSkill}`);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResolveConflict = async (action: ConflictResolutionAction) => {
    if (readOnly || !phytoryWorkspaceId || !vm.runId || busy) return;
    const expectedHolder = item.claimedBy ?? null;
    const expectedLease = currentLeaseRunId();
    const runId = vm.runId;
    setBusy(true);
    try {
      const outcome = await defaultWorkspaceBindingCoordinator.runWorkItemWrite({
        workspaceId: phytoryWorkspaceId,
        workItemId: item.id,
        conflictClass: 'intent',
        execute: (ctx) => {
          const freshSlice = ctx.freshSnapshot?.workItems.find((w) => w.id === item.id);
          return resolveSliceConflict(phytoryWorkspaceId, runId, item.id, action, {
            expectedEtag: freshSlice?.etag ?? item.etag,
          });
        },
        reverifyOnConflict: (freshSnapshot) => verifySliceLockHolder(freshSnapshot, expectedHolder, expectedLease),
      });
      if (outcome.ok) {
        notify('info', `切片 ${item.id} 已执行冲突处理：${CONFLICT_ACTION_LABELS[action]}`);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResumeFused = async () => {
    if (readOnly || !phytoryWorkspaceId || !vm.runId || busy) return;
    const expectedHolder = item.claimedBy ?? null;
    const expectedLease = currentLeaseRunId();
    const runId = vm.runId;
    setBusy(true);
    try {
      const outcome = await defaultWorkspaceBindingCoordinator.runWorkItemWrite({
        workspaceId: phytoryWorkspaceId,
        workItemId: item.id,
        conflictClass: 'intent',
        execute: (ctx) => {
          const freshSlice = ctx.freshSnapshot?.workItems.find((w) => w.id === item.id);
          return resumePausedSlice(phytoryWorkspaceId, runId, item.id, {
            expectedEtag: freshSlice?.etag ?? item.etag,
          });
        },
        reverifyOnConflict: (freshSnapshot) => verifySliceLockHolder(freshSnapshot, expectedHolder, expectedLease),
      });
      if (outcome.ok) {
        notify('info', `切片 ${item.id} 已重新进入顶层验证流程`);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRollback = async () => {
    if (readOnly || !phytoryWorkspaceId || !vm.runId || busy) return;
    const expectedHolder = item.claimedBy ?? null;
    const expectedLease = currentLeaseRunId();
    const runId = vm.runId;
    setBusy(true);
    try {
      const outcome = await defaultWorkspaceBindingCoordinator.runWorkItemWrite({
        workspaceId: phytoryWorkspaceId,
        workItemId: item.id,
        conflictClass: 'intent',
        execute: (ctx) => {
          const freshSlice = ctx.freshSnapshot?.workItems.find((w) => w.id === item.id);
          return rollbackNonGitSlice(phytoryWorkspaceId, runId, item.id, {
            expectedEtag: freshSlice?.etag ?? item.etag,
          });
        },
        reverifyOnConflict: (freshSnapshot) => verifySliceLockHolder(freshSnapshot, expectedHolder, expectedLease),
      });
      if (outcome.ok) {
        const res = outcome.value;
        notify('info', `已从合入前备份回滚切片 ${item.id}（恢复 ${res.restoredCount} 项，清理 ${res.removedCount} 项）`);
      }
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
            该技能属于 <code>user-only</code> 科研专项技能，顺序执行到达此处时自动停住，不会静默运行。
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
            当前切片暂停，其余前沿切片等待。冲突清单：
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
