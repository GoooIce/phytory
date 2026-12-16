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
import { getExecutionAndDeliveryCopy } from '../lib/canvas-specialty-i18n.ts';
import { defaultInspectorShell } from '../lib/drawer-shell-sync.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';
import { DeliveryBriefCopilotSurface } from './DeliveryBriefCopilotSurface.tsx';

function DualAxisColumnCard({
  column,
  title,
  subtitle,
  locale,
}: {
  column: Brake2AxisColumn;
  title: string;
  subtitle: string;
  locale: WorkbenchLocale;
}) {
  const edCopy = getExecutionAndDeliveryCopy(locale);
  const copy = edCopy.reviewDelivery;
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
          {column.status === 'pass' ? copy.axisPass : copy.axisBlocked}
        </span>
      </div>
      <p className="wb-b2-axis-summary">{column.summary}</p>
      {column.findings.length > 0 ? (
        <ul className="wb-b2-finding-list">
          {column.findings.map((f) => (
            <li key={f.id} className={`wb-b2-finding wb-b2-finding--${f.severity}`}>
              <div className="wb-b2-finding-top">
                <span className={`wb-b2-sev wb-b2-sev--${f.severity}`}>
                  {edCopy.findingSeverityLabels[f.severity] ?? f.severity}
                </span>
                <strong>{f.title}</strong>
              </div>
              <div className="wb-b2-finding-loc"><code>{f.location}</code></div>
              <div className="wb-b2-finding-detail">{f.detail}</div>
            </li>
          ))}
        </ul>
      ) : (
        <div className="wb-b2-clean-note">{copy.axisClean}</div>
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
  locale,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  targetSlug: string;
  baseBranch: string;
  sourceBranch: string;
  brief: PersistedDeliveryBriefRecord | null;
  busy: boolean;
  locale: WorkbenchLocale;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const copy = getExecutionAndDeliveryCopy(locale).reviewDelivery;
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
  const blastSummary = brief?.payload?.merge_danger.blast_radius.summary ?? copy.mergeBlastFallback;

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
            {copy.mergeDialogTitle}
          </h1>
          <p className="wb-confirm-summary">
            {copy.mergeDialogBeforeSource}<code>{sourceBranch}</code>{copy.mergeDialogBetween}<code>{baseBranch}</code>{copy.mergeDialogAfterBase}
          </p>
          <ul className="wb-confirm-impact-list">
            <li>{copy.mergeDoorLabel}{doorType === 'one-way' ? copy.mergeDoorOneWay : copy.mergeDoorTwoWay}</li>
            <li>{copy.mergeBlastLabel}{blastSummary}</li>
            <li>{copy.mergePrHint}</li>
          </ul>
          <div className="wb-confirm-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              data-brake3-merge-cancel={targetSlug}
              disabled={busy}
              onClick={onCancel}
            >
              {copy.mergeCancelBtn}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--danger"
              data-brake3-merge-confirm={targetSlug}
              disabled={busy}
              onClick={onConfirm}
            >
              {busy ? copy.merging : copy.mergeConfirmBtn(baseBranch)}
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
  const locale = useWorkbench((state) => state.locale);
  const copy = getExecutionAndDeliveryCopy(locale).reviewDelivery;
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

  const b2 = useMemo(() => deriveBrake2DisplayModel(review, locale), [review, locale]);
  const signoffOpts = useMemo(
    () => deriveBrake3SignoffOptions({
      isGitRepo: Boolean(brief?.payload?.git_delivery.is_git_repo ?? activeRun?.isGitRepo),
      baseBranch: brief?.payload?.git_delivery.base_branch ?? activeRun?.baseBranch ?? null,
      integrationBranch: brief?.payload?.git_delivery.integration_branch ?? activeRun?.integrationBranch ?? null,
      signedOff: Boolean(brief?.signedOff),
    }, locale),
    [brief, activeRun, locale],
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
        notify('error', copy.notifyB2Fused);
      } else {
        notify('success', copy.notifyB2Passed);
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
      notify(res.review.fused ? 'error' : 'success', res.review.fused ? copy.notifyB2StillBlocked : copy.notifyB2ResumedPass);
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
    notify('success', copy.notifyBriefPinned(brief.slug));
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
    defaultInspectorShell.openDrawer({ deliverySlug: brief.slug, tab: 'delivery' });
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
        notify('success', copy.notifySignoffKeepPr);
      } else if (action === 'merge_to_base') {
        notify('success', copy.notifySignoffMerged(res.baseBranch ?? ''));
      } else {
        notify('success', copy.notifySignoffNonGit);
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
          <strong>{copy.toolbarHeading}</strong>
          {b2.roundLabel ? (
            <span className={`wb-b2-round-chip wb-b2-round-chip--${b2.status}`} data-brake2-round={b2.roundLabel}>
              {b2.roundLabel}
            </span>
          ) : null}
        </div>
        {!readOnly ? (
          <div className="wb-b2-controls">
            <label className="wb-exec-check-label" title={copy.paperReviewTooltip}>
              <input
                type="checkbox"
                data-brake2-paper-review-toggle={region.slug}
                checked={enablePaperReview}
                onChange={(event) => setEnablePaperReview(event.target.checked)}
              />
              <span>{copy.paperReviewToggle}</span>
            </label>
            {enablePaperReview ? (
              <select
                className="wb-exec-select"
                data-brake2-paper-review-mode={region.slug}
                value={paperReviewMode}
                onChange={(event) => setPaperReviewMode(event.target.value as 'overlay' | 'switch')}
              >
                <option value="overlay">{copy.paperReviewOverlay}</option>
                <option value="switch">{copy.paperReviewSwitch}</option>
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
              {busy ? copy.runningBrake2 : copy.runBrake2Btn}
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
            title={copy.standardsTitle}
            subtitle={copy.standardsSubtitle}
            locale={locale}
          />
          <DualAxisColumnCard
            column={b2.specColumn}
            title={copy.specTitle}
            subtitle={copy.specSubtitle}
            locale={locale}
          />
        </div>
      ) : null}

      {b2.paperReview ? (
        <div className="wb-b2-paper-review-box" data-brake2-paper-review="readonly">
          <div className="wb-b2-paper-head">
            <strong>{copy.paperReviewBoxHeading(b2.paperReviewMode)}</strong>
            <span>
              major {b2.paperReview.summary.major} · minor {b2.paperReview.summary.minor} · polish {b2.paperReview.summary.polish}
            </span>
          </div>
          {b2.paperReview.items.length > 0 ? (
            <ul className="wb-b2-finding-list">
              {b2.paperReview.items.map((item) => (
                <li key={item.id} className="wb-b2-finding">
                  <strong>[{item.severity}] {item.location}</strong>{locale === 'en' ? ': ' : '：'}{item.issue}
                </li>
              ))}
            </ul>
          ) : (
            <div className="wb-b2-clean-note">{copy.paperReviewClean}</div>
          )}
        </div>
      ) : null}

      {b2.isFused ? (
        <div className="wb-exec-gate-box wb-exec-gate-box--danger" data-brake2-fuse-alert={region.slug} role="alert">
          <div className="wb-exec-gate-title">{copy.brake2FusedTitle}</div>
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
              {copy.resumeBrake2Btn}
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
                      {copy.mergeToBaseBtn}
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
                      {copy.keepBranchCopyPrBtn}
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
                    {copy.signoffNonGitBtn}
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
            locale={locale}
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
  const locale = useWorkbench((state) => state.locale);
  const copy = getExecutionAndDeliveryCopy(locale).reviewDelivery;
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
      notify(res.review.fused ? 'error' : 'success', res.review.fused ? copy.notifySliceB2Fused : copy.notifySliceB2Pass);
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
          <div className="wb-exec-gate-title">{copy.earlyGateTitle}</div>
          <div className="wb-exec-gate-desc">{copy.earlyGateDesc}</div>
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
          {busy ? copy.sliceRunningBrake2 : copy.sliceRunBrake2Btn}
        </button>
      ) : null}

      {brief ? (
        <DeliveryBriefCopilotSurface
          brief={brief}
          variant="compact"
          onOpenDrawer={() => {
            const nodeId = workItemNodeId(item.id);
            useWorkbench.getState().select(nodeId);
            defaultInspectorShell.openDrawer({ deliverySlug: brief.slug, tab: 'delivery' });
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
  const locale = useWorkbench((state) => state.locale);
  const copy = getExecutionAndDeliveryCopy(locale).reviewDelivery;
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
    return <div className="wb-brief-muted">{copy.drawerEmpty}</div>;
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
            notify('success', copy.notifyBriefPinned(brief.slug));
          },
        } : {})}
      />
    </div>
  );
}
