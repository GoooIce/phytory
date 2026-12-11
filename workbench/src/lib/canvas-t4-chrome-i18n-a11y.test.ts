import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { shouldDismissInspectorOnEscape } from './a11y.ts';
import { isInspectorOverlayWidth } from './canvas-viewport-inset.ts';
import { computeSteppedZoomViewport, resolveRapidZoomBase, tierLabel } from './zoom.ts';
import { resolveLineageHudState } from './lineage-path.ts';
import { decodeGraph } from './model.ts';
import { resetWorkbenchStore, syncWorkbenchSsrState } from './test-adapters.ts';
import { enableTsxSsrEnvironment } from './test-tsx-ssr.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const WORKBENCH_CSS_PATH = resolve(LIB_DIR, '../styles/workbench.css');
const restoreTsxEnv = enableTsxSsrEnvironment({ portalInline: true });

after(() => {
  resetWorkbenchStore();
  restoreTsxEnv();
});

test('F9 narrow viewport threshold: inspector switches to overlay strictly below 760px when measured', () => {
  assert.equal(isInspectorOverlayWidth(0), false, 'unmeasured SSR width 0 stays docked');
  assert.equal(isInspectorOverlayWidth(Number.NaN), false);
  assert.equal(isInspectorOverlayWidth(680), true, '680px narrow desktop uses overlay drawer');
  assert.equal(isInspectorOverlayWidth(759), true);
  assert.equal(isInspectorOverlayWidth(760), false, '760px and above keeps side-by-side split pane');
  assert.equal(isInspectorOverlayWidth(960), false);
  assert.equal(isInspectorOverlayWidth(1440), false);
});

test('F9 Escape dismissal guard ignores IME composition, inputs/textareas/selects, and open modal dialogs', () => {
  assert.equal(shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [] }), true);
  assert.equal(shouldDismissInspectorOnEscape({ key: 'Enter', composedPath: () => [] }), false);
  assert.equal(shouldDismissInspectorOnEscape({ key: 'Escape', defaultPrevented: true, composedPath: () => [] }), false);
  assert.equal(shouldDismissInspectorOnEscape({ key: 'Escape', isComposing: true, composedPath: () => [] }), false);
  assert.equal(shouldDismissInspectorOnEscape({ key: 'Escape', keyCode: 229, composedPath: () => [] }), false);

  const inputEl = { tagName: 'INPUT' };
  const textareaEl = { tagName: 'TEXTAREA' };
  const selectEl = { tagName: 'SELECT' };
  const editableEl = { tagName: 'DIV', isContentEditable: true };
  const openDialogEl = { tagName: 'DIALOG', open: true };
  const alertDialogEl = {
    tagName: 'DIV',
    getAttribute: (name: string) => (name === 'role' ? 'alertdialog' : null),
  };

  assert.equal(shouldDismissInspectorOnEscape({ key: 'Escape', target: inputEl as unknown as EventTarget, composedPath: () => [inputEl] }), false);
  assert.equal(shouldDismissInspectorOnEscape({ key: 'Escape', target: textareaEl as unknown as EventTarget, composedPath: () => [textareaEl] }), false);
  assert.equal(shouldDismissInspectorOnEscape({ key: 'Escape', target: selectEl as unknown as EventTarget, composedPath: () => [selectEl] }), false);
  assert.equal(shouldDismissInspectorOnEscape({ key: 'Escape', target: editableEl as unknown as EventTarget, composedPath: () => [editableEl] }), false);
  assert.equal(shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [openDialogEl] }), false);
  assert.equal(shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [alertDialogEl] }), false);
});

test('F9 Escape dismissal guard yields to topmost context menu, radial wheel, legend popover, autocomplete, and wizard drawer', () => {
  const makeRootWith = (activeSelectors: readonly string[]) => ({
    querySelector: (selector: string) => (
      activeSelectors.some((token) => selector.includes(token)) ? { tagName: 'DIV' } : null
    ),
  });

  // Topmost transient overlays in active root must prevent Escape from hijacking and dismissing the inspector
  assert.equal(
    shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [] }, makeRootWith(['[role="menu"]'])),
    false,
    'open [role="menu"] (NodeContextMenu / dropdown) must block inspector Escape dismiss',
  );
  assert.equal(
    shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [] }, makeRootWith(['.wb-menu'])),
    false,
    'open .wb-menu must block inspector Escape dismiss',
  );
  assert.equal(
    shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [] }, makeRootWith(['data-radial-wheel'])),
    false,
    'open RadialWheel must block inspector Escape dismiss',
  );
  assert.equal(
    shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [] }, makeRootWith(['data-canvas-legend-popover'])),
    false,
    'open bottom-left legend popover must block inspector Escape dismiss',
  );
  assert.equal(
    shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [] }, makeRootWith(['data-canvas-legend-toggle'])),
    false,
    'expanded legend disclosure button must block inspector Escape dismiss',
  );
  assert.equal(
    shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [] }, makeRootWith(['data-phytory-wizard-drawer'])),
    false,
    'open PhytoryWizardDrawer ([data-phytory-wizard-drawer]) must block inspector Escape dismiss',
  );
  assert.equal(
    shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [] }, makeRootWith(['data-wizard-drawer'])),
    false,
    'open PhytoryWizardDrawer ([data-wizard-drawer]) must block inspector Escape dismiss',
  );
  assert.equal(
    shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [] }, makeRootWith(['data-slash-skill-menu'])),
    false,
    'open floating slash skill menu must block inspector Escape dismiss',
  );
  assert.equal(
    shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [] }, makeRootWith(['data-mention-menu'])),
    false,
    'open floating mention menu must block inspector Escape dismiss',
  );

  // Also detects transient overlays along composedPath (even if root querySelector returns null)
  const menuEl = {
    tagName: 'DIV',
    getAttribute: (name: string) => (name === 'role' ? 'menu' : null),
    hasAttribute: () => false,
  };
  const radialEl = {
    tagName: 'DIV',
    getAttribute: () => null,
    hasAttribute: (name: string) => name === 'data-radial-wheel',
  };
  const hiddenMenuEl = {
    tagName: 'DIV',
    hidden: true,
    getAttribute: (name: string) => (name === 'role' ? 'menu' : null),
    hasAttribute: (name: string) => name === 'hidden',
  };
  assert.equal(
    shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [menuEl] }, makeRootWith([])),
    false,
  );
  assert.equal(
    shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [radialEl] }, makeRootWith([])),
    false,
  );

  // Store-level overlay guard (`hasOpenOverlay`) also blocks dismissal when menu or wizard is open
  assert.equal(
    shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [] }, makeRootWith([]), { hasOpenOverlay: true }),
    false,
    'hasOpenOverlay: true must block inspector Escape dismiss',
  );
  assert.equal(
    shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [] }, makeRootWith([]), { hasOpenOverlay: false }),
    true,
    'hasOpenOverlay: false must allow inspector Escape dismiss',
  );

  // Once transient overlays are closed (or hidden), Escape resumes closing the inspector
  assert.equal(
    shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [hiddenMenuEl] }, makeRootWith([])),
    true,
    'hidden menu elements must not block inspector Escape dismiss',
  );
  assert.equal(
    shouldDismissInspectorOnEscape({ key: 'Escape', composedPath: () => [] }, makeRootWith([])),
    true,
    'closing all transient overlays must allow Escape to dismiss the inspector',
  );
});

test('F9 bottom-left HUD collapses static legend into compact toggle button, localizes zoom tier, and keeps stale wiki explicit', async () => {
  const { CanvasRoute } = await import('../canvas/CanvasRoute.tsx');
  const graph = decodeGraph({
    nodes: [
      { id: 'n1', position: { x: 80, y: 80 }, data: { kind: 'thought', question: 'Q1', response: 'A1', dshTurnState: 'completed' } },
    ],
    edges: [],
  })!;

  try {
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-hud-zh',
      locale: 'zh',
      nodes: graph.nodes,
      edges: graph.edges,
      viewport: { x: 0, y: 0, zoom: 1 },
      zoomTier: 'work',
      phytorySnapshot: {
        workspaceId: 'ws-1',
        items: [],
        edges: [],
        frontierIds: [],
        attentionIds: [],
        wikiPages: [{ path: 'a.md', title: 'A', derivedStale: true }],
      } as never,
    });
    const zhHtml = renderToStaticMarkup(createElement(CanvasRoute));
    assert.match(zhHtml, /data-canvas-legend=""/);
    assert.match(zhHtml, /data-canvas-legend-toggle=""/);
    assert.doesNotMatch(zhHtml, /data-canvas-legend-popover=""/, 'legend popover must stay collapsed until user clicks toggle');
    assert.doesNotMatch(zhHtml, /前沿 Frontier/, 'zh canvas HUD must never emit mixed English Frontier');
    assert.match(zhHtml, /data-wiki-stale-badge=""[^>]*>百科待复核（1）</);
    assert.match(zhHtml, /data-workbench-inspector-overlay="off"/);

    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-hud-en',
      locale: 'en',
      nodes: graph.nodes,
      edges: graph.edges,
      viewport: { x: 0, y: 0, zoom: 0.5 },
      zoomTier: 'overview',
      recordPresentation: true,
      phytorySnapshot: {
        workspaceId: 'ws-1',
        items: [],
        edges: [],
        frontierIds: [],
        attentionIds: [],
        wikiPages: [{ path: 'a.md', title: 'A', derivedStale: true }],
      } as never,
    });
    const enHtml = renderToStaticMarkup(createElement(CanvasRoute));
    assert.equal(tierLabel('work', 'en'), 'Work');
    assert.equal(tierLabel('overview', 'en'), 'Overview');
    assert.match(enHtml, /data-workbench-tier="(?:overview|work)"[^>]*>(?:Overview|Work)</);
    assert.match(enHtml, /data-presentation-exit=""[^>]*>Exit presentation</);
    assert.match(enHtml, /data-wiki-stale-badge=""[^>]*>Stale Wiki \(1\)</);
  } finally {
    resetWorkbenchStore();
  }
});

test('F9 lineage clarity: avoids dimming visible nodes when nothing is selected or selected node has zero linked nodes', () => {
  const graph = decodeGraph({
    nodes: [
      { id: 'solo', position: { x: 0, y: 0 }, data: { kind: 'thought', question: 'Solo', response: 'R1' } },
      { id: 'other', position: { x: 400, y: 0 }, data: { kind: 'thought', question: 'Other', response: 'R2' } },
    ],
    edges: [],
  })!;

  const noSel = resolveLineageHudState({
    lineageActive: true,
    selectedId: null,
    lineage: null,
    nodes: graph.nodes,
  });
  assert.equal(noSel.mode, 'no-selection');
  assert.equal(noSel.shouldDimGraph, false);

  const soloLineage = {
    focalNodeId: 'solo',
    sessionCarryNodeIds: new Set<string>(),
    sessionCarryEdgeIds: new Set<string>(),
    citedInputNodeIds: new Set<string>(),
    citedInputEdgeIds: new Set<string>(),
    driftImpactNodeIds: new Set<string>(),
    driftImpactEdgeIds: new Set<string>(),
    nodeIds: new Set<string>(['solo']),
    edgeIds: new Set<string>(),
  };
  const noLinks = resolveLineageHudState({
    lineageActive: true,
    selectedId: 'solo',
    lineage: soloLineage,
    nodes: graph.nodes,
  });
  assert.equal(noLinks.mode, 'no-links');
  assert.equal(noLinks.shouldDimGraph, false);

  const linkedLineage = {
    ...soloLineage,
    citedInputNodeIds: new Set<string>(['other']),
    nodeIds: new Set<string>(['solo', 'other']),
  };
  const linked = resolveLineageHudState({
    lineageActive: true,
    selectedId: 'solo',
    lineage: linkedLineage,
    nodes: graph.nodes,
  });
  assert.equal(linked.mode, 'linked');
  assert.equal(linked.shouldDimGraph, true);
});

test('F13 rapid zoom button clicks accumulate every step without dropping clicks mid-transition', () => {
  const liveStuck = { x: 0, y: 0, zoom: 1.0 };
  const center = { cx: 400, cy: 300 };

  let pending: { viewport: { x: number; y: number; zoom: number }; expiresAt: number } | null = null;
  const zooms: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    const now = 1000 + i * 30;
    const base = resolveRapidZoomBase(liveStuck, pending, now);
    const next = computeSteppedZoomViewport(base, 1.2, center);
    pending = { viewport: next, expiresAt: now + 240 };
    zooms.push(next.zoom);
  }
  assert.deepEqual(zooms, [1.2, 1.44, 1.73]);

  // After expiration window, falls back cleanly to live React Flow viewport
  const afterExpiry = resolveRapidZoomBase({ x: 10, y: 20, zoom: 0.9 }, pending, 2000);
  assert.deepEqual(afterExpiry, { x: 10, y: 20, zoom: 0.9 });
});

test('F9 CSS includes narrow overlay drawer rules for data-workbench-inspector-overlay="on"', () => {
  const css = readFileSync(WORKBENCH_CSS_PATH, 'utf8');
  assert.match(css, /data-workbench-inspector-overlay=["']on["']/);
});

test('F12 empty hub leads with task-oriented headline, demotes /ask-phytory to secondary tag, and unifies 引用资料 terminology', async () => {
  const { CanvasEmptyOverlay } = await import('../canvas/EmptyCanvasTipsCarousel.tsx');
  try {
    syncWorkbenchSsrState({ locale: 'zh', ready: true });
    const zhHtml = renderToStaticMarkup(createElement(CanvasEmptyOverlay, {
      readOnly: false,
      onNewThought: () => {},
      onNewNote: () => {},
      onImport: () => {},
      onOpenTutorial: () => {},
      onDraftTip: () => {},
    }));
    assert.match(zhHtml, /添加引用资料/, 'zh empty hub must use canonical 引用资料 wording');
    assert.doesNotMatch(zhHtml, /导入文件 \/ 文件夹/, 'zh empty hub must remove legacy 导入文件 / 文件夹');
    assert.match(zhHtml, /data-empty-tip-headline=""/);
    const headlineIdx = zhHtml.indexOf('data-empty-tip-headline=""');
    const cmdIdx = zhHtml.indexOf('data-empty-tip-command=""');
    assert.ok(headlineIdx > 0 && cmdIdx > headlineIdx, 'natural task-oriented headline must precede secondary /ask-phytory tag');
    assert.doesNotMatch(zhHtml, /每日提示 · 上游方法论入口/);

    syncWorkbenchSsrState({ locale: 'en', ready: true });
    const enHtml = renderToStaticMarkup(createElement(CanvasEmptyOverlay, {
      readOnly: false,
      onNewThought: () => {},
      onNewNote: () => {},
      onImport: () => {},
      onOpenTutorial: () => {},
      onDraftTip: () => {},
    }));
    assert.match(enHtml, /New thought node/);
    assert.match(enHtml, /Add reference sources/);
    assert.match(enHtml, /Where to start/);
    assert.doesNotMatch(enHtml, /[\u4e00-\u9fff]/, 'en empty hub must have zero leaked Chinese characters');
  } finally {
    resetWorkbenchStore();
  }
});

test('F12 right drawer hides single-tab bar, offers 复制回答/Copy answer, collapses empty provenance into 1 line, and strips /wait-what & /handoff', async () => {
  const { CanvasRightDrawer } = await import('../canvas/CanvasRightDrawer.tsx');
  const graph = decodeGraph({
    nodes: [
      {
        id: 't-single-tab',
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question: 'Compare cohort baseline',
          response: 'Cohort A has lower variance than Cohort B.',
          dshTurnState: 'completed',
        },
      },
      {
        id: 't-multi-tab',
        position: { x: 400, y: 0 },
        data: {
          kind: 'thought',
          question: 'Q with QA tab',
          response: 'Answer text',
          dshTurnState: 'completed',
          sessionQaRounds: [{
            callId: 'qa-1',
            turn: 1,
            askedAt: '2026-12-10T00:00:00Z',
            answerable: false,
            questions: [{ id: 'q1', prompt: 'Pick one', options: ['A', 'B'] }],
            answers: [{ id: 'q1', value: 'A' }],
          }],
        },
      },
    ],
    edges: [],
  })!;

  try {
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-drawer',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      locale: 'zh',
      nodes: graph.nodes,
      edges: graph.edges,
    });
    const singleZh = renderToStaticMarkup(createElement(CanvasRightDrawer, {
      node: graph.nodes[0],
      onClose: () => {},
    }));
    assert.doesNotMatch(singleZh, /role="tablist"/, 'single-tab drawer must hide redundant tab bar');
    assert.match(singleZh, /data-drawer-copy-response=""/);
    assert.match(singleZh, /复制回答/);
    assert.match(singleZh, /data-provenance-compact-empty="true"/, 'empty input snapshot + empty tool receipt must collapse into 1 compact line');
    assert.doesNotMatch(singleZh, /\/wait-what|\/handoff/, 'drawer action buttons must strip raw slash command suffixes');
    assert.match(singleZh, /白话解释/);
    assert.match(singleZh, /交接续跑/);

    const multiZh = renderToStaticMarkup(createElement(CanvasRightDrawer, {
      node: graph.nodes[1],
      onClose: () => {},
    }));
    assert.match(multiZh, /role="tablist"/, 'multi-tab drawer must display tab bar');

    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-drawer',
      readOnly: false,
      recordPresentation: false,
      switchingProject: false,
      locale: 'en',
      nodes: graph.nodes,
      edges: graph.edges,
    });
    const singleEn = renderToStaticMarkup(createElement(CanvasRightDrawer, {
      node: graph.nodes[0],
      onClose: () => {},
    }));
    assert.match(singleEn, /Node details/);
    assert.match(singleEn, /Copy answer/);
    assert.match(singleEn, /Plain explanation/);
    assert.match(singleEn, /Create handoff/);
    assert.doesNotMatch(singleEn, /[\u4e00-\u9fff]/, 'en right drawer shell must have zero leaked Chinese characters');
  } finally {
    resetWorkbenchStore();
  }
});

test('F13 error cards classify 504/429/network errors with recovery guidance and collapsible technical details', async () => {
  const { ReactFlowProvider } = await import('@xyflow/react');
  const { ThoughtNodeCard } = await import('../canvas/nodes/ThoughtNodeCard.tsx');
  const makeErrNode = (id: string, dshTurnError: string) => decodeGraph({
    nodes: [{
      id,
      position: { x: 0, y: 0 },
      data: {
        kind: 'thought',
        question: 'Run analysis',
        response: '',
        dshTurnState: 'error',
        dshTurnError,
        dshSessionId: 'sess-err',
      },
    }],
    edges: [],
  })!.nodes[0];

  const renderCard = (node: ReturnType<typeof makeErrNode>) => renderToStaticMarkup(
    createElement(
      ReactFlowProvider,
      null,
      createElement(ThoughtNodeCard, {
        id: node.id,
        data: node.data,
        selected: false,
      }),
    ),
  );

  try {
    syncWorkbenchSsrState({ ready: true, source: 'project', projectId: 'p-err', locale: 'zh', nodes: [], edges: [] });
    const html504 = renderCard(makeErrNode('e504', 'HTTP 504 Gateway Timeout request_id=req_abc123'));
    assert.match(html504, /data-dsh-error-category="timeout"/);
    assert.match(html504, /响应超时/);
    assert.match(html504, /继续会话/);
    assert.match(html504, /<details[^>]*data-dsh-error-details=""[^>]*>[\s\S]*查看技术详情[\s\S]*request_id=req_abc123[\s\S]*<\/details>/);

    const html429 = renderCard(makeErrNode('e429', 'HTTP 429 Too Many Requests (rate_limit_exceeded)'));
    assert.match(html429, /data-dsh-error-category="rate-limit"/);
    assert.match(html429, /限流/);

    const htmlNet = renderCard(makeErrNode('enet', 'TypeError: fetch failed ECONNRESET'));
    assert.match(htmlNet, /data-dsh-error-category="network"/);
    assert.match(htmlNet, /网络连接中断/);

    syncWorkbenchSsrState({ ready: true, source: 'project', projectId: 'p-err', locale: 'en', nodes: [], edges: [] });
    const html504En = renderCard(makeErrNode('e504-en', 'HTTP 504 Gateway Timeout request_id=req_en999'));
    assert.match(html504En, /Request timed out/);
    assert.match(html504En, /Technical details/);
    assert.match(html504En, /Resume session/);
    assert.doesNotMatch(html504En, /[\u4e00-\u9fff]/, 'en error recovery card must have zero leaked Chinese');
  } finally {
    resetWorkbenchStore();
  }
});

test('F13 Composed View overview tier renders real block count and first block title/summary instead of blank wireframe rectangles', async () => {
  const { ReactFlowProvider, useStoreApi } = await import('@xyflow/react');
  const { CanvasComposedViewCard } = await import('../canvas/CanvasComposedViewCard.tsx');

  const composedNode = decodeGraph({
    nodes: [{
      id: 'cv-1',
      position: { x: 0, y: 0 },
      data: {
        kind: 'thought',
        question: 'Cohort Summary View',
        response: '',
        canvasResearchView: {
          version: 1,
          projectId: 'p-cv',
          ownerNodeId: 'owner-1',
          viewId: 'cohort-summary',
          mode: 'static',
          declarations: [{
            nodeId: 'owner-1',
            attemptId: 'a1',
            sessionId: 'sess-cv',
            requestId: 'r1',
            userMessageId: 'u1',
            callId: 'c1',
            turn: 1,
            turnSeq: 1,
            callSeq: 2,
            resultSeq: 3,
            declaration: {
              view_id: 'cohort-summary',
              layout: 'column',
              components: [
                {
                  id: 'blk-1',
                  kind: 'summary',
                  title: 'Primary Findings',
                  markdown: 'Median survival increased by **18%** across the treatment arm.',
                },
                {
                  id: 'blk-2',
                  kind: 'table',
                  title: 'Baseline Metrics',
                  markdown: '| Group | N |\n| --- | --- |\n| A | 42 |',
                },
              ],
            },
          }],
        },
      },
    }],
    edges: [],
  })!.nodes[0];

  const SeedZoom = ({ zoom, children }: { zoom: number; children?: React.ReactNode }) => {
    const rfStore = useStoreApi();
    rfStore.getState().transform[2] = zoom;
    return createElement('div', null, children);
  };

  try {
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-cv',
      locale: 'zh',
      zoomTier: 'overview',
      nodes: [composedNode],
      edges: [],
    });
    const zhOverview = renderToStaticMarkup(
      createElement(
        ReactFlowProvider,
        null,
        createElement(
          SeedZoom,
          { zoom: 0.45 },
          createElement(CanvasComposedViewCard, {
            id: composedNode.id,
            data: composedNode.data,
            selected: false,
          }),
        ),
      ),
    );
    assert.match(zhOverview, /data-composed-overview-thumb="slots"/);
    assert.match(zhOverview, /data-composed-overview-block-count="2"/);
    assert.match(zhOverview, /2 个区块/);
    assert.match(zhOverview, /Primary Findings/);
    assert.match(zhOverview, /Median survival increased by 18%/);
    assert.doesNotMatch(zhOverview, /<rect\b/, 'overview tier must not render blank grey wireframe <rect> bars');

    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-cv',
      locale: 'en',
      zoomTier: 'overview',
      nodes: [composedNode],
      edges: [],
    });
    const enOverview = renderToStaticMarkup(
      createElement(
        ReactFlowProvider,
        null,
        createElement(
          SeedZoom,
          { zoom: 0.45 },
          createElement(CanvasComposedViewCard, {
            id: composedNode.id,
            data: composedNode.data,
            selected: false,
          }),
        ),
      ),
    );
    assert.match(enOverview, /2 blocks/);
    assert.match(enOverview, /Primary Findings/);
    assert.doesNotMatch(enOverview, /[\u4e00-\u9fff]/);
  } finally {
    resetWorkbenchStore();
  }
});

test('F11 & F13 CSS contracts: >=24px inline targets, botanical focus-visible ring, reduced-motion static running cue, dark disabled contrast, and long @path wrap', () => {
  const css = readFileSync(WORKBENCH_CSS_PATH, 'utf8');

  // F11 target heights >= 24px (min-h-6 / min-h-7)
  assert.match(css, /\.wb-compact-composer\s*\{[^}]*min-h-[67]/);
  assert.match(css, /\.wb-card-view-full-link\s*\{[^}]*min-h-[67]/);
  assert.match(css, /\.wb-link-btn[\s\S]{0,120}min-h-[67]/);

  // F11 Botanical focus-visible ring + suppress non-keyboard default focus outline
  assert.match(css, /\.wb-node:focus:not\(:focus-visible\)[\s\S]{0,120}outline:\s*none/);
  assert.match(css, /\.wb-node:focus-visible[\s\S]{0,160}outline:\s*2px\s+solid\s+var\(--color-botanical\)/);

  // F11 prefers-reduced-motion static running indicator
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*\.wb-dsh-status-pill\.is-running/);

  // F13 dark-theme disabled button legibility (precision-dark & command-dark)
  assert.match(css, /precision-dark[\s\S]*command-dark[\s\S]*\.wb-toolbar-btn:disabled/);

  // F13 long @path wrapping inside 408px card
  assert.match(css, /\.wb-workspace-path-badge\s*\{[^}]*(?:break-all|overflow-wrap:\s*anywhere)/);
});

test('F10 core i18n: RadialWheel, SelectionToolbar, CanvasQuickSearch, CardFullscreenModal, and CanvasImportDialog localize cleanly in zh and en', async () => {
  const { RadialWheel } = await import('../canvas/RadialWheel.tsx');
  const { SelectionToolbar } = await import('../canvas/SelectionToolbar.tsx');
  const { buildCanvasQuickSearchCommands, buildCanvasQuickSearchNodeItems } = await import('../canvas/CanvasQuickSearch.tsx');
  const { CanvasImportDialogContent, ImportBoundaryConfirmView } = await import('../canvas/CanvasImportDialog.tsx');

  const wheelSession = {
    x: 200,
    y: 200,
    centerX: 200,
    centerY: 200,
    startX: 200,
    startY: 200,
    flowX: 100,
    flowY: 100,
    pointerId: null,
    active: 'root' as const,
    phase: 'pinned' as const,
    openedBy: 'pointer' as const,
  };

  const sampleNodes = decodeGraph({
    nodes: [
      { id: 'n1', position: { x: 0, y: 0 }, data: { kind: 'thought', question: 'Cohort alpha', tokenCount: 120 } },
      { id: 'n2', position: { x: 460, y: 0 }, data: { kind: 'note', question: 'Observation note', tokenCount: 40 } },
    ],
    edges: [],
  })!.nodes;

  try {
    // RadialWheel zh & en
    syncWorkbenchSsrState({ ready: true, source: 'project', projectId: 'p-i18n', locale: 'zh', nodes: sampleNodes, edges: [], selectedIds: ['n1', 'n2'] });
    const zhWheel = renderToStaticMarkup(createElement(RadialWheel, { session: wheelSession, onSelect: () => {}, onCancel: () => {} }));
    assert.match(zhWheel, /对话节点/);
    assert.match(zhWheel, /便签/);
    assert.match(zhWheel, /区域框/);
    assert.match(zhWheel, /引用资料/);
    assert.match(zhWheel, /点击确认/);

    const zhSelection = renderToStaticMarkup(createElement(SelectionToolbar, { onFanIn: () => {} }));
    assert.match(zhSelection, /已选 2 个节点/);
    assert.match(zhSelection, /框选为区域/);

    const zhCmds = buildCanvasQuickSearchCommands({
      readOnly: false,
      locale: 'zh',
      onClose: () => {},
      onNewNode: () => {},
      onNewNote: () => {},
      onNewFrame: () => {},
      onImport: () => {},
      autoLayoutGraph: () => {},
      requestFit: () => {},
    });
    assert.ok(zhCmds.some(c => c.label === '新建区域框'));
    assert.ok(zhCmds.some(c => c.label === '添加引用资料'));

    syncWorkbenchSsrState({ ready: true, source: 'project', projectId: 'p-i18n', locale: 'en', nodes: sampleNodes, edges: [], selectedIds: ['n1', 'n2'] });
    const enWheel = renderToStaticMarkup(createElement(RadialWheel, { session: wheelSession, onSelect: () => {}, onCancel: () => {} }));
    assert.match(enWheel, /Thought/);
    assert.match(enWheel, /Note/);
    assert.match(enWheel, /Frame/);
    assert.match(enWheel, /Sources/);
    assert.match(enWheel, /Click to create/);
    assert.doesNotMatch(enWheel, /[\u4e00-\u9fff]/);

    const enSelection = renderToStaticMarkup(createElement(SelectionToolbar, { onFanIn: () => {} }));
    assert.match(enSelection, /2 selected/);
    assert.match(enSelection, /Wrap in frame/);
    assert.match(enSelection, /Combine &amp; ask/);
    assert.doesNotMatch(enSelection, /[\u4e00-\u9fff]/);

    const enCmds = buildCanvasQuickSearchCommands({
      readOnly: false,
      locale: 'en',
      onClose: () => {},
      onNewNode: () => {},
      onNewNote: () => {},
      onNewFrame: () => {},
      onImport: () => {},
      autoLayoutGraph: () => {},
      requestFit: () => {},
    });
    assert.ok(enCmds.some(c => c.label === 'New frame'));
    assert.ok(enCmds.some(c => c.label === 'Add reference sources'));
    for (const c of enCmds) {
      assert.doesNotMatch(`${c.label} ${c.meta}`, /[\u4e00-\u9fff]/);
    }

    const enNodeItems = buildCanvasQuickSearchNodeItems(sampleNodes, () => {}, 'en');
    assert.equal(enNodeItems[0]?.meta, 'Thought');
    assert.equal(enNodeItems[1]?.meta, 'Note');

    // CanvasImportDialogContent & ImportBoundaryConfirmView en
    const enImportHtml = renderToStaticMarkup(
      createElement(CanvasImportDialogContent, {
        activeTab: 'workspace',
        onSelectTab: () => {},
        workspaceId: null,
        busy: false,
        error: null,
        onClose: () => {},
        treePath: '',
        treeEntries: [],
        treeLoading: false,
        treeTruncated: false,
        searchQuery: '',
        onSearchChange: () => {},
        onNavigateDir: () => {},
        selectedMap: new Map(),
        onToggleSelect: () => {},
        onSubmitWorkspaceRefs: () => {},
        onBindWorkspace: () => {},
        dragOver: false,
        onDragOver: () => {},
        onDragLeave: () => {},
        onDrop: () => {},
        onChooseFiles: () => {},
        onChooseFolder: () => {},
        pendingBoundary: null,
        onConfirmBoundaryDecision: () => {},
      }),
    );
    assert.match(enImportHtml, /Add reference sources/);
    assert.match(enImportHtml, /From workspace/);
    assert.doesNotMatch(enImportHtml, /[\u4e00-\u9fff]/);

    const enBoundaryHtml = renderToStaticMarkup(
      createElement(ImportBoundaryConfirmView, {
        need: {
          required: true,
          reason: 'both',
          fileCount: 140,
          totalBytes: 64 * 1024 * 1024,
          byteThreshold: 50 * 1024 * 1024,
          countThreshold: 100,
          largestFileName: 'raw.csv',
          largestFileBytes: 12 * 1024 * 1024,
        },
        workspaceBound: true,
        onDecision: () => {},
      }),
    );
    assert.match(enBoundaryHtml, /Confirm import/);
    assert.doesNotMatch(enBoundaryHtml, /[\u4e00-\u9fff]/);
  } finally {
    resetWorkbenchStore();
  }
});

test('F10 core i18n: NodeContextMenu, ContentNodeCard (+ long @path title), FrameNodeCard, CanvasDraftNodeCard, and SourceReaderPanel localize cleanly in zh and en', async () => {
  const { ReactFlowProvider } = await import('@xyflow/react');
  const { NodeContextMenu } = await import('../canvas/NodeContextMenu.tsx');
  const { ContentNodeCard } = await import('../canvas/nodes/ContentNodeCard.tsx');
  const { FrameNodeCard } = await import('../canvas/nodes/FrameNodeCard.tsx');
  const { CanvasDraftNodeCard } = await import('../canvas/CanvasDraftNodeCard.tsx');
  const { SourceReaderPanel } = await import('../canvas/SourceReaderPanel.tsx');

  const longWorkspacePath = 'experiments/2026/cohort_analysis/very_deep_subdirectory_name/protocol_summary_final_v12.md';
  const graph = decodeGraph({
    nodes: [
      {
        id: 'thought-ctx',
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question: 'Evaluate baseline',
          response: '| Arm | Score |\n| --- | --- |\n| A | 91 |',
          dshTurnState: 'completed',
        },
      },
      {
        id: 'file-1',
        position: { x: 460, y: 0 },
        data: {
          kind: 'file',
          question: 'protocol_summary_final_v12.md',
          workspacePath: longWorkspacePath,
          workspacePathStatus: 'matched',
          researchFile: { kind: 'workspace-ref', name: 'protocol_summary_final_v12.md', path: longWorkspacePath, size: 2048 },
        },
      },
      {
        id: 'frame-1',
        position: { x: 0, y: 360 },
        data: {
          kind: 'frame',
          question: '',
          frameColor: 'green',
          frameCarry: true,
        },
      },
      {
        id: 'draft-1',
        position: { x: 460, y: 360 },
        data: {
          kind: 'thought',
          question: '',
          dshTurnState: 'draft',
          questionDraft: {
            version: 1,
            projectId: 'p-cards',
            requestId: 'draft-1',
            intent: 'root',
            draftOrigin: 'thought',
            question: 'Check replication cohort',
            branchDraftText: 'Check replication cohort',
            sourceNodeIds: [],
            sourceSnapshots: [],
            contextText: '',
            composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
            createdAt: '2026-12-10T00:00:00Z',
            updatedAt: '2026-12-10T00:00:00Z',
          },
        },
      },
    ],
    edges: [],
  })!;

  const [thoughtNode, fileNode, frameNode, draftNode] = graph.nodes;
  const wrapCard = (el: React.ReactElement) => renderToStaticMarkup(createElement(ReactFlowProvider, null, el));

  try {
    // EN pass across all 5 surfaces
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-cards',
      locale: 'en',
      nodes: graph.nodes,
      edges: [],
      menu: { kind: 'node', nodeId: thoughtNode.id, x: 100, y: 100 },
    });

    const enMenu = renderToStaticMarkup(createElement(NodeContextMenu, { onOpenDrawer: () => {} }));
    assert.match(enMenu, /Follow up/);
    assert.match(enMenu, /Comparative replay/);
    assert.match(enMenu, /Copy/);
    assert.match(enMenu, /More/);
    assert.doesNotMatch(enMenu, /[\u4e00-\u9fff]/, 'en NodeContextMenu must have zero leaked Chinese');

    const enFile = wrapCard(createElement(ContentNodeCard, {
      id: fileNode.id,
      data: fileNode.data,
      selected: false,
    }));
    assert.match(enFile, /Workspace ref/);
    assert.match(enFile, /Read/);
    assert.match(enFile, /Ask with source/);
    assert.match(enFile, new RegExp(`title="[^"]*${longWorkspacePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.doesNotMatch(enFile, /[\u4e00-\u9fff]/, 'en ContentNodeCard must have zero leaked Chinese');

    const enFrame = wrapCard(createElement(FrameNodeCard, {
      id: frameNode.id,
      data: frameNode.data,
      selected: true,
    }));
    assert.match(enFrame, /Untitled frame/);
    assert.match(enFrame, /Delete frame/);
    assert.doesNotMatch(enFrame, /[\u4e00-\u9fff]/, 'en FrameNodeCard must have zero leaked Chinese');

    const enDraft = wrapCard(createElement(CanvasDraftNodeCard, {
      id: draftNode.id,
      data: draftNode.data,
      selected: false,
    }));
    assert.match(enDraft, /New conversation/);
    assert.match(enDraft, /Send/);
    assert.match(enDraft, /New independent session/);
    assert.doesNotMatch(enDraft, /[\u4e00-\u9fff]/, 'en CanvasDraftNodeCard must have zero leaked Chinese');

    const enReader = renderToStaticMarkup(createElement(SourceReaderPanel, {
      node: fileNode,
      mode: 'drawer',
      highlight: null,
      overlay: true,
      onSetMode: () => {},
      onClose: () => {},
      onClearHighlight: () => {},
    }));
    assert.match(enReader, /data-reader-overlay="true"/);
    assert.match(enReader, /is-overlay/);
    assert.match(enReader, /Workspace ref/);
    assert.match(enReader, /Fullscreen/);
    assert.match(enReader, /Close/);
    assert.doesNotMatch(enReader, /[\u4e00-\u9fff]/, 'en SourceReaderPanel shell must have zero leaked Chinese');
  } finally {
    resetWorkbenchStore();
  }
});

test('F10 EN regression: slash skills, mention autocomplete, TurnProvenancePanel range notes, SourceReader degradation, and CanvasImportDialog have zero CJK leakage in en', async () => {
  const { groupAndFilterSlashSkills } = await import('./canvas-slash-skills.ts');
  const { collectCanvasMentionItems } = await import('./canvas-mention-autocomplete.ts');
  const { ComposerSlashSkillPopup, ComposerMentionPopup } = await import('./ComposerAutocompletePopups.tsx');
  const { TurnProvenancePanel } = await import('../canvas/TurnProvenancePanel.tsx');
  const { SourceDegradationCard } = await import('../canvas/materials/SourceDegradationCard.tsx');
  const { getCanvasCopy } = await import('./canvas-i18n.ts');

  const skills = [
    { name: 'to-spec', description: 'Draft a specification', role: 'methodology' as const, invocationPolicy: 'user-only' as const },
    { name: 'lit-review', description: 'Audit literature', role: 'research-action' as const, invocationPolicy: 'composable' as const },
    {
      name: 'blocked-skill',
      description: 'Needs dataset',
      role: 'research-action' as const,
      invocationPolicy: 'user-only' as const,
      datasetReady: false,
      disabled: true,
      missingDatasetSlots: ['cohort_a', 'cohort_b'],
    },
    { name: 'custom-global', description: 'Workspace helper', source: 'user-global' as const },
  ];

  // 1. Slash skill grouping & popup in zh and en
  const zhGrouped = groupAndFilterSlashSkills(skills, '', { includeCatalogDefaults: false, locale: 'zh' });
  assert.equal(zhGrouped.methodologyGroup.label, '方法论编排技能');
  assert.equal(zhGrouped.researchActionGroup.label, '科研专项技能');
  assert.equal(zhGrouped.globalGroup.label, '更多工作区/全局技能');

  const enGrouped = groupAndFilterSlashSkills(skills, '', { includeCatalogDefaults: false, locale: 'en' });
  assert.equal(enGrouped.methodologyGroup.label, 'Methodology skills');
  assert.equal(enGrouped.researchActionGroup.label, 'Research skills');
  assert.equal(enGrouped.globalGroup.label, 'More workspace & global skills');

  const enSlashHtml = renderToStaticMarkup(createElement(ComposerSlashSkillPopup, {
    scope: 'canvas',
    ownerId: 'draft-1',
    menuId: 'slash-menu-1',
    locale: 'en',
    floating: true,
    groupedSkills: enGrouped,
    skillsCount: skills.length,
    skillsStatus: 'ok',
    slashQuery: '',
    globalExpanded: true,
    safeActiveSkillIndex: 0,
    onHoverIndex: () => {},
    onSelectSkill: () => {},
    onToggleGlobal: () => {},
    onRetryLoad: () => {},
    onOpenDatasetSettings: () => {},
  }));
  assert.match(enSlashHtml, /Methodology skills \(1\)/);
  assert.match(enSlashHtml, /Research skills \(2\)/);
  assert.match(enSlashHtml, /More workspace &amp; global skills \(1\)/);
  assert.doesNotMatch(enSlashHtml, /[\u4e00-\u9fff（）]/, 'en ComposerSlashSkillPopup must have zero CJK or fullwidth parens');

  // 2. Mention autocomplete categories & popup in zh and en
  const mentionGraph = decodeGraph({
    nodes: [
      { id: 'f1', position: { x: 0, y: 0 }, data: { kind: 'file', question: 'data.csv', workspacePath: 'data/data.csv', workspacePathStatus: 'missing' } },
      { id: 'f2', position: { x: 10, y: 0 }, data: { kind: 'file', question: 'local.pdf' } },
      {
        id: 'e1',
        position: { x: 20, y: 0 },
        data: {
          kind: 'note',
          question: 'Excerpt text',
          researchExcerpt: { kind: 'pdf-text', sourceNodeId: 'f2', filename: 'local.pdf', anchor: { page: 4 } },
        },
      },
      { id: 'n1', position: { x: 30, y: 0 }, data: { kind: 'note', question: 'Plain note' } },
      { id: 't1', position: { x: 40, y: 0 }, data: { kind: 'thought', question: 'Compare models', response: 'Summary result' } },
      { id: 'l1', position: { x: 50, y: 0 }, data: { kind: 'link', question: 'Paper URL', linkUrl: 'https://example.org/paper' } },
    ],
    edges: [],
  })!;

  const zhMentions = collectCanvasMentionItems(mentionGraph.nodes, '', { locale: 'zh' });
  assert.deepEqual(
    zhMentions.map((m) => m.categoryLabel),
    ['引用资料', '引用资料', '资料摘录', '便签', '对话', '链接'],
  );

  const enMentions = collectCanvasMentionItems(mentionGraph.nodes, '', { locale: 'en' });
  assert.deepEqual(
    enMentions.map((m) => m.categoryLabel),
    ['Source', 'Source', 'Excerpt', 'Note', 'Thought', 'Link'],
  );
  for (const item of enMentions) {
    assert.doesNotMatch(`${item.categoryLabel} ${item.title} ${item.subtitle ?? ''}`, /[\u4e00-\u9fff]/);
  }

  const enMentionHtml = renderToStaticMarkup(createElement(ComposerMentionPopup, {
    scope: 'canvas',
    ownerId: 'draft-1',
    menuId: 'mention-menu-1',
    locale: 'en',
    floating: true,
    workspaceId: 'ws-1',
    mentionQuery: '',
    extraMentionOptions: enMentions,
    workspaceMentionOptions: [
      { source: 'workspace', path: 'data/cohort.csv', name: 'cohort.csv', kind: 'file', size: 1024, sizeLabel: '1.0 KB', insertText: '@data/cohort.csv', mountedNodeId: null },
    ],
    workspaceLoading: false,
    safeActiveMentionIndex: 0,
    onHoverIndex: () => {},
    onSelectOption: () => {},
  }));
  assert.match(enMentionHtml, /Workspace files \(inserts @path only\) \(1\)/);
  assert.doesNotMatch(enMentionHtml, /[\u4e00-\u9fff（）]/, 'en ComposerMentionPopup must have zero CJK or fullwidth parens');

  // 3. TurnProvenancePanel material range notes & excerpt provenance in en
  const provGraph = decodeGraph({
    nodes: [
      {
        id: 'turn-prov',
        position: { x: 0, y: 0 },
        data: {
          kind: 'thought',
          question: 'Analyze sheet',
          response: 'Done',
          dshTurnState: 'completed',
          turnProvenance: {
            version: 1,
            capturedAt: '2026-12-10T00:00:00Z',
            strategyKind: 'create',
            nodes: [],
            materials: [
              {
                kind: 'file-ref',
                nodeId: 'src-sheet',
                name: 'metrics.xlsx',
                resolvedPath: 'data/metrics.xlsx',
                structuralRange: {
                  pageRanges: [{ start: 2, end: 5 }],
                  activeSheet: 'CohortA',
                },
                selectedColumns: ['id', 'arm', 'score', 'delta', 'pvalue'],
                frozenTables: [
                  {
                    sheet: 'CohortA',
                    header: ['arm', 'score'],
                    fieldPositions: [2, 3],
                    rowCount: 10,
                  },
                ],
              },
              {
                kind: 'excerpt',
                nodeId: 'exc-1',
                text: 'Observed lift across cohorts',
                provenance: { kind: 'pdf-text', filename: 'paper.pdf', sourceNodeId: 'src-pdf', anchor: { page: 7 } },
              },
            ],
            inlineWorkspaceMentions: [],
            shortCodeIndex: [],
          },
        },
      },
    ],
    edges: [],
  })!;

  try {
    syncWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'p-en-prov',
      locale: 'en',
      nodes: provGraph.nodes,
      edges: [],
    });
    const enProvHtml = renderToStaticMarkup(createElement(TurnProvenancePanel, { node: provGraph.nodes[0] }));
    assert.match(enProvHtml, /Sheet CohortA/);
    assert.match(enProvHtml, /Columns:/);
    assert.doesNotMatch(enProvHtml, /[\u4e00-\u9fff]/, 'en TurnProvenancePanel must have zero leaked Chinese');

    // 4. SourceDegradationCard & SourceReaderPanel copy in en
    const enMissingCardHtml = renderToStaticMarkup(createElement(SourceDegradationCard, {
      title: 'cohort.csv',
      formatLabel: 'Table',
      size: 2048,
      code: 'missing',
      reason: getCanvasCopy('en').sourceReader.missingMessage,
      resolvedPath: 'data/cohort.csv',
      canOpenSystemApp: true,
      onOpenSystemApp: () => {},
      onRetry: () => {},
      onRelocatePath: () => {},
    }));
    assert.match(enMissingCardHtml, /Relocate path/);
    assert.match(enMissingCardHtml, /Retry/);
    assert.doesNotMatch(enMissingCardHtml, /[\u4e00-\u9fff]/, 'en SourceDegradationCard must have zero leaked Chinese');

    // 5. CanvasImportDialog & SourceReaderPanel EN copy dictionary completeness (zero CJK)
    const enImportCopy = getCanvasCopy('en').importDialog as Record<string, unknown>;
    const enReaderCopy = getCanvasCopy('en').sourceReader as Record<string, unknown>;
    for (const [k, v] of Object.entries(enImportCopy)) {
      const sample = typeof v === 'function' ? String((v as (arg: unknown) => string)('sample.csv')) : String(v);
      assert.doesNotMatch(sample, /[\u4e00-\u9fff]/, `en importDialog.${k} must have zero CJK`);
    }
    for (const [k, v] of Object.entries(enReaderCopy)) {
      const sample = typeof v === 'function' ? String((v as (arg: unknown) => string)('sample.csv')) : String(v);
      assert.doesNotMatch(sample, /[\u4e00-\u9fff]/, `en sourceReader.${k} must have zero CJK`);
    }
    assert.equal(typeof enImportCopy.readTreeFailed, 'string');
    assert.equal(typeof enImportCopy.noImportableFiles, 'string');
    assert.equal(typeof enImportCopy.addedSourceSingle, 'function');
    assert.equal(typeof enReaderCopy.corruptedFallback, 'string');
  } finally {
    resetWorkbenchStore();
  }
});
