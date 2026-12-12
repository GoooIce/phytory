/**
 * Pure native Phytory desktop menu template builders (ADR-0031).
 *
 * All menu builders are side-effect-free functions of
 * `{ platform, locale, isPackaged, surface, menuState }` so macOS, Windows,
 * and Linux × `zh` / `en` × `app` / `shell` × `packaged` / `dev` matrices can
 * be unit-tested deterministically without Electron GUI state.
 */
import {
  DEFAULT_DESKTOP_MENU_STATE,
  DESKTOP_APP_DISPLAY_NAME_ZH,
  DESKTOP_APP_NAME,
  parseDesktopMenuState,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';

export const DESKTOP_RELEASES_URL = 'https://github.com/GoooIce/phytory/releases';

const MENU_COPY = Object.freeze({
  zh: Object.freeze({
    appMenu: DESKTOP_APP_NAME,
    about: `关于 ${DESKTOP_APP_DISPLAY_NAME_ZH}`,
    settings: '设置…',
    services: '系统服务',
    hide: `隐藏 ${DESKTOP_APP_NAME}`,
    hideOthers: '隐藏其他',
    unhide: '全部显示',
    quitApp: `退出 ${DESKTOP_APP_NAME}`,
    quit: '退出',
    fileMenu: '文件',
    newCanvas: '新建画布',
    newSession: '新建会话',
    importReferenceSources: '导入引用资料…',
    importDomainPack: '导入领域包 (.phytorypack)…',
    exportCanvas: '导出画布',
    exportCanvasJson: '导出画布 JSON…',
    exportCanvasHtml: '导出画布 HTML…',
    closeWindow: '关闭窗口',
    editMenu: '编辑',
    undo: '撤销',
    redo: '重做',
    cut: '剪切',
    copy: '复制',
    paste: '粘贴',
    pasteAndMatchStyle: '粘贴并匹配样式',
    selectAll: '全选',
    quickSearch: '快速搜索…',
    viewMenu: '视图',
    toggleSidebar: '切换左侧边栏',
    canvasMode: '画布模式',
    sessionMode: '会话模式',
    fitCanvasView: '适应视图',
    enterPresentationMode: '进入演示态',
    exitPresentationMode: '退出演示态',
    canvasReadOnlyPresentation: '画布只读展示',
    zoomIn: '界面放大',
    zoomOut: '界面缩小',
    resetZoom: '重置界面缩放',
    toggleFullScreen: '切换全屏',
    windowMenu: '窗口',
    minimize: '最小化',
    zoom: '缩放',
    front: '前置全部窗口',
    close: '关闭',
    helpMenu: '帮助',
    openGuidedTutorial: '打开教程导览画布',
    openReleases: '查看版本与手动下载 (GitHub Releases)…',
    troubleshooting: '故障排查',
    openDataDir: '打开数据目录',
    openLogsDir: '打开日志目录',
    openBackupsDir: '打开备份目录',
    reloadWindow: '重新加载界面',
    toggleDevTools: '切换开发者工具',
    restartEngine: '重启后台引擎',
    restartSafeMode: '以安全模式重启…',
    showMainWindow: '显示主窗口',
    switchToSessionMode: '切换至会话模式',
    inspectElement: '检查元素',
  }),
  en: Object.freeze({
    appMenu: DESKTOP_APP_NAME,
    about: `About ${DESKTOP_APP_NAME}`,
    settings: 'Settings…',
    services: 'Services',
    hide: `Hide ${DESKTOP_APP_NAME}`,
    hideOthers: 'Hide Others',
    unhide: 'Show All',
    quitApp: `Quit ${DESKTOP_APP_NAME}`,
    quit: 'Quit',
    fileMenu: 'File',
    newCanvas: 'New Canvas',
    newSession: 'New Session',
    importReferenceSources: 'Import Reference Sources…',
    importDomainPack: 'Import Domain Pack (.phytorypack)…',
    exportCanvas: 'Export Canvas',
    exportCanvasJson: 'Export Canvas JSON…',
    exportCanvasHtml: 'Export Canvas HTML…',
    closeWindow: 'Close Window',
    editMenu: 'Edit',
    undo: 'Undo',
    redo: 'Redo',
    cut: 'Cut',
    copy: 'Copy',
    paste: 'Paste',
    pasteAndMatchStyle: 'Paste and Match Style',
    selectAll: 'Select All',
    quickSearch: 'Quick Search…',
    viewMenu: 'View',
    toggleSidebar: 'Toggle Left Sidebar',
    canvasMode: 'Canvas Mode',
    sessionMode: 'Session Mode',
    fitCanvasView: 'Fit View',
    enterPresentationMode: 'Enter Presentation Mode',
    exitPresentationMode: 'Exit Presentation Mode',
    canvasReadOnlyPresentation: 'Canvas Read-Only Presentation',
    zoomIn: 'Zoom In Interface',
    zoomOut: 'Zoom Out Interface',
    resetZoom: 'Reset Interface Zoom',
    toggleFullScreen: 'Toggle Full Screen',
    windowMenu: 'Window',
    minimize: 'Minimize',
    zoom: 'Zoom',
    front: 'Bring All to Front',
    close: 'Close',
    helpMenu: 'Help',
    openGuidedTutorial: 'Open Guided Tutorial',
    openReleases: 'View Releases & Manual Download (GitHub Releases)…',
    troubleshooting: 'Troubleshooting',
    openDataDir: 'Open Data Directory',
    openLogsDir: 'Open Logs Directory',
    openBackupsDir: 'Open Backups Directory',
    reloadWindow: 'Reload Window',
    toggleDevTools: 'Toggle Developer Tools',
    restartEngine: 'Restart Backend Engine',
    restartSafeMode: 'Restart in Safe Mode…',
    showMainWindow: 'Show Main Window',
    switchToSessionMode: 'Switch to Session Mode',
    inspectElement: 'Inspect Element',
  }),
});

export function normalizeMenuLocale(locale) {
  return locale === 'en' ? 'en' : 'zh';
}

export function getDesktopMenuCopy(locale = 'zh') {
  return MENU_COPY[normalizeMenuLocale(locale)];
}

/**
 * Derive dynamic enablement and check states for all 16 allowlisted workbench
 * commands from `{ surface, menuState }` (ADR-0031 §3–§4).
 */
export function resolveDesktopMenuEnablement({
  surface = 'app',
  menuState = DEFAULT_DESKTOP_MENU_STATE,
} = {}) {
  const isApp = surface === 'app';
  const state = parseDesktopMenuState(menuState) ?? DEFAULT_DESKTOP_MENU_STATE;
  const tutorialActive = state.tutorialActive;
  const effectiveReadOnly = state.readOnly && !tutorialActive;
  const presenting = state.stagePresentation || state.recordPresentation;
  const isCanvas = state.route === 'canvas';
  const isSession = state.route === 'session';
  const isAux = state.route === 'aux';
  const presentationKind = isCanvas ? 'canvas-record' : isAux ? 'none' : 'stage';

  const commands = Object.freeze({
    'new-canvas': isApp && !effectiveReadOnly,
    'new-session': isApp && !effectiveReadOnly,
    'import-reference-sources': isApp
      && isCanvas
      && state.canWriteCanvas
      && !state.readOnly
      && !state.recordPresentation
      && !tutorialActive,
    'import-domain-pack': isApp && !effectiveReadOnly,
    'export-canvas-json': isApp && state.hasActiveCanvas && !tutorialActive,
    'export-canvas-html': isApp && state.hasActiveCanvas && !tutorialActive,
    'open-settings': isApp && !effectiveReadOnly,
    undo: isApp,
    redo: isApp,
    'quick-search': isApp,
    'toggle-sidebar': isApp && !presenting,
    'switch-canvas-mode': isApp,
    'switch-session-mode': isApp && !effectiveReadOnly,
    'fit-canvas-view': isApp && isCanvas,
    'toggle-presentation': isApp && !tutorialActive && !isAux,
    'open-guided-tutorial': isApp,
  });

  const checked = Object.freeze({
    canvasMode: isApp && isCanvas,
    sessionMode: isApp && isSession,
    presentation: isApp && !tutorialActive && !isAux
      ? (isCanvas ? state.recordPresentation : state.stagePresentation)
      : false,
  });

  return Object.freeze({
    isApp,
    tutorialActive,
    effectiveReadOnly,
    presenting,
    presentationKind,
    commands,
    checked,
  });
}

export function buildDesktopMenuTemplate({
  platform = process.platform,
  locale,
  isPackaged = false,
  surface = 'app',
  menuState = DEFAULT_DESKTOP_MENU_STATE,
  onCommand,
  onAbout,
  onOpenReleases,
  onOpenDataDir,
  onOpenLogsDir,
  onOpenBackupsDir,
  onReload,
  onRestartEngine,
  onRestartSafeMode,
  onCloseWindow,
  onQuit,
} = {}) {
  const normalizedState = parseDesktopMenuState(menuState) ?? DEFAULT_DESKTOP_MENU_STATE;
  const effectiveLocale = normalizeMenuLocale(locale ?? normalizedState.locale);
  const copy = getDesktopMenuCopy(effectiveLocale);
  const enablement = resolveDesktopMenuEnablement({ surface, menuState: normalizedState });
  const isMac = platform === 'darwin';

  const commandItem = (id, label, extra = {}) => ({
    id,
    label,
    enabled: enablement.commands[id],
    ...extra,
    click: () => onCommand?.(id),
  });

  const fileMenu = {
    label: copy.fileMenu,
    submenu: [
      commandItem('new-canvas', copy.newCanvas, { accelerator: 'CommandOrControl+N' }),
      commandItem('new-session', copy.newSession, { accelerator: 'Shift+CommandOrControl+N' }),
      { type: 'separator' },
      commandItem('import-reference-sources', copy.importReferenceSources, { accelerator: 'CommandOrControl+I' }),
      commandItem('import-domain-pack', copy.importDomainPack),
      { type: 'separator' },
      {
        id: 'export-canvas',
        label: copy.exportCanvas,
        enabled: enablement.commands['export-canvas-json'] || enablement.commands['export-canvas-html'],
        submenu: [
          commandItem('export-canvas-json', copy.exportCanvasJson),
          commandItem('export-canvas-html', copy.exportCanvasHtml),
        ],
      },
      { type: 'separator' },
      ...(isMac
        ? []
        : [
            commandItem('open-settings', copy.settings, { accelerator: 'CommandOrControl+,' }),
            { type: 'separator' },
          ]),
      {
        id: 'close-window',
        label: copy.closeWindow,
        accelerator: 'CommandOrControl+W',
        click: () => onCloseWindow?.(),
      },
      ...(isMac
        ? []
        : [
            { type: 'separator' },
            {
              id: 'quit',
              label: copy.quit,
              click: () => onQuit?.(),
            },
          ]),
    ],
  };

  // Custom focus- and route-aware undo/redo (never Electron native role: 'undo'/'redo');
  // keep OS clipboard roles native and never intercept Delete/Backspace (ADR-0031 §5).
  const editMenu = {
    label: copy.editMenu,
    submenu: [
      commandItem('undo', copy.undo, { accelerator: 'CommandOrControl+Z' }),
      commandItem('redo', copy.redo, {
        accelerator: isMac ? 'Shift+CommandOrControl+Z' : 'Control+Y',
      }),
      { type: 'separator' },
      { role: 'cut', label: copy.cut },
      { role: 'copy', label: copy.copy },
      { role: 'paste', label: copy.paste },
      { role: 'pasteAndMatchStyle', label: copy.pasteAndMatchStyle },
      { role: 'selectAll', label: copy.selectAll },
      { type: 'separator' },
      commandItem('quick-search', copy.quickSearch, { accelerator: 'CommandOrControl+K' }),
    ],
  };

  const presentationLabel = enablement.presentationKind === 'canvas-record'
    ? copy.canvasReadOnlyPresentation
    : enablement.checked.presentation
      ? copy.exitPresentationMode
      : copy.enterPresentationMode;

  const viewMenu = {
    label: copy.viewMenu,
    submenu: [
      commandItem('toggle-sidebar', copy.toggleSidebar, { accelerator: 'CommandOrControl+B' }),
      { type: 'separator' },
      commandItem('switch-canvas-mode', copy.canvasMode, {
        type: 'radio',
        checked: enablement.checked.canvasMode,
        accelerator: 'CommandOrControl+1',
      }),
      commandItem('switch-session-mode', copy.sessionMode, {
        type: 'radio',
        checked: enablement.checked.sessionMode,
        accelerator: 'CommandOrControl+2',
      }),
      { type: 'separator' },
      commandItem('fit-canvas-view', copy.fitCanvasView),
      commandItem('toggle-presentation', presentationLabel, {
        type: 'checkbox',
        checked: enablement.checked.presentation,
      }),
      { type: 'separator' },
      { role: 'zoomIn', label: copy.zoomIn, accelerator: 'CommandOrControl+=' },
      { role: 'zoomOut', label: copy.zoomOut, accelerator: 'CommandOrControl+-' },
      { role: 'resetZoom', label: copy.resetZoom, accelerator: 'CommandOrControl+0' },
      { type: 'separator' },
      { role: 'togglefullscreen', label: copy.toggleFullScreen },
    ],
  };

  const windowMenu = {
    label: copy.windowMenu,
    submenu: [
      { role: 'minimize', label: copy.minimize, accelerator: 'CommandOrControl+M' },
      ...(isMac
        ? [
            { role: 'zoom', label: copy.zoom },
            { type: 'separator' },
            { role: 'front', label: copy.front },
          ]
        : [{ role: 'close', label: copy.close }]),
    ],
  };

  const troubleshootingMenu = {
    id: 'troubleshooting',
    label: copy.troubleshooting,
    submenu: [
      { id: 'open-data-dir', label: copy.openDataDir, click: () => onOpenDataDir?.() },
      { id: 'open-logs-dir', label: copy.openLogsDir, click: () => onOpenLogsDir?.() },
      { id: 'open-backups-dir', label: copy.openBackupsDir, click: () => onOpenBackupsDir?.() },
      { type: 'separator' },
      {
        id: 'reload-window',
        label: copy.reloadWindow,
        ...(isPackaged ? {} : { accelerator: 'CommandOrControl+R' }),
        click: () => onReload?.(),
      },
      { id: 'toggle-devtools', role: 'toggleDevTools', label: copy.toggleDevTools },
      { type: 'separator' },
      { id: 'restart-engine', label: copy.restartEngine, click: () => onRestartEngine?.() },
      { id: 'restart-safe-mode', label: copy.restartSafeMode, click: () => onRestartSafeMode?.() },
    ],
  };

  const helpMenu = {
    label: copy.helpMenu,
    submenu: [
      commandItem('open-guided-tutorial', copy.openGuidedTutorial),
      { type: 'separator' },
      {
        id: 'open-releases',
        label: copy.openReleases,
        click: () => onOpenReleases?.(),
      },
      { type: 'separator' },
      troubleshootingMenu,
      ...(isMac
        ? []
        : [
            { type: 'separator' },
            {
              id: 'about',
              label: copy.about,
              click: () => onAbout?.(),
            },
          ]),
    ],
  };

  if (isMac) {
    const appMenu = {
      label: copy.appMenu,
      submenu: [
        { id: 'about', label: copy.about, click: () => onAbout?.() },
        { type: 'separator' },
        commandItem('open-settings', copy.settings, { accelerator: 'CommandOrControl+,' }),
        { type: 'separator' },
        { role: 'services', label: copy.services },
        { type: 'separator' },
        { role: 'hide', label: copy.hide },
        { role: 'hideOthers', label: copy.hideOthers },
        { role: 'unhide', label: copy.unhide },
        { type: 'separator' },
        {
          id: 'quit',
          label: copy.quitApp,
          accelerator: 'CommandOrControl+Q',
          click: () => onQuit?.(),
        },
      ],
    };
    return [appMenu, fileMenu, editMenu, viewMenu, windowMenu, helpMenu];
  }

  return [fileMenu, editMenu, viewMenu, windowMenu, helpMenu];
}

export function buildDesktopTrayMenuTemplate({
  locale,
  surface = 'app',
  menuState = DEFAULT_DESKTOP_MENU_STATE,
  onShowWindow,
  onCommand,
  onRestartEngine,
  onOpenLogsDir,
  onQuit,
} = {}) {
  const normalizedState = parseDesktopMenuState(menuState) ?? DEFAULT_DESKTOP_MENU_STATE;
  const effectiveLocale = normalizeMenuLocale(locale ?? normalizedState.locale);
  const copy = getDesktopMenuCopy(effectiveLocale);
  const enablement = resolveDesktopMenuEnablement({ surface, menuState: normalizedState });

  return [
    { id: 'show-main-window', label: copy.showMainWindow, click: () => onShowWindow?.() },
    {
      id: 'new-canvas',
      label: copy.newCanvas,
      enabled: enablement.commands['new-canvas'],
      click: () => onCommand?.('new-canvas'),
    },
    {
      id: 'new-session',
      label: copy.newSession,
      enabled: enablement.commands['new-session'],
      click: () => onCommand?.('new-session'),
    },
    {
      id: 'switch-session-mode',
      label: copy.switchToSessionMode,
      enabled: enablement.commands['switch-session-mode'],
      click: () => onCommand?.('switch-session-mode'),
    },
    { type: 'separator' },
    { id: 'restart-engine', label: copy.restartEngine, click: () => onRestartEngine?.() },
    { id: 'open-logs-dir', label: copy.openLogsDir, click: () => onOpenLogsDir?.() },
    { type: 'separator' },
    { id: 'quit', label: copy.quit, click: () => onQuit?.() },
  ];
}

export function buildDesktopContextMenuTemplate({
  isEditable = false,
  selectionText = '',
  isPackaged = false,
  locale = 'zh',
  onInspectElement,
} = {}) {
  const hasSelection = typeof selectionText === 'string' && selectionText.trim().length > 0;
  if (!isEditable && !hasSelection) {
    return [];
  }

  const copy = getDesktopMenuCopy(locale);
  const items = isEditable
    ? [
        { role: 'undo', label: copy.undo },
        { role: 'redo', label: copy.redo },
        { type: 'separator' },
        { role: 'cut', label: copy.cut },
        { role: 'copy', label: copy.copy },
        { role: 'paste', label: copy.paste },
        { type: 'separator' },
        { role: 'selectAll', label: copy.selectAll },
      ]
    : [{ role: 'copy', label: copy.copy }];

  if (!isPackaged) {
    items.push(
      { type: 'separator' },
      {
        id: 'inspect-element',
        label: copy.inspectElement,
        click: () => onInspectElement?.(),
      },
    );
  }

  return items;
}
