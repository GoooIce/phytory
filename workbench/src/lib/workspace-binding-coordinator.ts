/**
 * Route-Independent Canvas Workspace Binding & Work-Item Projection Coordinator
 * (Q12=A, Q13=A, Q14=A, Q20=A).
 *
 * Deep module owning:
 *  1. Route-independent `(projectId, workspaceId)` resolution, onboarding/default-workspace
 *     reconciliation, and monotonic `bindingEpoch` generation across Canvas, Session, and Settings routes.
 *  2. Single deduplicated post-bind flush & probe pipeline (Source Excerpts + Imported Copies +
 *     Workspace Reference path probe) with ownership adjudication:
 *       - Read outcomes (snapshots, probes) with mismatched `bindingEpoch` are silently dropped.
 *       - Completed disk-write outcomes commit back to their owning `projectId` via `transactGraph`
 *         when active, or via serialized `updateCanvasProject` on the store's `graphWrite` chain
 *         when inactive (never orphaning files on disk or leaking into another canvas).
 *  3. Visibility-scoped projection SSE: subscribes ONLY while `route === 'canvas'` and fetches
 *     a fresh snapshot whenever re-entering Canvas Mode.
 *  4. Exclusive `projection-refresh` authority into `transactGraph`, preserving per-node `archived`
 *     flags and `hiddenWorkItemIds`.
 *  5. Unified 3-tier `409 ETAG_CONFLICT` adjudication (`'intent'` single re-verified retry,
 *     `'content'` explicit `workItemConflicts` adjudication, `'destructive'` refreshed Boundary
 *     Confirmation with zero auto-retry).
 */
import type {
  PhytoryWorkspaceSnapshot,
  WorkItemRecord,
  WorkItemState,
} from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import {
  canWriteGraph,
  type GraphWriteExpectation,
  type GraphWriteResult,
  type GraphTransactionRecipe,
  type GraphTransactionStateSlice,
} from './canvas-graph-transaction.ts';
import {
  UNBOUND_WORKSPACE_SENTINEL,
  inheritedCanvasWorkspace,
  isExplicitlyUnboundCanvasWorkspace,
  readHostDefaultWorkspaceId,
  readHostWorkspacesState,
  rememberCanvasWorkspace,
} from './canvas-workspace-selection.ts';
import { defaultMaterialsHost, hasMaterialsHostBridge } from './host-bridge.ts';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
} from './host-environment-port.ts';
import { HostApiError } from './host-json-transport.ts';
import type { MaterialsHost } from './materials/host.ts';
import {
  diffReferenceSourceNodePatch,
  reconcileWorkspaceReferences,
} from './materials/reference-lifecycle.ts';
import type { WorkbenchGraph, WorkbenchNode, WorkbenchNodeData } from './model.ts';
import { mergeWorkItemProjection } from './phytory-projection.ts';
import {
  fetchPhytorySnapshot,
  subscribePhytoryEvents,
} from './phytory-work-client.ts';
import type { WorkItemConflictOrigin, WorkItemConflictState } from './phytory-writeback.ts';
import type { WorkbenchRoute } from './ui-slice.ts';

export type WorkItemConflictClass = 'intent' | 'content' | 'destructive';

export type ContentConflictRetryHandler = (
  diskEtag: string,
) => Promise<{ ok: boolean; snapshot?: PhytoryWorkspaceSnapshot | null; error?: string }>;

export interface CoordinatorStoreSlice extends GraphTransactionStateSlice {
  route: WorkbenchRoute;
  bindingEpoch: number;
  workspaceInitPrompt: {
    mode?: 'onboarding' | 'bind';
    command: string;
    reason: string;
    pendingText?: string;
    sourceNodeId?: string;
    preserveActiveCanvasBinding?: boolean;
  } | null;
  notify: (kind: 'info' | 'success' | 'error', text: string) => void;
  openWorkspaceInitPrompt: (req: {
    mode?: 'onboarding' | 'bind';
    command: string;
    reason: string;
    pendingText?: string;
    sourceNodeId?: string;
    preserveActiveCanvasBinding?: boolean;
  }) => void;
  setPhytoryWorkspaceId: (workspaceId: string | null) => void;
  transactGraph: <TResult = void>(
    intent: 'graph-edit' | 'projection-refresh',
    expect: GraphWriteExpectation | undefined,
    recipe: GraphTransactionRecipe<CoordinatorStoreSlice, TResult>,
  ) => GraphWriteResult<TResult>;
}

export interface CoordinatorStorePort {
  getState: () => CoordinatorStoreSlice;
  setState: (
    partial:
      | Partial<CoordinatorStoreSlice>
      | ((state: CoordinatorStoreSlice) => Partial<CoordinatorStoreSlice> | CoordinatorStoreSlice),
  ) => void;
  subscribe: (
    listener: (state: CoordinatorStoreSlice, prev: CoordinatorStoreSlice) => void,
  ) => () => void;
}

export interface DiskWriteCommitTarget {
  projectId: string;
  nodeId: string;
  patch: Partial<WorkbenchNodeData>;
}

export interface FlushPipelineHandlers {
  flushExcerpts: (
    projectId: string,
    workspaceId: string,
    options: {
      nodes?: WorkbenchNode[];
      host?: MaterialsHost;
      shouldContinue?: () => boolean;
      commitPatch?: (target: DiskWriteCommitTarget) => Promise<void> | void;
    },
  ) => Promise<Map<string, string>>;
  flushImportedCopies: (
    projectId: string,
    workspaceId: string,
    options: {
      nodes?: WorkbenchNode[];
      host?: MaterialsHost;
      shouldContinue?: () => boolean;
      onNodeUpdated?: (nodeId: string, patch: Partial<WorkbenchNodeData>) => void;
      commitPatch?: (target: DiskWriteCommitTarget) => Promise<void> | void;
    },
  ) => Promise<Map<string, string>>;
  probeReferences: (
    projectId: string,
    workspaceId: string,
    options: {
      includeHash?: boolean;
      host?: MaterialsHost;
      bindingEpoch?: number;
      commitPatches?: (items: ReadonlyArray<{ nodeId: string; patch: Partial<WorkbenchNodeData> }>) => boolean;
    },
  ) => Promise<unknown>;
}

export interface WorkspaceBindingCoordinatorDeps {
  host: MaterialsHost;
  hasHostBridge: () => boolean;
  env: HostEnvironmentPort;
  fetchSnapshot: (workspaceId: string) => Promise<PhytoryWorkspaceSnapshot>;
  subscribeEvents: (
    workspaceId: string,
    onSnapshot: (snapshot: PhytoryWorkspaceSnapshot) => void,
  ) => () => void;
  resolveBoundWorkspace: (projectId: string, nodes: WorkbenchNode[]) => string | null;
  rememberWorkspace: (projectId: string, workspaceId: string) => void;
  getFlushHandlers: () => Promise<FlushPipelineHandlers>;
}

export interface PostBindFlushResult {
  flushedExcerpts: Map<string, string>;
  flushedImports: Map<string, string>;
  probed: boolean;
}

export interface MoveCanvasWorkspaceResult {
  ok: boolean;
  changed: boolean;
  projectId: string;
  workspaceId: string | null;
  bindingEpoch: number;
  probed: boolean;
  error?: string;
}

export interface ReferenceFlushAndReconcileInput {
  projectId: string;
  workspaceId: string;
  nodes?: readonly WorkbenchNode[];
  targetNodeIds?: readonly string[];
  host?: MaterialsHost;
  notifyOnImportFlush?: boolean;
  skipFlush?: boolean;
  skipReconcile?: boolean;
}

export interface ReferenceFlushAndReconcileResult {
  effectiveNodes: WorkbenchNode[];
  flushedExcerpts: Map<string, string>;
  flushedImports: Map<string, string>;
  driftedNodeIds: Set<string>;
  restoredNodeIds: string[];
  missingNodeIds: string[];
  didAsyncPrep: boolean;
}

export interface WorkItemWriteContext {
  attempt: number;
  projectId: string | null;
  workspaceId: string;
  bindingEpoch: number;
  freshSnapshot: PhytoryWorkspaceSnapshot | null;
}

export interface ContentConflictDescriptor {
  conflictKey: string;
  origin?: WorkItemConflictOrigin;
  workItemId?: string;
  relativePath?: string;
  localTitle?: string;
  localBody?: string;
  localState?: WorkItemState;
  localClaimedBy?: string | null;
  localSummary?: string;
  retryOverwrite?: ContentConflictRetryHandler;
}

export interface WorkItemWriteRequest<TResult> {
  workspaceId: string;
  workItemId?: string;
  conflictClass: WorkItemConflictClass;
  execute: (ctx: WorkItemWriteContext) => Promise<TResult>;
  extractSnapshot?: (result: TResult) => PhytoryWorkspaceSnapshot | null | undefined;
  /** Intent-class hook: verify preconditions against fresh snapshot before single retry. */
  reverifyOnConflict?: (
    freshSnapshot: PhytoryWorkspaceSnapshot,
    error: HostApiError,
  ) => { retry: true } | { retry: false; notice: string };
  /** Content-class hook: describe local pending draft + optional custom overwrite retry. */
  describeContentConflict?: (
    error: HostApiError,
    existingItem: WorkItemRecord | undefined,
  ) => ContentConflictDescriptor;
  /** Destructive-class hook: refresh Boundary Confirmation with updated impact scope. */
  onDestructiveConflict?: (
    freshSnapshot: PhytoryWorkspaceSnapshot,
    error: HostApiError,
  ) => void;
  /** Suppress default error toast when caller displays inline UI feedback. */
  suppressErrorToast?: boolean;
}

export type WorkItemWriteOutcome<TResult> =
  | { ok: true; value: TResult; retried: boolean }
  | { ok: false; conflict: boolean; error: string; rawError?: unknown };

export interface WorkspaceBindingCoordinator {
  start(): void;
  ensureStarted(): void;
  stop(): void;
  reset(): void;
  dispose(): void;
  getBindingEpoch(): number;
  bumpBindingEpoch(): number;
  isBindingCurrent(projectId: string | null, workspaceId: string | null, epoch: number): boolean;
  syncActiveBinding(): void;
  bindProjectWorkspace(projectId: string, workspaceId: string): void;
  moveCanvasToWorkspace(
    projectId: string,
    targetWorkspaceId: string,
  ): Promise<MoveCanvasWorkspaceResult>;
  runPostBindPipeline(
    projectId: string,
    workspaceId: string,
    options?: { expectedEpoch?: number; notifyOnImportFlush?: boolean; force?: boolean },
  ): Promise<PostBindFlushResult>;
  flushAndReconcileReferences(
    input: ReferenceFlushAndReconcileInput,
  ): Promise<ReferenceFlushAndReconcileResult>;
  commitDiskWriteBack(target: DiskWriteCommitTarget): Promise<boolean>;
  applyProjectionSnapshot(
    snapshot: PhytoryWorkspaceSnapshot | null,
    expect?: { projectId?: string | null; workspaceId?: string | null; bindingEpoch?: number },
  ): GraphWriteResult;
  adoptWorkItemSnapshot(
    workspaceId: string,
    snapshot: PhytoryWorkspaceSnapshot | null,
    options?: { projectId?: string | null; bindingEpoch?: number },
  ): GraphWriteResult;
  refreshActiveSnapshot(): Promise<PhytoryWorkspaceSnapshot | null>;
  runWorkItemWrite<TResult>(
    request: WorkItemWriteRequest<TResult>,
  ): Promise<WorkItemWriteOutcome<TResult>>;
  getContentConflictRetryHandler(conflictKey: string): ContentConflictRetryHandler | undefined;
  clearContentConflict(conflictKey: string): void;
  clearAllContentConflicts(): void;
}

export function isEtagConflictError(error: unknown): error is HostApiError {
  return error instanceof HostApiError
    && error.status === 409
    && error.code === 'ETAG_CONFLICT';
}

export function buildConflictStateFromError(
  error: HostApiError,
  existingItem: WorkItemRecord | undefined,
  descriptor: ContentConflictDescriptor,
): WorkItemConflictState {
  const details = error.details ?? {};
  const workItemId = descriptor.workItemId ?? descriptor.conflictKey;
  const localTitle = descriptor.localTitle ?? existingItem?.title ?? '';
  const localBody = descriptor.localBody ?? existingItem?.body ?? '';
  return {
    workItemId,
    relativePath: descriptor.relativePath
      ?? (typeof details.relativePath === 'string' ? details.relativePath : (existingItem?.relativePath ?? '')),
    ...(descriptor.origin ? { origin: descriptor.origin } : {}),
    localTitle,
    localBody,
    ...(descriptor.localState !== undefined ? { localState: descriptor.localState } : {}),
    ...(descriptor.localClaimedBy !== undefined ? { localClaimedBy: descriptor.localClaimedBy } : {}),
    ...(descriptor.localSummary ? { localSummary: descriptor.localSummary } : {}),
    diskEtag: typeof details.diskEtag === 'string' ? details.diskEtag : '',
    diskTitle: typeof details.diskTitle === 'string' ? details.diskTitle : (existingItem?.title ?? ''),
    diskBody: typeof details.diskBody === 'string' ? details.diskBody : (existingItem?.body ?? ''),
    diskState: (typeof details.diskState === 'string' ? details.diskState : existingItem?.state ?? 'open') as WorkItemState,
    diskClaimedBy: typeof details.diskClaimedBy === 'string' ? details.diskClaimedBy : null,
    diskContent: typeof details.diskContent === 'string' ? details.diskContent : '',
    detectedAt: new Date().toISOString(),
  };
}

function lingeringPendingNodesKey(nodes: readonly WorkbenchNode[]): string {
  const ids: string[] = [];
  for (const node of nodes) {
    if (node.data.archived) continue;
    if (
      node.data.kind === 'file'
      && node.data.sourceOrigin === 'local-preview'
      && !(typeof node.data.workspacePath === 'string' && node.data.workspacePath.trim())
    ) {
      ids.push(`imp:${node.id}`);
      continue;
    }
    const excerpt = node.data.researchExcerpt as Record<string, unknown> | undefined;
    if (
      excerpt
      && typeof excerpt === 'object'
      && !(typeof excerpt.persistedPath === 'string' && excerpt.persistedPath)
      && excerpt.persistenceStatus !== 'persisted'
      && excerpt.persistenceStatus !== 'cancelled'
    ) {
      ids.push(`exc:${node.id}`);
    }
  }
  ids.sort();
  return ids.join(',');
}

async function defaultLoadFlushHandlers(): Promise<FlushPipelineHandlers> {
  const [excerptsMod, refMod] = await Promise.all([
    import('./pending-excerpts.ts'),
    import('./materials/workspace-reference.ts'),
  ]);
  return {
    flushExcerpts: (projectId, workspaceId, opts) => excerptsMod.flushPendingExcerptsForProject(projectId, workspaceId, opts),
    flushImportedCopies: (projectId, workspaceId, opts) => refMod.flushPendingImportedCopiesForProject(projectId, workspaceId, opts),
    probeReferences: (projectId, workspaceId, opts) => refMod.probeWorkspaceReferencePaths(projectId, workspaceId, opts),
  };
}

export function createWorkspaceBindingCoordinator(config: {
  store: CoordinatorStorePort;
  projectionToken: symbol;
  updateCanvasProject: (
    projectId: string,
    transform: (graph: WorkbenchGraph) => WorkbenchGraph | null,
  ) => Promise<boolean>;
  deps?: Partial<WorkspaceBindingCoordinatorDeps>;
}): WorkspaceBindingCoordinator {
  const { store, projectionToken, updateCanvasProject } = config;
  const resolveDeps = (): WorkspaceBindingCoordinatorDeps => ({
    host: config.deps?.host ?? defaultMaterialsHost,
    hasHostBridge: config.deps?.hasHostBridge ?? hasMaterialsHostBridge,
    env: config.deps?.env ?? getDefaultHostEnvironmentPort(),
    fetchSnapshot: config.deps?.fetchSnapshot ?? ((workspaceId) => fetchPhytorySnapshot(workspaceId)),
    subscribeEvents: config.deps?.subscribeEvents ?? ((workspaceId, onSnap) => subscribePhytoryEvents(workspaceId, onSnap)),
    resolveBoundWorkspace: config.deps?.resolveBoundWorkspace
      ?? ((projectId, nodes) => inheritedCanvasWorkspace(projectId, [], nodes) ?? null),
    rememberWorkspace: config.deps?.rememberWorkspace ?? rememberCanvasWorkspace,
    getFlushHandlers: config.deps?.getFlushHandlers ?? defaultLoadFlushHandlers,
  });

  let started = false;
  let disposed = false;
  let disposers: Array<() => void> = [];

  // Instance-scoped state (replaces module globals from CanvasRoute.tsx:351 & local refs)
  let defaultInitAttempted = false;
  let lastActivatedDefaultWorkspaceId: string | null = null;
  let suppressBoundEventProjectId: string | null = null;
  const attemptedAutoFlushKeys = new Set<string>();
  const inFlightPipelines = new Map<string, Promise<PostBindFlushResult>>();
  const contentConflictRetries = new Map<string, ContentConflictRetryHandler>();

  // Visibility-scoped SSE state
  let activeSseKey: string | null = null;
  let activeSseCleanup: (() => void) | null = null;
  let lastLingeringKey = '';
  let lastProbeKey: string | null = null;

  function teardownSse(): void {
    activeSseKey = null;
    if (activeSseCleanup) {
      const fn = activeSseCleanup;
      activeSseCleanup = null;
      try { fn(); } catch { /* ignore EventSource close errors */ }
    }
  }

  function getBindingEpoch(): number {
    return store.getState().bindingEpoch ?? 0;
  }

  function bumpBindingEpoch(): number {
    const nextEpoch = getBindingEpoch() + 1;
    store.setState({ bindingEpoch: nextEpoch });
    return nextEpoch;
  }

  function isBindingCurrent(
    projectId: string | null,
    workspaceId: string | null,
    epoch: number,
  ): boolean {
    const current = store.getState();
    return (current.bindingEpoch ?? 0) === epoch
      && (current.projectId ?? null) === projectId
      && (current.phytoryWorkspaceId ?? null) === workspaceId;
  }

  function applyProjectionSnapshot(
    snapshot: PhytoryWorkspaceSnapshot | null,
    expect?: { projectId?: string | null; workspaceId?: string | null; bindingEpoch?: number },
  ): GraphWriteResult {
    const current = store.getState();
    const expectedEpoch = expect?.bindingEpoch ?? current.bindingEpoch;
    const expectedProjectId = expect && Object.prototype.hasOwnProperty.call(expect, 'projectId')
      ? expect.projectId
      : current.projectId;
    const expectedWorkspaceId = expect && Object.prototype.hasOwnProperty.call(expect, 'workspaceId')
      ? expect.workspaceId
      : current.phytoryWorkspaceId;

    // Guard against mismatched snapshot workspace identity when snapshot carries workspaceId.
    if (
      snapshot !== null
      && typeof snapshot.workspaceId === 'string'
      && snapshot.workspaceId
      && expectedWorkspaceId
      && snapshot.workspaceId !== expectedWorkspaceId
    ) {
      return {
        ok: false,
        changed: false,
        reason: 'workspace-mismatch',
        message: '快照工作区与当前画布所属工作区不一致，已丢弃',
      };
    }

    return store.getState().transactGraph(
      'projection-refresh',
      {
        projectId: expectedProjectId,
        workspaceId: expectedWorkspaceId,
        bindingEpoch: expectedEpoch,
        projectionToken,
      },
      (state) => {
        const merged = mergeWorkItemProjection(state.nodes, state.edges, snapshot, {
          hiddenWorkItemIds: new Set(state.hiddenWorkItemIds),
        });
        const validIds = new Set(merged.nodes.map((node) => node.id));
        const nextSelectedIds = state.selectedIds.filter((id) => validIds.has(id));
        const nextSelectedId = state.selectedId !== null && validIds.has(state.selectedId)
          ? state.selectedId
          : (nextSelectedIds[0] ?? null);
        return {
          phytorySnapshot: snapshot,
          nodes: merged.nodes,
          edges: merged.edges,
          selectedIds: nextSelectedIds,
          selectedId: nextSelectedId,
        };
      },
    );
  }

  function adoptWorkItemSnapshot(
    workspaceId: string,
    snapshot: PhytoryWorkspaceSnapshot | null,
    options?: { projectId?: string | null; bindingEpoch?: number },
  ): GraphWriteResult {
    const current = store.getState();
    if (!workspaceId || current.phytoryWorkspaceId !== workspaceId) {
      return {
        ok: false,
        changed: false,
        reason: 'workspace-mismatch',
        message: '工作项写回快照所属工作区与当前画布不一致，已忽略',
      };
    }
    const targetProjectId = options && Object.prototype.hasOwnProperty.call(options, 'projectId')
      ? options.projectId
      : current.projectId;
    const targetEpoch = options?.bindingEpoch ?? current.bindingEpoch;
    return applyProjectionSnapshot(snapshot, {
      projectId: targetProjectId,
      workspaceId,
      bindingEpoch: targetEpoch,
    });
  }

  async function commitDiskWriteBack(target: DiskWriteCommitTarget): Promise<boolean> {
    const { projectId, nodeId, patch } = target;
    if (!projectId || !nodeId || Object.keys(patch).length === 0) return false;

    const current = store.getState();
    const isActiveProject = current.source === 'project' && current.projectId === projectId;

    if (isActiveProject) {
      const tx = current.transactGraph(
        'graph-edit',
        { projectId, targetNodeIds: [nodeId], requireProject: true },
        (state) => {
          const existing = state.nodes.find((node) => node.id === nodeId);
          if (!existing || existing.data.archived) return null;
          return {
            nodes: state.nodes.map((node) => (
              node.id === nodeId
                ? { ...node, data: { ...node.data, ...patch } }
                : node
            )),
            markDirty: true,
            bumpRevision: true,
          };
        },
      );
      if (tx.ok) return tx.changed;
      // If active canvas is mid-switch (`switchingProject`), fall through to serialized persisted writeback
      // so already-written disk files are never orphaned!
      if (tx.reason !== 'switching-project' && tx.reason !== 'project-mismatch') {
        return false;
      }
    }

    // Inactive project (or active canvas transitioning away): serialize onto the store's `graphWrite`
    // chain via `updateCanvasProject` -> `updatePersistedProject` (respecting shared-canvas 3-way merge).
    try {
      return await updateCanvasProject(projectId, (graph) => {
        const existing = graph.nodes.find((node) => node.id === nodeId);
        if (!existing || existing.data.archived) return null;
        return {
          ...graph,
          nodes: graph.nodes.map((node) => (
            node.id === nodeId
              ? { ...node, data: { ...node.data, ...patch } }
              : node
          )),
        };
      });
    } catch {
      return false;
    }
  }

  async function isWorkspacePhytoryInitializedForAutoFlush(
    targetWorkspaceId: string,
    deps: WorkspaceBindingCoordinatorDeps,
  ): Promise<boolean> {
    const cached = store.getState().phytorySnapshot;
    if (cached && cached.workspaceId === targetWorkspaceId) {
      return cached.initialized === true;
    }
    try {
      const live = await deps.fetchSnapshot(targetWorkspaceId);
      return live?.initialized === true;
    } catch {
      return false;
    }
  }

  async function runPostBindPipeline(
    projectId: string,
    workspaceId: string,
    options: { expectedEpoch?: number; notifyOnImportFlush?: boolean; force?: boolean } = {},
  ): Promise<PostBindFlushResult> {
    if (!projectId || !workspaceId || disposed) {
      return { flushedExcerpts: new Map(), flushedImports: new Map(), probed: false };
    }
    const pipelineKey = `${projectId}:${workspaceId}`;
    const existing = inFlightPipelines.get(pipelineKey);
    if (existing && !options.force) {
      return existing;
    }

    const stateAtStart = store.getState();
    const isActiveAtStart = stateAtStart.source === 'project' && stateAtStart.projectId === projectId;
    const capturedEpoch = options.expectedEpoch ?? (isActiveAtStart ? stateAtStart.bindingEpoch : getBindingEpoch());

    // Refuse starting a new flush while the target active canvas is strictly read-only / recovery.
    if (isActiveAtStart && !canWriteGraph(stateAtStart, 'graph-edit').ok) {
      return { flushedExcerpts: new Map(), flushedImports: new Map(), probed: false };
    }

    const work = (async (): Promise<PostBindFlushResult> => {
      const deps = resolveDeps();
      const handlers = await deps.getFlushHandlers();
      const shouldContinue = () => {
        if (disposed) return false;
        if (!isActiveAtStart) return true;
        return isBindingCurrent(projectId, workspaceId, capturedEpoch)
          && canWriteGraph(store.getState(), 'graph-edit').ok;
      };

      const initialNodes = isActiveAtStart ? store.getState().nodes : undefined;
      const commitPatch = async (target: DiskWriteCommitTarget) => {
        await commitDiskWriteBack(target);
      };

      // ADR-0038 zero-pollution guard: background auto-flush never writes `.phytory/`
      // into an uninitialized external workspace without explicit confirmation.
      const canAutoFlushToDisk = await isWorkspacePhytoryInitializedForAutoFlush(workspaceId, deps);
      const flushedExcerpts = canAutoFlushToDisk
        ? await handlers.flushExcerpts(projectId, workspaceId, {
            ...(initialNodes ? { nodes: initialNodes } : {}),
            host: deps.host,
            shouldContinue,
            commitPatch,
          }).catch(() => new Map<string, string>())
        : new Map<string, string>();

      const flushedImports = canAutoFlushToDisk
        ? await handlers.flushImportedCopies(projectId, workspaceId, {
            ...(isActiveAtStart && isBindingCurrent(projectId, workspaceId, capturedEpoch)
              ? { nodes: store.getState().nodes }
              : initialNodes ? { nodes: initialNodes } : {}),
            host: deps.host,
            shouldContinue,
            commitPatch,
          }).catch(() => new Map<string, string>())
        : new Map<string, string>();

      if (
        options.notifyOnImportFlush !== false
        && flushedImports.size > 0
        && !disposed
        && isBindingCurrent(projectId, workspaceId, capturedEpoch)
      ) {
        store.getState().notify('success', `已将 ${flushedImports.size} 份导入副本同步至工作区，@path 已生效`);
      }

      // Probe is a read outcome: only execute & commit if bindingEpoch is still current!
      let probed = false;
      if (!disposed && isBindingCurrent(projectId, workspaceId, capturedEpoch)) {
        await handlers.probeReferences(projectId, workspaceId, {
          includeHash: true,
          host: deps.host,
          bindingEpoch: capturedEpoch,
          commitPatches: (items) => {
            if (disposed || !isBindingCurrent(projectId, workspaceId, capturedEpoch)) return false;
            if (items.length === 0) return true;
            const patchById = new Map(items.map((item) => [item.nodeId, item.patch]));
            const tx = store.getState().transactGraph(
              'graph-edit',
              {
                projectId,
                workspaceId,
                bindingEpoch: capturedEpoch,
                requireProject: true,
              },
              (state) => {
                let anyChanged = false;
                const nextNodes = state.nodes.map((node) => {
                  const nodePatch = patchById.get(node.id);
                  if (!nodePatch || node.data.archived) return node;
                  anyChanged = true;
                  return { ...node, data: { ...node.data, ...nodePatch } };
                });
                if (!anyChanged) return null;
                return { nodes: nextNodes, markDirty: true, bumpRevision: true };
              },
            );
            return tx.ok;
          },
        }).catch(() => {});
        probed = true;
      }

      return { flushedExcerpts, flushedImports, probed };
    })();

    inFlightPipelines.set(pipelineKey, work);
    void work.finally(() => {
      if (inFlightPipelines.get(pipelineKey) === work) {
        inFlightPipelines.delete(pipelineKey);
      }
    });
    return work;
  }

  async function flushAndReconcileReferences(
    input: ReferenceFlushAndReconcileInput,
  ): Promise<ReferenceFlushAndReconcileResult> {
    const baseNodes = [...(input.nodes ?? store.getState().nodes)];
    if (
      !input.projectId
      || !input.workspaceId
      || disposed
      || (input.targetNodeIds !== undefined && input.targetNodeIds.length === 0)
    ) {
      return {
        effectiveNodes: baseNodes,
        flushedExcerpts: new Map(),
        flushedImports: new Map(),
        driftedNodeIds: new Set(),
        restoredNodeIds: [],
        missingNodeIds: [],
        didAsyncPrep: false,
      };
    }

    const pipelineKey = `${input.projectId}:${input.workspaceId}`;
    const existingPipeline = inFlightPipelines.get(pipelineKey);
    let priorFlushedExcerpts: Map<string, string> | null = null;
    let priorFlushedImports: Map<string, string> | null = null;
    if (existingPipeline) {
      const settled = await existingPipeline.catch(() => null);
      if (settled) {
        priorFlushedExcerpts = settled.flushedExcerpts;
        priorFlushedImports = settled.flushedImports;
      }
    }

    const stateAtStart = store.getState();
    const isActiveAtStart = stateAtStart.source === 'project' && stateAtStart.projectId === input.projectId;
    const capturedEpoch = isActiveAtStart ? stateAtStart.bindingEpoch : getBindingEpoch();

    // If an in-flight post-bind pipeline committed flushed paths onto the active project store,
    // adopt the store's latest node data for matching IDs before running pre-submit checks.
    let effectiveNodes = isActiveAtStart && existingPipeline
      ? (() => {
        const liveById = new Map(store.getState().nodes.map((node) => [node.id, node]));
        return input.nodes
          ? baseNodes.map((node) => liveById.get(node.id) ?? node)
          : [...store.getState().nodes];
      })()
      : baseNodes;
    const baselineById = new Map(effectiveNodes.map((node) => [node.id, node]));

    const deps = resolveDeps();
    const host = input.host ?? deps.host;
    const handlers = await deps.getFlushHandlers();
    const shouldContinue = () => {
      if (disposed) return false;
      if (!isActiveAtStart) return true;
      return canWriteGraph(store.getState(), 'graph-edit').ok;
    };
    const commitPatch = async (target: DiskWriteCommitTarget) => {
      await commitDiskWriteBack(target);
    };

    const flushedExcerpts = new Map<string, string>(priorFlushedExcerpts ?? []);
    const flushedImports = new Map<string, string>(priorFlushedImports ?? []);

    if (!input.skipFlush) {
      const excerptsMap = await handlers.flushExcerpts(input.projectId, input.workspaceId, {
        nodes: effectiveNodes,
        host,
        shouldContinue,
        commitPatch,
      }).catch(() => new Map<string, string>());
      for (const [id, relPath] of excerptsMap.entries()) {
        flushedExcerpts.set(id, relPath);
      }
      if (excerptsMap.size > 0) {
        effectiveNodes = effectiveNodes.map((node) => {
          const relativePath = excerptsMap.get(node.id);
          if (!relativePath || !node.data.researchExcerpt || typeof node.data.researchExcerpt !== 'object') return node;
          return {
            ...node,
            data: {
              ...node.data,
              researchExcerpt: {
                ...(node.data.researchExcerpt as Record<string, unknown>),
                persistedPath: relativePath,
                workspaceId: input.workspaceId,
                persistenceStatus: 'persisted',
              },
            },
          };
        });
      }

      const targetSet = input.targetNodeIds ? new Set(input.targetNodeIds) : null;
      const importCandidateNodes = targetSet
        ? effectiveNodes.filter((node) => targetSet.has(node.id))
        : effectiveNodes;
      const flushedPatches = new Map<string, Partial<WorkbenchNodeData>>();
      const importsMap = await handlers.flushImportedCopies(input.projectId, input.workspaceId, {
        nodes: importCandidateNodes,
        host,
        shouldContinue,
        onNodeUpdated: (updatedId, patch) => {
          flushedPatches.set(updatedId, patch);
        },
        commitPatch,
      }).catch(() => new Map<string, string>());
      for (const [id, relPath] of importsMap.entries()) {
        flushedImports.set(id, relPath);
      }
      if (importsMap.size > 0) {
        effectiveNodes = effectiveNodes.map((node) => {
          const relativePath = importsMap.get(node.id);
          if (!relativePath) return node;
          const fullPatch = flushedPatches.get(node.id);
          return {
            ...node,
            data: {
              ...node.data,
              sourceOrigin: 'imported-copy',
              workspacePath: relativePath,
              workspacePathStatus: 'matched',
              workspacePathCandidates: [relativePath],
              ...(fullPatch ?? {}),
            },
          };
        });
      }

      if (
        input.notifyOnImportFlush
        && importsMap.size > 0
        && !disposed
        && isBindingCurrent(input.projectId, input.workspaceId, capturedEpoch)
      ) {
        store.getState().notify('success', `已将 ${importsMap.size} 份导入副本同步至工作区，@path 已生效`);
      }
    }

    const driftedNodeIds = new Set<string>();
    let restoredNodeIds: string[] = [];
    let missingNodeIds: string[] = [];

    if (!input.skipReconcile) {
      const reconciled = await reconcileWorkspaceReferences({
        nodes: effectiveNodes,
        workspaceId: input.workspaceId,
        ...(input.targetNodeIds ? { targetNodeIds: [...input.targetNodeIds] } : {}),
        includeHash: true,
        refreshFolders: false,
        host,
      });
      if (reconciled.ok) {
        effectiveNodes = reconciled.updatedNodes;
        restoredNodeIds = reconciled.restoredNodeIds;
        missingNodeIds = reconciled.missingNodeIds;
        for (const driftedId of reconciled.driftedNodeIds) {
          driftedNodeIds.add(driftedId);
        }
      }
    }

    const activeAfter = store.getState();
    if (!disposed && activeAfter.source === 'project' && activeAfter.projectId === input.projectId) {
      const patchById = new Map<string, Partial<WorkbenchNodeData>>();
      for (const updated of effectiveNodes) {
        const orig = baselineById.get(updated.id);
        if (!orig) continue;
        const patch = diffReferenceSourceNodePatch(orig, updated);
        if (Object.keys(patch).length > 0) {
          patchById.set(updated.id, patch);
        }
      }
      if (patchById.size > 0) {
        activeAfter.transactGraph(
          'graph-edit',
          { projectId: input.projectId, requireProject: true },
          (state) => {
            let anyChanged = false;
            const nextNodes = state.nodes.map((node) => {
              const patch = patchById.get(node.id);
              if (!patch || node.data.archived) return node;
              anyChanged = true;
              return { ...node, data: { ...node.data, ...patch } };
            });
            if (!anyChanged) return null;
            return { nodes: nextNodes, recordHistory: false, markDirty: true, bumpRevision: true };
          },
        );
      }
    }

    return {
      effectiveNodes,
      flushedExcerpts,
      flushedImports,
      driftedNodeIds,
      restoredNodeIds,
      missingNodeIds,
      didAsyncPrep: true,
    };
  }

  function syncNativeDefaultWorkspace(): void {
    if (disposed) return;
    const state = store.getState();
    if (!canWriteGraph(state, 'graph-edit', { requireReady: true, allowUngrouped: true }).ok) return;
    const deps = resolveDeps();
    if (!deps.hasHostBridge()) return;

    const wsState = readHostWorkspacesState(deps.host);
    if (!wsState || wsState.phase !== 'ready') return;

    const nativeDefaultId = readHostDefaultWorkspaceId(deps.host);
    if (nativeDefaultId) {
      defaultInitAttempted = true;
      if (lastActivatedDefaultWorkspaceId !== nativeDefaultId) {
        lastActivatedDefaultWorkspaceId = nativeDefaultId;
        void deps.host.openWorkspace(nativeDefaultId).catch(() => {});
      }
      syncActiveBinding();
      return;
    }

    if (
      !defaultInitAttempted
      && !state.recordPresentation
      && typeof deps.host.initializeDefault === 'function'
    ) {
      defaultInitAttempted = true;
      void Promise.resolve(deps.host.initializeDefault())
        .then((created) => {
          if (disposed || !created?.workspaceId) return;
          if (lastActivatedDefaultWorkspaceId !== created.workspaceId) {
            lastActivatedDefaultWorkspaceId = created.workspaceId;
            void deps.host.openWorkspace(created.workspaceId).catch(() => {});
          }
          deps.env.events.emitDefaultWorkspaceChanged({ defaultWorkspaceId: created.workspaceId });
          syncActiveBinding();
        })
        .catch(() => {
          // Ineligible or offline host: keep workbench usable without opening a custom onboarding modal.
        });
      return;
    }

    syncActiveBinding();
  }

  function syncActiveBinding(): void {
    if (disposed) return;
    const state = store.getState();
    if (state.switchingProject) return;
    if (state.source !== 'project' || !state.projectId) {
      if (state.phytoryWorkspaceId !== null) {
        state.setPhytoryWorkspaceId(null);
      }
      if (state.ungroupedReadOnly) {
        store.setState({ ungroupedReadOnly: false });
      }
      if (state.phytorySnapshot !== null && state.source !== 'corpus' && state.source !== 'share') {
        store.setState({ phytorySnapshot: null });
      }
      return;
    }
    const deps = resolveDeps();
    const bound = deps.resolveBoundWorkspace(state.projectId, state.nodes);
    const wsState = deps.hasHostBridge() ? readHostWorkspacesState(deps.host) : null;
    const nextUngroupedReadOnly = bound === null && (
      isExplicitlyUnboundCanvasWorkspace(state.projectId)
      || (wsState?.phase === 'ready' && wsState.items.length > 0)
    );
    if (bound !== state.phytoryWorkspaceId) {
      state.setPhytoryWorkspaceId(bound);
    }
    if (Boolean(store.getState().ungroupedReadOnly) !== nextUngroupedReadOnly) {
      store.setState({ ungroupedReadOnly: nextUngroupedReadOnly });
    }
  }

  function syncProjectionSubscription(): void {
    if (disposed) return;
    const state = store.getState();

    if (state.switchingProject || state.projectRecovery !== null) {
      teardownSse();
      return;
    }

    if (state.source !== 'project' || !state.phytoryWorkspaceId) {
      teardownSse();
      if (state.phytorySnapshot !== null) {
        if (state.source === 'project') {
          applyProjectionSnapshot(null, {
            projectId: state.projectId,
            workspaceId: null,
            bindingEpoch: state.bindingEpoch,
          });
        } else {
          store.setState({ phytorySnapshot: null });
        }
      }
      return;
    }

    // Q12=A: Projection SSE subscribes ONLY while Canvas Mode is visible!
    if (state.route !== 'canvas') {
      teardownSse();
      return;
    }

    const projectId = state.projectId ?? null;
    const workspaceId = state.phytoryWorkspaceId;
    const epoch = state.bindingEpoch;
    const desiredKey = `${projectId ?? ''}:${workspaceId}:${epoch}`;
    if (activeSseKey === desiredKey) return;

    teardownSse();
    activeSseKey = desiredKey;

    let cancelled = false;
    const deps = resolveDeps();

    void deps.fetchSnapshot(workspaceId)
      .then((snapshot) => {
        if (cancelled || disposed) return;
        const latest = store.getState();
        if (latest.route !== 'canvas' || !isBindingCurrent(projectId, workspaceId, epoch)) return;
        applyProjectionSnapshot(snapshot, { projectId, workspaceId, bindingEpoch: epoch });
      })
      .catch(() => {
        // Offline/uninitialized host leaves pure thought nodes untouched.
      });

    const unsubEvents = deps.subscribeEvents(workspaceId, (snapshot) => {
      if (cancelled || disposed) return;
      const latest = store.getState();
      if (latest.route !== 'canvas' || !isBindingCurrent(projectId, workspaceId, epoch)) return;
      applyProjectionSnapshot(snapshot, { projectId, workspaceId, bindingEpoch: epoch });
    });

    activeSseCleanup = () => {
      cancelled = true;
      try { unsubEvents(); } catch { /* ignore */ }
    };
  }

  function syncAutoFlushAndProbe(): void {
    if (disposed) return;
    const state = store.getState();
    if (!canWriteGraph(state, 'graph-edit', { requireReady: true, requireProject: true }).ok) return;
    if (!state.projectId || !state.phytoryWorkspaceId) return;

    const projectId = state.projectId;
    const workspaceId = state.phytoryWorkspaceId;
    const epoch = state.bindingEpoch;
    const lingeringKey = lingeringPendingNodesKey(state.nodes);
    const probeKey = `${projectId}:${workspaceId}:${epoch}`;

    const knownUninitialized = state.phytorySnapshot?.workspaceId === workspaceId
      && state.phytorySnapshot.initialized === false;
    const pendingKeys = lingeringKey ? lingeringKey.split(',').filter(Boolean) : [];
    const unattempted = knownUninitialized
      ? []
      : pendingKeys.filter(
          (token) => !attemptedAutoFlushKeys.has(`${projectId}:${workspaceId}:${token}`),
        );

    if (unattempted.length > 0) {
      for (const token of unattempted) {
        attemptedAutoFlushKeys.add(`${projectId}:${workspaceId}:${token}`);
      }
      lastLingeringKey = lingeringKey;
      lastProbeKey = probeKey;
      void runPostBindPipeline(projectId, workspaceId, {
        expectedEpoch: epoch,
        notifyOnImportFlush: true,
      });
      return;
    }

    if (lastProbeKey !== probeKey) {
      lastProbeKey = probeKey;
      lastLingeringKey = lingeringKey;
      void runPostBindPipeline(projectId, workspaceId, {
        expectedEpoch: epoch,
        notifyOnImportFlush: true,
      });
    } else if (lingeringKey !== lastLingeringKey) {
      lastLingeringKey = lingeringKey;
    }
  }

  function reconcileAll(): void {
    syncActiveBinding();
    syncProjectionSubscription();
    syncAutoFlushAndProbe();
  }

  function start(): void {
    if (started || disposed) return;
    started = true;
    const deps = resolveDeps();

    const unsubStore = store.subscribe((state, prev) => {
      const bindingChanged = state.source !== prev.source
        || state.projectId !== prev.projectId
        || state.phytoryWorkspaceId !== prev.phytoryWorkspaceId
        || state.bindingEpoch !== prev.bindingEpoch;
      const lockOrRouteChanged = state.route !== prev.route
        || state.ready !== prev.ready
        || state.readOnly !== prev.readOnly
        || state.ungroupedReadOnly !== prev.ungroupedReadOnly
        || state.recordPresentation !== prev.recordPresentation
        || state.switchingProject !== prev.switchingProject
        || state.projectRecovery !== prev.projectRecovery;

      if (bindingChanged || lockOrRouteChanged) {
        syncActiveBinding();
        syncProjectionSubscription();
        syncNativeDefaultWorkspace();
      }
      if (bindingChanged || lockOrRouteChanged || state.nodes !== prev.nodes) {
        syncAutoFlushAndProbe();
      }
    });

    const offWorkspaceBound = deps.env.events.onWorkspaceBound((detail) => {
      if (disposed) return;
      const state = store.getState();
      const targetProjectId = detail?.projectId ?? state.projectId;
      const nextWsId = detail?.workspaceId ? detail.workspaceId.trim() : null;
      if (!targetProjectId) return;
      if (suppressBoundEventProjectId === targetProjectId) return;

      if (state.source === 'project' && state.projectId === targetProjectId) {
        if (state.phytoryWorkspaceId !== nextWsId) {
          state.setPhytoryWorkspaceId(nextWsId);
        } else {
          // Even if the workspace ID is unchanged, bump epoch to invalidate prior in-flight reads.
          bumpBindingEpoch();
        }
        const refreshed = store.getState();
        if (nextWsId) {
          lastProbeKey = `${targetProjectId}:${nextWsId}:${refreshed.bindingEpoch}`;
          void runPostBindPipeline(targetProjectId, nextWsId, {
            expectedEpoch: refreshed.bindingEpoch,
            notifyOnImportFlush: true,
            force: true,
          });
        }
        syncProjectionSubscription();
      } else if (nextWsId) {
        // Explicit binding of an inactive project still triggers disk flush -> inactive writeback.
        void runPostBindPipeline(targetProjectId, nextWsId, {
          notifyOnImportFlush: false,
          force: true,
        });
      }
    });

    const offDefaultChanged = deps.env.events.onDefaultWorkspaceChanged(() => {
      syncNativeDefaultWorkspace();
      syncActiveBinding();
      syncProjectionSubscription();
      syncAutoFlushAndProbe();
    });

    let unsubWorkspaces: (() => void) | undefined;
    if (deps.hasHostBridge() && typeof deps.host.subscribeWorkspaces === 'function') {
      const raw = deps.host.subscribeWorkspaces(() => {
        syncNativeDefaultWorkspace();
        syncActiveBinding();
      });
      if (typeof raw === 'function') unsubWorkspaces = raw;
    }

    disposers.push(
      unsubStore,
      offWorkspaceBound,
      offDefaultChanged,
      ...(unsubWorkspaces ? [unsubWorkspaces] : []),
    );

    syncNativeDefaultWorkspace();
    reconcileAll();
  }

  function ensureStarted(): void {
    if (!started && !disposed) {
      start();
    }
  }

  function stop(): void {
    teardownSse();
    for (const fn of disposers) {
      try { fn(); } catch { /* ignore */ }
    }
    disposers = [];
    started = false;
  }

  function reset(): void {
    stop();
    disposed = false;
    defaultInitAttempted = false;
    lastActivatedDefaultWorkspaceId = null;
    attemptedAutoFlushKeys.clear();
    inFlightPipelines.clear();
    contentConflictRetries.clear();
    lastLingeringKey = '';
    lastProbeKey = null;
  }

  function dispose(): void {
    reset();
    disposed = true;
  }

  function bindProjectWorkspace(projectId: string, workspaceId: string): void {
    const deps = resolveDeps();
    deps.rememberWorkspace(projectId, workspaceId);
    // If coordinator is not yet started (e.g. unit test without startWorkbenchPersistence),
    // update active state synchronously so callers still see consistent state.
    if (!started) {
      const state = store.getState();
      if (state.source === 'project' && state.projectId === projectId) {
        const nextWsId = workspaceId.trim() || null;
        if (state.phytoryWorkspaceId !== nextWsId) {
          state.setPhytoryWorkspaceId(nextWsId);
        }
      }
    }
  }

  async function moveCanvasToWorkspace(
    projectId: string,
    rawTargetWorkspaceId: string,
  ): Promise<MoveCanvasWorkspaceResult> {
    const currentEpoch = getBindingEpoch();
    const normalizedProjectId = typeof projectId === 'string' ? projectId.trim() : '';
    if (!normalizedProjectId) {
      return {
        ok: false,
        changed: false,
        projectId: '',
        workspaceId: null,
        bindingEpoch: currentEpoch,
        probed: false,
        error: '缺少画布身份',
      };
    }

    const targetWorkspaceId = typeof rawTargetWorkspaceId === 'string' ? rawTargetWorkspaceId.trim() : '';
    if (!targetWorkspaceId || targetWorkspaceId === UNBOUND_WORKSPACE_SENTINEL) {
      return {
        ok: false,
        changed: false,
        projectId: normalizedProjectId,
        workspaceId: null,
        bindingEpoch: currentEpoch,
        probed: false,
        error: '请选择有效的目标工作区',
      };
    }

    const deps = resolveDeps();
    if (deps.hasHostBridge()) {
      const wsState = readHostWorkspacesState(deps.host);
      if (wsState?.phase === 'ready' && !wsState.items.some((item) => item.workspaceId === targetWorkspaceId)) {
        return {
          ok: false,
          changed: false,
          projectId: normalizedProjectId,
          workspaceId: null,
          bindingEpoch: currentEpoch,
          probed: false,
          error: '目标工作区不存在或已移除登记',
        };
      }
    }

    const beforeState = store.getState();
    const isActiveProject = beforeState.source === 'project' && beforeState.projectId === normalizedProjectId;
    const previousWorkspaceId = isActiveProject
      ? beforeState.phytoryWorkspaceId
      : deps.resolveBoundWorkspace(normalizedProjectId, []);

    if (previousWorkspaceId === targetWorkspaceId) {
      return {
        ok: true,
        changed: false,
        projectId: normalizedProjectId,
        workspaceId: targetWorkspaceId,
        bindingEpoch: currentEpoch,
        probed: false,
      };
    }

    // Persist new ownership and emit workspaceBound for external listeners (sidebar, topbar chip),
    // while orchestrating active-canvas transition deterministically right here.
    suppressBoundEventProjectId = normalizedProjectId;
    try {
      deps.rememberWorkspace(normalizedProjectId, targetWorkspaceId);
    } finally {
      suppressBoundEventProjectId = null;
    }

    if (!isActiveProject) {
      return {
        ok: true,
        changed: true,
        projectId: normalizedProjectId,
        workspaceId: targetWorkspaceId,
        bindingEpoch: getBindingEpoch(),
        probed: false,
      };
    }

    contentConflictRetries.clear();
    store.setState({ workItemConflicts: {}, ungroupedReadOnly: false });

    const preUpdateState = store.getState();
    if (preUpdateState.phytoryWorkspaceId !== targetWorkspaceId) {
      preUpdateState.setPhytoryWorkspaceId(targetWorkspaceId);
    } else {
      bumpBindingEpoch();
    }

    const afterState = store.getState();
    const nextEpoch = afterState.bindingEpoch;

    // Clear stale projection nodes belonging to the previous workspace before subscribing to the target.
    if (
      afterState.phytorySnapshot !== null
      && afterState.phytorySnapshot.workspaceId !== targetWorkspaceId
    ) {
      applyProjectionSnapshot(null, {
        projectId: normalizedProjectId,
        workspaceId: targetWorkspaceId,
        bindingEpoch: nextEpoch,
      });
    }

    syncProjectionSubscription();

    lastProbeKey = `${normalizedProjectId}:${targetWorkspaceId}:${nextEpoch}`;
    const pipeline = await runPostBindPipeline(normalizedProjectId, targetWorkspaceId, {
      expectedEpoch: nextEpoch,
      notifyOnImportFlush: true,
      force: true,
    });

    return {
      ok: true,
      changed: true,
      projectId: normalizedProjectId,
      workspaceId: targetWorkspaceId,
      bindingEpoch: nextEpoch,
      probed: pipeline.probed,
    };
  }

  async function refreshActiveSnapshot(): Promise<PhytoryWorkspaceSnapshot | null> {
    const state = store.getState();
    const projectId = state.projectId ?? null;
    const workspaceId = state.phytoryWorkspaceId;
    const epoch = state.bindingEpoch;
    if (!workspaceId) return null;
    const snapshot = await resolveDeps().fetchSnapshot(workspaceId);
    if (!disposed && isBindingCurrent(projectId, workspaceId, epoch)) {
      applyProjectionSnapshot(snapshot, { projectId, workspaceId, bindingEpoch: epoch });
    }
    return snapshot;
  }

  async function runWorkItemWrite<TResult>(
    request: WorkItemWriteRequest<TResult>,
  ): Promise<WorkItemWriteOutcome<TResult>> {
    const startState = store.getState();
    const projectId = startState.projectId ?? null;
    const workspaceId = request.workspaceId;
    const capturedEpoch = startState.bindingEpoch;
    const extractSnapshot = request.extractSnapshot
      ?? ((value: TResult) => (value && typeof value === 'object' && 'snapshot' in value
        ? (value as { snapshot?: PhytoryWorkspaceSnapshot | null }).snapshot
        : undefined));

    const clearWorkItemConflictIfPresent = () => {
      if (!request.workItemId) return;
      contentConflictRetries.delete(request.workItemId);
      store.setState((prev) => {
        if (!prev.workItemConflicts[request.workItemId!]) return prev;
        const next = { ...prev.workItemConflicts };
        delete next[request.workItemId!];
        return { workItemConflicts: next };
      });
    };

    const runAttempt = async (
      attempt: number,
      freshSnapshot: PhytoryWorkspaceSnapshot | null,
    ): Promise<WorkItemWriteOutcome<TResult>> => {
      try {
        const value = await request.execute({
          attempt,
          projectId,
          workspaceId,
          bindingEpoch: capturedEpoch,
          freshSnapshot,
        });
        clearWorkItemConflictIfPresent();
        const returnedSnapshot = extractSnapshot(value);
        if (returnedSnapshot !== undefined) {
          if (!disposed && isBindingCurrent(projectId, workspaceId, capturedEpoch)) {
            applyProjectionSnapshot(returnedSnapshot, {
              projectId,
              workspaceId,
              bindingEpoch: capturedEpoch,
            });
          }
        }
        return { ok: true, value, retried: attempt > 0 };
      } catch (error) {
        if (!isEtagConflictError(error)) {
          const message = error instanceof Error ? error.message : String(error);
          if (!request.suppressErrorToast) {
            store.getState().notify('error', message);
          }
          return { ok: false, conflict: false, error: message, rawError: error };
        }

        // ── Tier 1: Intent class — refresh snapshot, re-verify preconditions, auto-retry ONCE ──
        if (request.conflictClass === 'intent') {
          if (attempt >= 1) {
            const msg = error.message || '工作项在重试期间再次发生版本冲突，请稍后重试';
            if (!request.suppressErrorToast) store.getState().notify('error', msg);
            return { ok: false, conflict: true, error: msg, rawError: error };
          }
          let latestSnapshot: PhytoryWorkspaceSnapshot | null = null;
          try {
            latestSnapshot = await resolveDeps().fetchSnapshot(workspaceId);
          } catch {
            const msg = '检测到工作项版本冲突，但拉取最新快照失败，请稍后重试';
            if (!request.suppressErrorToast) store.getState().notify('error', msg);
            return { ok: false, conflict: true, error: msg, rawError: error };
          }
          if (!disposed && isBindingCurrent(projectId, workspaceId, capturedEpoch)) {
            applyProjectionSnapshot(latestSnapshot, {
              projectId,
              workspaceId,
              bindingEpoch: capturedEpoch,
            });
          } else {
            return { ok: false, conflict: true, error: '画布绑定已切换，已取消冲突重试', rawError: error };
          }

          if (request.reverifyOnConflict) {
            const verdict = request.reverifyOnConflict(latestSnapshot, error);
            if (!verdict.retry) {
              if (!request.suppressErrorToast && verdict.notice) {
                store.getState().notify('info', verdict.notice);
              }
              return { ok: false, conflict: true, error: verdict.notice, rawError: error };
            }
          }
          return runAttempt(attempt + 1, latestSnapshot);
        }

        // ── Tier 2: Content class — NEVER auto-retry; enter explicit workItemConflicts adjudication ──
        if (request.conflictClass === 'content') {
          const existingItem = request.workItemId
            ? store.getState().phytorySnapshot?.workItems.find((item) => item.id === request.workItemId)
            : undefined;
          const descriptor: ContentConflictDescriptor = request.describeContentConflict
            ? request.describeContentConflict(error, existingItem)
            : { conflictKey: request.workItemId ?? String(error.details?.workItemId ?? 'work-item') };
          const conflictState = buildConflictStateFromError(error, existingItem, descriptor);
          if (descriptor.retryOverwrite) {
            contentConflictRetries.set(descriptor.conflictKey, descriptor.retryOverwrite);
          } else {
            contentConflictRetries.delete(descriptor.conflictKey);
          }
          if (!disposed && isBindingCurrent(projectId, workspaceId, capturedEpoch)) {
            store.setState((prev) => ({
              workItemConflicts: {
                ...prev.workItemConflicts,
                [descriptor.conflictKey]: conflictState,
              },
            }));
          }
          if (!request.suppressErrorToast) {
            store.getState().notify('error', '磁盘文件已被外部修改，该卡片已转为冲突待决态，请在卡片上选择处理方式');
          }
          return { ok: false, conflict: true, error: error.message, rawError: error };
        }

        // ── Tier 3: Destructive class — NEVER auto-retry; refresh snapshot & re-open Boundary Confirmation ──
        let latestSnapshot: PhytoryWorkspaceSnapshot | null = null;
        try {
          latestSnapshot = await resolveDeps().fetchSnapshot(workspaceId);
          if (!disposed && isBindingCurrent(projectId, workspaceId, capturedEpoch)) {
            applyProjectionSnapshot(latestSnapshot, {
              projectId,
              workspaceId,
              bindingEpoch: capturedEpoch,
            });
            request.onDestructiveConflict?.(latestSnapshot, error);
          }
        } catch {
          // Even if snapshot refresh fails, never auto-retry a destructive operation.
        }
        const msg = '磁盘工作项已变更，已按最新状态刷新受影响范围，请重新核对后再确认操作';
        if (!request.suppressErrorToast) {
          store.getState().notify('error', msg);
        }
        return { ok: false, conflict: true, error: msg, rawError: error };
      }
    };

    return runAttempt(0, null);
  }

  return {
    start,
    ensureStarted,
    stop,
    reset,
    dispose,
    getBindingEpoch,
    bumpBindingEpoch,
    isBindingCurrent,
    syncActiveBinding,
    bindProjectWorkspace,
    moveCanvasToWorkspace,
    runPostBindPipeline,
    flushAndReconcileReferences,
    commitDiskWriteBack,
    applyProjectionSnapshot,
    adoptWorkItemSnapshot,
    refreshActiveSnapshot,
    runWorkItemWrite,
    getContentConflictRetryHandler: (conflictKey) => contentConflictRetries.get(conflictKey),
    clearContentConflict: (conflictKey) => {
      contentConflictRetries.delete(conflictKey);
      store.setState((prev) => {
        if (!prev.workItemConflicts[conflictKey]) return prev;
        const next = { ...prev.workItemConflicts };
        delete next[conflictKey];
        return { workItemConflicts: next };
      });
    },
    clearAllContentConflicts: () => {
      contentConflictRetries.clear();
    },
  };
}
