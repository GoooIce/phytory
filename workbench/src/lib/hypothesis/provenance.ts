// Ticket 07: the five-hop provenance source and the rediscovery version state.
//
// One read-only projection of the detail payload's `provenance` block: where
// the hypothesis came from (a search selection, an applied RSI cycle, the seed
// operation, or nothing recorded), which of the five hops that chain recorded,
// and whether the frozen dataset version was re-checked.
//
// The chain is never a fraction. A hop nothing recorded is `not_recorded`
// (hollow, 未记录); a hop the chain never had — the search hops of an RSI or a
// seed batch — is `not_applicable` (muted, 不适用). There is no completeness
// percentage and no `2/5`. `not_run` (never executed) is not `no_change`
// (executed, unchanged), and `stable` is never a state. Every ref is the id the
// payload recorded: no id is invented and no filesystem path is rendered.

import type { HypothesisDetail } from './ledger.ts';

export type ProvenanceSource =
  | 'selected_by_search'
  | 'rsi_applied'
  | 'seeded_from_edges'
  | 'not_recorded';

export type ProvenanceHopId =
  | 'search_run'
  | 'search_selection'
  | 'hypothesis_revision'
  | 'investigation_run'
  | 'evidence';

/** `not_applicable` is "the chain never had this hop", not "it is missing". */
export type HopStatus = 'recorded' | 'not_recorded' | 'not_applicable';

export type RediscoveryState = 'not_run' | 'no_change' | 'reversed' | 'vanished' | 'unresolvable';

/** The frozen shape vocabulary: recorded is solid, missing is hollow. */
export type HopShape = 'solid' | 'hollow';

/** The five hops, in the chain's own order. */
export const HOP_ORDER: readonly ProvenanceHopId[] = [
  'search_run',
  'search_selection',
  'hypothesis_revision',
  'investigation_run',
  'evidence',
];

export const HOP_LABEL: Record<ProvenanceHopId, string> = {
  search_run: 'search run',
  search_selection: 'search selection',
  hypothesis_revision: 'hypothesis · revision',
  investigation_run: 'investigation run',
  evidence: 'metrics · evidence',
};

/** `未记录` is never a pass and never a zero; `不适用` is a different word. */
export const HOP_STATUS_TEXT: Record<HopStatus, string> = {
  recorded: '已记录',
  not_recorded: '未记录',
  not_applicable: '不适用',
};

export interface SourceText {
  label: string;
  token: string;
}

/** Chinese label plus the English token; the token is the badge's audit word. */
export const SOURCE_TEXT: Record<ProvenanceSource, SourceText> = {
  selected_by_search: { label: '搜索选中', token: 'selected by search' },
  rsi_applied: { label: '策略应用', token: 'RSI applied' },
  seeded_from_edges: { label: '边集种子', token: 'seeded from edges' },
  not_recorded: { label: '来源未记录', token: 'not_recorded' },
};

export interface RediscoveryText {
  label: string;
  token: string;
  glyph: string;
  shape: HopShape;
  /** `no_change` is solid-muted; `not_run` is hollow — never the same shape. */
  muted: boolean;
  warn: boolean;
}

export const REDISCOVERY_TEXT: Record<RediscoveryState, RediscoveryText> = {
  not_run: { label: '未运行', token: 'not_run', glyph: '○', shape: 'hollow', muted: false, warn: false },
  no_change: { label: '复核无变化', token: 'no_change', glyph: '●', shape: 'solid', muted: true, warn: false },
  reversed: { label: '方向反转', token: 'reversed', glyph: '⇄', shape: 'solid', muted: false, warn: true },
  vanished: { label: '已消失', token: 'vanished', glyph: '∅', shape: 'solid', muted: false, warn: true },
  unresolvable: { label: '无法复核', token: 'unresolvable', glyph: '?', shape: 'solid', muted: false, warn: true },
};

export interface ProvenanceHopView {
  hop: ProvenanceHopId;
  label: string;
  status: HopStatus;
  statusText: string;
  /** The recorded id, or null when nothing recorded the hop. */
  ref: string | null;
  shape: HopShape;
  /** `not_applicable` chips are muted: a plain tier, not a missing one. */
  muted: boolean;
}

export interface ProvenanceVersionView {
  datasetVersion: string;
  rediscovery: RediscoveryState;
  label: string;
  token: string;
  glyph: string;
  shape: HopShape;
  muted: boolean;
  warn: boolean;
  /** `vanished` is a full-width banner, never a small dot. */
  banner: boolean;
  /** `from_version → to_version` when the row recorded both, else null. */
  detail: string | null;
}

export interface ProvenanceView {
  source: ProvenanceSource;
  sourceLabel: string;
  sourceToken: string;
  /** `key value` lines, in the server's own key order; empty when absent. */
  sourceRef: string[];
  hops: ProvenanceHopView[];
  version: ProvenanceVersionView;
}

const NOT_RECORDED = 'not_recorded';

function recordOf(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function sourceOf(value: unknown): ProvenanceSource {
  if (value === 'selected_by_search' || value === 'rsi_applied' || value === 'seeded_from_edges') {
    return value;
  }
  return 'not_recorded';
}

/** `rediscovered` is the registry's word for the UI's `no_change`. */
function rediscoveryOf(value: unknown): RediscoveryState {
  if (value === 'rediscovered' || value === 'no_change') return 'no_change';
  if (value === 'reversed' || value === 'vanished' || value === 'unresolvable') return value;
  if (value === 'not_run') return 'not_run';
  // Absent is "never executed"; anything unreadable (`stable` included) is
  // `unresolvable`, and is never rewritten as a no-change.
  return value === undefined || value === null || value === '' ? 'not_run' : 'unresolvable';
}

function hopStatusOf(entry: Record<string, any>): HopStatus {
  if (entry.status === 'not_applicable') return 'not_applicable';
  // A recorded hop without its id is not recorded: no id is invented.
  if (entry.status === 'recorded' && text(entry.ref) !== null) return 'recorded';
  return 'not_recorded';
}

function hopView(hop: ProvenanceHopId, entry: Record<string, any>): ProvenanceHopView {
  const status = hopStatusOf(entry);
  return {
    hop,
    label: HOP_LABEL[hop],
    status,
    statusText: HOP_STATUS_TEXT[status],
    ref: status === 'recorded' ? text(entry.ref) : null,
    shape: status === 'not_recorded' ? 'hollow' : 'solid',
    muted: status === 'not_applicable',
  };
}

/** The server's `source_ref` keys, in a fixed order; unknown keys are ignored. */
const SOURCE_REF_KEYS = ['run_id', 'selection_id', 'cycle_id', 'application_id', 'selected_revision'] as const;

function sourceRefLines(sourceRef: unknown): string[] {
  const source = recordOf(sourceRef);
  const lines: string[] = [];
  for (const key of SOURCE_REF_KEYS) {
    const value = source[key];
    if (key === 'selected_revision') {
      if (typeof value === 'number' && Number.isFinite(value)) lines.push(`${key} r${String(value)}`);
      continue;
    }
    const recorded = text(value);
    if (recorded !== null) lines.push(`${key} ${recorded}`);
  }
  return lines;
}

function versionView(version: unknown): ProvenanceVersionView {
  const source = recordOf(version);
  const state = rediscoveryOf(source.rediscovery);
  const copy = REDISCOVERY_TEXT[state];
  const from = text(source.from_version);
  const to = text(source.to_version);
  let detail: string | null = null;
  if (from !== null && to !== null) detail = `${from} → ${to}`;
  else if (from !== null) detail = from;
  else if (to !== null) detail = to;
  return {
    datasetVersion: text(source.dataset_version) ?? NOT_RECORDED,
    rediscovery: state,
    label: copy.label,
    token: copy.token,
    glyph: copy.glyph,
    shape: copy.shape,
    muted: copy.muted,
    warn: copy.warn,
    banner: state === 'vanished',
    detail,
  };
}

/**
 * The strip's read-only projection of one detail payload. A payload with no
 * provenance block is `not_recorded` with five hollow hops and `not_run`: the
 * strip never fills a hop from another surface.
 */
export function provenanceView(payload: unknown): ProvenanceView {
  const block = recordOf(payload);
  const source = sourceOf(block.source);
  const byHop = new Map<string, Record<string, any>>();
  for (const entry of Array.isArray(block.hops) ? block.hops : []) {
    const hop = recordOf(entry);
    const name = text(hop.hop);
    if (name === null || byHop.has(name)) continue;
    byHop.set(name, hop);
  }
  const hops = HOP_ORDER.map((hop) => {
    const entry = byHop.get(hop) ?? {};
    // An unattributed chain keeps every hop `not_recorded`, even if a stray
    // record arrived: the source is what attributes the chain.
    if (source === 'not_recorded') {
      return hopView(hop, { status: 'not_recorded' });
    }
    return hopView(hop, entry);
  });
  const copy = SOURCE_TEXT[source];
  return {
    source,
    sourceLabel: copy.label,
    sourceToken: copy.token,
    sourceRef: sourceRefLines(block.source_ref),
    hops,
    version: versionView(block.version),
  };
}

/** The strip's view of one detail payload, or the empty projection. */
export function detailProvenance(detail: HypothesisDetail | null | undefined): ProvenanceView {
  return provenanceView(detail?.provenance ?? null);
}
