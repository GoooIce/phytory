import type { ReactNode } from 'react';
import { absenceFor, type AbsenceCause } from '../lib/evidence/absence.ts';
import { Icon } from '../canvas/icons.tsx';

/**
 * The one absence surface. The machine word stays visible, the plain reading
 * follows it, the owner says who would produce the missing thing, and a failed
 * read offers a retry instead of looking like an empty result.
 */
export function AbsenceNote({
  cause,
  subject,
  owner,
  onRetry,
  children,
}: {
  cause: AbsenceCause;
  subject?: string;
  owner?: string;
  onRetry?: () => void;
  children?: ReactNode;
}) {
  const view = absenceFor(cause, { ...(subject === undefined ? {} : { subject }), ...(owner === undefined ? {} : { owner }) });
  return (
    <div
      className={`wb-absence wb-absence--${cause}`}
      data-absence-cause={cause}
      data-absence-word={view.word}
      data-absence-can-continue={view.canContinue ? 'true' : 'false'}
      role={cause === 'api_error' ? 'alert' : 'status'}
    >
      <span className="wb-absence-word">{view.word}</span>
      <p className="wb-absence-line">{view.line}</p>
      <span className="wb-absence-owner">归属：{view.owner}</span>
      {children === undefined ? null : <div className="wb-absence-actions">{children}</div>}
      {onRetry === undefined || !view.retryable ? null : (
        <button type="button" className="wb-toolbar-btn" onClick={onRetry} data-absence-retry="">
          <Icon name="refresh" />重试
        </button>
      )}
    </div>
  );
}
