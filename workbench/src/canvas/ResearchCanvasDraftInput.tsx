import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useWorkbench } from '../store.ts';
import {
  inspectCanvasDraft,
  isInlineThoughtDraft,
  laterBranchAnswers,
  resolveDraftPassModeState,
  submitsBranchKey,
  supportsBranchFollowUp,
} from '../lib/canvas-drafts.ts';
import { executionKey } from '../lib/canvas-execution.ts';
import { cancelBranchSend, classifySourceStatus, useBranchSendState } from '../lib/canvas-branch-send.ts';
import {
  addBranchReference,
  chooseLaterBranchAnswer,
  clearQueueRevertReason,
  removeBranchReference,
  setDraftContextPassMode,
} from '../lib/canvas-draft-store.ts';
import {
  applyMentionSelection,
  buildWorkspaceMentionItems,
  collectCanvasMentionItems,
  detectMentionQuery,
  extractMentionedWorkspacePaths,
  findMountedWorkspacePathNode,
  pinWorkspaceMentionToCanvas,
  type MentionAutocompleteOption,
} from '../lib/canvas-mention-autocomplete.ts';
import { convertExampleToLive, researchCanvasExample } from '../lib/research-canvas-examples.ts';
import { editResearchCanvasDraft, submitInlineCanvasDraft, type SubmitInlineCanvasDraftResult } from '../lib/research-canvas-send.ts';
import { summarizeMaterialContext } from '../lib/materials/context-summary.ts';
import {
  inspectReferenceSourcesForSubmission,
  type ReferenceSourceGateReport,
} from '../lib/materials/reference-submission-gate.ts';
import {
  flushPendingImportedCopiesForProject,
  probeWorkspaceReferencePaths,
} from '../lib/materials/workspace-reference.ts';
import { inheritedCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
import {
  applySlashSkillSelection,
  detectSlashQuery,
  groupAndFilterSlashSkills,
  shouldSubmitExactSlashOnEnter,
  slashSkillInvocationError,
} from '../lib/canvas-slash-skills.ts';
import { ResearchCanvasSourceReturns } from './ResearchCanvasSourceReturns.tsx';
import {
  DEFAULT_DSH_PRESET,
  getFallbackDshPresets,
  getSessionCarryBlock,
  listAvailableDshPresets,
  resolveTurnSessionStrategy,
  SessionCarryBlockedError,
  subscribeSessionCarryBlock,
  type SessionCarryBlockedInfo,
} from '../lib/dsh-canvas-session.ts';
import { useDomainExtensions, useDomainModes } from '../lib/domain-extensions.ts';
import {
  clearPendingQuickTaskForDraft,
  getPendingQuickTaskForDraft,
  isBuiltinPresetId,
  reconcilePendingQuickTask,
  setPendingQuickTaskForDraft,
  subscribePendingQuickTaskForDraft,
} from '../lib/domain-mode-mounting.ts';
import { DomainModePresetSelector } from '../components/DomainModePresetSelector.tsx';
import { DomainQuickTasksPopover } from '../components/DomainQuickTasksPopover.tsx';
import type { DomainQuickTaskDef } from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import { computeSmartZoneStatus, formatTokenCountCompact } from '../lib/smart-zone.ts';
import { toCanvasModelId } from '../lib/dsh-model-id.ts';
import {
  countRunningNodesForModel,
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
import {
  defaultMaterialsHost,
  searchWorkspaceFiles,
  type DshPresetOption,
  type DshSkillOption,
  type WorkspaceTreeEntry,
} from '../lib/host-bridge.ts';

type SkillFetchStatus = 'idle' | 'loading' | 'ok' | 'unavailable';
interface SkillFetchResult {
  skills: DshSkillOption[];
  workspaceSignals: string[];
  status: 'ok' | 'unavailable';
}

const SKILL_CACHE_TTL_MS = 30_000;
const skillCache = new Map<string, { skills: DshSkillOption[]; workspaceSignals: string[]; fetchedAt: number }>();

function resolveFallbackWorkspaceSessionId(workspaceId?: string): string | undefined {
  try {
    const items = defaultMaterialsHost.listWorkspaces();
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
  agentPreset?: string,
): Promise<SkillFetchResult> {
  const cacheKey = `${sessionId ?? ''}|${workspaceId ?? ''}|${agentPreset ?? ''}`;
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
      if (agentPreset) params.set('agentPreset', agentPreset);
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

/**
 * Pre-submit workspace gate for `ResearchCanvasDraftInput`.
 * Returns `true` when submission is blocked and the workspace binding/init dialog was opened.
 */
export function gateDraftSubmissionForWorkspace(input: {
  text: string;
  nodeId: string;
  effectiveWorkspaceId?: string;
}): boolean {
  const wbState = useWorkbench.getState();
  const effectiveWsId = input.effectiveWorkspaceId || wbState.phytoryWorkspaceId || undefined;
  const initGate = detectWorkspaceInitGateTrigger(
    input.text,
    effectiveWsId,
    wbState.phytorySnapshot?.initialized === true && wbState.phytorySnapshot.workspaceId === effectiveWsId,
  );
  if (initGate.required && initGate.reason) {
    wbState.openWorkspaceInitPrompt({
      command: initGate.command ?? 'thought-send',
      reason: initGate.reason,
      pendingText: input.text,
      sourceNodeId: input.nodeId,
    });
    return true;
  }
  return false;
}

/** Focus a draft textarea and place the caret at the end of its current value. */
export function focusDraftTextareaAtEnd(el: HTMLTextAreaElement): number {
  const end = el.value.length;
  if (!el.disabled) {
    el.focus({ preventScroll: true });
    if (typeof el.setSelectionRange === 'function') {
      el.setSelectionRange(end, end);
    }
  }
  return end;
}

/** ADR 0035: Native dsh single-card draft input.
 *  - Dynamically consumes all dsh host presets & models (wired to Settings).
 *  - One-step Enter submission (no forced draft→execute→confirm 7-step maze).
 *  - Removes hardcoded 4 fake prompt-prefix skills; "/" forwards native dsh skills. */
export function ResearchCanvasDraftInput({
  nodeId,
  initialSkills,
}: {
  nodeId: string;
  initialSkills?: readonly DshSkillOption[];
}) {
  const node = useWorkbench(state => state.nodes.find(item => item.id === nodeId));
  const nodes = useWorkbench(state => state.nodes);
  const edges = useWorkbench(state => state.edges);
  const projectId = useWorkbench(state => state.projectId);
  const agentPreset = useWorkbench(state => state.agentPreset);
  const agentModel = useWorkbench(state => state.agentModel);
  const locale = useWorkbench(state => state.locale);
  const domainExtensions = useDomainExtensions();
  const domainModes = useDomainModes();
  const [presets, setPresets] = useState<DshPresetOption[]>(() => getFallbackDshPresets(locale));
  const pendingQuickTaskId = useSyncExternalStore(
    subscribePendingQuickTaskForDraft,
    () => getPendingQuickTaskForDraft(nodeId),
    () => null,
  );
  const selected = useWorkbench(state => state.selectedId === nodeId);
  const focusNonce = useWorkbench(state => state.focusRequest?.id === nodeId ? state.focusRequest.nonce : 0);
  const storeReadOnly = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
  const readOnly = storeReadOnly || Boolean(node?.data.archived);
  const view = useBranchSendState(state => projectId ? state.views[executionKey(projectId, nodeId)] : undefined);
  const input = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const flight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [convertingLive, setConvertingLive] = useState(false);
  const [liveVersionError, setLiveVersionError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [skills, setSkills] = useState<DshSkillOption[]>(() => (initialSkills ? [...initialSkills] : []));
  const [workspaceSignals, setWorkspaceSignals] = useState<string[]>([]);
  const [skillsStatus, setSkillsStatus] = useState<SkillFetchStatus>(() => (initialSkills ? 'ok' : 'idle'));
  const draft = node?.data.questionDraft;
  const rawDraftText = draft
    ? (draft.branchDraftText ?? (node?.data.researchCanvasFollowUp as { draftText?: string } | undefined)?.draftText ?? draft.question)
    : '';
  const [cursorPos, setCursorPos] = useState<number>(() => rawDraftText.length);
  const [activeSkillIndex, setActiveSkillIndex] = useState<number>(0);
  const [globalExpandedOverride, setGlobalExpandedOverride] = useState<boolean>(false);
  const [dismissedSlashStart, setDismissedSlashStart] = useState<number | null>(null);
  const [activeMentionIndex, setActiveMentionIndex] = useState<number>(0);
  const [dismissedMentionStart, setDismissedMentionStart] = useState<number | null>(null);
  const [wsMentionEntries, setWsMentionEntries] = useState<WorkspaceTreeEntry[]>([]);
  const [wsMentionLoading, setWsMentionLoading] = useState(false);
  const [knownWorkspacePaths, setKnownWorkspacePaths] = useState<Set<string>>(() => new Set());
  const [pinningPath, setPinningPath] = useState<string | null>(null);
  const [recheckingNodeId, setRecheckingNodeId] = useState<string | null>(null);
  const [syncingLocalPreview, setSyncingLocalPreview] = useState(false);
  const autoSyncAttemptedRef = useRef<Set<string>>(new Set());
  const slashMenuId = useId();
  const mentionMenuId = useId();
  const gateBannerId = useId();
  const carryBlockBannerId = useId();
  const runtimeCarryBlock = useSyncExternalStore(
    subscribeSessionCarryBlock,
    () => getSessionCarryBlock(nodeId),
    () => null,
  );

  const example = researchCanvasExample(node);
  const inlineThought = isInlineThoughtDraft(draft);
  const eligible = !!draft && draft.requestId === nodeId && (
    inlineThought
    || draft.branchDraftText !== undefined
    || (supportsBranchFollowUp(draft) && (draft.intent === 'branch' || draft.intent === 'continue' || !!draft.branchParentNodeId
      || !!node?.data.researchCanvasFollowUp))
  );

  const passModeState = draft ? resolveDraftPassModeState(draft, nodes) : null;
  const parentId = passModeState?.primaryParentId;
  const parent = passModeState?.primaryParent;
  const activePreset = node?.data.dshPreset ?? agentPreset ?? DEFAULT_DSH_PRESET;
  const activeDomainMode = useMemo(
    () => domainModes.find((mode) => mode.presetId === activePreset) ?? null,
    [domainModes, activePreset],
  );
  const activeQuickTasks = useMemo(
    () => activeDomainMode?.quickTasks ?? [],
    [activeDomainMode],
  );

  useEffect(() => {
    let active = true;
    setPresets(getFallbackDshPresets(locale));
    void listAvailableDshPresets(locale).then((list) => {
      if (active && list.length > 0) setPresets(list);
    });
    return () => { active = false; };
  }, [domainExtensions, locale]);

  // Immediately clear any pending quick task when switching back to builtin mode or leaving the domain pack.
  useEffect(() => {
    if (!pendingQuickTaskId) return;
    if (isBuiltinPresetId(activePreset) || !activeQuickTasks.some((item) => item.id === pendingQuickTaskId)) {
      clearPendingQuickTaskForDraft(nodeId);
    }
  }, [activePreset, activeQuickTasks, pendingQuickTaskId, nodeId]);
  const activeModel = toCanvasModelId(node?.data.dshModel ?? agentModel ?? 'harness/agent');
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
  const phytoryWorkspaceId = useWorkbench(state => state.phytoryWorkspaceId);
  const skillWorkspaceId = draft?.workspaceId
    ?? (projectId ? inheritedCanvasWorkspace(projectId, sourceNodeIds, nodes) : undefined)
    ?? (phytoryWorkspaceId || undefined);

  const loadSkills = useCallback((forceRefresh = false) => {
    setSkillsStatus(prev => (prev === 'ok' && !forceRefresh ? prev : 'loading'));
    return fetchHostSkillsWithStatus(parentSessionId, skillWorkspaceId, forceRefresh, activePreset);
  }, [parentSessionId, skillWorkspaceId, activePreset]);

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
    setCursorPos(focusDraftTextareaAtEnd(input.current));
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
    branchParentNodeId: draft?.branchParentNodeId,
    contextPassMode: draft?.contextPassMode,
  }), [nodeId, activePreset, sourceNodeIds, nodes, edges, forceFork, draft?.branchParentNodeId, draft?.contextPassMode]);

  const slashMatch = useMemo(
    () => (!locked && eligible ? detectSlashQuery(rawDraftText, cursorPos) : null),
    [locked, eligible, rawDraftText, cursorPos],
  );
  const slashMenuOpen = slashMatch !== null && dismissedSlashStart !== slashMatch.start;
  const groupedSkills = useMemo(
    () => groupAndFilterSlashSkills(skills, slashMatch?.query ?? '', {
      workspaceSignals,
      includeCatalogDefaults: true,
      agentPreset: activePreset,
    }),
    [skills, slashMatch?.query, workspaceSignals, activePreset],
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

  const mentionMatch = useMemo(
    () => (!locked && eligible ? detectMentionQuery(rawDraftText, cursorPos) : null),
    [locked, eligible, rawDraftText, cursorPos],
  );
  const mentionMenuOpen = !slashMenuOpen && mentionMatch !== null && dismissedMentionStart !== mentionMatch.start;
  const canvasMentionOptions = useMemo(
    () => (mentionMenuOpen
      ? collectCanvasMentionItems(nodes, mentionMatch?.query ?? '', { excludeNodeId: nodeId, limit: 12 })
      : []),
    [mentionMenuOpen, nodes, mentionMatch?.query, nodeId],
  );
  const workspaceMentionOptions = useMemo(
    () => (mentionMenuOpen && skillWorkspaceId
      ? buildWorkspaceMentionItems(wsMentionEntries, nodes, 20)
      : []),
    [mentionMenuOpen, skillWorkspaceId, wsMentionEntries, nodes],
  );
  const visibleMentionOptions = useMemo<MentionAutocompleteOption[]>(
    () => [...canvasMentionOptions, ...workspaceMentionOptions],
    [canvasMentionOptions, workspaceMentionOptions],
  );
  const safeActiveMentionIndex = visibleMentionOptions.length > 0
    ? Math.max(0, Math.min(activeMentionIndex, visibleMentionOptions.length - 1))
    : -1;

  // Session-independent bound workspace search for `@` autocomplete.
  useEffect(() => {
    if (!mentionMenuOpen || !skillWorkspaceId) {
      setWsMentionLoading(false);
      if (!skillWorkspaceId) setWsMentionEntries([]);
      return undefined;
    }
    let cancelled = false;
    const query = mentionMatch?.query ?? '';
    const timer = setTimeout(() => {
      setWsMentionLoading(true);
      void searchWorkspaceFiles(skillWorkspaceId, query, { limit: 25 }).then(res => {
        if (cancelled) return;
        setWsMentionLoading(false);
        if (res.ok) {
          setWsMentionEntries(res.items);
          if (res.items.length > 0) {
            setKnownWorkspacePaths(prev => {
              let changed = false;
              for (const item of res.items) {
                if (!prev.has(item.path)) {
                  changed = true;
                  break;
                }
              }
              if (!changed) return prev;
              const next = new Set(prev);
              for (const item of res.items) next.add(item.path);
              return next;
            });
          }
        } else {
          setWsMentionEntries([]);
        }
      }).catch(() => {
        if (!cancelled) {
          setWsMentionLoading(false);
          setWsMentionEntries([]);
        }
      });
    }, query ? 90 : 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [mentionMenuOpen, skillWorkspaceId, mentionMatch?.query]);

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

  const referenceGate = useMemo(
    () => (draft
      ? inspectReferenceSourcesForSubmission(nodes, draft.sourceNodeIds, {
          edges,
          requestId: nodeId,
          workspaceId: skillWorkspaceId,
        })
      : { blocking: [], warnings: [], hasBlocking: false, hasWarnings: false }),
    [draft, nodes, edges, nodeId, skillWorkspaceId],
  );
  const localPreviewGateKey = useMemo(
    () => referenceGate.blocking
      .filter((issue) => issue.reason === 'local-preview')
      .map((issue) => issue.nodeId)
      .sort()
      .join(','),
    [referenceGate.blocking],
  );

  // When a bound workspace already exists and wired local-preview copies are still pending flush,
  // trigger automatic sync once per (project, workspace, pendingSet) so Send unblocks seamlessly.
  useEffect(() => {
    if (!eligible || readOnly || !projectId || !skillWorkspaceId || !localPreviewGateKey) return undefined;
    const attemptKey = `${projectId}:${skillWorkspaceId}:${localPreviewGateKey}`;
    if (autoSyncAttemptedRef.current.has(attemptKey)) return undefined;
    autoSyncAttemptedRef.current.add(attemptKey);
    let cancelled = false;
    setSyncingLocalPreview(true);
    void flushPendingImportedCopiesForProject(projectId, skillWorkspaceId)
      .then((flushed) => {
        if (!cancelled && flushed.size > 0) {
          useWorkbench.getState().notify('success', `已将 ${flushed.size} 份导入副本同步至工作区，@path 已生效`);
          setError(null);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setSyncingLocalPreview(false);
      });
    return () => { cancelled = true; };
  }, [eligible, readOnly, projectId, skillWorkspaceId, localPreviewGateKey]);

  if (!node || !draft || !eligible || example?.completed || node.data.canvasExecution || node.data.researchDelivery) return null;

  const text = rawDraftText;
  const draftInspection = projectId
    ? inspectCanvasDraft(draft, { projectId, requestId: nodeId, nodes, edges })
    : null;
  const upstreamStale = Boolean(draftInspection?.upstreamUpdated && draftInspection.blockingIssues.length === 0);
  const unmountedWorkspaceMentions = skillWorkspaceId && projectId && !readOnly
    ? extractMentionedWorkspacePaths(text, knownWorkspacePaths).filter(
      item => !findMountedWorkspacePathNode(nodes, item.path),
    )
    : [];
  const canSubmit = !locked && !waiting && text.trim().length > 0;
  const revertReason = !waiting && !dispatching ? draft.queueRevertReason : undefined;
  const canToggleContextPassMode = passModeState?.canSessionCarry ?? false;
  const effectivePassMode = passModeState?.effectivePassMode ?? null;
  const hasHistory = effectivePassMode === 'session-carry';
  const pendingRefIds = hasHistory && parentId
    ? draft.sourceNodeIds.filter(id => id !== parentId)
    : draft.sourceNodeIds;
  const nextSummary = summarizeMaterialContext({
    scope: 'next',
    sourceIds: pendingRefIds,
    nodes,
    hasHistory,
    ...(effectivePassMode ? { contextPassMode: effectivePassMode } : {}),
  });

  const staticCarryBlock: SessionCarryBlockedInfo | null =
    strategy.kind === 'blocked' && !(parentWaiting && strategy.reasonCode === 'parent-session-missing')
      ? {
          reasonCode: strategy.reasonCode,
          reason: strategy.reason,
          carryParentId: strategy.carryParentId,
          canFallbackToOutputCitation: true,
        }
      : null;
  const activeCarryBlock: SessionCarryBlockedInfo | null = staticCarryBlock
    ?? (effectivePassMode === 'session-carry' ? runtimeCarryBlock : null);
  const parentTokenCount = parent?.data.tokenCount ?? 0;
  const parentSmartZoneOver = Boolean(
    effectivePassMode === 'session-carry'
    && !activeCarryBlock
    && computeSmartZoneStatus(parentTokenCount) === 'over',
  );

  const strategyLabel = strategy.kind === 'continue'
    ? (strategy.extraSourceIds.length > 0
      ? `会话延续 · 续接主线会话（增量注入 ${strategy.extraSourceIds.length} 项附加来源）`
      : '会话延续 · 续接主线会话')
    : strategy.kind === 'fork'
      ? (strategy.extraSourceIds.length > 0
        ? `会话延续 · 原生分叉父会话（增量注入 ${strategy.extraSourceIds.length} 项附加来源）`
        : '会话延续 · 原生分叉父会话')
      : strategy.kind === 'blocked'
        ? (parentWaiting && strategy.reasonCode === 'parent-session-missing'
          ? '会话延续 · 等待父轮完成后续接'
          : `会话延续已阻断 · ${strategy.reasonCode === 'preset-mismatch' ? '执行模式不兼容' : '父会话不可延续'}`)
        : sourceNodeIds.length > 0
          ? `输出引用 · 仅带入 ${sourceNodeIds.length} 项单节点输出（不继承祖先会话）`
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

  const runSubmit = async (forceOutputCitation: boolean) => {
    if (!canSubmit || flight.current) return;
    flight.current = true;
    setBusy(true);
    setError(null);
    try {
      const effectiveQuickTaskId = reconcilePendingQuickTask(
        pendingQuickTaskId,
        text,
        activePreset,
        activeQuickTasks,
      );
      const result = await executeDraftSubmitWithGates({
        nodeId,
        text,
        preset: activePreset,
        model: activeModel,
        quickTaskId: effectiveQuickTaskId,
        workspaceSignals,
        effectiveWorkspaceId: skillWorkspaceId || useWorkbench.getState().phytoryWorkspaceId || undefined,
        referenceGate,
        forceOutputCitation,
      });
      if (result.status === 'blocked-slash' || result.status === 'blocked-reference') {
        setError(result.error ?? null);
        return;
      }
      if (result.status === 'dispatched' && result.submitResult?.status === 'version-error') {
        setLiveVersionError(result.submitResult.error);
      } else if (result.status === 'dispatched') {
        clearPendingQuickTaskForDraft(nodeId);
        setLiveVersionError(null);
      }
    } catch (caught) {
      if (caught instanceof SessionCarryBlockedError && !forceOutputCitation) {
        setError(null);
      } else {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    } finally {
      flight.current = false;
      setBusy(false);
    }
  };

  const submit = async () => runSubmit(false);

  const fallbackToOutputCitationAndSend = async () => runSubmit(true);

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
    clearPendingQuickTaskForDraft(nodeId);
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

  const handleSelectDraftPreset = (nextPresetId: string) => {
    if (wireLocked) return;
    const nextOverride = nextPresetId === agentPreset ? undefined : nextPresetId;
    useWorkbench.getState().updateNodeData(nodeId, { dshPreset: nextOverride }, false);
    if (isBuiltinPresetId(nextPresetId)) {
      clearPendingQuickTaskForDraft(nodeId);
    }
  };

  const handlePickDraftQuickTask = (task: DomainQuickTaskDef) => {
    if (locked) return;
    action(() => editResearchCanvasDraft(nodeId, task.displayPrompt));
    setPendingQuickTaskForDraft(nodeId, task.id);
    setCursorPos(task.displayPrompt.length);
    setDismissedSlashStart(null);
    setDismissedMentionStart(null);
    requestAnimationFrame(() => {
      if (input.current) focusDraftTextareaAtEnd(input.current);
    });
  };

  const selectMentionOption = (option: MentionAutocompleteOption) => {
    if (!mentionMatch) return;
    const { nextText, nextCursor } = applyMentionSelection(text, mentionMatch, option.insertText);
    action(() => editResearchCanvasDraft(nodeId, nextText));
    if (option.source === 'canvas' && !wireLocked) {
      try { addBranchReference(nodeId, option.nodeId); } catch { /* text mention still inserted cleanly */ }
    } else if (option.source === 'workspace') {
      setKnownWorkspacePaths(prev => (prev.has(option.path) ? prev : new Set([...prev, option.path])));
    }
    setCursorPos(nextCursor);
    setActiveMentionIndex(0);
    setDismissedMentionStart(null);
    requestAnimationFrame(() => {
      const el = input.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const handlePinWorkspacePath = async (target: { path: string; kind: 'file' | 'directory'; size?: number; name?: string }) => {
    if (!projectId || !skillWorkspaceId || readOnly || pinningPath) return;
    setPinningPath(target.path);
    try {
      const anchor = {
        x: Math.round(node.position.x + (node.width ?? 420) + 48),
        y: Math.round(node.position.y),
      };
      const res = await pinWorkspaceMentionToCanvas(projectId, skillWorkspaceId, target, anchor);
      const wb = useWorkbench.getState();
      if (res.status === 'mounted') {
        wb.notify('success', `已固定为画布资料卡：@${target.path}`);
      } else if (res.status === 'already-mounted') {
        wb.notify('info', `画布上已有此引用资料卡：@${target.path}`);
      } else {
        wb.notify('error', `未能固定引用资料卡：@${target.path}`);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setPinningPath(null);
    }
  };

  const handleRecheckMissingNode = async (targetNodeId: string) => {
    if (readOnly || !projectId || !skillWorkspaceId || recheckingNodeId) return;
    setRecheckingNodeId(targetNodeId);
    try {
      const res = await probeWorkspaceReferencePaths(projectId, skillWorkspaceId, {
        targetNodeIds: [targetNodeId],
        includeHash: true,
      });
      const wb = useWorkbench.getState();
      if (res.ok && res.restoredNodeIds.includes(targetNodeId)) {
        wb.notify('success', '原路径已恢复可用，可继续发送');
        setError(null);
      } else {
        wb.notify('info', '原路径仍不可用，请点击「重新定位路径」选择新位置');
      }
    } finally {
      setRecheckingNodeId(null);
    }
  };

  const handleSyncLocalPreviewCopies = async () => {
    if (readOnly || !projectId || !skillWorkspaceId || syncingLocalPreview) return;
    setSyncingLocalPreview(true);
    setError(null);
    try {
      const flushed = await flushPendingImportedCopiesForProject(projectId, skillWorkspaceId);
      const wb = useWorkbench.getState();
      if (flushed.size > 0) {
        wb.notify('success', `已将 ${flushed.size} 份导入副本同步至工作区，@path 已生效`);
      } else {
        wb.notify('info', '未能找到可同步的本地副本，可重新导入文件或移除此引用');
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setSyncingLocalPreview(false);
    }
  };

  const activeListboxId = slashMenuOpen ? slashMenuId : mentionMenuOpen ? mentionMenuId : undefined;
  const activeOptionId = slashMenuOpen && safeActiveSkillIndex >= 0
    ? `${slashMenuId}-opt-${safeActiveSkillIndex}`
    : mentionMenuOpen && safeActiveMentionIndex >= 0
      ? `${mentionMenuId}-opt-${safeActiveMentionIndex}`
      : undefined;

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
          aria-expanded={slashMenuOpen || mentionMenuOpen}
          aria-controls={activeListboxId}
          aria-activedescendant={activeOptionId}
          aria-describedby={referenceGate.hasBlocking ? gateBannerId : undefined}
          rows={3}
          value={text}
          disabled={locked}
          maxLength={24000}
          placeholder="输入问题，输入 / 调用禾络与本地技能（/ask-phytory）或 @ 引用资料（Enter 发送，Shift+Enter 换行）"
          onChange={event => {
            const nextVal = event.target.value;
            const nextPos = event.target.selectionStart ?? nextVal.length;
            setCursorPos(nextPos);
            setDismissedSlashStart(null);
            setDismissedMentionStart(null);
            setActiveSkillIndex(0);
            setActiveMentionIndex(0);
            const nextPending = reconcilePendingQuickTask(
              pendingQuickTaskId,
              nextVal,
              activePreset,
              activeQuickTasks,
            );
            if (nextPending !== pendingQuickTaskId) {
              setPendingQuickTaskForDraft(nodeId, nextPending);
            }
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
                  if (activeSkill.datasetReady !== false && activeSkill.disabled !== true) {
                    selectSlashSkill(activeSkill.name);
                  }
                  return;
                } else if (event.key === 'Tab') {
                  event.preventDefault();
                  return;
                }
              }
            }
            if (mentionMenuOpen && !isIme) {
              if (event.key === 'ArrowDown') {
                if (visibleMentionOptions.length > 0) {
                  event.preventDefault();
                  setActiveMentionIndex(current => (current + 1) % visibleMentionOptions.length);
                }
                return;
              }
              if (event.key === 'ArrowUp') {
                if (visibleMentionOptions.length > 0) {
                  event.preventDefault();
                  setActiveMentionIndex(current => (current - 1 + visibleMentionOptions.length) % visibleMentionOptions.length);
                }
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                if (mentionMatch) setDismissedMentionStart(mentionMatch.start);
                return;
              }
              if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
                const activeOption = safeActiveMentionIndex >= 0 ? visibleMentionOptions[safeActiveMentionIndex] : undefined;
                if (activeOption) {
                  event.preventDefault();
                  selectMentionOption(activeOption);
                  return;
                }
                if (event.key === 'Tab') {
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
          id={slashMenuId}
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
                  id={`${slashMenuId}-opt-${idx}`}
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
                const isDatasetUnready = skill.datasetReady === false || skill.disabled === true;
                const missingSlots = skill.missingDatasetSlots?.join('、') ?? '';
                if (isDatasetUnready) {
                  return (
                    <div
                      key={skill.name}
                      className="wb-skill-option-row is-unready"
                      data-slash-unready-row={skill.name}
                    >
                      <button
                        id={`${slashMenuId}-opt-${optionIndex}`}
                        type="button"
                        role="option"
                        aria-selected={safeActiveSkillIndex === optionIndex}
                        aria-disabled="true"
                        disabled
                        className={`wb-skill-option${safeActiveSkillIndex === optionIndex ? ' is-active' : ''} is-disabled`}
                        data-slash-option={skill.name}
                        data-slash-role="research-action"
                        data-slash-policy={skill.invocationPolicy ?? 'user-only'}
                        data-slash-dataset-ready="false"
                        data-skill-unready="true"
                        title={`需先在设置页完成数据集绑定（缺失槽位：${missingSlots || '未绑定'}）`}
                      >
                        <code>/{skill.name}</code>
                        <span title={skill.description}>
                          未就绪 · 请前往设置页绑定数据集{missingSlots ? `（${missingSlots}）` : ''}
                        </span>
                        <small className="wb-skill-policy-tag is-unready">需绑定数据</small>
                      </button>
                      <button
                        type="button"
                        className="wb-slash-bind-btn"
                        data-slash-open-settings={skill.name}
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => useWorkbench.getState().setRoute('aux')}
                      >
                        数据集绑定
                      </button>
                    </div>
                  );
                }
                return (
                  <button
                    key={skill.name}
                    id={`${slashMenuId}-opt-${optionIndex}`}
                    type="button"
                    role="option"
                    aria-selected={safeActiveSkillIndex === optionIndex}
                    className={`wb-skill-option${safeActiveSkillIndex === optionIndex ? ' is-active' : ''}`}
                    data-slash-option={skill.name}
                    data-slash-role="research-action"
                    data-slash-policy={skill.invocationPolicy ?? 'user-only'}
                    data-slash-dataset-ready="true"
                    title={skill.description}
                    onMouseDown={event => event.preventDefault()}
                    onMouseEnter={() => setActiveSkillIndex(optionIndex)}
                    onClick={() => selectSlashSkill(skill.name)}
                  >
                    <code>/{skill.name}</code>
                    <span title={skill.description}>
                      {skill.description || skill.titleZh || '科研专项技能'}
                    </span>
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
                    id={`${slashMenuId}-opt-${optionIndex}`}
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
                  <span>本地技能目录暂不可用（请重启应用或绑定工作区；仍可直接输入 /lit-review 等禾络技能命令发送）</span>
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

      {mentionMenuOpen ? (
        <div
          id={mentionMenuId}
          className="wb-mention-menu nodrag nopan"
          role="listbox"
          aria-label="选择画布引用资料或工作区文件"
          data-mention-menu={nodeId}
        >
          {canvasMentionOptions.length > 0 ? (
            <div className="wb-skill-group" data-mention-group="canvas">
              <div className="wb-skill-group-head">画布已有节点（{canvasMentionOptions.length}）</div>
              {canvasMentionOptions.map((item, idx) => (
                <div className="wb-mention-row" key={`canvas:${item.nodeId}`}>
                  <button
                    id={`${mentionMenuId}-opt-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={safeActiveMentionIndex === idx}
                    className={`wb-mention-option${safeActiveMentionIndex === idx ? ' is-active' : ''}`}
                    data-mention-option-canvas={item.nodeId}
                    onMouseDown={event => event.preventDefault()}
                    onMouseEnter={() => setActiveMentionIndex(idx)}
                    onClick={() => selectMentionOption(item)}
                  >
                    <span
                      className={`wb-mention-kind-tag${item.status === 'missing' ? ' is-missing' : item.status === 'local-preview' ? ' is-local-preview' : ''}`}
                    >
                      {item.categoryLabel}
                    </span>
                    <span className="wb-mention-title" title={item.title}>{item.title}</span>
                    {item.subtitle ? (
                      <span className="wb-mention-sub" title={item.subtitle}>{item.subtitle}</span>
                    ) : null}
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          <div className="wb-skill-group" data-mention-group="workspace">
            <div className="wb-skill-group-head">
              工作区文件（插入纯 @path，不自动建卡）
              {skillWorkspaceId && workspaceMentionOptions.length > 0 ? `（${workspaceMentionOptions.length}）` : ''}
            </div>
            {!skillWorkspaceId ? (
              <div className="wb-skill-empty" data-mention-workspace-unbound="">
                <span>绑定本地工作区后，可在此直接检索并引用工作区文件</span>
              </div>
            ) : wsMentionLoading && workspaceMentionOptions.length === 0 ? (
              <div className="wb-skill-empty">正在检索工作区文件…</div>
            ) : workspaceMentionOptions.length > 0 ? (
              workspaceMentionOptions.map((item, wIdx) => {
                const optionIndex = canvasMentionOptions.length + wIdx;
                return (
                  <div className="wb-mention-row" key={`ws:${item.kind}:${item.path}`}>
                    <button
                      id={`${mentionMenuId}-opt-${optionIndex}`}
                      type="button"
                      role="option"
                      aria-selected={safeActiveMentionIndex === optionIndex}
                      className={`wb-mention-option${safeActiveMentionIndex === optionIndex ? ' is-active' : ''}`}
                      data-mention-option-workspace={item.path}
                      onMouseDown={event => event.preventDefault()}
                      onMouseEnter={() => setActiveMentionIndex(optionIndex)}
                      onClick={() => selectMentionOption(item)}
                    >
                      <span className="wb-mention-kind-tag">{item.kind === 'directory' ? '目录' : '文件'}</span>
                      <code className="wb-mention-title" title={item.path}>{item.path}</code>
                      {item.sizeLabel ? <span className="wb-mention-sub wb-tabular">{item.sizeLabel}</span> : null}
                    </button>
                    {item.mountedNodeId ? (
                      <span className="wb-mention-mounted-tag">已在画布</span>
                    ) : !readOnly && projectId ? (
                      <button
                        type="button"
                        className="wb-mention-pin-btn"
                        disabled={pinningPath === item.path}
                        data-mention-pin-card={item.path}
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => void handlePinWorkspacePath({
                          path: item.path,
                          kind: item.kind,
                          size: item.size,
                          name: item.name,
                        })}
                      >
                        {pinningPath === item.path ? '固定中…' : '固定为画布资料卡'}
                      </button>
                    ) : null}
                  </div>
                );
              })
            ) : (
              <div className="wb-skill-empty">
                {mentionMatch?.query ? `未匹配到工作区文件「${mentionMatch.query}」` : '当前工作区暂无可引用文件'}
              </div>
            )}
          </div>
        </div>
      ) : null}

      {unmountedWorkspaceMentions.length > 0 ? (
        <div
          className="wb-draft-unmounted-mentions"
          data-draft-unmounted-mentions={nodeId}
        >
          <span className="wb-draft-unmounted-label">已引用工作区路径（未建卡）：</span>
          {unmountedWorkspaceMentions.map(item => (
            <span key={item.path} className="wb-draft-unmounted-chip">
              <code title={item.path}>{item.rawMention}</code>
              <button
                type="button"
                className="wb-mention-pin-btn"
                disabled={pinningPath === item.path}
                data-inline-pin-mention={item.path}
                onClick={() => void handlePinWorkspacePath({
                  path: item.path,
                  kind: item.isDirectory ? 'directory' : 'file',
                })}
              >
                {pinningPath === item.path ? '固定中…' : '固定为画布资料卡'}
              </button>
            </span>
          ))}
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

      {referenceGate.hasBlocking ? (
        <div
          id={gateBannerId}
          className="wb-draft-ref-gate-banner"
          role="alert"
          data-draft-reference-gate={nodeId}
        >
          {referenceGate.blocking.map(issue => (
            <div key={`${issue.reason}:${issue.nodeId}`} className="wb-draft-ref-gate-item">
              <p className="wb-draft-ref-gate-msg">{issue.message}</p>
              <div className="wb-draft-ref-gate-actions">
                {issue.reason === 'local-preview' ? (
                  skillWorkspaceId && projectId ? (
                    <button
                      type="button"
                      className="wb-toolbar-btn wb-toolbar-btn--primary"
                      disabled={locked || syncingLocalPreview}
                      data-draft-gate-sync={issue.nodeId}
                      onClick={() => {
                        if (locked || syncingLocalPreview) return;
                        void handleSyncLocalPreviewCopies();
                      }}
                    >
                      {syncingLocalPreview ? '正在同步导入副本…' : '同步导入副本到工作区'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="wb-toolbar-btn wb-toolbar-btn--primary"
                      disabled={locked}
                      data-draft-gate-bind={issue.nodeId}
                      onClick={() => {
                        if (locked) return;
                        useWorkbench.getState().openWorkspaceInitPrompt({
                          mode: 'bind',
                          command: 'reference-source-bind',
                          reason: issue.message,
                          pendingText: text,
                          sourceNodeId: nodeId,
                        });
                      }}
                    >
                      绑定工作区
                    </button>
                  )
                ) : (
                  <>
                    <button
                      type="button"
                      className="wb-toolbar-btn wb-toolbar-btn--primary"
                      disabled={locked}
                      data-draft-gate-relocate={issue.nodeId}
                      onClick={() => {
                        if (locked) return;
                        useWorkbench.getState().openSourceRelocateDialog(issue.nodeId);
                      }}
                    >
                      重新定位路径
                    </button>
                    {skillWorkspaceId && projectId ? (
                      <button
                        type="button"
                        className="wb-toolbar-btn"
                        disabled={locked || recheckingNodeId === issue.nodeId}
                        data-draft-gate-recheck={issue.nodeId}
                        onClick={() => {
                          if (locked) return;
                          void handleRecheckMissingNode(issue.nodeId);
                        }}
                      >
                        {recheckingNodeId === issue.nodeId ? '检查中…' : '重新检查'}
                      </button>
                    ) : null}
                  </>
                )}
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  disabled={wireLocked}
                  data-draft-gate-remove={issue.nodeId}
                  onClick={() => {
                    if (wireLocked) return;
                    action(() => removeBranchReference(nodeId, issue.nodeId));
                  }}
                >
                  移除此引用后再发
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {referenceGate.hasWarnings ? (
        <div
          className="wb-draft-stale-warning"
          role="status"
          data-draft-stale-columns-warning={nodeId}
        >
          {referenceGate.warnings.map(warn => (
            <div key={warn.nodeId} className="wb-draft-stale-warning-item">
              <span>{warn.title}：{warn.summary}（不会静默按位移列号引用，可直接发送或重选列）</span>
              <button
                type="button"
                className="wb-toolbar-btn"
                data-draft-stale-open-reader={warn.nodeId}
                onClick={() => useWorkbench.getState().openSourceReader(warn.nodeId)}
              >
                打开阅读器重选列
              </button>
            </div>
          ))}
        </div>
      ) : null}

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
      {activeCarryBlock ? (
        <div
          id={carryBlockBannerId}
          className="wb-draft-carry-blocked"
          role="alert"
          data-session-carry-blocked={activeCarryBlock.reasonCode}
        >
          <p className="wb-draft-carry-blocked-msg">{activeCarryBlock.reason}</p>
          <div className="wb-draft-carry-blocked-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              disabled={wireLocked || !text.trim()}
              data-session-carry-fallback-send={nodeId}
              onClick={() => void fallbackToOutputCitationAndSend()}
            >
              改用「仅引输出」发送
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={wireLocked}
              data-session-carry-switch-only={nodeId}
              onClick={() => action(() => setDraftContextPassMode(nodeId, 'output-citation'))}
            >
              仅切为「仅引输出」
            </button>
          </div>
        </div>
      ) : null}

      {parentSmartZoneOver ? (
        <div
          className="wb-draft-smart-zone-advisory"
          role="status"
          data-smart-zone-carry-advisory="over"
        >
          <span>
            父会话已进入超区（约 {formatTokenCountCompact(parentTokenCount)} tokens），不会自动切断或压缩；建议切至「仅引输出」隔离历史，或使用 /handoff 交接续跑。
          </span>
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={wireLocked}
            data-smart-zone-switch-citation={nodeId}
            onClick={() => action(() => setDraftContextPassMode(nodeId, 'output-citation'))}
          >
            切至「仅引输出」
          </button>
        </div>
      ) : null}

      {(error || view?.error) ? <p role="alert" style={{ color: '#a62626', margin: '4px 0' }}>{error || view?.error}</p> : null}

      <div className="wb-dsh-capability-bar" data-dsh-capability-bar="">
        <DomainModePresetSelector
          scope="draft"
          value={activePreset}
          defaultPreset={agentPreset}
          presets={presets}
          domainModes={domainModes}
          locale={locale}
          disabled={wireLocked}
          compact
          openUp
          onSelect={handleSelectDraftPreset}
        />
        {activeDomainMode && activeQuickTasks.length > 0 ? (
          <DomainQuickTasksPopover
            scope="draft"
            modeName={activeDomainMode.name}
            capabilities={activeDomainMode.capabilities}
            quickTasks={activeQuickTasks}
            locale={locale}
            disabled={locked}
            compact
            openUp
            onSelectQuickTask={handlePickDraftQuickTask}
          />
        ) : null}
        {canToggleContextPassMode ? (
          <div
            className="wb-context-pass-toggle"
            role="group"
            aria-label="上下文传递模式"
            data-context-pass-group={nodeId}
          >
            <button
              type="button"
              className={`wb-context-pass-btn${effectivePassMode === 'session-carry' ? ' is-active is-carry' : ''}`}
              disabled={wireLocked}
              data-context-pass-toggle="session-carry"
              aria-pressed={effectivePassMode === 'session-carry'}
              title="延续父节点完整会话历史（额外资料与跨分支引用增量注入）"
              onClick={() => action(() => setDraftContextPassMode(nodeId, 'session-carry'))}
            >
              延续会话
            </button>
            <button
              type="button"
              className={`wb-context-pass-btn${effectivePassMode === 'output-citation' ? ' is-active is-citation' : ''}`}
              disabled={wireLocked}
              data-context-pass-toggle="output-citation"
              aria-pressed={effectivePassMode === 'output-citation'}
              title="新建隔离会话，仅引入父节点最终输出与产物指针，不继承祖先链"
              onClick={() => action(() => setDraftContextPassMode(nodeId, 'output-citation'))}
            >
              仅引输出
            </button>
          </div>
        ) : null}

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
            disabled={!canSubmit || referenceGate.hasBlocking || Boolean(staticCarryBlock)}
            aria-describedby={referenceGate.hasBlocking ? gateBannerId : activeCarryBlock ? carryBlockBannerId : undefined}
            data-branch-send={nodeId}
            data-queue-submit={anySourceWaiting ? nodeId : undefined}
            data-research-canvas-draft-send={example ? nodeId : undefined}
            onClick={() => void submit()}
          >
            {busy ? '发送中…' : anySourceWaiting ? '排队发送' : upstreamStale ? '同步最新上下文并发送' : '发送'}
          </button>
        )}
      </div>

      <div className="wb-dsh-strategy-hint" data-dsh-strategy-hint={strategy.kind}>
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

export interface DraftSubmitExecutionResult {
  status: 'blocked-slash' | 'blocked-workspace' | 'blocked-reference' | 'direct-wait-what' | 'direct-handoff' | 'dispatched';
  error?: string;
  submitResult?: SubmitInlineCanvasDraftResult;
}

/**
 * Unified pre-submit gate and dispatch handler shared by both standard Send and blocked-carry
 * Output Citation fallback (`forceOutputCitation: true`), enforcing identical slash-skill,
 * workspace binding/init, reference source, `/wait-what`, and `/handoff` gates (ADR-0011 × ADR-0012).
 */
export async function executeDraftSubmitWithGates(input: {
  nodeId: string;
  text: string;
  preset?: string;
  model?: string;
  quickTaskId?: string | null;
  workspaceSignals?: readonly string[];
  effectiveWorkspaceId?: string;
  referenceGate?: ReferenceSourceGateReport;
  forceOutputCitation?: boolean;
}): Promise<DraftSubmitExecutionResult> {
  const { nodeId, text, preset, model, quickTaskId, workspaceSignals, forceOutputCitation } = input;
  const invocationError = slashSkillInvocationError(text);
  if (invocationError) {
    return { status: 'blocked-slash', error: invocationError };
  }
  const wbState = useWorkbench.getState();
  const node = wbState.nodes.find((item) => item.id === nodeId);
  if (
    !wbState.ready
    || wbState.source !== 'project'
    || !wbState.projectId
    || wbState.readOnly
    || wbState.presentation
    || wbState.switchingProject
    || wbState.projectRecovery !== null
    || !node
    || node.data.archived
  ) {
    throw new Error('当前画布或节点不可编辑，无法执行发送');
  }
  const draft = node.data.questionDraft;
  const effectiveWsId = input.effectiveWorkspaceId
    ?? draft?.workspaceId
    ?? (wbState.projectId && draft ? inheritedCanvasWorkspace(wbState.projectId, draft.sourceNodeIds, wbState.nodes) : undefined)
    ?? (wbState.phytoryWorkspaceId || undefined);

  if (gateDraftSubmissionForWorkspace({
    text,
    nodeId,
    effectiveWorkspaceId: effectiveWsId,
  })) {
    return { status: 'blocked-workspace' };
  }

  const referenceGate = input.referenceGate ?? (draft
    ? inspectReferenceSourcesForSubmission(wbState.nodes, draft.sourceNodeIds, {
        edges: wbState.edges,
        requestId: nodeId,
        workspaceId: effectiveWsId,
      })
    : { blocking: [], warnings: [], hasBlocking: false, hasWarnings: false });

  if (referenceGate.hasBlocking) {
    const localPreviewIssue = referenceGate.blocking.find(issue => issue.reason === 'local-preview');
    if (localPreviewIssue && !effectiveWsId) {
      wbState.openWorkspaceInitPrompt({
        mode: 'bind',
        command: 'reference-source-bind',
        reason: localPreviewIssue.message,
        pendingText: text,
        sourceNodeId: nodeId,
      });
    }
    return {
      status: 'blocked-reference',
      error: referenceGate.blocking.map(issue => issue.message).join(' '),
    };
  }

  const directCmd = detectDirectHandoffOrWaitWhatCommand(text);

  // Zero-side-effect `/wait-what`: explain in-place on parent/current node with zero disk writes & zero new nodes.
  if (directCmd?.command === 'wait-what') {
    const parentId = draft?.branchParentNodeId ?? draft?.sourceNodeIds[0] ?? null;
    const targetNode = (parentId ? wbState.nodes.find((n) => n.id === parentId) : null)
      ?? wbState.nodes.find((n) => n.id === nodeId);
    const contextText = targetNode
      ? `${targetNode.data.question ?? ''}\n${targetNode.data.response ?? ''}`.trim()
      : text;
    const result = await requestWaitWhat({
      workspaceId: effectiveWsId ?? null,
      query: directCmd.arg || targetNode?.data.question || contextText.slice(0, 120),
      contextText,
    });
    const latestWb = useWorkbench.getState();
    const latestNode = latestWb.nodes.find((n) => n.id === nodeId);
    const latestTarget = parentId ? latestWb.nodes.find((n) => n.id === parentId) : latestNode;
    if (
      !latestWb.ready
      || latestWb.source !== 'project'
      || latestWb.projectId !== wbState.projectId
      || latestWb.readOnly
      || latestWb.presentation
      || latestWb.switchingProject
      || latestWb.projectRecovery !== null
      || !latestNode
      || latestNode.data.archived
      || latestTarget?.data.archived
    ) {
      throw new Error('当前画布或节点不可编辑，未写入结果');
    }
    if (parentId && latestTarget && latestTarget.id === parentId) {
      latestWb.updateNodeData(parentId, { waitWhatResult: result }, false);
      latestWb.deleteNodes([nodeId]);
    } else {
      latestWb.updateNodeData(nodeId, { waitWhatResult: result }, false);
    }
    latestWb.notify('success', '已在原会话生成白话解释（未新建节点，未写入 .phytory/）。');
    return { status: 'direct-wait-what' };
  }

  // `/handoff`: requires bound & initialized workspace (`.phytory/runtime/handoffs/`).
  if (directCmd?.command === 'handoff') {
    const parentId = draft?.branchParentNodeId ?? draft?.sourceNodeIds[0] ?? null;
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
    const latestWb = useWorkbench.getState();
    const latestNode = latestWb.nodes.find((n) => n.id === nodeId);
    const latestTarget = parentId ? latestWb.nodes.find((n) => n.id === parentId) : latestNode;
    if (
      !latestWb.ready
      || latestWb.source !== 'project'
      || latestWb.projectId !== wbState.projectId
      || latestWb.readOnly
      || latestWb.presentation
      || latestWb.switchingProject
      || latestWb.projectRecovery !== null
      || !latestNode
      || latestNode.data.archived
      || latestTarget?.data.archived
    ) {
      throw new Error('当前画布或节点不可编辑，未写入交接包');
    }
    if (parentId && latestTarget && latestTarget.id === parentId) {
      latestWb.updateNodeData(parentId, { handoffPacket: created.packet, handoffMarkdown: created.markdown }, false);
      latestWb.deleteNodes([nodeId]);
    } else {
      latestWb.updateNodeData(nodeId, { handoffPacket: created.packet, handoffMarkdown: created.markdown }, false);
    }
    latestWb.notify('success', `已生成脱敏便携交接包（${created.relativePath ?? created.exportPath}）。`);
    return { status: 'direct-handoff' };
  }

  if (forceOutputCitation) {
    setDraftContextPassMode(nodeId, 'output-citation');
  }

  const submitResult = await submitInlineCanvasDraft(nodeId, {
    text,
    preset,
    model,
    ...(quickTaskId ? { quickTaskId } : {}),
    ...(workspaceSignals?.length ? { workspaceSignals } : {}),
  });
  return { status: 'dispatched', submitResult };
}
