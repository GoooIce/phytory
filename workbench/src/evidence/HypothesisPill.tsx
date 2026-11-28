import { useEffect, useState } from 'react';
import type { EvidenceRecord } from '../lib/evidence/types.ts';
import { hypothesisPill, type HypothesisPillOptions } from '../lib/hypothesis/ledger.ts';
import { resolveHypothesis } from '../lib/hypothesis/client.ts';
import { useWorkbench } from '../store.ts';

interface Resolved {
  match: 'linked' | 'none' | 'ambiguous';
  id: string | null;
  revision: number | null;
  status: string | null;
}

/**
 * The evidence → hypothesis link. The embedded hypothesis ref wins; the
 * read-only resolver is only for older records without one, and fixtures never
 * touch the live registry.
 */
function pairOf(record: EvidenceRecord): { src?: Record<string, any>; dst?: Record<string, any> } | null {
  const pair = record.provenance?.pair ?? record.payload?.pair;
  if (pair?.src !== undefined && pair?.dst !== undefined) {
    return { src: pair.src, dst: pair.dst };
  }
  const direct = Array.isArray(record.payload?.direct?.edges) ? record.payload.direct.edges[0] : undefined;
  if (direct?.src !== undefined && direct?.dst !== undefined) {
    return { src: direct.src, dst: direct.dst };
  }
  const relation = Array.isArray(record.payload?.relations) ? record.payload.relations[0] : undefined;
  const edge = relation?.edge ?? relation;
  if (edge?.src !== undefined && edge?.dst !== undefined) {
    return { src: edge.src, dst: edge.dst };
  }
  return null;
}

export function HypothesisPill({ record, savedEvidence }: { record: EvidenceRecord; savedEvidence?: boolean }) {
  const openHypothesis = useWorkbench((state) => state.openHypothesis);
  const focusHypothesisPair = useWorkbench((state) => state.focusHypothesisPair);
  const [resolved, setResolved] = useState<Resolved | null>(null);
  const [resolveFailed, setResolveFailed] = useState(false);
  const fixture = record.fixture === true || record.provenance?.fixture === true;
  const pair = pairOf(record);
  const hasEmbedded = record.hypothesis !== null && record.hypothesis !== undefined;
  const src = pair?.src;
  const dst = pair?.dst;
  const canResolve = !savedEvidence && !fixture && !hasEmbedded && src !== undefined && dst !== undefined;

  useEffect(() => {
    if (!canResolve) return;
    let cancelled = false;
    void resolveHypothesis({
      srcType: String(src?.type ?? ''),
      srcId: String(src?.id ?? ''),
      dstType: String(dst?.type ?? ''),
      dstId: String(dst?.id ?? ''),
      condition: record.condition ?? record.provenance?.condition ?? null,
      datasetVersion: record.datasetVersion ?? record.provenance?.datasetVersion ?? null,
    })
      .then((result) => {
        if (cancelled) return;
        const match = result.match === 'linked' || result.match === 'ambiguous' ? result.match : 'none';
        const hypothesis = result.hypothesis as Record<string, any> | null | undefined;
        setResolved({
          match,
          id: typeof hypothesis?.hypothesis_id === 'string' ? hypothesis.hypothesis_id : null,
          revision: typeof hypothesis?.revision === 'number' ? hypothesis.revision : null,
          status: typeof hypothesis?.status === 'string' ? hypothesis.status : null,
        });
      })
      .catch(() => {
        if (!cancelled) setResolveFailed(true);
      });
    return () => { cancelled = true; };
  }, [
    canResolve,
    src?.type,
    src?.id,
    dst?.type,
    dst?.id,
    record.condition,
    record.provenance?.condition,
    record.datasetVersion,
    record.provenance?.datasetVersion,
  ]);

  const options: HypothesisPillOptions = {
    fixture,
    ...(savedEvidence || resolved === null
      ? {}
      : {
        resolverMatch: resolved.match,
        resolvedId: resolved.id,
        resolvedRevision: resolved.revision,
        resolvedStatus: resolved.status,
      }),
  };
  const pill = savedEvidence && !hasEmbedded && !fixture
    ? { text: '原记录未标注关联假设', clickable: false, status: 'unknown' as const, staleRevision: false }
    : !savedEvidence && resolveFailed
    ? { text: '无法确认关联假设', clickable: false, status: 'unknown' as const, staleRevision: false }
    : hypothesisPill(record.hypothesis ?? null, options);
  const targetId = record.hypothesis?.id ?? (savedEvidence ? null : resolved?.id) ?? null;

  return (
    <span
      className="wb-hyp-pill"
      data-specimen-hypothesis={pill.status}
      data-hypothesis-pill={pill.clickable ? 'linked' : 'none'}
      title={pill.staleRevision ? '该证据关联的 revision 早于账本当前 revision' : undefined}
    >
      {pill.clickable ? (
        <button
          type="button"
          className="wb-link-btn"
          onClick={() => {
            if (targetId !== null) {
              openHypothesis(targetId);
              return;
            }
            if (src !== undefined && dst !== undefined) {
              focusHypothesisPair({
                srcType: String(src.type ?? ''),
                srcId: String(src.id ?? ''),
                dstType: String(dst.type ?? ''),
                dstId: String(dst.id ?? ''),
                condition: record.condition ?? record.provenance?.condition ?? null,
              });
            }
          }}
          data-specimen-hypothesis-open=""
        >
          {pill.text}
        </button>
      ) : (
        <span>{pill.text}</span>
      )}
    </span>
  );
}
