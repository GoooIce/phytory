import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeCardViewResponseFingerprint,
  sliceMarkdownForCardView,
  type CardInteractiveViewRecord,
} from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';
import {
  decodeGraph,
  encodeGraph,
  isCompletedThoughtNode,
  type WorkbenchEdge,
  type WorkbenchGraph,
  type WorkbenchNode,
} from './model.ts';
import { encodeProjectMutation } from './graph-storage.ts';
import { mergeCanvasValues, SharedCanvasConflictError } from './shared-canvas-merge.ts';
import { computeNodePremiseDrift, computePremiseDriftMap } from './premise-drift.ts';
import { compileExecutionContext } from './execution-context.ts';
import { parseSafeMarkdown } from './materials/safe-markdown.ts';
import { useWorkbench } from '../store.ts';

const LONGITUDINAL_ANSWER = [
  '初步看这是一份典型的纵向随访队列数据（UDS，共 218,535 行 × 1,736 个变量），同一受试者在不同访视时间点存在多次重复测量。因此分析时应优先考虑纵向模型，避免将每一行记录直接当作独立样本处理 [S1]。',
  '',
  '### 研究问题与候选方法',
  '',
  '| 研究问题 | 可考虑的方法 |',
  '| --- | --- |',
  '| 描述样本特征或诊断组差异 | 描述统计 / 回归调混杂 |',
  '| 认知评分等连续指标随访变化 | 线性混合效应模型 |',
  '| 二分类结局在随访中的变化 | 广义线性混合模型 / GEE |',
  '| 从基线到某事件时间（病情转归） | Cox 生存分析 |',
  '| 单指标对诊断的区分能力 | ROC / AUC |',
  '',
  '如果你现在还没有具体问题，我建议先从这条路线开始：',
  '',
  '1. 确认受试者唯一标识（NACCID）与随访时间变量（VISITYR / NACCVNUM），核查每人随访次数分布。',
  '2. 明确基线诊断分组（如正常对照、MCI、痴呆）与核心认知评分结局变量。',
  '3. 检查关键变量的缺失模式与异常编码（如 -4、99 等 NACC 特殊缺失值）。',
  '4. 绘制随访轨迹图（Spaghetti Plot）观察组间变化趋势与个体异质性。',
  '5. 构建包含随机截距与随机斜率的线性混合效应模型，并逐步纳入年龄、性别、受教育年限等协变量。',
  '',
  '有几点需要特别留意：UDS 数据存在版本迭代（V1–V3）导致的量表字段变更，跨版本合并前需统一变量映射；同时需留意失访偏倚对长期随访斜率估计的影响 [S1]。',
  '',
  '你告诉我主要结局是什么、想比较或预测什么、是否关注随访变化，我就可以帮你进一步收敛具体的模型设定与变量清单。',
].join('\n');

function buildNode(id: string, data: Record<string, unknown> = {}): WorkbenchNode {
  return decodeGraph({
    nodes: [{ id, position: { x: 40, y: 80 }, data }],
  })!.nodes[0];
}

test('legacy nodes without cardInteractiveView decode and round-trip losslessly, and malformed payloads fail closed', () => {
  const legacyRaw = {
    version: 1,
    state: {
      nodes: [
        {
          id: 'legacy-thought',
          position: { x: 10, y: 20 },
          data: {
            question: '旧画布问题',
            response: '旧画布完整回答正文',
            isCollapsed: false,
            unknownLegacyField: { keep: 42 },
          },
        },
        {
          id: 'malformed-card-view',
          position: { x: 200, y: 20 },
          data: {
            question: '含损坏交互视图记录的节点',
            response: '完整回答正文仍应保留',
            cardInteractiveView: {
              version: 1,
              mode: 'interactive',
              responseFingerprint: 'v1:12:abc',
              selectedBlocks: [], // invalid: interactive requires >=1 block
              driver: 'decisions',
            },
          },
        },
      ],
      edges: [],
    },
  };

  const decoded = decodeGraph(legacyRaw)!;
  const legacy = decoded.nodes.find(n => n.id === 'legacy-thought')!;
  const malformed = decoded.nodes.find(n => n.id === 'malformed-card-view')!;

  assert.equal('cardInteractiveView' in legacy.data, false);
  assert.equal(legacy.data.response, '旧画布完整回答正文');
  assert.equal('cardInteractiveView' in malformed.data, false);
  assert.equal(malformed.data.response, '完整回答正文仍应保留');

  // Re-encoding untouched legacy node does not inject cardInteractiveView or drop unknownLegacyField
  const movedGraph: WorkbenchGraph = {
    source: 'project',
    projectId: 'p-legacy',
    nodes: decoded.nodes.map(n => (n.id === 'legacy-thought' ? { ...n, position: { x: 80, y: 90 } } : n)),
    edges: [],
  };
  const patched = encodeProjectMutation(movedGraph, decoded);
  const patchedLegacy = (patched.state as { nodes: Array<{ id: string; data: Record<string, unknown> }> }).nodes
    .find(n => n.id === 'legacy-thought')!;
  assert.equal('cardInteractiveView' in patchedLegacy.data, false);
  assert.deepEqual(patchedLegacy.data.unknownLegacyField, { keep: 42 });
});

test('cardInteractiveView round-trips cleanly on free Thought Nodes and is stripped from Work-Item, phytoryRegion, and Composed View nodes', () => {
  const fp = computeCardViewResponseFingerprint(LONGITUDINAL_ANSWER);
  const validRecord: CardInteractiveViewRecord = {
    version: 1,
    mode: 'interactive',
    responseFingerprint: fp,
    selectedBlocks: [
      { blockId: 'B0', widgetKind: 'option_matrix' },
      { blockId: 'B3', widgetKind: 'followup_choices' },
    ],
    driver: 'decisions',
    model: 'magpie/decision-router',
    decidedAt: '2026-12-03T09:30:00.000Z',
    localState: {
      selectedOptionKeys: ['row-1'],
      checkedStepIndices: [0, 2],
      expandedCalloutIds: ['B2'],
    },
  };

  const raw = {
    version: 1,
    state: {
      nodes: [
        {
          id: 'free-thought',
          position: { x: 0, y: 0 },
          data: {
            question: '我用什么方法来分析这些数据比较合适？',
            response: LONGITUDINAL_ANSWER,
            dshTurnState: 'completed',
            cardInteractiveView: validRecord,
            unknownKeep: 'stay',
          },
        },
        {
          id: 'work-item-1',
          position: { x: 200, y: 0 },
          data: {
            stepKind: 'thought',
            workItemId: 'ticket-134',
            cardInteractiveView: validRecord,
          },
        },
        {
          id: 'region-1',
          position: { x: 400, y: 0 },
          data: {
            stepKind: 'frame',
            phytoryRegionId: 'region-spec-133',
            cardInteractiveView: validRecord,
          },
        },
        {
          id: 'composed-view-1',
          position: { x: 600, y: 0 },
          data: {
            stepKind: 'thought',
            question: '组合视图节点',
            canvasResearchView: { version: 1, blocks: [] },
            cardInteractiveView: validRecord,
          },
        },
        {
          id: 'note-1',
          position: { x: 800, y: 0 },
          data: {
            stepKind: 'note',
            question: '普通便签',
            cardInteractiveView: validRecord,
          },
        },
      ],
      edges: [],
    },
  };

  const decoded = decodeGraph(raw)!;
  const freeNode = decoded.nodes.find(n => n.id === 'free-thought')!;
  assert.deepEqual(freeNode.data.cardInteractiveView, validRecord);

  // Decode strips cardInteractiveView on all disallowed node categories
  for (const disallowedId of ['work-item-1', 'region-1', 'composed-view-1', 'note-1']) {
    const node = decoded.nodes.find(n => n.id === disallowedId)!;
    assert.equal(node.data.cardInteractiveView, undefined, `${disallowedId} must strip cardInteractiveView on decode`);
  }

  // Even if mutated in memory, encodeGraph & encodeProjectMutation omit/strip cardInteractiveView on disallowed nodes
  const mutatedNodes: WorkbenchNode[] = decoded.nodes.map(node => {
    if (node.id === 'free-thought') {
      return {
        ...node,
        data: {
          ...node.data,
          cardInteractiveView: {
            ...validRecord,
            mode: 'compact_text',
            localState: { selectedOptionKeys: ['row-1', 'row-2'] },
          },
        },
      };
    }
    return {
      ...node,
      data: {
        ...node.data,
        cardInteractiveView: validRecord,
      },
    };
  });

  const encoded = encodeGraph({ nodes: mutatedNodes, edges: [] }, decoded);
  const encodedNodes = (encoded.state as { nodes: Array<{ id: string; data: Record<string, unknown> }> }).nodes;
  for (const disallowedId of ['work-item-1', 'region-1', 'composed-view-1', 'note-1']) {
    const row = encodedNodes.find(n => n.id === disallowedId)!;
    assert.equal('cardInteractiveView' in row.data, false, `${disallowedId} must never persist cardInteractiveView in encodeGraph`);
  }

  const encodedFree = encodedNodes.find(n => n.id === 'free-thought')!;
  assert.deepEqual(encodedFree.data.cardInteractiveView, {
    ...validRecord,
    mode: 'compact_text',
    localState: { selectedOptionKeys: ['row-1', 'row-2'] },
  });

  // encodeProjectMutation also strips illegal pre-existing cardInteractiveView from disallowed nodes and preserves unknownKeep
  const patched = encodeProjectMutation(
    { source: 'project', projectId: 'p1', nodes: mutatedNodes, edges: [] },
    decoded,
  );
  const patchedNodes = (patched.state as { nodes: Array<{ id: string; data: Record<string, unknown> }> }).nodes;
  for (const disallowedId of ['work-item-1', 'region-1', 'composed-view-1', 'note-1']) {
    const row = patchedNodes.find(n => n.id === disallowedId)!;
    assert.equal('cardInteractiveView' in row.data, false, `${disallowedId} must strip cardInteractiveView in encodeProjectMutation`);
  }
  const patchedFree = patchedNodes.find(n => n.id === 'free-thought')!;
  assert.equal(patchedFree.data.unknownKeep, 'stay');
  assert.equal((patchedFree.data.cardInteractiveView as CardInteractiveViewRecord).mode, 'compact_text');

  // Clearing cardInteractiveView on free Thought Node deletes the persisted key cleanly
  const clearedNodes = decoded.nodes.map(node => {
    if (node.id !== 'free-thought') return node;
    const nextData = { ...node.data };
    delete nextData.cardInteractiveView;
    return { ...node, data: nextData };
  });
  const patchedCleared = encodeProjectMutation(
    { source: 'project', projectId: 'p1', nodes: clearedNodes, edges: [] },
    decoded,
  );
  const clearedFree = (patchedCleared.state as { nodes: Array<{ id: string; data: Record<string, unknown> }> }).nodes
    .find(n => n.id === 'free-thought')!;
  assert.equal('cardInteractiveView' in clearedFree.data, false);
  assert.equal(clearedFree.data.response, LONGITUDINAL_ANSWER);
});

test('shared-canvas-merge preserves cardInteractiveView across concurrent edits, merges disjoint localState and decidedAt, and conflicts on divergent mode', () => {
  const fp = computeCardViewResponseFingerprint(LONGITUDINAL_ANSWER);
  const base: {
    'thoughtdag:project:p1': {
      version: number;
      state: {
        nodes: Array<{
          id: string;
          position: { x: number; y: number };
          data: {
            question: string;
            response: string;
            isCollapsed: boolean;
            modifiedAt: string;
            cardInteractiveView?: CardInteractiveViewRecord;
          };
        }>;
        edges: unknown[];
      };
    };
  } = {
    'thoughtdag:project:p1': {
      version: 1,
      state: {
        nodes: [
          {
            id: 'n1',
            position: { x: 10, y: 20 },
            data: {
              question: '我用什么方法来分析这些数据比较合适？',
              response: LONGITUDINAL_ANSWER,
              isCollapsed: false,
              modifiedAt: '2026-12-03T08:00:00.000Z',
            },
          },
        ],
        edges: [],
      },
    },
  };

  // 1. Legacy node without cardInteractiveView: local adds cardInteractiveView while remote moves & collapses node
  const localAdd = structuredClone(base);
  Object.assign(localAdd['thoughtdag:project:p1'].state.nodes[0].data, {
    cardInteractiveView: {
      version: 1,
      mode: 'interactive',
      responseFingerprint: fp,
      selectedBlocks: [{ blockId: 'B0', widgetKind: 'option_matrix' }],
      driver: 'decisions',
      model: 'magpie/decision-router',
      decidedAt: '2026-12-03T09:00:00.000Z',
      localState: { selectedOptionKeys: ['row-1'] },
    },
    modifiedAt: '2026-12-03T09:00:00.000Z',
  });
  const remoteMove = structuredClone(base);
  remoteMove['thoughtdag:project:p1'].state.nodes[0].position.x = 240;
  remoteMove['thoughtdag:project:p1'].state.nodes[0].data.isCollapsed = true;
  remoteMove['thoughtdag:project:p1'].state.nodes[0].data.modifiedAt = '2026-12-03T08:30:00.000Z';

  const merged1 = mergeCanvasValues(base, localAdd, remoteMove);
  const decoded1 = decodeGraph(merged1['thoughtdag:project:p1'])!;
  assert.equal(decoded1.nodes[0].position.x, 240);
  assert.equal(decoded1.nodes[0].data.isCollapsed, true);
  assert.equal(decoded1.nodes[0].data.cardInteractiveView?.mode, 'interactive');
  assert.deepEqual(decoded1.nodes[0].data.cardInteractiveView?.localState, { selectedOptionKeys: ['row-1'] });

  // 2. Concurrent identical auto-decision with different valid decidedAt timestamps + disjoint localState fields merge cleanly
  const remoteSameDecision = structuredClone(localAdd);
  remoteSameDecision['thoughtdag:project:p1'].state.nodes[0].data.cardInteractiveView!.decidedAt = '2026-12-03T09:05:00.000Z';
  remoteSameDecision['thoughtdag:project:p1'].state.nodes[0].data.cardInteractiveView!.localState = {
    checkedStepIndices: [0, 1],
  };
  const merged2 = mergeCanvasValues(base, localAdd, remoteSameDecision);
  const decoded2 = decodeGraph(merged2['thoughtdag:project:p1'])!;
  assert.equal(decoded2.nodes[0].data.cardInteractiveView?.decidedAt, '2026-12-03T09:05:00.000Z');
  assert.deepEqual(decoded2.nodes[0].data.cardInteractiveView?.localState, {
    selectedOptionKeys: ['row-1'],
    checkedStepIndices: [0, 1],
  });

  // 3. Divergent concurrent mode edits conflict cleanly with exact JSON Pointer path
  const baseWithView = structuredClone(localAdd);
  const localCompact = structuredClone(baseWithView);
  localCompact['thoughtdag:project:p1'].state.nodes[0].data.cardInteractiveView!.mode = 'compact_text';
  const remoteDeleted = structuredClone(baseWithView);
  delete remoteDeleted['thoughtdag:project:p1'].state.nodes[0].data.cardInteractiveView;
  assert.throws(
    () => mergeCanvasValues(baseWithView, localCompact, remoteDeleted),
    (err: unknown) => err instanceof SharedCanvasConflictError
      && err.paths.includes('/thoughtdag:project:p1/state/nodes/n1/data/cardInteractiveView'),
  );
});

test('updating cardInteractiveView on a completed Thought Node does not mutate response, spawn replay, or trigger downstream Premise Drift', () => {
  const fp = computeCardViewResponseFingerprint(LONGITUDINAL_ANSWER);
  const upstream = buildNode('up-completed', {
    kind: 'thought',
    question: '我用什么方法来分析这些数据比较合适？',
    response: LONGITUDINAL_ANSWER,
    dshTurnState: 'completed',
  });
  const downCarry = buildNode('down-carry', {
    kind: 'thought',
    question: '沿着线性混合效应模型进一步细化协变量选择',
    response: '建议纳入年龄、性别与受教育年限作为固定效应。',
    dshTurnState: 'completed',
    turnProvenance: {
      version: 1,
      capturedAt: '2026-12-03T09:00:00.000Z',
      carryParentNodeId: 'up-completed',
      strategyKind: 'continue',
      nodes: [{ nodeId: 'up-completed', passMode: 'session-carry', title: '我用什么方法来分析这些数据比较合适？' }],
      materials: [],
      inlineWorkspaceMentions: [],
    },
  });
  const downCite = buildNode('down-cite', {
    kind: 'thought',
    question: '汇总纵向建模方案',
    response: '核心路线为 LMM + 失访敏感性分析。',
    dshTurnState: 'completed',
    turnProvenance: {
      version: 1,
      capturedAt: '2026-12-03T09:05:00.000Z',
      strategyKind: 'fresh',
      nodes: [{ nodeId: 'up-completed', passMode: 'output-citation', title: '我用什么方法来分析这些数据比较合适？' }],
      materials: [],
      inlineWorkspaceMentions: [],
    },
  });
  const workItem = buildNode('wi-1', {
    kind: 'thought',
    workItemId: 'ticket-134',
    question: '真源工作项',
  });
  const edges: WorkbenchEdge[] = [
    { id: 'e-carry', source: 'up-completed', target: 'down-carry', data: { contextPassMode: 'session-carry' } },
    { id: 'e-cite', source: 'up-completed', target: 'down-cite', data: { contextPassMode: 'output-citation' } },
  ];

  assert.equal(isCompletedThoughtNode(upstream), true);

  useWorkbench.setState({
    nodes: [upstream, downCarry, downCite, workItem],
    edges,
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
  });

  // 1. Auto-upgrade to Card Interactive View
  useWorkbench.getState().updateNodeData('up-completed', {
    cardInteractiveView: {
      version: 1,
      mode: 'interactive',
      responseFingerprint: fp,
      selectedBlocks: [
        { blockId: 'B0', widgetKind: 'option_matrix' },
        { blockId: 'B1', widgetKind: 'action_checklist' },
      ],
      driver: 'decisions',
      model: 'magpie/decision-router',
      decidedAt: '2026-12-03T09:30:00.000Z',
    },
  }, false);

  // 2. Local interactions: tick steps, select options, expand callout
  useWorkbench.getState().updateNodeData('up-completed', {
    cardInteractiveView: {
      version: 1,
      mode: 'interactive',
      responseFingerprint: fp,
      selectedBlocks: [
        { blockId: 'B0', widgetKind: 'option_matrix' },
        { blockId: 'B1', widgetKind: 'action_checklist' },
      ],
      driver: 'decisions',
      model: 'magpie/decision-router',
      decidedAt: '2026-12-03T09:30:00.000Z',
      localState: {
        selectedOptionKeys: ['row-1', 'row-3'],
        checkedStepIndices: [0, 1, 2],
        expandedCalloutIds: ['B2'],
      },
    },
  }, false);

  // 3. Toggle to compact_text and back
  useWorkbench.getState().updateNodeData('up-completed', {
    cardInteractiveView: {
      version: 1,
      mode: 'compact_text',
      responseFingerprint: fp,
      selectedBlocks: [
        { blockId: 'B0', widgetKind: 'option_matrix' },
        { blockId: 'B1', widgetKind: 'action_checklist' },
      ],
      driver: 'decisions',
      localState: {
        selectedOptionKeys: ['row-1', 'row-3'],
        checkedStepIndices: [0, 1, 2],
      },
    },
  }, false);

  // 4. Attempting to patch cardInteractiveView onto a Work-Item Projection Node is ignored
  useWorkbench.getState().updateNodeData('wi-1', {
    cardInteractiveView: {
      version: 1,
      mode: 'interactive',
      responseFingerprint: fp,
      selectedBlocks: [{ blockId: 'B0', widgetKind: 'option_matrix' }],
      driver: 'decisions',
    },
  }, false);

  const stateAfter = useWorkbench.getState();
  assert.equal(stateAfter.nodes.length, 4, 'must NOT spawn any Comparative Replay sibling');
  const updatedUp = stateAfter.nodes.find(n => n.id === 'up-completed')!;
  assert.equal(updatedUp.data.question, upstream.data.question);
  assert.equal(updatedUp.data.response, LONGITUDINAL_ANSWER);
  assert.equal(updatedUp.data.replayOf, undefined);
  assert.equal(updatedUp.data.cardInteractiveView?.mode, 'compact_text');
  assert.deepEqual(updatedUp.data.cardInteractiveView?.localState, {
    selectedOptionKeys: ['row-1', 'row-3'],
    checkedStepIndices: [0, 1, 2],
  });
  assert.equal(stateAfter.nodes.find(n => n.id === 'wi-1')?.data.cardInteractiveView, undefined);

  // 5. Premise Drift MUST stay completely clean across both session-carry and output-citation downstream nodes
  const driftMap = computePremiseDriftMap(stateAfter.nodes, stateAfter.edges);
  assert.equal(driftMap.get('down-carry')?.drifted, false);
  assert.deepEqual(driftMap.get('down-carry')?.sources, []);
  assert.equal(driftMap.get('down-cite')?.drifted, false);
  assert.deepEqual(driftMap.get('down-cite')?.sources, []);
  assert.equal(computeNodePremiseDrift('down-cite', stateAfter.nodes, stateAfter.edges).drifted, false);
});

test('Output Citation always reads the complete immutable response regardless of cardInteractiveView mode or selectedBlocks', () => {
  const fp = computeCardViewResponseFingerprint(LONGITUDINAL_ANSWER);
  const interactiveNode = buildNode('t-interactive', {
    kind: 'thought',
    question: '我用什么方法来分析这些数据比较合适？',
    response: LONGITUDINAL_ANSWER,
    displayTitle: '对比：纵向随访分析方法',
    dshTurnState: 'completed',
    cardInteractiveView: {
      version: 1,
      mode: 'interactive',
      responseFingerprint: fp,
      selectedBlocks: [{ blockId: 'B0', widgetKind: 'option_matrix' }],
      driver: 'decisions',
    },
  });
  const compactNode = buildNode('t-compact', {
    kind: 'thought',
    question: '我用什么方法来分析这些数据比较合适？',
    response: LONGITUDINAL_ANSWER,
    dshTurnState: 'completed',
    cardInteractiveView: {
      version: 1,
      mode: 'compact_text',
      responseFingerprint: fp,
      selectedBlocks: [],
      driver: 'fallback',
    },
  });

  for (const sourceNode of [interactiveNode, compactNode]) {
    const compiled = compileExecutionContext({
      projectId: 'p1',
      requestId: 'consumer',
      question: '基于上文给出线性混合效应模型代码模板',
      intent: 'continue',
      sourceNodeIds: [sourceNode.id],
      nodes: [sourceNode],
      edges: [],
    });
    assert.equal(compiled.sources.length, 1);
    assert.ok(compiled.sources[0].text.includes(`A: ${LONGITUDINAL_ANSWER}`), 'must include complete immutable response verbatim');
    assert.ok(compiled.text.includes('218,535 行 × 1,736 个变量'));
    assert.ok(compiled.text.includes('| 从基线到某事件时间（病情转归） | Cox 生存分析 |'));
    assert.ok(compiled.text.includes('5. 构建包含随机截距与随机斜率的线性混合效应模型'));
    assert.ok(compiled.text.includes('有几点需要特别留意：UDS 数据存在版本迭代（V1–V3）'));
    assert.ok(compiled.text.includes('你告诉我主要结局是什么、想比较或预测什么、是否关注随访变化'));
  }
});

test('sliceMarkdownForCardView anchorMatch blockIndex & blockType align 1-to-1 with parseSafeMarkdown for right-drawer anchors', () => {
  const sliced = sliceMarkdownForCardView(LONGITUDINAL_ANSWER);
  const safeBlocks = parseSafeMarkdown(LONGITUDINAL_ANSWER);

  assert.equal(sliced.blocks.length, 4);
  for (const candidate of sliced.blocks) {
    const rendered = safeBlocks[candidate.anchorMatch.blockIndex];
    assert.ok(rendered, `expected SafeMarkdown block at index ${candidate.anchorMatch.blockIndex} for ${candidate.id}`);
    assert.equal(
      rendered.type,
      candidate.anchorMatch.blockType,
      `SafeMarkdown block type mismatch for ${candidate.id}`,
    );
  }
});
