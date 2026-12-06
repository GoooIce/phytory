import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test, { after, afterEach, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import type {
  DomainModeStaticCapabilities,
  DomainQuickTaskDef,
} from '../../../packages/workbench-protocols/src/domain-mode-contract.mjs';
import { loadTsxHarness } from './test-tsx-ssr.ts';
import {
  clearDomainExtensions,
  getDomainApiBase,
  getDomainModes,
  getDomainPresets,
  hydrateDomainExtensionsFromHost,
  registerDomainExtension,
} from './domain-extensions.ts';
import {
  BUILTIN_GENERAL_PRESET_IDS,
  classifyLocalPreMount,
  clearPendingQuickTaskForDraft,
  createInitialDomainModeMountingState,
  filterAndGroupQuickTasks,
  formatDomainModeCapabilityBadges,
  getPendingQuickTaskForDraft,
  isBuiltinPresetId,
  partitionExecutionModePresets,
  reconcilePendingQuickTask,
  reduceDomainModeMounting,
  resolveEffectiveCanvasPreset,
  resolveEffectiveSessionPreset,
  sanitizeDynamicSkillMountRecord,
  setPendingQuickTaskForDraft,
  type DomainModeSummary,
} from './domain-mode-mounting.ts';
import { streamAgentTurn } from './agent-stream.ts';

const NEUTRAL_CAPS: DomainModeStaticCapabilities = {
  subdomainCount: 3,
  dynamicSkillCount: 18,
  totalSkillCount: 18,
  quickTaskCount: 4,
  readOnlyToolCount: 7,
  subdomains: [
    { group: 'qc', groupLabel: '质量核查', skillCount: 6 },
    { group: 'stats', groupLabel: '统计建模', skillCount: 7 },
    { group: 'viz', groupLabel: '图表规范', skillCount: 5 },
  ],
};

const NEUTRAL_QUICK_TASKS: readonly DomainQuickTaskDef[] = [
  {
    id: 'qt-qc-baseline',
    group: 'qc',
    groupLabel: '质量核查',
    title: '实验批次基线质控',
    displayPrompt: '请对当前工作区数据执行批次基线质量核查并汇总异常样本。',
    inputMode: 'data',
    description: '核查缺失值、重复记录与离群指标',
    entrySkill: 'batch-qc-audit',
    conditionalSkills: [{ skill: 'outlier-diagnostics', when: '存在离群样本或方差异常' }],
    deliverables: ['质量核查摘要表'],
    stopConditions: ['核查完成即停止'],
  },
  {
    id: 'qt-stats-diff',
    group: 'stats',
    groupLabel: '统计建模',
    title: '组间差异检验规划',
    displayPrompt: '请根据当前实验设计规划合适的组间差异检验方案。',
    inputMode: 'topic',
    entrySkill: 'group-comparison-plan',
  },
  {
    id: 'qt-qc-schema',
    group: 'qc',
    groupLabel: '质量核查',
    title: '表结构一致性校验',
    displayPrompt: '请校验多个数据表的列名与单位是否一致。',
    inputMode: 'data',
    entrySkill: 'schema-consistency-check',
  },
];

const NEUTRAL_DOMAIN_MODE: DomainModeSummary = {
  packId: 'neutral-lab-pack',
  presetId: 'neutral-lab-mode',
  name: '中性实验分析模式',
  description: '用于验证领域模式按轮动态挂载与静态工具计数的领域中立模式。',
  basePreset: 'standard',
  skillMounting: 'dynamic',
  capabilities: NEUTRAL_CAPS,
  quickTasks: NEUTRAL_QUICK_TASKS,
};

const originalFetch = globalThis.fetch;

beforeEach(() => {
  clearDomainExtensions();
});

afterEach(() => {
  clearDomainExtensions();
  globalThis.fetch = originalFetch;
});

test('partitionExecutionModePresets groups 4 builtin modes separately from installed domain pack modes with dynamic static capability counts', () => {
  assert.deepEqual(BUILTIN_GENERAL_PRESET_IDS, ['standard', 'ptc', 'minimal', 'cordis']);
  assert.equal(isBuiltinPresetId('standard'), true);
  assert.equal(isBuiltinPresetId('ptc'), true);
  assert.equal(isBuiltinPresetId('minimal'), true);
  assert.equal(isBuiltinPresetId('cordis'), true);
  assert.equal(isBuiltinPresetId('neutral-lab-mode'), false);

  const grouped = partitionExecutionModePresets(
    [{ id: 'standard', name: '标准模式' }],
    [NEUTRAL_DOMAIN_MODE],
    'zh',
  );
  assert.deepEqual(grouped.builtinOptions.map((item) => item.id), ['standard', 'ptc', 'minimal', 'cordis']);
  assert.equal(grouped.domainOptions.length, 1);
  assert.equal(grouped.domainOptions[0]?.presetId, 'neutral-lab-mode');
  assert.equal(grouped.domainOptions[0]?.capabilities.subdomainCount, 3);
  assert.equal(grouped.domainOptions[0]?.capabilities.dynamicSkillCount, 18);
  assert.equal(grouped.domainOptions[0]?.capabilities.quickTaskCount, 4);
  assert.equal(grouped.domainOptions[0]?.capabilities.readOnlyToolCount, 7);

  const badges = formatDomainModeCapabilityBadges(NEUTRAL_CAPS, 'zh');
  assert.equal(badges.inlineSummary, '3 子域 · 18 动态技能 · 4 快捷任务 · 7 只读工具');
  assert.deepEqual(badges.pills, ['3 子域', '18 动态技能', '4 快捷任务', '7 只读工具']);

  // Dynamic counts strictly reflect updated static declaredTools without any hardcoded value
  const badgesUpdated = formatDomainModeCapabilityBadges(
    { ...NEUTRAL_CAPS, subdomainCount: 1, dynamicSkillCount: 2, quickTaskCount: 1, readOnlyToolCount: 11 },
    'zh',
  );
  assert.equal(badgesUpdated.inlineSummary, '1 子域 · 2 动态技能 · 1 快捷任务 · 11 只读工具');
});

test('effective preset precedence handles Canvas per-card draft override and Session post-first-turn lock', () => {
  assert.equal(resolveEffectiveCanvasPreset('standard', null), 'standard');
  assert.equal(resolveEffectiveCanvasPreset('standard', 'neutral-lab-mode'), 'neutral-lab-mode');
  assert.equal(resolveEffectiveCanvasPreset('neutral-lab-mode', 'ptc'), 'ptc');

  // Blank session follows default preset freely; non-empty session locks to sessionLockedPreset
  assert.equal(resolveEffectiveSessionPreset('neutral-lab-mode', null, false), 'neutral-lab-mode');
  assert.equal(resolveEffectiveSessionPreset('standard', 'neutral-lab-mode', false), 'standard');
  assert.equal(resolveEffectiveSessionPreset('standard', 'neutral-lab-mode', true), 'neutral-lab-mode');
});

test('DomainModeMountingState reducer enforces zero residue on switching back to builtin mode and tracks quick-task prompt-only lifecycle', () => {
  let state = createInitialDomainModeMountingState('standard');
  assert.equal(state.mcpLifecycle, 'stopped');
  assert.equal(state.pendingQuickTaskId, null);

  // Switch canvas default to domain mode -> scope ready
  state = reduceDomainModeMounting(state, {
    type: 'SET_DEFAULT_PRESET',
    presetId: 'neutral-lab-mode',
  });
  assert.equal(state.defaultPreset, 'neutral-lab-mode');
  assert.equal(state.draftPresetOverride, null);
  assert.equal(state.mcpLifecycle, 'scope_ready');

  // Pick quick task -> tracks pendingQuickTaskId internally (no chip)
  state = reduceDomainModeMounting(state, {
    type: 'PICK_QUICK_TASK',
    taskId: 'qt-qc-baseline',
  });
  assert.equal(state.pendingQuickTaskId, 'qt-qc-baseline');

  // Explicit /cmd clears pendingQuickTaskId immediately
  state = reduceDomainModeMounting(state, {
    type: 'SET_COMPOSER_TEXT',
    text: '/batch-qc-audit 检查数据',
    activePreset: 'neutral-lab-mode',
    quickTasks: NEUTRAL_QUICK_TASKS,
  });
  assert.equal(state.pendingQuickTaskId, null);

  // Re-pick quick task, then clear text -> clears pendingQuickTaskId
  state = reduceDomainModeMounting(state, { type: 'PICK_QUICK_TASK', taskId: 'qt-qc-baseline' });
  assert.equal(state.pendingQuickTaskId, 'qt-qc-baseline');
  state = reduceDomainModeMounting(state, {
    type: 'SET_COMPOSER_TEXT',
    text: '   ',
    activePreset: 'neutral-lab-mode',
    quickTasks: NEUTRAL_QUICK_TASKS,
  });
  assert.equal(state.pendingQuickTaskId, null);

  // Re-pick quick task, then switch back to builtin mode -> zero state residue
  state = reduceDomainModeMounting(state, { type: 'PICK_QUICK_TASK', taskId: 'qt-qc-baseline' });
  state = reduceDomainModeMounting(state, { type: 'SET_DEFAULT_PRESET', presetId: 'standard' });
  assert.equal(state.defaultPreset, 'standard');
  assert.equal(state.pendingQuickTaskId, null);
  assert.equal(state.mcpLifecycle, 'stopped');

  // Canvas stays standard while single draft card overrides to domain mode
  state = reduceDomainModeMounting(state, {
    type: 'SET_DRAFT_PRESET_OVERRIDE',
    presetId: 'neutral-lab-mode',
  });
  assert.equal(state.defaultPreset, 'standard');
  assert.equal(state.draftPresetOverride, 'neutral-lab-mode');
  assert.equal(state.mcpLifecycle, 'scope_ready');

  // Session lock and new-session reset
  state = reduceDomainModeMounting(state, {
    type: 'LOCK_SESSION_PRESET',
    presetId: 'neutral-lab-mode',
  });
  assert.equal(state.sessionLockedPreset, 'neutral-lab-mode');
  state = reduceDomainModeMounting(state, { type: 'START_NEW_SESSION', presetId: 'ptc' });
  assert.equal(state.sessionLockedPreset, null);
  assert.equal(state.defaultPreset, 'ptc');
  assert.equal(state.pendingQuickTaskId, null);
  assert.equal(state.mcpLifecycle, 'stopped');

  // Draft pending quick task registry helper
  setPendingQuickTaskForDraft('draft-1', 'qt-qc-baseline');
  assert.equal(getPendingQuickTaskForDraft('draft-1'), 'qt-qc-baseline');
  clearPendingQuickTaskForDraft('draft-1');
  assert.equal(getPendingQuickTaskForDraft('draft-1'), null);
});

test('filterAndGroupQuickTasks groups by subdomain and filters by keyword', () => {
  const allGroups = filterAndGroupQuickTasks(NEUTRAL_QUICK_TASKS, '');
  assert.equal(allGroups.length, 2);
  assert.equal(allGroups[0]?.group, 'qc');
  assert.equal(allGroups[0]?.items.length, 2);
  assert.equal(allGroups[1]?.group, 'stats');
  assert.equal(allGroups[1]?.items.length, 1);

  const filtered = filterAndGroupQuickTasks(NEUTRAL_QUICK_TASKS, '一致性');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]?.items.length, 1);
  assert.equal(filtered[0]?.items[0]?.id, 'qt-qc-schema');

  assert.equal(reconcilePendingQuickTask('qt-qc-baseline', '继续检查异常样本', 'neutral-lab-mode', NEUTRAL_QUICK_TASKS), 'qt-qc-baseline');
  assert.equal(reconcilePendingQuickTask('qt-qc-baseline', '', 'neutral-lab-mode', NEUTRAL_QUICK_TASKS), null);
  assert.equal(reconcilePendingQuickTask('qt-qc-baseline', '/lit-review', 'neutral-lab-mode', NEUTRAL_QUICK_TASKS), null);
  assert.equal(reconcilePendingQuickTask('qt-qc-baseline', '继续检查异常样本', 'standard', NEUTRAL_QUICK_TASKS), null);
});

test('classifyLocalPreMount enforces exact ADR-0018/0019 routing precedence', () => {
  // 1. Explicit /<kebab-name> -> 0ms direct mounted (no shimmer, overrides quick task)
  const explicit = classifyLocalPreMount({
    agentPreset: 'neutral-lab-mode',
    prompt: '/batch-qc-audit 请核查这组样本',
    quickTaskId: 'qt-qc-baseline',
    knownSkills: [
      {
        name: 'batch-qc-audit',
        description: '批次质量核查规范',
        groupLabel: '质量核查',
        domainPackId: 'neutral-lab-pack',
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

  // 2. Builtin general preset -> 0ms idle (zero mounting bar)
  const builtin = classifyLocalPreMount({
    agentPreset: 'standard',
    prompt: '请帮我分析这组方差检验结果',
    quickTaskId: 'qt-qc-baseline',
  });
  assert.equal(builtin.immediate, true);
  assert.equal(builtin.turn.phase, 'idle');
  assert.equal(builtin.turn.routeKind, 'none');
  assert.equal(builtin.turn.decisionDurationMs, 0);

  // 3. Greeting / short ack in domain mode -> 0ms skipped (no bar flash)
  const greeting = classifyLocalPreMount({
    agentPreset: 'neutral-lab-mode',
    prompt: '好的，谢谢！',
  });
  assert.equal(greeting.immediate, true);
  assert.equal(greeting.turn.phase, 'skipped');
  assert.equal(greeting.turn.routeKind, 'local_skip');
  assert.equal(greeting.turn.decisionDurationMs, 0);

  // 4. Quick task prompt -> async deciding with quick_task_narrow
  const quickTask = classifyLocalPreMount({
    agentPreset: 'neutral-lab-mode',
    prompt: '请对当前工作区数据执行批次基线质量核查并汇总异常样本。',
    quickTaskId: 'qt-qc-baseline',
  });
  assert.equal(quickTask.immediate, false);
  assert.equal(quickTask.turn.phase, 'deciding');
  assert.equal(quickTask.turn.routeKind, 'quick_task_narrow');
  assert.equal(quickTask.turn.quickTaskId, 'qt-qc-baseline');

  // 5. Free-form domain prompt -> async deciding with two_stage
  const freeForm = classifyLocalPreMount({
    agentPreset: 'neutral-lab-mode',
    prompt: '比较两组实验在不同温度下的方差齐性与中位数差异',
  });
  assert.equal(freeForm.immediate, false);
  assert.equal(freeForm.turn.phase, 'deciding');
  assert.equal(freeForm.turn.routeKind, 'two_stage');
});

test('hydrateDomainExtensionsFromHost populates static capabilities and quickTasks from canonical GET /thoughtdag/api/workbench/extensions without clobbering existing fields', async () => {
  const seenUrls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    seenUrls.push(String(input));
    return Response.json({
      extensions: [
        {
          id: 'neutral-lab-pack',
          name: '中性实验分析包',
          domainMode: {
            presetId: NEUTRAL_DOMAIN_MODE.presetId,
            name: NEUTRAL_DOMAIN_MODE.name,
            description: NEUTRAL_DOMAIN_MODE.description,
            basePreset: NEUTRAL_DOMAIN_MODE.basePreset,
            skillMounting: NEUTRAL_DOMAIN_MODE.skillMounting,
          },
          capabilities: NEUTRAL_CAPS,
          quickTasks: NEUTRAL_QUICK_TASKS,
        },
      ],
      domainModes: [NEUTRAL_DOMAIN_MODE],
      quickTasksByPreset: {
        'neutral-lab-mode': NEUTRAL_QUICK_TASKS,
      },
    });
  }) as typeof fetch;

  // Hydrate into domain-extensions registry without clobbering existing fields
  registerDomainExtension({
    id: 'neutral-lab-pack',
    name: '中性实验分析包',
    apiBase: '/neutral-lab/api',
  });
  const hydrated = await hydrateDomainExtensionsFromHost();
  assert.deepEqual(seenUrls, ['/thoughtdag/api/workbench/extensions']);
  assert.equal(hydrated.length, 1);
  assert.equal(getDomainApiBase(), '/neutral-lab/api');
  assert.equal(getDomainModes().length, 1);
  assert.equal(getDomainModes()[0]?.capabilities.readOnlyToolCount, 7);
  assert.equal(getDomainModes()[0]?.quickTasks.length, 3);
  assert.equal(getDomainPresets().some((p) => p.id === 'neutral-lab-mode'), true);
});

test('sanitizeDynamicSkillMountRecord enforces 3-skill cap and strips invalid payloads', () => {
  const sanitized = sanitizeDynamicSkillMountRecord({
    phase: 'mounted',
    routeKind: 'two_stage',
    decisionDurationMs: 145,
    reasonCode: 'ok',
    mountedSkills: [
      { id: 's1', subdomain: '子域 A', packId: 'pack-1', summary: '说明 1' },
      { id: 's2', subdomain: '子域 B', packId: 'pack-1', summary: '说明 2' },
      { id: 's3', subdomain: '子域 C', packId: 'pack-1', summary: '说明 3' },
      { id: 's4-overflow', subdomain: '子域 D', packId: 'pack-1', summary: '超出上限应裁掉' },
    ],
  });
  assert.ok(sanitized);
  assert.equal(sanitized.phase, 'mounted');
  assert.equal(sanitized.mountedSkills.length, 3);
  assert.equal(sanitizeDynamicSkillMountRecord({ phase: 'invalid' }), undefined);
});

const RESOLVE_DIR = dirname(fileURLToPath(import.meta.url));

interface DomainModeUiHarness {
  renderUiScenarios: () => {
    toolbarPopoverHtml: string;
    draftOverridePopoverHtml: string;
    sessionBlankHtml: string;
    sessionLockedHtml: string;
    quickTasksOpenHtml: string;
    quickTasksBuiltinHtml: string;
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
  };
}

let disposeUiHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeUiHarness?.();
});

const uiHarnessPromise = loadTsxHarness<DomainModeUiHarness>({
  resolveDir: RESOLVE_DIR,
  sourcefile: 'domain-mode-ui-harness.tsx',
  portalInline: true,
  contents: `
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { ReactFlowProvider } from '@xyflow/react';
    import { DomainModePresetSelector } from '../components/DomainModePresetSelector.tsx';
    import { DomainQuickTasksPopover } from '../components/DomainQuickTasksPopover.tsx';
    import { DynamicSkillMountStrip } from '../components/DynamicSkillMountStrip.tsx';
    import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';
    import { ResearchCanvasDraftInput } from '../canvas/ResearchCanvasDraftInput.tsx';
    import { SessionChatPane } from '../session/SessionChatPane.tsx';
    import { clearDomainExtensions, registerDomainExtension } from './domain-extensions.ts';
    import { getFallbackDshPresets } from './dsh-canvas-session.ts';
    import { emptyHistory } from './history.ts';
    import { resetWorkbenchStore, useWorkbench } from '../store.ts';
    import { useSessionStageStore } from './session-stage-store.ts';

    const SAMPLE_CAPS = {
      subdomainCount: 3,
      dynamicSkillCount: 18,
      totalSkillCount: 18,
      quickTaskCount: 3,
      readOnlyToolCount: 7,
      subdomains: [
        { group: 'qc', groupLabel: '质量核查', skillCount: 6 },
        { group: 'stats', groupLabel: '统计建模', skillCount: 7 },
        { group: 'viz', groupLabel: '图表规范', skillCount: 5 },
      ],
    };

    const SAMPLE_QUICK_TASKS = [
      {
        id: 'qt-qc-baseline',
        group: 'qc',
        groupLabel: '质量核查',
        title: '实验批次基线质控',
        displayPrompt: '请对当前工作区数据执行批次基线质量核查并汇总异常样本。',
        inputMode: 'data',
        entrySkill: 'batch-qc-audit',
      },
      {
        id: 'qt-stats-diff',
        group: 'stats',
        groupLabel: '统计建模',
        title: '组间差异检验规划',
        displayPrompt: '请根据当前实验设计规划合适的组间差异检验方案。',
        inputMode: 'topic',
        entrySkill: 'group-comparison-plan',
      },
      {
        id: 'qt-qc-schema',
        group: 'qc',
        groupLabel: '质量核查',
        title: '表结构一致性校验',
        displayPrompt: '请校验多个数据表的列名与单位是否一致。',
        inputMode: 'data',
        entrySkill: 'schema-consistency-check',
      },
    ];

    const SAMPLE_DOMAIN_MODE = {
      packId: 'neutral-lab-pack',
      presetId: 'neutral-lab-mode',
      name: '中性实验分析模式',
      description: '用于验证领域模式按轮动态挂载与静态只读工具计数。',
      basePreset: 'standard',
      skillMounting: 'dynamic',
      capabilities: SAMPLE_CAPS,
      quickTasks: SAMPLE_QUICK_TASKS,
    };

    const LONG_MOUNTED_SKILLS = [
      {
        id: 'ultra-long-statistical-normalization-pipeline-audit-v2',
        subdomain: '统计建模',
        packId: 'neutral-lab-pack',
        summary: '用于高维实验矩阵的标准化与方差齐性核验。',
      },
      {
        id: 'multi-batch-variance-decomposition-diagnostics-protocol',
        subdomain: '质量核查',
        packId: 'neutral-lab-pack',
        summary: '多批次实验漂移与离群样本诊断规范。',
      },
      {
        id: 'high-dimensional-outlier-reconciliation-workflow-guide',
        subdomain: '图表规范',
        packId: 'neutral-lab-pack',
        summary: '异常样本复核与可复现图表输出说明。',
      },
    ];

    const UNREADY_SKILLS = [
      {
        name: 'dataset-bound-audit',
        description: '依赖外部基准索引的实验核查技能',
        source: 'domain-pack',
        group: 'qc',
        groupLabel: '质量核查',
        domainPackId: 'neutral-lab-pack',
        domainPackName: '中性实验分析包',
        presetId: 'neutral-lab-mode',
        skillMounting: 'dynamic',
        datasetReady: false,
        disabled: true,
        missingDatasetSlots: ['ref-index'],
        requiredDatasetSlots: ['ref-index'],
      },
    ];

    function withSsrEnv(fn) {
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
        return fn();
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
        presentation: false,
        switchingProject: false,
        locale: 'zh',
        projectId: 'proj-domain-ui',
        projectName: '领域模式测试',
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

    export function renderUiScenarios() {
      return withSsrEnv(() => {
        clearDomainExtensions();
        useSessionStageStore.getState().reset();
        registerDomainExtension({
          id: 'neutral-lab-pack',
          name: '中性实验分析包',
          domainMode: SAMPLE_DOMAIN_MODE,
          capabilities: SAMPLE_CAPS,
          quickTasks: SAMPLE_QUICK_TASKS,
        });

        const presets = getFallbackDshPresets('zh');

        const toolbarPopoverHtml = renderToStaticMarkup(
          React.createElement(DomainModePresetSelector, {
            scope: 'toolbar',
            value: 'neutral-lab-mode',
            presets,
            domainModes: [SAMPLE_DOMAIN_MODE],
            locale: 'zh',
            defaultOpen: true,
            onSelect: () => {},
          }),
        );

        const draftOverridePopoverHtml = renderToStaticMarkup(
          React.createElement(DomainModePresetSelector, {
            scope: 'draft',
            value: 'neutral-lab-mode',
            defaultPreset: 'standard',
            presets,
            domainModes: [SAMPLE_DOMAIN_MODE],
            locale: 'zh',
            compact: true,
            defaultOpen: true,
            onSelect: () => {},
          }),
        );

        const sessionBlankHtml = renderToStaticMarkup(
          React.createElement(DomainModePresetSelector, {
            scope: 'session',
            value: 'neutral-lab-mode',
            presets,
            domainModes: [SAMPLE_DOMAIN_MODE],
            locale: 'zh',
            locked: false,
            onSelect: () => {},
          }),
        );

        const sessionLockedHtml = renderToStaticMarkup(
          React.createElement(DomainModePresetSelector, {
            scope: 'session',
            value: 'neutral-lab-mode',
            presets,
            domainModes: [SAMPLE_DOMAIN_MODE],
            locale: 'zh',
            locked: true,
            onSelect: () => {},
            onStartNewSession: () => {},
          }),
        );

        const quickTasksOpenHtml = renderToStaticMarkup(
          React.createElement(DomainQuickTasksPopover, {
            scope: 'toolbar',
            modeName: SAMPLE_DOMAIN_MODE.name,
            capabilities: SAMPLE_CAPS,
            quickTasks: SAMPLE_QUICK_TASKS,
            locale: 'zh',
            defaultOpen: true,
            onSelectQuickTask: () => {},
          }),
        );

        const quickTasksBuiltinHtml = renderToStaticMarkup(
          React.createElement(DomainQuickTasksPopover, {
            scope: 'toolbar',
            modeName: '标准模式',
            capabilities: null,
            quickTasks: [],
            locale: 'zh',
            defaultOpen: true,
            onSelectQuickTask: () => {},
          }),
        );

        const stripIdleHtml = renderToStaticMarkup(
          React.createElement(DynamicSkillMountStrip, {
            state: { phase: 'idle', routeKind: 'none', mountedSkills: [], decisionDurationMs: 0, reasonCode: 'builtin_preset' },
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
            state: { phase: 'deciding', routeKind: 'quick_task_narrow', mountedSkills: [], decisionDurationMs: null, reasonCode: null },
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
              deliverables: ['质量核查摘要表'],
              stopConditions: ['核查完成即停止'],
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
          dshPreset: 'neutral-lab-mode',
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
          question: '/dataset',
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
          dshPreset: 'neutral-lab-mode',
          questionDraft: {
            version: 1,
            requestId: 'draft-unready',
            projectId: 'proj-domain-ui',
            intent: 'root',
            sourceNodeIds: [],
            sourceSnapshots: [],
            question: '/dataset',
            branchDraftText: '/dataset',
            composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        };

        const canvasDraftUnreadySlashHtml = withWorkbenchPatch({
          agentPreset: 'standard',
          nodes: [{ id: 'draft-unready', position: { x: 0, y: 0 }, data: draftNodeData }],
        }, () => renderToStaticMarkup(
          React.createElement(ResearchCanvasDraftInput, {
            nodeId: 'draft-unready',
            initialSkills: UNREADY_SKILLS,
          }),
        ));

        const sessionUnreadySlashHtml = withWorkbenchPatch({
          agentPreset: 'neutral-lab-mode',
        }, () => renderToStaticMarkup(
          React.createElement(SessionChatPane, {
            workspaceId: 'ws-neutral',
            sessionId: null,
            locale: 'zh',
            onSelectSession: () => {},
            onSendTurnToCanvas: () => {},
            initialDraft: '/dataset',
            initialSkills: UNREADY_SKILLS,
            initialStreamingMount: {
              phase: 'deciding',
              routeKind: 'two_stage',
              mountedSkills: [],
              decisionDurationMs: null,
              reasonCode: null,
            },
          }),
        ));

        clearDomainExtensions();
        useSessionStageStore.getState().reset();
        resetWorkbenchStore();

        return {
          toolbarPopoverHtml,
          draftOverridePopoverHtml,
          sessionBlankHtml,
          sessionLockedHtml,
          quickTasksOpenHtml,
          quickTasksBuiltinHtml,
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

test('Variant A UI SSR verifies grouped mode selector, quick-task popover, three-state 408px skill strip, slash unready state, collapsed MCP receipt, reduced-motion CSS, and zero brand leaks', async () => {
  const harness = await uiHarnessPromise;
  const htmls = harness.renderUiScenarios();

  // 1. Variant A grouped mode popover: Builtin (4 modes) + <hr> + Installed Domain Pack Mode with dynamic capabilities
  assert.match(htmls.toolbarPopoverHtml, /data-domain-mode-group="builtin"/);
  assert.match(htmls.toolbarPopoverHtml, /内置通用模式/);
  assert.match(htmls.toolbarPopoverHtml, /data-domain-mode-option="standard"/);
  assert.match(htmls.toolbarPopoverHtml, /data-domain-mode-option="ptc"/);
  assert.match(htmls.toolbarPopoverHtml, /data-domain-mode-option="minimal"/);
  assert.match(htmls.toolbarPopoverHtml, /data-domain-mode-option="cordis"/);
  assert.match(htmls.toolbarPopoverHtml, /<hr class="wb-dm-sep"\/>/);
  assert.match(htmls.toolbarPopoverHtml, /data-domain-mode-group="domain"/);
  assert.match(htmls.toolbarPopoverHtml, /已安装领域包模式/);
  assert.match(htmls.toolbarPopoverHtml, /data-domain-mode-option="neutral-lab-mode"/);
  assert.match(htmls.toolbarPopoverHtml, /3 子域/);
  assert.match(htmls.toolbarPopoverHtml, /18 动态技能/);
  assert.match(htmls.toolbarPopoverHtml, /3 快捷任务/);
  assert.match(htmls.toolbarPopoverHtml, /7 只读工具/);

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

  // 3. On-demand 快捷任务 N popover (prompt-only fill, hidden on builtin mode)
  assert.match(htmls.quickTasksOpenHtml, /data-quick-tasks-trigger="toolbar"/);
  assert.match(htmls.quickTasksOpenHtml, /data-quick-tasks-count="3"/);
  assert.match(htmls.quickTasksOpenHtml, /data-quick-tasks-group="qc"/);
  assert.match(htmls.quickTasksOpenHtml, /data-quick-tasks-group="stats"/);
  assert.match(htmls.quickTasksOpenHtml, /点击仅填入模板文本，发送前不预显主技能标签/);
  assert.equal(htmls.quickTasksBuiltinHtml, '');

  // 4. Three-state lab-restraint DynamicSkillMountStrip (idle, skipped, deciding, mounted 3×40+ char pills, explicit slash, collapsed none/fail_open)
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

  // 5. ThoughtNodeCard 408px layout + intact prose/citation + collapsed MCP external/not_evidence receipt
  assert.match(htmls.thoughtCardHtml, /data-skill-mount-strip="mounted"/);
  assert.match(htmls.thoughtCardHtml, /核心结论正文完整保留/);
  assert.match(htmls.thoughtCardHtml, /<details class="wb-card-receipt-strip nodrag nopan" data-thought-card-receipt="thought-408">/);
  assert.doesNotMatch(htmls.thoughtCardHtml, /<details[^>]*open[^>]*data-thought-card-receipt/);
  assert.match(htmls.thoughtCardHtml, /实读回执 · 1 次外部查库（非科研存证）/);
  assert.match(htmls.thoughtCardHtml, /external \/ not_evidence/);
  assert.match(htmls.thoughtCardHtml, /mcp__neutral_public__record_lookup/);

  // 6. Both Canvas Draft Card and Session `/` slash menus render unready dataset skill + Settings bind button
  for (const [label, slashHtml] of [
    ['canvas', htmls.canvasDraftUnreadySlashHtml],
    ['session', htmls.sessionUnreadySlashHtml],
  ] as const) {
    assert.match(slashHtml, /data-skill-unready="true"/, `${label} slash menu must mark unready dataset skill`);
    assert.match(slashHtml, /ref-index/, `${label} slash menu must display missing dataset slot`);
    assert.match(slashHtml, /data-slash-open-settings="dataset-bound-audit"/, `${label} slash menu must provide Settings bind trigger`);
    assert.match(slashHtml, /数据集绑定/, `${label} slash menu must label Settings bind trigger`);
    assert.match(slashHtml, /data-quick-tasks-trigger=/, `${label} domain mode composer must render quick tasks trigger`);
  }
  assert.match(htmls.sessionUnreadySlashHtml, /data-skill-mount-strip="deciding"/);

  // 7. Strict zero underlying framework / external private brand-word leakage across all rendered HTML
  const FORBIDDEN_UI_BRAND_RE = /\b(?:Clef|Jev|CopilotKit|A2UI|Codar|LangChain)\b/i;
  for (const [key, html] of Object.entries(htmls)) {
    assert.doesNotMatch(html, FORBIDDEN_UI_BRAND_RE, `Rendered HTML "${key}" leaked forbidden brand keyword`);
  }

  // 8. Lab-restraint motion timing, stagger, collapse, and prefers-reduced-motion CSS contracts
  const css = readFileSync(resolve(RESOLVE_DIR, '../styles/workbench.css'), 'utf8');
  assert.match(css, /wb-skill-capsule-in 160ms cubic-bezier\(0\.2, 0, 0, 1\)/);
  assert.match(css, /calc\(var\(--capsule-idx, 0\) \* 35ms\)/);
  assert.match(css, /wb-skill-strip-collapse 170ms cubic-bezier\(0\.2, 0, 0, 1\)/);
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
});

test('Slice 3 regression: streamAgentTurn forwards agentPreset in /stream payload', async (t) => {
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

  const result = await streamAgentTurn({
    question: 'Run quick QC',
    sessionId: null,
    cwd: '/repo',
    model: 'harness/agent',
    agentPreset: 'neutral-lab-mode',
  });
  assert.equal(result.sessionId, 'sess-stream-1');
  assert.equal(result.text, 'ok');
  assert.ok(capturedBody);
  assert.equal((capturedBody as Record<string, unknown>).agentPreset, 'neutral-lab-mode');
  assert.equal(((capturedBody as Record<string, unknown>).harness as Record<string, unknown>)?.agentPreset, 'neutral-lab-mode');
});

test('Slice 3 regression: ensureBlankSessionTargetPreset switches blank session preset cleanly before submit and guards locked sessions', async () => {
  const mod = await import('./domain-mode-mounting.ts') as Record<string, unknown>;
  assert.equal(typeof mod.ensureBlankSessionTargetPreset, 'function', 'ensureBlankSessionTargetPreset must be exported');
  const ensureBlankSessionTargetPreset = mod.ensureBlankSessionTargetPreset as (args: {
    sessionId: string | null;
    turnsCount: number;
    recordedAgentPreset?: string | null;
    targetAgentPreset: string;
    workspaceId?: string | null;
    cwd?: string | null;
    hostExec: {
      create(opts?: { agentPreset?: string; workspaceId?: string; cwd?: string }): Promise<string>;
      selectPreset?(sessionId: string, agentPreset: string): Promise<{ ok: boolean; preset?: string; error?: string }>;
    };
    onSelectSession: (sid: string) => void;
  }) => Promise<string>;

  // 1) Existing blank session switched to a different preset uses selectPreset in-place
  const calls1: string[] = [];
  const sid1 = await ensureBlankSessionTargetPreset({
    sessionId: 'sess-blank-1',
    turnsCount: 0,
    recordedAgentPreset: 'standard',
    targetAgentPreset: 'neutral-lab-mode',
    workspaceId: 'ws-1',
    cwd: '/repo',
    hostExec: {
      create: async () => { calls1.push('create'); return 'sess-recreated'; },
      selectPreset: async (sid, preset) => { calls1.push(`select:${sid}:${preset}`); return { ok: true, preset }; },
    },
    onSelectSession: (sid) => { calls1.push(`onSelect:${sid}`); },
  });
  assert.equal(sid1, 'sess-blank-1');
  assert.deepEqual(calls1, ['select:sess-blank-1:neutral-lab-mode']);

  // 2) Existing blank session falls back to recreating a clean session if selectPreset fails
  const calls2: string[] = [];
  const sid2 = await ensureBlankSessionTargetPreset({
    sessionId: 'sess-blank-2',
    turnsCount: 0,
    recordedAgentPreset: 'standard',
    targetAgentPreset: 'neutral-lab-mode',
    workspaceId: 'ws-1',
    cwd: '/repo',
    hostExec: {
      create: async (opts) => { calls2.push(`create:${opts?.agentPreset}`); return 'sess-fresh-2'; },
      selectPreset: async () => { calls2.push('select:fail'); return { ok: false, error: 'unsupported' }; },
    },
    onSelectSession: (sid) => { calls2.push(`onSelect:${sid}`); },
  });
  assert.equal(sid2, 'sess-fresh-2');
  assert.deepEqual(calls2, ['select:fail', 'create:neutral-lab-mode', 'onSelect:sess-fresh-2']);

  // 3) Locked session (turnsCount > 0) NEVER calls selectPreset or create
  const calls3: string[] = [];
  const sid3 = await ensureBlankSessionTargetPreset({
    sessionId: 'sess-locked-3',
    turnsCount: 2,
    recordedAgentPreset: 'standard',
    targetAgentPreset: 'neutral-lab-mode',
    workspaceId: 'ws-1',
    cwd: '/repo',
    hostExec: {
      create: async () => { calls3.push('create'); return 'never'; },
      selectPreset: async () => { calls3.push('select'); return { ok: true }; },
    },
    onSelectSession: () => { calls3.push('onSelect'); },
  });
  assert.equal(sid3, 'sess-locked-3');
  assert.deepEqual(calls3, []);
});

test('Slice 7 regression: builtin presets always return idle/none even on /cmd prompts, and explicit /cmd reconciles skipped/none host results', () => {
  for (const builtinPreset of BUILTIN_GENERAL_PRESET_IDS) {
    const res = classifyLocalPreMount({
      agentPreset: builtinPreset,
      prompt: '/batch-qc-audit check sample',
      quickTaskId: 'qt-qc-baseline',
      knownSkills: [{ name: 'batch-qc-audit', description: 'QC' }],
    });
    assert.equal(res.immediate, true, `${builtinPreset} must be immediate`);
    assert.equal(res.turn.phase, 'idle', `${builtinPreset} with /cmd must stay phase=idle`);
    assert.equal(res.turn.routeKind, 'none', `${builtinPreset} with /cmd must stay routeKind=none`);
    assert.deepEqual(res.turn.mountedSkills, [], `${builtinPreset} with /cmd must mount zero domain capsules`);
  }
});

test('Slice 8 regression: .wb-dm-popover explicitly resets gap-0 so it does not inherit .wb-portal-popover gap-2.5', () => {
  const css = readFileSync(resolve(RESOLVE_DIR, '../styles/workbench.css'), 'utf8');
  const dmPopoverMatch = /\.wb-dm-popover\s*\{([^}]*)\}/.exec(css);
  assert.ok(dmPopoverMatch, 'expected .wb-dm-popover rule in workbench.css');
  assert.match(dmPopoverMatch[1], /\bgap-0\b|gap\s*:\s*0\b/, '.wb-dm-popover must explicitly set gap-0 / gap: 0');
});
