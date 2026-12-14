import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { z } from 'zod';
import {
  isWorkspaceDataBinding,
  type PhytoryUiWorkspaceDataBinding,
} from '../../../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import type { WorkbenchLocale } from '../settings.ts';
import type { WorkspaceDataSliceResult } from '../workspace-reports-client.ts';
import { GenMediaCompareWidget, mediaComparePropsSchema } from './MediaCompareBlock.tsx';
import { GenSpecChartWidget, specChartPropsSchema, toFiniteChartNumber } from './SpecChartBlock.tsx';
import { GenViewport3DWidget, viewport3dPropsSchema } from './Viewport3DBlock.tsx';
import {
  applyLocalStateIntent,
  createBlockCatalog,
  defineBlockSpec,
  evaluateSurface,
} from './evaluator.ts';
import type {
  BlockCatalog,
  BlockSpec,
  EvaluatedSurfaceNode,
  GenerativeContainerSurface,
  GenerativeSurfaceSource,
  PhytoryUiStateBinding,
  SurfaceEnv,
  SurfaceIntent,
} from './types.ts';
import {
  WorkspaceDataStatusFallback,
  useWorkspaceDataBinding,
  workspaceDataBindingSchema,
} from './workspace-data.tsx';

// ---------------------------------------------------------------------------
// Zod Schemas for the 15 MIT Base Exploratory Blocks
// ---------------------------------------------------------------------------

const childIdsSchema = z.array(z.string().min(1)).max(32);
const toneSchema = z.enum(['neutral', 'ok', 'warn', 'danger']).optional();

const stateBindingSchema = z.object({
  stateKey: z.string().regex(/^\$[A-Za-z_][A-Za-z0-9_]{0,63}$/),
  value: z.unknown(),
});

const surfaceIntentSchema: z.ZodType<SurfaceIntent> = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('local_state'),
    op: z.enum(['set', 'reset']),
    key: z.string(),
    value: z.unknown().optional(),
  }),
  z.object({
    type: z.literal('stage_action'),
    actionName: z.string().min(1),
    params: z.record(z.unknown()),
  }),
  z.object({
    type: z.literal('cite_entity'),
    entity: z.object({
      key: z.string().min(1),
      value: z.string().min(1),
      label: z.string().optional(),
    }),
  }),
  z.object({
    type: z.literal('prefill_followup'),
    prompt: z.string().min(1),
    label: z.string().optional(),
    downgradedFrom: z.literal('ToAssistant').optional(),
  }),
  z.object({
    type: z.literal('locate_source'),
    ref: z.string().min(1),
    kind: z.enum(['node', 'evidence', 'file']),
  }),
]);

const optionItemSchema = z.union([
  z.string().min(1),
  z.number().finite(),
  z.object({
    value: z.union([z.string(), z.number().finite()]),
    label: z.string().min(1),
  }),
]);

function normalizeOptions(
  raw: ReadonlyArray<string | number | { value: string | number; label: string }>,
): Array<{ value: string; label: string }> {
  return raw.map((opt) => {
    if (typeof opt === 'string' || typeof opt === 'number') {
      const s = String(opt);
      return { value: s, label: s };
    }
    return { value: String(opt.value), label: opt.label };
  });
}

function formatScalar(val: unknown): string {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'number') {
    return Number.isInteger(val) ? String(val) : Number(val.toFixed(4)).toString();
  }
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'string') return val;
  return JSON.stringify(val);
}

// ---------------------------------------------------------------------------
// Modern Web Guidance Compliant Interactive Widgets (Tabs, DataTable, Controls)
// ---------------------------------------------------------------------------

function GenTabsWidget({
  tabNodes,
  binding,
  ariaLabel,
  locale,
  dispatch,
  renderChildren,
}: {
  tabNodes: ReadonlyArray<{ id: string; label: string; children: readonly string[] }>;
  binding?: PhytoryUiStateBinding | null;
  ariaLabel?: string;
  locale: WorkbenchLocale;
  dispatch: (intent: SurfaceIntent) => void;
  renderChildren: (ids: readonly string[]) => ReactNode;
}) {
  const baseId = useId();
  const [fallbackActiveId, setFallbackActiveId] = useState<string>(() => tabNodes[0]?.id ?? '');
  const tabRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const panelRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());

  const boundVal = binding?.value !== undefined && binding?.value !== null
    ? String(binding.value)
    : undefined;
  const activeTabId = (boundVal && tabNodes.some((t) => t.id === boundVal))
    ? boundVal
    : (tabNodes.some((t) => t.id === fallbackActiveId) ? fallbackActiveId : (tabNodes[0]?.id ?? ''));

  const selectTab = useCallback(
    (nextId: string, focusButton = false) => {
      if (binding?.stateKey) {
        dispatch({ type: 'local_state', op: 'set', key: binding.stateKey, value: nextId });
      } else {
        setFallbackActiveId(nextId);
      }
      const btn = tabRefs.current.get(nextId);
      if (btn) {
        if (focusButton) btn.focus();
        if (typeof btn.scrollIntoView === 'function') {
          btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      }
    },
    [binding?.stateKey, dispatch],
  );

  // Sync `hidden="until-found"` and `beforematch` so inactive panels stay findable in browser Find-in-Page
  useEffect(() => {
    const cleanups: Array<() => void> = [];
    for (const tab of tabNodes) {
      const panel = panelRefs.current.get(tab.id);
      if (!panel) continue;
      if (tab.id === activeTabId) {
        panel.removeAttribute('hidden');
      } else {
        panel.setAttribute('hidden', 'until-found');
      }
      const onBeforeMatch = () => selectTab(tab.id, false);
      panel.addEventListener('beforematch', onBeforeMatch);
      cleanups.push(() => panel.removeEventListener('beforematch', onBeforeMatch));
    }
    return () => {
      for (const fn of cleanups) fn();
    };
  }, [activeTabId, selectTab, tabNodes]);

  if (tabNodes.length === 0) return null;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = tabNodes.findIndex((t) => t.id === activeTabId);
    if (currentIndex < 0) return;
    let nextIndex = -1;
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % tabNodes.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + tabNodes.length) % tabNodes.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = tabNodes.length - 1;
    }
    if (nextIndex >= 0) {
      event.preventDefault();
      selectTab(tabNodes[nextIndex].id, true);
    }
  };

  return (
    <div className="wb-gen-tabs" data-gen-block="Tabs">
      <div
        className="wb-gen-tablist nodrag nopan"
        role="tablist"
        aria-label={ariaLabel || (locale === 'en' ? 'Exploration views' : '探索视图切换')}
        onKeyDown={handleKeyDown}
        {...({ focusgroup: 'tablist nomemory' } as Record<string, unknown>)}
      >
        {tabNodes.map((tab) => {
          const isSelected = tab.id === activeTabId;
          const tabDomId = `${baseId}-tab-${tab.id}`;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current.set(tab.id, el);
              }}
              id={tabDomId}
              type="button"
              role="tab"
              className="wb-gen-tab"
              aria-selected={isSelected}
              tabIndex={isSelected ? 0 : -1}
              data-gen-tab={tab.id}
              onClick={(event) => {
                event.stopPropagation();
                selectTab(tab.id, false);
              }}
              {...(isSelected ? ({ focusgroupstart: '' } as Record<string, unknown>) : {})}
            >
              <span className="wb-gen-tab-label">{tab.label}</span>
            </button>
          );
        })}
      </div>
      <div className="wb-gen-tabpanels">
        {tabNodes.map((tab) => {
          const isSelected = tab.id === activeTabId;
          const tabDomId = `${baseId}-tab-${tab.id}`;
          return (
            <div
              key={tab.id}
              ref={(el) => {
                panelRefs.current.set(tab.id, el);
              }}
              role="tabpanel"
              aria-labelledby={tabDomId}
              className="wb-gen-tabpanel"
              tabIndex={isSelected ? 0 : undefined}
              hidden={isSelected ? undefined : true}
              data-gen-tabpanel={tab.id}
            >
              <div className="wb-gen-tabpanel-inner">
                {renderChildren(tab.children)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function GenDataTableWidget<TContext = unknown>({
  columns,
  rowsOrBinding,
  caption,
  filterValue,
  filterColumn,
  env,
}: {
  columns: readonly string[];
  rowsOrBinding:
    | ReadonlyArray<Record<string, unknown> | readonly unknown[]>
    | PhytoryUiWorkspaceDataBinding;
  caption?: string;
  filterValue?: unknown;
  filterColumn?: string;
  env: SurfaceEnv<TContext>;
}) {
  const locale = env.locale;
  const captionId = useId();
  const binding = isWorkspaceDataBinding(rowsOrBinding) ? rowsOrBinding : null;
  const dataState = useWorkspaceDataBinding(binding, env);

  const effectiveColumns = useMemo<readonly string[]>(() => {
    if (columns.length > 0) return columns;
    if (dataState.status === 'ready') return dataState.slice.columns;
    return columns;
  }, [columns, dataState]);

  const rows: ReadonlyArray<Record<string, unknown> | readonly unknown[]> = useMemo(() => {
    if (dataState.status === 'ready') return dataState.slice.rows;
    if (Array.isArray(rowsOrBinding)) return rowsOrBinding;
    return [];
  }, [dataState, rowsOrBinding]);

  const normalizedRows = useMemo(() => {
    const activeFilter = filterValue !== undefined && filterValue !== null && String(filterValue) !== '' && String(filterValue).toLowerCase() !== 'all'
      ? String(filterValue)
      : null;
    const filterColIndex = filterColumn ? effectiveColumns.indexOf(filterColumn) : -1;

    const filtered = rows.filter((row) => {
      if (!activeFilter) return true;
      if (Array.isArray(row)) {
        if (filterColIndex >= 0) {
          return String(row[filterColIndex] ?? '') === activeFilter;
        }
        return row.some((cell) => String(cell ?? '') === activeFilter);
      }
      const rec = row as Record<string, unknown>;
      if (filterColumn && Object.prototype.hasOwnProperty.call(rec, filterColumn)) {
        return String(rec[filterColumn] ?? '') === activeFilter;
      }
      return Object.values(rec).some((cell) => String(cell ?? '') === activeFilter);
    });

    return filtered.slice(0, 200).map((row) => {
      if (Array.isArray(row)) {
        return effectiveColumns.map((_, idx) => row[idx]);
      }
      const rec = row as Record<string, unknown>;
      return effectiveColumns.map((col) => rec[col]);
    });
  }, [effectiveColumns, filterColumn, filterValue, rows]);

  const tableCssVars = useMemo(() => {
    const vars: Record<string, string> = {};
    effectiveColumns.forEach((col, idx) => {
      vars[`--wb-gen-col-${idx + 1}`] = JSON.stringify(col);
    });
    return vars as CSSProperties;
  }, [effectiveColumns]);

  if (dataState.status !== 'inline' && dataState.status !== 'ready') {
    return (
      <WorkspaceDataStatusFallback
        state={dataState}
        blockName="DataTable"
        locale={locale}
      />
    );
  }

  const effectiveCaption = caption || (locale === 'en' ? 'Exploratory data table' : '探索数据表');
  const sliceMeta = dataState.status === 'ready' ? dataState.slice : null;

  return (
    <div
      tabIndex={0}
      role="region"
      aria-labelledby={captionId}
      className="wb-gen-table-wrap nodrag nopan nowheel"
      data-gen-block="DataTable"
    >
      <table className="wb-gen-table" style={tableCssVars}>
        <caption id={captionId} className="wb-gen-table-caption">
          {effectiveCaption}
          {sliceMeta ? (
            <span className="wb-gen-table-slice-meta" data-gen-table-total-rows={sliceMeta.totalRows}>
              {locale === 'en'
                ? ` · ${normalizedRows.length} / ${sliceMeta.totalRows} rows${sliceMeta.truncated ? ' (read-only slice)' : ''}`
                : ` · 已加载 ${normalizedRows.length} / ${sliceMeta.totalRows} 行${sliceMeta.truncated ? '（只读切片）' : ''}`}
            </span>
          ) : null}
        </caption>
        <thead>
          <tr>
            {effectiveColumns.map((col, idx) => (
              <th key={`${col}-${idx}`} scope="col">
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {normalizedRows.length === 0 ? (
            <tr>
              <td colSpan={Math.max(1, effectiveColumns.length)} className="wb-gen-table-empty">
                {locale === 'en' ? 'No matching rows under current filter.' : '当前筛选条件下无匹配记录。'}
              </td>
            </tr>
          ) : (
            normalizedRows.map((cells, rIdx) => (
              <tr key={rIdx}>
                {cells.map((cell, cIdx) => {
                  const isNumeric = typeof cell === 'number';
                  if (cIdx === 0) {
                    return (
                      <th key={cIdx} scope="row" className={isNumeric ? 'is-num' : undefined}>
                        {formatScalar(cell)}
                      </th>
                    );
                  }
                  return (
                    <td
                      key={cIdx}
                      data-col-label={effectiveColumns[cIdx]}
                      className={isNumeric ? 'is-num' : undefined}
                    >
                      {formatScalar(cell)}
                    </td>
                  );
                })}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

function GenFilterSelectWidget({
  label,
  binding,
  options,
  dispatch,
}: {
  label: string;
  binding: PhytoryUiStateBinding;
  options: ReadonlyArray<string | number | { value: string | number; label: string }>;
  dispatch: (intent: SurfaceIntent) => void;
}) {
  const selectId = useId();
  const normalized = normalizeOptions(options);
  const current = binding.value !== undefined && binding.value !== null ? String(binding.value) : (normalized[0]?.value ?? '');

  return (
    <div className="wb-gen-control nodrag nopan" data-gen-block="FilterSelect">
      <label htmlFor={selectId} className="wb-gen-control-label">
        {label}
      </label>
      <select
        id={selectId}
        className="wb-gen-select"
        value={current}
        data-gen-filter-select={binding.stateKey}
        onChange={(event) => {
          event.stopPropagation();
          dispatch({
            type: 'local_state',
            op: 'set',
            key: binding.stateKey,
            value: event.target.value,
          });
        }}
      >
        {normalized.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function GenToggleGroupWidget({
  label,
  binding,
  options,
  dispatch,
}: {
  label: string;
  binding: PhytoryUiStateBinding;
  options: ReadonlyArray<string | number | { value: string | number; label: string }>;
  dispatch: (intent: SurfaceIntent) => void;
}) {
  const labelId = useId();
  const normalized = normalizeOptions(options);
  const current = binding.value !== undefined && binding.value !== null ? String(binding.value) : (normalized[0]?.value ?? '');

  return (
    <div className="wb-gen-control nodrag nopan" role="group" aria-labelledby={labelId} data-gen-block="ToggleGroup">
      <span id={labelId} className="wb-gen-control-label">
        {label}
      </span>
      <div className="wb-gen-toggle-pills">
        {normalized.map((opt) => {
          const active = opt.value === current;
          return (
            <button
              key={opt.value}
              type="button"
              className={`wb-gen-toggle-btn${active ? ' is-active' : ''}`}
              aria-pressed={active}
              data-gen-toggle-option={`${binding.stateKey}:${opt.value}`}
              onClick={(event) => {
                event.stopPropagation();
                dispatch({
                  type: 'local_state',
                  op: 'set',
                  key: binding.stateKey,
                  value: opt.value,
                });
              }}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function GenSimpleChartWidget<TContext = unknown>({
  chartType,
  dataOrBinding,
  xKey,
  yKey,
  title,
  env,
}: {
  chartType: 'bar' | 'line' | 'point';
  dataOrBinding: ReadonlyArray<Record<string, unknown>> | PhytoryUiWorkspaceDataBinding;
  xKey: string;
  yKey: string;
  title?: string;
  env: SurfaceEnv<TContext>;
}) {
  const locale = env.locale;
  const binding = isWorkspaceDataBinding(dataOrBinding) ? dataOrBinding : null;
  const dataState = useWorkspaceDataBinding(binding, env);
  const data: ReadonlyArray<Record<string, unknown>> = useMemo(() => {
    if (dataState.status === 'ready') return dataState.slice.rows;
    if (Array.isArray(dataOrBinding)) return dataOrBinding;
    return [];
  }, [dataOrBinding, dataState]);

  const points = useMemo(() => {
    const out: Array<{ xLabel: string; y: number }> = [];
    for (const row of data.slice(0, 48)) {
      const yVal = toFiniteChartNumber(row[yKey]);
      if (yVal === null) continue;
      out.push({ xLabel: formatScalar(row[xKey]), y: yVal });
    }
    return out;
  }, [data, xKey, yKey]);

  if (dataState.status !== 'inline' && dataState.status !== 'ready') {
    return (
      <WorkspaceDataStatusFallback
        state={dataState}
        blockName="SimpleChart"
        locale={locale}
      />
    );
  }

  const captionText = title || `${yKey} vs ${xKey}`;
  if (points.length === 0) {
    return (
      <div className="wb-gen-callout wb-gen-callout--note" data-gen-block="SimpleChart">
        <span>{locale === 'en' ? 'No numeric series points to plot.' : '暂无可绘制的数值序列点。'}</span>
      </div>
    );
  }

  const ys = points.map((p) => p.y);
  const minY = Math.min(0, ...ys);
  const maxY = Math.max(...ys, minY + 1e-6);
  const spanY = maxY - minY || 1;
  const width = 360;
  const height = 148;
  const padL = 36;
  const padR = 14;
  const padT = 14;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const toY = (v: number) => padT + plotH - ((v - minY) / spanY) * plotH;
  const zeroY = toY(0);

  return (
    <figure className="wb-gen-chart" data-gen-block="SimpleChart" data-gen-chart-type={chartType}>
      <figcaption className="wb-gen-chart-title">{captionText}</figcaption>
      <svg
        role="img"
        aria-label={captionText}
        viewBox={`0 0 ${width} ${height}`}
        className="wb-gen-chart-svg"
      >
        <line
          x1={padL}
          y1={zeroY}
          x2={width - padR}
          y2={zeroY}
          stroke="var(--wb-line-strong)"
          strokeWidth="1"
        />
        {chartType === 'bar'
          ? points.map((pt, idx) => {
              const slotW = plotW / points.length;
              const barW = Math.max(6, Math.min(28, slotW * 0.64));
              const x = padL + idx * slotW + (slotW - barW) / 2;
              const y = toY(Math.max(0, pt.y));
              const barH = Math.max(2, Math.abs(toY(pt.y) - zeroY));
              return (
                <g key={`${pt.xLabel}-${idx}`}>
                  <rect
                    x={x}
                    y={pt.y >= 0 ? y : zeroY}
                    width={barW}
                    height={barH}
                    rx="2"
                    fill="var(--wb-accent)"
                  />
                  {points.length <= 10 ? (
                    <text
                      x={x + barW / 2}
                      y={height - 8}
                      textAnchor="middle"
                      fontSize="10"
                      fill="var(--wb-ink-muted)"
                    >
                      {pt.xLabel.slice(0, 8)}
                    </text>
                  ) : null}
                </g>
              );
            })
          : null}
        {chartType === 'line' && points.length > 1 ? (
          <polyline
            fill="none"
            stroke="var(--wb-accent)"
            strokeWidth="2"
            points={points
              .map((pt, idx) => {
                const x = padL + (idx / Math.max(1, points.length - 1)) * plotW;
                return `${x.toFixed(1)},${toY(pt.y).toFixed(1)}`;
              })
              .join(' ')}
          />
        ) : null}
        {(chartType === 'line' || chartType === 'point')
          ? points.map((pt, idx) => {
              const x = points.length === 1
                ? padL + plotW / 2
                : padL + (idx / Math.max(1, points.length - 1)) * plotW;
              return (
                <circle
                  key={`${pt.xLabel}-${idx}`}
                  cx={x}
                  cy={toY(pt.y)}
                  r="3.5"
                  fill="var(--wb-accent)"
                />
              );
            })
          : null}
        <text x={4} y={padT + 8} fontSize="10" fill="var(--wb-ink-muted)">
          {formatScalar(maxY)}
        </text>
        <text x={4} y={padT + plotH} fontSize="10" fill="var(--wb-ink-muted)">
          {formatScalar(minY)}
        </text>
      </svg>
    </figure>
  );
}

// ---------------------------------------------------------------------------
// Default MIT Domain-Neutral Exploratory Block Catalog
// ---------------------------------------------------------------------------

export function createExplorationCatalog<TContext = unknown>(
  extraSpecs: readonly BlockSpec<any, TContext>[] = [],
): BlockCatalog<TContext> {
  const baseSpecs = [
    defineBlockSpec({
      name: 'Stack',
      positionalArgs: ['children', 'direction', 'gap'],
      minArgs: 1,
      maxArgs: 3,
      childArgIndices: [0],
      promptDescription: 'Stack([child1, child2, ...], direction?: "column"|"row", gap?: "sm"|"md"|"lg")',
      schema: z.object({
        children: childIdsSchema,
        direction: z.enum(['column', 'row']).optional(),
        gap: z.enum(['sm', 'md', 'lg']).optional(),
      }),
      render: ({ props, renderChildren }) => (
        <div
          className={`wb-gen-stack wb-gen-stack--${props.direction ?? 'column'} wb-gen-stack--gap-${props.gap ?? 'md'}`}
          data-gen-block="Stack"
        >
          {renderChildren(props.children)}
        </div>
      ),
    }),

    defineBlockSpec({
      name: 'Grid',
      positionalArgs: ['children', 'columns'],
      minArgs: 1,
      maxArgs: 2,
      childArgIndices: [0],
      promptDescription: 'Grid([child1, child2, ...], columns?: 1|2|3|4)',
      schema: z.object({
        children: childIdsSchema,
        columns: z.number().int().min(1).max(4).optional(),
      }),
      render: ({ props, renderChildren }) => (
        <div
          className={`wb-gen-grid wb-gen-grid--cols-${props.columns ?? 2}`}
          data-gen-block="Grid"
        >
          {renderChildren(props.children)}
        </div>
      ),
    }),

    defineBlockSpec({
      name: 'TabItem',
      positionalArgs: ['id', 'label', 'content'],
      minArgs: 3,
      maxArgs: 3,
      childArgIndices: [2],
      promptDescription: 'TabItem(id: string, label: string, contentNodeOrArray)',
      schema: z.object({
        id: z.string().min(1).max(64),
        label: z.string().min(1).max(120),
        content: childIdsSchema,
      }),
      render: ({ props, renderChildren }) => <>{renderChildren(props.content)}</>,
    }),

    defineBlockSpec({
      name: 'Tabs',
      positionalArgs: ['tabs', 'stateVar', 'ariaLabel'],
      minArgs: 1,
      maxArgs: 3,
      childArgIndices: [0],
      stateVarArgIndices: [1],
      promptDescription: 'Tabs([tabItem1, tabItem2, ...], $activeTab?, ariaLabel?: string)',
      schema: z.object({
        tabs: childIdsSchema,
        stateVar: stateBindingSchema.nullable().optional(),
        ariaLabel: z.string().max(120).optional(),
      }),
      render: ({ props, env, dispatch, renderChildren, getNode }) => {
        const resolvedTabs = props.tabs
          .map((childId) => {
            const node = getNode(childId);
            if (!node || node.blockName !== 'TabItem') return null;
            const tabProps = node.props as { id: string; label: string; content: readonly string[] };
            return {
              id: tabProps.id,
              label: tabProps.label,
              children: tabProps.content,
            };
          })
          .filter((item): item is NonNullable<typeof item> => item !== null);

        return (
          <GenTabsWidget
            tabNodes={resolvedTabs}
            binding={props.stateVar}
            ariaLabel={props.ariaLabel}
            locale={env.locale}
            dispatch={dispatch}
            renderChildren={renderChildren}
          />
        );
      },
    }),

    defineBlockSpec({
      name: 'KpiStrip',
      positionalArgs: ['items', 'subtitle'],
      minArgs: 1,
      maxArgs: 2,
      promptDescription: 'KpiStrip([{ label, value, unit?, delta?, tone?: "neutral"|"ok"|"warn"|"danger" }], subtitle?: string)',
      schema: z.object({
        items: z
          .array(
            z.object({
              label: z.string().min(1).max(120),
              value: z.union([z.string(), z.number().finite()]),
              unit: z.string().max(32).optional(),
              delta: z.union([z.string(), z.number().finite()]).optional(),
              tone: toneSchema,
            }),
          )
          .min(1)
          .max(12),
        subtitle: z.string().max(200).optional(),
      }),
      render: ({ props }) => (
        <div className="wb-gen-kpi-strip" data-gen-block="KpiStrip">
          {props.subtitle ? <div className="wb-gen-subtitle">{props.subtitle}</div> : null}
          <div className="wb-gen-kpi-items">
            {props.items.map((item, idx) => (
              <div
                key={`${item.label}-${idx}`}
                className={`wb-gen-metric-card wb-gen-metric-card--${item.tone ?? 'neutral'}`}
              >
                <span className="wb-gen-metric-label">{item.label}</span>
                <div className="wb-gen-metric-value-row">
                  <strong className="wb-gen-metric-value">{formatScalar(item.value)}</strong>
                  {item.unit ? <span className="wb-gen-metric-unit">{item.unit}</span> : null}
                </div>
                {item.delta !== undefined ? (
                  <span className="wb-gen-metric-delta">{formatScalar(item.delta)}</span>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ),
    }),

    defineBlockSpec({
      name: 'Metric',
      positionalArgs: ['label', 'value', 'unit', 'delta', 'tone'],
      minArgs: 2,
      maxArgs: 5,
      promptDescription: 'Metric(label: string, value: string|number, unit?: string, delta?: string, tone?: "neutral"|"ok"|"warn"|"danger")',
      schema: z.object({
        label: z.string().min(1).max(120),
        value: z.union([z.string(), z.number().finite()]),
        unit: z.string().max(32).optional(),
        delta: z.union([z.string(), z.number().finite()]).optional(),
        tone: toneSchema,
      }),
      render: ({ props }) => (
        <div
          className={`wb-gen-metric-card wb-gen-metric-card--${props.tone ?? 'neutral'}`}
          data-gen-block="Metric"
        >
          <span className="wb-gen-metric-label">{props.label}</span>
          <div className="wb-gen-metric-value-row">
            <strong className="wb-gen-metric-value">{formatScalar(props.value)}</strong>
            {props.unit ? <span className="wb-gen-metric-unit">{props.unit}</span> : null}
          </div>
          {props.delta !== undefined ? (
            <span className="wb-gen-metric-delta">{formatScalar(props.delta)}</span>
          ) : null}
        </div>
      ),
    }),

    defineBlockSpec({
      name: 'DataTable',
      positionalArgs: ['columns', 'rows', 'caption', 'filterValue', 'filterColumn'],
      minArgs: 2,
      maxArgs: 5,
      promptDescription: 'DataTable(columns: string[], rows: (object|array)[]|WorkspaceData(pathOrIndex, options?), caption?: string, filterValue?: any, filterColumn?: string)',
      schema: z
        .object({
          columns: z.array(z.string().min(1).max(128)).max(32),
          rows: z.union([
            z.array(z.union([z.record(z.unknown()), z.array(z.unknown())])).max(500),
            workspaceDataBindingSchema,
          ]),
          caption: z.string().max(160).optional(),
          filterValue: z.unknown().optional(),
          filterColumn: z.string().max(128).optional(),
        })
        .superRefine((val, ctx) => {
          if (!isWorkspaceDataBinding(val.rows) && val.columns.length === 0) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['columns'],
              message: 'DataTable requires at least 1 column name when rows are inline',
            });
          }
        }),
      render: ({ props, env }) => (
        <GenDataTableWidget
          columns={props.columns}
          rowsOrBinding={props.rows}
          caption={props.caption}
          filterValue={props.filterValue}
          filterColumn={props.filterColumn}
          env={env}
        />
      ),
    }),

    defineBlockSpec({
      name: 'SimpleChart',
      positionalArgs: ['chartType', 'data', 'xKey', 'yKey', 'title'],
      minArgs: 4,
      maxArgs: 5,
      promptDescription: 'SimpleChart(chartType: "bar"|"line"|"point", data: object[]|WorkspaceData(pathOrIndex, options?), xKey: string, yKey: string, title?: string)',
      schema: z.object({
        chartType: z.enum(['bar', 'line', 'point']),
        data: z.union([z.array(z.record(z.unknown())).max(500), workspaceDataBindingSchema]),
        xKey: z.string().min(1).max(128),
        yKey: z.string().min(1).max(128),
        title: z.string().max(160).optional(),
      }),
      render: ({ props, env }) => (
        <GenSimpleChartWidget
          chartType={props.chartType}
          dataOrBinding={props.data}
          xKey={props.xKey}
          yKey={props.yKey}
          title={props.title}
          env={env}
        />
      ),
    }),

    defineBlockSpec({
      name: 'SpecChart',
      positionalArgs: ['spec', 'data', 'title'],
      minArgs: 1,
      maxArgs: 3,
      promptDescription: 'SpecChart(spec: { mark, encoding, regression?, layer?, facet?, transform?, title? }, data?: object[]|WorkspaceData(pathOrIndex, options?), title?: string)',
      schema: specChartPropsSchema,
      render: ({ props, env }) => <GenSpecChartWidget props={props} env={env} />,
    }),

    defineBlockSpec({
      name: 'RankedList',
      positionalArgs: ['items', 'maxItems', 'filterTag'],
      minArgs: 1,
      maxArgs: 3,
      promptDescription: 'RankedList([{ id?, label, score?, subtitle?, badge?, tag?, entityKey?, entityValue? }], maxItems?: number, filterTag?: string)',
      schema: z.object({
        items: z
          .array(
            z.object({
              id: z.union([z.string(), z.number().finite()]).optional(),
              label: z.string().min(1).max(160),
              score: z.number().finite().optional(),
              subtitle: z.string().max(200).optional(),
              badge: z.string().max(64).optional(),
              tag: z.string().max(64).optional(),
              entityKey: z.string().max(64).optional(),
              entityValue: z.union([z.string(), z.number().finite()]).optional(),
            }),
          )
          .max(200),
        maxItems: z.number().int().min(1).max(100).optional(),
        filterTag: z.string().max(64).nullable().optional(),
      }),
      render: ({ props, env, dispatch }) => {
        const tagFilter = props.filterTag && props.filterTag.toLowerCase() !== 'all'
          ? props.filterTag
          : null;
        const visible = props.items
          .filter((item) => !tagFilter || item.tag === tagFilter)
          .slice(0, props.maxItems ?? 20);

        return (
          <ol className="wb-gen-ranked-list nodrag nopan" data-gen-block="RankedList">
            {visible.map((item, idx) => {
              const canCite = !env.readOnly && item.entityKey && item.entityValue !== undefined;
              return (
                <li key={`${item.id ?? item.label}-${idx}`} className="wb-gen-ranked-item">
                  <div className="wb-gen-ranked-main">
                    <span className="wb-gen-ranked-rank">#{idx + 1}</span>
                    <strong>{item.label}</strong>
                    {item.badge ? <span className="wb-gen-badge">{item.badge}</span> : null}
                    {item.subtitle ? <small className="wb-gen-ranked-sub">{item.subtitle}</small> : null}
                  </div>
                  <div className="wb-gen-ranked-meta">
                    {item.score !== undefined ? (
                      <code className="wb-gen-ranked-score">{formatScalar(item.score)}</code>
                    ) : null}
                    {canCite ? (
                      <button
                        type="button"
                        className="wb-gen-mini-btn"
                        data-gen-cite-entity={`${item.entityKey}:${String(item.entityValue)}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          dispatch({
                            type: 'cite_entity',
                            entity: {
                              key: item.entityKey!,
                              value: String(item.entityValue!),
                              label: item.label,
                            },
                          });
                        }}
                      >
                        {env.locale === 'en' ? 'Cite' : '引用'}
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        );
      },
    }),

    defineBlockSpec({
      name: 'Callout',
      positionalArgs: ['tone', 'title', 'body'],
      minArgs: 2,
      maxArgs: 3,
      promptDescription: 'Callout(tone: "note"|"tip"|"important"|"warning"|"caution", title: string, body?: string)',
      schema: z.object({
        tone: z.enum(['note', 'tip', 'important', 'warning', 'caution']),
        title: z.string().min(1).max(200),
        body: z.string().max(4000).optional(),
      }),
      render: ({ props }) => (
        <div className={`wb-gen-callout wb-gen-callout--${props.tone}`} data-gen-block="Callout" data-gen-callout-tone={props.tone}>
          <strong className="wb-gen-callout-title">{props.title}</strong>
          {props.body ? <p className="wb-gen-callout-body">{props.body}</p> : null}
        </div>
      ),
    }),

    defineBlockSpec({
      name: 'BadgeRow',
      positionalArgs: ['badges'],
      minArgs: 1,
      maxArgs: 1,
      promptDescription: 'BadgeRow(badges: (string|{ label, tone? })[])',
      schema: z.object({
        badges: z
          .array(
            z.union([
              z.string().min(1).max(80),
              z.object({
                label: z.string().min(1).max(80),
                tone: toneSchema,
              }),
            ]),
          )
          .min(1)
          .max(24),
      }),
      render: ({ props }) => (
        <div className="wb-gen-badge-row" data-gen-block="BadgeRow">
          {props.badges.map((b, idx) => {
            const label = typeof b === 'string' ? b : b.label;
            const tone = typeof b === 'string' ? 'neutral' : (b.tone ?? 'neutral');
            return (
              <span key={`${label}-${idx}`} className={`wb-gen-badge wb-gen-badge--${tone}`}>
                {label}
              </span>
            );
          })}
        </div>
      ),
    }),

    defineBlockSpec({
      name: 'KeyValueList',
      positionalArgs: ['items', 'title'],
      minArgs: 1,
      maxArgs: 2,
      promptDescription: 'KeyValueList([{ label, value }], title?: string)',
      schema: z.object({
        items: z
          .array(
            z.object({
              label: z.string().min(1).max(120),
              value: z.unknown(),
            }),
          )
          .min(1)
          .max(32),
        title: z.string().max(160).optional(),
      }),
      render: ({ props }) => (
        <div className="wb-gen-kv-card" data-gen-block="KeyValueList">
          {props.title ? <div className="wb-gen-subtitle">{props.title}</div> : null}
          <dl className="wb-gen-kv-list">
            {props.items.map((item, idx) => (
              <div key={`${item.label}-${idx}`} className="wb-gen-kv-row">
                <dt>{item.label}</dt>
                <dd>{formatScalar(item.value)}</dd>
              </div>
            ))}
          </dl>
        </div>
      ),
    }),

    defineBlockSpec({
      name: 'FilterSelect',
      positionalArgs: ['label', 'stateVar', 'options'],
      minArgs: 3,
      maxArgs: 3,
      stateVarArgIndices: [1],
      promptDescription: 'FilterSelect(label: string, $stateVar, options: (string|{ value, label })[])',
      schema: z.object({
        label: z.string().min(1).max(120),
        stateVar: stateBindingSchema,
        options: z.array(optionItemSchema).min(1).max(50),
      }),
      render: ({ props, dispatch }) => (
        <GenFilterSelectWidget
          label={props.label}
          binding={props.stateVar}
          options={props.options}
          dispatch={dispatch}
        />
      ),
    }),

    defineBlockSpec({
      name: 'ToggleGroup',
      positionalArgs: ['label', 'stateVar', 'options'],
      minArgs: 3,
      maxArgs: 3,
      stateVarArgIndices: [1],
      promptDescription: 'ToggleGroup(label: string, $stateVar, options: (string|{ value, label })[])',
      schema: z.object({
        label: z.string().min(1).max(120),
        stateVar: stateBindingSchema,
        options: z.array(optionItemSchema).min(1).max(16),
      }),
      render: ({ props, dispatch }) => (
        <GenToggleGroupWidget
          label={props.label}
          binding={props.stateVar}
          options={props.options}
          dispatch={dispatch}
        />
      ),
    }),

    defineBlockSpec({
      name: 'ActionButton',
      positionalArgs: ['label', 'action', 'tone'],
      minArgs: 2,
      maxArgs: 3,
      actionArgIndices: [1],
      promptDescription: 'ActionButton(label: string, action: @Set|@Reset|@StageAction|@CiteEntity|@PrefillFollowup|Action([...]), tone?: "primary"|"neutral")',
      schema: z.object({
        label: z.string().min(1).max(120),
        action: z.array(surfaceIntentSchema).min(1).max(4),
        tone: z.enum(['primary', 'neutral']).optional(),
      }),
      render: ({ props, env, dispatch }) => {
        const hasBlockedIntent = props.action.some((act) => {
          if (act.type === 'local_state') return false;
          if (env.canDispatchIntent) return !env.canDispatchIntent(act);
          return env.readOnly;
        });
        const disabled = env.isStreaming || hasBlockedIntent;
        return (
          <button
            type="button"
            disabled={disabled}
            className={`wb-gen-action-btn wb-gen-action-btn--${props.tone ?? 'neutral'} nodrag nopan`}
            data-gen-block="ActionButton"
            onClick={(event) => {
              event.stopPropagation();
              if (disabled) return;
              for (const act of props.action) {
                dispatch(act);
              }
            }}
          >
            {props.label}
          </button>
        );
      },
    }),

    defineBlockSpec({
      name: 'Viewport3D',
      positionalArgs: ['assetPath', 'title', 'options'],
      minArgs: 1,
      maxArgs: 3,
      promptDescription:
        'Viewport3D(assetPath: string, title?: string, options?: { format?: "glb"|"gltf"|"obj"|"stl", caption?: string, cameraPreset?: "iso"|"front"|"top"|"side" })',
      schema: viewport3dPropsSchema,
      render: ({ props, env }) => (
        <GenViewport3DWidget
          props={props}
          env={env}
          locale={env.locale}
        />
      ),
    }),

    defineBlockSpec({
      name: 'MediaCompare',
      positionalArgs: ['beforePath', 'afterPath', 'beforeLabel', 'afterLabel', 'caption', 'defaultMode'],
      minArgs: 2,
      maxArgs: 6,
      promptDescription:
        'MediaCompare(beforePath: string, afterPath: string, beforeLabel?: string, afterLabel?: string, caption?: string, defaultMode?: "split"|"side-by-side")',
      schema: mediaComparePropsSchema,
      render: ({ props, env }) => (
        <GenMediaCompareWidget
          props={props}
          env={env}
          locale={env.locale}
        />
      ),
    }),
  ];

  return createBlockCatalog<TContext>('urn:phytory:generative-surface:1', [
    ...baseSpecs,
    ...extraSpecs,
  ]);
}

export const DEFAULT_EXPLORATION_CATALOG = createExplorationCatalog();

// ---------------------------------------------------------------------------
// Deep React Renderer Entry Point (`<GenerativeSurface />`)
// ---------------------------------------------------------------------------

export interface GenerativeSurfaceProps<TContext = unknown> {
  source: GenerativeSurfaceSource;
  catalog?: BlockCatalog<TContext>;
  locale?: WorkbenchLocale;
  readOnly?: boolean;
  workspaceId?: string | null;
  containerSurface?: GenerativeContainerSurface;
  workspaceDataSlices?: Readonly<Record<string, WorkspaceDataSliceResult>>;
  loadWorkspaceDataSlice?: (
    binding: PhytoryUiWorkspaceDataBinding,
    workspaceId: string,
    signal?: AbortSignal,
  ) => Promise<WorkspaceDataSliceResult>;
  canDispatchIntent?: (intent: Exclude<SurfaceIntent, { type: 'local_state' }>) => boolean;
  hostContext?: TContext;
  maxBlocks?: number;
  fallback: (diagnostics: readonly string[]) => ReactNode;
  onIntent?: (intent: Exclude<SurfaceIntent, { type: 'local_state' }>) => void;
}

export function GenerativeSurface<TContext = unknown>({
  source,
  catalog = DEFAULT_EXPLORATION_CATALOG as BlockCatalog<TContext>,
  locale = 'zh',
  readOnly = false,
  workspaceId = null,
  containerSurface,
  workspaceDataSlices,
  loadWorkspaceDataSlice,
  canDispatchIntent,
  hostContext,
  maxBlocks,
  fallback,
  onIntent,
}: GenerativeSurfaceProps<TContext>): ReactNode {
  const sourceResetKey = source.kind === 'phytory-ui'
    ? 'phytory-ui'
    : `structured:${source.blocks.map((b) => b.id).join(',')}`;

  const [stateSnapshot, setStateSnapshot] = useState<{
    key: string;
    overrides: Record<string, unknown>;
  }>({ key: sourceResetKey, overrides: {} });

  const activeOverrides = useMemo(
    () => (stateSnapshot.key === sourceResetKey ? stateSnapshot.overrides : {}),
    [sourceResetKey, stateSnapshot.key, stateSnapshot.overrides],
  );

  const evaluation = useMemo(
    () =>
      evaluateSurface(source, catalog, {
        stateOverrides: activeOverrides,
        maxBlocks,
      }),
    [activeOverrides, catalog, maxBlocks, source],
  );

  const handleDispatch = useCallback(
    (intent: SurfaceIntent) => {
      if (intent.type === 'local_state') {
        setStateSnapshot((prev) => {
          const base = prev.key === sourceResetKey ? prev.overrides : {};
          return {
            key: sourceResetKey,
            overrides: applyLocalStateIntent(base, evaluation.initialState, intent),
          };
        });
        return;
      }
      if (canDispatchIntent ? !canDispatchIntent(intent) : readOnly) return;
      onIntent?.(intent);
    },
    [canDispatchIntent, evaluation.initialState, onIntent, readOnly, sourceResetKey],
  );

  if (evaluation.status === 'failed') {
    return <>{fallback(evaluation.diagnostics)}</>;
  }

  const env: SurfaceEnv<TContext> = {
    locale,
    readOnly,
    isStreaming: evaluation.status === 'streaming',
    workspaceId,
    containerSurface,
    workspaceDataSlices,
    loadWorkspaceDataSlice,
    canDispatchIntent,
    hostContext,
  };

  const unresolvedSet = new Set(evaluation.unresolvedRefs);
  const visited = new Set<string>();

  const renderNodeById = (id: string): ReactNode => {
    if (visited.has(id)) return null;
    const node: EvaluatedSurfaceNode | undefined = evaluation.nodes.get(id);
    if (!node) {
      if (evaluation.status === 'streaming' && unresolvedSet.has(id)) {
        return (
          <div
            key={`skel-${id}`}
            className="wb-gen-skeleton"
            data-gen-skeleton={id}
            aria-hidden="true"
          />
        );
      }
      return null;
    }
    const spec = catalog.get(node.blockName);
    if (!spec) return null;
    visited.add(id);
    try {
      return spec.render({
        nodeId: id,
        props: node.props,
        env,
        dispatch: handleDispatch,
        renderChildren: (childIds) =>
          childIds.map((childId) => <Fragment key={childId}>{renderNodeById(childId)}</Fragment>),
        getNode: (lookupId) => evaluation.nodes.get(lookupId),
      });
    } finally {
      visited.delete(id);
    }
  };

  if (evaluation.rootIds.length === 0) {
    if (evaluation.status === 'streaming') {
      return (
        <div
          className="wb-gen-surface wb-gen-surface--streaming"
          data-generative-surface="streaming"
          data-generative-adapter={evaluation.adapter}
        >
          <div className="wb-gen-skeleton wb-gen-skeleton--root" data-gen-skeleton="root" aria-hidden="true" />
        </div>
      );
    }
    return null;
  }

  return (
    <div
      className={`wb-gen-surface${evaluation.status === 'streaming' ? ' wb-gen-surface--streaming' : ''}`}
      data-generative-surface={evaluation.status}
      data-generative-adapter={evaluation.adapter}
    >
      {evaluation.rootIds.map((rootId) => (
        <Fragment key={rootId}>{renderNodeById(rootId)}</Fragment>
      ))}
    </div>
  );
}
