// Ticket 08: the local policy proposal request and the explicit no-proposal.
//
// A request is a local record that asks a human to review ONE research
// skill/harness policy key. It is not a patch: it never writes a policy file,
// the registry, a cycle, an approval or an answer envelope (invariant 1 of the
// NUE package/HITL brief). The round-14 boundary is the whole patchable
// surface: six skill keys and four harness keys, flat, single-key.

import { readJson, writeJson, type LocalRecordStorage } from '../local-record.ts';

export type ProposalKind = 'skill' | 'harness';

export type PolicyKey =
  | 'contribution_priority'
  | 'priority_mode'
  | 'condition_contrast'
  | 'seed_filter'
  | 'max_per_dst'
  | 'confounder_selection'
  | 'min_effect_floor'
  | 'min_n_floor'
  | 'preflight_skip_low_n'
  | 'strategy_order';

export interface PolicyKeyEntry {
  key: PolicyKey;
  kind: ProposalKind;
}

// Source of truth: pipeline/research_policy.py DEFAULTS["skill"] and
// DEFAULTS["harness"]. `version` is not a patchable key, and neither
// confounder-complete n nor threshold provenance has a key at all.
export const POLICY_KEYS: ReadonlyArray<PolicyKeyEntry> = [
  { key: 'contribution_priority', kind: 'skill' },
  { key: 'priority_mode', kind: 'skill' },
  { key: 'condition_contrast', kind: 'skill' },
  { key: 'seed_filter', kind: 'skill' },
  { key: 'max_per_dst', kind: 'skill' },
  { key: 'confounder_selection', kind: 'skill' },
  { key: 'min_effect_floor', kind: 'harness' },
  { key: 'min_n_floor', kind: 'harness' },
  { key: 'preflight_skip_low_n', kind: 'harness' },
  { key: 'strategy_order', kind: 'harness' },
];

export type ProposalIssueCode =
  | 'PROBLEM_REQUIRED'
  | 'ONE_KEY_ONLY'
  | 'KEY_UNKNOWN'
  | 'VALUE_REQUIRED'
  | 'VALUE_INVALID'
  | 'KIND_INVALID'
  | 'KIND_MISMATCH'
  | 'AFFECTED_PAIRS_REQUIRED'
  | 'ROLLBACK_REQUIRED'
  | 'IMPROVEMENT_REQUIRED'
  | 'OPERATOR_REQUIRED'
  | 'REASON_REQUIRED';

export interface ProposalIssue {
  code: ProposalIssueCode;
  field: string;
  message: string;
}

export interface ProposalDraftInput {
  problem: string;
  kind: string;
  key: string;
  value: string;
  affectedPairs: string;
  expectedImprovement: string;
  rollbackPoint: string;
  operator: string;
}

export function policyKindOf(key: string | null | undefined): ProposalKind | null {
  if (typeof key !== 'string') return null;
  const match = POLICY_KEYS.find((entry) => entry.key === key);
  return match === undefined ? null : match.kind;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function issue(code: ProposalIssueCode, field: string, message: string): ProposalIssue {
  return { code, field, message };
}

const KIND_KEYS: ProposalKind[] = ['skill', 'harness'];

function proposalKindOf(value: unknown): ProposalKind | null {
  return KIND_KEYS.find((kind) => kind === value) ?? null;
}

function record(value: unknown): Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

// The operator copies a patch out of Research Lab, so the key field accepts
// either a bare key name or one pasted `{"key": value}` object. Anything wider
// than a single key is refused: a request is a single-key review, not a patch.
function readKeyField(raw: unknown): { key: string | null; value: unknown; multiple: boolean } {
  const trimmed = text(raw);
  if (trimmed === null) return { key: null, value: undefined, multiple: false };
  if (trimmed.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed) as unknown;
    } catch {
      return { key: trimmed, value: undefined, multiple: false };
    }
    const source = record(parsed);
    const keys = Object.keys(source);
    if (keys.length !== 1) return { key: null, value: undefined, multiple: true };
    return { key: keys[0], value: source[keys[0]], multiple: false };
  }
  return { key: trimmed, value: undefined, multiple: false };
}

const SCALAR_TEXT = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)$/;

// A policy value is a flat scalar (or, for contribution_priority, a list of
// strings): numbers and booleans are typed, everything else stays a string.
function parseProposalValue(raw: unknown): unknown {
  const trimmed = text(raw);
  if (trimmed === null) return null;
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      return Array.isArray(parsed) ? parsed : trimmed;
    } catch {
      return trimmed;
    }
  }
  if (!SCALAR_TEXT.test(trimmed)) return trimmed;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return trimmed;
  }
}

function textList(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const items: string[] = [];
  for (const entry of value) {
    const item = text(entry);
    if (item === null) return null;
    items.push(item);
  }
  return items;
}

function valuePresent(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== '';
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean') return true;
  return textList(value) !== null;
}

// A policy value is flat: a string, a finite number, a boolean, or the string
// list contribution_priority uses. Never a nested patch.
export type ProposalValue = string | number | boolean | string[];

function proposalValue(value: unknown): ProposalValue | null {
  if (typeof value === 'string') return value.trim() === '' ? null : value.trim();
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  const items = textList(value);
  return items === null ? null : items;
}

interface ResolvedProposalFields {
  key: string | null;
  value: unknown;
  /** ONE_KEY_ONLY / KEY_UNKNOWN, in that order. */
  keyIssues: ProposalIssue[];
  /** VALUE_REQUIRED / VALUE_INVALID, in that order. */
  valueIssues: ProposalIssue[];
}

function resolveProposalFields(input: ProposalDraftInput): ResolvedProposalFields {
  const keyIssues: ProposalIssue[] = [];
  const valueIssues: ProposalIssue[] = [];
  const field = readKeyField(input?.key);
  if (field.multiple) {
    keyIssues.push(issue(
      'ONE_KEY_ONLY',
      'key',
      '一次提案只能改一个 policy 键；把多个键的 patch 拆成多个提案',
    ));
  }
  const key = field.key;
  if (key !== null && policyKindOf(key) === null) {
    keyIssues.push(issue(
      'KEY_UNKNOWN',
      'key',
      `「${key}」不在可 patch 的十个键里（六 skill + 四 harness）`,
    ));
  }
  // A single-key patch carries its own value; otherwise the value field is the
  // operator's answer. A wider patch has no single value, so the field is used
  // and only ONE_KEY_ONLY is reported for it.
  const value = field.value !== undefined ? field.value : parseProposalValue(input?.value);
  if (!valuePresent(value)) {
    valueIssues.push(issue(
      value === null || value === undefined ? 'VALUE_REQUIRED' : 'VALUE_INVALID',
      'value',
      '提案必须写明这个键要换成什么值（标量，或 contribution_priority 的字符串列表）',
    ));
  }
  return { key, value, keyIssues, valueIssues };
}

// The validator never throws: the draft comes straight from form controls, and
// a pasted patch is ordinary operator input.
export function validateProposalDraft(input: ProposalDraftInput): { ok: boolean; issues: ProposalIssue[] } {
  const issues: ProposalIssue[] = [];
  if (text(input?.problem) === null) {
    issues.push(issue('PROBLEM_REQUIRED', 'problem', '提案必须写明要解决的测量/证据问题'));
  }
  const kind = proposalKindOf(input?.kind);
  if (kind === null) {
    issues.push(issue('KIND_INVALID', 'kind', 'kind 只能是 skill 或 harness'));
  }
  const resolved = resolveProposalFields(input);
  issues.push(...resolved.keyIssues);
  const expectedKind = resolved.key === null ? null : policyKindOf(resolved.key);
  if (kind !== null && expectedKind !== null && expectedKind !== kind) {
    issues.push(issue(
      'KIND_MISMATCH',
      'kind',
      `${resolved.key} 属于 ${expectedKind} policy，kind 必须写成 ${expectedKind}`,
    ));
  }
  issues.push(...resolved.valueIssues);
  // The ticket requires the affected pairs: a proposal that cannot say which
  // pairs its key change touches cannot be evaluated without re-deriving the
  // selection, so an empty list is refused rather than stored as "unknown".
  if (parsePairList(input?.affectedPairs).length === 0) {
    issues.push(issue(
      'AFFECTED_PAIRS_REQUIRED',
      'affectedPairs',
      '提案必须写明受影响的 pair（至少一个 gene>metabolite）；空列表不算写明',
    ));
  }
  if (text(input?.rollbackPoint) === null) {
    issues.push(issue('ROLLBACK_REQUIRED', 'rollbackPoint', '提案必须写明回滚点（回到哪个版本）'));
  }
  if (text(input?.expectedImprovement) === null) {
    issues.push(issue(
      'IMPROVEMENT_REQUIRED',
      'expectedImprovement',
      '提案必须写明可度量的预期改进；空泛的“更好”不算',
    ));
  }
  if (text(input?.operator) === null) {
    issues.push(issue('OPERATOR_REQUIRED', 'operator', '本地记录必须署名：没有 operator 的审计不可追溯'));
  }
  return { ok: issues.length === 0, issues };
}

// ---------------------------------------------------------------------------
// The record and its Research Lab prompt.
// ---------------------------------------------------------------------------

export interface ProposalRequest {
  problem: string;
  kind: ProposalKind;
  key: PolicyKey;
  value: ProposalValue;
  affectedPairs: string[];
  expectedImprovement: string;
  rollbackPoint: string;
  prompt: string;
  createdAt: string;
  operator: string;
}

type ProposalPromptSource = Omit<ProposalRequest, 'prompt'>;

function parsePairList(raw: unknown): string[] {
  const trimmed = text(raw);
  if (trimmed === null) return [];
  const seen = new Set<string>();
  // ASCII and full-width separators both split: the operator pastes from a
  // Chinese table as often as from a comma list, and a lone separator must not
  // count as a pair.
  for (const part of trimmed.split(/[\n,;；、]+/)) {
    const pair = part.trim();
    if (pair !== '') seen.add(pair);
  }
  return [...seen];
}

function proposalValueText(value: unknown): string {
  const parsed = proposalValue(value);
  if (parsed === null) return 'not_recorded';
  return typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
}

const POLICY_FILE_HINT = 'configs/research_skill_policy.json 与 configs/research_harness_policy.json';

// The prompt is generated from the record so a copy can never drift from what
// was written. It names the evaluation seam (`overridden`, baseline vs
// candidate) and stops before any policy change: a human reviews it first.
export function proposalPrompt(source: ProposalPromptSource): string {
  const pairs = source.affectedPairs.length === 0 ? 'not_recorded' : source.affectedPairs.join('、');
  return [
    '你是 Research Lab 的研究操作员。下面是一条 policy 提案，请只在固定 dev gate 上评估它，然后停在人工复核之前。',
    '',
    `问题：${source.problem}`,
    `Policy：${source.kind} · 单键改动 ${source.key} = ${proposalValueText(source.value)}`,
    `受影响 pair：${pairs}`,
    `预期改进（可度量）：${source.expectedImprovement}`,
    `回滚点：${source.rollbackPoint}`,
    '',
    '要求：',
    `1. 只改 ${source.key} 这一个键：baseline 用当前 policy，candidate 用同一 policy 的 override，两遍都跑固定 dev gate。`,
    `2. 不要编辑 policy 文件（${POLICY_FILE_HINT}），不要写 registry，也不要在人工复核前执行 accept。`,
    '3. 把 baseline 与 candidate 的报告贴回来，逐项列出具体数字与判定。',
  ].join('\n');
}

export interface ProposalBuildOptions {
  createdAt?: string;
}

export interface ProposalBuildResult {
  ok: boolean;
  request: ProposalRequest | null;
  issues: ProposalIssue[];
}

export function buildProposalRequest(
  input: ProposalDraftInput,
  options: ProposalBuildOptions = {},
): ProposalBuildResult {
  const validation = validateProposalDraft(input);
  if (!validation.ok) return { ok: false, request: null, issues: validation.issues };
  const resolved = resolveProposalFields(input);
  const kind = proposalKindOf(input.kind);
  const key = resolved.key;
  const value = proposalValue(resolved.value);
  if (kind === null || key === null || value === null) {
    // Unreachable after a clean validation; the guard keeps the types honest.
    return {
      ok: false,
      request: null,
      issues: [issue('KEY_UNKNOWN', 'key', '提案缺少可用的 policy 键或值')],
    };
  }
  const source: ProposalPromptSource = {
    problem: text(input.problem) as string,
    kind,
    key: key as PolicyKey,
    value,
    affectedPairs: parsePairList(input.affectedPairs),
    expectedImprovement: text(input.expectedImprovement) as string,
    rollbackPoint: text(input.rollbackPoint) as string,
    createdAt: text(options.createdAt) ?? new Date().toISOString(),
    operator: text(input.operator) as string,
  };
  return { ok: true, request: { ...source, prompt: proposalPrompt(source) }, issues: [] };
}

// The fixed copy. The action is a request for human review; it never changes
// policy, so the label may not promise an application.
export const PROPOSAL_SUBMIT_LABEL = '提交人工复核；这不改变策略';
export const NO_PROPOSAL_SUBMIT_LABEL = '记录本轮不提案；系统里仍是零记录';
export const NO_PROPOSAL_LABEL = '本轮不提案（no proposal this round）';

// ---------------------------------------------------------------------------
// The explicit no-proposal. Round 14 has no legal candidate, and `rsi_cycle`
// has no "abandoned" row, so declining is invisible unless it is recorded here.
// ---------------------------------------------------------------------------

export interface NoProposalDraftInput {
  reason: string;
  operator: string;
}

export interface NoProposalRecord {
  reason: string;
  createdAt: string;
  operator: string;
}

export interface NoProposalResult {
  ok: boolean;
  record: NoProposalRecord | null;
  issues: ProposalIssue[];
}

function validateNoProposalDraft(input: NoProposalDraftInput): { ok: boolean; issues: ProposalIssue[] } {
  const issues: ProposalIssue[] = [];
  if (text(input?.reason) === null) {
    issues.push(issue(
      'REASON_REQUIRED',
      'reason',
      '本轮不提案也要写明理由；空白的“不提案”和没评估分不开',
    ));
  }
  if (text(input?.operator) === null) {
    issues.push(issue('OPERATOR_REQUIRED', 'operator', '本地记录必须署名：没有 operator 的审计不可追溯'));
  }
  return { ok: issues.length === 0, issues };
}

export function recordNoProposal(
  input: NoProposalDraftInput,
  options: ProposalBuildOptions = {},
): NoProposalResult {
  const validation = validateNoProposalDraft(input);
  if (!validation.ok) return { ok: false, record: null, issues: validation.issues };
  return {
    ok: true,
    record: {
      reason: text(input.reason) as string,
      createdAt: text(options.createdAt) ?? new Date().toISOString(),
      operator: text(input.operator) as string,
    },
    issues: [],
  };
}

// ---------------------------------------------------------------------------
// Local storage. This is the only key the module touches: there is no policy
// file, registry, cycle or approval write anywhere in this module.
// ---------------------------------------------------------------------------

export const PROPOSAL_STORAGE_KEY = 'genieyumi.governance.proposal.v1';

export type ProposalStorage = LocalRecordStorage;

export interface ProposalLog {
  requests: ProposalRequest[];
  noProposals: NoProposalRecord[];
}

export interface GovernanceAuditEntry {
  type: 'request' | 'no_proposal';
  createdAt: string;
  label: string;
  request: ProposalRequest | null;
  noProposal: NoProposalRecord | null;
}

function isProposalValue(value: unknown): value is ProposalValue {
  return proposalValue(value) !== null;
}

function isProposalRequest(value: unknown): value is ProposalRequest {
  const source = record(value);
  return text(source.problem) !== null
    && policyKindOf(text(source.key) ?? '') !== null
    && text(source.kind) !== null
    && isProposalValue(source.value)
    && text(source.expectedImprovement) !== null
    && text(source.rollbackPoint) !== null
    && text(source.prompt) !== null
    && text(source.createdAt) !== null
    && text(source.operator) !== null
    && Array.isArray(source.affectedPairs);
}

function isNoProposalRecord(value: unknown): value is NoProposalRecord {
  const source = record(value);
  return text(source.reason) !== null
    && text(source.createdAt) !== null
    && text(source.operator) !== null;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

// Tolerant read: an absent, corrupt or foreign payload is an empty log, never
// an exception, and an entry that no longer validates is dropped.
export function readProposalLog(storage: ProposalStorage | null | undefined): ProposalLog {
  const parsed = record(readJson(storage, PROPOSAL_STORAGE_KEY));
  const requests = list(parsed.requests).filter(isProposalRequest);
  const noProposals = list(parsed.noProposals).filter(isNoProposalRecord);
  return { requests, noProposals };
}

function writeLog(storage: ProposalStorage | null | undefined, log: ProposalLog): ProposalLog {
  writeJson(storage, PROPOSAL_STORAGE_KEY, {
    schema: 1,
    requests: log.requests,
    noProposals: log.noProposals,
  });
  return log;
}

export function appendProposalRequest(
  storage: ProposalStorage | null | undefined,
  request: ProposalRequest,
): ProposalLog {
  const log = readProposalLog(storage);
  if (!isProposalRequest(request)) return log;
  return writeLog(storage, { requests: [...log.requests, request], noProposals: log.noProposals });
}

export function appendNoProposal(
  storage: ProposalStorage | null | undefined,
  entry: NoProposalRecord,
): ProposalLog {
  const log = readProposalLog(storage);
  if (!isNoProposalRecord(entry)) return log;
  return writeLog(storage, { requests: log.requests, noProposals: [...log.noProposals, entry] });
}

function requestLabel(request: ProposalRequest): string {
  return `${request.kind} · ${request.key} = ${proposalValueText(request.value)}`;
}

// The audit view: both record types, newest first, each with its own type and
// timestamp. A no-proposal is a first-class row, not an empty page.
export function governanceAudit(storage: ProposalStorage | null | undefined): GovernanceAuditEntry[] {
  const log = readProposalLog(storage);
  const entries: GovernanceAuditEntry[] = [
    ...log.requests.map((request): GovernanceAuditEntry => ({
      type: 'request',
      createdAt: request.createdAt,
      label: requestLabel(request),
      request,
      noProposal: null,
    })),
    ...log.noProposals.map((noProposal): GovernanceAuditEntry => ({
      type: 'no_proposal',
      createdAt: noProposal.createdAt,
      label: NO_PROPOSAL_LABEL,
      request: null,
      noProposal,
    })),
  ];
  // Newest first; a stable index keeps equal timestamps in append order.
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) => {
      if (left.entry.createdAt === right.entry.createdAt) return left.index - right.index;
      return left.entry.createdAt < right.entry.createdAt ? 1 : -1;
    })
    .map(({ entry }) => entry);
}
