import { extractExplicitSlashSkillNames } from '../../../packages/workbench-protocols/src/dynamic-skill-mounting-contract.mjs';
import { canWriteGraph } from './canvas-graph-transaction.ts';
import {
  applyCanvasDraftCommand,
  type CanvasDraftCommand,
  type DraftTransitionResult,
} from './canvas-drafts.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import type { ResearchQuestionAnswer } from './canvas-turn/index.ts';
import type {
  CanvasHostObserver,
  CanvasHostSnapshot,
  DshPresetOption,
  DynamicSkillMountRequest,
  DynamicSkillMountResult,
  HostModelCatalog,
  HostSession,
  IncrementalSessionEventsResult,
  ResearchTaskStatus,
} from './host-bridge.ts';
import type {
  AgentRunResult,
  HostSkillsFetchResult,
  HostStreamTurnRequest,
} from './host-turn-runtime.ts';
import {
  createInMemoryMaterialsHost,
  type InMemoryMaterialsHost,
  type InMemoryMaterialsHostSeed,
} from './materials/host.ts';
import type { WorkbenchEdge, WorkbenchGraph, WorkbenchNode } from './model.ts';
import { DEFAULT_EXECUTION_BUDGET } from './settings.ts';
import type {
  TurnExecutionHostPort,
  TurnGraphContextSnapshot,
  TurnGraphPersistencePort,
  TurnLifecyclePorts,
} from './canvas-turn/index.ts';
import type { WorkspaceConvention } from './workspace-conventions.ts';

export interface InMemoryTurnExecutionSeed {
  available?: boolean;
  supportsFork?: boolean;
  supportsCancel?: boolean;
  sessionLogs?: Record<string, string>;
  sessionEvents?: Record<string, Array<{ seq?: number; type?: string; data?: Record<string, unknown> }>>;
  sessionHeaders?: Record<string, Record<string, unknown>>;
  sessionMeta?: Record<string, HostSession>;
  presets?: DshPresetOption[];
  modelCatalog?: HostModelCatalog;
  skills?: HostSkillsFetchResult | ((input?: {
    sessionId?: string;
    workspaceId?: string;
    agentPreset?: string;
  }) => Promise<HostSkillsFetchResult> | HostSkillsFetchResult);
  datasetVersion?: string | null;
  researchTaskStatuses?: Record<string, ResearchTaskStatus>;
  resolveRpcId?: (sessionId: string) => string;
  onReadSessionEventsSince?: (sessionId: string, sinceSeq: number) => Promise<IncrementalSessionEventsResult>;
  onCreateSession?: (input: Parameters<TurnExecutionHostPort['createSession']>[0]) => Promise<string>;
  onSelectSessionPreset?: (sessionId: string, agentPreset: string) => Promise<{ ok: boolean; preset?: string; error?: string }>;
  onForkSession?: (input: { sessionId: string; atSeq?: number }) => Promise<string>;
  onForkSessionFallback?: (sessionId: string, afterTurn?: number | null) => Promise<string>;
  onRenameSession?: (sessionId: string, title: string) => Promise<void>;
  onOpenNativeSession?: (sessionId: string) => boolean;
  onObserveSession?: (sessionId: string) => Promise<void> | void;
  onCancelSession?: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
  onMountDynamicDomainSkills?: (request: DynamicSkillMountRequest) => Promise<DynamicSkillMountResult>;
  onStreamTurnFallback?: (options: HostStreamTurnRequest) => Promise<AgentRunResult>;
  onSubmitPrompt?: (input: {
    sessionId: string;
    prompt: string;
    requestId: string;
    options?: { agentPreset?: string; model?: string; reasoningEffort?: string; skipPresetCheck?: boolean };
  }) => Promise<{ accepted: boolean; rejected?: boolean; error?: string }>;
  onAnswerApproval?: (input: {
    sessionId: string;
    key: string;
    callId: string;
    decision: 'allowed-once' | 'rejected';
  }) => Promise<void>;
  onAnswerApprovalFallback?: (id: string, body: { outcome?: string; answers?: unknown[] }) => Promise<void>;
  onAnswerQuestion?: (input: { sessionId: string; key: string; callId: string; answers: ResearchQuestionAnswer[] }) => Promise<void>;
  onCancelQuestion?: (input: { sessionId: string; key: string; callId: string }) => Promise<void>;
}

export interface InMemoryTurnExecutionPort extends TurnExecutionHostPort {
  readonly createCalls: Array<Parameters<TurnExecutionHostPort['createSession']>[0]>;
  readonly selectPresetCalls: Array<{ sessionId: string; agentPreset: string }>;
  readonly forkCalls: Array<{ sessionId: string; atSeq?: number }>;
  readonly forkFallbackCalls: Array<{ sessionId: string; afterTurn?: number | null }>;
  readonly renameCalls: Array<{ sessionId: string; title: string }>;
  readonly observeCalls: string[];
  readonly submittedPrompts: Array<{
    sessionId: string;
    prompt: string;
    requestId: string;
    attachments?: readonly unknown[];
    options?: { agentPreset?: string; model?: string; reasoningEffort?: string; skipPresetCheck?: boolean };
  }>;
  readonly logReads: string[];
  readonly eventsSinceCalls: Array<{ sessionId: string; sinceSeq: number }>;
  readonly cancelCalls: string[];
  readonly mountSkillCalls: DynamicSkillMountRequest[];
  readonly skillCatalogCalls: Array<{ sessionId?: string; workspaceId?: string; agentPreset?: string }>;
  readonly streamFallbackCalls: HostStreamTurnRequest[];
  readonly approvalCalls: Array<{
    via: 'observer' | 'fallback';
    id: string;
    sessionId?: string;
    callId?: string;
    outcome?: string;
    answers?: unknown[];
  }>;
  setSessionLog(sessionId: string, log: string): void;
  setSessionEvents(
    sessionId: string,
    events: Array<{ seq?: number; type?: string; data?: Record<string, unknown> }>,
    header?: Record<string, unknown>,
  ): void;
  appendSessionEvents(
    sessionId: string,
    events: Array<{ seq?: number; type?: string; data?: Record<string, unknown> }>,
  ): void;
  setSessionMeta(sessionId: string, meta: HostSession): void;
  emitSnapshot(sessionId: string, snapshot: CanvasHostSnapshot): void;
}

export function createInMemoryTurnExecutionPort(
  seed: InMemoryTurnExecutionSeed = {},
): InMemoryTurnExecutionPort {
  let seqCounter = 0;
  const sessionLogs = new Map<string, string>(Object.entries(seed.sessionLogs ?? {}));
  const sessionEvents = new Map<string, Array<{ seq?: number; type?: string; data?: Record<string, unknown> }>>(
    Object.entries(seed.sessionEvents ?? {}),
  );
  const sessionHeaders = new Map<string, Record<string, unknown>>(Object.entries(seed.sessionHeaders ?? {}));
  const sessionMeta = new Map<string, HostSession>(Object.entries(seed.sessionMeta ?? {}));
  const taskStatuses = new Map<string, ResearchTaskStatus>(Object.entries(seed.researchTaskStatuses ?? {}));
  const listenersBySession = new Map<string, Set<(snapshot: CanvasHostSnapshot) => void>>();

  const createCalls: Array<Parameters<TurnExecutionHostPort['createSession']>[0]> = [];
  const selectPresetCalls: Array<{ sessionId: string; agentPreset: string }> = [];
  const forkCalls: Array<{ sessionId: string; atSeq?: number }> = [];
  const forkFallbackCalls: Array<{ sessionId: string; afterTurn?: number | null }> = [];
  const renameCalls: Array<{ sessionId: string; title: string }> = [];
  const observeCalls: string[] = [];
  const submittedPrompts: InMemoryTurnExecutionPort['submittedPrompts'] = [];
  const logReads: string[] = [];
  const eventsSinceCalls: Array<{ sessionId: string; sinceSeq: number }> = [];
  const cancelCalls: string[] = [];
  const mountSkillCalls: DynamicSkillMountRequest[] = [];
  const skillCatalogCalls: Array<{ sessionId?: string; workspaceId?: string; agentPreset?: string }> = [];
  const streamFallbackCalls: HostStreamTurnRequest[] = [];
  const approvalCalls: InMemoryTurnExecutionPort['approvalCalls'] = [];

  return {
    createCalls,
    selectPresetCalls,
    forkCalls,
    forkFallbackCalls,
    renameCalls,
    observeCalls,
    submittedPrompts,
    logReads,
    eventsSinceCalls,
    cancelCalls,
    mountSkillCalls,
    skillCatalogCalls,
    streamFallbackCalls,
    approvalCalls,

    isAvailable() {
      return seed.available ?? true;
    },

    supportsFork() {
      return seed.supportsFork ?? true;
    },

    supportsCancel() {
      return seed.supportsCancel ?? true;
    },

    setSessionLog(sessionId: string, log: string) {
      sessionLogs.set(sessionId, log);
    },

    setSessionEvents(sessionId, events, header) {
      sessionEvents.set(sessionId, [...events]);
      if (header) sessionHeaders.set(sessionId, header);
    },

    appendSessionEvents(sessionId, events) {
      const existing = sessionEvents.get(sessionId) ?? [];
      sessionEvents.set(sessionId, [...existing, ...events]);
    },

    setSessionMeta(sessionId, meta) {
      sessionMeta.set(sessionId, meta);
    },

    emitSnapshot(sessionId: string, snapshot: CanvasHostSnapshot) {
      const set = listenersBySession.get(sessionId);
      if (!set) return;
      for (const listener of set) {
        listener(snapshot);
      }
    },

    async createSession(input) {
      createCalls.push(input);
      if (seed.onCreateSession) return seed.onCreateSession(input);
      seqCounter += 1;
      return `mem-session-${seqCounter}`;
    },

    async selectSessionPreset(sessionId, agentPreset) {
      selectPresetCalls.push({ sessionId, agentPreset });
      if (seed.onSelectSessionPreset) return seed.onSelectSessionPreset(sessionId, agentPreset);
      return { ok: true, preset: agentPreset };
    },

    async forkSession(input) {
      forkCalls.push(input);
      if (seed.onForkSession) return seed.onForkSession(input);
      seqCounter += 1;
      return `mem-fork-${seqCounter}`;
    },

    async forkSessionFallback(sessionId, afterTurn) {
      forkFallbackCalls.push({ sessionId, ...(afterTurn !== undefined ? { afterTurn } : {}) });
      if (seed.onForkSessionFallback) return seed.onForkSessionFallback(sessionId, afterTurn);
      seqCounter += 1;
      return `mem-http-fork-${seqCounter}`;
    },

    async renameSession(sessionId, title) {
      renameCalls.push({ sessionId, title });
      if (seed.onRenameSession) await seed.onRenameSession(sessionId, title);
    },

    openNativeSession(sessionId) {
      return seed.onOpenNativeSession ? seed.onOpenNativeSession(sessionId) : true;
    },

    async observeSession(sessionId, listener): Promise<CanvasHostObserver> {
      observeCalls.push(sessionId);
      if (seed.onObserveSession) {
        await seed.onObserveSession(sessionId);
      }
      let set = listenersBySession.get(sessionId);
      if (!set) {
        set = new Set();
        listenersBySession.set(sessionId, set);
      }
      set.add(listener);
      return {
        release() {
          set?.delete(listener);
        },
        async cancel() {
          cancelCalls.push(sessionId);
          if (seed.onCancelSession) return seed.onCancelSession(sessionId);
          return { ok: true };
        },
        async submit(text, beforePrompt, _task, materials, options) {
          const requestId = seed.resolveRpcId ? seed.resolveRpcId(sessionId) : `mem-rpc-${++seqCounter}`;
          await beforePrompt(requestId);
          submittedPrompts.push({
            sessionId,
            prompt: text,
            requestId,
            ...(materials !== undefined ? { attachments: materials } : {}),
            ...(options ? { options } : {}),
          });
          if (seed.onSubmitPrompt) {
            return seed.onSubmitPrompt({ sessionId, prompt: text, requestId, options });
          }
          return { accepted: true };
        },
        async answerApproval(key, callId, decision) {
          approvalCalls.push({ via: 'observer', id: key, sessionId, callId, outcome: decision });
          if (seed.onAnswerApproval) {
            await seed.onAnswerApproval({ sessionId, key, callId, decision });
          }
        },
        async answerQuestion(key, callId, answers) {
          approvalCalls.push({ via: 'observer', id: key, sessionId, callId, answers });
          if (seed.onAnswerQuestion) {
            await seed.onAnswerQuestion({ sessionId, key, callId, answers });
          }
        },
        async cancelQuestion(key, callId) {
          if (seed.onCancelQuestion) {
            await seed.onCancelQuestion({ sessionId, key, callId });
          }
        },
      };
    },

    async cancelSession(sessionId) {
      cancelCalls.push(sessionId);
      if (seed.onCancelSession) return seed.onCancelSession(sessionId);
      return { ok: true };
    },

    async readSessionEventsSince(sessionId, sinceSeq): Promise<IncrementalSessionEventsResult> {
      eventsSinceCalls.push({ sessionId, sinceSeq });
      if (seed.onReadSessionEventsSince) {
        return seed.onReadSessionEventsSince(sessionId, sinceSeq);
      }
      if (!sessionEvents.has(sessionId)) {
        return {
          ok: false,
          status: 404,
          sessionId,
          events: [],
          nextSeq: sinceSeq,
          totalTokens: 0,
          smartZone: 'normal',
        };
      }
      const events = sessionEvents.get(sessionId) ?? [];
      const filtered = events.filter(ev => typeof ev.seq === 'number' && ev.seq > sinceSeq);
      const nextSeq = filtered.reduce((max, ev) => Math.max(max, ev.seq ?? 0), sinceSeq);
      const header = sinceSeq === 0 ? sessionHeaders.get(sessionId) : undefined;
      return {
        ok: true,
        sessionId,
        ...(header ? { header } : {}),
        events: filtered,
        nextSeq,
        totalTokens: 0,
        smartZone: 'normal',
      };
    },

    async readSessionLog(sessionId) {
      logReads.push(sessionId);
      return sessionLogs.get(sessionId) ?? '';
    },

    async readSessionLogWithMeta(sessionId) {
      logReads.push(sessionId);
      return {
        logText: sessionLogs.get(sessionId) ?? '',
        session: sessionMeta.get(sessionId) ?? null,
      };
    },

    async mountDynamicDomainSkills(request) {
      mountSkillCalls.push(request);
      const preset = request.agentPreset.trim() || 'standard';
      if (seed.onMountDynamicDomainSkills) {
        return seed.onMountDynamicDomainSkills(request);
      }
      if (seed.available === false) {
        return {
          ok: true,
          phase: 'fail_open',
          routeKind: extractExplicitSlashSkillNames(request.prompt).length > 0 ? 'explicit_slash' : 'two_stage',
          agentPreset: preset,
          mountedSkills: [],
          decisionDurationMs: 0,
          reasonCode: 'host_unavailable',
          driver: 'fallback',
        };
      }
      const explicitNames = extractExplicitSlashSkillNames(request.prompt);
      if (explicitNames.length > 0) {
        return {
          ok: true,
          phase: 'none',
          routeKind: 'explicit_slash',
          agentPreset: preset,
          mountedSkills: [],
          decisionDurationMs: 0,
          reasonCode: 'no_dynamic_skills',
          driver: 'local',
        };
      }
      return {
        ok: true,
        phase: 'none',
        routeKind: 'two_stage',
        agentPreset: preset,
        mountedSkills: [],
        decisionDurationMs: 0,
        reasonCode: 'no_dynamic_skills',
        driver: 'local',
      };
    },

    async listSkills(input) {
      skillCatalogCalls.push({ ...(input ?? {}) });
      if (typeof seed.skills === 'function') {
        return seed.skills(input);
      }
      if (seed.skills) {
        return seed.skills;
      }
      return { skills: [], workspaceSignals: [], status: 'ok', cacheable: true };
    },

    async listPresets() {
      return seed.presets ? [...seed.presets] : [];
    },

    async getModelCatalog() {
      return seed.modelCatalog ?? { models: [], defaultSelection: null };
    },

    async streamTurnFallback(options) {
      streamFallbackCalls.push(options);
      if (seed.onStreamTurnFallback) {
        return seed.onStreamTurnFallback(options);
      }
      const sid = options.sessionId ?? `mem-stream-${++seqCounter}`;
      options.handlers?.onSession?.(sid, Boolean(options.sessionId));
      return { text: '', sessionId: sid, turn: null };
    },

    async answerApprovalFallback(id, body) {
      approvalCalls.push({ via: 'fallback', id, outcome: body.outcome, answers: body.answers });
      if (seed.onAnswerApprovalFallback) {
        await seed.onAnswerApprovalFallback(id, body);
      }
    },

    async fetchDatasetVersion() {
      return seed.datasetVersion ?? null;
    },

    async readResearchTaskStatus(taskId) {
      return taskStatuses.get(taskId) ?? { taskId, sessionId: '', status: 'unknown' };
    },

    async cancelResearchTask(taskId, body) {
      const next: ResearchTaskStatus = {
        taskId,
        sessionId: body.sessionId,
        requestId: body.requestId,
        status: 'cancelled',
      };
      taskStatuses.set(taskId, next);
      return next;
    },
  };
}

export interface InMemoryPendingExcerpt {
  excerptId: string;
  projectId: string;
  sourceNodeId: string;
  kind: 'text' | 'image';
  content?: string;
  pngDataUrl?: string;
  provenance: Record<string, unknown>;
  createdAt: string;
}

export interface InMemoryImportedFileHandle {
  handleId: string;
  filename: string;
  mimeType?: string;
  bytes: Uint8Array;
}

export interface InMemoryTurnGraphSeed {
  projectId?: string;
  projectName?: string;
  nodes?: WorkbenchNode[];
  edges?: WorkbenchEdge[];
  readOnly?: boolean;
  recordPresentation?: boolean;
  presentation?: boolean;
  switchingProject?: boolean;
  projectRecovery?: 'missing' | 'unreadable' | null;
  phytoryWorkspaceId?: string | null;
  agentPreset?: string;
  agentModel?: string;
  agentReasoningEffort?: string;
  conventions?: Record<string, WorkspaceConvention>;
  pendingExcerpts?: InMemoryPendingExcerpt[];
  importedHandles?: InMemoryImportedFileHandle[];
}

export interface InMemoryTurnGraphPort extends TurnGraphPersistencePort {
  readonly flushExcerptCalls: number;
  readonly flushImportCalls: number;
  readonly livePatches: Array<{ projectId: string; nodeId: string; patch: Partial<WorkbenchNode['data']> }>;
  readonly graphUpdates: string[];
  setActiveState(patch: Partial<TurnGraphContextSnapshot>): void;
  setProjectGraph(projectId: string, graph: WorkbenchGraph): void;
  getProjectGraph(projectId: string): WorkbenchGraph | undefined;
  addPendingExcerpt(record: InMemoryPendingExcerpt): void;
  addImportedHandle(handle: InMemoryImportedFileHandle): void;
  setWorkspaceConvention(workspaceId: string, convention: WorkspaceConvention): void;
}

export function createInMemoryTurnGraphPort(
  seed: InMemoryTurnGraphSeed = {},
): InMemoryTurnGraphPort {
  const projectId = seed.projectId ?? 'mem-project-1';
  const projectName = seed.projectName ?? 'InMemory Canvas';
  const projects = new Map<string, WorkbenchGraph>();
  projects.set(projectId, {
    source: 'project',
    projectId,
    projectName,
    nodes: structuredClone(seed.nodes ?? []),
    edges: structuredClone(seed.edges ?? []),
  });

  let activeCtx: TurnGraphContextSnapshot = {
    ready: true,
    source: 'project',
    projectId,
    projectName,
    readOnly: seed.readOnly ?? false,
    recordPresentation: seed.recordPresentation ?? seed.presentation ?? false,
    presentation: seed.recordPresentation ?? seed.presentation ?? false,
    switchingProject: seed.switchingProject ?? false,
    projectRecovery: seed.projectRecovery ?? null,
    nodes: projects.get(projectId)!.nodes,
    edges: projects.get(projectId)!.edges,
    phytoryWorkspaceId: seed.phytoryWorkspaceId ?? null,
    agentPreset: seed.agentPreset ?? 'standard',
    agentModel: seed.agentModel ?? 'harness/agent',
    agentReasoningEffort: seed.agentReasoningEffort ?? '',
    agentRole: null,
  };

  const pendingExcerpts = new Map<string, InMemoryPendingExcerpt>(
    (seed.pendingExcerpts ?? []).map(item => [item.excerptId, item]),
  );
  const importedHandles = new Map<string, InMemoryImportedFileHandle>(
    (seed.importedHandles ?? []).map(item => [item.handleId, item]),
  );
  const conventions = new Map<string, WorkspaceConvention>(Object.entries(seed.conventions ?? {}));
  let journal: CanvasExecution[] = [];
  const livePatches: Array<{ projectId: string; nodeId: string; patch: Partial<WorkbenchNode['data']> }> = [];
  const graphUpdates: string[] = [];
  let flushExcerptCalls = 0;
  let flushImportCalls = 0;

  return {
    get flushExcerptCalls() { return flushExcerptCalls; },
    get flushImportCalls() { return flushImportCalls; },
    livePatches,
    graphUpdates,

    setActiveState(patch) {
      const mirroredPatch: Partial<TurnGraphContextSnapshot> = { ...patch };
      if ('presentation' in patch && !('recordPresentation' in patch)) {
        mirroredPatch.recordPresentation = Boolean(patch.presentation);
      } else if ('recordPresentation' in patch && !('presentation' in patch)) {
        mirroredPatch.presentation = Boolean(patch.recordPresentation);
      }
      activeCtx = { ...activeCtx, ...mirroredPatch };
      if (activeCtx.projectId && projects.has(activeCtx.projectId)) {
        const cur = projects.get(activeCtx.projectId)!;
        if (patch.nodes || patch.edges) {
          projects.set(activeCtx.projectId, {
            ...cur,
            nodes: activeCtx.nodes,
            edges: activeCtx.edges,
          });
        }
      }
    },

    setProjectGraph(targetProjectId, graph) {
      projects.set(targetProjectId, structuredClone(graph));
      if (activeCtx.projectId === targetProjectId) {
        activeCtx = {
          ...activeCtx,
          nodes: projects.get(targetProjectId)!.nodes,
          edges: projects.get(targetProjectId)!.edges,
        };
      }
    },

    getProjectGraph(targetProjectId) {
      return projects.get(targetProjectId);
    },

    addPendingExcerpt(record) {
      pendingExcerpts.set(record.excerptId, record);
    },

    addImportedHandle(handle) {
      importedHandles.set(handle.handleId, handle);
    },

    setWorkspaceConvention(workspaceId, convention) {
      conventions.set(workspaceId, convention);
    },

    getActiveContext() {
      return activeCtx;
    },

    async readProjectCatalog() {
      return {
        projects: [...projects.entries()].map(([id, g]) => ({ id, name: g.projectName })),
      };
    },

    async loadProjectGraph(targetProjectId) {
      const found = projects.get(targetProjectId);
      if (!found) {
        return {
          graph: { source: 'project', projectId: targetProjectId, nodes: [], edges: [] },
          error: 'project not found',
        };
      }
      return { graph: structuredClone(found), error: null };
    },

    async updateProjectGraph(targetProjectId, transform) {
      const current = projects.get(targetProjectId);
      if (!current) return false;
      const isActive = activeCtx.source === 'project' && activeCtx.projectId === targetProjectId;
      if (isActive && !canWriteGraph(activeCtx, 'graph-edit').ok) {
        return false;
      }
      const next = transform(isActive ? { ...current, nodes: activeCtx.nodes, edges: activeCtx.edges } : current);
      if (!next) return false;
      graphUpdates.push(targetProjectId);
      projects.set(targetProjectId, next);
      if (isActive) {
        activeCtx = { ...activeCtx, nodes: next.nodes, edges: next.edges };
      }
      return true;
    },

    patchNodeDataLive(targetProjectId, nodeId, patch) {
      if (
        !canWriteGraph(activeCtx, 'graph-edit', {
          requireReady: true,
          requireProject: true,
          expect: { projectId: targetProjectId },
        }).ok
      ) {
        return false;
      }
      const target = activeCtx.nodes.find(item => item.id === nodeId);
      if (!target || target.data.archived) return false;
      livePatches.push({ projectId: targetProjectId, nodeId, patch });
      const nextNodes = activeCtx.nodes.map(item => (item.id === nodeId
        ? { ...item, data: { ...item.data, ...patch, modifiedAt: new Date().toISOString() } }
        : item));
      activeCtx = { ...activeCtx, nodes: nextNodes };
      const cur = projects.get(targetProjectId);
      if (cur) {
        projects.set(targetProjectId, { ...cur, nodes: nextNodes });
      }
      return true;
    },

    async persistActiveCanvas() {},

    async flushPendingExcerpts(targetProjectId, workspaceId, nodes, host) {
      flushExcerptCalls += 1;
      const flushed = new Map<string, string>();
      if (!canWriteGraph(activeCtx, 'graph-edit').ok) {
        return flushed;
      }
      for (const node of nodes) {
        if (node.data.archived) continue;
        const exc = node.data.researchExcerpt as Record<string, unknown> | undefined;
        if (!exc || typeof exc !== 'object') continue;
        if (typeof exc.persistedPath === 'string' && exc.persistedPath) continue;
        const queued = pendingExcerpts.get(node.id);
        const content = queued?.content ?? (typeof node.data.question === 'string' ? node.data.question : '');
        const kind = queued?.kind ?? (exc.kind === 'pdf-image' || exc.kind === 'answer-image' ? 'image' : 'text');
        const pngDataUrl = queued?.pngDataUrl ?? (typeof exc.image === 'string' ? exc.image : undefined);
        const res = await host.persistExcerpt(workspaceId, {
          excerptId: node.id,
          sourceNodeId: typeof exc.sourceNodeId === 'string' ? exc.sourceNodeId : '',
          kind,
          ...(content ? { content } : {}),
          ...(pngDataUrl ? { pngDataUrl } : {}),
          provenance: queued?.provenance ?? exc,
          createdAt: queued?.createdAt ?? node.data.createdAt ?? new Date().toISOString(),
        });
        if (res.ok) {
          flushed.set(node.id, res.relativePath);
          pendingExcerpts.delete(node.id);
          if (activeCtx.projectId === targetProjectId) {
            this.patchNodeDataLive(targetProjectId, node.id, {
              researchExcerpt: {
                ...exc,
                persistedPath: res.relativePath,
                workspaceId,
                persistenceStatus: 'persisted',
              },
            });
          }
        }
      }
      return flushed;
    },

    async flushPendingImportedCopies(_targetProjectId, workspaceId, nodes, host) {
      flushImportCalls += 1;
      const flushed = new Map<string, string>();
      const patches = new Map<string, Partial<WorkbenchNode['data']>>();
      if (!canWriteGraph(activeCtx, 'graph-edit').ok) {
        return { flushed, patches };
      }
      for (const node of nodes) {
        if (node.data.archived || node.data.kind !== 'file' || node.data.sourceOrigin !== 'local-preview' || node.data.workspacePath) {
          continue;
        }
        const rf = node.data.researchFile as { handleId?: string; name?: string } | undefined;
        const handleId = rf?.handleId;
        if (!handleId) continue;
        const stored = importedHandles.get(handleId);
        if (!stored) continue;
        const res = await host.importExternalFile({
          workspaceId,
          filename: stored.filename,
          bytes: stored.bytes,
        });
        if (!res.ok || !res.relativePath) continue;
        const patch: Partial<WorkbenchNode['data']> = {
          sourceOrigin: 'imported-copy',
          workspacePath: res.relativePath,
          workspacePathStatus: 'matched',
          workspacePathCandidates: [res.relativePath],
          ...(res.sha256 ? { fileVersion: res.sha256 } : {}),
        };
        flushed.set(node.id, res.relativePath);
        patches.set(node.id, patch);
      }
      return { flushed, patches };
    },

    async readWorkspaceConvention(workspaceId) {
      return conventions.get(workspaceId) ?? null;
    },

    listExecutionJournal() {
      return [...journal];
    },

    async persistExecution(execution) {
      const idx = journal.findIndex(item => item.projectId === execution.projectId
        && item.nodeId === execution.nodeId
        && item.attemptId === execution.attemptId);
      if (idx >= 0) journal[idx] = execution;
      else journal.push(execution);
      const current = projects.get(execution.projectId);
      if (!current) return false;
      const isActive = activeCtx.source === 'project' && activeCtx.projectId === execution.projectId;
      if (isActive && !canWriteGraph(activeCtx, 'graph-edit').ok) {
        return false;
      }
      const sourceGraph = isActive ? { ...current, nodes: activeCtx.nodes, edges: activeCtx.edges } : current;
      const anchor = sourceGraph.nodes.find(node => node.id === execution.nodeId);
      if (!anchor || anchor.data.archived) return false;
      if (execution.task) {
        const draft = anchor.data.questionDraft;
        const prior = anchor.data.canvasExecution;
        if (!draft || draft.projectId !== execution.projectId || draft.requestId !== anchor.id
          || (prior && prior.attemptId !== execution.attemptId)
          || ((execution.sessionId || execution.requestId) && !prior)) {
          return false;
        }
      }
      const nextGraph: WorkbenchGraph = {
        ...sourceGraph,
        nodes: sourceGraph.nodes.map(node => (
          node.id === execution.nodeId
            ? { ...node, data: { ...node.data, canvasExecution: execution } }
            : node
        )),
      };
      projects.set(execution.projectId, nextGraph);
      if (isActive) {
        activeCtx = { ...activeCtx, nodes: nextGraph.nodes, edges: nextGraph.edges };
      }
      return true;
    },

    recordCanvasSession(execution) {
      return {
        ...execution,
        associationIntent: execution.associationIntent
          ? { ...execution.associationIntent, state: 'recorded' as const }
          : undefined,
      };
    },

    applyDraftCommand(
      command: CanvasDraftCommand,
      options: { recordHistory?: boolean; focusDraftInput?: boolean; selectDraft?: boolean; now?: string } = {},
    ): DraftTransitionResult {
      if (!activeCtx.projectId || !canWriteGraph(activeCtx, 'graph-edit', { requireReady: true, requireProject: true }).ok) {
        throw new Error('请先打开或新建一个可保存的画布。');
      }
      const projectId = activeCtx.projectId;
      const result = applyCanvasDraftCommand(
        { projectId, nodes: activeCtx.nodes, edges: activeCtx.edges },
        command,
        {
          now: options.now,
          defaultLimits: DEFAULT_EXECUTION_BUDGET,
        },
      );
      if (result.noOp) return result;
      const nextNodes = [...result.graph.nodes];
      const nextEdges = [...result.graph.edges];
      activeCtx = { ...activeCtx, nodes: nextNodes, edges: nextEdges };
      const cur = projects.get(projectId);
      if (cur) {
        projects.set(projectId, { ...cur, nodes: nextNodes, edges: nextEdges });
      }
      return result;
    },

    createRequestNode(question, options = {}) {
      if (!activeCtx.projectId || !canWriteGraph(activeCtx, 'graph-edit', { requireReady: true, requireProject: true }).ok) {
        return '';
      }
      const projectId = activeCtx.projectId;
      const now = new Date().toISOString();
      const id = `request-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const fromId = options.fromNodeId ?? null;
      const replayOf = options.replayOf ?? null;
      const hypothesisId = options.hypothesisId ?? null;
      const source = fromId === null ? undefined : activeCtx.nodes.find(node => node.id === fromId);
      const node: WorkbenchNode = {
        id,
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question,
          response: '',
          summary: '',
          topic: '',
          isCollapsed: false,
          archived: false,
          tokenCount: Math.ceil(question.length / 4),
          branchContext: '',
          evidence: null,
          record: null,
          validationRecord: null,
          evidenceSummary: '',
          instruction: '',
          linkUrl: '',
          linkTitle: '',
          attachmentNames: [],
          frameColor: 'gray',
          frameCarry: false,
          createdAt: now,
          modifiedAt: now,
          highlights: [],
          highlightCount: 0,
          isRoot: source === undefined && replayOf === null,
          isBranch: source !== undefined || replayOf !== null,
          isEvaluator: false,
          importSource: false,
          researchPending: true,
          ...(replayOf === null ? {} : { replayOf }),
          ...(hypothesisId === null ? {} : { hypothesisId }),
        },
      };
      const placementEdges = fromId === null ? activeCtx.edges : [
        ...activeCtx.edges,
        { id: `request-${fromId}-${id}`, source: fromId, target: id, data: { createdAt: now } },
      ];
      const edges = replayOf === null ? placementEdges : activeCtx.edges;
      const nodes = [...activeCtx.nodes, node];
      activeCtx = { ...activeCtx, nodes, edges };
      const cur = projects.get(projectId);
      if (cur) {
        projects.set(projectId, { ...cur, nodes, edges });
      }
      return id;
    },

    focusNode() {},
  };
}

export interface InMemoryTurnLifecycleEnv {
  ports: TurnLifecyclePorts;
  host: InMemoryTurnExecutionPort;
  materials: InMemoryMaterialsHost;
  graph: InMemoryTurnGraphPort;
  budget: typeof DEFAULT_EXECUTION_BUDGET;
}

export function createInMemoryTurnLifecycleEnv(seed: {
  host?: InMemoryTurnExecutionSeed;
  materials?: InMemoryMaterialsHostSeed;
  graph?: InMemoryTurnGraphSeed;
} = {}): InMemoryTurnLifecycleEnv {
  const host = createInMemoryTurnExecutionPort(seed.host);
  const materials = createInMemoryMaterialsHost(seed.materials);
  const graph = createInMemoryTurnGraphPort(seed.graph);
  return {
    ports: { host, materials, graph },
    host,
    materials,
    graph,
    budget: { ...DEFAULT_EXECUTION_BUDGET },
  };
}
