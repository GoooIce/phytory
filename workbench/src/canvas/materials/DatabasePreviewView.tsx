import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CanvasMaterialPreview } from '../../lib/canvas-material-import.ts';
import { inheritedCanvasWorkspace } from '../../lib/canvas-workspace-selection.ts';
import {
  nextLastProbeKeyOnCleanup,
  probeLocalDatabase,
  shouldStartDatabaseProbe,
} from '../../lib/materials/database-probe.ts';
import {
  DATABASE_ISOLATION_NOTICE,
  detectDatabaseFormat,
  engineForDatabaseFormat,
} from '../../lib/materials/plugins/database.ts';
import type {
  DatabaseSummaryMeta,
  DatabaseTableMeta,
  DatabaseTableSelection,
  MaterialPreviewProps,
} from '../../lib/materials/types.ts';
import { formatByteSize, resolveNodeWorkspacePath } from '../../lib/materials/workspace-match.ts';
import { readResearchFileReference } from '../../lib/research-file.ts';
import { useWorkbench } from '../../store.ts';
import { RetrieveOriginalButton } from './RetrieveOriginalButton.tsx';

function selectedColumnsForTable(
  selections: DatabaseTableSelection[],
  table: DatabaseTableMeta,
): string[] {
  const found = selections.find(item => item.table === table.name);
  if (!found) return [];
  if (!Array.isArray(found.columns) || found.columns.length === 0) {
    return table.columns.map(col => col.name);
  }
  return found.columns;
}

function isWholeTableSelected(
  selections: DatabaseTableSelection[],
  table: DatabaseTableMeta,
): boolean {
  const found = selections.find(item => item.table === table.name);
  if (!found) return false;
  if (table.columns.length === 0) return true;
  if (!Array.isArray(found.columns)) return true;
  return table.columns.every(col => found.columns!.includes(col.name));
}

export function DatabasePreviewView(props: MaterialPreviewProps) {
  const preview = props.node.data.materialPreview as CanvasMaterialPreview | undefined;
  const rf = readResearchFileReference(props.node.data.researchFile);
  const title = props.entry?.name ?? preview?.title ?? rf?.name ?? props.node.data.attachmentNames[0] ?? '数据库';
  const mimeType = props.entry?.mimeType ?? rf?.mimeType ?? preview?.mimeType;
  const size = props.entry?.size ?? rf?.size ?? preview?.size;
  const handleId = props.entry?.handleId ?? rf?.handleId;
  const cachedMeta = props.entry ? props.entry.database : preview?.database;
  const selections = useMemo(
    () => (props.entry ? props.entry.dbSelections : props.node.data.dbSelections) ?? [],
    [props.entry, props.node.data.dbSelections],
  );
  const format = cachedMeta?.format ?? detectDatabaseFormat(title, mimeType) ?? 'sqlite';
  const engine = cachedMeta?.engine ?? engineForDatabaseFormat(format);

  const nodes = useWorkbench(state => state.nodes);
  const storeBlocked = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
  const readOnly = Boolean(props.readOnly || storeBlocked || props.node.data.archived);
  const [workspaceNonce, setWorkspaceNonce] = useState(0);
  useEffect(() => {
    const onBound = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId?: string }>).detail;
      if (!detail?.projectId || detail.projectId === props.projectId) {
        setWorkspaceNonce(prev => prev + 1);
      }
    };
    window.addEventListener('wb-workspace-bound', onBound);
    return () => window.removeEventListener('wb-workspace-bound', onBound);
  }, [props.projectId]);

  const boundWorkspaceId = useMemo(() => {
    void workspaceNonce;
    return props.projectId ? inheritedCanvasWorkspace(props.projectId, [], nodes) : undefined;
  }, [props.projectId, nodes, workspaceNonce]);

  const entryId = props.entry?.id ?? null;
  const { resolvedPath } = resolveNodeWorkspacePath(props.node, title, props.entry);

  const [meta, setMeta] = useState<DatabaseSummaryMeta | null>(cachedMeta ?? null);
  const [loading, setLoading] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const lastProbeKeyRef = useRef<string | null>(null);
  const cachedMetaRef = useRef<DatabaseSummaryMeta | undefined>(cachedMeta);
  useLayoutEffect(() => {
    cachedMetaRef.current = cachedMeta;
  }, [cachedMeta]);

  useEffect(() => {
    setMeta(cachedMeta ?? null);
  }, [cachedMeta]);

  useEffect(() => {
    const decision = shouldStartDatabaseProbe({
      viewMode: props.viewMode,
      paused: props.paused,
      workspaceId: boundWorkspaceId,
      resolvedPath,
      retryNonce,
      cachedMeta: cachedMetaRef.current,
      lastProbeKey: lastProbeKeyRef.current,
      entryId,
    });
    if (!decision.start) {
      return;
    }
    const probeKey = decision.probeKey;
    lastProbeKeyRef.current = probeKey;

    let cancelled = false;
    let settled = false;
    const controller = new AbortController();
    setLoading(true);
    void probeLocalDatabase({
      workspaceId: boundWorkspaceId!,
      path: resolvedPath!,
      format,
      engine,
      signal: controller.signal,
    }).then(nextMeta => {
      if (cancelled || controller.signal.aborted) return;
      settled = true;
      setMeta(nextMeta);
      setLoading(false);
      if (readOnly) return;
      const store = useWorkbench.getState();
      if (store.readOnly || store.presentation || store.switchingProject) return;
      const latestNode = store.nodes.find(item => item.id === props.nodeId);
      if (!latestNode || latestNode.data.archived) return;
      if (entryId && Array.isArray(latestNode.data.entries)) {
        const nextEntries = latestNode.data.entries.map(item =>
          item.id === entryId ? { ...item, database: nextMeta } : item,
        );
        store.updateNodeData(props.nodeId, { entries: nextEntries }, false);
      } else {
        const latestPreview = (latestNode.data.materialPreview ?? {
          kind: 'database',
          title,
        }) as CanvasMaterialPreview;
        store.updateNodeData(
          props.nodeId,
          {
            materialPreview: {
              ...latestPreview,
              kind: 'database',
              title: latestPreview.title || title,
              database: nextMeta,
            },
          },
          false,
        );
      }
    }).catch(error => {
      if (cancelled || (error instanceof DOMException && error.name === 'AbortError')) return;
      settled = true;
      setLoading(false);
    });

    return () => {
      cancelled = true;
      controller.abort();
      lastProbeKeyRef.current = nextLastProbeKeyOnCleanup({
        lastProbeKey: lastProbeKeyRef.current,
        probeKey,
        settled,
      });
    };
  }, [
    boundWorkspaceId,
    engine,
    entryId,
    format,
    props.nodeId,
    props.paused,
    readOnly,
    props.viewMode,
    resolvedPath,
    retryNonce,
    title,
  ]);

  const persistSelections = (nextSelections: DatabaseTableSelection[]) => {
    if (readOnly) return;
    const store = useWorkbench.getState();
    if (store.readOnly || store.presentation || store.switchingProject) return;
    const latestNode = store.nodes.find(item => item.id === props.nodeId);
    if (!latestNode || latestNode.data.archived) return;
    const normalized = nextSelections.length > 0 ? nextSelections : undefined;
    if (props.entry && Array.isArray(latestNode.data.entries)) {
      const nextEntries = latestNode.data.entries.map(item =>
        item.id === props.entry!.id ? { ...item, dbSelections: normalized } : item,
      );
      store.updateNodeData(props.nodeId, { entries: nextEntries });
    } else {
      store.updateNodeData(props.nodeId, { dbSelections: normalized });
    }
  };

  const toggleTable = (table: DatabaseTableMeta) => {
    const currentlyAll = isWholeTableSelected(selections, table);
    const others = selections.filter(item => item.table !== table.name);
    if (currentlyAll) {
      persistSelections(others);
      return;
    }
    const nextEntry: DatabaseTableSelection = table.columns.length > 0
      ? { table: table.name, columns: table.columns.map(col => col.name) }
      : { table: table.name };
    persistSelections([...others, nextEntry]);
  };

  const toggleColumn = (table: DatabaseTableMeta, columnName: string) => {
    const currentCols = selectedColumnsForTable(selections, table);
    const currentSet = new Set(currentCols);
    if (currentSet.has(columnName)) currentSet.delete(columnName);
    else currentSet.add(columnName);
    const ordered = table.columns
      .map(col => col.name)
      .filter(name => currentSet.has(name));
    const others = selections.filter(item => item.table !== table.name);
    if (ordered.length === 0) {
      persistSelections(others);
      return;
    }
    persistSelections([...others, { table: table.name, columns: ordered }]);
  };

  const selectAll = () => {
    if (!meta?.tables?.length) return;
    const all: DatabaseTableSelection[] = meta.tables.map(tbl => (
      tbl.columns.length > 0
        ? { table: tbl.name, columns: tbl.columns.map(col => col.name) }
        : { table: tbl.name }
    ));
    persistSelections(all);
  };

  const clearAll = () => {
    persistSelections([]);
  };

  const totalRows = useMemo(() => {
    if (!meta?.tables) return null;
    let sum = 0;
    let hasCount = false;
    for (const tbl of meta.tables) {
      if (typeof tbl.rowCount === 'number') {
        sum += tbl.rowCount;
        hasCount = true;
      }
    }
    return hasCount ? sum : null;
  }, [meta]);

  const badgeText = engine.toUpperCase();
  const tableCount = meta?.tables?.length ?? 0;

  return (
    <div
      className="wb-material-preview wb-db-preview"
      data-material-preview="database"
      data-database-engine={engine}
    >
      <div className="wb-db-head">
        <strong className="wb-pdf-card-title">{title}</strong>
        <span className="wb-db-badge">{badgeText}</span>
        <span className="wb-pdf-mode-tag">{formatByteSize(size)}</span>
      </div>

      <div className="wb-db-isolation" data-db-isolation="">
        {DATABASE_ISOLATION_NOTICE}
      </div>

      {props.viewMode === 'compact' ? (
        <>
          <div className="wb-pdf-mode-tag">
            {meta?.probeError
              ? `只读探测未完成：${meta.probeError}`
              : meta && meta.probedPath
                ? `${tableCount} 张表${totalRows !== null ? ` · 共 ${totalRows} 行` : ''}${selections.length > 0 ? ` · 已选 ${selections.length} 项` : ''}`
                : '展开可只读探测表结构'}
          </div>
          <RetrieveOriginalButton handleId={handleId} filename={title} />
        </>
      ) : (
        <>
          {!boundWorkspaceId ? (
            <p role="alert" className="wb-db-error">
              尚未绑定工作区，无法执行本地只读结构探测；请先在工具栏绑定工作区，或取回原文件查看。
            </p>
          ) : loading ? (
            <p role="status" className="wb-pdf-mode-tag">正在只读探测数据库结构…</p>
          ) : meta?.probeError ? (
            <div className="wb-db-error-wrap">
              <p role="alert" className="wb-db-error">{meta.probeError}</p>
              <button
                type="button"
                className="wb-toolbar-btn nodrag nopan"
                data-db-retry=""
                onClick={event => {
                  event.stopPropagation();
                  lastProbeKeyRef.current = null;
                  setRetryNonce(n => n + 1);
                }}
              >
                重新探测
              </button>
            </div>
          ) : meta ? (
            <>
              {meta.truncated ? (
                <p role="status" className="wb-db-warning">
                  表或字段数量较多，已按上限截断显示（当前展示 {meta.tables.length} 张表）。
                </p>
              ) : null}
              {Array.isArray(meta.warnings) && meta.warnings.length > 0 && !meta.truncated ? (
                <p role="status" className="wb-db-warning">{meta.warnings[0]}</p>
              ) : null}

              {meta.tables.length === 0 ? (
                <p className="wb-pdf-mode-tag">该数据库文件中没有可读取的数据表。</p>
              ) : (
                <div className="wb-db-schema-wrap">
                  <div className="wb-db-schema-toolbar nodrag nopan">
                    <span className="wb-pdf-mode-tag">
                      共 {meta.tables.length} 张表 · 已选 {selections.length} 张表
                    </span>
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      disabled={readOnly}
                      onClick={event => {
                        event.stopPropagation();
                        selectAll();
                      }}
                    >
                      全选
                    </button>
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      disabled={readOnly || selections.length === 0}
                      onClick={event => {
                        event.stopPropagation();
                        clearAll();
                      }}
                    >
                      清空
                    </button>
                  </div>

                  <div className="wb-db-schema-list nodrag nopan" data-db-schema-list="">
                    {meta.tables.map(table => {
                      const tableChecked = isWholeTableSelected(selections, table);
                      const chosenCols = selectedColumnsForTable(selections, table);
                      const chosenSet = new Set(chosenCols);
                      return (
                        <div key={table.name} className="wb-db-table-card" data-db-table={table.name}>
                          <label className="wb-db-table-row">
                            <input
                              type="checkbox"
                              checked={tableChecked}
                              disabled={readOnly}
                              aria-label={`引用数据表 ${table.name}`}
                              onChange={() => toggleTable(table)}
                            />
                            <strong className="wb-db-table-name">{table.name}</strong>
                            <span className="wb-db-table-meta">
                              {table.kind === 'view' ? '视图 · ' : ''}
                              {typeof table.rowCount === 'number' ? `${table.rowCount} 行` : '未知行数'}
                              {` · ${table.columns.length} 列`}
                            </span>
                          </label>
                          {table.columns.length > 0 ? (
                            <ul className="wb-db-col-list">
                              {table.columns.map(col => (
                                <li key={`${table.name}.${col.name}`} className="wb-db-col-item">
                                  <label>
                                    <input
                                      type="checkbox"
                                      checked={chosenSet.has(col.name)}
                                      disabled={readOnly}
                                      aria-label={`引用字段 ${table.name}.${col.name}`}
                                      onChange={() => toggleColumn(table, col.name)}
                                    />
                                    <span className="wb-db-col-name">{col.name}</span>
                                    <span className="wb-db-col-type">{col.type}</span>
                                  </label>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          ) : null}

          <RetrieveOriginalButton handleId={handleId} filename={title} />
        </>
      )}
    </div>
  );
}
