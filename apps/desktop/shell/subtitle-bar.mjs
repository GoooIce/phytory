/**
 * Floating Subtitle Bar Renderer Entrypoint served from `phytory-app://shell/subtitle-bar.html`.
 * Communicates exclusively with `window.phytorySubtitleBar` (dedicated minimal preload).
 */
import {
  buildSubtitleBarViewModel,
  computeCountdownProgress,
} from './subtitle-bar-view.mjs';

const bridge = window.phytorySubtitleBar;
const reducedMotionQuery = typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : null;

const el = {
  shell: document.getElementById('sb-shell'),
  liveDot: document.getElementById('sb-live-dot'),
  title: document.getElementById('sb-title'),
  provider: document.getElementById('sb-provider'),
  target: document.getElementById('sb-target'),
  sessionSelect: document.getElementById('sb-session-select'),
  inkChip: document.getElementById('sb-ink-chip'),
  toolbar: document.getElementById('sb-toolbar'),
  submitModeBtn: document.getElementById('sb-submit-mode-btn'),
  submitModeLabel: document.getElementById('sb-submit-mode-label'),
  sepMode: document.getElementById('sb-sep-mode'),
  inkBtn: document.getElementById('sb-ink-btn'),
  inkLabel: document.getElementById('sb-ink-label'),
  focusMainBtn: document.getElementById('sb-focus-main-btn'),
  focusMainLabel: document.getElementById('sb-focus-main-label'),
  muteBtn: document.getElementById('sb-mute-btn'),
  muteLabel: document.getElementById('sb-mute-label'),
  captionRow: document.getElementById('sb-caption-row'),
  captionKicker: document.getElementById('sb-caption-kicker'),
  captionText: document.getElementById('sb-caption-text'),
  approvalAlert: document.getElementById('sb-approval-alert'),
  approvalText: document.getElementById('sb-approval-text'),
  approvalFocusBtn: document.getElementById('sb-approval-focus-btn'),
  softPause: document.getElementById('sb-soft-pause'),
  softPauseText: document.getElementById('sb-soft-pause-text'),
  interruptNotice: document.getElementById('sb-interrupt-notice'),
  interruptText: document.getElementById('sb-interrupt-text'),
  interruptDismiss: document.getElementById('sb-interrupt-dismiss'),
  errorNotice: document.getElementById('sb-error-notice'),
  errorText: document.getElementById('sb-error-text'),
  errorDismiss: document.getElementById('sb-error-dismiss'),
  countdown: document.getElementById('sb-countdown'),
  highImpactBadge: document.getElementById('sb-high-impact-badge'),
  countdownAction: document.getElementById('sb-countdown-action'),
  countdownTarget: document.getElementById('sb-countdown-target'),
  countdownTime: document.getElementById('sb-countdown-time'),
  sendNowBtn: document.getElementById('sb-send-now-btn'),
  cancelBtn: document.getElementById('sb-cancel-btn'),
  countdownUtterance: document.getElementById('sb-countdown-utterance'),
  countdownProgress: document.getElementById('sb-countdown-progress'),
  canvasOverrides: document.getElementById('sb-canvas-overrides'),
  overrideSelect: document.getElementById('sb-override-target-select'),
  overrideThoughtBtn: document.getElementById('sb-override-thought-btn'),
  overrideNoteBtn: document.getElementById('sb-override-note-btn'),
  liveAnnounce: document.getElementById('sb-live-announce'),
};

let currentState = null;
let rafId = null;

function announce(text) {
  if (el.liveAnnounce) el.liveAnnounce.textContent = text;
}

function stopCountdownLoop() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

function updateCountdownVisual() {
  if (!currentState || currentState.phase !== 'countdown_pending' || !currentState.countdownAction) {
    stopCountdownLoop();
    return;
  }
  const progress = computeCountdownProgress(currentState, Date.now());
  if (el.countdownProgress) {
    el.countdownProgress.max = progress.totalMs;
    el.countdownProgress.value = progress.remainingMs;
  }
  if (el.countdownTime) {
    el.countdownTime.textContent = progress.secondsLabel;
  }
  if (progress.remainingMs > 0 && !reducedMotionQuery?.matches) {
    rafId = requestAnimationFrame(updateCountdownVisual);
  } else {
    rafId = null;
  }
}

function syncCanvasTargetOptions(vm) {
  if (!el.overrideSelect) return;
  const targets = vm.canvasTargets;
  const currentValue = vm.countdownTargetNodeId || '';
  const signature = `${vm.locale}|${targets.map((t) => `${t.nodeId}:${t.title}`).join('|')}`;
  if (el.overrideSelect.dataset.sig !== signature) {
    el.overrideSelect.dataset.sig = signature;
    el.overrideSelect.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = vm.copy.overrideTargetPlaceholder;
    el.overrideSelect.appendChild(placeholder);
    for (const item of targets) {
      const opt = document.createElement('option');
      opt.value = item.nodeId;
      opt.textContent = item.title;
      el.overrideSelect.appendChild(opt);
    }
  }
  el.overrideSelect.value = targets.some((t) => t.nodeId === currentValue) ? currentValue : '';
  el.overrideSelect.setAttribute('aria-label', vm.copy.overrideTargetAria);
}

function syncSessionOptions(vm) {
  if (!el.sessionSelect) return;
  const sessions = vm.availableSessions;
  const currentId = vm.boundSessionId || '';
  const signature = `${vm.locale}|${sessions.map((s) => `${s.id}:${s.title}`).join('|')}`;
  if (el.sessionSelect.dataset.sig !== signature) {
    el.sessionSelect.dataset.sig = signature;
    el.sessionSelect.replaceChildren();
    for (const item of sessions) {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = `${vm.copy.sessionPrefix}: ${item.title}`;
      el.sessionSelect.appendChild(opt);
    }
  }
  if (sessions.some((s) => s.id === currentId)) {
    el.sessionSelect.value = currentId;
  }
  el.sessionSelect.setAttribute('aria-label', vm.copy.switchSessionAria);
}

function renderState(nextState) {
  if (!nextState || typeof nextState !== 'object') return;
  currentState = nextState;
  const vm = buildSubtitleBarViewModel(nextState, { now: Date.now() });

  document.documentElement.lang = vm.lang;
  document.documentElement.setAttribute('data-theme', vm.theme);
  document.documentElement.setAttribute('data-phase', vm.phase);
  document.documentElement.setAttribute('data-mode', vm.mode);

  if (el.shell) {
    el.shell.setAttribute('aria-label', vm.copy.barAriaLabel);
    el.shell.classList.toggle('is-high-impact', vm.isHighImpact);
  }
  if (el.toolbar) {
    el.toolbar.setAttribute('aria-label', vm.copy.toolbarAriaLabel);
    const groups = el.toolbar.querySelectorAll('[role="group"]');
    if (groups[0]) groups[0].setAttribute('aria-label', vm.copy.groupVoice);
    if (groups[1]) groups[1].setAttribute('aria-label', vm.copy.groupTools);
  }

  el.liveDot?.classList.toggle('is-live', vm.listening);
  if (el.title) el.title.textContent = vm.statusTitle;
  if (el.provider) el.provider.textContent = vm.providerLabel;
  if (el.target) {
    el.target.hidden = vm.showSessionSwitcher;
    el.target.textContent = vm.targetBadgeText;
    el.target.title = vm.targetBadgeText;
  }
  if (el.sessionSelect) {
    el.sessionSelect.hidden = !vm.showSessionSwitcher;
    if (vm.showSessionSwitcher) {
      syncSessionOptions(vm);
    }
  }
  if (el.inkChip) {
    el.inkChip.hidden = vm.pendingInkCount === 0;
    el.inkChip.textContent = vm.inkBadgeText;
  }

  if (el.submitModeBtn) {
    el.submitModeBtn.hidden = !vm.showSubmitModeToggle;
    el.submitModeBtn.setAttribute('aria-pressed', vm.isDraftOnly ? 'true' : 'false');
    el.submitModeBtn.title = vm.copy.submitToggleTitle;
    el.submitModeBtn.setAttribute('aria-label', vm.copy.submitToggleTitle);
  }
  if (el.submitModeLabel) el.submitModeLabel.textContent = vm.submitModeLabel;
  if (el.sepMode) el.sepMode.hidden = !vm.showSubmitModeToggle;

  if (el.inkBtn) {
    el.inkBtn.setAttribute('aria-pressed', vm.screenInkActive ? 'true' : 'false');
    el.inkBtn.title = vm.copy.inkBtnTitle;
    el.inkBtn.setAttribute('aria-label', vm.copy.inkBtnTitle);
  }
  if (el.inkLabel) el.inkLabel.textContent = vm.copy.inkBtnLabel;

  if (el.focusMainBtn) {
    el.focusMainBtn.title = vm.copy.focusMainTitle;
    el.focusMainBtn.setAttribute('aria-label', vm.copy.focusMainTitle);
  }
  if (el.focusMainLabel) el.focusMainLabel.textContent = vm.copy.focusMainLabel;

  if (el.muteBtn) {
    el.muteBtn.title = vm.copy.muteTitle;
    el.muteBtn.setAttribute('aria-label', vm.copy.muteTitle);
  }
  if (el.muteLabel) el.muteLabel.textContent = vm.copy.muteLabel;

  if (el.captionRow) el.captionRow.hidden = !vm.showCaptionRow;
  if (el.captionKicker) el.captionKicker.textContent = vm.captionKicker;
  if (el.captionText) {
    el.captionText.textContent = vm.captionText;
    el.captionText.classList.toggle('is-placeholder', vm.captionPlaceholder);
  }

  if (el.approvalAlert) el.approvalAlert.hidden = !vm.showApprovalAlert;
  if (el.approvalText) el.approvalText.textContent = vm.approvalAlertText;
  if (el.approvalFocusBtn) el.approvalFocusBtn.textContent = vm.approvalFocusCtaLabel;

  if (el.softPause) el.softPause.hidden = !vm.showSoftPauseNotice;
  if (el.softPauseText) el.softPauseText.textContent = vm.softPauseText;

  if (el.interruptNotice) el.interruptNotice.hidden = !vm.showInterruptNotice;
  if (el.interruptText) el.interruptText.textContent = vm.interruptNoticeText;
  if (el.interruptDismiss) el.interruptDismiss.setAttribute('aria-label', vm.copy.dismissLabel);

  if (el.errorNotice) el.errorNotice.hidden = !vm.showErrorNotice;
  if (el.errorText) el.errorText.textContent = vm.errorText;
  if (el.errorDismiss) el.errorDismiss.setAttribute('aria-label', vm.copy.dismissLabel);

  if (el.countdown) {
    el.countdown.hidden = !vm.showCountdown;
    el.countdown.classList.toggle('is-high-impact', vm.isHighImpact);
  }
  if (el.highImpactBadge) {
    el.highImpactBadge.hidden = !vm.isHighImpact;
    el.highImpactBadge.textContent = vm.highImpactBadge;
  }
  if (el.countdownAction) el.countdownAction.textContent = vm.countdownActionLabel;
  if (el.countdownTarget) {
    el.countdownTarget.hidden = !vm.countdownTargetTitle;
    el.countdownTarget.textContent = vm.countdownTargetTitle ? `· ${vm.countdownTargetTitle}` : '';
  }
  if (el.countdownUtterance) el.countdownUtterance.textContent = vm.countdownUtterance;
  if (el.sendNowBtn) el.sendNowBtn.textContent = vm.sendNowLabel;
  if (el.cancelBtn) el.cancelBtn.textContent = vm.cancelLabel;
  if (el.countdownProgress) {
    el.countdownProgress.setAttribute('aria-label', vm.copy.countdownProgressLabel);
    el.countdownProgress.max = vm.countdownProgress.totalMs;
    el.countdownProgress.value = vm.countdownProgress.remainingMs;
  }
  if (el.countdownTime) el.countdownTime.textContent = vm.countdownProgress.secondsLabel;

  if (el.canvasOverrides) el.canvasOverrides.hidden = !vm.showCanvasOverrides;
  if (el.overrideThoughtBtn) el.overrideThoughtBtn.textContent = vm.copy.overrideCreateThought;
  if (el.overrideNoteBtn) el.overrideNoteBtn.textContent = vm.copy.overrideCreateNote;
  if (vm.showCanvasOverrides) {
    syncCanvasTargetOptions(vm);
  }

  stopCountdownLoop();
  if (vm.showCountdown && !reducedMotionQuery?.matches) {
    rafId = requestAnimationFrame(updateCountdownVisual);
  }
}

document.addEventListener('click', (event) => {
  const btn = event.target?.closest?.('button[data-action]');
  if (!btn || btn.getAttribute('aria-disabled') === 'true') return;
  const kind = btn.getAttribute('data-action');
  if (!kind) return;
  const vm = buildSubtitleBarViewModel(currentState ?? {}, { now: Date.now() });
  if (kind === 'mute-voice') announce(vm.copy.statusMuted);
  else if (kind === 'cancel-countdown') announce(vm.copy.statusCancelled);
  else if (kind === 'send-now') announce(vm.copy.statusSentNow);
  else if (kind === 'start-screen-ink') announce(vm.copy.statusInkStarted);
  void Promise.resolve(bridge?.dispatchAction?.({ kind })).catch(() => {});
});

el.overrideSelect?.addEventListener('change', (event) => {
  const nodeId = event.currentTarget?.value?.trim?.() ?? '';
  if (!nodeId) return;
  void Promise.resolve(bridge?.dispatchAction?.({ kind: 'override-target-node', nodeId })).catch(() => {});
});

el.sessionSelect?.addEventListener('change', (event) => {
  const sessionId = event.currentTarget?.value?.trim?.() ?? '';
  if (!sessionId) return;
  void Promise.resolve(bridge?.dispatchAction?.({ kind: 'switch-session', sessionId })).catch(() => {});
});

// Roving tabindex fallback ONLY when native focusgroup is unsupported
if (el.toolbar && !('focusGroup' in HTMLElement.prototype)) {
  const getVisibleButtons = () => [...el.toolbar.querySelectorAll('button')].filter((b) => !b.hidden);
  const initItems = getVisibleButtons();
  initItems.forEach((btn, idx) => { btn.tabIndex = idx === 0 ? 0 : -1; });
  el.toolbar.addEventListener('focusin', (event) => {
    const items = getVisibleButtons();
    if (items.includes(event.target)) {
      items.forEach((btn) => { btn.tabIndex = btn === event.target ? 0 : -1; });
    }
  });
  el.toolbar.addEventListener('keydown', (event) => {
    const items = getVisibleButtons();
    const idx = items.indexOf(document.activeElement);
    if (idx < 0 || items.length === 0) return;
    const rtl = getComputedStyle(el.toolbar).direction === 'rtl';
    let nextIdx = -1;
    if (event.key === 'ArrowRight') nextIdx = (idx + (rtl ? -1 : 1) + items.length) % items.length;
    else if (event.key === 'ArrowLeft') nextIdx = (idx + (rtl ? 1 : -1) + items.length) % items.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = items.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      items[nextIdx].focus();
    }
  });
}

bridge?.onState?.((nextState) => {
  renderState(nextState);
});

void Promise.resolve(bridge?.ready?.()).then((initialState) => {
  if (initialState) renderState(initialState);
}).catch(() => {});
