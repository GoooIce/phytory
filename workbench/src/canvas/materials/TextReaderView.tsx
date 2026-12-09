import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { preferredScrollBehavior } from '../../lib/a11y.ts';
import type { CanvasMaterialPreview } from '../../lib/canvas-material-import.ts';
import {
  resolveSourceTargetDescriptor,
  type SourceLoadErrorCode,
} from '../../lib/materials/source-loader.ts';
import {
  loadChunksUntilLine,
  loadInitialTextChunk,
  loadNextTextChunk,
  type TextChunkState,
} from '../../lib/materials/text-chunks.ts';
import { countLinesInText, formatEncodingDisplayLabel } from '../../lib/materials/text-encoding.ts';
import type {
  MaterialPreviewProps,
  SourceExcerptAnchor,
  SourceHighlightTarget,
} from '../../lib/materials/types.ts';
import { formatByteSize } from '../../lib/materials/workspace-match.ts';
import {
  hasLinedTextAnchorMatch,
  LinedTextView,
  readLineRangeFromSelection,
  readShadowAwareSelection,
} from './LinedTextView.tsx';
import { SourceDegradationCard } from './SourceDegradationCard.tsx';
import { useWorkbench } from '../../store.ts';

export type TextReaderViewProps = MaterialPreviewProps & {
  initialChunkState?: TextChunkState;
};

export function TextReaderView(props: TextReaderViewProps) {
  const { node, entry, readOnly: readOnlyProp, readerContext, initialChunkState } = props;
  const storeBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const readOnly = Boolean(readOnlyProp || storeBlocked || node.data.archived);
  const workspaceId = props.workspaceId ?? readerContext?.workspaceId;
  const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
  const desc = resolveSourceTargetDescriptor({ node, entry, workspaceId });
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [chunkState, setChunkState] = useState<TextChunkState | null>(initialChunkState ?? null);
  const [loadingMore, setLoadingMore] = useState(false);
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
    if (initialChunkState) return undefined;
    let disposed = false;
    setChunkState(null);
    setLoadFailure(null);
    setSelectionCapture(null);

    void loadInitialTextChunk({
      node: nodeRef.current,
      entry: entryRef.current,
      workspaceId,
    }).then((res) => {
      if (disposed) return;
      if (!res.ok) {
        if (!entryRef.current && typeof preview?.text === 'string' && preview.text.length > 0) {
          setChunkState({
            text: preview.text,
            encoding: 'utf-8',
            isUtf8: true,
            totalSize: preview.text.length,
            bytesLoaded: preview.text.length,
            nextOffset: preview.text.length,
            hasMoreBytes: false,
            fileVersion: desc.fileVersion ?? 'legacy',
            name: desc.name,
          });
          return;
        }
        setLoadFailure({ code: res.code, message: res.message });
        return;
      }
      setChunkState(res.state);
      readerContextRef.current?.onRefreshMetadata({
        fileVersion: res.state.fileVersion,
        lineCount: countLinesInText(res.state.text),
        ...(!res.state.isUtf8 ? { encoding: res.state.encoding } : { encoding: undefined }),
      });
    }).catch(() => {
      if (!disposed) {
        setLoadFailure({ code: 'unreadable', message: '未能读取纯文本内容。' });
      }
    });

    return () => { disposed = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadKey, workspaceId]);

  const highlight: SourceHighlightTarget | null = props.sourceHighlight ?? readerContext?.sourceHighlight ?? null;
  const activeAnchor = highlight && (!highlight.entryId || highlight.entryId === entry?.id)
    ? highlight.anchor
    : undefined;

  // Auto-advance bounded chunks when jumping back to a line beyond the initial chunk.
  useEffect(() => {
    const targetLine = activeAnchor?.endLine ?? activeAnchor?.startLine;
    if (!targetLine || !chunkState || !chunkState.hasMoreBytes) return;
    if (countLinesInText(chunkState.text) >= targetLine) return;
    let disposed = false;
    setLoadingMore(true);
    void loadChunksUntilLine(
      { node: nodeRef.current, entry: entryRef.current, workspaceId },
      chunkState,
      targetLine,
    ).then((res) => {
      if (disposed || !res.ok) return;
      setChunkState(res.state);
      readerContextRef.current?.onRefreshMetadata({
        fileVersion: res.state.fileVersion,
        lineCount: countLinesInText(res.state.text),
      });
    }).finally(() => {
      if (!disposed) setLoadingMore(false);
    });
    return () => { disposed = true; };
  }, [activeAnchor?.startLine, activeAnchor?.endLine, chunkState, workspaceId]);

  // Auto-scroll highlighted line interval into view when loaded.
  useEffect(() => {
    if (!activeAnchor || !chunkState || !containerRef.current) return;
    const match = containerRef.current.querySelector<HTMLElement>('[data-source-highlight-match="true"]');
    if (match && typeof match.scrollIntoView === 'function') {
      match.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'center' });
    }
  }, [activeAnchor, chunkState, highlight?.nonce]);

  const lines = useMemo(
    () => (chunkState ? chunkState.text.replace(/\r\n?/g, '\n').split('\n') : []),
    [chunkState],
  );

  const handleLoadMoreChunk = async () => {
    if (!chunkState || !chunkState.hasMoreBytes || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await loadNextTextChunk(
        { node: nodeRef.current, entry: entryRef.current, workspaceId },
        chunkState,
      );
      if (res.ok) {
        setChunkState(res.state);
        readerContextRef.current?.onRefreshMetadata({
          fileVersion: res.state.fileVersion,
          lineCount: countLinesInText(res.state.text),
        });
      }
    } finally {
      setLoadingMore(false);
    }
  };

  const handleCaptureSelection = () => {
    if (readOnly || !readerContext?.onCreateTextExcerpt || !containerRef.current) {
      setSelectionCapture(null);
      return;
    }
    const sel = readShadowAwareSelection(containerRef.current);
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
    const lineRange = readLineRangeFromSelection(containerRef.current, sel);
    setSelectionCapture({
      text,
      anchor: {
        ...lineRange,
        quote: text.slice(0, 240),
      },
    });
  };

  const canOpenSystemApp = !readOnly && Boolean(readerContext?.onOpenSystemApp);

  if (loadFailure && !chunkState) {
    return (
      <SourceDegradationCard
        title={desc.name}
        formatLabel="文本"
        size={desc.size}
        code={loadFailure.code}
        reason={loadFailure.message}
        resolvedPath={desc.hasWorkspacePath ? desc.resolvedPath : undefined}
        canOpenSystemApp={canOpenSystemApp}
        handleId={desc.handleId}
        onOpenSystemApp={canOpenSystemApp ? () => readerContext?.onOpenSystemApp?.(entry) : undefined}
        onRetry={() => setRetryNonce((n) => n + 1)}
      />
    );
  }

  const encodingLabel = formatEncodingDisplayLabel(
    (chunkState && !chunkState.isUtf8 ? chunkState.encoding : undefined)
      ?? entry?.encoding
      ?? node.data.encoding,
  );
  const lineCount = chunkState ? lines.length : (entry?.lineCount ?? node.data.lineCount ?? preview?.lineCount);
  const anchorMatched = Boolean(activeAnchor && chunkState && hasLinedTextAnchorMatch(lines, activeAnchor));
  const showDriftFallbackNote = Boolean(
    readerContext?.versionDrifted
    && activeAnchor
    && chunkState
    && !chunkState.hasMoreBytes
    && !anchorMatched,
  );

  return (
    <div
      ref={containerRef}
      className="wb-material-preview wb-reader-text-container"
      data-material-preview="text"
      data-reader-readonly={readOnly ? 'true' : undefined}
      onMouseUp={handleCaptureSelection}
      onKeyUp={handleCaptureSelection}
    >
      <div className="wb-reader-text-meta-bar">
        {typeof lineCount === 'number' && lineCount > 0 ? (
          <span className="wb-source-chip wb-tabular">
            {chunkState?.hasMoreBytes ? `已加载 ${lineCount} 行` : `共 ${lineCount} 行`}
          </span>
        ) : null}
        {encodingLabel ? (
          <span className="wb-source-chip" data-reader-encoding={encodingLabel}>编码：{encodingLabel}</span>
        ) : null}
        {chunkState?.hasMoreBytes ? (
          <>
            <span className="wb-source-chip wb-tabular">
              分片 {formatByteSize(chunkState.bytesLoaded)} / {formatByteSize(chunkState.totalSize)}
            </span>
            <button
              type="button"
              className="wb-toolbar-btn"
              data-text-load-more=""
              disabled={loadingMore}
              onClick={(event) => {
                event.stopPropagation();
                void handleLoadMoreChunk();
              }}
            >
              {loadingMore ? '加载中…' : '加载下一段'}
            </button>
          </>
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
                sourceKind: 'txt',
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

      {showDriftFallbackNote ? (
        <div className="wb-reader-drift-inline-note" role="status" data-txt-drift-fallback-note="">
          原文件行数或内容已变化，未在当前正文定位到原摘录行区间，可点击上方「回看原摘录快照」核对原文。
        </div>
      ) : null}

      {chunkState === null ? (
        <div className="wb-pdf-mode-tag">正在读取…</div>
      ) : (
        <LinedTextView text={chunkState.text} highlightAnchor={activeAnchor} />
      )}
    </div>
  );
}
