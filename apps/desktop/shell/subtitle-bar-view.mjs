/**
 * Pure bilingual view-model & countdown progress projection for the Floating Subtitle Bar
 * (`apps/desktop/shell/subtitle-bar.html`, ADR-0040 §5 / #314).
 *
 * Zero DOM dependencies so every display state, theme, high-impact warning, manual-only
 * Runtime Host Approval prompt, and Screen Ink badge can be unit-tested deterministically.
 */

export const SUBTITLE_BAR_COPY = Object.freeze({
  zh: Object.freeze({
    barAriaLabel: '悬浮实时语音字幕条',
    toolbarAriaLabel: '悬浮字幕操作栏',
    groupVoice: '语音与模式',
    groupTools: '屏幕标注与窗口',
    listeningTitle: '实时语音监听',
    standbyTitle: '语音待机',
    routingKicker: '意图路由',
    routingText: '正在经快决策引擎路由画布语音意图…',
    listeningKicker: '实时字幕',
    waitingCaption: '正在监听外部工作区语音，说出完整指令后自动处理…',
    sessionPrefix: '会话',
    canvasPrefix: '画布',
    defaultSessionTarget: '当前会话',
    defaultCanvasTarget: '当前画布',
    submitAutoLabel: '1.2 s 自动发',
    submitDraftLabel: '仅填草稿',
    submitToggleTitle: '切换「1.2 s 自动提交」或「仅填草稿手动发送」',
    inkBtnLabel: '圈图',
    inkBtnTitle: '启动屏幕标注层圈画，完成后随下条语音一并提交',
    focusMainLabel: '主窗',
    focusMainTitle: '切回 Phytory 主窗口',
    muteLabel: '停麦',
    muteTitle: '停止实时语音监听并收起悬浮条',
    highImpactBadge: '高影响动作',
    sendNowSession: '立即发送',
    sendNowCanvas: '立即执行',
    cancelToDraft: '取消并留草稿',
    cancelCanvas: '取消',
    overrideTargetPlaceholder: '改选目标节点…',
    overrideTargetAria: '改选画布目标节点',
    switchSessionAria: '切换绑定目标会话',
    overrideCreateThought: '改为思维节点',
    overrideCreateNote: '改为便签',
    softPauseText: '检测到持续人声，已软停顿挂起后续步骤（短杂音将自动恢复）。',
    interruptNoRollbackText: '已中断当前回合；已派发的外部动作无法自动回滚。',
    approvalMainOnlyText: '存在待处理的运行时宿主审批：严禁语音口头批准，请在主窗口显式点击或按键确认。',
    approvalCuaMainOnlyText: '存在待处理的运行时宿主审批（含外部应用授权）：严禁语音口头批准，请在主窗口显式确认。',
    approvalFocusCta: '打开主窗口确认审批',
    dismissLabel: '关闭提示',
    countdownProgressLabel: '自动提交倒计时',
    providerCloud: '云端 ASR',
    providerLocal: 'SenseVoice',
    formatInkChip: (n) => `已附着 ${n} 张圈图`,
    statusMuted: '已停止语音监听',
    statusCancelled: '已取消提交',
    statusSentNow: '已立即提交',
    statusInkStarted: '已开启屏幕标注层圈画',
  }),
  en: Object.freeze({
    barAriaLabel: 'Floating Live Voice Subtitle Bar',
    toolbarAriaLabel: 'Floating subtitle controls',
    groupVoice: 'Voice mode',
    groupTools: 'Screen ink and window',
    listeningTitle: 'Live Voice',
    standbyTitle: 'Voice Standby',
    routingKicker: 'Routing',
    routingText: 'Routing canvas voice intent via Fast Decision Engine…',
    listeningKicker: 'Live',
    waitingCaption: 'Listening in background — speak a complete instruction…',
    sessionPrefix: 'Session',
    canvasPrefix: 'Canvas',
    defaultSessionTarget: 'Active session',
    defaultCanvasTarget: 'Active canvas',
    submitAutoLabel: '1.2s Auto',
    submitDraftLabel: 'Draft only',
    submitToggleTitle: 'Switch between 1.2s auto-submit countdown and draft-only manual send',
    inkBtnLabel: 'Ink',
    inkBtnTitle: 'Open Screen Ink to circle on screen and attach to your next voice turn',
    focusMainLabel: 'Main',
    focusMainTitle: 'Bring Phytory main window to front',
    muteLabel: 'Mute',
    muteTitle: 'Stop Live Voice Listening and hide floating bar',
    highImpactBadge: 'High-impact',
    sendNowSession: 'Send now',
    sendNowCanvas: 'Run now',
    cancelToDraft: 'Keep draft',
    cancelCanvas: 'Cancel',
    overrideTargetPlaceholder: 'Switch target node…',
    overrideTargetAria: 'Switch target canvas node',
    switchSessionAria: 'Switch bound target session',
    overrideCreateThought: 'New thought',
    overrideCreateNote: 'New note',
    softPauseText: 'Speech detected — soft-paused undispatched steps (short noise resumes automatically).',
    interruptNoRollbackText: 'Interrupted active turn; already-dispatched external actions cannot roll back automatically.',
    approvalMainOnlyText: 'Pending Runtime Host Approval: verbal approval is strictly disabled. Confirm explicitly in the main window.',
    approvalCuaMainOnlyText: 'Pending Runtime Host Approval (including app access): verbal approval is strictly disabled. Confirm explicitly in the main window.',
    approvalFocusCta: 'Open main window to confirm',
    dismissLabel: 'Dismiss notice',
    countdownProgressLabel: 'Auto-submit countdown',
    providerCloud: 'Cloud ASR',
    providerLocal: 'SenseVoice',
    formatInkChip: (n) => `${n} ink attached`,
    statusMuted: 'Stopped voice listening',
    statusCancelled: 'Cancelled voice submit',
    statusSentNow: 'Submitted immediately',
    statusInkStarted: 'Started Screen Ink capture',
  }),
});

export function computeCountdownProgress(state, now = Date.now()) {
  const total = typeof state?.countdownTotalMs === 'number' && state.countdownTotalMs > 0
    ? state.countdownTotalMs
    : 1200;
  if (!state?.countdownAction || state?.phase !== 'countdown_pending') {
    return Object.freeze({ remainingMs: 0, totalMs: total, ratio: 0, secondsLabel: '0.0 s' });
  }
  const remaining = typeof state.countdownStartedAt === 'number' && Number.isFinite(state.countdownStartedAt)
    ? Math.max(0, total - Math.max(0, now - state.countdownStartedAt))
    : Math.max(0, Math.min(total, typeof state.countdownRemainingMs === 'number' ? state.countdownRemainingMs : total));
  const ratio = Math.max(0, Math.min(1, remaining / total));
  const secondsLabel = `${(remaining / 1000).toFixed(1)} s`;
  return Object.freeze({
    remainingMs: Math.round(remaining),
    totalMs: total,
    ratio,
    secondsLabel,
  });
}

export function buildSubtitleBarViewModel(state = {}, { now = Date.now() } = {}) {
  const locale = state?.locale === 'en' ? 'en' : 'zh';
  const copy = SUBTITLE_BAR_COPY[locale];
  const theme = state?.theme === 'precision-dark' || state?.theme === 'command-dark'
    ? state.theme
    : 'archival-light';
  const mode = state?.mode === 'canvas' ? 'canvas' : 'session';
  const isCanvasMode = mode === 'canvas';
  const isDraftOnly = state?.submitMode === 'draft-only';
  const listening = Boolean(state?.listening);
  const phase = typeof state?.phase === 'string' ? state.phase : 'idle';
  const countdownAction = phase === 'countdown_pending' && state?.countdownAction ? state.countdownAction : null;
  const showCountdown = Boolean(countdownAction);
  const isHighImpact = Boolean(countdownAction?.highImpact);
  const countdown = computeCountdownProgress(state, now);

  const rawTarget = typeof state?.boundTargetLabel === 'string' && state.boundTargetLabel.trim()
    ? state.boundTargetLabel.trim()
    : (isCanvasMode ? copy.defaultCanvasTarget : copy.defaultSessionTarget);
  const targetBadgeText = `${isCanvasMode ? copy.canvasPrefix : copy.sessionPrefix}: ${rawTarget}`;

  const pendingInkCount = typeof state?.pendingInkCount === 'number' && state.pendingInkCount > 0
    ? Math.trunc(state.pendingInkCount)
    : 0;
  const inkBadgeText = pendingInkCount > 0 ? copy.formatInkChip(pendingInkCount) : '';

  const pendingApprovalCount = Math.max(
    typeof state?.pendingApprovalCount === 'number' ? Math.trunc(state.pendingApprovalCount) : 0,
    typeof state?.approvalBlocked?.approvalCount === 'number' ? Math.trunc(state.approvalBlocked.approvalCount) : 0,
  );
  const approvalIncludesCua = Boolean(state?.pendingApprovalIncludesCua || state?.approvalBlocked?.includesCuaAppAccess);
  const showApprovalAlert = pendingApprovalCount > 0 || Boolean(state?.approvalBlocked);
  const approvalAlertText = showApprovalAlert
    ? (approvalIncludesCua ? copy.approvalCuaMainOnlyText : copy.approvalMainOnlyText)
    : '';

  const showSoftPauseNotice = Boolean(state?.softPaused);
  const showInterruptNotice = Boolean(state?.hasInterruptNotice);
  const errorText = typeof state?.error === 'string' && state.error.trim() ? state.error.trim() : '';
  const showErrorNotice = Boolean(errorText);

  let captionKicker = copy.listeningKicker;
  let captionText = '';
  let captionPlaceholder = false;
  if (phase === 'routing') {
    captionKicker = copy.routingKicker;
    captionText = copy.routingText;
  } else if (typeof state?.partialText === 'string' && state.partialText.trim()) {
    captionKicker = copy.listeningKicker;
    captionText = state.partialText.trim();
  } else if (!showCountdown && typeof state?.finalText === 'string' && state.finalText.trim()) {
    captionKicker = copy.listeningKicker;
    captionText = state.finalText.trim();
  } else if (!showCountdown) {
    captionKicker = copy.listeningKicker;
    captionText = copy.waitingCaption;
    captionPlaceholder = true;
  }

  const canvasTargets = Array.isArray(state?.canvasTargets) ? state.canvasTargets : [];
  const availableSessions = Array.isArray(state?.availableSessions) ? state.availableSessions : [];
  const boundSessionId = typeof state?.boundSessionId === 'string' && state.boundSessionId.trim()
    ? state.boundSessionId.trim()
    : null;
  const showSessionSwitcher = !isCanvasMode && availableSessions.length > 1;

  return Object.freeze({
    locale,
    lang: locale === 'en' ? 'en' : 'zh-CN',
    theme,
    mode,
    isCanvasMode,
    listening,
    phase,
    isDraftOnly,
    providerLabel: state?.providerId === 'deepseek-asr' ? copy.providerCloud : copy.providerLocal,
    statusTitle: listening ? copy.listeningTitle : copy.standbyTitle,
    targetBadgeText,
    boundSessionId,
    availableSessions,
    showSessionSwitcher,
    pendingInkCount,
    inkBadgeText,
    screenInkActive: Boolean(state?.screenInkActive),
    showSubmitModeToggle: !isCanvasMode,
    submitModeLabel: isDraftOnly ? copy.submitDraftLabel : copy.submitAutoLabel,
    showCaptionRow: Boolean(captionText),
    captionKicker,
    captionText,
    captionPlaceholder,
    showSoftPauseNotice,
    softPauseText: copy.softPauseText,
    showInterruptNotice,
    interruptNoticeText: copy.interruptNoRollbackText,
    showApprovalAlert,
    approvalAlertText,
    approvalFocusCtaLabel: copy.approvalFocusCta,
    showErrorNotice,
    errorText,
    showCountdown,
    isHighImpact,
    highImpactBadge: copy.highImpactBadge,
    countdownActionLabel: countdownAction?.label ?? '',
    countdownTargetTitle: countdownAction?.targetLabel ?? '',
    countdownTargetNodeId: countdownAction?.targetNodeId ?? '',
    countdownUtterance: countdownAction?.text ?? '',
    countdownProgress: countdown,
    showCanvasOverrides: showCountdown && isCanvasMode,
    canvasTargets,
    sendNowLabel: isCanvasMode ? copy.sendNowCanvas : copy.sendNowSession,
    cancelLabel: isCanvasMode ? copy.cancelCanvas : copy.cancelToDraft,
    copy,
  });
}
