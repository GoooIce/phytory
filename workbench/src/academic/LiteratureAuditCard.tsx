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
import { openBranchDraft, saveBranchQuestionText } from '../lib/canvas-branch-references.ts';
import {
  ABSTRACT_ONLY_RISK_TAG,
  RETRACTED_RISK_TAG,
  UNVERIFIED_RISK_TAG,
  compileSelectedLiteraturePrompt,
  literatureAuditStateKey,
  validateLiteratureAudit,
  validateLiteratureSelectionForTarget,
  type CitationAuditStatus,
  type LiteratureAuditItem,
  type LiteratureAuditPayload,
  type LiteratureAuditValidationResult,
} from '../lib/academic/contracts.ts';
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
  return (
    <article
      className={`wb-ac-card wb-ac-card--error wb-lit-card is-${compact ? 'compact' : 'drawer'} nodrag nopan`}
      data-academic-card-invalid=""
      role="alert"
      onClick={event => event.stopPropagation()}
    >
      <header className="wb-ac-head">
        <div className="wb-ac-head-text">
          <strong className="wb-ac-title">{title || '学术结构化卡片校验失败（Fail-Closed）'}</strong>
          <span className="wb-ac-subtitle">载荷未通过 Zod 契约校验，已阻止渲染以避免静默误导</span>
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
          <summary>查看原始载荷诊断信息</summary>
          <pre className="wb-ac-spec-pre">{JSON.stringify(rawPayload, null, 2)}</pre>
        </details>
      ) : null}
    </article>
  );
}

const STATUS_META: Record<CitationAuditStatus, { label: string; className: string }> = {
  verified_fulltext: { label: '已核实', className: 'is-verified' },
  abstract_only: { label: '仅摘要', className: 'is-abstract' },
  retracted: { label: '撤稿告警', className: 'is-retracted' },
  unverified: { label: '未核验', className: 'is-unverified' },
};

const ALL_STATUSES: readonly CitationAuditStatus[] = [
  'verified_fulltext',
  'abstract_only',
  'retracted',
  'unverified',
];

function formatAuthorsBrief(authors: readonly string[]): string {
  if (authors.length === 0) return '未知作者';
  if (authors.length <= 2) return authors.join(', ');
  return `${authors[0]} 等 (${authors.length} 位作者)`;
}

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
  const validation = useMemo(
    () => externalValidation ?? validateLiteratureAudit(payload),
    [externalValidation, payload],
  );

  if (!validation.ok) {
    return (
      <InvalidAcademicCard
        title={validation.rawTopic ? `文献核验卡校验失败：${validation.rawTopic}` : '文献核验卡校验失败'}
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
        selectionCheck.blockedForDraft
          ? `已带 ${acceptedCount} 篇文献向右创建补核验节点（/lit-review）`
          : `已带已选 ${acceptedCount} 篇文献向右创建草稿节点`,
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
        外部文献 · 非冻结证据库记录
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
            放大
          </button>
        ) : null}
      </header>

      <div className="wb-lit-counts" data-lit-counts="">
        {ALL_STATUSES.map(status => (
          <span
            key={status}
            className={`wb-lit-count-pill ${STATUS_META[status].className}`}
            data-lit-count={status}
          >
            {STATUS_META[status].label} <strong>{counts[status]}</strong>
          </span>
        ))}
      </div>

      {audit.sources_unavailable.length > 0 ? (
        <div className="wb-lit-gap-banner" data-lit-sources-unavailable="" role="status">
          <strong>检索缺口（未用模型记忆补全）：</strong>
          {audit.sources_unavailable.map(gap => `${gap.source}（${gap.reason}）`).join('；')}
        </div>
      ) : null}

      {compact ? (
        <>
          <ul className="wb-lit-compact-list" data-lit-compact-list="">
            {audit.items.slice(0, 3).map(item => (
              <li key={item.id} className="wb-lit-compact-item" data-lit-compact-item={item.id}>
                <span className={`wb-lit-status-badge ${STATUS_META[item.status].className}`}>
                  {STATUS_META[item.status].label}
                </span>
                <div className="wb-lit-compact-item-body">
                  <span className="wb-lit-item-title">{item.title}</span>
                  <span className="wb-lit-item-meta">
                    {formatAuthorsBrief(item.authors)} · {item.year ?? '年份未知'} · {item.source}
                  </span>
                </div>
              </li>
            ))}
          </ul>
          {audit.items.length > 3 ? (
            <div className="wb-lit-more-hint">共 {audit.items.length} 条文献记录（展开抽屉查看全部与勾选）</div>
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
                展开文献核验抽屉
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
                {selectionCheck.blockedForDraft
                  ? `带已选 ${acceptedCount} 篇建补核验节点`
                  : `带已选 ${acceptedCount} 篇向右建节点`}
              </button>
            ) : null}
          </div>

          <ArtifactPathChips sourceNodeId={nodeId} artifacts={audit.artifacts} variant="compact" readOnly={readOnly} />
        </>
      ) : (
        <>
          <section className="wb-lit-prisma" data-lit-prisma="" aria-label="PRISMA 筛选漏斗">
            <div className="wb-lit-prisma-step">
              <span>识别</span>
              <strong>{audit.prisma.identified}</strong>
            </div>
            <span className="wb-lit-prisma-arrow" aria-hidden="true">→</span>
            <div className="wb-lit-prisma-step">
              <span>去重</span>
              <strong>{audit.prisma.deduplicated}</strong>
            </div>
            <span className="wb-lit-prisma-arrow" aria-hidden="true">→</span>
            <div className="wb-lit-prisma-step">
              <span>初筛</span>
              <strong>{audit.prisma.screened}</strong>
            </div>
            <span className="wb-lit-prisma-arrow" aria-hidden="true">→</span>
            <div className="wb-lit-prisma-step is-included">
              <span>纳入</span>
              <strong>{audit.prisma.included}</strong>
            </div>
          </section>

          <div className="wb-lit-sources-row" data-lit-sources-queried="">
            <span className="wb-lit-section-label">检索来源：</span>
            {audit.sources_queried.map(src => (
              <span key={src} className="wb-ac-meta-pill">{src}</span>
            ))}
          </div>

          <div className="wb-lit-filters" data-lit-filters="">
            <div className="wb-lit-filter-pills" role="group" aria-label="按核验状态筛选">
              <button
                type="button"
                className={`wb-lit-filter-pill${statusFilter === 'all' ? ' is-active' : ''}`}
                data-lit-filter-status="all"
                onClick={() => setStatusFilter('all')}
              >
                全部 ({audit.items.length})
              </button>
              {ALL_STATUSES.map(status => (
                <button
                  key={status}
                  type="button"
                  className={`wb-lit-filter-pill${statusFilter === status ? ' is-active' : ''}`}
                  data-lit-filter-status={status}
                  onClick={() => setStatusFilter(status)}
                >
                  {STATUS_META[status].label} ({counts[status]})
                </button>
              ))}
            </div>
            <div className="wb-lit-filter-inputs">
              <select
                className="wb-lit-select"
                aria-label="按来源库筛选"
                data-lit-filter-source=""
                value={sourceFilter}
                onChange={event => setSourceFilter(event.target.value)}
              >
                <option value="all">全部来源</option>
                {uniqueSources.map(src => (
                  <option key={src} value={src}>{src}</option>
                ))}
              </select>
              <input
                type="search"
                className="wb-lit-search"
                aria-label="按关键词或年份筛选"
                data-lit-filter-query=""
                placeholder="关键词 / DOI / 年份…"
                value={queryText}
                onChange={event => setQueryText(event.target.value)}
              />
            </div>
          </div>

          <ul className="wb-lit-items" data-lit-items="">
            {filteredItems.length === 0 ? (
              <li className="wb-lit-empty">当前筛选条件下无匹配文献条目。</li>
            ) : filteredItems.map(item => {
              const checked = selectedSet.has(item.id)
                && (item.status !== 'retracted' || confirmedSet.has(item.id));
              const showRetractedConfirm = pendingRetractedId === item.id;
              return (
                <li
                  key={item.id}
                  className={`wb-lit-item ${STATUS_META[item.status].className}${checked ? ' is-selected' : ''}`}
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
                        <span className={`wb-lit-status-badge ${STATUS_META[item.status].className}`}>
                          {STATUS_META[item.status].label}
                        </span>
                        {item.status === 'abstract_only' ? (
                          <span className="wb-lit-tag-warn" title={ABSTRACT_ONLY_RISK_TAG}>[ABSTRACT_ONLY]</span>
                        ) : null}
                        {item.status === 'retracted' ? (
                          <span className="wb-lit-tag-danger" title={RETRACTED_RISK_TAG}>[RETRACTED]</span>
                        ) : null}
                        {item.status === 'unverified' ? (
                          <span className="wb-lit-tag-muted" title={UNVERIFIED_RISK_TAG}>[UNVERIFIED]</span>
                        ) : null}
                        <span className="wb-ac-meta-pill">{item.source}</span>
                      </div>
                      <strong className="wb-lit-item-title">{item.title}</strong>
                      <div className="wb-lit-item-meta">
                        <span>{formatAuthorsBrief(item.authors)}</span>
                        <span>· {item.year ?? '年份未知'}</span>
                        {item.venue ? <span>· {item.venue}</span> : null}
                      </div>
                      {item.doi ? <div className="wb-lit-item-code">DOI: {item.doi}</div> : null}
                      {item.local_pdf_path ? (
                        <div className="wb-lit-item-code">本地全文：@{item.local_pdf_path}</div>
                      ) : null}
                      {item.abstract_snippet ? (
                        <p className="wb-lit-item-abstract">{item.abstract_snippet}</p>
                      ) : null}
                      {item.retraction_note ? (
                        <div className="wb-lit-item-retraction" role="note">
                          撤稿说明：{item.retraction_note}
                        </div>
                      ) : null}
                      {item.status === 'unverified' ? (
                        <div className="wb-lit-unverified-notice" data-lit-unverified-notice={item.id}>
                          未核验条目仅可派生补核验分支，禁止直通 /paper-draft
                        </div>
                      ) : null}
                    </div>
                  </label>

                  {showRetractedConfirm ? (
                    <div
                      className="wb-lit-retracted-confirm"
                      data-retracted-confirm-panel={item.id}
                      role="alertdialog"
                      aria-label="撤稿文献二次确认"
                    >
                      <p className="wb-lit-retracted-confirm-text">
                        <strong>二次确认：</strong>该文献已标记为撤稿/重大勘误。继续勾选将强制注入硬标签{' '}
                        <code>{RETRACTED_RISK_TAG}</code>，仅限用于讨论撤稿或反面案例。
                      </p>
                      <div className="wb-lit-retracted-confirm-actions">
                        <button
                          type="button"
                          className="wb-toolbar-btn wb-toolbar-btn--danger"
                          data-retracted-confirm-btn={item.id}
                          onClick={() => handleConfirmRetracted(item.id)}
                        >
                          确认仅作撤稿案例勾选
                        </button>
                        <button
                          type="button"
                          className="wb-toolbar-btn"
                          data-retracted-cancel-btn={item.id}
                          onClick={() => setPendingRetractedId(null)}
                        >
                          取消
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
                已选条目包含未核验文献（<code>unverified</code>），禁止直通 <code>/paper-draft</code>；下游节点将自动路由至 <code>/lit-review</code> 补核验分支。
              </div>
            ) : null}
            <div className="wb-lit-action-controls">
              <label className="wb-lit-target-wrap">
                <span>下游目标</span>
                <select
                  className="wb-lit-select"
                  data-lit-target-skill=""
                  value={selectionCheck.blockedForDraft ? '/lit-review' : targetSkill}
                  disabled={readOnly || selectionCheck.blockedForDraft}
                  onChange={event => setTargetSkill(event.target.value)}
                >
                  <option value="">通用精读与综合</option>
                  <option value="/paper-draft" disabled={selectionCheck.blockedForDraft}>
                    /paper-draft（论文起草）
                  </option>
                  <option value="/lit-review">/lit-review（补核验分支）</option>
                </select>
              </label>
              <button
                type="button"
                className="wb-toolbar-btn wb-toolbar-btn--primary"
                data-lit-create-child-btn=""
                disabled={readOnly || acceptedCount === 0}
                onClick={handleCreateChildNode}
              >
                {selectionCheck.blockedForDraft
                  ? `带已选 ${acceptedCount} 篇向右建补核验节点`
                  : `带已选 ${acceptedCount} 篇向右建节点`}
              </button>
            </div>

            <ArtifactPathChips sourceNodeId={nodeId} artifacts={audit.artifacts} variant="drawer" readOnly={readOnly} />

            <div className="wb-lit-provenance-foot">
              <span>脚本：<code>{audit.provenance.script_ref}</code></span>
              <span>采集时间：{audit.provenance.fetched_at}</span>
            </div>
          </footer>
        </>
      )}
    </article>
  );
}
