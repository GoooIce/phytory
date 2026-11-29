/**
 * Lightweight, non-blocking `/teach` Stateful Learning Workspace canvas card
 * (Spec #33, ADR-0003, ADR-0005, Ticket #46).
 *
 * Connected via a non-blocking `provenance` edge from the triggering node;
 * never enters the work-item dependency DAG or Frontier computation.
 */
import { Handle, Position } from '@xyflow/react';
import type { LearningTrackSummary } from '../../../packages/workbench-protocols/src/phytory-teach-contract.mjs';
import { markDomainReceiptUndone } from '../lib/domain-model-session.ts';
import { undoDomainDocReceiptApi } from '../lib/phytory-planning-client.ts';
import { useZoomTier } from '../lib/use-zoom-tier.ts';
import { useWorkbench } from '../store.ts';
import { DomainModelReceiptStrip } from './DomainModelReceiptStrip.tsx';
import { OverviewCardShell } from './nodes/OverviewCardShell.tsx';
import type { WorkbenchCardProps } from './types.ts';

export function LearningTrackCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();
  const track = data.learningTrack as LearningTrackSummary | undefined;
  const select = useWorkbench((s) => s.select);
  const updateNodeData = useWorkbench((s) => s.updateNodeData);
  const notify = useWorkbench((s) => s.notify);
  const phytoryWorkspaceId = useWorkbench((s) => s.phytoryWorkspaceId);

  if (!track) return null;

  const effectiveWorkspaceId = track.workspaceId || phytoryWorkspaceId || null;
  const domainReceipts = data.domainDocReceipts ?? [];
  const masteredCount = track.localGlossary.filter((t) => t.mastered).length;
  const promotedCount = track.localGlossary.filter((t) => t.promoted).length;
  const pendingQuiz = data.teachPendingQuiz ?? null;

  const openTeachDrawer = (targetPath?: string) => {
    if (targetPath) {
      updateNodeData(id, { teachActiveTargetPath: targetPath }, false);
    }
    select(id);
    window.dispatchEvent(new CustomEvent('wb-open-drawer', { detail: { nodeId: id, tab: 'teach' } }));
  };

  if (tier === 'overview') {
    return (
      <article
        className={`wb-node wb-node--overview${selected ? ' is-selected' : ''}`}
        data-workbench-node-id={id}
        data-learning-track-card={track.slug}
        data-node-tier="overview"
      >
        <Handle type="target" position={Position.Left} id="in" className="wb-handle wb-handle--anchor wb-handle--anchor-left" />
        <OverviewCardShell
          icon="book"
          tone="note"
          title={`学习工作区 · ${track.title}`}
          trailing={<span className="wb-teach-slug">{track.lessons.length} 课</span>}
        />
        <Handle type="source" position={Position.Right} id="out" className="wb-handle wb-handle--anchor wb-handle--anchor-right" />
      </article>
    );
  }

  return (
    <article
      className={`wb-teach-card${selected ? ' is-selected' : ''}`}
      data-workbench-node-id={id}
      data-learning-track-card={track.slug}
      data-learning-track-nonblocking="true"
      data-node-tier="work"
      tabIndex={0}
      aria-label={`状态化学习工作区：${track.title}`}
    >
      <Handle type="target" position={Position.Left} id="in" className="wb-handle wb-handle--anchor wb-handle--anchor-left" />

      <header className="wb-teach-card-head">
        <span className="wb-teach-badge" data-teach-nonblocking-badge="">状态化学习工作区 · 非阻塞</span>
        <code className="wb-teach-slug" title={track.rootRelativePath}>{track.slug}</code>
      </header>

      <h3 className="wb-teach-title">{track.title}</h3>

      <p className="wb-teach-mission" data-teach-mission="">{track.mission}</p>

      <section className="wb-teach-zpd-box" data-teach-next-lesson="">
        <span className="wb-teach-section-label">最近发展区下一课建议</span>
        <p className="wb-teach-zpd-text">{track.nextLessonSuggestion}</p>
      </section>

      {pendingQuiz ? (
        <div className="wb-teach-pending-pill nodrag nopan" data-teach-card-pending-quiz="">
          <span>随堂测验待确认（{pendingQuiz.score}/{pendingQuiz.total} · 未写盘）</span>
          <button
            type="button"
            className="wb-work-mini-btn"
            onClick={(event) => {
              event.stopPropagation();
              openTeachDrawer();
            }}
          >
            去确认
          </button>
        </div>
      ) : null}

      <div className="wb-teach-chip-group nodrag nopan" data-teach-chips="">
        <span className="wb-teach-section-label">离线课节与速查页</span>
        <div className="wb-teach-chips">
          {track.lessons.map((lesson) => (
            <button
              key={lesson.targetPath}
              type="button"
              className={`wb-teach-chip${data.teachActiveTargetPath === lesson.targetPath ? ' is-active' : ''}`}
              data-teach-lesson-chip={lesson.targetPath}
              onClick={(event) => {
                event.stopPropagation();
                openTeachDrawer(lesson.targetPath);
              }}
            >
              课节 · {lesson.fileName.replace(/\.html$/i, '')}
            </button>
          ))}
          {track.references.map((refItem) => (
            <button
              key={refItem.targetPath}
              type="button"
              className={`wb-teach-chip wb-teach-chip--ref${data.teachActiveTargetPath === refItem.targetPath ? ' is-active' : ''}`}
              data-teach-ref-chip={refItem.targetPath}
              onClick={(event) => {
                event.stopPropagation();
                openTeachDrawer(refItem.targetPath);
              }}
            >
              速查 · {refItem.fileName.replace(/\.html$/i, '')}
            </button>
          ))}
        </div>
      </div>

      <DomainModelReceiptStrip
        nodeId={id}
        workspaceId={effectiveWorkspaceId}
        receipts={domainReceipts}
        onUndoReceipt={async (receiptId) => {
          if (!effectiveWorkspaceId) return;
          await undoDomainDocReceiptApi(effectiveWorkspaceId, receiptId);
          updateNodeData(id, { domainDocReceipts: markDomainReceiptUndone(domainReceipts, receiptId) }, false);
          notify('info', '已一键撤回该次项目术语表写入');
        }}
      />

      <footer className="wb-teach-card-foot nodrag nopan">
        <span className="wb-teach-isolation-note" data-teach-glossary-summary="">
          局部词表 {track.localGlossary.length} 项（已掌握 {masteredCount} / 已升格 {promotedCount} · 隔离于根 GLOSSARY.md）
        </span>
        <button
          type="button"
          className="wb-toolbar-btn wb-toolbar-btn--primary"
          data-teach-open-drawer-btn=""
          onClick={(event) => {
            event.stopPropagation();
            openTeachDrawer();
          }}
        >
          打开交互课节与局部词表
        </button>
      </footer>

      <Handle type="source" position={Position.Right} id="out" className="wb-handle wb-handle--anchor wb-handle--anchor-right" />
    </article>
  );
}
