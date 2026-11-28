import { contentSha256 } from '../browser-compat.ts';
/** Durable local intent. These records never authorize an experiment or export. */
import { PACKAGE_ASSEMBLY_KEY, PACKAGE_RECORDS_KEY, validatePackage, type PackageRecord } from './record.ts';
import type { HypothesisDetail } from '../hypothesis/ledger.ts';

export type PackageLifecycle = 'assembled' | 'draft' | 'submitted' | 'locally_attested' | 'superseded';
export interface PackageLegacySource {
  key: typeof PACKAGE_ASSEMBLY_KEY | typeof PACKAGE_RECORDS_KEY;
  sha256: string;
  historical_dataset_version: null;
}
export interface HostedPackage {
  entity_id: string;
  lifecycle: PackageLifecycle;
  package: PackageRecord;
  legacy_source: PackageLegacySource | null;
  replaced_by: string | null;
  not_experimentally_validated: true;
}
export interface LegacyPackagePreview { source: PackageLegacySource; raw: string; parseable: boolean }
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 4096;
const nullableText = (value: unknown) => value === null || text(value);
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const nullableNumber = (value: unknown) => value === null || number(value);
const exact = (value: any, keys: string[]) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const canonical = (value: unknown) => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);

/** Use the same package validator on the host and in the form; add wire shape checks. */
export function validateHostedPackage(value: unknown, objectId: string): value is HostedPackage {
  const payload = value as HostedPackage;
  if (!exact(payload, ['entity_id', 'lifecycle', 'package', 'legacy_source', 'replaced_by', 'not_experimentally_validated'])
    || !text(payload.entity_id) || !['assembled', 'draft', 'submitted', 'locally_attested', 'superseded'].includes(payload.lifecycle)
    || payload.not_experimentally_validated !== true || !uuid(objectId)) return false;
  const p = payload.package;
  if (!exact(p, ['schemaVersion', 'packageId', 'metabolite', 'genes', 'controlPool', 'sourceBatch', 'condition', 'conditionCaliber', 'selectionRules', 'qStatus', 'n', 'identity', 'consequence', 'budget', 'operator', 'reason', 'stoppingRule', 'draftState', 'exportTier', 'supersedes', 'createdAt', 'updatedAt'])
    || p.packageId !== objectId || !validatePackage(p).ok || p.exportTier !== 'internal_brief'
    || p.draftState !== (payload.lifecycle === 'assembled' ? 'assembled' : 'draft')
    || !number(p.budget) || p.budget < 0 || !text(p.operator) || !text(p.reason) || !text(p.stoppingRule)
    || !text(p.controlPool) || !text(p.sourceBatch) || !text(p.createdAt) || !text(p.updatedAt)
    || p.supersedes !== null || !['family_corrected', 'raw_p_only', 'not_recorded'].includes(p.qStatus)) return false;
  if (!exact(p.metabolite, ['type', 'id', 'label', 'method']) || p.metabolite.type !== 'metabolite' || p.metabolite.id !== payload.entity_id || !nullableText(p.metabolite.label)
    || !exact(p.selectionRules, ['frozen', 'rule', 'exploratoryOnly']) || p.selectionRules.frozen !== true || !text(p.selectionRules.rule) || typeof p.selectionRules.exploratoryOnly !== 'boolean'
    || !exact(p.n, ['analysisN', 'nEff', 'ciLow']) || !Object.values(p.n).every(nullableNumber)
    || !exact(p.identity, ['status', 'missing']) || !Array.isArray(p.identity.missing) || p.identity.missing.length !== 0
    || !exact(p.consequence, ['text', 'source', 'revision', 'basisSha256']) || !/^[a-f0-9]{64}$/.test(p.consequence!.basisSha256)) return false;
  if (p.genes.some(member => !exact(member, ['hypothesisId', 'gene', 'pairKey', 'revision', 'floor', 'status', 'conditionCaliber'])
    || !exact(member.gene, ['type', 'id', 'label']) || member.gene.type !== 'gene' || !text(member.gene.id) || !nullableText(member.gene.label)
    || !text(member.hypothesisId) || !text(member.pairKey) || member.conditionCaliber !== 'ln_level'
    || !['supported', 'refuted', 'inconclusive', 'not_run', 'unknown'].includes(member.status))) return false;
  const source = payload.legacy_source;
  if (source !== null && (!exact(source, ['key', 'sha256', 'historical_dataset_version'])
    || ![PACKAGE_RECORDS_KEY, PACKAGE_ASSEMBLY_KEY].includes(source.key) || !/^[a-f0-9]{64}$/.test(source.sha256) || source.historical_dataset_version !== null)) return false;
  return payload.lifecycle === 'superseded' ? uuid(payload.replaced_by) && payload.replaced_by !== objectId : payload.replaced_by === null;
}

export function packagePayload(record: PackageRecord, objectId: string, lifecycle: PackageLifecycle, source: PackageLegacySource | null = null): HostedPackage {
  return { entity_id: record.metabolite.id, lifecycle,
    package: { ...structuredClone(record), packageId: objectId, supersedes: null, draftState: lifecycle === 'assembled' ? 'assembled' : 'draft' },
    legacy_source: source, replaced_by: null, not_experimentally_validated: true };
}

const transitions: Record<PackageLifecycle, PackageLifecycle[]> = {
  assembled: ['draft'], draft: ['draft', 'submitted', 'superseded'],
  submitted: ['locally_attested', 'superseded'], locally_attested: ['superseded'], superseded: [],
};
export function packageTransition(previous: HostedPackage | null, next: HostedPackage): boolean {
  if (!validateHostedPackage(next, next.package.packageId)) return false;
  if (previous === null) return next.lifecycle === 'assembled';
  if (!transitions[previous.lifecycle].includes(next.lifecycle) || previous.entity_id !== next.entity_id
    || previous.package.packageId !== next.package.packageId || canonical(previous.legacy_source) !== canonical(next.legacy_source)) return false;
  // Drafting is the only point at which content may be deliberately revised.
  return next.lifecycle === 'draft' || canonical(previous.package) === canonical(next.package);
}

export function packageDataset(record: PackageRecord, details: Map<string, HypothesisDetail>): string | null {
  const datasets = new Set<string>();
  for (const member of record.genes) {
    const detail = details.get(member.gene.id);
    if (!detail || detail.hypothesis.hypothesis_id !== member.hypothesisId
      || detail.current_revision?.revision !== member.revision || detail.hypothesis.current_revision !== member.revision
      || !text(detail.hypothesis.dataset_version)) return null;
    datasets.add(detail.hypothesis.dataset_version);
  }
  return datasets.size === 1 ? [...datasets][0] : null;
}

async function sha256(raw: string): Promise<string> {
  return contentSha256(raw);
}
export async function legacyPackagePreviews(storage: Pick<Storage, 'getItem'> | null): Promise<LegacyPackagePreview[]> {
  const previews: LegacyPackagePreview[] = [];
  for (const key of [PACKAGE_RECORDS_KEY, PACKAGE_ASSEMBLY_KEY] as const) {
    const raw = storage?.getItem(key);
    if (raw == null) continue;
    let parseable = true;
    try { JSON.parse(raw); } catch { parseable = false; }
    previews.push({ raw, parseable, source: { key, sha256: await sha256(raw), historical_dataset_version: null } });
  }
  return previews;
}
export async function importedPackageId(source: PackageLegacySource, dataset: string, record: PackageRecord): Promise<string> {
  const hex = await sha256(canonical({ source, dataset, entity: record.metabolite.id, members: record.genes.map(member => ({ hypothesis: member.hypothesisId, gene: member.gene.id, revision: member.revision, floor: member.floor })) }));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
