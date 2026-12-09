import type { ReactNode, Ref } from 'react';
import type { WorkbenchLocale } from '../lib/settings.ts';

export interface StagePresentationBarProps {
  variant: 'stage' | 'ledger';
  title: string;
  notice?: string | null;
  locale: WorkbenchLocale;
  onExit: () => void;
  exitButtonRef?: Ref<HTMLButtonElement>;
  extraActions?: ReactNode;
}

/**
 * Shared Presentation Mode top control bar for both Workspace Report Stage (Session Mode)
 * and Extension Panel (ledger route) contexts (ADR-0022).
 * Rendered as a sibling above the isolated panel body so toggling Presentation Mode never
 * remounts the sandboxed iframe or WebGL context.
 */
export function StagePresentationBar({
  variant,
  title,
  notice,
  locale,
  onExit,
  exitButtonRef,
  extraActions,
}: StagePresentationBarProps) {
  const isEn = locale === 'en';
  const isLedger = variant === 'ledger';
  const defaultNotice = isLedger
    ? (isEn ? 'Presentation Mode · Structural view only' : '演示态 · 仅用于结构展示')
    : (isEn ? 'Presentation Mode · For demonstration reference only' : '演示态 · 仅供展示参考');
  const resolvedNotice = notice || defaultNotice;
  const ariaLabel = isLedger
    ? (isEn ? 'Extension panel presentation controls' : '扩展面板演示态控制条')
    : (isEn ? 'Presentation mode controls' : '演示态控制条');
  const exitLabel = isLedger
    ? (isEn ? 'Exit full view (Esc)' : '退出全幅演示 (Esc)')
    : (isEn ? 'Exit Presentation Mode (Esc)' : '退出演示态 (Esc)');

  return (
    <div
      className={isLedger ? 'wb-stage-presentation-bar wb-ledger-presentation-bar' : 'wb-stage-presentation-bar'}
      role="toolbar"
      aria-label={ariaLabel}
      data-stage-presentation-bar={isLedger ? undefined : ''}
      data-ledger-presentation-bar={isLedger ? '' : undefined}
    >
      <div className="wb-stage-presentation-identity">
        <h2
          className="wb-stage-presentation-title"
          data-stage-presentation-title={isLedger ? undefined : ''}
          data-ledger-presentation-title={isLedger ? '' : undefined}
        >
          {title}
        </h2>
        <span
          className="wb-stage-presentation-notice"
          data-stage-presentation-notice={isLedger ? undefined : ''}
          data-ledger-presentation-notice={isLedger ? '' : undefined}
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
          data-stage-presentation-exit={isLedger ? undefined : ''}
          data-ledger-presentation-exit={isLedger ? '' : undefined}
          onClick={onExit}
        >
          {exitLabel}
        </button>
      </div>
    </div>
  );
}
