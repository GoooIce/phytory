import { Icon } from '../canvas/icons.tsx';
import type { WorkbenchLocale } from '../lib/settings.ts';
import type { VoiceOrchestratorSnapshot } from '../lib/voice-orchestrator-store.ts';

export interface VoiceBoundSessionOption {
  readonly id: string | null;
  readonly title: string;
}

export interface VoiceCanvasTargetOption {
  readonly nodeId: string;
  readonly title: string;
}

export interface InlineVoiceBarProps {
  snapshot: VoiceOrchestratorSnapshot;
  locale: WorkbenchLocale;
  boundSessionTitle: string;
  availableSessions?: readonly VoiceBoundSessionOption[];
  canvasTargets?: readonly VoiceCanvasTargetOption[];
  micPermissionDenied?: boolean;
  disabled?: boolean;
  suppressedByFloatingBar?: boolean;
  onToggleListening: () => void;
  onSwitchBoundSession?: (sessionId: string | null) => void;
  onCancelCountdown: () => void;
  onSendNow: () => void;
  onToggleSubmitMode: () => void;
  onOverrideTargetNode?: (nodeId: string) => void;
  onOverrideToCreateThought?: () => void;
  onOverrideToCreateNote?: () => void;
  onOpenMicSettings?: () => void;
  onDismissNotices: () => void;
}

export function InlineVoiceBar({
  snapshot,
  locale,
  boundSessionTitle,
  availableSessions = [],
  canvasTargets = [],
  micPermissionDenied = false,
  disabled = false,
  suppressedByFloatingBar = false,
  onToggleListening,
  onSwitchBoundSession,
  onCancelCountdown,
  onSendNow,
  onToggleSubmitMode,
  onOverrideTargetNode,
  onOverrideToCreateThought,
  onOverrideToCreateNote,
  onOpenMicSettings,
  onDismissNotices,
}: InlineVoiceBarProps) {
  const isEn = locale === 'en';
  const showBar =
    snapshot.listening
    || snapshot.phase !== 'idle'
    || Boolean(snapshot.partialText)
    || Boolean(snapshot.countdownAction)
    || Boolean(snapshot.softPaused)
    || Boolean(snapshot.interruptNotice)
    || Boolean(snapshot.approvalBlockedNotice)
    || Boolean(snapshot.error)
    || micPermissionDenied;

  if (!showBar || suppressedByFloatingBar) return null;

  const isCountdown = snapshot.phase === 'countdown_pending' && snapshot.countdownAction !== null;
  const isCanvasMode = snapshot.mode === 'canvas';
  const isDraftOnly = snapshot.submitMode === 'draft-only';
  const sessionChoices: VoiceBoundSessionOption[] = availableSessions.length > 0
    ? [...availableSessions]
    : [{ id: snapshot.boundSessionId, title: boundSessionTitle }];

  return (
    <section
      className={`wb-voice-bar${snapshot.listening ? ' is-listening' : ''}${snapshot.softPaused ? ' is-soft-paused' : ''}${isCountdown ? ' is-countdown' : ''}`}
      data-inline-voice-bar=""
      data-voice-phase={snapshot.phase}
      aria-label={isEn ? 'Live Voice Listening Bar' : '实时语音监听字幕条'}
    >
      {/* Top Status & Bound Session Row */}
      <div className="wb-voice-bar-head">
        <div className="wb-voice-bar-status">
          <span
            className={`wb-voice-status-dot${snapshot.listening ? ' is-live' : ''}`}
            aria-hidden="true"
          />
          <strong className="wb-voice-bar-title">
            {snapshot.listening
              ? (isEn ? 'Live Voice Listening' : '实时语音监听')
              : (isEn ? 'Voice Standby' : '语音待机')}
          </strong>
          <span className="wb-voice-bar-provider" data-voice-provider={snapshot.providerId}>
            {snapshot.providerId === 'deepseek-asr'
              ? (isEn ? 'Cloud ASR' : '云端 ASR')
              : 'SenseVoice'}
          </span>
        </div>

        <div className="wb-voice-bar-controls">
          {isCanvasMode ? (
            <span className="wb-voice-bound-badge" data-voice-bound-canvas="">
              {isEn ? `Canvas: ${boundSessionTitle}` : `绑定画布：${boundSessionTitle}`}
            </span>
          ) : onSwitchBoundSession && sessionChoices.length > 1 ? (
            <label className="wb-voice-bound-select-wrap">
              <span className="sr-only">{isEn ? 'Bound target session' : '绑定目标会话'}</span>
              <select
                className="wb-voice-bound-select"
                data-voice-bound-session-select=""
                value={snapshot.boundSessionId ?? ''}
                onChange={(event) => onSwitchBoundSession(event.currentTarget.value || null)}
              >
                {sessionChoices.map((item) => (
                  <option key={item.id ?? '__new__'} value={item.id ?? ''}>
                    {isEn ? `Target: ${item.title}` : `绑定：${item.title}`}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="wb-voice-bound-badge" data-voice-bound-session="">
              {isEn ? `Session: ${boundSessionTitle}` : `绑定会话：${boundSessionTitle}`}
            </span>
          )}

          {!isCanvasMode ? (
            <button
              type="button"
              className={`wb-report-foot-btn${isDraftOnly ? ' is-active' : ''}`}
              data-voice-draft-mode-toggle=""
              aria-pressed={isDraftOnly}
              onClick={onToggleSubmitMode}
              title={
                isEn
                  ? 'Switch between 1.2s auto-submit countdown and draft-only manual send'
                  : '切换「1.2 s 自动提交」或「仅填草稿手动发送」'
              }
            >
              {isDraftOnly
                ? (isEn ? 'Draft only' : '仅填草稿')
                : (isEn ? '1.2s Auto' : '1.2 s 自动发')}
            </button>
          ) : null}

          <button
            type="button"
            className={`wb-report-foot-btn${snapshot.listening ? ' is-danger' : ''}`}
            data-voice-toggle-btn=""
            disabled={disabled}
            onClick={onToggleListening}
          >
            <Icon name={snapshot.listening ? 'mic-off' : 'mic'} size={12} />
            <span>
              {snapshot.listening
                ? (isEn ? 'Mute' : '停止监听')
                : (isEn ? 'Listen' : '开启监听')}
            </span>
          </button>
        </div>
      </div>

      {/* Live Streaming Partial Caption (Strictly Visual — Zero Half-Sentence Triggers) */}
      {snapshot.partialText ? (
        <div
          className="wb-voice-caption-live"
          role="status"
          aria-live="polite"
          data-voice-partial-caption=""
        >
          <span className="wb-voice-caption-kicker">
            {isEn ? 'Listening…' : '实时字幕'}
          </span>
          <span className="wb-voice-caption-text">{snapshot.partialText}</span>
        </div>
      ) : null}

      {/* Two-Stage Interrupt Stage 1: Soft Pause Notice */}
      {snapshot.softPaused ? (
        <div className="wb-voice-notice wb-voice-notice--warn" role="status" data-voice-soft-pause="">
          <span>
            {isEn
              ? 'Speech detected — holding undispatched follow-up steps. Short noise resumes automatically; confirmed sentence will interrupt the active turn.'
              : '检测到持续说话，准备打断（已挂起未派发后续步骤；短促杂音静音后自动恢复，原回合无损继续）。'}
          </span>
        </div>
      ) : null}

      {/* Two-Stage Interrupt Stage 2: Confirmed Interrupt + No-Rollback Notice */}
      {snapshot.interruptNotice ? (
        <div className="wb-voice-notice wb-voice-notice--warn" role="status" data-voice-interrupt-notice="">
          <span>
            {isEn
              ? 'Current turn interrupted. Already-dispatched external actions cannot roll back automatically.'
              : '已中断当前回合；已派发的外部动作无法自动回滚。'}
          </span>
          <button
            type="button"
            className="wb-voice-notice-dismiss"
            onClick={onDismissNotices}
            aria-label={isEn ? 'Dismiss notice' : '关闭提示'}
          >
            ×
          </button>
        </div>
      ) : null}

      {/* Hard Red Line: Pending Runtime Host Approval (Never Verbally Approved) */}
      {snapshot.approvalBlockedNotice ? (
        <div className="wb-voice-notice wb-voice-notice--danger" role="alert" data-voice-approval-blocked="">
          <span>
            {snapshot.approvalBlockedNotice.includesCuaAppAccess
              ? (isEn
                  ? 'Pending Runtime Host Approval (including app access consent): verbal approval is disabled. Use explicit click or keyboard to decide.'
                  : '当前会话存在待处理的运行时宿主审批（含外部应用授权）：严禁语音口头放行，请显式点击或按键处理审批。')
              : (isEn
                  ? 'Pending Runtime Host Approval: verbal approval ("allow/approve/confirm") is strictly blocked. Confirm by explicit click or keyboard.'
                  : '当前会话存在待处理的运行时宿主审批：严禁语音口头放行，请通过显式点击或按键处理审批。')}
          </span>
          <button
            type="button"
            className="wb-voice-notice-dismiss"
            onClick={onDismissNotices}
            aria-label={isEn ? 'Dismiss notice' : '关闭提示'}
          >
            ×
          </button>
        </div>
      ) : null}

      {/* macOS Microphone Permission Denied Recovery Strip */}
      {micPermissionDenied ? (
        <div className="wb-voice-notice wb-voice-notice--danger" role="alert" data-voice-mic-denied="">
          <span>
            {isEn
              ? 'Microphone access is denied by the OS. Grant permission in System Settings → Privacy & Security → Microphone.'
              : '系统麦克风权限被拒绝。请前往「系统设置 → 隐私与安全性 → 麦克风」开启 Phytory 授权。'}
          </span>
          {onOpenMicSettings ? (
            <button
              type="button"
              className="wb-report-foot-btn"
              data-voice-open-mic-settings=""
              onClick={onOpenMicSettings}
            >
              {isEn ? 'Open System Settings' : '打开系统设置'}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Canvas Mode Fast Decision Engine Routing Indicator */}
      {snapshot.phase === 'routing' ? (
        <div className="wb-voice-caption-live" role="status" aria-live="polite" data-voice-routing-indicator="">
          <span className="wb-voice-caption-kicker">
            {isEn ? 'Routing' : '意图路由'}
          </span>
          <span className="wb-voice-caption-text">
            {isEn
              ? 'Routing canvas voice intent via Fast Decision Engine…'
              : '正在经快决策引擎路由画布语音意图…'}
          </span>
        </div>
      ) : null}

      {/* Unified 1.2s Cancellable Countdown Bar */}
      {isCountdown && snapshot.countdownAction ? (
        <div
          className={`wb-voice-countdown${snapshot.countdownAction.highImpact ? ' is-high-impact' : ''}`}
          role="status"
          data-voice-countdown-bar=""
        >
          <div className="wb-voice-countdown-copy">
            <span className="wb-voice-countdown-meta">
              {snapshot.countdownAction.highImpact ? (
                <span className="wb-voice-high-impact-badge" data-voice-high-impact-badge="">
                  {isEn ? 'High-impact action' : '高影响动作'}
                </span>
              ) : null}
              <span data-voice-countdown-action="">{snapshot.countdownAction.label}</span>
              {snapshot.countdownAction.targetLabel ? (
                <>
                  {' · '}
                  <strong data-voice-countdown-target="">{snapshot.countdownAction.targetLabel}</strong>
                </>
              ) : null}
              {' · 1.2 s'}
            </span>
            <span className="wb-voice-countdown-text">{snapshot.countdownAction.text}</span>
          </div>
          <div className="wb-voice-countdown-bar-track" aria-hidden="true">
            <div className="wb-voice-countdown-bar-fill" />
          </div>
          {isCanvasMode && (onOverrideTargetNode || onOverrideToCreateThought || onOverrideToCreateNote) ? (
            <div className="wb-voice-override-row">
              {onOverrideTargetNode && canvasTargets.length > 0 ? (
                <label className="wb-voice-bound-select-wrap">
                  <span className="sr-only">{isEn ? 'Switch target node' : '切换目标节点'}</span>
                  <select
                    className="wb-voice-override-select"
                    data-voice-override-target=""
                    value={snapshot.countdownAction.targetNodeId ?? ''}
                    onChange={(event) => {
                      const nextId = event.currentTarget.value.trim();
                      if (nextId) onOverrideTargetNode(nextId);
                    }}
                  >
                    <option value="">
                      {isEn ? 'Switch target node…' : '改选目标节点…'}
                    </option>
                    {canvasTargets.map((item) => (
                      <option key={item.nodeId} value={item.nodeId}>
                        {item.title}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {onOverrideToCreateThought ? (
                <button
                  type="button"
                  className="wb-report-foot-btn"
                  data-voice-override-create-thought=""
                  onClick={onOverrideToCreateThought}
                >
                  {isEn ? 'New thought' : '改为新建思维节点'}
                </button>
              ) : null}
              {onOverrideToCreateNote ? (
                <button
                  type="button"
                  className="wb-report-foot-btn"
                  data-voice-override-create-note=""
                  onClick={onOverrideToCreateNote}
                >
                  {isEn ? 'New note' : '改为新建便签'}
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="wb-voice-countdown-actions">
            <button
              type="button"
              className="wb-report-foot-btn is-active"
              data-voice-send-now=""
              onClick={onSendNow}
            >
              {isCanvasMode
                ? (isEn ? 'Run now' : '立即执行')
                : (isEn ? 'Send now' : '立即发送')}
            </button>
            <button
              type="button"
              className="wb-report-foot-btn"
              data-voice-cancel-countdown=""
              onClick={onCancelCountdown}
            >
              {isCanvasMode
                ? (isEn ? 'Cancel' : '取消')
                : (isEn ? 'Keep as draft' : '取消并保留草稿')}
            </button>
          </div>
        </div>
      ) : null}

      {snapshot.error ? (
        <div className="wb-voice-notice wb-voice-notice--danger" role="alert" data-voice-error="">
          <span>{snapshot.error}</span>
          <button
            type="button"
            className="wb-voice-notice-dismiss"
            onClick={onDismissNotices}
            aria-label={isEn ? 'Dismiss error' : '关闭报错'}
          >
            ×
          </button>
        </div>
      ) : null}
    </section>
  );
}
