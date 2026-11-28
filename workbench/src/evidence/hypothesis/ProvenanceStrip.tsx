// Ticket 07: the read-only five-hop provenance strip.
//
// It names where the hypothesis came from (a search selection, an applied RSI
// cycle, the seed operation, or nothing recorded), shows the five hops in the
// chain's order, and keeps the frozen dataset version and the rediscovery state
// on their own line. A hop nothing recorded is hollow with the word `未记录`; a
// hop the chain never had is muted with the word `不适用`. There is no
// completeness percentage, no `2/5`, no score. `vanished` is a full-width
// banner, not a small dot. The strip writes nothing: no button, no link, no
// fetch, and no filesystem path — every ref is the id the payload recorded.

import type { HypothesisDetail } from '../../lib/hypothesis/ledger.ts';
import {
  detailProvenance,
  type ProvenanceHopView,
  type ProvenanceView,
} from '../../lib/hypothesis/provenance.ts';

function hopClass(hop: ProvenanceHopView): string {
  const classes = ['wb-prov-hop'];
  if (hop.shape === 'hollow') classes.push('is-hollow');
  if (hop.muted) classes.push('is-muted');
  return classes.join(' ');
}

function versionClass(view: ProvenanceView): string {
  const classes = ['wb-prov-rediscovery'];
  if (view.version.shape === 'hollow') classes.push('is-hollow');
  if (view.version.muted) classes.push('is-muted');
  if (view.version.warn) classes.push('is-warn');
  return classes.join(' ');
}

function VersionDetail({ view }: { view: ProvenanceView }) {
  return view.version.detail === null ? null : (
    <span className="wb-prov-version-detail">{view.version.detail}</span>
  );
}

export function ProvenanceStrip({ detail }: { detail: HypothesisDetail }) {
  const view = detailProvenance(detail);
  return (
    <details className="wb-hyp-section" open data-hypothesis-section="provenance">
      <summary>五跳来源与版本状态</summary>
      <div className="wb-hyp-section-body" tabIndex={0} aria-label="五跳来源内容">
        <div className="wb-prov" data-provenance-strip="" data-prov-source={view.source}>

          {/* The source badge: Chinese label plus the fixed English token. */}
          <div className="wb-prov-head">
            <span className="wb-prov-badge" data-prov-badge="">
              {view.sourceLabel}
              <span className="wb-prov-token">{view.sourceToken}</span>
            </span>
            <span className="wb-prov-note">
              来源是记录，不是判定；缺来源写 not_recorded，缺跳写 未记录，不补造。
            </span>
          </div>

          {view.sourceRef.length === 0 ? null : (
            <p className="wb-prov-ref" data-prov-source-ref="">{view.sourceRef.join(' · ')}</p>
          )}

          {/* The five hops, in the chain's own order. No count, no percentage. */}
          <ul className="wb-prov-hops" data-prov-hops="">
            {view.hops.map((hop) => (
              <li
                key={hop.hop}
                className={hopClass(hop)}
                data-prov-hop={hop.hop}
                data-hop-status={hop.status}
                data-shape={hop.shape}
              >
                <span className="wb-prov-hop-label">{hop.label}</span>
                <span className="wb-prov-hop-state">{hop.statusText}</span>
                {hop.ref === null ? null : <span className="wb-prov-hop-ref">{hop.ref}</span>}
              </li>
            ))}
          </ul>

          {/* The frozen dataset version and the rediscovery state, on one line. */}
          <div
            className="wb-prov-version"
            data-prov-version=""
            data-prov-dataset={view.version.datasetVersion}
          >
            <span className="wb-prov-version-text">dataset {view.version.datasetVersion}</span>
            <span className="wb-prov-version-sep" aria-hidden="true">·</span>
            {view.version.banner ? (
              <div
                className="wb-prov-banner"
                role="note"
                data-prov-banner="vanished"
                data-prov-rediscovery={view.version.rediscovery}
                data-shape={view.version.shape}
              >
                <span className="wb-prov-banner-glyph" aria-hidden="true">{view.version.glyph}</span>
                <span>rediscovery {view.version.label}（{view.version.token}）</span>
                <VersionDetail view={view} />
              </div>
            ) : (
              <span
                className={versionClass(view)}
                data-prov-rediscovery={view.version.rediscovery}
                data-shape={view.version.shape}
              >
                <span className="wb-prov-version-glyph" aria-hidden="true">{view.version.glyph}</span>
                rediscovery {view.version.label}（{view.version.token}）
                <VersionDetail view={view} />
              </span>
            )}
          </div>
        </div>
      </div>
    </details>
  );
}
