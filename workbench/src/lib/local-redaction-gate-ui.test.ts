import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  addPendingRedactionExtraTerm,
  createPendingLocalRedactionState,
  removePendingRedactionExtraTerm,
} from '../components/useLocalRedactionGate.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

interface LocalRedactionUiHarness {
  renderPreviewModal: () => {
    sessionOpenHtml: string;
    canvasClosedHtml: string;
    audienceExportDefaultHtml: string;
  };
  renderSessionChatPaneRedaction: () => {
    composerToggleHtml: string;
    composerAutoArmedPreviewHtml: string;
    retryRecoveredHtml: string;
    recoveredFromQuickTaskFailure: {
      draft: string;
      manualRedactionGate: boolean;
      pendingQuickTaskId: string | null;
    };
    retryDecisionUnchanged: {
      redactionRequired: boolean;
      triggeredByQuickTask: boolean;
      activeQuickTaskId: string | null;
    };
    retryDecisionEdited: {
      redactionRequired: boolean;
      triggeredByQuickTask: boolean;
      activeQuickTaskId: string | null;
    };
    recoveredNonRedactedFailure: {
      draft: string;
      manualRedactionGate: boolean;
      pendingQuickTaskId: string | null;
    };
  };
  renderCanvasDraftRedaction: () => {
    canvasToggleHtml: string;
    canvasPreviewHtml: string;
  };
  renderAudienceExportSurface: () => {
    standaloneFocusedHtml: string;
    focusedDefaultHtml: string;
    focusedOptInHtml: string;
    presentationBarHtml: string;
    defaultBrief: {
      policy: { includeRedactedMedia: boolean; includeRawUnredactedMedia: false };
      includedRedactedPaths: string[];
      excludedRawPaths: string[];
      excludedRedactedPaths: string[];
      markdown: string;
    };
    optInBrief: {
      policy: { includeRedactedMedia: boolean; includeRawUnredactedMedia: false };
      includedRedactedPaths: string[];
      excludedRawPaths: string[];
      excludedRedactedPaths: string[];
      markdown: string;
    };
  };
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = (async () => {
  const harness = await loadTsxHarness<LocalRedactionUiHarness>({
    resolveDir,
    sourcefile: 'local-redaction-gate-ui-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { evaluateLocalRedactionGate } from '../../../packages/workbench-protocols/src/local-redaction-gate.mjs';
      import {
        AudienceExportMediaOptIn,
        LocalRedactionGatePreview,
      } from '../components/LocalRedactionGatePreview.tsx';
      import { SessionChatPane, recoverSessionComposerAfterTurnError, resolveSessionSendRedactionRequirement } from '../session/SessionChatPane.tsx';
      import { ReportFocusedView } from '../session/ReportFocusedView.tsx';
      import { WorkspaceReportStage } from '../session/WorkspaceReportStage.tsx';
      import { buildAudienceExportBrief } from '../session/audience-export.ts';
      import { ResearchCanvasDraftInput } from '../canvas/ResearchCanvasDraftInput.tsx';
      import { decodeGraph } from './model.ts';
      import { prepareCanvasDraft } from './canvas-drafts.ts';
      import { setPendingQuickTaskForDraft, clearPendingQuickTaskForDraft } from './domain-mode-mounting.ts';
      import { clearDomainExtensions, registerDomainExtension } from './domain-extensions.ts';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { emptyHistory } from './history.ts';
      import { useSessionStageStore } from './session-stage-store.ts';
      import { workbenchPanelCoordinator } from './workbench-panel-coordinator.ts';

      export function renderSessionChatPaneRedaction() {
        clearDomainExtensions();
        useSessionStageStore.getState().reset();
        registerDomainExtension({
          id: 'neutral-redact-pack',
          name: '中性脱敏测试包',
          domainMode: {
            presetId: 'neutral-redact-mode',
            name: '中性脱敏模式',
            description: '脱敏门禁测试模式',
            basePreset: 'standard',
            skillMounting: 'dynamic',
          },
          quickTasks: [
            {
              id: 'qt-redacted-brief',
              group: 'diagnostics',
              groupLabel: '诊断核查',
              title: '脱敏摘要核查',
              displayPrompt: '请整理脱敏记录',
              inputMode: 'data',
              redactionGate: true,
            },
          ],
        });
        const wbPatch = {
          ready: true,
          source: 'project',
          readOnly: false,
          route: 'session',
          locale: 'zh',
          projectId: 'proj-redact',
          projectName: '脱敏测试画布',
          agentPreset: 'neutral-redact-mode',
          history: emptyHistory(),
        };
        resetWorkbenchStore(wbPatch);
        const init = useWorkbench.getInitialState();
        const prev = {};
        const current = useWorkbench.getState();
        for (const k of Object.keys(wbPatch)) {
          prev[k] = init[k];
          init[k] = current[k];
        }
        try {
          const composerToggleHtml = renderToStaticMarkup(
            React.createElement(SessionChatPane, {
              workspaceId: 'ws-redact',
              sessionId: null,
              locale: 'zh',
              onSelectSession: () => {},
              onSendTurnToCanvas: () => {},
              initialDraft: '姓名：张明 手机号：13812345678 @scans/raw.png',
              initialRedactionGateEnabled: true,
            }),
          );

          const composerAutoArmedPreviewHtml = renderToStaticMarkup(
            React.createElement(SessionChatPane, {
              workspaceId: 'ws-redact',
              sessionId: null,
              locale: 'zh',
              onSelectSession: () => {},
              onSendTurnToCanvas: () => {},
              initialDraft: '请整理脱敏记录：姓名：张明 手机号：13812345678 @scans/raw.png',
              initialQuickTaskId: 'qt-redacted-brief',
              initialPendingRedactionOpen: true,
            }),
          );

          const quickTasks = [
            {
              id: 'qt-redacted-brief',
              group: 'diagnostics',
              groupLabel: '诊断核查',
              title: '脱敏摘要核查',
              displayPrompt: '请整理脱敏记录',
              inputMode: 'data' as const,
              redactionGate: true,
            },
          ];
          const rawRetryDraft = '请整理脱敏记录：姓名：张明 手机号：13812345678 @scans/raw.png';
          const recoveredFromQuickTaskFailure = recoverSessionComposerAfterTurnError({
            currentDraft: '',
            restoreDraftOnError: rawRetryDraft,
            currentPendingQuickTaskId: null,
            activeQuickTaskId: 'qt-redacted-brief',
            currentManualRedactionGate: false,
            redactionGateRequired: true,
          });
          const retryDecisionUnchanged = resolveSessionSendRedactionRequirement({
            manualRedactionGate: recoveredFromQuickTaskFailure.manualRedactionGate,
            pendingQuickTaskId: recoveredFromQuickTaskFailure.pendingQuickTaskId,
            trimmedDraft: recoveredFromQuickTaskFailure.draft.trim(),
            effectiveAgentPreset: 'neutral-redact-mode',
            activeQuickTasks: quickTasks,
          });
          const retryDecisionEdited = resolveSessionSendRedactionRequirement({
            manualRedactionGate: recoveredFromQuickTaskFailure.manualRedactionGate,
            pendingQuickTaskId: recoveredFromQuickTaskFailure.pendingQuickTaskId,
            trimmedDraft: '改为自由追问：姓名：张明 手机号：13812345678 @scans/raw.png',
            effectiveAgentPreset: 'neutral-redact-mode',
            activeQuickTasks: quickTasks,
          });
          const recoveredNonRedactedFailure = recoverSessionComposerAfterTurnError({
            currentDraft: '',
            restoreDraftOnError: '普通追问内容',
            currentPendingQuickTaskId: null,
            activeQuickTaskId: null,
            currentManualRedactionGate: false,
            redactionGateRequired: false,
          });
          const retryRecoveredHtml = renderToStaticMarkup(
            React.createElement(SessionChatPane, {
              workspaceId: 'ws-redact',
              sessionId: null,
              locale: 'zh',
              onSelectSession: () => {},
              onSendTurnToCanvas: () => {},
              initialDraft: recoveredFromQuickTaskFailure.draft,
              initialRedactionGateEnabled: recoveredFromQuickTaskFailure.manualRedactionGate,
              initialQuickTaskId: recoveredFromQuickTaskFailure.pendingQuickTaskId,
            }),
          );

          return {
            composerToggleHtml,
            composerAutoArmedPreviewHtml,
            retryRecoveredHtml,
            recoveredFromQuickTaskFailure,
            retryDecisionUnchanged,
            retryDecisionEdited,
            recoveredNonRedactedFailure,
          };
        } finally {
          Object.assign(init, prev);
          clearDomainExtensions();
        }
      }

      export function renderCanvasDraftRedaction() {
        clearDomainExtensions();
        registerDomainExtension({
          id: 'neutral-canvas-ui-pack',
          name: '画布脱敏测试包',
          domainMode: {
            presetId: 'neutral-canvas-ui-mode',
            name: '画布脱敏模式',
            description: '画布脱敏 UI 测试',
            basePreset: 'standard',
            skillMounting: 'dynamic',
          },
          quickTasks: [
            {
              id: 'qt-canvas-redacted',
              group: 'diagnostics',
              groupLabel: '诊断核查',
              title: '画布脱敏整理',
              displayPrompt: '请整理脱敏记录',
              inputMode: 'data',
              redactionGate: true,
            },
          ],
        });

        const baseGraph = decodeGraph({
          nodes: [
            {
              id: 'wired-img-1',
              data: {
                kind: 'file',
                question: 'wired-01.png',
                sourceOrigin: 'workspace-ref',
                workspacePath: 'scans/wired-01.png',
                workspacePathStatus: 'matched',
                materialPreview: { kind: 'image', title: 'wired-01.png', size: 2048 },
              },
            },
          ],
          edges: [],
        });
        const draftText = '请整理脱敏记录：姓名：张明 手机号：13812345678 @scans/inline.jpg';
        const draft = prepareCanvasDraft({
          projectId: 'proj-canvas-ui',
          requestId: 'draft-node-1',
          intent: 'branch',
          sourceNodeIds: ['wired-img-1'],
          contextPassMode: 'output-citation',
          nodes: baseGraph.nodes,
          edges: baseGraph.edges,
          now: '2026-12-07T02:00:00Z',
          composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
          branchQuestionText: draftText,
          workspaceId: 'ws-canvas-ui',
        });
        const fullGraph = decodeGraph({
          nodes: [
            ...baseGraph.nodes,
            {
              id: 'draft-node-1',
              data: {
                kind: 'thought',
                question: draftText,
                dshPreset: 'neutral-canvas-ui-mode',
                questionDraft: draft,
              },
            },
          ],
          edges: [
            { id: 'e-wired-img', source: 'wired-img-1', target: 'draft-node-1', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
          ],
        });
        const wbPatch = {
          ready: true,
          source: 'project',
          readOnly: false,
          route: 'canvas',
          locale: 'zh',
          projectId: 'proj-canvas-ui',
          projectName: '画布脱敏 UI',
          phytoryWorkspaceId: 'ws-canvas-ui',
          agentPreset: 'neutral-canvas-ui-mode',
          nodes: fullGraph.nodes,
          edges: fullGraph.edges,
          history: emptyHistory(),
        };
        resetWorkbenchStore(wbPatch);
        const init = useWorkbench.getInitialState();
        const prev = {};
        const current = useWorkbench.getState();
        for (const k of Object.keys(wbPatch)) {
          prev[k] = init[k];
          init[k] = current[k];
        }
        try {
          clearPendingQuickTaskForDraft('draft-node-1');
          const canvasToggleHtml = renderToStaticMarkup(
            React.createElement(ResearchCanvasDraftInput, {
              nodeId: 'draft-node-1',
              initialRedactionGateEnabled: true,
            }),
          );

          setPendingQuickTaskForDraft('draft-node-1', 'qt-canvas-redacted');
          const canvasPreviewHtml = renderToStaticMarkup(
            React.createElement(ResearchCanvasDraftInput, {
              nodeId: 'draft-node-1',
              initialPendingRedactionOpen: true,
            }),
          );

          return { canvasToggleHtml, canvasPreviewHtml };
        } finally {
          clearPendingQuickTaskForDraft('draft-node-1');
          Object.assign(init, prev);
          clearDomainExtensions();
        }
      }

      export function renderPreviewModal() {
        const evaluation = evaluateLocalRedactionGate({
          text: '机构：北辰实验中心\\n姓名：张明，手机号：13812345678，证件号：ID99221100\\n请查看 @scans/raw-01.png 与内部代号Omega。',
          wiredSources: [
            {
              nodeId: 'img-1',
              title: 'slice-02.jpg',
              workspacePath: 'scans/slice-02.jpg',
              materialKind: 'image',
            },
          ],
          extraTerms: ['内部代号Omega'],
        });

        const sessionOpenHtml = renderToStaticMarkup(
          React.createElement(LocalRedactionGatePreview, {
            open: true,
            scope: 'session',
            locale: 'zh',
            evaluation,
            extraTerms: ['内部代号Omega'],
            triggeredByQuickTask: true,
            quickTaskTitle: '脱敏摘要核查',
            onAddExtraTerm: () => {},
            onRemoveExtraTerm: () => {},
            onCancel: () => {},
            onConfirm: () => {},
          }),
        );

        const canvasClosedHtml = renderToStaticMarkup(
          React.createElement(LocalRedactionGatePreview, {
            open: false,
            scope: 'canvas',
            locale: 'zh',
            evaluation: null,
            extraTerms: [],
            onAddExtraTerm: () => {},
            onRemoveExtraTerm: () => {},
            onCancel: () => {},
            onConfirm: () => {},
          }),
        );

        const audienceExportDefaultHtml = renderToStaticMarkup(
          React.createElement(AudienceExportMediaOptIn, {
            locale: 'zh',
            includeRedactedMedia: false,
            onChange: () => {},
          }),
        );

        return { sessionOpenHtml, canvasClosedHtml, audienceExportDefaultHtml };
      }

      export function renderAudienceExportSurface() {
        const sampleCard = {
          id: 'smoke-stage-panel',
          kind: 'preset' as const,
          title: '受众汇报面板',
          subtitle: '机构：北辰实验中心 · 姓名：张明',
          badge: '面板',
          source: 'domain_pack' as const,
          packId: 'smoke-fixture-pack',
          span: 'wide' as const,
          status: 'ready' as const,
          pinned: false,
          stale: false,
          fingerprint: 'fp-audience-1',
          blocks: [
            {
              id: 'b-summary',
              kind: 'summary' as const,
              title: '关键观察',
              markdown: '受试者姓名：张明，手机号：13812345678，详见 @scans/raw-inline.png 与结构观察。',
            },
          ],
          provenance: {
            mode: 'isolated-panel',
            mediaItems: [
              { id: 'm-raw', path: 'scans/raw-unredacted.png', name: 'raw-unredacted.png', redacted: false },
              { id: 'm-unmarked', path: 'scans/unmarked.jpg', name: 'unmarked.jpg' },
              { id: 'm-redacted', path: 'scans/redacted-slice.png', name: 'redacted-slice.png', redacted: true },
            ],
          },
        };

        const defaultResult = buildAudienceExportBrief({
          card: sampleCard,
          locale: 'zh',
          workspaceId: 'ws-audience-1',
        });
        const optInResult = buildAudienceExportBrief({
          card: sampleCard,
          locale: 'zh',
          workspaceId: 'ws-audience-1',
          includeRedactedMedia: true,
        });

        const baseFocusedProps = {
          card: sampleCard,
          pinned: false,
          cited: false,
          activeFilters: {},
          updatedByAgent: false,
          selectedRows: [] as number[],
          workspaceId: 'ws-audience-1',
          locale: 'zh' as const,
          onBack: () => {},
          onTogglePin: () => {},
          onCite: () => {},
          onSendToCanvas: () => {},
          onRefresh: () => {},
          onApplyFilters: () => {},
          onToggleRow: () => {},
          onClearRows: () => {},
        };

        const standaloneFocusedHtml = renderToStaticMarkup(
          React.createElement(ReportFocusedView, {
            ...baseFocusedProps,
            onOpenAudienceExport: () => {},
          }),
        );

        useSessionStageStore.getState().reset();
        useSessionStageStore.getState().seedCards('ws-audience-1', [sampleCard]);
        useSessionStageStore.getState().focusReport('ws-audience-1', sampleCard.id);
        const stInit = useSessionStageStore.getInitialState();
        const prevByWs = stInit.byWorkspace;
        stInit.byWorkspace = useSessionStageStore.getState().byWorkspace;
        let focusedDefaultHtml = '';
        let focusedOptInHtml = '';
        let presentationBarHtml = '';
        try {
          focusedDefaultHtml = renderToStaticMarkup(
            React.createElement(WorkspaceReportStage, {
              workspaceId: 'ws-audience-1',
              locale: 'zh',
              initialAudienceExportOpen: true,
              onSendReportToCanvas: () => {},
              onEnterCanvasMode: () => {},
              onBindWorkspace: () => {},
            }),
          );
          focusedOptInHtml = renderToStaticMarkup(
            React.createElement(WorkspaceReportStage, {
              workspaceId: 'ws-audience-1',
              locale: 'zh',
              initialAudienceExportOpen: true,
              initialIncludeRedactedMedia: true,
              onSendReportToCanvas: () => {},
              onEnterCanvasMode: () => {},
              onBindWorkspace: () => {},
            }),
          );
          workbenchPanelCoordinator.enterStagePresentation('ws-audience-1');
          stInit.byWorkspace = useSessionStageStore.getState().byWorkspace;
          presentationBarHtml = renderToStaticMarkup(
            React.createElement(WorkspaceReportStage, {
              workspaceId: 'ws-audience-1',
              locale: 'zh',
              onSendReportToCanvas: () => {},
              onEnterCanvasMode: () => {},
              onBindWorkspace: () => {},
            }),
          );
        } finally {
          workbenchPanelCoordinator.exitPresentation();
          stInit.byWorkspace = prevByWs;
          useSessionStageStore.getState().reset();
        }

        return {
          standaloneFocusedHtml,
          focusedDefaultHtml,
          focusedOptInHtml,
          presentationBarHtml,
          defaultBrief: {
            policy: defaultResult.policy,
            includedRedactedPaths: defaultResult.includedRedactedMedia.map((i) => i.path ?? ''),
            excludedRawPaths: defaultResult.excludedRawMedia.map((i) => i.path ?? ''),
            excludedRedactedPaths: defaultResult.excludedRedactedMedia.map((i) => i.path ?? ''),
            markdown: defaultResult.markdown,
          },
          optInBrief: {
            policy: optInResult.policy,
            includedRedactedPaths: optInResult.includedRedactedMedia.map((i) => i.path ?? ''),
            excludedRawPaths: optInResult.excludedRawMedia.map((i) => i.path ?? ''),
            excludedRedactedPaths: optInResult.excludedRedactedMedia.map((i) => i.path ?? ''),
            markdown: optInResult.markdown,
          },
        };
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('LocalRedactionGatePreview renders accessible native <dialog> with masked counts, blocked media notice, extra terms, and exact redacted payload', async () => {
  const { renderPreviewModal } = await harnessPromise;
  const { sessionOpenHtml, canvasClosedHtml, audienceExportDefaultHtml } = renderPreviewModal();

  // Native <dialog> semantics: no redundant role="dialog" or aria-modal, has aria-labelledby -> <h1>
  assert.match(sessionOpenHtml, /<dialog[^>]*class="wb-redaction-dialog\b/);
  assert.doesNotMatch(sessionOpenHtml, /role="dialog"/);
  assert.doesNotMatch(sessionOpenHtml, /aria-modal=/);
  assert.match(sessionOpenHtml, /aria-labelledby="[^"]+"/);
  assert.match(sessionOpenHtml, /<h1[^>]*>本地前置脱敏门禁/);

  // Quick-task trigger notice, category badges, blocked media warning, extra term chip, and buttons
  assert.match(sessionOpenHtml, /领域快捷任务/);
  assert.match(sessionOpenHtml, /data-redaction-matches=""/);
  assert.match(sessionOpenHtml, /data-redaction-category="person-name"/);
  assert.match(sessionOpenHtml, /data-redaction-category="phone"/);
  assert.match(sessionOpenHtml, /data-redaction-blocked-media=""/);
  assert.match(sessionOpenHtml, /仅本机展示、绝不入模/);
  assert.match(sessionOpenHtml, /原始附件已拦截（0 项入模）/);
  assert.doesNotMatch(sessionOpenHtml, /attachments:\s*\[\]|attachments\s*=\s*\[\]/);
  assert.match(sessionOpenHtml, /scans\/raw-01\.png/);
  assert.match(sessionOpenHtml, /scans\/slice-02\.jpg/);
  assert.match(sessionOpenHtml, /data-redaction-extra-term="内部代号Omega"/);
  assert.match(sessionOpenHtml, /data-redaction-payload-preview=""/);
  assert.match(sessionOpenHtml, /\[LOCAL_MEDIA_OMITTED:png\]/);
  assert.match(sessionOpenHtml, /data-redaction-cancel=""/);
  assert.match(sessionOpenHtml, /取消并返回编辑/);
  assert.match(sessionOpenHtml, /data-redaction-confirm=""/);
  assert.match(sessionOpenHtml, /确认脱敏载荷并发送/);

  // Zero leaked raw PII inside the rendered preview payload
  const payloadMatch = /<pre[^>]*data-redaction-payload-preview=""[^>]*>([\s\S]*?)<\/pre>/.exec(sessionOpenHtml);
  assert.ok(payloadMatch, 'expected <pre data-redaction-payload-preview=""> in rendered dialog');
  const payloadText = payloadMatch[1];
  assert.doesNotMatch(payloadText, /张明|13812345678|ID99221100|北辰实验中心|内部代号Omega|@scans\/raw-01\.png/);

  // Closed dialog renders empty shell without leaking preview content
  assert.match(canvasClosedHtml, /<dialog[^>]*data-redaction-gate-dialog="canvas"/);
  assert.doesNotMatch(canvasClosedHtml, /data-redaction-payload-preview/);

  // Audience export opt-in defaults to unchecked (includeRedactedMedia: false)
  assert.match(audienceExportDefaultHtml, /data-audience-export-redacted-media=""/);
  assert.doesNotMatch(audienceExportDefaultHtml, /checked=""/);
  assert.match(audienceExportDefaultHtml, /原始未脱敏/);
});

test('SessionChatPane exposes explicit pre-redaction toggle and opens LocalRedactionGatePreview for redactionGate:true quick tasks', async () => {
  const { renderSessionChatPaneRedaction } = await harnessPromise;
  const {
    composerToggleHtml,
    composerAutoArmedPreviewHtml,
    retryRecoveredHtml,
    recoveredFromQuickTaskFailure,
    retryDecisionUnchanged,
    retryDecisionEdited,
    recoveredNonRedactedFailure,
  } = renderSessionChatPaneRedaction();

  assert.match(composerToggleHtml, /data-session-redaction-toggle=""/);
  assert.match(composerToggleHtml, /前置脱敏/);
  assert.match(composerToggleHtml, /aria-pressed="true"/);

  assert.match(composerAutoArmedPreviewHtml, /data-redaction-auto-armed="true"/);
  assert.match(composerAutoArmedPreviewHtml, /data-redaction-gate-dialog="session"/);
  assert.match(composerAutoArmedPreviewHtml, /data-redaction-gate-open="true"/);
  assert.match(composerAutoArmedPreviewHtml, /\[LOCAL_MEDIA_OMITTED:png\]/);
  const payloadMatch = /<pre[^>]*data-redaction-payload-preview=""[^>]*>([\s\S]*?)<\/pre>/.exec(composerAutoArmedPreviewHtml);
  assert.ok(payloadMatch, 'expected open redaction payload preview in SessionChatPane');
  assert.doesNotMatch(payloadMatch[1], /张明|13812345678|@scans\/raw\.png/);

  // Finding 3 regression: failed redaction-gated turn restores raw draft with gate re-armed & quickTaskId preserved
  assert.equal(recoveredFromQuickTaskFailure.manualRedactionGate, true);
  assert.equal(recoveredFromQuickTaskFailure.pendingQuickTaskId, 'qt-redacted-brief');
  assert.match(recoveredFromQuickTaskFailure.draft, /张明/);
  assert.equal(retryDecisionUnchanged.redactionRequired, true);
  assert.equal(retryDecisionUnchanged.activeQuickTaskId, 'qt-redacted-brief');
  assert.equal(retryDecisionEdited.redactionRequired, true, 'Even if restored raw draft is edited so quick task no longer matches, armed gate must still require redaction preview');
  assert.equal(recoveredNonRedactedFailure.manualRedactionGate, false);
  assert.match(retryRecoveredHtml, /data-session-redaction-toggle=""/);
  assert.match(retryRecoveredHtml, /aria-pressed="true"/);
});

test('ResearchCanvasDraftInput exposes pre-redaction toggle and opens LocalRedactionGatePreview listing both inline and wired raw media', async () => {
  const { renderCanvasDraftRedaction } = await harnessPromise;
  const { canvasToggleHtml, canvasPreviewHtml } = renderCanvasDraftRedaction();

  assert.match(canvasToggleHtml, /data-draft-redaction-toggle="draft-node-1"/);
  assert.match(canvasToggleHtml, /前置脱敏/);
  assert.match(canvasToggleHtml, /aria-pressed="true"/);

  assert.match(canvasPreviewHtml, /data-redaction-auto-armed="true"/);
  assert.match(canvasPreviewHtml, /data-redaction-gate-dialog="canvas"/);
  assert.match(canvasPreviewHtml, /data-redaction-gate-open="true"/);
  assert.match(canvasPreviewHtml, /scans\/inline\.jpg/);
  assert.match(canvasPreviewHtml, /scans\/wired-01\.png/);
  const payloadMatch = /<pre[^>]*data-redaction-payload-preview=""[^>]*>([\s\S]*?)<\/pre>/.exec(canvasPreviewHtml);
  assert.ok(payloadMatch, 'expected open redaction payload preview in ResearchCanvasDraftInput');
  assert.doesNotMatch(payloadMatch[1], /张明|13812345678|@scans\/inline\.jpg/);
  assert.match(payloadMatch[1], /\[LOCAL_MEDIA_OMITTED:jpg\]/);
});

test('Finding 5: ReportFocusedView and WorkspaceReportStage Presentation Mode wire AudienceExportMediaOptIn defaulting includeRedactedMedia to false and unconditionally excluding raw unredacted media', async () => {
  const { renderAudienceExportSurface } = await harnessPromise;
  const {
    standaloneFocusedHtml,
    focusedDefaultHtml,
    focusedOptInHtml,
    presentationBarHtml,
    defaultBrief,
    optInBrief,
  } = renderAudienceExportSurface();

  // Default policy & filtering
  assert.equal(defaultBrief.policy.includeRedactedMedia, false);
  assert.equal(defaultBrief.policy.includeRawUnredactedMedia, false);
  assert.deepEqual(defaultBrief.includedRedactedPaths, []);
  assert.deepEqual(defaultBrief.excludedRawPaths, ['scans/raw-unredacted.png', 'scans/unmarked.jpg']);
  assert.deepEqual(defaultBrief.excludedRedactedPaths, ['scans/redacted-slice.png']);
  assert.doesNotMatch(defaultBrief.markdown, /张明|13812345678|北辰实验中心/);
  assert.doesNotMatch(defaultBrief.markdown, /scans\/raw-unredacted\.png|scans\/unmarked\.jpg|scans\/redacted-slice\.png|scans\/raw-inline\.png/);

  // Explicit opt-in includes ONLY explicitly redacted 2D media, NEVER raw unredacted media
  assert.equal(optInBrief.policy.includeRedactedMedia, true);
  assert.equal(optInBrief.policy.includeRawUnredactedMedia, false);
  assert.deepEqual(optInBrief.includedRedactedPaths, ['scans/redacted-slice.png']);
  assert.deepEqual(optInBrief.excludedRawPaths, ['scans/raw-unredacted.png', 'scans/unmarked.jpg']);
  assert.deepEqual(optInBrief.excludedRedactedPaths, []);
  assert.match(optInBrief.markdown, /scans\/redacted-slice\.png/);
  assert.doesNotMatch(optInBrief.markdown, /scans\/raw-unredacted\.png|scans\/unmarked\.jpg/);

  // ReportFocusedView delegates export to WorkspaceReportStage's single AudienceExportDialog (#F6)
  assert.match(standaloneFocusedHtml, /data-report-focused-audience-export=""/);
  assert.doesNotMatch(standaloneFocusedHtml, /data-audience-export-dialog=""/, 'ReportFocusedView must not mount a duplicate AudienceExportDialog');

  // Real WorkspaceReportStage + ReportFocusedView production UI: single dialog unchecked, raw media excluded
  assert.match(focusedDefaultHtml, /data-report-focused-audience-export=""/);
  assert.equal((focusedDefaultHtml.match(/data-audience-export-dialog=""/g) ?? []).length, 1);
  assert.match(focusedDefaultHtml, /data-include-redacted-media="false"/);
  assert.match(focusedDefaultHtml, /data-audience-export-redacted-media=""/);
  assert.doesNotMatch(focusedDefaultHtml, /data-audience-export-media-checkbox=""[^>]*checked/);
  const defaultPreview = /<pre[^>]*data-audience-export-preview=""[^>]*>([\s\S]*?)<\/pre>/.exec(focusedDefaultHtml);
  assert.ok(defaultPreview, 'expected audience export preview in ReportFocusedView');
  assert.doesNotMatch(defaultPreview[1], /scans\/raw-unredacted\.png|scans\/redacted-slice\.png|张明|13812345678/);

  // Real ReportFocusedView production UI: explicit opt-in checks box & includes only redacted media
  assert.match(focusedOptInHtml, /data-include-redacted-media="true"/);
  const optInPreview = /<pre[^>]*data-audience-export-preview=""[^>]*>([\s\S]*?)<\/pre>/.exec(focusedOptInHtml);
  assert.ok(optInPreview, 'expected opt-in audience export preview in ReportFocusedView');
  assert.match(optInPreview[1], /scans\/redacted-slice\.png/);
  assert.doesNotMatch(optInPreview[1], /scans\/raw-unredacted\.png|scans\/unmarked\.jpg/);

  // Real WorkspaceReportStage Presentation Mode bar exposes audience export action
  assert.match(presentationBarHtml, /data-stage-presentation-export=""/);
});

test('Finding 8: shared useLocalRedactionGate pure helpers add, dedupe, re-evaluate, and remove custom terms deterministically', () => {
  const initial = createPendingLocalRedactionState({
    sourceText: '实验组内部代号Beta 与内部代号beta 在 302 室记录完成。',
    workspacePath: '/tmp/ws-case',
    triggeredByQuickTask: false,
    quickTaskTitle: null,
    meta: { scope: 'shared' },
  });
  assert.equal(initial.extraTerms.length, 0);
  assert.match(initial.evaluation.redactedText, /内部代号Beta/);

  const added = addPendingRedactionExtraTerm(initial, '  内部代号Beta  ');
  assert.ok(added);
  assert.deepEqual(added.extraTerms, ['内部代号Beta']);
  assert.doesNotMatch(added.evaluation.redactedText, /内部代号Beta|内部代号beta/);
  assert.match(added.evaluation.redactedText, /\[REDACTED_TERM\]/);

  // Case-insensitive duplicate is ignored cleanly
  const deduped = addPendingRedactionExtraTerm(added, '内部代号beta');
  assert.ok(deduped);
  assert.deepEqual(deduped.extraTerms, ['内部代号Beta']);

  // Removing restores original text for that term
  const removed = removePendingRedactionExtraTerm(deduped, '内部代号Beta');
  assert.ok(removed);
  assert.deepEqual(removed.extraTerms, []);
  assert.match(removed.evaluation.redactedText, /内部代号Beta/);
});
