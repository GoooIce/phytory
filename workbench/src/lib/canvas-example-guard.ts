import type { CanvasQuestionDraft } from './canvas-drafts.ts';
import type { WorkbenchNode } from './model.ts';

/** An example may enter the real host only after an explicit version choice. */
export function assertExampleReadyForDispatch(node: WorkbenchNode, draft: CanvasQuestionDraft): void {
  const example = node.data.researchCanvasExample as { fixture?: unknown; native?: unknown } | undefined;
  if (example?.fixture !== true) return;
  const version = typeof draft.composition.datasetVersion === 'string' ? draft.composition.datasetVersion.trim() : '';
  if (example.native !== true || draft.exampleVersionRequired !== true || !version || version === 'not_recorded'
    || draft.exampleConfirmedDatasetVersion !== version) {
    throw new Error('请先准备实际研究并确认实际数据版本，再发送追问。');
  }
}
