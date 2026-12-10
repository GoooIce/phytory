import { toCanvasModelId } from './dsh-model-id.ts';
import type { WorkbenchNode } from './model.ts';
import {
  AUTH_ERROR_RE,
  GEO_REGION_ERROR_RE,
  NETWORK_ERROR_RE,
  RATE_LIMIT_ERROR_RE,
  TIMEOUT_ERROR_RE,
  TRANSPORT_ERROR_RE,
} from './turn-error-patterns.ts';

export type ModelHealthStatus = 'ok' | 'rate_limited' | 'error';

export interface ModelHealthEntry {
  modelId: string;
  status: ModelHealthStatus;
  reason?: string;
  updatedAt: number;
}

const STORAGE_KEY = 'phytory.dshModelHealth.v1';
const HEALTH_TTL_MS = 15 * 60 * 1000;

const healthMap = new Map<string, ModelHealthEntry>();
const listeners = new Set<() => void>();
let hydrated = false;

function hydrateOnce(): void {
  if (hydrated) return;
  hydrated = true;
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    const now = Date.now();
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Partial<ModelHealthEntry>;
      if (
        typeof entry.modelId === 'string'
        && (entry.status === 'ok' || entry.status === 'rate_limited' || entry.status === 'error')
        && typeof entry.updatedAt === 'number'
        && now - entry.updatedAt < HEALTH_TTL_MS
      ) {
        healthMap.set(entry.modelId, {
          modelId: entry.modelId,
          status: entry.status,
          ...(typeof entry.reason === 'string' && entry.reason ? { reason: entry.reason } : {}),
          updatedAt: entry.updatedAt,
        });
      }
    }
  } catch {
    /* ignore storage errors */
  }
}

function persist(): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    const now = Date.now();
    const active = [...healthMap.values()].filter(entry => now - entry.updatedAt < HEALTH_TTL_MS);
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(active));
  } catch {
    /* ignore storage errors */
  }
}

function notify(): void {
  for (const listener of listeners) {
    try { listener(); } catch { /* ignore */ }
  }
}

export function classifyModelError(rawError: string): { status: 'rate_limited' | 'error'; reason: string } {
  const clean = rawError.replace(/\s+/g, ' ').trim();
  if (RATE_LIMIT_ERROR_RE.test(clean)) {
    return { status: 'rate_limited', reason: '近期触发限流（HTTP 429）' };
  }
  if (GEO_REGION_ERROR_RE.test(clean)) {
    return { status: 'error', reason: '近期受地域/路由策略拒绝' };
  }
  if (TIMEOUT_ERROR_RE.test(clean) || NETWORK_ERROR_RE.test(clean) || TRANSPORT_ERROR_RE.test(clean)) {
    return { status: 'error', reason: '近期通道传输异常' };
  }
  if (AUTH_ERROR_RE.test(clean)) {
    return { status: 'error', reason: '近期鉴权失败' };
  }
  return { status: 'error', reason: clean ? `近期调用失败（${clean.slice(0, 32)}${clean.length > 32 ? '…' : ''}）` : '近期调用失败' };
}

export function recordModelOutcome(
  rawModelId: string | undefined,
  outcome: { status: ModelHealthStatus; reason?: string },
  now = Date.now(),
): void {
  hydrateOnce();
  const normalized = toCanvasModelId(rawModelId);
  if (!normalized || normalized === 'harness/agent') return;
  healthMap.set(normalized, {
    modelId: normalized,
    status: outcome.status,
    ...(outcome.reason ? { reason: outcome.reason } : {}),
    updatedAt: now,
  });
  persist();
  notify();
}

export function getModelHealth(rawModelId: string | undefined, now = Date.now()): ModelHealthEntry | null {
  hydrateOnce();
  const normalized = toCanvasModelId(rawModelId);
  if (!normalized || normalized === 'harness/agent') return null;
  const entry = healthMap.get(normalized);
  if (!entry) return null;
  if (now - entry.updatedAt >= HEALTH_TTL_MS) {
    healthMap.delete(normalized);
    persist();
    return null;
  }
  return entry;
}

export function clearModelHealthForTests(): void {
  healthMap.clear();
  hydrated = true;
  if (typeof window !== 'undefined' && window.sessionStorage) {
    try { window.sessionStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
  }
  notify();
}

export function subscribeModelHealth(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function formatModelOptionLabel(baseName: string, health: ModelHealthEntry | null): string {
  if (!health || health.status === 'ok') return baseName;
  if (health.status === 'rate_limited') return `${baseName} · 近期限流`;
  return `${baseName} · 近期异常`;
}

export function countRunningNodesForModel(
  nodes: readonly WorkbenchNode[],
  rawModelId: string | undefined,
  excludeNodeId?: string,
): number {
  const target = toCanvasModelId(rawModelId);
  if (!target) return 0;
  let count = 0;
  for (const node of nodes) {
    if (node.id === excludeNodeId || node.data.archived) continue;
    if (node.data.dshTurnState !== 'running' && node.data.dshTurnState !== 'waiting') continue;
    const nodeModel = toCanvasModelId(node.data.dshModel);
    if (nodeModel === target) count += 1;
  }
  return count;
}
