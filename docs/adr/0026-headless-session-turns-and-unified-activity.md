---
status: accepted
---

# 会话模式无头回合注册表、后台舞台动作延迟刷新与统一活动指示架构

本决策补充修订 [ADR-0016](./0016-dual-mode-workbench-and-workspace-report-stage.md) 第 4–5 条（右侧会话栏生命周期与舞台动作执行时机），衔接 [ADR-0013](./0013-canvas-and-node-semantic-titling.md)（画布/节点**标题锁定**）、[ADR-0020](./0020-linked-report-stage-analysis-index-and-view-replay.md)（联动**工作区报表台**与共享筛选）及 [ADR-0025](./0025-shared-sidebar-workspace-scope-and-navigation.md)（**工作区视角**与**画布工作区绑定**分层），将**会话模式（Session Mode）**的回合执行、**运行时宿主审批（Runtime Host Approval）**、**舞台动作（Stage Action）**摄取与标题真源从 React 组件树彻底解耦。

既有实现中，`SessionChatPane` 以组件局部 `useState` / `activeTurnRef` 持有流式回复、审批卡片、日志回放与本地 `customTitleBySession`，并在卸载 `useEffect` 中无条件调用 `activeTurnRef.current?.cancel()`：用户按 `Cmd+1` 切回**画布模式**、切换侧栏会话或切换**工作区视角**时，正在运行的会话回合会被误取消或跨会话污染；`refreshActiveSessionLog` 直接按当前浏览工作区回放旧日志，导致跨工作区**舞台动作**串台；顶栏活动胶囊仅投影**画布模式**执行，漏报后台会话运行与审批；`SessionChatPane` / `SessionModeRoute` 还暴露了 6 个仅供测试的 `initial*` Props 且保留未消费的会话标题锁图标。我们决定确立以下五项结构性边界：

1. **按 `sessionId` 索引的无头会话回合注册表（`session-turn-registry.ts`）**：
   - 将单会话的流式输出、`sending` 状态、**运行时宿主审批**与提问交互、单回合**动态技能挂载**状态、**实读回执（Tool-Read Receipt）**提取、已解析日志快照、`originWorkspaceId`、错误恢复及取消控制器全部收归独立于 UI 挂载生命周期的无头外部 Store，按 `sessionId` 隔离存储。
   - **路由与会话切换零取消、零串台**：卸载 `SessionChatPane`（`Cmd+1` 切往**画布模式**、`设置` 或**扩展面板**）、切换当前选中会话或切换**工作区视角**绝不隐式取消任何运行中回合，也绝不将 A 会话的流式文本、`sending` 锁、审批或报错泄露给 B 会话；仅当用户显式点击「停止」或在流式确认条中点击「确认中断并新建」时取消对应会话。
   - **单会话单回合、工作台零全局并发上限**：同一 `sessionId` 最多同时运行 1 个回合（重复发送直接返回 `session_busy`）；工作台层不施加全局跨会话并发上限，多会话并发准入与限流仍由唯一执行循环 `dsh` 裁决，错误回路由回原发起 `sessionId`。
   - **空白会话 `'__new__'` 原子迁移与 React 19 快照稳定性**：新会话在宿主分配真实 `sessionId` 后，将 `'__new__'` 下的运行态、待同步标题与草稿范围原子迁至新 `sessionId`，且仅在用户仍停留于空白新会话时跟随选中（不劫持用户已切换的其他会话）。所有 `useSyncExternalStore` 订阅选择器均返回变更时重建的缓存不可变快照引用，满足 React 19 引用稳定不变量。

2. **统一顶栏活动胶囊与左侧栏会话行徽标（`unified-agent-activity.ts` & `sidebar-bridge.ts`）**：
   - 将**画布模式**执行视图（`useCanvasExecutions`）与**会话模式**无头注册表（`sessionTurnRegistry`）投影为单一活动列表：待人工处理的**运行时宿主审批**/确认交互永远排在运行中回合之前，同优先级按发起时间先后排序。
   - 顶栏活动胶囊统一展示跨模式计数与最高优先级直达跳转；存在多项活动时提供紧凑分组菜单按需跳转至任意会话或画布节点。点击会话活动项通过 `enterSessionMode` 切入**会话模式**、选中目标 `sessionId` 并将**工作区视角**对齐至该会话的 `originWorkspaceId`，严守 ADR-0025 不改写任何画布的**画布工作区绑定**。
   - 经 `sidebar-bridge.ts` 将会话级 `running` / `approval` 状态同步至外层左侧边栏（`sidebar-shell.mjs`），在未归档会话行展示轻量状态徽标，且仅在状态枚举变化时通知侧栏，不因流式文本增量频繁重绘侧栏。

3. **按 `originWorkspaceId` 隔离的舞台动作与离屏预设报表延迟刷新**：
   - 每次会话回合与 `refreshSessionLog` 日志回放均严格按该回合/会话归属的 `originWorkspaceId` 路由**舞台动作**（优先取回合绑定工作区、宿主工作区成员关系及 `cwd` 匹配，拒绝将异目录会话误灌入当前浏览工作区）。
   - 当后台回合所属 `originWorkspaceId` 并非当前可见的**工作区报表台**（`route !== 'session'` 或当前活跃工作区不匹配）时，立即将该工作区的视图/筛选/组合卡片状态写入对应 `useSessionStageStore` 切片并标记 `pendingRefresh: true`（及离屏阶段重载标记 `pendingStageReload: true`），延迟实际的只读报表查询与阶段元数据重拉，直至用户切回该工作区的可见 `WorkspaceReportStage` 时一次性 `flushPendingRefresh`。

4. **以宿主元数据为会话标题单一真源**：
   - 移除 `SessionChatPane` 局部 `customTitleBySession` 状态及未接后端消费的会话标题锁图标（`wb-session-title-lock-btn`）与 `useSessionStageStore.lockedTitleBySession`，保持根目录 [GLOSSARY.md](../../GLOSSARY.md) 中**标题锁定**聚焦于画布与节点语义命名（ADR-0013）。
   - 会话改名通过宿主桥接（`hostApi.renameSession` → `sessions.using(...).rename(...)`）持久化至宿主元数据；`'__new__'` 预命名在获得真实 `sessionId` 时自动落盘；回合结束与左侧栏改名事件（`notifySessionRenamed` / `wb-session-renamed`）实时回刷宿主真源；宿主不支持改名或写盘失败时显式展示「仅本机显示 · 未同步」反馈，不再静默吞错。

5. **删除 6 个测试专用 `initial*` Props，改由内存 `HostTurnRuntimePort` 与无头注册表驱动测试**：
   - 从 `SessionChatPaneProps` 与 `SessionModeRouteProps` 彻底移除 `initialLogText` / `initialSessionLog`、`initialApprovals`、`initialStreamingMount`、`initialStageContextPreviewOpen`、`initialSending` 与 `initialConfirmNewWhileStreaming`。
   - 提供一等内存适配器 `createInMemoryHostTurnPort` 与注册表状态注入接口 `seedSessionSnapshot`，使 SSR 与行为测试全部走真实运行时契约与无头注册表路径。

## Considered Options

- **仅在 `App.tsx` 中用 `display: none` 长期保活 `SessionModeRoute` DOM 节点**：无法解决切换不同 `sessionId` 或不同工作区时的组件状态污染，且会把后台不可见的 ReactFlow/Chart/Iframe 常驻内存。无头注册表在释放离屏 DOM 的同时天然支持多会话隔离。
- **在工作台层增加全局单并发锁（限制全应用同一时刻仅 1 个会话回合）**：会人为阻断用户在不同工作区/会话并行推进任务的能力，也与 `dsh` 作为唯一调度真源的架构定位冲突；单会话 1 回合 + 宿主裁决全局并发更符合单一职责。
- **后台回合触发 `set_report_filters` / `focus_report` 时立即在后台执行 SQLite/DuckDB/sidecar 查询**：会与前台正在操作的工作区争抢本地计算与数据库连接，也违背 ADR-0016 避免后台并发扫库的非阻断原则；延迟至工作区切回可见时一次性刷新兼顾状态即时落位与零后台查询噪音。
- **保留会话标题锁图标并扩展宿主协议支持会话级 `titleLocked` 字段**：当前宿主会话模型并无自动改写覆盖会话标题的后台流程，额外造锁只会引入死控件与双轨状态；直接以宿主会话元数据为单一真源即可满足需求。

## Consequences

- **无头注册表与统一活动投影（`workbench/src/lib/session-turn-registry.ts`、`unified-agent-activity.ts`、`host-turn-runtime.ts`）**：新增无头多会话回合注册表、`createInMemoryHostTurnPort` 测试端口适配器与跨模式统一活动投影，`App.tsx` 顶栏胶囊升级为双模式统一计数与直达/分组跳转入口。
- **报表台与会话组件（`workbench/src/lib/session-stage-store.ts`、`session-stage/*`、`WorkspaceReportStage.tsx`、`SessionChatPane.tsx`、`SessionModeRoute.tsx`）**：新增 `deferQueries` / `pendingRefresh` / `flushPendingRefresh` 延迟查询机制，删除全部 6 个 `initial*` Props 与死锁标 UI，`SessionChatPane` 精简为无头注册表的薄视图壳。
- **宿主桥接与侧栏壳层（`workbench/src/lib/sidebar-bridge.ts`、`workbench/dsh/client-src/{host-bridge,sidebar-shell,sidebar-locale}.mjs`、`client.css`、`client.js`）**：向 `hostApi` 暴露 `renameSession`，侧栏改名回通工作台并同步会话行 `运行中 / 待审批` 徽标（全部沿用 `--td-*` 语义令牌与 `prefers-reduced-motion` 护栏）。
- **测试体系**：新增 `session-turn-registry.test.ts` 与 `unified-agent-activity.test.ts` 覆盖 `Cmd+1` 存活、双会话隔离并发、离屏 W1 延迟刷新、`'__new__'` 迁移、宿主标题同步与 React 19 快照稳定不变量，并迁移既有 SSR 测试脱离 `initial*` Props。
