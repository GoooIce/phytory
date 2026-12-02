import type { WorkbenchNode } from './model.ts';
import './host-bridge.ts';
import {
  WORKBENCH_STATE_PATHS,
  WORKBENCH_STATE_SCHEMA_VERSION,
} from '../../../packages/workbench-protocols/src/workbench-state-contract.mjs';

const WORKSPACE_PREFIX = 'phytory.canvas-workspace.v1:';
const DEFAULT_WORKSPACE_KEY = 'phytory.default-workspace.v1';
const ONBOARDING_DISMISSED_KEY = 'phytory.workspace-onboarding-dismissed.v1';
export const UNBOUND_WORKSPACE_SENTINEL = '__unbound__';
const STATE_API_PATH = WORKBENCH_STATE_PATHS.workspaceBindings;
const ONBOARDING_API_PATH = WORKBENCH_STATE_PATHS.workspaceOnboarding;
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

let cachedOnboardingState: WorkspaceOnboardingState | null = null;

function readCachedOnboarding(): WorkspaceOnboardingState {
  if (cachedOnboardingState !== null) return cachedOnboardingState;
  let defaultWorkspaceId: string | null = null;
  let onboardingDismissed = false;
  try {
    const rawDefault = globalThis.localStorage?.getItem(DEFAULT_WORKSPACE_KEY);
    if (typeof rawDefault === 'string' && rawDefault.trim()) defaultWorkspaceId = rawDefault.trim();
    onboardingDismissed = globalThis.localStorage?.getItem(ONBOARDING_DISMISSED_KEY) === '1';
  } catch { /* ignore storage errors */ }
  return { defaultWorkspaceId, onboardingDismissed };
}

function writeLocalOnboarding(next: WorkspaceOnboardingState): void {
  cachedOnboardingState = next;
  try {
    if (next.defaultWorkspaceId) globalThis.localStorage?.setItem(DEFAULT_WORKSPACE_KEY, next.defaultWorkspaceId);
    else globalThis.localStorage?.removeItem(DEFAULT_WORKSPACE_KEY);
    if (next.onboardingDismissed) globalThis.localStorage?.setItem(ONBOARDING_DISMISSED_KEY, '1');
    else globalThis.localStorage?.removeItem(ONBOARDING_DISMISSED_KEY);
  } catch { /* ignore */ }
}

async function syncOnboardingToHost(next: WorkspaceOnboardingState): Promise<void> {
  if (!canSyncHostState()) return;
  try {
    await fetch(ONBOARDING_API_PATH, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        schemaVersion: WORKBENCH_STATE_SCHEMA_VERSION,
        defaultWorkspaceId: next.defaultWorkspaceId,
        onboardingDismissed: next.onboardingDismissed,
      }),
    });
  } catch { /* best-effort host sync */ }
}

export async function hydrateWorkspaceOnboardingFromHost(): Promise<WorkspaceOnboardingState> {
  const local = readCachedOnboarding();
  if (typeof fetch !== 'function') {
    cachedOnboardingState = local;
    return local;
  }
  try {
    const response = await fetch(ONBOARDING_API_PATH, { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) {
      cachedOnboardingState = local;
      return local;
    }
    const payload = await response.json() as unknown;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      cachedOnboardingState = local;
      return local;
    }
    const record = payload as Record<string, unknown>;
    const hostDefault = typeof record.defaultWorkspaceId === 'string' && record.defaultWorkspaceId.trim()
      ? record.defaultWorkspaceId.trim()
      : null;
    const hostDismissed = record.onboardingDismissed === true;
    const merged: WorkspaceOnboardingState = {
      defaultWorkspaceId: hostDefault ?? local.defaultWorkspaceId,
      onboardingDismissed: hostDismissed || local.onboardingDismissed,
    };
    writeLocalOnboarding(merged);
    return merged;
  } catch {
    cachedOnboardingState = local;
    return local;
  }
}

export function getDefaultWorkspaceId(): string | null {
  return readCachedOnboarding().defaultWorkspaceId;
}

export function isWorkspaceOnboardingDismissed(): boolean {
  return readCachedOnboarding().onboardingDismissed;
}

export async function setDefaultWorkspaceId(workspaceId: string | null): Promise<void> {
  const normalized = typeof workspaceId === 'string' && workspaceId.trim() ? workspaceId.trim() : null;
  const prev = readCachedOnboarding();
  const next: WorkspaceOnboardingState = {
    defaultWorkspaceId: normalized,
    onboardingDismissed: normalized ? true : prev.onboardingDismissed,
  };
  writeLocalOnboarding(next);
  await syncOnboardingToHost(next);
  if (typeof globalThis.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    globalThis.dispatchEvent(new CustomEvent('wb-default-workspace-changed', {
      detail: { defaultWorkspaceId: normalized },
    }));
  }
}

export async function setWorkspaceOnboardingDismissed(dismissed: boolean): Promise<void> {
  const prev = readCachedOnboarding();
  const next: WorkspaceOnboardingState = {
    defaultWorkspaceId: prev.defaultWorkspaceId,
    onboardingDismissed: dismissed,
  };
  writeLocalOnboarding(next);
  await syncOnboardingToHost(next);
}

/** Reset module cache (used in tests). */
export function resetWorkspaceOnboardingCache(): void {
  cachedOnboardingState = null;
}

export function resolveAvailableDefaultWorkspaceId(
  workspaces: ReadonlyArray<{ workspaceId: string }>,
): { workspaceId: string | null; fellBack: boolean; clearedStale: boolean } {
  const saved = getDefaultWorkspaceId();
  if (!saved) return { workspaceId: null, fellBack: false, clearedStale: false };
  if (workspaces.some(item => item.workspaceId === saved)) {
    return { workspaceId: saved, fellBack: false, clearedStale: false };
  }
  if (workspaces.length > 0) {
    return { workspaceId: workspaces[0].workspaceId, fellBack: true, clearedStale: false };
  }
  return { workspaceId: null, fellBack: false, clearedStale: true };
}

export interface HostWorkspaceSummary {
  workspaceId: string;
  title?: string;
  path?: string;
  sessionIds: string[];
}

export interface HostWorkspacesState {
  phase: 'loading' | 'ready' | 'error' | 'unavailable';
  items: HostWorkspaceSummary[];
}

export interface HostResearchMaterialsReader {
  listWorkspaces?: () => HostWorkspaceSummary[];
  getWorkspacesState?: () => HostWorkspacesState;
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
    return hostMaterials.getWorkspacesState();
  }
  try {
    return { phase: 'ready', items: hostMaterials.listWorkspaces?.() ?? [] };
  } catch {
    return { phase: 'loading', items: [] };
  }
}

/**
 * Reconcile the saved default workspace against available host workspaces,
 * persisting stale-clear or fallback updates and returning an optional notice.
 */
export function syncDefaultWorkspaceFromItems(
  items: ReadonlyArray<{ workspaceId: string; title?: string }>,
): {
  workspaceId: string | null;
  fellBack: boolean;
  clearedStale: boolean;
  notice: string | null;
} {
  const resolution = resolveAvailableDefaultWorkspaceId(items);
  if (resolution.clearedStale) {
    void setDefaultWorkspaceId(null);
    return {
      ...resolution,
      notice: '原默认工作区已移除，请重新建立或选择本地工作区。',
    };
  }
  if (resolution.fellBack && resolution.workspaceId) {
    const nextWs = items.find(item => item.workspaceId === resolution.workspaceId);
    void setDefaultWorkspaceId(resolution.workspaceId);
    return {
      ...resolution,
      notice: `原默认工作区已移除，已自动回退到「${nextWs?.title || resolution.workspaceId}」。`,
    };
  }
  return { ...resolution, notice: null };
}

export async function fetchDefaultWorkspaceDirectory(): Promise<WorkspaceDirectorySuggestion | null> {
  if (typeof fetch !== 'function') return null;
  try {
    const response = await fetch(DIRECTORY_API_PATH, { credentials: 'same-origin', cache: 'no-store' });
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
  const response = await fetch(DIRECTORY_API_PATH, {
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
  return typeof window !== 'undefined' && typeof document !== 'undefined' && typeof fetch === 'function';
}

function collectLocalWorkspaceBindings(): Record<string, string> {
  const bindings: Record<string, string> = {};
  const storage = globalThis.localStorage;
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
  if (!canSyncHostState()) return;
  const bindings = collectLocalWorkspaceBindings();
  if (workspaceId) bindings[projectId] = workspaceId;
  else delete bindings[projectId];
  void fetch(STATE_API_PATH, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ schemaVersion: WORKBENCH_STATE_SCHEMA_VERSION, bindings }),
  }).catch(() => {});
}

/** Hydrate workspace bindings from the ADR 0039 host state store when available. */
export async function hydrateCanvasWorkspaceBindingsFromHost(): Promise<Record<string, string>> {
  const local = collectLocalWorkspaceBindings();
  if (typeof fetch !== 'function') return local;
  try {
    const response = await fetch(STATE_API_PATH, { credentials: 'same-origin', cache: 'no-store' });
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
        try { globalThis.localStorage?.setItem(key(projectId), workspaceId); } catch { /* ignore */ }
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
    const raw = globalThis.localStorage?.getItem(key(projectId));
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
  globalThis.localStorage.setItem(key(projectId), stored);
  syncWorkspaceBindingsToHost(projectId, stored);
  if (typeof globalThis.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    globalThis.dispatchEvent(new CustomEvent('wb-workspace-bound', {
      detail: { projectId, workspaceId: publicWorkspaceId },
    }));
  }
}

export function resolveCanvasWorkspaceBinding(
  projectId: string,
  sourceIds: string[] = [],
  nodes: WorkbenchNode[] = [],
): ResolvedCanvasWorkspaceBinding {
  const source = nodes.find(node => node.id === sourceIds[0]);
  const owner = source?.data.canvasAnswer ? nodes.find(node => node.id === source.data.canvasAnswer?.requestNodeId) : source;
  const explicit = owner?.data.questionDraft?.workspaceId;
  if (typeof explicit === 'string' && explicit && explicit !== UNBOUND_WORKSPACE_SENTINEL) {
    return { workspaceId: explicit, source: 'node', explicitlyUnbound: false };
  }
  const snapshot = owner?.data.researchSendSnapshot as { convention?: { workspaceId?: unknown } } | undefined;
  if (
    typeof snapshot?.convention?.workspaceId === 'string'
    && snapshot.convention.workspaceId
    && snapshot.convention.workspaceId !== UNBOUND_WORKSPACE_SENTINEL
  ) {
    return { workspaceId: snapshot.convention.workspaceId, source: 'node', explicitlyUnbound: false };
  }
  const sessionId = source?.data.canvasAnswer?.sessionId ?? source?.data.importSessionId ?? owner?.data.canvasExecution?.sessionId;
  if (sessionId && typeof window !== 'undefined') {
    try {
      const matches = window.__dshThoughtDagHost?.researchMaterials?.listWorkspaces().filter(item => item.sessionIds.includes(sessionId));
      if (matches?.length === 1) {
        return { workspaceId: matches[0].workspaceId, source: 'node', explicitlyUnbound: false };
      }
    } catch { /* no authoritative source mapping; try the explicit canvas choice */ }
  }
  const remembered = readRememberedCanvasWorkspaceRaw(projectId);
  if (remembered === UNBOUND_WORKSPACE_SENTINEL) {
    return { workspaceId: undefined, source: 'explicit-unbound', explicitlyUnbound: true };
  }
  if (remembered) {
    return { workspaceId: remembered, source: 'canvas', explicitlyUnbound: false };
  }
  const fallbackDefault = getDefaultWorkspaceId();
  if (!fallbackDefault) {
    return { workspaceId: undefined, source: 'none', explicitlyUnbound: false };
  }
  if (typeof window !== 'undefined') {
    try {
      const state = window.__dshThoughtDagHost?.researchMaterials?.getWorkspacesState?.();
      if (state?.phase === 'ready') {
        const available = state.items.some(item => item.workspaceId === fallbackDefault);
        return available
          ? { workspaceId: fallbackDefault, source: 'default', explicitlyUnbound: false }
          : { workspaceId: undefined, source: 'none', explicitlyUnbound: false };
      }
      const listed = window.__dshThoughtDagHost?.researchMaterials?.listWorkspaces?.();
      if (Array.isArray(listed)) {
        const available = listed.some(item => item.workspaceId === fallbackDefault);
        return available
          ? { workspaceId: fallbackDefault, source: 'default', explicitlyUnbound: false }
          : { workspaceId: undefined, source: 'none', explicitlyUnbound: false };
      }
    } catch { /* host list not ready yet; still allow default id */ }
  }
  return { workspaceId: fallbackDefault, source: 'default', explicitlyUnbound: false };
}

export function inheritedCanvasWorkspace(projectId: string, sourceIds: string[], nodes: WorkbenchNode[]): string | undefined {
  return resolveCanvasWorkspaceBinding(projectId, sourceIds, nodes).workspaceId;
}
