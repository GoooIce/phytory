/**
 * ADR 0038 — `LiteratureAuditCard` (CopilotKit surface component for `literature-review/1`).
 *
 * Supports three variants:
 * - `compact` (408px canvas card): boundary banner, status count strip, top 3 items,
 *   drawer expand button, quick child-branch button, and workspace artifact path chips.
 * - `drawer` (380px right docked drawer `文献核验` tab) & `fullscreen`:
 *   full PRISMA funnel, source gap disclosure, status/source/keyword filters,
 *   tiered selection guardrails (retracted second confirmation; unverified blocked from `/paper-draft`),
 *   and right-hand draft node compilation.
 *
 * Interactive selection state persists solely inside the canvas node's
 * `literatureAuditState` JSON — never touching `/api/human-records`.
 */
import { useMemo, useState } from 'react';
import { useWorkbench } from '../store.ts';
import { openBranchDraft, saveBranchQuestionText } from '../lib/canvas-draft-store.ts';
import {
  compileSelectedLiteraturePrompt,
  literatureAuditStateKey,
  validateLiteratureAudit,
  validateLiteratureSelectionForTarget,
  type CitationAuditStatus,
  type LiteratureAuditItem,
  type LiteratureAuditPayload,
  type LiteratureAuditValidationResult,
} from '../lib/academic/contracts.ts';
import {
  formatAuthorsBriefLocalized,
  getAcademicSpecialtyCopy,
  localizeCitationAuditStatus,
} from '../lib/canvas-specialty-i18n.ts';
import { ArtifactPathChips } from './ArtifactPathChips.tsx';

export type AcademicCardVariant = 'compact' | 'drawer' | 'fullscreen';

export interface InvalidAcademicCardProps {
  title?: string;
  errors: readonly string[];
  rawPayload?: unknown;
  compact?: boolean;
}

export function InvalidAcademicCard({
  title,
  errors,
  rawPayload,
  compact = false,
}: InvalidAcademicCardProps) {
  const locale = useWorkbench(state => state.locale);
  const copy = getAcademicSpecialtyCopy(locale).invalid;
  return (
    <article
      className={`wb-ac-card wb-ac-card--error wb-lit-card is-${compact ? 'compact' : 'drawer'} nodrag nopan`}
      data-academic-card-invalid=""
      role="alert"
      onClick={event => event.stopPropagation()}
    >
      <header className="wb-ac-head">
        <div className="wb-ac-head-text">
          <strong className="wb-ac-title">{title || copy.defaultTitle}</strong>
          <span className="wb-ac-subtitle">{copy.subtitle}</span>
        </div>
        <span className="wb-ac-badge wb-ac-badge--error">Fail-Closed</span>
      </header>
      <ul className="wb-ac-error-list">
        {errors.slice(0, compact ? 3 : 10).map((err, idx) => (
          <li key={idx}>{err}</li>
        ))}
      </ul>
      {!compact && rawPayload !== undefined ? (
        <details className="wb-ac-spec-details">
          <summary>{copy.rawPayloadSummary}</summary>
          <pre className="wb-ac-spec-pre">{JSON.stringify(rawPayload, null, 2)}</pre>
        </details>
      ) : null}
    </article>
  );
}

const STATUS_CLASS: Record<CitationAuditStatus, string> = {
  verified_fulltext: 'is-verified',
  abstract_only: 'is-abstract',
  retracted: 'is-retracted',
  unverified: 'is-unverified',
};

const ALL_STATUSES: readonly CitationAuditStatus[] = [
  'verified_fulltext',
  'abstract_only',
  'retracted',
  'unverified',
];

function summarizeCounts(items: readonly LiteratureAuditItem[]): Record<CitationAuditStatus, number> {
  const counts: Record<CitationAuditStatus, number> = {
    verified_fulltext: 0,
    abstract_only: 0,
    retracted: 0,
    unverified: 0,
  };
  for (const item of items) {
    counts[item.status] += 1;
  }
  return counts;
}

export interface LiteratureAuditCardProps {
  nodeId: string;
  auditIndex: number;
  payload: unknown;
  validation?: LiteratureAuditValidationResult;
  variant?: AcademicCardVariant;
  readOnly?: boolean;
  onOpenDrawer?: () => void;
  onOpenFullscreen?: () => void;
}

export function LiteratureAuditCard({
  nodeId,
  auditIndex,
  payload,
  validation: externalValidation,
  variant = 'compact',
  readOnly,
  onOpenDrawer,
  onOpenFullscreen,
}: LiteratureAuditCardProps) {
  const locale = useWorkbench(state => state.locale);
  const validation = useMemo(
    () => externalValidation ?? validateLiteratureAudit(payload),
    [externalValidation, payload],
  );

  if (!validation.ok) {
    return (
      <InvalidAcademicCard
        title={getAcademicSpecialtyCopy(locale).invalid.literatureTitle(validation.rawTopic)}
        errors={validation.errors}
        rawPayload={payload}
        compact={variant === 'compact'}
      />
    );
  }

  return (
    <ValidatedLiteratureAuditCard
      nodeId={nodeId}
      auditIndex={auditIndex}
      audit={validation.value}
      variant={variant}
      readOnly={readOnly}
      onOpenDrawer={onOpenDrawer}
      onOpenFullscreen={onOpenFullscreen}
    />
  );
}

function ValidatedLiteratureAuditCard({
  nodeId,
  auditIndex,
  audit,
  variant,
  readOnly: readOnlyProp,
  onOpenDrawer,
  onOpenFullscreen,
}: {
  nodeId: string;
  auditIndex: number;
  audit: LiteratureAuditPayload;
  variant: AcademicCardVariant;
  readOnly?: boolean;
  onOpenDrawer?: () => void;
  onOpenFullscreen?: () => void;
}) {
  const locale = useWorkbench(state => state.locale);
  const copy = getAcademicSpecialtyCopy(locale).literature;
  const stateKey = literatureAuditStateKey(audit, auditIndex);
  const persisted = useWorkbench(
    state => state.nodes.find(node => node.id === nodeId)?.data.literatureAuditState?.[stateKey],
  );
  const storeReadOnly = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
  const archived = useWorkbench(state => Boolean(state.nodes.find(node => node.id === nodeId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeReadOnly || archived);
  const notify = useWorkbench(state => state.notify);

  const [statusFilter, setStatusFilter] = useState<'all' | CitationAuditStatus>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [queryText, setQueryText] = useState<string>('');
  const [pendingRetractedId, setPendingRetractedId] = useState<string | null>(null);
  const [targetSkill, setTargetSkill] = useState<string>('');

  const itemIdSet = useMemo(() => new Set(audit.items.map(item => item.id)), [audit.items]);
  const counts = useMemo(() => summarizeCounts(audit.items), [audit.items]);
  const uniqueSources = useMemo(
    () => Array.from(new Set(audit.items.map(item => item.source))),
    [audit.items],
  );

  const selectedIds = useMemo(
    () => (persisted?.selectedIds ?? []).filter(id => itemIdSet.has(id)),
    [persisted?.selectedIds, itemIdSet],
  );
  const retractedConfirmedIds = useMemo(
    () => (persisted?.retractedConfirmedIds ?? []).filter(id => itemIdSet.has(id)),
    [persisted?.retractedConfirmedIds, itemIdSet],
  );
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const confirmedSet = useMemo(() => new Set(retractedConfirmedIds), [retractedConfirmedIds]);

  const effectiveTarget = targetSkill || undefined;
  const selectionCheck = useMemo(
    () => validateLiteratureSelectionForTarget(audit, selectedIds, retractedConfirmedIds, effectiveTarget),
    [audit, selectedIds, retractedConfirmedIds, effectiveTarget],
  );
  const acceptedCount = selectionCheck.acceptedItems.length;

  const persistSelection = (nextSelected: string[], nextConfirmed: string[]) => {
    const dedupSelected = Array.from(new Set(nextSelected.filter(id => itemIdSet.has(id))));
    const dedupConfirmed = Array.from(new Set(nextConfirmed.filter(id => itemIdSet.has(id))));
    const currentNode = useWorkbench.getState().nodes.find(node => node.id === nodeId);
    const currentMap = currentNode?.data.literatureAuditState ?? {};
    useWorkbench.getState().updateNodeData(nodeId, {
      literatureAuditState: {
        ...currentMap,
        [stateKey]: {
          selectedIds: dedupSelected,
          retractedConfirmedIds: dedupConfirmed,
        },
      },
    });
  };

  const handleToggleItem = (item: LiteratureAuditItem) => {
    if (readOnly) return;
    const isChecked = selectedSet.has(item.id)
      && (item.status !== 'retracted' || confirmedSet.has(item.id));

    if (isChecked) {
      const nextSelected = selectedIds.filter(id => id !== item.id);
      const nextConfirmed = item.status === 'retracted'
        ? retractedConfirmedIds.filter(id => id !== item.id)
        : retractedConfirmedIds;
      if (pendingRetractedId === item.id) setPendingRetractedId(null);
      persistSelection(nextSelected, nextConfirmed);
      return;
    }

    if (item.status === 'retracted' && !confirmedSet.has(item.id)) {
      setPendingRetractedId(item.id);
      return;
    }

    persistSelection([...selectedIds, item.id], retractedConfirmedIds);
  };

  const handleConfirmRetracted = (itemId: string) => {
    if (readOnly) return;
    setPendingRetractedId(null);
    persistSelection([...selectedIds, itemId], [...retractedConfirmedIds, itemId]);
  };

  const handleCreateChildNode = () => {
    if (readOnly || acceptedCount === 0) return;
    try {
      const resolvedTarget = selectionCheck.blockedForDraft
        ? '/lit-review'
        : effectiveTarget;
      const compiled = compileSelectedLiteraturePrompt(
        audit,
        selectedIds,
        retractedConfirmedIds,
        resolvedTarget ? { targetSkill: resolvedTarget } : undefined,
      );
      const childId = openBranchDraft(nodeId);
      saveBranchQuestionText(childId, compiled);
      useWorkbench.getState().updateNodeData(childId, { dshPreset: 'standard' }, false);
      notify(
        'success',
        copy.notifyCreated(acceptedCount, selectionCheck.blockedForDraft),
      );
    } catch (caught) {
      notify('error', caught instanceof Error ? caught.message : String(caught));
    }
  };

  const filteredItems = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    return audit.items.filter(item => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (sourceFilter !== 'all' && item.source !== sourceFilter) return false;
      if (!q) return true;
      const haystack = [
        item.title,
        item.authors.join(' '),
        item.year !== null ? String(item.year) : '',
        item.venue ?? '',
        item.doi ?? '',
        item.source,
      ].join(' ').toLowerCase();
      return haystack.includes(q);
    });
  }, [audit.items, statusFilter, sourceFilter, queryText]);

  const compact = variant === 'compact';

  return (
    <article
      className={`wb-lit-card wb-lit-card--${variant} nodrag nopan`}
      data-literature-audit-card={variant}
      data-literature-audit-node={nodeId}
      onClick={event => event.stopPropagation()}
    >
      <div className="wb-lit-boundary-banner" data-lit-boundary-banner="" role="note">
        {copy.boundaryBanner}
      </div>

      <header className="wb-lit-head">
        <div className="wb-lit-head-text">
          <strong className="wb-lit-topic">{audit.topic}</strong>
          <span className="wb-lit-query" title={audit.query_summary}>{audit.query_summary}</span>
        </div>
        {compact && onOpenFullscreen ? (
          <button
            type="button"
            className="wb-toolbar-btn"
            data-lit-open-fullscreen=""
            onClick={event => {
              event.stopPropagation();
              onOpenFullscreen();
            }}
          >
            {copy.expandFullscreen}
          </button>
        ) : null}
      </header>

      <div className="wb-lit-counts" data-lit-counts="">
        {ALL_STATUSES.map(status => (
          <span
            key={status}
            className={`wb-lit-count-pill ${STATUS_CLASS[status]}`}
            data-lit-count={status}
          >
            {localizeCitationAuditStatus(status, locale)} <strong>{counts[status]}</strong>
          </span>
        ))}
      </div>

      {audit.sources_unavailable.length > 0 ? (
        <div className="wb-lit-gap-banner" data-lit-sources-unavailable="" role="status">
          <strong>{copy.sourceGapPrefix}</strong>
          {audit.sources_unavailable.map(gap => copy.sourceGapItem(gap.source, gap.reason)).join(copy.sourceGapSep)}
        </div>
      ) : null}

      {compact ? (
        <>
          <ul className="wb-lit-compact-list" data-lit-compact-list="">
            {audit.items.slice(0, 3).map(item => (
              <li key={item.id} className="wb-lit-compact-item" data-lit-compact-item={item.id}>
                <span className={`wb-lit-status-badge ${STATUS_CLASS[item.status]}`}>
                  {localizeCitationAuditStatus(item.status, locale)}
                </span>
                <div className="wb-lit-compact-item-body">
                  <span className="wb-lit-item-title">{item.title}</span>
                  <span className="wb-lit-item-meta">
                    {formatAuthorsBriefLocalized(item.authors, locale)} · {item.year ?? copy.unknownYear} · {item.source}
                  </span>
                </div>
              </li>
            ))}
          </ul>
          {audit.items.length > 3 ? (
            <div className="wb-lit-more-hint">{copy.moreItemsHint(audit.items.length)}</div>
          ) : null}

          <div className="wb-lit-compact-actions">
            {onOpenDrawer ? (
              <button
                type="button"
                className="wb-toolbar-btn wb-toolbar-btn--primary"
                data-open-literature-drawer=""
                onClick={event => {
                  event.stopPropagation();
                  onOpenDrawer();
                }}
              >
                {copy.openDrawerBtn}
              </button>
            ) : null}
            {acceptedCount > 0 ? (
              <button
                type="button"
                className="wb-toolbar-btn"
                data-lit-create-child-btn=""
                disabled={readOnly}
                onClick={event => {
                  event.stopPropagation();
                  handleCreateChildNode();
                }}
              >
                {copy.createChildCompact(acceptedCount, selectionCheck.blockedForDraft)}
              </button>
            ) : null}
          </div>

          <ArtifactPathChips sourceNodeId={nodeId} artifacts={audit.artifacts} variant="compact" readOnly={readOnly} />
        </>
      ) : (
        <>
          <section className="wb-lit-prisma" data-lit-prisma="" aria-label={copy.prismaAria}>
            <div className="wb-lit-prisma-step">
              <span>{copy.prismaIdentified}</span>
              <strong>{audit.prisma.identified}</strong>
            </div>
            <span className="wb-lit-prisma-arrow" aria-hidden="true">→</span>
            <div className="wb-lit-prisma-step">
              <span>{copy.prismaDeduplicated}</span>
              <strong>{audit.prisma.deduplicated}</strong>
            </div>
            <span className="wb-lit-prisma-arrow" aria-hidden="true">→</span>
            <div className="wb-lit-prisma-step">
              <span>{copy.prismaScreened}</span>
              <strong>{audit.prisma.screened}</strong>
            </div>
            <span className="wb-lit-prisma-arrow" aria-hidden="true">→</span>
            <div className="wb-lit-prisma-step is-included">
              <span>{copy.prismaIncluded}</span>
              <strong>{audit.prisma.included}</strong>
            </div>
          </section>

          <div className="wb-lit-sources-row" data-lit-sources-queried="">
            <span className="wb-lit-section-label">{copy.sourcesQueriedLabel}</span>
            {audit.sources_queried.map(src => (
              <span key={src} className="wb-ac-meta-pill">{src}</span>
            ))}
          </div>

          <div className="wb-lit-filters" data-lit-filters="">
            <div className="wb-lit-filter-pills" role="group" aria-label={copy.filterStatusAria}>
              <button
                type="button"
                className={`wb-lit-filter-pill${statusFilter === 'all' ? ' is-active' : ''}`}
                data-lit-filter-status="all"
                onClick={() => setStatusFilter('all')}
              >
                {copy.filterAll(audit.items.length)}
              </button>
              {ALL_STATUSES.map(status => (
                <button
                  key={status}
                  type="button"
                  className={`wb-lit-filter-pill${statusFilter === status ? ' is-active' : ''}`}
                  data-lit-filter-status={status}
                  onClick={() => setStatusFilter(status)}
                >
                  {localizeCitationAuditStatus(status, locale)} ({counts[status]})
                </button>
              ))}
            </div>
            <div className="wb-lit-filter-inputs">
              <select
                className="wb-lit-select"
                aria-label={copy.filterSourceAria}
                data-lit-filter-source=""
                value={sourceFilter}
                onChange={event => setSourceFilter(event.target.value)}
              >
                <option value="all">{copy.filterAllSources}</option>
                {uniqueSources.map(src => (
                  <option key={src} value={src}>{src}</option>
                ))}
              </select>
              <input
                type="search"
                className="wb-lit-search"
                aria-label={copy.filterQueryAria}
                data-lit-filter-query=""
                placeholder={copy.filterQueryPlaceholder}
                value={queryText}
                onChange={event => setQueryText(event.target.value)}
              />
            </div>
          </div>

          <ul className="wb-lit-items" data-lit-items="">
            {filteredItems.length === 0 ? (
              <li className="wb-lit-empty">{copy.emptyFiltered}</li>
            ) : filteredItems.map(item => {
              const checked = selectedSet.has(item.id)
                && (item.status !== 'retracted' || confirmedSet.has(item.id));
              const showRetractedConfirm = pendingRetractedId === item.id;
              return (
                <li
                  key={item.id}
                  className={`wb-lit-item ${STATUS_CLASS[item.status]}${checked ? ' is-selected' : ''}`}
                  data-lit-item={item.id}
                  data-lit-item-status={item.status}
                >
                  <label className="wb-lit-item-row">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={readOnly}
                      data-lit-item-checkbox={item.id}
                      onChange={() => handleToggleItem(item)}
                    />
                    <div className="wb-lit-item-content">
                      <div className="wb-lit-item-badges">
                        <span className={`wb-lit-status-badge ${STATUS_CLASS[item.status]}`}>
                          {localizeCitationAuditStatus(item.status, locale)}
                        </span>
                        {item.status === 'abstract_only' ? (
                          <span className="wb-lit-tag-warn" title={copy.abstractOnlyRiskTitle}>[ABSTRACT_ONLY]</span>
                        ) : null}
                        {item.status === 'retracted' ? (
                          <span className="wb-lit-tag-danger" title={copy.retractedRiskTitle}>[RETRACTED]</span>
                        ) : null}
                        {item.status === 'unverified' ? (
                          <span className="wb-lit-tag-muted" title={copy.unverifiedRiskTitle}>[UNVERIFIED]</span>
                        ) : null}
                        <span className="wb-ac-meta-pill">{item.source}</span>
                      </div>
                      <strong className="wb-lit-item-title">{item.title}</strong>
                      <div className="wb-lit-item-meta">
                        <span>{formatAuthorsBriefLocalized(item.authors, locale)}</span>
                        <span>· {item.year ?? copy.unknownYear}</span>
                        {item.venue ? <span>· {item.venue}</span> : null}
                      </div>
                      {item.doi ? <div className="wb-lit-item-code">DOI: {item.doi}</div> : null}
                      {item.local_pdf_path ? (
                        <div className="wb-lit-item-code">{copy.localFulltextPrefix}@{item.local_pdf_path}</div>
                      ) : null}
                      {item.abstract_snippet ? (
                        <p className="wb-lit-item-abstract">{item.abstract_snippet}</p>
                      ) : null}
                      {item.retraction_note ? (
                        <div className="wb-lit-item-retraction" role="note">
                          {copy.retractionNotePrefix}{item.retraction_note}
                        </div>
                      ) : null}
                      {item.status === 'unverified' ? (
                        <div className="wb-lit-unverified-notice" data-lit-unverified-notice={item.id}>
                          {copy.unverifiedNotice}
                        </div>
                      ) : null}
                    </div>
                  </label>

                  {showRetractedConfirm ? (
                    <div
                      className="wb-lit-retracted-confirm"
                      data-retracted-confirm-panel={item.id}
                      role="alertdialog"
                      aria-label={copy.retractedConfirmAria}
                    >
                      <p className="wb-lit-retracted-confirm-text">
                        <strong>{copy.retractedConfirmLead}</strong>{copy.retractedConfirmBeforeTag}
                        <code>{copy.retractedConfirmTagText}</code>{copy.retractedConfirmAfterTag}
                      </p>
                      <div className="wb-lit-retracted-confirm-actions">
                        <button
                          type="button"
                          className="wb-toolbar-btn wb-toolbar-btn--danger"
                          data-retracted-confirm-btn={item.id}
                          onClick={() => handleConfirmRetracted(item.id)}
                        >
                          {copy.retractedConfirmBtn}
                        </button>
                        <button
                          type="button"
                          className="wb-toolbar-btn"
                          data-retracted-cancel-btn={item.id}
                          onClick={() => setPendingRetractedId(null)}
                        >
                          {copy.cancel}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>

          <footer className="wb-lit-action-bar" data-lit-action-bar="">
            {selectionCheck.blockedForDraft ? (
              <div className="wb-lit-draft-blocked" data-lit-draft-blocked="" role="status">
                {copy.draftBlockedBefore}<code>unverified</code>{copy.draftBlockedMid1}<code>/paper-draft</code>{copy.draftBlockedMid2}<code>/lit-review</code>{copy.draftBlockedAfter}
              </div>
            ) : null}
            <div className="wb-lit-action-controls">
              <label className="wb-lit-target-wrap">
                <span>{copy.downstreamTargetLabel}</span>
                <select
                  className="wb-lit-select"
                  data-lit-target-skill=""
                  value={selectionCheck.blockedForDraft ? '/lit-review' : targetSkill}
                  disabled={readOnly || selectionCheck.blockedForDraft}
                  onChange={event => setTargetSkill(event.target.value)}
                >
                  <option value="">{copy.targetGeneral}</option>
                  <option value="/paper-draft" disabled={selectionCheck.blockedForDraft}>
                    {copy.targetPaperDraft}
                  </option>
                  <option value="/lit-review">{copy.targetLitReview}</option>
                </select>
              </label>
              <button
                type="button"
                className="wb-toolbar-btn wb-toolbar-btn--primary"
                data-lit-create-child-btn=""
                disabled={readOnly || acceptedCount === 0}
                onClick={handleCreateChildNode}
              >
                {copy.createChildDrawer(acceptedCount, selectionCheck.blockedForDraft)}
              </button>
            </div>

            <ArtifactPathChips sourceNodeId={nodeId} artifacts={audit.artifacts} variant="drawer" readOnly={readOnly} />

            <div className="wb-lit-provenance-foot">
              <span>{copy.provenanceScript}<code>{audit.provenance.script_ref}</code></span>
              <span>{copy.provenanceFetchedAt(audit.provenance.fetched_at)}</span>
            </div>
          </footer>
        </>
      )}
    </article>
  );
}
