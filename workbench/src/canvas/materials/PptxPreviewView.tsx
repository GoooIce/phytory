import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isImeComposing, preferredScrollBehavior } from '../../lib/a11y.ts';
import type { CanvasMaterialPreview } from '../../lib/canvas-material-import.ts';
import { syncCompanionMarkdownCache } from '../../lib/materials/ooxml-cache.ts';
import { classifyOoxmlError } from '../../lib/materials/ooxml-zip.ts';
import {
  formatPageRangesCompact,
  formatPageRangesText,
  isPageInRanges,
  normalizePageRanges,
  parsePageRangesInput,
  togglePageInRanges,
  updateNodePageRanges,
} from '../../lib/materials/page-ranges.ts';
import { isLegacyPptFile } from '../../lib/materials/plugins/pptx.ts';
import {
  parsePptx,
  renderPptxToMarkdown,
  type ParsedPptxDocument,
  type ParsedPptxSlide,
} from '../../lib/materials/pptx-parser.ts';
import {
  loadSourceBytes,
  resolveSourceTargetDescriptor,
  type SourceLoadErrorCode,
} from '../../lib/materials/source-loader.ts';
import type {
  MaterialPageRange,
  MaterialPreviewProps,
  SourceExcerptAnchor,
  SourceHighlightTarget,
} from '../../lib/materials/types.ts';
import { useWorkbench } from '../../store.ts';
import { sha256Hex } from '../../lib/materials/workspace-reference.ts';
import { SourceDegradationCard } from './SourceDegradationCard.tsx';

function slideMatchesBlockHighlight(
  slide: ParsedPptxSlide,
  blockIndex: number | undefined,
  text: string,
  anchor: SourceExcerptAnchor | undefined,
): boolean {
  if (!anchor || anchor.slideNumber !== slide.slideNumber) return false;
  if (typeof anchor.blockIndex === 'number' && typeof blockIndex === 'number') {
    return anchor.blockIndex === blockIndex;
  }
  if (anchor.blockIndex === undefined && anchor.quote) {
    const q = anchor.quote.trim();
    if (q.length >= 4 && text.includes(q.slice(0, 80))) return true;
  }
  return false;
}

export interface PptxDeckBodyProps {
  deck: ParsedPptxDocument;
  imageUrlMap: ReadonlyMap<string, string>;
  highlightAnchor?: SourceExcerptAnchor;
  pageRanges: MaterialPageRange[];
  rangeDraft: string;
  rangeError: string | null;
  readOnly: boolean;
  canSelectRange: boolean;
  companionCachePath?: string;
  selectionCapture: { text: string; anchor: SourceExcerptAnchor } | null;
  onChangeRangeDraft: (value: string) => void;
  onApplyRangeDraft: () => void;
  onClearRanges: () => void;
  onToggleSlideRange: (slideNumber: number) => void;
  onJumpSlide: (slideNumber: number) => void;
  onCreateExcerpt?: () => void;
}

export function PptxDeckBody({
  deck,
  imageUrlMap,
  highlightAnchor,
  pageRanges,
  rangeDraft,
  rangeError,
  readOnly,
  canSelectRange,
  companionCachePath,
  selectionCapture,
  onChangeRangeDraft,
  onApplyRangeDraft,
  onClearRanges,
  onToggleSlideRange,
  onJumpSlide,
  onCreateExcerpt,
}: PptxDeckBodyProps) {
  const rangeCompact = formatPageRangesCompact(pageRanges);

  return (
    <div className="wb-pptx-reader" data-pptx-reader="">
      <div className="wb-reader-text-meta-bar">
        <span className="wb-source-chip wb-tabular">共 {deck.slideCount} 页幻灯片</span>
        {deck.notesCount > 0 ? (
          <span className="wb-source-chip wb-tabular">{deck.notesCount} 页含演讲者备注</span>
        ) : null}
        {deck.tableCount > 0 ? (
          <span className="wb-source-chip wb-tabular">{deck.tableCount} 张表格</span>
        ) : null}
        {companionCachePath ? (
          <span className="wb-source-chip" data-companion-cache={companionCachePath} title={companionCachePath}>
            已同步伴生 Markdown
          </span>
        ) : null}
        {selectionCapture && onCreateExcerpt ? (
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            data-reader-create-excerpt=""
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              onCreateExcerpt();
            }}
          >
            生成资料摘录
          </button>
        ) : null}
      </div>

      {canSelectRange ? (
        <div className="wb-pptx-range-bar nodrag nopan" data-pptx-range-bar="">
          <label className="wb-pptx-range-label">
            <span>引用页范围</span>
            <input
              type="text"
              className="wb-pptx-range-input wb-tabular"
              data-pptx-range-input=""
              aria-label="幻灯片页码范围"
              placeholder={`如 1-3, ${Math.min(5, deck.slideCount)}`}
              value={rangeDraft}
              disabled={readOnly}
              onChange={(event) => onChangeRangeDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === 'Enter') {
                  event.preventDefault();
                  if (isImeComposing(event)) return;
                  onApplyRangeDraft();
                }
              }}
            />
          </label>
          <button
            type="button"
            className="wb-toolbar-btn"
            data-pptx-range-apply=""
            disabled={readOnly}
            onClick={(event) => {
              event.stopPropagation();
              onApplyRangeDraft();
            }}
          >
            应用
          </button>
          {pageRanges.length > 0 ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-pptx-range-clear=""
              disabled={readOnly}
              onClick={(event) => {
                event.stopPropagation();
                onClearRanges();
              }}
            >
              清空
            </button>
          ) : null}
          <span className="wb-source-range-chip wb-tabular" data-pptx-range-summary="">
            {rangeCompact ? `已选：第 ${rangeCompact} 页` : '未限定范围（整份引用）'}
          </span>
          {rangeError ? (
            <span role="alert" className="wb-retrieve-error">{rangeError}</span>
          ) : null}
        </div>
      ) : null}

      {deck.warnings.length > 0 ? (
        <div className="wb-docx-warnings" role="status">
          {deck.warnings.map((w, idx) => (
            <div key={idx} className="wb-source-meta-inline">{w}</div>
          ))}
        </div>
      ) : null}

      {deck.outline.length > 0 ? (
        <nav className="wb-pptx-outline" data-pptx-outline="" aria-label="幻灯片目录">
          {deck.slides.map((slide) => {
            const selected = isPageInRanges(slide.slideNumber, pageRanges);
            return (
              <button
                key={slide.slideNumber}
                type="button"
                className={`wb-pptx-outline-chip${selected ? ' is-selected' : ''}`}
                data-slide-jump={slide.slideNumber}
                onClick={(event) => {
                  event.stopPropagation();
                  onJumpSlide(slide.slideNumber);
                }}
              >
                <span className="wb-pptx-outline-no wb-tabular">P{slide.slideNumber}</span>
                <span className="wb-pptx-outline-title">{slide.title}</span>
              </button>
            );
          })}
        </nav>
      ) : null}

      <div className="wb-pptx-slides" data-pptx-slides="">
        {deck.slides.map((slide) => {
          const isSelected = isPageInRanges(slide.slideNumber, pageRanges);
          const isTargetSlide = highlightAnchor?.slideNumber === slide.slideNumber;
          const anyInnerMatched = isTargetSlide && (
            slide.body.some((item) => slideMatchesBlockHighlight(slide, item.blockIndex, item.text, highlightAnchor))
            || (slide.notes && slideMatchesBlockHighlight(slide, -1, slide.notes, highlightAnchor))
          );
          const highlightCard = isTargetSlide && !anyInnerMatched;

          return (
            <article
              key={slide.slideNumber}
              className={`wb-pptx-slide-card${isSelected ? ' is-in-range' : ''}${highlightCard ? ' wb-source-highlight-match' : ''}`}
              data-slide-number={slide.slideNumber}
              data-slide-title={slide.title}
              data-source-highlight-match={highlightCard ? 'true' : undefined}
            >
              <header className="wb-pptx-slide-head">
                <div className="wb-pptx-slide-title-group">
                  <span className="wb-source-badge wb-tabular">第 {slide.slideNumber} 页</span>
                  <h3 className="wb-pptx-slide-title">{slide.title}</h3>
                </div>
                {canSelectRange ? (
                  <label className="wb-pptx-slide-check nodrag nopan" onClick={(event) => event.stopPropagation()}>
                    <input
                      type="checkbox"
                      data-pptx-slide-checkbox={slide.slideNumber}
                      aria-label={`引用第 ${slide.slideNumber} 页幻灯片`}
                      checked={isSelected}
                      disabled={readOnly}
                      onChange={() => onToggleSlideRange(slide.slideNumber)}
                    />
                    <span>引用此页</span>
                  </label>
                ) : null}
              </header>

              {slide.subtitle ? (
                <div className="wb-pptx-slide-subtitle">{slide.subtitle}</div>
              ) : null}

              {slide.body.length > 0 ? (
                <div className="wb-pptx-slide-body">
                  {slide.body.map((item) => {
                    const matched = slideMatchesBlockHighlight(slide, item.blockIndex, item.text, highlightAnchor);
                    return (
                      <div
                        key={`s-${slide.slideNumber}-b-${item.blockIndex}`}
                        className={`wb-pptx-body-line${item.isBullet ? ' is-bullet' : ''}${matched ? ' wb-source-highlight-match' : ''}`}
                        style={item.level > 0 ? { paddingLeft: `${Math.min(item.level, 5) * 16}px` } : undefined}
                        data-block-index={item.blockIndex}
                        data-source-highlight-match={matched ? 'true' : undefined}
                      >
                        {item.isBullet ? <span className="wb-pptx-bullet" aria-hidden="true">•</span> : null}
                        <span>{item.text}</span>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {slide.tables.map((table) => {
                const header = table.rows[0] ?? [];
                const bodyRows = table.rows.slice(1);
                return (
                  <div
                    key={`s-${slide.slideNumber}-tbl-${table.blockIndex}`}
                    className="wb-md-table-wrap"
                    data-block-index={table.blockIndex}
                  >
                    <table>
                      {header.length > 0 ? (
                        <thead>
                          <tr>
                            {header.map((cell, cIdx) => <th key={cIdx}>{cell}</th>)}
                          </tr>
                        </thead>
                      ) : null}
                      {bodyRows.length > 0 ? (
                        <tbody>
                          {bodyRows.map((row, rIdx) => (
                            <tr key={rIdx}>
                              {row.map((cell, cIdx) => <td key={cIdx}>{cell}</td>)}
                            </tr>
                          ))}
                        </tbody>
                      ) : null}
                    </table>
                  </div>
                );
              })}

              {slide.images.length > 0 || (slide.unsupportedMedia && slide.unsupportedMedia.length > 0) ? (
                <div className="wb-pptx-media-grid">
                  {slide.images.map((img) => {
                    const src = imageUrlMap.get(img.id);
                    if (!src) return null;
                    return (
                      <figure key={img.id} className="wb-pptx-figure">
                        <img src={src} alt={img.alt} loading="lazy" className="wb-docx-img" />
                        {img.alt ? <figcaption className="wb-docx-figcaption">{img.alt}</figcaption> : null}
                      </figure>
                    );
                  })}
                  {slide.unsupportedMedia?.map((item) => (
                    <div key={item.id} className="wb-docx-media-note" data-unsupported-media="">
                      <span>{item.alt}</span>
                      <span className="wb-source-meta-inline">{item.reason}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              {slide.notes ? (
                <section
                  className={`wb-pptx-notes${slideMatchesBlockHighlight(slide, -1, slide.notes, highlightAnchor) ? ' wb-source-highlight-match' : ''}`}
                  data-slide-notes={slide.slideNumber}
                  data-source-highlight-match={slideMatchesBlockHighlight(slide, -1, slide.notes, highlightAnchor) ? 'true' : undefined}
                  aria-label={`第 ${slide.slideNumber} 页演讲者备注`}
                >
                  <div className="wb-pptx-notes-label">演讲者备注</div>
                  <p className="wb-pptx-notes-text">{slide.notes}</p>
                </section>
              ) : null}

              {slide.body.length === 0 && slide.tables.length === 0 && slide.images.length === 0 && !slide.subtitle && !slide.notes ? (
                <div className="wb-empty-line">本页无提取出的文本或内嵌图。</div>
              ) : null}
            </article>
          );
        })}
      </div>
    </div>
  );
}

function resolvePptxAnchorFromSelection(container: HTMLElement, anchorNode: Node | null, quote: string): SourceExcerptAnchor {
  const el = anchorNode instanceof HTMLElement ? anchorNode : anchorNode?.parentElement;
  const slideEl = el?.closest<HTMLElement>('[data-slide-number]');
  const slideNumber = slideEl && container.contains(slideEl)
    ? Number.parseInt(slideEl.dataset.slideNumber ?? '', 10)
    : Number.NaN;
  const sectionTitle = slideEl && container.contains(slideEl)
    ? (slideEl.dataset.slideTitle || undefined)
    : undefined;
  const blockEl = el?.closest<HTMLElement>('[data-block-index]');
  const blockIndex = blockEl && container.contains(blockEl)
    ? Number.parseInt(blockEl.dataset.blockIndex ?? '', 10)
    : Number.NaN;

  return {
    ...(Number.isInteger(slideNumber) && slideNumber >= 1 ? { slideNumber } : {}),
    ...(sectionTitle ? { sectionTitle } : {}),
    ...(Number.isInteger(blockIndex) && blockIndex >= 0 ? { blockIndex } : {}),
    quote: quote.slice(0, 240),
  };
}

export function PptxPreviewView(props: MaterialPreviewProps) {
  const { nodeId, node, entry, readOnly: readOnlyProp, readerContext } = props;
  const storeBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const readOnly = Boolean(readOnlyProp || storeBlocked || node.data.archived);
  const workspaceId = props.workspaceId ?? readerContext?.workspaceId;
  const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
  const desc = resolveSourceTargetDescriptor({ node, entry, workspaceId });
  const containerRef = useRef<HTMLDivElement | null>(null);

  const title = desc.name || 'PPT 演示文稿';
  const mimeType = desc.mimeType ?? '';
  const isLegacy = Boolean(
    (entry ? entry.legacyFormat === 'ppt' : preview?.legacyFormat === 'ppt')
    || isLegacyPptFile(title, mimeType),
  );
  const canSelectRange = !isLegacy;
  const pageRanges = normalizePageRanges(entry ? entry.structuralRange?.pageRanges : node.data.structuralRange?.pageRanges);

  const [deck, setDeck] = useState<ParsedPptxDocument | null>(null);
  const [imageUrlMap, setImageUrlMap] = useState<Map<string, string>>(() => new Map());
  const [companionCachePath, setCompanionCachePath] = useState<string | undefined>(
    () => entry?.companionCachePath ?? (!entry ? (node.data.companionCachePath ?? preview?.companionCachePath) : undefined),
  );
  const [loadFailure, setLoadFailure] = useState<{ code: SourceLoadErrorCode; message: string } | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [rangeDraft, setRangeDraft] = useState(() => formatPageRangesText(pageRanges));
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [selectionCapture, setSelectionCapture] = useState<{ text: string; anchor: SourceExcerptAnchor } | null>(null);

  const nodeRef = useRef(node);
  const entryRef = useRef(entry);
  const readerContextRef = useRef(readerContext);
  useLayoutEffect(() => {
    nodeRef.current = node;
    entryRef.current = entry;
    readerContextRef.current = readerContext;
  });

  const rangeSyncKey = formatPageRangesText(pageRanges);
  useEffect(() => {
    setRangeDraft(rangeSyncKey);
    setRangeError(null);
  }, [rangeSyncKey, nodeId, entry?.id]);

  const loadKey = `${nodeId}:${entry?.id ?? ''}:${desc.resolvedPath}:${desc.handleId ?? ''}:${workspaceId ?? ''}:${retryNonce}`;

  useEffect(() => {
    if (isLegacy) return undefined;
    let disposed = false;
    const createdUrls: string[] = [];
    setDeck(null);
    setImageUrlMap(new Map());
    setLoadFailure(null);
    setSelectionCapture(null);

    void (async () => {
      try {
        const loaded = await loadSourceBytes({
          node: nodeRef.current,
          entry: entryRef.current,
          workspaceId,
        });
        if (disposed) return;
        if (!loaded.ok) {
          setLoadFailure({ code: loaded.code, message: loaded.message });
          return;
        }
        const parsed = await parsePptx(loaded.bytes);
        if (disposed) return;

        const nextUrls = new Map<string, string>();
        for (const slide of parsed.slides) {
          for (const img of slide.images) {
            const copy = new Uint8Array(img.bytes.byteLength);
            copy.set(img.bytes);
            const url = URL.createObjectURL(new Blob([copy], { type: img.mimeType }));
            createdUrls.push(url);
            nextUrls.set(img.id, url);
          }
        }

        const sourceSha = loaded.sha256 ?? sha256Hex(loaded.bytes);
        setDeck(parsed);
        setImageUrlMap(nextUrls);

        readerContextRef.current?.onRefreshMetadata({
          fileVersion: sourceSha,
          slideCount: parsed.slideCount,
          ...(parsed.outline.length > 0 ? { outline: parsed.outline } : {}),
        });

        // Sync read-only companion Markdown (including Speaker Notes) only in editable views.
        if (!readOnly && workspaceId) {
          const markdown = renderPptxToMarkdown(parsed, title);
          const cacheRes = await syncCompanionMarkdownCache({
            workspaceId,
            sourceSha256: sourceSha,
            sourcePath: loaded.channel === 'workspace' ? loaded.resolvedPath : undefined,
            format: 'pptx',
            markdown,
          });
          if (!disposed && cacheRes.synced && cacheRes.relativePath) {
            setCompanionCachePath(cacheRes.relativePath);
            readerContextRef.current?.onRefreshMetadata({
              fileVersion: sourceSha,
              companionCachePath: cacheRes.relativePath,
            });
          }
        }
      } catch (caught) {
        if (!disposed) {
          setLoadFailure(classifyOoxmlError(caught));
        }
      }
    })();

    return () => {
      disposed = true;
      for (const url of createdUrls) {
        URL.revokeObjectURL(url);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadKey, isLegacy, workspaceId, readOnly]);

  const highlight: SourceHighlightTarget | null = props.sourceHighlight ?? readerContext?.sourceHighlight ?? null;
  const activeAnchor = highlight && (!highlight.entryId || highlight.entryId === entry?.id)
    ? highlight.anchor
    : undefined;

  useEffect(() => {
    if (!activeAnchor || !deck || !containerRef.current) return;
    const match = containerRef.current.querySelector<HTMLElement>('[data-source-highlight-match="true"]')
      ?? (typeof activeAnchor.slideNumber === 'number'
        ? containerRef.current.querySelector<HTMLElement>(`[data-slide-number="${activeAnchor.slideNumber}"]`)
        : null);
    if (match && typeof match.scrollIntoView === 'function') {
      match.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'center' });
    }
  }, [activeAnchor, deck, highlight?.nonce]);

  const commitPageRanges = (nextRanges: MaterialPageRange[]) => {
    if (readOnly || !canSelectRange) return;
    updateNodePageRanges(nodeId, nextRanges, {
      ...(entry ? { entryId: entry.id } : {}),
      ...(deck?.slideCount ? { maxPage: deck.slideCount } : {}),
    });
  };

  const handleApplyRangeDraft = () => {
    if (!deck || readOnly) return;
    const parsed = parsePageRangesInput(rangeDraft, deck.slideCount);
    if (!parsed.ok) {
      setRangeError(parsed.error);
      return;
    }
    setRangeError(null);
    commitPageRanges(parsed.ranges);
  };

  const handleToggleSlideRange = (slideNumber: number) => {
    if (readOnly) return;
    setRangeError(null);
    commitPageRanges(togglePageInRanges(slideNumber, pageRanges, deck?.slideCount));
  };

  const handleJumpSlide = (slideNumber: number) => {
    const pageKey = entry?.id ?? '__root__';
    readerContext?.onUpdateReaderMemory({
      page: slideNumber,
      pages: { [pageKey]: slideNumber },
    }, !readOnly);
    if (!containerRef.current) return;
    const target = containerRef.current.querySelector<HTMLElement>(`[data-slide-number="${slideNumber}"]`);
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'start' });
    }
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
    const anchor = resolvePptxAnchorFromSelection(containerRef.current, sel.anchorNode, text);
    setSelectionCapture({ text, anchor });
  };

  const canOpenSystemApp = !readOnly && Boolean(readerContext?.onOpenSystemApp);
  const handleOpenSystemApp = canOpenSystemApp
    ? () => readerContext?.onOpenSystemApp?.(entry)
    : undefined;

  if (isLegacy) {
    return (
      <SourceDegradationCard
        title={title}
        formatLabel="PPT"
        size={desc.size}
        code="legacy-binary"
        legacyFormat="ppt"
        resolvedPath={desc.hasWorkspacePath ? desc.resolvedPath : undefined}
        canOpenSystemApp={canOpenSystemApp}
        handleId={desc.handleId}
        onOpenSystemApp={handleOpenSystemApp}
      />
    );
  }

  if (loadFailure && !deck) {
    return (
      <SourceDegradationCard
        title={title}
        formatLabel="PPT"
        size={desc.size}
        code={loadFailure.code}
        reason={loadFailure.message}
        resolvedPath={desc.hasWorkspacePath ? desc.resolvedPath : undefined}
        canOpenSystemApp={canOpenSystemApp}
        handleId={desc.handleId}
        onOpenSystemApp={handleOpenSystemApp}
        onRetry={() => setRetryNonce((n) => n + 1)}
      />
    );
  }

  return (
    <div
      ref={containerRef}
      className="wb-material-preview wb-reader-text-container"
      data-material-preview="pptx"
      onMouseUp={handleCaptureSelection}
      onKeyUp={handleCaptureSelection}
    >
      {deck ? (
        <PptxDeckBody
          deck={deck}
          imageUrlMap={imageUrlMap}
          highlightAnchor={activeAnchor}
          pageRanges={pageRanges}
          rangeDraft={rangeDraft}
          rangeError={rangeError}
          readOnly={readOnly}
          canSelectRange={canSelectRange}
          companionCachePath={companionCachePath}
          selectionCapture={selectionCapture}
          onChangeRangeDraft={(val) => {
            setRangeDraft(val);
            if (rangeError) setRangeError(null);
          }}
          onApplyRangeDraft={handleApplyRangeDraft}
          onClearRanges={() => {
            setRangeDraft('');
            setRangeError(null);
            commitPageRanges([]);
          }}
          onToggleSlideRange={handleToggleSlideRange}
          onJumpSlide={handleJumpSlide}
          onCreateExcerpt={selectionCapture && readerContext?.onCreateTextExcerpt
            ? () => {
                readerContext.onCreateTextExcerpt?.({
                  sourceKind: 'pptx',
                  text: selectionCapture.text,
                  anchor: selectionCapture.anchor,
                });
                setSelectionCapture(null);
              }
            : undefined}
        />
      ) : (
        <div role="status" className="wb-pdf-mode-tag">正在解析 PPT 演示文稿…</div>
      )}
    </div>
  );
}
