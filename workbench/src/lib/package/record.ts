// Ticket 01: the local package decision record.
//
// A package is a local construct: one metabolite method, one to three genes, a
// shared control pool, one source batch and the canonical
// hypothesis/revision/floor of every gene. The registry has no package table,
// key or projection, so nothing in this module writes registry, server, policy
// or answer-envelope state (invariant 1 of the NUE package/HITL brief).

import { readJson, writeJson, type LocalRecordStorage } from '../local-record.ts';

export const PACKAGE_GENES_MAX = 3;

export type PackageErrorCode =
  | 'NOT_A_PACKAGE_RECORD'
  | 'TOO_MANY_GENES'
  | 'MIXED_CONDITION'
  | 'DUPLICATE_PAIR'
  | 'MISSING_CANONICAL_REVISION'
  | 'MISSING_CANONICAL_FLOOR'
  | 'MISSING_HUMAN_CONSEQUENCE'
  | 'MISSING_STOPPING_RULE'
  | 'MISSING_OPERATOR'
  | 'MISSING_BUDGET'
  | 'VALIDATED_CLAIM'
  | 'IDENTITY_NOT_CONFIRMED'
  | 'MISSING_METABOLITE'
  | 'MISSING_CONDITION'
  | 'MISSING_GENES';

export interface PackageError {
  code: PackageErrorCode;
  field: string;
  message: string;
}

// `ln` and `paired_response` are different traits, so the caliber is carried
// explicitly: `ln level` is the only caliber a package may hold, while a
// next-season `paired_response` candidate is described as
// `ln→nn response difference` and is refused by the validator.
export type ConditionCaliber = 'ln_level' | 'response_difference';

export type PackageQStatus = 'family_corrected' | 'raw_p_only' | 'not_recorded';

export type PackageDraftState = 'not_assembled' | 'assembled' | 'draft' | 'superseded';

export type PackageExportTier = 'internal_brief' | 'manuscript_export';

export type PackageGeneStatus = 'supported' | 'refuted' | 'inconclusive' | 'not_run' | 'unknown';

export interface PackageMember {
  hypothesisId: string;
  gene: { type: 'gene'; id: string; label: string | null };
  pairKey: string;
  revision: number;
  floor: number;
  status: PackageGeneStatus;
  conditionCaliber: ConditionCaliber;
}

export interface PackageRecord {
  schemaVersion: 1;
  packageId: string;
  metabolite: { type: 'metabolite'; id: string; label: string | null; method: string };
  genes: PackageMember[];
  controlPool: string;
  sourceBatch: string;
  // A valid package is `ln`; the wider type lets the record *describe* a
  // rejected / next-season `paired_response` candidate truthfully instead of
  // mislabelling it as `ln`. The validator is what refuses it.
  condition: 'ln' | 'paired_response';
  conditionCaliber: ConditionCaliber;
  selectionRules: { frozen: boolean; rule: string; exploratoryOnly: boolean };
  qStatus: PackageQStatus;
  n: { analysisN: number | null; nEff: number | null; ciLow: number | null };
  identity: { status: 'confirmed' | 'not_recorded' | 'failed'; missing: string[] };
  consequence: { text: string; source: 'human'; revision: number; basisSha256: string } | null;
  budget: number | null;
  operator: string | null;
  reason: string | null;
  stoppingRule: string | null;
  draftState: PackageDraftState;
  exportTier: PackageExportTier;
  supersedes: string | null;
  createdAt: string;
  updatedAt: string;
}

export function packageKey(metaboliteId: string): string {
  const id = typeof metaboliteId === 'string' ? metaboliteId.trim() : '';
  return id === '' ? 'pkg-not_recorded' : `pkg-${id}`;
}

function record(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function issue(code: PackageErrorCode, field: string, message: string): PackageError {
  return { code, field, message };
}

// The validator never throws: malformed media (a string, a null, a member that
// is not an object) are issues, not exceptions, because the record is read back
// from localStorage where another tab or an older build may have written it.
export function validatePackage(record_: PackageRecord): { ok: boolean; issues: PackageError[] } {
  const issues: PackageError[] = [];
  const source = record(record_);
  if (source.schemaVersion !== 1) {
    issues.push(issue('NOT_A_PACKAGE_RECORD', 'schemaVersion', '包记录必须是 schemaVersion 1 的 package record'));
  }
  if (text(source.packageId) === null) {
    issues.push(issue('NOT_A_PACKAGE_RECORD', 'packageId', '包记录必须带 packageId；没有 id 的记录无法引用'));
  }
  const metabolite = record(source.metabolite);
  if (text(metabolite.id) === null) {
    issues.push(issue('MISSING_METABOLITE', 'metabolite.id', '包必须锁定一个代谢物 id'));
  }
  if (text(metabolite.method) === null) {
    issues.push(issue('MISSING_METABOLITE', 'metabolite.method', '一个包只能有一个代谢物方法，且必须写明'));
  }

  const genes = list(source.genes);
  if (genes.length === 0) {
    issues.push(issue('MISSING_GENES', 'genes', '一个包至少要有 1 个基因'));
  }
  if (genes.length > PACKAGE_GENES_MAX) {
    issues.push(issue(
      'TOO_MANY_GENES',
      'genes',
      `一个包最多 ${PACKAGE_GENES_MAX} 个基因，实际 ${genes.length} 个`,
    ));
  }

  const condition = text(source.condition);
  if (condition === null) {
    issues.push(issue('MISSING_CONDITION', 'condition', '包必须写明条件'));
  } else if (condition !== 'ln') {
    issues.push(issue(
      'MIXED_CONDITION',
      'condition',
      `本季是 ln-only 温室，condition=${condition} 不能进包`,
    ));
  }

  const caliber = text(source.conditionCaliber);
  if (caliber === null) {
    issues.push(issue('MISSING_CONDITION', 'conditionCaliber', '包必须写明条件口径'));
  } else if (caliber !== 'ln_level') {
    issues.push(issue(
      'MIXED_CONDITION',
      'conditionCaliber',
      `包级口径只能是 ln_level；ln→nn response difference 是另一个性状`,
    ));
  }

  // The identity gate is a package-level gate, not a display label: an
  // unconfirmed (or never read) metabolite identity cannot become a package
  // record, so the validator fails closed and lists what is missing.
  const identity = record(source.identity);
  const identityStatus = text(identity.status);
  if (identityStatus !== 'confirmed') {
    const identityMissing = list(identity.missing)
      .map((entry) => text(entry))
      .filter((entry): entry is string => entry !== null);
    issues.push(issue(
      'IDENTITY_NOT_CONFIRMED',
      'identity',
      `identity 未确认（${identityStatus ?? 'not_recorded'}）：`
        + `${identityMissing.length === 0 ? 'not_recorded' : identityMissing.join('、')}；未确认的代谢物身份不能写进包记录`,
    ));
  }

  const hypothesisIds = new Set<string>();
  const pairKeys = new Set<string>();
  genes.forEach((item, index) => {
    const member = record(item);
    const hypothesisId = text(member.hypothesisId);
    const field = hypothesisId ?? `genes[${index}]`;

    const revision = finite(member.revision);
    if (revision === null || !Number.isInteger(revision) || revision < 1) {
      issues.push(issue(
        'MISSING_CANONICAL_REVISION',
        field,
        `假设 ${field} 缺少 canonical revision（整数且 ≥ 1）；签的是 r? 与种的是 r? 必须一致`,
      ));
    }
    if (finite(member.floor) === null) {
      issues.push(issue(
        'MISSING_CANONICAL_FLOOR',
        field,
        `假设 ${field} 缺少 canonical floor（数值）；没有 floor 就没有决策规则`,
      ));
    }
    const memberCaliber = text(member.conditionCaliber);
    if (memberCaliber !== null && memberCaliber !== 'ln_level') {
      issues.push(issue(
        'MIXED_CONDITION',
        field,
        `假设 ${field} 的口径是 ln→nn response difference，不是 ln level；不能混进 ln-only 包`,
      ));
    }

    const pairKey = text(member.pairKey);
    const duplicatePair = pairKey !== null && pairKeys.has(pairKey);
    if (hypothesisId !== null && hypothesisIds.has(hypothesisId)) {
      issues.push(issue(
        'DUPLICATE_PAIR',
        field,
        `假设 ${hypothesisId} 被重复计入同一个包`,
      ));
    } else if (duplicatePair) {
      issues.push(issue(
        'DUPLICATE_PAIR',
        field,
        `同一 pair ${pairKey} 被重复计入同一个包`,
      ));
    }
    if (hypothesisId !== null) hypothesisIds.add(hypothesisId);
    if (pairKey !== null) pairKeys.add(pairKey);
  });

  const memberRevisions = new Set<number>();
  for (const item of genes) {
    const revision = finite(record(item).revision);
    if (revision !== null && Number.isInteger(revision) && revision >= 1) memberRevisions.add(revision);
  }

  const consequence = record(source.consequence);
  const consequenceText = text(consequence.text);
  if (Object.keys(consequence).length === 0) {
    issues.push(issue(
      'MISSING_HUMAN_CONSEQUENCE',
      'consequence',
      '每个要种的 revision 需要一条 source=human 的 consequence；registry 里 0 条不等于可以省略',
    ));
  } else {
    if (consequence.source !== 'human') {
      issues.push(issue(
        'MISSING_HUMAN_CONSEQUENCE',
        'consequence',
        'consequence 必须由人写下（source: human），系统不替人补',
      ));
    }
    if (consequenceText === null) {
      issues.push(issue('MISSING_HUMAN_CONSEQUENCE', 'consequence.text', 'consequence 正文不能为空'));
    }
    const consequenceRevision = finite(consequence.revision);
    if (
      consequenceRevision === null
      || !Number.isInteger(consequenceRevision)
      || consequenceRevision < 1
      || !memberRevisions.has(consequenceRevision)
    ) {
      issues.push(issue(
        'MISSING_HUMAN_CONSEQUENCE',
        'consequence.revision',
        'consequence 必须钉在一个成员的 canonical revision 上；签的是 r? 与种的是 r? 必须一致',
      ));
    }
  }

  if (source.draftState === 'draft') {
    if (finite(source.budget) === null) {
      issues.push(issue('MISSING_BUDGET', 'budget', '起草（draft）必须写明 budget'));
    }
    if (text(source.operator) === null) {
      issues.push(issue('MISSING_OPERATOR', 'operator', '起草（draft）必须写明 operator'));
    }
    if (text(source.stoppingRule) === null) {
      issues.push(issue('MISSING_STOPPING_RULE', 'stoppingRule', '起草（draft）必须写明 stopping rule'));
    }
  }

  if (consequenceText !== null && assertsValidation(consequenceText)) {
    issues.push(issue(
      'VALIDATED_CLAIM',
      'consequence.text',
      'consequence 把筛选说成实验验证；本季只能说 screening decision',
    ));
  }
  const reason = text(source.reason);
  if (reason !== null && assertsValidation(reason)) {
    issues.push(issue(
      'VALIDATED_CLAIM',
      'reason',
      'reason 把筛选说成实验验证；本季只能说 screening decision',
    ));
  }

  return { ok: issues.length === 0, issues };
}

// The exact negation phrases are removed before matching, so the fixed sheet
// footer ("screening decision, not experimental validation") and a "未经验证"
// checkbox never count as a claim. Everything else that asserts validation is
// refused: this season's packages are a screening decision made on
// nonexperimental evidence. The export claim check imports this same list, so
// the record validator and the forbidden-wording scan share one negation rule.
export const CLAIM_NEGATIONS: ReadonlyArray<string> = [
  'not experimentally validated',
  'not experimental validation',
  '未经验证',
];

const CLAIM_PATTERNS = [
  /experimental(?:ly)?\s+validat/i,
  /wet-?lab\s+validat/i,
  /实验验证/,
  /实验证实/,
  /已验证/,
];

function assertsValidation(value: string): boolean {
  let stripped = value;
  for (const phrase of CLAIM_NEGATIONS) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    stripped = stripped.replace(new RegExp(escaped, 'gi'), ' ');
  }
  return CLAIM_PATTERNS.some((pattern) => pattern.test(stripped));
}

const SHEET_FOOTER = 'screening decision, not experimental validation';

const DRAFT_STATE_TEXT: Record<PackageDraftState, string> = {
  not_assembled: 'not_assembled（未组包）',
  assembled: 'assembled（已组包，未起草）',
  draft: 'draft（本地草稿）',
  superseded: 'superseded（已作废，被同 package 的新记录替代）',
};

function numberText(value: number | null): string {
  return value === null ? 'not_recorded' : String(value);
}

export function conditionCaliberLabel(value: unknown): string {
  if (value === 'ln_level') return 'ln level';
  if (value === 'response_difference') return 'ln→nn response difference';
  return 'not_recorded';
}

// The fixed vocabulary: the `condition` value is never printed bare. `ln` is
// `ln level`; `paired_response` is `ln→nn response difference` (a different
// trait, not "both conditions hold").
export function conditionLabel(value: unknown): string {
  if (value === 'ln') return 'ln level';
  if (value === 'paired_response') return 'ln→nn response difference';
  return 'not_recorded';
}

export function qStatusLabel(value: unknown): string {
  if (value === 'family_corrected') return 'q family-corrected';
  if (value === 'raw_p_only') return 'q raw_p_only（screening only，未做 family 校正）';
  // Absent or unrecognized is not zero and not a pass.
  return 'q not recorded';
}

function identityText(value: unknown): string {
  if (value === 'confirmed' || value === 'failed') return value;
  return 'not_recorded';
}

function draftStateText(value: unknown): string {
  return value === 'not_assembled' || value === 'assembled' || value === 'draft' || value === 'superseded'
    ? DRAFT_STATE_TEXT[value]
    : 'not_recorded';
}

function selectionText(rules: Record<string, any>): string {
  const rule = text(rules.rule) ?? 'not_recorded';
  return `frozen=${rules.frozen === true} · exploratoryOnly=${rules.exploratoryOnly === true} · ${rule}`;
}

function geneLine(member: Record<string, any>, index: number): string {
  const gene = record(member.gene);
  const revision = finite(member.revision);
  return [
    `  ${index + 1}. ${text(gene.id) ?? 'gene not_recorded'}`,
    `hypothesis ${text(member.hypothesisId) ?? 'not_recorded'}`,
    `revision ${revision === null ? 'not_recorded' : `r${revision}`}`,
    `floor ${numberText(finite(member.floor))}`,
    `status ${text(member.status) ?? 'unknown'}`,
  ].join(' · ');
}

export function renderPackageSheet(record_: PackageRecord): string {
  const source = record(record_);
  const metabolite = record(source.metabolite);
  const genes = list(source.genes).map(record);
  const n = record(source.n);
  const identity = record(source.identity);
  const consequence = record(source.consequence);
  const missing = list(identity.missing)
    .map((entry) => text(entry))
    .filter((entry): entry is string => entry !== null);

  const lines = [
    '关系智能体 · 本地包记录',
    `package: ${text(source.packageId) ?? 'not_recorded'}`,
    `metabolite: ${text(metabolite.id) ?? 'not_recorded'} · label: ${text(metabolite.label) ?? 'not_recorded'}`,
    `代谢物方法: ${text(metabolite.method) ?? 'not_recorded'}`,
    `条件: ${conditionLabel(source.condition)}`,
    `条件口径: ${conditionCaliberLabel(source.conditionCaliber)}`,
    `q 状态: ${qStatusLabel(source.qStatus)}`,
    `分析 n: ${numberText(finite(n.analysisN))} · n_eff: ${numberText(finite(n.nEff))} · CI 下界: ${numberText(finite(n.ciLow))}`,
    `identity: ${identityText(identity.status)} · 缺失: ${missing.length === 0 ? '无' : missing.join('、')}`,
    `来源批次: ${text(source.sourceBatch) ?? 'not_recorded'}`,
    `对照池: ${text(source.controlPool) ?? 'not_recorded'}`,
    `选择规则: ${selectionText(record(source.selectionRules))}`,
    `基因（${genes.length}/${PACKAGE_GENES_MAX}）:`,
    ...genes.map((member, index) => geneLine(member, index)),
    `human consequence: ${text(consequence.text) ?? 'not_recorded'}`,
    `  revision ${finite(consequence.revision) === null ? 'not_recorded' : `r${finite(consequence.revision)}`}`
      + ` · basis sha256 ${text(consequence.basisSha256) ?? 'not_recorded'}`,
    `budget: ${numberText(finite(source.budget))} · operator: ${text(source.operator) ?? 'not_recorded'}`,
    `reason: ${text(source.reason) ?? 'not_recorded'}`,
    `stopping rule: ${text(source.stoppingRule) ?? 'not_recorded'}`,
    `本地状态: ${draftStateText(source.draftState)} · local draft（本地草稿，不构成温室授权）`,
    `export tier: ${text(source.exportTier) ?? 'not_recorded'}`,
    'registry: 本地构造；registry 没有 package 对象，授权在系统外（A4 打印 + 温室签收 + 实验室笔记本签名）',
    SHEET_FOOTER,
  ];
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Local storage. The workbench writes only these two documented keys; there is
// no registry, server, policy or answer-envelope write anywhere in this module.
// ---------------------------------------------------------------------------

export const PACKAGE_RECORDS_KEY = 'genieyumi.package.records.v1';
export const PACKAGE_ASSEMBLY_KEY = 'genieyumi.package.assembly.v1';

export type PackageStorage = LocalRecordStorage;

export interface Assembly {
  metaboliteId: string;
  label: string | null;
  method: string;
  genes: string[];
  updatedAt: string;
}

export type AssemblyMap = Record<string, Assembly>;

function isPackageRecord(value: unknown): value is PackageRecord {
  const source = record(value);
  return source.schemaVersion === 1 && text(source.packageId) !== null;
}

export function readPackageRecords(storage: PackageStorage | null | undefined): PackageRecord[] {
  const parsed = record(readJson(storage, PACKAGE_RECORDS_KEY));
  return list(parsed.records).filter(isPackageRecord);
}

/** A refused append: the record was not written and the issues say why. */
export class PackageRecordRejected extends Error {
  readonly issues: PackageError[];

  constructor(issues: PackageError[]) {
    super(`package record rejected: ${issues.map((entry) => entry.code).join(', ')}`);
    this.name = 'PackageRecordRejected';
    this.issues = issues;
  }
}

// Append-only: a new record is added, and the record it supersedes is kept in
// place with draftState 'superseded'. Nothing is ever updated or deleted, and
// an invalid record is refused before anything is written: the validator is
// the one gate the storage layer may not skip.
export function appendPackageRecord(
  storage: PackageStorage | null | undefined,
  record_: PackageRecord,
): PackageRecord[] {
  const existing = readPackageRecords(storage);
  const validation = validatePackage(record_);
  if (!validation.ok) throw new PackageRecordRejected(validation.issues);
  const supersededId = text(record_.supersedes);
  const next = existing.map((entry) => (
    supersededId !== null && entry.packageId === supersededId && entry.draftState !== 'superseded'
      ? { ...entry, draftState: 'superseded' as PackageDraftState }
      : entry
  ));
  next.push(record_);
  writeJson(storage, PACKAGE_RECORDS_KEY, { schema: 1, records: next });
  return next;
}

export function readAssembly(storage: PackageStorage | null | undefined): AssemblyMap {
  const assemblies = record(record(readJson(storage, PACKAGE_ASSEMBLY_KEY)).assemblies);
  const result: AssemblyMap = {};
  for (const [key, value] of Object.entries(assemblies)) {
    const entry = record(value);
    const metaboliteId = text(entry.metaboliteId);
    const method = text(entry.method);
    const updatedAt = text(entry.updatedAt);
    if (metaboliteId === null || method === null || updatedAt === null) continue;
    if (!Array.isArray(entry.genes)) continue;
    const genes = list(entry.genes).map((gene) => text(gene));
    if (genes.some((gene) => gene === null)) continue;
    result[key] = {
      metaboliteId,
      label: text(entry.label),
      method,
      genes: genes as string[],
      updatedAt,
    };
  }
  return result;
}

export function writeAssembly(storage: PackageStorage | null | undefined, map: AssemblyMap): void {
  writeJson(storage, PACKAGE_ASSEMBLY_KEY, { schema: 1, assemblies: map });
}
