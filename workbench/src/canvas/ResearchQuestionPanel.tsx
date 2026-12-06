import { useMemo, useState } from 'react';
import { answerCanvasQuestion, cancelCanvasQuestion } from '../lib/canvas-turn/index.ts';
import type { canvasQuestionCard, ResearchQuestionAnswer } from '../lib/canvas-turn/index.ts';
import { researchQuestionReplyLimit } from '../lib/canvas-turn/index.ts';
import {
  buildRecommendedRoundAnswers,
  hasAnyRoundRecommendation,
  resolveQuestionRecommendation,
} from '../lib/session-qa-rounds.ts';
import { useWorkbench } from '../store.ts';

export function ResearchQuestionPanel({ card, projectId, nodeId, readOnly: readOnlyProp = false }: {
  card: NonNullable<ReturnType<typeof canvasQuestionCard>>; projectId: string; nodeId: string; readOnly?: boolean;
}) {
  const storeReadOnly = useWorkbench(state => state.readOnly || state.presentation || state.switchingProject);
  const archived = useWorkbench(state => Boolean(state.nodes.find(node => node.id === nodeId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeReadOnly || archived);
  const storageKey = `phytory.question-draft:${card.key}`;
  const empty = () => card.questions.map(question => ({ id: question.id, selected: [] as string[], custom: '' }));
  const [answers, setAnswers] = useState<ResearchQuestionAnswer[]>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      const saved = JSON.parse(raw ?? 'null');
      if (Array.isArray(saved) && saved.length === card.questions.length && saved.every((item, i) => item.id === card.questions[i].id
        && Array.isArray(item.selected) && item.selected.every((label: unknown) => typeof label === 'string') && typeof item.custom === 'string')) return saved;
    } catch { /* an unreadable local draft grants no authority */ }
    return empty();
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const hasRecommendations = useMemo(() => hasAnyRoundRecommendation(card.questions), [card.questions]);

  const update = (index: number, patch: Partial<ResearchQuestionAnswer>) => {
    if (readOnly) return;
    const next = answers.map((answer, i) => i === index ? { ...answer, ...patch } : answer);
    setAnswers(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); setError(undefined); }
    catch { setError('回复草稿保存失败；请保留当前页面'); }
  };
  const submit = async (overrideAnswers?: ResearchQuestionAnswer[]) => {
    if (readOnly || busy || !card.answerable) return;
    setBusy(true); setError(undefined);
    try { await answerCanvasQuestion(projectId, nodeId, card.key, overrideAnswers ?? answers); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { setBusy(false); }
  };
  const cancelRound = async () => {
    if (readOnly || busy || !card.answerable) return;
    setBusy(true); setError(undefined);
    try { await cancelCanvasQuestion(projectId, nodeId, card.key); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { setBusy(false); }
  };
  return <section aria-label="研究任务澄清" data-research-question={card.callId}>
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <h3>{card.answerable ? '需要你补充' : '澄清提问记录'}</h3>
      {card.answerable && hasRecommendations && !readOnly ? (
        <button
          type="button"
          className="wb-toolbar-btn wb-toolbar-btn--primary"
          disabled={readOnly || busy}
          data-research-question-accept-recommended=""
          onClick={() => {
            const rec = buildRecommendedRoundAnswers(card.questions);
            setAnswers(rec);
            void submit(rec);
          }}
        >
          按推荐采纳本轮
        </button>
      ) : null}
    </div>
    {card.questions.map((question, i) => {
      const rec = resolveQuestionRecommendation(question);
      return <fieldset key={question.id} disabled={readOnly || !card.answerable || busy}>
        <legend><strong>Q{i + 1}</strong> {question.question}</legend>
        {question.detail ? <p>{question.detail}</p> : null}
        {rec ? <p className="wb-qa-recommendation">推荐：{rec.labels.join('、')}{rec.rationale ? ` — ${rec.rationale}` : ''}</p> : null}
        {question.options?.map(option => <label className="wb-research-field" key={option.label}>
          <span><input type={question.multiSelect ? 'checkbox' : 'radio'} name={`${card.key}:${question.id}`} aria-label={option.label} aria-description={option.description}
            checked={answers[i].selected.includes(option.label)} onChange={event => update(i, { selected: question.multiSelect
              ? event.target.checked ? [...answers[i].selected, option.label] : answers[i].selected.filter(label => label !== option.label)
              : [option.label] })} />{option.label}</span>
          {option.description ? <small>{option.description}</small> : null}
        </label>)}
        <label className="wb-research-field"><span>补充说明{question.id.startsWith('explanation-choice:') ? '（最多1000字）' : ''}</span><textarea rows={2} maxLength={researchQuestionReplyLimit(question)} value={answers[i].custom ?? ''}
          onChange={event => update(i, { custom: event.target.value })} /></label>
        {question.id.startsWith('scope-confirm:') ? <small>确认范围时请留空；改变范围请选择“停止并修改”。</small> : null}
      </fieldset>;
    })}
    {card.answerable && !readOnly ? <div className="wb-confirm-actions">
      <button type="button" className="wb-toolbar-btn" disabled={readOnly || busy} data-research-question-cancel="" onClick={() => void cancelRound()}>取消本轮</button>
      <button type="button" className="wb-toolbar-btn" disabled={readOnly || busy} data-research-question-skip="" onClick={() => void submit(empty().map(({ id }) => ({ id, selected: [] })))}>跳过这些问题</button>
      <button type="button" className="wb-toolbar-btn wb-toolbar-btn--primary" disabled={readOnly || busy} data-research-question-answer="" onClick={() => void submit()}>提交回复并继续</button>
    </div> : <p>{readOnly ? '当前画布或节点为只读状态，不可提交回复。' : '此提问当前不可回答；请重新读取执行记录。过期回复不会另开执行。'}</p>}
    {error ? <p role="alert">{error}</p> : null}
  </section>;
}
