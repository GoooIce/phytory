import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FIXED_CARD_WIDTH,
  INLINE_DRAFT_WIDTH,
  SESSION_CARD_COMPACT_WIDTH,
  SESSION_CARD_EXPANDED_WIDTH,
  SESSION_CARD_OVERVIEW_WIDTH,
  cardRenderWidth,
  overviewCardSummary,
  overviewScaleMetrics,
  sessionCardLayoutState,
} from './canvas-card-layout.ts';
import { CONTENT_WIDTH, NODE_WIDTH, PARADIGM_WIDTH, nodeWidth } from './graph.ts';
import { decodeGraph } from './model.ts';

test('sessionCardLayoutState keeps work-tier session cards at stable 408px width (ADR 0035)', () => {
  assert.deepEqual(sessionCardLayoutState({ tier: 'work', selected: false }), {
    mode: 'compact',
    widthPx: SESSION_CARD_COMPACT_WIDTH,
    expanded: false,
    showBackToMap: false,
  });
  assert.deepEqual(sessionCardLayoutState({ tier: 'work', selected: true }), {
    mode: 'expanded',
    widthPx: SESSION_CARD_EXPANDED_WIDTH,
    expanded: true,
    showBackToMap: false,
  });
  assert.equal(SESSION_CARD_COMPACT_WIDTH, 408);
  assert.equal(SESSION_CARD_EXPANDED_WIDTH, 408);
  assert.equal(SESSION_CARD_OVERVIEW_WIDTH, 408);
  assert.equal(INLINE_DRAFT_WIDTH, 408);
});

test('sessionCardLayoutState keeps fixed 408px width across work, overview, legacy tiers, and collapsed states', () => {
  assert.deepEqual(sessionCardLayoutState({ tier: 'overview', selected: true }), {
    mode: 'overview',
    widthPx: 408,
    expanded: false,
    showBackToMap: false,
  });
  assert.deepEqual(sessionCardLayoutState({ tier: 'overview', selected: false }), {
    mode: 'overview',
    widthPx: 408,
    expanded: false,
    showBackToMap: false,
  });
  assert.deepEqual(sessionCardLayoutState({ tier: 'map' as 'overview', selected: true }), {
    mode: 'overview',
    widthPx: 408,
    expanded: false,
    showBackToMap: false,
  });
  assert.deepEqual(sessionCardLayoutState({ tier: 'glyph' as 'overview', selected: false }), {
    mode: 'overview',
    widthPx: 408,
    expanded: false,
    showBackToMap: false,
  });
  assert.equal(sessionCardLayoutState({ tier: 'work', selected: true, collapsed: true }).expanded, false);
  assert.equal(sessionCardLayoutState({ tier: 'work', selected: true, collapsed: true }).widthPx, 408);
});

test('overviewScaleMetrics enforces bounded clamp contract across [0.25, 2.0]', () => {
  assert.deepEqual(overviewScaleMetrics('work', 1), {
    flowTitlePx: 13.5,
    flowSummaryPx: 13,
    flowBadgePx: 24,
    flowFramePx: 14,
  });
  assert.deepEqual(overviewScaleMetrics('work', 0.25), {
    flowTitlePx: 13.5,
    flowSummaryPx: 13,
    flowBadgePx: 24,
    flowFramePx: 14,
  });

  const at025 = overviewScaleMetrics('overview', 0.25);
  assert.deepEqual(at025, {
    flowTitlePx: 24,
    flowSummaryPx: 15,
    flowBadgePx: 40,
    flowFramePx: 56,
  });
  assert.equal(at025.flowFramePx * 0.25, 14);

  const at075 = overviewScaleMetrics('overview', 0.75);
  assert.ok(Math.abs(at075.flowTitlePx - 12.5 / 0.75) < 0.01);
  assert.ok(Math.abs(at075.flowSummaryPx - 10 / 0.75) < 0.01);
  assert.ok(Math.abs(at075.flowBadgePx - 22 / 0.75) < 0.01);
  assert.ok(Math.abs(at075.flowFramePx - 16 / 0.75) < 0.01);

  assert.deepEqual(overviewScaleMetrics('overview', 1.0), {
    flowTitlePx: 15,
    flowSummaryPx: 12,
    flowBadgePx: 26,
    flowFramePx: 18,
  });
  assert.deepEqual(overviewScaleMetrics('overview', 0.1), at025);
});

test('overviewCardSummary returns single-line non-duplicate conclusion or null', () => {
  assert.equal(overviewCardSummary('基因调控网络', ['基因调控网络', '主要结论：\n第一行\n第二行']), '主要结论： 第一行 第二行');
  assert.equal(overviewCardSummary('同一标题', ['  同一标题  ', '']), null);
  assert.equal(overviewCardSummary('标题', [undefined, '', '   ']), null);
});

test('fixed 408px card width holds across all non-frame node kinds while frames keep region width', () => {
  assert.equal(FIXED_CARD_WIDTH, 408);
  assert.equal(NODE_WIDTH, 408);
  assert.equal(CONTENT_WIDTH, 408);
  assert.equal(PARADIGM_WIDTH, 408);

  const graph = decodeGraph({
    nodes: [
      { id: 't1', position: { x: 0, y: 0 }, data: { kind: 'thought', question: 'Q' } },
      { id: 'n1', position: { x: 0, y: 0 }, width: 340, data: { kind: 'note', question: 'Note' } },
      { id: 'f1', position: { x: 0, y: 0 }, width: 360, data: { kind: 'file', question: 'a.pdf' } },
      { id: 'l1', position: { x: 0, y: 0 }, width: 360, data: { kind: 'link', linkUrl: 'https://example.org' } },
      { id: 'p1', position: { x: 0, y: 0 }, width: 440, data: { kind: 'prompt', question: 'Step' } },
      { id: 'h1', position: { x: 0, y: 0 }, data: { kind: 'human', question: 'Human' } },
      { id: 'o1', position: { x: 0, y: 0 }, width: 420, data: { kind: 'thought', researchOpportunity: { identity: { projectId: 'p', requestNodeId: 'r' } } } },
      { id: 'v1', position: { x: 0, y: 0 }, width: 420, data: { kind: 'note', canvasResearchView: { version: 1 } } },
      { id: 'fr1', position: { x: 0, y: 0 }, width: 640, height: 420, data: { kind: 'frame', question: 'Region' } },
    ],
  })!;

  for (const node of graph.nodes) {
    if (node.id === 'fr1') {
      assert.equal(cardRenderWidth(node), 640);
      assert.equal(nodeWidth(node), 640);
    } else {
      assert.equal(cardRenderWidth(node), 408, `Expected ${node.id} to render at fixed 408px width`);
      assert.equal(nodeWidth({ ...node, width: undefined }), 408, `Expected ${node.id} default nodeWidth to be 408px`);
    }
  }
});
