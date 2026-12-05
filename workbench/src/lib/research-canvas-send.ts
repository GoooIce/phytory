import { useWorkbench } from '../store.ts';
import { classifySourceStatus, requestBranchSend } from './canvas-branch-send.ts';
import { fetchAndApplyDraftDatasetVersion, saveBranchQuestionText } from './canvas-draft-store.ts';
import { canvasDraftVersionIssue, inspectCanvasDraft, supportsBranchFollowUp, type CanvasQuestionDraft } from './canvas-drafts.ts';
import { dispatchCanvasRequest } from './canvas-execution.ts';
import { sendDshTurn } from './dsh-canvas-session.ts';
import { datasetVersion } from './host-bridge.ts';
import type { MaterialsHost } from './materials/host.ts';
import type { WorkbenchNode } from './model.ts';
import { convertExampleToLive, researchCanvasExample, sendResearchCanvasExample } from './research-canvas-examples.ts';
import { createDefaultTurnLifecyclePorts } from './thought-turn-adapters.ts';
import type { TurnLifecyclePorts } from './thought-turn-lifecycle.ts';

export function confirmedExampleVersion(draft: CanvasQuestionDraft, liveVersion: string | null, previous?: string): string | undefined {
  const version = draft.composition.datasetVersion;
  return version && (liveVersion === version || previous === version) ? version : undefined;
}

/**
 * True when an inline draft card carries structured research protocol metadata
 * (`researchRevision`, `investigation.v1` / evidence `researchGoal`,
 * or ledger `hypothesisScope`) that must dispatch through the structured canvas execution path
 * rather than plain `sendDshTurn`.
 */
export function shouldUseStructuredDraftDispatch(draft: CanvasQuestionDraft | undefined): boolean {
  if (!draft) return false;
  if (draft.researchRevision) return true;
  if (Object.hasOwn(draft.composition, 'hypothesisScope')) return true;
  if (draft.researchGoal) return true;
  return false;
}

/** One card action chooses between explicit example playback and real dsh. */
export function researchCanvasSubmitMode(
  nodeId: string,
  nodes: readonly WorkbenchNode[] = useWorkbench.getState().nodes,
): 'example' | 'prepare-native' | 'native' {
  const node = nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft) throw new Error('追问草稿已不存在');
  const example = researchCanvasExample(node);
  if (!example) return 'native';
  if (!example.native) return 'example';
  if (!draft.composition.datasetVersion
    || draft.exampleConfirmedDatasetVersion !== draft.composition.datasetVersion) return 'prepare-native';
  return 'native';
}

export function editResearchCanvasDraft(nodeId: string, text: string): void {
  const node = useWorkbench.getState().nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft) throw new Error('追问草稿已不存在');
  saveBranchQuestionText(nodeId, text);
}

export interface SubmitInlineCanvasDraftOptions {
  text?: string;
  preset?: string;
  model?: string;
  reasoningEffort?: string;
  quickTaskId?: string | null;
  workspaceSignals?: readonly string[];
  fetchVersion?: () => Promise<string | null>;
  host?: MaterialsHost;
  ports?: TurnLifecyclePorts;
}

export type SubmitInlineCanvasDraftResult =
  | { status: 'example' | 'waiting' | 'sent' }
  | { status: 'version-error'; error: string };

/**
 * Single-step Enter / Send handler shared by `ResearchCanvasDraftInput` and offline Store tests.
 * Routes structured protocol inline drafts (revisions, opportunity, investigation, evidence goals)
 * through `dispatchCanvasRequest` / `requestBranchSend(..., { dispatchMode: 'branch' })`, preserving
 * `researchRevision`, protocol, `sourceUrl`, and budget limits, refreshing stale upstream context
 * in place, fetching live dataset version if missing, and queueing if upstream sources are running.
 */
export async function submitInlineCanvasDraft(
  nodeId: string,
  options: SubmitInlineCanvasDraftOptions = {},
): Promise<SubmitInlineCanvasDraftResult> {
  const basePorts = options.ports ?? createDefaultTurnLifecyclePorts();
  const ports: TurnLifecyclePorts = options.host
    ? { ...basePorts, materials: options.host }
    : basePorts;
  const initialState = ports.graph.getActiveContext();
  const initialNode = initialState.nodes.find(item => item.id === nodeId);
  const initialDraft = initialNode?.data.questionDraft;
  if (
    !initialState.ready
    || initialState.source !== 'project'
    || !initialState.projectId
    || initialState.readOnly
    || initialState.presentation
    || initialState.switchingProject
    || initialState.projectRecovery !== null
    || !initialNode
    || initialNode.data.archived
    || !initialDraft
  ) {
    throw new Error('当前画布或草稿不可发送');
  }

  if (initialDraft.queueRevertReason) {
    ports.graph.applyDraftCommand(
      { type: 'clear-queue-revert-reason', nodeId },
      { recordHistory: false, selectDraft: false, focusDraftInput: false },
    );
  }

  const mode = researchCanvasSubmitMode(nodeId, initialState.nodes);
  if (mode === 'example') {
    sendResearchCanvasExample(nodeId);
    return { status: 'example' };
  }
  if (mode === 'prepare-native') {
    const fetched = await convertExampleToLive(nodeId, options.fetchVersion);
    if (!fetched.ok) {
      return { status: 'version-error', error: fetched.error };
    }
  }

  if (options.text !== undefined) {
    const currentDraft = ports.graph.getActiveContext().nodes.find(item => item.id === nodeId)?.data.questionDraft;
    if (currentDraft && (currentDraft.branchDraftText ?? currentDraft.question) !== options.text) {
      ports.graph.applyDraftCommand(
        { type: 'update-text', nodeId, text: options.text },
        { recordHistory: false, selectDraft: false, focusDraftInput: false },
      );
    }
  }

  const state = ports.graph.getActiveContext();
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (
    !state.ready
    || state.source !== 'project'
    || !state.projectId
    || state.projectId !== initialState.projectId
    || state.readOnly
    || state.presentation
    || state.switchingProject
    || state.projectRecovery !== null
    || !node
    || node.data.archived
    || !draft
  ) {
    throw new Error('追问草稿已不存在');
  }

  const effectiveText = (options.text ?? draft.branchDraftText ?? draft.question).trim();
  if (!effectiveText) throw new Error('请先填写追问');

  const anySourceWaiting = draft.sourceNodeIds.some(id => classifySourceStatus(id, state.nodes) === 'waiting');
  if (!anySourceWaiting) {
    const inspection = inspectCanvasDraft(draft, {
      projectId: state.projectId,
      requestId: nodeId,
      nodes: state.nodes,
      edges: state.edges,
    });
    if (inspection.upstreamUpdated && inspection.blockingIssues.length === 0) {
      ports.graph.applyDraftCommand(
        { type: 'sync-context', nodeId },
        { recordHistory: false, selectDraft: false, focusDraftInput: false },
      );
    }
  }

  let latestDraft = ports.graph.getActiveContext().nodes.find(item => item.id === nodeId)?.data.questionDraft;
  if (!latestDraft) throw new Error('追问草稿已不存在');

  if (shouldUseStructuredDraftDispatch(latestDraft)) {
    const hypothesisScope = Object.hasOwn(latestDraft.composition, 'hypothesisScope');
    if (canvasDraftVersionIssue(latestDraft) && !hypothesisScope && !latestDraft.researchRevision?.verification) {
      const fetchVersionFn = options.fetchVersion
        ?? (ports.host.fetchDatasetVersion ? () => ports.host.fetchDatasetVersion!() : datasetVersion);
      const versionResult = await fetchAndApplyDraftDatasetVersion(nodeId, fetchVersionFn, { ports });
      if (!versionResult.ok) {
        throw new Error(versionResult.error);
      }
      latestDraft = versionResult.draft;
    }

    const canQueueOrBranch = supportsBranchFollowUp(latestDraft)
      && (latestDraft.sourceNodeIds.length > 0 || Boolean(latestDraft.branchParentNodeId));
    if (canQueueOrBranch) {
      const branchStatus = await requestBranchSend(nodeId, {
        dispatchMode: 'branch',
        ports,
      });
      return { status: branchStatus };
    }

    await ports.graph.persistActiveCanvas();
    const freshDraft = ports.graph.getActiveContext().nodes.find(item => item.id === nodeId)?.data.questionDraft ?? latestDraft;
    await dispatchCanvasRequest(nodeId, freshDraft.contextText, freshDraft, undefined, { ports });
    return { status: 'sent' };
  }

  if (anySourceWaiting) {
    const status = await requestBranchSend(nodeId, {
      dispatchMode: 'dsh',
      preset: options.preset,
      model: options.model,
      reasoningEffort: options.reasoningEffort,
      ...(options.quickTaskId ? { quickTaskId: options.quickTaskId } : {}),
      ...(options.workspaceSignals?.length ? { workspaceSignals: options.workspaceSignals } : {}),
      ports,
    });
    return { status };
  }

  await sendDshTurn(nodeId, options.text ?? effectiveText, {
    preset: options.preset,
    model: options.model,
    reasoningEffort: options.reasoningEffort,
    ...(options.quickTaskId ? { quickTaskId: options.quickTaskId } : {}),
    ...(options.workspaceSignals?.length ? { workspaceSignals: options.workspaceSignals } : {}),
    ports,
  });
  return { status: 'sent' };
}
