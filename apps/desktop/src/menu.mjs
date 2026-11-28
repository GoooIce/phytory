/**
 * Native Phytory desktop application menu builder (ADR 0040).
 */
import { DESKTOP_APP_DISPLAY_NAME_ZH, DESKTOP_APP_NAME } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';

export function buildDesktopMenuTemplate({
  platform = process.platform,
  onAbout,
  onCheckForUpdates,
  onOpenDataDir,
  onOpenLogsDir,
  onRestartEngine,
  onQuit,
}) {
  const fileMenu = {
    label: '文件',
    submenu: [
      { label: '检查更新…', click: () => onCheckForUpdates?.() },
      { type: 'separator' },
      { label: '打开数据目录', click: () => onOpenDataDir?.() },
      { label: '打开日志目录', click: () => onOpenLogsDir?.() },
      { type: 'separator' },
      { label: '重启后台引擎', click: () => onRestartEngine?.() },
      { type: 'separator' },
      ...(platform === 'darwin'
        ? []
        : [{ label: '退出', click: () => onQuit?.() }]),
    ],
  };

  const editMenu = {
    label: '编辑',
    submenu: [
      { role: 'undo', label: '撤销' },
      { role: 'redo', label: '重做' },
      { type: 'separator' },
      { role: 'cut', label: '剪切' },
      { role: 'copy', label: '复制' },
      { role: 'paste', label: '粘贴' },
      { role: 'selectAll', label: '全选' },
    ],
  };

  const viewMenu = {
    label: '视图',
    submenu: [
      { role: 'reload', label: '重新加载' },
      { role: 'toggleDevTools', label: '开发者工具' },
      { type: 'separator' },
      { role: 'resetZoom', label: '实际大小' },
      { role: 'zoomIn', label: '放大' },
      { role: 'zoomOut', label: '缩小' },
      { type: 'separator' },
      { role: 'togglefullscreen', label: '切换全屏' },
    ],
  };

  const windowMenu = {
    label: '窗口',
    submenu: [
      { role: 'minimize', label: '最小化' },
      { role: 'zoom', label: '缩放' },
      ...(platform === 'darwin'
        ? [{ type: 'separator' }, { role: 'front', label: '前置全部窗口' }]
        : [{ role: 'close', label: '关闭' }]),
    ],
  };

  if (platform === 'darwin') {
    return [
      {
        label: DESKTOP_APP_NAME,
        submenu: [
          { label: `关于 ${DESKTOP_APP_DISPLAY_NAME_ZH}`, click: () => onAbout?.() },
          { label: '检查更新…', click: () => onCheckForUpdates?.() },
          { type: 'separator' },
          { label: '打开数据目录', click: () => onOpenDataDir?.() },
          { label: '打开日志目录', click: () => onOpenLogsDir?.() },
          { label: '重启后台引擎', click: () => onRestartEngine?.() },
          { type: 'separator' },
          { role: 'hide', label: `隐藏 ${DESKTOP_APP_NAME}` },
          { role: 'hideOthers', label: '隐藏其他' },
          { role: 'unhide', label: '全部显示' },
          { type: 'separator' },
          { label: `退出 ${DESKTOP_APP_NAME}`, accelerator: 'CommandOrControl+Q', click: () => onQuit?.() },
        ],
      },
      editMenu,
      viewMenu,
      windowMenu,
    ];
  }

  return [
    fileMenu,
    editMenu,
    viewMenu,
    windowMenu,
    {
      label: '帮助',
      submenu: [{ label: `关于 ${DESKTOP_APP_DISPLAY_NAME_ZH}`, click: () => onAbout?.() }],
    },
  ];
}
