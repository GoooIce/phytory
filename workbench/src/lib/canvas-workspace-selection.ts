import type { WorkbenchNode } from './model.ts';
import { defaultMaterialsHost, hasMaterialsHostBridge } from './host-bridge.ts';
import { getDefaultHostEnvironmentPort } from './host-environment-port.ts';
import type { HostWorkspacesState, HostWorkspaceSummary } from './materials/host.ts';
import {
  WORKBENCH_STATE_PATHS,
  WORKBENCH_STATE_SCHEMA_VERSION,
} from '../../../packages/workbench-protocols/src/workbench-state-contract.mjs';

const WORKSPACE_PREFIX = 'phytory.canvas-workspace.v1:';
export const DEFAULT_WORKSPACE_DIRECTORY = 'default-workspace';
export const UNBOUND_WORKSPACE_SENTINEL = '__unbound__';
const STATE_API_PATH = WORKBENCH_STATE_PATHS.workspaceBindings;
const DIRECTORY_API_PATH = WORKBENCH_STATE_PATHS.workspaceDirectory;

export interface WorkspaceOnboardingState {
  defaultWorkspaceId: string | null;
  onboardingDismissed: boolean;
}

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

/**
 * Compatibility hydration entry point (ADR-0038): `dsh` owns the canonical
 * `defaultWorkspaceId` and custom Phytory workspace onboarding is retired, so
 * this reads live host default state without touching legacy onboarding keys.
 */
export async function hydrateWorkspaceOnboardingFromHost(): Promise<WorkspaceOnboardingState> {
  return {
    defaultWorkspaceId: getDefaultWorkspaceId(),
    onboardingDismissed: true,
  };
}

export function getDefaultWorkspaceId(): string | null {
  if (!hasMaterialsHostBridge()) return null;
  return readHostDefaultWorkspaceId(defaultMaterialsHost);
}

export function isWorkspaceOnboardingDismissed(): boolean {
  return true;
}

/** Retired no-op (ADR-0038): default workspace ownership belongs solely to `dsh`. */
export async function setDefaultWorkspaceId(_workspaceId: string | null): Promise<void> {
  // Intentionally do not write `phytory.default-workspace.v1` or PUT `/workspace-onboarding`.
}

/** Retired no-op (ADR-0038): custom workspace onboarding modal is retired. */
export async function setWorkspaceOnboardingDismissed(_dismissed: boolean): Promise<void> {
  // Intentionally do not write `phytory.workspace-onboarding-dismissed.v1` or PUT `/workspace-onboarding`.
}

/** Reset module cache (used in tests). */
export function resetWorkspaceOnboardingCache(): void {
  // No module-level onboarding cache retained after ADR-0038.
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

/**
 * Resolve `dsh`'s active default workspace against available host workspaces
 * without writing any legacy Phytory default/onboarding state.
 */
export function syncDefaultWorkspaceFromItems(
  items: ReadonlyArray<{ workspaceId: string; title?: string; path?: string }>,
  explicitHostDefaultWorkspaceId?: string | null,
): {
  workspaceId: string | null;
  fellBack: boolean;
  clearedStale: boolean;
  notice: string | null;
} {
  const resolution = resolveAvailableDefaultWorkspaceId(items, explicitHostDefaultWorkspaceId);
  return { ...resolution, notice: null };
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

export function inheritedCanvasWorkspace(projectId: string, sourceIds: string[], nodes: WorkbenchNode[]): string | undefined {
  return resolveCanvasWorkspaceBinding(projectId, sourceIds, nodes).workspaceId;
}

/**
 * Determine whether an open project canvas is currently in Ungrouped (`未分组`) safe read-only mode
 * (legacy `__unbound__`, missing ownership with registered host workspaces, or removed workspace).
 */
export function isCanvasUngroupedReadOnly(
  state: {
    source?: 'project' | 'corpus' | 'share' | null;
    projectId?: string | null;
    phytoryWorkspaceId?: string | null;
    readOnly?: boolean;
    recordPresentation?: boolean;
    switchingProject?: boolean;
    projectRecovery?: 'missing' | 'unreadable' | null;
    ungroupedReadOnly?: boolean;
    nodes?: WorkbenchNode[];
  },
  hostState?: HostWorkspacesState | null,
): boolean {
  if (
    state.source !== 'project'
    || !state.projectId
    || state.readOnly
    || state.recordPresentation
    || state.switchingProject
    || (state.projectRecovery !== null && state.projectRecovery !== undefined)
  ) {
    return false;
  }
  const activeWsId = normalizeConcreteWorkspaceId(state.phytoryWorkspaceId);
  if (activeWsId) {
    if (hostState?.phase === 'ready' && !hostState.items.some((item) => item.workspaceId === activeWsId)) {
      return true;
    }
    return false;
  }
  if (state.ungroupedReadOnly) return true;
  const resolved = resolveCanvasWorkspaceBinding(state.projectId, [], state.nodes ?? []);
  if (resolved.workspaceId) return false;
  if (resolved.explicitlyUnbound) return true;
  const effectiveHostState = hostState !== undefined
    ? hostState
    : (hasMaterialsHostBridge() ? readHostWorkspacesState(defaultMaterialsHost) : null);
  return Boolean(effectiveHostState?.phase === 'ready' && effectiveHostState.items.length > 0);
}
