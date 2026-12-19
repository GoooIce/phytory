import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  parsePhytoryUi,
  type PhytoryUiParsedNode,
} from '../../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import type {
  FocusedEntityRef,
  ReportCardSpan,
  ReportFilterValue,
  ReportStageBlock,
  ReportStageCard,
  ReportStageTable,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { Icon } from '../canvas/icons.tsx';
import { SafeMarkdownView } from '../canvas/materials/SafeMarkdownView.tsx';
import {
  StageActionOverflowMenu,
  getStageActionLabels,
  getStageOverflowItemRole,
} from '../components/StageActionOverflowMenu.tsx';
import { GenerativeArtifactSurface } from '../components/generative/GenerativeArtifactSurface.tsx';
import { extractGenerativeArtifactRefFromCard } from '../lib/generative-artifacts-client.ts';
import {
  buildIsolatedPanelInitPayload,
  workbenchPanelCoordinator,
  type IsolatedPanelReturnRejectedInfo,
  type IsolatedPanelReturnResult,
  type IsolatedPanelStageReturnHandler,
} from '../lib/isolated-panel-coordinator.ts';
import { AnalysisChartList } from '../figures/AnalysisChartSurface.tsx';
import {
  GenerativeSurface,
  type SurfaceIntent,
} from '../lib/generative-surface/index.ts';
import {
  isIsolatedPanelCard,
  type SelectedVariableRef,
  type StageViewVersionMeta,
  type VariableDictionaryQueryOptions,
} from '../lib/session-stage-store.ts';
import {
  hasGenerativeLayoutBlock,
  isDefaultGenerativeExplorationBadge,
  resolveDefaultGenerativeExplorationBadge,
} from '../lib/session-stage/stage-badges.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import type { VariableDictionarySlice } from '../lib/workspace-reports-client.ts';
import { useWorkbench } from '../store.ts';
import {
  dispatchGenerativeSurfaceIntent,
  resolveGenerativeSurfaceHostBinding,
} from '../lib/generative-surface-host.ts';
import {
  StageKpiStripBlockView,
  StageRankedCandidatesBlockView,
  StageVariableDictionaryBlockView,
  type StageEntityCitePayload,
} from './stage-blocks.tsx';

interface StageSurfaceRenderContext {
  cardId: string;
  cardTitle?: string | null;
  focused: boolean;
  fullscreenMode?: boolean;
  locale: WorkbenchLocale;
  readOnly: boolean;
  isStreaming?: boolean;
  workspaceId: string | null;
  canDispatchIntent?: (intent: Exclude<SurfaceIntent, { type: 'local_state' }>) => boolean;
  selectedRows: readonly number[];
  onToggleRow?: (rowIndex: number) => void;
  focusedEntity?: FocusedEntityRef | null;
  onFocusEntity?: (entity: FocusedEntityRef) => void;
  selectedVariable?: SelectedVariableRef | null;
  onSelectVariable?: (variable: SelectedVariableRef) => void;
  onCiteEntity?: (chip: StageEntityCitePayload) => void;
  excludeSemanticMissing?: boolean;
  workspaceDictionary?: VariableDictionarySlice | null;
  dictionaryLoading?: boolean;
  onQueryVariableDictionary?: (options: VariableDictionaryQueryOptions) => void;
  entityKeyHint?: string | null;
  onSurfaceIntent?: (intent: Exclude<SurfaceIntent, { type: 'local_state' }>) => void;
}

export interface ResolveCardSpanOptions {
  /** Number of visible cards rendered in the Exploration Stage overview grid. */
  visibleCardCount?: number;
}

export type ResolveCardSpanInput = Pick<ReportStageCard, 'span'>
  & Partial<Pick<ReportStageCard, 'blocks' | 'table' | 'filters'>>;

function collectReachablePhytoryUiNodes(code: string): PhytoryUiParsedNode[] {
  if (!code.trim()) return [];
  const parsed = parsePhytoryUi(code, { isStreaming: true });
  if (!parsed.ok || parsed.securityRejected || parsed.nodes.size === 0) {
    return [];
  }
  if (!parsed.nodes.has('root')) {
    return Array.from(parsed.nodes.values());
  }
  const visited = new Set<string>();
  const out: PhytoryUiParsedNode[] = [];
  const visit = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = parsed.nodes.get(id);
    if (!node) return;
    out.push(node);
    for (const childId of node.childRefs) {
      visit(childId);
    }
  };
  visit('root');
  return out;
}

const AUTO_WIDE_INTERACTIVE_CONTROL_BLOCKS = new Set([
  'Slider',
  'SearchInput',
  'Switch',
  'FilterSelect',
  'Select',
  'ToggleGroup',
]);

const AUTO_WIDE_MIN_INTERACTIVE_CONTROLS = 2;

function shouldAutoWidenStageCard(card: ResolveCardSpanInput): boolean {
  if (card.table && Array.isArray(card.table.columns) && card.table.columns.length > 0) {
    return true;
  }
  let interactiveControlCount = Array.isArray(card.filters) ? card.filters.length : 0;
  if (interactiveControlCount >= AUTO_WIDE_MIN_INTERACTIVE_CONTROLS) {
    return true;
  }
  const blocks = Array.isArray(card.blocks) ? card.blocks : [];
  for (const block of blocks) {
    if (!block) continue;
    if (block.kind === 'table') {
      return true;
    }
    if (block.kind === 'generative_layout') {
      const payloadRec = asRecord(block.payload);
      const code = typeof payloadRec?.code === 'string' ? payloadRec.code : '';
      if (!code) continue;
      const nodes = collectReachablePhytoryUiNodes(code);
      for (const node of nodes) {
        if (node.kind !== 'block') continue;
        if (node.blockName === 'DataTable') {
          return true;
        }
        if (AUTO_WIDE_INTERACTIVE_CONTROL_BLOCKS.has(node.blockName)) {
          interactiveControlCount += 1;
          if (interactiveControlCount >= AUTO_WIDE_MIN_INTERACTIVE_CONTROLS) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

export function resolveCardSpan(
  card: ResolveCardSpanInput,
  options?: ResolveCardSpanOptions,
): ReportCardSpan {
  if (options?.visibleCardCount === 1) {
    return 'full';
  }
  if (card.span === 'full' || card.span === 'wide' || card.span === 'half' || card.span === 'compact') {
    return card.span;
  }
  return shouldAutoWidenStageCard(card) ? 'wide' : 'half';
}

function resolveEntityFromDatum(
  datum: Record<string, unknown>,
  entityKeyHint?: string | null,
): FocusedEntityRef | null {
  const keys = Object.keys(datum);
  if (keys.length === 0) return null;
  const preferred = entityKeyHint
    ? keys.find((k) => k === entityKeyHint || k.toLowerCase() === entityKeyHint.toLowerCase())
    : undefined;
  const targetKey = preferred
    ?? keys.find((k) => {
      const val = datum[k];
      return typeof val === 'string' && val.trim().length > 0 && val.trim().length <= 128;
    })
    ?? keys[0];
  if (!targetKey) return null;
  const rawVal = datum[targetKey];
  if (rawVal === null || rawVal === undefined) return null;
  const strVal = typeof rawVal === 'string'
    ? rawVal.trim()
    : typeof rawVal === 'number' && Number.isFinite(rawVal)
      ? String(rawVal)
      : '';
  if (!strVal || strVal.length > 128) return null;
  const keyClean = preferred ? (entityKeyHint ?? targetKey) : targetKey;
  return {
    key: keyClean,
    value: strVal,
    label: `${targetKey}: ${strVal}`,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '—';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Tabular monospace read-only data table with optional row selection for right-pane citation. */
export function ReportStageDataTable({
  table,
  maxPreviewRows,
  selectable = false,
  selectedRows = [],
  onToggleRow,
  entityKeyHint,
  focusedEntity,
  onFocusEntity,
  locale = 'zh',
}: {
  table: ReportStageTable;
  maxPreviewRows?: number;
  selectable?: boolean;
  selectedRows?: readonly number[];
  onToggleRow?: (rowIndex: number) => void;
  entityKeyHint?: string | null;
  focusedEntity?: FocusedEntityRef | null;
  onFocusEntity?: (entity: FocusedEntityRef) => void;
  locale?: WorkbenchLocale;
}) {
  const isEn = locale === 'en';
  const columns = table.columns;
  const visibleRows = typeof maxPreviewRows === 'number' && maxPreviewRows > 0
    ? table.rows.slice(0, maxPreviewRows)
    : table.rows;
  const hiddenCount = Math.max(0, table.totalRows - visibleRows.length);
  const selectedSet = useMemo(() => new Set(selectedRows), [selectedRows]);

  const entityColIdx = useMemo(() => {
    if (!onFocusEntity || columns.length === 0) return -1;
    if (entityKeyHint) {
      const exact = columns.findIndex((c) => c === entityKeyHint || c.toLowerCase() === entityKeyHint.toLowerCase());
      if (exact >= 0) return exact;
    }
    return 0;
  }, [columns, entityKeyHint, onFocusEntity]);

  const resolvedEntityKey = entityColIdx >= 0
    ? (entityKeyHint && columns[entityColIdx]?.toLowerCase() === entityKeyHint.toLowerCase()
      ? entityKeyHint
      : columns[entityColIdx])
    : null;

  if (columns.length === 0) {
    return (
      <p className="wb-report-empty-note" role="status">
        {isEn ? 'No tabular columns available.' : '暂无可展示的数据列。'}
      </p>
    );
  }

  return (
    <div className="wb-report-table-wrap" data-report-data-table="">
      <table className="wb-report-table">
        <thead>
          <tr>
            {selectable ? (
              <th className="wb-report-table-select-col" aria-label={isEn ? 'Select row' : '选择行'}>
                #
              </th>
            ) : null}
            {columns.map((col) => (
              <th key={col}>{col}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visibleRows.length === 0 ? (
            <tr>
              <td colSpan={columns.length + (selectable ? 1 : 0)} className="wb-report-table-empty">
                {isEn ? 'No matching rows.' : '暂无匹配数据行。'}
              </td>
            </tr>
          ) : (
            visibleRows.map((row, rIdx) => {
              const isSelected = selectable && selectedSet.has(rIdx);
              const entityRaw = entityColIdx >= 0
                ? (Array.isArray(row) ? row[entityColIdx] : (row as Record<string, unknown>)[columns[entityColIdx]!])
                : undefined;
              const entityStr = typeof entityRaw === 'string'
                ? entityRaw.trim()
                : typeof entityRaw === 'number' && Number.isFinite(entityRaw)
                  ? String(entityRaw)
                  : '';
              const canFocusRow = Boolean(onFocusEntity && resolvedEntityKey && entityStr && entityStr.length <= 128);
              const isRowFocused = Boolean(
                canFocusRow
                && focusedEntity
                && focusedEntity.key === resolvedEntityKey
                && focusedEntity.value === entityStr,
              );
              const handleRowFocus = () => {
                if (!canFocusRow || !resolvedEntityKey) return;
                onFocusEntity?.({
                  key: resolvedEntityKey,
                  value: entityStr,
                  label: `${resolvedEntityKey}: ${entityStr}`,
                });
              };

              return (
                <tr
                  key={rIdx}
                  className={[
                    isSelected ? 'is-selected' : '',
                    isRowFocused ? 'is-entity-focused' : '',
                    !selectable && canFocusRow ? 'is-focusable' : '',
                  ].filter(Boolean).join(' ') || undefined}
                  data-report-table-row={rIdx}
                  data-report-row-selected={isSelected ? 'true' : 'false'}
                  data-report-row-entity={canFocusRow ? entityStr : undefined}
                  onClick={selectable && onToggleRow
                    ? () => onToggleRow(rIdx)
                    : (!selectable && canFocusRow ? handleRowFocus : undefined)}
                >
                  {selectable ? (
                    <td className="wb-report-table-select-col">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        aria-label={isEn ? `Select row ${rIdx + 1}` : `选择第 ${rIdx + 1} 行`}
                        onChange={() => onToggleRow?.(rIdx)}
                        onClick={(event) => event.stopPropagation()}
                      />
                    </td>
                  ) : null}
                  {columns.map((col, cIdx) => {
                    const rawVal = Array.isArray(row)
                      ? row[cIdx]
                      : (row as Record<string, unknown>)[col];
                    return (
                      <td key={col}>
                        <span>{formatCellValue(rawVal)}</span>
                        {selectable && canFocusRow && cIdx === entityColIdx ? (
                          <button
                            type="button"
                            className={`wb-report-table-focus-pill${isRowFocused ? ' is-active' : ''}`}
                            data-report-row-focus-btn={entityStr}
                            onClick={(event) => {
                              event.stopPropagation();
                              handleRowFocus();
                            }}
                          >
                            {isRowFocused ? (isEn ? 'Focused' : '已聚焦') : (isEn ? 'Focus' : '聚焦')}
                          </button>
                        ) : null}
                      </td>
                    );
                  })}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
      {hiddenCount > 0 || table.truncated ? (
        <div className="wb-report-table-meta">
          {isEn
            ? `Showing ${visibleRows.length} of ${table.totalRows} rows${table.truncated ? ' (capped)' : ''}`
            : `已显示 ${visibleRows.length} / ${table.totalRows} 行${table.truncated ? '（已按只读上限截断）' : ''}`}
        </div>
      ) : null}
    </div>
  );
}

function StageChartRenderer({
  block,
  cardId,
  focused,
  locale,
  entityKeyHint,
  onFocusEntity,
}: {
  block: ReportStageBlock;
  cardId: string;
  focused: boolean;
  locale: WorkbenchLocale;
  entityKeyHint?: string | null;
  onFocusEntity?: (entity: FocusedEntityRef) => void;
}) {
  const [clientMounted, setClientMounted] = useState(false);
  useEffect(() => {
    setClientMounted(true);
  }, []);

  const payloadRec = asRecord(block.payload);
  const isAnalysisChart = payloadRec?.schema_version === 'analysis-chart/1';

  if (isAnalysisChart) {
    const flintSpec = asRecord(payloadRec.flint_spec);
    const chartSpec = asRecord(flintSpec?.chart_spec);
    const dataObj = asRecord(flintSpec?.data);
    const chartType = typeof chartSpec?.chartType === 'string' ? chartSpec.chartType : 'chart';
    const pointCount = Array.isArray(dataObj?.values) ? dataObj.values.length : 0;
    const chartTitle = typeof payloadRec.title === 'string' && payloadRec.title.trim()
      ? payloadRec.title.trim()
      : (block.title || (locale === 'en' ? 'Analysis chart' : '分析图表'));

    return (
      <div
        className={`wb-report-chart-block${focused ? ' is-focused' : ''}`}
        data-report-chart-block={block.id}
        data-report-chart-type={chartType}
      >
        {clientMounted ? (
          <AnalysisChartList
            ownerId={`stage:${cardId}:${block.id}`}
            charts={[payloadRec]}
            variant={focused ? 'drawer' : 'compact'}
            onSelectDatum={onFocusEntity
              ? (datum) => {
                  const entity = resolveEntityFromDatum(datum, entityKeyHint);
                  if (entity) onFocusEntity(entity);
                }
              : undefined}
          />
        ) : (
          <div className="wb-report-chart-preview" data-report-chart-preview="">
            <div className="wb-report-chart-preview-head">
              <span className="wb-report-chart-preview-kind">{chartType}</span>
              <span className="wb-report-chart-preview-title">{chartTitle}</span>
            </div>
            <div className="wb-report-chart-preview-meta">
              {locale === 'en' ? `${pointCount} data points · read-only` : `${pointCount} 条数据点 · 只读渲染`}
            </div>
          </div>
        )}
      </div>
    );
  }

  if (block.markdown) {
    return <SafeMarkdownView text={block.markdown} />;
  }

  return (
    <p className="wb-report-empty-note" role="status">
      {locale === 'en' ? 'Chart payload ready.' : '图表数据已就绪。'}
    </p>
  );
}

function StageTableBlockRenderer({
  block,
  ctx,
}: {
  block: ReportStageBlock;
  ctx: StageSurfaceRenderContext;
}) {
  const payloadRec = asRecord(block.payload);
  if (payloadRec && Array.isArray(payloadRec.columns) && Array.isArray(payloadRec.rows)) {
    const table: ReportStageTable = {
      columns: payloadRec.columns.map(String),
      rows: payloadRec.rows as ReportStageTable['rows'],
      totalRows: typeof payloadRec.totalRows === 'number' ? payloadRec.totalRows : payloadRec.rows.length,
      truncated: payloadRec.truncated === true,
    };
    return (
      <ReportStageDataTable
        table={table}
        maxPreviewRows={ctx.focused ? undefined : 6}
        selectable={ctx.focused && !ctx.fullscreenMode && Boolean(ctx.onToggleRow)}
        selectedRows={ctx.fullscreenMode ? [] : ctx.selectedRows}
        onToggleRow={ctx.fullscreenMode ? undefined : ctx.onToggleRow}
        entityKeyHint={ctx.entityKeyHint}
        focusedEntity={ctx.focusedEntity}
        onFocusEntity={ctx.onFocusEntity}
        locale={ctx.locale}
      />
    );
  }
  if (block.markdown) return <SafeMarkdownView text={block.markdown} />;
  return (
    <p className="wb-report-empty-note" role="status">
      {ctx.locale === 'en' ? 'No table rows available.' : '暂无可展示的表格数据。'}
    </p>
  );
}

function StageChecklistBlockRenderer({
  block,
  ctx,
}: {
  block: ReportStageBlock;
  ctx: StageSurfaceRenderContext;
}) {
  const payloadRec = asRecord(block.payload);
  const rawItems = Array.isArray(payloadRec?.items) ? payloadRec.items : [];
  const items = rawItems.filter((item): item is { id?: string; label: string; checked?: boolean } => (
    Boolean(item && typeof item === 'object' && typeof (item as { label?: unknown }).label === 'string')
  ));

  if (items.length > 0) {
    const visible = ctx.focused ? items : items.slice(0, 6);
    return (
      <ul className="wb-report-checklist" data-report-checklist="">
        {visible.map((item, idx) => (
          <li key={item.id || idx} className="wb-report-checklist-item" data-checked={item.checked ? 'true' : 'false'}>
            <span className="wb-report-checklist-mark" aria-hidden="true">
              {item.checked ? '✓' : '○'}
            </span>
            <span>{item.label}</span>
          </li>
        ))}
        {items.length > visible.length ? (
          <li className="wb-report-checklist-more">
            {ctx.locale === 'en'
              ? `+${items.length - visible.length} more items`
              : `另有 ${items.length - visible.length} 项，聚焦展开查看全部`}
          </li>
        ) : null}
      </ul>
    );
  }
  if (block.markdown) return <SafeMarkdownView text={block.markdown} />;
  return null;
}

function StageDeliveryBriefBlockRenderer({ block }: { block: ReportStageBlock }) {
  const payloadRec = asRecord(block.payload);
  const artifacts = Array.isArray(payloadRec?.artifacts)
    ? payloadRec.artifacts.filter((a): a is { id?: string; title?: string; category?: string; relativePath?: string } => (
        Boolean(a && typeof a === 'object')
      ))
    : [];
  return (
    <div className="wb-report-delivery-brief" data-report-delivery-brief="">
      {block.markdown ? <SafeMarkdownView text={block.markdown} /> : null}
      {!block.markdown && artifacts.length > 0 ? (
        <ul className="wb-report-artifact-list">
          {artifacts.slice(0, 6).map((art, idx) => (
            <li key={art.id || idx}>
              <span>{art.title || art.relativePath || `产物 ${idx + 1}`}</span>
              {art.relativePath ? <code>{art.relativePath}</code> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function StageSourceBlockRenderer({ block }: { block: ReportStageBlock }) {
  if (block.markdown) {
    return (
      <div className="wb-report-source-block" data-report-source-block="">
        <SafeMarkdownView text={block.markdown} />
      </div>
    );
  }
  const sourceRec = asRecord(block.source) ?? asRecord(block.payload);
  if (!sourceRec) return null;
  const entries = Object.entries(sourceRec).slice(0, 6);
  return (
    <dl className="wb-report-source-kv" data-report-source-block="">
      {entries.map(([k, v]) => (
        <Fragment key={k}>
          <dt>{k}</dt>
          <dd>{formatCellValue(v)}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

function StageExtensionBlockRenderer({
  block,
  locale,
}: {
  block: ReportStageBlock;
  locale: WorkbenchLocale;
}) {
  const extType = block.extensionType ?? '';
  const fallbackMarkdown = block.markdown
    || (locale === 'en'
      ? `Extension block "${extType || 'unknown'}" is not registered; safely rendered as text summary.`
      : `领域扩展块「${extType || 'unknown'}」尚未注册，已按只读文本安全回退。`);
  return (
    <div className="wb-report-extension-fallback" data-report-extension-fallback={extType}>
      <SafeMarkdownView text={fallbackMarkdown} />
    </div>
  );
}

function normalizeStageHeadingText(title?: string | null): string {
  return typeof title === 'string' ? title.trim().replace(/\s+/g, ' ') : '';
}

export function shouldRenderStageBlockTitle(
  block: Pick<ReportStageBlock, 'kind' | 'title'>,
  cardTitle?: string | null,
): boolean {
  const blockHeading = normalizeStageHeadingText(block.title);
  if (!blockHeading) return false;
  if (block.kind === 'chart') return false;
  if (block.kind === 'generative_layout') {
    const parentHeading = normalizeStageHeadingText(cardTitle);
    if (parentHeading && blockHeading === parentHeading) {
      return false;
    }
  }
  return true;
}

function StageBlockSurfaceSlot({
  block,
  ctx,
}: {
  block: ReportStageBlock;
  ctx: StageSurfaceRenderContext;
}) {
  if (!block) return null;

  let body: React.ReactNode = null;
  switch (block.kind) {
    case 'summary':
      body = block.markdown ? <SafeMarkdownView text={block.markdown} /> : null;
      break;
    case 'table':
      body = <StageTableBlockRenderer block={block} ctx={ctx} />;
      break;
    case 'chart':
      body = (
        <StageChartRenderer
          block={block}
          cardId={ctx.cardId}
          focused={ctx.focused}
          locale={ctx.locale}
          entityKeyHint={ctx.entityKeyHint}
          onFocusEntity={ctx.onFocusEntity}
        />
      );
      break;
    case 'checklist':
      body = <StageChecklistBlockRenderer block={block} ctx={ctx} />;
      break;
    case 'source':
      body = <StageSourceBlockRenderer block={block} />;
      break;
    case 'delivery_brief':
      body = <StageDeliveryBriefBlockRenderer block={block} />;
      break;
    case 'kpi_strip':
      body = (
        <StageKpiStripBlockView
          payload={block.payload}
          markdown={block.markdown}
          locale={ctx.locale}
          excludeSemanticMissing={ctx.excludeSemanticMissing}
          focusedEntity={ctx.focusedEntity}
          onFocusEntity={ctx.onFocusEntity}
        />
      );
      break;
    case 'ranked_candidates':
      body = (
        <StageRankedCandidatesBlockView
          cardId={ctx.cardId}
          payload={block.payload}
          markdown={block.markdown}
          focused={ctx.focused}
          locale={ctx.locale}
          focusedEntity={ctx.focusedEntity}
          onFocusEntity={ctx.onFocusEntity}
          onCiteEntity={ctx.onCiteEntity}
        />
      );
      break;
    case 'variable_dictionary':
      body = (
        <StageVariableDictionaryBlockView
          cardId={ctx.cardId}
          payload={block.payload}
          markdown={block.markdown}
          workspaceDictionary={ctx.workspaceDictionary}
          dictionaryLoading={ctx.dictionaryLoading}
          onQueryVariableDictionary={ctx.onQueryVariableDictionary}
          focused={ctx.focused}
          locale={ctx.locale}
          selectedVariable={ctx.selectedVariable}
          focusedEntity={ctx.focusedEntity}
          onSelectVariable={ctx.onSelectVariable}
          onFocusEntity={ctx.onFocusEntity}
          onCiteEntity={ctx.onCiteEntity}
        />
      );
      break;
    case 'generative_layout': {
      const payloadRec = block.payload && typeof block.payload === 'object' && !Array.isArray(block.payload)
        ? (block.payload as Record<string, unknown>)
        : null;
      const code = typeof payloadRec?.code === 'string' ? payloadRec.code : '';
      const fallbackMd = (typeof payloadRec?.fallbackMarkdown === 'string' && payloadRec.fallbackMarkdown)
        || block.markdown
        || (ctx.locale === 'en'
          ? 'Exploration block fell back to summary mode.'
          : '生成式探索块未通过视图校验，已安全回退。');
      body = (
        <GenerativeSurface
          source={{ kind: 'phytory-ui', code, isStreaming: ctx.isStreaming === true }}
          locale={ctx.locale}
          readOnly={ctx.readOnly}
          workspaceId={ctx.workspaceId}
          containerSurface="stage"
          canDispatchIntent={ctx.canDispatchIntent}
          onIntent={ctx.onSurfaceIntent}
          fallback={() => (
            <div className="wb-report-block-fallback" data-report-block-fallback="generative_layout" role="status">
              <SafeMarkdownView text={fallbackMd} />
            </div>
          )}
        />
      );
      break;
    }
    case 'extension':
    default:
      body = <StageExtensionBlockRenderer block={block} locale={ctx.locale} />;
      break;
  }

  return (
    <section
      className="wb-report-block"
      data-report-block-id={block.id}
      data-report-block-kind={block.kind}
    >
      {shouldRenderStageBlockTitle(block, ctx.cardTitle) ? (
        <h3 className="wb-report-block-title">{block.title}</h3>
      ) : null}
      {body}
    </section>
  );
}

export function dispatchReportStageSurfaceIntent(
  intent: Exclude<SurfaceIntent, { type: 'local_state' }>,
  options: {
    cardId: string;
    workspaceId?: string | null;
    fallbackWorkspaceId?: string | null;
    readOnly: boolean;
    onCiteEntity?: (chip: StageEntityCitePayload) => void;
    onSurfaceIntent?: (intent: Exclude<SurfaceIntent, { type: 'local_state' }>) => void;
  },
): 'blocked' | 'delegated' | 'applied' {
  const result = dispatchGenerativeSurfaceIntent(intent, {
    kind: 'stage-card',
    cardId: options.cardId,
    workspaceId: options.workspaceId,
    fallbackWorkspaceId: options.fallbackWorkspaceId,
    readOnly: options.readOnly,
    onCiteEntity: options.onCiteEntity,
    onSurfaceIntent: options.onSurfaceIntent,
  });
  if (result.status === 'blocked' || result.status === 'delegated') {
    return result.status;
  }
  return 'applied';
}

/**
 * Pure React projection renderer for validated Workspace Report Stage blocks.
 * Renders deterministic structured blocks directly with typed props and mounts
 * `<GenerativeSurface>` directly and once for `generative_layout` (`phytory-ui`) blocks.
 */
export function ReportStageBlocksSurface({
  cardId,
  cardTitle = null,
  blocks,
  focused = false,
  fullscreenMode = false,
  locale = 'zh',
  readOnly = false,
  isStreaming = false,
  workspaceId = null,
  selectedRows = [],
  onToggleRow,
  focusedEntity = null,
  onFocusEntity,
  selectedVariable = null,
  onSelectVariable,
  onCiteEntity,
  excludeSemanticMissing,
  workspaceDictionary = null,
  dictionaryLoading = false,
  onQueryVariableDictionary,
  entityKeyHint = null,
  onSurfaceIntent,
}: {
  cardId: string;
  cardTitle?: string | null;
  blocks: readonly ReportStageBlock[];
  focused?: boolean;
  fullscreenMode?: boolean;
  locale?: WorkbenchLocale;
  readOnly?: boolean;
  isStreaming?: boolean;
  workspaceId?: string | null;
  selectedRows?: readonly number[];
  onToggleRow?: (rowIndex: number) => void;
  focusedEntity?: FocusedEntityRef | null;
  onFocusEntity?: (entity: FocusedEntityRef) => void;
  selectedVariable?: SelectedVariableRef | null;
  onSelectVariable?: (variable: SelectedVariableRef) => void;
  onCiteEntity?: (chip: StageEntityCitePayload) => void;
  excludeSemanticMissing?: boolean;
  workspaceDictionary?: VariableDictionarySlice | null;
  dictionaryLoading?: boolean;
  onQueryVariableDictionary?: (options: VariableDictionaryQueryOptions) => void;
  entityKeyHint?: string | null;
  onSurfaceIntent?: (intent: Exclude<SurfaceIntent, { type: 'local_state' }>) => void;
}) {
  const activeWsId = useWorkbench((state) => state.sessionModeWorkspaceId);
  const wbReadOnly = useWorkbench((state) => state.readOnly);
  const wbSwitchingProject = useWorkbench((state) => state.switchingProject);
  const wbProjectRecovery = useWorkbench((state) => state.projectRecovery);
  const callerReadOnly = Boolean(readOnly);

  const stageHostBinding = useMemo(
    () => {
      void wbReadOnly;
      void wbSwitchingProject;
      void wbProjectRecovery;
      return resolveGenerativeSurfaceHostBinding({
        kind: 'stage-card',
        cardId,
        workspaceId,
        fallbackWorkspaceId: activeWsId,
        locale,
        readOnly: callerReadOnly,
        onCiteEntity,
        onSurfaceIntent,
      });
    },
    [
      activeWsId,
      callerReadOnly,
      cardId,
      locale,
      onCiteEntity,
      onSurfaceIntent,
      wbProjectRecovery,
      wbReadOnly,
      wbSwitchingProject,
      workspaceId,
    ],
  );

  const surfaceCtx: StageSurfaceRenderContext = {
    cardId,
    cardTitle,
    focused,
    fullscreenMode,
    locale,
    readOnly: stageHostBinding.readOnly,
    isStreaming,
    workspaceId: stageHostBinding.workspaceId,
    canDispatchIntent: stageHostBinding.canDispatchIntent,
    selectedRows,
    onToggleRow,
    focusedEntity,
    onFocusEntity,
    selectedVariable,
    onSelectVariable,
    onCiteEntity,
    excludeSemanticMissing,
    workspaceDictionary,
    dictionaryLoading,
    onQueryVariableDictionary,
    entityKeyHint,
    onSurfaceIntent: stageHostBinding.onIntent,
  };

  if (blocks.length === 0) return null;

  return (
    <div className="wb-report-surface" data-report-stage-surface={cardId}>
      <div className="wb-report-blocks-stack" data-report-blocks-stack="">
        {blocks.map((block, index) => (
          <StageBlockSurfaceSlot
            key={block.id || `b-${index}`}
            block={block}
            ctx={surfaceCtx}
          />
        ))}
      </div>
    </div>
  );
}

/** Resolve ordered controlled blocks for a card, synthesizing chart/table blocks if omitted from `card.blocks`. */
export function resolveCardBlocks(
  card: ReportStageCard,
  options?: { omitTableBlock?: boolean },
): ReportStageBlock[] {
  const existing = Array.isArray(card.blocks) ? [...card.blocks] : [];
  const hasChartBlock = existing.some((b) => b.kind === 'chart');
  const hasTableBlock = existing.some((b) => b.kind === 'table');

  if (card.chart && !hasChartBlock) {
    existing.unshift({
      id: 'chart-primary',
      kind: 'chart',
      title: card.title,
      payload: card.chart,
    });
  }
  if (card.table && !hasTableBlock && !options?.omitTableBlock) {
    existing.push({
      id: 'table-primary',
      kind: 'table',
      title: card.title,
      payload: card.table as unknown as Record<string, unknown>,
    });
  }
  if (options?.omitTableBlock) {
    return existing.filter((b) => b.kind !== 'table');
  }
  return existing;
}

export function badgeTextForCard(card: ReportStageCard, locale: WorkbenchLocale): string {
  const isEn = locale === 'en';
  const trimmed = typeof card.badge === 'string' ? card.badge.trim() : '';
  if (trimmed) {
    if (isDefaultGenerativeExplorationBadge(trimmed)) {
      return resolveDefaultGenerativeExplorationBadge(locale);
    }
    return trimmed;
  }
  if (hasGenerativeLayoutBlock(card)) {
    return resolveDefaultGenerativeExplorationBadge(locale);
  }
  if (card.kind === 'workspace_progress') return isEn ? '.phytory/ Progress' : '.phytory/ 进度';
  if (card.kind === 'saved_view' || card.source === 'workspace_view') return isEn ? 'Saved View' : '已保存视图';
  if (card.kind === 'artifact') return isEn ? 'Session Artifact' : '会话产物';
  if (card.kind === 'db_probe') return isEn ? 'Read-only Schema' : '库表只读概览';
  return isEn ? 'Saved View' : '已保存视图';
}

export function isSavableGenerativeViewCard(card: ReportStageCard): boolean {
  if (extractGenerativeArtifactRefFromCard(card)) return true;
  if (isIsolatedPanelCard(card)) return false;
  if (card.viewId) return true;
  return Array.isArray(card.blocks) && card.blocks.some((b) => b.kind === 'generative_layout');
}

export interface ReportStageCardProps {
  card: ReportStageCard;
  visibleCardCount?: number;
  pinned: boolean;
  cited: boolean;
  canSendToCanvas?: boolean;
  sentCanvasNodeId?: string | null;
  loading?: boolean;
  isStreaming?: boolean;
  error?: string | null;
  activeFilters?: Record<string, unknown>;
  sharedFilters?: Record<string, ReportFilterValue>;
  focusedEntity?: FocusedEntityRef | null;
  selectedVariable?: SelectedVariableRef | null;
  excludeSemanticMissing?: boolean;
  workspaceDictionary?: VariableDictionarySlice | null;
  dictionaryLoading?: boolean;
  onQueryVariableDictionary?: (options: VariableDictionaryQueryOptions) => void;
  entityKeyHint?: string | null;
  workspaceId?: string | null;
  fullscreenMode?: boolean;
  locale: WorkbenchLocale;
  viewVersionMeta?: StageViewVersionMeta | null;
  onUndoViewRevision?: (viewId: string) => void;
  onRedoViewRevision?: (viewId: string) => void;
  onSaveToWorkspaceViews?: (card: ReportStageCard) => void;
  onEnterFullscreen?: (card: ReportStageCard) => void;
  onFocus: (card: ReportStageCard) => void;
  onCite: (card: ReportStageCard) => void;
  onTogglePin: (card: ReportStageCard) => void;
  onRefresh: (card: ReportStageCard) => void;
  onSendToCanvas: (card: ReportStageCard) => void;
  onOpenCanvasNode?: (nodeId: string) => void;
  onViewInCanvas?: () => void;
  onFocusEntity?: (entity: FocusedEntityRef) => void;
  onSelectVariable?: (variable: SelectedVariableRef) => void;
  onCiteEntity?: (chip: StageEntityCitePayload) => void;
  onIsolatedPanelReturn?: (
    card: ReportStageCard,
    rawMessage: unknown,
    transportRejection?: IsolatedPanelReturnRejectedInfo,
  ) => IsolatedPanelReturnResult | void;
}

/**
 * 3-band Workspace Report Stage card + hairline-separated footer strip:
 * - Band 1: single-line nowrap metadata badge + subtle pin indicator + optional warm-parchment stale pill
 * - Band 2: full-width untruncated title on its own line
 * - Band 3: controlled `<CopilotSurface>` blocks / Flint chart / tabular table / read-only `IsolatedDomainPanel`
 * - Band 4: quiet footer action bar (`聚焦展开`, `引用到右侧`, `置顶`, `发送到画布`, `在画布查看`)
 */
const EMPTY_STAGE_FILTER_MAP: Record<string, unknown> = Object.freeze({});

export function ReportStageCard({
  card,
  visibleCardCount,
  pinned,
  cited,
  canSendToCanvas = true,
  sentCanvasNodeId = null,
  loading = false,
  isStreaming = false,
  error = null,
  activeFilters,
  sharedFilters,
  focusedEntity = null,
  selectedVariable = null,
  excludeSemanticMissing,
  workspaceDictionary = null,
  dictionaryLoading = false,
  onQueryVariableDictionary,
  entityKeyHint = null,
  workspaceId = null,
  fullscreenMode = false,
  locale,
  viewVersionMeta = null,
  onUndoViewRevision,
  onRedoViewRevision,
  onSaveToWorkspaceViews,
  onEnterFullscreen,
  onFocus,
  onCite,
  onTogglePin,
  onRefresh,
  onSendToCanvas,
  onOpenCanvasNode,
  onViewInCanvas,
  onFocusEntity,
  onSelectVariable,
  onCiteEntity,
  onIsolatedPanelReturn,
}: ReportStageCardProps) {
  const isEn = locale === 'en';
  const actionLabels = getStageActionLabels(locale);
  const overflowItemRole = getStageOverflowItemRole();
  const badgeLabel = badgeTextForCard(card, locale);
  const generativeArtifactRef = useMemo(() => extractGenerativeArtifactRefFromCard(card), [card]);
  const isDegraded = card.status === 'degraded' || card.status === 'unavailable' || card.status === 'error';
  const resolvedSpan = useMemo(
    () => resolveCardSpan(card, { visibleCardCount }),
    [card, visibleCardCount],
  );
  const blocks = useMemo(() => resolveCardBlocks(card), [card]);
  const hasContent = blocks.length > 0;
  const resolvedCardEntityKey = card.subscribesTo?.focusEntityKey ?? entityKeyHint ?? null;
  const cardShowsMissingPill = Boolean(
    (card.subscribesTo && card.subscribesTo.respectsSemanticMissing !== false)
    || typeof card.excludeSemanticMissing === 'boolean',
  );
  const effectiveCardExcludeMissing = typeof card.excludeSemanticMissing === 'boolean'
    ? card.excludeSemanticMissing
    : excludeSemanticMissing;
  const resolvedCardActiveFilters = activeFilters ?? card.activeFilters ?? EMPTY_STAGE_FILTER_MAP;
  const resolvedCardSharedFilters = sharedFilters ?? EMPTY_STAGE_FILTER_MAP;
  const isolatedPanelPayload = useMemo(
    () => buildIsolatedPanelInitPayload({
      reportId: card.id,
      filters: resolvedCardActiveFilters,
      sharedFilters: resolvedCardSharedFilters,
      focusedEntity,
      excludeSemanticMissing: effectiveCardExcludeMissing,
      compact: true,
      fullscreenMode,
      workspaceId,
      isolatedPanelUrl: card.isolatedPanelUrl,
    }),
    [
      card.id,
      card.isolatedPanelUrl,
      resolvedCardActiveFilters,
      resolvedCardSharedFilters,
      focusedEntity,
      effectiveCardExcludeMissing,
      fullscreenMode,
      workspaceId,
    ],
  );
  const handlePanelReturn = useCallback<IsolatedPanelStageReturnHandler>(
    (rawMessage, transportRejection) => onIsolatedPanelReturn?.(card, rawMessage, transportRejection),
    [onIsolatedPanelReturn, card],
  );

  if (generativeArtifactRef && !loading && !isDegraded) {
    return (
      <article
        className={`wb-report-stage-card wb-report-span-${resolvedSpan} is-generative-artifact${pinned ? ' is-pinned' : ''}${card.stale ? ' is-stale' : ''}`}
        data-report-stage-card={card.id}
        data-report-card-kind={card.kind}
        data-card-span={resolvedSpan}
        data-report-card-pinned={pinned ? 'true' : 'false'}
        data-report-card-stale={card.stale ? 'true' : 'false'}
        data-report-card-status={card.status}
      >
        <GenerativeArtifactSurface
          artifactId={generativeArtifactRef.artifactId}
          scopeId={generativeArtifactRef.scopeId}
          workspaceId={workspaceId}
          viewId={generativeArtifactRef.viewId}
          title={card.title}
          subtitle={card.subtitle}
          description={card.description}
          entry={generativeArtifactRef.entry}
          revision={generativeArtifactRef.revision ?? null}
          panelId={card.id}
          locale={locale}
          compact
          fullscreenMode={fullscreenMode}
          pinned={pinned}
          sentCanvasNodeId={sentCanvasNodeId}
          initPayload={isolatedPanelPayload as unknown as Record<string, unknown>}
          onStageReturn={onIsolatedPanelReturn ? handlePanelReturn : undefined}
          onFocusExpand={() => onFocus(card)}
          onCiteInChat={() => onCite(card)}
          citedInChat={cited}
          onPinToStage={() => onTogglePin(card)}
          onSendToCanvas={canSendToCanvas ? () => onSendToCanvas(card) : undefined}
          onViewInCanvas={
            onOpenCanvasNode
              ? (nodeId) => onOpenCanvasNode(nodeId)
              : onViewInCanvas
                ? () => onViewInCanvas()
                : undefined
          }
          onToggleFullscreen={() => {
            if (onEnterFullscreen) {
              onEnterFullscreen(card);
              return;
            }
            if (fullscreenMode) {
              workbenchPanelCoordinator.exitStageFullscreen({ restoreFocus: true });
            } else {
              workbenchPanelCoordinator.enterStageFullscreen(workspaceId, { reportId: card.id });
            }
          }}
        />
      </article>
    );
  }

  return (
    <article
      className={`wb-report-stage-card wb-report-span-${resolvedSpan}${pinned ? ' is-pinned' : ''}${card.stale ? ' is-stale' : ''}${isDegraded ? ' is-degraded' : ''}${isStreaming ? ' is-streaming' : ''}`}
      data-report-stage-card={card.id}
      data-report-saved-view-card={card.kind === 'saved_view' || card.source === 'workspace_view' ? card.id : undefined}
      data-report-card-kind={card.kind}
      data-card-span={resolvedSpan}
      data-report-card-pinned={pinned ? 'true' : 'false'}
      data-report-card-stale={card.stale ? 'true' : 'false'}
      data-report-card-status={card.status}
      data-report-card-streaming={isStreaming ? 'true' : undefined}
    >
      {/* Band 1: single-line nowrap badge + subtle pin indicator + optional non-blocking stale pill */}
      <div className="wb-report-stage-card-head">
        <div className="wb-report-stage-card-badges">
          <span className="wb-report-stage-chip">{badgeLabel}</span>
          {isStreaming ? (
            <span className="wb-report-streaming-pill" data-report-streaming-pill="">
              {isEn ? 'Streaming…' : '流式生成中…'}
            </span>
          ) : null}
          {card.viewId ? (
            <span
              className="wb-report-stage-chip wb-report-view-version-pill"
              data-report-view-id={card.viewId}
              data-report-view-version={
                viewVersionMeta
                  ? `${viewVersionMeta.versionNumber}/${viewVersionMeta.totalVersions}`
                  : '1/1'
              }
            >
              {`v${viewVersionMeta ? `${viewVersionMeta.versionNumber}/${viewVersionMeta.totalVersions}` : '1/1'}`}
            </span>
          ) : null}
          {pinned ? (
            <span className="wb-report-pin-pill" data-report-pin-indicator="">
              {isEn ? 'Pinned' : '已置顶'}
            </span>
          ) : null}
          {cardShowsMissingPill && effectiveCardExcludeMissing !== undefined ? (
            <span
              className={`wb-report-missing-pill${effectiveCardExcludeMissing ? ' is-excluded' : ' is-included'}`}
              data-report-card-missing-mode={effectiveCardExcludeMissing ? 'excluded' : 'included'}
            >
              {effectiveCardExcludeMissing
                ? (isEn ? 'Missing excl.' : '排除缺失码')
                : (isEn ? 'Raw missing' : '含缺失码')}
            </span>
          ) : null}
          {card.stale ? (
            <button
              type="button"
              className="wb-report-stale-pill"
              data-report-card-stale-pill={card.id}
              disabled={loading}
              onClick={() => onRefresh(card)}
            >
              {isEn ? 'Data changed · Refresh' : '数据已变更 · 刷新'}
            </button>
          ) : null}
        </div>
        <div className="wb-stage-card-actions" data-stage-card-actions={card.id}>
          <button
            type="button"
            className={`wb-report-foot-btn${cited ? ' is-active' : ''}`}
            data-stage-primary-action="cite"
            data-report-card-cite={card.id}
            aria-pressed={cited}
            onClick={() => onCite(card)}
          >
            {actionLabels.cite({ cited })}
          </button>
          <button
            type="button"
            className="wb-report-foot-btn"
            data-stage-primary-action="focus"
            data-report-card-focus={card.id}
            onClick={() => onFocus(card)}
          >
            {actionLabels.focus}
          </button>
          <StageActionOverflowMenu
            menuKey={card.id}
            locale={locale}
            triggerDataProps={{ 'data-report-card-more': card.id }}
          >
            <button
              type="button"
              role={overflowItemRole}
              className={`wb-stage-overflow-item${pinned ? ' is-active' : ''}`}
              data-report-card-pin={card.id}
              aria-pressed={pinned}
              onClick={() => onTogglePin(card)}
            >
              {actionLabels.pin(pinned)}
            </button>
            {!fullscreenMode && isSavableGenerativeViewCard(card) && onSaveToWorkspaceViews ? (
              <button
                type="button"
                role={overflowItemRole}
                className={`wb-stage-overflow-item${viewVersionMeta?.isSaved ? ' is-active' : ''}`}
                data-report-save-view={card.viewId ?? card.id}
                disabled={!workspaceId || viewVersionMeta?.saving === true}
                title={!workspaceId ? (isEn ? 'Assign a workspace to save this view' : '先归属工作区后即可保存为工作区视图') : undefined}
                onClick={() => onSaveToWorkspaceViews(card)}
              >
                {actionLabels.saveView({
                  saving: viewVersionMeta?.saving === true,
                  isSaved: viewVersionMeta?.isSaved === true,
                  hasSavedBefore: viewVersionMeta?.hasSavedBefore === true,
                })}
              </button>
            ) : null}
            <button
              type="button"
              role={overflowItemRole}
              className={`wb-stage-overflow-item${sentCanvasNodeId ? ' is-active' : ''}`}
              data-report-card-send-canvas={card.id}
              data-report-card-sent-node={sentCanvasNodeId ?? undefined}
              disabled={!canSendToCanvas}
              onClick={() => {
                if (sentCanvasNodeId && onOpenCanvasNode) {
                  onOpenCanvasNode(sentCanvasNodeId);
                  return;
                }
                onSendToCanvas(card);
              }}
            >
              {actionLabels.sendToCanvas(Boolean(sentCanvasNodeId))}
            </button>
            {card.kind === 'workspace_progress' && onViewInCanvas ? (
              <button
                type="button"
                role={overflowItemRole}
                className="wb-stage-overflow-item"
                data-report-card-view-canvas={card.id}
                onClick={onViewInCanvas}
              >
                {actionLabels.viewOnCanvas}
              </button>
            ) : null}
            {!fullscreenMode && card.viewId && viewVersionMeta && (viewVersionMeta.totalVersions > 1 || viewVersionMeta.canUndo || viewVersionMeta.canRedo) ? (
              <>
                <button
                  type="button"
                  role={overflowItemRole}
                  className="wb-stage-overflow-item"
                  data-report-view-undo={card.viewId}
                  disabled={!viewVersionMeta.canUndo || !onUndoViewRevision}
                  onClick={() => card.viewId && onUndoViewRevision?.(card.viewId)}
                >
                  {actionLabels.rollback(false)}
                </button>
                {viewVersionMeta.canRedo && onRedoViewRevision ? (
                  <button
                    type="button"
                    role={overflowItemRole}
                    className="wb-stage-overflow-item"
                    data-report-view-redo={card.viewId}
                    onClick={() => card.viewId && onRedoViewRevision(card.viewId)}
                  >
                    {actionLabels.redo}
                  </button>
                ) : null}
              </>
            ) : null}
            {onEnterFullscreen ? (
              <button
                type="button"
                role={overflowItemRole}
                className={`wb-stage-overflow-item${fullscreenMode ? ' is-active' : ''}`}
                data-report-card-fullscreen={card.id}
                aria-pressed={fullscreenMode}
                onClick={() => onEnterFullscreen(card)}
              >
                {actionLabels.fullscreen(fullscreenMode)}
              </button>
            ) : null}
          </StageActionOverflowMenu>
        </div>
      </div>

      {/* Band 2: full-width untruncated title */}
      <div className="wb-report-stage-card-title-row">
        <h2 className="wb-report-stage-card-title">{card.title}</h2>
        {card.subtitle ? <p className="wb-report-stage-card-subtitle">{card.subtitle}</p> : null}
      </div>

      {/* Band 3: controlled body */}
      <div className="wb-report-stage-card-body">
        {loading ? (
          <div className="wb-report-loading-well" role="status" data-report-card-loading={card.id}>
            <div className="wb-report-linear-bar" aria-hidden="true" />
            <div className="wb-report-skeleton-line" />
            <div className="wb-report-skeleton-line is-short" />
          </div>
        ) : isDegraded ? (
          <div className="wb-report-degraded-well" role="status" data-report-card-degraded={card.id}>
            <div className="wb-report-degraded-title">
              <Icon name="alert" size={13} />
              <span>
                {card.status === 'error'
                  ? (isEn ? 'Report validation failed' : '报表校验或查询异常')
                  : (isEn ? 'Report temporarily degraded' : '当前报表已降级（不影响会话继续）')}
              </span>
            </div>
            <p className="wb-report-degraded-reason">
              {card.statusReason || error || (isEn ? 'Read-only data source unavailable.' : '只读数据源暂不可用。')}
            </p>
          </div>
        ) : hasContent ? (
          <ReportStageBlocksSurface
            cardId={card.id}
            cardTitle={card.title}
            blocks={blocks}
            focused={false}
            fullscreenMode={fullscreenMode}
            locale={locale}
            readOnly={isStreaming}
            isStreaming={isStreaming}
            workspaceId={workspaceId}
            focusedEntity={focusedEntity}
            onFocusEntity={onFocusEntity}
            selectedVariable={selectedVariable}
            onSelectVariable={onSelectVariable}
            onCiteEntity={onCiteEntity}
            excludeSemanticMissing={effectiveCardExcludeMissing}
            workspaceDictionary={workspaceDictionary}
            dictionaryLoading={dictionaryLoading}
            onQueryVariableDictionary={onQueryVariableDictionary}
            entityKeyHint={resolvedCardEntityKey}
          />
        ) : (
          <div className="wb-report-card-empty">
            {card.description ? (
              <p className="wb-report-stage-card-desc">{card.description}</p>
            ) : null}
          </div>
        )}
        {error && !isDegraded ? (
          <p className="wb-report-inline-error" role="alert">{error}</p>
        ) : null}
      </div>
    </article>
  );
}
