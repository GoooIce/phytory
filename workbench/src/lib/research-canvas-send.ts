import { persistActiveCanvas, useWorkbench } from '../store.ts';
import { supportsBranchFollowUp } from './canvas-branch-lifecycle.ts';
import { clearQueueRevertReason, saveBranchQuestionText } from './canvas-branch-references.ts';
import { classifySourceStatus, requestBranchSend } from './canvas-branch-send.ts';
import { fetchAndApplyDraftDatasetVersion, syncCanvasDraftContext } from './canvas-draft-store.ts';
import { canvasDraftVersionIssue, inspectCanvasDraft, type CanvasQuestionDraft } from './canvas-drafts.ts';
import { dispatchCanvasRequest } from './canvas-execution.ts';
import { inheritedCanvasWorkspace } from './canvas-workspace-selection.ts';
import { sendDshTurn } from './dsh-canvas-session.ts';
import { datasetVersion, type statWorkspacePaths } from './host-bridge.ts';
import {
  collectWiredReferenceNodeIds,
  inspectReferenceSourcesForSubmission,
  ReferenceSourceGateError,
} from './materials/reference-submission-gate.ts';
import { flushPendingImportedCopiesForProject } from './materials/workspace-reference.ts';
import { convertExampleToLive, researchCanvasExample, sendResearchCanvasExample } from './research-canvas-examples.ts';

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
export function researchCanvasSubmitMode(nodeId: string): 'example' | 'prepare-native' | 'native' {
  const node = useWorkbench.getState().nodes.find(item => item.id === nodeId);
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
  fetchVersion?: () => Promise<string | null>;
  statWorkspacePaths?: typeof statWorkspacePaths;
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
  const initialState = useWorkbench.getState();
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
    clearQueueRevertReason(nodeId);
  }

  const mode = researchCanvasSubmitMode(nodeId);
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
    const currentDraft = useWorkbench.getState().nodes.find(item => item.id === nodeId)?.data.questionDraft;
    if (currentDraft && (currentDraft.branchDraftText ?? currentDraft.question) !== options.text) {
      saveBranchQuestionText(nodeId, options.text);
    }
  }

  const state = useWorkbench.getState();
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

  // Enforce pre-submit reference source gates (auto-flush if bound, live stat probe if available, fail closed on unbound/missing).
  const effectiveWorkspaceId = draft.workspaceId
    ?? inheritedCanvasWorkspace(state.projectId, draft.sourceNodeIds, state.nodes)
    ?? (state.phytoryWorkspaceId || undefined);
  const wiredIds = collectWiredReferenceNodeIds(state.nodes, draft.sourceNodeIds, state.edges, nodeId);
  if (effectiveWorkspaceId && wiredIds.length > 0) {
    const hostMaterials = typeof window !== 'undefined' ? window.__dshThoughtDagHost?.researchMaterials : undefined;
    if (typeof hostMaterials?.importExternalFile === 'function') {
      const wiredNodes = useWorkbench.getState().nodes.filter(item => wiredIds.includes(item.id));
      await flushPendingImportedCopiesForProject(state.projectId, effectiveWorkspaceId, {
        nodes: wiredNodes,
        importFile: hostMaterials.importExternalFile,
      }).catch(() => {});
    }
    const statFn = options.statWorkspacePaths
      ?? (typeof hostMaterials?.statWorkspacePaths === 'function' ? hostMaterials.statWorkspacePaths : undefined);
    if (statFn) {
      const currentNodes = useWorkbench.getState().nodes;
      const wiredFiles = currentNodes.filter(
        item => wiredIds.includes(item.id) && !item.data.archived && item.data.kind === 'file'
          && typeof item.data.workspacePath === 'string' && item.data.workspacePath.trim().length > 0,
      );
      const uniquePaths = [...new Set(wiredFiles.map(item => item.data.workspacePath!.trim()))];
      if (uniquePaths.length > 0) {
        const statRes = await statFn(effectiveWorkspaceId, uniquePaths, { includeHash: false }).catch(() => null);
        if (statRes?.ok && Array.isArray(statRes.items)) {
          const existsByPath = new Map(statRes.items.map(entry => [entry.path, entry.exists]));
          const wb = useWorkbench.getState();
          for (const fileNode of wiredFiles) {
            const p = fileNode.data.workspacePath!.trim();
            if (!existsByPath.has(p)) continue;
            const exists = existsByPath.get(p);
            if (exists === false && fileNode.data.workspacePathStatus !== 'missing') {
              wb.updateNodeData(fileNode.id, { workspacePathStatus: 'missing' }, false);
            } else if (exists === true && fileNode.data.workspacePathStatus === 'missing') {
              wb.updateNodeData(fileNode.id, { workspacePathStatus: 'matched' }, false);
            }
          }
        }
      }
    }
  }
  const latestStateForGate = useWorkbench.getState();
  const gateReport = inspectReferenceSourcesForSubmission(latestStateForGate.nodes, draft.sourceNodeIds, {
    edges: latestStateForGate.edges,
    requestId: nodeId,
    workspaceId: effectiveWorkspaceId,
  });
  if (gateReport.hasBlocking) {
    throw new ReferenceSourceGateError(gateReport.blocking);
  }

  const anySourceWaiting = draft.sourceNodeIds.some(id => classifySourceStatus(id, latestStateForGate.nodes) === 'waiting');
  if (!anySourceWaiting) {
    const inspection = inspectCanvasDraft(draft, {
      projectId: state.projectId,
      requestId: nodeId,
      nodes: state.nodes,
      edges: state.edges,
    });
    if (inspection.upstreamUpdated && inspection.blockingIssues.length === 0) {
      syncCanvasDraftContext(nodeId);
    }
  }

  let latestDraft = useWorkbench.getState().nodes.find(item => item.id === nodeId)?.data.questionDraft;
  if (!latestDraft) throw new Error('追问草稿已不存在');

  if (shouldUseStructuredDraftDispatch(latestDraft)) {
    const hypothesisScope = Object.hasOwn(latestDraft.composition, 'hypothesisScope');
    if (canvasDraftVersionIssue(latestDraft) && !hypothesisScope && !latestDraft.researchRevision?.verification) {
      const versionResult = await fetchAndApplyDraftDatasetVersion(nodeId, options.fetchVersion ?? datasetVersion);
      if (!versionResult.ok) {
        throw new Error(versionResult.error);
      }
      latestDraft = versionResult.draft;
    }

    const canQueueOrBranch = supportsBranchFollowUp(latestDraft)
      && (latestDraft.sourceNodeIds.length > 0 || Boolean(latestDraft.branchParentNodeId));
    if (canQueueOrBranch) {
      const branchStatus = await requestBranchSend(nodeId, { dispatchMode: 'branch' });
      return { status: branchStatus };
    }

    await persistActiveCanvas();
    const freshDraft = useWorkbench.getState().nodes.find(item => item.id === nodeId)?.data.questionDraft ?? latestDraft;
    await dispatchCanvasRequest(nodeId, freshDraft.contextText, freshDraft);
    return { status: 'sent' };
  }

  if (anySourceWaiting) {
    const status = await requestBranchSend(nodeId, {
      dispatchMode: 'dsh',
      preset: options.preset,
      model: options.model,
      reasoningEffort: options.reasoningEffort,
    });
    return { status };
  }

  await sendDshTurn(nodeId, options.text ?? effectiveText, {
    preset: options.preset,
    model: options.model,
    reasoningEffort: options.reasoningEffort,
  });
  return { status: 'sent' };
}
