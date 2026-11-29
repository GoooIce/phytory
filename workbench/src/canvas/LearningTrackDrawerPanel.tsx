/**
 * Right-drawer panel for `/teach` Stateful Learning Workspaces (Spec #33, ADR-0005, Ticket #46).
 *
 * Reuses:
 *   - `OfflineSandboxViewer` (`mode="teach"`, `<iframe sandbox="allow-scripts">`, zero CDN)
 *   - `DomainModelReceiptStrip` (#39 conflict hard-block & one-click undoable receipt)
 *
 * Enforces:
 *   - Whitelisted `teach:navigate-local` within same-track `lessons/*.html` and `reference/*.html`
 *     (out-of-bounds paths blocked with visible security alert)
 *   - Whitelisted `teach:submit-quiz-summary` hands off to tutor session with ZERO silent disk write
 *     until explicit user confirmation
 *   - Local glossary isolated from root `GLOSSARY.md`; explicit per-term "升格入项目术语表"
 *     runs zero-implementation-details check + `#39` conflict hard-block before atomic write
 */
import { useCallback, useEffect, useState } from 'react';
import type {
  TeachNavigateLocalMessage,
  TeachSubmitQuizSummaryMessage,
} from '../../../packages/workbench-protocols/src/phytory-offline-sandbox-contract.mjs';
import type {
  LearningTrackSummary,
  LocalGlossaryTermEntry,
  QuizTutorFollowupDraft,
} from '../../../packages/workbench-protocols/src/phytory-teach-contract.mjs';
import {
  markDomainReceiptUndone,
  mergeDomainReceipts,
  type DomainDocConflictBlockState,
} from '../lib/domain-model-session.ts';
import type { WorkbenchNode } from '../lib/model.ts';
import {
  DomainDocConflictError,
  undoDomainDocReceiptApi,
} from '../lib/phytory-planning-client.ts';
import {
  TeachApiError,
  checkPromoteLocalTermApi,
  commitLearningRecordApi,
  getLearningTrackApi,
  promoteLocalTermApi,
  renderLearningLessonApi,
  submitQuizHandoffApi,
  upsertLocalGlossaryTermApi,
  type RenderedTeachPageResponse,
  type TeachPromotionCheckResponse,
} from '../lib/phytory-teach-client.ts';
import { useWorkbench } from '../store.ts';
import { DomainModelReceiptStrip } from './DomainModelReceiptStrip.tsx';
import { OfflineSandboxViewer } from './OfflineSandboxViewer.tsx';

type TeachSubTab = 'lesson' | 'glossary' | 'records';

export function LearningTrackDrawerPanel({
  node,
  workspaceId,
}: {
  node: WorkbenchNode;
  workspaceId: string | null;
}) {
  const track = node.data.learningTrack as LearningTrackSummary | undefined;
  const updateNodeData = useWorkbench((s) => s.updateNodeData);
  const notify = useWorkbench((s) => s.notify);

  const [subTab, setSubTab] = useState<TeachSubTab>('lesson');
  const [renderedPage, setRenderedPage] = useState<RenderedTeachPageResponse | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);
  const [navBlockedError, setNavBlockedError] = useState<string | null>(null);
  const [nextLessonDraft, setNextLessonDraft] = useState('');
  const [committingRecord, setCommittingRecord] = useState(false);

  // Local glossary add & promotion states
  const [newTerm, setNewTerm] = useState('');
  const [newDef, setNewDef] = useState('');
  const [newAvoid, setNewAvoid] = useState('');
  const [newMastered, setNewMastered] = useState(false);
  const [savingTerm, setSavingTerm] = useState(false);

  const [promotionPreview, setPromotionPreview] = useState<{
    termEntry: LocalGlossaryTermEntry;
    check: TeachPromotionCheckResponse;
  } | null>(null);
  const [zeroImplError, setZeroImplError] = useState<{
    termEntry: LocalGlossaryTermEntry;
    message: string;
    editedDefinition: string;
  } | null>(null);
  const [promoting, setPromoting] = useState(false);
  const [pendingConflictTerm, setPendingConflictTerm] = useState<LocalGlossaryTermEntry | null>(null);

  const effectiveWorkspaceId = track?.workspaceId || workspaceId || null;
  const activeTargetPath = node.data.teachActiveTargetPath
    || track?.lessons[0]?.targetPath
    || 'lessons/0001-foundations.html';
  const pendingQuiz = (node.data.teachPendingQuiz ?? null) as QuizTutorFollowupDraft | null;
  const domainReceipts = node.data.domainDocReceipts ?? [];
  const domainConflict = (node.data.domainDocConflict ?? null) as DomainDocConflictBlockState | null;

  const loadPage = useCallback(async (targetPath: string) => {
    if (!track || !effectiveWorkspaceId) return;
    setLoadingPage(true);
    setNavBlockedError(null);
    try {
      const rendered = await renderLearningLessonApi({
        workspaceId: effectiveWorkspaceId,
        trackSlug: track.slug,
        targetPath,
      });
      setRenderedPage(rendered);
      updateNodeData(node.id, { teachActiveTargetPath: rendered.targetPath }, false);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setNavBlockedError(msg);
      notify('error', msg);
    } finally {
      setLoadingPage(false);
    }
  }, [effectiveWorkspaceId, node.id, notify, track, updateNodeData]);

  useEffect(() => {
    if (!track || !effectiveWorkspaceId) return;
    if (renderedPage && renderedPage.trackSlug === track.slug && renderedPage.targetPath === activeTargetPath) {
      return;
    }
    void loadPage(activeTargetPath);
  }, [activeTargetPath, effectiveWorkspaceId, loadPage, renderedPage, track]);

  useEffect(() => {
    if (pendingQuiz) {
      setNextLessonDraft(pendingQuiz.proposedNextLesson);
    }
  }, [pendingQuiz]);

  if (!track) return null;

  const syncTrack = (nextTrack: LearningTrackSummary, extra: Partial<WorkbenchNode['data']> = {}) => {
    updateNodeData(node.id, {
      learningTrack: nextTrack,
      learningTrackSlug: nextTrack.slug,
      response: nextTrack.mission,
      ...extra,
    }, false);
  };

  const handleTeachNavigateLocal = async (message: TeachNavigateLocalMessage) => {
    if (message.trackSlug !== track.slug) {
      const blocked = `跨学习工作区跳转已拦截：当前为「${track.slug}」，拒绝打开「${message.trackSlug}」`;
      setNavBlockedError(blocked);
      notify('error', blocked);
      return;
    }
    await loadPage(message.targetPath);
  };

  const handleTeachSubmitQuizSummary = async (message: TeachSubmitQuizSummaryMessage) => {
    if (!effectiveWorkspaceId) return;
    try {
      const res = await submitQuizHandoffApi({
        workspaceId: effectiveWorkspaceId,
        trackSlug: track.slug,
        quizSummary: message,
      });
      syncTrack(res.track, { teachPendingQuiz: res.followup });
      setNextLessonDraft(res.followup.proposedNextLesson);
      notify(
        'info',
        `已接收随堂测验摘要（${res.followup.score}/${res.followup.total}），尚未写盘，请确认后再更新学习记录。`,
      );
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    }
  };

  const handleCommitRecord = async () => {
    if (!effectiveWorkspaceId || !pendingQuiz || committingRecord) return;
    setCommittingRecord(true);
    try {
      const res = await commitLearningRecordApi({
        workspaceId: effectiveWorkspaceId,
        trackSlug: track.slug,
        lessonId: pendingQuiz.lessonId,
        score: pendingQuiz.score,
        total: pendingQuiz.total,
        masteredTerms: pendingQuiz.masteredTerms,
        missedTopics: pendingQuiz.missedTopics,
        nextLessonSuggestion: nextLessonDraft.trim() || pendingQuiz.proposedNextLesson,
        confirmed: true,
      });
      syncTrack(res.track, { teachPendingQuiz: null });
      notify('success', `已写入学习记录 ${res.recordRelativePath} 并更新下一课建议（根 GLOSSARY.md 未改动）。`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setCommittingRecord(false);
    }
  };

  const handleAddLocalTerm = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!effectiveWorkspaceId || !newTerm.trim() || !newDef.trim() || savingTerm) return;
    setSavingTerm(true);
    try {
      const res = await upsertLocalGlossaryTermApi({
        workspaceId: effectiveWorkspaceId,
        trackSlug: track.slug,
        term: newTerm.trim(),
        definition: newDef.trim(),
        avoid: newAvoid.split(/[、,，;；/]+/).map((s) => s.trim()).filter(Boolean),
        mastered: newMastered,
      });
      syncTrack(res.track);
      setNewTerm('');
      setNewDef('');
      setNewAvoid('');
      setNewMastered(false);
      notify('success', '已添加到局部学习词表（未修改根目录 GLOSSARY.md）。');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setSavingTerm(false);
    }
  };

  const handleToggleMastered = async (entry: LocalGlossaryTermEntry) => {
    if (!effectiveWorkspaceId) return;
    try {
      const res = await upsertLocalGlossaryTermApi({
        workspaceId: effectiveWorkspaceId,
        trackSlug: track.slug,
        id: entry.id,
        term: entry.term,
        definition: entry.definition,
        avoid: entry.avoid,
        mastered: !entry.mastered,
      });
      syncTrack(res.track);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    }
  };

  const handleStartPromote = async (entry: LocalGlossaryTermEntry, overrideDefinition?: string) => {
    if (!effectiveWorkspaceId) return;
    setZeroImplError(null);
    setPromotionPreview(null);
    setPendingConflictTerm(null);
    updateNodeData(node.id, { domainDocConflict: null }, false);

    try {
      const check = await checkPromoteLocalTermApi({
        workspaceId: effectiveWorkspaceId,
        trackSlug: track.slug,
        termId: entry.id,
        term: entry.term,
        ...(overrideDefinition ? { definition: overrideDefinition } : {}),
      });
      if (check.hasConflict) {
        setPendingConflictTerm(entry);
        updateNodeData(
          node.id,
          {
            domainDocConflict: {
              proposal: check.proposal,
              conflicts: check.conflicts,
              requiresAuthorization: 'authorizeRevision',
              roundKey: `teach-promote:${entry.id}`,
              callId: entry.id,
              message: check.conflicts[0]?.message ?? `术语「${entry.term}」与根目录 GLOSSARY.md 已有定义冲突，已硬拦截写盘。`,
            },
          },
          false,
        );
        notify('error', check.conflicts[0]?.message ?? '术语与根目录 GLOSSARY.md 冲突，已硬拦截写盘。');
        return;
      }
      setPromotionPreview({ termEntry: entry, check });
    } catch (error) {
      if (error instanceof TeachApiError && error.code === 'IMPLEMENTATION_DETAIL_REJECTED') {
        setZeroImplError({
          termEntry: entry,
          message: error.message,
          editedDefinition: overrideDefinition ?? entry.definition,
        });
        notify('error', error.message);
        return;
      }
      notify('error', error instanceof Error ? error.message : String(error));
    }
  };

  const handleConfirmPromote = async () => {
    if (!effectiveWorkspaceId || !promotionPreview || promoting) return;
    setPromoting(true);
    try {
      const res = await promoteLocalTermApi({
        workspaceId: effectiveWorkspaceId,
        trackSlug: track.slug,
        termId: promotionPreview.termEntry.id,
        term: promotionPreview.check.proposal.term,
        definition: promotionPreview.check.proposal.definition,
        avoid: promotionPreview.check.proposal.avoid,
        section: promotionPreview.check.proposal.section,
        confirmed: true,
        nodeId: node.id,
      });
      const nextReceipts = mergeDomainReceipts(domainReceipts, [res.receipt]);
      syncTrack(res.track, { domainDocReceipts: nextReceipts, domainDocConflict: null });
      setPromotionPreview(null);
      notify('success', `已显式升格入根目录 GLOSSARY.md：${res.receipt.summary}`);
    } catch (error) {
      if (error instanceof DomainDocConflictError) {
        setPendingConflictTerm(promotionPreview.termEntry);
        updateNodeData(
          node.id,
          {
            domainDocConflict: {
              proposal: promotionPreview.check.proposal,
              conflicts: error.conflicts,
              requiresAuthorization: error.requiresAuthorization,
              roundKey: `teach-promote:${promotionPreview.termEntry.id}`,
              callId: promotionPreview.termEntry.id,
              message: error.message,
            },
          },
          false,
        );
        setPromotionPreview(null);
        notify('error', error.message);
      } else {
        notify('error', error instanceof Error ? error.message : String(error));
      }
    } finally {
      setPromoting(false);
    }
  };

  const handleAuthorizeConflict = async (mode: 'authorizeRevision' | 'authorizeSupersede') => {
    if (!effectiveWorkspaceId || !domainConflict || mode !== 'authorizeRevision') return;
    const termEntry = pendingConflictTerm
      ?? track.localGlossary.find((t) => t.term === domainConflict.proposal.term)
      ?? null;
    try {
      const res = await promoteLocalTermApi({
        workspaceId: effectiveWorkspaceId,
        trackSlug: track.slug,
        ...(termEntry ? { termId: termEntry.id } : {}),
        term: domainConflict.proposal.term,
        definition: domainConflict.proposal.definition,
        avoid: domainConflict.proposal.avoid,
        section: domainConflict.proposal.section,
        confirmed: true,
        authorizeRevision: true,
        nodeId: node.id,
      });
      const nextReceipts = mergeDomainReceipts(domainReceipts, [res.receipt]);
      syncTrack(res.track, { domainDocReceipts: nextReceipts, domainDocConflict: null });
      setPendingConflictTerm(null);
      notify('success', `已按授权修订并升格入根目录 GLOSSARY.md：${res.receipt.summary}`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    }
  };

  const handleRefreshTrack = async () => {
    if (!effectiveWorkspaceId) return;
    try {
      const res = await getLearningTrackApi(effectiveWorkspaceId, track.slug);
      syncTrack(res.track);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <section
      className="wb-teach-drawer"
      data-teach-drawer-panel={track.slug}
      data-teach-active-path={activeTargetPath}
    >
      <div className="wb-teach-subtabs" role="tablist" aria-label="学习工作区分区">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'lesson'}
          className={`wb-teach-subtab${subTab === 'lesson' ? ' is-active' : ''}`}
          data-teach-subtab="lesson"
          onClick={() => setSubTab('lesson')}
        >
          离线交互课节
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'glossary'}
          className={`wb-teach-subtab${subTab === 'glossary' ? ' is-active' : ''}`}
          data-teach-subtab="glossary"
          onClick={() => setSubTab('glossary')}
        >
          局部词表与升格 ({track.localGlossary.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'records'}
          className={`wb-teach-subtab${subTab === 'records' ? ' is-active' : ''}`}
          data-teach-subtab="records"
          onClick={() => setSubTab('records')}
        >
          学习记录 ({track.records.length})
        </button>
      </div>

      {subTab === 'lesson' ? (
        <>
          <div className="wb-teach-chips" data-teach-drawer-page-bar="">
            {track.lessons.map((lesson) => (
              <button
                key={lesson.targetPath}
                type="button"
                className={`wb-teach-chip${activeTargetPath === lesson.targetPath ? ' is-active' : ''}`}
                data-teach-drawer-page-chip={lesson.targetPath}
                onClick={() => void loadPage(lesson.targetPath)}
              >
                {lesson.fileName.replace(/\.html$/i, '')}
              </button>
            ))}
            {track.references.map((refItem) => (
              <button
                key={refItem.targetPath}
                type="button"
                className={`wb-teach-chip wb-teach-chip--ref${activeTargetPath === refItem.targetPath ? ' is-active' : ''}`}
                data-teach-drawer-page-chip={refItem.targetPath}
                onClick={() => void loadPage(refItem.targetPath)}
              >
                速查 · {refItem.fileName.replace(/\.html$/i, '')}
              </button>
            ))}
          </div>

          {navBlockedError ? (
            <div className="wb-teach-alert" role="alert" data-teach-nav-blocked="">
              <strong>受控跳转已拦截</strong>
              <span>{navBlockedError}</span>
            </div>
          ) : null}

          {pendingQuiz ? (
            <section className="wb-teach-quiz-handoff" data-teach-quiz-handoff="">
              <h4>导师会话收到随堂测验摘要（{pendingQuiz.score}/{pendingQuiz.total} · 尚未静默写盘）</h4>
              <div>课节：<code>{pendingQuiz.lessonId}</code></div>
              <div>已掌握词条：{pendingQuiz.masteredTerms.length > 0 ? pendingQuiz.masteredTerms.join('、') : '暂无新增'}</div>
              <div>待巩固主题：{pendingQuiz.missedTopics.length > 0 ? pendingQuiz.missedTopics.join('、') : '无明显错题'}</div>
              <label>
                <span>更新后的最近发展区下一课建议：</span>
                <textarea
                  rows={2}
                  data-teach-next-lesson-input=""
                  value={nextLessonDraft}
                  onChange={(e) => setNextLessonDraft(e.target.value)}
                />
              </label>
              <div className="wb-teach-actions">
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-teach-commit-record-btn=""
                  disabled={committingRecord}
                  onClick={() => void handleCommitRecord()}
                >
                  {committingRecord ? '写入记录中…' : '确认写入学习记录并更新下一课建议'}
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-teach-dismiss-quiz-btn=""
                  disabled={committingRecord}
                  onClick={() => updateNodeData(node.id, { teachPendingQuiz: null }, false)}
                >
                  仅保留在当前会话（不写盘）
                </button>
              </div>
            </section>
          ) : null}

          {loadingPage ? (
            <p className="wb-teach-isolation-note">正在离线装配本地课节与 ./assets/ 资源…</p>
          ) : renderedPage ? (
            <OfflineSandboxViewer
              mode="teach"
              title={`${track.title} · ${renderedPage.targetPath}`}
              reportId={`${track.slug}:${renderedPage.targetPath}`}
              workspaceId={effectiveWorkspaceId}
              relativePath={renderedPage.relativePath}
              assembledHtml={renderedPage.html}
              bridgeNonce={renderedPage.bridgeNonce}
              variant="drawer"
              onTeachNavigateLocal={(msg) => void handleTeachNavigateLocal(msg)}
              onTeachSubmitQuizSummary={(msg) => void handleTeachSubmitQuizSummary(msg)}
            />
          ) : (
            <p className="wb-teach-isolation-note">请选择上方课节或速查页开始离线学习。</p>
          )}
        </>
      ) : null}

      {subTab === 'glossary' ? (
        <div className="wb-teach-drawer" data-teach-glossary-panel="">
          <div className="wb-teach-glossary-banner">
            局部词表独立保存在 <code>{track.glossaryRelativePath}</code>，不会自动改动根目录 <code>GLOSSARY.md</code>。
            只有对已掌握词条主动点击「升格入项目术语表」，并通过零实现细节校验与冲突检查后，才原子写入根术语表。
          </div>

          <DomainModelReceiptStrip
            nodeId={node.id}
            workspaceId={effectiveWorkspaceId}
            receipts={domainReceipts}
            conflict={domainConflict}
            onUndoReceipt={async (receiptId) => {
              if (!effectiveWorkspaceId) return;
              await undoDomainDocReceiptApi(effectiveWorkspaceId, receiptId);
              updateNodeData(node.id, { domainDocReceipts: markDomainReceiptUndone(domainReceipts, receiptId) }, false);
              notify('info', '已一键撤回该次项目术语表写入');
              void handleRefreshTrack();
            }}
            onAuthorizeConflict={handleAuthorizeConflict}
            onDismissConflict={() => {
              setPendingConflictTerm(null);
              updateNodeData(node.id, { domainDocConflict: null }, false);
            }}
          />

          {zeroImplError ? (
            <section className="wb-teach-alert" role="alert" data-teach-zero-impl-error="">
              <strong>零实现细节检查未通过，已拦截升格</strong>
              <span>{zeroImplError.message}</span>
              <textarea
                rows={2}
                data-teach-zero-impl-edit=""
                value={zeroImplError.editedDefinition}
                onChange={(e) => setZeroImplError({ ...zeroImplError, editedDefinition: e.target.value })}
              />
              <div className="wb-teach-actions">
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-teach-zero-impl-retry=""
                  onClick={() => void handleStartPromote(zeroImplError.termEntry, zeroImplError.editedDefinition)}
                >
                  用改写后的纯概念定义重新校验
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  onClick={() => setZeroImplError(null)}
                >
                  取消
                </button>
              </div>
            </section>
          ) : null}

          {promotionPreview ? (
            <section className="wb-teach-promote-confirm" data-teach-promote-confirm-box="">
              <strong>确认升格词条「{promotionPreview.check.proposal.term}」入根目录 GLOSSARY.md</strong>
              <span className="wb-teach-isolation-note">
                已通过零实现细节校验与冲突检查（目标文件：<code>{promotionPreview.check.targetPath}</code>）
              </span>
              <pre className="wb-domain-receipt-diff-pre">
                {promotionPreview.check.previewDiff.lines.map((line, index) => (
                  <div key={`${line.kind}-${index}`} className={`wb-diff-line wb-diff-line--${line.kind}`}>
                    {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  '}
                    {line.text || ' '}
                  </div>
                ))}
              </pre>
              <div className="wb-teach-actions">
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-teach-promote-confirm-btn=""
                  disabled={promoting}
                  onClick={() => void handleConfirmPromote()}
                >
                  {promoting ? '原子写入中…' : '确认并入根目录 GLOSSARY.md'}
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  disabled={promoting}
                  onClick={() => setPromotionPreview(null)}
                >
                  暂不升格
                </button>
              </div>
            </section>
          ) : null}

          <div className="wb-teach-term-list">
            {track.localGlossary.map((entry) => (
              <article
                key={entry.id}
                className="wb-teach-term-card"
                data-teach-term-row={entry.id}
                data-teach-term-name={entry.term}
                data-teach-term-mastered={entry.mastered ? 'true' : 'false'}
                data-teach-term-promoted={entry.promoted ? 'true' : 'false'}
              >
                <div className="wb-teach-term-head">
                  <strong>{entry.term}</strong>
                  <span
                    className={`wb-teach-term-status${entry.promoted ? ' is-promoted' : entry.mastered ? ' is-mastered' : ''}`}
                  >
                    {entry.promoted ? '已升格入根词表' : entry.mastered ? '已掌握' : '学习中'}
                  </span>
                </div>
                <p className="wb-teach-term-def">{entry.definition}</p>
                {entry.avoid.length > 0 ? (
                  <div className="wb-teach-term-avoid">避免混称：{entry.avoid.join('、')}</div>
                ) : null}
                <div className="wb-teach-actions">
                  <button
                    type="button"
                    className="wb-work-mini-btn"
                    data-teach-toggle-mastered={entry.id}
                    onClick={() => void handleToggleMastered(entry)}
                  >
                    {entry.mastered ? '取消已掌握' : '标记已掌握'}
                  </button>
                  <button
                    type="button"
                    className="wb-work-mini-btn"
                    data-teach-promote-term-btn={entry.id}
                    disabled={!entry.mastered}
                    title={entry.mastered ? '经零实现细节与冲突校验后升格入根目录 GLOSSARY.md' : '请先确认学懂并标记已掌握'}
                    onClick={() => void handleStartPromote(entry)}
                  >
                    升格入项目术语表
                  </button>
                </div>
              </article>
            ))}
          </div>

          <form className="wb-teach-form" data-teach-add-term-form="" onSubmit={(e) => void handleAddLocalTerm(e)}>
            <strong>新增局部学习词条（不改动根 GLOSSARY.md）</strong>
            <input
              type="text"
              placeholder="术语名称，例如：有效样本量（Effective Sample Size）"
              data-teach-new-term-input=""
              value={newTerm}
              onChange={(e) => setNewTerm(e.target.value)}
            />
            <textarea
              rows={2}
              placeholder="用自然语言说明概念含义与边界（不写代码文件名或函数名）"
              data-teach-new-def-input=""
              value={newDef}
              onChange={(e) => setNewDef(e.target.value)}
            />
            <input
              type="text"
              placeholder="避免混称（可选，用顿号或逗号分隔）"
              data-teach-new-avoid-input=""
              value={newAvoid}
              onChange={(e) => setNewAvoid(e.target.value)}
            />
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
              <input
                type="checkbox"
                data-teach-new-mastered-checkbox=""
                checked={newMastered}
                onChange={(e) => setNewMastered(e.target.checked)}
              />
              <span>我已理解该词条（标记为已掌握）</span>
            </label>
            <button
              type="submit"
              className="wb-toolbar-btn"
              data-teach-add-term-submit=""
              disabled={savingTerm || !newTerm.trim() || !newDef.trim()}
            >
              {savingTerm ? '保存中…' : '保存到局部词表'}
            </button>
          </form>
        </div>
      ) : null}

      {subTab === 'records' ? (
        <div className="wb-teach-drawer" data-teach-records-panel="">
          <section className="wb-teach-zpd-box">
            <span className="wb-teach-section-label">当前学习目标（MISSION.md）</span>
            <p className="wb-teach-zpd-text">{track.mission}</p>
            <span className="wb-teach-section-label">下一课建议</span>
            <p className="wb-teach-zpd-text">{track.nextLessonSuggestion}</p>
          </section>
          {track.records.map((rec) => (
            <div key={rec.relativePath} className="wb-teach-record-item" data-teach-record-item={rec.id}>
              <strong>{rec.title}</strong>
              <code className="wb-teach-slug">{rec.relativePath}</code>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
