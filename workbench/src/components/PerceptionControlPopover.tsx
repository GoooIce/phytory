import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../canvas/icons.tsx';
import {
  cuaActivityStore,
  useCuaActivitySnapshot,
  type CuaActivityStore,
} from '../lib/cua-activity-slice.ts';
import {
  getDefaultHostEnvironmentPort,
  type DesktopCapabilitiesSnapshot,
  type HostEnvironmentPort,
} from '../lib/host-environment-port.ts';
import {
  liveVoiceController,
  useLiveVoiceControllerSnapshot,
} from '../lib/live-voice-controller.ts';
import { executeEmergencyPauseAllPerception } from '../lib/perception-emergency-stop.ts';
import {
  useVoiceOrchestratorSnapshot,
  voiceOrchestrator,
} from '../lib/voice-orchestrator-store.ts';
import {
  computePopoverPosition,
  handlePopoverOutsidePointerDown,
  isPopoverImeComposing,
  resolvePortalContainer,
  restorePopoverTriggerFocus,
  type PopoverSizeLike,
} from '../lib/popover-menu.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import { useDesktopCapabilitiesController } from '../lib/settings-slices/desktop-capabilities-slice.ts';
import type { WorkbenchRoute } from '../lib/ui-slice.ts';
import { useWorkbench } from '../store.ts';

const POPOVER_ESTIMATED_WIDTH = 312;
const POPOVER_ESTIMATED_HEIGHT = 360;
const VIEWPORT_PADDING = 12;
const TRIGGER_GAP = 6;

export interface PerceptionControlPopoverProps {
  readonly locale: WorkbenchLocale;
  readonly route: WorkbenchRoute | string;
  readonly readOnly: boolean;
  readonly bindingTargetLabel: string;
  readonly env?: HostEnvironmentPort;
  readonly cuaStore?: CuaActivityStore;
  readonly initialCapabilitiesSnapshot?: DesktopCapabilitiesSnapshot;
  readonly initialOpen?: boolean;
}

export function PerceptionControlPopover({
  locale,
  route,
  readOnly,
  bindingTargetLabel,
  env: providedEnv,
  cuaStore = cuaActivityStore,
  initialCapabilitiesSnapshot,
  initialOpen = false,
}: PerceptionControlPopoverProps) {
  const isEn = locale === 'en';
  const env = providedEnv ?? getDefaultHostEnvironmentPort();
  const dialogId = useId();
  const [open, setOpen] = useState(initialOpen);
  const [prevRoute, setPrevRoute] = useState(route);
  const [pausing, setPausing] = useState(false);

  if (prevRoute !== route) {
    setPrevRoute(route);
    if (open) setOpen(false);
  }
  const [portalTarget, setPortalTarget] = useState<ShadowRoot | HTMLElement | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>({
    left: VIEWPORT_PADDING,
    top: 56,
  });

  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const { snapshot: capSlice, controller } = useDesktopCapabilitiesController(env, {
    initialSnapshot: initialCapabilitiesSnapshot,
  });
  const cuaSnap = useCuaActivitySnapshot(cuaStore);
  const liveVoiceSnap = useLiveVoiceControllerSnapshot(liveVoiceController);
  const voiceSnap = useVoiceOrchestratorSnapshot(voiceOrchestrator);

  const { capabilities, hasCapabilitiesBridge, saving } = capSlice;
  const { prefs, effective, safeMode, restartRequired } = capabilities;

  const activeRunningCuaApps = cuaSnap.activeApps.filter((app) => app.status === 'running');
  const pendingCuaApprovals = cuaSnap.pendingApprovals;
  const hasCuaGrantsOrActive =
    cuaSnap.allowedApps.length > 0
    || activeRunningCuaApps.length > 0
    || pendingCuaApprovals.length > 0;

  const voiceCapturing = !safeMode && (liveVoiceSnap.capturing || voiceSnap.listening);
  const voiceOn = liveVoiceController.isMounted() ? voiceCapturing : effective.voiceListeningEnabled;
  const voiceStandby = !safeMode && effective.voiceListeningEnabled && !voiceCapturing && liveVoiceController.isMounted();
  const effectiveVoiceSubmitMode = liveVoiceController.isMounted() ? voiceSnap.submitMode : prefs.voiceSubmitMode;
  const timelineOn = effective.timelineMemoryEnabled;
  const cuaOn = effective.cuaEnabled || activeRunningCuaApps.length > 0;
  const activeCount = (voiceOn ? 1 : 0) + (timelineOn ? 1 : 0) + (cuaOn ? 1 : 0);
  const anyActive = activeCount > 0 || voiceStandby || hasCuaGrantsOrActive;
  const timelineOnlyActive = timelineOn && !voiceOn;

  const triggerState = safeMode
    ? 'safe-mode'
    : pendingCuaApprovals.length > 0
      ? 'attention'
      : activeCount > 0
        ? 'active'
        : 'idle';

  const subSwitchesLocked =
    readOnly
    || safeMode
    || saving
    || pausing
    || !hasCapabilitiesBridge
    || !prefs.experimentalDesktopCapabilitiesEnabled;

  const updateAnchorPosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    if (!triggerEl || typeof window === 'undefined') return;
    const rect = triggerEl.getBoundingClientRect();
    const measured = panelRef.current?.getBoundingClientRect();
    const panelSize: PopoverSizeLike = {
      width: measured && measured.width > 0 ? measured.width : POPOVER_ESTIMATED_WIDTH,
      height: measured && measured.height > 0 ? measured.height : POPOVER_ESTIMATED_HEIGHT,
    };
    const pos = computePopoverPosition(
      rect,
      { width: window.innerWidth, height: window.innerHeight },
      {
        panelWidth: panelSize.width,
        estimatedHeight: panelSize.height,
        align: 'end',
        margin: VIEWPORT_PADDING,
        gap: TRIGGER_GAP,
        flipMode: 'top',
      },
    );
    setPosition({
      left: pos.left,
      top: pos.top ?? VIEWPORT_PADDING,
    });
  }, []);

  useLayoutEffect(() => {
    const resolved = resolvePortalContainer(wrapRef.current);
    if (resolved) setPortalTarget(resolved);
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const resolved = resolvePortalContainer(wrapRef.current);
    if (resolved) setPortalTarget(resolved);
    updateAnchorPosition();
  }, [open, updateAnchorPosition]);

  useEffect(() => {
    if (!open) return undefined;
    const rafId = requestAnimationFrame(() => {
      updateAnchorPosition();
      const firstFocusable = panelRef.current?.querySelector<HTMLElement>(
        'button:not([disabled]), input:not([disabled])',
      );
      firstFocusable?.focus({ preventScroll: true });
    });

    const onPointerDown = (event: MouseEvent) => {
      handlePopoverOutsidePointerDown(event, {
        panel: panelRef.current,
        trigger: triggerRef.current,
        onClose: () => setOpen(false),
      });
    };
    const onResize = () => updateAnchorPosition();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isPopoverImeComposing(event)) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        requestAnimationFrame(() => restorePopoverTriggerFocus(triggerRef.current));
      }
    };

    document.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, updateAnchorPosition]);

  const handleEmergencyStop = async () => {
    if (pausing) return;
    setPausing(true);
    try {
      await executeEmergencyPauseAllPerception({
        env,
        cuaStore,
        reason: 'topbar-popover',
      });
      useWorkbench.getState().notify(
        'info',
        isEn
          ? 'Paused all desktop perception, cleared Screen Ink, and revoked active CUA grants.'
          : '已一键暂停全部桌面感知与操控、清空屏幕标注并撤销活跃应用授权。',
      );
    } finally {
      setPausing(false);
    }
  };

  const handleStartScreenInk = async () => {
    if (!prefs.experimentalDesktopCapabilitiesEnabled || safeMode || readOnly) return;
    const overlays = env.getDesktopBridge()?.overlays;
    if (overlays && typeof overlays.dispatchScreenInk === 'function') {
      await overlays.dispatchScreenInk({ action: 'start-capture', source: 'topbar' });
    }
    setOpen(false);
  };

  const handleOpenSettings = () => {
    setOpen(false);
    useWorkbench.getState().openSettingsSection('desktop-capabilities');
  };

  const handleRevokeAllCua = async () => {
    const res = await cuaStore.revokeAllApps();
    useWorkbench.getState().notify(
      res.ok ? 'info' : 'error',
      isEn
        ? (res.ok ? 'Revoked all Controlled CUA application grants.' : 'Failed to revoke some CUA grants.')
        : (res.ok ? '已撤销全部受控桌面操控应用授权。' : '部分受控桌面操控应用授权撤销失败。'),
    );
  };

  const triggerSummary = (() => {
    if (safeMode) {
      return isEn ? 'Desktop perception disabled (Safe Mode)' : '桌面感知与操控（安全模式已禁用）';
    }
    const parts: string[] = [];
    if (voiceOn) parts.push(isEn ? 'Voice listening' : '语音监听中');
    if (timelineOn) parts.push(isEn ? 'Timeline recording' : '时间轴录制中');
    if (cuaOn) {
      parts.push(
        activeRunningCuaApps.length > 0
          ? (isEn ? `CUA (${activeRunningCuaApps.length})` : `桌面操控中 (${activeRunningCuaApps.length})`)
          : (isEn ? 'CUA ready' : '受控操控已启用'),
      );
    }
    if (parts.length === 0) {
      return isEn ? 'Desktop perception & CUA: off' : '桌面感知与受控操控：已关闭';
    }
    return parts.join(' · ');
  })();

  const voiceSubmitLabel = effectiveVoiceSubmitMode === 'draft-only'
    ? (isEn ? 'Draft only' : '仅填草稿手动发送')
    : (isEn ? '1.2 s auto-submit' : '1.2 s 自动提交');

  const routeBindingPrefix = route === 'session'
    ? (isEn ? 'Session target' : '会话绑定')
    : (isEn ? 'Canvas target' : '画布绑定');

  const popoverNode = open ? (
    <div
      ref={panelRef}
      id={dialogId}
      className="wb-portal-popover wb-perception-popover nodrag nopan"
      role="dialog"
      aria-modal="false"
      aria-label={isEn ? 'Desktop Perception & Controlled CUA' : '桌面感知与受控操控'}
      data-perception-hub-popover=""
      style={{ left: position.left, top: position.top }}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wb-perception-head">
        <span className="wb-perception-title">
          {isEn ? 'Perception & Controlled CUA' : '桌面感知与受控操控'}
        </span>
        <span className="wb-perception-badge">
          {activeCount > 0
            ? (isEn ? `${activeCount} active` : `${activeCount} 项运行中`)
            : (isEn ? 'All off' : '全部关闭')}
        </span>
      </div>

      <button
        type="button"
        className={`wb-perception-emergency-btn${anyActive ? ' is-active' : ''}`}
        disabled={pausing || (!anyActive && !hasCapabilitiesBridge)}
        onClick={() => { void handleEmergencyStop(); }}
        data-perception-emergency-stop=""
      >
        <Icon name="shield-stop" size={14} />
        <span>
          {pausing
            ? (isEn ? 'Pausing…' : '正在急停…')
            : (isEn ? 'Pause All Perception & CUA' : '一键暂停全部感知与操控')}
        </span>
      </button>

      {safeMode ? (
        <div className="wb-perception-notice is-warn" role="status" data-perception-safe-mode-notice="">
          {isEn
            ? 'Safe Mode is active: voice, timeline memory, and CUA are forcefully disabled.'
            : '当前处于安全模式：实时语音监听、桌面时间轴记忆与受控桌面操控均已强制停用。'}
        </div>
      ) : !hasCapabilitiesBridge ? (
        <div className="wb-perception-notice" role="status" data-perception-non-desktop-notice="">
          {isEn
            ? 'Available inside Phytory Desktop app. All perception switches default to off.'
            : '仅在 Phytory 桌面端应用内可切换；当前环境保持默认关闭。'}
        </div>
      ) : !prefs.experimentalDesktopCapabilitiesEnabled ? (
        <div className="wb-perception-notice" role="status" data-perception-optin-notice="">
          {isEn
            ? 'Experimental master switch is off. Enable opt-in inside Settings first.'
            : '实验总开关尚未开启，请先前往「设置 → 桌面感知与受控操控」显式开启。'}
        </div>
      ) : null}

      <div className="wb-perception-list">
        <div className="wb-perception-row" data-perception-row="voice">
          <div className="wb-perception-row-main">
            <span className={`wb-perception-row-icon${voiceOn ? ' is-active' : ''}`}>
              <Icon name="mic" size={13} />
            </span>
            <div className="wb-perception-row-copy">
              <div className="wb-perception-row-title">
                <span>{isEn ? 'Live Voice Listening' : '实时语音监听'}</span>
                <span className={`wb-perception-status-tag${voiceOn ? ' is-on' : ''}`}>
                  {voiceOn
                    ? (isEn ? 'Listening' : '监听中')
                    : voiceStandby
                      ? (isEn ? 'Standby' : '待机')
                      : (isEn ? 'Off' : '已关闭')}
                </span>
              </div>
              <div className="wb-perception-row-meta">
                {routeBindingPrefix}: {bindingTargetLabel}
              </div>
              <div className="wb-perception-row-meta-actions">
                <span className="wb-perception-meta-chip">{voiceSubmitLabel}</span>
                {hasCapabilitiesBridge && !subSwitchesLocked ? (
                  <button
                    type="button"
                    className="wb-perception-inline-link"
                    data-perception-voice-submit-mode=""
                    onClick={() => {
                      const nextMode = effectiveVoiceSubmitMode === 'draft-only' ? 'auto-countdown' : 'draft-only';
                      void liveVoiceController.setSubmitMode(nextMode, { env });
                    }}
                  >
                    {effectiveVoiceSubmitMode === 'draft-only'
                      ? (isEn ? 'Switch to 1.2 s' : '切回 1.2 s')
                      : (isEn ? 'Draft only' : '改仅填草稿')}
                  </button>
                ) : (
                  <span data-perception-voice-submit-mode="" className="wb-sr-only">{voiceSubmitLabel}</span>
                )}
              </div>
            </div>
            <label className="wb-settings-switch-wrap">
              <input
                type="checkbox"
                role="switch"
                className="wb-settings-switch-input"
                checked={liveVoiceController.isMounted() ? voiceCapturing : prefs.voiceListeningEnabled}
                disabled={subSwitchesLocked || liveVoiceSnap.starting}
                onChange={(event) => {
                  const nextChecked = event.currentTarget.checked;
                  void liveVoiceController.setVoiceListeningEnabled(nextChecked, { env });
                }}
                aria-label={isEn ? 'Toggle Live Voice Listening' : '切换实时语音监听'}
                data-perception-toggle-voice=""
              />
              <span className="wb-settings-switch-track" aria-hidden="true">
                <span className="wb-settings-switch-thumb" />
              </span>
            </label>
          </div>
        </div>

        <div className="wb-perception-row" data-perception-row="timeline">
          <div className="wb-perception-row-main">
            <span className={`wb-perception-row-icon${timelineOn ? ' is-active' : ''}`}>
              <Icon name="clock" size={13} />
            </span>
            <div className="wb-perception-row-copy">
              <div className="wb-perception-row-title">
                <span>{isEn ? 'Desktop Timeline Memory' : '桌面时间轴记忆'}</span>
                <span className={`wb-perception-status-tag${timelineOn ? ' is-on' : ''}`}>
                  {timelineOn ? (isEn ? 'Recording' : '录制中') : (isEn ? 'Off' : '已关闭')}
                </span>
              </div>
              <div className="wb-perception-row-meta">
                {timelineOnlyActive
                  ? (isEn
                    ? 'Menu bar / tray indicator only · no floating window'
                    : '仅通过菜单栏/托盘与本入口标示，绝不弹出悬浮窗')
                  : (isEn
                    ? `Whitelist: ${prefs.timelineAppWhitelist.length} apps · Private dir`
                    : `白名单 ${prefs.timelineAppWhitelist.length} 个应用 · 私有隔离存储`)}
              </div>
            </div>
            <label className="wb-settings-switch-wrap">
              <input
                type="checkbox"
                role="switch"
                className="wb-settings-switch-input"
                checked={prefs.timelineMemoryEnabled}
                disabled={subSwitchesLocked}
                onChange={(event) => {
                  void controller.update({ timelineMemoryEnabled: event.currentTarget.checked });
                }}
                aria-label={isEn ? 'Toggle Desktop Timeline Memory' : '切换桌面时间轴记忆'}
                data-perception-toggle-timeline=""
              />
              <span className="wb-settings-switch-track" aria-hidden="true">
                <span className="wb-settings-switch-thumb" />
              </span>
            </label>
          </div>
        </div>

        <div className="wb-perception-row" data-perception-row="cua">
          <div className="wb-perception-row-main">
            <span className={`wb-perception-row-icon${cuaOn ? ' is-active' : ''}`}>
              <Icon name="desktop" size={13} />
            </span>
            <div className="wb-perception-row-copy">
              <div className="wb-perception-row-title">
                <span>{isEn ? 'Controlled Desktop CUA' : '受控桌面操控'}</span>
                <span className={`wb-perception-status-tag${pendingCuaApprovals.length > 0 ? ' is-warn' : (cuaOn ? ' is-on' : '')}`}>
                  {pendingCuaApprovals.length > 0
                    ? (isEn ? `${pendingCuaApprovals.length} pending` : `${pendingCuaApprovals.length} 待审批`)
                    : activeRunningCuaApps.length > 0
                      ? (isEn ? `${activeRunningCuaApps.length} app active` : `操控 ${activeRunningCuaApps.length} 个应用`)
                      : cuaOn
                        ? (isEn ? 'Enabled' : '已启用')
                        : (isEn ? 'Off' : '已关闭')}
                </span>
              </div>
              <div className="wb-perception-row-meta">
                {isEn
                  ? 'Physical input locked (permanent)'
                  : '物理鼠键已锁定禁止（不可解除）'}
              </div>
              {hasCuaGrantsOrActive ? (
                <div className="wb-perception-row-meta-actions">
                  <button
                    type="button"
                    className="wb-perception-inline-link is-danger"
                    disabled={cuaSnap.revoking}
                    onClick={() => { void handleRevokeAllCua(); }}
                    data-perception-revoke-cua-apps=""
                  >
                    {isEn ? 'Revoke all app grants' : '一键撤销全部应用授权'}
                  </button>
                </div>
              ) : null}
            </div>
            <label className="wb-settings-switch-wrap">
              <input
                type="checkbox"
                role="switch"
                className="wb-settings-switch-input"
                checked={prefs.cuaEnabled}
                disabled={subSwitchesLocked}
                onChange={(event) => {
                  void controller.update({ cuaEnabled: event.currentTarget.checked });
                }}
                aria-label={isEn ? 'Toggle Controlled Desktop CUA' : '切换受控桌面操控'}
                data-perception-toggle-cua=""
              />
              <span className="wb-settings-switch-track" aria-hidden="true">
                <span className="wb-settings-switch-thumb" />
              </span>
            </label>
          </div>
        </div>
      </div>

      {restartRequired ? (
        <div className="wb-perception-notice is-warn" role="status">
          {isEn
            ? 'Restart backend engine to mount/unmount voice or CUA runtime plugins.'
            : '重启后台引擎后按新开关装配或卸载语音与操控插件。'}
        </div>
      ) : null}

      <div className="wb-perception-footer">
        <button
          type="button"
          className="wb-perception-footer-btn"
          disabled={subSwitchesLocked}
          onClick={() => { void handleStartScreenInk(); }}
          data-perception-start-ink=""
        >
          <Icon name="pen" size={13} />
          <span>{isEn ? 'Screen Ink' : '开始屏幕圈图'}</span>
        </button>
        <button
          type="button"
          className="wb-perception-footer-btn"
          disabled={readOnly}
          onClick={handleOpenSettings}
          data-perception-open-settings=""
        >
          <Icon name="sliders" size={13} />
          <span>{isEn ? 'Settings…' : '打开设置…'}</span>
        </button>
      </div>
    </div>
  ) : null;

  return (
    <div ref={wrapRef} className="wb-perception-popover-wrap">
      <button
        ref={triggerRef}
        type="button"
        className={`wb-perception-trigger is-${triggerState}${open ? ' is-open' : ''}`}
        data-perception-hub-trigger=""
        data-perception-state={triggerState}
        data-perception-active-count={activeCount}
        data-perception-voice={voiceOn ? 'on' : 'off'}
        data-perception-timeline={timelineOn ? 'on' : 'off'}
        data-perception-cua={cuaOn ? 'on' : 'off'}
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        aria-label={triggerSummary}
        data-tooltip={open ? undefined : triggerSummary}
        onClick={(event) => {
          event.stopPropagation();
          if (open) {
            setOpen(false);
          } else {
            const resolved = resolvePortalContainer(wrapRef.current);
            if (resolved) setPortalTarget(resolved);
            updateAnchorPosition();
            setOpen(true);
          }
        }}
      >
        <Icon name="perception" size={14} />
        <span
          className={`wb-perception-dot is-${triggerState}`}
          aria-hidden="true"
        />
      </button>
      {popoverNode ? (portalTarget ? createPortal(popoverNode, portalTarget) : (initialOpen ? popoverNode : null)) : null}
    </div>
  );
}
