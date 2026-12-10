import React, { type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { GUIDED_TUTORIAL_STEPS } from '../lib/guided-tutorial.ts';
import { resolveTablistArrowTarget } from '../lib/a11y.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import { useWorkbench } from '../store.ts';

export interface GuidedTutorialStepperProps {
  readonly tutorialActive: boolean;
  readonly tutorialStep: number;
  readonly locale?: WorkbenchLocale;
  readonly onSetStep: (index: number) => void;
  readonly onExit: () => void;
}

export const GuidedTutorialStepper: React.FC<GuidedTutorialStepperProps> = ({
  tutorialActive,
  tutorialStep,
  locale: localeProp,
  onSetStep,
  onExit,
}) => {
  const storeLocale = useWorkbench((state) => state.locale);
  if (!tutorialActive) return null;

  const isEn = (localeProp ?? storeLocale) === 'en';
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
      aria-label={isEn ? 'Guided tutorial steps' : '使用教程步骤条'}
      className="wb-tutorial-stepper"
    >
      <div className="wb-tutorial-stepper-inner">
        <div className="wb-tutorial-header-info">
          <span className="wb-tutorial-title-badge">{isEn ? 'Guided Tutorial' : '教程导览'}</span>
          <span className="wb-tutorial-counter">
            {tutorialStep + 1} / {stepCount}
          </span>
          <span className="wb-tutorial-step-name">{isEn ? currentStep.titleEn : currentStep.title}</span>
        </div>

        <p className="wb-tutorial-description">{isEn ? currentStep.descriptionEn : currentStep.description}</p>

        <div className="wb-tutorial-controls">
          <div
            className="wb-tutorial-dots"
            role="tablist"
            aria-label={isEn ? 'Tutorial step selector' : '教程步骤切换'}
            onKeyDown={handleDotsKeyDown}
          >
            {GUIDED_TUTORIAL_STEPS.map((step, idx) => {
              const stepTitle = isEn ? step.titleEn : step.title;
              return (
                <button
                  key={step.id}
                  type="button"
                  role="tab"
                  aria-selected={idx === tutorialStep}
                  aria-label={isEn ? `Step ${idx + 1}: ${stepTitle}` : `第 ${idx + 1} 步：${stepTitle}`}
                  tabIndex={idx === tutorialStep ? 0 : -1}
                  data-tutorial-step={idx}
                  className={`wb-tutorial-dot ${idx === tutorialStep ? 'active' : ''}`}
                  onClick={() => onSetStep(idx)}
                  data-tooltip={stepTitle}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>

          <div className="wb-tutorial-action-buttons">
            <button
              type="button"
              data-tutorial-prev=""
              className="wb-tutorial-btn"
              disabled={tutorialStep <= 0}
              onClick={() => onSetStep(tutorialStep - 1)}
            >
              {isEn ? 'Previous' : '上一步'}
            </button>
            {!isLastStep ? (
              <button
                type="button"
                data-tutorial-next=""
                className="wb-tutorial-btn wb-tutorial-btn--primary"
                onClick={() => onSetStep(tutorialStep + 1)}
              >
                {isEn ? 'Next' : '下一步'}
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
              {isLastStep
                ? (isEn ? 'Finish tutorial' : '完成教程')
                : (isEn ? 'Exit & start' : '退出并开始使用')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
