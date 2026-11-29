import { Handle, Position } from '@xyflow/react';
import { useZoomTier } from '../../lib/use-zoom-tier.ts';
import { useWorkbench } from '../../store.ts';
import { Icon } from '../icons.tsx';
import type { WorkbenchCardProps } from '../types.ts';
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
  handoffs: '交接包',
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
    .map(line => line.replace(/^#+\s*/, '').trim())
    .filter(Boolean);
  const text = lines.join(' ').trim();
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

export function WorkItemNodeCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();
  const toggleCollapse = useWorkbench(state => state.toggleCollapse);
  const pinArtifactToCanvas = useWorkbench(state => state.pinArtifactToCanvas);
  const notify = useWorkbench(state => state.notify);

  // Degraded read-only card when YAML Frontmatter is broken (ADR-0003)
  if (data.workItemParseError) {
    const err = data.workItemParseError;
    return (
      <article
        className={`wb-node wb-node--work-item wb-node--parse-error wb-node--${tier}${selected ? ' is-selected' : ''}`}
        data-workbench-node-id={id}
        data-node-kind="work-item-parse-error"
        data-node-tier={tier}
        data-work-item-parse-error=""
      >
        <Handle type="target" position={Position.Left} id="in" className="wb-handle wb-handle--anchor wb-handle--anchor-left" />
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
              <span className="wb-work-id">{err.fileName}</span>
            </header>
            <h3 className="wb-work-title">第 {err.line} 行：{err.message}</h3>
            <p className="wb-work-body">原磁盘文件保持未改动（{err.relativePath}）。请在外部编辑器修复 YAML Frontmatter，保存后画布会自动同步。</p>
            {err.rawPreview ? <pre className="wb-work-error-preview">{err.rawPreview.slice(0, 220)}</pre> : null}
          </div>
        )}
        <Handle type="source" position={Position.Right} id="out" className="wb-handle wb-handle--anchor wb-handle--anchor-right" />
      </article>
    );
  }

  const projection = data.workItemProjection;
  if (!projection) return null;

  const { item, blockers, isFrontier, isAttention, activeLease, isRecoverable, linkedArtifacts } = projection;
  const status = resolveStatusBadge(projection);
  const kindLabel = KIND_LABELS[item.kind] ?? item.kind;
  const packIds = Object.keys(item.extensions ?? {});
  const bodySummary = summarizeBody(item.body);

  return (
    <article
      className={[
        'wb-node',
        'wb-node--work-item',
        `wb-node--work-${item.kind}`,
        `wb-node--${tier}`,
        isFrontier ? 'is-frontier' : '',
        isAttention ? 'is-attention' : '',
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
      data-node-tier={tier}
      role="group"
      aria-label={`${kindLabel} ${item.id}：${item.title}`}
    >
      <Handle type="target" position={Position.Left} id="in" className="wb-handle wb-handle--anchor wb-handle--anchor-left" />
      {tier === 'overview' ? (
        <OverviewCardShell
          icon="layers"
          tone="workflow"
          title={`${item.id} · ${item.title}`}
          summary={`${kindLabel} · ${status.label}${item.claimedBy ? ` · 认领：${item.claimedBy}` : ''}`}
          status={status.overviewStatus}
          statusLabel={status.label}
        />
      ) : (
        <div className="wb-work-card">
          <header className="wb-work-card-head drag-handle">
            <span className={`wb-work-kind wb-work-kind--${item.domain}`}>{kindLabel}</span>
            <span className="wb-work-id" title={item.relativePath}>{item.id}</span>
            <span className={`wb-work-chip wb-work-chip--${status.tone}`} data-work-status-chip="">
              {status.label}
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

          <h3 className="wb-work-title" data-work-item-title="">{item.title}</h3>

          {!data.isCollapsed ? (
            <>
              {bodySummary ? <p className="wb-work-body">{bodySummary}</p> : null}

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
                {packIds.map(packId => (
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

              {linkedArtifacts.length > 0 ? (
                <div className="wb-work-artifacts nodrag" data-work-artifacts="">
                  {linkedArtifacts.map(art => (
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
                    </span>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      )}
      <Handle type="source" position={Position.Right} id="out" className="wb-handle wb-handle--anchor wb-handle--anchor-right" />
    </article>
  );
}
