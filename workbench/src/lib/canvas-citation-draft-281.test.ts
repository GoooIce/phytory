import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTsxHarness } from './test-tsx-ssr.ts';
import { decodeGraph } from './model.ts';

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));

test('#281: Drawer stays anchored on source, unsent draft hides TurnProvenancePanel with clean title, ResearchCanvasDraftInput renders 引用项 and static missing-session default (zh/en)', async () => {
  const harness = await loadTsxHarness<{
    runChecks: () => Promise<{
      drawerNodeBeforeCite: string | null;
      drawerNodeAfterFirstCite: string | null;
      drawerNodeAfterSecondCite: string | null;
      drawerNodeAfterDupCite: string | null;
      selectedIdAfterCite: string | null;
      focusTargetAfterCite: string | null;
      focusPreserveSelection: boolean;
      branchCountAfterTwoCites: number;
      citedCountAfterTwoCites: number;
      citedCountAfterDup: number;
      citedCountAfterRemove: number;
      branchCountAfterExplicitBranch: number;
      draftInputZhHtml: string;
      draftInputEnHtml: string;
      draftInputWithTextZhHtml: string;
      unsentBranchDrawerZhHtml: string;
      unsentBranchDrawerEnHtml: string;
      unsentRootDrawerZhHtml: string;
      unsentRootDrawerEnHtml: string;
      runningDrawerZhHtml: string;
      completedDrawerZhHtml: string;
      outputCitationPromptText: string;
      outputCitationDisplayQuestion: string;
      sessionCarryPromptText: string;
      sessionCarryDisplayQuestion: string;
      rootPromptText: string;
      rootDisplayQuestion: string;
    }>;
  }>({
    resolveDir: LIB_DIR,
    sourcefile: 'ticket-281-citation-harness.tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { decodeGraph } from './model.ts';
      import { emptyHistory } from './history.ts';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import {
        openBranchDraft,
        openThoughtDraft,
        removeDraftCitedEntity,
        saveBranchQuestionText,
      } from './canvas-draft-store.ts';
      import {
        citeCanvasUiFence,
        citeCanvasArtifactFence,
        dispatchGenerativeSurfaceIntent,
      } from './generative-surface-host.ts';
      import { createInspectorShellController } from './drawer-shell-sync.ts';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import { ResearchCanvasDraftInput } from '../canvas/ResearchCanvasDraftInput.tsx';
      import { prepareThoughtTurnInternal } from './canvas-turn/prepare.ts';
      import { resolveCanvasTurnDeps } from './canvas-turn/adapters.ts';

      function renderWithSyncState(element: React.ReactElement): string {
        const current = useWorkbench.getState();
        const init = useWorkbench.getInitialState();
        const prevInit = { ...init };
        try {
          Object.assign(init, current);
          return renderToStaticMarkup(element);
        } finally {
          Object.assign(init, prevInit);
        }
      }

      export async function runChecks() {
        resetWorkbenchStore();
        const projectId = 'proj-281-ui';
        const graph = decodeGraph({
          nodes: [
            {
              id: 'src-no-session',
              position: { x: 100, y: 100 },
              data: {
                kind: 'thought',
                question: '分析药物队列核心指标',
                response: [
                  '药物队列摘要如下：',
                  '\`\`\`phytory-ui viewId=drug-cohort title="药物队列核心指标"',
                  'm1 = Metric("队列人数", 240, "例")',
                  'root = Stack([m1])',
                  '\`\`\`',
                ].join('\\n'),
              },
            },
            {
              id: 'src-with-session',
              position: { x: 100, y: 420 },
              data: {
                kind: 'thought',
                question: '有宿主会话的探索节点',
                response: '完整分析结果',
                dshSessionId: 'sess-281-live',
                dshPreset: 'standard',
                dshTurnState: 'completed',
              },
            },
          ],
          edges: [],
        })!;

        useWorkbench.setState({
          ready: true,
          source: 'project',
          projectId,
          projectName: 'Verify 281',
          readOnly: false,
          recordPresentation: false,
          switchingProject: false,
          projectRecovery: null,
          phytoryWorkspaceId: 'ws-281',
          locale: 'zh',
          selectedId: 'src-no-session',
          selectedIds: ['src-no-session'],
          nodes: graph.nodes,
          edges: graph.edges,
          history: emptyHistory(),
          revision: 0,
        });

        const inspector = createInspectorShellController();
        inspector.start();
        try {
          inspector.openDrawer({ nodeId: 'src-no-session', tab: 'content' });
          const drawerNodeBeforeCite = inspector.getSnapshot().drawer?.nodeId ?? null;

          const srcNode = useWorkbench.getState().nodes.find((n) => n.id === 'src-no-session')!;
          const target = {
            kind: 'canvas-node' as const,
            nodeId: 'src-no-session',
            node: srcNode,
            workspaceId: 'ws-281',
            containerSurface: 'drawer' as const,
            locale: 'zh' as const,
            canMutate: true,
          };

          // 1) Cite phytory-ui block from right drawer -> stays anchored on source node
          const firstRes = citeCanvasUiFence(
            {
              code: 'm1 = Metric("队列人数", 240, "例")\\nroot = Stack([m1])',
              blockIndex: 0,
              viewId: 'drug-cohort',
              title: '药物队列核心指标',
            },
            target,
          );
          if (firstRes.status !== 'spawned') throw new Error('Expected spawned draft from citeCanvasUiFence');
          const draftId = firstRes.draftId;
          const drawerNodeAfterFirstCite = inspector.getSnapshot().drawer?.nodeId ?? null;
          const selectedIdAfterCite = useWorkbench.getState().selectedId;
          const focusTargetAfterCite = useWorkbench.getState().focusRequest?.id ?? null;
          const focusPreserveSelection = Boolean(useWorkbench.getState().focusRequest?.preserveSelection);

          // 2) Second cite (micro-app) from same source -> reuses draft, appends second Citation Item
          citeCanvasArtifactFence(
            {
              descriptor: {
                schemaVersion: 'generative-artifact/1',
                artifactId: 'dose-sim',
                viewId: 'dose-response-sim',
                title: '剂量响应仿真',
                entry: 'index.html',
              },
              blockIndex: 1,
            },
            target,
          );
          const drawerNodeAfterSecondCite = inspector.getSnapshot().drawer?.nodeId ?? null;
          const branchCountAfterTwoCites = useWorkbench.getState().nodes.filter(
            (n) => n.data.questionDraft?.branchParentNodeId === 'src-no-session',
          ).length;
          const citedCountAfterTwoCites = useWorkbench.getState().nodes.find((n) => n.id === draftId)?.data.questionDraft?.citedEntities?.length ?? 0;

          // 3) Duplicate cite (same key+value) -> deduplicated, drawer still anchored
          dispatchGenerativeSurfaceIntent(
            {
              type: 'cite_entity',
              entity: { key: 'view', value: 'drug-cohort', label: '药物队列核心指标' },
            },
            target,
          );
          const drawerNodeAfterDupCite = inspector.getSnapshot().drawer?.nodeId ?? null;
          const citedCountAfterDup = useWorkbench.getState().nodes.find((n) => n.id === draftId)?.data.questionDraft?.citedEntities?.length ?? 0;

          // 4) Remove one Citation Item -> leaves 1 item
          removeDraftCitedEntity(draftId, 'view', 'dose-response-sim');
          const citedCountAfterRemove = useWorkbench.getState().nodes.find((n) => n.id === draftId)?.data.questionDraft?.citedEntities?.length ?? 0;

          // 5) Render ResearchCanvasDraftInput (zh empty, en empty, zh with typed question)
          const draftInputZhHtml = renderWithSyncState(
            React.createElement(ResearchCanvasDraftInput, { nodeId: draftId }),
          );
          useWorkbench.setState({ locale: 'en' });
          const draftInputEnHtml = renderWithSyncState(
            React.createElement(ResearchCanvasDraftInput, { nodeId: draftId }),
          );
          useWorkbench.setState({ locale: 'zh' });

          // Render unsent branch draft & unsent root draft in CanvasRightDrawer (zh & en)
          const unsentBranchNode = useWorkbench.getState().nodes.find((n) => n.id === draftId)!;
          const unsentBranchDrawerZhHtml = renderWithSyncState(
            React.createElement(CanvasRightDrawer, { node: unsentBranchNode, onClose: () => {} }),
          );
          useWorkbench.setState({ locale: 'en' });
          const unsentBranchDrawerEnHtml = renderWithSyncState(
            React.createElement(CanvasRightDrawer, { node: unsentBranchNode, onClose: () => {} }),
          );

          useWorkbench.setState({ locale: 'zh' });
          const rootDraftId = openThoughtDraft({
            initialText: '',
            citedEntities: [{ key: 'view', value: 'drug-cohort', label: '药物队列核心指标', viewId: 'drug-cohort' }],
            selectDraft: false,
          });
          const unsentRootNode = useWorkbench.getState().nodes.find((n) => n.id === rootDraftId)!;
          const unsentRootDrawerZhHtml = renderWithSyncState(
            React.createElement(CanvasRightDrawer, { node: unsentRootNode, onClose: () => {} }),
          );
          useWorkbench.setState({ locale: 'en' });
          const unsentRootDrawerEnHtml = renderWithSyncState(
            React.createElement(CanvasRightDrawer, { node: unsentRootNode, onClose: () => {} }),
          );
          useWorkbench.setState({ locale: 'zh' });

          // Type question in branch draft -> Send becomes enabled & prepareThoughtTurnInternal serializes viewId
          saveBranchQuestionText(draftId, '请对比高剂量组与对照组的停药率');
          const draftInputWithTextZhHtml = renderWithSyncState(
            React.createElement(ResearchCanvasDraftInput, { nodeId: draftId }),
          );

          const deps = resolveCanvasTurnDeps();
          const outPrep = await prepareThoughtTurnInternal(
            {
              track: 'dsh',
              projectId,
              nodeId: draftId,
              rawQuestion: '请对比高剂量组与对照组的停药率',
              sourceNodeIds: ['src-no-session'],
              workspaceId: 'ws-281',
            },
            deps,
          );

          // Also test session-carry branch draft (parent WITH dshSessionId, zero extra sources) + citedEntities
          const carryDraftId = openBranchDraft('src-with-session', {
            initialGoal: '继续深入分析高危亚组',
            citedEntities: [{ key: 'view', value: 'drug-cohort', label: '药物队列核心指标', viewId: 'drug-cohort' }],
            selectDraft: false,
          });
          const carryPrep = await prepareThoughtTurnInternal(
            {
              track: 'dsh',
              projectId,
              nodeId: carryDraftId,
              rawQuestion: '继续深入分析高危亚组',
              sourceNodeIds: ['src-with-session'],
              workspaceId: 'ws-281',
            },
            deps,
          );

          // Also test root draft + citedEntities
          const rootPrep = await prepareThoughtTurnInternal(
            {
              track: 'dsh',
              projectId,
              nodeId: rootDraftId,
              rawQuestion: '解释该探索视图的关键异常值',
              sourceNodeIds: [],
              workspaceId: 'ws-281',
            },
            deps,
          );

          // Explicit openBranchDraft still spawns a separate parallel branch draft
          openBranchDraft('src-no-session', { initialGoal: '', selectDraft: false });
          const branchCountAfterExplicitBranch = useWorkbench.getState().nodes.filter(
            (n) => n.data.questionDraft?.branchParentNodeId === 'src-no-session',
          ).length;

          // Transition draft to running & completed -> TurnProvenancePanel reappears
          const runningNode = {
            ...unsentBranchNode,
            data: {
              ...unsentBranchNode.data,
              question: '请对比高剂量组与对照组的停药率',
              dshTurnState: 'running' as const,
            },
          };
          const runningDrawerZhHtml = renderWithSyncState(
            React.createElement(CanvasRightDrawer, { node: runningNode, onClose: () => {} }),
          );
          const completedNode = {
            ...unsentBranchNode,
            data: {
              ...unsentBranchNode.data,
              question: '请对比高剂量组与对照组的停药率',
              response: '高剂量组停药率为 6.2%，对照组为 3.1%。',
              questionDraft: undefined,
              dshTurnState: 'completed' as const,
            },
          };
          const completedDrawerZhHtml = renderWithSyncState(
            React.createElement(CanvasRightDrawer, { node: completedNode, onClose: () => {} }),
          );

          return {
            drawerNodeBeforeCite,
            drawerNodeAfterFirstCite,
            drawerNodeAfterSecondCite,
            drawerNodeAfterDupCite,
            selectedIdAfterCite,
            focusTargetAfterCite,
            focusPreserveSelection,
            branchCountAfterTwoCites,
            citedCountAfterTwoCites,
            citedCountAfterDup,
            citedCountAfterRemove,
            branchCountAfterExplicitBranch,
            draftInputZhHtml,
            draftInputEnHtml,
            draftInputWithTextZhHtml,
            unsentBranchDrawerZhHtml,
            unsentBranchDrawerEnHtml,
            unsentRootDrawerZhHtml,
            unsentRootDrawerEnHtml,
            runningDrawerZhHtml,
            completedDrawerZhHtml,
            outputCitationPromptText: outPrep.promptText,
            outputCitationDisplayQuestion: outPrep.displayQuestion,
            sessionCarryPromptText: carryPrep.promptText,
            sessionCarryDisplayQuestion: carryPrep.displayQuestion,
            rootPromptText: rootPrep.promptText,
            rootDisplayQuestion: rootPrep.displayQuestion,
          };
        } finally {
          inspector.stop();
          resetWorkbenchStore();
        }
      }
    `,
  });

  try {
    const res = await harness.exports.runChecks();

    // 1. Drawer stays anchored on source node across all citations
    assert.equal(res.drawerNodeBeforeCite, 'src-no-session');
    assert.equal(res.drawerNodeAfterFirstCite, 'src-no-session');
    assert.equal(res.drawerNodeAfterSecondCite, 'src-no-session');
    assert.equal(res.drawerNodeAfterDupCite, 'src-no-session');
    assert.equal(res.selectedIdAfterCite, 'src-no-session');
    assert.ok(res.focusTargetAfterCite && res.focusTargetAfterCite !== 'src-no-session');
    assert.equal(res.focusPreserveSelection, true);

    // 2. Reuse & dedupe + explicit parallel branch still works
    assert.equal(res.branchCountAfterTwoCites, 1);
    assert.equal(res.citedCountAfterTwoCites, 2);
    assert.equal(res.citedCountAfterDup, 2);
    assert.equal(res.citedCountAfterRemove, 1);
    assert.equal(res.branchCountAfterExplicitBranch, 2);

    // 3. ResearchCanvasDraftInput renders removable 引用项, empty textarea disables Send, static missing-session default without red banner
    assert.match(res.draftInputZhHtml, /data-draft-cited-items=/);
    assert.match(res.draftInputZhHtml, /药物队列核心指标/);
    assert.match(res.draftInputZhHtml, /data-draft-cited-remove="view:drug-cohort"/);
    assert.match(res.draftInputZhHtml, /aria-label="已挂载引用项"/);
    assert.match(res.draftInputZhHtml, /aria-label="移除引用项 药物队列核心指标"/);
    assert.doesNotMatch(res.draftInputZhHtml, /芯片|筹码|标签条/);
    // Visible label & textarea must NOT contain raw `view=` or slug text
    assert.doesNotMatch(res.draftInputZhHtml, /view=drug-cohort/);
    assert.doesNotMatch(res.draftInputZhHtml, /围绕「/);
    assert.match(res.draftInputZhHtml, /围绕已引用内容继续提问/);
    // Send button is disabled while textarea is empty even with Citation Item attached
    assert.match(res.draftInputZhHtml, /<button[^>]*disabled=""[^>]*data-branch-send=/);
    // Static missing-session parent: output-citation active, session-carry disabled, NO red carry-blocked banner, non-blocking hint shown
    assert.match(res.draftInputZhHtml, /data-context-pass-toggle="session-carry"[^>]*aria-pressed="false"/);
    assert.match(res.draftInputZhHtml, /<button[^>]*disabled=""[^>]*data-context-pass-toggle="session-carry"/);
    assert.match(res.draftInputZhHtml, /data-context-pass-toggle="output-citation"[^>]*aria-pressed="true"/);
    assert.doesNotMatch(res.draftInputZhHtml, /wb-draft-carry-blocked/);
    assert.doesNotMatch(res.draftInputZhHtml, /data-session-carry-blocked=/);
    assert.match(res.draftInputZhHtml, /data-dsh-static-missing-session="true"/);
    assert.match(res.draftInputZhHtml, /父节点无宿主会话，已按仅引输出创建/);

    // Bilingual English sync
    assert.match(res.draftInputEnHtml, /aria-label="Attached citation items"/);
    assert.match(res.draftInputEnHtml, /aria-label="Remove citation item 药物队列核心指标"/);
    assert.match(res.draftInputEnHtml, /Parent has no host session · created with Output citation/);

    // Once user types question text, Send button becomes enabled (NOT blocked!)
    assert.doesNotMatch(res.draftInputWithTextZhHtml, /<button[^>]*disabled=""[^>]*data-branch-send=/);

    // 4. Unsent drafts in CanvasRightDrawer hide TurnProvenancePanel completely and show clean bilingual titles
    for (const html of [
      res.unsentBranchDrawerZhHtml,
      res.unsentBranchDrawerEnHtml,
      res.unsentRootDrawerZhHtml,
      res.unsentRootDrawerEnHtml,
    ]) {
      assert.doesNotMatch(html, /data-drawer-provenance-panel/);
      assert.doesNotMatch(html, /独立提问 · 本回合未执行工具实读/);
      assert.doesNotMatch(html, /分析：/);
      assert.doesNotMatch(html, /view=drug-cohort/);
      assert.doesNotMatch(html, /请继续说明/);
    }
    assert.match(res.unsentBranchDrawerZhHtml, /data-drawer-node-title=""[^>]*>追问草稿</);
    assert.match(res.unsentBranchDrawerEnHtml, /data-drawer-node-title=""[^>]*>Follow-up draft</);
    assert.match(res.unsentRootDrawerZhHtml, /data-drawer-node-title=""[^>]*>新对话草稿</);
    assert.match(res.unsentRootDrawerEnHtml, /data-drawer-node-title=""[^>]*>New conversation draft</);

    // Running and completed nodes restore TurnProvenancePanel normally
    assert.match(res.runningDrawerZhHtml, /data-drawer-provenance-panel/);
    assert.match(res.completedDrawerZhHtml, /data-drawer-provenance-panel/);

    // 5. Execution context compilation serializes viewId into promptText across output-citation, session-carry, and root while keeping displayQuestion verbatim
    assert.match(res.outputCitationPromptText, /viewId=drug-cohort/);
    assert.match(res.outputCitationPromptText, /药物队列核心指标/);
    assert.equal(res.outputCitationDisplayQuestion, '请对比高剂量组与对照组的停药率');

    assert.match(res.sessionCarryPromptText, /viewId=drug-cohort/);
    assert.match(res.sessionCarryPromptText, /药物队列核心指标/);
    assert.equal(res.sessionCarryDisplayQuestion, '继续深入分析高危亚组');

    assert.match(res.rootPromptText, /viewId=drug-cohort/);
    assert.match(res.rootPromptText, /药物队列核心指标/);
    assert.equal(res.rootDisplayQuestion, '解释该探索视图的关键异常值');
  } finally {
    harness.dispose();
  }
});

test('citeEntityToCanvasDraft from a legacy evidence-goal parent creates an inline thought draft without synthetic 请继续说明 goal (#281)', async () => {
  const { citeEntityToCanvasDraft } = await import('./canvas-draft-store.ts');
  const { isInlineThoughtDraft } = await import('./canvas-drafts.ts');
  const { createWorkbenchStore } = await import('../store.ts');

  const wb = createWorkbenchStore();
  try {
    const graph = decodeGraph({
      nodes: [
        {
          id: 'src-evidence-parent',
          position: { x: 100, y: 120 },
          data: {
            kind: 'thought',
            question: '证据模式基线分析',
            response: '基线结论已完成。',
            dshSessionId: 'sess-evidence-1',
            questionDraft: {
              version: 1,
              requestId: 'src-evidence-parent',
              projectId: 'proj-281-evidence',
              intent: 'root',
              sourceNodeIds: [],
              sourceSnapshots: [],
              question: '证据模式基线分析',
              contextText: '',
              createdAt: '2026-12-17T00:00:00.000Z',
              updatedAt: '2026-12-17T00:00:00.000Z',
              composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: 'v2026.12' },
              researchGoal: { text: '证据模式基线分析', maxCalls: 8, deadlineMs: 120000 },
            },
          },
        },
      ],
      edges: [],
    });
    assert.ok(graph);
    const parentNode = graph.nodes[0]!;
    wb.store.setState({
      ready: true,
      readOnly: false,
      source: 'project',
      projectId: 'proj-281-evidence',
      projectName: '证据父节点引用回归',
      nodes: graph.nodes,
      edges: graph.edges,
      selectedId: parentNode.id,
      selectedIds: [parentNode.id],
    });

    const cited = citeEntityToCanvasDraft(
      parentNode.id,
      { key: 'view', value: 'drug-cohort', viewId: 'drug-cohort', label: '药物队列核心指标' },
      { store: wb },
    );
    const created = wb.store.getState().nodes.find((node) => node.id === cited.draftId);
    assert.ok(created?.data.questionDraft);
    assert.equal(isInlineThoughtDraft(created.data.questionDraft), true);
    assert.equal(created.data.questionDraft.researchGoal, undefined);
    assert.equal(created.data.questionDraft.branchDraftText, '');
    assert.equal(created.data.questionDraft.citedEntities?.[0]?.label, '药物队列核心指标');
  } finally {
    wb.dispose();
  }
});
