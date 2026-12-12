---
status: accepted
---

# 桌面端原生菜单体系、受控命令桥与快捷键归属边界

本决策取代 `apps/desktop/src/menu.mjs` 中遗留的占位编号 `ADR 0040`，承接 [ADR-0007](./0007-manual-release-distribution-and-signing-boundary.md)（手动 Releases 分发与零自动更新）、[ADR-0010](./0010-canvas-chrome-hierarchy-and-execution-channel.md)（画布顶部 Chrome 职责边界）、[ADR-0016](./0016-dual-mode-workbench-and-workspace-report-stage.md)（双模式工作台）、[ADR-0021](./0021-bundled-forma-cli-runtime-and-license-boundary.md)（Forma CLI 底座受管运行时与独立聚合许可声明）、[ADR-0022](./0022-isolated-panel-confined-assets-presentation-mode-and-redaction-gate.md)（舞台演示态与隔离面板边界）、[ADR-0025](./0025-shared-sidebar-workspace-scope-and-navigation.md)（共享左侧边栏与跨模式搜索）、[ADR-0027](./0027-guarded-canvas-graph-transaction-seam.md)（受保护画布图写入门禁）、[ADR-0029](./0029-workbench-top-bar-hierarchy-and-slot-budget.md)（顶栏瘦身与单按钮三主题入口）及 [ADR-0030](./0030-canvas-ergonomics-layout-and-narrow-chrome.md)（画布 4 瓣轮盘与节点右键菜单），确立 Electron 桌面端原生菜单的职责边界、表面覆盖范围、防误触规则与快捷键归属。

现有 `apps/desktop/src/menu.mjs` 仅实现了早期最小骨架：macOS 缺少「文件」「帮助」「设置…」「关闭窗口」，运维目录与重启引擎平铺顶层，主进程与渲染进程之间没有菜单命令通道，且原生 `role: 'undo'`/`'redo'` 与画布 `⌘Z` 撤销存在拦截冲突。我们决定确立以下七项设计边界：

1. **职责边界：桌面壳操作 + 窄命令桥**：
   - 原生菜单同时承载操作系统/桌面壳职责（窗口、退出、目录打开、后台引擎重启、安全模式恢复、关于）与双模式高频一等工作台入口，不把画布内细粒度节点操作、底纹、自动布局或三套**工作台主题**（维持顶栏右上角单按钮唯一入口）搬上原生菜单。
   - 在 `packages/workbench-protocols/src/desktop-ipc-contract.mjs` 与 `apps/desktop/src/preload.cjs` 新增受控菜单双向通道：主进程仅向 `phytory-app://app` 主帧下发白名单命令 ID（不传递任意脚本或业务载荷）；渲染进程在低频状态变化时回传只读状态快照 `{ locale, route, readOnly, recordPresentation, stagePresentation, tutorialActive, hasActiveCanvas, canWriteCanvas, sidebarCollapsed }`（显式区分两套展示态与画布写门禁，不使用已废弃的单一 `presentation` 字段）。
   - 主进程以当前页面源（`phytory-app://app` vs `phytory-app://shell`）作为 fail-closed 兜底：在 `loading.html` / `recovery.html` 壳页期间，全部工作台菜单项自动置灰，仅保留退出、关于、窗口与「故障排查」。

2. **覆盖表面范围**：
   - 纳入本次体系的三个原生表面：**顶部应用菜单栏（macOS + Windows/Linux）**、**Windows 系统托盘右键菜单**与**受限原生文本右键菜单**；macOS Dock 自定义菜单暂不扩展。
   - **顶部应用菜单栏**：macOS 为 6 栏（`Phytory / 文件 / 编辑 / 视图 / 窗口 / 帮助`），Windows/Linux 为 5 栏（无首栏，`设置…` 归入「文件」末，`关于` 归入「帮助」末）：
     - `Phytory`（仅 macOS）：`关于 禾络（Phytory）`、`设置… (⌘,)`、系统服务、`隐藏 / 隐藏其他 / 全部显示`、`退出 Phytory (⌘Q)`。
     - `文件`：`新建画布 (⌘N)`、`新建会话 (⇧⌘N)`、`导入引用资料… (⌘I)`、`导入领域包 (.phytorypack)…`、`导出画布 ▸`（`导出画布 JSON…`、`导出画布 HTML…`，直接复用渲染层既有序列化与敏感路径**边界确认**，主进程不重复实现导出逻辑）、（Win/Linux：`设置… (Ctrl+,)`）、`关闭窗口 (⌘W / Ctrl+W)`（沿用现有关窗隐藏后台机制）、（Win/Linux：`退出`）。
     - `编辑`：`撤销 (⌘Z)`、`重做 (⇧⌘Z / Ctrl+Y)`、`剪切 / 复制 / 粘贴 / 粘贴并匹配样式 / 全选`、`快速搜索… (⌘K)`（跨模式统一搜索：在**画布模式**打开画布速查，在**会话模式**/设置/扩展面板聚焦左侧栏「搜索画布或会话」，复用 `handleWorkbenchGlobalShortcut` 单一语义）。
     - `视图`：`切换左侧边栏 (⌘B / Ctrl+B)`、**画布模式** (`⌘1`)、**会话模式** (`⌘2`)（单选勾选态）、`适应视图`、路由感知单槽位展示项（在**会话模式**/扩展面板显示「进入/退出**演示态**」联动 ADR-0022 `Presentation Mode`，在**画布模式**显示「**画布只读展示**」联动 `recordPresentation`，复选勾选态）、`界面放大 (⌘=)`、`界面缩小 (⌘-)`、`重置界面缩放 (⌘0)`、`切换全屏`。
     - `窗口`：`最小化 (⌘M)`、（macOS：`缩放` / `前置全部窗口`；Win/Linux：`关闭`）。
     - `帮助`：`打开教程导览画布`、`查看版本与手动下载 (GitHub Releases)…`（严守 ADR-0007 精确 URL 白名单，不设「检查更新」）、`故障排查 ▸`、（Win/Linux：`关于 禾络（Phytory）`）。
   - **Windows 托盘右键菜单**：包含 `显示主窗口`、`新建画布`、`新建会话`、`切换至会话模式`｜`重启后台引擎`、`打开日志目录`｜`退出`，同步跟随双语与壳页禁用状态；从托盘触发工作台命令时先唤出并聚焦主窗口。
   - **受限原生文本右键菜单（`webContents.on('context-menu')`）**：仅当点击命中可编辑元素（`isEditable`）或存在非空文字选区（`selectionText.trim().length > 0`）时弹出精简编辑菜单（可编辑态：`撤销/重做/剪切/复制/粘贴/全选`；只读选区：`复制`；非打包开发态末尾附「检查元素」）。画布空白处、节点卡片非选区位置完全不弹原生菜单，避免干扰 `NodeContextMenu` 与 4 瓣径向轮盘。

3. **双语同步与冷启动回退**：
   - 菜单文案跟随工作台 `zh` / `en` 语言设置动态重建，同时在主进程桌面用户数据目录以原子权限写盘持久化最近语言；首次启动未同步前及 `loading.html` / `recovery.html` 壳页按持久化语言或系统语言（`app.getLocale()`）回退。

4. **动态可用态、模态阻断与导览态规则**：
   - **画布模式** / **会话模式**反映当前路由单选勾选态；路由感知展示项反映对应 **演示态** 或 **画布只读展示** 的复选勾选态（设置页下该项置灰）。
   - **画布文件类动作分界**：`导出画布 JSON / HTML` 只要存在有效活动画布即启用（允许在 `readOnly` 或非画布路由下导出，仅在 `tutorialActive` / 无活动画布 / `projectRecovery` 时禁用）；`导入引用资料… (⌘I)` 仅在**画布模式**且 `canWriteCanvas` 为真时启用，避免在会话模式误按 `⌘I` 被强行拉回画布。
   - **边栏切换与展示态保护**：在 ADR-0022 **演示态**或**画布只读展示**隐藏导航栏期间，`切换左侧边栏 (⌘B)` 置灰禁用，防止宣讲时误触破坏纯净画面。
   - **只读与跨路由保护**：`readOnly` 时禁用 `会话模式`、`新建画布`、`新建会话`、`导入引用资料`；非画布路由时禁用 `适应视图`；`快速搜索… (⌘K)` 与 `撤销` / `重做` 在 `phytory-app://app` 页面始终保持启用，不因路由或画布历史栈为空而禁用。
   - **阻断模态弹窗与教程导览画布**：任意阻断模态 `<dialog open>`（如删除**边界确认**、凭证向导、工作区初始化弹窗）打开时，渲染层命令接收器静默抑制所有导航、新建与搜索类菜单命令；处于**教程导览画布**期间，`导入引用资料`、`导出画布`、`画布只读展示` 禁用，而 `新建画布 (⌘N)`、`新建会话 (⇧⌘N)`、`会话模式 (⌘2)`、`设置… (⌘,)` 允许直接自动退出导览并执行。

5. **快捷键归属与冲突消解**：
   - **仅 `撤销` / `重做`（`⌘Z` / `⇧⌘Z` / `Ctrl+Y`）走焦点与路由感知分发**：不使用会抢占 macOS 键盘事件的 Electron `role: 'undo'`/`'redo'`。仅在**画布模式**且穿透 Shadow DOM 后的真实聚焦元素不在可编辑控件（`input` / `textarea` / `contenteditable`）、无阻断模态弹窗时执行画布图撤销/重做；在非画布路由（会话、设置、`dsh` 原生面板）、可编辑控件内或焦点落入 opaque-origin **领域包**隔离面板 `<iframe sandbox="allow-scripts">` 时，一律回退执行原生 `webContents.undo()`/`redo()`。其余 `剪切 / 复制 / 粘贴 / 粘贴并匹配样式 / 全选` 保持 Electron 原生 `role`，且菜单不拦截 `Delete`/`Backspace`。
   - **与底层 `dsh` 快捷键隔离（避开 `⌘\` 冲突）**：实查 `@deepseek-ai/dsh-client-shortcuts` 运行时，桌面端以 web 客户端模式加载 `dsh` 时绝大多数命令使用 `Mod+Alt+*`，但 `@deepseek-ai/dsh-client-ui-sidebar-right` 仍保留了 `Mod+Backslash`（`⌘\`）用于 `pane.split`，而 `@deepseek-ai/dsh-client-ui-layout` 对 `sidebar.left.toggle` 的标准键位为 `KeyB`（web 态 `Mod+Alt+B`）。因此本决策为 `切换左侧边栏` 分配 **`⌘B` / `Ctrl+B`**，避开 `⌘\`，并与 `⌘N / ⇧⌘N / ⌘I / ⌘, / ⌘K / ⌘1 / ⌘2 / ⌘W` 构成零冲突组合。
   - **界面缩放 vs 画布视角**：`⌘=`/`⌘-`/`⌘0` 明确归属整窗界面缩放（文案标为「界面放大 / 界面缩小 / 重置界面缩放」）；画布视角控制由独立条目（`适应视图`）承担，菜单不绑定裸 `F` 快捷键以免干扰输入。

6. **排障收拢与打断性动作统一门禁**：
   - `打开数据目录`、`打开日志目录`、`打开备份目录`、`重新加载界面`、`切换开发者工具`、`重启后台引擎`、`以安全模式重启…` 统一收拢至「帮助 → 故障排查」子菜单，保持日常「文件」「视图」菜单面向科研任务。
   - `重启后台引擎` 与 `以安全模式重启…` 在菜单与渲染层 IPC 两条路径共用同一套基于 `engine.inspectActiveTasks()`（`hostSupervisor.quitInspection()`）的**边界确认**逻辑：`重启后台引擎` 存在活跃任务时弹窗确认；`以安全模式重启…` 始终弹出**边界确认**（提示将临时停用外部**领域包**，有活跃任务时叠加中断警示），仅当当前页面已在 `phytory-app://shell/recovery.html` 故障页（宿主无活跃任务）时免确认直切。
   - `重新加载界面` 仅在非打包开发态绑定 `⌘R` / `Ctrl+R`，正式打包版取消快捷键绑定（条目仍可于「故障排查」手动点击），防止误按打断未提交草稿。

7. **增强型原生「关于」弹窗**：
   - 沿用主进程原生 `dialog.showMessageBox`（保证在 `loading.html` / `recovery.html` 故障页零依赖可用），展示应用名、版本号、`hostContractVersion`、两套**底座受管运行时**状态（Python 3.13 与 Forma CLI 版本/可用模式，来自 `DesktopEngineSession`）、当前运行模式（常规 / 安全模式）、MIT 底座许可与 `THIRD_PARTY_NOTICES.md` 独立聚合组件说明，并提供 `确定`、`复制诊断信息`、`打开 GitHub Releases`（ADR-0007 白名单外链）三个操作按钮。

## Considered Options

- **纯薄壳宿主菜单（不新增主进程→渲染进程命令桥）**：实现最简单，但 macOS 缺失 `⌘,` 打开设置与标准「文件」「帮助」体验，顶栏充斥目录与引擎重启等内部运维项，原生桌面可用性不足。
- **保留单一 `切换演示模式` 与旧 `presentation` 字段**：直接与 ADR-0022 **演示态**和 PR #224 `recordPresentation` 产生二义性，导致会话报表台与画布只读展示互相失联。
- **将 `⌘K` 限死为画布专属「画布速查」或将 `切换左侧边栏` 绑定为 `⌘\`**：前者破坏 ADR-0025 会话/设置下的侧栏 `⌘K` 搜索；后者与 `dsh-client-ui-sidebar-right` 在 web 模式下保留的 `Mod+Backslash` 分屏键位直接冲突。
- **在原生「视图」菜单镜像三套工作台主题**：增加跨进程同步状态面并与 ADR-0029 顶栏单按钮三主题弹出器形成双入口漂移，收益极低。
- **保留 Electron 原生 `role: 'undo'`/`'redo'` 与 `⌘R` 全局快捷键**：macOS 原生菜单会在渲染进程 `keydown` 前吞掉 `⌘Z` 导致画布撤销失效；正式版保留 `⌘R` 易在科研编辑时误刷丢草稿。

## Consequences

- `packages/workbench-protocols/src/desktop-ipc-contract.mjs`（含 `.d.mts`）与 `apps/desktop/src/preload.cjs` 需新增受控菜单命令下发与只读 `menuState` 同步通道、命令 ID 白名单及回退原生 `undo`/`redo` 通道，并沿用 `isAllowedOriginSender` 严格主帧 origin 校验。
- `apps/desktop/src/menu.mjs` 需重构为纯函数模板构建器，支持 `{ platform, locale, isPackaged, surface, menuState }` 参数，覆盖 macOS / Win / Linux × `zh` / `en` × `app` / `shell` × `readOnly` / `stagePresentation` / `recordPresentation` / `tutorialActive` 全组合单测。
- 渲染层命令接收器需在工作台面板未挂载时先调用 `openWorkbench()` 切回工作台主面板再执行路由/动作；触发 `导入领域包` 时跳转设置页领域包区块复用既有确认流；触发 `导出画布` 复用既有序列化与**边界确认**；触发 `撤销`/`重做` 时结合当前路由与穿透 Shadow DOM 后的聚焦元素决定画布撤销或回退原生 `webContents.undo()`/`redo()`。
- `apps/desktop/src/main.mjs` 需统一菜单与 IPC 的 `restartBackendEngine` / 安全模式重启**边界确认**（复用 `DesktopEngineSession.inspectActiveTasks()`）、以 `hardened-local-fs.mjs` 持久化桌面语言偏好，并接入 `webContents.on('context-menu')` 精简右键菜单、升级后的托盘菜单及含 Python + Forma 诊断信息的「关于」弹窗。
- [GLOSSARY.md](../../GLOSSARY.md) 已同步补齐**画布只读展示**词条并明确其与**演示态**的边界。
