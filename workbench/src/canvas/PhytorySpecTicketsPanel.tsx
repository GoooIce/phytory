/**
 * Spec Spatial Region Header, Single-Round Verification Seam Lock Panel (`/to-spec`),
 * Inline Numbered Slice Draft Quiz (`/to-tickets`), and Whole-Frame `/implement-spec` Launcher
 * (Spec #33, Ticket #40).
 */
import { useMemo, useState } from 'react';
import {
  SLICE_PATTERNS,
  type SliceDraftInput,
  type SlicePattern,
  type SlicePlanMode,
} from '../../../packages/workbench-protocols/src/phytory-spec-tickets-contract.mjs';
import { openThoughtDraft } from '../lib/canvas-draft-store.ts';
import type { PhytoryRegionFrameMeta } from '../lib/model.ts';
import {
  commitTicketsTwoPhaseApi,
  lockSpecVerificationSeamApi,
  previewTicketsQuizApi,
} from '../lib/phytory-spec-tickets-client.ts';
import {
  buildDefaultVerticalSliceDrafts,
  buildDefaultWideRefactorSliceDrafts,
  buildSpecImplementAllPrompt,
  evaluateSliceQuizPreview,
} from '../lib/phytory-spec-tickets-flow.ts';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { getSpecWorkflowCopy } from '../lib/canvas-specialty-i18n.ts';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';
import { SpecExecutionBar } from './PhytoryExecutionPanel.tsx';

export function SpecRegionHeader({
  region,
  tier,
  quizOpen,
  onToggleQuiz,
  readOnly: readOnlyProp,
}: {
  region: PhytoryRegionFrameMeta;
  tier: 'work' | 'overview';
  quizOpen: boolean;
  onToggleQuiz: () => void;
  readOnly?: boolean;
}) {
  const locale = useWorkbench((state) => state.locale);
  const specCopy = getSpecWorkflowCopy(locale);
  const copy = specCopy.tickets;
  const storeBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const nodes = useWorkbench((state) => state.nodes);
  const readOnly = Boolean(readOnlyProp || storeBlocked || nodes.find((n) => n.id === region.regionId)?.data.archived);
  const phytorySnapshot = useWorkbench((state) => state.phytorySnapshot);
  const addProvenanceEdge = useWorkbench((state) => state.addProvenanceEdge);
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const notify = useWorkbench((state) => state.notify);

  const specState = region.specState ?? 'draft';
  const stateLabel = specCopy.specStateLabels[specState] ?? specState;

  const handleLaunchImplementSpec = () => {
    if (readOnly) return;
    const frameNode = nodes.find((n) => n.id === region.regionId);
    const frontierSet = new Set(phytorySnapshot?.frontierIds ?? []);
    const specSlices = (phytorySnapshot?.workItems ?? []).filter(
      (item) => item.kind === 'slice' && (item.parentSlug === region.slug || (region.workItemId && item.parentId === region.workItemId)),
    );
    const frontierSlices = specSlices.filter((s) => frontierSet.has(s.id));
    const prompt = buildSpecImplementAllPrompt(
      {
        slug: region.slug,
        title: region.title,
        verificationSeam: region.verificationSeam,
      },
      frontierSlices,
    );
    try {
      const nextId = openThoughtDraft({
        position: frameNode
          ? {
              x: Math.round(frameNode.position.x + (frameNode.width ?? 600) + 64),
              y: Math.round(frameNode.position.y),
            }
          : undefined,
      });
      const created = useWorkbench.getState().nodes.find((n) => n.id === nextId);
      if (created?.data.questionDraft) {
        updateNodeData(
          nextId,
          {
            question: prompt,
            questionDraft: {
              ...created.data.questionDraft,
              question: prompt,
              branchDraftText: prompt,
            },
          },
          false,
        );
      }
      addProvenanceEdge(region.regionId, nextId);
      notify('success', copy.notifyImplementAll(region.title, frontierSlices.length));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    }
  };

  if (tier === 'overview') {
    return (
      <div
        className="wb-wf-overview-pill-bar nodrag"
        data-spec-overview-bar={region.slug}
        data-spec-state={specState}
      >
        <span className={`wb-work-chip ${specState === 'locked' ? 'wb-work-chip--done' : 'wb-work-chip--attention'}`}>
          {stateLabel}
        </span>
        <span className="wb-work-chip wb-work-chip--neutral">
          {copy.overviewSlices(region.resolvedCount, region.totalCount)}
        </span>
        <span
          className={`wb-work-chip ${region.frontierCount > 0 ? 'wb-work-chip--frontier wb-wf-frontier-highlight' : 'wb-work-chip--neutral'}`}
          data-spec-frontier-badge="overview"
        >
          {copy.overviewFrontier(region.frontierCount)}
        </span>
      </div>
    );
  }

  return (
    <div
      className="wb-frame-region-strip wb-spec-top-strip nodrag"
      data-phytory-region-strip="spec"
      data-spec-header={region.slug}
      data-spec-state={specState}
    >
      <div className="wb-frame-region-summary">
        <span
          className={`wb-work-chip ${specState === 'locked' ? 'wb-work-chip--done' : 'wb-work-chip--attention'}`}
          data-spec-state-badge={specState}
        >
          {stateLabel}
        </span>
        {region.partialSpec ? (
          <span className="wb-work-chip wb-work-chip--neutral" data-spec-partial-badge="">
            {copy.partialSpecBadge}
          </span>
        ) : null}
        {region.verificationSeam ? (
          <span className="wb-spec-seam-summary" data-spec-verification-seam="">
            <strong>{copy.seamPrefix}</strong>
            {region.verificationSeam}
          </span>
        ) : null}
        <span className="wb-work-chip wb-work-chip--neutral">
          {copy.completedCount(region.resolvedCount, region.totalCount)}
        </span>
        <span
          className={`wb-work-chip ${region.frontierCount > 0 ? 'wb-work-chip--frontier wb-wf-frontier-highlight' : 'wb-work-chip--neutral'}`}
          data-spec-frontier-badge="work"
          data-spec-frontier-count={String(region.frontierCount)}
        >
          {copy.overviewFrontier(region.frontierCount)}
        </span>

        {!readOnly && specState === 'locked' ? (
          <span className="wb-spec-header-actions nopan">
            <button
              type="button"
              className="wb-work-mini-btn wb-spec-action-btn"
              data-spec-open-to-tickets={region.slug}
              onClick={(event) => {
                event.stopPropagation();
                if (readOnly) return;
                onToggleQuiz();
              }}
            >
              {quizOpen ? copy.hideQuizBtn : copy.openQuizBtn}
            </button>
            {region.totalCount > 0 ? (
              <button
                type="button"
                className="wb-work-mini-btn wb-spec-implement-all-btn"
                data-spec-implement-all={region.slug}
                onClick={(event) => {
                  event.stopPropagation();
                  handleLaunchImplementSpec();
                }}
              >
                {copy.implementAllBtn}
              </button>
            ) : null}
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function SpecRegionWorkflowPanel({
  region,
  quizOpen,
  onCloseQuiz,
  readOnly: readOnlyProp,
}: {
  region: PhytoryRegionFrameMeta;
  quizOpen: boolean;
  onCloseQuiz: () => void;
  readOnly?: boolean;
}) {
  const locale = useWorkbench((state) => state.locale);
  const specCopy = getSpecWorkflowCopy(locale);
  const copy = specCopy.tickets;
  const storeBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const regionArchived = useWorkbench((state) => Boolean(state.nodes.find((n) => n.id === region.regionId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeBlocked || regionArchived);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const notify = useWorkbench((state) => state.notify);

  const specState = region.specState ?? 'draft';
  const specRef = region.workItemId || region.slug;
  const specConflictKey = region.workItemId || specRef;
  const specConflict = useWorkbench((state) => state.workItemConflicts[specConflictKey]);
  const resolveWorkItemConflict = useWorkbench((state) => state.resolveWorkItemConflict);

  const findSpecRecord = (snapshot: ReturnType<typeof useWorkbench.getState>['phytorySnapshot']) => (
    snapshot?.workItems.find((w) => w.kind === 'spec' && (w.id === specRef || w.slug === specRef))
  );

  // Single-round Verification Seam lock state
  const [seamText, setSeamText] = useState(
    region.verificationSeam || copy.defaultSeamText,
  );
  const [seamNotes, setSeamNotes] = useState('');
  const [locking, setLocking] = useState(false);

  // Inline `/to-tickets` Quiz state (zero disk write before confirm)
  const [planMode, setPlanMode] = useState<SlicePlanMode>('vertical');
  const [drafts, setDrafts] = useState<SliceDraftInput[]>(() =>
    buildDefaultVerticalSliceDrafts(region.title, region.verificationSeam, locale),
  );
  const [previewCount, setPreviewCount] = useState<number | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const quizValidation = useMemo(
    () => evaluateSliceQuizPreview(drafts, planMode),
    [drafts, planMode],
  );

  if (readOnly) return null;

  const handleConfirmLock = async () => {
    if (readOnly || !phytoryWorkspaceId || locking || !seamText.trim()) return;
    setLocking(true);
    setServerError(null);
    const trimmedSeam = seamText.trim();
    const trimmedNotes = seamNotes.trim() || undefined;
    try {
      const currentSpec = findSpecRecord(useWorkbench.getState().phytorySnapshot);
      const outcome = await defaultWorkspaceBindingCoordinator.runWorkItemWrite({
        workspaceId: phytoryWorkspaceId,
        workItemId: specConflictKey,
        conflictClass: 'content',
        suppressErrorToast: true,
        execute: () => lockSpecVerificationSeamApi(phytoryWorkspaceId, specRef, {
          verificationSeam: trimmedSeam,
          verificationNotes: trimmedNotes,
          ...(currentSpec?.etag ? { expectedEtag: currentSpec.etag } : {}),
        }),
        describeContentConflict: () => ({
          conflictKey: specConflictKey,
          origin: 'spec-lock',
          workItemId: currentSpec?.id ?? specConflictKey,
          relativePath: currentSpec?.relativePath,
          localTitle: currentSpec?.title ?? region.title,
          localBody: currentSpec?.body,
          localSummary: `待确认验证接缝：${trimmedSeam}`,
          retryOverwrite: async (diskEtag) => {
            const retried = await lockSpecVerificationSeamApi(phytoryWorkspaceId, specRef, {
              verificationSeam: trimmedSeam,
              verificationNotes: trimmedNotes,
              expectedEtag: diskEtag,
            });
            return { ok: true, snapshot: retried.snapshot };
          },
        }),
      });
      if (!outcome.ok) {
        setServerError(outcome.error);
        notify('error', outcome.conflict ? '磁盘规格文件已外部修改，请在下方选择采用磁盘版本或覆盖写回' : outcome.error);
        return;
      }
      notify('success', copy.notifyLocked(outcome.value.spec.id));
    } finally {
      setLocking(false);
    }
  };

  const switchPlanMode = (nextMode: SlicePlanMode) => {
    setPlanMode(nextMode);
    setServerError(null);
    setPreviewCount(null);
    setDrafts(
      nextMode === 'wide-refactor'
        ? buildDefaultWideRefactorSliceDrafts(region.title, locale)
        : buildDefaultVerticalSliceDrafts(region.title, region.verificationSeam, locale),
    );
  };

  const updateDraft = (index: number, patch: Partial<SliceDraftInput>) => {
    setServerError(null);
    setDrafts((prev) => prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
  };

  const addDraftRow = () => {
    const nextIdx = drafts.length + 1;
    const nextKey = planMode === 'wide-refactor' ? `migrate-${nextIdx}` : `s${nextIdx}`;
    setDrafts((prev) => [
      ...prev,
      {
        draftKey: nextKey,
        title: copy.newSliceTitle(nextIdx),
        delivery: copy.newSliceDelivery,
        slicePattern: planMode === 'wide-refactor' ? 'migrate' : 'vertical',
        blockedByDraftKeys: [],
      },
    ]);
  };

  const removeDraftRow = (draftKey: string) => {
    setDrafts((prev) =>
      prev
        .filter((item) => item.draftKey !== draftKey)
        .map((item) => ({
          ...item,
          blockedByDraftKeys: item.blockedByDraftKeys.filter((k) => k !== draftKey),
        })),
    );
  };

  const toggleBlocker = (index: number, blockerKey: string) => {
    setServerError(null);
    setDrafts((prev) =>
      prev.map((item, idx) => {
        if (idx !== index) return item;
        const exists = item.blockedByDraftKeys.includes(blockerKey);
        return {
          ...item,
          blockedByDraftKeys: exists
            ? item.blockedByDraftKeys.filter((k) => k !== blockerKey)
            : [...item.blockedByDraftKeys, blockerKey],
        };
      }),
    );
  };

  const handleServerPreview = async () => {
    if (readOnly || !phytoryWorkspaceId || previewBusy) return;
    setPreviewBusy(true);
    setServerError(null);
    try {
      const res = await previewTicketsQuizApi(phytoryWorkspaceId, specRef, {
        planMode,
        slices: drafts,
      });
      setPreviewCount(res.quiz.orderedSlices.length);
      notify('info', copy.notifyPreviewed(res.quiz.orderedSlices.length));
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setServerError(msg);
      notify('error', msg);
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleCommitQuiz = async () => {
    if (readOnly || !phytoryWorkspaceId || committing || !quizValidation.ok) return;
    setCommitting(true);
    setServerError(null);
    try {
      const currentSpec = findSpecRecord(useWorkbench.getState().phytorySnapshot);
      const outcome = await defaultWorkspaceBindingCoordinator.runWorkItemWrite({
        workspaceId: phytoryWorkspaceId,
        workItemId: specConflictKey,
        conflictClass: 'content',
        suppressErrorToast: true,
        execute: () => commitTicketsTwoPhaseApi(phytoryWorkspaceId, specRef, {
          quizConfirmed: true,
          planMode,
          slices: drafts,
          ...(currentSpec?.etag ? { expectedEtag: currentSpec.etag } : {}),
        }),
        describeContentConflict: () => ({
          conflictKey: specConflictKey,
          origin: 'spec-tickets-commit',
          workItemId: currentSpec?.id ?? specConflictKey,
          relativePath: currentSpec?.relativePath,
          localTitle: currentSpec?.title ?? region.title,
          localBody: currentSpec?.body,
          localSummary: `待落盘 ${drafts.length} 张切片草案（${planMode}）`,
          retryOverwrite: async (diskEtag) => {
            const retried = await commitTicketsTwoPhaseApi(phytoryWorkspaceId, specRef, {
              quizConfirmed: true,
              planMode,
              slices: drafts,
              expectedEtag: diskEtag,
            });
            onCloseQuiz();
            return { ok: true, snapshot: retried.snapshot };
          },
        }),
      });
      if (!outcome.ok) {
        setServerError(outcome.error);
        notify('error', outcome.conflict ? '规格文件在落盘前已被外部修改，请先核对冲突再提交切片' : outcome.error);
        return;
      }
      const res = outcome.value;
      onCloseQuiz();
      notify(
        'success',
        copy.notifyCommitted(res.slices.length, res.phase2Edges.length, res.snapshot.frontierIds.length),
      );
    } finally {
      setCommitting(false);
    }
  };

  const renderSpecConflictBanner = () => (specConflict ? (
    <div className="wb-work-conflict-box" data-work-conflict-card={specConflictKey} role="alert">
      <div className="wb-work-conflict-title">磁盘规格文件已外部修改（内容冲突待决）</div>
      <div className="wb-work-conflict-meta">
        {specConflict.localSummary || '本地待提交内容尚未写盘，请确认采用磁盘版本或强制覆盖写回。'}
      </div>
      <div className="wb-work-conflict-actions">
        <button
          type="button"
          className="wb-toolbar-btn"
          data-work-conflict-action="adopt-disk"
          onClick={() => void resolveWorkItemConflict(specConflictKey, 'adopt-disk')}
        >
          采用磁盘版本
        </button>
        <button
          type="button"
          className="wb-toolbar-btn wb-toolbar-btn--primary"
          data-work-conflict-action="overwrite-local"
          onClick={() => void resolveWorkItemConflict(specConflictKey, 'overwrite-local')}
        >
          以本次内容覆盖写回
        </button>
      </div>
    </div>
  ) : null);

  // Stage 1: Draft spec -> ONLY single-round Verification Seam confirmation before locking
  if (specState === 'draft') {
    return (
      <section
        className="wb-spec-workflow-panel nodrag nopan"
        data-spec-seam-lock-panel={region.slug}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="wb-spec-panel-head">
          <strong>{copy.seamLockHeading}</strong>
          <span className="wb-work-chip wb-work-chip--attention">draft → locked</span>
        </div>
        <p className="wb-spec-panel-hint">
          {copy.seamLockHint}
        </p>
        <label className="wb-spec-field">
          <span>{copy.seamFieldLabel}</span>
          <textarea
            rows={2}
            className="wb-spec-textarea"
            value={seamText}
            data-spec-seam-input={region.slug}
            onChange={(event) => setSeamText(event.target.value)}
          />
        </label>
        <label className="wb-spec-field">
          <span>{copy.seamNotesLabel}</span>
          <input
            type="text"
            className="wb-spec-input"
            value={seamNotes}
            placeholder={copy.seamNotesPlaceholder}
            data-spec-seam-notes={region.slug}
            onChange={(event) => setSeamNotes(event.target.value)}
          />
        </label>
        {renderSpecConflictBanner()}
        {serverError ? <p className="wb-spec-error" role="alert">{serverError}</p> : null}
        <div className="wb-spec-panel-actions">
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            data-spec-confirm-lock={region.slug}
            disabled={locking || !seamText.trim()}
            onClick={() => void handleConfirmLock()}
          >
            {locking ? copy.locking : copy.confirmLockBtn}
          </button>
        </div>
      </section>
    );
  }

  // Stage 2: Locked spec + `/to-tickets` inline numbered slice draft Quiz (zero disk writes until confirmed)
  if (specState === 'locked' && quizOpen) {
    return (
      <section
        className="wb-spec-workflow-panel wb-to-tickets-quiz nodrag nopan"
        data-to-tickets-quiz={region.slug}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="wb-spec-panel-head">
          <strong>{copy.quizHeading}</strong>
          <button type="button" className="wb-link-btn" onClick={onCloseQuiz}>
            {copy.collapse}
          </button>
        </div>
        {renderSpecConflictBanner()}

        <div className="wb-quiz-mode-row" role="radiogroup" aria-label={copy.planModeAria}>
          <button
            type="button"
            className={`wb-work-mini-btn${planMode === 'vertical' ? ' is-active-mode' : ''}`}
            data-quiz-plan-mode="vertical"
            aria-pressed={planMode === 'vertical'}
            onClick={() => switchPlanMode('vertical')}
          >
            {copy.modeVertical}
          </button>
          <button
            type="button"
            className={`wb-work-mini-btn${planMode === 'wide-refactor' ? ' is-active-mode' : ''}`}
            data-quiz-plan-mode="wide-refactor"
            aria-pressed={planMode === 'wide-refactor'}
            onClick={() => switchPlanMode('wide-refactor')}
          >
            {copy.modeWideRefactor}
          </button>
          <button
            type="button"
            className="wb-work-mini-btn"
            data-quiz-add-slice=""
            onClick={addDraftRow}
          >
            {copy.addSliceBtn}
          </button>
        </div>

        <ol className="wb-quiz-slice-list" data-quiz-slice-list="">
          {drafts.map((slice, index) => {
            const layer = quizValidation.ok ? quizValidation.layerByDraftKey[slice.draftKey] : null;
            const otherKeys = drafts.filter((d) => d.draftKey !== slice.draftKey);
            return (
              <li
                key={slice.draftKey}
                className="wb-quiz-slice-row"
                data-quiz-slice-row={slice.draftKey}
              >
                <div className="wb-quiz-slice-top">
                  <span className="wb-quiz-num">#{index + 1}</span>
                  <code className="wb-quiz-key">{slice.draftKey}</code>
                  {layer !== null && layer !== undefined ? (
                    <span className="wb-work-chip wb-work-chip--neutral" data-quiz-slice-layer={String(layer)}>
                      {copy.topoLayer(layer)}
                    </span>
                  ) : null}
                  <select
                    className="wb-wf-type-select"
                    value={slice.slicePattern}
                    aria-label={copy.slicePatternAria(slice.draftKey)}
                    data-quiz-pattern-select={slice.draftKey}
                    disabled={planMode === 'vertical'}
                    onChange={(event) => updateDraft(index, { slicePattern: event.target.value as SlicePattern })}
                  >
                    {SLICE_PATTERNS.map((pattern) => (
                      <option key={pattern} value={pattern}>
                        {specCopy.slicePatternLabels[pattern]}
                      </option>
                    ))}
                  </select>
                  {drafts.length > 1 ? (
                    <button
                      type="button"
                      className="wb-link-btn"
                      onClick={() => removeDraftRow(slice.draftKey)}
                    >
                      {copy.deleteBtn}
                    </button>
                  ) : null}
                </div>
                <input
                  type="text"
                  className="wb-spec-input"
                  value={slice.title}
                  aria-label={copy.sliceTitleAria(slice.draftKey)}
                  data-quiz-title-input={slice.draftKey}
                  onChange={(event) => updateDraft(index, { title: event.target.value })}
                />
                <input
                  type="text"
                  className="wb-spec-input"
                  value={slice.delivery}
                  aria-label={copy.sliceDeliveryAria(slice.draftKey)}
                  data-quiz-delivery-input={slice.draftKey}
                  onChange={(event) => updateDraft(index, { delivery: event.target.value })}
                />
                {otherKeys.length > 0 ? (
                  <div className="wb-quiz-blockers-row">
                    <span className="wb-quiz-blockers-label">{copy.blockersLabel}</span>
                    {otherKeys.map((other) => {
                      const checked = slice.blockedByDraftKeys.includes(other.draftKey);
                      return (
                        <label key={other.draftKey} className="wb-quiz-blocker-chip">
                          <input
                            type="checkbox"
                            checked={checked}
                            data-quiz-blocker={`${slice.draftKey}:${other.draftKey}`}
                            onChange={() => toggleBlocker(index, other.draftKey)}
                          />
                          <span>{other.draftKey}</span>
                        </label>
                      );
                    })}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>

        {!quizValidation.ok ? (
          <div className="wb-spec-error" data-quiz-validation-error={quizValidation.code} role="alert">
            {quizValidation.error}
          </div>
        ) : (
          <div className="wb-quiz-ready-note" data-quiz-valid-summary="">
            {copy.validSummary(quizValidation.orderedSlices.length, quizValidation.maxLayer + 1, previewCount)}
          </div>
        )}

        {renderSpecConflictBanner()}
        {serverError ? <p className="wb-spec-error" role="alert">{serverError}</p> : null}

        <div className="wb-spec-panel-actions">
          <button
            type="button"
            className="wb-toolbar-btn"
            data-to-tickets-preview={region.slug}
            disabled={previewBusy || !quizValidation.ok}
            onClick={() => void handleServerPreview()}
          >
            {previewBusy ? copy.previewing : copy.previewBtn}
          </button>
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            data-to-tickets-commit={region.slug}
            disabled={committing || !quizValidation.ok}
            onClick={() => void handleCommitQuiz()}
          >
            {committing ? copy.committing : copy.commitBtn}
          </button>
        </div>
      </section>
    );
  }

  if (specState === 'locked' && region.totalCount > 0) {
    return <SpecExecutionBar region={region} readOnly={readOnly} />;
  }

  return null;
}
