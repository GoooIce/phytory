import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { folderTitle, readFolderEntries } from '../../lib/materials/plugins/folder.ts';
import { updateNodePageRanges } from '../../lib/materials/page-ranges.ts';
import {
  loadSourceBytes,
  resolveSourceTargetDescriptor,
  type SourceLoadErrorCode,
} from '../../lib/materials/source-loader.ts';
import type {
  MaterialEntry,
  MaterialPreviewProps,
} from '../../lib/materials/types.ts';
import { registerMaterialPreviewRenderer } from '../../lib/materials/view-registry.ts';
import { formatByteSize } from '../../lib/materials/workspace-match.ts';
import { readLocalPdfReference, type ResearchLocalPdf } from '../../lib/research-pdf.ts';
import { useWorkbench } from '../../store.ts';
import { InlinePdfReader } from '../InlinePdfReader.tsx';
import { DatabasePreviewView } from './DatabasePreviewView.tsx';
import { DocxPreviewView } from './DocxPreviewView.tsx';
import { HtmlPreviewView } from './HtmlPreviewView.tsx';
import { MarkdownReaderView } from './MarkdownReaderView.tsx';
import { Model3dPreviewView } from './Model3dPreviewView.tsx';
import { PptxPreviewView } from './PptxPreviewView.tsx';
import { RetrieveOriginalButton } from './RetrieveOriginalButton.tsx';
import { SourceDegradationCard } from './SourceDegradationCard.tsx';
import { TablePreviewView } from './TablePreviewView.tsx';
import { TextReaderView } from './TextReaderView.tsx';

export { RetrieveOriginalButton } from './RetrieveOriginalButton.tsx';

function FolderPreviewView(props: MaterialPreviewProps) {
  const storeBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const readOnly = Boolean(props.readOnly || storeBlocked || props.node.data.archived);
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
              {onDetach && !readOnly ? (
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
  const storeBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const readOnly = Boolean(props.readOnly || storeBlocked || props.node.data.archived);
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
    const canOpenSystemApp = !readOnly && Boolean(props.readerContext?.onOpenSystemApp);
    return (
      <SourceDegradationCard
        title={desc.name}
        formatLabel="图片"
        size={desc.size}
        code={loadFailure.code}
        reason={loadFailure.message}
        resolvedPath={desc.hasWorkspacePath ? desc.resolvedPath : undefined}
        canOpenSystemApp={canOpenSystemApp}
        handleId={desc.handleId}
        onOpenSystemApp={canOpenSystemApp ? () => props.readerContext?.onOpenSystemApp?.(props.entry) : undefined}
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
  const storeBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const readOnly = Boolean(props.readOnly || storeBlocked || props.node.data.archived);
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
    const canOpenSystemApp = !readOnly && Boolean(props.readerContext?.onOpenSystemApp);
    return (
      <SourceDegradationCard
        title={desc.name}
        formatLabel={kind === 'audio' ? '音频' : '视频'}
        size={desc.size}
        code={loadFailure.code}
        reason={loadFailure.message}
        resolvedPath={desc.hasWorkspacePath ? desc.resolvedPath : undefined}
        canOpenSystemApp={canOpenSystemApp}
        handleId={desc.handleId}
        onOpenSystemApp={canOpenSystemApp ? () => props.readerContext?.onOpenSystemApp?.(props.entry) : undefined}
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
      onOpenSystemApp={!readOnly && !node.data.archived && readerContext?.onOpenSystemApp
        ? () => readerContext.onOpenSystemApp?.(entry)
        : undefined}
      onReportDegradation={readerContext?.onReportDegradation}
    />
  );
}

function PdfPreviewView(props: MaterialPreviewProps) {
  const storeBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const readOnly = Boolean(props.readOnly || storeBlocked || props.node.data.archived);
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
        readOnly={readOnly}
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
        readOnly={readOnly}
        showReplace={false}
        pdfHighlight={props.pdfHighlight}
        readerContext={props.readerContext}
        onAfterExcerptSave={props.onAfterExcerptSave}
        onNotify={props.onNotify}
      />
    );
  }

  const canOpenSystemApp = !readOnly && Boolean(props.readerContext?.onOpenSystemApp);
  return (
    <SourceDegradationCard
      title={desc.name}
      formatLabel="PDF"
      size={desc.size}
      code="missing"
      reason="PDF 原文件副本不可用。"
      canOpenSystemApp={canOpenSystemApp}
      onOpenSystemApp={canOpenSystemApp ? () => props.readerContext?.onOpenSystemApp?.() : undefined}
    />
  );
}

function GenericFilePreviewView(props: MaterialPreviewProps) {
  const storeBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const readOnly = Boolean(props.readOnly || storeBlocked || props.node.data.archived);
  const workspaceId = props.workspaceId ?? props.readerContext?.workspaceId;
  const desc = resolveSourceTargetDescriptor({
    node: props.node,
    entry: props.entry,
    workspaceId,
  });
  const canOpenSystemApp = !readOnly && Boolean(props.readerContext?.onOpenSystemApp);

  return (
    <SourceDegradationCard
      title={desc.name}
      formatLabel={desc.mimeType || '文件'}
      size={desc.size}
      code="unsupported"
      resolvedPath={desc.hasWorkspacePath ? desc.resolvedPath : undefined}
      canOpenSystemApp={canOpenSystemApp}
      handleId={desc.handleId}
      onOpenSystemApp={canOpenSystemApp ? () => props.readerContext?.onOpenSystemApp?.(props.entry) : undefined}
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
  registerMaterialPreviewRenderer('docx', (props) => <DocxPreviewView {...props} />);
  registerMaterialPreviewRenderer('pptx', (props) => <PptxPreviewView {...props} />);
  registerMaterialPreviewRenderer('html', (props) => <HtmlPreviewView {...props} />);
  registerMaterialPreviewRenderer('markdown', (props) => <MarkdownReaderView {...props} />);
  registerMaterialPreviewRenderer('text', (props) => <TextReaderView {...props} />);
  registerMaterialPreviewRenderer('model3d', (props) => <Model3dPreviewView {...props} />);
  registerMaterialPreviewRenderer('database', (props) => <DatabasePreviewView {...props} />);
  registerMaterialPreviewRenderer('file', (props) => <GenericFilePreviewView {...props} />);
}
