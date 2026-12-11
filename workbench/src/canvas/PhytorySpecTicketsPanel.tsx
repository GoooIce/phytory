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
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';
import { SpecExecutionBar } from './PhytoryExecutionPanel.tsx';

const SPEC_STATE_LABELS: Record<string, string> = {
  draft: '草稿 draft',
  locked: '已冻结 locked',
  completed: '已完成 completed',
  superseded: '已取代 superseded',
};

const SLICE_PATTERN_LABELS: Record<SlicePattern, string> = {
  vertical: 'vertical · 垂直切片',
  expand: 'expand · 扩展兼容',
  migrate: 'migrate · 并行迁移',
  contract: 'contract · 收缩清理',
};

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
  const storeBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const nodes = useWorkbench((state) => state.nodes);
  const readOnly = Boolean(readOnlyProp || storeBlocked || nodes.find((n) => n.id === region.regionId)?.data.archived);
  const phytorySnapshot = useWorkbench((state) => state.phytorySnapshot);
  const addProvenanceEdge = useWorkbench((state) => state.addProvenanceEdge);
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const notify = useWorkbench((state) => state.notify);

  const specState = region.specState ?? 'draft';
  const stateLabel = SPEC_STATE_LABELS[specState] ?? specState;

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
      notify('success', `已为规格「${region.title}」创建 /implement-spec 顺序推进入口（当前前沿 ${frontierSlices.length} 项）`);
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
          切片 {region.resolvedCount}/{region.totalCount}
        </span>
        <span
          className={`wb-work-chip ${region.frontierCount > 0 ? 'wb-work-chip--frontier wb-wf-frontier-highlight' : 'wb-work-chip--neutral'}`}
          data-spec-frontier-badge="overview"
        >
          前沿 {region.frontierCount}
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
            局部规格 · 未决项见 Out of Scope
          </span>
        ) : null}
        {region.verificationSeam ? (
          <span className="wb-spec-seam-summary" data-spec-verification-seam="">
            <strong>验证接缝：</strong>
            {region.verificationSeam}
          </span>
        ) : null}
        <span className="wb-work-chip wb-work-chip--neutral">
          完成 {region.resolvedCount}/{region.totalCount}
        </span>
        <span
          className={`wb-work-chip ${region.frontierCount > 0 ? 'wb-work-chip--frontier wb-wf-frontier-highlight' : 'wb-work-chip--neutral'}`}
          data-spec-frontier-badge="work"
          data-spec-frontier-count={String(region.frontierCount)}
        >
          前沿 {region.frontierCount}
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
              {quizOpen ? '收起 /to-tickets 草案' : '/to-tickets 拆解切片'}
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
                /implement-spec 整框推进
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
    region.verificationSeam || '围绕最高层公开接口（宿主真源路由与 1440×900 浏览器画布）端到端验收外部行为。',
  );
  const [seamNotes, setSeamNotes] = useState('');
  const [locking, setLocking] = useState(false);

  // Inline `/to-tickets` Quiz state (zero disk write before confirm)
  const [planMode, setPlanMode] = useState<SlicePlanMode>('vertical');
  const [drafts, setDrafts] = useState<SliceDraftInput[]>(() =>
    buildDefaultVerticalSliceDrafts(region.title, region.verificationSeam),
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
      notify('success', `验证接缝已确认，规格 ${outcome.value.spec.id} 已从 draft 冻结为 locked。`);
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
        ? buildDefaultWideRefactorSliceDrafts(region.title)
        : buildDefaultVerticalSliceDrafts(region.title, region.verificationSeam),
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
        title: `执行切片 ${nextIdx}`,
        delivery: '端到端可验证交付',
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
      notify('info', `已完成 ${res.quiz.orderedSlices.length} 张切片草案预检（零写盘），请确认后点击拍板落盘。`);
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
        `Quiz 拍板完成：两阶段原子落盘 ${res.slices.length} 张执行切片与 ${res.phase2Edges.length} 条阻塞边（前沿 ${res.snapshot.frontierIds.length}）。`,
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
          <strong>锁稿前唯一一轮确认 · 最高层验证接缝（Verification Seam）</strong>
          <span className="wb-work-chip wb-work-chip--attention">draft → locked</span>
        </div>
        <p className="wb-spec-panel-hint">
          /to-spec 不重新采访需求，只在锁稿前确认最高层公开验收边界。确认后规格立即冻结为 locked，并更新源地图指针。
        </p>
        <label className="wb-spec-field">
          <span>最高层验证接缝</span>
          <textarea
            rows={2}
            className="wb-spec-textarea"
            value={seamText}
            data-spec-seam-input={region.slug}
            onChange={(event) => setSeamText(event.target.value)}
          />
        </label>
        <label className="wb-spec-field">
          <span>补充验收边界说明（可选）</span>
          <input
            type="text"
            className="wb-spec-input"
            value={seamNotes}
            placeholder="例如：该接缝能捕获什么、明确不测哪些内部细节"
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
            {locking ? '锁稿中…' : '确认验证接缝并冻结规格'}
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
          <strong>/to-tickets · 内联编号切片草案 Quiz（拍板前绝不写盘）</strong>
          <button type="button" className="wb-link-btn" onClick={onCloseQuiz}>
            收起
          </button>
        </div>
        {renderSpecConflictBanner()}

        <div className="wb-quiz-mode-row" role="radiogroup" aria-label="切片切分模式">
          <button
            type="button"
            className={`wb-work-mini-btn${planMode === 'vertical' ? ' is-active-mode' : ''}`}
            data-quiz-plan-mode="vertical"
            aria-pressed={planMode === 'vertical'}
            onClick={() => switchPlanMode('vertical')}
          >
            常规垂直切片（vertical）
          </button>
          <button
            type="button"
            className={`wb-work-mini-btn${planMode === 'wide-refactor' ? ' is-active-mode' : ''}`}
            data-quiz-plan-mode="wide-refactor"
            aria-pressed={planMode === 'wide-refactor'}
            onClick={() => switchPlanMode('wide-refactor')}
          >
            宽重构（expand → migrate → contract）
          </button>
          <button
            type="button"
            className="wb-work-mini-btn"
            data-quiz-add-slice=""
            onClick={addDraftRow}
          >
            + 新增切片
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
                      拓扑层 {layer}
                    </span>
                  ) : null}
                  <select
                    className="wb-wf-type-select"
                    value={slice.slicePattern}
                    aria-label={`切片 ${slice.draftKey} 切分模式`}
                    data-quiz-pattern-select={slice.draftKey}
                    disabled={planMode === 'vertical'}
                    onChange={(event) => updateDraft(index, { slicePattern: event.target.value as SlicePattern })}
                  >
                    {SLICE_PATTERNS.map((pattern) => (
                      <option key={pattern} value={pattern}>
                        {SLICE_PATTERN_LABELS[pattern]}
                      </option>
                    ))}
                  </select>
                  {drafts.length > 1 ? (
                    <button
                      type="button"
                      className="wb-link-btn"
                      onClick={() => removeDraftRow(slice.draftKey)}
                    >
                      删除
                    </button>
                  ) : null}
                </div>
                <input
                  type="text"
                  className="wb-spec-input"
                  value={slice.title}
                  aria-label={`切片 ${slice.draftKey} 标题`}
                  data-quiz-title-input={slice.draftKey}
                  onChange={(event) => updateDraft(index, { title: event.target.value })}
                />
                <input
                  type="text"
                  className="wb-spec-input"
                  value={slice.delivery}
                  aria-label={`切片 ${slice.draftKey} 端到端交付`}
                  data-quiz-delivery-input={slice.draftKey}
                  onChange={(event) => updateDraft(index, { delivery: event.target.value })}
                />
                {otherKeys.length > 0 ? (
                  <div className="wb-quiz-blockers-row">
                    <span className="wb-quiz-blockers-label">前置阻塞：</span>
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
            拓扑校验通过：共 {quizValidation.orderedSlices.length} 张执行切片，{quizValidation.maxLayer + 1} 个拓扑层（将强制写入 state: open、claimed_by: null，零接诊标签）。
            {previewCount !== null ? ` 已完成服务端零写盘预检（${previewCount} 张）。` : ''}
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
            {previewBusy ? '预检中…' : '服务端预检（零写盘）'}
          </button>
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            data-to-tickets-commit={region.slug}
            disabled={committing || !quizValidation.ok}
            onClick={() => void handleCommitQuiz()}
          >
            {committing ? '两阶段落盘中…' : '拍板确认并两阶段落盘'}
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
