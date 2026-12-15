import { Fragment, useMemo, type ReactNode } from 'react';
import { parsePhytoryUiFenceInfo } from '../../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import { findMountedWorkspacePathNode } from '../lib/canvas-mention-autocomplete.ts';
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
import type { SourceExcerptAnchor, SourceHighlightTarget } from '../lib/materials/types.ts';
import type { TurnProvenanceSnapshot } from '../lib/provenance-types.ts';
import { summarizeMarkdownTable } from '../lib/model.ts';
import { buildSourceHighlightFromExcerpt } from '../lib/research-excerpt.ts';
import { useWorkbench } from '../store.ts';
import { MentionText } from './MentionText.tsx';

export type InlineCitationNavigateResult =
  | { navigated: true; action: 'focus-node'; nodeId: string }
  | { navigated: true; action: 'open-reader'; nodeId: string; anchor?: SourceExcerptAnchor }
  | { navigated: false; reason: 'self-annotated' | 'missing-node' | 'unmounted-path' };

export interface NavigateInlineCitationOptions {
  notify?: (tone: 'success' | 'info' | 'error', message: string) => void;
  provenance?: TurnProvenanceSnapshot;
}

/**
 * Click navigation for inline claim citation pills (ADR-0012 §3 / Ticket #112):
 * - Verified `[N*]` -> focuses and selects the upstream canvas node
 * - Verified `[E*]` -> opens the originating Reference Source at its frozen excerpt anchor (or focuses excerpt card)
 * - Verified `[S*]` / `[M*]` / `@path` -> opens the single-instance Source Reader at the validated anchor
 * - Self-annotated pills NEVER forge a jump target; they only surface an honest verification notice.
 */
export function navigateInlineCitation(
  citation: ResolvedInlineCitation,
  options: NavigateInlineCitationOptions = {},
): InlineCitationNavigateResult {
  const { notify, provenance } = options;

  if (citation.tier !== 'verified') {
    notify?.('info', citation.reason);
    return { navigated: false, reason: 'self-annotated' };
  }

  const state = useWorkbench.getState();

  if (citation.targetKind === 'node') {
    const target = citation.targetNodeId
      ? state.nodes.find(n => n.id === citation.targetNodeId && !n.data.archived)
      : undefined;
    if (!target) {
      notify?.('info', '该上游节点已归档或移出画布');
      return { navigated: false, reason: 'missing-node' };
    }
    state.select(target.id);
    state.focusNode(target.id);
    return { navigated: true, action: 'focus-node', nodeId: target.id };
  }

  if (citation.targetKind === 'excerpt') {
    const originFile = citation.sourceNodeId
      ? state.nodes.find(n => n.id === citation.sourceNodeId && !n.data.archived && n.data.kind === 'file')
      : undefined;
    if (originFile) {
      const excerptMat = citation.targetNodeId
        ? provenance?.materials.find(m => m.kind === 'excerpt' && m.nodeId === citation.targetNodeId)
        : undefined;
      const liveExcerpt = citation.targetNodeId
        ? state.nodes.find(n => n.id === citation.targetNodeId && !n.data.archived)
        : undefined;
      const derivedHighlight = (excerptMat && excerptMat.kind === 'excerpt'
        ? buildSourceHighlightFromExcerpt(excerptMat.nodeId, excerptMat.text, excerptMat.provenance)
        : null)
        ?? (liveExcerpt
          ? buildSourceHighlightFromExcerpt(liveExcerpt.id, liveExcerpt.data.question, liveExcerpt.data.researchExcerpt)
          : null);

      const fallbackHighlight: SourceHighlightTarget | null = citation.anchor
        ? {
            ...(citation.targetNodeId ? { excerptNodeId: citation.targetNodeId } : {}),
            ...(citation.entryId ? { entryId: citation.entryId } : {}),
            ...(citation.sourceKind ? { sourceKind: citation.sourceKind } : {}),
            filename: originFile.data.workspacePath?.split('/').pop() ?? originFile.data.question.split('\n')[0],
            ...(citation.fileVersion ?? originFile.data.fileVersion
              ? { fileVersion: citation.fileVersion ?? originFile.data.fileVersion }
              : {}),
            anchor: citation.anchor,
          }
        : null;

      const highlight = derivedHighlight ?? fallbackHighlight;
      if (highlight) {
        const entryId = highlight.entryId ?? citation.entryId;
        state.openSourceReader(originFile.id, {
          ...(entryId ? { entryId } : {}),
          highlight,
        });
        return { navigated: true, action: 'open-reader', nodeId: originFile.id, anchor: highlight.anchor };
      }
      state.openSourceReader(originFile.id, citation.entryId ? { entryId: citation.entryId } : undefined);
      return { navigated: true, action: 'open-reader', nodeId: originFile.id };
    }

    const excerptCard = citation.targetNodeId
      ? state.nodes.find(n => n.id === citation.targetNodeId && !n.data.archived)
      : undefined;
    if (excerptCard) {
      state.select(excerptCard.id);
      state.focusNode(excerptCard.id);
      return { navigated: true, action: 'focus-node', nodeId: excerptCard.id };
    }
    const originNode = citation.sourceNodeId
      ? state.nodes.find(n => n.id === citation.sourceNodeId && !n.data.archived)
      : undefined;
    if (originNode) {
      state.select(originNode.id);
      state.focusNode(originNode.id);
      return { navigated: true, action: 'focus-node', nodeId: originNode.id };
    }
    notify?.('info', '该资料摘录及其原资料已移出画布');
    return { navigated: false, reason: 'missing-node' };
  }

  // source | mention | path
  const directFile = citation.targetNodeId
    ? state.nodes.find(n => n.id === citation.targetNodeId && !n.data.archived && n.data.kind === 'file')
    : undefined;
  const mountedFile = directFile
    ?? (citation.targetPath ? findMountedWorkspacePathNode(state.nodes, citation.targetPath) : undefined);

  if (mountedFile && !mountedFile.data.archived && mountedFile.data.kind === 'file') {
    if (citation.anchor) {
      const highlight: SourceHighlightTarget = {
        ...(citation.entryId ? { entryId: citation.entryId } : {}),
        ...(citation.sourceKind ? { sourceKind: citation.sourceKind } : {}),
        filename: mountedFile.data.workspacePath?.split('/').pop() ?? citation.targetPath?.split('/').pop(),
        ...(citation.fileVersion ?? mountedFile.data.fileVersion
          ? { fileVersion: citation.fileVersion ?? mountedFile.data.fileVersion }
          : {}),
        anchor: citation.anchor,
      };
      state.openSourceReader(mountedFile.id, {
        ...(citation.entryId ? { entryId: citation.entryId } : {}),
        highlight,
      });
      return { navigated: true, action: 'open-reader', nodeId: mountedFile.id, anchor: citation.anchor };
    }
    state.openSourceReader(mountedFile.id, citation.entryId ? { entryId: citation.entryId } : undefined);
    return { navigated: true, action: 'open-reader', nodeId: mountedFile.id };
  }

  notify?.('info', `${citation.reason}（该文件尚未挂载到画布，可在来源与实读回执中查看）`);
  return { navigated: false, reason: 'unmounted-path' };
}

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
