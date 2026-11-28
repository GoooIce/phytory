import { useWorkbench } from '../store.ts';
import { saveBranchQuestionText } from './canvas-branch-references.ts';
import { researchCanvasExample } from './research-canvas-examples.ts';
import type { CanvasQuestionDraft } from './canvas-drafts.ts';

export function confirmedExampleVersion(draft: CanvasQuestionDraft, liveVersion: string | null, previous?: string): string | undefined {
  const version = draft.composition.datasetVersion;
  return version && (liveVersion === version || previous === version) ? version : undefined;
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
