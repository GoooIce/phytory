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
import { defaultMaterialsHost } from '../lib/host-bridge.ts';
import { useWorkbench } from '../store.ts';
import { openBranchDraft, saveBranchQuestionText } from '../lib/canvas-draft-store.ts';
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
  compilePeerReviewRevisionPrompt,
  compilePerspectiveForkPrompt,
  paperReviewStateKey,
  resolveRevisionBaseline,
  type RevisionBaseline,
} from '../lib/academic/revision-invariance.ts';
import {
  getAcademicSpecialtyCopy,
  localizeReviewDimension,
  localizeReviewScope,
} from '../lib/canvas-specialty-i18n.ts';
import { ArtifactPathChips } from './ArtifactPathChips.tsx';
import { InvalidAcademicCard, type AcademicCardVariant } from './LiteratureAuditCard.tsx';

const ALL_SEVERITIES: readonly ReviewSeverity[] = ['major', 'minor', 'polish'];

const SEVERITY_META: Record<ReviewSeverity, { label: string; className: string }> = {
  major: { label: 'Major', className: 'is-major' },
  minor: { label: 'Minor', className: 'is-minor' },
  polish: { label: 'Polish', className: 'is-polish' },
};

const DECISION_STATES: readonly Exclude<ReviewDecisionState, 'pending'>[] = [
  'accept',
  'partial',
  'reject',
];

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
  const locale = useWorkbench(state => state.locale);
  const validation = useMemo(
    () => externalValidation ?? validatePaperReview(payload),
    [externalValidation, payload],
  );

  if (!validation.ok) {
    return (
      <InvalidAcademicCard
        title={getAcademicSpecialtyCopy(locale).invalid.reviewTitle(validation.rawDraftPath)}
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
  const locale = useWorkbench(state => state.locale);
  const copy = getAcademicSpecialtyCopy(locale).review;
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
      notify('success', copy.notifyForked(localizeReviewDimension(dimension, locale).label));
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

      if (review.draft_path) {
        const workspaceId = state.projectId
          ? resolveArtifactWorkspaceId(state.projectId, nodeId, state.nodes)
          : undefined;
        const readIfPresent = async (path: string | undefined): Promise<string | undefined> => {
          if (!path || !workspaceId) return undefined;
          try {
            const res = await defaultMaterialsHost.readWorkspaceText({
              workspaceId,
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
      notify('success', copy.notifyRevisionCreated(decisionCounts.total));
    } catch (caught) {
      notify('error', caught instanceof Error ? caught.message : String(caught));
    } finally {
      setCreatingRevision(false);
    }
  };

  const compact = variant === 'compact';
  const summaryParts = copy.decisionSummary(decisionCounts, review.items.length);

  return (
    <article
      className={`wb-rev-card wb-rev-card--${variant} nodrag nopan`}
      data-peer-review-card={variant}
      data-peer-review-node={nodeId}
      onClick={event => event.stopPropagation()}
    >
      <div className="wb-rev-readonly-banner" data-review-readonly-badge="" role="note">
        <span>{copy.readOnlyBanner}</span>
        <span className="wb-rev-scope-tag">{localizeReviewScope(review.review_scope, locale)}</span>
      </div>

      <header className="wb-rev-head">
        <div className="wb-rev-head-text">
          <strong className="wb-rev-draft-path" title={review.draft_path}>@{review.draft_path}</strong>
          {review.audit_source_path ? (
            <span className="wb-rev-audit-path" title={review.audit_source_path}>
              {copy.auditSourcePrefix}@{review.audit_source_path}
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
            {copy.expandFullscreen}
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
          {copy.claimBoundaryLabel} <strong>{claimBoundaryCount}</strong>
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
                      <span className="wb-rev-boundary-tag">{copy.boundaryShortTag}</span>
                    ) : null}
                  </div>
                  <span className="wb-rev-item-issue">{item.issue}</span>
                </div>
              </li>
            ))}
          </ul>
          {review.items.length > 3 ? (
            <div className="wb-rev-more-hint">{copy.moreItemsHint(review.items.length)}</div>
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
                {copy.openDrawerBtn}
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
              {copy.quickForkBtn}
            </button>
          </div>

          {showCompactForkBar ? (
            <div className="wb-rev-fork-bar is-compact" data-review-fork-bar="">
              <span className="wb-rev-fork-label">{copy.compactForkLabel}</span>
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
                    {localizeReviewDimension(dim, locale).shortLabel}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <ArtifactPathChips sourceNodeId={nodeId} artifacts={review.artifacts} variant="compact" readOnly={readOnly} />
        </>
      ) : (
        <>
          <section className="wb-rev-fork-bar" data-review-fork-bar="" aria-label={copy.drawerForkAria}>
            <div className="wb-rev-fork-label">{copy.drawerForkLabel}</div>
            <div className="wb-rev-fork-btns">
              {ALL_REVIEW_DIMENSIONS.map(dim => {
                const dimMeta = localizeReviewDimension(dim, locale);
                return (
                  <button
                    key={dim}
                    type="button"
                    className="wb-toolbar-btn"
                    data-review-fork-dimension={dim}
                    disabled={readOnly}
                    title={dimMeta.description}
                    onClick={() => handlePerspectiveFork(dim)}
                  >
                    {dimMeta.shortLabel}
                  </button>
                );
              })}
            </div>
          </section>

          <div className="wb-rev-filters" data-review-filters="">
            <div className="wb-lit-filter-pills" role="group" aria-label={copy.filterDimensionAria}>
              <button
                type="button"
                className={`wb-lit-filter-pill${dimensionFilter === 'all' ? ' is-active' : ''}`}
                data-review-filter-dimension="all"
                onClick={() => setDimensionFilter('all')}
              >
                {copy.filterAllDimensions(review.items.length)}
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
                    {localizeReviewDimension(dim, locale).shortLabel} ({count})
                  </button>
                );
              })}
            </div>
            <div className="wb-lit-filter-pills" role="group" aria-label={copy.filterSeverityAria}>
              <button
                type="button"
                className={`wb-lit-filter-pill${severityFilter === 'all' ? ' is-active' : ''}`}
                data-review-filter-severity="all"
                onClick={() => setSeverityFilter('all')}
              >
                {copy.filterAllSeverities}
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
              <li className="wb-lit-empty">{copy.emptyFiltered}</li>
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
                    <span className="wb-ac-meta-pill">{localizeReviewDimension(item.dimension, locale).shortLabel}</span>
                    {item.claim_boundary_flag ? (
                      <span className="wb-rev-boundary-tag" data-review-claim-flag={item.id}>
                        {copy.claimBoundaryLabel}
                      </span>
                    ) : null}
                    <span className="wb-rev-location">{item.location}</span>
                  </div>

                  <p className="wb-rev-item-issue">{item.issue}</p>
                  <p className="wb-rev-item-suggestion">
                    <strong>{copy.suggestionPrefix}</strong>{item.suggestion}
                  </p>

                  <div className="wb-rev-decision-row" role="group" aria-label={copy.decisionGroupAria(item.id)}>
                    {DECISION_STATES.map(state => {
                      const active = decision === state;
                      return (
                        <button
                          key={state}
                          type="button"
                          className={`wb-rev-decision-btn is-${state}${active ? ' is-active' : ''}`}
                          data-review-decision-btn={state}
                          aria-pressed={active}
                          disabled={readOnly}
                          onClick={() => handleSetDecision(item, state)}
                        >
                          {copy.decisions[state]}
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
                          ? copy.partialNotePlaceholder
                          : copy.rejectNotePlaceholder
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
              {summaryParts.prefix}<strong>{decisionCounts.total}</strong>{summaryParts.mid}
            </div>
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-review-create-revision-btn=""
              disabled={readOnly || creatingRevision || decisionCounts.total === 0}
              onClick={() => void handleCreateRevisionNode()}
            >
              {creatingRevision ? copy.creatingRevision : copy.createRevisionBtn}
            </button>
            <ArtifactPathChips sourceNodeId={nodeId} artifacts={review.artifacts} variant="drawer" readOnly={readOnly} />
          </footer>
        </>
      )}
    </article>
  );
}
