import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import {
  WorkspaceListPopover,
  computeWorkspacePopoverPosition,
  focusPopoverItemOnOpen,
  handlePopoverMenuKeyDown,
  handlePopoverOutsidePointerDown,
  restorePopoverTriggerFocus,
  stepPopoverMenuIndex,
} from '../components/WorkspaceListPopover.tsx';
import { renderTsxToStaticMarkup } from './test-tsx-ssr.ts';

interface FakeFocusableItem {
  id: string;
  role: 'menuitemradio' | 'menuitem';
  disabled?: boolean;
  ariaChecked?: 'true' | 'false';
  ariaDisabled?: 'true' | 'false';
  focused: boolean;
  focusOptions: Array<{ preventScroll?: boolean } | undefined>;
  focus: (options?: { preventScroll?: boolean }) => void;
  getAttribute: (name: string) => string | null;
}

function createFakeItem(
  id: string,
  options: {
    role?: 'menuitemradio' | 'menuitem';
    disabled?: boolean;
    ariaChecked?: 'true' | 'false';
    ariaDisabled?: 'true' | 'false';
  } = {},
): FakeFocusableItem {
  const item: FakeFocusableItem = {
    id,
    role: options.role ?? 'menuitemradio',
    disabled: options.disabled ?? false,
    ariaChecked: options.ariaChecked,
    ariaDisabled: options.ariaDisabled,
    focused: false,
    focusOptions: [],
    focus(focusOpts) {
      item.focused = true;
      item.focusOptions.push(focusOpts);
    },
    getAttribute(name: string) {
      if (name === 'role') return item.role;
      if (name === 'aria-checked') return item.ariaChecked ?? null;
      if (name === 'aria-disabled') return item.ariaDisabled ?? null;
      return null;
    },
  };
  return item;
}

function createFakeContainer(items: FakeFocusableItem[]) {
  return {
    querySelectorAll() {
      return items.filter((item) => !item.disabled && item.ariaDisabled !== 'true');
    },
  };
}

test('computeWorkspacePopoverPosition clamps horizontally and flips above trigger when bottom overflows', () => {
  const below = computeWorkspacePopoverPosition(
    { left: 120, top: 12, bottom: 40 },
    { width: 1280, height: 800 },
  );
  assert.deepEqual(below, { left: 120, top: 46 });

  const clampedRight = computeWorkspacePopoverPosition(
    { left: 520, top: 12, bottom: 40 },
    { width: 680, height: 800 },
    { panelWidth: 320, margin: 12 },
  );
  assert.deepEqual(clampedRight, { left: 348, top: 46 });

  const clampedLeft = computeWorkspacePopoverPosition(
    { left: -20, top: 12, bottom: 40 },
    { width: 680, height: 800 },
    { panelWidth: 320, margin: 12 },
  );
  assert.deepEqual(clampedLeft, { left: 12, top: 46 });

  const flippedUp = computeWorkspacePopoverPosition(
    { left: 100, top: 680, bottom: 708 },
    { width: 1280, height: 760 },
    { panelWidth: 320, estimatedHeight: 280, margin: 12, gap: 6 },
  );
  assert.deepEqual(flippedUp, { left: 100, bottom: 86 });
});

test('stepPopoverMenuIndex wraps cleanly on ArrowDown/ArrowUp and jumps on Home/End', () => {
  assert.equal(stepPopoverMenuIndex(0, 'ArrowDown', 4), 1);
  assert.equal(stepPopoverMenuIndex(3, 'ArrowDown', 4), 0);
  assert.equal(stepPopoverMenuIndex(0, 'ArrowUp', 4), 3);
  assert.equal(stepPopoverMenuIndex(2, 'Home', 4), 0);
  assert.equal(stepPopoverMenuIndex(1, 'End', 4), 3);
  assert.equal(stepPopoverMenuIndex(-1, 'ArrowDown', 4), 0);
  assert.equal(stepPopoverMenuIndex(-1, 'ArrowUp', 4), 3);
  assert.equal(stepPopoverMenuIndex(0, 'ArrowDown', 0), -1);
});

test('focusPopoverItemOnOpen focuses the active checked option first or falls back to the first enabled option', () => {
  const optAll = createFakeItem('all', { ariaChecked: 'false' });
  const optBound = createFakeItem('ws-1', { ariaChecked: 'true' });
  const optCreate = createFakeItem('create', { role: 'menuitem' });

  const focusedActive = focusPopoverItemOnOpen(createFakeContainer([optAll, optBound, optCreate]));
  assert.equal(focusedActive, optBound);
  assert.deepEqual(optBound.focusOptions, [{ preventScroll: true }]);
  assert.equal(optAll.focused, false);

  const disabledFirst = createFakeItem('disabled', { disabled: true });
  const fallbackFirst = createFakeItem('first', { ariaChecked: 'false' });
  const focusedFallback = focusPopoverItemOnOpen(createFakeContainer([disabledFirst, fallbackFirst]));
  assert.equal(focusedFallback, fallbackFirst);
  assert.deepEqual(fallbackFirst.focusOptions, [{ preventScroll: true }]);
});

test('handlePopoverMenuKeyDown supports Arrow/Home/End navigation, Escape focus restoration, Tab exit, and IME guard', () => {
  const opt0 = createFakeItem('opt-0', { ariaChecked: 'true' });
  const opt1 = createFakeItem('opt-1', { ariaChecked: 'false' });
  const opt2 = createFakeItem('opt-2', { role: 'menuitem' });
  const disabledOpt = createFakeItem('opt-disabled', { role: 'menuitem', disabled: true });
  const container = createFakeContainer([opt0, opt1, opt2, disabledOpt]);

  let currentActive: unknown = opt0;
  const triggerFocusCalls: Array<{ preventScroll?: boolean } | undefined> = [];
  const trigger = {
    focus(opts?: { preventScroll?: boolean }) {
      triggerFocusCalls.push(opts);
      currentActive = trigger;
    },
  };
  let closeCount = 0;

  const makeKeyEvent = (key: string, extra: { isComposing?: boolean; keyCode?: number } = {}) => {
    let prevented = false;
    let stopped = false;
    return {
      key,
      isComposing: extra.isComposing ?? false,
      keyCode: extra.keyCode ?? 0,
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
      get prevented() {
        return prevented;
      },
      get stopped() {
        return stopped;
      },
    };
  };

  // ArrowDown moves opt0 -> opt1
  const downEv = makeKeyEvent('ArrowDown');
  const downHandled = handlePopoverMenuKeyDown(downEv, {
    container,
    activeElement: currentActive,
    trigger,
    onClose: () => { closeCount += 1; },
  });
  assert.equal(downHandled, true);
  assert.equal(downEv.prevented, true);
  assert.equal(opt1.focused, true);

  // End jumps to last enabled item (opt2, skipping disabledOpt)
  currentActive = opt1;
  const endEv = makeKeyEvent('End');
  handlePopoverMenuKeyDown(endEv, {
    container,
    activeElement: currentActive,
    trigger,
    onClose: () => { closeCount += 1; },
  });
  assert.equal(endEv.prevented, true);
  assert.equal(opt2.focused, true);

  // ArrowDown from last enabled item wraps back to opt0
  currentActive = opt2;
  const wrapEv = makeKeyEvent('ArrowDown');
  handlePopoverMenuKeyDown(wrapEv, {
    container,
    activeElement: currentActive,
    trigger,
    onClose: () => { closeCount += 1; },
  });
  assert.equal(opt0.focused, true);

  // Home moves back to opt0
  currentActive = opt2;
  const homeEv = makeKeyEvent('Home');
  handlePopoverMenuKeyDown(homeEv, {
    container,
    activeElement: currentActive,
    trigger,
    onClose: () => { closeCount += 1; },
  });
  assert.equal(homeEv.prevented, true);
  assert.equal(opt0.focusOptions.length, 2);

  // IME composing Escape must be ignored
  const imeEsc = makeKeyEvent('Escape', { isComposing: true, keyCode: 229 });
  const imeHandled = handlePopoverMenuKeyDown(imeEsc, {
    container,
    activeElement: opt0,
    trigger,
    onClose: () => { closeCount += 1; },
  });
  assert.equal(imeHandled, false);
  assert.equal(closeCount, 0);
  assert.equal(triggerFocusCalls.length, 0);

  // Escape closes popover and restores focus deterministically to trigger
  const escEv = makeKeyEvent('Escape');
  const escHandled = handlePopoverMenuKeyDown(escEv, {
    container,
    activeElement: opt0,
    trigger,
    onClose: () => { closeCount += 1; },
  });
  assert.equal(escHandled, true);
  assert.equal(escEv.prevented, true);
  assert.equal(escEv.stopped, true);
  assert.equal(closeCount, 1);
  assert.deepEqual(triggerFocusCalls, [{ preventScroll: true }]);

  // Tab closes popover and restores focus to trigger so focus never drops to document.body
  const tabEv = makeKeyEvent('Tab');
  const tabHandled = handlePopoverMenuKeyDown(tabEv, {
    container,
    activeElement: opt1,
    trigger,
    onClose: () => { closeCount += 1; },
  });
  assert.equal(tabHandled, true);
  assert.equal(closeCount, 2);
  assert.equal(triggerFocusCalls.length, 2);
});

test('handlePopoverOutsidePointerDown ignores clicks inside panel/trigger and restores trigger focus on background click', () => {
  const panel = { tagName: 'DIV' };
  const triggerFocusCalls: Array<{ preventScroll?: boolean } | undefined> = [];
  const trigger = {
    tagName: 'BUTTON',
    focus(opts?: { preventScroll?: boolean }) {
      triggerFocusCalls.push(opts);
    },
  };
  let closeCount = 0;

  // Inside panel: ignored
  assert.equal(
    handlePopoverOutsidePointerDown(
      { target: panel, composedPath: () => [panel] },
      { panel, trigger, onClose: () => { closeCount += 1; } },
    ),
    false,
  );
  assert.equal(closeCount, 0);

  // Inside trigger: ignored (trigger click toggles cleanly)
  assert.equal(
    handlePopoverOutsidePointerDown(
      { target: trigger, composedPath: () => [trigger] },
      { panel, trigger, onClose: () => { closeCount += 1; } },
    ),
    false,
  );
  assert.equal(closeCount, 0);

  // Outside plain background div: closes and restores focus to trigger
  const bgDiv = {
    tagName: 'DIV',
    closest: () => null,
  };
  assert.equal(
    handlePopoverOutsidePointerDown(
      { target: bgDiv, composedPath: () => [bgDiv] },
      { panel, trigger, onClose: () => { closeCount += 1; } },
    ),
    true,
  );
  assert.equal(closeCount, 1);
  assert.deepEqual(triggerFocusCalls, [{ preventScroll: true }]);

  // Outside interactive button: closes without stealing focus from clicked control
  const otherBtn = {
    tagName: 'BUTTON',
    closest: (selector: string) => (selector.includes('button') ? otherBtn : null),
  };
  assert.equal(
    handlePopoverOutsidePointerDown(
      { target: otherBtn, composedPath: () => [otherBtn] },
      { panel, trigger, onClose: () => { closeCount += 1; } },
    ),
    true,
  );
  assert.equal(closeCount, 2);
  assert.equal(triggerFocusCalls.length, 1);

  // Shadow DOM retargeted outside click: document capture sees Shadow Host div as event.target,
  // while composedPath()[0] is the actual interactive button inside ShadowRoot -> must NOT steal focus!
  const shadowHost = {
    tagName: 'DIV',
    closest: () => null,
  };
  const shadowRoot = { host: shadowHost };
  const shadowTabBtn = {
    tagName: 'BUTTON',
    closest: (selector: string) => (selector.includes('button') ? shadowTabBtn : null),
  };
  assert.equal(
    handlePopoverOutsidePointerDown(
      { target: shadowHost, composedPath: () => [shadowTabBtn, shadowRoot, shadowHost] },
      { panel, trigger, onClose: () => { closeCount += 1; } },
    ),
    true,
  );
  assert.equal(closeCount, 3);
  assert.equal(triggerFocusCalls.length, 1, 'ShadowRoot retargeted click on another button must not steal focus to trigger');

  // Shadow DOM click on a Text node inside a button -> parentElement.closest matches button -> must NOT steal focus!
  const shadowTextNode = {
    nodeType: 3,
    parentElement: shadowTabBtn,
  };
  assert.equal(
    handlePopoverOutsidePointerDown(
      { target: shadowHost, composedPath: () => [shadowTextNode, shadowTabBtn, shadowRoot, shadowHost] },
      { panel, trigger, onClose: () => { closeCount += 1; } },
    ),
    true,
  );
  assert.equal(closeCount, 4);
  assert.equal(triggerFocusCalls.length, 1, 'ShadowRoot click on Text node inside another button must not steal focus to trigger');

  // Shadow DOM retargeted click on non-focusable canvas pane -> restores focus to trigger
  const shadowCanvasPane = {
    tagName: 'DIV',
    closest: () => null,
  };
  assert.equal(
    handlePopoverOutsidePointerDown(
      { target: shadowHost, composedPath: () => [shadowCanvasPane, shadowRoot, shadowHost] },
      { panel, trigger, onClose: () => { closeCount += 1; } },
    ),
    true,
  );
  assert.equal(closeCount, 5);
  assert.equal(triggerFocusCalls.length, 2, 'ShadowRoot click on non-focusable background should restore focus to trigger');

  assert.equal(restorePopoverTriggerFocus(null), false);
});

test('WorkspaceListPopover SSR renders clickable menuitemradio rows, zero <select>, zero Close button, optional empty option, sectionLabel, and optional footer', async () => {
  const triggerRef = { current: null };
  const htmlZh = await renderTsxToStaticMarkup(
    React.createElement(WorkspaceListPopover, {
      open: true,
      locale: 'zh',
      triggerRef,
      id: 'ws-popover-test',
      popoverDataAttr: 'binding',
      title: '所属工作区',
      description: '当前画布归属于单一工作区。选择其他工作区可显式迁移归属，不会搬运磁盘文件。',
      sectionLabel: '移动到其他工作区',
      listAriaLabel: '移动到其他工作区',
      activeValue: 'ws-rice',
      workspaces: [
        { workspaceId: 'ws-rice', title: '水稻耐盐工作区', sessionIds: [] },
        { workspaceId: 'ws-perf', title: '实验性能分析', sessionIds: [] },
      ],
      createLabel: '+ 添加本地工作区',
      createDataAttr: 'binding',
      footer: React.createElement(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          className: 'wb-workspace-convention-entry',
          'data-workspace-open-convention': '',
        },
        '编辑「水稻耐盐工作区」共享约定…',
        React.createElement('span', { className: 'wb-workspace-convention-badge', 'data-workspace-convention-version': 3 }, 'v3'),
      ),
      onSelect: () => {},
      onCreate: () => {},
      onClose: () => {},
    }),
    { portalInline: true },
  );

  assert.match(htmlZh, /role="menu"/);
  assert.match(htmlZh, /data-workspace-binding-popover=""/);
  assert.doesNotMatch(htmlZh, /<select\b/i, 'must not render native <select>');
  assert.doesNotMatch(htmlZh, />关闭<\/button>|>Close<\/button>/, 'must not render redundant Close button');
  assert.doesNotMatch(htmlZh, /data-workspace-option=""/, 'canvas ownership popover must NOT render an unbind empty option');
  assert.doesNotMatch(htmlZh, /未绑定工作区|画布工作区绑定/, 'retired binding/unbind copy must not appear');
  assert.match(htmlZh, /移动到其他工作区/);
  assert.match(htmlZh, /role="menuitemradio"[^>]*aria-checked="true"[^>]*data-workspace-option="ws-rice"/);
  assert.match(htmlZh, /水稻耐盐工作区/);
  assert.match(htmlZh, /role="menuitemradio"[^>]*aria-checked="false"[^>]*data-workspace-option="ws-perf"/);
  assert.match(htmlZh, /<hr[^>]*aria-hidden="true"/);
  assert.match(htmlZh, /data-workspace-binding-create=""[^>]*>\+ 添加本地工作区<\/button>/);
  assert.match(htmlZh, /data-workspace-open-convention=""/);
  assert.match(htmlZh, /data-workspace-convention-version="3"[^>]*>v3<\/span>/);

  const htmlEn = await renderTsxToStaticMarkup(
    React.createElement(WorkspaceListPopover, {
      open: true,
      locale: 'en',
      triggerRef,
      popoverDataAttr: 'session',
      title: 'Workspace scope',
      description: 'Controls saved views and session working directory.',
      listAriaLabel: 'Workspace scope options',
      emptyOptionLabel: 'All workspaces',
      activeValue: '',
      workspaces: [],
      createLabel: '+ Create or select local workspace',
      createDataAttr: 'session',
      onSelect: () => {},
      onCreate: () => {},
      onClose: () => {},
    }),
    { portalInline: true },
  );

  assert.match(htmlEn, /data-session-workspace-popover=""/);
  assert.match(htmlEn, /role="menuitemradio"[^>]*aria-checked="true"[^>]*data-workspace-option=""/);
  assert.match(htmlEn, /All workspaces/);
  assert.match(htmlEn, /No local workspaces yet/);
  assert.match(htmlEn, /data-session-workspace-create=""[^>]*>\+ Create or select local workspace<\/button>/);
  assert.doesNotMatch(htmlEn, /[\u4e00-\u9fff]/, 'en locale popover must not contain hardcoded Chinese');
});

test('SessionHeaderIdentity retires All workspaces / Workspace scope copy, localizes default-workspace, and renders Ungrouped fallback when unowned (#298)', async () => {
  const { SessionHeaderIdentity } = await import('../session/SessionHeaderIdentity.tsx');
  const { resetWorkbenchStore, useWorkbench } = await import('../store.ts');
  const { clearDomainExtensions } = await import('./domain-extensions.ts');

  const withState = async (patch: Record<string, unknown>, fn: () => Promise<string>) => {
    resetWorkbenchStore();
    clearDomainExtensions();
    useWorkbench.setState(patch);
    const init = useWorkbench.getInitialState();
    const prev: Record<string, unknown> = {};
    for (const key of Object.keys(patch)) {
      prev[key] = (init as unknown as Record<string, unknown>)[key];
    }
    Object.assign(init, patch);
    try {
      return await fn();
    } finally {
      Object.assign(init, prev);
      resetWorkbenchStore();
      clearDomainExtensions();
    }
  };

  // Expanded sidebar renders nothing
  const expandedHtml = await withState(
    { sidebarCollapsed: false, sessionModeWorkspaceId: null, locale: 'zh', readOnly: false },
    () => renderTsxToStaticMarkup(React.createElement(SessionHeaderIdentity)),
  );
  assert.equal(expandedHtml, '');

  // Collapsed sidebar with ungrouped session (zh) uses 未分组, omits 全部工作区 / 工作区视角, zero <select>, zero Close
  const collapsedOpenZh = await withState(
    { sidebarCollapsed: true, sessionModeWorkspaceId: null, locale: 'zh', readOnly: false },
    () => renderTsxToStaticMarkup(
      React.createElement(SessionHeaderIdentity, { defaultOpen: true }),
      { portalInline: true },
    ),
  );
  assert.match(collapsedOpenZh, /data-session-header-workspace-chip=""[^>]*data-session-workspace-state="ungrouped"/);
  assert.match(collapsedOpenZh, /data-session-workspace-popover=""/);
  assert.match(collapsedOpenZh, /role="menu"/);
  assert.doesNotMatch(collapsedOpenZh, /data-workspace-option=""/, 'SessionHeaderIdentity popover must NOT render an All workspaces empty option');
  assert.doesNotMatch(collapsedOpenZh, /全部工作区|工作区视角|未绑定工作区/);
  assert.match(collapsedOpenZh, /未分组/);
  assert.doesNotMatch(collapsedOpenZh, /<select\b/i);
  assert.doesNotMatch(collapsedOpenZh, />关闭<\/button>|>Close<\/button>/);
  assert.match(collapsedOpenZh, /data-session-workspace-create=""[^>]*>\+ 添加本地工作区<\/button>/);

  // Collapsed sidebar with ungrouped session (en) uses Ungrouped and zero Chinese
  const collapsedOpenEn = await withState(
    { sidebarCollapsed: true, sessionModeWorkspaceId: null, locale: 'en', readOnly: false },
    () => renderTsxToStaticMarkup(
      React.createElement(SessionHeaderIdentity, { defaultOpen: true }),
      { portalInline: true },
    ),
  );
  assert.match(collapsedOpenEn, /Ungrouped/);
  assert.doesNotMatch(collapsedOpenEn, /All workspaces|Workspace scope/);
  assert.match(collapsedOpenEn, /data-session-workspace-create=""[^>]*>\+ Add local workspace<\/button>/);
  assert.doesNotMatch(collapsedOpenEn, /[\u4e00-\u9fff]/);
});

test('workbench.css defines T3 list-popover and all-workspaces scope rules without dead index pill or select rules', async () => {
  const { readFileSync } = await import('node:fs');
  const { dirname, resolve } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const cssPath = resolve(dirname(fileURLToPath(import.meta.url)), '../styles/workbench.css');
  const css = readFileSync(cssPath, 'utf8');

  assert.doesNotMatch(css, /\.wb-session-index-pill\b/, 'obsolete .wb-session-index-pill must be removed');
  assert.doesNotMatch(css, /\.wb-workspace-popover-field\s+select\b/, 'obsolete native select style must be removed');
  assert.match(css, /\.wb-workspace-popover-list\b/);
  assert.match(css, /\.wb-workspace-popover-option\b/);
  assert.match(css, /\.wb-workspace-popover-option\.is-active\b/);
  assert.match(css, /\.wb-workspace-chip\.is-all-scope\b/);
  assert.match(css, /\.wb-report-stage-unbound\.is-all-scope\b/);
});

test('SessionHeaderIdentity onCreate delegates to native directory picker preserving active canvas binding, and bound chip drops redundant Workspace prefix (#326)', async () => {
  const { readFileSync } = await import('node:fs');
  const { dirname, resolve } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { SessionHeaderIdentity, openSessionWorkspaceCreatePrompt } = await import('../session/SessionHeaderIdentity.tsx');
  const { resetWorkbenchStore, useWorkbench } = await import('../store.ts');
  const { clearDomainExtensions } = await import('./domain-extensions.ts');
  const { rememberCanvasWorkspace, resolveCanvasWorkspaceBinding } = await import('./canvas-workspace-selection.ts');
  const { createInMemoryHostEnvironmentPort, withHostEnvironmentPortAsync } = await import('./host-environment-port.ts');

  // 1. Verify openSessionWorkspaceCreatePrompt uses native picker and preserves active canvas binding
  await withHostEnvironmentPortAsync(createInMemoryHostEnvironmentPort(), async () => {
    resetWorkbenchStore();
    useWorkbench.setState({
      ready: true,
      source: 'project',
      projectId: 'proj-keep-binding',
      phytoryWorkspaceId: 'ws-bound-keep',
      readOnly: false,
    });
    rememberCanvasWorkspace('proj-keep-binding', 'ws-bound-keep');
    let addCalls = 0;
    const addRes = await openSessionWorkspaceCreatePrompt({
      canPickDirectory: () => false,
      pickDirectory: async () => null,
      canCreateWorkspace: () => true,
      createWorkspace: async () => ({ workspaceId: 'unused' }),
      addWorkspace: async () => {
        addCalls += 1;
        return { workspaceId: 'ws-session-new', path: '/tmp/session-new', title: 'Session Repo', existed: false };
      },
    });
    assert.equal(addCalls, 1);
    assert.equal(addRes.status, 'added');
    assert.equal(useWorkbench.getState().sessionModeWorkspaceId, 'ws-session-new');
    assert.equal(useWorkbench.getState().phytoryWorkspaceId, 'ws-bound-keep');
    assert.equal(resolveCanvasWorkspaceBinding('proj-keep-binding', [], []).workspaceId, 'ws-bound-keep');
    resetWorkbenchStore();
  });

  // Verify SessionHeaderIdentity delegates onCreate to openSessionWorkspaceCreatePrompt
  const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const sessionHeaderSrc = readFileSync(resolve(srcDir, 'session/SessionHeaderIdentity.tsx'), 'utf8');
  assert.match(sessionHeaderSrc, /onCreate=\{\(\)\s*=>\s*\{\s*void openSessionWorkspaceCreatePrompt\(\);/);
  assert.match(sessionHeaderSrc, /preserveActiveCanvasBinding:\s*true/);

  // 2. Verify bound SessionHeaderIdentity displays workspace title directly without redundant prefix and localizes default-workspace
  const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const workspaces = [
    { workspaceId: 'ws-salt', title: 'Salt Tolerance Cohort', sessionIds: [] },
    { workspaceId: 'ws-default', title: 'default-workspace', sessionIds: [] },
  ];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        researchMaterials: {
          listWorkspaces: () => workspaces,
          getWorkspacesState: () => ({ phase: 'ready', items: workspaces, defaultWorkspaceId: 'ws-default' }),
          subscribeWorkspaces: () => () => {},
        },
      },
    },
  });
  try {
    clearDomainExtensions();
    for (const [locale, expectedAria] of [
      ['zh', /aria-label="工作区：Salt Tolerance Cohort，切换工作区"/],
      ['en', /aria-label="Workspace: Salt Tolerance Cohort — switch workspace"/],
    ] as const) {
      resetWorkbenchStore();
      const patch = { sidebarCollapsed: true, sessionModeWorkspaceId: 'ws-salt', locale, readOnly: false };
      useWorkbench.setState(patch);
      const init = useWorkbench.getInitialState() as unknown as Record<string, unknown>;
      const prev: Record<string, unknown> = {};
      for (const k of Object.keys(patch)) prev[k] = init[k];
      Object.assign(init, patch);
      let html = '';
      try {
        html = await renderTsxToStaticMarkup(React.createElement(SessionHeaderIdentity));
      } finally {
        Object.assign(init, prev);
        resetWorkbenchStore();
      }
      const labelMatch = html.match(/<span class="wb-workspace-chip-label">([^<]+)<\/span>/);
      assert.equal(labelMatch?.[1], 'Salt Tolerance Cohort', `${locale}: visible chip label must omit redundant Workspace prefix`);
      assert.match(html, expectedAria);
    }

    // default-workspace localization in zh & en
    for (const [locale, expectedTitle] of [
      ['zh', '默认工作区'],
      ['en', 'Default Workspace'],
    ] as const) {
      resetWorkbenchStore();
      const patch = { sidebarCollapsed: true, sessionModeWorkspaceId: 'ws-default', locale, readOnly: false };
      useWorkbench.setState(patch);
      const init = useWorkbench.getInitialState() as unknown as Record<string, unknown>;
      const prev: Record<string, unknown> = {};
      for (const k of Object.keys(patch)) prev[k] = init[k];
      Object.assign(init, patch);
      let html = '';
      try {
        html = await renderTsxToStaticMarkup(React.createElement(SessionHeaderIdentity));
      } finally {
        Object.assign(init, prev);
        resetWorkbenchStore();
      }
      const labelMatch = html.match(/<span class="wb-workspace-chip-label">([^<]+)<\/span>/);
      assert.equal(labelMatch?.[1], expectedTitle);
    }
  } finally {
    if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('ExecutionChannelPicker focus helper prioritizes search input, then active model, then first enabled option', async () => {
  const { focusExecutionChannelPopoverOnOpen } = await import('../canvas/ExecutionChannelPicker.tsx');

  const makeTarget = (id: string) => {
    const calls: Array<{ preventScroll?: boolean } | undefined> = [];
    return {
      id,
      calls,
      focus(opts?: { preventScroll?: boolean }) {
        calls.push(opts);
      },
    };
  };

  const searchInput = makeTarget('search');
  const activeModel = makeTarget('active-model');
  const firstModel = makeTarget('first-model');
  const effortPill = makeTarget('effort');

  // 1. Search input shown -> focuses search input
  const withSearch = focusExecutionChannelPopoverOnOpen({
    querySelector: (sel) => (sel.includes('data-channel-model-search') ? searchInput : activeModel),
  });
  assert.equal(withSearch, searchInput);
  assert.deepEqual(searchInput.calls, [{ preventScroll: true }]);

  // 2. Search input absent -> focuses active model option
  const withActiveModel = focusExecutionChannelPopoverOnOpen({
    querySelector: (sel) => {
      if (sel.includes('data-channel-model-search')) return null;
      if (sel.includes('.wb-channel-model-item[aria-pressed="true"]')) return activeModel;
      return firstModel;
    },
  });
  assert.equal(withActiveModel, activeModel);
  assert.deepEqual(activeModel.calls, [{ preventScroll: true }]);

  // 3. No active model -> focuses first enabled model
  const withFirstModel = focusExecutionChannelPopoverOnOpen({
    querySelector: (sel) => (sel === '.wb-channel-model-item:not([disabled])' ? firstModel : null),
  });
  assert.equal(withFirstModel, firstModel);

  // 4. Only effort pills -> focuses effort pill
  const withEffortOnly = focusExecutionChannelPopoverOnOpen({
    querySelector: (sel) => (sel === '.wb-channel-effort-pill:not([disabled])' ? effortPill : null),
  });
  assert.equal(withEffortOnly, effortPill);
});

test('TopBar popover deduplication: shared folder icon, single popover-menu helper, and complete focus lifecycles', async () => {
  const { readFileSync } = await import('node:fs');
  const { dirname, resolve } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

  const bindingChipSrc = readFileSync(resolve(srcDir, 'canvas/WorkspaceBindingChip.tsx'), 'utf8');
  const sessionHeaderSrc = readFileSync(resolve(srcDir, 'session/SessionHeaderIdentity.tsx'), 'utf8');
  const workspacePopoverSrc = readFileSync(resolve(srcDir, 'components/WorkspaceListPopover.tsx'), 'utf8');
  const toolbarSrc = readFileSync(resolve(srcDir, 'canvas/CanvasToolbar.tsx'), 'utf8');
  const titlePillSrc = readFileSync(resolve(srcDir, 'canvas/CanvasTitlePill.tsx'), 'utf8');
  const iconsSrc = readFileSync(resolve(srcDir, 'canvas/icons.tsx'), 'utf8');

  // Shared folder icon in icons.tsx and zero repeated raw folder SVG paths in chips/popovers
  assert.match(iconsSrc, /folder:\s*\['M2\.25 4\.25/);
  for (const [label, src] of [
    ['WorkspaceBindingChip', bindingChipSrc],
    ['SessionHeaderIdentity', sessionHeaderSrc],
    ['WorkspaceListPopover', workspacePopoverSrc],
  ] as const) {
    assert.doesNotMatch(src, /M2\.25 4\.25/, `${label} must use <Icon name="folder" /> instead of repeating raw folder path`);
    assert.match(src, /name="folder"/, `${label} must render shared folder Icon`);
  }

  // No redundant anchorCoords / portalTarget state in WorkspaceBindingChip or SessionHeaderIdentity
  assert.doesNotMatch(bindingChipSrc, /\banchorCoords\b|\bportalTarget\b/);
  assert.doesNotMatch(sessionHeaderSrc, /\banchorCoords\b|\bportalTarget\b/);

  // CanvasToolbar focus lifecycle: RestoreHidden restores focus to moreTriggerRef; retired workspace tools are gone (ADR-0039 / #303)
  const restoreBody = toolbarSrc.match(/const handleRestoreHidden = \(\) => \{([\s\S]*?)\n  \};/)?.[1] ?? '';
  assert.match(restoreBody, /closeMoreAndFocusTrigger\(\)/);
  assert.doesNotMatch(toolbarSrc, /handleOpenRetro|handleOpenWizard|handleOpenTriage/);

  // CanvasTitlePill focuses first enabled menuitem consistently on open (not gated by event.detail === 0)
  assert.doesNotMatch(titlePillSrc, /focusMenuOnOpenRef/);
  assert.match(titlePillSrc, /focusPopoverItemOnOpen\(menuRef\.current\)/);

  // Ticket #319: CanvasTitlePill keeps single-click inline rename as the sole header rename trigger (no duplicate menuitem or double-click handler)
  assert.doesNotMatch(titlePillSrc, /data-canvas-title-action="rename"/);
  assert.doesNotMatch(titlePillSrc, /onDoubleClick=\{startEdit\}/);
});
