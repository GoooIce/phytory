// Ticket 14: the same-panel holdout group and the independent-line design,
// shown apart.
//
// The top block is the `holdout_replication` run: a split of the discovery
// panel's own materials, labelled `same-panel split` (kinship) or one of the
// material-structure-unsure fallbacks (hash, parity). The bottom block is the
// Stage 1 72-line design, labelled `independent lines`, with the design facts
// from the pre-registration and the status `not_run` — the wet lab has not run.
// The two blocks are never merged: Stage 1 is not evidence and not a number in
// the hypothesis chain. Both n and the split policy are always visible, and an
// absent value stays `not_recorded`. The panel writes nothing: no button, no
// link, no fetch, no filesystem path.

import type { HypothesisDetail } from '../../lib/hypothesis/ledger.ts';
import { holdoutFacts, holdoutLabel, type HoldoutFacts } from '../../lib/hypothesis/holdout.ts';

function labelClass(facts: HoldoutFacts): string {
  const classes = ['wb-hold-label'];
  if (facts.shape === 'hatched') classes.push('is-hatched');
  if (facts.shape === 'hollow') classes.push('is-hollow');
  if (facts.muted) classes.push('is-muted');
  return classes.join(' ');
}

export function HoldoutPanel({ detail }: { detail: HypothesisDetail }) {
  const facts = holdoutFacts(detail);
  const stage1 = facts.stage1;
  return (
    <details className="wb-hyp-section" open data-hypothesis-section="holdout">
      <summary>holdout · same-panel split 与 independent lines（分开展示）</summary>
      <div className="wb-hyp-section-body" tabIndex={0} aria-label="holdout 内容">
        <div className="wb-hold">

          {/* Group 1: the holdout run never leaves the discovery panel. */}
          <div
            className="wb-hold-group"
            data-holdout-panel=""
            data-holdout-kind={facts.kind}
            data-holdout-policy={facts.policy}
          >
            <div className="wb-hold-head">
              <span
                className={labelClass(facts)}
                data-holdout-label={facts.label}
                data-shape={facts.shape}
              >
                {holdoutLabel(facts)}
              </span>
              <span className="wb-hold-key">holdout_replication · 同一批材料内再分</span>
            </div>
            <p className="wb-hold-note" data-holdout-note="">{facts.note}</p>
            <div className="wb-hold-ns">
              <span className="wb-hold-n" data-holdout-discovery-n={facts.discoveryNText}>
                discovery n {facts.discoveryNText}
              </span>
              <span className="wb-hold-n" data-holdout-holdout-n={facts.holdoutNText}>
                holdout n {facts.holdoutNText}
              </span>
              <span className="wb-hold-policy" data-holdout-policy-text="">{facts.policyText}</span>
            </div>
            {facts.warning === null ? null : (
              <div className="wb-hold-warn" role="note" data-holdout-warning="">{facts.warning}</div>
            )}
            {facts.runNote === null ? null : (
              <p className="wb-hold-note" data-holdout-run-note="">{facts.runNote}</p>
            )}
            {/* Discovery and holdout each keep their own n and CI. */}
            <div className="wb-hold-estimates" data-holdout-estimates="">
              {facts.estimates.map((row) => (
                <div
                  className="wb-hold-estimate"
                  key={row.key}
                  data-holdout-estimate={row.key}
                  data-holdout-estimate-n={row.n === null ? 'not_recorded' : String(row.n)}
                >
                  {row.text}
                </div>
              ))}
            </div>
            {facts.compareNote === null ? null : (
              <p className="wb-hold-note" data-holdout-compare-note="">{facts.compareNote}</p>
            )}
          </div>

          {/* Group 2: the Stage 1 design, visually separate and not evidence. */}
          <div
            className="wb-hold-stage1"
            data-holdout-stage1=""
            data-holdout-stage1-label={stage1.label}
            data-holdout-stage1-status={stage1.status}
            data-holdout-stage1-lines={String(stage1.lines)}
            data-holdout-stage1-min={String(stage1.minLines)}
            data-holdout-stage1-power={String(stage1.power)}
          >
            <div className="wb-hold-head">
              <span className="wb-hold-stage1-label" data-holdout-stage1-label-text="">
                {stage1.labelZh} · {stage1.label}
              </span>
              <span className="wb-hold-state" data-holdout-stage1-status-text="">{stage1.statusText}</span>
            </div>
            <p className="wb-hold-note" data-holdout-stage1-note="">{stage1.note}</p>
            <p className="wb-hold-note" data-holdout-stage1-cycle-note="">{stage1.cycleNote}</p>
            <p className="wb-hold-key" data-holdout-stage1-source="">source · {stage1.source}</p>
          </div>
        </div>
      </div>
    </details>
  );
}
