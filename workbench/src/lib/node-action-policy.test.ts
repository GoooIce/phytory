import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeGraph, type WorkbenchNode } from './model.ts';
import {
  resolveNodeActionCapabilities,
  resolveNodeCapabilitiesFromState,
  useNodeCapabilities,
  type NodeActionCapabilities,
  type NodeActionPolicyContext,
} from './node-action-policy.ts';

const MUTATING_AND_HOST_CAPABILITIES: readonly (keyof NodeActionCapabilities)[] = [
  'canMutateNode',
  'canContinueInSessionMode',
  'canReplayNodeViewInSessionMode',
  'canToggleCollapse',
  'canDuplicate',
  'canResize',
  'canBranchFollowUp',
  'canComparativeReplay',
  'canRerunFromPremiseDrift',
  'canToggleRejectedExploration',
  'canPromoteToWorkItem',
  'canOverrideExecutionChannel',
  'canEditComposedView',
  'canReorderComposedViewBlocks',
  'canExtractCharts',
  'canPopoutSingleChart',
  'canSyncDshTurn',
  'canCancelDshTurn',
  'canEditStickyNote',
  'canEditThoughtTitle',
  'canRegenerateNodeTitle',
  'canUnlockNodeTitle',
  'canEditDisplayAlias',
  'canEditFrameTitle',
  'canSuggestFrameTitle',
  'canEditWorkItem',
  'canConvertTriageToDiagnostic',
  'canOpenWorkItemWizard',
  'canEditWorkspacePath',
  'canRelocateSourcePath',
  'canReplaceSourceCopy',
  'canCreateSourceExcerpt',
  'canDetachFolderEntry',
  'canOpenSourceWithSystemApp',
  'canRefreshSourceMetadata',
  'canPersistReaderMemory',
];

function makeNode(raw: Record<string, unknown>, archived = false): WorkbenchNode {
  const rawData = raw.data as Record<string, unknown>;
  const graph = decodeGraph({
    nodes: [
      {
        id: String(raw.id ?? 'n-1'),
        position: { x: 0, y: 0 },
        data: {
          ...rawData,
          stepKind: rawData.stepKind ?? rawData.kind,
          archived,
        },
      },
    ],
    edges: [],
  });
  assert.ok(graph && graph.nodes[0], 'fixture graph must decode');
  const node = graph.nodes[0];
  if (rawData.workItemProjection !== undefined) {
    node.data.workItemProjection = rawData.workItemProjection as WorkbenchNode['data']['workItemProjection'];
  }
  if (rawData.domainDocReceipts !== undefined) {
    node.data.domainDocReceipts = rawData.domainDocReceipts as WorkbenchNode['data']['domainDocReceipts'];
  }
  return node;
}

function makeFixtureByKind(archived: boolean): Record<string, { node: WorkbenchNode; ctx: Partial<NodeActionPolicyContext> }> {
  const chartA = {
    version: 1,
    kind: 'bar',
    title: 'Chart A',
    spec: {},
    dataSha256: 'a'.repeat(64),
    runtime: 'python',
  };
  const chartB = {
    version: 1,
    kind: 'line',
    title: 'Chart B',
    spec: {},
    dataSha256: 'b'.repeat(64),
    runtime: 'python',
  };

  return {
    thoughtCompleted: {
      node: makeNode({
        id: 'thought-completed',
        data: {
          kind: 'thought',
          question: '已完成思维节点',
          response: '结论正文',
          summary: '摘要',
          dshSessionId: 'sess-1',
          dshTurnState: 'completed',
          analysisCharts: [chartA, chartB],
        },
      }, archived),
      ctx: { projectId: 'proj-1', workspaceId: 'ws-1', hasLinkedChartViewer: true },
    },
    thoughtRunning: {
      node: makeNode({
        id: 'thought-running',
        data: {
          kind: 'thought',
          question: '运行中思维节点',
          response: '',
          dshSessionId: 'sess-2',
          dshTurnState: 'running',
        },
      }, archived),
      ctx: { projectId: 'proj-1', workspaceId: 'ws-1' },
    },
    thoughtError: {
      node: makeNode({
        id: 'thought-error',
        data: {
          kind: 'thought',
          question: '出错思维节点',
          response: '',
          dshSessionId: 'sess-3',
          dshTurnState: 'error',
          dshTurnError: 'timeout',
        },
      }, archived),
      ctx: { projectId: 'proj-1', workspaceId: 'ws-1' },
    },
    workItemTriage: {
      node: makeNode({
        id: 'work-triage',
        data: {
          kind: 'thought',
          question: '接诊单标题',
          workItemProjection: {
            item: {
              id: 'WI-1',
              kind: 'triage',
              domain: 'workflow',
              state: 'open',
              title: '接诊单标题',
              body: '接诊单正文',
              relativePath: '.phytory/work/WI-1.md',
              etag: 'etag-1',
            },
            blockers: [],
            isFrontier: true,
            isAttention: false,
            linkedArtifacts: [],
          },
        },
      }, archived),
      ctx: { projectId: 'proj-1', workspaceId: 'ws-1' },
    },
    composedView: {
      node: makeNode({
        id: 'composed-1',
        data: {
          kind: 'thought',
          question: '组合视图',
          canvasResearchView: {
            version: 1,
            projectId: 'proj-1',
            ownerNodeId: 'owner-1',
            viewId: 'view-1',
            mode: 'static',
            declarations: [
              {
                nodeId: 'owner-1',
                attemptId: 'att-1',
                sessionId: 'sess-static',
                requestId: 'owner-1',
                userMessageId: 'msg-1',
                turn: 1,
                turnSeq: 1,
                callId: 'call-1',
                callSeq: 1,
                resultSeq: 2,
                declaration: {
                  view_id: 'view-1',
                  layout: 'column',
                  components: [
                    { id: 'c1', kind: 'summary', source: { type: 'inline' }, title: '摘要', markdown: '内容' },
                    { id: 'c2', kind: 'checklist', source: { type: 'inline' }, title: '清单', markdown: '- 项' },
                  ],
                },
              },
            ],
          },
        },
      }, archived),
      ctx: { projectId: 'proj-1', workspaceId: 'ws-1' },
    },
    stickyNote: {
      node: makeNode({
        id: 'note-1',
        data: {
          kind: 'note',
          question: '普通便签',
        },
      }, archived),
      ctx: { projectId: 'proj-1', workspaceId: 'ws-1' },
    },
    chartExcerpt: {
      node: makeNode({
        id: 'chart-excerpt-1',
        data: {
          kind: 'note',
          question: '图表查看器',
          analysisCharts: [chartA, chartB],
          researchExcerpt: {
            version: 1,
            kind: 'answer-chart',
            sourceNodeId: 'thought-completed',
            origin: 'manual',
            activeIndex: 0,
          },
        },
      }, archived),
      ctx: { projectId: 'proj-1', workspaceId: 'ws-1' },
    },
    fileImported: {
      node: makeNode({
        id: 'file-imported',
        data: {
          kind: 'file',
          question: 'paper.pdf',
          sourceOrigin: 'imported-copy',
          workspacePath: '.phytory/runtime/imports/paper.pdf',
          workspacePathStatus: 'missing',
        },
      }, archived),
      ctx: {
        projectId: 'proj-1',
        workspaceId: 'ws-1',
        sourceTarget: {
          isFolder: false,
          hasActiveEntry: false,
          sourceOrigin: 'imported-copy',
          hasWorkspacePath: true,
          handleId: 'handle-1',
          degradationCode: null,
        },
      },
    },
    fileFolder: {
      node: makeNode({
        id: 'file-folder',
        data: {
          kind: 'file',
          question: 'protocols',
          sourceOrigin: 'workspace-ref',
          workspacePath: 'lab/protocols',
          workspacePathStatus: 'matched',
          materialPreview: { kind: 'folder', title: 'protocols' },
          entries: [{ id: 'e1', name: 'a.md', path: 'protocols/a.md', kind: 'markdown', size: 128 }],
        },
      }, archived),
      ctx: {
        projectId: 'proj-1',
        workspaceId: 'ws-1',
        sourceTarget: {
          isFolder: true,
          hasActiveEntry: true,
          sourceOrigin: 'workspace-ref',
          hasWorkspacePath: true,
          degradationCode: null,
        },
      },
    },
    linkNode: {
      node: makeNode({
        id: 'link-1',
        data: {
          kind: 'link',
          linkUrl: 'https://example.org',
          linkTitle: '示例链接',
        },
      }, archived),
      ctx: { projectId: 'proj-1', workspaceId: 'ws-1' },
    },
    frameNode: {
      node: makeNode({
        id: 'frame-1',
        data: {
          kind: 'frame',
          question: '区域框',
        },
      }, archived),
      ctx: { projectId: 'proj-1', workspaceId: 'ws-1' },
    },
  };
}

test('policy matrix blocks every mutating and host-triggering capability under readOnly, presentation, switchingProject, or archived while preserving inspection and unarchive/delete rules', () => {
  const modeMatrix: Array<{ readOnly: boolean; presentation: boolean; switchingProject: boolean; archived: boolean }> = [];
  for (const readOnly of [false, true]) {
    for (const presentation of [false, true]) {
      for (const switchingProject of [false, true]) {
        for (const archived of [false, true]) {
          modeMatrix.push({ readOnly, presentation, switchingProject, archived });
        }
      }
    }
  }

  for (const mode of modeMatrix) {
    const fixtures = makeFixtureByKind(mode.archived);
    const canvasReadOnly = mode.readOnly || mode.presentation || mode.switchingProject;

    for (const [label, fixture] of Object.entries(fixtures)) {
      const caps = resolveNodeActionCapabilities(fixture.node, {
        ...fixture.ctx,
        readOnly: mode.readOnly,
        presentation: mode.presentation,
        switchingProject: mode.switchingProject,
      });

      assert.equal(caps.canvasReadOnly, canvasReadOnly, `${label} canvasReadOnly mismatch`);
      assert.equal(caps.isArchived, mode.archived, `${label} isArchived mismatch`);

      // Inspection controls remain available across readOnly / presentation / archived.
      assert.equal(caps.canFocus, true, `${label} canFocus should stay true`);
      assert.equal(caps.canCopyContent, true, `${label} canCopyContent should stay true`);

      // Archive toggle and deletion are allowed on writable canvases (including archived nodes)
      // and blocked on readOnly / presentation canvases.
      assert.equal(caps.canToggleArchive, !canvasReadOnly, `${label} canToggleArchive mismatch`);
      assert.equal(caps.canDelete, !canvasReadOnly, `${label} canDelete mismatch`);

      if (canvasReadOnly || mode.archived) {
        for (const key of MUTATING_AND_HOST_CAPABILITIES) {
          assert.equal(
            caps[key],
            false,
            `${label} (${JSON.stringify(mode)}) leaked mutating/host capability ${key}`,
          );
        }
      }
    }
  }
});

test('writable non-archived nodes receive exact per-kind action capabilities', () => {
  const fixtures = makeFixtureByKind(false);

  const completed = resolveNodeActionCapabilities(fixtures.thoughtCompleted.node, {
    ...fixtures.thoughtCompleted.ctx,
    readOnly: false,
    presentation: false,
  });
  assert.equal(completed.canBranchFollowUp, true);
  assert.equal(completed.canComparativeReplay, true);
  assert.equal(completed.canRerunFromPremiseDrift, true);
  assert.equal(completed.canToggleRejectedExploration, true);
  assert.equal(completed.canPromoteToWorkItem, true);
  assert.equal(completed.canOverrideExecutionChannel, true);
  assert.equal('canRunThoughtTools' in completed, false);
  assert.equal('canTriggerSessionToSpec' in completed, false);
  assert.equal(completed.canExtractCharts, true);
  assert.equal(completed.canLocateLinkedChartViewer, true);
  assert.equal(completed.canToggleCollapse, true);
  assert.equal(completed.canDuplicate, true);
  assert.equal(completed.canSyncDshTurn, false);
  assert.equal(completed.canCancelDshTurn, false);
  assert.equal(completed.canOpenSession, true);

  // Linked chart viewer navigation remains allowed even when readOnly/archived
  const completedReadOnly = resolveNodeActionCapabilities(fixtures.thoughtCompleted.node, {
    ...fixtures.thoughtCompleted.ctx,
    readOnly: true,
    presentation: false,
  });
  assert.equal(completedReadOnly.canLocateLinkedChartViewer, true);
  assert.equal(completedReadOnly.canExtractCharts, false);
  assert.equal(completedReadOnly.canOpenSession, true);

  const running = resolveNodeActionCapabilities(fixtures.thoughtRunning.node, {
    ...fixtures.thoughtRunning.ctx,
    readOnly: false,
    presentation: false,
  });
  assert.equal(running.canSyncDshTurn, true);
  assert.equal(running.canCancelDshTurn, true);
  assert.equal(running.canComparativeReplay, false);

  const errThought = resolveNodeActionCapabilities(fixtures.thoughtError.node, {
    ...fixtures.thoughtError.ctx,
    readOnly: false,
    presentation: false,
  });
  assert.equal(errThought.canSyncDshTurn, true);
  assert.equal(errThought.canCancelDshTurn, false);

  const triage = resolveNodeActionCapabilities(fixtures.workItemTriage.node, {
    ...fixtures.workItemTriage.ctx,
    readOnly: false,
    presentation: false,
  });
  assert.equal(triage.canEditWorkItem, true);
  assert.equal(triage.canConvertTriageToDiagnostic, true);
  assert.equal(triage.canOpenWorkItemWizard, true);
  assert.equal(triage.canPromoteToWorkItem, false);
  assert.equal(triage.canComparativeReplay, false);
  assert.equal(triage.canToggleRejectedExploration, false);

  const composed = resolveNodeActionCapabilities(fixtures.composedView.node, {
    ...fixtures.composedView.ctx,
    readOnly: false,
    presentation: false,
  });
  assert.equal(composed.canOpenComposedViewDrawer, true);
  assert.equal(composed.canOpenDetails, false);
  assert.equal(composed.canEditComposedView, true);
  assert.equal(composed.canReorderComposedViewBlocks, true);
  assert.equal(composed.canToggleCollapse, true);
  assert.equal(composed.canBranchFollowUp, false);

  const note = resolveNodeActionCapabilities(fixtures.stickyNote.node, {
    ...fixtures.stickyNote.ctx,
    readOnly: false,
    presentation: false,
  });
  assert.equal(note.canEditStickyNote, true);
  assert.equal(note.canBranchFollowUp, true);
  assert.equal(note.canToggleCollapse, false);
  assert.equal(note.canOverrideExecutionChannel, false);
  assert.equal(note.canOpenFullscreen, true);

  const chartExcerpt = resolveNodeActionCapabilities(fixtures.chartExcerpt.node, {
    ...fixtures.chartExcerpt.ctx,
    readOnly: false,
    presentation: false,
  });
  assert.equal(chartExcerpt.canEditStickyNote, false);
  assert.equal(chartExcerpt.canExtractCharts, false);
  assert.equal(chartExcerpt.canPopoutSingleChart, true);
  assert.equal(chartExcerpt.canToggleCollapse, false);
  assert.equal(chartExcerpt.canOverrideExecutionChannel, false);
  assert.equal(chartExcerpt.canBranchFollowUp, true);

  const importedFile = resolveNodeActionCapabilities(fixtures.fileImported.node, {
    ...fixtures.fileImported.ctx,
    readOnly: false,
    presentation: false,
  });
  assert.equal(importedFile.canOpenSourceReader, true);
  assert.equal(importedFile.canToggleCollapse, false);
  assert.equal(importedFile.canOverrideExecutionChannel, false);
  assert.equal(importedFile.canEditWorkspacePath, true);
  assert.equal(importedFile.canRelocateSourcePath, true);
  assert.equal(importedFile.canReplaceSourceCopy, true);
  assert.equal(importedFile.canCreateSourceExcerpt, true);
  assert.equal(importedFile.canOpenSourceWithSystemApp, true);
  assert.equal(importedFile.canDetachFolderEntry, false);

  const folder = resolveNodeActionCapabilities(fixtures.fileFolder.node, {
    ...fixtures.fileFolder.ctx,
    readOnly: false,
    presentation: false,
  });
  assert.equal(folder.canDetachFolderEntry, true);
  assert.equal(folder.canReplaceSourceCopy, false);
  assert.equal(folder.canOpenSourceWithSystemApp, true);

  const frame = resolveNodeActionCapabilities(fixtures.frameNode.node, {
    ...fixtures.frameNode.ctx,
    readOnly: false,
    presentation: false,
  });
  assert.equal(frame.canToggleCollapse, false);
  assert.equal(frame.canBranchFollowUp, false);
  assert.equal(frame.canPromoteToWorkItem, false);
  assert.equal(frame.canDuplicate, true);
  assert.equal(frame.canOpenFullscreen, false);
  assert.equal(frame.canEditFrameTitle, true);
  assert.equal(frame.canSuggestFrameTitle, true);
  assert.equal(frame.canEditDisplayAlias, false);

  const regionFrameNode = makeNode({
    id: 'frame-region-1',
    data: {
      kind: 'frame',
      question: '规格区域',
      phytoryRegionId: 'region-spec-126',
    },
  });
  const regionFrameCaps = resolveNodeActionCapabilities(regionFrameNode, {
    readOnly: false,
    presentation: false,
    projectId: 'proj-1',
  });
  assert.equal(regionFrameCaps.canEditFrameTitle, false);
  assert.equal(regionFrameCaps.canSuggestFrameTitle, false);
  assert.equal(regionFrameCaps.canEditDisplayAlias, false);
  assert.equal(regionFrameCaps.canEditThoughtTitle, false);

  assert.equal(completed.canEditThoughtTitle, true);
  assert.equal(completed.canRegenerateNodeTitle, true);
  assert.equal(completed.canUnlockNodeTitle, false);
  assert.equal(completed.canEditDisplayAlias, false);
  assert.equal(triage.canEditThoughtTitle, false);
  assert.equal(triage.canEditDisplayAlias, false);
  assert.equal(composed.canEditDisplayAlias, true);
  assert.equal(note.canEditDisplayAlias, true);
  assert.equal(chartExcerpt.canEditDisplayAlias, true);
  assert.equal(importedFile.canEditDisplayAlias, true);
  assert.equal(folder.canEditDisplayAlias, true);
});

test('projectId: null blocks live composed-view edits and project-scoped source mutations while keeping static composed-view edits allowed', () => {
  const fixtures = makeFixtureByKind(false);

  const staticComposed = resolveNodeActionCapabilities(fixtures.composedView.node, {
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectId: null,
    workspaceId: 'ws-1',
  });
  assert.equal(staticComposed.canEditComposedView, true);
  assert.equal(staticComposed.canReorderComposedViewBlocks, true);

  const liveComposedNode = makeNode({
    id: 'composed-live-1',
    data: {
      kind: 'thought',
      question: '实时组合视图',
      canvasResearchView: {
        ...(fixtures.composedView.node.data.canvasResearchView as Record<string, unknown>),
        mode: 'live',
        projectId: 'proj-1',
      },
    },
  }, false);

  const liveNullProject = resolveNodeActionCapabilities(liveComposedNode, {
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectId: null,
    workspaceId: 'ws-1',
  });
  assert.equal(liveNullProject.canEditComposedView, false);
  assert.equal(liveNullProject.canReorderComposedViewBlocks, false);

  const liveOtherProject = resolveNodeActionCapabilities(liveComposedNode, {
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectId: 'proj-other',
    workspaceId: 'ws-1',
  });
  assert.equal(liveOtherProject.canEditComposedView, false);
  assert.equal(liveOtherProject.canReorderComposedViewBlocks, false);

  const liveMatchingProject = resolveNodeActionCapabilities(liveComposedNode, {
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectId: 'proj-1',
    workspaceId: 'ws-1',
  });
  assert.equal(liveMatchingProject.canEditComposedView, true);
  assert.equal(liveMatchingProject.canReorderComposedViewBlocks, true);

  const importedFileNullProject = resolveNodeActionCapabilities(fixtures.fileImported.node, {
    ...fixtures.fileImported.ctx,
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectId: null,
  });
  assert.equal(importedFileNullProject.canReplaceSourceCopy, false);
  assert.equal(importedFileNullProject.canCreateSourceExcerpt, false);
  assert.equal(importedFileNullProject.canDetachFolderEntry, false);
  assert.equal(importedFileNullProject.canEditWorkspacePath, true);

  const folderNullProject = resolveNodeActionCapabilities(fixtures.fileFolder.node, {
    ...fixtures.fileFolder.ctx,
    readOnly: false,
    presentation: false,
    switchingProject: false,
    projectId: null,
  });
  assert.equal(folderNullProject.canDetachFolderEntry, false);
  assert.equal(folderNullProject.canCreateSourceExcerpt, false);
  assert.equal(folderNullProject.canReplaceSourceCopy, false);
  assert.equal(folderNullProject.canEditWorkspacePath, true);
});

test('read-only inspection capabilities stay preserved across readOnly, presentation, switchingProject, and archived', () => {
  const gatedContexts: Array<Pick<NodeActionPolicyContext, 'readOnly' | 'presentation' | 'switchingProject'>> = [
    { readOnly: true, presentation: false, switchingProject: false },
    { readOnly: false, presentation: true, switchingProject: false },
    { readOnly: false, presentation: false, switchingProject: true },
  ];

  for (const archived of [false, true]) {
    const fixtures = makeFixtureByKind(archived);
    for (const ctx of [...gatedContexts, { readOnly: false, presentation: false, switchingProject: false }]) {
      if (!ctx.readOnly && !ctx.presentation && !ctx.switchingProject && !archived) continue;

      const completed = resolveNodeActionCapabilities(fixtures.thoughtCompleted.node, {
        ...fixtures.thoughtCompleted.ctx,
        ...ctx,
      });
      assert.equal(completed.canOpenDetails, true);
      assert.equal(completed.canOpenComposedViewDrawer, false);
      assert.equal(completed.canOpenFullscreen, true);
      assert.equal(completed.canOpenSession, true);
      assert.equal(completed.canLocateLinkedChartViewer, true);
      assert.equal(completed.canOpenSourceReader, false);

      const composed = resolveNodeActionCapabilities(fixtures.composedView.node, {
        ...fixtures.composedView.ctx,
        ...ctx,
      });
      assert.equal(composed.canOpenDetails, false);
      assert.equal(composed.canOpenComposedViewDrawer, true);
      assert.equal(composed.canOpenFullscreen, true);

      const file = resolveNodeActionCapabilities(fixtures.fileImported.node, {
        ...fixtures.fileImported.ctx,
        ...ctx,
      });
      assert.equal(file.canOpenDetails, true);
      assert.equal(file.canOpenSourceReader, true);
      assert.equal(file.canOpenFullscreen, false);

      const frame = resolveNodeActionCapabilities(fixtures.frameNode.node, {
        ...fixtures.frameNode.ctx,
        ...ctx,
      });
      assert.equal(frame.canOpenDetails, true);
      assert.equal(frame.canOpenFullscreen, false);
    }
  }
});

test('linkNode, thoughtDraft, waiting/cancelled states, unlinked charts, domainDocReceipts, diagnostic workItem, and file sourceTarget variants resolve accurately', () => {
  const fixtures = makeFixtureByKind(false);

  const linkCaps = resolveNodeActionCapabilities(fixtures.linkNode.node, {
    ...fixtures.linkNode.ctx,
    readOnly: false,
  });
  assert.equal(linkCaps.canBranchFollowUp, true);
  assert.equal(linkCaps.canOpenFullscreen, true);
  assert.equal(linkCaps.canPromoteToWorkItem, true);
  assert.equal(linkCaps.canToggleCollapse, false);
  assert.equal(linkCaps.canOverrideExecutionChannel, false);
  assert.equal(linkCaps.canEditStickyNote, false);

  const thoughtDraftNode = makeNode({
    id: 'thought-draft-1',
    data: {
      kind: 'thought',
      question: '草稿问题',
      questionDraft: { version: 1, requestId: 'req-1', projectId: 'proj-1', question: '草稿问题' },
    },
  });
  const thoughtDraftCaps = resolveNodeActionCapabilities(thoughtDraftNode, {
    readOnly: false,
    projectId: 'proj-1',
    workspaceId: 'ws-1',
  });
  assert.equal(thoughtDraftCaps.canBranchFollowUp, false);
  assert.equal(thoughtDraftCaps.canOverrideExecutionChannel, true);

  const waitingNode = makeNode({
    id: 'thought-waiting-1',
    data: {
      kind: 'thought',
      question: '等待确认',
      dshSessionId: 'sess-wait',
      dshTurnState: 'waiting',
    },
  });
  const waitingCaps = resolveNodeActionCapabilities(waitingNode, { readOnly: false, projectId: 'proj-1' });
  assert.equal(waitingCaps.canSyncDshTurn, true);
  assert.equal(waitingCaps.canCancelDshTurn, true);
  assert.equal(waitingCaps.canBranchFollowUp, true);

  const cancelledNode = makeNode({
    id: 'thought-cancelled-1',
    data: {
      kind: 'thought',
      question: '已取消',
      dshSessionId: 'sess-cancel',
      dshTurnState: 'cancelled',
    },
  });
  const cancelledCaps = resolveNodeActionCapabilities(cancelledNode, { readOnly: false, projectId: 'proj-1' });
  assert.equal(cancelledCaps.canSyncDshTurn, false);
  assert.equal(cancelledCaps.canCancelDshTurn, false);

  const unlinkedChartsCaps = resolveNodeActionCapabilities(fixtures.thoughtCompleted.node, {
    ...fixtures.thoughtCompleted.ctx,
    hasLinkedChartViewer: false,
    readOnly: false,
  });
  assert.equal(unlinkedChartsCaps.canLocateLinkedChartViewer, false);
  assert.equal(unlinkedChartsCaps.canExtractCharts, true);

  const diagNode = makeNode({
    id: 'work-diag-1',
    data: {
      kind: 'thought',
      question: '诊断环节点',
      workItemProjection: {
        item: {
          id: 'DIAG-1',
          kind: 'diagnostic',
          domain: 'workflow',
          state: 'open',
          title: '诊断标题',
          body: '诊断正文',
          relativePath: '.phytory/work/DIAG-1.md',
          etag: 'etag-diag',
        },
        blockers: [],
        isFrontier: true,
        isAttention: false,
        linkedArtifacts: [],
      },
    },
  });
  const diagCaps = resolveNodeActionCapabilities(diagNode, { readOnly: false, projectId: 'proj-1' });
  assert.equal(diagCaps.canConvertTriageToDiagnostic, false);
  assert.equal(diagCaps.canEditWorkItem, true);
  assert.equal(diagCaps.canOpenWorkItemWizard, true);

  const fileMissing = resolveNodeActionCapabilities(fixtures.fileImported.node, {
    readOnly: false,
    projectId: 'proj-1',
    workspaceId: 'ws-1',
    sourceTarget: {
      isFolder: false,
      sourceOrigin: 'imported-copy',
      hasWorkspacePath: true,
      handleId: 'h-1',
      degradationCode: 'missing',
    },
  });
  assert.equal(fileMissing.canRelocateSourcePath, true);
  assert.equal(fileMissing.canOpenSourceWithSystemApp, false);

  const fileWorkspaceRef = resolveNodeActionCapabilities(fixtures.fileImported.node, {
    readOnly: false,
    projectId: 'proj-1',
    workspaceId: 'ws-1',
    sourceTarget: {
      isFolder: false,
      sourceOrigin: 'workspace-ref',
      hasWorkspacePath: true,
      degradationCode: null,
    },
  });
  assert.equal(fileWorkspaceRef.canReplaceSourceCopy, false);
  assert.equal(fileWorkspaceRef.canOpenSourceWithSystemApp, true);

  const fileNoWorkspaceNoHandle = resolveNodeActionCapabilities(fixtures.fileImported.node, {
    readOnly: false,
    projectId: 'proj-1',
    workspaceId: null,
    sourceTarget: {
      isFolder: false,
      sourceOrigin: 'local-preview',
      hasWorkspacePath: false,
      degradationCode: null,
    },
  });
  assert.equal(fileNoWorkspaceNoHandle.canOpenSourceWithSystemApp, false);

  const fileLocalHandle = resolveNodeActionCapabilities(fixtures.fileImported.node, {
    readOnly: false,
    projectId: 'proj-1',
    workspaceId: null,
    sourceTarget: {
      isFolder: false,
      sourceOrigin: 'local-preview',
      hasWorkspacePath: false,
      handleId: 'h1',
      degradationCode: null,
    },
  });
  assert.equal(fileLocalHandle.canOpenSourceWithSystemApp, true);
});

test('ADR-0033 F3: empty-response error/cancelled thoughts suppress promote and reject while partial-response thoughts preserve them', () => {
  const emptyErrorThought = makeNode({
    id: 'thought-empty-error',
    data: {
      kind: 'thought',
      question: '504 超时问题',
      response: '   ',
      dshSessionId: 'sess-504',
      dshTurnState: 'error',
      dshTurnError: 'HTTP 504 Gateway Timeout',
    },
  });
  const emptyErrorCaps = resolveNodeActionCapabilities(emptyErrorThought, {
    readOnly: false,
    projectId: 'proj-1',
    workspaceId: 'ws-1',
  });
  assert.equal(emptyErrorCaps.canMutateNode, true);
  assert.equal(emptyErrorCaps.canSyncDshTurn, true);
  assert.equal(emptyErrorCaps.canPromoteToWorkItem, false);
  assert.equal(emptyErrorCaps.canToggleRejectedExploration, false);

  const emptyCancelledThought = makeNode({
    id: 'thought-empty-cancelled',
    data: {
      kind: 'thought',
      question: '被手动中断的问题',
      response: '',
      dshSessionId: 'sess-cancel-empty',
      dshTurnState: 'cancelled',
    },
  });
  const emptyCancelledCaps = resolveNodeActionCapabilities(emptyCancelledThought, {
    readOnly: false,
    projectId: 'proj-1',
    workspaceId: 'ws-1',
  });
  assert.equal(emptyCancelledCaps.canMutateNode, true);
  assert.equal(emptyCancelledCaps.canPromoteToWorkItem, false);
  assert.equal(emptyCancelledCaps.canToggleRejectedExploration, false);

  const partialErrorThought = makeNode({
    id: 'thought-partial-error',
    data: {
      kind: 'thought',
      question: '中途断流但有有效输出',
      response: '已经产出初步统计结论 p = 0.002。',
      dshSessionId: 'sess-partial',
      dshTurnState: 'error',
      dshTurnError: 'Stream interrupted',
    },
  });
  const partialErrorCaps = resolveNodeActionCapabilities(partialErrorThought, {
    readOnly: false,
    projectId: 'proj-1',
    workspaceId: 'ws-1',
  });
  assert.equal(partialErrorCaps.canPromoteToWorkItem, true);
  assert.equal(partialErrorCaps.canToggleRejectedExploration, true);

  // Empty-error failed turn (`dshTurnState === 'error'` with empty/missing `dshTurnError`) must still allow sync when `dshSessionId` exists
  const emptyMsgErrorThought = makeNode({
    id: 'thought-empty-msg-error',
    data: {
      kind: 'thought',
      question: '无错误详情的失败回合',
      response: '',
      dshSessionId: 'sess-empty-msg',
      dshTurnState: 'error',
      dshTurnError: '',
    },
  });
  const emptyMsgErrorCaps = resolveNodeActionCapabilities(emptyMsgErrorThought, {
    readOnly: false,
    projectId: 'proj-1',
    workspaceId: 'ws-1',
  });
  assert.equal(emptyMsgErrorCaps.canSyncDshTurn, true);

  const emptyMsgNoSessionThought = makeNode({
    id: 'thought-empty-msg-no-sess',
    data: {
      kind: 'thought',
      question: '无会话 ID 的失败回合',
      response: '',
      dshTurnState: 'error',
    },
  });
  const emptyMsgNoSessionCaps = resolveNodeActionCapabilities(emptyMsgNoSessionThought, {
    readOnly: false,
    projectId: 'proj-1',
    workspaceId: 'ws-1',
  });
  assert.equal(emptyMsgNoSessionCaps.canSyncDshTurn, false);
});

test('useNodeCapabilities and resolveNodeCapabilitiesFromState derive capabilities from live WorkbenchState without synthetic throwaway nodes', async () => {
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { resetWorkbenchStore, syncWorkbenchSsrState } = await import('./test-adapters.ts');

  const fixtures = makeFixtureByKind(false);
  const thoughtCardProps = {
    id: fixtures.thoughtCompleted.node.id,
    data: fixtures.thoughtCompleted.node.data,
  };

  assert.equal(
    resolveNodeCapabilitiesFromState(null, {
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      projectRecovery: null,
      source: 'project',
      projectId: 'proj-1',
      phytoryWorkspaceId: 'ws-1',
    }),
    null,
  );

  const corpusFileCaps = resolveNodeCapabilitiesFromState(
    fixtures.fileImported.node,
    {
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      projectRecovery: null,
      source: 'corpus',
      projectId: 'proj-1',
      phytoryWorkspaceId: 'ws-1',
    },
  );
  assert.equal(corpusFileCaps.canCreateSourceExcerpt, false);
  assert.equal(corpusFileCaps.canReplaceSourceCopy, false);

  let capturedThought: NodeActionCapabilities | null = null;
  let capturedNull: NodeActionCapabilities | null = null;
  let capturedSourceReader: NodeActionCapabilities | null = null;

  function CapabilityProbe() {
    capturedThought = useNodeCapabilities(thoughtCardProps, { hasLinkedChartViewer: true });
    capturedNull = useNodeCapabilities(undefined);
    capturedSourceReader = useNodeCapabilities(fixtures.fileImported.node, {
      sourceTarget: {
        isFolder: false,
        hasWorkspacePath: true,
        degradationCode: 'missing',
      },
    });
    return React.createElement('span', {
      'data-can-mutate': String(capturedThought?.canMutateNode),
    });
  }

  try {
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'proj-1',
      phytoryWorkspaceId: 'ws-1',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      projectRecovery: null,
      nodes: [fixtures.thoughtCompleted.node, fixtures.fileImported.node],
      edges: [],
    });

    const htmlWritable = renderToStaticMarkup(React.createElement(CapabilityProbe));
    assert.match(htmlWritable, /data-can-mutate="true"/);
    assert.equal(capturedNull, null);
    assert.equal(capturedThought!.canMutateNode, true);
    assert.equal(capturedThought!.canLocateLinkedChartViewer, true);
    assert.equal(capturedSourceReader!.canRelocateSourcePath, true);
    assert.equal(capturedSourceReader!.canOpenSourceWithSystemApp, false);

    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'proj-1',
      phytoryWorkspaceId: 'ws-1',
      readOnly: false,
      recordPresentation: true,
      switchingProject: false,
      projectRecovery: null,
      nodes: [fixtures.thoughtCompleted.node, fixtures.fileImported.node],
      edges: [],
    });
    const htmlPresentation = renderToStaticMarkup(React.createElement(CapabilityProbe));
    assert.match(htmlPresentation, /data-can-mutate="false"/);
    assert.equal(capturedThought!.canMutateNode, false);
    assert.equal(capturedThought!.canOpenDetails, true);
  } finally {
    resetWorkbenchStore();
  }
});
