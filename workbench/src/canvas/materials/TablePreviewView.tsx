import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CanvasMaterialPreview } from '../../lib/canvas-material-import.ts';
import {
  classifyTableError,
  clearSheetStaleColumnNotices,
  columnLabel,
  isLegacyXlsFile,
  mergeStaleColumnNotices,
  resolveSelectedIndices,
  upsertSheetColumnSelection,
} from '../../lib/materials/plugins/table.ts';
import {
  loadAndAnalyzeTableSource,
  resolveSourceTargetDescriptor,
  type SourceLoadErrorCode,
} from '../../lib/materials/source-loader.ts';
import {
  applyFolderEntryPatch,
  applyReferenceSourcePatch,
  diffReferenceSourceNodePatch,
} from '../../lib/materials/reference-lifecycle.ts';
import { formatEncodingDisplayLabel } from '../../lib/materials/text-encoding.ts';
import type {
  MaterialPreviewProps,
  MaterialStaleColumnNotice,
  TableColumnSelection,
  TableSheetProfile,
} from '../../lib/materials/types.ts';
import { readResearchFileReference } from '../../lib/materials/reference-decoders.ts';
import { useWorkbench } from '../../store.ts';
import { RetrieveOriginalButton } from './RetrieveOriginalButton.tsx';
import { SourceDegradationCard } from './SourceDegradationCard.tsx';

interface ParsedTableState {
  profile: TableSheetProfile | null;
  sheets: TableSheetProfile[];
  encoding?: string;
  encodingResolved?: boolean;
  legacyFormat?: 'xls';
  errorCode?: SourceLoadErrorCode;
  parseError?: string;
  staleColumns?: MaterialStaleColumnNotice[];
}

export function TablePreviewView(props: MaterialPreviewProps) {
  const { nodeId, node, entry, readOnly: readOnlyProp, readerContext } = props;
  const storeBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const readOnly = Boolean(readOnlyProp || storeBlocked || node.data.archived);
  const workspaceId = props.workspaceId ?? readerContext?.workspaceId;
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
  const rf = readResearchFileReference(node.data.researchFile);
  const desc = resolveSourceTargetDescriptor({ node, entry, workspaceId });

  const title = desc.name || '数据表';
  const mimeType = desc.mimeType ?? '';
  const size = desc.size;
  const handleId = desc.handleId;

  const initialSheets = useMemo<TableSheetProfile[]>(() => {
    if (entry) {
      if (Array.isArray(entry.sheets) && entry.sheets.length > 0) return entry.sheets;
      if (entry.profile) return [entry.profile];
      return [];
    }
    if (Array.isArray(preview?.sheets) && preview.sheets.length > 0) return preview.sheets;
    if (preview?.profile) return [preview.profile];
    if (preview?.table) {
      return [{
        headerVersion: 1,
        header: preview.table.headers,
        columns: preview.table.headers.length,
        rows: preview.table.rows.slice(0, 5),
        rowCount: preview.table.totalRows,
        warnings: 0,
        ...(preview.table.truncated ? { sampled: true } : {}),
      }];
    }
    return [];
  }, [entry, preview?.profile, preview?.sheets, preview?.table]);

  const [parsedState, setParsedState] = useState<ParsedTableState | null>(null);
  const [loading, setLoading] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [tab, setTab] = useState<'rows' | 'headers'>('rows');

  const isLegacy = Boolean(
    parsedState?.legacyFormat === 'xls'
    || (entry ? entry.legacyFormat === 'xls' : preview?.legacyFormat === 'xls')
    || isLegacyXlsFile(title, mimeType),
  );
  const parseError = parsedState?.parseError ?? (entry ? entry.parseError : preview?.parseError);
  const sheets = parsedState?.sheets.length ? parsedState.sheets : initialSheets;
  const rememberedSheetName = readerContext?.readerMemory?.activeSheet ?? node.data.reader?.activeSheet;

  const activeProfile = useMemo<TableSheetProfile | null>(() => {
    if (rememberedSheetName && sheets.length > 0) {
      const matched = sheets.find((item) => (item.sheetName ?? '') === rememberedSheetName);
      if (matched) return matched;
    }
    return parsedState?.profile
      ?? (entry ? entry.profile : preview?.profile)
      ?? sheets[0]
      ?? null;
  }, [rememberedSheetName, sheets, parsedState?.profile, entry, preview?.profile]);

  const entryId = entry?.id;
  const hasEntry = Boolean(entry);
  const previewRef = useRef(preview);
  const nodeRef = useRef(node);
  const entryRef = useRef(entry);
  const initialSheetsRef = useRef(initialSheets);
  const readerContextRef = useRef(readerContext);
  useLayoutEffect(() => {
    previewRef.current = preview;
    nodeRef.current = node;
    entryRef.current = entry;
    initialSheetsRef.current = initialSheets;
    readerContextRef.current = readerContext;
  });

  const loadKey = `${nodeId}:${entryId ?? ''}:${desc.resolvedPath}:${handleId ?? ''}:${workspaceId ?? ''}:${retryNonce}`;
  const canLoadSource = Boolean((workspaceId && desc.hasWorkspacePath) || handleId);

  useEffect(() => {
    setParsedState(null);
  }, [nodeId, entryId, handleId, desc.resolvedPath]);

  useEffect(() => {
    if (isLegacy || !canLoadSource) return undefined;
    // If we already have a cached profile and this is NOT a live workspace-ref (or explicit retry), keep it.
    if (retryNonce === 0 && desc.sourceOrigin !== 'workspace-ref' && initialSheetsRef.current.length > 0 && !parseError) {
      return undefined;
    }

    let disposed = false;
    setLoading(true);
    void (async () => {
      try {
        const curNode = nodeRef.current;
        const curEntry = entryRef.current;
        const curRf = readResearchFileReference(curNode.data.researchFile);
        const curSelections = curEntry ? curEntry.columnSelections : curNode.data.columnSelections;
        const curLegacyCols = curEntry || curSelections !== undefined ? undefined : curRf?.selectedColumns;
        const existingStale = curEntry ? curEntry.staleColumns : curNode.data.staleColumns;

        const res = await loadAndAnalyzeTableSource(
          { node: curNode, entry: curEntry, workspaceId },
          {
            previousSheets: initialSheetsRef.current,
            columnSelections: curSelections,
            legacySelectedColumns: curLegacyCols,
          },
        );
        if (disposed) return;

        if (!res.ok) {
          if (res.legacyFormat === 'xls') {
            setParsedState({ profile: null, sheets: [], legacyFormat: 'xls' });
          } else {
            setParsedState({
              profile: null,
              sheets: [],
              errorCode: res.errorCode,
              parseError: res.message,
            });
          }
          return;
        }

        const nextStale = res.drift.drifted
          ? mergeStaleColumnNotices(existingStale, res.drift.staleColumns)
          : existingStale;

        setParsedState({
          profile: res.profile,
          sheets: res.sheets,
          encoding: res.encoding,
          encodingResolved: true,
          ...(nextStale && nextStale.length > 0 ? { staleColumns: nextStale } : {}),
        });

        readerContextRef.current?.onRefreshMetadata({
          fileVersion: res.fileVersion,
          encoding: res.encoding,
        });

        const live = useWorkbench.getState();
        const latestNode = live.nodes.find((item) => item.id === nodeId);
        if (!readOnly && !live.readOnly && !live.presentation && !live.switchingProject && latestNode && !latestNode.data.archived) {
          if (hasEntry && entryId) {
            const patchedNode = applyFolderEntryPatch(latestNode, entryId, {
              profile: res.profile,
              sheets: res.sheets,
              encoding: res.encoding,
              clearedParseError: true,
              ...(res.drift.drifted
                ? {
                    columnSelections: res.drift.cleanedSelections,
                    staleColumns: nextStale && nextStale.length > 0 ? nextStale : undefined,
                  }
                : {}),
            });
            const patch = diffReferenceSourceNodePatch(latestNode, patchedNode);
            if (Object.keys(patch).length > 0) {
              updateNodeData(nodeId, patch, false);
            }
          } else if (!hasEntry) {
            const latestRf = readResearchFileReference(latestNode.data.researchFile ?? curNode.data.researchFile);
            const activeSheetProfile = res.sheets[0] ?? res.profile;
            const nextLegacySelectedNames = res.drift.drifted
              ? (res.drift.cleanedLegacyColumns
                  ?? resolveSelectedIndices(activeSheetProfile, res.drift.cleanedSelections, undefined)
                    .map((idx) => columnLabel(activeSheetProfile, idx)))
              : latestRf?.selectedColumns;

            const patchedNode = applyReferenceSourcePatch(latestNode, {
              title,
              nextKind: res.isWorkbook ? 'excel' : 'table',
              encoding: res.encoding,
              profile: res.profile,
              sheets: res.sheets,
              clearedParseError: true,
              ...(res.drift.drifted
                ? {
                    columnSelections: res.drift.cleanedSelections,
                    staleColumns: nextStale && nextStale.length > 0 ? nextStale : undefined,
                    ...(latestRf ? { selectedColumnsLegacy: nextLegacySelectedNames ?? [] } : {}),
                  }
                : {}),
            });
            const patch = diffReferenceSourceNodePatch(latestNode, patchedNode);
            if (Object.keys(patch).length > 0) {
              updateNodeData(nodeId, patch, false);
            }
          }
        }
      } catch (caught) {
        if (!disposed) {
          const msg = caught instanceof Error && caught.message
            ? caught.message
            : '未能解析这份表格，请检查文件格式或密码。';
          setParsedState({
            profile: null,
            sheets: [],
            errorCode: classifyTableError(msg),
            parseError: msg,
          });
        }
      } finally {
        if (!disposed) setLoading(false);
      }
    })();

    return () => { disposed = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadKey, isLegacy, canLoadSource]);

  const columnSelections: TableColumnSelection[] | undefined = entry
    ? entry.columnSelections
    : node.data.columnSelections;

  const activeStaleColumns: MaterialStaleColumnNotice[] = useMemo(
    () => parsedState?.staleColumns ?? (entry ? entry.staleColumns : node.data.staleColumns) ?? [],
    [parsedState?.staleColumns, entry, node.data.staleColumns],
  );

  const selectedIndices = activeProfile
    ? resolveSelectedIndices(activeProfile, columnSelections, entry ? undefined : rf?.selectedColumns)
    : [];
  const selectedSet = new Set(selectedIndices);

  const commitColumnIndices = (nextIndices: number[]) => {
    if (readOnly || !activeProfile) return;
    const nextSelections = upsertSheetColumnSelection(
      columnSelections,
      activeProfile.sheetName,
      nextIndices,
      activeProfile.header,
    );
    const nextStale = clearSheetStaleColumnNotices(activeStaleColumns, activeProfile.sheetName);
    const nextStaleValue = nextStale.length > 0 ? nextStale : undefined;
    setParsedState((prev) => (prev ? { ...prev, staleColumns: nextStale } : prev));

    const nextSelectedNames = [...new Set(nextIndices)]
      .filter((i) => i >= 0 && i < activeProfile.columns)
      .sort((a, b) => a - b)
      .map((i) => columnLabel(activeProfile, i));

    if (entry && Array.isArray(node.data.entries)) {
      const nextEntries = node.data.entries.map((item) => (
        item.id === entry.id
          ? { ...item, columnSelections: nextSelections, staleColumns: nextStaleValue }
          : item
      ));
      updateNodeData(nodeId, { entries: nextEntries });
      return;
    }

    updateNodeData(nodeId, {
      columnSelections: nextSelections,
      staleColumns: nextStaleValue,
      ...(rf ? { researchFile: { ...rf, selectedColumns: nextSelectedNames } } : {}),
    });
  };

  const dismissStaleWarning = () => {
    if (readOnly) return;
    setParsedState((prev) => (prev ? { ...prev, staleColumns: [] } : prev));
    if (entry && Array.isArray(node.data.entries)) {
      const nextEntries = node.data.entries.map((item) => (
        item.id === entry.id ? { ...item, staleColumns: undefined } : item
      ));
      updateNodeData(nodeId, { entries: nextEntries }, false);
      return;
    }
    updateNodeData(nodeId, { staleColumns: undefined }, false);
  };

  const handleSheetChange = (sheetName: string) => {
    const nextSheet = sheets.find((item) => (item.sheetName ?? '') === sheetName);
    if (!nextSheet) return;
    setParsedState((prev) => ({
      profile: nextSheet,
      sheets: prev?.sheets.length ? prev.sheets : sheets,
      encoding: prev?.encoding,
      encodingResolved: prev?.encodingResolved,
      staleColumns: prev?.staleColumns,
    }));
    readerContext?.onUpdateReaderMemory({ activeSheet: sheetName }, !readOnly);
    if (readOnly) return;
    if (entry && Array.isArray(node.data.entries)) {
      const nextEntries = node.data.entries.map((item) => (
        item.id === entry.id ? { ...item, profile: nextSheet } : item
      ));
      updateNodeData(nodeId, { entries: nextEntries }, false);
    } else if (!entry) {
      const nextSelectedNames = resolveSelectedIndices(nextSheet, columnSelections, columnSelections !== undefined ? undefined : rf?.selectedColumns)
        .map((i) => columnLabel(nextSheet, i));
      updateNodeData(nodeId, {
        materialPreview: {
          ...(preview ?? { kind: 'excel', title }),
          title,
          profile: nextSheet,
          sheets,
        },
        ...(rf && columnSelections !== undefined ? { researchFile: { ...rf, selectedColumns: nextSelectedNames } } : {}),
      }, false);
    }
  };

  const toggleIndex = (idx: number) => {
    const next = selectedSet.has(idx)
      ? selectedIndices.filter((v) => v !== idx)
      : [...selectedIndices, idx];
    commitColumnIndices(next);
  };

  const rawEncoding = parsedState?.encodingResolved
    ? parsedState.encoding
    : (parsedState?.encoding ?? entry?.encoding ?? node.data.encoding ?? preview?.encoding);
  const encodingLabel = formatEncodingDisplayLabel(rawEncoding);

  const canOpenSystemApp = !readOnly && Boolean(readerContext?.onOpenSystemApp);
  const handleOpenSystemApp = canOpenSystemApp
    ? () => readerContext?.onOpenSystemApp?.(entry)
    : undefined;

  if (isLegacy) {
    return (
      <SourceDegradationCard
        title={title}
        formatLabel="表格"
        size={size}
        code="legacy-binary"
        legacyFormat="xls"
        resolvedPath={desc.hasWorkspacePath ? desc.resolvedPath : undefined}
        canOpenSystemApp={canOpenSystemApp}
        handleId={handleId}
        onOpenSystemApp={handleOpenSystemApp}
      />
    );
  }

  if (parsedState?.parseError || (parseError && !activeProfile)) {
    const effectiveError = parsedState?.parseError ?? parseError ?? '未能解析这份表格。';
    return (
      <SourceDegradationCard
        title={title}
        formatLabel="表格"
        size={size}
        code={parsedState?.errorCode ?? classifyTableError(effectiveError)}
        reason={effectiveError}
        resolvedPath={desc.hasWorkspacePath ? desc.resolvedPath : undefined}
        canOpenSystemApp={canOpenSystemApp}
        handleId={handleId}
        onOpenSystemApp={handleOpenSystemApp}
        onRetry={() => {
          setParsedState(null);
          setRetryNonce((n) => n + 1);
        }}
      />
    );
  }

  return (
    <div className="wb-material-preview tableMaterial" data-material-preview="table">
      {loading && !activeProfile ? (
        <p role="status" className="wb-pdf-mode-tag">正在读取表头和样例…</p>
      ) : activeProfile ? (
        <>
          {activeStaleColumns.length > 0 ? (
            <div
              role="alert"
              className="wb-reader-table-drift-banner"
              data-table-header-drift=""
            >
              <div className="wb-reader-table-drift-content">
                <strong>表头已变化，请重选引用列</strong>
                <span className="wb-reader-table-drift-detail">
                  {activeStaleColumns
                    .map((notice) => `${notice.sheet ? `工作表「${notice.sheet}」` : ''}原选列「${notice.missingColumns.join('、')}」已更名、移除或调整位置`)
                    .join('；')}
                  。已暂停失效列映射以避免错位引用。
                </span>
              </div>
              {!readOnly ? (
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-table-drift-dismiss=""
                  onClick={(event) => {
                    event.stopPropagation();
                    dismissStaleWarning();
                  }}
                >
                  清除警示
                </button>
              ) : null}
            </div>
          ) : null}

          <div className="wb-reader-table-toolbar">
            {sheets.length > 1 ? (
              <label className="sheetPicker nodrag nopan" onClick={(event) => event.stopPropagation()}>
                工作表
                <select
                  aria-label="工作表"
                  data-reader-sheet-select=""
                  value={activeProfile.sheetName ?? ''}
                  onChange={(event) => handleSheetChange(event.currentTarget.value)}
                >
                  {sheets.map((s, idx) => (
                    <option key={s.sheetName ?? idx} value={s.sheetName ?? ''}>
                      {s.sheetName || `工作表 ${idx + 1}`}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {encodingLabel ? (
              <span className="wb-source-chip" data-reader-encoding={encodingLabel}>编码：{encodingLabel}</span>
            ) : null}
            {activeProfile.sampled ? (
              <span className="wb-source-chip wb-tabular" data-reader-table-sampled="">流式首段抽样（前 256 KB）</span>
            ) : null}
          </div>

          <section className="csvOverview nodrag nopan" data-widget="csv" aria-label={`${title} 数据概览`}>
            <header className="tableWidgetHead">
              数据概览
              {activeProfile.sheetName ? <span>{activeProfile.sheetName}</span> : null}
            </header>
            <p className="wb-tabular">
              {activeProfile.columns
                ? (activeProfile.sampled
                    ? `已按首段流式抽样 ${activeProfile.rowCount} 行${activeProfile.estimatedRowCount ? `（估算约 ${activeProfile.estimatedRowCount} 行）` : ''}、${activeProfile.columns} 列。`
                    : `这份表有 ${activeProfile.rowCount} 行数据、${activeProfile.columns} 列。`)
                : '文件中没有可预览的数据行。'}
              {activeProfile.header.filter(Boolean).length
                ? `字段包括${activeProfile.header.filter(Boolean).slice(0, 3).map((h) => `「${h}」`).join('、')}。`
                : ''}
            </p>
            {activeProfile.columns > 0 ? (
              <>
                <div className="csvTabs">
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    aria-pressed={tab === 'rows'}
                    onClick={(event) => { event.stopPropagation(); setTab('rows'); }}
                  >
                    样例行
                  </button>
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    aria-pressed={tab === 'headers'}
                    onClick={(event) => { event.stopPropagation(); setTab('headers'); }}
                  >
                    表头
                  </button>
                </div>
                <div className="fieldTools">
                  <span className="wb-tabular">引用列 {selectedSet.size} / {activeProfile.columns}</span>
                  {tab === 'headers' ? (
                    <>
                      <button
                        type="button"
                        className="wb-toolbar-btn"
                        disabled={readOnly || selectedSet.size === activeProfile.columns}
                        onClick={(event) => {
                          event.stopPropagation();
                          commitColumnIndices(Array.from({ length: activeProfile.columns }, (_v, i) => i));
                        }}
                      >
                        全选
                      </button>
                      <button
                        type="button"
                        className="wb-toolbar-btn"
                        disabled={readOnly || selectedSet.size === 0}
                        onClick={(event) => {
                          event.stopPropagation();
                          commitColumnIndices([]);
                        }}
                      >
                        清空
                      </button>
                    </>
                  ) : null}
                </div>
                <div className="csvTable">
                  {tab === 'rows' ? (
                    <table>
                      <thead>
                        <tr>
                          {Array.from({ length: Math.min(24, activeProfile.columns) }, (_v, idx) => {
                            const colName = columnLabel(activeProfile, idx);
                            return (
                              <th key={idx}>
                                <label className="columnOption">
                                  <input
                                    type="checkbox"
                                    aria-label={`引用第 ${idx + 1} 列 ${colName}`}
                                    checked={selectedSet.has(idx)}
                                    disabled={readOnly}
                                    onChange={() => toggleIndex(idx)}
                                  />
                                  <span>{colName}</span>
                                </label>
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {activeProfile.rows.map((row, rIdx) => (
                          <tr key={rIdx}>
                            {Array.from({ length: Math.min(24, activeProfile.columns) }, (_v, cIdx) => (
                              <td key={cIdx}>{row[cIdx] ?? ''}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <ol className="fieldList">
                      {Array.from({ length: activeProfile.columns }, (_v, idx) => {
                        const colName = columnLabel(activeProfile, idx);
                        return (
                          <li key={idx}>
                            <label className="columnOption">
                              <input
                                type="checkbox"
                                aria-label={`引用第 ${idx + 1} 列 ${colName}`}
                                checked={selectedSet.has(idx)}
                                disabled={readOnly}
                                onChange={() => toggleIndex(idx)}
                              />
                              <span>{colName}</span>
                            </label>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </div>
                <small className="wb-tabular">
                  首行按表头读取
                  {tab === 'rows' ? ` · 预览前 ${activeProfile.rows.length} 行` : ''}
                  {tab === 'rows' && activeProfile.columns > 24 ? ' · 样例显示前 24 列' : ''}
                </small>
              </>
            ) : null}
            {activeProfile.warnings > 0 ? (
              <p role="status">部分字段格式异常，建议对照原文件。</p>
            ) : null}
          </section>
        </>
      ) : (
        <RetrieveOriginalButton handleId={handleId} filename={title} />
      )}
    </div>
  );
}
