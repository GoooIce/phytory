import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  parseDelimitedProfile,
  type CanvasMaterialPreview,
} from '../../lib/canvas-material-import.ts';
import { readStoredMaterialFile } from '../../lib/local-material-storage.ts';
import { folderTitle, readFolderEntries } from '../../lib/materials/plugins/folder.ts';
import { formatTextPreviewContent } from '../../lib/materials/plugins/text.ts';
import {
  columnLabel,
  isLegacyXlsFile,
  isXlsxFile,
  resolveSelectedIndices,
  shouldLoadTablePreview,
  upsertSheetColumnSelection,
} from '../../lib/materials/plugins/table.ts';
import type {
  MaterialEntry,
  MaterialPreviewProps,
  TableColumnSelection,
  TableSheetProfile,
} from '../../lib/materials/types.ts';
import { registerMaterialPreviewRenderer } from '../../lib/materials/view-registry.ts';
import { formatByteSize } from '../../lib/materials/workspace-match.ts';
import { parseXlsxSummary } from '../../lib/materials/xlsx-parser.ts';
import { readResearchFileReference, replaceResearchFile } from '../../lib/research-file.ts';
import { readLocalPdfReference, replaceResearchPdf, type ResearchLocalPdf } from '../../lib/research-pdf.ts';
import { useWorkbench } from '../../store.ts';
import { InlinePdfReader } from '../InlinePdfReader.tsx';
import { DatabasePreviewView } from './DatabasePreviewView.tsx';
import { Model3dPreviewView } from './Model3dPreviewView.tsx';
import { RetrieveOriginalButton } from './RetrieveOriginalButton.tsx';
import { SafeMarkdownView } from './SafeMarkdownView.tsx';

export { RetrieveOriginalButton } from './RetrieveOriginalButton.tsx';

function FolderPreviewView(props: MaterialPreviewProps) {
  const entries = props.entries ?? readFolderEntries(props.node);
  const activeEntry = props.entry;

  if (activeEntry) {
    return (
      <div className="wb-folder-drilldown" data-folder-active-entry={activeEntry.id}>
        {props.renderChildEntry ? props.renderChildEntry(activeEntry, { viewMode: props.viewMode, paused: props.paused }) : (
          <div className="wb-file-meta">
            <strong>{activeEntry.path}</strong>
            <span className="wb-pdf-mode-tag">{formatByteSize(activeEntry.size)}</span>
            <RetrieveOriginalButton handleId={activeEntry.handleId} filename={activeEntry.name} />
          </div>
        )}
      </div>
    );
  }

  if (props.viewMode === 'compact') {
    return (
      <div className="wb-material-preview" data-material-preview="folder">
        <div className="wb-pdf-card-title">{folderTitle(props.node)}</div>
        <div className="wb-pdf-mode-tag">{entries.length} 个文件</div>
        {entries.length === 0 ? (
          <div className="wb-empty-line">空文件夹</div>
        ) : (
          <ul className="wb-file-list wb-folder-list">
            {entries.slice(0, 5).map(item => (
              <li key={item.id}><span className="wb-file-entry">{item.path}</span></li>
            ))}
            {entries.length > 5 ? <li className="wb-pdf-mode-tag">另有 {entries.length - 5} 个文件…</li> : null}
          </ul>
        )}
      </div>
    );
  }

  return (
    <div className="wb-material-preview" data-material-preview="folder">
      {props.viewMode === 'expanded' ? (
        <div className="wb-pdf-card-title">{folderTitle(props.node)}</div>
      ) : null}
      <div className="fileList wb-folder-list" data-folder-list="">
        {entries.length === 0 ? (
          <div className="wb-empty-line">空文件夹</div>
        ) : (
          entries.map(item => (
            <button
              key={item.id}
              type="button"
              className="wb-toolbar-btn fileEntry"
              data-folder-entry={item.id}
              onClick={event => {
                event.stopPropagation();
                props.onSelectEntry?.(item.id);
              }}
            >
              {item.path}
            </button>
          ))
        )}
      </div>
    </div>
  );
}

function ImagePreviewBody({
  title,
  imageDataUrl,
  handleId,
  viewMode,
}: {
  title: string;
  imageDataUrl?: string;
  handleId?: string;
  viewMode: MaterialPreviewProps['viewMode'];
}) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    if (imageDataUrl || !handleId) {
      setObjectUrl(null);
      return;
    }
    let disposed = false;
    let created: string | null = null;
    void readStoredMaterialFile(handleId).then(file => {
      if (disposed || !file) return;
      created = URL.createObjectURL(file);
      setObjectUrl(created);
    }).catch(() => {
      if (!disposed) setLoadFailed(true);
    });
    return () => {
      disposed = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [handleId, imageDataUrl]);

  const src = imageDataUrl || objectUrl;
  return (
    <div className="wb-material-preview" data-material-preview="image">
      <div className="wb-pdf-card-title">{title}</div>
      {src ? (
        <div className="wb-excerpt-image-frame">
          <img
            src={src}
            alt={title}
            className={viewMode === 'fullscreen' ? 'wb-fullscreen-img' : 'wb-material-img'}
          />
        </div>
      ) : (
        <div className="wb-pdf-mode-tag">{loadFailed ? '图片预览不可用' : '正在加载图片…'}</div>
      )}
      {viewMode !== 'compact' ? <RetrieveOriginalButton handleId={handleId} filename={title} /> : null}
    </div>
  );
}

function ImagePreviewView(props: MaterialPreviewProps) {
  const preview = props.node.data.materialPreview as { title?: string; imageDataUrl?: string } | undefined;
  const rf = props.node.data.researchFile as { handleId?: string; name?: string } | undefined;
  const title = props.entry?.name ?? preview?.title ?? rf?.name ?? props.node.data.attachmentNames[0] ?? '图片';
  const handleId = props.entry?.handleId ?? rf?.handleId;
  const imageDataUrl = props.entry ? undefined : preview?.imageDataUrl;
  return (
    <ImagePreviewBody
      title={title}
      imageDataUrl={imageDataUrl}
      handleId={handleId}
      viewMode={props.viewMode}
    />
  );
}

function MediaPreviewBody({
  kind,
  title,
  mimeType,
  size,
  handleId,
  viewMode,
}: {
  kind: 'audio' | 'video';
  title: string;
  mimeType?: string;
  size?: number;
  handleId?: string;
  viewMode: MaterialPreviewProps['viewMode'];
}) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!handleId) {
      setObjectUrl(null);
      return;
    }
    let disposed = false;
    let created: string | null = null;
    setError(null);
    void readStoredMaterialFile(handleId).then(file => {
      if (disposed) return;
      if (!file) {
        setError('原文件副本不可用');
        return;
      }
      created = URL.createObjectURL(file);
      setObjectUrl(created);
    }).catch(() => {
      if (!disposed) setError('无法加载媒体文件');
    });
    return () => {
      disposed = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [handleId]);

  return (
    <div className="wb-material-preview" data-material-preview={kind}>
      <div className="wb-pdf-card-title">{title}</div>
      <div className="wb-pdf-mode-tag">
        {mimeType || (kind === 'audio' ? '音频' : '视频')} · {formatByteSize(size)}
      </div>
      {error ? (
        <p role="alert" className="wb-retrieve-error">{error}</p>
      ) : objectUrl ? (
        kind === 'audio' ? (
          <audio controls preload="metadata" src={objectUrl} className="wb-media-audio nodrag nopan" />
        ) : (
          <video controls preload="metadata" src={objectUrl} className="wb-media-video nodrag nopan" />
        )
      ) : (
        <div className="wb-pdf-mode-tag">正在加载媒体…</div>
      )}
      {viewMode !== 'compact' ? <RetrieveOriginalButton handleId={handleId} filename={title} /> : null}
    </div>
  );
}

function createMediaPreviewView(kind: 'audio' | 'video') {
  const label = kind === 'audio' ? '音频' : '视频';
  return function MediaPreviewView(props: MaterialPreviewProps) {
    const preview = props.node.data.materialPreview as { title?: string; mimeType?: string; size?: number } | undefined;
    const rf = props.node.data.researchFile as { handleId?: string; name?: string; mimeType?: string; size?: number } | undefined;
    const title = props.entry?.name ?? preview?.title ?? rf?.name ?? props.node.data.attachmentNames[0] ?? label;
    const mimeType = props.entry?.mimeType ?? rf?.mimeType ?? preview?.mimeType;
    const size = props.entry?.size ?? rf?.size ?? preview?.size;
    const handleId = props.entry?.handleId ?? rf?.handleId;
    return (
      <MediaPreviewBody
        kind={kind}
        title={title}
        mimeType={mimeType}
        size={size}
        handleId={handleId}
        viewMode={props.viewMode}
      />
    );
  };
}

function PdfCardBody({
  nodeId,
  node,
  entry,
  reference,
  viewMode,
  projectId,
  readOnly,
  showReplace,
  pdfHighlight,
  onAfterExcerptSave,
  onNotify,
}: {
  nodeId: string;
  node: MaterialPreviewProps['node'];
  entry?: MaterialEntry;
  reference: ResearchLocalPdf;
  viewMode: MaterialPreviewProps['viewMode'];
  projectId: string | null;
  readOnly: boolean;
  showReplace: boolean;
  pdfHighlight?: MaterialPreviewProps['pdfHighlight'];
  onAfterExcerptSave?: () => void;
  onNotify?: (kind: 'info' | 'success' | 'error', text: string) => void;
}) {
  const updateNodeData = useWorkbench(state => state.updateNodeData);
  const pageKey = entry?.id ?? '__root__';
  const storedPage = node.data.reader?.pages?.[pageKey] ?? 1;
  const [localPage, setLocalPage] = useState(storedPage);
  const activeHighlight = pdfHighlight && (!pdfHighlight.entryId || pdfHighlight.entryId === entry?.id)
    ? pdfHighlight
    : null;

  useEffect(() => {
    setLocalPage(storedPage);
  }, [storedPage]);

  useEffect(() => {
    if (activeHighlight?.page) {
      setLocalPage(activeHighlight.page);
    }
  }, [activeHighlight]);

  const handlePageChange = (nextPage: number) => {
    setLocalPage(nextPage);
    if (!readOnly) {
      updateNodeData(nodeId, {
        reader: {
          ...(node.data.reader ?? {}),
          ...(entry ? { entryId: entry.id } : {}),
          pages: { ...(node.data.reader?.pages ?? {}), [pageKey]: nextPage },
        },
      }, false);
    }
  };

  if (viewMode === 'compact') {
    return (
      <div className="wb-pdf-card-body">
        <div className="wb-pdf-card-title">{reference.name}</div>
        <div className="wb-pdf-card-actions nodrag nopan">
          <span className="wb-pdf-mode-tag">{reference.mode === 'handle' ? '读取文件最新版' : '已保存副本'}</span>
          {typeof reference.size === 'number' ? (
            <span className="wb-pdf-mode-tag">{formatByteSize(reference.size)}</span>
          ) : null}
          {showReplace && projectId && !readOnly ? (
            <label className="wb-toolbar-btn" onClick={event => event.stopPropagation()}>
              替换 PDF
              <input
                type="file"
                accept="application/pdf,.pdf"
                aria-label="替换 PDF"
                style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}
                onChange={event => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  if (file) {
                    void replaceResearchPdf(projectId, nodeId, file).catch(error => {
                      onNotify?.('error', error instanceof Error ? error.message : String(error));
                    });
                  }
                }}
              />
            </label>
          ) : null}
          <RetrieveOriginalButton handleId={reference.handleId} filename={reference.name} />
        </div>
      </div>
    );
  }

  return (
    <>
      {viewMode === 'expanded' && !entry ? <div className="wb-pdf-card-title">{reference.name}</div> : null}
      <InlinePdfReader
        sourceId={nodeId}
        entryId={entry?.id}
        reference={reference}
        page={localPage}
        onPageChange={handlePageChange}
        highlight={activeHighlight}
        readOnly={readOnly}
        projectId={projectId}
        onAfterSave={onAfterExcerptSave}
        showReplace={showReplace}
        onNotify={onNotify}
      />
    </>
  );
}

function PdfPreviewView(props: MaterialPreviewProps) {
  if (props.entry?.handleId) {
    const entryRef: ResearchLocalPdf = {
      version: 1,
      kind: 'local-pdf',
      handleId: props.entry.handleId,
      name: props.entry.name,
      size: props.entry.size,
      mode: 'copy',
    };
    return (
      <PdfCardBody
        nodeId={props.nodeId}
        node={props.node}
        entry={props.entry}
        reference={entryRef}
        viewMode={props.viewMode}
        projectId={props.projectId}
        readOnly={props.readOnly}
        showReplace={false}
        pdfHighlight={props.pdfHighlight}
        onAfterExcerptSave={props.onAfterExcerptSave}
        onNotify={props.onNotify}
      />
    );
  }

  const pdf = readLocalPdfReference(props.node.data.researchFile);
  if (pdf) {
    return (
      <PdfCardBody
        nodeId={props.nodeId}
        node={props.node}
        reference={pdf}
        viewMode={props.viewMode}
        projectId={props.projectId}
        readOnly={props.readOnly}
        showReplace={true}
        pdfHighlight={props.pdfHighlight}
        onAfterExcerptSave={props.onAfterExcerptSave}
        onNotify={props.onNotify}
      />
    );
  }

  const title = props.node.data.attachmentNames[0] ?? props.node.data.question.split('\n')[0] ?? 'PDF';
  return (
    <div className="wb-pdf-card-body">
      <div className="wb-pdf-card-title">{title}</div>
      <div className="wb-pdf-mode-tag">原文件副本不可用</div>
    </div>
  );
}

interface ParsedTableState {
  profile: TableSheetProfile | null;
  sheets: TableSheetProfile[];
  legacyFormat?: 'xls';
  parseError?: string;
}

function TablePreviewBody({
  nodeId,
  node,
  entry,
  viewMode,
  projectId,
  readOnly,
}: {
  nodeId: string;
  node: MaterialPreviewProps['node'];
  entry?: MaterialPreviewProps['entry'];
  viewMode: MaterialPreviewProps['viewMode'];
  projectId: string | null;
  readOnly: boolean;
}) {
  const updateNodeData = useWorkbench(state => state.updateNodeData);
  const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
  const rf = readResearchFileReference(node.data.researchFile);

  const title = entry?.name ?? preview?.title ?? rf?.name ?? node.data.attachmentNames[0] ?? '数据表';
  const mimeType = entry?.mimeType ?? rf?.mimeType ?? preview?.mimeType ?? '';
  const size = entry?.size ?? rf?.size ?? preview?.size;
  const handleId = entry?.handleId ?? rf?.handleId;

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
  const activeProfile = parsedState?.profile
    ?? (entry ? entry.profile : preview?.profile)
    ?? sheets[0]
    ?? null;

  const entryId = entry?.id;
  const hasEntry = Boolean(entry);
  const hasProfile = Boolean(activeProfile);
  const hasParseError = Boolean(parseError);
  const previewRef = useRef(preview);
  useLayoutEffect(() => {
    previewRef.current = preview;
  });
  const handledRetryRef = useRef(0);

  useEffect(() => {
    setParsedState(null);
  }, [handleId, entryId]);

  useEffect(() => {
    if (!handleId || !shouldLoadTablePreview({
      handleId,
      isLegacy,
      retryNonce,
      handledRetryNonce: handledRetryRef.current,
      hasProfile,
      hasParseError,
    })) return;

    let disposed = false;
    setLoading(true);
    void (async () => {
      try {
        const file = await readStoredMaterialFile(handleId);
        if (disposed) return;
        handledRetryRef.current = retryNonce;
        if (!file) {
          setParsedState({ profile: null, sheets: [], parseError: '未能读取本地表格文件。' });
          return;
        }
        if (isLegacyXlsFile(file.name, file.type)) {
          setParsedState({ profile: null, sheets: [], legacyFormat: 'xls' });
          return;
        }
        if (isXlsxFile(file.name, file.type)) {
          const parsed = await parseXlsxSummary(await file.arrayBuffer());
          if (disposed) return;
          setParsedState({ profile: parsed.profile, sheets: parsed.sheets });
          if (!readOnly) {
            const latestNode = useWorkbench.getState().nodes.find(item => item.id === nodeId);
            if (hasEntry && Array.isArray(latestNode?.data.entries)) {
              const nextEntries = latestNode.data.entries.map(item =>
                item.id === entryId ? { ...item, profile: parsed.profile, sheets: parsed.sheets, parseError: undefined } : item,
              );
              updateNodeData(nodeId, { entries: nextEntries }, false);
            } else if (!hasEntry) {
              const latestPreview = (latestNode?.data.materialPreview as CanvasMaterialPreview | undefined) ?? previewRef.current;
              updateNodeData(nodeId, {
                materialPreview: {
                  ...(latestPreview ?? { kind: 'excel', title }),
                  kind: 'excel',
                  title,
                  profile: parsed.profile,
                  sheets: parsed.sheets,
                  parseError: undefined,
                },
              }, false);
            }
          }
          return;
        }
        const raw = await file.text();
        if (disposed) return;
        const prof = parseDelimitedProfile(raw, file.name);
        setParsedState({ profile: prof, sheets: [prof] });
        if (!readOnly) {
          const latestNode = useWorkbench.getState().nodes.find(item => item.id === nodeId);
          if (hasEntry && Array.isArray(latestNode?.data.entries)) {
            const nextEntries = latestNode.data.entries.map(item =>
              item.id === entryId ? { ...item, profile: prof, sheets: [prof], parseError: undefined } : item,
            );
            updateNodeData(nodeId, { entries: nextEntries }, false);
          } else if (!hasEntry) {
            const latestPreview = (latestNode?.data.materialPreview as CanvasMaterialPreview | undefined) ?? previewRef.current;
            updateNodeData(nodeId, {
              materialPreview: {
                ...(latestPreview ?? { kind: 'table', title }),
                kind: 'table',
                title,
                profile: prof,
                sheets: [prof],
                parseError: undefined,
              },
            }, false);
          }
        }
      } catch (caught) {
        if (!disposed) {
          handledRetryRef.current = retryNonce;
          const msg = caught instanceof Error && caught.message
            ? caught.message
            : '未能解析这份表格，请检查文件格式或密码。';
          setParsedState({ profile: null, sheets: [], parseError: msg });
        }
      } finally {
        if (!disposed) setLoading(false);
      }
    })();

    return () => { disposed = true; };
  }, [handleId, isLegacy, retryNonce, hasProfile, hasParseError, readOnly, nodeId, hasEntry, entryId, title, updateNodeData]);

  const columnSelections: TableColumnSelection[] | undefined = entry
    ? entry.columnSelections
    : node.data.columnSelections;

  const selectedIndices = activeProfile
    ? resolveSelectedIndices(activeProfile, columnSelections, entry ? undefined : rf?.selectedColumns)
    : [];
  const selectedSet = new Set(selectedIndices);

  const commitColumnIndices = (nextIndices: number[]) => {
    if (readOnly || !activeProfile) return;
    const nextSelections = upsertSheetColumnSelection(columnSelections, activeProfile.sheetName, nextIndices);
    const nextSelectedNames = [...new Set(nextIndices)]
      .filter(i => i >= 0 && i < activeProfile.columns)
      .sort((a, b) => a - b)
      .map(i => columnLabel(activeProfile, i));

    if (entry && Array.isArray(node.data.entries)) {
      const nextEntries = node.data.entries.map(item =>
        item.id === entry.id ? { ...item, columnSelections: nextSelections } : item,
      );
      updateNodeData(nodeId, { entries: nextEntries });
      return;
    }

    updateNodeData(nodeId, {
      columnSelections: nextSelections,
      ...(rf ? { researchFile: { ...rf, selectedColumns: nextSelectedNames } } : {}),
    });
  };

  const handleSheetChange = (sheetName: string) => {
    const nextSheet = sheets.find(item => item.sheetName === sheetName);
    if (!nextSheet) return;
    setParsedState(prev => ({
      profile: nextSheet,
      sheets: prev?.sheets.length ? prev.sheets : sheets,
    }));
    if (readOnly) return;
    if (entry && Array.isArray(node.data.entries)) {
      const nextEntries = node.data.entries.map(item =>
        item.id === entry.id ? { ...item, profile: nextSheet } : item,
      );
      updateNodeData(nodeId, { entries: nextEntries }, false);
    } else if (!entry) {
      const nextSelectedNames = resolveSelectedIndices(nextSheet, columnSelections, columnSelections !== undefined ? undefined : rf?.selectedColumns)
        .map(i => columnLabel(nextSheet, i));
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
      ? selectedIndices.filter(v => v !== idx)
      : [...selectedIndices, idx];
    commitColumnIndices(next);
  };

  return (
    <div className={`wb-material-preview tableMaterial${viewMode === 'compact' ? ' compactTable' : ''}`} data-material-preview="table">
      <div className="wb-pdf-card-title">{title}</div>
      {!entry && rf ? (
        <div className="wb-pdf-card-actions nodrag nopan">
          <span className="wb-pdf-mode-tag">{rf.name} · {rf.mode === 'handle' ? '读取文件最新版' : '已保存副本'}</span>
          {projectId && !readOnly ? (
            <label className="wb-toolbar-btn" onClick={event => event.stopPropagation()}>
              替换文件
              <input
                type="file"
                aria-label="替换文件"
                style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}
                onChange={event => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  if (file) {
                    void replaceResearchFile(projectId, nodeId, file).then(() => {
                      setParsedState(null);
                      setRetryNonce(n => n + 1);
                    }).catch(caught => {
                      setParsedState({
                        profile: null,
                        sheets: [],
                        parseError: caught instanceof Error ? caught.message : String(caught),
                      });
                    });
                  }
                }}
              />
            </label>
          ) : null}
        </div>
      ) : null}

      {isLegacy ? (
        <div className="wb-table-legacy-xls" data-legacy-xls="">
          <span className="wb-pdf-mode-tag">旧版 .xls · {formatByteSize(size)}</span>
          <p className="wb-pdf-mode-tag">旧版二进制 .xls 暂不支持在线预览，请取回原文件查看。</p>
          <RetrieveOriginalButton handleId={handleId} filename={title} />
        </div>
      ) : loading && !activeProfile ? (
        <p role="status" className="wb-pdf-mode-tag">正在读取表头和样例…</p>
      ) : parseError && !activeProfile ? (
        <div role="alert" className="wb-retrieve-error">
          <p>{parseError}</p>
          <div className="wb-pdf-card-actions">
            <button
              type="button"
              className="wb-toolbar-btn"
              onClick={event => {
                event.stopPropagation();
                setParsedState(null);
                setRetryNonce(n => n + 1);
              }}
            >
              重试
            </button>
            <RetrieveOriginalButton handleId={handleId} filename={title} />
          </div>
        </div>
      ) : activeProfile ? (
        <>
          {sheets.length > 1 ? (
            <label className="sheetPicker nodrag nopan" onClick={event => event.stopPropagation()}>
              工作表
              <select
                aria-label="工作表"
                value={activeProfile.sheetName ?? ''}
                onChange={event => handleSheetChange(event.currentTarget.value)}
              >
                {sheets.map((s, idx) => (
                  <option key={s.sheetName ?? idx} value={s.sheetName ?? ''}>
                    {s.sheetName || `工作表 ${idx + 1}`}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <section className="csvOverview nodrag nopan" data-widget="csv" aria-label={`${title} 数据概览`}>
            <header className="tableWidgetHead">
              数据概览
              {activeProfile.sheetName ? <span>{activeProfile.sheetName}</span> : null}
            </header>
            <p>
              {activeProfile.columns
                ? `这份表有 ${activeProfile.rowCount} 行数据、${activeProfile.columns} 列。`
                : '文件中没有可预览的数据行。'}
              {activeProfile.header.filter(Boolean).length
                ? `字段包括${activeProfile.header.filter(Boolean).slice(0, 3).map(h => `「${h}」`).join('、')}。`
                : ''}
            </p>
            {activeProfile.columns > 0 ? (
              <>
                <div className="csvTabs">
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    aria-pressed={tab === 'rows'}
                    onClick={event => { event.stopPropagation(); setTab('rows'); }}
                  >
                    样例行
                  </button>
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    aria-pressed={tab === 'headers'}
                    onClick={event => { event.stopPropagation(); setTab('headers'); }}
                  >
                    表头
                  </button>
                </div>
                <div className="fieldTools">
                  <span>引用列 {selectedSet.size} / {activeProfile.columns}</span>
                  {tab === 'headers' ? (
                    <>
                      <button
                        type="button"
                        className="wb-toolbar-btn"
                        disabled={readOnly || selectedSet.size === activeProfile.columns}
                        onClick={event => {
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
                        onClick={event => {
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
                <small>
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
          {viewMode !== 'compact' || !rf ? <RetrieveOriginalButton handleId={handleId} filename={title} /> : null}
        </>
      ) : (
        <RetrieveOriginalButton handleId={handleId} filename={title} />
      )}
    </div>
  );
}

function TablePreviewView(props: MaterialPreviewProps) {
  return (
    <TablePreviewBody
      nodeId={props.nodeId}
      node={props.node}
      entry={props.entry}
      viewMode={props.viewMode}
      projectId={props.projectId}
      readOnly={props.readOnly}
    />
  );
}

function TextOrMarkdownPreviewBody({
  kind,
  node,
  entry,
  viewMode,
}: {
  kind: 'markdown' | 'text';
  node: MaterialPreviewProps['node'];
  entry?: MaterialPreviewProps['entry'];
  viewMode: MaterialPreviewProps['viewMode'];
}) {
  const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
  const rf = readResearchFileReference(node.data.researchFile);
  const [fullText, setFullText] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const handleId = entry?.handleId ?? rf?.handleId;
  const hasEntry = Boolean(entry);
  const hasPreviewText = Boolean(preview?.text);

  useEffect(() => {
    if (!handleId) {
      setFullText(null);
      setLoadFailed(false);
      return;
    }
    let disposed = false;
    setLoadFailed(false);
    void readStoredMaterialFile(handleId).then(async file => {
      if (disposed) return;
      if (!file) {
        if (!hasPreviewText || hasEntry) setLoadFailed(true);
        return;
      }
      const raw = await file.text();
      if (!disposed) {
        setFullText(kind === 'text' ? formatTextPreviewContent(raw, file.name, file.type) : raw);
      }
    }).catch(() => {
      if (!disposed && (!hasPreviewText || hasEntry)) setLoadFailed(true);
    });
    return () => { disposed = true; };
  }, [handleId, hasEntry, hasPreviewText, kind]);

  const title = entry?.name ?? preview?.title ?? rf?.name ?? node.data.attachmentNames[0] ?? (kind === 'markdown' ? '文档' : '文本');
  const rawText = entry ? fullText : (fullText ?? preview?.text ?? null);

  return (
    <div className="wb-material-preview" data-material-preview={kind}>
      <div className="wb-pdf-card-title">{title}</div>
      {!entry && rf ? (
        <div className="wb-pdf-mode-tag">{rf.name} · {rf.mode === 'handle' ? '读取文件最新版' : '已保存副本'}</div>
      ) : null}
      {loadFailed && rawText === null ? (
        <p role="alert" className="wb-retrieve-error">未能读取本地文件。</p>
      ) : rawText !== null && rawText !== undefined ? (
        kind === 'markdown' ? (
          <SafeMarkdownView text={rawText} />
        ) : (
          <pre className="wb-material-text-preview markdownText">{rawText}</pre>
        )
      ) : (
        <div className="wb-pdf-mode-tag">正在读取…</div>
      )}
      {viewMode !== 'compact' ? <RetrieveOriginalButton handleId={handleId} filename={title} /> : null}
    </div>
  );
}

function createTextPreviewView(kind: 'markdown' | 'text') {
  return function TextPreviewView(props: MaterialPreviewProps) {
    return (
      <TextOrMarkdownPreviewBody
        kind={kind}
        node={props.node}
        entry={props.entry}
        viewMode={props.viewMode}
      />
    );
  };
}

function GenericFilePreviewView(props: MaterialPreviewProps) {
  const rf = readResearchFileReference(props.node.data.researchFile);
  const preview = props.node.data.materialPreview as CanvasMaterialPreview | undefined;
  const title = props.entry?.name ?? preview?.title ?? rf?.name ?? props.node.data.attachmentNames[0] ?? '未命名文件';
  const mimeType = props.entry?.mimeType ?? rf?.mimeType ?? preview?.mimeType;
  const size = props.entry?.size ?? rf?.size ?? preview?.size ?? preview?.entries?.[0]?.size;
  const handleId = props.entry?.handleId ?? rf?.handleId;

  return (
    <div className="wb-material-preview" data-material-preview="file">
      <div className="wb-pdf-card-title">{title}</div>
      {!props.entry && rf ? (
        <div className="wb-pdf-mode-tag">{rf.name} · {rf.mode === 'handle' ? '读取文件最新版' : '已保存副本'}</div>
      ) : null}
      <div className="wb-pdf-mode-tag">
        {mimeType || '本地文件'} · {formatByteSize(size)}
      </div>
      {props.viewMode !== 'compact' || handleId ? (
        <RetrieveOriginalButton handleId={handleId} filename={title} />
      ) : null}
    </div>
  );
}

let registered = false;

export function ensureBuiltinMaterialViewsRegistered(): void {
  if (registered) return;
  registered = true;
  registerMaterialPreviewRenderer('folder', props => <FolderPreviewView {...props} />);
  registerMaterialPreviewRenderer('image', props => <ImagePreviewView {...props} />);
  const AudioView = createMediaPreviewView('audio');
  const VideoView = createMediaPreviewView('video');
  registerMaterialPreviewRenderer('audio', props => <AudioView {...props} />);
  registerMaterialPreviewRenderer('video', props => <VideoView {...props} />);
  registerMaterialPreviewRenderer('pdf', props => <PdfPreviewView {...props} />);
  registerMaterialPreviewRenderer('table', props => <TablePreviewView {...props} />);
  registerMaterialPreviewRenderer('excel', props => <TablePreviewView {...props} />);
  const MarkdownView = createTextPreviewView('markdown');
  const TextView = createTextPreviewView('text');
  registerMaterialPreviewRenderer('markdown', props => <MarkdownView {...props} />);
  registerMaterialPreviewRenderer('text', props => <TextView {...props} />);
  registerMaterialPreviewRenderer('model3d', props => <Model3dPreviewView {...props} />);
  registerMaterialPreviewRenderer('database', props => <DatabasePreviewView {...props} />);
  registerMaterialPreviewRenderer('file', props => <GenericFilePreviewView {...props} />);
}
