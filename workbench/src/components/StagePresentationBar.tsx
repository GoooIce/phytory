import type { ReactNode, Ref } from 'react';
import type { WorkbenchLocale } from '../lib/settings.ts';

export interface StagePresentationBarProps {
  variant?: 'stage';
  title: string;
  notice?: string | null;
  locale: WorkbenchLocale;
  onExit: () => void;
  exitButtonRef?: Ref<HTMLButtonElement>;
  extraActions?: ReactNode;
}

/**
 * Presentation Mode top control bar for Workspace Report Stage (Session Mode, ADR-0022).
 * Rendered as a sibling above the isolated panel body so toggling Presentation Mode never
 * remounts the sandboxed iframe or WebGL context.
 */
export function StagePresentationBar({
  title,
  notice,
  locale,
  onExit,
  exitButtonRef,
  extraActions,
}: StagePresentationBarProps) {
  const isEn = locale === 'en';
  const defaultNotice = isEn
    ? 'Presentation Mode · For demonstration reference only'
    : '演示态 · 仅供展示参考';
  const resolvedNotice = notice || defaultNotice;
  const ariaLabel = isEn ? 'Presentation mode controls' : '演示态控制条';
  const exitLabel = isEn ? 'Exit Presentation Mode (Esc)' : '退出演示态 (Esc)';

  return (
    <div
      className="wb-stage-presentation-bar"
      role="toolbar"
      aria-label={ariaLabel}
      data-stage-presentation-bar=""
    >
      <div className="wb-stage-presentation-identity">
        <h2
          className="wb-stage-presentation-title"
          data-stage-presentation-title=""
        >
          {title}
        </h2>
        <span
          className="wb-stage-presentation-notice"
          data-stage-presentation-notice=""
        >
          {resolvedNotice}
        </span>
      </div>
      <div className="wb-stage-presentation-actions">
        {extraActions}
        <button
          ref={exitButtonRef}
          type="button"
          className="wb-toolbar-btn wb-stage-presentation-exit-btn"
          data-stage-presentation-exit=""
          onClick={onExit}
        >
          {exitLabel}
        </button>
      </div>
    </div>
  );
}
