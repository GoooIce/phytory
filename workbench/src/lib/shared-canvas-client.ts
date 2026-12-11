import { get } from 'idb-keyval';
import { defaultKeyvalStore } from './local-material-storage.ts';
import type { WorkbenchLocale } from './settings.ts';
import { mergeCanvasValues, SharedCanvasConflictError } from './shared-canvas-merge.ts';

export const SHARED_CANVASES_PATH = '/api/workbench/canvases';
export const SHARED_CANVASES_WRITE_PATH = '/api/workbench/canvases/commit';

const SHARED_CANVAS_ERROR_EN_MAP: Readonly<Record<string, string>> = {
  '共享画布响应无效，未切换到本地副本': 'Invalid shared canvas response; did not switch to a local copy',
  '共享画布服务不可用，未切换到本地副本': 'Shared canvas service is unavailable; did not switch to a local copy',
  '共享画布连接中断；当前内容保留，恢复后继续同步': 'Shared canvas connection interrupted; current content is retained and will resume syncing once reconnected',
  '共享画布未启用': 'Shared canvas is not enabled',
  '共享画布保存失败；你的未保存改动仍保留': 'Failed to save shared canvas; your unsaved changes are retained',
  '其他人修改了同一处内容；你的未保存改动仍保留，请下载副本后读取共享版本': 'Someone else modified the same section; your unsaved changes are retained — download your copy before loading the shared version',
  '共享画布正在连续更新；你的未保存改动仍保留，请稍后重试': 'Shared canvas is receiving continuous updates; your unsaved changes are retained — please retry shortly',
  '共享画布无法解码；原始记录保留': 'Shared canvas could not be decoded; original record retained',
  '共享画布包含无法识别的节点或连线；原始记录保留，拒绝覆盖': 'Shared canvas contains unrecognized nodes or edges; original record retained and overwrite refused',
  '下载后画布又有修改，请再次保存副本': 'The canvas changed after download; please save another copy',
  '项目持久化记录已消失或无法读取，改动未写入': 'Persisted canvas record is missing or unreadable; changes were not written',
  '目标画布不存在或已被删除': 'Target canvas does not exist or has been deleted',
  '画布不存在或已被删除': 'Canvas does not exist or has been deleted',
  '新画布已创建，但未能切换过去': 'New canvas was created, but switching to it failed',
  '画布目录无法解码': 'Canvas catalog could not be decoded',
  '本地暂存画布无法解码': 'Local staged canvas could not be decoded',
  '画布生命周期元数据无法读取': 'Canvas lifecycle metadata could not be read',
  '画布生命周期身份重复': 'Duplicate canvas lifecycle identifiers detected',
  '画布更新不能改变所属项目': 'Canvas update cannot change the owning project',
  '画布名不能为空': 'Canvas title cannot be empty',
};

const CANVAS_ERROR_PREFIX_EN_MAP: ReadonlyArray<readonly [string, string]> = [
  ['新建画布失败：', 'Failed to create canvas: '],
  ['重命名画布失败：', 'Failed to rename canvas: '],
  ['更新画布标题状态失败：', 'Failed to update canvas title state: '],
  ['取消归档画布失败：', 'Failed to unarchive canvas: '],
  ['归档画布失败：', 'Failed to archive canvas: '],
  ['删除画布失败：', 'Failed to delete canvas: '],
];

const CJK_RE = /[\u4e00-\u9fff]/;

/**
 * Localize shared-canvas and canvas-persistence errors for display in top-bar banners.
 * Keeps `zh` messages verbatim and translates known Chinese runtime errors into
 * clean English when `locale === 'en'`, never leaking raw CJK into English banners.
 */
export function formatSharedCanvasError(
  raw: string,
  locale: WorkbenchLocale,
  kind: 'save' | 'sync' = 'save',
): string {
  if (locale !== 'en') return raw;
  const trimmed = raw.trim().replace(/^Error:\s*/i, '');
  if (!trimmed) {
    return kind === 'sync'
      ? 'Shared canvas sync interrupted; current content is retained.'
      : 'Canvas save failed';
  }
  const exact = SHARED_CANVAS_ERROR_EN_MAP[trimmed];
  if (exact) {
    return kind === 'sync' ? `${exact}.` : exact;
  }
  for (const [zhPrefix, enPrefix] of CANVAS_ERROR_PREFIX_EN_MAP) {
    if (trimmed.startsWith(zhPrefix)) {
      const rest = trimmed.slice(zhPrefix.length).trim();
      const translatedRest = rest ? formatSharedCanvasError(rest, 'en', kind) : '';
      return translatedRest ? `${enPrefix}${translatedRest}` : enPrefix.replace(/:\s*$/, '');
    }
  }
  if (CJK_RE.test(trimmed)) {
    return kind === 'sync'
      ? 'Shared canvas sync interrupted; current content is retained and will resume syncing once reconnected.'
      : 'Shared canvas operation failed; your current content is retained';
  }
  return trimmed;
}
const ACTIVE_KEY = 'phytory.shared-canvas.active';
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
export function setSharedActiveProject(id: string | null): void {
  localStorage.setItem(ACTIVE_KEY, id ?? '');
}
export async function readCanvasStorage(key: string): Promise<unknown> {
  if (key !== CATALOG && !key.startsWith('thoughtdag:project:')) return get(key, defaultKeyvalStore);
  const active = runtimeClient();
  if (!active || !await active.initialize()) return get(key, defaultKeyvalStore);
  const value = active.current?.values[key];
  if (key !== CATALOG || !object(value)) return value;
  let id: string | null = null;
  try { id = localStorage.getItem(ACTIVE_KEY); } catch { /* host's initial hint remains available */ }
  if (id === null) return value;
  const result = { ...value };
  if (id && Array.isArray(value.projects) && value.projects.some(row => object(row) && row.id === id)) result.activeId = id;
  else delete result.activeId;
  return result;
}
