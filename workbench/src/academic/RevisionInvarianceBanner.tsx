/**
 * ADR 0038 (Phase 2) — Automatic post-revision fact-invariance diff banner.
 *
 * Renders at the top of revision cards and the right drawer `content` tab when
 * `node.data.revisionInvarianceCheck` is present:
 * - `ok === false`: high-visibility warning bar detailing altered numbers, DOIs,
 *   and `verdict`/`claim_level`/`export_tier` changes, with an explicit manual
 *   acknowledgement button persisted strictly in canvas node JSON.
 * - `ok === true`: concise pass pill.
 */
import { useMemo } from 'react';
import { useWorkbench } from '../store.ts';
import { parseRevisionInvarianceCheck } from '../lib/academic/revision-invariance.ts';
import {
  formatRevisionInvarianceSummary,
  getAcademicSpecialtyCopy,
} from '../lib/canvas-specialty-i18n.ts';
import type { AcademicCardVariant } from './LiteratureAuditCard.tsx';

export function RevisionInvarianceBanner({
  nodeId,
  check,
  variant = 'compact',
  readOnly: readOnlyProp,
}: {
  nodeId: string;
  check: unknown;
  variant?: AcademicCardVariant;
  readOnly?: boolean;
}) {
  const locale = useWorkbench(state => state.locale);
  const copy = getAcademicSpecialtyCopy(locale).invariance;
  const parsed = useMemo(() => parseRevisionInvarianceCheck(check), [check]);
  const storeReadOnly = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
  const archived = useWorkbench(state => Boolean(state.nodes.find(n => n.id === nodeId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeReadOnly || archived);
  const notify = useWorkbench(state => state.notify);

  if (!parsed) return null;

  if (parsed.ok) {
    return (
      <div
        className={`wb-inv-banner wb-inv-banner--ok wb-inv-banner--${variant} nodrag nopan`}
        data-revision-invariance-banner="ok"
        role="status"
        onClick={event => event.stopPropagation()}
      >
        <span className="wb-inv-badge wb-inv-badge--ok">{copy.okBadge}</span>
        <span className="wb-inv-text">{copy.okText}</span>
      </div>
    );
  }

  const acknowledged = parsed.acknowledged === true;
  const compact = variant === 'compact';

  const handleAcknowledge = () => {
    if (readOnly || acknowledged) return;
    useWorkbench.getState().updateNodeData(nodeId, {
      revisionInvarianceCheck: {
        ...parsed,
        acknowledged: true,
      },
    });
    notify('success', copy.ackNotify);
  };

  return (
    <section
      className={`wb-inv-banner wb-inv-banner--diff wb-inv-banner--${variant}${acknowledged ? ' is-ack' : ''} nodrag nopan`}
      data-revision-invariance-banner="diff"
      data-revision-invariance-ack={acknowledged ? 'true' : 'false'}
      role="alert"
      onClick={event => event.stopPropagation()}
    >
      <div className="wb-inv-head">
        <span className={`wb-inv-badge ${acknowledged ? 'wb-inv-badge--ack' : 'wb-inv-badge--diff'}`}>
          {acknowledged ? copy.ackBadge : copy.diffBadge}
        </span>
        <span className="wb-inv-summary">{formatRevisionInvarianceSummary(parsed, locale)}</span>
      </div>

      <div className="wb-inv-details">
        {parsed.changedAuditFields.length > 0 ? (
          <div className="wb-inv-group" data-inv-audit-diffs="">
            <strong>{copy.auditFieldsHeading}</strong>
            <ul className="wb-inv-list">
              {parsed.changedAuditFields.map(diff => (
                <li key={diff.field}>
                  <code>{diff.field}</code>: <code>{diff.before ?? copy.valueNone}</code> → <code>{diff.after ?? copy.valueRemoved}</code>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {parsed.changedDois.length > 0 ? (
          <div className="wb-inv-group" data-inv-doi-diffs="">
            <strong>{copy.doiHeading}</strong>
            <ul className="wb-inv-list">
              {parsed.changedDois.slice(0, compact ? 4 : 20).map(diff => (
                <li key={`${diff.status}:${diff.doi}`}>
                  <span className={`wb-inv-op is-${diff.status}`}>{diff.status === 'added' ? '+' : '−'}</span>{' '}
                  <code>{diff.doi}</code>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {parsed.changedNumbers.length > 0 ? (
          <div className="wb-inv-group" data-inv-number-diffs="">
            <strong>{copy.numbersHeading}</strong>
            <div className="wb-inv-token-chips">
              {parsed.changedNumbers.slice(0, compact ? 6 : 30).map(diff => (
                <span key={diff.token} className="wb-inv-token-chip">
                  <code>{diff.token}</code> ({diff.beforeCount}→{diff.afterCount})
                </span>
              ))}
              {compact && parsed.changedNumbers.length > 6 ? (
                <span className="wb-inv-more">{copy.moreCount(parsed.changedNumbers.length - 6)}</span>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      <div className="wb-inv-actions">
        <button
          type="button"
          className={`wb-toolbar-btn${acknowledged ? '' : ' wb-toolbar-btn--danger'}`}
          data-revision-invariance-ack-btn=""
          disabled={readOnly || acknowledged}
          onClick={event => {
            event.stopPropagation();
            handleAcknowledge();
          }}
        >
          {copy.ackBtn}
        </button>
      </div>
    </section>
  );
}
