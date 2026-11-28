/** Retained governance discussion. Building or reading a record never executes research. */
import { buildProposalRequest, recordNoProposal, type ProposalDraftInput, type ProposalKind, type PolicyKey, type ProposalValue } from './proposal.ts';
import type { RsiPolicyDetail } from '../rsi/client.ts';

export interface HostedProposalChange {
  problem: string;
  kind: ProposalKind;
  key: PolicyKey;
  value: ProposalValue;
  affected_pairs: string[];
  expected_improvement: string;
  rollback_point: string;
  current_value: ProposalValue | null;
}
export interface HostedProposal { outcome: 'propose' | 'no_proposal'; cycle_id: string | null; proposal: HostedProposalChange | null }
export interface HostedProposalIssue { field: string; message: string }
export interface HostedProposalInput {
  outcome: 'propose' | 'no_proposal'; cycle_id: string | null; draft: ProposalDraftInput; reason: string; current_value: ProposalValue | null;
}
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 4096
  && !/[\u0000-\u001f\u007f-\u009f\ufeff]/u.test(value)
  && !/(?:^|\s)(?:\/[^\s]+|~\/|\.\.?\/|[a-zA-Z]:[\\/]|\\\\)|[a-z]+:\/\/|[^\s/\\]+[/\\][^\s/\\]+/u.test(value);
const exact = (value: unknown, keys: string[]) => !!value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const validValue = (value: unknown): value is ProposalValue => typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
  || text(value) || (Array.isArray(value) && value.length > 0 && value.every(text));
const valueInput = (value: ProposalValue) => typeof value === 'string' ? value : JSON.stringify(value);

export function buildHostedProposal(input: HostedProposalInput): { payload: HostedProposal | null; issues: HostedProposalIssue[] } {
  const issues: HostedProposalIssue[] = [];
  if (!text(input.reason)) issues.push({ field: 'reason', message: '请填写不含路径的记录或变更理由。' });
  if (input.outcome === 'no_proposal') {
    const built = recordNoProposal({ operator: input.draft.operator, reason: input.reason });
    issues.push(...built.issues);
    const payload: HostedProposal = { outcome: 'no_proposal', cycle_id: input.cycle_id, proposal: null };
    if (!issues.length && validateHostedProposal(payload, input.draft.operator, input.reason)) return { payload, issues: [] };
    return { payload: null, issues: issues.length ? issues : [{ field: 'scope', message: '请检查轮次范围及署名。' }] };
  }
  const built = buildProposalRequest(input.draft);
  issues.push(...built.issues);
  if (issues.length || !built.request) return { payload: null, issues };
  const request = built.request;
  const payload: HostedProposal = { outcome: 'propose', cycle_id: input.cycle_id, proposal: {
    problem: request.problem, kind: request.kind, key: request.key, value: request.value, affected_pairs: request.affectedPairs,
    expected_improvement: request.expectedImprovement, rollback_point: request.rollbackPoint, current_value: input.current_value,
  } };
  if (!validateHostedProposal(payload, request.operator, input.reason)) return { payload: null, issues: [{ field: 'proposal', message: '请检查轮次及提案字段；只接受有界文字、单个策略键和明确的值，不接受路径。' }] };
  return { payload, issues: [] };
}

export function validateHostedProposal(value: unknown, operator: string, reason: string): value is HostedProposal {
  const payload = value as HostedProposal;
  if (!exact(payload, ['outcome', 'cycle_id', 'proposal']) || !text(operator) || !text(reason)
    || !(payload.cycle_id === null || text(payload.cycle_id))) return false;
  if (payload.outcome === 'no_proposal') return payload.proposal === null && recordNoProposal({ operator, reason }).ok;
  if (payload.outcome !== 'propose') return false;
  const proposal = payload.proposal;
  if (!exact(proposal, ['problem', 'kind', 'key', 'value', 'affected_pairs', 'expected_improvement', 'rollback_point', 'current_value']) || !proposal
    || !text(proposal.problem) || !text(proposal.expected_improvement) || !text(proposal.rollback_point)
    || !validValue(proposal.value) || !(proposal.current_value === null || validValue(proposal.current_value))
    || !Array.isArray(proposal.affected_pairs) || !proposal.affected_pairs.length || !proposal.affected_pairs.every(text)) return false;
  const built = buildProposalRequest({ problem: proposal.problem, kind: proposal.kind, key: proposal.key, value: valueInput(proposal.value),
    affectedPairs: proposal.affected_pairs.join('；'), expectedImprovement: proposal.expected_improvement, rollbackPoint: proposal.rollback_point, operator });
  return built.ok && !!built.request && JSON.stringify(built.request.value) === JSON.stringify(proposal.value)
    && JSON.stringify(built.request.affectedPairs) === JSON.stringify(proposal.affected_pairs);
}

/** A correction can change the discussion outcome, never its retained cycle scope. */
export function proposalTransition(previous: HostedProposal | null, next: HostedProposal): boolean {
  return previous === null || previous.cycle_id === next.cycle_id;
}

export function currentProposalValue(detail: RsiPolicyDetail | null, dataset: string, kind: string, key: string): ProposalValue | null {
  const policy = detail?.policy;
  if (detail?.dataset_version !== dataset || !policy || policy.kind !== kind || policy.current !== true
    || detail.policy_as_of[kind] !== policy.version || !policy.content || !Object.hasOwn(policy.content, key)) return null;
  const value: unknown = policy.content[key];
  return validValue(value) ? structuredClone(value) : null;
}
