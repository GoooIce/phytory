import { useEffect, useRef, useState } from 'react';
import { validateScreenInkShortcut } from '../../../../packages/workbench-protocols/src/screen-ink-contract.mjs';
import {
  cuaActivityStore,
  useCuaActivitySnapshot,
  type CuaActivityStore,
} from '../../lib/cua-activity-slice.ts';
import {
  getDefaultHostEnvironmentPort,
  type DesktopCapabilitiesSnapshot,
  type DesktopMediaPermissionSnapshot,
  type HostEnvironmentPort,
} from '../../lib/host-environment-port.ts';
import { executeEmergencyPauseAllPerception } from '../../lib/perception-emergency-stop.ts';
import type { WorkbenchLocale, WorkbenchTheme } from '../../lib/settings.ts';
import {
  openDesktopPermissionSettings,
  useDesktopCapabilitiesController,
} from '../../lib/settings-slices/desktop-capabilities-slice.ts';

function formatPermissionBadge(
  granted: boolean | null | undefined,
  isEn: boolean,
): { label: string; className: string } {
  if (granted === true) {
    return {
      label: isEn ? 'Granted' : '已授权',
      className: 'wb-cua-perm-badge is-ok',
    };
  }
  if (granted === false) {
    return {
      label: isEn ? 'Not granted' : '未授权',
      className: 'wb-cua-perm-badge is-warn',
    };
  }
  return {
    label: isEn ? 'Unchecked' : '待查询',
    className: 'wb-cua-perm-badge',
  };
}

export function DesktopCapabilitiesSection({
  focused = false,
  locale = 'zh',
  theme,
  env: providedEnv,
  cuaStore = cuaActivityStore,
  initialSnapshot,
}: {
  focused?: boolean;
  locale?: WorkbenchLocale;
  theme?: WorkbenchTheme;
  env?: HostEnvironmentPort;
  cuaStore?: CuaActivityStore;
  initialSnapshot?: DesktopCapabilitiesSnapshot;
}) {
  const env = providedEnv ?? getDefaultHostEnvironmentPort();
  const { snapshot, controller } = useDesktopCapabilitiesController(env, { initialSnapshot });
  const cuaSnap = useCuaActivitySnapshot(cuaStore);
  const [mediaPermStatus, setMediaPermStatus] = useState<DesktopMediaPermissionSnapshot | null>(null);
  const [pausingAll, setPausingAll] = useState(false);
  const [shortcutDraft, setShortcutDraft] = useState<string>(initialSnapshot?.prefs.screenInkShortcut ?? '');
  const [shortcutError, setShortcutError] = useState<string | null>(null);
  const permPollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const permPollTargetRef = useRef<'accessibility' | 'screen' | null>(null);

  const isEn = locale === 'en';
  const { capabilities, hasCapabilitiesBridge, saving, error } = snapshot;
  const { prefs, effective, safeMode, restartRequired } = capabilities;

  useEffect(() => {
    setShortcutDraft(prefs.screenInkShortcut ?? '');
    setShortcutError(null);
  }, [prefs.screenInkShortcut]);

  useEffect(() => {
    if (!effective.cuaEnabled) return;
    void cuaStore.refresh();
  }, [cuaStore, effective.cuaEnabled]);

  useEffect(() => {
    const permBridge = env.getDesktopBridge()?.permissions;
    const canReadMedia = Boolean(permBridge && typeof permBridge.getMediaStatus === 'function');
    let cancelled = false;

    const refreshOnFocus = () => {
      if (canReadMedia) {
        void permBridge!.getMediaStatus()
          .then((status) => {
            if (!cancelled) setMediaPermStatus(status);
          })
          .catch(() => {});
      }
      if (effective.cuaEnabled) {
        void cuaStore.refresh();
      }
    };

    if (canReadMedia) {
      void permBridge!.getMediaStatus()
        .then((status) => {
          if (!cancelled) setMediaPermStatus(status);
        })
        .catch(() => {});
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('focus', refreshOnFocus);
    }

    return () => {
      cancelled = true;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('focus', refreshOnFocus);
      }
      if (permPollTimerRef.current !== null) {
        clearInterval(permPollTimerRef.current);
        permPollTimerRef.current = null;
        permPollTargetRef.current = null;
      }
    };
  }, [env, cuaStore, effective.cuaEnabled]);

  const controlsLocked = !hasCapabilitiesBridge || safeMode || saving || pausingAll;
  const subSwitchesLocked = controlsLocked || !prefs.experimentalDesktopCapabilitiesEnabled;

  const runningByAppId = new Set(
    cuaSnap.activeApps.filter((app) => app.status === 'running').map((app) => app.appId),
  );
  const mergedAuthorizedApps = (() => {
    const byId = new Map<string, { id: string; name: string; executablePath?: string; running: boolean }>();
    for (const grant of cuaSnap.allowedApps) {
      byId.set(grant.id, {
        id: grant.id,
        name: grant.name,
        executablePath: grant.executablePath,
        running: runningByAppId.has(grant.id),
      });
    }
    for (const active of cuaSnap.activeApps) {
      if (active.status !== 'running' || byId.has(active.appId)) continue;
      byId.set(active.appId, {
        id: active.appId,
        name: active.appName,
        running: true,
      });
    }
    return [...byId.values()];
  })();

  const anyActive =
    effective.voiceListeningEnabled
    || effective.timelineMemoryEnabled
    || effective.cuaEnabled
    || runningByAppId.size > 0
    || cuaSnap.allowedApps.length > 0
    || cuaSnap.pendingApprovals.length > 0;

  const handleRefreshCuaPermissions = async () => {
    const tasks: Array<Promise<unknown>> = [cuaStore.refresh()];
    const permBridge = env.getDesktopBridge()?.permissions;
    if (permBridge && typeof permBridge.getMediaStatus === 'function') {
      tasks.push(
        permBridge.getMediaStatus()
          .then((status) => { setMediaPermStatus(status); })
          .catch(() => {}),
      );
    }
    await Promise.allSettled(tasks);
  };

  const sysStatus = cuaSnap.systemStatus;
  const isWindowsCua = sysStatus?.platform === 'windows';
  const darwinAccessibility = sysStatus?.platform === 'darwin'
    ? sysStatus.accessibility
    : (mediaPermStatus?.accessibility === 'granted'
      ? true
      : mediaPermStatus?.accessibility === 'denied'
        ? false
        : null);
  const darwinScreenRecording = sysStatus?.platform === 'darwin'
    ? sysStatus.screenRecording
    : (mediaPermStatus?.screen === 'granted' ? true : mediaPermStatus?.screen === 'denied' ? false : null);
  const accBadge = formatPermissionBadge(darwinAccessibility, isEn);
  const screenBadge = formatPermissionBadge(darwinScreenRecording, isEn);
  const permissionTargetAppName = sysStatus?.platform === 'darwin'
    ? (sysStatus.launchApplication?.name || 'Phytory Computer Use.app')
    : (cuaSnap.available ? 'Phytory Computer Use.app' : 'Phytory.app');

  useEffect(() => {
    const watched = permPollTargetRef.current;
    if (!watched || permPollTimerRef.current === null) return;
    const isNowGranted = watched === 'accessibility'
      ? darwinAccessibility === true
      : darwinScreenRecording === true;
    if (isNowGranted) {
      clearInterval(permPollTimerRef.current);
      permPollTimerRef.current = null;
      permPollTargetRef.current = null;
    }
  }, [darwinAccessibility, darwinScreenRecording]);

  const startLivePermissionWatch = (target: 'accessibility' | 'screen') => {
    if (typeof window === 'undefined') return;
    if (permPollTimerRef.current !== null) {
      clearInterval(permPollTimerRef.current);
      permPollTimerRef.current = null;
    }
    permPollTargetRef.current = target;
    let ticks = 0;
    permPollTimerRef.current = setInterval(() => {
      ticks += 1;
      if (ticks > 60) {
        if (permPollTimerRef.current !== null) {
          clearInterval(permPollTimerRef.current);
          permPollTimerRef.current = null;
          permPollTargetRef.current = null;
        }
        return;
      }
      void handleRefreshCuaPermissions();
    }, 1500);
  };

  const handleOpenSystemSettings = async (target: 'accessibility' | 'screen') => {
    const alreadyGranted = target === 'accessibility'
      ? darwinAccessibility === true
      : darwinScreenRecording === true;
    await openDesktopPermissionSettings({
      target,
      alreadyGranted,
      cuaAvailable: cuaSnap.available,
      locale,
      theme,
      env,
      cuaStore,
    });
    if (!alreadyGranted) {
      startLivePermissionWatch(target);
    }
  };

  const handlePauseAll = async () => {
    if (pausingAll) return;
    setPausingAll(true);
    try {
      await executeEmergencyPauseAllPerception({
        env,
        cuaStore,
        reason: 'settings-pause-all',
      });
      await controller.load();
    } finally {
      setPausingAll(false);
    }
  };

  const handleSaveScreenInkShortcut = async () => {
    const raw = shortcutDraft.trim();
    const check = validateScreenInkShortcut(raw === '' ? null : raw);
    if (!check.valid) {
      setShortcutError(
        isEn
          ? 'Shortcut conflicts with ADR-0031 / OS rules (never bind bare Esc, single keys, macOS Option+D, IME switches, or reserved workbench shortcuts).'
          : '快捷键不符合 ADR-0031 零冲突规则（禁止绑定裸 Esc、单键、macOS ⌥D、输入法切换或既有工作台快捷键）。',
      );
      return;
    }
    setShortcutError(null);
    await controller.update({ screenInkShortcut: check.normalized });
  };

  const handleResetScreenInkShortcut = async () => {
    setShortcutDraft('');
    setShortcutError(null);
    await controller.update({ screenInkShortcut: null });
  };

  const handleStartScreenInk = async () => {
    if (!prefs.experimentalDesktopCapabilitiesEnabled || safeMode) return;
    const overlays = env.getDesktopBridge()?.overlays;
    if (overlays && typeof overlays.dispatchScreenInk === 'function') {
      await overlays.dispatchScreenInk({ action: 'start-capture', source: 'settings', locale });
    }
  };

  return (
    <section
      className="wb-settings-card"
      data-settings-section="desktop-capabilities"
      data-settings-focused={focused ? 'true' : undefined}
      tabIndex={focused ? -1 : undefined}
    >
      <div className="wb-settings-card-head">
        <h2>{isEn ? 'Desktop Perception & Controlled CUA' : '桌面感知与受控操控'}</h2>
        <span className="wb-auto-title-audit-tag" data-desktop-cap-experimental-badge="">
          {isEn ? 'Experimental' : '实验阶段'}
        </span>
      </div>

      <p className="wb-settings-note">
        {isEn
          ? 'Opt-in desktop capabilities are all disabled on first install with zero system permission prompts. macOS verification leads first while Windows parity completes.'
          : '三项高敏桌面能力在首次安装与启动时全部默认关闭，零系统权限弹窗；实验阶段由 macOS 先行验证，待 Windows 同规格验收后统一转正。'}
      </p>

      {safeMode ? (
        <div className="wb-index-warning" role="status" data-desktop-cap-safe-mode-notice="">
          {isEn
            ? 'Safe Mode is active: Live Voice Listening, Desktop Timeline Memory, and Controlled Desktop CUA are forcefully disabled.'
            : '当前处于安全模式：实时语音监听、桌面时间轴记忆与受控桌面操控均已强制关闭。'}
        </div>
      ) : null}

      {!hasCapabilitiesBridge ? (
        <div className="wb-auto-title-notice" role="status" data-desktop-cap-non-desktop-notice="">
          {isEn
            ? 'Available inside Phytory Desktop app. All switches remain off by default.'
            : '仅在 Phytory 桌面端应用内可交互开启；当前环境保持默认关闭只读预览。'}
        </div>
      ) : null}

      <label className="wb-settings-toggle-row" data-desktop-cap-master-row="">
        <span className="wb-settings-toggle-copy">
          <strong>
            {isEn
              ? 'Enable desktop perception & controlled CUA (Experimental)'
              : '启用桌面感知与受控操控（实验总开关）'}
          </strong>
          <span className="wb-settings-note">
            {isEn
              ? 'Master opt-in gate; turning this off immediately suspends all three desktop capabilities below.'
              : '实验能力总闸门（默认关闭）；关闭后立即收口下方全部三项桌面能力。'}
          </span>
        </span>
        <span className="wb-settings-switch-wrap">
          <input
            type="checkbox"
            role="switch"
            className="wb-settings-switch-input"
            checked={prefs.experimentalDesktopCapabilitiesEnabled}
            disabled={controlsLocked}
            onChange={(event) => {
              void controller.update({
                experimentalDesktopCapabilitiesEnabled: event.currentTarget.checked,
              });
            }}
            aria-label={isEn ? 'Enable experimental desktop capabilities' : '启用桌面感知与受控操控实验总开关'}
            data-desktop-cap-master-toggle=""
          />
          <span className="wb-settings-switch-track" aria-hidden="true">
            <span className="wb-settings-switch-thumb" />
          </span>
        </span>
      </label>

      <label className="wb-settings-toggle-row" data-desktop-cap-voice-row="">
        <span className="wb-settings-toggle-copy">
          <strong>{isEn ? 'Live Voice Listening' : '实时语音监听'}</strong>
          <span className="wb-settings-note">
            {isEn
              ? 'Local streaming captions with cancellable countdown; raw audio stays transient in memory and can never verbally approve Runtime Host Approvals.'
              : '本地常开流式字幕与 1.2 s 可取消倒计时；原始音频仅内存瞬态不落盘，严禁语音口头批准运行时宿主审批。'}
          </span>
        </span>
        <span className="wb-settings-switch-wrap">
          <input
            type="checkbox"
            role="switch"
            className="wb-settings-switch-input"
            checked={prefs.voiceListeningEnabled}
            disabled={subSwitchesLocked}
            onChange={(event) => {
              void controller.update({ voiceListeningEnabled: event.currentTarget.checked });
            }}
            aria-label={isEn ? 'Enable Live Voice Listening' : '启用实时语音监听'}
            data-desktop-cap-voice-toggle=""
          />
          <span className="wb-settings-switch-track" aria-hidden="true">
            <span className="wb-settings-switch-thumb" />
          </span>
        </span>
      </label>

      <label className="wb-settings-toggle-row" data-desktop-cap-timeline-row="">
        <span className="wb-settings-toggle-copy">
          <strong>{isEn ? 'Desktop Timeline Memory' : '桌面时间轴记忆'}</strong>
          <span className="wb-settings-note">
            {isEn
              ? 'Captures only your explicit application whitelist into an isolated private local directory (never written to workspace .phytory/), with 7-day / 2 GB FIFO quota.'
              : '仅按显式应用白名单采集并存入独立于任何工作区的本机私有目录（零写入 .phytory/），默认 7 天 / 2 GB 滚动淘汰。'}
          </span>
        </span>
        <span className="wb-settings-switch-wrap">
          <input
            type="checkbox"
            role="switch"
            className="wb-settings-switch-input"
            checked={prefs.timelineMemoryEnabled}
            disabled={subSwitchesLocked}
            onChange={(event) => {
              void controller.update({ timelineMemoryEnabled: event.currentTarget.checked });
            }}
            aria-label={isEn ? 'Enable Desktop Timeline Memory' : '启用桌面时间轴记忆'}
            data-desktop-cap-timeline-toggle=""
          />
          <span className="wb-settings-switch-track" aria-hidden="true">
            <span className="wb-settings-switch-thumb" />
          </span>
        </span>
      </label>

      <label className="wb-settings-toggle-row" data-desktop-cap-cua-row="">
        <span className="wb-settings-toggle-copy">
          <strong>{isEn ? 'Controlled Desktop CUA' : '受控桌面操控'}</strong>
          <span className="wb-settings-note">
            {isEn
              ? 'AX-tree-first semantic automation with per-application Runtime Host Approval; hidden from the model while off.'
              : '走应用无障碍树优先语义路径并维持按应用运行时宿主审批；关闭时不向模型暴露任何操控工具与技能。'}
          </span>
        </span>
        <span className="wb-settings-switch-wrap">
          <input
            type="checkbox"
            role="switch"
            className="wb-settings-switch-input"
            checked={prefs.cuaEnabled}
            disabled={subSwitchesLocked}
            onChange={(event) => {
              void controller.update({ cuaEnabled: event.currentTarget.checked });
            }}
            aria-label={isEn ? 'Enable Controlled Desktop CUA' : '启用受控桌面操控'}
            data-desktop-cap-cua-toggle=""
          />
          <span className="wb-settings-switch-track" aria-hidden="true">
            <span className="wb-settings-switch-thumb" />
          </span>
        </span>
      </label>

      <div
        className="wb-settings-toggle-row"
        data-desktop-cap-block-system-input-locked="true"
      >
        <span className="wb-settings-toggle-copy">
          <strong>
            {isEn
              ? 'Block physical mouse & keyboard takeover (blockSystemInput: true)'
              : '禁止接管物理鼠标和键盘（blockSystemInput: true）'}
          </strong>
          <span className="wb-settings-note">
            {isEn
              ? 'Permanently locked read-only at the native runtime layer. Controlled CUA can never request physical cursor or keyboard takeover.'
              : '已在底层原生运行时永久只读锁定，不可解锁；受控桌面操控绝不会抢占您的物理鼠标与键盘。'}
          </span>
        </span>
        <span className="wb-settings-switch-wrap" title={isEn ? 'Permanently locked' : '永久只读锁定'}>
          <input
            type="checkbox"
            role="switch"
            className="wb-settings-switch-input"
            checked
            disabled
            readOnly
            aria-disabled="true"
            aria-label={isEn ? 'Physical mouse and keyboard takeover permanently blocked' : '禁止物理鼠键接管（永久锁定）'}
            data-desktop-cap-block-system-input-toggle=""
          />
          <span className="wb-settings-switch-track" aria-hidden="true">
            <span className="wb-settings-switch-thumb" />
          </span>
        </span>
      </div>

      <div className="wb-cua-mgmt-panel" data-desktop-cap-cua-panel="">
        <div className="wb-cua-mgmt-head">
          <strong>
            {isEn ? 'Controlled CUA Permissions & Authorized Apps' : '受控桌面操控权限与已授权应用'}
          </strong>
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={cuaSnap.loading}
            onClick={() => { void handleRefreshCuaPermissions(); }}
            data-cua-refresh-status=""
          >
            {cuaSnap.loading
              ? (isEn ? 'Checking…' : '查询中…')
              : (isEn ? 'Refresh status' : '刷新权限状态')}
          </button>
        </div>

        <div className="wb-cua-perm-grid" data-desktop-cap-cua-permissions="">
          {isWindowsCua ? (
            <>
              <div className="wb-cua-perm-row">
                <span>{isEn ? 'Window capture' : '窗口画面捕获'}</span>
                <span className={`wb-cua-perm-badge${sysStatus.captureAvailable ? ' is-ok' : ' is-warn'}`}>
                  {sysStatus.captureAvailable
                    ? (isEn ? 'Available' : '可用')
                    : (isEn ? 'Unavailable' : '不可用')}
                </span>
              </div>
              <div className="wb-cua-perm-row">
                <span>{isEn ? 'Desktop session' : '桌面会话状态'}</span>
                <span className={`wb-cua-perm-badge${sysStatus.sessionLocked === false ? ' is-ok' : ''}`}>
                  {sysStatus.sessionLocked === true
                    ? (isEn ? 'Locked' : '已锁定')
                    : sysStatus.sessionLocked === false
                      ? (isEn ? 'Active' : '正常活跃')
                      : (isEn ? 'Unknown' : '未知')}
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="wb-cua-perm-row">
                <span>{isEn ? 'Accessibility' : '辅助功能'}</span>
                <span className={accBadge.className}>{accBadge.label}</span>
              </div>
              <div className="wb-cua-perm-row">
                <span>{isEn ? 'Screen Recording' : '屏幕录制'}</span>
                <span className={screenBadge.className}>{screenBadge.label}</span>
              </div>
            </>
          )}
        </div>

        <div className="wb-cua-perm-actions">
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={!hasCapabilitiesBridge && !cuaSnap.available}
            onClick={() => { void handleOpenSystemSettings('accessibility'); }}
            data-cua-open-settings="accessibility"
          >
            {isEn ? 'Open Accessibility Settings' : '打开辅助功能设置'}
          </button>
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={!hasCapabilitiesBridge && !cuaSnap.available}
            onClick={() => { void handleOpenSystemSettings('screen'); }}
            data-cua-open-settings="screen"
          >
            {isEn ? 'Open Screen Recording Settings' : '打开屏幕录制设置'}
          </button>
        </div>
        {!isWindowsCua ? (
          <p className="wb-settings-note" data-cua-drag-guide-hint="">
            {isEn
              ? `On macOS, opening an unauthorized pane also shows a floating ${permissionTargetAppName} icon card beside System Settings so you can drag it directly into the list.`
              : `在 macOS 上打开未授权项时，系统设置面板旁会同步浮现可拖拽的 ${permissionTargetAppName} 图标卡片，直接拖入列表即可授权。`}
          </p>
        ) : null}

        <div className="wb-cua-apps-section" data-desktop-cap-cua-apps="">
          <div className="wb-cua-apps-head">
            <span className="wb-cua-apps-title">
              {isEn
                ? `Authorized applications (${mergedAuthorizedApps.length})`
                : `已授权外部应用（${mergedAuthorizedApps.length}）`}
            </span>
            {mergedAuthorizedApps.length > 0 ? (
              <button
                type="button"
                className="wb-toolbar-btn wb-cua-revoke-all-btn"
                disabled={cuaSnap.revoking}
                onClick={() => { void cuaStore.revokeAllApps(); }}
                data-cua-revoke-all=""
              >
                {isEn ? 'Revoke all app grants' : '一键撤销全部应用授权'}
              </button>
            ) : null}
          </div>

          {mergedAuthorizedApps.length === 0 ? (
            <p className="wb-settings-note">
              {isEn
                ? 'No authorized external applications yet. Per-application Runtime Host Approval will prompt on first use.'
                : '暂无已授权的外部应用；启用后首次操控外部软件时会触发按应用运行时宿主审批。'}
            </p>
          ) : (
            <ul className="wb-cua-apps-list">
              {mergedAuthorizedApps.map((app) => (
                <li key={app.id} className="wb-cua-app-item" data-cua-app-id={app.id}>
                  <div className="wb-cua-app-copy">
                    <span className="wb-cua-app-name">
                      {app.name}
                      {app.running ? (
                        <span className="wb-cua-perm-badge is-ok">
                          {isEn ? 'Active' : '操控中'}
                        </span>
                      ) : null}
                    </span>
                    {app.executablePath ? (
                      <span className="wb-cua-app-path">{app.executablePath}</span>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    disabled={cuaSnap.revoking}
                    onClick={() => { void cuaStore.revokeApp(app.id); }}
                    data-cua-revoke-app={app.id}
                  >
                    {isEn ? 'Revoke' : '撤销授权'}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="wb-cua-mgmt-panel" data-desktop-cap-screen-ink-panel="">
        <div className="wb-cua-mgmt-head">
          <strong>
            {isEn ? 'Screen Ink Overlay Shortcut (ADR-0031)' : '屏幕标注层自定义快捷键（ADR-0031）'}
          </strong>
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={subSwitchesLocked}
            onClick={() => { void handleStartScreenInk(); }}
            data-desktop-cap-start-screen-ink=""
          >
            {isEn ? 'Start Screen Ink' : '开始屏幕圈图'}
          </button>
        </div>
        <p className="wb-settings-note">
          {isEn
            ? 'Unbound by default. Press Esc while drawing only cancels the current capture and restores click-through. Bare Esc, macOS Option+D, IME switches, and workbench shortcuts are rejected.'
            : '默认不绑定全局快捷键；绘制中按 Esc 仅取消本次圈图并立即恢复点击穿透。严格禁止绑定裸 Esc、macOS ⌥D、系统输入法切换与既有工作台快捷键。'}
        </p>
        <div className="wb-ink-shortcut-row">
          <input
            type="text"
            className="wb-ink-shortcut-input"
            value={shortcutDraft}
            disabled={subSwitchesLocked}
            placeholder={isEn ? 'e.g. CommandOrControl+Shift+I' : '例如 CommandOrControl+Shift+I'}
            aria-label={isEn ? 'Custom Screen Ink shortcut' : '屏幕标注自定义快捷键'}
            data-desktop-cap-screen-ink-shortcut={prefs.screenInkShortcut ?? ''}
            onChange={(event) => {
              setShortcutDraft(event.currentTarget.value);
              setShortcutError(null);
            }}
          />
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={subSwitchesLocked}
            onClick={() => { void handleSaveScreenInkShortcut(); }}
            data-desktop-cap-save-screen-ink-shortcut=""
          >
            {isEn ? 'Save shortcut' : '保存快捷键'}
          </button>
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={subSwitchesLocked || (!prefs.screenInkShortcut && !shortcutDraft)}
            onClick={() => { void handleResetScreenInkShortcut(); }}
            data-desktop-cap-reset-screen-ink-shortcut=""
          >
            {isEn ? 'Clear' : '清除绑定'}
          </button>
        </div>
        {shortcutError ? (
          <p className="wb-report-inline-error" role="alert" data-desktop-cap-screen-ink-shortcut-error="">
            {shortcutError}
          </p>
        ) : null}
      </div>

      <div className="wb-auto-title-notice" data-desktop-cap-adr0041-disclosure="">
        <strong>
          {isEn
            ? 'Data Storage & Context Boundary Notice (ADR-0041)'
            : '本机存储与上下文流向说明（ADR-0041）'}
        </strong>
        <p className="wb-settings-note">
          {isEn
            ? 'Non-secret local business data (such as Desktop Timeline Memory text indexes and sparse keyframes) is stored in plaintext inside the OS-account-restricted private app directory (0o700/0o600, isolated from workspace .phytory/). Model API keys and OAuth tokens remain encrypted fail-closed inside CredentialVault.'
            : '除模型密钥与账号令牌继续由 CredentialVault（系统 safeStorage）fail-closed 加密保存外，桌面时间轴记忆等非密钥本机业务数据以明文落盘于受本机账户隔离的私有应用目录（0o700 / 0o600，绝不写入任何工作区的 .phytory/ 目录）。'}
        </p>
        <p className="wb-settings-note">
          {isEn
            ? 'Whitelisted application text, sparse keyframes, and Screen Ink snapshots are read allow-first without repetitive read popups and flow into the active Execution Channel model context; every retrieval emits a deterministic Tool-Read Receipt for auditability, while write actions and CUA app grants keep Runtime Host Approval unchanged.'
            : '白名单应用内采集的窗口文本、稀疏关键帧与屏幕标注快照采用默认放行读取，检索时会直接进入当前执行通道的模型上下文，并全程写入确定性实读回执供核查；所有外部写操作、脚本执行与受控桌面操控授权继续保持既有运行时宿主审批不变。'}
        </p>
      </div>

      {restartRequired ? (
        <div className="wb-index-warning" role="status" data-desktop-cap-restart-notice="">
          {isEn
            ? 'Preference saved. Restart the backend engine to mount or unmount voice/CUA runtime plugins.'
            : '设置已持久化保存；重启后台引擎后将按新开关装配或卸载语音与受控桌面操控插件。'}
        </div>
      ) : null}

      {hasCapabilitiesBridge && anyActive ? (
        <div className="wb-settings-actions">
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={saving || pausingAll}
            onClick={() => { void handlePauseAll(); }}
            data-desktop-cap-pause-all=""
          >
            {isEn ? 'Pause all perception & CUA' : '一键暂停全部感知与操控'}
          </button>
        </div>
      ) : null}

      {error || cuaSnap.error ? (
        <div className="wb-index-warning" role="status" data-desktop-cap-error="">
          {error ?? cuaSnap.error}
        </div>
      ) : null}
    </section>
  );
}
