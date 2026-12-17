import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test, { after, afterEach, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';
import { clearDomainExtensions } from './domain-extensions.ts';
import { resolveBuiltinPresetOptions } from './execution-channel.ts';
import { createProductionHostTurnPort } from './host-turn-runtime.ts';
import {
  BUILTIN_GENERAL_PRESET_IDS,
  classifyLocalPreMount,
  collectActiveStageViewsForTurn,
  isBuiltinPresetId,
  resolveFastDecisionEngineConfig,
  runDynamicSkillMountForTurn,
  sanitizeDynamicSkillMountRecord,
  sanitizeMountedSkillList,
  sanitizeMountedSkillSummary,
  type DynamicSkillMountRequest,
} from './pre-turn-routing.ts';
import { createEmptyWorkspaceStageSlice } from './session-stage/types.ts';

const originalFetch = globalThis.fetch;

beforeEach(() => {
  clearDomainExtensions();
});

afterEach(() => {
  clearDomainExtensions();
  globalThis.fetch = originalFetch;
});

test('resolveBuiltinPresetOptions exposes the 4 clean built-in presets (standard, ptc, minimal, cordis) with zero custom domain presets', () => {
  assert.deepEqual(BUILTIN_GENERAL_PRESET_IDS, ['standard', 'ptc', 'minimal', 'cordis']);
  assert.equal(isBuiltinPresetId('standard'), true);
  assert.equal(isBuiltinPresetId('ptc'), true);
  assert.equal(isBuiltinPresetId('minimal'), true);
  assert.equal(isBuiltinPresetId('cordis'), true);
  assert.equal(isBuiltinPresetId('retired-domain-mode'), false);

  const builtinOptions = resolveBuiltinPresetOptions(
    [
      { id: 'standard', name: '标准模式' },
      { id: 'retired-domain-mode', name: '退役领域模式' },
    ],
    'zh',
  );
  assert.deepEqual(builtinOptions.map((item) => item.id), ['standard', 'ptc', 'minimal', 'cordis']);
});

test('classifyLocalPreMount enforces generalized ADR-0018/0019/0034 routing precedence under built-in presets', () => {
  // 1. Explicit research-action / workspace / plugin `/skill` -> 0ms direct mounted
  for (const preset of BUILTIN_GENERAL_PRESET_IDS) {
    const explicit = classifyLocalPreMount({
      agentPreset: preset,
      prompt: '/batch-qc-audit 请核查这组样本',
      knownSkills: [
        {
          name: 'batch-qc-audit',
          description: '批次质量核查规范',
          groupLabel: '质量核查',
          source: 'project-dsh',
        },
      ],
    });
    assert.equal(explicit.immediate, true);
    assert.equal(explicit.turn.phase, 'mounted');
    assert.equal(explicit.turn.routeKind, 'explicit_slash');
    assert.equal(explicit.turn.decisionDurationMs, 0);
    assert.equal(explicit.turn.mountedSkills.length, 1);
    assert.equal(explicit.turn.mountedSkills[0]?.id, 'batch-qc-audit');
    assert.equal(explicit.turn.mountedSkills[0]?.subdomain, '质量核查');
  }

  // 2. Explicit methodology workflow `/triage` -> 0ms passthrough (`skipped`, `explicit_slash_passthrough`)
  const methodology = classifyLocalPreMount({
    agentPreset: 'standard',
    prompt: '/triage 梳理待办问题',
    knownSkills: [{ name: 'triage', description: 'Triage', role: 'methodology' }],
  });
  assert.equal(methodology.immediate, true);
  assert.equal(methodology.turn.phase, 'skipped');
  assert.equal(methodology.turn.routeKind, 'explicit_slash');
  assert.equal(methodology.turn.reasonCode, 'explicit_slash_passthrough');
  assert.equal(methodology.turn.decisionDurationMs, 0);

  // 3. Greeting / short ack -> 0ms skipped (no bar flash)
  const greeting = classifyLocalPreMount({
    agentPreset: 'standard',
    prompt: '好的，谢谢！',
  });
  assert.equal(greeting.immediate, true);
  assert.equal(greeting.turn.phase, 'skipped');
  assert.equal(greeting.turn.routeKind, 'local_skip');
  assert.equal(greeting.turn.decisionDurationMs, 0);

  // 4. Free-form substantive prompt under built-in preset -> async deciding with two_stage
  for (const preset of BUILTIN_GENERAL_PRESET_IDS) {
    const freeForm = classifyLocalPreMount({
      agentPreset: preset,
      prompt: '比较两组实验在不同温度下的方差齐性与中位数差异',
    });
    assert.equal(freeForm.immediate, false);
    assert.equal(freeForm.turn.phase, 'deciding');
    assert.equal(freeForm.turn.routeKind, 'two_stage');
  }
});

test('sanitizeMountedSkillSummary, sanitizeMountedSkillList, and sanitizeDynamicSkillMountRecord share single bounds & deduplication', () => {
  assert.equal(sanitizeMountedSkillSummary({ id: '   ' }), null);
  assert.deepEqual(
    sanitizeMountedSkillSummary({
      id: '  matrix-qc  ',
      subdomain: '  质控  ',
      source: '  workspace  ',
      summary: '  核查实验矩阵完整性  ',
      group: '  qc  ',
      titleZh: '  矩阵质控  ',
    }),
    {
      id: 'matrix-qc',
      subdomain: '质控',
      source: 'workspace',
      summary: '核查实验矩阵完整性',
      group: 'qc',
      titleZh: '矩阵质控',
    },
  );

  const list = sanitizeMountedSkillList([
    { id: 's1', subdomain: 'A', summary: '1' },
    { id: 's1', subdomain: 'duplicate', summary: 'ignored' },
    { id: 's2', subdomain: 'B', summary: '2' },
    { id: 's3', subdomain: 'C', summary: '3' },
    { id: 's4-overflow', subdomain: 'D', summary: '4' },
  ]);
  assert.deepEqual(list.map((item) => item.id), ['s1', 's2', 's3']);

  const sanitized = sanitizeDynamicSkillMountRecord({
    phase: 'mounted',
    routeKind: 'two_stage',
    decisionDurationMs: 145,
    reasonCode: 'ok',
    mountedSkills: [
      { id: 's1', subdomain: '子域 A', source: 'workspace', summary: '说明 1' },
      { id: 's2', subdomain: '子域 B', source: 'workspace', summary: '说明 2' },
      { id: 's3', subdomain: '子域 C', source: 'cordis-plugin', summary: '说明 3' },
      { id: 's4-overflow', subdomain: '子域 D', source: 'workspace', summary: '超出上限应裁掉' },
    ],
  });
  assert.ok(sanitized);
  assert.equal(sanitized.phase, 'mounted');
  assert.equal(sanitized.mountedSkills.length, 3);
  assert.equal(sanitizeDynamicSkillMountRecord({ phase: 'invalid' }), undefined);
});

test('collectActiveStageViewsForTurn unifies stage cards and markdown scraping across Canvas and Session Mode', () => {
  const slice = createEmptyWorkspaceStageSlice();
  slice.cards = [
    {
      id: 'card-cohort',
      viewId: 'cohort-overview',
      kind: 'artifact',
      title: '队列总览',
      badge: '探索视图',
      source: 'session_artifact',
      status: 'ready',
      pinned: false,
      stale: false,
      blocks: [
        {
          id: 'blk-1',
          kind: 'generative_layout',
          layout: { root: { type: 'Stack', children: [] } },
        },
      ],
      updatedAt: 1,
    } as any,
  ];

  const artifactReplyMd = [
    '已完成二维流场仿真微应用：',
    '```phytory-artifact',
    JSON.stringify({
      artifactId: 'flow-sim',
      viewId: 'artifact-flow-sim',
      title: '二维流场仿真',
      entry: 'index.html',
    }),
    '```',
  ].join('\n');

  // Canvas Mode upstream node scraping sets focusFirstMarkdownView: true when no stage card is focused
  const canvasSummary = collectActiveStageViewsForTurn({
    stageSlice: slice,
    responseMarkdowns: [artifactReplyMd],
    focusFirstMarkdownView: true,
  });
  assert.equal(canvasSummary.focusedStageViewId, 'artifact-flow-sim');
  assert.equal(canvasSummary.activeStageViews.length, 2);
  assert.equal(canvasSummary.activeStageViews[0]?.viewId, 'artifact-flow-sim');
  assert.equal(canvasSummary.activeStageViews[0]?.focused, true);

  // Session Mode respects stage focusedReportId over prior-turn markdown
  slice.focusedReportId = 'cohort-overview';
  const sessionSummary = collectActiveStageViewsForTurn({
    stageSlice: slice,
    responseMarkdowns: [artifactReplyMd],
  });
  assert.equal(sessionSummary.focusedStageViewId, 'cohort-overview');
  assert.equal(sessionSummary.activeStageViews[0]?.viewId, 'cohort-overview');
  assert.equal(sessionSummary.activeStageViews[0]?.focused, true);
});

test('runDynamicSkillMountForTurn uses single fail-open HTTP boundary when calling default fetch transport directly', async () => {
  globalThis.fetch = (async () => {
    throw new Error('ECONNREFUSED');
  }) as typeof fetch;

  const outcome = await runDynamicSkillMountForTurn({
    agentPreset: 'standard',
    displayPrompt: '构建三维网格热传导模拟视图',
  });
  assert.equal(outcome.didCallHost, true);
  assert.equal(outcome.resolved.phase, 'fail_open');
  assert.equal(outcome.resolved.routeKind, 'two_stage');
  assert.deepEqual(outcome.resolved.mountedSkills, []);
});

const RESOLVE_DIR = dirname(fileURLToPath(import.meta.url));

interface DomainModeUiHarness {
  renderUiScenarios: () => Promise<{
    toolbarPopoverHtml: string;
    draftOverridePopoverHtml: string;
    sessionBlankHtml: string;
    sessionLockedHtml: string;
    stripIdleHtml: string;
    stripSkippedHtml: string;
    stripDecidingHtml: string;
    stripMountedLongHtml: string;
    stripExplicitSlashHtml: string;
    stripNoneCollapsedHtml: string;
    stripFailOpenCollapsedHtml: string;
    thoughtCardHtml: string;
    canvasDraftUnreadySlashHtml: string;
    sessionUnreadySlashHtml: string;
  }>;
}

let disposeUiHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeUiHarness?.();
});

const uiHarnessPromise = loadTsxHarness<DomainModeUiHarness>({
  resolveDir: RESOLVE_DIR,
  sourcefile: 'pre-turn-routing-ui-harness.tsx',
  portalInline: true,
  contents: `
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { ReactFlowProvider } from '@xyflow/react';
    import { DomainModePresetSelector } from '../components/DomainModePresetSelector.tsx';
    import { DynamicSkillMountStrip } from '../components/DynamicSkillMountStrip.tsx';
    import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';
    import { ResearchCanvasDraftInput } from '../canvas/ResearchCanvasDraftInput.tsx';
    import { SessionChatPane } from '../session/SessionChatPane.tsx';
    import { clearDomainExtensions } from './domain-extensions.ts';
    import {
      createInMemoryHostEnvironmentPort,
      getFallbackDshPresets,
      withHostEnvironmentPortAsync,
    } from './host-environment-port.ts';
    import {
      resetSessionComposerDrafts,
      setSessionComposerDraft,
    } from './session-draft-store.ts';
    import { emptyHistory } from './history.ts';
    import { resetWorkbenchStore, useWorkbench } from '../store.ts';
    import { useSessionStageStore } from './session-stage-store.ts';
    import { sessionTurnRegistry } from './session-turn-registry.ts';

    const LONG_MOUNTED_SKILLS = [
      {
        id: 'ultra-long-statistical-normalization-pipeline-audit-v2',
        subdomain: '统计建模',
        source: 'workspace',
        summary: '用于高维实验矩阵的标准化与方差齐性核验。',
      },
      {
        id: 'multi-batch-variance-decomposition-diagnostics-protocol',
        subdomain: '质量核查',
        source: 'workspace',
        summary: '多批次实验漂移与离群样本诊断规范。',
      },
      {
        id: 'high-dimensional-outlier-reconciliation-workflow-guide',
        subdomain: '图表规范',
        source: 'cordis-plugin',
        summary: '异常样本复核与可复现图表输出说明。',
      },
    ];

    const UNREADY_SKILLS = [
      {
        name: 'disabled-audit-skill',
        description: '当前不可用的实验核查技能',
        source: 'project-dsh',
        group: 'qc',
        groupLabel: '质量核查',
        skillMounting: 'dynamic',
        disabled: true,
      },
    ];

    async function withSsrEnv(fn) {
      const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
      const origDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
      Object.defineProperty(globalThis, 'document', { configurable: true, value: { title: '', body: {} } });
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
          location: { href: 'http://localhost:3080/', origin: 'http://localhost:3080', search: '' },
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => true,
        },
      });
      try {
        return await fn();
      } finally {
        if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
        else Reflect.deleteProperty(globalThis, 'window');
        if (origDocument) Object.defineProperty(globalThis, 'document', origDocument);
        else Reflect.deleteProperty(globalThis, 'document');
      }
    }

    function withWorkbenchPatch(patch, fn) {
      resetWorkbenchStore({
        ready: true,
        source: 'project',
        readOnly: false,
        recordPresentation: false,
        switchingProject: false,
        locale: 'zh',
        projectId: 'proj-domain-ui',
        projectName: '动态技能挂载测试',
        agentPreset: 'standard',
        agentModel: 'harness/agent',
        agentReasoningEffort: '',
        nodes: [],
        edges: [],
        history: emptyHistory(),
        ...patch,
      });
      const init = useWorkbench.getInitialState();
      const current = useWorkbench.getState();
      const prev = {};
      for (const k of Object.keys(current)) {
        prev[k] = init[k];
        init[k] = current[k];
      }
      try {
        return fn();
      } finally {
        Object.assign(init, prev);
      }
    }

    export async function renderUiScenarios() {
      return withSsrEnv(async () => {
        clearDomainExtensions();
        resetSessionComposerDrafts();
        useSessionStageStore.getState().reset();

        const presets = getFallbackDshPresets('zh');

        const toolbarPopoverHtml = renderToStaticMarkup(
          React.createElement(DomainModePresetSelector, {
            scope: 'toolbar',
            value: 'standard',
            presets,
            locale: 'zh',
            defaultOpen: true,
            onSelect: () => {},
          }),
        );

        const draftOverridePopoverHtml = renderToStaticMarkup(
          React.createElement(DomainModePresetSelector, {
            scope: 'draft',
            value: 'ptc',
            defaultPreset: 'standard',
            presets,
            locale: 'zh',
            compact: true,
            defaultOpen: true,
            onSelect: () => {},
          }),
        );

        const sessionBlankHtml = renderToStaticMarkup(
          React.createElement(DomainModePresetSelector, {
            scope: 'session',
            value: 'standard',
            presets,
            locale: 'zh',
            locked: false,
            onSelect: () => {},
          }),
        );

        const sessionLockedHtml = renderToStaticMarkup(
          React.createElement(DomainModePresetSelector, {
            scope: 'session',
            value: 'ptc',
            presets,
            locale: 'zh',
            locked: true,
            onSelect: () => {},
            onStartNewSession: () => {},
          }),
        );

        const stripIdleHtml = renderToStaticMarkup(
          React.createElement(DynamicSkillMountStrip, {
            state: { phase: 'idle', routeKind: 'none', mountedSkills: [], decisionDurationMs: 0, reasonCode: 'idle' },
            surface: 'canvas',
            locale: 'zh',
          }),
        );

        const stripSkippedHtml = renderToStaticMarkup(
          React.createElement(DynamicSkillMountStrip, {
            state: { phase: 'skipped', routeKind: 'local_skip', mountedSkills: [], decisionDurationMs: 0, reasonCode: 'greeting' },
            surface: 'canvas',
            locale: 'zh',
          }),
        );

        const stripDecidingHtml = renderToStaticMarkup(
          React.createElement(DynamicSkillMountStrip, {
            state: { phase: 'deciding', routeKind: 'two_stage', mountedSkills: [], decisionDurationMs: null, reasonCode: null },
            surface: 'canvas',
            locale: 'zh',
          }),
        );

        const stripMountedLongHtml = renderToStaticMarkup(
          React.createElement(DynamicSkillMountStrip, {
            state: {
              phase: 'mounted',
              routeKind: 'two_stage',
              mountedSkills: LONG_MOUNTED_SKILLS,
              decisionDurationMs: 148,
              reasonCode: 'matched',
            },
            surface: 'canvas',
            locale: 'zh',
            initialExpandedSkillId: LONG_MOUNTED_SKILLS[0].id,
          }),
        );

        const stripExplicitSlashHtml = renderToStaticMarkup(
          React.createElement(DynamicSkillMountStrip, {
            state: {
              phase: 'mounted',
              routeKind: 'explicit_slash',
              mountedSkills: [LONG_MOUNTED_SKILLS[0]],
              decisionDurationMs: 0,
              reasonCode: 'explicit_slash',
            },
            surface: 'session',
            locale: 'zh',
          }),
        );

        const stripNoneCollapsedHtml = renderToStaticMarkup(
          React.createElement(DynamicSkillMountStrip, {
            state: { phase: 'none', routeKind: 'two_stage', mountedSkills: [], decisionDurationMs: 92, reasonCode: 'no_match' },
            surface: 'canvas',
            locale: 'zh',
          }),
        );

        const stripFailOpenCollapsedHtml = renderToStaticMarkup(
          React.createElement(DynamicSkillMountStrip, {
            state: { phase: 'fail_open', routeKind: 'two_stage', mountedSkills: [], decisionDurationMs: 310, reasonCode: 'timeout' },
            surface: 'session',
            locale: 'zh',
          }),
        );

        const thoughtCardData = {
          kind: 'thought',
          question: '请检查三组样本的批次偏移并比对外部目录',
          response: '核心结论正文完整保留 [1]，未受技能摘要展开影响。',
          summary: '',
          topic: '',
          branchContext: '',
          instruction: '',
          linkTitle: '',
          linkUrl: '',
          attachmentNames: [],
          tokenCount: 42,
          highlightCount: 0,
          isRoot: true,
          isBranch: false,
          isEvaluator: false,
          isCollapsed: false,
          archived: false,
          frameColor: 'neutral',
          frameCarry: false,
          evidence: null,
          evidenceSummary: '',
          createdAt: '2026-01-01T00:00:00Z',
          modifiedAt: '2026-01-01T00:00:00Z',
          dshPreset: 'standard',
          dynamicSkillMount: {
            phase: 'mounted',
            routeKind: 'two_stage',
            mountedSkills: LONG_MOUNTED_SKILLS,
            decisionDurationMs: 142,
            reasonCode: 'matched',
          },
          toolReadReceipt: {
            version: 1,
            capturedAt: '2026-01-01T00:00:01Z',
            entries: [
              {
                id: 'mcp-1',
                kind: 'mcp-read',
                tool: 'mcp__neutral_public__record_lookup',
                status: 'ok',
                summary: 'query="batch-01"',
                provenance: 'external/not_evidence',
              },
            ],
          },
        };

        const thoughtCardHtml = withWorkbenchPatch({
          nodes: [{ id: 'thought-408', position: { x: 0, y: 0 }, data: thoughtCardData }],
        }, () => renderToStaticMarkup(
          React.createElement(
            ReactFlowProvider,
            null,
            React.createElement(ThoughtNodeCard, {
              id: 'thought-408',
              data: thoughtCardData,
              selected: false,
              type: 'workbench',
              dragging: false,
              zIndex: 0,
              isConnectable: true,
              positionAbsoluteX: 0,
              positionAbsoluteY: 0,
            }),
          ),
        ));

        const draftNodeData = {
          kind: 'thought',
          question: '/disabled',
          response: '',
          summary: '',
          topic: '',
          branchContext: '',
          instruction: '',
          linkTitle: '',
          linkUrl: '',
          attachmentNames: [],
          tokenCount: 0,
          highlightCount: 0,
          isRoot: true,
          isBranch: false,
          isEvaluator: false,
          isCollapsed: false,
          archived: false,
          frameColor: 'neutral',
          frameCarry: false,
          evidence: null,
          evidenceSummary: '',
          createdAt: '2026-01-01T00:00:00Z',
          modifiedAt: '2026-01-01T00:00:00Z',
          dshPreset: 'standard',
          questionDraft: {
            version: 1,
            requestId: 'draft-unready',
            projectId: 'proj-domain-ui',
            intent: 'root',
            sourceNodeIds: [],
            sourceSnapshots: [],
            question: '/disabled',
            branchDraftText: '/disabled',
            composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        };

        const unreadyEnv = createInMemoryHostEnvironmentPort({
          skills: UNREADY_SKILLS,
        });
        const { canvasDraftUnreadySlashHtml, sessionUnreadySlashHtml } = await withHostEnvironmentPortAsync(
          unreadyEnv,
          async () => {
            await unreadyEnv.catalog.loadSkills({ agentPreset: 'standard' });
            await unreadyEnv.catalog.loadSkills({ workspaceId: 'ws-neutral', agentPreset: 'standard' });
            setSessionComposerDraft('ws-neutral', null, '/disabled');
            try {
              const canvasHtml = withWorkbenchPatch({
                agentPreset: 'standard',
                nodes: [{ id: 'draft-unready', position: { x: 0, y: 0 }, data: draftNodeData }],
              }, () => renderToStaticMarkup(
                React.createElement(ResearchCanvasDraftInput, {
                  nodeId: 'draft-unready',
                }),
              ));

              sessionTurnRegistry.reset();
              sessionTurnRegistry.seedSessionSnapshot(null, {
                workspaceId: 'ws-neutral',
                streamingMount: {
                  phase: 'deciding',
                  routeKind: 'two_stage',
                  mountedSkills: [],
                  decisionDurationMs: null,
                  reasonCode: null,
                },
              });
              const sessionHtml = withWorkbenchPatch({
                agentPreset: 'standard',
              }, () => renderToStaticMarkup(
                React.createElement(SessionChatPane, {
                  workspaceId: 'ws-neutral',
                  sessionId: null,
                  locale: 'zh',
                  onSelectSession: () => {},
                  onSendTurnToCanvas: () => {},
                }),
              ));

              return { canvasDraftUnreadySlashHtml: canvasHtml, sessionUnreadySlashHtml: sessionHtml };
            } finally {
              sessionTurnRegistry.reset();
              resetSessionComposerDrafts();
            }
          },
        );

        clearDomainExtensions();
        resetSessionComposerDrafts();
        useSessionStageStore.getState().reset();
        resetWorkbenchStore();

        return {
          toolbarPopoverHtml,
          draftOverridePopoverHtml,
          sessionBlankHtml,
          sessionLockedHtml,
          stripIdleHtml,
          stripSkippedHtml,
          stripDecidingHtml,
          stripMountedLongHtml,
          stripExplicitSlashHtml,
          stripNoneCollapsedHtml,
          stripFailOpenCollapsedHtml,
          thoughtCardHtml,
          canvasDraftUnreadySlashHtml,
          sessionUnreadySlashHtml,
        };
      });
    }
  `,
}).then((loaded) => {
  disposeUiHarness = loaded.dispose;
  return loaded.exports;
});

test('UI SSR verifies clean 4-preset selector, three-state 408px skill strip, slash disabled state, collapsed MCP receipt, reduced-motion CSS, and zero brand leaks', async () => {
  const harness = await uiHarnessPromise;
  const htmls = await harness.renderUiScenarios();

  // 1. Clean built-in 4-preset popover with zero custom Domain Pack Mode group
  assert.match(htmls.toolbarPopoverHtml, /data-domain-mode-group="builtin"/);
  assert.match(htmls.toolbarPopoverHtml, /内置执行模式/);
  assert.match(htmls.toolbarPopoverHtml, /data-domain-mode-option="standard"/);
  assert.match(htmls.toolbarPopoverHtml, /data-domain-mode-option="ptc"/);
  assert.match(htmls.toolbarPopoverHtml, /data-domain-mode-option="minimal"/);
  assert.match(htmls.toolbarPopoverHtml, /data-domain-mode-option="cordis"/);
  assert.doesNotMatch(htmls.toolbarPopoverHtml, /data-domain-mode-group="domain"/);
  assert.doesNotMatch(htmls.toolbarPopoverHtml, /已安装领域包模式/);

  // 2. Canvas per-card draft override vs Session blank/locked states
  assert.match(htmls.draftOverridePopoverHtml, /data-draft-preset-override-tag=""/);
  assert.match(htmls.draftOverridePopoverHtml, /单卡/);
  assert.match(htmls.draftOverridePopoverHtml, /data-draft-preset-reset=""/);
  assert.match(htmls.draftOverridePopoverHtml, /恢复跟随画布默认（标准模式）/);

  assert.match(htmls.sessionBlankHtml, /data-session-preset-locked="false"/);
  assert.doesNotMatch(htmls.sessionBlankHtml, /data-session-new-to-switch-mode/);
  assert.match(htmls.sessionLockedHtml, /data-session-preset-locked="true"/);
  assert.match(htmls.sessionLockedHtml, /已锁定/);
  assert.match(htmls.sessionLockedHtml, /data-session-new-to-switch-mode=""/);
  assert.match(htmls.sessionLockedHtml, /新建会话切换模式/);

  // 3. Three-state lab-restraint DynamicSkillMountStrip (idle, skipped, deciding, mounted 3×40+ char pills, explicit slash, collapsed none/fail_open)
  assert.equal(htmls.stripIdleHtml, '');
  assert.equal(htmls.stripSkippedHtml, '');

  assert.match(htmls.stripDecidingHtml, /data-skill-mount-strip="deciding"/);
  assert.match(htmls.stripDecidingHtml, /wb-skill-deciding-shimmer/);
  assert.match(htmls.stripDecidingHtml, /正在匹配技能…/);

  assert.match(htmls.stripMountedLongHtml, /data-skill-mount-strip="mounted"/);
  assert.match(htmls.stripMountedLongHtml, /已挂载技能 · 3 枚/);
  assert.match(htmls.stripMountedLongHtml, /148ms/);
  assert.match(htmls.stripMountedLongHtml, /wb-skill-capsules flex flex-wrap items-center gap-1\.5 min-w-0 w-full/);
  assert.match(htmls.stripMountedLongHtml, /wb-skill-capsule min-w-0 max-w-full is-animated/);
  assert.match(htmls.stripMountedLongHtml, /wb-skill-capsule-slug min-w-0 truncate/);
  assert.match(htmls.stripMountedLongHtml, /ultra-long-statistical-normalization-pipeline-audit-v2/);
  assert.match(htmls.stripMountedLongHtml, /multi-batch-variance-decomposition-diagnostics-protocol/);
  assert.match(htmls.stripMountedLongHtml, /high-dimensional-outlier-reconciliation-workflow-guide/);
  assert.match(htmls.stripMountedLongHtml, /data-skill-detail-card="ultra-long-statistical-normalization-pipeline-audit-v2"/);
  assert.match(htmls.stripMountedLongHtml, /仅作为本轮执行方法参考挂载，不改写原始提问与输出引用真源/);

  assert.match(htmls.stripExplicitSlashHtml, /已指定技能 · 1 枚/);
  assert.match(htmls.stripExplicitSlashHtml, /0ms/);
  assert.match(htmls.stripExplicitSlashHtml, /is-explicit/);
  assert.doesNotMatch(htmls.stripExplicitSlashHtml, /is-animated/);

  // `none` & `fail_open` collapse to 0px and carry `hidden` to exit the accessibility tree
  assert.match(htmls.stripNoneCollapsedHtml, /data-skill-mount-strip="none"/);
  assert.match(htmls.stripNoneCollapsedHtml, /data-skill-mount-collapsed="true"/);
  assert.match(htmls.stripNoneCollapsedHtml, /\bhidden=""/);
  assert.match(htmls.stripNoneCollapsedHtml, /aria-hidden="true"/);
  assert.match(htmls.stripFailOpenCollapsedHtml, /data-skill-mount-strip="fail_open"/);
  assert.match(htmls.stripFailOpenCollapsedHtml, /\bhidden=""/);

  // 4. ThoughtNodeCard 408px layout + intact prose/citation + collapsed MCP external/not_evidence receipt
  assert.match(htmls.thoughtCardHtml, /data-skill-mount-strip="mounted"/);
  assert.match(htmls.thoughtCardHtml, /核心结论正文完整保留/);
  assert.match(htmls.thoughtCardHtml, /<details class="wb-card-receipt-strip nodrag nopan" data-thought-card-receipt="thought-408">/);
  assert.doesNotMatch(htmls.thoughtCardHtml, /<details[^>]*open[^>]*data-thought-card-receipt/);
  assert.match(htmls.thoughtCardHtml, /实读回执 · 1 次外部查库（非科研存证）/);
  assert.match(htmls.thoughtCardHtml, /external \/ not_evidence/);
  assert.match(htmls.thoughtCardHtml, /mcp__neutral_public__record_lookup/);

  // 5. Both Canvas Draft Card and Session `/` slash menus render disabled skill state with zero Quick Tasks trigger
  for (const [label, slashHtml] of [
    ['canvas', htmls.canvasDraftUnreadySlashHtml],
    ['session', htmls.sessionUnreadySlashHtml],
  ] as const) {
    assert.match(slashHtml, /data-skill-unready="true"/, `${label} slash menu must mark disabled skill`);
    assert.match(slashHtml, /当前不可用的实验核查技能/, `${label} slash menu must display disabled skill description`);
    assert.match(slashHtml, /不可用/, `${label} slash menu must display unavailable policy badge`);
    assert.doesNotMatch(slashHtml, /data-quick-tasks-trigger=/, `${label} composer must not render retired quick tasks trigger`);
  }
  assert.match(htmls.sessionUnreadySlashHtml, /data-skill-mount-strip="deciding"/);

  // 6. Strict zero underlying framework / external private brand-word leakage across all rendered HTML
  const FORBIDDEN_UI_BRAND_RE = /\b(?:Clef|Jev|CopilotKit|A2UI|Codar|LangChain)\b/i;
  for (const [key, html] of Object.entries(htmls)) {
    assert.doesNotMatch(html, FORBIDDEN_UI_BRAND_RE, `Rendered HTML "${key}" leaked forbidden brand keyword`);
  }

  // 7. Lab-restraint motion timing, stagger, collapse, and prefers-reduced-motion CSS contracts
  const css = readFileSync(resolve(RESOLVE_DIR, '../styles/workbench.css'), 'utf8');
  assert.match(css, /wb-skill-capsule-in 160ms cubic-bezier\(0\.2, 0, 0, 1\)/);
  assert.match(css, /calc\(var\(--capsule-idx, 0\) \* 35ms\)/);
  assert.match(css, /wb-skill-strip-collapse 170ms cubic-bezier\(0\.2, 0, 0, 1\)/);
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
});

test('Slice 3 regression: production host streamTurnFallback forwards agentPreset and reasoningEffort in /stream payload', async (t) => {
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | null = null;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"harnessSession":"sess-stream-1","continued":false}\n\n'));
        controller.enqueue(encoder.encode('data: {"text":"ok"}\n\n'));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  const port = createProductionHostTurnPort();
  const result = await port.streamTurnFallback!({
    question: 'Run quick QC',
    sessionId: null,
    cwd: '/repo',
    model: 'harness/agent',
    agentPreset: 'ptc',
    reasoningEffort: 'high',
  });
  assert.equal(result.sessionId, 'sess-stream-1');
  assert.equal(result.text, 'ok');
  assert.ok(capturedBody);
  assert.equal((capturedBody as Record<string, unknown>).agentPreset, 'ptc');
  assert.equal((capturedBody as Record<string, unknown>).reasoningEffort, 'high');
  assert.equal(((capturedBody as Record<string, unknown>).harness as Record<string, unknown>)?.agentPreset, 'ptc');
  assert.equal(((capturedBody as Record<string, unknown>).harness as Record<string, unknown>)?.reasoningEffort, 'high');
});

test('Slice 8 regression: .wb-dm-popover explicitly resets gap-0 so it does not inherit .wb-portal-popover gap-2.5', () => {
  const css = readFileSync(resolve(RESOLVE_DIR, '../styles/workbench.css'), 'utf8');
  const dmPopoverMatch = /\.wb-dm-popover\s*\{([^}]*)\}/.exec(css);
  assert.ok(dmPopoverMatch, 'expected .wb-dm-popover rule in workbench.css');
  assert.match(dmPopoverMatch[1], /\bgap-0\b|gap\s*:\s*0\b/, '.wb-dm-popover must explicitly set gap-0 / gap: 0');
});

test('ADR-0037 T1 (#273): resolveFastDecisionEngineConfig resolves strategy/model/endpoint/fallback override, collectActiveStageViewsForTurn ranks cited view first, and runDynamicSkillMountForTurn forwards stage views + config on explicit research-action /skill while skipping methodology /skill', async () => {
  // 1. resolveFastDecisionEngineConfig
  assert.deepEqual(
    resolveFastDecisionEngineConfig({
      cardViewDecisionStrategy: 'custom_systemone',
      cardViewDecisionModel: '  lan-fast-1  ',
      cardViewCustomEndpoint: 'http://192.168.1.9:8090/',
      cardViewFallbackModel: 'harness/agent/deepseek-account/deepseek-chat',
      autoTitleModel: 'harness/agent/openai/gpt-4o-mini',
    }),
    {
      strategy: 'custom_systemone',
      decisionModel: 'lan-fast-1',
      customEndpoint: 'http://192.168.1.9:8090',
      fallbackModelOverride: { provider: 'deepseek-account', model: 'deepseek-chat' },
    },
  );
  // Non-custom strategy omits stale customEndpoint and falls back to autoTitleModel when cardViewFallbackModel is empty
  assert.deepEqual(
    resolveFastDecisionEngineConfig({
      cardViewDecisionStrategy: 'magpie_only',
      cardViewDecisionModel: 'router-v1',
      cardViewCustomEndpoint: 'http://192.168.1.9:8090',
      cardViewFallbackModel: '',
      autoTitleModel: 'harness/agent/openai/gpt-4o-mini',
    }),
    {
      strategy: 'magpie_only',
      decisionModel: 'router-v1',
      fallbackModelOverride: { provider: 'openai', model: 'gpt-4o-mini' },
    },
  );

  // 2. collectActiveStageViewsForTurn prioritizes slice.citedReports and explicit citedStageViewId ahead of focusedReportId
  const slice = createEmptyWorkspaceStageSlice();
  slice.focusedReportId = 'card-focused';
  slice.cards = [
    {
      id: 'card-focused',
      viewId: 'focused-view',
      kind: 'artifact',
      title: '聚焦视图',
      badge: '探索视图',
      source: 'session_artifact',
      status: 'ready',
      pinned: false,
      stale: false,
      blocks: [{ id: 'b1', kind: 'generative_layout', layout: { root: { type: 'Stack', children: [] } } }],
      updatedAt: 2,
    } as any,
    {
      id: 'card-cited',
      viewId: 'cited-boxplot',
      kind: 'artifact',
      title: '引用箱线图',
      badge: '探索视图',
      source: 'session_artifact',
      status: 'ready',
      pinned: false,
      stale: false,
      blocks: [{ id: 'b2', kind: 'generative_layout', layout: { root: { type: 'Stack', children: [] } } }],
      updatedAt: 1,
    } as any,
  ];
  slice.citedReports = [
    { reportId: 'card-cited', title: '引用箱线图', citedAt: 10 },
  ];
  const citedSummary = collectActiveStageViewsForTurn({ stageSlice: slice });
  assert.equal(citedSummary.citedStageViewId, 'cited-boxplot');
  assert.equal(citedSummary.focusedStageViewId, 'focused-view');
  assert.equal(citedSummary.activeStageViews[0]?.viewId, 'cited-boxplot');
  assert.equal(citedSummary.activeStageViews[0]?.cited, true);

  // 3. runDynamicSkillMountForTurn forwards activeStageViews, focusedStageViewId, citedStageViewId, and fast decision config on explicit non-methodology /skill
  const capturedCalls: DynamicSkillMountRequest[] = [];
  const mockHost = {
    async mountDynamicDomainSkills(req: DynamicSkillMountRequest) {
      capturedCalls.push(req);
      return {
        ok: true as const,
        phase: 'mounted' as const,
        routeKind: 'explicit_slash' as const,
        agentPreset: req.agentPreset,
        mountedSkills: [{ id: 'stat-analysis', subdomain: '统计', summary: '统计分析' }],
        decisionDurationMs: 28,
        reasonCode: 'explicit_slash',
        driver: 'decisions' as const,
        turnUiHint: {
          modality: 'phytory_ui' as const,
          placement: 'stage' as const,
          target: { mode: 'edit' as const, viewId: 'cited-boxplot' },
          reasonCode: 'ok',
        },
      };
    },
  };

  const explicitOutcome = await runDynamicSkillMountForTurn({
    agentPreset: 'standard',
    displayPrompt: '/stat-analysis 给引用视图增加非参数检验结果',
    activeStageViews: citedSummary.activeStageViews,
    focusedStageViewId: citedSummary.focusedStageViewId,
    citedStageViewId: citedSummary.citedStageViewId,
    strategy: 'magpie_only',
    decisionModel: 'router-v2',
    fallbackModelOverride: { provider: 'openai', model: 'gpt-4o-mini' },
    host: mockHost,
  });
  assert.equal(explicitOutcome.didCallHost, true);
  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0]?.activeStageViews?.length, 2);
  assert.equal(capturedCalls[0]?.focusedStageViewId, 'focused-view');
  assert.equal(capturedCalls[0]?.citedStageViewId, 'cited-boxplot');
  assert.equal(capturedCalls[0]?.strategy, 'magpie_only');
  assert.equal(capturedCalls[0]?.decisionModel, 'router-v2');
  assert.deepEqual(capturedCalls[0]?.fallbackModelOverride, { provider: 'openai', model: 'gpt-4o-mini' });
  assert.equal(explicitOutcome.resolved.decisionDurationMs, 28);

  // 4. Explicit methodology /grill-me makes ZERO host calls
  const methodologyOutcome = await runDynamicSkillMountForTurn({
    agentPreset: 'standard',
    displayPrompt: '/grill-me 拷问研究边界',
    activeStageViews: citedSummary.activeStageViews,
    focusedStageViewId: citedSummary.focusedStageViewId,
    citedStageViewId: citedSummary.citedStageViewId,
    strategy: 'magpie_only',
    host: mockHost,
  });
  assert.equal(methodologyOutcome.didCallHost, false);
  assert.equal(capturedCalls.length, 1);
});
