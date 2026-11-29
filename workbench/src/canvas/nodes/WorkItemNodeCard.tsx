import { useEffect, useMemo, useRef, useState } from 'react';
import { Handle, Position } from '@xyflow/react';
import {
  getValidWorkItemStates,
  type WorkItemState,
} from '../../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { openPhytoryWorkspaceFile } from '../../lib/phytory-work-client.ts';
import { createPhytoryDiagnosticLoop } from '../../lib/phytory-diagnostics-client.ts';
import { QUESTIONNAIRE_STATUS_LABELS, listPhytoryQuestionnaires } from '../../lib/phytory-questionnaire-client.ts';
import { usePhytoryCollabUi } from '../../lib/phytory-collab-ui-store.ts';
import { intakeTriageApi } from '../../lib/phytory-triage-client.ts';
import {
  evaluateManualTriageStateOverride,
  isPromotableQuestionnaireArtifact,
} from '../../lib/phytory-triage-flow.ts';
import { workItemNodeId } from '../../lib/phytory-projection.ts';
import { computeLineDiff, createProvenanceEdge } from '../../lib/phytory-writeback.ts';
import { useZoomTier } from '../../lib/use-zoom-tier.ts';
import { useWorkbench } from '../../store.ts';
import { Icon } from '../icons.tsx';
import { NodePorts } from '../NodePorts.tsx';
import { TriageWorkPanel } from '../TriageWorkPanel.tsx';
import type { WorkbenchCardProps } from '../types.ts';
import { PhytorySliceControls } from '../PhytorySliceControls.tsx';
import { DiagnosticLoopCard } from './DiagnosticLoopCard.tsx';
import { WayfinderDecisionControls } from '../WayfinderDecisionControls.tsx';
import { OverviewCardShell, type OverviewStatusTone } from './OverviewCardShell.tsx';

const KIND_LABELS: Record<string, string> = {
  effort: '探索地图',
  decision: '决策票',
  triage: '接诊单',
  spec: '规格',
  slice: '执行切片',
  diagnostic: '故障诊断环',
};

const ARTIFACT_CATEGORY_LABELS: Record<string, string> = {
  deliveries: '交付摘要',
  audits: '结构审计',
  retros: '复盘提案',
  learning: '学习工作区',
  questionnaires: '发现问卷',
  wizards: '人工向导',
  handoffs: '上下文指针',
  loops: '周期循环',
  factories: '工厂蓝图',
  packs: '领域成品',
};

const STATE_LABELS: Record<string, string> = {
  open: '开放',
  resolved: '已决',
  out_of_scope: '超出范围',
  'needs-triage': '待接诊',
  'needs-info': '待补充信息',
  'ready-for-agent': '待代理执行',
  'ready-for-human': '待人工处理',
  wontfix: '不纳入',
  draft: '草稿',
  locked: '已冻结',
  completed: '已完成',
  superseded: '已被取代',
  in_progress: '执行中',
  verifying: '校验中',
  done: '已完成',
  cancelled: '已取消',
};

function resolveStatusBadge(props: NonNullable<WorkbenchCardProps['data']['workItemProjection']>): {
  label: string;
  tone: 'frontier' | 'blocked' | 'attention' | 'recoverable' | 'done' | 'running' | 'neutral';
  overviewStatus: OverviewStatusTone;
} {
  const { item, blockers, isFrontier, isAttention, activeLease, isRecoverable } = props;
  if (isAttention) {
    if (item.pauseReason === 'retry_fuse') return { label: '2 轮熔断 · 待介入', tone: 'attention', overviewStatus: 'failed' };
    if (item.pauseReason === 'merge_conflict') return { label: '合入冲突 · 待处理', tone: 'attention', overviewStatus: 'failed' };
    if (item.pauseReason === 'awaiting_user_skill') return { label: '待人工触发技能', tone: 'attention', overviewStatus: 'waiting' };
    if (item.brakeStage === 'brake3') return { label: '刹车 3 · 待签收', tone: 'attention', overviewStatus: 'waiting' };
    if (item.kind === 'diagnostic' && !item.redReproRecorded) {
      return { label: '阶段 1 · 待录变红复现', tone: 'attention', overviewStatus: 'failed' };
    }
    return { label: '待人工介入', tone: 'attention', overviewStatus: 'waiting' };
  }
  if (isRecoverable) {
    return { label: '锁已回收 · 可恢复重跑', tone: 'recoverable', overviewStatus: 'stale' };
  }
  if (activeLease) {
    return { label: '执行租约运行中', tone: 'running', overviewStatus: 'running' };
  }
  if (item.state === 'resolved' || item.state === 'done' || item.state === 'completed') {
    return { label: STATE_LABELS[item.state] ?? item.state, tone: 'done', overviewStatus: 'done' };
  }
  if (isFrontier) {
    return { label: '前沿 Frontier', tone: 'frontier', overviewStatus: 'running' };
  }
  if (blockers.length > 0) {
    return { label: `阻塞 blocked (${blockers.length})`, tone: 'blocked', overviewStatus: 'pending' };
  }
  return {
    label: STATE_LABELS[item.state] ?? item.state,
    tone: 'neutral',
    overviewStatus: item.state === 'in_progress' || item.state === 'verifying' ? 'running' : 'none',
  };
}

function summarizeBody(body: string): string {
  const lines = body
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .filter(Boolean);
  const text = lines.join(' ').trim();
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

export function WorkItemNodeCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();
  const readOnly = useWorkbench((state) => state.readOnly);
  const phytoryWorkspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const toggleCollapse = useWorkbench((state) => state.toggleCollapse);
  const pinArtifactToCanvas = useWorkbench((state) => state.pinArtifactToCanvas);
  const updateWorkItemTruth = useWorkbench((state) => state.updateWorkItemTruth);
  const resolveWorkItemConflict = useWorkbench((state) => state.resolveWorkItemConflict);
  const notify = useWorkbench((state) => state.notify);

  const workItemId = data.workItemProjection?.item.id ?? null;
  const conflict = useWorkbench((state) => (workItemId ? state.workItemConflicts[workItemId] ?? null : null));
  const openQuestionnaire = usePhytoryCollabUi((state) => state.openQuestionnaire);
  const openWizardDrawer = usePhytoryCollabUi((state) => state.openWizardDrawer);
  const setQuestionnairesForWorkItem = usePhytoryCollabUi((state) => state.setQuestionnairesForWorkItem);
  const linkedQuestionnaires = usePhytoryCollabUi((state) => (
    workItemId ? (state.questionnairesByWorkItem[workItemId] ?? null) : null
  ));

  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [showDiff, setShowDiff] = useState(false);
  const [openingExternal, setOpeningExternal] = useState(false);
  const [missingBriefHint, setMissingBriefHint] = useState<string | null>(null);
  const editBaseEtagRef = useRef<string | undefined>(undefined);

  const projection = data.workItemProjection;

  useEffect(() => {
    if (!projection || editing || conflict) return;
    setDraftTitle(projection.item.title);
    setDraftBody(projection.item.body);
  }, [projection, editing, conflict]);

  useEffect(() => {
    if (!conflict) setShowDiff(false);
  }, [conflict]);

  const linkedQuestionnaireCount = projection?.linkedArtifacts.filter((a) => a.category === 'questionnaires').length ?? 0;
  useEffect(() => {
    if (!phytoryWorkspaceId || !workItemId || linkedQuestionnaireCount === 0) return;
    let cancelled = false;
    void listPhytoryQuestionnaires(phytoryWorkspaceId, workItemId)
      .then((list) => {
        if (!cancelled) setQuestionnairesForWorkItem(workItemId, list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [phytoryWorkspaceId, workItemId, linkedQuestionnaireCount, setQuestionnairesForWorkItem]);

  const diffLines = useMemo(
    () => (conflict && showDiff ? computeLineDiff(conflict.diskBody, conflict.localBody) : []),
    [conflict, showDiff],
  );

  // Degraded read-only card when YAML Frontmatter is broken (ADR-0003)
  if (data.workItemParseError) {
    const err = data.workItemParseError;
    const handleOpenExternal = async () => {
      if (!phytoryWorkspaceId) {
        notify('error', '未绑定本地工作区，无法定位文件路径');
        return;
      }
      setOpeningExternal(true);
      try {
        const res = await openPhytoryWorkspaceFile(phytoryWorkspaceId, err.relativePath);
        notify(
          'info',
          res.opened
            ? `已请求外部编辑器打开：${res.relativePath}`
            : `请使用外部编辑器打开修复：${res.absolutePath ?? res.relativePath}`,
        );
      } catch (error) {
        notify('error', error instanceof Error ? error.message : String(error));
      } finally {
        setOpeningExternal(false);
      }
    };

    return (
      <article
        className={`wb-node wb-node--work-item wb-node--parse-error wb-node--${tier}${selected ? ' is-selected' : ''}`}
        data-workbench-node-id={id}
        data-node-kind="work-item-parse-error"
        data-node-tier={tier}
        data-work-item-parse-error=""
        data-parse-error-path={err.relativePath}
        data-parse-error-line={String(err.line)}
        tabIndex={0}
      >
        <Handle type="target" position={Position.Left} id="in" isConnectable={false} className="wb-handle wb-handle--anchor wb-handle--anchor-left" />
        {tier === 'overview' ? (
          <OverviewCardShell
            icon="alert"
            tone="workflow"
            title={`解析异常：${err.fileName}`}
            summary={`第 ${err.line} 行 · ${err.message}`}
            status="failed"
            statusLabel="Frontmatter 解析异常"
          />
        ) : (
          <div className="wb-work-card">
            <header className="wb-work-card-head drag-handle">
              <span className="wb-work-chip wb-work-chip--attention">解析异常 · 只读</span>
              <span className="wb-work-id" title={err.relativePath}>{err.fileName}</span>
            </header>
            <h3 className="wb-work-title" data-parse-error-location="">
              第 {err.line} 行：{err.message}
            </h3>
            <p className="wb-work-body">
              原磁盘文件保持未改动（<code>{err.relativePath}</code>）。请在外部编辑器修复 YAML Frontmatter，保存后画布会自动恢复正常投影。
            </p>
            {err.rawPreview ? <pre className="wb-work-error-preview">{err.rawPreview.slice(0, 260)}</pre> : null}
            <div className="wb-work-card-actions nodrag nopan">
              <button
                type="button"
                className="wb-toolbar-btn wb-toolbar-btn--primary"
                data-work-parse-error-open={err.relativePath}
                disabled={openingExternal}
                onClick={(event) => {
                  event.stopPropagation();
                  void handleOpenExternal();
                }}
              >
                {openingExternal ? '打开中…' : '在外部编辑器打开'}
              </button>
            </div>
          </div>
        )}
        <Handle type="source" position={Position.Right} id="out" isConnectable={false} className="wb-handle wb-handle--anchor wb-handle--anchor-right" />
      </article>
    );
  }

  if (!projection) return null;

  const { item, blockers, isFrontier, isAttention, activeLease, isRecoverable, linkedArtifacts } = projection;
  const status = resolveStatusBadge(projection);
  const kindLabel = KIND_LABELS[item.kind] ?? item.kind;
  const packIds = Object.keys(item.extensions ?? {});
  const bodySummary = summarizeBody(item.body);
  const validStates = getValidWorkItemStates(item.kind);

  const beginEdit = () => {
    if (readOnly || tier !== 'work') return;
    editBaseEtagRef.current = item.etag;
    setDraftTitle(conflict ? conflict.localTitle : item.title);
    setDraftBody(conflict ? conflict.localBody : item.body);
    setEditing(true);
  };

  const cancelEdit = () => {
    setEditing(false);
    setDraftTitle(item.title);
    setDraftBody(item.body);
    editBaseEtagRef.current = undefined;
  };

  const commitEdit = async () => {
    const nextTitle = draftTitle.trim();
    if (!nextTitle) {
      notify('error', '工作项标题不能为空');
      return;
    }
    setSaving(true);
    const result = await updateWorkItemTruth(
      item.id,
      {
        expectedEtag: editBaseEtagRef.current ?? item.etag,
        title: nextTitle,
        body: draftBody,
      },
      {
        localDraft: { title: nextTitle, body: draftBody },
      },
    );
    setSaving(false);
    if (result.ok) {
      setEditing(false);
      editBaseEtagRef.current = undefined;
      notify('success', `已将「${nextTitle}」原子写回磁盘真源`);
    } else if (result.conflict) {
      setEditing(false);
    }
  };

  const handleStateChange = async (nextState: WorkItemState) => {
    if (readOnly || nextState === item.state) return;
    const overrideCheck = evaluateManualTriageStateOverride(item, nextState);
    setSaving(true);
    const result = await updateWorkItemTruth(
      item.id,
      { expectedEtag: item.etag, state: nextState },
      { localDraft: { title: item.title, body: item.body, state: nextState } },
    );
    setSaving(false);
    if (result.ok) {
      if (overrideCheck.showMissingBriefHint && overrideCheck.message) {
        setMissingBriefHint(overrideCheck.message);
        notify('info', overrideCheck.message);
      } else {
        setMissingBriefHint(null);
        notify('info', `已将 ${item.id} 状态切换为「${STATE_LABELS[nextState] ?? nextState}」`);
      }
    }
  };

  const handleToggleClaim = async () => {
    if (readOnly) return;
    const nextClaim = item.claimedBy ? null : 'local-user';
    setSaving(true);
    const result = await updateWorkItemTruth(
      item.id,
      { expectedEtag: item.etag, claimedBy: nextClaim },
      { localDraft: { title: item.title, body: item.body, claimedBy: nextClaim } },
    );
    setSaving(false);
    if (result.ok) {
      notify('info', nextClaim ? `已认领 ${item.id}` : `已释放 ${item.id} 的认领归属`);
    }
  };

  const handleConvertTriageToDiagnostic = async () => {
    if (readOnly || !phytoryWorkspaceId) return;
    setSaving(true);
    try {
      const res = await createPhytoryDiagnosticLoop(phytoryWorkspaceId, {
        title: `诊断：${item.title}`,
        symptom: item.body,
        sourceTriageId: item.id,
      });
      const targetNodeId = workItemNodeId(res.item.id);
      const provEdge = createProvenanceEdge(id, targetNodeId);
      useWorkbench.setState((prev) => ({
        edges: prev.edges.some((e) => e.source === id && e.target === targetNodeId && e.data.edgeRole === 'provenance')
          ? prev.edges
          : [...prev.edges, provEdge],
        dirty: true,
      }));
      useWorkbench.getState().applyPhytorySnapshot(res.snapshot);
      useWorkbench.getState().select(targetNodeId);
      useWorkbench.getState().focusNode(targetNodeId);
      notify('success', `已从接诊单 ${item.id} 转入故障诊断环 ${res.item.id}`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const handleConflictAction = async (resolution: 'adopt-disk' | 'overwrite-local') => {
    setSaving(true);
    const ok = await resolveWorkItemConflict(item.id, resolution);
    setSaving(false);
    if (ok) {
      setEditing(false);
      setShowDiff(false);
      editBaseEtagRef.current = undefined;
    }
  };

  return (
    <article
      className={[
        'wb-node',
        'wb-node--work-item',
        `wb-node--work-${item.kind}`,
        `wb-node--${tier}`,
        isFrontier ? 'is-frontier' : '',
        isAttention ? 'is-attention' : '',
        conflict ? 'is-conflict' : '',
        blockers.length > 0 ? 'is-blocked' : '',
        selected ? 'is-selected' : '',
      ].filter(Boolean).join(' ')}
      data-workbench-node-id={id}
      data-node-kind="work-item"
      data-work-item-id={item.id}
      data-work-item-kind={item.kind}
      data-work-item-domain={item.domain}
      data-work-item-state={item.state}
      data-work-item-frontier={isFrontier ? 'true' : 'false'}
      data-work-item-blocked={blockers.length > 0 ? 'true' : 'false'}
      data-work-item-attention={isAttention ? 'true' : 'false'}
      data-work-item-recoverable={isRecoverable ? 'true' : 'false'}
      data-work-item-conflict={conflict ? 'true' : 'false'}
      data-node-tier={tier}
      role="group"
      tabIndex={0}
      aria-label={`${kindLabel} ${item.id}：${item.title}`}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Delete' || event.key === 'Backspace') {
          event.preventDefault();
          event.stopPropagation();
          const state = useWorkbench.getState();
          if (state.selectedIds.includes(id)) state.deleteSelection();
          else state.deleteNodes([id]);
        }
      }}
    >
      <NodePorts />
      {tier === 'overview' ? (
        <OverviewCardShell
          icon="layers"
          tone="workflow"
          title={`${item.id} · ${item.title}`}
          summary={`${kindLabel} · ${conflict ? '冲突待决' : status.label}${item.claimedBy ? ` · 认领：${item.claimedBy}` : ''}`}
          status={conflict ? 'failed' : status.overviewStatus}
          statusLabel={conflict ? '冲突待决' : status.label}
        />
      ) : (
        <div className="wb-work-card">
          <header className="wb-work-card-head drag-handle">
            <span className={`wb-work-kind wb-work-kind--${item.domain}`}>{kindLabel}</span>
            <span className="wb-work-id" title={item.relativePath}>{item.id}</span>
            <span
              className={`wb-work-chip wb-work-chip--${conflict ? 'attention' : status.tone}`}
              data-work-status-chip=""
            >
              {conflict ? '冲突待决' : status.label}
            </span>
            <button
              type="button"
              className="wb-icon-btn nodrag"
              aria-label={data.isCollapsed ? '展开工作项卡片' : '折叠工作项卡片'}
              title={data.isCollapsed ? '展开' : '折叠'}
              onClick={(event) => {
                event.stopPropagation();
                toggleCollapse(id);
              }}
            >
              <Icon name={data.isCollapsed ? 'chevron-right' : 'chevron-down'} size={13} />
            </button>
          </header>

          {conflict ? (
            <section className="wb-work-conflict-panel nodrag nopan" data-work-conflict-panel={item.id}>
              <div className="wb-work-conflict-title">检测到外部修改冲突，已保留你的画布编辑</div>
              <p className="wb-work-conflict-desc">
                磁盘文件 <code>{conflict.relativePath}</code> 在你编辑期间已被外部改写。请选择采用磁盘最新内容，或用当前画布编辑覆盖磁盘。
              </p>
              <div className="wb-work-conflict-actions">
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-conflict-action="adopt-disk"
                  disabled={saving}
                  onClick={(event) => {
                    event.stopPropagation();
                    void handleConflictAction('adopt-disk');
                  }}
                >
                  采用磁盘最新
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-conflict-action="overwrite-local"
                  disabled={saving}
                  onClick={(event) => {
                    event.stopPropagation();
                    void handleConflictAction('overwrite-local');
                  }}
                >
                  保留当前编辑覆盖
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-conflict-action="toggle-diff"
                  onClick={(event) => {
                    event.stopPropagation();
                    setShowDiff((prev) => !prev);
                  }}
                >
                  {showDiff ? '收起差异' : '查看差异'}
                </button>
              </div>
              {showDiff ? (
                <div className="wb-work-conflict-diff" data-conflict-diff="">
                  {conflict.diskTitle !== conflict.localTitle ? (
                    <div className="wb-work-diff-title">
                      <div className="wb-diff-line wb-diff-line--removed">- 标题（磁盘）：{conflict.diskTitle}</div>
                      <div className="wb-diff-line wb-diff-line--added">+ 标题（本地）：{conflict.localTitle}</div>
                    </div>
                  ) : null}
                  <div className="wb-work-diff-body">
                    {diffLines.length === 0 ? (
                      <div className="wb-diff-line wb-diff-line--same">正文内容一致</div>
                    ) : (
                      diffLines.map((line, index) => (
                        <div key={`${line.kind}-${index}`} className={`wb-diff-line wb-diff-line--${line.kind}`}>
                          {line.kind === 'removed' ? '- ' : line.kind === 'added' ? '+ ' : '  '}
                          {line.text || ' '}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ) : null}
            </section>
          ) : null}

          {editing ? (
            <div className="wb-work-editor nodrag nopan" data-work-editor={item.id}>
              <input
                type="text"
                className="wb-work-editor-title"
                value={draftTitle}
                data-work-edit-title=""
                disabled={saving}
                aria-label="编辑工作项标题"
                onChange={(event) => setDraftTitle(event.target.value)}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === 'Escape') cancelEdit();
                }}
              />
              <textarea
                rows={4}
                className="wb-work-editor-body"
                value={draftBody}
                data-work-edit-body=""
                disabled={saving}
                aria-label="编辑工作项正文"
                onChange={(event) => setDraftBody(event.target.value)}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === 'Escape') cancelEdit();
                }}
              />
              <div className="wb-work-editor-actions">
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-work-edit-cancel=""
                  disabled={saving}
                  onClick={(event) => {
                    event.stopPropagation();
                    cancelEdit();
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-work-edit-save=""
                  disabled={saving}
                  onClick={(event) => {
                    event.stopPropagation();
                    void commitEdit();
                  }}
                >
                  {saving ? '保存中…' : '保存写盘'}
                </button>
              </div>
            </div>
          ) : (
            <h3
              className="wb-work-title"
              data-work-item-title=""
              onDoubleClick={(event) => {
                event.stopPropagation();
                beginEdit();
              }}
              title={readOnly ? undefined : '双击内联编辑标题和正文'}
            >
              {item.title}
            </h3>
          )}

          {!data.isCollapsed ? (
            <>
              {!editing && bodySummary ? (
                <p className="wb-work-body" data-work-item-body="">
                  {bodySummary}
                </p>
              ) : null}

              {!readOnly && !editing ? (
                <div className="wb-work-controls nodrag nopan" data-work-controls={item.id}>
                  <select
                    className="wb-work-state-select"
                    value={item.state}
                    data-work-state-select={item.id}
                    aria-label="切换工作项状态"
                    disabled={saving}
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) => {
                      void handleStateChange(event.target.value as WorkItemState);
                    }}
                  >
                    {validStates.map((st) => (
                      <option key={st} value={st}>
                        {STATE_LABELS[st] ?? st}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="wb-work-mini-btn"
                    data-work-claim-btn={item.id}
                    disabled={saving}
                    onClick={(event) => {
                      event.stopPropagation();
                      void handleToggleClaim();
                    }}
                  >
                    {item.claimedBy ? '取消认领' : '认领'}
                  </button>
                  <button
                    type="button"
                    className="wb-work-mini-btn"
                    data-work-edit-btn={item.id}
                    disabled={saving}
                    onClick={(event) => {
                      event.stopPropagation();
                      beginEdit();
                    }}
                  >
                    编辑
                  </button>
                  {item.kind === 'triage' ? (
                    <button
                      type="button"
                      className="wb-work-mini-btn"
                      data-triage-to-diagnostic={item.id}
                      disabled={saving}
                      onClick={(event) => {
                        event.stopPropagation();
                        void handleConvertTriageToDiagnostic();
                      }}
                    >
                      转故障诊断环
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="wb-work-mini-btn"
                    data-work-questionnaire-btn={item.id}
                    title="发起或查看异步发现问卷（/to-questionnaire）"
                    onClick={(event) => {
                      event.stopPropagation();
                      openQuestionnaire({
                        workItemId: item.id,
                        workItemKind: item.kind,
                        workItemTitle: item.title,
                        sourceNodeId: id,
                      });
                    }}
                  >
                    发现问卷
                  </button>
                  <button
                    type="button"
                    className="wb-work-mini-btn"
                    data-work-wizard-btn={item.id}
                    title="打开密钥零经手人工向导抽屉（/wizard）"
                    onClick={(event) => {
                      event.stopPropagation();
                      openWizardDrawer({
                        workItemId: item.id,
                        workItemTitle: item.title,
                      });
                    }}
                  >
                    人工向导
                  </button>
                </div>
              ) : null}

              {linkedQuestionnaires && linkedQuestionnaires.length > 0 ? (
                <div className="wb-work-collab-bar nodrag nopan" data-work-questionnaires={item.id}>
                  {linkedQuestionnaires.map((q) => (
                    <button
                      key={q.slug}
                      type="button"
                      className="wb-work-q-chip"
                      data-q-chip={q.slug}
                      data-q-status={q.status}
                      onClick={(event) => {
                        event.stopPropagation();
                        openQuestionnaire({
                          workItemId: item.id,
                          workItemKind: item.kind,
                          workItemTitle: item.title,
                          sourceNodeId: id,
                          existingSlug: q.slug,
                        });
                      }}
                    >
                      <span>问卷：{q.title}</span>
                      <span>· {q.status} ({QUESTIONNAIRE_STATUS_LABELS[q.status]})</span>
                    </button>
                  ))}
                </div>
              ) : null}

              {item.kind === 'diagnostic' && !editing ? (
                <DiagnosticLoopCard nodeId={id} item={item} readOnly={readOnly} />
              ) : null}

              <div className="wb-work-meta-row">
                <span className="wb-work-meta-pill" title="磁盘真源路径（拖拽坐标不会改动此文件）">
                  {item.relativePath.replace(/^\.phytory\/work\//, '')}
                </span>
                {item.claimedBy ? (
                  <span className="wb-work-meta-pill wb-work-meta-pill--claim" data-work-claimed-by={item.claimedBy}>
                    认领：{item.claimedBy}
                  </span>
                ) : null}
                {activeLease ? (
                  <span className="wb-work-meta-pill wb-work-meta-pill--lease" data-work-active-lease={activeLease.runId}>
                    租约：{activeLease.runId}
                  </span>
                ) : null}
                {packIds.map((packId) => (
                  <span key={packId} className="wb-work-meta-pill wb-work-meta-pill--pack" data-work-ext-pack={packId}>
                    扩展：{packId}
                  </span>
                ))}
              </div>

              {blockers.length > 0 ? (
                <div className="wb-work-blockers" data-work-blockers={blockers.join(',')}>
                  前置未结案：{blockers.join('、')}
                </div>
              ) : null}

              {item.kind === 'decision' ? (
                <WayfinderDecisionControls
                  nodeId={id}
                  item={item}
                  readOnly={readOnly}
                  domainDocReceipts={data.domainDocReceipts}
                  domainDocConflict={data.domainDocConflict}
                />
              ) : null}

              {item.kind === 'slice' ? (
                <PhytorySliceControls
                  nodeId={id}
                  item={item}
                  isBlocked={blockers.length > 0}
                  isFrontier={isFrontier}
                  readOnly={readOnly}
                />
              ) : null}

              {linkedArtifacts.length > 0 ? (
                <div className="wb-work-artifacts nodrag" data-work-artifacts="">
                  {linkedArtifacts.map((art) => (
                    <span key={art.id} className="wb-work-artifact-chip">
                      <span>{ARTIFACT_CATEGORY_LABELS[art.category] ?? art.category} · {art.title}</span>
                      <button
                        type="button"
                        className="wb-work-pin-btn"
                        data-pin-artifact={art.relativePath}
                        onClick={(event) => {
                          event.stopPropagation();
                          pinArtifactToCanvas(art, id);
                          notify('info', `已将「${art.title}」钉到画布视图`);
                        }}
                      >
                        钉到画布
                      </button>
                      {!readOnly && isPromotableQuestionnaireArtifact(art) ? (
                        <button
                          type="button"
                          className="wb-work-pin-btn"
                          data-promote-questionnaire-triage={art.relativePath}
                          onClick={(event) => {
                            event.stopPropagation();
                            if (!phytoryWorkspaceId) return;
                            void intakeTriageApi(phytoryWorkspaceId, {
                              title: `问卷回填：${art.title}`,
                              body: `源自回收发现问卷 \`${art.relativePath}\`（关联工作项 \`${item.id}\`）。`,
                              state: 'needs-triage',
                            }).then((res) => {
                              const wb = useWorkbench.getState();
                              wb.applyPhytorySnapshot(res.snapshot);
                              const targetId = workItemNodeId(res.item.id);
                              wb.addProvenanceEdge(id, targetId);
                              wb.select(targetId);
                              notify('success', `已将发现问卷显式升格为接诊单 ${res.item.id}`);
                            }).catch((caught) => {
                              notify('error', caught instanceof Error ? caught.message : String(caught));
                            });
                          }}
                        >
                          升格接诊单
                        </button>
                      ) : null}
                    </span>
                  ))}
                </div>
              ) : null}

              {item.kind === 'triage' ? (
                <TriageWorkPanel
                  nodeId={id}
                  item={item}
                  readOnly={readOnly}
                  missingBriefHint={missingBriefHint}
                  onDismissMissingBriefHint={() => setMissingBriefHint(null)}
                />
              ) : null}
            </>
          ) : null}
        </div>
      )}
    </article>
  );
}
