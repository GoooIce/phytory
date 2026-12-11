import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeDraftAutocompletePlacement } from './draft-autocomplete-placement.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

test('computeDraftAutocompletePlacement opens downward mid-screen and flips upward near viewport bottom', () => {
  const midScreen = computeDraftAutocompletePlacement({
    anchorTop: 280,
    anchorBottom: 372,
    viewportTop: 48,
    viewportBottom: 900,
  });
  assert.equal(midScreen.placement, 'bottom');
  assert.equal(midScreen.maxHeightPx, 240);

  const nearBottom = computeDraftAutocompletePlacement({
    anchorTop: 710,
    anchorBottom: 802,
    viewportTop: 48,
    viewportBottom: 900,
  });
  assert.equal(nearBottom.placement, 'top');
  assert.equal(nearBottom.maxHeightPx, 240);

  const nearTop = computeDraftAutocompletePlacement({
    anchorTop: 64,
    anchorBottom: 156,
    viewportTop: 48,
    viewportBottom: 900,
  });
  assert.equal(nearTop.placement, 'bottom');
  assert.equal(nearTop.maxHeightPx, 240);
});

test('computeDraftAutocompletePlacement clamps maxHeightPx on tight viewports and accounts for canvas zoom scale', () => {
  // Tight viewport where space above (170px) beats space below (90px) but is below 240px preferred height.
  const tightFlip = computeDraftAutocompletePlacement({
    anchorTop: 230,
    anchorBottom: 310,
    viewportTop: 48,
    viewportBottom: 412,
  });
  assert.equal(tightFlip.placement, 'top');
  assert.equal(tightFlip.maxHeightPx, 170);

  // Zoomed-in canvas (scale = 1.5): 240px local menu requires 360px screen pixels.
  // Only 210px screen pixels below (< 360px), 480px above -> flips upward and gets full 240px local height.
  const zoomedIn = computeDraftAutocompletePlacement({
    anchorTop: 540,
    anchorBottom: 678,
    viewportTop: 48,
    viewportBottom: 900,
    scale: 1.5,
  });
  assert.equal(zoomedIn.placement, 'top');
  assert.equal(zoomedIn.maxHeightPx, 240);

  // Zoomed-out canvas (scale = 0.75): 240px local menu only needs 180px screen pixels -> stays bottom.
  const zoomedOut = computeDraftAutocompletePlacement({
    anchorTop: 580,
    anchorBottom: 650,
    viewportTop: 48,
    viewportBottom: 860,
    scale: 0.75,
  });
  assert.equal(zoomedOut.placement, 'bottom');
  assert.equal(zoomedOut.maxHeightPx, 240);
});

test('canvas draft card renders floating anchored / and @ popovers without mutating session mode', async () => {
  const harness = await loadTsxHarness<{
    renderFloatingDraftPopups: () => Promise<{
      slashHtml: string;
      mentionHtml: string;
      idleHtml: string;
    }>;
  }>({
    resolveDir,
    sourcefile: 'draft-floating-autocomplete-ssr.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ResearchCanvasDraftInput } from '../canvas/ResearchCanvasDraftInput.tsx';
      import { createTestHostTurnPort, loadHostSkillsCatalog, withHostTurnPortAsync } from './host-turn-runtime.ts';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { emptyHistory } from './history.ts';

      function makeDraftNode(id: string, text: string) {
        return {
          id,
          position: { x: 100, y: 100 },
          data: {
            kind: 'thought' as const,
            question: text,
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
            frameColor: 'neutral' as const,
            frameCarry: false,
            evidence: null,
            evidenceSummary: '',
            createdAt: '2026-01-01T00:00:00Z',
            modifiedAt: '2026-01-01T00:00:00Z',
            questionDraft: {
              version: 1 as const,
              requestId: id,
              projectId: 'proj-float',
              intent: 'root' as const,
              sourceNodeIds: [],
              sourceSnapshots: [],
              question: text,
              branchDraftText: text,
              composition: { mode: 'entity' as const, condition: 'ln' as const, direction: 'both' as const, datasetVersion: null },
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          },
        };
      }

      export async function renderFloatingDraftPopups() {
        const port = createTestHostTurnPort({
          listSkills: async () => ({
            skills: [
              { name: 'ask-phytory', description: '方法论路由', role: 'methodology', invocationPolicy: 'user-only', source: 'project-dsh' },
            ],
            workspaceSignals: [],
            status: 'ok',
          }),
        });

        return withHostTurnPortAsync(port, async () => {
          await loadHostSkillsCatalog({ workspaceId: 'ws-float', agentPreset: 'standard' });
          const refNode = {
            id: 'ref-paper',
            position: { x: 0, y: 0 },
            data: {
              kind: 'file' as const,
              question: 'notes.md',
              response: '',
              summary: '',
              topic: '',
              branchContext: '',
              instruction: '',
              linkTitle: '',
              linkUrl: '',
              attachmentNames: ['notes.md'],
              tokenCount: 0,
              highlightCount: 0,
              isRoot: false,
              isBranch: false,
              isEvaluator: false,
              isCollapsed: false,
              archived: false,
              frameColor: 'neutral' as const,
              frameCarry: false,
              evidence: null,
              evidenceSummary: '',
              createdAt: '2026-01-01T00:00:00Z',
              modifiedAt: '2026-01-01T00:00:00Z',
            },
          };
          const slashNode = makeDraftNode('draft-slash', '/');
          const mentionNode = makeDraftNode('draft-mention', '@');
          const idleNode = makeDraftNode('draft-idle', '');

          resetWorkbenchStore({
            ready: true,
            source: 'project',
            readOnly: false,
            presentation: false,
            switchingProject: false,
            locale: 'zh',
            projectId: 'proj-float',
            projectName: 'Float',
            phytoryWorkspaceId: 'ws-float',
            agentPreset: 'standard',
            nodes: [refNode, slashNode, mentionNode, idleNode],
            edges: [],
            history: emptyHistory(),
          });

          const init = useWorkbench.getInitialState();
          const current = useWorkbench.getState();
          const prev = { ...init };
          Object.assign(init, current);
          try {
            return {
              slashHtml: renderToStaticMarkup(React.createElement(ResearchCanvasDraftInput, { nodeId: 'draft-slash' })),
              mentionHtml: renderToStaticMarkup(React.createElement(ResearchCanvasDraftInput, { nodeId: 'draft-mention' })),
              idleHtml: renderToStaticMarkup(React.createElement(ResearchCanvasDraftInput, { nodeId: 'draft-idle' })),
            };
          } finally {
            Object.assign(init, prev);
            resetWorkbenchStore();
          }
        });
      }
    `,
  });

  try {
    const out = await harness.exports.renderFloatingDraftPopups();

    assert.match(out.slashHtml, /data-draft-autocomplete-anchor="draft-slash"/);
    assert.match(out.slashHtml, /data-draft-autocomplete-open="true"/);
    assert.match(out.slashHtml, /data-draft-autocomplete-popover="slash"/);
    assert.match(out.slashHtml, /data-draft-autocomplete-placement="bottom"/);
    assert.match(out.slashHtml, /wb-skill-menu--floating/);
    assert.match(out.slashHtml, /nowheel/);
    assert.match(out.slashHtml, /role="combobox"/);
    assert.match(out.slashHtml, /aria-expanded="true"/);

    assert.match(out.mentionHtml, /data-draft-autocomplete-anchor="draft-mention"/);
    assert.match(out.mentionHtml, /data-draft-autocomplete-open="true"/);
    assert.match(out.mentionHtml, /data-draft-autocomplete-popover="mention"/);
    assert.match(out.mentionHtml, /wb-mention-menu--floating/);
    assert.match(out.mentionHtml, /data-mention-option-canvas="ref-paper"/);

    assert.match(out.idleHtml, /data-draft-autocomplete-open="false"/);
    assert.doesNotMatch(out.idleHtml, /data-draft-autocomplete-popover=/);
  } finally {
    await harness.dispose();
  }
});

test('workbench.css defines out-of-flow floating overlay positioning, flip offsets, and scroll containment for draft popups', () => {
  const cssPath = resolve(import.meta.dirname, '../styles/workbench.css');
  const css = readFileSync(cssPath, 'utf8');

  assert.match(css, /\.wb-draft-input-anchor\s*\{/);
  assert.match(css, /\.wb-draft-autocomplete-popover\s*\{[^}]*\babsolute\b/s);
  assert.match(css, /\.wb-draft-autocomplete-popover--top\s*\{[^}]*bottom:\s*calc\(100%/s);
  assert.match(css, /\.wb-draft-autocomplete-popover--bottom\s*\{[^}]*top:\s*calc\(100%/s);
  assert.match(css, /\.wb-flow-node:has\(\[data-draft-autocomplete-open=['"]true['"]\]\)\s*\{[^}]*z-index:/s);
  assert.match(css, /\.wb-skill-menu\s*\{[^}]*overscroll-behavior:\s*contain/s);
  assert.match(css, /\.wb-mention-menu\s*\{[^}]*overscroll-behavior:\s*contain/s);
  assert.match(css, /\.wb-context-caption--drop-empty\s*\{[^}]*border-dashed[^}]*bg-transparent/s);
});

test('inline draft cards render concise header labels, non-duplicated session-carry cues with parent context, and subtle dashed drop hints', async () => {
  const harness = await loadTsxHarness<{
    renderDraftErgonomics: () => Promise<{
      blankRootCardHtml: string;
      followUpCarryCardHtml: string;
      followUpWithRefCardHtml: string;
      followUpCiteCardHtml: string;
    }>;
  }>({
    resolveDir,
    sourcefile: 'draft-ergonomics-ssr.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ReactFlowProvider } from '@xyflow/react';
      import { CanvasDraftNodeCard } from '../canvas/CanvasDraftNodeCard.tsx';
      import { CanvasSemanticContextsProvider } from '../canvas/CanvasSemanticContexts.tsx';
      import { buildCanvasContextTopology } from './canvas-context-topology.ts';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { emptyHistory } from './history.ts';

      function baseData(overrides: Record<string, unknown> = {}) {
        return {
          kind: 'thought' as const,
          question: '',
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
          isRoot: false,
          isBranch: false,
          isEvaluator: false,
          isCollapsed: false,
          archived: false,
          frameColor: 'neutral' as const,
          frameCarry: false,
          evidence: null,
          evidenceSummary: '',
          createdAt: '2026-01-01T00:00:00Z',
          modifiedAt: '2026-01-01T00:00:00Z',
          ...overrides,
        };
      }

      export async function renderDraftErgonomics() {
        const parentNode = {
          id: 'p-1',
          position: { x: 0, y: 0 },
          data: baseData({
            isRoot: true,
            topic: '对比实验设计',
            question: '对比三组处理后的表型差异',
            response: '已完成三组对照统计。',
            dshSessionId: 'sess-p1',
            dshPreset: 'standard',
          }),
        };
        const refFile = {
          id: 'f-1',
          position: { x: 0, y: 300 },
          data: baseData({
            kind: 'file' as const,
            question: 'protocol.md',
            attachmentNames: ['protocol.md'],
          }),
        };
        const blankRoot = {
          id: 'd-root',
          position: { x: 500, y: 0 },
          data: baseData({
            isRoot: true,
            questionDraft: {
              version: 1 as const,
              requestId: 'd-root',
              projectId: 'proj-ergo',
              intent: 'root' as const,
              draftOrigin: 'thought' as const,
              sourceNodeIds: [],
              sourceSnapshots: [],
              question: '',
              branchDraftText: '',
              composition: { mode: 'entity' as const, condition: 'ln' as const, direction: 'both' as const, datasetVersion: null },
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          }),
        };
        const followUpCarry = {
          id: 'd-carry',
          position: { x: 500, y: 260 },
          data: baseData({
            isBranch: true,
            questionDraft: {
              version: 1 as const,
              requestId: 'd-carry',
              projectId: 'proj-ergo',
              intent: 'branch' as const,
              draftOrigin: 'branch' as const,
              branchParentNodeId: 'p-1',
              contextPassMode: 'session-carry' as const,
              sourceNodeIds: ['p-1'],
              sourceSnapshots: [],
              question: '',
              branchDraftText: '',
              composition: { mode: 'entity' as const, condition: 'ln' as const, direction: 'both' as const, datasetVersion: null },
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          }),
        };
        const followUpWithRef = {
          id: 'd-carry-ref',
          position: { x: 500, y: 520 },
          data: baseData({
            isBranch: true,
            questionDraft: {
              version: 1 as const,
              requestId: 'd-carry-ref',
              projectId: 'proj-ergo',
              intent: 'branch' as const,
              draftOrigin: 'branch' as const,
              branchParentNodeId: 'p-1',
              contextPassMode: 'session-carry' as const,
              sourceNodeIds: ['p-1', 'f-1'],
              sourceSnapshots: [],
              question: '',
              branchDraftText: '',
              composition: { mode: 'entity' as const, condition: 'ln' as const, direction: 'both' as const, datasetVersion: null },
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          }),
        };
        const followUpCite = {
          id: 'd-cite',
          position: { x: 500, y: 780 },
          data: baseData({
            isBranch: true,
            questionDraft: {
              version: 1 as const,
              requestId: 'd-cite',
              projectId: 'proj-ergo',
              intent: 'branch' as const,
              draftOrigin: 'branch' as const,
              branchParentNodeId: 'p-1',
              contextPassMode: 'output-citation' as const,
              sourceNodeIds: ['p-1'],
              sourceSnapshots: [],
              question: '',
              branchDraftText: '',
              composition: { mode: 'entity' as const, condition: 'ln' as const, direction: 'both' as const, datasetVersion: null },
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          }),
        };

        const nodes = [parentNode, refFile, blankRoot, followUpCarry, followUpWithRef, followUpCite];
        const edges = [
          { id: 'e-carry', source: 'p-1', target: 'd-carry', data: { contextPassMode: 'session-carry' as const } },
          { id: 'e-carry-ref-p', source: 'p-1', target: 'd-carry-ref', data: { contextPassMode: 'session-carry' as const } },
          { id: 'e-carry-ref-f', source: 'f-1', target: 'd-carry-ref', data: { contextPassMode: 'output-citation' as const } },
          { id: 'e-cite', source: 'p-1', target: 'd-cite', data: { contextPassMode: 'output-citation' as const } },
        ];
        const topology = buildCanvasContextTopology(nodes, edges);

        resetWorkbenchStore({
          ready: true,
          source: 'project',
          readOnly: false,
          presentation: false,
          switchingProject: false,
          locale: 'zh',
          projectId: 'proj-ergo',
          projectName: 'Ergo',
          agentPreset: 'standard',
          nodes,
          edges,
          history: emptyHistory(),
        });

        const init = useWorkbench.getInitialState();
        const current = useWorkbench.getState();
        const prev = { ...init };
        Object.assign(init, current);

        const renderCard = (node: typeof blankRoot) => renderToStaticMarkup(
          React.createElement(
            ReactFlowProvider,
            null,
            React.createElement(
              CanvasSemanticContextsProvider,
              {
                topology,
                premiseDriftMap: new Map(),
                lineageState: null,
                activeFocalNodeId: null,
              },
              React.createElement(CanvasDraftNodeCard, {
                id: node.id,
                data: node.data,
                selected: false,
              } as any),
            ),
          ),
        );

        try {
          return {
            blankRootCardHtml: renderCard(blankRoot),
            followUpCarryCardHtml: renderCard(followUpCarry),
            followUpWithRefCardHtml: renderCard(followUpWithRef),
            followUpCiteCardHtml: renderCard(followUpCite),
          };
        } finally {
          Object.assign(init, prev);
          resetWorkbenchStore();
        }
      }
    `,
  });

  try {
    const out = await harness.exports.renderDraftErgonomics();

    // 1. Blank root draft header + dashed subtle drop hint
    assert.match(out.blankRootCardHtml, /data-draft-head-label="new"[^>]*>新建对话</);
    assert.match(out.blankRootCardHtml, /wb-context-caption--drop-empty/);
    assert.match(out.blankRootCardHtml, /data-context-drop-empty="true"/);
    assert.match(out.blankRootCardHtml, /可拖入引用资料/);

    // 2. Child follow-up draft header + single clear 会话延续 toggle (no triple repetition) + concise parent context
    assert.match(out.followUpCarryCardHtml, /data-draft-head-label="follow-up"[^>]*>追问草稿</);
    assert.match(out.followUpCarryCardHtml, /data-context-pass-toggle="session-carry"[^>]*aria-pressed="true"[^>]*>会话延续</);
    assert.match(out.followUpCarryCardHtml, /data-context-pass-toggle="output-citation"[^>]*aria-pressed="false"[^>]*>仅引输出</);
    assert.match(out.followUpCarryCardHtml, /wb-context-caption--drop-empty/);
    assert.match(out.followUpCarryCardHtml, /data-context-drop-empty="true"/);
    assert.match(out.followUpCarryCardHtml, /data-dsh-strategy-hint="continue"[^>]*>[^<]*对比实验设计/);

    // Strip HTML tags (including title attributes) and count visible occurrences of 会话延续 / 延续会话: must be exactly 1!
    const visibleCarryText = out.followUpCarryCardHtml.replace(/<[^>]+>/g, ' ');
    const carryMatches = visibleCarryText.match(/会话延续|延续会话/g) ?? [];
    assert.equal(carryMatches.length, 1, `expected single clear 会话延续 cue in visible card copy, found ${carryMatches.length}: ${carryMatches.join(', ')}`);

    // 3. Child follow-up with extra attached reference uses populated caption without repeating 会话延续
    assert.doesNotMatch(out.followUpWithRefCardHtml, /data-context-drop-empty="true"/);
    assert.match(out.followUpWithRefCardHtml, /1 份文件/);
    const visibleWithRefText = out.followUpWithRefCardHtml.replace(/<[^>]+>/g, ' ');
    const withRefMatches = visibleWithRefText.match(/会话延续|延续会话/g) ?? [];
    assert.equal(withRefMatches.length, 1, `expected single 会话延续 cue even with extra ref, found ${withRefMatches.length}`);

    // 4. Child follow-up toggled to output-citation keeps concise 输出引用 strategy cue
    assert.match(out.followUpCiteCardHtml, /data-context-pass-toggle="output-citation"[^>]*aria-pressed="true"/);
    assert.match(out.followUpCiteCardHtml, /data-dsh-strategy-hint="create"[^>]*>[^<]*输出引用/);
    assert.match(out.followUpCiteCardHtml, /对比实验设计/);
  } finally {
    await harness.dispose();
  }
});
