import { useState } from 'react';
import {
  EMPTY_CANVAS_TIPS,
  EMPTY_CANVAS_TIPS_INITIAL_INDEX,
  selectEmptyCanvasTip,
  stepEmptyCanvasTip,
  type EmptyCanvasTip,
} from '../lib/empty-canvas-tips.ts';
import { Icon } from './icons.tsx';

export interface EmptyCanvasTipsCarouselProps {
  /** Optional controlled index (primarily for deterministic SSR/testing). */
  activeIndex?: number;
  onChangeIndex?: (nextIndex: number) => void;
  onDraftTip: (tip: EmptyCanvasTip) => void;
}

/** Low-contrast, manual-only carousel surfacing the 4 upstream methodology entry points on an empty editable canvas. */
export function EmptyCanvasTipsCarousel({
  activeIndex: controlledIndex,
  onChangeIndex,
  onDraftTip,
}: EmptyCanvasTipsCarouselProps) {
  const [internalIndex, setInternalIndex] = useState<number>(EMPTY_CANVAS_TIPS_INITIAL_INDEX);
  const safeIndex = selectEmptyCanvasTip(controlledIndex ?? internalIndex);
  const tip = EMPTY_CANVAS_TIPS[safeIndex] ?? EMPTY_CANVAS_TIPS[EMPTY_CANVAS_TIPS_INITIAL_INDEX];

  const commitIndex = (nextIndex: number) => {
    const normalized = selectEmptyCanvasTip(nextIndex);
    if (controlledIndex === undefined) {
      setInternalIndex(normalized);
    }
    onChangeIndex?.(normalized);
  };

  return (
    <section
      className="w-full rounded-[var(--radius-card)] border border-line bg-paper px-4 py-3.5 text-left"
      aria-label="每日提示：上游方法论入口"
      data-empty-canvas-tips=""
    >
      <div className="flex items-center justify-between gap-3">
        <span className="text-[12px] font-medium text-ink-muted">每日提示 · 上游方法论入口</span>
        <div className="inline-flex items-center gap-1.5" role="group" aria-label="切换提示">
          <button
            type="button"
            data-empty-tip-prev=""
            aria-label="上一条提示"
            title="上一条提示"
            onClick={() => commitIndex(stepEmptyCanvasTip(safeIndex, -1))}
            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface text-[13px] font-medium text-ink-muted transition-colors duration-150 motion-reduce:transition-none hover:border-line-strong hover:bg-wash hover:text-ink active:translate-y-px focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-botanical"
          >
            ‹
          </button>
          <span
            data-empty-tip-counter=""
            className="min-w-[34px] text-center font-mono text-[12px] tabular-nums text-ink-muted"
          >
            {safeIndex + 1} / {EMPTY_CANVAS_TIPS.length}
          </span>
          <button
            type="button"
            data-empty-tip-next=""
            aria-label="下一条提示"
            title="下一条提示"
            onClick={() => commitIndex(stepEmptyCanvasTip(safeIndex, 1))}
            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface text-[13px] font-medium text-ink-muted transition-colors duration-150 motion-reduce:transition-none hover:border-line-strong hover:bg-wash hover:text-ink active:translate-y-px focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-botanical"
          >
            ›
          </button>
        </div>
      </div>

      <div className="mt-2.5">
        <code
          data-empty-tip-command=""
          className="inline-flex items-center rounded-[var(--radius-control)] border border-botanical-line bg-botanical-tint px-2 py-0.5 font-mono text-[12px] font-semibold text-botanical"
        >
          {tip.command}
        </code>
        <p data-empty-tip-description="" className="mt-2 mb-0 text-[13px] leading-[1.55] text-ink">
          {tip.description}
        </p>
      </div>

      <div className="mt-3 flex items-center justify-between gap-3">
        <div className="inline-flex items-center gap-0.5" role="group" aria-label="选择提示条目">
          {EMPTY_CANVAS_TIPS.map((item, idx) => {
            const isActive = idx === safeIndex;
            return (
              <button
                key={item.skill}
                type="button"
                data-empty-tip-dot={idx}
                aria-label={`第 ${idx + 1} 条：${item.command}`}
                aria-pressed={isActive}
                onClick={() => commitIndex(selectEmptyCanvasTip(idx))}
                className="inline-flex h-6 w-6 min-h-6 min-w-6 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 transition-transform duration-150 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-botanical"
              >
                <span
                  aria-hidden="true"
                  className={`block h-1.5 w-1.5 rounded-full transition-colors duration-150 motion-reduce:transition-none ${
                    isActive ? 'bg-botanical' : 'bg-line-strong hover:bg-ink-faint'
                  }`}
                />
              </button>
            );
          })}
        </div>

        <button
          type="button"
          className="wb-toolbar-btn"
          data-empty-tip-draft={tip.skill}
          aria-label={tip.actionLabel}
          onClick={() => onDraftTip(tip)}
        >
          <span>{tip.actionLabel}</span>
          <span aria-hidden="true">→</span>
        </button>
      </div>
    </section>
  );
}

export interface CanvasEmptyOverlayProps {
  readOnly: boolean;
  activeTipIndex?: number;
  onNewThought: () => void;
  onNewNote: () => void;
  onImport: () => void;
  onOpenTutorial: () => void;
  onDraftTip: (tip: EmptyCanvasTip) => void;
}

/** Empty canvas overlay preserving free-exploration actions above a subtle manual methodology tip carousel. */
export function CanvasEmptyOverlay({
  readOnly,
  activeTipIndex,
  onNewThought,
  onNewNote,
  onImport,
  onOpenTutorial,
  onDraftTip,
}: CanvasEmptyOverlayProps) {
  return (
    <div className="wb-canvas-empty wb-canvas-empty--proto" data-workbench-empty="">
      {readOnly ? (
        <div className="wb-canvas-empty-card"><p>这个画布没有节点。</p></div>
      ) : (
        <div className="wb-empty-hub nodrag nopan">
          <div className="wb-empty-hub-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-workbench-empty-research=""
              onClick={onNewThought}
            >
              <Icon name="spark" /><span>新建对话节点</span>
            </button>
            <button type="button" className="wb-toolbar-btn" onClick={onNewNote}>
              <Icon name="sticky" /><span>新建便签</span>
            </button>
            <button type="button" className="wb-toolbar-btn" onClick={onImport}>
              <Icon name="paperclip" /><span>导入文件 / 文件夹</span>
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              data-workbench-empty-tutorial=""
              onClick={onOpenTutorial}
            >
              <Icon name="book" /><span>使用教程</span>
            </button>
          </div>
          <div className="h-px w-full bg-line" aria-hidden="true" />
          <EmptyCanvasTipsCarousel activeIndex={activeTipIndex} onDraftTip={onDraftTip} />
          <p className="wb-empty-hub-hint">右键空白处可随时新建节点，也可直接将本地文件拖放到画布中</p>
        </div>
      )}
    </div>
  );
}
