/**
 * Brake 2 Fresh independent dual-axis `/code-review` panel (Standards vs Spec strictly
 * side-by-side non-merged columns, optional user-checked read-only `/paper-review`,
 * hard 2-round fuse alert) and Brake 3 human sign-off panel with native `<dialog>`
 * boundary confirmation for Git base-branch merge (Spec #33, Ticket #42, ADR-0004).
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ExecutionRunRecord } from '../../../packages/workbench-protocols/src/phytory-execution-contract.mjs';
import {
  renderExternalPrBodyMarkdown,
  type Brake2AxisColumn,
  type PaperReviewMode,
  type PersistedDeliveryBriefRecord,
} from '../../../packages/workbench-protocols/src/phytory-review-delivery-contract.mjs';
import type { WorkItemRecord } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { writeClipboardText } from '../lib/browser-compat.ts';
import type { PhytoryRegionFrameMeta, WorkbenchNode } from '../lib/model.ts';
import { workItemNodeId } from '../lib/phytory-projection.ts';
import {
  deriveBrake2DisplayModel,
  deriveBrake3SignoffOptions,
  selectBriefBySlug,
  selectBriefError,
  selectBriefForTarget,
  selectReviewForTarget,
  selectTargetError,
  usePhytoryReviewDeliveryStore,
} from '../lib/phytory-review-delivery.ts';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';
import { DeliveryBriefCopilotSurface } from './DeliveryBriefCopilotSurface.tsx';

const FINDING_SEVERITY_LABELS: Record<string, string> = {
  blocking: '阻塞',
  warning: '提醒',
  note: '建议',
};

function DualAxisColumnCard({
  column,
  title,
  subtitle,
}: {
  column: Brake2AxisColumn;
  title: string;
  subtitle: string;
}) {
  return (
    <div
      className={`wb-b2-axis-col wb-b2-axis-col--${column.status}`}
      data-brake2-column={column.axis}
      data-brake2-axis-status={column.status}
      data-brake2-fresh={column.freshContext ? 'true' : 'false'}
    >
      <div className="wb-b2-axis-head">
        <div>
          <strong>{title}</strong>
          <div className="wb-b2-axis-sub">{subtitle}</div>
        </div>
        <span className={`wb-b2-status-pill wb-b2-status-pill--${column.status}`}>
          {column.status === 'pass' ? '通过' : '存在阻塞'}
        </span>
      </div>
      <p className="wb-b2-axis-summary">{column.summary}</p>
      {column.findings.length > 0 ? (
        <ul className="wb-b2-finding-list">
          {column.findings.map((f) => (
            <li key={f.id} className={`wb-b2-finding wb-b2-finding--${f.severity}`}>
              <div className="wb-b2-finding-top">
                <span className={`wb-b2-sev wb-b2-sev--${f.severity}`}>
                  {FINDING_SEVERITY_LABELS[f.severity] ?? f.severity}
                </span>
                <strong>{f.title}</strong>
              </div>
              <div className="wb-b2-finding-loc"><code>{f.location}</code></div>
              <div className="wb-b2-finding-detail">{f.detail}</div>
            </li>
          ))}
        </ul>
      ) : (
        <div className="wb-b2-clean-note">未检出阻塞或异常项</div>
      )}
    </div>
  );
}

/**
 * Native `<dialog>` Boundary Confirmation before mutating user's Git base branch.
 */
function Brake3MergeBoundaryDialog({
  open,
  targetSlug,
  baseBranch,
  sourceBranch,
  brief,
  busy,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  targetSlug: string;
  baseBranch: string;
  sourceBranch: string;
  brief: PersistedDeliveryBriefRecord | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  const doorType = brief?.payload?.merge_danger.door_type ?? 'two-way';
  const blastSummary = brief?.payload?.merge_danger.blast_radius.summary ?? '请确认已完成交付证据与影响半径核查。';

  return (
    <dialog
      ref={dialogRef}
      className="wb-confirm wb-confirm--boundary wb-brake3-dialog"
      aria-labelledby={titleId}
      data-confirm-dialog=""
      data-brake3-merge-dialog={targetSlug}
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      {open ? (
        <>
          <h1 id={titleId} className="wb-confirm-title">
            边界确认：合并集成分支至基础分支
          </h1>
          <p className="wb-confirm-summary">
            此操作会将集成分支 <code>{sourceBranch}</code> 合并进基础分支 <code>{baseBranch}</code>，同时自动清理临时 <code>git worktree</code> 与运行目录。
          </p>
          <ul className="wb-confirm-impact-list">
            <li>门类型：{doorType === 'one-way' ? '单向门（one-way · 回退成本高）' : '双向门（two-way · 可回退）'}</li>
            <li>影响半径：{blastSummary}</li>
            <li>如希望改走外部 GitHub Pull Request 审核，请点击取消并改选「保留集成分支并复制 PR 正文」。</li>
          </ul>
          <div className="wb-confirm-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              data-brake3-merge-cancel={targetSlug}
              disabled={busy}
              onClick={onCancel}
            >
              取消（保留基础分支不变）
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--danger"
              data-brake3-merge-confirm={targetSlug}
              disabled={busy}
              onClick={onConfirm}
            >
              {busy ? '正在合并并清理…' : `确认合并至 ${baseBranch}`}
            </button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}

export function SpecReviewDeliveryPanel({
  region,
  activeRun,
  readOnly: readOnlyProp,
}: {
  region: PhytoryRegionFrameMeta;
  activeRun: ExecutionRunRecord | null;
  readOnly?: boolean;
}) {
  const storeBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const regionArchived = useWorkbench((state) => Boolean(state.nodes.find((n) => n.id === region.regionId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeBlocked || regionArchived);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const pinArtifactToCanvas = useWorkbench((state) => state.pinArtifactToCanvas);
  const select = useWorkbench((state) => state.select);
  const notify = useWorkbench((state) => state.notify);

  const specRef = region.workItemId || region.slug;
  const review = usePhytoryReviewDeliveryStore((state) => selectReviewForTarget(state, specRef, region.slug));
  const brief = usePhytoryReviewDeliveryStore((state) => selectBriefForTarget(state, specRef, region.slug));
  const targetError = usePhytoryReviewDeliveryStore((state) => selectTargetError(state, specRef, region.slug));
  const refreshTarget = usePhytoryReviewDeliveryStore((state) => state.refreshTarget);
  const runBrake2Review = usePhytoryReviewDeliveryStore((state) => state.runBrake2Review);
  const resumeBrake2Review = usePhytoryReviewDeliveryStore((state) => state.resumeBrake2Review);
  const completeBrake3Signoff = usePhytoryReviewDeliveryStore((state) => state.completeBrake3Signoff);

  const [enablePaperReview, setEnablePaperReview] = useState(false);
  const [paperReviewMode, setPaperReviewMode] = useState<Exclude<PaperReviewMode, 'off'>>('overlay');
  const [busy, setBusy] = useState(false);
  const [mergeDialogOpen, setMergeDialogOpen] = useState(false);

  useEffect(() => {
    if (!phytoryWorkspaceId) return;
    void refreshTarget(phytoryWorkspaceId, specRef, activeRun?.runId ?? null);
  }, [phytoryWorkspaceId, specRef, activeRun?.runId, refreshTarget]);

  const b2 = useMemo(() => deriveBrake2DisplayModel(review), [review]);
  const signoffOpts = useMemo(
    () => deriveBrake3SignoffOptions({
      isGitRepo: Boolean(brief?.payload?.git_delivery.is_git_repo ?? activeRun?.isGitRepo),
      baseBranch: brief?.payload?.git_delivery.base_branch ?? activeRun?.baseBranch ?? null,
      integrationBranch: brief?.payload?.git_delivery.integration_branch ?? activeRun?.integrationBranch ?? null,
      signedOff: Boolean(brief?.signedOff),
    }),
    [brief, activeRun],
  );

  const handleRunBrake2 = async () => {
    if (readOnly || !phytoryWorkspaceId || busy) return;
    const startState = useWorkbench.getState();
    const capturedProjectId = startState.projectId;
    const capturedEpoch = startState.bindingEpoch;
    setBusy(true);
    try {
      const res = await runBrake2Review(phytoryWorkspaceId, {
        runId: activeRun?.runId ?? null,
        targetKind: 'spec',
        targetId: specRef,
        paperReviewMode: enablePaperReview ? paperReviewMode : 'off',
        userConfirmedPaperReview: enablePaperReview,
        autoEmitBrief: true,
      });
      defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot(phytoryWorkspaceId, res.snapshot, {
        projectId: capturedProjectId,
        bindingEpoch: capturedEpoch,
      });
      if (res.review.fused) {
        notify('error', '刹车 2 自动返修已达 2 轮熔断上限，停在「待人工介入」态');
      } else {
        notify('success', '刹车 2 冷眼双轴复核通过，已自动生成 delivery-brief/1 交付证据摘要');
      }
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleResumeBrake2 = async () => {
    if (readOnly || !phytoryWorkspaceId || busy) return;
    const startState = useWorkbench.getState();
    const capturedProjectId = startState.projectId;
    const capturedEpoch = startState.bindingEpoch;
    setBusy(true);
    try {
      const res = await resumeBrake2Review(phytoryWorkspaceId, {
        reviewId: b2.reviewId,
        runId: activeRun?.runId ?? null,
        targetKind: 'spec',
        targetId: specRef,
        paperReviewMode: enablePaperReview ? paperReviewMode : 'off',
        userConfirmedPaperReview: enablePaperReview,
      });
      defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot(phytoryWorkspaceId, res.snapshot, {
        projectId: capturedProjectId,
        bindingEpoch: capturedEpoch,
      });
      notify(res.review.fused ? 'error' : 'success', res.review.fused ? '刹车 2 仍存在阻塞项' : '刹车 2 重跑通过，已进入刹车 3 签收');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handlePinBriefToCanvas = () => {
    if (readOnly || !brief) return;
    pinArtifactToCanvas(
      {
        id: `art-delivery-${brief.slug}`,
        category: 'deliveries',
        packId: null,
        title: brief.payload?.title ?? brief.slug,
        relativePath: brief.relativePath,
        workItemIds: [specRef],
        mtimeMs: Date.now(),
      },
      region.regionId,
    );
    notify('success', `已将交付证据摘要「${brief.slug}」钉到画布工作档`);
  };

  const handleOpenBriefInDrawer = () => {
    if (!brief) return;
    // Pin or select the delivery artifact node so CanvasRightDrawer opens the `delivery` tab cleanly
    const existing = useWorkbench.getState().nodes.find(
      (n) => n.data.phytoryPinnedArtifactPath === brief.relativePath,
    );
    if (existing) {
      select(existing.id);
    } else if (!readOnly) {
      handlePinBriefToCanvas();
    }
    window.dispatchEvent(new CustomEvent('phytory:open-delivery-drawer', { detail: { slug: brief.slug } }));
  };

  const handleSignoff = async (action: 'keep_branch_copy_pr' | 'merge_to_base' | 'signoff_non_git', boundaryConfirmed = false) => {
    if (readOnly || !phytoryWorkspaceId || busy) return;
    const startState = useWorkbench.getState();
    const capturedProjectId = startState.projectId;
    const capturedEpoch = startState.bindingEpoch;
    setBusy(true);
    try {
      const res = await completeBrake3Signoff(phytoryWorkspaceId, {
        slug: brief?.slug ?? null,
        runId: activeRun?.runId ?? null,
        targetKind: 'spec',
        targetId: specRef,
        action,
        boundaryConfirmed,
        baseBranch: signoffOpts.baseBranch,
        sourceBranch: signoffOpts.sourceBranch,
      });
      defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot(phytoryWorkspaceId, res.snapshot, {
        projectId: capturedProjectId,
        bindingEpoch: capturedEpoch,
      });
      setMergeDialogOpen(false);
      if (action === 'keep_branch_copy_pr') {
        const prText = res.prMarkdown || (brief?.payload ? renderExternalPrBodyMarkdown(brief.payload) : '');
        if (prText) {
          await writeClipboardText(prText).catch(() => {});
        }
        notify('success', '已签收结案、清理临时目录并复制 PR 正文（基础分支保持未改动）');
      } else if (action === 'merge_to_base') {
        notify('success', `已通过边界确认合并至基础分支 ${res.baseBranch ?? ''}，并清理临时目录`);
      } else {
        notify('success', '已完成刹车 3 人类签收并清理临时运行目录');
      }
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wb-review-delivery-panel nodrag nopan" data-review-delivery-panel={region.slug}>
      <div className="wb-b2-toolbar">
        <div className="wb-b2-title-row">
          <strong>刹车 2 · 冷眼双轴复核与刹车 3 交付签收</strong>
          {b2.roundLabel ? (
            <span className={`wb-b2-round-chip wb-b2-round-chip--${b2.status}`} data-brake2-round={b2.roundLabel}>
              {b2.roundLabel}
            </span>
          ) : null}
        </div>
        {!readOnly ? (
          <div className="wb-b2-controls">
            <label className="wb-exec-check-label" title="/paper-review 为 user-only 只读科研技能，需人工显式勾选">
              <input
                type="checkbox"
                data-brake2-paper-review-toggle={region.slug}
                checked={enablePaperReview}
                onChange={(event) => setEnablePaperReview(event.target.checked)}
              />
              <span>显式启用只读 /paper-review</span>
            </label>
            {enablePaperReview ? (
              <select
                className="wb-exec-select"
                data-brake2-paper-review-mode={region.slug}
                value={paperReviewMode}
                onChange={(event) => setPaperReviewMode(event.target.value as 'overlay' | 'switch')}
              >
                <option value="overlay">叠加只读审稿</option>
                <option value="switch">切换只读审稿</option>
              </select>
            ) : null}
            <button
              type="button"
              className="wb-work-mini-btn wb-exec-run-btn"
              data-brake2-run={region.slug}
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                void handleRunBrake2();
              }}
            >
              {busy ? '复核中…' : '运行刹车 2 /code-review'}
            </button>
          </div>
        ) : null}
      </div>

      {targetError ? (
        <div className="wb-exec-gate-box wb-exec-gate-box--danger" data-review-delivery-error={region.slug} role="alert">
          {targetError}
        </div>
      ) : null}

      {b2.standardsColumn && b2.specColumn ? (
        <div className="wb-b2-columns" data-brake2-dual-columns={region.slug}>
          <DualAxisColumnCard
            column={b2.standardsColumn}
            title="Standards 轴"
            subtitle="代码规范 · 架构边界 · 坏味道（冷眼独立）"
          />
          <DualAxisColumnCard
            column={b2.specColumn}
            title="Spec 轴"
            subtitle="冻结规格 · 切片验收契约（冷眼独立）"
          />
        </div>
      ) : null}

      {b2.paperReview ? (
        <div className="wb-b2-paper-review-box" data-brake2-paper-review="readonly">
          <div className="wb-b2-paper-head">
            <strong>只读 /paper-review（{b2.paperReviewMode === 'switch' ? '切换模式' : '叠加模式'} · 未修改原稿）</strong>
            <span>
              major {b2.paperReview.summary.major} · minor {b2.paperReview.summary.minor} · polish {b2.paperReview.summary.polish}
            </span>
          </div>
          {b2.paperReview.items.length > 0 ? (
            <ul className="wb-b2-finding-list">
              {b2.paperReview.items.map((item) => (
                <li key={item.id} className="wb-b2-finding">
                  <strong>[{item.severity}] {item.location}</strong>：{item.issue}
                </li>
              ))}
            </ul>
          ) : (
            <div className="wb-b2-clean-note">只读论文审稿未发现需处理的审稿问题。</div>
          )}
        </div>
      ) : null}

      {b2.isFused ? (
        <div className="wb-exec-gate-box wb-exec-gate-box--danger" data-brake2-fuse-alert={region.slug} role="alert">
          <div className="wb-exec-gate-title">待人工介入 · 刹车 2 已达 2 轮熔断上限</div>
          {b2.summaryText ? <div className="wb-exec-gate-desc">{b2.summaryText}</div> : null}
          {!readOnly ? (
            <button
              type="button"
              className="wb-work-mini-btn"
              data-brake2-resume={region.slug}
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                void handleResumeBrake2();
              }}
            >
              人工修复后重跑刹车 2
            </button>
          ) : null}
        </div>
      ) : null}

      {brief ? (
        <div className="wb-b3-brief-wrap" data-brake3-brief-card={brief.slug}>
          <DeliveryBriefCopilotSurface
            brief={brief}
            variant="compact"
            onOpenDrawer={handleOpenBriefInDrawer}
            {...(!readOnly ? { onPinToCanvas: handlePinBriefToCanvas } : {})}
          />

          <div className="wb-b3-signoff-bar" data-brake3-signoff-bar={region.slug}>
            <div className="wb-b3-signoff-notice">{signoffOpts.baseBranchNotice}</div>
            {!readOnly && !signoffOpts.signedOff ? (
              <div className="wb-b3-signoff-actions">
                {signoffOpts.isGitRepo ? (
                  <>
                    <button
                      type="button"
                      className="wb-work-mini-btn wb-b3-btn-merge"
                      data-brake3-merge-base={region.slug}
                      disabled={busy || !signoffOpts.canMergeToBase}
                      onClick={(event) => {
                        event.stopPropagation();
                        setMergeDialogOpen(true);
                      }}
                    >
                      合并至基础分支
                    </button>
                    <button
                      type="button"
                      className="wb-work-mini-btn wb-b3-btn-keep"
                      data-brake3-keep-branch={region.slug}
                      disabled={busy}
                      onClick={(event) => {
                        event.stopPropagation();
                        void handleSignoff('keep_branch_copy_pr', false);
                      }}
                    >
                      保留集成分支并复制 PR 正文
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="wb-work-mini-btn wb-exec-run-btn"
                    data-brake3-signoff-nongit={region.slug}
                    disabled={busy}
                    onClick={(event) => {
                      event.stopPropagation();
                      void handleSignoff('signoff_non_git', false);
                    }}
                  >
                    签收结案并清理运行目录
                  </button>
                )}
              </div>
            ) : null}
          </div>

          <Brake3MergeBoundaryDialog
            open={mergeDialogOpen}
            targetSlug={region.slug}
            baseBranch={signoffOpts.baseBranch ?? 'main'}
            sourceBranch={signoffOpts.sourceBranch ?? ''}
            brief={brief}
            busy={busy}
            onCancel={() => setMergeDialogOpen(false)}
            onConfirm={() => { void handleSignoff('merge_to_base', true); }}
          />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Slice-level Brake 2 / Early Brake 3 Human Gate controls for single-ticket `/implement`
 * and high-risk slices declaring `require_human_gate: true`.
 */
export function SliceReviewDeliveryPanel({
  item,
  readOnly: readOnlyProp,
}: {
  item: WorkItemRecord;
  readOnly?: boolean;
}) {
  const storeBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const nodeArchived = useWorkbench((state) => Boolean(state.nodes.find((n) => n.id === workItemNodeId(item.id))?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeBlocked || nodeArchived);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const notify = useWorkbench((state) => state.notify);
  const runBrake2Review = usePhytoryReviewDeliveryStore((state) => state.runBrake2Review);
  const review = usePhytoryReviewDeliveryStore((state) => selectReviewForTarget(state, item.id));
  const brief = usePhytoryReviewDeliveryStore((state) => selectBriefForTarget(state, item.id));

  const [busy, setBusy] = useState(false);

  const isEarlyHumanGate = Boolean(
    item.requireHumanGate && (item.brakeStage === 'brake3' || item.pauseReason === 'awaiting_human_gate'),
  );
  const canRunSliceBrake2 = !readOnly && (item.brakeStage === 'brake2' || item.state === 'done');

  if (!isEarlyHumanGate && !review && !brief && !canRunSliceBrake2) return null;

  const handleRunSliceBrake2 = async () => {
    if (readOnly || !phytoryWorkspaceId || busy) return;
    const startState = useWorkbench.getState();
    const capturedProjectId = startState.projectId;
    const capturedEpoch = startState.bindingEpoch;
    setBusy(true);
    try {
      const res = await runBrake2Review(phytoryWorkspaceId, {
        targetKind: 'slice',
        targetId: item.id,
        autoEmitBrief: true,
      });
      defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot(phytoryWorkspaceId, res.snapshot, {
        projectId: capturedProjectId,
        bindingEpoch: capturedEpoch,
      });
      notify(res.review.fused ? 'error' : 'success', res.review.fused ? '单票刹车 2 触发 2 轮熔断' : '单票刹车 2 通过，已产出交付摘要');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wb-slice-b23-panel nodrag nopan" data-slice-b23-panel={item.id}>
      {isEarlyHumanGate ? (
        <div className="wb-exec-gate-box wb-exec-gate-box--user-skill" data-slice-human-gate-brake3={item.id}>
          <div className="wb-exec-gate-title">高风险切片提前停在刹车 3（require_human_gate: true）</div>
          <div className="wb-exec-gate-desc">该切片已通过刹车 1，按 Frontmatter 声明提前交由人工检查并签收。</div>
        </div>
      ) : null}

      {canRunSliceBrake2 && !brief ? (
        <button
          type="button"
          className="wb-work-mini-btn"
          data-slice-run-brake2={item.id}
          disabled={busy}
          onClick={(event) => {
            event.stopPropagation();
            void handleRunSliceBrake2();
          }}
        >
          {busy ? '双轴复核中…' : '单票运行刹车 2 /code-review'}
        </button>
      ) : null}

      {brief ? (
        <DeliveryBriefCopilotSurface
          brief={brief}
          variant="compact"
          onOpenDrawer={() => {
            const nodeId = workItemNodeId(item.id);
            useWorkbench.getState().select(nodeId);
            window.dispatchEvent(new CustomEvent('phytory:open-delivery-drawer', { detail: { slug: brief.slug } }));
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Right-drawer precision reading panel for `delivery-brief/1` (`variant="drawer"`).
 */
export function DeliveryBriefDrawerPanel({
  node,
  workspaceId,
  readOnly: readOnlyProp,
}: {
  node: WorkbenchNode;
  workspaceId: string | null;
  readOnly?: boolean;
}) {
  const storeBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const readOnly = Boolean(readOnlyProp || storeBlocked || node.data.archived);
  const latestBriefSlugByTarget = usePhytoryReviewDeliveryStore((state) => state.latestBriefSlugByTarget);
  const loadBriefBySlug = usePhytoryReviewDeliveryStore((state) => state.loadBriefBySlug);
  const pinArtifactToCanvas = useWorkbench((state) => state.pinArtifactToCanvas);
  const notify = useWorkbench((state) => state.notify);

  const resolvedSlug = useMemo(() => {
    const pinnedPath = node.data.phytoryPinnedArtifactPath ?? node.data.phytoryPinnedArtifact?.relativePath;
    if (pinnedPath && pinnedPath.includes('/deliveries/')) {
      return (pinnedPath.split('/').pop() ?? '').replace(/\.md$/i, '');
    }
    const workItemId = node.data.workItemProjection?.item.id;
    if (workItemId && latestBriefSlugByTarget[workItemId]) {
      return latestBriefSlugByTarget[workItemId];
    }
    const deliveryArt = node.data.workItemProjection?.linkedArtifacts.find((a) => a.category === 'deliveries');
    if (deliveryArt) {
      return (deliveryArt.relativePath.split('/').pop() ?? '').replace(/\.md$/i, '');
    }
    return null;
  }, [node, latestBriefSlugByTarget]);

  const brief = usePhytoryReviewDeliveryStore((state) => selectBriefBySlug(state, resolvedSlug));
  const briefError = usePhytoryReviewDeliveryStore((state) => selectBriefError(state, resolvedSlug));

  useEffect(() => {
    if (!workspaceId || !resolvedSlug || brief || briefError) return;
    void loadBriefBySlug(workspaceId, resolvedSlug);
  }, [workspaceId, resolvedSlug, brief, briefError, loadBriefBySlug]);

  if (!resolvedSlug) {
    return <div className="wb-brief-muted">当前节点尚未关联交付证据摘要。</div>;
  }

  if (briefError && !brief) {
    return (
      <div className="wb-delivery-drawer-panel" data-delivery-drawer-panel={resolvedSlug} role="alert">
        <div className="wb-exec-gate-box wb-exec-gate-box--danger" data-delivery-brief-error={resolvedSlug}>
          {briefError}
        </div>
      </div>
    );
  }

  return (
    <div className="wb-delivery-drawer-panel" data-delivery-drawer-panel={resolvedSlug}>
      <DeliveryBriefCopilotSurface
        brief={brief}
        slug={resolvedSlug}
        variant="drawer"
        {...(!readOnly ? {
          onPinToCanvas: () => {
            if (!brief || readOnly) return;
            pinArtifactToCanvas(
              {
                id: `art-delivery-${brief.slug}`,
                category: 'deliveries',
                packId: null,
                title: brief.payload?.title ?? brief.slug,
                relativePath: brief.relativePath,
                workItemIds: [],
                mtimeMs: Date.now(),
              },
              node.id,
            );
            notify('success', `已将交付证据摘要「${brief.slug}」钉到画布工作档`);
          },
        } : {})}
      />
    </div>
  );
}
