// Phase 2A F4 selection → ledger handoff. These are read-only projections of
// ids the run record already holds. Nothing here creates a hypothesis, re-derives
// a revision, or fills a missing id.

import type { HypothesisDetail, HypothesisRevisionView } from '../hypothesis/ledger.ts';
import type { RunDetail } from './client.ts';

export interface RunLedgerHandoff {
  runToken: string;
  runId: string;
  hypothesisId: string;
  revision: number | null;
  selectionOrigin: string | null;
}

export type HandoffTarget =
  | { state: 'present'; revision: HypothesisRevisionView }
  | { state: 'missing'; revision: number }
  | { state: 'not_recorded' };

export type HandoffDecisionSource = 'search_selection' | 'demo' | 'not_recorded';

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function integer(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

/** The handoff a run detail offers, or null when it selected nothing. */
export function handoffFromRun(detail: RunDetail | null): RunLedgerHandoff | null {
  if (detail === null) return null;
  // A legacy or unreadable run has no canonical record; the catalog row may
  // still carry a stale pointer, so this must not open a ledger entry.
  if (detail.legacy || detail.invalid) return null;
  const selection = detail.record?.selection ?? null;
  const hypothesisId = text(selection?.selected_hypothesis_id)
    ?? detail.run.selected?.hypothesis_id
    ?? null;
  if (hypothesisId === null) return null;
  const revision = integer(selection?.selected_revision) ?? detail.run.selected?.revision ?? null;
  return {
    runToken: detail.run.token,
    runId: detail.run.run_id,
    hypothesisId,
    revision,
    selectionOrigin: detail.run.selection_origin,
  };
}

/** `H-1234 revision 2`; a missing revision is named as not recorded. */
export function revisionLabel(handoff: RunLedgerHandoff): string {
  return `${handoff.hypothesisId} revision ${handoff.revision ?? 'not_recorded'}`;
}

/** The ledger breadcrumb: the run id plus the selected revision. */
export function breadcrumbFor(handoff: RunLedgerHandoff): string {
  return `run ${handoff.runId} · ${revisionLabel(handoff)}`;
}

/** The ledger row for the handoff revision, or null when it is not readable. */
export function revisionInDetail(
  detail: HypothesisDetail | null,
  revision: number | null,
): HypothesisRevisionView | null {
  if (detail === null || revision === null) return null;
  return (detail.revisions ?? []).find((item) => item.revision === revision) ?? null;
}

/**
 * Resolve the handoff against a ledger detail. An unrecorded revision is its own
 * state: the run never named an entry, which is not the same as an entry that
 * can no longer be read.
 */
export function handoffTarget(
  handoff: RunLedgerHandoff,
  detail: HypothesisDetail | null,
): HandoffTarget {
  if (handoff.revision === null) return { state: 'not_recorded' };
  const revision = revisionInDetail(detail, handoff.revision);
  return revision === null
    ? { state: 'missing', revision: handoff.revision }
    : { state: 'present', revision };
}

/**
 * The notice shown instead of a detail. A run whose revision is no longer
 * readable says the entry is missing; a run that recorded no revision says so
 * and still names the hypothesis.
 */
export function handoffNotice(handoff: RunLedgerHandoff, target: HandoffTarget): string {
  if (target.state === 'not_recorded') {
    return `source run exists, selected revision not_recorded · ${revisionLabel(handoff)}`;
  }
  return `source run exists, ledger entry missing · ${revisionLabel(handoff)}`;
}

/** The decision vocabulary the handoff may render; nothing is inferred. */
export function decisionSourceFor(handoff: RunLedgerHandoff): HandoffDecisionSource {
  if (handoff.selectionOrigin === 'live' || handoff.selectionOrigin === 'stub') {
    return 'search_selection';
  }
  if (handoff.selectionOrigin === 'demo') return 'demo';
  return 'not_recorded';
}

/** The host bridge reports a missing hypothesis as HYPOTHESIS_NOT_FOUND. */
export function isMissingHypothesisError(message: string | null): boolean {
  return message !== null && /HYPOTHESIS_NOT_FOUND/.test(message);
}
