import { useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import {
  isWorkspaceDataBinding,
  validateWorkspaceDataBinding,
  type PhytoryUiWorkspaceDataBinding,
} from '../../../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import type { WorkbenchLocale } from '../settings.ts';
import {
  httpWorkspaceReportsTransport,
  type WorkspaceDataSliceResult,
} from '../workspace-reports-client.ts';
import type { SurfaceEnv } from './types.ts';

const MAX_CLIENT_DATA_SLICE_CACHE = 64;
const clientDataSliceCache = new Map<string, WorkspaceDataSliceResult>();
const inFlightDataSlices = new Map<string, Promise<WorkspaceDataSliceResult>>();

export function clearWorkspaceDataSliceCache(): void {
  clientDataSliceCache.clear();
  inFlightDataSlices.clear();
}

export const workspaceDataBindingSchema: z.ZodType<PhytoryUiWorkspaceDataBinding> = z.custom<PhytoryUiWorkspaceDataBinding>(
  (val) => {
    if (!isWorkspaceDataBinding(val)) return false;
    const rawSource = val.sourceKind === 'analysis_index'
      ? `analysis-index:${val.analysisIndexId ?? ''}`
      : (val.path ?? '');
    const checked = validateWorkspaceDataBinding(rawSource, {
      ...(val.columns ? { columns: [...val.columns] } : {}),
      limit: val.limit,
      offset: val.offset,
      ...(val.table ? { table: val.table } : {}),
      ...(val.filterColumn ? { filterColumn: val.filterColumn } : {}),
      ...(val.filterValue !== undefined ? { filterValue: val.filterValue } : {}),
      ...(val.recordsKey ? { recordsKey: val.recordsKey } : {}),
    });
    return checked.ok;
  },
  { message: 'Invalid read-only WorkspaceData binding' },
);

export function canonicalWorkspaceDataBindingKey(binding: PhytoryUiWorkspaceDataBinding): string {
  return JSON.stringify({
    k: binding.sourceKind,
    p: binding.path ?? null,
    idx: binding.analysisIndexId ?? null,
    tbl: binding.table ?? null,
    cols: binding.columns ? [...binding.columns] : null,
    lim: binding.limit,
    off: binding.offset,
    fc: binding.filterColumn ?? null,
    fv: binding.filterValue ?? null,
    rk: binding.recordsKey ?? null,
  });
}

export type ResolvedWorkspaceDataState =
  | { status: 'inline' }
  | { status: 'loading'; binding: PhytoryUiWorkspaceDataBinding }
  | { status: 'unbound'; binding: PhytoryUiWorkspaceDataBinding }
  | { status: 'error'; binding: PhytoryUiWorkspaceDataBinding; error: string }
  | { status: 'ready'; binding: PhytoryUiWorkspaceDataBinding; slice: WorkspaceDataSliceResult };

export function useWorkspaceDataBinding<TContext>(
  binding: PhytoryUiWorkspaceDataBinding | null,
  env: SurfaceEnv<TContext>,
): ResolvedWorkspaceDataState {
  const bindingKey = useMemo(
    () => (binding ? canonicalWorkspaceDataBindingKey(binding) : null),
    [binding],
  );
  const preloaded = bindingKey && env.workspaceDataSlices
    ? env.workspaceDataSlices[bindingKey]
    : undefined;
  const workspaceId = typeof env.workspaceId === 'string' && env.workspaceId.trim()
    ? env.workspaceId.trim()
    : null;
  const cacheScopeKey = workspaceId && bindingKey ? `${workspaceId}::${bindingKey}` : null;

  const [fetchedState, setFetchedState] = useState<{
    scopeKey: string;
    result: WorkspaceDataSliceResult;
  } | null>(() => {
    if (cacheScopeKey && clientDataSliceCache.has(cacheScopeKey)) {
      return { scopeKey: cacheScopeKey, result: clientDataSliceCache.get(cacheScopeKey)! };
    }
    return null;
  });

  useEffect(() => {
    if (!binding || !bindingKey || preloaded || !workspaceId || !cacheScopeKey || env.isStreaming) {
      return undefined;
    }
    const cached = clientDataSliceCache.get(cacheScopeKey);
    if (cached) {
      setFetchedState({ scopeKey: cacheScopeKey, result: cached });
      return undefined;
    }

    let cancelled = false;
    const controller = new AbortController();
    const loader = env.loadWorkspaceDataSlice;

    let promise = inFlightDataSlices.get(cacheScopeKey);
    if (!promise) {
      promise = (loader
        ? loader(binding, workspaceId, controller.signal)
        : httpWorkspaceReportsTransport.fetchDataSlice!({
            workspaceId,
            ...(binding.path ? { path: binding.path } : {}),
            ...(binding.analysisIndexId ? { analysisIndexId: binding.analysisIndexId } : {}),
            ...(binding.table ? { table: binding.table } : {}),
            ...(binding.columns ? { columns: binding.columns } : {}),
            limit: binding.limit,
            offset: binding.offset,
            ...(binding.filterColumn ? { filterColumn: binding.filterColumn } : {}),
            ...(binding.filterValue !== undefined ? { filterValue: binding.filterValue } : {}),
            ...(binding.recordsKey ? { recordsKey: binding.recordsKey } : {}),
          }, { signal: controller.signal })
      ).finally(() => {
        inFlightDataSlices.delete(cacheScopeKey);
      });
      if (!loader) {
        inFlightDataSlices.set(cacheScopeKey, promise);
      }
    }

    void promise.then((result) => {
      if (result.ok) {
        if (clientDataSliceCache.size >= MAX_CLIENT_DATA_SLICE_CACHE) {
          const oldest = clientDataSliceCache.keys().next().value;
          if (oldest !== undefined) clientDataSliceCache.delete(oldest);
        }
        clientDataSliceCache.set(cacheScopeKey, result);
      }
      if (!cancelled) {
        setFetchedState({ scopeKey: cacheScopeKey, result });
      }
    }).catch((err) => {
      if (!cancelled) {
        setFetchedState({
          scopeKey: cacheScopeKey,
          result: {
            ok: false,
            status: 0,
            fingerprint: null,
            columns: [],
            schema: [],
            rows: [],
            totalRows: 0,
            returnedRows: 0,
            offset: binding.offset,
            limit: binding.limit,
            truncated: false,
            warnings: [],
            error: err instanceof Error ? err.message : '读取工作区只读数据切片失败',
          },
        });
      }
    });

    return () => {
      cancelled = true;
      if (loader) controller.abort();
    };
  }, [binding, bindingKey, cacheScopeKey, env.isStreaming, env.loadWorkspaceDataSlice, preloaded, workspaceId]);

  if (!binding) return { status: 'inline' };
  if (preloaded) {
    return preloaded.ok
      ? { status: 'ready', binding, slice: preloaded }
      : {
          status: 'error',
          binding,
          error: preloaded.error || '工作区只读数据切片未通过安全校验',
        };
  }
  if (!workspaceId) {
    return { status: 'unbound', binding };
  }
  if (env.isStreaming) {
    return { status: 'loading', binding };
  }
  const activeResult = (fetchedState && fetchedState.scopeKey === cacheScopeKey)
    ? fetchedState.result
    : (cacheScopeKey ? clientDataSliceCache.get(cacheScopeKey) : undefined);
  if (!activeResult) {
    return { status: 'loading', binding };
  }
  if (!activeResult.ok) {
    return {
      status: 'error',
      binding,
      error: activeResult.error || '只读数据切片不可用',
    };
  }
  return { status: 'ready', binding, slice: activeResult };
}

export function WorkspaceDataStatusFallback({
  state,
  blockName,
  locale,
}: {
  state: Exclude<ResolvedWorkspaceDataState, { status: 'inline' | 'ready' }>;
  blockName: string;
  locale: WorkbenchLocale;
}) {
  const isEn = locale === 'en';
  const targetLabel = state.binding.sourceKind === 'analysis_index'
    ? `analysis-index:${state.binding.analysisIndexId ?? ''}${state.binding.table ? `/${state.binding.table}` : ''}`
    : (state.binding.path ?? '');

  if (state.status === 'loading') {
    return (
      <div
        className="wb-gen-skeleton"
        data-gen-block={blockName}
        data-gen-workspace-data-status="loading"
        aria-label={isEn ? `Loading read-only data slice ${targetLabel}` : `正在只读加载数据切片 ${targetLabel}`}
      />
    );
  }

  if (state.status === 'unbound') {
    return (
      <div
        role="status"
        className="wb-gen-callout wb-gen-callout--note"
        data-gen-block={blockName}
        data-gen-workspace-data-status="unbound"
      >
        <strong className="wb-gen-callout-title">
          {isEn ? 'Workspace data binding awaiting workspace' : '只读工作区数据绑定待连接工作区'}
        </strong>
        <p className="wb-gen-callout-body">
          {isEn
            ? `Bind a local workspace to load read-only slice "${targetLabel}".`
            : `请先绑定本地工作区以只读加载数据切片「${targetLabel}」。`}
        </p>
      </div>
    );
  }

  return (
    <div
      role="status"
      className="wb-gen-callout wb-gen-callout--warning"
      data-gen-block={blockName}
      data-gen-workspace-data-status="error"
    >
      <strong className="wb-gen-callout-title">
        {isEn
          ? `Read-only data slice unavailable (${targetLabel})`
          : `只读数据切片不可用（${targetLabel}）`}
      </strong>
      <p className="wb-gen-callout-body">{state.error}</p>
    </div>
  );
}
