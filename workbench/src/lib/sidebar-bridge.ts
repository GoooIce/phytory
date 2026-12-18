import {
  createWorkbenchProject,
  deleteWorkbenchProject,
  loadProjectById,
  readProjectCatalog,
  renameWorkbenchProject,
  setActiveProject,
  setWorkbenchProjectArchived,
  subscribeProjectCatalog,
  updateWorkbenchProjectTitleMeta,
} from './graph-storage.ts';
import { DEFAULT_CANVAS_TITLE, type ProjectMeta, type TitleSource } from './model.ts';
import { executeCanvasTitleRegeneration } from './title-actions.ts';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';
import type { MoveCanvasWorkspaceResult } from './workspace-binding-coordinator.ts';
import {
  defaultPresentationModeStore,
  isPresentationActiveForContext,
} from './presentation-mode-store.ts';
import { sessionLabel } from './session-label.ts';
import { canWriteGraph } from './canvas-graph-transaction.ts';
import {
  sessionTurnRegistry,
  type SidebarSessionActivityStatus,
} from './session-turn-registry.ts';
import { readSessionAssociationViews, referenceCanvasSession,
  subscribeSessionAssociations as subscribeIdentityAssociations, type SessionAssociationView } from './session-associations.ts';
import { subscribeCanvasExecutionReceipts } from './canvas-turn/index.ts';
import { repairCanvasSessionAssociation } from './canvas-turn/index.ts';
import {
  UNBOUND_WORKSPACE_SENTINEL,
  readHostWorkspacesState,
  rememberCanvasWorkspace,
  resolveCanvasWorkspaceBinding,
  resolveCreationWorkspaceId,
} from './canvas-workspace-selection.ts';
import { defaultMaterialsHost, hasMaterialsHostBridge } from './host-bridge.ts';
import { getDefaultHostEnvironmentPort } from './host-environment-port.ts';
import { loadSettings, normalizeWorkbenchTheme, type WorkbenchTheme } from './settings.ts';
import type { SettingsCategory, WorkbenchRoute } from './ui-slice.ts';

/** The host sidebar reads only this projection; it never touches the graph. */
export interface SidebarProject {
  id: string;
  name: string;
  archived: boolean;
  updatedAt: number;
  titleSource?: TitleSource;
  titleLocked: boolean;
  workspaceId?: string | null;
}

export interface SidebarProjectsSnapshot {
  activeId: string | null;
  activeName: string | null;
  activeTitleSource: TitleSource | null;
  activeTitleLocked: boolean;
  source: 'project' | 'corpus' | 'share';
  readOnly: boolean;
  switchingProject: boolean;
  route?: WorkbenchRoute;
  activeSessionId?: string | null;
  projects: SidebarProject[];
}

export interface OpenWorkspaceInitDialogOptions {
  mode?: 'onboarding' | 'bind';
  reason?: string;
  preserveActiveCanvasBinding?: boolean;
}

export interface WorkbenchModeSnapshot {
  route: WorkbenchRoute;
  sessionId: string | null;
  workspaceId: string | null;
  workspaceFilter: string;
  stagePresentation: boolean;
  settingsCategory: SettingsCategory | null;
  settingsSection: string | null;
}

function projectRow(
  project: ProjectMeta,
  activeContext?: { projectId: string | null; phytoryWorkspaceId: string | null },
): SidebarProject {
  const binding = resolveCanvasWorkspaceBinding(project.id, [], []);
  let workspaceId: string | null = binding.explicitlyUnbound ? null : (binding.workspaceId ?? null);
  if (
    !binding.explicitlyUnbound
    && activeContext?.projectId === project.id
    && typeof activeContext.phytoryWorkspaceId === 'string'
    && activeContext.phytoryWorkspaceId.trim() !== ''
  ) {
    workspaceId = activeContext.phytoryWorkspaceId.trim();
  }
  return {
    id: project.id,
    name: project.name ?? DEFAULT_CANVAS_TITLE,
    archived: project.archived,
    updatedAt: project.updatedAt,
    ...(project.titleSource !== undefined ? { titleSource: project.titleSource } : {}),
    titleLocked: project.titleLocked === true,
    workspaceId,
  };
}

/** Prefer the live store once it is hydrated; otherwise read the catalog so the
 *  sidebar works while the workbench main panel is unmounted. */
export async function readSidebarProjects(): Promise<SidebarProjectsSnapshot> {
  const state = useWorkbench.getState();
  if (state.ready) {
    const activeContext = { projectId: state.projectId, phytoryWorkspaceId: state.phytoryWorkspaceId };
    return {
      activeId: state.projectId,
      activeName: state.projectName,
      activeTitleSource: state.projectTitleSource,
      activeTitleLocked: state.projectTitleLocked,
      source: state.source ?? 'corpus',
      readOnly: state.readOnly || state.projectRecovery !== null,
      switchingProject: state.switchingProject,
      route: state.route,
      activeSessionId: state.sessionModeSessionId ?? state.reading.session?.id ?? null,
      projects: state.projects.map((project) => projectRow(project, activeContext)),
    };
  }
  const catalog = await readProjectCatalog();
  const activeMeta = catalog.activeId ? catalog.projects.find((p) => p.id === catalog.activeId) : undefined;
  return {
    activeId: catalog.activeId,
    activeName: catalog.activeName,
    activeTitleSource: activeMeta?.titleSource ?? null,
    activeTitleLocked: activeMeta?.titleLocked === true,
    source: catalog.activeId === null ? 'corpus' : 'project',
    readOnly: true,
    switchingProject: false,
    route: state.route,
    activeSessionId: state.sessionModeSessionId ?? state.reading.session?.id ?? null,
    projects: catalog.projects.map((project) => projectRow(project)),
  };
}

/** Switch in place when the store is live; otherwise persist the choice so the
 *  next workbench mount opens it. */
export async function switchSidebarProject(projectId: string): Promise<boolean> {
  const state = useWorkbench.getState();
  if (state.ready && state.projects.some((project) => project.id === projectId)) {
    const opened = await state.switchProject(projectId);
    if (opened) openSidebarCanvas();
    return opened;
  }
  await setActiveProject(projectId);
  openSidebarCanvas();
  return true;
}

/** An explicit canvas entry changes only the view, never the graph or camera. */
export function openSidebarCanvas(): void {
  useWorkbench.getState().enterCanvasMode();
}

/** Enter Session Mode inside native-workbench without leaving the panel. */
export function openSidebarSessionMode(
  sessionId?: string | null,
  options?: { workspaceId?: string | null; createNew?: boolean },
): void {
  const state = useWorkbench.getState();
  const hasWorkspace = options !== undefined && Object.prototype.hasOwnProperty.call(options, 'workspaceId');
  const resolvedWorkspace = hasWorkspace ? (options?.workspaceId ?? null) : undefined;
  const resolvedSession = options?.createNew ? null : sessionId;
  state.enterSessionMode({
    ...(resolvedSession !== undefined ? { sessionId: resolvedSession } : {}),
    ...(hasWorkspace ? { workspaceId: resolvedWorkspace } : {}),
    ...(hasWorkspace && !resolvedWorkspace ? { explicitUnbound: true } : {}),
  });
}

/** Convenience entry point to start a fresh session directly in Session Mode. */
export function createSessionInMode(workspaceId?: string | null): void {
  const state = useWorkbench.getState();
  const wsState = hasMaterialsHostBridge() ? readHostWorkspacesState(defaultMaterialsHost) : null;
  const resolvedWorkspace = resolveCreationWorkspaceId(
    wsState?.phase === 'ready' ? wsState.items : null,
    {
      explicitWorkspaceId: workspaceId,
      activeWorkspaceId: state.sessionModeWorkspaceId || state.phytoryWorkspaceId || state.sidebarWorkspaceFilter || null,
      defaultWorkspaceId: wsState?.defaultWorkspaceId ?? null,
    },
  );
  openSidebarSessionMode(null, {
    ...(resolvedWorkspace ? { workspaceId: resolvedWorkspace } : {}),
    createNew: true,
  });
}

/** Synchronize the shared sidebar Workspace Scope and live Session Mode workspace. */
export function setSidebarWorkspaceFilter(workspaceId: string): void {
  const normalized = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  useWorkbench.getState().setSidebarWorkspaceFilter(normalized);
}

function readStagePresentationActive(state: ReturnType<typeof useWorkbench.getState>): boolean {
  return isPresentationActiveForContext(defaultPresentationModeStore.getSnapshot(), {
    route: state.route,
    workspaceId: state.sessionModeWorkspaceId,
  });
}

/** Open the dual-platform WorkspaceInitDialog from the sidebar switcher without touching the current route. */
export function openWorkspaceInitDialog(options?: OpenWorkspaceInitDialogOptions): boolean {
  const state = useWorkbench.getState();
  if (!canWriteGraph(state, 'graph-edit', { allowUngrouped: true }).ok) return false;
  const mode = options?.mode ?? 'onboarding';
  const defaultReason = state.locale === 'en'
    ? 'Create a new local workspace directory or select an existing local directory for canvases, sessions, and reports.'
    : '新建一个本地工作区目录或选择已有本地目录，用于承载画布、会话与工作区报表。';
  state.openWorkspaceInitPrompt({
    mode,
    command: 'workspace-onboarding',
    reason: typeof options?.reason === 'string' && options.reason.trim() !== ''
      ? options.reason.trim()
      : defaultReason,
    preserveActiveCanvasBinding: options?.preserveActiveCanvasBinding ?? true,
  });
  return useWorkbench.getState().workspaceInitPrompt !== null;
}

/** Navigate inside native-workbench to a specific Settings section (e.g. `'models'`). */
export function openSettingsSection(section: string, category?: SettingsCategory): boolean {
  const state = useWorkbench.getState();
  if (state.readOnly) return false;
  state.openSettingsSection(section, category);
  return true;
}

export function readSidebarSessionActivities(): Readonly<Record<string, SidebarSessionActivityStatus>> {
  return sessionTurnRegistry.getSidebarSessionStatuses();
}

export function subscribeSidebarSessionActivities(listener: () => void): () => void {
  let last = sessionTurnRegistry.getSidebarSessionStatuses();
  return sessionTurnRegistry.subscribe(() => {
    const next = sessionTurnRegistry.getSidebarSessionStatuses();
    if (next !== last) {
      last = next;
      listener();
    }
  });
}

export async function notifySidebarSessionRenamed(sessionId: string, title?: string | null): Promise<void> {
  await sessionTurnRegistry.handleHostSessionRenamed(sessionId, title);
}

export function readWorkbenchMode(): WorkbenchModeSnapshot {
  const state = useWorkbench.getState();
  const onSettings = state.route === 'aux';
  return {
    route: state.route,
    sessionId: state.sessionModeSessionId ?? state.reading.session?.id ?? null,
    workspaceId: state.sessionModeWorkspaceId,
    workspaceFilter: state.sidebarWorkspaceFilter,
    stagePresentation: readStagePresentationActive(state),
    settingsCategory: onSettings ? state.settingsCategory : null,
    settingsSection: onSettings ? (state.settingsActiveSection ?? state.settingsFocusSection ?? null) : null,
  };
}

export function subscribeWorkbenchMode(listener: () => void): () => void {
  let lastStagePresentation = readStagePresentationActive(useWorkbench.getState());
  const offWorkbench = useWorkbench.subscribe((state, previous) => {
    const nextStagePresentation = readStagePresentationActive(state);
    const settingsChanged = (state.route === 'aux' || previous.route === 'aux')
      && (
        state.settingsCategory !== previous.settingsCategory
        || state.settingsActiveSection !== previous.settingsActiveSection
        || state.settingsFocusSection !== previous.settingsFocusSection
      );
    if (
      state.route !== previous.route
      || state.sessionModeSessionId !== previous.sessionModeSessionId
      || state.sessionModeWorkspaceId !== previous.sessionModeWorkspaceId
      || state.sidebarWorkspaceFilter !== previous.sidebarWorkspaceFilter
      || state.reading.session?.id !== previous.reading.session?.id
      || settingsChanged
      || nextStagePresentation !== lastStagePresentation
    ) {
      lastStagePresentation = nextStagePresentation;
      listener();
    }
  });
  const offPresentation = defaultPresentationModeStore.subscribe(() => {
    const nextStagePresentation = readStagePresentationActive(useWorkbench.getState());
    if (nextStagePresentation !== lastStagePresentation) {
      lastStagePresentation = nextStagePresentation;
      listener();
    }
  });
  return () => {
    offWorkbench();
    offPresentation();
  };
}

// Write verbs. The workbench panel may be unmounted while the sidebar is up,
// so each one falls back to the storage layer and lets the next mount read it.
export async function createSidebarCanvas(
  name?: string,
  options?: { workspaceId?: string | null },
): Promise<string | null> {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  const isCustomName = trimmed !== '' && trimmed !== DEFAULT_CANVAS_TITLE;
  const state = useWorkbench.getState();
  const rawExplicit = typeof options?.workspaceId === 'string' && options.workspaceId.trim()
    ? options.workspaceId.trim()
    : null;
  const explicitWorkspaceId = rawExplicit && rawExplicit !== UNBOUND_WORKSPACE_SENTINEL ? rawExplicit : null;
  const activeWorkspaceId = state.sidebarWorkspaceFilter.trim()
    || state.phytoryWorkspaceId?.trim()
    || state.sessionModeWorkspaceId?.trim()
    || null;
  const wsState = hasMaterialsHostBridge() ? readHostWorkspacesState(defaultMaterialsHost) : null;
  let resolvedWorkspaceId = resolveCreationWorkspaceId(
    wsState?.phase === 'ready' ? wsState.items : null,
    {
      explicitWorkspaceId,
      activeWorkspaceId,
      defaultWorkspaceId: wsState?.defaultWorkspaceId ?? null,
    },
  );
  if (
    !resolvedWorkspaceId
    && wsState?.phase === 'ready'
    && wsState.items.length === 0
    && !state.recordPresentation
    && typeof defaultMaterialsHost.initializeDefault === 'function'
  ) {
    const initialized = await defaultMaterialsHost.initializeDefault().catch(() => null);
    resolvedWorkspaceId = initialized?.workspaceId ?? null;
  }
  const createOptions = {
    ...(isCustomName ? { source: 'user' as const, locked: true } : {}),
    ...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
  };
  if (state.ready) {
    const id = await state.createCanvas(name, createOptions);
    if (id !== null) openSidebarCanvas();
    return id;
  }
  const id = await createWorkbenchProject(name, createOptions);
  if (resolvedWorkspaceId) {
    rememberCanvasWorkspace(id, resolvedWorkspaceId);
  }
  await setActiveProject(id);
  openSidebarCanvas();
  return id;
}

export async function renameSidebarCanvas(projectId: string, name: string): Promise<boolean> {
  const state = useWorkbench.getState();
  if (state.ready) return state.renameCanvas(projectId, name, { source: 'user', locked: true });
  await renameWorkbenchProject(projectId, name, { source: 'user', locked: true });
  return true;
}

export async function unlockSidebarCanvasTitle(projectId: string): Promise<boolean> {
  const state = useWorkbench.getState();
  if (state.ready) return state.unlockCanvasTitle(projectId);
  await updateWorkbenchProjectTitleMeta(projectId, { titleLocked: false });
  return true;
}

export async function regenerateSidebarCanvasTitle(projectId: string): Promise<boolean> {
  const state = useWorkbench.getState();
  if (state.ready) return state.regenerateCanvasTitle(projectId);
  return executeCanvasTitleRegeneration({
    projectId,
    handlers: state.getTitleActionHandlers(),
    loadNodes: async () => {
      const loaded = await loadProjectById(projectId).catch(() => null);
      return loaded && loaded.recovery === undefined ? loaded.graph.nodes : [];
    },
    applyFallbackTitle: async (nextTitle) => {
      await renameWorkbenchProject(projectId, nextTitle, { source: 'fallback', locked: false, force: true });
      return true;
    },
  });
}

export async function archiveSidebarCanvas(projectId: string, archived = true): Promise<boolean> {
  const state = useWorkbench.getState();
  if (state.ready) return state.archiveCanvas(projectId, archived);
  await setWorkbenchProjectArchived(projectId, archived);
  return true;
}

export async function deleteSidebarCanvas(projectId: string): Promise<boolean> {
  const state = useWorkbench.getState();
  if (state.ready) return state.deleteCanvas(projectId);
  await deleteWorkbenchProject(projectId);
  return true;
}

export async function moveSidebarCanvasToWorkspace(
  projectId: string,
  workspaceId: string,
): Promise<MoveCanvasWorkspaceResult> {
  return defaultWorkspaceBindingCoordinator.moveCanvasToWorkspace(projectId, workspaceId);
}

export function subscribeSidebarProjects(listener: () => void): () => void {
  const unsubStore = useWorkbench.subscribe((state, previous) => {
    if (
      state.ready !== previous.ready
      || state.source !== previous.source
      || state.projects !== previous.projects
      || state.projectId !== previous.projectId
      || state.projectName !== previous.projectName
      || state.projectTitleSource !== previous.projectTitleSource
      || state.projectTitleLocked !== previous.projectTitleLocked
      || state.readOnly !== previous.readOnly
      || state.switchingProject !== previous.switchingProject
      || state.phytoryWorkspaceId !== previous.phytoryWorkspaceId
      || state.route !== previous.route
      || state.sessionModeSessionId !== previous.sessionModeSessionId
    ) listener();
  });
  const onWorkspaceChanged = () => listener();
  const env = getDefaultHostEnvironmentPort();
  const offBound = env.events.onWorkspaceBound(onWorkspaceChanged);
  const offDefault = env.events.onDefaultWorkspaceChanged(onWorkspaceChanged);
  return () => {
    unsubStore();
    offBound();
    offDefault();
  };
}

export type SidebarSessionAssociation = SessionAssociationView & {
  lifecycle: 'active' | 'archived' | 'deleted' | 'unknown';
};

/** Pending new-execution intent is a known failed/incomplete link, never an
 * empty group. Recorded and historical receipts cannot reconstruct lost links. */
export async function readSidebarSessionAssociations(): Promise<SidebarSessionAssociation[]> {
  const associations = readSessionAssociationViews();
  const catalog = await readProjectCatalog({ strict: true });
  return associations.map(association => {
    const project = catalog.projects.find(project => project.id === association.projectId);
    const metadata = catalog.lifecycleProjects.find(project => project.projectId === association.projectId);
    return { ...association,
      projectName: project?.name ?? metadata?.projectName ?? association.projectName,
      lifecycle: project ? (project.archived ? 'archived' as const : 'active' as const)
        : metadata?.lifecycle === 'deleted' ? 'deleted' as const : 'unknown' as const };
  });
}

export function subscribeSidebarSessionAssociations(listener: () => void): () => void {
  const subscriptions = [subscribeIdentityAssociations(listener), subscribeCanvasExecutionReceipts(listener), subscribeProjectCatalog(listener)];
  return () => { for (const unsubscribe of subscriptions) unsubscribe(); };
}

/** Explicit navigation reference only: no import, host mutation or execution. */
export async function referenceSidebarSession(sessionId: string, projectId: string): Promise<void> {
  const assertWritable = () => {
    const state = useWorkbench.getState();
    if (!state.ready || state.source !== 'project' || state.readOnly || state.projectRecovery !== null
      || state.switchingProject || state.projectId !== projectId) {
      throw new Error('请先打开要关联的可编辑画布，再选择原会话');
    }
  };
  assertWritable();
  const catalog = await readProjectCatalog({ strict: true });
  const project = catalog.projects.find(project => project.id === projectId);
  if (!project || project.archived) throw new Error('目标画布不存在或已归档，未建立关联');
  assertWritable();
  referenceCanvasSession(projectId, project.name ?? '未命名画布', sessionId);
}

export function readWorkbenchTheme(): WorkbenchTheme {
  const state = useWorkbench.getState();
  return normalizeWorkbenchTheme(state.theme ?? loadSettings().theme);
}

export function setWorkbenchTheme(theme: WorkbenchTheme): void {
  useWorkbench.getState().setTheme(normalizeWorkbenchTheme(theme));
}

export function subscribeWorkbenchTheme(listener: (theme: WorkbenchTheme) => void): () => void {
  return useWorkbench.subscribe((state, previous) => {
    if (state.theme !== previous.theme) {
      listener(normalizeWorkbenchTheme(state.theme));
    }
  });
}

export function readSidebarCollapsed(): boolean {
  return Boolean(useWorkbench.getState().sidebarCollapsed);
}

export function setSidebarCollapsed(collapsed: boolean): void {
  useWorkbench.getState().setSidebarCollapsed(Boolean(collapsed));
}

export function subscribeSidebarCollapsed(listener: (collapsed: boolean) => void): () => void {
  return useWorkbench.subscribe((state, previous) => {
    if (state.sidebarCollapsed !== previous.sidebarCollapsed) {
      listener(Boolean(state.sidebarCollapsed));
    }
  });
}

const sidebarSearchFocusListeners = new Set<() => void>();

export function subscribeSidebarSearchFocus(listener: () => void): () => void {
  sidebarSearchFocusListeners.add(listener);
  return () => {
    sidebarSearchFocusListeners.delete(listener);
  };
}

/** Expand the host sidebar if collapsed and focus `#td-sidebar-search` without switching routes. */
export function focusSidebarSearch(): boolean {
  if (sidebarSearchFocusListeners.size > 0) {
    let handled = false;
    for (const listener of sidebarSearchFocusListeners) {
      try {
        listener();
        handled = true;
      } catch {
        /* ignore listener errors */
      }
    }
    return handled;
  }
  let dispatched = false;
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent('wb-focus-sidebar-search'));
    dispatched = true;
  }
  if (typeof document !== 'undefined') {
    const input = document.getElementById?.('td-sidebar-search')
      ?? document.querySelector?.<HTMLElement>('[data-td-workspaces-search]');
    if (input && typeof input.focus === 'function') {
      input.focus();
      if ('select' in input && typeof (input as HTMLInputElement).select === 'function') {
        (input as HTMLInputElement).select();
      }
      return true;
    }
  }
  return dispatched;
}

/**
 * Single cross-mode Quick Search (`⌘K`) semantics shared between
 * `handleWorkbenchGlobalShortcut` and the Desktop Menu `quick-search` command
 * (ADR-0025 / ADR-0031): Canvas Mode opens Canvas Quick Search; Session Mode,
 * Settings, Extension Panels, or inactive workbench panels expand and focus
 * the shared left sidebar search input.
 */
export function triggerWorkbenchQuickSearch(options?: {
  route?: WorkbenchRoute | string;
  isWorkbenchActive?: boolean;
}): boolean {
  const route = options?.route ?? useWorkbench.getState().route;
  const workbenchActive = options?.isWorkbenchActive ?? true;
  if (workbenchActive && route === 'canvas') {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('wb-open-quick-search'));
      return true;
    }
    return false;
  }
  return focusSidebarSearch();
}

export const sidebarBridge = {
  sessionLabel,
  snapshot: readSidebarProjects,
  switchProject: switchSidebarProject,
  openCanvas: openSidebarCanvas,
  openSessionMode: openSidebarSessionMode,
  createSessionInMode,
  setWorkspaceFilter: setSidebarWorkspaceFilter,
  openWorkspaceInitDialog,
  openSettingsSection,
  focusSidebarSearch,
  subscribeSidebarSearchFocus,
  readWorkbenchMode,
  subscribeWorkbenchMode,
  readSessionActivities: readSidebarSessionActivities,
  subscribeSessionActivities: subscribeSidebarSessionActivities,
  notifySessionRenamed: notifySidebarSessionRenamed,
  readTheme: readWorkbenchTheme,
  setTheme: setWorkbenchTheme,
  subscribeTheme: subscribeWorkbenchTheme,
  readSidebarCollapsed,
  setSidebarCollapsed,
  subscribeSidebarCollapsed,
  subscribe: subscribeSidebarProjects,
  createProject: createSidebarCanvas,
  renameProject: renameSidebarCanvas,
  unlockProjectTitle: unlockSidebarCanvasTitle,
  regenerateProjectTitle: regenerateSidebarCanvasTitle,
  archiveProject: archiveSidebarCanvas,
  deleteProject: deleteSidebarCanvas,
  moveCanvasToWorkspace: moveSidebarCanvasToWorkspace,
  sessionAssociations: readSidebarSessionAssociations,
  subscribeSessionAssociations: subscribeSidebarSessionAssociations,
  referenceSession: referenceSidebarSession,
  retrySessionAssociation: repairCanvasSessionAssociation,
};
