import test from 'node:test';
import assert from 'node:assert';
import { loadTsxHarness } from './test-tsx-ssr.ts';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));

test('ThoughtNodeCard, ContentNodeCard, WorkItemNodeCard and CanvasRightDrawer ergonomics tests', async () => {
  const harness = await loadTsxHarness({
    resolveDir: LIB_DIR,
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';
      import { ContentNodeCard } from '../canvas/nodes/ContentNodeCard.tsx';
      import { WorkItemNodeCard } from '../canvas/nodes/WorkItemNodeCard.tsx';
      import { CanvasRightDrawer } from '../canvas/CanvasRightDrawer.tsx';
      import * as specHandoffPanel from '../canvas/PhytorySpecHandoffPanel.tsx';
      import { useWorkbench } from '../store.ts';

      export function runTests() {
        const wrap = (el: React.ReactElement) => renderToString(React.createElement(ReactFlowProvider, null, el));

        const htmlThought = wrap(React.createElement(ThoughtNodeCard, {
          id: 'thought-1',
          data: {
            kind: 'thought',
            question: 'What is Phytory?',
            attachmentNames: [],
            branchContext: '',
            evidence: null,
            response: 'R',
            dshTurnState: 'completed',
          },
          selected: false,
        }));

        const htmlThoughtErr = wrap(React.createElement(ThoughtNodeCard, {
          id: 'thought-2',
          data: {
            kind: 'thought',
            question: 'Failing question',
            attachmentNames: [],
            branchContext: '',
            evidence: null,
            response: '',
            dshTurnState: 'error',
            dshTurnError: 'Err',
            dshSessionId: 'sess-1',
          },
          selected: false,
        }));

        const htmlContent = wrap(React.createElement(ContentNodeCard, {
          id: 'content-1',
          data: {
            kind: 'file',
            question: 'File question',
            attachmentNames: ['a.pdf'],
            workspacePath: 'doc.md',
            workspacePathStatus: 'matched',
          },
          selected: false,
        }));

        const htmlWork = wrap(React.createElement(WorkItemNodeCard, {
          id: 'work-1',
          data: {
            kind: 'work-item',
            workItemProjection: {
              item: {
                id: 'WI-87',
                kind: 'triage',
                domain: 'workflow',
                state: 'open',
                title: 'Title',
                body: 'Body',
                relativePath: '.phytory/work/WI-87.md',
                etag: '123',
              },
              blockers: [],
              isFrontier: true,
              isAttention: false,
              linkedArtifacts: [],
            },
          },
          selected: false,
        }));

        const htmlDrawerThought = wrap(React.createElement(CanvasRightDrawer, {
          node: {
            id: 't-err',
            type: 'thought',
            position: { x: 0, y: 0 },
            data: {
              kind: 'thought',
              question: 'Q',
              attachmentNames: [],
              branchContext: '',
              evidence: null,
              response: '',
              dshTurnState: 'error',
              dshTurnError: 'Err',
              dshSessionId: 'sess-2',
            },
          },
          onClose: () => {},
        }));

        const prevState = useWorkbench.getState();
        const prevWs = prevState.phytoryWorkspaceId;
        const prevSnap = prevState.phytorySnapshot;
        const prevReadOnly = prevState.readOnly;
        useWorkbench.setState({
          readOnly: false,
          phytoryWorkspaceId: 'ws-ergonomics',
          phytorySnapshot: { initialized: true, workItems: [], edges: [], frontierIds: [], attentionIds: [] } as never,
        });
        let htmlDrawerThoughtCompleted = '';
        try {
          htmlDrawerThoughtCompleted = wrap(React.createElement(CanvasRightDrawer, {
            node: {
              id: 't-done',
              type: 'thought',
              position: { x: 0, y: 0 },
              data: {
                kind: 'thought',
                question: '介绍一下这个数据',
                summary: '数据概览',
                attachmentNames: [],
                branchContext: '',
                evidence: null,
                response: '这里是一段已完成的回答内容。',
                dshTurnState: 'completed',
                dshSessionId: 'sess-done',
              },
            },
            onClose: () => {},
          }));
        } finally {
          useWorkbench.setState({
            readOnly: prevReadOnly,
            phytoryWorkspaceId: prevWs,
            phytorySnapshot: prevSnap,
          });
        }

        const htmlDrawerWork = wrap(React.createElement(CanvasRightDrawer, {
          node: {
            id: 'w-1',
            type: 'work-item',
            position: { x: 0, y: 0 },
            data: {
              kind: 'work-item',
              workItemProjection: {
                item: {
                  id: 'WI-87',
                  kind: 'triage',
                  domain: 'workflow',
                  state: 'open',
                  title: 'Title',
                  body: 'Body',
                  relativePath: '.phytory/work/WI-87.md',
                  etag: '123',
                },
                blockers: [],
                isFrontier: true,
                isAttention: false,
                linkedArtifacts: [],
              },
            },
          },
          onClose: () => {},
        }));

        return {
          htmlThought,
          htmlThoughtErr,
          htmlContent,
          htmlWork,
          htmlDrawerThought,
          htmlDrawerThoughtCompleted,
          htmlDrawerWork,
          hasWayfinderPanel: typeof (specHandoffPanel as Record<string, unknown>).WayfinderToSpecInlinePanel === 'function',
          hasSessionToSpecTrigger: 'SessionToSpecInlineTrigger' in specHandoffPanel,
        };
      }
    `,
  });

  try {
    const res = (harness.exports.runTests as () => Record<string, unknown>)() as {
      htmlThought: string;
      htmlThoughtErr: string;
      htmlContent: string;
      htmlWork: string;
      htmlDrawerThought: string;
      htmlDrawerThoughtCompleted: string;
      htmlDrawerWork: string;
      hasWayfinderPanel: boolean;
      hasSessionToSpecTrigger: boolean;
    };

    assert.equal(res.htmlThought.includes('data-thought-promote-btn'), false);
    assert.equal(res.htmlThought.includes('data-wait-what-trigger'), false);
    assert.equal(res.htmlThought.includes('data-handoff-trigger'), false);

    assert.equal(res.htmlThoughtErr.includes('data-dsh-resume-btn'), true);
    assert.equal(res.htmlThoughtErr.includes('data-dsh-edit-retry-btn'), true);
    assert.equal(res.htmlThoughtErr.includes('data-dsh-sync-btn'), false);

    assert.equal(res.htmlContent.includes('data-material-ask-header-btn'), false);
    assert.equal(res.htmlContent.includes('data-material-ask-btn'), true);
    assert.equal(res.htmlContent.includes('data-workspace-path-pill'), true);

    assert.equal(res.htmlWork.includes('data-work-state-select'), true);
    assert.equal(res.htmlWork.includes('data-work-claim-btn'), true);
    assert.equal(res.htmlWork.includes('data-card-open-drawer'), true);
    assert.equal(res.htmlWork.includes('data-work-edit-btn'), false);
    assert.equal(res.htmlWork.includes('data-work-wizard-btn'), false);

    assert.equal(res.htmlDrawerThought.includes('data-drawer-dsh-sync'), true);
    assert.equal(res.htmlDrawerThought.includes('data-drawer-dsh-resume'), true);
    assert.equal(res.htmlDrawerThought.includes('data-drawer-dsh-edit-retry'), true);
    assert.equal(res.htmlDrawerThought.includes('data-drawer-wait-what'), false);
    assert.equal(res.htmlDrawerThought.includes('白话解释'), false);
    assert.equal(res.htmlDrawerThought.includes('data-drawer-handoff'), false);
    assert.equal(res.htmlDrawerThought.includes('交接续跑'), false);
    assert.equal(res.htmlDrawerThought.includes('/wait-what'), false);
    assert.equal(res.htmlDrawerThought.includes('/handoff'), false);

    // Completed free thought node with bound & initialized workspace renders pure reading drawer without bottom toolbox or static /to-spec form.
    assert.equal(res.htmlDrawerThoughtCompleted.includes('data-drawer-comparative-replay'), false);
    assert.equal(res.htmlDrawerThoughtCompleted.includes('data-drawer-reject-toggle'), false);
    assert.equal(res.htmlDrawerThoughtCompleted.includes('data-drawer-wait-what'), false);
    assert.equal(res.htmlDrawerThoughtCompleted.includes('data-drawer-handoff'), false);
    assert.equal(res.htmlDrawerThoughtCompleted.includes('data-session-to-spec-open'), false);
    assert.equal(res.htmlDrawerThoughtCompleted.includes('data-session-to-spec-panel'), false);
    assert.equal(res.htmlDrawerThoughtCompleted.includes('节点扩展操作'), false);
    assert.equal(res.htmlDrawerThoughtCompleted.includes('/to-spec'), false);
    assert.equal(res.htmlDrawerThoughtCompleted.includes('这里是一段已完成的回答内容。'), true);

    assert.equal(res.hasWayfinderPanel, true);
    assert.equal(res.hasSessionToSpecTrigger, false);

    assert.equal(res.htmlDrawerWork.includes('data-drawer-work-meta'), true);
    assert.equal(res.htmlDrawerWork.includes('data-drawer-work-body'), true);
    assert.equal(res.htmlDrawerWork.includes('编辑标题与正文'), true);
    assert.equal(res.htmlDrawerWork.includes('人工向导'), true);
    assert.equal(res.htmlDrawerWork.includes('转故障诊断环'), true);
  } finally {
    await harness.dispose();
  }
});

test('ThoughtNodeCard never renders PaperDraftGateBanner or PhaseBoundaryBar across completed, high-token, paper-draft, and archived states (#328)', async () => {
  const harness = await loadTsxHarness<{
    renderStates: () => Record<string, string>;
  }>({
    resolveDir: LIB_DIR,
    contents: `
      import React from 'react';
      import { renderToString } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { ThoughtNodeCard } from '../canvas/nodes/ThoughtNodeCard.tsx';
      import { useWorkbench } from '../store.ts';
      import { decodeGraph } from '../lib/model.ts';

      export function renderStates() {
        const cases = [
          {
            key: 'completed',
            data: {
              kind: 'thought',
              question: '分析队列基线',
              response: '已完成分析。',
              dshTurnState: 'completed',
              tokenCount: 24_000,
              phaseBoundaryReady: true,
              phaseBoundaryDismissed: false,
            },
          },
          {
            key: 'highTokens',
            data: {
              kind: 'thought',
              question: '长会话追问',
              response: '上下文占用很高。',
              dshTurnState: 'completed',
              tokenCount: 165_000,
              phaseBoundaryReady: true,
              phaseBoundaryDismissed: false,
            },
          },
          {
            key: 'paperDraft',
            data: {
              kind: 'thought',
              question: '/paper-draft Results',
              response: '初稿草拟。',
              dshTurnState: 'completed',
              tokenCount: 40_000,
              phaseBoundaryReady: true,
              phaseBoundaryDismissed: false,
            },
          },
          {
            key: 'archived',
            data: {
              kind: 'thought',
              question: '/paper-draft Discussion',
              response: '已归档节点。',
              dshTurnState: 'completed',
              tokenCount: 165_000,
              phaseBoundaryReady: true,
              phaseBoundaryDismissed: false,
              archived: true,
            },
          },
        ];

        const out: Record<string, string> = {};
        const prevInit = { ...useWorkbench.getInitialState() };
        try {
          for (const c of cases) {
            const graph = decodeGraph({
              nodes: [{ id: 'n-' + c.key, position: { x: 0, y: 0 }, data: c.data }],
              edges: [],
            })!;
            const node = graph.nodes[0]!;
            useWorkbench.setState({
              ready: true,
              source: 'project',
              projectId: 'p-328',
              readOnly: false,
              switchingProject: false,
              projectRecovery: null,
              nodes: graph.nodes,
              edges: graph.edges,
            });
            Object.assign(useWorkbench.getInitialState(), useWorkbench.getState());
            out[c.key] = renderToString(
              React.createElement(
                ReactFlowProvider,
                null,
                React.createElement(ThoughtNodeCard, { id: node.id, data: node.data as never, selected: true }),
              ),
            );
          }
          return out;
        } finally {
          Object.assign(useWorkbench.getInitialState(), prevInit);
        }
      }
    `,
  });

  try {
    const rendered = harness.exports.renderStates();
    for (const [state, html] of Object.entries(rendered)) {
      assert.doesNotMatch(html, /data-paper-draft-gate=/, `${state} must not render PaperDraftGateBanner`);
      assert.doesNotMatch(html, /data-phase-boundary-bar=/, `${state} must not render PhaseBoundaryBar`);
      assert.doesNotMatch(html, /data-phase-option=/, `${state} must not render PhaseBoundaryBar option buttons`);
    }
  } finally {
    await harness.dispose();
  }
});
