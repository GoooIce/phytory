import { Fragment, useState, type ReactNode } from 'react';
import { writeClipboardText } from '../../lib/browser-compat.ts';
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

const CALLOUT_LABELS: Record<MarkdownCalloutKind, string> = {
  note: '说明',
  tip: '提示',
  important: '重要',
  warning: '注意',
  caution: '警告',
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

function CodeBlockView({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="wb-md-code-block" data-lang={lang || undefined}>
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
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre data-lang={lang || undefined}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderInlines(inlines: MarkdownInline[], keyPrefix: string): ReactNode[] {
  return inlines.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (node.type) {
      case 'text':
        return <Fragment key={key}>{node.text}</Fragment>;
      case 'br':
        return <br key={key} />;
      case 'code':
        return <code key={key}>{node.text}</code>;
      case 'sup':
        return <sup key={key}>{renderInlines(node.children, key)}</sup>;
      case 'sub':
        return <sub key={key}>{renderInlines(node.children, key)}</sub>;
      case 'math':
        return (
          <span key={key} className="wb-md-math-inline" data-md-math="inline" title={node.tex}>
            {renderMathNodes(parseSafeMath(node.tex), key)}
          </span>
        );
      case 'strong':
        return <strong key={key}>{renderInlines(node.children, key)}</strong>;
      case 'em':
        return <em key={key}>{renderInlines(node.children, key)}</em>;
      case 'del':
        return <del key={key}>{renderInlines(node.children, key)}</del>;
      case 'link':
        return (
          <a key={key} href={node.href} target="_blank" rel="noopener noreferrer">
            {renderInlines(node.children, key)}
          </a>
        );
      case 'rel-path':
        return (
          <code key={key} className="wb-md-rel-path" title={node.path}>
            {renderInlines(node.children, key)}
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

function renderList(block: MarkdownListBlock, key: string): ReactNode {
  const items = block.items.map((item, idx) => {
    const itemKey = `${key}-li-${idx}`;
    const isTask = item.checked !== undefined;
    return (
      <li key={itemKey} className={isTask ? 'wb-md-task-item' : undefined}>
        {isTask ? (
          <input
            type="checkbox"
            className="wb-md-task-checkbox"
            checked={item.checked}
            disabled
            aria-label={item.checked ? '已完成任务项' : '未完成任务项'}
          />
        ) : null}
        <span>{renderInlines(item.children, itemKey)}</span>
        {item.sublists?.map((sub, subIdx) => renderList(sub, `${itemKey}-sub-${subIdx}`))}
      </li>
    );
  });
  return block.ordered ? (
    <ol key={key} start={block.start}>{items}</ol>
  ) : (
    <ul key={key}>{items}</ul>
  );
}

function matchesHighlightBlock(
  plain: string,
  headingId: string | undefined,
  anchor: SourceExcerptAnchor | undefined,
): boolean {
  if (!anchor) return false;
  if (headingId && anchor.headingId && headingId === anchor.headingId) return true;
  if (headingId && anchor.headingText && plain && plain === anchor.headingText.trim()) return true;
  if (headingId && anchor.sectionTitle && plain && plain === anchor.sectionTitle.trim()) return true;
  if (!headingId && anchor.quote) {
    const q = anchor.quote.trim();
    if (q.length >= 4 && plain.includes(q.slice(0, 80))) return true;
  }
  return false;
}

function renderBlocks(
  blocks: MarkdownBlock[],
  keyPrefix: string,
  anchor?: SourceExcerptAnchor,
  headingCounter = { count: 0 },
): ReactNode[] {
  return blocks.map((block, index) => {
    const key = `${keyPrefix}-b-${index}`;
    switch (block.type) {
      case 'heading': {
        headingCounter.count += 1;
        const plain = inlinePlainText(block.children);
        const headingId = slugifyHeadingText(plain, headingCounter.count);
        const highlighted = matchesHighlightBlock(plain, headingId, anchor);
        const children = renderInlines(block.children, key);
        const headingProps = {
          'data-heading-id': headingId,
          'data-heading-text': plain,
          ...(highlighted ? { 'data-source-highlight-match': 'true', className: 'wb-source-highlight-match' } : {}),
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
        return (
          <p
            key={key}
            className={highlighted ? 'wb-source-highlight-match' : undefined}
            data-source-highlight-match={highlighted ? 'true' : undefined}
          >
            {renderInlines(block.children, key)}
          </p>
        );
      }
      case 'code':
        return <CodeBlockView key={key} lang={block.lang} code={block.code} />;
      case 'math-block':
        return (
          <div key={key} className="wb-md-math-block" data-md-math="block" title={block.tex}>
            {renderMathNodes(parseSafeMath(block.tex), key)}
          </div>
        );
      case 'blockquote':
        return (
          <blockquote
            key={key}
            className={block.callout ? `wb-md-callout is-${block.callout}` : undefined}
            data-md-callout={block.callout || undefined}
          >
            {block.callout ? (
              <div className="wb-md-callout-title">{CALLOUT_LABELS[block.callout]}</div>
            ) : null}
            {renderBlocks(block.blocks, key, anchor, headingCounter)}
          </blockquote>
        );
      case 'hr':
        return <hr key={key} />;
      case 'list':
        return renderList(block, key);
      case 'footnotes':
        return (
          <section key={key} className="wb-md-footnotes" data-md-footnotes="" aria-label="脚注">
            <hr />
            <ol className="wb-md-footnotes-list">
              {block.items.map(fn => (
                <li key={`${key}-fn-${fn.id}`} data-footnote-id={fn.id}>
                  <span className="wb-md-fn-label">[{fn.id}]</span>
                  <div className="wb-md-fn-body">{renderBlocks(fn.blocks, `${key}-fn-${fn.id}`, anchor, headingCounter)}</div>
                </li>
              ))}
            </ol>
          </section>
        );
      case 'table':
        return (
          <div key={key} className="wb-md-table-wrap">
            <table>
              <thead>
                <tr>
                  {block.headers.map((cell, cIdx) => (
                    <th key={`${key}-h-${cIdx}`} style={block.alignments[cIdx] ? { textAlign: block.alignments[cIdx]! } : undefined}>
                      {renderInlines(cell, `${key}-h-${cIdx}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rIdx) => (
                  <tr key={`${key}-r-${rIdx}`}>
                    {row.map((cell, cIdx) => (
                      <td key={`${key}-r-${rIdx}-c-${cIdx}`} style={block.alignments[cIdx] ? { textAlign: block.alignments[cIdx]! } : undefined}>
                        {renderInlines(cell, `${key}-r-${rIdx}-c-${cIdx}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  });
}

export function SafeMarkdownView({
  text,
  highlightAnchor,
}: {
  text: string;
  highlightAnchor?: SourceExcerptAnchor;
}) {
  const blocks = parseSafeMarkdown(text);
  return (
    <div className="markdownText wb-markdown-view" data-safe-markdown="">
      {renderBlocks(blocks, 'md', highlightAnchor)}
    </div>
  );
}
