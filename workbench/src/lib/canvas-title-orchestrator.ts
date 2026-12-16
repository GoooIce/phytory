/**
 * Auto-Naming Lifecycle Orchestrator (ADR-0013, Spec #126, Ticket #130).
 *
 * Deep module coordinating:
 *   1. Thought Node lifecycle:
 *      - Zero-latency deterministic fallback (`titleSource: 'fallback'`) on send/active.
 *      - Single async `POST /api/workbench/titles/node` ONLY on `completed` transition
 *        (never on `error` / `cancelled`, never on pre-existing historical nodes).
 *      - Comparative Replay (`replayOf`) baseline title + sibling title forwarding.
 *      - Pre-write race guard (`stale_result`) against live store state.
 *   2. Canvas Title lifecycle:
 *      - Zero historical backfill when loading/switching canvases.
 *      - First naming on first newly completed substantive Thought Node or core Work Item
 *        (forwarding `importedSessionTitle` weak clue when initialized from an external dsh session).
 *      - Threshold anti-thrashing re-evaluation (>= 3 new substantive completed nodes OR
 *        new independent root branch / free frame / promoted core work item; skips confirmation/greeting turns).
 *      - Same-workspace deduplication (`workspaceName` + `conflictingTitles`).
 *      - `keep` preserves title & updates persisted `titleAutoState`; `rename` runs full
 *        pre-write race guard against live store + persisted catalog before committing.
 *   3. Manual actions registered via `registerTitleActionHandlers`:
 *      - `regenerateCanvasTitle(projectId)`
 *      - `regenerateNodeTitle(nodeId)`
 *      - `suggestFrameTitle(frameId)` (free Frames only; never touches `phytoryRegion`)
 */
import {
  DEFAULT_CANVAS_TITLE,
  detectTitleLanguage,
  isConfirmationOnlyTurn,
  type CanvasTitleAutoState,
  type TitleLanguage,
  type TitleSource,
} from '../../../packages/workbench-protocols/src/canvas-title-contract.mjs';
import {
  defaultCanvasTitleClient,
  type CanvasNodeSummaryItem,
  type CanvasTitleClient,
  type TitleModelOverride,
} from './canvas-title-client.ts';
import {
  isTruthProjectedNodeData,
  nodeDisplayTitle,
  nodeFinding,
  type ProjectMeta,
  type WorkbenchNode,
} from './model.ts';
import {
  isPhytoryRegionFrame,
  isPinnedArtifactNode,
  isWorkItemProjectionNode,
} from './phytory-projection.ts';
import {
  buildDeterministicCanvasTitleFallback,
  buildDeterministicFrameTitleSuggestion,
  buildDeterministicNodeTitleFallback,
  collectContainedFrameNodeTitles,
  resolveThoughtNodeSemanticTitle,
} from './title-actions.ts';
import { parseAutoTitleModelOverride } from './settings.ts';
import {
  consumeImportedSessionTitleForProject,
  peekImportedSessionTitleForProject,
} from './session-copies.ts';
import {
  listPersistedProjects,
  loadProjectById,
  type LoadedGraph,
} from './graph-storage.ts';
import {
  inheritedCanvasWorkspace,
  readHostWorkspacesState,
  resolveCanvasWorkspaceBinding,
} from './canvas-workspace-selection.ts';
import { canWriteGraph } from './canvas-graph-transaction.ts';
import { defaultMaterialsHost } from './host-bridge.ts';
import { useWorkbench, type WorkbenchState } from '../store.ts';

export const CANVAS_RE_EVAL_NODE_THRESHOLD = 3;

const GREETING_ONLY_SET = new Set([
  '你好', '您好', '哈喽', '嗨', '在吗', '在么', '早上好', '下午好', '晚上好', '早安', '晚安',
  'hi', 'hello', 'hey', 'hola', 'yo', 'good morning', 'good afternoon', 'good evening',
]);

export interface WorkspaceContextInfo {
  workspaceId?: string;
  workspaceName?: string;
}

export interface CanvasTitleOrchestratorDeps {
  client?: CanvasTitleClient;
  store?: typeof useWorkbench;
  listProjects?: () => Promise<ProjectMeta[]>;
  loadProject?: (projectId: string) => Promise<LoadedGraph>;
  resolveWorkspaceContext?: (projectId: string, nodes: readonly WorkbenchNode[], state: WorkbenchState) => WorkspaceContextInfo;
  resolveProjectWorkspaceId?: (projectId: string) => string | undefined;
  now?: () => Date;
}

export interface CanvasTitleOrchestrator {
  start: () => void;
  stop: () => void;
  waitForIdle: () => Promise<void>;
  regenerateCanvasTitle: (projectId: string) => Promise<boolean>;
  regenerateNodeTitle: (nodeId: string) => Promise<boolean>;
  suggestFrameTitle: (frameId: string) => Promise<boolean>;
}

interface KnownNodeSnapshot {
  kind: WorkbenchNode['data']['kind'];
  question: string;
  response: string;
  dshTurnState?: WorkbenchNode['data']['dshTurnState'];
  researchDelivery?: WorkbenchNode['data']['researchDelivery'];
  researchPending?: boolean;
  canvasAnswerLive?: boolean;
  displayTitle?: string;
  titleSource?: TitleSource;
  titleLocked?: boolean;
  archived: boolean;
  isRoot: boolean;
  isCoreWorkItem: boolean;
  isFreeFrame: boolean;
  isSubstantiveCompletedThought: boolean;
}

interface ProjectTrackingState {
  projectId: string;
  nodes: Map<string, KnownNodeSnapshot>;
  newSubstantiveCompletedNodeIds: Set<string>;
  newRootBranchIds: Set<string>;
  newFreeFrameIds: Set<string>;
  newCoreWorkItemIds: Set<string>;
  confirmationSkips: number;
  lastEvaluatedFingerprint: string;
  evaluatedNodeCount: number;
}

function isGreetingOnlyText(raw: string): boolean {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!?,。！？，、~～…;；]+$/g, '')
    .trim();
  if (!normalized) return true;
  return GREETING_ONLY_SET.has(normalized);
}

export function isNonSubstantiveTurnText(raw: string): boolean {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return true;
  return isConfirmationOnlyTurn(trimmed) || isGreetingOnlyText(trimmed);
}

function isTitleLockedByPolicy(titleLocked: boolean | undefined, titleSource: TitleSource | undefined): boolean {
  if (titleLocked === true) return true;
  if (titleLocked === false) return false;
  return titleSource === 'user';
}

function isEligibleThoughtNode(node: WorkbenchNode): boolean {
  return (
    node.data.kind === 'thought'
    && !node.data.archived
    && !isTruthProjectedNodeData(node.data)
    && !isWorkItemProjectionNode(node)
    && !isPinnedArtifactNode(node)
    && node.data.canvasResearchView === undefined
  );
}

function isNodeCompletedThought(node: WorkbenchNode): boolean {
  if (!isEligibleThoughtNode(node)) return false;
  if (node.data.dshTurnState === 'completed') return true;
  if (node.data.dshTurnState !== undefined) return false;
  return (
    node.data.response.trim() !== ''
    && node.data.canvasAnswerLive !== true
    && node.data.researchPending !== true
  );
}

function isSubstantiveCompletedThought(node: WorkbenchNode): boolean {
  if (!isNodeCompletedThought(node)) return false;
  const text = node.data.question.trim() || nodeDisplayTitle(node.data) || '';
  return text !== '' && !isNonSubstantiveTurnText(text);
}

function isCoreWorkItemNode(node: WorkbenchNode): boolean {
  if (node.data.archived) return false;
  if (node.data.workItemProjection?.item || node.data.workItemId) return true;
  if (isPhytoryRegionFrame(node)) return true;
  return false;
}

function isFreeFrameNode(node: WorkbenchNode): boolean {
  return node.data.kind === 'frame' && !node.data.archived && !isPhytoryRegionFrame(node);
}

function isNodeSendingOrActive(node: WorkbenchNode): boolean {
  if (!isEligibleThoughtNode(node)) return false;
  return (
    node.data.dshTurnState === 'running'
    || node.data.dshTurnState === 'waiting'
    || node.data.researchDelivery === 'sent'
  );
}

function snapshotOfNode(node: WorkbenchNode): KnownNodeSnapshot {
  return {
    kind: node.data.kind,
    question: node.data.question,
    response: node.data.response,
    dshTurnState: node.data.dshTurnState,
    researchDelivery: node.data.researchDelivery,
    researchPending: node.data.researchPending,
    canvasAnswerLive: node.data.canvasAnswerLive,
    displayTitle: nodeDisplayTitle(node.data) ?? undefined,
    titleSource: node.data.titleSource,
    titleLocked: node.data.titleLocked,
    archived: node.data.archived === true,
    isRoot: node.data.isRoot === true,
    isCoreWorkItem: isCoreWorkItemNode(node),
    isFreeFrame: isFreeFrameNode(node),
    isSubstantiveCompletedThought: isSubstantiveCompletedThought(node),
  };
}

function buildRedundantPrefixes(canvasTitle: string | null | undefined): string[] {
  const trimmed = typeof canvasTitle === 'string' ? canvasTitle.trim() : '';
  if (!trimmed || trimmed === DEFAULT_CANVAS_TITLE) return [];
  const parts = trimmed.split(/[｜|]/).map((segment) => segment.trim()).filter(Boolean);
  return [trimmed, ...parts];
}

function computeNodeContentFingerprint(node: WorkbenchNode): string {
  const q = node.data.question.trim();
  const r = node.data.response.trim();
  const rHead = r.slice(0, 160);
  const rTail = r.length > 160 ? r.slice(-80) : '';
  return `${q.length}:${q.slice(0, 120)}|${r.length}:${rHead}:${rTail}|${node.data.dshTurnState ?? ''}|${node.data.replayOf ?? ''}`;
}

function extractResponseExcerpt(node: WorkbenchNode): string {
  const parts: string[] = [];
  const summary = node.data.summary.trim();
  const response = node.data.response.trim();
  if (summary) parts.push(summary.slice(0, 400));
  if (response && (!summary || !response.startsWith(summary))) {
    parts.push(response.slice(0, 1200));
  }
  return parts.join('\n').slice(0, 1600);
}

function extractEvidenceExcerpt(node: WorkbenchNode): string {
  const parts: string[] = [];
  const recordSummary = node.data.record?.summary?.trim();
  const evidenceSummary = node.data.evidenceSummary.trim();
  const finding = node.data.evidence?.finding?.trim();
  if (recordSummary) parts.push(recordSummary);
  else if (evidenceSummary) parts.push(evidenceSummary);
  else if (finding) parts.push(finding);

  const entries = node.data.toolReadReceipt?.entries;
  if (Array.isArray(entries) && entries.length > 0) {
    const receipts: string[] = [];
    for (const entry of entries) {
      if (entry.status !== 'ok') continue;
      if (entry.summary?.trim()) {
        receipts.push(entry.summary.trim().slice(0, 160));
      } else if (entry.path?.trim()) {
        const base = entry.path.trim().split('/').pop() ?? entry.path.trim();
        receipts.push(`${entry.tool}:${base}`);
      }
      if (receipts.length >= 4) break;
    }
    if (receipts.length > 0) parts.push(receipts.join('；'));
  }

  return parts.join('\n').slice(0, 1200);
}

function inferCanvasLanguageHint(
  nodes: readonly WorkbenchNode[],
  currentTitle?: string | null,
): TitleLanguage | undefined {
  const samples: string[] = [];
  for (const node of nodes) {
    if (node.data.archived) continue;
    if (isEligibleThoughtNode(node)) {
      const q = node.data.question.trim();
      if (q && !isNonSubstantiveTurnText(q)) samples.push(q);
    } else if (node.data.workItemProjection?.item.title) {
      samples.push(node.data.workItemProjection.item.title);
    }
  }
  const hasCustomTitle = typeof currentTitle === 'string' && currentTitle.trim() !== '' && currentTitle.trim() !== DEFAULT_CANVAS_TITLE;
  const previousLanguage = hasCustomTitle
    ? detectTitleLanguage([currentTitle.trim()], { fallback: 'zh' })
    : undefined;
  if (samples.length === 0) return previousLanguage;
  return detectTitleLanguage(samples.slice(-6), { previousLanguage, fallback: 'zh' });
}

function buildCanvasNodesSummary(nodes: readonly WorkbenchNode[]): CanvasNodeSummaryItem[] {
  const active = nodes.filter((node) => !node.data.archived);
  const scored: Array<{ node: WorkbenchNode; priority: number; index: number }> = [];

  for (let i = 0; i < active.length; i += 1) {
    const node = active[i];
    if (isWorkItemProjectionNode(node)) {
      const title = node.data.workItemProjection?.item.title?.trim() || node.data.question.trim();
      if (!title) continue;
      scored.push({ node, priority: 100, index: i });
      continue;
    }
    if (isPhytoryRegionFrame(node)) {
      const title = node.data.phytoryRegion?.title?.trim() || node.data.question.trim();
      if (!title) continue;
      scored.push({ node, priority: 95, index: i });
      continue;
    }
    if (isEligibleThoughtNode(node)) {
      const q = node.data.question.trim();
      const t = nodeDisplayTitle(node.data) ?? '';
      if (!q && !t) continue;
      if (q && isNonSubstantiveTurnText(q) && (!t || isNonSubstantiveTurnText(t))) continue;
      const completed = isNodeCompletedThought(node);
      const priority = (node.data.isRoot ? 80 : 50) + (completed ? 15 : 0) + (t ? 5 : 0);
      scored.push({ node, priority, index: i });
      continue;
    }
    if (isFreeFrameNode(node)) {
      const title = node.data.question.trim();
      if (title && title !== '未命名区域' && !isNonSubstantiveTurnText(title)) {
        scored.push({ node, priority: 40, index: i });
      }
    }
  }

  scored.sort((a, b) => (b.priority !== a.priority ? b.priority - a.priority : b.index - a.index));

  const summary: CanvasNodeSummaryItem[] = [];
  for (const { node } of scored.slice(0, 20)) {
    if (isWorkItemProjectionNode(node)) {
      const item = node.data.workItemProjection?.item;
      summary.push({
        title: item?.title?.trim() || node.data.question.trim(),
        ...(item?.body?.trim() ? { summary: item.body.trim().slice(0, 200) } : {}),
        kind: item?.kind ?? 'work-item',
        isWorkItem: true,
      });
      continue;
    }
    if (isPhytoryRegionFrame(node)) {
      summary.push({
        title: node.data.phytoryRegion?.title?.trim() || node.data.question.trim(),
        kind: node.data.phytoryRegion?.kind ?? 'region',
        isWorkItem: true,
      });
      continue;
    }
    if (isFreeFrameNode(node)) {
      summary.push({
        title: node.data.question.trim(),
        kind: 'frame',
      });
      continue;
    }
    const explicit = nodeDisplayTitle(node.data);
    const q = node.data.question.trim();
    const s = (node.data.summary.trim() || node.data.record?.summary?.trim() || node.data.response.trim().slice(0, 200));
    summary.push({
      ...(explicit ? { title: explicit } : {}),
      ...(q ? { question: q.slice(0, 220) } : {}),
      ...(s ? { summary: s.slice(0, 220) } : {}),
      kind: 'thought',
      ...(node.data.isRoot ? { isRoot: true } : {}),
    });
  }
  return summary;
}

function computeCanvasSummaryFingerprint(nodes: readonly WorkbenchNode[]): string {
  const parts: string[] = [];
  for (const node of nodes) {
    if (node.data.archived) continue;
    if (isSubstantiveCompletedThought(node)) {
      parts.push(`t:${node.id}:${node.data.isRoot ? 'r' : 'b'}:${node.data.question.trim().slice(0, 48)}`);
    } else if (isCoreWorkItemNode(node)) {
      const label = node.data.workItemProjection?.item.title ?? node.data.phytoryRegion?.title ?? node.data.question;
      parts.push(`w:${node.id}:${label.trim().slice(0, 48)}`);
    } else if (isFreeFrameNode(node)) {
      parts.push(`f:${node.id}:${node.data.question.trim().slice(0, 32)}`);
    }
  }
  parts.sort();
  return `${parts.length}|${parts.join(';')}`;
}

function defaultResolveWorkspaceContext(
  projectId: string,
  nodes: readonly WorkbenchNode[],
  state: WorkbenchState,
): WorkspaceContextInfo {
  const wsId = inheritedCanvasWorkspace(projectId, [], [...nodes]) ?? state.phytoryWorkspaceId ?? undefined;
  if (!wsId) return {};
  const wsState = typeof window !== 'undefined' ? readHostWorkspacesState(defaultMaterialsHost) : null;
  const workspaceName = wsState?.items.find((item) => item.workspaceId === wsId)?.title?.trim() || wsId;
  return { workspaceId: wsId, workspaceName };
}

function defaultResolveProjectWorkspaceId(projectId: string): string | undefined {
  return resolveCanvasWorkspaceBinding(projectId, [], []).workspaceId;
}

function collectSameWorkspaceConflictingTitles(
  projectId: string,
  projects: readonly ProjectMeta[],
  currentWorkspaceId: string | undefined,
  resolveProjectWorkspaceId: (pid: string) => string | undefined,
): string[] {
  const titles: string[] = [];
  const seen = new Set<string>();
  for (const entry of projects) {
    if (entry.id === projectId || entry.archived) continue;
    const candidateName = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!candidateName || candidateName === DEFAULT_CANVAS_TITLE) continue;
    const entryWsId = resolveProjectWorkspaceId(entry.id);
    if (currentWorkspaceId !== undefined) {
      if (entryWsId !== currentWorkspaceId) continue;
    } else if (entryWsId !== undefined) {
      continue;
    }
    const key = candidateName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    titles.push(candidateName);
  }
  return titles;
}

export function createCanvasTitleOrchestrator(deps: CanvasTitleOrchestratorDeps = {}): CanvasTitleOrchestrator {
  const client = deps.client ?? defaultCanvasTitleClient;
  const store = deps.store ?? useWorkbench;
  const listProjectsFn = deps.listProjects ?? listPersistedProjects;
  const loadProjectFn = deps.loadProject ?? loadProjectById;
  const resolveWorkspaceContext = deps.resolveWorkspaceContext ?? defaultResolveWorkspaceContext;
  const resolveProjectWorkspaceId = deps.resolveProjectWorkspaceId ?? defaultResolveProjectWorkspaceId;
  const nowFn = deps.now ?? (() => new Date());

  let started = false;
  let unsubscribeStore: (() => void) | null = null;
  let unregisterHandlers: (() => void) | null = null;
  let tracking: ProjectTrackingState | null = null;
  let applyingInternalFallback = false;

  const activePromises = new Set<Promise<unknown>>();
  const inFlightNodeKeys = new Set<string>();
  const completedNodeKeys = new Set<string>();
  const inFlightCanvasProjects = new Set<string>();

  function trackPromise<T>(promise: Promise<T>): Promise<T> {
    activePromises.add(promise);
    void promise.finally(() => {
      activePromises.delete(promise);
    });
    return promise;
  }

  function peekImportedTitle(projectId: string): string | undefined {
    const state = store.getState();
    return typeof state.peekImportedSessionTitle === 'function'
      ? state.peekImportedSessionTitle(projectId)
      : peekImportedSessionTitleForProject(projectId);
  }

  function consumeImportedTitle(projectId: string): string | undefined {
    const state = store.getState();
    return typeof state.consumeImportedSessionTitle === 'function'
      ? state.consumeImportedSessionTitle(projectId)
      : consumeImportedSessionTitleForProject(projectId);
  }

  function resolveModelOverride(state: WorkbenchState): TitleModelOverride | null {
    return parseAutoTitleModelOverride(state.autoTitleModel);
  }

  function captureProjectBaseline(state: WorkbenchState): ProjectTrackingState {
    const projectId = state.projectId as string;
    const nodesMap = new Map<string, KnownNodeSnapshot>();
    let substantiveCount = 0;
    for (const node of state.nodes) {
      const snap = snapshotOfNode(node);
      nodesMap.set(node.id, snap);
      if (snap.isSubstantiveCompletedThought) substantiveCount += 1;
    }
    const meta = state.projects.find((p) => p.id === projectId);
    const persistedEvaluatedCount = meta?.titleAutoState?.evaluatedNodeCount ?? 0;
    const persistedFingerprint = meta?.titleAutoState?.lastFingerprint ?? '';
    return {
      projectId,
      nodes: nodesMap,
      newSubstantiveCompletedNodeIds: new Set<string>(),
      newRootBranchIds: new Set<string>(),
      newFreeFrameIds: new Set<string>(),
      newCoreWorkItemIds: new Set<string>(),
      confirmationSkips: meta?.titleAutoState?.confirmationSkips ?? 0,
      lastEvaluatedFingerprint: persistedFingerprint || computeCanvasSummaryFingerprint(state.nodes),
      evaluatedNodeCount: Math.max(persistedEvaluatedCount, substantiveCount),
    };
  }

  function buildNodePayload(
    node: WorkbenchNode,
    state: WorkbenchState,
    options: { ignoreLock?: boolean } = {},
  ) {
    const canvasTitle = state.projectName && state.projectName !== DEFAULT_CANVAS_TITLE
      ? state.projectName
      : undefined;
    let replayBaseTitle: string | undefined;
    let existingSiblingTitles: string[] | undefined;
    if (node.data.replayOf) {
      const baseNode = state.nodes.find((candidate) => candidate.id === node.data.replayOf);
      if (baseNode) {
        replayBaseTitle = resolveThoughtNodeSemanticTitle(baseNode.data).title;
      }
      const siblings = state.nodes
        .filter((candidate) => !candidate.data.archived && candidate.id !== node.id && candidate.data.replayOf === node.data.replayOf)
        .map((candidate) => resolveThoughtNodeSemanticTitle(candidate.data).title)
        .filter((title) => title.trim() !== '');
      if (siblings.length > 0) existingSiblingTitles = siblings;
    }
    const responseExcerpt = extractResponseExcerpt(node);
    const evidenceExcerpt = extractEvidenceExcerpt(node);
    const languageHint = inferCanvasLanguageHint(state.nodes, state.projectName);
    const modelOverride = resolveModelOverride(state);

    return {
      question: node.data.question.trim(),
      ...(responseExcerpt ? { responseExcerpt } : {}),
      ...(evidenceExcerpt ? { evidenceExcerpt } : {}),
      ...(canvasTitle ? { canvasTitle } : {}),
      ...(replayBaseTitle ? { replayBaseTitle } : {}),
      ...(existingSiblingTitles ? { existingSiblingTitles } : {}),
      ...(languageHint ? { languageHint } : {}),
      ...(options.ignoreLock ? { titleLocked: false } : {}),
      ...(modelOverride ? { modelOverride } : {}),
    };
  }

  async function dispatchAutoNodeTitle(projectId: string, nodeId: string): Promise<void> {
    const initial = store.getState();
    if (!canWriteGraph(initial, 'graph-edit', { requireReady: true, requireProject: true, expect: { projectId } }).ok || !initial.autoTitleEnabled) {
      return;
    }
    const target = initial.nodes.find((node) => node.id === nodeId);
    if (!target || !isEligibleThoughtNode(target)) return;
    if (isTitleLockedByPolicy(target.data.titleLocked, target.data.titleSource)) return;
    if (target.data.titleSource === 'auto') return;

    const preflightFingerprint = computeNodeContentFingerprint(target);
    const dedupeKey = `${projectId}::${nodeId}::${preflightFingerprint}`;
    if (inFlightNodeKeys.has(dedupeKey) || completedNodeKeys.has(dedupeKey)) return;

    const payload = buildNodePayload(target, initial);
    if (!payload.question && !payload.responseExcerpt && !payload.evidenceExcerpt) return;

    const preflightDisplayTitle = nodeDisplayTitle(target.data) ?? undefined;
    const preflightTitleSource = target.data.titleSource;

    inFlightNodeKeys.add(dedupeKey);
    try {
      const response = await client.requestNodeTitle(payload);
      completedNodeKeys.add(dedupeKey);
      if (!response || !response.ok) return;
      if (response.status !== 'renamed' || response.source !== 'auto') return;
      const nextTitle = response.title.trim();
      if (!nextTitle) return;

      // Pre-write race guard (stale_result): re-read live store state.
      const live = store.getState();
      if (!canWriteGraph(live, 'graph-edit', { requireReady: true, requireProject: true, expect: { projectId } }).ok || !live.autoTitleEnabled) return;
      const liveNode = live.nodes.find((node) => node.id === nodeId);
      if (!liveNode || !isEligibleThoughtNode(liveNode)) return;
      if (isTitleLockedByPolicy(liveNode.data.titleLocked, liveNode.data.titleSource)) return;
      if (preflightTitleSource !== 'user' && liveNode.data.titleSource === 'user') return;
      if ((nodeDisplayTitle(liveNode.data) ?? undefined) !== preflightDisplayTitle) return;
      if (computeNodeContentFingerprint(liveNode) !== preflightFingerprint) return;

      live.setNodeDisplayTitle(nodeId, nextTitle, { source: 'auto', locked: false, record: false });
      if (tracking && tracking.projectId === projectId) {
        const refreshed = store.getState().nodes.find((node) => node.id === nodeId);
        if (refreshed) tracking.nodes.set(nodeId, snapshotOfNode(refreshed));
      }
    } finally {
      inFlightNodeKeys.delete(dedupeKey);
    }
  }

  async function dispatchAutoCanvasTitle(
    projectId: string,
    mode: 'first' | 'reeval',
    capturedDeltas: {
      substantiveNodeIds: string[];
      rootBranchIds: string[];
      freeFrameIds: string[];
      coreWorkItemIds: string[];
      confirmationSkips: number;
    },
  ): Promise<void> {
    if (inFlightCanvasProjects.has(projectId)) return;

    const initial = store.getState();
    if (!canWriteGraph(initial, 'graph-edit', { requireReady: true, requireProject: true, expect: { projectId } }).ok) return;
    const initialMeta = initial.projects.find((p) => p.id === projectId);
    if (initialMeta?.archived) return;
    if (
      isTitleLockedByPolicy(initial.projectTitleLocked, initial.projectTitleSource ?? undefined)
      || isTitleLockedByPolicy(initialMeta?.titleLocked, initialMeta?.titleSource)
    ) {
      return;
    }

    const preflightCurrentTitle = (initialMeta?.name ?? initial.projectName ?? DEFAULT_CANVAS_TITLE).trim() || DEFAULT_CANVAS_TITLE;
    const preflightTitleSource = initialMeta?.titleSource ?? initial.projectTitleSource ?? undefined;
    const nodesSummary = buildCanvasNodesSummary(initial.nodes);
    if (nodesSummary.length === 0) return;

    const preflightFingerprint = computeCanvasSummaryFingerprint(initial.nodes);
    const totalSubstantiveCount = initial.nodes.filter(isSubstantiveCompletedThought).length;
    const { workspaceId, workspaceName } = resolveWorkspaceContext(projectId, initial.nodes, initial);

    // Master switch OFF: zero LLM requests, preserve deterministic fallback for unnamed canvas.
    if (!initial.autoTitleEnabled) {
      if (mode === 'first' && preflightCurrentTitle === DEFAULT_CANVAS_TITLE) {
        const fallbackTitle = buildDeterministicCanvasTitleFallback(initial.nodes, { workspaceName });
        if (fallbackTitle !== DEFAULT_CANVAS_TITLE) {
          const nextAutoState: CanvasTitleAutoState = {
            evaluatedNodeCount: totalSubstantiveCount,
            lastFingerprint: preflightFingerprint,
            evaluatedAt: nowFn().toISOString(),
            ...(capturedDeltas.confirmationSkips > 0 ? { confirmationSkips: capturedDeltas.confirmationSkips } : {}),
          };
          await initial.renameCanvas(projectId, fallbackTitle, {
            source: 'fallback',
            locked: false,
            titleAutoState: nextAutoState,
          });
          consumeImportedTitle(projectId);
          clearConsumedDeltas(projectId, capturedDeltas, preflightFingerprint, totalSubstantiveCount);
        }
      }
      return;
    }

    inFlightCanvasProjects.add(projectId);
    try {
      const persistedProjects = await listProjectsFn().catch(() => store.getState().projects);
      const conflictingTitles = collectSameWorkspaceConflictingTitles(
        projectId,
        persistedProjects,
        workspaceId,
        resolveProjectWorkspaceId,
      );
      const importedSessionTitle = mode === 'first'
        ? peekImportedTitle(projectId)
        : undefined;
      const languageHint = inferCanvasLanguageHint(initial.nodes, preflightCurrentTitle);
      const modelOverride = resolveModelOverride(initial);

      const response = await client.requestCanvasTitle({
        currentTitle: preflightCurrentTitle,
        nodesSummary,
        ...(workspaceName ? { workspaceName } : {}),
        ...(importedSessionTitle ? { importedSessionTitle } : {}),
        ...(conflictingTitles.length > 0 ? { conflictingTitles } : {}),
        ...(languageHint ? { languageHint } : {}),
        titleLocked: false,
        ...(modelOverride ? { modelOverride } : {}),
      });

      // Pre-write race guard (stale_result): verify against BOTH persisted catalog AND live store.
      const latestCatalog = await listProjectsFn().catch(() => store.getState().projects);
      const catalogEntry = latestCatalog.find((entry) => entry.id === projectId);
      if (!catalogEntry || catalogEntry.archived) return;
      if (isTitleLockedByPolicy(catalogEntry.titleLocked, catalogEntry.titleSource)) return;
      if (preflightTitleSource !== 'user' && catalogEntry.titleSource === 'user') return;
      const catalogTitle = (catalogEntry.name ?? DEFAULT_CANVAS_TITLE).trim() || DEFAULT_CANVAS_TITLE;
      if (catalogTitle !== preflightCurrentTitle) return;

      const live = store.getState();
      if (!live.autoTitleEnabled) return;
      if (live.source === 'project' && live.projectId === projectId) {
        if (!canWriteGraph(live, 'graph-edit', { requireReady: true, requireProject: true }).ok) return;
        if (isTitleLockedByPolicy(live.projectTitleLocked, live.projectTitleSource ?? undefined)) return;
        if (preflightTitleSource !== 'user' && live.projectTitleSource === 'user') return;
        const liveTitle = (live.projectName ?? DEFAULT_CANVAS_TITLE).trim() || DEFAULT_CANVAS_TITLE;
        if (liveTitle !== preflightCurrentTitle) return;
      }

      const nextAutoState: CanvasTitleAutoState = {
        evaluatedNodeCount: totalSubstantiveCount,
        lastFingerprint: preflightFingerprint,
        evaluatedAt: nowFn().toISOString(),
        ...(capturedDeltas.confirmationSkips > 0 ? { confirmationSkips: capturedDeltas.confirmationSkips } : {}),
      };

      // Offline / network failure degradation: apply deterministic fallback only if still unnamed.
      if (!response || !response.ok) {
        if (mode === 'first' && preflightCurrentTitle === DEFAULT_CANVAS_TITLE) {
          const fallbackTitle = buildDeterministicCanvasTitleFallback(initial.nodes, { workspaceName });
          if (fallbackTitle !== DEFAULT_CANVAS_TITLE && !conflictingTitles.some((t) => t.toLowerCase() === fallbackTitle.toLowerCase())) {
            await live.renameCanvas(projectId, fallbackTitle, {
              source: 'fallback',
              locked: false,
              titleAutoState: nextAutoState,
            });
            consumeImportedTitle(projectId);
            clearConsumedDeltas(projectId, capturedDeltas, preflightFingerprint, totalSubstantiveCount);
          }
        }
        return;
      }

      if (response.status === 'locked') return;

      if (response.action === 'keep') {
        await live.setCanvasTitleMetadata(projectId, { titleAutoState: nextAutoState });
        clearConsumedDeltas(projectId, capturedDeltas, preflightFingerprint, totalSubstantiveCount);
        return;
      }

      const nextTitle = response.title.trim();
      if (!nextTitle || nextTitle === DEFAULT_CANVAS_TITLE) return;

      // Never overwrite an already-named canvas with a fallback title.
      if (response.source === 'fallback' && preflightCurrentTitle !== DEFAULT_CANVAS_TITLE) {
        await live.setCanvasTitleMetadata(projectId, { titleAutoState: nextAutoState });
        clearConsumedDeltas(projectId, capturedDeltas, preflightFingerprint, totalSubstantiveCount);
        return;
      }

      const nextSource: TitleSource = response.source === 'auto' ? 'auto' : 'fallback';
      const renamed = await live.renameCanvas(projectId, nextTitle, {
        source: nextSource,
        locked: false,
        titleAutoState: nextAutoState,
      });
      if (renamed) {
        consumeImportedTitle(projectId);
        clearConsumedDeltas(projectId, capturedDeltas, preflightFingerprint, totalSubstantiveCount);
      }
    } finally {
      inFlightCanvasProjects.delete(projectId);
    }
  }

  function clearConsumedDeltas(
    projectId: string,
    consumed: {
      substantiveNodeIds: string[];
      rootBranchIds: string[];
      freeFrameIds: string[];
      coreWorkItemIds: string[];
    },
    fingerprint: string,
    evaluatedNodeCount: number,
  ): void {
    if (!tracking || tracking.projectId !== projectId) return;
    for (const id of consumed.substantiveNodeIds) tracking.newSubstantiveCompletedNodeIds.delete(id);
    for (const id of consumed.rootBranchIds) tracking.newRootBranchIds.delete(id);
    for (const id of consumed.freeFrameIds) tracking.newFreeFrameIds.delete(id);
    for (const id of consumed.coreWorkItemIds) tracking.newCoreWorkItemIds.delete(id);
    tracking.lastEvaluatedFingerprint = fingerprint;
    tracking.evaluatedNodeCount = Math.max(tracking.evaluatedNodeCount, evaluatedNodeCount);
  }

  function handleStoreTransition(state: WorkbenchState, previous: WorkbenchState): void {
    if (applyingInternalFallback) return;

    // Non-editable / switching / non-project / readOnly -> suspend tracking
    // so re-entering a project always re-baselines cleanly with zero historical backfill.
    if (!canWriteGraph(state, 'graph-edit', { requireReady: true, requireProject: true }).ok) {
      if (state.switchingProject || !state.ready || state.source !== 'project' || state.projectId !== tracking?.projectId) {
        tracking = null;
      }
      return;
    }

    const projectId = state.projectId as string;
    const enteredProject = (
      tracking === null
      || tracking.projectId !== projectId
      || !previous.ready
      || previous.switchingProject
      || previous.source !== 'project'
      || previous.projectId !== projectId
      || previous.readOnly
    );

    if (enteredProject) {
      // Zero historical backfill on load or project switch.
      tracking = captureProjectBaseline(state);
      return;
    }

    const activeTracking = tracking as ProjectTrackingState;

    // Only react to graph/node changes for incremental automation.
    if (state.nodes === previous.nodes) return;

    const fallbacksToApply: Array<{ nodeId: string; title: string }> = [];
    const nodeIdsToAutoTitle: string[] = [];
    const redundantPrefixes = buildRedundantPrefixes(state.projectName);
    const liveIds = new Set<string>();

    for (const node of state.nodes) {
      liveIds.add(node.id);
      const prevSnap = activeTracking.nodes.get(node.id);
      const nextSnap = snapshotOfNode(node);

      // 1. Thought Node instant deterministic fallback on send / active
      const wasUnsentOrAbsent = !prevSnap
        || prevSnap.dshTurnState === 'draft'
        || (!prevSnap.dshTurnState && !prevSnap.researchDelivery && prevSnap.response.trim() === '');

      if (
        isEligibleThoughtNode(node)
        && !nodeDisplayTitle(node.data)
        && !isTitleLockedByPolicy(node.data.titleLocked, node.data.titleSource)
        && (
          (isNodeSendingOrActive(node) && wasUnsentOrAbsent)
          || (node.data.dshTurnState === 'completed' && prevSnap?.dshTurnState !== 'completed')
        )
        && (node.data.question.trim() !== '' || nodeFinding(node.data).trim() !== '')
      ) {
        const fallback = buildDeterministicNodeTitleFallback(node, state.nodes, redundantPrefixes);
        if (fallback.trim() !== '') {
          fallbacksToApply.push({ nodeId: node.id, title: fallback });
          nextSnap.displayTitle = fallback;
          nextSnap.titleSource = 'fallback';
          nextSnap.titleLocked = false;
        }
      }

      // 2. Thought Node single async LLM title call ONLY on newly completed turn
      // (NEVER on `error` or `cancelled`, NEVER on historical baseline nodes,
      // and NEVER bulk-firing on imported historical session nodes).
      const transitionedToDshCompleted = (
        node.data.dshTurnState === 'completed'
        && prevSnap?.dshTurnState !== 'completed'
      );
      const transitionedLegacyAnswer = (
        node.data.dshTurnState === undefined
        && node.data.importSource !== true
        && prevSnap !== undefined
        && (prevSnap.researchPending === true || prevSnap.response.trim() === '')
        && node.data.response.trim() !== ''
        && node.data.canvasAnswerLive !== true
        && node.data.researchPending !== true
      );

      if (
        isEligibleThoughtNode(node)
        && (transitionedToDshCompleted || transitionedLegacyAnswer)
        && !isTitleLockedByPolicy(node.data.titleLocked, node.data.titleSource)
        && node.data.titleSource !== 'auto'
      ) {
        nodeIdsToAutoTitle.push(node.id);
      }

      // 3. Canvas structural & substantive completion deltas
      if (isEligibleThoughtNode(node)) {
        const becameCompleted = nextSnap.isSubstantiveCompletedThought && !prevSnap?.isSubstantiveCompletedThought;
        if (becameCompleted) {
          activeTracking.newSubstantiveCompletedNodeIds.add(node.id);
        } else if (
          isNodeCompletedThought(node)
          && !(prevSnap?.dshTurnState === 'completed' || (prevSnap && prevSnap.dshTurnState === undefined && prevSnap.response.trim() !== ''))
          && isNonSubstantiveTurnText(node.data.question)
        ) {
          activeTracking.confirmationSkips += 1;
        }

        // Independent root branch only counts once it settles as a substantive completed turn
        // (never while typing a draft or on cancelled/error turns).
        if (becameCompleted && nextSnap.isRoot) {
          activeTracking.newRootBranchIds.add(node.id);
        }
      }

      if (nextSnap.isFreeFrame && !prevSnap?.isFreeFrame) {
        activeTracking.newFreeFrameIds.add(node.id);
      }

      if (nextSnap.isCoreWorkItem && !prevSnap?.isCoreWorkItem) {
        activeTracking.newCoreWorkItemIds.add(node.id);
      }

      activeTracking.nodes.set(node.id, nextSnap);
    }

    // Prune deleted nodes from tracking map
    for (const id of [...activeTracking.nodes.keys()]) {
      if (!liveIds.has(id)) {
        activeTracking.nodes.delete(id);
      }
    }

    // Apply instant zero-latency deterministic fallbacks synchronously before dispatching async requests.
    if (fallbacksToApply.length > 0) {
      applyingInternalFallback = true;
      try {
        const live = store.getState();
        for (const item of fallbacksToApply) {
          live.setNodeDisplayTitle(item.nodeId, item.title, {
            source: 'fallback',
            locked: false,
            record: false,
          });
        }
      } finally {
        applyingInternalFallback = false;
      }
    }

    // Dispatch Thought Node async LLM calls (if enabled)
    const freshState = store.getState();
    if (freshState.autoTitleEnabled) {
      for (const nodeId of nodeIdsToAutoTitle) {
        void trackPromise(dispatchAutoNodeTitle(projectId, nodeId));
      }
    }

    // Evaluate Canvas Title trigger (first naming vs threshold anti-thrashing)
    const projectMeta = freshState.projects.find((entry) => entry.id === projectId);
    const canvasLocked = (
      isTitleLockedByPolicy(freshState.projectTitleLocked, freshState.projectTitleSource ?? undefined)
      || isTitleLockedByPolicy(projectMeta?.titleLocked, projectMeta?.titleSource)
    );
    if (canvasLocked || projectMeta?.archived) return;

    const currentTitle = (projectMeta?.name ?? freshState.projectName ?? DEFAULT_CANVAS_TITLE).trim() || DEFAULT_CANVAS_TITLE;
    const isUnnamedOrFallback = (
      currentTitle === DEFAULT_CANVAS_TITLE
      || projectMeta?.titleSource === 'fallback'
      || freshState.projectTitleSource === 'fallback'
    );

    const hasFirstTrigger = (
      activeTracking.newSubstantiveCompletedNodeIds.size >= 1
      || activeTracking.newCoreWorkItemIds.size >= 1
    );
    const hasReEvalTrigger = (
      activeTracking.newSubstantiveCompletedNodeIds.size >= CANVAS_RE_EVAL_NODE_THRESHOLD
      || activeTracking.newRootBranchIds.size >= 1
      || activeTracking.newFreeFrameIds.size >= 1
      || activeTracking.newCoreWorkItemIds.size >= 1
    );

    const mode: 'first' | 'reeval' | null = isUnnamedOrFallback
      ? (hasFirstTrigger ? 'first' : null)
      : (hasReEvalTrigger ? 'reeval' : null);

    if (!mode) return;

    const nextFingerprint = computeCanvasSummaryFingerprint(freshState.nodes);
    if (mode === 'reeval' && nextFingerprint === activeTracking.lastEvaluatedFingerprint) {
      return;
    }

    const capturedDeltas = {
      substantiveNodeIds: [...activeTracking.newSubstantiveCompletedNodeIds],
      rootBranchIds: [...activeTracking.newRootBranchIds],
      freeFrameIds: [...activeTracking.newFreeFrameIds],
      coreWorkItemIds: [...activeTracking.newCoreWorkItemIds],
      confirmationSkips: activeTracking.confirmationSkips,
    };

    void trackPromise(dispatchAutoCanvasTitle(projectId, mode, capturedDeltas));
  }

  async function regenerateCanvasTitle(projectId: string): Promise<boolean> {
    const state = store.getState();
    if (!canWriteGraph(state, 'graph-edit').ok) return false;

    let nodesForTitle: WorkbenchNode[] = [];
    if (state.source === 'project' && state.projectId === projectId) {
      nodesForTitle = state.nodes;
    } else {
      const loaded = await loadProjectFn(projectId).catch(() => null);
      if (loaded && loaded.recovery === undefined) {
        nodesForTitle = loaded.graph.nodes;
      }
    }

    const { workspaceId, workspaceName } = resolveWorkspaceContext(projectId, nodesForTitle, state);
    const nodesSummary = buildCanvasNodesSummary(nodesForTitle);
    const fallbackTitle = buildDeterministicCanvasTitleFallback(nodesForTitle, { workspaceName });

    if (nodesSummary.length === 0 && fallbackTitle === DEFAULT_CANVAS_TITLE) {
      state.notify('info', '当前画布尚无实质节点内容，保持当前标题');
      return false;
    }

    const persistedProjects = await listProjectsFn().catch(() => store.getState().projects);
    const conflictingTitles = collectSameWorkspaceConflictingTitles(
      projectId,
      persistedProjects,
      workspaceId,
      resolveProjectWorkspaceId,
    );
    const importedSessionTitle = peekImportedTitle(projectId);
    const languageHint = inferCanvasLanguageHint(nodesForTitle, null);
    const modelOverride = resolveModelOverride(state);

    let nextTitle = '';
    let nextSource: TitleSource = 'fallback';

    if (state.autoTitleEnabled && nodesSummary.length > 0) {
      // Omit `currentTitle` so manual regeneration synthesizes a fresh title rather than conserving a stale one.
      const response = await trackPromise(client.requestCanvasTitle({
        nodesSummary,
        ...(workspaceName ? { workspaceName } : {}),
        ...(importedSessionTitle ? { importedSessionTitle } : {}),
        ...(conflictingTitles.length > 0 ? { conflictingTitles } : {}),
        ...(languageHint ? { languageHint } : {}),
        titleLocked: false,
        ...(modelOverride ? { modelOverride } : {}),
      }));
      if (response && response.ok && response.action === 'rename' && response.title.trim() && response.title.trim() !== DEFAULT_CANVAS_TITLE) {
        nextTitle = response.title.trim();
        nextSource = response.source === 'auto' ? 'auto' : 'fallback';
      }
    }

    if (!nextTitle) {
      if (fallbackTitle === DEFAULT_CANVAS_TITLE) {
        store.getState().notify('info', '当前画布尚无实质节点内容，保持当前标题');
        return false;
      }
      nextTitle = fallbackTitle;
      nextSource = 'fallback';
    }

    // Re-check catalog & live writability before committing.
    const latestCatalog = await listProjectsFn().catch(() => store.getState().projects);
    const catalogEntry = latestCatalog.find((entry) => entry.id === projectId);
    if (latestCatalog.length > 0 && (!catalogEntry || catalogEntry.archived)) return false;

    const live = store.getState();
    if (!canWriteGraph(live, 'graph-edit').ok) return false;

    const totalSubstantiveCount = nodesForTitle.filter(isSubstantiveCompletedThought).length;
    const fingerprint = computeCanvasSummaryFingerprint(nodesForTitle);
    const nextAutoState: CanvasTitleAutoState = {
      evaluatedNodeCount: totalSubstantiveCount,
      lastFingerprint: fingerprint,
      evaluatedAt: nowFn().toISOString(),
    };

    const renamed = await live.renameCanvas(projectId, nextTitle, {
      source: nextSource,
      locked: false,
      force: true,
      titleAutoState: nextAutoState,
    });
    if (renamed) {
      consumeImportedTitle(projectId);
      if (tracking && tracking.projectId === projectId) {
        tracking.newSubstantiveCompletedNodeIds.clear();
        tracking.newRootBranchIds.clear();
        tracking.newFreeFrameIds.clear();
        tracking.newCoreWorkItemIds.clear();
        tracking.lastEvaluatedFingerprint = fingerprint;
        tracking.evaluatedNodeCount = totalSubstantiveCount;
      }
      live.notify('success', `已重新生成画布标题：${nextTitle}`);
    }
    return renamed;
  }

  async function regenerateNodeTitle(nodeId: string): Promise<boolean> {
    const state = store.getState();
    if (!canWriteGraph(state, 'graph-edit').ok) return false;
    const target = state.nodes.find((node) => node.id === nodeId);
    if (!target || !isEligibleThoughtNode(target)) return false;

    const preflightProjectId = state.projectId;
    const redundant = buildRedundantPrefixes(state.projectName);
    const fallbackTitle = buildDeterministicNodeTitleFallback(target, state.nodes, redundant);
    let nextTitle = '';
    let nextSource: TitleSource = 'fallback';

    if (state.autoTitleEnabled) {
      const payload = buildNodePayload(target, state, { ignoreLock: true });
      if (payload.question || payload.responseExcerpt || payload.evidenceExcerpt) {
        const response = await trackPromise(client.requestNodeTitle(payload));
        if (response && response.ok && response.status === 'renamed' && response.title.trim()) {
          nextTitle = response.title.trim();
          nextSource = response.source === 'auto' ? 'auto' : 'fallback';
        }
      }
    }

    if (!nextTitle) {
      nextTitle = fallbackTitle;
      nextSource = 'fallback';
    }
    if (!nextTitle.trim()) return false;

    const live = store.getState();
    if (!canWriteGraph(live, 'graph-edit', { expect: { projectId: preflightProjectId } }).ok) {
      return false;
    }
    const liveNode = live.nodes.find((node) => node.id === nodeId);
    if (!liveNode || !isEligibleThoughtNode(liveNode)) return false;

    live.setNodeDisplayTitle(nodeId, nextTitle, { source: nextSource, locked: false, record: true, force: true });
    if (tracking && tracking.projectId === preflightProjectId) {
      const refreshed = store.getState().nodes.find((node) => node.id === nodeId);
      if (refreshed) tracking.nodes.set(nodeId, snapshotOfNode(refreshed));
    }
    live.notify('success', `已更新节点标题：${nextTitle}`);
    return true;
  }

  async function suggestFrameTitle(frameId: string): Promise<boolean> {
    const state = store.getState();
    if (!canWriteGraph(state, 'graph-edit').ok) return false;
    const target = state.nodes.find((node) => node.id === frameId);
    if (!target || !isFreeFrameNode(target) || isTruthProjectedNodeData(target.data)) return false;

    const nodeTitles = collectContainedFrameNodeTitles(target, state.nodes);
    if (nodeTitles.length === 0) {
      state.notify('info', '当前区域内尚无可供归纳的节点内容');
      return false;
    }

    const preflightProjectId = state.projectId;
    const preflightFrameQuestion = target.data.question;
    const canvasTitle = state.projectName && state.projectName !== DEFAULT_CANVAS_TITLE
      ? state.projectName
      : undefined;
    const redundant = buildRedundantPrefixes(state.projectName);
    const languageHint = inferCanvasLanguageHint(state.nodes, state.projectName);
    const modelOverride = resolveModelOverride(state);

    let suggestion: string | null = null;
    if (state.autoTitleEnabled) {
      const response = await trackPromise(client.requestFrameTitle({
        nodeTitles,
        ...(canvasTitle ? { canvasTitle } : {}),
        ...(target.data.question.trim() ? { currentTitle: target.data.question.trim() } : {}),
        ...(languageHint ? { languageHint } : {}),
        ...(modelOverride ? { modelOverride } : {}),
      }));
      if (response && response.ok && response.title.trim()) {
        suggestion = response.title.trim();
      }
    }

    if (!suggestion) {
      suggestion = buildDeterministicFrameTitleSuggestion(target, state.nodes, redundant);
    }
    if (!suggestion) {
      store.getState().notify('info', '当前区域内尚无可供归纳的节点内容');
      return false;
    }

    // Re-check live state before applying: never overwrite if user edited frame title in-flight.
    const live = store.getState();
    if (!canWriteGraph(live, 'graph-edit', { expect: { projectId: preflightProjectId } }).ok) {
      return false;
    }
    const liveFrame = live.nodes.find((node) => node.id === frameId);
    if (!liveFrame || !isFreeFrameNode(liveFrame) || isTruthProjectedNodeData(liveFrame.data)) {
      return false;
    }
    if (liveFrame.data.question !== preflightFrameQuestion) {
      return false;
    }

    live.updateNodeData(frameId, { question: suggestion }, true);
    if (tracking && tracking.projectId === preflightProjectId) {
      const refreshed = store.getState().nodes.find((node) => node.id === frameId);
      if (refreshed) tracking.nodes.set(frameId, snapshotOfNode(refreshed));
    }
    live.notify('success', `已建议区域标题：${suggestion}`);
    return true;
  }

  return {
    start() {
      if (started) return;
      started = true;
      const initial = store.getState();
      if (canWriteGraph(initial, 'graph-edit', { requireReady: true, requireProject: true }).ok) {
        tracking = captureProjectBaseline(initial);
      }
      unsubscribeStore = store.subscribe(handleStoreTransition);
      const registerFn = store.getState().registerTitleActionHandlers;
      unregisterHandlers = typeof registerFn === 'function'
        ? registerFn({
            regenerateCanvasTitle,
            regenerateNodeTitle,
            suggestFrameTitle,
          })
        : null;
    },
    stop() {
      if (!started) return;
      started = false;
      unsubscribeStore?.();
      unsubscribeStore = null;
      unregisterHandlers?.();
      unregisterHandlers = null;
      tracking = null;
      inFlightNodeKeys.clear();
      completedNodeKeys.clear();
      inFlightCanvasProjects.clear();
    },
    async waitForIdle() {
      while (activePromises.size > 0) {
        await Promise.allSettled([...activePromises]);
      }
    },
    regenerateCanvasTitle,
    regenerateNodeTitle,
    suggestFrameTitle,
  };
}

let singletonOrchestrator: CanvasTitleOrchestrator | null = null;

/** Start the page-level auto-naming orchestrator singleton (idempotent). */
export function startCanvasTitleOrchestrator(): CanvasTitleOrchestrator {
  if (singletonOrchestrator === null) {
    singletonOrchestrator = createCanvasTitleOrchestrator();
  }
  singletonOrchestrator.start();
  return singletonOrchestrator;
}
