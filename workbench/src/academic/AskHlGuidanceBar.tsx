import { useMemo } from 'react';
import { useWorkbench } from '../store.ts';
import {
  createRightPrefilledSkillDraft,
  parseAskHlGuidance,
  type AskHlRouteStep,
} from '../lib/academic/ask-hl-routes.ts';

export function AskHlGuidanceBar({
  nodeId,
  markdown,
  variant = 'compact',
}: {
  nodeId: string;
  markdown: string;
  variant?: 'compact' | 'drawer';
}) {
  const readOnly = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
  const notify = useWorkbench(state => state.notify);
  const guidance = useMemo(() => parseAskHlGuidance(markdown), [markdown]);

  if (guidance.steps.length === 0 && guidance.confusable === null) {
    return null;
  }

  const handleStepClick = (step: AskHlRouteStep) => {
    try {
      createRightPrefilledSkillDraft(nodeId, step);
    } catch (caught) {
      notify('error', caught instanceof Error ? caught.message : String(caught));
    }
  };

  return (
    <section
      className={`wb-ask-hl-guidance wb-ask-hl-guidance--${variant} nodrag nopan`}
      data-ask-hl-guidance={nodeId}
      aria-label="科研路线建议"
      onClick={event => event.stopPropagation()}
    >
      {guidance.steps.length > 0 ? (
        <div className="wb-ask-hl-steps">
          <div className="wb-ask-hl-heading">推荐下一步（点击向右新建预填节点）</div>
          <div className="wb-ask-hl-step-list">
            {guidance.steps.map((step, index) => (
              <button
                key={`${step.skill}:${step.title}:${index}`}
                type="button"
                className="wb-ask-hl-step-btn"
                data-ask-hl-step={step.skill}
                disabled={readOnly}
                title={step.prompt ? `/${step.skill} ${step.prompt}` : `/${step.skill}`}
                onClick={event => {
                  event.stopPropagation();
                  handleStepClick(step);
                }}
              >
                <code className="wb-ask-hl-step-skill">/{step.skill}</code>
                <span className="wb-ask-hl-step-title">{step.title}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {guidance.confusable ? (
        <div className="wb-ask-hl-confusable" data-ask-hl-confusable="" role="note">
          <strong className="wb-ask-hl-confusable-label">
            易混淆辨析
            {guidance.confusable.termA && guidance.confusable.termB
              ? ` · ${guidance.confusable.termA} vs ${guidance.confusable.termB}`
              : ''}
          </strong>
          <p className="wb-ask-hl-confusable-body">{guidance.confusable.explanation}</p>
        </div>
      ) : null}
    </section>
  );
}
