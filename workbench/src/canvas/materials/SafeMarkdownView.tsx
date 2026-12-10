import { Fragment, useState, type ReactNode } from 'react';
import { writeClipboardText } from '../../lib/browser-compat.ts';
import type { InlineCitationContext, ResolvedInlineCitation } from '../../lib/inline-citations.ts';
import { slugifyHeadingText } from '../../lib/materials/plugins/markdown.ts';
import {
  parseSafeMarkdown,
  parseSafeMath,
  type MarkdownBlock,
  type MarkdownCalloutKind,
  type MarkdownInline,
  type MarkdownListBlock,
  type MathNode,
} from '../../lib/materials/safe-markdown.ts';
import type { SourceExcerptAnchor } from '../../lib/materials/types.ts';
import type { WorkbenchLocale } from '../../lib/settings.ts';
import { useWorkbench } from '../../store.ts';
import { InlineCitationProseSpan } from '../InlineCitationText.tsx';

export interface MarkdownCitationContext extends InlineCitationContext {
  onSelectCitation?: (citation: ResolvedInlineCitation) => void;
}

function inlinePlainText(inlines: MarkdownInline[]): string {
  return inlines
    .map((node) => {
      switch (node.type) {
        case 'text':
        case 'code':
          return node.text;
        case 'math':
          return node.tex;
        case 'image-alt':
          return node.alt;
        case 'footnote-ref':
          return `[${node.id}]`;
        case 'br':
          return ' ';
        default:
          return inlinePlainText(node.children);
      }
    })
    .join('')
    .trim();
}

const CALLOUT_LABELS_ZH: Record<MarkdownCalloutKind, string> = {
  note: '说明',
  tip: '提示',
  important: '重要',
  warning: '注意',
  caution: '警告',
};

const CALLOUT_LABELS_EN: Record<MarkdownCalloutKind, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
};

function renderMathNodes(nodes: MathNode[], keyPrefix: string): ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-m-${idx}`;
    switch (node.type) {
      case 'text':
        return <Fragment key={key}>{node.text}</Fragment>;
      case 'sup':
        return <sup key={key}>{renderMathNodes(node.children, key)}</sup>;
      case 'sub':
        return <sub key={key}>{renderMathNodes(node.children, key)}</sub>;
      case 'frac':
        return (
          <span key={key} className="wb-md-frac">
            <span className="wb-md-frac-num">{renderMathNodes(node.num, `${key}-n`)}</span>
            <span className="wb-md-frac-den">{renderMathNodes(node.den, `${key}-d`)}</span>
          </span>
        );
    }
  });
}

function CodeBlockView({
  lang,
  code,
  highlighted = false,
  cardAnchorId,
  cardAnchorHighlighted = false,
  locale = 'zh',
}: {
  lang: string;
  code: string;
  highlighted?: boolean;
  cardAnchorId?: string;
  cardAnchorHighlighted?: boolean;
  locale?: WorkbenchLocale;
}) {
  const [copied, setCopied] = useState(false);
  const en = locale === 'en';
  return (
    <div
      className={[
        'wb-md-code-block',
        highlighted ? 'wb-source-highlight-match' : '',
        cardAnchorHighlighted ? 'is-card-anchor-highlighted' : '',
      ].filter(Boolean).join(' ')}
      data-lang={lang || undefined}
      data-source-highlight-match={highlighted ? 'true' : undefined}
      data-card-anchor={cardAnchorId}
    >
      <div className="wb-md-code-head">
        <span className="wb-md-code-lang">{lang || 'text'}</span>
        <button
          type="button"
          className="wb-md-code-copy"
          onClick={event => {
            event.stopPropagation();
            void writeClipboardText(code).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            }).catch(() => {});
          }}
        >
          {copied ? (en ? 'Copied' : '已复制') : (en ? 'Copy' : '复制')}
        </button>
      </div>
      <pre data-lang={lang || undefined}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderInlines(
  inlines: MarkdownInline[],
  keyPrefix: string,
  citationContext?: MarkdownCitationContext,
): ReactNode[] {
  return inlines.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (node.type) {
      case 'text':
        if (citationContext) {
          return (
            <InlineCitationProseSpan
              key={key}
              text={node.text}
              context={citationContext}
              onSelect={citationContext.onSelectCitation}
            />
          );
        }
        return <Fragment key={key}>{node.text}</Fragment>;
      case 'br':
        return <br key={key} />;
      case 'code':
        return <code key={key}>{node.text}</code>;
      case 'sup':
        return <sup key={key}>{renderInlines(node.children, key, citationContext)}</sup>;
      case 'sub':
        return <sub key={key}>{renderInlines(node.children, key, citationContext)}</sub>;
      case 'math':
        return (
          <span key={key} className="wb-md-math-inline" data-md-math="inline" title={node.tex}>
            {renderMathNodes(parseSafeMath(node.tex), key)}
          </span>
        );
      case 'strong':
        return <strong key={key}>{renderInlines(node.children, key, citationContext)}</strong>;
      case 'em':
        return <em key={key}>{renderInlines(node.children, key, citationContext)}</em>;
      case 'del':
        return <del key={key}>{renderInlines(node.children, key, citationContext)}</del>;
      case 'link':
        // Strictly disable inline citation parsing inside Markdown links.
        return (
          <a key={key} href={node.href} target="_blank" rel="noopener noreferrer">
            {renderInlines(node.children, key, undefined)}
          </a>
        );
      case 'rel-path':
        return (
          <code key={key} className="wb-md-rel-path" title={node.path}>
            {renderInlines(node.children, key, undefined)}
          </code>
        );
      case 'footnote-ref':
        return (
          <sup key={key} className="wb-md-fn-ref" data-footnote-ref={node.id}>
            [{node.id}]
          </sup>
        );
      case 'image-alt':
        return <span key={key} className="wb-md-image-alt">[{node.alt}]</span>;
    }
  });
}

function renderList(
  block: MarkdownListBlock,
  key: string,
  anchor?: SourceExcerptAnchor,
  citationContext?: MarkdownCitationContext,
  cardAnchorId?: string,
  cardAnchorHighlighted = false,
  locale: WorkbenchLocale = 'zh',
): ReactNode {
  const en = locale === 'en';
  const items = block.items.map((item, idx) => {
    const itemKey = `${key}-li-${idx}`;
    const isTask = item.checked !== undefined;
    const plain = inlinePlainText(item.children);
    const highlighted = matchesHighlightBlock(plain, undefined, anchor);
    return (
      <li
        key={itemKey}
        className={[isTask ? 'wb-md-task-item' : '', highlighted ? 'wb-source-highlight-match' : ''].filter(Boolean).join(' ') || undefined}
        data-source-highlight-match={highlighted ? 'true' : undefined}
      >
        {isTask ? (
          <input
            type="checkbox"
            className="wb-md-task-checkbox"
            checked={item.checked}
            disabled
            aria-label={item.checked ? (en ? 'Completed task' : '已完成任务项') : (en ? 'Incomplete task' : '未完成任务项')}
          />
        ) : null}
        <span>{renderInlines(item.children, itemKey, citationContext)}</span>
        {item.sublists?.map((sub, subIdx) => renderList(sub, `${itemKey}-sub-${subIdx}`, anchor, citationContext, undefined, false, locale))}
      </li>
    );
  });
  const listProps = {
    ...(cardAnchorId ? { 'data-card-anchor': cardAnchorId } : {}),
    ...(cardAnchorHighlighted ? { className: 'is-card-anchor-highlighted' } : {}),
  };
  return block.ordered ? (
    <ol key={key} start={block.start} {...listProps}>{items}</ol>
  ) : (
    <ul key={key} {...listProps}>{items}</ul>
  );
}

function normalizeMatchText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function matchesHighlightBlock(
  plain: string,
  headingId: string | undefined,
  anchor: SourceExcerptAnchor | undefined,
): boolean {
  if (!anchor) return false;
  if (headingId && anchor.headingId && headingId === anchor.headingId) return true;
  if (headingId && anchor.headingText && plain && normalizeMatchText(plain) === normalizeMatchText(anchor.headingText)) return true;
  if (headingId && anchor.sectionTitle && plain && normalizeMatchText(plain) === normalizeMatchText(anchor.sectionTitle)) return true;
  if (!headingId && anchor.quote) {
    const normPlain = normalizeMatchText(plain);
    const firstLine = normalizeMatchText(anchor.quote.split(/\r?\n/, 1)[0] ?? '');
    const q = firstLine.length >= 2 ? firstLine : normalizeMatchText(anchor.quote);
    if (q.length >= 2 && normPlain.includes(q.slice(0, 80))) return true;
  }
  return false;
}

/** Check whether any block in a Markdown AST matches a Source Excerpt jump-back anchor. */
export function hasMarkdownAnchorMatch(text: string, anchor: SourceExcerptAnchor | undefined): boolean {
  if (!anchor) return false;
  const blocks = parseSafeMarkdown(text);
  const headingCounter = { count: 0 };
  const walk = (list: MarkdownBlock[]): boolean => {
    for (const block of list) {
      if (block.type === 'heading') {
        headingCounter.count += 1;
        const plain = inlinePlainText(block.children);
        const headingId = slugifyHeadingText(plain, headingCounter.count);
        if (matchesHighlightBlock(plain, headingId, anchor)) return true;
      } else if (block.type === 'paragraph') {
        if (matchesHighlightBlock(inlinePlainText(block.children), undefined, anchor)) return true;
      } else if (block.type === 'code') {
        if (matchesHighlightBlock(block.code, undefined, anchor)) return true;
      } else if (block.type === 'blockquote') {
        if (walk(block.blocks)) return true;
      } else if (block.type === 'list') {
        const walkList = (lb: MarkdownListBlock): boolean => lb.items.some(item => (
          matchesHighlightBlock(inlinePlainText(item.children), undefined, anchor)
          || Boolean(item.sublists?.some(walkList))
        ));
        if (walkList(block)) return true;
      } else if (block.type === 'table') {
        const headerPlain = block.headers.map(c => inlinePlainText(c)).join(' ');
        if (matchesHighlightBlock(headerPlain, undefined, anchor)) return true;
        if (block.rows.some(row => matchesHighlightBlock(row.map(c => inlinePlainText(c)).join(' '), undefined, anchor))) {
          return true;
        }
      } else if (block.type === 'footnotes') {
        if (block.items.some(fn => walk(fn.blocks))) return true;
      }
    }
    return false;
  };
  return walk(blocks);
}

function renderBlocks(
  blocks: MarkdownBlock[],
  keyPrefix: string,
  anchor?: SourceExcerptAnchor,
  headingCounter = { count: 0 },
  citationContext?: MarkdownCitationContext,
  cardAnchors?: ReadonlyMap<number, string>,
  highlightedAnchorId?: string | null,
  locale: WorkbenchLocale = 'zh',
): ReactNode[] {
  return blocks.map((block, index) => {
    const key = `${keyPrefix}-b-${index}`;
    const cardAnchorId = cardAnchors?.get(index);
    const cardAnchorHighlighted = Boolean(
      cardAnchorId && highlightedAnchorId && cardAnchorId === highlightedAnchorId,
    );
    switch (block.type) {
      case 'heading': {
        headingCounter.count += 1;
        const plain = inlinePlainText(block.children);
        const headingId = slugifyHeadingText(plain, headingCounter.count);
        const highlighted = matchesHighlightBlock(plain, headingId, anchor);
        const children = renderInlines(block.children, key, citationContext);
        const headingClass = [
          highlighted ? 'wb-source-highlight-match' : '',
          cardAnchorHighlighted ? 'is-card-anchor-highlighted' : '',
        ].filter(Boolean).join(' ') || undefined;
        const headingProps = {
          'data-heading-id': headingId,
          'data-heading-text': plain,
          ...(cardAnchorId ? { 'data-card-anchor': cardAnchorId } : {}),
          ...(highlighted ? { 'data-source-highlight-match': 'true' } : {}),
          ...(headingClass ? { className: headingClass } : {}),
        };
        if (block.level === 1) return <h1 key={key} {...headingProps}>{children}</h1>;
        if (block.level === 2) return <h2 key={key} {...headingProps}>{children}</h2>;
        if (block.level === 3) return <h3 key={key} {...headingProps}>{children}</h3>;
        if (block.level === 4) return <h4 key={key} {...headingProps}>{children}</h4>;
        if (block.level === 5) return <h5 key={key} {...headingProps}>{children}</h5>;
        return <h6 key={key} {...headingProps}>{children}</h6>;
      }
      case 'paragraph': {
        const plain = inlinePlainText(block.children);
        const highlighted = matchesHighlightBlock(plain, undefined, anchor);
        const paraClass = [
          highlighted ? 'wb-source-highlight-match' : '',
          cardAnchorHighlighted ? 'is-card-anchor-highlighted' : '',
        ].filter(Boolean).join(' ') || undefined;
        return (
          <p
            key={key}
            className={paraClass}
            data-source-highlight-match={highlighted ? 'true' : undefined}
            data-card-anchor={cardAnchorId}
          >
            {renderInlines(block.children, key, citationContext)}
          </p>
        );
      }
      case 'code': {
        const highlighted = matchesHighlightBlock(block.code, undefined, anchor);
        return (
          <CodeBlockView
            key={key}
            lang={block.lang}
            code={block.code}
            highlighted={highlighted}
            cardAnchorId={cardAnchorId}
            cardAnchorHighlighted={cardAnchorHighlighted}
            locale={locale}
          />
        );
      }
      case 'math-block':
        return (
          <div
            key={key}
            className={['wb-md-math-block', cardAnchorHighlighted ? 'is-card-anchor-highlighted' : ''].filter(Boolean).join(' ')}
            data-md-math="block"
            data-card-anchor={cardAnchorId}
            title={block.tex}
          >
            {renderMathNodes(parseSafeMath(block.tex), key)}
          </div>
        );
      case 'blockquote':
        return (
          <blockquote
            key={key}
            className={[
              block.callout ? `wb-md-callout is-${block.callout}` : '',
              cardAnchorHighlighted ? 'is-card-anchor-highlighted' : '',
            ].filter(Boolean).join(' ') || undefined}
            data-md-callout={block.callout || undefined}
            data-card-anchor={cardAnchorId}
          >
            {block.callout ? (
              <div className="wb-md-callout-title">
                {(locale === 'en' ? CALLOUT_LABELS_EN : CALLOUT_LABELS_ZH)[block.callout]}
              </div>
            ) : null}
            {renderBlocks(block.blocks, key, anchor, headingCounter, citationContext, undefined, undefined, locale)}
          </blockquote>
        );
      case 'hr':
        return <hr key={key} />;
      case 'list':
        return renderList(block, key, anchor, citationContext, cardAnchorId, cardAnchorHighlighted, locale);
      case 'footnotes':
        return (
          <section key={key} className="wb-md-footnotes" data-md-footnotes="" aria-label={locale === 'en' ? 'Footnotes' : '脚注'}>
            <hr />
            <ol className="wb-md-footnotes-list">
              {block.items.map(fn => (
                <li key={`${key}-fn-${fn.id}`} data-footnote-id={fn.id}>
                  <span className="wb-md-fn-label">[{fn.id}]</span>
                  <div className="wb-md-fn-body">{renderBlocks(fn.blocks, `${key}-fn-${fn.id}`, anchor, headingCounter, citationContext, undefined, undefined, locale)}</div>
                </li>
              ))}
            </ol>
          </section>
        );
      case 'table': {
        const headerPlain = block.headers.map(c => inlinePlainText(c)).join(' ');
        const headerHighlighted = matchesHighlightBlock(headerPlain, undefined, anchor);
        return (
          <div
            key={key}
            className={['wb-md-table-wrap', cardAnchorHighlighted ? 'is-card-anchor-highlighted' : ''].filter(Boolean).join(' ')}
            data-card-anchor={cardAnchorId}
          >
            <table>
              <thead>
                <tr
                  className={headerHighlighted ? 'wb-source-highlight-match' : undefined}
                  data-source-highlight-match={headerHighlighted ? 'true' : undefined}
                >
                  {block.headers.map((cell, cIdx) => (
                    <th key={`${key}-h-${cIdx}`} style={block.alignments[cIdx] ? { textAlign: block.alignments[cIdx]! } : undefined}>
                      {renderInlines(cell, `${key}-h-${cIdx}`, citationContext)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rIdx) => {
                  const rowPlain = row.map(c => inlinePlainText(c)).join(' ');
                  const rowHighlighted = matchesHighlightBlock(rowPlain, undefined, anchor);
                  return (
                    <tr
                      key={`${key}-r-${rIdx}`}
                      className={rowHighlighted ? 'wb-source-highlight-match' : undefined}
                      data-source-highlight-match={rowHighlighted ? 'true' : undefined}
                    >
                      {row.map((cell, cIdx) => (
                        <td key={`${key}-r-${rIdx}-c-${cIdx}`} style={block.alignments[cIdx] ? { textAlign: block.alignments[cIdx]! } : undefined}>
                          {renderInlines(cell, `${key}-r-${rIdx}-c-${cIdx}`, citationContext)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      }
    }
  });
}

export function SafeMarkdownView({
  text,
  highlightAnchor,
  citationContext,
  cardAnchors,
  highlightedAnchorId,
}: {
  text: string;
  highlightAnchor?: SourceExcerptAnchor;
  citationContext?: MarkdownCitationContext;
  cardAnchors?: ReadonlyMap<number, string>;
  highlightedAnchorId?: string | null;
}) {
  const locale = useWorkbench((state) => state.locale);
  const blocks = parseSafeMarkdown(text);
  return (
    <div className="markdownText wb-markdown-view" data-safe-markdown="">
      {renderBlocks(blocks, 'md', highlightAnchor, { count: 0 }, citationContext, cardAnchors, highlightedAnchorId, locale)}
    </div>
  );
}
