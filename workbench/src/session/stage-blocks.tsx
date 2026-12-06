/**
 * Controlled, domain-neutral headless block renderers for `kpi_strip`,
 * `ranked_candidates`, and `variable_dictionary` (ADR-0020).
 *
 * Shared cleanly between Workspace Report Stage (`ReportStageCard.tsx`) and
 * Canvas Composed View Nodes (`CanvasComposedViewCard.tsx`).
 * Strictly fail-closed, light botanical palette (.stitch/DESIGN.md), zero brand leakage.
 */
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { FocusedEntityRef } from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { SafeMarkdownView } from '../canvas/materials/SafeMarkdownView.tsx';
import type { SelectedVariableRef, VariableDictionaryQueryOptions } from '../lib/session-stage-store.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import {
  filterVariableDictionaryEntries,
  parseKpiStripPayload,
  parseRankedCandidatesPayload,
  parseVariableDictionaryPayload,
  rankDeterministicCandidates,
  type NormalizedVariableEntry,
} from '../lib/stage-blocks-model.ts';
import type { VariableDictionarySlice } from '../lib/workspace-reports-client.ts';

export interface StageEntityCitePayload {
  reportId: string;
  title: string;
  badge?: string;
  filterSummary?: string;
  snapshotSummary?: string;
}

function sliderCssVars(value: number, min: number, max: number): CSSProperties {
  const denom = max - min || 1;
  const pct = Math.min(100, Math.max(0, ((value - min) / denom) * 100));
  return {
    '--control-value': String(value),
    '--attr-min': String(min),
    '--attr-max': String(max),
    '--slider-progress': `${pct.toFixed(2)}%`,
  } as CSSProperties;
}

function trendSymbol(trend?: string): string {
  if (trend === 'up') return '↑';
  if (trend === 'down') return '↓';
  if (trend === 'flat') return '→';
  return '';
}

export function StageKpiStripBlockView({
  payload,
  markdown,
  locale = 'zh',
  excludeSemanticMissing,
  focusedEntity,
  onFocusEntity,
  readOnly = false,
}: {
  payload?: unknown;
  markdown?: string;
  locale?: WorkbenchLocale;
  excludeSemanticMissing?: boolean;
  focusedEntity?: FocusedEntityRef | null;
  onFocusEntity?: (entity: FocusedEntityRef) => void;
  readOnly?: boolean;
}) {
  const isEn = locale === 'en';
  const parsed = useMemo(() => parseKpiStripPayload(payload), [payload]);

  if (!parsed.ok) {
    return (
      <div className="wb-report-block-fallback" data-report-block-fallback="kpi_strip" role="status">
        {markdown ? (
          <SafeMarkdownView text={markdown} />
        ) : (
          <p className="wb-report-empty-note">
            {isEn ? `KPI strip fell back safely: ${parsed.reason}` : `指标带已安全回退：${parsed.reason}`}
          </p>
        )}
      </div>
    );
  }

  const effectiveExclude = parsed.excludeSemanticMissing ?? excludeSemanticMissing;

  return (
    <div className="wb-report-kpi-strip" data-report-kpi-strip="">
      {effectiveExclude !== undefined || parsed.note ? (
        <div className="wb-report-kpi-meta-bar">
          {effectiveExclude !== undefined ? (
            <span
              className={`wb-report-missing-pill${effectiveExclude ? ' is-excluded' : ' is-included'}`}
              data-kpi-missing-mode={effectiveExclude ? 'excluded' : 'included'}
            >
              {effectiveExclude
                ? (isEn ? 'Semantic missing excluded' : '已排除语义缺失码')
                : (isEn ? 'Raw sentinel codes included' : '含原始语义缺失码')}
            </span>
          ) : null}
          {parsed.note ? <span className="wb-report-kpi-note">{parsed.note}</span> : null}
        </div>
      ) : null}

      <div className="wb-report-kpi-grid" data-report-kpi-grid="">
        {parsed.items.map((item) => {
          const isFocused = Boolean(
            focusedEntity
            && item.entityKey
            && item.entityValue
            && focusedEntity.key === item.entityKey
            && focusedEntity.value === item.entityValue,
          );
          const clickable = !readOnly && Boolean(onFocusEntity && item.entityKey && item.entityValue);
          const tileContent = (
            <>
              <div className="wb-report-kpi-tile-head">
                <span className="wb-report-kpi-label">{item.label}</span>
                {item.delta || item.trend ? (
                  <span className={`wb-report-kpi-badge is-${item.status}`}>
                    {trendSymbol(item.trend)}{item.delta ? ` ${item.delta}` : ''}
                  </span>
                ) : item.status !== 'neutral' ? (
                  <span className={`wb-report-kpi-dot is-${item.status}`} aria-hidden="true" />
                ) : null}
              </div>
              <div className="wb-report-kpi-value-row">
                <span className="wb-report-kpi-value">{item.valueText}</span>
                {item.unit ? <span className="wb-report-kpi-unit">{item.unit}</span> : null}
              </div>
              {item.note ? <div className="wb-report-kpi-tile-note">{item.note}</div> : null}
            </>
          );

          if (clickable) {
            return (
              <button
                key={item.id}
                type="button"
                className={`wb-report-kpi-tile is-clickable${isFocused ? ' is-focused' : ''}`}
                data-kpi-tile={item.id}
                data-kpi-status={item.status}
                aria-pressed={isFocused}
                onClick={() => onFocusEntity?.({
                  key: item.entityKey!,
                  value: item.entityValue!,
                  label: `${item.label}: ${item.valueText}${item.unit ? ` ${item.unit}` : ''}`,
                })}
              >
                {tileContent}
              </button>
            );
          }

          return (
            <div
              key={item.id}
              className="wb-report-kpi-tile"
              data-kpi-tile={item.id}
              data-kpi-status={item.status}
            >
              {tileContent}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function StageRankedCandidatesBlockView({
  cardId,
  payload,
  markdown,
  focused = false,
  locale = 'zh',
  focusedEntity,
  onFocusEntity,
  onCiteEntity,
  readOnly = false,
}: {
  cardId: string;
  payload?: unknown;
  markdown?: string;
  focused?: boolean;
  locale?: WorkbenchLocale;
  focusedEntity?: FocusedEntityRef | null;
  onFocusEntity?: (entity: FocusedEntityRef) => void;
  onCiteEntity?: (chip: StageEntityCitePayload) => void;
  readOnly?: boolean;
}) {
  const isEn = locale === 'en';
  const idPrefix = useId();
  const parsed = useMemo(() => parseRankedCandidatesPayload(payload), [payload]);

  const initialWeights = useMemo<Record<string, number>>(() => {
    if (!parsed.ok) return {};
    return Object.fromEntries(parsed.model.metrics.map((m) => [m.key, m.defaultWeight]));
  }, [parsed]);

  const [threshold, setThreshold] = useState<number | null>(null);
  const [weights, setWeights] = useState<Record<string, number> | null>(null);

  const activeThreshold = parsed.ok ? (threshold ?? parsed.model.defaultThreshold) : 0;
  const activeWeights = useMemo(
    () => ({ ...initialWeights, ...(weights ?? {}) }),
    [initialWeights, weights],
  );

  const computed = useMemo(() => {
    if (!parsed.ok) return null;
    return rankDeterministicCandidates(parsed.model, {
      threshold: activeThreshold,
      weights: activeWeights,
    });
  }, [parsed, activeThreshold, activeWeights]);

  if (!parsed.ok || !computed) {
    return (
      <div className="wb-report-block-fallback" data-report-block-fallback="ranked_candidates" role="status">
        {markdown ? (
          <SafeMarkdownView text={markdown} />
        ) : (
          <p className="wb-report-empty-note">
            {isEn
              ? `Ranked candidates fell back safely: ${parsed.ok ? 'invalid state' : parsed.reason}`
              : `候选排序区块已安全回退：${parsed.ok ? '状态异常' : parsed.reason}`}
          </p>
        )}
      </div>
    );
  }

  const model = parsed.model;
  const visibleLimit = focused ? Math.max(model.maxDisplay, 30) : Math.min(model.maxDisplay, 8);
  const visibleItems = computed.ranked.slice(0, visibleLimit);
  const isModified = threshold !== null || weights !== null;

  return (
    <div className="wb-report-ranked" data-report-ranked-candidates="">
      {!readOnly ? (
        <div className="wb-report-ranked-controls" data-ranked-controls="">
          <div className="wb-report-ranked-slider-row">
            <label htmlFor={`${idPrefix}-threshold`} className="wb-report-ranked-slider-label">
              <span>{model.thresholdLabel}</span>
              <span className="wb-report-ranked-slider-val" data-ranked-threshold-value="">
                {model.thresholdMetric && model.thresholdDirection === 'asc' ? '≤' : '≥'} {computed.appliedThreshold.toFixed(model.thresholdStep < 0.01 ? 3 : 2)}
              </span>
            </label>
            <input
              id={`${idPrefix}-threshold`}
              type="range"
              className="wb-report-range-slider"
              data-ranked-threshold-slider=""
              min={model.thresholdMin}
              max={model.thresholdMax}
              step={model.thresholdStep}
              value={computed.appliedThreshold}
              aria-valuetext={`${model.thresholdLabel} ${computed.appliedThreshold.toFixed(2)}`}
              style={sliderCssVars(computed.appliedThreshold, model.thresholdMin, model.thresholdMax)}
              onChange={(event) => {
                const next = Number(event.currentTarget.value);
                if (Number.isFinite(next)) setThreshold(next);
              }}
            />
          </div>

          {model.metrics.length > 0 ? (
            <div className="wb-report-ranked-weights">
              {model.metrics.slice(0, focused ? 6 : 3).map((criterion) => {
                const w = computed.appliedWeights[criterion.key] ?? criterion.defaultWeight;
                const sliderId = `${idPrefix}-w-${criterion.key}`;
                return (
                  <div key={criterion.key} className="wb-report-ranked-slider-row">
                    <label htmlFor={sliderId} className="wb-report-ranked-slider-label">
                      <span>{criterion.label}</span>
                      <span className="wb-report-ranked-slider-val">{Math.round(w * 100)}%</span>
                    </label>
                    <input
                      id={sliderId}
                      type="range"
                      className="wb-report-range-slider"
                      data-ranked-weight-slider={criterion.key}
                      min={0}
                      max={1}
                      step={0.05}
                      value={w}
                      aria-valuetext={`${criterion.label} ${Math.round(w * 100)}%`}
                      style={sliderCssVars(w, 0, 1)}
                      onChange={(event) => {
                        const next = Number(event.currentTarget.value);
                        if (Number.isFinite(next)) {
                          setWeights((prev) => ({ ...(prev ?? initialWeights), [criterion.key]: next }));
                        }
                      }}
                    />
                  </div>
                );
              })}
            </div>
          ) : null}

          <div className="wb-report-ranked-meta-row">
            <span className="wb-report-ranked-summary" data-ranked-count-summary="">
              {isEn
                ? `${computed.ranked.length} / ${computed.totalItems} shown · Deterministic client ranking`
                : `保留 ${computed.ranked.length} / ${computed.totalItems} 项 · 前端确定性排序`}
            </span>
            {isModified ? (
              <button
                type="button"
                className="wb-report-mini-btn"
                data-ranked-reset=""
                onClick={() => {
                  setThreshold(null);
                  setWeights(null);
                }}
              >
                {isEn ? 'Reset weights' : '重置权重'}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {visibleItems.length === 0 ? (
        <p className="wb-report-empty-note" role="status">
          {isEn ? 'No candidates meet the current threshold.' : '当前阈值下暂无符合条件的候选项。'}
        </p>
      ) : (
        <ol className="wb-report-ranked-list" data-ranked-list="">
          {visibleItems.map((item) => {
            const entityKey = item.entityKey ?? model.entityKey;
            const isFocused = Boolean(
              focusedEntity
              && focusedEntity.key === entityKey
              && focusedEntity.value === item.entityValue,
            );
            const pct = item.computedScore !== null ? Math.max(4, Math.round(item.normalizedRatio * 100)) : 0;
            const scoreLabel = item.computedScore !== null
              ? item.computedScore.toFixed(3)
              : (isEn ? 'Missing' : '缺失');
            return (
              <li
                key={item.id}
                className={`wb-report-ranked-row${isFocused ? ' is-focused' : ''}`}
                data-ranked-item={item.id}
                data-ranked-focused={isFocused ? 'true' : 'false'}
              >
                <div className="wb-report-ranked-row-main">
                  <span className="wb-report-ranked-rank">#{item.rank}</span>
                  <div className="wb-report-ranked-identity">
                    <span className="wb-report-ranked-label">{item.label}</span>
                    {item.subtitle ? <span className="wb-report-ranked-sub">{item.subtitle}</span> : null}
                  </div>
                  <span className="wb-report-ranked-score">{scoreLabel}</span>
                </div>
                <div className="wb-report-ranked-bar-track" aria-hidden="true">
                  <div className="wb-report-ranked-bar-fill" style={{ width: `${pct}%` }} />
                </div>
                <div className="wb-report-ranked-row-foot">
                  <div className="wb-report-ranked-tags">
                    {item.tags.map((tag) => (
                      <span key={tag} className="wb-report-micro-tag">{tag}</span>
                    ))}
                    {item.note ? <span className="wb-report-ranked-note">{item.note}</span> : null}
                  </div>
                  {!readOnly ? (
                    <div className="wb-report-ranked-row-actions">
                      {onFocusEntity ? (
                        <button
                          type="button"
                          className={`wb-report-mini-btn${isFocused ? ' is-active' : ''}`}
                          data-ranked-focus-btn={item.id}
                          onClick={() => onFocusEntity({
                            key: entityKey,
                            value: item.entityValue,
                            label: item.label,
                          })}
                        >
                          {isFocused ? (isEn ? 'Focused' : '已聚焦') : (isEn ? 'Focus' : '聚焦')}
                        </button>
                      ) : null}
                      {onCiteEntity ? (
                        <button
                          type="button"
                          className="wb-report-mini-btn"
                          data-ranked-cite-btn={item.id}
                          onClick={() => onCiteEntity({
                            reportId: `${cardId}:candidate:${item.id}`,
                            title: item.label,
                            badge: isEn ? 'Candidate' : '候选项',
                            filterSummary: `${entityKey}=${item.entityValue} · score=${item.computedScore !== null ? item.computedScore.toFixed(3) : 'missing'}`,
                            snapshotSummary: item.subtitle || item.note || `排名 #${item.rank}，综合分 ${item.computedScore !== null ? item.computedScore.toFixed(3) : '缺失'}`,
                          })}
                        >
                          {isEn ? 'Cite' : '引用'}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

export function StageVariableDictionaryBlockView({
  cardId,
  payload,
  markdown,
  workspaceDictionary,
  dictionaryLoading = false,
  onQueryVariableDictionary,
  focused = false,
  locale = 'zh',
  selectedVariable,
  focusedEntity,
  onSelectVariable,
  onFocusEntity,
  onCiteEntity,
  readOnly = false,
}: {
  cardId: string;
  payload?: unknown;
  markdown?: string;
  workspaceDictionary?: VariableDictionarySlice | null;
  dictionaryLoading?: boolean;
  onQueryVariableDictionary?: (options: Omit<VariableDictionaryQueryOptions, 'client'>) => void;
  focused?: boolean;
  locale?: WorkbenchLocale;
  selectedVariable?: SelectedVariableRef | null;
  focusedEntity?: FocusedEntityRef | null;
  onSelectVariable?: (variable: SelectedVariableRef) => void;
  onFocusEntity?: (entity: FocusedEntityRef) => void;
  onCiteEntity?: (chip: StageEntityCitePayload) => void;
  readOnly?: boolean;
}) {
  const isEn = locale === 'en';
  const searchInputId = useId();
  const parsed = useMemo(
    () => parseVariableDictionaryPayload(payload, workspaceDictionary),
    [payload, workspaceDictionary],
  );
  const [query, setQuery] = useState('');
  const [activeGroup, setActiveGroup] = useState('');
  const hasInteractedRef = useRef(false);
  const lastDispatchedQueryRef = useRef('');

  const isWorkspaceBacked = Boolean(
    onQueryVariableDictionary
    && workspaceDictionary
    && (
      payload === workspaceDictionary
      || (payload !== null && typeof payload === 'object' && (payload as Record<string, unknown>).useWorkspaceDictionary === true)
      || (parsed.ok && workspaceDictionary.id === parsed.model.id)
    ),
  );
  const needsServerSearch = Boolean(
    isWorkspaceBacked
    && workspaceDictionary
    && (
      workspaceDictionary.totalVariables > workspaceDictionary.variables.length
      || workspaceDictionary.hasMore
      || workspaceDictionary.matchedVariables !== workspaceDictionary.totalVariables
    ),
  );
  const serverPageLimit = workspaceDictionary?.limit && workspaceDictionary.limit > 0
    ? workspaceDictionary.limit
    : 200;

  useEffect(() => {
    if (!hasInteractedRef.current || !needsServerSearch || !onQueryVariableDictionary) return undefined;
    const trimmedQuery = query.trim();
    const queryChanged = trimmedQuery !== lastDispatchedQueryRef.current;
    const delayMs = queryChanged ? 200 : 0;
    const timer = setTimeout(() => {
      lastDispatchedQueryRef.current = trimmedQuery;
      onQueryVariableDictionary({
        dictQuery: trimmedQuery,
        dictGroup: activeGroup,
        dictOffset: 0,
        dictLimit: serverPageLimit,
        append: false,
      });
    }, delayMs);
    return () => clearTimeout(timer);
  }, [query, activeGroup, needsServerSearch, onQueryVariableDictionary, serverPageLimit]);

  const filteredEntries = useMemo(() => {
    if (!parsed.ok) return [];
    return filterVariableDictionaryEntries(parsed.model.entries, { query, group: activeGroup });
  }, [parsed, query, activeGroup]);

  if (!parsed.ok) {
    return (
      <div className="wb-report-block-fallback" data-report-block-fallback="variable_dictionary" role="status">
        {markdown ? (
          <SafeMarkdownView text={markdown} />
        ) : (
          <p className="wb-report-empty-note">
            {isEn ? `Variable dictionary fell back safely: ${parsed.reason}` : `变量字典区块已安全回退：${parsed.reason}`}
          </p>
        )}
      </div>
    );
  }

  const model = parsed.model;
  const visibleLimit = focused
    ? (isWorkspaceBacked ? Math.max(40, filteredEntries.length) : 40)
    : 8;
  const visibleEntries = filteredEntries.slice(0, visibleLimit);
  const canLoadMore = Boolean(
    !readOnly
    && isWorkspaceBacked
    && workspaceDictionary
    && workspaceDictionary.hasMore
    && onQueryVariableDictionary,
  );
  const displayedMatchCount = needsServerSearch && workspaceDictionary
    ? workspaceDictionary.matchedVariables
    : filteredEntries.length;

  const handlePickVariable = (entry: NormalizedVariableEntry) => {
    const ref: SelectedVariableRef = {
      name: entry.name,
      label: entry.label,
      ...(entry.group ? { group: entry.group } : {}),
      ...(entry.resolvedMissingCodes.length > 0
        ? { missingCodes: entry.resolvedMissingCodes.map((c) => c.code) }
        : {}),
    };
    if (onSelectVariable) {
      onSelectVariable(ref);
    } else if (onFocusEntity) {
      onFocusEntity({ key: 'variable', value: entry.name, label: `${entry.name} · ${entry.label}` });
    }
  };

  return (
    <div className="wb-report-dict" data-report-variable-dictionary={model.id}>
      <div className="wb-report-dict-toolbar">
        <label htmlFor={searchInputId} className="wb-sr-only">
          {isEn ? 'Search variable dictionary' : '检索变量名、中英文标签或编码含义'}
        </label>
        <input
          id={searchInputId}
          type="search"
          className="wb-report-dict-search"
          data-dict-search-input=""
          placeholder={isEn ? 'Search name, label, group, or code meaning…' : '检索字段名、中英文标签、分组或编码含义…'}
          value={query}
          onChange={(event) => {
            hasInteractedRef.current = true;
            setQuery(event.currentTarget.value);
          }}
        />
        <span className="wb-report-dict-count" data-dict-match-count={displayedMatchCount}>
          {isEn
            ? `${displayedMatchCount} / ${model.totalVariables} vars`
            : `${displayedMatchCount} / ${model.totalVariables} 变量`}
        </span>
      </div>

      {model.groups.length > 0 ? (
        <div className="wb-report-dict-groups" role="group" aria-label={isEn ? 'Variable groups' : '变量分组'}>
          <button
            type="button"
            className={`wb-report-mini-btn${activeGroup === '' ? ' is-active' : ''}`}
            data-dict-group=""
            onClick={() => {
              hasInteractedRef.current = true;
              setActiveGroup('');
            }}
          >
            {isEn ? 'All' : '全部'}
          </button>
          {model.groups.slice(0, focused ? 16 : 6).map((group) => (
            <button
              key={group}
              type="button"
              className={`wb-report-mini-btn${activeGroup === group ? ' is-active' : ''}`}
              data-dict-group={group}
              onClick={() => {
                hasInteractedRef.current = true;
                setActiveGroup(activeGroup === group ? '' : group);
              }}
            >
              {group}
            </button>
          ))}
        </div>
      ) : null}

      {visibleEntries.length === 0 ? (
        <p className="wb-report-empty-note" role="status">
          {isEn ? 'No matching variables found.' : '未检索到匹配的变量定义。'}
        </p>
      ) : (
        <ul className="wb-report-dict-list" data-dict-list="">
          {visibleEntries.map((entry) => {
            const isSelected = selectedVariable?.name === entry.name
              || (focusedEntity?.key === 'variable' && focusedEntity.value === entry.name);
            const valueLabelEntries = entry.valueLabels ? Object.entries(entry.valueLabels) : [];
            const completenessPct = entry.completeness !== undefined
              ? Math.round(entry.completeness * 100)
              : null;

            return (
              <li
                key={entry.name}
                className={`wb-report-dict-item${isSelected ? ' is-selected' : ''}`}
                data-dict-entry={entry.name}
                data-dict-selected={isSelected ? 'true' : 'false'}
              >
                <div className="wb-report-dict-item-head">
                  <div className="wb-report-dict-item-id">
                    <code className="wb-report-dict-code">{entry.name}</code>
                    <span className="wb-report-dict-label">{entry.label}</span>
                    {entry.labelEn ? (
                      <span className="wb-report-dict-label-en">{entry.labelEn}</span>
                    ) : null}
                  </div>
                  <div className="wb-report-dict-item-meta">
                    {entry.group || entry.form ? (
                      <span className="wb-report-micro-tag">{entry.group || entry.form}</span>
                    ) : null}
                    {entry.dataType ? (
                      <span className="wb-report-micro-tag is-mono">{entry.dataType}</span>
                    ) : null}
                    {completenessPct !== null ? (
                      <span
                        className="wb-report-dict-completeness"
                        title={isEn ? `Completeness ${completenessPct}%` : `有效完整率 ${completenessPct}%`}
                      >
                        <span className="wb-report-dict-completeness-bar" aria-hidden="true">
                          <span style={{ width: `${completenessPct}%` }} />
                        </span>
                        <span>{completenessPct}%</span>
                      </span>
                    ) : null}
                  </div>
                </div>

                {entry.description ? (
                  <p className="wb-report-dict-desc">{entry.description}</p>
                ) : null}

                {valueLabelEntries.length > 0 ? (
                  <div className="wb-report-dict-codes" data-dict-value-labels={entry.name}>
                    <span className="wb-report-dict-sublabel">{isEn ? 'Codes:' : '编码取值：'}</span>
                    {valueLabelEntries.slice(0, focused ? 12 : 4).map(([code, meaning]) => (
                      <span key={code} className="wb-report-code-pill">
                        <code>{code}</code> {meaning}
                      </span>
                    ))}
                    {valueLabelEntries.length > (focused ? 12 : 4) ? (
                      <span className="wb-report-dict-more">
                        +{valueLabelEntries.length - (focused ? 12 : 4)}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {entry.resolvedMissingCodes.length > 0 ? (
                  <div className="wb-report-dict-missing" data-dict-missing-codes={entry.name}>
                    <span className="wb-report-dict-sublabel">{isEn ? 'Missing:' : '语义缺失码：'}</span>
                    {entry.resolvedMissingCodes.slice(0, 6).map((mc) => (
                      <span key={`${typeof mc.code}:${String(mc.code)}`} className="wb-report-missing-code-badge">
                        <code>{String(mc.code)}</code>
                        {mc.label ? ` ${mc.label}` : ''}
                      </span>
                    ))}
                  </div>
                ) : null}

                {!readOnly ? (
                  <div className="wb-report-dict-actions">
                    <button
                      type="button"
                      className={`wb-report-mini-btn${isSelected ? ' is-active' : ''}`}
                      data-dict-focus-btn={entry.name}
                      onClick={() => handlePickVariable(entry)}
                    >
                      {isSelected ? (isEn ? 'Selected' : '已聚焦变量') : (isEn ? 'Focus variable' : '聚焦变量')}
                    </button>
                    {onCiteEntity ? (
                      <button
                        type="button"
                        className="wb-report-mini-btn"
                        data-dict-cite-btn={entry.name}
                        onClick={() => {
                          const missingText = entry.resolvedMissingCodes.length > 0
                            ? `缺失码：${entry.resolvedMissingCodes.map((c) => `${c.code}${c.label ? `(${c.label})` : ''}`).join('、')}`
                            : '';
                          const codesText = valueLabelEntries.length > 0
                            ? `编码：${valueLabelEntries.slice(0, 5).map(([k, v]) => `${k}=${v}`).join('，')}`
                            : '';
                          onCiteEntity({
                            reportId: `${cardId}:var:${entry.name}`,
                            title: `变量 ${entry.name}（${entry.label}）`,
                            badge: isEn ? 'Variable' : '变量字典',
                            filterSummary: [entry.group || entry.form, entry.dataType].filter(Boolean).join(' · ') || undefined,
                            snapshotSummary: [entry.description, codesText, missingText].filter(Boolean).join('；') || entry.label,
                          });
                        }}
                      >
                        {isEn ? 'Cite' : '引用追问'}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {canLoadMore && workspaceDictionary ? (
        <div className="wb-report-table-meta">
          <button
            type="button"
            className="wb-report-mini-btn"
            data-dict-load-more=""
            disabled={dictionaryLoading}
            onClick={() => {
              onQueryVariableDictionary?.({
                dictQuery: query.trim(),
                dictGroup: activeGroup,
                dictOffset: workspaceDictionary.variables.length,
                dictLimit: serverPageLimit,
                append: true,
              });
            }}
          >
            {dictionaryLoading
              ? (isEn ? 'Loading…' : '加载中…')
              : (isEn
                  ? `Load more (${workspaceDictionary.variables.length} / ${workspaceDictionary.matchedVariables})`
                  : `加载更多（已载入 ${workspaceDictionary.variables.length} / ${workspaceDictionary.matchedVariables}）`)}
          </button>
        </div>
      ) : filteredEntries.length > visibleEntries.length ? (
        <div className="wb-report-table-meta">
          {isEn
            ? `Showing ${visibleEntries.length} of ${filteredEntries.length} matching variables`
            : `已显示 ${visibleEntries.length} / ${filteredEntries.length} 条匹配变量，聚焦卡片或输入关键词查看更多`}
        </div>
      ) : null}
    </div>
  );
}
