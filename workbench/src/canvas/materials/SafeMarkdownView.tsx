import { Fragment, useState, type ReactNode } from 'react';
import {
  PHYTORY_ARTIFACT_FENCE_LANG,
  parsePhytoryArtifactDescriptor,
} from '../../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import {
  PHYTORY_UI_FENCE_LANG,
  parsePhytoryUiFenceInfo,
} from '../../../../packages/workbench-protocols/src/phytory-ui-contract.mjs';
import { GenerativeArtifactSurface } from '../../components/generative/GenerativeArtifactSurface.tsx';
import { writeClipboardText } from '../../lib/browser-compat.ts';
import {
  resolveGenerativeSurfaceHostBinding,
  type GenerativeSurfaceHostTarget,
  type PhytoryUiFenceActionPayload,
  type ResolvedGenerativeSurfaceHostBinding,
} from '../../lib/generative-surface-host.ts';
import {
  GenerativeSurface,
  extractPhytoryArtifactPreviewSummary,
  extractPhytoryUiPreviewSummary,
} from '../../lib/generative-surface/index.ts';
import { ThoughtGenerativePreviewCard } from './ThoughtGenerativePreviewCard.tsx';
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

export type { PhytoryUiFenceActionPayload };

export interface StageAnchorTargetInfo {
  readonly reportId: string;
  readonly viewId?: string | null;
  readonly artifactId?: string | null;
  readonly title: string;
  readonly status: 'streaming' | 'ready';
  readonly focused?: boolean;
  readonly pendingProjection?: boolean;
}

export interface MarkdownStageAnchorPolicy {
  resolveUiFence?: (info: {
    code?: string;
    viewId?: string;
    title?: string;
    blockIndex: number;
    uiBlockIndex: number;
    isStreaming: boolean;
  }) => StageAnchorTargetInfo | null;
  resolveArtifactFence?: (info: {
    artifactId?: string;
    viewId?: string;
    title?: string;
    blockIndex: number;
    isStreaming: boolean;
  }) => StageAnchorTargetInfo | null;
  onFocusStageTarget: (target: StageAnchorTargetInfo, fallbackEmit?: () => void) => void;
}

export type MarkdownGenerativeUiOptions =
  | {
      mode: 'compact-chip';
      onOpenDetail?: () => void;
    }
  | {
      mode: 'interactive';
      host: GenerativeSurfaceHostTarget;
      isStreaming?: boolean;
      stageAnchor?: MarkdownStageAnchorPolicy;
    };

type ResolvedMarkdownGenerativeUi =
  | {
      mode: 'compact-chip';
      onOpenDetail?: () => void;
    }
  | {
      mode: 'interactive';
      isStreaming: boolean;
      binding: ResolvedGenerativeSurfaceHostBinding;
      stageAnchor?: MarkdownStageAnchorPolicy;
    };

export function hasPhytoryUiFence(text: string): boolean {
  if (!text || !text.toLowerCase().includes(PHYTORY_UI_FENCE_LANG)) return false;
  return parseSafeMarkdown(text).some(
    (b) => b.type === 'code' && parsePhytoryUiFenceInfo(b.lang).isPhytoryUi,
  );
}

export function hasPhytoryArtifactFence(text: string): boolean {
  if (!text || !text.includes(PHYTORY_ARTIFACT_FENCE_LANG)) return false;
  return parseSafeMarkdown(text).some(
    (b) => b.type === 'code' && b.lang.trim().toLowerCase() === PHYTORY_ARTIFACT_FENCE_LANG,
  );
}

function isLastCodeFenceUnclosed(rawText: string): boolean {
  const lines = rawText.split(/\r?\n/);
  let openFence: string | null = null;
  for (const line of lines) {
    if (!openFence) {
      const m = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
      if (m) openFence = m[1];
    } else {
      const trimmed = line.trim();
      if (
        trimmed.startsWith(openFence)
        && trimmed.replace(new RegExp(`^${openFence[0]}+`), '').trim() === ''
      ) {
        openFence = null;
      }
    }
  }
  return openFence !== null;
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

function StageAnchorCardView({
  kind,
  target,
  locale,
  cardAnchorId,
  cardAnchorHighlighted,
  onFocus,
}: {
  kind: 'phytory-ui' | 'phytory-artifact';
  target: StageAnchorTargetInfo;
  locale: WorkbenchLocale;
  cardAnchorId?: string;
  cardAnchorHighlighted?: boolean;
  onFocus: () => void;
}) {
  const en = locale === 'en';
  const kindLabel = kind === 'phytory-artifact'
    ? (en ? 'Micro-App' : '生成式微应用')
    : (en ? 'Exploration View' : '生成式探索块');
  const statusLabel = target.status === 'streaming'
    ? (en ? 'Streaming…' : '生成中…')
    : target.focused
      ? (en ? 'Focused on Stage' : '已在探索舞台聚焦')
      : (en ? 'Ready on Stage' : '已在探索舞台就绪');
  const actionLabel = target.focused
    ? (en ? 'Focused' : '已聚焦')
    : (en ? 'Focus on Stage' : '聚焦探索舞台');
  const focusDisabled = target.status === 'streaming' && target.pendingProjection === true;

  return (
    <div
      className={[
        'wb-stage-anchor-card',
        target.status === 'streaming' ? 'is-streaming' : 'is-ready',
        target.focused ? 'is-focused' : '',
        cardAnchorHighlighted ? 'is-card-anchor-highlighted' : '',
      ].filter(Boolean).join(' ')}
      data-stage-anchor-card={target.reportId}
      data-stage-anchor-kind={kind}
      data-stage-anchor-status={target.status}
      data-stage-anchor-focused={target.focused ? 'true' : undefined}
      data-card-anchor={cardAnchorId}
      role={target.status === 'streaming' ? 'status' : undefined}
    >
      <div className="wb-stage-anchor-card-main">
        <div className="wb-stage-anchor-card-meta">
          <span className="wb-stage-anchor-kind">{kindLabel}</span>
          <span className={`wb-stage-anchor-status${target.status === 'streaming' ? ' is-streaming' : ''}`}>
            {statusLabel}
          </span>
        </div>
        <div className="wb-stage-anchor-card-title">{target.title}</div>
      </div>
      <button
        type="button"
        className={`wb-stage-anchor-focus-btn${target.focused ? ' is-active' : ''}`}
        data-stage-anchor-focus={target.reportId}
        disabled={focusDisabled}
        onClick={(event) => {
          event.stopPropagation();
          onFocus();
        }}
      >
        {actionLabel}
      </button>
    </div>
  );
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
  generativeUi?: ResolvedMarkdownGenerativeUi,
  lastFenceUnclosed = false,
): ReactNode[] {
  let uiBlockOrdinal = 0;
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
        const cleanLang = block.lang.trim().toLowerCase();
        const isPhytoryArtifact = cleanLang === PHYTORY_ARTIFACT_FENCE_LANG;
        if (isPhytoryArtifact && generativeUi) {
          const en = locale === 'en';
          if (generativeUi.mode === 'compact-chip') {
            return (
              <ThoughtGenerativePreviewCard
                key={key}
                summary={extractPhytoryArtifactPreviewSummary(block.code, index, locale)}
                locale={locale}
                cardAnchorId={cardAnchorId}
                onOpenDetail={generativeUi.onOpenDetail}
              />
            );
          }
          const artifactStreaming = Boolean(
            generativeUi.isStreaming && index === blocks.length - 1 && lastFenceUnclosed,
          );
          if (artifactStreaming) {
            const streamingAnchor = generativeUi.stageAnchor?.resolveArtifactFence?.({
              blockIndex: index,
              isStreaming: true,
            });
            if (streamingAnchor && generativeUi.stageAnchor) {
              const policy = generativeUi.stageAnchor;
              return (
                <StageAnchorCardView
                  key={key}
                  kind="phytory-artifact"
                  target={streamingAnchor}
                  locale={locale}
                  cardAnchorId={cardAnchorId}
                  cardAnchorHighlighted={cardAnchorHighlighted}
                  onFocus={() => policy.onFocusStageTarget(streamingAnchor)}
                />
              );
            }
            return (
              <div
                key={key}
                className="wb-gen-fence-card"
                data-phytory-artifact-fence="streaming"
                data-card-anchor={cardAnchorId}
                role="status"
              >
                <div className="wb-gen-fence-head">
                  <span className="wb-gen-fence-badge">
                    {en ? 'Generative Micro-App · Authoring files…' : '生成式微应用 · 正在落盘微应用文件…'}
                  </span>
                </div>
              </div>
            );
          }
          const parsedArtifact = parsePhytoryArtifactDescriptor(block.code);
          if (!parsedArtifact.ok) {
            return (
              <div
                key={key}
                className="wb-report-block-fallback"
                data-gen-artifact-fallback=""
                data-card-anchor={cardAnchorId}
                role="status"
              >
                <p className="wb-report-empty-note">
                  {en
                    ? `Micro-app descriptor fell back to raw text (${parsedArtifact.error}).`
                    : `微应用引用块未通过契约校验，已安全回退为原始文本（${parsedArtifact.error}）。`}
                </p>
                <CodeBlockView lang={block.lang} code={block.code} locale={locale} />
              </div>
            );
          }
          const desc = parsedArtifact.descriptor;
          const { binding } = generativeUi;
          const settledArtifactAnchor = generativeUi.stageAnchor?.resolveArtifactFence?.({
            artifactId: desc.artifactId,
            viewId: desc.viewId,
            title: desc.title,
            blockIndex: index,
            isStreaming: false,
          });
          if (settledArtifactAnchor && generativeUi.stageAnchor) {
            const policy = generativeUi.stageAnchor;
            return (
              <StageAnchorCardView
                key={key}
                kind="phytory-artifact"
                target={settledArtifactAnchor}
                locale={locale}
                cardAnchorId={cardAnchorId}
                cardAnchorHighlighted={cardAnchorHighlighted}
                onFocus={() =>
                  policy.onFocusStageTarget(
                    settledArtifactAnchor,
                    !binding.readOnly && binding.onPinArtifactFence
                      ? () => binding.onPinArtifactFence?.({ descriptor: desc, blockIndex: index })
                      : undefined,
                  )
                }
              />
            );
          }
          return (
            <div
              key={key}
              className={cardAnchorHighlighted ? 'is-card-anchor-highlighted' : undefined}
              data-phytory-artifact-fence="settled"
              data-card-anchor={cardAnchorId}
            >
              <GenerativeArtifactSurface
                artifactId={desc.artifactId}
                viewId={desc.viewId}
                title={desc.title}
                subtitle={desc.subtitle}
                description={desc.description}
                entry={desc.entry}
                workspaceId={binding.workspaceId}
                sessionId={binding.sessionId}
                locale={locale}
                compact
                readOnly={binding.readOnly}
                onPrefillFollowup={binding.onArtifactPrefillFollowup}
                onCite={binding.onArtifactCite}
                onCiteInChat={
                  !binding.readOnly && binding.onCiteArtifactFence
                    ? () => binding.onCiteArtifactFence?.({ descriptor: desc, blockIndex: index })
                    : undefined
                }
                onOpenFullscreen={
                  binding.onOpenFullscreenFence
                    ? (triggerEl) => binding.onOpenFullscreenFence?.(triggerEl)
                    : undefined
                }
                onSendToExplorationStage={
                  !binding.readOnly && binding.onSendArtifactFenceToExplorationStage
                    ? () => binding.onSendArtifactFenceToExplorationStage?.({ descriptor: desc, blockIndex: index })
                    : undefined
                }
                onDetachToComposedNode={
                  !binding.readOnly && binding.onDetachArtifactFenceToComposedNode
                    ? () => binding.onDetachArtifactFenceToComposedNode?.({ descriptor: desc, blockIndex: index })
                    : undefined
                }
                onPinToStage={
                  !binding.readOnly && binding.onPinArtifactFence
                    ? () => binding.onPinArtifactFence?.({ descriptor: desc, blockIndex: index })
                    : undefined
                }
                onSendToCanvas={
                  !binding.readOnly && binding.onSendArtifactFenceToCanvas
                    ? () => binding.onSendArtifactFenceToCanvas?.({ descriptor: desc, blockIndex: index })
                    : undefined
                }
              />
            </div>
          );
        }
        const fenceInfo = parsePhytoryUiFenceInfo(block.lang);
        const isPhytoryUi = fenceInfo.isPhytoryUi;
        if (isPhytoryUi && generativeUi) {
          const en = locale === 'en';
          if (generativeUi.mode === 'compact-chip') {
            return (
              <ThoughtGenerativePreviewCard
                key={key}
                summary={extractPhytoryUiPreviewSummary(block.code, fenceInfo, index, locale)}
                locale={locale}
                cardAnchorId={cardAnchorId}
                onOpenDetail={generativeUi.onOpenDetail}
              />
            );
          }
          const { binding } = generativeUi;
          const currentUiBlockIndex = uiBlockOrdinal;
          uiBlockOrdinal += 1;
          const blockStreaming = Boolean(
            generativeUi.isStreaming && index === blocks.length - 1 && lastFenceUnclosed,
          );
          const actionPayload: PhytoryUiFenceActionPayload = {
            code: block.code,
            blockIndex: index,
            ...(fenceInfo.viewId ? { viewId: fenceInfo.viewId } : {}),
            ...(fenceInfo.title ? { title: fenceInfo.title } : {}),
            ...(fenceInfo.span ? { span: fenceInfo.span } : {}),
          };
          const uiAnchor = generativeUi.stageAnchor?.resolveUiFence?.({
            code: block.code,
            viewId: fenceInfo.viewId ?? undefined,
            title: fenceInfo.title ?? undefined,
            blockIndex: index,
            uiBlockIndex: currentUiBlockIndex,
            isStreaming: blockStreaming,
          });
          if (uiAnchor && generativeUi.stageAnchor) {
            const policy = generativeUi.stageAnchor;
            return (
              <StageAnchorCardView
                key={key}
                kind="phytory-ui"
                target={uiAnchor}
                locale={locale}
                cardAnchorId={cardAnchorId}
                cardAnchorHighlighted={cardAnchorHighlighted}
                onFocus={() =>
                  policy.onFocusStageTarget(
                    uiAnchor,
                    !blockStreaming && !binding.readOnly && binding.onPinUiFence
                      ? () => binding.onPinUiFence?.(actionPayload)
                      : undefined,
                  )
                }
              />
            );
          }
          return (
            <div
              key={key}
              className={[
                'wb-gen-fence-card',
                cardAnchorHighlighted ? 'is-card-anchor-highlighted' : '',
              ].filter(Boolean).join(' ')}
              data-phytory-ui-fence={blockStreaming ? 'streaming' : 'settled'}
              data-phytory-ui-view-id={fenceInfo.viewId}
              data-card-anchor={cardAnchorId}
            >
              <div className="wb-gen-fence-head">
                <span className="wb-gen-fence-badge">
                  {blockStreaming
                    ? (en ? 'Generative Exploration · Streaming' : '生成式探索块 · 流式生成中')
                    : (en ? 'Generative Exploration' : '生成式探索块')}
                  {fenceInfo.title ? ` · ${fenceInfo.title}` : ''}
                </span>
                {!blockStreaming && (
                  (!binding.readOnly && (
                    binding.onPinUiFence
                    || binding.onSendUiFenceToCanvas
                    || binding.onCiteUiFence
                    || binding.onSendUiFenceToExplorationStage
                    || binding.onDetachUiFenceToComposedNode
                  ))
                  || Boolean(binding.onOpenFullscreenFence)
                ) ? (
                  <div className="wb-gen-fence-actions nodrag nopan">
                    {!binding.readOnly && binding.onPinUiFence ? (
                      <button
                        type="button"
                        className="wb-gen-mini-btn"
                        data-gen-pin-stage={index}
                        onClick={(event) => {
                          event.stopPropagation();
                          binding.onPinUiFence?.(actionPayload);
                        }}
                      >
                        {fenceInfo.viewId
                          ? (en ? 'Focus on Stage' : '在探索舞台查看')
                          : (en ? 'Pin to Stage' : '固定到探索舞台')}
                      </button>
                    ) : null}
                    {!binding.readOnly && binding.onSendUiFenceToCanvas ? (
                      <button
                        type="button"
                        className="wb-gen-mini-btn"
                        data-gen-send-canvas={index}
                        onClick={(event) => {
                          event.stopPropagation();
                          binding.onSendUiFenceToCanvas?.(actionPayload);
                        }}
                      >
                        {en ? 'Send to Canvas' : '发送到当前画布'}
                      </button>
                    ) : null}
                    {!binding.readOnly && binding.onCiteUiFence ? (
                      <button
                        type="button"
                        className="wb-gen-mini-btn"
                        data-stage-primary-action="cite"
                        data-gen-drawer-cite={index}
                        onClick={(event) => {
                          event.stopPropagation();
                          binding.onCiteUiFence?.(actionPayload);
                        }}
                      >
                        {en ? 'Cite in chat' : '引用到对话'}
                      </button>
                    ) : null}
                    {binding.onOpenFullscreenFence ? (
                      <button
                        type="button"
                        className="wb-gen-mini-btn"
                        data-gen-drawer-fullscreen={index}
                        onClick={(event) => {
                          event.stopPropagation();
                          binding.onOpenFullscreenFence?.(event.currentTarget);
                        }}
                      >
                        {en ? 'Fullscreen' : '全屏'}
                      </button>
                    ) : null}
                    {!binding.readOnly && binding.onSendUiFenceToExplorationStage ? (
                      <button
                        type="button"
                        className="wb-gen-mini-btn"
                        data-gen-send-exploration-stage={index}
                        onClick={(event) => {
                          event.stopPropagation();
                          binding.onSendUiFenceToExplorationStage?.(actionPayload);
                        }}
                      >
                        {en ? 'Send to Exploration Stage' : '发送到探索舞台'}
                      </button>
                    ) : null}
                    {!binding.readOnly && binding.onDetachUiFenceToComposedNode ? (
                      <button
                        type="button"
                        className="wb-gen-mini-btn"
                        data-gen-detach-composed={index}
                        onClick={(event) => {
                          event.stopPropagation();
                          binding.onDetachUiFenceToComposedNode?.(actionPayload);
                        }}
                      >
                        {en ? 'Detach to Composed View Node' : '拆为组合视图节点'}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <GenerativeSurface
                source={{ kind: 'phytory-ui', code: block.code, isStreaming: blockStreaming }}
                locale={locale}
                readOnly={binding.readOnly}
                workspaceId={binding.workspaceId}
                containerSurface={binding.containerSurface}
                canDispatchIntent={binding.canDispatchIntent}
                onIntent={binding.onIntent}
                fallback={(diagnostics) => (
                  <div
                    className="wb-report-block-fallback"
                    data-gen-fence-fallback=""
                    role="status"
                  >
                    <p className="wb-report-empty-note">
                      {en
                        ? `Exploration block fell back to raw view (${diagnostics[0] ?? 'validation failed'}).`
                        : `探索块未通过校验，已安全回退为原始文本（${diagnostics[0] ?? '语法或预算不匹配'}）。`}
                    </p>
                    <CodeBlockView lang={block.lang} code={block.code} locale={locale} />
                  </div>
                )}
              />
            </div>
          );
        }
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
  generativeUi,
}: {
  text: string;
  highlightAnchor?: SourceExcerptAnchor;
  citationContext?: MarkdownCitationContext;
  cardAnchors?: ReadonlyMap<number, string>;
  highlightedAnchorId?: string | null;
  generativeUi?: MarkdownGenerativeUiOptions;
}) {
  const locale = useWorkbench((state) => state.locale);
  useWorkbench((state) => (
    generativeUi?.mode === 'interactive'
      ? `${state.readOnly ? 1 : 0}|${state.switchingProject ? 1 : 0}|${state.projectRecovery ? 1 : 0}|${state.recordPresentation ? 1 : 0}|${state.phytoryWorkspaceId ?? ''}|${state.sessionModeWorkspaceId ?? ''}|${state.sessionModeSessionId ?? ''}`
      : ''
  ));
  const resolvedGenerativeUi: ResolvedMarkdownGenerativeUi | undefined = !generativeUi
    ? undefined
    : generativeUi.mode === 'compact-chip'
      ? generativeUi
      : {
          mode: 'interactive',
          isStreaming: Boolean(generativeUi.isStreaming),
          binding: resolveGenerativeSurfaceHostBinding(
            generativeUi.isStreaming
              ? { ...generativeUi.host, readOnly: true }
              : generativeUi.host,
          ),
          ...(generativeUi.stageAnchor ? { stageAnchor: generativeUi.stageAnchor } : {}),
        };
  const blocks = parseSafeMarkdown(text);
  const lastFenceUnclosed = Boolean(
    resolvedGenerativeUi?.mode === 'interactive'
    && resolvedGenerativeUi.isStreaming
    && isLastCodeFenceUnclosed(text),
  );
  return (
    <div className="markdownText wb-markdown-view" data-safe-markdown="">
      {renderBlocks(
        blocks,
        'md',
        highlightAnchor,
        { count: 0 },
        citationContext,
        cardAnchors,
        highlightedAnchorId,
        locale,
        resolvedGenerativeUi,
        lastFenceUnclosed,
      )}
    </div>
  );
}
