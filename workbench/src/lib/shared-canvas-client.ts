import { get } from 'idb-keyval';
import { mergeCanvasValues, SharedCanvasConflictError } from './shared-canvas-merge.ts';

export const SHARED_CANVASES_PATH = '/api/workbench/canvases';
export const SHARED_CANVASES_WRITE_PATH = '/api/workbench/canvases/commit';
const ACTIVE_KEY = 'phytory.shared-canvas.active';
const LEGACY_ACTIVE_KEY = 'genieyumi.shared-canvas.active';
const CATALOG = 'thoughtdag:projects';
export interface SharedCanvasSnapshot {
  enabled: true;
  revision: number;
  values: Record<string, unknown>;
}
type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

function comparableValues(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => {
    if (typeof value === 'string' && (key === CATALOG || key.startsWith('thoughtdag:project:'))) {
      try { return [key, JSON.parse(value)]; } catch { /* invalid records remain atomic and are rejected by the writer */ }
    }
    return [key, value];
  }));
}

function snapshot(value: unknown): SharedCanvasSnapshot {
  if (!object(value) || value.enabled !== true || !Number.isSafeInteger(value.revision) || Number(value.revision) < 0 || !object(value.values)) {
    throw new Error('共享画布响应无效，未切换到本地副本');
  }
  return value as unknown as SharedCanvasSnapshot;
}

/** One browser's view of the host store. Mutations retain their read revision;
 * conflicts rebase the original change, never replay the caller's side effects. */
export class SharedCanvasClient {
  current: SharedCanvasSnapshot | null = null;
  enabled: boolean | undefined;
  private initializing: Promise<boolean> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private listeners = new Set<() => void>();
  private fetcher: Fetcher;
  constructor(fetcher: Fetcher) { this.fetcher = fetcher; }

  private async request(init?: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      return await this.fetcher(init?.method ? SHARED_CANVASES_WRITE_PATH : SHARED_CANVASES_PATH, { credentials: 'same-origin', cache: 'no-store', ...init, signal: controller.signal });
    } finally { clearTimeout(timer); }
  }

  async initialize(): Promise<boolean> {
    if (this.enabled !== undefined) return this.enabled;
    if (!this.initializing) this.initializing = (async () => {
      const response = await this.request();
      if (response.status === 404) return (this.enabled = false);
      if (!response.ok) throw new Error('共享画布服务不可用，未切换到本地副本');
      const value: unknown = await response.json();
      if (object(value) && value.enabled === false) return (this.enabled = false);
      this.current = snapshot(value);
      return (this.enabled = true);
    })().finally(() => { this.initializing = undefined; });
    return this.initializing;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private adopt(value: SharedCanvasSnapshot): void {
    this.current = value;
    for (const listener of this.listeners) { try { listener(); } catch { /* views own their errors */ } }
  }

  async refresh(canAdopt: () => boolean = () => true): Promise<boolean> {
    if (!await this.initialize() || this.pending || !canAdopt()) return false;
    const response = await this.request({ headers: { 'if-none-match': `"canvas-r${this.current?.revision}"` } });
    if (response.status === 304) return false;
    if (!response.ok) throw new Error('共享画布连接中断；当前内容保留，恢复后继续同步');
    const next = snapshot(await response.json());
    // A draft may have started while the response was in flight.
    if (this.pending || !canAdopt() || next.revision <= (this.current?.revision ?? -1)) return false;
    this.adopt(next);
    return true;
  }

  mutate<T>(transform: (values: Map<string, unknown>) => T): Promise<T> {
    this.pending++;
    const operation = this.queue.then(async () => {
      if (!await this.initialize() || !this.current) throw new Error('共享画布未启用');
      let base = this.current;
      const values = new Map(Object.entries(structuredClone(base.values)));
      const result = transform(values);
      let desired = Object.fromEntries(values);
      // Selection belongs to this browser. Keep only the host's initial hint.
      const previousCatalog = base.values[CATALOG];
      const catalog = desired[CATALOG];
      if (object(catalog)) {
        const hint = object(previousCatalog) ? previousCatalog.activeId : undefined;
        if (typeof hint === 'string' && Array.isArray(catalog.projects) && catalog.projects.some(row => object(row) && row.id === hint)) catalog.activeId = hint;
        else delete catalog.activeId;
      }
      const originalBase = base;
      const originalIntent = structuredClone(desired);
      for (let attempt = 0; attempt < 4; attempt++) {
        if (equal(desired, base.values)) { this.adopt(base); return result; }
        let response: Response;
        try {
          response = await this.request({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ baseRevision: base.revision, values: desired }) });
        } catch (error) {
          // A lost response is not evidence that the write failed. Confirm an
          // exact committed snapshot before acknowledging this mutation.
          try {
            const check = await this.request();
            if (check.ok) {
              const committed = snapshot(await check.json());
              if (equal(committed.values, desired)) { this.adopt(committed); return result; }
            }
          } catch { /* retain the caller's draft and original revision */ }
          throw error;
        }
        const body: unknown = await response.json();
        if (response.ok) { this.adopt(snapshot(body)); return result; }
        if (response.status !== 409 || !object(body)) throw new Error('共享画布保存失败；你的未保存改动仍保留');
        const remote = snapshot(body.snapshot);
        try { desired = mergeCanvasValues(comparableValues(originalBase.values), comparableValues(originalIntent), comparableValues(remote.values)); }
        catch (error) {
          if (error instanceof SharedCanvasConflictError) throw new Error('其他人修改了同一处内容；你的未保存改动仍保留，请下载副本后读取共享版本');
          throw error;
        }
        base = remote;
      }
      throw new Error('共享画布正在连续更新；你的未保存改动仍保留，请稍后重试');
    });
    this.queue = operation.catch(() => {}).finally(() => { this.pending--; });
    return operation;
  }
}

let client: SharedCanvasClient | undefined;
function runtimeClient(): SharedCanvasClient | null {
  // Node contract tests and read-only exports retain the local adapter.
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  // An invitation may contain HTTP userinfo. Relative fetch inherits that
  // userinfo and browsers reject it; the origin is the credential-free base.
  return client ??= new SharedCanvasClient((input, init) => fetch(new URL(input, window.location.origin), init));
}
export async function sharedCanvasEnabled(): Promise<boolean> { return await runtimeClient()?.initialize() ?? false; }
export function sharedCanvasActive(): boolean { return client?.enabled === true; }
export function subscribeSharedCanvases(listener: () => void): () => void { return runtimeClient()?.subscribe(listener) ?? (() => {}); }
export async function refreshSharedCanvases(canAdopt?: () => boolean): Promise<boolean> { return await runtimeClient()?.refresh(canAdopt) ?? false; }
export async function transactSharedCanvases<T>(transform: (values: Map<string, unknown>) => T): Promise<T> {
  const active = runtimeClient();
  if (!active) throw new Error('共享画布未启用');
  return active.mutate(transform);
}
let dirtyDraftFlusher: (() => Promise<void>) | null = null;
export function registerDirtyDraftFlusher(flusher: () => Promise<void>): void {
  dirtyDraftFlusher = flusher;
}
export async function flushDirtyDrafts(): Promise<{ ok: boolean; error?: string }> {
  try {
    if (dirtyDraftFlusher) {
      await dirtyDraftFlusher();
    }
    const pendingFlush = (client as unknown as { queue?: Promise<unknown> } | undefined)?.queue;
    if (pendingFlush) await pendingFlush;
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
export function setSharedActiveProject(id: string | null): void {
  localStorage.setItem(ACTIVE_KEY, id ?? '');
}
export async function readCanvasStorage(key: string): Promise<unknown> {
  if (key !== CATALOG && !key.startsWith('thoughtdag:project:')) return get(key);
  const active = runtimeClient();
  if (!active || !await active.initialize()) return get(key);
  const value = active.current?.values[key];
  if (key !== CATALOG || !object(value)) return value;
  let id: string | null = null;
  try { id = localStorage.getItem(ACTIVE_KEY) ?? localStorage.getItem(LEGACY_ACTIVE_KEY); } catch { /* host's initial hint remains available */ }
  if (id === null) return value;
  const result = { ...value };
  if (id && Array.isArray(value.projects) && value.projects.some(row => object(row) && row.id === id)) result.activeId = id;
  else delete result.activeId;
  return result;
}
