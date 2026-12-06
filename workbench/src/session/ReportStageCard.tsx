import {
  Fragment,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { z } from 'zod';
import type {
  FocusedEntityRef,
  ReportCardSpan,
  ReportFilterDef,
  ReportFilterValue,
  ReportStageBlock,
  ReportStageCard,
  ReportStageTable,
} from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { Icon } from '../canvas/icons.tsx';
import { SafeMarkdownView } from '../canvas/materials/SafeMarkdownView.tsx';
import {
  IsolatedDomainPanel,
  type IsolatedPanelReturnRejectedInfo,
  type IsolatedPanelStageCiteEvent,
  type IsolatedPanelStageSelectEvent,
  type IsolatedPanelStageSendCanvasEvent,
} from '../evidence/IsolatedDomainPanel.tsx';
import { AnalysisChartList } from '../figures/AnalysisChartSurface.tsx';
import {
  CopilotSurface,
  createCopilotCatalogComponent,
  useSurfaceValue,
  type CopilotCatalogComponent,
} from '../lib/copilotkit-bridge.tsx';
import { useDomainComposedViewBlocks } from '../lib/domain-extensions.ts';
import {
  ChildListSchema,
  SurfaceCatalog,
  createResearchPreviewProcessor,
  researchPreviewVersion,
} from '../lib/research-preview-surface.ts';
import type {
  PackStageActionEnvelope,
  SelectedVariableRef,
  VariableDictionaryQueryOptions,
} from '../lib/session-stage-store.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import type { VariableDictionarySlice } from '../lib/workspace-reports-client.ts';
import { useWorkbench } from '../store.ts';
import {
  StageKpiStripBlockView,
  StageRankedCandidatesBlockView,
  StageVariableDictionaryBlockView,
  type StageEntityCitePayload,
} from './stage-blocks.tsx';

const STAGE_SURFACE_CATALOG_ID = 'urn:phytory:workspace-report-stage:1';

const BLOCK_COMPONENT_BY_KIND: Record<ReportStageBlock['kind'], string> = {
  summary: 'StageSummaryBlock',
  table: 'StageTableBlock',
  chart: 'StageChartBlock',
  checklist: 'StageChecklistBlock',
  source: 'StageSourceBlock',
  delivery_brief: 'StageDeliveryBriefBlock',
  kpi_strip: 'StageKpiStripBlock',
  ranked_candidates: 'StageRankedCandidatesBlock',
  variable_dictionary: 'StageVariableDictionaryBlock',
  extension: 'StageExtensionBlock',
};

interface StageSurfaceContextValue {
  cardId: string;
  focused: boolean;
  locale: WorkbenchLocale;
  selectedRows: readonly number[];
  onToggleRow?: (rowIndex: number) => void;
  packAction?: PackStageActionEnvelope | null;
  focusedEntity?: FocusedEntityRef | null;
  onFocusEntity?: (entity: FocusedEntityRef) => void;
  selectedVariable?: SelectedVariableRef | null;
  onSelectVariable?: (variable: SelectedVariableRef) => void;
  onCiteEntity?: (chip: StageEntityCitePayload) => void;
  excludeSemanticMissing?: boolean;
  workspaceDictionary?: VariableDictionarySlice | null;
  dictionaryLoading?: boolean;
  onQueryVariableDictionary?: (options: Omit<VariableDictionaryQueryOptions, 'client'>) => void;
  entityKeyHint?: string | null;
}

const StageSurfaceContext = createContext<StageSurfaceContextValue>({
  cardId: '',
  focused: false,
  locale: 'zh',
  selectedRows: [],
});

export function resolveCardSpan(card: Pick<ReportStageCard, 'span'>): ReportCardSpan {
  if (card.span === 'full' || card.span === 'wide' || card.span === 'half' || card.span === 'compact') {
    return card.span;
  }
  return 'half';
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

export function isIsolatedPanelCard(card: ReportStageCard): boolean {
  if (typeof card.isolatedPanelUrl === 'string' && card.isolatedPanelUrl.trim() !== '') {
    return true;
  }
  const mode = card.provenance?.mode;
  return mode === 'isolated-panel' || mode === 'isolated_panel';
}

export function isQueryablePresetCard(card: ReportStageCard): boolean {
  return card.kind === 'preset' && !isIsolatedPanelCard(card);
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

function StageTableBlockRenderer({ block }: { block: ReportStageBlock }) {
  const ctx = useContext(StageSurfaceContext);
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
        selectable={ctx.focused && Boolean(ctx.onToggleRow)}
        selectedRows={ctx.selectedRows}
        onToggleRow={ctx.onToggleRow}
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

function StageChecklistBlockRenderer({ block }: { block: ReportStageBlock }) {
  const ctx = useContext(StageSurfaceContext);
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

function StageExtensionBlockRenderer({ block }: { block: ReportStageBlock }) {
  const registeredBlocks = useDomainComposedViewBlocks();
  const ctx = useContext(StageSurfaceContext);
  const extType = block.extensionType ?? '';
  const descriptor = registeredBlocks.find((item) => item.extensionType === extType);

  if (descriptor) {
    const Renderer = descriptor.component;
    const basePayload = block.payload;
    const enrichedPayload = ctx.packAction && basePayload && typeof basePayload === 'object' && !Array.isArray(basePayload)
      ? { ...(basePayload as Record<string, unknown>), stageAction: ctx.packAction }
      : (basePayload ?? (ctx.packAction ? { stageAction: ctx.packAction } : undefined));

    return (
      <div
        className="wb-report-extension-block"
        data-report-extension-type={extType}
        data-report-extension-stage-action={ctx.packAction?.action ?? ''}
      >
        <Renderer
          id={block.id}
          kind={block.kind}
          title={block.title}
          markdown={block.markdown}
          source={block.source}
          payload={enrichedPayload}
          readOnly
        />
      </div>
    );
  }

  const fallbackMarkdown = block.markdown
    || (ctx.locale === 'en'
      ? `Extension block "${extType || 'unknown'}" is not registered; safely rendered as text summary.`
      : `领域扩展块「${extType || 'unknown'}」尚未注册，已按只读文本安全回退。`);
  return (
    <div className="wb-report-extension-fallback" data-report-extension-fallback={extType}>
      <SafeMarkdownView text={fallbackMarkdown} />
    </div>
  );
}

const stageSurfaceCatalog = new SurfaceCatalog<CopilotCatalogComponent>(
  STAGE_SURFACE_CATALOG_ID,
  researchPreviewVersion,
  [
    createCopilotCatalogComponent(
      {
        name: 'ReportStageStack',
        schema: z.object({ children: ChildListSchema }).strict(),
      },
      ({ context, buildChild }) => (
        <div className="wb-report-blocks-stack" data-report-blocks-stack="">
          {(context.componentModel.properties.children as string[]).map((id) => (
            <Fragment key={id}>{buildChild(id)}</Fragment>
          ))}
        </div>
      ),
    ),
    ...(Object.entries(BLOCK_COMPONENT_BY_KIND) as Array<[ReportStageBlock['kind'], string]>).map(
      ([kind, name]) => createCopilotCatalogComponent(
        {
          name,
          schema: z.object({ blockPath: z.string().regex(/^\/blocks\/b\d+$/) }).strict(),
        },
        ({ context }) => {
          const path = context.componentModel.properties.blockPath as string;
          const block = useSurfaceValue<ReportStageBlock>(context.dataModel, path);
          const surfaceCtx = useContext(StageSurfaceContext);
          if (!block || block.kind !== kind) return null;

          let body: React.ReactNode = null;
          switch (kind) {
            case 'summary':
              body = block.markdown ? <SafeMarkdownView text={block.markdown} /> : null;
              break;
            case 'table':
              body = <StageTableBlockRenderer block={block} />;
              break;
            case 'chart':
              body = (
                <StageChartRenderer
                  block={block}
                  cardId={surfaceCtx.cardId}
                  focused={surfaceCtx.focused}
                  locale={surfaceCtx.locale}
                  entityKeyHint={surfaceCtx.entityKeyHint}
                  onFocusEntity={surfaceCtx.onFocusEntity}
                />
              );
              break;
            case 'checklist':
              body = <StageChecklistBlockRenderer block={block} />;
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
                  locale={surfaceCtx.locale}
                  excludeSemanticMissing={surfaceCtx.excludeSemanticMissing}
                  focusedEntity={surfaceCtx.focusedEntity}
                  onFocusEntity={surfaceCtx.onFocusEntity}
                />
              );
              break;
            case 'ranked_candidates':
              body = (
                <StageRankedCandidatesBlockView
                  cardId={surfaceCtx.cardId}
                  payload={block.payload}
                  markdown={block.markdown}
                  focused={surfaceCtx.focused}
                  locale={surfaceCtx.locale}
                  focusedEntity={surfaceCtx.focusedEntity}
                  onFocusEntity={surfaceCtx.onFocusEntity}
                  onCiteEntity={surfaceCtx.onCiteEntity}
                />
              );
              break;
            case 'variable_dictionary':
              body = (
                <StageVariableDictionaryBlockView
                  cardId={surfaceCtx.cardId}
                  payload={block.payload}
                  markdown={block.markdown}
                  workspaceDictionary={surfaceCtx.workspaceDictionary}
                  dictionaryLoading={surfaceCtx.dictionaryLoading}
                  onQueryVariableDictionary={surfaceCtx.onQueryVariableDictionary}
                  focused={surfaceCtx.focused}
                  locale={surfaceCtx.locale}
                  selectedVariable={surfaceCtx.selectedVariable}
                  focusedEntity={surfaceCtx.focusedEntity}
                  onSelectVariable={surfaceCtx.onSelectVariable}
                  onFocusEntity={surfaceCtx.onFocusEntity}
                  onCiteEntity={surfaceCtx.onCiteEntity}
                />
              );
              break;
            case 'extension':
              body = <StageExtensionBlockRenderer block={block} />;
              break;
          }

          return (
            <section
              className="wb-report-block"
              data-report-block-id={block.id}
              data-report-block-kind={block.kind}
            >
              {block.title && kind !== 'chart' ? (
                <h3 className="wb-report-block-title">{block.title}</h3>
              ) : null}
              {body}
            </section>
          );
        },
      ),
    ),
  ],
);

/**
 * Headless `<CopilotSurface>` block renderer for Workspace Report Stage cards and focused views.
 * Builds its validated surface synchronously in `useMemo` so both SSR and browser rendering succeed
 * without exposing any third-party framework brand names.
 */
export function ReportStageBlocksSurface({
  cardId,
  blocks,
  focused = false,
  locale = 'zh',
  selectedRows = [],
  onToggleRow,
  packAction = null,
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
}: {
  cardId: string;
  blocks: readonly ReportStageBlock[];
  focused?: boolean;
  locale?: WorkbenchLocale;
  selectedRows?: readonly number[];
  onToggleRow?: (rowIndex: number) => void;
  packAction?: PackStageActionEnvelope | null;
  focusedEntity?: FocusedEntityRef | null;
  onFocusEntity?: (entity: FocusedEntityRef) => void;
  selectedVariable?: SelectedVariableRef | null;
  onSelectVariable?: (variable: SelectedVariableRef) => void;
  onCiteEntity?: (chip: StageEntityCitePayload) => void;
  excludeSemanticMissing?: boolean;
  workspaceDictionary?: VariableDictionarySlice | null;
  dictionaryLoading?: boolean;
  onQueryVariableDictionary?: (options: Omit<VariableDictionaryQueryOptions, 'client'>) => void;
  entityKeyHint?: string | null;
}) {
  const surfaceKey = `${cardId}:${blocks.map((b) => `${b.id}:${b.kind}`).join(',')}`;
  const { processor, surface, issue } = useMemo(() => {
    const nextProcessor = createResearchPreviewProcessor(stageSurfaceCatalog);
    if (blocks.length === 0) {
      return { processor: nextProcessor, surface: null, issue: '' };
    }
    const surfaceId = `report-stage:${cardId}`;
    try {
      nextProcessor.processMessages([
        {
          version: researchPreviewVersion,
          createSurface: {
            surfaceId,
            catalogId: STAGE_SURFACE_CATALOG_ID,
            components: [
              {
                id: 'root',
                component: 'ReportStageStack',
                children: blocks.map((_, index) => `b${index}`),
              },
              ...blocks.map((block, index) => ({
                id: `b${index}`,
                component: BLOCK_COMPONENT_BY_KIND[block.kind],
                blockPath: `/blocks/b${index}`,
              })),
            ],
          },
        },
        {
          version: researchPreviewVersion,
          updateDataModel: {
            surfaceId,
            path: '/blocks',
            value: Object.fromEntries(blocks.map((block, index) => [`b${index}`, block])),
          },
        },
      ]);
      return {
        processor: nextProcessor,
        surface: nextProcessor.getSurface(surfaceId) ?? null,
        issue: '',
      };
    } catch {
      return {
        processor: nextProcessor,
        surface: null,
        issue: locale === 'en'
          ? 'Controlled report blocks fell back to summary mode.'
          : '受控报表区块未通过视图校验，已安全回退。',
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surfaceKey, blocks, cardId, locale]);

  useEffect(() => () => {
    processor.dispose();
  }, [processor]);

  const ctxValue = useMemo<StageSurfaceContextValue>(
    () => ({
      cardId,
      focused,
      locale,
      selectedRows,
      onToggleRow,
      packAction,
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
    }),
    [
      cardId,
      focused,
      locale,
      selectedRows,
      onToggleRow,
      packAction,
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
    ],
  );

  if (blocks.length === 0) return null;

  return (
    <StageSurfaceContext.Provider value={ctxValue}>
      <div className="wb-report-surface" data-report-stage-surface={cardId}>
        {surface ? <CopilotSurface surface={surface} /> : (
          <p className="wb-report-empty-note" role="status">{issue}</p>
        )}
      </div>
    </StageSurfaceContext.Provider>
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
  if (card.badge && card.badge.trim()) return card.badge.trim();
  if (card.kind === 'workspace_progress') return isEn ? '.phytory/ Progress' : '.phytory/ 进度';
  if (card.kind === 'artifact') return isEn ? 'Session Artifact' : '会话产物';
  if (card.kind === 'db_probe') return isEn ? 'Read-only Schema' : '库表只读概览';
  if (card.source === 'workspace_local') return isEn ? 'Local Preset · Read-only' : '本地预设 · 只读';
  if (card.packId) return isEn ? `Preset · ${card.packId}` : `预设报表 · ${card.packId}`;
  return isEn ? 'Preset Report' : '预设报表';
}

export interface ReportStageCardProps {
  card: ReportStageCard;
  pinned: boolean;
  cited: boolean;
  canSendToCanvas?: boolean;
  sentCanvasNodeId?: string | null;
  loading?: boolean;
  error?: string | null;
  activeFilters?: Record<string, unknown>;
  sharedFilters?: Record<string, ReportFilterValue>;
  sharedFilterDefs?: readonly ReportFilterDef[];
  packAction?: PackStageActionEnvelope | null;
  focusedEntity?: FocusedEntityRef | null;
  selectedVariable?: SelectedVariableRef | null;
  excludeSemanticMissing?: boolean;
  workspaceDictionary?: VariableDictionarySlice | null;
  dictionaryLoading?: boolean;
  onQueryVariableDictionary?: (options: Omit<VariableDictionaryQueryOptions, 'client'>) => void;
  entityKeyHint?: string | null;
  locale: WorkbenchLocale;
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
  onIsolatedStageSelect?: (event: IsolatedPanelStageSelectEvent) => void;
  onIsolatedStageCite?: (card: ReportStageCard, event: IsolatedPanelStageCiteEvent) => void;
  onIsolatedStageSendCanvas?: (card: ReportStageCard, event: IsolatedPanelStageSendCanvasEvent) => void;
  onIsolatedReturnRejected?: (info: IsolatedPanelReturnRejectedInfo) => void;
}

/**
 * 3-band Workspace Report Stage card + hairline-separated footer strip:
 * - Band 1: single-line nowrap metadata badge + subtle pin indicator + optional warm-parchment stale pill
 * - Band 2: full-width untruncated title on its own line
 * - Band 3: controlled `<CopilotSurface>` blocks / Flint chart / tabular table / read-only `IsolatedDomainPanel`
 * - Band 4: quiet footer action bar (`聚焦展开`, `引用到右侧`, `置顶`, `发送到画布`, `在画布查看`)
 */
const EMPTY_STAGE_FILTER_MAP: Record<string, unknown> = Object.freeze({});
const EMPTY_STAGE_SHARED_FILTER_DEFS: readonly ReportFilterDef[] = Object.freeze([]);

export function ReportStageCard({
  card,
  pinned,
  cited,
  canSendToCanvas = true,
  sentCanvasNodeId = null,
  loading = false,
  error = null,
  activeFilters,
  sharedFilters,
  sharedFilterDefs,
  packAction = null,
  focusedEntity = null,
  selectedVariable = null,
  excludeSemanticMissing,
  workspaceDictionary = null,
  dictionaryLoading = false,
  onQueryVariableDictionary,
  entityKeyHint = null,
  locale,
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
  onIsolatedStageSelect,
  onIsolatedStageCite,
  onIsolatedStageSendCanvas,
  onIsolatedReturnRejected,
}: ReportStageCardProps) {
  const isEn = locale === 'en';
  const badgeLabel = badgeTextForCard(card, locale);
  const isolated = isIsolatedPanelCard(card);
  const queryable = isQueryablePresetCard(card);
  const isDegraded = card.status === 'degraded' || card.status === 'unavailable' || card.status === 'error';
  const resolvedSpan = resolveCardSpan(card);
  const isCompactSpan = resolvedSpan === 'compact';
  const missingDatasetSlots = Array.isArray(card.provenance?.missingDatasetRequirements)
    ? (card.provenance.missingDatasetRequirements as unknown[]).filter(
        (slot): slot is string => typeof slot === 'string' && slot.trim().length > 0,
      )
    : [];
  const blocks = useMemo(() => resolveCardBlocks(card), [card]);
  const hasContent = blocks.length > 0 || isolated;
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
    () => ({
      reportId: card.id,
      filters: resolvedCardActiveFilters,
      sharedFilters: resolvedCardSharedFilters,
      focusedEntity: focusedEntity ?? null,
      excludeSemanticMissing: effectiveCardExcludeMissing,
      readOnly: true as const,
    }),
    [card.id, resolvedCardActiveFilters, resolvedCardSharedFilters, focusedEntity, effectiveCardExcludeMissing],
  );

  return (
    <article
      className={`wb-report-stage-card wb-report-span-${resolvedSpan}${pinned ? ' is-pinned' : ''}${card.stale ? ' is-stale' : ''}${isDegraded ? ' is-degraded' : ''}`}
      data-report-stage-card={card.id}
      data-report-preset-card={card.kind === 'preset' ? card.id : undefined}
      data-report-card-kind={card.kind}
      data-card-span={resolvedSpan}
      data-report-card-pinned={pinned ? 'true' : 'false'}
      data-report-card-stale={card.stale ? 'true' : 'false'}
      data-report-card-status={card.status}
    >
      {/* Band 1: single-line nowrap badge + subtle pin indicator + optional non-blocking stale pill */}
      <div className="wb-report-stage-card-head">
        <div className="wb-report-stage-card-badges">
          <span className="wb-report-stage-chip">{badgeLabel}</span>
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
        </div>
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
                {missingDatasetSlots.length > 0
                  ? (isEn ? 'Dataset binding required' : '需先绑定领域数据集')
                  : card.status === 'error'
                    ? (isEn ? 'Report validation failed' : '报表校验或查询异常')
                    : (isEn ? 'Report temporarily degraded' : '当前报表已降级（不影响会话继续）')}
              </span>
            </div>
            <p className="wb-report-degraded-reason">
              {card.statusReason || error || (isEn ? 'Read-only data source unavailable.' : '只读数据源或扩展服务暂不可用。')}
            </p>
            {missingDatasetSlots.length > 0 ? (
              <button
                type="button"
                className="wb-toolbar-btn"
                data-report-card-bind-dataset={card.id}
                onClick={() => useWorkbench.getState().setRoute('aux')}
              >
                {isEn ? 'Open Settings to bind dataset' : '前往设置绑定数据集'}
              </button>
            ) : queryable ? (
              <button
                type="button"
                className="wb-toolbar-btn"
                data-report-card-retry={card.id}
                onClick={() => onRefresh(card)}
              >
                {isEn ? 'Retry' : '重试加载'}
              </button>
            ) : null}
          </div>
        ) : isolated && card.isolatedPanelUrl ? (
          <IsolatedDomainPanel
            panelId={card.id}
            title={card.title}
            url={card.isolatedPanelUrl}
            payload={isolatedPanelPayload}
            stageAction={packAction}
            sharedFilterDefs={sharedFilterDefs ?? EMPTY_STAGE_SHARED_FILTER_DEFS}
            onStageSelect={onIsolatedStageSelect}
            onStageCite={onIsolatedStageCite ? (evt) => onIsolatedStageCite(card, evt) : undefined}
            onStageSendCanvas={onIsolatedStageSendCanvas ? (evt) => onIsolatedStageSendCanvas(card, evt) : undefined}
            onReturnRejected={onIsolatedReturnRejected}
            compact
          />
        ) : hasContent ? (
          <ReportStageBlocksSurface
            cardId={card.id}
            blocks={blocks}
            focused={false}
            locale={locale}
            packAction={packAction}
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
          <div className="wb-report-preset-idle">
            {card.description ? (
              <p className="wb-report-stage-card-desc">{card.description}</p>
            ) : null}
            {queryable ? (
              <div className="wb-report-preset-idle-row">
                <span className="wb-report-stage-kind">
                  {isEn ? 'On-demand read-only preset' : '按需加载只读预设报表'}
                </span>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-report-card-load={card.id}
                  onClick={() => onRefresh(card)}
                >
                  {isEn ? 'Load data' : '加载报表'}
                </button>
              </div>
            ) : null}
          </div>
        )}
        {error && !isDegraded ? (
          <p className="wb-report-inline-error" role="alert">{error}</p>
        ) : null}
      </div>

      {/* Band 4: hairline-separated quiet footer action strip (compact 4-col cards fold secondary actions into overflow menu) */}
      <footer className={`wb-report-stage-card-foot${isCompactSpan ? ' is-compact' : ''}`}>
        <button
          type="button"
          className="wb-report-foot-btn"
          data-report-card-focus={card.id}
          onClick={() => onFocus(card)}
        >
          {isCompactSpan ? (isEn ? 'Focus' : '聚焦') : (isEn ? 'Focus' : '聚焦展开')}
        </button>
        <button
          type="button"
          className={`wb-report-foot-btn${cited ? ' is-active' : ''}`}
          data-report-card-cite={card.id}
          aria-pressed={cited}
          onClick={() => onCite(card)}
        >
          {cited
            ? (isEn ? 'Cited' : '已引用')
            : isCompactSpan
              ? (isEn ? 'Cite' : '引用')
              : (isEn ? 'Cite in chat' : '引用到右侧')}
        </button>
        {isCompactSpan ? (
          <details className="wb-report-card-overflow" data-report-card-more={card.id}>
            <summary
              className="wb-report-foot-btn wb-report-foot-more"
              aria-label={isEn ? 'More card actions' : '更多卡片操作'}
            >
              ⋯
            </summary>
            <div className="wb-report-card-overflow-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                className={`wb-report-overflow-item${pinned ? ' is-active' : ''}`}
                data-report-card-pin={card.id}
                aria-pressed={pinned}
                onClick={() => onTogglePin(card)}
              >
                {pinned ? (isEn ? 'Unpin' : '取消置顶') : (isEn ? 'Pin' : '置顶')}
              </button>
              <button
                type="button"
                role="menuitem"
                className={`wb-report-overflow-item${sentCanvasNodeId ? ' is-active' : ''}`}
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
                {sentCanvasNodeId
                  ? (isEn ? 'On Canvas · View' : '已在画布 · 查看')
                  : (isEn ? 'Send to Canvas' : '发送到画布')}
              </button>
              {card.kind === 'workspace_progress' && onViewInCanvas ? (
                <button
                  type="button"
                  role="menuitem"
                  className="wb-report-overflow-item"
                  data-report-card-view-canvas={card.id}
                  onClick={onViewInCanvas}
                >
                  {isEn ? 'View on Canvas' : '在画布查看'}
                </button>
              ) : null}
            </div>
          </details>
        ) : (
          <>
            <button
              type="button"
              className={`wb-report-foot-btn${pinned ? ' is-active' : ''}`}
              data-report-card-pin={card.id}
              aria-pressed={pinned}
              onClick={() => onTogglePin(card)}
            >
              {pinned
                ? (isEn ? 'Unpin' : '取消置顶')
                : (isEn ? 'Pin' : '置顶')}
            </button>
            <button
              type="button"
              className={`wb-report-foot-btn${sentCanvasNodeId ? ' is-active' : ''}`}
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
              {sentCanvasNodeId
                ? (isEn ? 'On Canvas · View' : '已在画布 · 查看')
                : (isEn ? 'Send to Canvas' : '发送到画布')}
            </button>
            {card.kind === 'workspace_progress' && onViewInCanvas ? (
              <button
                type="button"
                className="wb-report-foot-btn wb-report-foot-btn--accent"
                data-report-card-view-canvas={card.id}
                onClick={onViewInCanvas}
              >
                {isEn ? 'View on Canvas' : '在画布查看'}
              </button>
            ) : null}
          </>
        )}
      </footer>
    </article>
  );
}
