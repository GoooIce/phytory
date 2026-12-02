/**
 * ADR 0038 (Phase 2) — `PeerReviewChecklistCard` (CopilotKit surface component
 * for `paper-review/1`).
 *
 * Supports three variants:
 * - `compact` (408px canvas card): read-only badge, severity & claim-boundary
 *   counts, top 3 items with exact location, drawer expand button, quick
 *   perspective-fork trigger, and workspace artifact path chips.
 * - `drawer` (380px right docked drawer `审稿清单` tab) & `fullscreen`:
 *   dimension & severity filters, 4-dimension native `sessions.fork` bar,
 *   per-item 3-state decisions (`采纳` / `部分采纳` + note / `驳回` + reason)
 *   persisted strictly in canvas node `paperReviewState` JSON (never
 *   `/api/human-records`), and one-click downstream revision node compilation
 *   with automatic `revisionBaseline` capture.
 */
import { useMemo, useState } from 'react';
import { useWorkbench } from '../store.ts';
import { openBranchDraft, saveBranchQuestionText } from '../lib/canvas-branch-references.ts';
import { resolveArtifactWorkspaceId } from '../lib/materials/mount-workspace-artifact.ts';
import {
  validatePaperReview,
  type PaperReviewItem,
  type PaperReviewItemDecision,
  type PaperReviewPayload,
  type PaperReviewValidationResult,
  type ReviewDecisionState,
  type ReviewDimension,
  type ReviewSeverity,
} from '../lib/academic/contracts.ts';
import {
  ALL_REVIEW_DIMENSIONS,
  REVIEW_DIMENSION_META,
  compilePeerReviewRevisionPrompt,
  compilePerspectiveForkPrompt,
  paperReviewStateKey,
  resolveRevisionBaseline,
  type RevisionBaseline,
} from '../lib/academic/revision-invariance.ts';
import { ArtifactPathChips } from './ArtifactPathChips.tsx';
import { InvalidAcademicCard, type AcademicCardVariant } from './LiteratureAuditCard.tsx';

const ALL_SEVERITIES: readonly ReviewSeverity[] = ['major', 'minor', 'polish'];

const SEVERITY_META: Record<ReviewSeverity, { label: string; className: string }> = {
  major: { label: 'Major', className: 'is-major' },
  minor: { label: 'Minor', className: 'is-minor' },
  polish: { label: 'Polish', className: 'is-polish' },
};

const DECISION_BUTTONS: ReadonlyArray<{ state: Exclude<ReviewDecisionState, 'pending'>; label: string }> = [
  { state: 'accept', label: '采纳' },
  { state: 'partial', label: '部分采纳' },
  { state: 'reject', label: '驳回' },
];

function scopeLabel(scope: PaperReviewPayload['review_scope']): string {
  if (scope === 'four_dimension') return '四维全量审稿';
  return `单视角深审 · ${REVIEW_DIMENSION_META[scope].label}`;
}

export interface PeerReviewChecklistCardProps {
  nodeId: string;
  reviewIndex: number;
  payload: unknown;
  validation?: PaperReviewValidationResult;
  variant?: AcademicCardVariant;
  readOnly?: boolean;
  onOpenDrawer?: () => void;
  onOpenFullscreen?: () => void;
}

export function PeerReviewChecklistCard({
  nodeId,
  reviewIndex,
  payload,
  validation: externalValidation,
  variant = 'compact',
  readOnly,
  onOpenDrawer,
  onOpenFullscreen,
}: PeerReviewChecklistCardProps) {
  const validation = useMemo(
    () => externalValidation ?? validatePaperReview(payload),
    [externalValidation, payload],
  );

  if (!validation.ok) {
    return (
      <InvalidAcademicCard
        title={validation.rawDraftPath ? `审稿清单卡校验失败：${validation.rawDraftPath}` : '审稿清单卡校验失败'}
        errors={validation.errors}
        rawPayload={payload}
        compact={variant === 'compact'}
      />
    );
  }

  return (
    <ValidatedPeerReviewChecklistCard
      nodeId={nodeId}
      reviewIndex={reviewIndex}
      review={validation.value}
      variant={variant}
      readOnly={readOnly}
      onOpenDrawer={onOpenDrawer}
      onOpenFullscreen={onOpenFullscreen}
    />
  );
}

function ValidatedPeerReviewChecklistCard({
  nodeId,
  reviewIndex,
  review,
  variant,
  readOnly: readOnlyProp,
  onOpenDrawer,
  onOpenFullscreen,
}: {
  nodeId: string;
  reviewIndex: number;
  review: PaperReviewPayload;
  variant: AcademicCardVariant;
  readOnly?: boolean;
  onOpenDrawer?: () => void;
  onOpenFullscreen?: () => void;
}) {
  const stateKey = paperReviewStateKey(review, reviewIndex);
  const persistedMap = useWorkbench(
    state => state.nodes.find(node => node.id === nodeId)?.data.paperReviewState?.[stateKey],
  );
  const storeReadOnly = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
  const archived = useWorkbench(state => Boolean(state.nodes.find(node => node.id === nodeId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeReadOnly || archived);
  const notify = useWorkbench(state => state.notify);

  const [dimensionFilter, setDimensionFilter] = useState<'all' | ReviewDimension>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | ReviewSeverity>('all');
  const [showCompactForkBar, setShowCompactForkBar] = useState(false);
  const [creatingRevision, setCreatingRevision] = useState(false);

  const decisionsById = useMemo<Record<string, PaperReviewItemDecision>>(
    () => persistedMap ?? {},
    [persistedMap],
  );

  const claimBoundaryCount = useMemo(
    () => review.items.filter(item => item.claim_boundary_flag).length,
    [review.items],
  );

  const decisionCounts = useMemo(() => {
    const counts = { accept: 0, partial: 0, reject: 0, total: 0 };
    for (const item of review.items) {
      const dec = decisionsById[item.id]?.decision;
      if (dec === 'accept' || dec === 'partial' || dec === 'reject') {
        counts[dec] += 1;
        counts.total += 1;
      }
    }
    return counts;
  }, [review.items, decisionsById]);

  const filteredItems = useMemo(() => {
    return review.items.filter(item => {
      if (dimensionFilter !== 'all' && item.dimension !== dimensionFilter) return false;
      if (severityFilter !== 'all' && item.severity !== severityFilter) return false;
      return true;
    });
  }, [review.items, dimensionFilter, severityFilter]);

  const persistDecisions = (next: Record<string, PaperReviewItemDecision>) => {
    const currentNode = useWorkbench.getState().nodes.find(node => node.id === nodeId);
    const currentAll = currentNode?.data.paperReviewState ?? {};
    useWorkbench.getState().updateNodeData(nodeId, {
      paperReviewState: {
        ...currentAll,
        [stateKey]: next,
      },
    });
  };

  const handleSetDecision = (item: PaperReviewItem, nextState: Exclude<ReviewDecisionState, 'pending'>) => {
    if (readOnly) return;
    const existing = decisionsById[item.id];
    if (existing?.decision === nextState) {
      const nextMap = { ...decisionsById };
      delete nextMap[item.id];
      persistDecisions(nextMap);
      return;
    }
    persistDecisions({
      ...decisionsById,
      [item.id]: {
        decision: nextState,
        ...(existing?.note !== undefined ? { note: existing.note } : {}),
      },
    });
  };

  const handleNoteChange = (item: PaperReviewItem, note: string) => {
    if (readOnly) return;
    const existing = decisionsById[item.id];
    const currentDecision: ReviewDecisionState = existing?.decision ?? 'partial';
    persistDecisions({
      ...decisionsById,
      [item.id]: {
        decision: currentDecision,
        note,
      },
    });
  };

  const handlePerspectiveFork = (dimension: ReviewDimension) => {
    if (readOnly) return;
    try {
      const prompt = compilePerspectiveForkPrompt(review, dimension);
      const childId = openBranchDraft(nodeId);
      saveBranchQuestionText(childId, prompt);
      useWorkbench.getState().updateNodeData(
        childId,
        { dshPreset: 'standard', forceFork: true },
        false,
      );
      setShowCompactForkBar(false);
      notify('success', `已创建「${REVIEW_DIMENSION_META[dimension].label}」视角分叉深审节点（sessions.fork）`);
    } catch (caught) {
      notify('error', caught instanceof Error ? caught.message : String(caught));
    }
  };

  const handleCreateRevisionNode = async () => {
    if (readOnly || creatingRevision || decisionCounts.total === 0) return;
    setCreatingRevision(true);
    try {
      const state = useWorkbench.getState();
      const prompt = compilePeerReviewRevisionPrompt(review, decisionsById);
      const fallbackBaseline = resolveRevisionBaseline({
        reviewNodeId: nodeId,
        payload: review,
        nodes: state.nodes,
        edges: state.edges,
      });

      let beforeText = fallbackBaseline?.beforeText ?? '';
      let auditText = fallbackBaseline?.auditText;

      const readWorkspaceText = typeof window !== 'undefined'
        ? window.__dshThoughtDagHost?.researchMaterials?.readWorkspaceText
        : undefined;
      if (review.draft_path && typeof readWorkspaceText === 'function') {
        const workspaceId = state.projectId
          ? resolveArtifactWorkspaceId(state.projectId, nodeId, state.nodes)
          : undefined;
        const readIfPresent = async (path: string | undefined): Promise<string | undefined> => {
          if (!path) return undefined;
          try {
            const res = await readWorkspaceText({
              ...(workspaceId ? { workspaceId } : {}),
              path,
            });
            if (res?.ok && typeof res.content === 'string' && res.content.trim()) {
              return res.content;
            }
          } catch {
            /* fall back to graph-derived baseline text */
          }
          return undefined;
        };
        const [diskBefore, diskAudit] = await Promise.all([
          readIfPresent(review.draft_path),
          readIfPresent(review.audit_source_path),
        ]);
        if (diskBefore) beforeText = diskBefore;
        if (diskAudit) auditText = diskAudit;
      }

      const baseline: RevisionBaseline | undefined = beforeText.trim()
        ? {
          beforeText,
          draftPath: review.draft_path,
          ...(auditText ? { auditText } : {}),
          reviewNodeId: nodeId,
        }
        : undefined;

      const childId = openBranchDraft(nodeId);
      saveBranchQuestionText(childId, prompt);
      useWorkbench.getState().updateNodeData(
        childId,
        {
          dshPreset: 'standard',
          forceFork: false,
          ...(baseline ? { revisionBaseline: baseline } : {}),
        },
        false,
      );
      notify('success', `已按 ${decisionCounts.total} 条勾选决策向右创建修订节点`);
    } catch (caught) {
      notify('error', caught instanceof Error ? caught.message : String(caught));
    } finally {
      setCreatingRevision(false);
    }
  };

  const compact = variant === 'compact';

  return (
    <article
      className={`wb-rev-card wb-rev-card--${variant} nodrag nopan`}
      data-peer-review-card={variant}
      data-peer-review-node={nodeId}
      onClick={event => event.stopPropagation()}
    >
      <div className="wb-rev-readonly-banner" data-review-readonly-badge="" role="note">
        <span>只读审稿 · 未改原稿</span>
        <span className="wb-rev-scope-tag">{scopeLabel(review.review_scope)}</span>
      </div>

      <header className="wb-rev-head">
        <div className="wb-rev-head-text">
          <strong className="wb-rev-draft-path" title={review.draft_path}>@{review.draft_path}</strong>
          {review.audit_source_path ? (
            <span className="wb-rev-audit-path" title={review.audit_source_path}>
              审计源：@{review.audit_source_path}
            </span>
          ) : null}
        </div>
        {compact && onOpenFullscreen ? (
          <button
            type="button"
            className="wb-toolbar-btn"
            data-review-open-fullscreen=""
            onClick={event => {
              event.stopPropagation();
              onOpenFullscreen();
            }}
          >
            放大
          </button>
        ) : null}
      </header>

      <div className="wb-rev-counts" data-review-counts="">
        {ALL_SEVERITIES.map(sev => (
          <span
            key={sev}
            className={`wb-rev-count-pill ${SEVERITY_META[sev].className}`}
            data-review-count={sev}
          >
            {SEVERITY_META[sev].label} <strong>{review.summary[sev]}</strong>
          </span>
        ))}
        <span
          className={`wb-rev-count-pill${claimBoundaryCount > 0 ? ' is-claim-warn' : ''}`}
          data-review-claim-boundary-count={claimBoundaryCount}
        >
          主张边界告警 <strong>{claimBoundaryCount}</strong>
        </span>
      </div>

      {compact ? (
        <>
          <ul className="wb-rev-compact-list" data-review-compact-list="">
            {review.items.slice(0, 3).map(item => (
              <li key={item.id} className="wb-rev-compact-item" data-review-compact-item={item.id}>
                <span className={`wb-rev-sev-badge ${SEVERITY_META[item.severity].className}`}>
                  {SEVERITY_META[item.severity].label}
                </span>
                <div className="wb-rev-compact-item-body">
                  <div className="wb-rev-compact-meta">
                    <span className="wb-rev-location">{item.location}</span>
                    {item.claim_boundary_flag ? (
                      <span className="wb-rev-boundary-tag">边界</span>
                    ) : null}
                  </div>
                  <span className="wb-rev-item-issue">{item.issue}</span>
                </div>
              </li>
            ))}
          </ul>
          {review.items.length > 3 ? (
            <div className="wb-rev-more-hint">共 {review.items.length} 条审稿意见（展开抽屉逐条决策）</div>
          ) : null}

          <div className="wb-rev-compact-actions">
            {onOpenDrawer ? (
              <button
                type="button"
                className="wb-toolbar-btn wb-toolbar-btn--primary"
                data-open-review-drawer=""
                onClick={event => {
                  event.stopPropagation();
                  onOpenDrawer();
                }}
              >
                展开审稿清单抽屉
              </button>
            ) : null}
            <button
              type="button"
              className="wb-toolbar-btn"
              data-review-quick-fork-btn=""
              disabled={readOnly}
              onClick={event => {
                event.stopPropagation();
                setShowCompactForkBar(prev => !prev);
              }}
            >
              按视角分叉深审
            </button>
          </div>

          {showCompactForkBar ? (
            <div className="wb-rev-fork-bar is-compact" data-review-fork-bar="">
              <span className="wb-rev-fork-label">选择单视角分叉（sessions.fork）：</span>
              <div className="wb-rev-fork-btns">
                {ALL_REVIEW_DIMENSIONS.map(dim => (
                  <button
                    key={dim}
                    type="button"
                    className="wb-toolbar-btn"
                    data-review-fork-dimension={dim}
                    disabled={readOnly}
                    onClick={event => {
                      event.stopPropagation();
                      handlePerspectiveFork(dim);
                    }}
                  >
                    {REVIEW_DIMENSION_META[dim].shortLabel}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <ArtifactPathChips sourceNodeId={nodeId} artifacts={review.artifacts} variant="compact" readOnly={readOnly} />
        </>
      ) : (
        <>
          <section className="wb-rev-fork-bar" data-review-fork-bar="" aria-label="按视角分叉深审">
            <div className="wb-rev-fork-label">按视角分叉深审（原生 sessions.fork 独立分支）：</div>
            <div className="wb-rev-fork-btns">
              {ALL_REVIEW_DIMENSIONS.map(dim => (
                <button
                  key={dim}
                  type="button"
                  className="wb-toolbar-btn"
                  data-review-fork-dimension={dim}
                  disabled={readOnly}
                  title={REVIEW_DIMENSION_META[dim].description}
                  onClick={() => handlePerspectiveFork(dim)}
                >
                  {REVIEW_DIMENSION_META[dim].shortLabel}
                </button>
              ))}
            </div>
          </section>

          <div className="wb-rev-filters" data-review-filters="">
            <div className="wb-lit-filter-pills" role="group" aria-label="按审稿维度筛选">
              <button
                type="button"
                className={`wb-lit-filter-pill${dimensionFilter === 'all' ? ' is-active' : ''}`}
                data-review-filter-dimension="all"
                onClick={() => setDimensionFilter('all')}
              >
                全部维度 ({review.items.length})
              </button>
              {ALL_REVIEW_DIMENSIONS.map(dim => {
                const count = review.items.filter(item => item.dimension === dim).length;
                return (
                  <button
                    key={dim}
                    type="button"
                    className={`wb-lit-filter-pill${dimensionFilter === dim ? ' is-active' : ''}`}
                    data-review-filter-dimension={dim}
                    onClick={() => setDimensionFilter(dim)}
                  >
                    {REVIEW_DIMENSION_META[dim].shortLabel} ({count})
                  </button>
                );
              })}
            </div>
            <div className="wb-lit-filter-pills" role="group" aria-label="按严重度筛选">
              <button
                type="button"
                className={`wb-lit-filter-pill${severityFilter === 'all' ? ' is-active' : ''}`}
                data-review-filter-severity="all"
                onClick={() => setSeverityFilter('all')}
              >
                全部严重度
              </button>
              {ALL_SEVERITIES.map(sev => (
                <button
                  key={sev}
                  type="button"
                  className={`wb-lit-filter-pill${severityFilter === sev ? ' is-active' : ''}`}
                  data-review-filter-severity={sev}
                  onClick={() => setSeverityFilter(sev)}
                >
                  {SEVERITY_META[sev].label} ({review.summary[sev]})
                </button>
              ))}
            </div>
          </div>

          <ul className="wb-rev-items" data-review-items="">
            {filteredItems.length === 0 ? (
              <li className="wb-lit-empty">当前筛选条件下无匹配审稿条目。</li>
            ) : filteredItems.map(item => {
              const entry = decisionsById[item.id];
              const decision: ReviewDecisionState = entry?.decision ?? 'pending';
              const showNoteInput = decision === 'partial' || decision === 'reject';
              return (
                <li
                  key={item.id}
                  className={`wb-rev-item ${SEVERITY_META[item.severity].className}${decision !== 'pending' ? ` is-decided is-${decision}` : ''}`}
                  data-review-item={item.id}
                  data-review-item-dimension={item.dimension}
                  data-review-item-severity={item.severity}
                  data-review-item-decision={decision}
                >
                  <div className="wb-rev-item-top">
                    <span className={`wb-rev-sev-badge ${SEVERITY_META[item.severity].className}`}>
                      {SEVERITY_META[item.severity].label}
                    </span>
                    <span className="wb-ac-meta-pill">{REVIEW_DIMENSION_META[item.dimension].shortLabel}</span>
                    {item.claim_boundary_flag ? (
                      <span className="wb-rev-boundary-tag" data-review-claim-flag={item.id}>
                        主张边界告警
                      </span>
                    ) : null}
                    <span className="wb-rev-location">{item.location}</span>
                  </div>

                  <p className="wb-rev-item-issue">{item.issue}</p>
                  <p className="wb-rev-item-suggestion">
                    <strong>建议：</strong>{item.suggestion}
                  </p>

                  <div className="wb-rev-decision-row" role="group" aria-label={`条目 ${item.id} 决策`}>
                    {DECISION_BUTTONS.map(btn => {
                      const active = decision === btn.state;
                      return (
                        <button
                          key={btn.state}
                          type="button"
                          className={`wb-rev-decision-btn is-${btn.state}${active ? ' is-active' : ''}`}
                          data-review-decision-btn={btn.state}
                          aria-pressed={active}
                          disabled={readOnly}
                          onClick={() => handleSetDecision(item, btn.state)}
                        >
                          {btn.label}
                        </button>
                      );
                    })}
                  </div>

                  {showNoteInput ? (
                    <input
                      type="text"
                      className="wb-rev-note-input"
                      data-review-note-input={item.id}
                      disabled={readOnly}
                      value={entry?.note ?? ''}
                      placeholder={
                        decision === 'partial'
                          ? '填写部分采纳批注（修订范围说明）…'
                          : '填写驳回理由（将写入修改对照表）…'
                      }
                      onChange={event => handleNoteChange(item, event.target.value)}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>

          <footer className="wb-rev-action-bar" data-review-action-bar="">
            <div className="wb-rev-decision-summary" data-review-decision-summary="">
              已决策 <strong>{decisionCounts.total}</strong> / {review.items.length} 条
              （采纳 {decisionCounts.accept} · 部分采纳 {decisionCounts.partial} · 驳回 {decisionCounts.reject}）
            </div>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-review-create-revision-btn=""
              disabled={readOnly || creatingRevision || decisionCounts.total === 0}
              onClick={() => void handleCreateRevisionNode()}
            >
              {creatingRevision ? '正在读取草稿基线…' : '按勾选决策向右建修订节点'}
            </button>
            <ArtifactPathChips sourceNodeId={nodeId} artifacts={review.artifacts} variant="drawer" readOnly={readOnly} />
          </footer>
        </>
      )}
    </article>
  );
}
