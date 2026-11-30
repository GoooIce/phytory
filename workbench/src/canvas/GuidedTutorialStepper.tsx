import React from 'react';
import { GUIDED_TUTORIAL_STEPS } from '../lib/guided-tutorial.js';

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

  return (
    <div
      data-guided-tutorial-stepper=""
      role="region"
      aria-label="使用教程步骤条"
      className="wb-tutorial-stepper"
    >
      <div className="wb-tutorial-stepper-inner">
        <div className="wb-tutorial-header-info">
          <span className="wb-tutorial-title-badge">使用教程</span>
          <span className="wb-tutorial-counter">
            {tutorialStep + 1} / {stepCount}
          </span>
          <span className="wb-tutorial-step-name">{currentStep.title}</span>
        </div>

        <p className="wb-tutorial-description">{currentStep.description}</p>

        <div className="wb-tutorial-controls">
          <div className="wb-tutorial-dots" role="tablist" aria-label="教程步骤切换">
            {GUIDED_TUTORIAL_STEPS.map((step, idx) => (
              <button
                key={step.id}
                type="button"
                role="tab"
                aria-selected={idx === tutorialStep}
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
              className="wb-btn wb-btn-sm wb-tutorial-btn"
              disabled={tutorialStep <= 0}
              onClick={() => onSetStep(tutorialStep - 1)}
            >
              上一步
            </button>
            <button
              type="button"
              data-tutorial-next=""
              className="wb-btn wb-btn-sm wb-btn-primary wb-tutorial-btn"
              disabled={tutorialStep >= stepCount - 1}
              onClick={() => onSetStep(tutorialStep + 1)}
            >
              下一步
            </button>
            <button
              type="button"
              data-tutorial-exit=""
              className="wb-btn wb-btn-sm wb-tutorial-exit-btn"
              onClick={onExit}
            >
              退出并开始使用
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
