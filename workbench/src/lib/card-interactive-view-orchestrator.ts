/**
 * Card Interactive View Lifecycle Orchestrator (ADR-0015, Ticket #137, Part of #133).
 *
 * Deep module enforcing ADR-0015 invariants:
 *   1. Zero streaming calls: never fires while a node is `running` / `waiting` / `draft` / `error` / `cancelled`.
 *   2. Zero historical backfill: on initial load or project switch, records existing nodes'
 *      `dshTurnState` into a baseline snapshot map without issuing any decision requests.
 *   3. Single async decision on `completed` transition:
 *      - Only for eligible free Thought Nodes (`isCardInteractiveViewAllowedForNode`).
 *      - Runs deterministic `sliceMarkdownForCardView` locally first; short plain text or
 *        zero-candidate prose makes zero HTTP calls.
 *      - Deduplicates in-flight requests per `(projectId, nodeId, responseFingerprint)`.
 *      - Pre-write race guard verifies live project, writability, toggle, node eligibility,
 *        and response fingerprint before persisting `cardInteractiveView` with `record = false`.
 *      - Local fail-closed re-validation (`validateCardViewDecision` + `normalizeCardInteractiveViewRecord`);
 *        never mutates `response` or triggers Premise Drift.
 *   4. Manual regeneration (`regenerateCardInteractiveView(nodeId)` / `regenerateNodeCardInteractiveView(nodeId)`):
 *      - Invoked directly through the headless Canvas Node Actions interface (no window CustomEvent glue).
 *      - Works on both new and historical completed free Thought Nodes, ignoring prior
 *        `cardInteractiveView`, respecting current strategy/model settings, and reporting crisp toasts.
 */
import {
  computeCardViewResponseFingerprint,
  isCardInteractiveViewAllowedForNode,
  normalizeCardInteractiveViewRecord,
  sliceMarkdownForCardView,
  validateCardViewDecision,
  type CardViewDriver,
} from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';
import {
  defaultCardInteractiveViewClient,
  type CardInteractiveViewClient,
} from './card-interactive-view-client.ts';
import { canWriteGraph } from './canvas-graph-transaction.ts';
import { isTruthProjectedNodeData, type WorkbenchNode } from './model.ts';
import { resolveCardViewFallbackModelOverride } from './settings.ts';
import { useWorkbench, type WorkbenchState } from '../store.ts';

export interface CardInteractiveViewOrchestratorDeps {
  client?: CardInteractiveViewClient;
  store?: typeof useWorkbench;
  now?: () => Date;
}

export interface CardInteractiveViewOrchestrator {
  start: () => void;
  stop: () => void;
  waitForIdle: () => Promise<void>;
  regenerateCardInteractiveView: (nodeId: string) => Promise<boolean>;
}

interface KnownCardNodeSnapshot {
  dshTurnState?: WorkbenchNode['data']['dshTurnState'];
  responseFingerprint: string;
  archived: boolean;
}

interface ProjectCardViewTracking {
  projectId: string;
  nodes: Map<string, KnownCardNodeSnapshot>;
}

function isEligibleCardViewNode(node: WorkbenchNode): boolean {
  return (
    !node.data.archived
    && !isTruthProjectedNodeData(node.data)
    && isCardInteractiveViewAllowedForNode(node.data)
  );
}

function isNodeStreamingOrIncomplete(node: WorkbenchNode): boolean {
  const turnState = node.data.dshTurnState;
  if (
    turnState === 'running'
    || turnState === 'waiting'
    || turnState === 'draft'
    || turnState === 'error'
    || turnState === 'cancelled'
  ) {
    return true;
  }
  return node.data.canvasAnswerLive === true || node.data.researchPending === true;
}

function snapshotOfNode(node: WorkbenchNode): KnownCardNodeSnapshot {
  return {
    dshTurnState: node.data.dshTurnState,
    responseFingerprint: computeCardViewResponseFingerprint(node.data.response),
    archived: node.data.archived === true,
  };
}

function formatDriverLabel(driver: CardViewDriver): string {
  switch (driver) {
    case 'decisions':
      return 'Magpie 决策';
    case 'systemone':
      return 'System One';
    case 'llm':
      return '轻量模型兜底';
    case 'fallback':
      return '本地回退';
  }
}

export function createCardInteractiveViewOrchestrator(
  deps: CardInteractiveViewOrchestratorDeps = {},
): CardInteractiveViewOrchestrator {
  const client = deps.client ?? defaultCardInteractiveViewClient;
  const store = deps.store ?? useWorkbench;
  const nowFn = deps.now ?? (() => new Date());

  let started = false;
  let unsubscribeStore: (() => void) | null = null;
  let tracking: ProjectCardViewTracking | null = null;

  const activePromises = new Set<Promise<unknown>>();
  const inFlightKeys = new Set<string>();
  const settledAutoKeys = new Set<string>();

  function trackPromise<T>(promise: Promise<T>): Promise<T> {
    activePromises.add(promise);
    void promise.finally(() => {
      activePromises.delete(promise);
    });
    return promise;
  }

  function captureProjectBaseline(state: WorkbenchState): ProjectCardViewTracking {
    const projectId = state.projectId as string;
    const nodes = new Map<string, KnownCardNodeSnapshot>();
    for (const node of state.nodes) {
      nodes.set(node.id, snapshotOfNode(node));
    }
    return { projectId, nodes };
  }

  async function runCardViewDecision(
    projectId: string,
    nodeId: string,
    options: { manual: boolean },
  ): Promise<boolean> {
    const { manual } = options;
    const initial = store.getState();
    if (!canWriteGraph(initial, 'graph-edit', { requireReady: true, requireProject: true, expect: { projectId } }).ok) {
      return false;
    }
    if (!manual && !initial.cardInteractiveViewEnabled) {
      return false;
    }

    const target = initial.nodes.find((node) => node.id === nodeId);
    if (!target || !isEligibleCardViewNode(target)) {
      return false;
    }

    if (manual) {
      if (isNodeStreamingOrIncomplete(target) || target.data.response.trim() === '') {
        initial.notify('info', '节点尚未完成回答，暂无法决策卡面视图');
        return false;
      }
    } else if (
      target.data.dshTurnState !== 'completed'
      || target.data.canvasAnswerLive === true
      || target.data.researchPending === true
      || target.data.response.trim() === ''
    ) {
      return false;
    }

    // Deterministic AST slicing locally first — zero network calls for short/unstructured text.
    const sliced = sliceMarkdownForCardView(target.data.response);
    if (sliced.budget !== 'compact_candidate' || sliced.blocks.length === 0) {
      if (manual) {
        initial.notify('info', '当前回答无需升级为交互视图，保持精简预览');
      }
      return false;
    }

    const preflightFingerprint = sliced.responseFingerprint;
    if (!manual && target.data.cardInteractiveView?.responseFingerprint === preflightFingerprint) {
      return false;
    }

    const dedupeKey = `${projectId}::${nodeId}::${preflightFingerprint}`;
    if (inFlightKeys.has(dedupeKey)) {
      return false;
    }
    if (!manual && settledAutoKeys.has(dedupeKey)) {
      return false;
    }

    const strategy = initial.cardViewDecisionStrategy;
    const decisionModel = initial.cardViewDecisionModel.trim();
    const fallbackModelOverride = resolveCardViewFallbackModelOverride(
      initial.cardViewFallbackModel,
      initial.autoTitleModel,
    );
    const customEndpoint = strategy === 'custom_systemone'
      ? initial.cardViewCustomEndpoint.trim()
      : '';

    if (strategy === 'custom_systemone' && customEndpoint === '') {
      if (manual) {
        initial.notify('info', '已选择独立 System One 端点，请先在设置页配置端点地址');
      }
      return false;
    }

    inFlightKeys.add(dedupeKey);
    try {
      const result = await client.requestDecision({
        question: target.data.question.trim(),
        response: target.data.response,
        strategy,
        ...(decisionModel ? { decisionModel } : {}),
        ...(fallbackModelOverride ? { fallbackModelOverride } : {}),
        ...(customEndpoint ? { customEndpoint } : {}),
      });
      if (!manual) {
        settledAutoKeys.add(dedupeKey);
      }

      // Pre-write concurrency/race guard: re-read live store state before any write.
      const live = store.getState();
      if (!canWriteGraph(live, 'graph-edit', { requireReady: true, requireProject: true, expect: { projectId } }).ok) {
        return false;
      }
      if (!manual && !live.cardInteractiveViewEnabled) {
        return false;
      }
      const liveNode = live.nodes.find((node) => node.id === nodeId);
      if (!liveNode || !isEligibleCardViewNode(liveNode)) {
        return false;
      }
      if (computeCardViewResponseFingerprint(liveNode.data.response) !== preflightFingerprint) {
        return false;
      }

      if (!result.ok) {
        if (manual) {
          live.notify('info', '卡面决策服务暂不可用，已保持精简预览');
        }
        return false;
      }

      const payload = result.data;
      if (payload.status === 'upgraded') {
        if (payload.responseFingerprint && payload.responseFingerprint !== preflightFingerprint) {
          if (manual) {
            live.notify('info', '卡面决策结果与当前正文不一致，已保持精简预览');
          }
          return false;
        }
        const validated = validateCardViewDecision(
          { shouldUpgrade: true, blocks: payload.selectedBlocks },
          sliced,
        );
        if (!validated || !validated.shouldUpgrade || validated.blocks.length === 0) {
          if (manual) {
            live.notify('info', '卡面决策结果未通过结构校验，已保持精简预览');
          }
          return false;
        }

        const existingRecord = liveNode.data.cardInteractiveView;
        const existingMatches = existingRecord?.responseFingerprint === preflightFingerprint;
        const nextRecord = normalizeCardInteractiveViewRecord({
          version: 1,
          mode: manual
            ? 'interactive'
            : (existingMatches && existingRecord ? existingRecord.mode : 'interactive'),
          responseFingerprint: preflightFingerprint,
          selectedBlocks: validated.blocks,
          driver: payload.driver,
          ...(payload.model ? { model: payload.model } : {}),
          decidedAt: nowFn().toISOString(),
          ...(existingMatches && existingRecord?.localState
            ? { localState: existingRecord.localState }
            : {}),
        });
        if (!nextRecord) {
          if (manual) {
            live.notify('info', '卡面决策结果格式无效，已保持精简预览');
          }
          return false;
        }

        live.updateNodeData(nodeId, { cardInteractiveView: nextRecord }, false);
        if (tracking && tracking.projectId === projectId) {
          const refreshed = store.getState().nodes.find((node) => node.id === nodeId);
          if (refreshed) tracking.nodes.set(nodeId, snapshotOfNode(refreshed));
        }
        if (manual) {
          live.notify(
            'success',
            `已更新卡面交互视图（${validated.blocks.length} 个交互块 · ${formatDriverLabel(payload.driver)}）`,
          );
        }
        return true;
      }

      if (payload.status === 'kept_compact') {
        if (manual) {
          if (liveNode.data.cardInteractiveView !== undefined) {
            live.updateNodeData(nodeId, { cardInteractiveView: undefined }, false);
          }
          live.notify('info', '决策模型建议保持精简预览（未升级交互视图）');
        }
        return false;
      }

      // status === 'fallback'
      if (manual) {
        live.notify('info', '卡面决策暂不可用，已保持精简预览');
      }
      return false;
    } finally {
      inFlightKeys.delete(dedupeKey);
    }
  }

  function handleStoreTransition(state: WorkbenchState, previous: WorkbenchState): void {
    // Suspend tracking on non-editable / switching / non-project / readOnly states so
    // re-entering a project always re-baselines cleanly with zero historical backfill.
    if (!canWriteGraph(state, 'graph-edit', { requireReady: true, requireProject: true }).ok) {
      if (
        state.switchingProject
        || !state.ready
        || state.source !== 'project'
        || state.projectId !== tracking?.projectId
      ) {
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
      // Zero historical backfill on initial load or project switch.
      tracking = captureProjectBaseline(state);
      return;
    }

    const activeTracking = tracking as ProjectCardViewTracking;
    if (state.nodes === previous.nodes) return;

    const nodeIdsToDecide: string[] = [];
    const liveIds = new Set<string>();

    for (const node of state.nodes) {
      liveIds.add(node.id);
      const prevSnap = activeTracking.nodes.get(node.id);
      const nextSnap = snapshotOfNode(node);

      const transitionedToCompleted = (
        node.data.dshTurnState === 'completed'
        && prevSnap?.dshTurnState !== 'completed'
        && node.data.importSource !== true
        && node.data.canvasAnswerLive !== true
        && node.data.researchPending !== true
      );

      if (
        transitionedToCompleted
        && isEligibleCardViewNode(node)
        && node.data.response.trim() !== ''
      ) {
        nodeIdsToDecide.push(node.id);
      }

      activeTracking.nodes.set(node.id, nextSnap);
    }

    for (const id of [...activeTracking.nodes.keys()]) {
      if (!liveIds.has(id)) {
        activeTracking.nodes.delete(id);
      }
    }

    if (!state.cardInteractiveViewEnabled || nodeIdsToDecide.length === 0) return;

    for (const nodeId of nodeIdsToDecide) {
      void trackPromise(runCardViewDecision(projectId, nodeId, { manual: false }));
    }
  }

  async function regenerateCardInteractiveView(nodeId: string): Promise<boolean> {
    const state = store.getState();
    if (!canWriteGraph(state, 'graph-edit', { requireReady: true, requireProject: true }).ok || state.projectId === null) {
      return false;
    }
    return trackPromise(runCardViewDecision(state.projectId, nodeId, { manual: true }));
  }

  const orchestrator: CardInteractiveViewOrchestrator = {
    start() {
      if (started) return;
      started = true;
      activeOrchestrator = orchestrator;
      const initial = store.getState();
      if (canWriteGraph(initial, 'graph-edit', { requireReady: true, requireProject: true }).ok) {
        tracking = captureProjectBaseline(initial);
      }
      unsubscribeStore = store.subscribe(handleStoreTransition);
    },
    stop() {
      if (!started) return;
      started = false;
      unsubscribeStore?.();
      unsubscribeStore = null;
      if (activeOrchestrator === orchestrator) {
        activeOrchestrator = singletonOrchestrator && singletonOrchestrator !== orchestrator
          ? singletonOrchestrator
          : null;
      }
      tracking = null;
      inFlightKeys.clear();
      settledAutoKeys.clear();
    },
    async waitForIdle() {
      while (activePromises.size > 0) {
        await Promise.allSettled([...activePromises]);
      }
    },
    regenerateCardInteractiveView,
  };

  return orchestrator;
}

let singletonOrchestrator: CardInteractiveViewOrchestrator | null = null;
let activeOrchestrator: CardInteractiveViewOrchestrator | null = null;

/** Start the page-level Card Interactive View orchestrator singleton (idempotent). */
export function startCardInteractiveViewOrchestrator(): CardInteractiveViewOrchestrator {
  if (singletonOrchestrator === null) {
    singletonOrchestrator = createCardInteractiveViewOrchestrator();
  }
  singletonOrchestrator.start();
  return singletonOrchestrator;
}

/** Trigger manual Card Interactive View re-evaluation against the active orchestrator. */
export function regenerateNodeCardInteractiveView(nodeId: string): Promise<boolean> {
  const trimmed = typeof nodeId === 'string' ? nodeId.trim() : '';
  if (!trimmed) return Promise.resolve(false);
  const target = activeOrchestrator ?? startCardInteractiveViewOrchestrator();
  return target.regenerateCardInteractiveView(trimmed);
}
