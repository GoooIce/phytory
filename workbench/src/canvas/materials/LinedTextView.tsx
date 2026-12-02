import { useState } from 'react';
import type { SourceExcerptAnchor } from '../../lib/materials/types.ts';

export const DEFAULT_LINED_TEXT_PAGE_SIZE = 400;

/** Read active Selection safely inside either an open ShadowRoot or main Document. */
export function readShadowAwareSelection(container: HTMLElement): Selection | null {
  const root = container.getRootNode() as (ShadowRoot & { getSelection?: () => Selection | null }) | Document;
  return (typeof (root as { getSelection?: () => Selection | null }).getSelection === 'function'
    ? (root as { getSelection: () => Selection | null }).getSelection()
    : null) ?? window.getSelection();
}

/** Resolve inclusive 1-based line range from a DOM selection spanning `[data-line-number]` rows. */
export function readLineRangeFromSelection(
  container: HTMLElement,
  sel: Selection,
): { startLine?: number; endLine?: number } {
  const getLine = (node: Node | null): number | undefined => {
    const el = node instanceof HTMLElement ? node : node?.parentElement;
    const lineEl = el?.closest<HTMLElement>('[data-line-number]');
    if (!lineEl || !container.contains(lineEl)) return undefined;
    const n = Number.parseInt(lineEl.dataset.lineNumber ?? '', 10);
    return Number.isFinite(n) && n >= 1 ? n : undefined;
  };
  let startNode: Node | null = sel.anchorNode;
  let endNode: Node | null = sel.focusNode;
  if (sel.rangeCount > 0) {
    const range = sel.getRangeAt(0);
    startNode = range.startContainer;
    endNode = range.endContainer;
  }
  const a = getLine(startNode);
  const b = getLine(endNode);
  if (a === undefined && b === undefined) return {};
  const start = Math.min(a ?? b!, b ?? a!);
  const end = Math.max(a ?? b!, b ?? a!);
  return { startLine: start, endLine: end };
}

export function isLinedTextLineHighlighted(
  lineNo: number,
  line: string,
  anchor: SourceExcerptAnchor | undefined,
): boolean {
  if (!anchor) return false;
  if (anchor.startLine !== undefined) {
    return lineNo >= anchor.startLine && lineNo <= (anchor.endLine ?? anchor.startLine);
  }
  if (anchor.quote) {
    const firstLineQuote = anchor.quote.split(/\r?\n/, 1)[0]?.trim() ?? '';
    if (firstLineQuote.length >= 2 && line.includes(firstLineQuote.slice(0, 80))) {
      return true;
    }
  }
  return false;
}

export function hasLinedTextAnchorMatch(
  lines: readonly string[],
  anchor: SourceExcerptAnchor | undefined,
): boolean {
  if (!anchor) return false;
  if (anchor.startLine !== undefined) {
    if (anchor.startLine < 1 || anchor.startLine > lines.length) return false;
    if (anchor.quote) {
      const targetSlice = lines
        .slice(anchor.startLine - 1, Math.min(lines.length, (anchor.endLine ?? anchor.startLine)))
        .join('\n')
        .replace(/\s+/g, ' ');
      const firstLineQuote = anchor.quote.split(/\r?\n/, 1)[0]?.replace(/\s+/g, ' ').trim() ?? '';
      if (firstLineQuote.length >= 2 && !targetSlice.includes(firstLineQuote.slice(0, 60))) {
        return false;
      }
    }
    return true;
  }
  return lines.some((line, idx) => isLinedTextLineHighlighted(idx + 1, line, anchor));
}

export interface LinedTextViewProps {
  text: string;
  highlightAnchor?: SourceExcerptAnchor;
  activeLine?: number;
  visibleLineLimit?: number;
  pageSize?: number;
}

export function LinedTextView({
  text,
  highlightAnchor,
  activeLine,
  visibleLineLimit: controlledLimit,
  pageSize = DEFAULT_LINED_TEXT_PAGE_SIZE,
}: LinedTextViewProps) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const [expandedCount, setExpandedCount] = useState(controlledLimit ?? pageSize);

  const requiredForAnchor = highlightAnchor?.endLine ?? highlightAnchor?.startLine ?? 0;
  const requiredForActive = activeLine ?? 0;
  const baseLimit = controlledLimit ?? expandedCount;
  const requiredTarget = Math.max(requiredForAnchor, requiredForActive);
  const minRequired = requiredTarget > baseLimit ? Math.max(baseLimit, requiredTarget + 20) : baseLimit;
  const effectiveLimit = Math.min(lines.length, minRequired);
  const visibleLines = lines.slice(0, effectiveLimit);
  const remainingLines = Math.max(0, lines.length - visibleLines.length);

  return (
    <div className="wb-reader-lined-wrap">
      <div className="wb-reader-lined-text markdownText" data-reader-lined-text="">
        {visibleLines.map((line, idx) => {
          const lineNo = idx + 1;
          const matched = isLinedTextLineHighlighted(lineNo, line, highlightAnchor)
            || (activeLine !== undefined && lineNo === activeLine);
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
      {remainingLines > 0 ? (
        <div className="wb-reader-text-more-bar">
          <span className="wb-source-meta-inline wb-tabular">
            已渲染前 {visibleLines.length} / {lines.length} 行
          </span>
          <button
            type="button"
            className="wb-toolbar-btn"
            data-text-show-more-lines=""
            onClick={(event) => {
              event.stopPropagation();
              setExpandedCount((prev) => prev + pageSize);
            }}
          >
            展开后续 {Math.min(pageSize, remainingLines)} 行
          </button>
        </div>
      ) : null}
    </div>
  );
}
