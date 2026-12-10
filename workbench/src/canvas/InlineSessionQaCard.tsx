import { useMemo, useState } from 'react';
import type { ResearchQuestionAnswer } from '../lib/canvas-turn/index.ts';
import {
  buildRecommendedRoundAnswers,
  hasAnyRoundRecommendation,
  resolveQuestionRecommendation,
  summarizeDecidedRound,
  type SessionQaRound,
} from '../lib/session-qa-rounds.ts';
import { getCollabAndGatesCopy } from '../lib/canvas-specialty-i18n.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import { useWorkbench } from '../store.ts';
import { emitOpenDrawer } from '../lib/host-environment-port.ts';

function buildEmptyAnswers(round: SessionQaRound): ResearchQuestionAnswer[] {
  return round.questions.map((q) => ({ id: q.id, selected: [], custom: '' }));
}

function ActiveRoundForm({
  nodeId,
  round,
  readOnly,
  locale,
  onSubmit,
  onCancel,
}: {
  nodeId: string;
  round: SessionQaRound;
  readOnly: boolean;
  locale: WorkbenchLocale;
  onSubmit: (key: string, callId: string, answers: ResearchQuestionAnswer[]) => Promise<void>;
  onCancel?: (key: string, callId: string) => Promise<void>;
}) {
  const copy = getCollabAndGatesCopy(locale).inlineQa;
  const [answers, setAnswers] = useState<ResearchQuestionAnswer[]>(() => buildEmptyAnswers(round));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canAcceptRecommended = useMemo(() => hasAnyRoundRecommendation(round.questions), [round.questions]);

  const updateAnswer = (index: number, patch: Partial<ResearchQuestionAnswer>) => {
    if (readOnly) return;
    setAnswers((prev) => prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
  };

  const submitBatch = async (batch: ResearchQuestionAnswer[]) => {
    if (readOnly || busy || !round.answerable) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(round.key, round.callId, batch);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  const handleAdoptRecommended = async () => {
    if (readOnly) return;
    const recommended = buildRecommendedRoundAnswers(round.questions);
    setAnswers(recommended);
    await submitBatch(recommended);
  };

  const handleCancel = async () => {
    if (readOnly || busy || !round.answerable || !onCancel) return;
    setBusy(true);
    setError(null);
    try {
      await onCancel(round.key, round.callId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="wb-qa-active-round"
      data-qa-active-round={round.roundIndex}
      data-qa-call-id={round.callId}
    >
      <div className="wb-qa-round-head">
        <strong>{copy.roundHeading(round.roundIndex)}</strong>
        {canAcceptRecommended && round.answerable && !readOnly ? (
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            data-qa-accept-recommended={nodeId}
            disabled={readOnly || busy}
            onClick={() => void handleAdoptRecommended()}
          >
            {busy ? copy.adoptingBtn : copy.adoptRecommendedBtn}
          </button>
        ) : null}
      </div>
      <div className="wb-qa-questions">
        {round.questions.map((question, qIndex) => {
          const rec = resolveQuestionRecommendation(question);
          const current = answers[qIndex] ?? { id: question.id, selected: [], custom: '' };
          const qLabel = `Q${qIndex + 1}`;
          return (
            <fieldset
              key={question.id}
              className="wb-qa-fieldset"
              disabled={readOnly || !round.answerable || busy}
              data-qa-question-id={question.id}
            >
              <legend className="wb-qa-legend">
                <span className="wb-qa-qnum" data-qa-question-number={qLabel}>{qLabel}</span>
                <span>{question.question}</span>
              </legend>
              {question.detail ? <p className="wb-qa-detail">{question.detail}</p> : null}
              {rec ? (
                <div className="wb-qa-recommendation" data-qa-recommendation={question.id}>
                  <strong>{copy.recommendedPrefix}{rec.labels.join(copy.listSep)}</strong>
                  {rec.rationale ? <span> — {rec.rationale}</span> : null}
                </div>
              ) : null}
              {question.domainProposals && question.domainProposals.length > 0 ? (
                <div className="wb-qa-domain-preview" data-qa-domain-preview={question.id}>
                  {question.domainProposals.map((prop, pIdx) => (
                    <div key={prop.id ?? `${question.id}-dp-${pIdx}`}>
                      <div className="wb-qa-domain-preview-head">
                        {prop.target === 'glossary'
                          ? copy.proposedGlossary(prop.term ?? '')
                          : copy.proposedAdr(prop.adrTitle ?? '')}
                      </div>
                      <div>
                        {prop.target === 'glossary' ? prop.definition : prop.adrDecision}
                      </div>
                      {prop.target === 'glossary' && prop.avoid && (Array.isArray(prop.avoid) ? prop.avoid.length > 0 : Boolean(prop.avoid)) ? (
                        <div className="wb-qa-domain-preview-avoid">
                          _Avoid_: {Array.isArray(prop.avoid) ? prop.avoid.join(copy.listSep) : prop.avoid}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}
              {question.options && question.options.length > 0 ? (
                <div className="wb-qa-options">
                  {question.options.map((option) => {
                    const isChecked = current.selected.includes(option.label);
                    const isRecommended = rec?.labels.includes(option.label) ?? false;
                    return (
                      <label
                        key={option.label}
                        className={`wb-qa-option${isChecked ? ' is-selected' : ''}${isRecommended ? ' is-recommended' : ''}`}
                      >
                        <input
                          type={question.multiSelect ? 'checkbox' : 'radio'}
                          name={`${round.key}:${question.id}`}
                          aria-label={option.label}
                          checked={isChecked}
                          onChange={(event) => {
                            const nextSelected = question.multiSelect
                              ? event.target.checked
                                ? [...current.selected, option.label]
                                : current.selected.filter((label) => label !== option.label)
                              : [option.label];
                            updateAnswer(qIndex, { selected: nextSelected });
                          }}
                        />
                        <span className="wb-qa-option-body">
                          <span className="wb-qa-option-label">
                            {option.label}
                            {isRecommended ? <em className="wb-qa-rec-tag">{copy.recommendedTag}</em> : null}
                          </span>
                          {option.description ? <small>{option.description}</small> : null}
                        </span>
                      </label>
                    );
                  })}
                </div>
              ) : null}
              <label className="wb-qa-custom">
                <span>{copy.customLabel}</span>
                <textarea
                  rows={2}
                  data-qa-custom-input={question.id}
                  placeholder={copy.customPlaceholder}
                  value={current.custom ?? ''}
                  onChange={(event) => updateAnswer(qIndex, { custom: event.target.value })}
                />
              </label>
            </fieldset>
          );
        })}
      </div>
      {round.answerable && !readOnly ? (
        <div className="wb-qa-actions">
          {onCancel ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-qa-cancel-round={nodeId}
              disabled={readOnly || busy}
              onClick={() => void handleCancel()}
            >
              {copy.cancelRoundBtn}
            </button>
          ) : null}
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            data-qa-submit-round={nodeId}
            disabled={readOnly || busy}
            onClick={() => void submitBatch(answers)}
          >
            {busy ? copy.submittingBtn : copy.submitRoundBtn}
          </button>
        </div>
      ) : null}
      {error ? <p role="alert" className="wb-qa-error">{error}</p> : null}
    </div>
  );
}

export function InlineSessionQaCard({
  nodeId,
  rounds,
  readOnly: readOnlyProp,
  onSubmitAnswer,
  onCancelQuestion,
}: {
  nodeId: string;
  rounds: readonly SessionQaRound[];
  readOnly?: boolean;
  onSubmitAnswer: (key: string, callId: string, answers: ResearchQuestionAnswer[]) => Promise<void>;
  onCancelQuestion?: (key: string, callId: string) => Promise<void>;
}) {
  const locale = useWorkbench((s) => s.locale);
  const copy = getCollabAndGatesCopy(locale).inlineQa;
  const storeReadOnly = useWorkbench((s) => s.readOnly || s.presentation || s.switchingProject);
  const archived = useWorkbench((s) => Boolean(s.nodes.find((n) => n.id === nodeId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeReadOnly || archived);
  if (rounds.length === 0) return null;

  const activeRound = rounds.find((r) => r.status === 'open' && r.answerable) ?? null;
  const pastRounds = rounds.filter((r) => r !== activeRound);

  const openQaDrawer = () => {
    useWorkbench.getState().select(nodeId);
    emitOpenDrawer({ nodeId, tab: 'qa' });
  };

  return (
    <section
      className="wb-inline-qa nodrag nopan"
      aria-label={copy.ariaLabel}
      data-inline-session-qa={nodeId}
      onClick={(event) => event.stopPropagation()}
    >
      {pastRounds.length > 0 ? (
        <details className="wb-qa-decided-strip" data-qa-decided-strip={nodeId}>
          <summary>
            <span>{copy.decidedStripHeading(pastRounds.length)}</span>
            <button
              type="button"
              className="wb-link-btn"
              data-qa-open-drawer={nodeId}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                openQaDrawer();
              }}
            >
              {copy.openDrawerBtn}
            </button>
          </summary>
          <ul className="wb-qa-decided-list">
            {pastRounds.map((round) => (
              <li key={round.callId} data-qa-decided-round={round.roundIndex}>
                {summarizeDecidedRound(round, locale)}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {activeRound ? (
        <ActiveRoundForm
          key={activeRound.callId}
          nodeId={nodeId}
          round={activeRound}
          readOnly={readOnly}
          locale={locale}
          onSubmit={onSubmitAnswer}
          onCancel={onCancelQuestion}
        />
      ) : null}
    </section>
  );
}

/** Full read-only multi-turn Q&A history for the Right Drawer. */
export function SessionQaDrawerHistory({
  rounds,
}: {
  rounds: readonly SessionQaRound[];
}) {
  const locale = useWorkbench((s) => s.locale);
  const copy = getCollabAndGatesCopy(locale).inlineQa;
  if (rounds.length === 0) {
    return <p style={{ color: 'var(--color-ink-muted)', fontSize: 13 }}>{copy.drawerEmpty}</p>;
  }
  return (
    <div className="wb-qa-drawer-history" data-drawer-qa-history="">
      {rounds.map((round) => (
        <section
          key={round.callId}
          className="wb-qa-drawer-round"
          data-drawer-qa-round={round.roundIndex}
        >
          <header className="wb-qa-drawer-round-head">
            <strong>{copy.drawerRoundTitle(round.roundIndex)}</strong>
            <span className={`wb-pill wb-pill--${round.status === 'recorded' ? 'validated' : round.status === 'cancelled' ? 'archived' : 'pending'}`}>
              {round.status === 'recorded' ? copy.statusRecorded : round.status === 'cancelled' ? copy.statusCancelled : round.status === 'open' ? copy.statusOpen : round.status}
            </span>
          </header>
          {round.questions.map((q, idx) => {
            const rec = resolveQuestionRecommendation(q);
            const ans = round.answers?.find((a) => a.id === q.id);
            return (
              <div key={q.id} className="wb-qa-drawer-item">
                <div className="wb-qa-drawer-q">
                  <span className="wb-qa-qnum">Q{idx + 1}</span>
                  <span>{q.question}</span>
                </div>
                {rec ? (
                  <div className="wb-qa-drawer-rec">
                    {copy.drawerRecPrefix}{rec.labels.join(copy.listSep)}{rec.rationale ? copy.drawerRecRationale(rec.rationale) : ''}
                  </div>
                ) : null}
                <div className="wb-qa-drawer-ans">
                  <strong>{copy.drawerAnswerPrefix}</strong>
                  {ans
                    ? ([...ans.selected, ...(ans.custom?.trim() ? [copy.drawerCustomPrefix(ans.custom.trim())] : [])].join(copy.drawerAnswerSep) || copy.drawerSkipped)
                    : copy.drawerUnanswered}
                </div>
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}
