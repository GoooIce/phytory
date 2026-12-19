import { Icon } from '../canvas/icons.tsx';
import type { WorkbenchLocale } from '../lib/settings.ts';
import type { VoiceOrchestratorSnapshot } from '../lib/voice-orchestrator-store.ts';

export interface VoiceBoundSessionOption {
  readonly id: string | null;
  readonly title: string;
}

export interface InlineVoiceBarProps {
  snapshot: VoiceOrchestratorSnapshot;
  locale: WorkbenchLocale;
  boundSessionTitle: string;
  availableSessions?: readonly VoiceBoundSessionOption[];
  micPermissionDenied?: boolean;
  disabled?: boolean;
  onToggleListening: () => void;
  onSwitchBoundSession?: (sessionId: string | null) => void;
  onCancelCountdown: () => void;
  onSendNow: () => void;
  onToggleSubmitMode: () => void;
  onOpenMicSettings?: () => void;
  onDismissNotices: () => void;
}

export function InlineVoiceBar({
  snapshot,
  locale,
  boundSessionTitle,
  availableSessions = [],
  micPermissionDenied = false,
  disabled = false,
  onToggleListening,
  onSwitchBoundSession,
  onCancelCountdown,
  onSendNow,
  onToggleSubmitMode,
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

  if (!showBar) return null;

  const isCountdown = snapshot.phase === 'countdown_pending' && snapshot.countdownAction !== null;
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
          {snapshot.mode === 'session' && onSwitchBoundSession && sessionChoices.length > 1 ? (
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

      {/* Unified 1.2s Cancellable Countdown Bar */}
      {isCountdown && snapshot.countdownAction ? (
        <div
          className={`wb-voice-countdown${snapshot.countdownAction.highImpact ? ' is-high-impact' : ''}`}
          role="status"
          data-voice-countdown-bar=""
        >
          <div className="wb-voice-countdown-copy">
            <span className="wb-voice-countdown-meta">
              {snapshot.countdownAction.label}
              {snapshot.countdownAction.targetLabel ? ` · ${snapshot.countdownAction.targetLabel}` : ''}
              {' · 1.2 s'}
            </span>
            <span className="wb-voice-countdown-text">{snapshot.countdownAction.text}</span>
          </div>
          <div className="wb-voice-countdown-bar-track" aria-hidden="true">
            <div className="wb-voice-countdown-bar-fill" />
          </div>
          <div className="wb-voice-countdown-actions">
            <button
              type="button"
              className="wb-report-foot-btn is-active"
              data-voice-send-now=""
              onClick={onSendNow}
            >
              {isEn ? 'Send now' : '立即发送'}
            </button>
            <button
              type="button"
              className="wb-report-foot-btn"
              data-voice-cancel-countdown=""
              onClick={onCancelCountdown}
            >
              {isEn ? 'Keep as draft' : '取消并保留草稿'}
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
