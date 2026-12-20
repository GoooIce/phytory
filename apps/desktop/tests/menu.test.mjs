import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_DESKTOP_MENU_STATE } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  buildDesktopContextMenuTemplate,
  buildDesktopMenuTemplate,
  buildDesktopTrayMenuTemplate,
  formatDesktopTrayPresentation,
  getDesktopMenuCopy,
  resolveDesktopMenuEnablement,
} from '../src/menu.mjs';

function flattenMenuItems(items) {
  const out = [];
  for (const item of items ?? []) {
    out.push(item);
    if (Array.isArray(item.submenu)) {
      out.push(...flattenMenuItems(item.submenu));
    }
  }
  return out;
}

function findItemById(template, id) {
  return flattenMenuItems(template).find((item) => item.id === id) ?? null;
}

test('builds 6-column macOS and 5-column Windows/Linux bilingual menu bar structure (ADR-0031)', () => {
  const macZh = buildDesktopMenuTemplate({ platform: 'darwin', locale: 'zh', surface: 'app' });
  assert.deepEqual(
    macZh.map((col) => col.label),
    ['Phytory', '文件', '编辑', '视图', '窗口', '帮助'],
  );
  assert.ok(macZh[0].submenu.some((item) => item.id === 'about'));
  assert.ok(macZh[0].submenu.some((item) => item.id === 'open-settings' && item.accelerator === 'CommandOrControl+,'));
  assert.ok(macZh[0].submenu.some((item) => item.role === 'services'));
  assert.ok(macZh[0].submenu.some((item) => item.id === 'quit' && item.accelerator === 'CommandOrControl+Q'));
  assert.equal(macZh[1].submenu.some((item) => item.id === 'open-settings'), false);
  assert.equal(macZh[1].submenu.some((item) => item.id === 'quit'), false);
  assert.equal(macZh[5].submenu.some((item) => item.id === 'about'), false);

  const macEn = buildDesktopMenuTemplate({ platform: 'darwin', locale: 'en', surface: 'app' });
  assert.deepEqual(
    macEn.map((col) => col.label),
    ['Phytory', 'File', 'Edit', 'View', 'Window', 'Help'],
  );

  for (const platform of ['win32', 'linux']) {
    const zh = buildDesktopMenuTemplate({ platform, locale: 'zh', surface: 'app' });
    assert.deepEqual(
      zh.map((col) => col.label),
      ['文件', '编辑', '视图', '窗口', '帮助'],
    );
    assert.notEqual(zh[0].submenu[0]?.type, 'separator');
    assert.equal(zh[0].submenu[0]?.id, 'new-canvas');
    assert.ok(zh[0].submenu.some((item) => item.id === 'open-settings' && item.accelerator === 'CommandOrControl+,'));
    assert.equal(zh[0].submenu.at(-1)?.id, 'quit');
    assert.equal(zh[3].submenu.some((item) => item.role === 'close'), false, `${platform}: Window menu must not duplicate File -> Close Window`);
    assert.equal(zh[3].submenu.some((item) => item.id === 'close-window'), false);
    assert.equal(zh[4].submenu.at(-1)?.id, 'about');

    const en = buildDesktopMenuTemplate({ platform, locale: 'en', surface: 'app' });
    assert.deepEqual(
      en.map((col) => col.label),
      ['File', 'Edit', 'View', 'Window', 'Help'],
    );
    assert.equal(en[0].submenu[0]?.label, 'New Canvas');
    assert.equal(en[3].submenu.some((item) => item.role === 'close'), false, `${platform}: Window menu must not duplicate File -> Close Window`);
    assert.equal(en[4].submenu.at(-1)?.label, 'About Phytory');
  }
});

test('Edit menu provides custom undo/redo + quick-search, keeps native clipboard roles, and never intercepts Delete/Backspace', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const locale of ['zh', 'en']) {
      const template = buildDesktopMenuTemplate({ platform, locale, surface: 'app' });
      const all = flattenMenuItems(template);
      const editCol = template.find((col) => col.label === (locale === 'zh' ? '编辑' : 'Edit'));
      assert.ok(editCol);

      const undoItem = findItemById(template, 'undo');
      const redoItem = findItemById(template, 'redo');
      const quickSearchItem = findItemById(template, 'quick-search');
      assert.ok(undoItem);
      assert.ok(redoItem);
      assert.ok(quickSearchItem);
      assert.equal(undoItem.role, undefined, 'undo must never use Electron native role');
      assert.equal(redoItem.role, undefined, 'redo must never use Electron native role');
      assert.equal(undoItem.label, locale === 'zh' ? '撤销' : 'Undo');
      assert.equal(redoItem.label, locale === 'zh' ? '重做' : 'Redo');
      assert.equal(quickSearchItem.label, locale === 'zh' ? '快速搜索…' : 'Quick Search…');
      assert.equal(undoItem.accelerator, 'CommandOrControl+Z');
      assert.equal(redoItem.accelerator, platform === 'darwin' ? 'Shift+CommandOrControl+Z' : 'Control+Y');
      assert.equal(quickSearchItem.accelerator, 'CommandOrControl+K');
      assert.equal(undoItem.enabled, true);
      assert.equal(redoItem.enabled, true);
      assert.equal(quickSearchItem.enabled, true);

      assert.deepEqual(
        editCol.submenu.filter((item) => item.role).map((item) => item.role),
        ['cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll'],
      );
      assert.deepEqual(
        editCol.submenu.map((item) => item.id ?? item.role ?? item.type),
        [
          'undo',
          'redo',
          'separator',
          'cut',
          'copy',
          'paste',
          'pasteAndMatchStyle',
          'selectAll',
          'separator',
          'quick-search',
        ],
      );
      assert.equal(all.some((item) => item.role === 'undo' || item.role === 'redo' || item.role === 'delete'), false);
      assert.equal(
        all.some((item) => typeof item.accelerator === 'string' && /\b(delete|backspace)\b/i.test(item.accelerator)),
        false,
      );
      // No bare F accelerator and no Cmd/Ctrl+\ (collides with dsh pane.split)
      assert.equal(
        all.some((item) => typeof item.accelerator === 'string' && item.accelerator.toLowerCase() === 'f'),
        false,
      );
      assert.equal(
        all.some((item) => typeof item.accelerator === 'string' && /\\|backslash/i.test(item.accelerator)),
        false,
      );
    }
  }

  // Undo, redo, and quick-search stay enabled across all app routes even when readOnly/empty history
  for (const menuState of [
    { ...DEFAULT_DESKTOP_MENU_STATE, route: 'canvas', readOnly: true, hasActiveCanvas: false, canWriteCanvas: false },
    { ...DEFAULT_DESKTOP_MENU_STATE, route: 'session' },
    { ...DEFAULT_DESKTOP_MENU_STATE, route: 'aux' },
  ]) {
    const template = buildDesktopMenuTemplate({ platform: 'darwin', locale: 'zh', surface: 'app', menuState });
    assert.equal(findItemById(template, 'undo').enabled, true);
    assert.equal(findItemById(template, 'redo').enabled, true);
    assert.equal(findItemById(template, 'quick-search').enabled, true);
  }
});

test('View menu uses explicit interface zoom labels and radio checkmarks for Canvas/Session Mode', () => {
  const canvasZh = buildDesktopMenuTemplate({
    platform: 'darwin',
    locale: 'zh',
    surface: 'app',
    menuState: { ...DEFAULT_DESKTOP_MENU_STATE, locale: 'zh', route: 'canvas' },
  });
  const canvasItem = findItemById(canvasZh, 'switch-canvas-mode');
  const sessionItem = findItemById(canvasZh, 'switch-session-mode');
  assert.equal(canvasItem.type, 'radio');
  assert.equal(canvasItem.checked, true);
  assert.equal(canvasItem.accelerator, 'CommandOrControl+1');
  assert.equal(sessionItem.type, 'radio');
  assert.equal(sessionItem.checked, false);
  assert.equal(sessionItem.accelerator, 'CommandOrControl+2');

  const viewCol = canvasZh.find((col) => col.label === '视图');
  const zoomIn = viewCol.submenu.find((item) => item.role === 'zoomIn');
  const zoomOut = viewCol.submenu.find((item) => item.role === 'zoomOut');
  const resetZoom = viewCol.submenu.find((item) => item.role === 'resetZoom');
  const fullscreen = viewCol.submenu.find((item) => item.role === 'togglefullscreen');
  assert.equal(zoomIn?.label, '界面放大');
  assert.equal(zoomIn?.accelerator, 'CommandOrControl+=');
  assert.equal(zoomOut?.label, '界面缩小');
  assert.equal(zoomOut?.accelerator, 'CommandOrControl+-');
  assert.equal(resetZoom?.label, '重置界面缩放');
  assert.equal(resetZoom?.accelerator, 'CommandOrControl+0');
  assert.equal(fullscreen?.label, '切换全屏');

  const sessionEn = buildDesktopMenuTemplate({
    platform: 'win32',
    locale: 'en',
    surface: 'app',
    menuState: { ...DEFAULT_DESKTOP_MENU_STATE, locale: 'en', route: 'session' },
  });
  assert.equal(findItemById(sessionEn, 'switch-canvas-mode').checked, false);
  assert.equal(findItemById(sessionEn, 'switch-session-mode').checked, true);
  const viewEn = sessionEn.find((col) => col.label === 'View');
  assert.equal(viewEn.submenu.find((item) => item.role === 'zoomIn')?.label, 'Zoom In Interface');
  assert.equal(viewEn.submenu.find((item) => item.role === 'zoomOut')?.label, 'Zoom Out Interface');
  assert.equal(viewEn.submenu.find((item) => item.role === 'resetZoom')?.label, 'Reset Interface Zoom');

  const auxView = buildDesktopMenuTemplate({
    platform: 'darwin',
    locale: 'zh',
    surface: 'app',
    menuState: { ...DEFAULT_DESKTOP_MENU_STATE, route: 'aux' },
  });
  assert.equal(findItemById(auxView, 'switch-canvas-mode').checked, false);
  assert.equal(findItemById(auxView, 'switch-session-mode').checked, false);
});

test('View menu wires Toggle Left Sidebar (Cmd/Ctrl+B) and Fit View (no bare F), and omits retired toggle-presentation (ADR-0039)', () => {
  for (const locale of ['zh', 'en']) {
    const canvasIdle = buildDesktopMenuTemplate({
      platform: 'darwin',
      locale,
      surface: 'app',
      menuState: { ...DEFAULT_DESKTOP_MENU_STATE, locale, route: 'canvas' },
    });
    const toggleSidebar = findItemById(canvasIdle, 'toggle-sidebar');
    const fitView = findItemById(canvasIdle, 'fit-canvas-view');
    assert.equal(toggleSidebar.label, locale === 'zh' ? '切换左侧边栏' : 'Toggle Left Sidebar');
    assert.equal(toggleSidebar.accelerator, 'CommandOrControl+B');
    assert.equal(toggleSidebar.enabled, true);

    assert.equal(fitView.label, locale === 'zh' ? '适应视图' : 'Fit View');
    assert.equal(fitView.accelerator, undefined);
    assert.equal(fitView.enabled, true);
    assert.equal(findItemById(canvasIdle, 'toggle-presentation'), null);

    const sessionTemplate = buildDesktopMenuTemplate({
      platform: 'linux',
      locale,
      surface: 'app',
      menuState: { ...DEFAULT_DESKTOP_MENU_STATE, locale, route: 'session' },
    });
    assert.equal(findItemById(sessionTemplate, 'toggle-sidebar').enabled, true);
    assert.equal(findItemById(sessionTemplate, 'fit-canvas-view').enabled, false);
    assert.equal(findItemById(sessionTemplate, 'toggle-presentation'), null);

    const auxTemplate = buildDesktopMenuTemplate({
      platform: 'darwin',
      locale,
      surface: 'app',
      menuState: { ...DEFAULT_DESKTOP_MENU_STATE, locale, route: 'aux' },
    });
    assert.equal(findItemById(auxTemplate, 'toggle-sidebar').enabled, true);
    assert.equal(findItemById(auxTemplate, 'fit-canvas-view').enabled, false);
    assert.equal(findItemById(auxTemplate, 'toggle-presentation'), null);
  }
});

test('Help menu consolidates Troubleshooting, enforces dev-only reload accelerator, and keeps manual GitHub Releases without Check for Updates', () => {
  for (const isPackaged of [false, true]) {
    for (const locale of ['zh', 'en']) {
      const template = buildDesktopMenuTemplate({
        platform: 'darwin',
        locale,
        isPackaged,
        surface: 'app',
      });
      const all = flattenMenuItems(template);
      assert.equal(
        all.some((item) => typeof item.label === 'string' && /检查更新|check for updates/i.test(item.label)),
        false,
        'must never include a Check for Updates item (ADR-0007)',
      );

      const helpCol = template.find((col) => col.label === (locale === 'zh' ? '帮助' : 'Help'));
      assert.ok(helpCol);
      assert.notEqual(helpCol.submenu[0]?.type, 'separator');
      assert.equal(findItemById(template, 'open-guided-tutorial'), null);

      const releases = findItemById(template, 'open-releases');
      assert.ok(releases);
      assert.match(releases.label, /GitHub Releases/);

      const troubleshooting = findItemById(template, 'troubleshooting');
      assert.ok(troubleshooting && Array.isArray(troubleshooting.submenu));
      const tsIds = troubleshooting.submenu.filter((item) => item.id).map((item) => item.id);
      assert.deepEqual(tsIds, [
        'open-data-dir',
        'open-logs-dir',
        'reload-window',
        'toggle-devtools',
        'restart-engine',
      ]);
      assert.equal(findItemById(template, 'open-backups-dir'), null);
      assert.equal(findItemById(template, 'restart-safe-mode'), null);

      const reload = findItemById(template, 'reload-window');
      assert.equal(reload.role, undefined, 'must not use role: reload which forces CmdOrCtrl+R in packaged builds');
      if (isPackaged) {
        assert.equal(reload.accelerator, undefined);
      } else {
        assert.equal(reload.accelerator, 'CommandOrControl+R');
      }
    }
  }
});

test('View menu hides perception commands and extra separator when all capabilities are off, and shows them when any capability is enabled', () => {
  for (const locale of ['zh', 'en']) {
    const idleTemplate = buildDesktopMenuTemplate({
      platform: 'darwin',
      locale,
      surface: 'app',
      capabilitiesState: {
        voiceListeningEnabled: false,
        timelineMemoryEnabled: false,
        cuaEnabled: false,
      },
    });
    const idleView = idleTemplate.find((col) => col.label === (locale === 'zh' ? '视图' : 'View'));
    assert.equal(findItemById(idleTemplate, 'toggle-voice-listening'), null);
    assert.equal(findItemById(idleTemplate, 'start-screen-ink'), null);
    assert.equal(findItemById(idleTemplate, 'pause-all-perception'), null);
    // Ensure no consecutive separators left behind
    for (let i = 1; i < idleView.submenu.length; i += 1) {
      assert.equal(
        idleView.submenu[i - 1].type === 'separator' && idleView.submenu[i].type === 'separator',
        false,
        `consecutive separator in ${locale} View menu at index ${i}`,
      );
    }

    for (const activeCaps of [
      { voiceListeningEnabled: true, timelineMemoryEnabled: false, cuaEnabled: false },
      { voiceListeningEnabled: false, timelineMemoryEnabled: true, cuaEnabled: false },
      { voiceListeningEnabled: false, timelineMemoryEnabled: false, cuaEnabled: true },
    ]) {
      const enabledTemplate = buildDesktopMenuTemplate({
        platform: 'darwin',
        locale,
        surface: 'app',
        capabilitiesState: activeCaps,
      });
      assert.ok(findItemById(enabledTemplate, 'toggle-voice-listening'));
      assert.ok(findItemById(enabledTemplate, 'start-screen-ink'));
      assert.ok(findItemById(enabledTemplate, 'pause-all-perception'));
    }
  }
});

test('shell surface disables every workbench item while keeping Quit, About, Window, Releases, and Troubleshooting enabled', () => {
  const idleShell = buildDesktopMenuTemplate({
    platform: 'darwin',
    locale: 'zh',
    surface: 'shell',
    menuState: { ...DEFAULT_DESKTOP_MENU_STATE, route: 'canvas', hasActiveCanvas: true, canWriteCanvas: true },
  });
  assert.equal(findItemById(idleShell, 'toggle-voice-listening'), null);
  assert.equal(findItemById(idleShell, 'start-screen-ink'), null);
  assert.equal(findItemById(idleShell, 'pause-all-perception'), null);

  const template = buildDesktopMenuTemplate({
    platform: 'darwin',
    locale: 'zh',
    surface: 'shell',
    menuState: { ...DEFAULT_DESKTOP_MENU_STATE, route: 'canvas', hasActiveCanvas: true, canWriteCanvas: true },
    capabilitiesState: { voiceListeningEnabled: true, timelineMemoryEnabled: false, cuaEnabled: false },
  });

  for (const wbId of [
    'new-canvas',
    'new-session',
    'import-reference-sources',
    'export-canvas',
    'export-canvas-json',
    'export-canvas-html',
    'open-settings',
    'undo',
    'redo',
    'quick-search',
    'toggle-sidebar',
    'switch-canvas-mode',
    'switch-session-mode',
    'fit-canvas-view',
    'toggle-voice-listening',
    'start-screen-ink',
    'pause-all-perception',
  ]) {
    const item = findItemById(template, wbId);
    assert.ok(item, `expected menu item ${wbId}`);
    assert.equal(item.enabled, false, `expected ${wbId} disabled on shell surface`);
  }
  assert.equal(findItemById(template, 'switch-canvas-mode').checked, false);
  assert.equal(findItemById(template, 'switch-session-mode').checked, false);
  assert.equal(findItemById(template, 'toggle-presentation'), null);

  for (const shellSafeId of [
    'about',
    'quit',
    'close-window',
    'open-releases',
    'open-data-dir',
    'open-logs-dir',
    'reload-window',
    'restart-engine',
  ]) {
    const item = findItemById(template, shellSafeId);
    assert.ok(item, `expected shell-safe item ${shellSafeId}`);
    assert.notEqual(item.enabled, false, `expected ${shellSafeId} enabled on shell surface`);
  }
});

test('enforces readOnly snapshot enablement rules across menu items', () => {
  const readOnlyState = {
    ...DEFAULT_DESKTOP_MENU_STATE,
    route: 'canvas',
    readOnly: true,
    hasActiveCanvas: true,
    canWriteCanvas: false,
  };
  const roEnablement = resolveDesktopMenuEnablement({ surface: 'app', menuState: readOnlyState });
  assert.equal(roEnablement.effectiveReadOnly, true);
  assert.equal(roEnablement.commands['new-canvas'], false);
  assert.equal(roEnablement.commands['new-session'], false);
  assert.equal(roEnablement.commands['switch-session-mode'], false);
  assert.equal(roEnablement.commands['open-settings'], false);
  assert.equal(roEnablement.commands['import-reference-sources'], false);
  assert.equal(roEnablement.commands['switch-canvas-mode'], true);
  assert.equal(roEnablement.commands['export-canvas-json'], true);
  assert.equal(roEnablement.commands['export-canvas-html'], true);

  const roTemplate = buildDesktopMenuTemplate({ platform: 'darwin', locale: 'zh', surface: 'app', menuState: readOnlyState });
  assert.equal(findItemById(roTemplate, 'new-canvas').enabled, false);
  assert.equal(findItemById(roTemplate, 'new-session').enabled, false);
  assert.equal(findItemById(roTemplate, 'import-reference-sources').enabled, false);
  assert.equal(findItemById(roTemplate, 'export-canvas').enabled, true);
  assert.equal(findItemById(roTemplate, 'export-canvas-json').enabled, true);
  assert.equal(findItemById(roTemplate, 'export-canvas-html').enabled, true);
  assert.equal(findItemById(roTemplate, 'switch-session-mode').enabled, false);
  assert.equal(findItemById(roTemplate, 'open-settings').enabled, false);
  assert.equal(findItemById(roTemplate, 'switch-canvas-mode').enabled, true);
});

test('menu clicks invoke expected command IDs and desktop shell callbacks', () => {
  const calls = [];
  const template = buildDesktopMenuTemplate({
    platform: 'darwin',
    locale: 'zh',
    surface: 'app',
    capabilitiesState: { voiceListeningEnabled: true, timelineMemoryEnabled: false, cuaEnabled: false },
    onCommand: (id) => calls.push(['command', id]),
    onAbout: () => calls.push(['about']),
    onOpenReleases: () => calls.push(['releases']),
    onOpenDataDir: () => calls.push(['data-dir']),
    onOpenLogsDir: () => calls.push(['logs-dir']),
    onReload: () => calls.push(['reload']),
    onRestartEngine: () => calls.push(['restart']),
    onCloseWindow: () => calls.push(['close-window']),
    onQuit: () => calls.push(['quit']),
  });

  for (const id of [
    'new-canvas',
    'new-session',
    'import-reference-sources',
    'export-canvas-json',
    'export-canvas-html',
    'open-settings',
    'undo',
    'redo',
    'quick-search',
    'toggle-sidebar',
    'switch-canvas-mode',
    'switch-session-mode',
    'fit-canvas-view',
    'toggle-voice-listening',
    'start-screen-ink',
    'pause-all-perception',
    'about',
    'open-releases',
    'open-data-dir',
    'open-logs-dir',
    'reload-window',
    'restart-engine',
    'close-window',
    'quit',
  ]) {
    const item = findItemById(template, id);
    assert.ok(item && typeof item.click === 'function', `expected clickable item ${id}`);
    item.click();
  }

  assert.deepEqual(calls, [
    ['command', 'new-canvas'],
    ['command', 'new-session'],
    ['command', 'import-reference-sources'],
    ['command', 'export-canvas-json'],
    ['command', 'export-canvas-html'],
    ['command', 'open-settings'],
    ['command', 'undo'],
    ['command', 'redo'],
    ['command', 'quick-search'],
    ['command', 'toggle-sidebar'],
    ['command', 'switch-canvas-mode'],
    ['command', 'switch-session-mode'],
    ['command', 'fit-canvas-view'],
    ['command', 'toggle-voice-listening'],
    ['command', 'start-screen-ink'],
    ['command', 'pause-all-perception'],
    ['about'],
    ['releases'],
    ['data-dir'],
    ['logs-dir'],
    ['reload'],
    ['restart'],
    ['close-window'],
    ['quit'],
  ]);

  assert.equal(getDesktopMenuCopy('en').fileMenu, 'File');
  assert.equal(getDesktopMenuCopy('zh').fileMenu, '文件');
});

test('File menu wires import-reference-sources (Cmd/Ctrl+I) and export-canvas submenu across platforms, locales, and route/capability gates', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    for (const locale of ['zh', 'en']) {
      const writableCanvas = buildDesktopMenuTemplate({
        platform,
        locale,
        surface: 'app',
        menuState: {
          ...DEFAULT_DESKTOP_MENU_STATE,
          locale,
          route: 'canvas',
          hasActiveCanvas: true,
          canWriteCanvas: true,
        },
      });
      const fileCol = writableCanvas.find((col) => col.label === (locale === 'zh' ? '文件' : 'File'));
      assert.ok(fileCol);
      const topIds = fileCol.submenu.filter((item) => item.id).map((item) => item.id);
      assert.deepEqual(
        topIds,
        platform === 'darwin'
          ? ['new-canvas', 'new-session', 'import-reference-sources', 'export-canvas', 'close-window']
          : ['new-canvas', 'new-session', 'import-reference-sources', 'export-canvas', 'open-settings', 'close-window', 'quit'],
      );

      const importRef = findItemById(writableCanvas, 'import-reference-sources');
      assert.equal(importRef.label, locale === 'zh' ? '导入引用资料…' : 'Import Reference Sources…');
      assert.equal(importRef.accelerator, 'CommandOrControl+I');
      assert.equal(importRef.enabled, true);

      const exportSub = findItemById(writableCanvas, 'export-canvas');
      assert.equal(exportSub.label, locale === 'zh' ? '导出画布' : 'Export Canvas');
      assert.equal(exportSub.enabled, true);
      assert.deepEqual(
        exportSub.submenu.map((item) => ({ id: item.id, label: item.label, enabled: item.enabled })),
        [
          {
            id: 'export-canvas-json',
            label: locale === 'zh' ? '导出画布 JSON…' : 'Export Canvas JSON…',
            enabled: true,
          },
          {
            id: 'export-canvas-html',
            label: locale === 'zh' ? '导出画布 HTML…' : 'Export Canvas HTML…',
            enabled: true,
          },
        ],
      );
    }
  }

  // Non-canvas routes with active canvas: import-reference-sources disabled, export enabled
  for (const route of ['session', 'aux']) {
    const template = buildDesktopMenuTemplate({
      platform: 'darwin',
      locale: 'zh',
      surface: 'app',
      menuState: {
        ...DEFAULT_DESKTOP_MENU_STATE,
        route,
        hasActiveCanvas: true,
        canWriteCanvas: true,
      },
    });
    assert.equal(findItemById(template, 'import-reference-sources').enabled, false, `expected import-reference-sources disabled on ${route}`);
    assert.equal(findItemById(template, 'export-canvas').enabled, true, `expected export-canvas enabled on ${route}`);
    assert.equal(findItemById(template, 'export-canvas-json').enabled, true, `expected export-canvas-json enabled on ${route}`);
    assert.equal(findItemById(template, 'export-canvas-html').enabled, true, `expected export-canvas-html enabled on ${route}`);
  }

  // Defense-in-depth: stale canWriteCanvas=true alongside readOnly still disables import-reference-sources
  const roRes = resolveDesktopMenuEnablement({
    surface: 'app',
    menuState: {
      ...DEFAULT_DESKTOP_MENU_STATE,
      route: 'canvas',
      canWriteCanvas: true,
      readOnly: true,
    },
  });
  assert.equal(roRes.commands['import-reference-sources'], false);

  // No active canvas (e.g. projectRecovery / unloaded): export submenu and items disabled
  const noCanvasTemplate = buildDesktopMenuTemplate({
    platform: 'win32',
    locale: 'en',
    surface: 'app',
    menuState: {
      ...DEFAULT_DESKTOP_MENU_STATE,
      route: 'canvas',
      hasActiveCanvas: false,
      canWriteCanvas: false,
    },
  });
  assert.equal(findItemById(noCanvasTemplate, 'import-reference-sources').enabled, false);
  assert.equal(findItemById(noCanvasTemplate, 'export-canvas').enabled, false);
  assert.equal(findItemById(noCanvasTemplate, 'export-canvas-json').enabled, false);
  assert.equal(findItemById(noCanvasTemplate, 'export-canvas-html').enabled, false);
});

test('buildDesktopTrayMenuTemplate builds localized perception status, commands, and workbench groups with shell and readOnly fail-closed enablement (ADR-0031 / ADR-0040)', () => {
  const calls = [];
  const zhApp = buildDesktopTrayMenuTemplate({
    locale: 'zh',
    surface: 'app',
    menuState: { ...DEFAULT_DESKTOP_MENU_STATE, locale: 'zh', route: 'canvas' },
    capabilitiesState: {
      voiceListeningEnabled: false,
      timelineMemoryEnabled: false,
      cuaEnabled: false,
    },
    onShowWindow: () => calls.push(['show-main-window']),
    onCommand: (id) => calls.push(['command', id]),
    onRestartEngine: () => calls.push(['restart-engine']),
    onOpenLogsDir: () => calls.push(['open-logs-dir']),
    onQuit: () => calls.push(['quit']),
  });

  assert.deepEqual(
    zhApp.map((item) => (item.type === 'separator' ? '---' : `${item.id}:${item.label}`)),
    [
      'perception-status:状态：桌面感知与操控已关闭',
      'toggle-voice-listening:开始实时语音监听',
      'start-screen-ink:开始屏幕圈图',
      'pause-all-perception:暂停全部桌面感知与操控',
      '---',
      'show-main-window:显示主窗口',
      'new-canvas:新建画布',
      'new-session:新建会话',
      'switch-session-mode:切换至会话模式',
      'open-settings:设置…',
      '---',
      'restart-engine:重启后台引擎',
      'open-logs-dir:打开日志目录',
      '---',
      'quit:退出',
    ],
  );
  assert.equal(findItemById(zhApp, 'perception-status').enabled, false);
  for (const wbId of [
    'toggle-voice-listening',
    'start-screen-ink',
    'pause-all-perception',
    'new-canvas',
    'new-session',
    'switch-session-mode',
    'open-settings',
  ]) {
    assert.equal(findItemById(zhApp, wbId).enabled, true);
  }
  for (const item of zhApp) {
    if (item.type !== 'separator' && typeof item.click === 'function') item.click();
  }
  assert.deepEqual(calls, [
    ['command', 'toggle-voice-listening'],
    ['command', 'start-screen-ink'],
    ['command', 'pause-all-perception'],
    ['show-main-window'],
    ['command', 'new-canvas'],
    ['command', 'new-session'],
    ['command', 'switch-session-mode'],
    ['command', 'open-settings'],
    ['restart-engine'],
    ['open-logs-dir'],
    ['quit'],
  ]);

  const enActive = buildDesktopTrayMenuTemplate({
    locale: 'en',
    surface: 'app',
    menuState: { ...DEFAULT_DESKTOP_MENU_STATE, locale: 'en' },
    capabilitiesState: {
      voiceListeningEnabled: true,
      timelineMemoryEnabled: true,
      cuaEnabled: false,
    },
  });
  assert.deepEqual(
    enActive.map((item) => (item.type === 'separator' ? '---' : `${item.id}:${item.label}`)),
    [
      'perception-status:Status: Voice listening · Timeline recording',
      'toggle-voice-listening:Pause Live Voice Listening',
      'start-screen-ink:Start Screen Ink',
      'pause-all-perception:Pause All Perception & CUA',
      '---',
      'show-main-window:Show Main Window',
      'new-canvas:New Canvas',
      'new-session:New Session',
      'switch-session-mode:Switch to Session Mode',
      'open-settings:Settings…',
      '---',
      'restart-engine:Restart Backend Engine',
      'open-logs-dir:Open Logs Directory',
      '---',
      'quit:Quit',
    ],
  );

  // Native View menu switches voice toggle label dynamically in zh and en
  const activeViewZh = buildDesktopMenuTemplate({
    platform: 'darwin',
    locale: 'zh',
    surface: 'app',
    capabilitiesState: { voiceListeningEnabled: true, timelineMemoryEnabled: false, cuaEnabled: false },
  });
  assert.equal(findItemById(activeViewZh, 'toggle-voice-listening').label, '暂停实时语音监听');
  assert.equal(findItemById(activeViewZh, 'start-screen-ink').label, '开始屏幕圈图');
  assert.equal(findItemById(activeViewZh, 'pause-all-perception').label, '暂停全部桌面感知与操控');

  const shellTray = buildDesktopTrayMenuTemplate({
    locale: 'zh',
    surface: 'shell',
    menuState: { ...DEFAULT_DESKTOP_MENU_STATE, route: 'canvas' },
    capabilitiesState: { voiceListeningEnabled: true, timelineMemoryEnabled: true, cuaEnabled: true },
  });
  for (const wbId of [
    'toggle-voice-listening',
    'start-screen-ink',
    'pause-all-perception',
    'new-canvas',
    'new-session',
    'switch-session-mode',
    'open-settings',
  ]) {
    assert.equal(findItemById(shellTray, wbId).enabled, false);
  }
  for (const alwaysId of ['show-main-window', 'restart-engine', 'open-logs-dir', 'quit']) {
    assert.notEqual(findItemById(shellTray, alwaysId).enabled, false);
  }

  const readOnlyTray = buildDesktopTrayMenuTemplate({
    locale: 'zh',
    surface: 'app',
    menuState: { ...DEFAULT_DESKTOP_MENU_STATE, readOnly: true },
  });
  for (const wbId of [
    'toggle-voice-listening',
    'start-screen-ink',
    'pause-all-perception',
    'new-canvas',
    'new-session',
    'switch-session-mode',
    'open-settings',
  ]) {
    assert.equal(findItemById(readOnlyTray, wbId).enabled, false);
  }

  // Dual-platform tray presentation helper covers idle, timeline-only, voice, and CUA
  const macIdle = formatDesktopTrayPresentation({
    platform: 'darwin',
    locale: 'zh',
    capabilitiesState: { voiceListeningEnabled: false, timelineMemoryEnabled: false, cuaEnabled: false },
  });
  assert.equal(macIdle.title, '');
  assert.equal(macIdle.tooltip, '禾络（Phytory）');
  assert.equal(macIdle.hasActivePerception, false);

  const macTimelineOnly = formatDesktopTrayPresentation({
    platform: 'darwin',
    locale: 'zh',
    capabilitiesState: { voiceListeningEnabled: false, timelineMemoryEnabled: true, cuaEnabled: false },
  });
  assert.equal(macTimelineOnly.hasActivePerception, true);
  assert.match(macTimelineOnly.title, /记忆|REC/);
  assert.match(macTimelineOnly.tooltip, /时间轴记忆录制中/);
  assert.match(macTimelineOnly.statusLabel, /时间轴记忆录制中/);

  const winTimelineEn = formatDesktopTrayPresentation({
    platform: 'win32',
    locale: 'en',
    capabilitiesState: { voiceListeningEnabled: false, timelineMemoryEnabled: true, cuaEnabled: true },
  });
  assert.equal(winTimelineEn.title, '');
  assert.match(winTimelineEn.tooltip, /Timeline recording/);
  assert.match(winTimelineEn.tooltip, /CUA active/);

  // Explicit voiceListeningActive=false reflects actual live capture state rather than stale pref alone
  const prefOnCaptureOff = formatDesktopTrayPresentation({
    platform: 'darwin',
    locale: 'zh',
    capabilitiesState: {
      voiceListeningEnabled: true,
      voiceListeningActive: false,
      timelineMemoryEnabled: false,
      cuaEnabled: false,
    },
  });
  assert.equal(prefOnCaptureOff.hasActivePerception, false);
  assert.equal(prefOnCaptureOff.title, '');
  const menuPrefOnCaptureOff = buildDesktopMenuTemplate({
    platform: 'darwin',
    locale: 'zh',
    capabilitiesState: {
      voiceListeningEnabled: true,
      voiceListeningActive: false,
      timelineMemoryEnabled: false,
      cuaEnabled: false,
    },
  });
  const viewSub = menuPrefOnCaptureOff.find((m) => m.label === '视图').submenu;
  const toggleVoiceItem = viewSub.find((i) => i.id === 'toggle-voice-listening');
  assert.equal(toggleVoiceItem.label, '开始实时语音监听');
});

test('buildDesktopContextMenuTemplate stays silent on blank canvas/unselected cards and builds bilingual editable/selection menus with dev-only Inspect Element', () => {
  // Never emit any popup when neither editable nor non-empty selection (even in dev mode!)
  for (const isPackaged of [false, true]) {
    for (const locale of ['zh', 'en']) {
      for (const selectionText of ['', '   \n\t  ', undefined, null]) {
        assert.deepEqual(
          buildDesktopContextMenuTemplate({ isEditable: false, selectionText, isPackaged, locale }),
          [],
          `expected empty template for isPackaged=${isPackaged}, locale=${locale}, selection=${JSON.stringify(selectionText)}`,
        );
      }
    }
  }

  // Editable target (packaged): undo/redo, cut/copy/paste, selectAll; no Inspect Element
  const editablePkgZh = buildDesktopContextMenuTemplate({
    isEditable: true,
    selectionText: '',
    isPackaged: true,
    locale: 'zh',
  });
  assert.deepEqual(
    editablePkgZh.filter((item) => item.type !== 'separator').map((item) => `${item.role}:${item.label}`),
    ['undo:撤销', 'redo:重做', 'cut:剪切', 'copy:复制', 'paste:粘贴', 'selectAll:全选'],
  );
  assert.equal(editablePkgZh.some((item) => item.id === 'inspect-element'), false);

  // Editable target (dev): appends separator + Inspect Element
  let inspectClicks = 0;
  const editableDevEn = buildDesktopContextMenuTemplate({
    isEditable: true,
    selectionText: 'selected',
    isPackaged: false,
    locale: 'en',
    onInspectElement: () => { inspectClicks += 1; },
  });
  assert.deepEqual(
    editableDevEn.filter((item) => item.type !== 'separator').map((item) => `${item.role ?? item.id}:${item.label}`),
    [
      'undo:Undo',
      'redo:Redo',
      'cut:Cut',
      'copy:Copy',
      'paste:Paste',
      'selectAll:Select All',
      'inspect-element:Inspect Element',
    ],
  );
  assert.equal(editableDevEn.at(-2)?.type, 'separator');
  editableDevEn.at(-1).click();
  assert.equal(inspectClicks, 1);

  // Read-only non-empty selection (packaged): copy only
  const roPkgEn = buildDesktopContextMenuTemplate({
    isEditable: false,
    selectionText: '  evidence excerpt  ',
    isPackaged: true,
    locale: 'en',
  });
  assert.deepEqual(roPkgEn, [{ role: 'copy', label: 'Copy' }]);

  // Read-only non-empty selection (dev): copy + separator + Inspect Element
  const roDevZh = buildDesktopContextMenuTemplate({
    isEditable: false,
    selectionText: '引用段落',
    isPackaged: false,
    locale: 'zh',
    onInspectElement: () => { inspectClicks += 1; },
  });
  assert.equal(roDevZh.length, 3);
  assert.deepEqual(roDevZh[0], { role: 'copy', label: '复制' });
  assert.equal(roDevZh[1].type, 'separator');
  assert.equal(roDevZh[2].id, 'inspect-element');
  assert.equal(roDevZh[2].label, '检查元素');
  roDevZh[2].click();
  assert.equal(inspectClicks, 2);
});
