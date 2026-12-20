import type { WorkbenchNode } from './model.ts';
import { defaultMaterialsHost, hasMaterialsHostBridge } from './host-bridge.ts';
import { getDefaultHostEnvironmentPort } from './host-environment-port.ts';
import {
  DEFAULT_WORKSPACE_DIRECTORY,
  isDefaultWorkspaceSummary,
  type HostWorkspacesState,
  type HostWorkspaceSummary,
} from './materials/host.ts';
import {
  WORKBENCH_STATE_PATHS,
  WORKBENCH_STATE_SCHEMA_VERSION,
} from '../../../packages/workbench-protocols/src/workbench-state-contract.mjs';

const WORKSPACE_PREFIX = 'phytory.canvas-workspace.v1:';
export { DEFAULT_WORKSPACE_DIRECTORY, isDefaultWorkspaceSummary };
export const UNBOUND_WORKSPACE_SENTINEL = '__unbound__';
const STATE_API_PATH = WORKBENCH_STATE_PATHS.workspaceBindings;
const DIRECTORY_API_PATH = WORKBENCH_STATE_PATHS.workspaceDirectory;

export interface WorkspaceDirectorySuggestion {
  defaultParentDir: string;
  defaultName: string;
  suggestedPath: string;
  separator: string;
}

export interface EnsureWorkspaceDirectoryResult {
  ok: true;
  path: string;
  existed: boolean;
  name: string;
}

function normalizeConcreteWorkspaceId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === UNBOUND_WORKSPACE_SENTINEL) return null;
  return trimmed;
}

/** Localize `dsh`'s built-in `default-workspace` directory title while preserving custom titles. */
export function formatWorkspaceDisplayTitle(
  item: { workspaceId?: string; title?: string; path?: string } | null | undefined,
  locale: 'zh' | 'en' = 'zh',
): string {
  if (!item || typeof item !== 'object') return '';
  const trimmedTitle = typeof item.title === 'string' ? item.title.trim() : '';
  if (trimmedTitle === DEFAULT_WORKSPACE_DIRECTORY) {
    return locale === 'en' ? 'Default Workspace' : '默认工作区';
  }
  return trimmedTitle || (typeof item.workspaceId === 'string' ? item.workspaceId.trim() : '');
}

export function getDefaultWorkspaceId(): string | null {
  if (!hasMaterialsHostBridge()) return null;
  return readHostDefaultWorkspaceId(defaultMaterialsHost);
}

export function isWorkspaceOnboardingDismissed(): boolean {
  return true;
}

export function resolveAvailableDefaultWorkspaceId(
  workspaces: ReadonlyArray<{ workspaceId: string; title?: string; path?: string }>,
  explicitHostDefaultWorkspaceId?: string | null,
): { workspaceId: string | null; fellBack: boolean; clearedStale: boolean } {
  const candidate = explicitHostDefaultWorkspaceId !== undefined
    ? normalizeConcreteWorkspaceId(explicitHostDefaultWorkspaceId)
    : getDefaultWorkspaceId();
  if (candidate && workspaces.some(item => item.workspaceId === candidate)) {
    return { workspaceId: candidate, fellBack: false, clearedStale: false };
  }
  const byDefaultDir = workspaces.find(isDefaultWorkspaceSummary);
  if (byDefaultDir) {
    return { workspaceId: byDefaultDir.workspaceId, fellBack: false, clearedStale: false };
  }
  return { workspaceId: null, fellBack: false, clearedStale: false };
}

/**
 * Resolve a concrete owning `workspaceId` for a newly created canvas or session (ADR-0038):
 * explicit target -> active workspace -> dsh `defaultWorkspaceId` -> first registered workspace.
 */
export function resolveCreationWorkspaceId(
  workspaces: ReadonlyArray<{ workspaceId: string; title?: string; path?: string }> | null | undefined,
  options: {
    explicitWorkspaceId?: string | null;
    activeWorkspaceId?: string | null;
    defaultWorkspaceId?: string | null;
  } = {},
): string | null {
  const items = Array.isArray(workspaces) ? workspaces : null;
  const isAvailable = (id: string | null): id is string => {
    if (!id) return false;
    if (!items || items.length === 0) return true;
    return items.some(item => item.workspaceId === id);
  };

  const explicit = normalizeConcreteWorkspaceId(options.explicitWorkspaceId);
  if (isAvailable(explicit)) return explicit;

  const active = normalizeConcreteWorkspaceId(options.activeWorkspaceId);
  if (isAvailable(active)) return active;

  if (items && items.length > 0) {
    const resolvedDefault = resolveAvailableDefaultWorkspaceId(items, options.defaultWorkspaceId).workspaceId;
    if (resolvedDefault) return resolvedDefault;
    return normalizeConcreteWorkspaceId(items[0]?.workspaceId);
  }

  return normalizeConcreteWorkspaceId(options.defaultWorkspaceId ?? getDefaultWorkspaceId());
}

export type { HostWorkspaceSummary, HostWorkspacesState };

export interface HostResearchMaterialsReader {
  listWorkspaces?: () => HostWorkspaceSummary[];
  getWorkspacesState?: () => HostWorkspacesState;
  getDefaultWorkspaceId?: () => string | null;
  initializeDefault?: (signal?: AbortSignal) => Promise<HostWorkspaceSummary | null>;
  subscribeWorkspaces?: (listener: () => void) => () => void;
}

/**
 * Read host `researchMaterials` workspace state, falling back to `listWorkspaces()`
 * when `getWorkspacesState` is unavailable on older host bridges.
 */
export function readHostWorkspacesState(
  hostMaterials?: HostResearchMaterialsReader | null,
): HostWorkspacesState | null {
  if (
    !hostMaterials
    || typeof hostMaterials !== 'object'
    || (typeof hostMaterials.getWorkspacesState !== 'function' && typeof hostMaterials.listWorkspaces !== 'function')
  ) {
    return null;
  }
  if (typeof hostMaterials.getWorkspacesState === 'function') {
    const state = hostMaterials.getWorkspacesState();
    const explicitDefault = normalizeConcreteWorkspaceId(state.defaultWorkspaceId)
      ?? (typeof hostMaterials.getDefaultWorkspaceId === 'function'
        ? normalizeConcreteWorkspaceId(hostMaterials.getDefaultWorkspaceId())
        : null);
    const resolvedDefault = state.phase === 'ready'
      ? resolveAvailableDefaultWorkspaceId(state.items, explicitDefault).workspaceId
      : null;
    return {
      ...state,
      defaultWorkspaceId: resolvedDefault,
    };
  }
  try {
    const items = hostMaterials.listWorkspaces?.() ?? [];
    const explicitDefault = typeof hostMaterials.getDefaultWorkspaceId === 'function'
      ? normalizeConcreteWorkspaceId(hostMaterials.getDefaultWorkspaceId())
      : null;
    return {
      phase: 'ready',
      items,
      defaultWorkspaceId: resolveAvailableDefaultWorkspaceId(items, explicitDefault).workspaceId,
    };
  } catch {
    return { phase: 'loading', items: [], defaultWorkspaceId: null };
  }
}

/** Read the canonical `dsh` default workspace ID from the host workspace bridge. */
export function readHostDefaultWorkspaceId(
  hostMaterials?: HostResearchMaterialsReader | null,
): string | null {
  const state = readHostWorkspacesState(hostMaterials);
  if (!state) return null;
  if (state.phase === 'ready') {
    return normalizeConcreteWorkspaceId(state.defaultWorkspaceId)
      ?? resolveAvailableDefaultWorkspaceId(state.items, null).workspaceId;
  }
  return typeof hostMaterials?.getDefaultWorkspaceId === 'function'
    ? normalizeConcreteWorkspaceId(hostMaterials.getDefaultWorkspaceId())
    : null;
}

export interface ResolveOrInitializeCreationWorkspaceOptions {
  explicitWorkspaceId?: string | null;
  route?: 'canvas' | 'session' | 'aux';
  phytoryWorkspaceId?: string | null;
  sessionModeWorkspaceId?: string | null;
  host?: HostResearchMaterialsReader | null;
  hasHostBridge?: boolean;
}

export interface ResolveOrInitializeCreationWorkspaceResult {
  workspaceId: string | null;
  waitForReadyHost: boolean;
  explicitWorkspaceId: string | null;
  activeWorkspaceId: string | null;
}

/**
 * Shared canvas-creation workspace resolver used by `store.ts` (`createCanvas`) and
 * `sidebar-bridge.ts` (`createSidebarCanvas`). Resolves a concrete owning workspace
 * or invokes `dsh`'s `initializeDefault()` when the host workspace list is empty.
 */
export async function resolveOrInitializeCreationWorkspaceId(
  options: ResolveOrInitializeCreationWorkspaceOptions = {},
): Promise<ResolveOrInitializeCreationWorkspaceResult> {
  const explicitWorkspaceId = normalizeConcreteWorkspaceId(options.explicitWorkspaceId);
  const activeWorkspaceId = options.route === 'session'
    ? (normalizeConcreteWorkspaceId(options.sessionModeWorkspaceId) ?? normalizeConcreteWorkspaceId(options.phytoryWorkspaceId))
    : (normalizeConcreteWorkspaceId(options.phytoryWorkspaceId) ?? normalizeConcreteWorkspaceId(options.sessionModeWorkspaceId));

  const hostAvailable = options.hasHostBridge ?? hasMaterialsHostBridge();
  const host = options.host ?? (hostAvailable ? defaultMaterialsHost : null);
  const wsState = host ? readHostWorkspacesState(host) : null;

  if (wsState?.phase === 'ready') {
    let workspaceId = resolveCreationWorkspaceId(wsState.items, {
      explicitWorkspaceId,
      activeWorkspaceId,
      defaultWorkspaceId: wsState.defaultWorkspaceId,
    });
    if (
      !workspaceId
      && wsState.items.length === 0
      && typeof host?.initializeDefault === 'function'
    ) {
      const initialized = await host.initializeDefault().catch(() => null);
      workspaceId = normalizeConcreteWorkspaceId(initialized?.workspaceId);
    }
    return { workspaceId, waitForReadyHost: false, explicitWorkspaceId, activeWorkspaceId };
  }

  if (wsState?.phase === 'loading') {
    if (explicitWorkspaceId) {
      return { workspaceId: explicitWorkspaceId, waitForReadyHost: false, explicitWorkspaceId, activeWorkspaceId };
    }
    return { workspaceId: null, waitForReadyHost: true, explicitWorkspaceId, activeWorkspaceId };
  }

  return {
    workspaceId: explicitWorkspaceId ?? activeWorkspaceId,
    waitForReadyHost: false,
    explicitWorkspaceId,
    activeWorkspaceId,
  };
}

export async function fetchDefaultWorkspaceDirectory(): Promise<WorkspaceDirectorySuggestion | null> {
  const fetchFn = getDefaultHostEnvironmentPort().runtime.fetch;
  if (typeof fetchFn !== 'function') return null;
  try {
    const response = await fetchFn(DIRECTORY_API_PATH, { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) return null;
    const payload = await response.json() as Record<string, unknown>;
    if (typeof payload?.defaultParentDir !== 'string' || typeof payload?.suggestedPath !== 'string') return null;
    return {
      defaultParentDir: payload.defaultParentDir,
      defaultName: typeof payload.defaultName === 'string' && payload.defaultName ? payload.defaultName : 'default',
      suggestedPath: payload.suggestedPath,
      separator: typeof payload.separator === 'string' && payload.separator ? payload.separator : '/',
    };
  } catch {
    return null;
  }
}

export async function ensureWorkspaceDirectory(input: {
  parentDir?: string;
  name?: string;
  path?: string;
}): Promise<EnsureWorkspaceDirectoryResult> {
  const fetchFn = getDefaultHostEnvironmentPort().runtime.fetch;
  if (typeof fetchFn !== 'function') {
    throw new Error('准备本地工作区目录失败（fetch 不可用）');
  }
  const response = await fetchFn(DIRECTORY_API_PATH, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok || payload?.ok !== true || typeof payload?.path !== 'string') {
    throw new Error(
      (payload && typeof payload.error === 'string' && payload.error)
        ? payload.error
        : `准备本地工作区目录失败（HTTP ${response.status}）`,
    );
  }
  return {
    ok: true,
    path: payload.path,
    existed: payload.existed === true,
    name: typeof payload.name === 'string' && payload.name ? payload.name : 'default',
  };
}

const key = (projectId: string) => `${WORKSPACE_PREFIX}${encodeURIComponent(projectId)}`;

function canSyncHostState(): boolean {
  return getDefaultHostEnvironmentPort().runtime.canSyncHostState();
}

function collectLocalWorkspaceBindings(): Record<string, string> {
  const bindings: Record<string, string> = {};
  const storage = getDefaultHostEnvironmentPort().runtime.storage;
  if (!storage || typeof storage.length !== 'number' || typeof storage.key !== 'function') return bindings;
  for (let i = 0; i < storage.length; i += 1) {
    const k = storage.key(i);
    if (!k) continue;
    if (k.startsWith(WORKSPACE_PREFIX)) {
      const projectId = decodeURIComponent(k.slice(WORKSPACE_PREFIX.length));
      const val = storage.getItem(k);
      if (projectId && val) bindings[projectId] = val;
    }
  }
  return bindings;
}

function syncWorkspaceBindingsToHost(projectId: string, workspaceId: string): void {
  const env = getDefaultHostEnvironmentPort();
  if (!canSyncHostState() || !env.runtime.fetch) return;
  const bindings = collectLocalWorkspaceBindings();
  if (workspaceId) bindings[projectId] = workspaceId;
  else delete bindings[projectId];
  void env.runtime.fetch(STATE_API_PATH, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ schemaVersion: WORKBENCH_STATE_SCHEMA_VERSION, bindings }),
  }).catch(() => {});
}

/** Hydrate workspace bindings from the ADR 0039 host state store when available. */
export async function hydrateCanvasWorkspaceBindingsFromHost(): Promise<Record<string, string>> {
  const local = collectLocalWorkspaceBindings();
  const env = getDefaultHostEnvironmentPort();
  const fetchFn = env.runtime.fetch;
  if (typeof fetchFn !== 'function') return local;
  try {
    const response = await fetchFn(STATE_API_PATH, { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) return local;
    const payload = await response.json() as unknown;
    const raw = payload && typeof payload === 'object' && !Array.isArray(payload)
      ? ((payload as Record<string, unknown>).bindings ?? payload)
      : null;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return local;
    const next: Record<string, string> = { ...local };
    for (const [projectId, workspaceId] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof projectId === 'string' && projectId && typeof workspaceId === 'string' && workspaceId) {
        next[projectId] = workspaceId;
        try { env.runtime.storage?.setItem(key(projectId), workspaceId); } catch { /* ignore */ }
      }
    }
    return next;
  } catch {
    return local;
  }
}

export type CanvasWorkspaceBindingSource = 'node' | 'canvas' | 'default' | 'explicit-unbound' | 'none';

export interface ResolvedCanvasWorkspaceBinding {
  workspaceId: string | undefined;
  source: CanvasWorkspaceBindingSource;
  explicitlyUnbound: boolean;
}

function readRememberedCanvasWorkspaceRaw(projectId: string): string | null {
  if (!projectId) return null;
  try {
    const raw = getDefaultHostEnvironmentPort().runtime.storage?.getItem(key(projectId));
    return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function isExplicitlyUnboundCanvasWorkspace(projectId: string): boolean {
  return readRememberedCanvasWorkspaceRaw(projectId) === UNBOUND_WORKSPACE_SENTINEL;
}

/** Only a researcher's explicit selection is remembered for a canvas. */
export function rememberCanvasWorkspace(projectId: string, workspaceId: string): void {
  if (!projectId) throw new Error('缺少画布身份');
  const trimmed = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  const stored = trimmed && trimmed !== UNBOUND_WORKSPACE_SENTINEL ? trimmed : UNBOUND_WORKSPACE_SENTINEL;
  const publicWorkspaceId = stored === UNBOUND_WORKSPACE_SENTINEL ? '' : stored;
  const env = getDefaultHostEnvironmentPort();
  env.runtime.storage?.setItem(key(projectId), stored);
  syncWorkspaceBindingsToHost(projectId, stored);
  env.events.emitWorkspaceBound({ projectId, workspaceId: publicWorkspaceId });
}

export function resolveCanvasWorkspaceBinding(
  projectId: string,
  sourceIds: string[] = [],
  nodes: WorkbenchNode[] = [],
): ResolvedCanvasWorkspaceBinding {
  let hostStateLoaded = false;
  let readyItems: HostWorkspaceSummary[] | null = null;
  const isRegistered = (workspaceId: string): boolean => {
    if (!hostStateLoaded) {
      hostStateLoaded = true;
      const hostState = hasMaterialsHostBridge() ? readHostWorkspacesState(defaultMaterialsHost) : null;
      readyItems = hostState?.phase === 'ready' ? hostState.items : null;
    }
    return readyItems === null ? true : readyItems.some(item => item.workspaceId === workspaceId);
  };

  const source = nodes.find(node => node.id === sourceIds[0]);
  const owner = source?.data.canvasAnswer ? nodes.find(node => node.id === source.data.canvasAnswer?.requestNodeId) : source;
  const explicit = owner?.data.questionDraft?.workspaceId;
  if (typeof explicit === 'string' && explicit && explicit !== UNBOUND_WORKSPACE_SENTINEL && isRegistered(explicit)) {
    return { workspaceId: explicit, source: 'node', explicitlyUnbound: false };
  }
  const snapshot = owner?.data.researchSendSnapshot as { convention?: { workspaceId?: unknown } } | undefined;
  if (
    typeof snapshot?.convention?.workspaceId === 'string'
    && snapshot.convention.workspaceId
    && snapshot.convention.workspaceId !== UNBOUND_WORKSPACE_SENTINEL
    && isRegistered(snapshot.convention.workspaceId)
  ) {
    return { workspaceId: snapshot.convention.workspaceId, source: 'node', explicitlyUnbound: false };
  }
  const sessionId = source?.data.canvasAnswer?.sessionId ?? source?.data.importSessionId ?? owner?.data.canvasExecution?.sessionId;
  if (sessionId && hasMaterialsHostBridge()) {
    try {
      const matches = defaultMaterialsHost.listWorkspaces().filter(item => item.sessionIds.includes(sessionId));
      if (matches.length === 1) {
        return { workspaceId: matches[0].workspaceId, source: 'node', explicitlyUnbound: false };
      }
    } catch { /* no authoritative source mapping; try the explicit canvas choice */ }
  }
  const remembered = readRememberedCanvasWorkspaceRaw(projectId);
  if (remembered === UNBOUND_WORKSPACE_SENTINEL) {
    return { workspaceId: undefined, source: 'explicit-unbound', explicitlyUnbound: true };
  }
  if (remembered) {
    if (!isRegistered(remembered)) {
      return { workspaceId: undefined, source: 'none', explicitlyUnbound: false };
    }
    return { workspaceId: remembered, source: 'canvas', explicitlyUnbound: false };
  }
  // Legacy canvases lacking a persisted workspace ownership remain ungrouped (`undefined`)
  // instead of being silently rebound to the default workspace (ADR-0038).
  return { workspaceId: undefined, source: 'none', explicitlyUnbound: false };
}

export type AddWorkspaceViaNativePickerResult =
  | { status: 'added'; workspaceId: string; path?: string; title?: string; existed?: boolean }
  | { status: 'cancelled' }
  | { status: 'unavailable'; error: string }
  | { status: 'error'; error: string };

export interface NativeWorkspaceAddHost {
  canPickDirectory(): boolean;
  pickDirectory(): Promise<string | null>;
  addWorkspace?(): Promise<{ workspaceId: string; path?: string; title?: string; existed?: boolean } | null>;
  canCreateWorkspace(): boolean;
  createWorkspace(input: string | { path: string; title?: string }): Promise<{
    workspaceId: string;
    path?: string;
    title?: string;
    existed?: boolean;
  }>;
}

const DEFAULT_PICKER_UNAVAILABLE_ERROR = '当前环境不可用原生目录选择器，无法添加本地工作区。';

/**
 * Single unified `dsh` native directory-picker workspace registration path (ADR-0038 / ADR-0043 #326).
 * Prefers `host.addWorkspace()` (which opens the `dsh` directoryFlow slot when occupied), otherwise
 * falls back to `host.pickDirectory()` -> `host.createWorkspace({ path })`. Never writes `.phytory/`.
 */
export async function addWorkspaceViaNativePicker(options?: {
  host?: NativeWorkspaceAddHost;
  locale?: 'zh' | 'en';
}): Promise<AddWorkspaceViaNativePickerResult> {
  const host = options?.host ?? defaultMaterialsHost;
  const unavailableMsg = options?.locale === 'en'
    ? 'Native directory picker is unavailable in this environment; cannot add a local workspace.'
    : DEFAULT_PICKER_UNAVAILABLE_ERROR;

  try {
    let created: { workspaceId: string; path?: string; title?: string; existed?: boolean } | null = null;
    if (typeof host.addWorkspace === 'function') {
      created = await host.addWorkspace();
    } else if (host.canPickDirectory() && host.canCreateWorkspace()) {
      const picked = await host.pickDirectory();
      const trimmed = typeof picked === 'string' ? picked.trim() : '';
      if (!trimmed) return { status: 'cancelled' };
      created = await host.createWorkspace({ path: trimmed });
    } else {
      return { status: 'unavailable', error: unavailableMsg };
    }
    if (!created?.workspaceId) {
      return { status: 'cancelled' };
    }
    return {
      status: 'added',
      workspaceId: created.workspaceId,
      ...(created.path !== undefined ? { path: created.path } : {}),
      ...(created.title !== undefined ? { title: created.title } : {}),
      ...(created.existed !== undefined ? { existed: created.existed } : {}),
    };
  } catch (caught: unknown) {
    const code = (caught as { code?: unknown } | null)?.code;
    const message = caught instanceof Error ? caught.message : String(caught);
    if (code === 'PICKER_UNAVAILABLE') {
      return { status: 'unavailable', error: message || unavailableMsg };
    }
    return { status: 'error', error: message };
  }
}

export function inheritedCanvasWorkspace(projectId: string, sourceIds: string[], nodes: WorkbenchNode[]): string | undefined {
  return resolveCanvasWorkspaceBinding(projectId, sourceIds, nodes).workspaceId;
}
