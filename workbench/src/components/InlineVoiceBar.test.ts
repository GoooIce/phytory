import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from '../lib/test-tsx-ssr.ts';

const COMPONENTS_DIR = dirname(fileURLToPath(import.meta.url));

interface InlineVoiceBarHarness {
  renderBar: (opts: {
    locale: 'zh' | 'en';
    listening?: boolean;
    phase?: 'idle' | 'listening_partial' | 'countdown_pending' | 'executing';
    partialText?: string;
    softPaused?: boolean;
    countdownText?: string;
    interruptNotice?: boolean;
    approvalBlocked?: { count: number; includesCuaAppAccess: boolean } | null;
    micDenied?: boolean;
    suppressedByFloatingBar?: boolean;
  }) => string;
  renderSessionChatPaneWithVoice: () => string;
  renderCanvasVoiceBar: (opts: {
    locale: 'zh' | 'en';
    phase?: 'idle' | 'listening_partial' | 'routing' | 'countdown_pending' | 'executing';
    highImpact?: boolean;
  }) => string;
  renderFastDecisionEngineCard: (locale: 'zh' | 'en') => string;
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = (async () => {
  const harness = await loadTsxHarness<InlineVoiceBarHarness>({
    resolveDir: COMPONENTS_DIR,
    sourcefile: 'inline-voice-bar-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { InlineVoiceBar } from './InlineVoiceBar.tsx';
      import { FastDecisionEngineSettingsCard } from '../evidence/settings/FastDecisionEngineSection.tsx';
      import { SessionChatPane } from '../session/SessionChatPane.tsx';
      import { emptyHistory } from '../lib/history.ts';
      import {
        createInMemoryDesktopCapabilitiesBridge,
        createInMemoryHostEnvironmentPort,
        withHostEnvironmentPort,
      } from '../lib/host-environment-port.ts';
      import {
        voiceOrchestrator,
        type VoiceOrchestratorSnapshot,
      } from '../lib/voice-orchestrator-store.ts';
      import { resetWorkbenchStore } from '../store.ts';

      export function renderBar(opts: {
        locale: 'zh' | 'en';
        listening?: boolean;
        phase?: 'idle' | 'listening_partial' | 'countdown_pending' | 'executing';
        partialText?: string;
        softPaused?: boolean;
        countdownText?: string;
        interruptNotice?: boolean;
        approvalBlocked?: { count: number; includesCuaAppAccess: boolean } | null;
        micDenied?: boolean;
        suppressedByFloatingBar?: boolean;
      }) {
        const snap: VoiceOrchestratorSnapshot = {
          listening: opts.listening ?? true,
          mode: 'session',
          phase: opts.phase ?? 'idle',
          submitMode: 'auto-countdown',
          boundSessionId: 'sess-alpha',
          boundWorkspaceId: 'ws-1',
          partialText: opts.partialText ?? '',
          finalText: opts.countdownText ?? null,
          countdownAction: opts.countdownText
            ? {
                id: 'va-1',
                kind: 'session_submit',
                label: opts.locale === 'en' ? 'Send to session' : '发送到当前会话',
                targetLabel: '实验分析主会话',
                sessionId: 'sess-alpha',
                workspaceId: 'ws-1',
                text: opts.countdownText,
                mode: 'session',
                highImpact: false,
              }
            : null,
          countdownTotalMs: 1200,
          countdownRemainingMs: opts.countdownText ? 900 : 0,
          countdownStartedAt: opts.countdownText ? 1000 : null,
          softPaused: Boolean(opts.softPaused),
          softPauseReason: opts.softPaused ? 'speech_detected' : null,
          heldClientStepsCount: opts.softPaused ? 1 : 0,
          interruptNotice: opts.interruptNotice
            ? { kind: 'external-no-rollback', sessionId: 'sess-alpha', at: 1000 }
            : null,
          approvalBlockedNotice: opts.approvalBlocked
            ? {
                sessionId: 'sess-alpha',
                approvalCount: opts.approvalBlocked.count,
                includesCuaAppAccess: opts.approvalBlocked.includesCuaAppAccess,
                utterance: '允许',
                verbalApprovalAttempt: true,
                at: 1000,
              }
            : null,
          error: null,
          providerId: 'sensevoice-local',
          ttsActive: false,
        };
        return renderToStaticMarkup(
          React.createElement(InlineVoiceBar, {
            snapshot: snap,
            locale: opts.locale,
            boundSessionTitle: '实验分析主会话',
            availableSessions: [
              { id: 'sess-alpha', title: '实验分析主会话' },
              { id: 'sess-beta', title: '对照实验会话' },
            ],
            micPermissionDenied: Boolean(opts.micDenied),
            suppressedByFloatingBar: Boolean(opts.suppressedByFloatingBar),
            onToggleListening: () => {},
            onSwitchBoundSession: () => {},
            onCancelCountdown: () => {},
            onSendNow: () => {},
            onToggleSubmitMode: () => {},
            onOpenMicSettings: () => {},
            onDismissNotices: () => {},
          }),
        );
      }

      export function renderSessionChatPaneWithVoice() {
        resetWorkbenchStore({
          ready: true,
          source: 'project',
          readOnly: false,
          route: 'session',
          locale: 'zh',
          projectId: 'proj-voice-pane',
          projectName: 'Session Voice Pane Test',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        });
        voiceOrchestrator.startListening({
          mode: 'session',
          sessionId: 'sess-pane-1',
          workspaceId: 'ws-pane-1',
        });
        voiceOrchestrator.handlePartialTranscript('实时流式字幕预览');
        const cap = createInMemoryDesktopCapabilitiesBridge();
        const env = createInMemoryHostEnvironmentPort({
          desktop: { capabilities: cap.bridge },
        });
        try {
          return withHostEnvironmentPort(env, () =>
            renderToStaticMarkup(
              React.createElement(SessionChatPane, {
                workspaceId: 'ws-pane-1',
                sessionId: 'sess-pane-1',
                locale: 'zh',
                onSelectSession: () => {},
                onSendTurnToCanvas: () => {},
              }),
            ),
          );
        } finally {
          voiceOrchestrator.reset();
          resetWorkbenchStore();
        }
      }

      export function renderCanvasVoiceBar(opts: {
        locale: 'zh' | 'en';
        phase?: 'idle' | 'listening_partial' | 'routing' | 'countdown_pending' | 'executing';
        highImpact?: boolean;
      }) {
        const highImpact = opts.highImpact ?? true;
        const snap: VoiceOrchestratorSnapshot = {
          listening: true,
          mode: 'canvas',
          phase: opts.phase ?? 'countdown_pending',
          submitMode: 'auto-countdown',
          boundSessionId: null,
          boundWorkspaceId: 'ws-canvas-1',
          partialText: '',
          finalText: '删除异常样本分支',
          countdownAction: (opts.phase ?? 'countdown_pending') === 'countdown_pending'
            ? {
                id: 'va-canvas-1',
                kind: highImpact ? 'delete_node' : 'followup_node',
                label: opts.locale === 'en'
                  ? (highImpact ? 'Delete node' : 'Follow up (Session Carry)')
                  : (highImpact ? '删除节点' : '追问（会话延续）'),
                targetLabel: '异常检测：离群值分支',
                targetNodeId: 'n-outlier',
                sessionId: null,
                workspaceId: 'ws-canvas-1',
                text: '删除异常样本分支',
                mode: 'canvas',
                highImpact,
              }
            : null,
          countdownTotalMs: 1200,
          countdownRemainingMs: 1200,
          countdownStartedAt: 2000,
          softPaused: false,
          softPauseReason: null,
          heldClientStepsCount: 0,
          interruptNotice: null,
          approvalBlockedNotice: null,
          error: null,
          providerId: 'sensevoice-local',
          ttsActive: false,
        };
        return renderToStaticMarkup(
          React.createElement(InlineVoiceBar, {
            snapshot: snap,
            locale: opts.locale,
            boundSessionTitle: '队列对比研究｜敏感性分析',
            canvasTargets: [
              { nodeId: 'n-outlier', title: '异常检测：离群值分支' },
              { nodeId: 'n-baseline', title: '基线：样本特征汇总' },
            ],
            onToggleListening: () => {},
            onCancelCountdown: () => {},
            onSendNow: () => {},
            onToggleSubmitMode: () => {},
            onOverrideTargetNode: () => {},
            onOverrideToCreateThought: () => {},
            onOverrideToCreateNote: () => {},
            onDismissNotices: () => {},
          }),
        );
      }

      export function renderFastDecisionEngineCard(locale: 'zh' | 'en') {
        resetWorkbenchStore({ locale });
        try {
          return renderToStaticMarkup(
            React.createElement(FastDecisionEngineSettingsCard, {
              modelCatalog: { models: [], defaultModel: null, loading: false, error: null } as never,
              resolvedHostDefault: { id: 'deepseek/deepseek-chat', label: 'DeepSeek Chat', provider: 'deepseek', reasoningEfforts: [] } as never,
              modelsLoading: false,
              locale,
            }),
          );
        } finally {
          resetWorkbenchStore();
        }
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('InlineVoiceBar renders bilingual live captions, 1.2s countdown actions, soft-pause, no-rollback interrupt notice, approval block, and macOS mic recovery', async () => {
  const ui = await harnessPromise;

  const zhCountdown = ui.renderBar({
    locale: 'zh',
    phase: 'countdown_pending',
    countdownText: '对比两组置信区间',
    interruptNotice: true,
  });
  assert.match(zhCountdown, /data-inline-voice-bar=""/);
  assert.match(zhCountdown, /data-voice-countdown-bar=""/);
  assert.match(zhCountdown, /对比两组置信区间/);
  assert.match(zhCountdown, /data-voice-send-now=""/);
  assert.match(zhCountdown, /data-voice-cancel-countdown=""/);
  assert.match(zhCountdown, /data-voice-interrupt-notice=""/);
  assert.match(zhCountdown, /无法自动回滚/);

  const zhBlocked = ui.renderBar({
    locale: 'zh',
    phase: 'listening_partial',
    partialText: '帮我继续',
    softPaused: true,
    approvalBlocked: { count: 1, includesCuaAppAccess: true },
    micDenied: true,
  });
  assert.match(zhBlocked, /data-voice-partial-caption=""/);
  assert.match(zhBlocked, /data-voice-soft-pause=""/);
  assert.match(zhBlocked, /data-voice-approval-blocked=""/);
  assert.match(zhBlocked, /运行时宿主审批/);
  assert.match(zhBlocked, /data-voice-mic-denied=""/);
  assert.match(zhBlocked, /data-voice-open-mic-settings=""/);

  const enHtml = ui.renderBar({
    locale: 'en',
    phase: 'countdown_pending',
    countdownText: 'Compare group means',
    approvalBlocked: { count: 1, includesCuaAppAccess: false },
    micDenied: true,
  });
  assert.match(enHtml, /Send now/);
  assert.match(enHtml, /Keep as draft/);
  assert.match(enHtml, /Runtime Host Approval/);
  assert.match(enHtml, /Open System Settings/);

  // Verify SessionChatPane wires both composer voice trigger and InlineVoiceBar cleanly
  const paneHtml = ui.renderSessionChatPaneWithVoice();
  assert.match(paneHtml, /data-session-trigger-voice=""/);
  assert.match(paneHtml, /data-inline-voice-bar=""/);
  assert.match(paneHtml, /实时流式字幕预览/);

  // Zero duplicate subtitle bars: when floating subtitle bar is visible on screen, InlineVoiceBar suppresses cleanly
  const suppressedHtml = ui.renderBar({
    locale: 'zh',
    phase: 'listening_partial',
    partialText: '失焦悬浮中',
    suppressedByFloatingBar: true,
  });
  assert.equal(suppressedHtml, '');
});

test('Slice 5: InlineVoiceBar Canvas Mode renders semantic title, high-impact warning badge, routing indicator, quick target/action overrides, and FastDecisionEngineSettingsCard covers canvas voice routing', async () => {
  const ui = await harnessPromise;

  const canvasHighImpactZh = ui.renderCanvasVoiceBar({ locale: 'zh', phase: 'countdown_pending', highImpact: true });
  assert.match(canvasHighImpactZh, /data-voice-bound-canvas=""/);
  assert.match(canvasHighImpactZh, /队列对比研究｜敏感性分析/);
  assert.match(canvasHighImpactZh, /is-high-impact/);
  assert.match(canvasHighImpactZh, /data-voice-high-impact-badge=""/);
  assert.match(canvasHighImpactZh, /高影响动作/);
  assert.match(canvasHighImpactZh, /data-voice-countdown-target=""/);
  assert.match(canvasHighImpactZh, /异常检测：离群值分支/);
  assert.match(canvasHighImpactZh, /data-voice-countdown-action=""/);
  assert.match(canvasHighImpactZh, /删除节点/);
  assert.match(canvasHighImpactZh, /data-voice-override-target=""/);
  assert.match(canvasHighImpactZh, /data-voice-override-create-thought=""/);
  assert.match(canvasHighImpactZh, /data-voice-override-create-note=""/);

  const canvasRoutingEn = ui.renderCanvasVoiceBar({ locale: 'en', phase: 'routing' });
  assert.match(canvasRoutingEn, /data-voice-routing-indicator=""/);
  assert.match(canvasRoutingEn, /Canvas Voice|Fast Decision Engine|Routing canvas/i);

  const settingsZh = ui.renderFastDecisionEngineCard('zh');
  assert.match(settingsZh, /画布语音意图路由/);
  const settingsEn = ui.renderFastDecisionEngineCard('en');
  assert.match(settingsEn, /Canvas Voice Intent Routing/);
});
