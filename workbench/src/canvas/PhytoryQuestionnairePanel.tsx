/**
 * Discovery Questionnaire (`/to-questionnaire`) interactive panel (Spec #33, Ticket #47).
 *
 * Flow:
 * 1. 1–2 round sender interview -> persist `.phytory/artifacts/questionnaires/<slug>.md`
 * 2. Lifecycle chip `drafted -> sent -> returned -> processed` + one-click copy/export
 * 3. Returned response parsing -> facts & gaps ONLY (zero silent work-item mutation)
 * 4. Explicit-promotion-only buttons -> backfill/resolve decision, advance triage, or append Workspace Wiki
 */
import { useEffect, useState } from 'react';
import {
  QUESTIONNAIRE_STATUSES,
  buildQuestionnaireExportText,
  type QuestionnaireRecord,
  type QuestionnaireStatus,
} from '../../../packages/workbench-protocols/src/phytory-questionnaire-contract.mjs';
import { writeClipboardText } from '../lib/browser-compat.ts';
import { usePhytoryCollabUi } from '../lib/phytory-collab-ui-store.ts';
import {
  QUESTIONNAIRE_STATUS_LABELS,
  buildInterviewQuestionsFromLines,
  createPhytoryQuestionnaire,
  fetchPhytoryQuestionnaire,
  listPhytoryQuestionnaires,
  promotePhytoryQuestionnaire,
  submitPhytoryQuestionnaireResponse,
  updatePhytoryQuestionnaireStatus,
} from '../lib/phytory-questionnaire-client.ts';
import { fetchPhytorySnapshot } from '../lib/phytory-work-client.ts';
import { useWorkbench } from '../store.ts';

function statusIndex(status: QuestionnaireStatus): number {
  return QUESTIONNAIRE_STATUSES.indexOf(status);
}

export function PhytoryQuestionnairePanel() {
  const target = usePhytoryCollabUi((state) => state.questionnaireTarget);
  const closeQuestionnaire = usePhytoryCollabUi((state) => state.closeQuestionnaire);
  const upsertQuestionnaireCache = usePhytoryCollabUi((state) => state.upsertQuestionnaireCache);
  const setQuestionnairesForWorkItem = usePhytoryCollabUi((state) => state.setQuestionnairesForWorkItem);

  const workspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const phytorySnapshot = useWorkbench((state) => state.phytorySnapshot);
  const applyPhytorySnapshot = useWorkbench((state) => state.applyPhytorySnapshot);
  const notify = useWorkbench((state) => state.notify);

  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState<QuestionnaireRecord | null>(null);
  const [exportMarkdown, setExportMarkdown] = useState('');
  const [existingList, setExistingList] = useState<QuestionnaireRecord[]>([]);

  // 1–2 round inline sender interview state
  const [interviewRound, setInterviewRound] = useState<1 | 2>(1);
  const [title, setTitle] = useState('');
  const [recipient, setRecipient] = useState('');
  const [goal, setGoal] = useState('');
  const [questionsText, setQuestionsText] = useState('');
  const [contextSummary, setContextSummary] = useState('');

  // Returned response & explicit promotion controls
  const [replyInput, setReplyInput] = useState('');
  const [triageNextState, setTriageNextState] = useState<'ready-for-agent' | 'ready-for-human'>('ready-for-agent');
  const [wikiTopic, setWikiTopic] = useState('collaborator-findings');
  const [wikiSummary, setWikiSummary] = useState('');

  useEffect(() => {
    if (!target || !workspaceId) return;
    let cancelled = false;
    setLoading(true);
    setActive(null);
    setInterviewRound(1);
    setTitle(`征询：${target.workItemTitle}`);
    setRecipient('');
    setGoal('');
    setQuestionsText('');
    setContextSummary('');
    setReplyInput('');
    setWikiSummary(`问卷核实：${target.workItemTitle}`);

    const load = async () => {
      try {
        if (target.existingSlug) {
          const res = await fetchPhytoryQuestionnaire(workspaceId, target.existingSlug);
          if (cancelled) return;
          setActive(res.questionnaire);
          setExportMarkdown(res.exportMarkdown);
          setReplyInput(res.questionnaire.responseText ?? '');
          upsertQuestionnaireCache(res.questionnaire);
        } else if (target.workItemId) {
          const list = await listPhytoryQuestionnaires(workspaceId, target.workItemId);
          if (cancelled) return;
          setExistingList(list);
          setQuestionnairesForWorkItem(target.workItemId, list);
        }
      } catch (error) {
        if (!cancelled) {
          notify('error', error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [target, workspaceId, notify, upsertQuestionnaireCache, setQuestionnairesForWorkItem]);

  if (!target) return null;

  const refreshWorkspaceSnapshot = async () => {
    if (!workspaceId) return;
    try {
      const snap = await fetchPhytorySnapshot(workspaceId);
      applyPhytorySnapshot(snap);
    } catch {
      /* snapshot SSE will still catch up */
    }
  };

  const handleCreateDraft = async () => {
    if (!workspaceId) {
      notify('error', '请先绑定并初始化本地工作区');
      return;
    }
    const questions = buildInterviewQuestionsFromLines(questionsText);
    if (!recipient.trim() || !goal.trim() || questions.length === 0) {
      notify('error', '请填写收件人、征询目标以及至少 1 个具体问题');
      return;
    }
    setBusy(true);
    try {
      const res = await createPhytoryQuestionnaire(workspaceId, {
        title: title.trim() || `征询：${target.workItemTitle}`,
        recipient: recipient.trim(),
        goal: goal.trim(),
        workItemId: target.workItemId,
        workItemKind: target.workItemKind,
        sourceNodeId: target.sourceNodeId ?? null,
        contextSummary: contextSummary.trim(),
        interviewRounds: interviewRound,
        questions,
      });
      setActive(res.questionnaire);
      setExportMarkdown(res.exportMarkdown);
      upsertQuestionnaireCache(res.questionnaire);
      await refreshWorkspaceSnapshot();
      notify('success', `已落盘发现问卷：${res.questionnaire.relativePath}`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyExport = async () => {
    const text = exportMarkdown || (active ? buildQuestionnaireExportText(active) : '');
    if (!text) return;
    await writeClipboardText(text);
    notify('success', '已复制发现问卷 Markdown，可直接发送给外部合作者');
  };

  const handleDownloadExport = () => {
    if (!active) return;
    const text = exportMarkdown || buildQuestionnaireExportText(active);
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${active.slug}.md`;
    a.click();
    URL.revokeObjectURL(url);
    notify('info', `已导出 ${active.slug}.md`);
  };

  const handleMarkSent = async () => {
    if (!workspaceId || !active) return;
    setBusy(true);
    try {
      const res = await updatePhytoryQuestionnaireStatus(workspaceId, active.slug, 'sent');
      setActive(res.questionnaire);
      setExportMarkdown(res.exportMarkdown);
      upsertQuestionnaireCache(res.questionnaire);
      await refreshWorkspaceSnapshot();
      notify('success', '问卷状态已更新为「已发出 (sent)」');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handleParseReply = async () => {
    if (!workspaceId || !active) return;
    if (!replyInput.trim()) {
      notify('error', '请先粘贴合作者的回复内容');
      return;
    }
    setBusy(true);
    try {
      const res = await submitPhytoryQuestionnaireResponse(workspaceId, active.slug, replyInput);
      setActive(res.questionnaire);
      upsertQuestionnaireCache(res.questionnaire);
      await refreshWorkspaceSnapshot();
      notify(
        'info',
        `已解析 ${res.parsed.facts.length} 条事实与 ${res.parsed.gaps.length} 项留白（未静默改动任何工作项）`,
      );
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const handlePromote = async (
    action: 'decision_backfill' | 'decision_resolve' | 'triage_advance' | 'wiki_append',
    overrideTargetId?: string,
  ) => {
    if (!workspaceId || !active) return;
    setBusy(true);
    try {
      const res = await promotePhytoryQuestionnaire(workspaceId, active.slug, {
        action,
        targetWorkItemId: overrideTargetId ?? active.workItemId,
        ...(action === 'triage_advance' ? { nextState: triageNextState } : {}),
        ...(action === 'wiki_append'
          ? {
              wikiTopic: wikiTopic.trim() || 'collaborator-findings',
              summary: wikiSummary.trim() || active.title,
            }
          : {}),
      });
      setActive(res.questionnaire);
      upsertQuestionnaireCache(res.questionnaire);
      await refreshWorkspaceSnapshot();
      notify('success', `显式升格已完成：${res.promotion.summary}`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const linkedTriageItems = (phytorySnapshot?.workItems ?? []).filter((item) => item.kind === 'triage');
  const linkedDecisionItems = (phytorySnapshot?.workItems ?? []).filter((item) => item.kind === 'decision');

  return (
    <aside
      className="wb-collab-drawer nodrag nopan"
      data-questionnaire-panel=""
      aria-label="发现问卷面板"
    >
      <header className="wb-collab-head">
        <div className="wb-collab-head-title">
          <strong>发现问卷（/to-questionnaire）</strong>
          <span className="wb-collab-head-sub">
            锚定节点：{target.workItemTitle}{target.workItemId ? ` (${target.workItemId})` : ''}
          </span>
        </div>
        <button
          type="button"
          className="wb-toolbar-btn"
          data-questionnaire-close=""
          onClick={closeQuestionnaire}
        >
          关闭
        </button>
      </header>

      <div className="wb-collab-body">
        {loading ? <p>正在读取发现问卷…</p> : null}

        {!loading && !active ? (
          <>
            {existingList.length > 0 ? (
              <section className="wb-collab-section">
                <div className="wb-collab-section-head">
                  <span>该节点已有关联问卷（{existingList.length}）</span>
                </div>
                <div className="wb-collab-row">
                  {existingList.map((item) => (
                    <button
                      key={item.slug}
                      type="button"
                      className="wb-work-q-chip"
                      data-q-open-existing={item.slug}
                      data-q-status={item.status}
                      onClick={() => {
                        setActive(item);
                        setExportMarkdown(buildQuestionnaireExportText(item));
                        setReplyInput(item.responseText ?? '');
                      }}
                    >
                      <span>{item.title}</span>
                      <span>· {QUESTIONNAIRE_STATUS_LABELS[item.status]}</span>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}

            <section className="wb-collab-section" data-questionnaire-interview-round={String(interviewRound)}>
              <div className="wb-collab-section-head">
                <span>发问方访谈（第 {interviewRound} / 2 轮）</span>
                <span className="wb-collab-pill">仅 1–2 轮收敛问题</span>
              </div>

              {interviewRound === 1 ? (
                <>
                  <div className="wb-collab-field">
                    <label htmlFor="wb-q-title">问卷标题</label>
                    <input
                      id="wb-q-title"
                      className="wb-collab-input"
                      data-q-input="title"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="例如：2026-09 批次仪器维护与内标口径核实"
                    />
                  </div>
                  <div className="wb-collab-field">
                    <label htmlFor="wb-q-recipient">收件人（合作者 / 导师 / 平台负责人）</label>
                    <input
                      id="wb-q-recipient"
                      className="wb-collab-input"
                      data-q-input="recipient"
                      value={recipient}
                      onChange={(e) => setRecipient(e.target.value)}
                      placeholder="例如：李工（质谱平台）"
                    />
                  </div>
                  <div className="wb-collab-field">
                    <label htmlFor="wb-q-goal">要拍板的决策或要核实的事实</label>
                    <input
                      id="wb-q-goal"
                      className="wb-collab-input"
                      data-q-input="goal"
                      value={goal}
                      onChange={(e) => setGoal(e.target.value)}
                      placeholder="例如：确认保留时间右移原因，决定是否重新校正内标"
                    />
                  </div>
                  <div className="wb-collab-field">
                    <label htmlFor="wb-q-questions">核心问题（每行 1 题，末尾加「（选填）」可标为选填）</label>
                    <textarea
                      id="wb-q-questions"
                      className="wb-collab-textarea"
                      data-q-input="questions"
                      value={questionsText}
                      onChange={(e) => setQuestionsText(e.target.value)}
                      placeholder={'1. 进样针是否在 9 月 10 日更换过？\n2. 内标批次是否调整？\n3. 能否提供同日空白对照图谱？（选填）'}
                    />
                  </div>
                  <div className="wb-collab-row">
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      data-q-next-round=""
                      onClick={() => setInterviewRound(2)}
                    >
                      进入第 2 轮补齐背景
                    </button>
                    <button
                      type="button"
                      className="wb-toolbar-btn wb-toolbar-btn--primary"
                      data-q-create-draft=""
                      disabled={busy}
                      onClick={() => void handleCreateDraft()}
                    >
                      {busy ? '落盘中…' : '落盘生成发现问卷'}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="wb-collab-field">
                    <label htmlFor="wb-q-context">给合作者的背景说明（第 2 轮收口）</label>
                    <textarea
                      id="wb-q-context"
                      className="wb-collab-textarea"
                      data-q-input="context"
                      value={contextSummary}
                      onChange={(e) => setContextSummary(e.target.value)}
                      placeholder="简明交代问题背景，让对方不用翻仓库也能直接作答。"
                    />
                  </div>
                  <div className="wb-collab-banner wb-collab-banner--info">
                    <span>收件人：{recipient || '未填'} · 共 {buildInterviewQuestionsFromLines(questionsText).length} 个问题</span>
                  </div>
                  <div className="wb-collab-row">
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      onClick={() => setInterviewRound(1)}
                    >
                      返回第 1 轮修改
                    </button>
                    <button
                      type="button"
                      className="wb-toolbar-btn wb-toolbar-btn--primary"
                      data-q-create-draft=""
                      disabled={busy}
                      onClick={() => void handleCreateDraft()}
                    >
                      {busy ? '落盘中…' : '确认并落盘问卷'}
                    </button>
                  </div>
                </>
              )}
            </section>
          </>
        ) : null}

        {!loading && active ? (
          <>
            <section className="wb-collab-section" data-q-active-slug={active.slug} data-q-active-status={active.status}>
              <div className="wb-collab-section-head">
                <span>{active.title}</span>
                <span className="wb-collab-pill">{active.relativePath}</span>
              </div>

              <div className="wb-collab-pipeline" data-q-status-pipeline="">
                {QUESTIONNAIRE_STATUSES.map((st, idx) => {
                  const curIdx = statusIndex(active.status);
                  const cls = idx < curIdx ? 'is-done' : idx === curIdx ? 'is-active' : '';
                  return (
                    <span key={st} className={`wb-collab-stage ${cls}`} data-q-stage={st}>
                      {st} · {QUESTIONNAIRE_STATUS_LABELS[st]}
                    </span>
                  );
                })}
              </div>

              <div className="wb-collab-row">
                <button type="button" className="wb-toolbar-btn" data-q-copy-export="" onClick={() => void handleCopyExport()}>
                  复制问卷 Markdown
                </button>
                <button type="button" className="wb-toolbar-btn" data-q-download-export="" onClick={handleDownloadExport}>
                  导出 .md
                </button>
                {active.status === 'drafted' ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-toolbar-btn--primary"
                    data-q-mark-sent=""
                    disabled={busy}
                    onClick={() => void handleMarkSent()}
                  >
                    标记已发出 (sent)
                  </button>
                ) : null}
              </div>
            </section>

            <section className="wb-collab-section">
              <div className="wb-collab-section-head">
                <span>回收合作者填答并解析</span>
                <span className="wb-collab-pill wb-collab-pill--safe">不静默改写工作项</span>
              </div>
              <textarea
                className="wb-collab-textarea"
                data-q-reply-input=""
                value={replyInput}
                onChange={(e) => setReplyInput(e.target.value)}
                placeholder={'粘贴合作者按 Q1/Q2 回复的内容，例如：\nQ1: 已在 9 月 10 日更换新批次进样针\nQ2: 待确认'}
              />
              <div className="wb-collab-row">
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-q-parse-reply=""
                  disabled={busy}
                  onClick={() => void handleParseReply()}
                >
                  {busy ? '解析中…' : '解析事实与留白'}
                </button>
              </div>
            </section>

            {(active.facts && active.facts.length > 0) || (active.gaps && active.gaps.length > 0) ? (
              <section className="wb-collab-section" data-q-parsed-results="">
                <div className="wb-collab-section-head">
                  <span>解析结果（事实 {active.facts?.length ?? 0} · 留白 {active.gaps?.length ?? 0}）</span>
                </div>
                <div className="wb-collab-banner wb-collab-banner--info">
                  <span>以下解析结果尚未改动任何工作项或工作区百科。确认无误后，请手动点击下方的显式升格按钮写盘。</span>
                </div>

                {active.facts && active.facts.length > 0 ? (
                  <div>
                    <strong style={{ fontSize: 12 }}>已确认事实</strong>
                    <ul className="wb-collab-list" data-q-facts-list="">
                      {active.facts.map((fact) => (
                        <li key={fact.questionId}>
                          <strong>{fact.questionId.toUpperCase()}</strong>：{fact.summary}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {active.gaps && active.gaps.length > 0 ? (
                  <div>
                    <strong style={{ fontSize: 12 }}>仍未回答的留白</strong>
                    <ul className="wb-collab-list" data-q-gaps-list="">
                      {active.gaps.map((gap) => (
                        <li key={gap.questionId}>
                          <strong>{gap.questionId.toUpperCase()}</strong>：{gap.prompt}（{gap.reason}）
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <div className="wb-collab-section" style={{ background: '#fafaf9' }} data-q-promotion-actions="">
                  <div className="wb-collab-section-head">
                    <span>显式升格操作（点击才原子写盘）</span>
                  </div>

                  {(active.workItemKind === 'decision' || linkedDecisionItems.length > 0) ? (
                    <div className="wb-collab-row">
                      <button
                        type="button"
                        className="wb-toolbar-btn"
                        data-q-promote="decision_backfill"
                        disabled={busy}
                        onClick={() => void handlePromote(
                          'decision_backfill',
                          active.workItemKind === 'decision' ? (active.workItemId ?? undefined) : linkedDecisionItems[0]?.id,
                        )}
                      >
                        回填事实到决策票
                      </button>
                      <button
                        type="button"
                        className="wb-toolbar-btn wb-toolbar-btn--primary"
                        data-q-promote="decision_resolve"
                        disabled={busy}
                        onClick={() => void handlePromote(
                          'decision_resolve',
                          active.workItemKind === 'decision' ? (active.workItemId ?? undefined) : linkedDecisionItems[0]?.id,
                        )}
                      >
                        回填并结案决策票
                      </button>
                    </div>
                  ) : null}

                  {(active.workItemKind === 'triage' || linkedTriageItems.length > 0) ? (
                    <div className="wb-collab-row">
                      <select
                        className="wb-collab-select"
                        style={{ width: 'auto' }}
                        data-q-triage-next-state=""
                        value={triageNextState}
                        onChange={(e) => setTriageNextState(e.target.value as 'ready-for-agent' | 'ready-for-human')}
                      >
                        <option value="ready-for-agent">推进至 ready-for-agent</option>
                        <option value="ready-for-human">推进至 ready-for-human</option>
                      </select>
                      <button
                        type="button"
                        className="wb-toolbar-btn wb-toolbar-btn--primary"
                        data-q-promote="triage_advance"
                        disabled={busy}
                        onClick={() => void handlePromote(
                          'triage_advance',
                          active.workItemKind === 'triage' ? (active.workItemId ?? undefined) : linkedTriageItems[0]?.id,
                        )}
                      >
                        追加 Triage Notes 并推进接诊单
                      </button>
                    </div>
                  ) : null}

                  <div className="wb-collab-row">
                    <input
                      className="wb-collab-input"
                      style={{ flex: '1 1 140px' }}
                      data-q-wiki-topic=""
                      value={wikiTopic}
                      onChange={(e) => setWikiTopic(e.target.value)}
                      placeholder="百科主题 slug"
                    />
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      data-q-promote="wiki_append"
                      disabled={busy}
                      onClick={() => void handlePromote('wiki_append')}
                    >
                      写入工作区百科
                    </button>
                  </div>
                </div>

                {active.appliedPromotions && active.appliedPromotions.length > 0 ? (
                  <div className="wb-collab-banner wb-collab-banner--ok" data-q-applied-promotions="">
                    <strong>已执行的显式升格记录</strong>
                    {active.appliedPromotions.map((promo, i) => (
                      <span key={`${promo.appliedAt}-${i}`}>
                        · {promo.summary}（<code>{promo.targetPath}</code>）
                      </span>
                    ))}
                  </div>
                ) : null}
              </section>
            ) : null}
          </>
        ) : null}
      </div>
    </aside>
  );
}
