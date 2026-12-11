import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EMPTY_CANVAS_TIPS,
  EMPTY_CANVAS_TIPS_INITIAL_INDEX,
  selectEmptyCanvasTip,
  stepEmptyCanvasTip,
} from './empty-canvas-tips.ts';
import { getPhytorySkillMetadata } from '../../../packages/workbench-protocols/src/phytory-skills-catalog.mjs';
import { useWorkbench } from '../store.ts';
import { isInlineThoughtDraft, launchInlineThoughtOnCanvas, openThoughtDraft } from './canvas-draft-store.ts';
import { detectSlashQuery } from './canvas-slash-skills.ts';
import { emptyHistory } from './history.ts';

test('EMPTY_CANVAS_TIPS has exact 4 upstream methodology skills in fixed order with canonical copy and trailing-space draftText', () => {
  assert.equal(EMPTY_CANVAS_TIPS_INITIAL_INDEX, 0);
  assert.deepEqual(
    EMPTY_CANVAS_TIPS.map((tip) => tip.skill),
    ['ask-phytory', 'wayfinder', 'grill-with-docs', 'triage'],
  );

  assert.deepEqual(EMPTY_CANVAS_TIPS[0], {
    skill: 'ask-phytory',
    command: '/ask-phytory',
    draftText: '/ask-phytory ',
    headline: '不确定从哪一步切入？描述现状，匹配直达入口',
    description: '只读评估当前任务并推荐 1–3 个合适入口，不修改任何本地文件。',
    actionLabel: '以此起草',
  });
  assert.deepEqual(EMPTY_CANVAS_TIPS[1], {
    skill: 'wayfinder',
    command: '/wayfinder',
    draftText: '/wayfinder ',
    headline: '推进跨会话开放课题，梳理探索地图与待解问题',
    description: '拆出调研与原型决策票，同时锁定当前阶段的超出范围边界。',
    actionLabel: '以此起草',
  });
  assert.deepEqual(EMPTY_CANVAS_TIPS[2], {
    skill: 'grill-with-docs',
    command: '/grill-with-docs',
    draftText: '/grill-with-docs ',
    headline: '打磨单会话设计方案，同步沉淀术语与架构决策',
    description: '通过多轮压力追问检验方案边界，并同步更新 GLOSSARY 与 ADR。',
    actionLabel: '以此起草',
  });
  assert.deepEqual(EMPTY_CANVAS_TIPS[3], {
    skill: 'triage',
    command: '/triage',
    draftText: '/triage ',
    headline: '收纳外部线索或异常反馈，先查重再分诊立项',
    description: '把合作者请求或问题线索整理为接诊单，或沉淀进排除记忆。',
    actionLabel: '以此起草',
  });

  for (const tip of EMPTY_CANVAS_TIPS) {
    assert.equal(tip.draftText, `${tip.command} `);
    assert.equal(tip.draftText.endsWith(' '), true);
    assert.equal(tip.draftText.trim(), tip.command);
    const meta = getPhytorySkillMetadata(tip.skill);
    assert.ok(meta, `Expected ${tip.skill} to exist in PHYTORY_SKILLS_CATALOG`);
    assert.equal(meta.role, 'methodology');
    assert.ok(
      meta.category === 'router' || meta.category === 'planning',
      `Expected upstream methodology category (router/planning), got ${meta.category}`,
    );
  }
});

test('stepEmptyCanvasTip wraps around [0, 3] and selectEmptyCanvasTip safely clamps out-of-bounds, non-integer, and NaN inputs', () => {
  assert.equal(stepEmptyCanvasTip(0, 1), 1);
  assert.equal(stepEmptyCanvasTip(1, 1), 2);
  assert.equal(stepEmptyCanvasTip(3, 1), 0);
  assert.equal(stepEmptyCanvasTip(0, -1), 3);
  assert.equal(stepEmptyCanvasTip(2, -1), 1);
  assert.equal(stepEmptyCanvasTip(1, 4), 1);
  assert.equal(stepEmptyCanvasTip(1, -5), 0);
  assert.equal(stepEmptyCanvasTip(Number.NaN, 1), 1);

  assert.equal(selectEmptyCanvasTip(0), 0);
  assert.equal(selectEmptyCanvasTip(3), 3);
  assert.equal(selectEmptyCanvasTip(-1), 0);
  assert.equal(selectEmptyCanvasTip(99), 3);
  assert.equal(selectEmptyCanvasTip(1.8), 1);
  assert.equal(selectEmptyCanvasTip(Number.NaN), 0);
  assert.equal(selectEmptyCanvasTip(Number.POSITIVE_INFINITY), 0);
  assert.equal(selectEmptyCanvasTip(Number.NEGATIVE_INFINITY), 0);
});

test('openThoughtDraft with initialText creates inline root Thought Node preserving trailing space without workspaceInitPrompt or slash menu trigger', (t) => {
  t.after(() => {
    useWorkbench.setState({
      workspaceInitPrompt: null,
      nodes: [],
      edges: [],
      selectedId: null,
      selectedIds: [],
      focusRequest: null,
    });
  });

  for (const tip of EMPTY_CANVAS_TIPS) {
    useWorkbench.setState({
      ready: true,
      source: 'project',
      projectId: 'proj-empty-tips',
      projectName: '空白提示测试',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      phytoryWorkspaceId: null,
      phytorySnapshot: null,
      workspaceInitPrompt: null,
      nodes: [],
      edges: [],
      selectedId: null,
      selectedIds: [],
      focusRequest: null,
      history: emptyHistory(),
    });

    const nodeId = openThoughtDraft({ initialText: tip.draftText });
    const state = useWorkbench.getState();
    const created = state.nodes.find((item) => item.id === nodeId);
    assert.ok(created, `Expected thought draft node for ${tip.skill}`);
    assert.equal(created.data.kind, 'thought');
    assert.equal(isInlineThoughtDraft(created.data.questionDraft), true);
    assert.equal(created.data.questionDraft?.intent, 'root');
    assert.equal(created.data.questionDraft?.branchDraftText, tip.draftText);
    assert.equal(created.data.questionDraft?.question, tip.draftText);
    assert.equal(state.selectedId, nodeId);
    assert.equal(state.focusRequest?.id, nodeId);
    assert.equal(state.focusRequest?.draftInput, true);
    assert.equal(state.workspaceInitPrompt, null);
    assert.equal(detectSlashQuery(tip.draftText, tip.draftText.length), null);
  }
});

test('launchInlineThoughtOnCanvas skips workspaceInitPrompt on auto-created canvas when initialText is supplied', async (t) => {
  const originalCreateCanvas = useWorkbench.getState().createCanvas;
  const createCanvasCalls: Array<{ name?: string; options?: { skipWorkspaceInitPrompt?: boolean } }> = [];

  t.after(() => {
    useWorkbench.setState({
      createCanvas: originalCreateCanvas,
      workspaceInitPrompt: null,
      nodes: [],
      edges: [],
      selectedId: null,
      selectedIds: [],
      focusRequest: null,
      projectId: null,
    });
  });

  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: null,
    projectName: null,
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    phytoryWorkspaceId: null,
    phytorySnapshot: null,
    workspaceInitPrompt: null,
    nodes: [],
    edges: [],
    selectedId: null,
    selectedIds: [],
    focusRequest: null,
    history: emptyHistory(),
    createCanvas: async (name, options) => {
      createCanvasCalls.push({ name, options });
      if (!options?.skipWorkspaceInitPrompt) {
        useWorkbench.setState({
          workspaceInitPrompt: {
            mode: 'bind',
            command: 'init-workspace',
            reason: '未绑定工作区',
          },
        });
      }
      useWorkbench.setState({ projectId: 'proj-created', source: 'project' });
      return 'proj-created';
    },
  });

  const draftId = await launchInlineThoughtOnCanvas({ initialText: '/ask-phytory ' });
  assert.ok(draftId);
  assert.deepEqual(createCanvasCalls[0], {
    name: undefined,
    options: { skipWorkspaceInitPrompt: true },
  });
  assert.equal(useWorkbench.getState().workspaceInitPrompt, null);
  const createdNode = useWorkbench.getState().nodes.find((item) => item.id === draftId);
  assert.equal(createdNode?.data.questionDraft?.branchDraftText, '/ask-phytory ');

  // Without initialText (top CTA), createCanvas keeps default prompt behavior
  useWorkbench.setState({ projectId: null, nodes: [], workspaceInitPrompt: null });
  const blankDraftId = await launchInlineThoughtOnCanvas();
  assert.ok(blankDraftId);
  assert.deepEqual(createCanvasCalls[1], {
    name: undefined,
    options: undefined,
  });
  assert.equal(useWorkbench.getState().workspaceInitPrompt?.command, 'init-workspace');
});
