import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { preferredScrollBehavior } from '../../lib/a11y.ts';
import type { CanvasMaterialPreview } from '../../lib/canvas-material-import.ts';
import {
  parseDocx,
  renderDocxToMarkdown,
  type DocxBlock,
  type DocxEmbeddedImage,
  type DocxInlineRun,
  type DocxUnsupportedMedia,
  type ParsedDocxDocument,
} from '../../lib/materials/docx-parser.ts';
import { syncCompanionMarkdownCache } from '../../lib/materials/ooxml-cache.ts';
import { classifyOoxmlError } from '../../lib/materials/ooxml-zip.ts';
import { isLegacyDocFile } from '../../lib/materials/plugins/docx.ts';
import {
  loadSourceBytes,
  resolveSourceTargetDescriptor,
  type SourceLoadErrorCode,
} from '../../lib/materials/source-loader.ts';
import type {
  MaterialPreviewProps,
  SourceExcerptAnchor,
  SourceHighlightTarget,
} from '../../lib/materials/types.ts';
import { sha256Hex } from '../../lib/materials/workspace-reference.ts';
import { useWorkbench } from '../../store.ts';
import { SourceDegradationCard } from './SourceDegradationCard.tsx';

function renderDocxRuns(runs: readonly DocxInlineRun[], keyPrefix: string, fallbackText = ''): ReactNode {
  if (runs.length === 0) return fallbackText;
  return runs.map((run, idx) => {
    const key = `${keyPrefix}-r-${idx}`;
    if (run.lineBreak) return <br key={key} />;
    let el: ReactNode = run.text;
    if (run.code) el = <code>{el}</code>;
    if (run.strike) el = <del>{el}</del>;
    if (run.underline) el = <span className="wb-docx-underline">{el}</span>;
    if (run.italic) el = <em>{el}</em>;
    if (run.bold) el = <strong>{el}</strong>;
    return <Fragment key={key}>{el}</Fragment>;
  });
}

function renderMediaList(
  images: readonly DocxEmbeddedImage[] | undefined,
  unsupported: readonly DocxUnsupportedMedia[] | undefined,
  imageUrlMap: ReadonlyMap<string, string>,
  keyPrefix: string,
): ReactNode {
  if ((!images || images.length === 0) && (!unsupported || unsupported.length === 0)) {
    return null;
  }
  return (
    <div className="wb-docx-media-stack">
      {images?.map((img) => {
        const src = imageUrlMap.get(img.id);
        if (!src) return null;
        return (
          <figure key={`${keyPrefix}-${img.id}`} className="wb-docx-figure">
            <img src={src} alt={img.alt} loading="lazy" className="wb-docx-img" />
            {img.alt ? <figcaption className="wb-docx-figcaption">{img.alt}</figcaption> : null}
          </figure>
        );
      })}
      {unsupported?.map((item) => (
        <div key={`${keyPrefix}-${item.id}`} className="wb-docx-media-note" data-unsupported-media="">
          <span>{item.alt}</span>
          <span className="wb-source-meta-inline">{item.reason}</span>
        </div>
      ))}
    </div>
  );
}

function matchesDocxHighlight(
  blockIndex: number,
  plainText: string,
  headingId: string | undefined,
  anchor: SourceExcerptAnchor | undefined,
): boolean {
  if (!anchor) return false;
  if (typeof anchor.blockIndex === 'number' && anchor.blockIndex === blockIndex) return true;
  if (headingId && anchor.headingId && headingId === anchor.headingId && anchor.blockIndex === undefined) return true;
  if (headingId && anchor.headingText && plainText && plainText === anchor.headingText.trim() && anchor.blockIndex === undefined) return true;
  if (headingId && anchor.sectionTitle && plainText && plainText === anchor.sectionTitle.trim() && anchor.blockIndex === undefined) return true;
  if (anchor.blockIndex === undefined && anchor.quote) {
    const q = anchor.quote.trim();
    if (q.length >= 4 && plainText.includes(q.slice(0, 80))) return true;
  }
  return false;
}

function renderHeadingElement(
  level: 1 | 2 | 3 | 4 | 5 | 6,
  key: string,
  props: Record<string, unknown>,
  children: ReactNode,
): ReactNode {
  if (level === 1) return <h1 key={key} {...props}>{children}</h1>;
  if (level === 2) return <h2 key={key} {...props}>{children}</h2>;
  if (level === 3) return <h3 key={key} {...props}>{children}</h3>;
  if (level === 4) return <h4 key={key} {...props}>{children}</h4>;
  if (level === 5) return <h5 key={key} {...props}>{children}</h5>;
  return <h6 key={key} {...props}>{children}</h6>;
}

function renderDocxBlock(
  block: DocxBlock,
  imageUrlMap: ReadonlyMap<string, string>,
  highlightAnchor?: SourceExcerptAnchor,
): ReactNode {
  const key = `docx-b-${block.blockIndex}`;
  if (block.type === 'heading') {
    const highlighted = matchesDocxHighlight(block.blockIndex, block.text, block.id, highlightAnchor);
    return renderHeadingElement(
      block.level,
      key,
      {
        className: `wb-docx-heading${highlighted ? ' wb-source-highlight-match' : ''}`,
        'data-block-index': block.blockIndex,
        'data-heading-id': block.id,
        'data-heading-text': block.text,
        'data-source-highlight-match': highlighted ? 'true' : undefined,
      },
      renderDocxRuns(block.runs, key, block.text),
    );
  }

  if (block.type === 'paragraph') {
    const highlighted = matchesDocxHighlight(block.blockIndex, block.text, undefined, highlightAnchor);
    return (
      <div
        key={key}
        className={`wb-docx-para-wrap${highlighted ? ' wb-source-highlight-match' : ''}`}
        data-block-index={block.blockIndex}
        data-section-heading-id={block.headingId}
        data-section-heading-text={block.headingText}
        data-source-highlight-match={highlighted ? 'true' : undefined}
      >
        {block.text ? (
          <p className="wb-docx-para">{renderDocxRuns(block.runs, key, block.text)}</p>
        ) : null}
        {renderMediaList(block.images, block.unsupportedMedia, imageUrlMap, key)}
      </div>
    );
  }

  if (block.type === 'list') {
    const ListTag = block.ordered ? 'ol' : 'ul';
    return (
      <ListTag key={key} className={`wb-docx-list${block.ordered ? ' is-ordered' : ''}`}>
        {block.items.map((item) => {
          const itemKey = `docx-li-${item.blockIndex}`;
          const highlighted = matchesDocxHighlight(item.blockIndex, item.text, undefined, highlightAnchor);
          return (
            <li
              key={itemKey}
              className={`wb-docx-list-item${highlighted ? ' wb-source-highlight-match' : ''}`}
              style={item.level > 0 ? { marginLeft: `${Math.min(item.level, 5) * 16}px` } : undefined}
              data-block-index={item.blockIndex}
              data-section-heading-id={item.headingId}
              data-section-heading-text={item.headingText}
              data-source-highlight-match={highlighted ? 'true' : undefined}
            >
              <span>{renderDocxRuns(item.runs, itemKey, item.text)}</span>
              {renderMediaList(item.images, item.unsupportedMedia, imageUrlMap, itemKey)}
            </li>
          );
        })}
      </ListTag>
    );
  }

  // Table block
  const tablePlain = block.rows.map((row) => row.map((c) => c.text).join(' ')).join('\n');
  const highlighted = matchesDocxHighlight(block.blockIndex, tablePlain, undefined, highlightAnchor);
  const headerRows = block.hasHeaderRow && block.rows.length > 0 ? [block.rows[0]] : [];
  const bodyRows = block.hasHeaderRow && block.rows.length > 0 ? block.rows.slice(1) : block.rows;
  return (
    <div
      key={key}
      className={`wb-md-table-wrap wb-docx-table-wrap${highlighted ? ' wb-source-highlight-match' : ''}`}
      data-block-index={block.blockIndex}
      data-section-heading-id={block.headingId}
      data-section-heading-text={block.headingText}
      data-source-highlight-match={highlighted ? 'true' : undefined}
    >
      <table>
        {headerRows.length > 0 ? (
          <thead>
            {headerRows.map((row, rIdx) => (
              <tr key={`${key}-hr-${rIdx}`}>
                {row.map((cell, cIdx) => (
                  <th key={`${key}-hc-${cIdx}`} colSpan={cell.colSpan}>{cell.text}</th>
                ))}
              </tr>
            ))}
          </thead>
        ) : null}
        <tbody>
          {bodyRows.map((row, rIdx) => (
            <tr key={`${key}-br-${rIdx}`}>
              {row.map((cell, cIdx) => (
                <td key={`${key}-bc-${cIdx}`} colSpan={cell.colSpan}>{cell.text}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export interface DocxDocumentBodyProps {
  doc: ParsedDocxDocument;
  imageUrlMap: ReadonlyMap<string, string>;
  highlightAnchor?: SourceExcerptAnchor;
  companionCachePath?: string;
  selectionCapture: { text: string; anchor: SourceExcerptAnchor } | null;
  onCreateExcerpt?: () => void;
  onJumpHeading: (headingId: string) => void;
}

export function DocxDocumentBody({
  doc,
  imageUrlMap,
  highlightAnchor,
  companionCachePath,
  selectionCapture,
  onCreateExcerpt,
  onJumpHeading,
}: DocxDocumentBodyProps) {
  return (
    <div className="wb-docx-reader" data-docx-reader="">
      <div className="wb-reader-text-meta-bar">
        <span className="wb-source-chip wb-tabular">约 {doc.wordCount} 字</span>
        {doc.tableCount > 0 ? (
          <span className="wb-source-chip wb-tabular">{doc.tableCount} 张表格</span>
        ) : null}
        {doc.imageCount > 0 ? (
          <span className="wb-source-chip wb-tabular">{doc.imageCount} 张内嵌图</span>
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

      {doc.warnings.length > 0 ? (
        <div className="wb-docx-warnings" role="status">
          {doc.warnings.map((w, idx) => (
            <div key={idx} className="wb-source-meta-inline">{w}</div>
          ))}
        </div>
      ) : null}

      {doc.outline.length > 0 ? (
        <nav className="wb-docx-outline" data-docx-outline="" aria-label="文档标题大纲">
          <div className="wb-docx-outline-title">标题大纲</div>
          <div className="wb-docx-outline-list">
            {doc.outline.map((item) => (
              <button
                key={item.id}
                type="button"
                className="wb-docx-outline-btn"
                style={{ paddingLeft: `${8 + Math.max(0, item.level - 1) * 12}px` }}
                data-outline-jump={item.id}
                onClick={(event) => {
                  event.stopPropagation();
                  onJumpHeading(item.id);
                }}
              >
                {item.title}
              </button>
            ))}
          </div>
        </nav>
      ) : null}

      <article className="wb-docx-article markdownText" data-docx-flow="">
        {doc.blocks.length === 0 ? (
          <div className="wb-empty-line">该 Word 文档未包含可显示的文本内容。</div>
        ) : (
          doc.blocks.map((block) => renderDocxBlock(block, imageUrlMap, highlightAnchor))
        )}
      </article>
    </div>
  );
}

function resolveDocxAnchorFromSelection(container: HTMLElement, anchorNode: Node | null, quote: string): SourceExcerptAnchor {
  const el = anchorNode instanceof HTMLElement ? anchorNode : anchorNode?.parentElement;
  const blockEl = el?.closest<HTMLElement>('[data-block-index]');
  const blockIndex = blockEl && container.contains(blockEl)
    ? Number.parseInt(blockEl.dataset.blockIndex ?? '', 10)
    : Number.NaN;

  let headingId = blockEl?.dataset.headingId || blockEl?.dataset.sectionHeadingId || undefined;
  let headingText = blockEl?.dataset.headingText || blockEl?.dataset.sectionHeadingText || undefined;

  if (!headingId && el && container.contains(el)) {
    const headings = [...container.querySelectorAll<HTMLElement>('[data-heading-id]')];
    let matched: HTMLElement | null = null;
    for (const h of headings) {
      const rel = h.compareDocumentPosition(el);
      if (h === el || (rel & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 || (rel & Node.DOCUMENT_POSITION_CONTAINED_BY) !== 0) {
        matched = h;
      } else {
        break;
      }
    }
    if (matched) {
      headingId = matched.dataset.headingId || undefined;
      headingText = matched.dataset.headingText || matched.textContent?.trim() || undefined;
    }
  }

  return {
    ...(headingId ? { headingId } : {}),
    ...(headingText ? { headingText } : {}),
    ...(Number.isInteger(blockIndex) && blockIndex >= 0 ? { blockIndex } : {}),
    quote: quote.slice(0, 240),
  };
}

export function DocxPreviewView(props: MaterialPreviewProps) {
  const { nodeId, node, entry, readOnly: readOnlyProp, readerContext } = props;
  const storeBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const readOnly = Boolean(readOnlyProp || storeBlocked || node.data.archived);
  const workspaceId = props.workspaceId ?? readerContext?.workspaceId;
  const updateNodeData = useWorkbench((state) => state.updateNodeData);
  const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
  const desc = resolveSourceTargetDescriptor({ node, entry, workspaceId });
  const containerRef = useRef<HTMLDivElement | null>(null);

  const title = desc.name || 'Word 文档';
  const mimeType = desc.mimeType ?? '';
  const isLegacy = Boolean(
    (entry ? entry.legacyFormat === 'doc' : preview?.legacyFormat === 'doc')
    || isLegacyDocFile(title, mimeType),
  );

  const [doc, setDoc] = useState<ParsedDocxDocument | null>(null);
  const [imageUrlMap, setImageUrlMap] = useState<Map<string, string>>(() => new Map());
  const [companionCachePath, setCompanionCachePath] = useState<string | undefined>(
    () => entry?.companionCachePath ?? (!entry ? (node.data.companionCachePath ?? preview?.companionCachePath) : undefined),
  );
  const [loadFailure, setLoadFailure] = useState<{ code: SourceLoadErrorCode; message: string } | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [selectionCapture, setSelectionCapture] = useState<{ text: string; anchor: SourceExcerptAnchor } | null>(null);

  const nodeRef = useRef(node);
  const entryRef = useRef(entry);
  const previewRef = useRef(preview);
  const readerContextRef = useRef(readerContext);
  useLayoutEffect(() => {
    nodeRef.current = node;
    entryRef.current = entry;
    previewRef.current = preview;
    readerContextRef.current = readerContext;
  });

  const loadKey = `${nodeId}:${entry?.id ?? ''}:${desc.resolvedPath}:${desc.handleId ?? ''}:${workspaceId ?? ''}:${retryNonce}`;

  useEffect(() => {
    if (isLegacy) return undefined;
    let disposed = false;
    const createdUrls: string[] = [];
    setDoc(null);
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
        const parsed = await parseDocx(loaded.bytes);
        if (disposed) return;

        const nextUrls = new Map<string, string>();
        for (const img of parsed.images) {
          const copy = new Uint8Array(img.bytes.byteLength);
          copy.set(img.bytes);
          const url = URL.createObjectURL(new Blob([copy], { type: img.mimeType }));
          createdUrls.push(url);
          nextUrls.set(img.id, url);
        }

        const sourceSha = loaded.sha256 ?? sha256Hex(loaded.bytes);
        setDoc(parsed);
        setImageUrlMap(nextUrls);

        readerContextRef.current?.onRefreshMetadata({
          fileVersion: sourceSha,
          ...(parsed.outline.length > 0 ? { outline: parsed.outline } : {}),
        });

        if (!readOnly) {
          const latestNode = useWorkbench.getState().nodes.find((item) => item.id === nodeId);
          if (entryRef.current && Array.isArray(latestNode?.data.entries)) {
            const targetEntryId = entryRef.current.id;
            const nextEntries = latestNode.data.entries.map((item) => (
              item.id === targetEntryId
                ? {
                    ...item,
                    fileVersion: sourceSha,
                    wordCount: parsed.wordCount,
                    tableCount: parsed.tableCount,
                    ...(parsed.outline.length > 0 ? { outline: parsed.outline } : {}),
                    parseError: undefined,
                  }
                : item
            ));
            updateNodeData(nodeId, { entries: nextEntries }, false);
          } else if (!entryRef.current) {
            const latestPreview = (latestNode?.data.materialPreview as CanvasMaterialPreview | undefined) ?? previewRef.current;
            updateNodeData(nodeId, {
              materialPreview: {
                ...(latestPreview ?? { kind: 'docx', title }),
                kind: 'docx',
                title,
                fileVersion: sourceSha,
                wordCount: parsed.wordCount,
                tableCount: parsed.tableCount,
                ...(parsed.outline.length > 0 ? { outline: parsed.outline } : {}),
                parseError: undefined,
              },
            }, false);
          }
        }

        // Sync read-only companion Markdown cache in background only in editable views (never mutates disk when readOnly/archived).
        if (!readOnly && workspaceId) {
          const markdown = renderDocxToMarkdown(parsed, title);
          const cacheRes = await syncCompanionMarkdownCache({
            workspaceId,
            sourceSha256: sourceSha,
            sourcePath: loaded.channel === 'workspace' ? loaded.resolvedPath : undefined,
            format: 'docx',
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
          const classified = classifyOoxmlError(caught);
          setLoadFailure(classified);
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
    if (!activeAnchor || !doc || !containerRef.current) return;
    const match = containerRef.current.querySelector<HTMLElement>('[data-source-highlight-match="true"]');
    if (match && typeof match.scrollIntoView === 'function') {
      match.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'center' });
    }
  }, [activeAnchor, doc, highlight?.nonce]);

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
    const anchor = resolveDocxAnchorFromSelection(containerRef.current, sel.anchorNode, text);
    setSelectionCapture({ text, anchor });
  };

  const handleJumpHeading = (headingId: string) => {
    if (!containerRef.current) return;
    const targets = [...containerRef.current.querySelectorAll<HTMLElement>('[data-heading-id]')];
    const match = targets.find((el) => el.dataset.headingId === headingId);
    if (match && typeof match.scrollIntoView === 'function') {
      match.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'start' });
    }
  };

  const canOpenSystemApp = !readOnly && Boolean(readerContext?.onOpenSystemApp);
  const handleOpenSystemApp = canOpenSystemApp
    ? () => readerContext?.onOpenSystemApp?.(entry)
    : undefined;

  if (isLegacy) {
    return (
      <SourceDegradationCard
        title={title}
        formatLabel="Word"
        size={desc.size}
        code="legacy-binary"
        legacyFormat="doc"
        resolvedPath={desc.hasWorkspacePath ? desc.resolvedPath : undefined}
        canOpenSystemApp={canOpenSystemApp}
        handleId={desc.handleId}
        onOpenSystemApp={handleOpenSystemApp}
      />
    );
  }

  if (loadFailure && !doc) {
    return (
      <SourceDegradationCard
        title={title}
        formatLabel="Word"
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
      data-material-preview="docx"
      onMouseUp={handleCaptureSelection}
      onKeyUp={handleCaptureSelection}
    >
      {doc ? (
        <DocxDocumentBody
          doc={doc}
          imageUrlMap={imageUrlMap}
          highlightAnchor={activeAnchor}
          companionCachePath={companionCachePath}
          selectionCapture={selectionCapture}
          onJumpHeading={handleJumpHeading}
          onCreateExcerpt={selectionCapture && readerContext?.onCreateTextExcerpt
            ? () => {
                readerContext.onCreateTextExcerpt?.({
                  sourceKind: 'docx',
                  text: selectionCapture.text,
                  anchor: selectionCapture.anchor,
                });
                setSelectionCapture(null);
              }
            : undefined}
        />
      ) : (
        <div role="status" className="wb-pdf-mode-tag">正在解析 Word 文档…</div>
      )}
    </div>
  );
}
