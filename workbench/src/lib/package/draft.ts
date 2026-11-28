// Ticket 06: the package draft, the human consequence and the revision pin.
//
// A package draft is complete only when every field below is recorded and every
// selected gene is pinned at *its own* current revision. Members may sit on
// different revisions (a gene advanced to r3 while another stayed on r2), so
// the pin is per member: the package-level `consequence.revision` is the
// highest member revision, and a member that moved after the draft was written
// makes the whole draft stale until the human re-pins it. The draft is a local
// record (`local draft`, 本地草稿): it is not a sign-off and not greenhouse
// authorization, and nothing here writes the registry, the server, a policy
// file or an answer envelope.
//
// Two optional fields carry context that is not typed into the form:
//   - `identity` is the axis identity gate (`identityFacts`); a gate that was
//     never read fails closed, so an unchecked identity never unblocks a draft.
//   - `pinnedMembers` is the revision each member was pinned at when the
//     consequence was written. A fresh form pins the members' current
//     revisions; a saved draft keeps its own member revisions until the human
//     explicitly re-pins it.

import type { PackageSelection } from './candidates.ts';
import {
  PACKAGE_GENES_MAX,
  packageKey,
  type PackageGeneStatus,
  type PackageMember,
  type PackageQStatus,
  type PackageRecord,
} from './record.ts';
import { conditionShape, hypothesisStatus, type HypothesisDetail } from '../hypothesis/ledger.ts';
import { evidenceStrip, pairKeyOf, primaryInvestigationOf, qStatusOfRun } from '../hypothesis/facts.ts';
import type { IdentityFacts } from '../hypothesis/identity.ts';

/** The exact checkbox the human must tick; it is never pre-ticked. */
export const CONFIRMATION_TEXT = '我确认这个包没有经过实验验证';

export type DraftIssueCode =
  | 'NOT_ASSEMBLED'
  | 'MISSING_METHOD'
  | 'MISSING_SELECTION_RULE'
  | 'IDENTITY_BLOCKED'
  | 'MIXED_CONDITION'
  | 'OVER_CAP'
  | 'MISSING_BUDGET'
  | 'MISSING_OPERATOR'
  | 'MISSING_REASON'
  | 'MISSING_STOPPING_RULE'
  | 'MISSING_CONFIRMATION'
  | 'MISSING_CONSEQUENCE'
  | 'REVISION_NOT_PINNED'
  | 'MEMBER_NOT_RECORDED';

/** One member revision as the draft recorded it (a saved record's gene). */
export interface PinnedMember {
  geneId: string;
  revision: number;
}

/** A member whose current revision is not the revision the draft records. */
export interface StaleMember {
  geneId: string;
  /** The revision the draft records, or null when it records none for the gene. */
  pinned: number | null;
  /** The member's current revision. */
  current: number;
}

export interface DraftInput {
  budget: string;
  operator: string;
  reason: string;
  stoppingRule: string;
  method: string;
  selectionRule: string;
  consequenceText: string;
  notValidated: boolean;
  /** The axis identity gate; `null`/absent fails closed as `IDENTITY_BLOCKED`. */
  identity?: IdentityFacts | null;
  /** The package-level revision the consequence was written against. */
  pinnedRevision?: number | null;
  /** The member revisions the draft recorded; absent pins the current ones. */
  pinnedMembers?: ReadonlyArray<PinnedMember> | null;
}

export interface DraftIssue {
  code: DraftIssueCode;
  field: string;
  message: string;
}

export interface DraftCheck {
  ok: boolean;
  issues: DraftIssue[];
}

export interface PinState {
  /** The revision the draft is pinned at (the highest member revision), or null. */
  pinned: number | null;
  /** The newest member current revision, or null when no detail was read. */
  current: number | null;
  /** A member's current revision differs from the revision the draft records. */
  stale: boolean;
  basisSha256: string | null;
  hashSource: 'registry' | 'local' | 'not_recorded';
}

function recordOf(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** A field that is blank or the explicit `not_recorded` token counts as absent. */
function missingField(value: unknown): boolean {
  const trimmed = text(value);
  return trimmed === null || trimmed === 'not_recorded';
}

function issue(code: DraftIssueCode, field: string, message: string): DraftIssue {
  return { code, field, message };
}

function selectedGenes(selection: PackageSelection | null | undefined): string[] {
  const genes = selection?.genes;
  if (!Array.isArray(genes)) return [];
  return genes.filter((gene): gene is string => typeof gene === 'string' && gene.trim() !== '');
}

function detailOf(
  details: Map<string, HypothesisDetail> | null | undefined,
  geneId: string,
): HypothesisDetail | null {
  if (details === null || details === undefined) return null;
  const detail = details.get(geneId);
  return detail === null || detail === undefined ? null : detail;
}

function currentRevision(detail: HypothesisDetail | null): number | null {
  if (detail === null) return null;
  const revision = finite(detail.current_revision?.revision) ?? finite(detail.hypothesis?.current_revision);
  return revision !== null && Number.isInteger(revision) && revision >= 1 ? revision : null;
}

function decisionSpecOf(detail: HypothesisDetail): Record<string, any> {
  return recordOf(detail.current_revision?.decision_spec);
}

function floorOf(detail: HypothesisDetail): number | null {
  const decision = recordOf(recordOf(decisionSpecOf(detail).primary).decision);
  return finite(decision.min_effect) ?? finite(detail.hypothesis?.floor);
}

function geneLabelOf(detail: HypothesisDetail, geneId: string): string | null {
  for (const endpoint of [detail.pair?.src, detail.pair?.dst]) {
    if (endpoint === null || endpoint === undefined) continue;
    if (endpoint.type === 'gene' && endpoint.id === geneId) {
      const label = text(endpoint.label);
      if (label !== null) return label;
    }
  }
  return null;
}

/**
 * `basisHash` of one decision spec: canonical JSON (sorted keys, no spaces, no
 * escaped non-ASCII) hashed as UTF-8 SHA-256. The same input always yields the
 * same hex, in the browser and in a test.
 */
export function basisHash(decisionSpec: unknown): string {
  return sha256Hex(canonicalJson(decisionSpec));
}

function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  if (typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const keys = Object.keys(source).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(source[key])}`).join(',')}}`;
  }
  // Functions and symbols have no JSON form; they collapse to null instead of
  // making the hash depend on the engine.
  return 'null';
}

// A synchronous SHA-256, because `basisHash` runs in the browser render path
// (Web Crypto is async) and in Node tests without a DOM.
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function rotr(value: number, shift: number): number {
  return ((value >>> shift) | (value << (32 - shift))) >>> 0;
}

function utf8Bytes(value: string): number[] {
  const bytes: number[] = [];
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return bytes;
}

function sha256Hex(value: string): string {
  const bytes = utf8Bytes(value);
  const bitLength = bytes.length * 8;
  const padded = bytes.slice();
  padded.push(0x80);
  while (padded.length % 64 !== 56) padded.push(0);
  const high = Math.floor(bitLength / 0x100000000);
  const low = bitLength >>> 0;
  padded.push((high >>> 24) & 0xff, (high >>> 16) & 0xff, (high >>> 8) & 0xff, high & 0xff);
  padded.push((low >>> 24) & 0xff, (low >>> 16) & 0xff, (low >>> 8) & 0xff, low & 0xff);

  const hash = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const schedule = new Array<number>(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      const at = offset + index * 4;
      schedule[index] = ((padded[at] << 24) | (padded[at + 1] << 16) | (padded[at + 2] << 8) | padded[at + 3]) >>> 0;
    }
    for (let index = 16; index < 64; index += 1) {
      const s0 = rotr(schedule[index - 15], 7) ^ rotr(schedule[index - 15], 18) ^ (schedule[index - 15] >>> 3);
      const s1 = rotr(schedule[index - 2], 17) ^ rotr(schedule[index - 2], 19) ^ (schedule[index - 2] >>> 10);
      schedule[index] = (schedule[index - 16] + s0 + schedule[index - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let index = 0; index < 64; index += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[index] + schedule[index]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    const round = [a, b, c, d, e, f, g, h];
    for (let index = 0; index < 8; index += 1) hash[index] = (hash[index] + round[index]) >>> 0;
  }
  return hash.map((entry) => entry.toString(16).padStart(8, '0')).join('');
}

/**
 * The member whose current revision the package consequence pins: the highest
 * current revision, first in selection order when two members tie. The basis
 * hash is that member's decision spec, so the printed revision and the printed
 * hash always describe the same revision.
 */
export function basisDetail(details: ReadonlyArray<HypothesisDetail>): HypothesisDetail | null {
  let chosen: HypothesisDetail | null = null;
  let chosenRevision: number | null = null;
  for (const detail of details) {
    const revision = currentRevision(detail);
    if (revision === null) continue;
    if (chosenRevision === null || revision > chosenRevision) {
      chosen = detail;
      chosenRevision = revision;
    }
  }
  return chosen;
}

/**
 * The members whose current revision is not the revision the draft records.
 * A member the draft never recorded (a gene added after the save) is stale too:
 * `pinned` is null for it.
 */
export function staleMembers(
  details: Map<string, HypothesisDetail> | null | undefined,
  memberRevisions: ReadonlyArray<PinnedMember> | null | undefined,
): StaleMember[] {
  if (details === null || details === undefined) return [];
  const recorded = new Map<string, number>();
  for (const member of memberRevisions ?? []) {
    const geneId = text(member?.geneId);
    const revision = finite(member?.revision);
    if (geneId === null || revision === null || !Number.isInteger(revision) || revision < 1) continue;
    recorded.set(geneId, revision);
  }
  if (recorded.size === 0) return [];
  const stale: StaleMember[] = [];
  for (const [geneId, detail] of details) {
    const current = currentRevision(detail);
    if (current === null) continue;
    const pinned = recorded.get(geneId);
    if (pinned === undefined) {
      stale.push({ geneId, pinned: null, current });
      continue;
    }
    if (pinned !== current) stale.push({ geneId, pinned, current });
  }
  return stale;
}

/**
 * The pin of a selected gene set, per member. A draft is pinned when every
 * member detail exists with a current revision and every member's current
 * revision is the revision the draft records; `pinned` is then the highest of
 * those revisions. `memberRevisions` is the saved draft's own member list —
 * absent for a fresh draft, which records what it reads. The basis hash
 * prefers the registry's own `decision_spec.consequence.basis_spec_sha256`
 * (when that block was written against the basis member's current revision)
 * and otherwise hashes that member's current decision spec locally.
 */
export function pinState(
  details: Map<string, HypothesisDetail> | null | undefined,
  revision: number | null | undefined,
  memberRevisions: ReadonlyArray<PinnedMember> | null | undefined = null,
): PinState {
  const members = details === null || details === undefined ? new Map<string, HypothesisDetail>() : details;
  const current = new Map<string, number>();
  for (const [geneId, detail] of members) {
    const value = currentRevision(detail);
    if (value !== null) current.set(geneId, value);
  }
  const latest = current.size === 0 ? null : Math.max(...current.values());

  const recorded = new Map<string, number>();
  for (const member of memberRevisions ?? []) {
    const geneId = text(member?.geneId);
    const value = finite(member?.revision);
    if (geneId === null || value === null || !Number.isInteger(value) || value < 1) continue;
    recorded.set(geneId, value);
  }
  // A fresh draft has no saved member list: it records the revisions it reads.
  const expected = recorded.size === 0 ? current : recorded;
  const expectedLatest = expected.size === 0 ? null : Math.max(...expected.values());
  const target = finite(revision);
  const targetHolds = target === null || !Number.isInteger(target) || target < 1
    ? null
    : target;
  const complete = members.size > 0 && current.size === members.size && expected.size === members.size;
  const everyMemberCurrent = complete
    && [...current.entries()].every(([geneId, value]) => expected.get(geneId) === value);
  const holds = everyMemberCurrent
    && latest !== null
    && expectedLatest === latest
    && (targetHolds === null || targetHolds === expectedLatest);
  const pinned = holds ? expectedLatest : null;

  const basis = basisDetail([...members.values()]);
  if (basis === null) {
    return { pinned, current: latest, stale: pinned === null && latest !== null, basisSha256: null, hashSource: 'not_recorded' };
  }
  const basisRevision = currentRevision(basis);
  const spec = decisionSpecOf(basis);
  const consequence = recordOf(spec.consequence);
  const registryHash = text(consequence.basis_spec_sha256);
  if (registryHash !== null && basisRevision !== null && finite(consequence.basis_revision) === basisRevision) {
    return {
      pinned,
      current: latest,
      stale: pinned === null && latest !== null,
      basisSha256: registryHash,
      hashSource: 'registry',
    };
  }
  return {
    pinned,
    current: latest,
    stale: pinned === null && latest !== null,
    basisSha256: basisHash(spec),
    hashSource: 'local',
  };
}

function budgetNumber(value: unknown): number | null {
  const raw = text(value);
  if (raw === null) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/** The member a package's minimum analysis n belongs to, in selection order. */
function minimumNMember(genes: string[], details: Map<string, HypothesisDetail>): {
  member: HypothesisDetail;
  strip: ReturnType<typeof evidenceStrip>;
} | null {
  let chosen: { member: HypothesisDetail; strip: ReturnType<typeof evidenceStrip> } | null = null;
  for (const gene of genes) {
    const detail = detailOf(details, gene);
    if (detail === null) continue;
    const strip = evidenceStrip(detail);
    if (strip.n.analysisN === null) continue;
    if (chosen === null || strip.n.analysisN < (chosen.strip.n.analysisN ?? Number.POSITIVE_INFINITY)) {
      chosen = { member: detail, strip };
    }
  }
  return chosen;
}

function aggregateQ(genes: string[], details: Map<string, HypothesisDetail>): PackageQStatus {
  const statuses = genes.map((gene) => {
    const detail = detailOf(details, gene);
    return detail === null ? 'not_recorded' : qStatusOfRun(primaryRunOf(detail));
  });
  if (statuses.includes('not_recorded')) return 'not_recorded';
  if (statuses.includes('raw_p_only')) return 'raw_p_only';
  return 'family_corrected';
}

/**
 * The latest run of the current revision's primary investigation — the same
 * run the evidence strip reads. An older revision is never mixed in.
 */
function primaryRunOf(detail: HypothesisDetail): Record<string, any> | null {
  const investigation = primaryInvestigationOf(detail);
  if (investigation === null) return null;
  const latest = recordOf(investigation.latest_run);
  if (Object.keys(latest).length > 0) return latest;
  const runs = Array.isArray(investigation.runs) ? investigation.runs : [];
  const first = runs.find((run) => run !== null && typeof run === 'object');
  return first === undefined ? null : first as Record<string, any>;
}

function memberStatus(detail: HypothesisDetail): PackageGeneStatus {
  const status = hypothesisStatus(detail.hypothesis);
  if (status === 'supported' || status === 'refuted' || status === 'inconclusive' || status === 'not_run') {
    return status;
  }
  return 'unknown';
}

function identityOf(facts: IdentityFacts | null | undefined): PackageRecord['identity'] {
  if (facts === null || facts === undefined) {
    return { status: 'not_recorded', missing: ['identity not_recorded'] };
  }
  return { status: facts.blocked ? 'failed' : 'confirmed', missing: [...facts.missing] };
}

/**
 * The draft completeness check. It never throws and never writes: every
 * missing item is a named issue, in a fixed order, so the form can list them
 * and disable the save button.
 */
export function checkDraft(
  selection: PackageSelection,
  details: Map<string, HypothesisDetail>,
  input: DraftInput,
  now: string,
): DraftCheck {
  // The timestamp is carried by the signature (the record builder uses it) but
  // the check itself is time-independent: the same inputs always give the same
  // verdict.
  void now;
  const issues: DraftIssue[] = [];
  const genes = selectedGenes(selection);

  if (genes.length === 0) {
    return { ok: false, issues: [issue('NOT_ASSEMBLED', 'genes', '还没有选到任何基因：包未组装，不能起草')] };
  }
  if (genes.length > PACKAGE_GENES_MAX) {
    issues.push(issue('OVER_CAP', 'genes', `一个包最多 ${PACKAGE_GENES_MAX} 个基因，实际 ${genes.length} 个`));
  }

  if (missingField(input.method)) {
    issues.push(issue(
      'MISSING_METHOD',
      'method',
      '起草必须写明代谢物方法；not_recorded 不算方法，assembly 的占位值要在草稿里补上',
    ));
  }
  if (missingField(input.selectionRule)) {
    issues.push(issue(
      'MISSING_SELECTION_RULE',
      'selectionRule',
      '起草必须写明这条 B 选择规则；它是 exploratory，不是 pre-registered，但规则本身必须冻结并写明',
    ));
  }
  if (budgetNumber(input.budget) === null) {
    issues.push(issue('MISSING_BUDGET', 'budget', '起草必须写明 budget（非负数字）'));
  }
  if (missingField(input.operator)) {
    issues.push(issue('MISSING_OPERATOR', 'operator', '起草必须写明 operator'));
  }
  if (missingField(input.reason)) {
    issues.push(issue('MISSING_REASON', 'reason', '起草必须写明 reason：为什么占这个名额'));
  }
  if (missingField(input.stoppingRule)) {
    issues.push(issue('MISSING_STOPPING_RULE', 'stoppingRule', '起草必须写明 stopping rule'));
  }
  if (missingField(input.consequenceText)) {
    issues.push(issue(
      'MISSING_CONSEQUENCE',
      'consequence.text',
      '起草必须由人写下 human consequence；registry 里 0 条不等于可以省略',
    ));
  }

  let membersRecorded = true;
  for (const gene of genes) {
    const detail = detailOf(details, gene);
    if (detail === null) {
      membersRecorded = false;
      issues.push(issue('MEMBER_NOT_RECORDED', gene, `基因 ${gene} 的假设详情没有取到（not_recorded），不能起草`));
      continue;
    }
    if (currentRevision(detail) === null) {
      membersRecorded = false;
      issues.push(issue('MEMBER_NOT_RECORDED', `${gene}.revision`, `基因 ${gene} 没有 canonical revision，不能起草`));
    }
    if (floorOf(detail) === null) {
      membersRecorded = false;
      issues.push(issue('MEMBER_NOT_RECORDED', `${gene}.floor`, `基因 ${gene} 没有 canonical floor，不能起草`));
    }
    if (detail.condition === 'paired_response' || detail.condition === 'nn') {
      membersRecorded = false;
      issues.push(issue(
        'MIXED_CONDITION',
        `${gene}.condition`,
        `基因 ${gene} 是 ${conditionShape(detail.condition).label}，不是 ln level；本季 ln-only 包不收`,
      ));
    }
  }

  if (membersRecorded) {
    const pin = pinState(details, input.pinnedRevision, input.pinnedMembers);
    if (pin.pinned === null) {
      const stale = staleMembers(details, input.pinnedMembers);
      const named = stale.length === 0
        ? ''
        : `：${stale.map((member) => `${member.geneId} ${member.pinned === null ? 'r not_recorded' : `r${member.pinned}`} → r${member.current}`).join('、')}`;
      issues.push(issue(
        'REVISION_NOT_PINNED',
        'consequence.revision',
        `新 revision r${String(pin.current)} 尚未 pin${named}；consequence 钉在每个成员各自的当前 revision 上`,
      ));
    }
  }

  if (input.notValidated !== true) {
    issues.push(issue(
      'MISSING_CONFIRMATION',
      'notValidated',
      `必须勾选「${CONFIRMATION_TEXT}」才能保存草稿`,
    ));
  }

  const identity = input.identity ?? null;
  if (identity === null) {
    issues.push(issue(
      'IDENTITY_BLOCKED',
      'identity',
      'identity 门没有取到（not_recorded）：未确认的 identity 不能起草',
    ));
  } else if (identity.blocked) {
    issues.push(issue(
      'IDENTITY_BLOCKED',
      'identity',
      `identity 未确认：${identity.missing.join('、') || 'not_recorded'}`,
    ));
  }

  return { ok: issues.length === 0, issues };
}

export class DraftBuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DraftBuildError';
  }
}

/**
 * The record a completed draft persists. It throws only on an impossible
 * state (no genes, a missing member detail, an unpinned revision, no basis
 * hash): user-editable values are carried as data, so `validatePackage`
 * reports them instead of the builder guessing.
 */
export function buildDraftRecord(
  selection: PackageSelection,
  details: Map<string, HypothesisDetail>,
  input: DraftInput,
  now: string,
): PackageRecord {
  const genes = selectedGenes(selection);
  if (genes.length === 0) throw new DraftBuildError('a package draft needs at least one gene');
  if (genes.length > PACKAGE_GENES_MAX) {
    throw new DraftBuildError(`a package draft holds at most ${PACKAGE_GENES_MAX} genes`);
  }
  const metaboliteId = text(selection?.metaboliteId);
  if (metaboliteId === null) throw new DraftBuildError('a package draft needs one metabolite axis');

  const members: PackageMember[] = genes.map((gene) => {
    const detail = detailOf(details, gene);
    if (detail === null) throw new DraftBuildError(`gene ${gene} has no detail payload`);
    const revision = currentRevision(detail);
    if (revision === null) throw new DraftBuildError(`gene ${gene} has no canonical revision`);
    const floor = floorOf(detail);
    if (floor === null) throw new DraftBuildError(`gene ${gene} has no canonical floor`);
    // An `ln` package holds `ln level` members only: a recorded non-ln
    // condition is a different trait and is refused here, not relabelled.
    if (detail.condition === 'paired_response' || detail.condition === 'nn') {
      throw new DraftBuildError(
        `gene ${gene} is ${conditionShape(detail.condition).label}, not ln level; it cannot enter an ln-only package`,
      );
    }
    return {
      hypothesisId: text(detail.hypothesis?.hypothesis_id) ?? 'not_recorded',
      gene: { type: 'gene', id: gene, label: geneLabelOf(detail, gene) },
      pairKey: pairKeyOf(detail.pair) ?? `gene:${gene}>metabolite:${metaboliteId}`,
      revision,
      floor,
      status: memberStatus(detail),
      conditionCaliber: 'ln_level',
    };
  });

  const pin = pinState(details, input.pinnedRevision, input.pinnedMembers);
  if (pin.pinned === null) {
    throw new DraftBuildError(`the draft is not pinned: 新 revision r${String(pin.current)} 尚未 pin`);
  }
  if (pin.basisSha256 === null) throw new DraftBuildError('the basis hash is not_recorded');

  const lowest = minimumNMember(genes, details);
  const consequenceText = text(input.consequenceText);

  return {
    schemaVersion: 1,
    packageId: packageKey(metaboliteId),
    metabolite: {
      type: 'metabolite',
      id: metaboliteId,
      label: text(selection.label),
      method: text(input.method) ?? 'not_recorded',
    },
    genes: members,
    // The workbench cannot know the discovery batch or the control pool from
    // the ledger API; an unknown value stays `not_recorded`, never a guess.
    controlPool: 'not_recorded',
    sourceBatch: 'not_recorded',
    condition: 'ln',
    conditionCaliber: 'ln_level',
    selectionRules: {
      frozen: true,
      rule: text(input.selectionRule) ?? 'not_recorded',
      // B selection is exploratory, never pre-registered.
      exploratoryOnly: true,
    },
    qStatus: aggregateQ(genes, details),
    n: {
      analysisN: lowest === null ? null : lowest.strip.n.analysisN,
      nEff: lowest === null ? null : lowest.strip.n.nEff,
      ciLow: lowest === null ? null : lowest.strip.ci.low,
    },
    identity: identityOf(input.identity),
    consequence: consequenceText === null
      ? null
      : {
        text: consequenceText,
        source: 'human',
        revision: pin.pinned,
        basisSha256: pin.basisSha256,
      },
    budget: budgetNumber(input.budget),
    operator: text(input.operator),
    reason: text(input.reason),
    stoppingRule: text(input.stoppingRule),
    draftState: 'draft',
    exportTier: 'internal_brief',
    supersedes: null,
    createdAt: now,
    updatedAt: now,
  };
}
