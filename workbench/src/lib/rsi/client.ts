// Read-only RSI governance client. It reaches only the narrow host bridge and
// never writes a policy, cycle, approval or rollback.

import { getDomainApiBase } from '../domain-extensions.ts';

async function getJson<T>(path: string): Promise<T> {
  const apiBase = getDomainApiBase();
  if (!apiBase) throw new Error('未配置可选数据扩展服务');
  const response = await fetch(apiBase + path, { credentials: 'same-origin' });
  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const payload = await response.json() as { error?: unknown; code?: unknown };
      detail = [payload.code, payload.error].filter((value) => typeof value === 'string').join(': ') || detail;
    } catch { /* keep HTTP */ }
    throw new Error(detail);
  }
  return response.json() as Promise<T>;
}

export interface RsiPolicySummary {
  artifact_id: string;
  kind: 'skill' | 'harness';
  version: string;
  content_hash: string;
  parent_version: string | null;
  accepted: boolean;
  current: boolean;
  actor: string | null;
  approval: Record<string, any> | null;
  created_at: string | null;
  accepted_at: string | null;
}

export interface RsiPolicyList {
  dataset_version: string | null;
  policy_as_of: Record<string, string | null>;
  total: number;
  limit: number;
  offset: number;
  items: RsiPolicySummary[];
}

export interface RsiPolicyDetail {
  dataset_version: string | null;
  policy_as_of: Record<string, string | null>;
  policy: RsiPolicySummary & { content: Record<string, any> };
  parent: { version: string; content_hash: string | null; diff: { added: string[]; removed: string[]; changed: Record<string, any> } } | null;
  lineage: Array<{ version: string; content_hash: string | null; parent_version: string | null; status: string }>;
  approvals: Array<Record<string, any>>;
  rollbacks: Array<Record<string, any>>;
  rollback_record: Record<string, any> | null;
}

export interface RsiCycleSummary {
  cycle_id: string;
  candidate_id: string;
  kind: 'skill' | 'harness';
  base_version: string;
  decision: 'accepted' | 'rejected' | 'pending';
  stored_decision: string | null;
  reason: string | null;
  created_at: string | null;
  evaluated_at: string | null;
  applied_at: string | null;
  patch: Record<string, any> | null;
  rationale: string | null;
  approval: Record<string, any> | null;
  base_policy?: Record<string, any> | null;
}

export interface RsiCycleList {
  dataset_version: string | null;
  policy_as_of: Record<string, string | null>;
  total: number;
  limit: number;
  offset: number;
  items: RsiCycleSummary[];
}

export interface RsiGateSide {
  status: string;
  synthetic?: Array<{ name: string; passed: boolean; tasks: Record<string, any> }>;
  synthetic_passed_count?: number | null;
  synthetic_passed?: boolean | null;
  synthetic_failures?: string[];
  seeded_probes?: Array<Record<string, any>>;
  real_guard?: { status: string; runs?: number | null; rows?: Array<Record<string, any>> };
  aggregate?: Record<string, any>;
}

export interface RsiCycleDetail {
  dataset_version: string | null;
  policy_as_of: Record<string, string | null>;
  cycle: RsiCycleSummary & { candidate: Record<string, any>; approvals?: Array<Record<string, any>> };
  gate: { status: string; baseline: RsiGateSide; candidate: RsiGateSide };
  applications: Array<Record<string, any>>;
  rollbacks: Array<Record<string, any>>;
}

export async function listRsiPolicies(query: { kind?: string; limit?: number; offset?: number } = {}): Promise<RsiPolicyList> {
  const params = new URLSearchParams();
  if (query.kind) params.set('kind', query.kind);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  const qs = params.toString();
  return getJson<RsiPolicyList>(`/rsi/policies${qs ? `?${qs}` : ''}`);
}

export async function getRsiPolicy(kind: string, version: string): Promise<RsiPolicyDetail> {
  return getJson<RsiPolicyDetail>(`/rsi/policies/${encodeURIComponent(kind)}/${encodeURIComponent(version)}`);
}

export async function listRsiCycles(query: { decision?: string; kind?: string; limit?: number; offset?: number } = {}): Promise<RsiCycleList> {
  const params = new URLSearchParams();
  if (query.decision) params.set('decision', query.decision);
  if (query.kind) params.set('kind', query.kind);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  const qs = params.toString();
  return getJson<RsiCycleList>(`/rsi/cycles${qs ? `?${qs}` : ''}`);
}

export async function getRsiCycle(id: string): Promise<RsiCycleDetail> {
  return getJson<RsiCycleDetail>(`/rsi/cycles/${encodeURIComponent(id)}`);
}
