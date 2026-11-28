// Ticket 03: the read-only evidence status strip.
//
// It puts raw p and `q not_recorded` on one line, leads with analysis n, keeps
// the n_eff drop, the CI lower bound, marginal/partial each with its own n,
// the negative-control K/mean/max and the p_emp resolution floor, and the
// fixed candidate-mediator caveat. It renders whatever the payload records and
// writes nothing: no registry change, no score, no relabelled verdict.

import type { HypothesisDetail } from '../../lib/hypothesis/ledger.ts';
import { scientificReading, type ScientificReadingOptions, type StripTask } from '../../lib/hypothesis/facts.ts';
import { StatusPill } from './PairLedgerList.tsx';

function taskClass(task: StripTask): string {
  const classes = ['wb-strip-task'];
  if (task.shape === 'hatched') classes.push('is-hatched');
  if (task.hollow) classes.push('is-hollow');
  return classes.join(' ');
}

export interface EvidenceStatusStripProps extends ScientificReadingOptions {
  detail: HypothesisDetail;
}

/** Parent places this before secondary details; copy/download/print consume
 * scientificReading(detail, theSameOptions).text. No fetch or state write. */
export function EvidenceStatusStrip({ detail, ...options }: EvidenceStatusStripProps) {
  const reading = scientificReading(detail, options);
  const strip = reading.strip;
  return (
    <section className="wb-hyp-section" data-hypothesis-section="evidence-strip" aria-label="科学阅读与证据状态">
      <h3>科学阅读 · 所选 revision 的记录与限制</h3>
      <div className="wb-hyp-section-body" tabIndex={0} aria-label="证据状态条内容">
        <div data-scientific-reading="" data-reading-revision={reading.revision ?? 'not_recorded'} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <p data-reading-scope=""><strong>{reading.scopeText}</strong></p>
          <p data-reading-status="">{reading.statusText}</p>
          <div data-reading-coverage="">
            {reading.coverage.map((row) => (
              <p key={row.kind} data-condition-coverage={row.kind} data-coverage-state={row.state}>{row.text}</p>
            ))}
          </div>
          <p data-reading-identity="">{reading.identityText}</p>
          <div data-reading-tasks="">
            {reading.tasks.map((task) => (
              <p key={task.key} data-scientific-task={task.taskType}>{task.text}</p>
            ))}
          </div>
          <div data-reading-limitations="">
            {reading.limitations.map((line) => <p key={line}>{line}</p>)}
          </div>
        </div>
        <div className="wb-strip" data-evidence-strip="">

          {/* Analysis n leads; the >2x n drop is never omitted. */}
          <div className="wb-strip-row" data-strip-n="" data-n-drop={strip.n.drop ? 'true' : 'false'}>
            <span className="wb-strip-key">n</span>
            <span className="wb-strip-value" data-strip-n-value="">{strip.n.text}</span>
            {strip.n.dropText === null ? null : (
              <span className="wb-strip-drop" data-strip-n-drop="">{strip.n.dropText}</span>
            )}
          </div>

          {/* Raw p and `q not_recorded` share one line, same size. */}
          <div className="wb-strip-row" data-strip-q="" data-q-status={strip.q.status}>
            <span className="wb-strip-key">p / q</span>
            <span className="wb-strip-value" data-strip-q-value="">{strip.q.text}</span>
            {strip.q.status === 'recorded' ? null : (
              <span className="wb-strip-note" data-strip-q-note="">此 run 的校正家族（BH）q 未记录；不推断是否执行过校正。</span>
            )}
          </div>

          <div className="wb-strip-row" data-strip-ci="">
            <span className="wb-strip-key">CI</span>
            <span className="wb-strip-value">{strip.ci.text}</span>
          </div>

          {/* The registry status, with its q limit in the word itself. */}
          <div
            className="wb-strip-row"
            data-strip-status={strip.status.value}
            data-strip-status-limited={strip.status.limited ? 'true' : 'false'}
          >
            <span className="wb-strip-key">registry status</span>
            <StatusPill
              status={strip.status.value}
              qStatus={strip.status.qStatus}
            />
            <span className="wb-strip-note">标签不是改判；registry status 未改变。</span>
          </div>

          {/* Season-local label: it never changes the registry status. */}
          <div className="wb-strip-row" data-strip-screening={strip.screening.label}>
            <span className="wb-strip-key">本季</span>
            <span className="wb-strip-value" data-strip-screening-value="">{strip.screening.text}</span>
            <span className="wb-strip-note" data-strip-screening-note="">{strip.screening.note}</span>
          </div>

          {/* Marginal and partial each keep their own n; never a cross-n compare. */}
          <div className="wb-strip-row" data-strip-compare="">
            <span className="wb-strip-key">混杂</span>
            <span className="wb-strip-value" data-strip-compare-value="">{strip.compare.text}</span>
            {strip.compare.note === null ? null : (
              <span className="wb-strip-note" data-strip-compare-note="">{strip.compare.note}</span>
            )}
          </div>

          {/* Negative control: K, mean, max and the floor — never a star. */}
          <div
            className={`wb-strip-row${strip.negative.recorded ? '' : ' is-hollow'}`}
            data-strip-negative={strip.negative.recorded ? 'recorded' : 'not_recorded'}
          >
            <span className="wb-strip-key">负对照</span>
            <span className="wb-strip-value" data-strip-negative-value="">{strip.negative.text}</span>
            <span className="wb-strip-note" data-strip-negative-floor="">{strip.negative.floorText}</span>
          </div>

          {strip.mediator === null ? null : (
            <div className="wb-strip-row is-warn" data-strip-mediator="">
              <span className="wb-strip-key">候选中介</span>
              <span className="wb-strip-value" data-strip-mediator-value="">{strip.mediator}</span>
            </div>
          )}

          <div className="wb-strip-tasks" data-strip-tasks="">
            {strip.tasks.map((task) => (
              <div
                className={taskClass(task)}
                key={task.taskType}
                data-strip-task={task.taskType}
                data-task-state={task.state}
                data-shape={task.shape}
              >
                {task.text}
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
