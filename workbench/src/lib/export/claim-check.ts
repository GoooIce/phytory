import { contentSha256 } from '../browser-compat.ts';
// Ticket 09: the tier-aware pre-export claim check.
//
// Seven checks decide whether a local package set may be exported. Each check
// is `resolved` only on positive evidence: a missing value is `not_recorded`,
// never a pass, never a zero and never a guess. `internal_brief` (the default)
// never blocks and carries every unresolved row as a named limitation;
// `manuscript_export` blocks while any row is not resolved, and the wet-lab row
// can never resolve by assumption.
//
// The only writes are the two documented localStorage keys
// (`genieyumi.export.audit.v1`, `genieyumi.export.selection.v1`): no registry,
// server, policy or answer-envelope write exists in this module. There is no
// score, no percentage, no support rate, no rank and no composite: the audit
// records a tier, a content hash, the seven rows and the human's reasons.

import type { PackageRecord } from '../package/record.ts';
import { CLAIM_NEGATIONS, renderPackageSheet } from '../package/record.ts';
import type { HypothesisDetail } from '../hypothesis/ledger.ts';
import { evidenceStrip, mediatorRecordOf, type EvidenceStrip } from '../hypothesis/facts.ts';
import { readJson, writeJson, type LocalRecordStorage } from '../local-record.ts';

export type ExportTier = 'internal_brief' | 'manuscript_export';

export type CheckId =
  | 'q_not_recorded'
  | 'post_hoc_threshold'
  | 'suspected_mediator'
  | 'identity'
  | 'power'
  | 'batch_drift'
  | 'wet_lab_contradiction';

export type CheckStatus = 'resolved' | 'unresolved' | 'not_recorded';

export interface CheckLocate {
  kind: 'hypothesis' | 'package';
  id: string;
}

export interface ClaimCheck {
  id: CheckId;
  label: string;
  status: CheckStatus;
  detail: string;
  packageIds: string[];
  locate: CheckLocate[];
}

/** One package plus the read-only detail payloads of its selected genes. */
export interface PackageCheckInput {
  record: PackageRecord;
  members: HypothesisDetail[];
}

export interface CheckInput {
  tier: ExportTier;
  packages: PackageCheckInput[];
}

export interface ClaimCheckReport {
  tier: ExportTier;
  checks: ClaimCheck[];
  blocked: boolean;
  blockers: CheckId[];
}

export const CHECK_LABELS: Record<CheckId, string> = {
  q_not_recorded: 'q not recorded',
  post_hoc_threshold: 'post-hoc threshold',
  suspected_mediator: 'suspected mediator',
  identity: 'identity',
  power: 'power',
  batch_drift: 'batch drift',
  wet_lab_contradiction: 'wet-lab contradiction',
};

/** The fixed row order every surface renders. */
export const CHECK_ORDER: CheckId[] = [
  'q_not_recorded',
  'post_hoc_threshold',
  'suspected_mediator',
  'identity',
  'power',
  'batch_drift',
  'wet_lab_contradiction',
];

export const CLAIM_WORDING = 'descriptive' as const;

/** The fixed, analyst-non-editable confounder caveat. */
export const MEDIATOR_CAVEAT = '候选中介 candidate mediator';

/** The fixed wet-lab wording: no comparable record exists, so nothing is proven. */
export const WET_LAB_CAVEAT = '没有可比的湿实验记录；不能声称已验证';

/** Ticket 03's season label: below this analysis n the row is a screening row. */
export const SCREENING_N_FLOOR = 60;

/** `n_eff / analysis n > 2` is the drop the evidence strip already warns about. */
export const N_EFF_DROP_RATIO = 2;

function recordOf(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function uniqueIds(values: Array<string | null>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (value === null || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function uniqueLocate(entries: CheckLocate[]): CheckLocate[] {
  const seen = new Set<string>();
  const out: CheckLocate[] = [];
  for (const entry of entries) {
    const key = `${entry.kind}:${entry.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

function packageIdOf(pkg: PackageCheckInput): string {
  return text(recordOf(pkg).record?.packageId) ?? 'not_recorded';
}

/**
 * Every record gene must have a fetched detail before a member-level check can
 * claim positive evidence; a failed fetch is incomplete evidence, not a pass.
 */
function membersComplete(pkg: PackageCheckInput): boolean {
  const genes = list(recordOf(pkg).record?.genes);
  const members = list(recordOf(pkg).members);
  return genes.length > 0 && members.length >= genes.length;
}

interface MemberEntry {
  id: string;
  detail: HypothesisDetail;
  strip: EvidenceStrip;
}

/** One entry per selected gene, keyed by the record's own hypothesis id. */
function memberEntries(pkg: PackageCheckInput): MemberEntry[] {
  const genes = list(recordOf(pkg).record?.genes).map(recordOf);
  return list(recordOf(pkg).members)
    .filter((member): member is HypothesisDetail => member !== null && typeof member === 'object')
    .map((detail, index) => ({
      id: text(genes[index]?.hypothesisId)
        ?? text(recordOf(detail.hypothesis).hypothesis_id)
        ?? 'not_recorded',
      detail,
      strip: evidenceStrip(detail),
    }));
}

function checkOf(
  id: CheckId,
  status: CheckStatus,
  detail: string,
  packageIds: string[],
  locate: CheckLocate[] = [],
): ClaimCheck {
  return {
    id,
    label: CHECK_LABELS[id],
    status,
    detail,
    packageIds: uniqueIds(packageIds),
    locate: uniqueLocate(locate),
  };
}

function noPackages(id: CheckId, packageIds: string[]): ClaimCheck {
  return checkOf(id, 'not_recorded', '没有本地包草稿；这一项没有可检查的对象', packageIds);
}

// ── 1. q not recorded ──────────────────────────────────────────────────────
//
// A numeric q on every member's current-revision primary run resolves. A raw p
// without q is unresolved; no run at all is `not_recorded`.
function qCheck(packages: PackageCheckInput[], allIds: string[]): ClaimCheck {
  const packageIds: string[] = [];
  const locate: CheckLocate[] = [];
  const rawOnly: string[] = [];
  const missing: string[] = [];
  for (const pkg of packages) {
    const packageId = packageIdOf(pkg);
    if (!membersComplete(pkg)) {
      packageIds.push(packageId);
      missing.push(packageId);
      continue;
    }
    for (const entry of memberEntries(pkg)) {
      locate.push({ kind: 'hypothesis', id: entry.id });
      if (entry.strip.q.q !== null) continue;
      packageIds.push(packageId);
      if (entry.strip.q.p !== null) rawOnly.push(entry.id);
      else missing.push(entry.id);
    }
  }
  if (rawOnly.length > 0) {
    return checkOf(
      'q_not_recorded',
      'unresolved',
      `q not recorded：${rawOnly.join('、')} 只有 raw p，没有 family 校正后的 q；q/raw p 只能当 screening`,
      packageIds,
      locate,
    );
  }
  if (missing.length > 0) {
    return checkOf(
      'q_not_recorded',
      'not_recorded',
      `q not recorded：${missing.join('、')} 没有可读的 run 或统计量（缺失不是 0）`,
      packageIds,
      locate,
    );
  }
  return checkOf('q_not_recorded', 'resolved', '每个成员当前 revision 的 primary run 都记录了数值 q', allIds, locate);
}

// ── 2. post-hoc threshold ──────────────────────────────────────────────────
//
// ADR 0017 defines `decision_spec.<task>.decision.threshold_provenance`. The
// field is not implemented yet, so a missing label reads `not_recorded` — never
// `pre_registered` — and the detail says so.
type ThresholdLabel = 'pre_registered' | 'post_hoc' | 'not_recorded';

function thresholdLabelOf(decision: Record<string, any>): ThresholdLabel {
  const value = decision.threshold_provenance;
  if (value === 'pre_registered') return 'pre_registered';
  if (value === 'post_hoc') return 'post_hoc';
  return 'not_recorded';
}

function thresholdTasksOf(detail: HypothesisDetail): Record<string, any>[] {
  const spec = recordOf(recordOf(detail).current_revision?.decision_spec);
  const tasks: unknown[] = [spec.primary, ...list(spec.secondary)];
  return tasks.map(recordOf);
}

function thresholdCheck(packages: PackageCheckInput[], allIds: string[]): ClaimCheck {
  const packageIds: string[] = [];
  const locate: CheckLocate[] = [];
  const postHoc: string[] = [];
  const missing: string[] = [];
  for (const pkg of packages) {
    const packageId = packageIdOf(pkg);
    if (!membersComplete(pkg)) {
      packageIds.push(packageId);
      missing.push(packageId);
      continue;
    }
    for (const entry of memberEntries(pkg)) {
      locate.push({ kind: 'hypothesis', id: entry.id });
      const tasks = thresholdTasksOf(entry.detail);
      const labels = tasks.map((task) => thresholdLabelOf(recordOf(task.decision)));
      if (labels.includes('post_hoc')) {
        packageIds.push(packageId);
        postHoc.push(entry.id);
      } else if (labels.length === 0 || labels.includes('not_recorded')) {
        packageIds.push(packageId);
        missing.push(entry.id);
      }
    }
  }
  if (postHoc.length > 0) {
    return checkOf(
      'post_hoc_threshold',
      'unresolved',
      `post_hoc：${postHoc.join('、')} 的 threshold 是看到数据后选的；不能称作 pre-registered`,
      packageIds,
      locate,
    );
  }
  if (missing.length > 0) {
    return checkOf(
      'post_hoc_threshold',
      'not_recorded',
      'threshold_provenance not_recorded：ADR 0017 的字段还没有实现；缺失读作未记录，不能读作预注册',
      packageIds,
      locate,
    );
  }
  return checkOf(
    'post_hoc_threshold',
    'resolved',
    '每个任务的 threshold_provenance 都是 pre_registered',
    allIds,
    locate,
  );
}

// ── 3. suspected mediator ──────────────────────────────────────────────────
//
// A `root_trait` / `microbe` confounder, or a third-modality scope, is a
// candidate mediator: the partial correlation controlled a third modality, so
// the pair cannot be read as non-mediated. The caveat is fixed.
function mediatorCheck(packages: PackageCheckInput[], allIds: string[]): ClaimCheck {
  const packageIds: string[] = [];
  const locate: CheckLocate[] = [];
  const third: string[] = [];
  const missing: string[] = [];
  for (const pkg of packages) {
    const packageId = packageIdOf(pkg);
    if (!membersComplete(pkg)) {
      packageIds.push(packageId);
      missing.push(packageId);
      continue;
    }
    for (const entry of memberEntries(pkg)) {
      locate.push({ kind: 'hypothesis', id: entry.id });
      // The same projection the evidence strip renders, so the caveat a reader
      // sees and the check an export blocks on can never disagree.
      const mediator = mediatorRecordOf(entry.detail);
      if (mediator.thirdModality) {
        packageIds.push(packageId);
        third.push(`${entry.id}:${mediator.type ?? mediator.scope ?? 'not_recorded'}`);
      } else if (mediator.type === null) {
        packageIds.push(packageId);
        missing.push(entry.id);
      }
    }
  }
  if (third.length > 0) {
    return checkOf(
      'suspected_mediator',
      'unresolved',
      `${MEDIATOR_CAVEAT}：${third.join('、')} 控制了第三模态；不能读作非中介`,
      packageIds,
      locate,
    );
  }
  if (missing.length > 0) {
    return checkOf(
      'suspected_mediator',
      'not_recorded',
      `primary spec 没有记录 confounder_type：${missing.join('、')}；无法判断是否存在候选中介`,
      packageIds,
      locate,
    );
  }
  return checkOf('suspected_mediator', 'resolved', '每个成员都记录了一个非第三模态的 confounder', allIds, locate);
}

// ── 4. identity ────────────────────────────────────────────────────────────
//
// The gate is the local package record's own identity status; a failed status
// is unresolved and an absent one lists exactly what is missing.
function identityCheck(packages: PackageCheckInput[], allIds: string[]): ClaimCheck {
  const failed: string[] = [];
  const missing: string[] = [];
  const packageIds: string[] = [];
  const locate: CheckLocate[] = [];
  for (const pkg of packages) {
    const packageId = packageIdOf(pkg);
    packageIds.push(packageId);
    locate.push({ kind: 'package', id: packageId });
    const identity = recordOf(recordOf(pkg.record).identity);
    const status = text(identity.status);
    const missingItems = list(identity.missing)
      .map((item) => text(item))
      .filter((item): item is string => item !== null);
    if (status === 'failed') failed.push(`${packageId}（${missingItems.join('、') || 'not_recorded'}）`);
    else if (status !== 'confirmed') missing.push(`${packageId}（${missingItems.join('、') || 'not_recorded'}）`);
  }
  if (failed.length > 0) {
    return checkOf(
      'identity',
      'unresolved',
      `identity failed：${failed.join('、')} 的代谢物身份未确认`,
      packageIds,
      locate,
    );
  }
  if (missing.length > 0) {
    return checkOf(
      'identity',
      'not_recorded',
      `identity not_recorded：${missing.join('、')} 缺少确认项`,
      packageIds,
      locate,
    );
  }
  return checkOf('identity', 'resolved', '每个包的 identity 都是 confirmed', allIds, locate);
}

// ── 5. power ───────────────────────────────────────────────────────────────
//
// The analysis n is the screening floor: below 60 (season screening) or below
// the declared min_n the row is unresolved, and so is the 2× n_eff drop.
function powerCheck(packages: PackageCheckInput[], allIds: string[]): ClaimCheck {
  const packageIds: string[] = [];
  const locate: CheckLocate[] = [];
  const low: string[] = [];
  const drops: string[] = [];
  const missing: string[] = [];
  for (const pkg of packages) {
    const packageId = packageIdOf(pkg);
    if (!membersComplete(pkg)) {
      packageIds.push(packageId);
      missing.push(packageId);
      continue;
    }
    for (const entry of memberEntries(pkg)) {
      locate.push({ kind: 'hypothesis', id: entry.id });
      const analysisN = entry.strip.n.analysisN;
      if (analysisN === null) {
        packageIds.push(packageId);
        missing.push(entry.id);
        continue;
      }
      const minN = finite(recordOf(recordOf(entry.detail).current_revision?.decision_spec?.primary?.decision).min_n);
      if (analysisN < SCREENING_N_FLOOR) {
        packageIds.push(packageId);
        low.push(`${entry.id} analysis n ${analysisN} < ${SCREENING_N_FLOOR}（screening 门槛）`);
      } else if (minN !== null && analysisN < minN) {
        packageIds.push(packageId);
        low.push(`${entry.id} analysis n ${analysisN} < min_n ${minN}`);
      }
      if (entry.strip.n.drop && entry.strip.n.nEff !== null) {
        packageIds.push(packageId);
        drops.push(`${entry.id} n_eff ${entry.strip.n.nEff} → analysis n ${analysisN} · n_eff/analysis ≥ ${N_EFF_DROP_RATIO}×`);
      }
    }
  }
  if (low.length > 0 || drops.length > 0) {
    return checkOf(
      'power',
      'unresolved',
      [...low, ...drops].join('；'),
      packageIds,
      locate,
    );
  }
  if (missing.length > 0) {
    return checkOf(
      'power',
      'not_recorded',
      `analysis n not_recorded：${missing.join('、')} 没有可读的 n`,
      packageIds,
      locate,
    );
  }
  return checkOf(
    'power',
    'resolved',
    `每个成员的 analysis n 都 ≥ ${SCREENING_N_FLOOR} 且 ≥ 声明的 min_n，n_eff 没有 2 倍落差`,
    allIds,
    locate,
  );
}

// ── 6. batch drift ─────────────────────────────────────────────────────────
//
// Two q batches or two dataset versions mean the selected packages were not
// corrected or produced together. A missing batch is not a pass: one member
// without a recorded q_batch leaves the row `not_recorded`, because "the others
// agree" says nothing about the member that recorded none.
function batchCheck(packages: PackageCheckInput[], allIds: string[]): ClaimCheck {
  const packageIds: string[] = [];
  const locate: CheckLocate[] = [];
  const batches: string[] = [];
  const versions: string[] = [];
  const incomplete: string[] = [];
  const missingBatch: string[] = [];
  for (const pkg of packages) {
    const packageId = packageIdOf(pkg);
    if (!membersComplete(pkg)) {
      packageIds.push(packageId);
      incomplete.push(packageId);
      continue;
    }
    for (const entry of memberEntries(pkg)) {
      if (entry.strip.q.batch !== null) {
        batches.push(entry.strip.q.batch);
      } else {
        packageIds.push(packageId);
        missingBatch.push(entry.id);
      }
      const version = text(recordOf(entry.detail).dataset_version);
      if (version !== null) versions.push(version);
      locate.push({ kind: 'hypothesis', id: entry.id });
    }
  }
  const uniqueBatches = uniqueIds(batches);
  const uniqueVersions = uniqueIds(versions);
  const drifted = uniqueBatches.length > 1 || uniqueVersions.length > 1;
  if (drifted) {
    return checkOf(
      'batch_drift',
      'unresolved',
      `batch drift：q_batch ${uniqueBatches.join(' / ') || 'not_recorded'} · dataset_version ${uniqueVersions.join(' / ') || 'not_recorded'}`,
      packageIds,
      locate,
    );
  }
  if (incomplete.length > 0) {
    return checkOf(
      'batch_drift',
      'not_recorded',
      `成员 detail 不完整：${incomplete.join('、')}；无法排除 batch drift`,
      packageIds,
      locate,
    );
  }
  if (uniqueBatches.length === 0) {
    return checkOf(
      'batch_drift',
      'not_recorded',
      'q_batch not recorded：每个成员都没有记录 q_batch',
      packageIds,
      locate,
    );
  }
  if (missingBatch.length > 0) {
    return checkOf(
      'batch_drift',
      'not_recorded',
      `q_batch not recorded：${missingBatch.join('、')} 没有记录 q_batch；只有部分成员在同一 batch，缺的那条不能当作通过`,
      packageIds,
      locate,
    );
  }
  return checkOf(
    'batch_drift',
    'resolved',
    `同一 q_batch ${uniqueBatches[0]} · dataset_version ${uniqueVersions[0] ?? 'not_recorded'}`,
    allIds,
    locate,
  );
}

// ── 7. wet-lab contradiction ───────────────────────────────────────────────
//
// No comparable wet-lab record exists in this local set, so the row is always
// `not_recorded`: it is never resolved by assumption and never proves anything.
function wetLabCheck(packages: PackageCheckInput[]): ClaimCheck {
  const locate: CheckLocate[] = packages.map((pkg) => ({ kind: 'package' as const, id: packageIdOf(pkg) }));
  return checkOf('wet_lab_contradiction', 'not_recorded', WET_LAB_CAVEAT, locate.map((entry) => entry.id), locate);
}

/**
 * The seven checks over the selected packages. `internal_brief` never blocks;
 * `manuscript_export` blocks while any check is not `resolved`, and `blockers`
 * names exactly those ids.
 */
export function runClaimChecks(input: CheckInput): ClaimCheckReport {
  const tier: ExportTier = recordOf(input).tier === 'manuscript_export' ? 'manuscript_export' : 'internal_brief';
  const packages = list(recordOf(input).packages)
    .filter((pkg): pkg is PackageCheckInput => pkg !== null && typeof pkg === 'object' && 'record' in pkg);
  const allIds = uniqueIds(packages.map(packageIdOf));
  const checks: ClaimCheck[] = packages.length === 0
    ? CHECK_ORDER.map((id) => (id === 'wet_lab_contradiction'
      ? wetLabCheck([])
      : noPackages(id, allIds)))
    : [
      qCheck(packages, allIds),
      thresholdCheck(packages, allIds),
      mediatorCheck(packages, allIds),
      identityCheck(packages, allIds),
      powerCheck(packages, allIds),
      batchCheck(packages, allIds),
      wetLabCheck(packages),
    ];
  const open = checks.filter((entry) => entry.status !== 'resolved').map((entry) => entry.id);
  const blocked = tier === 'manuscript_export' && open.length > 0;
  return { tier, checks, blocked, blockers: blocked ? open : [] };
}

// ── Forbidden wording ──────────────────────────────────────────────────────
//
// Five categories, mirrored from `pipeline/phase2_export.py`'s
// `FORBIDDEN_CLAIM_PATTERNS` (`causal`, `discovery rate`, `paper-comparable`,
// `externally validated`) plus the recommendation wording the roundtable
// banned. The fixed negation phrases are stripped first, using the same list
// the package validator uses (`CLAIM_NEGATIONS` in `lib/package/record.ts`), so
// the required footer ("screening decision, not experimental validation") never
// trips the scan and the two scanners cannot drift apart.

export type ForbiddenWordingId =
  | 'causal'
  | 'discovery_rate'
  | 'paper_comparability'
  | 'external_validation'
  | 'recommendation';

export interface ForbiddenWordingMatch {
  id: string;
  match: string;
}

interface ForbiddenCategory {
  id: ForbiddenWordingId;
  label: string;
  patterns: RegExp[];
}

export const FORBIDDEN_WORDING: ReadonlyArray<ForbiddenCategory> = [
  {
    id: 'causal',
    label: 'causal language',
    patterns: [/\bcausal(?:ly)?\b/i, /\bdrives?\b/i, /\bdriving\b/i, /导致/, /因果/],
  },
  {
    id: 'discovery_rate',
    label: 'discovery rate',
    patterns: [/\bdiscovery rate\b/i, /发现率/],
  },
  {
    id: 'paper_comparability',
    label: 'paper comparability',
    patterns: [/\bpaper[- ]comparable\b/i],
  },
  {
    id: 'external_validation',
    label: 'external validation',
    patterns: [/\bexternally validated\b/i, /\bvalidated instrument\b/i, /已实验验证/, /实验验证通过/],
  },
  {
    id: 'recommendation',
    label: 'recommendation wording',
    patterns: [/\bwe recommend\b/i, /\brecommend(?:ed|s|ing)?\b/i, /推荐种/, /建议种/, /应该种/],
  },
];

/** The one negation list, shared with the package record's own claim scan. */
function stripNegations(value: string): string {
  let stripped = value;
  for (const phrase of CLAIM_NEGATIONS) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    stripped = stripped.replace(new RegExp(escaped, 'gi'), ' ');
  }
  return stripped;
}

/**
 * The first matched phrase per category. One entry per category keeps
 * `data-claim-wording-violation` a stable id instead of an ordinal.
 */
export function findForbiddenWording(text_: string): ForbiddenWordingMatch[] {
  if (typeof text_ !== 'string' || text_ === '') return [];
  const stripped = stripNegations(text_);
  const found: ForbiddenWordingMatch[] = [];
  for (const category of FORBIDDEN_WORDING) {
    for (const pattern of category.patterns) {
      const match = pattern.exec(stripped);
      if (match === null) continue;
      found.push({ id: category.id, match: match[0] });
      break;
    }
  }
  return found;
}

export interface WordingViolation extends ForbiddenWordingMatch {
  source: 'sheet' | 'selection';
  packageId: string | null;
}

/**
 * Scan every selected package's sheet and every recorded selection reason.
 * A violation hard-blocks both tiers (the panel and the tests read this).
 */
export function collectForbiddenWording(
  input: CheckInput,
  selections: SelectionEntry[] = [],
): WordingViolation[] {
  const rejected = new Set(
    selections.filter((entry) => entry.status === 'rejected').map((entry) => entry.packageId),
  );
  const violations: WordingViolation[] = [];
  const seen = new Set<string>();
  const push = (source: 'sheet' | 'selection', packageId: string | null, matches: ForbiddenWordingMatch[]) => {
    for (const match of matches) {
      const key = `${match.id}:${match.match}:${source}:${packageId ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      violations.push({ ...match, source, packageId });
    }
  };
  for (const pkg of list(recordOf(input).packages)) {
    const packageId = packageIdOf(pkg as PackageCheckInput);
    if (rejected.has(packageId)) continue;
    push('sheet', packageId, findForbiddenWording(renderPackageSheet((pkg as PackageCheckInput).record)));
  }
  for (const selection of selections) {
    push('selection', selection.packageId, findForbiddenWording(selection.reason));
  }
  return violations;
}

export interface ExportWordingViolation extends ForbiddenWordingMatch {
  /** Where the phrase was found; absent when the caller only has the match. */
  source?: 'sheet' | 'selection';
  packageId?: string | null;
}

export interface ExportDecision {
  tier: ExportTier;
  /** `true` when the tier blocks or any forbidden wording was found. */
  blocked: boolean;
  /** The non-resolved check ids when `manuscript_export` blocks; else empty. */
  blockers: CheckId[];
  wordingViolations: ExportWordingViolation[];
}

/** The one gate both the panel and the tests read: tier policy + wording. */
export function exportDecision(
  input: CheckInput,
  checks: ClaimCheck[],
  violations: ReadonlyArray<ExportWordingViolation> = [],
): ExportDecision {
  const tier: ExportTier = recordOf(input).tier === 'manuscript_export' ? 'manuscript_export' : 'internal_brief';
  const open = (Array.isArray(checks) ? checks : [])
    .filter((entry) => entry.status !== 'resolved')
    .map((entry) => entry.id);
  const tierBlocked = tier === 'manuscript_export' && open.length > 0;
  return {
    tier,
    blocked: tierBlocked || violations.length > 0,
    blockers: tierBlocked ? open : [],
    wordingViolations: [...violations],
  };
}

// ── The audit record ──────────────────────────────────────────────────────

export const AUDIT_STORAGE_KEY = 'genieyumi.export.audit.v1';
export const SELECTION_STORAGE_KEY = 'genieyumi.export.selection.v1';

export type ExportStorage = LocalRecordStorage;

export type SelectionStatus = 'selected' | 'rejected';

export interface SelectionEntry {
  packageId: string;
  status: SelectionStatus;
  reason: string;
}

export interface SelectionMapEntry {
  status: SelectionStatus;
  reason: string;
}

export type SelectionMap = Record<string, SelectionMapEntry>;

export interface AuditLimitation {
  checkId: CheckId;
  status: CheckStatus;
  text: string;
}

export interface AuditPackageReason {
  packageId: string;
  reason: string;
}

export interface ExportAudit {
  schemaVersion: 1;
  tier: ExportTier;
  claimWording: 'descriptive';
  contentSha256: string;
  limitations: AuditLimitation[];
  rejectedPackages: AuditPackageReason[];
  selections: AuditPackageReason[];
  checks: ClaimCheck[];
  createdAt: string;
}

function asSelections(value: unknown): SelectionEntry[] {
  return list(value)
    .map((entry) => recordOf(entry))
    .map((entry) => ({
      packageId: text(entry.packageId) ?? '',
      status: entry.status === 'rejected' ? 'rejected' as const : 'selected' as const,
      reason: text(entry.reason) ?? 'not_recorded',
    }))
    .filter((entry) => entry.packageId !== '');
}

function auditOf(
  input: CheckInput,
  checks: ClaimCheck[],
  hash: string,
  selections: SelectionEntry[],
  createdAt: string,
): ExportAudit {
  const entries = asSelections(selections);
  const tier: ExportTier = recordOf(input).tier === 'manuscript_export' ? 'manuscript_export' : 'internal_brief';
  return {
    schemaVersion: 1,
    tier,
    claimWording: CLAIM_WORDING,
    contentSha256: hash,
    limitations: (Array.isArray(checks) ? checks : [])
      .filter((entry) => entry.status !== 'resolved')
      .map((entry) => ({ checkId: entry.id, status: entry.status, text: entry.detail })),
    rejectedPackages: entries
      .filter((entry) => entry.status === 'rejected')
      .map((entry) => ({ packageId: entry.packageId, reason: entry.reason })),
    selections: entries
      .filter((entry) => entry.status === 'selected')
      .map((entry) => ({ packageId: entry.packageId, reason: entry.reason })),
    checks: Array.isArray(checks) ? checks : [],
    createdAt,
  };
}

/**
 * The exact payload the content hash covers. The hash itself is excluded, so
 * the same checks and reasons always produce the same bytes and the same
 * sha256.
 */
export function auditCanonicalJson(
  input: CheckInput,
  checks: ClaimCheck[],
  selections: SelectionEntry[],
  createdAt: string,
): string {
  return JSON.stringify(auditOf(input, checks, '', selections, createdAt));
}

export function buildAudit(
  input: CheckInput,
  checks: ClaimCheck[],
  hash: string,
  selections: SelectionEntry[],
  now: string,
): ExportAudit {
  return auditOf(input, checks, hash, selections, now);
}

function isAudit(value: unknown): value is ExportAudit {
  const source = recordOf(value);
  return source.schemaVersion === 1
    && (source.tier === 'internal_brief' || source.tier === 'manuscript_export')
    && source.claimWording === CLAIM_WORDING
    && text(source.contentSha256) !== null
    && text(source.createdAt) !== null
    && Array.isArray(source.limitations)
    && Array.isArray(source.rejectedPackages)
    && Array.isArray(source.selections)
    && Array.isArray(source.checks);
}

/** The appended audits, oldest first. A malformed entry keeps the rest. */
export function readAudits(storage: ExportStorage | null | undefined): ExportAudit[] {
  return list(recordOf(readJson(storage, AUDIT_STORAGE_KEY)).audits).filter(isAudit);
}

/** Append-only: nothing is updated, replaced or deleted. */
export function appendAudit(
  storage: ExportStorage | null | undefined,
  audit: ExportAudit,
): ExportAudit[] {
  const existing = readAudits(storage);
  if (!isAudit(audit)) return existing;
  const next = [...existing, audit];
  writeJson(storage, AUDIT_STORAGE_KEY, { schema: 1, audits: next });
  return next;
}

/** The recorded choice per package; an absent key means nothing was recorded. */
export function readSelections(storage: ExportStorage | null | undefined): SelectionMap {
  const raw = recordOf(recordOf(readJson(storage, SELECTION_STORAGE_KEY)).selections);
  const result: SelectionMap = {};
  for (const [packageId, value] of Object.entries(raw)) {
    const entry = recordOf(value);
    if (entry.status !== 'selected' && entry.status !== 'rejected') continue;
    result[packageId] = { status: entry.status, reason: text(entry.reason) ?? '' };
  }
  return result;
}

/** Persist one package's choice and reason under the documented key. */
export function writeSelection(
  storage: ExportStorage | null | undefined,
  packageId: string,
  entry: SelectionMapEntry,
): SelectionMap {
  const next: SelectionMap = {
    ...readSelections(storage),
    [packageId]: {
      status: entry.status === 'rejected' ? 'rejected' : 'selected',
      reason: typeof entry.reason === 'string' ? entry.reason : '',
    },
  };
  writeJson(storage, SELECTION_STORAGE_KEY, { schema: 1, selections: next });
  return next;
}

// ── The local brief ───────────────────────────────────────────────────────

export interface BriefInput extends CheckInput {
  /** The human's per-package choice, when the caller already has it. */
  selections?: SelectionEntry[];
}

function limitLines(checks: ClaimCheck[]): string[] {
  const open = (Array.isArray(checks) ? checks : []).filter((entry) => entry.status !== 'resolved');
  if (open.length === 0) return ['- 无：七项检查全部 resolved'];
  return open.map((entry) => `- ${entry.id} · ${entry.status} · ${entry.detail}`);
}

/**
 * The downloadable/copyable internal brief: each selected package's own sheet
 * text, the named limitations, the excluded packages with their reasons, the
 * selection reasons, a visible watermark and the fixed claim footer. It is a
 * local record, never a greenhouse authorization.
 */
export function buildInternalBrief(
  input: BriefInput,
  checks: ClaimCheck[],
  hash: string,
  now: string,
  selectionsOverride?: SelectionEntry[],
): string {
  const entries = asSelections(selectionsOverride ?? input?.selections);
  const rejected = new Set(entries.filter((entry) => entry.status === 'rejected').map((entry) => entry.packageId));
  const packages = list(recordOf(input).packages)
    .filter((pkg): pkg is PackageCheckInput => pkg !== null && typeof pkg === 'object' && 'record' in pkg)
    .filter((pkg) => !rejected.has(packageIdOf(pkg)));
  const selected = entries.filter((entry) => entry.status === 'selected');
  const excluded = entries.filter((entry) => entry.status === 'rejected');
  const tier: ExportTier = recordOf(input).tier === 'manuscript_export' ? 'manuscript_export' : 'internal_brief';
  const lines: string[] = [
    '关系智能体 · 内部简报 internal brief',
    `watermark: ${tier} · local draft · 本地草稿 · 不是温室授权`,
    `tier ${tier} · claim wording ${CLAIM_WORDING}`,
    `content sha256 ${hash}`,
    `generated_at ${now}`,
    'q 与 raw p 只能当 screening；registry status 未改变。',
    '这一页是本地记录，不写 registry、不写 policy、不写服务器。',
    '',
  ];
  if (packages.length === 0) {
    lines.push('选中的包：无（没有可导出的本地包草稿）', '');
  } else {
    for (const pkg of packages) {
      lines.push(renderPackageSheet(pkg.record), '----', '');
    }
  }
  lines.push(
    `限制与 caveat（${limitLines(checks).length}）:`,
    ...limitLines(checks),
    '',
    `被排除的包 rejectedPackages（${excluded.length}）:`,
    ...(excluded.length === 0 ? ['- 无'] : excluded.map((entry) => `- ${entry.packageId} · ${entry.reason}`)),
    '',
    `选择理由 selections（${selected.length}）:`,
    ...(selected.length === 0 ? ['- 无'] : selected.map((entry) => `- ${entry.packageId} · ${entry.reason}`)),
    '',
    'screening decision, not experimental validation',
  );
  return lines.join('\n');
}

// ── Hashing ───────────────────────────────────────────────────────────────

/** The content hash: lowercase SHA-256 of the UTF-8 payload. */
export async function sha256Hex(text_: string): Promise<string> {
  return contentSha256(text_);
}
