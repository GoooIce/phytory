import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  dismissBgAlertApi,
  getBgGuardSnapshot,
  getVisibleBgAlerts,
  resumeBgGuardApi,
  retainBgGuardSync,
  subscribeBgGuardStore,
  triggerBgEmergencyStopApi,
} from '../lib/phytory-bg-guard-client.ts';
import { fetchLoopsStateApi, upsertPeriodicLoopCanvasNode } from '../lib/phytory-loops-client.ts';
import { fetchFactoriesStateApi, upsertFactoryPipelineCanvasNode } from '../lib/phytory-factory-client.ts';
import { useWorkbench } from '../store.ts';

/**
 * Always-visible topbar global emergency stop switch ("暂停全部后台循环/工厂")
 * shared across Periodic Loops (#50) and Factory Blueprints (#51) per ADR-0006.
 */
export function PhytoryBgEmergencyStopButton() {
  const guard = useSyncExternalStore(
    subscribeBgGuardStore,
    getBgGuardSnapshot,
    getBgGuardSnapshot,
  );
  const [busy, setBusy] = useState(false);
  const notify = useWorkbench((s) => s.notify);
  const requestConfirm = useWorkbench((s) => s.requestConfirm);

  useEffect(() => retainBgGuardSync(), []);

  const syncWorkspaceLoopsAfterStop = async () => {
    const wsId = useWorkbench.getState().phytoryWorkspaceId;
    if (!wsId) return;
    try {
      const [loopsState, factoriesState] = await Promise.all([
        fetchLoopsStateApi(wsId).catch(() => null),
        fetchFactoriesStateApi(wsId).catch(() => null),
      ]);
      useWorkbench.setState((prev) => {
        let nextNodes = prev.nodes;
        if (loopsState) {
          for (const loop of loopsState.loops) {
            if (nextNodes.some((n) => n.id === loop.nodeId)) {
              nextNodes = upsertPeriodicLoopCanvasNode(nextNodes, loop);
            }
          }
        }
        if (factoriesState) {
          for (const factory of factoriesState.factories) {
            if (nextNodes.some((n) => n.id === factory.nodeId)) {
              nextNodes = upsertFactoryPipelineCanvasNode(nextNodes, factory);
            }
          }
        }
        return { nodes: nextNodes };
      });
    } catch {
      // Best-effort canvas refresh after emergency stop.
    }
  };

  const handleEmergencyStop = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await triggerBgEmergencyStopApi('用户点击顶栏全局急停开关，已暂停全部后台循环与工厂调度。');
      await syncWorkspaceLoopsAfterStop();
      notify('error', '已暂停全部后台循环/工厂：已阻断新的后台调度并暂停所有活跃循环。');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '触发全局急停失败');
    } finally {
      setBusy(false);
    }
  };

  const handleResumeGuard = async () => {
    if (busy) return;
    const confirmed = await requestConfirm({
      title: '解除后台全局急停',
      message: '解除全局急停后，系统将允许你手动重新启用单个周期循环或工厂运行。此前已暂停的循环仍保持 paused，不会自动恢复。',
      details: [
        `共享后台并发上限：≤ ${guard.concurrencyLimit} 个并发槽位`,
        `连续失败熔断阈值：${guard.failureThreshold} 次自动暂停`,
      ],
      confirmLabel: '确认解除急停',
      cancelLabel: '保持急停',
      defaultFocus: 'cancel',
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await resumeBgGuardApi(true);
      notify('success', '已解除后台全局急停。原已暂停的循环保持 paused，需逐项确认后再启用。');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '解除全局急停失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={`wb-bg-guard-control${guard.emergencyStopped ? ' is-stopped' : ''}`}
      data-bg-guard-control=""
      data-bg-emergency-stopped={guard.emergencyStopped ? 'true' : 'false'}
      data-bg-active-count={guard.activeCount}
      data-bg-concurrency-limit={guard.concurrencyLimit}
    >
      <span
        className="wb-bg-concurrency-pill"
        data-bg-concurrency-badge=""
        title={`后台循环与本地工厂共享并发上限 ≤ ${guard.concurrencyLimit}，当前活跃 ${guard.activeCount}，排队 ${guard.queuedCount}`}
      >
        后台 {guard.activeCount}/{guard.concurrencyLimit}
      </span>
      {guard.emergencyStopped ? (
        <button
          type="button"
          className="wb-toolbar-btn wb-bg-emergency-btn is-stopped"
          data-bg-emergency-resume=""
          disabled={busy}
          title="后台全局急停已生效，点击确认后可解除急停"
          onClick={() => void handleResumeGuard()}
        >
          <span>{busy ? '处理中…' : '已全局急停 · 解除'}</span>
        </button>
      ) : (
        <button
          type="button"
          className="wb-toolbar-btn wb-bg-emergency-btn"
          data-bg-emergency-stop=""
          disabled={busy}
          title="立即暂停全部活跃后台循环/工厂，并阻断新的后台调度"
          onClick={() => void handleEmergencyStop()}
        >
          <span>{busy ? '暂停中…' : '暂停全部后台循环/工厂'}</span>
        </button>
      )}
    </div>
  );
}

/**
 * Bottom-left Top Layer (`popover="manual"`) compact Decision Brief alert stack
 * for 2-consecutive-failure circuit-breaker auto-pauses and global emergency stops.
 */
export function PhytoryBgAlertLayer() {
  const guard = useSyncExternalStore(
    subscribeBgGuardStore,
    getBgGuardSnapshot,
    getBgGuardSnapshot,
  );
  const popoverRef = useRef<HTMLDivElement>(null);
  const visibleAlerts = getVisibleBgAlerts(guard);
  const select = useWorkbench((s) => s.select);
  const notify = useWorkbench((s) => s.notify);

  useEffect(() => retainBgGuardSync(), []);

  useEffect(() => {
    const el = popoverRef.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (!el) return;
    if (visibleAlerts.length > 0) {
      try {
        if (typeof el.showPopover === 'function' && !el.matches(':popover-open')) {
          el.showPopover();
        }
      } catch {
        // Fallback to fixed bottom-left positioning when Popover API is unavailable.
      }
    } else {
      try {
        if (typeof el.hidePopover === 'function' && el.matches(':popover-open')) {
          el.hidePopover();
        }
      } catch {
        // Ignore already-closed state.
      }
    }
  }, [visibleAlerts.length]);

  const handleDismiss = async (alertId: string) => {
    try {
      await dismissBgAlertApi(alertId);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '关闭异常简报失败');
    }
  };

  const handleFocusSource = (sourceId: string | null) => {
    if (!sourceId) return;
    const nodes = useWorkbench.getState().nodes;
    const match = nodes.find(
      (n) => n.data.periodicLoop?.id === sourceId || n.data.factoryPipeline?.id === sourceId || n.id === sourceId,
    );
    if (match) {
      select(match.id);
    }
  };

  return (
    <div
      ref={popoverRef}
      className={`wb-bg-alert-layer${visibleAlerts.length === 0 ? ' is-empty' : ''}`}
      popover="manual"
      role="region"
      aria-label="后台异常决策简报"
      data-bg-alert-layer=""
      data-bg-alert-anchor="bottom-left"
    >
      {visibleAlerts.slice(0, 3).map((alert) => (
        <section
          key={alert.id}
          className={`wb-bg-alert-card wb-bg-alert-card--${alert.kind}`}
          role="alert"
          data-bg-alert-card={alert.id}
          data-bg-alert-kind={alert.kind}
          data-bg-alert-source={alert.sourceId ?? ''}
        >
          <div className="wb-bg-alert-head">
            <span className="wb-bg-alert-badge">
              {alert.kind === 'circuit-breaker' ? '自动熔断 · 决策简报' : '全局急停 · 决策简报'}
            </span>
            <button
              type="button"
              className="wb-link-btn wb-bg-alert-close"
              data-bg-alert-dismiss={alert.id}
              onClick={() => void handleDismiss(alert.id)}
            >
              关闭
            </button>
          </div>
          <strong className="wb-bg-alert-title">{alert.brief.title}</strong>
          <p className="wb-bg-alert-headline">{alert.brief.headline}</p>
          {alert.brief.pointers.length > 0 ? (
            <div className="wb-bg-alert-pointers">
              {alert.brief.pointers.slice(0, 2).map((ptr) => (
                <code key={`${ptr.kind}:${ptr.ref}`} className="wb-bg-alert-pointer">
                  {ptr.ref}
                </code>
              ))}
            </div>
          ) : null}
          <div className="wb-bg-alert-actions">
            {alert.sourceId && alert.sourceId !== 'global-emergency-stop' ? (
              <button
                type="button"
                className="wb-toolbar-btn"
                data-bg-alert-focus={alert.sourceId}
                onClick={() => handleFocusSource(alert.sourceId)}
              >
                {alert.source === 'factory-blueprint' ? '定位工厂区域框' : '定位循环卡片'}
              </button>
            ) : null}
            <button
              type="button"
              className="wb-toolbar-btn"
              onClick={() => void handleDismiss(alert.id)}
            >
              已知悉
            </button>
          </div>
        </section>
      ))}
    </div>
  );
}
