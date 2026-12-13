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

        const htmlDrawerThoughtCompleted = wrap(React.createElement(CanvasRightDrawer, {
          node: {
            id: 't-done',
            type: 'thought',
            position: { x: 0, y: 0 },
            data: {
              kind: 'thought',
              question: 'Q',
              attachmentNames: [],
              branchContext: '',
              evidence: null,
              response: 'Completed answer',
              dshTurnState: 'completed',
              dshSessionId: 'sess-done',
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
        };
      }
    `,
  });

  try {
    const res = (harness.exports.runTests as () => Record<string, string>)();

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
    assert.equal(res.htmlDrawerThought.includes('data-drawer-handoff'), false);

    assert.equal(res.htmlDrawerThoughtCompleted.includes('data-drawer-wait-what'), true);
    assert.equal(res.htmlDrawerThoughtCompleted.includes('白话解释'), true);
    assert.equal(res.htmlDrawerThoughtCompleted.includes('data-drawer-handoff'), true);
    assert.equal(res.htmlDrawerThoughtCompleted.includes('交接续跑'), true);
    assert.equal(res.htmlDrawerThoughtCompleted.includes('/wait-what'), false);
    assert.equal(res.htmlDrawerThoughtCompleted.includes('/handoff'), false);

    assert.equal(res.htmlDrawerWork.includes('data-drawer-work-meta'), true);
    assert.equal(res.htmlDrawerWork.includes('data-drawer-work-body'), true);
    assert.equal(res.htmlDrawerWork.includes('编辑标题与正文'), true);
    assert.equal(res.htmlDrawerWork.includes('人工向导'), true);
    assert.equal(res.htmlDrawerWork.includes('转故障诊断环'), true);
  } finally {
    await harness.dispose();
  }
});
