import { sha256 } from '@noble/hashes/sha2.js';
import type {
  DbProbeResponse,
  ExternalImportFileResult,
  HostFileReferenceItem,
  HostWorkspaceMatchResult,
  SourceCacheReadResult,
  SourceCacheWriteResult,
  WorkspaceBytesReadResult,
  WorkspacePathOpenResult,
  WorkspacePathStatItem,
  WorkspaceSearchResult,
  WorkspaceStatResult,
  WorkspaceTextReadResult,
  WorkspaceTreeEntry,
  WorkspaceTreeResult,
} from '../host-bridge.ts';

export const DEFAULT_WORKSPACE_DIRECTORY = 'default-workspace';

export function isDefaultWorkspaceSummary(
  item: { workspaceId?: string; title?: string; path?: string } | null | undefined,
): boolean {
  if (!item || typeof item !== 'object') return false;
  if (item.title === DEFAULT_WORKSPACE_DIRECTORY) return true;
  if (typeof item.path === 'string' && item.path.trim()) {
    const normalized = item.path.replaceAll('\\', '/').replace(/\/+$/, '');
    const leaf = normalized.split('/').pop();
    if (leaf === DEFAULT_WORKSPACE_DIRECTORY) return true;
  }
  return false;
}

export type HostStagingMaterialKind = 'markdown' | 'png';

export interface StagingMaterialInput {
  id: string;
  projectId: string;
  sourceNodeId?: string;
  kind: 'text' | 'image' | HostStagingMaterialKind;
  content?: string;
  pngDataUrl?: string;
  pngBase64?: string;
  filename?: string;
  provenance?: Record<string, unknown>;
  createdAt?: string;
}

export interface StagingMaterialRecord {
  id: string;
  projectId: string;
  sourceNodeId: string;
  kind: 'text' | 'image';
  content?: string;
  pngDataUrl?: string;
  filename?: string;
  provenance: Record<string, unknown>;
  createdAt: string;
}

export interface ExcerptPersistenceInput {
  excerptId: string;
  sourceNodeId: string;
  kind: 'text' | 'image';
  content?: string;
  pngDataUrl?: string;
  provenance: Record<string, unknown>;
  createdAt: string;
}

export type ExcerptPersistenceResult =
  | { ok: true; relativePath: string; filename?: string; workspaceId?: string }
  | { ok: false; rejected: boolean; status?: number; error: string };

export interface HostWorkspaceSummary {
  workspaceId: string;
  title?: string;
  path?: string;
  sessionIds: string[];
}

export interface HostWorkspacesState {
  phase: 'loading' | 'ready' | 'error' | 'unavailable';
  items: HostWorkspaceSummary[];
  defaultWorkspaceId?: string | null;
}

export interface FileReferenceCandidateItem {
  path: string;
  kind: 'file' | 'directory';
}

export interface WorkspaceMatchResult {
  workspacePath?: string;
  workspacePathStatus: 'matched' | 'ambiguous' | 'unmatched';
  workspacePathCandidates: string[];
  reason?: string;
}

export function basenameOfWorkspacePath(rawPath: string): string {
  const normalized = rawPath.replaceAll('\\', '/').replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

/** Deterministic workspace-path matching against host fileReferences.list or workspace search results. */
export function matchFileReferenceCandidates(
  items: FileReferenceCandidateItem[],
  name: string,
  isDirectory = false,
): WorkspaceMatchResult {
  const targetKind = isDirectory ? 'directory' : 'file';
  const targetName = basenameOfWorkspacePath(name);
  const exact = items.filter(item => item.kind === targetKind && basenameOfWorkspacePath(item.path) === targetName);
  if (exact.length === 1) {
    return {
      workspacePath: exact[0].path,
      workspacePathStatus: 'matched',
      workspacePathCandidates: [exact[0].path],
    };
  }
  if (exact.length > 1) {
    return {
      workspacePath: undefined,
      workspacePathStatus: 'ambiguous',
      workspacePathCandidates: exact.map(item => item.path),
    };
  }
  return {
    workspacePath: undefined,
    workspacePathStatus: 'unmatched',
    workspacePathCandidates: items.slice(0, 5).map(item => item.path),
  };
}

export interface MaterialsHost {
  // Workspace catalog & active-session file references (ctx-owned when inside dsh)
  listWorkspaces(): HostWorkspaceSummary[];
  getWorkspacesState(): HostWorkspacesState;
  getDefaultWorkspaceId(): string | null;
  initializeDefault(signal?: AbortSignal): Promise<HostWorkspaceSummary | null>;
  subscribeWorkspaces(listener: () => void): () => void;
  canPickDirectory(): boolean;
  pickDirectory(): Promise<string | null>;
  addWorkspace?(): Promise<{
    workspaceId: string;
    path?: string;
    title?: string;
    existed?: boolean;
  } | null>;
  canCreateWorkspace(): boolean;
  createWorkspace(input: string | { path: string; title?: string }): Promise<{
    workspaceId: string;
    path?: string;
    title?: string;
    existed?: boolean;
  }>;
  openWorkspace(workspaceId: string): Promise<void>;
  listFileReferences(workspaceId: string, query?: string): Promise<{
    available: boolean;
    reason?: string;
    items: HostFileReferenceItem[];
  }>;

  // Material filesystem, cache, excerpt, probe, text-read, open-path, match, and staging operations
  listWorkspaceTree(
    workspaceId: string,
    options?: { path?: string; depth?: number; limit?: number },
  ): Promise<WorkspaceTreeResult>;
  searchWorkspaceFiles(
    workspaceId: string,
    query?: string,
    options?: { limit?: number; kind?: 'all' | 'file' | 'directory' },
  ): Promise<WorkspaceSearchResult>;
  readWorkspaceBytes(input: {
    workspaceId: string;
    path: string;
    offset?: number;
    length?: number;
  }): Promise<WorkspaceBytesReadResult>;
  statWorkspacePaths(
    workspaceId: string,
    paths: string[],
    options?: { includeHash?: boolean },
  ): Promise<WorkspaceStatResult>;
  importExternalFile(input: {
    workspaceId: string;
    filename: string;
    bytes: Uint8Array | ArrayBuffer;
    bundleDir?: string;
    relativePath?: string;
  }): Promise<ExternalImportFileResult>;
  readSourceCache(input: {
    workspaceId: string;
    sha256?: string;
    sourcePath?: string;
  }): Promise<SourceCacheReadResult>;
  writeSourceCache(input: {
    workspaceId: string;
    sourceSha256: string;
    sourcePath?: string;
    content: string;
    format?: string;
  }): Promise<SourceCacheWriteResult>;
  persistExcerpt(
    workspaceId: string,
    record: ExcerptPersistenceInput,
  ): Promise<ExcerptPersistenceResult>;
  findWorkspaceMatches(
    workspaceId: string,
    name: string,
    isDirectory?: boolean,
  ): Promise<HostWorkspaceMatchResult>;
  probeDatabase(
    workspaceId: string,
    path: string,
    options?: { signal?: AbortSignal },
  ): Promise<DbProbeResponse>;
  readWorkspaceText(input: { workspaceId?: string; path: string }): Promise<WorkspaceTextReadResult>;
  openWorkspacePath(input: { workspaceId: string; path?: string }): Promise<WorkspacePathOpenResult>;

  // Staging materials (/thoughtdag/api/workbench/state/staging-materials)
  saveStagingMaterial(input: StagingMaterialInput): Promise<StagingMaterialRecord>;
  listStagingMaterials(projectId?: string): Promise<StagingMaterialRecord[]>;
  readStagingMaterial(id: string): Promise<StagingMaterialRecord | null>;
  deleteStagingMaterial(id: string): Promise<boolean>;
}

export interface InMemoryWorkspaceSeed {
  workspaceId: string;
  title?: string;
  path?: string;
  sessionIds?: string[];
  files?: Record<string, string | Uint8Array>;
  dirs?: string[];
}

export interface InMemoryMaterialsHostSeed {
  workspaces?: InMemoryWorkspaceSeed[];
  defaultWorkspaceId?: string | null;
  initializeDefault?: (signal?: AbortSignal) => Promise<HostWorkspaceSummary | null> | HostWorkspaceSummary | null;
  fileReferences?: Record<string, HostFileReferenceItem[]>;
  databases?: Record<string, DbProbeResponse>;
  maxReadBytes?: number;
  maxHashBytes?: number;
  canPickDirectory?: boolean;
  pickedDirectory?: string | null;
  canCreateWorkspace?: boolean;
}

export interface InMemoryMaterialsHostCalls {
  listWorkspaces: number;
  getWorkspacesState: number;
  initializeDefault: number;
  listFileReferences: number;
  listWorkspaceTree: number;
  searchWorkspaceFiles: number;
  readWorkspaceBytes: number;
  statWorkspacePaths: number;
  importExternalFile: number;
  readSourceCache: number;
  writeSourceCache: number;
  persistExcerpt: number;
  findWorkspaceMatches: number;
  probeDatabase: number;
  readWorkspaceText: number;
  openWorkspacePath: number;
  saveStagingMaterial: number;
  listStagingMaterials: number;
  readStagingMaterial: number;
  deleteStagingMaterial: number;
}

export interface InMemoryMaterialsHost extends MaterialsHost {
  readonly calls: InMemoryMaterialsHostCalls;
  seedFile(workspaceId: string, relPath: string, content: string | Uint8Array, mtimeMs?: number): void;
  deleteFile(workspaceId: string, relPath: string): boolean;
  seedDirectory(workspaceId: string, relPath: string, mtimeMs?: number): void;
  getFileBytes(workspaceId: string, relPath: string): Uint8Array | undefined;
  getSourceCache(workspaceId: string, sha256Hex: string): { content: string; meta?: Record<string, unknown> } | undefined;
  getExcerpt(workspaceId: string, excerptId: string): { relativePath: string; content?: string; pngDataUrl?: string; provenance: Record<string, unknown> } | undefined;
  setFileReferences(workspaceId: string, items: HostFileReferenceItem[] | null): void;
  setDatabaseProbe(workspaceId: string, path: string, response: DbProbeResponse): void;
  setWorkspaces(workspaces: HostWorkspaceSummary[]): void;
  setWorkspacesState(state: HostWorkspacesState): void;
  setDefaultWorkspaceId(workspaceId: string | null): void;
}

const IGNORED_WORKSPACE_NAMES = new Set(['.git', 'node_modules', '.venv', '.DS_Store']);
// eslint-disable-next-line no-control-regex
const PATH_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const DEFAULT_MAX_READ_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_HASH_BYTES = 64 * 1024 * 1024;

function sha256Hex(bytes: Uint8Array): string {
  return [...sha256(bytes)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

function toBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(content);
}

function normalizeRelPath(raw: string, allowEmpty = false): { ok: true; path: string } | { ok: false; error: string } {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) {
    return allowEmpty ? { ok: true, path: '' } : { ok: false, error: '路径不能为空' };
  }
  if (PATH_CONTROL_CHAR_RE.test(trimmed) || trimmed.includes('\\') || trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed)) {
    return { ok: false, error: '路径包含非法字符或越界前缀' };
  }
  const stripped = trimmed.replace(/\/+$/, '');
  if (!stripped) {
    return allowEmpty ? { ok: true, path: '' } : { ok: false, error: '路径不能为空' };
  }
  const segments = stripped.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return { ok: false, error: '路径不允许包含 .. 或空段' };
  }
  return { ok: true, path: stripped };
}

function isIgnoredWorkspacePath(relPath: string): boolean {
  return relPath.split('/').some((seg) => IGNORED_WORKSPACE_NAMES.has(seg));
}

function sanitizeImportFilename(raw: string): string {
  const base = basenameOfWorkspacePath(raw.trim());
  const dotIdx = base.lastIndexOf('.');
  const stemRaw = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const extRaw = dotIdx > 0 ? base.slice(dotIdx) : '';
  const stem = stemRaw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'file';
  const ext = /^\.[A-Za-z0-9]{1,16}$/.test(extRaw) ? extRaw.toLowerCase() : '';
  return `${stem}${ext}`;
}

interface MemFileEntry {
  bytes: Uint8Array;
  mtimeMs: number;
}

interface MemCacheEntry {
  content: string;
  meta?: Record<string, unknown>;
}

interface MemExcerptEntry {
  relativePath: string;
  content?: string;
  pngDataUrl?: string;
  provenance: Record<string, unknown>;
}

interface MemWorkspaceState {
  summary: HostWorkspaceSummary;
  files: Map<string, MemFileEntry>;
  dirs: Map<string, number>;
  sourceCache: Map<string, MemCacheEntry>;
  excerpts: Map<string, MemExcerptEntry>;
}

/** Stateful in-memory fake MaterialsHost for unit & multi-step Reference Source tests. */
export function createInMemoryMaterialsHost(seed: InMemoryMaterialsHostSeed = {}): InMemoryMaterialsHost {
  let clock = 1_700_000_000_000;
  const maxReadBytes = seed.maxReadBytes ?? DEFAULT_MAX_READ_BYTES;
  const maxHashBytes = seed.maxHashBytes ?? DEFAULT_MAX_HASH_BYTES;
  const workspaces = new Map<string, MemWorkspaceState>();
  const fileReferencesByWs = new Map<string, HostFileReferenceItem[]>();
  const dbProbes = new Map<string, DbProbeResponse>();
  const staging = new Map<string, StagingMaterialRecord>();
  const listeners = new Set<() => void>();
  let customWorkspacesState: HostWorkspacesState | null = null;
  let defaultWorkspaceId: string | null = typeof seed.defaultWorkspaceId === 'string' && seed.defaultWorkspaceId.trim()
    ? seed.defaultWorkspaceId.trim()
    : null;

  const calls: InMemoryMaterialsHostCalls = {
    listWorkspaces: 0,
    getWorkspacesState: 0,
    initializeDefault: 0,
    listFileReferences: 0,
    listWorkspaceTree: 0,
    searchWorkspaceFiles: 0,
    readWorkspaceBytes: 0,
    statWorkspacePaths: 0,
    importExternalFile: 0,
    readSourceCache: 0,
    writeSourceCache: 0,
    persistExcerpt: 0,
    findWorkspaceMatches: 0,
    probeDatabase: 0,
    readWorkspaceText: 0,
    openWorkspacePath: 0,
    saveStagingMaterial: 0,
    listStagingMaterials: 0,
    readStagingMaterial: 0,
    deleteStagingMaterial: 0,
  };

  function ensureParentDirs(ws: MemWorkspaceState, relPath: string, mtimeMs: number): void {
    const parts = relPath.split('/');
    for (let i = 1; i < parts.length; i += 1) {
      const dir = parts.slice(0, i).join('/');
      if (!ws.dirs.has(dir)) {
        ws.dirs.set(dir, mtimeMs);
      }
    }
  }

  function seedFileInternal(ws: MemWorkspaceState, relPath: string, content: string | Uint8Array, mtimeMs?: number): void {
    const norm = normalizeRelPath(relPath);
    if (!norm.ok) throw new Error(`Invalid seed file path: ${relPath}`);
    const ts = mtimeMs ?? ++clock;
    ws.files.set(norm.path, { bytes: toBytes(content), mtimeMs: ts });
    ensureParentDirs(ws, norm.path, ts);
  }

  function seedDirInternal(ws: MemWorkspaceState, relPath: string, mtimeMs?: number): void {
    const norm = normalizeRelPath(relPath);
    if (!norm.ok) throw new Error(`Invalid seed dir path: ${relPath}`);
    const ts = mtimeMs ?? ++clock;
    ws.dirs.set(norm.path, ts);
    ensureParentDirs(ws, norm.path, ts);
  }

  for (const wsSeed of seed.workspaces ?? []) {
    const ws: MemWorkspaceState = {
      summary: {
        workspaceId: wsSeed.workspaceId,
        ...(wsSeed.title !== undefined ? { title: wsSeed.title } : {}),
        path: wsSeed.path ?? `/mem/${wsSeed.workspaceId}`,
        sessionIds: [...(wsSeed.sessionIds ?? [])],
      },
      files: new Map(),
      dirs: new Map(),
      sourceCache: new Map(),
      excerpts: new Map(),
    };
    for (const dir of wsSeed.dirs ?? []) {
      seedDirInternal(ws, dir);
    }
    for (const [relPath, body] of Object.entries(wsSeed.files ?? {})) {
      seedFileInternal(ws, relPath, body);
    }
    workspaces.set(wsSeed.workspaceId, ws);
  }

  for (const [wsId, refs] of Object.entries(seed.fileReferences ?? {})) {
    fileReferencesByWs.set(wsId, [...refs]);
  }
  for (const [key, probe] of Object.entries(seed.databases ?? {})) {
    dbProbes.set(key, probe);
  }

  function notifyWorkspaceListeners(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  const host: InMemoryMaterialsHost = {
    calls,

    seedFile(workspaceId: string, relPath: string, content: string | Uint8Array, mtimeMs?: number) {
      const ws = workspaces.get(workspaceId);
      if (!ws) throw new Error(`Unknown workspace: ${workspaceId}`);
      seedFileInternal(ws, relPath, content, mtimeMs);
    },

    deleteFile(workspaceId: string, relPath: string): boolean {
      const ws = workspaces.get(workspaceId);
      if (!ws) return false;
      const norm = normalizeRelPath(relPath);
      if (!norm.ok) return false;
      return ws.files.delete(norm.path);
    },

    seedDirectory(workspaceId: string, relPath: string, mtimeMs?: number) {
      const ws = workspaces.get(workspaceId);
      if (!ws) throw new Error(`Unknown workspace: ${workspaceId}`);
      seedDirInternal(ws, relPath, mtimeMs);
    },

    getFileBytes(workspaceId: string, relPath: string): Uint8Array | undefined {
      const ws = workspaces.get(workspaceId);
      if (!ws) return undefined;
      const norm = normalizeRelPath(relPath);
      if (!norm.ok) return undefined;
      const entry = ws.files.get(norm.path);
      return entry ? new Uint8Array(entry.bytes) : undefined;
    },

    getSourceCache(workspaceId: string, hashHex: string) {
      return workspaces.get(workspaceId)?.sourceCache.get(hashHex.toLowerCase());
    },

    getExcerpt(workspaceId: string, excerptId: string) {
      return workspaces.get(workspaceId)?.excerpts.get(excerptId);
    },

    setFileReferences(workspaceId: string, items: HostFileReferenceItem[] | null) {
      if (items === null) fileReferencesByWs.delete(workspaceId);
      else fileReferencesByWs.set(workspaceId, [...items]);
    },

    setDatabaseProbe(workspaceId: string, path: string, response: DbProbeResponse) {
      dbProbes.set(`${workspaceId}:${path}`, response);
    },

    setWorkspaces(next: HostWorkspaceSummary[]) {
      customWorkspacesState = null;
      const prev = new Map(workspaces);
      workspaces.clear();
      for (const summary of next) {
        const existing = prev.get(summary.workspaceId);
        workspaces.set(summary.workspaceId, existing
          ? { ...existing, summary: { ...summary, sessionIds: [...summary.sessionIds] } }
          : {
              summary: { ...summary, sessionIds: [...summary.sessionIds] },
              files: new Map(),
              dirs: new Map(),
              sourceCache: new Map(),
              excerpts: new Map(),
            });
      }
      notifyWorkspaceListeners();
    },

    setWorkspacesState(state: HostWorkspacesState) {
      if (Object.prototype.hasOwnProperty.call(state, 'defaultWorkspaceId')) {
        defaultWorkspaceId = typeof state.defaultWorkspaceId === 'string' && state.defaultWorkspaceId.trim()
          ? state.defaultWorkspaceId.trim()
          : null;
      }
      customWorkspacesState = {
        phase: state.phase,
        items: state.items.map((item) => ({ ...item, sessionIds: [...item.sessionIds] })),
        ...(Object.prototype.hasOwnProperty.call(state, 'defaultWorkspaceId')
          ? { defaultWorkspaceId }
          : {}),
      };
      notifyWorkspaceListeners();
    },

    setDefaultWorkspaceId(workspaceId: string | null) {
      defaultWorkspaceId = typeof workspaceId === 'string' && workspaceId.trim() ? workspaceId.trim() : null;
      if (customWorkspacesState) {
        customWorkspacesState = { ...customWorkspacesState, defaultWorkspaceId };
      }
      notifyWorkspaceListeners();
    },

    listWorkspaces(): HostWorkspaceSummary[] {
      calls.listWorkspaces += 1;
      if (customWorkspacesState) {
        return customWorkspacesState.items.map((item) => ({ ...item, sessionIds: [...item.sessionIds] }));
      }
      return [...workspaces.values()].map((ws) => ({ ...ws.summary, sessionIds: [...ws.summary.sessionIds] }));
    },

    getWorkspacesState(): HostWorkspacesState {
      calls.getWorkspacesState += 1;
      const resolveDefault = (items: HostWorkspaceSummary[], explicit?: string | null): string | null => {
        const candidate = explicit ?? defaultWorkspaceId;
        if (candidate && items.some((item) => item.workspaceId === candidate)) return candidate;
        const match = items.find(isDefaultWorkspaceSummary);
        return match?.workspaceId ?? null;
      };
      if (customWorkspacesState) {
        const items = customWorkspacesState.items.map((item) => ({ ...item, sessionIds: [...item.sessionIds] }));
        return {
          phase: customWorkspacesState.phase,
          items,
          defaultWorkspaceId: customWorkspacesState.phase === 'ready'
            ? resolveDefault(items, customWorkspacesState.defaultWorkspaceId)
            : null,
        };
      }
      const items = [...workspaces.values()].map((ws) => ({ ...ws.summary, sessionIds: [...ws.summary.sessionIds] }));
      return {
        phase: 'ready',
        items,
        defaultWorkspaceId: resolveDefault(items),
      };
    },

    getDefaultWorkspaceId(): string | null {
      const state = host.getWorkspacesState();
      return state.phase === 'ready' ? (state.defaultWorkspaceId ?? null) : null;
    },

    async initializeDefault(signal?: AbortSignal): Promise<HostWorkspaceSummary | null> {
      calls.initializeDefault += 1;
      if (typeof seed.initializeDefault === 'function') {
        const result = await seed.initializeDefault(signal);
        if (result?.workspaceId) {
          defaultWorkspaceId = result.workspaceId;
          if (!workspaces.has(result.workspaceId)) {
            workspaces.set(result.workspaceId, {
              summary: { ...result, sessionIds: [...(result.sessionIds ?? [])] },
              files: new Map(),
              dirs: new Map(),
              sourceCache: new Map(),
              excerpts: new Map(),
            });
          }
          if (customWorkspacesState && customWorkspacesState.phase === 'ready') {
            const exists = customWorkspacesState.items.some((item) => item.workspaceId === result.workspaceId);
            customWorkspacesState = {
              ...customWorkspacesState,
              defaultWorkspaceId: result.workspaceId,
              items: exists
                ? customWorkspacesState.items
                : [...customWorkspacesState.items, { ...result, sessionIds: [...(result.sessionIds ?? [])] }],
            };
          }
          notifyWorkspaceListeners();
        }
        return result ?? null;
      }
      if (defaultWorkspaceId) {
        const existing = workspaces.get(defaultWorkspaceId)?.summary
          ?? customWorkspacesState?.items.find((item) => item.workspaceId === defaultWorkspaceId)
          ?? null;
        return existing ? { ...existing, sessionIds: [...existing.sessionIds] } : null;
      }
      const currentItems = customWorkspacesState ? customWorkspacesState.items : [...workspaces.values()].map((w) => w.summary);
      if (currentItems.length > 0) {
        return null;
      }
      const created: HostWorkspaceSummary = {
        workspaceId: 'ws-default',
        title: 'default-workspace',
        path: '/mem/default-workspace',
        sessionIds: [],
      };
      defaultWorkspaceId = created.workspaceId;
      workspaces.set(created.workspaceId, {
        summary: { ...created, sessionIds: [] },
        files: new Map(),
        dirs: new Map(),
        sourceCache: new Map(),
        excerpts: new Map(),
      });
      if (customWorkspacesState) {
        customWorkspacesState = {
          phase: 'ready',
          items: [{ ...created, sessionIds: [] }],
          defaultWorkspaceId: created.workspaceId,
        };
      }
      notifyWorkspaceListeners();
      return { ...created, sessionIds: [] };
    },

    subscribeWorkspaces(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    canPickDirectory(): boolean {
      return seed.canPickDirectory ?? false;
    },

    async pickDirectory(): Promise<string | null> {
      return seed.pickedDirectory ?? null;
    },

    canCreateWorkspace(): boolean {
      return seed.canCreateWorkspace ?? true;
    },

    async createWorkspace(input: string | { path: string; title?: string }) {
      const rawPath = typeof input === 'string' ? input.trim() : input.path.trim();
      const rawTitle = typeof input === 'object' && input?.title ? input.title.trim() : undefined;
      for (const ws of workspaces.values()) {
        if (ws.summary.path === rawPath) {
          return { workspaceId: ws.summary.workspaceId, path: ws.summary.path, title: ws.summary.title, existed: true };
        }
      }
      const workspaceId = `ws-${workspaces.size + 1}`;
      workspaces.set(workspaceId, {
        summary: { workspaceId, path: rawPath, ...(rawTitle ? { title: rawTitle } : {}), sessionIds: [] },
        files: new Map(),
        dirs: new Map(),
        sourceCache: new Map(),
        excerpts: new Map(),
      });
      notifyWorkspaceListeners();
      return { workspaceId, path: rawPath, ...(rawTitle ? { title: rawTitle } : {}), existed: false };
    },

    async openWorkspace(_workspaceId: string): Promise<void> {},

    async listFileReferences(workspaceId: string, query = '') {
      calls.listFileReferences += 1;
      const ws = workspaces.get(workspaceId);
      const explicit = fileReferencesByWs.get(workspaceId);
      if (!explicit) {
        const reason = ws && ws.summary.sessionIds.length === 0 ? 'no-session' : 'unavailable';
        return { available: false, reason, items: [] };
      }
      const q = query.trim().toLowerCase();
      const filtered = q
        ? explicit.filter((item) => item.path.toLowerCase().includes(q))
        : explicit;
      return { available: true, items: filtered.map((item) => ({ ...item })) };
    },

    async listWorkspaceTree(
      workspaceId: string,
      options?: { path?: string; depth?: number; limit?: number },
    ): Promise<WorkspaceTreeResult> {
      calls.listWorkspaceTree += 1;
      const trimmedWorkspace = typeof workspaceId === 'string' ? workspaceId.trim() : '';
      if (!trimmedWorkspace) {
        return { ok: false, status: 400, entries: [], truncated: false, error: '需要有效的工作区标识' };
      }
      const ws = workspaces.get(trimmedWorkspace);
      if (!ws) {
        return { ok: false, status: 404, entries: [], truncated: false, error: 'workspace not found' };
      }
      const norm = normalizeRelPath(options?.path ?? '', true);
      if (!norm.ok) {
        return { ok: false, status: 400, entries: [], truncated: false, error: norm.error };
      }
      const basePath = norm.path;
      if (basePath) {
        if (ws.files.has(basePath)) {
          return { ok: false, status: 400, entries: [], truncated: false, error: 'path is not a directory' };
        }
        if (!ws.dirs.has(basePath)) {
          return { ok: false, status: 404, entries: [], truncated: false, error: 'directory not found' };
        }
      }
      const maxDepth = Math.min(6, Math.max(1, Math.floor(options?.depth ?? 1)));
      const limit = Math.min(2000, Math.max(1, Math.floor(options?.limit ?? 500)));
      const prefix = basePath ? `${basePath}/` : '';

      const entries: WorkspaceTreeEntry[] = [];
      for (const [dirPath, mtimeMs] of ws.dirs.entries()) {
        if (!dirPath.startsWith(prefix) || dirPath === basePath) continue;
        if (isIgnoredWorkspacePath(dirPath)) continue;
        const rel = dirPath.slice(prefix.length);
        const segCount = rel.split('/').length;
        if (segCount > maxDepth) continue;
        entries.push({
          name: basenameOfWorkspacePath(dirPath),
          path: dirPath,
          kind: 'directory',
          size: 0,
          mtimeMs,
        });
      }
      for (const [filePath, entry] of ws.files.entries()) {
        if (!filePath.startsWith(prefix)) continue;
        if (isIgnoredWorkspacePath(filePath)) continue;
        const rel = filePath.slice(prefix.length);
        const segCount = rel.split('/').length;
        if (segCount > maxDepth) continue;
        entries.push({
          name: basenameOfWorkspacePath(filePath),
          path: filePath,
          kind: 'file',
          size: entry.bytes.byteLength,
          mtimeMs: entry.mtimeMs,
        });
      }
      entries.sort((a, b) => a.path.localeCompare(b.path));
      const truncated = entries.length > limit;
      return {
        ok: true,
        workspaceId: trimmedWorkspace,
        path: basePath,
        entries: truncated ? entries.slice(0, limit) : entries,
        truncated,
      };
    },

    async searchWorkspaceFiles(
      workspaceId: string,
      query = '',
      options?: { limit?: number; kind?: 'all' | 'file' | 'directory' },
    ): Promise<WorkspaceSearchResult> {
      calls.searchWorkspaceFiles += 1;
      const trimmedWorkspace = typeof workspaceId === 'string' ? workspaceId.trim() : '';
      if (!trimmedWorkspace) {
        return { ok: false, status: 400, items: [], truncated: false, error: '需要有效的工作区标识' };
      }
      const ws = workspaces.get(trimmedWorkspace);
      if (!ws) {
        return { ok: false, status: 404, items: [], truncated: false, error: 'workspace not found' };
      }
      const q = String(query ?? '');
      if (q.length > 256 || PATH_CONTROL_CHAR_RE.test(q)) {
        return { ok: false, status: 400, items: [], truncated: false, error: 'invalid search query' };
      }
      const qLower = q.toLowerCase();
      const kind = options?.kind ?? 'all';
      const limit = Math.min(500, Math.max(1, Math.floor(options?.limit ?? 100)));

      const matches: WorkspaceTreeEntry[] = [];
      if (kind === 'all' || kind === 'directory') {
        for (const [dirPath, mtimeMs] of ws.dirs.entries()) {
          if (isIgnoredWorkspacePath(dirPath)) continue;
          if (!qLower || dirPath.toLowerCase().includes(qLower)) {
            matches.push({ name: basenameOfWorkspacePath(dirPath), path: dirPath, kind: 'directory', size: 0, mtimeMs });
          }
        }
      }
      if (kind === 'all' || kind === 'file') {
        for (const [filePath, entry] of ws.files.entries()) {
          if (isIgnoredWorkspacePath(filePath)) continue;
          if (!qLower || filePath.toLowerCase().includes(qLower)) {
            matches.push({ name: basenameOfWorkspacePath(filePath), path: filePath, kind: 'file', size: entry.bytes.byteLength, mtimeMs: entry.mtimeMs });
          }
        }
      }
      matches.sort((a, b) => a.path.localeCompare(b.path));
      const truncated = matches.length > limit;
      return {
        ok: true,
        workspaceId: trimmedWorkspace,
        query: q,
        items: truncated ? matches.slice(0, limit) : matches,
        truncated,
      };
    },

    async readWorkspaceBytes(input: {
      workspaceId: string;
      path: string;
      offset?: number;
      length?: number;
    }): Promise<WorkspaceBytesReadResult> {
      calls.readWorkspaceBytes += 1;
      const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : '';
      const rawPath = typeof input?.path === 'string' ? input.path : '';
      if (!workspaceId || !rawPath.trim()) {
        return { ok: false, status: 400, error: '需要有效的工作区与文件相对路径' };
      }
      const norm = normalizeRelPath(rawPath);
      if (!norm.ok) {
        return { ok: false, status: 400, error: norm.error };
      }
      const ws = workspaces.get(workspaceId);
      if (!ws) {
        return { ok: false, status: 404, error: 'workspace not found' };
      }
      const entry = ws.files.get(norm.path);
      if (!entry) {
        return { ok: false, status: 404, error: 'file not found' };
      }
      const offset = typeof input.offset === 'number' && Number.isFinite(input.offset) && input.offset >= 0
        ? Math.floor(input.offset)
        : 0;
      const requestedLength = typeof input.length === 'number' && Number.isFinite(input.length) && input.length > 0
        ? Math.min(maxReadBytes, Math.floor(input.length))
        : maxReadBytes;
      const end = Math.min(entry.bytes.byteLength, offset + requestedLength);
      const slice = offset < entry.bytes.byteLength ? new Uint8Array(entry.bytes.subarray(offset, end)) : new Uint8Array(0);
      const hash = entry.bytes.byteLength <= maxHashBytes ? sha256Hex(entry.bytes) : undefined;
      const fingerprint = hash ?? `mtime:${entry.mtimeMs}:${entry.bytes.byteLength}`;
      return {
        ok: true,
        path: norm.path,
        size: entry.bytes.byteLength,
        offset,
        bytesRead: slice.byteLength,
        truncated: end < entry.bytes.byteLength || offset > 0,
        mtimeMs: entry.mtimeMs,
        fingerprint,
        ...(hash ? { sha256: hash } : {}),
        bytes: slice,
      };
    },

    async statWorkspacePaths(
      workspaceId: string,
      paths: string[],
      options?: { includeHash?: boolean },
    ): Promise<WorkspaceStatResult> {
      calls.statWorkspacePaths += 1;
      const trimmedWorkspace = typeof workspaceId === 'string' ? workspaceId.trim() : '';
      if (!trimmedWorkspace || !Array.isArray(paths)) {
        return { ok: false, status: 400, items: [], error: '需要有效的工作区标识与路径列表' };
      }
      const ws = workspaces.get(trimmedWorkspace);
      if (!ws) {
        return { ok: false, status: 404, items: [], error: 'workspace not found' };
      }
      const includeHash = options?.includeHash !== false;
      const items: WorkspacePathStatItem[] = [];
      for (const rawPath of paths) {
        const norm = normalizeRelPath(rawPath);
        if (!norm.ok) {
          return { ok: false, status: 400, items: [], error: norm.error };
        }
        const fileEntry = ws.files.get(norm.path);
        if (fileEntry) {
          const hash = includeHash && fileEntry.bytes.byteLength <= maxHashBytes ? sha256Hex(fileEntry.bytes) : undefined;
          const fingerprint = hash ?? `mtime:${fileEntry.mtimeMs}:${fileEntry.bytes.byteLength}`;
          items.push({
            path: norm.path,
            exists: true,
            kind: 'file',
            size: fileEntry.bytes.byteLength,
            mtimeMs: fileEntry.mtimeMs,
            fingerprint,
            ...(hash ? { sha256: hash } : {}),
          });
          continue;
        }
        const dirMtime = ws.dirs.get(norm.path);
        if (dirMtime !== undefined) {
          items.push({
            path: norm.path,
            exists: true,
            kind: 'directory',
            size: 0,
            mtimeMs: dirMtime,
          });
          continue;
        }
        items.push({ path: norm.path, exists: false });
      }
      return { ok: true, workspaceId: trimmedWorkspace, items };
    },

    async importExternalFile(input: {
      workspaceId: string;
      filename: string;
      bytes: Uint8Array | ArrayBuffer;
      bundleDir?: string;
      relativePath?: string;
    }): Promise<ExternalImportFileResult> {
      calls.importExternalFile += 1;
      const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : '';
      const filename = typeof input?.filename === 'string' ? input.filename.trim() : '';
      if (!workspaceId || !filename || !(input?.bytes instanceof Uint8Array || input?.bytes instanceof ArrayBuffer)) {
        return { ok: false, status: 400, error: '需要有效的工作区标识、文件名与文件内容' };
      }
      const ws = workspaces.get(workspaceId);
      if (!ws) {
        return { ok: false, status: 404, error: 'workspace not found' };
      }
      const bytes = new Uint8Array(input.bytes);
      const hash = sha256Hex(bytes);

      let relativePath: string;
      let resolvedFilename = sanitizeImportFilename(filename);
      let bundleDir: string | undefined;

      if (input.bundleDir?.trim()) {
        const normBundle = normalizeRelPath(input.bundleDir);
        if (!normBundle.ok) return { ok: false, status: 400, error: normBundle.error };
        bundleDir = `.phytory/runtime/imports/${normBundle.path}`;
        const normRel = input.relativePath?.trim()
          ? normalizeRelPath(input.relativePath)
          : { ok: true as const, path: resolvedFilename };
        if (!normRel.ok) return { ok: false, status: 400, error: normRel.error };
        relativePath = `${bundleDir}/${normRel.path}`;
        resolvedFilename = basenameOfWorkspacePath(normRel.path);
      } else {
        const dotIdx = resolvedFilename.lastIndexOf('.');
        const stem = dotIdx > 0 ? resolvedFilename.slice(0, dotIdx) : resolvedFilename;
        const ext = dotIdx > 0 ? resolvedFilename.slice(dotIdx) : '';
        resolvedFilename = `${stem}-${hash.slice(0, 12)}${ext}`;
        relativePath = `.phytory/runtime/imports/${resolvedFilename}`;
      }

      const existing = ws.files.get(relativePath);
      const deduplicated = Boolean(existing && sha256Hex(existing.bytes) === hash);
      if (!deduplicated) {
        seedFileInternal(ws, relativePath, bytes);
      }
      return {
        ok: true,
        workspaceId,
        relativePath,
        filename: resolvedFilename,
        ...(bundleDir ? { bundleDir } : {}),
        size: bytes.byteLength,
        sha256: hash,
        deduplicated,
      };
    },

    async readSourceCache(input: {
      workspaceId: string;
      sha256?: string;
      sourcePath?: string;
    }): Promise<SourceCacheReadResult> {
      calls.readSourceCache += 1;
      const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : '';
      const rawSha = typeof input?.sha256 === 'string' ? input.sha256.trim().toLowerCase() : '';
      const rawSourcePath = typeof input?.sourcePath === 'string' ? input.sourcePath.trim() : '';
      if (!workspaceId || (!rawSha && !rawSourcePath)) {
        return { ok: false, status: 400, hit: false, stale: false, error: '需要工作区标识以及 sha256 或原文件路径' };
      }
      if (rawSha && !SHA256_HEX_RE.test(rawSha)) {
        return { ok: false, status: 400, hit: false, stale: false, error: 'invalid sha256' };
      }
      const ws = workspaces.get(workspaceId);
      if (!ws) {
        return { ok: false, status: 404, hit: false, stale: false, error: 'workspace not found' };
      }
      let currentSha256: string | undefined;
      if (rawSourcePath) {
        const norm = normalizeRelPath(rawSourcePath);
        if (!norm.ok) {
          return { ok: false, status: 400, hit: false, stale: false, error: norm.error };
        }
        const fileEntry = ws.files.get(norm.path);
        if (!fileEntry) {
          return { ok: false, status: 404, hit: false, stale: false, error: 'sourcePath not found' };
        }
        if (fileEntry.bytes.byteLength > maxHashBytes) {
          return {
            ok: true,
            hit: false,
            stale: true,
            reason: 'source_too_large_to_hash',
            ...(rawSha ? { expectedSha256: rawSha } : {}),
          };
        }
        currentSha256 = sha256Hex(fileEntry.bytes);
        if (rawSha && currentSha256 !== rawSha) {
          return {
            ok: true,
            hit: false,
            stale: true,
            expectedSha256: rawSha,
            currentSha256,
          };
        }
      }
      const effectiveSha = rawSha || currentSha256;
      if (!effectiveSha) {
        return { ok: true, hit: false, stale: false };
      }
      const cached = ws.sourceCache.get(effectiveSha);
      if (!cached) {
        return {
          ok: true,
          hit: false,
          stale: false,
          sha256: effectiveSha,
          ...(currentSha256 ? { currentSha256 } : {}),
        };
      }
      return {
        ok: true,
        hit: true,
        stale: false,
        sha256: effectiveSha,
        relativePath: `.phytory/runtime/source-cache/${effectiveSha}.md`,
        content: cached.content,
        ...(cached.meta ? { meta: cached.meta } : {}),
      };
    },

    async writeSourceCache(input: {
      workspaceId: string;
      sourceSha256: string;
      sourcePath?: string;
      content: string;
      format?: string;
    }): Promise<SourceCacheWriteResult> {
      calls.writeSourceCache += 1;
      const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : '';
      const sourceSha256 = typeof input?.sourceSha256 === 'string' ? input.sourceSha256.trim().toLowerCase() : '';
      if (!workspaceId || !SHA256_HEX_RE.test(sourceSha256) || typeof input?.content !== 'string') {
        return { ok: false, status: 400, error: '需要工作区标识、原件 sha256 与伴生文本内容' };
      }
      const ws = workspaces.get(workspaceId);
      if (!ws) {
        return { ok: false, status: 404, error: 'workspace not found' };
      }
      let normalizedSourcePath: string | undefined;
      if (input.sourcePath?.trim()) {
        const norm = normalizeRelPath(input.sourcePath);
        if (!norm.ok) return { ok: false, status: 400, error: norm.error };
        if (!ws.files.has(norm.path)) return { ok: false, status: 404, error: 'sourcePath not found' };
        normalizedSourcePath = norm.path;
      }
      const meta: Record<string, unknown> = {
        sourceSha256,
        ...(normalizedSourcePath ? { sourcePath: normalizedSourcePath } : {}),
        ...(input.format?.trim() ? { format: input.format.trim() } : {}),
        updatedAt: new Date().toISOString(),
      };
      const relativePath = `.phytory/runtime/source-cache/${sourceSha256}.md`;
      ws.sourceCache.set(sourceSha256, { content: input.content, meta });
      seedFileInternal(ws, relativePath, input.content);
      return {
        ok: true,
        workspaceId,
        sha256: sourceSha256,
        relativePath,
        size: new TextEncoder().encode(input.content).byteLength,
      };
    },

    async persistExcerpt(
      workspaceId: string,
      record: ExcerptPersistenceInput,
    ): Promise<ExcerptPersistenceResult> {
      calls.persistExcerpt += 1;
      const trimmedWorkspace = typeof workspaceId === 'string' ? workspaceId.trim() : '';
      const rawId = typeof record?.excerptId === 'string' ? record.excerptId.trim() : '';
      if (!trimmedWorkspace || !rawId || rawId.includes('..') || rawId.includes('/') || rawId.includes('\\')) {
        return { ok: false, rejected: true, status: 400, error: 'invalid excerpt id' };
      }
      const ws = workspaces.get(trimmedWorkspace);
      if (!ws) {
        return { ok: false, rejected: true, status: 404, error: 'workspace not found' };
      }
      const idSlug = rawId.startsWith('excerpt-') ? rawId : `excerpt-${rawId}`;
      const filename = `${idSlug}.${record.kind === 'image' ? 'png' : 'md'}`;
      const relativePath = `.phytory/materials/${filename}`;
      ws.excerpts.set(rawId, {
        relativePath,
        ...(record.content !== undefined ? { content: record.content } : {}),
        ...(record.pngDataUrl !== undefined ? { pngDataUrl: record.pngDataUrl } : {}),
        provenance: { ...record.provenance, sourceNodeId: record.sourceNodeId, createdAt: record.createdAt },
      });
      if (record.kind === 'text') {
        seedFileInternal(ws, relativePath, record.content ?? '');
      }
      return { ok: true, relativePath, filename, workspaceId: trimmedWorkspace };
    },

    async findWorkspaceMatches(
      workspaceId: string,
      name: string,
      isDirectory = false,
    ): Promise<HostWorkspaceMatchResult> {
      calls.findWorkspaceMatches += 1;
      const trimmedWorkspace = typeof workspaceId === 'string' ? workspaceId.trim() : '';
      const trimmedName = typeof name === 'string' ? name.trim() : '';
      if (!trimmedWorkspace || !trimmedName) {
        return { status: 'unmatched', candidates: [] };
      }
      const listed = await host.listFileReferences(trimmedWorkspace, trimmedName);
      if (listed.available) {
        const res = matchFileReferenceCandidates(listed.items, trimmedName, isDirectory);
        return {
          status: res.workspacePathStatus,
          ...(res.workspacePath ? { workspacePath: res.workspacePath } : {}),
          candidates: res.workspacePathCandidates,
          ...(res.reason ? { reason: res.reason } : {}),
        };
      }
      const searched = await host.searchWorkspaceFiles(trimmedWorkspace, basenameOfWorkspacePath(trimmedName), { limit: 100 });
      if (!searched.ok) {
        return { status: 'unmatched', candidates: [], ...(listed.reason ? { reason: listed.reason } : {}) };
      }
      const res = matchFileReferenceCandidates(
        searched.items.map((item) => ({ path: item.path, kind: item.kind })),
        trimmedName,
        isDirectory,
      );
      return {
        status: res.workspacePathStatus,
        ...(res.workspacePath ? { workspacePath: res.workspacePath } : {}),
        candidates: res.workspacePathCandidates,
      };
    },

    async probeDatabase(
      workspaceId: string,
      path: string,
      options?: { signal?: AbortSignal },
    ): Promise<DbProbeResponse> {
      calls.probeDatabase += 1;
      if (options?.signal?.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
      const trimmedWorkspace = typeof workspaceId === 'string' ? workspaceId.trim() : '';
      const trimmedPath = typeof path === 'string' ? path.trim() : '';
      if (!trimmedWorkspace || !trimmedPath) {
        return { ok: false, status: 400, error: '需要有效的工作区与文件相对路径' };
      }
      const norm = normalizeRelPath(trimmedPath);
      if (!norm.ok) {
        return { ok: false, status: 400, error: norm.error };
      }
      const explicit = dbProbes.get(`${trimmedWorkspace}:${norm.path}`);
      if (explicit) return explicit;
      if (!workspaces.has(trimmedWorkspace)) {
        return { ok: false, status: 404, error: 'workspace not found' };
      }
      return { ok: false, status: 404, error: 'database not found' };
    },

    async readWorkspaceText(input: { workspaceId?: string; path: string }): Promise<WorkspaceTextReadResult> {
      calls.readWorkspaceText += 1;
      const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : '';
      const rawPath = typeof input?.path === 'string' ? input.path : '';
      if (!workspaceId || !rawPath.trim()) {
        return { ok: false, status: 400, error: '需要有效的工作区与文件相对路径' };
      }
      const norm = normalizeRelPath(rawPath);
      if (!norm.ok) {
        return { ok: false, status: 400, error: norm.error };
      }
      const ws = workspaces.get(workspaceId);
      if (!ws) {
        return { ok: false, status: 404, error: 'workspace not found' };
      }
      const entry = ws.files.get(norm.path);
      if (!entry) {
        return { ok: false, status: 404, error: 'file not found' };
      }
      const maxTextBytes = 512 * 1024;
      const truncated = entry.bytes.byteLength > maxTextBytes;
      const slice = truncated ? entry.bytes.subarray(0, maxTextBytes) : entry.bytes;
      return {
        ok: true,
        path: norm.path,
        name: basenameOfWorkspacePath(norm.path),
        size: entry.bytes.byteLength,
        truncated,
        content: new TextDecoder('utf-8').decode(slice),
      };
    },

    async openWorkspacePath(input: { workspaceId: string; path?: string }): Promise<WorkspacePathOpenResult> {
      calls.openWorkspacePath += 1;
      const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : '';
      if (!workspaceId) {
        return { ok: false, status: 400, error: '需要有效的工作区标识' };
      }
      const ws = workspaces.get(workspaceId);
      if (!ws) {
        return { ok: false, status: 404, error: 'workspace not found' };
      }
      const rawPath = typeof input?.path === 'string' && input.path.trim() ? input.path.trim() : '.';
      if (rawPath === '.') {
        return { ok: true, workspaceId, path: '.', resolvedPath: ws.summary.path };
      }
      const norm = normalizeRelPath(rawPath);
      if (!norm.ok) {
        return { ok: false, status: 400, error: norm.error };
      }
      if (!ws.files.has(norm.path) && !ws.dirs.has(norm.path)) {
        return { ok: false, status: 404, error: 'path not found' };
      }
      return {
        ok: true,
        workspaceId,
        path: norm.path,
        resolvedPath: `${ws.summary.path ?? `/mem/${workspaceId}`}/${norm.path}`,
      };
    },

    async saveStagingMaterial(input: StagingMaterialInput): Promise<StagingMaterialRecord> {
      calls.saveStagingMaterial += 1;
      const id = input.id.trim();
      const projectId = input.projectId.trim();
      if (!id || !projectId) {
        throw new Error('暂存资料摘录缺少 id 或 projectId');
      }
      const kind: 'text' | 'image' = input.kind === 'image' || input.kind === 'png' ? 'image' : 'text';
      const pngDataUrl = input.pngDataUrl || (input.pngBase64 ? `data:image/png;base64,${input.pngBase64}` : undefined);
      const record: StagingMaterialRecord = {
        id,
        projectId,
        sourceNodeId: input.sourceNodeId ?? '',
        kind,
        ...(kind === 'text' ? { content: input.content ?? '' } : {}),
        ...(kind === 'image' && pngDataUrl !== undefined ? { pngDataUrl } : {}),
        ...(input.filename ? { filename: input.filename } : {}),
        provenance: input.provenance ?? {},
        createdAt: input.createdAt ?? new Date().toISOString(),
      };
      staging.set(id, record);
      return { ...record, provenance: { ...record.provenance } };
    },

    async listStagingMaterials(projectId?: string): Promise<StagingMaterialRecord[]> {
      calls.listStagingMaterials += 1;
      const all = [...staging.values()].map((item) => ({ ...item, provenance: { ...item.provenance } }));
      return projectId ? all.filter((item) => item.projectId === projectId) : all;
    },

    async readStagingMaterial(id: string): Promise<StagingMaterialRecord | null> {
      calls.readStagingMaterial += 1;
      const found = staging.get(id.trim());
      return found ? { ...found, provenance: { ...found.provenance } } : null;
    },

    async deleteStagingMaterial(id: string): Promise<boolean> {
      calls.deleteStagingMaterial += 1;
      return staging.delete(id.trim());
    },
  };

  return host;
}
