import React, { type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { GUIDED_TUTORIAL_STEPS } from '../lib/guided-tutorial.ts';
import { resolveTablistArrowTarget } from '../lib/a11y.ts';

export interface GuidedTutorialStepperProps {
  readonly tutorialActive: boolean;
  readonly tutorialStep: number;
  readonly onSetStep: (index: number) => void;
  readonly onExit: () => void;
}

export const GuidedTutorialStepper: React.FC<GuidedTutorialStepperProps> = ({
  tutorialActive,
  tutorialStep,
  onSetStep,
  onExit,
}) => {
  if (!tutorialActive) return null;

  const currentStep = GUIDED_TUTORIAL_STEPS[tutorialStep] ?? GUIDED_TUTORIAL_STEPS[0];
  const stepCount = GUIDED_TUTORIAL_STEPS.length;
  const isLastStep = tutorialStep >= stepCount - 1;

  const handleDotsKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const rawIdx = (event.target as HTMLElement).dataset.tutorialStep;
    const currentIndex = rawIdx !== undefined ? Number(rawIdx) : tutorialStep;
    const next = resolveTablistArrowTarget(event.key, currentIndex, stepCount);
    if (next === null) return;
    event.preventDefault();
    onSetStep(next);
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-tutorial-step="${next}"]`)?.focus();
  };

  return (
    <div
      data-guided-tutorial-stepper=""
      role="region"
      aria-label="使用教程步骤条"
      className="wb-tutorial-stepper"
    >
      <div className="wb-tutorial-stepper-inner">
        <div className="wb-tutorial-header-info">
          <span className="wb-tutorial-title-badge">教程导览</span>
          <span className="wb-tutorial-counter">
            {tutorialStep + 1} / {stepCount}
          </span>
          <span className="wb-tutorial-step-name">{currentStep.title}</span>
        </div>

        <p className="wb-tutorial-description">{currentStep.description}</p>

        <div className="wb-tutorial-controls">
          <div
            className="wb-tutorial-dots"
            role="tablist"
            aria-label="教程步骤切换"
            onKeyDown={handleDotsKeyDown}
          >
            {GUIDED_TUTORIAL_STEPS.map((step, idx) => (
              <button
                key={step.id}
                type="button"
                role="tab"
                aria-selected={idx === tutorialStep}
                tabIndex={idx === tutorialStep ? 0 : -1}
                data-tutorial-step={idx}
                className={`wb-tutorial-dot ${idx === tutorialStep ? 'active' : ''}`}
                onClick={() => onSetStep(idx)}
                title={step.title}
              >
                {idx + 1}
              </button>
            ))}
          </div>

          <div className="wb-tutorial-action-buttons">
            <button
              type="button"
              data-tutorial-prev=""
              className="wb-tutorial-btn"
              disabled={tutorialStep <= 0}
              onClick={() => onSetStep(tutorialStep - 1)}
            >
              上一步
            </button>
            {!isLastStep ? (
              <button
                type="button"
                data-tutorial-next=""
                className="wb-tutorial-btn wb-tutorial-btn--primary"
                onClick={() => onSetStep(tutorialStep + 1)}
              >
                下一步
              </button>
            ) : null}
            <button
              type="button"
              data-tutorial-exit=""
              className={isLastStep
                ? 'wb-tutorial-btn wb-tutorial-btn--primary'
                : 'wb-tutorial-btn wb-tutorial-exit-btn'}
              onClick={onExit}
            >
              {isLastStep ? '完成教程' : '退出并开始使用'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
