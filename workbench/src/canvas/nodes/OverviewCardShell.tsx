import type { ReactNode } from 'react';
import { Icon, type IconName } from '../icons.tsx';

export type OverviewAccentTone =
  | 'thought'
  | 'workflow'
  | 'draft'
  | 'note'
  | 'file'
  | 'link'
  | 'excerpt'
  | 'human'
  | 'prompt'
  | 'opportunity'
  | 'composed'
  | 'fold';

export type OverviewStatusTone =
  | 'done'
  | 'running'
  | 'waiting'
  | 'pending'
  | 'failed'
  | 'stale'
  | 'draft'
  | 'fixture'
  | 'cancelled'
  | 'none';

export interface OverviewCardShellProps {
  icon: IconName;
  tone: OverviewAccentTone;
  title: string;
  summary?: string | null;
  status?: OverviewStatusTone;
  statusLabel?: string;
  trailing?: ReactNode;
  children?: ReactNode;
}

/**
 * Shared overview-tier card structure:
 * - Header row: type-colored linear icon badge (+ bottom-right status dot) + max 2-line title
 * - Optional 1-line clamped summary (uses margin-bottom, zero bottom padding, to prevent line-2 bleed)
 * - Optional compact slot (e.g. lightweight chart thumbnail on CanvasComposedViewCard)
 */
export function OverviewCardShell({
  icon,
  tone,
  title,
  summary,
  status = 'none',
  statusLabel,
  trailing,
  children,
}: OverviewCardShellProps) {
  const hasSummary = typeof summary === 'string' && summary.trim().length > 0;
  const hasChildren = children !== undefined && children !== null && children !== false;

  return (
    <div
      className={`wb-overview-card drag-handle${hasSummary || hasChildren ? ' has-below' : ''}`}
      data-overview-card=""
      data-overview-tone={tone}
    >
      <div className="wb-overview-head">
        <span className="wb-overview-badge" data-overview-badge={tone} aria-hidden="true">
          <Icon name={icon} size={16} className="wb-overview-icon" />
          {status !== 'none' ? (
            <span
              className={`wb-overview-status-dot is-${status}`}
              data-overview-status={status}
              title={statusLabel}
            />
          ) : null}
        </span>
        <div className="wb-overview-title" data-overview-title="">
          {title}
        </div>
        {trailing}
      </div>
      {hasSummary ? (
        <div className="wb-overview-summary" data-overview-summary="">
          {summary}
        </div>
      ) : null}
      {children}
    </div>
  );
}
