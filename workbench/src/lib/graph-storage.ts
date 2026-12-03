import { set } from 'idb-keyval';
import { defaultKeyvalStore } from './local-material-storage.ts';
import {
  CORPUS_FLAG_KEY,
  DEFAULT_CANVAS_TITLE,
  PROJECTS_KEY,
  PROJECT_KEY_PREFIX,
  STAGING_KEY,
  corpusOverride,
  decodeGraph,
  encodeGraph,
  encodeStagingGraph,
  lastProjectFromMeta,
  projectListFromMeta,
  sanitizeCanvasTitleAutoState,
  stagingSource,
  type CanvasTitleAutoState,
  type DecodedGraph,
  type ProjectMeta,
  type TitleSource,
  type WorkbenchGraph,
} from './model.ts';
import { isValidTitleSource } from '../../../packages/workbench-protocols/src/canvas-title-contract.mjs';
import { isCardInteractiveViewAllowedForNode } from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';
import { DEFAULT_CORPUS, corpusGraph, isCorpusId } from './corpus.ts';
import { readCanvasStorage, sharedCanvasEnabled, setSharedActiveProject, transactSharedCanvases } from './shared-canvas-client.ts';
import { mergeCanvasValues, SharedCanvasConflictError } from './shared-canvas-merge.ts';

export interface CanvasLifecycleMetadata {
  projectId: string;
  projectName: string;
  lifecycle: 'active' | 'archived' | 'deleted';
}
const catalogListeners = new Set<() => void>();
export function subscribeProjectCatalog(listener: () => void): () => void {
  catalogListeners.add(listener);
  return () => { catalogListeners.delete(listener); };
}
function publishCatalog(): void {
  for (const listener of catalogListeners) { try { listener(); } catch { /* readers own their errors */ } }
}

function catalogLifecycle(raw: unknown): CanvasLifecycleMetadata[] {
  const decoded = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const metadata = isCatalogEntry(decoded) ? decoded.canvasLifecycle : undefined;
  if (metadata === undefined) return [];
  if (!isCatalogEntry(metadata) || metadata.version !== 1 || !Array.isArray(metadata.projects)
    || !metadata.projects.every(entry => isCatalogEntry(entry)
      && typeof entry.projectId === 'string' && entry.projectId.trim() !== ''
      && typeof entry.projectName === 'string' && entry.projectName.trim() !== ''
      && (entry.lifecycle === 'active' || entry.lifecycle === 'archived' || entry.lifecycle === 'deleted'))) {
    throw new Error('画布生命周期元数据无法读取');
  }
  const rows = metadata.projects as CanvasLifecycleMetadata[];
  if (new Set(rows.map(row => row.projectId)).size !== rows.length) throw new Error('画布生命周期身份重复');
  return rows;
}

// A blocked IndexedDB must not leave the workbench on a blank screen.
// Restoration reads fail explicitly; an unavailable project is never a demo.
const READ_TIMEOUT_MS = 1_500;

/** Resolve the saved project identity before reading its graph. */
export function projectRestorationTarget(meta: unknown): { id: string; name?: string } | null {
  if (meta === undefined) return null;
  const decoded: unknown = typeof meta === 'string' ? JSON.parse(meta) : meta;
  if (decoded === null || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error('画布目录无法解码');
  const record = decoded as Record<string, unknown>;
  if (!Array.isArray(record.projects)
    || record.activeId != null && (typeof record.activeId !== 'string' || record.activeId === '')) {
    throw new Error('画布目录无法解码');
  }
  if (typeof record.activeId === 'string' && record.activeId !== '') {
    const project = projectListFromMeta(decoded).find((entry) => entry.id === record.activeId);
    return { id: record.activeId, ...(project?.name === undefined ? {} : { name: project.name }) };
  }
  return lastProjectFromMeta(meta);
}

export interface LoadedGraph {
  graph: WorkbenchGraph;
  /** Present for a real project: write-back needs the raw records. */
  decoded: DecodedGraph | null;
  error: string | null;
  recovery?: 'missing' | 'unreadable';
}

async function readStored(key: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('本地画布读取超时，请重试')), READ_TIMEOUT_MS);
    Promise.resolve().then(() => readCanvasStorage(key)).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

function unavailableProject(projectId: string | undefined, projectName: string | undefined,
  recovery: 'missing' | 'unreadable', error: string): LoadedGraph {
  return {
    graph: { nodes: [], edges: [], source: 'project',
      ...(projectId === undefined ? {} : { projectId }),
      ...(projectName === undefined ? {} : { projectName }) },
    decoded: null, error, recovery,
  };
}

function readWithTimeout<T>(promise: Promise<T>, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(fallback), READ_TIMEOUT_MS);
    promise.then(finish).catch(() => finish(fallback));
  });
}

async function readStaging(): Promise<LoadedGraph | null> {
  const raw = await readStored(STAGING_KEY);
  if (raw === undefined) return null;
  const decoded = decodeGraph(raw);
  if (decoded === null) throw new Error('本地暂存画布无法解码');
  const meta = stagingSource(raw);
  const corpusId = meta?.corpusId !== undefined && isCorpusId(meta.corpusId) ? meta.corpusId : DEFAULT_CORPUS;
  return {
    graph: { nodes: decoded.nodes, edges: decoded.edges, source: 'corpus', corpusId },
    decoded: null,
    error: null,
  };
}

async function readProject(): Promise<LoadedGraph | null> {
  const meta = await readStored(PROJECTS_KEY);
  const project = projectRestorationTarget(meta);
  if (project === null) return null;
  return loadProjectById(project.id, project.name);
}

/**
 * Restore the canvas graph. Precedence:
 *   1. an explicit corpus override (test/dev hook);
 *   2. the active project's persisted graph (the real canvas store);
 *   3. the workbench's own staged example graph from an earlier edit;
 *   4. an empty canvas for first use.
 * A missing/unreadable selected project stops restoration at step 2.
 */
export async function loadWorkbenchGraph(): Promise<LoadedGraph> {
  const override = corpusOverride();
  if (isCorpusId(override)) {
    return { graph: corpusGraph(override), decoded: null, error: null };
  }
  try {
    const project = await readProject();
    if (project !== null) return project;
    const staging = await readStaging();
    if (staging !== null) return staging;
    return { graph: corpusGraph('empty'), decoded: null, error: null };
  } catch (error) {
    return unavailableProject(undefined, undefined, 'unreadable', error instanceof Error ? error.message : String(error));
  }
}

const projectStore = defaultKeyvalStore;

/** Project a mutation into the stored envelope without normalizing unrelated fields. */
export function encodeProjectMutation(next: WorkbenchGraph, decoded: DecodedGraph): Record<string, unknown> {
  const before = encodeGraph({ nodes: decoded.nodes, edges: decoded.edges }, decoded);
  const after = encodeGraph(next, decoded);
  const nested = decoded.graphRecord !== decoded.envelope;
  const beforeState = (nested ? before.state : before) as Record<string, unknown>;
  const afterState = (nested ? after.state : after) as Record<string, unknown>;
  const patch = (raw: Record<string, unknown>, previous: Record<string, unknown>, changed: Record<string, unknown>) => {
    const result = { ...raw };
    for (const [key, value] of Object.entries(changed)) {
      if (JSON.stringify(previous[key]) !== JSON.stringify(value)) result[key] = value;
    }
    for (const key of Object.keys(previous)) {
      if (!Object.hasOwn(changed, key)) delete result[key];
    }
    return result;
  };
  const nextNodesById = new Map(next.nodes.map(node => [node.id, node]));
  for (const kind of ['nodes', 'edges'] as const) {
    const previous = new Map((beforeState[kind] as Record<string, unknown>[]).map(item => [item.id, item]));
    const raw = kind === 'nodes' ? decoded.rawNodes : decoded.rawEdges;
    afterState[kind] = (afterState[kind] as Record<string, unknown>[]).map(item => {
      const old = previous.get(item.id);
      const saved = raw.get(String(item.id));
      if (old === undefined || saved === undefined) return item;
      const result = patch(saved, old, item);
      // Node/edge data is independently owned. Do not write parser defaults or
      // demote another in-flight receipt while changing just one data field.
      const data = patch((saved.data ?? {}) as Record<string, unknown>,
        (old.data ?? {}) as Record<string, unknown>, (item.data ?? {}) as Record<string, unknown>);
      if (kind === 'nodes' && Object.hasOwn(data, 'cardInteractiveView')) {
        const nextNode = nextNodesById.get(String(item.id));
        if (!nextNode || !isCardInteractiveViewAllowedForNode(nextNode.data)) {
          delete data.cardInteractiveView;
        }
      }
      if (JSON.stringify(data) !== JSON.stringify(saved.data ?? {})) result.data = data;
      else if (Object.hasOwn(saved, 'data')) result.data = saved.data;
      else delete result.data;
      return result;
    });
  }
  return after;
}

function completeSharedGraph(raw: unknown): DecodedGraph {
  const decoded = decodeGraph(raw);
  if (decoded === null) throw new Error('共享画布无法解码；原始记录保留');
  const rows = decoded.graphRecord;
  if (!Array.isArray(rows.nodes) || rows.nodes.length !== decoded.nodes.length
    || (Array.isArray(rows.edges) ? rows.edges.length : 0) !== decoded.edges.length) {
    throw new Error('共享画布包含无法识别的节点或连线；原始记录保留，拒绝覆盖');
  }
  return decoded;
}

/** A newer acknowledged cache must not turn unchanged fields in a dirty UI
 * into edits. Preserve the UI's own decoded base through every save. */
export function encodeSharedProjectMutation(next: WorkbenchGraph, baseline: DecodedGraph, current: unknown): Record<string, unknown> {
  completeSharedGraph(baseline.envelope);
  const currentDecoded = completeSharedGraph(current);
  const key = PROJECT_KEY_PREFIX + next.projectId;
  try {
    return mergeCanvasValues({ [key]: baseline.envelope },
      { [key]: encodeProjectMutation(next, baseline) }, { [key]: currentDecoded.envelope })[key] as Record<string, unknown>;
  } catch (error) {
    if (error instanceof SharedCanvasConflictError) throw new Error('其他人修改了同一处内容；你的未保存改动仍保留，请下载副本后读取共享版本');
    throw error;
  }
}

/** One IndexedDB transaction checks ownership and writes against the current
 * envelope. Missing catalog/graph or a null transform performs no write. */
export async function updatePersistedProject(projectId: string,
  transform: (graph: WorkbenchGraph, decoded: DecodedGraph) => WorkbenchGraph | null,
  baseline?: DecodedGraph | null): Promise<boolean> {
  if (await sharedCanvasEnabled()) return transactSharedCanvases(values => {
    const catalog = values.get(PROJECTS_KEY);
    const meta = projectListFromMeta(catalog).find(entry => entry.id === projectId);
    const raw = values.get(PROJECT_KEY_PREFIX + projectId);
    if (!meta || raw === undefined) return false;
    const decoded = completeSharedGraph(raw);
    const graph: WorkbenchGraph = { source: 'project', projectId, projectName: meta.name, nodes: decoded.nodes, edges: decoded.edges };
    const next = transform(graph, decoded);
    if (next === null) return false;
    if (next.source !== 'project' || next.projectId !== projectId) throw new Error('画布更新不能改变所属项目');
    values.set(PROJECT_KEY_PREFIX + projectId, encodeSharedProjectMutation(next, baseline ?? decoded, raw));
    if (isCatalogEntry(catalog) && Array.isArray(catalog.projects)) values.set(PROJECTS_KEY, { ...catalog,
      projects: catalog.projects.map(entry => isCatalogEntry(entry) && entry.id === projectId ? { ...entry, updatedAt: Date.now() } : entry) });
    return true;
  });
  let opened = false;
  return projectStore('readwrite', store => new Promise<boolean>((resolve, reject) => {
    opened = true;
    let written = false;
    let failure: unknown;
    const tx = store.transaction;
    tx.oncomplete = () => resolve(written);
    tx.onabort = tx.onerror = () => failure !== undefined || written
      ? reject(failure ?? tx.error) : resolve(false);
    const catalog = store.get(PROJECTS_KEY);
    const project = store.get(PROJECT_KEY_PREFIX + projectId);
    let reads = 0;
    const apply = () => {
      if (++reads !== 2) return;
      try {
        const meta = projectListFromMeta(catalog.result).find(entry => entry.id === projectId);
        const decoded = decodeGraph(project.result);
        if (meta === undefined || decoded === null) return;
        const graph: WorkbenchGraph = { source: 'project', projectId,
          ...(meta.name === undefined ? {} : { projectName: meta.name }), nodes: decoded.nodes, edges: decoded.edges };
        const next = transform(graph, decoded);
        if (next === null) return;
        if (next.source !== 'project' || next.projectId !== projectId) throw new Error('画布更新不能改变所属项目');
        store.put(encodeProjectMutation(next, decoded), PROJECT_KEY_PREFIX + projectId);
        written = true;
        const record = catalog.result;
        if (record && typeof record === 'object' && !Array.isArray(record) && Array.isArray(record.projects)) {
          store.put({ ...record, projects: record.projects.map((entry: unknown) => isCatalogEntry(entry) && entry.id === projectId
            ? { ...entry, updatedAt: Date.now() } : entry) }, PROJECTS_KEY);
        }
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    catalog.onsuccess = project.onsuccess = apply;
  })).catch(error => {
    if (!opened) return false;
    throw error;
  });
}

/**
 * Write the graph back. A project graph updates only `state.nodes` and
 * `state.edges` in the existing envelope; every other field and every
 * unowned field inside a node is preserved. A corpus/staging graph keeps its
 * edits in the workbench's own key so the demo never touches a user project.
 */
export async function saveWorkbenchGraph(graph: WorkbenchGraph, _decoded: DecodedGraph | null): Promise<void> {
  if (graph.source === 'project' && graph.projectId !== undefined) {
    if (!await updatePersistedProject(graph.projectId, () => graph, _decoded)) throw new Error('项目持久化记录已消失或无法读取，改动未写入');
    return;
  }
  await set(STAGING_KEY, encodeStagingGraph(graph), projectStore);
}

/** Every persisted canvas (including archived; callers filter). */
export async function listPersistedProjects(): Promise<ProjectMeta[]> {
  const meta = await readWithTimeout(readCanvasStorage(PROJECTS_KEY), undefined);
  return projectListFromMeta(meta);
}

/** Catalog plus the project a fresh mount would open, without touching the store. */
export async function readProjectCatalog(options: { strict?: boolean } = {}): Promise<{
  activeId: string | null;
  activeName: string | null;
  projects: ProjectMeta[];
  lifecycleProjects: CanvasLifecycleMetadata[];
}> {
  const meta = options.strict ? await readStored(PROJECTS_KEY) : await readWithTimeout(readCanvasStorage(PROJECTS_KEY), undefined);
  const active = projectRestorationTarget(meta);
  return {
    activeId: active?.id ?? null,
    activeName: active?.name ?? null,
    projects: projectListFromMeta(meta),
    lifecycleProjects: catalogLifecycle(meta),
  };
}

/** Load one canvas by id, preserving its raw envelope for write-back. */
export async function loadProjectById(projectId: string, projectName?: string): Promise<LoadedGraph> {
  let raw: unknown;
  try {
    raw = await readStored(PROJECT_KEY_PREFIX + projectId);
  } catch (error) {
    return unavailableProject(projectId, projectName, 'unreadable', error instanceof Error ? error.message : String(error));
  }
  if (raw === undefined) return unavailableProject(projectId, projectName, 'missing', '保存的画布不存在或已被删除');
  const decoded = decodeGraph(raw);
  if (decoded === null) {
    return unavailableProject(projectId, projectName, 'unreadable', '保存的画布无法解码');
  }
  if (await sharedCanvasEnabled()) {
    try { completeSharedGraph(raw); }
    catch (error) { return unavailableProject(projectId, projectName, 'unreadable', error instanceof Error ? error.message : String(error)); }
  }
  return {
    graph: {
      nodes: decoded.nodes,
      edges: decoded.edges,
      source: 'project',
      projectId,
      ...(projectName === undefined ? {} : { projectName }),
    },
    decoded,
    error: null,
  };
}

function isCatalogEntry(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

type CatalogRecord = Record<string, unknown> & { projects: unknown[] };

/** Every catalog read-modify-write holds the object store's readwrite lock.
 * This includes navigation and creation, which must preserve lifecycle commits. */
interface ProjectWriter { put: (value: unknown, key: string) => unknown; delete: (key: string) => unknown }
async function mutateProjectCatalog(transform: (record: CatalogRecord, store: ProjectWriter) => CatalogRecord | null): Promise<void> {
  if (await sharedCanvasEnabled()) {
    await transactSharedCanvases(values => {
      const raw = values.get(PROJECTS_KEY);
      const decoded = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const record = decoded === undefined ? { projects: [] } : decoded;
      if (!isCatalogEntry(record) || !Array.isArray(record.projects)) throw new Error('画布目录无法解码');
      catalogLifecycle(record);
      const next = transform(record as CatalogRecord, { put: (value, key) => values.set(key, value), delete: key => values.delete(key) });
      if (next !== null) values.set(PROJECTS_KEY, next);
    });
    publishCatalog();
    return;
  }
  let written = false;
  await projectStore('readwrite', store => new Promise<void>((resolve, reject) => {
    const tx = store.transaction;
    let failure: unknown;
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(failure ?? tx.error ?? new Error('画布更新失败'));
    const request = store.get(PROJECTS_KEY);
    request.onsuccess = () => {
      try {
        const raw: unknown = typeof request.result === 'string' ? JSON.parse(request.result) : request.result;
        projectRestorationTarget(raw);
        const record = raw === undefined ? { projects: [] } : raw;
        if (!isCatalogEntry(record) || !Array.isArray(record.projects)) throw new Error('画布目录无法解码');
        catalogLifecycle(record);
        const next = transform(record as CatalogRecord, store);
        if (next !== null) { store.put(next, PROJECTS_KEY); written = true; }
      } catch (error) { failure = error; tx.abort(); }
    };
  }));
  if (written) publishCatalog();
}

export interface CreateWorkbenchProjectOptions {
  source?: TitleSource;
  locked?: boolean;
  titleAutoState?: CanvasTitleAutoState;
}

export interface RenameWorkbenchProjectOptions {
  source?: TitleSource;
  locked?: boolean;
  titleAutoState?: CanvasTitleAutoState | null;
  force?: boolean;
}

export interface UpdateWorkbenchProjectTitleMetaPatch {
  titleSource?: TitleSource;
  titleLocked?: boolean;
  titleAutoState?: CanvasTitleAutoState | null;
}

/** Create an empty canvas and make it the active one. Returns its id. */
export async function createWorkbenchProject(
  name: string = DEFAULT_CANVAS_TITLE,
  options: CreateWorkbenchProjectOptions = {},
): Promise<string> {
  const id = `project-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const now = Date.now();
  const trimmed = name.trim() === '' ? DEFAULT_CANVAS_TITLE : name.trim();
  const isDefaultName = trimmed === DEFAULT_CANVAS_TITLE;
  const sanitizedAutoState = sanitizeCanvasTitleAutoState(options.titleAutoState);

  let titleSource: TitleSource | undefined;
  let titleLocked: boolean | undefined;
  if (isDefaultName) {
    // ADR-0013 §5: default '未命名画布' must NEVER lock automatic naming.
    if (options.source === 'fallback' || options.source === 'auto') {
      titleSource = options.source;
    }
    if (options.locked === false) {
      titleLocked = false;
    }
  } else if (options.source === 'user') {
    titleSource = 'user';
    titleLocked = options.locked ?? true;
  } else if (options.locked === true) {
    titleSource = isValidTitleSource(options.source) ? options.source : 'user';
    titleLocked = true;
  } else if (isValidTitleSource(options.source)) {
    titleSource = options.source;
    titleLocked = options.locked ?? false;
  } else if (options.locked === false) {
    titleLocked = false;
  }

  const projectEntry: Record<string, unknown> = {
    id,
    name: trimmed,
    createdAt: now,
    updatedAt: now,
    archived: false,
    ...(titleSource !== undefined ? { titleSource } : {}),
    ...(titleLocked !== undefined ? { titleLocked } : {}),
    ...(sanitizedAutoState !== undefined ? { titleAutoState: sanitizedAutoState } : {}),
  };

  await mutateProjectCatalog((record, store) => {
    store.put({ version: 1, source: 'project', projectId: id, updatedAt: now,
      state: { nodes: [], edges: [] } }, PROJECT_KEY_PREFIX + id);
    return { ...record,
      projects: [...record.projects, projectEntry],
      activeId: id };
  });
  if (await sharedCanvasEnabled()) setSharedActiveProject(id);
  return id;
}

/** The catalog and lifecycle metadata share one authority/transaction. Deletion
 * removes the graph in that transaction as well; localStorage is never involved. */
async function mutateProjectLifecycle(projectId: string,
  transform: (entry: Record<string, unknown>) => Record<string, unknown> | null): Promise<void> {
  await mutateProjectCatalog((record, store) => {
    const previous = record.projects.find(entry => isCatalogEntry(entry) && entry.id === projectId);
    if (!isCatalogEntry(previous)) throw new Error('画布不存在或已被删除');
    const changed = transform(previous);
    const name = (changed ?? previous).name;
    const metadata: CanvasLifecycleMetadata = { projectId,
      projectName: typeof name === 'string' && name.trim() !== '' ? name : DEFAULT_CANVAS_TITLE,
      lifecycle: changed === null ? 'deleted' : changed.archived === true ? 'archived' : 'active' };
    const lifecycle = catalogLifecycle(record);
    const priorMetadata = lifecycle.find(entry => entry.projectId === projectId);
    const next: CatalogRecord = { ...record,
      projects: changed === null ? record.projects.filter(entry => !isCatalogEntry(entry) || entry.id !== projectId)
        : record.projects.map(entry => isCatalogEntry(entry) && entry.id === projectId ? changed : entry),
      canvasLifecycle: { ...(isCatalogEntry(record.canvasLifecycle) ? record.canvasLifecycle : {}), version: 1,
        projects: [...lifecycle.filter(entry => entry.projectId !== projectId), { ...priorMetadata, ...metadata }] },
    };
    if (changed === null) {
      if (next.activeId === projectId) delete next.activeId;
      store.delete(PROJECT_KEY_PREFIX + projectId);
    }
    return next;
  });
}

/** Rename one canvas in the catalog; the graph envelope is untouched. */
export async function renameWorkbenchProject(
  projectId: string,
  name: string,
  options: RenameWorkbenchProjectOptions = {},
): Promise<void> {
  const trimmed = name.trim();
  if (trimmed === '') throw new Error('画布名不能为空');
  const source: TitleSource = isValidTitleSource(options.source) ? options.source : 'user';
  const locked = typeof options.locked === 'boolean' ? options.locked : (source === 'user');
  await mutateProjectLifecycle(projectId, entry => {
    // Respect Title Lock against background automatic overwrites unless explicitly forced.
    if (source === 'auto' && options.force !== true && entry.titleLocked === true) {
      return entry;
    }
    const next: Record<string, unknown> = {
      ...entry,
      name: trimmed,
      titleSource: source,
      titleLocked: locked,
      updatedAt: Date.now(),
    };
    if (options.titleAutoState === null) {
      delete next.titleAutoState;
    } else if (options.titleAutoState !== undefined) {
      const sanitized = sanitizeCanvasTitleAutoState(options.titleAutoState);
      if (sanitized !== undefined) next.titleAutoState = sanitized;
      else delete next.titleAutoState;
    }
    return next;
  });
}

/** Update canvas title metadata (lock state, source, debounce auto-state) without changing its name or graph. */
export async function updateWorkbenchProjectTitleMeta(
  projectId: string,
  patch: UpdateWorkbenchProjectTitleMetaPatch,
): Promise<void> {
  await mutateProjectLifecycle(projectId, entry => {
    const next: Record<string, unknown> = { ...entry, updatedAt: Date.now() };
    if (isValidTitleSource(patch.titleSource)) {
      next.titleSource = patch.titleSource;
    }
    if (typeof patch.titleLocked === 'boolean') {
      next.titleLocked = patch.titleLocked;
    }
    if (patch.titleAutoState === null) {
      delete next.titleAutoState;
    } else if (patch.titleAutoState !== undefined) {
      const sanitized = sanitizeCanvasTitleAutoState(patch.titleAutoState);
      if (sanitized !== undefined) next.titleAutoState = sanitized;
      else delete next.titleAutoState;
    }
    return next;
  });
}

export async function setWorkbenchProjectArchived(projectId: string, archived: boolean): Promise<void> {
  await mutateProjectLifecycle(projectId, entry => ({ ...entry, archived, updatedAt: Date.now() }));
}

/** Deletes only this local graph, never its native sessions or running tasks. */
export async function deleteWorkbenchProject(projectId: string): Promise<void> {
  await mutateProjectLifecycle(projectId, () => null);
}

/** Forget the active canvas without deleting it (the corpus fallback needs a
 *  clean slate so a reload does not reopen the canvas we just left). */
export async function clearActiveProject(): Promise<void> {
  if (await sharedCanvasEnabled()) { setSharedActiveProject(null); return; }
  await mutateProjectCatalog(record => {
    if (record.activeId === undefined) return null;
    const next = { ...record };
    delete next.activeId;
    return next;
  });
}

/** Remember the active canvas so a reload opens the same one. */
export async function setActiveProject(projectId: string): Promise<void> {
  if (await sharedCanvasEnabled()) { setSharedActiveProject(projectId); return; }
  await mutateProjectCatalog(record => record.projects.some(entry => isCatalogEntry(entry) && entry.id === projectId)
    ? { ...record, activeId: projectId } : null);
}

/** Test/dev helper: forget the staged example graph. */
export async function clearStagingGraph(): Promise<void> {
  await set(STAGING_KEY, undefined, projectStore);
}

export { CORPUS_FLAG_KEY };
