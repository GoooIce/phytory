import { Fragment, useMemo, type ReactNode } from 'react';
import { parsePhytoryUiFenceInfo } from '../../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import {
  navigateInlineCitation,
  type InlineCitationNavigateResult,
  type NavigateInlineCitationOptions,
} from '../lib/canvas-node-actions.ts';
import {
  tokenizeInlineCitations,
  type InlineCitationContext,
  type ResolvedInlineCitation,
} from '../lib/inline-citations.ts';
import {
  parseSafeMarkdown,
  type MarkdownBlock,
  type MarkdownInline,
  type MarkdownListBlock,
} from '../lib/materials/safe-markdown.ts';
import { summarizeMarkdownTable } from '../lib/model.ts';
import { MentionText } from './MentionText.tsx';

export { navigateInlineCitation, type InlineCitationNavigateResult, type NavigateInlineCitationOptions };

export function InlineCitationPill({
  citation,
  onSelect,
}: {
  citation: ResolvedInlineCitation;
  onSelect?: (citation: ResolvedInlineCitation) => void;
}) {
  const isVerified = citation.tier === 'verified';
  return (
    <button
      type="button"
      className={isVerified ? 'wb-cite-pill is-verified nodrag' : 'wb-cite-pill is-self-annotated nodrag'}
      data-inline-citation={citation.tier}
      data-citation-raw={citation.raw}
      data-citation-code={citation.code}
      data-citation-target-kind={citation.targetKind}
      data-citation-target-node={isVerified ? citation.targetNodeId : undefined}
      data-citation-target-path={isVerified ? citation.targetPath : undefined}
      title={citation.reason}
      aria-label={`${citation.displayLabel} · ${citation.reason}`}
      onClick={(event) => {
        event.stopPropagation();
        onSelect?.(citation);
      }}
    >
      <span className="wb-cite-pill-dot" aria-hidden="true" />
      <span className="wb-cite-pill-label wb-tabular">{citation.displayLabel}</span>
    </button>
  );
}

export function InlineCitationProseSpan({
  text,
  context,
  onSelect,
}: {
  text: string;
  context: InlineCitationContext;
  onSelect?: (citation: ResolvedInlineCitation) => void;
}) {
  const segments = tokenizeInlineCitations(text, context);
  if (segments.length === 1 && segments[0].type === 'text') {
    return <>{segments[0].text}</>;
  }
  return (
    <>
      {segments.map((seg, idx) => (
        seg.type === 'text' ? (
          <Fragment key={`t-${idx}`}>{seg.text}</Fragment>
        ) : (
          <InlineCitationPill key={`c-${idx}-${seg.citation.raw}`} citation={seg.citation} onSelect={onSelect} />
        )
      ))}
    </>
  );
}

interface CompactRun {
  kind: 'prose' | 'literal';
  text: string;
}

function pushCompactRun(runs: CompactRun[], kind: CompactRun['kind'], rawText: string): void {
  const text = rawText.replace(/\s+/g, ' ');
  if (!text) return;
  const last = runs[runs.length - 1];
  if (last && last.kind === kind) {
    last.text += text;
  } else {
    runs.push({ kind, text });
  }
}

function inlineLiteralText(inlines: readonly MarkdownInline[]): string {
  return inlines.map(node => {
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
        return inlineLiteralText(node.children);
    }
  }).join('');
}

function flattenCompactInlines(inlines: readonly MarkdownInline[], runs: CompactRun[]): void {
  for (const node of inlines) {
    switch (node.type) {
      case 'text':
        pushCompactRun(runs, 'prose', node.text);
        break;
      case 'br':
        pushCompactRun(runs, 'prose', ' ');
        break;
      case 'strong':
      case 'em':
      case 'del':
      case 'sup':
      case 'sub':
        flattenCompactInlines(node.children, runs);
        break;
      // Immune AST nodes stay literal text and are NEVER tokenized for inline citations
      case 'code':
        pushCompactRun(runs, 'literal', node.text);
        break;
      case 'math':
        pushCompactRun(runs, 'literal', node.tex);
        break;
      case 'link':
      case 'rel-path':
        pushCompactRun(runs, 'literal', inlineLiteralText(node.children));
        break;
      case 'footnote-ref':
        pushCompactRun(runs, 'literal', `[${node.id}]`);
        break;
      case 'image-alt':
        pushCompactRun(runs, 'literal', node.alt);
        break;
    }
  }
}

function flattenCompactList(list: MarkdownListBlock, runs: CompactRun[]): void {
  for (const item of list.items) {
    if (runs.length > 0) pushCompactRun(runs, 'prose', ' ');
    flattenCompactInlines(item.children, runs);
    if (item.sublists) {
      for (const sub of item.sublists) {
        flattenCompactList(sub, runs);
      }
    }
  }
}

function flattenCompactBlocks(
  blocks: readonly MarkdownBlock[],
  runs: CompactRun[],
  locale: 'zh' | 'en' = 'zh',
): void {
  for (const block of blocks) {
    if (runs.length > 0) pushCompactRun(runs, 'prose', ' ');
    switch (block.type) {
      case 'heading':
      case 'paragraph':
        flattenCompactInlines(block.children, runs);
        break;
      case 'code': {
        const lowerLang = block.lang.trim().toLowerCase();
        if (parsePhytoryUiFenceInfo(block.lang).isPhytoryUi) {
          if (blocks.length === 1) {
            pushCompactRun(runs, 'literal', locale === 'en' ? 'Generative exploration block' : '生成式探索块');
          }
          break;
        }
        if (lowerLang === 'phytory-artifact') {
          if (blocks.length === 1) {
            pushCompactRun(runs, 'literal', locale === 'en' ? 'Generative micro-app' : '生成式微应用');
          }
          break;
        }
        pushCompactRun(runs, 'literal', block.code);
        break;
      }
      case 'math-block':
        pushCompactRun(runs, 'literal', block.tex);
        break;
      case 'blockquote':
        flattenCompactBlocks(block.blocks, runs, locale);
        break;
      case 'list':
        flattenCompactList(block, runs);
        break;
      case 'table': {
        const headers = block.headers.map(cell => inlineLiteralText(cell).replace(/\s+/g, ' ').trim());
        pushCompactRun(runs, 'literal', summarizeMarkdownTable(headers, block.rows.length, locale));
        break;
      }
      case 'footnotes':
        for (const fn of block.items) flattenCompactBlocks(fn.blocks, runs, locale);
        break;
      case 'hr':
        break;
    }
  }
}

/**
 * AST-safe compact response preview renderer for work-tier ThoughtNodeCard:
 * preserves compact single-flow density and `@「title」` mentions while rendering
 * verified vs self-annotated citation pills and keeping code/math/links strictly immune.
 */
export function CompactCitationResponse({
  markdown,
  context,
  onSelect,
  locale = 'zh',
}: {
  markdown: string;
  context: InlineCitationContext;
  onSelect?: (citation: ResolvedInlineCitation) => void;
  locale?: 'zh' | 'en';
}) {
  const runs = useMemo(() => {
    const blocks = parseSafeMarkdown(markdown);
    const out: CompactRun[] = [];
    flattenCompactBlocks(blocks, out, locale);
    if (out.length > 0) {
      out[0] = { ...out[0], text: out[0].text.trimStart() };
      out[out.length - 1] = { ...out[out.length - 1], text: out[out.length - 1].text.trimEnd() };
    }
    return out.filter(r => r.text.length > 0);
  }, [markdown, locale]);

  const nodes: ReactNode[] = [];
  runs.forEach((run, runIdx) => {
    if (run.kind === 'literal') {
      nodes.push(<Fragment key={`lit-${runIdx}`}>{run.text}</Fragment>);
      return;
    }
    const segments = tokenizeInlineCitations(run.text, context);
    segments.forEach((seg, segIdx) => {
      const key = `p-${runIdx}-${segIdx}`;
      if (seg.type === 'citation') {
        nodes.push(<InlineCitationPill key={key} citation={seg.citation} onSelect={onSelect} />);
      } else {
        nodes.push(<MentionText key={key} text={seg.text} />);
      }
    });
  });

  return <>{nodes}</>;
}
