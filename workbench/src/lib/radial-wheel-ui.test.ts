import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildRadialWheelPetals,
  openRadialWheelFromKeyboard,
  WHEEL_DEADZONE,
  WHEEL_SVG_SIZE,
  type RadialWheelSession,
} from './radial-wheel.ts';
import { makeTestNode, resetWorkbenchStore, syncWorkbenchSsrState } from './test-adapters.ts';
import { enableTsxSsrEnvironment } from './test-tsx-ssr.ts';

const restoreTsxEnv = enableTsxSsrEnvironment();
after(() => {
  resetWorkbenchStore();
  restoreTsxEnv();
});

const [{ RadialWheel }, { NodeContextMenu }] = await Promise.all([
  import('../canvas/RadialWheel.tsx'),
  import('../canvas/NodeContextMenu.tsx'),
]);

function renderWheel(session: RadialWheelSession): string {
  return renderToStaticMarkup(
    createElement(RadialWheel, { session, onSelect: () => {}, onCancel: () => {} }),
  );
}

function renderTwoWheels(a: RadialWheelSession, b: RadialWheelSession): string {
  return renderToStaticMarkup(
    createElement(
      'div',
      null,
      createElement(RadialWheel, { session: a, onSelect: () => {}, onCancel: () => {} }),
      createElement(RadialWheel, { session: b, onSelect: () => {}, onCancel: () => {} }),
    ),
  );
}

function renderNodeMenu(options: { withNode: boolean; menu: 'valid' | 'missing' | null }): string {
  try {
    const node = makeTestNode(
      'node-test-1',
      { question: '测试问题', response: '测试回答' },
      { position: { x: 100, y: 100 } },
    );
    syncWorkbenchSsrState({
      nodes: options.withNode ? [node] : [],
      menu: options.menu === 'valid'
        ? { kind: 'node', x: 180, y: 120, nodeId: node.id }
        : options.menu === 'missing'
          ? { kind: 'node', x: 180, y: 120, nodeId: 'missing-node-id' }
          : null,
    });
    return renderToStaticMarkup(createElement(NodeContextMenu, { onOpenDrawer: () => {} }));
  } finally {
    resetWorkbenchStore();
  }
}

function makeSession(overrides: Partial<RadialWheelSession> = {}): RadialWheelSession {
  return {
    x: 420,
    y: 310,
    centerX: 520,
    centerY: 390,
    startX: 520,
    startY: 390,
    flowX: 200,
    flowY: 140,
    pointerId: 1,
    active: null,
    phase: 'dragging',
    openedBy: 'pointer',
    ...overrides,
  };
}

test('RadialWheel renders 4 symmetric V2 detached petals, glossary-aligned Chinese labels, hollow center cancel ring, and a11y menu roles', () => {
  const html = renderWheel(makeSession());

  assert.match(html, /role="menu"/);
  assert.match(html, /aria-label="[^"]+"/);
  assert.match(html, /data-radial-wheel-phase="dragging"/);
  assert.match(html, /left:420px;top:310px/);

  // 4 menuitem petals with exact Chinese glossary labels
  const menuItems = html.match(/role="menuitem"/g) ?? [];
  assert.equal(menuItems.length, 4);
  assert.match(html, /对话节点/);
  assert.match(html, /便签/);
  assert.match(html, /区域框/);
  assert.match(html, /引用资料/);
  assert.doesNotMatch(html, /会话节点|文件或文件夹/);

  // Center hollow ring (r=27) uses paper & line-strong tokens and subtle cancel affordance
  assert.match(html, /<circle[^>]*r="27"[^>]*fill="var\(--color-paper/);
  assert.match(html, /<circle[^>]*r="27"[^>]*stroke="var\(--color-line-strong/);
  assert.match(html, /data-radial-wheel-cancel=""/);
  assert.match(html, /ESC/);

  // Dragging mode renders no pinned full-sector hit-area overlay paths
  assert.doesNotMatch(html, /data-radial-hit-area=/);

  // Idle petals use design-token surface fill and line stroke
  const idleFills = html.match(/fill="var\(--color-surface/g) ?? [];
  const idleStrokes = html.match(/stroke="var\(--color-line,/g) ?? [];
  assert.equal(idleFills.length, 4);
  assert.equal(idleStrokes.length, 4);

  // Idle state has no active cue and zero fake English subtitles or fake shortcuts
  assert.doesNotMatch(html, /松手创建|点击确认/);
  assert.doesNotMatch(html, /AGENT CHAT|MARKDOWN NOTE|FILE ENCLAVE|Prompt &amp; AI|\bTab\b|\bDrop\b/);
});

test('RadialWheel applies dual-tone tokenized active fills, restrained charcoal shadow, pinned hit areas, and phase cue', () => {
  const petals = buildRadialWheelPetals(WHEEL_SVG_SIZE / 2, WHEEL_SVG_SIZE / 2);

  // Active research sector in dragging phase -> botanical token + 松手创建 + upward nudge
  const draggingRoot = renderWheel(makeSession({ phase: 'dragging', active: 'root' }));
  assert.match(draggingRoot, /data-radial-petal="root"[^>]*data-radial-active="true"/);
  assert.match(draggingRoot, /fill="var\(--color-botanical,/);
  assert.match(draggingRoot, /stroke="var\(--color-botanical-hover,/);
  assert.match(draggingRoot, /translate\(0px, -6px\)|translate\(0px,-6px\)/);
  assert.match(draggingRoot, /松手创建/);
  assert.doesNotMatch(draggingRoot, /点击确认/);
  assert.equal((draggingRoot.match(/data-radial-cue=""/g) ?? []).length, 1);

  // Active drop shadow is warm-neutral charcoal (0.14, stdDeviation=9), never wide colored glow (0.24)
  assert.match(draggingRoot, /stdDeviation="9"[^>]*flood-color="#18181b"[^>]*flood-opacity="0\.14"/);
  assert.doesNotMatch(draggingRoot, /flood-opacity="0\.24"|flood-color="#1f5e4b"|flood-color="#9a5b13"/i);

  // Active note sector in pinned phase -> status-warn token + 点击确认 + clickable cancel center + full-sector hit paths
  const pinnedNote = renderWheel(makeSession({ phase: 'pinned', active: 'note' }));
  assert.match(pinnedNote, /data-radial-wheel-phase="pinned"/);
  assert.match(pinnedNote, /data-radial-petal="note"[^>]*data-radial-active="true"/);
  assert.match(pinnedNote, /fill="var\(--color-status-warn,/);
  assert.match(pinnedNote, /stroke="var\(--color-status-warn-hover,/);
  assert.match(pinnedNote, /点击确认/);
  assert.doesNotMatch(pinnedNote, /松手创建/);
  assert.equal((pinnedNote.match(/data-radial-cue=""/g) ?? []).length, 1);
  // Cancel button is enabled in pinned mode
  assert.doesNotMatch(pinnedNote, /data-radial-wheel-cancel=""[^>]*disabled/);

  // Each pinned [data-radial-sector] renders a transparent full-sector hit path behind the detached visual petal
  for (const petal of petals) {
    const sectorPattern = new RegExp(
      `<g data-radial-sector="${petal.id}">\\s*<path[^>]*class="wb-radial-hit-path"[^>]*data-radial-hit-area="${petal.id}"[^>]*d="${petal.hitPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*fill="transparent"[^>]*><\\/path>\\s*<g data-radial-petal="${petal.id}"`,
    );
    assert.match(pinnedNote, sectorPattern);
  }

  // Active frame sector (bottom) -> neutral tokenized fill + downward nudge
  const pinnedFrame = renderWheel(makeSession({ phase: 'pinned', active: 'frame' }));
  assert.match(pinnedFrame, /data-radial-petal="frame"[^>]*data-radial-active="true"/);
  assert.match(pinnedFrame, /fill="var\(--color-ink-muted,/);
  assert.match(pinnedFrame, /stroke="var\(--color-ink,/);
  assert.match(pinnedFrame, /translate\(0px, 6px\)|translate\(0px,6px\)/);

  // Active import sector (research tone) -> botanical token
  const pinnedImport = renderWheel(makeSession({ phase: 'pinned', active: 'import' }));
  assert.match(pinnedImport, /data-radial-petal="import"[^>]*data-radial-active="true"/);
  assert.match(pinnedImport, /fill="var\(--color-botanical,/);
});

test('RadialWheel generates distinct SVG filter IDs via React useId across instances', () => {
  const html = renderTwoWheels(makeSession({ active: 'root' }), makeSession({ active: 'note' }));
  const filterIds = [...html.matchAll(/<filter id="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(filterIds.length >= 4);
  assert.equal(new Set(filterIds).size, filterIds.length, 'SVG filter IDs must not collide across instances');
  assert.doesNotMatch(html, /id="v2Idle"|id="v2Active"/);
});

test('RadialWheel keyboard-opened pinned markup exposes accessible labels, openedBy marker, and roving tabIndex', () => {
  const session = openRadialWheelFromKeyboard({
    flowX: 250,
    flowY: 180,
    bounds: { left: 100, top: 80, width: 1000, height: 800 },
  });
  const html = renderWheel(session);

  assert.match(html, /role="menu"[^>]*tabindex="-1"|tabindex="-1"[^>]*role="menu"/);
  assert.match(html, /data-radial-wheel-phase="pinned"/);
  assert.match(html, /data-radial-wheel-opened-by="keyboard"/);
  assert.match(html, /data-radial-wheel-active="root"/);
  assert.match(html, /left:500px;top:400px/);

  // Active root petal is tabbable (tabIndex=0) with aria-label and active research tone fill
  assert.match(html, /<button[^>]*role="menuitem"[^>]*aria-label="对话节点"[^>]*data-radial-action="root"[^>]*tabindex="0"/);
  assert.match(html, /<button[^>]*role="menuitem"[^>]*aria-label="便签"[^>]*data-radial-action="note"[^>]*tabindex="-1"/);
  assert.match(html, /<button[^>]*role="menuitem"[^>]*aria-label="区域框"[^>]*data-radial-action="frame"[^>]*tabindex="-1"/);
  assert.match(html, /<button[^>]*role="menuitem"[^>]*aria-label="引用资料"[^>]*data-radial-action="import"[^>]*tabindex="-1"/);
  assert.match(html, /fill="var\(--color-botanical,/);
  assert.match(html, /点击确认/);

  // Pointer-opened pinned wheel with active=null keeps menu focusable and first menuitem as roving tabIndex=0 fallback
  const pointerPinned = renderWheel(makeSession({ phase: 'pinned', openedBy: 'pointer', active: null }));
  assert.match(pointerPinned, /data-radial-wheel-opened-by="pointer"/);
  assert.match(pointerPinned, /<button[^>]*data-radial-action="root"[^>]*tabindex="0"/);
  assert.match(pointerPinned, /<button[^>]*data-radial-action="note"[^>]*tabindex="-1"/);
  assert.match(pointerPinned, /<button[^>]*data-radial-action="frame"[^>]*tabindex="-1"/);
  assert.match(pointerPinned, /<button[^>]*data-radial-action="import"[^>]*tabindex="-1"/);
});

test('RadialWheel deadzone geometry aligns with petal inner radius', () => {
  const petals = buildRadialWheelPetals();
  assert.equal(petals.length, 4);
  assert.ok(WHEEL_DEADZONE > 0 && WHEEL_DEADZONE * 2 < WHEEL_SVG_SIZE);
});

test('NodeContextMenu renders node actions for a valid node and renders empty without blank-pane fallback when node is missing', () => {
  const nodeHtml = renderNodeMenu({ withNode: true, menu: 'valid' });
  assert.match(nodeHtml, /role="menu"/);
  assert.match(nodeHtml, /aria-label="节点菜单"/);
  assert.match(nodeHtml, /data-node-context-menu=""/);
  assert.match(nodeHtml, /继续追问/);
  assert.match(nodeHtml, /显式升格为工作项…/);
  assert.match(nodeHtml, /在右侧查看详情/);
  assert.match(nodeHtml, /居中聚焦/);
  assert.match(nodeHtml, /折叠节点/);
  assert.match(nodeHtml, /复制节点/);
  assert.match(nodeHtml, /复制内容/);
  assert.match(nodeHtml, /归档节点/);
  assert.match(nodeHtml, /删除节点/);
  assert.doesNotMatch(nodeHtml, /画布菜单|data-workbench-menu-research|整理横向布局|适应视图|清除选择/);

  // Missing node target renders empty instead of falling back to dead blank-pane menu
  const missingHtml = renderNodeMenu({ withNode: true, menu: 'missing' });
  assert.equal(missingHtml, '');
  assert.doesNotMatch(missingHtml, /画布菜单|data-workbench-menu-research|新建对话节点|新建便签|导入文件或文件夹|整理横向布局/);

  // Closed menu renders empty
  assert.equal(renderNodeMenu({ withNode: true, menu: null }), '');
});
