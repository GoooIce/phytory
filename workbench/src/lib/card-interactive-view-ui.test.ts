import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  sliceMarkdownForCardView,
  type CardInteractiveViewRecord,
} from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';
import { decodeGraph } from './model.ts';
import { computeNodePremiseDrift } from './premise-drift.ts';
import { buildCanvasContextTopology } from './canvas-context-topology.ts';
import { openBranchDraft } from './canvas-draft-store.ts';
import { useWorkbench } from '../store.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));

const STRUCTURED_ANSWER = [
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
  '',
  '如果你现在还没有具体问题，我建议先从这条路线开始：',
  '',
  '1. 确认受试者唯一标识（NACCID）与随访时间变量（VISITYR / NACCVNUM），核查每人随访次数分布。',
  '2. 明确基线诊断分组（如正常对照、MCI、痴呆）与核心认知评分结局变量。',
  '3. 检查关键变量的缺失模式与异常编码（如 -4、99 等特殊缺失值）。',
  '',
  '有几点需要特别留意：UDS 数据存在版本迭代（V1–V3）导致的量表字段变更，跨版本合并前需统一变量映射；同时需留意失访偏倚对长期随访斜率估计的影响 [S1]。',
  '',
  '你告诉我主要结局是什么、想比较或预测什么、是否关注随访变化，我就可以帮你进一步收敛具体的模型设定与变量清单。',
].join('\n');

const BLOCKQUOTE_CALLOUT_ANSWER = [
  '下面给出两组队列分析建议，请按实际情况挑选对应分析路径并补充基线假设。',
  '',
  '> [!WARNING]',
  '> 队列跨中心合并前必须先统一缺失编码与批次校正，否则会引入系统性偏移。',
].join('\n');

const SHORT_DIRECT_ANSWER = '纵向重复测量数据优先使用线性混合效应模型，避免将同一受试者的多次访视当作独立样本。';

const LONG_PLAIN_FALLBACK_ANSWER = [
  '这是一段超过二百四十字符、但没有表格或步骤列表结构的长篇纯文本分析说明，用于验证确定性限高预览与右侧详情抽屉跳转入口。',
  '在分析纵向队列数据时，除了关注基线特征的组间平衡之外，还需要仔细检查时间窗定义、访视间隔不均、截尾机制以及不同中心量表版本变化带来的系统误差。',
  '为了保证统计推断稳健，建议先做完整的缺失机制诊断，再结合敏感性分析检验随机效应结构与协变量设定是否对核心斜率估计产生方向性影响。',
  '在多中心临床队列研究里，若不提前核对随访失访机制与基线协变量分布，直接套用横断面回归往往会导致标准误偏小、置信区间过窄以及假阳性结论膨胀。',
].join('\n\n');

test('CardInteractiveSurface renders all 4 widgets via headless CopilotSurface, enforces max-2 and fail-closed, and leaks zero brand names', async () => {
  const harness = await loadTsxHarness<{
    runSurfaceTests: () => Record<string, unknown>;
  }>({
    resolveDir: LIB_DIR,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { sliceMarkdownForCardView } from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';
      import {
        CardInteractiveSurface,
        buildChecklistStepFollowupPrompt,
        buildOptionCompareFollowupPrompt,
        buildOptionSingleFollowupPrompt,
        resolveChecklistFollowupTarget,
        toggleCheckedStepIndices,
        toggleExpandedCalloutIds,
        toggleExpandedSecondaryBlockIds,
        toggleSelectedOptionKeys,
      } from '../canvas/CardInteractiveSurface.tsx';

      export function runSurfaceTests() {
        const sliced = sliceMarkdownForCardView(${JSON.stringify(STRUCTURED_ANSWER)});
        const tableBlock = sliced.blocks.find(b => b.rawKind === 'table')!;
        const checklistBlock = sliced.blocks.find(b => b.rawKind === 'checklist')!;
        const calloutBlock = sliced.blocks.find(b => b.rawKind === 'callout')!;
        const followupBlock = sliced.blocks.find(b => b.rawKind === 'followup_prompt')!;

        const noop = () => {};

        const htmlPair1 = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-1',
          sliced,
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: sliced.responseFingerprint,
            driver: 'decisions',
            selectedBlocks: [
              { blockId: tableBlock.id, widgetKind: 'option_matrix' },
              { blockId: followupBlock.id, widgetKind: 'followup_choices' },
            ],
            localState: {
              selectedOptionKeys: ['row-1'],
            },
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));

        const htmlPair1ExpandedSecondary = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-1',
          sliced,
          defaultExpandedSecondaryBlockIds: [followupBlock.id],
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: sliced.responseFingerprint,
            driver: 'decisions',
            selectedBlocks: [
              { blockId: tableBlock.id, widgetKind: 'option_matrix' },
              { blockId: followupBlock.id, widgetKind: 'followup_choices' },
            ],
            localState: {
              selectedOptionKeys: ['row-1'],
            },
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));

        const htmlPair1ZeroSelected = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-1-zero',
          sliced,
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: sliced.responseFingerprint,
            driver: 'decisions',
            selectedBlocks: [
              { blockId: tableBlock.id, widgetKind: 'option_matrix' },
            ],
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));

        const htmlPair1TwoSelected = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-1',
          sliced,
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: sliced.responseFingerprint,
            driver: 'decisions',
            selectedBlocks: [
              { blockId: tableBlock.id, widgetKind: 'option_matrix' },
            ],
            localState: {
              selectedOptionKeys: ['row-1', 'row-3'],
            },
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));

        const htmlPair2Collapsed = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-2',
          sliced,
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: sliced.responseFingerprint,
            driver: 'llm',
            selectedBlocks: [
              { blockId: checklistBlock.id, widgetKind: 'action_checklist' },
              { blockId: calloutBlock.id, widgetKind: 'callout' },
            ],
            localState: {
              checkedStepIndices: [0, 2],
            },
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));

        const htmlPair2SecondaryExpanded = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-2',
          sliced,
          defaultExpandedSecondaryBlockIds: [calloutBlock.id],
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: sliced.responseFingerprint,
            driver: 'llm',
            selectedBlocks: [
              { blockId: checklistBlock.id, widgetKind: 'action_checklist' },
              { blockId: calloutBlock.id, widgetKind: 'callout' },
            ],
            localState: {
              checkedStepIndices: [0, 2],
            },
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));

        const htmlPair2Expanded = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-2',
          sliced,
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: sliced.responseFingerprint,
            driver: 'llm',
            selectedBlocks: [
              { blockId: calloutBlock.id, widgetKind: 'callout' },
            ],
            localState: {
              expandedCalloutIds: [calloutBlock.id],
            },
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));

        // Fail-closed cases:
        // 1. > 2 blocks
        const htmlOverLimit = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-bad-1',
          sliced,
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: sliced.responseFingerprint,
            driver: 'decisions',
            selectedBlocks: [
              { blockId: tableBlock.id, widgetKind: 'option_matrix' },
              { blockId: checklistBlock.id, widgetKind: 'action_checklist' },
              { blockId: calloutBlock.id, widgetKind: 'callout' },
            ],
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));

        // 2. Incompatible widget kind (table -> action_checklist)
        const htmlIncompatible = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-bad-2',
          sliced,
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: sliced.responseFingerprint,
            driver: 'decisions',
            selectedBlocks: [
              { blockId: tableBlock.id, widgetKind: 'action_checklist' },
            ],
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));

        // 3. Stale responseFingerprint
        const htmlStaleFp = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-bad-3',
          sliced,
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: 'v1:0:stale000000000000',
            driver: 'decisions',
            selectedBlocks: [
              { blockId: tableBlock.id, widgetKind: 'option_matrix' },
            ],
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));

        // Pure interaction helper checks
        const sel1 = toggleSelectedOptionKeys([], 'row-1');
        const sel2 = toggleSelectedOptionKeys(sel1, 'row-2');
        const selCap = toggleSelectedOptionKeys(sel2, 'row-3'); // capped at max 2, replaces oldest
        const selUncheck = toggleSelectedOptionKeys(selCap, 'row-2');

        const singlePrompt = buildOptionSingleFollowupPrompt(tableBlock.data.rows[1]);
        const comparePrompt = buildOptionCompareFollowupPrompt([tableBlock.data.rows[1], tableBlock.data.rows[3]]);
        const stepPrompt = buildChecklistStepFollowupPrompt(checklistBlock.data.items[0]);
        const stepsChecked = toggleCheckedStepIndices([2], 0);
        const calloutIds = toggleExpandedCalloutIds([], calloutBlock.id);
        const secondaryExpanded = toggleExpandedSecondaryBlockIds([], followupBlock.id);
        const secondaryCollapsed = toggleExpandedSecondaryBlockIds(secondaryExpanded, followupBlock.id);
        const nextTarget = resolveChecklistFollowupTarget(checklistBlock.data.items, [0], null);
        const focusedTarget = resolveChecklistFollowupTarget(checklistBlock.data.items, [0], 2);

        return {
          htmlPair1,
          htmlPair1ExpandedSecondary,
          htmlPair1ZeroSelected,
          htmlPair1TwoSelected,
          htmlPair2Collapsed,
          htmlPair2SecondaryExpanded,
          htmlPair2Expanded,
          htmlOverLimit,
          htmlIncompatible,
          htmlStaleFp,
          tableAnchorId: tableBlock.anchorId,
          checklistAnchorId: checklistBlock.anchorId,
          calloutAnchorId: calloutBlock.anchorId,
          followupBlockId: followupBlock.id,
          calloutBlockId: calloutBlock.id,
          sel1,
          sel2,
          selCap,
          selUncheck,
          singlePrompt,
          comparePrompt,
          stepPrompt,
          stepsChecked,
          calloutIds,
          secondaryExpanded,
          secondaryCollapsed,
          nextTarget,
          focusedTarget,
        };
      }
    `,
  });

  try {
    const res = harness.exports.runSurfaceTests();

    const htmlPair1 = String(res.htmlPair1);
    assert.match(htmlPair1, /data-card-interactive-surface=""/);
    assert.match(htmlPair1, /data-card-block-count="2"/);
    assert.match(htmlPair1, /data-card-widget="option_matrix"/);
    // F4: slot 1 is collapsed by default behind a clickable disclosure summary strip
    assert.match(htmlPair1, new RegExp(`data-card-block-disclosure="${res.followupBlockId}"`));
    assert.match(htmlPair1, /aria-expanded="false"/);
    assert.equal(htmlPair1.includes('data-card-widget="followup_choices"'), false, 'secondary block must stay collapsed by default');
    assert.equal(htmlPair1.includes('data-card-option-ask='), false, 'per-row repeated 追问 buttons must be removed from option_matrix');
    assert.match(htmlPair1, /研究问题与候选方法/);
    assert.match(htmlPair1, /单选追问 · 多选 2 项对比/);
    assert.match(htmlPair1, /基于已选 1 项派生追问/);
    assert.match(htmlPair1, /定位右侧对照表/);
    assert.match(htmlPair1, new RegExp(`data-card-jump-anchor="${res.tableAnchorId}"`));
    assert.match(htmlPair1, /data-card-option-row="row-1" data-selected="true"/);
    assert.match(htmlPair1, /快速明确研究前提/);

    const htmlPair1ExpandedSecondary = String(res.htmlPair1ExpandedSecondary);
    assert.match(htmlPair1ExpandedSecondary, new RegExp(`data-card-block-disclosure="${res.followupBlockId}"`));
    assert.match(htmlPair1ExpandedSecondary, /aria-expanded="true"/);
    assert.match(htmlPair1ExpandedSecondary, /data-card-widget="followup_choices"/);
    assert.match(htmlPair1ExpandedSecondary, /data-card-followup-chip="choice-0"/);

    const htmlPair1ZeroSelected = String(res.htmlPair1ZeroSelected);
    assert.match(htmlPair1ZeroSelected, /勾选 1 项追问或 2 项对比/);
    assert.equal(htmlPair1ZeroSelected.includes('data-card-option-ask='), false);

    const htmlPair1TwoSelected = String(res.htmlPair1TwoSelected);
    assert.match(htmlPair1TwoSelected, /对比已选 2 项派生追问/);
    assert.match(htmlPair1TwoSelected, /data-selected-count="2"/);

    const htmlPair2Collapsed = String(res.htmlPair2Collapsed);
    assert.match(htmlPair2Collapsed, /data-card-widget="action_checklist"/);
    assert.match(htmlPair2Collapsed, /已勾选 2 \/ 3/);
    assert.match(htmlPair2Collapsed, /data-card-checklist-row="0" data-checked="true"/);
    assert.match(htmlPair2Collapsed, /data-card-checklist-row="1" data-checked="false"/);
    assert.equal(htmlPair2Collapsed.includes('data-card-step-ask='), false, 'per-row repeated 追问 buttons must be removed from action_checklist');
    assert.match(htmlPair2Collapsed, /data-card-checklist-followup=""/);
    assert.match(htmlPair2Collapsed, /从下一步追问/);
    assert.match(htmlPair2Collapsed, /定位右侧步骤/);
    // F4: slot 1 callout is collapsed behind secondary block disclosure strip by default
    assert.match(htmlPair2Collapsed, new RegExp(`data-card-block-disclosure="${res.calloutBlockId}"`));
    assert.equal(htmlPair2Collapsed.includes('data-card-widget="callout"'), false);

    const htmlPair2SecondaryExpanded = String(res.htmlPair2SecondaryExpanded);
    assert.match(htmlPair2SecondaryExpanded, /data-card-widget="callout"/);
    assert.match(htmlPair2SecondaryExpanded, /data-expanded="false"/);
    assert.match(htmlPair2SecondaryExpanded, /定位右侧段落/);
    assert.equal(htmlPair2SecondaryExpanded.includes('data-card-callout-body='), false);

    const htmlPair2Expanded = String(res.htmlPair2Expanded);
    assert.match(htmlPair2Expanded, /data-expanded="true"/);
    assert.match(htmlPair2Expanded, /data-card-callout-body=/);
    assert.match(htmlPair2Expanded, /跨版本合并前需统一变量映射/);

    // Fail-closed renders empty output
    assert.equal(res.htmlOverLimit, '');
    assert.equal(res.htmlIncompatible, '');
    assert.equal(res.htmlStaleFp, '');

    // Zero CopilotKit / Jev brand strings in user-visible HTML
    for (const html of [
      htmlPair1,
      htmlPair1ExpandedSecondary,
      htmlPair1ZeroSelected,
      htmlPair1TwoSelected,
      htmlPair2Collapsed,
      htmlPair2SecondaryExpanded,
      htmlPair2Expanded,
    ]) {
      assert.equal(/copilotkit/i.test(html), false, 'Must not expose CopilotKit brand text');
      assert.equal(/\bjev\b/i.test(html), false, 'Must not expose Jev brand text');
    }

    // Pure selection / prompt verification
    assert.deepEqual(res.sel1, ['row-1']);
    assert.deepEqual(res.sel2, ['row-1', 'row-2']);
    assert.deepEqual(res.selCap, ['row-2', 'row-3']);
    assert.deepEqual(res.selUncheck, ['row-3']);
    assert.deepEqual(res.stepsChecked, [0, 2]);
    assert.deepEqual(res.secondaryExpanded, [res.followupBlockId]);
    assert.deepEqual(res.secondaryCollapsed, []);
    assert.equal((res.nextTarget as { mode: string; item: { index: number } }).mode, 'next');
    assert.equal((res.nextTarget as { mode: string; item: { index: number } }).item.index, 1);
    assert.equal((res.focusedTarget as { mode: string; item: { index: number } }).mode, 'selected');
    assert.equal((res.focusedTarget as { mode: string; item: { index: number } }).item.index, 2);
    assert.match(String(res.singlePrompt), /线性混合效应模型/);
    assert.match(String(res.singlePrompt), /认知评分等连续指标随访变化/);
    assert.match(String(res.comparePrompt), /对比/);
    assert.match(String(res.comparePrompt), /线性混合效应模型/);
    assert.match(String(res.comparePrompt), /Cox 生存分析/);
    assert.match(String(res.stepPrompt), /第 1 步/);
  } finally {
    await harness.dispose();
  }
});

test('local state updates never mutate response or trigger Premise Drift, and option follow-up prefills a child draft card', () => {
  const sliced = sliceMarkdownForCardView(STRUCTURED_ANSWER);
  const tableBlock = sliced.blocks.find((b) => b.rawKind === 'table')!;
  const initialCardView: CardInteractiveViewRecord = {
    version: 1,
    mode: 'interactive',
    responseFingerprint: sliced.responseFingerprint,
    driver: 'decisions',
    selectedBlocks: [{ blockId: tableBlock.id, widgetKind: 'option_matrix' }],
  };

  const graph = decodeGraph({
    nodes: [
      {
        id: 'parent-thought',
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question: '我用什么方法来分析这些数据比较合适？',
          response: STRUCTURED_ANSWER,
          dshTurnState: 'completed',
          cardInteractiveView: initialCardView,
        },
      },
      {
        id: 'child-thought',
        position: { x: 460, y: 0 },
        data: {
          kind: 'thought',
          question: '后续子问题',
          response: '已完成子回答',
          dshTurnState: 'completed',
          turnProvenance: {
            version: 1,
            capturedAt: '2026-12-03T00:00:00Z',
            inputs: [
              {
                sourceNodeId: 'parent-thought',
                sourceKind: 'thought',
                sourceTitle: '方法选择',
                passMode: 'output-citation',
                contentVersion: 'initial-hash',
              },
            ],
          },
        },
      },
    ],
    edges: [
      {
        id: 'e-parent-child',
        source: 'parent-thought',
        target: 'child-thought',
        data: { edgeKind: 'reference', isUsedReference: true, contextPassMode: 'output-citation' },
      },
    ],
  })!;

  const prevState = useWorkbench.getState();
  try {
    useWorkbench.setState({
      ready: true,
      source: 'project',
      projectId: 'proj-card-view-ui-test',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      nodes: graph.nodes,
      edges: graph.edges,
    });

    const topoBefore = buildCanvasContextTopology(useWorkbench.getState().nodes, useWorkbench.getState().edges);
    const parentBefore = useWorkbench.getState().nodes.find((n) => n.id === 'parent-thought')!;
    const versionBefore = parentBefore.data.response;

    // 1. Update localState (select 2 options) & toggle mode locally -> response immutable, zero Premise Drift change
    useWorkbench.getState().updateNodeData(
      'parent-thought',
      {
        cardInteractiveView: {
          ...initialCardView,
          localState: { selectedOptionKeys: ['row-1', 'row-3'] },
        },
      },
      false,
    );
    const parentAfterSelect = useWorkbench.getState().nodes.find((n) => n.id === 'parent-thought')!;
    assert.equal(parentAfterSelect.data.response, versionBefore);
    assert.deepEqual(parentAfterSelect.data.cardInteractiveView?.localState?.selectedOptionKeys, ['row-1', 'row-3']);

    // Compare premise drift before vs after localState/mode mutation (same drift status because parent version hash is unchanged)
    const topoAfter = buildCanvasContextTopology(useWorkbench.getState().nodes, useWorkbench.getState().edges);
    const driftBefore = computeNodePremiseDrift('child-thought', graph.nodes, graph.edges, topoBefore);
    const driftAfter = computeNodePremiseDrift(
      'child-thought',
      useWorkbench.getState().nodes,
      useWorkbench.getState().edges,
      topoAfter,
    );
    assert.deepEqual(driftAfter, driftBefore);

    // 2. Trigger follow-up draft prefill via openBranchDraft
    const expectedPrompt = '对比「认知评分等连续指标随访变化（线性混合效应模型）」与「从基线到某事件时间（病情转归）（Cox 生存分析）」：请说明两者的适用条件、核心差异与优先选择建议。';
    const draftId = openBranchDraft('parent-thought', { initialGoal: expectedPrompt });
    const draftNode = useWorkbench.getState().nodes.find((n) => n.id === draftId);
    assert.ok(draftNode, 'Follow-up child draft card should be created');
    assert.equal(draftNode.data.questionDraft?.branchParentNodeId, 'parent-thought');
    assert.equal(draftNode.data.questionDraft?.branchDraftText, expectedPrompt);
    // Parent response stays untouched
    assert.equal(useWorkbench.getState().nodes.find((n) => n.id === 'parent-thought')?.data.response, STRUCTURED_ANSWER);
  } finally {
    useWorkbench.setState({
      ready: prevState.ready,
      source: prevState.source,
      projectId: prevState.projectId,
      readOnly: prevState.readOnly,
      recordPresentation: prevState.recordPresentation,
      switchingProject: prevState.switchingProject,
      nodes: prevState.nodes,
      edges: prevState.edges,
      selectedId: prevState.selectedId,
      selectedIds: prevState.selectedIds,
      selectedEdgeId: prevState.selectedEdgeId,
    });
  }
});

test('ThoughtNodeCard renders direct, compact-clamped, streaming-clamped, interactive, and toggled compact_text layouts', async () => {
  const harness = await loadTsxHarness<{
    runThoughtCardTests: () => Record<string, string>;
  }>({
    resolveDir: LIB_DIR,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { sliceMarkdownForCardView } from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';
      import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';

      export function runThoughtCardTests() {
        const wrap = (el: React.ReactElement) => renderToStaticMarkup(React.createElement(ReactFlowProvider, null, el));
        const base = {
          kind: 'thought' as const,
          attachmentNames: [],
          branchContext: '',
          evidence: null,
          summary: '',
          topic: '',
          isCollapsed: false,
          archived: false,
          tokenCount: 0,
          evidenceSummary: '',
          instruction: '',
          linkUrl: '',
          linkTitle: '',
          frameColor: '',
          frameCarry: false,
          highlights: [],
          highlightCount: 0,
          isRoot: false,
          isBranch: false,
          isEvaluator: false,
          importSource: false,
        };

        // 1. Short direct text
        const htmlDirect = wrap(React.createElement(ThoughtNodeCard, {
          id: 't-direct',
          data: {
            ...base,
            question: '该用什么模型？',
            response: ${JSON.stringify(SHORT_DIRECT_ANSWER)},
            dshTurnState: 'completed',
          },
          selected: false,
        }));

        // 2. Long/structured fallback (no cardInteractiveView)
        const htmlFallback = wrap(React.createElement(ThoughtNodeCard, {
          id: 't-fallback',
          data: {
            ...base,
            question: '请详述纵向分析注意事项',
            response: ${JSON.stringify(LONG_PLAIN_FALLBACK_ANSWER)},
            dshTurnState: 'completed',
          },
          selected: false,
        }));

        // 3. Streaming clamped
        const htmlStreaming = wrap(React.createElement(ThoughtNodeCard, {
          id: 't-stream',
          data: {
            ...base,
            question: '正在流式生成中',
            response: ${JSON.stringify(STRUCTURED_ANSWER)},
            dshTurnState: 'running',
          },
          selected: false,
        }));

        // 4. Active interactive mode
        const sliced = sliceMarkdownForCardView(${JSON.stringify(STRUCTURED_ANSWER)});
        const tableBlock = sliced.blocks.find(b => b.rawKind === 'table')!;
        const followupBlock = sliced.blocks.find(b => b.rawKind === 'followup_prompt')!;
        const htmlInteractive = wrap(React.createElement(ThoughtNodeCard, {
          id: 't-interactive',
          data: {
            ...base,
            question: '我用什么方法来分析这些数据比较合适？',
            response: ${JSON.stringify(STRUCTURED_ANSWER)},
            dshTurnState: 'completed',
            cardInteractiveView: {
              version: 1,
              mode: 'interactive',
              responseFingerprint: sliced.responseFingerprint,
              driver: 'decisions',
              selectedBlocks: [
                { blockId: tableBlock.id, widgetKind: 'option_matrix' },
                { blockId: followupBlock.id, widgetKind: 'followup_choices' },
              ],
            },
          },
          selected: false,
        }));

        // 5. Toggled to compact_text mode
        const htmlCompactToggled = wrap(React.createElement(ThoughtNodeCard, {
          id: 't-toggled',
          data: {
            ...base,
            question: '我用什么方法来分析这些数据比较合适？',
            response: ${JSON.stringify(STRUCTURED_ANSWER)},
            dshTurnState: 'completed',
            cardInteractiveView: {
              version: 1,
              mode: 'compact_text',
              responseFingerprint: sliced.responseFingerprint,
              driver: 'llm',
              selectedBlocks: [
                { blockId: tableBlock.id, widgetKind: 'option_matrix' },
              ],
            },
          },
          selected: false,
        }));

        return {
          htmlDirect,
          htmlFallback,
          htmlStreaming,
          htmlInteractive,
          htmlCompactToggled,
        };
      }
    `,
  });

  try {
    const res = harness.exports.runThoughtCardTests();

    // Direct short response: clean, no card-view chrome
    assert.match(res.htmlDirect, /data-thought-response-layout="direct"/);
    assert.equal(res.htmlDirect.includes('data-card-view-bar='), false);
    assert.equal(res.htmlDirect.includes('data-card-view-open-full='), false);

    // Long fallback: height-clamped + View Full Content link
    assert.match(res.htmlFallback, /data-thought-response-layout="compact-clamped"/);
    assert.match(res.htmlFallback, /wb-response--compact-clamped/);
    assert.match(res.htmlFallback, /data-card-view-open-full="t-fallback"/);
    assert.match(res.htmlFallback, /查看完整内容 →/);
    assert.equal(res.htmlFallback.includes('data-card-view-bar='), false);

    // Streaming: clamped live preview, never activates interactive view mid-stream
    assert.match(res.htmlStreaming, /data-thought-response-layout="streaming-clamped"/);
    assert.match(res.htmlStreaming, /wb-response--streaming-clamped/);
    assert.equal(res.htmlStreaming.includes('data-card-interactive-surface='), false);

    // Active interactive view
    assert.match(res.htmlInteractive, /data-card-view-bar="t-interactive"/);
    assert.match(res.htmlInteractive, /交互视图/);
    assert.match(res.htmlInteractive, /精简原文/);
    assert.match(res.htmlInteractive, /已选 2 块 · 完整内容见右侧/);
    assert.match(res.htmlInteractive, /data-thought-response-layout="interactive"/);
    assert.match(res.htmlInteractive, /data-card-view-lead=""/);
    assert.match(res.htmlInteractive, /data-card-interactive-surface=""/);
    assert.match(res.htmlInteractive, /原生决策/);
    assert.match(res.htmlInteractive, /查看完整内容 →/);
    assert.equal(/copilotkit/i.test(res.htmlInteractive), false);
    assert.equal(/\bjev\b/i.test(res.htmlInteractive), false);

    // Toggled to compact_text mode: keeps toggle bar, switches body to compact-clamped
    assert.match(res.htmlCompactToggled, /data-card-view-bar="t-toggled"/);
    assert.match(res.htmlCompactToggled, /data-card-view-mode-btn="compact_text" aria-pressed="true"/);
    assert.match(res.htmlCompactToggled, /data-thought-response-layout="compact-clamped"/);
    assert.equal(res.htmlCompactToggled.includes('data-card-interactive-surface='), false);
    assert.match(res.htmlCompactToggled, /查看完整内容 →/);
  } finally {
    await harness.dispose();
  }
});

test('SafeMarkdownView and CanvasRightDrawer attach data-card-anchor and is-card-anchor-highlighted matching sliceMarkdownForCardView block indices', async () => {
  const harness = await loadTsxHarness<{
    runAnchorTests: () => Record<string, unknown>;
  }>({
    resolveDir: LIB_DIR,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { sliceMarkdownForCardView } from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';
      import { SafeMarkdownView } from '../canvas/materials/SafeMarkdownView.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import { NodeContextMenu } from '../canvas/NodeContextMenu.tsx';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from './model.ts';

      export function runAnchorTests() {
        const sliced = sliceMarkdownForCardView(${JSON.stringify(STRUCTURED_ANSWER)});
        const anchorMap = new Map<number, string>();
        for (const block of sliced.blocks) {
          anchorMap.set(block.anchorMatch.blockIndex, block.anchorId);
        }
        const tableBlock = sliced.blocks.find(b => b.rawKind === 'table')!;
        const listBlock = sliced.blocks.find(b => b.rawKind === 'checklist')!;
        const calloutBlock = sliced.blocks.find(b => b.rawKind === 'callout')!;
        const followupBlock = sliced.blocks.find(b => b.rawKind === 'followup_prompt')!;

        const htmlMdTable = renderToStaticMarkup(React.createElement(SafeMarkdownView, {
          text: ${JSON.stringify(STRUCTURED_ANSWER)},
          cardAnchors: anchorMap,
          highlightedAnchorId: tableBlock.anchorId,
        }));

        const htmlMdList = renderToStaticMarkup(React.createElement(SafeMarkdownView, {
          text: ${JSON.stringify(STRUCTURED_ANSWER)},
          cardAnchors: anchorMap,
          highlightedAnchorId: listBlock.anchorId,
        }));

        const slicedQuote = sliceMarkdownForCardView(${JSON.stringify(BLOCKQUOTE_CALLOUT_ANSWER)});
        const quoteAnchorMap = new Map<number, string>();
        for (const block of slicedQuote.blocks) {
          quoteAnchorMap.set(block.anchorMatch.blockIndex, block.anchorId);
        }
        const quoteBlock = slicedQuote.blocks[0]!;
        const htmlMdQuote = renderToStaticMarkup(React.createElement(SafeMarkdownView, {
          text: ${JSON.stringify(BLOCKQUOTE_CALLOUT_ANSWER)},
          cardAnchors: quoteAnchorMap,
          highlightedAnchorId: quoteBlock.anchorId,
        }));

        const htmlDrawer = renderToStaticMarkup(
          React.createElement(ReactFlowProvider, null,
            React.createElement(CanvasRightDrawer, {
              node: {
                id: 'drawer-thought-1',
                position: { x: 0, y: 0 },
                data: decodeGraph({
                  nodes: [{
                    id: 'drawer-thought-1',
                    position: { x: 0, y: 0 },
                    data: {
                      kind: 'thought',
                      question: '分析方法选择',
                      response: ${JSON.stringify(STRUCTURED_ANSWER)},
                      dshTurnState: 'completed',
                    },
                  }],
                })!.nodes[0].data,
              },
              focusAnchorId: tableBlock.anchorId,
              onClose: () => {},
            }),
          ),
        );

        // NodeContextMenu check for completed free thought node vs running node
        const init = useWorkbench.getInitialState();
        const prev = {
          ready: init.ready,
          source: init.source,
          projectId: init.projectId,
          readOnly: init.readOnly,
          recordPresentation: init.recordPresentation,
          switchingProject: init.switchingProject,
          nodes: init.nodes,
          edges: init.edges,
          menu: init.menu,
        };
        let htmlMenuInteractive = '';
        let htmlMenuRunning = '';
        try {
          const graph = decodeGraph({
            nodes: [
              {
                id: 'menu-thought-done',
                position: { x: 0, y: 0 },
                data: {
                  kind: 'thought',
                  question: '方法选择',
                  response: ${JSON.stringify(STRUCTURED_ANSWER)},
                  dshTurnState: 'completed',
                  cardInteractiveView: {
                    version: 1,
                    mode: 'interactive',
                    responseFingerprint: sliced.responseFingerprint,
                    driver: 'decisions',
                    selectedBlocks: [{ blockId: tableBlock.id, widgetKind: 'option_matrix' }],
                  },
                },
              },
              {
                id: 'menu-thought-running',
                position: { x: 400, y: 0 },
                data: {
                  kind: 'thought',
                  question: '运行中',
                  response: '部分流式输出',
                  dshTurnState: 'running',
                },
              },
            ],
          })!;
          init.ready = true;
          init.source = 'project';
          init.projectId = 'proj-menu-test';
          init.readOnly = false;
          init.recordPresentation = false;
          init.switchingProject = false;
          init.nodes = graph.nodes;
          init.edges = [];
          init.menu = { kind: 'node', nodeId: 'menu-thought-done', x: 100, y: 100 };
          htmlMenuInteractive = renderToStaticMarkup(React.createElement(NodeContextMenu, {}));

          init.menu = { kind: 'node', nodeId: 'menu-thought-running', x: 100, y: 100 };
          htmlMenuRunning = renderToStaticMarkup(React.createElement(NodeContextMenu, {}));
        } finally {
          init.ready = prev.ready;
          init.source = prev.source;
          init.projectId = prev.projectId;
          init.readOnly = prev.readOnly;
          init.recordPresentation = prev.recordPresentation;
          init.switchingProject = prev.switchingProject;
          init.nodes = prev.nodes;
          init.edges = prev.edges;
          init.menu = prev.menu;
        }

        return {
          htmlMdTable,
          htmlMdList,
          htmlMdQuote,
          htmlDrawer,
          htmlMenuInteractive,
          htmlMenuRunning,
          tableAnchorId: tableBlock.anchorId,
          listAnchorId: listBlock.anchorId,
          calloutAnchorId: calloutBlock.anchorId,
          followupAnchorId: followupBlock.anchorId,
          quoteAnchorId: quoteBlock.anchorId,
        };
      }
    `,
  });

  try {
    const res = harness.exports.runAnchorTests();

    const htmlMdTable = String(res.htmlMdTable);
    assert.match(htmlMdTable, new RegExp(`class="wb-md-table-wrap is-card-anchor-highlighted" data-card-anchor="${res.tableAnchorId}"`));
    assert.match(htmlMdTable, new RegExp(`data-card-anchor="${res.listAnchorId}"`));
    assert.match(htmlMdTable, new RegExp(`data-card-anchor="${res.calloutAnchorId}"`));
    assert.match(htmlMdTable, new RegExp(`data-card-anchor="${res.followupAnchorId}"`));

    const htmlMdList = String(res.htmlMdList);
    assert.match(htmlMdList, new RegExp(`<ol start="1" data-card-anchor="${res.listAnchorId}" class="is-card-anchor-highlighted">`));
    assert.equal(htmlMdList.includes(`class="wb-md-table-wrap is-card-anchor-highlighted"`), false);

    const htmlMdQuote = String(res.htmlMdQuote);
    assert.match(htmlMdQuote, new RegExp(`<blockquote class="wb-md-callout is-warning is-card-anchor-highlighted" data-md-callout="warning" data-card-anchor="${res.quoteAnchorId}">`));

    const htmlDrawer = String(res.htmlDrawer);
    assert.match(htmlDrawer, new RegExp(`class="wb-md-table-wrap is-card-anchor-highlighted" data-card-anchor="${res.tableAnchorId}"`));

    // Context menu items
    const htmlMenuInteractive = String(res.htmlMenuInteractive);
    assert.match(htmlMenuInteractive, /data-workbench-menu-toggle-card-view=""/);
    assert.match(htmlMenuInteractive, /切换为精简原文/);
    assert.match(htmlMenuInteractive, /data-workbench-menu-regenerate-card-view=""/);
    assert.match(htmlMenuInteractive, /重新决策卡面视图/);

    const htmlMenuRunning = String(res.htmlMenuRunning);
    assert.equal(htmlMenuRunning.includes('data-workbench-menu-toggle-card-view='), false);
    assert.equal(htmlMenuRunning.includes('data-workbench-menu-regenerate-card-view='), false);
  } finally {
    await harness.dispose();
  }
});

test('F4: CardInteractiveSurface caps option_matrix and action_checklist at 4 items with overflow cue, deduplicates lead-matching titles, and enforces >=24px mode-switch CSS', async () => {
  const LONG_OVERFLOW_DUPLICATE_TITLE_ANSWER = [
    '以下 6 个分析方案与 6 步推进路线供参考对照：',
    '',
    '| 研究方案 | 适用场景 |',
    '| --- | --- |',
    '| 方案 A：线性混合效应模型 | 连续随访指标 |',
    '| 方案 B：广义估计方程 GEE | 边际二分类结局 |',
    '| 方案 C：Cox 比例风险模型 | 生存时间与删失 |',
    '| 方案 D：倾向评分加权 IPTW | 观察性队列混杂 |',
    '| 方案 E：工具变量两阶段回归 | 未观测混杂偏倚 |',
    '| 方案 F：贝叶斯层次模型 | 小样本分层收缩 |',
    '',
    '1. 核查受试者主键与访视时间窗一致性。',
    '2. 统计各协变量的缺失比例与缺失机制。',
    '3. 检查基线协变量在不同分组间的平衡度。',
    '4. 拟合主模型并提取随机截距与斜率方差。',
    '5. 执行跨中心留一法敏感性分析。',
    '6. 归档复现脚本与模型诊断残差图。',
  ].join('\n');

  const harness = await loadTsxHarness<{
    runF4Tests: () => Record<string, unknown>;
  }>({
    resolveDir: LIB_DIR,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { sliceMarkdownForCardView } from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';
      import {
        CARD_VIEW_MAX_VISIBLE_ITEMS,
        CardInteractiveSurface,
        isBlockTitleRedundantWithLead,
      } from '../canvas/CardInteractiveSurface.tsx';

      export function runF4Tests() {
        const sliced = sliceMarkdownForCardView(${JSON.stringify(LONG_OVERFLOW_DUPLICATE_TITLE_ANSWER)});
        const tableBlock = sliced.blocks.find(b => b.rawKind === 'table')!;
        const checklistBlock = sliced.blocks.find(b => b.rawKind === 'checklist')!;
        const noop = () => {};

        const htmlTableZh = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-f4-zh',
          sliced,
          locale: 'zh',
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: sliced.responseFingerprint,
            driver: 'decisions',
            selectedBlocks: [
              { blockId: tableBlock.id, widgetKind: 'option_matrix' },
              { blockId: checklistBlock.id, widgetKind: 'action_checklist' },
            ],
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));

        const htmlTableEn = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-f4-en',
          sliced,
          locale: 'en',
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: sliced.responseFingerprint,
            driver: 'decisions',
            selectedBlocks: [
              { blockId: tableBlock.id, widgetKind: 'option_matrix' },
            ],
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));

        const htmlChecklistPrimary = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-f4-check',
          sliced,
          locale: 'zh',
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: sliced.responseFingerprint,
            driver: 'decisions',
            selectedBlocks: [
              { blockId: checklistBlock.id, widgetKind: 'action_checklist' },
            ],
            localState: {
              checkedStepIndices: [0],
            },
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));

        // Duplicate checklist title case: checklist directly follows matching lead sentence
        const dupChecklistAnswer = [
          '建议按以下 5 个核查步骤依次推进：',
          '',
          '1. 第一步核查。',
          '2. 第二步核查。',
          '3. 第三步核查。',
          '4. 第四步核查。',
          '5. 第五步核查。',
        ].join('\\n');
        const dupChecklistSliced = sliceMarkdownForCardView(dupChecklistAnswer);
        const dupChecklistBlock = dupChecklistSliced.blocks.find(b => b.rawKind === 'checklist')!;
        const htmlDupChecklist = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-f4-dup-check',
          sliced: dupChecklistSliced,
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: dupChecklistSliced.responseFingerprint,
            driver: 'decisions',
            selectedBlocks: [
              { blockId: dupChecklistBlock.id, widgetKind: 'action_checklist' },
            ],
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));

        // EN parity & title dedup for CardFollowupChoicesView + CardCalloutBlockView
        const enFollowupCalloutAnswer = [
          'Pick the cohort constraint you want to prioritize next:',
          '',
          '- Focus on longitudinal cohort',
          '- Focus on cross-sectional cohort',
          '',
          '> Check sample size before fitting mixed effects models.',
        ].join('\\n');
        const enSliced = sliceMarkdownForCardView(enFollowupCalloutAnswer);
        const syntheticFollowup = {
          id: 'blk-followup-en',
          rawKind: 'followup_prompt' as const,
          compatibleWidgets: ['followup_choices' as const],
          title: '',
          anchorId: 'anc-followup-en',
          anchorMatch: { blockIndex: 0 },
          data: {
            choices: [
              { key: 'c1', label: 'Longitudinal cohort', draftPrompt: 'Analyze longitudinal cohort' },
              { key: 'c2', label: 'Cross-sectional cohort', draftPrompt: 'Analyze cross-sectional cohort' },
            ],
          },
        };
        const syntheticFollowupDupTitle = {
          ...syntheticFollowup,
          id: 'blk-followup-dup',
          title: 'Pick the cohort constraint you want to prioritize next',
        };
        const syntheticCallout = {
          id: 'blk-callout-en',
          rawKind: 'callout' as const,
          compatibleWidgets: ['callout' as const],
          title: '',
          anchorId: 'anc-callout-en',
          anchorMatch: { blockIndex: 1 },
          data: {
            title: '',
            summary: 'Check sample size first',
            body: 'Check sample size before fitting mixed effects models.',
          },
        };
        const enCustomSliced = {
          ...enSliced,
          leadText: 'Pick the cohort constraint you want to prioritize next:',
          blocks: [syntheticFollowup, syntheticFollowupDupTitle, syntheticCallout],
        };
        const htmlFollowupEn = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-followup-en',
          locale: 'en',
          sliced: enCustomSliced,
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: enCustomSliced.responseFingerprint,
            driver: 'decisions',
            selectedBlocks: [
              { blockId: syntheticFollowup.id, widgetKind: 'followup_choices' },
            ],
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));
        const htmlFollowupDup = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-followup-dup',
          locale: 'en',
          sliced: enCustomSliced,
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: enCustomSliced.responseFingerprint,
            driver: 'decisions',
            selectedBlocks: [
              { blockId: syntheticFollowupDupTitle.id, widgetKind: 'followup_choices' },
            ],
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));
        const htmlCalloutEn = renderToStaticMarkup(React.createElement(CardInteractiveSurface, {
          nodeId: 'n-callout-en',
          locale: 'en',
          sliced: enCustomSliced,
          record: {
            version: 1,
            mode: 'interactive',
            responseFingerprint: enCustomSliced.responseFingerprint,
            driver: 'decisions',
            selectedBlocks: [
              { blockId: syntheticCallout.id, widgetKind: 'callout' },
            ],
          },
          onFollowupDraft: noop,
          onJumpAnchor: noop,
          onUpdateLocalState: noop,
        }));

        return {
          maxVisible: CARD_VIEW_MAX_VISIBLE_ITEMS,
          htmlTableZh,
          htmlTableEn,
          htmlChecklistPrimary,
          htmlDupChecklist,
          htmlFollowupEn,
          htmlFollowupDup,
          htmlCalloutEn,
          tableBlockId: tableBlock.id,
          tableAnchorId: tableBlock.anchorId,
          checklistBlockId: checklistBlock.id,
          checklistAnchorId: checklistBlock.anchorId,
          redundantExact: isBlockTitleRedundantWithLead('以下 6 个分析方案与 6 步推进路线供参考对照', sliced.leadText),
          redundantPrefix: isBlockTitleRedundantWithLead('以下 6 个分析方案…', sliced.leadText),
          redundantDistinct: isBlockTitleRedundantWithLead('研究问题与候选方法', sliced.leadText),
        };
      }
    `,
  });

  try {
    const res = harness.exports.runF4Tests();
    assert.equal(res.maxVisible, 4);
    assert.equal(res.redundantExact, true);
    assert.equal(res.redundantPrefix, true);
    assert.equal(res.redundantDistinct, false);

    // 1. Option matrix caps to 4 visible rows + overflow cue + suppresses duplicate block title
    const htmlTableZh = String(res.htmlTableZh);
    const renderedOptionRows = htmlTableZh.match(/data-card-option-row="/g) ?? [];
    assert.equal(renderedOptionRows.length, 4, 'option_matrix must cap visible rows at 4');
    assert.equal(htmlTableZh.includes('方案 E：工具变量两阶段回归'), false, '5th row must not render inline');
    assert.equal(htmlTableZh.includes('方案 F：贝叶斯层次模型'), false, '6th row must not render inline');
    assert.match(htmlTableZh, new RegExp(`data-card-overflow-cue="${res.tableBlockId}"`));
    assert.match(htmlTableZh, /data-card-overflow-count="2"/);
    assert.match(htmlTableZh, /还有 2 项 · 查看完整内容/);
    assert.equal(htmlTableZh.includes('wb-card-block-title'), false, 'block title duplicating leadText must be omitted');
    // Secondary checklist block stays collapsed behind disclosure strip
    assert.match(htmlTableZh, new RegExp(`data-card-block-disclosure="${res.checklistBlockId}"`));
    assert.match(htmlTableZh, /6 步/);
    assert.equal(htmlTableZh.includes('data-card-widget="action_checklist"'), false);

    // English overflow copy
    const htmlTableEn = String(res.htmlTableEn);
    assert.match(htmlTableEn, /\+2 more · View full content/);

    // 2. Action checklist caps to 4 visible steps + overflow cue + keeps total progress
    const htmlChecklistPrimary = String(res.htmlChecklistPrimary);
    const renderedSteps = htmlChecklistPrimary.match(/data-card-checklist-row="/g) ?? [];
    assert.equal(renderedSteps.length, 4, 'action_checklist must cap visible steps at 4');
    assert.equal(htmlChecklistPrimary.includes('执行跨中心留一法敏感性分析'), false, '5th step must not render inline');
    assert.match(htmlChecklistPrimary, /已勾选 1 \/ 6/);
    assert.match(htmlChecklistPrimary, new RegExp(`data-card-overflow-cue="${res.checklistBlockId}"`));
    assert.match(htmlChecklistPrimary, /data-card-overflow-count="2"/);
    assert.match(htmlChecklistPrimary, /还有 2 项 · 查看完整内容/);

    // 3. Action checklist suppresses duplicate title matching leadText
    const htmlDupChecklist = String(res.htmlDupChecklist);
    assert.equal(htmlDupChecklist.includes('wb-card-block-title'), false, 'checklist block title duplicating leadText must be omitted');
    assert.match(htmlDupChecklist, /还有 1 项 · 查看完整内容/);

    // 3b. CardFollowupChoicesView & CardCalloutBlockView EN parity + followup title dedup
    const htmlFollowupEn = String(res.htmlFollowupEn);
    assert.match(htmlFollowupEn, /Clarify premises/);
    assert.doesNotMatch(htmlFollowupEn, /[\u4e00-\u9fff]/, 'EN CardFollowupChoicesView must not leak Chinese');

    const htmlFollowupDup = String(res.htmlFollowupDup);
    assert.equal(htmlFollowupDup.includes('wb-card-block-title'), false, 'followup block title duplicating leadText must be omitted');
    assert.doesNotMatch(htmlFollowupDup, /[\u4e00-\u9fff]/, 'EN deduped CardFollowupChoicesView must not leak Chinese');

    const htmlCalloutEn = String(res.htmlCalloutEn);
    assert.match(htmlCalloutEn, /Caveat/);
    assert.match(htmlCalloutEn, /Locate section in drawer/);
    assert.doesNotMatch(htmlCalloutEn, /[\u4e00-\u9fff]/, 'EN CardCalloutBlockView must not leak Chinese');

    // 4. CSS WCAG 2.2 SC 2.5.8 target size: .wb-card-view-mode-btn min-height >= 24px
    const css = readFileSync(resolve(LIB_DIR, '../styles/workbench.css'), 'utf8');
    const modeBtnBlock = css.match(/\.wb-card-view-mode-btn\s*\{[^}]*\}/);
    assert.ok(modeBtnBlock, '.wb-card-view-mode-btn rule must exist in workbench.css');
    const minHeightMatch = modeBtnBlock[0].match(/min-height\s*:\s*(\d+(?:\.\d+)?)px/);
    assert.ok(minHeightMatch && Number(minHeightMatch[1]) >= 24, '.wb-card-view-mode-btn must declare min-height >= 24px');
  } finally {
    await harness.dispose();
  }
});
