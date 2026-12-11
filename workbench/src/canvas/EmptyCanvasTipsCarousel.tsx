import { useState } from 'react';
import {
  EMPTY_CANVAS_TIPS_INITIAL_INDEX,
  getEmptyCanvasTips,
  selectEmptyCanvasTip,
  stepEmptyCanvasTip,
  type EmptyCanvasTip,
} from '../lib/empty-canvas-tips.ts';
import { getCanvasCopy } from '../lib/canvas-i18n.ts';
import { useWorkbench } from '../store.ts';
import { Icon } from './icons.tsx';

export interface EmptyCanvasTipsCarouselProps {
  /** Optional controlled index (primarily for deterministic SSR/testing). */
  activeIndex?: number;
  onChangeIndex?: (nextIndex: number) => void;
  onDraftTip: (tip: EmptyCanvasTip) => void;
}

/** Low-contrast, manual-only carousel surfacing task-oriented entry points on an empty editable canvas. */
export function EmptyCanvasTipsCarousel({
  activeIndex: controlledIndex,
  onChangeIndex,
  onDraftTip,
}: EmptyCanvasTipsCarouselProps) {
  const locale = useWorkbench((state) => state.locale);
  const copy = getCanvasCopy(locale);
  const tips = getEmptyCanvasTips(locale);
  const [internalIndex, setInternalIndex] = useState<number>(EMPTY_CANVAS_TIPS_INITIAL_INDEX);
  const safeIndex = selectEmptyCanvasTip(controlledIndex ?? internalIndex);
  const tip = tips[safeIndex] ?? tips[EMPTY_CANVAS_TIPS_INITIAL_INDEX];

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
      aria-label={copy.empty.tipsRegionAria}
      data-empty-canvas-tips=""
    >
      <div className="flex items-center justify-between gap-3">
        <span className="text-[12px] font-medium text-ink-muted">{copy.empty.tipsHeader}</span>
        <div className="inline-flex items-center gap-1.5" role="group" aria-label={copy.empty.tipsSwitchGroupAria}>
          <button
            type="button"
            data-empty-tip-prev=""
            aria-label={copy.empty.tipsPrev}
            title={copy.empty.tipsPrev}
            onClick={() => commitIndex(stepEmptyCanvasTip(safeIndex, -1))}
            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface text-[13px] font-medium text-ink-muted transition-colors duration-150 motion-reduce:transition-none hover:border-line-strong hover:bg-wash hover:text-ink active:translate-y-px focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-botanical"
          >
            ‹
          </button>
          <span
            data-empty-tip-counter=""
            className="min-w-[34px] text-center font-mono text-[12px] tabular-nums text-ink-muted"
          >
            {safeIndex + 1} / {tips.length}
          </span>
          <button
            type="button"
            data-empty-tip-next=""
            aria-label={copy.empty.tipsNext}
            title={copy.empty.tipsNext}
            onClick={() => commitIndex(stepEmptyCanvasTip(safeIndex, 1))}
            className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface text-[13px] font-medium text-ink-muted transition-colors duration-150 motion-reduce:transition-none hover:border-line-strong hover:bg-wash hover:text-ink active:translate-y-px focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-botanical"
          >
            ›
          </button>
        </div>
      </div>

      <div className="mt-2.5">
        <p
          data-empty-tip-headline=""
          className="m-0 text-[13.5px] font-semibold leading-[1.45] text-ink [text-wrap:pretty]"
        >
          {tip.headline}
        </p>
        <p
          data-empty-tip-description=""
          className="mt-1.5 mb-0 text-[12.5px] leading-[1.55] text-ink-muted [text-wrap:pretty]"
        >
          {tip.description}
        </p>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5">
        <div className="inline-flex items-center gap-2">
          <div className="inline-flex items-center gap-0.5" role="group" aria-label={copy.empty.tipsSelectGroupAria}>
            {tips.map((item, idx) => {
              const isActive = idx === safeIndex;
              return (
                <button
                  key={item.skill}
                  type="button"
                  data-empty-tip-dot={idx}
                  aria-label={copy.empty.tipsDotAria(idx, item.headline)}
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
          <code
            data-empty-tip-command=""
            className="inline-flex items-center rounded-[var(--radius-control)] border border-line bg-wash px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink-muted"
          >
            {tip.command}
          </code>
        </div>

        <button
          type="button"
          className="wb-toolbar-btn"
          data-empty-tip-draft={tip.skill}
          aria-label={`${tip.actionLabel} ${tip.command}`}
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

/** Empty canvas overlay preserving free-exploration actions above a subtle manual starter carousel. */
export function CanvasEmptyOverlay({
  readOnly,
  activeTipIndex,
  onNewThought,
  onNewNote,
  onImport,
  onOpenTutorial,
  onDraftTip,
}: CanvasEmptyOverlayProps) {
  const locale = useWorkbench((state) => state.locale);
  const copy = getCanvasCopy(locale);

  return (
    <div className="wb-canvas-empty wb-canvas-empty--proto" data-workbench-empty="">
      {readOnly ? (
        <div className="wb-canvas-empty-card"><p>{copy.empty.readOnlyEmpty}</p></div>
      ) : (
        <div className="wb-empty-hub nodrag nopan">
          <div className="wb-empty-hub-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-workbench-empty-research=""
              onClick={onNewThought}
            >
              <Icon name="spark" /><span>{copy.empty.newThought}</span>
            </button>
            <button type="button" className="wb-toolbar-btn" onClick={onNewNote}>
              <Icon name="sticky" /><span>{copy.empty.newNote}</span>
            </button>
            <button type="button" className="wb-toolbar-btn" onClick={onImport}>
              <Icon name="paperclip" /><span>{copy.empty.addSources}</span>
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              data-workbench-empty-tutorial=""
              onClick={onOpenTutorial}
            >
              <Icon name="book" /><span>{copy.empty.tutorial}</span>
            </button>
          </div>
          <div className="h-px w-full bg-line" aria-hidden="true" />
          <EmptyCanvasTipsCarousel activeIndex={activeTipIndex} onDraftTip={onDraftTip} />
          <p className="wb-empty-hub-hint">{copy.empty.hint}</p>
        </div>
      )}
    </div>
  );
}
