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
  type ResearchTaskStatus,
} from './host-bridge.ts';
import {
  createProductionHostTurnPort,
  readHostSessionLogText,
} from './host-turn-runtime.ts';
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
  return readHostSessionLogText(sessionId);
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

export function createHostTurnExecutionPort(): TurnExecutionHostPort {
  return {
    ...createProductionHostTurnPort(),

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
