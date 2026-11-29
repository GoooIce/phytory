import { useState, useSyncExternalStore } from 'react';
import { Handle, Position } from '@xyflow/react';
import {
  buildActivationBoundarySummary,
  type PeriodicLoopCardState,
} from '../../../packages/workbench-protocols/src/phytory-loops-contract.mjs';
import {
  getBgGuardSnapshot,
  subscribeBgGuardStore,
} from '../lib/phytory-bg-guard-client.ts';
import {
  activateLoopApi,
  pauseLoopApi,
  resolveMissedLoopDigestApi,
  triggerLoopApi,
  updateLoopContextApi,
  upsertPeriodicLoopCanvasNode,
  type LoopRouteRejectionError,
} from '../lib/phytory-loops-client.ts';
import {
  createFactoryBlueprintApi,
  linkFactoryToSourceProvenanceEdge,
  upsertFactoryPipelineCanvasNode,
} from '../lib/phytory-factory-client.ts';
import { useZoomTier } from '../lib/use-zoom-tier.ts';
import { useWorkbench } from '../store.ts';
import { OverviewCardShell } from './nodes/OverviewCardShell.tsx';
import type { WorkbenchCardProps } from './types.ts';

function statusLabelZh(loop: PeriodicLoopCardState): string {
  if (loop.circuitBreakerOpen && loop.spec.status === 'paused') return '熔断暂停';
  if (loop.spec.status === 'active') return '已激活 active';
  if (loop.spec.status === 'paused') return '已暂停 paused';
  return '草稿 draft';
}

function triggerSummaryZh(loop: PeriodicLoopCardState): string {
  if (loop.spec.trigger_type === 'event') {
    return `事件优先（${loop.spec.event_source || '工作区变更'} · 防抖 ${loop.spec.debounce_ms}ms）`;
  }
  if (loop.spec.trigger_type === 'schedule') {
    return `运行期定时（${loop.spec.schedule_expr || `每 ${loop.spec.interval_minutes ?? 60} 分钟`}）`;
  }
  return '仅人工手动触发';
}

/**
 * Non-blocking `/loop-me` Periodic Loop canvas card (Spec #33, Ticket #50, ADR-0006).
 *
 * Strictly excluded from the blocking work-item DAG; renders collapsed
 * `Trigger → 前置自动步 → Push right 汇总 Checkpoint`, gates activation behind
 * explicit Boundary Confirmation, surfaces single consolidated missed-cycle digests,
 * and shows only compact `decision-brief/1` checkpoints (never raw long drafts).
 */
export function PeriodicLoopCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();
  const loop = data.periodicLoop as PeriodicLoopCardState | undefined;
  const readOnly = useWorkbench((s) => s.readOnly);
  const notify = useWorkbench((s) => s.notify);
  const requestConfirm = useWorkbench((s) => s.requestConfirm);
  const bgGuard = useSyncExternalStore(
    subscribeBgGuardStore,
    getBgGuardSnapshot,
    getBgGuardSnapshot,
  );

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [contextEditorOpen, setContextEditorOpen] = useState(false);
  const [envText, setEnvText] = useState('');
  const [channelsText, setChannelsText] = useState('画布决策简报');
  const [promotionBanner, setPromotionBanner] = useState<{ reason: string; targetSkill: string } | null>(null);

  if (!loop) return null;

  const syncLoopNode = (nextLoop: PeriodicLoopCardState) => {
    useWorkbench.setState((state) => ({
      nodes: upsertPeriodicLoopCanvasNode(state.nodes, nextLoop),
      dirty: true,
      revision: state.revision + 1,
    }));
  };

  const handleActivateWithBoundaryConfirm = async () => {
    if (busyAction || readOnly) return;
    if (bgGuard.emergencyStopped) {
      notify('error', '顶栏全局急停已开启，请先解除急停后再启用该周期循环。');
      return;
    }

    const boundary = buildActivationBoundarySummary(loop.spec);
    const accepted = await requestConfirm({
      title: `边界确认：启用周期循环「${loop.spec.title}」`,
      message: '请核对下方触发条件、只读权限范围与频次上限。确认后该循环将从 draft / paused 切换为 active：',
      details: boundary.items,
      confirmLabel: '确认边界并启用触发',
      cancelLabel: '保持未启用',
      defaultFocus: 'cancel',
    });
    if (!accepted) return;

    setBusyAction('activate');
    setPromotionBanner(null);
    try {
      const res = await activateLoopApi({
        workspaceId: loop.workspaceId,
        loopId: loop.id,
        boundaryConfirmed: true,
      });
      syncLoopNode(res.loop);
      notify('success', `已通过边界确认并启用「${res.loop.spec.title}」（只读受限模式）。`);
    } catch (error) {
      const routeErr = error as LoopRouteRejectionError;
      if (routeErr.routeSuggestion?.targetSkill === 'software-factory') {
        setPromotionBanner({
          reason: routeErr.message,
          targetSkill: 'software-factory',
        });
      }
      notify('error', routeErr.message || '启用周期循环失败');
    } finally {
      setBusyAction(null);
    }
  };

  const handlePause = async () => {
    if (busyAction || readOnly) return;
    setBusyAction('pause');
    try {
      const res = await pauseLoopApi({
        workspaceId: loop.workspaceId,
        loopId: loop.id,
      });
      syncLoopNode(res.loop);
      notify('info', `已暂停周期循环「${res.loop.spec.title}」。`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '暂停周期循环失败');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTriggerOnce = async () => {
    if (busyAction || readOnly) return;
    setBusyAction('trigger');
    setPromotionBanner(null);
    try {
      const res = await triggerLoopApi({
        workspaceId: loop.workspaceId,
        loopId: loop.id,
        triggerKind: 'manual',
      });
      syncLoopNode(res.loop);
      if (res.circuitBreakerTripped) {
        notify('error', `「${loop.spec.title}」连续失败达到熔断阈值，已自动切回 paused。`);
      } else if (res.brief) {
        notify('success', `${res.brief.title} 已推送至检查点。`);
      }
    } catch (error) {
      const routeErr = error as LoopRouteRejectionError;
      if (routeErr.routeSuggestion?.targetSkill === 'software-factory') {
        setPromotionBanner({
          reason: routeErr.message,
          targetSkill: 'software-factory',
        });
      }
      notify('error', routeErr.message || '只读巡检触发失败');
    } finally {
      setBusyAction(null);
    }
  };

  const handleMissedAction = async (action: 'run-once' | 'dismiss') => {
    if (busyAction || readOnly) return;
    setBusyAction(`missed:${action}`);
    try {
      const res = await resolveMissedLoopDigestApi({
        workspaceId: loop.workspaceId,
        loopId: loop.id,
        action,
      });
      syncLoopNode(res.loop);
      notify(
        'info',
        action === 'run-once'
          ? `已合并补跑 1 次「${loop.spec.title}」只读巡检，未触发雪崩补发。`
          : `已忽略关闭期间错过的周期提示。`,
      );
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '处理错过周期提示失败');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveLoopContext = async () => {
    if (busyAction || readOnly) return;
    setBusyAction('context');
    try {
      const res = await updateLoopContextApi({
        workspaceId: loop.workspaceId,
        environment: envText.trim() || undefined,
        channels: channelsText
          .split(/[、,，]/)
          .map((s) => s.trim())
          .filter(Boolean),
      });
      setContextEditorOpen(false);
      notify('success', `已将环境与渠道画像写入 ${res.loopContext.relativePath}（根目录保持清洁）。`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '保存循环上下文画像失败');
    } finally {
      setBusyAction(null);
    }
  };

  const statusTone = loop.circuitBreakerOpen
    ? 'error'
    : loop.spec.status === 'active'
      ? 'active'
      : loop.spec.status === 'paused'
        ? 'paused'
        : 'draft';

  const latestBrief = loop.latestBrief;

  return (
    <article
      className={`wb-node wb-node--loop wb-node--${tier}${selected ? ' is-selected' : ''}`}
      data-workbench-node-id={id}
      data-loop-node={loop.id}
      data-loop-slug={loop.slug}
      data-loop-status={loop.spec.status}
      data-loop-circuit-open={loop.circuitBreakerOpen ? 'true' : 'false'}
      data-loop-non-dag="true"
      data-node-kind="thought"
      data-node-tier={tier}
      role="group"
      aria-label={loop.spec.title}
      onClick={() => useWorkbench.getState().select(id)}
    >
      <Handle type="target" position={Position.Left} id="in" isConnectable={false} className="wb-handle wb-handle--anchor wb-handle--anchor-left" />
      <Handle type="source" position={Position.Right} id="out" isConnectable={false} className="wb-handle wb-handle--anchor wb-handle--anchor-right" />

      {tier === 'overview' ? (
        <OverviewCardShell
          icon="clock"
          tone="workflow"
          title={loop.spec.title}
          summary={`${triggerSummaryZh(loop)} · 简报 ${loop.briefs.length}`}
          status={loop.circuitBreakerOpen ? 'waiting' : loop.spec.status === 'active' ? 'done' : 'draft'}
          statusLabel={statusLabelZh(loop)}
        />
      ) : (
        <>
          <div className="wb-node-head drag-handle">
            <span className={`wb-loop-status-pill wb-loop-status-pill--${statusTone}`} data-loop-status-badge="">
              {statusLabelZh(loop)}
            </span>
            <span className="wb-loop-meta-pill">周期循环 · 只读</span>
            <span className="wb-loop-meta-pill" data-loop-non-dag-pill="true">不进阻塞 DAG</span>
            {loop.spec.source_pack_id ? (
              <span className="wb-loop-meta-pill" data-loop-pack-id={loop.spec.source_pack_id}>
                领域包 · {loop.spec.source_pack_id}
              </span>
            ) : null}
          </div>

          <div className="wb-loop-body nodrag nopan" onClick={(event) => event.stopPropagation()}>
            <div className="wb-loop-title-row">
              <strong className="wb-loop-title">{loop.spec.title}</strong>
              <code className="wb-loop-path" title={loop.relativePath}>{loop.relativePath}</code>
            </div>

            {/* Collapsed 3-stage pipeline: Trigger -> Pre-steps -> Push right Checkpoint */}
            <div className="wb-loop-pipeline" data-loop-pipeline="">
              <div className="wb-loop-stage">
                <span className="wb-loop-stage-k">Trigger</span>
                <span className="wb-loop-stage-v">{triggerSummaryZh(loop)}</span>
              </div>
              <span className="wb-loop-arrow" aria-hidden="true">→</span>
              <div className="wb-loop-stage">
                <span className="wb-loop-stage-k">前置自动步</span>
                <span className="wb-loop-stage-v">
                  {loop.spec.pre_steps.slice(0, 2).join(' · ')}
                </span>
              </div>
              <span className="wb-loop-arrow" aria-hidden="true">→</span>
              <div className="wb-loop-stage">
                <span className="wb-loop-stage-k">Push right 检查点</span>
                <span className="wb-loop-stage-v">仅推送决策简报</span>
              </div>
            </div>

            {/* Missed-schedule single consolidated digest prompt (never avalanche) */}
            {loop.missedDigest ? (
              <div className="wb-loop-missed-banner" data-loop-missed-digest={loop.id}>
                <div className="wb-loop-missed-text">
                  <strong>错过周期单次合并提示（共 {loop.missedDigest.missedCount} 次）</strong>
                  <p>{loop.missedDigest.summary}</p>
                </div>
                <div className="wb-loop-missed-actions">
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-toolbar-btn--primary"
                    data-loop-missed-run-once={loop.id}
                    disabled={busyAction !== null || readOnly}
                    onClick={() => void handleMissedAction('run-once')}
                  >
                    合并补跑 1 次
                  </button>
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-loop-missed-dismiss={loop.id}
                    disabled={busyAction !== null || readOnly}
                    onClick={() => void handleMissedAction('dismiss')}
                  >
                    忽略本次
                  </button>
                </div>
              </div>
            ) : null}

            {/* Circuit-breaker auto-pause notice */}
            {loop.circuitBreakerOpen ? (
              <div className="wb-loop-breaker-banner" data-loop-breaker-banner={loop.id}>
                <span>
                  已连续失败 {loop.consecutiveFailures} 次并自动熔断切回 paused。排查原因后，需再次点击「启用触发」并过边界确认恢复。
                </span>
              </div>
            ) : null}

            {/* Write/batch promotion banner to /software-factory */}
            {promotionBanner ? (
              <div className="wb-loop-promotion-banner" data-loop-factory-promotion="">
                <strong>已阻断轻量直跑：建议升格为自动化工厂蓝图</strong>
                <p>{promotionBanner.reason}</p>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <code>/{promotionBanner.targetSkill}</code>
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-toolbar-btn--primary"
                    data-loop-promote-factory=""
                    disabled={busyAction !== null || readOnly}
                    onClick={() => {
                      void (async () => {
                        setBusyAction('promote-factory');
                        try {
                          const res = await createFactoryBlueprintApi({
                            workspaceId: loop.workspaceId,
                            title: `${loop.spec.title}（工厂蓝图）`,
                            fromLoopId: loop.id,
                            description: `由周期循环「${loop.spec.title}」升格而来，默认草稿态，需补全五问校验并按 Start slow 分级激活。`,
                          });
                          useWorkbench.setState((state) => {
                            const nextNodes = upsertFactoryPipelineCanvasNode(state.nodes, res.factory);
                            const nextEdges = linkFactoryToSourceProvenanceEdge(state.edges, nextNodes, res.factory, id);
                            return {
                              nodes: nextNodes,
                              edges: nextEdges,
                              selectedId: res.factory.nodeId,
                              selectedIds: [res.factory.nodeId],
                              dirty: true,
                              revision: state.revision + 1,
                            };
                          });
                          setPromotionBanner(null);
                          notify('success', `已升格为自动化工厂蓝图草稿「${res.factory.spec.title}」。`);
                        } catch (error) {
                          notify('error', error instanceof Error ? error.message : '升格为工厂蓝图失败');
                        } finally {
                          setBusyAction(null);
                        }
                      })();
                    }}
                  >
                    {busyAction === 'promote-factory' ? '升格中…' : '一键升格为工厂蓝图'}
                  </button>
                </div>
              </div>
            ) : null}

            {/* Primary controls: explicit activation with Boundary Confirmation / one-click pause / run once */}
            <div className="wb-loop-controls">
              {loop.spec.status !== 'active' ? (
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-loop-activate={loop.id}
                  disabled={busyAction !== null || readOnly}
                  onClick={() => void handleActivateWithBoundaryConfirm()}
                >
                  {busyAction === 'activate' ? '启用中…' : '启用触发'}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-loop-pause={loop.id}
                    disabled={busyAction !== null || readOnly}
                    onClick={() => void handlePause()}
                  >
                    {busyAction === 'pause' ? '暂停中…' : '一键暂停'}
                  </button>
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-loop-run-once={loop.id}
                    disabled={busyAction !== null || readOnly || bgGuard.emergencyStopped}
                    onClick={() => void handleTriggerOnce()}
                  >
                    {busyAction === 'trigger' ? '巡检中…' : '立即只读巡检'}
                  </button>
                </>
              )}
              <button
                type="button"
                className="wb-toolbar-btn"
                data-loop-context-toggle={loop.id}
                onClick={() => setContextEditorOpen((v) => !v)}
              >
                {contextEditorOpen ? '收起画像' : '环境画像'}
              </button>
              <span className="wb-loop-lock-hint" title={`防重入锁路径：${loop.lockPath}`}>
                锁：{loop.lockHeld ? '持有中' : '空闲'}
              </span>
            </div>

            {contextEditorOpen ? (
              <div className="wb-loop-context-box" data-loop-context-editor={loop.id}>
                <div className="wb-loop-context-hint">
                  写入 <code>.phytory/wiki/loop-context.md</code>，不在工作区根目录生成 <code>NOTES.md</code>。
                </div>
                <input
                  type="text"
                  className="wb-input"
                  placeholder="运行环境与常用工具（如 macOS + Python 3.13 + pytest）"
                  value={envText}
                  onChange={(e) => setEnvText(e.target.value)}
                  data-loop-context-env=""
                />
                <input
                  type="text"
                  className="wb-input"
                  placeholder="汇报渠道（如 画布决策简报）"
                  value={channelsText}
                  onChange={(e) => setChannelsText(e.target.value)}
                  data-loop-context-channels=""
                />
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-loop-context-save=""
                  disabled={busyAction !== null || readOnly}
                  onClick={() => void handleSaveLoopContext()}
                >
                  {busyAction === 'context' ? '保存中…' : '保存到百科画像'}
                </button>
              </div>
            ) : null}

            {/* Push-right Decision Brief Checkpoint (compact brief only, never raw drafts) */}
            <div className="wb-loop-brief-section" data-loop-brief-section={loop.id}>
              <div className="wb-loop-section-label">检查点决策简报（Decision Brief）</div>
              {latestBrief ? (
                <div
                  className={`wb-loop-brief-card wb-loop-brief-card--${latestBrief.status}`}
                  data-loop-brief-card={latestBrief.id}
                >
                  <div className="wb-loop-brief-head">
                    <strong>{latestBrief.title}</strong>
                    <span>{latestBrief.createdAt.slice(11, 19)}</span>
                  </div>
                  <p className="wb-loop-brief-headline">{latestBrief.headline}</p>
                  {latestBrief.findings.length > 0 ? (
                    <ul className="wb-loop-brief-list">
                      {latestBrief.findings.slice(0, 3).map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  ) : null}
                  {latestBrief.decisionsNeeded.length > 0 ? (
                    <div className="wb-loop-brief-decisions">
                      {latestBrief.decisionsNeeded.slice(0, 2).map((dec) => (
                        <div key={dec.id} className="wb-loop-brief-decision-row">
                          <span>{dec.prompt}</span>
                          <span className="wb-loop-decision-rec">{dec.recommended}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {latestBrief.pointers.length > 0 ? (
                    <div className="wb-loop-brief-pointers">
                      {latestBrief.pointers.slice(0, 3).map((ptr) => (
                        <code key={`${ptr.kind}:${ptr.ref}`}>{ptr.ref}</code>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="wb-loop-brief-empty">
                  暂无检查点简报。通过边界确认并启用后，每次巡检仅在此推送紧凑决策简报。
                </p>
              )}
            </div>
          </div>
        </>
      )}
    </article>
  );
}
