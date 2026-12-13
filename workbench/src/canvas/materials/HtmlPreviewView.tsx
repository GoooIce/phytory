import {
  createElement,
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { preferredScrollBehavior } from '../../lib/a11y.ts';
import {
  sanitizeHtmlToDocument,
  type HtmlBlockedStats,
  type SanitizedHtmlDocument,
  type SanitizedHtmlNode,
} from '../../lib/materials/html-sanitizer.ts';
import { decodeHtmlBytesWithHint } from '../../lib/materials/plugins/html.ts';
import {
  loadSourceBytes,
  resolveSourceTargetDescriptor,
  type SourceLoadErrorCode,
} from '../../lib/materials/source-loader.ts';
import {
  countLinesInText,
  formatEncodingDisplayLabel,
  isProbablyBinaryBytes,
} from '../../lib/materials/text-encoding.ts';
import type {
  MaterialPreviewProps,
  SourceExcerptAnchor,
  SourceHighlightTarget,
} from '../../lib/materials/types.ts';
import { RetrieveOriginalButton } from './RetrieveOriginalButton.tsx';
import { resolveDegradationRecoveryProps, SourceDegradationCard } from './SourceDegradationCard.tsx';
import { canWriteGraph, useWorkbench } from '../../store.ts';

const MAX_READER_HTML_BYTES = 512 * 1024;

export type HtmlReaderViewMode = 'static' | 'text' | 'source';

const BLOCK_INDEXED_TAGS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'blockquote', 'pre', 'ul', 'ol', 'table', 'figure', 'details',
]);

const VOID_RENDER_TAGS = new Set(['img', 'br', 'hr']);

function collectNodePlainText(nodes: SanitizedHtmlNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text') out += node.text;
    else if (node.type === 'blocked-media') out += node.alt;
    else out += collectNodePlainText(node.children);
  }
  return out.replace(/\s+/g, ' ').trim();
}

function matchesStaticBlockHighlight(
  node: Extract<SanitizedHtmlNode, { type: 'element' }>,
  blockIndex: number | undefined,
  anchor: SourceExcerptAnchor | undefined,
): boolean {
  if (!anchor) return false;
  if (blockIndex !== undefined && anchor.blockIndex !== undefined) {
    return blockIndex === anchor.blockIndex;
  }
  if (node.headingId && anchor.headingId && node.headingId === anchor.headingId) {
    return true;
  }
  if (node.headingText && anchor.headingText && node.headingText === anchor.headingText.trim()) {
    return true;
  }
  if (anchor.quote && blockIndex !== undefined && !['ul', 'ol', 'table'].includes(node.tag)) {
    const q = anchor.quote.trim();
    if (q.length >= 4) {
      const text = collectNodePlainText(node.children);
      if (text.includes(q.slice(0, 80))) return true;
    }
  }
  return false;
}

function scrollToInternalAnchor(container: HTMLElement | null, rawFragment: string): void {
  if (!container || !rawFragment) return;
  const decoded = (() => {
    try {
      return decodeURIComponent(rawFragment);
    } catch {
      return rawFragment;
    }
  })();
  const candidates = [...container.querySelectorAll<HTMLElement>('[id], [data-heading-id]')];
  const matched = candidates.find(el => el.id === decoded || el.dataset.headingId === decoded);
  if (matched && typeof matched.scrollIntoView === 'function') {
    matched.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'center' });
  }
}

function formatBlockedStatsSummary(stats: HtmlBlockedStats): string | null {
  const parts: string[] = [];
  const scriptsAndHandlers = stats.scripts + stats.handlers;
  if (scriptsAndHandlers > 0) parts.push(`${scriptsAndHandlers} 处脚本/事件`);
  if (stats.activeElements > 0) parts.push(`${stats.activeElements} 个活动元素`);
  const networkAndLinks = stats.externalResources + stats.unsafeLinks;
  if (networkAndLinks > 0) parts.push(`${networkAndLinks} 处外链/危险 URI`);
  return parts.length > 0 ? `已拦截 ${parts.join('、')}` : null;
}

function renderSanitizedNodes(
  nodes: SanitizedHtmlNode[],
  keyPrefix: string,
  anchor: SourceExcerptAnchor | undefined,
  blockCounter: { count: number },
): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    if (node.type === 'text') {
      return <Fragment key={key}>{node.text}</Fragment>;
    }
    if (node.type === 'blocked-media') {
      return (
        <span
          key={key}
          className="wb-html-blocked-media"
          data-html-blocked-media={node.reason}
        >
          {`[已屏蔽${node.reason === 'external' ? '外链' : '不安全'}图片${node.alt ? `：${node.alt}` : ''}]`}
        </span>
      );
    }

    const isBlockIndexed = BLOCK_INDEXED_TAGS.has(node.tag);
    const blockIndex = isBlockIndexed ? blockCounter.count++ : undefined;
    const matched = matchesStaticBlockHighlight(node, blockIndex, anchor);

    const elementProps: Record<string, unknown> = {
      key,
      ...(node.attrs.id ? { id: node.attrs.id } : {}),
      ...(node.attrs.title ? { title: node.attrs.title } : {}),
      ...(node.attrs.style ? { style: node.attrs.style as CSSProperties } : {}),
      ...(blockIndex !== undefined ? { 'data-html-block-index': blockIndex } : {}),
      ...(node.headingId ? { 'data-heading-id': node.headingId } : {}),
      ...(node.headingText ? { 'data-heading-text': node.headingText } : {}),
      ...(matched ? { 'data-source-highlight-match': 'true', className: 'wb-source-highlight-match' } : {}),
    };

    if (node.tag === 'table') {
      return (
        <div
          key={key}
          className={`wb-html-table-wrap${matched ? ' wb-source-highlight-match' : ''}`}
          data-html-block-index={blockIndex}
          data-source-highlight-match={matched ? 'true' : undefined}
        >
          <table>
            {renderSanitizedNodes(node.children, key, anchor, blockCounter)}
          </table>
        </div>
      );
    }

    if (node.tag === 'img') {
      return (
        <img
          key={key}
          src={node.attrs.src}
          alt={node.attrs.alt ?? ''}
          title={node.attrs.title}
          className="wb-html-inline-img"
        />
      );
    }

    if (node.tag === 'a' && node.attrs.href) {
      const href = node.attrs.href;
      if (href.startsWith('#')) {
        elementProps.href = href;
        elementProps.onClick = (event: MouseEvent<HTMLAnchorElement>) => {
          event.preventDefault();
          event.stopPropagation();
          const container = event.currentTarget.closest<HTMLElement>('.wb-html-static-view');
          scrollToInternalAnchor(container, href.slice(1));
        };
      } else {
        elementProps.href = href;
        elementProps.target = '_blank';
        elementProps.rel = 'noopener noreferrer';
      }
    }

    if (node.attrs.colSpan) elementProps.colSpan = node.attrs.colSpan;
    if (node.attrs.rowSpan) elementProps.rowSpan = node.attrs.rowSpan;
    if (node.attrs.start !== undefined) elementProps.start = node.attrs.start;

    if (VOID_RENDER_TAGS.has(node.tag)) {
      return createElement(node.tag, elementProps);
    }

    const children = renderSanitizedNodes(node.children, key, anchor, blockCounter);
    return createElement(node.tag, elementProps, ...children);
  });
}

export function SanitizedHtmlStaticView({
  doc,
  highlightAnchor,
}: {
  doc: SanitizedHtmlDocument;
  highlightAnchor?: SourceExcerptAnchor;
}) {
  const blockCounter = { count: 0 };
  const titleMatched = Boolean(doc.title && highlightAnchor?.headingId === 'html-title');
  const blockedSummary = formatBlockedStatsSummary(doc.blockedStats);

  return (
    <div className="wb-html-static-view" data-html-static-view="">
      <div className="wb-html-safety-banner" data-html-safety-banner="" role="status">
        <span>已按 ADR-0005 静态净化渲染：脚本、事件与外部请求已禁用</span>
        {blockedSummary ? (
          <span className="wb-source-chip wb-tabular" data-html-blocked-summary="">
            {blockedSummary}
          </span>
        ) : null}
      </div>

      {doc.title ? (
        <div
          className={`wb-html-doc-title${titleMatched ? ' wb-source-highlight-match' : ''}`}
          data-heading-id="html-title"
          data-heading-text={doc.title}
          data-source-highlight-match={titleMatched ? 'true' : undefined}
        >
          {doc.title}
        </div>
      ) : null}

      <div className="wb-html-article markdownText">
        {doc.blocks.length > 0 ? (
          renderSanitizedNodes(doc.blocks, 'html', highlightAnchor, blockCounter)
        ) : (
          <p className="wb-empty-line">（该 HTML 文档无可显示的静态正文内容）</p>
        )}
      </div>
    </div>
  );
}

function normalizeViewMode(raw: string | undefined): HtmlReaderViewMode {
  if (raw === 'text' || raw === 'source' || raw === 'static') return raw;
  return 'static';
}

function readClosestHtmlAnchor(container: HTMLElement, sel: Selection): SourceExcerptAnchor {
  const anchorNode = sel.anchorNode;
  const targetEl = anchorNode instanceof HTMLElement ? anchorNode : anchorNode?.parentElement;
  let headingId: string | undefined;
  let headingText: string | undefined;
  let blockIndex: number | undefined;

  if (targetEl && container.contains(targetEl)) {
    const headings = [...container.querySelectorAll<HTMLElement>('[data-heading-id]')];
    let matchedHeading: HTMLElement | null = null;
    for (const h of headings) {
      const rel = h.compareDocumentPosition(targetEl);
      if (h === targetEl || (rel & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 || (rel & Node.DOCUMENT_POSITION_CONTAINED_BY) !== 0) {
        matchedHeading = h;
      } else {
        break;
      }
    }
    if (matchedHeading) {
      headingId = matchedHeading.dataset.headingId || undefined;
      headingText = matchedHeading.dataset.headingText || matchedHeading.textContent?.trim() || undefined;
    }

    const blockEl = targetEl.closest<HTMLElement>('[data-html-block-index]');
    if (blockEl && container.contains(blockEl)) {
      const idx = Number.parseInt(blockEl.dataset.htmlBlockIndex ?? '', 10);
      if (Number.isFinite(idx) && idx >= 0) blockIndex = idx;
    }
  }

  return {
    ...(headingId ? { headingId } : {}),
    ...(headingText ? { headingText, sectionTitle: headingText } : {}),
    ...(blockIndex !== undefined ? { blockIndex } : {}),
  };
}

function readLineRange(container: HTMLElement, sel: Selection): { startLine?: number; endLine?: number } {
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

export function HtmlPreviewView(props: MaterialPreviewProps) {
  const { node, entry, readOnly: readOnlyProp, readerContext } = props;
  const storeBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const readOnly = Boolean(readOnlyProp || storeBlocked || node.data.archived);
  const workspaceId = props.workspaceId ?? readerContext?.workspaceId;
  const desc = resolveSourceTargetDescriptor({ node, entry, workspaceId });
  const containerRef = useRef<HTMLDivElement | null>(null);

  const rememberedMode = normalizeViewMode(readerContext?.readerMemory?.viewMode);
  const [viewMode, setViewMode] = useState<HtmlReaderViewMode>(rememberedMode);
  const [rawSource, setRawSource] = useState<string | null>(null);
  const [sanitizedDoc, setSanitizedDoc] = useState<SanitizedHtmlDocument | null>(null);
  const [encoding, setEncoding] = useState<string | undefined>(undefined);
  const [truncated, setTruncated] = useState(false);
  const [loadFailure, setLoadFailure] = useState<{ code: SourceLoadErrorCode; message: string } | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [openingBrowser, setOpeningBrowser] = useState(false);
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
    setViewMode(normalizeViewMode(readerContext?.readerMemory?.viewMode));
  }, [props.nodeId, entry?.id, readerContext?.readerMemory?.viewMode]);

  const highlight: SourceHighlightTarget | null = props.sourceHighlight ?? readerContext?.sourceHighlight ?? null;
  const activeAnchor = highlight && (!highlight.entryId || highlight.entryId === entry?.id)
    ? highlight.anchor
    : undefined;

  useEffect(() => {
    if (!activeAnchor) return;
    if (activeAnchor.headingId || activeAnchor.blockIndex !== undefined) {
      setViewMode('static');
    } else if (activeAnchor.sectionTitle === 'HTML 源码') {
      setViewMode('source');
    } else if (activeAnchor.startLine !== undefined) {
      setViewMode('text');
    }
  }, [activeAnchor, highlight?.nonce, highlight?.excerptNodeId]);

  const loadKey = `${props.nodeId}:${entry?.id ?? ''}:${desc.resolvedPath}:${desc.handleId ?? ''}:${workspaceId ?? ''}:${retryNonce}`;

  useEffect(() => {
    let disposed = false;
    setRawSource(null);
    setSanitizedDoc(null);
    setLoadFailure(null);
    setSelectionCapture(null);

    void loadSourceBytes(
      { node: nodeRef.current, entry: entryRef.current, workspaceId },
      { length: MAX_READER_HTML_BYTES },
    ).then((loaded) => {
      if (disposed) return;
      if (!loaded.ok) {
        setLoadFailure({ code: loaded.code, message: loaded.message });
        return;
      }
      const decoded = decodeHtmlBytesWithHint(loaded.bytes, {
        maxBytes: MAX_READER_HTML_BYTES,
        sourceTruncated: loaded.truncated,
      });
      if (isProbablyBinaryBytes(loaded.bytes, decoded)) {
        setLoadFailure({
          code: 'corrupted',
          message: '文件内容包含二进制字节，无法按 HTML 文档安全预览，请使用系统默认浏览器打开。',
        });
        return;
      }
      const doc = sanitizeHtmlToDocument(decoded.text);
      setRawSource(decoded.text);
      setSanitizedDoc(doc);
      setEncoding(decoded.isUtf8 ? undefined : decoded.encoding);
      setTruncated(decoded.truncated);

      const lineCount = countLinesInText(decoded.text);
      readerContextRef.current?.onRefreshMetadata({
        fileVersion: loaded.fileVersion,
        lineCount,
        ...(!decoded.isUtf8 ? { encoding: decoded.encoding } : { encoding: undefined }),
        ...(doc.outline.length > 0 ? { outline: doc.outline } : {}),
      });
    }).catch(() => {
      if (!disposed) {
        setLoadFailure({ code: 'unreadable', message: '未能读取 HTML 文档内容。' });
      }
    });

    return () => { disposed = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadKey, workspaceId]);

  useEffect(() => {
    if (!activeAnchor || rawSource === null || !containerRef.current) return;
    const match = containerRef.current.querySelector<HTMLElement>('[data-source-highlight-match="true"]');
    if (match && typeof match.scrollIntoView === 'function') {
      match.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'center' });
    }
  }, [activeAnchor, rawSource, viewMode, highlight?.nonce]);

  const switchMode = (next: HtmlReaderViewMode) => {
    setViewMode(next);
    setSelectionCapture(null);
    readerContext?.onUpdateReaderMemory({ viewMode: next }, !readOnly);
  };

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
    const anchor: SourceExcerptAnchor = viewMode === 'static'
      ? { ...readClosestHtmlAnchor(containerRef.current, sel), quote: text.slice(0, 240) }
      : {
          ...readLineRange(containerRef.current, sel),
          ...(viewMode === 'source' ? { sectionTitle: 'HTML 源码' } : {}),
          quote: text.slice(0, 240),
        };
    setSelectionCapture({ text, anchor });
  };

  const degradationRecovery = resolveDegradationRecoveryProps({
    readOnly,
    workspaceId,
    hasWorkspacePath: desc.hasWorkspacePath,
    readerContext,
    entry,
  });
  const canOpenBrowser = degradationRecovery.canOpenSystemApp && Boolean((workspaceId && desc.hasWorkspacePath) || desc.handleId);

  if (loadFailure && rawSource === null) {
    return (
      <SourceDegradationCard
        title={desc.name}
        formatLabel="网页"
        size={desc.size}
        code={loadFailure.code}
        reason={loadFailure.message}
        resolvedPath={desc.hasWorkspacePath ? desc.resolvedPath : undefined}
        handleId={desc.handleId}
        {...degradationRecovery}
        onRetry={() => setRetryNonce((n) => n + 1)}
      />
    );
  }

  const encodingLabel = formatEncodingDisplayLabel(encoding ?? entry?.encoding ?? node.data.encoding);
  const linedContent = viewMode === 'text'
    ? (sanitizedDoc?.plainText ?? '')
    : viewMode === 'source'
      ? (rawSource ?? '')
      : '';
  const lines = viewMode === 'static' || rawSource === null
    ? []
    : linedContent.replace(/\r\n?/g, '\n').split('\n');

  return (
    <div
      ref={containerRef}
      className="wb-material-preview wb-reader-html-container"
      data-material-preview="html"
      data-html-view-mode={viewMode}
      onMouseUp={handleCaptureSelection}
      onKeyUp={handleCaptureSelection}
    >
      <div className="wb-reader-html-toolbar">
        <div className="wb-reader-html-tabs" role="tablist" aria-label="HTML 视图模式">
          <button
            type="button"
            role="tab"
            className={`wb-toolbar-btn${viewMode === 'static' ? ' is-active' : ''}`}
            data-html-view-tab="static"
            aria-selected={viewMode === 'static'}
            aria-pressed={viewMode === 'static'}
            onClick={(event) => { event.stopPropagation(); switchMode('static'); }}
          >
            静态视图
          </button>
          <button
            type="button"
            role="tab"
            className={`wb-toolbar-btn${viewMode === 'text' ? ' is-active' : ''}`}
            data-html-view-tab="text"
            aria-selected={viewMode === 'text'}
            aria-pressed={viewMode === 'text'}
            onClick={(event) => { event.stopPropagation(); switchMode('text'); }}
          >
            纯文本
          </button>
          <button
            type="button"
            role="tab"
            className={`wb-toolbar-btn${viewMode === 'source' ? ' is-active' : ''}`}
            data-html-view-tab="source"
            aria-selected={viewMode === 'source'}
            aria-pressed={viewMode === 'source'}
            onClick={(event) => { event.stopPropagation(); switchMode('source'); }}
          >
            源码
          </button>
        </div>

        <div className="wb-reader-html-toolbar-actions">
          {encodingLabel ? (
            <span className="wb-source-chip" data-reader-encoding={encodingLabel}>编码：{encodingLabel}</span>
          ) : null}
          {truncated ? (
            <span className="wb-source-chip">已按前 512 KB 限流预览</span>
          ) : null}
          {canOpenBrowser ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-html-open-browser=""
              disabled={openingBrowser}
              onClick={(event) => {
                event.stopPropagation();
                if (readOnly || !readerContext?.onOpenSystemApp || openingBrowser) return;
                setOpeningBrowser(true);
                void readerContext.onOpenSystemApp(entry).finally(() => setOpeningBrowser(false));
              }}
            >
              {openingBrowser ? '正在打开…' : '用系统默认浏览器打开'}
            </button>
          ) : desc.handleId ? (
            <RetrieveOriginalButton handleId={desc.handleId} filename={desc.name} />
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
                  sourceKind: 'html',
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
      </div>

      {rawSource === null || !sanitizedDoc ? (
        <div className="wb-pdf-mode-tag">正在读取并静态净化 HTML…</div>
      ) : viewMode === 'static' ? (
        <SanitizedHtmlStaticView
          doc={sanitizedDoc}
          highlightAnchor={activeAnchor}
        />
      ) : (
        <div className="wb-reader-lined-text markdownText" data-reader-lined-text="" data-html-lined-mode={viewMode}>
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
