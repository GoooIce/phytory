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
    composerToggleHtml: string;
    composerAutoArmedPreviewHtml: string;
  };
  renderCanvasDraftRedaction: () => {
    canvasToggleHtml: string;
    canvasPreviewHtml: string;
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
      import { SessionChatPane } from '../session/SessionChatPane.tsx';
      import { ResearchCanvasDraftInput } from '../canvas/ResearchCanvasDraftInput.tsx';
      import { decodeGraph } from './model.ts';
      import { prepareCanvasDraft } from './canvas-drafts.ts';
      import { setPendingQuickTaskForDraft, clearPendingQuickTaskForDraft } from './domain-mode-mounting.ts';
      import { clearDomainExtensions, registerDomainExtension } from './domain-extensions.ts';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { emptyHistory } from './history.ts';
      import { useSessionStageStore } from './session-stage-store.ts';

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

          return { composerToggleHtml, composerAutoArmedPreviewHtml };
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
  const { composerToggleHtml, composerAutoArmedPreviewHtml } = renderSessionChatPaneRedaction();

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
