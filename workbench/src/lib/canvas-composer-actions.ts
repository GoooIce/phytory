import { persistActiveCanvas, useWorkbench } from '../store.ts';
import { supportsBranchFollowUp } from './canvas-branch-lifecycle.ts';
import { requestBranchSend } from './canvas-branch-send.ts';
import { fetchAndApplyDraftDatasetVersion, saveCanvasQuestionDraft } from './canvas-draft-store.ts';
import { canvasDraftVersionIssue, inspectCanvasDraft, type CanvasQuestionDraft } from './canvas-drafts.ts';
import { dispatchCanvasRequest } from './canvas-execution.ts';
import { datasetVersion } from './host-bridge.ts';

export type ComposerCommitMode = 'save-only' | 'save-and-execute';

export interface CommitComposerDraftOptions {
  candidate: CanvasQuestionDraft;
  mode: ComposerCommitMode;
  position?: { x: number; y: number };
  hypothesisScope?: boolean;
  expectedText?: string;
  fetchVersion?: () => Promise<string | null>;
  onSaved?: (draft: CanvasQuestionDraft) => void;
}

export interface CommitComposerDraftResult {
  draft: CanvasQuestionDraft;
  dispatched: boolean;
  branchStatus?: 'waiting' | 'sent';
}

/** Save a structured composer draft and optionally dispatch execution in a single step. */
export async function commitComposerDraft(options: CommitComposerDraftOptions): Promise<CommitComposerDraftResult> {
  const { candidate, mode, position, hypothesisScope, expectedText, fetchVersion = datasetVersion, onSaved } = options;
  saveCanvasQuestionDraft(candidate, { position });
  await persistActiveCanvas();
  const current = useWorkbench.getState();
  if (current.projectId !== candidate.projectId) {
    throw new Error('画布已切换；请返回原画布核对保存的草稿。');
  }
  const savedNode = current.nodes.find(node => node.id === candidate.requestId);
  let saved = savedNode?.data.questionDraft;
  if (hypothesisScope) {
    if (current.source !== 'project' || current.readOnly || current.switchingProject || current.projectRecovery || current.dirty || !saved) {
      throw new Error('账本研究草稿尚未确认保存；未发送输入仍保留，请重试。');
    }
    const inspection = inspectCanvasDraft(saved, { ...current, projectId: candidate.projectId });
    if (inspection.reconciliation.length
      || (expectedText !== undefined && inspection.compilation.text !== expectedText)
      || JSON.stringify(saved.composition) !== JSON.stringify(candidate.composition)
      || JSON.stringify(saved.researchGoal) !== JSON.stringify(candidate.researchGoal)) {
      throw new Error('已保存草稿与本次预览不一致；未发送输入仍保留，请重新核对。');
    }
  }
  saved = saved ?? candidate;
  onSaved?.(saved);
  if (mode === 'save-only') {
    return { draft: saved, dispatched: false };
  }

  // If an evidence/precise draft is missing a dataset version, attempt an in-place
  // live version fetch so 「保存并执行」 remains single-step whenever host API is up.
  if (canvasDraftVersionIssue(saved) && !hypothesisScope && !saved.researchRevision?.verification) {
    const versionResult = await fetchAndApplyDraftDatasetVersion(candidate.requestId, fetchVersion);
    if (!versionResult.ok) {
      throw new Error(versionResult.error);
    }
    saved = versionResult.draft;
    await persistActiveCanvas();
  }

  const branchSend = supportsBranchFollowUp(saved)
    && (saved.intent === 'branch' || saved.intent === 'continue' || Boolean(saved.branchParentNodeId));
  if (branchSend) {
    const branchStatus = await requestBranchSend(candidate.requestId);
    return { draft: saved, dispatched: true, branchStatus };
  }
  await dispatchCanvasRequest(candidate.requestId, saved.contextText, saved);
  return { draft: saved, dispatched: true };
}
