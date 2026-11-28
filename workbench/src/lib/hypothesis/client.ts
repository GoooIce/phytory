// Read-only client for the ledger host bridge. It never reaches the dataset
// API directly and never writes.

import { getDomainApiBase } from '../domain-extensions.ts';
import type {
  DefensePayload,
  HypothesisDetail,
  HypothesisListResponse,
  ResearchLabStatus,
} from './ledger.ts';

export interface HypothesisListQuery {
  status?: string[];
  condition?: string | null;
  datasetVersion?: string | null;
  scope?: 'current' | 'all';
  pair?: string | null;
  limit?: number;
  offset?: number;
}

export function ledgerQueryString(query: HypothesisListQuery): string {
  const params = new URLSearchParams();
  for (const status of query.status ?? []) params.append('status', status);
  if (query.condition) params.set('condition', query.condition);
  if (query.datasetVersion) params.set('dataset_version', query.datasetVersion);
  if (query.scope) params.set('scope', query.scope);
  if (query.pair) params.set('pair', query.pair);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  return params.toString();
}

async function getJson<T>(path: string): Promise<T> {
  const apiBase = getDomainApiBase();
  if (!apiBase) throw new Error('未加载领域数据服务');
  const response = await fetch(apiBase + path, { credentials: 'same-origin' });
  if (!response.ok) {
    let detail = '';
    try {
      const payload = await response.json() as { error?: unknown; code?: unknown };
      detail = [payload.code, payload.error].filter((value) => typeof value === 'string').join(': ');
    } catch {
      detail = `HTTP ${response.status}`;
    }
    throw new Error(detail || `HTTP ${response.status}`);
  }
  return response.json() as Promise<T>;
}

export async function listHypotheses(query: HypothesisListQuery = {}): Promise<HypothesisListResponse> {
  const qs = ledgerQueryString(query);
  return getJson<HypothesisListResponse>(`/hypotheses${qs ? `?${qs}` : ''}`);
}

export async function getHypothesis(
  id: string,
  compare?: { from: number; to: number } | null,
): Promise<HypothesisDetail> {
  const params = new URLSearchParams();
  if (compare) {
    params.set('compare_from', String(compare.from));
    params.set('compare_to', String(compare.to));
  }
  const qs = params.toString();
  return getJson<HypothesisDetail>(`/hypotheses/${encodeURIComponent(id)}${qs ? `?${qs}` : ''}`);
}

export async function getDefenseCard(
  id: string,
  revision: number,
): Promise<DefensePayload> {
  return getJson<DefensePayload>(
    `/hypotheses/${encodeURIComponent(id)}/defense?revision=${revision}`,
  );
}

export async function resolveHypothesis(params: {
  srcType: string;
  srcId: string;
  dstType: string;
  dstId: string;
  condition?: string | null;
  datasetVersion?: string | null;
}): Promise<Record<string, any>> {
  const query = new URLSearchParams({
    src_type: params.srcType,
    src_id: params.srcId,
    dst_type: params.dstType,
    dst_id: params.dstId,
  });
  if (params.condition) query.set('condition', params.condition);
  if (params.datasetVersion) query.set('dataset_version', params.datasetVersion);
  return getJson<Record<string, any>>(`/hypotheses/resolve?${query.toString()}`);
}

export async function researchLabStatus(): Promise<ResearchLabStatus> {
  return getJson<ResearchLabStatus>('/research-lab/status');
}
