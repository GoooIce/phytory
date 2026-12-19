import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { after } from 'node:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReportStageCard } from '../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import { computePopoverPosition } from './popover-menu.ts';
import { createPresentationModeStore, defaultPresentationModeStore } from './presentation-mode-store.ts';
import { FAST_DECISION_STRATEGY_OPTIONS } from './settings-slices/diagnostics-and-probes-slice.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';
import { resetWorkbenchStore, useWorkbench } from '../store.ts';

const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const WORKBENCH_CSS_PATH = resolve(LIB_DIR, '../styles/workbench.css');

function stripHtmlTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

interface F7Harness {
  renderFastDecisionSection: (locale: 'zh' | 'en') => string;
  renderFocusedView: (card: ReportStageCard, locale: 'zh' | 'en') => string;
  renderFeedbackLayer: (options: {
    route: 'canvas' | 'session' | 'aux';
    workspaceId?: string | null;
    presenting?: boolean;
    toastKind?: 'info' | 'success' | 'error';
    toastUndoable?: boolean;
    toastText?: string;
  }) => string;
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const harnessPromise = (async () => {
  const harness = await loadTsxHarness<F7Harness>({
    resolveDir: LIB_DIR,
    sourcefile: 'ui-polish-f7-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { FastDecisionEngineSettingsCard } from '../evidence/settings/FastDecisionEngineSection.tsx';
      import { FeedbackLayer } from '../FeedbackLayer.tsx';
      import { ReportFocusedView } from '../session/ReportFocusedView.tsx';
      import { createInMemoryHostEnvironmentPort, withHostEnvironmentPort } from './host-environment-port.ts';
      import { createPresentationModeStore } from './presentation-mode-store.ts';
      import { resetWorkbenchStore, useWorkbench } from '../store.ts';
      import { emptyHistory } from './history.ts';

      export function renderFastDecisionSection(locale: 'zh' | 'en'): string {
        const env = createInMemoryHostEnvironmentPort();
        resetWorkbenchStore({
          ready: true,
          source: 'project',
          route: 'aux',
          locale,
          history: emptyHistory(),
        });
        try {
          return withHostEnvironmentPort(env, () =>
            renderToStaticMarkup(
              React.createElement(FastDecisionEngineSettingsCard, {
                modelCatalog: { models: [], defaultSelection: null },
                resolvedHostDefault: { model: '', effort: '' },
                modelsLoading: false,
                locale,
                env,
              }),
            ),
          );
        } finally {
          resetWorkbenchStore();
        }
      }

      export function renderFocusedView(card: any, locale: 'zh' | 'en'): string {
        const noop = () => {};
        return renderToStaticMarkup(
          React.createElement(ReportFocusedView, {
            card,
            pinned: false,
            cited: false,
            activeFilters: {},
            selectedRows: [],
            locale,
            onBack: noop,
            onTogglePin: noop,
            onCite: noop,
            onSendToCanvas: noop,
            onRefresh: noop,
            onToggleRow: noop,
            onClearRows: noop,
          }),
        );
      }

      function withWorkbenchPatch<T>(patch: Record<string, unknown>, fn: () => T): T {
        useWorkbench.setState(patch);
        const init = useWorkbench.getInitialState() as Record<string, unknown>;
        const prev: Record<string, unknown> = {};
        for (const k of Object.keys(patch)) prev[k] = init[k];
        Object.assign(init, patch);
        try {
          return fn();
        } finally {
          Object.assign(init, prev);
        }
      }

      export function renderFeedbackLayer(options: {
        route: 'canvas' | 'session' | 'aux';
        workspaceId?: string | null;
        presenting?: boolean;
        toastKind?: 'info' | 'success' | 'error';
        toastUndoable?: boolean;
        toastText?: string;
      }): string {
        const presentationStore = createPresentationModeStore();
        const workspaceId = options.workspaceId ?? 'ws-f7';
        if (options.presenting) {
          presentationStore.enterStage(workspaceId, 'card-1');
        }
        try {
          return withWorkbenchPatch({
            ready: true,
            source: 'project',
            route: options.route,
            sessionModeWorkspaceId: workspaceId,
            locale: 'zh',
            history: emptyHistory(),
            toasts: options.toastText
              ? [{
                  id: 'toast-f7-1',
                  kind: options.toastKind ?? 'info',
                  text: options.toastText,
                  undoable: Boolean(options.toastUndoable),
                  durationMs: 4000,
                }]
              : [],
          }, () =>
            renderToStaticMarkup(
              React.createElement(FeedbackLayer as any, { presentationStore }),
            ),
          );
        } finally {
          presentationStore.reset();
          resetWorkbenchStore();
        }
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('F7-1a: Fast Decision Engine strategy options expose GLOSSARY-compliant labels without System One', async () => {
  const customOpt = FAST_DECISION_STRATEGY_OPTIONS.find((opt) => opt.value === 'custom_systemone');
  assert.ok(customOpt, 'Underlying custom_systemone strategy enum value must remain unchanged');
  for (const option of FAST_DECISION_STRATEGY_OPTIONS) {
    assert.doesNotMatch(option.labelZh, /system\s*one/i, `labelZh must not expose System One: ${option.labelZh}`);
    assert.doesNotMatch(option.labelEn, /system\s*one/i, `labelEn must not expose System One: ${option.labelEn}`);
  }
  assert.equal(customOpt.labelZh, '独立快决策端点');
  assert.equal(customOpt.labelEn, 'Custom Fast Decision endpoint');

  const h = await harnessPromise;
  const zhHtml = h.renderFastDecisionSection('zh');
  const enHtml = h.renderFastDecisionSection('en');
  assert.match(zhHtml, /data-fast-decision-strategy="custom_systemone"/);
  assert.doesNotMatch(stripHtmlTags(zhHtml), /system\s*one/i);
  assert.doesNotMatch(stripHtmlTags(enHtml), /system\s*one/i);
  assert.match(zhHtml, /独立快决策端点/);
  assert.match(enHtml, /Custom Fast Decision endpoint/);
});

test('F7-1b: ReportFocusedView provenance footer maps raw source enums to readable labels and folds fp:viewfp into collapsed details', async () => {
  const h = await harnessPromise;
  const baseCard: ReportStageCard = {
    id: 'artifact:session-view-1',
    kind: 'artifact',
    title: '探索趋势视图',
    badge: '生成式探索块',
    source: 'session_artifact',
    status: 'ready',
    pinned: false,
    stale: false,
    fingerprint: 'viewfp:9a8b7c6d5e4f3a2b1c',
    blocks: [{ id: 'b1', kind: 'summary', title: '概览', markdown: '测试内容' }],
  };

  const zhHtml = h.renderFocusedView(baseCard, 'zh');
  const enHtml = h.renderFocusedView(baseCard, 'en');

  const zhFooter = zhHtml.match(/<footer[^>]*data-report-provenance-footer=""[^>]*>([\s\S]*?)<\/footer>/)?.[1] ?? '';
  const enFooter = enHtml.match(/<footer[^>]*data-report-provenance-footer=""[^>]*>([\s\S]*?)<\/footer>/)?.[1] ?? '';
  assert.ok(zhFooter.length > 0, 'Expected provenance footer in zh render');
  assert.ok(enFooter.length > 0, 'Expected provenance footer in en render');

  // Primary summary text outside <details> must show readable labels and no raw enum / raw fp hash
  const zhFooterSummaryOnly = stripHtmlTags(zhFooter.replace(/<details[\s\S]*?<\/details>/g, ''));
  const enFooterSummaryOnly = stripHtmlTags(enFooter.replace(/<details[\s\S]*?<\/details>/g, ''));
  assert.doesNotMatch(zhFooterSummaryOnly, /session_artifact/);
  assert.doesNotMatch(enFooterSummaryOnly, /session_artifact/);
  assert.doesNotMatch(zhFooterSummaryOnly, /fp:viewfp:/);
  assert.doesNotMatch(enFooterSummaryOnly, /fp:viewfp:/);
  assert.match(zhFooterSummaryOnly, /会话探索产物/);
  assert.match(enFooterSummaryOnly, /Session exploration artifact/);

  // Fingerprint must live inside a collapsed-by-default <details> disclosure at the end of footer
  const zhDetailsMatch = zhFooter.match(/<details\b([^>]*)>([\s\S]*?)<\/details>/);
  assert.ok(zhDetailsMatch, 'Expected provenance details disclosure in zh footer');
  assert.doesNotMatch(zhDetailsMatch[1], /\bopen\b/, 'Provenance details disclosure must be collapsed by default');
  assert.match(zhDetailsMatch[2], /fp:viewfp:9a8b7c6d5e4/);

  const enDetailsMatch = enFooter.match(/<details\b([^>]*)>([\s\S]*?)<\/details>/);
  assert.ok(enDetailsMatch, 'Expected provenance details disclosure in en footer');
  assert.doesNotMatch(enDetailsMatch[1], /\bopen\b/, 'Provenance details disclosure must be collapsed by default');
  assert.match(enDetailsMatch[2], /fp:viewfp:9a8b7c6d5e4/);

  // Other known source enums also map cleanly when provenance path/engine fields are absent
  const knownSourceCases: Array<[string, RegExp, RegExp]> = [
    ['workspace_view', /工作区已保存视图/, /Saved workspace view/],
    ['db_probe', /只读数据探测/, /Read-only data probe/],
    ['phytory_work', /工作区进度/, /Workspace progress/],
  ];
  for (const [source, expectedZh, expectedEn] of knownSourceCases) {
    const c: ReportStageCard = { ...baseCard, source, fingerprint: undefined };
    const z = h.renderFocusedView(c, 'zh').match(/<footer[^>]*data-report-provenance-footer=""[^>]*>([\s\S]*?)<\/footer>/)?.[1] ?? '';
    const e = h.renderFocusedView(c, 'en').match(/<footer[^>]*data-report-provenance-footer=""[^>]*>([\s\S]*?)<\/footer>/)?.[1] ?? '';
    assert.doesNotMatch(stripHtmlTags(z), new RegExp(`\\b${source}\\b`));
    assert.doesNotMatch(stripHtmlTags(e), new RegExp(`\\b${source}\\b`));
    assert.match(stripHtmlTags(z), expectedZh);
    assert.match(stripHtmlTags(e), expectedEn);
  }
});

test('F7-2: Fast Decision Engine routing chain binds arrow to fallback tier so wrapping never leaves a trailing arrow', async () => {
  const h = await harnessPromise;
  const html = h.renderFastDecisionSection('zh');
  const chainMatch = html.match(/<div[^>]*data-fast-decision-routing-chain=""[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(chainMatch, 'Expected [data-fast-decision-routing-chain] container');
  const chainInner = chainMatch[1];

  // There must be NO standalone arrow span between the primary tier and the fallback tier
  assert.doesNotMatch(
    chainInner,
    /data-fast-decision-tier="magpie"[\s\S]*?<\/span>\s*<span[^>]*class="wb-card-view-chain-arrow"[^>]*>→<\/span>\s*<span[^>]*data-fast-decision-tier="llm"/,
    'Arrow must not be a standalone sibling flex item between primary and fallback tiers',
  );

  // Instead, the arrow is bound inside the fallback tier at its start
  assert.match(
    chainInner,
    /<span[^>]*data-fast-decision-tier="llm"[^>]*>\s*<span[^>]*class="wb-card-view-chain-arrow"[^>]*>→<\/span>/,
    'Arrow must be bound to the start of the fallback tier so it wraps onto line 2 with the fallback tier',
  );
});

test('F7-3: .wb-settings-cat-bar renders with 100% opaque surface background', () => {
  const css = readFileSync(WORKBENCH_CSS_PATH, 'utf8');
  const rule = css.match(/\.wb-settings-cat-bar\s*\{[^}]*\}/)?.[0] ?? '';
  assert.ok(rule.length > 0, 'Expected .wb-settings-cat-bar rule in workbench.css');
  assert.match(rule, /\bsticky\b/, '.wb-settings-cat-bar must stay sticky');
  assert.doesNotMatch(rule, /\bbg-surface\/\d+/, '.wb-settings-cat-bar must not use translucent bg-surface/<alpha>');
  assert.match(rule, /\bbg-surface(?:\s|;|$)/, '.wb-settings-cat-bar must use fully opaque bg-surface');
});

test('F7-4: route switches and Presentation Mode clear transient toasts and suppress .wb-toasts Top Layer', async () => {
  // 1. Route transitions dismiss transient (info/success non-undoable) toasts
  defaultPresentationModeStore.reset();
  resetWorkbenchStore({
    ready: true,
    source: 'project',
    route: 'canvas',
    sessionModeWorkspaceId: 'ws-f7',
  });
  try {
    useWorkbench.getState().notify('success', '已切回画布');
    assert.equal(useWorkbench.getState().toasts.length, 1);

    // Same-route no-op keeps toast
    useWorkbench.getState().setRoute('canvas');
    assert.equal(useWorkbench.getState().toasts.length, 1);

    // Switching to Session Mode dismisses transient success toast
    useWorkbench.getState().enterSessionMode({ workspaceId: 'ws-f7' });
    assert.equal(useWorkbench.getState().toasts.length, 0, 'enterSessionMode must clear stale transient toasts from canvas');

    // Switching to Settings dismisses transient info toast
    useWorkbench.getState().notify('info', '正在同步视图');
    assert.equal(useWorkbench.getState().toasts.length, 1);
    useWorkbench.getState().setRoute('aux');
    assert.equal(useWorkbench.getState().toasts.length, 0, 'setRoute(aux) must clear stale transient toasts');

    // Switching back to Canvas via enterCanvasMode dismisses transient toast
    useWorkbench.getState().notify('success', '设置已保存');
    useWorkbench.getState().enterCanvasMode();
    assert.equal(useWorkbench.getState().toasts.length, 0, 'enterCanvasMode must clear stale transient toasts');

    // openSettingsSection from another route dismisses transient toast
    useWorkbench.getState().notify('info', '画布操作完成');
    useWorkbench.getState().openSettingsSection('fast-decision-engine');
    assert.equal(useWorkbench.getState().toasts.length, 0, 'openSettingsSection must clear stale transient toasts');

    // Undoable and error toasts survive plain route switches
    useWorkbench.getState().notify('info', '已删除 1 个节点', { undoable: true });
    useWorkbench.getState().setRoute('canvas');
    assert.equal(useWorkbench.getState().toasts.length, 1, 'Undoable toast should not be silently dropped on plain route switch');

    useWorkbench.getState().notify('error', '保存失败');
    useWorkbench.getState().enterSessionMode({ workspaceId: 'ws-f7' });
    assert.equal(useWorkbench.getState().toasts.length, 1, 'Critical error toast should survive plain route switch');

    // 2. Entering Presentation Mode dismisses transient toasts immediately
    useWorkbench.getState().notify('info', '切换会话模式');
    assert.equal(useWorkbench.getState().toasts.length, 1);
    defaultPresentationModeStore.enterStage('ws-f7', 'card-1');
    assert.equal(useWorkbench.getState().toasts.length, 0, 'Entering Presentation Mode must dismiss transient toasts');
  } finally {
    defaultPresentationModeStore.reset();
    resetWorkbenchStore();
  }

  // 3. FeedbackLayer suppresses .wb-toasts in the Top Layer while Presentation Mode is active
  const h = await harnessPromise;
  const activePresentingHtml = h.renderFeedbackLayer({
    route: 'session',
    workspaceId: 'ws-f7',
    presenting: true,
    toastKind: 'error',
    toastUndoable: true,
    toastText: '残留提示不应遮挡演示态控制条',
  });
  assert.match(activePresentingHtml, /class="[^"]*\bwb-toasts\b[^"]*\bis-suppressed\b[^"]*"/);
  assert.match(activePresentingHtml, /data-wb-toasts-suppressed="true"/);
  assert.doesNotMatch(activePresentingHtml, /残留提示不应遮挡演示态控制条/);

  // Outside Presentation Mode, toasts render normally
  const normalHtml = h.renderFeedbackLayer({
    route: 'session',
    workspaceId: 'ws-f7',
    presenting: false,
    toastKind: 'info',
    toastText: '正常会话提示',
  });
  assert.doesNotMatch(normalHtml, /\bis-suppressed\b/);
  assert.match(normalHtml, /data-wb-toasts-suppressed="false"/);
  assert.match(normalHtml, /正常会话提示/);

  // 4. CSS hides .wb-toasts.is-suppressed after :popover-open rule
  const css = readFileSync(WORKBENCH_CSS_PATH, 'utf8');
  const popoverOpenIdx = css.indexOf('.wb-toasts:is(:popover-open');
  const suppressedIdx = css.indexOf('.wb-toasts.is-suppressed');
  assert.ok(popoverOpenIdx >= 0, 'Expected .wb-toasts:is(:popover-open...) rule');
  assert.ok(suppressedIdx > popoverOpenIdx, '.wb-toasts.is-suppressed must appear after :popover-open rule');
  const suppressedBlock = css.slice(suppressedIdx, css.indexOf('}', suppressedIdx) + 1);
  assert.match(suppressedBlock, /display:\s*none/, '.wb-toasts.is-suppressed must set display: none');

  // Ensure createPresentationModeStore helper import is exercised cleanly
  const isolated = createPresentationModeStore();
  assert.equal(isolated.getSnapshot().active, false);
});

test('F7-5: .wb-toolbar-more-menu retains 248px width over .wb-portal-popover and preserves >= 12px right viewport margin', () => {
  const css = readFileSync(WORKBENCH_CSS_PATH, 'utf8');
  const ruleRe = /([^{}@]+)\{([^{}]*)\}/g;
  const matchingWidthRules: Array<{ selector: string; specificity: number; index: number; widthPx: number }> = [];
  const elementClasses = new Set(['wb-portal-popover', 'wb-toolbar-more-menu']);

  let match: RegExpExecArray | null;
  while ((match = ruleRe.exec(css)) !== null) {
    const rawSelectors = match[1].split(',').map((s) => s.trim()).filter(Boolean);
    const body = match[2];
    const widthMatch = body.match(/\bw-\[(\d+)px\]|width:\s*(\d+)px/);
    if (!widthMatch) continue;
    const widthPx = Number(widthMatch[1] ?? widthMatch[2]);

    for (const sel of rawSelectors) {
      // Only consider pure class selectors matching the popover element itself
      if (!/^(?:\.[a-zA-Z0-9_-]+)+$/.test(sel)) continue;
      const classes = sel.slice(1).split('.');
      if (classes.every((cls) => elementClasses.has(cls))) {
        matchingWidthRules.push({
          selector: sel,
          specificity: classes.length,
          index: match.index,
          widthPx,
        });
      }
    }
  }

  assert.ok(matchingWidthRules.length >= 2, 'Expected both .wb-portal-popover and .wb-toolbar-more-menu width rules');
  matchingWidthRules.sort((a, b) => (a.specificity - b.specificity) || (a.index - b.index));
  const winner = matchingWidthRules[matchingWidthRules.length - 1];
  assert.equal(
    winner.widthPx,
    248,
    `Expected winning width for .wb-portal-popover.wb-toolbar-more-menu to be 248px, got ${winner.widthPx}px from "${winner.selector}"`,
  );

  // Verify CanvasToolbar's MORE_MENU_WIDTH (248) aligns with the winning rendered width so right margin stays >= 12px
  for (const viewportWidth of [1280, 1024, 900]) {
    const triggerRight = viewportWidth - 16;
    const coords = computePopoverPosition(
      { left: triggerRight - 32, right: triggerRight, top: 64, bottom: 96, width: 32 },
      { width: viewportWidth, height: 800 },
      { panelWidth: 248, estimatedHeight: 280, align: 'end', flipMode: 'bottom' },
    );
    const rightEdgeMargin = viewportWidth - (coords.left + winner.widthPx);
    assert.ok(
      rightEdgeMargin >= 12,
      `At viewport ${viewportWidth}px, right edge margin must be >= 12px (got ${rightEdgeMargin}px with rendered width ${winner.widthPx}px)`,
    );
  }
});
