import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  parseDelimitedProfile,
  type CanvasMaterialPreview,
} from '../../lib/canvas-material-import.ts';
import { folderTitle, readFolderEntries } from '../../lib/materials/plugins/folder.ts';
import { extractMarkdownOutline } from '../../lib/materials/plugins/markdown.ts';
import { updateNodePageRanges } from '../../lib/materials/page-ranges.ts';
import { formatTextPreviewContent } from '../../lib/materials/plugins/text.ts';
import {
  columnLabel,
  isLegacyXlsFile,
  isXlsxFile,
  resolveSelectedIndices,
  upsertSheetColumnSelection,
} from '../../lib/materials/plugins/table.ts';
import {
  loadSourceBytes,
  loadSourceTextSlice,
  resolveSourceTargetDescriptor,
  type SourceLoadErrorCode,
} from '../../lib/materials/source-loader.ts';
import {
  countLinesInText,
  decodeTextBytes,
  formatEncodingDisplayLabel,
  isProbablyBinaryBytes,
} from '../../lib/materials/text-encoding.ts';
import type {
  MaterialEntry,
  MaterialPreviewProps,
  SourceExcerptAnchor,
  SourceHighlightTarget,
  TableColumnSelection,
  TableSheetProfile,
} from '../../lib/materials/types.ts';
import { registerMaterialPreviewRenderer } from '../../lib/materials/view-registry.ts';
import { formatByteSize } from '../../lib/materials/workspace-match.ts';
import { parseXlsxSummary } from '../../lib/materials/xlsx-parser.ts';
import { readResearchFileReference } from '../../lib/research-file.ts';
import { readLocalPdfReference, type ResearchLocalPdf } from '../../lib/research-pdf.ts';
import { useWorkbench } from '../../store.ts';
import { InlinePdfReader } from '../InlinePdfReader.tsx';
import { DatabasePreviewView } from './DatabasePreviewView.tsx';
import { HtmlPreviewView } from './HtmlPreviewView.tsx';
import { Model3dPreviewView } from './Model3dPreviewView.tsx';
import { RetrieveOriginalButton } from './RetrieveOriginalButton.tsx';
import { SafeMarkdownView } from './SafeMarkdownView.tsx';
import { SourceDegradationCard } from './SourceDegradationCard.tsx';

export { RetrieveOriginalButton } from './RetrieveOriginalButton.tsx';

const MAX_READER_TEXT_BYTES = 512 * 1024;
const MAX_READER_CSV_BYTES = 256 * 1024;

function FolderPreviewView(props: MaterialPreviewProps) {
  const entries = props.entries ?? readFolderEntries(props.node);
  const activeEntry = props.entry;
  const onDetach = props.readerContext?.onDetachFolderEntry;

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

  return (
    <div className="wb-material-preview wb-reader-folder-view" data-material-preview="folder">
      <div className="wb-reader-folder-summary">
        <strong>{folderTitle(props.node)}</strong>
        <span className="wb-source-chip wb-tabular">{entries.length} 个文件</span>
      </div>
      <div className="fileList wb-folder-list wb-reader-folder-list" data-folder-list="">
        {entries.length === 0 ? (
          <div className="wb-empty-line">空文件夹</div>
        ) : (
          entries.map((item) => (
            <div key={item.id} className="wb-reader-folder-row" data-folder-row={item.id}>
              <button
                type="button"
                className="wb-reader-folder-open-btn fileEntry"
                data-folder-entry={item.id}
                onClick={(event) => {
                  event.stopPropagation();
                  props.onSelectEntry?.(item.id);
                }}
              >
                <span className="wb-reader-folder-entry-path">{item.path}</span>
                <span className="wb-source-meta-inline wb-tabular">{formatByteSize(item.size)}</span>
              </button>
              {onDetach && !props.readOnly ? (
                <button
                  type="button"
                  className="wb-toolbar-btn wb-reader-detach-btn"
                  data-folder-detach-entry={item.id}
                  title="将此子文件拆出为画布上的独立引用资料卡"
                  onClick={(event) => {
                    event.stopPropagation();
                    onDetach(item);
                  }}
                >
                  拆出为独立引用资料卡
                </button>
              ) : null}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function ImagePreviewBody(props: MaterialPreviewProps) {
  const preview = props.node.data.materialPreview as { title?: string; imageDataUrl?: string } | undefined;
  const desc = resolveSourceTargetDescriptor({
    node: props.node,
    entry: props.entry,
    workspaceId: props.workspaceId ?? props.readerContext?.workspaceId,
  });
  const imageDataUrl = props.entry ? undefined : preview?.imageDataUrl;
  const workspaceId = props.workspaceId ?? props.readerContext?.workspaceId;
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loadFailure, setLoadFailure] = useState<{ code: SourceLoadErrorCode; message: string } | null>(null);

  const nodeRef = useRef(props.node);
  const entryRef = useRef(props.entry);
  useLayoutEffect(() => {
    nodeRef.current = props.node;
    entryRef.current = props.entry;
  });

  const loadKey = `${props.nodeId}:${props.entry?.id ?? ''}:${desc.resolvedPath}:${desc.handleId ?? ''}:${workspaceId ?? ''}`;

  useEffect(() => {
    if (imageDataUrl) {
      setObjectUrl(null);
      setLoadFailure(null);
      return undefined;
    }
    let disposed = false;
    let created: string | null = null;
    setLoadFailure(null);
    void loadSourceBytes({
      node: nodeRef.current,
      entry: entryRef.current,
      workspaceId,
    }).then((res) => {
      if (disposed) return;
      if (!res.ok) {
        setLoadFailure({ code: res.code, message: res.message });
        return;
      }
      const copy = new Uint8Array(res.bytes.byteLength);
      copy.set(res.bytes);
      const blob = new Blob([copy], { type: res.mimeType || 'image/png' });
      created = URL.createObjectURL(blob);
      setObjectUrl(created);
    }).catch(() => {
      if (!disposed) setLoadFailure({ code: 'unreadable', message: '图片预览不可用' });
    });
    return () => {
      disposed = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [imageDataUrl, loadKey, workspaceId]);

  const src = imageDataUrl || objectUrl;
  if (loadFailure && !src) {
    return (
      <SourceDegradationCard
        title={desc.name}
        formatLabel="图片"
        size={desc.size}
        code={loadFailure.code}
        reason={loadFailure.message}
        resolvedPath={desc.hasWorkspacePath ? desc.resolvedPath : undefined}
        canOpenSystemApp={Boolean(props.readerContext?.onOpenSystemApp)}
        handleId={desc.handleId}
        onOpenSystemApp={() => props.readerContext?.onOpenSystemApp(props.entry)}
      />
    );
  }

  return (
    <div className="wb-material-preview" data-material-preview="image">
      {src ? (
        <div className="wb-excerpt-image-frame">
          <img
            src={src}
            alt={desc.name}
            className={props.viewMode === 'fullscreen' ? 'wb-fullscreen-img' : 'wb-material-img'}
          />
        </div>
      ) : (
        <div className="wb-pdf-mode-tag">正在加载图片…</div>
      )}
    </div>
  );
}

function MediaPreviewBody({
  kind,
  props,
}: {
  kind: 'audio' | 'video';
  props: MaterialPreviewProps;
}) {
  const workspaceId = props.workspaceId ?? props.readerContext?.workspaceId;
  const desc = resolveSourceTargetDescriptor({
    node: props.node,
    entry: props.entry,
    workspaceId,
  });
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loadFailure, setLoadFailure] = useState<{ code: SourceLoadErrorCode; message: string } | null>(null);

  const nodeRef = useRef(props.node);
  const entryRef = useRef(props.entry);
  useLayoutEffect(() => {
    nodeRef.current = props.node;
    entryRef.current = props.entry;
  });

  const loadKey = `${props.nodeId}:${props.entry?.id ?? ''}:${desc.resolvedPath}:${desc.handleId ?? ''}:${workspaceId ?? ''}`;

  useEffect(() => {
    let disposed = false;
    let created: string | null = null;
    setObjectUrl(null);
    setLoadFailure(null);
    void loadSourceBytes({
      node: nodeRef.current,
      entry: entryRef.current,
      workspaceId,
    }).then((res) => {
      if (disposed) return;
      if (!res.ok) {
        setLoadFailure({ code: res.code, message: res.message });
        return;
      }
      const copy = new Uint8Array(res.bytes.byteLength);
      copy.set(res.bytes);
      const blob = new Blob([copy], { type: res.mimeType || (kind === 'audio' ? 'audio/mpeg' : 'video/mp4') });
      created = URL.createObjectURL(blob);
      setObjectUrl(created);
    }).catch(() => {
      if (!disposed) setLoadFailure({ code: 'unreadable', message: '无法加载媒体文件' });
    });
    return () => {
      disposed = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [kind, loadKey, workspaceId]);

  if (loadFailure) {
    return (
      <SourceDegradationCard
        title={desc.name}
        formatLabel={kind === 'audio' ? '音频' : '视频'}
        size={desc.size}
        code={loadFailure.code}
        reason={loadFailure.message}
        resolvedPath={desc.hasWorkspacePath ? desc.resolvedPath : undefined}
        canOpenSystemApp={Boolean(props.readerContext?.onOpenSystemApp)}
        handleId={desc.handleId}
        onOpenSystemApp={() => props.readerContext?.onOpenSystemApp(props.entry)}
      />
    );
  }

  return (
    <div className="wb-material-preview" data-material-preview={kind}>
      <div className="wb-pdf-mode-tag">
        {desc.mimeType || (kind === 'audio' ? '音频' : '视频')} · {formatByteSize(desc.size)}
      </div>
      {objectUrl ? (
        kind === 'audio' ? (
          <audio controls preload="metadata" src={objectUrl} className="wb-media-audio nodrag nopan" />
        ) : (
          <video controls preload="metadata" src={objectUrl} className="wb-media-video nodrag nopan" />
        )
      ) : (
        <div className="wb-pdf-mode-tag">正在加载媒体…</div>
      )}
    </div>
  );
}

function createMediaPreviewView(kind: 'audio' | 'video') {
  return function MediaPreviewView(props: MaterialPreviewProps) {
    return <MediaPreviewBody kind={kind} props={props} />;
  };
}

function PdfCardBody({
  nodeId,
  node,
  entry,
  workspaceId,
  reference,
  projectId,
  readOnly,
  showReplace,
  pdfHighlight,
  readerContext,
  onAfterExcerptSave,
  onNotify,
}: {
  nodeId: string;
  node: MaterialPreviewProps['node'];
  entry?: MaterialEntry;
  workspaceId?: string | null;
  reference: ResearchLocalPdf;
  projectId: string | null;
  readOnly: boolean;
  showReplace: boolean;
  pdfHighlight?: MaterialPreviewProps['pdfHighlight'];
  readerContext?: MaterialPreviewProps['readerContext'];
  onAfterExcerptSave?: () => void;
  onNotify?: (kind: 'info' | 'success' | 'error', text: string) => void;
}) {
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const pageKey = entry?.id ?? '__root__';
  const storedPage = readerContext?.readerMemory?.pages?.[pageKey]
    ?? node.data.reader?.pages?.[pageKey]
    ?? 1;
  const [localPage, setLocalPage] = useState(storedPage);
  const activeHighlight = pdfHighlight && (!pdfHighlight.entryId || pdfHighlight.entryId === entry?.id)
    ? pdfHighlight
    : null;

  useEffect(() => {
    setLocalPage(storedPage);
  }, [storedPage, nodeId, pageKey]);

  useEffect(() => {
    if (activeHighlight?.page) {
      setLocalPage(activeHighlight.page);
    }
  }, [activeHighlight]);

  const handlePageChange = (nextPage: number) => {
    setLocalPage(nextPage);
    if (readerContext) {
      readerContext.onUpdateReaderMemory({
        page: nextPage,
        pages: { [pageKey]: nextPage },
        ...(entry ? { entryId: entry.id } : {}),
      }, !readOnly);
      return;
    }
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

  const pageRanges = entry ? entry.structuralRange?.pageRanges : node.data.structuralRange?.pageRanges;

  return (
    <InlinePdfReader
      sourceId={nodeId}
      entryId={entry?.id}
      node={node}
      entry={entry}
      workspaceId={workspaceId}
      reference={reference}
      page={localPage}
      onPageChange={handlePageChange}
      pageRanges={pageRanges}
      onPageRangesChange={(nextRanges) => {
        if (readOnly) return;
        updateNodePageRanges(nodeId, nextRanges, {
          ...(entry ? { entryId: entry.id } : {}),
          ...(typeof (entry?.pageCount ?? node.data.pageCount) === 'number'
            ? { maxPage: entry?.pageCount ?? node.data.pageCount }
            : {}),
        });
      }}
      highlight={activeHighlight}
      readOnly={readOnly}
      projectId={projectId}
      onAfterSave={onAfterExcerptSave}
      showReplace={showReplace}
      onNotify={onNotify}
      onLoadedMetadata={(meta) => {
        readerContext?.onRefreshMetadata({
          pageCount: meta.pageCount,
          fileVersion: meta.fileVersion,
        });
      }}
      onOpenSystemApp={readerContext ? () => readerContext.onOpenSystemApp(entry) : undefined}
      onReportDegradation={readerContext?.onReportDegradation}
    />
  );
}

function PdfPreviewView(props: MaterialPreviewProps) {
  const workspaceId = props.workspaceId ?? props.readerContext?.workspaceId;
  const desc = resolveSourceTargetDescriptor({
    node: props.node,
    entry: props.entry,
    workspaceId,
  });

  if (props.entry) {
    const entryRef: ResearchLocalPdf = {
      version: 1,
      kind: 'local-pdf',
      handleId: props.entry.handleId ?? '',
      name: props.entry.name,
      size: props.entry.size,
      mode: props.entry.handleId ? 'copy' : 'reference',
    };
    return (
      <PdfCardBody
        nodeId={props.nodeId}
        node={props.node}
        entry={props.entry}
        workspaceId={workspaceId}
        reference={entryRef}
        projectId={props.projectId}
        readOnly={props.readOnly}
        showReplace={false}
        pdfHighlight={props.pdfHighlight}
        readerContext={props.readerContext}
        onAfterExcerptSave={props.onAfterExcerptSave}
        onNotify={props.onNotify}
      />
    );
  }

  const pdf = readLocalPdfReference(props.node.data.researchFile);
  if (pdf || desc.hasWorkspacePath) {
    const effectiveRef: ResearchLocalPdf = pdf ?? {
      version: 1,
      kind: 'local-pdf',
      handleId: '',
      name: desc.name,
      ...(typeof desc.size === 'number' ? { size: desc.size } : {}),
      mode: desc.sourceOrigin === 'workspace-ref' ? 'reference' : 'copy',
    };
    return (
      <PdfCardBody
        nodeId={props.nodeId}
        node={props.node}
        workspaceId={workspaceId}
        reference={effectiveRef}
        projectId={props.projectId}
        readOnly={props.readOnly}
        showReplace={false}
        pdfHighlight={props.pdfHighlight}
        readerContext={props.readerContext}
        onAfterExcerptSave={props.onAfterExcerptSave}
        onNotify={props.onNotify}
      />
    );
  }

  return (
    <SourceDegradationCard
      title={desc.name}
      formatLabel="PDF"
      size={desc.size}
      code="missing"
      reason="PDF 原文件副本不可用。"
      canOpenSystemApp={Boolean(props.readerContext?.onOpenSystemApp)}
      onOpenSystemApp={() => props.readerContext?.onOpenSystemApp()}
    />
  );
}

interface ParsedTableState {
  profile: TableSheetProfile | null;
  sheets: TableSheetProfile[];
  encoding?: string;
  legacyFormat?: 'xls';
  errorCode?: SourceLoadErrorCode;
  parseError?: string;
}

function classifyTableError(message: string): SourceLoadErrorCode {
  if (/加密|密码|encrypted|password/i.test(message)) return 'encrypted';
  if (/旧版|\.xls/i.test(message)) return 'legacy-binary';
  return 'corrupted';
}

function TablePreviewBody(props: MaterialPreviewProps) {
  const { nodeId, node, entry, readOnly, readerContext } = props;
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
  const readerContextRef = useRef(readerContext);
  useLayoutEffect(() => {
    previewRef.current = preview;
    nodeRef.current = node;
    entryRef.current = entry;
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
    if (retryNonce === 0 && desc.sourceOrigin !== 'workspace-ref' && initialSheets.length > 0 && !parseError) {
      return undefined;
    }

    let disposed = false;
    setLoading(true);
    void (async () => {
      try {
        const isWorkbook = isXlsxFile(title, mimeType);
        const loaded = await loadSourceBytes(
          { node: nodeRef.current, entry: entryRef.current, workspaceId },
          isWorkbook ? {} : { length: MAX_READER_CSV_BYTES },
        );
        if (disposed) return;
        if (!loaded.ok) {
          setParsedState({
            profile: null,
            sheets: [],
            errorCode: loaded.code,
            parseError: loaded.message,
          });
          return;
        }
        if (isLegacyXlsFile(loaded.name, loaded.mimeType ?? mimeType)) {
          setParsedState({ profile: null, sheets: [], legacyFormat: 'xls' });
          return;
        }
        if (isWorkbook) {
          const copy = new Uint8Array(loaded.bytes.byteLength);
          copy.set(loaded.bytes);
          const parsed = await parseXlsxSummary(copy.buffer);
          if (disposed) return;
          setParsedState({ profile: parsed.profile, sheets: parsed.sheets });
          readerContextRef.current?.onRefreshMetadata({ fileVersion: loaded.fileVersion });
          if (!readOnly) {
            const latestNode = useWorkbench.getState().nodes.find((item) => item.id === nodeId);
            if (hasEntry && Array.isArray(latestNode?.data.entries)) {
              const nextEntries = latestNode.data.entries.map((item) => (
                item.id === entryId ? { ...item, profile: parsed.profile, sheets: parsed.sheets, parseError: undefined } : item
              ));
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
        const decoded = decodeTextBytes(loaded.bytes, { sourceTruncated: loaded.truncated });
        const prof = parseDelimitedProfile(decoded.text, loaded.name);
        setParsedState({
          profile: prof,
          sheets: [prof],
          ...(!decoded.isUtf8 ? { encoding: decoded.encoding } : {}),
        });
        readerContextRef.current?.onRefreshMetadata({
          fileVersion: loaded.fileVersion,
          ...(!decoded.isUtf8 ? { encoding: decoded.encoding } : {}),
        });
        if (!readOnly) {
          const latestNode = useWorkbench.getState().nodes.find((item) => item.id === nodeId);
          if (hasEntry && Array.isArray(latestNode?.data.entries)) {
            const nextEntries = latestNode.data.entries.map((item) => (
              item.id === entryId
                ? { ...item, profile: prof, sheets: [prof], ...(!decoded.isUtf8 ? { encoding: decoded.encoding } : {}), parseError: undefined }
                : item
            ));
            updateNodeData(nodeId, { entries: nextEntries }, false);
          } else if (!hasEntry) {
            const latestPreview = (latestNode?.data.materialPreview as CanvasMaterialPreview | undefined) ?? previewRef.current;
            updateNodeData(nodeId, {
              ...(!decoded.isUtf8 ? { encoding: decoded.encoding } : {}),
              materialPreview: {
                ...(latestPreview ?? { kind: 'table', title }),
                kind: 'table',
                title,
                ...(!decoded.isUtf8 ? { encoding: decoded.encoding } : {}),
                profile: prof,
                sheets: [prof],
                parseError: undefined,
              },
            }, false);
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

  const selectedIndices = activeProfile
    ? resolveSelectedIndices(activeProfile, columnSelections, entry ? undefined : rf?.selectedColumns)
    : [];
  const selectedSet = new Set(selectedIndices);

  const commitColumnIndices = (nextIndices: number[]) => {
    if (readOnly || !activeProfile) return;
    const nextSelections = upsertSheetColumnSelection(columnSelections, activeProfile.sheetName, nextIndices);
    const nextSelectedNames = [...new Set(nextIndices)]
      .filter((i) => i >= 0 && i < activeProfile.columns)
      .sort((a, b) => a - b)
      .map((i) => columnLabel(activeProfile, i));

    if (entry && Array.isArray(node.data.entries)) {
      const nextEntries = node.data.entries.map((item) => (
        item.id === entry.id ? { ...item, columnSelections: nextSelections } : item
      ));
      updateNodeData(nodeId, { entries: nextEntries });
      return;
    }

    updateNodeData(nodeId, {
      columnSelections: nextSelections,
      ...(rf ? { researchFile: { ...rf, selectedColumns: nextSelectedNames } } : {}),
    });
  };

  const handleSheetChange = (sheetName: string) => {
    const nextSheet = sheets.find((item) => (item.sheetName ?? '') === sheetName);
    if (!nextSheet) return;
    setParsedState((prev) => ({
      profile: nextSheet,
      sheets: prev?.sheets.length ? prev.sheets : sheets,
      encoding: prev?.encoding,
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

  const encodingLabel = formatEncodingDisplayLabel(parsedState?.encoding ?? entry?.encoding ?? node.data.encoding ?? preview?.encoding);

  if (isLegacy) {
    return (
      <SourceDegradationCard
        title={title}
        formatLabel="表格"
        size={size}
        code="legacy-binary"
        legacyFormat="xls"
        resolvedPath={desc.hasWorkspacePath ? desc.resolvedPath : undefined}
        canOpenSystemApp={Boolean(readerContext?.onOpenSystemApp)}
        handleId={handleId}
        onOpenSystemApp={() => readerContext?.onOpenSystemApp(entry)}
      />
    );
  }

  if (parseError && !activeProfile) {
    return (
      <SourceDegradationCard
        title={title}
        formatLabel="表格"
        size={size}
        code={parsedState?.errorCode ?? classifyTableError(parseError)}
        reason={parseError}
        resolvedPath={desc.hasWorkspacePath ? desc.resolvedPath : undefined}
        canOpenSystemApp={Boolean(readerContext?.onOpenSystemApp)}
        handleId={handleId}
        onOpenSystemApp={() => readerContext?.onOpenSystemApp(entry)}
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
          </div>
          <section className="csvOverview nodrag nopan" data-widget="csv" aria-label={`${title} 数据概览`}>
            <header className="tableWidgetHead">
              数据概览
              {activeProfile.sheetName ? <span>{activeProfile.sheetName}</span> : null}
            </header>
            <p className="wb-tabular">
              {activeProfile.columns
                ? `这份表有 ${activeProfile.rowCount} 行数据、${activeProfile.columns} 列。`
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

function TablePreviewView(props: MaterialPreviewProps) {
  return <TablePreviewBody {...props} />;
}

function readClosestHeadingFromNode(container: HTMLElement, anchorNode: Node | null): { headingId?: string; headingText?: string } {
  if (!anchorNode) return {};
  const targetEl = anchorNode instanceof HTMLElement ? anchorNode : anchorNode.parentElement;
  if (!targetEl || !container.contains(targetEl)) return {};
  const headings = [...container.querySelectorAll<HTMLElement>('[data-heading-id]')];
  let matched: HTMLElement | null = null;
  for (const h of headings) {
    const rel = h.compareDocumentPosition(targetEl);
    if (h === targetEl || (rel & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 || (rel & Node.DOCUMENT_POSITION_CONTAINED_BY) !== 0) {
      matched = h;
    } else {
      break;
    }
  }
  if (!matched) return {};
  return {
    headingId: matched.dataset.headingId || undefined,
    headingText: matched.dataset.headingText || matched.textContent?.trim() || undefined,
  };
}

function readLineRangeFromSelection(container: HTMLElement, sel: Selection): { startLine?: number; endLine?: number } {
  const getLine = (node: Node | null): number | undefined => {
    const el = node instanceof HTMLElement ? node : node?.parentElement;
    const lineEl = el?.closest<HTMLElement>('[data-line-number]');
    if (!lineEl || !container.contains(lineEl)) return undefined;
    const n = Number.parseInt(lineEl.dataset.lineNumber ?? '', 10);
    return Number.isFinite(n) && n >= 1 ? n : undefined;
  };
  const a = getLine(sel.anchorNode);
  const b = getLine(sel.focusNode);
  if (a === undefined && b === undefined) return {};
  const start = Math.min(a ?? b!, b ?? a!);
  const end = Math.max(a ?? b!, b ?? a!);
  return { startLine: start, endLine: end };
}

function TextOrMarkdownPreviewBody({
  kind,
  props,
}: {
  kind: 'markdown' | 'text';
  props: MaterialPreviewProps;
}) {
  const { node, entry, readOnly, readerContext } = props;
  const workspaceId = props.workspaceId ?? readerContext?.workspaceId;
  const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
  const desc = resolveSourceTargetDescriptor({ node, entry, workspaceId });
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [loadedText, setLoadedText] = useState<string | null>(null);
  const [encoding, setEncoding] = useState<string | undefined>(undefined);
  const [truncated, setTruncated] = useState(false);
  const [loadFailure, setLoadFailure] = useState<{ code: SourceLoadErrorCode; message: string } | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [selectionCapture, setSelectionCapture] = useState<{ text: string; anchor: SourceExcerptAnchor } | null>(null);

  const nodeRef = useRef(node);
  const entryRef = useRef(entry);
  const readerContextRef = useRef(readerContext);
  useLayoutEffect(() => {
    nodeRef.current = node;
    entryRef.current = entry;
    readerContextRef.current = readerContext;
  });

  const loadKey = `${props.nodeId}:${entry?.id ?? ''}:${desc.resolvedPath}:${desc.handleId ?? ''}:${workspaceId ?? ''}:${retryNonce}`;

  useEffect(() => {
    let disposed = false;
    setLoadedText(null);
    setLoadFailure(null);
    setSelectionCapture(null);

    void loadSourceTextSlice(
      { node: nodeRef.current, entry: entryRef.current, workspaceId },
      { maxBytes: MAX_READER_TEXT_BYTES },
    ).then((res) => {
      if (disposed) return;
      if (!res.ok) {
        // Legacy fallback ONLY if older canvas still had cached text in memory.
        if (!entryRef.current && typeof preview?.text === 'string' && preview.text.length > 0) {
          setLoadedText(preview.text);
          return;
        }
        setLoadFailure({ code: res.code, message: res.message });
        return;
      }
      if (isProbablyBinaryBytes(res.bytes, res.decoded)) {
        setLoadFailure({
          code: 'corrupted',
          message: '文件内容包含二进制字节，无法按纯文本安全预览，请使用系统默认应用打开。',
        });
        return;
      }
      const raw = res.decoded.text;
      const formatted = kind === 'text' ? formatTextPreviewContent(raw, res.name, res.mimeType ?? '') : raw;
      setLoadedText(formatted);
      setEncoding(res.decoded.isUtf8 ? undefined : res.decoded.encoding);
      setTruncated(res.decoded.truncated);

      const lineCount = countLinesInText(raw);
      const outline = kind === 'markdown' ? extractMarkdownOutline(raw) : undefined;
      readerContextRef.current?.onRefreshMetadata({
        fileVersion: res.fileVersion,
        lineCount,
        ...(!res.decoded.isUtf8 ? { encoding: res.decoded.encoding } : { encoding: undefined }),
        ...(outline && outline.length > 0 ? { outline } : {}),
      });
    }).catch(() => {
      if (!disposed) {
        setLoadFailure({ code: 'unreadable', message: '未能读取文本内容。' });
      }
    });

    return () => { disposed = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadKey, kind, workspaceId]);

  const highlight: SourceHighlightTarget | null = props.sourceHighlight ?? readerContext?.sourceHighlight ?? null;
  const activeAnchor = highlight && (!highlight.entryId || highlight.entryId === entry?.id)
    ? highlight.anchor
    : undefined;

  // Auto-scroll highlighted heading/line/quote into view when loaded.
  useEffect(() => {
    if (!activeAnchor || !loadedText || !containerRef.current) return;
    const match = containerRef.current.querySelector<HTMLElement>('[data-source-highlight-match="true"]');
    if (match && typeof match.scrollIntoView === 'function') {
      match.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeAnchor, loadedText, highlight?.nonce]);

  const handleCaptureSelection = () => {
    if (readOnly || !readerContext?.onCreateTextExcerpt || !containerRef.current) {
      setSelectionCapture(null);
      return;
    }
    const root = containerRef.current.getRootNode() as (ShadowRoot & { getSelection?: () => Selection | null }) | Document;
    const sel = (typeof (root as { getSelection?: () => Selection | null }).getSelection === 'function'
      ? (root as { getSelection: () => Selection | null }).getSelection()
      : null) ?? window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionCapture(null);
      return;
    }
    if (!containerRef.current.contains(sel.anchorNode) && !containerRef.current.contains(sel.focusNode)) {
      setSelectionCapture(null);
      return;
    }
    const text = sel.toString().trim();
    if (!text) {
      setSelectionCapture(null);
      return;
    }
    const anchor: SourceExcerptAnchor = kind === 'markdown'
      ? { ...readClosestHeadingFromNode(containerRef.current, sel.anchorNode), quote: text.slice(0, 240) }
      : { ...readLineRangeFromSelection(containerRef.current, sel), quote: text.slice(0, 240) };
    setSelectionCapture({ text, anchor });
  };

  if (loadFailure && loadedText === null) {
    return (
      <SourceDegradationCard
        title={desc.name}
        formatLabel={kind === 'markdown' ? '文档' : '文本'}
        size={desc.size}
        code={loadFailure.code}
        reason={loadFailure.message}
        resolvedPath={desc.hasWorkspacePath ? desc.resolvedPath : undefined}
        canOpenSystemApp={Boolean(readerContext?.onOpenSystemApp)}
        handleId={desc.handleId}
        onOpenSystemApp={() => readerContext?.onOpenSystemApp(entry)}
        onRetry={() => setRetryNonce((n) => n + 1)}
      />
    );
  }

  const encodingLabel = formatEncodingDisplayLabel(encoding ?? entry?.encoding ?? node.data.encoding);
  const lines = kind === 'text' && loadedText !== null ? loadedText.replace(/\r\n?/g, '\n').split('\n') : [];

  return (
    <div
      ref={containerRef}
      className="wb-material-preview wb-reader-text-container"
      data-material-preview={kind}
      onMouseUp={handleCaptureSelection}
      onKeyUp={handleCaptureSelection}
    >
      <div className="wb-reader-text-meta-bar">
        {encodingLabel ? (
          <span className="wb-source-chip" data-reader-encoding={encodingLabel}>编码：{encodingLabel}</span>
        ) : null}
        {truncated ? (
          <span className="wb-source-chip">已按前 512 KB 限流预览</span>
        ) : null}
        {selectionCapture && readerContext?.onCreateTextExcerpt ? (
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            data-reader-create-excerpt=""
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              readerContext.onCreateTextExcerpt?.({
                sourceKind: kind === 'markdown' ? 'md' : 'txt',
                text: selectionCapture.text,
                anchor: selectionCapture.anchor,
              });
              setSelectionCapture(null);
            }}
          >
            生成资料摘录
          </button>
        ) : null}
      </div>

      {loadedText === null ? (
        <div className="wb-pdf-mode-tag">正在读取…</div>
      ) : kind === 'markdown' ? (
        <SafeMarkdownView text={loadedText} highlightAnchor={activeAnchor} />
      ) : (
        <div className="wb-reader-lined-text markdownText" data-reader-lined-text="">
          {lines.map((line, idx) => {
            const lineNo = idx + 1;
            const inLineRange = Boolean(
              activeAnchor?.startLine !== undefined
              && lineNo >= activeAnchor.startLine
              && lineNo <= (activeAnchor.endLine ?? activeAnchor.startLine),
            );
            const matchesQuote = Boolean(
              !activeAnchor?.startLine
              && activeAnchor?.quote
              && activeAnchor.quote.length >= 4
              && line.includes(activeAnchor.quote.slice(0, 80)),
            );
            const matched = inLineRange || matchesQuote;
            return (
              <div
                key={lineNo}
                className={`wb-reader-line${matched ? ' wb-source-highlight-match' : ''}`}
                data-line-number={lineNo}
                data-source-highlight-match={matched ? 'true' : undefined}
              >
                <span className="wb-reader-line-no wb-tabular" aria-hidden="true">{lineNo}</span>
                <span className="wb-reader-line-code">{line || ' '}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function createTextPreviewView(kind: 'markdown' | 'text') {
  return function TextPreviewView(props: MaterialPreviewProps) {
    return <TextOrMarkdownPreviewBody kind={kind} props={props} />;
  };
}

function GenericFilePreviewView(props: MaterialPreviewProps) {
  const workspaceId = props.workspaceId ?? props.readerContext?.workspaceId;
  const desc = resolveSourceTargetDescriptor({
    node: props.node,
    entry: props.entry,
    workspaceId,
  });

  return (
    <SourceDegradationCard
      title={desc.name}
      formatLabel={desc.mimeType || '文件'}
      size={desc.size}
      code="unsupported"
      resolvedPath={desc.hasWorkspacePath ? desc.resolvedPath : undefined}
      canOpenSystemApp={Boolean(props.readerContext?.onOpenSystemApp)}
      handleId={desc.handleId}
      onOpenSystemApp={() => props.readerContext?.onOpenSystemApp(props.entry)}
    />
  );
}

let registered = false;

export function ensureBuiltinMaterialViewsRegistered(): void {
  if (registered) return;
  registered = true;
  registerMaterialPreviewRenderer('folder', (props) => <FolderPreviewView {...props} />);
  registerMaterialPreviewRenderer('image', (props) => <ImagePreviewBody {...props} />);
  const AudioView = createMediaPreviewView('audio');
  const VideoView = createMediaPreviewView('video');
  registerMaterialPreviewRenderer('audio', (props) => <AudioView {...props} />);
  registerMaterialPreviewRenderer('video', (props) => <VideoView {...props} />);
  registerMaterialPreviewRenderer('pdf', (props) => <PdfPreviewView {...props} />);
  registerMaterialPreviewRenderer('table', (props) => <TablePreviewView {...props} />);
  registerMaterialPreviewRenderer('excel', (props) => <TablePreviewView {...props} />);
  registerMaterialPreviewRenderer('html', (props) => <HtmlPreviewView {...props} />);
  const MarkdownView = createTextPreviewView('markdown');
  const TextView = createTextPreviewView('text');
  registerMaterialPreviewRenderer('markdown', (props) => <MarkdownView {...props} />);
  registerMaterialPreviewRenderer('text', (props) => <TextView {...props} />);
  registerMaterialPreviewRenderer('model3d', (props) => <Model3dPreviewView {...props} />);
  registerMaterialPreviewRenderer('database', (props) => <DatabasePreviewView {...props} />);
  registerMaterialPreviewRenderer('file', (props) => <GenericFilePreviewView {...props} />);
}
