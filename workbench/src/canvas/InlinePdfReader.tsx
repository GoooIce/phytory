import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions, TextLayer, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import workerSource from 'pdfjs-dist/build/pdf.worker.min.mjs?raw';
import { loadSourceBytes, type SourceLoadErrorCode } from '../lib/materials/source-loader.ts';
import type { MaterialEntry, MaterialPdfHighlight } from '../lib/materials/types.ts';
import type { WorkbenchNode } from '../lib/model.ts';
import { excerptPdfImage, excerptPdfText } from '../lib/research-excerpt.ts';
import { readResearchPdf, replaceResearchPdf, type ResearchLocalPdf } from '../lib/research-pdf.ts';
import { useWorkbench } from '../store.ts';
import { RetrieveOriginalButton } from './materials/RetrieveOriginalButton.tsx';
import { SourceDegradationCard } from './materials/SourceDegradationCard.tsx';

let workerUrl: string | undefined;
function setupWorker() {
  if (!workerUrl) workerUrl = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
  GlobalWorkerOptions.workerSrc = workerUrl;
}

export interface NormalizedPdfRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function unionRects(rects: NormalizedPdfRect[]): { x: number; y: number; width: number; height: number } | undefined {
  if (rects.length === 0) return undefined;
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  return {
    x: clamp01(minX),
    y: clamp01(minY),
    width: Math.max(0.001, Math.min(1 - minX, maxX - minX)),
    height: Math.max(0.001, Math.min(1 - minY, maxY - minY)),
  };
}

function mapPdfLoadError(caught: unknown): { code: SourceLoadErrorCode; message: string } {
  const name = typeof caught === 'object' && caught !== null && 'name' in caught
    ? String((caught as { name?: unknown }).name ?? '')
    : '';
  const msg = caught instanceof Error ? caught.message : String(caught);
  if (name === 'PasswordException' || /password/i.test(msg)) {
    return { code: 'encrypted', message: '这份 PDF 受密码保护，请用系统默认应用打开。' };
  }
  return { code: 'corrupted', message: '未能解析这份 PDF，可能已损坏或格式异常，请用系统默认应用打开。' };
}

export interface InlinePdfReaderProps {
  sourceId: string;
  entryId?: string;
  node?: WorkbenchNode;
  entry?: MaterialEntry;
  workspaceId?: string | null;
  reference: ResearchLocalPdf;
  page: number;
  onPageChange: (page: number) => void;
  highlight?: MaterialPdfHighlight | null;
  readOnly: boolean;
  projectId: string | null;
  onAfterSave?: () => void;
  showReplace?: boolean;
  onNotify?: (kind: 'info' | 'success' | 'error', text: string) => void;
  onLoadedMetadata?: (meta: { pageCount: number; fileVersion: string }) => void;
  onOpenSystemApp?: () => Promise<void> | void;
}

export function InlinePdfReader({
  sourceId,
  entryId,
  node,
  entry,
  workspaceId,
  reference,
  page,
  onPageChange,
  highlight,
  readOnly,
  projectId,
  onAfterSave,
  showReplace,
  onNotify,
  onLoadedMetadata,
  onOpenSystemApp,
}: InlinePdfReaderProps) {
  const focusNode = useWorkbench(state => state.focusNode);
  const paperRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ x: number; y: number; page: number; version: string; canvas: HTMLCanvasElement } | null>(null);
  const scrolledHighlightRef = useRef<string | null>(null);

  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [version, setVersion] = useState('');
  const [loadingDoc, setLoadingDoc] = useState(true);
  const [loadFailure, setLoadFailure] = useState<{ code: SourceLoadErrorCode; message: string } | null>(null);
  const [renderError, setRenderError] = useState('');
  const [cropMode, setCropMode] = useState(false);
  const [cropRect, setCropRect] = useState<NormalizedPdfRect | null>(null);
  const [selection, setSelection] = useState<{ text: string; rects: NormalizedPdfRect[] } | null>(null);
  const [hasTextContent, setHasTextContent] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [statusError, setStatusError] = useState('');
  const [showNewVersion, setShowNewVersion] = useState(false);
  const [containerWidth, setContainerWidth] = useState(520);
  const [rendered, setRendered] = useState<{ page: number; version: string } | null>(null);

  const clampedPage = doc ? Math.max(1, Math.min(page, doc.numPages)) : Math.max(1, page);
  const pageReady = rendered?.page === clampedPage && rendered.version === version && version !== '';

  const versionMismatch = Boolean(
    highlight
    && version
    && ((highlight.fileVersion && version !== highlight.fileVersion)
      || (doc && highlight.page > doc.numPages)),
  );
  const showingFallbackImage = Boolean(versionMismatch && highlight?.image && !showNewVersion);

  useEffect(() => {
    setShowNewVersion(false);
    scrolledHighlightRef.current = null;
  }, [highlight]);

  useEffect(() => {
    const paper = paperRef.current;
    if (!paper || typeof ResizeObserver === 'undefined') return;
    const updateWidth = () => {
      const next = Math.max(260, Math.round(paper.clientWidth - 18));
      setContainerWidth(prev => (Math.abs(prev - next) > 8 ? next : prev));
    };
    updateWidth();
    const observer = new ResizeObserver(() => updateWidth());
    observer.observe(paper);
    return () => observer.disconnect();
  }, [showingFallbackImage, loadingDoc, loadFailure]);

  const referenceRef = useRef(reference);
  const nodeRef = useRef(node);
  const entryRef = useRef(entry);
  const onLoadedMetadataRef = useRef(onLoadedMetadata);
  useLayoutEffect(() => {
    referenceRef.current = reference;
    nodeRef.current = node;
    entryRef.current = entry;
    onLoadedMetadataRef.current = onLoadedMetadata;
  });

  const sourceKey = `${reference.handleId || ''}:${node?.data.workspacePath || ''}:${entry?.path || ''}:${workspaceId || ''}`;

  useEffect(() => {
    let disposed = false;
    let loaded: PDFDocumentProxy | undefined;
    setLoadingDoc(true);
    setLoadFailure(null);
    setDoc(null);
    setVersion('');
    setRendered(null);
    void (async () => {
      try {
        let bytes: Uint8Array;
        let fileVersion: string;
        if (nodeRef.current) {
          const loadedRes = await loadSourceBytes({
            node: nodeRef.current,
            entry: entryRef.current,
            workspaceId,
          });
          if (disposed) return;
          if (!loadedRes.ok) {
            setLoadFailure({ code: loadedRes.code, message: loadedRes.message });
            return;
          }
          bytes = loadedRes.bytes;
          fileVersion = loadedRes.fileVersion;
        } else {
          const result = await readResearchPdf(referenceRef.current);
          if (disposed) return;
          bytes = result.bytes;
          fileVersion = result.version;
        }
        setupWorker();
        loaded = await getDocument({
          data: new Uint8Array(bytes),
          isEvalSupported: false,
          useWorkerFetch: false,
        }).promise;
        if (disposed) {
          void loaded.destroy();
          return;
        }
        setVersion(fileVersion);
        setDoc(loaded);
        onLoadedMetadataRef.current?.({ pageCount: loaded.numPages, fileVersion });
      } catch (caught) {
        if (!disposed) {
          setLoadFailure(mapPdfLoadError(caught));
        }
      } finally {
        if (!disposed) setLoadingDoc(false);
      }
    })();
    return () => {
      disposed = true;
      if (loaded) void loaded.destroy();
    };
  }, [sourceKey, workspaceId]);

  useEffect(() => {
    if (!doc || showingFallbackImage || !canvasRef.current || !textLayerRef.current || !surfaceRef.current) return;
    let cancelled = false;
    let textLayer: TextLayer | undefined;
    let renderTask: RenderTask | undefined;
    const target = canvasRef.current;
    const textTarget = textLayerRef.current;
    const surfaceTarget = surfaceRef.current;

    setRendered(null);
    setRenderError('');
    setCropMode(false);
    setCropRect(null);
    setSelection(null);
    dragRef.current = null;
    textTarget.replaceChildren();

    void (async () => {
      try {
        const pdfPage = await doc.getPage(clampedPage);
        if (cancelled || canvasRef.current !== target || textLayerRef.current !== textTarget) return;
        const base = pdfPage.getViewport({ scale: 1 });
        const fitScale = Math.max(0.4, containerWidth / Math.max(1, base.width));
        const view = pdfPage.getViewport({ scale: fitScale });
        const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1;
        const renderScale = Math.min(3, view.scale * dpr, Math.sqrt(8e6 / Math.max(1, base.width * base.height)));
        const renderView = pdfPage.getViewport({ scale: Math.max(view.scale, renderScale) });

        surfaceTarget.style.width = `${Math.round(view.width)}px`;
        surfaceTarget.style.height = `${Math.round(view.height)}px`;
        target.width = Math.ceil(renderView.width);
        target.height = Math.ceil(renderView.height);
        const context = target.getContext('2d');
        if (!context) throw new Error('无法渲染 PDF');

        renderTask = pdfPage.render({ canvasContext: context, viewport: renderView });
        await renderTask.promise;
        if (cancelled || canvasRef.current !== target || textLayerRef.current !== textTarget) return;

        textTarget.style.width = `${Math.round(view.width)}px`;
        textTarget.style.height = `${Math.round(view.height)}px`;
        textTarget.style.setProperty('--scale-factor', String(view.scale));
        const textContent = await pdfPage.getTextContent();
        if (cancelled) return;
        setHasTextContent(textContent.items.some(item => 'str' in item && item.str.trim().length > 0));

        textLayer = new TextLayer({
          textContentSource: textContent,
          container: textTarget,
          viewport: view,
        });
        await textLayer.render();
        if (!cancelled && canvasRef.current === target && textLayerRef.current === textTarget) {
          setRendered({ page: clampedPage, version });
        }
      } catch (caught) {
        if (!cancelled) {
          const msg = caught instanceof Error ? caught.message : String(caught);
          if (!/cancel/i.test(msg)) {
            setRenderError('未能绘制页面或文字层，可取回原文件查看。');
          }
        }
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
      textTarget.replaceChildren();
      dragRef.current = null;
    };
  }, [doc, clampedPage, version, containerWidth, showingFallbackImage]);

  useEffect(() => {
    const onSelectionChange = () => {
      const textTarget = textLayerRef.current;
      const surfaceTarget = surfaceRef.current;
      if (!textTarget || !surfaceTarget || !pageReady || cropMode) {
        setSelection(null);
        return;
      }
      const root = textTarget.getRootNode() as (ShadowRoot & { getSelection?: () => Selection | null }) | Document;
      const rootWithSel = root as { getSelection?: () => Selection | null };
      const sel: Selection | null = (typeof rootWithSel.getSelection === 'function' ? rootWithSel.getSelection() : null)
        ?? window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelection(null);
        return;
      }
      const inLayer = textTarget.contains(sel.anchorNode) || textTarget.contains(sel.focusNode);
      if (!inLayer) {
        setSelection(null);
        return;
      }
      const text = sel.toString().trim();
      if (!text) {
        setSelection(null);
        return;
      }
      const surfaceRect = surfaceTarget.getBoundingClientRect();
      if (surfaceRect.width <= 0 || surfaceRect.height <= 0) {
        setSelection({ text, rects: [] });
        return;
      }
      const range = sel.getRangeAt(0);
      const clientRects = Array.from(range.getClientRects());
      const normRects: NormalizedPdfRect[] = [];
      for (const cr of clientRects) {
        if (cr.width <= 0.5 || cr.height <= 0.5) continue;
        const x = clamp01((cr.left - surfaceRect.left) / surfaceRect.width);
        const y = clamp01((cr.top - surfaceRect.top) / surfaceRect.height);
        const w = clamp01(cr.right - surfaceRect.left > 0 ? Math.min(1 - x, cr.width / surfaceRect.width) : 0);
        const h = clamp01(cr.bottom - surfaceRect.top > 0 ? Math.min(1 - y, cr.height / surfaceRect.height) : 0);
        if (w > 0.001 && h > 0.001) {
          normRects.push({ x, y, w, h });
        }
      }
      if (normRects.length === 0) {
        const br = range.getBoundingClientRect();
        if (br.width > 0.5 && br.height > 0.5) {
          const x = clamp01((br.left - surfaceRect.left) / surfaceRect.width);
          const y = clamp01((br.top - surfaceRect.top) / surfaceRect.height);
          normRects.push({
            x,
            y,
            w: clamp01(br.width / surfaceRect.width),
            h: clamp01(br.height / surfaceRect.height),
          });
        }
      }
      setSelection({ text, rects: normRects });
    };

    document.addEventListener('selectionchange', onSelectionChange);
    return () => document.removeEventListener('selectionchange', onSelectionChange);
  }, [pageReady, cropMode]);

  const highlightActive = Boolean(
    highlight
    && !versionMismatch
    && highlight.page === clampedPage
    && highlight.rects
    && highlight.rects.length > 0,
  );

  useEffect(() => {
    if (!pageReady || !highlightActive || !highlight?.rects?.length || !paperRef.current || !surfaceRef.current) return;
    const key = `${highlight.page}:${JSON.stringify(highlight.rects)}`;
    if (scrolledHighlightRef.current === key) return;
    scrolledHighlightRef.current = key;
    const paper = paperRef.current;
    const surface = surfaceRef.current;
    const first = highlight.rects[0];
    paper.scrollTop = Math.max(0, first.y * surface.offsetHeight - paper.clientHeight / 3);
  }, [pageReady, highlightActive, highlight]);

  const saveTextExcerpt = () => {
    if (!projectId || !pageReady || !selection || readOnly) return;
    setSaving(true);
    setStatusError('');
    try {
      const id = excerptPdfText(projectId, sourceId, {
        filename: reference.name,
        page: clampedPage,
        fileVersion: version,
        text: selection.text,
        rect: unionRects(selection.rects),
        rects: selection.rects,
        ...(entryId ? { entryId } : {}),
      });
      setSavedId(id);
      setSelection(null);
    } catch (caught) {
      setStatusError(caught instanceof Error ? caught.message : '摘录未保存，请重试');
    } finally {
      setSaving(false);
    }
  };

  const pointFromPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: clamp01((event.clientX - bounds.left) / Math.max(1, bounds.width)),
      y: clamp01((event.clientY - bounds.top) / Math.max(1, bounds.height)),
    };
  };

  const handleCropMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!cropMode || !dragRef.current) return;
    const end = pointFromPointer(event);
    const start = dragRef.current;
    setCropRect({
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      w: Math.abs(start.x - end.x),
      h: Math.abs(start.y - end.y),
    });
  };

  const handleCropEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!cropMode || !pageReady || !dragRef.current || !canvasRef.current || !surfaceRef.current || !projectId || readOnly) {
      dragRef.current = null;
      setCropRect(null);
      return;
    }
    const start = dragRef.current;
    dragRef.current = null;
    if (start.page !== clampedPage || start.version !== version || start.canvas !== canvasRef.current) {
      setCropRect(null);
      return;
    }
    const end = pointFromPointer(event);
    const rect = {
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      width: Math.abs(start.x - end.x),
      height: Math.abs(start.y - end.y),
    };
    setCropRect(null);

    const surfaceW = surfaceRef.current.clientWidth || 1;
    const surfaceH = surfaceRef.current.clientHeight || 1;
    if (rect.width * surfaceW < 4 || rect.height * surfaceH < 4) {
      return;
    }

    setSaving(true);
    setStatusError('');
    try {
      const source = canvasRef.current;
      const cropped = document.createElement('canvas');
      cropped.width = Math.max(1, Math.floor(rect.width * source.width));
      cropped.height = Math.max(1, Math.floor(rect.height * source.height));
      const context = cropped.getContext('2d');
      if (!context) throw new Error('无法保存截图');
      context.drawImage(
        source,
        rect.x * source.width,
        rect.y * source.height,
        rect.width * source.width,
        rect.height * source.height,
        0,
        0,
        cropped.width,
        cropped.height,
      );
      const id = excerptPdfImage(projectId, sourceId, {
        filename: reference.name,
        page: clampedPage,
        fileVersion: version,
        rect,
        rects: [{ x: rect.x, y: rect.y, w: rect.width, h: rect.height }],
        ...(entryId ? { entryId } : {}),
        image: cropped.toDataURL('image/png'),
      });
      setSavedId(id);
      setCropMode(false);
    } catch (caught) {
      setStatusError(caught instanceof Error ? caught.message : '摘录未保存，请重试');
    } finally {
      setSaving(false);
    }
  };

  if (showingFallbackImage && highlight) {
    return (
      <div className="wb-inline-pdf-reader nodrag nopan" data-inline-pdf-reader={sourceId}>
        <div className="wb-pdf-fallback-box">
          <p role="status">
            原版页面不可用，显示当时保存的截图 · {highlight.filename ?? reference.name} 第 {highlight.page} 页
          </p>
          <img
            src={highlight.image}
            alt={`摘自 ${highlight.filename ?? reference.name} 第 ${highlight.page} 页`}
            className="wb-material-img"
          />
          <div className="wb-pdf-card-actions">
            {doc ? (
              <button type="button" className="wb-toolbar-btn" onClick={() => setShowNewVersion(true)}>
                查看新版 PDF
              </button>
            ) : null}
            <RetrieveOriginalButton handleId={reference.handleId} filename={reference.name} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="wb-inline-pdf-reader nodrag nopan" data-inline-pdf-reader={sourceId}>
      {loadingDoc ? <p role="status" className="wb-pdf-mode-tag">正在打开 PDF…</p> : null}
      {loadFailure ? (
        <SourceDegradationCard
          title={reference.name}
          formatLabel="PDF"
          size={reference.size}
          code={loadFailure.code}
          reason={loadFailure.message}
          resolvedPath={node?.data.workspacePath}
          canOpenSystemApp={Boolean(onOpenSystemApp)}
          handleId={reference.handleId || undefined}
          onOpenSystemApp={onOpenSystemApp}
        />
      ) : null}
      {doc ? (
        <>
          <div className="pdfPages">
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={clampedPage <= 1}
              onClick={() => onPageChange(Math.max(1, clampedPage - 1))}
            >
              上一页
            </button>
            <span>第 {clampedPage} / {doc.numPages} 页</span>
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={clampedPage >= doc.numPages}
              onClick={() => onPageChange(Math.min(doc.numPages, clampedPage + 1))}
            >
              下一页
            </button>
          </div>
          <div className="clipTools">
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={!selection || saving || cropMode || readOnly || !projectId}
              onMouseDown={event => event.preventDefault()}
              onClick={saveTextExcerpt}
            >
              摘录所选文字
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              aria-pressed={cropMode}
              disabled={!pageReady || saving || readOnly || !projectId}
              onClick={() => {
                setCropMode(prev => !prev);
                setCropRect(null);
              }}
            >
              {cropMode ? '取消框选' : '框选截图'}
            </button>
            <span role="status" className="wb-pdf-mode-tag">
              {saving
                ? '正在保存…'
                : statusError
                  ? statusError
                  : savedId
                    ? '已摘到画布'
                    : cropMode
                      ? '拖动框选图表'
                      : !hasTextContent && pageReady
                        ? '可框选页面内容'
                        : ''}
            </span>
            {savedId ? (
              <button
                type="button"
                className="wb-toolbar-btn"
                onClick={() => {
                  onAfterSave?.();
                  focusNode(savedId);
                }}
              >
                查看摘录
              </button>
            ) : null}
          </div>
          {versionMismatch ? (
            <p role="status" className="wb-pdf-mode-tag">原 PDF 已更换版本，当前显示新版页面</p>
          ) : null}
          {!pageReady && !renderError ? (
            <p role="status" className="wb-pdf-mode-tag">正在绘制第 {clampedPage} 页…</p>
          ) : null}
          {renderError ? <p role="alert" className="wb-retrieve-error">{renderError}</p> : null}
          <div ref={paperRef} className="pdfPaper">
            <div ref={surfaceRef} className="clipSurface">
              <canvas
                key={`canvas-${version}-${clampedPage}`}
                ref={canvasRef}
                aria-label={`PDF 第 ${clampedPage} 页`}
                hidden={!pageReady}
                data-pdf-rendered-page={pageReady ? clampedPage : undefined}
              />
              <div key={`text-${version}-${clampedPage}`} ref={textLayerRef} className="clipTextLayer textLayer" />
              {highlightActive && highlight?.rects
                ? highlight.rects.map((r, idx) => (
                    <i
                      key={idx}
                      aria-label="摘录位置"
                      className="clipHighlight"
                      style={{
                        left: `${r.x * 100}%`,
                        top: `${r.y * 100}%`,
                        width: `${r.w * 100}%`,
                        height: `${r.h * 100}%`,
                      }}
                    />
                  ))
                : null}
              {cropMode && pageReady ? (
                <div
                  className="cropOverlay"
                  onPointerDown={event => {
                    if (!pageReady || !canvasRef.current) return;
                    dragRef.current = { ...pointFromPointer(event), page: clampedPage, version, canvas: canvasRef.current };
                    setCropRect({ x: dragRef.current.x, y: dragRef.current.y, w: 0, h: 0 });
                    event.currentTarget.setPointerCapture(event.pointerId);
                  }}
                  onPointerMove={handleCropMove}
                  onPointerUp={handleCropEnd}
                  onPointerCancel={() => {
                    dragRef.current = null;
                    setCropRect(null);
                  }}
                >
                  {cropRect ? (
                    <i
                      className="cropBox"
                      style={{
                        left: `${cropRect.x * 100}%`,
                        top: `${cropRect.y * 100}%`,
                        width: `${cropRect.w * 100}%`,
                        height: `${cropRect.h * 100}%`,
                      }}
                    />
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </>
      ) : null}
      <div className="wb-pdf-card-actions" style={{ marginTop: 6 }}>
        <span className="wb-pdf-mode-tag">{reference.mode === 'handle' ? '读取文件最新版' : '已保存副本'}</span>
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
                  void replaceResearchPdf(projectId, sourceId, file).catch(error => {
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
