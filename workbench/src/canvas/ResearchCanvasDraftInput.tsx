import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useWorkbench } from '../store.ts';
import { supportsBranchFollowUp } from '../lib/canvas-branch-lifecycle.ts';
import { inspectCanvasDraft } from '../lib/canvas-drafts.ts';
import { executionKey } from '../lib/canvas-execution.ts';
import { cancelBranchSend, classifySourceStatus, useBranchSendState } from '../lib/canvas-branch-send.ts';
import {
  chooseLaterBranchAnswer,
  clearQueueRevertReason,
  isInlineThoughtDraft,
  laterBranchAnswers,
  removeBranchReference,
  submitsBranchKey,
} from '../lib/canvas-branch-references.ts';
import { convertExampleToLive, researchCanvasExample } from '../lib/research-canvas-examples.ts';
import { editResearchCanvasDraft, submitInlineCanvasDraft } from '../lib/research-canvas-send.ts';
import { summarizeMaterialContext } from '../lib/materials/context-summary.ts';
import { inheritedCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
import {
  applySlashSkillSelection,
  detectSlashQuery,
  groupAndFilterSlashSkills,
  shouldSubmitExactSlashOnEnter,
} from '../lib/canvas-slash-skills.ts';
import { isContentKind } from '../lib/model.ts';
import { ResearchCanvasSourceReturns } from './ResearchCanvasSourceReturns.tsx';
import { useDomainExtensions } from '../lib/domain-extensions.ts';
import {
  DEFAULT_DSH_PRESET,
  getFallbackDshPresets,
  listAvailableDshModels,
  listAvailableDshPresets,
  resolveTurnSessionStrategy,
} from '../lib/dsh-canvas-session.ts';
import { toCanvasModelId } from '../lib/dsh-model-id.ts';
import {
  countRunningNodesForModel,
  formatModelOptionLabel,
  getModelHealth,
  subscribeModelHealth,
} from '../lib/dsh-model-health.ts';
import { clearHostRouteDrift, reportHostRouteDrift } from '../lib/dsh-host-drift.ts';
import { detectWorkspaceInitGateTrigger } from '../lib/phytory-projection.ts';
import {
  createHandoffPacketApi,
  detectDirectHandoffOrWaitWhatCommand,
  requestWaitWhat,
} from '../lib/phytory-handoff-client.ts';
import { ensureChiefOfStaffApi, upsertChiefCanvasNode } from '../lib/phytory-chief-client.ts';
import {
  createLoopApi,
  detectDirectLoopMeCommand,
  linkLoopToChiefProvenanceEdge,
  upsertPeriodicLoopCanvasNode,
  type LoopRouteRejectionError,
} from '../lib/phytory-loops-client.ts';
import {
  createFactoryBlueprintApi,
  detectDirectSoftwareFactoryCommand,
  linkFactoryToSourceProvenanceEdge,
  upsertFactoryPipelineCanvasNode,
} from '../lib/phytory-factory-client.ts';
import {
  createLearningTrackApi,
  detectDirectTeachCommand,
  linkLearningTrackProvenanceEdge,
  upsertLearningTrackCanvasNode,
} from '../lib/phytory-teach-client.ts';
import {
  buildArchAuditNodeDataPatch,
  detectArchAuditSlashIntent,
} from '../lib/phytory-arch-audit-flow.ts';
import type { DshPresetOption, DshSkillOption, HostModel } from '../lib/host-bridge.ts';

type SkillFetchStatus = 'idle' | 'loading' | 'ok' | 'unavailable';
interface SkillFetchResult {
  skills: DshSkillOption[];
  workspaceSignals: string[];
  status: 'ok' | 'unavailable';
}

const SKILL_CACHE_TTL_MS = 30_000;
const skillCache = new Map<string, { skills: DshSkillOption[]; workspaceSignals: string[]; fetchedAt: number }>();

function resolveFallbackWorkspaceSessionId(workspaceId?: string): string | undefined {
  const listWorkspaces = window.__dshThoughtDagHost?.researchMaterials?.listWorkspaces;
  if (typeof listWorkspaces !== 'function') return undefined;
  try {
    const items = listWorkspaces();
    if (!Array.isArray(items) || items.length === 0) return undefined;
    if (workspaceId) {
      const matched = items.find(item => item.workspaceId === workspaceId && Array.isArray(item.sessionIds) && item.sessionIds.length > 0);
      if (matched?.sessionIds?.[0]) return matched.sessionIds[0];
    }
    const anyWithSession = items.find(item => Array.isArray(item.sessionIds) && item.sessionIds.length > 0);
    return anyWithSession?.sessionIds?.[0];
  } catch {
    return undefined;
  }
}

async function fetchHostSkillsWithStatus(
  sessionId?: string,
  workspaceId?: string,
  forceRefresh = false,
): Promise<SkillFetchResult> {
  const cacheKey = `${sessionId ?? ''}|${workspaceId ?? ''}`;
  const cached = skillCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < SKILL_CACHE_TTL_MS) {
    return { skills: cached.skills, workspaceSignals: cached.workspaceSignals, status: 'ok' };
  }

  // 1. Prefer the new host route directly (works on blank root nodes & preserves source/path/metadata/workspaceSignals).
  let routeMissing = false;
  if (typeof fetch === 'function') {
    try {
      const params = new URLSearchParams();
      if (workspaceId) params.set('workspaceId', workspaceId);
      if (sessionId) params.set('sessionId', sessionId);
      const qs = params.toString();
      const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(4000) : undefined;
      const res = await fetch(`/thoughtdag/api/skills${qs ? `?${qs}` : ''}`, {
        method: 'GET',
        credentials: 'same-origin',
        ...(signal ? { signal } : {}),
      });
      if (res.ok) {
        clearHostRouteDrift('/thoughtdag/api/skills');
        const payload = await res.json().catch(() => null) as {
          skills?: DshSkillOption[];
          workspaceSignals?: string[];
        } | null;
        if (Array.isArray(payload?.skills)) {
          const signals = Array.isArray(payload.workspaceSignals) ? payload.workspaceSignals : [];
          skillCache.set(cacheKey, { skills: payload.skills, workspaceSignals: signals, fetchedAt: Date.now() });
          return { skills: payload.skills, workspaceSignals: signals, status: 'ok' };
        }
      } else if (res.status === 404) {
        routeMissing = true;
        reportHostRouteDrift('/thoughtdag/api/skills');
      }
    } catch {
      /* fall back to host bridge */
    }
  }

  // 2. Fallback via host bridge; pass a plain sessionId string when route is missing
  // so older unrestarted dsh client.js instances still return workspace skills.
  const listSkills = window.__dshThoughtDagHost?.canvasExecution?.listSkills;
  if (typeof listSkills === 'function') {
    try {
      const effectiveSessionId = sessionId || resolveFallbackWorkspaceSessionId(workspaceId);
      const raw = routeMissing
        ? (effectiveSessionId ? await listSkills(effectiveSessionId) : [])
        : await listSkills({
          ...(effectiveSessionId ? { sessionId: effectiveSessionId } : {}),
          ...(workspaceId ? { workspaceId } : {}),
        });
      const normalized = Array.isArray(raw) ? raw : [];
      if (normalized.length > 0 || !routeMissing) {
        if (normalized.length > 0) {
          skillCache.set(cacheKey, { skills: normalized, workspaceSignals: [], fetchedAt: Date.now() });
        }
        return { skills: normalized, workspaceSignals: [], status: 'ok' };
      }
    } catch {
      /* fall through to unavailable */
    }
  }

  return cached
    ? { skills: cached.skills, workspaceSignals: cached.workspaceSignals, status: 'ok' }
    : { skills: [], workspaceSignals: [], status: 'unavailable' };
}

/** ADR 0035: Native dsh single-card draft input.
 *  - Dynamically consumes all dsh host presets & models (wired to Settings).
 *  - One-step Enter submission (no forced draft→execute→confirm 7-step maze).
 *  - Removes hardcoded 4 fake prompt-prefix skills; "/" forwards native dsh skills. */
export function ResearchCanvasDraftInput({ nodeId }: { nodeId: string }) {
  const node = useWorkbench(state => state.nodes.find(item => item.id === nodeId));
  const nodes = useWorkbench(state => state.nodes);
  const edges = useWorkbench(state => state.edges);
  const projectId = useWorkbench(state => state.projectId);
  const agentModel = useWorkbench(state => state.agentModel);
  const updateNodeData = useWorkbench(state => state.updateNodeData);
  const selected = useWorkbench(state => state.selectedId === nodeId);
  const focusNonce = useWorkbench(state => state.focusRequest?.id === nodeId ? state.focusRequest.nonce : 0);
  const readOnly = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
  const view = useBranchSendState(state => projectId ? state.views[executionKey(projectId, nodeId)] : undefined);
  const input = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const flight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [convertingLive, setConvertingLive] = useState(false);
  const [liveVersionError, setLiveVersionError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const domainExtensions = useDomainExtensions();
  const [presets, setPresets] = useState<DshPresetOption[]>(() => getFallbackDshPresets());
  const initialModelId = toCanvasModelId(agentModel);
  const [models, setModels] = useState<HostModel[]>([{ id: initialModelId, name: initialModelId === 'harness/agent' ? '宿主默认模型' : initialModelId, provider: 'dsh' }]);
  const [skills, setSkills] = useState<DshSkillOption[]>([]);
  const [workspaceSignals, setWorkspaceSignals] = useState<string[]>([]);
  const [skillsStatus, setSkillsStatus] = useState<SkillFetchStatus>('idle');
  const [cursorPos, setCursorPos] = useState<number>(0);
  const [activeSkillIndex, setActiveSkillIndex] = useState<number>(0);
  const [globalExpandedOverride, setGlobalExpandedOverride] = useState<boolean>(false);
  const [dismissedSlashStart, setDismissedSlashStart] = useState<number | null>(null);

  const draft = node?.data.questionDraft;
  const example = researchCanvasExample(node);
  const inlineThought = isInlineThoughtDraft(draft);
  const eligible = !!draft && draft.requestId === nodeId && (
    inlineThought
    || draft.branchDraftText !== undefined
    || (supportsBranchFollowUp(draft) && (draft.intent === 'branch' || draft.intent === 'continue' || !!draft.branchParentNodeId
      || !!node?.data.researchCanvasFollowUp))
  );

  const isPeerFanIn = draft?.intent === 'fan-in' && !draft.branchParentNodeId;
  const parentId = isPeerFanIn ? undefined : (draft?.branchParentNodeId ?? draft?.sourceNodeIds[0]);
  const parent = parentId ? nodes.find(item => item.id === parentId) : undefined;
  const inheritedPreset = parent?.data.dshPreset ?? DEFAULT_DSH_PRESET;
  const activePreset = node?.data.dshPreset ?? inheritedPreset;
  const activeModel = toCanvasModelId(node?.data.dshModel ?? agentModel ?? 'harness/agent');
  const activeModelLabel = models.find(item => item.id === activeModel)?.name || activeModel;
  const activeModelHealth = useSyncExternalStore(
    subscribeModelHealth,
    () => getModelHealth(activeModel),
    () => null,
  );
  const runningSameModelCount = useMemo(
    () => countRunningNodesForModel(nodes, activeModel, nodeId),
    [nodes, activeModel, nodeId],
  );
  const parentSessionId = parent?.data.dshSessionId
    ?? parent?.data.canvasExecution?.sessionId
    ?? parent?.data.importSessionId
    ?? parent?.data.researchSessionId;
  const sourceNodeIds = useMemo(() => draft?.sourceNodeIds ?? [], [draft?.sourceNodeIds]);
  const skillWorkspaceId = draft?.workspaceId
    ?? (projectId ? inheritedCanvasWorkspace(projectId, sourceNodeIds, nodes) : undefined);

  useEffect(() => {
    let active = true;
    void listAvailableDshPresets().then(list => { if (active && list.length) setPresets(list); });
    void listAvailableDshModels().then(list => { if (active && list.length) setModels(list); });
    return () => { active = false; };
  }, [domainExtensions]);

  const loadSkills = useCallback((forceRefresh = false) => {
    setSkillsStatus(prev => (prev === 'ok' && !forceRefresh ? prev : 'loading'));
    return fetchHostSkillsWithStatus(parentSessionId, skillWorkspaceId, forceRefresh);
  }, [parentSessionId, skillWorkspaceId]);

  useEffect(() => {
    if (!eligible) return;
    let active = true;
    void loadSkills(false).then(result => {
      if (!active) return;
      setSkills(result.skills);
      setWorkspaceSignals(result.workspaceSignals);
      setSkillsStatus(result.status);
    });
    return () => { active = false; };
  }, [eligible, loadSkills]);

  const intent = draft?.branchSendIntent;
  const cancelable = intent?.state === 'waiting' && view?.state !== 'sending';
  const dispatching = view?.state === 'sending' || intent?.state === 'dispatching';
  const waiting = (view?.state === 'waiting' || cancelable) && view?.state !== 'error' && !dispatching;
  const parentStatus = parentId ? classifySourceStatus(parentId, nodes) : 'ready';
  const extraWaiting = sourceNodeIds.some(id => id !== parentId && classifySourceStatus(id, nodes) === 'waiting');
  const parentWaiting = parentStatus === 'waiting';
  const anySourceWaiting = parentWaiting || extraWaiting;
  // While queued ('waiting'), keep text input editable in-place (#21); lock only while dispatching/busy/readOnly.
  const locked = readOnly || busy || dispatching;
  const wireLocked = locked || waiting || !!intent;

  useEffect(() => {
    if (!eligible || !selected || locked || !input.current) return;
    input.current.focus({ preventScroll: true });
  }, [eligible, selected, focusNonce, locked, projectId, nodeId]);

  const forceFork = Boolean(
    node?.data.forceFork
    || (draft as { forceFork?: boolean } | undefined)?.forceFork,
  );
  const strategy = useMemo(() => resolveTurnSessionStrategy({
    nodeId,
    targetPreset: activePreset,
    sourceNodeIds,
    nodes,
    edges,
    forceFork,
  }), [nodeId, activePreset, sourceNodeIds, nodes, edges, forceFork]);

  const rawDraftText = draft
    ? (draft.branchDraftText ?? (node?.data.researchCanvasFollowUp as { draftText?: string } | undefined)?.draftText ?? draft.question)
    : '';
  const slashMatch = useMemo(
    () => (!locked && eligible ? detectSlashQuery(rawDraftText, cursorPos) : null),
    [locked, eligible, rawDraftText, cursorPos],
  );
  const slashMenuOpen = slashMatch !== null && dismissedSlashStart !== slashMatch.start;
  const groupedSkills = useMemo(
    () => groupAndFilterSlashSkills(skills, slashMatch?.query ?? '', {
      workspaceSignals,
      includeCatalogDefaults: true,
    }),
    [skills, slashMatch?.query, workspaceSignals],
  );
  const globalExpanded = groupedSkills.globalGroup.defaultExpanded || globalExpandedOverride;
  const visibleSkillOptions = useMemo(
    () => [
      ...groupedSkills.methodologyGroup.items,
      ...groupedSkills.researchActionGroup.items,
      ...(globalExpanded ? groupedSkills.globalGroup.items : []),
    ],
    [groupedSkills, globalExpanded],
  );
  const safeActiveSkillIndex = visibleSkillOptions.length > 0
    ? Math.max(0, Math.min(activeSkillIndex, visibleSkillOptions.length - 1))
    : -1;

  useEffect(() => {
    if (!slashMenuOpen) return;
    let active = true;
    void loadSkills(skillsStatus === 'unavailable').then(result => {
      if (!active) return;
      setSkills(result.skills);
      setWorkspaceSignals(result.workspaceSignals);
      setSkillsStatus(result.status);
    });
    return () => { active = false; };
  }, [slashMenuOpen, loadSkills, skillsStatus]);

  const syncCursorFromTextarea = useCallback(() => {
    const el = input.current;
    if (!el) return;
    setCursorPos(el.selectionStart ?? el.value.length);
  }, []);

  if (!node || !draft || !eligible || example?.completed || node.data.canvasExecution || node.data.researchDelivery) return null;

  const text = rawDraftText;
  const draftInspection = projectId
    ? inspectCanvasDraft(draft, { projectId, requestId: nodeId, nodes, edges })
    : null;
  const upstreamStale = Boolean(draftInspection?.upstreamUpdated && draftInspection.blockingIssues.length === 0);
  const canSubmit = !locked && !waiting && text.trim().length > 0;
  const revertReason = !waiting && !dispatching ? draft.queueRevertReason : undefined;
  const hasHistory = Boolean(!isPeerFanIn && parent && !isContentKind(parent.data.kind));
  const pendingRefIds = isPeerFanIn
    ? draft.sourceNodeIds
    : hasHistory
      ? draft.sourceNodeIds.slice(1)
      : (inlineThought || nodeId.startsWith('thought-') || nodeId.startsWith('fanin-'))
        ? draft.sourceNodeIds
        : draft.sourceNodeIds.slice(1);
  const nextSummary = summarizeMaterialContext({
    scope: 'next',
    sourceIds: pendingRefIds,
    nodes,
    hasHistory,
  });

  const strategyLabel = strategy.kind === 'continue'
    ? '续接主线 dsh 会话'
    : strategy.kind === 'fork'
      ? '分叉 dsh 会话'
      : sourceNodeIds.length > 0
        ? `新建会话 · 带入 ${sourceNodeIds.length} 项来源`
        : '新建独立会话';

  const confirmedExampleLiveVersion = example?.native
    && draft.composition.datasetVersion
    && draft.exampleConfirmedDatasetVersion === draft.composition.datasetVersion
    ? draft.composition.datasetVersion
    : null;

  const convertToLive = async () => {
    if (locked || convertingLive) return false;
    setConvertingLive(true);
    setLiveVersionError(null);
    try {
      const result = await convertExampleToLive(nodeId);
      if (!result.ok) {
        setLiveVersionError(result.error);
        return false;
      }
      return true;
    } finally {
      setConvertingLive(false);
    }
  };

  const submit = async () => {
    if (!canSubmit || flight.current) return;
    const wbState = useWorkbench.getState();
    const effectiveWsId = skillWorkspaceId || wbState.phytoryWorkspaceId || undefined;
    const directCmd = detectDirectHandoffOrWaitWhatCommand(text);

    // Zero-side-effect `/wait-what`: explain in-place on parent/current node with zero disk writes & zero new nodes.
    if (directCmd?.command === 'wait-what') {
      flight.current = true; setBusy(true); setError(null);
      try {
        const parentId = draft.branchParentNodeId ?? draft.sourceNodeIds[0] ?? null;
        const targetNode = (parentId ? wbState.nodes.find((n) => n.id === parentId) : null)
          ?? wbState.nodes.find((n) => n.id === nodeId);
        const contextText = targetNode
          ? `${targetNode.data.question ?? ''}\n${targetNode.data.response ?? ''}`.trim()
          : text;
        const result = await requestWaitWhat({
          workspaceId: effectiveWsId ?? null,
          query: directCmd.arg || targetNode?.data.question || contextText.slice(0, 120),
          contextText,
          learningTrackSlug: targetNode?.data.learningTrackSlug ?? null,
        });
        if (parentId && targetNode && targetNode.id === parentId) {
          wbState.updateNodeData(parentId, { waitWhatResult: result }, false);
          wbState.deleteNodes([nodeId]);
        } else {
          wbState.updateNodeData(nodeId, { waitWhatResult: result }, false);
        }
        wbState.notify('success', '已在原会话生成白话解释（未新建节点，未写入 .phytory/）。');
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        flight.current = false; setBusy(false);
      }
      return;
    }

    // `/handoff` (and absorbed `/claude-handoff`): works with bound workspace (`.phytory/runtime/handoffs/`) or unbound (`$TMPDIR`).
    if (directCmd?.command === 'handoff') {
      flight.current = true; setBusy(true); setError(null);
      try {
        const parentId = draft.branchParentNodeId ?? draft.sourceNodeIds[0] ?? null;
        const targetNode = (parentId ? wbState.nodes.find((n) => n.id === parentId) : null)
          ?? wbState.nodes.find((n) => n.id === nodeId);
        const created = await createHandoffPacketApi({
          workspaceId: effectiveWsId ?? null,
          sourceNodeId: targetNode?.id ?? nodeId,
          sourceSessionId: targetNode?.data.dshSessionId ?? targetNode?.data.researchSessionId ?? null,
          title: directCmd.arg ? `交接：${directCmd.arg.slice(0, 48)}` : `交接：${(targetNode?.data.question || '当前会话').slice(0, 48)}`,
          summary: directCmd.arg || targetNode?.data.response?.slice(0, 600) || '跨会话便携交接包',
          currentState: [targetNode?.data.summary || '已完成当前阶段讨论'],
          nextSteps: ['在干净 Fresh 窗口依据上下文指针继续推进'],
          pointers: [
            ...(targetNode ? [{ label: '来源节点', ref: targetNode.id, kind: 'node' as const }] : []),
            ...(effectiveWsId ? [{ label: '工作区百科索引', ref: '.phytory/wiki/index.md', kind: 'wiki' as const }] : []),
          ],
          suggestedSkills: [{ skill: 'ask-phytory', reason: '进入干净窗口后按上下文路由下一步' }],
        });
        if (parentId && targetNode && targetNode.id === parentId) {
          wbState.updateNodeData(parentId, { handoffPacket: created.packet, handoffMarkdown: created.markdown }, false);
          wbState.deleteNodes([nodeId]);
        } else {
          wbState.updateNodeData(nodeId, { handoffPacket: created.packet, handoffMarkdown: created.markdown }, false);
        }
        wbState.notify('success', `已生成脱敏便携交接包（${created.relativePath ?? created.exportPath}）。`);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      } finally {
        flight.current = false; setBusy(false);
      }
      return;
    }

    // `/chief-of-staff`: requires initialized workspace, then pins workspace singleton node outside blocking DAG.
    if (directCmd?.command === 'chief-of-staff') {
      const initGate = detectWorkspaceInitGateTrigger(
        text,
        effectiveWsId,
        wbState.phytorySnapshot?.initialized === true && wbState.phytorySnapshot.workspaceId === effectiveWsId,
      );
      if (initGate.required && initGate.command && initGate.reason) {
        wbState.openWorkspaceInitPrompt({
          command: initGate.command,
          reason: initGate.reason,
          pendingText: text,
          sourceNodeId: nodeId,
        });
        return;
      }
      if (effectiveWsId) {
        flight.current = true; setBusy(true); setError(null);
        try {
          const res = await ensureChiefOfStaffApi({
            workspaceId: effectiveWsId,
            scope: 'workspace',
            ...(directCmd.arg ? { title: `工作区主控台 · ${directCmd.arg.slice(0, 32)}` } : {}),
          });
          useWorkbench.setState((state) => ({
            nodes: upsertChiefCanvasNode(state.nodes, res.chief),
            selectedId: res.chief.nodeId,
            selectedIds: [res.chief.nodeId],
            dirty: true,
            revision: state.revision + 1,
          }));
          wbState.notify('success', `已钉选工作区长程主控台（共享 ${res.chief.wikiIndexPath}，不进阻塞 DAG）。`);
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : String(caught));
        } finally {
          flight.current = false; setBusy(false);
        }
        return;
      }
    }

    // `/loop-me`: creates a draft read-only Periodic Loop in `.phytory/artifacts/loops/`
    // (or intercepts write/batch intent and guides promotion to `/software-factory`).
    const loopMeCmd = detectDirectLoopMeCommand(text);
    if (loopMeCmd) {
      const initGate = detectWorkspaceInitGateTrigger(
        text,
        effectiveWsId,
        wbState.phytorySnapshot?.initialized === true && wbState.phytorySnapshot.workspaceId === effectiveWsId,
      );
      if (initGate.required && initGate.command && initGate.reason) {
        wbState.openWorkspaceInitPrompt({
          command: initGate.command,
          reason: initGate.reason,
          pendingText: text,
          sourceNodeId: nodeId,
        });
        return;
      }
      if (effectiveWsId) {
        flight.current = true; setBusy(true); setError(null);
        try {
          const title = loopMeCmd.arg || '工作区百科只读巡检';
          const isScheduleHint = /(?:每小时|每天|每周|定时|schedule|hourly|daily|weekly)/i.test(title);
          const res = await createLoopApi({
            workspaceId: effectiveWsId,
            title,
            description: loopMeCmd.arg || '定期只读巡检并推送决策简报，不改写源码、数据或工作项。',
            trigger_type: isScheduleHint ? 'schedule' : 'event',
            ...(isScheduleHint ? { interval_minutes: 60 } : { event_source: 'workspace-updated' }),
            checkpoint_policy: 'push-right-brief',
          });
          useWorkbench.setState((state) => {
            const nextNodes = upsertPeriodicLoopCanvasNode(state.nodes, res.loop);
            const nextEdges = linkLoopToChiefProvenanceEdge(state.edges, nextNodes, res.loop);
            return {
              nodes: nextNodes,
              edges: nextEdges,
              selectedId: res.loop.nodeId,
              selectedIds: [res.loop.nodeId],
              dirty: true,
              revision: state.revision + 1,
            };
          });
          wbState.notify('success', `已创建周期循环草稿「${res.loop.spec.title}」（${res.loop.relativePath}），默认 draft，请先经边界确认后再启用。`);
        } catch (caught) {
          const routeErr = caught as LoopRouteRejectionError;
          if (routeErr?.routeSuggestion?.targetSkill === 'software-factory') {
            const guidance = `${routeErr.message}（推荐升格入口：/software-factory）`;
            setError(guidance);
            wbState.notify('error', guidance);
          } else {
            setError(caught instanceof Error ? caught.message : String(caught));
          }
        } finally {
          flight.current = false; setBusy(false);
        }
        return;
      }
    }

    // `/software-factory`: persists a draft Factory Blueprint to `.phytory/artifacts/factories/<slug>.md`
    // and projects an independent Factory Pipeline Region Frame outside the blocking work-item DAG.
    const factoryCmd = detectDirectSoftwareFactoryCommand(text);
    if (factoryCmd) {
      const initGate = detectWorkspaceInitGateTrigger(
        text,
        effectiveWsId,
        wbState.phytorySnapshot?.initialized === true && wbState.phytorySnapshot.workspaceId === effectiveWsId,
      );
      if (initGate.required && initGate.command && initGate.reason) {
        wbState.openWorkspaceInitPrompt({
          command: initGate.command,
          reason: initGate.reason,
          pendingText: text,
          sourceNodeId: nodeId,
        });
        return;
      }
      if (effectiveWsId) {
        flight.current = true; setBusy(true); setError(null);
        try {
          const title = factoryCmd.arg || '自动化工厂流水线蓝图';
          const res = await createFactoryBlueprintApi({
            workspaceId: effectiveWsId,
            title,
            description: factoryCmd.arg || '默认预填本地单机槽位，需完成五问与三道刹车校验并按 Start slow 分级激活。',
          });
          useWorkbench.setState((state) => {
            const nextNodes = upsertFactoryPipelineCanvasNode(state.nodes, res.factory);
            const nextEdges = linkFactoryToSourceProvenanceEdge(state.edges, nextNodes, res.factory);
            return {
              nodes: nextNodes,
              edges: nextEdges,
              selectedId: res.factory.nodeId,
              selectedIds: [res.factory.nodeId],
              dirty: true,
              revision: state.revision + 1,
            };
          });
          wbState.notify(
            'success',
            `已创建自动化工厂蓝图草稿「${res.factory.spec.title}」（${res.factory.relativePath}），请先补全五问与三道刹车校验。`,
          );
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : String(caught));
        } finally {
          flight.current = false; setBusy(false);
        }
        return;
      }
    }

    // `/teach`: spawns an independent non-blocking Stateful Learning Workspace under `.phytory/artifacts/learning/<slug>/`
    // linked via a non-blocking `provenance` edge from the triggering node (never enters blocking DAG).
    const teachCmd = detectDirectTeachCommand(text);
    if (teachCmd) {
      const initGate = detectWorkspaceInitGateTrigger(
        text,
        effectiveWsId,
        wbState.phytorySnapshot?.initialized === true && wbState.phytorySnapshot.workspaceId === effectiveWsId,
      );
      if (initGate.required && initGate.command && initGate.reason) {
        wbState.openWorkspaceInitPrompt({
          command: initGate.command,
          reason: initGate.reason,
          pendingText: text,
          sourceNodeId: nodeId,
        });
        return;
      }
      if (effectiveWsId) {
        flight.current = true; setBusy(true); setError(null);
        try {
          const parentSourceId = draft.branchParentNodeId ?? draft.sourceNodeIds[0] ?? null;
          const sourceNode = (parentSourceId ? wbState.nodes.find((n) => n.id === parentSourceId) : null)
            ?? wbState.nodes.find((n) => n.id === nodeId)
            ?? null;
          const title = teachCmd.arg
            || sourceNode?.data.summary?.trim()
            || sourceNode?.data.question?.trim().slice(0, 36)
            || '专题概念学习';
          const sourceContext = sourceNode
            ? `${sourceNode.data.question ?? ''}\n${sourceNode.data.response ?? ''}`.trim().slice(0, 600)
            : '';
          const res = await createLearningTrackApi({
            workspaceId: effectiveWsId,
            title,
            mission: `围绕「${title}」按最近发展区逐步学懂核心概念，局部词表与项目根目录 GLOSSARY.md 保持隔离。`,
            sourceNodeId: sourceNode?.id ?? null,
            sourceContext,
          });
          useWorkbench.setState((state) => {
            const baseNodes = parentSourceId && sourceNode?.id === parentSourceId
              ? state.nodes.filter((n) => n.id !== nodeId)
              : state.nodes;
            const baseEdges = parentSourceId && sourceNode?.id === parentSourceId
              ? state.edges.filter((e) => e.source !== nodeId && e.target !== nodeId)
              : state.edges;
            const nextNodes = upsertLearningTrackCanvasNode(baseNodes, res.track, sourceNode);
            const nextEdges = linkLearningTrackProvenanceEdge(baseEdges, sourceNode?.id ?? null, res.track.nodeId);
            return {
              nodes: nextNodes,
              edges: nextEdges,
              selectedId: res.track.nodeId,
              selectedIds: [res.track.nodeId],
              dirty: true,
              revision: state.revision + 1,
            };
          });
          window.dispatchEvent(new CustomEvent('wb-open-drawer', { detail: { nodeId: res.track.nodeId, tab: 'teach' } }));
          wbState.notify('success', `已创建状态化学习工作区「${res.track.title}」（${res.track.rootRelativePath}/，非阻塞且词表隔离）。`);
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : String(caught));
        } finally {
          flight.current = false; setBusy(false);
        }
        return;
      }
    }

    // `/improve-codebase-architecture` & `/setup-ts-deep-modules`: route directly into `<ArchAuditPanel>`
    const archAuditIntent = detectArchAuditSlashIntent(text);
    if (archAuditIntent) {
      const initGate = detectWorkspaceInitGateTrigger(
        text,
        effectiveWsId,
        wbState.phytorySnapshot?.initialized === true && wbState.phytorySnapshot.workspaceId === effectiveWsId,
      );
      if (initGate.required && initGate.command && initGate.reason) {
        wbState.openWorkspaceInitPrompt({
          command: initGate.command,
          reason: initGate.reason,
          pendingText: text,
          sourceNodeId: nodeId,
        });
        return;
      }
      const patch = buildArchAuditNodeDataPatch({ text, intent: archAuditIntent });
      wbState.updateNodeData(nodeId, patch, false);
      wbState.select(nodeId);
      wbState.focusNode(nodeId);
      window.dispatchEvent(new CustomEvent('wb-open-drawer', { detail: { nodeId, tab: 'audit' } }));
      wbState.notify(
        'success',
        archAuditIntent === 'setup-ts'
          ? '已打开 TS 深模块边界约束面板（/setup-ts-deep-modules）。'
          : '已打开离线架构深化审计面板（/improve-codebase-architecture）。',
      );
      return;
    }

    const initGate = detectWorkspaceInitGateTrigger(
      text,
      effectiveWsId,
      wbState.phytorySnapshot?.initialized === true && wbState.phytorySnapshot.workspaceId === effectiveWsId,
    );
    if (initGate.required && initGate.command && initGate.reason) {
      wbState.openWorkspaceInitPrompt({
        command: initGate.command,
        reason: initGate.reason,
        pendingText: text,
        sourceNodeId: nodeId,
      });
      return;
    }
    flight.current = true; setBusy(true); setError(null);
    try {
      const outcome = await submitInlineCanvasDraft(nodeId, {
        text,
        preset: activePreset,
        model: activeModel,
      });
      if (outcome.status === 'version-error') {
        setLiveVersionError(outcome.error);
      } else {
        setLiveVersionError(null);
      }
    }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { flight.current = false; setBusy(false); }
  };

  const modify = async () => {
    if (flight.current) return;
    flight.current = true; setBusy(true); setError(null);
    try { await cancelBranchSend(nodeId); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { flight.current = false; setBusy(false); }
  };

  const action = (run: () => void) => {
    try { run(); setError(null); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  };

  const selectSlashSkill = (skillName: string) => {
    if (!slashMatch) return;
    const { nextText, nextCursor } = applySlashSkillSelection(text, slashMatch, skillName);
    action(() => editResearchCanvasDraft(nodeId, nextText));
    setCursorPos(nextCursor);
    setActiveSkillIndex(0);
    setGlobalExpandedOverride(false);
    setDismissedSlashStart(null);
    requestAnimationFrame(() => {
      const el = input.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(nextCursor, nextCursor);
    });
  };

  return (
    <section
      className="research-canvas-draft-input nodrag nopan nowheel"
      data-research-canvas-follow-up={nodeId}
      onClick={event => event.stopPropagation()}
    >
      {example ? (
        <div className="wb-example-version-row">
          <p className="wb-research-note">
            {example.native ? '实际研究 · 按当前数据版本运行。' : '示例演练 · 发送将播放本场景预设回复。'}
          </p>
          {confirmedExampleLiveVersion ? (
            <span className="wb-pill wb-pill--validated" data-example-live-version-badge={confirmedExampleLiveVersion}>
              实测版本 · {confirmedExampleLiveVersion}
            </span>
          ) : example.native ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={locked || convertingLive}
              data-example-version-retry={nodeId}
              onClick={() => void convertToLive()}
            >
              {convertingLive ? '读取版本中…' : '读取实测版本'}
            </button>
          ) : null}
        </div>
      ) : null}
      {example && liveVersionError ? (
        <div className="wb-example-version-error" role="alert" data-example-version-error={nodeId}>
          <span>{liveVersionError}</span>
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={locked || convertingLive}
            data-example-version-retry={nodeId}
            onClick={() => void convertToLive()}
          >
            {convertingLive ? '读取版本中…' : '重试读取版本'}
          </button>
        </div>
      ) : null}
      <ResearchCanvasSourceReturns nodeId={nodeId} />
      <label className="wb-draft-input-field">
        <textarea
          ref={input}
          data-research-canvas-draft-input={nodeId}
          aria-label="提问内容"
          rows={3}
          value={text}
          disabled={locked}
          maxLength={24000}
          placeholder="输入问题，或输入 / 使用 dsh 原生技能…（Enter 发送，Shift+Enter 换行）"
          onChange={event => {
            const nextVal = event.target.value;
            const nextPos = event.target.selectionStart ?? nextVal.length;
            setCursorPos(nextPos);
            setDismissedSlashStart(null);
            setActiveSkillIndex(0);
            action(() => editResearchCanvasDraft(nodeId, nextVal));
          }}
          onFocus={syncCursorFromTextarea}
          onClick={syncCursorFromTextarea}
          onSelect={syncCursorFromTextarea}
          onKeyUp={syncCursorFromTextarea}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={event => {
            composing.current = false;
            setCursorPos(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
          }}
          onKeyDown={event => {
            const isIme = event.nativeEvent.isComposing || composing.current || event.nativeEvent.keyCode === 229;
            if (slashMenuOpen && !isIme) {
              if (event.key === 'ArrowDown') {
                if (visibleSkillOptions.length > 0) {
                  event.preventDefault();
                  setActiveSkillIndex(current => (current + 1) % visibleSkillOptions.length);
                }
                return;
              }
              if (event.key === 'ArrowUp') {
                if (visibleSkillOptions.length > 0) {
                  event.preventDefault();
                  setActiveSkillIndex(current => (current - 1 + visibleSkillOptions.length) % visibleSkillOptions.length);
                }
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                if (slashMatch) setDismissedSlashStart(slashMatch.start);
                return;
              }
              if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
                const activeSkill = safeActiveSkillIndex >= 0 ? visibleSkillOptions[safeActiveSkillIndex] : undefined;
                if (
                  event.key === 'Enter'
                  && !event.shiftKey
                  && shouldSubmitExactSlashOnEnter({
                    draftText: text,
                    slashMatch,
                    activeSkillName: activeSkill?.name,
                  })
                ) {
                  if (slashMatch) setDismissedSlashStart(slashMatch.start);
                } else if (activeSkill) {
                  event.preventDefault();
                  selectSlashSkill(activeSkill.name);
                  return;
                } else if (event.key === 'Tab') {
                  event.preventDefault();
                  return;
                }
              }
            }
            if (submitsBranchKey({
              key: event.key,
              shiftKey: event.shiftKey,
              isComposing: isIme,
              keyCode: event.nativeEvent.keyCode,
            })) {
              event.preventDefault();
              void submit();
            }
          }}
        />
      </label>

      {slashMenuOpen ? (
        <div
          className="wb-skill-menu nodrag nopan"
          role="listbox"
          aria-label="选择斜杠技能"
          data-slash-skill-menu={nodeId}
        >
          {groupedSkills.methodologyGroup.items.length > 0 ? (
            <div className="wb-skill-group" data-slash-group="methodology">
              <div className="wb-skill-group-head">{groupedSkills.methodologyGroup.label}（{groupedSkills.methodologyGroup.items.length}）</div>
              {groupedSkills.methodologyGroup.items.map((skill, idx) => (
                <button
                  key={skill.name}
                  type="button"
                  role="option"
                  aria-selected={safeActiveSkillIndex === idx}
                  className={`wb-skill-option${safeActiveSkillIndex === idx ? ' is-active' : ''}`}
                  data-slash-option={skill.name}
                  data-slash-role="methodology"
                  data-slash-policy={skill.invocationPolicy ?? 'user-only'}
                  onMouseDown={event => event.preventDefault()}
                  onMouseEnter={() => setActiveSkillIndex(idx)}
                  onClick={() => selectSlashSkill(skill.name)}
                >
                  <code>/{skill.name}</code>
                  <span title={skill.description}>{skill.description || skill.titleZh || '方法论编排技能'}</span>
                  <small className={`wb-skill-policy-tag is-${skill.invocationPolicy ?? 'user-only'}`}>
                    {skill.invocationPolicy === 'composable' ? '可组合' : '仅人工'}
                  </small>
                </button>
              ))}
            </div>
          ) : null}

          {groupedSkills.researchActionGroup.items.length > 0 ? (
            <div className="wb-skill-group" data-slash-group="research-action">
              <div className="wb-skill-group-head">{groupedSkills.researchActionGroup.label}（{groupedSkills.researchActionGroup.items.length}）</div>
              {groupedSkills.researchActionGroup.items.map((skill, rIdx) => {
                const optionIndex = groupedSkills.methodologyGroup.items.length + rIdx;
                return (
                  <button
                    key={skill.name}
                    type="button"
                    role="option"
                    aria-selected={safeActiveSkillIndex === optionIndex}
                    className={`wb-skill-option${safeActiveSkillIndex === optionIndex ? ' is-active' : ''}`}
                    data-slash-option={skill.name}
                    data-slash-role="research-action"
                    data-slash-policy={skill.invocationPolicy ?? 'user-only'}
                    onMouseDown={event => event.preventDefault()}
                    onMouseEnter={() => setActiveSkillIndex(optionIndex)}
                    onClick={() => selectSlashSkill(skill.name)}
                  >
                    <code>/{skill.name}</code>
                    <span title={skill.description}>{skill.description || skill.titleZh || '科研专项技能'}</span>
                    <small className={`wb-skill-policy-tag is-${skill.invocationPolicy ?? 'user-only'}`}>
                      {skill.invocationPolicy === 'composable' ? '可组合' : '仅人工'}
                    </small>
                  </button>
                );
              })}
            </div>
          ) : null}

          {groupedSkills.globalGroup.items.length > 0 ? (
            <div className="wb-skill-group" data-slash-group="global">
              <button
                type="button"
                className="wb-skill-group-toggle"
                data-slash-toggle-global=""
                aria-expanded={globalExpanded}
                onMouseDown={event => event.preventDefault()}
                onClick={() => setGlobalExpandedOverride(current => !current)}
              >
                <span>{groupedSkills.globalGroup.label}（{groupedSkills.globalGroup.items.length}）</span>
                <span>{globalExpanded ? '收起' : '展开'}</span>
              </button>
              {globalExpanded ? groupedSkills.globalGroup.items.map((skill, gIdx) => {
                const optionIndex = groupedSkills.methodologyGroup.items.length + groupedSkills.researchActionGroup.items.length + gIdx;
                return (
                  <button
                    key={skill.name}
                    type="button"
                    role="option"
                    aria-selected={safeActiveSkillIndex === optionIndex}
                    className={`wb-skill-option${safeActiveSkillIndex === optionIndex ? ' is-active' : ''}`}
                    data-slash-option={skill.name}
                    onMouseDown={event => event.preventDefault()}
                    onMouseEnter={() => setActiveSkillIndex(optionIndex)}
                    onClick={() => selectSlashSkill(skill.name)}
                  >
                    <code>/{skill.name}</code>
                    <span title={skill.description}>{skill.description || '工作区/全局技能'}</span>
                  </button>
                );
              }) : null}
            </div>
          ) : null}

          {groupedSkills.totalCount === 0 ? (
            <div className="wb-skill-empty" data-slash-empty-status={skillsStatus}>
              {skillsStatus === 'loading' || skillsStatus === 'idle' ? (
                <span>正在加载可用技能…</span>
              ) : skills.length > 0 && slashMatch?.query ? (
                <span>未匹配到技能「{slashMatch.query}」</span>
              ) : skillsStatus === 'unavailable' ? (
                <>
                  <span>宿主技能目录暂不可用（请重启 dsh 服务或绑定已有会话的工作区；仍可直接输入 /lit-review 等禾络技能命令发送）</span>
                  <button
                    type="button"
                    className="wb-skill-empty-retry"
                    data-slash-retry-btn=""
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => {
                      void loadSkills(true).then(result => {
                        setSkills(result.skills);
                        setSkillsStatus(result.status);
                      });
                    }}
                  >
                    重试加载
                  </button>
                </>
              ) : (
                <span>未匹配到可用技能</span>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      <p className="wb-context-caption contextCaption refDrop" data-context-anchor="next">{nextSummary.caption}</p>

      {pendingRefIds.map(sourceId => {
        const source = nodes.find(item => item.id === sourceId);
        const owner = source?.data.canvasAnswer ? nodes.find(item => item.id === source.data.canvasAnswer?.requestNodeId) : source;
        const pending = owner?.data.canvasExecution && owner.data.canvasExecution.observation !== 'completed';
        const later = laterBranchAnswers(sourceId, nodes, edges);
        return (
          <div className="research-branch-reference" key={sourceId} data-branch-reference={sourceId}>
            <p>引用：{source?.data.question || '来源不可用'}{pending ? ' · 等待回答' : ''}</p>
            <button type="button" className="wb-toolbar-btn" data-branch-reference-open={sourceId}
              onClick={() => useWorkbench.getState().focusNode(sourceId)}>查看</button>
            <button type="button" className="wb-toolbar-btn" data-branch-reference-remove={sourceId} title="断开待发送引用" disabled={wireLocked}
              onClick={() => action(() => removeBranchReference(nodeId, sourceId))}>移除</button>
            {later.length ? (
              <details data-branch-reference-later={sourceId}>
                <summary>有后续回答</summary>
                {later.map(laterId => (
                  <div key={laterId} data-branch-reference-later-answer={laterId}>
                    <p>{nodes.find(item => item.id === laterId)?.data.response}</p>
                    <button type="button" className="wb-toolbar-btn" disabled={wireLocked}
                      onClick={() => action(() => chooseLaterBranchAnswer(nodeId, sourceId, laterId, 'replace'))}>换用后续轮</button>
                    <button type="button" className="wb-toolbar-btn" disabled={wireLocked}
                      onClick={() => action(() => chooseLaterBranchAnswer(nodeId, sourceId, laterId, 'both'))}>并列引用</button>
                  </div>
                ))}
              </details>
            ) : null}
          </div>
        );
      })}

      {upstreamStale && !waiting ? (
        <p className="wb-draft-upstream-hint" role="status" data-draft-upstream-stale={nodeId}>
          上游已更新：点击下方按钮将自动刷新最新上下文快照并发送，手写问题完整保留。
        </p>
      ) : null}
      {waiting ? (
        <p className="wb-queue-waiting-banner" role="status" data-branch-send-waiting="" data-queue-waiting-banner={nodeId}>
          排队等待中：待父轮正常完成后自动纳入最新结果并发出（期间可随时原地修改正文或取消排队）。
        </p>
      ) : null}
      {!waiting && anySourceWaiting ? (
        <p className="wb-queue-hint" role="status" data-branch-parent-waiting="">
          父轮仍在后台运行：写好问题后可点击「排队发送」，待父轮正常完成后自动发出。
        </p>
      ) : null}
      {revertReason ? (
        <div className="wb-queue-revert-banner" role="alert" data-queue-revert-reason={nodeId}>
          <span>{revertReason}</span>
          {!readOnly ? (
            <button
              type="button"
              className="wb-link-btn"
              data-queue-revert-dismiss={nodeId}
              onClick={() => clearQueueRevertReason(nodeId)}
            >
              知道了
            </button>
          ) : null}
        </div>
      ) : null}
      {(error || view?.error) ? <p role="alert" style={{ color: '#b91c1c', margin: '4px 0' }}>{error || view?.error}</p> : null}

      <div className="wb-dsh-capability-bar" data-dsh-capability-bar="">
        <select
          className="wb-dsh-select"
          aria-label="选择 dsh 模式"
          data-dsh-preset-select=""
          disabled={locked}
          value={activePreset}
          onChange={event => updateNodeData(nodeId, { dshPreset: event.target.value }, false)}
        >
          {presets.map(item => (
            <option key={item.id} value={item.id} title={item.description}>
              {item.name}
            </option>
          ))}
          {!presets.some(item => item.id === activePreset) ? (
            <option value={activePreset}>{activePreset}</option>
          ) : null}
        </select>

        <select
          className="wb-dsh-select"
          aria-label="选择模型"
          data-dsh-model-select=""
          title={activeModelLabel}
          disabled={locked}
          value={activeModel}
          onChange={event => updateNodeData(nodeId, { dshModel: event.target.value }, false)}
        >
          {models.map(item => (
            <option key={item.id} value={item.id}>
              {formatModelOptionLabel(item.name || item.id, getModelHealth(item.id))}
            </option>
          ))}
          {!models.some(item => item.id === activeModel) ? (
            <option value={activeModel}>
              {formatModelOptionLabel(activeModel, activeModelHealth)}
            </option>
          ) : null}
        </select>

        <span className="wb-spacer" />

        {example && !example.native ? (
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={wireLocked || convertingLive}
            data-research-canvas-convert-native={nodeId}
            onClick={() => void convertToLive()}
          >
            {convertingLive ? '读取版本中…' : '转为实测'}
          </button>
        ) : null}

        {cancelable && !dispatching ? (
          <button type="button" className="wb-toolbar-btn" disabled={readOnly || busy}
            data-branch-send-modify={nodeId} data-queue-cancel={nodeId} onClick={() => void modify()}>取消排队</button>
        ) : (
          <button
            type="button"
            className={`wb-toolbar-btn ${anySourceWaiting ? 'wb-toolbar-btn--queued' : 'wb-toolbar-btn--primary'}`}
            disabled={!canSubmit}
            data-branch-send={nodeId}
            data-queue-submit={anySourceWaiting ? nodeId : undefined}
            data-research-canvas-draft-send={example ? nodeId : undefined}
            onClick={() => void submit()}
          >
            {busy ? '发送中…' : anySourceWaiting ? '排队发送' : upstreamStale ? '同步最新上下文并发送' : '发送'}
          </button>
        )}
      </div>

      <div style={{ fontSize: 11.5, color: '#78716c', marginTop: 4 }} data-dsh-strategy-hint={strategy.kind}>
        {strategyLabel}
      </div>
      {activeModelHealth && activeModelHealth.status !== 'ok' ? (
        <div
          role="status"
          data-dsh-model-health-hint={activeModelHealth.status}
          style={{ fontSize: 11.5, color: activeModelHealth.status === 'rate_limited' ? '#b45309' : '#b91c1c', marginTop: 3 }}
        >
          通道提示：{activeModelHealth.reason}
        </div>
      ) : null}
      {runningSameModelCount > 0 ? (
        <div
          role="status"
          data-dsh-concurrency-hint=""
          style={{ fontSize: 11.5, color: '#b45309', marginTop: 3 }}
        >
          同模型通道已有 {runningSameModelCount} 张卡片运行中，并发发送可能触发限流重试
        </div>
      ) : null}
    </section>
  );
}
