import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

interface LocalRedactionUiHarness {
  renderPreviewModal: () => {
    sessionOpenHtml: string;
    canvasClosedHtml: string;
    audienceExportDefaultHtml: string;
  };
  renderSessionChatPaneRedaction: () => {
    sessionPaneHtml: string;
    autoArmedToggleHtml: string;
    autoArmedPreviewHtml: string;
    retryRecoveredToggleHtml: string;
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
    canvasAutoArmedHtml: string;
    canvasQueuedLockedHtml: string;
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
      import {
        AudienceExportMediaOptIn,
        LocalRedactionGatePreview,
        LocalRedactionGateToggle,
      } from '../components/LocalRedactionGatePreview.tsx';
      import { SessionChatPane } from '../session/SessionChatPane.tsx';
      import { ReportFocusedView } from '../session/ReportFocusedView.tsx';
      import { WorkspaceReportStage } from '../session/WorkspaceReportStage.tsx';
      import { buildAudienceExportBrief } from '../session/audience-export.ts';
      import { ResearchCanvasDraftInput } from '../canvas/ResearchCanvasDraftInput.tsx';
      import { decodeGraph } from './model.ts';
      import { prepareCanvasDraft } from './canvas-drafts.ts';
      import { setPendingQuickTaskForDraft, clearPendingQuickTaskForDraft } from './domain-mode-mounting.ts';
      import { clearDomainExtensions, registerDomainExtension } from './domain-extensions.ts';
      import {
        collectCanvasWiredRedactionSources,
        confirmPendingLocalRedactionPreview,
        openPendingLocalRedactionPreview,
        prepareQueuedRedactionGate,
        recoverComposerRedactionAfterError,
        resolveComposerRedactionRequirement,
        resolveComposerRedactionToggleState,
        updatePendingLocalRedactionExtraTerms,
      } from './local-redaction-policy.ts';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { emptyHistory } from './history.ts';
      import {
        resetSessionComposerDrafts,
        setSessionComposerDraft,
      } from './session-draft-store.ts';
      import { useSessionStageStore } from './session-stage-store.ts';
      import { workbenchPanelCoordinator } from './workbench-panel-coordinator.ts';

      export function renderSessionChatPaneRedaction() {
        clearDomainExtensions();
        useSessionStageStore.getState().reset();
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
          quickTasks,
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
          // Real production store seam (no deleted test-only initialDraft or redaction props)
          setSessionComposerDraft('ws-redact', null, '姓名：张明 手机号：13812345678 @scans/raw.png');
          const sessionPaneHtml = renderToStaticMarkup(
            React.createElement(SessionChatPane, {
              workspaceId: 'ws-redact',
              sessionId: null,
              locale: 'zh',
              onSelectSession: () => {},
              onSendTurnToCanvas: () => {},
            }),
          );

          const rawRetryDraft = '请整理脱敏记录：姓名：张明 手机号：13812345678 @scans/raw.png';
          const autoToggle = resolveComposerRedactionToggleState({
            manualRedactionGate: false,
            pendingQuickTaskId: 'qt-redacted-brief',
            activeQuickTasks: quickTasks,
          });
          const autoArmedToggleHtml = renderToStaticMarkup(
            React.createElement(LocalRedactionGateToggle, {
              scope: 'session',
              locale: 'zh',
              enabled: autoToggle.enabled,
              autoArmed: autoToggle.autoArmed,
              onToggle: () => {},
            }),
          );

          const sendReq = resolveComposerRedactionRequirement({
            manualRedactionGate: false,
            pendingQuickTaskId: 'qt-redacted-brief',
            draftText: rawRetryDraft,
            activePreset: 'neutral-redact-mode',
            activeQuickTasks: quickTasks,
          });
          const pendingPreview = openPendingLocalRedactionPreview({
            sourceText: rawRetryDraft,
            workspacePath: null,
            triggeredByQuickTask: sendReq.triggeredByQuickTask,
            quickTaskTitle: sendReq.matchedQuickTask?.title ?? null,
            meta: { rawDraft: rawRetryDraft, activeQuickTaskId: sendReq.activeQuickTaskId },
          });
          const autoArmedPreviewHtml = renderToStaticMarkup(
            React.createElement(LocalRedactionGatePreview, {
              open: true,
              scope: 'session',
              locale: 'zh',
              evaluation: pendingPreview.evaluation,
              extraTerms: pendingPreview.extraTerms,
              triggeredByQuickTask: pendingPreview.triggeredByQuickTask,
              quickTaskTitle: pendingPreview.quickTaskTitle,
              onAddExtraTerm: () => {},
              onRemoveExtraTerm: () => {},
              onCancel: () => {},
              onConfirm: () => {},
            }),
          );

          const recoveredFromQuickTaskFailure = recoverComposerRedactionAfterError({
            currentDraft: '',
            restoreDraftOnError: rawRetryDraft,
            currentPendingQuickTaskId: null,
            submittedQuickTaskId: 'qt-redacted-brief',
            currentManualRedactionGate: false,
            redactionGateRequired: true,
          });
          const retryDecisionUnchanged = resolveComposerRedactionRequirement({
            manualRedactionGate: recoveredFromQuickTaskFailure.manualRedactionGate,
            pendingQuickTaskId: recoveredFromQuickTaskFailure.pendingQuickTaskId,
            draftText: recoveredFromQuickTaskFailure.draft,
            activePreset: 'neutral-redact-mode',
            activeQuickTasks: quickTasks,
          });
          const retryDecisionEdited = resolveComposerRedactionRequirement({
            manualRedactionGate: recoveredFromQuickTaskFailure.manualRedactionGate,
            pendingQuickTaskId: recoveredFromQuickTaskFailure.pendingQuickTaskId,
            draftText: '改为自由追问：姓名：张明 手机号：13812345678 @scans/raw.png',
            activePreset: 'neutral-redact-mode',
            activeQuickTasks: quickTasks,
          });
          const recoveredNonRedactedFailure = recoverComposerRedactionAfterError({
            currentDraft: '',
            restoreDraftOnError: '普通追问内容',
            currentPendingQuickTaskId: null,
            submittedQuickTaskId: null,
            currentManualRedactionGate: false,
            redactionGateRequired: false,
          });
          const recoveredToggle = resolveComposerRedactionToggleState({
            manualRedactionGate: recoveredFromQuickTaskFailure.manualRedactionGate,
            pendingQuickTaskId: recoveredFromQuickTaskFailure.pendingQuickTaskId,
            activeQuickTasks: quickTasks,
          });
          const retryRecoveredToggleHtml = renderToStaticMarkup(
            React.createElement(LocalRedactionGateToggle, {
              scope: 'session',
              locale: 'zh',
              enabled: recoveredToggle.enabled,
              autoArmed: recoveredToggle.autoArmed,
              onToggle: () => {},
            }),
          );

          return {
            sessionPaneHtml,
            autoArmedToggleHtml,
            autoArmedPreviewHtml,
            retryRecoveredToggleHtml,
            recoveredFromQuickTaskFailure,
            retryDecisionUnchanged,
            retryDecisionEdited,
            recoveredNonRedactedFailure,
          };
        } finally {
          resetSessionComposerDrafts();
          Object.assign(init, prev);
          clearDomainExtensions();
        }
      }

      export function renderCanvasDraftRedaction() {
        clearDomainExtensions();
        const quickTasks = [
          {
            id: 'qt-canvas-redacted',
            group: 'diagnostics',
            groupLabel: '诊断核查',
            title: '画布脱敏整理',
            displayPrompt: '请整理脱敏记录',
            inputMode: 'data' as const,
            redactionGate: true,
          },
        ];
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
          quickTasks,
        });

        const baseGraph = decodeGraph({
          nodes: [
            {
              id: 'parent-running',
              data: {
                kind: 'thought',
                question: '运行中的父节点',
                dshTurnState: 'running',
                dshPreset: 'neutral-canvas-ui-mode',
              },
            },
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

        const wiredSources = collectCanvasWiredRedactionSources(
          baseGraph.nodes,
          [],
          ['wired-img-1'],
          'draft-node-1',
        );
        const pendingPreview = openPendingLocalRedactionPreview({
          sourceText: draftText,
          workspacePath: null,
          wiredSources,
          triggeredByQuickTask: true,
          quickTaskTitle: '画布脱敏整理',
          meta: { forceOutputCitation: false, effectiveQuickTaskId: 'qt-canvas-redacted' },
        });
        const confirmed = confirmPendingLocalRedactionPreview(pendingPreview);
        const queuedPrepared = prepareQueuedRedactionGate({
          agentPreset: 'neutral-canvas-ui-mode',
          quickTaskId: 'qt-canvas-redacted',
          redactionGate: confirmed.gate,
          draftText: confirmed.redactedText,
          canvasContext: { nodes: baseGraph.nodes, edges: [], sourceNodeIds: ['parent-running', 'wired-img-1'], nodeId: 'draft-node-queued' },
        });
        const queuedDraftBase = prepareCanvasDraft({
          projectId: 'proj-canvas-ui',
          requestId: 'draft-node-queued',
          intent: 'branch',
          sourceNodeIds: ['parent-running', 'wired-img-1'],
          contextPassMode: 'output-citation',
          nodes: baseGraph.nodes,
          edges: baseGraph.edges,
          now: '2026-12-07T02:00:00Z',
          composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
          branchQuestionText: confirmed.redactedText,
          workspaceId: 'ws-canvas-ui',
        });
        const queuedDraft = {
          ...queuedDraftBase,
          branchSendIntent: {
            version: 1 as const,
            id: 'intent-redacted-1',
            state: 'waiting' as const,
            basis: JSON.stringify(queuedDraftBase),
            dispatchMode: 'dsh' as const,
            dshOptions: { preset: 'neutral-canvas-ui-mode', quickTaskId: 'qt-canvas-redacted' },
            redactionGate: queuedPrepared.persistedGate,
          },
        };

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
            {
              id: 'draft-node-queued',
              data: {
                kind: 'thought',
                question: confirmed.redactedText,
                dshPreset: 'neutral-canvas-ui-mode',
                questionDraft: queuedDraft,
              },
            },
          ],
          edges: [
            { id: 'e-wired-img', source: 'wired-img-1', target: 'draft-node-1', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
            { id: 'e-q-parent', source: 'parent-running', target: 'draft-node-queued', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
            { id: 'e-q-img', source: 'wired-img-1', target: 'draft-node-queued', data: { edgeRole: 'thought', contextPassMode: 'output-citation' } },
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
          // Real production store seam: selecting a redactionGate:true quick task auto-arms the toggle
          setPendingQuickTaskForDraft('draft-node-1', 'qt-canvas-redacted');
          const canvasAutoArmedHtml = renderToStaticMarkup(
            React.createElement(ResearchCanvasDraftInput, { nodeId: 'draft-node-1' }),
          );

          // Confirmed queued redaction-gated draft locks textarea while keeping cancel-queue enabled
          clearPendingQuickTaskForDraft('draft-node-queued');
          const canvasQueuedLockedHtml = renderToStaticMarkup(
            React.createElement(ResearchCanvasDraftInput, { nodeId: 'draft-node-queued' }),
          );

          const canvasPreviewHtml = renderToStaticMarkup(
            React.createElement(LocalRedactionGatePreview, {
              open: true,
              scope: 'canvas',
              locale: 'zh',
              evaluation: pendingPreview.evaluation,
              extraTerms: pendingPreview.extraTerms,
              triggeredByQuickTask: pendingPreview.triggeredByQuickTask,
              quickTaskTitle: pendingPreview.quickTaskTitle,
              onAddExtraTerm: () => {},
              onRemoveExtraTerm: () => {},
              onCancel: () => {},
              onConfirm: () => {},
            }),
          );

          return { canvasAutoArmedHtml, canvasQueuedLockedHtml, canvasPreviewHtml };
        } finally {
          clearPendingQuickTaskForDraft('draft-node-1');
          clearPendingQuickTaskForDraft('draft-node-queued');
          Object.assign(init, prev);
          clearDomainExtensions();
        }
      }

      export function renderPreviewModal() {
        const basePreview = openPendingLocalRedactionPreview({
          sourceText: '机构：北辰实验中心\\n姓名：张明，手机号：13812345678，证件号：ID99221100\\n请查看 @scans/raw-01.png 与内部代号Omega。',
          wiredSources: [
            {
              nodeId: 'img-1',
              title: 'slice-02.jpg',
              workspacePath: 'scans/slice-02.jpg',
              materialKind: 'image',
            },
          ],
          triggeredByQuickTask: true,
          quickTaskTitle: '脱敏摘要核查',
          meta: null,
        });
        const previewWithCustomTerm = updatePendingLocalRedactionExtraTerms(basePreview, {
          type: 'add',
          term: '内部代号Omega',
        })!;

        const sessionOpenHtml = renderToStaticMarkup(
          React.createElement(LocalRedactionGatePreview, {
            open: true,
            scope: 'session',
            locale: 'zh',
            evaluation: previewWithCustomTerm.evaluation,
            extraTerms: previewWithCustomTerm.extraTerms,
            triggeredByQuickTask: previewWithCustomTerm.triggeredByQuickTask,
            quickTaskTitle: previewWithCustomTerm.quickTaskTitle,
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

test('SessionChatPane mounts pre-redaction toggle and dialog shell without test-only props, while policy drives quick-task preview & error-recovery re-arming', async () => {
  const { renderSessionChatPaneRedaction } = await harnessPromise;
  const {
    sessionPaneHtml,
    autoArmedToggleHtml,
    autoArmedPreviewHtml,
    retryRecoveredToggleHtml,
    recoveredFromQuickTaskFailure,
    retryDecisionUnchanged,
    retryDecisionEdited,
    recoveredNonRedactedFailure,
  } = renderSessionChatPaneRedaction();

  // Real SessionChatPane mounts toggle & closed preview shell cleanly with zero test-only redaction props
  assert.match(sessionPaneHtml, /data-session-redaction-toggle=""/);
  assert.match(sessionPaneHtml, /前置脱敏/);
  assert.match(sessionPaneHtml, /data-redaction-gate-dialog="session"/);
  assert.match(sessionPaneHtml, /data-redaction-gate-open="false"/);

  // Policy-driven auto-armed toggle & preview dialog
  assert.match(autoArmedToggleHtml, /data-redaction-auto-armed="true"/);
  assert.match(autoArmedToggleHtml, /aria-pressed="true"/);
  assert.match(autoArmedPreviewHtml, /data-redaction-gate-dialog="session"/);
  assert.match(autoArmedPreviewHtml, /data-redaction-gate-open="true"/);
  assert.match(autoArmedPreviewHtml, /\[LOCAL_MEDIA_OMITTED:png\]/);
  const payloadMatch = /<pre[^>]*data-redaction-payload-preview=""[^>]*>([\s\S]*?)<\/pre>/.exec(autoArmedPreviewHtml);
  assert.ok(payloadMatch, 'expected open redaction payload preview in Session Mode');
  assert.doesNotMatch(payloadMatch[1], /张明|13812345678|@scans\/raw\.png/);

  // Failed redaction-gated turn restores raw draft with gate re-armed & quickTaskId preserved
  assert.equal(recoveredFromQuickTaskFailure.manualRedactionGate, true);
  assert.equal(recoveredFromQuickTaskFailure.pendingQuickTaskId, 'qt-redacted-brief');
  assert.match(recoveredFromQuickTaskFailure.draft, /张明/);
  assert.equal(retryDecisionUnchanged.redactionRequired, true);
  assert.equal(retryDecisionUnchanged.activeQuickTaskId, 'qt-redacted-brief');
  assert.equal(
    retryDecisionEdited.redactionRequired,
    true,
    'Even if restored raw draft is edited so quick task no longer matches, armed gate must still require redaction preview',
  );
  assert.equal(recoveredNonRedactedFailure.manualRedactionGate, false);
  assert.match(retryRecoveredToggleHtml, /data-session-redaction-toggle=""/);
  assert.match(retryRecoveredToggleHtml, /aria-pressed="true"/);
});

test('ResearchCanvasDraftInput auto-arms pre-redaction from quick-task store, locks confirmed queued redaction drafts, and previews wired + inline raw media', async () => {
  const { renderCanvasDraftRedaction } = await harnessPromise;
  const { canvasAutoArmedHtml, canvasQueuedLockedHtml, canvasPreviewHtml } = renderCanvasDraftRedaction();

  // Real ResearchCanvasDraftInput driven by production quick-task store (zero test-only props)
  assert.match(canvasAutoArmedHtml, /data-draft-redaction-toggle="draft-node-1"/);
  assert.match(canvasAutoArmedHtml, /前置脱敏/);
  assert.match(canvasAutoArmedHtml, /aria-pressed="true"/);
  assert.match(canvasAutoArmedHtml, /data-redaction-auto-armed="true"/);
  assert.match(canvasAutoArmedHtml, /data-redaction-gate-dialog="canvas"/);

  // Confirmed queued redaction-gated draft locks textarea while keeping cancel-queue available (CODING_STANDARDS.md)
  assert.match(canvasQueuedLockedHtml, /data-queue-redaction-locked="true"/);
  assert.match(canvasQueuedLockedHtml, /<textarea[^>]*data-research-canvas-draft-input="draft-node-queued"[^>]*disabled=""/);
  assert.match(canvasQueuedLockedHtml, /data-queue-cancel="draft-node-queued"/);
  assert.doesNotMatch(canvasQueuedLockedHtml, /<button[^>]*data-queue-cancel="draft-node-queued"[^>]*disabled=""/);

  // Preview dialog renders both inline & wired blocked raw media with zero raw PII leaked
  assert.match(canvasPreviewHtml, /data-redaction-gate-dialog="canvas"/);
  assert.match(canvasPreviewHtml, /data-redaction-gate-open="true"/);
  assert.match(canvasPreviewHtml, /scans\/inline\.jpg/);
  assert.match(canvasPreviewHtml, /scans\/wired-01\.png/);
  const payloadMatch = /<pre[^>]*data-redaction-payload-preview=""[^>]*>([\s\S]*?)<\/pre>/.exec(canvasPreviewHtml);
  assert.ok(payloadMatch, 'expected open redaction payload preview in Canvas Mode');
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
