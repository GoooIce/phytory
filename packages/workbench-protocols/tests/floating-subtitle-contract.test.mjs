import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DESKTOP_PRELOAD_CHANNELS,
  DESKTOP_SHELL_ORIGIN,
  FLOATING_SUBTITLE_ACTION_KINDS,
  FLOATING_SUBTITLE_OVERLAY_CHANNELS,
} from '../src/desktop-ipc-contract.mjs';
import {
  FLOATING_SUBTITLE_DEFAULT_WIDTH,
  FLOATING_SUBTITLE_MAX_HEIGHT,
  FLOATING_SUBTITLE_MIN_HEIGHT,
  FLOATING_SUBTITLE_URL,
  computeFloatingSubtitleBounds,
  estimateFloatingSubtitleHeight,
  evaluateFloatingSubtitleVisibility,
  normalizeFloatingSubtitleAction,
  normalizeSubtitleBarSyncPayload,
} from '../src/floating-subtitle-contract.mjs';

test('locks isolated floating subtitle overlay channels disjoint from main preload channels and forbids verbal approval actions', () => {
  assert.equal(FLOATING_SUBTITLE_URL, `${DESKTOP_SHELL_ORIGIN}/subtitle-bar.html`);
  assert.deepEqual(FLOATING_SUBTITLE_OVERLAY_CHANNELS, {
    STATE_PUSH: 'phytory:subtitle-bar-overlay:state',
    READY: 'phytory:subtitle-bar-overlay:ready',
    ACTION: 'phytory:subtitle-bar-overlay:action',
  });
  assert.equal(DESKTOP_PRELOAD_CHANNELS.SUBTITLE_BAR_SYNC, 'phytory:subtitle-bar:sync');
  assert.equal(DESKTOP_PRELOAD_CHANNELS.SUBTITLE_BAR_ON_EVENT, 'phytory:subtitle-bar:on-event');

  // Overlay channels must never overlap with main preload channels
  const mainChannels = new Set(Object.values(DESKTOP_PRELOAD_CHANNELS));
  for (const overlayChannel of Object.values(FLOATING_SUBTITLE_OVERLAY_CHANNELS)) {
    assert.equal(mainChannels.has(overlayChannel), false, `${overlayChannel} must stay disjoint from main preload channels`);
  }

  // Action allowlist structurally excludes any verbal/remote Runtime Host Approval actions
  for (const forbidden of [
    'approve',
    'allow',
    'deny',
    'confirm-approval',
    'answer-approval',
    'answer-question',
    'approve-cua',
    'write-secret',
    'update-capabilities',
  ]) {
    assert.equal(FLOATING_SUBTITLE_ACTION_KINDS.includes(forbidden), false);
    assert.equal(normalizeFloatingSubtitleAction({ kind: forbidden }), null);
  }
});

test('evaluateFloatingSubtitleVisibility enforces strict ADR-0040 §5 truth table across all combinations', () => {
  const surfaces = ['app', 'shell'];
  const bools = [false, true];

  for (const safeMode of bools) {
    for (const surface of surfaces) {
      for (const voiceCapabilityEnabled of bools) {
        for (const voiceListeningActive of bools) {
          for (const timelineMemoryEnabled of bools) {
            for (const cuaEnabled of bools) {
              for (const mainWindowFocused of bools) {
                for (const mainWindowVisible of bools) {
                  for (const screenInkCapturing of bools) {
                    const result = evaluateFloatingSubtitleVisibility({
                      safeMode,
                      surface,
                      voiceCapabilityEnabled,
                      voiceListeningActive,
                      timelineMemoryEnabled,
                      cuaEnabled,
                      mainWindowFocused,
                      mainWindowVisible,
                      screenInkCapturing,
                    });

                    const expectedVisible =
                      !safeMode
                      && surface === 'app'
                      && voiceCapabilityEnabled
                      && voiceListeningActive
                      && !screenInkCapturing
                      && (!mainWindowFocused || !mainWindowVisible);

                    assert.equal(
                      result.visible,
                      expectedVisible,
                      `matrix mismatch for ${JSON.stringify({
                        safeMode,
                        surface,
                        voiceCapabilityEnabled,
                        voiceListeningActive,
                        timelineMemoryEnabled,
                        cuaEnabled,
                        mainWindowFocused,
                        mainWindowVisible,
                        screenInkCapturing,
                      })}: got ${JSON.stringify(result)}`,
                    );
                    assert.equal(typeof result.reason, 'string');
                    assert.ok(result.reason.length > 0);
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  // Explicit reason check for Timeline-Memory-only (with or without CUA): NEVER shows floating bar
  const timelineOnly = evaluateFloatingSubtitleVisibility({
    safeMode: false,
    surface: 'app',
    voiceCapabilityEnabled: false,
    voiceListeningActive: true,
    timelineMemoryEnabled: true,
    cuaEnabled: true,
    mainWindowFocused: false,
    mainWindowVisible: false,
  });
  assert.equal(timelineOnly.visible, false);
  assert.equal(timelineOnly.reason, 'timeline-only-no-floating-bar');
});

test('normalizeSubtitleBarSyncPayload sanitizes captions, high-impact countdown actions, approval counts, targets, theme, and locale', () => {
  const normalized = normalizeSubtitleBarSyncPayload({
    listening: true,
    mode: 'canvas',
    phase: 'countdown_pending',
    submitMode: 'auto-countdown',
    boundTargetLabel: '队列敏感性分析\n主画布',
    providerId: 'sensevoice-local',
    partialText: '  实时\0字幕  ',
    finalText: '删除异常值分支',
    countdownTotalMs: 1200,
    countdownRemainingMs: 900,
    countdownStartedAt: 1700000000000,
    countdownAction: {
      id: 'va-42',
      kind: 'delete_node',
      label: '删除节点',
      targetLabel: '异常检测：离群值分支',
      targetNodeId: 'node-outlier',
      text: '删除异常值分支',
      highImpact: true,
    },
    softPaused: true,
    interruptNotice: { kind: 'external-no-rollback', at: 1700000000100 },
    approvalBlockedNotice: {
      approvalCount: 2,
      includesCuaAppAccess: true,
      verbalApprovalAttempt: true,
      utterance: '同意',
    },
    pendingApprovalCount: 2,
    pendingApprovalIncludesCua: true,
    pendingInkCount: 1,
    screenInkActive: false,
    canvasTargets: [
      { nodeId: 'node-outlier', title: '异常检测：离群值分支' },
      { nodeId: 'node-base', title: '基线样本统计' },
      { nodeId: 'node-outlier', title: 'duplicate ignored' },
      { nodeId: '', title: 'empty id ignored' },
    ],
    theme: 'precision-dark',
    locale: 'zh',
  });

  assert.equal(normalized.listening, true);
  assert.equal(normalized.mode, 'canvas');
  assert.equal(normalized.phase, 'countdown_pending');
  assert.equal(normalized.boundTargetLabel, '队列敏感性分析 主画布');
  assert.equal(normalized.partialText, '实时 字幕');
  assert.equal(normalized.countdownAction?.kind, 'delete_node');
  assert.equal(normalized.countdownAction?.highImpact, true);
  assert.equal(normalized.countdownAction?.targetNodeId, 'node-outlier');
  assert.equal(normalized.countdownAction?.targetLabel, '异常检测：离群值分支');
  assert.equal(normalized.softPaused, true);
  assert.equal(normalized.hasInterruptNotice, true);
  assert.equal(normalized.approvalBlocked?.approvalCount, 2);
  assert.equal(normalized.approvalBlocked?.includesCuaAppAccess, true);
  assert.equal(normalized.pendingApprovalCount, 2);
  assert.equal(normalized.pendingApprovalIncludesCua, true);
  assert.equal(normalized.pendingInkCount, 1);
  assert.deepEqual(normalized.canvasTargets, [
    { nodeId: 'node-outlier', title: '异常检测：离群值分支' },
    { nodeId: 'node-base', title: '基线样本统计' },
  ]);
  assert.equal(normalized.theme, 'precision-dark');
  assert.equal(normalized.locale, 'zh');

  // Legacy emergency stop payload `{ visible: false, reason }` forces listening: false
  const hiddenPayload = normalizeSubtitleBarSyncPayload({ visible: false, reason: 'pause-all' });
  assert.equal(hiddenPayload.listening, false);
  assert.equal(hiddenPayload.phase, 'idle');
  assert.equal(hiddenPayload.countdownAction, null);

  // Unknown theme falls back safely to archival-light
  const fallbackTheme = normalizeSubtitleBarSyncPayload({ theme: 'neon-purple', locale: 'fr' });
  assert.equal(fallbackTheme.theme, 'archival-light');
  assert.equal(fallbackTheme.locale, 'zh');
});

test('normalizeFloatingSubtitleAction validates allowlisted actions and sanitizes override-target-node payloads', () => {
  assert.deepEqual(normalizeFloatingSubtitleAction({ kind: 'cancel-countdown' }), { kind: 'cancel-countdown' });
  assert.deepEqual(normalizeFloatingSubtitleAction({ kind: 'send-now' }), { kind: 'send-now' });
  assert.deepEqual(normalizeFloatingSubtitleAction({ kind: 'toggle-submit-mode' }), { kind: 'toggle-submit-mode' });
  assert.deepEqual(normalizeFloatingSubtitleAction({ kind: 'mute-voice' }), { kind: 'mute-voice' });
  assert.deepEqual(normalizeFloatingSubtitleAction({ kind: 'start-screen-ink' }), { kind: 'start-screen-ink' });
  assert.deepEqual(normalizeFloatingSubtitleAction({ kind: 'focus-main-window' }), { kind: 'focus-main-window' });
  assert.deepEqual(normalizeFloatingSubtitleAction({ kind: 'override-create-thought' }), { kind: 'override-create-thought' });
  assert.deepEqual(normalizeFloatingSubtitleAction({ kind: 'override-create-note' }), { kind: 'override-create-note' });
  assert.deepEqual(normalizeFloatingSubtitleAction({ kind: 'dismiss-notices' }), { kind: 'dismiss-notices' });

  // override-target-node requires a valid non-empty nodeId
  assert.equal(normalizeFloatingSubtitleAction({ kind: 'override-target-node' }), null);
  assert.equal(normalizeFloatingSubtitleAction({ kind: 'override-target-node', nodeId: '   ' }), null);
  assert.deepEqual(
    normalizeFloatingSubtitleAction({ kind: 'override-target-node', nodeId: '  node-42  ' }),
    { kind: 'override-target-node', nodeId: 'node-42' },
  );

  // switch-session requires a valid non-empty sessionId and availableSessions sanitizes/dedupes
  assert.equal(FLOATING_SUBTITLE_ACTION_KINDS.includes('switch-session'), true);
  assert.equal(normalizeFloatingSubtitleAction({ kind: 'switch-session' }), null);
  assert.equal(normalizeFloatingSubtitleAction({ kind: 'switch-session', sessionId: '  ' }), null);
  assert.deepEqual(
    normalizeFloatingSubtitleAction({ kind: 'switch-session', sessionId: '  sess-2  ' }),
    { kind: 'switch-session', sessionId: 'sess-2' },
  );
  const withSessions = normalizeSubtitleBarSyncPayload({
    listening: true,
    mode: 'session',
    boundSessionId: 'sess-1',
    availableSessions: [
      { id: 'sess-1', title: 'Primary\nCohort' },
      { id: 'sess-2', title: 'Sensitivity Check' },
      { id: 'sess-1', title: 'Duplicate' },
      { id: '', title: 'Empty' },
    ],
  });
  assert.deepEqual(withSessions.availableSessions, [
    { id: 'sess-1', title: 'Primary Cohort' },
    { id: 'sess-2', title: 'Sensitivity Check' },
  ]);
});

test('computeFloatingSubtitleBounds anchors centered bottom above taskbar/dock across negative multi-monitor coordinates and clamps height', () => {
  const primary = {
    id: '1',
    bounds: { x: 0, y: 0, width: 1512, height: 982 },
    workArea: { x: 0, y: 38, width: 1512, height: 900 },
    scaleFactor: 2,
  };
  const compactHeight = estimateFloatingSubtitleHeight(
    normalizeSubtitleBarSyncPayload({ listening: true, partialText: '正在监听' }),
  );
  assert.ok(compactHeight >= FLOATING_SUBTITLE_MIN_HEIGHT && compactHeight <= FLOATING_SUBTITLE_MAX_HEIGHT);

  const expandedHeight = estimateFloatingSubtitleHeight(
    normalizeSubtitleBarSyncPayload({
      listening: true,
      mode: 'canvas',
      phase: 'countdown_pending',
      countdownAction: {
        id: 'va-1',
        kind: 'delete_node',
        label: '删除节点',
        targetLabel: '离群分支',
        targetNodeId: 'n-1',
        text: '删除离群分支',
        highImpact: true,
      },
      canvasTargets: [{ nodeId: 'n-1', title: '离群分支' }],
      softPaused: true,
      pendingApprovalCount: 1,
    }),
  );
  assert.ok(expandedHeight > compactHeight, 'countdown + notices should expand height cleanly');
  assert.ok(expandedHeight <= FLOATING_SUBTITLE_MAX_HEIGHT);

  const b1 = computeFloatingSubtitleBounds(primary, { height: compactHeight });
  assert.equal(b1.width, FLOATING_SUBTITLE_DEFAULT_WIDTH);
  assert.equal(b1.x, Math.round((1512 - b1.width) / 2));
  assert.ok(b1.y + b1.height <= primary.workArea.y + primary.workArea.height);
  assert.ok(b1.y >= primary.workArea.y);

  // Secondary monitor with negative X offset (common on macOS/Windows dual displays)
  const leftMonitor = {
    id: '2',
    bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
    workArea: { x: -1920, y: 0, width: 1920, height: 1040 },
    scaleFactor: 1.25,
  };
  const b2 = computeFloatingSubtitleBounds(leftMonitor, { height: expandedHeight });
  assert.ok(b2.x >= -1920 && b2.x + b2.width <= 0);
  assert.ok(b2.y + b2.height <= 1040);

  // Narrow display clamps width cleanly within workArea
  const narrow = {
    id: '3',
    bounds: { x: 0, y: 0, width: 420, height: 600 },
    workArea: { x: 0, y: 0, width: 420, height: 560 },
    scaleFactor: 1,
  };
  const b3 = computeFloatingSubtitleBounds(narrow, { height: compactHeight });
  assert.ok(b3.width <= 420 - 16);
  assert.ok(b3.x >= 0);
});
