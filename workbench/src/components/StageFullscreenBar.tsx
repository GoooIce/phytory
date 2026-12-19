import type { Ref } from 'react';
import type { WorkbenchLocale } from '../lib/settings.ts';

export interface StageFullscreenBarProps {
  title: string;
  locale: WorkbenchLocale;
  onExit: () => void;
  exitButtonRef?: Ref<HTMLButtonElement>;
}

/**
 * Minimal top exit strip for Exploration Stage single-card Fullscreen View (ADR-0039).
 * Renders only the view title and Exit Fullscreen (Esc) button with zero disclaimer pills
 * or export controls. Mounted as a sibling above the panel body so entering/exiting
 * fullscreen never remounts sandboxed iframes or WebGL contexts.
 */
export function StageFullscreenBar({
  title,
  locale,
  onExit,
  exitButtonRef,
}: StageFullscreenBarProps) {
  const isEn = locale === 'en';
  const ariaLabel = isEn ? 'Fullscreen view controls' : '全屏查看控制条';
  const exitLabel = isEn ? 'Exit Fullscreen (Esc)' : '退出全屏 (Esc)';

  return (
    <div
      className="wb-stage-fullscreen-bar"
      role="toolbar"
      aria-label={ariaLabel}
      data-stage-fullscreen-bar=""
    >
      <div className="wb-stage-fullscreen-identity">
        <h2
          className="wb-stage-fullscreen-title"
          data-stage-fullscreen-title=""
        >
          {title}
        </h2>
      </div>
      <div className="wb-stage-fullscreen-actions">
        <button
          ref={exitButtonRef}
          type="button"
          className="wb-toolbar-btn wb-stage-fullscreen-exit-btn"
          data-stage-fullscreen-exit=""
          onClick={onExit}
        >
          {exitLabel}
        </button>
      </div>
    </div>
  );
}
