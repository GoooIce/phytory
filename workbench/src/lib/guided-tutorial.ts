import type { WorkbenchEdge, WorkbenchGraph, WorkbenchNode, WorkbenchNodeData } from './model.ts';
import type { SavedCanvasView } from './canvas-composed-view.ts';

export interface GuidedTutorialStep {
  readonly id: string;
  readonly title: string;
  readonly titleEn: string;
  readonly landmarkNodeId: string;
  readonly description: string;
  readonly descriptionEn: string;
  readonly recommendedZoom?: number;
}

export const GUIDED_TUTORIAL_STEPS: readonly GuidedTutorialStep[] = [
  {
    id: 'step-1',
    title: '思维提问与分支',
    titleEn: 'Thought prompts & branching',
    landmarkNodeId: 'tut-frame-1',
    description: '退出教程回到你的画布后，在空白处右键或使用画布工具栏「新建对话」开始提问；可在工具栏切换全局默认执行通道，或右键单卡按需覆盖模型以做分支对比。',
    descriptionEn: 'After exiting the tutorial to your canvas, right-click empty space or use “New chat” in the canvas toolbar to start; switch the default execution channel in the toolbar or right-click a card to override its model for branch comparisons.',
  },
  {
    id: 'step-2',
    title: '引用资料导入与连线引用',
    titleEn: 'Reference sources & citation links',
    landmarkNodeId: 'tut-frame-2',
    description: '将本地便签、文档或表格拖入画布，连线即可作为对话上下文；点击引用资料卡底部「基于此引用资料提问」可快速发起关联追问。',
    descriptionEn: 'Drop local notes, documents, or tables onto the canvas and connect them as conversation context; click “Ask from this reference” at the bottom of a reference card for a linked follow-up.',
  },
  {
    id: 'step-3',
    title: '区域框与语义缩放',
    titleEn: 'Frames & semantic zoom',
    landmarkNodeId: 'tut-frame-3',
    description: '用区域框归纳主题并成组拖拽；缩放画布时自动在「工作档」与「概览档」之间平滑切换，全局结构一目了然。',
    descriptionEn: 'Group related nodes inside a frame to move them together; zooming smoothly switches between Work and Overview tiers so global structure stays clear.',
    recommendedZoom: 0.55,
  },
  {
    id: 'step-4',
    title: '/技能、转为工作项与组合视图',
    titleEn: '/Skills, work items & composed views',
    landmarkNodeId: 'tut-frame-4',
    description: '在输入框键入 / 调用技能，右键将好想法转为工作项，或在组合视图节点中集中审阅多块结构化结论。',
    descriptionEn: 'Type / in the input box to invoke skills, right-click promising ideas to convert them into work items, or review structured multi-block findings in a composed view node.',
  },
];

const ISO = '2026-01-01T00:00:00.000Z';

function makeTutorialNode(
  id: string,
  kind: WorkbenchNodeData['kind'],
  position: { x: number; y: number },
  overrides: Partial<WorkbenchNodeData> & { width?: number; height?: number },
): WorkbenchNode {
  const { width, height, ...dataOverrides } = overrides;
  return {
    id,
    position,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    data: {
      kind,
      question: '',
      response: '',
      summary: '',
      topic: '',
      branchContext: '',
      instruction: '',
      linkTitle: '',
      linkUrl: '',
      attachmentNames: [],
      tokenCount: 120,
      highlightCount: 0,
      highlights: [],
      isRoot: false,
      isBranch: false,
      isEvaluator: false,
      isCollapsed: false,
      archived: false,
      importSource: false,
      frameColor: 'neutral',
      frameCarry: true,
      evidence: null,
      evidenceSummary: '',
      createdAt: ISO,
      modifiedAt: ISO,
      ...dataOverrides,
    },
  };
}

function makeTutorialEdge(
  id: string,
  source: string,
  target: string,
  overrides: Partial<WorkbenchEdge['data']> = {},
): WorkbenchEdge {
  return {
    id,
    source,
    target,
    data: {
      isCrossLink: false,
      isWatch: false,
      isBranchFromSelection: false,
      ...overrides,
    },
  };
}

function makeTutorialComposedView(): SavedCanvasView {
  return {
    version: 1,
    mode: 'static',
    projectId: 'guided-tutorial',
    ownerNodeId: 'tut-node-4-thought',
    viewId: 'tut-composed-overview',
    declarations: [
      {
        nodeId: 'tut-node-4-thought',
        attemptId: 'tut-attempt-1',
        sessionId: 'tut-session-1',
        requestId: 'tut-node-4-thought',
        userMessageId: 'tut-msg-1',
        turn: 1,
        turnSeq: 1,
        callId: 'tut-call-1',
        callSeq: 1,
        resultSeq: 2,
        declaration: {
          view_id: 'tut-composed-overview',
          layout: 'column',
          components: [
            {
              id: 'tut-block-summary',
              kind: 'summary',
              source: { type: 'inline' },
              title: '核心结论摘要',
              markdown: '组合视图节点将多块结构化结果集中呈现于画布，区块顺序与撤下操作统一收纳在右侧详情抽屉。',
            },
            {
              id: 'tut-block-checklist',
              kind: 'checklist',
              source: { type: 'inline' },
              title: '工作台实践清单',
              markdown: '- 已完成主线提问与多模型分支对比\n- 已通过引用资料连线注入本地参考文档\n- 已明确组合视图为只读投影，追问自动溯源底层源节点',
            },
          ],
        },
      },
    ],
  };
}

export function buildGuidedTutorialGraph(): WorkbenchGraph {
  const nodes: WorkbenchNode[] = [
    // Step 1: 思维提问与分支（左 -> 右自然 DAG 流向）
    makeTutorialNode('tut-frame-1', 'frame', { x: 40, y: 40 }, {
      width: 900,
      height: 360,
      frameColor: 'neutral',
      question: '1. 思维提问与分支',
    }),
    makeTutorialNode('tut-node-1-root', 'thought', { x: 80, y: 112 }, {
      isRoot: true,
      displayTitle: '边界：缓存失效边界与重试策略',
      titleSource: 'user',
      question: '如何整理当前缓存层的失效边界与重试策略？',
      response: '建议按三层边界拆分：内存热缓存采用短 TTL，本地 WAL 负责写入缓冲，对象存储作为冷备兜底。',
      summary: '三层缓存边界与重试分层建议。',
      topic: '缓存策略',
      dshTurnState: 'completed',
    }),
    makeTutorialNode('tut-node-1-branch', 'thought', { x: 520, y: 112 }, {
      isBranch: true,
      displayTitle: '对比：深度推理评估高并发锁冲突',
      titleSource: 'user',
      question: '换用深度推理模型评估高并发锁冲突风险',
      response: '右键单卡可临时覆盖本节点模型，与主线并行对比不同模型的推理深度，并在卡头以轻量徽章标明覆盖。',
      summary: '单卡覆盖模型进行分支对比。',
      topic: '并发评估',
      dshModel: 'deepseek-r1',
      dshTurnState: 'completed',
    }),

    // Step 2: 引用资料导入与连线引用
    makeTutorialNode('tut-frame-2', 'frame', { x: 1000, y: 40 }, {
      width: 900,
      height: 360,
      frameColor: 'blue',
      question: '2. 引用资料导入与连线引用',
    }),
    makeTutorialNode('tut-node-2-note', 'note', { x: 1040, y: 112 }, {
      question: '# 接口契约速查\n- 鉴权统一使用本地令牌\n- 超时默认 30s，失败自动指数退避',
      topic: '参考便签',
      width: 380,
      height: 190,
    }),
    makeTutorialNode('tut-node-2-question', 'thought', { x: 1480, y: 112 }, {
      isBranch: true,
      displayTitle: '梳理：接口契约易漏测边界场景',
      titleSource: 'user',
      question: '结合左侧接口契约，梳理最容易漏测的边界场景',
      response: '拖入便签、文档或 CSV 表格后，连线即可自动成为提问上下文；也可点击引用资料卡底部「基于此引用资料提问」一键拉起追问。',
      summary: '连线引用本地资料发起定向追问。',
      topic: '资料追问',
      dshTurnState: 'completed',
    }),

    // Step 3: 区域框与语义缩放
    makeTutorialNode('tut-frame-3', 'frame', { x: 40, y: 460 }, {
      width: 900,
      height: 360,
      frameColor: 'amber',
      question: '3. 区域框与语义缩放',
    }),
    makeTutorialNode('tut-node-3-cluster-a', 'thought', { x: 80, y: 532 }, {
      displayTitle: '方案：架构边界定稿',
      titleSource: 'user',
      question: '阶段一：架构边界定稿',
      response: '将相关节点归入同一区域框，开启携带开关后可整组移动；缩小画布时区域框标题自动抬升为空间地标。',
      summary: '区域框归纳与概览档地标。',
      topic: '架构定稿',
      dshTurnState: 'completed',
    }),
    makeTutorialNode('tut-node-3-cluster-b', 'thought', { x: 520, y: 532 }, {
      isBranch: true,
      displayTitle: '验证：确定性门禁与验收',
      titleSource: 'user',
      question: '阶段二：确定性门禁与验收',
      response: '在概览档快速浏览拓扑全局，放大回到工作档即可精读正文或点击「详情 / 全屏」深入审阅。',
      summary: '双档语义缩放与精读入口。',
      topic: '验收门禁',
      dshTurnState: 'completed',
    }),

    // Step 4: /技能、转为工作项与组合视图
    makeTutorialNode('tut-frame-4', 'frame', { x: 1000, y: 460 }, {
      width: 960,
      height: 400,
      frameColor: 'neutral',
      question: '4. /技能、转为工作项与组合视图',
    }),
    makeTutorialNode('tut-node-4-thought', 'thought', { x: 1040, y: 532 }, {
      displayTitle: '方案：/to-spec 规格与组合视图',
      titleSource: 'user',
      question: '/to-spec 将当前讨论沉淀为可验收规格并生成组合视图',
      response: '输入 / 可调用方法论与专项技能；右键任意思维节点可转为工作项，保留原探索分支与溯源边。',
      summary: '斜杠技能与转为工作项入口。',
      topic: '技能编排',
      dshTurnState: 'completed',
    }),
    makeTutorialNode('tut-node-4-composed', 'thought', { x: 1480, y: 532 }, {
      displayTitle: '总结：架构评审组合视图',
      titleSource: 'user',
      question: '架构评审组合视图',
      topic: '组合视图',
      canvasResearchView: makeTutorialComposedView(),
    }),
  ];

  const edges: WorkbenchEdge[] = [
    makeTutorialEdge('tut-edge-1', 'tut-node-1-root', 'tut-node-1-branch'),
    makeTutorialEdge('tut-edge-2', 'tut-node-2-note', 'tut-node-2-question', { isCrossLink: true }),
    makeTutorialEdge('tut-edge-3', 'tut-node-3-cluster-a', 'tut-node-3-cluster-b'),
    makeTutorialEdge('tut-edge-4', 'tut-node-4-thought', 'tut-node-4-composed', { isCrossLink: true }),
  ];

  return {
    nodes,
    edges,
    source: 'corpus',
    corpusId: 'guided-tutorial',
  };
}
