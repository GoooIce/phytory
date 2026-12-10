import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { preferredScrollBehavior } from '../../lib/a11y.ts';
import type { CanvasMaterialPreview } from '../../lib/canvas-material-import.ts';
import { extractMarkdownOutline } from '../../lib/materials/plugins/markdown.ts';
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
  MaterialOutlineItem,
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
import { hasMarkdownAnchorMatch, SafeMarkdownView } from './SafeMarkdownView.tsx';
import { SourceDegradationCard } from './SourceDegradationCard.tsx';
import { useWorkbench } from '../../store.ts';

function readClosestHeadingFromNode(
  container: HTMLElement,
  anchorNode: Node | null,
): { headingId?: string; headingText?: string } {
  if (!anchorNode) return {};
  const targetEl = anchorNode instanceof HTMLElement ? anchorNode : anchorNode.parentElement;
  if (!targetEl || !container.contains(targetEl)) return {};
  const headings = [...container.querySelectorAll<HTMLElement>('[data-heading-id]')];
  let matched: HTMLElement | null = null;
  for (const h of headings) {
    const rel = h.compareDocumentPosition(targetEl);
    if (
      h === targetEl
      || (rel & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      || (rel & Node.DOCUMENT_POSITION_CONTAINED_BY) !== 0
    ) {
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

function findPrecedingOutlineHeading(
  outline: readonly MaterialOutlineItem[],
  line: number | undefined,
): { headingId?: string; headingText?: string } {
  if (line === undefined || outline.length === 0) return {};
  let matched: MaterialOutlineItem | undefined;
  for (const item of outline) {
    if (typeof item.line === 'number' && item.line <= line) {
      matched = item;
    }
  }
  return matched
    ? { headingId: matched.id, headingText: matched.title }
    : {};
}

export type MarkdownReaderDisplayMode = 'rendered' | 'source';

export type MarkdownReaderViewProps = MaterialPreviewProps & {
  initialChunkState?: TextChunkState;
};

export function MarkdownReaderView(props: MarkdownReaderViewProps) {
  const en = useWorkbench((state) => state.locale === 'en');
  const { node, entry, readOnly: readOnlyProp, readerContext, initialChunkState } = props;
  const storeBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const readOnly = Boolean(readOnlyProp || storeBlocked || node.data.archived);
  const workspaceId = props.workspaceId ?? readerContext?.workspaceId;
  const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
  const desc = resolveSourceTargetDescriptor({ node, entry, workspaceId });
  const containerRef = useRef<HTMLDivElement | null>(null);

  const rememberedViewMode: MarkdownReaderDisplayMode = readerContext?.readerMemory?.viewMode === 'source'
    ? 'source'
    : 'rendered';
  const [displayMode, setDisplayMode] = useState<MarkdownReaderDisplayMode>(rememberedViewMode);
  const [outlineOpen, setOutlineOpen] = useState(true);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [activeOutlineLine, setActiveOutlineLine] = useState<number | undefined>(undefined);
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

  useEffect(() => {
    setDisplayMode(rememberedViewMode);
  }, [rememberedViewMode, props.nodeId, entry?.id]);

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
      const lineCount = countLinesInText(res.state.text);
      const outline = extractMarkdownOutline(res.state.text);
      readerContextRef.current?.onRefreshMetadata({
        fileVersion: res.state.fileVersion,
        lineCount,
        ...(!res.state.isUtf8 ? { encoding: res.state.encoding } : { encoding: undefined }),
        ...(outline.length > 0 ? { outline } : {}),
      });
    }).catch(() => {
      if (!disposed) {
        setLoadFailure({ code: 'unreadable', message: '未能读取 Markdown 文档内容。' });
      }
    });

    return () => { disposed = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadKey, workspaceId]);

  const highlight: SourceHighlightTarget | null = props.sourceHighlight ?? readerContext?.sourceHighlight ?? null;
  const activeAnchor = highlight && (!highlight.entryId || highlight.entryId === entry?.id)
    ? highlight.anchor
    : undefined;

  // Auto-load additional bounded chunks when jumping back to a line anchor beyond initial chunk in source mode.
  useEffect(() => {
    const targetLine = activeAnchor?.startLine;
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
      const outline = extractMarkdownOutline(res.state.text);
      readerContextRef.current?.onRefreshMetadata({
        fileVersion: res.state.fileVersion,
        lineCount: countLinesInText(res.state.text),
        ...(outline.length > 0 ? { outline } : {}),
      });
    }).finally(() => {
      if (!disposed) setLoadingMore(false);
    });
    return () => { disposed = true; };
  }, [activeAnchor?.startLine, chunkState, workspaceId]);

  // Auto-scroll highlighted block/line into view when content loads or jump nonce changes.
  useEffect(() => {
    if (!activeAnchor || !chunkState || !containerRef.current) return;
    const match = containerRef.current.querySelector<HTMLElement>('[data-source-highlight-match="true"]');
    if (match && typeof match.scrollIntoView === 'function') {
      match.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'center' });
    }
  }, [activeAnchor, chunkState, displayMode, highlight?.nonce]);

  const outline = useMemo<MaterialOutlineItem[]>(() => {
    if (chunkState?.text) {
      return extractMarkdownOutline(chunkState.text);
    }
    return entry?.outline ?? node.data.outline ?? preview?.outline ?? [];
  }, [chunkState?.text, entry?.outline, node.data.outline, preview?.outline]);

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
        const nextOutline = extractMarkdownOutline(res.state.text);
        readerContextRef.current?.onRefreshMetadata({
          fileVersion: res.state.fileVersion,
          lineCount: countLinesInText(res.state.text),
          ...(nextOutline.length > 0 ? { outline: nextOutline } : {}),
        });
      }
    } finally {
      setLoadingMore(false);
    }
  };

  const handleSwitchMode = (nextMode: MarkdownReaderDisplayMode) => {
    setDisplayMode(nextMode);
    setSelectionCapture(null);
    readerContext?.onUpdateReaderMemory({ viewMode: nextMode }, !readOnly);
  };

  const handleJumpToHeading = (item: MaterialOutlineItem) => {
    setActiveHeadingId(item.id);
    setActiveOutlineLine(item.line);
    if (!containerRef.current) return;
    if (displayMode === 'source' && typeof item.line === 'number') {
      const scrollToLine = () => {
        const lineEl = containerRef.current?.querySelector<HTMLElement>(`[data-line-number="${item.line}"]`);
        if (lineEl && typeof lineEl.scrollIntoView === 'function') {
          lineEl.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'start' });
        }
      };
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(scrollToLine);
      } else {
        scrollToLine();
      }
      return;
    }
    const byId = [...containerRef.current.querySelectorAll<HTMLElement>('[data-heading-id]')].find(
      (el) => el.dataset.headingId === item.id,
    );
    const target = byId ?? [...containerRef.current.querySelectorAll<HTMLElement>('[data-heading-text]')].find(
      (el) => el.dataset.headingText === item.title,
    );
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'start' });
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
    if (displayMode === 'source') {
      const lineRange = readLineRangeFromSelection(containerRef.current, sel);
      const heading = findPrecedingOutlineHeading(outline, lineRange.startLine);
      setSelectionCapture({
        text,
        anchor: {
          ...lineRange,
          ...heading,
          quote: text.slice(0, 240),
        },
      });
      return;
    }
    const startContainer = sel.rangeCount > 0 ? sel.getRangeAt(0).startContainer : sel.anchorNode;
    const heading = readClosestHeadingFromNode(containerRef.current, startContainer);
    const outlineMatch = heading.headingId
      ? outline.find((item) => item.id === heading.headingId)
      : undefined;
    setSelectionCapture({
      text,
      anchor: {
        ...heading,
        ...(outlineMatch?.line ? { startLine: outlineMatch.line } : {}),
        quote: text.slice(0, 240),
      },
    });
  };

  const canOpenSystemApp = !readOnly && Boolean(readerContext?.onOpenSystemApp);

  if (loadFailure && !chunkState) {
    return (
      <SourceDegradationCard
        title={desc.name}
        formatLabel="文档"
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
  const anchorMatched = Boolean(
    activeAnchor
    && chunkState
    && (displayMode === 'source'
      ? hasLinedTextAnchorMatch(lines, activeAnchor)
      : hasMarkdownAnchorMatch(chunkState.text, activeAnchor)),
  );
  const showDriftFallbackNote = Boolean(
    readerContext?.versionDrifted
    && activeAnchor
    && chunkState
    && !anchorMatched,
  );

  return (
    <div
      ref={containerRef}
      className="wb-material-preview wb-reader-text-container"
      data-material-preview="markdown"
      data-reader-readonly={readOnly ? 'true' : undefined}
      onMouseUp={handleCaptureSelection}
      onKeyUp={handleCaptureSelection}
    >
      <div className="wb-reader-text-meta-bar">
        <div className="wb-reader-mode-toggle" role="group" aria-label={en ? 'Markdown view mode' : 'Markdown 阅读模式'} data-md-view-toggle="">
          <button
            type="button"
            className="wb-toolbar-btn"
            data-md-mode-btn="rendered"
            aria-pressed={displayMode === 'rendered'}
            onClick={(event) => {
              event.stopPropagation();
              handleSwitchMode('rendered');
            }}
          >
            {en ? 'Rendered' : '渲染'}
          </button>
          <button
            type="button"
            className="wb-toolbar-btn"
            data-md-mode-btn="source"
            aria-pressed={displayMode === 'source'}
            onClick={(event) => {
              event.stopPropagation();
              handleSwitchMode('source');
            }}
          >
            {en ? 'Source' : '源码'}
          </button>
        </div>

        {outline.length > 0 ? (
          <button
            type="button"
            className="wb-toolbar-btn"
            data-md-outline-toggle=""
            aria-expanded={outlineOpen}
            onClick={(event) => {
              event.stopPropagation();
              setOutlineOpen((prev) => !prev);
            }}
          >
            {en ? (
              <>Outline (<span className="wb-tabular">{outline.length}</span>)</>
            ) : (
              <>大纲（<span className="wb-tabular">{outline.length}</span>）</>
            )}
          </button>
        ) : null}

        {typeof lineCount === 'number' && lineCount > 0 ? (
          <span className="wb-source-chip wb-tabular">{en ? `${lineCount} lines` : `${lineCount} 行`}</span>
        ) : null}
        {encodingLabel ? (
          <span className="wb-source-chip" data-reader-encoding={encodingLabel}>{en ? `Encoding: ${encodingLabel}` : `编码：${encodingLabel}`}</span>
        ) : null}
        {chunkState?.hasMoreBytes ? (
          <>
            <span className="wb-source-chip wb-tabular">
              {en ? 'Loaded ' : '已加载 '}{formatByteSize(chunkState.bytesLoaded)} / {formatByteSize(chunkState.totalSize)}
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
              {loadingMore ? (en ? 'Loading…' : '加载中…') : (en ? 'Load more' : '加载下一段')}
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
                sourceKind: 'md',
                text: selectionCapture.text,
                anchor: selectionCapture.anchor,
              });
              setSelectionCapture(null);
            }}
          >
            {en ? 'Create excerpt' : '生成资料摘录'}
          </button>
        ) : null}
      </div>

      {showDriftFallbackNote ? (
        <div className="wb-reader-drift-inline-note" role="status" data-md-drift-fallback-note="">
          {en
            ? 'This document changed and the excerpt could not be matched; use "View excerpt snapshot" above to inspect the original text.'
            : '当前文档已更新，正文未定位到原摘录匹配片段，可点击上方「回看原摘录快照」核对原文。'}
        </div>
      ) : null}

      {outlineOpen && outline.length > 0 ? (
        <nav className="wb-reader-md-outline" aria-label={en ? 'Markdown outline' : 'Markdown 标题大纲'} data-md-outline="">
          <div className="wb-reader-md-outline-list">
            {outline.map((item) => {
              const isActive = activeHeadingId === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`wb-reader-md-outline-item${isActive ? ' is-active' : ''}`}
                  data-md-outline-item={item.id}
                  data-md-outline-level={item.level}
                  style={{ paddingLeft: `${Math.min(4, Math.max(0, item.level - 1)) * 12 + 8}px` }}
                  onClick={(event) => {
                    event.stopPropagation();
                    handleJumpToHeading(item);
                  }}
                >
                  <span className="wb-reader-md-outline-title">{item.title}</span>
                  {typeof item.line === 'number' ? (
                    <span className="wb-reader-md-outline-line wb-tabular">L{item.line}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </nav>
      ) : null}

      {chunkState === null ? (
        <div className="wb-pdf-mode-tag">{en ? 'Loading…' : '正在读取…'}</div>
      ) : displayMode === 'source' ? (
        <LinedTextView
          text={chunkState.text}
          highlightAnchor={activeAnchor}
          activeLine={activeOutlineLine}
        />
      ) : (
        <SafeMarkdownView text={chunkState.text} highlightAnchor={activeAnchor} />
      )}
    </div>
  );
}
