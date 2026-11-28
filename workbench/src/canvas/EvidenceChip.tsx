import type { KeyboardEvent, MouseEvent } from 'react';
import type { WorkbenchEvidence } from '../lib/model.ts';
import { evidenceKindLabel, statusTitle } from './node-meta.ts';

/** The canvas's evidence entry point. It is actionable: opening it selects
 *  the node, asks the canvas for a work-tier camera and re-opens the
 *  inspector, so one click reaches the specimen instead of only selecting a
 *  card. */
export function EvidenceChip({
  evidence,
  compact = false,
  onOpen,
}: {
  evidence: WorkbenchEvidence;
  compact?: boolean;
  onOpen?: () => void;
}) {
  const className = `wb-evidence-chip${compact ? ' wb-evidence-chip--compact' : ''}${onOpen ? ' is-actionable nodrag' : ''}`;
  const attributes = {
    'data-evidence-chip': '',
    'data-evidence-kind': evidence.kind ?? 'unknown',
    'data-evidence-validation': evidence.validation ?? 'none',
    'data-evidence-fixture': evidence.fixture ? 'true' : 'false',
    'data-evidence-staleness': evidence.staleness ?? 'unknown',
    title: statusTitle(evidence.validation, evidence.fixture, evidence.staleness),
  } as const;
  const body = (
    <>
      <span className="wb-evidence-dot" aria-hidden="true" />
      <span className="wb-evidence-label">{evidenceKindLabel(evidence.kind)}</span>
      {evidence.fixture ? <span className="wb-evidence-fixture">fixture</span> : null}
      {evidence.staleness === 'stale' ? <span className="wb-evidence-stale">stale</span> : null}
    </>
  );
  if (!onOpen) {
    return <span className={className} {...attributes}>{body}</span>;
  }
  const open = (event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onOpen();
  };
  return (
    <button
      type="button"
      className={className}
      {...attributes}
      data-evidence-open=""
      aria-label={`打开证据：${evidenceKindLabel(evidence.kind)}`}
      onClick={open}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        open(event);
      }}
    >
      {body}
    </button>
  );
}
