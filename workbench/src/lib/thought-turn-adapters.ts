import { persistActiveCanvas, placeCanvasNodes, updateCanvasProject, useWorkbench } from '../store.ts';
import {
  applyCanvasDraftCommand,
  type CanvasDraftCommand,
  type DraftTransitionResult,
} from './canvas-drafts.ts';
import { listCanvasExecutions, persistCanvasExecution } from './canvas-execution-store.ts';
import { getDomainApiBase } from './domain-extensions.ts';
import { loadProjectById, readProjectCatalog } from './graph-storage.ts';
import {
  defaultMaterialsHost,
  hostJson,
  readSessionEventsSince,
  type ResearchTaskStatus,
} from './host-bridge.ts';
import { flushPendingImportedCopiesForProject } from './materials/workspace-reference.ts';
import type { WorkbenchNode } from './model.ts';
import { flushPendingExcerptsForProject } from './pending-excerpts.ts';
import { recordCanvasSession } from './session-associations.ts';
import type {
  TurnExecutionHostPort,
  TurnGraphContextSnapshot,
  TurnGraphPersistencePort,
  TurnLifecyclePorts,
} from './thought-turn-lifecycle.ts';
import { readWorkspaceConvention } from './workspace-conventions.ts';

export async function readSessionExecutionLog(sessionId: string): Promise<string> {
  for (const namespace of ['sessions', 'disksessions']) {
    const response = await fetch(`/thoughtdag/api/${namespace}/${encodeURIComponent(sessionId)}/log`, {
      signal: AbortSignal.timeout(12_000),
    });
    if (response.ok) return response.text();
    if (response.status !== 404) throw new Error(`执行记录读取失败：HTTP ${response.status}`);
  }
  throw new Error('执行会话不存在或已不可读');
}

export async function fetchActiveDatasetVersion(): Promise<string | null> {
  const apiBase = getDomainApiBase();
  if (!apiBase) return null;
  try {
    const res = await fetch(`${apiBase}/dataset/version`, {
      credentials: 'same-origin',
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const payload = await res.json() as { dataset_version?: string };
    return typeof payload.dataset_version === 'string' && payload.dataset_version.trim()
      ? payload.dataset_version.trim()
      : null;
  } catch {
    return null;
  }
}

function getLiveHostCanvasExecution() {
  return typeof window !== 'undefined' ? window.__dshThoughtDagHost?.canvasExecution : undefined;
}

export function createHostTurnExecutionPort(): TurnExecutionHostPort {
  return {
    isAvailable() {
      return Boolean(getLiveHostCanvasExecution());
    },

    supportsFork() {
      return typeof getLiveHostCanvasExecution()?.fork === 'function';
    },

    async createSession(input) {
      const adapter = getLiveHostCanvasExecution();
      if (!adapter) {
        throw new Error(
          input.track === 'structured'
            ? '当前宿主不支持画布执行，请刷新已更新的工作台'
            : '当前宿主不支持原生画布执行',
        );
      }
      if (input.track === 'structured') {
        return adapter.create({
          researchTask: Boolean(input.researchTask),
          ...(input.protocol ? { protocol: input.protocol } : {}),
          ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
          ...(input.compareExplanations ? { compareExplanations: true } : {}),
        });
      }
      return adapter.create({
        agentPreset: input.agentPreset,
        workspaceId: input.workspaceId,
        ...(input.cwd ? { cwd: input.cwd } : {}),
      });
    },

    async forkSession(input) {
      const adapter = getLiveHostCanvasExecution();
      if (!adapter?.fork) {
        throw new Error('当前宿主不支持原生会话分叉（fork）');
      }
      return adapter.fork(input);
    },

    async observeSession(sessionId, listener) {
      const adapter = getLiveHostCanvasExecution();
      if (!adapter) {
        throw new Error('当前宿主不支持原生画布执行');
      }
      return adapter.observe(sessionId, listener);
    },

    async cancelSession(sessionId) {
      const adapter = getLiveHostCanvasExecution();
      if (typeof adapter?.cancel === 'function') {
        return adapter.cancel(sessionId);
      }
      return {
        ok: false,
        error: '当前禾络引擎版本暂不支持画布直停，请点击「在对话中打开」停止（重启应用后生效）',
      };
    },

    readSessionEventsSince(sessionId, sinceSeq) {
      return readSessionEventsSince(sessionId, sinceSeq);
    },

    readSessionLog(sessionId) {
      return readSessionExecutionLog(sessionId);
    },

    fetchDatasetVersion() {
      return fetchActiveDatasetVersion();
    },

    readResearchTaskStatus(taskId, sessionId) {
      return hostJson<ResearchTaskStatus>(
        `/research-tasks/${encodeURIComponent(taskId)}?sessionId=${encodeURIComponent(sessionId)}`,
        { signal: AbortSignal.timeout(12_000) },
      );
    },

    cancelResearchTask(taskId, body) {
      return hostJson<ResearchTaskStatus>(
        `/research-tasks/${encodeURIComponent(taskId)}/cancel`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
    },
  };
}

function snapshotWorkbenchContext(): TurnGraphContextSnapshot {
  const state = useWorkbench.getState();
  return {
    ready: state.ready,
    source: state.source,
    projectId: state.projectId,
    projectName: state.projectName,
    readOnly: state.readOnly,
    presentation: state.presentation,
    switchingProject: state.switchingProject,
    projectRecovery: state.projectRecovery,
    nodes: state.nodes,
    edges: state.edges,
    phytoryWorkspaceId: state.phytoryWorkspaceId,
    agentPreset: state.agentPreset,
    agentModel: state.agentModel,
    agentReasoningEffort: state.agentReasoningEffort,
    agentRole: state.agentRole,
  };
}

export function createWorkbenchTurnGraphPort(): TurnGraphPersistencePort {
  return {
    getActiveContext() {
      return snapshotWorkbenchContext();
    },

    readProjectCatalog(options) {
      return readProjectCatalog(options);
    },

    loadProjectGraph(projectId, projectName) {
      return loadProjectById(projectId, projectName);
    },

    updateProjectGraph(projectId, transform) {
      return updateCanvasProject(projectId, transform);
    },

    patchNodeDataLive(projectId, nodeId, patch) {
      const current = useWorkbench.getState();
      if (
        !current.ready
        || current.source !== 'project'
        || current.projectId !== projectId
        || current.readOnly
        || current.presentation
        || current.switchingProject
        || current.projectRecovery !== null
      ) {
        return false;
      }
      const target = current.nodes.find(item => item.id === nodeId);
      if (!target || target.data.archived) return false;
      useWorkbench.setState({
        nodes: current.nodes.map(item => (item.id === nodeId
          ? { ...item, data: { ...item.data, ...patch, modifiedAt: new Date().toISOString() } }
          : item)),
        revision: current.revision + 1,
      });
      return true;
    },

    persistActiveCanvas() {
      return persistActiveCanvas();
    },

    flushPendingExcerpts(projectId, workspaceId, nodes, host) {
      return flushPendingExcerptsForProject(projectId, workspaceId, { nodes, host });
    },

    async flushPendingImportedCopies(projectId, workspaceId, nodes, host) {
      const patches = new Map<string, Partial<WorkbenchNode['data']>>();
      const flushed = await flushPendingImportedCopiesForProject(projectId, workspaceId, {
        nodes,
        host,
        onNodeUpdated: (updatedId, patch) => {
          patches.set(updatedId, patch);
        },
      });
      return { flushed, patches };
    },

    readWorkspaceConvention(workspaceId) {
      return readWorkspaceConvention(workspaceId);
    },

    listExecutionJournal() {
      return listCanvasExecutions();
    },

    persistExecution(execution) {
      return persistCanvasExecution(execution);
    },

    recordCanvasSession(execution) {
      return recordCanvasSession(execution);
    },

    applyDraftCommand(
      command: CanvasDraftCommand,
      options: { recordHistory?: boolean; focusDraftInput?: boolean; selectDraft?: boolean; now?: string } = {},
    ): DraftTransitionResult {
      const state = useWorkbench.getState();
      if (state.readOnly || state.presentation || state.switchingProject || state.source !== 'project' || !state.projectId) {
        throw new Error('请先打开或新建一个可保存的画布。');
      }
      const result = applyCanvasDraftCommand(
        { projectId: state.projectId, nodes: state.nodes, edges: state.edges },
        command,
        {
          now: options.now,
          defaultLimits: state.executionBudget,
          placeNodes: placeCanvasNodes,
        },
      );
      if (result.noOp) return result;
      if (options.recordHistory !== false) {
        state.record();
      }
      const selectId = (options.selectDraft ?? true) ? result.draftId : undefined;
      useWorkbench.setState({
        nodes: [...result.graph.nodes],
        edges: [...result.graph.edges],
        dirty: true,
        revision: state.revision + 1,
        ...(selectId ? { selectedId: selectId, selectedIds: [selectId], selectedEdgeId: null } : {}),
        ...(result.selectedEdgeId !== undefined && !selectId ? { selectedEdgeId: result.selectedEdgeId } : {}),
      });
      if (result.draftId && (options.focusDraftInput ?? result.focusDraftInput)) {
        useWorkbench.getState().focusNode(result.draftId, { draftInput: true });
      }
      return result;
    },

    createRequestNode(question, options) {
      return useWorkbench.getState().createRequestNode(question, options);
    },

    focusNode(nodeId, options) {
      useWorkbench.getState().focusNode(nodeId, options);
    },
  };
}

export function createDefaultTurnLifecyclePorts(): TurnLifecyclePorts {
  return {
    host: createHostTurnExecutionPort(),
    materials: defaultMaterialsHost,
    graph: createWorkbenchTurnGraphPort(),
  };
}
