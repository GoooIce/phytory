// Ticket 04: the local package assembly model.
//
// A package axis is one metabolite plus one to three genes. Only
// `gene↔metabolite` pairs are candidates; a gene appears once even when two
// hypotheses share its pair, and the entries are ordered by id (never ranked,
// never auto-selected, no add-all). The only state written is the local
// assembly map under `genieyumi.package.assembly.v1`; the registry has no
// package object, so nothing here writes registry, server or policy state.

import type { HypothesisListItem, HypothesisStatus, QStatus } from '../hypothesis/ledger.ts';
import { hypothesisStatus, itemQStatus } from '../hypothesis/ledger.ts';
import {
  conditionShape,
  type ConditionShape,
  type PairRow,
} from '../hypothesis/facts.ts';
import {
  PACKAGE_ASSEMBLY_KEY,
  PACKAGE_GENES_MAX,
  packageKey,
  readAssembly,
  readPackageRecords,
  writeAssembly,
  type PackageErrorCode,
  type PackageRecord,
  type PackageStorage,
} from './record.ts';

/**
 * The assembly has no wet-lab method yet: the method is chosen in the draft
 * (ticket 06). It is stored as the explicit `not_recorded` token because the
 * assembly validator refuses an empty method, and a blank would read as "none".
 */
export const PACKAGE_ASSEMBLY_METHOD = 'not_recorded';

const GENE_TYPE = 'gene';
const METABOLITE_TYPE = 'metabolite';

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function labelOf(value: unknown): string | null {
  return nonEmpty(value);
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export interface PackageCandidateGene {
  geneId: string;
  label: string | null;
  /** Every child hypothesis of the gene↔metabolite pair, in API order. */
  hypotheses: HypothesisListItem[];
  /** Unique recorded floors, ascending (missing floors are absent, never 0). */
  floors: number[];
  /** One status per child, in child order; never collapsed into one word. */
  statuses: HypothesisStatus[];
  /** One q status per child, in child order; absent is `not_recorded`. */
  qStatuses: QStatus[];
  /** One shape per distinct child condition, in child order. */
  shapes: ConditionShape[];
  /** Every folded pair key of this gene and metabolite, in input order. */
  pairKeys: string[];
  /** True when every child is `paired_response` (`ln→nn response difference`). */
  responseOnly: boolean;
}

export interface PackageCandidateGroup {
  metaboliteId: string;
  label: string | null;
  /** `pkg-<metaboliteId>`: the local record key of this axis. */
  key: string;
  /** One entry per gene id, ascending; a duplicate pair counts once. */
  genes: PackageCandidateGene[];
}

interface Endpoints {
  geneId: string;
  geneLabel: string | null;
  metaboliteId: string;
  metaboliteLabel: string | null;
}

/** The gene and metabolite endpoints of a pair, in either direction. */
function candidateEndpoints(row: PairRow): Endpoints | null {
  if (row.src === null || row.src === undefined) return null;
  if (row.dst === null || row.dst === undefined) return null;
  const srcType = nonEmpty(row.src.type);
  const dstType = nonEmpty(row.dst.type);
  const srcId = nonEmpty(row.src.id);
  const dstId = nonEmpty(row.dst.id);
  if (srcType === null || dstType === null || srcId === null || dstId === null) return null;
  if (srcType === GENE_TYPE && dstType === METABOLITE_TYPE) {
    return {
      geneId: srcId,
      geneLabel: labelOf(row.src.label),
      metaboliteId: dstId,
      metaboliteLabel: labelOf(row.dst.label),
    };
  }
  if (srcType === METABOLITE_TYPE && dstType === GENE_TYPE) {
    return {
      geneId: dstId,
      geneLabel: labelOf(row.dst.label),
      metaboliteId: srcId,
      metaboliteLabel: labelOf(row.src.label),
    };
  }
  return null;
}

interface DraftGene {
  geneId: string;
  label: string | null;
  hypotheses: HypothesisListItem[];
  pairKeys: string[];
}

function finishGene(draft: DraftGene): PackageCandidateGene {
  const floors = draft.hypotheses
    .map((child) => finite(child.floor))
    .filter((floor): floor is number => floor !== null)
    .sort((left, right) => left - right);
  const shapes: ConditionShape[] = [];
  for (const child of draft.hypotheses) {
    const shape = conditionShape(child.condition);
    if (!shapes.some((known) => known.kind === shape.kind)) shapes.push(shape);
  }
  return {
    geneId: draft.geneId,
    label: draft.label,
    hypotheses: draft.hypotheses,
    floors: [...new Set(floors)],
    statuses: draft.hypotheses.map((child) => hypothesisStatus(child)),
    qStatuses: draft.hypotheses.map((child) => itemQStatus(child)),
    shapes,
    pairKeys: draft.pairKeys,
    responseOnly: draft.hypotheses.length > 0
      && draft.hypotheses.every((child) => child.condition === 'paired_response'),
  };
}

/**
 * Group folded pair rows by their metabolite endpoint. Only
 * `gene↔metabolite` rows are candidates (gene↔microbe / gene↔root_trait rows
 * are skipped), one entry per gene id keeps a duplicate pair's hypotheses
 * together, and both levels are ordered by id so the view never ranks.
 */
export function packageCandidateGroups(rows: PairRow[]): PackageCandidateGroup[] {
  const groups = new Map<string, { label: string | null; genes: Map<string, DraftGene> }>();
  for (const row of rows) {
    const endpoints = candidateEndpoints(row);
    if (endpoints === null) continue;

    let group = groups.get(endpoints.metaboliteId);
    if (group === undefined) {
      group = { label: endpoints.metaboliteLabel, genes: new Map() };
      groups.set(endpoints.metaboliteId, group);
    } else if (group.label === null) {
      group.label = endpoints.metaboliteLabel;
    }

    let gene = group.genes.get(endpoints.geneId);
    if (gene === undefined) {
      gene = { geneId: endpoints.geneId, label: endpoints.geneLabel, hypotheses: [], pairKeys: [] };
      group.genes.set(endpoints.geneId, gene);
    } else if (gene.label === null) {
      gene.label = endpoints.geneLabel;
    }
    for (const child of row.hypotheses) {
      if (!gene.hypotheses.some((known) => known.hypothesis_id === child.hypothesis_id)) {
        gene.hypotheses.push(child);
      }
    }
    if (!gene.pairKeys.includes(row.key)) gene.pairKeys.push(row.key);
  }

  const result: PackageCandidateGroup[] = [];
  for (const metaboliteId of [...groups.keys()].sort(compareText)) {
    const group = groups.get(metaboliteId);
    if (group === undefined) continue;
    const genes: PackageCandidateGene[] = [];
    for (const geneId of [...group.genes.keys()].sort(compareText)) {
      const draft = group.genes.get(geneId);
      if (draft !== undefined) genes.push(finishGene(draft));
    }
    result.push({
      metaboliteId,
      label: group.label,
      key: packageKey(metaboliteId),
      genes,
    });
  }
  return result;
}

export type PackageState = 'not_assembled' | 'partial' | 'complete' | 'over-cap';

/** Season-local state words; the registry status is never implied. */
export const PACKAGE_STATE_TEXT: Record<PackageState, string> = {
  not_assembled: '未组装',
  partial: '部分组装',
  complete: '组装完成',
  'over-cap': '超出上限',
};

/**
 * `1 gene / 1 metabolite axis`, `2 genes / 1 metabolite axis`. Exactly one
 * metabolite is one axis, so the axis count is always 1; an empty selection is
 * `not assembled`, never `0`.
 */
export function packageGeneSummary(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return 'not assembled';
  return `${count} gene${count === 1 ? '' : 's'} / 1 metabolite axis`;
}

/** `not_assembled` at 0, `partial` at 1–2, `complete` at the cap of 3. */
export function packageGeneState(count: number): 'not_assembled' | 'partial' | 'complete' {
  if (!Number.isFinite(count) || count <= 0) return 'not_assembled';
  return count >= PACKAGE_GENES_MAX ? 'complete' : 'partial';
}

/** A refused add: the named code, the gene it named and the attempted count. */
export interface PackageRefusal {
  code: PackageErrorCode;
  geneId: string;
  /** The attempted gene count (4 for a fourth gene); never a computed rank. */
  count: number;
  text: string;
}

export interface PackageOvercap {
  code: 'TOO_MANY_GENES';
  count: number;
  text: string;
}

export interface PackageSelectionModel {
  genes: string[];
  /** The selected gene count; null when the selection is empty (never 0). */
  count: number | null;
  state: PackageState;
  summary: string;
  refusal: PackageRefusal | null;
  /** Only a refused fourth gene: the named over-cap state with its count. */
  overcap: PackageOvercap | null;
  issues: PackageErrorCode[];
}

/**
 * The package summary of a gene set, plus the refusal that just happened. The
 * state is `over-cap` only for a refused gene over the cap; a duplicate or a
 * mixed condition keeps the assembled state and names its own code.
 */
export function packageSelectionModel(
  genes: string[],
  refusal: PackageRefusal | null = null,
): PackageSelectionModel {
  const unique: string[] = [];
  for (const gene of Array.isArray(genes) ? genes : []) {
    if (typeof gene !== 'string' || gene.trim() === '') continue;
    if (!unique.includes(gene)) unique.push(gene);
  }
  const size = unique.length;
  const overcap: PackageOvercap | null = refusal !== null && refusal.code === 'TOO_MANY_GENES'
    ? { code: 'TOO_MANY_GENES', count: refusal.count, text: refusal.text }
    : null;
  return {
    genes: unique,
    count: size === 0 ? null : size,
    state: overcap === null ? packageGeneState(size) : 'over-cap',
    summary: packageGeneSummary(size),
    refusal,
    overcap,
    issues: refusal === null ? [] : [refusal.code],
  };
}

export interface PackageSelection extends PackageSelectionModel {
  key: string;
  metaboliteId: string;
  label: string | null;
}

/** The local selection of one metabolite axis. Reads storage; never writes it. */
export function readPackageSelection(
  storage: PackageStorage | null,
  group: PackageCandidateGroup,
): PackageSelection {
  const key = packageKey(group.metaboliteId);
  const entry = readAssembly(storage)[key];
  return {
    ...packageSelectionModel(entry === undefined ? [] : entry.genes, null),
    key,
    metaboliteId: group.metaboliteId,
    label: group.label ?? entry?.label ?? null,
  };
}

/**
 * Why an add is refused, in the order that names the most specific reason: an
 * already selected gene is a duplicate, a `paired_response`-only gene is a
 * mixed-caliber candidate (ticket 05 adds the next-season shelf), and only then
 * a fourth gene is over the cap of three.
 */
function refusalFor(genes: string[], gene: PackageCandidateGene): PackageRefusal | null {
  if (genes.includes(gene.geneId)) {
    return {
      code: 'DUPLICATE_PAIR',
      geneId: gene.geneId,
      count: genes.length,
      text: `duplicate · ${gene.geneId} 已在这个包里；同一 pair 只计一次`,
    };
  }
  if (gene.responseOnly) {
    return {
      code: 'MIXED_CONDITION',
      geneId: gene.geneId,
      count: genes.length,
      text: `mixed condition · ${gene.geneId} 只有 ln→nn response difference，本季 ln-only 包不收`,
    };
  }
  if (genes.length + 1 > PACKAGE_GENES_MAX) {
    const count = genes.length + 1;
    return {
      code: 'TOO_MANY_GENES',
      geneId: gene.geneId,
      count,
      text: `over-cap · ${count} genes (max ${PACKAGE_GENES_MAX})`,
    };
  }
  return null;
}

/**
 * Persist one axis. An empty selection removes the entry instead of storing
 * `genes: []`, so `not_assembled` is the absence of a local assembly. Other
 * axes keep their own entry, and the entry's method is never overwritten.
 */
function persistSelection(
  storage: PackageStorage | null,
  group: PackageCandidateGroup,
  genes: string[],
  now: string,
): void {
  const key = packageKey(group.metaboliteId);
  const map = readAssembly(storage);
  const existing = map[key];
  if (genes.length === 0) {
    if (existing === undefined) return;
    delete map[key];
  } else {
    map[key] = {
      metaboliteId: group.metaboliteId,
      label: group.label ?? existing?.label ?? null,
      method: existing?.method ?? PACKAGE_ASSEMBLY_METHOD,
      genes,
      updatedAt: now,
    };
  }
  writeAssembly(storage, map);
}

function selectionOf(
  group: PackageCandidateGroup,
  genes: string[],
  label: string | null,
  refusal: PackageRefusal | null,
): PackageSelection {
  return {
    ...packageSelectionModel(genes, refusal),
    key: packageKey(group.metaboliteId),
    metaboliteId: group.metaboliteId,
    label,
  };
}

/**
 * Add one gene to its metabolite axis, or refuse by name. A refusal returns the
 * unchanged selection with the named code, the attempted count and its text;
 * only an accepted add writes the assembly key.
 */
export function addPackageGene(
  storage: PackageStorage | null,
  group: PackageCandidateGroup,
  gene: PackageCandidateGene,
  now: string = new Date().toISOString(),
): PackageSelection {
  const current = readPackageSelection(storage, group);
  const refusal = refusalFor(current.genes, gene);
  if (refusal !== null) {
    return {
      ...current,
      ...packageSelectionModel(current.genes, refusal),
    };
  }
  const genes = [...current.genes, gene.geneId];
  persistSelection(storage, group, genes, now);
  return selectionOf(group, genes, current.label, null);
}

/** Remove one gene from its axis; an empty selection becomes `not_assembled`. */
export function removePackageGene(
  storage: PackageStorage | null,
  group: PackageCandidateGroup,
  geneId: string,
  now: string = new Date().toISOString(),
): PackageSelection {
  const current = readPackageSelection(storage, group);
  const genes = current.genes.filter((gene) => gene !== geneId);
  if (genes.length !== current.genes.length) persistSelection(storage, group, genes, now);
  return selectionOf(group, genes, current.label, null);
}

/** The newest local record (append-only) of one metabolite axis, or null. */
export function packageRecordFor(
  records: PackageRecord[],
  metaboliteId: string,
): PackageRecord | null {
  const key = packageKey(metaboliteId);
  const matches = (Array.isArray(records) ? records : []).filter((record) => record.packageId === key);
  return matches.length === 0 ? null : matches[matches.length - 1];
}

/** `packageRecordFor` over the local record storage. */
export function readPackageRecordFor(
  storage: PackageStorage | null,
  metaboliteId: string,
): PackageRecord | null {
  return packageRecordFor(readPackageRecords(storage), metaboliteId);
}

export type PackageStorageState = 'ok' | 'unavailable';

/**
 * Whether the local assembly can be written at all. A private-mode browser
 * exposes `localStorage` but throws on write, so the probe re-writes the
 * current assembly value unchanged (a read-only storage throws, and no
 * existing assembly is lost). It is idempotent, so repeating it is safe.
 */
export function probePackageStorage(storage: PackageStorage | null): PackageStorageState {
  if (storage === null || storage === undefined) return 'unavailable';
  try {
    const raw = storage.getItem(PACKAGE_ASSEMBLY_KEY);
    storage.setItem(PACKAGE_ASSEMBLY_KEY, raw ?? JSON.stringify({ schema: 1, assemblies: {} }));
    return 'ok';
  } catch {
    return 'unavailable';
  }
}
