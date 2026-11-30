import type { WorkbenchGraph } from './types.js';

export interface GuidedTutorialStep {
  readonly id: string;
  readonly title: string;
  readonly landmarkNodeId: string;
  readonly description: string;
  readonly recommendedZoom?: number;
}

export const GUIDED_TUTORIAL_STEPS: readonly GuidedTutorialStep[] = [
  {
    id: 'step-1',
    title: '思维提问与分支',
    landmarkNodeId: 'tut-frame-1',
    description: '在空白处双击或右键新建对话，沿节点继续追问或分叉对比不同模型。',
  },
  {
    id: 'step-2',
    title: '材料导入与连线引用',
    landmarkNodeId: 'tut-frame-2',
    description: '将本地便签、文档或表格拖入画布，连线即可作为对话上下文，点击底部「基于此材料提问」快速发起追问。',
  },
  {
    id: 'step-3',
    title: '区域框与语义缩放',
    landmarkNodeId: 'tut-frame-3',
    description: '用区域框归纳主题；缩小时自动切换为概览档聚焦全局结构，放大回到工作档精读正文。',
    recommendedZoom: 0.55,
  },
  {
    id: 'step-4',
    title: '/技能、升格与组合视图',
    landmarkNodeId: 'tut-frame-4',
    description: '在输入框键入 / 调用技能，右键将好想法显式升格为工作项，或在组合视图节点中集中审阅多块结构化结论。',
  },
];

export function buildGuidedTutorialGraph(): WorkbenchGraph {
  return {
    nodes: [
      // Frame 1
      {
        id: 'tut-frame-1',
        type: 'frame',
        title: '1. 思维提问与分支',
        x: 80,
        y: 80,
        width: 440,
        height: 320,
        data: {
          color: 'emerald',
          collapsed: false,
        },
      },
      {
        id: 'tut-node-1-root',
        type: 'thought',
        title: '如何开始第一段对话？',
        x: 110,
        y: 140,
        width: 380,
        height: 120,
        data: {
          prompt: '请介绍本工作台的核心设计理念。',
          response: '本工作台通过无限画布、结构化连线与多模型调度，帮助您将灵感编排为结构化成果。',
          dshModel: 'harness/agent/standard',
          dshTurnState: 'success',
        },
      },
      {
        id: 'tut-node-1-branch',
        type: 'thought',
        title: '多模型对比追问',
        x: 110,
        y: 280,
        width: 380,
        height: 100,
        data: {
          prompt: '请用深度推理模型对比不同方案的性能边界。',
          response: '深度推理模型已介入，当前分支可独立对比不同参数与架构的收益。',
          dshModel: 'harness/agent/deepseek-r1',
          dshTurnState: 'success',
        },
      },

      // Frame 2
      {
        id: 'tut-frame-2',
        type: 'frame',
        title: '2. 材料导入与连线引用',
        x: 560,
        y: 80,
        width: 440,
        height: 320,
        data: {
          color: 'blue',
          collapsed: false,
        },
      },
      {
        id: 'tut-node-2-material',
        type: 'content',
        title: '参考材料：API规范速查.md',
        x: 590,
        y: 140,
        width: 380,
        height: 110,
        data: {
          contentType: 'markdown',
          workspacePath: 'docs/api-spec.md',
          contentSummary: '包含接口契约、鉴权标头与流式响应规范。',
        },
      },
      {
        id: 'tut-node-2-question',
        type: 'thought',
        title: '基于材料的定向提问',
        x: 590,
        y: 270,
        width: 380,
        height: 110,
        data: {
          prompt: '请总结上方材料中的鉴权要点。',
          response: '鉴权统一采用 Bearer Token 并在请求头携带。',
          dshTurnState: 'success',
        },
      },

      // Frame 3
      {
        id: 'tut-frame-3',
        type: 'frame',
        title: '3. 区域框与语义缩放',
        x: 80,
        y: 440,
        width: 440,
        height: 320,
        data: {
          color: 'amber',
          collapsed: false,
        },
      },
      {
        id: 'tut-node-3-cluster-a',
        type: 'thought',
        title: '主题模块 A：架构定义',
        x: 110,
        y: 500,
        width: 380,
        height: 110,
        data: {
          prompt: '定义领域模型边界。',
          response: '模块职责清晰，支持按语义缩放查看全景。',
          dshTurnState: 'success',
        },
      },
      {
        id: 'tut-node-3-cluster-b',
        type: 'thought',
        title: '主题模块 B：验证契约',
        x: 110,
        y: 630,
        width: 380,
        height: 110,
        data: {
          prompt: '设定测试门禁。',
          response: '自动化门禁全绿，支持快速演练。',
          dshTurnState: 'success',
        },
      },

      // Frame 4
      {
        id: 'tut-frame-4',
        type: 'frame',
        title: '4. /技能、升格与组合视图',
        x: 560,
        y: 440,
        width: 440,
        height: 320,
        data: {
          color: 'purple',
          collapsed: false,
        },
      },
      {
        id: 'tut-node-4-composed',
        type: 'content',
        title: '组合视图：多维结构报告',
        x: 590,
        y: 500,
        width: 380,
        height: 230,
        data: {
          contentType: 'researchView',
          canvasResearchView: {
            version: 1,
            mode: 'static',
            title: '多维结构报告',
            blocks: [
              {
                kind: 'summary',
                title: '核心结论摘要',
                markdown: '本组合视图聚合了多路模型推理与校验结果，支持一键审阅。',
              },
              {
                kind: 'checklist',
                title: '验收检查单',
                payload: {
                  items: [
                    { text: '领域中立无污染', checked: true },
                    { text: '只读导览不落盘', checked: true },
                    { text: '组合视图块渲染通过', checked: true },
                  ],
                },
              },
            ],
          },
        },
      },
    ],
    edges: [
      {
        id: 'tut-edge-1',
        sourceId: 'tut-node-1-root',
        targetId: 'tut-node-1-branch',
        label: '分支追问',
      },
      {
        id: 'tut-edge-2',
        sourceId: 'tut-node-2-material',
        targetId: 'tut-node-2-question',
        label: '引用材料',
      },
      {
        id: 'tut-edge-3',
        sourceId: 'tut-node-3-cluster-a',
        targetId: 'tut-node-3-cluster-b',
        label: '协同推进',
      },
    ],
    viewport: { x: 0, y: 0, zoom: 0.8 },
  };
}
