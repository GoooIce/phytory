import { useWorkbench } from '../store.ts';
import { openResearchCanvasQuestion, researchCanvasQuestions, type ResearchCanvasFollowUp } from '../lib/research-canvas-examples.ts';

/** Prototype floating open-questions bubble anchored below the card; opening never starts a request. */
export function ResearchCanvasQuestions({ nodeId, readOnly: readOnlyProp }: { nodeId: string; readOnly?: boolean }) {
  const nodes = useWorkbench(state => state.nodes);
  const storeBlocked = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
  const node = nodes.find(item => item.id === nodeId);
  const readOnly = Boolean(readOnlyProp || storeBlocked || node?.data.archived);
  const questions = node ? researchCanvasQuestions(node, nodes) : [];
  if (!questions.length) return null;
  return (
    <details
      className="wb-open-questions research-canvas-questions nodrag nopan nowheel"
      data-research-canvas-questions={nodeId}
      onClick={event => event.stopPropagation()}
    >
      <summary aria-label={`待解决问题 ${questions.length}`} title={`待解决问题 · ${questions.length} 项`}>
        <svg className="wb-question-bubble-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 3.5h12a3.5 3.5 0 0 1 3.5 3.5v7.5A3.5 3.5 0 0 1 18 18h-5.8L7.5 21v-3H6a3.5 3.5 0 0 1-3.5-3.5V7A3.5 3.5 0 0 1 6 3.5Z" />
          <path d="M9.75 9.25a2.25 2.25 0 1 1 3.1 2.08c-.65.28-1.1.73-1.1 1.42v.35" />
          <circle cx="11.75" cy="15.3" r=".6" fill="currentColor" stroke="none" />
        </svg>
        <span className="wb-open-questions-label">待解决问题 · {questions.length}</span>
        <svg className="wb-open-questions-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </summary>
      <ul>
        {questions.map(item => {
          const branch = nodes.find(candidate => {
            const follow = candidate.data.researchCanvasFollowUp as ResearchCanvasFollowUp | undefined;
            return !candidate.data.archived && follow?.version === 1 && follow.sourceNodeId === nodeId && follow.key === item.key;
          });
          return (
            <li key={item.key}>
              <span>{item.label}</span>
              <button
                type="button"
                className="wb-toolbar-btn wb-open-question-btn"
                data-research-canvas-question-key={item.key}
                disabled={readOnly}
                onClick={event => {
                  event.stopPropagation();
                  if (readOnly) return;
                  try { openResearchCanvasQuestion(nodeId, item.key); }
                  catch (error) { useWorkbench.getState().notify('error', String(error)); }
                }}
              >
                {branch ? '查看分支' : '开始追问'}
              </button>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
